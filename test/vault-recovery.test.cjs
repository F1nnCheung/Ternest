const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { Vault, encode } = require('../lib/vault.cjs');
const { questions, recoveryMaterial } = require('../lib/vault-recovery.cjs');
const { derive } = require('../lib/vault.cjs');
const question = questions[0];

const password = 'original-password';
const answer = 'unique answer with entropy 83!';

test('security answers accept any nonempty length including one character and long answers', async context => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ternest-answer-length-'));
  const vault = new Vault(path.join(root, 'vault'));
  context.after(async () => { vault.lock(); await fs.rm(root, { recursive: true, force: true }); });
  await vault.initialize('password1');
  for (const value of ['', ' ', '\t\n']) await assert.rejects(vault.setRecovery('password1', question, value), /不能为空/);
  for (const value of ['中', '7', 'a'.repeat(5000)]) {
    await vault.setRecovery('password1', question, value);
    vault.lock(); await vault.recoverPassword(value, 'password1');
  }
});

async function fixture(context) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ternest-recovery-'));
  const vault = new Vault(path.join(root, 'vault'));
  context.after(async () => { vault.lock(); await fs.rm(root, { recursive: true, force: true }); });
  await vault.initialize(password);
  await vault.put('host', { name: 'Host', address: 'example.com', port: 22, username: 'tester', auth: 'password', password: 'private-host-password' });
  await vault.put('snippet', { name: 'Disk', command: 'df -h' });
  return { root, vault };
}

test('local password change re-encrypts records, preserves sync and keeps backups unchanged', async context => {
  const { root, vault } = await fixture(context);
  const sync = path.join(root, 'sync'); await fs.mkdir(sync); await vault.setSyncDirectory(sync);
  const backup = path.join(root, 'old.ternest'); await vault.export(backup);
  const oldBackup = await fs.readFile(backup);
  const records = structuredClone(vault.payload.records);
  const previousId = vault.vaultId;
  await assert.rejects(vault.changePassword('wrong-current', 'new-password'), /当前主口令错误/);
  await assert.rejects(vault.changePassword(password, 'short'), /至少 6/);
  await assert.rejects(vault.changePassword(password, password), /相同/);
  await vault.changePassword(password, 'new-password');
  assert.equal(vault.vaultId, previousId);
  assert.equal(vault.syncDirectory, sync);
  assert.equal((await vault.sync()).syncError, '');
  assert.deepEqual(vault.payload.records, records);
  assert.deepEqual(await fs.readFile(backup), oldBackup);
  const restored = new Vault(path.join(root, 'old-restore'));
  context.after(() => restored.lock());
  await restored.initialize(password, backup);
  assert.deepEqual(restored.payload.records, records);
  vault.lock();
  await assert.rejects(vault.unlock(password), /口令错误/);
  await vault.unlock('new-password');
  assert.deepEqual(vault.payload.records, records);
});

test('security question survives saves and password changes without exposing recovery material', async context => {
  const { root, vault } = await fixture(context);
  await assert.rejects(vault.setRecovery('wrong', 'Question?', answer), /当前主口令错误/);
  await vault.setRecovery(password, question, answer);
  const publicView = JSON.stringify(vault.view());
  assert.equal(vault.view().recoveryEnabled, true);
  assert.equal(publicView.includes(answer), false);
  assert.equal(publicView.includes('recoveryMaterial'), false);
  assert.equal(publicView.includes('private-host-password'), false);
  const local = JSON.parse(await fs.readFile(vault.filename, 'utf8'));
  assert.equal(local.recovery.question, question);
  assert.equal(JSON.stringify(local).includes(answer), false);
  const backup = path.join(root, 'no-recovery.ternest'); await vault.export(backup);
  assert.equal(JSON.parse(await fs.readFile(backup, 'utf8')).recovery, undefined);
  const restored = new Vault(path.join(root, 'restored')); context.after(() => restored.lock());
  await restored.initialize(password, backup);
  assert.equal(restored.view().recoveryEnabled, false);
  const sync = path.join(root, 'sync'); await fs.mkdir(sync); await vault.setSyncDirectory(sync);
  const synced = JSON.parse(await fs.readFile(path.join(sync, `${vault.vaultId}.${vault.payload.deviceId}.ternest`), 'utf8'));
  assert.equal(synced.recovery, undefined);
  await vault.put('snippet', { name: 'New', command: 'pwd' });
  await vault.changePassword(password, 'changed-password');
  const records = structuredClone(vault.payload.records);
  vault.lock();
  assert.deepEqual(await vault.recoveryInfo(), { enabled: true, question });
  await assert.rejects(vault.recoverPassword('wrong-answer', 'reset-password'), /密保答案错误/);
  assert.equal(vault.key, null);
  await vault.recoverPassword(` ${answer} `, 'reset-password');
  assert.deepEqual(vault.payload.records, records);
  assert.equal(vault.syncDirectory, sync);
  vault.lock();
  await assert.rejects(vault.unlock('changed-password'), /口令错误/);
  await vault.unlock('reset-password');
  assert.deepEqual(vault.payload.records, records);
  assert.equal(typeof vault.removeRecovery, 'undefined');
  assert.equal(vault.view().recoveryEnabled, true);
  vault.lock();
  assert.deepEqual(await vault.recoveryInfo(), { enabled: true, question });
});

