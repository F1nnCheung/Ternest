const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { Vault, derive, decode, encode, parseEnvelope } = require('../lib/vault.cjs');
const { questions } = require('../lib/vault-recovery.cjs');

const firstPassword = 'first-device-only';
const secondPassword = 'second-device-only';
const dataPassword = 'shared-data-encryption';

async function fixture(context) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ternest-passwords-'));
  const first = new Vault(path.join(root, 'first'));
  const second = new Vault(path.join(root, 'second'));
  context.after(async () => { first.lock(); second.lock(); await fs.rm(root, { recursive: true, force: true }); });
  return { root, first, second };
}

async function readBackup(filename, password) {
  const envelope = parseEnvelope(await fs.readFile(filename, 'utf8'));
  const key = await derive(password, Buffer.from(envelope.salt, 'base64'));
  try { return decode(envelope, key); } finally { key.fill(0); }
}

test('new devices choose their own local password and import only records and shared data keys', async context => {
  const { root, first, second } = await fixture(context);
  await first.initialize(firstPassword, undefined, dataPassword);
  await first.setRecovery(firstPassword, questions[0], '独有的答案2026');
  await first.put('host', { name: 'Server', address: 'example.com', username: 'tester', port: 22, auth: 'password', password: 'host-private-password' });
  const backup = path.join(root, 'backup.ternest');
  await first.export(backup);
  const contents = await fs.readFile(backup, 'utf8');
  const portable = await readBackup(backup, dataPassword);
  assert.deepEqual(Object.keys(portable).sort(), ['records', 'schema']);
  assert.equal(portable.schema, 1);
  assert.equal(first.payload.schema, 2);
  await assert.rejects(readBackup(backup, firstPassword), /口令错误/);
  await assert.rejects(second.initialize(secondPassword, backup, 'wrong-data-password'), /口令错误/);
  assert.equal(await second.exists(), false);
  await second.initialize(secondPassword, backup, dataPassword);
  assert.equal(second.view().recoveryEnabled, false);
  assert.equal(second.view().dataPasswordSet, true);
  assert.equal(second.vaultId, first.vaultId);
  assert.notDeepEqual(second.salt, first.salt);
  assert.notDeepEqual(second.key, first.key);
  assert.notEqual(second.payload.deviceId, first.payload.deviceId);
  assert.deepEqual(second.payload.records, first.payload.records);
  for (const secret of [firstPassword, secondPassword, dataPassword, first.payload.dataEncryption.key, 'host-private-password']) {
    assert.equal(contents.includes(secret), false);
    assert.equal((await fs.readFile(second.filename, 'utf8')).includes(secret), false);
    assert.equal(JSON.stringify(second.view()).includes(secret), false);
  }
  second.lock();
  await assert.rejects(second.unlock(firstPassword), /口令错误/);
  await assert.rejects(second.unlock(dataPassword), /口令错误/);
  await second.unlock(secondPassword);
  assert.equal(second.view().records[0].value.hasPassword, true);
});

test('changing or recovering a device password keeps encrypted sync working with other devices', async context => {
  const { root, first, second } = await fixture(context);
  await first.initialize(firstPassword, undefined, dataPassword);
  const record = await first.put('snippet', { name: 'Disk', command: 'df -h' });
  const backup = path.join(root, 'backup.ternest'); await first.export(backup);
  await second.initialize(secondPassword, backup, dataPassword);
  const sync = path.join(root, 'sync'); await fs.mkdir(sync);
  await first.setSyncDirectory(sync); await second.setSyncDirectory(sync);
  const identity = first.vaultId; const deviceId = first.payload.deviceId;
  await first.setRecovery(firstPassword, questions[0], '独有的答案2026');
  await first.changePassword(firstPassword, 'changed-local-password');
  assert.equal(first.vaultId, identity); assert.equal(first.payload.deviceId, deviceId);
  first.lock(); await first.recoverPassword('独有的答案2026', 'recovered-local-password');
  assert.equal(first.syncDirectory, sync);
  await first.put('snippet', { name: 'Disk updated', command: 'df -h /' }, record.id);
  assert.equal((await first.sync()).syncError, '');
  assert.equal((await second.sync()).syncError, '');
  assert.equal(second.find(record.id, 'snippet').value.command, 'df -h /');
  await second.put('snippet', {}, record.id, true); await second.sync(); await first.sync();
  assert.equal(first.view().records.length, 0);
  await first.export(path.join(root, 'after.ternest'));
  assert.equal((await readBackup(path.join(root, 'after.ternest'), dataPassword)).records[0].deleted, true);
});

