const state = { status: null, view: 'hosts', query: '', sessions: new Map(), activeSession: null, group: '', favoritesOnly: false, selectedHost: null };
const $ = selector => document.querySelector(selector);
const content = $('#content');
let settingsOpen = false;
let requestedSettingsSection = null;
let requestedCreation = null;
const settingsSectionSelectors = { appearance: '.appearance-panel', sync: '.sync-panel', security: '.security-panel', 'local-terminal': '.local-terminal-panel' };
let managementView = 'hosts';
let workspaceNavigation = 0;
const escape = value => String(value ?? '').replace(/[&<>'"]/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' }[character]));
const icon = name => window.ternestIcons[name] || '';
function enhancePasswordFields(root) {
  for (const input of root.querySelectorAll('input[type="password"]')) {
    if (input.parentElement.classList.contains('password-input')) continue;
    const wrapper = document.createElement('div');
    wrapper.className = 'password-input';
    input.before(wrapper);
    wrapper.append(input);
    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'password-toggle';
    toggle.setAttribute('aria-controls', input.id);
    const update = visible => {
      input.type = visible ? 'text' : 'password';
      toggle.setAttribute('aria-label', t(visible ? '隐藏密码' : '显示密码'));
      toggle.setAttribute('aria-pressed', String(visible));
      toggle.innerHTML = icon(visible ? 'eye-off' : 'eye');
    };
    update(false);
    toggle.addEventListener('pointerdown', event => { if (event.button === 0) event.preventDefault(); });
    toggle.addEventListener('click', () => {
      const { selectionStart, selectionEnd, selectionDirection } = input;
      update(input.type === 'password');
      input.getBoundingClientRect();
      input.setSelectionRange(selectionStart, selectionEnd, selectionDirection);
    });
    wrapper.append(toggle);
  }
}
window.ternestI18n.captureShell();
let editingHostId;
document.querySelectorAll('[data-icon]').forEach(element => { element.innerHTML = icon(element.dataset.icon); });
let toastTimer;
let refreshing = false;
let editing = false;
let openingLocal = false;
const pendingHostFavorites = new Set();
let lockedWorkspace = null;
function restoreWorkspace() {
  if (lockedWorkspace) {
    Object.assign(state, lockedWorkspace);
    lockedWorkspace = null;
  } else state.view = 'hosts';
  if (requestedSettingsSection) { state.view = 'sync'; settingsOpen = true; }
  $('#search').value = state.query;
  render(); fitActiveTerminal();
  window.dispatchEvent(new Event('ternest-unlocked'));
  if (requestedCreation) {
    const pending = requestedCreation; requestedCreation = null;
    createFromMenu(pending.view, pending.creation).catch(error => toast(error.message));
  }
}
function toast(message) {
  $('#toast').textContent = message; $('#toast').classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => $('#toast').classList.remove('show'), 4500);
}
async function call(action, payload) {
  const result = await window.ternest.call(action, payload);
  if (!result.ok) throw new Error(t(result.error));
  return result.data;
}
function records(type) { return state.status?.records?.filter(item => item.type === type) || []; }
function record(type, id) { return records(type).find(item => item.id === id); }
function sessionTitle(session) { return session.kind === 'local' ? session.title.replace(/^本机 /, `${t('本机')} `) : session.title; }
function focusedWorkspace() { return Boolean(state.status?.unlocked && ['terminal', 'sftp'].includes(state.view)); }
function button(text, action, id = '', style = '') { return `<button class="button ${style}" data-action="${action}" data-id="${id}">${text}</button>`; }
function setHeading(eyebrow, title, canCreate = false, isForm = editing) {
  content.dataset.view = state.status?.unlocked ? state.view : 'locked';
  $('#view-eyebrow').textContent = eyebrow; $('#view-title').textContent = title;
  $('#new-button').hidden = !canCreate; $('#lock-button').hidden = !state.status?.unlocked;
  $('#vpn-manual-button').hidden = state.view !== 'vpn' || !canCreate || !state.status?.unlocked || isForm;
  $('#new-button').innerHTML = `${icon('plus')}${t(({ vpn: '导入配置', forwards: '新建转发规则', keys: '导入私钥', snippets: '新建命令片段' })[state.view] || '新建主机')}`;
  $('#search').placeholder = t(({ vpn: '搜索 VPN 名称或服务器', forwards: '搜索规则、主机或地址', keys: '搜索密钥名称或指纹', snippets: '搜索片段名称或命令' })[state.view] || '搜索主机、地址或分组');
  $('.search').hidden = !['hosts', 'forwards', 'keys', 'snippets', 'vpn'].includes(state.view) || !state.status?.unlocked || isForm;
  $('#search').disabled = isForm;
  $('.page-heading').hidden = ['hosts', 'forwards', 'keys', 'snippets', 'vpn'].includes(state.view) && !isForm;
  $('.topbar').hidden = focusedWorkspace() || state.view === 'sync';
}
function updateChrome() {
  $('#host-count').textContent = records('host').length;
  $('#sync-state').textContent = !state.status?.unlocked ? t('保险库已锁定') : !state.status.preferences?.syncEnabled ? t('同步已关闭') : state.status.syncError ? t('同步需要处理') : state.status.syncDirectory ? t('加密同步已开启') : t('仅保存在本机');
  document.querySelectorAll('.nav-item, .sidebar-settings').forEach(item => item.classList.toggle('active', item.dataset.view === state.view));
  document.querySelectorAll('.nav-item, .sidebar-settings').forEach(item => item.setAttribute('aria-current', item.dataset.view === state.view ? 'page' : 'false'));
  const remoteCount = [...state.sessions.values()].filter(session => session.connected && session.kind !== 'local').length;
  const localCount = [...state.sessions.values()].filter(session => session.connected && session.kind === 'local').length;
  $('#session-count').textContent = state.sessions.size;
  $('#vault-dot').className = `status-dot${!state.status?.unlocked ? ' pending' : state.status.syncError ? ' error' : ''}`;
  $('#workspace-status').innerHTML = `${icon(state.status?.unlocked ? 'shield-check' : 'lock-keyhole')}<span>${state.status?.unlocked ? t('保险库已解锁 · 本地加密保存') : t('保险库已锁定')}</span>`;
  $('#connection-status').innerHTML = `${icon('network')}<span>${[remoteCount ? h`${remoteCount} 个 SSH 连接` : '', localCount ? h`${localCount} 个本机终端` : ''].filter(Boolean).join(' · ') || t('尚无连接')}</span>`;
  $('#session-nav').innerHTML = state.sessions.size ? [...state.sessions].map(([id, session]) => h`<div class="session-link ${state.activeSession === id && ['terminal', 'sftp'].includes(state.view) ? 'active' : ''}"><button class="session-open" data-session="${id}" title="${escape(sessionTitle(session))}"><span class="status-dot ${session.connected ? '' : 'pending'}"></span><span>${escape(sessionTitle(session))}</span></button><button class="session-close" data-close="${id}" aria-label="关闭 ${escape(sessionTitle(session))} 会话">${icon('x')}</button></div>`).join('') : t('<div class="session-empty">连接主机后，会话会显示在这里</div>');
  $('#app').classList.toggle('workspace-focus', focusedWorkspace());
  $('#app').classList.toggle('workspace-locked', !state.status?.unlocked && state.view !== 'sync');
  $('.statusbar').hidden = focusedWorkspace();
  $('#app').dataset.activeView = state.view;
  $('#workspace-tabbar').hidden = !state.status?.unlocked && state.view !== 'sync';
  $('#local-terminal-button').disabled = openingLocal;
  renderWorkspaceTabs();
  const active = state.sessions.get(state.activeSession);
  const showModes = focusedWorkspace() && active && active.kind !== 'local';
  $('#workspace-mode').hidden = !showModes;
  $('#workspace-mode').innerHTML = showModes ? `<button data-action="workspace-terminal" title="${t('切换到终端')}" aria-pressed="${state.view === 'terminal'}">${icon('terminal')}<span>${t('终端')}</span></button><button data-action="open-sftp" title="${t('打开服务器文件管理')}" aria-pressed="${state.view === 'sftp'}" ${!active.connected ? 'disabled' : ''}>${icon('folder')}<span>SFTP</span></button>` : '';
  if (!state.status?.unlocked) {
    $('#session-nav').replaceChildren();
    if (state.view !== 'sync') $('#workspace-tabs').replaceChildren();
    $('#session-count').textContent = '0'; $('#connection-status').textContent = t('保险库已锁定');
  }
}
function renderWorkspaceTabs() {
  const homeSelected = ['hosts', 'forwards', 'vpn', 'keys', 'snippets'].includes(state.view) && !editing;
  const home = ({ forwards: ['network', '端口转发'], vpn: ['shield-check', 'VPN'], keys: ['key-round', '密钥'], snippets: ['square-terminal', '命令片段'] })[managementView] || ['server', '全部主机'];
  $('#workspace-tabs').innerHTML = `<button class="workspace-tab home-tab ${homeSelected ? 'active' : ''}" role="tab" id="hosts-tab" data-action="hosts-home" aria-selected="${homeSelected}" tabindex="${homeSelected ? 0 : -1}">${icon(home[0])}<span>${t(home[1])}</span></button>${[...state.sessions].map(([id, session]) => {
    const selected = state.activeSession === id && ['terminal', 'sftp'].includes(state.view);
    return h`<div class="workspace-session-tab ${selected ? 'active' : ''}"><button class="workspace-tab" role="tab" data-action="session" data-id="${id}" aria-selected="${selected}" tabindex="${selected ? 0 : -1}" title="${escape(sessionTitle(session))}${session.kind === 'local' ? t(' · 本机终端') : ' · SSH'}">${icon(session.kind === 'local' ? 'terminal' : 'server')}<span>${escape(sessionTitle(session))}</span><span class="status-dot ${session.connected ? '' : 'pending'}"></span></button><button class="workspace-tab-close" data-action="close-session" data-id="${id}" aria-label="关闭 ${escape(sessionTitle(session))} 页签">${icon('x')}</button></div>`;
  }).join('')}`;
  if (!state.status?.unlocked) $('#workspace-tabs').replaceChildren();
  if (settingsOpen || state.view === 'sync') $('#workspace-tabs').insertAdjacentHTML('beforeend', `<div class="workspace-session-tab ${state.view === 'sync' ? 'active' : ''}"><button class="workspace-tab" role="tab" id="settings-tab" data-action="settings" aria-selected="${state.view === 'sync'}" tabindex="${state.view === 'sync' ? 0 : -1}">${icon('settings-2')}<span>${t('设置')}</span></button><button class="workspace-tab-close" data-action="close-settings" aria-label="${t('关闭设置页签')}">${icon('x')}</button></div>`);
  if (!$('#workspace-tabs [role=tab][tabindex="0"]') && $('#hosts-tab')) $('#hosts-tab').tabIndex = 0;
}
function fitActiveTerminal() {
  if (state.view !== 'terminal') return;
  requestAnimationFrame(() => {
    const session = state.sessions.get(state.activeSession);
    if (session?.opened && session.element.isConnected) session.fit.fit();
  });
}
async function refresh(renderPage = true) {
  if (refreshing) return;
  refreshing = true;
  try { state.status = await call('status'); updateChrome(); if (renderPage && !editing) render(); } finally { refreshing = false; }
}
function setView(view) {
  workspaceNavigation++;
  document.querySelector('.file-context-menu')?.remove();
  state.view = view; editing = false; state.query = ''; $('#search').value = '';
  if (['hosts', 'forwards', 'vpn', 'keys', 'snippets'].includes(view)) managementView = view;
  if (view === 'sync') settingsOpen = true;
  if (['terminal', 'sftp'].includes(view)) {
    const session = state.sessions.get(state.activeSession);
    if (session && (session.kind !== 'local' || view === 'terminal')) session.workspaceView = view;
  }
  updateChrome(); render(); fitActiveTerminal();
  if (['terminal', 'sftp', 'forwards'].includes(view)) $('#workspace-tabs [role=tab][aria-selected="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}
async function openWorkspaceView(view) {
  const navigation = ++workspaceNavigation;
  const id = state.activeSession;
  const session = state.sessions.get(id);
  if (session?.connected && session.kind !== 'local') {
    if (view === 'sftp' && session.workspaceView !== 'sftp') {
      const directory = await call('shellDirectory', { id });
      if (state.activeSession !== id || !state.status?.unlocked || navigation !== workspaceNavigation) return;
      session.terminalDirectory = directory.path;
      session.directorySyncSupported = directory.supported;
      session.followTerminalDirectory = true;
    }
    if (view === 'terminal' && session.workspaceView === 'sftp') {
      const files = fileView(id);
      while (files.loading && files.directoryRequest) {
        await files.directoryRequest.catch(() => {});
        if (state.activeSession !== id || !state.status?.unlocked || navigation !== workspaceNavigation) return;
      }
      const directory = files.listing?.path;
      if (directory && session.directorySyncSupported) {
        const result = await call('shellChangeDirectory', { id, path: directory });
        if (result.pending) toast(t('终端正在运行程序或有未提交的输入，返回命令提示符后同步目录'));
      }
    }
  }
  if (state.activeSession === id && state.status?.unlocked && navigation === workspaceNavigation) setView(view);
}
async function createFromMenu(view, creation) {
  if (!state.status?.unlocked) {
    requestedCreation = {view, creation};
    setView('hosts');
    return;
  }
  setView(view);
  if (creation === 'host') renderHostForm();
  else if (creation === 'forward') openForwardEditor();
  else if (creation === 'vpn-import') await importVpnProfile();
  else if (creation === 'vpn-manual') openManualVpn();
  else if (creation === 'key' || creation === 'snippet') openLibraryForm(view);
}
function render() {
  updateChrome();
  if (state.view === 'sync') return renderSync();
  if (!state.status?.unlocked) return renderLocked();
  if (state.view === 'terminal') return renderTerminal();
  if (state.view === 'sftp') return renderSftp();
  if (state.view === 'forwards') return renderForwards();
  if (state.view === 'vpn') return renderVpn();
  if (state.view === 'keys') return renderKeys();
  if (state.view === 'snippets') return renderSnippets();
  renderHosts();
}
function renderLocked() {
  setHeading('Ternest', state.status?.exists ? t('解锁保险库') : t('创建保险库'));
  const exists = state.status?.exists;
  content.innerHTML = h`<div class="welcome"><div class="welcome-copy"><div class="welcome-symbol">${icon('shield-check')}</div><p class="welcome-kicker">本地保险库</p><h2>${exists ? t('解锁服务器工作台') : t('把连接资料留在自己手中')}</h2><p>主机、私钥与命令片段加密保存在本机。使用同一个主口令，在自己的设备之间同步。</p><div class="welcome-route">${icon('hard-drive')}<span>本机加密保存</span>${icon('arrow-right')}${icon('server')}</div></div><form id="unlock-form" class="unlock-form"><div class="field"><label for="vault-password">主口令${exists ? '' : t('（至少 6 个字符）')}</label><input id="vault-password" name="password" type="password" autocomplete="${exists ? 'current-password' : 'new-password'}" required minlength="${exists ? '1' : '6'}" maxlength="4096" autofocus></div>${exists ? '' : t('<div class="field"><label for="confirm-password">再次输入主口令</label><input id="confirm-password" name="confirmation" type="password" autocomplete="new-password" maxlength="4096"></div>')}<button class="button primary" type="submit">${exists ? t('解锁保险库') : t('创建保险库')}</button>${exists ? '' : t('<button class="text-button" type="button" data-action="restore">已有其他设备？从加密文件恢复</button>')}<p class="form-note">主口令无法找回，请另行妥善保管</p><p class="form-error" id="unlock-error" role="alert"></p></form></div>`;
  enhancePasswordFields(content);
  $('#unlock-form').onsubmit = async event => {
    event.preventDefault();
    if (!exists && event.target.confirmation.value !== event.target.password.value) { $('#unlock-error').textContent = t('两次输入的口令不一致'); return; }
    const submit = event.target.querySelector('[type=submit]'); submit.disabled = true;
    try {
      state.status = await call(exists ? 'unlock' : 'create', { password: event.target.password.value });
      restoreWorkspace(); toast(exists ? t('保险库已解锁') : t('保险库已创建'));
    } catch (error) { $('#unlock-error').textContent = error.message; submit.disabled = false; }
  };
  if (lockedWorkspace) $('#unlock-form').insertAdjacentHTML('afterbegin', `<p class="form-note">${t('已保留工作台状态，验证口令后恢复')}</p>`);
}
function renderHosts() {
  const focusedFavorite = document.activeElement?.closest('.host-favorite, #favorite-filter');
  setHeading(t('工作空间'), t('所有主机'), true);
  const query = state.query.toLowerCase();
  const groups = [...new Set(records('host').map(item => item.value.group).filter(Boolean))].sort();
  const list = records('host').filter(item => (!state.favoritesOnly || item.value.favorite) && (!state.group || item.value.group === state.group) && [item.value.name, item.value.address, item.value.group, item.value.username].join(' ').toLowerCase().includes(query)).sort((first, second) => first.value.name.localeCompare(second.value.name, window.ternestI18n.language, { numeric: true }));
  if (!list.some(item => item.id === state.selectedHost)) state.selectedHost = list[0]?.id || null;
  const selected = list.find(item => item.id === state.selectedHost);
  const filterBar = h`<div class="list-header host-list-header"><div class="list-title"><strong>连接资料</strong><span>${list.length} 台主机</span></div><div class="host-list-filters"><button id="favorite-filter" class="button favorite-filter" type="button" aria-pressed="${state.favoritesOnly}">${icon('star')}仅看收藏</button><label>分组 <select id="group-filter" aria-label="筛选分组"><option value="">所有分组</option>${groups.map(group => `<option ${group === state.group ? 'selected' : ''}>${escape(group)}</option>`).join('')}</select></label></div></div>`;
  const table = h`<div class="hosts-workspace"><div><div class="host-table-wrap"><table class="host-table" aria-label="主机连接资料"><thead><tr><th>主机 / 地址</th><th>分组</th><th class="host-auth-heading">认证</th><th>操作</th></tr></thead><tbody>${list.map(hostTableRow).join('')}</tbody></table></div><div class="list-footnote host-list-footnote">${icon('shield-check')}<span>直连服务器 · 首次连接时核对服务器指纹</span></div></div>${hostInspector(selected)}</div>`;
  const empty = `<div class="empty"><div class="empty-illustration">${icon(state.favoritesOnly ? 'star' : 'server')}</div><div><h2>${query || state.group ? t('没有匹配的主机') : state.favoritesOnly ? t('收藏常用的服务器') : t('添加第一台服务器')}</h2><p>${query || state.group ? t('试试其他名称、地址或分组') : state.favoritesOnly ? t('点击主机名称后的五角星，将常用主机加入收藏') : t('填写地址和认证方式，连接资料会加密保存在本机')}</p>${button(h`${icon('plus')}新建主机`, 'new', '', 'primary')}</div></div>`;
  content.innerHTML = filterBar + (list.length ? table : empty);
  $('#group-filter').onchange = event => { state.group = event.target.value; renderHosts(); };
  $('#favorite-filter').onclick = () => { state.favoritesOnly = !state.favoritesOnly; renderHosts(); $('#favorite-filter').focus({ preventScroll: true }); };
  content.querySelectorAll('[data-host]').forEach(row => {
    const select = () => { state.selectedHost = row.dataset.host; renderHosts(); content.querySelector(`[data-host="${state.selectedHost}"]`)?.focus({ preventScroll: true }); };
    row.onclick = event => { if (!event.target.closest('button')) select(); };
    row.onkeydown = event => {
      if (event.target !== row) return;
      if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); select(); }
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        const index = list.findIndex(item => item.id === row.dataset.host);
        state.selectedHost = list[Math.max(0, Math.min(list.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1)))].id;
        renderHosts(); content.querySelector(`[data-host="${state.selectedHost}"]`)?.focus({ preventScroll: true });
      }
    };
  });
  if (focusedFavorite) (content.querySelector(`.host-favorite[data-id="${focusedFavorite.dataset.id}"]`) || $('#favorite-filter')).focus({ preventScroll: true });
}
async function toggleHostFavorite(id) {
  const item = record('host', id);
  if (!item || pendingHostFavorites.has(id)) return;
  const control = content.querySelector(`.host-favorite[data-id="${id}"]`);
  const restoreFocus = document.activeElement === control;
  pendingHostFavorites.add(id);
  if (control) control.disabled = true;
  try {
    const result = await call('favoriteHost', { id, favorite: !item.value.favorite });
    if (state.status?.unlocked) state.status = result;
  } finally {
    pendingHostFavorites.delete(id);
    if (state.status?.unlocked && state.view === 'hosts' && !editing) {
      renderHosts();
      if (restoreFocus) (content.querySelector(`.host-favorite[data-id="${id}"]`) || $('#favorite-filter')).focus({ preventScroll: true });
    }
  }
}
function hostTableRow(item) {
  return h`<tr class="host-row ${item.id === state.selectedHost ? 'selected' : ''}" data-host="${item.id}" tabindex="0" aria-label="查看 ${escape(item.value.name)} 的连接资料" aria-current="${item.id === state.selectedHost ? 'true' : 'false'}">
    <td><div class="host-identity"><span class="host-icon">${icon('server')}</span><div><div class="host-name"><span class="host-label" title="${escape(item.value.name)}">${escape(item.value.name)}</span><button class="host-favorite" type="button" data-action="favorite-host" data-id="${item.id}" aria-pressed="${Boolean(item.value.favorite)}" aria-label="${t(item.value.favorite ? '取消收藏' : '加入收藏')}" ${pendingHostFavorites.has(item.id) ? 'disabled' : ''}>${icon('star')}</button></div><div class="host-meta" title="${escape(item.value.username)}@${escape(item.value.address)}:${item.value.port}">${escape(item.value.username)}@${escape(item.value.address)}:${item.value.port}</div></div></div></td>
    <td>${item.value.group ? `<span class="group-tag">${escape(item.value.group)}</span>` : t('<span class="row-detail">未分组</span>')}</td>
    <td class="host-auth">${authenticationName(item.value.auth)}</td>
    <td><div class="row-actions"><button data-action="connect" data-id="${item.id}">连接${icon('arrow-right')}</button><button data-action="edit" data-id="${item.id}" title="编辑主机" aria-label="编辑 ${escape(item.value.name)}">${icon('pencil')}</button><button data-action="remove-host" data-id="${item.id}" title="删除主机" aria-label="删除 ${escape(item.value.name)}">${icon('trash-2')}</button></div></td>
  </tr>`;
}
function authenticationName(auth) { return auth === 'key' ? t('SSH 私钥') : auth === 'agent' ? 'SSH Agent' : t('密码'); }
function hostInspector(item) {
  if (!item) return '';
  const host = item.value;
  const active = [...state.sessions.values()].filter(session => session.hostId === item.id && session.connected).length;
  return h`<aside class="host-inspector" aria-label="所选主机详情"><div class="inspector-heading">${icon('server')}<h2 class="inspector-title">${escape(host.name)}</h2><span class="inspector-label">${active ? h`${active} 个会话已连接` : t('连接资料')}</span></div><div class="inspector-body"><dl class="host-facts"><div><dt>地址</dt><dd class="mono">${escape(host.address)}</dd></div><div><dt>端口</dt><dd class="mono">${host.port}</dd></div><div><dt>用户</dt><dd class="mono">${escape(host.username)}</dd></div><div><dt>认证</dt><dd>${authenticationName(host.auth)}</dd></div><div><dt>分组</dt><dd>${escape(host.group || t('未分组'))}</dd></div>${host.auth === 'key' ? h`<div><dt>私钥</dt><dd>${escape(record('key', host.keyId)?.value.name || t('私钥未找到'))}</dd></div>` : ''}</dl><div class="host-note"><span class="inspector-label">备注</span><p>${escape(host.notes || t('尚未添加备注'))}</p></div></div><div class="inspector-actions">${button(h`${icon('terminal')}打开终端`, 'connect', item.id, 'primary')}${button(h`${icon('pencil')}编辑连接资料`, 'edit', item.id)}</div><div class="inspector-footer">${icon('shield-check')}<span>资料已在本地加密保存</span></div></aside>`;
}
function renderHostForm(id) {
  editingHostId = id;
  const item = id ? record('host', id) : null;
  editing = true;
  setHeading(t('主机管理'), item ? t('编辑主机') : t('新建主机'));
  content.innerHTML = h`<div class="panel"><h2>${item ? t('更新连接资料') : t('添加一台主机')}</h2><p>资料保存在加密保险库内。主机密码也可以留空，在每次连接时输入。</p><form id="host-form"><div class="form-grid">
    <div class="field"><label for="host-name">名称</label><input id="host-name" name="name" required maxlength="200" value="${escape(item?.value.name)}" placeholder="例如：开发服务器"></div>
    <div class="field"><label for="host-group">分组</label><input id="host-group" name="group" maxlength="200" value="${escape(item?.value.group)}" placeholder="例如：生产环境"></div>
    <div class="field"><label for="host-address">地址</label><input id="host-address" name="address" required maxlength="253" value="${escape(item?.value.address)}" placeholder="server.example.com"></div>
    <div class="field"><label for="host-port">端口</label><input id="host-port" name="port" required type="number" min="1" max="65535" value="${item?.value.port || 22}"></div>
    <div class="field"><label for="host-user">用户名</label><input id="host-user" name="username" required maxlength="100" value="${escape(item?.value.username)}" placeholder="例如：ubuntu"></div>
    <div class="field"><label for="host-auth">认证方式</label><select id="host-auth" name="auth">${[['password', t('密码')], ['key', t('SSH 私钥')], ['agent', 'SSH Agent']].map(([value, label]) => `<option value="${value}" ${item?.value.auth === value ? 'selected' : ''}>${label}</option>`).join('')}</select></div>
    <div class="field full" id="password-field"><label for="host-password">密码${item?.value.hasPassword ? t('（留空保留已存密码）') : t('（可留空）')}</label><input id="host-password" name="password" type="password" maxlength="4096" autocomplete="new-password">${item?.value.hasPassword ? t('<label class="checkbox"><input type="checkbox" name="clearPassword">清除已保存密码，连接时输入</label>') : ''}</div>
    <div class="field full" id="key-field"><label for="host-key">已保存私钥</label><select id="host-key" name="keyId"><option value="">选择私钥</option>${records('key').map(key => `<option value="${key.id}" ${item?.value.keyId === key.id ? 'selected' : ''}>${escape(key.value.name)}</option>`).join('')}</select><span class="form-note">可以先在左侧“密钥”中导入私钥。</span></div>
    <div class="field full"><label class="checkbox"><input type="checkbox" name="favorite" ${item?.value.favorite ? 'checked' : ''}> 加入收藏</label></div>
    <div class="field full"><label for="host-notes">备注</label><textarea id="host-notes" name="notes" maxlength="4000">${escape(item?.value.notes)}</textarea></div>
    </div><p class="form-error" id="host-error" role="alert"></p><div class="form-footer"><button type="button" class="button" data-action="cancel-form">取消</button><button class="button primary" type="submit">保存主机</button></div></form></div>`;
  const form = $('#host-form');
  enhancePasswordFields(form);
  const updateAuth = () => { $('#password-field').hidden = form.auth.value !== 'password'; $('#key-field').hidden = form.auth.value !== 'key'; };
  form.auth.onchange = updateAuth; updateAuth();
  form.onsubmit = async event => {
    event.preventDefault(); const value = Object.fromEntries(new FormData(form)); value.favorite = form.favorite.checked; value.port = Number(value.port); value.keepPassword = !form.clearPassword?.checked;
    const submit = form.querySelector('[type=submit]'); submit.disabled = true;
    try { await call('save', { type: 'host', id, value }); editing = false; await refresh(); toast(t('主机已保存')); } catch (error) { $('#host-error').textContent = error.message; submit.disabled = false; }
  };
}
function renderKeys() {
  renderLibrary('keys');
}
function renderSnippets() {
  renderLibrary('snippets');
}
function renderSync() {
  if (!state.status) return;
  setHeading('Ternest', t('设置'));
  const preferences = state.status.preferences || {};
  content.innerHTML = h`<div class="panel appearance-panel"><h2>外观</h2><div class="settings-row"><div><strong>主题</strong><span>自动模式跟随系统外观，偏好仅保存在这台设备</span></div><select id="theme-preference" aria-label="主题"><option value="light">浅色</option><option value="dark">深色</option><option value="system">自动（跟随系统）</option></select></div></div><div class="panel sync-panel"><h2>加密文件同步</h2><p>选择 Syncthing、网盘或共享目录中的文件夹。同步开启后按设定间隔检查，保存资料后也会尝试同步。</p>
    <div class="settings-row"><div><label for="sync-enabled">启用同步</label><span>关闭后仅保存在本机，保留已选择的同步文件夹</span></div><input class="settings-switch" id="sync-enabled" type="checkbox" role="switch" aria-label="${t('启用同步')}" ${preferences.syncEnabled ? 'checked' : ''}></div>
    <div class="settings-row"><div><label for="sync-interval">自动同步频率</label><span>仅在保险库解锁时按所选频率同步</span></div><select id="sync-interval" aria-label="${t('自动同步频率')}" ${preferences.syncEnabled ? '' : 'disabled'}>${[1, 5, 10, 15, 30, 60].map(minutes => `<option value="${minutes}" ${preferences.syncIntervalSeconds === minutes * 60 ? 'selected' : ''}>${minutes} ${t('分钟')}</option>`).join('')}</select></div>
    <div class="settings-row"><div><strong>同步文件夹</strong><span class="break-path">${state.status.syncDirectory ? escape(state.status.syncDirectory) : t('尚未选择，仅保存在本机')}</span></div>${button(state.status.syncDirectory ? t('更换文件夹') : t('选择文件夹'), 'choose-sync')}</div>
    <div class="settings-row"><div><strong>同步状态</strong><span class="${state.status.syncError ? 'danger' : ''}">${state.status.syncError ? escape(state.status.syncError) : state.status.lastSync ? h`上次完成 ${new Date(state.status.lastSync).toLocaleString(window.ternestI18n.language)}` : t('等待第一次同步')}</span></div>${button(t('现在同步'), 'sync-now')}</div>
    <div class="settings-row"><div><strong>备份或添加设备</strong><span>导出加密文件，在新设备首次启动时恢复，并使用相同主口令</span></div>${button(t('导出加密文件'), 'export')}</div>
    <div class="settings-row"><div><strong>保险库标识</strong><span class="mono">${escape(state.status.vaultId)}</span></div></div>
    <div class="info-note">在另一台设备：从导出的 .ternest 文件恢复，选择该设备上的同一同步文件夹。每台设备写入自己的密文文件；同一记录同时编辑时，按逻辑版本与设备标识确定最终版本。删除也会同步。请保留独立备份。</div>
    </div><div class="panel security-panel"><h2>锁定工作台</h2><div class="settings-row"><div><label for="auto-lock-minutes">自动锁定时间</label><span>在 Ternest 内无鼠标或键盘操作达到设定时间后锁定</span></div><select id="auto-lock-minutes" aria-label="${t('自动锁定时间')}">${Array.from({ length: 30 }, (_, index) => index + 1).map(minutes => `<option value="${minutes}" ${preferences.autoLockEnabled && preferences.autoLockMinutes === minutes ? 'selected' : ''}>${minutes} ${t('分钟')}</option>`).join('')}<option value="never" ${!preferences.autoLockEnabled ? 'selected' : ''}>${t('从不')}</option></select></div><p class="form-note">系统锁屏时仍会锁定工作台</p></div><p id="preferences-error" class="form-error" role="alert"></p>`;
  $('#theme-preference').value = window.ternestTheme.preference;
  $('#theme-preference').onchange = event => window.ternestTheme.set(event.target.value);
  const languageRow = document.createElement('div');
  languageRow.className = 'settings-row';
  languageRow.innerHTML = h`<div><strong>语言</strong><span>界面语言仅保存在这台设备</span></div><select id="language-preference" aria-label="${t('语言')}"><option value="zh-CN">中文</option><option value="en">English</option></select>`;
  $('.appearance-panel').append(languageRow);
  $('#language-preference').value = window.ternestI18n.language;
  $('#language-preference').onchange = event => window.ternestI18n.set(event.target.value);
  for (const id of ['sync-enabled', 'sync-interval', 'auto-lock-minutes']) {
    const input = document.getElementById(id);
    input.onchange = async () => {
      if (!input.reportValidity()) return;
      const patch = id === 'sync-enabled' ? { syncEnabled: input.checked } : id === 'sync-interval' ? { syncIntervalSeconds: Number(input.value) * 60 } : { autoLockEnabled: input.value !== 'never', autoLockMinutes: input.value === 'never' ? preferences.autoLockMinutes : Number(input.value) };
      input.disabled = true;
      try { state.status = await call('preferences', patch); if (state.view === 'sync') { renderSync(); updateChrome(); } }
      catch (error) { if ($('#preferences-error')) $('#preferences-error').textContent = error.message; input.disabled = false; }
    };
  }
  $('[data-action=sync-now]').disabled = !preferences.syncEnabled || !state.status.syncDirectory;
  if (state.status?.unlocked) { renderLocalTerminalSettings(); renderAboutSettings(); }
  if (!state.status?.unlocked) {
    $('.sync-panel').remove(); $('.security-panel').remove(); $('#preferences-error').remove();
    content.insertAdjacentHTML('beforeend', `<div class="panel"><p>${t('解锁保险库以管理同步与连接资料')}</p>${button(t('解锁保险库'), 'hosts-home')}</div>`);
  }
  const section = requestedSettingsSection && content.querySelector(settingsSectionSelectors[requestedSettingsSection]);
  if (section) {
    requestedSettingsSection = null;
    section.scrollIntoView({ block: 'start' });
    const heading = section.querySelector('h2');
    heading.tabIndex = -1;
    heading.focus({ preventScroll: true });
  }
}
function renderTerminal() {
  const active = state.sessions.get(state.activeSession);
  setHeading(t('终端'), (active ? sessionTitle(active) : '') || t('SSH 会话'));
  content.innerHTML = h`<div class="terminal-shell" data-state="${active?.error ? 'error' : active?.connected ? 'connected' : 'ended'}"><div id="terminal-mount"></div><div class="terminal-status"><span>${active?.error ? escape(active.error) : active?.connected ? active.kind === 'local' ? t('本机终端已启动') : t('SSH 连接已建立') : active?.closed ? t('会话已结束') : t('正在连接服务器…')}</span></div></div>`;
  if (!active) return;
  $('#terminal-mount').append(active.element);
  if (!active.opened) { active.terminal.open(active.element); active.opened = true; }
  requestAnimationFrame(() => {
    if (!active.element.isConnected) return;
    active.fit.fit(); active.terminal.refresh(0, active.terminal.rows - 1);
    if (!document.activeElement.closest('#workspace-tabs')) active.terminal.focus();
  });
}
function createTerminal(id, title) {
  const terminal = new Terminal({ cursorBlink: false, fontFamily: window.ternest.platform === 'darwin' ? '"SFMono-Regular", Menlo, monospace' : window.ternest.platform === 'win32' ? 'Consolas, "Cascadia Mono", monospace' : '"Liberation Mono", monospace', fontSize: 14, lineHeight: 1.35, scrollback: 6000, allowProposedApi: false, theme: window.ternestTheme.terminal() });
  const fit = new FitAddon.FitAddon(); terminal.loadAddon(fit);
  const element = document.createElement('div'); element.className = 'terminal-container';
  const session = { terminal, fit, element, title, kind: 'ssh', connected: false, closed: false, opened: false };
  terminal.onData(data => { if (session.connected) window.ternest.input(id, data); });
  terminal.onResize(({ cols, rows }) => window.ternest.resize(id, cols, rows));
  terminal.onSelectionChange(() => {
    if (session.kind !== 'local' || !state.status?.unlocked || !state.status.preferences?.localTerminalCopyPaste) return;
    const text = terminal.getSelection();
    if (text) call('localClipboardWrite', { id, text }).catch(error => toast(error.message));
  });
  element.addEventListener('contextmenu', event => {
    if (session.kind !== 'local' || !state.status?.unlocked || !state.status.preferences?.localTerminalCopyPaste) return;
    event.preventDefault();
    call('localClipboardRead', { id }).then(({ text }) => { if (state.status?.unlocked && session.connected) terminal.paste(text); }).catch(error => toast(error.message));
  });
  terminal.onBell(() => { if (session.kind === 'local' && state.status?.unlocked && state.status.preferences?.localTerminalBell) call('localTerminalBell', { id }).catch(() => {}); });
  terminal.attachCustomKeyEventHandler(event => {
    if (event.type === 'keydown' && (event.ctrlKey || event.metaKey) && event.shiftKey && event.code === 'KeyV') {
      navigator.clipboard.readText().then(text => terminal.paste(text)).catch(() => toast(t('请使用终端右键菜单或系统粘贴快捷键'))); return false;
    }
    if (event.type === 'keydown' && (event.ctrlKey || event.metaKey) && event.shiftKey && event.code === 'KeyC') {
      navigator.clipboard.writeText(terminal.getSelection()).catch(() => {}); return false;
    }
    return true;
  });
  state.sessions.set(id, session); state.activeSession = id;
}
async function credentialDialog(host) {
  const password = host.auth === 'password' && !host.hasPassword;
  if (!password && host.auth !== 'key') return {};
  const result = await modal({ title: password ? t('输入 SSH 密码') : t('私钥口令'), body: password ? h`连接 ${host.username}@${host.address}。本次输入只用于此会话。` : t('如果私钥没有加密，留空后连接。口令只用于此会话。'), input: true, inputLabel: password ? t('SSH 密码') : t('私钥口令'), accept: t('连接') });
  if (!result.accepted) return null;
  return password ? { password: result.value } : { passphrase: result.value };
}
async function connect(id) {
  const item = record('host', id); if (!item) return;
  const credentials = await credentialDialog(item.value); if (!credentials) return;
  const result = await call('connect', { id, ...credentials });
  createTerminal(result.id, result.title); state.sessions.get(result.id).hostId = id; setView('terminal');
}
async function connectLocal() {
  if (openingLocal) return;
  openingLocal = true; updateChrome();
  let result;
  try {
    result = await call('connectLocal');
    createTerminal(result.id, result.title);
    const session = state.sessions.get(result.id);
    session.kind = 'local'; session.connected = true;
    applyLocalTerminalSettings(session);
    setView('terminal');
    await call('attachLocal', { id: result.id });
  } catch (error) {
    if (result) { await call('disconnect', { id: result.id }).catch(() => {}); state.sessions.get(result.id)?.terminal.dispose(); state.sessions.delete(result.id); }
    if (result && state.activeSession === result.id) state.activeSession = [...state.sessions.keys()].at(-1) || null;
    if (state.view === 'terminal') setView(state.sessions.size ? 'terminal' : 'hosts');
    throw error;
  } finally { openingLocal = false; updateChrome(); }
}
async function closeSession(id) {
  await call('disconnect', { id });
  const session = state.sessions.get(id); session?.terminal.dispose(); state.sessions.delete(id);
  const connected = [...state.sessions].filter(([, item]) => item.connected);
  if (!connected.length) { state.activeSession = null; setView('hosts'); return; }
  if (state.activeSession === id || !state.sessions.get(state.activeSession)?.connected) {
    state.activeSession = connected.at(-1)[0];
    setView(state.sessions.get(state.activeSession).workspaceView || 'terminal');
  } else render();
}
let closeModal;
function modal({ title, body, input = false, inputLabel = '', inputType = 'password', inputValue = '', accept = t('确定'), cancel = t('取消'), choices }) {
  closeModal?.({ accepted: false });
  return new Promise(resolve => {
    const root = $('#modal-root');
    root.innerHTML = `<dialog class="native-dialog ${choices ? 'file-conflict-dialog' : ''}" aria-labelledby="modal-title"><form method="dialog"><h2 id="modal-title">${escape(title)}</h2>${choices ? `<button type="button" class="icon-button modal-close" aria-label="${t('关闭')}">${icon('x')}</button>` : ''}<p>${escape(body)}</p>${input ? `<div class="field"><label for="modal-input">${escape(inputLabel)}</label><input id="modal-input" type="${inputType === 'text' ? 'text' : 'password'}" value="${escape(inputValue)}" maxlength="4096" autocomplete="off"></div>` : ''}<div class="modal-actions">${choices ? choices.map(choice => `<button class="button ${choice.kind === 'primary' ? 'primary' : choice.kind === 'danger' ? 'conflict-stop' : ''}" value="${escape(choice.value)}" ${choice.disabled ? 'disabled' : ''}>${escape(choice.label)}</button>`).join('') : `<button class="button" value="cancel">${escape(cancel)}</button><button class="button primary" value="accept">${escape(accept)}</button>`}</div></form></dialog>`;
    const dialog = root.querySelector('dialog');
    enhancePasswordFields(dialog);
    closeModal = result => { closeModal = null; root.innerHTML = ''; resolve(result); };
    dialog.onclose = () => closeModal?.({ accepted: dialog.returnValue === 'accept', value: $('#modal-input')?.value || '', action: dialog.returnValue || 'stop' });
    dialog.querySelector('.modal-close')?.addEventListener('click', () => dialog.close('stop'));
    dialog.showModal();
  });
}
async function restore() {
  const password = $('#vault-password').value;
  if (!password) { $('#unlock-error').textContent = t('先输入已有保险库的主口令，再选择加密文件'); return; }
  state.status = await call('restore', { password });
  if (state.status.unlocked) { state.view = 'sync'; render(); toast(t('已恢复。请选择这台设备的同步文件夹。')); }
}
async function removeRecord(type, id) {
  const result = await modal({ title: t('删除这条记录？'), body: t('此删除会同步到其他设备。已经打开的 SSH 会话可以继续使用。'), accept: t('删除') });
  if (!result.accepted) return;
  await call('remove', { type, id }); await refresh(); toast(t('已删除'));
}
async function handleAction(action, id) {
  if (action === 'about') return openAbout();
  if (action === 'favorite-host') return toggleHostFavorite(id);
  if (action === 'settings') return setView('sync');
  if (action === 'close-settings') {
    settingsOpen = false;
    requestedSettingsSection = null;
    if (state.view === 'sync') return setView(state.status?.unlocked && state.sessions.get(state.activeSession)?.connected ? state.sessions.get(state.activeSession).workspaceView || 'terminal' : 'hosts');
    updateChrome(); return;
  }
  if (action === 'new') return renderHostForm();
  if (action === 'edit') return renderHostForm(id);
  if (action === 'cancel-form') { editing = false; return render(); }
  if (action === 'restore') return restore();
  if (action === 'connect') return connect(id);
  if (action === 'hosts-home') return setView(managementView);
  if (action === 'local-terminal') return connectLocal();
  if (action === 'open-sftp') return openWorkspaceView('sftp');
  if (action === 'workspace-terminal') return openWorkspaceView('terminal');
  if (action === 'close-session') return closeSession(id);
  if (action === 'session') { state.activeSession = id; return openWorkspaceView(state.sessions.get(id)?.workspaceView || 'terminal'); }
  if (action.startsWith('remove-')) return removeRecord(action.slice(7), id);
  if (action === 'import-key') return openLibraryForm('keys');
  if (action === 'choose-sync') { state.status = await call('chooseSync'); render(); return; }
  if (action === 'sync-now') { state.status = await call('sync'); render(); toast(state.status.syncError || t('同步完成')); return; }
  if (action === 'export') { const result = await call('export'); if (!result.canceled) toast(t('已导出加密保险库')); return; }
  if (action === 'lock') { await call('lock'); return; }
  if (action === 'insert-snippet') {
    if (!state.activeSession || !state.sessions.get(state.activeSession)?.connected) return toast(t('请先打开一个终端会话'));
    const item = record('snippet', id);
    if (/[\r\n]/.test(item.value.command)) {
      const result = await modal({ title: t('插入多行命令？'), body: t('换行可能使远程 shell 立即执行前面的命令。请先确认片段内容。'), accept: t('插入') });
      if (!result.accepted) return;
    }
    await call('sendSnippet', { sessionId: state.activeSession, id }); setView('terminal'); toast(t('命令已插入，请检查后按 Enter'));
  }
}
document.addEventListener('click', event => {
  const button = event.target.closest('[data-action]'); if (!button || button.disabled) return;
  handleAction(button.dataset.action, button.dataset.id).catch(error => toast(error.message));
});
window.ternest.subscribe(message => {
  if (message.event === 'navigate' && message.view === 'about') { openAbout(message.section === 'updates').catch(error => toast(error.message)); return; }
  if (message.event === 'navigate' && message.creation) { createFromMenu(message.view, message.creation).catch(error => toast(error.message)); return; }
  if (message.event === 'navigate' && ['sync', 'hosts', 'sftp', 'forwards', 'vpn', 'keys', 'snippets'].includes(message.view)) {
    if (message.view === 'sync') requestedSettingsSection = Object.hasOwn(settingsSectionSelectors, message.section) ? message.section : null;
    if (message.view === 'sftp') openWorkspaceView('sftp').catch(error => toast(error.message)); else setView(message.view);
    return;
  }
  if (message.event === 'new-local-terminal') { connectLocal().catch(error => toast(error.message)); return; }
  const session = state.sessions.get(message.id);
  if (message.event === 'shell-directory' && session) {
    session.terminalDirectory = message.path; session.directorySyncSupported = message.supported;
    if (session.followTerminalDirectory && state.status?.unlocked && state.view === 'sftp' && state.activeSession === message.id) {
      const view = fileView(message.id);
      if (message.path && message.path !== view.listing?.path && message.path !== view.requestedPath) loadFileDirectory('remote', message.path, message.id, 'terminal');
    }
  }
  if (message.event === 'data') session?.terminal.write(message.data);
  if (message.event === 'connected' && session) {
    session.connected = true; session.closed = false;
    updateChrome(); if (state.status?.unlocked && state.view === 'terminal') renderTerminal(); fitActiveTerminal();
    if (session.opened && state.status?.unlocked) { session.fit.fit(); window.ternest.resize(message.id, session.terminal.cols, session.terminal.rows); }
  }
  if (message.event === 'disconnected' && session) { session.connected = false; session.closed = true; session.terminal.writeln(`\r\n\x1b[90m[${t('会话已结束')}]\x1b[0m`); if (state.status?.unlocked && state.view === 'terminal') renderTerminal(); updateChrome(); }
  if (message.event === 'error') { if (session) session.error = message.message; if (state.status?.unlocked) toast(message.message); }
  if (message.event === 'trust') {
    modal({ title: t('确认服务器指纹'), body: h`首次连接 ${message.host}。请与管理员提供的 SHA-256 指纹核对后信任：\n\n${message.fingerprint}`, accept: t('信任并连接') }).then(result => call('trust', { token: message.token, accept: result.accepted })).catch(error => toast(error.message));
  }
  if (message.event === 'trustExpired') { closeModal?.({ accepted: false }); toast(t('指纹确认超时，请重新连接')); }
  if (message.event === 'changed') refresh(!['terminal', 'sftp', 'forwards'].includes(state.view)).catch(error => toast(error.message));
  if (message.event === 'locked') {
    if (state.status?.unlocked) lockedWorkspace = { view: state.view, activeSession: state.activeSession, query: state.query, group: state.group, favoritesOnly: state.favoritesOnly, selectedHost: state.selectedHost };
    state.status = { exists: true, unlocked: false };
    closeModal?.({ accepted: false });
    editing = false;
    state.view = 'hosts';
    $('#toast').classList.remove('show'); $('#toast').textContent = '';
    content.replaceChildren();
    refresh().catch(error => toast(error.message));
  }
});
document.querySelectorAll('[data-view]').forEach(item => item.onclick = () => setView(item.dataset.view));
$('#new-button').onclick = () => state.view === 'vpn' ? importVpnProfile() : state.view === 'forwards' ? openForwardEditor() : ['keys', 'snippets'].includes(state.view) ? openLibraryForm(state.view) : renderHostForm();
$('#vpn-manual-button').onclick = () => openManualVpn();
$('#lock-button').onclick = () => call('lock').catch(error => toast(error.message));
$('#session-nav').onclick = event => {
  const close = event.target.closest('[data-close]');
  if (close) return closeSession(close.dataset.close).catch(error => toast(error.message));
  const item = event.target.closest('[data-session]'); if (item) { state.activeSession = item.dataset.session; openWorkspaceView('terminal').catch(error => toast(error.message)); }
};
function renderSearchResults() {
  if (state.view === 'vpn') return renderVpn();
  if (state.view === 'forwards') renderForwardRows();
  else if (['keys', 'snippets'].includes(state.view)) renderLibrary(state.view);
  else if (state.view === 'hosts') renderHosts();
}
$('#search').oninput = event => { state.query = event.target.value; renderSearchResults(); };
window.addEventListener('resize', fitActiveTerminal);
$('#workspace-tabs').onkeydown = event => {
  const tabs = [...$('#workspace-tabs').querySelectorAll('[role=tab]')];
  const current = event.target.closest('[role=tab]');
  if (!current || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
  event.preventDefault();
  const index = tabs.indexOf(current);
  const next = event.key === 'Home' ? tabs[0] : event.key === 'End' ? tabs.at(-1) : tabs[(index + (event.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length];
  const sessionId = next.dataset.id;
  handleAction(next.dataset.action, sessionId).then(() => {
    const selector = sessionId ? `[role=tab][data-id="${sessionId}"]` : next.dataset.action === 'settings' ? '#settings-tab' : '#hosts-tab';
    const selected = $('#workspace-tabs').querySelector(selector);
    selected?.focus(); selected?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }).catch(error => toast(error.message));
};
document.addEventListener('keydown', event => {
  if (event.key === '/' && !event.ctrlKey && !event.metaKey && !event.altKey && !event.target.closest('input,textarea,select,[contenteditable="true"],dialog') && !$('.search').hidden && !editing) {
    event.preventDefault(); $('#search').focus();
  }
  if (event.key === 'Escape' && event.target === $('#search')) { $('#search').value = ''; state.query = ''; renderSearchResults(); $('#search').blur(); }
});
refresh().catch(error => toast(error.message));

function syncAppearance() {
  return call('appearance', { theme: window.ternestTheme.preference, dark: document.documentElement.dataset.theme === 'dark', language: window.ternestI18n.language });
}
let lastActivityNotice = 0;
for (const name of ['pointerdown', 'pointermove', 'keydown', 'wheel']) document.addEventListener(name, event => {
  if (!event.isTrusted || !state.status?.unlocked || Date.now() - lastActivityNotice < 1000) return;
  lastActivityNotice = Date.now(); window.ternest.activity();
}, { passive: true });
window.addEventListener('ternest-language-change', () => {
  clearTimeout(toastTimer);
  $('#toast').classList.remove('show');
  $('#toast').textContent = '';
  const fields = [...content.querySelectorAll('input, textarea, select')].map(element => ({ id: element.id, name: element.name, value: element.value, checked: element.checked }));
  if (editing) renderHostForm(editingHostId); else render();
  for (const field of fields) {
    const element = field.id ? document.getElementById(field.id) : [...content.querySelectorAll('[name]')].find(element => element.name === field.name);
    if (element && !['language-preference', 'theme-preference'].includes(element.id)) { element.value = field.value; if ('checked' in element) element.checked = field.checked; }
  }
  if (editing) $('#host-auth').dispatchEvent(new Event('change'));
  $('#forward-kind')?.dispatchEvent(new Event('change'));
  fitActiveTerminal();
  syncAppearance().catch(error => toast(error.message));
});
syncAppearance().catch(error => toast(error.message));
window.addEventListener('ternest-theme-change', () => {
  for (const session of state.sessions.values()) session.terminal.options.theme = window.ternestTheme.terminal();
  syncAppearance().catch(error => toast(error.message));
});
