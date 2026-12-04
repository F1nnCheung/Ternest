const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { Preferences, WorkspacePolicy, validatePreferences } = require('../lib/preferences.cjs');
const { Vault } = require('../lib/vault.cjs');

test('device preferences persist separately and invalid edits do not replace saved values', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'ternest-preferences-'));
  try {
    const preferences = new Preferences(directory);
    await preferences.load();
    assert.equal(preferences.value.backupIntervalSeconds, 900);
    assert.equal(preferences.value.backupEnabled, false);
    assert.equal(preferences.value.autoLockMinutes, 5);
    await preferences.save({ backupEnabled: false, backupIntervalSeconds: 60, autoLockEnabled: false, autoLockMinutes: 3 });
    await assert.rejects(preferences.save({ autoLockMinutes: 0 }));
    await assert.rejects(preferences.save({ autoLockMinutes: 31 }));
    await assert.rejects(preferences.save({ backupIntervalSeconds: 15 }));
    await assert.rejects(preferences.save({ backupIntervalSeconds: 120 }));
    await assert.rejects(preferences.save({ backupIntervalSeconds: '15' }));
    await assert.rejects(preferences.save({ backupEnabled: 'false' }));
    await assert.rejects(preferences.save({ unknown: true }));
    const restored = new Preferences(directory);
    await restored.load();
    assert.deepEqual(restored.value, preferences.value);
    assert.deepEqual(await fs.readdir(directory), ['preferences.json']);
  } finally { await fs.rm(directory, { recursive: true, force: true }); }
});

test('sync scheduling and idle locking follow switches, intervals and user activity', async () => {
  let timestamp = 0;
  let preferences = validatePreferences({ backupEnabled: true, backupIntervalSeconds: 60, autoLockEnabled: false, autoLockMinutes: 1 });
  let unlocked = true;
  let syncs = 0;
  let locks = 0;
  const policy = new WorkspacePolicy({ preferences: () => preferences, unlocked: () => unlocked, lockEnabled: () => true, backup: async () => { syncs++; }, lock: () => { locks++; unlocked = false; }, now: () => timestamp });
  timestamp = 59999; await policy.tick(); assert.equal(syncs, 0);
  timestamp = 60000; await policy.tick(); assert.equal(syncs, 1);
  preferences = { ...preferences, backupIntervalSeconds: 300 }; policy.update();
  timestamp = 359999; await policy.tick(); assert.equal(syncs, 1);
  timestamp = 360000; await policy.tick(); assert.equal(syncs, 2);
  preferences = { ...preferences, backupEnabled: false, autoLockEnabled: true }; policy.update(); policy.activity();
  timestamp = 419000; policy.activity();
  timestamp = 420000; await policy.tick(); assert.equal(locks, 0);
  timestamp = 478999; await policy.tick(); assert.equal(locks, 0);
  timestamp = 479000; await policy.tick(); assert.equal(locks, 1); assert.equal(syncs, 2);
  unlocked = true; preferences = { ...preferences, autoLockEnabled: false };
  timestamp = 900000; await policy.tick(); assert.equal(locks, 1); assert.equal(syncs, 2);
  preferences = { ...preferences, backupEnabled: true }; policy.update();
  unlocked = false; timestamp += 300000; await policy.tick(); assert.equal(syncs, 2);
  unlocked = true; policy.activity(); await policy.tick(); assert.equal(syncs, 3);
});

test('minute settings accept only the dropdown choices and migrate old device values', async () => {
  for (const minutes of [1, 5, 10, 15, 30, 60]) assert.equal(validatePreferences({ backupIntervalSeconds: minutes * 60 }).backupIntervalSeconds, minutes * 60);
  for (const minutes of [1, 3, 5, 10, 15, 20, 30]) assert.equal(validatePreferences({ autoLockMinutes: minutes }).autoLockMinutes, minutes);
  for (const minutes of [2, 4, 6, 25, 29]) assert.throws(() => validatePreferences({ autoLockMinutes: minutes }));
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'ternest-preferences-migration-'));
  try {
    for (const [previous, expected] of [[5, 60], [15, 60], [61, 300], [900, 900], [86400, 3600]]) {
      const filename = path.join(directory, 'preferences.json');
      await fs.writeFile(filename, JSON.stringify({ backupEnabled: false, backupIntervalSeconds: previous, autoLockEnabled: false, autoLockMinutes: 1440 }));
      const preferences = new Preferences(directory); await preferences.load();
      assert.deepEqual(preferences.value, validatePreferences({ backupEnabled: false, backupIntervalSeconds: expected, autoLockEnabled: false, autoLockMinutes: 30 }));
      assert.deepEqual(JSON.parse(await fs.readFile(filename, 'utf8')), preferences.value);
    }
    await fs.writeFile(path.join(directory, 'preferences.json'), JSON.stringify({ autoLockEnabled: true, autoLockMinutes: 8 }));
    const migrated = new Preferences(directory); await migrated.load();
    assert.equal(migrated.value.autoLockMinutes, 5);
  } finally { await fs.rm(directory, { recursive: true, force: true }); }
});

test('local terminal preferences validate and persist without accepting unsupported options', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'ternest-terminal-preferences-'));
  try {
    const preferences = new Preferences(directory); await preferences.load();
    assert.equal(preferences.value.localTerminalFontSize, 14);
    assert.equal(preferences.value.localTerminalCopyPaste, false);
    await preferences.save({ localTerminalFont: 'source-code-pro', localTerminalFontSize: 20, localTerminalCopyPaste: true, localTerminalBell: true, localTerminalOptionMeta: true, localTerminalBrightBold: false, localTerminalType: 'vt100' });
    for (const patch of [{ localTerminalFont: 'unknown' }, { localTerminalFontSize: 9 }, { localTerminalFontSize: 33 }, { localTerminalFontSize: '20' }, { localTerminalBell: 'true' }, { localTerminalOptionMeta: 1 }, { localTerminalType: 'arbitrary' }, { localTerminalAutocomplete: true }]) await assert.rejects(preferences.save(patch));
    const restored = new Preferences(directory); await restored.load();
    assert.deepEqual(restored.value, preferences.value);
    assert.equal(restored.value.localTerminalType, 'vt100');
  } finally { await fs.rm(directory, { recursive: true, force: true }); }
});

test('choosing a sync folder while sync is disabled does not publish ciphertext', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ternest-sync-disabled-'));
  const sync = path.join(root, 'sync');
  await fs.mkdir(sync);
  try {
    const vault = new Vault(path.join(root, 'vault'));
    await vault.initialize('correct horse battery staple');
    await vault.setSyncDirectory(sync, false);
    assert.deepEqual(await fs.readdir(sync), []);
    vault.lock(); await vault.unlock('correct horse battery staple');
    assert.equal(vault.syncDirectory, sync);
    await vault.sync();
    assert.equal((await fs.readdir(sync)).length, 1);
    vault.lock();
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});
