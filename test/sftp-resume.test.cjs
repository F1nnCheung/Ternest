const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { Client } = require('ssh2');
const { SftpFiles } = require('../lib/sftp.cjs');
const { startSftpServer } = require('./helpers/sftp-server.cjs');

async function setup(context, options = {}) {
  const server = await startSftpServer(options);
  const local = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ternest-resume-')));
  const clients = [];
  const connections = [];
  async function connect() {
    const client = new Client(); clients.push(client);
    await new Promise((resolve, reject) => client.once('ready', resolve).once('error', reject).connect({ host: '127.0.0.1', port: server.port, username: 'tester', password: 'sftp-test-password', hostVerifier: () => true }));
    client.setNoDelay(true);
    const updates = [];
    const files = new SftpFiles(client, update => updates.push(update));
    connections.push(files);
    const completed = async result => {
      await files.transfers.get(result.transferId).done;
      return updates.filter(update => update.transferId === result.transferId).at(-1);
    };
    return { client, files, updates, completed };
  }
  context.after(async () => {
    for (const files of connections) files.close();
    for (const client of clients) client.destroy();
    await server.close(); await fs.rm(local, { recursive: true, force: true });
  });
  return { server, local, connect, ...await connect() };
}

async function progress(updates, result) {
  const deadline = Date.now() + 10000;
  while (!updates.some(update => update.transferId === result.transferId && update.bytes > 0)) {
    if (Date.now() > deadline) throw new Error('No transfer progress');
    await new Promise(resolve => setTimeout(resolve, 5));
  }
}

for (const direction of ['upload', 'download']) for (const tree of [false, true]) {
  test(`automatic recovery plan resumes ${direction} ${tree ? 'folder' : 'file'} with original approval and transfer id`, { timeout: 30000 }, async context => {
    const { server, local, files, updates, client, connect } = await setup(context, { slowReadMs: 5, beforeWrite: () => new Promise(resolve => setTimeout(resolve, 5)) });
    const name = tree ? 'auto-folder' : 'auto.bin';
    const origin = direction === 'upload' ? local : server.home;
    const destination = direction === 'upload' ? server.home : local;
    const source = path.join(origin, name), target = path.join(destination, name);
    const content = crypto.randomBytes(4 * 1024 * 1024 + 91);
    if (tree) { await fs.mkdir(source); await fs.mkdir(target); }
    await fs.writeFile(tree ? path.join(source, 'data.bin') : source, content);
    await fs.writeFile(tree ? path.join(target, 'original.txt') : target, 'original');
    const start = options => direction === 'upload' ? files.upload(source, '/home', options) : files.downloadTo(`/home/${name}`, local, options);
    const conflict = await start({ collision: 'ask' });
    const first = await start({ collision: 'replace', conflictToken: conflict.conflict.token });
    await progress(updates, first);
    const suspended = files.suspendForRecovery(); client.destroy();
    const plans = await suspended.settled;
    assert.equal(plans.length, 1);
    assert.equal(await fs.readFile(tree ? path.join(target, 'original.txt') : target, 'utf8'), 'original');
    const next = await connect();
    const result = next.files.resume(plans[0]);
    assert.equal(result.transferId, first.transferId);
    const final = await next.completed(result);
    assert.equal(final.state, 'completed', final.error); assert.ok(final.resumedBytes > 0);
    assert.deepEqual(await fs.readFile(tree ? path.join(target, 'data.bin') : target), content);
    assert.equal((await fs.readdir(destination)).some(name => name.startsWith('.ternest-')), false);
  });
}

for (const changed of ['source', 'target']) test(`automatic recovery refuses a changed ${changed} instead of silently replacing it`, { timeout: 30000 }, async context => {
  const { server, local, files, updates, client, connect } = await setup(context, { beforeWrite: () => new Promise(resolve => setTimeout(resolve, 5)) });
  const source = path.join(local, 'protected.bin'), target = path.join(server.home, 'protected.bin');
  await fs.writeFile(source, crypto.randomBytes(4 * 1024 * 1024)); await fs.writeFile(target, 'original');
  const conflict = await files.upload(source, '/home', { collision: 'ask' });
  const first = await files.upload(source, '/home', { collision: 'replace', conflictToken: conflict.conflict.token });
  await progress(updates, first);
  const suspended = files.suspendForRecovery(); client.destroy(); const plans = await suspended.settled;
  await fs.writeFile(changed === 'source' ? source : target, 'externally changed');
  const next = await connect(); const final = await next.completed(next.files.resume(plans[0]));
  assert.equal(final.state, 'failed'); assert.match(final.error, /已变化/);
  assert.equal(await fs.readFile(target, 'utf8'), changed === 'target' ? 'externally changed' : 'original');
});

