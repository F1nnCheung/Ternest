let vpnConnection = { state: 'disconnected', id: '', protocol: 'ovpn', active: false, output: '' };
let vpnTerminal;
let vpnFit;
let vpnRenderVersion = 0;
let vpnEventVersion = 0;
let vpnEngines;
let vpnSelectedProfile = '';
let vpnSupportOpen = false;
let vpnActionError = '';
let vpnDraft = null;
let vpnConsoleOpen = false;
let vpnConsoleElement;
let vpnAuthorizationDialog;

function updateVpnConnection(connection) {
  if (connection.state === 'connecting' || connection.state === 'error' || connection.error) vpnConsoleOpen = true;
  else if (!connection.active || connection.state === 'connected' && (vpnConnection.state !== 'connected' || vpnConnection.id !== connection.id)) vpnConsoleOpen = false;
  vpnConnection = connection;
}

function syncVpnAuthorization() {
  const token = window.ternest.platform === 'darwin' && !window.ternest.macVpnSystemHelper && vpnConnection.active && vpnConnection.authorization?.token;
  if (vpnAuthorizationDialog && token !== vpnAuthorizationDialog.token) {
    if (closeModal === vpnAuthorizationDialog.close) closeModal({ accepted: false });
    vpnAuthorizationDialog = null;
  }
  if (!token || vpnAuthorizationDialog || !state.status?.unlocked) return;
  const pending = { token }; vpnAuthorizationDialog = pending;
  const response = modal({ title: t('macOS 管理员授权'), body: t('连接 VPN 需要管理员权限。请输入本机登录密码，密码仅用于本次授权，不会保存。'), input: true, inputLabel: t('本机管理员密码'), accept: t('授权连接') });
  pending.close = closeModal;
  response.then(async result => {
    if (!state.status?.unlocked || vpnConnection.authorization?.token !== token) return;
    try {
      const connection = await call('vpnAuthorize', { token, ...(result.accepted ? { password: result.value } : { cancel: true }) });
      if (vpnConnection.authorization?.token === token) {
        updateVpnConnection(connection);
        if (state.view === 'vpn' && !vpnDraft) renderVpnContents();
      }
    } catch (error) { if (state.status?.unlocked) toast(error.message); }
    finally { result.value = ''; }
  }).finally(() => { if (vpnAuthorizationDialog === pending) vpnAuthorizationDialog = null; syncVpnAuthorization(); });
}

function vpnPlatformCopy() {
  if (window.ternest.platform === 'darwin' && !window.ternest.macVpnSystemHelper) return {
    support: 'macOS 每次启用一条隧道，需独立安装对应连接引擎。需要管理员密码时自动弹框。',
    console: '本机管理员密码在弹框中输入；缺少的 VPN 凭据按终端提示输入，断开会等待网络清理。',
    connecting: '请在弹框中完成管理员授权；缺少的 VPN 凭据按终端提示输入',
    network: '.ovpn 暂不自动配置 DNS；WireGuard 的路由和 DNS 由连接引擎设置及恢复。'
  };
  if (window.ternest.platform === 'darwin') return {
    support: 'macOS 每次启用一条隧道，需独立安装连接引擎并启用 VPN 系统组件。首次批准在系统设置完成，是否提供 Touch ID 由系统决定。',
    console: '管理员授权由 macOS 系统处理，Ternest 不接收管理员密码；缺少的 VPN 凭据按终端提示输入。',
    connecting: '正在通过 macOS VPN 系统组件连接；缺少的 VPN 凭据按终端提示输入',
    network: '.ovpn 暂不自动配置 DNS；WireGuard 的路由和 DNS 由连接引擎设置及恢复。'
  };
  if (window.ternest.platform === 'win32') return {
    support: 'Windows 每次启用一条隧道，需独立安装对应连接引擎及驱动，管理员授权通过系统 UAC 弹窗完成。',
    console: '管理员授权在系统 UAC 弹窗中完成；缺少的 VPN 凭据按终端提示输入，断开会等待网络清理。',
    connecting: '请在系统 UAC 弹窗中完成管理员授权；缺少的 VPN 凭据按终端提示输入',
    network: '受支持的 DNS 选项和隧道路由由连接引擎设置及恢复。'
  };
  return { support: '当前平台暂不支持 VPN 连接', console: '当前平台暂不支持 VPN 连接', connecting: '当前平台暂不支持 VPN 连接', network: '' };
}

