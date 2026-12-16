const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { createReadStream } = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { fork } = require('node:child_process');
const { once } = require('node:events');
const { SftpFiles } = require('../lib/sftp.cjs');
const { startOpenSshServer } = require('./helpers/openssh-server.cjs');

async function digest(filename) {
  const hash = crypto.createHash('sha256');
  for await (const block of createReadStream(filename)) hash.update(block);
  return hash.digest('hex');
}

test('real OpenSSH transfers, interruption recovery, collision handling and large file offsets', {
  skip: process.env.TERNEST_TEST_OPENSSH !== '1' && 'Set TERNEST_TEST_OPENSSH=1 to run an isolated native OpenSSH server',
  timeout: 600000
}, async context => {
  const server = await startOpenSshServer();
  const local = path.join(server.root, 'local'); await fs.mkdir(local);
  const connections = [];
  context.after(async () => { for (const { files } of connections) files.close(); await server.close(); });
  const connect = async onProgress => {
    const client = await server.connect(); const updates = [];
    const files = new SftpFiles(client, update => { updates.push(update); onProgress?.(update, files, client); });
    const completed = async result => {
      await files.transfers.get(result.transferId).done;
      return updates.filter(update => update.transferId === result.transferId).at(-1);
    };
    connections.push({ client, files });
    return { client, files, updates, completed };
  };
  let connection = await connect();
  await context.test('Unicode names, empty files, nested folders and many small files round-trip', async () => {
    const source = path.join(local, "资料 ' & $目录");
    await fs.mkdir(path.join(source, 'nested', 'empty'), { recursive: true });
    await fs.writeFile(path.join(source, '.hidden'), 'hidden');
    await fs.writeFile(path.join(source, 'empty'), '');
    for (let index = 0; index < 120; index++) await fs.writeFile(path.join(source, 'nested', `文件 ${index}.txt`), `contents-${index}`);
    await fs.writeFile(path.join(source, 'binary'), crypto.randomBytes(2 * 1024 * 1024 + 17));
    const uploaded = await connection.completed(await connection.files.upload(source, server.home));
    assert.equal(uploaded.state, 'completed', uploaded.error); assert.equal(uploaded.files, 123);
    const downloads = path.join(local, 'downloads'); await fs.mkdir(downloads);
    const downloaded = await connection.completed(await connection.files.downloadTo(path.join(server.home, path.basename(source)), downloads));
    assert.equal(downloaded.state, 'completed', downloaded.error);
    for (const name of ['binary', '.hidden', 'empty', 'nested/文件 119.txt']) assert.equal(await digest(path.join(downloads, path.basename(source), name)), await digest(path.join(source, name)));
    assert.equal((await fs.stat(path.join(downloads, path.basename(source), 'nested', 'empty'))).isDirectory(), true);
  });
  for (const direction of ['upload', 'download']) {
    await context.test(`${direction} resumes after a genuine SSH socket interruption`, async () => {
      const sourceRoot = direction === 'upload' ? local : server.home;
      const targetRoot = direction === 'upload' ? server.home : local;
      const name = `interrupted-${direction}.bin`; const bytes = crypto.randomBytes(8 * 1024 * 1024 + 33);
      await fs.writeFile(path.join(sourceRoot, name), bytes);
      let interrupted = false;
      const first = await connect((update, _files, client) => {
        if (!interrupted && update.state === 'running' && update.bytes > 0) { interrupted = true; client.destroy(); }
      });
      const result = await first.completed(direction === 'upload' ? await first.files.upload(path.join(local, name), server.home) : await first.files.downloadTo(path.join(server.home, name), local));
      assert.equal(result.state, 'paused', result.error); assert.ok(interrupted);
      await assert.rejects(fs.access(path.join(targetRoot, name)));
      connection = await connect();
      const resumed = await connection.completed(direction === 'upload' ? await connection.files.upload(path.join(local, name), server.home) : await connection.files.downloadTo(path.join(server.home, name), local));
      assert.equal(resumed.state, 'completed', resumed.error); assert.ok(resumed.resumedBytes > 0);
      assert.deepEqual(await fs.readFile(path.join(targetRoot, name)), bytes);
    });
    for (const policy of ['merge', 'replace']) await context.test(`${direction} directory ${policy} preserves the expected contents`, async () => {
      const sourceRoot = direction === 'upload' ? local : server.home;
      const targetRoot = direction === 'upload' ? server.home : local;
      const name = `${direction}-${policy}`;
      for (const root of [sourceRoot, targetRoot]) await fs.mkdir(path.join(root, name));
      await fs.writeFile(path.join(sourceRoot, name, 'same'), 'incoming'); await fs.writeFile(path.join(sourceRoot, name, 'new'), 'new');
      await fs.writeFile(path.join(targetRoot, name, 'same'), 'old'); await fs.writeFile(path.join(targetRoot, name, 'only-target'), 'keep');
      const run = options => direction === 'upload' ? connection.files.upload(path.join(local, name), server.home, options) : connection.files.downloadTo(path.join(server.home, name), local, options);
      const confirmation = await run({ collision: 'ask' });
      const result = await connection.completed(await run({ collision: policy, conflictToken: confirmation.conflict.token }));
      assert.equal(result.state, 'completed', result.error);
      assert.equal(await fs.readFile(path.join(targetRoot, name, 'same'), 'utf8'), 'incoming');
      assert.equal(await fs.readFile(path.join(targetRoot, name, 'new'), 'utf8'), 'new');
      if (policy === 'merge') assert.equal(await fs.readFile(path.join(targetRoot, name, 'only-target'), 'utf8'), 'keep');
      else await assert.rejects(fs.access(path.join(targetRoot, name, 'only-target')));
    });
  }
  for (const direction of ['upload', 'download']) await context.test(`${direction} resumes after the transferring process is killed`, async () => {
    const sourceRoot = direction === 'upload' ? local : server.home;
    const targetRoot = direction === 'upload' ? server.home : local;
    const name = `killed-${direction}.bin`; const bytes = crypto.randomBytes(16 * 1024 * 1024 + 17);
    await fs.writeFile(path.join(sourceRoot, name), bytes);
    const child = fork(path.join(__dirname, 'helpers', 'sftp-transfer-child.cjs'), [], { stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
    let output = ''; child.stderr.on('data', data => { output = (output + data).slice(-8192); });
    let killed = false;
    child.on('message', update => {
      if (!killed && update.state === 'running' && update.bytes > 0) { killed = true; child.kill('SIGKILL'); }
    });
    const exited = once(child, 'exit');
    child.send({
      connection: { ...server.connection, privateKey: server.connection.privateKey.toString('utf8'), hostVerifier: undefined },
      direction, source: path.join(sourceRoot, name), directory: targetRoot
    });
    try {
      const [, signal] = await exited;
      assert.equal(signal, 'SIGKILL', output); assert.ok(killed);
      await assert.rejects(fs.access(path.join(targetRoot, name)));
      connection = await connect();
      const result = await connection.completed(direction === 'upload' ? await connection.files.upload(path.join(local, name), server.home) : await connection.files.downloadTo(path.join(server.home, name), local));
      assert.equal(result.state, 'completed', result.error); assert.ok(result.resumedBytes > 0);
      assert.deepEqual(await fs.readFile(path.join(targetRoot, name)), bytes);
    } finally { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); }
  });
  await context.test('a file larger than 4 GiB uploads and downloads with matching SHA-256', {
    skip: process.env.TERNEST_TEST_LARGE_SFTP !== '1' && 'Set TERNEST_TEST_LARGE_SFTP=1 for the 4 GiB boundary check'
  }, async largeContext => {
    const source = path.join(local, 'over-4g.bin'); const target = path.join(server.home, 'over-4g.bin');
    const size = 4 * 1024 ** 3 + 65537;
    const handle = await fs.open(source, 'wx');
    try {
      await handle.truncate(size);
      for (const offset of [0, 2 * 1024 ** 3 - 16384, 4 * 1024 ** 3 - 16384, size - 16384]) await handle.write(crypto.randomBytes(16384), 0, 16384, offset);
    } finally { await handle.close(); }
    const expected = await digest(source);
    const uploaded = await connection.completed(await connection.files.upload(source, server.home));
    assert.equal(uploaded.state, 'completed', uploaded.error); assert.equal(uploaded.bytes, size);
    assert.equal((await fs.stat(target)).size, size); assert.equal(await digest(target), expected);
    const destination = path.join(local, 'over-4g-download.bin');
    const downloaded = await connection.completed(await connection.files.download(target, destination));
    assert.equal(downloaded.state, 'completed', downloaded.error); assert.equal(downloaded.bytes, size);
    assert.equal((await fs.stat(destination)).size, size); assert.equal(await digest(destination), expected);
    largeContext.diagnostic(JSON.stringify({ bytes: size, sha256: expected, upload: 'matched', download: 'matched' }));
  });
});
