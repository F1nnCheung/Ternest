const fs = require('node:fs/promises');
const path = require('node:path');
const net = require('node:net');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');

function windowsEnginePaths(protocol, environment = process.env) {
  if (!['ovpn', 'wireguard'].includes(protocol)) throw new Error('VPN 协议不支持');
  const roots = [...new Set([environment.ProgramW6432, environment.ProgramFiles, environment['ProgramFiles(x86)'], 'C:\\Program Files'].filter(value => value && path.win32.isAbsolute(value)))];
  const relative = protocol === 'wireguard' ? ['WireGuard', 'wireguard.exe'] : ['OpenVPN', 'bin', 'openvpn.exe'];
  return roots.map(root => path.win32.join(root, ...relative));
}

async function windowsVpnRuntime(protocol, { environment = process.env, accessible = async filename => { await fs.access(filename); return (await fs.stat(filename)).isFile(); } } = {}) {
  const candidates = windowsEnginePaths(protocol, environment);
  let executable = '';
  for (const candidate of candidates) {
    try { if (await accessible(candidate)) { executable = candidate; break; } } catch {}
  }
  return { platform: 'win32', supported: true, available: Boolean(executable), executable, missing: executable ? [] : [protocol === 'wireguard' ? 'wireguard.exe' : 'openvpn.exe'] };
}

function powershellPath(environment = process.env) {
  return path.win32.join(environment.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
}

function powershellLiteral(value) { return `'${String(value).replace(/'/g, "''")}'`; }

function launchWindowsHelper({ port, token, helper, environment = process.env, spawnProcess = spawn }) {
  const executable = powershellPath(environment);
  const command = `& ${powershellLiteral(helper)} -Port ${port} -Token ${powershellLiteral(token)}`;
  const encoded = Buffer.from(command, 'utf16le').toString('base64');
  const bootstrap = `$ErrorActionPreference = 'Stop'; try { $process = Start-Process -FilePath ${powershellLiteral(executable)} -ArgumentList '-NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand ${encoded}' -Verb RunAs -WindowStyle Hidden -PassThru -Wait; exit $process.ExitCode } catch { exit 1223 }`;
  return spawnProcess(executable, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(bootstrap, 'utf16le').toString('base64')], { windowsHide: true, stdio: 'ignore', env: { SystemRoot: environment.SystemRoot || 'C:\\Windows', ProgramFiles: environment.ProgramFiles, ProgramW6432: environment.ProgramW6432, 'ProgramFiles(x86)': environment['ProgramFiles(x86)'], TEMP: environment.TEMP, TMP: environment.TMP } });
}

