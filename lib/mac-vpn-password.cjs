const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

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
    this.directory = await fs.mkdtemp(path.join(os.tmpdir(), 'ternest-vpn-'));
    try {
      await fs.chmod(this.directory, 0o700);
      const filename = path.join(this.directory, profile.protocol === 'wireguard' ? 'tnwg.conf' : 'client.conf');
      await fs.writeFile(filename, profile.config, { mode: 0o600, flag: 'wx' });
      const supervisor = path.join(__dirname, 'wireguard-session.sh').replace(/([\\/])app\.asar([\\/])/, '$1app.asar.unpacked$2');
      const command = profile.protocol === 'wireguard' ? ['/usr/bin/env', `PATH=${runtime.searchPath}`, `WG_QUICK_USERSPACE_IMPLEMENTATION=${runtime.userspaceExecutable}`, runtime.shellExecutable, supervisor, runtime.executable, filename, marker] : [runtime.executable, '--config', filename];
      this.terminal = this.spawn('/usr/bin/sudo', ['-k', '-p', this.prompt, '--', ...command], { name: 'xterm-256color', cols: 100, rows: 24, cwd: this.directory, env: { PATH: runtime.searchPath || '/usr/bin:/bin:/usr/sbin:/sbin', TERM: 'xterm-256color', LANG: 'en_US.UTF-8' } });
      this.terminal.onData(data => this.output(data));
      this.terminal.onExit(async ({ exitCode }) => {
        this.authorization = null; this.terminal = null;
        try { await fs.rm(this.directory, { recursive: true, force: true }); }
        catch { this.emit(`\r\n${marker}_CLEANUP_FAILED\r\n`); this.cleanupFailed = true; this.processExitCode = exitCode; return; }
        this.finish(exitCode);
      });
      return this;
    } catch (error) { await fs.rm(this.directory, { recursive: true, force: true }); throw error; }
  }
  output(chunk) {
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
      this.authorizationCanceled ||= Boolean(this.authorization); this.authorization = null;
      if (this.cleanupFailed) {
        fs.rm(this.directory, { recursive: true, force: true }).then(() => { this.cleanupFailed = false; this.finish(this.processExitCode); }).catch(() => this.emit('VPN 临时配置清理失败，请重试断开\r\n'));
        return;
      }
    }
    if (!this.authorization) this.terminal?.write(data);
  }
  resize(cols, rows) { this.terminal?.resize(cols, rows); }
}

async function startMacPasswordVpn(options) { return new MacPasswordVpnSession().start(options); }
module.exports = { MacPasswordVpnSession, startMacPasswordVpn };
