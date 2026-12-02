function text(value, label, max = 200) {
  if (typeof value !== 'string' || value.length > max || value.includes('\0')) throw new Error(`${label}格式无效`);
  return value.trim();
}

function host(value) {
  const name = text(value.name, '名称');
  const address = text(value.address, '地址', 253);
  const username = text(value.username, '用户名', 100);
  const port = Number(value.port);
  if (!name || !address || /[\s/@\\]/.test(address) || !username || !Number.isInteger(port) || port < 1 || port > 65535) throw new Error('请填写主机名称、有效地址、用户名和 1–65535 的端口');
  if (!['password', 'key', 'agent'].includes(value.auth)) throw new Error('认证方式无效');
  const password = typeof value.password === 'string' ? value.password : '';
  if (password.length > 4096) throw new Error('密码过长');
  return { name, address, username, port, auth: value.auth, keyId: text(value.keyId || '', '密钥 ID', 36), password, group: text(value.group || '', '分组'), notes: text(value.notes || '', '备注', 4000), favorite: Boolean(value.favorite) };
}

function snippet(value) {
  const name = text(value.name, '名称');
  const command = text(value.command, '命令', 16000);
  if (!name || !command) throw new Error('请输入名称和命令');
  return { name, command };
}

function forward(value) {
  if (!value || !['local', 'remote'].includes(value.kind)) throw new Error('转发类型无效');
  const hostId = text(value.hostId, '主机 ID', 36);
  const name = text(value.name || '', '名称');
  const listenHost = value.listenHost || '127.0.0.1';
  const listenPort = Number(value.listenPort);
  const targetHost = text(value.targetHost || '', '目标地址', 253);
  const targetPort = Number(value.targetPort);
  if (!/^[a-f0-9-]{36}$/.test(hostId) || !['127.0.0.1', '::1'].includes(listenHost) || !Number.isInteger(listenPort) || listenPort < 0 || listenPort > 65535 || !targetHost || /[\s/@\\]/.test(targetHost) || !Number.isInteger(targetPort) || targetPort < 1 || targetPort > 65535) throw new Error('请填写有效主机、回环监听地址和端口');
  return { hostId, name, kind: value.kind, listenHost, listenPort, targetHost, targetPort };
}

module.exports = { host, snippet, text, forward };
