const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { spawn, execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { StringDecoder } = require('node:string_decoder');

function macHelperPath(resources = process.resourcesPath) {
  return resources ? path.join(resources, '../Library/LoginItems/Ternest VPN.app/Contents/MacOS/TernestVPNBridge') : '';
}

async function macHelperStatus({ platform = process.platform, release = os.release(), helper = macHelperPath(), execute = promisify(execFile), accessible = fs.access } = {}) {
  if (platform !== 'darwin') return { status: 'unsupported' };
  if (Number(release.split('.')[0]) < 22) return { status: 'system-update-required' };
  try { await accessible(helper); } catch { return { status: 'not-packaged' }; }
  try {
    const { stdout } = await execute(helper, ['status'], { timeout: 10000, maxBuffer: 65536, env: { PATH: '/usr/bin:/bin:/usr/sbin:/sbin' } });
    const result = JSON.parse(stdout);
    if (!['signing-required', 'installation-required', 'not-registered', 'enabled', 'approval-required', 'not-found'].includes(result.status)) throw new Error('Invalid helper status');
    return { status: result.status };
  } catch { return { status: 'unavailable' }; }
}

async function manageMacHelper(action, { helper = macHelperPath(), status = macHelperStatus, execute = promisify(execFile) } = {}) {
  if (!['register', 'unregister'].includes(action)) throw new Error('macOS VPN 系统组件操作无效');
  const current = await status();
  if (!['not-registered', 'enabled', 'approval-required'].includes(current.status)) throw new Error('macOS VPN 系统组件需要已签名并公证的正式安装包，请安装到应用程序目录');
  let stdout;
  try { ({ stdout } = await execute(helper, [action], { timeout: 120000, maxBuffer: 65536, env: { PATH: '/usr/bin:/bin:/usr/sbin:/sbin' } })); }
  catch (error) {
    let message = 'macOS VPN 系统组件操作失败';
    try { const result = JSON.parse(error.stdout); if (typeof result.error === 'string') message = result.error; } catch {}
    throw new Error(message);
  }
  const result = JSON.parse(stdout);
  if (result.ok === false) throw new Error(result.error);
  return status();
}

class MacVpnSession {
  constructor({ helper = macHelperPath(), spawnProcess = spawn, timeout = 30000 } = {}) {
    Object.assign(this, { helper, spawnProcess, timeout });
    this.dataListeners = []; this.exitListeners = []; this.pendingOutput = [];
    this.requests = new Map(); this.sequence = 0; this.decoder = new StringDecoder('utf8');
  }
  emit(data) { if (!this.dataListeners.length) this.pendingOutput.push(data); for (const listener of this.dataListeners) listener(data); }
  onData(listener) { this.dataListeners.push(listener); for (const data of this.pendingOutput.splice(0)) listener(data); }
  onExit(listener) { this.exitListeners.push(listener); if (this.exitResult) listener(this.exitResult); }
  resize() {}
  clearCredentials() {}
  finish(exitCode) {
    if (this.closed) return;
    this.closed = true; clearTimeout(this.stopTimer);
    for (const pending of this.requests.values()) { clearTimeout(pending.timer); pending.reject(new Error('macOS VPN 系统组件连接已关闭')); }
    this.requests.clear();
    this.child?.stdin.end();
    this.exitResult = { exitCode };
    for (const listener of this.exitListeners) listener(this.exitResult);
  }
  failed() {
    if (this.closed) return;
    for (const pending of this.requests.values()) { clearTimeout(pending.timer); pending.reject(new Error('macOS VPN 系统组件连接已关闭')); }
    this.requests.clear();
    if (!this.started) { this.emit('macOS VPN system helper could not start the connection.\r\n'); this.finish(1); }
    else { this.emit(`macOS VPN system helper connection was lost. Retry disconnecting to confirm cleanup.\r\n${this.marker}_CLEANUP_FAILED\r\n`); this.child = null; }
  }
  launch() {
    let buffer = '';
    const child = this.spawnProcess(this.helper, ['session'], { stdio: ['pipe', 'pipe', 'pipe'], env: { PATH: '/usr/bin:/bin:/usr/sbin:/sbin' } });
    this.child = child;
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', data => {
      if (this.child !== child || this.closed) return;
      buffer += data;
      if (Buffer.byteLength(buffer) > 2 * 1024 * 1024) { this.child?.kill(); this.failed(); return; }
      while (buffer.includes('\n')) {
        const offset = buffer.indexOf('\n'); const line = buffer.slice(0, offset); buffer = buffer.slice(offset + 1);
        try { this.message(JSON.parse(line)); } catch { this.failed(); }
      }
    });
    child.stderr.resume();
    child.stdin.on('error', () => { if (this.child === child) this.failed(); });
    child.once('error', () => { if (this.child === child) this.failed(); });
    child.once('exit', () => { if (this.child === child) this.failed(); });
  }
  request(message) {
    return new Promise((resolve, reject) => {
      if (!this.child?.stdin.writable) { reject(new Error('macOS VPN 系统组件不可用')); return; }
      const id = ++this.sequence;
      const timer = setTimeout(() => { this.requests.delete(id); reject(new Error('macOS VPN 系统组件响应超时')); }, this.timeout);
      this.requests.set(id, { resolve, reject, timer });
      this.child.stdin.write(`${JSON.stringify({ ...message, id })}\n`);
    });
  }
  message(message) {
    if (message.type === 'reply') {
      const pending = this.requests.get(message.id); if (!pending) return;
      this.requests.delete(message.id); clearTimeout(pending.timer);
      if (message.ok) pending.resolve(message); else {
        const detail = message.error === 'The VPN engine and its libraries must be installed in root-protected directories. See the macOS helper setup guide.' ? 'VPN 引擎及其依赖必须由管理员安装到受 root 保护的目录，请查看 macOS 组件部署说明' : message.error;
        const error = new Error(detail || 'macOS VPN 系统组件请求失败'); error.helperRejected = true; pending.reject(error);
      }
    } else if (message.type === 'data' && typeof message.data === 'string' && message.data.length <= 131072) {
      this.emit(this.decoder.write(Buffer.from(message.data, 'base64')));
    } else if (message.type === 'exit' && Number.isInteger(message.exitCode)) this.finish(message.exitCode);
    else if (message.type === 'unavailable') this.failed();
  }
  async start({ profile, marker }) {
    this.marker = marker;
    this.launch();
    this.started = true;
    try {
      await this.request({ type: 'start', protocol: profile.protocol, config: profile.config, marker });
      return this;
    } catch (error) {
      if (error.helperRejected) { this.finish(1); throw error; }
      this.failed(); return this;
    }
  }
  write(data) {
    if (this.closed) return;
    if (data.includes('\x03')) {
      const recovering = !this.child;
      if (recovering) this.launch();
      this.request({ type: recovering ? 'recover' : 'stop' }).then(result => { if (result.stopped) this.finish(0); }).catch(() => this.emit(`${this.marker}_CLEANUP_FAILED\r\n`));
      clearTimeout(this.stopTimer);
      this.stopTimer = setTimeout(() => { if (!this.closed) this.emit(`${this.marker}_CLEANUP_FAILED\r\n`); }, this.timeout);
    } else this.request({ type: 'input', data }).catch(error => { this.emit(`${error.message}\r\n`); });
  }
}

async function startMacVpn(options) { return new MacVpnSession().start(options); }
module.exports = { macHelperPath, macHelperStatus, manageMacHelper, MacVpnSession, startMacVpn };
