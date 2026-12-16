const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');
const { vpnProfile, vpnCredentials, vpnRuntime, VpnConnection } = require('../lib/vpn.cjs');
const { Vault } = require('../lib/vault.cjs');

const configuration = 'client\ndev tun\nproto udp\nremote vpn.example.com 1194\nauth-user-pass\n<ca>\nTEST_CERTIFICATE\n</ca>\n<key>\nPRIVATE_TEST_MATERIAL\n</key>\n';
const privateKey = Buffer.alloc(32, 1).toString('base64');
const publicKey = Buffer.alloc(32, 2).toString('base64');
const wireguardConfiguration = `[Interface]\nPrivateKey = ${privateKey}\nAddress = 10.8.0.2/32, fd00::2/128\nDNS = 10.8.0.1\n\n[Peer]\nPublicKey = ${publicKey}\nAllowedIPs = 0.0.0.0/0, ::/0\nEndpoint = vpn.example.com:51820\nPersistentKeepalive = 25\n`;
test('VPN credentials validate, remain encrypted in backup and stay outside public state', async context => {
  for (const invalid of [{ username: 'user\nunsafe' }, { password: 'password\runsafe' }, { savePassword: 'yes' }, { password: 1 }]) assert.throws(() => vpnCredentials(invalid), /格式/);
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ternest-vpn-credentials-'));
  context.after(() => fs.rm(root, { recursive: true, force: true }));
  const vault = new Vault(path.join(root, 'source')); await vault.initialize('correct horse battery staple');
  const item = await vault.put('vpn', vpnProfile({ name: 'Credentials', config: configuration, username: 'vpn-user', password: 'VPN_SECRET_FIXTURE', savePassword: true }));
  const publicValue = vault.view().records[0].value;
  assert.equal(publicValue.username, 'vpn-user'); assert.equal(publicValue.hasPassword, true); assert.equal(publicValue.savePassword, true);
  assert.equal(publicValue.password, undefined); assert.equal(publicValue.config, undefined);
  const backup = path.join(root, 'backup.ternest'); await vault.export(backup);
  assert.doesNotMatch(await fs.readFile(backup, 'utf8'), /VPN_SECRET_FIXTURE|vpn-user/);
  const restored = new Vault(path.join(root, 'restored')); await restored.initialize('correct horse battery staple', backup);
  assert.equal(restored.find(item.id, 'vpn').value.password, 'VPN_SECRET_FIXTURE');
  await restored.put('vpn', { ...restored.find(item.id, 'vpn').value, password: '', savePassword: false }, item.id);
  assert.equal(restored.view().records[0].value.hasPassword, false);
});

