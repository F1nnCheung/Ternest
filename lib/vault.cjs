const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { promisify } = require('node:util');
const validation = require('./validation.cjs');
const { vpnProfile } = require('./vpn.cjs');
const { questions, answerText, recoveryMaterial, validRecovery, wrapRecovery, unwrapRecovery } = require('./vault-recovery.cjs');

const scrypt = promisify(crypto.scrypt);
const MAX_FILE = 32 * 1024 * 1024;
const KDF = { N: 32768, r: 8, p: 1 };
const TYPES = new Set(['host', 'key', 'snippet', 'knownHost', 'forward', 'vpn']);

async function derive(password, salt, unlimited = false) {
  if (typeof password !== 'string' || (!unlimited && password.length > 4096)) throw new Error('口令格式无效');
  return scrypt(password, salt, 32, { ...KDF, maxmem: 64 * 1024 * 1024 });
}

function encode(payload, key, salt, vaultId, material) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(`ternest:1:${vaultId}`));
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(payload)), cipher.final()]);
  const envelope = { format: 'ternest', version: 1, vaultId, kdf: 'scrypt-32768-8-1', salt: salt.toString('base64'), iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: ciphertext.toString('base64') };
  if (material) envelope.recovery = wrapRecovery(material, key, envelope);
  const result = JSON.stringify(envelope);
  if (Buffer.byteLength(result) > MAX_FILE) throw new Error('保险库超过 32 MB 限制');
  return result;
}

function parseEnvelope(text) {
  if (Buffer.byteLength(text) > MAX_FILE) throw new Error('文件超过 32 MB 限制');
  const envelope = JSON.parse(text);
  if (!envelope || typeof envelope.format !== 'string' || !/^[a-z][a-z0-9-]{0,31}$/.test(envelope.format) || envelope.version !== 1 || envelope.kdf !== 'scrypt-32768-8-1' || !/^[a-f0-9-]{36}$/.test(envelope.vaultId)) throw new Error('不支持的保险库格式');
  for (const [field, size] of [['salt', 16], ['iv', 12], ['tag', 16]]) {
    if (typeof envelope[field] !== 'string' || Buffer.from(envelope[field], 'base64').length !== size) throw new Error('加密参数无效');
  }
  if (typeof envelope.data !== 'string') throw new Error('密文无效');
  return envelope;
}

function validatePayload(payload) {
  if (![1, 2].includes(payload.schema) || !Array.isArray(payload.records) || payload.records.length > 50000) throw new Error('保险库数据格式无效');
  if (payload.schema === 2 || payload.dataEncryption) validateDataEncryption(payload.dataEncryption);
  const ids = new Set();
  for (const record of payload.records) {
    if (typeof record.id !== 'string' || !/^[a-f0-9-]{36}$/.test(record.id) || ids.has(record.id) || !TYPES.has(record.type) || !Number.isSafeInteger(record.clock) || record.clock < 1 || record.clock >= Number.MAX_SAFE_INTEGER - 100000 || typeof record.device !== 'string' || !/^[a-f0-9-]{36}$/.test(record.device) || typeof record.deleted !== 'boolean' || !record.value || typeof record.value !== 'object' || Array.isArray(record.value)) throw new Error('保险库记录无效');
    if (!record.deleted) {
      if (record.type === 'host') validation.host(record.value);
      if (record.type === 'snippet') validation.snippet(record.value);
      if (record.type === 'forward') validation.forward(record.value);
      if (record.type === 'vpn') vpnProfile(record.value);
      if (record.type === 'key' && (typeof record.value.name !== 'string' || record.value.name.length > 200 || typeof record.value.privateKey !== 'string' || record.value.privateKey.length > 128 * 1024)) throw new Error('私钥记录无效');
      if (record.type === 'knownHost' && (typeof record.value.host !== 'string' || record.value.host.length > 300 || !/^SHA256:[A-Za-z0-9+/]{43}$/.test(record.value.fingerprint))) throw new Error('指纹记录无效');
    }
    ids.add(record.id);
  }
  return payload;
}