class WindowsVpnSession {
  constructor({ launch = launchWindowsHelper, startupTimeout = 120000, shutdownTimeout = 15000, helper = path.join(__dirname, 'windows-vpn-session.ps1').replace(/([\\/])app\.asar([\\/])/, '$1app.asar.unpacked$2') } = {}) {
    Object.assign(this, { launch, startupTimeout, shutdownTimeout, helper });
    this.dataListeners = []; this.exitListeners = []; this.pendingOutput = [];
    this.inputBuffer = ''; this.pendingInputs = []; this.closed = false; this.stopping = false;
  }
  emit(data) {
    if (!this.dataListeners.length) this.pendingOutput.push(data);
    for (const listener of this.dataListeners) listener(data);
  }
  onData(listener) { this.dataListeners.push(listener); for (const data of this.pendingOutput.splice(0)) listener(data); }
  onExit(listener) { this.exitListeners.push(listener); if (this.exitResult) listener(this.exitResult); }
  resize() {}
  clearCredentials() { this.credentials = {}; this.inputBuffer = ''; }
  send(message) { if (this.socket?.writable) this.socket.write(`${JSON.stringify(message)}\n`); }
  finish(exitCode) {
    if (this.closed) return;
    this.closed = true; clearTimeout(this.timer); clearTimeout(this.stopTimer);
    this.server?.close(); this.socket?.destroy();
    this.inputBuffer = ''; this.pendingInputs = [];
    this.credentials = {};
    this.exitResult = { exitCode };
    for (const listener of this.exitListeners) listener(this.exitResult);
  }
  async start({ runtime, profile, marker, credentials = {} }) {
    this.marker = marker;
    this.protocol = profile.protocol;
    this.credentials = { ...credentials };
    const token = crypto.randomBytes(32).toString('hex');
    this.server = net.createServer(socket => {
      socket.setTimeout(5000, () => socket.destroy());
      const authenticationTimer = setTimeout(() => { if (!authenticated) socket.destroy(); }, 5000);
      let authenticated = false;
      let buffer = '';
      socket.setEncoding('utf8');
      socket.on('data', data => {
        buffer += data;
        if (Buffer.byteLength(buffer) > 2 * 1024 * 1024) { socket.destroy(); return; }
        while (buffer.includes('\n')) {
          const offset = buffer.indexOf('\n');
          const line = buffer.slice(0, offset); buffer = buffer.slice(offset + 1);
          let message;
          try { message = JSON.parse(line); } catch { socket.destroy(); return; }
          if (!message || typeof message !== 'object' || Array.isArray(message)) { socket.destroy(); return; }
          if (!authenticated) {
            if (this.socket || message.type !== 'hello' || typeof message.token !== 'string' || !/^[a-f0-9]{64}$/.test(message.token) || !crypto.timingSafeEqual(Buffer.from(message.token), Buffer.from(token))) { socket.destroy(); return; }
            authenticated = true; clearTimeout(authenticationTimer); this.socket = socket; socket.setTimeout(0); this.server.close();
            clearTimeout(this.timer);
            if (this.stopping) this.send({ type: 'stop' });
            else this.send({ type: 'start', protocol: profile.protocol, executable: runtime.executable, config: profile.config });
            continue;
          }
          this.message(message);
        }
      });
      socket.on('error', () => {});
      socket.on('close', () => {
        clearTimeout(authenticationTimer);
        if (authenticated && !this.closed) {
          this.emit('\r\nWindows VPN helper connection lost; waiting for cleanup.\r\n');
          this.emit(`${this.marker}_CLEANUP_FAILED\r\n`);
        }
      });
    });
    await new Promise((resolve, reject) => { this.server.once('error', reject); this.server.listen(0, '127.0.0.1', resolve); });
    this.server.on('error', () => { this.emit('Windows VPN control listener failed.\r\n'); if (!this.socket) this.finish(1); });
    const port = this.server.address().port;
    this.emit('Windows UAC authorization required.\r\n');
    try {
      this.child = this.launch({ port, token, helper: this.helper });
      this.child.once('error', () => { this.emit('Windows VPN helper failed to start.\r\n'); this.finish(1); });
      this.child.once('exit', code => {
        if (this.closed) return;
        if (this.socket) {
          this.emit('Windows VPN helper exited before cleanup was confirmed.\r\n');
          this.emit(`${this.marker}_CLEANUP_FAILED\r\n`);
        } else { this.emit(code === 1223 ? 'Windows administrator authorization was canceled.\r\n' : 'Windows VPN helper failed to start.\r\n'); this.finish(1); }
      });
      this.timer = setTimeout(() => {
        if (!this.socket) { this.emit('Windows administrator authorization timed out.\r\n'); this.finish(1); }
      }, this.startupTimeout);
      return this;
    } catch (error) { this.finish(1); throw error; }
  }
  message(message) {
    if (message.type === 'output' && typeof message.data === 'string') { if (message.data.includes('AUTH_FAILED')) this.credentials = {}; this.emit(message.data.slice(0, 65536)); }
    if (message.type === 'ready') this.emit(this.protocol === 'wireguard' ? `${this.marker}_READY\r\n` : 'Initialization Sequence Completed\r\n');
    if (message.type === 'connecting') this.emit('SIGUSR1 reconnecting\r\n');
    if (message.type === 'cleanup-failed') this.emit(`Windows VPN cleanup failed; retry disconnecting.\r\n${this.marker}_CLEANUP_FAILED\r\n`);
    if (message.type === 'prompt' && ['username', 'password'].includes(message.kind) && /^[A-Za-z][A-Za-z0-9 -]{0,63}$/.test(message.realm)) {
      if (message.realm === 'Auth' && this.credentials[message.kind]) {
        this.send({ type: 'credential', kind: message.kind, realm: message.realm, value: this.credentials[message.kind] });
        return;
      }
      if (this.pendingInputs.length >= 8) { this.write('\x03'); return; }
      this.pendingInputs.push({ kind: message.kind, realm: message.realm });
      if (this.pendingInputs.length === 1) this.showPrompt();
    }
    if (message.type === 'exit' && typeof message.ok === 'boolean') this.finish(message.ok ? 0 : 1);
  }
  showPrompt() {
    const prompt = this.pendingInputs[0];
    if (prompt) this.emit(`${prompt.realm} ${prompt.kind}: `);
  }
  write(data) {
    if (this.closed) return;
    for (const character of data) {
      if (character === '\x03') {
        this.stopping = true; this.inputBuffer = ''; this.pendingInputs = []; this.send({ type: 'stop' });
        clearTimeout(this.stopTimer);
        this.stopTimer = setTimeout(() => { if (!this.closed) this.emit(`${this.marker}_CLEANUP_FAILED\r\n`); }, this.shutdownTimeout);
      } else if (this.pendingInputs.length && (character === '\r' || character === '\n')) {
        const prompt = this.pendingInputs.shift();
        this.send({ type: 'credential', ...prompt, value: this.inputBuffer });
        this.inputBuffer = ''; this.emit('\r\n'); this.showPrompt();
      } else if (character === '\x7f' || character === '\b') this.inputBuffer = this.inputBuffer.slice(0, -1);
      else if (this.pendingInputs.length && !/[\x00-\x1f\x7f]/.test(character) && this.inputBuffer.length < 4096) this.inputBuffer += character;
    }
  }
}

async function startWindowsVpn(options) {
  const session = new WindowsVpnSession();
  return session.start(options);
}

module.exports = { windowsEnginePaths, windowsVpnRuntime, powershellPath, launchWindowsHelper, WindowsVpnSession, startWindowsVpn };
