const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { Client } = require('ssh2');
const { SftpFiles, filename } = require('../lib/sftp.cjs');
const { startSftpServer } = require('./helpers/sftp-server.cjs');

async function setup(context, options) {
  const server = await startSftpServer(options);
  const local = await fs.mkdtemp(path.join(os.tmpdir(), 'ternest-sftp-local-'));
  const client = new Client();
  const updates = [];
  await new Promise((resolve, reject) => client.on('ready', resolve).on('error', reject).connect({ host: '127.0.0.1', port: server.port, username: 'tester', password: 'sftp-test-password', hostVerifier: () => true }));
  client.setNoDelay(true);
  const files = new SftpFiles(client, update => updates.push(update));
  context.after(async () => {
    files.close(); client.destroy(); await server.close(); await fs.rm(local, { recursive: true, force: true });
  });
  const completed = async result => {
    await files.transfers.get(result.transferId).done;
    return updates.filter(update => update.transferId === result.transferId).at(-1);
  };
  return { server, local, files, client, updates, completed };
}

test('name conflicts require a bound confirmation before replacing a file', { timeout: 20000 }, async context => {
  const { server, files, local, completed, updates } = await setup(context);
  const source = path.join(local, 'report.txt');
  const target = path.join(server.home, 'report.txt');
  await fs.writeFile(source, 'new report'); await fs.writeFile(target, 'original');
  const conflict = await files.upload(source, '/home', { collision: 'ask' });
  assert.equal(conflict.conflict.canReplace, true);
  assert.equal(conflict.conflict.destination, '/home/report.txt');
  assert.equal(updates.length, 0);
  assert.equal(await fs.readFile(target, 'utf8'), 'original');
  await assert.rejects(files.upload(source, '/home', { collision: 'replace', conflictToken: 'invalid' }), /确认已失效/);
  await assert.rejects(files.upload(source, '/home', { collision: 'invalid' }), /处理方式无效/);
  const replaced = await completed(await files.upload(source, '/home', { collision: 'replace', conflictToken: conflict.conflict.token }));
  assert.equal(replaced.state, 'completed');
  assert.equal(await fs.readFile(target, 'utf8'), 'new report');
  assert.equal((await fs.readdir(server.home)).some(name => name.startsWith('.ternest-')), false);
  await assert.rejects(files.upload(source, '/home', { collision: 'replace', conflictToken: conflict.conflict.token }), /确认已失效/);
  const downloadConflict = await files.downloadTo('/home/report.txt', local, { collision: 'ask' });
  await fs.writeFile(target, 'downloaded report');
  const downloaded = await completed(await files.downloadTo('/home/report.txt', local, { collision: 'replace', conflictToken: downloadConflict.conflict.token }));
  assert.equal(downloaded.state, 'completed');
  assert.equal(await fs.readFile(source, 'utf8'), 'downloaded report');
});

test('keep both finds available names for files and directories in both directions', { timeout: 20000 }, async context => {
  const { server, files, local, completed } = await setup(context);
  await fs.writeFile(path.join(local, 'report.txt'), 'local report');
  await fs.writeFile(path.join(server.home, 'report.txt'), 'remote report');
  await fs.writeFile(path.join(server.home, 'report (2).txt'), 'existing copy');
  const uploaded = await completed(await files.upload(path.join(local, 'report.txt'), '/home', { collision: 'duplicate' }));
  assert.equal(uploaded.name, 'report (3).txt');
  assert.equal(await fs.readFile(path.join(server.home, 'report (3).txt'), 'utf8'), 'local report');
  assert.equal(await fs.readFile(path.join(server.home, 'report.txt'), 'utf8'), 'remote report');
  assert.equal((await completed(await files.downloadTo('/home/report.txt', local, { collision: 'duplicate' }))).state, 'completed');
  assert.equal(await fs.readFile(path.join(local, 'report (2).txt'), 'utf8'), 'remote report');
  await fs.mkdir(path.join(local, '资料')); await fs.mkdir(path.join(server.home, '资料'));
  await fs.writeFile(path.join(local, '资料', 'child.txt'), 'child');
  const folderConflict = await files.upload(path.join(local, '资料'), '/home', { collision: 'ask' });
  assert.equal(folderConflict.conflict.canReplace, true);
  assert.equal(folderConflict.conflict.canMerge, true);
  assert.equal((await completed(await files.upload(path.join(local, '资料'), '/home', { collision: 'duplicate' }))).state, 'completed');
  assert.equal(await fs.readFile(path.join(server.home, '资料 (2)', 'child.txt'), 'utf8'), 'child');
  assert.equal((await files.downloadTo('/home/资料 (2)', server.home, { collision: 'ask' })).conflict.canReplace, true);
  assert.equal((await completed(await files.downloadTo('/home/资料 (2)', local, { collision: 'duplicate' }))).state, 'completed');
  assert.equal(await fs.readFile(path.join(local, '资料 (2) (2)', 'child.txt'), 'utf8'), 'child');
});

