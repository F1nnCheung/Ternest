const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const { parseEnvelope } = require('./vault.cjs');

class WorkspaceAccess {
  constructor(vault, secureStorage) { this.vault = vault; this.secureStorage = secureStorage; this.enabled = true; }

  credentials() {
    if (!this.secureStorage.isEncryptionAvailable() || this.secureStorage.getSelectedStorageBackend?.() === 'basic_text') throw new Error('本机安全存储不可用，无法关闭工作台锁定');
    const password = crypto.randomBytes(32).toString('base64url');
    return { password, material: { version: 1, data: this.secureStorage.encryptString(password).toString('base64') } };
  }

  async open() {
    if (!await this.vault.exists()) {
      const { password, material } = this.credentials();
      await this.vault.initialize(password, undefined, undefined, undefined, material);
      this.enabled = false;
      return;
    }
    const handle = await fs.open(this.vault.filename, 'r');
    let envelope;
    try {
      if ((await handle.stat()).size > 32 * 1024 * 1024) throw new Error('文件超过 32 MB 限制');
      envelope = parseEnvelope(await handle.readFile('utf8'));
    } finally { await handle.close(); }
    this.enabled = !envelope.deviceAccess;
    if (this.enabled) return;
    const material = envelope.deviceAccess;
    if (![1, 2].includes(material.version) || typeof material.data !== 'string' || material.data.length > 16384 || !this.secureStorage.isEncryptionAvailable() || this.secureStorage.getSelectedStorageBackend?.() === 'basic_text') throw new Error('无法读取本机安全存储，请恢复备份或重试');
    const credential = this.secureStorage.decryptString(Buffer.from(material.data, 'base64'));
    if (material.version === 2) await this.vault.unlockKey(Buffer.from(credential, 'base64'), envelope);
    else await this.vault.unlock(credential);
  }

  async enable({ password, confirmation, question, answer } = {}) {
    if (this.vault.view().workspaceLockConfigured && this.vault.deviceAccess?.version === 2) {
      await this.vault.setDeviceAccess(null);
      this.enabled = true;
      return;
    }
    if (password !== confirmation) throw new Error('两次输入的口令不一致');
    await this.vault.enableWorkspaceLock(password, question, answer);
    this.enabled = true;
  }

  async disable() {
    this.vault.requireUnlocked();
    if (!this.secureStorage.isEncryptionAvailable() || this.secureStorage.getSelectedStorageBackend?.() === 'basic_text') throw new Error('本机安全存储不可用，无法关闭工作台锁定');
    const data = this.secureStorage.encryptString(this.vault.key.toString('base64')).toString('base64');
    await this.vault.setDeviceAccess({ version: 2, data });
    this.enabled = false;
  }
}

module.exports = { WorkspaceAccess };
