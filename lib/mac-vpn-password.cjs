const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const net = require('node:net');

class MacPasswordVpnSession {
  constructor({ spawn = (...args) => require('node-pty').spawn(...args) } = {}) {
    this.spawn = spawn;
    this.dataListeners = []; this.exitListeners = []; this.pendingOutput = [];
    this.prompt = `TERNEST_AUTH_${crypto.randomBytes(16).toString('hex')}: `;
    this.buffer = ''; this.authorization = null;
  }
  emit(data) { if (!this.dataListeners.length) this.pendingOutput.push(data); for (const listener of this.dataListeners) listener(data); }
  onData(listener) { this.dataListeners.push(listener); for (const data of this.pendingOutput.splice(0)) listener(data); }
  onExit(listener) { this.exitListeners.push(listener); if (this.exitResult) listener(this.exitResult); }
  async start({ runtime, profile, marker }) {
    this.marker = marker;
    this.directory = await fs.mkdtemp(path.join(os.tmpdir(), 'ternest-vpn-'));
    try {
      await fs.chmod(this.directory, 0o700);
      const filename = path.join(this.directory, profile.protocol === 'wireguard' ? 'tnwg.conf' : 'client.conf');
      await fs.writeFile(filename, profile.config, { mode: 0o600, flag: 'wx' });
      const supervisor = path.join(__dirname, 'wireguard-session.sh').replace(/([\\/])app\.asar([\\/])/, '$1app.asar.unpacked$2');
      const openvpnSupervisor = path.join(__dirname, 'openvpn-session.sh').replace(/([\\/])app\.asar([\\/])/, '$1app.asar.unpacked$2');
      this.stopFile = profile.protocol === 'ovpn' ? path.join(this.directory, 'stop-request') : null;
      const management = this.stopFile ? await this.listenManagement() : null;
      const command = profile.protocol === 'wireguard' ? ['/usr/bin/env', `PATH=${runtime.searchPath}`, `WG_QUICK_USERSPACE_IMPLEMENTATION=${runtime.userspaceExecutable}`, runtime.shellExecutable, supervisor, runtime.executable, filename, marker] : ['/bin/sh', openvpnSupervisor, runtime.executable, filename, this.stopFile, marker, management];
      this.terminal = this.spawn('/usr/bin/sudo', ['-k', '-p', this.prompt, '--', ...command], { name: 'xterm-256color', cols: 100, rows: 24, cwd: this.directory, env: { PATH: runtime.searchPath || '/usr/bin:/bin:/usr/sbin:/sbin', TERM: 'xterm-256color', LANG: 'en_US.UTF-8' } });
      this.terminal.onData(data => this.output(data));
      this.terminal.onExit(async ({ exitCode }) => {
        this.authorization = null; this.terminal = null;
        this.closeManagement();
        try { await fs.rm(this.directory, { recursive: true, force: true }); }
        catch { this.emit(`\r\n${marker}_CLEANUP_FAILED\r\n`); this.cleanupFailed = true; this.processExitCode = exitCode; return; }
        // OpenVPN exits with 1 when SIGTERM interrupts management credential
        // entry. The supervised engine has exited and run its shutdown path.
        this.finish(this.stopFile && this.stopping && !this.unexpectedManagementExit && exitCode === 1 ? 0 : exitCode);
      });
      return this;
    } catch (error) { this.closeManagement(); await fs.rm(this.directory, { recursive: true, force: true }); throw error; }
  }

  async listenManagement() {
    const socketPath = process.platform === 'win32' ? `\\\\.\\pipe\\ternest-vpn-${crypto.randomUUID()}` : path.join(this.directory, 'management.sock');
    this.managementServer = net.createServer(socket => {
      if (this.management) { socket.destroy(); return; }
      this.management = socket; socket.setEncoding('utf8');
      let buffer = '';
      socket.on('data', data => {
        buffer += data;
        if (buffer.length > 65536) { this.write('\x03'); socket.destroy(); return; }
        let newline;
        while ((newline = buffer.indexOf('\n')) !== -1) {
          const line = buffer.slice(0, newline).trimEnd(); buffer = buffer.slice(newline + 1);
          this.managementLine(line);
        }
      });
      socket.on('error', () => {});
      socket.on('close', () => {
        if (this.management === socket) this.management = null;
        if (this.terminal && !this.stopping) { this.unexpectedManagementExit = true; this.write('\x03'); }
      });
      if (this.stopping) socket.write('signal SIGTERM\n');
    });
    await new Promise((resolve, reject) => { this.managementServer.once('error', reject); this.managementServer.listen(socketPath, resolve); });
    if (process.platform !== 'win32') await fs.chmod(socketPath, 0o600);
    return socketPath;
  }

