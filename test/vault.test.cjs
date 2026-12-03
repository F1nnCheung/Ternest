const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { Vault, mergeRecords } = require('../lib/vault.cjs');

test('six-character master passwords create, unlock and restore a vault; shorter passwords are rejected', async context => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ternest-password-'));
  context.after(() => fs.rm(root, { recursive: true, force: true }));
  const vault = new Vault(path.join(root, 'original'));
  context.after(() => vault.lock());
  await assert.rejects(vault.initialize('abcde'), /至少 6 个字符/);
  assert.equal(await vault.exists(), false);
  await vault.initialize('Ab3!x9');
  await vault.put('snippet', { name: 'Disk usage', command: 'df -h' });
  const backup = path.join(root, 'backup.ternest');
  await vault.export(backup);
  vault.lock();
  await assert.rejects(vault.unlock('wrong!'), /口令错误/);
  await vault.unlock('Ab3!x9');
  assert.equal(vault.view().records[0].value.command, 'df -h');
  const restored = new Vault(path.join(root, 'restored'));
  context.after(() => restored.lock());
  await restored.initialize('Ab3!x9', backup);
  assert.equal(restored.view().records[0].value.command, 'df -h');
});

test('forwarding rules remain encrypted and survive backup restore', async context => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ternest-forward-vault-'));
  context.after(() => fs.rm(root, { recursive: true, force: true }));
  const first = new Vault(path.join(root, 'first'));
  await first.initialize('correct horse battery staple');
  const host = await first.put('host', { name: 'Forward host', address: 'example.com', username: 'tester', port: 22, auth: 'agent' });
  const rule = await first.put('forward', { name: 'Private database tunnel', hostId: host.id, kind: 'local', listenHost: '127.0.0.1', listenPort: 5433, targetHost: 'database.internal', targetPort: 5432 });
  const backup = path.join(root, 'backup.ternest');
  await first.export(backup);
  assert.equal((await fs.readFile(backup, 'utf8')).includes('database.internal'), false);
  const second = new Vault(path.join(root, 'second'));
  await second.initialize('correct horse battery staple', backup);
  assert.deepEqual(second.find(rule.id, 'forward').value, rule.value);
  second.lock(); await second.unlock('correct horse battery staple');
  assert.equal(second.find(rule.id, 'forward').value.targetPort, 5432);
  const sync = path.join(root, 'sync'); await fs.mkdir(sync);
  await first.setSyncDirectory(sync); await second.setSyncDirectory(sync);
  await second.put('forward', { ...rule.value, targetPort: 6432 }, rule.id);
  await second.sync(); await first.sync();
  assert.equal(first.find(rule.id, 'forward').value.targetPort, 6432);
});

test('vault encrypts, unlocks and merges records', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'ternest-'));
  const vault = new Vault(directory);
  await vault.initialize('correct horse battery staple');
  const host = await vault.put('host', { name: 'Prod', address: 'server.example', username: 'root', port: 22, auth: 'agent', group: '', notes: '', favorite: false });
  assert.equal(vault.view().records[0].value.name, 'Prod');
  vault.lock();
  await assert.rejects(() => vault.unlock('wrong password'), /口令错误/);
  await vault.unlock('correct horse battery staple');
  assert.equal(vault.find(host.id, 'host').value.address, 'server.example');
  const newer = { ...host, clock: host.clock + 1, device: '11111111-1111-4111-8111-111111111111', value: { ...host.value, name: 'Production' } };
  assert.equal(mergeRecords([host], [newer])[0].value.name, 'Production');
});

test('sync uses independent encrypted device files', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ternest-sync-'));
  const sync = path.join(root, 'sync'); await fs.mkdir(sync);
  const first = new Vault(path.join(root, 'a')); await first.initialize('correct horse battery staple'); await first.setSyncDirectory(sync);
  await first.put('snippet', { name: 'Disk', command: 'df -h' }); await first.sync();
  const second = new Vault(path.join(root, 'b')); await second.initialize('correct horse battery staple', path.join(root, 'a', 'local.vault')); await second.setSyncDirectory(sync); await second.sync();
  assert.equal(second.view().records[0].value.command, 'df -h');
  assert.equal((await fs.readdir(sync)).filter(name => name.endsWith('.ternest')).length, 2);
});