test('macOS autofill handles split VPN prompts without sending VPN credentials to sudo', async () => {
  let dataListener; let exitListener;
  const sent = [];
  const connection = new VpnConnection({ notify() {}, runtime: async () => ({ supported: true, available: true, executable: '/test/client' }), macSession: async () => ({ onData: callback => { dataListener = callback; }, onExit: callback => { exitListener = callback; }, write: data => sent.push(data) }) });
  await connection.connect('credentials', { name: 'Test', config: configuration, username: 'stored-user', password: 'stored-secret', savePassword: true });
  dataListener('macOS administrator password: '); assert.equal(sent.length, 0);
  dataListener('\r\nEnter Auth User'); dataListener('name: '); assert.deepEqual(sent, ['stored-user\r']);
  dataListener('\r\nEnter Auth Password: '); assert.deepEqual(sent, ['stored-user\r', 'stored-secret\r']);
  assert.doesNotMatch(connection.snapshot().output, /stored-secret/);
  dataListener('\r\nAUTH_FAILED\r\nEnter Auth Password: '); assert.equal(sent.length, 2);
  connection.clearCredentials(); assert.deepEqual(connection.credentials, {});
  await exitListener({ exitCode: 1 });
});
test('VPN imports only a constrained client profile and rejects privileged execution directives', () => {
  const value = vpnProfile({ name: '  Example  ', config: configuration });
  assert.equal(value.name, 'Example');
  assert.deepEqual(value.endpoints, ['vpn.example.com:1194']);
  assert.match(value.config, /remote-cert-tls server/);
  assert.deepEqual(vpnProfile(value), value);
  assert.equal(value.protocol, 'ovpn');
  assert.match(value.config, /allow-compression no/);
  assert.deepEqual(vpnProfile({ name: 'Example', config: configuration.replace('proto udp', 'proto udp # inline comment') }), { ...value, name: 'Example' });
  const tcp = vpnProfile({ name: 'TCP', config: configuration.replace('proto udp', 'proto tcp').replace('remote vpn.example.com 1194', 'remote vpn.example.com 1194 tcp') });
  assert.match(tcp.config, /proto tcp-client/);
  assert.match(tcp.config, /remote vpn.example.com 1194 tcp-client/);
  assert.deepEqual(vpnProfile(tcp), tcp);
  for (const option of ['up /tmp/script', 'down /tmp/script', 'plugin /tmp/plugin', 'config /tmp/config', 'log /tmp/root-file', 'management 127.0.0.1 1234', 'auth-user-pass /tmp/password', 'script-security 2', 'setenv PATH /tmp', 'iproute /tmp/script', 'daemon', 'ca /tmp/certificate']) assert.throws(() => vpnProfile({ name: 'Bad', config: configuration + option }), /VPN/);
  assert.throws(() => vpnProfile({ name: 'Bad', config: configuration.replace('dev tun', 'dev tap') }), /tun/);
  assert.throws(() => vpnProfile({ name: 'Bad', config: configuration.replace('<ca>', '<connection>') }), /VPN/);
  assert.throws(() => vpnProfile({ name: 'Bad', config: configuration.replace('1194', '70000') }), /VPN/);
  assert.throws(() => vpnProfile({ name: 'Bad', config: 'a'.repeat(1024 * 1024 + 1) }), /VPN/);
  assert.throws(() => vpnProfile({ name: 'Bad', config: configuration + 'allow-compression yes' }), /VPN/);
  assert.throws(() => vpnProfile({ name: 'Bad', protocol: 'unsupported', config: configuration }), /VPN/);
});

test('legacy server certificate checks normalize to one modern check and reject unsafe roles', () => {
  const expected = vpnProfile({ name: 'Example', config: configuration });
  for (const option of ['ns-cert-type server', 'ns-cert-type "server" # legacy certificate check', "ns-cert-type 'server' ; legacy certificate check", 'ns-cert-type\tserver', 'ns-cert-type server\nremote-cert-tls server', 'remote-cert-tls server\nns-cert-type server\nns-cert-type server']) {
    const normalized = vpnProfile({ name: 'Example', config: configuration + option + '\n' });
    assert.deepEqual(normalized, expected);
    assert.doesNotMatch(normalized.config, /^ns-cert-type\b/m);
    assert.equal(normalized.config.match(/^remote-cert-tls server$/gm).length, 1);
    assert.deepEqual(vpnProfile(normalized), normalized);
  }
  for (const option of ['ns-cert-type', 'ns-cert-type server extra', 'ns-cert-type client', 'ns-cert-type none', 'ns-cert-type server\nremote-cert-tls client', 'remote-cert-tls server\nns-cert-type client', 'ns-cert-type client\nns-cert-type server']) {
    assert.throws(() => vpnProfile({ name: 'Invalid', config: configuration + option + '\n' }), /VPN/);
  }
});