test('changed destinations are re-confirmed and failed remote replacement restores the original', { timeout: 20000 }, async context => {
  const { server, files, local, completed } = await setup(context);
  const source = path.join(local, 'report.txt');
  const target = path.join(server.home, 'report.txt');
  await fs.writeFile(source, 'new report'); await fs.writeFile(target, 'original');
  const first = await files.upload(source, '/home', { collision: 'ask' });
  await fs.writeFile(target, 'external update with different size');
  const second = await files.upload(source, '/home', { collision: 'replace', conflictToken: first.conflict.token });
  assert.ok(second.conflict.token); assert.notEqual(second.conflict.token, first.conflict.token);
  assert.equal(second.conflict.changed, true);
  assert.ok(second.conflict.changes.includes('size'));
  assert.equal(files.transfers.size, 0);
  const channel = await files.open(); const originalRename = channel.rename;
  channel.rename = function(sourcePath, destination, callback) {
    if (sourcePath.includes('.ternest-upload-') && destination === '/home/report.txt') return callback(new Error('Simulated publish failure'));
    return originalRename.call(this, sourcePath, destination, callback);
  };
  context.after(() => { channel.rename = originalRename; });
  const result = await completed(await files.upload(source, '/home', { collision: 'replace', conflictToken: second.conflict.token }));
  assert.equal(result.state, 'failed');
  assert.equal(await fs.readFile(target, 'utf8'), 'external update with different size');
  assert.equal((await fs.readdir(server.home)).filter(name => name.endsWith('.part')).length, 1);
  assert.equal(result.resumable, true);
});

test('replacement downloads preserve originals on cancellation and refuse a changed destination', { timeout: 20000 }, async context => {
  const { server, files, local, completed, updates } = await setup(context, { slowReadMs: 15 });
  const target = path.join(local, 'large.bin');
  const remoteFile = path.posix.join('/home', path.basename(target));
  await fs.writeFile(path.join(server.home, 'large.bin'), Buffer.alloc(4 * 1024 * 1024, 19));
  await fs.writeFile(target, 'original');
  let confirmation = await files.downloadTo(remoteFile, local, { collision: 'ask' });
  let transfer = await files.downloadTo(remoteFile, local, { collision: 'replace', conflictToken: confirmation.conflict.token });
  let done = completed(transfer);
  while (!updates.some(update => update.transferId === transfer.transferId && update.bytes > 0)) await new Promise(resolve => setTimeout(resolve, 10));
  files.cancel(transfer.transferId);
  assert.equal((await done).state, 'canceled');
  assert.equal(await fs.readFile(target, 'utf8'), 'original');
  confirmation = await files.downloadTo(remoteFile, local, { collision: 'ask' });
  transfer = await files.downloadTo(remoteFile, local, { collision: 'replace', conflictToken: confirmation.conflict.token });
  done = completed(transfer);
  await fs.writeFile(target, 'external update');
  assert.equal((await done).state, 'failed');
  assert.equal(await fs.readFile(target, 'utf8'), 'external update');
  assert.equal((await fs.readdir(local)).filter(name => name.endsWith('.part')).length, 1);
});

test('SFTP lists Unicode files, navigates directories, renames and recursively removes folders', { timeout: 20000 }, async context => {
  const { server, files } = await setup(context);
  await fs.writeFile(path.join(server.home, '中文 & file.txt'), '测试内容');
  await files.mkdir('/home', '子目录');
  const listing = await files.list('.');
  assert.equal(listing.path, '/home');
  assert.equal(listing.parent, '/');
  assert.equal(listing.entries[0].type, 'directory');
  assert.equal(listing.entries[1].size, Buffer.byteLength('测试内容'));
  await files.rename(path.posix.join('/home', '中文 & file.txt'), 'renamed.txt');
  await fs.writeFile(path.join(server.home, '子目录', 'child.txt'), 'child');
  await fs.mkdir(path.join(server.home, '子目录', '嵌套', 'empty'), { recursive: true });
  await fs.writeFile(path.join(server.home, '子目录', '嵌套', '.hidden'), 'hidden');
  await files.remove(path.posix.join('/home', '子目录'));
  await files.remove(path.posix.join('/home', 'renamed.txt'));
  assert.equal((await files.list('/home')).entries.length, 0);
  assert.throws(() => filename('../escape'), /文件名/);
  await assert.rejects(() => files.mkdir('/home', '../escape'), /文件名/);
});

