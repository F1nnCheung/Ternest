const net = require('node:net');

function key(value) {
  return /^[A-Za-z0-9+/]{43}=$/.test(value) && Buffer.from(value, 'base64').length === 32 && Buffer.from(value, 'base64').toString('base64') === value && Buffer.from(value, 'base64').some(byte => byte !== 0);
}
function integer(value, minimum, maximum) { return /^\d+$/.test(value) && Number(value) >= minimum && Number(value) <= maximum; }
function cidr(value) {
  const [address, prefix, extra] = value.split('/');
  const family = net.isIP(address);
  return !extra && family && prefix !== undefined && integer(prefix, 0, family === 4 ? 32 : 128);
}
function endpoint(value) {
  const match = value.match(/^(?:\[([0-9a-fA-F:]+)\]|([a-zA-Z0-9.-]+)):(\d+)$/);
  if (!match || !integer(match[3], 1, 65535)) return false;
  if (match[1]) return net.isIP(match[1]) === 6;
  return match[2].length <= 253 && match[2].split('.').every(label => /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/.test(label));
}
function wireguardProfile(value) {
  const sections = [];
  let current;
  const interfaceKeys = new Set(['PrivateKey', 'Address', 'DNS', 'MTU', 'ListenPort', 'Table']);
  const peerKeys = new Set(['PublicKey', 'PresharedKey', 'AllowedIPs', 'Endpoint', 'PersistentKeepalive']);
  for (const raw of value.config.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, '').trim();
    if (!line) continue;
    if (/^\[(Interface|Peer)\]$/.test(line)) {
      const type = line.slice(1, -1);
      if ((!sections.length && type !== 'Interface') || (sections.length && type !== 'Peer') || sections.length > 64) throw new Error('WireGuard 配置区块无效');
      current = { type, fields: new Map() }; sections.push(current); continue;
    }
    const match = line.match(/^([A-Za-z]+)\s*=\s*(.+)$/);
    if (!current || !match || !(current.type === 'Interface' ? interfaceKeys : peerKeys).has(match[1]) || current.fields.has(match[1])) throw new Error('WireGuard 配置不支持此选项或含重复字段');
    const name = match[1];
    let setting = match[2].trim();
    if (['PrivateKey', 'PublicKey', 'PresharedKey'].includes(name) && !key(setting)) throw new Error('WireGuard 密钥格式无效');
    if (['Address', 'AllowedIPs', 'DNS'].includes(name)) {
      const entries = setting.split(',').map(entry => entry.trim());
      if (entries.length > 128 || entries.some(entry => name === 'DNS' ? !net.isIP(entry) : !cidr(entry))) throw new Error('WireGuard 地址或网段无效');
      setting = entries.join(', ');
    }
    if (name === 'Endpoint' && !endpoint(setting)) throw new Error('WireGuard 服务器地址或端口无效');
    if (name === 'MTU' && !integer(setting, 576, 9000) || name === 'ListenPort' && !integer(setting, 0, 65535) || name === 'PersistentKeepalive' && !integer(setting, 0, 65535)) throw new Error('WireGuard 数值设置无效');
    if (name === 'Table' && !['auto', 'off'].includes(setting)) throw new Error('WireGuard 仅支持自动路由或关闭自动路由');
    current.fields.set(name, setting);
  }
  if (!sections[0]?.fields.has('PrivateKey') || !sections[0]?.fields.has('Address') || sections.length < 2) throw new Error('WireGuard 配置需要私钥、隧道地址及 Peer');
  const peers = sections.slice(1);
  if (peers.some(peer => !peer.fields.has('PublicKey') || !peer.fields.has('AllowedIPs') || !peer.fields.has('Endpoint'))) throw new Error('WireGuard Peer 需要公钥、路由网段及服务器地址');
  const publicKeys = peers.map(peer => peer.fields.get('PublicKey'));
  if (new Set(publicKeys).size !== publicKeys.length) throw new Error('WireGuard Peer 公钥重复');
  return { name: value.name.trim(), protocol: 'wireguard', config: sections.map(section => `[${section.type}]\n${[...section.fields].map(([name, setting]) => `${name} = ${setting}`).join('\n')}`).join('\n\n') + '\n', endpoints: [...new Set(peers.map(peer => peer.fields.get('Endpoint')))] };
}

module.exports = { wireguardProfile };
