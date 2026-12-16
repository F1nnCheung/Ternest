const fs = require('node:fs/promises');
const path = require('node:path');
const net = require('node:net');
const crypto = require('node:crypto');
const { wireguardProfile } = require('./wireguard.cjs');
const { windowsVpnRuntime, startWindowsVpn } = require('./windows-vpn.cjs');
const { macHelperStatus, startMacVpn } = require('./mac-vpn.cjs');
const { startMacPasswordVpn } = require('./mac-vpn-password.cjs');
const macVpnSystemHelperEnabled = require('../package.json').ternestFeatures?.macVpnSystemHelper === true;

const blocks = new Set(['ca', 'cert', 'key', 'tls-auth', 'tls-crypt', 'tls-crypt-v2']);
const flags = new Set(['client', 'nobind', 'persist-key', 'persist-tun', 'remote-random', 'remote-random-hostname', 'auth-nocache', 'pull', 'float', 'tls-client', 'persist-remote-ip', 'mute-replay-warnings']);
const options = new Map([
  ['dev', [1, 1]], ['proto', [1, 1]], ['remote', [1, 3]], ['resolv-retry', [1, 1]], ['remote-cert-tls', [1, 1]], ['ns-cert-type', [1, 1]],
  ['verify-x509-name', [1, 2]], ['cipher', [1, 1]], ['data-ciphers', [1, 1]], ['data-ciphers-fallback', [1, 1]],
  ['auth', [1, 1]], ['tls-cipher', [1, 1]], ['tls-ciphersuites', [1, 1]], ['tls-version-min', [1, 2]], ['tls-version-max', [1, 1]],
  ['key-direction', [1, 1]], ['reneg-sec', [1, 1]], ['ping', [1, 1]], ['ping-restart', [1, 1]], ['connect-retry', [1, 2]],
  ['connect-retry-max', [1, 1]], ['connect-timeout', [1, 1]], ['sndbuf', [1, 1]], ['rcvbuf', [1, 1]],
  ['route', [1, 4]], ['route-ipv6', [1, 2]], ['redirect-gateway', [0, 8]], ['dhcp-option', [2, 3]], ['verb', [1, 1]],
  ['auth-user-pass', [0, 0]], ['explicit-exit-notify', [0, 1]], ['tun-mtu', [1, 1]], ['mssfix', [0, 2]], ['script-security', [1, 1]],
  ['auth-retry', [1, 1]], ['mute', [1, 1]], ['allow-compression', [1, 1]],
]);

function vpnCredentials(value = {}) {
  const username = value.username ?? '';
  const password = value.password ?? '';
  if (typeof username !== 'string' || username.length > 256 || /[\x00-\x1f\x7f]/.test(username) || typeof password !== 'string' || password.length > 4096 || /[\x00-\x1f\x7f]/.test(password) || value.savePassword !== undefined && typeof value.savePassword !== 'boolean') throw new Error('VPN 用户名或密码格式无效');
  return { username, password, savePassword: value.savePassword === true };
}

