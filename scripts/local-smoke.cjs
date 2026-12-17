const { _electron: electron, expect } = require('@playwright/test');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ternest-local-e2e-'));
  const errors = [];
  let app;
  const isWindows = process.platform === 'win32';
  const processAlive = id => { try { process.kill(id, 0); return true; } catch { return false; } };
  try {
    app = await electron.launch({ executablePath: process.env.TERNEST_TEST_EXECUTABLE || undefined, args: process.env.TERNEST_TEST_EXECUTABLE ? [`--data-dir=${root}`] : [path.join(__dirname, 'electron-test.cjs')], env: { ...process.env, TERNEST_TEST_PROFILE: root, ZDOTDIR: root }, timeout: 60000 });
    const page = await app.firstWindow();
    page.on('pageerror', error => errors.push(error.message));
    await page.waitForSelector('#content > *');
    const setup = await page.evaluate(() => window.ternest.call('create', { password: 'correct horse battery staple', question: '我第一所学校的名称是什么？', answer: 'isolated-test-answer' }));
    if (!setup.ok) throw new Error(setup.error);
    await page.reload();
    await expect(page.locator('#local-terminal-action')).toHaveCount(0);
    await expect(page.locator('#local-terminal-button')).toBeVisible();
    await page.locator('#local-terminal-button').click();
    await expect(page.locator('.terminal-status')).toContainText('本机终端已启动');
    await expect(page.locator('#app')).toHaveClass(/workspace-focus/);
    await expect(page.locator('.sidebar')).toBeHidden();
    await expect(page.locator('.topbar')).toBeHidden();
    await expect(page.locator('.statusbar')).toBeHidden();
    await expect(page.locator('#workspace-tabs [role="tab"]')).toHaveCount(2);
    await expect(page.locator('[data-action="open-sftp"]')).toHaveCount(0);
    await expect(page.locator('#connection-status')).toContainText('1 个本机终端');
    async function contents() {
      return page.evaluate(() => {
        const session = state.sessions.get(state.activeSession);
        if (!session) return '';
        return Array.from({ length: session.terminal.buffer.active.length }, (_, index) => session.terminal.buffer.active.getLine(index)?.translateToString(true)).join('\n');
      });
    }
    async function type(command) {
      await page.locator('.xterm-helper-textarea').focus();
      await page.keyboard.type(command); await page.keyboard.press('Enter');
    }
    async function shellPid() {
      await type(isWindows ? "Write-Output ('TERNEST_PROCESS_' + $PID + '_END')" : "printf 'TERNEST_PROCESS_%s_END\\n' $$");
      await expect.poll(async () => /TERNEST_PROCESS_\d+_END/.test(await contents()), { timeout: 30000 }).toBe(true);
      return Number((await contents()).match(/TERNEST_PROCESS_(\d+)_END/)[1]);
    }
    await type(isWindows ? "Write-Output ('TERNEST_' + 'LOCAL_OK')" : "printf 'TERNEST_%s\\n' LOCAL_OK");
    await expect.poll(contents, { timeout: 45000 }).toContain('TERNEST_LOCAL_OK');
    const firstPid = await shellPid();
    if (!processAlive(firstPid)) throw new Error('本机 Shell 进程未启动');
    if (!isWindows) {
      await type("test -t 0 && printf 'TERNEST_%s\\n' PTY_OK");
      await expect.poll(contents).toContain('TERNEST_PTY_OK');
    }
    async function fittedDimensions() {
      await page.evaluate(() => document.fonts.ready);
      await expect.poll(() => page.evaluate(() => {
        const { terminal, fit } = state.sessions.get(state.activeSession);
        const expected = fit.proposeDimensions();
        return Boolean(expected && terminal.cols === expected.cols && terminal.rows === expected.rows);
      })).toBe(true);
      return page.evaluate(() => {
        const { cols, rows } = state.sessions.get(state.activeSession).terminal;
        return { cols, rows };
      });
    }
    const before = await fittedDimensions();
    const windowSize = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getContentSize());
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1000, 700));
    await expect.poll(() => page.evaluate(() => innerWidth)).toBe(1000);
    const smaller = await fittedDimensions();
    expect(smaller.cols).toBeLessThan(before.cols);
    await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setContentSize(...size), windowSize);
    if (!isWindows) {
      await expect.poll(() => page.evaluate(() => [innerWidth, innerHeight])).toEqual(windowSize);
      // Check the restored viewport against current font metrics instead of a
      // startup column count whose font metrics may still be settling.
      const dimensions = await fittedDimensions();
      expect(dimensions.cols).toBeGreaterThan(smaller.cols);
      await type("printf 'TERNEST_SIZE_'; stty size");
      await expect.poll(contents).toContain(`TERNEST_SIZE_${dimensions.rows} ${dimensions.cols}`);
    }
    await page.locator('#hosts-tab').click();
    await expect(page.locator('.sidebar')).toHaveCSS('width', await page.evaluate(() => innerWidth <= 1040 ? '216px' : '248px'));
    await expect(page.locator('#hosts-tab')).toHaveAttribute('aria-selected', 'true');
    await page.locator('#workspace-tabs [role="tab"][data-action="session"]').click();
    await expect(page.locator('.sidebar')).toBeHidden();
    await expect.poll(contents).toContain('TERNEST_LOCAL_OK');
    await fs.mkdir(path.join(__dirname, '../artifacts'), { recursive: true });
    await page.screenshot({ path: path.join(__dirname, '../artifacts/local-terminal.png'), scale: 'css' });
    await page.locator('#local-terminal-button').click();
    await expect(page.locator('#workspace-tabs [role="tab"]')).toHaveCount(3);
    await expect(page.locator('.terminal-status')).toContainText('本机终端已启动');
    const secondPid = await shellPid();
    const secondId = await page.evaluate(() => state.activeSession);
    if (firstPid === secondPid) throw new Error('本机终端没有使用独立 Shell');
    await page.locator('#hosts-tab').click();
    await page.evaluate(() => setView('sftp'));
    await expect(page.locator('.empty')).toContainText('先连接一台服务器');
    await page.locator('#workspace-tabs [role="tab"][data-action="session"]').last().click();
    await page.locator('#workspace-tabs [role="tab"][aria-selected="true"]').focus();
    await page.keyboard.press('Home');
    await expect(page.locator('#hosts-tab')).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('.sidebar')).toHaveCSS('width', await page.evaluate(() => innerWidth <= 1040 ? '216px' : '248px'));
    await page.keyboard.press('End');
    await expect(page.locator('.sidebar')).toBeHidden();
    await page.keyboard.press('ArrowLeft');
    await expect(page.locator('#workspace-tabs [role="tab"][data-action="session"]').first()).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('ArrowRight');
    await expect(page.locator('#workspace-tabs [role="tab"][data-action="session"]').last()).toHaveAttribute('aria-selected', 'true');
    await page.locator('#workspace-tabs .workspace-session-tab').first().locator('.workspace-tab-close').click();
    await expect(page.locator('#workspace-tabs [role="tab"]')).toHaveCount(2);
    await expect.poll(() => processAlive(firstPid)).toBe(false);
    await page.locator('#local-terminal-button').click();
    await expect(page.locator('#workspace-tabs [role="tab"]')).toHaveCount(3);
    await expect(page.locator('.terminal-status')).toContainText('本机终端已启动');
    await type('exit');
    await expect(page.locator('.terminal-status')).toContainText('会话已结束');
    const locked = await page.evaluate(() => window.ternest.call('lock'));
    if (!locked.ok) throw new Error(locked.error);
    await expect(page.locator('#unlock-form')).toBeVisible();
    expect(processAlive(secondPid)).toBe(true);
    await expect(page.locator('.xterm-screen')).toHaveCount(0);
    await page.evaluate(({ id, command }) => window.ternest.input(id, command), { id: secondId, command: isWindows ? "Write-Output ('TERNEST_' + 'BLOCKED_WHILE_LOCKED')\r" : "printf 'TERNEST_%s\\n' BLOCKED_WHILE_LOCKED\r" });
    await app.evaluate(({ Menu }) => Menu.getApplicationMenu().getMenuItemById('open-settings').click());
    await expect(page.locator('#theme-preference')).toBeVisible();
    await expect(page.locator('#language-preference')).toBeVisible();
    await expect(page.locator('.break-path')).toHaveCount(0);
    await page.getByRole('button', { name: '解锁保险库', exact: true }).click();
    await page.locator('#vault-password').fill('incorrect password');
    await page.getByRole('button', { name: '解锁保险库', exact: true }).click();
    await expect(page.locator('#unlock-error')).not.toBeEmpty();
    await expect(page.locator('.xterm-screen')).toHaveCount(0);
    await page.locator('#vault-password').fill('correct horse battery staple');
    await page.getByRole('button', { name: '解锁保险库', exact: true }).click();
    await expect(page.locator('.terminal-status')).toContainText('会话已结束');
    await page.locator(`#workspace-tabs [role=tab][data-id="${secondId}"]`).click();
    await type(isWindows ? "Write-Output ('TERNEST_' + 'RESUMED_OK')" : "printf 'TERNEST_%s\\n' RESUMED_OK");
    await expect.poll(contents).toContain('TERNEST_RESUMED_OK');
    expect(await contents()).not.toContain('TERNEST_BLOCKED_WHILE_LOCKED');
    expect(processAlive(secondPid)).toBe(true);
    if (errors.length) throw new Error(errors.join('; '));
    console.log(JSON.stringify({ result: 'passed', checks: ['real local shell command roundtrip', 'PTY interactive terminal', 'window resize', 'separate shell processes', 'unified host and session tabs', 'sidebar completely hidden in terminal', 'hosts tab restores sidebar', 'terminal contents retained on switching', 'keyboard tab switching', 'local sessions excluded from SFTP', 'close terminates shell', 'shell exit state', 'lock preserves shell process', 'locked input blocked in main process', 'wrong password does not reveal terminal', 'unlock restores previous session', 'native settings menu while locked'] }, null, 2));
  } finally { if (app) await app.close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
