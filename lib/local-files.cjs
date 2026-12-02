const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');

function localPath(value) {
  if (typeof value !== 'string' || value.includes('\0') || value.length > 32768 || !path.isAbsolute(value)) throw new Error('本机路径无效，请输入绝对路径');
  return value;
}
async function listLocal(directory = os.homedir()) {
  const canonical = await fs.realpath(localPath(directory));
  const dirents = await fs.readdir(canonical, { withFileTypes: true });
  const selected = dirents.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name)).slice(0, 5000);
  const entries = await Promise.all(selected.map(async entry => {
    const target = path.join(canonical, entry.name);
    const attrs = await fs.lstat(target).catch(() => null);
    return { name: entry.name, path: target, type: entry.isDirectory() ? 'directory' : entry.isSymbolicLink() ? 'symlink' : entry.isFile() ? 'file' : 'other', size: attrs?.size, modified: attrs ? attrs.mtimeMs / 1000 : null };
  }));
  const roots = process.platform === 'win32' ? (await Promise.all('ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('').map(async drive => {
    const root = `${drive}:\\`;
    return await fs.access(root).then(() => root, () => null);
  }))).filter(Boolean) : ['/'];
  return { path: canonical, parent: path.dirname(canonical), entries, total: dirents.length, truncated: dirents.length > 5000, roots };
}
module.exports = { localPath, listLocal };
