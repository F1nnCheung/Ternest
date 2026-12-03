const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { PassThrough, Writable } = require('node:stream');
const { macHelperStatus, manageMacHelper, MacVpnSession } = require('../lib/mac-vpn.cjs');

test('macOS helper status fails closed for development, unsigned, missing and old-system builds', async () => {
  let calls = 0;
  const defaults = { platform: 'darwin', release: '25.0.0', helper: '/test/bridge', accessible: async () => {}, execute: async () => { calls++; return { stdout: '{"status":"signing-required","team":"never-public"}' }; } };
  assert.deepEqual(await macHelperStatus(defaults), { status: 'signing-required' });
  assert.equal(calls, 1);
  assert.deepEqual(await macHelperStatus({ ...defaults, platform: 'win32' }), { status: 'unsupported' });
  assert.deepEqual(await macHelperStatus({ ...defaults, release: '21.0.0' }), { status: 'system-update-required' });
  assert.deepEqual(await macHelperStatus({ ...defaults, accessible: async () => { throw new Error('missing'); } }), { status: 'not-packaged' });
  assert.equal(calls, 1);
  assert.deepEqual(await macHelperStatus({ ...defaults, execute: async () => ({ stdout: '{"status":"invalid"}' }) }), { status: 'unavailable' });
});

test('managing macOS helper allows explicit registration and removal but never unsigned fallback', async () => {
  const operations = [];
  const options = { helper: '/test/bridge', status: async () => ({ status: 'not-registered' }), execute: async (...args) => { operations.push(args); return { stdout: '{"status":"approval-required"}' }; } };
  await manageMacHelper('register', options);
  await manageMacHelper('unregister', options);
  assert.deepEqual(operations.map(operation => operation.slice(0, 2)), [['/test/bridge', ['register']], ['/test/bridge', ['unregister']]]);
  assert.equal(operations[0][2].env.NODE_OPTIONS, undefined);
  await assert.rejects(manageMacHelper('execute', options), /无效/);
  await assert.rejects(manageMacHelper('register', { ...options, status: async () => ({ status: 'signing-required' }) }), /签名/);
  assert.equal(operations.length, 2);
});

function fakeBridge(handler) {
  const children = []; const messages = []; const launches = [];
  function spawnProcess(file, args, options) {
    const child = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
    child.stdin = new Writable({ write(chunk, _encoding, done) {
      const message = JSON.parse(chunk.toString()); messages.push(message);
      setImmediate(() => handler(message, child, children.length)); done();
    } });
    child.kill = () => child.emit('exit', 1);
    children.push(child); launches.push({ file, args, options }); return child;
  }
  const send = (child, message) => child.stdout.write(`${JSON.stringify(message)}\n`);
  const reply = (child, request, result = {}) => send(child, { type: 'reply', id: request.id, ok: true, ...result });
  return { children, messages, launches, spawnProcess, send, reply };
}

test('native macOS session sends only VPN data over pipes and waits for confirmed engine cleanup', async () => {
  const bridge = fakeBridge((message, child) => {
    bridge.reply(child, message);
    if (message.type === 'stop') bridge.send(child, { type: 'exit', exitCode: 0 });
  });
  const session = new MacVpnSession({ helper: '/test/bridge', spawnProcess: bridge.spawnProcess });
  await session.start({ profile: { protocol: 'ovpn', config: 'PRIVATE_CONFIG_FIXTURE', password: 'SAVED_VPN_PASSWORD' }, marker: 'MARKER' });
  const output = []; const exits = []; session.onData(data => output.push(data)); session.onExit(result => exits.push(result));
  bridge.send(bridge.children[0], { type: 'data', data: Buffer.from('连接中').subarray(0, 2).toString('base64') });
  bridge.send(bridge.children[0], { type: 'data', data: Buffer.from('连接中').subarray(2).toString('base64') });
  assert.equal(output.join(''), '连接中');
  assert.doesNotMatch(JSON.stringify(bridge.launches), /PRIVATE_CONFIG|SAVED_VPN_PASSWORD/);
  assert.deepEqual(bridge.messages[0], { type: 'start', protocol: 'ovpn', config: 'PRIVATE_CONFIG_FIXTURE', marker: 'MARKER', id: 1 });
  session.write('VPN_PASSWORD_FIXTURE\r');
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(exits, []);
  session.write('\x03');
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(exits, [{ exitCode: 0 }]);
  assert.doesNotMatch(output.join(''), /VPN_PASSWORD_FIXTURE/);
});

test('a native rejection never leaves an active bridge or retries with sudo', async () => {
  const bridge = fakeBridge((message, child) => bridge.send(child, { type: 'reply', id: message.id, ok: false, error: 'root-protected engine required' }));
  const session = new MacVpnSession({ helper: '/test/bridge', spawnProcess: bridge.spawnProcess });
  await assert.rejects(session.start({ profile: { protocol: 'ovpn', config: 'test' }, marker: 'MARKER' }), /root-protected/);
  assert.equal(session.closed, true);
  assert.equal(bridge.launches.length, 1);
  assert.equal(bridge.launches[0].file, '/test/bridge');
});

test('lost native bridge keeps cleanup active until a new signed bridge confirms recovery', async () => {
  const bridge = fakeBridge((message, child) => {
    bridge.reply(child, message, message.type === 'recover' ? { stopped: true } : {});
  });
  const session = new MacVpnSession({ helper: '/test/bridge', spawnProcess: bridge.spawnProcess });
  await session.start({ profile: { protocol: 'wireguard', config: 'test' }, marker: 'MARKER' });
  const output = []; const exits = []; session.onData(data => output.push(data)); session.onExit(result => exits.push(result));
  bridge.children[0].emit('exit', 1);
  assert.match(output.join(''), /MARKER_CLEANUP_FAILED/);
  assert.deepEqual(exits, []);
  session.write('\x03');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(bridge.children.length, 2);
  assert.equal(bridge.messages.at(-1).type, 'recover');
  assert.deepEqual(exits, [{ exitCode: 0 }]);
});

test('uncertain native startup retains cleanup responsibility instead of reporting disconnected', async () => {
  const bridge = fakeBridge(() => {});
  const session = new MacVpnSession({ helper: '/test/bridge', spawnProcess: bridge.spawnProcess, timeout: 20 });
  await session.start({ profile: { protocol: 'ovpn', config: 'test' }, marker: 'MARKER' });
  assert.equal(session.closed, undefined);
  assert.equal(session.started, true);
  const output = []; session.onData(data => output.push(data));
  assert.match(output.join(''), /CLEANUP_FAILED/);
  session.finish(1);
});