test('unlocked recovery verifies the security answer and rejects canceled or stale verification without losing data', async context => {
  const { vault } = await fixture(context);
  await vault.setRecovery(password, question, answer);
  const original = structuredClone(vault.payload.records);
  await assert.rejects(vault.verifyRecovery({ answer: 'wrong-answer' }), /密保答案错误/);
  assert.deepEqual(vault.payload.records, original);
  const canceled = await vault.verifyRecovery({ answer });
  assert.deepEqual(Object.keys(canceled), ['token']);
  vault.clearRecoverySession();
  await assert.rejects(vault.completeRecovery(canceled.token, 'reset-password'), /已失效/);
  await vault.verifyPassword(password);
  const stale = await vault.verifyRecovery({ answer });
  await vault.put('snippet', { name: 'Saved during recovery', command: 'whoami' });
  await assert.rejects(vault.completeRecovery(stale.token, 'reset-password'), /已变化/);
  const records = structuredClone(vault.payload.records);
  const verified = await vault.verifyRecovery({ answer });
  await vault.completeRecovery(verified.token, 'reset-password');
  assert.deepEqual(vault.payload.records, records);
  assert.equal(vault.view().workspaceLockEnabled, true);
  assert.equal(vault.view().recoveryEnabled, true);
  vault.lock(); await assert.rejects(vault.unlock(password), /口令错误/);
  await vault.unlock('reset-password'); assert.deepEqual(vault.payload.records, records);
});

test('wrong answers and tampered recovery metadata cannot overwrite vault data', async context => {
  const { vault } = await fixture(context);
  await vault.setRecovery(password, question, answer);
  vault.lock();
  const original = await fs.readFile(vault.filename, 'utf8');
  for (const patch of [{ question: 'Changed question?' }, { salt: crypto.randomBytes(16).toString('base64') }, { data: crypto.randomBytes(32).toString('base64') }, { tag: crypto.randomBytes(16).toString('base64') }]) {
    const envelope = JSON.parse(original);
    envelope.recovery = { ...envelope.recovery, ...patch };
    const changed = JSON.stringify(envelope);
    await fs.writeFile(vault.filename, changed);
    await assert.rejects(vault.recoverPassword(answer, 'new-password'), /密保答案错误/);
    assert.equal(vault.key, null);
    assert.equal(await fs.readFile(vault.filename, 'utf8'), changed);
  }
  await fs.writeFile(vault.filename, original);
  await assert.rejects(vault.recoverPassword('wrong-answer', 'new-password'), /密保答案错误/);
  await assert.rejects(vault.recoverPassword(answer, 'new-password'), /1 分钟/);
  assert.equal(await fs.readFile(vault.filename, 'utf8'), original);
  await vault.unlock(password);
  assert.equal(vault.payload.records.length, 2);
});

test('failed password and recovery writes preserve the original key and ciphertext', async context => {
  const { vault } = await fixture(context);
  const persist = vault.persist;
  let original = await fs.readFile(vault.filename, 'utf8');
  vault.persist = async () => { throw new Error('disk full'); };
  await assert.rejects(vault.setRecovery(password, question, answer), /disk full/);
  assert.equal(vault.view().recoveryEnabled, false);
  const previousKey = Buffer.from(vault.key);
  const previousId = vault.vaultId;
  await assert.rejects(vault.changePassword(password, 'new-password'), /disk full/);
  assert.deepEqual(vault.key, previousKey);
  assert.equal(vault.vaultId, previousId);
  assert.equal(await fs.readFile(vault.filename, 'utf8'), original);
  vault.persist = persist;
  await vault.setRecovery(password, question, answer);
  original = await fs.readFile(vault.filename, 'utf8');
  vault.lock();
  vault.persist = async () => { throw new Error('disk full'); };
  await assert.rejects(vault.recoverPassword(answer, 'new-password'), /disk full/);
  assert.equal(vault.key, null);
  assert.equal(vault.payload, null);
  assert.equal(await fs.readFile(vault.filename, 'utf8'), original);
  vault.persist = persist;
  await vault.recoverPassword(answer, 'new-password');
  assert.equal(vault.payload.records.length, 2);
});

test('preset questions accept Unicode answers and legacy custom questions still recover', async context => {
  const { vault } = await fixture(context);
  await assert.rejects(vault.setRecovery(password, 'custom question', answer), /预设列表/);
  await vault.setRecovery(password, questions[1], '杭州WestLake2026');
  vault.lock();
  const verified = await vault.verifyRecovery({ method: 'question', answer: '杭州WestLake2026' });
  assert.equal(vault.key, null);
  assert.equal(typeof verified.token, 'string');
  await vault.completeRecovery(verified.token, 'unicode-password');
  await assert.rejects(vault.completeRecovery(verified.token, 'another-password'));
  const salt = crypto.randomBytes(16);
  const key = await derive(answer, salt);
  vault.payload.recoveryMaterial = recoveryMaterial('Legacy custom question?', salt, key);
  key.fill(0); await vault.persist(); vault.lock();
  assert.equal((await vault.recoveryInfo()).question, 'Legacy custom question?');
  await vault.recoverPassword(answer, 'legacy-password');
  assert.equal(vault.payload.records.length, 2);
});

