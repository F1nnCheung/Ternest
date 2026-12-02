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

test('SFTP lists Unicode files, navigates directories, renames and removes only empty folders', { timeout: 20000 }, async context => {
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
  await assert.rejects(() => files.remove(path.posix.join('/home', '子目录')));
  await files.remove(path.posix.join('/home', '子目录', 'child.txt'));
  await files.remove(path.posix.join('/home', '子目录'));
  await files.remove(path.posix.join('/home', 'renamed.txt'));
  assert.equal((await files.list('/home')).entries.length, 0);
  assert.throws(() => filename('../escape'), /文件名/);
  await assert.rejects(() => files.mkdir('/home', '../escape'), /文件名/);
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

test('disconnect cancels transfers and SFTP permission errors are reported', { timeout: 20000 }, async context => {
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
  assert.equal((await done).state, 'canceled');
  assert.equal((await fs.readdir(local)).some(name => name.endsWith('.part')), false);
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