test('recursive removal unlinks symbolic links without touching their targets', { timeout: 20000, skip: process.platform === 'win32' }, async context => {
  const { server, files } = await setup(context);
  await fs.mkdir(path.join(server.home, 'outside'));
  await fs.writeFile(path.join(server.home, 'outside', 'keep.txt'), 'keep');
  await fs.mkdir(path.join(server.home, 'remove-tree'));
  await fs.symlink(path.join(server.home, 'outside'), path.join(server.home, 'remove-tree', 'external'));
  await fs.symlink(path.join(server.home, 'remove-tree'), path.join(server.home, 'remove-tree', 'cycle'));
  await fs.symlink(path.join(server.home, 'missing'), path.join(server.home, 'remove-tree', 'broken'));
  await fs.symlink(path.join(server.home, 'outside'), path.join(server.home, 'single-link'));
  await files.remove(path.posix.join('/home', 'remove-tree'));
  await files.remove(path.posix.join('/home', 'single-link'));
  assert.equal(await fs.readFile(path.join(server.home, 'outside', 'keep.txt'), 'utf8'), 'keep');
  assert.deepEqual(await fs.readdir(server.home), ['outside']);
});

test('recursive removal rejects root aliases and stops before deleting unreadable trees', { timeout: 20000 }, async context => {
  const { server, files } = await setup(context, { beforeList: remote => {
    if (remote.endsWith('/blocked')) throw Object.assign(new Error('Permission denied'), { code: 'EACCES' });
  } });
  await fs.mkdir(path.join(server.home, 'tree', 'blocked'), { recursive: true });
  await fs.writeFile(path.join(server.home, 'tree', 'keep.txt'), 'keep');
  for (const target of ['/', '//', '/home/..', '.', './', '..', '/home/.']) await assert.rejects(files.remove(target), /不能删除根目录或当前目录/);
  await assert.rejects(files.remove(path.posix.join('/home', 'tree')), error => {
    assert.match(error.message, /\/home\/tree\/blocked/);
    assert.match(error.message, /没有删除权限/);
    return true;
  });
  assert.equal(await fs.readFile(path.join(server.home, 'tree', 'keep.txt'), 'utf8'), 'keep');
  assert.equal((await fs.stat(path.join(server.home, 'tree', 'blocked'))).isDirectory(), true);
});

test('recursive removal reports partial deletion and a retry removes the remaining tree', { timeout: 20000 }, async context => {
  let denied = true;
  const { server, files } = await setup(context, { beforeRemove: remote => {
    if (denied && remote.endsWith('/a-blocked')) throw Object.assign(new Error('Permission denied'), { code: 'EACCES' });
  } });
  await fs.mkdir(path.join(server.home, 'tree'));
  await fs.writeFile(path.join(server.home, 'tree', 'a-blocked'), 'keep');
  await fs.writeFile(path.join(server.home, 'tree', 'z-removed'), 'remove');
  await assert.rejects(files.remove(path.posix.join('/home', 'tree')), error => {
    assert.match(error.message, /\/home\/tree\/a-blocked/);
    assert.match(error.message, /没有删除权限/);
    assert.match(error.message, /删除未全部完成/);
    return true;
  });
  assert.deepEqual(await fs.readdir(path.join(server.home, 'tree')), ['a-blocked']);
  denied = false;
  await files.remove(path.posix.join('/home', 'tree'));
  assert.deepEqual(await fs.readdir(server.home), []);
});

test('recursive removal reports generic server failures with an actionable path', { timeout: 20000 }, async context => {
  const { server, files } = await setup(context, { beforeRemove: () => { throw new Error('Failure'); } });
  await fs.mkdir(path.join(server.home, 'busy'));
  await assert.rejects(files.remove(path.posix.join('/home', 'busy')), error => {
    assert.match(error.message, /\/home\/busy/);
    assert.match(error.message, /服务器拒绝删除/);
    assert.doesNotMatch(error.message, /删除未全部完成/);
    return true;
  });
});

