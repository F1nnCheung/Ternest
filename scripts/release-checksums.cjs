const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

async function main() {
  const directory = path.join(__dirname, '../dist');
  const version = require('../package.json').version;
  const names = fs.readdirSync(directory).filter(name => name.startsWith(`Ternest-${version}-`) && /\.(exe|dmg|zip|AppImage|deb)$/.test(name)).sort();
  if (!names.length) throw new Error(`No installation packages found for version ${version}`);
  const lines = [];
  for (const name of names) {
    const hash = crypto.createHash('sha256');
    for await (const chunk of fs.createReadStream(path.join(directory, name))) hash.update(chunk);
    lines.push(`${hash.digest('hex')}  ${name}`);
  }
  fs.writeFileSync(path.join(directory, 'SHA256SUMS.txt'), `${lines.join('\n')}\n`);
  console.log(lines.join('\n'));
}
main().catch(error => { console.error(error); process.exitCode = 1; });