for (const tree of [false, true]) {
  test(`paused ${tree ? 'folder' : 'file'} uploads reuse verified bytes across new SSH sessions`, { timeout: 30000 }, async context => {
    let written = 0;
    const fixture = await setup(context, { beforeWrite: async (_remote, _offset, size) => { written += size; await new Promise(resolve => setTimeout(resolve, 4)); } });
    const { server, local, files, updates, completed, connect } = fixture;
    const source = path.join(local, tree ? '资料' : 'large.bin');
    if (tree) await fs.mkdir(source);
    const bytes = crypto.randomBytes(4 * 1024 * 1024 + 19);
    await fs.writeFile(tree ? path.join(source, 'large.bin') : source, bytes);
    const first = await files.upload(source, '.'); const done = completed(first);
    await progress(updates, first); files.pause(first.transferId);
    const paused = await done;
    assert.equal(paused.state, 'paused'); assert.equal(paused.resumable, true);
    assert.ok((await fs.readdir(server.home)).some(name => name.endsWith('.part')));
    await assert.rejects(fs.access(path.join(server.home, path.basename(source))));
    files.close();
    const next = await connect(); written = 0;
    const resumed = await next.completed(await next.files.upload(source, '/home'));
    assert.equal(resumed.state, 'completed', resumed.error);
    assert.ok(resumed.resumedBytes > 0); assert.ok(written < bytes.length);
    assert.equal(resumed.bytes, bytes.length);
    assert.deepEqual(await fs.readFile(path.join(server.home, path.basename(source), ...(tree ? ['large.bin'] : []))), bytes);
    assert.equal((await fs.readdir(server.home)).some(name => name.endsWith('.part')), false);
  });

  test(`interrupted ${tree ? 'folder' : 'file'} downloads resume after reconnect and validate corrupt partial content`, { timeout: 30000 }, async context => {
    const { server, local, files, updates, completed, connect, client } = await setup(context, { slowReadMs: 2 });
    const bytes = crypto.randomBytes(2 * 1024 * 1024 + 17);
    if (tree) await fs.mkdir(path.join(server.home, '资料'));
    await fs.writeFile(path.join(server.home, ...(tree ? ['资料', 'large.bin'] : ['large.bin'])), bytes);
    const source = tree ? '/home/资料' : '/home/large.bin';
    const first = await files.downloadTo(source, local); const done = completed(first);
    await progress(updates, first); files.close(); client.destroy();
    assert.equal((await done).state, 'paused');
    const partial = (await fs.readdir(local)).find(name => name.endsWith('.part'));
    assert.ok(partial);
    const partialFile = path.join(local, partial, ...(tree ? ['large.bin'] : []));
    const handle = await fs.open(partialFile, 'r+');
    await handle.write(Buffer.from([bytes[32768] ^ 255]), 0, 1, 32768); await handle.close();
    const next = await connect();
    const resumed = await next.completed(await next.files.downloadTo(source, local));
    assert.equal(resumed.state, 'completed', resumed.error);
    assert.equal(resumed.resumedBytes, 32768);
    assert.deepEqual(await fs.readFile(path.join(local, tree ? '资料' : 'large.bin', ...(tree ? ['large.bin'] : []))), bytes);
    assert.equal((await fs.readdir(local)).some(name => name.endsWith('.part')), false);
  });
}

test('resuming pipelined uploads rewrites from the first damaged block and truncates excess bytes', { timeout: 30000 }, async context => {
  const { server, local, files, updates, completed } = await setup(context, { beforeWrite: async () => new Promise(resolve => setTimeout(resolve, 5)) });
  const bytes = crypto.randomBytes(2 * 1024 * 1024);
  const source = path.join(local, 'holes.bin'); await fs.writeFile(source, bytes);
  const first = await files.upload(source, '/home'); const done = completed(first);
  await progress(updates, first); files.pause(first.transferId); await done;
  const partial = path.join(server.home, (await fs.readdir(server.home)).find(name => name.endsWith('.part')));
  const handle = await fs.open(partial, 'r+');
  await handle.write(Buffer.from([bytes[32768] ^ 255]), 0, 1, 32768);
  await handle.truncate(bytes.length + 1000); await handle.close();
  const resumed = await completed(await files.upload(source, '/home'));
  assert.equal(resumed.state, 'completed', resumed.error); assert.equal(resumed.resumedBytes, 32768);
  assert.deepEqual(await fs.readFile(path.join(server.home, 'holes.bin')), bytes);
});

for (const side of ['upload', 'download']) {
  for (const policy of ['merge', 'replace']) {
    test(`${side} directory ${policy} handles nested collisions and destination-only files`, { timeout: 20000 }, async context => {
      const { server, local, files, completed } = await setup(context);
      const sourceRoot = side === 'upload' ? local : server.home;
      const targetRoot = side === 'upload' ? server.home : local;
      for (const root of [sourceRoot, targetRoot]) await fs.mkdir(path.join(root, '资料', 'nested'), { recursive: true });
      await fs.writeFile(path.join(sourceRoot, '资料', 'nested', 'same'), 'incoming');
      await fs.writeFile(path.join(sourceRoot, '资料', 'new'), 'new');
      await fs.writeFile(path.join(targetRoot, '资料', 'nested', 'same'), 'old');
      await fs.writeFile(path.join(targetRoot, '资料', 'only-target'), 'keep');
      const run = options => side === 'upload' ? files.upload(path.join(local, '资料'), '/home', options) : files.downloadTo('/home/资料', local, options);
      const conflict = await run({ collision: 'ask' });
      assert.equal(conflict.conflict.canReplace, true); assert.equal(conflict.conflict.canMerge, true);
      await assert.rejects(run({ collision: policy, conflictToken: 'invalid' }), /确认已失效/);
      const result = await completed(await run({ collision: policy, conflictToken: conflict.conflict.token }));
      assert.equal(result.state, 'completed', result.error);
      assert.equal(await fs.readFile(path.join(targetRoot, '资料', 'nested', 'same'), 'utf8'), 'incoming');
      assert.equal(await fs.readFile(path.join(targetRoot, '资料', 'new'), 'utf8'), 'new');
      if (policy === 'merge') assert.equal(await fs.readFile(path.join(targetRoot, '资料', 'only-target'), 'utf8'), 'keep');
      else await assert.rejects(fs.access(path.join(targetRoot, '资料', 'only-target')));
      assert.equal((await fs.readdir(targetRoot)).some(name => name.startsWith('.ternest-')), false);
    });
  }
}