function vpnProfile(value) {
  if (!value || typeof value.name !== 'string' || !value.name.trim() || value.name.length > 200 || typeof value.config !== 'string' || Buffer.byteLength(value.config) > 1024 * 1024 || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value.config)) throw new Error('VPN 配置格式无效');
  const protocol = value.protocol || (/^\s*\[Interface\]\s*$/m.test(value.config) ? 'wireguard' : 'ovpn');
  if (protocol === 'wireguard') return wireguardProfile(value);
  if (protocol !== 'ovpn') throw new Error('VPN 协议不支持');
  const lines = value.config.replace(/^\uFEFF/, '').split(/\r?\n/);
  const output = [];
  const endpoints = [];
  const embedded = new Set();
  let block = '';
  for (const raw of lines) {
    const line = block ? raw.trim() : raw.replace(/("[^"]*"|'[^']*')|([#;].*$)/g, (match, quoted) => quoted || '').trim();
    if (block) {
      if (line === `</${block}>`) { output.push(line); block = ''; }
      else {
        if (/^<\/?[\w-]+>/.test(line)) throw new Error('VPN 内嵌证书区块无效');
        output.push(raw);
      }
      continue;
    }
    if (!line || /^[#;]/.test(line)) continue;
    const opening = line.match(/^<([a-z-]+)>$/);
    if (opening) {
      if (!blocks.has(opening[1]) || embedded.has(opening[1])) throw new Error('VPN 内嵌证书区块无效');
      block = opening[1]; embedded.add(block); output.push(line); continue;
    }
    const tokens = line.match(/"[^"\r\n]*"|'[^'\r\n]*'|[^\s"']+/g) || [];
    if (tokens.join(' ') !== line.replace(/\s+/g, ' ')) throw new Error('VPN 配置引号或空白格式无效');
    const directive = tokens.shift();
    const args = tokens.map(token => token.replace(/^(['"])(.*)\1$/, '$2'));
    if (directive === 'proto' && /^(tcp|tcp4|tcp6)$/.test(args[0])) args[0] += '-client';
    if (directive === 'remote' && /^(tcp|tcp4|tcp6)$/.test(args[2])) args[2] += '-client';
    const range = flags.has(directive) ? [0, 0] : options.get(directive);
    if (!range || args.length < range[0] || args.length > range[1]) throw new Error(`VPN 配置不支持此选项：${directive || line}`);
    if (directive === 'dev' && args[0] !== 'tun') throw new Error('VPN 仅支持 tun 隧道');
    if (directive === 'proto' && !/^(udp[46]?|tcp(?:[46])?-client)$/.test(args[0])) throw new Error('VPN 传输协议无效');
    if (['remote-cert-tls', 'ns-cert-type'].includes(directive) && args[0] !== 'server') throw new Error('VPN 必须验证服务器证书');
    if (directive === 'script-security' && args[0] !== '1') throw new Error('VPN 配置不允许执行外部脚本');
    if (directive === 'auth-retry' && !['none', 'interact', 'nointeract'].includes(args[0])) throw new Error('VPN 认证重试设置无效');
    if (directive === 'allow-compression' && args[0] !== 'no') throw new Error('VPN 不支持启用压缩');
    if (directive === 'remote') {
      if (!/^[a-zA-Z0-9.:-]+$/.test(args[0]) || args[0].length > 253 || (args[0].includes(':') && !net.isIP(args[0])) || (args[1] && (!/^\d+$/.test(args[1]) || Number(args[1]) < 1 || Number(args[1]) > 65535)) || (args[2] && !/^(udp[46]?|tcp(?:[46])?-client)$/.test(args[2]))) throw new Error('VPN 服务器地址或端口无效');
      endpoints.push(args[0] + ':' + (args[1] || '1194'));
    }
    if (!['verb', 'remote-cert-tls', 'ns-cert-type', 'script-security', 'auth-nocache', 'allow-compression'].includes(directive)) output.push(['proto', 'remote'].includes(directive) ? [directive, ...args].join(' ') : line);
  }
  if (block || !embedded.has('ca') || !endpoints.length) throw new Error('请导入包含 CA 证书和服务器地址的单文件 VPN 配置');
  if (!output.includes('client') || !output.includes('dev tun')) throw new Error('VPN 配置必须包含 client 和 dev tun');
  output.push('remote-cert-tls server', 'auth-nocache', 'script-security 1', 'allow-compression no', 'verb 3');
  return { name: value.name.trim(), protocol: 'ovpn', config: output.join('\n') + '\n', endpoints: [...new Set(endpoints)], ...vpnCredentials(value) };
}

const engineDirectories = ['/Library/Application Support/Ternest/Engines/sbin', '/Library/Application Support/Ternest/Engines/bin', '/opt/homebrew/sbin', '/opt/homebrew/bin', '/usr/local/sbin', '/usr/local/bin', '/opt/local/sbin', '/opt/local/bin'];
async function findExecutable(name) {
  for (const directory of engineDirectories) {
    const candidate = path.join(directory, name);
    try { await fs.access(candidate, 1); if ((await fs.stat(candidate)).isFile()) return await fs.realpath(candidate); } catch {}
  }
  return '';
}
async function vpnRuntime(protocol = 'ovpn') {
  if (!['ovpn', 'wireguard'].includes(protocol)) throw new Error('VPN 协议不支持');
  if (process.platform === 'win32') return windowsVpnRuntime(protocol);
  if (process.platform !== 'darwin') return { supported: false, available: false, executable: '', missing: [] };
  const names = protocol === 'wireguard' ? ['wg-quick', 'wg', 'wireguard-go', 'bash'] : ['openvpn'];
  const executables = await Promise.all(names.map(findExecutable));
  const helper = macVpnSystemHelperEnabled ? await macHelperStatus() : null;
  return { platform: 'darwin', supported: true, available: executables.every(Boolean) && (!helper || helper.status === 'enabled'), ...(helper ? { helper } : {}), authorizationMode: macVpnSystemHelperEnabled ? 'system-helper' : 'password', executable: executables[0], userspaceExecutable: protocol === 'wireguard' ? executables[2] : '', shellExecutable: protocol === 'wireguard' ? executables[3] : '', searchPath: [...new Set([...executables.filter(Boolean).map(filename => path.dirname(filename)), ...engineDirectories, '/usr/bin', '/bin', '/usr/sbin', '/sbin'])].join(':'), missing: names.filter((name, index) => !executables[index]) };
}
async function vpnRuntimes() {
  const entries = await Promise.all(['ovpn', 'wireguard'].map(async protocol => {
    const runtime = await vpnRuntime(protocol);
    return [protocol, { supported: runtime.supported, available: runtime.available, missing: runtime.missing, ...(runtime.helper ? { helper: runtime.helper } : {}) }];
  }));
  return Object.fromEntries(entries);
}

class VpnConnection {
  constructor({ notify, runtime = vpnRuntime, windowsSession = startWindowsVpn, macSession = startMacVpn, passwordSession = startMacPasswordVpn }) {
    Object.assign(this, { notify, runtime, windowsSession, macSession, passwordSession });
    this.state = 'disconnected'; this.id = ''; this.output = ''; this.terminal = null;
  }
  snapshot() { return { id: this.id, protocol: this.protocol || 'ovpn', state: this.state, active: Boolean(this.terminal) || this.state === 'connecting', output: this.output, error: this.error || '', startedAt: this.startedAt || null, authorization: this.terminal?.authorization || null }; }
  clearCredentials() { this.credentials = {}; this.terminal?.clearCredentials?.(); }
  async authorize(payload) {
    if (!this.terminal?.authorize) throw new Error('管理员授权请求已失效');
    this.terminal.authorize(payload);
    if (payload.cancel === true) return this.disconnect();
    else this.notify(this.snapshot());
    return this.snapshot();
  }
  async connect(id, profile, credentials = {}) {
    if (this.terminal || this.state === 'connecting') throw new Error('请先断开当前 VPN');
    const value = vpnProfile(profile);
    this.credentials = value.protocol === 'ovpn' ? vpnCredentials({ ...value, ...credentials }) : {};
    this.state = 'connecting'; this.cancelRequested = false;
    this.startup = this.start(id, value);
    try { return await this.startup; } finally { this.startup = null; }
  }
  async start(id, value) {
    let runtime;
    try {
      runtime = await this.runtime(value.protocol);
      if (!runtime.supported) throw new Error('当前平台暂不支持 VPN 连接');
      if (runtime.helper && runtime.helper.status !== 'enabled') throw new Error('请先启用 macOS VPN 系统组件；需要已签名并公证的正式安装包');
      if (!runtime.available) throw new Error('未检测到此协议的 VPN 连接引擎，请先查看安装说明');
    } catch (error) { this.state = 'disconnected'; this.clearCredentials(); throw error; }
    if (this.cancelRequested) { this.state = 'disconnected'; this.clearCredentials(); return this.snapshot(); }
    this.id = id; this.protocol = value.protocol; this.output = ''; this.error = ''; this.startedAt = null;
    const marker = `TERNEST_${crypto.randomBytes(16).toString('hex')}`;
    try {
      if (runtime.platform === 'win32') this.terminal = await this.windowsSession({ runtime, profile: value, marker, credentials: this.credentials });
      else this.terminal = await (runtime.authorizationMode === 'password' ? this.passwordSession : this.macSession)({ runtime, profile: value, marker });
      let protocol = '';
      let promptBuffer = '';
      this.terminal.onData(chunk => {
        let data = chunk;
        if (value.protocol === 'ovpn' && runtime.platform !== 'win32' && this.state !== 'disconnecting' && !this.terminal.authorization) {
          promptBuffer = (promptBuffer + data).slice(-4096);
          if (promptBuffer.includes('AUTH_FAILED')) this.credentials = {};
          const prompt = promptBuffer.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
          if (/(?:^|[\r\n])Enter Auth Username:\s*$/.test(prompt) && this.credentials?.username) {
            promptBuffer = ''; this.terminal.write(`${this.credentials.username}\r`);
          } else if (/(?:^|[\r\n])Enter Auth Password:\s*$/.test(prompt) && this.credentials?.password) {
            promptBuffer = ''; this.terminal.write(`${this.credentials.password}\r`);
          }
        }
        this.output = (this.output + data).slice(-65536);
        protocol = (protocol + data).slice(-8192);
        const lines = protocol.split(/[\r\n]+/);
        protocol = lines.pop();
        for (const line of lines) {
          const ready = value.protocol === 'wireguard' ? line === `${marker}_READY` : line.includes('Initialization Sequence Completed');
          if (this.state === 'connecting' && ready) { this.state = 'connected'; this.error = ''; this.startedAt = new Date().toISOString(); }
          if (line === `${marker}_CLEANUP_FAILED`) { this.state = 'error'; this.error = 'VPN 清理失败，请重试断开并检查授权终端'; }
          if (value.protocol === 'ovpn' && this.state !== 'disconnecting') {
            if (this.state === 'connected' && /Restart pause|SIGUSR1|Inactivity timeout/.test(line)) this.state = 'connecting';
            if (/AUTH_FAILED/.test(line)) { this.error = 'VPN 认证失败，请检查凭据'; this.credentials = {}; }
            if (/TLS Error|VERIFY ERROR/.test(line)) this.error = 'VPN 证书或加密握手失败，请检查配置';
          }
        }
        this.notify({ ...this.snapshot(), data });
      });
      this.finished = new Promise(resolve => this.terminal.onExit(async ({ exitCode }) => {
        const expected = this.state === 'disconnecting' && exitCode === 0;
        this.state = 'disconnecting';
        if (expected) this.error = '';
        this.terminal = null;
        this.credentials = {};
        this.state = expected || exitCode === 0 && value.protocol === 'ovpn' ? 'disconnected' : 'error';
        if (this.state === 'error' && !this.error) this.error = 'VPN 进程已退出，请检查授权终端和网络状态';
        this.notify(this.snapshot()); resolve();
      }));
      this.notify(this.snapshot());
      return this.snapshot();
    } catch (error) {
      this.state = 'error';
      this.credentials = {};
      this.notify(this.snapshot()); throw error;
    }
  }
  input(data) { if (this.terminal && (['connecting', 'connected', 'error'].includes(this.state) || this.state === 'disconnecting' && data === '\x03')) this.terminal.write(data); }
  resize(cols, rows) { this.terminal?.resize(cols, rows); }
  async disconnect() {
    if (this.stopPromise) {
      if (this.state === 'error' && this.terminal) { this.state = 'disconnecting'; this.notify(this.snapshot()); this.terminal.write('\x03'); }
      return this.stopPromise;
    }
    this.stopPromise = this.stop().finally(() => { this.stopPromise = null; });
    return this.stopPromise;
  }
  async stop() {
    if (this.startup) { this.cancelRequested = true; await this.startup.catch(() => {}); }
    if (!this.terminal) return this.snapshot();
    this.clearCredentials();
    this.state = 'disconnecting'; this.notify(this.snapshot());
    this.terminal.write('\x03');
    let timer;
    try {
      await Promise.race([this.finished, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('VPN 引擎尚未退出，请重试断开')), 8000); })]);
    } catch (error) {
      if (this.terminal) { this.state = 'error'; this.error = error.message; this.notify(this.snapshot()); }
      throw error;
    } finally { clearTimeout(timer); }
    return this.snapshot();
  }
}

module.exports = { vpnProfile, vpnCredentials, vpnRuntime, vpnRuntimes, VpnConnection };
