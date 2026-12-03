const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

const syncIntervals = Object.freeze([60, 300, 600, 900, 1800, 3600]);
const defaults = Object.freeze({ syncEnabled: true, syncIntervalSeconds: 900, autoLockEnabled: true, autoLockMinutes: 15, localTerminalFont: 'system', localTerminalFontSize: 14, localTerminalCopyPaste: false, localTerminalBell: false, localTerminalOptionMeta: false, localTerminalBrightBold: true, localTerminalType: 'xterm-256color' });
function validatePreferences(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !Object.hasOwn(defaults, key))) throw new Error('设置无效');
  const result = { ...defaults, ...value };
  if (typeof result.syncEnabled !== 'boolean' || typeof result.autoLockEnabled !== 'boolean') throw new Error('设置开关无效');
  if (!syncIntervals.includes(result.syncIntervalSeconds)) throw new Error('同步频率须为 1、5、10、15、30 或 60 分钟');
  if (!Number.isInteger(result.autoLockMinutes) || result.autoLockMinutes < 1 || result.autoLockMinutes > 30) throw new Error('自动锁定时间须为 1 至 30 分钟');
  if (!['system', 'meslolgs-nf', 'source-code-pro', 'jetbrains-mono', 'menlo', 'consolas'].includes(result.localTerminalFont) || !Number.isInteger(result.localTerminalFontSize) || result.localTerminalFontSize < 10 || result.localTerminalFontSize > 32 || !['xterm-256color', 'xterm', 'linux', 'vt100'].includes(result.localTerminalType)) throw new Error('本机终端设置无效');
  if (['localTerminalCopyPaste', 'localTerminalBell', 'localTerminalOptionMeta', 'localTerminalBrightBold'].some(name => typeof result[name] !== 'boolean')) throw new Error('本机终端开关无效');
  return result;
}
function migratePreferences(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('设置无效');
  const next = { ...value };
  if (Number.isInteger(next.syncIntervalSeconds) && next.syncIntervalSeconds >= 5 && next.syncIntervalSeconds <= 86400) next.syncIntervalSeconds = syncIntervals.find(interval => interval >= next.syncIntervalSeconds) || syncIntervals.at(-1);
  if (Number.isInteger(next.autoLockMinutes) && next.autoLockMinutes >= 1 && next.autoLockMinutes <= 1440) next.autoLockMinutes = Math.min(next.autoLockMinutes, 30);
  return validatePreferences(next);
}
class Preferences {
  constructor(directory) { this.filename = path.join(directory, 'preferences.json'); this.value = { ...defaults }; }
  async load() {
    try {
      const saved = JSON.parse(await fs.readFile(this.filename, 'utf8'));
      const next = migratePreferences(saved);
      this.value = next;
      if (Object.keys(defaults).some(name => next[name] !== saved[name])) await this.save(next);
    }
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
