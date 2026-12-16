const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { localPath } = require('./local-files.cjs');
const activeStaging = new Set();
const pendingRequests = new WeakMap();
const connectionLossHandlers = new WeakMap();

function remotePath(value) {
  if (typeof value !== 'string' || !value || value.length > 4096 || value.includes('\0')) throw new Error('远程路径无效');
  return value;
}

function filename(value) {
  if (typeof value !== 'string' || !value || Buffer.byteLength(value) > 255 || /[/\\\x00-\x1f]/.test(value) || value === '.' || value === '..') throw new Error('文件名不能包含路径分隔符或控制字符');
  return value;
}

function request(sftp, method, ...args) {
  return boundedRequest(sftp, method, ...args);
}

function boundedRequest(sftp, method, ...args) {
  return new Promise((resolve, reject) => {
    let pending = pendingRequests.get(sftp);
    if (!pending) {
      pending = { closed: false, callbacks: new Set() }; pendingRequests.set(sftp, pending);
      sftp.once?.('close', () => { pending.closed = true; for (const callback of [...pending.callbacks]) callback(); });
    }
    if (pending.closed) return reject(new Error('SSH 会话已断开'));
    let settled = false;
    let expired = false;
    const timer = setTimeout(() => { expired = true; connectionLossHandlers.get(sftp)?.(); finish(new Error('服务器响应超时，请刷新目录确认结果，必要时重新连接')); }, 30000);
    const onClose = () => finish(new Error('SSH 会话已断开'));
    const finish = (error, result) => {
      if (settled) {
        if (expired && method === 'open' && !error && result && !pending.closed) {
          try { sftp.close(result, () => {}); } catch {}
        }
        return;
      }
      settled = true; clearTimeout(timer); pending.callbacks.delete(onClose);
      if (error) reject(error); else resolve(result);
    };
    pending.callbacks.add(onClose);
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
    this.cancelOpening = null;
    this.closed = false;
    this.transfers = new Map();
    this.conflicts = new Map();
    this.retained = new Map();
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
    if (!['error', 'ask', 'replace', 'duplicate', 'merge'].includes(policy)) throw new Error('同名文件处理方式无效');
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
    if (policy === 'replace' || policy === 'merge') {
      const confirmed = this.conflicts.get(options.conflictToken);
      this.conflicts.delete(options.conflictToken);
      if (!confirmed || confirmed.side !== side || confirmed.source !== source || confirmed.target !== target) throw new Error('文件替换确认已失效，请重试');
      const compatible = attributes && (isDirectory ? attributes.isDirectory() : attributes.isFile());
      if (compatible && (policy !== 'merge' || isDirectory) && this.targetSignature(attributes) === confirmed.signature && (!isDirectory || await this.treeSignature(side, target) === confirmed.treeSignature)) return { name, target, signature: confirmed.signature, directory: isDirectory, treeSignature: confirmed.treeSignature, merge: policy === 'merge' };
      const retry = await this.transferTarget(side, source, directory, originalName, isDirectory, { collision: 'ask' });
      if (retry.conflict) {
        const previous = JSON.parse(confirmed.signature);
        const current = JSON.parse(this.targetSignature(attributes));
        const fields = ['mode', 'size', 'modified', 'identity', 'identity'];
        retry.conflict.changed = true;
        retry.conflict.changes = [...new Set(fields.filter((_field, index) => previous[index] !== current?.[index]))];
        if (!retry.conflict.changes.length) retry.conflict.changes.push('contents');
      }
      return retry;
    }
    if (!attributes) return { name, target };
    if (policy === 'error') throw new Error(side === 'remote' ? '同名文件已存在，请重命名后重试' : '本机同名文件已存在，请重命名后重试');
    const token = crypto.randomUUID();
    while (this.conflicts.size >= 64) this.conflicts.delete(this.conflicts.keys().next().value);
    const canReplace = isDirectory ? attributes.isDirectory() : attributes.isFile();
    this.conflicts.set(token, { side, source, target, signature: this.targetSignature(attributes), treeSignature: isDirectory && attributes.isDirectory() ? await this.treeSignature(side, target) : undefined });
    return { conflict: { token, name, destination: target, canReplace, canMerge: isDirectory && attributes.isDirectory(), directory: isDirectory } };
  }

  async treeEntries(side, root) {
    const entries = [];
    const walk = async (target, relative = [], depth = 0) => {
      this.assertOpen(); this.activity();
      if (depth > 64 || entries.length >= 100000) throw new Error('文件夹层级或项目数量超出限制');
      const attrs = await this.targetAttributes(side, target);
      if (!attrs || (!attrs.isFile() && !attrs.isDirectory())) throw new Error('不支持传输符号链接或特殊文件');
      entries.push({ relative, directory: attrs.isDirectory(), signature: this.targetSignature(attrs) });
      if (attrs.isDirectory()) {
        const children = side === 'remote' ? (await boundedRequest(await this.open(), 'readdir', target)).map(item => item.filename) : await fsp.readdir(target);
        for (const child of children.filter(name => !['.', '..'].includes(name)).sort()) await walk((side === 'remote' ? path.posix.join : path.join)(target, filename(child)), [...relative, child], depth + 1);
      }
    };
    await walk(root);
    return entries;
  }

  async treeSignature(side, root) {
    return crypto.createHash('sha256').update(JSON.stringify(await this.treeEntries(side, root))).digest('hex');
  }

  async validateSources(side, entries, transfer) {
    await concurrent(entries, 8, async entry => {
      this.assertOpen(); transfer.controller.signal.throwIfAborted();
      const attrs = await this.targetAttributes(side, entry.source);
      if (!attrs || this.targetSignature(attrs) !== entry.signature) throw new Error('续传源文件已变化，请重试');
    });
  }

  async publishFile(side, temporary, selected, transfer) {
    transfer.publishing = true;
    transfer.controller.signal.throwIfAborted();
    this.assertOpen();
    if (!selected.signature) {
      if (side === 'remote') { await ensureMissing(await this.open(), selected.target); await request(await this.open(), 'rename', temporary, selected.target); }
      else if (selected.directory) { await ensureLocalMissing(selected.target); await fsp.rename(temporary, selected.target); }
      else await fsp.link(temporary, selected.target);
      return;
    }
    const attributes = await this.targetAttributes(side, selected.target);
    if (!(selected.directory ? attributes?.isDirectory() : attributes?.isFile()) || this.targetSignature(attributes) !== selected.signature || (selected.directory && await this.treeSignature(side, selected.target) !== selected.treeSignature)) throw new Error('目标文件已变化，请重新确认后传输');
    if (side === 'local' && !selected.directory) { await fsp.rename(temporary, selected.target); return; }
    const sftp = side === 'remote' ? await this.open() : null;
    const rename = (source, target) => side === 'remote' ? request(sftp, 'rename', source, target) : fsp.rename(source, target);
    const missing = target => side === 'remote' ? ensureMissing(sftp, target) : ensureLocalMissing(target);
    const paths = side === 'remote' ? path.posix : path;
    const backup = paths.join(paths.dirname(selected.target), `.ternest-replace-${transfer.id}.bak`);
    await missing(backup);
    await rename(selected.target, backup);
    try {
      transfer.controller.signal.throwIfAborted();
      await missing(selected.target);
      await rename(temporary, selected.target);
    } catch (error) {
      try { await missing(selected.target); await rename(backup, selected.target); }
      catch {
        transfer.recoveryRequired = true;
        throw new Error(`替换未完成，原文件保留在：\n${backup}`, { cause: error });
      }
      throw error;
    }
    try { if (side === 'local') await fsp.rm(backup, { recursive: true }); else if (selected.directory) await this.remove(backup); else await request(sftp, 'unlink', backup); }
    catch (error) {
      transfer.recoveryRequired = true;
      throw new Error(`文件已替换，原文件备份未清理：\n${backup}`, { cause: error });
    }
  }

  async staged(side, source, selected, transfer, entries, run) {
    const paths = side === 'remote' ? path.posix : path;
    const peer = [this.client.config?.host, this.client.config?.port, this.client.config?.username];
    const key = crypto.createHash('sha256').update(JSON.stringify([peer, source, selected.target, selected.sourceSignature, entries?.map(entry => [entry.relative, entry.directory, entry.size, entry.modified])])).digest('hex').slice(0, 32);
    const parent = side === 'remote' ? await boundedRequest(await this.open(), 'realpath', paths.dirname(selected.target)) : await fsp.realpath(paths.dirname(selected.target));
    const temporary = paths.join(parent, `.ternest-${transfer.direction}-${key}.part`);
    transfer.recovery = { id: transfer.id, direction: transfer.direction, name: transfer.name, total: transfer.total, files: transfer.files, side, source, selected: { ...selected }, entries };
    const lock = JSON.stringify([side, side === 'remote' ? peer : null, paths.join(parent, paths.basename(selected.target))]);
    if (activeStaging.has(lock)) throw new Error('同一目标已有传输任务，请等待完成');
    activeStaging.add(lock);
    let completed = false;
    let hadExisting = false;
    let operationError;
    let cleanupError;
    try {
      const attrs = await this.targetAttributes(side, temporary);
      hadExisting = Boolean(attrs);
      if (attrs && (entries ? !attrs.isDirectory() : !attrs.isFile())) throw new Error('续传临时项目类型无效，请移除后重试');
      if (attrs) {
        const canonical = side === 'remote' ? await boundedRequest(await this.open(), 'realpath', temporary) : await fsp.realpath(temporary);
        if (canonical !== temporary) throw new Error('续传临时项目类型无效，请移除后重试');
        if (entries) {
          const allowed = new Map(entries.map(entry => [JSON.stringify(entry.relative), entry.directory]));
          for (const item of await this.treeEntries(side, temporary)) if (allowed.get(JSON.stringify(item.relative)) !== item.directory) throw new Error('续传临时项目类型无效，请移除后重试');
        }
      }
      transfer.resumable = true;
      try {
        await run(temporary);
        completed = true;
      } catch (error) {
        operationError = error;
      }
    } finally {
      try {
        if ((completed || transfer.discard || (!hadExisting && !transfer.bytes)) && transfer.resumable) {
          transfer.stage = 'cleaning'; transfer.cleanupTotal = 0; transfer.cleanupDeleted = 0; transfer.publish();
          try {
            if (side === 'local') await fsp.rm(temporary, { recursive: true, force: true });
            else if (await this.targetAttributes(side, temporary)) await this.remove(temporary, progress => {
              const stageChanged = transfer.cleanupStage !== progress.stage;
              transfer.cleanupStage = progress.stage;
              transfer.cleanupTotal = progress.total; transfer.cleanupDeleted = progress.deleted;
              if (stageChanged) transfer.publish(); else transfer.report();
            });
            transfer.resumable = false;
          } catch (error) {
            cleanupError = error;
          }
        }
        if ((!completed || cleanupError) && transfer.resumable && !this.closed && (!transfer.discard || cleanupError)) {
          const attrs = await this.targetAttributes(side, temporary).catch(() => null);
          if (attrs) {
            while (this.retained.size >= 64) this.retained.delete(this.retained.keys().next().value);
            const treeSignature = attrs.isDirectory() ? await this.treeSignature(side, temporary).catch(() => null) : undefined;
            this.retained.set(transfer.id, { side, temporary, lock, signature: this.targetSignature(attrs), treeSignature });
          }
        }
      } finally { activeStaging.delete(lock); }
    }
    if (cleanupError) {
      transfer.recoveryRequired = true;
      const detail = `${operationError && operationError.name !== 'AbortError' ? `${operationError.message}\n` : ''}临时内容未清理：\n${temporary}\n${cleanupError.message}`;
      throw new Error(detail, { cause: operationError || cleanupError });
    }
    if (operationError) throw operationError;
  }

  async mergeTree(side, temporary, selected, entries, transfer) {
    transfer.publishing = true;
    const paths = side === 'remote' ? path.posix : path;
    if (await this.treeSignature(side, selected.target) !== selected.treeSignature) throw new Error('目标文件已变化，请重新确认后传输');
    const targets = [];
    // Preflight every type conflict before publishing any incoming file.
    for (const entry of entries) {
      const target = paths.join(selected.target, ...entry.relative);
      const attrs = await this.targetAttributes(side, target);
      if (attrs && (entry.directory ? !attrs.isDirectory() : !attrs.isFile())) throw new Error('合并遇到文件类型冲突，请改名或保留副本');
      targets.push({ entry, target, signature: this.targetSignature(attrs) });
    }
    for (const { entry, target, signature } of targets) {
      transfer.controller.signal.throwIfAborted(); this.assertOpen();
      const parent = paths.dirname(target);
      const canonical = side === 'remote' ? await boundedRequest(await this.open(), 'realpath', parent) : await fsp.realpath(parent);
      if (canonical !== parent) throw new Error('目标文件已变化，请重新确认后传输');
      if (entry.directory) {
        const attrs = await this.targetAttributes(side, target);
        if (attrs && !attrs.isDirectory()) throw new Error('目标文件已变化，请重新确认后传输');
        if (!attrs) {
          if (side === 'remote') await request(await this.open(), 'mkdir', target, { mode: 0o700 });
          else await fsp.mkdir(target, { mode: 0o700 });
        }
      } else {
        const stagedFile = paths.join(temporary, ...entry.relative);
        await this.publishFile(side, stagedFile, { target, signature }, transfer);
        if (side === 'local') await fsp.unlink(stagedFile).catch(error => { if (error.code !== 'ENOENT') throw error; });
      }
    }
  }

  async matchingPrefix(sftp, remoteHandle, localHandle, length, transfer) {
    transfer.stage = 'verifying'; transfer.publish();
    let offset = 0;
    while (offset < length) {
      this.assertOpen(); transfer.controller.signal.throwIfAborted(); this.activity();
      const count = Math.min(32768, length - offset);
      const remote = Buffer.alloc(count); const local = Buffer.alloc(count);
      let received = 0; let read = 0;
      while (received < count) {
        const bytes = await boundedRequest(sftp, 'read', remoteHandle, remote, received, count - received, offset + received);
        if (!bytes) throw new Error('续传源文件已变化，请重试');
        received += bytes;
      }
      while (read < count) {
        const { bytesRead } = await localHandle.read(local, read, count - read, offset + read);
        if (!bytesRead) throw new Error('续传源文件已变化，请重试');
        read += bytesRead;
      }
      if (!remote.equals(local)) break;
      offset += count;
    }
    transfer.resumedBytes = (transfer.resumedBytes || 0) + offset;
    transfer.stage = 'transferring'; transfer.advance(offset); transfer.publish();
    return offset;
  }

  async open() {
    this.assertOpen();
    if (this.channel) return this.channel;
    if (!this.opening) {
      this.opening = new Promise((resolve, reject) => {
        let expired = false;
        const timer = setTimeout(() => { expired = true; this.connectionLost?.(); reject(new Error('服务器响应超时，请刷新目录确认结果，必要时重新连接')); }, 30000);
        this.cancelOpening = () => { expired = true; clearTimeout(timer); reject(new Error('SSH 会话已断开')); };
        try { this.client.sftp((error, channel) => {
          clearTimeout(timer);
          if (expired) { channel?.end(); return; }
          if (error) return reject(new Error(`无法启动 SFTP：${error.message}`));
          if (this.closed) { channel.end(); return reject(new Error('SSH 会话已断开')); }
          this.channel = channel;
          connectionLossHandlers.set(channel, () => this.connectionLost?.());
          channel.on('error', () => {});
          channel.on('close', () => {
            if (!this.closed) this.connectionLost?.();
            if (this.channel === channel) this.channel = null;
            for (const transfer of this.transfers.values()) transfer.controller.abort();
          });
          resolve(channel);
        }); } catch (error) { clearTimeout(timer); reject(error); }
      }).finally(() => { this.opening = null; this.cancelOpening = null; });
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
        const batch = directories.slice(scanned, scanned + 8); scanned += batch.length;
        await concurrent(batch, 8, async entry => {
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
      // Delete files a level at a time, then remove empty directories bottom-up.
      // A parent is checked again for every mutation; symlinks are never followed.
      const levels = [];
      for (const entry of entries) (levels[entry.depth] ||= []).push(entry);
      for (const level of levels) await concurrent(level.filter(entry => !entry.directory).reverse(), 8, deleteEntry);
      for (const level of levels.reverse()) await concurrent(level.filter(entry => entry.directory).reverse(), 8, deleteEntry);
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

  start(direction, name, total, run, id = crypto.randomUUID()) {
    this.assertOpen();
    if (this.transfers.size >= 3) throw new Error('每个会话最多同时传输 3 个项目');
    const transfer = { id, direction, name, total, bytes: 0, controller: new AbortController(), state: 'running' };
    this.transfers.set(id, transfer);
    let lastNotification = 0;
    const publish = () => this.notify({ transferId: id, direction, name, total: transfer.total, files: transfer.files, completedFiles: transfer.completedFiles, bytes: transfer.bytes, resumedBytes: transfer.resumedBytes || 0, resumable: Boolean(transfer.resumable), stage: transfer.stage, cancelRequested: Boolean(transfer.discard), cleanupTotal: transfer.cleanupTotal, cleanupDeleted: transfer.cleanupDeleted, state: transfer.state, error: transfer.error || '' });
    transfer.publish = publish;
    transfer.report = () => { if (Date.now() - lastNotification > 150) { lastNotification = Date.now(); publish(); } };
    transfer.advance = bytes => {
      transfer.bytes += bytes;
      this.activity();
      transfer.report();
    };
    transfer.done = Promise.resolve().then(() => run(transfer)).then(() => {
      transfer.state = 'completed';
    }).catch(error => {
      transfer.state = transfer.recoveryRequired ? 'failed' : transfer.paused || (!transfer.discard && transfer.resumable && (this.closed || transfer.controller.signal.aborted)) ? 'paused' : transfer.controller.signal.aborted ? 'canceled' : 'failed';
      transfer.error = transfer.state === 'canceled' ? '传输已取消' : transfer.state === 'paused' ? '' : error.message;
    }).finally(() => { this.transfers.delete(id); publish(); });
    publish();
    return { transferId: id, direction, name, total };
  }

  async upload(localFile, directory, options = {}) {
    const sftp = await this.open();
    directory = await request(sftp, 'realpath', remotePath(directory));
    localPath(localFile);
    const attributes = await fsp.lstat(localFile);
    if (attributes.isDirectory()) return this.uploadTree(localFile, directory, options);
    if (!attributes.isFile()) throw new Error('不支持传输符号链接或特殊文件');
    const selected = await this.transferTarget('remote', localFile, remotePath(directory), filename(path.basename(localFile)), false, options);
    if (selected.conflict) return selected;
    const { name, target } = selected;
    selected.sourceSignature = this.targetSignature(attributes);
    return this.start('upload', name, attributes.size, async transfer => {
      this.assertOpen();
      transfer.controller.signal.throwIfAborted();
      await this.staged('remote', localFile, selected, transfer, null, async temporary => {
        await this.uploadContents(sftp, localFile, temporary, transfer, attributes.size);
        await this.validateSources('local', [{ source: localFile, signature: selected.sourceSignature }], transfer);
        this.assertOpen();
        transfer.controller.signal.throwIfAborted();
        await this.publishFile('remote', temporary, selected, transfer);
      });
    });
  }

  async uploadContents(sftp, source, destination, transfer, expectedSize, created = () => {}, writeConcurrency = 8) {
    const check = () => { this.assertOpen(); transfer.controller.signal.throwIfAborted(); };
    check();
    const input = await fsp.open(source, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
    let handle;
    try {
      const attrs = await input.stat();
      if (!attrs.isFile() || attrs.size !== expectedSize) throw new Error('本机文件类型或大小发生变化，请重试');
      const existing = await this.targetAttributes('remote', destination);
      if (existing && !existing.isFile()) throw new Error('续传临时项目类型无效，请移除后重试');
      if (existing && await boundedRequest(sftp, 'realpath', destination) !== destination) throw new Error('续传临时项目类型无效，请移除后重试');
      check(); handle = await boundedRequest(sftp, 'open', destination, existing ? 'r+' : 'wx+', 0o600); created();
      let offset = existing ? await this.matchingPrefix(sftp, handle, input, Math.min(existing.size, expectedSize), transfer) : 0;
      if (existing) await boundedRequest(sftp, 'fsetstat', handle, { size: offset });
      let failure;
      const workers = Array.from({ length: writeConcurrency }, () => 0);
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
      if ((await boundedRequest(sftp, 'fstat', handle)).size !== expectedSize) throw new Error('续传源文件已变化，请重试');
    } finally {
      try { if (handle && !this.closed && this.channel === sftp) await boundedRequest(sftp, 'close', handle); }
      finally { await input.close(); }
    }
  }

  async downloadContents(sftp, source, destination, transfer, expectedSize) {
    const attrs = await request(sftp, 'lstat', source);
    if (!attrs.isFile() || attrs.size !== expectedSize) throw new Error('续传源文件已变化，请重试');
    const handle = await request(sftp, 'open', source, 'r');
    let output;
    try {
      const existing = await this.targetAttributes('local', destination);
      if (existing && (!existing.isFile() || existing.nlink !== 1)) throw new Error('续传临时项目类型无效，请移除后重试');
      output = await fsp.open(destination, (existing ? fs.constants.O_RDWR : fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_RDWR) | (fs.constants.O_NOFOLLOW || 0), 0o600);
      if ((await output.stat()).nlink !== 1) throw new Error('续传临时项目类型无效，请移除后重试');
      const offset = existing ? await this.matchingPrefix(sftp, handle, output, Math.min(existing.size, expectedSize), transfer) : 0;
      await output.truncate(offset);
      let position = offset;
      while (position < expectedSize) {
        this.assertOpen(); transfer.controller.signal.throwIfAborted();
        const chunk = Buffer.allocUnsafe(Math.min(65536, expectedSize - position));
        const received = await boundedRequest(sftp, 'read', handle, chunk, 0, chunk.length, position);
        if (!received) throw new Error('续传源文件已变化，请重试');
        let written = 0;
        while (written < received) {
          const { bytesWritten } = await output.write(chunk, written, received - written, position + written);
          if (!bytesWritten) throw new Error('续传源文件已变化，请重试');
          written += bytesWritten;
        }
        position += received; transfer.advance(received);
      }
      const after = await request(sftp, 'fstat', handle);
      if (this.targetSignature(after) !== this.targetSignature(attrs) || (await output.stat()).size !== expectedSize) throw new Error('续传源文件已变化，请重试');
      await output.sync();
    } finally {
      try { await output?.close(); } finally { if (!this.closed && this.channel === sftp) await boundedRequest(sftp, 'close', handle).catch(() => {}); }
    }
  }

  async download(remoteFile, localFile) {
    localPath(localFile);
    const sftp = await this.open();
    const attributes = await request(sftp, 'lstat', remotePath(remoteFile));
    if (!attributes.isFile()) throw new Error('不支持传输符号链接或特殊文件');
    const { size } = attributes;
    const selected = { target: localFile, signature: this.targetSignature(await this.targetAttributes('local', localFile)), sourceSignature: this.targetSignature(attributes) };
    return this.start('download', path.posix.basename(remoteFile), size, async transfer => {
      this.assertOpen();
      transfer.controller.signal.throwIfAborted();
      await this.staged('local', remoteFile, selected, transfer, null, async temporary => {
        await this.downloadContents(sftp, remoteFile, temporary, transfer, size);
        this.assertOpen();
        transfer.controller.signal.throwIfAborted();
        await this.publishFile('local', temporary, selected, transfer);
      });
    });
  }

  async uploadTree(source, directory, options = {}) {
    const sftp = await this.open();
    directory = await request(sftp, 'realpath', remotePath(directory));
    const selected = await this.transferTarget('remote', localPath(source), remotePath(directory), filename(path.basename(source)), true, options);
    if (selected.conflict) return selected;
    selected.directory = true;
    const { name, target } = selected;
    return this.start('upload', name, 0, async transfer => {
      const check = () => { this.assertOpen(); transfer.controller.signal.throwIfAborted(); this.activity(); };
      transfer.stage = 'checking'; transfer.publish();
      const entries = [];
      const walk = async (current, relative = [], depth = 0) => {
        check();
        if (depth > 64 || entries.length >= 100000) throw new Error('文件夹层级或项目数量超出限制');
        const attrs = await fsp.lstat(current);
        if (!attrs.isDirectory() && !attrs.isFile()) throw new Error('文件夹含符号链接或特殊文件，请移除后再传输');
        entries.push({ source: current, relative, directory: attrs.isDirectory(), size: attrs.isFile() ? attrs.size : 0, modified: attrs.mtimeMs, signature: this.targetSignature(attrs) });
        if (attrs.isDirectory()) for (const child of await fsp.readdir(current)) await walk(path.join(current, child), [...relative, filename(child)], depth + 1);
      };
      await walk(source);
      transfer.total = entries.reduce((sum, entry) => sum + entry.size, 0);
      transfer.files = entries.filter(entry => !entry.directory).length;
      transfer.completedFiles = 0;
      transfer.stage = 'preparing'; transfer.publish();
      await this.staged('remote', source, selected, transfer, entries, async temporary => {
        const levels = [];
        for (const entry of entries.filter(item => item.directory)) (levels[entry.relative.length] ||= []).push(entry);
        for (const level of levels) {
          await concurrent(level, 8, async entry => {
            check();
            const dest = path.posix.join(temporary, ...entry.relative);
            const attrs = await this.targetAttributes('remote', dest);
            if (attrs && !attrs.isDirectory()) throw new Error('续传临时项目类型无效，请移除后重试');
            check();
            if (!attrs) await request(sftp, 'mkdir', dest, { mode: 0o700 });
          });
        }
        check(); transfer.stage = 'transferring'; transfer.publish();
        await concurrent(entries.filter(entry => !entry.directory), 8, async entry => {
          check(); const dest = path.posix.join(temporary, ...entry.relative);
          await this.uploadContents(sftp, entry.source, dest, transfer, entry.size, undefined, 3);
          transfer.completedFiles++;
          transfer.report();
        });
        check();
        await this.validateSources('local', entries, transfer);
        transfer.stage = 'publishing'; transfer.publish();
        if (selected.merge) await this.mergeTree('remote', temporary, selected, entries, transfer);
        else await this.publishFile('remote', temporary, selected, transfer);
      });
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
    selected.directory = sourceAttributes.isDirectory();
    selected.sourceSignature = this.targetSignature(sourceAttributes);
    const { name, target: destination } = selected;
    return this.start('download', name, 0, async transfer => {
      const check = () => { this.assertOpen(); transfer.controller.signal.throwIfAborted(); this.activity(); };
      const entries = [];
      const walk = async (current, relative = [], depth = 0) => {
        check();
        if (depth > 64 || entries.length >= 100000) throw new Error('文件夹层级或项目数量超出限制');
        const attrs = await request(sftp, 'lstat', current);
        if (!attrs.isDirectory() && !attrs.isFile()) throw new Error('不支持传输符号链接或特殊文件');
        entries.push({ source: current, relative, directory: attrs.isDirectory(), size: attrs.isFile() ? attrs.size : 0, modified: attrs.mtime, signature: this.targetSignature(attrs) });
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
      await this.staged('local', source, selected, transfer, entries[0].directory ? entries : null, async temporary => {
        for (const entry of entries) {
          check();
          const dest = path.join(temporary, ...entry.relative);
          if (entry.directory) {
            const attrs = await this.targetAttributes('local', dest);
            if (attrs && !attrs.isDirectory()) throw new Error('续传临时项目类型无效，请移除后重试');
            if (!attrs) await fsp.mkdir(dest, { mode: 0o700 });
          }
          else {
            await this.downloadContents(sftp, entry.source, dest, transfer, entry.size);
            transfer.completedFiles++;
          }
        }
        check();
        await this.validateSources('remote', entries, transfer);
        transfer.stage = 'publishing'; transfer.publish();
        if (selected.merge) await this.mergeTree('local', temporary, selected, entries, transfer);
        else await this.publishFile('local', temporary, selected, transfer);
      });
    });
  }

  cancel(id) {
    const transfer = this.transfers.get(id);
    if (transfer) { transfer.discard = true; transfer.controller.abort(); transfer.publish(); }
    return { canceled: Boolean(transfer) };
  }

  pause(id) {
    const transfer = this.transfers.get(id);
    if (transfer) { transfer.paused = true; transfer.controller.abort(); }
    return { paused: Boolean(transfer) };
  }

  suspendForRecovery() {
    const candidates = [...this.transfers.values()].filter(item => !item.paused && !item.discard);
    this.close();
    return { candidates, settled: Promise.allSettled(candidates.map(item => item.done)).then(() => candidates.filter(item => item.state === 'paused' && item.resumable && item.recovery && !item.paused && !item.discard && !item.publishing && !item.recoveryRequired).map(item => item.recovery)) };
  }

  // Called only with an in-memory plan from the preceding authenticated session.
  // Never replay a command, mutation or an interrupted publish/merge transaction.
  resume(plan) {
    const { direction, side, source, selected, entries } = plan;
    const sourceSide = side === 'remote' ? 'local' : 'remote';
    return this.start(direction, plan.name, plan.total, async transfer => {
      transfer.recovery = plan;
      transfer.resumable = true;
      const check = () => { this.assertOpen(); transfer.controller.signal.throwIfAborted(); };
      const sources = entries || [{ source, signature: selected.sourceSignature }];
      transfer.files = plan.files; transfer.completedFiles = 0;
      transfer.stage = 'verifying'; transfer.publish();
      await this.validateSources(sourceSide, sources, transfer);
      if (selected.directory) {
        const current = await this.treeEntries(sourceSide, source);
        const saved = entries.map(entry => ({ relative: entry.relative, directory: entry.directory, signature: entry.signature }));
        const ordered = items => items.sort((a, b) => JSON.stringify(a.relative).localeCompare(JSON.stringify(b.relative)));
        if (JSON.stringify(ordered(current)) !== JSON.stringify(ordered(saved))) throw new Error('续传源文件已变化，请重试');
      }
      const attrs = await this.targetAttributes(side, selected.target);
      if (this.targetSignature(attrs) !== (selected.signature || null) || (selected.directory && attrs && await this.treeSignature(side, selected.target) !== selected.treeSignature)) throw new Error('目标文件已变化，请重新确认后传输');
      check();
      await this.staged(side, source, selected, transfer, entries, async temporary => {
        const sftp = await this.open();
        const files = entries || [{ source, relative: [], directory: false, size: plan.total }];
        if (selected.directory) {
          for (const entry of files.filter(item => item.directory).sort((a, b) => a.relative.length - b.relative.length)) {
            check();
            const dest = (side === 'remote' ? path.posix : path).join(temporary, ...entry.relative);
            const attrs = await this.targetAttributes(side, dest);
            if (attrs && !attrs.isDirectory()) throw new Error('续传临时项目类型无效，请移除后重试');
            if (!attrs) {
              if (side === 'remote') await request(sftp, 'mkdir', dest, { mode: 0o700 });
              else await fsp.mkdir(dest, { mode: 0o700 });
            }
          }
        }
        await concurrent(files.filter(item => !item.directory), side === 'remote' ? 8 : 1, async entry => {
          check();
          const dest = (side === 'remote' ? path.posix : path).join(temporary, ...entry.relative);
          if (side === 'remote') await this.uploadContents(sftp, entry.source, dest, transfer, entry.size, undefined, selected.directory ? 3 : 8);
          else await this.downloadContents(sftp, entry.source, dest, transfer, entry.size);
          transfer.completedFiles++; transfer.report();
        });
        await this.validateSources(sourceSide, sources, transfer);
        check();
        if (selected.merge) await this.mergeTree(side, temporary, selected, entries, transfer);
        else await this.publishFile(side, temporary, selected, transfer);
      });
    }, plan.id);
  }

  async discard(id) {
    this.assertOpen();
    const retained = this.retained.get(id);
    if (!retained) return { canceled: false };
    const { side, temporary, lock, signature, treeSignature } = retained;
    if (activeStaging.has(lock)) throw new Error('同一目标已有传输任务，请等待完成');
    activeStaging.add(lock);
    try {
      const attrs = await this.targetAttributes(side, temporary);
      if (attrs && this.targetSignature(attrs) !== signature) throw new Error('目标文件已变化，请重新确认后传输');
      if (attrs?.isDirectory() && (!treeSignature || await this.treeSignature(side, temporary) !== treeSignature)) throw new Error('目标文件已变化，请重新确认后传输');
      if (attrs) {
        if (side === 'local') await fsp.rm(temporary, { recursive: true, force: true });
        else await this.remove(temporary);
      }
      this.retained.delete(id);
      return { canceled: true };
    } finally { activeStaging.delete(lock); }
  }

  close() {
    this.closed = true;
    this.cancelOpening?.();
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