function vpnSystemHelper() {
  if (window.ternest.platform !== 'darwin' || !window.ternest.macVpnSystemHelper) return '';
  const status = vpnEngines?.ovpn?.helper?.status || 'checking';
  const label = ({ checking: '正在检查 VPN 系统组件…', enabled: 'VPN 系统组件已启用', 'not-registered': '启用组件后，由 macOS 管理 VPN 授权', 'approval-required': '请在系统设置中批准 Ternest VPN 组件', 'signing-required': 'VPN 系统组件需要 Apple 开发者签名及公证；当前临时签名版本无法启用', 'not-packaged': '开发环境未包含 VPN 系统组件，请使用正式安装包', 'installation-required': '请先将 Ternest 安装到应用程序目录', 'system-update-required': 'VPN 系统组件需要 macOS 13 或更新版本' })[status] || 'VPN 系统组件不可用，请检查安装包或重新启用';
  const allowed = ['enabled', 'not-registered', 'approval-required'].includes(status);
  return `<div class="info-note vpn-helper" role="status"><p>${t(label)}</p><p>${t('组件只运行管理员安装且受 root 保护的引擎；普通 Homebrew 安装可能不满足要求。')}</p>${allowed ? `<button class="button" data-vpn-action="helper" ${vpnConnection.active ? 'disabled' : ''}>${t(status === 'enabled' ? '移除 VPN 系统组件' : status === 'approval-required' ? '打开系统设置' : '启用 VPN 系统组件')}</button>` : ''}</div>`;
}

