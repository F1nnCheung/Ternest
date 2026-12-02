const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { localPath } = require('./local-files.cjs');

function remotePath(value) {
  if (typeof value !== 'string' || !value || value.length > 4096 || value.includes('\0')) throw new Error('远程路径无效');
  return value;
}

function filename(value) {
  if (typeof value !== 'string' || !value || Buffer.byteLength(value) > 255 || /[/\\\x00-\x1f]/.test(value) || value === '.' || value === '..') throw new Error('文件名不能包含路径分隔符或控制字符');
  return value;
}

function request(sftp, method, ...args) {
  return new Promise((resolve, reject) => sftp[method](...args, (error, result) => error ? reject(error) : resolve(result)));
}

async function ensureMissing(sftp, target) {
  try { await request(sftp, 'lstat', target); } catch (error) { if (error.code === 2) return; throw error; }
  throw new Error('同名文件已存在，请重命名后重试');
}

class SftpFiles {
  constructor(client, notify, activity = () => {}) {
    this.client = client;
    this.notify = notify;
    this.activity = activity;
    this.channel = null;
    this.opening = null;
    this.closed = false;
    this.transfers = new Map();
  }

  assertOpen() { if (this.closed) throw new Error('SSH 会话已断开'); }

  async open() {
    this.assertOpen();
    if (this.channel) return this.channel;
    if (!this.opening) {
      this.opening = new Promise((resolve, reject) => this.client.sftp((error, channel) => {
        if (error) return reject(new Error(`无法启动 SFTP：${error.message}`));
        if (this.closed) { channel.end(); return reject(new Error('SSH 会话已断开')); }
        this.channel = channel;
        channel.on('error', () => {});
        channel.on('close', () => {
          this.channel = null;
          for (const transfer of this.transfers.values()) transfer.controller.abort();
        });
        resolve(channel);
      })).finally(() => { this.opening = null; });
    }
    return this.opening;
  }

  async list(directory = '.') {
    const sftp = await this.open();
    const canonical = await request(sftp, 'realpath', remotePath(directory));
    const files = await request(sftp, 'readdir', canonical);
    const entries = files.filter(file => file.filename !== '.' && file.filename !== '..').map(file => ({
      name: filename(file.filename),
      path: path.posix.join(canonical, file.filename),
      type: file.attrs.isDirectory() ? 'directory' : file.attrs.isSymbolicLink() ? 'symlink' : file.attrs.isFile() ? 'file' : 'other',
      size: file.attrs.size,
      modified: file.attrs.mtime,
      mode: file.attrs.mode & 0o777
    })).sort((first, second) => Number(second.type === 'directory') - Number(first.type === 'directory') || first.name.localeCompare(second.name));
    return { path: canonical, parent: path.posix.dirname(canonical), entries: entries.slice(0, 5000), total: entries.length, truncated: entries.length > 5000 };
  }

  async mkdir(directory, name) {
    const sftp = await this.open();
    const target = path.posix.join(remotePath(directory), filename(name));
    await request(sftp, 'mkdir', target, { mode: 0o755 });
    return { path: target };
  }

  async rename(source, name) {
    const sftp = await this.open();
    remotePath(source);
    if (source === '/' || source === '.' || source === '..') throw new Error('不能重命名根目录或当前目录');
    const target = path.posix.join(path.posix.dirname(source), filename(name));
    if (target === source) return { path: target };
    await ensureMissing(sftp, target);
    await request(sftp, 'rename', source, target);
    return { path: target };
  }

  async remove(target) {
    const sftp = await this.open();
    remotePath(target);
    if (target === '/' || target === '.' || target === '..') throw new Error('不能删除根目录或当前目录');
    const attributes = await request(sftp, 'lstat', target);
    await request(sftp, attributes.isDirectory() ? 'rmdir' : 'unlink', target);
    return {};
  }

  async downloadInfo(target) {
    const sftp = await this.open();
    const attributes = await request(sftp, 'stat', remotePath(target));
    if (!attributes.isFile()) throw new Error('请选择普通文件下载；目录请进入后逐个下载');
    return { size: attributes.size };
  }