function validateDataEncryption(material) {
  if (!material || material.version !== 1 || typeof material.key !== 'string' || Buffer.from(material.key, 'base64').length !== 32 || typeof material.salt !== 'string' || Buffer.from(material.salt, 'base64').length !== 16 || !/^[a-f0-9-]{36}$/.test(material.vaultId) || typeof material.passwordSet !== 'boolean') throw new Error('数据加密设置无效');
  return material;
}

function dataEncryption(key, envelope, passwordSet = false) {
  return { version: 1, key: key.toString('base64'), salt: envelope.salt, vaultId: envelope.vaultId, passwordSet };
}

function decode(envelope, key) {
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(envelope.iv, 'base64'));
    decipher.setAAD(Buffer.from(`${envelope.format}:1:${envelope.vaultId}`));
    decipher.setAuthTag(Buffer.from(envelope.tag, 'base64'));
    const payload = validatePayload(JSON.parse(Buffer.concat([decipher.update(Buffer.from(envelope.data, 'base64')), decipher.final()]).toString('utf8')));
    if (payload.dataEncryption && payload.dataEncryption.vaultId !== envelope.vaultId) throw new Error('数据加密设置无效');
    return payload;
  } catch {
    throw new Error('口令错误，或保险库文件已损坏');
  }
}

function mergeRecords(left, right) {
  const records = new Map(left.map(record => [record.id, record]));
  for (const incoming of right) {
    const current = records.get(incoming.id);
    if (!current || incoming.clock > current.clock || (incoming.clock === current.clock && incoming.device > current.device)) records.set(incoming.id, incoming);
  }
  return [...records.values()].sort((first, second) => first.id.localeCompare(second.id));
}

async function atomicWrite(filename, contents) {
  await fs.mkdir(path.dirname(filename), { recursive: true, mode: 0o700 });
  const temp = `${filename}.${crypto.randomUUID()}.tmp`;
  try {
    const handle = await fs.open(temp, 'wx', 0o600);
    try { await handle.writeFile(contents); await handle.sync(); } finally { await handle.close(); }
    await fs.rename(temp, filename);
  } finally {
    await fs.unlink(temp).catch(() => {});
  }
}

async function readLimited(filename) {
  const handle = await fs.open(filename, 'r');
  try {
    if ((await handle.stat()).size > MAX_FILE) throw new Error('文件超过 32 MB 限制');
    return await handle.readFile('utf8');
  } finally { await handle.close(); }
}

class Vault {
  constructor(directory) {
    this.directory = directory;
    this.filename = path.join(directory, 'local.vault');
    this.key = null;
    this.syncDirectory = '';
    this.lastSync = null;
    this.syncError = '';
  }

  async exists() {
    try { await fs.access(this.filename); return true; } catch { return false; }
  }

  async initialize(password, source, dataPassword, recovery, deviceAccess = null) {
    if (await this.exists()) throw new Error('已有本地保险库，请先解锁');
    if (typeof password !== 'string' || password.length < 6 || password.length > 4096) throw new Error('请使用至少 6 个字符的主口令');
    const passwordSet = dataPassword !== undefined;
    dataPassword ??= password;
    if (!source && (typeof dataPassword !== 'string' || dataPassword.length < 6 || dataPassword.length > 4096)) throw new Error('数据加密密码至少需要 6 个字符');
    let envelope;
    let payload;
    let key;
    if (source) {
      envelope = parseEnvelope(await readLimited(source));
      key = await derive(dataPassword, Buffer.from(envelope.salt, 'base64'));
      try { payload = decode(envelope, key); } catch (error) { key.fill(0); throw error; }
    } else {
      const salt = crypto.randomBytes(16);
      key = await derive(dataPassword, salt);
      envelope = { salt: salt.toString('base64'), vaultId: crypto.randomUUID() };
      payload = { schema: 1, records: [] };
    }
    try {
      this.salt = crypto.randomBytes(16);
      this.key = await derive(password, this.salt);
      const material = payload.dataEncryption || dataEncryption(key, envelope, passwordSet);
      this.vaultId = material.vaultId;
      this.payload = { schema: 2, records: payload.records, deviceId: crypto.randomUUID(), syncDirectory: '', dataEncryption: material };
      this.deviceAccess = deviceAccess;
      if (recovery) {
        if (!questions.includes(recovery.question)) throw new Error('请从预设列表中选择密保问题');
        const recoverySalt = crypto.randomBytes(16);
        const recoveryKey = await derive(answerText(recovery.answer), recoverySalt, true);
        try { this.payload.recoveryMaterial = recoveryMaterial(recovery.question, recoverySalt, recoveryKey); }
        finally { recoveryKey.fill(0); }
      }
      await this.persist();
    } catch (error) { this.lock(); throw error; }
    finally { key.fill(0); }
    return this.view();
  }

