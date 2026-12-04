const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { Vault } = require('../lib/vault.cjs');
const { WorkspaceAccess } = require('../lib/workspace-access.cjs');
const { questions } = require('../lib/vault-recovery.cjs');
const { WorkspacePolicy, validatePreferences } = require('../lib/preferences.cjs');

function storage() {
  const key = crypto.randomBytes(32);
  return {
    isEncryptionAvailable: () => true,
    encryptString(value) { const iv = crypto.randomBytes(12); const cipher = crypto.createCipheriv('aes-256-gcm', key, iv); const bytes = Buffer.concat([cipher.update(value), cipher.final()]); return Buffer.concat([iv, cipher.getAuthTag(), bytes]); },
    decryptString(value) { const cipher = crypto.createDecipheriv('aes-256-gcm', key, value.subarray(0, 12)); cipher.setAuthTag(value.subarray(12, 28)); return Buffer.concat([cipher.update(value.subarray(28)), cipher.final()]).toString(); }
  };
}

async function fixture(context) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ternest-access-'));
  const vault = new Vault(path.join(root, 'vault')); const secureStorage = storage();
  context.after(async () => { vault.lock(); await fs.rm(root, { recursive: true, force: true }); });
  return { root, vault, secureStorage, access: new WorkspaceAccess(vault, secureStorage) };
}

test('new installation opens without user passwords and returns after restart using protected device access', async context => {
  const { vault, access, secureStorage } = await fixture(context);
  await access.open(); assert.equal(access.enabled, false); assert.equal(vault.view().workspaceLockEnabled, false);
  assert.equal(vault.view().recoveryEnabled, false); assert.equal(vault.view().dataPasswordSet, false);
  const host = await vault.put('host', { name: 'Stored', address: 'example.com', username: 'test', port: 22, auth: 'password', password: 'private-password' });
  assert.equal((await fs.readFile(vault.filename, 'utf8')).includes('private-password'), false);
  vault.lock(); const restarted = new WorkspaceAccess(vault, secureStorage); await restarted.open();
  assert.equal(restarted.enabled, false); assert.equal(vault.find(host.id, 'host').value.password, 'private-password');
});

test('lock toggle preserves the password and security question through passwordless restarts', async context => {
  const { vault, access, secureStorage } = await fixture(context); await access.open();
  await assert.rejects(access.enable({ password: 'secret1', confirmation: 'other', question: questions[0], answer: 'answer1' }), /不一致/);
  await assert.rejects(access.enable({ password: 'secret1', confirmation: 'secret1', question: 'unknown', answer: 'answer1' }), /预设/);
  await access.enable({ password: 'secret1', confirmation: 'secret1', question: questions[0], answer: 'answer1' });
  assert.equal(access.enabled, true); assert.equal(vault.view().recoveryEnabled, true);
  vault.lock(); const restarted = new WorkspaceAccess(vault, secureStorage); await restarted.open();
  assert.equal(restarted.enabled, true); assert.equal(vault.key, null);
  await vault.unlock('secret1'); await restarted.disable();
  assert.equal(restarted.enabled, false); assert.equal(vault.view().recoveryEnabled, true);
  assert.equal(vault.view().workspaceLockConfigured, true);
  vault.lock(); await restarted.open(); assert.equal(vault.view().workspaceLockEnabled, false);
  await restarted.enable(); assert.equal(restarted.enabled, true); assert.equal(vault.deviceAccess, null);
  vault.lock(); await restarted.open(); assert.equal(vault.key, null);
  await assert.rejects(vault.unlock('wrong'));
  await vault.unlock('secret1'); vault.lock();
  await vault.recoverPassword('answer1', 'new-secret');
  vault.lock(); await vault.unlock('new-secret');
  await restarted.disable(); vault.lock(); await restarted.open(); await restarted.enable();
  vault.lock(); await vault.unlock('new-secret');
});