test('directory merge preflights type conflicts before changing destination contents', { timeout: 20000 }, async context => {
  const { server, local, files, completed } = await setup(context);
  await fs.mkdir(path.join(local, 'tree')); await fs.mkdir(path.join(server.home, 'tree', 'blocked'), { recursive: true });
  await fs.writeFile(path.join(local, 'tree', 'first'), 'new'); await fs.writeFile(path.join(local, 'tree', 'blocked'), 'file');
  await fs.writeFile(path.join(server.home, 'tree', 'first'), 'old');
  const conflict = await files.upload(path.join(local, 'tree'), '/home', { collision: 'ask' });
  const result = await completed(await files.upload(path.join(local, 'tree'), '/home', { collision: 'merge', conflictToken: conflict.conflict.token }));
  assert.equal(result.state, 'failed'); assert.match(result.error, /类型冲突/);
  assert.equal(await fs.readFile(path.join(server.home, 'tree', 'first'), 'utf8'), 'old');
});

test('canceling retained progress removes staging and simultaneous transfers cannot share it', { timeout: 20000 }, async context => {
  const { server, local, files, updates, completed } = await setup(context, { beforeWrite: async () => new Promise(resolve => setTimeout(resolve, 8)) });
  const source = path.join(local, 'same.bin'); await fs.writeFile(source, crypto.randomBytes(4 * 1024 * 1024));
  const first = await files.upload(source, '/home'); const done = completed(first);
  await progress(updates, first);
  const duplicate = await completed(await files.upload(source, '/home'));
  assert.equal(duplicate.state, 'failed'); assert.match(duplicate.error, /同一目标已有传输/);
  files.pause(first.transferId); assert.equal((await done).state, 'paused');
  assert.equal((await files.discard(first.transferId)).canceled, true);
  assert.deepEqual(await fs.readdir(server.home), []);
});

test('folder replacement restores the old tree if publishing the new tree fails', { timeout: 20000 }, async context => {
  const { server, local, files, completed } = await setup(context);
  for (const root of [server.home, local]) await fs.mkdir(path.join(root, 'tree'));
  await fs.writeFile(path.join(server.home, 'tree', 'original'), 'keep original');
  await fs.writeFile(path.join(local, 'tree', 'new'), 'new content');
  const confirmation = await files.upload(path.join(local, 'tree'), '/home', { collision: 'ask' });
  const sftp = await files.open(); const rename = sftp.rename;
  sftp.rename = function(source, target, callback) {
    if (source.includes('.ternest-upload-') && target === '/home/tree') return callback(new Error('Fixture publish failure'));
    return rename.call(this, source, target, callback);
  };
  const result = await completed(await files.upload(path.join(local, 'tree'), '/home', { collision: 'replace', conflictToken: confirmation.conflict.token }));
  assert.equal(result.state, 'failed');
  assert.equal(await fs.readFile(path.join(server.home, 'tree', 'original'), 'utf8'), 'keep original');
  assert.equal((await fs.readdir(server.home)).some(name => name.endsWith('.bak')), false);
});

test('modifying a nested target invalidates folder confirmation before any upload starts', { timeout: 20000 }, async context => {
  const { server, local, files } = await setup(context);
  for (const root of [server.home, local]) await fs.mkdir(path.join(root, 'tree', 'nested'), { recursive: true });
  await fs.writeFile(path.join(server.home, 'tree', 'nested', 'same'), 'old');
  const confirmation = await files.upload(path.join(local, 'tree'), '/home', { collision: 'ask' });
  await fs.writeFile(path.join(server.home, 'tree', 'nested', 'same'), 'externally modified');
  const result = await files.upload(path.join(local, 'tree'), '/home', { collision: 'merge', conflictToken: confirmation.conflict.token });
  assert.ok(result.conflict); assert.notEqual(result.conflict.token, confirmation.conflict.token);
  assert.equal(files.transfers.size, 0);
  assert.equal(await fs.readFile(path.join(server.home, 'tree', 'nested', 'same'), 'utf8'), 'externally modified');
});

test('resumable downloads refuse partial symlinks and hard links without changing linked files', { timeout: 20000, skip: process.platform === 'win32' }, async context => {
  const { server, local, files, updates, completed } = await setup(context, { slowReadMs: 2 });
  const source = '/home/large.bin'; await fs.writeFile(path.join(server.home, 'large.bin'), crypto.randomBytes(2 * 1024 * 1024));
  const first = await files.downloadTo(source, local); const done = completed(first);
  await progress(updates, first); files.pause(first.transferId); await done;
  const partial = path.join(local, (await fs.readdir(local)).find(name => name.endsWith('.part')));
  const outside = path.join(local, 'outside'); await fs.writeFile(outside, 'must stay intact');
  for (const type of ['symlink', 'link']) {
    await fs.unlink(partial); await fs[type](outside, partial);
    const result = await completed(await files.downloadTo(source, local));
    assert.equal(result.state, 'failed'); assert.match(result.error, /临时项目类型无效/);
    assert.equal(await fs.readFile(outside, 'utf8'), 'must stay intact');
  }
});

