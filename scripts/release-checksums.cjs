const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

async function main() {
  const directory = path.join(__dirname, '../dist');
  const names = fs.readdirSync(directory).filter(name => /\.(exe|dmg|zip)$/.test(name)).sort();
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
