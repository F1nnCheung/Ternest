const repository = 'https://github.com/F1nnCheung/Ternest';
const links = { documentation: 'https://f1nncheung.github.io/Ternest/help/', issues: `${repository}/issues`, website: 'https://f1nncheung.github.io/Ternest/' };

function versionParts(value) {
  const match = typeof value === 'string' && value.match(/^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/);
  return match ? match.slice(1).map(Number) : null;
}

function newerVersion(candidate, current) {
  const next = versionParts(candidate); const installed = versionParts(current);
  if (!next || !installed) return false;
  for (let index = 0; index < 3; index++) if (next[index] !== installed[index]) return next[index] > installed[index];
  return false;
}

function releaseDownloadUrl(value, tag, name) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.hostname !== 'github.com' || url.username || url.password || url.port || url.search || url.hash) return null;
    return decodeURIComponent(url.pathname) === `/F1nnCheung/Ternest/releases/download/${tag}/${name}` ? url.href : null;
  } catch { return null; }
}

async function checkForUpdates({ currentVersion, platform = process.platform, arch = process.arch, fetchImpl = fetch }) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);
  try {
    const response = await fetchImpl('https://api.github.com/repos/F1nnCheung/Ternest/releases/latest', { headers: { Accept:'application/vnd.github+json', 'User-Agent':'Ternest-update-check' }, signal:controller.signal, redirect:'error' });
    if (response.status === 404) return { available:false, currentVersion, latestVersion:null, downloads:[] };
    if (!response.ok) throw new Error('暂时无法检查更新，请稍后重试');
    const release = await response.json();
    if (release.draft || release.prerelease || !versionParts(release.tag_name)) throw new Error('版本信息无效');
    const latestVersion = release.tag_name.replace(/^v/, '');
    const available = newerVersion(latestVersion, currentVersion);
    const expected = platform === 'darwin' && ['x64', 'arm64'].includes(arch)
      ? [{ name:`Ternest-${latestVersion}-macOS-${arch}.dmg`, label:'macOS' }]
      : platform === 'win32' && arch === 'x64'
        ? [{ name:`Ternest-${latestVersion}-Windows-x64-Setup.exe`, label:'安装版' }, { name:`Ternest-${latestVersion}-Windows-x64-Portable.exe`, label:'免安装版' }] : [];
    const downloads = [];
    for (const item of expected) {
      const asset = (Array.isArray(release.assets) ? release.assets : []).find(asset => asset.name === item.name && asset.state === 'uploaded');
      const url = asset && releaseDownloadUrl(asset.browser_download_url, release.tag_name, item.name);
      if (url && available) downloads.push({ ...item, url });
    }
    return { available, currentVersion, latestVersion, downloads, releaseUrl:`${repository}/releases/tag/${encodeURIComponent(release.tag_name)}` };
  } catch (error) {
    if (error.message === '版本信息无效') throw error;
    throw new Error('暂时无法检查更新，请稍后重试');
  } finally { clearTimeout(timeout); }
}

module.exports = { links, newerVersion, releaseDownloadUrl, checkForUpdates };
