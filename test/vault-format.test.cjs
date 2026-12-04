const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { Vault, parseEnvelope } = require('../lib/vault.cjs');

const password = 'correct horse battery staple';

function previousContents(vault, payload = vault.payload) {
  const format = 'previous-app';
  const iv = crypto.randomBytes(12);
  const material = payload.dataEncryption ? null : vault.payload.dataEncryption;
  const key = material ? Buffer.from(material.key, 'base64') : vault.key;
  const salt = material ? material.salt : vault.salt.toString('base64');
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(`${format}:1:${vault.vaultId}`));
  const data = Buffer.concat([cipher.update(JSON.stringify(payload)), cipher.final()]);
  if (material) key.fill(0);
  return JSON.stringify({ format, version: 1, vaultId: vault.vaultId, kdf: 'scrypt-32768-8-1', salt, iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: data.toString('base64') });
}

async function fixture(context) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ternest-format-'));
  context.after(() => fs.rm(root, { recursive: true, force: true }));
  const vault = new Vault(path.join(root, 'vault'));
  await vault.initialize(password);
  await vault.put('snippet', { name: 'Disk', command: 'df -h' });
  return { root, vault };
}

test('existing authenticated vaults migrate on unlock and restore without losing data', async context => {
  const { root, vault } = await fixture(context);
  const payload = structuredClone(vault.payload);
  const previous = previousContents(vault);
  const backup = path.join(root, 'backup.previous-app');
  await fs.writeFile(backup, previous);
  await fs.writeFile(vault.filename, previous);
  vault.lock();
  await vault.unlock(password);
  assert.deepEqual(vault.payload, payload);
  assert.equal(parseEnvelope(await fs.readFile(vault.filename, 'utf8')).format, 'ternest');
  vault.lock();
  await vault.unlock(password);
  assert.deepEqual(vault.payload, payload);
  const restored = new Vault(path.join(root, 'restored'));
  await restored.initialize(password, backup);
  assert.deepEqual(restored.payload.records, payload.records);
  assert.notEqual(restored.payload.deviceId, payload.deviceId);
  assert.equal(parseEnvelope(await fs.readFile(restored.filename, 'utf8')).format, 'ternest');
  assert.equal(await fs.readFile(backup, 'utf8'), previous);
  await restored.export(path.join(root, 'backup.ternest'));
  assert.equal(parseEnvelope(await fs.readFile(path.join(root, 'backup.ternest'), 'utf8')).format, 'ternest');
});

test('wrong passwords and tampered authenticated metadata cannot trigger conversion', async context => {
  const { vault } = await fixture(context);
  const previous = previousContents(vault);
  vault.lock();
  await fs.writeFile(vault.filename, previous);
  await assert.rejects(vault.unlock('incorrect password'), /口令错误/);
  assert.equal(await fs.readFile(vault.filename, 'utf8'), previous);
  const envelope = JSON.parse(previous);
  for (const patch of [{ format: 'ternest' }, { vaultId: crypto.randomUUID() }, { tag: Buffer.alloc(16).toString('base64') }, { version: 2 }, { kdf: 'unsupported' }, { format: '../invalid' }]) {
    const text = JSON.stringify({ ...envelope, ...patch });
    await fs.writeFile(vault.filename, text);
    await assert.rejects(vault.unlock(password));
    assert.equal(vault.key, null);
    assert.equal(await fs.readFile(vault.filename, 'utf8'), text);
  }
});

test('conversion write failure keeps the original file and clears the unlocked state', async context => {
  const { vault } = await fixture(context);
  const previous = previousContents(vault);
  await fs.writeFile(vault.filename, previous);
  vault.lock();
  const persist = vault.persist;
  vault.persist = async () => { throw new Error('simulated write failure'); };
  await assert.rejects(vault.unlock(password), /simulated write failure/);
  assert.equal(vault.key, null);
  assert.equal(vault.payload, null);
  assert.equal(vault.syncDirectory, '');
  assert.equal(await fs.readFile(vault.filename, 'utf8'), previous);
  vault.persist = persist;
  await vault.unlock(password);
  assert.equal(vault.view().records[0].value.command, 'df -h');
});

test('sync reads previous device files, preserves tombstones and authenticates format labels', async context => {
  const { root, vault } = await fixture(context);
  const sync = path.join(root, 'sync');
  await fs.mkdir(sync);
  await vault.setSyncDirectory(sync);
  const record = vault.payload.records[0];
  const device = crypto.randomUUID();
  const previousFile = path.join(sync, `${vault.vaultId}.${device}.previous-app`);
  const deleted = { ...record, device, clock: record.clock + 1, deleted: true, value: {} };
  const contents = previousContents(vault, { schema: 1, records: [deleted] });
  await fs.writeFile(previousFile, contents);
  await fs.writeFile(path.join(sync, `${vault.vaultId}.${device}.tmp`), 'incomplete');
  await fs.writeFile(path.join(sync, `${vault.vaultId}.${device}.ternest.${crypto.randomUUID()}.tmp`), 'incomplete');
  assert.equal((await vault.sync()).syncError, '');
  assert.equal(vault.view().records.length, 0);
  assert.equal((await vault.sync()).syncError, '');
  assert.equal(vault.view().records.length, 0);
  assert.equal(await fs.readFile(previousFile, 'utf8'), contents);
  assert.equal(parseEnvelope(await fs.readFile(path.join(sync, `${vault.vaultId}.${vault.payload.deviceId}.ternest`), 'utf8')).format, 'ternest');
  const before = await fs.readFile(vault.filename, 'utf8');
  await fs.writeFile(previousFile, JSON.stringify({ ...JSON.parse(contents), format: 'ternest' }));
  assert.match((await vault.sync()).syncError, /口令错误|损坏/);
  assert.equal(await fs.readFile(vault.filename, 'utf8'), before);
});
