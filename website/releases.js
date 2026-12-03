(() => {
  const repository = 'https://github.com/F1nnCheung/Ternest';
  const api = 'https://api.github.com/repos/F1nnCheung/Ternest/releases';
  const pageSize = 20;
  let nextPage = 1;
  let latest;
  const seen = new Set();
  const more = document.querySelector('[data-more-releases]');

  function element(tag, text, className) {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    if (className) node.className = className;
    return node;
  }
  function trustedUrl(value, suffix) {
    try {
      const url = new URL(value);
      return url.href.startsWith(`${repository}/releases/${suffix}/`) && !url.username && !url.password ? url.href : null;
    } catch { return null; }
  }
  function assets(release) {
    return (Array.isArray(release.assets) ? release.assets : []).filter(asset => typeof asset.name === 'string' && /\.(dmg|exe)$/i.test(asset.name) && trustedUrl(asset.browser_download_url, 'download'));
  }
  function platform(asset) {
    if (/\.dmg$/i.test(asset.name)) return /arm64|aarch64|apple.silicon/i.test(asset.name) ? 'mac-arm' : 'mac-intel';
    return 'windows';
  }
  function assetLabel(asset) {
    if (platform(asset) === 'mac-arm') return 'macOS Apple Silicon';
    if (platform(asset) === 'mac-intel') return 'macOS Intel';
    return /setup|installer/i.test(asset.name) ? 'Windows 安装版' : 'Windows 免安装版';
  }
  function sizeLabel(asset) {
    return Number.isFinite(asset.size) && asset.size > 0 ? `${(asset.size / 1024 / 1024).toFixed(1)} MB` : '';
  }
  function releaseLabel(release) {
    return typeof release.tag_name === 'string' ? release.tag_name : typeof release.name === 'string' ? release.name : '发布版本';
  }
  function releaseUrl(release) { return trustedUrl(release.html_url, 'tag') || `${repository}/releases`; }
  function dateLabel(value) {
    const date = new Date(value);
    return Number.isFinite(date.getTime()) ? date.toLocaleDateString('zh-CN', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'Asia/Shanghai' }) : '';
  }
  function assetLink(asset, label, className) {
    const link = element('a', label, className);
    link.href = trustedUrl(asset.browser_download_url, 'download');
    return link;
  }
  function state(text) { for (const node of document.querySelectorAll('[data-release-state]')) node.textContent = text; }
  function notice(text, href, label) {
    const node = document.querySelector('[data-release-notice]');
    if (!node) return;
    const link = element('a', label, 'text-link'); link.href = href;
    node.replaceChildren(element('p', text), link); node.hidden = false;
  }
  function showLatest(release) {
    state(`${releaseLabel(release)} · ${dateLabel(release.published_at)}`);
    const available = assets(release);
    const heading = document.querySelector('#latest-title');
    if (heading) heading.textContent = `最新版本 ${releaseLabel(release)}`;
    const homeLink = document.querySelector('[data-latest-link]');
    if (homeLink) homeLink.textContent = `下载 ${releaseLabel(release)} ↓`;
    const quick = document.querySelector('[data-quick-downloads]');
    if (quick) {
      quick.replaceChildren();
      for (const key of ['mac-arm', 'mac-intel', 'windows']) {
        const asset = available.find(candidate => platform(candidate) === key && (key !== 'windows' || /setup|installer/i.test(candidate.name))) || available.find(candidate => platform(candidate) === key);
        if (asset) quick.append(assetLink(asset, assetLabel(asset)));
      }
    }
    for (const card of document.querySelectorAll('[data-platform]')) {
      const action = card.querySelector('[data-asset-action]');
      const matching = available.filter(asset => platform(asset) === card.dataset.platform).sort((first, second) => Number(/setup|installer/i.test(second.name)) - Number(/setup|installer/i.test(first.name)));
      action.replaceChildren();
      if (!matching.length) { action.append(element('span', '此版本暂无该平台安装包', 'muted')); continue; }
      matching.forEach((asset, index) => {
        action.append(assetLink(asset, card.dataset.platform === 'windows' ? assetLabel(asset).replace('Windows ', '下载') : '下载 .dmg', index === 0 ? 'button primary' : 'text-link'));
        const metadata = [sizeLabel(asset), asset.name].filter(Boolean).join(' · ');
        action.append(element('span', metadata, 'asset-meta'));
      });
    }
    notice('需要核对文件完整性或查看本次更新？请查看对应版本的发布说明和校验值。', releaseUrl(release), '查看发布说明');
  }
  function showHistory(releases, reset) {
    const history = document.querySelector('[data-release-history]');
    if (!history) return;
    if (reset) history.replaceChildren();
    for (const release of releases) {
      const label = releaseLabel(release);
      if (seen.has(label)) continue;
      seen.add(label);
      const row = element('article', '', 'release-row');
      const info = element('div');
      const time = element('time', dateLabel(release.published_at));
      if (Number.isFinite(new Date(release.published_at).getTime())) time.dateTime = new Date(release.published_at).toISOString();
      info.append(element('h3', label), time);
      const downloads = element('div', '', 'release-assets');
      for (const asset of assets(release)) {
        const link = assetLink(asset, assetLabel(asset));
        link.append(element('small', sizeLabel(asset))); downloads.append(link);
      }
      if (!downloads.childElementCount) downloads.append(element('span', '该版本未提供安装包', 'muted'));
      const notes = element('a', '发布说明', 'text-link'); notes.href = releaseUrl(release);
      row.append(info, downloads, notes); history.append(row);
    }
  }
  function showUnavailable(failed) {
    state(failed ? '暂时无法读取公开版本' : '尚未发布公开安装包');
    for (const node of document.querySelectorAll('[data-asset-action]')) node.replaceChildren(element('span', failed ? '请前往 GitHub 查看下载' : '等待首个安装包发布', 'muted'));
    const history = document.querySelector('[data-release-history]');
    if (history) history.replaceChildren(element('p', failed ? '版本列表暂时不可用，请在 GitHub 发布页查看。' : '目前没有公开的正式版本。发布后，安装包与历史版本会显示在这里。', 'muted'));
    notice(failed ? '无法读取 GitHub 的版本信息。可以稍后重试，或直接访问发布页。' : '项目目前没有公开 Release。你可以先从源码运行；安装包发布后，此页面会自动显示下载链接。', failed ? `${repository}/releases` : `${repository}#从源码运行`, failed ? '打开 GitHub 发布页' : '查看构建说明');
  }
  async function load() {
    if (more) more.disabled = true;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10000);
    try {
      const response = await fetch(`${api}?per_page=${pageSize}&page=${nextPage}`, { headers: { Accept: 'application/vnd.github+json' }, signal: controller.signal });
      if (!response.ok) throw new Error('Release list unavailable');
      const result = await response.json();
      if (!Array.isArray(result)) throw new Error('Invalid release list');
      const published = result.filter(release => release && !release.draft && !release.prerelease);
      if (!latest && published.length) { latest = published[0]; showLatest(latest); }
      showHistory(published, nextPage === 1);
      if (more) { more.hidden = result.length < pageSize; more.textContent = '加载更早版本'; }
      nextPage++;
      if (!latest && result.length < pageSize) showUnavailable(false);
      else if (!latest && more) state('当前页没有正式版本，可继续加载更早版本');
    } catch {
      if (!latest) showUnavailable(true);
      else notice('更早的版本读取失败，可以重试或前往 GitHub 发布页。', `${repository}/releases`, '查看全部版本');
      if (more) { more.hidden = false; more.textContent = '重试读取版本'; }
    } finally { clearTimeout(timeout); if (more) more.disabled = false; }
  }
  if (more) more.addEventListener('click', load);
  load();
})();
