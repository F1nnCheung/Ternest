const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const output = path.join(root, 'artifacts/site');
fs.rmSync(output, { recursive: true, force: true });
fs.mkdirSync(path.join(output, 'assets'), { recursive: true });
for (const name of ['index.html', 'downloads.html', 'styles.css', 'releases.js']) fs.copyFileSync(path.join(root, 'website', name), path.join(output, name));
fs.copyFileSync(path.join(root, 'ui/assets/logo.svg'), path.join(output, 'assets/mark.svg'));
fs.copyFileSync(path.join(root, 'docs/images/hosts.png'), path.join(output, 'assets/hosts.png'));
fs.copyFileSync(path.join(root, 'docs/images/manual/sftp.png'), path.join(output, 'assets/sftp.png'));
fs.copyFileSync(path.join(root, 'docs/images/manual/sync.png'), path.join(output, 'assets/backups.png'));
fs.copyFileSync(path.join(root, 'THIRD_PARTY_NOTICES.md'), path.join(output, 'notices.txt'));
fs.copyFileSync(path.join(root, 'LICENSE'), path.join(output, 'LICENSE'));
const helpPages = require('./build-help.cjs').buildHelp(output);
console.log(`Ternest website built: ${output}`);
console.log(`Help pages generated from Markdown: ${helpPages}`);
