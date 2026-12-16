const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const net = require('node:net');
const { spawn, execFileSync } = require('node:child_process');
const { once } = require('node:events');
const { Client } = require('ssh2');

async function startOpenSshServer() {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ternest-openssh-')));
  const home = path.join(root, 'remote');
  const clients = new Set();
  let child;
  let startupError;
  let log = '';
  const close = async () => {
    for (const client of clients) client.destroy();
    if (child?.pid && child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit');
      child.kill(); await exited;
    }
    await fs.rm(root, { recursive: true, force: true });
  };
  try {
    await fs.mkdir(home);
    for (const name of ['host', 'client']) execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', path.join(root, name)]);
    const probe = net.createServer();
    await new Promise((resolve, reject) => { probe.once('error', reject); probe.listen(0, '127.0.0.1', resolve); });
    const port = probe.address().port;
    await new Promise(resolve => probe.close(resolve));
    const username = os.userInfo().username;
    const config = [
      `Port ${port}`, 'ListenAddress 127.0.0.1', `HostKey "${root}/host"`, `PidFile "${root}/pid"`,
      `AuthorizedKeysFile "${root}/client.pub"`, 'StrictModes no', 'PasswordAuthentication no',
      'KbdInteractiveAuthentication no', 'PubkeyAuthentication yes', 'UsePAM no', `AllowUsers ${username}`,
      'AllowAgentForwarding no', 'AllowTcpForwarding no', 'X11Forwarding no',
      'Subsystem sftp internal-sftp', 'LogLevel ERROR'
    ].join('\n');
    await fs.writeFile(path.join(root, 'sshd_config'), config, { mode: 0o600 });
    const executable = process.env.TERNEST_TEST_SSHD || '/usr/sbin/sshd';
    child = spawn(executable, ['-D', '-e', '-f', path.join(root, 'sshd_config')]);
    child.on('error', error => { startupError = error; });
    child.stderr.on('data', data => { log = (log + data).slice(-8192); });
    const privateKey = await fs.readFile(path.join(root, 'client'));
    const connection = { host: '127.0.0.1', port, username, privateKey, hostVerifier: () => true, readyTimeout: 3000 };
    const connect = async () => {
      const client = new Client(); clients.add(client);
      client.on('close', () => clients.delete(client));
      try {
        await new Promise((resolve, reject) => client.once('ready', resolve).once('error', reject).connect(connection));
        client.setNoDelay(true); return client;
      } catch (error) { client.destroy(); throw error; }
    };
    const deadline = Date.now() + 10000;
    for (;;) {
      if (startupError || child.exitCode !== null) throw startupError || new Error(`OpenSSH could not start: ${log}`);
      try { const client = await connect(); client.destroy(); break; }
      catch (error) { if (Date.now() >= deadline) throw new Error(`OpenSSH login failed: ${error.message}\n${log}`); }
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    return { root, home, connection, connect, close };
  } catch (error) { await close(); throw error; }
}

module.exports = { startOpenSshServer };
