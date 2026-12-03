const libraryPages = {
  keys: { type: 'key', icon: 'key-round', title: 'SSH 密钥', heading: '凭据', create: '导入私钥', empty: '导入第一把 SSH 私钥', emptyNote: '支持 PEM 与 OpenSSH 格式，私钥会加密保存在本机', noMatches: '没有匹配的密钥', searchNote: '试试其他名称或指纹', count: '个私钥' },
  snippets: { type: 'snippet', icon: 'square-terminal', title: '命令片段', heading: '工具', create: '新建命令片段', empty: '添加第一条命令片段', emptyNote: '保存常用命令，使用时插入终端并确认后执行', noMatches: '没有匹配的命令片段', searchNote: '试试其他名称或命令', count: '条片段' }
};
const libraryViews = { keys: { selectedId: null, editingId: null, draft: null }, snippets: { selectedId: null, editingId: null, draft: null } };
function libraryCanInsert() { return Boolean(state.sessions.get(state.activeSession)?.connected); }
function libraryEditButton(view, id, primary = false) {
  return `<button class="button ${primary ? 'primary' : ''}" data-library-action="edit" data-view-name="${view}" data-id="${id}">${icon('pencil')}${t(view === 'keys' ? '编辑密钥名称' : '编辑命令片段')}</button>`;
}
function libraryInsertButton(id) { return `<button class="button primary" data-action="insert-snippet" data-id="${id}" ${libraryCanInsert() ? '' : 'disabled'} title="${t(libraryCanInsert() ? '将命令插入当前会话，检查后按 Enter 执行。' : '请先打开一个终端会话')}">${icon('terminal')}${t('插入会话')}</button>`; }
function libraryInspector(view, item) {
  const page = libraryPages[view];
  const hosts = view === 'keys' ? records('host').filter(host => host.value.auth === 'key' && host.value.keyId === item.id) : [];
  const details = view === 'keys' ? `<dl class="host-facts"><div><dt>${t('存储')}</dt><dd>${t('已加密保存')}</dd></div><div><dt>${t('关联主机')}</dt><dd>${hosts.length}</dd></div></dl><div class="host-note"><span class="inspector-label">${t('公钥指纹')}</span><p class="mono">${escape(item.value.fingerprint || t('未记录指纹'))}</p></div><div class="host-note"><span class="inspector-label">${t('关联主机')}</span><p>${hosts.length ? hosts.map(host => escape(host.value.name)).join('<br>') : t('尚未用于主机连接')}</p></div><p class="form-note library-detail-note">${t('详情仅显示名称与公钥指纹，不展示私钥内容')}</p>` : `<span class="inspector-label">${t('命令')}</span><pre class="library-command">${escape(item.value.command)}</pre><p class="form-note library-detail-note">${t('将命令插入当前会话，检查后按 Enter 执行。')}</p>`;
  return `<aside class="host-inspector library-inspector" aria-label="${t(view === 'keys' ? '密钥详情' : '命令片段详情')}"><div class="inspector-heading">${icon(page.icon)}<h2 class="inspector-title">${escape(item.value.name)}</h2><span class="inspector-label">${t(view === 'keys' ? 'SSH 私钥' : '命令片段')}</span></div><div class="inspector-body">${details}</div><div class="inspector-actions">${view === 'snippets' ? libraryInsertButton(item.id) : ''}${libraryEditButton(view, item.id, view === 'keys')}</div><div class="inspector-footer">${icon('shield-check')}<span>${t('资料已在本地加密保存')}</span></div></aside>`;
}
function renderLibrary(view) {
  const page = libraryPages[view];
  const local = libraryViews[view];
  if (local.draft) return renderLibraryForm(view);
  setHeading(t(page.heading), t(page.title), true, false);
  const query = state.query.trim().toLowerCase();
  const list = records(page.type).filter(item => [item.value.name, view === 'keys' ? item.value.fingerprint : item.value.command].join(' ').toLowerCase().includes(query)).sort((first, second) => first.value.name.localeCompare(second.value.name, window.ternestI18n.language, { numeric: true }));
  if (!list.some(item => item.id === local.selectedId)) local.selectedId = list[0]?.id || null;
  const heading = `<div class="list-header"><div class="list-title"><strong>${t(page.title)}</strong><span>${list.length} ${t(page.count)}</span></div><span class="inspector-label">${t('已加密保存')}</span></div>`;
  const empty = `<div class="empty"><div class="empty-illustration">${icon(page.icon)}</div><div><h2>${t(query ? page.noMatches : page.empty)}</h2><p>${t(query ? page.searchNote : page.emptyNote)}</p><button class="button primary" data-library-action="new" data-view-name="${view}">${icon('plus')}${t(page.create)}</button></div></div>`;
  const rows = list.map(item => {
    const preview = view === 'keys' ? item.value.fingerprint || t('未记录指纹') : item.value.command.split(/\r?\n/)[0];
    return `<tr class="host-row library-row ${local.selectedId === item.id ? 'selected' : ''}" data-library-id="${item.id}" tabindex="0" aria-current="${local.selectedId === item.id}" aria-label="${t('查看')} ${escape(item.value.name)}"><td><div class="host-identity"><span class="host-icon">${icon(page.icon)}</span><div class="host-name"><span class="host-label" title="${escape(item.value.name)}">${escape(item.value.name)}</span></div></div></td><td><span class="library-preview mono" title="${escape(preview)}">${escape(preview)}</span></td><td><div class="row-actions">${view === 'snippets' ? `<button data-action="insert-snippet" data-id="${item.id}" ${libraryCanInsert() ? '' : 'disabled'} title="${t(libraryCanInsert() ? '插入会话' : '请先打开一个终端会话')}">${t('插入')}${icon('arrow-right')}</button>` : ''}<button data-library-action="edit" data-view-name="${view}" data-id="${item.id}" title="${t('编辑')}" aria-label="${t('编辑')}">${icon('pencil')}</button><button data-library-action="remove" data-view-name="${view}" data-id="${item.id}" title="${t('删除')}" aria-label="${t('删除')}">${icon('trash-2')}</button></div></td></tr>`;
  }).join('');
  const table = `<div class="library-layout"><div class="library-list"><div class="host-table-wrap"><table class="host-table library-table" aria-label="${t(page.title)}"><thead><tr><th>${t('名称')}</th><th>${t(view === 'keys' ? '公钥指纹' : '命令')}</th><th>${t('操作')}</th></tr></thead><tbody>${rows}</tbody></table></div><div class="list-footnote host-list-footnote">${icon('shield-check')}<span>${t(view === 'keys' ? '私钥随保险库加密保存和同步，连接时输入私钥口令' : '命令片段加密保存，插入终端前请确认内容')}</span></div></div>${list.length ? libraryInspector(view, list.find(item => item.id === local.selectedId)) : ''}</div>`;
  content.innerHTML = `<section class="library-workspace" data-library="${view}">${heading}${list.length ? table : empty}</section>`;
  content.querySelectorAll('[data-library-id]').forEach(row => {
    const select = id => { local.selectedId = id; renderLibrary(view); content.querySelector(`[data-library-id="${id}"]`)?.focus({ preventScroll: true }); };
    row.onclick = event => { if (!event.target.closest('button')) select(row.dataset.libraryId); };
    row.onkeydown = event => {
      if (event.target !== row) return;
      if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); select(row.dataset.libraryId); }
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        const index = list.findIndex(item => item.id === row.dataset.libraryId);
        select(list[Math.max(0, Math.min(list.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1)))].id);
      }
    };
  });
}
function openLibraryForm(view, id = null) {
  const local = libraryViews[view];
  const item = id ? record(libraryPages[view].type, id) : null;
  if (id && !item) { toast(t('记录不存在')); return; }
  local.editingId = id;
  local.draft = { name: item?.value.name || '', ...(view === 'snippets' ? { command: item?.value.command || '' } : {}) };
  if (id) local.selectedId = id;
  renderLibraryForm(view);
  content.scrollTop = 0;
  $(`#${view === 'keys' ? 'key' : 'snippet'}-name`).focus({ preventScroll: true });
}
function renderLibraryForm(view) {
  const page = libraryPages[view];
  const local = libraryViews[view];
  const key = view === 'keys';
  const prefix = key ? 'key' : 'snippet';
  const title = key ? local.editingId ? '编辑密钥名称' : '导入私钥' : local.editingId ? '编辑命令片段' : '新建命令片段';
  const heading = key ? local.editingId ? '更新密钥名称' : '导入一把 SSH 私钥' : local.editingId ? '更新命令片段' : '添加一条命令片段';
  setHeading(t(page.heading), t(title), false, true);
  content.innerHTML = `<div class="panel library-form-panel"><h2>${t(heading)}</h2><p>${t(key ? '私钥随保险库加密保存和同步。连接时输入私钥口令，原文件保持不变。' : '将命令插入当前会话，检查后按 Enter 执行。')}</p><form id="${prefix}-form"><div class="form-grid"><div class="field full"><label for="${prefix}-name">${t(key && !local.editingId ? '名称（可选）' : '名称')}</label><input id="${prefix}-name" name="name" maxlength="200" ${key && !local.editingId ? '' : 'required'} value="${escape(local.draft.name)}"></div>${key ? `<p class="form-note field full">${t(local.editingId ? '修改名称不会更换私钥，也不会改变主机中的密钥关联' : '留空使用文件名；点击导入后选择 PEM 或 OpenSSH 私钥文件')}</p>` : `<div class="field full"><label for="snippet-command">${t('命令')}</label><textarea id="snippet-command" class="library-command-input" name="command" maxlength="16000" required rows="8" spellcheck="false" placeholder="df -h">${escape(local.draft.command)}</textarea><span class="form-note">${t('支持多行命令，插入前会再次确认')}</span></div>`}</div><p id="library-error" class="form-error" role="alert"></p><div class="form-footer"><button type="button" class="button" data-library-action="cancel" data-view-name="${view}">${t('取消')}</button><button class="button primary" type="submit">${t(key ? local.editingId ? '保存名称' : '导入私钥' : '保存片段')}</button></div></form></div>`;
  const form = $(`#${prefix}-form`);
  form.oninput = () => { local.draft = Object.fromEntries(new FormData(form)); };
  form.onsubmit = async event => {
    event.preventDefault();
    const submit = form.querySelector('[type=submit]'); submit.disabled = true;
    const previousIds = new Set(records(page.type).map(item => item.id));
    const editingId = local.editingId;
    try {
      const value = Object.fromEntries(new FormData(form));
      const result = await call(key && !editingId ? 'importKey' : 'save', key && !editingId ? { name: value.name } : { type: page.type, id: editingId || undefined, value });
      if (!state.status?.unlocked) return;
      state.status = result;
      const saved = editingId || records(page.type).find(item => !previousIds.has(item.id))?.id;
      if (!saved) { if (submit.isConnected) submit.disabled = false; return; }
      local.selectedId = saved; local.draft = null; local.editingId = null;
      if (state.view === view) { state.query = ''; $('#search').value = ''; render(); }
      toast(t(key ? editingId ? '密钥名称已保存' : '私钥已导入' : '片段已保存'));
    } catch (error) { if (form.isConnected) { $('#library-error').textContent = error.message; submit.disabled = false; } }
  };
}
document.addEventListener('click', event => {
  const control = event.target.closest('[data-library-action]');
  if (!control || control.disabled || !state.status?.unlocked) return;
  const view = control.dataset.viewName;
  if (!libraryPages[view]) return;
  const action = control.dataset.libraryAction;
  if (action === 'new' || action === 'edit') { openLibraryForm(view, action === 'edit' ? control.dataset.id : null); return; }
  if (action === 'cancel') { libraryViews[view].draft = null; libraryViews[view].editingId = null; renderLibrary(view); return; }
  if (action === 'remove') removeRecord(libraryPages[view].type, control.dataset.id).catch(error => toast(error.message));
});
window.ternest.subscribe(message => {
  if (['connected', 'disconnected'].includes(message.event) && state.status?.unlocked && state.view === 'snippets' && !libraryViews.snippets.draft) renderLibrary('snippets');
});
