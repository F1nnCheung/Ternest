const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { execFileSync } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const { Client } = require('ssh2');
const { RemoteArchives, archiveOptions } = require('../lib/remote-archives.cjs');
const { capabilities, probe, zipEntries, tarEntries, quote } = require('../lib/archive-tools.cjs');
const { startSftpServer } = require('./helpers/sftp-server.cjs');

test('archive parameters reject shell and path traversal without constructing commands from names', () => {
  const value = { operation: 'compress', directory: '/home/test', names: ["quote' $(touch nope); 中文"], format: 'zip', name: 'safe.zip' };
  assert.deepEqual(archiveOptions(value).names, value.names);
  for (const change of [{ directory: '../outside' }, { names: ['../outside'] }, { name: '/tmp/out.zip' }, { format: 'rar' }, { name: 'bad.tar' }, { names: [] }]) assert.throws(() => archiveOptions({ ...value, ...change }));
  assert.throws(() => archiveOptions({ operation: 'extract', directory: '/home', source: 'file.rar', destination: 'current' }));
  assert.throws(() => archiveOptions({ operation: 'extract', directory: '/home', source: 'file.zip', destination: 'folder', name: '..' }));
});

test('tool capability detection is read-only and maps formats independently', () => {
  assert.deepEqual(capabilities(''), { compress: [], extract: [] });
  assert.deepEqual(capabilities('ln\nunzip\n'), { compress: [], extract: ['zip'] });
  assert.deepEqual(capabilities('ln\ntar\n'), { compress: [], extract: ['tar'] });
  assert.deepEqual(capabilities('ln\ntar\ntar-zip\n'), { compress: [], extract: ['zip', 'tar'] });
  assert.deepEqual(capabilities('ln\ntar\ngzip\nzip\n'), { compress: ['zip', 'tar.gz'], extract: ['tar', 'tar.gz', 'tgz'] });
  assert.doesNotMatch(probe, /python|install|apt|yum|curl|wget|sudo|mkdir/);
});

test('native archive list parsing refuses links, traversal and ambiguous listings', () => {
  assert.throws(() => zipEntries('Zip file size: 10 bytes, number of entries: 1\nlrwxrwxrwx  3.0 unx 4 bx 4 stor 80-Jan-01 00:00 link\n1 file, 4 bytes\n'), /不安全/);
  assert.throws(() => tarEntries('../outside\n', '-rw-r--r-- root/root 4 2026-01-01 00:00 ../outside\n'), /不安全/);
  assert.throws(() => tarEntries('link\n', 'hrw-r--r-- root/root 4 2026-01-01 00:00 link\n'), /不安全/);
  assert.throws(() => tarEntries('file\n', 'unsupported listing\n'), /不安全/);
});

test('ZIP listings accept Windows DOS attributes without relaxing path and link checks', () => {
  const listing = (directory = 'dist/', file = 'dist/app.js') => `Zip file size: 210 bytes, number of entries: 2\ndrwx---     2.0 fat        0 b-        0 stor 80-Jan-01 00:00 ${directory}\n-rw-a--     2.0 fat        4 b-        4 stor 80-Jan-01 00:00 ${file}\n2 files, 4 bytes uncompressed, 4 bytes compressed: 0.0%\n`;
  const parsed = zipEntries(listing());
  assert.deepEqual(parsed.entries.map(({ path, directory, size }) => ({ path, directory, size })), [{ path: 'dist', directory: true, size: 0 }, { path: 'dist/app.js', directory: false, size: 4 }]);
  assert.equal(parsed.total, 4);
  assert.deepEqual(zipEntries(listing().replaceAll(' fat ', ' ntf ')), parsed);
  for (const file of ['../outside', '/absolute', 'C:/outside', 'dist/link/', 'dist/../../outside']) assert.throws(() => zipEntries(listing('dist/', file)), /不安全/);
  assert.throws(() => zipEntries(listing().replace('-rw-a--', 'lrwxrwxrwx')), /不安全/);
  assert.throws(() => zipEntries(listing().replaceAll(' fat ', ' unx ')), /不安全/);
  assert.throws(() => zipEntries(listing().replace('entries: 2', 'entries: 3')), /不安全/);
});