test('concurrent edits converge and deletion does not resurrect', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ternest-concurrent-'));
  const sync = path.join(root, 'sync'); await fs.mkdir(sync);
  const first = new Vault(path.join(root, 'a')); await first.initialize('correct horse battery staple');
  const item = await first.put('snippet', { name: 'Disk', command: 'df -h' });
  const backup = path.join(root, 'backup.ternest'); await first.export(backup);
  const second = new Vault(path.join(root, 'b')); await second.initialize('correct horse battery staple', backup);
  await first.setSyncDirectory(sync); await second.setSyncDirectory(sync);
  await first.put('snippet', { name: 'Disk A', command: 'df -h /' }, item.id);
  await second.put('snippet', { name: 'Disk B', command: 'df -h /tmp' }, item.id);
  await first.sync(); await second.sync(); await first.sync();
  assert.deepEqual(first.payload.records, second.payload.records);
  await second.put('snippet', {}, item.id, true); await second.sync(); await first.sync();
  assert.equal(first.view().records.length, 0);
  await first.sync(); await second.sync();
  assert.equal(second.view().records.length, 0);
});

test('tampered sync ciphertext fails without overwriting local records', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ternest-tamper-'));
  const sync = path.join(root, 'sync'); await fs.mkdir(sync);
  const vault = new Vault(path.join(root, 'local')); await vault.initialize('correct horse battery staple');
  await vault.put('snippet', { name: 'Disk', command: 'df -h' }); await vault.setSyncDirectory(sync);
  const filename = path.join(sync, (await fs.readdir(sync))[0]);
  const corrupted = JSON.parse(await fs.readFile(filename, 'utf8'));
  corrupted.tag = Buffer.alloc(16).toString('base64'); await fs.writeFile(filename, JSON.stringify(corrupted));
  const localBefore = await fs.readFile(vault.filename, 'utf8');
  const state = await vault.sync();
  assert.match(state.syncError, /口令错误|损坏/);
  assert.equal(await fs.readFile(vault.filename, 'utf8'), localBefore);
  assert.equal(vault.view().records[0].value.command, 'df -h');
});

test('public view excludes password and private key; credentials survive restore', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ternest-secrets-'));
  const vault = new Vault(path.join(root, 'a')); await vault.initialize('correct horse battery staple');
  const key = await vault.put('key', { name: 'Test key', privateKey: 'private-key-fixture' });
  const host = await vault.put('host', { name: 'Server', address: 'example.com', username: 'root', port: 22, auth: 'password', password: 'secret-password-fixture' });
  assert.equal(vault.view().records.find(item => item.id === host.id).value.hasPassword, true);
  assert.doesNotMatch(JSON.stringify(vault.view()), /secret-password-fixture|private-key-fixture/);
  const backup = path.join(root, 'backup.ternest'); await vault.export(backup);
  assert.doesNotMatch(await fs.readFile(backup, 'utf8'), /secret-password-fixture|private-key-fixture|example.com/);
  const second = new Vault(path.join(root, 'b')); await second.initialize('correct horse battery staple', backup);
  assert.equal(second.find(key.id, 'key').value.privateKey, 'private-key-fixture');
  assert.equal(second.find(host.id, 'host').value.password, 'secret-password-fixture');
  assert.notEqual(vault.payload.deviceId, second.payload.deviceId);
});

test('offline sync failure preserves newly saved local records', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ternest-offline-'));
  const vault = new Vault(path.join(root, 'local')); await vault.initialize('correct horse battery staple');
  await vault.setSyncDirectory(path.join(root, 'missing'));
  await vault.put('snippet', { name: 'Disk', command: 'df -h' });
  assert.ok((await vault.sync()).syncError);
  vault.lock(); await vault.unlock('correct horse battery staple');
  assert.equal(vault.view().records[0].value.command, 'df -h');
});
