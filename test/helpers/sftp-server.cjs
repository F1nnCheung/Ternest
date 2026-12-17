const { Server, utils } = require('ssh2');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');

async function startSftpServer({ slowReadMs = 0, beforeRead, beforeWrite, beforeList, beforeRemove, beforeRequest, interactiveShell, binaryShell = false, onShellOutput, execCommands = false, execPath } = {}) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ternest-sftp-server-')));
  const home = path.join(root, 'home');
  await fs.mkdir(home);
  const hostKey = crypto.generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs1', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } }).privateKey;
  const clients = new Set();
  const terminals = new Set();
  const executions = new Set();
  const openHandles = new Set();
  let authentications = 0;
  let available = true;
  const shellInputs = [];
  const shells = new Set();
  const status = utils.sftp.STATUS_CODE;
  const stats = attributes => ({ mode: attributes.mode, uid: attributes.uid, gid: attributes.gid, size: attributes.size, atime: Math.floor(attributes.atimeMs / 1000), mtime: Math.floor(attributes.mtimeMs / 1000) });
  const local = remote => {
    if (interactiveShell || execCommands) {
      const resolved = path.resolve(home, remote);
      if (resolved !== root && !resolved.startsWith(root + path.sep)) throw Object.assign(new Error('Outside test root'), { code: 'EACCES' });
      return resolved;
    }
    const resolved = path.posix.resolve('/home', remote);
    return path.join(root, ...resolved.split('/').filter(Boolean));
  };
  const server = new Server({ hostKeys: [hostKey] }, client => {
    if (!available) { client.on('error', () => {}); client._sock.destroy(); return; }
    clients.add(client);
    client.on('error', () => {});
    client.on('close', () => clients.delete(client));
    client.on('authentication', context => {
      if (context.method === 'password' && context.username === 'tester' && context.password === 'sftp-test-password') { authentications++; context.accept(); } else context.reject();
    });
    client.on('ready', () => client.on('session', accept => {
      const session = accept();
      session.on('pty', acceptPty => acceptPty());
      session.on('window-change', acceptChange => acceptChange?.());
      if (interactiveShell || execCommands) session.on('exec', (acceptExec, rejectExec, info) => {
        if (info.command === 'printf \'%s\' "$SHELL"') {
          const channel = acceptExec(); channel.write(interactiveShell || '/bin/sh'); channel.exit(0); channel.end(); return;
        }
        if (!execCommands) return rejectExec();
        const channel = acceptExec();
        const child = require('node:child_process').spawn('/bin/sh', ['-c', info.command], { cwd: home, env: { ...process.env, ...(execPath ? { PATH: execPath } : {}) }, stdio: ['pipe', 'pipe', 'pipe'] });
        executions.add(child);
        channel.pipe(child.stdin); child.stdin.on('error', () => {});
        child.stdout.on('data', data => channel.write(data)); child.stderr.on('data', data => channel.stderr.write(data));
        child.on('close', code => { executions.delete(child); channel.exit(code ?? 1); channel.end(); });
        channel.on('close', () => { if (executions.has(child)) child.kill(); });
        session.on('signal', (acceptSignal, _rejectSignal, infoSignal) => { acceptSignal?.(); child.kill(infoSignal.name === 'TERM' ? 'SIGTERM' : 'SIGKILL'); });
      });
      session.on('shell', acceptShell => {
        const channel = acceptShell();
        shells.add(channel); channel.once('close', () => shells.delete(channel));
        channel.on('data', data => shellInputs.push(data.toString()));
        if (!interactiveShell) { channel.write('SFTP_TEST_SHELL\r\n'); return; }
        const terminal = require('node-pty').spawn(interactiveShell, ['--noprofile', '--norc', '-i'], { ...(binaryShell ? { encoding: null } : {}), name: 'xterm-256color', cols: 100, rows: 30, cwd: home, env: { ...process.env, SHELL: interactiveShell, TERM: 'xterm-256color', HISTFILE: '/dev/null', PS1: 'TERNEST_TEST> ' } });
        terminals.add(terminal);
        terminal.onData(data => { onShellOutput?.(data); channel.write(data); });
        terminal.onExit(({ exitCode }) => { terminals.delete(terminal); channel.exit(exitCode || 0); channel.end(); });
        channel.on('data', data => terminal.write(binaryShell ? data : data.toString()));
        channel.on('close', () => { if (terminals.delete(terminal)) terminal.kill(); });
        channel.on('error', () => {});
      });
      session.on('sftp', acceptSftp => {
        const stream = acceptSftp();
        const handles = new Map();
        let nextHandle = 0;
        const allocate = value => { const buffer = Buffer.alloc(4); buffer.writeUInt32BE(++nextHandle); handles.set(nextHandle, value); return buffer; };
        const handle = buffer => {
          if (buffer.length !== 4 || !handles.has(buffer.readUInt32BE())) throw Object.assign(new Error('Invalid handle'), { code: 'EBADF' });
          return handles.get(buffer.readUInt32BE());
        };
        const operation = (event, callback) => stream.on(event, (requestId, ...args) => {
          Promise.resolve().then(async () => { if (beforeRequest) await beforeRequest(event, args); return callback(requestId, ...args); }).catch(error => {
            stream.status(requestId, error.code === 'ENOENT' ? status.NO_SUCH_FILE : error.code === 'EACCES' ? status.PERMISSION_DENIED : status.FAILURE, error.message);
          });
        });
        operation('REALPATH', async (requestId, remote) => {
          const canonical = interactiveShell || execCommands ? remote : path.posix.resolve('/home', remote);
          const resolved = await fs.realpath(local(canonical));
          if (resolved !== root && !resolved.startsWith(root + path.sep)) throw Object.assign(new Error('Outside test root'), { code: 'EACCES' });
          stream.name(requestId, [{ filename: interactiveShell || execCommands ? resolved : '/' + path.relative(root, resolved).split(path.sep).join('/'), attrs: {} }]);
        });
        operation('STAT', async (requestId, remote) => stream.attrs(requestId, stats(await fs.stat(local(remote)))));
        operation('LSTAT', async (requestId, remote) => stream.attrs(requestId, stats(await fs.lstat(local(remote)))));
        operation('OPENDIR', async (requestId, remote) => { if (beforeList) await beforeList(remote); await fs.readdir(local(remote)); stream.handle(requestId, allocate({ directory: local(remote), read: false })); });
        operation('READDIR', async (requestId, buffer) => {
          const directory = handle(buffer);
          if (directory.read) return stream.status(requestId, status.EOF);
          directory.read = true;
          const names = await fs.readdir(directory.directory);
          if (!names.length) return stream.status(requestId, status.EOF);
          stream.name(requestId, await Promise.all(names.map(async name => ({ filename: name, longname: name, attrs: stats(await fs.lstat(path.join(directory.directory, name))) }))));
        });
        operation('OPEN', async (requestId, remote, flags, attrs) => {
          if (remote.includes('/forbidden')) throw Object.assign(new Error('Permission denied'), { code: 'EACCES' });
          const file = await fs.open(local(remote), utils.sftp.flagsToString(flags), attrs.mode || 0o600);
          openHandles.add(file);
          stream.handle(requestId, allocate({ file, remote }));
        });
        operation('FSTAT', async (requestId, buffer) => stream.attrs(requestId, stats(await handle(buffer).file.stat())));
        operation('FSETSTAT', async (requestId, buffer, attrs) => { if (attrs.size !== undefined) await handle(buffer).file.truncate(attrs.size); stream.status(requestId, status.OK); });
        operation('READ', async (requestId, buffer, offset, length) => {
          const file = handle(buffer).file;
          if (beforeRead) await beforeRead(handle(buffer).remote, offset, length);
          if (slowReadMs) await new Promise(resolve => setTimeout(resolve, slowReadMs));
          const data = Buffer.alloc(Math.min(length, 65536));
          const { bytesRead } = await file.read(data, 0, data.length, offset);
          if (bytesRead) stream.data(requestId, data.subarray(0, bytesRead)); else stream.status(requestId, status.EOF);
        });
        operation('WRITE', async (requestId, buffer, offset, data) => { if (beforeWrite) await beforeWrite(handle(buffer).remote, offset, data.length); await handle(buffer).file.write(data, 0, data.length, offset); stream.status(requestId, status.OK); });
        operation('CLOSE', async (requestId, buffer) => {
          const value = handle(buffer);
          if (value.file) { await value.file.close(); openHandles.delete(value.file); }
          handles.delete(buffer.readUInt32BE()); stream.status(requestId, status.OK);
        });
        operation('MKDIR', async (requestId, remote, attrs) => { await fs.mkdir(local(remote), { mode: attrs.mode || 0o755 }); stream.status(requestId, status.OK); });
        operation('RMDIR', async (requestId, remote) => { if (beforeRemove) await beforeRemove(remote, 'rmdir'); await fs.rmdir(local(remote)); stream.status(requestId, status.OK); });
        operation('REMOVE', async (requestId, remote) => { if (beforeRemove) await beforeRemove(remote, 'unlink'); await fs.unlink(local(remote)); stream.status(requestId, status.OK); });
        operation('RENAME', async (requestId, source, target) => { await fs.rename(local(source), local(target)); stream.status(requestId, status.OK); });
        stream.on('error', () => {});
        stream.on('close', () => { for (const value of handles.values()) if (value.file) { openHandles.delete(value.file); value.file.close().catch(() => {}); } handles.clear(); });
      });
    }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return { root, home, port: server.address().port, authentications: () => authentications,
    shellInputs,
    exitShells() { for (const channel of shells) { channel.exit(0); channel.end(); } },
    setAvailable(value) { available = value; if (!value) for (const client of clients) client._sock?.destroy(); },
    disconnectClients() { for (const client of clients) client._sock?.destroy(); },
    async close() {
    for (const terminal of terminals) terminal.kill(); terminals.clear();
    for (const child of executions) child.kill(); executions.clear();
    for (const client of clients) client._sock?.destroy();
    await new Promise(resolve => server.close(resolve));
    for (const file of openHandles) await file.close().catch(() => {});
    await fs.rm(root, { recursive: true, force: true });
  } };
}

module.exports = { startSftpServer };