test('recursive removal preflights deep trees before deleting any content', { timeout: 20000 }, async context => {
  const { server, files } = await setup(context);
  await fs.mkdir(path.join(server.home, 'deep', ...Array(65).fill('sub')), { recursive: true });
  await fs.writeFile(path.join(server.home, 'deep', 'keep.txt'), 'keep');
  await assert.rejects(files.remove(path.posix.join('/home', 'deep')), /文件夹层级或项目数量超出限制/);
  assert.equal(await fs.readFile(path.join(server.home, 'deep', 'keep.txt'), 'utf8'), 'keep');
});

test('recursive removal stops if a parent directory becomes a symbolic link', { timeout: 20000, skip: process.platform === 'win32' }, async context => {
  let serverHome;
  const { server, files } = await setup(context, { beforeRemove: async remote => {
    if (!remote.endsWith('/z-trigger')) return;
    await fs.rename(path.join(serverHome, 'tree', 'a-child'), path.join(serverHome, 'saved'));
    await fs.symlink(path.join(serverHome, 'outside'), path.join(serverHome, 'tree', 'a-child'));
  } });
  serverHome = server.home;
  await fs.mkdir(path.join(server.home, 'tree', 'a-child'), { recursive: true });
  await fs.writeFile(path.join(server.home, 'tree', 'a-child', 'keep.txt'), 'original');
  await fs.writeFile(path.join(server.home, 'tree', 'z-trigger'), 'trigger');
  await fs.mkdir(path.join(server.home, 'outside'));
  await fs.writeFile(path.join(server.home, 'outside', 'keep.txt'), 'outside');
  await assert.rejects(files.remove(path.posix.join('/home', 'tree')), /远程文件类型或路径已变化/);
  assert.equal(await fs.readFile(path.join(server.home, 'outside', 'keep.txt'), 'utf8'), 'outside');
  assert.equal(await fs.readFile(path.join(server.home, 'saved', 'keep.txt'), 'utf8'), 'original');
});

test('background removal reports progress, permits listing and rejects duplicate jobs', { timeout: 20000 }, async context => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const { server, files, updates } = await setup(context, { beforeRemove: async remote => { if (remote.endsWith('/held.txt')) await gate; } });
  context.after(() => release());
  await fs.mkdir(path.join(server.home, 'delete-tree'));
  await fs.writeFile(path.join(server.home, 'delete-tree', 'held.txt'), 'content');
  const job = files.startRemove(['/home/delete-tree']);
  const done = files.removal.done;
  assert.equal(typeof job.jobId, 'string');
  assert.throws(() => files.startRemove(['/home/delete-tree']), /正在删除/);
  assert.ok(updates.some(update => update.operation === 'remove' && update.stage === 'checking'));
  assert.ok((await files.list('/home')).entries.some(entry => entry.name === 'delete-tree'));
  release(); await done;
  assert.equal(files.removal, null);
  const result = updates.filter(update => update.jobId === job.jobId).at(-1);
  assert.equal(result.state, 'completed');
  assert.equal(result.deleted, 2);
  assert.deepEqual(result.removedPaths, ['/home/delete-tree']);
  assert.deepEqual((await files.list('/home')).entries, []);
});

test('background removal reports partial failures and continues selected sibling targets', { timeout: 20000 }, async context => {
  const { server, files, updates } = await setup(context, { beforeRemove: remote => {
    if (remote.endsWith('/blocked.txt')) throw Object.assign(new Error('Permission denied'), { code: 'EACCES' });
  } });
  await fs.writeFile(path.join(server.home, 'blocked.txt'), 'keep');
  await fs.writeFile(path.join(server.home, 'success.txt'), 'delete');
  const job = files.startRemove([path.posix.join('/home', 'blocked.txt'), '/home/success.txt']);
  await files.removal.done;
  const result = updates.filter(update => update.jobId === job.jobId).at(-1);
  assert.equal(result.state, 'failed');
  assert.deepEqual(result.removedPaths, ['/home/success.txt']);
  assert.match(result.failures[0], /没有删除权限/);
  assert.equal(await fs.readFile(path.join(server.home, 'blocked.txt'), 'utf8'), 'keep');
});

test('directory reads time out and allow a retry without accepting the late result', async context => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  const files = new SftpFiles({}, () => {});
  let reply;
  files.channel = { realpath(_target, callback) { callback(null, '/home'); }, readdir(_target, callback) { reply = callback; } };
  const pending = files.list('/home');
  const rejected = assert.rejects(pending, /响应超时/);
  while (!reply) await Promise.resolve();
  context.mock.timers.tick(30001);
  await rejected;
  reply(null, []);
  files.channel.readdir = (_target, callback) => callback(null, []);
  assert.deepEqual((await files.list('/home')).entries, []);
});

