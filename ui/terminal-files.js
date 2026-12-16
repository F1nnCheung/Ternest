async function uploadTerminalDrop(id, paths) {
  const session = state.sessions.get(id);
  if (!state.status?.unlocked || !session?.connected || session.kind === 'local') throw new Error(t('请将文件拖入已连接的 SSH 终端'));
  if (session.zmodemActive) throw new Error(t('ZMODEM 传输中，请稍后上传'));
  if (!paths.length || paths.length > 1000) throw new Error(t('拖拽文件数量无效'));
  const directory = await call('terminalUploadDirectory', { id });
  if (!state.status?.unlocked || !session.connected) return;
  const destination = directory.path;
  if (!destination.startsWith('/') || /[\x00-\x1f\x7f]/.test(destination)) throw new Error(t('请输入服务器绝对目录路径'));
  enqueueFileJobs(id, 'local', paths, destination);
}

function attachTerminalDrop(id, session) {
  const element = session.element;
  element.addEventListener('dragover', event => {
    if (![...event.dataTransfer.types].includes('Files') && !fileDrag) return;
    event.preventDefault(); event.stopPropagation();
    const allowed = state.status?.unlocked && session.connected && session.kind !== 'local' && !session.zmodemActive;
    event.dataTransfer.dropEffect = allowed ? 'copy' : 'none';
    element.classList.toggle('terminal-drop-active', Boolean(allowed));
  });
  element.addEventListener('dragleave', event => { if (!element.contains(event.relatedTarget)) element.classList.remove('terminal-drop-active'); });
  element.addEventListener('drop', event => {
    event.preventDefault(); event.stopPropagation(); element.classList.remove('terminal-drop-active');
    const internal = fileDrag;
    fileDrag = null; filePointerActive = false;
    const paths = internal?.side === 'local' ? internal.paths : [...event.dataTransfer.files].map(file => window.ternest.filePath(file)).filter(Boolean);
    uploadTerminalDrop(id, paths).catch(error => toast(error.message));
  });
}