for (const direction of ['upload', 'download']) {
  for (const tree of [false, true]) {
    test(`${direction} rejects a source changed during ${tree ? 'folder' : 'file'} replacement`, { timeout: 20000 }, async context => {
      let mutate;
      const fixture = await setup(context, {
        beforeWrite: async () => { if (direction === 'upload' && mutate) { const action = mutate; mutate = null; await action(); } },
        beforeRead: async () => { if (direction === 'download' && mutate) { const action = mutate; mutate = null; await action(); } }
      });
      const { server, local, files, completed } = fixture;
      const sourceRoot = direction === 'upload' ? local : server.home;
      const targetRoot = direction === 'upload' ? server.home : local;
      const name = tree ? 'changing-tree' : 'changing.bin';
      if (tree) for (const root of [sourceRoot, targetRoot]) await fs.mkdir(path.join(root, name));
      const source = path.join(sourceRoot, name, ...(tree ? ['data.bin'] : []));
      const target = path.join(targetRoot, name, ...(tree ? ['data.bin'] : []));
      await fs.writeFile(source, crypto.randomBytes(512 * 1024));
      await fs.writeFile(target, 'original destination');
      const run = options => direction === 'upload' ? files.upload(path.join(local, name), '/home', options) : files.downloadTo(path.posix.join('/home', name), local, options);
      const confirmation = await run({ collision: 'ask' });
      mutate = async () => {
        const handle = await fs.open(source, 'r+');
        try { await handle.write(Buffer.alloc(32768, 127), 0, 32768, 0); } finally { await handle.close(); }
        const changed = new Date(Date.now() + 5000);
        await fs.utimes(source, changed, changed);
      };
      const result = await completed(await run({ collision: 'replace', conflictToken: confirmation.conflict.token }));
      assert.equal(result.state, 'failed'); assert.match(result.error, /变化/);
      assert.equal(await fs.readFile(target, 'utf8'), 'original destination');
      const retry = await run({ collision: 'ask' });
      const retried = await completed(await run({ collision: 'replace', conflictToken: retry.conflict.token }));
      assert.equal(retried.state, 'completed', retried.error);
      assert.deepEqual(await fs.readFile(target), await fs.readFile(source));
    });

    test(`${direction} preserves a destination changed while ${tree ? 'folder' : 'file'} replacement is transferring`, { timeout: 20000 }, async context => {
      let mutate;
      const { server, local, files, completed } = await setup(context, {
        beforeWrite: async () => { if (direction === 'upload' && mutate) { const action = mutate; mutate = null; await action(); } },
        beforeRead: async () => { if (direction === 'download' && mutate) { const action = mutate; mutate = null; await action(); } }
      });
      const sourceRoot = direction === 'upload' ? local : server.home;
      const targetRoot = direction === 'upload' ? server.home : local;
      const name = tree ? 'target-tree' : 'target.bin';
      if (tree) for (const root of [sourceRoot, targetRoot]) await fs.mkdir(path.join(root, name));
      const source = path.join(sourceRoot, name, ...(tree ? ['data.bin'] : []));
      const target = path.join(targetRoot, name, ...(tree ? ['data.bin'] : []));
      await fs.writeFile(source, crypto.randomBytes(256 * 1024)); await fs.writeFile(target, 'original');
      const run = options => direction === 'upload' ? files.upload(path.join(local, name), '/home', options) : files.downloadTo(path.posix.join('/home', name), local, options);
      const confirmation = await run({ collision: 'ask' });
      mutate = () => fs.writeFile(target, 'externally changed destination');
      const result = await completed(await run({ collision: 'replace', conflictToken: confirmation.conflict.token }));
      assert.equal(result.state, 'failed'); assert.match(result.error, /目标文件已变化/);
      assert.equal(await fs.readFile(target, 'utf8'), 'externally changed destination');
    });
  }

  test(`${direction} resumes after the SSH socket drops without an application close request`, { timeout: 20000 }, async context => {
    const { server, local, files, client, updates, completed, connect } = await setup(context, {
      slowReadMs: 3, beforeWrite: async () => new Promise(resolve => setTimeout(resolve, 5))
    });
    const bytes = crypto.randomBytes(2 * 1024 * 1024 + 31);
    const sourceRoot = direction === 'upload' ? local : server.home;
    const targetRoot = direction === 'upload' ? server.home : local;
    await fs.writeFile(path.join(sourceRoot, 'socket.bin'), bytes);
    const first = direction === 'upload' ? await files.upload(path.join(local, 'socket.bin'), '/home') : await files.downloadTo(path.posix.join('/home', 'socket.bin'), local);
    const done = completed(first); await progress(updates, first); client.destroy();
    assert.equal((await done).state, 'paused');
    await assert.rejects(fs.access(path.join(targetRoot, 'socket.bin')));
    const next = await connect();
    const result = await next.completed(direction === 'upload' ? await next.files.upload(path.join(local, 'socket.bin'), '/home') : await next.files.downloadTo(path.posix.join('/home', 'socket.bin'), local));
    assert.equal(result.state, 'completed', result.error);
    assert.deepEqual(await fs.readFile(path.join(targetRoot, 'socket.bin')), bytes);
  });
}