  start(direction, name, total, run) {
    this.assertOpen();
    if (this.transfers.size >= 3) throw new Error('每个会话最多同时传输 3 个项目');
    const id = crypto.randomUUID();
    const transfer = { id, direction, name, total, bytes: 0, controller: new AbortController(), state: 'running' };
    this.transfers.set(id, transfer);
    let lastNotification = 0;
    const publish = () => this.notify({ transferId: id, direction, name, total: transfer.total, files: transfer.files, completedFiles: transfer.completedFiles, bytes: transfer.bytes, state: transfer.state, error: transfer.error || '' });
    transfer.meter = () => new Transform({ transform: (chunk, _encoding, callback) => {
      transfer.bytes += chunk.length;
      this.activity();
      if (Date.now() - lastNotification > 150) { lastNotification = Date.now(); publish(); }
      callback(null, chunk);
    } });
    transfer.done = Promise.resolve().then(() => run(transfer, transfer.meter())).then(() => {
      transfer.state = 'completed';
    }).catch(error => {
      transfer.state = transfer.controller.signal.aborted ? 'canceled' : 'failed';
      transfer.error = transfer.state === 'canceled' ? '传输已取消' : error.message;
    }).finally(() => { this.transfers.delete(id); publish(); });
    publish();
    return { transferId: id, direction, name, total };
  }

