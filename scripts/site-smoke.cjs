const { _electron: electron, expect } = require('@playwright/test');
const fs = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');
const os = require('node:os');
const { execFileSync } = require('node:child_process');

async function main() {
  execFileSync(process.execPath, [path.join(__dirname, 'build-site.cjs')], { stdio: 'inherit' });
  const output = path.resolve(__dirname, '../artifacts/site');
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ternest-site-'));
  const screenshots = path.resolve(__dirname, '../artifacts/site-review');
  await fs.mkdir(screenshots, { recursive: true });
  const mime = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.txt': 'text/plain; charset=utf-8' };
  const server = http.createServer(async (request, response) => {
    try {
      const pathname = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
      const filename = path.resolve(output, `.${pathname.endsWith('/') ? `${pathname}index.html` : pathname}`);
      if (!filename.startsWith(output + path.sep)) throw new Error('Outside site');
      response.setHeader('Content-Type', mime[path.extname(filename)] || 'text/plain');
      response.end(await fs.readFile(filename));
    } catch { response.statusCode = 404; response.end('Not found'); }
  });
  let app;
  try {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    app = await electron.launch({ args: [path.join(__dirname, 'electron-test.cjs')], env: { ...process.env, TERNEST_TEST_PROFILE: root }, timeout: 60000 });
    const page = await app.firstWindow();
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.removeAllListeners('will-navigate'));
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    let mode = 'empty';
    const repository = 'https://github.com/F1nnCheung/Ternest';
    function asset(name, tag = 'v1.0.0') { return { name, size: 120 * 1024 * 1024, browser_download_url: `${repository}/releases/download/${tag}/${encodeURIComponent(name)}` }; }
    function release(tag, assets = []) { return { tag_name: tag, name: tag, published_at: '2026-12-03T03:00:00Z', html_url: `${repository}/releases/tag/${tag}`, assets }; }
    const current = release('v1.0.0', [asset('Ternest-1.0.0-macOS-x64.dmg'), asset('Ternest-1.0.0-Windows-x64-Setup.exe'), asset('Ternest-1.0.0-Windows-x64-Portable.exe'), asset('Ternest-1.0.0-macOS-arm64.dmg'), asset('Ternest-1.0.0-Linux-x64.AppImage'), asset('Ternest-1.0.0-Linux-x64.deb'), { name: 'unsafe.exe', browser_download_url: 'https://untrusted.example/unsafe.exe' }]);
    await page.route('https://api.github.com/repos/F1nnCheung/Ternest/releases?**', async route => {
      const pageNumber = Number(new URL(route.request().url()).searchParams.get('page'));
      if (mode === 'error') return route.fulfill({ status: 503, body: '{}' });
      const body = mode === 'empty' ? [] : pageNumber === 1 ? [current, ...Array.from({ length: 19 }, (_, index) => release(`v0.10.${19 - index}`))] : [release('v0.9.0', [asset('Ternest-0.9.0-arm64.dmg', 'v0.9.0')])];
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    });
    async function viewport(width, height = 1000) {
      await app.evaluate(({ BrowserWindow }, size) => { const window = BrowserWindow.getAllWindows()[0]; window.setMinimumSize(320, 480); window.setContentSize(size.width, size.height); }, { width, height });
      await expect.poll(() => page.evaluate(() => innerWidth)).toBe(width);
    }
    async function noOverflow() { expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true); }
    async function linksResolve() {
      const links = await page.locator('a[href], img[src], link[href], script[src]').evaluateAll(nodes => nodes.map(node => node.href || node.src).filter(Boolean));
      for (const value of links) {
        const url = new URL(value);
        if (url.origin !== base) continue;
        const filename = path.join(output, url.pathname === '/' ? 'index.html' : url.pathname);
        await fs.access(filename);
        if (url.hash && url.pathname === new URL(page.url()).pathname) expect(await page.locator(url.hash).count()).toBe(1);
      }
    }
    await viewport(1440);
    await page.goto(base);
    await expect(page.locator('[data-release-state]')).toHaveText('尚未发布公开安装包');
    await expect(page.locator('.product-view img')).toBeVisible();
    expect(await fs.readFile(path.join(output, 'assets/mark.svg'), 'utf8')).toBe(await fs.readFile(path.resolve(__dirname, '../ui/assets/logo.svg'), 'utf8'));
    expect(await page.locator('.product-view img').evaluate(image => image.complete && image.naturalWidth > 0)).toBe(true);
    for (const preview of await page.locator('.feature-preview img').all()) {
      await preview.scrollIntoViewIfNeeded();
      await expect.poll(() => preview.evaluate(image => image.complete && image.naturalWidth > 0)).toBe(true);
    }
    await page.locator('.site-header').scrollIntoViewIfNeeded();
    await noOverflow(); await linksResolve();
    await page.screenshot({ path: path.join(screenshots, 'home-desktop.png'), fullPage: true, scale: 'css' });
    await viewport(390, 844); await noOverflow();
    await page.screenshot({ path: path.join(screenshots, 'home-mobile.png'), fullPage: true, scale: 'css' });
    await page.goto(`${base}/downloads.html`);
    await expect(page.locator('[data-release-history]')).toContainText('目前没有公开的正式版本');
    await noOverflow(); await linksResolve();
    await expect(page.locator('.platform-download')).toHaveCount(3);
    await viewport(1440); await noOverflow();
    mode = 'published'; await page.reload();
    await expect(page.locator('#latest-title')).toHaveText('最新版本 v1.0.0');
    await expect(page.locator('.platform-download')).toHaveCount(3);
    const macButton = page.locator('[data-platform=mac] button');
    const windowsButton = page.locator('[data-platform=windows] button');
    const linuxButton = page.locator('[data-platform=linux] button');
    await expect(macButton).toHaveText('下载 macOS 版');
    await expect(windowsButton).toHaveText('下载 Windows 版');
    await expect(linuxButton).toHaveText('下载 Linux 版');
    const buttons = await page.locator('.platform-download button').evaluateAll(nodes => nodes.map(node => { const rect = node.getBoundingClientRect(); return {top:rect.top,height:rect.height}; }));
    expect(buttons[0].top).toBe(buttons[1].top);
    expect(buttons[0].height).toBe(buttons[1].height);
    await page.screenshot({ path: path.join(screenshots, 'downloads-desktop.png'), fullPage: true, scale: 'css' });
    await macButton.click();
    const picker = page.locator('.download-picker');
    const confirmation = picker.locator('[data-confirm-download]');
    await expect(picker).toBeVisible();
    await expect(picker.locator('h2')).toHaveText('下载 macOS 版');
    await expect(page.locator('#download-version')).toHaveValue('v1.0.0');
    await expect(picker.locator('input[value=mac-arm]')).toBeChecked();
    await expect(confirmation).toHaveAttribute('href', current.assets[3].browser_download_url);
    await picker.getByLabel('Intel', { exact: false }).check();
    await expect(confirmation).toHaveAttribute('href', current.assets[0].browser_download_url);
    await expect(picker.locator('[data-package-file]')).toHaveText(current.assets[0].name);
    await expect(picker.locator('[data-picker-notes]')).toHaveAttribute('href', current.html_url);
    await page.locator('#download-version').selectOption('v0.10.19');
    await expect(confirmation).toBeHidden();
    await expect(confirmation).not.toHaveAttribute('href');
    await expect(picker.locator('input:disabled')).toHaveCount(2);
    await expect(picker.locator('[data-package-file]')).toContainText('请选择其他版本');
    await page.locator('#download-version').selectOption('v1.0.0');
    await expect(confirmation).toHaveAttribute('href', current.assets[3].browser_download_url);
    await page.keyboard.press('Escape');
    await expect(picker).not.toBeVisible();
    await expect(macButton).toBeFocused();
    await windowsButton.press('Enter');
    await expect(picker.locator('h2')).toHaveText('下载 Windows 版');
    await expect(picker.locator('input[value=setup]')).toBeChecked();
    await expect(confirmation).toHaveAttribute('href', current.assets[1].browser_download_url);
    await picker.locator('input[value=setup]').press('ArrowRight');
    await expect(picker.locator('input[value=portable]')).toBeChecked();
    await expect(confirmation).toHaveAttribute('href', current.assets[2].browser_download_url);
    await page.keyboard.press('Tab');
    await expect(picker.locator('[data-picker-more]')).toBeFocused();
    await page.screenshot({ path: path.join(screenshots, 'download-picker-desktop.png'), scale: 'css' });
    await picker.getByRole('button', { name: '关闭下载选择' }).click();
    await expect(windowsButton).toBeFocused();
    await linuxButton.click();
    await expect(picker.locator('h2')).toHaveText('下载 Linux 版');
    await expect(picker.locator('input[value=appimage]')).toBeChecked();
    await expect(confirmation).toHaveAttribute('href', current.assets[4].browser_download_url);
    await picker.getByLabel('Debian 安装包', { exact: false }).check();
    await expect(confirmation).toHaveAttribute('href', current.assets[5].browser_download_url);
    await page.locator('#download-version').selectOption('v0.10.19');
    await expect(confirmation).toBeHidden();
    await expect(confirmation).not.toHaveAttribute('href');
    await page.keyboard.press('Escape');
    await expect(page.locator('a[href*="untrusted.example"]')).toHaveCount(0);
    await expect(page.locator('.release-row')).toHaveCount(20);
    await macButton.click();
    mode = 'error';
    await picker.locator('[data-picker-more]').click();
    await expect(picker.locator('[data-picker-more]')).toHaveText('重试读取版本');
    await expect(confirmation).toHaveAttribute('href', current.assets[3].browser_download_url);
    mode = 'published';
    await picker.locator('[data-picker-more]').click();
    await expect(page.locator('.release-row')).toHaveCount(21);
    await expect(page.locator('#download-version option')).toHaveCount(21);
    await page.locator('#download-version').selectOption('v0.9.0');
    await expect(picker.locator('input[value=mac-intel]')).toBeDisabled();
    await expect(picker.locator('input[value=mac-arm]')).toBeChecked();
    await expect(confirmation).toHaveAttribute('href', `${repository}/releases/download/v0.9.0/Ternest-0.9.0-arm64.dmg`);
    await expect(page.locator('[data-more-releases]')).toBeHidden();
    await expect(picker.locator('[data-picker-more]')).toBeHidden();
    await page.keyboard.press('Escape');
    await page.locator('.release-row').last().getByRole('button', { name: 'macOS', exact: true }).click();
    await expect(page.locator('#download-version')).toHaveValue('v0.9.0');
    await viewport(390, 844); await noOverflow();
    expect(await picker.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
    await page.screenshot({ path: path.join(screenshots, 'download-picker-mobile.png'), scale: 'css' });
    await page.keyboard.press('Escape');
    await page.locator('#latest').scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(screenshots, 'downloads-mobile.png'), fullPage: true, scale: 'css' });
    await page.goto(base);
    await expect(page.locator('[data-latest-link]')).toContainText('v1.0.0');
    await expect(page.locator('[data-quick-downloads] button')).toHaveCount(3);
    await page.locator('[data-quick-downloads]').getByRole('button', { name: '下载 macOS 版' }).click();
    await expect(page.locator('.download-picker')).toBeVisible();
    await expect(page.locator('[data-confirm-download]')).toHaveAttribute('href', current.assets[3].browser_download_url);
    await page.keyboard.press('Escape');
    mode = 'error'; await page.goto(`${base}/downloads.html`);
    await expect(page.locator('[data-release-state]')).toHaveText('暂时无法读取公开版本');
    await expect(page.locator('[data-release-notice] a')).toHaveAttribute('href', `${repository}/releases`);
    await expect(page.locator('[data-more-releases]')).toHaveText('重试读取版本');
    mode = 'empty'; await page.locator('[data-more-releases]').click();
    await expect(page.locator('[data-release-state]')).toHaveText('尚未发布公开安装包');
    await page.goto(base);
    await expect(page.locator('[data-release-state]')).toHaveText('尚未发布公开安装包');
    await page.keyboard.press('Tab');
    await expect(page.locator('.skip-link')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.locator('#main')).toBeFocused();
    await page.getByRole('navigation', { name: '主导航', exact: true }).getByRole('link', { name: '手册', exact: true }).click();
    await expect(page.locator('h1')).toHaveText('帮助中心');
    await expect(page.locator('.help-mobile-nav')).toBeVisible();
    await page.locator('.help-mobile-nav summary').click();
    await page.getByRole('navigation', { name: '移动版手册章节', exact: true }).getByRole('link', { name: '终端与文件传输', exact: true }).click();
    await expect(page.locator('h1')).toHaveText('终端与文件传输');
    const helpNames = (await fs.readdir(path.join(output, 'help'))).filter(name => name.endsWith('.html'));
    expect(helpNames).toHaveLength(9);
    for (const width of [1440, 390]) {
      await viewport(width, width === 390 ? 844 : 1000);
      for (const filename of helpNames) {
        await page.goto(`${base}/help/${filename}`);
        await expect(page.locator('h1')).toHaveCount(1);
        await expect(page.locator('.help-article')).toBeVisible();
        await noOverflow(); await linksResolve();
        await expect(page.locator('a[href$=".md"], a[href*="github.com/F1nnCheung/Ternest/tree/"]')).toHaveCount(0);
        if (width === 1440) await expect(page.getByRole('navigation', { name: '手册章节', exact: true }).locator('[aria-current=page]')).toHaveCount(1);
        else await expect(page.locator('.help-mobile-nav')).toBeVisible();
        for (const image of await page.locator('.help-figure img').all()) {
          await image.scrollIntoViewIfNeeded();
          await expect.poll(() => image.evaluate(node => node.complete && node.naturalWidth > 0)).toBe(true);
        }
        if (filename === 'files.html') await page.screenshot({ path: path.join(screenshots, `help-files-${width}.png`), fullPage: true, scale: 'css' });
      }
    }
    expect(errors).toEqual([]);
    console.log(JSON.stringify({ result: 'passed', checks: ['three system cards with aligned actions', 'macOS chip, Windows installer/portable and Linux AppImage/deb choices in one modal', 'version changes clear stale download URLs and disable missing packages', 'keyboard selection, Escape and focus restoration', 'desktop and mobile dialog layouts', 'homepage and historical downloads use the same picker', 'paginated versions load and retry inside the dialog', 'local links and screenshot load', 'honest empty release state', 'unsafe download URL rejection', 'network failure and retry', 'keyboard skip link', 'nine Markdown help pages render as HTML with working local chapter links and demonstration images', 'desktop sidebar, mobile chapter menu and no Markdown/GitHub directory redirects'], screenshots, limitation: 'Release responses are fixtures; no artifacts are uploaded or downloaded' }, null, 2));
  } finally {
    if (app) await app.close();
    await new Promise(resolve => server.close(resolve));
    await fs.rm(root, { recursive: true, force: true });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