async function setup(context, tools) {
  let execPath;
  if (tools) {
    execPath = await fs.mkdtemp(path.join(os.tmpdir(), 'ternest-test-tools-'));
    for (const tool of tools) await fs.symlink(execFileSync('which', [tool], { encoding: 'utf8' }).trim(), path.join(execPath, tool));
  }
  const server = await startSftpServer({ execCommands: true, execPath });
  const client = new Client();
  await new Promise((resolve, reject) => client.on('ready', resolve).on('error', reject).connect({ host: '127.0.0.1', port: server.port, username: 'tester', password: 'sftp-test-password', hostVerifier: () => true }));
  client.setNoDelay(true);
  let complete;
  const updates = [];
  const archives = new RemoteArchives(client, update => { updates.push(update); if (update.state !== 'running') complete(update); });
  context.after(async () => { archives.close(); client.destroy(); await server.close(); if (execPath) await fs.rm(execPath, { recursive: true, force: true }); });
  const run = options => new Promise(resolve => { complete = resolve; archives.start({ directory: server.home, ...options }); });
  return { server, run, updates, archives, execPath };
}

test('canceling extraction terminates the running tool, cleans its staging directory and allows a retry', { skip: process.platform === 'win32', timeout: 15000 }, async context => {
  const { server, run, updates, archives, execPath } = await setup(context, ['uname', 'unzip', 'ln']);
  const wrapper = path.join(execPath, 'unzip');
  const realUnzip = await fs.readlink(wrapper);
  await fs.unlink(wrapper);
  await fs.writeFile(wrapper, `#!/bin/sh\nif [ "$1" = -p ]; then printf '%s' "$$" > extracting.pid; exec /bin/sleep 30; fi\nexec ${quote(realUnzip)} "$@"\n`, { mode: 0o700 });
  await fs.writeFile(path.join(server.home, 'input.txt'), 'archive contents');
  execFileSync('zip', ['-q', 'input.zip', 'input.txt'], { cwd: server.home });
  const options = { operation: 'extract', source: 'input.zip', destination: 'folder', name: 'out' };
  const pending = run(options);
  let pid;
  for (let attempt = 0; !pid && attempt < 150; attempt++) {
    pid = Number(await fs.readFile(path.join(server.home, 'extracting.pid'), 'utf8').catch(() => ''));
    if (!pid) await delay(20);
  }
  assert.ok(pid, 'the remote tool started extracting');
  const jobId = updates.at(-1).jobId;
  assert.deepEqual(archives.cancel('stale-job-id'), { canceled: false });
  assert.deepEqual(archives.cancel(jobId), { canceled: true });
  assert.equal(updates.at(-1).stage, 'canceling');
  assert.equal((await pending).state, 'canceled');
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
  assert.deepEqual((await fs.readdir(server.home)).sort(), ['extracting.pid', 'input.txt', 'input.zip']);

  await fs.unlink(wrapper);
  await fs.symlink(realUnzip, wrapper);
  const result = await run(options);
  assert.equal(result.state, 'completed', result.error);
  assert.equal(await fs.readFile(path.join(server.home, 'out', 'input.txt'), 'utf8'), 'archive contents');
});

