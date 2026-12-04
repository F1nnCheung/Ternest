const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { Backups, defaultBackupDirectory } = require('../lib/backups.cjs');
const { Vault, derive, decode, parseEnvelope } = require('../lib/vault.cjs');
const { Preferences } = require('../lib/preferences.cjs');
const { questions } = require('../lib/vault-recovery.cjs');

async function fixture(context) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ternest-backups-'));
  const vault = new Vault(path.join(root, 'profile', 'vault'));
  const preferences = new Preferences(path.join(root, 'profile'));
  const backups = new Backups({ vault, preferences, defaultDirectory: path.join(root, 'install', 'Ternest Backups'), fallbackDirectory: path.join(root, 'profile', 'backups') });
  context.after(async () => { vault.lock(); await fs.rm(root, { recursive: true, force: true }); });
  await vault.initialize('device-only-password', undefined, 'data-only-password', { question: questions[0], answer: '密保答案2026' });
  return { root, vault, preferences, backups };
}

async function restore(filename) {
  const envelope = parseEnvelope(await fs.readFile(filename, 'utf8'));
  const key = await derive('data-only-password', Buffer.from(envelope.salt, 'base64'));
  try { return decode(envelope, key); } finally { key.fill(0); }
}

test('backup folder defaults to user Documents and isolated profiles use their own folder', () => {
  const options = { documents: path.join(os.tmpdir(), 'documents'), userData: path.join(os.tmpdir(), 'profile'), packaged: true };
  assert.equal(defaultBackupDirectory(options), path.join(options.documents, 'Ternest'));
  assert.equal(defaultBackupDirectory({ ...options, isolated: true }), path.join(options.userData, 'backups'));
  assert.equal(defaultBackupDirectory({ ...options, packaged: false }), path.join(options.userData, 'backups'));
  const windowsDocuments = path.join(os.tmpdir(), 'WindowsUser', 'Documents');
  assert.equal(defaultBackupDirectory({ ...options, documents: windowsDocuments }), path.join(windowsDocuments, 'Ternest'));
});

test('backups create independent encrypted snapshots without merging directory content', async context => {
  const { root, vault, preferences, backups } = await fixture(context);
  const record = await vault.put('snippet', { name: 'First', command: 'pwd' });
  assert.equal(preferences.value.backupEnabled, false);
  assert.equal(backups.snapshot().lastBackupAt, '');
  await assert.rejects(fs.access(backups.defaultDirectory));
  await fs.mkdir(backups.defaultDirectory, { recursive: true });
  await fs.writeFile(path.join(backups.defaultDirectory, 'unrelated.ternest'), 'not a valid vault');
  assert.equal((await backups.run()).backupError, '');
  const files = (await fs.readdir(backups.defaultDirectory)).filter(name => name.startsWith('Ternest-'));
  assert.equal(files.length, 1);
  const first = path.join(backups.defaultDirectory, files[0]);
  const original = await fs.readFile(first);
  const payload = await restore(first);
  assert.deepEqual(Object.keys(payload).sort(), ['records', 'schema']);
  assert.equal(payload.records[0].value.name, 'First');
  await vault.put('snippet', {}, record.id, true);
  await backups.run();
  assert.equal((await fs.readdir(backups.defaultDirectory)).length, 3);
  assert.deepEqual(await fs.readFile(first), original);
  assert.equal(await fs.readFile(path.join(backups.defaultDirectory, 'unrelated.ternest'), 'utf8'), 'not a valid vault');
  const reloaded = new Preferences(path.join(root, 'profile')); await reloaded.load();
  assert.equal(reloaded.value.lastBackupAt, backups.snapshot().lastBackupAt);
  vault.lock(); await assert.rejects(backups.run(), /已锁定/);
});

test('failed backups preserve the last successful time and manual exports update it', async context => {
  const { root, vault, backups } = await fixture(context);
  const filename = path.join(root, 'manual.ternest');
  await backups.exportFile(filename);
  const recent = backups.snapshot().lastBackupAt;
  assert.ok(recent); await restore(filename);
  const exportFile = vault.export;
  vault.export = async () => { throw new Error('disk full'); };
  assert.equal((await backups.run()).backupError, 'disk full');
  assert.equal(backups.snapshot().lastBackupAt, recent);
  vault.export = exportFile;
  assert.equal((await backups.run()).backupError, '');
});

