const { app, BrowserWindow, dialog, ipcMain, powerMonitor, shell, clipboard, nativeTheme, Menu, safeStorage, session: electronSession } = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');
const crypto = require('node:crypto');
const { Client, utils } = require('ssh2');
const { StringDecoder } = require('node:string_decoder');
const fsSync = require('node:fs');
const { Vault } = require('../lib/vault.cjs');
const validation = require('../lib/validation.cjs');
const { SftpFiles, filename } = require('../lib/sftp.cjs');
const { RemoteArchives } = require('../lib/remote-archives.cjs');
const { localPath, listLocal } = require('../lib/local-files.cjs');
const { spawnLocalTerminal } = require('../lib/local-terminal.cjs');
const { PortForwarder } = require('../lib/forwarding.cjs');
const { Preferences, WorkspacePolicy } = require('../lib/preferences.cjs');
const { Backups, defaultBackupDirectory, isInsideDirectory } = require('../lib/backups.cjs');
const { WorkspaceAccess } = require('../lib/workspace-access.cjs');
const { questions: recoveryQuestions, answerText } = require('../lib/vault-recovery.cjs');
const { ShellWorkspace, detectShell } = require('../lib/shell-workspace.cjs');
const { configurationDirectory } = require('../lib/config-directory.cjs');
const { vpnProfile, vpnCredentials, vpnRuntimes, VpnConnection } = require('../lib/vpn.cjs');
const { manageMacHelper } = require('../lib/mac-vpn.cjs');
const { manualVpnProfile } = require('../lib/vpn-manual.cjs');
const { links: productLinks, checkForUpdates } = require('../lib/updates.cjs');
const { systemLanguage } = require('../lib/interface-language.cjs');
const { TerminalZmodem } = require('../lib/terminal-zmodem.cjs');
const { SshRecovery } = require('../lib/ssh-recovery.cjs');
const macVpnSystemHelperEnabled = require('../package.json').ternestFeatures?.macVpnSystemHelper === true;