for (const format of ['zip', 'tar.gz']) test(`real SSH ${format} round trip preserves Unicode and hidden files without following links`, { skip: process.platform === 'win32', timeout: 30000 }, async context => {
  const { server, run, updates, archives } = await setup(context, ['uname', 'tar', 'gzip', 'zip', 'unzip', 'ln']);
  assert.deepEqual((await archives.detect()).compress, ['zip', 'tar.gz']);
  const source = "资料 ' $(touch INJECTED);";
  await fs.mkdir(path.join(server.home, source, 'empty'), { recursive: true });
  await fs.writeFile(path.join(server.home, source, '.hidden'), 'hidden');
  await fs.writeFile(path.join(server.home, source, '内容.txt'), 'Unicode archive');
  await fs.mkdir(path.join(server.home, 'outside'));
  await fs.writeFile(path.join(server.home, 'outside', 'keep'), 'outside');
  await fs.symlink(path.join(server.home, 'outside'), path.join(server.home, source, 'link'));
  const name = `output.${format}`;
  const packed = await run({ operation: 'compress', names: [source], format, name });
  assert.equal(packed.state, 'completed', packed.error);
  assert.equal(packed.skipped, 1);
  assert.ok(updates.some(update => update.stage === 'compressing'));
  const unpacked = await run({ operation: 'extract', source: name, destination: 'folder', name: 'unpacked' });
  assert.equal(unpacked.state, 'completed', unpacked.error);
  assert.equal(await fs.readFile(path.join(server.home, 'unpacked', source, '.hidden'), 'utf8'), 'hidden');
  assert.equal(await fs.readFile(path.join(server.home, 'unpacked', source, '内容.txt'), 'utf8'), 'Unicode archive');
  assert.equal((await fs.stat(path.join(server.home, 'unpacked', source, 'empty'))).isDirectory(), true);
  await assert.rejects(fs.lstat(path.join(server.home, 'unpacked', source, 'link')));
  await assert.rejects(fs.access(path.join(server.home, 'INJECTED')));
  assert.equal((await run({ operation: 'compress', names: [source], format, name })).state, 'failed');
  assert.match((await run({ operation: 'extract', source: name, destination: 'current' })).error, /目标已存在/);
  assert.equal(await fs.readFile(path.join(server.home, source, '.hidden'), 'utf8'), 'hidden');
  assert.equal((await fs.readdir(server.home)).some(value => value.startsWith('.ternest-archive-')), false);
});

test('real SSH without archive tools hides all formats and refuses tasks without writing files', { skip: process.platform === 'win32', timeout: 30000 }, async context => {
  const { server, archives, run } = await setup(context, ['uname']);
  assert.deepEqual(await archives.detect(), { compress: [], extract: [] });
  const before = await fs.readdir(server.home);
  const result = await run({ operation: 'extract', source: 'absent.zip', destination: 'folder', name: 'out' });
  assert.equal(result.state, 'failed');
  assert.match(result.error, /未检测到.*不会安装/);
  assert.deepEqual(await fs.readdir(server.home), before);
});

test('real SSH with unzip only supports ZIP extraction without Python or compression tools', { skip: process.platform === 'win32', timeout: 30000 }, async context => {
  const { server, archives, run } = await setup(context, ['uname', 'unzip', 'ln']);
  assert.deepEqual(await archives.detect(), { compress: [], extract: ['zip'] });
  await fs.writeFile(path.join(server.home, 'input.txt'), 'existing tools only');
  execFileSync('zip', ['-q', 'input.zip', 'input.txt'], { cwd: server.home });
  const result = await run({ operation: 'extract', source: 'input.zip', destination: 'folder', name: 'out' });
  assert.equal(result.state, 'completed', result.error);
  assert.equal(await fs.readFile(path.join(server.home, 'out', 'input.txt'), 'utf8'), 'existing tools only');
  assert.equal((await run({ operation: 'compress', names: ['input.txt'], format: 'zip', name: 'disabled.zip' })).state, 'failed');
  assert.equal((await fs.readdir(server.home)).some(value => value.startsWith('.ternest-archive-')), false);
});

test('real SSH unzip extracts a Windows-created ZIP using only existing tools', { skip: process.platform === 'win32', timeout: 30000 }, async context => {
  const { server, run } = await setup(context, ['uname', 'unzip', 'ln']);
  execFileSync('python3', ['-c', `import zipfile
with zipfile.ZipFile('windows.zip', 'w') as archive:
 for name, data, attrs in [('dist/', b'', 0x10), ('dist/app.js', b'test', 0x20), ('dist/.hidden', b'hidden', 0x22)]:
  entry = zipfile.ZipInfo(name); entry.create_system = 0; entry.external_attr = attrs
  archive.writestr(entry, data)
`], { cwd: server.home });
  const result = await run({ operation: 'extract', source: 'windows.zip', destination: 'folder', name: 'out' });
  assert.equal(result.state, 'completed', result.error);
  assert.equal(await fs.readFile(path.join(server.home, 'out', 'dist', 'app.js'), 'utf8'), 'test');
  assert.equal(await fs.readFile(path.join(server.home, 'out', 'dist', '.hidden'), 'utf8'), 'hidden');
  assert.equal((await fs.readdir(server.home)).some(value => value.startsWith('.ternest-archive-')), false);
});

