const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { ShellWorkspace, shellBootstrap } = require('../lib/shell-workspace.cjs');

const prompt = (workspace, directory) => `${workspace.prefix}prompt;${Buffer.from(directory).toString('base64')}\x07`;
test('directory protocol handles split frames, paths, busy input, deferred writes and locking', () => {
  const writes = [];
  const updates = [];
  let unlocked = true;
  const workspace = new ShellWorkspace({ shell: '/bin/bash', write: data => writes.push(data), notify: value => updates.push(value), canWrite: () => unlocked });
  const message = prompt(workspace, '/tmp/中文 a');
  assert.equal(workspace.feed('bootstrap echo' + message.slice(0, 5)), '');
  assert.equal(workspace.feed(message.slice(5) + '$ '), '$ ');
  assert.equal(workspace.path, '/tmp/中文 a');
  workspace.input();
  assert.equal(workspace.changeDirectory("/tmp/a'$(touch marker);b").pending, true);
  assert.equal(writes.length, 0);
  unlocked = false;
  workspace.feed(prompt(workspace, '/tmp/elsewhere'));
  assert.equal(writes.length, 0);
  unlocked = true; workspace.resume();
  assert.deepEqual(writes, [" cd -- '/tmp/a'\\''$(touch marker);b'\r"]);
  assert.equal(workspace.path, '/tmp/elsewhere');
  workspace.feed(prompt(workspace, "/tmp/a'$(touch marker);b"));
  assert.equal(workspace.path, "/tmp/a'$(touch marker);b");
  assert.throws(() => workspace.changeDirectory('/tmp/one\ntwo'), /路径/);
  assert.throws(() => workspace.changeDirectory('/tmp/\x1b[2J'), /路径/);
  assert.throws(() => workspace.changeDirectory('relative'), /路径/);
  assert.equal(workspace.feed('normal output'), 'normal output');
  assert.equal(updates.length, 3);
  const unsupported = new ShellWorkspace({ shell: '/bin/sh', write() {}, notify() {} });
  assert.equal(unsupported.feed('plain shell'), 'plain shell');
  assert.throws(() => unsupported.changeDirectory('/tmp'), /Shell/);
});

for (const configuration of [{ shell: '/bin/bash', args: ['--noprofile', '--norc', '-i'] }, { shell: '/bin/zsh', args: ['-f', '-i'] }]) {
  test(`real ${configuration.shell} reports cd, failed cd and safely quoted SFTP changes`, { skip: process.platform === 'win32', timeout: 15000 }, async () => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ternest-shell-')));
    const target = path.join(root, "中文 a'$(touch INJECTED);b");
    await fs.mkdir(target);
    const shell = spawn(configuration.shell, configuration.args, { cwd: root, env: { ...process.env, TERM: 'xterm-256color', HISTFILE: '/dev/null', PS1: '$ ', ZDOTDIR: root } });
    let output = '';
    const workspace = new ShellWorkspace({ shell: configuration.shell, write: data => shell.stdin.write(data.replaceAll('\r', '\n')), notify() {} });
    const receive = data => { output += workspace.feed(data.toString()); };
    shell.stdout.on('data', receive); shell.stderr.on('data', receive);
    const waitFor = async condition => {
      const deadline = Date.now() + 10000;
      while (!condition()) {
        if (Date.now() > deadline) throw new Error('Shell timed out: ' + output);
        await new Promise(resolve => setTimeout(resolve, 10));
      }
    };
    try {
      shell.stdin.write(workspace.bootstrap.replaceAll('\r', '\n'));
      await waitFor(() => workspace.ready && workspace.path === root);
      workspace.changeDirectory(target);
      await waitFor(() => workspace.ready && workspace.path === target);
      await assert.rejects(fs.access(path.join(root, 'INJECTED')));
      workspace.input(); shell.stdin.write('cd ..\n');
      await waitFor(() => workspace.ready && workspace.path === root);
      workspace.input(); shell.stdin.write('cd /ternest-missing-directory\n');
      await waitFor(() => workspace.ready);
      assert.equal(workspace.path, root);
      workspace.input(); shell.stdin.write('sleep 0.2\n');
      workspace.changeDirectory(target);
      assert.equal(workspace.pending, target);
      await waitFor(() => workspace.ready && workspace.path === target);
      assert.equal(shellBootstrap('/bin/sh', 'token'), '');
    } finally { shell.kill('SIGKILL'); await new Promise(resolve => shell.once('close', resolve)); await fs.rm(root, { recursive: true, force: true }); }
  });
}