function vpnProtocolLabel(protocol) { return protocol === 'wireguard' ? 'WireGuard' : '.ovpn (TUN)'; }
function vpnStateClass(value) { return ['connected', 'connecting', 'disconnecting', 'error'].includes(value) ? value : 'disconnected'; }
function vpnStateLabel(value, protocol = vpnConnection.protocol, active = vpnConnection.active) {
  if (value === 'connected' && protocol === 'wireguard') return t('隧道已启用');
  if (value === 'error' && active) return t('清理失败，请重试断开');
  return t({ disconnected: '未连接', connecting: '正在连接 / 等待授权', connected: '已连接', disconnecting: '正在断开', error: '连接已结束，请检查输出' }[value] || '未连接');
}
function vpnActiveProfile() { return record('vpn', vpnConnection.id); }
function visibleVpnProfiles() {
  const query = state.query.trim().toLowerCase();
  return records('vpn').filter(item => [item.value.name, ...item.value.endpoints, item.value.username, vpnProtocolLabel(item.value.protocol)].join(' ').toLowerCase().includes(query));
}
function vpnConnectButton(item, primary = false) {
  const active = vpnConnection.active && item.id === vpnConnection.id;
  return `<button class="button ${primary && !active ? 'primary' : ''}" data-vpn-action="${active ? 'disconnect' : 'connect'}" data-id="${item.id}" ${active ? vpnConnection.state === 'disconnecting' ? 'disabled' : '' : vpnConnection.active || !vpnEngines?.[item.value.protocol || 'ovpn']?.available ? 'disabled' : ''}>${t(active ? vpnConnection.state === 'error' ? '重试断开' : '断开' : '连接')}</button>`;
}
function vpnInspector(item) {
  if (!item) return '';
  const value = item.value;
  const active = vpnConnection.active && vpnConnection.id === item.id;
  return `<aside class="host-inspector vpn-inspector" aria-label="${t('VPN 配置详情')}"><div class="inspector-heading">${icon('shield-check')}<h2 class="inspector-title">${escape(value.name)}</h2><span class="inspector-label">${vpnProtocolLabel(value.protocol)}</span></div><div class="inspector-body"><dl class="host-facts"><div><dt>${t('服务器')}</dt><dd class="mono">${escape(value.endpoints.join(', '))}</dd></div>${value.protocol !== 'wireguard' ? `<div><dt>${t('用户名')}</dt><dd>${escape(value.username || t('连接时输入'))}</dd></div><div><dt>${t('密码')}</dt><dd>${t(value.hasPassword ? '已加密保存' : '连接时输入')}</dd></div>` : `<div><dt>${t('认证')}</dt><dd>${t('密钥认证')}</dd></div>`}</dl></div><div class="inspector-actions">${vpnConnectButton(item, true)}<button class="button" data-vpn-action="edit" data-id="${item.id}" ${active ? 'disabled' : ''}>${icon('pencil')}${t('编辑配置')}</button></div><div class="inspector-footer">${icon('shield-check')}<span>${t('资料已在本地加密保存')}</span></div></aside>`;
}
function vpnConnectionCard() {
  const profile = vpnActiveProfile();
  if (!vpnConnection.active && !(profile && (vpnConnection.state === 'error' || vpnConnection.error))) return '';
  return `<section class="vpn-hero" aria-label="${t('VPN 连接状态')}" data-vpn-state="${vpnStateClass(vpnConnection.state)}"><div class="vpn-hero-status"><div class="vpn-connection-meta"><span class="vpn-kicker">${t('当前连接')}</span><span class="mono">${escape(profile?.value.endpoints[0] || vpnProtocolLabel(vpnConnection.protocol))}</span></div><div class="vpn-connection-identity" role="status" aria-live="polite"><h3 id="vpn-connection-state" class="vpn-status-chip vpn-status-chip-large ${vpnStateClass(vpnConnection.state)}">${vpnStateLabel(vpnConnection.state)}</h3><span id="vpn-active-profile">${escape(profile?.value.name || '')}</span></div><p id="vpn-state-description">${t(vpnConnection.protocol === 'wireguard' && vpnConnection.state === 'connected' ? '本机隧道已启用，尚未确认服务器握手' : vpnConnection.state === 'connecting' ? vpnPlatformCopy().connecting : vpnConnection.state === 'disconnecting' ? '正在等待引擎恢复网络设置' : vpnConnection.state === 'connected' ? '隧道已建立，连接正在运行' : '请检查错误提示及授权终端输出')}</p></div><div class="vpn-card-actions">${profile ? vpnConnectButton(profile) : ''}<button class="button" data-vpn-action="console" aria-expanded="${vpnConsoleOpen}" aria-controls="vpn-console-panel">${icon('terminal')}${t(vpnConsoleOpen ? '收起授权终端' : '打开授权终端')}</button></div><p id="vpn-error" class="vpn-inline-error" role="alert" ${vpnConnection.error || vpnActionError ? '' : 'hidden'}>${escape(t(vpnConnection.error || vpnActionError || ''))}</p><section id="vpn-console-panel" class="vpn-console vpn-card-console" ${vpnConsoleOpen ? '' : 'hidden'}><header><h3>${t('授权终端')}</h3><span id="vpn-console-state" class="vpn-status-chip ${vpnStateClass(vpnConnection.state)}">${vpnStateLabel(vpnConnection.state)}</span></header><p>${t(vpnPlatformCopy().console)}</p><div id="vpn-terminal-mount"></div></section></section>`;
}
function attachVpnTerminal() {
  const mount = $('#vpn-terminal-mount');
  if (!mount) return;
  if (!vpnTerminal) {
    vpnConsoleElement = document.createElement('div'); vpnConsoleElement.id = 'vpn-terminal';
    mount.append(vpnConsoleElement);
    vpnTerminal = new Terminal({ cursorBlink: false, fontSize: 13, fontFamily: localTerminalFontFallback, theme: window.ternestTheme.terminal(), scrollback: 1000 });
    vpnFit = new FitAddon.FitAddon(); vpnTerminal.loadAddon(vpnFit); vpnTerminal.open(vpnConsoleElement);
    vpnTerminal.write(vpnConnection.output || '');
    vpnTerminal.onData(data => { if (state.status?.unlocked) window.ternest.vpnInput(data); });
  } else mount.append(vpnConsoleElement);
  if (vpnConsoleOpen) {
    const terminal = vpnTerminal;
    const element = vpnConsoleElement;
    const fit = vpnFit;
    requestAnimationFrame(() => {
      if (vpnTerminal !== terminal || vpnConsoleElement !== element || !element?.isConnected || !vpnConsoleOpen || !state.status?.unlocked || state.view !== 'vpn') return;
      fit.fit(); window.ternest.vpnResize(terminal.cols, terminal.rows);
    });
  }
}
function updateVpnStatus(runtimes) {
  vpnEngines = runtimes;
  if (state.view === 'vpn' && !vpnDraft) renderVpnContents();
}
function renderVpnContents() {
  const focusedTerminal = vpnConsoleElement?.contains(document.activeElement);
  const profiles = visibleVpnProfiles();
  if (!profiles.some(item => item.id === vpnSelectedProfile)) vpnSelectedProfile = profiles[0]?.id || '';
  const table = `<div class="vpn-layout"><div class="host-table-wrap"><table class="forward-table vpn-table" aria-label="${t('VPN 配置')}"><thead><tr><th>${t('配置 / 服务器')}</th><th>${t('类型')}</th><th>${t('状态')}</th><th class="forward-actions-heading">${t('操作')}</th></tr></thead><tbody>${profiles.map(item => {
    const selected = vpnConnection.id === item.id;
    const status = selected ? vpnConnection.state : 'disconnected';
    return `<tr class="host-row ${item.id === vpnSelectedProfile ? 'selected' : ''}" data-vpn-id="${item.id}" data-vpn-state="${vpnStateClass(status)}" aria-current="${item.id === vpnSelectedProfile}" tabindex="0"><td><strong>${escape(item.value.name)}</strong><small class="mono">${escape(item.value.endpoints.join(', '))}</small></td><td>${vpnProtocolLabel(item.value.protocol)}</td><td><span data-vpn-status="${item.id}" class="vpn-status-chip ${vpnStateClass(status)}">${vpnStateLabel(status, item.value.protocol, selected && vpnConnection.active)}</span></td><td><div class="forward-actions">${vpnConnectButton(item)}<button class="icon-button" data-vpn-action="edit" data-id="${item.id}" aria-label="${t('编辑配置')}" ${selected && vpnConnection.active ? 'disabled' : ''}>${icon('pencil')}</button><button class="icon-button" data-vpn-action="remove" data-id="${item.id}" aria-label="${t('删除')}" ${selected && vpnConnection.active ? 'disabled' : ''}>${icon('trash-2')}</button></div></td></tr>`;
  }).join('')}</tbody></table></div>${vpnInspector(profiles.find(item => item.id === vpnSelectedProfile))}</div>`;
  const empty = `<div class="empty"><div class="empty-illustration">${icon('shield-check')}</div><div><h2>${t(state.query ? '没有匹配的 VPN 配置' : '添加第一份 VPN 配置')}</h2><p>${t(state.query ? '试试其他名称或服务器地址' : '手动填写连接信息，或导入 .ovpn、WireGuard .conf 文件')}</p><div class="vpn-empty-actions"><button class="button" data-vpn-action="manual">${icon('plus')}${t('手动添加')}</button><button class="button primary" data-vpn-action="import">${icon('plus')}${t('导入配置')}</button></div></div></div>`;
  const failure = vpnActionError || vpnConnection.error;
  const error = !vpnConnection.active && failure ? `<p class="form-error" role="alert">${escape(t(failure))}</p>` : '';
  content.innerHTML = `<section class="vpn-workspace"><header class="list-header"><div class="list-title"><strong>${t('VPN 配置')}</strong><span>${profiles.length} ${t('个配置')}</span></div></header>${vpnConnectionCard()}${error}${profiles.length ? table : empty}<details class="vpn-support" ${vpnSupportOpen ? 'open' : ''}><summary><span><strong id="vpn-support-title">${t('支持范围')}</strong><small>.ovpn · WireGuard</small></span>${icon('chevron-up')}</summary><div class="vpn-support-body"><p>${t(vpnPlatformCopy().support)}</p><p>${t(vpnPlatformCopy().network)}</p><p>${t('服务商需允许导出兼容配置；不支持 IKEv2/IPsec、企业专用登录或组网账号直连。')}</p><p>${t('WireGuard 显示“隧道已启用”仅表示本机配置成功，不代表服务器握手成功。')}</p><div id="vpn-runtime" class="vpn-runtimes">${['ovpn', 'wireguard'].map(protocol => `<div class="vpn-runtime-row"><span>${vpnProtocolLabel(protocol)} · ${t(!vpnEngines ? '正在检查连接引擎…' : !vpnEngines[protocol]?.supported ? '当前平台暂不支持 VPN 连接' : vpnEngines[protocol]?.available ? '连接引擎已就绪' : '未安装连接引擎')}</span>${vpnEngines?.[protocol]?.supported && !vpnEngines[protocol]?.available ? `<button class="text-button" data-vpn-action="setup" data-protocol="${protocol}">${t('安装说明')}</button>` : ''}</div>`).join('')}</div></div></details></section>`;
  $('.vpn-support').ontoggle = event => { vpnSupportOpen = event.target.open; };
  $('.vpn-support').insertAdjacentHTML('beforebegin', vpnSystemHelper());
  for (const row of content.querySelectorAll('[data-vpn-id]')) {
    const select = id => { vpnSelectedProfile = id; renderVpnContents(); content.querySelector(`[data-vpn-id="${id}"]`)?.focus({ preventScroll: true }); };
    row.onclick = event => { if (!event.target.closest('button')) select(row.dataset.vpnId); };
    row.onkeydown = event => {
      if (event.target !== row) return;
      const index = profiles.findIndex(item => item.id === row.dataset.vpnId);
      if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(event.key)) { event.preventDefault(); select(profiles[Math.max(0, Math.min(profiles.length - 1, index + (event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0)))].id); }
    };
  }
  attachVpnTerminal();
  const consoleButton = $('.vpn-hero [data-vpn-action="console"]');
  if (consoleButton) consoleButton.disabled = vpnConnection.state === 'connecting';
  if (focusedTerminal) {
    if (vpnConsoleOpen) vpnTerminal?.focus();
    else consoleButton?.focus({ preventScroll: true });
  }
}
function renderVpn() {
  setHeading(t('连接工具'), vpnDraft ? t(vpnDraft.manual ? '手动添加 VPN' : vpnDraft.id ? '编辑配置' : '保存 VPN 配置') : 'VPN', !vpnDraft, Boolean(vpnDraft));
  if (vpnDraft) { $('.topbar').hidden = true; renderVpnEditor(); return; }
  renderVpnContents();
  const version = ++vpnRenderVersion;
  const eventVersion = vpnEventVersion;
  call('vpnStatus').then(({ runtimes, connection }) => {
    if (version !== vpnRenderVersion || state.view !== 'vpn' || !state.status?.unlocked || vpnDraft) return;
    if (eventVersion === vpnEventVersion) updateVpnConnection(connection);
    syncVpnAuthorization();
    updateVpnStatus(runtimes);
  }).catch(error => { vpnActionError = error.message; if (state.view === 'vpn' && state.status?.unlocked && !vpnDraft) renderVpnContents(); });
}
async function importVpnProfile() {
  try {
    const imported = await call('vpnImport', { draft: true });
    if (imported.canceled || !state.status?.unlocked) return;
    vpnDraft = { ...imported, username: '', password: '', savePassword: false };
    renderVpn();
  } catch (error) { toast(error.message); }
}
function openManualVpn() {
  vpnDraft = { manual: true, name: '', protocol: 'ovpn', mode: 'fields', endpoints: [], username: '', password: '', savePassword: false, port: '1194', transport: 'udp', authentication: 'account', tlsProtection: 'none', keyDirection: '1', allowedIPs: '0.0.0.0/0', keepalive: '25' };
  renderVpn();
  $('#vpn-name')?.focus();
}
function vpnManualFields(value) {
  const input = (name, label, { required = true, multiline = false, secret = false, placeholder = '', maximum = 4096 } = {}) => {
    const id = `vpn-${name.replace(/[A-Z]/g, letter => '-' + letter.toLowerCase())}`;
    return `<div class="field ${multiline ? 'full' : ''}"><label for="${id}">${t(label)}${required ? '' : ` <span class="vpn-optional-label">${t('可选')}</span>`}</label>${multiline ? `<textarea id="${id}" class="mono vpn-config-input" name="${name}" rows="${name === 'config' ? 12 : 4}" maxlength="${maximum}" autocomplete="off" spellcheck="false" ${required ? 'required' : ''} placeholder="${escape(placeholder)}">${escape(value[name] || '')}</textarea>` : `<input id="${id}" name="${name}" type="${secret ? 'password' : 'text'}" autocomplete="off" maxlength="${maximum}" ${required ? 'required' : ''} placeholder="${escape(placeholder)}" value="${escape(value[name] || '')}">`}</div>`;
  };
  const select = (name, label, choices) => `<div class="field"><label for="vpn-${name}">${t(label)}</label><select id="vpn-${name}" name="${name}">${choices.map(([setting, text]) => `<option value="${setting}" ${value[name] === setting ? 'selected' : ''}>${t(text)}</option>`).join('')}</select></div>`;
  const section = (title, fields) => `<fieldset class="vpn-fieldset"><legend>${t(title)}</legend><div class="vpn-fields">${fields}</div></fieldset>`;
  const fold = (id, name, title, fields, open) => `<details id="${id}" class="vpn-form-fold" data-vpn-fold="${name}" ${open ? 'open' : ''}><summary>${t(title)}${icon('chevron-down')}</summary><div class="vpn-fields">${fields}</div></details>`;
  let fields = select('protocol', 'VPN 协议', [['ovpn', '.ovpn (TUN)'], ['wireguard', 'WireGuard']]) + select('mode', '录入方式', [['fields', '填写连接信息'], ['text', '粘贴完整配置']]);
  if (value.mode === 'text') return fields + input('config', '完整配置内容', { multiline: true, maximum: 1048576 }) + `<p class="form-note field full">${t('填写完整配置及内嵌证书或密钥；保存前会校验，脚本和外部文件引用不受支持')}</p>` + (value.protocol === 'ovpn' ? section('账号凭据', vpnAccountFields(value)) : '');
  if (value.protocol === 'ovpn') {
    let connection = `<div class="vpn-server-fields">${input('server', '服务器地址', { placeholder: 'vpn.example.com', maximum: 253 })}${input('port', '端口', { placeholder: '1194', maximum: 5 })}</div>`;
    connection += select('transport', '传输协议', [['udp', 'UDP'], ['tcp-client', 'TCP'], ['udp4', 'UDP / IPv4'], ['udp6', 'UDP / IPv6'], ['tcp4-client', 'TCP / IPv4'], ['tcp6-client', 'TCP / IPv6']]) + select('authentication', '认证方式', [['account', '用户名和密码'], ['certificate', '客户端证书']]);
    if (value.authentication === 'account') connection += vpnAccountFields(value);
    fields += section('连接与认证', connection);
    let certificates = input('ca', 'CA 证书', { multiline: true, maximum: 262144 });
    certificates += `<p class="form-note field full">${t('CA 证书用于验证服务器；使用客户端证书时需同时填写证书和私钥')}</p>`;
    const identity = input('clientCertificate', '客户端证书', { required: value.authentication === 'certificate', multiline: true, maximum: 262144 }) + input('privateKey', '客户端私钥', { required: value.authentication === 'certificate', multiline: true, maximum: 262144 });
    certificates += value.authentication === 'certificate' ? identity : fold('vpn-client-identity', 'identityOpen', '客户端证书与私钥（可选）', identity, value.identityOpen ?? Boolean(value.clientCertificate || value.privateKey));
    fields += section('证书与密钥', certificates);
    let tls = input('serverName', '服务器证书名称', { required: false, maximum: 253 }) + select('tlsProtection', 'TLS 保护', [['none', '无额外 TLS 密钥'], ['tls-auth', 'tls-auth'], ['tls-crypt', 'tls-crypt']]);
    if (value.tlsProtection !== 'none') tls += input('tlsKey', 'TLS 密钥', { multiline: true, maximum: 262144 });
    if (value.tlsProtection === 'tls-auth') tls += select('keyDirection', '密钥方向', [['1', '1'], ['0', '0']]);
    fields += fold('vpn-tls-options', 'tlsOpen', '服务器校验与 TLS（可选）', tls, value.tlsOpen ?? Boolean(value.serverName || value.tlsProtection !== 'none'));
  } else {
    fields += section('本机接口', input('wgPrivateKey', '接口私钥', { secret: true }) + input('addresses', '隧道地址', { placeholder: '10.0.0.2/32' }) + input('dns', 'DNS 地址', { required: false, placeholder: '10.0.0.1' }));
    fields += section('对端与路由', input('peerPublicKey', '对端公钥') + input('endpoint', '对端地址与端口', { placeholder: 'vpn.example.com:51820' }) + `<div class="vpn-route-field">${input('allowedIPs', '路由网段', { placeholder: '0.0.0.0/0, ::/0' })}</div>`);
    fields += fold('vpn-peer-options', 'peerOptionsOpen', '预共享密钥与保活（可选）', input('presharedKey', '预共享密钥', { required: false, secret: true }) + input('keepalive', '保活间隔（秒）', { required: false, maximum: 5 }), value.peerOptionsOpen ?? Boolean(value.presharedKey));
    fields += `<p class="form-note field full">${t('多个地址或网段用逗号分隔；多个对端或高级选项可使用完整配置录入')}</p>`;
  }
  return fields;
}
function vpnAccountFields(value) {
  return `<div class="field"><label for="vpn-username">${t('用户名')}</label><input id="vpn-username" name="username" autocomplete="off" maxlength="256" value="${escape(value.username)}"></div><div class="field"><label for="vpn-password">${t('密码')}${value.hasPassword ? ` <span class="vpn-optional-label">${t('留空保留已存密码')}</span>` : ''}</label><input id="vpn-password" name="password" type="password" autocomplete="new-password" maxlength="4096" value="${escape(value.password)}"></div><div class="field full vpn-save-password"><label class="checkbox"><input id="vpn-save-password" name="savePassword" type="checkbox" ${value.savePassword ? 'checked' : ''}>${t('保存密码')}</label><span class="form-note">${t('勾选后加密保存并随配置同步；未勾选仅用于下次连接，锁定或退出后清除')}</span></div>`;
}
function renderVpnEditor() {
  const value = vpnDraft;
  const previousForm = $('#vpn-form');
  if (previousForm?.vpnDraft === value) for (const details of previousForm.querySelectorAll('[data-vpn-fold]')) value[details.dataset.vpnFold] = details.open;
  const focusedId = document.activeElement?.id;
  const scrollTop = content.scrollTop;
  const title = value.manual ? '手动添加 VPN' : value.id ? '编辑配置' : '保存 VPN 配置';
  const description = value.manual ? t('填写管理员提供的连接信息，保存到加密保险库') : `${vpnProtocolLabel(value.protocol)} · ${escape(value.endpoints.join(', '))}`;
  content.innerHTML = `<div class="panel vpn-editor"><header class="vpn-editor-heading"><h2>${t(title)}</h2><p>${description}</p></header><form id="vpn-form"><div class="form-grid vpn-form-grid"><div class="field full"><label for="vpn-name">${t('名称')}</label><input id="vpn-name" name="name" maxlength="200" required value="${escape(value.name)}"></div>${value.manual ? vpnManualFields(value) : value.protocol !== 'wireguard' ? vpnAccountFields(value) : `<p class="form-note field full">${t('WireGuard 使用配置中的密钥认证，无需用户名和密码')}</p>`}</div><p id="vpn-form-error" class="form-error" role="alert"></p><footer class="form-footer"><button type="button" class="button" data-vpn-action="cancel">${t('取消')}</button><button type="submit" class="button primary">${t('保存配置')}</button></footer></form></div>`;
  const form = $('#vpn-form');
  enhancePasswordFields(form);
  form.vpnDraft = value;
  for (const details of form.querySelectorAll('[data-vpn-fold]')) details.ontoggle = () => { if (details.isConnected && vpnDraft === value) value[details.dataset.vpnFold] = details.open; };
  form.addEventListener('invalid', event => { const details = event.target.closest('details'); if (details) details.open = true; }, true);
  form.oninput = () => { Object.assign(vpnDraft, Object.fromEntries(new FormData(form)), { savePassword: form.savePassword ? form.savePassword.checked : value.savePassword }); };
  form.onchange = event => {
    if (!value.manual || !['protocol', 'mode', 'authentication', 'tlsProtection'].includes(event.target.name)) return;
    form.oninput();
    if (event.target.name === 'protocol') { value.username = ''; value.password = ''; value.savePassword = false; value.config = ''; }
    renderVpnEditor();
  };
  form.onsubmit = async event => {
    event.preventDefault(); const submit = form.querySelector('[type=submit]'); submit.disabled = true;
    try {
      const result = await call('vpnSave', { id: value.id, token: value.token, manual: value.manual === true, value: { ...(value.manual ? Object.fromEntries(new FormData(form)) : {}), name: $('#vpn-name').value, username: $('#vpn-username')?.value || '', password: $('#vpn-password')?.value || '', savePassword: $('#vpn-save-password')?.checked || false, keepPassword: Boolean(value.hasPassword) } });
      if (!state.status?.unlocked) return;
      state.status = result.status; vpnSelectedProfile = result.id; vpnDraft = null; renderVpn();
    } catch (error) {
      if ($('#vpn-form-error')) $('#vpn-form-error').textContent = error.message;
      if (submit.isConnected) submit.disabled = false;
    }
  };
  if (focusedId && form.querySelector(`#${CSS.escape(focusedId)}`)) form.querySelector(`#${CSS.escape(focusedId)}`).focus({ preventScroll: true });
  content.scrollTop = scrollTop;
}
document.addEventListener('click', event => {
  const button = event.target.closest('[data-vpn-action]');
  if (!button || button.disabled || !state.status?.unlocked) return;
  const action = button.dataset.vpnAction;
  if (action === 'console') {
    if (vpnConnection.state === 'connecting') { vpnTerminal?.focus(); return; }
    vpnConsoleOpen = !vpnConsoleOpen;
    const panel = $('#vpn-console-panel'); panel.hidden = !vpnConsoleOpen;
    button.setAttribute('aria-expanded', String(vpnConsoleOpen)); button.innerHTML = `${icon('terminal')}${t(vpnConsoleOpen ? '收起授权终端' : '打开授权终端')}`;
    if (vpnConsoleOpen) { attachVpnTerminal(); requestAnimationFrame(() => vpnTerminal?.focus()); }
    return;
  }
  if (action === 'edit') { const item = record('vpn', button.dataset.id); vpnDraft = { ...item.value, id: item.id, password: '' }; renderVpn(); return; }
  if (action === 'cancel') { vpnDraft = null; call('vpnCancelImport').catch(() => {}); renderVpn(); return; }
  if (action === 'import') { importVpnProfile(); return; }
  if (action === 'manual') { openManualVpn(); return; }
  button.disabled = true;
  vpnActionError = '';
  (async () => {
    if (action === 'helper') {
      const remove = vpnEngines?.ovpn?.helper?.status === 'enabled';
      if ((await modal({ title: t(remove ? '移除 VPN 系统组件？' : '启用 VPN 系统组件？'), body: t(remove ? '移除后 macOS 将停止提供 VPN 连接功能，可稍后重新启用。' : '系统设置将打开，请在登录项与扩展中批准 Ternest VPN。管理员授权由系统处理。'), accept: t(remove ? '移除' : '继续') })).accepted) await call('vpnMacHelper', { action: remove ? 'unregister' : 'register' });
    } else if (action === 'setup') await call('vpnRuntimeHelp', { protocol: button.dataset.protocol });
    else if (action === 'connect') {
      const result = await call('vpnConnect', { id: button.dataset.id });
      if (!result.canceled) { updateVpnConnection(result); vpnSelectedProfile = button.dataset.id; syncVpnAuthorization(); }
    } else if (action === 'disconnect') updateVpnConnection(await call('vpnDisconnect'));
    else if (action === 'remove' && (await modal({ title: t('删除 VPN 配置？'), body: t('删除会同步到其他设备'), accept: t('删除') })).accepted) state.status = await call('remove', { type: 'vpn', id: button.dataset.id });
  })().catch(error => { vpnActionError = error.message; toast(error.message); }).finally(() => { if (state.view === 'vpn' && state.status?.unlocked) renderVpn(); });
});
window.ternest.subscribe(message => {
  if (message.event === 'locked') { vpnDraft = null; vpnConsoleOpen = false; vpnTerminal?.dispose(); vpnTerminal = null; vpnConsoleElement = null; return; }
  if (message.event !== 'vpn') return;
  vpnEventVersion++;
  const previousId = vpnConnection.id;
  const previousState = vpnConnection.state;
  const previousActive = vpnConnection.active;
  const previousError = vpnConnection.error;
  if (previousId !== message.id || vpnConnection.state !== message.state) vpnActionError = '';
  updateVpnConnection(message);
  syncVpnAuthorization();
  if (!state.status?.unlocked) return;
  if (previousId !== message.id || !previousActive && message.active) { vpnTerminal?.reset(); vpnTerminal?.write(message.output || ''); }
  else vpnTerminal?.write(message.data || '');
  if (state.view === 'vpn' && !vpnDraft && (previousId !== message.id || previousState !== message.state || previousActive !== message.active || previousError !== message.error || !$('.vpn-hero'))) renderVpnContents();
});
window.addEventListener('resize', () => { if (state.view === 'vpn' && vpnConsoleOpen && vpnConsoleElement?.isConnected && vpnTerminal) { vpnFit.fit(); window.ternest.vpnResize(vpnTerminal.cols, vpnTerminal.rows); } });
window.addEventListener('ternest-theme-change', () => { if (vpnTerminal) vpnTerminal.options.theme = window.ternestTheme.terminal(); });