  async unlock(password) {
    if (this.key) throw new Error('保险库已解锁');
    const envelope = parseEnvelope(await readLimited(this.filename));
    const key = await derive(password, Buffer.from(envelope.salt, 'base64'));
    return this.unlockKey(key, envelope);
  }

  async unlockKey(key, envelope) {
    if (this.key) { key.fill(0); throw new Error('保险库已解锁'); }
    if (key.length !== 32) { key.fill(0); throw new Error('本机解密凭据无效'); }
    let payload;
    try { payload = decode(envelope, key); } catch (error) { key.fill(0); throw error; }
    this.key = key;
    this.salt = Buffer.from(envelope.salt, 'base64');
    this.vaultId = envelope.vaultId;
    this.payload = { ...payload, schema: 2, dataEncryption: payload.dataEncryption || dataEncryption(key, envelope) };
    this.deviceAccess = envelope.deviceAccess || null;
    delete this.payload.authenticatorMaterial;
    this.clearRecoverySession();
    this.syncDirectory = payload.syncDirectory || '';
    if (envelope.format !== 'ternest' || payload.schema !== 2 || envelope.authenticator || Object.hasOwn(payload, 'authenticatorMaterial')) {
      try { await this.persist(); } catch (error) { this.lock(); throw error; }
    }
    return this.view();
  }

  requireUnlocked() { if (!this.key) throw new Error('保险库已锁定'); }

  async verifyPassword(password) {
    this.requireUnlocked();
    const key = await derive(password, this.salt);
    try { if (!crypto.timingSafeEqual(key, this.key)) throw new Error('当前主口令错误'); }
    finally { key.fill(0); }
  }

  async recoveryInfo() {
    const envelope = parseEnvelope(await readLimited(this.filename));
    return { enabled: Boolean(envelope.recovery), ...(envelope.recovery ? { question: validRecovery(envelope.recovery).question } : {}) };
  }

  async setRecovery(password, question, answer) {
    await this.verifyPassword(password);
    if (!questions.includes(question)) throw new Error('请从预设列表中选择密保问题');
    const salt = crypto.randomBytes(16);
    const key = await derive(answerText(answer), salt, true);
    const previous = this.payload.recoveryMaterial;
    try {
      this.payload.recoveryMaterial = recoveryMaterial(question, salt, key);
      await this.persist();
    } catch (error) { if (previous) this.payload.recoveryMaterial = previous; else delete this.payload.recoveryMaterial; throw error; }
    finally { key.fill(0); }
    return this.view();
  }

  async rotatePassword(password, payload = this.payload, deviceAccess = null) {
    if (typeof password !== 'string' || password.length < 6 || password.length > 4096) throw new Error('请使用至少 6 个字符的主口令');
    validateDataEncryption(payload.dataEncryption);
    const salt = crypto.randomBytes(16);
    const key = await derive(password, salt);
    const previous = { key: this.key, salt: this.salt, vaultId: this.vaultId, payload: this.payload, syncDirectory: this.syncDirectory, syncError: this.syncError, lastSync: this.lastSync, deviceAccess: this.deviceAccess };
    Object.assign(this, { key, salt, vaultId: payload.dataEncryption.vaultId, payload: { ...payload, schema: 2 }, syncDirectory: payload.syncDirectory || '', syncError: '', lastSync: null, deviceAccess });
    try { await this.persist(); }
    catch (error) { Object.assign(this, previous); key.fill(0); throw error; }
    previous.key?.fill(0);
    this.clearRecoverySession();
    return this.view();
  }

