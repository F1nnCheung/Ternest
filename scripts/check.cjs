const fs = require('node:fs');
for (const file of ['lib/vault.cjs', 'lib/validation.cjs', 'lib/sftp.cjs', 'lib/local-files.cjs', 'ui/theme.js', 'lib/local-terminal.cjs', 'electron/main.cjs', 'electron/preload.cjs', 'ui/renderer.js', 'ui/sftp.js', 'scripts/vendor.cjs', 'ui/vendor/icons.js']) new Function(fs.readFileSync(file, 'utf8').replace(/^#!.*$/m, ''));
new Function(fs.readFileSync('ui/i18n.js', 'utf8'));
new Function(fs.readFileSync('ui/tooltips.js', 'utf8'));
new Function(fs.readFileSync('lib/forwarding.cjs', 'utf8'));
new Function(fs.readFileSync('lib/preferences.cjs', 'utf8'));
new Function(fs.readFileSync('lib/shell-workspace.cjs', 'utf8'));
new Function(fs.readFileSync('ui/forwards.js', 'utf8'));
console.log('Ternest source checks passed');