test('download disk-full errors preserve the old file and permit a verified retry', { timeout: 20000 }, async context => {
  const { server, local, files, completed } = await setup(context);
  const bytes = crypto.randomBytes(256 * 1024); const target = path.join(local, 'disk.bin');
  await fs.writeFile(path.join(server.home, 'disk.bin'), bytes); await fs.writeFile(target, 'original');
  let fail = true;
  const open = fs.open;
  context.mock.method(fs, 'open', async function(filename, ...args) {
    const handle = await open.call(this, filename, ...args);
    if (String(filename).endsWith('.part')) {
      const write = handle.write;
      context.mock.method(handle, 'write', async function(...writeArgs) {
        if (fail && writeArgs.at(-1) >= 65536) throw Object.assign(new Error('Fixture disk full'), { code: 'ENOSPC' });
        return write.apply(this, writeArgs);
      });
    }
    return handle;
  });
  const run = async () => {
    const confirmation = await files.downloadTo('/home/disk.bin', local, { collision: 'ask' });
    return completed(await files.downloadTo('/home/disk.bin', local, { collision: 'replace', conflictToken: confirmation.conflict.token }));
  };
  const failed = await run();
  assert.equal(failed.state, 'failed'); assert.match(failed.error, /disk full/); assert.equal(failed.resumable, true);
  assert.equal(await fs.readFile(target, 'utf8'), 'original');
  fail = false;
  const retried = await run();
  assert.equal(retried.state, 'completed', retried.error); assert.ok(retried.resumedBytes > 0);
  assert.deepEqual(await fs.readFile(target), bytes);
});

test('upload write failures drain in-flight writes, preserve the original and permit a verified retry', { timeout: 20000 }, async context => {
  let fail = true; let pending = 0;
  const { server, local, files, completed } = await setup(context, { beforeWrite: async (_remote, offset) => {
    pending++;
    try {
      await new Promise(resolve => setTimeout(resolve, 3));
      if (fail && offset >= 131072) throw Object.assign(new Error('Fixture remote disk full'), { code: 'ENOSPC' });
    } finally { pending--; }
  } });
  const source = path.join(local, 'write-failure.bin'); const target = path.join(server.home, 'write-failure.bin');
  const bytes = crypto.randomBytes(1024 * 1024); await fs.writeFile(source, bytes); await fs.writeFile(target, 'original');
  const run = async () => {
    const confirmation = await files.upload(source, '/home', { collision: 'ask' });
    return completed(await files.upload(source, '/home', { collision: 'replace', conflictToken: confirmation.conflict.token }));
  };
  const failed = await run();
  assert.equal(failed.state, 'failed'); assert.equal(pending, 0); assert.equal(failed.resumable, true);
  assert.equal(await fs.readFile(target, 'utf8'), 'original');
  fail = false;
  const retried = await run();
  assert.equal(retried.state, 'completed', retried.error); assert.ok(retried.resumedBytes > 0);
  assert.deepEqual(await fs.readFile(target), bytes);
});

test('download flush failures preserve the destination instead of publishing unflushed data', { timeout: 20000 }, async context => {
  const { server, local, files, completed } = await setup(context);
  const target = path.join(local, 'flush.bin');
  await fs.writeFile(path.join(server.home, 'flush.bin'), 'incoming'); await fs.writeFile(target, 'original');
  const open = fs.open;
  context.mock.method(fs, 'open', async function(filename, ...args) {
    const handle = await open.call(this, filename, ...args);
    if (String(filename).endsWith('.part')) context.mock.method(handle, 'sync', async () => { throw Object.assign(new Error('Fixture flush failure'), { code: 'EIO' }); });
    return handle;
  });
  const confirmation = await files.downloadTo(path.posix.join('/home', 'flush.bin'), local, { collision: 'ask' });
  const result = await completed(await files.downloadTo(path.posix.join('/home', 'flush.bin'), local, { collision: 'replace', conflictToken: confirmation.conflict.token }));
  assert.equal(result.state, 'failed'); assert.match(result.error, /flush failure/);
  assert.equal(await fs.readFile(target, 'utf8'), 'original');
});

for (const action of ['failure', 'cancel', 'pause']) {
  test(`folder replacement reports the recovery path when rollback fails after ${action}`, { timeout: 20000 }, async context => {
    const { server, local, files, completed } = await setup(context);
    for (const root of [server.home, local]) await fs.mkdir(path.join(root, 'rollback'));
    await fs.writeFile(path.join(server.home, 'rollback', 'old'), 'original');
    await fs.writeFile(path.join(local, 'rollback', 'new'), 'incoming');
    const sftp = await files.open(); const rename = sftp.rename;
    context.mock.method(sftp, 'rename', function(source, target, callback) {
      if (source.endsWith('.bak') || source.includes('.ternest-upload-')) return callback(new Error('Fixture rename failure'));
      return rename.call(this, source, target, error => {
        if (!error && target.endsWith('.bak') && action !== 'failure') {
          const transfer = [...files.transfers.values()][0]; files[action](transfer.id);
        }
        callback(error);
      });
    });
    const confirmation = await files.upload(path.join(local, 'rollback'), '/home', { collision: 'ask' });
    const result = await completed(await files.upload(path.join(local, 'rollback'), '/home', { collision: 'replace', conflictToken: confirmation.conflict.token }));
    assert.equal(result.state, 'failed'); assert.match(result.error, /原文件保留在/);
    const backup = (await fs.readdir(server.home)).find(name => name.endsWith('.bak'));
    assert.ok(backup); assert.ok(result.error.includes(path.posix.join('/home', backup)));
    assert.equal(await fs.readFile(path.join(server.home, backup, 'old'), 'utf8'), 'original');
  });
}