test('SFTP channel opening times out and closes a channel received after timeout', async context => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  let reply;
  const files = new SftpFiles({ sftp(callback) { reply = callback; } }, () => {});
  const pending = assert.rejects(files.open(), /响应超时/);
  context.mock.timers.tick(30001);
  await pending;
  let closed = false;
  reply(null, { end() { closed = true; } });
  assert.equal(closed, true);
  assert.equal(files.channel, null);
  assert.equal(files.opening, null);
});

test('SFTP streams binary uploads and downloads without changing existing targets', { timeout: 30000 }, async context => {
  const { server, files, local, completed } = await setup(context);
  const bytes = crypto.randomBytes(256 * 1024 + 97);
  const upload = path.join(local, 'binary.bin');
  await fs.writeFile(upload, bytes);
  const uploaded = await completed(await files.upload(upload, '/home'));
  assert.equal(uploaded.state, 'completed');
  assert.equal(uploaded.bytes, bytes.length);
  assert.deepEqual(await fs.readFile(path.join(server.home, 'binary.bin')), bytes);
  await assert.rejects(() => files.upload(upload, '/home'), /同名/);
  await fs.writeFile(path.join(server.home, 'existing.bin'), 'keep');
  await assert.rejects(() => files.rename(path.posix.join('/home', 'binary.bin'), 'existing.bin'), /同名/);
  assert.equal(await fs.readFile(path.join(server.home, 'existing.bin'), 'utf8'), 'keep');
  const destination = path.join(local, 'download.bin');
  await fs.writeFile(destination, 'old destination');
  const downloaded = await completed(await files.download(path.posix.join('/home', 'binary.bin'), destination));
  assert.equal(downloaded.state, 'completed');
  assert.deepEqual(await fs.readFile(destination), bytes);
  assert.equal((await fs.readdir(server.home)).some(name => name.endsWith('.part')), false);
  assert.equal((await fs.readdir(local)).some(name => name.endsWith('.part')), false);
  await fs.writeFile(path.join(server.home, 'empty'), '');
  assert.equal((await completed(await files.download(path.posix.join('/home', 'empty'), path.join(local, 'empty')))).state, 'completed');
});

test('canceled downloads preserve destinations and remove local partial files', { timeout: 20000 }, async context => {
  const { server, files, local, updates, completed } = await setup(context, { slowReadMs: 15 });
  await fs.writeFile(path.join(server.home, 'large.bin'), Buffer.alloc(4 * 1024 * 1024, 7));
  const destination = path.join(local, 'keep.bin');
  await fs.writeFile(destination, 'keep existing destination');
  const transfer = await files.download(path.posix.join('/home', 'large.bin'), destination);
  const done = completed(transfer);
  while (!updates.some(update => update.transferId === transfer.transferId && update.bytes > 0)) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(files.cancel(transfer.transferId).canceled, true);
  assert.equal((await done).state, 'canceled');
  assert.equal(await fs.readFile(destination, 'utf8'), 'keep existing destination');
  assert.equal((await fs.readdir(local)).some(name => name.endsWith('.part')), false);
});

test('disconnect retains transfer progress and SFTP permission errors are reported', { timeout: 20000 }, async context => {
  const { server, files, client, local, updates, completed } = await setup(context, { slowReadMs: 15 });
  await fs.writeFile(path.join(server.home, 'forbidden.txt'), 'restricted');
  const denied = await completed(await files.download(path.posix.join('/home', 'forbidden.txt'), path.join(local, 'denied.txt')));
  assert.equal(denied.state, 'failed');
  assert.match(denied.error, /Permission denied/);
  await assert.rejects(() => fs.access(path.join(local, 'denied.txt')));
  await fs.writeFile(path.join(server.home, 'large.bin'), Buffer.alloc(2 * 1024 * 1024));
  const transfer = await files.download(path.posix.join('/home', 'large.bin'), path.join(local, 'partial'));
  const done = completed(transfer);
  while (!updates.some(update => update.transferId === transfer.transferId && update.bytes > 0)) await new Promise(resolve => setTimeout(resolve, 10));
  files.close();
  client.destroy();
  assert.equal((await done).state, 'paused');
  assert.equal((await fs.readdir(local)).some(name => name.endsWith('.part')), true);
  await assert.rejects(() => files.list('/home'), /断开/);
});

