const { contextBridge, ipcRenderer, webUtils } = require('electron');

const allowed = new Set(['status', 'create', 'restore', 'unlock', 'lock', 'save', 'favoriteHost', 'remove', 'importKey', 'chooseSync', 'sync', 'export', 'connect', 'connectLocal', 'attachLocal', 'disconnect', 'trust', 'sendSnippet', 'sftpList', 'sftpMkdir', 'sftpRename', 'sftpRemove', 'sftpUpload', 'sftpDownload', 'sftpCancel', 'sftpUploadFolder', 'sftpUploadPath', 'sftpDownloadTo', 'localList', 'localChoose', 'localOpen', 'vpnMacHelper']);
contextBridge.exposeInMainWorld('ternest', {
  platform: process.platform,
  systemLanguage: process.argv.includes('--ternest-system-language=zh-CN') ? 'zh-CN' : 'en',
  macVpnSystemHelper: process.argv.includes('--ternest-mac-vpn-system-helper'),
  call(action, payload) {
    if (['terminalTransferCancel', 'terminalUploadDirectory'].includes(action)) return ipcRenderer.invoke('ternest:action', action, payload);
    if (['sftpPause', 'sftpDiscard'].includes(action)) return ipcRenderer.invoke('ternest:action', action, payload);
    if (['enableWorkspaceLock', 'disableWorkspaceLock', 'enableBackups', 'retryDeviceAccess', 'uninstallApplication'].includes(action)) return ipcRenderer.invoke('ternest:action', action, payload);
    if (['chooseBackupDirectory', 'backupNow', 'chooseRestoreBackup'].includes(action)) return ipcRenderer.invoke('ternest:action', action, payload);
    if (['chooseSync', 'sync'].includes(action)) return Promise.reject(new Error('操作不支持'));
    if (action === 'changeDataPassword') return ipcRenderer.invoke('ternest:action', action, payload);
    if (['sftpArchiveTools', 'sftpArchiveCancel'].includes(action)) return ipcRenderer.invoke('ternest:action', action, payload);
    if (['appInfo', 'checkUpdates', 'openProductLink', 'openUpdateDownload', 'openUpdateRelease', 'sftpArchive', 'recoveryInfo', 'verifyRecovery', 'cancelRecovery', 'completeRecovery', 'recoverPassword', 'changePassword', 'setRecovery'].includes(action)) return ipcRenderer.invoke('ternest:action', action, payload);
    if (action === 'vpnAuthorize') return ipcRenderer.invoke('ternest:action', action, payload);
    if (!['localClipboardRead', 'localClipboardWrite', 'localTerminalBell', 'vpnStatus', 'vpnRuntimeHelp', 'vpnImport', 'vpnSave', 'vpnCancelImport', 'vpnConnect', 'vpnDisconnect', 'shellDirectory', 'shellChangeDirectory', 'preferences', 'appearance', 'localMkdir', 'forwardList', 'forwardStart', 'forwardStop'].includes(action) && !allowed.has(action)) return Promise.reject(new Error('操作不支持'));
    return ipcRenderer.invoke('ternest:action', action, payload);
  },
  filePath(file) { return webUtils.getPathForFile(file); },
  vpnInput(data) { ipcRenderer.send('ternest:vpn-input', data); },
  vpnResize(cols, rows) { ipcRenderer.send('ternest:vpn-resize', cols, rows); },
  activity() { ipcRenderer.send('ternest:activity'); },
  network(online) { ipcRenderer.send('ternest:network', online); },
  input(id, data) { ipcRenderer.send('ternest:input', id, data); },
  resize(id, columns, rows) { ipcRenderer.send('ternest:resize', id, columns, rows); },
  subscribe(callback) {
    const listener = (_event, message) => callback(message);
    ipcRenderer.on('ternest:event', listener);
    return () => ipcRenderer.removeListener('ternest:event', listener);
  }
});
