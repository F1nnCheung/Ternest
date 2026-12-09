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

function boundedRequest(sftp, method, ...args) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('服务器响应超时，请刷新目录确认结果，必要时重新连接')), 30000);
    const finish = (error, result) => { clearTimeout(timer); if (error) reject(error); else resolve(result); };
    try { sftp[method](...args, finish); } catch (error) { finish(error); }
  });
}

async function concurrent(items, limit, action) {
  let next = 0; let failure;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (!failure && next < items.length) {
      const index = next++;
      try { await action(items[index], index); } catch (error) { failure ||= error; }
    }
  }));
  if (failure) throw failure;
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
    this.conflicts = new Map();
    this.removal = null;
  }

  assertOpen() { if (this.closed) throw new Error('SSH 会话已断开'); }

  async targetAttributes(side, target) {
    try { return side === 'remote' ? await request(await this.open(), 'lstat', target) : await fsp.lstat(target); }
    catch (error) { if (error.code === (side === 'remote' ? 2 : 'ENOENT')) return null; throw error; }
  }

  targetSignature(attributes) {
    return attributes && JSON.stringify([attributes.mode, attributes.size, attributes.mtimeMs ?? attributes.mtime, attributes.ino, attributes.dev]);
  }

  async transferTarget(side, source, directory, originalName, isDirectory, options = {}) {
    const policy = options.collision || 'error';
    if (!['error', 'ask', 'replace', 'duplicate'].includes(policy)) throw new Error('同名文件处理方式无效');
    const join = side === 'remote' ? path.posix.join : path.join;
    let name = originalName;
    let target = join(directory, name);
    let attributes = await this.targetAttributes(side, target);
    if (policy === 'duplicate') {
      const extension = isDirectory ? '' : path.posix.extname(originalName);
      const stem = originalName.slice(0, originalName.length - extension.length);
      let available = false;
      for (let number = 2; number <= 10000; number++) {
        name = filename(`${stem} (${number})${extension}`);
        target = join(directory, name);
        if (!await this.targetAttributes(side, target)) { available = true; break; }
      }
      if (!available) throw new Error('无法生成可用的副本名称');
      return { name, target };
    }
    if (policy === 'replace') {
      const confirmed = this.conflicts.get(options.conflictToken);
      this.conflicts.delete(options.conflictToken);
      if (!confirmed || confirmed.side !== side || confirmed.source !== source || confirmed.target !== target) throw new Error('文件替换确认已失效，请重试');
      if (attributes && !isDirectory && attributes.isFile() && this.targetSignature(attributes) === confirmed.signature) return { name, target, signature: confirmed.signature };
      return this.transferTarget(side, source, directory, originalName, isDirectory, { collision: 'ask' });
    }
    if (!attributes) return { name, target };
    if (policy === 'error') throw new Error(side === 'remote' ? '同名文件已存在，请重命名后重试' : '本机同名文件已存在，请重命名后重试');
    const token = crypto.randomUUID();
    while (this.conflicts.size >= 64) this.conflicts.delete(this.conflicts.keys().next().value);
    this.conflicts.set(token, { side, source, target, signature: this.targetSignature(attributes) });
    return { conflict: { token, name, destination: target, canReplace: !isDirectory && attributes.isFile() } };
  }

  async publishFile(side, temporary, selected, transfer) {
    transfer.controller.signal.throwIfAborted();
    this.assertOpen();
    if (!selected.signature) {
      if (side === 'remote') { await ensureMissing(await this.open(), selected.target); await request(await this.open(), 'rename', temporary, selected.target); }
      else await fsp.link(temporary, selected.target);
      return;
    }
    const attributes = await this.targetAttributes(side, selected.target);
    if (!attributes?.isFile() || this.targetSignature(attributes) !== selected.signature) throw new Error('目标文件已变化，请重新确认后传输');
    if (side === 'local') { await fsp.rename(temporary, selected.target); return; }
    const sftp = await this.open();
    const backup = path.posix.join(path.posix.dirname(selected.target), `.ternest-replace-${transfer.id}.bak`);
    await ensureMissing(sftp, backup);
    await request(sftp, 'rename', selected.target, backup);
    try {
      transfer.controller.signal.throwIfAborted();
      await ensureMissing(sftp, selected.target);
      await request(sftp, 'rename', temporary, selected.target);
    } catch (error) {
      try { await ensureMissing(sftp, selected.target); await request(sftp, 'rename', backup, selected.target); }
      catch { throw new Error(`替换未完成，原文件保留在：${backup}`); }
      throw error;
    }
    try { await request(sftp, 'unlink', backup); }
    catch { throw new Error(`文件已替换，原文件备份未清理：${backup}`); }
  }

  async open() {
    this.assertOpen();
    if (this.channel) return this.channel;
    if (!this.opening) {
      this.opening = new Promise((resolve, reject) => {
        let expired = false;
        const timer = setTimeout(() => { expired = true; reject(new Error('服务器响应超时，请刷新目录确认结果，必要时重新连接')); }, 30000);
        this.client.sftp((error, channel) => {
          clearTimeout(timer);
          if (expired) { channel?.end(); return; }
          if (error) return reject(new Error(`无法启动 SFTP：${error.message}`));
          if (this.closed) { channel.end(); return reject(new Error('SSH 会话已断开')); }
          this.channel = channel;
          channel.on('error', () => {});
          channel.on('close', () => {
            if (this.channel === channel) this.channel = null;
            for (const transfer of this.transfers.values()) transfer.controller.abort();
          });
          resolve(channel);
        });
      }).finally(() => { this.opening = null; });
    }
    return this.opening;
  }

  async list(directory = '.') {
    const sftp = await this.open();
    const canonical = await boundedRequest(sftp, 'realpath', remotePath(directory));
    const files = await boundedRequest(sftp, 'readdir', canonical);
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

  startRemove(paths) {
    this.assertOpen();
    if (this.removal) throw new Error('当前会话正在删除项目，请等待完成');
    if (!Array.isArray(paths) || !paths.length || paths.length > 5000) throw new Error('删除项目参数无效');
    const targets = [...new Set(paths.map(remotePath))];
    const job = { operation: 'remove', jobId: crypto.randomUUID(), state: 'running', stage: 'checking', target: targets[0], total: 0, deleted: 0, removedPaths: [], failures: [] };
    this.removal = job;
    let lastNotice = 0;
    const publish = (force = false) => {
      if (!force && Date.now() - lastNotice < 150) return;
      lastNotice = Date.now();
      const { done, ...status } = job;
      this.notify({ ...status, removedPaths: [...job.removedPaths], failures: [...job.failures] });
    };
    publish(true);
    job.done = Promise.resolve().then(async () => {
      for (const target of targets) {
        if (this.closed) { job.failures.push('SSH 会话已断开'); break; }
        const before = job.deleted;
        try {
          await this.remove(target, progress => {
            const stageChanged = job.stage !== progress.stage;
            job.stage = progress.stage; job.target = progress.target;
            job.total = before + progress.total; job.deleted = before + progress.deleted; publish(stageChanged);
          });
          job.removedPaths.push(target);
          publish(true);
        } catch (error) { job.failures.push(error.message); publish(true); }
      }
      job.state = job.failures.length ? 'failed' : 'completed';
    }).catch(error => { job.state = 'failed'; job.failures.push(error.message); }).finally(() => { this.removal = null; publish(true); });
    return { jobId: job.jobId };
  }

  async remove(target, progress = () => {}) {
    const sftp = await this.open();
    remotePath(target);
    const normalized = path.posix.normalize(target);
    if (['/', '.', '..'].includes(normalized) || ['.', '..'].includes(path.posix.basename(target))) throw new Error('不能删除根目录或当前目录');
    const entries = [];
    let current = target;
    let deleted = 0;
    const perform = async (method, remote) => {
      current = remote;
      this.assertOpen();
      this.activity();
      try { return await boundedRequest(sftp, method, remote); }
      catch (error) { error.remote = remote; throw error; }
    };
    try {
      const attributes = await perform('lstat', target);
      const root = attributes.isDirectory() ? await perform('realpath', target) : target;
      if (root === '/') throw new Error('不能删除根目录或当前目录');
      const rootEntry = { path: root, directory: attributes.isDirectory(), symlink: attributes.isSymbolicLink(), children: [], depth: 0 };
      entries.push(rootEntry);
      const directories = rootEntry.directory ? [rootEntry] : [];
      let scanned = 0;
      while (scanned < directories.length) {
        const batch = directories.slice(scanned, scanned + 4); scanned += batch.length;
        await concurrent(batch, 4, async entry => {
          const attrs = await perform('lstat', entry.path);
          if (!attrs.isDirectory() || await perform('realpath', entry.path) !== entry.path) throw new Error('远程文件类型或路径已变化，请刷新目录后重试');
          const children = await perform('readdir', entry.path);
          for (const child of children) {
            if (child.filename === '.' || child.filename === '..') continue;
            if (entry.depth >= 64 || entries.length >= 100000) throw new Error('文件夹层级或项目数量超出限制');
            const remote = path.posix.join(entry.path, filename(child.filename));
            const attrs = Number.isInteger(child.attrs.mode) && (child.attrs.mode & 0o170000) ? child.attrs : await perform('lstat', remote);
            const item = { path: remote, directory: attrs.isDirectory(), symlink: attrs.isSymbolicLink(), children: [], depth: entry.depth + 1 };
            entries.push(item); entry.children.push(item);
            if (item.directory) directories.push(item);
          }
          progress({ stage: 'checking', target: entry.path, total: entries.length, deleted: 0 });
        });
      }
      const total = entries.length;
      progress({ stage: 'deleting', target: root, total, deleted });
      const deleteEntry = async entry => {
        if (attributes.isDirectory()) {
          const parent = path.posix.dirname(entry.path);
          if (await perform('realpath', parent) !== parent) throw new Error('远程文件类型或路径已变化，请刷新目录后重试');
        }
        const attrs = await perform('lstat', entry.path);
        if (attrs.isDirectory() !== entry.directory || attrs.isSymbolicLink() !== entry.symlink) throw new Error('远程文件类型或路径已变化，请刷新目录后重试');
        await perform(entry.directory ? 'rmdir' : 'unlink', entry.path);
        deleted++;
        progress({ stage: 'deleting', target: entry.path, total, deleted });
      };
      const removeTree = async entry => {
        const children = [...entry.children].reverse();
        await concurrent(children.filter(child => !child.directory), 8, deleteEntry);
        for (const directory of children.filter(child => child.directory)) await removeTree(directory);
        await deleteEntry(entry);
      };
      await removeTree(rootEntry);
    } catch (error) {
      const reason = error.code === 3 ? '没有删除权限，请检查当前账号对目录及其内容的访问权限'
        : error.code === 2 ? '目标不存在或已被移动，请刷新目录后重试'
          : error.code === 4 ? '服务器拒绝删除，请检查目录权限、只读限制或目录是否仍被其他程序写入' : error.message;
      throw new Error(`无法删除远程项目\n${error.remote || current}\n${reason}${deleted ? '\n删除未全部完成，已删除的项目无法恢复。' : ''}`, { cause: error });
    }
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
    transfer.advance = bytes => {
      transfer.bytes += bytes;
      this.activity();
      if (Date.now() - lastNotification > 150) { lastNotification = Date.now(); publish(); }
    };
    transfer.meter = () => new Transform({ transform: (chunk, _encoding, callback) => {
      transfer.advance(chunk.length);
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

  async upload(localFile, directory, options = {}) {
    const sftp = await this.open();
    localPath(localFile);
    const attributes = await fsp.lstat(localFile);
    if (attributes.isDirectory()) return this.uploadTree(localFile, directory, options);
    if (!attributes.isFile()) throw new Error('不支持传输符号链接或特殊文件');
    const selected = await this.transferTarget('remote', localFile, remotePath(directory), filename(path.basename(localFile)), false, options);
    if (selected.conflict) return selected;
    const { name, target } = selected;
    return this.start('upload', name, attributes.size, async transfer => {
      this.assertOpen();
      transfer.controller.signal.throwIfAborted();
      const temporary = path.posix.join(path.posix.dirname(target), `.ternest-upload-${transfer.id}.part`);
      try {
        await this.uploadContents(sftp, localFile, temporary, transfer, attributes.size);
        this.assertOpen();
        transfer.controller.signal.throwIfAborted();
        await this.publishFile('remote', temporary, selected, transfer);
      } finally {
        await request(sftp, 'unlink', temporary).catch(() => {});
      }
    });
  }

  async uploadContents(sftp, source, destination, transfer, expectedSize, created = () => {}) {
    const check = () => { this.assertOpen(); transfer.controller.signal.throwIfAborted(); };
    check();
    const input = await fsp.open(source, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
    let handle;
    try {
      const attrs = await input.stat();
      if (!attrs.isFile() || attrs.size !== expectedSize) throw new Error('本机文件类型或大小发生变化，请重试');
      check(); handle = await boundedRequest(sftp, 'open', destination, 'wx', 0o600); created();
      let offset = 0; let failure;
      const workers = Array.from({ length: 8 }, () => 0);
      await concurrent(workers, workers.length, async () => {
        try { while (!failure && offset < expectedSize) {
          check(); const position = offset; const length = Math.min(32768, expectedSize - position); offset += length;
          const buffer = Buffer.allocUnsafe(length); let read = 0;
          while (read < length) {
            const result = await input.read(buffer, read, length - read, position + read);
            if (!result.bytesRead) throw new Error('本机文件类型或大小发生变化，请重试');
            read += result.bytesRead;
          }
          check(); await boundedRequest(sftp, 'write', handle, buffer, 0, length, position);
          transfer.advance(length);
        } } catch (error) { failure ||= error; throw error; }
      });
      check();
      const after = await input.stat();
      if (after.size !== expectedSize || after.mtimeMs !== attrs.mtimeMs) throw new Error('本机文件类型或大小发生变化，请重试');
    } finally {
      try { if (handle) await boundedRequest(sftp, 'close', handle); }
      finally { await input.close(); }
    }
  }

  async download(remoteFile, localFile) {
    localPath(localFile);
    const sftp = await this.open();
    const { size } = await this.downloadInfo(remoteFile);
    return this.start('download', path.posix.basename(remoteFile), size, async (transfer, meter) => {
      this.assertOpen();
      transfer.controller.signal.throwIfAborted();
      const temporary = path.join(path.dirname(localFile), `.ternest-download-${transfer.id}.part`);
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

  async uploadTree(source, directory, options = {}) {
    const sftp = await this.open();
    const selected = await this.transferTarget('remote', localPath(source), remotePath(directory), filename(path.basename(source)), true, options);
    if (selected.conflict) return selected;
    const { name, target } = selected;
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
      const temporary = path.posix.join(directory, `.ternest-upload-${transfer.id}.part`);
      const created = [];
      try {
        for (const entry of entries.filter(item => item.directory)) {
          check();
          const dest = path.posix.join(temporary, ...entry.relative);
          await request(sftp, 'mkdir', dest, { mode: 0o700 });
          created.push({ path: dest, directory: true });
        }
        await concurrent(entries.filter(entry => !entry.directory), 3, async entry => {
          check(); const dest = path.posix.join(temporary, ...entry.relative);
          await this.uploadContents(sftp, entry.source, dest, transfer, entry.size, () => created.push({ path: dest, directory: false }));
          transfer.completedFiles++;
        });
        check();
        await ensureMissing(sftp, target);
        await request(sftp, 'rename', temporary, target);
      } finally {
        for (const item of created.reverse()) await request(sftp, item.directory ? 'rmdir' : 'unlink', item.path).catch(() => {});
      }
    });
  }

  async downloadTo(source, directory, options = {}) {
    const sftp = await this.open();
    const originalName = portableFilename(path.posix.basename(remotePath(source)));
    const parent = await fsp.realpath(localPath(directory));
    const sourceAttributes = await request(sftp, 'lstat', source);
    if (!sourceAttributes.isDirectory() && !sourceAttributes.isFile()) throw new Error('不支持传输符号链接或特殊文件');
    const selected = await this.transferTarget('local', source, parent, originalName, sourceAttributes.isDirectory(), options);
    if (selected.conflict) return selected;
    const { name, target: destination } = selected;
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
      const temporary = path.join(parent, `.ternest-download-${transfer.id}.part`);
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
        if (entries[0].directory) { await ensureLocalMissing(destination); await fsp.rename(temporary, destination); }
        else await this.publishFile('local', temporary, selected, transfer);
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
    this.conflicts.clear();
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
module.exports = { SftpFiles, filename, remotePath, portableFilename, concurrent };
