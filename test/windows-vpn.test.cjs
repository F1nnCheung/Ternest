const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const { spawn } = require('node:child_process');
const { EventEmitter, once } = require('node:events');
const { windowsEnginePaths, windowsVpnRuntime, powershellPath, launchWindowsHelper, WindowsVpnSession } = require('../lib/windows-vpn.cjs');
const { VpnConnection } = require('../lib/vpn.cjs');

const profile = { name: 'Windows test', protocol: 'ovpn', config: 'client\ndev tun\nremote vpn.example.com 1194\nauth-user-pass\n<ca>\nTEST_CERTIFICATE\n</ca>\n' };

async function waitFor(condition) {
  const deadline = Date.now() + 5000;
  while (!condition()) {
    if (Date.now() >= deadline) throw new Error('Timed out waiting for VPN helper state');
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}

async function peer(port, token) {
  const socket = net.connect(port, '127.0.0.1');
  await once(socket, 'connect');
  const messages = [];
  let buffer = '';
  socket.setEncoding('utf8');
  socket.on('data', data => {
    buffer += data;
    while (buffer.includes('\n')) {
      const offset = buffer.indexOf('\n');
      messages.push(JSON.parse(buffer.slice(0, offset))); buffer = buffer.slice(offset + 1);
    }
  });
  socket.write(`${JSON.stringify({ type: 'hello', token })}\n`);
  return { socket, messages, send: message => socket.write(`${JSON.stringify(message)}\n`) };
}

test('Windows engines use standard installation paths without executing PATH candidates', async () => {
  const environment = { ProgramW6432: 'D:\\Apps', ProgramFiles: 'D:\\Apps', 'ProgramFiles(x86)': 'D:\\Apps (x86)', PATH: 'C:\\untrusted' };
  assert.deepEqual(windowsEnginePaths('ovpn', environment), ['D:\\Apps\\OpenVPN\\bin\\openvpn.exe', 'D:\\Apps (x86)\\OpenVPN\\bin\\openvpn.exe', 'C:\\Program Files\\OpenVPN\\bin\\openvpn.exe']);
  const visited = [];
  const runtime = await windowsVpnRuntime('wireguard', { environment, accessible: async filename => { visited.push(filename); return filename === 'D:\\Apps (x86)\\WireGuard\\wireguard.exe'; } });
  assert.equal(runtime.available, true);
  assert.equal(runtime.platform, 'win32');
  assert.equal(runtime.executable, 'D:\\Apps (x86)\\WireGuard\\wireguard.exe');
  assert.equal(visited.some(filename => filename.includes('untrusted')), false);
  const missing = await windowsVpnRuntime('ovpn', { environment, accessible: async () => false });
  assert.equal(missing.supported, true); assert.equal(missing.available, false); assert.deepEqual(missing.missing, ['openvpn.exe']);
  assert.equal(powershellPath({ SystemRoot: 'D:\\Windows' }), 'D:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
  assert.throws(() => windowsEnginePaths('unknown'), /协议/);
});

test('UAC launcher encodes paths safely and does not inherit shell execution overrides', () => {
  let launched;
  const token = '1'.repeat(64);
  const helper = "C:\\Ternest's files\\helper.ps1";
  launchWindowsHelper({ port: 54321, token, helper, environment: { SystemRoot: 'C:\\Windows', NODE_OPTIONS: '--require unsafe', PATH: 'C:\\untrusted' }, spawnProcess: (file, args, options) => { launched = { file, args, options }; return new EventEmitter(); } });
  assert.equal(launched.file, powershellPath({ SystemRoot: 'C:\\Windows' }));
  const bootstrap = Buffer.from(launched.args.at(-1), 'base64').toString('utf16le');
  assert.match(bootstrap, /-Verb RunAs/);
  const inner = bootstrap.match(/-EncodedCommand ([A-Za-z0-9+/=]+)/)[1];
  const command = Buffer.from(inner, 'base64').toString('utf16le');
  assert.equal(command, `& 'C:\\Ternest''s files\\helper.ps1' -Port 54321 -Token '${token}'`);
  assert.equal(launched.options.env.NODE_OPTIONS, undefined);
  assert.equal(launched.options.env.PATH, undefined);
  assert.equal(launched.options.stdio, 'ignore');
});

const powershellTestExecutable = process.env.TERNEST_TEST_POWERSHELL || (process.platform === 'win32' ? powershellPath() : '');
test('actual PowerShell helper handles cancellation and invalid engine requests without elevation', { skip: !powershellTestExecutable, timeout: 20000 }, async context => {
  for (const cancel of [true, false]) {
    const session = new WindowsVpnSession({ launch: ({ port, token, helper }) => spawn(powershellTestExecutable, ['-NoLogo', '-NoProfile', '-NonInteractive', '-File', helper, '-Port', String(port), '-Token', token], { stdio: 'ignore' }) });
    context.after(() => session.finish(1));
    const output = [];
    session.onData(data => output.push(data));
    await session.start({ runtime: { executable: 'C:\\not-an-engine\\invalid.exe' }, profile, marker: 'PS_TEST' });
    if (cancel) session.write('\x03');
    const result = await new Promise(resolve => session.onExit(resolve));
    assert.equal(result.exitCode, cancel ? 0 : 1);
    assert.equal(output.join('').includes('TEST_CERTIFICATE'), false);
    if (!cancel) assert.match(output.join(''), /Windows VPN session failed:/);
  }
});

test('Windows helper authenticates before receiving config and never echoes credentials', async context => {
  let launch;
  const child = new EventEmitter();
  const session = new WindowsVpnSession({ launch: options => { launch = options; return child; }, startupTimeout: 5000 });
  context.after(() => session.finish(1));
  const output = [];
  session.onData(data => output.push(data));
  await session.start({ runtime: { executable: 'C:\\Program Files\\OpenVPN\\bin\\openvpn.exe' }, profile, marker: 'WINDOWS_TEST' });
  assert.equal(launch.token.length, 64);
  assert.equal(JSON.stringify(launch).includes('TEST_CERTIFICATE'), false);
  const unauthorized = await peer(launch.port, '0'.repeat(64));
  await once(unauthorized.socket, 'close');
  assert.equal(unauthorized.messages.length, 0);
  const helper = await peer(launch.port, launch.token);
  context.after(() => helper.socket.destroy());
  await new Promise(resolve => helper.socket.once('data', resolve));
  assert.equal(helper.messages[0].config, profile.config);
  assert.equal(helper.messages[0].type, 'start');
  helper.send({ type: 'prompt', kind: 'username', realm: 'Auth' });
  helper.send({ type: 'prompt', kind: 'password', realm: 'Auth' });
  await waitFor(() => session.pendingInputs.length === 2);
  session.write('user\rsecret-password\r');
  await waitFor(() => helper.messages.length === 3);
  assert.deepEqual(helper.messages.slice(1), [{ type: 'credential', kind: 'username', realm: 'Auth', value: 'user' }, { type: 'credential', kind: 'password', realm: 'Auth', value: 'secret-password' }]);
  assert.equal(output.join('').includes('secret-password'), false);
  assert.equal(output.join('').includes('user\r'), false);
  assert.equal(session.inputBuffer, '');
  helper.send({ type: 'ready' });
  await waitFor(() => output.join('').includes('Initialization Sequence Completed'));
  assert.match(output.join(''), /Initialization Sequence Completed/);
  const exited = new Promise(resolve => session.onExit(resolve));
  session.write('\x03');
  await waitFor(() => helper.messages.at(-1).type === 'stop');
  assert.equal(helper.messages.at(-1).type, 'stop');
  helper.send({ type: 'exit', ok: true });
  assert.equal((await exited).exitCode, 0);
});

test('Windows autofill targets VPN Auth prompts, keeps passwords out of logs and clears on lock', async context => {
  let launch;
  const session = new WindowsVpnSession({ launch: options => { launch = options; return new EventEmitter(); } });
  context.after(() => session.finish(1));
  const output = []; session.onData(data => output.push(data));
  await session.start({ runtime: {}, profile, marker: 'AUTH', credentials: { username: 'stored-user', password: 'stored-secret' } });
  const helper = await peer(launch.port, launch.token); context.after(() => helper.socket.destroy());
  await new Promise(resolve => helper.socket.once('data', resolve));
  helper.send({ type: 'prompt', kind: 'username', realm: 'Auth' });
  helper.send({ type: 'prompt', kind: 'password', realm: 'Auth' });
  await waitFor(() => helper.messages.length === 3);
  assert.deepEqual(helper.messages.slice(1).map(item => item.value), ['stored-user', 'stored-secret']);
  assert.equal(output.join('').includes('stored-secret'), false);
  helper.send({ type: 'prompt', kind: 'password', realm: 'Private Key' });
  await waitFor(() => session.pendingInputs.length === 1);
  assert.equal(helper.messages.length, 3);
  session.clearCredentials(); session.write('manual-key-password\r');
  await waitFor(() => helper.messages.length === 4);
  assert.equal(helper.messages.at(-1).realm, 'Private Key');
  assert.equal(helper.messages.at(-1).value, 'manual-key-password');
  helper.send({ type: 'prompt', kind: 'password', realm: 'Auth' });
  await waitFor(() => session.pendingInputs.length === 1);
  assert.equal(helper.messages.length, 4);
  session.write('manual-vpn-password\r');
  await waitFor(() => helper.messages.length === 5);
  assert.equal(helper.messages.at(-1).value, 'manual-vpn-password');
});

test('cancellation before UAC completes sends no profile and authorization refusal exits', async context => {
  let launch;
  const session = new WindowsVpnSession({ launch: options => { launch = options; return new EventEmitter(); } });
  context.after(() => session.finish(1));
  await session.start({ runtime: {}, profile, marker: 'CANCEL' });
  session.write('\x03');
  const helper = await peer(launch.port, launch.token);
  context.after(() => helper.socket.destroy());
  await new Promise(resolve => helper.socket.once('data', resolve));
  assert.deepEqual(helper.messages, [{ type: 'stop' }]);
  helper.send({ type: 'exit', ok: true });
  await new Promise(resolve => session.onExit(resolve));
  const canceledChild = new EventEmitter();
  const canceled = new WindowsVpnSession({ launch: () => canceledChild });
  context.after(() => canceled.finish(1));
  await canceled.start({ runtime: {}, profile, marker: 'CANCELED' });
  const failed = new Promise(resolve => canceled.onExit(resolve));
  canceledChild.emit('exit', 1223);
  assert.equal((await failed).exitCode, 1);
  assert.equal(canceled.closed, true);
});

test('Windows startup timeout and broken helper keep cleanup failure visible without claiming success', async context => {
  const timeout = new WindowsVpnSession({ launch: () => new EventEmitter(), startupTimeout: 30 });
  context.after(() => timeout.finish(1));
  await timeout.start({ runtime: {}, profile, marker: 'TIMEOUT' });
  const exited = await new Promise(resolve => timeout.onExit(resolve));
  assert.equal(exited.exitCode, 1);
  let launch;
  const session = new WindowsVpnSession({ launch: options => { launch = options; return new EventEmitter(); }, shutdownTimeout: 30 });
  context.after(() => session.finish(1));
  const output = [];
  session.onData(data => output.push(data));
  await session.start({ runtime: {}, profile, marker: 'BROKEN' });
  const helper = await peer(launch.port, launch.token);
  await new Promise(resolve => helper.socket.once('data', resolve));
  helper.socket.destroy();
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.match(output.join(''), /BROKEN_CLEANUP_FAILED/);
  assert.equal(session.closed, false);
});

test('Windows session integrates both protocols, retries cleanup and waits for confirmed exit', async context => {
  for (const protocol of ['ovpn', 'wireguard']) {
    let launch;
    let session;
    const runtime = { platform: 'win32', supported: true, available: true, executable: 'C:\\Program Files\\VPN\\engine.exe' };
    const connection = new VpnConnection({ notify() {}, spawn() { throw new Error('macOS spawn must not run'); }, runtime: async () => runtime, windowsSession: async options => {
      session = new WindowsVpnSession({ launch: options => { launch = options; return new EventEmitter(); } });
      return session.start(options);
    } });
    context.after(() => session?.finish(1));
    const config = protocol === 'ovpn' ? profile.config : `[Interface]\nPrivateKey = ${Buffer.alloc(32, 1).toString('base64')}\nAddress = 10.0.0.2/32\n[Peer]\nPublicKey = ${Buffer.alloc(32, 2).toString('base64')}\nAllowedIPs = 10.0.0.0/8\nEndpoint = vpn.example.com:51820\n`;
    await connection.connect(protocol, { name: 'Windows', protocol, config });
    const helper = await peer(launch.port, launch.token);
    context.after(() => helper.socket.destroy());
    await new Promise(resolve => helper.socket.once('data', resolve));
    helper.send({ type: 'ready' });
    await new Promise(resolve => setTimeout(resolve, 30));
    assert.equal(connection.snapshot().state, 'connected');
    const stopping = connection.disconnect();
    const duplicate = connection.disconnect();
    await new Promise(resolve => setTimeout(resolve, 30));
    assert.equal(helper.messages.filter(item => item.type === 'stop').length, 1);
    helper.send({ type: 'cleanup-failed' });
    await new Promise(resolve => setTimeout(resolve, 30));
    assert.equal(connection.snapshot().state, 'error');
    assert.equal(connection.snapshot().active, true);
    const retry = connection.disconnect();
    await new Promise(resolve => setTimeout(resolve, 30));
    assert.equal(helper.messages.filter(item => item.type === 'stop').length, 2);
    helper.send({ type: 'exit', ok: true });
    await Promise.all([stopping, duplicate, retry]);
    assert.equal(connection.snapshot().state, 'disconnected');
    assert.equal(connection.snapshot().active, false);
    assert.equal(connection.directory, undefined);
  }
});