test('canceling an upload reports a cleanup failure and allows cleanup to be retried', { timeout: 20000 }, async context => {
  let denyCleanup = true;
  const { server, local, files, updates, completed } = await setup(context, {
    beforeWrite: async () => new Promise(resolve => setTimeout(resolve, 5)),
    beforeRemove: async () => { if (denyCleanup) throw Object.assign(new Error('Fixture cleanup denied'), { code: 'EACCES' }); }
  });
  await fs.writeFile(path.join(local, 'cleanup.bin'), crypto.randomBytes(2 * 1024 * 1024));
  const transfer = await files.upload(path.join(local, 'cleanup.bin'), '/home'); const done = completed(transfer);
  await progress(updates, transfer); files.cancel(transfer.transferId);
  const result = await done;
  assert.equal(result.state, 'failed'); assert.match(result.error, /临时内容未清理/);
  const partial = (await fs.readdir(server.home)).find(name => name.endsWith('.part'));
  assert.ok(partial); assert.ok(result.error.includes(path.posix.join('/home', partial)));
  assert.equal(result.resumable, true);
  denyCleanup = false;
  assert.equal((await files.discard(transfer.transferId)).canceled, true);
  assert.deepEqual(await fs.readdir(server.home), []);
});

test('opening SFTP after a socket disconnect clears its timeout when the client throws', async context => {
  const timer = {};
  context.mock.method(global, 'setTimeout', () => timer);
  const clear = context.mock.method(global, 'clearTimeout', () => {});
  const files = new SftpFiles({ sftp() { throw new Error('Not connected'); } }, () => {});
  await assert.rejects(files.open(), /Not connected/);
  assert.equal(clear.mock.callCount(), 1);
  assert.equal(clear.mock.calls[0].arguments[0], timer);
  assert.equal(files.opening, null);
});

for (const direction of ['upload', 'download']) {
  test(`${direction} resumes a partially published directory merge without losing destination-only files`, { timeout: 20000 }, async context => {
    const { server, local, files, completed } = await setup(context);
    const sourceRoot = direction === 'upload' ? local : server.home;
    const targetRoot = direction === 'upload' ? server.home : local;
    for (const root of [sourceRoot, targetRoot]) await fs.mkdir(path.join(root, 'merge-retry'));
    for (const name of ['first', 'second']) {
      await fs.writeFile(path.join(sourceRoot, 'merge-retry', name), `incoming-${name}`);
      await fs.writeFile(path.join(targetRoot, 'merge-retry', name), `old-${name}`);
    }
    await fs.writeFile(path.join(targetRoot, 'merge-retry', 'only-target'), 'keep');
    let published = 0;
    const publish = files.publishFile;
    context.mock.method(files, 'publishFile', async function(...args) {
      if (++published === 2) throw new Error('Fixture interrupted merge');
      return publish.apply(this, args);
    });
    const run = async () => {
      const options = { collision: 'ask' };
      const transfer = settings => direction === 'upload' ? files.upload(path.join(local, 'merge-retry'), '/home', settings) : files.downloadTo(path.posix.join('/home', 'merge-retry'), local, settings);
      const confirmation = await transfer(options);
      return completed(await transfer({ collision: 'merge', conflictToken: confirmation.conflict.token }));
    };
    const failed = await run();
    assert.equal(failed.state, 'failed'); assert.match(failed.error, /interrupted merge/);
    const contents = await Promise.all(['first', 'second'].map(name => fs.readFile(path.join(targetRoot, 'merge-retry', name), 'utf8')));
    assert.equal(contents.filter(content => content.startsWith('incoming')).length, 1);
    assert.equal(contents.filter(content => content.startsWith('old')).length, 1);
    const retried = await run();
    assert.equal(retried.state, 'completed', retried.error);
    for (const name of ['first', 'second']) assert.equal(await fs.readFile(path.join(targetRoot, 'merge-retry', name), 'utf8'), `incoming-${name}`);
    assert.equal(await fs.readFile(path.join(targetRoot, 'merge-retry', 'only-target'), 'utf8'), 'keep');
    assert.equal((await fs.readdir(targetRoot)).some(name => name.startsWith('.ternest-')), false);
  });
}

for (const direction of ['upload', 'download']) {
  test(`${direction} folder replacement survives a server-side disconnect and resumes without touching originals`, { timeout: 20000 }, async context => {
    const { server, local, files, updates, completed, connect } = await setup(context, {
      slowReadMs: 3, beforeWrite: async () => new Promise(resolve => setTimeout(resolve, 5))
    });
    const sourceRoot = direction === 'upload' ? local : server.home;
    const targetRoot = direction === 'upload' ? server.home : local;
    for (const root of [sourceRoot, targetRoot]) await fs.mkdir(path.join(root, 'server-drop', 'nested'), { recursive: true });
    const bytes = crypto.randomBytes(2 * 1024 * 1024 + 31);
    await fs.writeFile(path.join(sourceRoot, 'server-drop', 'nested', 'data'), bytes);
    await fs.writeFile(path.join(targetRoot, 'server-drop', 'original'), 'original destination');
    const run = (connection, options) => direction === 'upload' ? connection.files.upload(path.join(local, 'server-drop'), '/home', options) : connection.files.downloadTo(path.posix.join('/home', 'server-drop'), local, options);
    const original = { files };
    const confirmation = await run(original, { collision: 'ask' });
    const first = await run(original, { collision: 'replace', conflictToken: confirmation.conflict.token });
    const done = completed(first); await progress(updates, first); server.disconnectClients();
    const interrupted = await done;
    assert.equal(interrupted.state, 'paused', interrupted.error); assert.equal(interrupted.resumable, true);
    assert.equal(await fs.readFile(path.join(targetRoot, 'server-drop', 'original'), 'utf8'), 'original destination');
    await assert.rejects(fs.access(path.join(targetRoot, 'server-drop', 'nested', 'data')));
    const next = await connect();
    const confirmed = await run(next, { collision: 'ask' });
    const result = await next.completed(await run(next, { collision: 'replace', conflictToken: confirmed.conflict.token }));
    assert.equal(result.state, 'completed', result.error); assert.ok(result.resumedBytes > 0);
    assert.deepEqual(await fs.readFile(path.join(targetRoot, 'server-drop', 'nested', 'data')), bytes);
    await assert.rejects(fs.access(path.join(targetRoot, 'server-drop', 'original')));
  });

  for (const changedOutside of [false, true]) test(`${direction} ${changedOutside ? 'refuses to discard changed' : 'discards unchanged'} retained folder contents`, { timeout: 20000 }, async context => {
    const { server, local, files, updates, completed } = await setup(context, {
      slowReadMs: 3, beforeWrite: async () => new Promise(resolve => setTimeout(resolve, 5))
    });
    const sourceRoot = direction === 'upload' ? local : server.home;
    const targetRoot = direction === 'upload' ? server.home : local;
    await fs.mkdir(path.join(sourceRoot, 'retained-tree', 'nested'), { recursive: true });
    await fs.writeFile(path.join(sourceRoot, 'retained-tree', 'nested', 'data'), crypto.randomBytes(2 * 1024 * 1024));
    const first = direction === 'upload' ? await files.upload(path.join(local, 'retained-tree'), '/home') : await files.downloadTo(path.posix.join('/home', 'retained-tree'), local);
    const done = completed(first); await progress(updates, first); files.pause(first.transferId);
    assert.equal((await done).state, 'paused');
    const retained = path.join(targetRoot, (await fs.readdir(targetRoot)).find(name => name.endsWith('.part')));
    if (!changedOutside) {
      assert.equal((await files.discard(first.transferId)).canceled, true);
      await assert.rejects(fs.access(retained));
      assert.equal((await fs.readdir(targetRoot)).some(name => name.endsWith('.part')), false);
      return;
    }
    const changed = path.join(retained, 'nested', 'data');
    await fs.writeFile(changed, 'external content must survive');
    await assert.rejects(files.discard(first.transferId), /目标文件已变化/);
    assert.equal(await fs.readFile(changed, 'utf8'), 'external content must survive');
  });
}

