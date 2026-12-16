const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { MacPasswordVpnSession } = require('../lib/mac-vpn-password.cjs');
const { VpnConnection, vpnRuntime } = require('../lib/vpn.cjs');
const net = require('node:net');

const config = 'client\ndev tun\nremote vpn.example.com 1194\nauth-user-pass\n<ca>\nTEST_CERTIFICATE\n</ca>\n';
const runtime = { platform: 'darwin', supported: true, available: true, authorizationMode: 'password', executable: '/test/engine', searchPath: '/test:/usr/bin:/bin', shellExecutable: '/test/bash', userspaceExecutable: '/test/wireguard-go' };

function fixture() {
  const sent = []; const events = []; let output; let exit; let launch;
  const session = new MacPasswordVpnSession({ spawn(file, args, options) {
    launch = { file, args, options };
    return { onData: listener => { output = listener; }, onExit: listener => { exit = listener; }, write(data) { sent.push(data); if (data === '\x03') setImmediate(() => exit({ exitCode: 1 })); }, resize() {} };
  } });
  const connection = new VpnConnection({ runtime: async () => runtime, passwordSession: options => session.start(options), macSession() { throw new Error('Disabled native helper must not run'); }, notify: value => events.push(value) });
  return { session, connection, sent, events, output: data => output(data), exit: async code => exit({ exitCode: code }), launch: () => launch };
}

test('default build selects password authorization without a system helper prerequisite', async () => {
  assert.equal(require('../package.json').ternestFeatures.macVpnSystemHelper, false);
  if (process.platform !== 'darwin') return;
  const value = await vpnRuntime();
  assert.equal(value.authorizationMode, 'password'); assert.equal(value.helper, undefined);
  assert.equal(value.available, value.missing.length === 0);
});

test('password session isolates trusted split sudo prompts, validates tokens and clears temporary config', async () => {
  const value = fixture();
  await value.connection.connect('test', { name: 'Test', config, username: 'vpn-user', password: 'VPN_SECRET', savePassword: true });
  const directory = value.session.directory;
  try {
    assert.equal(value.launch().file, '/usr/bin/sudo');
    assert.deepEqual(value.launch().args.slice(0, 2), ['-k', '-p']);
    assert.equal(value.launch().options.env.NODE_OPTIONS, undefined);
    if (process.platform !== 'win32') {
      assert.equal((await fs.stat(directory)).mode & 0o777, 0o700);
      assert.equal((await fs.stat(path.join(directory, 'client.conf'))).mode & 0o777, 0o600);
    }
    value.output('macOS administrator password: ');
    assert.equal(value.connection.snapshot().authorization, null);
    value.output(value.session.prompt.slice(0, 17));
    assert.equal(value.connection.snapshot().authorization, null);
    value.output(value.session.prompt.slice(17));
    const token = value.connection.snapshot().authorization.token;
    value.connection.input('not-admin\r'); assert.deepEqual(value.sent, []);
    await assert.rejects(value.connection.authorize({ token: 'stale', password: 'ADMIN_SECRET' }), /失效/);
    await assert.rejects(value.connection.authorize({ token, password: 'unsafe\rcommand' }), /有效/);
    await value.connection.authorize({ token, password: 'ADMIN_SECRET' });
    assert.deepEqual(value.sent, ['ADMIN_SECRET\r']);
    await assert.rejects(value.connection.authorize({ token, password: 'ADMIN_SECRET' }), /失效/);
    value.output('\r\nSorry, try again.\r\n' + value.session.prompt);
    const next = value.connection.snapshot().authorization.token; assert.notEqual(next, token);
    await value.connection.authorize({ token: next, password: 'ADMIN_RETRY' });
    value.output('\r\nEnter Auth Username: '); value.output('\r\nEnter Auth Password: ');
    assert.deepEqual(value.sent.slice(-2), ['vpn-user\r', 'VPN_SECRET\r']);
    assert.doesNotMatch(JSON.stringify(value.events), /ADMIN_SECRET|ADMIN_RETRY|VPN_SECRET|TERNEST_AUTH/);
    await value.exit(0);
    assert.equal(value.connection.snapshot().active, false);
    assert.equal(value.connection.snapshot().authorization, null);
    await assert.rejects(fs.access(directory));
  } finally { if (value.connection.terminal) await value.exit(1); }
});

test('canceling password authorization waits for exit and leaves no error or secret', async () => {
  const value = fixture();
  await value.connection.connect('test', { name: 'Test', config });
  value.output(value.session.prompt);
  const token = value.connection.snapshot().authorization.token;
  await value.connection.authorize({ token, cancel: true });
  assert.deepEqual(value.sent, ['\x03']);
  assert.equal(value.connection.snapshot().active, false);
  assert.equal(value.connection.snapshot().state, 'disconnected');
  assert.equal(value.connection.snapshot().error, '');
});

