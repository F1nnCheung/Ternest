const { _electron: electron, expect } = require('@playwright/test');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { Vault } = require('../lib/vault.cjs');
const { checkPasswordField } = require('./helpers/password-field.cjs');

async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ternest-ui-review-'));
  const output = path.join(__dirname, '../artifacts/ui-review');
  await fs.mkdir(output, { recursive: true });
  const errors = [];
  let app;
  try {
    app = await electron.launch({ executablePath: process.env.TERNEST_TEST_EXECUTABLE || undefined, args: process.env.TERNEST_TEST_EXECUTABLE ? [`--data-dir=${root}`] : [path.join(__dirname, 'electron-test.cjs')], env: { ...process.env, TERNEST_TEST_PROFILE: root }, timeout: 60000 });
    const page = await app.firstWindow();
    page.on('pageerror', error => errors.push(error.message));
    await page.waitForSelector('#content > *');
    await expect(page.locator('.brand-mark')).toHaveAttribute('src', 'assets/logo.svg');
    expect(await page.locator('.brand-mark').evaluate(image => image.complete && image.naturalWidth > 0)).toBe(true);
    async function capture(name) {
      await page.screenshot({ path: path.join(output, `${name}.png`), scale: 'css' });
    }
    async function call(action, payload) {
      const result = await page.evaluate(({ action, payload }) => window.ternest.call(action, payload), { action, payload });
      if (!result.ok) throw new Error(result.error);
      return result.data;
    }
    async function checkOverflow() {
      const result = await page.evaluate(() => ({ viewport: window.innerWidth, document: document.documentElement.scrollWidth, app: document.querySelector('#app').getBoundingClientRect().width }));
      if (result.document > result.viewport || result.app > result.viewport + 1) throw new Error(`Page overflow: ${JSON.stringify(result)}`);
    }
    async function checkStar(control, active) {
      await expect(control).toHaveAttribute('aria-pressed', String(active));
      const paint = await control.locator('.icon').evaluate(element => ({ fill: getComputedStyle(element).fill, color: getComputedStyle(element).color }));
      expect(paint.fill).toBe(active ? paint.color : 'none');
      if (active) expect(paint.color).toMatch(/^rgb\((204, 138, 8|239, 188, 66)\)$/);
    }
    async function savedHost(id) {
      const vault = new Vault(path.join(root, 'vault'));
      try { await vault.unlock('correct horse battery staple'); return structuredClone(vault.find(id, 'host').value); }
      finally { vault.lock(); }
    }
    await page.locator('[data-view=sync]').click();
    await page.locator('#workspace-lock-enabled').click();
    await checkPasswordField(page, '#vault-security-newPassword');
    await checkPasswordField(page, '#vault-security-confirmation');
    await capture('vault');
    await expect(page.locator('#vault-security-newPassword')).toHaveAttribute('minlength', '6');
    await page.locator('#vault-security-newPassword').fill('short');
    expect(await page.locator('#vault-security-newPassword').evaluate(element => element.validity.tooShort)).toBe(true);
    await page.locator('#vault-security-newPassword').fill('Ab3!x9');
    expect(await page.locator('#vault-security-newPassword').evaluate(element => element.checkValidity())).toBe(true);
    await page.getByRole('button', { name: '取消', exact: true }).click();
    await call('create', { password: 'correct horse battery staple', question: '我第一所学校的名称是什么？', answer: 'isolated-test-answer' });
    const fixtures = [
      { name: '应用服务 · 生产', address: 'app-01.example.com', username: 'deploy', group: '生产环境', notes: '应用发布与服务管理\n变更前请确认备份', favorite: true },
      { name: '数据库 · 只读', address: 'db-01.example.com', username: 'analyst', group: '生产环境', notes: '只读数据查询', favorite: true },
      { name: '预发布服务器', address: 'staging.example.com', username: 'deploy', group: '测试环境' },
      { name: '开发工作机', address: 'dev.example.com', username: 'developer', group: '开发环境', auth: 'password', password: 'favorite-password-fixture' },
      { name: '备份归档 <测试>', address: 'backup.example.com', username: 'backup', group: '基础设施' },
      { name: '较长名称的开发与持续集成服务器用于检查截断和布局', address: 'continuous-integration-long-hostname.example.com', username: 'integration-user', group: '测试环境' }
    ];
    for (const value of fixtures) await call('save', { type: 'host', value: { auth: 'agent', port: 22, ...value } });
    await page.reload();
    await expect(page.locator('.host-row')).toHaveCount(fixtures.length);
    for (const language of ['en', 'zh-CN']) {
      await page.evaluate(language => window.ternestI18n.set(language), language);
      await page.locator('.host-row').filter({ hasText: fixtures[3].name }).locator('.host-label').click();
      for (const theme of ['light', 'dark']) {
        await page.evaluate(theme => window.ternestTheme.set(theme), theme);
        const rows = await page.locator('.host-facts > div').evaluateAll(rows => rows.map(row => {
          const label = row.querySelector('dt'); const value = row.querySelector('dd');
          return { gap: value.getBoundingClientRect().left - label.getBoundingClientRect().right, fits: label.scrollWidth <= label.clientWidth && value.scrollWidth <= value.clientWidth };
        }));
        if (await page.locator('.host-inspector').isVisible()) expect(rows.every(row => row.gap >= 8 && row.fits)).toBe(true);
        else expect(await page.evaluate(() => innerWidth <= 1040)).toBe(true);
        await capture(`host-password-details-${language}-${theme}`);
      }
    }
    await page.evaluate(() => window.ternestTheme.set('light'));
    await expect(page.locator('.host-name .host-favorite')).toHaveCount(fixtures.length);
    await expect(page.locator('.host-favorite[aria-pressed=false]')).toHaveCount(4);
    await expect(page.locator('.host-favorite[aria-pressed=true]')).toHaveCount(2);
    await checkStar(page.locator('#favorite-filter'), false);
    const host = (await call('status')).records.find(item => item.type === 'host' && item.value.name === fixtures[3].name);
    const original = await savedHost(host.id);
    const star = page.locator(`.host-favorite[data-id="${host.id}"]`);
    await checkStar(star, false);
    await expect(star).toHaveAttribute('aria-label', '加入收藏');
    const selectedName = await page.locator('.inspector-title').textContent();
    await star.focus();
    await expect(page.locator('#button-tooltip')).toBeVisible();
    await expect(page.locator('#button-tooltip')).toHaveText('加入收藏');
    await star.click();
    await expect(star).toBeEnabled();
    await checkStar(star, true);
    await expect(star).toHaveAttribute('aria-label', '取消收藏');
    await star.focus();
    await expect(page.locator('#button-tooltip')).toBeVisible();
    await expect(page.locator('#button-tooltip')).toHaveText('取消收藏');
    await expect(page.locator('.inspector-title')).toHaveText(selectedName);
    expect(await savedHost(host.id)).toEqual({ ...original, favorite: true });
    await expect(star).toBeFocused();
    await star.press('Enter');
    await expect(star).toBeEnabled();
    await checkStar(star, false);
    await star.press('Space');
    await expect(star).toBeEnabled();
    await checkStar(star, true);
    await page.reload();
    await checkStar(star, true);
    expect(await savedHost(host.id)).toEqual({ ...original, favorite: true });
    await capture('hosts-stars');
    await page.evaluate(() => window.ternestTheme.set('dark'));
    await checkStar(star, true);
    await capture('hosts-stars-dark');
    await page.evaluate(() => window.ternestTheme.set('light'));
    await star.click();
    await expect(star).toBeEnabled();
    await checkStar(star, false);
    expect(await savedHost(host.id)).toEqual(original);
    expect((await page.evaluate(id => window.ternest.call('favoriteHost', { id, favorite: 'true' }), host.id)).ok).toBe(false);
    const rowHeights = await page.locator('.host-row').evaluateAll(rows => rows.map(row => row.getBoundingClientRect().height));
    if (rowHeights.some(height => height !== 64)) throw new Error(`Inconsistent host row heights: ${rowHeights.join(', ')}`);
    const visibleNames = await page.locator('.host-name').allTextContents();
    await expect(page.locator('.topbar')).toHaveCSS('height', '64px');
    await page.locator('.host-row').nth(1).locator('.host-label').click();
    await expect(page.locator('.inspector-title')).toHaveText(visibleNames[1]);
    await page.locator('.host-row').nth(1).focus();
    await page.keyboard.press('ArrowDown');
    await expect(page.locator('.inspector-title')).toHaveText(visibleNames[2]);
    await page.keyboard.press('/');
    await expect(page.locator('#search')).toBeFocused();
    await page.locator('#search').fill('只读');
    await expect(page.locator('.host-row')).toHaveCount(1);
    await page.keyboard.press('Escape');
    await expect(page.locator('.host-row')).toHaveCount(fixtures.length);
    await page.locator('#group-filter').selectOption({ label: '生产环境' });
    await expect(page.locator('.host-row')).toHaveCount(2);
    await page.locator('#group-filter').selectOption('');
    await page.locator('.host-row').filter({ hasText: fixtures[0].name }).locator('.host-label').click();
    await checkOverflow();
    await capture('hosts');
    await expect(page.locator('#nav [data-view="favorites"]')).toHaveCount(0);
    await page.locator('#favorite-filter').click();
    await expect(page.locator('#favorite-filter')).toHaveAttribute('aria-pressed', 'true');
    await checkStar(page.locator('#favorite-filter'), true);
    await expect(page.locator('.host-row')).toHaveCount(2);
    await expect(page.locator('#hosts-tab')).toHaveText('全部主机');
    await expect(page.locator('#nav [data-view="hosts"]')).toHaveAttribute('aria-current', 'page');
    await page.locator('#search').fill('只读');
    await expect(page.locator('.host-row')).toHaveCount(1);
    await page.locator('#search').press('Escape');
    await expect(page.locator('.host-row')).toHaveCount(2);
    await page.locator('#group-filter').selectOption({ label: '测试环境' });
    await expect(page.locator('.host-row')).toHaveCount(0);
    await expect(page.locator('.empty')).toContainText('没有匹配的主机');
    await page.locator('#group-filter').selectOption('');
    await expect(page.locator('.host-row')).toHaveCount(2);
    await page.locator('#lock-button').click();
    await expect(page.locator('#unlock-form')).toBeVisible();
    await checkPasswordField(page, '#vault-password');
    expect((await page.evaluate(id => window.ternest.call('favoriteHost', { id, favorite: true }), host.id)).ok).toBe(false);
    await page.locator('#vault-password').fill('correct horse battery staple');
    await page.locator('#unlock-form [type=submit]').click();
    await expect(page.locator('#favorite-filter')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('.host-row')).toHaveCount(2);
    await capture('hosts-favorites');
    await page.locator('#favorite-filter').click();
    await checkStar(page.locator('#favorite-filter'), false);
    await expect(page.locator('.host-row')).toHaveCount(fixtures.length);
    await page.locator('.host-row').filter({ hasText: fixtures.at(-1).name }).locator('.host-label').click();
    await expect(page.locator('.inspector-title')).toHaveText(fixtures.at(-1).name);
    await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].setSize(900, 700); });
    await expect(page.locator('.host-inspector')).toBeHidden();
    await checkOverflow();
    await capture('hosts-900');
    await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].setSize(740, 600); });
    await checkOverflow();
    await expect(page.locator('.sidebar')).toHaveCSS('width', '216px');
    await expect(page.locator('#sidebar-toggle')).toHaveCount(0);
    await expect(page.locator('[data-view="forwards"]')).toBeVisible();
    await expect(page.locator('#nav [data-view="sftp"]')).toHaveCount(0);
    await capture('hosts-740');
    await page.locator('#favorite-filter').focus();
    await page.keyboard.press('Space');
    await expect(page.locator('.host-row')).toHaveCount(2);
    await expect(page.locator('#favorite-filter')).toBeFocused();
    await checkOverflow();
    await page.evaluate(() => window.ternestI18n.set('en'));
    await expect(page.locator('#favorite-filter')).toHaveText('Favorites only');
    await checkStar(page.locator('#favorite-filter'), true);
    await expect(page.locator('.host-favorite').first()).toHaveAttribute('aria-label', 'Remove from favorites');
    await expect(page.locator('#favorite-filter')).toHaveAttribute('aria-pressed', 'true');
    await checkOverflow();
    await page.evaluate(() => window.ternestI18n.set('zh-CN'));
    await page.locator('#favorite-filter').click();
    await page.locator('#hosts-tab').click();
    await expect(page.locator('.sidebar')).toHaveCSS('width', '216px');
    await page.locator('#new-button').click();
    await expect(page.locator('#host-form')).toBeVisible();
    await checkPasswordField(page, '#host-password');
    await page.locator('#host-password').locator('..').locator('.password-toggle').click();
    await page.locator('[data-action=cancel-form]').click();
    await page.locator('#new-button').click();
    await expect(page.locator('#host-password')).toHaveAttribute('type', 'password');
    await checkOverflow();
    await capture('host-form-740');
    await page.locator('#host-password').fill('UNSAVED_HOST_PASSWORD_FIXTURE');
    await page.locator('#host-password').locator('..').locator('.password-toggle').click();
    await page.locator('#lock-button').click();
    await expect(page.locator('#unlock-form')).toBeVisible();
    await expect(page.locator('#host-password')).toHaveCount(0);
    await expect(page.locator('#vault-password')).toHaveValue('');
    await expect(page.locator('#vault-password')).toHaveAttribute('type', 'password');
    await page.locator('#vault-password').fill('correct horse battery staple');
    await page.locator('#unlock-form [type=submit]').click();
    await expect(page.locator('.host-row')).toHaveCount(fixtures.length);
    await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].setSize(1440, 900); });
    await page.locator('[data-view="keys"]').click();
    for (const title of ['输入 SSH 密码', '私钥口令']) {
      await page.evaluate(title => {
        window.passwordModalResult = null;
        modal({ title, body: 'Password field fixture', input: true, inputLabel: title }).then(result => { window.passwordModalResult = result; });
      }, title);
      await checkPasswordField(page, '#modal-input');
      await page.locator('#modal-input').fill('MODAL_PASSWORD_FIXTURE');
      await page.locator('#modal-input').locator('..').locator('.password-toggle').click();
      await page.locator('dialog [value=accept]').click();
      await expect(page.locator('dialog')).toHaveCount(0);
      await expect.poll(() => page.evaluate(() => window.passwordModalResult?.value)).toBe('MODAL_PASSWORD_FIXTURE');
    }
    await page.evaluate(() => { modal({ title: 'Text fixture', body: '', input: true, inputType: 'text' }); });
    await expect(page.locator('dialog .password-toggle')).toHaveCount(0);
    await page.locator('dialog [value=cancel]').click();
    await capture('keys');
    await page.locator('[data-view="snippets"]').click();
    await page.locator('#new-button').click();
    await page.locator('#snippet-name').fill('查看磁盘');
    await page.locator('#snippet-command').fill('df -h');
    await page.getByRole('button', { name: '保存片段', exact: true }).click();
    await expect(page.locator('.library-row')).toContainText('查看磁盘');
    await capture('snippets');
    await page.locator('[data-view="hosts"]').click();
    await page.locator('#favorite-filter').click();
    await checkStar(page.locator('#favorite-filter'), true);
    for (const remaining of [1, 0]) {
      await page.locator('.host-favorite').first().focus();
      await page.locator('.host-favorite').first().click();
      await expect(page.locator('.host-row')).toHaveCount(remaining);
      await expect(page.locator('#favorite-filter')).toBeFocused();
    }
    await expect(page.locator('.empty')).toContainText('收藏常用的服务器');
    await expect(page.locator('.empty')).toContainText('加入收藏');
    await page.locator('#favorite-filter').click();
    await checkStar(page.locator('#favorite-filter'), false);
    await expect(page.locator('.host-row')).toHaveCount(fixtures.length);
    await page.locator('[data-view="sync"]').click();
    await capture('sync');
    await page.evaluate(() => setView('sftp'));
    await expect(page.locator('.empty')).toContainText('先连接一台服务器');
    await capture('sftp-empty');
    if (errors.length) throw new Error(`Renderer errors: ${errors.join('; ')}`);
    console.log('Password toggles passed: create/confirm/unlock, host, SSH/passphrase dialogs, keyboard, caret, submit values, text-dialog exclusion, reopen and lock reset; bilingual inspector labels do not overlap.');
    console.log(JSON.stringify({ result: 'passed', checks: ['clickable outline and yellow filled favorite stars on every host', 'mouse, Enter and Space toggle favorites without changing the selected host', 'favorite persistence preserves encrypted passwords and all other host fields', 'favorite updates reject invalid input and locked access', 'filter star matches filter state in both themes and languages', 'unfavoriting filtered rows removes them and restores keyboard focus', 'host inspector selection', 'arrow-key row navigation', 'search shortcut and Escape', 'favorites filter combined with search and groups', 'favorite filter retained after locking and language changes', 'sidebar favorites entry removed', 'favorites empty guidance and return to all hosts', 'long and escaped host names', '900px and 740px layouts', 'no page horizontal overflow', 'snippet creation', 'empty SFTP guidance'], screenshots: output }, null, 2));
  } finally { if (app) await app.close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
