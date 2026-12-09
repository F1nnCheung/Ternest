(() => {
  const repository = 'https://github.com/F1nnCheung/Ternest';
  const api = 'https://api.github.com/repos/F1nnCheung/Ternest/releases';
  const pageSize = 20;
  let nextPage = 1;
  let latest;
  const seen = new Set();
  const versions = [];
  const more = document.querySelector('[data-more-releases]');
  let hasMore = true;
  let loading = false;
  let picker;
  let pickerSystem;
  let pickerRelease;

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
    return (Array.isArray(release.assets) ? release.assets : []).filter(asset => typeof asset.name === 'string' && /\.(dmg|exe|AppImage|deb)$/i.test(asset.name) && trustedUrl(asset.browser_download_url, 'download'));
  }
  function platform(asset) {
    if (/\.dmg$/i.test(asset.name)) return /arm64|aarch64|apple.silicon/i.test(asset.name) ? 'mac-arm' : 'mac-intel';
    if (/\.(AppImage|deb)$/i.test(asset.name)) return 'linux';
    return 'windows';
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
  function matchesSystem(asset, system) { return system === 'mac' ? platform(asset).startsWith('mac-') : platform(asset) === system; }
  function downloadButton(system, release, className = 'button primary') {
    const button = element('button', `下载 ${{ mac: 'macOS', windows: 'Windows', linux: 'Linux' }[system]} 版`, className);
    button.type = 'button';
    button.setAttribute('aria-haspopup', 'dialog');
    button.addEventListener('click', () => openPicker(system, release));
    return button;
  }
  function ensurePicker() {
    if (picker) return;
    picker = element('dialog', '', 'download-picker');
    picker.setAttribute('aria-labelledby', 'download-picker-title');
    picker.setAttribute('aria-describedby', 'download-picker-description');
    picker.innerHTML = `<header class="picker-heading"><div><p class="product-label"><span class="connection-dot" aria-hidden="true"></span>Ternest</p><h2 id="download-picker-title"></h2></div><button type="button" class="picker-close" aria-label="关闭下载选择"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"/></svg></button></header><p id="download-picker-description"></p><div class="picker-version"><label for="download-version">发布版本</label><select id="download-version"></select></div><fieldset class="picker-options"><legend></legend><div data-package-options></div></fieldset><p class="picker-help"></p><p class="picker-file" data-package-file role="status"></p><footer class="picker-footer"><button type="button" class="text-link" data-picker-more hidden>加载更早版本</button><a class="button primary" data-confirm-download hidden>下载安装包</a></footer><p class="picker-release-note"><a class="text-link" data-picker-notes>发布说明与校验值</a></p>`;
    document.body.append(picker);
    picker.querySelector('.picker-close').addEventListener('click', () => picker.close());
    picker.addEventListener('click', event => {
      if (event.target !== picker) return;
      const bounds = picker.getBoundingClientRect();
      if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) picker.close();
    });
    picker.addEventListener('close', () => { document.body.classList.remove('download-picker-open'); });
    picker.querySelector('#download-version').addEventListener('change', event => {
      pickerRelease = versions.find(release => releaseLabel(release) === event.target.value);
      renderPickerPackages();
    });
    picker.querySelector('[data-picker-more]').addEventListener('click', load);
  }
  function updatePickerVersions() {
    if (!picker) return;
    const select = picker.querySelector('#download-version');
    select.replaceChildren();
    for (const release of versions) {
      const label = releaseLabel(release);
      const option = element('option', `${label}${release === latest ? ' · 最新版本' : ''}`);
      option.value = label; select.append(option);
    }
    select.value = releaseLabel(pickerRelease);
    const button = picker.querySelector('[data-picker-more]');
    button.hidden = !hasMore;
    button.disabled = loading;
  }
  function renderPickerPackages() {
    const options = picker.querySelector('[data-package-options]');
    const confirmation = picker.querySelector('[data-confirm-download]');
    const file = picker.querySelector('[data-package-file]');
    const available = assets(pickerRelease).filter(asset => matchesSystem(asset, pickerSystem));
    options.replaceChildren();
    confirmation.hidden = true; confirmation.removeAttribute('href');
    file.textContent = '';
    picker.querySelector('[data-picker-notes]').href = releaseUrl(pickerRelease);
    const variants = pickerSystem === 'mac'
      ? [['mac-arm', 'Apple Silicon', '适用于 M1、M2、M3、M4 等 M 系列芯片', asset => platform(asset) === 'mac-arm'], ['mac-intel', 'Intel', '适用于 Intel 处理器的 Mac', asset => platform(asset) === 'mac-intel']]
      : pickerSystem === 'linux'
        ? [['appimage', 'AppImage', '赋予执行权限后运行，需要 FUSE 2 支持', asset => /\.AppImage$/i.test(asset.name)], ['deb', 'Debian 安装包', '适用于 Ubuntu、Debian 等发行版', asset => /\.deb$/i.test(asset.name)]]
        : [['setup', '安装版', '通过安装向导设置安装位置', asset => /setup|installer/i.test(asset.name)], ['portable', '免安装版', '无需安装，下载后直接运行', asset => !/setup|installer/i.test(asset.name)]];
    let selected = false;
    for (const [key, title, description, match] of variants) {
      const asset = available.find(match);
      const label = element('label', '', 'package-option');
      const radio = element('input'); radio.type = 'radio'; radio.name = 'download-package'; radio.value = key; radio.disabled = !asset;
      const copy = element('span', '', 'package-option-copy');
      copy.append(element('strong', title), element('span', asset ? description : '此版本暂无此安装包', 'muted'));
      label.append(radio, copy, element('span', asset ? sizeLabel(asset) : '暂无', 'package-size'));
      const choose = () => {
        confirmation.href = trustedUrl(asset.browser_download_url, 'download');
        confirmation.hidden = false;
        file.textContent = asset.name;
      };
      if (asset) {
        radio.addEventListener('change', choose);
        if (!selected) { radio.checked = true; selected = true; choose(); }
      }
      options.append(label);
    }
    if (!selected) file.textContent = '此版本暂无该系统安装包，请选择其他版本';
  }
  function openPicker(system, release) {
    ensurePicker();
    pickerSystem = system; pickerRelease = release;
    picker.querySelector('#download-picker-title').textContent = `下载 ${{ mac: 'macOS', windows: 'Windows', linux: 'Linux' }[system]} 版`;
    picker.querySelector('#download-picker-description').textContent = system === 'mac' ? '选择芯片类型，获取适合这台 Mac 的安装包' : system === 'linux' ? '选择包格式，获取 Linux x64 安装包' : '选择使用方式，获取 Windows x64 安装包';
    picker.querySelector('legend').textContent = system === 'mac' ? '芯片类型' : '安装方式';
    picker.querySelector('.picker-help').textContent = system === 'mac' ? '不知道芯片类型？打开苹果菜单 → 关于本机，查看“芯片”或“处理器”' : system === 'linux' ? 'Linux 需要图形桌面和系统密钥环；VPN 连接暂不支持 Linux' : '安装版适合日常使用；免安装版可直接运行';
    updatePickerVersions(); renderPickerPackages();
    document.body.classList.add('download-picker-open');
    picker.showModal();
    picker.querySelector('input:checked')?.focus();
  }
  function state(text) { for (const node of document.querySelectorAll('[data-release-state]')) node.textContent = text; }
  function notice(text, href, label) {
    const node = document.querySelector('[data-release-notice]');
    if (!node) return;
    const link = element('a', label, 'text-link'); link.href = href;
    node.replaceChildren(element('p', text), link); node.hidden = false;
  }
  function showLatest(release) {
    state(`发布于 ${dateLabel(release.published_at)}`);
    const available = assets(release);
    const heading = document.querySelector('#latest-title');
    if (heading) heading.textContent = `最新版本 ${releaseLabel(release)}`;
    const homeLink = document.querySelector('[data-latest-link]');
    if (homeLink) homeLink.textContent = `下载 ${releaseLabel(release)} ↓`;
    const quick = document.querySelector('[data-quick-downloads]');
    if (quick) {
      quick.replaceChildren();
      for (const system of ['mac', 'windows', 'linux']) {
        if (available.some(asset => matchesSystem(asset, system))) quick.append(downloadButton(system, release, 'text-link'));
      }
    }
    for (const card of document.querySelectorAll('[data-platform]')) {
      const action = card.querySelector('[data-asset-action]');
      action.replaceChildren();
      if (!available.some(asset => matchesSystem(asset, card.dataset.platform))) { action.append(element('span', '此版本暂无该系统安装包', 'muted')); continue; }
      action.append(downloadButton(card.dataset.platform, release));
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
      for (const system of ['mac', 'windows', 'linux']) {
        if (assets(release).some(asset => matchesSystem(asset, system))) {
          const button = downloadButton(system, release, 'text-link');
          button.textContent = { mac: 'macOS', windows: 'Windows', linux: 'Linux' }[system];
          downloads.append(button);
        }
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
    if (loading) return;
    loading = true;
    if (more) more.disabled = true;
    if (picker) picker.querySelector('[data-picker-more]').disabled = true;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10000);
    try {
      const response = await fetch(`${api}?per_page=${pageSize}&page=${nextPage}`, { headers: { Accept: 'application/vnd.github+json' }, signal: controller.signal });
      if (!response.ok) throw new Error('Release list unavailable');
      const result = await response.json();
      if (!Array.isArray(result)) throw new Error('Invalid release list');
      const published = result.filter(release => release && !release.draft && !release.prerelease);
      for (const release of published) if (!versions.some(version => releaseLabel(version) === releaseLabel(release))) versions.push(release);
      hasMore = result.length === pageSize;
      if (!latest && published.length) { latest = published[0]; showLatest(latest); }
      showHistory(published, nextPage === 1);
      if (more) { more.hidden = result.length < pageSize; more.textContent = '加载更早版本'; }
      nextPage++;
      if (picker) { picker.querySelector('[data-picker-more]').textContent = '加载更早版本'; updatePickerVersions(); }
      if (!latest && result.length < pageSize) showUnavailable(false);
      else if (!latest && more) state('当前页没有正式版本，可继续加载更早版本');
    } catch {
      if (!latest) showUnavailable(true);
      else notice('更早的版本读取失败，可以重试或前往 GitHub 发布页。', `${repository}/releases`, '查看全部版本');
      if (more) { more.hidden = false; more.textContent = '重试读取版本'; }
      if (picker) { const retry = picker.querySelector('[data-picker-more]'); retry.hidden = false; retry.textContent = '重试读取版本'; }
    } finally { clearTimeout(timeout); loading = false; if (more) more.disabled = false; if (picker) picker.querySelector('[data-picker-more]').disabled = false; }
  }
  if (more) more.addEventListener('click', load);
  load();
})();
