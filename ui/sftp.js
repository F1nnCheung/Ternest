const fileViews = new Map();
const fileTransfers = new Map();
const fileOperations = new Map();
let fileRecordSequence = 0;
let fileDrag = null;
let pendingFileRender = false;
let filePointerActive = false;
let activeFileSide = 'local';
const fileJobs = [];
let startingFileJobs = 0;
const activeFileJobs = new Set();
const startingFileJobMap = new Map();
const fileBatchTransfers = new Map();
const fileTransferJobs = new Map();
let fileConflictQueue = Promise.resolve();
let fileRecordResizeObserver;

function sizeFileRecords(element) {
  const rows = [...element.children].filter(node => node.classList.contains('file-transfer')).slice(0, 3);
  element.style.maxHeight = rows.length ? `${rows.reduce((height, row) => height + row.getBoundingClientRect().height, 0)}px` : '';
  fitActiveTerminal();
}
function enqueueFileJobs(id, side, sources, destination) {
  if (!destination) throw new Error(t('请先打开目标文件夹'));
  if (sources.length + fileJobs.length + startingFileJobs > 5000) throw new Error(t('等待传输的项目过多'));
  const batchId = crypto.randomUUID();
  for (const source of sources) {
    const jobId = crypto.randomUUID();
    const job = { id, side, source, destination, jobId, batchId };
    fileJobs.push(job);
    fileTransfers.set(jobId, { transferId: jobId, sessionId: id, recordOrder: ++fileRecordSequence, direction: side === 'local' ? 'upload' : 'download', name: source.split(/[\\/]/).filter(Boolean).at(-1), state: 'queued', bytes: 0, total: 0 });
  }
  fileView(id).transfersOpen = true;
  if (['sftp', 'terminal'].includes(state.view) && $('.file-transfer-panel')) $('.file-transfer-panel').open = true;
  renderFileTransfers(); drainFileJobs();
}
function drainFileJobs() {
  while (state.status?.unlocked && fileJobs.length && startingFileJobs + activeFileJobs.size < 3) {
    const position = fileJobs.findIndex(job => { const session = state.sessions.get(job.id); return session?.connected && !session.restoringTransfers; });
    if (position < 0) break;
    const [job] = fileJobs.splice(position, 1);
    startingFileJobs++; startingFileJobMap.set(job.jobId, job);
    runFileJob(job).then(async result => {
      if (result.skipped || result.canceled) {
        fileTransfers.set(job.jobId, { ...fileTransfers.get(job.jobId), state: result.skipped ? 'skipped' : 'canceled' });
        return;
      }
      fileTransfers.delete(job.jobId);
      if (job.canceled) await call('sftpCancel', { id: job.id, transferId: result.transferId });
      const progress = fileTransfers.get(result.transferId);
      if (!progress || progress.state === 'running') { activeFileJobs.add(result.transferId); fileBatchTransfers.set(result.transferId, { id: job.id, batchId: job.batchId }); }
    }).catch(error => {
      if ((!state.status?.unlocked || state.sessions.get(job.id)?.reconnecting) && !job.canceled) fileJobs.unshift(job);
      else {
        fileTransfers.set(job.jobId, { ...fileTransfers.get(job.jobId), state: job.canceled ? 'canceled' : 'failed', error: error.message });
        if (!job.canceled && state.status?.unlocked) toast(error.message);
      }
    }).finally(() => { startingFileJobs--; startingFileJobMap.delete(job.jobId); renderFileTransfers(); drainFileJobs(); });
  }
}
async function stopFileBatch(batchId) {
  for (let index = fileJobs.length - 1; index >= 0; index--) if (fileJobs[index].batchId === batchId) {
    const [job] = fileJobs.splice(index, 1);
    fileTransfers.set(job.jobId, { ...fileTransfers.get(job.jobId), state: 'canceled' });
  }
  for (const job of startingFileJobMap.values()) if (job.batchId === batchId) job.canceled = true;
  await Promise.all([...fileBatchTransfers].filter(([, job]) => job.batchId === batchId).map(([transferId, job]) => call('sftpCancel', { id: job.id, transferId }).catch(error => toast(error.message))));
}
async function runFileJob(job) {
  let options = { collision: 'ask' };
  let changedConfirmations = 0;
  while (!job.canceled) {
    const result = await transferEntry(job.id, job.side, job.source, job.destination, options);
    if (!result.conflict) { if (result.transferId) fileTransferJobs.set(result.transferId, { ...job }); return result; }
    const changed = ['replace', 'merge'].includes(options.collision);
    const labels = { mode: '文件类型或权限', size: '大小', modified: '更新时间', identity: '文件被替换', contents: '文件夹内容' };
    const changes = (result.conflict.changes || []).map(field => t(labels[field])).join(' · ');
    if (changed && ++changedConfirmations > 1) throw new Error(`${t('目标项目持续变化，已停止传输。请刷新目录后重试。')}${changes ? `\n${t('变化项：')}${changes}` : ''}`);
    const changeNotice = changed ? `${t('目标项目在确认后发生变化，请重新确认。')}${changes ? `\n${t('变化项：')}${changes}` : ''}\n\n` : '';
    const prompt = fileConflictQueue.then(async () => {
      if (job.canceled) return 'stop';
      // Waiting behind another conflict dialog must follow the same recovery
      // path as the visible dialog; an outage is not a batch-stop decision.
      if (state.sessions.get(job.id)?.reconnecting) return 'recover';
      if (!state.sessions.get(job.id)?.connected) return 'stop';
      if (!state.status?.unlocked) throw new Error(t('请先解锁保险库'));
      const conflict = result.conflict;
      job.promptOpen = true;
      const response = await modal({ title: t('同名项目已存在'), body: `${changeNotice}${t('目标位置已存在同名项目：')}\n${conflict.name}\n${conflict.destination}\n\n${t(conflict.canMerge ? '替换文件夹会移除目标中原有内容；合并保留目标独有文件并覆盖同名普通文件。' : conflict.canReplace ? '替换会在传输完成后覆盖原文件；保留副本会自动使用新名称。' : '文件类型不同或目标为符号链接，可跳过或保留副本。')}\n${t('停止将取消本批次尚未完成的传输。')}`, choices: [
        { value: 'stop', label: t('停止'), kind: 'danger' },
        { value: 'skip', label: t('跳过') },
        { value: 'replace', label: t('替换'), disabled: !conflict.canReplace },
        { value: 'duplicate', label: t('保留副本'), kind: 'primary' },
        ...(conflict.canMerge ? [{ value: 'merge', label: t('合并') }] : [])
      ] });
      job.promptOpen = false;
      if (!state.status?.unlocked) throw new Error(t('请先解锁保险库'));
      return response.action || 'stop';
    });
    fileConflictQueue = prompt.catch(() => {});
    const choice = await prompt;
    if (choice === 'recover') throw new Error(t('连接恢复中，请稍后重试'));
    if (choice === 'stop') { await stopFileBatch(job.batchId); return { canceled: true }; }
    if (job.canceled) return { canceled: true };
    if (choice === 'skip') return { skipped: true };
    options = { collision: ['replace', 'merge'].includes(choice) ? choice : 'duplicate', conflictToken: result.conflict.token };
  }
  return { canceled: true };
}
function fileSelection(view) {
  if (!view.selectedPaths) view.selectedPaths = new Set(view.selectedPath ? [view.selectedPath] : []);
  return view.selectedPaths;
}
function selectedFiles(view) { const selection = fileSelection(view); return visibleFiles(view).filter(({ entry }) => selection.has(entry.path)); }
function fileView(id) {
  if (!fileViews.has(id)) fileViews.set(id, { listing: null, loading: false, error: '', revision: 0, transfersOpen: false, query: '', showHidden: false, selectedPath: '', local: { listing: null, loading: false, error: '', revision: 0, query: '', showHidden: false, selectedPath: '' } });
  return fileViews.get(id);
}
function fileSize(bytes) {
  if (!Number.isFinite(bytes)) return '—';
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes / 1024; let unit = 0;
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit++; }
  return `${value.toFixed(1)} ${units[unit]}`;
}
function fileAction(label, action, index = '', side = 'remote', compact = false, disabled = false) {
  const icons = { hosts: 'server', terminal: 'terminal', parent: 'arrow-up', refresh: 'refresh-cw', mkdir: 'folder-plus', upload: 'upload', uploadFolder: 'folder-up', download: 'download', rename: 'pencil', remove: 'trash-2', compress: 'archive', extract: 'package-open', choose: 'folder-open', open: 'external-link', transfer: side === 'local' ? 'arrow-right' : 'arrow-left' };
  return `<button type="button" class="button${compact ? ' file-icon-action' : ''}" data-file-action="${action}" data-side="${side}" data-index="${index}" aria-label="${label}" title="${label}" data-tooltip="${disabled ? t('请先选择文件或文件夹') : label}" ${disabled ? 'disabled' : ''}>${icons[action] ? icon(icons[action]) : ''}${compact ? '' : label}</button>`;
}
function visibleFiles(view) {
  const query = (view.query || '').trim().toLocaleLowerCase(window.ternestI18n.language);
  const sorting = view.sort || { key: 'name', direction: 'ascending' };
  const compareNames = (first, second) => first.localeCompare(second, window.ternestI18n.language, { numeric: true, sensitivity: 'base' });
  return (view.listing?.entries || []).map((entry, index) => ({ entry, index })).filter(({ entry }) => (view.showHidden || !(entry.hidden || entry.name.startsWith('.'))) && (!query || entry.name.toLocaleLowerCase(window.ternestI18n.language).includes(query))).sort((first, second) => {
    const folders = Number(second.entry.type === 'directory') - Number(first.entry.type === 'directory');
    if (folders) return folders;
    let difference;
    if (sorting.key === 'modified' || sorting.key === 'size') {
      const left = first.entry[sorting.key], right = second.entry[sorting.key];
      if (!Number.isFinite(left) || !Number.isFinite(right)) return Number(Number.isFinite(right)) - Number(Number.isFinite(left)) || compareNames(first.entry.name, second.entry.name);
      difference = left - right;
    } else difference = compareNames(sorting.key === 'kind' ? fileKind(first.entry) : first.entry.name, sorting.key === 'kind' ? fileKind(second.entry) : second.entry.name);
    return difference * (sorting.direction === 'descending' ? -1 : 1) || compareNames(first.entry.name, second.entry.name) || first.index - second.index;
  });
}
function fileSortButton(side, view, key, label) {
  const sorting = view.sort || { key: 'name', direction: 'ascending' };
  const active = sorting.key === key;
  const next = active ? sorting.direction === 'ascending' ? '降序' : '升序' : ['modified', 'size'].includes(key) ? '降序' : '升序';
  return `<button type="button" class="file-sort ${active ? 'active' : ''}" data-file-sort="${key}" data-side="${side}" aria-label="${t(label)} · ${t(next)}" title="${t(label)} · ${t(next)}"><span>${t(label)}</span>${icon(active && sorting.direction === 'descending' ? 'arrow-down' : 'arrow-up')}</button>`;
}
function updateFileSortHeaders(side, view) {
  const sorting = view.sort || { key: 'name', direction: 'ascending' };
  for (const button of content.querySelectorAll(`[data-pane="${side}"] [data-file-sort]`)) {
    const active = button.dataset.fileSort === sorting.key;
    button.closest('th').setAttribute('aria-sort', active ? sorting.direction : 'none');
    const label = ({ name: '名称', modified: '更新时间', kind: '文件类型', size: '大小' })[button.dataset.fileSort];
    button.outerHTML = fileSortButton(side, view, button.dataset.fileSort, label);
  }
}
function fileKind(entry) {
  if (entry.type === 'directory') return t('文件夹');
  if (entry.type === 'symlink') return t('符号链接');
  if (entry.type !== 'file') return t('特殊文件');
  const extension = entry.name.match(/\.([^./]+)$/)?.[1];
  return extension && extension.length <= 12 ? `${extension.toUpperCase()} ${t('文件')}` : t('文件');
}
function fileDate(seconds) {
  if (!Number.isFinite(seconds)) return '—';
  const date = new Date(seconds * 1000);
  if (!Number.isFinite(date.getTime())) return '—';
  return new Intl.DateTimeFormat(window.ternestI18n.language, { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).format(date);
}
function fileCount(view) {
  if (view.loading) return t('正在读取目录…');
  if (!view.listing) return t('等待加载');
  const visible = visibleFiles(view).length;
  const count = visible === view.listing.total ? `${visible} ${t('个项目')}` : `${t('显示')} ${visible} ${t('项')} · ${t('共')} ${view.listing.total} ${t('项')}`;
  return `${count}${selectedFiles(view).length ? ` · ${t('已选')} ${selectedFiles(view).length}` : ''}${view.listing.truncated ? t(' · 显示前 5000 项') : ''}`;
}
function fileSelectionActions(side, view) {
  const selected = selectedFiles(view);
  const index = selected[0]?.index ?? '';
  const transferable = selected.length && selected.every(({ entry }) => ['file', 'directory'].includes(entry.type));
  const archiving = view.archive?.state === 'running' || view.removal?.state === 'running';
  const selectedName = selected.length === 1 && selected[0].entry.type === 'file' ? selected[0].entry.name : '';
  const format = /\.tar\.gz$/i.test(selectedName) ? 'tar.gz' : selectedName.split('.').at(-1).toLowerCase();
  const archiveActions = (view.archiveTools?.compress.length ? fileAction(t('压缩'), 'compress', index, side, true, !transferable || view.loading || archiving) : '') + (view.archiveTools?.extract.includes(format) ? fileAction(t('解压'), 'extract', index, side, true, view.loading || archiving) : '');
  return fileAction(side === 'local' ? t('上传到右侧') : t('下载到左侧'), 'transfer', index, side, true, !transferable || view.loading) + (side === 'remote' ? archiveActions + fileAction(t('重命名'), 'rename', index, side, true, selected.length !== 1 || view.loading || archiving) + fileAction(t('删除'), 'remove', index, side, true, !selected.length || view.loading || archiving) : '');
}
async function detectArchiveTools(id, force = false) {
  const view = fileView(id);
  if (view.archiveToolsLoading || (!force && view.archiveTools)) return;
  view.archiveToolsLoading = true;
  try { view.archiveTools = await call('sftpArchiveTools', { id }); }
  catch { view.archiveTools = { compress: [], extract: [] }; }
  finally {
    view.archiveToolsLoading = false;
    if (state.status?.unlocked && state.view === 'sftp' && state.activeSession === id) { closeFileMenu(); updateFileSelection('remote'); }
  }
}
function fileRows(side, view) {
  const listing = view.listing;
  const parent = listing ? `<tr class="file-parent-row"><td colspan="4"><button class="file-parent" data-file-action="parent" data-side="${side}" aria-label="${t('返回上级目录')}" title="${t('返回上级目录')}" ${view.loading || listing.parent === listing.path ? 'disabled' : ''}>${icon('arrow-up')}<span>..</span></button></td></tr>` : '';
  const items = visibleFiles(view);
  const rows = items.map(({ entry, index }) => {
    const transferable = ['file', 'directory'].includes(entry.type);
    return `<tr data-entry="${index}" data-side="${side}" class="${fileSelection(view).has(entry.path) ? 'selected' : ''}" tabindex="0" draggable="${transferable && !view.loading}"><td><div class="file-entry-name"><input type="checkbox" data-file-check="${side}" data-index="${index}" aria-label="${t('选择')} ${escape(entry.name)}" ${fileSelection(view).has(entry.path) ? 'checked' : ''}><button class="file-name" data-file-action="select" data-side="${side}" data-index="${index}" title="${escape(entry.name)}"><span class="file-type">${icon(entry.type === 'directory' ? 'folder' : entry.type === 'symlink' ? 'file-symlink' : 'file')}</span><span>${escape(entry.name)}</span></button></div></td><td class="file-modified" title="${escape(fileDate(entry.modified))}">${escape(fileDate(entry.modified))}</td><td class="file-kind" title="${escape(fileKind(entry))}">${escape(fileKind(entry))}</td><td class="file-bytes" title="${entry.type === 'directory' ? '' : `${entry.size ?? '—'} B`}">${entry.type === 'directory' ? '—' : fileSize(entry.size)}</td></tr>`;
  }).join('');
  const empty = `<tr><td colspan="4" class="file-empty">${view.loading ? t('正在读取…') : view.error ? t('请检查路径或目录权限后刷新') : view.query ? t('没有匹配的文件或文件夹') : t('当前没有可显示的项目')}</td></tr>`;
  return parent + (rows || empty);
}
function updateFileRows(side) {
  const root = fileView(state.activeSession);
  const view = side === 'local' ? root.local : root;
  const pane = content.querySelector(`[data-pane="${side}"]`);
  if (!pane) return;
  pane.querySelector('tbody').innerHTML = fileRows(side, view);
  pane.querySelector('.file-item-count').textContent = fileCount(view);
  const actions = pane.querySelector('.file-selection-actions');
  actions.innerHTML = fileSelectionActions(side, view); actions.hidden = !selectedFiles(view).length;
}
function updateFileSelection(side) {
  const root = fileView(state.activeSession);
  const view = side === 'local' ? root.local : root;
  const pane = content.querySelector(`[data-pane="${side}"]`);
  if (!pane) return;
  for (const row of pane.querySelectorAll('tr[data-entry]')) {
    const selected = fileSelection(view).has(view.listing?.entries[Number(row.dataset.entry)]?.path);
    row.classList.toggle('selected', selected); row.querySelector('[data-file-check]').checked = selected;
  }
  const all = pane.querySelector('[data-file-all]');
  const count = selectedFiles(view).length;
  all.checked = count > 0 && count === visibleFiles(view).length;
  all.indeterminate = count > 0 && !all.checked;
  pane.querySelector('.file-item-count').textContent = fileCount(view);
  const actions = pane.querySelector('.file-selection-actions');
  actions.innerHTML = fileSelectionActions(side, view); actions.hidden = !count;
}
function filePane(side, view) {
  const local = side === 'local';
  const listing = view.listing;
  return `<section class="file-pane" data-pane="${side}" aria-label="${local ? t('本机文件') : t('服务器文件')}">
    <div class="file-pane-title"><strong>${icon(local ? 'hard-drive' : 'server')}${local ? t('本机') : t('服务器')}</strong><div><div class="file-selection-actions" ${selectedFiles(view).length ? '' : 'hidden'}>${fileSelectionActions(side, view)}</div><label class="file-search ${view.query ? 'has-query' : ''}">${icon('search')}<input type="search" data-file-search="${side}" aria-label="${local ? t('搜索本机文件和文件夹') : t('搜索服务器文件和文件夹')}" placeholder="${t('搜索当前目录')}" title="${t('按名称搜索当前目录，不搜索子目录')}" value="${escape(view.query)}" spellcheck="false"></label>${fileAction(t('新建文件夹'), 'mkdir', '', side, true)}<button type="button" class="button file-icon-action" data-file-action="hidden" data-side="${side}" aria-pressed="${view.showHidden}" aria-label="${view.showHidden ? t('不显示隐藏文件和文件夹') : t('显示隐藏文件和文件夹')}" title="${view.showHidden ? t('不显示隐藏文件和文件夹') : t('显示隐藏文件和文件夹')}">${icon(view.showHidden ? 'eye-off' : 'eye')}</button>${fileAction(local ? t('刷新本机') : t('刷新'), 'refresh', '', side, true)}</div></div>
    <form class="file-pathbar" id="${local ? 'local' : 'file'}-path-form">${fileAction(local ? t('本机上一级') : t('上一级'), 'parent', '', side, true)}<input id="${local ? 'local' : 'file'}-path" aria-label="${local ? t('本机目录') : t('远程目录')}" value="${escape(listing?.path || (local ? '' : '.'))}" spellcheck="false" ${view.loading ? 'disabled' : ''}><button class="button" type="submit" aria-label="${local ? t('前往本机目录') : t('前往')}" title="${local ? t('前往本机目录') : t('前往')}" ${view.loading ? 'disabled' : ''}>${t('前往')}</button></form>
    ${local && listing?.roots.length > 1 ? `<label class="file-drives">${t('磁盘')}<select id="local-drive">${listing.roots.map(root => `<option ${listing.path.toLowerCase().startsWith(root.toLowerCase()) ? 'selected' : ''}>${escape(root)}</option>`).join('')}</select></label>` : ''}
    <p class="form-error ${local ? 'local-error' : 'file-error'}" role="alert">${escape(view.error)}</p>
    <div class="file-table-wrap" aria-busy="${view.loading}"><table class="file-table"><colgroup><col class="file-column-name"><col class="file-column-date"><col class="file-column-kind"><col class="file-column-size"></colgroup><thead><tr><th><div class="file-select-all"><input type="checkbox" data-file-all="${side}" aria-label="${t('全选')}" title="${t('全选当前可见项目')}">${fileSortButton(side, view, 'name', '名称')}</div></th><th>${fileSortButton(side, view, 'modified', '更新时间')}</th><th>${fileSortButton(side, view, 'kind', '文件类型')}</th><th>${fileSortButton(side, view, 'size', '大小')}</th></tr></thead><tbody>${fileRows(side, view)}</tbody></table></div>
    <div class="file-pane-footer"><span class="file-item-count">${fileCount(view)}</span><span>${local ? t('拖至右侧上传 →') : t('← 拖至左侧下载')}</span></div>
  </section>`;
}
function renderSftp() {
  if (!state.status?.unlocked) return;
  if (fileDrag || filePointerActive) { pendingFileRender = true; return; }
  closeFileMenu();
  pendingFileRender = false;
  setHeading(t('文件传输'), t('SFTP 文件'));
  const available = [...state.sessions].filter(([, session]) => (session.connected || session.reconnecting) && session.kind !== 'local');
  if (!available.some(([id]) => id === state.activeSession)) state.activeSession = available[0]?.[0] || null;
  updateChrome();
  if (!state.activeSession) {
    content.innerHTML = h`<div class="empty"><div class="empty-illustration">${icon('folder')}</div><div><h2>先连接一台服务器</h2><p>SFTP 使用现有 SSH 连接与指纹校验。连接后即可浏览目录和传输文件。</p>${fileAction(t('查看主机'), 'hosts')}</div></div>`;
    return;
  }
  const id = state.activeSession;
  const view = fileView(id);
  const session = state.sessions.get(id);
  state.sessions.get(id).workspaceView = 'sftp';
  content.innerHTML = h`<section class="file-workspace" aria-label="SFTP 文件管理">
    <div class="file-panes">${filePane('local', view.local)}${filePane('remote', view)}</div>
    <details class="file-transfer-panel" ${view.transfersOpen ? 'open' : ''}><summary class="file-transfer-heading">${icon('list')}<span>操作记录</span><span id="transfer-summary"></span><span class="chevron">${icon('chevron-up')}</span></summary><div id="file-transfers" aria-live="polite"></div></details>
  </section>`;
  $('.file-transfer-panel').ontoggle = event => { if (event.target.isConnected) view.transfersOpen = event.target.open; };
  for (const side of ['local', 'remote']) {
    const paneView = side === 'local' ? view.local : view;
    const scroller = content.querySelector(`[data-pane="${side}"] .file-table-wrap`);
    scroller.scrollTop = paneView.scrollTop || 0; scroller.scrollLeft = paneView.scrollLeft || 0;
    scroller.onscroll = event => { if (event.target.isConnected) { paneView.scrollTop = scroller.scrollTop; paneView.scrollLeft = scroller.scrollLeft; } };
    $(`#${side === 'local' ? 'local' : 'file'}-path-form`).onsubmit = event => { event.preventDefault(); loadFileDirectory(side, $(`#${side === 'local' ? 'local' : 'file'}-path`).value); };
    content.querySelector(`[data-file-search="${side}"]`).oninput = event => {
      const paneView = side === 'local' ? view.local : view;
      paneView.query = event.target.value;
      event.target.closest('.file-search').classList.toggle('has-query', Boolean(event.target.value));
      fileSelection(paneView).clear(); paneView.selectedPath = '';
      paneView.scrollTop = 0;
      scroller.scrollTop = 0;
      updateFileRows(side);
      updateFileSelection(side);
    };
  }
  if ($('#local-drive')) $('#local-drive').onchange = event => loadFileDirectory('local', event.target.value);
  bindFileDrag(id);
  updateFileSelection('local'); updateFileSelection('remote');
  updateFileSortHeaders('local', view.local); updateFileSortHeaders('remote', view);
  renderFileTransfers();
  if (session.connected) detectArchiveTools(id);
  if (session.connected && !view.loading && !view.error && (!view.listing || (session.followTerminalDirectory && session.terminalDirectory && session.terminalDirectory !== view.listing.path))) loadFileDirectory('remote', session.followTerminalDirectory && session.terminalDirectory || '.', id, 'terminal');
  if (!view.local.listing && !view.local.loading && !view.local.error) loadFileDirectory('local', undefined, id);
  for (const side of ['local', 'remote']) {
    const paneView = side === 'local' ? view.local : view;
    if (session.connected && paneView.dirty && !paneView.loading) { paneView.dirty = false; loadFileDirectory(side, paneView.listing?.path, id); }
  }
}
async function loadFileDirectory(side, directory, id = state.activeSession, source = 'sftp') {
  if (!id) return;
  const root = fileView(id);
  const view = side === 'local' ? root.local : root;
  const changedDirectory = directory !== view.listing?.path;
  if (side === 'remote' && source === 'sftp' && changedDirectory) state.sessions.get(id).followTerminalDirectory = false;
  view.requestedPath = directory;
  const revision = ++view.revision;
  view.loading = true; view.error = '';
  if (state.view === 'sftp' && state.activeSession === id) {
    const pane = content.querySelector(`[data-pane="${side}"]`);
    if (view.listing && pane) {
      pane.querySelector('.file-table-wrap').setAttribute('aria-busy', 'true');
      pane.querySelectorAll('.file-pathbar input, .file-pathbar button').forEach(element => { element.disabled = true; });
    } else renderSftp();
  }
  let timeout;
  try {
    view.directoryRequest = call(side === 'local' ? 'localList' : 'sftpList', { id, path: directory });
    const listing = await Promise.race([view.directoryRequest, new Promise((_resolve, reject) => { timeout = setTimeout(() => reject(new Error(t('目录读取超时，可刷新重试或重新连接'))), 30000); })]);
    if (view.revision === revision) {
      if (changedDirectory && listing.path !== view.listing?.path) { view.query = ''; view.selectedPath = ''; fileSelection(view).clear(); view.scrollTop = 0; view.scrollLeft = 0; }
      view.listing = listing;
    }
  } catch (error) {
    if (view.revision === revision) view.error = h`无法读取目录：${error.message}`;
  } finally {
    clearTimeout(timeout);
    if (view.revision === revision) {
      view.loading = false; view.directoryRequest = null;
      if (state.view === 'sftp' && state.activeSession === id && state.status?.unlocked) renderSftp();
    }
  }
}
function loadRemoteDirectory(directory) { return loadFileDirectory('remote', directory); }
async function transferEntry(id, side, source, destination, options = {}) {
  if (!destination) throw new Error(t('请先打开目标文件夹'));
  return call(side === 'local' ? 'sftpUploadPath' : 'sftpDownloadTo', { id, path: side === 'local' ? destination : source, localPath: side === 'local' ? source : destination, ...options });
}
function bindFileDrag(id) {
  for (const pane of content.querySelectorAll('[data-pane]')) {
    const side = pane.dataset.pane;
    pane.ondragstart = event => {
      const row = event.target.closest('tr[data-entry]');
      const root = fileView(id);
      const view = side === 'local' ? root.local : root;
      const entry = view.listing?.entries[Number(row?.dataset.entry)];
      if (!entry || view.loading || !['directory', 'file'].includes(entry.type)) { event.preventDefault(); return; }
      if (!fileSelection(view).has(entry.path)) { fileSelection(view).clear(); fileSelection(view).add(entry.path); view.selectedPath = entry.path; updateFileSelection(side); }
      const selected = selectedFiles(view);
      if (selected.some(item => !['file', 'directory'].includes(item.entry.type))) { event.preventDefault(); toast(t('不支持传输符号链接或特殊文件')); return; }
      fileDrag = { id, side, path: entry.path, paths: selected.map(item => item.entry.path) };
      event.dataTransfer.effectAllowed = 'copy';
      event.dataTransfer.setData('application/x-ternest-file', 'transfer');
      event.dataTransfer.setData('text/plain', entry.name);
    };
    pane.ondragover = event => {
      const internal = fileDrag?.id === id && fileDrag.side !== side;
      const external = side === 'remote' && [...event.dataTransfer.types].includes('Files');
      const root = fileView(id);
      const view = side === 'local' ? root.local : root;
      if ((!internal && !external) || !view.listing) return;
      event.preventDefault(); event.dataTransfer.dropEffect = 'copy';
      pane.classList.add('drop-active');
      pane.querySelectorAll('.drop-folder').forEach(row => row.classList.remove('drop-folder'));
      const row = event.target.closest('tr[data-entry]');
      if (view.listing.entries[Number(row?.dataset.entry)]?.type === 'directory') row.classList.add('drop-folder');
    };
    pane.ondragleave = event => { if (!pane.contains(event.relatedTarget)) pane.classList.remove('drop-active'); };
    pane.ondrop = event => {
      event.preventDefault();
      pane.classList.remove('drop-active');
      pane.querySelectorAll('.drop-folder').forEach(row => row.classList.remove('drop-folder'));
      const root = fileView(id);
      const view = side === 'local' ? root.local : root;
      if (!view.listing) return;
      const row = event.target.closest('tr[data-entry]');
      const folder = view.listing.entries[Number(row?.dataset.entry)];
      const destination = folder?.type === 'directory' ? folder.path : view.listing.path;
      const drag = fileDrag;
      fileDrag = null;
      filePointerActive = false;
      if (drag?.id === id && drag.side !== side) { try { enqueueFileJobs(id, drag.side, drag.paths, destination); } catch (error) { toast(error.message); } }
      else if (side === 'remote' && event.dataTransfer.files.length) {
        const paths = [...event.dataTransfer.files].map(file => window.ternest.filePath(file)).filter(Boolean);
        try { enqueueFileJobs(id, 'local', paths, destination); } catch (error) { toast(error.message); }
      }
    };
    pane.ondragend = () => {
      fileDrag = null;
      filePointerActive = false;
      content.querySelectorAll('.drop-active, .drop-folder').forEach(node => node.classList.remove('drop-active', 'drop-folder'));
      if (pendingFileRender && state.view === 'sftp') renderSftp();
    };
  }
}
function recordFileOperation(id, job) {
  const firstUpdate = !fileOperations.has(job.jobId);
  fileOperations.set(job.jobId, { ...job, sessionId: id, recordOrder: fileOperations.get(job.jobId)?.recordOrder ?? ++fileRecordSequence });
  if (firstUpdate) {
    fileView(id).transfersOpen = true;
    if (state.status?.unlocked && ['sftp', 'terminal'].includes(state.view) && state.activeSession === id && $('.file-transfer-panel')) $('.file-transfer-panel').open = true;
  }
  const finished = [...fileOperations].filter(([, item]) => item.state !== 'running');
  while (finished.length > 30) fileOperations.delete(finished.shift()[0]);
  renderFileTransfers();
}
function fileActivityRow({ operation, state, symbol, name, details, status, progress, error, cancelAction, cancelId, pauseAction, resumeAction }) {
  return `<div class="file-transfer${operation ? ' file-operation' : ''}"${operation ? ` data-operation="${escape(operation)}"` : ''} data-state="${escape(state)}">
    <strong class="file-activity-name">${icon(symbol)}<span title="${escape(name)}">${escape(name)}</span></strong>
    <span class="file-activity-details" title="${escape(details)}">${escape(details)}</span>
    <div class="file-activity-status">
      ${pauseAction ? `<button type="button" class="button" data-file-action="pause" data-job="${escape(cancelId)}">${t('暂停')}</button>` : ''}
      ${resumeAction ? `<button type="button" class="button" data-file-action="resume" data-job="${escape(cancelId)}">${t('继续传输')}</button>` : ''}
      ${cancelAction ? `<button type="button" class="button" data-file-action="${escape(cancelAction)}" data-job="${escape(cancelId)}">${t('取消')}</button>` : ''}
      <span class="${state === 'failed' ? 'danger' : ''}">${escape(status)}</span>
    </div>
    ${progress ? `<progress max="${Math.max(1, progress.max)}" ${progress.value === undefined ? '' : `value="${progress.value}"`} aria-label="${escape(progress.label)}"></progress>` : ''}
    ${error ? `<span class="file-activity-error danger">${escape(error)}</span>` : ''}
  </div>`;
}
function archiveRecord(job) {
  const label = t(job.operation === 'compress' ? '压缩' : '解压');
  const stage = t(({ checking: '正在检查文件', compressing: '正在压缩', extracting: '正在解压', publishing: '正在保存结果', cleaning: '正在清理临时文件', canceling: '正在取消' })[job.stage]);
  const running = job.state === 'running';
  const countStage = ['publishing', 'cleaning'].includes(job.stage) && Number.isFinite(job.stageTotal);
  const total = countStage ? job.stageTotal : job.stage === 'extracting' ? job.total : 0;
  const completed = countStage ? job.stageCompleted : job.bytes;
  const status = ({ completed: t('已完成'), failed: t('失败'), canceled: t('已取消') })[job.state] || stage;
  let details = `${job.completedFiles || 0}/${job.files || 0} ${t('个项目')} · ${fileSize(job.bytes)} / ${fileSize(job.total)}`;
  if (job.error) details = '';
  else if (job.state === 'completed') details = job.target;
  else if (running && countStage) details = `${completed}/${total} ${t('个项目')}`;
  if (job.skipped) details = [details, `${t('已跳过符号链接')} ${job.skipped}`].filter(Boolean).join(' · ');
  const cancel = running && job.operation === 'extract' && !['canceling', 'cleaning'].includes(job.stage);
  return fileActivityRow({
    operation: job.operation, state: job.state, symbol: job.operation === 'compress' ? 'archive' : 'package-open',
    name: `${label} ${job.name}`, details, status, error: job.error && t(job.error),
    progress: running && { max: total, value: total > 0 ? completed : undefined, label: stage },
    cancelAction: cancel && 'cancel-archive', cancelId: job.jobId
  });
}
function removalRecord(job) {
  const label = job.state === 'completed' ? t('删除成功') : job.state === 'failed' ? t('删除未全部完成') : t(job.stage === 'checking' ? '正在检查待删除项目' : '正在删除');
  return fileActivityRow({
    operation: 'remove', state: job.state, symbol: 'trash-2', name: `${t('删除')} ${job.target}`,
    details: `${job.deleted}/${job.total} ${t('个项目')}`, status: label, error: job.failures?.map(t).join('\n'),
    progress: job.state === 'running' && { max: job.total, value: job.stage === 'checking' ? undefined : job.deleted, label: t('删除进度') }
  });
}
async function archiveFiles(operation, id, view) {
  const selected = selectedFiles(view).map(({ entry }) => entry);
  const directory = view.listing.path;
  if (!selected.length) return;
  await detectArchiveTools(id);
  const requirement = t('仅使用服务器已有工具，不安装任何组件。不会覆盖同名文件，源文件保持不变。');
  let options;
  if (operation === 'compress') {
    if (!view.archiveTools?.compress.length) throw new Error(t('服务器未检测到此格式所需的压缩工具，已停止操作；不会安装任何组件'));
    const format = await modal({ title: t('选择压缩格式'), body: requirement, choices: [{ value: 'stop', label: t('取消') }, ...view.archiveTools.compress.map((value, index) => ({ value, label: `.${value}`, kind: index === 0 ? 'primary' : undefined }))] });
    if (!['tar.gz', 'zip'].includes(format.action)) return;
    const name = await modal({ title: t('压缩选中项目'), body: `${selected.map(entry => entry.name).join('\n')}\n${requirement}`, input: true, inputType: 'text', inputLabel: t('压缩包名称'), inputValue: `${selected.length === 1 ? selected[0].name : 'archive'}.${format.action}`, accept: t('压缩') });
    if (!name.accepted) return;
    options = { operation, directory, names: selected.map(entry => entry.name), format: format.action, name: name.value };
  } else {
    if (selected.length !== 1 || selected[0].type !== 'file') return;
    const format = /\.tar\.gz$/i.test(selected[0].name) ? 'tar.gz' : selected[0].name.split('.').at(-1).toLowerCase();
    if (!view.archiveTools?.extract.includes(format)) throw new Error(t('服务器未检测到此格式所需的压缩工具，已停止操作；不会安装任何组件'));
    const choice = await modal({ title: t('选择解压位置'), body: `${selected[0].name}\n${requirement}\n${t('拒绝包含越界路径、符号链接和特殊文件的压缩包。')}`, choices: [{ value: 'stop', label: t('取消') }, { value: 'current', label: t('当前目录') }, { value: 'folder', label: t('新文件夹'), kind: 'primary' }] });
    if (!['current', 'folder'].includes(choice.action)) return;
    options = { operation, directory, source: selected[0].name, destination: choice.action };
    if (choice.action === 'folder') {
      const name = await modal({ title: t('解压到新文件夹'), body: requirement, input: true, inputType: 'text', inputLabel: t('文件夹名称'), inputValue: selected[0].name.replace(/\.(tar\.gz|tgz|tar|zip)$/i, '') || 'extracted', accept: t('解压') });
      if (!name.accepted) return;
      options.name = name.value;
    }
  }
  const job = await call('sftpArchive', { id, ...options });
  if (!view.archive || view.archive.jobId !== job.jobId) view.archive = job;
  recordFileOperation(id, view.archive);
  if (state.activeSession === id && state.view === 'sftp') updateFileSelection('remote');
}
function renderFileTransfers() {
  const element = $('#file-transfers'); if (!element) return;
  fileRecordResizeObserver?.disconnect();
  const transfers = [...fileTransfers.values(), ...fileOperations.values()].filter(item => item.sessionId === state.activeSession).sort((first, second) => second.recordOrder - first.recordOrder);
  const running = transfers.filter(item => ['running', 'queued', 'reconnecting'].includes(item.state)).length;
  const failed = transfers.filter(item => item.state === 'failed').length;
  $('#transfer-summary').textContent = running ? h`${running} 个进行中` : failed ? h`${failed} 个失败 · ${transfers.length} 条记录` : transfers.length ? h`${transfers.length} 条记录` : t('尚无操作');
  element.innerHTML = transfers.length ? transfers.map(item => {
    if (item.operation === 'remove') return removalRecord(item);
    if (item.operation) return archiveRecord(item);
    const active = ['running', 'queued', 'reconnecting'].includes(item.state);
    const percent = item.total > 0 ? Math.min(100, Math.floor(item.bytes / item.total * 100)) : item.state === 'completed' ? 100 : 0;
    const label = { queued: item.cancelRequested ? t('正在取消…') : t('等待中'), running: item.stage === 'cleaning' ? t('正在清理临时文件') : item.cancelRequested ? t('正在取消…') : item.stage === 'checking' ? t('正在检查文件夹') : item.stage === 'preparing' ? t('正在创建目标文件夹') : item.stage === 'choosing' ? t('等待选择文件或目录') : item.stage === 'verifying' ? t('校验续传内容') : item.stage === 'publishing' ? t('正在保存结果') : `${percent}%`, paused: t('已暂停'), completed: t('已完成'), failed: t('失败'), canceled: t('已取消'), skipped: t('已跳过') }[item.state];
    const details = `${fileSize(item.bytes)} / ${fileSize(item.total)}${Number.isFinite(item.files) ? h` · ${item.completedFiles || 0}/${item.files} 个文件` : ''}${item.stage === 'cleaning' && item.cleanupTotal ? ` · ${t('清理进度')} ${item.cleanupDeleted || 0}/${item.cleanupTotal}` : ''}${item.skippedFiles ? ` · ${t('已跳过')} ${item.skippedFiles}` : ''}${item.resumedBytes ? ` · ${t('已续传')} ${fileSize(item.resumedBytes)}` : ''}${!active && item.resumable ? ` · ${t('进度已保留')}` : ''}`;
    return fileActivityRow({
      state: item.state, symbol: item.direction === 'upload' ? 'upload' : 'download', name: `${item.protocol === 'zmodem' ? 'ZMODEM · ' : ''}${t(item.direction === 'upload' ? '上传' : '下载')} ${item.name}`,
      details, status: item.state === 'reconnecting' ? t('等待自动重连') : label, error: item.error && t(item.error),
      progress: active && { max: 100, value: percent, label: `${item.name} · ${t('文件传输进度')}` },
      cancelAction: active ? !item.cancelRequested && item.stage !== 'cleaning' && (item.protocol === 'zmodem' ? 'cancel-zmodem' : 'cancel') : item.resumable && fileTransferJobs.has(item.transferId) ? 'discard' : false, cancelId: item.transferId,
      pauseAction: !item.cancelRequested && item.protocol !== 'zmodem' && ['running', 'reconnecting'].includes(item.state) && !['publishing', 'cleaning'].includes(item.stage),
      resumeAction: ['paused', 'failed'].includes(item.state) && item.resumable && fileTransferJobs.has(item.transferId)
    });
  }).join('') : `<p class="file-transfer-empty">${t('本次会话还没有文件操作。')}</p>`;
  const latest = transfers[0]?.transferId || transfers[0]?.jobId || '';
  if (element.dataset.latestRecord !== latest) { element.scrollTop = 0; element.dataset.latestRecord = latest; }
  sizeFileRecords(element);
  fileRecordResizeObserver = new ResizeObserver(() => { if (element.isConnected) sizeFileRecords(element); });
  for (const row of [...element.children].slice(0, 3)) fileRecordResizeObserver.observe(row);
}
async function handleFileAction(action, element) {
  if (action === 'hosts') return setView('hosts');
  if (action === 'terminal') return setView('terminal');
  const id = state.activeSession;
  if (!id || (!state.sessions.get(id)?.connected && !(state.sessions.get(id)?.reconnecting && ['pause', 'cancel'].includes(action)))) throw new Error(t('SSH 会话已断开，请重新连接'));
  const root = fileView(id);
  const side = element.dataset.side || 'remote';
  const view = side === 'local' ? root.local : root;
  if (action === 'cancel-archive') return call('sftpArchiveCancel', { id, jobId: element.dataset.job });
  if (action === 'cancel-zmodem') return call('terminalTransferCancel', { id });
  if (action === 'pause') return call('sftpPause', { id, transferId: element.dataset.job });
  if (action === 'discard') {
    await call('sftpDiscard', { id, transferId: element.dataset.job });
    const item = fileTransfers.get(element.dataset.job);
    if (item) { item.state = 'canceled'; item.resumable = false; item.error = ''; }
    renderFileTransfers(); return;
  }
  if (action === 'resume') {
    const job = fileTransferJobs.get(element.dataset.job);
    if (job) { enqueueFileJobs(id, job.side, [job.source], job.destination); fileTransfers.delete(element.dataset.job); fileTransferJobs.delete(element.dataset.job); }
    return;
  }
  if (action === 'cancel') {
    const transferId = element.dataset.job;
    const position = fileJobs.findIndex(job => job.jobId === transferId);
    if (position !== -1) { fileJobs.splice(position, 1); fileTransfers.get(transferId).state = 'canceled'; renderFileTransfers(); return; }
    const starting = startingFileJobMap.get(transferId);
    if (starting) { starting.canceled = true; fileTransfers.get(transferId).cancelRequested = true; renderFileTransfers(); return; }
    const item = fileTransfers.get(transferId);
    if (item) { item.cancelRequested = true; renderFileTransfers(); }
    try { return await call('sftpCancel', { id, transferId }); }
    catch (error) { if (item) { item.cancelRequested = false; renderFileTransfers(); } throw error; }
  }
  if (action === 'hidden') { view.showHidden = !view.showHidden; fileSelection(view).clear(); view.selectedPath = ''; renderSftp(); return; }
  if (action === 'refresh') { if (side === 'remote') detectArchiveTools(id, true); return loadFileDirectory(side, view.listing?.path); }
  if (!view.listing || view.loading) throw new Error(t('请先等待读取目录完成'));
  if (action === 'parent') return loadFileDirectory(side, view.listing.parent);
  if (action === 'transfer') return enqueueFileJobs(id, side, selectedFiles(view).map(item => item.entry.path), side === 'local' ? root.listing?.path : root.local.listing?.path);
  if (['compress', 'extract'].includes(action) && side === 'remote') return archiveFiles(action, id, view);
  if (action === 'remove') {
    if (view.removal?.state === 'running') throw new Error(t('当前会话正在删除项目，请等待完成'));
    const selected = selectedFiles(view);
    if (!selected.length || !(await modal({ title: t('删除选中项目？'), body: `${selected.length} ${t('个项目')}\n${selected.map(({ entry }) => entry.name).join('\n')}\n${t('将删除选中的文件和文件夹及其全部内容（包括隐藏文件），删除无法撤销，也不会放入回收站。')}\n${t('符号链接只删除链接本身，不删除链接指向的内容。')}`, accept: t('删除') })).accepted) return;
    await call('sftpRemove', { id, paths: selected.map(({ entry }) => entry.path) });
    return;
  }
  if (action === 'mkdir') {
    const result = await modal({ title: t('新建文件夹'), body: h`在 ${view.listing.path} 中创建文件夹。`, input: true, inputType: 'text', inputLabel: t('文件夹名称'), accept: t('创建') });
    if (!result.accepted) return;
    await call(side === 'local' ? 'localMkdir' : 'sftpMkdir', { id, path: view.listing.path, name: result.value });
  } else {
    const entry = view.listing.entries[Number(element.dataset.index)];
    if (!entry) return;
    if (action === 'browse') return loadFileDirectory(side, entry.path);
    if (action === 'rename') {
      const result = await modal({ title: t('重命名'), body: entry.path, input: true, inputType: 'text', inputValue: entry.name, inputLabel: t('新名称'), accept: t('重命名') });
      if (!result.accepted) return;
      await call('sftpRename', { id, path: entry.path, name: result.value });
    }
  }
  if (state.activeSession === id) await loadFileDirectory(side, view.listing.path);
}
document.addEventListener('click', event => {
  const sort = event.target.closest('[data-file-sort]');
  if (sort && state.status?.unlocked) {
    const root = fileView(state.activeSession), view = sort.dataset.side === 'local' ? root.local : root;
    const current = view.sort || { key: 'name', direction: 'ascending' };
    view.sort = { key: sort.dataset.fileSort, direction: current.key === sort.dataset.fileSort ? current.direction === 'ascending' ? 'descending' : 'ascending' : ['modified', 'size'].includes(sort.dataset.fileSort) ? 'descending' : 'ascending' };
    updateFileRows(sort.dataset.side); updateFileSelection(sort.dataset.side); updateFileSortHeaders(sort.dataset.side, view);
    content.querySelector(`[data-pane="${sort.dataset.side}"] [data-file-sort="${view.sort.key}"]`)?.focus({ preventScroll: true });
    return;
  }
  const element = event.target.closest('[data-file-action]');
  if (element) {
    closeFileMenu();
    if (element.dataset.fileAction === 'select') { selectFileRow(element.closest('tr[data-entry]'), event); return; }
    if (!element.disabled) handleFileAction(element.dataset.fileAction, element).catch(error => toast(error.message));
  } else {
    closeFileMenu();
    const row = event.target.closest('tr[data-entry]');
    if (row && state.view === 'sftp' && !event.target.closest('input')) selectFileRow(row, event);
  }
});
function selectFileRow(row, options = {}) {
  const root = fileView(state.activeSession);
  const view = row.dataset.side === 'local' ? root.local : root;
  const path = view.listing?.entries[Number(row.dataset.entry)]?.path;
  if (!path) return;
  const selection = fileSelection(view);
  activeFileSide = row.dataset.side;
  if (options.preserve && selection.has(path)) return updateFileSelection(row.dataset.side);
  if (options.shiftKey && view.selectedPath) {
    const visible = visibleFiles(view).map(item => item.entry.path);
    const start = visible.indexOf(view.selectedPath), end = visible.indexOf(path);
    if (!options.ctrlKey && !options.metaKey) selection.clear();
    if (start !== -1 && end !== -1) for (const item of visible.slice(Math.min(start, end), Math.max(start, end) + 1)) selection.add(item);
    else selection.add(path);
  } else if (options.ctrlKey || options.metaKey) {
    if (selection.has(path)) selection.delete(path); else selection.add(path);
    view.selectedPath = path;
  } else { selection.clear(); selection.add(path); view.selectedPath = path; }
  updateFileSelection(row.dataset.side);
}
function selectAllFiles(side, checked = true) {
  const root = fileView(state.activeSession), view = side === 'local' ? root.local : root;
  view.selectedPaths = new Set(checked ? visibleFiles(view).map(item => item.entry.path) : []);
  view.selectedPath = checked ? visibleFiles(view)[0]?.entry.path || '' : '';
  activeFileSide = side; updateFileSelection(side);
}
document.addEventListener('change', event => {
  if (event.target.matches('[data-file-all]')) selectAllFiles(event.target.dataset.fileAll, event.target.checked);
  if (event.target.matches('[data-file-check]')) {
    const side = event.target.dataset.fileCheck;
    const root = fileView(state.activeSession), view = side === 'local' ? root.local : root;
    const entry = view.listing?.entries[Number(event.target.dataset.index)];
    if (!entry) return;
    if (event.target.checked) fileSelection(view).add(entry.path); else fileSelection(view).delete(entry.path);
    view.selectedPath = entry.path; activeFileSide = side; updateFileSelection(side);
  }
});
function closeFileMenu() { document.querySelector('.file-context-menu')?.remove(); }
function openFileMenu(row, left, top) {
  if (!state.status?.unlocked) return;
  closeFileMenu();
  selectFileRow(row, { preserve: true });
  const root = fileView(state.activeSession);
  const view = row.dataset.side === 'local' ? root.local : root;
  const menu = document.createElement('div');
  menu.className = 'file-context-menu'; menu.setAttribute('role', 'menu');
  menu.innerHTML = fileSelectionActions(row.dataset.side, view).replaceAll('file-icon-action', '').replaceAll('type="button"', 'type="button" role="menuitem"');
  for (const button of menu.querySelectorAll('button')) button.insertAdjacentText('beforeend', button.getAttribute('aria-label'));
  document.body.append(menu);
  menu.style.left = `${Math.max(8, Math.min(left, innerWidth - menu.offsetWidth - 8))}px`;
  menu.style.top = `${Math.max(8, Math.min(top, innerHeight - menu.offsetHeight - 8))}px`;
  menu.querySelector('button:not(:disabled)')?.focus();
}
document.addEventListener('contextmenu', event => {
  const row = event.target.closest('tr[data-entry]');
  if (row && state.view === 'sftp') { event.preventDefault(); openFileMenu(row, event.clientX, event.clientY); }
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape') closeFileMenu();
  if (state.view === 'sftp' && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a' && !event.target.closest('input:not([type=checkbox]), textarea, select')) {
    event.preventDefault(); selectAllFiles(event.target.closest('[data-pane]')?.dataset.pane || activeFileSide); return;
  }
  const row = event.target.closest('tr[data-entry]');
  if (row && event.key === 'Enter' && (event.target === row || event.target.closest('.file-name'))) {
    event.preventDefault();
    const view = row.dataset.side === 'local' ? fileView(state.activeSession).local : fileView(state.activeSession);
    const entry = view.listing.entries[Number(row.dataset.entry)];
    if (entry.type === 'directory') loadFileDirectory(row.dataset.side, entry.path);
    else handleFileAction('transfer', row.querySelector('.file-name')).catch(error => toast(error.message));
    return;
  }
  if (row && ((event.shiftKey && event.key === 'F10') || event.key === 'ContextMenu')) {
    event.preventDefault(); const bounds = row.getBoundingClientRect(); openFileMenu(row, bounds.left + 16, bounds.top + bounds.height);
  }
});
document.addEventListener('dblclick', event => {
  const row = event.target.closest('tr[data-entry]');
  if (!row || event.target.closest('input')) return;
  const view = row.dataset.side === 'local' ? fileView(state.activeSession).local : fileView(state.activeSession);
  if (view.loading) return;
  const entry = view.listing.entries[Number(row.dataset.entry)];
  if (entry.type === 'directory') loadFileDirectory(row.dataset.side, entry.path);
  else handleFileAction('transfer', row.querySelector('.file-name')).catch(error => toast(error.message));
});
document.addEventListener('pointerdown', event => {
  const pane = event.target.closest('[data-pane]'); if (pane) activeFileSide = pane.dataset.pane;
  if (event.target.closest('.file-pane tr[draggable=true]')) filePointerActive = true;
});
function releaseFilePointer() {
  filePointerActive = false;
  requestAnimationFrame(() => { if (pendingFileRender && !fileDrag && state.view === 'sftp') renderSftp(); });
}
document.addEventListener('pointerup', releaseFilePointer);
document.addEventListener('pointercancel', releaseFilePointer);
document.addEventListener('dragover', event => event.preventDefault());
document.addEventListener('drop', event => event.preventDefault());
window.ternest.subscribe(message => {
  if (message.event === 'file-removal') {
    const view = fileView(message.id);
    view.removal = message;
    if (view.listing) {
      const removed = new Set(message.removedPaths);
      const previous = view.listing.entries.length;
      view.listing.entries = view.listing.entries.filter(entry => !removed.has(entry.path));
      view.listing.total -= previous - view.listing.entries.length;
      for (const path of removed) fileSelection(view).delete(path);
    }
    const active = state.status?.unlocked && state.view === 'sftp' && state.activeSession === message.id;
    recordFileOperation(message.id, message);
    if (active) { updateFileRows('remote'); updateFileSelection('remote'); }
    if (message.state !== 'running') {
      if (active) loadFileDirectory('remote', view.listing?.path, message.id);
      else view.dirty = true;
    }
  }
  if (message.event === 'archive') {
    const view = fileView(message.id);
    view.archive = message;
    recordFileOperation(message.id, message);
    if (state.status?.unlocked && state.view === 'sftp' && state.activeSession === message.id) updateFileSelection('remote');
    if (message.state !== 'running') {
      if (state.status?.unlocked && state.view === 'sftp' && state.activeSession === message.id) loadFileDirectory('remote', view.listing?.path, message.id);
      else view.dirty = true;
    }
  }
  if (message.event === 'transfer') {
    const session = state.sessions.get(message.id);
    if (session && message.protocol === 'zmodem') session.zmodemActive = message.state === 'running';
    if (['running', 'reconnecting'].includes(message.state) && message.protocol !== 'zmodem') activeFileJobs.add(message.transferId);
    else { activeFileJobs.delete(message.transferId); fileBatchTransfers.delete(message.transferId); }
    const firstUpdate = !fileTransfers.has(message.transferId);
    fileTransfers.set(message.transferId, { ...message, sessionId: message.id, recordOrder: fileTransfers.get(message.transferId)?.recordOrder ?? ++fileRecordSequence });
    if (firstUpdate) {
      fileView(message.id).transfersOpen = true;
      if (['sftp', 'terminal'].includes(state.view) && state.activeSession === message.id && $('.file-transfer-panel')) $('.file-transfer-panel').open = true;
    }
    const finished = [...fileTransfers].filter(([, item]) => !['running', 'queued'].includes(item.state));
    while (finished.filter(([, item]) => item.state !== 'reconnecting').length > 30) { const index = finished.findIndex(([, item]) => item.state !== 'reconnecting'); const [[key]] = finished.splice(index, 1); fileTransfers.delete(key); fileTransferJobs.delete(key); }
    renderFileTransfers();
    if (message.state === 'completed') {
      if (state.status?.unlocked) toast(`${message.name} · ${t(message.direction === 'upload' ? '上传完成' : '下载完成')}`);
      const side = message.direction === 'upload' ? 'remote' : 'local';
      const root = fileView(message.id);
      const view = side === 'local' ? root.local : root;
      if (state.status?.unlocked && state.view === 'sftp' && state.activeSession === message.id) loadFileDirectory(side, view.listing?.path, message.id);
      else view.dirty = true;
    }
    drainFileJobs();
  }
  if (message.event === 'reconnecting') {
    for (const job of startingFileJobMap.values()) if (job.id === message.id && job.promptOpen) closeModal?.({ action: 'recover' });
    for (const item of fileTransfers.values()) if (item.sessionId === message.id && item.state === 'running' && item.protocol !== 'zmodem') item.state = 'reconnecting';
    renderFileTransfers();
  }
  if (message.event === 'recovery-ready') { drainFileJobs(); if (state.activeSession === message.id && state.view === 'sftp' && state.status?.unlocked) renderSftp(); }
  if (message.event === 'disconnected') {
    for (let index = fileJobs.length - 1; index >= 0; index--) if (fileJobs[index].id === message.id) fileJobs.splice(index, 1);
    for (const job of startingFileJobMap.values()) if (job.id === message.id) { job.canceled = true; if (job.promptOpen) closeModal?.({ action: 'stop' }); }
    for (const [transferId, item] of fileTransfers) if (item.sessionId === message.id && !['completed', 'skipped'].includes(item.state)) {
      Object.assign(item, { state: 'canceled', resumable: false, error: '', cancelRequested: false });
      activeFileJobs.delete(transferId); fileBatchTransfers.delete(transferId); fileTransferJobs.delete(transferId);
    }
    renderFileTransfers();
    drainFileJobs();
  }
  if (message.event === 'disconnected' && message.id === state.activeSession && state.view === 'sftp') renderSftp();
  if (message.event === 'locked') { closeFileMenu(); fileDrag = null; filePointerActive = false; pendingFileRender = false; }
});
window.addEventListener('ternest-unlocked', drainFileJobs);