test('canceling upload removes its remote partial file and never publishes a partial target', { timeout: 20000 }, async context => {
  const { server, files, local, updates, completed } = await setup(context);
  const source = path.join(local, 'cancel-upload.bin');
  await fs.writeFile(source, Buffer.alloc(8 * 1024 * 1024, 9));
  const transfer = await files.upload(source, '/home');
  const done = completed(transfer);
  while (!updates.some(update => update.transferId === transfer.transferId && update.bytes > 0)) await new Promise(resolve => setTimeout(resolve, 1));
  files.cancel(transfer.transferId);
  assert.equal((await done).state, 'canceled');
  await assert.rejects(() => fs.access(path.join(server.home, 'cancel-upload.bin')));
  assert.equal((await fs.readdir(server.home)).some(name => name.endsWith('.part')), false);
});

test('recursive transfers preserve nested Unicode trees and empty directories, reject collisions and links', { timeout: 30000 }, async context => {
  const { server, local, files, completed } = await setup(context);
  const source = path.join(local, '资料');
  await fs.mkdir(path.join(source, '嵌套', 'empty'), { recursive: true });
  const bytes = crypto.randomBytes(73123);
  await fs.writeFile(path.join(source, '嵌套', '内容.bin'), bytes);
  await fs.writeFile(path.join(source, 'zero'), '');
  const uploaded = await completed(await files.upload(source, '/home'));
  assert.equal(uploaded.state, 'completed', uploaded.error);
  assert.equal(uploaded.files, 2);
  assert.equal(uploaded.completedFiles, 2);
  assert.equal(uploaded.bytes, bytes.length);
  assert.deepEqual(await fs.readFile(path.join(server.home, '资料', '嵌套', '内容.bin')), bytes);
  await assert.rejects(() => files.upload(source, '/home'), /同名/);
  const destination = path.join(local, 'downloads');
  await fs.mkdir(destination);
  const downloaded = await completed(await files.downloadTo('/home/资料', destination));
  assert.equal(downloaded.state, 'completed', downloaded.error);
  assert.deepEqual(await fs.readFile(path.join(destination, '资料', '嵌套', '内容.bin')), bytes);
  assert.equal((await fs.stat(path.join(destination, '资料', '嵌套', 'empty'))).isDirectory(), true);
  await assert.rejects(() => files.downloadTo('/home/资料', destination), /同名/);
  assert.equal((await completed(await files.downloadTo('/home/资料/zero', destination))).state, 'completed');
  if (process.platform !== 'win32') {
    await fs.symlink(source, path.join(local, 'local-link'));
    await assert.rejects(() => files.upload(path.join(local, 'local-link'), '/home'), /链接/);
    await fs.symlink('/etc/passwd', path.join(server.home, '资料', 'link'));
    const denied = await completed(await files.downloadTo('/home/资料', path.join(source, '嵌套', 'empty')));
    assert.equal(denied.state, 'failed');
  }
});

test('recursive cancellation and failures remove staging trees and preserve existing files', { timeout: 30000 }, async context => {
  const { server, local, files, updates, completed } = await setup(context, { slowReadMs: 15 });
  await fs.mkdir(path.join(server.home, 'tree'));
  await fs.writeFile(path.join(server.home, 'tree', 'large.bin'), Buffer.alloc(4 * 1024 * 1024, 17));
  const transfer = await files.downloadTo('/home/tree', local);
  const done = completed(transfer);
  while (!updates.some(update => update.transferId === transfer.transferId && update.bytes > 0)) await new Promise(resolve => setTimeout(resolve, 10));
  files.cancel(transfer.transferId);
  assert.equal((await done).state, 'canceled');
  assert.deepEqual(await fs.readdir(local), []);
  await fs.mkdir(path.join(server.home, 'blocked'));
  await fs.writeFile(path.join(server.home, 'blocked', 'forbidden.txt'), 'no access');
  const denied = await completed(await files.downloadTo('/home/blocked', local));
  assert.equal(denied.state, 'failed');
  assert.deepEqual(await fs.readdir(local), []);
  const source = path.join(local, 'upload-tree');
  await fs.mkdir(source);
  await fs.writeFile(path.join(source, 'large.bin'), Buffer.alloc(8 * 1024 * 1024));
  const upload = await files.upload(source, '/home');
  const uploadDone = completed(upload);
  while (!updates.some(update => update.transferId === upload.transferId && update.bytes > 0)) await new Promise(resolve => setTimeout(resolve, 1));
  files.cancel(upload.transferId);
  assert.equal((await uploadDone).state, 'canceled');
  assert.equal((await fs.readdir(server.home)).some(name => name.endsWith('.part') || name === 'upload-tree'), false);
});