  managementLine(line) {
    if (this.stopping) return;
    if (line.startsWith('>HOLD:')) { this.management?.write('hold release\n'); return; }
    if (line.startsWith('>PASSWORD:Verification Failed:')) { this.credentialPrompt = null; this.emit('\r\nAUTH_FAILED\r\n'); return; }
    const prompt = line.match(/^>PASSWORD:Need '(Auth|Private Key)' (username\/password|password)/);
    if (!prompt) return;
    this.credentialPrompt = { type: prompt[1], stage: prompt[2] === 'username/password' ? 'username' : 'password', input: '' };
    this.emit(prompt[1] === 'Auth' ? prompt[2] === 'username/password' ? '\r\nEnter Auth Username: ' : '\r\nEnter Auth Password: ' : '\r\nEnter Private Key Password: ');
  }

  managementInput(data) {
    const prompt = this.credentialPrompt;
    if (!prompt || !this.management) return;
    for (const character of data) {
      if (character === '\r' || character === '\n') {
        const value = prompt.input; prompt.input = '';
        const quote = text => '"' + text.replaceAll('\\', '\\\\').replaceAll('"', '\\"') + '"';
        this.management.write(`${prompt.stage} ${quote(prompt.type)} ${quote(value)}\n`);
        if (prompt.stage === 'username') { prompt.stage = 'password'; this.emit('\r\nEnter Auth Password: '); }
        else { this.credentialPrompt = null; this.emit('\r\n'); }
        return;
      }
      if (character === '\x7f' || character === '\b') prompt.input = prompt.input.slice(0, -1);
      else if (!/[\x00-\x1f]/.test(character) && prompt.input.length < 4096) prompt.input += character;
    }
  }

  closeManagement() {
    this.credentialPrompt = null;
    this.management?.destroy(); this.management = null;
    this.managementServer?.close(); this.managementServer = null;
  }
  output(chunk) {
    this.engineOutput = (this.engineOutput || '') + chunk;
    this.engineOutput = this.engineOutput.slice(-512);
    if (this.engineOutput.includes(`${this.marker}_SUPERVISOR_READY`)) this.supervisorReady = true;
    if (this.stopping) { this.emit(chunk.split(this.prompt).join('macOS administrator password: ')); return; }
    this.buffer += chunk;
    while (this.buffer.includes(this.prompt)) {
      this.buffer = this.buffer.replace(this.prompt, 'macOS administrator password: ');
      this.authorization = { token: crypto.randomUUID() };
    }
    let retained = 0;
    for (let length = 1; length < this.prompt.length; length++) if (this.buffer.endsWith(this.prompt.slice(0, length))) retained = length;
    const data = this.buffer.slice(0, this.buffer.length - retained);
    this.buffer = this.buffer.slice(this.buffer.length - retained);
    this.emit(data);
  }
  authorize({ token, password, cancel } = {}) {
    if (!this.authorization || token !== this.authorization.token || !this.terminal) throw new Error('管理员授权请求已失效');
    if (cancel !== true && (typeof password !== 'string' || !password || password.length > 4096 || /[\x00-\x1f\x7f]/.test(password))) throw new Error('请输入有效的本机管理员密码');
    this.authorization = null;
    if (cancel === true) this.authorizationCanceled = true;
    else this.terminal.write(`${password}\r`);
  }
  finish(exitCode) {
    this.directory = ''; this.exitResult = { exitCode: this.authorizationCanceled ? 0 : exitCode };
    for (const listener of this.exitListeners) listener(this.exitResult);
  }
  write(data) {
    if (data === '\x03') {
      const authorizing = Boolean(this.authorization);
      this.authorizationCanceled ||= authorizing; this.authorization = null;
      if (this.cleanupFailed) {
        fs.rm(this.directory, { recursive: true, force: true }).then(() => { this.cleanupFailed = false; this.finish(this.processExitCode); }).catch(() => this.emit('VPN 临时配置清理失败，请重试断开\r\n'));
        return;
      }
      if (this.stopFile && !authorizing) {
        this.stopping = true;
        this.credentialPrompt = null;
        this.management?.write('signal SIGTERM\n');
        this.stopRequest ||= fs.writeFile(this.stopFile, '', { mode: 0o600, flag: 'wx' }).catch(error => {
          if (error.code !== 'EEXIST' && this.terminal) this.emit('VPN 停止请求失败，请重试断开\r\n');
          if (error.code !== 'EEXIST') this.stopRequest = null;
        });
        if (!this.supervisorReady) this.terminal?.write('\x03');
        return;
      }
    }
    if (this.stopping) return;
    if (this.credentialPrompt && !this.authorization) { this.managementInput(data); return; }
    if (!this.authorization) this.terminal?.write(data);
  }
  resize(cols, rows) { this.terminal?.resize(cols, rows); }
}

async function startMacPasswordVpn(options) { return new MacPasswordVpnSession().start(options); }
module.exports = { MacPasswordVpnSession, startMacPasswordVpn };
