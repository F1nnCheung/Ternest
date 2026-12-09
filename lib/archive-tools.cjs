const path = require('node:path');
const crypto = require('node:crypto');
const { StringDecoder } = require('node:string_decoder');
const { concurrent, filename } = require('./sftp.cjs');

const unavailable = '服务器未检测到此格式所需的压缩工具，已停止操作；不会安装任何组件';
const unsafe = '压缩包包含不安全路径、链接或特殊文件，已拒绝解压';
const limit = '压缩包或源文件超过限制：最多 100000 项、10 GB 内容';
const maxBytes = 10 * 1024 ** 3;
const quote = value => `'${String(value).replaceAll("'", "'\\''")}'`;
const environment = 'unset TAR_OPTIONS GZIP ZIPOPT UNZIP UNZIPOPT; if [ "$(uname -s)" = Darwin ]; then export LC_ALL=en_US.UTF-8; else export LC_ALL=C.UTF-8; fi; umask 077; ';
const probe = `${environment}if [ "$(uname -s)" != Linux ] && [ "$(uname -s)" != Darwin ] && [ "$(uname -s)" != FreeBSD ]; then exit 0; fi; for tool in tar gzip zip unzip ln; do if command -v "$tool" >/dev/null 2>&1; then printf '%s\\n' "$tool"; fi; done; case "$(tar --version 2>/dev/null)" in *libarchive*) printf 'tar-zip\\n';; esac`;

function capabilities(output) {
  const available = new Set(output.trim().split(/\r?\n/));
  const compress = [];
  const extract = [];
  if (available.has('ln')) {
    if (available.has('zip')) compress.push('zip');
    if (available.has('tar') && available.has('gzip')) compress.push('tar.gz');
    if (available.has('unzip') || available.has('tar-zip')) extract.push('zip');
    if (available.has('tar')) extract.push('tar');
    if (available.has('tar') && available.has('gzip')) extract.push('tar.gz', 'tgz');
  }
  return { compress, extract };
}

function formatFor(name) { return /\.tar\.gz$/i.test(name) ? 'tar.gz' : path.posix.extname(name).slice(1).toLowerCase(); }

function directoriesByDepth(directories) {
  const groups = Map.groupBy(directories, name => name.split('/').length);
  return [...groups.keys()].sort((left, right) => left - right).map(depth => groups.get(depth));
}

