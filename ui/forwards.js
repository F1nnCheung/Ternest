const forwardStates = new Map();
let forwardEditingId = null;
function forwardSession(hostId) {
  const active = state.sessions.get(state.activeSession);
  if (active?.connected && active.hostId === hostId) return state.activeSession;
  return [...state.sessions].find(([, session]) => session.connected && session.hostId === hostId)?.[0];
}
function forwardEndpoint(host, port) { return `${host.includes(':') ? `[${host}]` : host}:${port}`; }
function renderForwardRows() {
  const table = $('#forward-rules');
  if (!table) return;
  const activeHost = state.sessions.get(state.activeSession)?.hostId;
  const rules = records('forward').filter(item => !activeHost || item.value.hostId === activeHost);
  table.innerHTML = rules.length ? rules.map(item => {
    const sessionId = forwardSession(item.value.hostId);
    const running = [...forwardStates.values()].find(entry => entry.id === item.id && entry.state !== 'stopped');
    const source = forwardEndpoint(item.value.listenHost, running?.port ?? item.value.listenPort);
    const destination = forwardEndpoint(item.value.targetHost, item.value.targetPort);
    return `<tr><td><strong>${escape(item.value.name || `${source} → ${destination}`)}</strong><small>${escape(record('host', item.value.hostId)?.value.name || t('主机已删除'))}</small></td><td>${item.value.kind === 'local' ? t('本地转发') : t('远程转发')}</td><td class="mono">${escape(source)}<small>→ ${escape(destination)}</small></td><td><span class="forward-state ${running ? 'running' : ''}">${running ? t('运行中') : t('已停止')}</span>${running ? `<small>${running.connections} ${t('个连接')}${running.error ? ` · ${escape(running.error)}` : ''}</small>` : ''}</td><td class="forward-actions"><button class="button" data-forward-action="${running ? 'stop' : 'start'}" data-id="${item.id}" data-session="${running?.sessionId || sessionId || ''}" ${!running && !sessionId ? 'disabled' : ''} title="${running ? t('停止转发') : sessionId ? t('启动转发') : t('请先连接规则对应的主机')}">${running ? t('停止') : t('启动')}</button><button class="button" data-forward-action="edit" data-id="${item.id}" ${running ? 'disabled' : ''}>${t('编辑')}</button><button class="button" data-forward-action="remove" data-id="${item.id}">${t('删除')}</button></td></tr>`;
  }).join('') : `<tr><td colspan="5" class="file-empty">${t('尚无转发规则')}</td></tr>`;
}
function renderForwards() {
  setHeading(t('连接工具'), t('端口转发'));
  const hosts = records('host');
  const currentHost = state.sessions.get(state.activeSession)?.hostId;
  const value = record('forward', forwardEditingId)?.value || { hostId: currentHost || hosts[0]?.id, kind: 'local', listenHost: '127.0.0.1', listenPort: 8080, targetHost: '127.0.0.1', targetPort: 80, name: '' };
  content.innerHTML = `<section class="forward-workspace"><div class="forward-intro"><h2>${t('端口转发')}</h2><p>${t('通过已验证的 SSH 连接转发 TCP 流量。规则加密保存，启动状态仅属于当前会话。')}</p></div><div class="forward-table-wrap"><table class="forward-table"><thead><tr><th>${t('规则 / 主机')}</th><th>${t('类型')}</th><th>${t('监听 → 目标')}</th><th>${t('状态')}</th><th>${t('操作')}</th></tr></thead><tbody id="forward-rules"></tbody></table></div><form id="forward-form" class="panel"><h2>${forwardEditingId ? t('编辑转发规则') : t('新建转发规则')}</h2><div class="form-grid"><div class="field"><label for="forward-host">${t('主机')}</label><select id="forward-host" name="hostId" required>${hosts.map(host => `<option value="${host.id}" ${value.hostId === host.id ? 'selected' : ''}>${escape(host.value.name)}</option>`).join('')}</select></div><div class="field"><label for="forward-kind">${t('类型')}</label><select id="forward-kind" name="kind"><option value="local" ${value.kind === 'local' ? 'selected' : ''}>${t('本地转发')}</option><option value="remote" ${value.kind === 'remote' ? 'selected' : ''}>${t('远程转发')}</option></select></div><div class="field"><label for="forward-name">${t('名称（可选）')}</label><input id="forward-name" name="name" maxlength="200" value="${escape(value.name)}"></div><div class="field"><label for="forward-listen-host">${t('监听地址')}</label><select id="forward-listen-host" name="listenHost"><option value="127.0.0.1" ${value.listenHost === '127.0.0.1' ? 'selected' : ''}>127.0.0.1</option><option value="::1" ${value.listenHost === '::1' ? 'selected' : ''}>::1</option></select></div><div class="field"><label for="forward-listen-port">${t('监听端口（0 为自动）')}</label><input id="forward-listen-port" name="listenPort" type="number" min="0" max="65535" required value="${value.listenPort}"></div><div class="field"><label for="forward-target-host">${t('目标地址')}</label><input id="forward-target-host" name="targetHost" maxlength="253" required value="${escape(value.targetHost)}"></div><div class="field"><label for="forward-target-port">${t('目标端口')}</label><input id="forward-target-port" name="targetPort" type="number" min="1" max="65535" required value="${value.targetPort}"></div></div><p id="forward-help" class="form-note"></p><p id="forward-error" class="form-error" role="alert"></p><div class="form-footer">${forwardEditingId ? `<button type="button" class="button" data-forward-action="cancel">${t('取消')}</button>` : ''}<button class="button primary" ${hosts.length ? '' : 'disabled'}>${t('保存规则')}</button></div></form></section>`;
  const updateHelp = () => { $('#forward-help').textContent = $('#forward-kind').value === 'local' ? t('在本机监听，目标地址由 SSH 服务器连接。') : t('在 SSH 服务器监听，目标地址由本机连接。'); };
  $('#forward-kind').onchange = updateHelp; updateHelp(); renderForwardRows();
  $('#forward-form').onsubmit = async event => {
    event.preventDefault();
    const submit = event.target.querySelector('[type=submit], .primary'); submit.disabled = true;
    try { state.status = await call('save', { type: 'forward', id: forwardEditingId || undefined, value: Object.fromEntries(new FormData(event.target)) }); forwardEditingId = null; if (state.view === 'forwards') renderForwards(); }
    catch (error) { if ($('#forward-error')) $('#forward-error').textContent = error.message; if (submit.isConnected) submit.disabled = false; }
  };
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
    if (action === 'edit' || action === 'cancel') { forwardEditingId = action === 'edit' ? button.dataset.id : null; renderForwards(); return; }
    if (action === 'remove') {
      if (!(await modal({ title: t('删除转发规则？'), body: t('运行中的转发会停止，并同步删除规则。'), accept: t('删除') })).accepted) return;
      state.status = await call('remove', { type: 'forward', id: button.dataset.id }); renderForwards(); return;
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