  async changePassword(currentPassword, newPassword) {
    await this.verifyPassword(currentPassword);
    if (currentPassword === newPassword) throw new Error('新主口令不能与当前主口令相同');
    return this.rotatePassword(newPassword);
  }

  async enableWorkspaceLock(password, question, answer) {
    this.requireUnlocked();
    if (!this.deviceAccess) throw new Error('工作台锁定已开启');
    if (!questions.includes(question)) throw new Error('请从预设列表中选择密保问题');
    const salt = crypto.randomBytes(16);
    const key = await derive(answerText(answer), salt, true);
    try { return await this.rotatePassword(password, { ...this.payload, recoveryMaterial: recoveryMaterial(question, salt, key) }); }
    finally { key.fill(0); }
  }

  async setDeviceAccess(material) {
    this.requireUnlocked();
    const previous = this.deviceAccess;
    this.deviceAccess = material;
    try { await this.persist(); }
    catch (error) { this.deviceAccess = previous; throw error; }
    this.clearRecoverySession();
    return this.view();
  }

  async changeDataPassword(currentPassword, newPassword) {
    this.requireUnlocked();
    if (!this.deviceAccess) await this.verifyPassword(currentPassword);
    if (typeof newPassword !== 'string' || newPassword.length < 6 || newPassword.length > 4096) throw new Error('数据加密密码至少需要 6 个字符');
    const salt = crypto.randomBytes(16);
    const key = await derive(newPassword, salt);
    const previous = { vaultId: this.vaultId, payload: this.payload, syncDirectory: this.syncDirectory, syncError: this.syncError, lastSync: this.lastSync };
    this.vaultId = crypto.randomUUID();
    this.payload = { ...this.payload, dataEncryption: dataEncryption(key, { salt: salt.toString('base64'), vaultId: this.vaultId }, true), deviceId: crypto.randomUUID(), syncDirectory: '' };
    this.syncDirectory = ''; this.syncError = ''; this.lastSync = null;
    try { await this.persist(); }
    catch (error) { Object.assign(this, previous); throw error; }
    finally { key.fill(0); }
    this.clearRecoverySession();
    return this.view();
  }

  async importBackup(source, password) {
    this.requireUnlocked();
    if (this.payload.records.some(record => !record.deleted)) throw new Error('请先导出当前资料，不能直接覆盖已有资源');
    const envelope = parseEnvelope(await readLimited(source));
    const key = await derive(password, Buffer.from(envelope.salt, 'base64'));
    const previous = { vaultId: this.vaultId, payload: this.payload, syncDirectory: this.syncDirectory };
    try {
      const incoming = decode(envelope, key);
      const material = incoming.dataEncryption || dataEncryption(key, envelope, true);
      this.vaultId = material.vaultId;
      this.payload = { ...this.payload, records: incoming.records, dataEncryption: material, syncDirectory: '' };
      this.syncDirectory = '';
      await this.persist();
    } catch (error) { Object.assign(this, previous); throw error; }
    finally { key.fill(0); }
    return this.view();
  }

  clearRecoverySession() {
    clearTimeout(this.recoveryTimer);
    if (this.recoverySession) this.recoverySession.payload = null;
    this.recoverySession = null;
  }

