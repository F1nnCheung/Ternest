const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

const root = path.join(__dirname, '..');
const rootFiles = new Set(['.gitattributes', '.gitignore', 'AGENTS.md', 'LICENSE', 'README.md', 'README.en.md', 'THIRD_PARTY_NOTICES.md', 'CONTRIBUTING.md', 'SECURITY.md', 'PRIVACY.md', 'CHANGELOG.md', 'package.json', 'package-lock.json']);
const allowedDirectories = new Set(['.github', 'docs', 'electron', 'lib', 'scripts', 'test', 'ui', 'website']);
const excludedDirectories = new Set(['node_modules', 'dist', 'artifacts', '.tools', '.private', '.publish', '.aws', '.ssh', 'vendor']);
const names = [...new Set(execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean))].sort();
const restrictedNames = ['5445524d495553', '524541'].map(value => Buffer.from(value, 'hex').toString());
const restricted = new RegExp(restrictedNames.map(value => `\\b${value}\\b`).join('|'), 'i');
const secrets = /-----BEGIN (?:OPENSSH |RSA |EC |DSA )?PRIVATE KEY-----\s+[A-Za-z0-9+/=]{30,}|\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,}|AKIA[0-9A-Z]{16}|sk-[A-Za-z0-9]{32,})\b/;
const sensitiveName = /(^|\/)(?:\.env(?:\..*)?|id_rsa[^/]*|id_ed25519[^/]*|preferences\.json)$|\.(?:vault|ternest|pem|key|pfx|p12)$/i;
const failures = [];
const files = [];
for (const name of names) {
  const filename = path.join(root, name);
  if (!fs.existsSync(filename)) continue;
  const segments = name.split('/');
  const stat = fs.lstatSync(filename);
  if (!stat.isFile() || segments.some(segment => excludedDirectories.has(segment)) || (!rootFiles.has(name) && !allowedDirectories.has(segments[0])) || sensitiveName.test(name)) {
    failures.push(`${name}: outside the reviewed source scope`);
    continue;
  }
  const bytes = fs.readFileSync(filename);
  const text = bytes.toString('utf8');
  if (restricted.test(name) || restricted.test(text)) failures.push(`${name}: restricted project reference`);
  if (secrets.test(text)) failures.push(`${name}: possible credential material`);
  if (/\.md$/i.test(name) && name !== 'THIRD_PARTY_NOTICES.md') {
    for (const match of text.matchAll(/\]\((?!<?https?:|#)([^)\s]+)\)/g)) {
      const target = match[1].split('#')[0];
      if (target && !fs.existsSync(path.resolve(path.dirname(filename), target))) failures.push(`${name}: missing local link ${target}`);
    }
  }
  files.push({ path: name, bytes: bytes.length, sha256: crypto.createHash('sha256').update(bytes).digest('hex') });
}
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8'));
if (pkg.name !== 'ternest' || lock.name !== pkg.name || lock.packages[''].name !== pkg.name || lock.version !== pkg.version || lock.packages[''].version !== pkg.version) failures.push('Package and lockfile metadata differ');
for (const name of rootFiles) if (!fs.existsSync(path.join(root, name))) failures.push(`Missing release material: ${name}`);
for (const name of ['LICENSE', 'THIRD_PARTY_NOTICES.md']) if (!pkg.build.files.includes(name)) failures.push(`Missing packaged notice: ${name}`);
const notices = fs.readFileSync(path.join(root, 'THIRD_PARTY_NOTICES.md'), 'utf8');
const sources = ['@xterm/xterm/LICENSE', '@xterm/addon-fit/LICENSE', 'ssh2/LICENSE', 'node-pty/LICENSE', 'node-addon-api/LICENSE.md', 'asn1/LICENSE', 'safer-buffer/LICENSE', 'bcrypt-pbkdf/LICENSE', 'tweetnacl/LICENSE', 'nan/LICENSE.md', 'lucide/LICENSE', 'electron/LICENSE', 'zmodem.js/LICENSE', 'crc-32/LICENSE'];
for (const source of sources) if (!notices.includes(fs.readFileSync(path.join(root, 'node_modules', source), 'utf8').trimEnd())) failures.push(`Upstream notice is missing or changed: ${source}`);
console.log(JSON.stringify({ result: failures.length ? 'failed' : 'passed', scope: 'Current source files only; limited static checks, not legal or security clearance', fileCount: files.length, failures, files }, null, 2));
if (failures.length) process.exitCode = 1;
