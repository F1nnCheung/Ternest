const { _electron: electron, expect } = require('@playwright/test');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');

async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ternest-settings-ui-'));
  const syncDirectory = path.join(root, 'sync');
  await fs.mkdir(syncDirectory);
  let app;
  const errors = [];
  const launch = async () => {
    app = await electron.launch({ executablePath: process.env.TERNEST_TEST_EXECUTABLE || undefined, args: process.env.TERNEST_TEST_EXECUTABLE ? [`--data-dir=${root}`] : [path.join(__dirname, 'electron-test.cjs')], env: { ...process.env, TERNEST_TEST_PROFILE: root }, timeout: 60000 });
    const page = await app.firstWindow(); page.on('pageerror', error => errors.push(error.message)); await page.waitForSelector('#unlock-form'); return page;
  };
  try {
    let page = await launch();
    const call = async (action, payload) => {
      const result = await page.evaluate(({ action, payload }) => window.ternest.call(action, payload), { action, payload });
      if (!result.ok) throw new Error(result.error); return result.data;
    };
    await call('create', { password: 'correct horse battery staple' });
    await page.reload();
    await expect(page.locator('.brand-name strong')).toHaveText('Ternest');
    await expect(page.locator('#language-toggle')).toHaveCount(0);
    await page.locator('[data-view=sync]').click();
    await expect(page.locator('#settings-tab')).toHaveAttribute('aria-selected', 'true');
    for (const theme of ['light', 'dark']) {
      await page.evaluate(theme => window.ternestTheme.set(theme), theme);
      for (const selector of ['#settings-tab', '[data-action=close-settings]']) {
        await page.locator(selector).hover();
        const paint = await page.locator('#settings-tab').evaluate(button => {
          const tab = button.parentElement;
          const close = tab.querySelector('.workspace-tab-close');
          return { childBackground: getComputedStyle(button).backgroundColor, wrapperBackground: getComputedStyle(tab).backgroundColor, surface: getComputedStyle(document.documentElement).getPropertyValue('--surface').trim(), underline: getComputedStyle(tab).boxShadow, sameRow: button.getBoundingClientRect().top <= close.getBoundingClientRect().top && button.getBoundingClientRect().bottom >= close.getBoundingClientRect().bottom };
        });
        expect(paint.childBackground).toBe('rgba(0, 0, 0, 0)');
        expect(paint.underline).toContain('inset');
        expect(paint.sameRow).toBe(true);
        const surfaceColor = await page.locator('#settings-tab').evaluate(button => {
          const expected = document.createElement('span'); expected.style.backgroundColor = 'var(--surface)'; button.append(expected);
          const color = getComputedStyle(expected).backgroundColor; expected.remove(); return color;
        });
        expect(paint.wrapperBackground).toBe(surfaceColor);
      }
    }
    await page.evaluate(() => window.ternestTheme.set('light'));
    const checkLayout = async () => {
      await expect(page.locator('.topbar')).toBeHidden();
      const gaps = await page.locator('#content > .panel').evaluateAll(panels => panels.slice(1).map((panel, index) => panel.getBoundingClientRect().top - panels[index].getBoundingClientRect().bottom));
      expect(gaps.length).toBeGreaterThan(0);
      for (const gap of gaps) expect(gap).toBe(20);
    };
    await checkLayout();
    const menuLabels = () => app.evaluate(({ Menu }) => Menu.getApplicationMenu().getMenuItemById('settings-menu').submenu.items.map(item => item.label));
    const openSection = async (section, selector) => {
      const id = process.platform !== 'darwin' && section === 'appearance' ? 'open-settings' : `settings-${section}`;
      await app.evaluate(({ Menu }, id) => Menu.getApplicationMenu().getMenuItemById(id).click(), id);
      await expect(page.locator('#settings-tab')).toHaveCount(1);
      await expect(page.locator('#settings-tab')).toHaveAttribute('aria-selected', 'true');
      await expect(page.locator(`${selector} h2`)).toBeFocused();
      await expect(page.locator(`${selector} h2`)).toBeInViewport();
      const positioned = await page.locator(selector).evaluate(panel => {
        const container = panel.parentElement;
        return panel.getBoundingClientRect().top <= container.getBoundingClientRect().top + parseFloat(getComputedStyle(container).paddingTop) + 1 || Math.abs(container.scrollHeight - container.clientHeight - container.scrollTop) <= 1;
      });
      expect(positioned).toBe(true);
    };
    const sections = [['appearance', '.appearance-panel'], ['sync', '.sync-panel'], ['security', '.security-panel'], ['local-terminal', '.local-terminal-panel']];
    expect(await menuLabels()).toEqual(['外观', '加密文件同步', '锁定工作台', '本机终端']);
    for (const [section, selector] of sections) {
      await page.locator('#hosts-tab').click();
      await openSection(section, selector);
    }
    for (const [section, selector] of sections.toReversed()) await openSection(section, selector);
    await app.evaluate(({ Menu }) => { Menu.getApplicationMenu().getMenuItemById('open-settings').click(); Menu.getApplicationMenu().getMenuItemById('open-settings').click(); });
    await expect(page.locator('#settings-tab')).toHaveCount(1);
    expect(await app.evaluate(({ Menu }) => Menu.getApplicationMenu().getMenuItemById('open-settings').label)).toBe(process.platform === 'darwin' ? '设置' : '外观');
    expect(await page.locator('#sync-interval option').evaluateAll(options => options.map(option => option.value))).toEqual(['1', '5', '10', '15', '30', '60']);
    expect(await page.locator('#auto-lock-minutes option').evaluateAll(options => options.map(option => option.value))).toEqual([...Array.from({ length: 30 }, (_, index) => String(index + 1)), 'never']);
    await expect(page.locator('#sync-interval')).toHaveValue('15');
    await expect(page.locator('#auto-lock-enabled')).toHaveCount(0);
    await expect(page.locator('.security-panel [data-action=lock]')).toHaveCount(0);
    await page.locator('#auto-lock-minutes').selectOption('never');
    await expect.poll(() => call('status').then(status => status.preferences.autoLockEnabled)).toBe(false);
    await page.locator('#sync-enabled').uncheck();
    await expect(page.locator('#sync-interval')).toBeDisabled();
    await app.evaluate(({ dialog }, directory) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [directory] }); }, syncDirectory);
    await page.getByRole('button', { name: '选择文件夹', exact: true }).click();
    await call('save', { type: 'snippet', value: { name: 'local-only', command: 'pwd' } });
    expect(await fs.readdir(syncDirectory)).toEqual([]);
    await page.locator('#sync-enabled').check();
    await expect(page.locator('#sync-interval')).toBeEnabled();
    await page.locator('#sync-interval').selectOption('5');
    await expect.poll(() => call('status').then(status => status.preferences.syncIntervalSeconds)).toBe(300);
    await app.evaluate(() => { global.settingsClock = Date.now; Date.now = () => global.settingsClock() + 301000; });
    await expect.poll(() => fs.readdir(syncDirectory).then(names => names.length), { timeout: 12000 }).toBe(1);
    await app.evaluate(() => { Date.now = global.settingsClock; });
    await page.locator('#sync-enabled').uncheck();
    await expect(page.locator('#sync-interval')).toBeDisabled();
    const syncFile = path.join(syncDirectory, (await fs.readdir(syncDirectory))[0]);
    const before = await fs.readFile(syncFile, 'utf8');
    await call('save', { type: 'snippet', value: { name: 'paused', command: 'whoami' } });
    await call('sync');
    expect(await fs.readFile(syncFile, 'utf8')).toBe(before);
    await expect(page.locator('#auto-lock-minutes')).toHaveValue('never');
    await expect(page.locator('#auto-lock-minutes')).toBeEnabled();
    await app.evaluate(() => { Date.now = () => global.settingsClock() + 3600000; });
    await page.waitForTimeout(1500);
    await expect(page.locator('#settings-tab')).toBeVisible();
    await expect(page.locator('#unlock-form')).toHaveCount(0);
    await app.evaluate(() => { Date.now = global.settingsClock; });
    await page.locator('#auto-lock-minutes').selectOption('1');
    await expect.poll(() => call('status').then(status => status.preferences.autoLockMinutes)).toBe(1);
    await expect.poll(() => call('status').then(status => status.preferences.autoLockEnabled)).toBe(true);
    await page.evaluate(() => { lastActivityNotice = Infinity; window.ternest.activity(); });
    await call('status');
    await app.evaluate(() => { Date.now = () => global.settingsClock() + 61000; });
    await expect(page.locator('#unlock-form')).toBeVisible({ timeout: 12000 });
    await app.evaluate(() => { Date.now = global.settingsClock; });
    await page.evaluate(() => { lastActivityNotice = 0; });
    expect((await page.evaluate(() => window.ternest.call('preferences', { autoLockEnabled: false }))).ok).toBe(false);
    await app.evaluate(({ Menu }) => Menu.getApplicationMenu().getMenuItemById('settings-local-terminal').click());
    await expect(page.locator('.appearance-panel')).toBeVisible();
    await expect(page.locator('.local-terminal-panel')).toHaveCount(0);
    await checkLayout();
    await page.getByRole('button', { name: '解锁保险库', exact: true }).click();
    await expect(page.locator('#unlock-form')).toBeVisible();
    await page.locator('#vault-password').fill('correct horse battery staple');
    await page.locator('#unlock-form [type=submit]').click();
    await expect(page.locator('#settings-tab')).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('.local-terminal-panel h2')).toBeFocused();
    await expect(page.locator('.local-terminal-panel h2')).toBeInViewport();
    await page.locator('#language-preference').selectOption('en');
    await expect(page.locator('#settings-tab')).toHaveText('Settings');
    await checkLayout();
    await expect.poll(menuLabels).toEqual(['Appearance', 'Encrypted folder sync', 'Lock workspace', 'Local terminal']);
    for (const [section, selector] of sections) await openSection(section, selector);
    await expect(page.getByRole('switch', { name: 'Enable sync', exact: true })).toBeVisible();
    await expect(page.getByLabel('Auto-lock timeout', { exact: true })).toBeVisible();
    await expect(page.locator('#auto-lock-minutes option').last()).toHaveText('Never');
    expect(await app.evaluate(({ Menu }) => Menu.getApplicationMenu().getMenuItemById('open-settings').label)).toBe(process.platform === 'darwin' ? 'Settings' : 'Appearance');
    await page.locator('#hosts-tab').click();
    await expect(page.locator('#settings-tab')).toHaveAttribute('aria-selected', 'false');
    await page.locator('#settings-tab').click();
    await expect(page.locator('#sync-enabled')).not.toBeChecked();
    await page.locator('#auto-lock-minutes').selectOption('30');
    await expect.poll(() => call('status').then(status => status.preferences.autoLockMinutes)).toBe(30);
    await page.locator('#auto-lock-minutes').selectOption('never');
    await expect.poll(() => call('status').then(status => status.preferences.autoLockEnabled)).toBe(false);
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(900, 740));
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await checkLayout();
    await page.locator('[data-action=close-settings]').click();
    await expect(page.locator('#settings-tab')).toHaveCount(0);
    await openSection('security', '.security-panel');
    await fs.mkdir(path.join(__dirname, '../artifacts'), { recursive: true });
    await page.screenshot({ path: path.join(__dirname, '../artifacts/settings.png'), scale: 'css' });
    await page.locator('.security-panel').scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(__dirname, '../artifacts/settings-lock.png'), scale: 'css' });
    await page.locator('[data-action=close-settings]').click();
    await expect(page.locator('#settings-tab')).toHaveCount(0);
    await app.close(); app = null;
    page = await launch();
    await page.locator('#vault-password').fill('correct horse battery staple');
    await page.locator('#unlock-form [type=submit]').click();
    await expect(page.locator('#unlock-form')).toHaveCount(0);
    await app.evaluate(({ Menu }) => Menu.getApplicationMenu().getMenuItemById('open-settings').click());
    await expect(page.locator('#sync-enabled')).not.toBeChecked();
    await expect(page.locator('#sync-interval')).toHaveValue('5');
    await expect(page.locator('#auto-lock-minutes')).toHaveValue('never');
    expect((await call('status')).preferences.autoLockMinutes).toBe(30);
    await expect(page.locator('#language-preference')).toHaveValue('en');
    expect(errors).toEqual([]);
    console.log(JSON.stringify({ result: 'passed', checks: ['native settings module menus navigate, scroll and focus in Chinese and English', 'locked menu requests resume at the selected module after unlock', 'hidden settings title bar and 20px panel gaps in Chinese, English and a narrow window', 'exact minute dropdown choices', 'single auto-lock setting with Never and no settings-page lock button', 'Ternest branding and Settings menu without ellipsis', 'single settings tab, switching and closing', 'language only in settings', 'sync switch suppresses folder, save and manual sync writes', 'five-minute timer publishes encrypted file with simulated clock', 'Never disables idle locking and one minute enables it', 'locked settings mutation denied', 'unlock restores settings tab', 'minute choices and Never persist across restart'] }, null, 2));
  } finally { if (app) await app.close(); await fs.rm(root, { recursive: true, force: true }); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