test('recovery tokens expire, bind to ciphertext and are cleared on lock', async context => {
  const { vault } = await fixture(context);
  await vault.setRecovery(password, question, answer);
  vault.lock();
  const first = await vault.verifyRecovery({ answer });
  vault.recoverySession.expires = Date.now() - 1;
  await assert.rejects(vault.completeRecovery(first.token, 'new-password'), /已失效/);
  const second = await vault.verifyRecovery({ answer });
  const envelope = JSON.parse(await fs.readFile(vault.filename, 'utf8'));
  envelope.iv = crypto.randomBytes(12).toString('base64');
  await fs.writeFile(vault.filename, JSON.stringify(envelope));
  await assert.rejects(vault.completeRecovery(second.token, 'new-password'), /已变化/);
  assert.equal(vault.recoverySession, null);
  assert.equal(vault.key, null);
});

function legacyAuthenticatorContents(vault) {
  const wrappingKey = crypto.randomBytes(32);
  const salt = crypto.randomBytes(16).toString('base64');
  const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
  const material = { key: wrappingKey.toString('base64'), salt, secret, counter: 0 };
  const payload = { ...vault.payload, authenticatorMaterial: material };
  const envelope = JSON.parse(encode(payload, vault.key, vault.salt, vault.vaultId, payload.recoveryMaterial));
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', wrappingKey, iv);
  cipher.setAAD(Buffer.from(JSON.stringify(['ternest-authenticator', 1, envelope.vaultId, envelope.salt, salt])));
  const data = Buffer.concat([cipher.update(JSON.stringify({ key: vault.key.toString('base64'), secret, counter: 0 })), cipher.final()]);
  envelope.authenticator = { version: 1, salt, iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: data.toString('base64') };
  wrappingKey.fill(0);
  return JSON.stringify(envelope);
}

test('legacy authenticator metadata is removed after verified unlock without changing records or question recovery', async context => {
  const { root, vault } = await fixture(context);
  await vault.setRecovery(password, question, answer);
  const records = structuredClone(vault.payload.records);
  const sharedKey = vault.payload.dataEncryption.key;
  const original = legacyAuthenticatorContents(vault);
  await fs.writeFile(vault.filename, original);
  vault.lock();
  assert.deepEqual(await vault.recoveryInfo(), { enabled: true, question });
  await assert.rejects(vault.verifyRecovery({ method: 'authenticator' }), /恢复方式无效/);
  await assert.rejects(vault.unlock('wrong-password'), /口令错误/);
  assert.equal(await fs.readFile(vault.filename, 'utf8'), original);
  const persist = vault.persist;
  vault.persist = async () => { throw new Error('disk full'); };
  await assert.rejects(vault.unlock(password), /disk full/);
  assert.equal(vault.key, null); assert.equal(await fs.readFile(vault.filename, 'utf8'), original);
  vault.persist = persist;
  await vault.unlock(password);
  assert.deepEqual(vault.payload.records, records);
  assert.equal(vault.payload.dataEncryption.key, sharedKey);
  assert.equal(Object.hasOwn(vault.payload, 'authenticatorMaterial'), false);
  assert.equal(Object.hasOwn(vault.view(), 'authenticatorEnabled'), false);
  assert.equal(Object.hasOwn(JSON.parse(await fs.readFile(vault.filename, 'utf8')), 'authenticator'), false);
  for (const method of ['beginAuthenticator', 'confirmAuthenticator', 'removeAuthenticator']) assert.equal(typeof vault[method], 'undefined');
  vault.lock(); await vault.recoverPassword(answer, 'new-local-password');
  assert.deepEqual(vault.payload.records, records);
  await vault.export(path.join(root, 'backup.ternest'));
  assert.equal(Object.hasOwn(JSON.parse(await fs.readFile(path.join(root, 'backup.ternest'), 'utf8')), 'authenticator'), false);
});

test('legacy authenticator-only vaults still unlock normally and can configure security questions', async context => {
  const { vault } = await fixture(context);
  await fs.writeFile(vault.filename, legacyAuthenticatorContents(vault));
  vault.lock();
  assert.deepEqual(await vault.recoveryInfo(), { enabled: false });
  await assert.rejects(vault.verifyRecovery({ answer }), /未设置密保问题/);
  await vault.unlock(password);
  assert.equal(vault.payload.records.length, 2);
  await vault.setRecovery(password, question, answer);
  vault.lock(); await vault.recoverPassword(answer, 'new-local-password');
  assert.equal(vault.payload.records.length, 2);
});
