function renderAboutSettings() {
  const panel = document.createElement('div');
  panel.className = 'panel about-panel';
  panel.innerHTML = `<h2>${t('关于 Ternest')}</h2><div class="settings-row"><div><strong>Ternest</strong><span>${t('版本信息、使用文档与更新下载')}</span></div><button type="button" class="button" data-action="about">${t('关于与更新')}</button></div>`;
  $('#preferences-error').before(panel);
  panel.insertAdjacentHTML('beforeend', `<div class="settings-row"><div><strong>${t('卸载与清理')}</strong><span>${t('清除本机资料，保留独立备份；macOS 拖到废纸篓不会清理配置')}</span></div><button type="button" class="button" data-action="uninstall-app">${t('卸载并清除本机资料')}</button></div>`);
}

let aboutSession;
async function openAbout(checkImmediately = false) {
  const information = await call('appInfo');
  closeModal?.({accepted:false});
  const root = $('#modal-root');
  const current = { information, result:null, checking:false, error:'' };
  aboutSession = current;
  const platform = information.platform === 'darwin' ? 'macOS' : information.platform === 'win32' ? 'Windows' : information.platform;
  const architecture = information.platform === 'darwin' ? information.arch === 'arm64' ? 'Apple Silicon' : information.arch === 'x64' ? 'Intel (x64)' : information.arch : information.arch;
  root.innerHTML = `<dialog class="native-dialog about-dialog" aria-labelledby="about-title"><header class="about-heading"><img src="assets/logo.svg" width="40" height="40" alt=""><div><h2 id="about-title">Ternest</h2><p>v${escape(information.version)} · ${escape(platform)} ${escape(architecture)}</p></div><button type="button" class="icon-button" data-about-close aria-label="${t('关闭')}">${icon('x')}</button></header><p>${t('SSH、文件传输与网络工具，本地加密保存连接资料')}</p><p class="about-license">MIT License · Ternest contributors</p><div class="about-links"><button type="button" class="text-button" data-product-link="website">${t('产品介绍网站')}</button><button type="button" class="text-button" data-product-link="documentation">${t('使用手册')}</button><button type="button" class="text-button" data-product-link="issues">${t('问题反馈')}</button></div><section class="about-updates"><h3>${t('软件更新')}</h3><p class="form-note">${t('手动查询公开正式版本，下载后自行安装')}</p><p data-update-status role="status"></p><div data-update-downloads></div><button class="button primary" type="button" data-check-updates>${t('检查更新')}</button></section></dialog>`;
  const dialog = root.querySelector('dialog');
  closeModal = () => { if (aboutSession === current) aboutSession = null; closeModal = null; root.replaceChildren(); };
  dialog.onclose = () => { if (aboutSession === current) closeModal?.(); };
  dialog.querySelector('[data-about-close]').onclick = () => dialog.close();
  for (const button of dialog.querySelectorAll('[data-product-link]')) button.onclick = () => call('openProductLink', {kind:button.dataset.productLink}).catch(error => toast(error.message));
  const check = dialog.querySelector('[data-check-updates]');
  check.onclick = async () => {
    if (current.checking) return;
    current.checking = true; check.disabled = true;
    const status = dialog.querySelector('[data-update-status]');
    const downloads = dialog.querySelector('[data-update-downloads]');
    downloads.replaceChildren(); status.className = ''; status.textContent = t('正在检查更新…');
    try {
      const result = await call('checkUpdates');
      if (aboutSession !== current) return;
      current.result = result;
      status.textContent = result.available ? `${t('发现新版本')} v${result.latestVersion}` : result.latestVersion ? t('当前已是最新版本') : t('暂时没有公开正式版本');
      if (result.available) {
        if (!result.downloads.length) downloads.append(Object.assign(document.createElement('p'), {className:'form-note', textContent:t('该版本暂无适合当前系统和芯片的安装包')}));
        for (const item of result.downloads) {
          const button = document.createElement('button'); button.type = 'button'; button.className = 'button';
          button.textContent = information.platform === 'win32' ? `${t('下载')} ${t(item.label)}` : t('下载适配此 Mac 的安装包');
          button.onclick = () => call('openUpdateDownload', {name:item.name}).catch(error => toast(error.message)); downloads.append(button);
        }
        const notes = document.createElement('button'); notes.type = 'button'; notes.className = 'text-button'; notes.textContent = t('查看发布说明');
        notes.onclick = () => call('openUpdateRelease').catch(error => toast(error.message)); downloads.append(notes);
      }
    } catch (error) { if (aboutSession === current) { status.className = 'form-error'; status.textContent = error.message; } }
    finally { current.checking = false; if (check.isConnected) check.disabled = false; }
  };
  dialog.showModal();
  if (checkImmediately) check.click();
}
