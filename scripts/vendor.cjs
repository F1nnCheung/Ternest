const fs = require('node:fs');
const path = require('node:path');

if (process.platform !== 'win32') {
  for (const architecture of ['x64', 'arm64']) {
    const helper = path.join(__dirname, `../node_modules/node-pty/prebuilds/darwin-${architecture}/spawn-helper`);
    if (fs.existsSync(helper)) fs.chmodSync(helper, 0o755);
  }
}

fs.mkdirSync(path.join(__dirname, '../ui/vendor'), { recursive: true });
for (const [source, target] of [
  ['@xterm/xterm/lib/xterm.js', 'xterm.js'],
  ['@xterm/xterm/css/xterm.css', 'xterm.css'],
  ['@xterm/addon-fit/lib/addon-fit.js', 'addon-fit.js'],
  ['@xterm/xterm/LICENSE', 'XTERM-LICENSE'],
  ['@xterm/addon-fit/LICENSE', 'FIT-LICENSE'],
  ['lucide/LICENSE', 'LUCIDE-LICENSE']
]) fs.copyFileSync(path.join(__dirname, '../node_modules', source), path.join(__dirname, '../ui/vendor', target));

const { icons } = require('lucide');
const names = ['Terminal', 'Server', 'Star', 'Folder', 'FolderOpen', 'FolderUp', 'ExternalLink', 'KeyRound', 'SquareTerminal', 'ShieldCheck', 'Settings2', 'Search', 'Plus', 'LockKeyhole', 'Network', 'X', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Upload', 'Download', 'RefreshCw', 'FolderPlus', 'Pencil', 'Trash2', 'File', 'FileSymlink', 'ChevronUp', 'ArrowLeft', 'HardDrive', 'Check', 'CircleAlert', 'PanelLeftClose', 'PanelLeftOpen', 'Eye', 'EyeOff'];
const escapeAttribute = value => String(value).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
names.push('Archive', 'PackageOpen');
const svgIcons = {};
for (const name of names) {
  const nodes = icons[name];
  if (!nodes) throw new Error(`Missing Lucide icon: ${name}`);
  const key = name.replace(/([a-z])([A-Z0-9])/g, '$1-$2').toLowerCase();
  svgIcons[key] = `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">${nodes.map(([tag, attributes]) => `<${tag} ${Object.entries(attributes).map(([attribute, value]) => `${attribute}="${escapeAttribute(value)}"`).join(' ')}/>`).join('')}</svg>`;
}
fs.writeFileSync(path.join(__dirname, '../ui/vendor/icons.js'), `window.ternestIcons = Object.freeze(${JSON.stringify(svgIcons)});\n`);