test('a stalled download rejects late read responses and retries from verified partial data', { timeout: 20000 }, async context => {
  const { server, local, files, completed } = await setup(context);
  const bytes = crypto.randomBytes(256 * 1024 + 31); await fs.writeFile(path.join(server.home, 'stalled.bin'), bytes);
  const sftp = await files.open(); const read = sftp.read;
  let lateResponse; let markStalled;
  const stalled = new Promise(resolve => { markStalled = resolve; });
  context.mock.method(sftp, 'read', function(...args) {
    if (!lateResponse && args[4] >= 65536) {
      lateResponse = () => read.apply(this, args); markStalled(); return;
    }
    return read.apply(this, args);
  });
  const nativeSetTimeout = setTimeout; const deadlines = [];
  context.mock.method(global, 'setTimeout', function(callback, delay, ...args) {
    const timer = nativeSetTimeout(callback, delay, ...args);
    if (delay === 30000) deadlines.push({ callback, timer });
    return timer;
  });
  const first = await files.downloadTo('/home/stalled.bin', local); const done = completed(first);
  await stalled;
  const deadline = deadlines.at(-1); clearTimeout(deadline.timer); deadline.callback();
  const result = await done;
  assert.equal(result.state, 'failed'); assert.match(result.error, /响应超时/); assert.equal(result.resumable, true);
  await assert.rejects(fs.access(path.join(local, 'stalled.bin')));
  sftp.read.mock.restore(); lateResponse();
  const retried = await completed(await files.downloadTo('/home/stalled.bin', local));
  assert.equal(retried.state, 'completed', retried.error); assert.equal(retried.resumedBytes, 65536);
  assert.deepEqual(await fs.readFile(path.join(local, 'stalled.bin')), bytes);
});

test('an upload write timeout preserves the original and ignores late acknowledgements after retry', { timeout: 20000 }, async context => {
  const { server, local, files, completed } = await setup(context);
  const source = path.join(local, 'stalled-upload.bin'); const target = path.join(server.home, 'stalled-upload.bin');
  const bytes = crypto.randomBytes(512 * 1024 + 31); await fs.writeFile(source, bytes); await fs.writeFile(target, 'original destination');
  const sftp = await files.open(); const write = sftp.write;
  let lateResponse; let markStalled; let expiredRequest;
  const stalled = new Promise(resolve => { markStalled = resolve; });
  const nativeSetTimeout = setTimeout; const deadlines = [];
  context.mock.method(global, 'setTimeout', function(callback, delay, ...args) {
    const timer = nativeSetTimeout(callback, delay, ...args);
    if (delay === 30000) deadlines.push({ callback, timer });
    return timer;
  });
  context.mock.method(sftp, 'write', function(...args) {
    if (!expiredRequest && args[4] >= 65536) {
      expiredRequest = deadlines.at(-1);
      const callback = args.at(-1);
      return write.call(this, ...args.slice(0, -1), (...result) => { lateResponse = () => callback(...result); markStalled(); });
    }
    return write.apply(this, args);
  });
  const run = async () => {
    const confirmation = await files.upload(source, '/home', { collision: 'ask' });
    return completed(await files.upload(source, '/home', { collision: 'replace', conflictToken: confirmation.conflict.token }));
  };
  const done = run(); await stalled;
  clearTimeout(expiredRequest.timer); expiredRequest.callback();
  const interrupted = await done;
  assert.equal(interrupted.state, 'failed'); assert.match(interrupted.error, /响应超时/);
  assert.equal(interrupted.resumable, true);
  assert.equal(await fs.readFile(target, 'utf8'), 'original destination');
  sftp.write.mock.restore();
  const retried = await run();
  assert.equal(retried.state, 'completed', retried.error); assert.ok(retried.resumedBytes > 0);
  lateResponse(); await Promise.resolve();
  assert.deepEqual(await fs.readFile(target), bytes);
  assert.equal((await fs.readdir(server.home)).some(name => name.endsWith('.part') || name.endsWith('.bak')), false);
});

