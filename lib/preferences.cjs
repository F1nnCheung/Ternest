const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

const syncIntervals = Object.freeze([60, 300, 600, 900, 1800, 3600]);
const autoLockIntervals = Object.freeze([1, 3, 5, 10, 15, 20, 30]);
const defaults = Object.freeze({ backupEnabled: false, backupIntervalSeconds: 900, backupDirectory: '', lastBackupAt: '', autoLockEnabled: true, autoLockMinutes: 5, localTerminalFont: 'system', localTerminalFontSize: 14, localTerminalCopyPaste: false, localTerminalBell: false, localTerminalOptionMeta: false, localTerminalBrightBold: true, localTerminalType: 'xterm-256color' });
function validatePreferences(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !Object.hasOwn(defaults, key))) throw new Error('设置无效');
  const result = { ...defaults, ...value };
  if (typeof result.backupEnabled !== 'boolean' || typeof result.autoLockEnabled !== 'boolean') throw new Error('设置开关无效');
  if (!syncIntervals.includes(result.backupIntervalSeconds)) throw new Error('自动备份频率须为 1、5、10、15、30 或 60 分钟');
  if (typeof result.backupDirectory !== 'string' || result.backupDirectory.length > 4096 || /[\0\r\n]/.test(result.backupDirectory) || (result.backupDirectory && !path.isAbsolute(result.backupDirectory))) throw new Error('备份目录无效');
  if (typeof result.lastBackupAt !== 'string' || (result.lastBackupAt && (!Number.isFinite(Date.parse(result.lastBackupAt)) || new Date(result.lastBackupAt).toISOString() !== result.lastBackupAt))) throw new Error('备份时间无效');
  if (!autoLockIntervals.includes(result.autoLockMinutes)) throw new Error('自动锁定时间须为 1、3、5、10、15、20 或 30 分钟');
  if (!['system', 'meslolgs-nf', 'source-code-pro', 'jetbrains-mono', 'menlo', 'consolas'].includes(result.localTerminalFont) || !Number.isInteger(result.localTerminalFontSize) || result.localTerminalFontSize < 10 || result.localTerminalFontSize > 32 || !['xterm-256color', 'xterm', 'linux', 'vt100'].includes(result.localTerminalType)) throw new Error('本机终端设置无效');
  if (['localTerminalCopyPaste', 'localTerminalBell', 'localTerminalOptionMeta', 'localTerminalBrightBold'].some(name => typeof result[name] !== 'boolean')) throw new Error('本机终端开关无效');
  return result;
}
function migratePreferences(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('设置无效');
  const next = { ...value };
  if (Object.hasOwn(next, 'syncEnabled') || Object.hasOwn(next, 'syncIntervalSeconds')) {
    next.backupEnabled ??= false;
    next.backupIntervalSeconds ??= next.syncIntervalSeconds;
    delete next.syncEnabled; delete next.syncIntervalSeconds;
  }
  if (Number.isInteger(next.backupIntervalSeconds) && next.backupIntervalSeconds >= 5 && next.backupIntervalSeconds <= 86400) next.backupIntervalSeconds = syncIntervals.find(interval => interval >= next.backupIntervalSeconds) || syncIntervals.at(-1);
  if (Number.isInteger(next.autoLockMinutes) && next.autoLockMinutes >= 1 && next.autoLockMinutes <= 1440) next.autoLockMinutes = autoLockIntervals.findLast(interval => interval <= next.autoLockMinutes) || 1;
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
  constructor({ preferences, unlocked, lockEnabled = () => false, backup, lock, now = () => Date.now() }) {
    Object.assign(this, { preferences, unlocked, lockEnabled, backup, lock, now });
    this.activity(); this.update();
  }
  activity() { this.lastActivity = this.now(); }
  update() { this.nextBackup = this.now() + this.preferences().backupIntervalSeconds * 1000; }
  async tick() {
    if (!this.unlocked()) return;
    const preferences = this.preferences();
    if (this.lockEnabled() && preferences.autoLockEnabled && this.now() - this.lastActivity >= preferences.autoLockMinutes * 60000) { await this.lock(); return; }
    if (preferences.backupEnabled && this.now() >= this.nextBackup) {
      this.update(); await this.backup();
    }
  }
}
module.exports = { Preferences, WorkspacePolicy, validatePreferences };
