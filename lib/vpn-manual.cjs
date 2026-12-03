const net = require('node:net');
const { vpnProfile } = require('./vpn.cjs');

function field(value, name, required = true, maximum = 4096) {
  const setting = value[name] ?? '';
  if (typeof setting !== 'string' || setting.length > maximum || /[\x00-\x1f\x7f"'<>]/.test(setting)) throw new Error('VPN 手动配置字段无效');
  if (required && !setting.trim()) throw new Error('请填写必需的 VPN 配置字段');
  return setting.trim();
}

function certificate(value, name, required = false) {
  const setting = value[name] ?? '';
  if (typeof setting !== 'string' || setting.length > 262144 || /[<>\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(setting)) throw new Error('VPN 证书或密钥内容无效');
  if (required && !setting.trim()) throw new Error(name === 'ca' ? '请填写 CA 证书' : '请填写 TLS 密钥');
  return setting.trim();
}

function manualVpnProfile(value) {
  if (!value || !['ovpn', 'wireguard'].includes(value.protocol)) throw new Error('VPN 协议不支持');
  if (value.mode === 'text') return vpnProfile(value);
  if (value.mode !== 'fields') throw new Error('VPN 录入方式无效');
  const lines = [];
  if (value.protocol === 'ovpn') {
    const server = field(value, 'server', true, 253);
    if (!/^[a-zA-Z0-9.:-]+$/.test(server) || server.includes(':') && !net.isIP(server)) throw new Error('VPN 服务器地址或端口无效');
    const port = field(value, 'port');
    if (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535) throw new Error('VPN 服务器地址或端口无效');
    const transport = field(value, 'transport');
    if (!['udp', 'udp4', 'udp6', 'tcp-client', 'tcp4-client', 'tcp6-client'].includes(transport)) throw new Error('VPN 传输协议无效');
    lines.push('client', 'dev tun', 'nobind', 'persist-key', 'persist-tun', `proto ${transport}`, `remote ${server} ${Number(port)}`);
    if (value.authentication === 'account') lines.push('auth-user-pass');
    else if (value.authentication !== 'certificate') throw new Error('VPN 认证方式无效');
    const serverName = field(value, 'serverName', false, 253);
    if (serverName) lines.push(`verify-x509-name "${serverName}" name`);
    const ca = certificate(value, 'ca', true);
    const clientCertificate = certificate(value, 'clientCertificate');
    const privateKey = certificate(value, 'privateKey');
    if (Boolean(clientCertificate) !== Boolean(privateKey) || value.authentication === 'certificate' && !clientCertificate) throw new Error('客户端证书和私钥必须同时填写');
    for (const [block, content] of [['ca', ca], ['cert', clientCertificate], ['key', privateKey]]) if (content) lines.push(`<${block}>`, content, `</${block}>`);
    const protection = field(value, 'tlsProtection');
    if (!['none', 'tls-auth', 'tls-crypt'].includes(protection)) throw new Error('VPN TLS 密钥类型无效');
    if (protection !== 'none') {
      const tlsKey = certificate(value, 'tlsKey', true);
      lines.push(`<${protection}>`, tlsKey, `</${protection}>`);
      if (protection === 'tls-auth') {
        const direction = field(value, 'keyDirection');
        if (!['0', '1'].includes(direction)) throw new Error('VPN 密钥方向无效');
        lines.push(`key-direction ${direction}`);
      }
    }
  } else {
    lines.push('[Interface]', `PrivateKey = ${field(value, 'wgPrivateKey')}`, `Address = ${field(value, 'addresses')}`);
    const dns = field(value, 'dns', false);
    if (dns) lines.push(`DNS = ${dns}`);
    lines.push('[Peer]', `PublicKey = ${field(value, 'peerPublicKey')}`, `Endpoint = ${field(value, 'endpoint')}`, `AllowedIPs = ${field(value, 'allowedIPs')}`);
    const presharedKey = field(value, 'presharedKey', false);
    if (presharedKey) lines.push(`PresharedKey = ${presharedKey}`);
    const keepalive = field(value, 'keepalive', false);
    if (keepalive) lines.push(`PersistentKeepalive = ${keepalive}`);
  }
  return vpnProfile({ ...value, config: lines.join('\n') + '\n' });
}

module.exports = { manualVpnProfile };