test('read-only installation falls back to app data but a user-selected folder reports failure', async context => {
  const { preferences, backups } = await fixture(context);
  const original = fs.mkdir;
  fs.mkdir = async (directory, options) => {
    if (directory === backups.defaultDirectory) throw Object.assign(new Error('read-only installation'), { code: 'EROFS' });
    return original(directory, options);
  };
  context.after(() => { fs.mkdir = original; });
  assert.equal(await backups.directory(), backups.fallbackDirectory);
  assert.equal(preferences.value.backupDirectory, backups.fallbackDirectory);
  await preferences.save({ backupDirectory: backups.defaultDirectory });
  assert.match((await backups.run()).backupError, /read-only/);
  assert.equal(preferences.value.backupDirectory, backups.defaultDirectory);
});

test('legacy sync preferences migrate to automatic backups disabled', async context => {
  const { root } = await fixture(context);
  const directory = path.join(root, 'legacy'); await fs.mkdir(directory);
  await fs.writeFile(path.join(directory, 'preferences.json'), JSON.stringify({ syncEnabled: true, syncIntervalSeconds: 300 }));
  const preferences = new Preferences(directory); await preferences.load();
  assert.equal(preferences.value.backupEnabled, false);
  assert.equal(preferences.value.backupIntervalSeconds, 300);
  assert.equal(Object.hasOwn(preferences.value, 'syncEnabled'), false);
});

test('backup detection finds only regular .ternest files and never imports or follows links', async context => {
  const { root, vault, backups } = await fixture(context);
  await backups.directory();
  await fs.writeFile(path.join(backups.defaultDirectory, 'existing.ternest'), 'not automatically imported');
  await fs.writeFile(path.join(backups.defaultDirectory, 'SECOND.TERNEST'), 'candidate');
  await fs.writeFile(path.join(backups.defaultDirectory, 'ignore.txt'), 'ignored');
  await fs.mkdir(path.join(backups.defaultDirectory, 'directory.ternest'));
  if (process.platform !== 'win32') await fs.symlink(path.join(root, 'missing'), path.join(backups.defaultDirectory, 'link.ternest'));
  assert.deepEqual((await backups.existingFiles()).sort(), ['SECOND.TERNEST', 'existing.ternest']);
  assert.equal(vault.view().records.length, 0);
});

test('legacy default backup migration copies files to Documents without deleting originals or overwriting conflicts', async context => {
  const { root, backups, preferences } = await fixture(context);
  const previous = path.join(root, 'old-install', 'Ternest Backups');
  backups.defaultDirectory = path.join(root, 'Documents', 'Ternest');
  await fs.mkdir(previous, { recursive: true });
  await fs.writeFile(path.join(previous, 'old.ternest'), 'encrypted-backup');
  await fs.writeFile(path.join(previous, 'ignore.txt'), 'unrelated');
  await fs.mkdir(path.join(previous, 'folder.ternest'));
  await preferences.save({ backupDirectory: previous });
  await backups.migrateDirectory(previous);
  assert.equal(preferences.value.backupDirectory, backups.defaultDirectory);
  assert.equal(await fs.readFile(path.join(previous, 'old.ternest'), 'utf8'), 'encrypted-backup');
  assert.deepEqual(await fs.readdir(backups.defaultDirectory), ['old.ternest']);
  await backups.migrateDirectory(previous);
  await preferences.save({ backupDirectory: previous });
  await fs.writeFile(path.join(backups.defaultDirectory, 'old.ternest'), 'different-backup');
  await assert.rejects(backups.migrateDirectory(previous), { code: 'EEXIST' });
  assert.equal(preferences.value.backupDirectory, previous);
  assert.equal(await fs.readFile(path.join(backups.defaultDirectory, 'old.ternest'), 'utf8'), 'different-backup');
  await fs.rm(previous, { recursive: true });
  await backups.migrateDirectory(previous);
  assert.equal(preferences.value.backupDirectory, backups.defaultDirectory);
});
