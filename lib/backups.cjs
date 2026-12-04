const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

function defaultBackupDirectory({ documents, userData, packaged, isolated }) {
  if (!packaged || isolated) return path.join(userData, 'backups');
  return path.join(documents, 'Ternest');
}

function isInsideDirectory(parent, directory) {
  const relative = path.relative(path.resolve(parent), path.resolve(directory));
  return !relative || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative));
}

class Backups {
  constructor({ vault, preferences, defaultDirectory, fallbackDirectory }) {
    Object.assign(this, { vault, preferences, defaultDirectory, fallbackDirectory });
    this.error = '';
  }

  snapshot() {
    return { backupDirectory: this.preferences.value.backupDirectory || this.defaultDirectory, lastBackupAt: this.preferences.value.lastBackupAt, backupError: this.error };
  }

  async directory() {
    let directory = this.preferences.value.backupDirectory || this.defaultDirectory;
    try { await fs.mkdir(directory, { recursive: true, mode: 0o700 }); await fs.access(directory, require('node:fs').constants.W_OK); }
    catch (error) {
      if (this.preferences.value.backupDirectory || directory === this.fallbackDirectory || !['EACCES', 'EPERM', 'EROFS'].includes(error.code)) throw error;
      directory = this.fallbackDirectory;
      await fs.mkdir(directory, { recursive: true, mode: 0o700 });
    }
    if (this.preferences.value.backupDirectory !== directory) await this.preferences.save({ backupDirectory: directory });
    return directory;
  }

  async existingFiles() {
    const directory = this.snapshot().backupDirectory;
    return (await fs.readdir(directory, { withFileTypes: true })).filter(entry => entry.isFile() && /\.ternest$/i.test(entry.name)).map(entry => entry.name);
  }

  async migrateDirectory(previousDirectory) {
    const directory = this.defaultDirectory;
    await fs.mkdir(directory, { recursive: true, mode: 0o700 });
    const entries = await fs.readdir(previousDirectory, { withFileTypes: true }).catch(error => { if (error.code === 'ENOENT') return []; throw error; });
    for (const entry of entries) {
      if (!entry.isFile() || !/\.ternest$/i.test(entry.name)) continue;
      const source = path.join(previousDirectory, entry.name), destination = path.join(directory, entry.name);
      try { await fs.copyFile(source, destination, require('node:fs').constants.COPYFILE_EXCL); }
      catch (error) { if (error.code !== 'EEXIST' || !(await fs.readFile(source)).equals(await fs.readFile(destination))) throw error; }
    }
    await this.preferences.save({ backupDirectory: directory });
  }

  async run() {
    this.vault.requireUnlocked();
    try {
      const directory = await this.directory();
      const timestamp = new Date().toISOString();
      const filename = path.join(directory, `Ternest-${timestamp.replace(/[:.]/g, '-')}-${crypto.randomUUID()}.ternest`);
      await this.vault.export(filename);
      await this.preferences.save({ lastBackupAt: timestamp });
      this.error = '';
    } catch (error) { this.error = error.message; }
    return this.snapshot();
  }

  async exportFile(filename) {
    await this.vault.export(filename);
    await this.preferences.save({ lastBackupAt: new Date().toISOString() });
    this.error = '';
  }
}

module.exports = { Backups, defaultBackupDirectory, isInsideDirectory };
