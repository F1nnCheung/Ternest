const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');

const supervisor = path.resolve('lib/openvpn-session.sh');

test('OpenVPN supervisor stops an engine ignoring terminal Ctrl+C and waits for its cleanup', { skip: process.platform === 'win32', timeout: 10000 }, async context => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ternest-ovpn-stop-'));
  const engine = path.join(root, 'engine'); const config = path.join(root, 'config'); const stop = path.join(root, 'stop-request');
  await fs.writeFile(engine, `#!${process.execPath}\nconst fs = require('node:fs');
const config = process.argv[process.argv.indexOf('--config') + 1];
fs.writeFileSync(config + '.running', String(process.pid));
process.on('SIGTERM', () => {
  process.stdout.write('CLEANING\\n');
  setTimeout(() => { fs.unlinkSync(config + '.running'); fs.writeFileSync(config + '.cleaned', 'done'); process.exit(0); }, 300);
});
process.stdin.on('data', () => {}); process.stdin.resume();
process.stdout.write('Enter Auth Username: ');
setInterval(() => {}, 1000);\n`, { mode: 0o700 });
  const child = spawn('/bin/sh', [supervisor, engine, config, stop, 'TEST_MARKER'], { stdio: ['pipe', 'pipe', 'pipe'] });
  let output = ''; child.stdout.on('data', chunk => { output += chunk; }); child.stderr.on('data', chunk => { output += chunk; });
  const exited = new Promise((resolve, reject) => { child.once('error', reject); child.once('exit', resolve); });
  context.after(async () => {
    if (child.exitCode === null) {
      try { process.kill(Number(await fs.readFile(config + '.running', 'utf8')), 'SIGTERM'); } catch {}
      child.kill('SIGTERM'); await exited;
    }
    await fs.rm(root, { recursive: true, force: true });
  });
  async function waitFor(text) {
    const deadline = Date.now() + 3000;
    while (!output.includes(text)) { if (Date.now() > deadline) throw new Error('Missing output: ' + text + output); await new Promise(resolve => setTimeout(resolve, 10)); }
  }
  await waitFor('Enter Auth Username: ');
  child.stdin.write('\x03'); await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(child.exitCode, null);
  await fs.writeFile(stop, '', { mode: 0o600 });
  await waitFor('CLEANING');
  assert.equal(child.exitCode, null);
  await fs.access(config + '.running');
  assert.equal(await exited, 0);
  assert.equal(await fs.readFile(config + '.cleaned', 'utf8'), 'done');
  await assert.rejects(fs.access(config + '.running'));
});

test('OpenVPN supervisor honors cancellation before engine startup', { skip: process.platform === 'win32', timeout: 5000 }, async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ternest-ovpn-no-start-'));
  try {
    const stop = path.join(root, 'stop'); await fs.writeFile(stop, '');
    const child = spawn('/bin/sh', [supervisor, '/engine-must-not-start', '/config', stop, 'TEST_MARKER']);
    assert.equal(await new Promise(resolve => child.once('exit', resolve)), 0);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});