test('download filenames reject traversal, Windows device names and unportable separators', () => {
  const { portableFilename } = require('../lib/sftp.cjs');
  for (const name of ['../outside', 'a\\b', 'NUL.txt', 'CON', 'file.', 'bad:name', '..']) assert.throws(() => portableFilename(name));
  assert.equal(portableFilename('中文.txt'), '中文.txt');
});

test('uploads pipeline bounded write requests and preserve content under out-of-order acknowledgements', { timeout: 20000 }, async context => {
  let active = 0; let peak = 0; let writes = 0;
  const { server, local, files, completed } = await setup(context, { beforeWrite: async () => {
    active++; writes++; peak = Math.max(peak, active);
    await new Promise(resolve => setTimeout(resolve, writes % 2 ? 16 : 4)); active--;
  } });
  const source = path.join(local, 'pipelined.bin'); const bytes = crypto.randomBytes(2 * 1024 * 1024 + 17);
  await fs.writeFile(source, bytes);
  const uploaded = await completed(await files.upload(source, '/home'));
  assert.equal(uploaded.state, 'completed', uploaded.error);
  assert.equal(uploaded.bytes, bytes.length);
  assert.ok(peak > 1 && peak <= 8, `write concurrency: ${peak}`);
  assert.deepEqual(await fs.readFile(path.join(server.home, 'pipelined.bin')), bytes);
});

test('folder upload transfers multiple files concurrently with bounded request and file counts', { timeout: 20000 }, async context => {
  let active = 0; let peak = 0;
  const { server, local, files, completed } = await setup(context, { beforeWrite: async () => {
    active++; peak = Math.max(peak, active); await new Promise(resolve => setTimeout(resolve, 15)); active--;
  } });
  const source = path.join(local, 'small-files'); await fs.mkdir(source);
  for (let index = 0; index < 12; index++) await fs.writeFile(path.join(source, `${index}.txt`), `contents-${index}`);
  const uploaded = await completed(await files.upload(source, '/home'));
  assert.equal(uploaded.state, 'completed', uploaded.error); assert.equal(uploaded.completedFiles, 12);
  assert.ok(peak > 3 && peak <= 8, `file concurrency: ${peak}`);
  for (let index = 0; index < 12; index++) assert.equal(await fs.readFile(path.join(server.home, 'small-files', `${index}.txt`), 'utf8'), `contents-${index}`);
});

test('parallel upload errors drain pending writes and retain resumable temporary files', { timeout: 20000 }, async context => {
  let writes = 0; let active = 0;
  const { server, local, files, completed } = await setup(context, { beforeWrite: async () => {
    const sequence = ++writes; active++;
    try { await new Promise(resolve => setTimeout(resolve, 10)); if (sequence === 3) throw Object.assign(new Error('Permission denied'), { code: 'EACCES' }); }
    finally { active--; }
  } });
  const source = path.join(local, 'failed.bin'); await fs.writeFile(source, Buffer.alloc(1024 * 1024));
  const result = await completed(await files.upload(source, '/home'));
  assert.equal(result.state, 'failed'); assert.equal(active, 0);
  assert.equal((await fs.readdir(server.home)).filter(name => name.endsWith('.part')).length, 1);
  assert.equal(result.resumable, true);
});

test('folder removal uses directory entry metadata and bounded parallel deletion with request latency', { timeout: 20000 }, async context => {
  let active = 0; let peak = 0; let stats = 0;
  const { server, files } = await setup(context, { beforeRequest: async event => {
    if (event === 'LSTAT') stats++;
    if (event !== 'REMOVE') return;
    active++; peak = Math.max(peak, active); await new Promise(resolve => setTimeout(resolve, 15)); active--;
  } });
  await fs.mkdir(path.join(server.home, 'many'));
  for (let index = 0; index < 32; index++) await fs.writeFile(path.join(server.home, 'many', `${index}.txt`), 'test');
  await files.remove('/home/many');
  assert.ok(peak > 1 && peak <= 8, `delete concurrency: ${peak}`);
  assert.equal(stats, 35);
  await assert.rejects(fs.access(path.join(server.home, 'many')));
});

