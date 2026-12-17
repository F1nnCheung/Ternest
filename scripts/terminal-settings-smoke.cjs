const { _electron: electron, expect } = require('@playwright/test');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');

async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ternest-terminal-settings-'));
  const password = 'correct horse battery staple';
  let app;
  let page;
  const errors = [];
  async function launch() {
    app = await electron.launch({ executablePath: process.env.TERNEST_TEST_EXECUTABLE || undefined, args: process.env.TERNEST_TEST_EXECUTABLE ? [`--data-dir=${root}`] : [path.join(__dirname, 'electron-test.cjs')], env: { ...process.env, TERNEST_TEST_PROFILE: root, ZDOTDIR: root }, timeout: 60000 });
    page = await app.firstWindow(); page.on('pageerror', error => errors.push(error.message));
    await page.waitForSelector('#content > *');
    await app.evaluate(({ clipboard, shell }) => { global.testLocalClipboard = ''; global.testLocalBells = 0; clipboard.readText = () => global.testLocalClipboard; clipboard.writeText = text => { global.testLocalClipboard = text; }; shell.beep = () => { global.testLocalBells++; }; });
  }
  async function call(action, payload) {
    const result = await page.evaluate(({ action, payload }) => window.ternest.call(action, payload), { action, payload });
    if (!result.ok) throw new Error(result.error);
    return result.data;
  }
  async function settings() { await expect(page.locator('#unlock-form')).toHaveCount(0); await app.evaluate(({ Menu }) => Menu.getApplicationMenu().getMenuItemById('settings-local-terminal').click()); await expect(page.locator('.local-terminal-panel h2')).toBeFocused(); await expect(page.locator('.local-terminal-panel h2')).toBeInViewport(); }
  async function text() { return page.evaluate(() => { const terminal = state.sessions.get(state.activeSession).terminal; return Array.from({ length: terminal.buffer.active.length }, (_, index) => terminal.buffer.active.getLine(index)?.translateToString(true)).join('\n'); }); }
  async function type(command) { await page.locator('.xterm-helper-textarea').focus(); await page.keyboard.type(command); await page.keyboard.press('Enter'); }
  try {
    await launch(); await call('create', { password, question: '我第一所学校的名称是什么？', answer: 'isolated-test-answer' }); await page.reload();
    await page.locator('#local-terminal-button').click();
    await expect(page.locator('.terminal-status')).toContainText('本机终端已启动');
    const firstId = await page.evaluate(() => state.activeSession);
    expect(await page.evaluate(id => state.sessions.get(id).terminal.options.fontFamily, firstId)).toContain('MesloLGS NF');
    const windows = process.platform === 'win32';
    await type(windows ? "Write-Output ('TERM_INITIAL_' + $env:TERM + '_END')" : "printf 'TERM_INITIAL_%s_END\\n' \"$TERM\"");
    await expect.poll(text).toContain('TERM_INITIAL_xterm-256color_END');
    expect((await page.evaluate(id => window.ternest.call('localClipboardRead', { id }), firstId)).ok).toBe(false);
    await settings();
    await expect(page.locator(`#local-terminal-font option[value=${windows ? 'menlo' : 'consolas'}]`)).toHaveCount(0);
    await expect(page.locator('#local-terminal-font-size')).toHaveValue('14');
    await page.locator('#local-terminal-font').selectOption('meslolgs-nf');
    await expect(page.locator('#local-terminal-font')).toBeEnabled();
    expect((await call('status')).preferences.localTerminalFont).toBe('meslolgs-nf');
    expect(await page.locator('#local-terminal-type option').evaluateAll(options => options.map(option => option.value))).toEqual(['xterm-256color', 'xterm', 'linux', 'vt100']);
    await page.locator('#local-terminal-font').selectOption('source-code-pro');
    await expect(page.locator('#local-terminal-font')).toBeEnabled();
    await page.locator('#local-terminal-font-size').selectOption('20');
    await expect(page.locator('#local-terminal-font-size')).toBeEnabled();
    await page.locator('#local-terminal-copy-paste').check();
    await expect(page.locator('#local-terminal-copy-paste')).toBeEnabled();
    await page.locator('#local-terminal-bell').check();
    await expect(page.locator('#local-terminal-bell')).toBeEnabled();
    if (process.platform === 'darwin') { await page.locator('#local-terminal-option-meta').check(); await expect(page.locator('#local-terminal-option-meta')).toBeEnabled(); }
    else await expect(page.locator('#local-terminal-option-meta')).toHaveCount(0);
    await page.locator('#local-terminal-bright-bold').uncheck();
    await expect(page.locator('#local-terminal-bright-bold')).toBeEnabled();
    await page.locator('#local-terminal-type').selectOption('vt100');
    await expect(page.locator('#local-terminal-type')).toBeEnabled();
    const options = await page.evaluate(id => { const terminal = state.sessions.get(id).terminal; return { fontFamily: terminal.options.fontFamily, fontSize: terminal.options.fontSize, optionMeta: terminal.options.macOptionIsMeta, brightBold: terminal.options.drawBoldTextInBrightColors }; }, firstId);
    expect(options.fontFamily).toContain('Source Code Pro'); expect(options.fontSize).toBe(20); expect(options.brightBold).toBe(false);
    expect(options.optionMeta).toBe(process.platform === 'darwin');
    const remoteDefaults = await page.evaluate(() => { const terminal = new Terminal({ fontSize: 14 }); applyLocalTerminalSettings({ kind: 'ssh', terminal }); const size = terminal.options.fontSize; terminal.dispose(); return size; });
    expect(remoteDefaults).toBe(14);
    await fs.mkdir(path.join(__dirname, '../artifacts'), { recursive: true });
    await page.locator('.local-terminal-panel').scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(__dirname, '../artifacts/terminal-settings.png'), scale: 'css' });
    await page.locator(`#workspace-tabs [data-id="${firstId}"][role=tab]`).click();
    await type(windows ? "Write-Output 'FONT CHECK: 中文 base  \uf179  \uf115  \ue0b0  \ue0b2'" : "printf '%s\\n' 'FONT CHECK: 中文 base  \uf179  \uf115  \ue0b0  \ue0b2'");
    await expect.poll(text).toContain('FONT CHECK: 中文 base');
    await page.screenshot({ path: path.join(__dirname, '../artifacts/terminal-font-glyphs.png'), scale: 'css' });
    await type(windows ? "Write-Output ('TERM_EXISTING_' + $env:TERM + '_END')" : "printf 'TERM_EXISTING_%s_END\\n' \"$TERM\"");
    await expect.poll(text).toContain('TERM_EXISTING_xterm-256color_END');
    await type(windows ? "Write-Output ('CLIPBOARD_' + 'SELECTION_TEST')" : "printf 'CLIPBOARD_%s\\n' SELECTION_TEST");
    await expect.poll(text).toContain('CLIPBOARD_SELECTION_TEST');
    await page.evaluate(() => { const terminal = state.sessions.get(state.activeSession).terminal; for (let index = 0; index < terminal.buffer.active.length; index++) { const line = terminal.buffer.active.getLine(index)?.translateToString(true); const column = line?.indexOf('CLIPBOARD_SELECTION_TEST') ?? -1; if (column >= 0) { terminal.select(column, index, 'CLIPBOARD_SELECTION_TEST'.length); break; } } });
    await expect.poll(() => app.evaluate(() => global.testLocalClipboard)).toBe('CLIPBOARD_SELECTION_TEST');
    const pastedCommand = windows ? "Write-Output ('PASTE_' + 'EXECUTED')" : "printf 'PASTE_%s\\n' EXECUTED";
    await page.evaluate(() => { window.testPasteData = ''; window.testPasteListener = state.sessions.get(state.activeSession).terminal.onData(data => { window.testPasteData += data; }); });
    await app.evaluate((_, value) => { global.testLocalClipboard = value; }, pastedCommand);
    await page.locator('.terminal-container').dispatchEvent('contextmenu', { bubbles: true, cancelable: true });
    // Verify the actual input rather than echoed glyphs: a long CI host prompt
    // may wrap or redraw the pasted command across several screen rows.
    await expect.poll(() => page.evaluate(() => window.testPasteData)).toContain(pastedCommand);
    expect(await page.evaluate(() => window.testPasteData)).not.toMatch(/[\r\n]/);
    await page.evaluate(() => { window.testPasteListener.dispose(); delete window.testPasteListener; });
    expect(await text()).not.toContain('PASTE_EXECUTED');
    await page.locator('.xterm-helper-textarea').focus(); await page.keyboard.press('Enter');
    await expect.poll(text).toContain('PASTE_EXECUTED');
    await page.locator('.xterm-helper-textarea').focus(); await page.keyboard.press('Control+C');
    await type(windows ? "[Console]::Write([char]7); Write-Output ('BELL_' + 'DONE')" : "printf '\\aBELL_%s\\n' DONE");
    await expect.poll(() => app.evaluate(() => global.testLocalBells)).toBe(1);
    await page.locator('#lock-button').click();
    await expect(page.locator('#unlock-form')).toBeVisible();
    expect((await page.evaluate(id => window.ternest.call('localClipboardRead', { id }), firstId)).ok).toBe(false);
    await page.locator('#vault-password').fill(password); await page.locator('#unlock-form [type=submit]').click();
    await expect(page.locator('#unlock-form')).toHaveCount(0);
    await expect(page.locator('.terminal-shell')).toBeVisible();
    await settings();
    await page.locator('#local-terminal-copy-paste').uncheck();
    await expect(page.locator('#local-terminal-copy-paste')).toBeEnabled();
    expect((await page.evaluate(id => window.ternest.call('localClipboardRead', { id }), firstId)).ok).toBe(false);
    await page.locator('#local-terminal-copy-paste').check(); await expect(page.locator('#local-terminal-copy-paste')).toBeEnabled();
    await page.locator('#local-terminal-bell').uncheck(); await expect(page.locator('#local-terminal-bell')).toBeEnabled();
    await page.locator('#language-preference').selectOption('en');
    await expect(page.locator('#local-terminal-font')).toHaveValue('source-code-pro');
    await expect(page.getByLabel('Terminal type (TERM)', { exact: true })).toHaveValue('vt100');
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(740, 700));
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await app.close(); app = null;
    await launch(); await page.locator('#vault-password').fill(password); await page.locator('#unlock-form [type=submit]').click();
    await settings();
    await expect(page.locator('#local-terminal-font-size')).toHaveValue('20');
    await expect(page.locator('#local-terminal-copy-paste')).toBeChecked();
    await expect(page.locator('#local-terminal-type')).toHaveValue('vt100');
    await page.locator('#local-terminal-button').click();
    await expect(page.locator('.terminal-status')).toContainText('Local terminal started');
    await type(windows ? "Write-Output ('TERM_RESTART_' + $env:TERM + '_END')" : "printf 'TERM_RESTART_%s_END\\n' \"$TERM\"");
    await expect.poll(text).toContain('TERM_RESTART_vt100_END');
    const persisted = (await call('status')).preferences;
    expect(persisted.localTerminalBrightBold).toBe(false); expect(persisted.localTerminalBell).toBe(false);
    expect(errors).toEqual([]);
    console.log(JSON.stringify({ result: 'passed', checks: ['native menu opens and scrolls to local terminal settings from a live terminal', 'Nerd Font default fallback, MesloLGS NF selection and prompt glyph screenshot', 'live local font, size, bold color and Option preferences', 'SSH renderer unchanged', 'TERM affects only newly spawned shells and survives restart', 'selection copying and right-click pasting with isolated clipboard', 'native bell dispatch with sound suppressed by test stub', 'clipboard blocked when disabled or locked', 'preference persistence, English labels and 740px layout'] }, null, 2));
  } finally { if (app) await app.close(); await fs.rm(root, { recursive: true, force: true }); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