test('a timed-out remote file open closes its late handle without publishing a target', { timeout: 20000 }, async context => {
  const { server, local, files, completed } = await setup(context);
  const source = path.join(local, 'late-open.bin'); await fs.writeFile(source, 'incoming');
  const sftp = await files.open(); const open = sftp.open; const close = sftp.close;
  let lateResponse; let remoteHandle; let markStalled;
  const stalled = new Promise(resolve => { markStalled = resolve; });
  const nativeSetTimeout = setTimeout; const deadlines = [];
  context.mock.method(global, 'setTimeout', function(callback, delay, ...args) {
    const timer = nativeSetTimeout(callback, delay, ...args);
    if (delay === 30000) deadlines.push({ callback, timer });
    return timer;
  });
  context.mock.method(sftp, 'open', function(remote, flags, mode, callback) {
    return open.call(this, remote, flags, mode, (error, handle) => {
      if (error) return callback(error);
      remoteHandle = handle; lateResponse = () => callback(null, handle); markStalled();
    });
  });
  const closedHandles = [];
  context.mock.method(sftp, 'close', function(handle, callback) { closedHandles.push(handle); return close.call(this, handle, callback); });
  const first = await files.upload(source, '/home'); const done = completed(first);
  await stalled;
  const deadline = deadlines.at(-1); clearTimeout(deadline.timer); deadline.callback();
  const result = await done;
  assert.equal(result.state, 'failed'); assert.match(result.error, /响应超时/);
  await assert.rejects(fs.access(path.join(server.home, 'late-open.bin')));
  lateResponse();
  assert.ok(closedHandles.some(handle => handle.equals(remoteHandle)), 'Late OPEN handles must be released');
});

test('closing during an unanswered SFTP startup rejects immediately and closes a late channel', async context => {
  const { EventEmitter } = require('node:events');
  let reply;
  const files = new SftpFiles({ sftp(callback) { reply = callback; } }, () => {});
  const nativeSetTimeout = setTimeout; const timers = new Set();
  context.mock.method(global, 'setTimeout', function(callback, delay, ...args) {
    const timer = nativeSetTimeout(callback, delay, ...args);
    if (delay === 30000) timers.add(timer);
    return timer;
  });
  const nativeClearTimeout = clearTimeout;
  context.mock.method(global, 'clearTimeout', timer => { timers.delete(timer); return nativeClearTimeout(timer); });
  context.after(() => { for (const timer of timers) nativeClearTimeout(timer); });
  let rejected = false;
  const pending = files.open().catch(error => { rejected = true; assert.match(error.message, /SSH 会话已断开/); });
  files.close();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(rejected, true, 'Closing a session must not leave startup waiting for the timeout');
  await pending;
  let closed = false;
  const channel = new EventEmitter(); channel.end = () => { closed = true; };
  reply(null, channel);
  assert.equal(closed, true); assert.equal(timers.size, 0); assert.equal(files.channel, null);
});

for (const direction of ['upload', 'download']) test(`${direction} cancellation during a server disconnect preserves originals and reports remaining partial data`, { timeout: 20000 }, async context => {
  const { server, local, files, updates, completed, connect } = await setup(context, {
    slowReadMs: 3, beforeWrite: async () => new Promise(resolve => setTimeout(resolve, 5))
  });
  const sourceRoot = direction === 'upload' ? local : server.home;
  const targetRoot = direction === 'upload' ? server.home : local;
  const name = 'cancel-disconnect.bin';
  await fs.writeFile(path.join(sourceRoot, name), crypto.randomBytes(4 * 1024 * 1024));
  await fs.writeFile(path.join(targetRoot, name), 'original destination');
  const start = async connection => {
    const run = options => direction === 'upload' ? connection.files.upload(path.join(local, name), '/home', options) : connection.files.downloadTo(path.posix.join('/home', name), local, options);
    const confirmation = await run({ collision: 'ask' });
    return run({ collision: 'replace', conflictToken: confirmation.conflict.token });
  };
  const first = await start({ files }); const done = completed(first);
  await progress(updates, first); files.cancel(first.transferId); server.disconnectClients();
  const result = await done;
  assert.equal(await fs.readFile(path.join(targetRoot, name), 'utf8'), 'original destination');
  if (direction === 'download') {
    assert.equal(result.state, 'canceled', result.error); assert.equal(result.resumable, false);
    assert.equal((await fs.readdir(targetRoot)).some(name => name.endsWith('.part')), false);
  } else {
    assert.equal(result.state, 'failed'); assert.match(result.error, /临时内容未清理/);
    const partial = (await fs.readdir(targetRoot)).find(name => name.endsWith('.part'));
    assert.ok(partial); assert.ok(result.error.includes(path.posix.join('/home', partial)));
    const next = await connect();
    const resumed = await start(next); const finished = next.completed(resumed);
    await progress(next.updates, resumed); next.files.cancel(resumed.transferId);
    const canceled = await finished;
    assert.equal(canceled.state, 'canceled', canceled.error);
    assert.equal((await fs.readdir(targetRoot)).some(name => name.endsWith('.part')), false);
    assert.equal(await fs.readFile(path.join(targetRoot, name), 'utf8'), 'original destination');
  }
});
