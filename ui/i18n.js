(() => {
  const messages = {
    '本机终端': 'Local terminal', '打开本机终端': 'Open local terminal', '保险库已锁定': 'Vault locked',
    '同步需要处理': 'Sync needs attention', '加密同步已开启': 'Encrypted sync enabled', '仅保存在本机': 'Stored locally',
    '保险库已解锁 · 本地加密保存': 'Vault unlocked · Encrypted local storage', '个 SSH 连接': 'SSH connections', '个本机终端': 'local terminals',
    '尚无连接': 'No connections', '关闭': 'Close', '会话': 'Sessions', '连接主机后，会话会显示在这里': 'Connected sessions appear here',
    '展开侧栏': 'Expand sidebar', '收起侧栏': 'Collapse sidebar', '全部主机': 'All hosts', '页签': 'tab', '· 本机终端': '· Local terminal',
    '解锁保险库': 'Unlock vault', '创建保险库': 'Create vault', '本地保险库': 'Local vault',
    '主机、私钥与命令片段加密保存在本机。使用同一个主口令，在 Windows 与 macOS 之间同步。': 'Hosts, private keys and snippets are encrypted on your device. Use the same master password to sync between Windows and macOS.',
    '本机加密保存': 'Encrypted on this device', '主口令': 'Master password', '主口令无法找回，请另行妥善保管': 'Keep your master password safe. It cannot be recovered.',
    '解锁服务器工作台': 'Unlock your workspace', '把连接资料留在自己手中': 'Keep your connections in your hands', '（至少 12 个字符）': '(at least 12 characters)',
    '再次输入主口令': 'Confirm master password', '已有其他设备？从加密文件恢复': 'Already using another device? Restore an encrypted backup',
    '两次输入的口令不一致': 'The passwords do not match', '保险库已解锁': 'Vault unlocked', '保险库已创建': 'Vault created',
    '工作空间': 'Workspace', '收藏主机': 'Favorite hosts', '所有主机': 'All hosts', '连接资料': 'Connection details', '台主机': 'hosts',
    '分组': 'Group', '筛选分组': 'Filter by group', '所有分组': 'All groups', '主机连接资料': 'Host connections', '主机 / 地址': 'Host / Address',
    '认证': 'Authentication', '操作': 'Actions', '直连服务器 · 首次连接时核对服务器指纹': 'Direct SSH connection · Verify the fingerprint on first connection',
    '没有匹配的主机': 'No matching hosts', '收藏常用的服务器': 'Keep your frequent hosts close', '添加第一台服务器': 'Add your first server',
    '试试其他名称、地址或分组': 'Try another name, address or group', '编辑主机时勾选“加入收藏”，方便下次查找': 'Select “Add to favorites” when editing a host to find it here.',
    '填写地址和认证方式，连接资料会加密保存在本机': 'Enter an address and authentication method. Connection details are encrypted locally.',
    '新建主机': 'New host', '查看': 'View', '的连接资料': 'connection details', '连接': 'Connect', '编辑主机': 'Edit host', '编辑': 'Edit',
    '删除主机': 'Delete host', '删除': 'Delete', '未分组': 'Ungrouped', 'SSH 私钥': 'SSH private key', '密码': 'Password',
    '所选主机详情': 'Selected host details', '地址': 'Address', '端口': 'Port', '用户': 'User', '备注': 'Notes',
    '资料已在本地加密保存': 'Details encrypted on this device', '个会话已连接': 'connected sessions', '私钥': 'Private key',
    '私钥未找到': 'Private key not found', '尚未添加备注': 'No notes yet', '打开终端': 'Open terminal', '编辑连接资料': 'Edit connection', '主机管理': 'Host management',
    '资料保存在加密保险库内。主机密码也可以留空，在每次连接时输入。': 'Details are stored in your encrypted vault. Leave the password blank to enter it when connecting.',
    '名称': 'Name', '例如：开发服务器': 'e.g. Development server', '例如：生产环境': 'e.g. Production', '用户名': 'Username', '例如：ubuntu': 'e.g. ubuntu',
    '认证方式': 'Authentication method', '已保存私钥': 'Saved private keys', '选择私钥': 'Select a private key',
    '可以先在左侧“密钥”中导入私钥。': 'Import a private key from “Keys” in the sidebar first.', '加入收藏': 'Add to favorites', '取消': 'Cancel',
    '保存主机': 'Save host', '更新连接资料': 'Update connection details', '添加一台主机': 'Add a host', '（留空保留已存密码）': '(leave blank to keep the saved password)',
    '（可留空）': '(optional)', '清除已保存密码，连接时输入': 'Clear saved password and ask when connecting', '主机已保存': 'Host saved', '凭据': 'Credentials', 'SSH 密钥': 'SSH keys',
    '私钥随保险库加密保存和同步。连接时输入私钥口令，原文件保持不变。': 'Private keys are encrypted and synced with the vault. Enter the key passphrase when connecting. Original key files remain unchanged.',
    '个私钥': 'private keys', '支持 PEM 与 OpenSSH 格式': 'PEM and OpenSSH formats supported', '导入私钥': 'Import private key', '已加密保存': 'Encrypted and saved',
    '工具': 'Tools', '命令片段': 'Snippets', '保存常用命令': 'Save frequent commands', '将命令插入当前会话，检查后按 Enter 执行。': 'Insert a command into the current session, review it, then press Enter to run.',
    '查看磁盘空间': 'Check disk space', '命令': 'Command', '保存片段': 'Save snippet', '插入会话': 'Insert into session', '片段已保存': 'Snippet saved',
    '设置': 'Settings', '同步与设置': 'Sync & Settings', '外观': 'Appearance', '主题': 'Theme',
    '自动模式跟随系统外观，偏好仅保存在这台设备': 'Automatic follows your system appearance. This preference stays on this device.',
    '浅色': 'Light', '深色': 'Dark', '自动（跟随系统）': 'Automatic (system)', '加密文件同步': 'Encrypted folder sync',
    '选择 Syncthing、网盘或共享目录中的文件夹。解锁后每 15 秒检查一次，保存后也会尝试同步。': 'Choose a folder managed by Syncthing, cloud storage or a shared drive. Sync checks run every 15 seconds while unlocked and after saving.',
    '同步文件夹': 'Sync folder', '同步状态': 'Sync status', '备份或添加设备': 'Back up or add a device',
    '导出加密文件，在新设备首次启动时恢复，并使用相同主口令': 'Export an encrypted backup and restore it on a new device using the same master password.',
    '保险库标识': 'Vault ID', '锁定工作台': 'Lock workspace', '断开所有会话并清除内存中的解密密钥，系统锁屏时也会锁定': 'Disconnect all sessions and clear the decryption key from memory. Locking your screen also locks the vault.',
    '在另一台设备：从导出的 .harbor 文件恢复，选择该设备上的同一同步文件夹。每台设备写入自己的密文文件；同一记录同时编辑时，按逻辑版本与设备标识确定最终版本。删除也会同步。请保留独立备份。': 'On another device, restore the exported .harbor file and select the same synced folder. Each device writes its own encrypted file. Concurrent edits are resolved using logical versions and device IDs. Deletions also sync. Keep an independent backup.',
    '尚未选择，仅保存在本机': 'No folder selected; stored locally', '更换文件夹': 'Change folder', '选择文件夹': 'Choose folder', '上次完成': 'Last completed',
    '等待第一次同步': 'Waiting for the first sync', '现在同步': 'Sync now', '导出加密文件': 'Export encrypted backup', '立即锁定': 'Lock now',
    '终端': 'Terminal', 'SSH 会话': 'SSH session', '粘贴': 'Paste', '本机终端已启动': 'Local terminal started', 'SSH 连接已建立': 'SSH connection established',
    '会话已结束': 'Session ended', '正在连接服务器…': 'Connecting to server…', 'SFTP 文件': 'SFTP Files', '请使用终端右键菜单或系统粘贴快捷键': 'Use the terminal context menu or the system paste shortcut',
    '输入 SSH 密码': 'Enter SSH password', '私钥口令': 'Key passphrase', '。本次输入只用于此会话。': '. This password is used only for this session.',
    '如果私钥没有加密，留空后连接。口令只用于此会话。': 'Leave blank if the private key is not encrypted. The passphrase is used only for this session.', 'SSH 密码': 'SSH password', '确定': 'OK',
    '先输入已有保险库的主口令，再选择加密文件': 'Enter the existing vault master password before choosing its encrypted backup',
    '已恢复。请选择这台设备的同步文件夹。': 'Restored. Choose the sync folder on this device.', '删除这条记录？': 'Delete this record?',
    '此删除会同步到其他设备。已经打开的 SSH 会话可以继续使用。': 'This deletion syncs to other devices. Existing SSH sessions remain connected.',
    '已删除': 'Deleted', '同步完成': 'Sync completed', '已导出加密保险库': 'Encrypted vault exported', '请先打开一个终端会话': 'Open a terminal session first',
    '插入多行命令？': 'Insert multiple command lines?', '换行可能使远程 shell 立即执行前面的命令。请先确认片段内容。': 'A newline may cause the remote shell to run preceding commands immediately. Review the snippet first.',
    '插入': 'Insert', '命令已插入，请检查后按 Enter': 'Command inserted. Review it before pressing Enter.',
    '\u001b[90m[会话已结束]\u001b[0m': '\u001b[90m[Session ended]\u001b[0m', '确认服务器指纹': 'Verify server fingerprint', '首次连接': 'First connection to',
    '。请与管理员提供的 SHA-256 指纹核对后信任：': '. Compare this SHA-256 fingerprint with the one provided by your administrator before trusting it:',
    '信任并连接': 'Trust and connect', '指纹确认超时，请重新连接': 'Fingerprint confirmation timed out. Connect again.',
    '前往': 'Go', '大小': 'Size', '本机文件': 'Local files', '服务器文件': 'Server files', '本机': 'Local', '服务器': 'Server',
    '选择本机文件夹': 'Choose local folder', '在系统文件管理器中打开': 'Open in system file manager', '新建文件夹': 'New folder', '上传文件': 'Upload file', '上传文件夹': 'Upload folder',
    '刷新本机': 'Refresh local', '刷新': 'Refresh', '本机上一级': 'Local parent directory', '上一级': 'Parent directory', '本机目录': 'Local directory', '远程目录': 'Remote directory',
    '前往本机目录': 'Go to local directory', '磁盘': 'Drive', '拖至右侧上传；双击文件也可上传': 'Drag right to upload; double-click a file to upload it',
    '拖至左侧下载；双击文件也可下载': 'Drag left to download; double-click a file to download it', '不支持传输符号链接或特殊文件': 'Symbolic links and special files cannot be transferred',
    '· 修改于': '· Modified', '· 权限': '· Permissions', '链接': 'Link', '上传到右侧': 'Upload to right pane', '下载到左侧': 'Download to left pane', '重命名': 'Rename',
    '正在读取…': 'Loading…', '请检查路径或目录权限后刷新': 'Check the path or directory permissions, then refresh',
    '目录为空 · 拖入服务器文件以下载': 'Empty folder · Drop server files here to download', '目录为空 · 拖入本机文件以上传': 'Empty folder · Drop local files here to upload',
    '正在读取目录…': 'Loading directory…', '个项目': 'items', '· 显示前 5000 项': '· Showing the first 5,000 items', '等待加载': 'Waiting to load',
    '拖至右侧上传 →': 'Drag right to upload →', '← 拖至左侧下载': '← Drag left to download', '文件传输': 'File transfer', '先连接一台服务器': 'Connect to a server first',
    'SFTP 使用现有 SSH 连接与指纹校验。连接后即可浏览目录和传输文件。': 'SFTP uses your existing SSH connection and fingerprint verification. Connect to browse directories and transfer files.',
    '查看主机': 'View hosts', 'SFTP 文件管理': 'SFTP file manager', '双向拖拽文件或文件夹': 'Drag files or folders in either direction', '传输记录': 'Transfers',
    '同名目标会停止传输 · 符号链接不参与传输 · 文件内容不参与保险库同步': 'Existing names stop transfers · Symbolic links excluded · File contents are not synced with the vault',
    '返回终端': 'Back to terminal', '无法读取目录：': 'Cannot read directory: ', '请先打开目标文件夹': 'Open the destination folder first',
    '一次最多拖入 3 个项目，文件夹作为一个项目传输': 'Drop up to 3 items at a time. A folder counts as one transfer.',
    '个传输中': 'transferring', '个失败 ·': 'failed ·', '条记录': 'records', '尚无传输': 'No transfers', '已完成': 'Completed', '失败': 'Failed', '已取消': 'Canceled',
    '上传': 'Upload', '下载': 'Download', '个文件': 'files', '的传输进度': 'transfer progress', '本次会话还没有传输文件。': 'No files transferred in this session yet.',
    'SSH 会话已断开，请重新连接': 'SSH session disconnected. Connect again.', '请先等待读取目录完成': 'Wait for the directory to finish loading',
    '上传已开始，可在传输记录中取消': 'Upload started. Cancel it from Transfers.', '在': 'In', '中创建文件夹。': 'create a folder.', '文件夹名称': 'Folder name',
    '创建': 'Create', '新名称': 'New name', '删除空文件夹？': 'Delete empty folder?', '删除远程文件？': 'Delete remote file?',
    '删除无法撤销，也不会放入回收站。': 'Deletion cannot be undone and does not use the trash.', '只删除链接本身。': 'Only the link itself will be deleted.', '完成': 'completed',
    '服务器工作台': 'Server workspace', '主导航': 'Main navigation', '收藏': 'Favorites', '密钥': 'Keys', '会话列表': 'Sessions', '工作区页签': 'Workspace tabs',
    '搜索主机、地址或分组': 'Search hosts, addresses or groups', '搜索': 'Search', '锁定保险库': 'Lock vault', '语言': 'Language',
    '界面语言仅保存在这台设备': 'The interface language stays on this device', '切换界面语言': 'Switch interface language', '返回上级目录': 'Go to parent directory',
    '同名文件已存在，请重命名后重试': 'A file with this name already exists. Rename it and try again.',
    '本机同名文件已存在，请重命名后重试': 'A local file with this name already exists. Rename it and try again.',
    '传输已取消': 'Transfer canceled', 'SSH 会话已断开': 'SSH session disconnected', '请先连接 SSH 会话': 'Connect an SSH session first',
    '每个会话最多同时传输 3 个项目': 'Each session supports up to 3 concurrent transfers', '远程路径无效': 'Invalid remote path',
    '本机路径无效，请输入绝对路径': 'Invalid local path. Enter an absolute path.', '文件夹含符号链接或特殊文件，请移除后再传输': 'The folder contains symbolic links or special files. Remove them before transferring.',
    '文件夹层级或项目数量超出限制': 'The folder exceeds the depth or item count limit', '口令错误，或保险库文件已损坏': 'Incorrect password or damaged vault',
    '请使用至少 12 个字符的主口令': 'Use a master password with at least 12 characters', '已有本地保险库，请先解锁': 'A local vault already exists. Unlock it first.',
    '记录不存在': 'Record not found', '主机不存在': 'Host not found', '私钥不存在': 'Private key not found', '最多同时打开 12 个会话': 'Open up to 12 sessions at a time',
    '请先连接 SSH 会话并选择命令片段': 'Connect an SSH session and choose a snippet first', '请选择已保存的 SSH 私钥': 'Choose a saved SSH private key',
    '文件名不能包含路径分隔符或控制字符': 'File names cannot contain path separators or control characters',
    '不能删除根目录或当前目录': 'Cannot delete the root or current directory', '不能重命名根目录或当前目录': 'Cannot rename the root or current directory',
    '本机文件类型发生变化，请重试': 'The local file type changed. Try again.', '远程文件类型发生变化，请重试': 'The remote file type changed. Try again.',
    '远程文件名不兼容本机，请先在服务器重命名': 'The remote file name is incompatible with this device. Rename it on the server first.',
    '目录包含本机无法区分的同名文件': 'The directory contains file names that this device cannot distinguish',
    '会话视图': 'Session view', '解锁保险库以管理同步与连接资料': 'Unlock the vault to manage sync and connections',
    '更新时间': 'Modified', '文件类型': 'Type', '文件夹': 'Folder', '文件': 'File', '符号链接': 'Symbolic link', '特殊文件': 'Special file',
    '搜索本机文件和文件夹': 'Search local files and folders', '搜索服务器文件和文件夹': 'Search server files and folders', '搜索当前目录': 'Search this folder',
    '按名称搜索当前目录，不搜索子目录': 'Search names in this folder; subfolders are not searched',
    '显示隐藏文件和文件夹': 'Show hidden files and folders', '不显示隐藏文件和文件夹': 'Hide hidden files and folders',
    '没有匹配的文件或文件夹': 'No matching files or folders', '当前没有可显示的项目': 'No items to display',
    '遮盖工作台并禁止输入，后台会话保持连接，解锁后恢复原页面': 'Hide the workspace and block input. Sessions stay connected in the background and the previous page returns after unlocking.',
    '请先选择文件或文件夹': 'Select a file or folder first', '已保留工作台状态，验证口令后恢复': 'Your workspace is retained and returns after password verification',
    '切换到终端': 'Switch to terminal', '打开服务器文件管理': 'Open server file manager',
    '端口转发': 'Port forwarding', '转发': 'Forward', '主机': 'Host', '类型': 'Type', '连接工具': 'Connection tools',
    '本地转发': 'Local forwarding', '远程转发': 'Remote forwarding', '监听地址': 'Listen address', '监听端口（0 为自动）': 'Listen port (0 for automatic)',
    '目标地址': 'Destination host', '目标端口': 'Destination port', '名称（可选）': 'Name (optional)', '规则 / 主机': 'Rule / Host',
    '监听 → 目标': 'Listen → Destination', '状态': 'Status', '运行中': 'Running', '已停止': 'Stopped', '个连接': 'connections',
    '启动': 'Start', '停止': 'Stop', '启动转发': 'Start forwarding', '停止转发': 'Stop forwarding', '编辑转发规则': 'Edit forwarding rule',
    '新建转发规则': 'New forwarding rule', '保存规则': 'Save rule', '尚无转发规则': 'No forwarding rules', '主机已删除': 'Host deleted',
    '通过已验证的 SSH 连接转发 TCP 流量。规则加密保存，启动状态仅属于当前会话。': 'Forward TCP traffic through a verified SSH connection. Rules are encrypted; running tunnels belong to the current session.',
    '在本机监听，目标地址由 SSH 服务器连接。': 'Listen on this device. The SSH server connects to the destination.',
    '在 SSH 服务器监听，目标地址由本机连接。': 'Listen on the SSH server. This device connects to the destination.',
    '请先连接规则对应的主机': 'Connect to the matching host first', '请连接规则对应的 SSH 主机': 'Connect to the matching SSH host',
    '删除转发规则？': 'Delete forwarding rule?', '运行中的转发会停止，并同步删除规则。': 'Running tunnels will stop and the rule deletion will sync.',
    '请选择已保存的主机': 'Choose a saved host', '请先停止转发再修改规则': 'Stop the tunnel before editing its rule', '此转发规则已启动': 'This forwarding rule is already running',
    '每个会话最多启动 24 条转发规则': 'Each session supports up to 24 forwarding rules', '转发类型无效': 'Invalid forwarding type',
    '请填写有效主机、回环监听地址和端口': 'Enter a valid host, loopback listen address and ports', '全选': 'Select all', '全选当前可见项目': 'Select all visible items',
    '选择': 'Select', '已选': 'Selected', '等待中': 'Queued', '等待传输的项目过多': 'Too many queued transfer items',
    '删除选中项目？': 'Delete selected items?', '仅删除文件和空文件夹，删除无法撤销。': 'Only files and empty folders are deleted. Deletion cannot be undone.',
    '关闭设置页签': 'Close settings tab', '启用同步': 'Enable sync', '同步已关闭': 'Sync is off',
    '终端正在运行程序或有未提交的输入，返回命令提示符后同步目录': 'The terminal is busy or has unfinished input. The directory will sync when the command prompt returns.',
    '此 Shell 尚未启用目录同步，支持 Bash、Zsh 和 Fish': 'Directory sync is unavailable for this shell. Bash, Zsh and Fish are supported.',
    '终端目录同步未就绪，请检查 Shell 配置；终端仍可使用': 'Directory sync is not ready. Check your shell configuration; the terminal remains available.',
    '目录路径无效': 'Invalid directory path',
    '选择 Syncthing、网盘或共享目录中的文件夹。同步开启后按设定间隔检查，保存资料后也会尝试同步。': 'Choose a Syncthing, cloud drive or shared folder. When enabled, sync runs at the selected interval and after saving records.',
    '关闭后仅保存在本机，保留已选择的同步文件夹': 'When off, save locally and keep the selected sync folder',
    '同步间隔（秒）': 'Sync interval (seconds)', '5 至 86400 秒，仅在保险库解锁时同步': '5 to 86400 seconds; sync runs only while the vault is unlocked',
    '自动锁定': 'Auto lock', '在 Ternest 内无鼠标或键盘操作达到设定时间后锁定': 'Lock after the selected time without mouse or keyboard activity in Ternest',
    '空闲锁定时间（分钟）': 'Idle timeout (minutes)', '1 至 1440 分钟，后台输出不会重置计时': '1 to 1440 minutes; background output does not reset the timer',
    '系统锁屏时仍会锁定工作台': 'Locking the system screen also locks the workspace',
    '设置无效': 'Invalid settings', '设置开关无效': 'Invalid setting switch', '同步间隔须为 5 至 86400 秒': 'Sync interval must be 5 to 86400 seconds', '自动锁定时间须为 1 至 1440 分钟': 'Auto lock timeout must be 1 to 1440 minutes'
  };
  let language = 'zh-CN';
  try { language = localStorage.getItem('ternest-language') || localStorage.getItem('harbor-language') || language; } catch {}
  if (!['zh-CN', 'en'].includes(language)) language = 'zh-CN';
  const shell = [];
  const translate = text => language === 'en' ? String(text).replace(/[^<>"\n]+/g, part => {
    const key = part.trim();
    return Object.hasOwn(messages, key) ? part.replace(key, messages[key]) : part;
  }) : String(text);
  function apply() {
    document.documentElement.lang = language;
    for (const item of shell) {
      if (item.attribute) item.node.setAttribute(item.attribute, translate(item.value));
      else item.node.nodeValue = translate(item.value);
    }
  }
  window.t = translate;
  window.h = (parts, ...values) => parts.reduce((result, part, index) => result + translate(part) + (index < values.length ? values[index] : ''), '');
  window.ternestI18n = {
    get language() { return language; },
    captureShell() {
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
      while (walker.nextNode()) {
        const node = walker.currentNode;
        if (node.nodeType === Node.TEXT_NODE && /\p{Script=Han}/u.test(node.nodeValue)) shell.push({ node, value: node.nodeValue });
        if (node.nodeType === Node.ELEMENT_NODE) for (const attribute of ['title', 'aria-label', 'placeholder']) {
          if (node.hasAttribute(attribute)) shell.push({ node, attribute, value: node.getAttribute(attribute) });
        }
      }
      apply();
    },
    set(value) {
      if (!['zh-CN', 'en'].includes(value) || value === language) return;
      language = value;
      try { localStorage.setItem('ternest-language', language); } catch {}
      apply();
      window.dispatchEvent(new Event('ternest-language-change'));
    }
  };
  document.documentElement.lang = language;
})();
