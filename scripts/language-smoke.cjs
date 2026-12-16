const { _electron: electron, expect } = require('@playwright/test');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');

async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ternest-language-'));
  const entry = path.join(root, 'entry.cjs');
  const profile = path.join(root, 'profile');
  let app;
  const errors = [];
  const checks = [];
  try {
    // Simulate OS language APIs; run the real main process, preload and UI.
    await fs.writeFile(entry, `const { app } = require('electron');
app.getPreferredSystemLanguages = () => [process.env.TERNEST_TEST_LOCALE];
app.getLocale = () => process.env.TERNEST_TEST_LOCALE;
require(${JSON.stringify(path.join(__dirname, 'electron-test.cjs'))});\n`);
    async function launch(locale, expected) {
      const env = { ...process.env, TERNEST_TEST_PROFILE: profile, TERNEST_TEST_LOCALE: locale };
      for (const name of ['LC_ALL', 'LC_MESSAGES', 'LANG']) delete env[name];
      app = await electron.launch({ args: [entry], env, timeout: 60000 });
      const page = await app.firstWindow();
      page.on('pageerror', error => errors.push(error.message));
      await page.waitForSelector('#content > *');
      await expect(page.locator('html')).toHaveAttribute('lang', expected);
      await expect(page.locator('#hosts-tab')).toHaveText(expected === 'en' ? 'All hosts' : '全部主机');
      await expect.poll(() => app.evaluate(({ Menu }) => Menu.getApplicationMenu().getMenuItemById('settings-menu').label)).toBe(expected === 'en' ? 'Settings' : '设置');
      return page;
    }
    async function close() { await app.close(); app = null; }
    let page = await launch('fr-FR', 'en');
    expect(await page.evaluate(() => localStorage.getItem('ternest-language'))).toBe(null);
    // Audit visible first-launch text for untranslated Chinese.
    expect(await page.locator('body').innerText()).not.toMatch(/\p{Script=Han}/u);
    await app.evaluate(({ Menu }) => Menu.getApplicationMenu().getMenuItemById(process.platform === 'darwin' ? 'settings-appearance' : 'open-settings').click());
    await expect(page.locator('#language-preference')).toHaveValue('en');
    await expect(page.locator('.appearance-panel')).toContainText('Appearance');
    // Chinese is intentionally available as a language option.
    const untranslated = await page.locator('#content').evaluate(node => {
      const copy = node.cloneNode(true);
      copy.querySelectorAll('#language-preference option').forEach(option => option.remove());
      return copy.textContent.match(/[^\n]*\p{Script=Han}[^\n]*/gu) || [];
    });
    expect(untranslated).toEqual([]);
    checks.push('French OS locale defaults to English in host page, settings and native menu');
    await close();
    page = await launch('zh-TW', 'zh-CN');
    expect(await page.evaluate(() => localStorage.getItem('ternest-language'))).toBe(null);
    await page.evaluate(() => window.ternestI18n.set('zh-CN'));
    await close();
    page = await launch('en-US', 'zh-CN');
    checks.push('Chinese OS locale defaults to Chinese; explicit same-language selection survives OS changes');
    await page.evaluate(() => window.ternestI18n.set('en'));
    await expect(page.locator('#hosts-tab')).toHaveText('All hosts');
    await close();
    page = await launch('zh-CN', 'en');
    checks.push('Manual English preference survives restart in a Chinese OS locale');
    await page.evaluate(() => localStorage.setItem('ternest-language', 'invalid'));
    await close();
    page = await launch('ja-JP', 'en');
    checks.push('Invalid stored preference falls back to English for a Japanese OS locale');
    expect(errors).toEqual([]);
    console.log(JSON.stringify({ result: 'passed', checks, limitation: 'System locale APIs are simulated; Electron startup, preload, UI and menus run on the current host. No installers or Linux/Windows hardware are tested.' }, null, 2));
  } finally {
    if (app) await app.close();
    await fs.rm(root, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