test('WireGuard password session retains supervised cleanup command and never adds credentials to argv', async () => {
  const value = fixture(); const key = Buffer.alloc(32, 1).toString('base64');
  await value.connection.connect('wg', { name: 'WG', config: `[Interface]\nPrivateKey = ${key}\nAddress = 10.0.0.2/32\n[Peer]\nPublicKey = ${key}\nAllowedIPs = 10.0.0.0/24\nEndpoint = vpn.example.com:51820\n` });
  try {
    assert.ok(value.launch().args.some(argument => argument.endsWith('wireguard-session.sh')));
    assert.ok(value.launch().args.includes(runtime.shellExecutable));
    assert.doesNotMatch(JSON.stringify(value.launch()), new RegExp(key.replace(/[+]/g, '\\+')));
  } finally { await value.exit(0); }
});

test('OpenVPN disconnect at an authentication prompt uses the independent stop request and suppresses credentials', async () => {
  const value = fixture();
  await value.connection.connect('test', { name: 'Test', config, username: 'vpn-user', password: 'VPN_SECRET', savePassword: true });
  const directory = value.session.directory;
  try {
    assert.ok(value.launch().args.some(argument => argument.endsWith('openvpn-session.sh')));
    assert.ok(value.launch().args.includes('/bin/sh'));
    value.output(`${value.session.marker}_SUPERVISOR_READY\r\nEnter Auth Username: `);
    assert.equal(value.sent.at(-1), 'vpn-user\r');
    const count = value.sent.length;
    const disconnecting = value.connection.disconnect();
    await value.session.stopRequest;
    await fs.access(path.join(directory, 'stop-request'));
    assert.equal(value.connection.snapshot().state, 'disconnecting');
    assert.equal(value.connection.snapshot().active, true);
    value.output('\r\nEnter Auth Username: ');
    value.output('\r\nEnter Auth Password: ');
    value.connection.input('must-not-send\r');
    assert.equal(value.sent.length, count);
    assert.equal(value.sent.includes('\x03'), false);
    await value.exit(0);
    await disconnecting;
    assert.equal(value.connection.snapshot().state, 'disconnected');
    assert.equal(value.connection.snapshot().error, '');
    await assert.rejects(fs.access(directory));
  } finally { if (value.connection.terminal) await value.exit(1); }
});

test('OpenVPN cancellation before the sudo prompt prevents a late authorized start', async () => {
  const value = fixture();
  await value.connection.connect('test', { name: 'Test', config });
  const stopping = value.connection.disconnect();
  assert.equal(value.sent.at(-1), '\x03');
  if (value.session.stopRequest) await value.session.stopRequest;
  await stopping;
  assert.equal(value.connection.snapshot().active, false);
});

test('OpenVPN management credentials stay off the terminal and stopping ignores subsequent auth prompts', async () => {
  const value = fixture();
  await value.connection.connect('test', { name: 'Test', config, username: 'user"with\\quotes', password: 'VPN_SECRET', savePassword: true });
  const socketPath = value.launch().args.at(-1);
  const socket = net.createConnection(socketPath);
  let commands = '';
  socket.on('data', chunk => { commands += chunk; });
  await new Promise((resolve, reject) => { socket.once('connect', resolve); socket.once('error', reject); });
  async function until(check) {
    const deadline = Date.now() + 2000;
    while (!check()) { if (Date.now() > deadline) throw new Error('Missing management commands'); await new Promise(resolve => setTimeout(resolve, 10)); }
  }
  try {
    socket.write(">HOLD:Waiting for hold release\n>PASSWORD:Need 'Auth' username/password\n");
    await until(() => commands.includes('password "Auth" "VPN_SECRET"'));
    assert.ok(commands.includes('hold release\n'));
    assert.ok(commands.includes('username "Auth" "user\\"with\\\\quotes"'));
    assert.deepEqual(value.sent, []);
    assert.doesNotMatch(JSON.stringify(value.events), /VPN_SECRET/);
    const stopped = value.connection.disconnect(); await value.session.stopRequest;
    await until(() => commands.includes('signal SIGTERM'));
    const before = commands;
    socket.write(">PASSWORD:Need 'Auth' username/password\nSUCCESS: signal SIGTERM\n");
    await new Promise(resolve => setTimeout(resolve, 30));
    assert.equal(commands, before);
    await value.exit(1); await stopped;
    assert.equal(value.connection.snapshot().state, 'disconnected');
    assert.equal(value.connection.snapshot().error, '');
  } finally { socket.destroy(); if (value.connection.terminal) await value.exit(1); }
});