  async upload(localFile, directory) {
    const sftp = await this.open();
    localPath(localFile);
    const attributes = await fsp.lstat(localFile);
    if (attributes.isDirectory()) return this.uploadTree(localFile, directory);
    if (!attributes.isFile()) throw new Error('不支持传输符号链接或特殊文件');
    const name = filename(path.basename(localFile));
    const target = path.posix.join(remotePath(directory), name);
    await ensureMissing(sftp, target);
    return this.start('upload', name, attributes.size, async (transfer, meter) => {
      this.assertOpen();
      transfer.controller.signal.throwIfAborted();
      const temporary = path.posix.join(path.posix.dirname(target), `.harbor-upload-${transfer.id}.part`);
      const handle = await request(sftp, 'open', temporary, 'wx', 0o600);
      const output = sftp.createWriteStream(temporary, { handle, autoClose: true });
      try {
        await pipeline(fs.createReadStream(localFile, { flags: fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) }), meter, output, { signal: transfer.controller.signal });
        this.assertOpen();
        transfer.controller.signal.throwIfAborted();
        await ensureMissing(sftp, target);
        await request(sftp, 'rename', temporary, target);
      } finally {
        await request(sftp, 'unlink', temporary).catch(() => {});
      }
    });
  }

  async download(remoteFile, localFile) {
    localPath(localFile);
    const sftp = await this.open();
    const { size } = await this.downloadInfo(remoteFile);
    return this.start('download', path.posix.basename(remoteFile), size, async (transfer, meter) => {
      this.assertOpen();
      transfer.controller.signal.throwIfAborted();
      const temporary = path.join(path.dirname(localFile), `.harbor-download-${transfer.id}.part`);
      const handle = await request(sftp, 'open', remoteFile, 'r');
      const input = sftp.createReadStream(remoteFile, { handle, autoClose: true });
      let created = false;
      const output = fs.createWriteStream(temporary, { flags: 'wx', mode: 0o600 });
      output.once('open', () => { created = true; });
      try {
        await pipeline(input, meter, output, { signal: transfer.controller.signal });
        this.assertOpen();
        transfer.controller.signal.throwIfAborted();
        await fsp.rename(temporary, localFile);
      } finally {
        if (created) await fsp.unlink(temporary).catch(() => {});
      }
    });
  }

  async uploadTree(source, directory) {
    const sftp = await this.open();
    const name = filename(path.basename(localPath(source)));
    const target = path.posix.join(remotePath(directory), name);
    await ensureMissing(sftp, target);
    return this.start('upload', name, 0, async transfer => {
      const check = () => { this.assertOpen(); transfer.controller.signal.throwIfAborted(); this.activity(); };
      const entries = [];
      const walk = async (current, relative = [], depth = 0) => {
        check();
        if (depth > 64 || entries.length >= 100000) throw new Error('文件夹层级或项目数量超出限制');
        const attrs = await fsp.lstat(current);
        if (!attrs.isDirectory() && !attrs.isFile()) throw new Error('文件夹含符号链接或特殊文件，请移除后再传输');
        entries.push({ source: current, relative, directory: attrs.isDirectory(), size: attrs.isFile() ? attrs.size : 0 });
        if (attrs.isDirectory()) for (const child of await fsp.readdir(current)) await walk(path.join(current, child), [...relative, filename(child)], depth + 1);
      };
      await walk(source);
      transfer.total = entries.reduce((sum, entry) => sum + entry.size, 0);
      transfer.files = entries.filter(entry => !entry.directory).length;
      transfer.completedFiles = 0;
      const temporary = path.posix.join(directory, `.harbor-upload-${transfer.id}.part`);
      const created = [];
      try {
        for (const entry of entries) {
          check();
          const dest = path.posix.join(temporary, ...entry.relative);
          if (entry.directory) {
            await request(sftp, 'mkdir', dest, { mode: 0o700 });
            created.push({ path: dest, directory: true });
          } else {
            const attrs = await fsp.lstat(entry.source);
            if (!attrs.isFile()) throw new Error('本机文件类型发生变化，请重试');
            const handle = await request(sftp, 'open', dest, 'wx', 0o600);
            created.push({ path: dest, directory: false });
            await pipeline(fs.createReadStream(entry.source, { flags: fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) }), transfer.meter(), sftp.createWriteStream(dest, { handle, autoClose: true }), { signal: transfer.controller.signal });
            transfer.completedFiles++;
          }
        }
        check();
        await ensureMissing(sftp, target);
        await request(sftp, 'rename', temporary, target);
      } finally {
        for (const item of created.reverse()) await request(sftp, item.directory ? 'rmdir' : 'unlink', item.path).catch(() => {});
      }
    });
  }

  async downloadTo(source, directory) {
    const sftp = await this.open();
    const name = portableFilename(path.posix.basename(remotePath(source)));
    const parent = await fsp.realpath(localPath(directory));
    const destination = path.join(parent, name);
    await ensureLocalMissing(destination);
    return this.start('download', name, 0, async transfer => {
      const check = () => { this.assertOpen(); transfer.controller.signal.throwIfAborted(); this.activity(); };
      const entries = [];
      const walk = async (current, relative = [], depth = 0) => {
        check();
        if (depth > 64 || entries.length >= 100000) throw new Error('文件夹层级或项目数量超出限制');
        const attrs = await request(sftp, 'lstat', current);
        if (!attrs.isDirectory() && !attrs.isFile()) throw new Error('不支持传输符号链接或特殊文件');
        entries.push({ source: current, relative, directory: attrs.isDirectory(), size: attrs.isFile() ? attrs.size : 0 });
        if (attrs.isDirectory()) {
          const children = await request(sftp, 'readdir', current);
          const names = new Set();
          for (const child of children) {
            if (child.filename === '.' || child.filename === '..') continue;
            const safe = portableFilename(child.filename);
            const key = process.platform === 'win32' || process.platform === 'darwin' ? safe.normalize('NFC').toLowerCase() : safe;
            if (names.has(key)) throw new Error('目录包含本机无法区分的同名文件');
            names.add(key);
            await walk(path.posix.join(current, safe), [...relative, safe], depth + 1);
          }
        }
      };
      await walk(source);
      transfer.total = entries.reduce((sum, entry) => sum + entry.size, 0);
      transfer.files = entries.filter(entry => !entry.directory).length;
      transfer.completedFiles = 0;
      const temporary = path.join(parent, `.harbor-download-${transfer.id}.part`);
      let created = false;
      try {
        for (const entry of entries) {
          check();
          const dest = path.join(temporary, ...entry.relative);
          if (entry.directory) { await fsp.mkdir(dest, { mode: 0o700 }); created = true; }
          else {
            const attrs = await request(sftp, 'lstat', entry.source);
            if (!attrs.isFile()) throw new Error('远程文件类型发生变化，请重试');
            const handle = await request(sftp, 'open', entry.source, 'r');
            const output = fs.createWriteStream(dest, { flags: 'wx', mode: 0o600 });
            output.once('open', () => { created = true; });
            await pipeline(sftp.createReadStream(entry.source, { handle, autoClose: true }), transfer.meter(), output, { signal: transfer.controller.signal });
            transfer.completedFiles++;
          }
        }
        check();
        await ensureLocalMissing(destination);
        if (entries[0].directory) await fsp.rename(temporary, destination);
        else await fsp.link(temporary, destination);
      } finally {
        if (created) await fsp.rm(temporary, { recursive: true, force: true }).catch(() => {});
      }
    });
  }

  cancel(id) {
    const transfer = this.transfers.get(id);
    if (transfer) transfer.controller.abort();
    return { canceled: Boolean(transfer) };
  }

  close() {
    this.closed = true;
    for (const transfer of this.transfers.values()) transfer.controller.abort();
    const channel = this.channel;
    Promise.allSettled([...this.transfers.values()].map(transfer => transfer.done)).then(() => channel?.end());
  }
}

function portableFilename(value) {
  filename(value);
  if (/[<>:"|?*]/.test(value) || /[. ]$/.test(value) || /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(value)) throw new Error('远程文件名不兼容本机，请先在服务器重命名');
  return value;
}
async function ensureLocalMissing(target) {
  try { await fsp.lstat(target); } catch (error) { if (error.code === 'ENOENT') return; throw error; }
  throw new Error('本机同名文件已存在，请重命名后重试');
}
module.exports = { SftpFiles, filename, remotePath, portableFilename };