test('data password rotation leaves local unlock unchanged and preserves old backups', async context => {
  const { root, first, second } = await fixture(context);
  await first.initialize(firstPassword, undefined, dataPassword);
  await first.put('snippet', { name: 'Keep', command: 'pwd' });
  const backup = path.join(root, 'old.ternest'); await first.export(backup);
  const before = await fs.readFile(backup, 'utf8');
  const sync = path.join(root, 'sync'); await fs.mkdir(sync); await first.setSyncDirectory(sync);
  const identity = first.vaultId;
  await assert.rejects(first.changeDataPassword('wrong-local-password', 'new-data-password'), /当前主口令错误/);
  await assert.rejects(first.changeDataPassword(firstPassword, 'short'), /至少需要 6/);
  await first.changeDataPassword(firstPassword, 'new-data-password');
  assert.notEqual(first.vaultId, identity); assert.equal(first.syncDirectory, '');
  assert.equal(await fs.readFile(backup, 'utf8'), before);
  await readBackup(backup, dataPassword);
  await first.export(path.join(root, 'new.ternest'));
  await assert.rejects(readBackup(path.join(root, 'new.ternest'), dataPassword), /口令错误/);
  await second.initialize(secondPassword, path.join(root, 'new.ternest'), 'new-data-password');
  first.lock(); await first.unlock(firstPassword);
  assert.equal(first.view().records[0].value.command, 'pwd');
});

test('failed data password writes roll back keys, identity, sync and encrypted contents', async context => {
  const { root, first } = await fixture(context);
  await first.initialize(firstPassword, undefined, dataPassword);
  const sync = path.join(root, 'sync'); await fs.mkdir(sync); await first.setSyncDirectory(sync);
  const previous = { id: first.vaultId, payload: structuredClone(first.payload), disk: await fs.readFile(first.filename, 'utf8') };
  const persist = first.persist;
  first.persist = async () => { throw new Error('disk full'); };
  await assert.rejects(first.changeDataPassword(firstPassword, 'new-data-password'), /disk full/);
  first.persist = persist;
  assert.equal(first.vaultId, previous.id); assert.deepEqual(first.payload, previous.payload);
  assert.equal(first.syncDirectory, sync); assert.equal(await fs.readFile(first.filename, 'utf8'), previous.disk);
  await first.export(path.join(root, 'backup.ternest')); await readBackup(path.join(root, 'backup.ternest'), dataPassword);
});

test('legacy vault migration retains old data password and sync identity after changing local unlock', async context => {
  const { root, first, second } = await fixture(context);
  const salt = crypto.randomBytes(16); const key = await derive(firstPassword, salt); const identity = crypto.randomUUID();
  const sync = path.join(root, 'sync'); await fs.mkdir(sync);
  const payload = { schema: 1, records: [], deviceId: crypto.randomUUID(), syncDirectory: sync };
  await fs.mkdir(first.directory);
  await fs.writeFile(first.filename, encode(payload, key, salt, identity));
  key.fill(0);
  await first.unlock(firstPassword);
  assert.equal(first.view().dataPasswordSet, false);
  await first.changePassword(firstPassword, 'new-local-password');
  assert.equal(first.vaultId, identity); assert.equal(first.syncDirectory, sync);
  assert.equal((await first.sync()).syncError, '');
  const backup = path.join(root, 'legacy-data.ternest'); await first.export(backup);
  await second.initialize(secondPassword, backup, firstPassword);
  await second.setSyncDirectory(sync);
  const record = await second.put('snippet', { name: 'Shared', command: 'pwd' });
  await second.sync(); await first.sync();
  assert.equal(first.find(record.id, 'snippet').value.command, 'pwd');
});

test('legacy recovery before first unlock preserves the original backup password', async context => {
  const { root, first, second } = await fixture(context);
  await first.initialize(firstPassword);
  await first.setRecovery(firstPassword, questions[0], '独有的答案2026');
  const legacy = { ...first.payload, schema: 1 };
  delete legacy.dataEncryption;
  await fs.writeFile(first.filename, encode(legacy, first.key, first.salt, first.vaultId, legacy.recoveryMaterial));
  first.lock();
  await first.recoverPassword('独有的答案2026', 'recovered-local-password');
  assert.equal(first.payload.schema, 2);
  assert.equal(first.view().dataPasswordSet, false);
  const backup = path.join(root, 'recovered-legacy.ternest'); await first.export(backup);
  await second.initialize(secondPassword, backup, firstPassword);
  first.lock(); await first.unlock('recovered-local-password');
  assert.equal(first.view().recoveryEnabled, true);
});