function validateEntries(entries) {
  const seen = new Map(); const parents = new Set(); const paths = new Set();
  let total = 0;
  for (const entry of entries) {
    const raw = entry.name;
    if (!raw || raw.startsWith('/') || /^[a-z]:/i.test(raw) || /[\\\x00-\x1f*?\[]/.test(raw)) throw new Error(unsafe);
    const parts = raw.replace(/\/$/, '').split('/');
    if (parts.includes('..')) throw new Error(unsafe);
    const safe = parts.filter(part => part !== '.' && part !== '').map(filename);
    if (safe.length > 64) throw new Error(limit);
    entry.path = safe.join('/');
    if (!entry.path) { if (!entry.directory) throw new Error(unsafe); continue; }
    if (seen.has(entry.path) || (!entry.directory && parents.has(entry.path))) throw new Error(unsafe);
    paths.add(entry.path);
    for (let index = 1; index < safe.length; index++) {
      const parent = safe.slice(0, index).join('/');
      if (seen.get(parent) === false) throw new Error(unsafe);
      parents.add(parent); paths.add(parent);
    }
    seen.set(entry.path, entry.directory);
    if (!Number.isSafeInteger(entry.size) || entry.size < 0) throw new Error(unsafe);
    total += entry.size;
    if (total > maxBytes || entries.length > 100000 || paths.size > 100000) throw new Error(limit);
  }
  return { entries: entries.filter(entry => entry.path), total };
}

function zipEntries(output) {
  const entries = [];
  const count = output.match(/^Zip file size: \d+ bytes, number of entries: (\d+)\r?$/m);
  if (!count) throw new Error('无法安全识别服务器解压工具的文件清单');
  for (const line of output.split(/\r?\n/)) {
    if (!line || /^Archive: |^Zip file size: |^\d+ files?, |^Empty zipfile\.?$/.test(line)) continue;
    const match = line.match(/^(\S+)\s+\S+\s+(\S+)\s+(\d+)\s+\S+\s+\d+\s+\S+\s+\S+\s+\S+\s+(.+)$/);
    if (!match) throw new Error(unsafe);
    const [, permissions, origin, size, name] = match;
    const unix = /^[-d?][rwxStTs-]{9}$/.test(permissions);
    const dos = /^(fat|ntf)$/.test(origin) && /^[-d][r-][w-][x-][a-][h-][s-]$/.test(permissions);
    const directory = permissions.startsWith('d');
    if ((!unix && !dos) || (!directory && name.endsWith('/'))) throw new Error(unsafe);
    entries.push({ name, directory, size: directory ? 0 : Number(size) });
  }
  if (entries.length !== Number(count[1])) throw new Error(unsafe);
  return validateEntries(entries);
}

function tarEntries(names, verbose) {
  const nameLines = names.trimEnd().split('\n');
  const rows = verbose.trimEnd().split('\n');
  if (nameLines.length !== rows.length) throw new Error(unsafe);
  if (!names && !verbose) return { entries: [], total: 0 };
  return validateEntries(rows.map((line, index) => {
    const permission = line.match(/^([d-])[rwxStTs-]{9}[+@.]?\s+(.+)$/);
    if (!permission || !line.endsWith(` ${nameLines[index]}`)) throw new Error(unsafe);
    const size = permission[2].match(/^\S+\s+(\d+)\s+\d{4}-\d{2}-\d{2}\s/) || permission[2].match(/^\d+\s+\S+\s+\S+\s+(\d+)\s+[A-Za-z]{3}\s+\d{1,2}\s/);
    if (!size) throw new Error('无法安全识别服务器解压工具的文件清单');
    return { name: nameLines[index], directory: permission[1] === 'd', size: permission[1] === 'd' ? 0 : Number(size[1]) };
  }));
}

class ArchiveTools {
  constructor(client, files) { this.client = client; this.files = files; this.channels = new Set(); this.closed = false; }

  async exec(command, input = '', timeout = 30000, signal) {
    if (this.closed) throw new Error('SSH 会话已断开');
    signal?.throwIfAborted();
    return new Promise((resolve, reject) => {
      let channel; let settled = false; let output = ''; let errorText = ''; let exitCode;
      let abortTimer;
      const decoder = new StringDecoder('utf8');
      const finish = (error, value) => {
        if (settled) return; settled = true; clearTimeout(timer);
        clearTimeout(abortTimer);
        signal?.removeEventListener('abort', onAbort);
        if (channel) { this.channels.delete(channel); channel.removeListener('close', onClose); }
        if (error) reject(error); else resolve(value);
      };
      const stop = () => { channel?.signal('TERM'); channel?.close(); };
      const onAbort = () => {
        channel?.signal('TERM');
        abortTimer = setTimeout(() => { finish(signal.reason); channel?.signal('KILL'); channel?.close(); }, 3000);
      };
      const timer = setTimeout(() => { finish(signal?.reason || new Error('服务器工具响应超时，请检查连接和目标目录')); stop(); }, timeout);
      const onClose = code => finish(signal?.reason || ((code ?? exitCode) === 0 ? null : new Error(/not found|not recognized/i.test(errorText) ? unavailable : '压缩或解压失败，请检查文件格式、目录权限及服务器空间')), output + decoder.end());
      signal?.addEventListener('abort', onAbort, { once: true });
      this.client.exec(command, (error, stream) => {
        if (settled || this.closed) { if (signal?.aborted) stream?.signal('TERM'); stream?.close(); finish(signal?.reason || new Error('SSH 会话已断开')); return; }
        if (error) { finish(signal?.reason || error); return; }
        channel = stream; this.channels.add(channel);
        channel.on('data', data => { output += decoder.write(data); if (Buffer.byteLength(output) > 16 * 1024 * 1024) { finish(new Error(limit)); stop(); } });
        channel.stderr.on('data', data => { errorText = (errorText + data.toString('utf8')).slice(-4096); });
        channel.on('error', error => finish(signal?.reason || error));
        channel.on('exit', code => { exitCode = code; });
        channel.on('close', onClose);
        if (signal?.aborted) channel.signal('TERM');
        else if (!signal || input) channel.end(input);
      });
    });
  }

  async detect() {
    try { return capabilities(await this.exec(probe)); }
    catch { return { compress: [], extract: [] }; }
  }

  async run(options, progress, signal = new AbortController().signal) {
    const detected = await this.exec(probe, '', 30000, signal);
    const tools = capabilities(detected);
    const zipWithTar = detected.split(/\r?\n/).includes('tar-zip');
    const format = options.operation === 'compress' ? options.format : formatFor(options.source);
    if (!(options.operation === 'compress' ? tools.compress : tools.extract).includes(format)) throw new Error(unavailable);
    const sftp = await this.files.open();
    const rawRequest = (method, ...args) => new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('服务器工具响应超时，请检查连接和目标目录')), 30000);
      const done = (error, value) => { clearTimeout(timer); if (error) reject(error); else resolve(value); };
      if (this.closed) { done(new Error('SSH 会话已断开')); return; }
      try { sftp[method](...args, done); } catch (error) { done(error); }
    });
    const request = (method, ...args) => { signal.throwIfAborted(); return rawRequest(method, ...args); };
    const missing = async target => {
      try { await request('lstat', target); } catch (error) { if (error.code === 2) return; throw error; }
      throw new Error('目标已存在，请使用其他名称；不会覆盖已有文件');
    };
    const directory = await request('realpath', options.directory);
    const stage = path.posix.join(directory, `.ternest-archive-${crypto.randomUUID()}`);
    const stagedFiles = []; const stagedDirs = []; const publishedFiles = []; const publishedDirs = [];
    const execute = (command, input = '') => this.exec(`${environment}cd ${quote(directory)} && ${command}`, input, 30 * 60 * 1000, signal);
    const parentUnchanged = async target => { const parent = path.posix.dirname(target); if (await request('realpath', parent) !== parent) throw new Error('源文件或目标目录已变化，请刷新后重试'); };
    const mkdir = async (target, mode, list) => { await parentUnchanged(target); await request('mkdir', target, { mode }); list.push(target); };
    let sftpHardlinks = options.operation === 'extract';
    const publish = async (source, target) => {
      await parentUnchanged(target);
      await missing(target);
      if (sftpHardlinks) {
        try {
          await request('ext_openssh_hardlink', source, target);
          publishedFiles.push(target);
          return;
        } catch (error) {
          if (error.code !== 8 && error.message !== 'Server does not support this extended request') throw error;
          sftpHardlinks = false;
        }
      }
      signal.throwIfAborted();
      await this.exec(`${environment}cd ${quote(directory)} && exec ln ${quote(source)} ${quote(target)}`);
      publishedFiles.push(target);
    };
    let cleaned = 0;
    const cleanup = async (files, dirs) => {
      const remove = method => async target => {
        await rawRequest(method, target).catch(() => {});
        if (options.operation === 'extract' && !signal.aborted) progress({ stageCompleted: ++cleaned });
      };
      await concurrent(files, 16, remove('unlink'));
      for (const group of directoriesByDepth(dirs).reverse()) await concurrent(group, 16, remove('rmdir'));
    };
    let result;
    try {
      await mkdir(stage, 0o700, stagedDirs);
      if (options.operation === 'compress') {
        const target = path.posix.join(directory, options.name);
        await missing(target);
        const entries = []; let total = 0; let skipped = 0;
        const walk = async (relative, depth = 0) => {
          if (depth > 64 || entries.length >= 100000) throw new Error(limit);
          const source = path.posix.join(directory, relative);
          await parentUnchanged(source);
          const attrs = await request('lstat', source);
          if (attrs.isSymbolicLink()) { skipped++; return; }
          if (!attrs.isFile() && !attrs.isDirectory()) throw new Error(unsafe);
          total += attrs.isFile() ? attrs.size : 0;
          if (total > maxBytes) throw new Error(limit);
          entries.push({ name: relative, directory: attrs.isDirectory() });
          progress({ stage: 'checking', files: entries.length, total, skipped });
          if (attrs.isDirectory()) for (const child of await request('readdir', source)) {
            if (child.filename !== '.' && child.filename !== '..') await walk(`${relative}/${filename(child.filename)}`, depth + 1);
          }
        };
        for (const source of options.names) await walk(filename(source));
        if (!entries.length) throw new Error('没有可压缩的普通文件或文件夹');
        const output = path.posix.join(stage, format === 'zip' ? 'output.zip' : 'output.tar.gz'); stagedFiles.push(output);
        progress({ stage: 'compressing', files: entries.length, total, skipped });
        if (format === 'zip') await execute(`zip -q -y ${quote(output)} -@`, entries.map(entry => `./${entry.name}${entry.directory ? '/' : ''}`).join('\n') + '\n');
        else await execute(`tar -czf ${quote(output)} --no-recursion --null -T -`, entries.map(entry => `./${entry.name}`).join('\0') + '\0');
        progress({ stage: 'publishing' });
        await publish(output, target);
        result = { target, skipped, files: entries.length, completedFiles: entries.length, bytes: total, total };
      } else {
        const source = path.posix.join(directory, options.source);
        const attrs = await request('lstat', source);
        if (!attrs.isFile()) throw new Error(unsafe);
        const signature = JSON.stringify([attrs.mode, attrs.size, attrs.mtime]);
        const unchanged = async () => { const current = await request('lstat', source); if (!current.isFile() || JSON.stringify([current.mode, current.size, current.mtime]) !== signature) throw new Error('源文件或目标目录已变化，请刷新后重试'); };
        const archive = quote(`./${options.source}`);
        const useUnzip = format === 'zip' && !zipWithTar;
        const listing = useUnzip ? zipEntries(await execute(`exec unzip -Z -l ${archive} </dev/null`)) : tarEntries(await execute(`exec tar -tf ${archive} </dev/null`), await execute(`exec tar -tvf ${archive} </dev/null`));
        const top = [...new Set(listing.entries.map(entry => entry.path.split('/')[0]))];
        const target = options.destination === 'folder' ? path.posix.join(directory, options.name) : directory;
        if (options.destination === 'folder') await missing(target);
        else for (const name of top) await missing(path.posix.join(target, name));
        const directories = new Set();
        for (const entry of listing.entries) {
          if (entry.directory) directories.add(entry.path);
          const parts = entry.path.split('/');
          for (let index = 1; index < parts.length; index++) directories.add(parts.slice(0, index).join('/'));
        }
        const sortedDirs = [...directories].sort((left, right) => left.split('/').length - right.split('/').length);
        for (const name of sortedDirs) await mkdir(path.posix.join(stage, name), 0o700, stagedDirs);
        let bytes = 0; let completed = 0;
        progress({ stage: 'extracting', total: listing.total, files: listing.entries.length });
        for (const entry of listing.entries) {
          if (!entry.directory) {
            await unchanged();
            const output = path.posix.join(stage, entry.path); stagedFiles.push(output);
            await parentUnchanged(output);
            await execute(`set -C; ulimit -f ${Math.max(1, Math.ceil(entry.size / 512))} && exec ${useUnzip ? `unzip -p -P '' ${archive}` : `tar -xOf ${archive} --`} ${quote(entry.name)} </dev/null > ${quote(output)}`);
            const written = await request('lstat', output);
            if (!written.isFile() || written.size !== entry.size) throw new Error('压缩包损坏、加密或格式无效');
            bytes += entry.size;
          }
          completed++; progress({ stage: 'extracting', completedFiles: completed, bytes });
        }
        await unchanged();
        const files = listing.entries.filter(entry => !entry.directory);
        const saveTotal = directories.size + files.length + Number(options.destination === 'folder');
        let saved = 0;
        const savedItem = () => progress({ stage: 'publishing', stageCompleted: ++saved });
        const saveDirectory = async destination => { await mkdir(destination, 0o755, publishedDirs); savedItem(); };
        progress({ stage: 'publishing', stageCompleted: 0, stageTotal: saveTotal });
        if (options.destination === 'folder') await saveDirectory(target);
        for (const group of directoriesByDepth(directories)) {
          await concurrent(group, 16, name => saveDirectory(path.posix.join(target, name)));
        }
        await concurrent(files, 4, async entry => {
          await publish(path.posix.join(stage, entry.path), path.posix.join(target, entry.path));
          savedItem();
        });
        signal.throwIfAborted();
        result = { target, files: listing.entries.length, completedFiles: completed, bytes, total: listing.total };
      }
    } catch (error) {
      if (options.operation === 'extract' && !signal.aborted) {
        progress({ stage: 'cleaning', stageCompleted: 0, stageTotal: publishedFiles.length + publishedDirs.length + stagedFiles.length + stagedDirs.length });
      }
      await cleanup(publishedFiles, publishedDirs);
      throw signal.reason || error;
    } finally {
      if (options.operation === 'extract' && result) {
        progress({ stage: 'cleaning', stageCompleted: 0, stageTotal: stagedFiles.length + stagedDirs.length });
      }
      await cleanup(stagedFiles, stagedDirs);
    }
    return result;
  }

  close() { this.closed = true; for (const channel of this.channels) { channel.signal('TERM'); channel.close(); } this.channels.clear(); }
}

module.exports = { ArchiveTools, probe, capabilities, formatFor, zipEntries, tarEntries, quote };
