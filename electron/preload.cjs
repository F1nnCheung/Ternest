const { contextBridge, ipcRenderer, webUtils } = require('electron');

const allowed = new Set(['status', 'create', 'restore', 'unlock', 'lock', 'save', 'remove', 'importKey', 'chooseSync', 'sync', 'export', 'connect', 'connectLocal', 'attachLocal', 'disconnect', 'trust', 'sendSnippet', 'sftpList', 'sftpMkdir', 'sftpRename', 'sftpRemove', 'sftpUpload', 'sftpDownload', 'sftpCancel', 'sftpUploadFolder', 'sftpUploadPath', 'sftpDownloadTo', 'localList', 'localChoose', 'localOpen']);
contextBridge.exposeInMainWorld('ternest', {
  call(action, payload) {
    if (!['shellDirectory', 'shellChangeDirectory', 'preferences', 'appearance', 'localMkdir', 'forwardList', 'forwardStart', 'forwardStop'].includes(action) && !allowed.has(action)) return Promise.reject(new Error('操作不支持'));
    return ipcRenderer.invoke('ternest:action', action, payload);
  },
  filePath(file) { return webUtils.getPathForFile(file); },
  activity() { ipcRenderer.send('ternest:activity'); },
  input(id, data) { ipcRenderer.send('ternest:input', id, data); },
  resize(id, columns, rows) { ipcRenderer.send('ternest:resize', id, columns, rows); },
  subscribe(callback) {
    const listener = (_event, message) => callback(message);
    ipcRenderer.on('ternest:event', listener);
    return () => ipcRenderer.removeListener('ternest:event', listener);
  }
});
