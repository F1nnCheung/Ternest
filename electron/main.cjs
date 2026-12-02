const { app, BrowserWindow, dialog, ipcMain, powerMonitor, shell, nativeTheme, Menu, session: electronSession } = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');
const crypto = require('node:crypto');
const { Client, utils } = require('ssh2');
const { StringDecoder } = require('node:string_decoder');
const fsSync = require('node:fs');
const { Vault } = require('../lib/vault.cjs');
const validation = require('../lib/validation.cjs');
const { SftpFiles, filename } = require('../lib/sftp.cjs');
const { localPath, listLocal } = require('../lib/local-files.cjs');
const { spawnLocalTerminal } = require('../lib/local-terminal.cjs');
const { PortForwarder } = require('../lib/forwarding.cjs');
const { Preferences, WorkspacePolicy } = require('../lib/preferences.cjs');
const { ShellWorkspace, detectShell } = require('../lib/shell-workspace.cjs');
const { configurationDirectory } = require('../lib/config-directory.cjs');

let windowRef;
let vault;
let queue = Promise.resolve();
let preferences;
let workspacePolicy;
let interfaceLanguage = 'zh-CN';
function navigateFromMenu(view) {
  if (!windowRef) createWindow();
  if (windowRef.isMinimized()) windowRef.restore();
  windowRef.show(); windowRef.focus();
  if (windowRef.webContents.isLoadingMainFrame()) windowRef.webContents.once('did-finish-load', () => send({ event: 'navigate', view }));
  else send({ event: 'navigate', view });
}
function installApplicationMenu() {
  const english = interfaceLanguage === 'en';
  const settings = { id: 'open-settings', label: english ? 'Settings' : '设置', accelerator: 'CmdOrCtrl+,', click: () => navigateFromMenu('sync') };
  const template = [];
  if (process.platform === 'darwin') template.push({ label: 'Ternest', submenu: [{ role: 'about' }, { type: 'separator' }, settings, { type: 'separator' }, { role: 'services' }, { type: 'separator' }, { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' }, { type: 'separator' }, { role: 'quit' }] });
  template.push({ label: english ? 'File' : '文件', submenu: [{ label: english ? 'All hosts' : '全部主机', click: () => navigateFromMenu('hosts') }, { id: 'open-sftp-menu', label: english ? 'SFTP Files' : 'SFTP 文件', click: () => navigateFromMenu('sftp') }, { type: 'separator' }, { role: 'close' }] });
  template.push({ role: 'editMenu' });
  template.push({ id: 'settings-menu', label: english ? 'Settings' : '设置', submenu: [process.platform === 'darwin' ? { id: 'open-settings-menu', label: settings.label, click: settings.click } : settings] });
  template.push({ role: 'viewMenu' }, { role: 'windowMenu' });
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}
const dialogTitles = {
  '从另一台设备恢复加密保险库': 'Restore encrypted vault from another device', '选择本机文件夹': 'Choose local folder', '选择 SSH 私钥': 'Choose SSH private key',
  '选择已由网盘或 Syncthing 同步的文件夹': 'Choose a folder synced by cloud storage or Syncthing', '导出加密保险库': 'Export encrypted vault',
  '选择上传文件夹': 'Choose folder to upload', '选择上传文件': 'Choose file to upload', '保存下载文件': 'Save downloaded file'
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
const publicView = () => ({ preferences: preferences.value, ...(vault.key ? { exists: true, unlocked: true, ...vault.view() } : { exists: false, unlocked: false }) });
function send(message) { if (windowRef && !windowRef.isDestroyed()) windowRef.webContents.send('ternest:event', message); }
function enqueue(operation) { const promise = queue.then(operation); queue = promise.catch(() => {}); return promise; }
function authorized(event) { return windowRef && event.sender === windowRef.webContents && event.senderFrame === windowRef.webContents.mainFrame; }
async function synchronize() { if (vault.key && preferences.value.syncEnabled) await vault.sync(); }
async function mutation(operation) { await operation(); await synchronize(); send({ event: 'changed' }); return publicView(); }
function closeSession(id) {
  const session = sessions.get(id);
  if (session) {
    sessions.delete(id);
    session.files?.close();
    session.forwards?.close();
    session.client?.destroy();
    if (session.local && !session.exited) { try { session.local.kill(); } catch {} }
    send({ event: 'disconnected', id });
  }
  for (const [token, pending] of trusts) if (pending.sessionId === id) { clearTimeout(pending.timer); trusts.delete(token); pending.verify(false); }
}
function lock(disconnect = false) {
  for (const [id, session] of sessions) if (disconnect || !session.stream) closeSession(id);
  vault.lock(); send({ event: 'locked' }); return { unlocked: false };
}

async function action(name, payload = {}) {
  if (name === 'appearance') {
    if (!['light', 'dark', 'system'].includes(payload.theme) || !['zh-CN', 'en'].includes(payload.language)) throw new Error('Invalid appearance settings');
    if (interfaceLanguage !== payload.language) { interfaceLanguage = payload.language; installApplicationMenu(); }
    nativeTheme.themeSource = payload.theme;
    updateWindowAppearance(Boolean(payload.dark));
    return {};
  }
  if (name === 'status') return { ...publicView(), exists: await vault.exists() };
  if (name === 'create') {
    if (typeof payload.password !== 'string') throw new Error('请输入主口令');
    await vault.initialize(payload.password);
    return publicView();
  }
  if (name === 'restore') {
    if (await vault.exists()) throw new Error('已有本地保险库，请先解锁');
    const result = await openDialog({ title: '从另一台设备恢复加密保险库', properties: ['openFile'], filters: [{ name: 'Ternest vault', extensions: ['harbor', 'vault'] }] });
    if (result.canceled) return { exists: false, unlocked: false };
    if (typeof payload.password !== 'string') throw new Error('请输入该保险库的主口令');
    await vault.initialize(payload.password, result.filePaths[0]);
    return publicView();
  }
  if (name === 'unlock') { await vault.unlock(payload.password); await synchronize(); for (const session of sessions.values()) session.workspace?.resume(); return publicView(); }
  if (name === 'lock') return lock();
  vault.requireUnlocked();
  if (name === 'shellDirectory' || name === 'shellChangeDirectory') {
    const session = sessions.get(payload.id);
    if (!session?.workspace) return { supported: false, path: '', ready: false };
    return name === 'shellDirectory' ? session.workspace.snapshot() : session.workspace.changeDirectory(payload.path);
  }
  if (name === 'preferences') {
    await preferences.save(payload);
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
  if (name === 'forwardList') return Object.fromEntries([...sessions].filter(([, item]) => item.forwards).map(([id, item]) => [id, item.forwards.list()]));
  if (name === 'forwardStart' || name === 'forwardStop') {
    const session = sessions.get(payload.sessionId);
    const item = vault.find(payload.id, 'forward');
    if (!session?.forwards || !item || session.hostId !== item.value.hostId) throw new Error('请连接规则对应的 SSH 主机');
    return name === 'forwardStart' ? session.forwards.start(item.id, item.value) : session.forwards.stop(item.id);
  }
  if (name === 'save') {
    if (payload.id && !vault.find(payload.id, payload.type)) throw new Error('原记录已删除或不存在，请刷新');
    if (payload.type === 'host') {
      const value = validation.host(payload.value);
      if (payload.id && !value.password && payload.value.keepPassword) value.password = vault.find(payload.id, 'host').value.password || '';
      if (value.auth === 'key' && !vault.find(value.keyId, 'key')) throw new Error('请选择已保存的 SSH 私钥');
      if (value.auth !== 'password') value.password = '';
      return mutation(() => vault.put('host', value, payload.id));
    }
    if (payload.type === 'snippet') return mutation(() => vault.put('snippet', validation.snippet(payload.value), payload.id));
    if (payload.type === 'forward') {
      const value = validation.forward(payload.value);
      if (!vault.find(value.hostId, 'host')) throw new Error('请选择已保存的主机');
      if (payload.id && [...sessions.values()].some(item => item.forwards?.rules.has(payload.id))) throw new Error('请先停止转发再修改规则');
      return mutation(() => vault.put('forward', value, payload.id));
    }
    throw new Error('记录类型不支持');
  }
  if (name === 'remove') {
    if (!['host', 'key', 'snippet', 'forward'].includes(payload.type) || !vault.find(payload.id, payload.type)) throw new Error('记录不存在');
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
    return mutation(() => vault.put('key', { name: path.basename(filename).slice(0, 200), privateKey }));
  }
  if (name === 'chooseSync') {
    const result = await openDialog({ title: '选择已由网盘或 Syncthing 同步的文件夹', properties: ['openDirectory', 'createDirectory'] });
    if (!result.canceled) await vault.setSyncDirectory(result.filePaths[0], preferences.value.syncEnabled);
    return publicView();
  }
  if (name === 'sync') { await synchronize(); return publicView(); }
  if (name === 'export') {
    const result = await saveDialog({ title: '导出加密保险库', defaultPath: 'ternest-backup.harbor', filters: [{ name: 'Ternest vault', extensions: ['harbor'] }] });
    if (result.canceled) return { canceled: true };
    await vault.export(result.filePath); return { exported: true };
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
  const client = new Client();
  const session = { client, stream: null, hostId: item.id };
  const knownAddress = `${host.address.toLowerCase()}:${host.port}`;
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
  options.hostVerifier = (publicKey, verify) => {
    const fingerprint = `SHA256:${crypto.createHash('sha256').update(publicKey).digest('base64').replace(/=+$/, '')}`;
    const known = vault.payload.records.find(record => record.type === 'knownHost' && !record.deleted && record.value.host === knownAddress);
    if (known) {
      if (known.value.fingerprint === fingerprint) { verify(true); return; }
      send({ event: 'error', id, message: `服务器指纹发生变化，已阻止连接 ${knownAddress}。请向服务器管理员核实。` });
      verify(false); return;
    }
    const token = crypto.randomUUID();
    const timer = setTimeout(() => { if (trusts.has(token)) { trusts.delete(token); verify(false); send({ event: 'trustExpired', token }); } }, 90000);
    trusts.set(token, { sessionId: id, knownAddress, fingerprint, verify, timer });
    send({ event: 'trust', id, token, host: knownAddress, fingerprint });
  };
  const end = () => closeSession(id);
  client.on('ready', async () => {
    if (!vault.key || !sessions.has(id)) return end();
    const shell = await detectShell(client);
    if (!vault.key || !sessions.has(id)) return end();
    client.shell({ term: 'xterm-256color', cols: 100, rows: 30 }, (error, stream) => {
      if (error) { send({ event: 'error', id, message: error.message }); return end(); }
      session.stream = stream;
      session.files = new SftpFiles(client, message => send({ event: 'transfer', id, ...message }));
      session.forwards = new PortForwarder(client, message => send({ event: 'forward', sessionId: id, ...message }));
      session.workspace = new ShellWorkspace({ shell, write: data => stream.write(data), notify: directory => send({ event: 'shell-directory', id, ...directory }), canWrite: () => Boolean(vault.key && sessions.has(id)) });
      const decoder = new StringDecoder('utf8');
      stream.on('data', data => {
        const output = session.workspace.feed(decoder.write(data));
        if (output) send({ event: 'data', id, data: output });
      });
      stream.stderr.on('data', data => send({ event: 'data', id, data: data.toString('utf8') }));
      stream.on('close', end);
      if (session.workspace.bootstrap) stream.write(session.workspace.bootstrap);
      const integrationTimer = setTimeout(() => {
        if (!session.workspace.initializing) return;
        session.workspace.initializing = false; session.workspace.supported = false;
        send({ event: 'error', id, message: '终端目录同步未就绪，请检查 Shell 配置；终端仍可使用' });
      }, 5000);
      integrationTimer.unref(); stream.once('close', () => clearTimeout(integrationTimer));
      send({ event: 'connected', id, title: host.name });
    });
  });
  client.on('error', error => { send({ event: 'error', id, message: error.message }); end(); });
  client.on('close', end);
  sessions.set(id, session);
    try { client.connect(options); } catch (error) { sessions.delete(id); client.destroy(); throw error; }
  return { id, title: host.name };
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
    });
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
    await synchronize();
  } catch (error) { pending.verify(false); throw error; }
  return {};
}

async function sftpAction(name, payload) {
  const session = sessions.get(payload.id);
  if (!session?.files) throw new Error('请先连接 SSH 会话');
  const files = session.files;
  if (name === 'sftpList') return files.list(payload.path || '.');
  if (name === 'sftpMkdir') return files.mkdir(payload.path, payload.name);
  if (name === 'sftpRename') return files.rename(payload.path, payload.name);
  if (name === 'sftpRemove') return files.remove(payload.path);
  if (name === 'sftpCancel') return files.cancel(payload.transferId);
  if (name === 'sftpUploadPath') return files.upload(localPath(payload.localPath), payload.path);
  if (name === 'sftpDownloadTo') return files.downloadTo(payload.path, localPath(payload.localPath));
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
  windowRef = new BrowserWindow({ width: 1440, height: 900, minWidth: 740, minHeight: 540, backgroundColor: nativeTheme.shouldUseDarkColors ? '#171b21' : '#f7f8fa', title: 'Ternest', titleBarStyle: 'hidden', trafficLightPosition: { x: 12, y: 9 }, ...(process.platform === 'win32' ? { titleBarOverlay: { color: '#edeff2', symbolColor: '#24282e', height: 32 } } : {}), webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, preload: path.join(__dirname, 'preload.cjs') } });
  windowRef.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  windowRef.webContents.on('will-navigate', event => event.preventDefault());
  windowRef.loadFile(entry);
  windowRef.on('closed', () => { lock(true); windowRef = null; });
}
app.whenReady().then(async () => {
  if (!primaryInstance) return;
  vault = new Vault(path.join(app.getPath('userData'), 'vault'));
  preferences = new Preferences(app.getPath('userData'));
  await preferences.load();
  workspacePolicy = new WorkspacePolicy({ preferences: () => preferences.value, unlocked: () => Boolean(vault.key), hasSyncDirectory: () => Boolean(vault.syncDirectory), synchronize: async () => { await synchronize(); send({ event: 'changed' }); }, lock });
  electronSession.defaultSession.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false));
  ipcMain.handle('ternest:action', (event, name, payload) => {
    if (!authorized(event)) return { ok: false, error: '请求来源无效' };
    if (!['status', 'sync', 'appearance', 'forwardList', 'sftpList', 'localList'].includes(name)) workspacePolicy.activity();
    return enqueue(async () => { try { return { ok: true, data: await action(name, payload) }; } catch (error) { return { ok: false, error: error.message }; } });
  });
  ipcMain.on('ternest:input', (event, id, data) => {
    if (!authorized(event) || !vault.key || typeof data !== 'string' || data.length > 100000) return;
    workspacePolicy.activity();
    try { const session = sessions.get(id); session?.workspace?.input(); session?.stream?.write(data); } catch (error) { send({ event: 'error', id, message: error.message }); closeSession(id); }
  });
  ipcMain.on('ternest:resize', (event, id, columns, rows) => {
    if (!authorized(event) || !vault.key || !Number.isInteger(columns) || !Number.isInteger(rows) || columns < 1 || columns >= 1000 || rows < 1 || rows >= 500) return;
    try { sessions.get(id)?.stream?.setWindow(rows, columns, 0, 0); } catch (error) { send({ event: 'error', id, message: error.message }); closeSession(id); }
  });
  ipcMain.on('ternest:activity', event => { if (authorized(event) && vault.key) workspacePolicy.activity(); });
  const timer = setInterval(() => enqueue(() => workspacePolicy.tick()).catch(error => console.warn('Workspace policy:', error.message)), 1000);
  timer.unref();
  powerMonitor.on('lock-screen', () => enqueue(() => lock()));
  createWindow();
  installApplicationMenu();
  nativeTheme.on('updated', () => updateWindowAppearance());
  app.on('activate', () => { if (!windowRef) createWindow(); });
});
app.on('before-quit', () => { if (vault) lock(true); });
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
