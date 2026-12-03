const forwardStates = new Map();
let forwardSelectedId = null;
let forwardEditingId = null;
let forwardDraft = null;
function forwardSession(hostId) {
  const active = state.sessions.get(state.activeSession);
  if (active?.connected && active.hostId === hostId) return state.activeSession;
  return [...state.sessions].find(([, session]) => session.connected && session.hostId === hostId)?.[0];
}
function forwardEndpoint(host, port) { return `${host.includes(':') ? `[${host}]` : host}:${port}`; }
function forwardRuntime(id) { return [...forwardStates.values()].find(entry => entry.id === id && entry.state !== 'stopped'); }
function forwardRuleName(item) { return item.value.name || `${forwardEndpoint(item.value.listenHost, item.value.listenPort)} → ${forwardEndpoint(item.value.targetHost, item.value.targetPort)}`; }
function visibleForwardRules() {
  const query = state.query.trim().toLowerCase();
  return records('forward').filter(item => [forwardRuleName(item), record('host', item.value.hostId)?.value.name, item.value.listenHost, item.value.listenPort, item.value.targetHost, item.value.targetPort, t(item.value.kind === 'local' ? '本地转发' : '远程转发')].join(' ').toLowerCase().includes(query));
}
function forwardStartButton(item, primary = false) {
  const running = forwardRuntime(item.id);
  const sessionId = running?.sessionId || forwardSession(item.value.hostId);
  return `<button class="button ${primary ? 'primary' : ''}" data-forward-action="${running ? 'stop' : 'start'}" data-id="${item.id}" data-session="${sessionId || ''}" ${!running && !sessionId ? 'disabled' : ''} title="${t(running ? '停止转发' : sessionId ? '启动转发' : '请先连接规则对应的主机')}">${t(running ? '停止' : '启动')}</button>`;
}
function forwardInspector(item) {
  if (!item) return '';
  const value = item.value;
  const running = forwardRuntime(item.id);
  const local = value.kind === 'local';
  return `<aside class="host-inspector forward-inspector" aria-label="${t('规则详情')}">
    <div class="inspector-heading">${icon('network')}<h2 class="inspector-title">${escape(forwardRuleName(item))}</h2><span class="forward-state ${running ? 'running' : ''}"><span class="status-dot ${running ? '' : 'pending'}"></span>${t(running ? '运行中' : '已停止')}</span></div>
    <div class="inspector-body"><dl class="host-facts"><div><dt>${t('主机')}</dt><dd>${escape(record('host', value.hostId)?.value.name || t('主机已删除'))}</dd></div><div><dt>${t('类型')}</dt><dd>${t(local ? '本地转发' : '远程转发')}</dd></div><div><dt>SSH</dt><dd>${t(forwardSession(value.hostId) ? 'SSH 已连接' : '主机未连接')}</dd></div><div><dt>${t('连接数')}</dt><dd class="mono">${running?.connections || 0}</dd></div></dl>
      <div class="forward-endpoint-detail"><span class="inspector-label">${t(local ? '本机监听' : '服务器监听')}</span><p class="mono">${escape(forwardEndpoint(value.listenHost, running?.port ?? value.listenPort))}</p>${!running && Number(value.listenPort) === 0 ? `<span class="inspector-label">${t('启动时自动分配端口')}</span>` : ''}</div>
      <div class="forward-endpoint-detail"><span class="inspector-label">${t(local ? '服务器目标' : '本机目标')}</span><p class="mono">${escape(forwardEndpoint(value.targetHost, value.targetPort))}</p></div>${running?.error ? `<p class="form-error" role="alert">${escape(running.error)}</p>` : ''}
    </div><div class="inspector-actions">${forwardStartButton(item, true)}<button class="button" data-forward-action="edit" data-id="${item.id}" ${running ? 'disabled' : ''}>${icon('pencil')}${t('编辑转发规则')}</button></div><div class="inspector-footer">${icon('shield-check')}<span>${t('资料已在本地加密保存')}</span></div></aside>`;
}
function forwardEditor() {
  const hosts = records('host');
  const value = forwardDraft;
  return `<div class="panel forward-form-panel"><h2 id="forward-editor-title">${t(forwardEditingId ? '更新转发规则' : '添加一条转发规则')}</h2><p>${t('规则加密保存在本机，连接对应主机后手动启动。')}</p><form id="forward-form" class="forward-editor" aria-labelledby="forward-editor-title">
    <div class="form-grid"><div class="field"><label for="forward-name">${t('名称（可选）')}</label><input id="forward-name" name="name" maxlength="200" value="${escape(value.name)}"></div>
    <div class="field"><label for="forward-host">${t('主机')}</label><select id="forward-host" name="hostId" required ${hosts.length ? '' : 'disabled'}>${hosts.length ? hosts.map(host => `<option value="${host.id}" ${value.hostId === host.id ? 'selected' : ''}>${escape(host.value.name)}</option>`).join('') : `<option value="">${t('请先新建主机')}</option>`}</select></div>
    <div class="field full"><label for="forward-kind">${t('类型')}</label><select id="forward-kind" name="kind"><option value="local" ${value.kind === 'local' ? 'selected' : ''}>${t('本地转发')}</option><option value="remote" ${value.kind === 'remote' ? 'selected' : ''}>${t('远程转发')}</option></select></div>
    <fieldset><legend id="forward-listen-title">${t('本机监听')}</legend><div class="forward-endpoint-fields"><div class="field"><label for="forward-listen-host">${t('监听地址')}</label><select id="forward-listen-host" name="listenHost"><option value="127.0.0.1" ${value.listenHost === '127.0.0.1' ? 'selected' : ''}>127.0.0.1</option><option value="::1" ${value.listenHost === '::1' ? 'selected' : ''}>::1</option></select></div><div class="field"><label for="forward-listen-port">${t('端口（0 为自动）')}</label><input id="forward-listen-port" name="listenPort" type="number" min="0" max="65535" required value="${escape(value.listenPort)}"></div></div></fieldset>
    <fieldset><legend id="forward-target-title">${t('服务器目标')}</legend><div class="forward-endpoint-fields"><div class="field"><label for="forward-target-host">${t('目标地址')}</label><input id="forward-target-host" name="targetHost" maxlength="253" required value="${escape(value.targetHost)}"></div><div class="field"><label for="forward-target-port">${t('目标端口')}</label><input id="forward-target-port" name="targetPort" type="number" min="1" max="65535" required value="${escape(value.targetPort)}"></div></div></fieldset>
    <div class="field full"><p id="forward-help" class="form-note"></p><p class="form-note">${t(hosts.length ? '监听仅限回环地址，不向公网开放' : '请先在所有主机中添加 SSH 主机')}</p></div></div><p id="forward-error" class="form-error" role="alert"></p>
    <footer class="form-footer"><button type="button" class="button" data-forward-action="cancel">${t('取消')}</button><button class="button primary" type="submit" ${hosts.length ? '' : 'disabled'}>${t('保存规则')}</button></footer>
  </form></div>`;
}
function openForwardEditor(id = null) {
  if (id && forwardRuntime(id)) { toast(t('请先停止转发再修改规则')); return; }
  forwardEditingId = id;
  const currentHost = state.sessions.get(state.activeSession)?.hostId;
  forwardDraft = { ...(record('forward', id)?.value || { hostId: currentHost || records('host')[0]?.id, kind: 'local', listenHost: '127.0.0.1', listenPort: 8080, targetHost: '127.0.0.1', targetPort: 80, name: '' }) };
  if (id) forwardSelectedId = id;
  renderForwards();
  $('#forward-name').focus({ preventScroll: true });
  content.scrollTop = 0;
}
function renderForwardRows() {
  const results = $('#forward-results');
  if (!results) return;
  const rules = visibleForwardRules();
  if (!rules.some(item => item.id === forwardSelectedId)) forwardSelectedId = rules[0]?.id || null;
  $('#forward-count').textContent = h`${rules.length} 条规则`;
  $('#forward-running').textContent = h`${records('forward').filter(item => forwardRuntime(item.id)).length} 条运行中`;
  if (!rules.length) {
    results.innerHTML = `<div class="empty"><div class="empty-illustration">${icon('network')}</div><div><h2>${t(state.query.trim() ? '没有匹配的规则' : '添加第一条转发规则')}</h2><p>${t(state.query.trim() ? '试试其他名称、主机或地址' : '填写主机、监听端和目标端，规则会加密保存在本机')}</p><button class="button primary" data-forward-action="new">${icon('plus')}${t('新建转发规则')}</button></div></div>`;
    return;
  }
  results.innerHTML = `<div class="forward-layout"><div class="forward-list"><div class="host-table-wrap"><table class="forward-table forward-rules-table" aria-label="${t('转发规则')}"><thead><tr><th>${t('规则 / 主机')}</th><th>${t('监听 → 目标')}</th><th>${t('状态')}</th><th class="forward-actions-heading">${t('操作')}</th></tr></thead><tbody id="forward-rules"></tbody></table></div><div class="list-footnote host-list-footnote">${icon('shield-check')}<span>${t('通过已验证的 SSH 连接转发 TCP 流量。规则加密保存，启动状态仅属于当前会话。')}</span></div></div><div id="forward-inspector">${forwardInspector(rules.find(item => item.id === forwardSelectedId))}</div></div>`;
  const table = $('#forward-rules');
  table.innerHTML = rules.map(item => {
    const running = forwardRuntime(item.id);
    const source = forwardEndpoint(item.value.listenHost, running?.port ?? item.value.listenPort);
    const destination = forwardEndpoint(item.value.targetHost, item.value.targetPort);
    return `<tr class="host-row ${forwardSelectedId === item.id ? 'selected' : ''}" data-forward-id="${item.id}" tabindex="0" aria-current="${forwardSelectedId === item.id}" aria-label="${t('查看规则')} ${escape(forwardRuleName(item))}">
      <td><div class="host-identity"><span class="host-icon">${icon('network')}</span><div><strong>${escape(forwardRuleName(item))}</strong><small>${escape(record('host', item.value.hostId)?.value.name || t('主机已删除'))} · ${t(item.value.kind === 'local' ? '本地转发' : '远程转发')}</small></div></div></td>
      <td><div class="forward-route"><span class="mono">${escape(source)}</span><span class="mono">${icon('arrow-right')}${escape(destination)}</span></div></td>
      <td><span class="forward-state ${running ? 'running' : ''}"><span class="status-dot ${running ? '' : 'pending'}"></span>${t(running ? '运行中' : '已停止')}</span><small>${running ? `${running.connections} ${t('个连接')}` : t(forwardSession(item.value.hostId) ? 'SSH 已连接' : '主机未连接')}</small></td>
      <td><div class="forward-actions">${forwardStartButton(item)}<button class="icon-button" data-forward-action="edit" data-id="${item.id}" ${running ? 'disabled' : ''} aria-label="${t('编辑')}" title="${t('编辑')}">${icon('pencil')}</button><button class="icon-button" data-forward-action="remove" data-id="${item.id}" aria-label="${t('删除')}" title="${t('删除')}">${icon('trash-2')}</button></div></td></tr>`;
  }).join('');
  table.querySelectorAll('[data-forward-id]').forEach(row => {
    const select = id => {
      forwardSelectedId = id; forwardDraft = null; forwardEditingId = null;
      renderForwardRows();
      $('#forward-rules').querySelector(`[data-forward-id="${id}"]`)?.focus({ preventScroll: true });
    };
    row.onclick = event => { if (!event.target.closest('button')) select(row.dataset.forwardId); };
    row.onkeydown = event => {
      if (event.target !== row) return;
      if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); select(row.dataset.forwardId); }
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        const index = rules.findIndex(item => item.id === row.dataset.forwardId);
        select(rules[Math.max(0, Math.min(rules.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1)))].id);
      }
    };
  });
}
function bindForwardEditor() {
  const form = $('#forward-form');
  if (!form) return;
  const updateDraft = () => {
    forwardDraft = Object.fromEntries(new FormData(form));
    const local = $('#forward-kind').value === 'local';
    $('#forward-help').textContent = t(local ? '在本机监听，目标地址由 SSH 服务器连接。' : '在 SSH 服务器监听，目标地址由本机连接。');
    $('#forward-listen-title').textContent = t(local ? '本机监听' : '服务器监听');
    $('#forward-target-title').textContent = t(local ? '服务器目标' : '本机目标');
  };
  form.oninput = updateDraft; form.onchange = updateDraft; updateDraft();
  form.onsubmit = async event => {
    event.preventDefault();
    const submit = form.querySelector('[type=submit]'); submit.disabled = true;
    const previousIds = new Set(records('forward').map(item => item.id));
    const editingId = forwardEditingId;
    try {
      state.status = await call('save', { type: 'forward', id: editingId || undefined, value: Object.fromEntries(new FormData(form)) });
      forwardSelectedId = editingId || records('forward').find(item => !previousIds.has(item.id))?.id || null;
      forwardDraft = null; forwardEditingId = null;
      if (state.status?.unlocked && state.view === 'forwards') { state.query = ''; $('#search').value = ''; renderForwards(); }
    } catch (error) { if (form.isConnected) { $('#forward-error').textContent = error.message; submit.disabled = false; } }
  };
}
function renderForwards() {
  if (forwardDraft) {
    setHeading(t('连接工具'), t(forwardEditingId ? '编辑转发规则' : '新建转发规则'), false, true);
    content.innerHTML = forwardEditor(); bindForwardEditor();
    return;
  }
  setHeading(t('连接工具'), t('端口转发'), true, false);
  content.innerHTML = `<section class="forward-workspace"><header class="list-header"><div class="list-title"><strong>${t('转发规则')}</strong><span id="forward-count"></span></div><span class="forward-summary" id="forward-running" aria-live="polite"></span></header>
    <div id="forward-results"></div></section>`;
  renderForwardRows();
  call('forwardList').then(data => {
    forwardStates.clear();
    for (const [sessionId, entries] of Object.entries(data)) for (const entry of entries) forwardStates.set(`${sessionId}:${entry.id}`, { ...entry, sessionId });
    if (state.status?.unlocked && state.view === 'forwards') renderForwardRows();
  }).catch(error => { if (state.status?.unlocked) toast(error.message); });
}
document.addEventListener('click', event => {
  const button = event.target.closest('[data-forward-action]');
  if (!button || button.disabled) return;
  (async () => {
    const action = button.dataset.forwardAction;
    if (action === 'new' || action === 'edit') { openForwardEditor(action === 'edit' ? button.dataset.id : null); return; }
    if (action === 'cancel') { forwardDraft = null; forwardEditingId = null; renderForwards(); return; }
    if (action === 'remove') {
      if (!(await modal({ title: t('删除转发规则？'), body: t('运行中的转发会停止，并同步删除规则。'), accept: t('删除') })).accepted) return;
      state.status = await call('remove', { type: 'forward', id: button.dataset.id });
      if (forwardEditingId === button.dataset.id) { forwardDraft = null; forwardEditingId = null; }
      if (state.status?.unlocked && state.view === 'forwards') renderForwards(); return;
    }
    button.disabled = true;
    try { await call(action === 'start' ? 'forwardStart' : 'forwardStop', { sessionId: button.dataset.session, id: button.dataset.id }); }
    finally { renderForwardRows(); }
  })().catch(error => toast(error.message));
});
window.ternest.subscribe(message => {
  if (message.event === 'forward') { forwardStates.set(`${message.sessionId}:${message.id}`, message); if (state.status?.unlocked) renderForwardRows(); }
  if (message.event === 'disconnected' && state.status?.unlocked) renderForwardRows();
});