test('real SSH extraction rejects traversal, links, special entries and corrupt archives without publishing', { skip: process.platform === 'win32', timeout: 30000 }, async context => {
  const { server, run } = await setup(context);
  const fixture = `import zipfile,tarfile,io,os
with zipfile.ZipFile('traversal.zip','w') as archive:
 archive.writestr('safe.txt','safe')
 archive.writestr('../outside.txt','unsafe')
with zipfile.ZipFile('link.zip','w') as archive:
 entry=zipfile.ZipInfo('link');entry.external_attr=0o120777<<16;archive.writestr(entry,'/tmp')
with tarfile.open('hardlink.tar','w') as archive:
 entry=tarfile.TarInfo('link');entry.type=tarfile.LNKTYPE;entry.linkname='/tmp';archive.addfile(entry)
with tarfile.open('special.tar','w') as archive:
 entry=tarfile.TarInfo('pipe');entry.type=tarfile.FIFOTYPE;archive.addfile(entry)
with tarfile.open('absolute.tar','w') as archive:
 entry=tarfile.TarInfo('/outside');entry.size=1;archive.addfile(entry,io.BytesIO(b'x'))
with tarfile.open('symlink.tar','w') as archive:
 entry=tarfile.TarInfo('link');entry.type=tarfile.SYMTYPE;entry.linkname='../../outside';archive.addfile(entry)
with open('oversized.tar','wb') as output:
 entry=tarfile.TarInfo('huge');entry.size=11*1024**3;output.write(entry.tobuf());output.write(b'\\0'*1024)
with zipfile.ZipFile('duplicate.zip','w') as archive:
 archive.writestr('same','first');archive.writestr('same','second')
with zipfile.ZipFile('valid.zip','w') as archive:
 archive.writestr('fresh/hidden/.file','contents')
with tarfile.open('plain.tar','w') as archive:
 entry=tarfile.TarInfo('plain.txt');entry.size=4;archive.addfile(entry,io.BytesIO(b'plain'[:4]))
with tarfile.open('valid.tgz','w:gz') as archive:
 entry=tarfile.TarInfo('tgz.txt');entry.size=3;archive.addfile(entry,io.BytesIO(b'tgz'))
open('corrupt.zip','wb').write(b'broken')
`;
  execFileSync('python3', ['-c', fixture], { cwd: server.home, stdio: 'pipe' });
  for (const source of ['traversal.zip', 'link.zip', 'hardlink.tar', 'special.tar', 'absolute.tar', 'symlink.tar', 'oversized.tar', 'duplicate.zip', 'corrupt.zip']) {
    const result = await run({ operation: 'extract', source, destination: 'folder', name: 'rejected' });
    assert.equal(result.state, 'failed', source);
    await assert.rejects(fs.access(path.join(server.home, 'rejected')));
    assert.equal((await fs.readdir(server.home)).some(value => value.startsWith('.ternest-archive-')), false);
  }
  await assert.rejects(fs.access(path.join(server.root, 'outside.txt')));
  const valid = await run({ operation: 'extract', source: 'valid.zip', destination: 'current' });
  assert.equal(valid.state, 'completed', valid.error);
  assert.equal(await fs.readFile(path.join(server.home, 'fresh', 'hidden', '.file'), 'utf8'), 'contents');
  for (const source of ['plain.tar', 'valid.tgz']) {
    const result = await run({ operation: 'extract', source, destination: 'current' });
    assert.equal(result.state, 'completed', result.error);
  }
  assert.equal(await fs.readFile(path.join(server.home, 'plain.txt'), 'utf8'), 'plai');
  assert.equal(await fs.readFile(path.join(server.home, 'tgz.txt'), 'utf8'), 'tgz');
});
