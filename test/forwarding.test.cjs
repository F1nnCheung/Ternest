const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { Client } = require('ssh2');
const { PortForwarder } = require('../lib/forwarding.cjs');
const validation = require('../lib/validation.cjs');
const { startForwardServer, roundtrip } = require('./helpers/forward-server.cjs');

test('local and remote SSH TCP forwarding preserve binary bytes and release listening ports', { timeout: 30000 }, async context => {
  const server = await startForwardServer();
  const client = new Client();
  const updates = [];
  await new Promise((resolve, reject) => client.on('ready', resolve).on('error', reject).connect({ host: '127.0.0.1', port: server.port, username: 'tester', password: 'forward-test-password', hostVerifier: () => true }));
  const manager = new PortForwarder(client, message => updates.push(message));
  context.after(async () => { manager.close(); client.destroy(); await server.close(); });
  const config = { hostId: crypto.randomUUID(), kind: 'local', listenHost: '127.0.0.1', listenPort: 0, targetHost: '127.0.0.1', targetPort: server.echoPort };
  const bytes = crypto.randomBytes(256 * 1024 + 73);
  const localId = crypto.randomUUID();
  const local = await manager.start(localId, config);
  assert.ok(local.port > 0);
  assert.deepEqual(await roundtrip(local.port, bytes), bytes);
  await assert.rejects(() => manager.start(localId, config), /已启动/);
  await assert.rejects(() => manager.start(crypto.randomUUID(), { ...config, listenPort: local.port }), /EADDRINUSE/);
  const remoteId = crypto.randomUUID();
  const remote = await manager.start(remoteId, { ...config, kind: 'remote' });
  assert.deepEqual(await roundtrip(remote.port, bytes), bytes);
  await manager.stop(remoteId);
  await assert.rejects(() => roundtrip(remote.port, bytes));
  await manager.stop(localId);
  await assert.rejects(() => roundtrip(local.port, bytes));
  assert.equal(manager.list().length, 0);
  assert.ok(updates.some(item => item.connections > 0));
  assert.equal(server.authentications(), 1);
});

test('forwarding close stops listeners and rejects new starts; validation limits listeners to loopback', { timeout: 20000 }, async context => {
  const server = await startForwardServer();
  const client = new Client();
  await new Promise((resolve, reject) => client.on('ready', resolve).on('error', reject).connect({ host: '127.0.0.1', port: server.port, username: 'tester', password: 'forward-test-password', hostVerifier: () => true }));
  const manager = new PortForwarder(client);
  context.after(async () => { manager.close(); client.destroy(); await server.close(); });
  const config = { hostId: crypto.randomUUID(), kind: 'local', listenHost: '127.0.0.1', listenPort: 0, targetHost: '127.0.0.1', targetPort: server.echoPort };
  assert.throws(() => validation.forward({ ...config, listenHost: '0.0.0.0' }));
  assert.throws(() => validation.forward({ ...config, targetPort: 65536 }));
  const started = await manager.start(crypto.randomUUID(), config);
  manager.close();
  await assert.rejects(() => roundtrip(started.port, Buffer.from('closed')));
  await assert.rejects(() => manager.start(crypto.randomUUID(), config), /断开/);
});