test('VPN state follows the managed process and disconnect waits for cleanup', async () => {
  const events = [];
  const input = [];
  let dataListener;
  let exitListener;
  let processArgs;
  const connection = new VpnConnection({
    notify: value => events.push(value), runtime: async () => ({ supported: true, available: true, executable: '/test/client' }),
    macSession: async options => {
      processArgs = options;
      return { onData: callback => { dataListener = callback; }, onExit: callback => { exitListener = callback; }, write: value => { input.push(value); if (value === '\x03') setImmediate(() => exitListener({ exitCode: 0 })); }, resize() {} };
    }
  });
  await connection.connect('test-profile', { name: 'Example', config: configuration + 'ns-cert-type server\n' });
  try {
    assert.equal(connection.snapshot().state, 'connecting');
    assert.equal(connection.snapshot().active, true);
    assert.equal(processArgs.profile.protocol, 'ovpn');
    const runtimeConfig = processArgs.profile.config;
    assert.doesNotMatch(runtimeConfig, /^ns-cert-type\b/m);
    assert.match(runtimeConfig, /^remote-cert-tls server$/m);
    assert.equal(processArgs.password, undefined);
    await assert.rejects(connection.connect('other', { name: 'Other', config: configuration }), /断开/);
    dataListener('Initialization Sequence '); dataListener('Completed\r\n');
    assert.equal(connection.snapshot().state, 'connected');
    dataListener('SIGUSR1[soft,ping-restart] received, process restarting\r\n');
    assert.equal(connection.snapshot().state, 'connecting');
    dataListener('Restart pause, 1 second(s)\r\n');
    assert.equal(connection.snapshot().state, 'connecting');
    dataListener('Initialization Sequence Completed\r\n');
    assert.equal(connection.snapshot().state, 'connected');
    dataListener('AUTH_FAILED\r\n');
    assert.match(connection.snapshot().error, /认证失败/);
    dataListener('SIGUSR1 restart\r\nInitialization Sequence Completed\r\n');
    assert.equal(connection.snapshot().error, '');
    connection.input('password\r');
    assert.ok(!connection.snapshot().output.includes('password'));
    const disconnecting = connection.disconnect();
    const duplicateDisconnect = connection.disconnect();
    await disconnecting; await duplicateDisconnect;
    assert.equal(connection.snapshot().state, 'disconnected');
    assert.equal(connection.snapshot().active, false);
    assert.equal(input.at(-1), '\x03');
    assert.equal(input.filter(value => value === '\x03').length, 1);
    assert.ok(events.some(value => value.state === 'disconnecting'));
  } finally { if (connection.terminal) await connection.disconnect(); }
});

test('VPN stop timeout retains active state, permits retry, and never autofills or accepts credentials while stopping', async context => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  let data; let exit; const sent = [];
  const connection = new VpnConnection({ notify() {}, runtime: async () => ({ supported: true, available: true }), macSession: async () => ({
    onData: callback => { data = callback; }, onExit: callback => { exit = callback; }, write: value => sent.push(value)
  }) });
  await connection.connect('test', { name: 'Example', config: configuration, username: 'saved-user', password: 'secret', savePassword: true });
  const stopped = connection.disconnect();
  const rejected = assert.rejects(stopped, /请重试断开/);
  data('\r\nEnter Auth Username: '); data('\r\nEnter Auth Password: ');
  connection.input('must-not-send\r');
  assert.deepEqual(sent, ['\x03']);
  context.mock.timers.tick(8001); await rejected;
  assert.equal(connection.snapshot().state, 'error');
  assert.equal(connection.snapshot().active, true);
  const retry = connection.disconnect();
  assert.equal(connection.snapshot().state, 'disconnecting');
  exit({ exitCode: 0 }); await retry;
  assert.equal(connection.snapshot().state, 'disconnected');
  assert.equal(connection.snapshot().error, '');
});