  async verifyRecovery({ method = 'question', answer }) {
    if (this.deviceAccess) throw new Error('请先开启工作台锁定');
    if (Date.now() < (this.recoveryBlockedUntil || 0)) throw new Error('密保验证失败次数过多，请在 1 分钟后重试');
    const envelope = parseEnvelope(await readLimited(this.filename));
    if (method !== 'question') throw new Error('恢复方式无效');
    if (!envelope.recovery) throw new Error('未设置密保问题，无法通过密保重设口令');
    this.clearRecoverySession();
    let wrappingKey;
    let key;
    let payload;
    try {
      const recovery = validRecovery(envelope.recovery);
      wrappingKey = await derive(answerText(answer), Buffer.from(recovery.salt, 'base64'), true);
      key = unwrapRecovery(envelope, wrappingKey);
      payload = decode(envelope, key);
      payload.recoveryMaterial = recoveryMaterial(recovery.question, Buffer.from(recovery.salt, 'base64'), wrappingKey);
      delete payload.authenticatorMaterial;
      payload.dataEncryption ||= dataEncryption(key, envelope);
    } catch (error) {
      this.recoveryFailures = (this.recoveryFailures || 0) + 1;
      if (this.recoveryFailures >= 5) { this.recoveryBlockedUntil = Date.now() + 60000; this.recoveryFailures = 0; }
      throw new Error('密保答案错误，或恢复信息已损坏');
    } finally { wrappingKey?.fill(0); key?.fill(0); }
    const token = crypto.randomUUID();
    this.recoverySession = { token, payload, digest: crypto.createHash('sha256').update(JSON.stringify(envelope)).digest('hex'), expires: Date.now() + 300000 };
    this.recoveryTimer = setTimeout(() => this.clearRecoverySession(), 300000);
    this.recoveryTimer.unref();
    return { token };
  }

  async completeRecovery(token, newPassword) {
    const session = this.recoverySession;
    if (!session || session.token !== token || session.expires < Date.now()) { this.clearRecoverySession(); throw new Error('身份验证已失效，请重新验证'); }
    const digest = crypto.createHash('sha256').update(JSON.stringify(parseEnvelope(await readLimited(this.filename)))).digest('hex');
    if (digest !== session.digest) { this.clearRecoverySession(); throw new Error('保险库已变化，请重新验证'); }
    const result = await this.rotatePassword(newPassword, session.payload);
    this.recoveryFailures = 0; this.recoveryBlockedUntil = 0;
    return result;
  }

  async recoverPassword(answer, newPassword) {
    const { token } = await this.verifyRecovery({ answer });
    return this.completeRecovery(token, newPassword);
  }

  lock() {
    this.clearRecoverySession();
    this.key?.fill(0);
    this.key = null;
    this.payload = null;
    this.deviceAccess = null;
    this.syncDirectory = '';
    this.syncError = '';
    this.lastSync = null;
  }

  view() {
    this.requireUnlocked();
    return {
      vaultId: this.vaultId,
      workspaceLockEnabled: !this.deviceAccess,
      workspaceLockConfigured: Boolean(this.payload.recoveryMaterial && (!this.deviceAccess || this.deviceAccess.version === 2)),
      dataPasswordSet: Boolean(this.payload.dataEncryption?.passwordSet),
      recoveryEnabled: Boolean(this.payload.recoveryMaterial),
      records: this.payload.records.filter(record => !record.deleted && record.type !== 'knownHost').map(record => {
        if (record.type === 'vpn') { const profile = vpnProfile(record.value); return { ...record, value: { name: profile.name, protocol: profile.protocol, endpoints: profile.endpoints, username: profile.username || '', savePassword: Boolean(profile.savePassword), hasPassword: Boolean(profile.password) } }; }
        if (record.type === 'host') { const { password, ...value } = record.value; return { ...record, value: { ...value, hasPassword: Boolean(password) } }; }
        if (record.type !== 'key') return { ...record, value: { ...record.value } };
        return { ...record, value: { name: record.value.name, fingerprint: record.value.fingerprint } };
      }),
      syncDirectory: this.syncDirectory,
      lastSync: this.lastSync,
      syncError: this.syncError
    };
  }

  find(id, type) {
    this.requireUnlocked();
    return this.payload.records.find(record => record.id === id && !record.deleted && record.type === type);
  }

