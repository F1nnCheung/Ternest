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
      const filename = path.resolve(output, `.${pathname === '/' ? '/index.html' : pathname}`);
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
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    let mode = 'empty';
    const repository = 'https://github.com/F1nnCheung/Ternest';
    function asset(name, tag = 'v0.11.8') { return { name, size: 120 * 1024 * 1024, browser_download_url: `${repository}/releases/download/${tag}/${encodeURIComponent(name)}` }; }
    function release(tag, assets = []) { return { tag_name: tag, name: tag, published_at: '2026-12-03T03:00:00Z', html_url: `${repository}/releases/tag/${tag}`, assets }; }
    const current = release('v0.11.8', [asset('Ternest-0.11.8-macOS-x64.dmg'), asset('Ternest-0.11.8-Windows-x64-Setup.exe'), asset('Ternest-0.11.8-Windows-x64-Portable.exe'), { name: 'unsafe.exe', browser_download_url: 'https://untrusted.example/unsafe.exe' }]);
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
    await noOverflow(); await linksResolve();
    await page.screenshot({ path: path.join(screenshots, 'home-desktop.png'), fullPage: true, scale: 'css' });
    await viewport(390, 844); await noOverflow();
    await page.screenshot({ path: path.join(screenshots, 'home-mobile.png'), fullPage: true, scale: 'css' });
    await page.goto(`${base}/downloads.html`);
    await expect(page.locator('[data-release-history]')).toContainText('目前没有公开的正式版本');
    await noOverflow(); await linksResolve();
    await page.screenshot({ path: path.join(screenshots, 'downloads-mobile.png'), fullPage: true, scale: 'css' });
    await viewport(1440); await noOverflow();
    await page.screenshot({ path: path.join(screenshots, 'downloads-desktop.png'), fullPage: true, scale: 'css' });
    mode = 'published'; await page.reload();
    await expect(page.locator('#latest-title')).toHaveText('最新版本 v0.11.8');
    await expect(page.locator('[data-platform=mac-intel] a')).toHaveAttribute('href', current.assets[0].browser_download_url);
    await expect(page.locator('[data-platform=mac-arm]')).toContainText('此版本暂无该平台安装包');
    await expect(page.locator('[data-platform=windows] a.button')).toHaveText('下载安装版');
    await expect(page.locator('[data-platform=windows] a.text-link')).toHaveText('下载免安装版');
    await expect(page.locator('a[href*="untrusted.example"]')).toHaveCount(0);
    await expect(page.locator('.release-row')).toHaveCount(20);
    await page.locator('[data-more-releases]').click();
    await expect(page.locator('.release-row')).toHaveCount(21);
    await expect(page.locator('.release-row').last().locator('.release-assets a')).toHaveText('macOS Apple Silicon120.0 MB');
    await expect(page.locator('[data-more-releases]')).toBeHidden();
    await viewport(390, 844); await noOverflow();
    await page.goto(base);
    await expect(page.locator('[data-latest-link]')).toContainText('v0.11.8');
    await expect(page.locator('[data-quick-downloads] a')).toHaveCount(2);
    await expect(page.locator('[data-quick-downloads] a').first()).toHaveAttribute('href', current.assets[0].browser_download_url);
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
    expect(errors).toEqual([]);
    console.log(JSON.stringify({ result: 'passed', checks: ['desktop and mobile layouts', 'local links and screenshot load', 'honest empty release state', 'latest release asset links and missing architecture', 'Windows installer and portable options', 'paginated historical releases', 'unsafe download URL rejection', 'network failure and retry', 'keyboard skip link'], screenshots, limitation: 'Release responses are fixtures; no artifacts are uploaded or downloaded' }, null, 2));
  } finally {
    if (app) await app.close();
    await new Promise(resolve => server.close(resolve));
    await fs.rm(root, { recursive: true, force: true });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