test('VPN config and private material stay encrypted and absent from public views', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ternest-vpn-vault-'));
  try {
    const vault = new Vault(path.join(root, 'source'));
    await vault.initialize('correct horse battery staple');
    await vault.put('vpn', vpnProfile({ name: 'Example', config: configuration + 'ns-cert-type server\n' }));
    await vault.put('vpn', vpnProfile({ name: 'WireGuard', config: wireguardConfiguration }));
    assert.ok(!JSON.stringify(vault.view()).includes('PRIVATE_TEST_MATERIAL'));
    assert.equal(vault.view().records[0].value.config, undefined);
    assert.equal(vault.view().records.find(item => item.value.name === 'WireGuard').value.protocol, 'wireguard');
    assert.ok(!JSON.stringify(vault.view()).includes(privateKey));
    assert.ok(!(await fs.readFile(vault.filename, 'utf8')).includes(privateKey));
    assert.ok(!(await fs.readFile(vault.filename, 'utf8')).includes('vpn.example.com'));
    const backup = path.join(root, 'backup.ternest');
    await vault.export(backup);
    const restored = new Vault(path.join(root, 'restore'));
    await restored.initialize('correct horse battery staple', backup);
    assert.ok(restored.view().records.some(item => item.value.name === 'Example'));
    assert.match(restored.payload.records.find(item => item.value.name === 'Example').value.config, /PRIVATE_TEST_MATERIAL/);
    assert.doesNotMatch(restored.payload.records.find(item => item.value.name === 'Example').value.config, /^ns-cert-type\b/m);
    assert.match(restored.payload.records.find(item => item.value.name === 'Example').value.config, /^remote-cert-tls server$/m);
    assert.equal(restored.view().records.find(item => item.value.name === 'WireGuard').value.protocol, 'wireguard');
    assert.match(restored.payload.records.find(item => item.value.name === 'WireGuard').value.config, /PrivateKey/);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test('VPN never starts a privileged process without a compatible installed component', async () => {
  let launches = 0;
  for (const runtime of [{ supported: false, available: false }, { supported: true, available: false }]) {
    const connection = new VpnConnection({ notify() {}, macSession() { launches++; }, runtime: async () => runtime });
    for (const config of [configuration, wireguardConfiguration]) {
      await assert.rejects(connection.connect('example', { name: 'Example', config }), /VPN/);
      assert.equal(connection.state, 'disconnected');
    }
  }
  assert.equal(launches, 0);
});

test('WireGuard validates standard profiles, normalizes peers and rejects scripts or unsafe values', () => {
  const value = vpnProfile({ name: ' WG ', config: wireguardConfiguration });
  assert.equal(value.protocol, 'wireguard');
  assert.equal(value.name, 'WG');
  assert.deepEqual(value.endpoints, ['vpn.example.com:51820']);
  assert.deepEqual(vpnProfile(value), value);
  const second = `\n[Peer]\nPublicKey = ${Buffer.alloc(32, 3).toString('base64')}\nAllowedIPs = 10.9.0.0/16\nEndpoint = [2001:db8::1]:51820\n`;
  assert.equal(vpnProfile({ name: 'Multi', config: wireguardConfiguration + second }).endpoints.length, 2);
  for (const extra of ['PreUp = touch /tmp/script', 'PostUp = bad', 'PreDown = bad', 'PostDown = bad', 'SaveConfig = true', 'Table = 123', 'PrivateKey = bad']) {
    assert.throws(() => vpnProfile({ name: 'Bad', config: wireguardConfiguration.replace('[Peer]', `${extra}\n[Peer]`) }), /WireGuard/);
  }
  for (const [source, replacement] of [[privateKey, 'bad'], ['10.8.0.2/32', '10.8.0.2/33'], ['::/0', '::/129'], ['vpn.example.com:51820', 'vpn.example.com:70000'], ['vpn.example.com:51820', '$(touch /tmp/script):51820'], ['DNS = 10.8.0.1', 'DNS = $(bad)'], ['PersistentKeepalive = 25', 'PersistentKeepalive = -1']]) {
    assert.throws(() => vpnProfile({ name: 'Bad', config: wireguardConfiguration.replace(source, replacement) }), /WireGuard/);
  }
  assert.throws(() => vpnProfile({ name: 'Bad', config: wireguardConfiguration.replace(/Endpoint = .+\n/, '') }), /WireGuard/);
  assert.throws(() => vpnProfile({ name: 'Bad', protocol: 'wireguard', config: configuration }), /WireGuard/);
  assert.throws(() => vpnProfile({ name: 'Bad', config: wireguardConfiguration + second.replace(Buffer.alloc(32, 3).toString('base64'), publicKey) }), /WireGuard/);
});

test('WireGuard connects through a supervised engine, keeps cleanup failures active and retries disconnect', async () => {
  let processArgs;
  let dataListener;
  let exitListener;
  let disconnects = 0;
  let requestedProtocol;
  const events = [];
  const connection = new VpnConnection({
    notify: value => events.push(value),
    runtime: async protocol => { requestedProtocol = protocol; return { supported: true, available: true, executable: '/test/wg-quick', shellExecutable: '/test/bash', userspaceExecutable: '/test/wireguard-go', searchPath: '/test:/usr/bin:/bin' }; },
    macSession: async options => {
      processArgs = options;
      return { onData: callback => { dataListener = callback; }, onExit: callback => { exitListener = callback; }, resize() {}, write: value => {
        if (value !== '\x03') return;
        disconnects++;
        if (disconnects === 1) setImmediate(() => dataListener(`${processArgs.marker}_CLEANUP_FAILED\r\n`));
        else setImmediate(() => exitListener({ exitCode: 0 }));
      } };
    }
  });
  await connection.connect('wg', { name: 'WG', config: wireguardConfiguration });
  try {
    assert.equal(requestedProtocol, 'wireguard');
    assert.equal(processArgs.profile.protocol, 'wireguard');
    assert.match(processArgs.profile.config, /PrivateKey/);
    dataListener('Initialization Sequence Completed\r\n');
    assert.equal(connection.state, 'connecting');
    dataListener(`${processArgs.marker}_READY\r\n`);
    assert.equal(connection.state, 'connected');
    const firstDisconnect = connection.disconnect();
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(connection.state, 'error');
    assert.equal(connection.snapshot().active, true);
    assert.match(connection.snapshot().error, /清理失败/);
    await assert.rejects(connection.connect('other', { name: 'Other', config: configuration }), /断开/);
    await connection.disconnect();
    await firstDisconnect;
    assert.equal(connection.state, 'disconnected');
    assert.equal(connection.snapshot().active, false);
    assert.ok(events.some(event => event.state === 'error' && event.active));
  } finally { if (connection.terminal) await exitListener({ exitCode: 1 }); }
});

test('VPN reserves startup before async engine discovery and can cancel before privilege escalation', async () => {
  let resolveRuntime;
  let launches = 0;
  const connection = new VpnConnection({ notify() {}, macSession() { launches++; }, runtime: () => new Promise(resolve => { resolveRuntime = resolve; }) });
  const startup = connection.connect('first', { name: 'Example', config: configuration });
  await assert.rejects(connection.connect('second', { name: 'Example', config: configuration }), /断开/);
  const stopping = connection.disconnect();
  resolveRuntime({ supported: true, available: true, executable: '/test/client' });
  await startup; await stopping;
  assert.equal(connection.state, 'disconnected');
  assert.equal(launches, 0);
  await assert.rejects(vpnRuntime('invalid'), /协议/);
});

test('WireGuard supervisor runs cleanup, stays alive on failure and exits after a successful retry', { skip: process.platform === 'win32', timeout: 15000 }, async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ternest-wg-supervisor-'));
  const engine = path.join(root, 'engine');
  const config = path.join(root, 'tnwg.conf');
  await fs.copyFile(path.join(__dirname, 'helpers/wireguard-engine.sh'), engine);
  await fs.chmod(engine, 0o700);
  await fs.writeFile(config, 'test');
  const child = spawn('/bin/sh', [path.join(__dirname, '../lib/wireguard-session.sh'), engine, config, 'TEST_MARKER'], { stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  child.stdout.on('data', data => { output += data.toString(); });
  child.stderr.on('data', data => { output += data.toString(); });
  const exited = new Promise((resolve, reject) => { child.once('exit', resolve); child.once('error', reject); });
  async function waitFor(text) {
    const deadline = Date.now() + 5000;
    while (!output.includes(text)) {
      if (Date.now() > deadline || child.exitCode !== null) throw new Error('Missing supervisor output: ' + text + ' ' + output);
      await new Promise(resolve => setTimeout(resolve, 20));
    }
  }
  try {
    await waitFor('TEST_MARKER_READY');
    await fs.access(config + '.active');
    await fs.writeFile(config + '.fail-down', 'fail once');
    child.kill('SIGTERM');
    await waitFor('TEST_MARKER_CLEANUP_FAILED');
    assert.equal(child.exitCode, null);
    await fs.access(config + '.active');
    await fs.rm(config + '.fail-down');
    child.kill('SIGTERM');
    assert.equal(await exited, 0);
    await assert.rejects(fs.access(config + '.active'));
    await fs.writeFile(config + '.fail-start', 'fail startup');
    const failed = spawn('/bin/sh', [path.join(__dirname, '../lib/wireguard-session.sh'), engine, config, 'TEST_FAILED'], { stdio: ['ignore', 'pipe', 'pipe'] });
    let failedOutput = '';
    failed.stdout.on('data', data => { failedOutput += data.toString(); });
    const failureCode = await new Promise((resolve, reject) => { failed.once('exit', resolve); failed.once('error', reject); });
    assert.equal(failureCode, 1);
    assert.ok(!failedOutput.includes('TEST_FAILED_READY'));
    await assert.rejects(fs.access(config + '.active'));
  } finally {
    if (child.exitCode === null) { child.kill('SIGKILL'); await exited; }
    await fs.rm(root, { recursive: true, force: true });
  }
});