let windowRef;
let vault;
let queue = Promise.resolve();
let preferences;
let workspacePolicy;
let backups;
let workspaceAccess;
let startupError = '';
let vpn;
let vpnImportDraft;
const vpnSessionCredentials = new Map();
let quitting = false;
let defaultInterfaceLanguage = 'en';
let interfaceLanguage = defaultInterfaceLanguage;
let lastLocalBell = 0;
let lastUpdateCheck;
function applicationVersion() { return app.isPackaged ? app.getVersion() : require('../package.json').version; }
function navigateFromMenu(view, section, creation) {
  if (!windowRef) createWindow();
  if (windowRef.isMinimized()) windowRef.restore();
  windowRef.show(); windowRef.focus();
  if (windowRef.webContents.isLoadingMainFrame()) windowRef.webContents.once('did-finish-load', () => send({ event: 'navigate', view, section, creation }));
  else send({ event: 'navigate', view, section, creation });
}
function installApplicationMenu() {
  const english = interfaceLanguage === 'en';
  const vpnSupport = process.platform === 'darwin' ? english ? 'macOS VPN connections require separately installed engines.' : 'macOS VPN 连接需独立安装连接引擎。' : process.platform === 'win32' ? english ? 'Windows VPN connections require separately installed engines and drivers.' : 'Windows VPN 连接需独立安装连接引擎及驱动。' : english ? 'VPN connections are not supported on this platform.' : '当前平台暂不支持 VPN 连接。';
  app.setAboutPanelOptions({ applicationName: 'Ternest', applicationVersion: applicationVersion(), iconPath: path.join(__dirname, '../ui/assets/app-icon.png'), credits: english ? `SSH / SFTP / TCP forwarding\nVPN: .ovpn (TUN) and WireGuard .conf\n${vpnSupport} No VPN service or provider account login is included.` : `SSH / SFTP / TCP 端口转发\nVPN：.ovpn（TUN）与 WireGuard .conf\n${vpnSupport}不提供 VPN 服务或服务商账号直连。` });
  const settings = { id: 'open-settings', label: english ? 'Settings' : '设置', accelerator: 'CmdOrCtrl+,', click: () => navigateFromMenu('sync') };
  const template = [];
  const about = { id:'about-ternest', label:english ? 'About Ternest' : '关于 Ternest', click:() => navigateFromMenu('about') };
  const updates = { id:'check-updates', label:english ? 'Check for updates' : '检查更新', click:() => navigateFromMenu('about', 'updates') };
  if (process.platform === 'darwin') template.push({ label: 'Ternest', submenu: [about, updates, { type: 'separator' }, settings, { type: 'separator' }, { role: 'services' }, { type: 'separator' }, { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' }, { type: 'separator' }, { role: 'quit' }] });
  const creationItems = [['host','hosts','新建主机','New host'], ['forward','forwards','新建转发规则','New forwarding rule'], ['vpn-import','vpn','导入 VPN','Import VPN'], ['vpn-manual','vpn','新建 VPN','New VPN'], ['key','keys','导入密钥','Import key'], ['snippet','snippets','新建命令片段','New snippet']];
  template.push({ label: english ? 'File' : '文件', submenu: [...creationItems.map(([creation, view, chinese, translated]) => ({ id:`new-${creation}`, label:english ? translated : chinese, click:() => navigateFromMenu(view, undefined, creation) })), { type: 'separator' }, { role: 'close' }] });
  template.push({ role: 'editMenu' });
  const settingsSections = [['appearance', '外观', 'Appearance'], ['local-terminal', '本机终端', 'Local terminal'], ['security', '锁定工作台', 'Lock workspace'], ['sync', '资源备份', 'Resource backups'], ['about', '关于 Ternest', 'About Ternest']];
  template.push({ id: 'settings-menu', label: english ? 'Settings' : '设置', submenu: settingsSections.map(([section, chinese, translated]) => ({ id: process.platform !== 'darwin' && section === 'appearance' ? 'open-settings' : `settings-${section}`, label: english ? translated : chinese, accelerator: process.platform !== 'darwin' && section === 'appearance' ? settings.accelerator : undefined, click: () => navigateFromMenu('sync', section) })) });
  template.push({ role: 'viewMenu' }, { role: 'windowMenu' });
  template.push({ id:'help-menu', label:english ? 'Help' : '帮助', submenu:[{ id:'open-documentation', label:english ? 'Documentation' : '文档', click:() => shell.openExternal(productLinks.documentation).catch(() => {}) }, { id:'report-issue', label:english ? 'Report an issue' : '问题反馈', click:() => shell.openExternal(productLinks.issues).catch(() => {}) }, ...(process.platform === 'darwin' ? [] : [{type:'separator'}, about, updates])] });
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}
const dialogTitles = {
  '从另一台设备恢复加密保险库': 'Restore encrypted vault from another device', '选择本机文件夹': 'Choose local folder', '选择 SSH 私钥': 'Choose SSH private key',
  '选择已由网盘或 Syncthing 同步的文件夹': 'Choose a folder synced by cloud storage or Syncthing', '导出加密保险库': 'Export encrypted vault',
  '选择上传文件夹': 'Choose folder to upload', '选择上传文件': 'Choose file to upload', '保存下载文件': 'Save downloaded file',
  '导入 VPN 配置': 'Import VPN profile'
};
function openDialog(options) { return dialog.showOpenDialog(windowRef, { ...options, title: interfaceLanguage === 'en' ? dialogTitles[options.title] || options.title : options.title }); }
function saveDialog(options) { return dialog.showSaveDialog(windowRef, { ...options, title: interfaceLanguage === 'en' ? dialogTitles[options.title] || options.title : options.title }); }
function updateWindowAppearance(dark = nativeTheme.shouldUseDarkColors) {
  if (!windowRef || windowRef.isDestroyed()) return;
  windowRef.setBackgroundColor(dark ? '#171b21' : '#f7f8fa');
  if (process.platform === 'win32') windowRef.setTitleBarOverlay({ color: dark ? '#1b2027' : '#edeff2', symbolColor: dark ? '#e4e8ee' : '#24282e', height: 32 });
}
const sessions = new Map();
const trusts = new Map();
const backupSelections = new Map();
const entry = path.join(__dirname, '../ui/index.html');
const dataArgument = process.argv.find(argument => argument.startsWith('--data-dir='));
if (dataArgument) {
  const directory = dataArgument.slice('--data-dir='.length);
  if (!path.isAbsolute(directory)) throw new Error('--data-dir must be an absolute directory');
  fsSync.mkdirSync(directory, { recursive: true, mode: 0o700 });
  app.setPath('userData', directory);
} else if (app.getPath('userData') === path.join(app.getPath('appData'), app.getName())) {
  app.setPath('userData', configurationDirectory(app.getPath('appData')));
}
app.setName('Ternest');
const primaryInstance = app.requestSingleInstanceLock();
if (!primaryInstance) app.quit();
app.on('second-instance', () => { if (windowRef) { if (windowRef.isMinimized()) windowRef.restore(); windowRef.focus(); } });
const publicView = () => ({ preferences: preferences.value, workspaceLockEnabled: workspaceAccess?.enabled ?? true, startupError, ...(vault.key ? { exists: true, unlocked: true, ...vault.view(), ...backups.snapshot() } : { exists: false, unlocked: false }) });
function send(message) { if (windowRef && !windowRef.isDestroyed()) windowRef.webContents.send('ternest:event', message); }
function enqueue(operation) { const promise = queue.then(operation); queue = promise.catch(() => {}); return promise; }
function authorized(event) { return windowRef && event.sender === windowRef.webContents && event.senderFrame === windowRef.webContents.mainFrame; }
async function mutation(operation) { await operation(); send({ event: 'changed' }); return publicView(); }
function requiredRecovery(payload) {
  if (!recoveryQuestions.includes(payload.question)) throw new Error('请从预设列表中选择密保问题');
  return { question: payload.question, answer: answerText(payload.answer) };
}
function closeSession(id, reason = 'closed') {
  const session = sessions.get(id);
  if (session) {
    sessions.delete(id);
    session.recovery?.stop();
    session.credentials = null;
    session.files?.close();
    session.zmodem?.close();
    session.archives?.close();
    session.forwards?.close();
    session.client?.destroy();
    if (session.local && !session.exited) { try { session.local.kill(); } catch {} }
    send({ event: 'disconnected', id, reason });
  }
  for (const [token, pending] of trusts) if (pending.sessionId === id) { clearTimeout(pending.timer); trusts.delete(token); pending.verify(false); }
}
function lock(disconnect = false) {
  if (!disconnect && !workspaceAccess?.enabled) return publicView();
  backupSelections.clear(); vpnImportDraft = null; vpnSessionCredentials.clear(); vpn?.clearCredentials();
  for (const session of sessions.values()) session.zmodem?.cancel();
  for (const [id, session] of sessions) {
    // Reconnection credentials exist only while the workspace is unlocked.
    session.credentials = null;
    if (disconnect || !session.stream || session.reconnecting) closeSession(id, 'locked');
  }
  vault.lock(); send({ event: 'locked' }); return { unlocked: false };
}

async function action(name, payload = {}) {
  if (name === 'appInfo') return { version:applicationVersion(), platform:process.platform, arch:process.arch };
  if (name === 'checkUpdates') {
    lastUpdateCheck = null;
    lastUpdateCheck = await checkForUpdates({currentVersion:applicationVersion()});
    return lastUpdateCheck;
  }
  if (name === 'openProductLink') {
    if (!Object.hasOwn(productLinks, payload.kind)) throw new Error('链接无效');
    await shell.openExternal(productLinks[payload.kind]); return {};
  }
  if (name === 'openUpdateDownload') {
    const download = lastUpdateCheck?.available && lastUpdateCheck.downloads.find(item => item.name === payload.name);
    if (!download) throw new Error('请先检查更新并选择可用安装包');
    await shell.openExternal(download.url); return {};
  }
  if (name === 'openUpdateRelease') {
    if (!lastUpdateCheck?.releaseUrl) throw new Error('请先检查更新');
    await shell.openExternal(lastUpdateCheck.releaseUrl); return {};
  }
  if (name === 'appearance') {
    if (!['light', 'dark', 'system'].includes(payload.theme) || !['zh-CN', 'en'].includes(payload.language)) throw new Error('Invalid appearance settings');
    if (interfaceLanguage !== payload.language) { interfaceLanguage = payload.language; installApplicationMenu(); }
    nativeTheme.themeSource = payload.theme;
    updateWindowAppearance(Boolean(payload.dark));
    return {};
  }
  if (name === 'status') return { ...publicView(), exists: await vault.exists() };
  if (name === 'enableWorkspaceLock') {
    if (!vault.view().workspaceLockConfigured) requiredRecovery(payload);
    await workspaceAccess.enable(payload); workspacePolicy.activity();
    return publicView();
  }
  if (name === 'disableWorkspaceLock') {
    await workspaceAccess.disable();
    return publicView();
  }
  if (name === 'create') {
    requiredRecovery(payload);
    await workspaceAccess.enable({ ...payload, confirmation: payload.confirmation ?? payload.password });
    return publicView();
  }
  if (name === 'chooseRestoreBackup') {
    vault.requireUnlocked();
    const result = await openDialog({ title: interfaceLanguage === 'en' ? 'Choose a .ternest backup file' : '选择 .ternest 备份文件', defaultPath: backups.snapshot().backupDirectory, properties: ['openFile'], filters: [{ name: 'Ternest', extensions: ['ternest'] }] });
    if (result.canceled) return { canceled: true };
    const filename = result.filePaths[0];
    if (!/\.ternest$/i.test(filename) || !(await fs.lstat(filename)).isFile()) throw new Error('请选择 .ternest 备份文件');
    const token = crypto.randomUUID(); backupSelections.clear(); backupSelections.set(token, filename);
    return { token, name: path.basename(filename) };
  }
  if (name === 'restore') {
    vault.requireUnlocked();
    if (vault.payload.records.some(record => !record.deleted)) throw new Error('请先导出当前资料，不能直接覆盖已有资源');
    let filename;
    if (payload.token) { filename = backupSelections.get(payload.token); if (!filename) throw new Error('备份文件选择已失效，请重新选择'); }
    else {
      const result = await openDialog({ title: '选择 .ternest 备份文件', properties: ['openFile'], filters: [{ name: 'Ternest', extensions: ['ternest'] }] });
      if (result.canceled) return { canceled: true };
      filename = result.filePaths[0];
    }
    if (!/\.ternest$/i.test(filename) || !(await fs.lstat(filename)).isFile()) throw new Error('请选择 .ternest 备份文件');
    await vault.importBackup(filename, payload.dataPassword);
    backupSelections.clear();
    return publicView();
  }
  if (name === 'retryDeviceAccess') { await workspaceAccess.open(); startupError = ''; return publicView(); }
  if (name === 'unlock') { await vault.unlock(payload.password); workspacePolicy.update(); for (const session of sessions.values()) session.workspace?.resume(); return publicView(); }
  if (name === 'recoveryInfo') return vault.recoveryInfo();
  if (name === 'verifyRecovery') return vault.verifyRecovery(payload);
  if (name === 'cancelRecovery') {
    if (vault.recoverySession?.token === payload.token) vault.clearRecoverySession();
    return {};
  }
  if (name === 'completeRecovery') {
    if (payload.newPassword !== payload.confirmation) throw new Error('两次输入的口令不一致');
    await vault.completeRecovery(payload.token, payload.newPassword);
    for (const session of sessions.values()) session.workspace?.resume();
    return publicView();
  }
  if (name === 'recoverPassword') {
    if (payload.newPassword !== payload.confirmation) throw new Error('两次输入的口令不一致');
    await vault.recoverPassword(payload.answer, payload.newPassword);
    for (const session of sessions.values()) session.workspace?.resume();
    return publicView();
  }
  if (name === 'lock') return lock();
  vault.requireUnlocked();
  if (name === 'changePassword') {
    if (!workspaceAccess.enabled) throw new Error('请先开启工作台锁定');
    if (payload.newPassword !== payload.confirmation) throw new Error('两次输入的口令不一致');
    await vault.changePassword(payload.currentPassword, payload.newPassword); return publicView();
  }
  if (name === 'changeDataPassword' || name === 'enableBackups') {
    if (name === 'changeDataPassword' && !preferences.value.backupEnabled) throw new Error('请先启用自动备份');
    if (payload.newPassword !== payload.confirmation) throw new Error('两次输入的数据加密密码不一致');
    await vault.changeDataPassword(payload.currentPassword, payload.newPassword);
    if (name === 'enableBackups') { await preferences.save({ backupEnabled: true }); workspacePolicy.update(); try { await backups.directory(); } catch (error) { backups.error = error.message; } }
    return publicView();
  }
  if (name === 'setRecovery') { if (!workspaceAccess.enabled) throw new Error('请先开启工作台锁定'); await vault.setRecovery(payload.currentPassword, payload.question, payload.answer); return publicView(); }
  if (['localClipboardRead', 'localClipboardWrite', 'localTerminalBell'].includes(name)) {
    const session = sessions.get(payload.id);
    if (!session || session.kind !== 'local' || session.exited) throw new Error('请先打开本机终端');
    if (name === 'localTerminalBell') {
      if (preferences.value.localTerminalBell && Date.now() - lastLocalBell >= 150) { lastLocalBell = Date.now(); shell.beep(); }
      return {};
    }
    if (!preferences.value.localTerminalCopyPaste) throw new Error('本机终端复制粘贴设置未开启');
    if (name === 'localClipboardRead') return { text: clipboard.readText().slice(0, 1024 * 1024) };
    if (typeof payload.text !== 'string' || payload.text.length > 1024 * 1024) throw new Error('剪贴板文本无效');
    clipboard.writeText(payload.text); return {};
  }
  if (name === 'vpnStatus') return { runtimes: await vpnRuntimes(), connection: vpn.snapshot() };
  if (name === 'vpnRuntimeHelp') {
    if (!['ovpn', 'wireguard'].includes(payload?.protocol)) throw new Error('VPN 协议不支持');
    await shell.openExternal(payload.protocol === 'wireguard' ? 'https://www.wireguard.com/install/' : process.platform === 'win32' ? 'https://openvpn.net/community-downloads/' : 'https://formulae.brew.sh/formula/openvpn'); return {};
  }
  if (name === 'vpnImport') {
    const result = await openDialog({ title: '导入 VPN 配置', properties: ['openFile'], filters: [{ name: 'VPN profiles', extensions: ['ovpn', 'conf'] }] });
    if (result.canceled) return { canceled: true };
    const filename = result.filePaths[0];
    const handle = await fs.open(filename, 'r');
    let config;
    try {
      if ((await handle.stat()).size > 1024 * 1024) throw new Error('VPN 配置超过 1 MB 限制');
      config = await handle.readFile('utf8');
    } finally { await handle.close(); }
    const extension = path.extname(filename).toLowerCase();
    if (!['.ovpn', '.conf'].includes(extension)) throw new Error('请选择 .ovpn 或 WireGuard .conf 配置');
    const value = vpnProfile({ name: path.basename(filename, path.extname(filename)), protocol: extension === '.conf' ? 'wireguard' : 'ovpn', config });
    if (payload.draft) {
      const token = crypto.randomUUID(); vpnImportDraft = { token, value };
      return { token, name: value.name, protocol: value.protocol, endpoints: value.endpoints };
    }
    return mutation(() => vault.put('vpn', value));
  }
  if (name === 'vpnSave') {
    const existing = payload.id ? vault.find(payload.id, 'vpn') : null;
    const imported = !payload.id && vpnImportDraft && typeof payload.token === 'string' && vpnImportDraft.token === payload.token ? vpnImportDraft.value : null;
    const manual = payload.manual === true;
    if (payload.id && !existing || !existing && !imported && !manual) throw new Error('VPN 配置不存在');
    if (existing && vpn.snapshot().active && vpn.id === existing.id) throw new Error('请先断开 VPN 再编辑配置');
    const base = manual ? manualVpnProfile(payload.value) : existing?.value || imported;
    const credentials = vpnCredentials(payload.value);
    const password = credentials.savePassword && payload.value.keepPassword && !credentials.password ? existing?.value.password || '' : credentials.password;
    const value = vpnProfile({ ...base, name: payload.value.name, username: credentials.username, password: credentials.savePassword ? password : '', savePassword: credentials.savePassword });
    let saved;
    const result = await mutation(async () => { saved = await vault.put('vpn', value, existing?.id); });
    if (value.protocol === 'ovpn' && !credentials.savePassword && credentials.password) vpnSessionCredentials.set(saved.id, credentials);
    else vpnSessionCredentials.delete(saved.id);
    if (imported) vpnImportDraft = null;
    return { status: result, id: saved.id };
  }
  if (name === 'vpnCancelImport') { vpnImportDraft = null; return {}; }
  if (name === 'vpnConnect') {
    const item = vault.find(payload.id, 'vpn');
    if (!item) throw new Error('VPN 配置不存在');
    const english = interfaceLanguage === 'en';
    const authorization = process.platform === 'darwin' ? !macVpnSystemHelperEnabled ? english ? 'Enter your local administrator password in the app dialog when prompted.' : '需要本机管理员密码时，应用会自动弹出输入框。' : english ? 'Enable the system VPN helper in System Settings first. macOS controls administrator authorization and whether Touch ID is offered.' : '请先在系统设置启用 VPN 系统组件。管理员授权及是否提供 Touch ID 由 macOS 决定。' : process.platform === 'win32' ? english ? 'Complete administrator authorization in the Windows UAC dialog.' : '请在 Windows 系统 UAC 弹窗中完成管理员授权。' : english ? 'VPN connections are not supported on this platform.' : '当前平台暂不支持 VPN 连接。';
    const result = await dialog.showMessageBox(windowRef, { type: 'warning', title: english ? 'Connect VPN' : '连接 VPN', message: english ? 'Allow this VPN profile to change system routes and supported DNS settings?' : '允许此 VPN 配置修改系统网络路由及受支持的 DNS 设置？', detail: english ? `Only use trusted profiles and connection engines. A WireGuard tunnel being enabled does not confirm a peer handshake. ${authorization} Configured VPN credentials are filled automatically; additional terminal input is not saved. Local administrator passwords are never saved.` : `仅使用可信配置和连接引擎。WireGuard 隧道已启用不表示已完成服务器握手。${authorization}已配置的 VPN 凭据会自动填入，授权终端中的额外输入不会保存。本机管理员密码不会保存。`, buttons: english ? ['Cancel', 'Connect'] : ['取消', '连接'], defaultId: 0, cancelId: 0 });
    if (result.response !== 1) return { canceled: true };
    const credentials = vpnSessionCredentials.get(item.id) || {};
    vpnSessionCredentials.delete(item.id);
    return vpn.connect(item.id, item.value, credentials);
  }
  if (name === 'vpnDisconnect') return vpn.disconnect();
  if (name === 'vpnAuthorize') {
    if (process.platform !== 'darwin' || macVpnSystemHelperEnabled) throw new Error('管理员授权请求已失效');
    return vpn.authorize(payload);
  }
  if (name === 'vpnMacHelper') {
    if (process.platform !== 'darwin' || !macVpnSystemHelperEnabled) throw new Error('当前平台暂不支持此操作');
    if (vpn.snapshot().active) throw new Error('请先断开当前 VPN');
    return manageMacHelper(payload.action);
  }
  if (name === 'shellDirectory' || name === 'shellChangeDirectory') {
    const session = sessions.get(payload.id);
    if (!session?.workspace) return { supported: false, path: '', ready: false };
    return name === 'shellDirectory' ? session.workspace.snapshot() : session.workspace.changeDirectory(payload.path);
  }
  if (name === 'preferences') {
    if (!payload || Object.keys(payload).some(key => ['backupDirectory', 'lastBackupAt'].includes(key))) throw new Error('设置无效');
    if (payload.backupEnabled === true && !vault.view().dataPasswordSet) throw new Error('请先设置备份加密口令');
    if (!workspaceAccess.enabled && ['autoLockEnabled', 'autoLockMinutes'].some(key => Object.hasOwn(payload, key))) throw new Error('请先开启工作台锁定');
    await preferences.save(payload);
    if (payload.backupEnabled === true) {
      try { await backups.directory(); backups.error = ''; }
      catch (error) { backups.error = error.message; }
    }
    workspacePolicy.update();
    return publicView();
  }
  if (name === 'localList') return listLocal(payload.path || app.getPath('home'));
  if (name === 'localMkdir') {
    const target = path.join(localPath(payload.path), filename(payload.name));
    await fs.mkdir(target, { mode: 0o700 });
    return { path: target };
  }
  if (name === 'localChoose') {
    const result = await openDialog({ title: '选择本机文件夹', properties: ['openDirectory'], defaultPath: payload.path ? localPath(payload.path) : app.getPath('home') });
    return result.canceled ? { canceled: true } : listLocal(result.filePaths[0]);
  }
  if (name === 'localOpen') {
    const directory = localPath(payload.path);
    if (!(await fs.stat(directory)).isDirectory()) throw new Error('请选择本机文件夹');
    const error = await shell.openPath(directory);
    if (error) throw new Error(error);
    return {};
  }
  if (name.startsWith('sftp')) return sftpAction(name, payload);
  if (name === 'terminalTransferCancel') return sessions.get(payload.id)?.zmodem?.cancel() || { canceled: false };
  if (name === 'terminalUploadDirectory') {
    const session = sessions.get(payload.id);
    if (!session?.files || session.kind === 'local') throw new Error('请先连接 SSH 会话');
    if (session.zmodem?.active) throw new Error('ZMODEM 传输中，请稍后上传');
    const current = session.workspace.snapshot();
    if (!current.path) throw new Error('尚未获取终端当前目录，请等待命令提示符后重试，或使用 SFTP 上传');
    return { path: current.path };
  }
  if (name === 'forwardList') return Object.fromEntries([...sessions].filter(([, item]) => item.forwards).map(([id, item]) => [id, item.forwards.list()]));
  if (name === 'forwardStart' || name === 'forwardStop') {
    const session = sessions.get(payload.sessionId);
    const item = vault.find(payload.id, 'forward');
    if (!session?.forwards || !item || session.hostId !== item.value.hostId) throw new Error('请连接规则对应的 SSH 主机');
    return name === 'forwardStart' ? session.forwards.start(item.id, item.value) : session.forwards.stop(item.id);
  }
  if (name === 'favoriteHost') {
    if (typeof payload.favorite !== 'boolean') throw new Error('收藏状态无效');
    const item = vault.find(payload.id, 'host');
    if (!item) throw new Error('原记录已删除或不存在，请刷新');
    return mutation(() => vault.put('host', { ...item.value, favorite: payload.favorite }, item.id));
  }
  if (name === 'save') {
    if (payload.id && !vault.find(payload.id, payload.type)) throw new Error('原记录已删除或不存在，请刷新');
    if (payload.type === 'vpn') {
      const item = vault.find(payload.id, 'vpn');
      if (!item || vpn.snapshot().active && vpn.id === item.id) throw new Error('请先断开 VPN 再编辑配置');
      return mutation(() => vault.put('vpn', vpnProfile({ ...item.value, name: payload.value?.name }), item.id));
    }
    if (payload.type === 'host') {
      const value = validation.host(payload.value);
      if (payload.id && !value.password && payload.value.keepPassword) value.password = vault.find(payload.id, 'host').value.password || '';
      if (value.auth === 'key' && !vault.find(value.keyId, 'key')) throw new Error('请选择已保存的 SSH 私钥');
      if (value.auth !== 'password') value.password = '';
      return mutation(() => vault.put('host', value, payload.id));
    }
    if (payload.type === 'snippet') return mutation(() => vault.put('snippet', validation.snippet(payload.value), payload.id));
    if (payload.type === 'key') {
      const item = vault.find(payload.id, 'key');
      if (!item) throw new Error('私钥不存在');
      const name = validation.text(payload.value?.name, '名称');
      if (!name) throw new Error('请输入密钥名称');
      return mutation(() => vault.put('key', { ...item.value, name }, item.id));
    }
    if (payload.type === 'forward') {
      const value = validation.forward(payload.value);
      if (!vault.find(value.hostId, 'host')) throw new Error('请选择已保存的主机');
      if (payload.id && [...sessions.values()].some(item => item.forwards?.rules.has(payload.id))) throw new Error('请先停止转发再修改规则');
      return mutation(() => vault.put('forward', value, payload.id));
    }
    throw new Error('记录类型不支持');
  }
  if (name === 'remove') {
    if (!['host', 'key', 'snippet', 'forward', 'vpn'].includes(payload.type) || !vault.find(payload.id, payload.type)) throw new Error('记录不存在');
    if (payload.type === 'vpn' && vpn.snapshot().active && vpn.id === payload.id) throw new Error('请先断开 VPN 再删除配置');
    if (payload.type === 'forward') for (const session of sessions.values()) await session.forwards?.stop(payload.id);
    return mutation(() => vault.put(payload.type, {}, payload.id, true));
  }
  if (name === 'importKey') {
    const result = await openDialog({ title: '选择 SSH 私钥', properties: ['openFile'] });
    if (result.canceled) return publicView();
    const filename = result.filePaths[0];
    if ((await fs.stat(filename)).size > 128 * 1024) throw new Error('私钥文件超过 128 KB');
    const privateKey = await fs.readFile(filename, 'utf8');
    if (!/-----BEGIN (?:(?:OPENSSH|RSA|EC|DSA|ENCRYPTED) )?PRIVATE KEY-----/.test(privateKey)) throw new Error('请选择 PEM 或 OpenSSH 格式的私钥');
    const parsed = utils.parseKey(privateKey);
    if (parsed instanceof Error && !/encrypted|passphrase/i.test(parsed.message)) throw new Error('私钥格式无效');
    const name = validation.text(payload.name || path.basename(filename).slice(0, 200), '名称');
    if (!name) throw new Error('请输入密钥名称');
    const publicKey = Array.isArray(parsed) ? parsed[0] : parsed;
    const fingerprint = publicKey instanceof Error ? '' : `SHA256:${crypto.createHash('sha256').update(publicKey.getPublicSSH()).digest('base64').replace(/=+$/, '')}`;
    return mutation(() => vault.put('key', { name, privateKey, fingerprint }));
  }
  if (name === 'chooseBackupDirectory') {
    if (!preferences.value.backupEnabled) throw new Error('请先启用自动备份');
    const result = await openDialog({ title: interfaceLanguage === 'en' ? 'Choose backup folder' : '选择备份目录', defaultPath: backups.snapshot().backupDirectory, properties: ['openDirectory', 'createDirectory'] });
    if (!result.canceled) {
      if (isInsideDirectory(app.getPath('userData'), result.filePaths[0])) throw new Error('备份目录不能位于应用配置目录内');
      await preferences.save({ backupDirectory: result.filePaths[0] }); backups.error = '';
    }
    return { ...publicView(), detectedBackupFiles: result.canceled ? 0 : (await backups.existingFiles()).length };
  }
  if (name === 'backupNow') { if (!preferences.value.backupEnabled) throw new Error('请先启用自动备份'); await backups.run(); return publicView(); }
  if (name === 'export') {
    if (!preferences.value.backupEnabled) throw new Error('请先启用自动备份');
    const result = await saveDialog({ title: interfaceLanguage === 'en' ? 'Export backup file' : '导出备份文件', defaultPath: 'ternest-backup.ternest', filters: [{ name: 'Ternest vault', extensions: ['ternest'] }] });
    if (result.canceled) return { canceled: true };
    await backups.exportFile(result.filePath); return { exported: true };
  }
  if (name === 'uninstallApplication') {
    if (vpn.snapshot().active) throw new Error('请先断开当前 VPN');
    const english = interfaceLanguage === 'en';
    const result = await dialog.showMessageBox(windowRef, { type: 'warning', title: english ? 'Uninstall Ternest' : '卸载 Ternest', message: english ? 'Clear all local connection data and quit?' : '清除全部本机连接资料并退出？', detail: english ? 'This deletes the local vault and settings. Existing backups outside the app data folder are kept. On macOS the installed app is moved to Trash. This cannot be undone.' : '将删除本机保险库及设置，保留配置目录外已有的备份文件。macOS 安装的应用将移到废纸篓。资料清理无法撤销。', buttons: english ? ['Cancel', 'Uninstall and clear'] : ['取消', '卸载并清除'], defaultId: 0, cancelId: 0 });
    if (result.response !== 1) return { canceled: true };
    if (process.platform === 'win32' && app.isPackaged && !dataArgument && !process.env.TERNEST_TEST_PROFILE && !process.env.PORTABLE_EXECUTABLE_DIR) {
      const uninstaller = path.join(path.dirname(app.getPath('exe')), 'Uninstall Ternest.exe');
      await fs.access(uninstaller);
      const error = await shell.openPath(uninstaller);
      if (error) throw new Error(error);
    }
    if (process.platform === 'darwin' && app.isPackaged && !dataArgument && !process.env.TERNEST_TEST_PROFILE) {
      const bundle = path.dirname(path.dirname(path.dirname(app.getPath('exe'))));
      if (!bundle.endsWith('.app')) throw new Error('应用目录无效，无法卸载');
      await shell.trashItem(bundle);
    }
    lock(true);
    await electronSession.defaultSession.clearStorageData();
    await fs.rm(vault.directory, { recursive: true, force: true });
    await fs.rm(preferences.filename, { force: true });
    app.quit(); return { removed: true };
  }
  if (name === 'connect') return connect(payload);
  if (name === 'connectLocal') return connectLocal();
  if (name === 'attachLocal') {
    const session = sessions.get(payload.id);
    if (!session || session.kind !== 'local' || session.attached) throw new Error('本机会话不存在或已打开');
    session.attached = true;
    send({ event: 'connected', id: payload.id, title: session.title, kind: 'local' });
    if (session.buffer) send({ event: 'data', id: payload.id, data: session.buffer });
    session.buffer = '';
    if (session.exited) { sessions.delete(payload.id); send({ event: 'disconnected', id: payload.id, exitCode: session.exitCode }); }
    return {};
  }
  if (name === 'disconnect') { closeSession(payload.id); return {}; }
  if (name === 'trust') return trust(payload);
  if (name === 'sendSnippet') {
    const session = sessions.get(payload.sessionId);
    const item = vault.find(payload.id, 'snippet');
    if (!session?.stream || !item) throw new Error('请先连接 SSH 会话并选择命令片段');
    session.workspace?.input(); session.stream.write(item.value.command);
    return { inserted: true };
  }
  throw new Error('操作不支持');
}

function connect(payload) {
  const item = vault.find(payload.id, 'host');
  if (!item) throw new Error('主机不存在');
  if (sessions.size >= 12) throw new Error('最多同时打开 12 个会话');
  const host = validation.host(item.value);
  const id = crypto.randomUUID();
  const session = { stream: null, hostId: item.id, host: { name: host.name, address: host.address, port: host.port }, credentials: {}, recoveryPlans: new Map(), generation: 0 };
  const options = { host: host.address, port: host.port, username: host.username, keepaliveInterval: 15000, keepaliveCountMax: 3, readyTimeout: 120000, tryKeyboard: false };
  if (host.auth === 'agent') {
    options.agent = process.platform === 'win32' ? '\\\\.\\pipe\\openssh-ssh-agent' : process.env.SSH_AUTH_SOCK;
    if (!options.agent) throw new Error('SSH Agent 未启动，请先启动 ssh-agent 或选择私钥认证');
  } else if (host.auth === 'key') {
    const key = vault.find(host.keyId, 'key');
    if (!key) throw new Error('私钥不存在');
    options.privateKey = key.value.privateKey;
    options.passphrase = typeof payload.passphrase === 'string' ? payload.passphrase : undefined;
  } else options.password = host.password || payload.password || '';
  session.credentials = options;
  session.recovery = new SshRecovery({
    allowed: () => Boolean(vault.key && session.credentials && sessions.get(id) === session),
    attempt: async (signal, deadline) => {
      await session.recoverySettled;
      signal.throwIfAborted();
      await openSsh(id, session, signal, deadline);
      if (!session.transportReady) throw new Error('SSH 会话已断开');
    },
    notify: message => {
      if (message.event === 'reconnecting') send({ ...message, id });
      else {
        session.reconnecting = false;
        session.restoringTransfers = true;
        send({ event: 'connected', id, recovered: true, restoring: true });
        restoreTransfers(id, session).catch(error => send({ event: 'error', id, message: error.message }));
      }
    },
    expired: error => {
      if (error) send({ event: 'error', id, message: error.message });
      closeSession(id, 'recovery-expired');
    }
  });
  sessions.set(id, session);
  openSsh(id, session).catch(error => {
    if (sessions.get(id) !== session) return;
    send({ event: 'error', id, message: error.message }); closeSession(id, 'connect-failed');
  });
  return { id, title: host.name };
}

function interruptSsh(id, session) {
  if (sessions.get(id) !== session || session.reconnecting) return;
  if (!session.everConnected || !vault.key || !session.credentials) return closeSession(id);
  session.reconnecting = true;
  session.generation++;
  session.restoringTransfers = false;
  const suspended = session.files?.suspendForRecovery();
  session.suspendedTransfers = suspended?.candidates || [];
  session.recoverySettled = (suspended?.settled || Promise.resolve([])).then(plans => {
    for (const plan of plans) session.recoveryPlans.set(plan.id, plan);
  });
  session.zmodem?.close(); session.archives?.close(); session.forwards?.close();
  session.client?.destroy();
  session.stream = null; session.files = null; session.workspace = null;
  for (const [token, pending] of trusts) if (pending.sessionId === id) { clearTimeout(pending.timer); trusts.delete(token); pending.verify(false); }
  session.recovery.start();
}

async function restoreTransfers(id, session) {
  const files = session.files;
  for (const [transferId, plan] of session.recoveryPlans) {
    if (sessions.get(id) !== session || session.reconnecting || session.files !== files || !vault.key) return;
    session.recoveryPlans.delete(transferId);
    const original = session.suspendedTransfers?.find(item => item.id === transferId);
    if (original?.discard || original?.paused) continue;
    try { files.resume(plan); }
    catch (error) { send({ event: 'transfer', id, transferId, name: plan.name, direction: plan.direction, total: plan.total, state: 'failed', error: error.message }); }
  }
  // Preparation/publishing operations with uncertain outcomes are never replayed.
  for (const original of session.suspendedTransfers || []) {
    if (!files.transfers.has(original.id) && !original.paused && !original.discard && original.state !== 'completed') send({ event: 'transfer', id, transferId: original.id, name: original.name, direction: original.direction, bytes: original.bytes, total: original.total, state: 'failed', error: '操作结果需确认，请检查目标后重试', resumable: Boolean(original.resumable) });
  }
  session.suspendedTransfers = [];
  session.restoringTransfers = false;
  send({ event: 'recovery-ready', id });
}

function openSsh(id, session, signal, deadline) {
  return new Promise((resolve, reject) => {
  const host = session.host;
  const client = new Client();
  session.client = client;
  let settled = false;
  let attached = false;
  let intentionalExit = false;
  const current = () => sessions.get(id) === session && session.client === client && (attached || (!signal?.aborted && (!deadline || Date.now() < deadline)));
  const fail = error => {
    if (session.client === client) session.transportReady = false;
    if (!settled) {
      settled = true; signal?.removeEventListener('abort', abort);
      client.destroy(); reject(error || new Error('SSH 会话已断开'));
    } else if (current()) {
      if (error?.permanent) { send({ event: 'error', id, message: error.message }); closeSession(id, 'security-error'); }
      else if (intentionalExit) closeSession(id, 'remote-exit');
      else interruptSsh(id, session);
    }
  };
  const abort = () => { if (!settled) fail(new Error('SSH 重连已取消')); };
  signal?.addEventListener('abort', abort, { once: true });
  if (!current() || !vault.key || !session.credentials) return abort();
  const options = { ...session.credentials, readyTimeout: deadline ? Math.max(1, Math.min(10000, deadline - Date.now())) : 120000 };
  const knownAddress = `${host.address.toLowerCase()}:${host.port}`;
  options.hostVerifier = (publicKey, verify) => {
    if (!current() || !vault.key) { verify(false); return; }
    const fingerprint = `SHA256:${crypto.createHash('sha256').update(publicKey).digest('base64').replace(/=+$/, '')}`;
    const known = vault.payload.records.find(record => record.type === 'knownHost' && !record.deleted && record.value.host === knownAddress);
    if (known) {
      if (known.value.fingerprint === fingerprint) { verify(true); return; }
      const error = Object.assign(new Error(`服务器指纹发生变化，已阻止连接 ${knownAddress}。请向服务器管理员核实。`), { permanent: true });
      verify(false); fail(error); return;
    }
    if (deadline) { verify(false); fail(Object.assign(new Error('服务器指纹尚未信任，请手动连接'), { permanent: true })); return; }
    const token = crypto.randomUUID();
    const timer = setTimeout(() => { if (trusts.has(token)) { trusts.delete(token); verify(false); send({ event: 'trustExpired', token }); } }, 90000);
    trusts.set(token, { sessionId: id, knownAddress, fingerprint, verify, timer });
    send({ event: 'trust', id, token, host: knownAddress, fingerprint });
  };
  const end = () => fail();
  client.on('ready', async () => {
    if (!vault.key || !current()) return end();
    const shell = await detectShell(client);
    if (!vault.key || !current()) return end();
    client.shell({ term: 'xterm-256color', cols: 100, rows: 30 }, (error, stream) => {
      if (error) return fail(error);
      if (!current() || !vault.key) { stream.destroy(); return end(); }
      session.stream = stream;
      session.files = new SftpFiles(client, message => {
        const { done, ...data } = message;
        if (sessions.get(id) !== session) return;
        const waiting = session.reconnecting && session.suspendedTransfers?.some(item => item.id === data.transferId && !item.paused && !item.discard);
        if (waiting && data.state === 'paused') data.state = 'reconnecting';
        send({ event: message.operation === 'remove' ? 'file-removal' : 'transfer', id, ...data });
      });
      session.files.connectionLost = () => { if (current()) interruptSsh(id, session); };
      session.archives = new RemoteArchives(client, message => send({ event: 'archive', id, ...message }), session.files);
      session.forwards = new PortForwarder(client, message => send({ event: 'forward', sessionId: id, ...message }));
      session.workspace = new ShellWorkspace({ shell, write: data => stream.write(data), notify: directory => send({ event: 'shell-directory', id, ...directory }), canWrite: () => Boolean(vault.key && current()) });
      const workspace = session.workspace;
      const decoder = new StringDecoder('utf8');
      session.zmodem = new TerminalZmodem({
        write: data => new Promise((resolve, reject) => {
          if (!vault.key || !current()) return reject(new Error('ZMODEM 传输已取消'));
          stream.write(data, error => error ? reject(error) : resolve());
        }),
        toTerminal: data => {
          const output = workspace.feed(decoder.write(data));
          if (output && current()) send({ event: 'data', id, data: output });
        },
        chooseUpload: async () => {
          const result = await openDialog({ title: interfaceLanguage === 'en' ? 'Choose files to upload with rz' : '选择 rz 上传文件', properties: ['openFile', 'multiSelections'] });
          return result.canceled ? [] : result.filePaths;
        },
        chooseDownload: async () => {
          const result = await openDialog({ title: interfaceLanguage === 'en' ? 'Choose a folder for sz downloads' : '选择 sz 下载目录', defaultPath: app.getPath('downloads'), properties: ['openDirectory', 'createDirectory'] });
          return result.canceled ? null : result.filePaths[0];
        },
        canTransfer: () => Boolean(vault.key && current()),
        activity: () => workspacePolicy.activity(),
        pause: () => stream.pause(), resume: () => { if (!stream.destroyed) stream.resume(); },
        notify: progress => send({ event: 'transfer', id, ...progress })
      });
      const zmodem = session.zmodem;
      stream.on('data', data => { if (current()) zmodem.feed(data); });
      stream.stderr.on('data', data => send({ event: 'data', id, data: data.toString('utf8') }));
      stream.on('exit', () => { intentionalExit = true; });
      stream.on('close', end);
      if (session.workspace.bootstrap) stream.write(session.workspace.bootstrap);
      const integrationTimer = setTimeout(() => {
        if (!current() || !workspace.initializing) return;
        workspace.initializing = false; workspace.supported = false;
        send({ event: 'error', id, message: '终端目录同步未就绪，请检查 Shell 配置；终端仍可使用' });
      }, 5000);
      integrationTimer.unref(); stream.once('close', () => clearTimeout(integrationTimer));
      session.everConnected = true;
      session.transportReady = true;
      attached = true;
      settled = true; signal?.removeEventListener('abort', abort);
      if (!deadline) send({ event: 'connected', id, title: host.name });
      resolve();
    });
  });
  client.on('error', error => {
    if (/authentication|All configured authentication|private key|passphrase/i.test(error.message)) error.permanent = true;
    fail(error);
  });
  client.on('close', end);
  try { client.connect(options); } catch (error) { fail(error); }
  });
}

function connectLocal() {
  if (sessions.size >= 12) throw new Error('最多同时打开 12 个会话');
  const id = crypto.randomUUID();
  const session = { kind: 'local', local: null, attached: false, exited: false, buffer: '', stream: null };
  try {
    const local = spawnLocalTerminal(data => {
      if (!sessions.has(id)) return;
      if (session.attached) send({ event: 'data', id, data });
      else session.buffer = (session.buffer + data).slice(-1024 * 1024);
    }, ({ exitCode }) => {
      session.exited = true;
      session.exitCode = exitCode;
      if (session.attached && sessions.has(id)) { sessions.delete(id); send({ event: 'disconnected', id, exitCode }); }
    }, preferences.value.localTerminalType);
    session.local = local.terminal;
    session.title = local.title;
    session.stream = {
      write(data) { if (!session.exited) local.terminal.write(data); },
      setWindow(rows, columns) { if (!session.exited) local.terminal.resize(columns, rows); }
    };
    sessions.set(id, session);
    return { id, title: local.title, kind: 'local', shell: local.shell };
  } catch (error) { throw new Error(`本机终端启动失败：${error.message}`); }
}
async function trust(payload) {
  const pending = trusts.get(payload.token);
  if (!pending) throw new Error('指纹确认已过期');
  trusts.delete(payload.token); clearTimeout(pending.timer);
  if (!payload.accept || !sessions.has(pending.sessionId)) { pending.verify(false); return {}; }
  try {
    await vault.put('knownHost', { host: pending.knownAddress, fingerprint: pending.fingerprint });
    pending.verify(true);
  } catch (error) { pending.verify(false); throw error; }
  return {};
}

async function sftpAction(name, payload) {
  const session = sessions.get(payload.id);
  if (session?.reconnecting && ['sftpCancel', 'sftpPause', 'sftpDiscard'].includes(name)) {
    const transfer = session.suspendedTransfers?.find(item => item.id === payload.transferId);
    session.recoveryPlans.delete(payload.transferId);
    if (transfer) {
      if (name === 'sftpPause') transfer.paused = true; else transfer.discard = true;
      send({ event: 'transfer', id: payload.id, transferId: transfer.id, direction: transfer.direction, name: transfer.name, total: transfer.total, bytes: transfer.bytes, state: name === 'sftpPause' ? 'paused' : 'canceled', resumable: name === 'sftpPause', error: '' });
    }
    return { canceled: Boolean(transfer), paused: Boolean(transfer) };
  }
  if (session?.reconnecting || session?.restoringTransfers) throw new Error('连接恢复中，请稍后重试');
  if (!session?.files) throw new Error('请先连接 SSH 会话');
  const files = session.files;
  if (name === 'sftpArchive') return session.archives.start(payload);
  if (name === 'sftpArchiveCancel') return session.archives.cancel(payload.jobId);
  if (name === 'sftpArchiveTools') return session.archives.detect();
  if (name === 'sftpList') return files.list(payload.path || '.');
  if (name === 'sftpMkdir') return files.mkdir(payload.path, payload.name);
  if (name === 'sftpRename') return files.rename(payload.path, payload.name);
  if (name === 'sftpRemove') return files.startRemove(payload.paths || [payload.path]);
  if (name === 'sftpCancel') return files.cancel(payload.transferId);
  if (name === 'sftpPause') return files.pause(payload.transferId);
  if (name === 'sftpDiscard') return files.discard(payload.transferId);
  if (name === 'sftpUploadPath') return files.upload(localPath(payload.localPath), payload.path, { collision: payload.collision, conflictToken: payload.conflictToken });
  if (name === 'sftpDownloadTo') return files.downloadTo(payload.path, localPath(payload.localPath), { collision: payload.collision, conflictToken: payload.conflictToken });
  if (name === 'sftpUpload' || name === 'sftpUploadFolder') {
    const result = await openDialog({ title: name === 'sftpUploadFolder' ? '选择上传文件夹' : '选择上传文件', properties: [name === 'sftpUploadFolder' ? 'openDirectory' : 'openFile'] });
    if (result.canceled) return { canceled: true };
    return files.upload(result.filePaths[0], payload.path);
  }
  if (name === 'sftpDownload') {
    await files.downloadInfo(payload.path);
    const suggestedName = path.posix.basename(payload.path).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/[. ]+$/, '') || 'download';
    const result = await saveDialog({ title: '保存下载文件', defaultPath: path.join(app.getPath('downloads'), suggestedName) });
    if (result.canceled) return { canceled: true };
    return files.download(payload.path, result.filePath);
  }
  throw new Error('SFTP 操作不支持');
}

function createWindow() {
  windowRef = new BrowserWindow({ width: 1440, height: 900, minWidth: 740, minHeight: 540, icon: path.join(__dirname, '../ui/assets', process.platform === 'win32' ? 'icon.ico' : 'window-icon.png'), backgroundColor: nativeTheme.shouldUseDarkColors ? '#171b21' : '#f7f8fa', title: 'Ternest', titleBarStyle: 'hidden', trafficLightPosition: { x: 12, y: 9 }, ...(process.platform === 'win32' ? { titleBarOverlay: { color: '#edeff2', symbolColor: '#24282e', height: 32 } } : {}), webPreferences: { additionalArguments: [`--ternest-system-language=${defaultInterfaceLanguage}`, ...(macVpnSystemHelperEnabled ? ['--ternest-mac-vpn-system-helper'] : [])], contextIsolation: true, nodeIntegration: false, sandbox: true, preload: path.join(__dirname, 'preload.cjs') } });
  if (process.platform === 'darwin' && !app.isPackaged) app.dock?.setIcon(path.join(__dirname, '../ui/assets/app-icon.png'));
  windowRef.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  windowRef.webContents.on('will-navigate', event => event.preventDefault());
  windowRef.loadFile(entry);
  windowRef.on('close', event => {
    if (!vpn?.snapshot().active) return;
    event.preventDefault();
    vpn.disconnect().then(() => windowRef?.close()).catch(error => dialog.showErrorBox('VPN', error.message));
  });
  windowRef.on('closed', () => { if (workspaceAccess?.enabled) lock(true); windowRef = null; });
}
app.whenReady().then(async () => {
  if (!primaryInstance) return;
  defaultInterfaceLanguage = systemLanguage({ platform: process.platform, env: process.env, locale: app.getPreferredSystemLanguages()[0] || app.getLocale() });
  interfaceLanguage = defaultInterfaceLanguage;
  vault = new Vault(path.join(app.getPath('userData'), 'vault'));
  vpn = new VpnConnection({ notify: connection => send({ event: 'vpn', ...connection }) });
  preferences = new Preferences(app.getPath('userData'));
  await preferences.load();
  workspaceAccess = new WorkspaceAccess(vault, safeStorage);
  try { await workspaceAccess.open(); } catch (error) { startupError = error.message; }
  backups = new Backups({ vault, preferences, defaultDirectory: defaultBackupDirectory({ documents: app.getPath('documents'), userData: app.getPath('userData'), packaged: app.isPackaged, isolated: Boolean(dataArgument || process.env.TERNEST_TEST_PROFILE) }), fallbackDirectory: path.join(app.getPath('documents'), 'Ternest') });
  const legacyBackupDirectory = path.join(process.platform === 'darwin' ? path.resolve(path.dirname(app.getPath('exe')), '../../..') : path.dirname(app.getPath('exe')), 'Ternest Backups');
  if (preferences.value.backupDirectory && (isInsideDirectory(app.getPath('userData'), preferences.value.backupDirectory) || path.resolve(preferences.value.backupDirectory) === legacyBackupDirectory) && !dataArgument && !process.env.TERNEST_TEST_PROFILE) {
    const previousDirectory = preferences.value.backupDirectory;
    try {
      await backups.migrateDirectory(previousDirectory);
    } catch (error) { backups.error = `旧备份迁移失败，请先手动另存后再卸载：${error.message}`; }
  }
  if (preferences.value.backupEnabled && !backups.error) { try { await backups.directory(); } catch (error) { backups.error = error.message; } }
  workspacePolicy = new WorkspacePolicy({ preferences: () => preferences.value, unlocked: () => Boolean(vault.key), lockEnabled: () => workspaceAccess.enabled, backup: async () => { await backups.run(); send({ event: 'changed' }); }, lock });
  electronSession.defaultSession.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false));
  ipcMain.handle('ternest:action', (event, name, payload) => {
    if (!authorized(event)) return { ok: false, error: '请求来源无效' };
    if (['disconnect', 'sftpCancel', 'sftpPause'].includes(name)) {
      workspacePolicy.activity();
      return action(name, payload).then(data => ({ ok: true, data })).catch(error => ({ ok: false, error: error.message }));
    }
    if (['checkUpdates', 'sftpList', 'localList', 'sftpArchiveTools', 'sftpArchiveCancel'].includes(name)) return action(name, payload).then(data => ({ok:true, data})).catch(error => ({ok:false, error:error.message}));
    if (!['status', 'sync', 'appearance', 'localTerminalBell', 'forwardList', 'vpnStatus', 'sftpList', 'localList'].includes(name)) workspacePolicy.activity();
    const target = sessions.get(payload?.sessionId || payload?.id);
    const generation = target?.generation;
    return enqueue(async () => { try {
      if (target && (sessions.get(payload?.sessionId || payload?.id) !== target || target.generation !== generation || target.reconnecting)) throw new Error('连接已中断，原操作已取消');
      return { ok: true, data: await action(name, payload) };
    } catch (error) { return { ok: false, error: error.message }; } });
  });
  ipcMain.on('ternest:network', (event, online) => {
    if (!authorized(event) || !vault.key || typeof online !== 'boolean') return;
    for (const [id, session] of sessions) {
      if (session.kind === 'local') continue;
      if (online) session.recovery?.wake();
      else if (session.everConnected) interruptSsh(id, session);
    }
  });
  powerMonitor.on('resume', () => { for (const session of sessions.values()) session.recovery?.wake(); });
  ipcMain.on('ternest:input', (event, id, data) => {
    if (!authorized(event) || !vault.key || typeof data !== 'string' || data.length > 100000) return;
    workspacePolicy.activity();
    try {
      const session = sessions.get(id);
      if (session?.zmodem?.active) { if (data.includes('\x03')) session.zmodem.cancel(); return; }
      session?.workspace?.input(); session?.stream?.write(data);
    } catch (error) { send({ event: 'error', id, message: error.message }); closeSession(id); }
  });
  ipcMain.on('ternest:resize', (event, id, columns, rows) => {
    if (!authorized(event) || !vault.key || !Number.isInteger(columns) || !Number.isInteger(rows) || columns < 1 || columns >= 1000 || rows < 1 || rows >= 500) return;
    try { sessions.get(id)?.stream?.setWindow(rows, columns, 0, 0); } catch (error) { send({ event: 'error', id, message: error.message }); closeSession(id); }
  });
  ipcMain.on('ternest:activity', event => { if (authorized(event) && vault.key) workspacePolicy.activity(); });
  ipcMain.on('ternest:vpn-input', (event, data) => {
    if (!authorized(event) || !vault.key || typeof data !== 'string' || data.length > 4096) return;
    workspacePolicy.activity(); vpn.input(data);
  });
  ipcMain.on('ternest:vpn-resize', (event, cols, rows) => {
    if (!authorized(event) || !vault.key || !Number.isInteger(cols) || !Number.isInteger(rows) || cols < 1 || cols > 500 || rows < 1 || rows > 200) return;
    vpn.resize(cols, rows);
  });
  const timer = setInterval(() => enqueue(() => workspacePolicy.tick()).catch(error => console.warn('Workspace policy:', error.message)), 1000);
  timer.unref();
  powerMonitor.on('lock-screen', () => { if (workspaceAccess.enabled) enqueue(() => lock()); });
  createWindow();
  installApplicationMenu();
  nativeTheme.on('updated', () => updateWindowAppearance());
  app.on('activate', () => { if (!windowRef) createWindow(); });
});
app.on('before-quit', event => {
  if (vpn?.snapshot().active && !quitting) {
    event.preventDefault();
    vpn.disconnect().then(() => { quitting = true; app.quit(); }).catch(error => dialog.showErrorBox('VPN', error.message));
    return;
  }
  if (vault) lock(true);
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
