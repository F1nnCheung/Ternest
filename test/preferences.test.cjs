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
    assert.equal(preferences.value.syncIntervalSeconds, 15);
    await preferences.save({ syncEnabled: false, syncIntervalSeconds: 60, autoLockEnabled: false, autoLockMinutes: 3 });
    await assert.rejects(preferences.save({ autoLockMinutes: 0 }));
    await assert.rejects(preferences.save({ syncIntervalSeconds: '15' }));
    await assert.rejects(preferences.save({ syncEnabled: 'false' }));
    await assert.rejects(preferences.save({ unknown: true }));
    const restored = new Preferences(directory);
    await restored.load();
    assert.deepEqual(restored.value, preferences.value);
    assert.deepEqual(await fs.readdir(directory), ['preferences.json']);
  } finally { await fs.rm(directory, { recursive: true, force: true }); }
});

test('sync scheduling and idle locking follow switches, intervals and user activity', async () => {
  let timestamp = 0;
  let preferences = validatePreferences({ syncIntervalSeconds: 5, autoLockMinutes: 1 });
  let unlocked = true;
  let syncs = 0;
  let locks = 0;
  const policy = new WorkspacePolicy({ preferences: () => preferences, unlocked: () => unlocked, hasSyncDirectory: () => true, synchronize: async () => { syncs++; }, lock: () => { locks++; unlocked = false; }, now: () => timestamp });
  timestamp = 4999; await policy.tick(); assert.equal(syncs, 0);
  timestamp = 5000; await policy.tick(); assert.equal(syncs, 1);
  preferences = { ...preferences, syncIntervalSeconds: 30 }; policy.update();
  timestamp = 34999; await policy.tick(); assert.equal(syncs, 1);
  timestamp = 35000; await policy.tick(); assert.equal(syncs, 2);
  preferences = { ...preferences, syncEnabled: false }; policy.update();
  timestamp = 59000; policy.activity();
  timestamp = 60000; await policy.tick(); assert.equal(locks, 0);
  timestamp = 118999; await policy.tick(); assert.equal(locks, 0);
  timestamp = 119000; await policy.tick(); assert.equal(locks, 1); assert.equal(syncs, 2);
  unlocked = true; preferences = { ...preferences, autoLockEnabled: false };
  timestamp = 900000; await policy.tick(); assert.equal(locks, 1); assert.equal(syncs, 2);
  preferences = { ...preferences, syncEnabled: true }; policy.update();
  unlocked = false; timestamp += 30000; await policy.tick(); assert.equal(syncs, 2);
  unlocked = true; policy.activity(); await policy.tick(); assert.equal(syncs, 3);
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
