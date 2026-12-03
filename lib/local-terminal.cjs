const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');

function shellConfiguration(platform = process.platform, environment = process.env) {
  if (platform === 'win32') {
    const modern = path.win32.join(environment.ProgramFiles || 'C:\\Program Files', 'PowerShell', '7', 'pwsh.exe');
    const classic = path.win32.join(environment.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    return { shell: fs.existsSync(modern) ? modern : classic, args: ['-NoLogo'], title: '本机 PowerShell' };
  }
  const preferred = environment.SHELL;
  const shell = preferred && path.isAbsolute(preferred) && fs.existsSync(preferred) ? preferred : platform === 'darwin' ? '/bin/zsh' : '/bin/bash';
  return { shell, args: ['-l'], title: `本机 ${path.basename(shell)}` };
}

function spawnLocalTerminal(onData, onExit, terminalType = 'xterm-256color') {
  if (!['xterm-256color', 'xterm', 'linux', 'vt100'].includes(terminalType)) throw new Error('本机终端类型无效');
  const pty = require('node-pty');
  const configuration = shellConfiguration();
  const environment = { ...process.env, TERM: terminalType, TERM_PROGRAM: 'Ternest' };
  delete environment.ELECTRON_RUN_AS_NODE;
  delete environment.NODE_OPTIONS;
  delete environment.NODE_PATH;
  const terminal = pty.spawn(configuration.shell, configuration.args, { name: terminalType, cols: 100, rows: 30, cwd: os.homedir(), env: environment });
  terminal.onData(onData);
  terminal.onExit(onExit);
  return { terminal, title: configuration.title, shell: configuration.shell };
}

module.exports = { spawnLocalTerminal, shellConfiguration };