  async persist() {
    this.requireUnlocked();
    const envelope = JSON.parse(encode(this.payload, this.key, this.salt, this.vaultId, this.payload.recoveryMaterial));
    if (this.deviceAccess) envelope.deviceAccess = this.deviceAccess;
    await atomicWrite(this.filename, JSON.stringify(envelope));
  }

  async put(type, value, id = crypto.randomUUID(), deleted = false) {
    this.requireUnlocked();
    if (!TYPES.has(type) || !/^[a-f0-9-]{36}$/.test(id)) throw new Error('记录格式无效');
    const existing = this.payload.records.find(record => record.id === id);
    if (existing && existing.type !== type) throw new Error('不能更改记录类型');
    const clock = this.payload.records.reduce((maximum, record) => Math.max(maximum, record.clock), 0) + 1;
    const record = { id, type, value, deleted, clock, device: this.payload.deviceId };
    const previous = this.payload.records;
    const nextRecords = mergeRecords(previous, [record]);
    validatePayload({ schema: 1, records: nextRecords });
    this.payload.records = nextRecords;
    try { await this.persist(); } catch (error) { this.payload.records = previous; throw error; }
    return record;
  }

  async setSyncDirectory(directory, synchronize = true) {
    this.requireUnlocked();
    if (directory && (path.resolve(directory) === path.resolve(this.directory))) throw new Error('请选择独立的同步文件夹');
    const previous = this.syncDirectory;
    this.syncDirectory = directory;
    this.payload.syncDirectory = directory;
    try { await this.persist(); } catch (error) { this.syncDirectory = previous; this.payload.syncDirectory = previous; throw error; }
    return synchronize ? this.sync() : this.view();
  }

  async sync() {
    this.requireUnlocked();
    if (!this.syncDirectory) return this.view();
    const material = validateDataEncryption(this.payload.dataEncryption);
    const key = Buffer.from(material.key, 'base64');
    try {
      await fs.access(this.syncDirectory);
      const deviceFile = new RegExp(`^${this.vaultId}\\.[a-f0-9-]{36}\\.[a-z][a-z0-9-]{0,31}$`);
      const files = (await fs.readdir(this.syncDirectory)).filter(name => deviceFile.test(name) && !/\.(?:tmp|part)$/.test(name));
      if (files.length > 1000) throw new Error('同步文件过多');
      let merged = this.payload.records;
      for (const filename of files) {
        const envelope = parseEnvelope(await readLimited(path.join(this.syncDirectory, filename)));
        if (envelope.vaultId !== material.vaultId || envelope.salt !== material.salt) throw new Error(`同步文件参数不匹配：${filename}`);
        merged = mergeRecords(merged, decode(envelope, key).records);
      }
      validatePayload({ schema: 1, records: merged });
      const previous = this.payload.records;
      this.payload.records = merged;
      try { await this.persist(); } catch (error) { this.payload.records = previous; throw error; }
      const contents = encode({ schema: 1, records: merged }, key, Buffer.from(material.salt, 'base64'), material.vaultId);
      await atomicWrite(path.join(this.syncDirectory, `${this.vaultId}.${this.payload.deviceId}.ternest`), contents);
      this.lastSync = new Date().toISOString();
      this.syncError = '';
    } catch (error) {
      this.syncError = error.message;
    } finally { key.fill(0); }
    return this.view();
  }

  async export(filename) {
    this.requireUnlocked();
    if (path.resolve(filename) === path.resolve(this.filename)) throw new Error('不能覆盖本地保险库');
    const material = validateDataEncryption(this.payload.dataEncryption);
    const key = Buffer.from(material.key, 'base64');
    try { await atomicWrite(filename, encode({ schema: 1, records: this.payload.records }, key, Buffer.from(material.salt, 'base64'), material.vaultId)); }
    finally { key.fill(0); }
  }
}

module.exports = { Vault, encode, decode, derive, parseEnvelope, mergeRecords, atomicWrite };
