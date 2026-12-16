const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { TerminalZmodem } = require('../lib/terminal-zmodem.cjs');
const { Header } = require('zmodem.js/src/zheader');

const lrz = process.env.TERNEST_TEST_RZ || path.resolve('.tools/lrzsz-0.12.20/src/lrz');
const lsz = process.env.TERNEST_TEST_SZ || path.resolve('.tools/lrzsz-0.12.20/src/lsz');
const native = fsSync.existsSync(lrz) && fsSync.existsSync(lsz);

test('ZMODEM passes ordinary UTF-8 output unchanged and denies negotiation while locked', () => {
  const text = []; const sent = [];
  const terminal = new TerminalZmodem({ toTerminal: bytes => text.push(bytes), write: bytes => sent.push(bytes), canTransfer: () => false });
  const bytes = Buffer.from('中文\r\n🌏\x1b[31mtest');
  for (const byte of bytes) terminal.feed(Buffer.from([byte]));
  assert.deepEqual(Buffer.concat(text), bytes);
  terminal.feed(Buffer.from(Header.build('ZRQINIT').to_hex()));
  assert.equal(terminal.active, false);
  terminal.close();
});

test('canceling selection ends ZMODEM and publishes canceled operation history', async () => {
  const updates = [];
  const terminal = new TerminalZmodem({ toTerminal() {}, write() {}, chooseDownload: async () => null, notify: update => updates.push(update) });
  terminal.feed(Buffer.from(Header.build('ZRQINIT').to_hex()));
  const operation = terminal.operation;
  await operation.done;
  assert.equal(terminal.active, false);
  assert.equal(updates.at(-1).state, 'canceled');
  assert.equal(updates.at(-1).protocol, 'zmodem');
});

test('locking or closing during file selection cancels without accepting later selections', async () => {
  for (const close of [false, true]) {
    let choose;
    const updates = [];
    const terminal = new TerminalZmodem({ toTerminal() {}, write() {}, chooseDownload: () => new Promise(resolve => { choose = resolve; }), notify: update => updates.push(update) });
    terminal.feed(Buffer.from(Header.build('ZRQINIT').to_hex()));
    const operation = terminal.operation;
    await Promise.resolve();
    if (close) terminal.close(); else terminal.cancel();
    choose('/unused-late-selection');
    await operation.done;
    assert.equal(updates.at(-1).state, 'canceled'); assert.equal(terminal.active, false);
  }
});

test('ZMODEM refuses traversal names, special files and invalid or oversized receive metadata', async () => {
  const terminal = new TerminalZmodem({ toTerminal() {}, write() {} });
  const op = { controller: new AbortController() };
  terminal.operation = op;
  for (const details of [
    { name: '../outside', size: 1 }, { name: '/absolute', size: 1 }, { name: 'bad\\name', size: 1 },
    { name: 'NUL.txt', size: 1 }, { name: 'file', size: -1 }, { name: 'file', size: null },
    { name: 'file', size: 0x100000000 }, { name: 'symlink', size: 1, mode: 0o120777 }
  ]) await assert.rejects(terminal.receiveFile(op, { get_details: () => details }));
  terminal.operation = null; terminal.close();
});

test('ZMODEM receive failure leaves no final file or temporary data', async context => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ternest-zmodem-reject-'));
  context.after(() => fs.rm(root, { recursive: true, force: true }));
  const terminal = new TerminalZmodem({ toTerminal() {}, write() {} });
  const op = { controller: new AbortController(), directory: root, files: 1, bytes: 0, total: 0, completedFiles: 0 };
  terminal.operation = op;
  await assert.rejects(terminal.receiveFile(op, { get_details: () => ({ name: 'incomplete.bin', size: 10 }), accept: async ({ on_input }) => { on_input([1, 2, 3]); } }), /大小不匹配/);
  assert.deepEqual(await fs.readdir(root), []);
  terminal.operation = null; terminal.close();
});

for (const direction of ['upload', 'download']) {
  test(`real lrzsz ${direction} preserves binary bytes, empty files and collision copies`, { timeout: 30000, skip: !native }, async context => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ternest-zmodem-'));
    const local = path.join(root, 'local'), remote = path.join(root, 'remote');
    await fs.mkdir(local); await fs.mkdir(remote);
    const bytes = crypto.randomBytes(256 * 1024 + 31);
    const source = direction === 'upload' ? local : remote;
    const destination = direction === 'upload' ? remote : local;
    await fs.writeFile(path.join(source, 'binary.bin'), bytes);
    await fs.writeFile(path.join(source, 'empty'), '');
    if (direction === 'download') await fs.writeFile(path.join(destination, 'binary.bin'), 'existing must stay');
    let child;
    const updates = []; const output = [];
    const terminal = new TerminalZmodem({
      write: data => new Promise((resolve, reject) => child.stdin.write(data, error => error ? reject(error) : resolve())),
      toTerminal: bytes => output.push(bytes), chooseUpload: async () => [path.join(local, 'binary.bin'), path.join(local, 'empty')],
      chooseDownload: async () => local, notify: update => updates.push(update), pause: () => child.stdout.pause(), resume: () => child.stdout.resume()
    });
    context.after(async () => { terminal.close(); child?.kill(); await fs.rm(root, { recursive: true, force: true }); });
    child = spawn(direction === 'upload' ? lrz : lsz, direction === 'upload' ? [] : ['binary.bin', 'empty'], { cwd: remote, stdio: ['pipe', 'pipe', 'pipe'] });
    child.stdin.on('error', () => {});
    child.stdout.on('data', data => terminal.feed(data));
    let stderr = ''; child.stderr.on('data', data => { stderr += data; });
    const code = await new Promise((resolve, reject) => { child.once('error', reject); child.once('exit', resolve); });
    if (terminal.operation) await terminal.operation.done;
    assert.equal(code, 0, stderr);
    assert.equal(updates.at(-1).state, 'completed', JSON.stringify(updates.at(-1)));
    assert.equal(updates.at(-1).completedFiles, 2);
    assert.equal(updates.at(-1).bytes, bytes.length);
    assert.deepEqual(await fs.readFile(path.join(destination, direction === 'download' ? 'binary (2).bin' : 'binary.bin')), bytes);
    assert.equal((await fs.stat(path.join(destination, 'empty'))).size, 0);
    if (direction === 'download') assert.equal(await fs.readFile(path.join(local, 'binary.bin'), 'utf8'), 'existing must stay');
    assert.equal((await fs.readdir(destination)).some(name => name.endsWith('.part')), false);
    assert.ok(updates.some(update => update.state === 'running' && update.bytes > 0));
  });
}