test('failed lock transitions keep existing file, key and access mode intact', async context => {
  const { vault, access } = await fixture(context); await access.open();
  const original = await fs.readFile(vault.filename, 'utf8'); const persist = vault.persist;
  vault.persist = async () => { throw new Error('disk full'); };
  await assert.rejects(access.enable({ password: 'secret1', confirmation: 'secret1', question: questions[0], answer: 'answer1' }), /disk full/);
  assert.equal(access.enabled, false); assert.ok(vault.deviceAccess); assert.equal(await fs.readFile(vault.filename, 'utf8'), original);
  vault.persist = persist; await access.enable({ password: 'secret1', confirmation: 'secret1', question: questions[0], answer: 'answer1' });
  vault.persist = async () => { throw new Error('disk full'); }; await assert.rejects(access.disable('secret1'), /disk full/);
  assert.equal(access.enabled, true); assert.equal(vault.deviceAccess, null);
  vault.persist = persist; await access.disable();
  const disabled = await fs.readFile(vault.filename, 'utf8');
  vault.persist = async () => { throw new Error('disk full'); };
  await assert.rejects(access.enable(), /disk full/);
  assert.equal(access.enabled, false); assert.equal(vault.deviceAccess.version, 2);
  assert.equal(await fs.readFile(vault.filename, 'utf8'), disabled);
});

test('disabled lock credentials cannot be opened with another device storage key and stay out of backups', async context => {
  const { root, vault, access, secureStorage } = await fixture(context); await access.open();
  await access.enable({ password: 'secret1', confirmation: 'secret1', question: questions[0], answer: '中' });
  await vault.changeDataPassword('secret1', 'backup-pass'); await access.disable();
  const filename = path.join(root, 'export.ternest'); await vault.export(filename);
  const backup = JSON.parse(await fs.readFile(filename, 'utf8'));
  assert.equal(backup.deviceAccess, undefined); assert.equal(backup.recovery, undefined);
  vault.lock(); const copy = new WorkspaceAccess(vault, storage());
  await assert.rejects(copy.open()); assert.equal(vault.key, null);
  await new WorkspaceAccess(vault, secureStorage).open(); assert.equal(vault.view().workspaceLockConfigured, true);
});

test('unavailable device storage fails closed and never overwrites existing data', async context => {
  const { vault, access, secureStorage } = await fixture(context); await access.open();
  const original = await fs.readFile(vault.filename, 'utf8'); vault.lock();
  const other = new WorkspaceAccess(vault, storage()); await assert.rejects(other.open());
  assert.equal(vault.key, null); assert.equal(await fs.readFile(vault.filename, 'utf8'), original);
  secureStorage.isEncryptionAvailable = () => false; await assert.rejects(access.open());
  assert.equal(await fs.readFile(vault.filename, 'utf8'), original);
});

test('backup import preserves device access and independent lock settings', async context => {
  const { root, vault, access, secureStorage } = await fixture(context); await access.open();
  const source = new Vault(path.join(root, 'source')); await source.initialize('old-local', undefined, 'backup-password');
  await source.put('snippet', { name: 'Imported', command: 'pwd' }); const file = path.join(root, 'backup.ternest'); await source.export(file); source.lock();
  await assert.rejects(vault.importBackup(file, 'wrong')); assert.equal(vault.view().records.length, 0);
  await vault.importBackup(file, 'backup-password'); assert.equal(vault.view().workspaceLockEnabled, false);
  assert.equal(vault.view().dataPasswordSet, true); vault.lock(); await new WorkspaceAccess(vault, secureStorage).open();
  assert.equal(vault.view().records[0].value.name, 'Imported');
});

test('idle locking does nothing when workspace locking is disabled', async () => {
  let now = 0; let locks = 0; let enabled = false;
  const policy = new WorkspacePolicy({ preferences: () => validatePreferences({ autoLockEnabled: true, autoLockMinutes: 1 }), unlocked: () => true, lockEnabled: () => enabled, backup: async () => {}, lock: () => { locks++; }, now: () => now });
  now = 120000; await policy.tick(); assert.equal(locks, 0); enabled = true; await policy.tick(); assert.equal(locks, 1);
});