test('sibling upload directories and removal subtrees share bounded parallel batches', { timeout: 20000 }, async context => {
  let activeCreates = 0; let peakCreates = 0; let activeRemovals = 0; let peakRemovals = 0;
  const { server, local, files, completed } = await setup(context, { beforeRequest: async event => {
    if (event === 'MKDIR') { activeCreates++; peakCreates = Math.max(peakCreates, activeCreates); }
    else if (event === 'RMDIR') { activeRemovals++; peakRemovals = Math.max(peakRemovals, activeRemovals); }
    else return;
    await new Promise(resolve => setTimeout(resolve, 15));
    if (event === 'MKDIR') activeCreates--; else activeRemovals--;
  } });
  const source = path.join(local, 'siblings'); await fs.mkdir(source);
  for (let index = 0; index < 16; index++) {
    const child = path.join(source, `${index}`); await fs.mkdir(child);
    await fs.writeFile(path.join(child, 'item'), `contents-${index}`);
  }
  const result = await completed(await files.upload(source, '/home'));
  assert.equal(result.state, 'completed', result.error);
  assert.ok(peakCreates > 3 && peakCreates <= 8, `mkdir concurrency: ${peakCreates}`);
  for (let index = 0; index < 16; index++) assert.equal(await fs.readFile(path.join(server.home, 'siblings', `${index}`, 'item'), 'utf8'), `contents-${index}`);
  await files.remove('/home/siblings');
  assert.ok(peakRemovals > 1 && peakRemovals <= 8, `rmdir concurrency: ${peakRemovals}`);
  assert.deepEqual(await fs.readdir(server.home), []);
});

test('canceling folder preparation reports immediately and drains directory requests before cleanup', { timeout: 20000 }, async context => {
  let release; const gate = new Promise(resolve => { release = resolve; });
  let entered; const waiting = new Promise(resolve => { entered = resolve; });
  let opened = 0;
  const { server, local, files, completed, updates } = await setup(context, { beforeRequest: async (event, args) => {
    if (event === 'OPEN') opened++;
    if (event === 'MKDIR' && args[0].endsWith('/child')) { entered(); await gate; }
  } });
  context.after(() => release());
  const source = path.join(local, 'cancel-preparation');
  await fs.mkdir(path.join(source, 'child'), { recursive: true });
  await fs.writeFile(path.join(source, 'child', 'keep'), 'source stays intact');
  const transfer = await files.upload(source, '/home'); const done = completed(transfer);
  await waiting;
  assert.equal(files.cancel(transfer.transferId).canceled, true);
  assert.equal(updates.filter(item => item.transferId === transfer.transferId).at(-1).cancelRequested, true);
  release(); const result = await done;
  assert.equal(result.state, 'canceled', result.error); assert.equal(opened, 0);
  assert.deepEqual(await fs.readdir(server.home), []);
  assert.equal(await fs.readFile(path.join(source, 'child', 'keep'), 'utf8'), 'source stays intact');
});

test('canceling a folder upload shows cleanup progress while preserving the existing target', { timeout: 20000 }, async context => {
  let releaseWrite; const writes = new Promise(resolve => { releaseWrite = resolve; });
  let firstWrite; const writing = new Promise(resolve => { firstWrite = resolve; });
  let releaseRemove; const removals = new Promise(resolve => { releaseRemove = resolve; });
  let firstRemove; const cleaning = new Promise(resolve => { firstRemove = resolve; });
  const { server, local, files, updates, completed } = await setup(context, {
    beforeWrite: async () => { firstWrite(); await writes; },
    beforeRemove: async remote => { if (remote.includes('.ternest-upload-')) { firstRemove(); await removals; } }
  });
  context.after(() => { releaseWrite(); releaseRemove(); });
  const source = path.join(local, 'cancel-transfer'); await fs.mkdir(source);
  for (let index = 0; index < 12; index++) await fs.writeFile(path.join(source, `${index}.txt`), `payload-${index}`);
  await fs.mkdir(path.join(server.home, 'cancel-transfer'));
  await fs.writeFile(path.join(server.home, 'cancel-transfer', 'original'), 'keep original');
  const confirmation = await files.upload(source, '/home', { collision: 'ask' });
  const transfer = await files.upload(source, '/home', { collision: 'replace', conflictToken: confirmation.conflict.token });
  const done = completed(transfer); await writing;
  files.cancel(transfer.transferId);
  assert.equal(updates.filter(item => item.transferId === transfer.transferId).at(-1).cancelRequested, true);
  releaseWrite(); await cleaning;
  const update = updates.filter(item => item.transferId === transfer.transferId).at(-1);
  assert.equal(update.stage, 'cleaning'); assert.equal(update.state, 'running');
  assert.ok((await files.list('/home')).entries.some(item => item.name === 'cancel-transfer'));
  releaseRemove(); const result = await done;
  assert.equal(result.state, 'canceled', result.error); assert.equal(result.resumable, false);
  assert.deepEqual(await fs.readdir(server.home), ['cancel-transfer']);
  assert.equal(await fs.readFile(path.join(server.home, 'cancel-transfer', 'original'), 'utf8'), 'keep original');
});
