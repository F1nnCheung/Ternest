const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

const defaults = Object.freeze({ syncEnabled: true, syncIntervalSeconds: 15, autoLockEnabled: true, autoLockMinutes: 15 });
function validatePreferences(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !Object.hasOwn(defaults, key))) throw new Error('设置无效');
  const result = { ...defaults, ...value };
  if (typeof result.syncEnabled !== 'boolean' || typeof result.autoLockEnabled !== 'boolean') throw new Error('设置开关无效');
  if (!Number.isInteger(result.syncIntervalSeconds) || result.syncIntervalSeconds < 5 || result.syncIntervalSeconds > 86400) throw new Error('同步间隔须为 5 至 86400 秒');
  if (!Number.isInteger(result.autoLockMinutes) || result.autoLockMinutes < 1 || result.autoLockMinutes > 1440) throw new Error('自动锁定时间须为 1 至 1440 分钟');
  return result;
}
class Preferences {
  constructor(directory) { this.filename = path.join(directory, 'preferences.json'); this.value = { ...defaults }; }
  async load() {
    try { this.value = validatePreferences(JSON.parse(await fs.readFile(this.filename, 'utf8'))); }
    catch (error) { if (error.code !== 'ENOENT') console.warn('Unable to load device preferences:', error.message); }
  }
  async save(patch) {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new Error('设置无效');
    const next = validatePreferences({ ...this.value, ...patch });
    const temporary = `${this.filename}.${crypto.randomUUID()}.tmp`;
    try {
      await fs.mkdir(path.dirname(this.filename), { recursive: true, mode: 0o700 });
      await fs.writeFile(temporary, JSON.stringify(next), { mode: 0o600, flag: 'wx' });
      await fs.rename(temporary, this.filename);
      this.value = next;
    } finally { await fs.rm(temporary, { force: true }); }
  }
}
class WorkspacePolicy {
  constructor({ preferences, unlocked, hasSyncDirectory, synchronize, lock, now = () => Date.now() }) {
    Object.assign(this, { preferences, unlocked, hasSyncDirectory, synchronize, lock, now });
    this.activity(); this.update();
  }
  activity() { this.lastActivity = this.now(); }
  update() { this.nextSync = this.now() + this.preferences().syncIntervalSeconds * 1000; }
  async tick() {
    if (!this.unlocked()) return;
    const preferences = this.preferences();
    if (preferences.autoLockEnabled && this.now() - this.lastActivity >= preferences.autoLockMinutes * 60000) { await this.lock(); return; }
    if (preferences.syncEnabled && this.hasSyncDirectory() && this.now() >= this.nextSync) {
      this.update(); await this.synchronize();
    }
  }
}
module.exports = { Preferences, WorkspacePolicy, validatePreferences };
