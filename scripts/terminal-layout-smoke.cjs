const { _electron: electron, expect } = require('@playwright/test');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { startOpenSshServer } = require('../test/helpers/openssh-server.cjs');

async function main() {
  if (process.platform === 'win32') throw new Error('This real-OpenSSH/Vim desktop check requires macOS or Linux.');
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ternest-terminal-layout-'));
  const server = await startOpenSshServer();
  const output = path.resolve('artifacts/terminal-layout');
  await fs.mkdir(output, { recursive: true });
  let app;
  try {
    const sample = path.join(server.home, 'example.txt');
    await fs.writeFile(sample, Array.from({ length: 100 }, (_, index) => `Fictional editor fixture line ${index + 1}`).join('\n') + '\n');
    app = await electron.launch({ args: [path.join(__dirname, 'electron-test.cjs')], env: { ...process.env, TERNEST_TEST_PROFILE: path.join(root, 'profile') }, timeout: 60000 });
    const page = await app.firstWindow();
    const errors = []; page.on('pageerror', error => errors.push(error.message));
    await page.waitForSelector('#content > *');
    const call = async (action, payload) => {
      const result = await page.evaluate(({ action, payload }) => window.ternest.call(action, payload), { action, payload });
      if (!result.ok) throw new Error(result.error);
      return result.data;
    };
    await app.evaluate(({ dialog }, filename) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [filename] }); }, path.join(server.root, 'client'));
    const imported = await call('importKey');
    const key = imported.records.find(record => record.type === 'key');
    const saved = await call('save', { type: 'host', value: { name: 'Editor layout fixture', address: '127.0.0.1', port: server.connection.port, username: server.connection.username, auth: 'key', keyId: key.id } });
    const host = saved.records.find(record => record.type === 'host');
    const connected = await call('connect', { id: host.id });
    await page.evaluate(result => { createTerminal(result.id, result.title); setView('terminal'); }, connected);
    await page.getByRole('button', { name: '信任并连接', exact: true }).click();
    await expect(page.locator('.terminal-status')).toContainText('SSH 连接已建立');
    const id = connected.id;
    const command = value => page.evaluate(({ id, value }) => window.ternest.input(id, value), { id, value });
    const quote = value => `'${value.replaceAll("'", "'\\''")}'`;
    const upload = path.join(root, 'fictional-upload.txt'); await fs.writeFile(upload, 'Fictional upload fixture\n');
    await call('sftpUploadPath', { id, path: server.home, localPath: upload });
    await expect(page.locator('#terminal-file-progress .file-transfer')).toHaveAttribute('data-state', 'completed');
    await command(`/usr/bin/vim -Nu NONE -i NONE -n -c ${quote('set laststatus=2 statusline=EDITOR_SIZE_%{&lines}x%{&columns}')} ${quote(sample)}\r`);
    await expect.poll(() => page.evaluate(id => state.sessions.get(id).terminal.buffer.active.type, id), { timeout: 15000 }).toBe('alternate').catch(async error => {
      await page.screenshot({ path: path.join(output, 'startup-failure.png'), scale: 'css' });
      const diagnostic = await page.evaluate(id => {
        const terminal = state.sessions.get(id).terminal;
        return Array.from({ length: terminal.buffer.active.length }, (_, i) => terminal.buffer.active.getLine(i)?.translateToString(true)).filter(line => /vim|Vim|E[0-9]+:|denied|terminal|TERM|not found/.test(line)).slice(-12);
      }, id);
      console.error(JSON.stringify({ fixtureDiagnostic: diagnostic }));
      throw error;
    });
    const checks = [];
    async function editorVisible(name) {
      await command("\x1b:echo 'EDITOR_BOTTOM_VISIBLE'");
      await expect.poll(() => page.evaluate(id => {
        const terminal = state.sessions.get(id).terminal;
        const status = terminal.buffer.active.getLine(terminal.rows - 2)?.translateToString(true) || '';
        return status.includes(`EDITOR_SIZE_${terminal.rows}x${terminal.cols}`);
      }, id), { message: name + ': remote Vim must use the current terminal dimensions' }).toBe(true);
      await expect.poll(() => page.evaluate(id => {
        const terminal = state.sessions.get(id).terminal;
        return terminal.buffer.active.getLine(terminal.rows - 1)?.translateToString(true) || '';
      }, id)).toContain('EDITOR_BOTTOM_VISIBLE');
      const geometry = () => page.evaluate(id => {
        const terminal = state.sessions.get(id).terminal;
        const screen = document.querySelector('#terminal-mount .xterm-screen').getBoundingClientRect();
        const mount = document.getElementById('terminal-mount').getBoundingClientRect();
        const panel = document.getElementById('terminal-file-progress').getBoundingClientRect();
        return { rows: terminal.rows, cols: terminal.cols, editorBottom: screen.bottom, visibleBottom: Math.min(mount.bottom, panel.top), right: screen.right, mountRight: mount.right, cursorRow: terminal.buffer.active.cursorY };
      }, id);
      await expect.poll(async () => { const g = await geometry(); return g.editorBottom - g.visibleBottom; }, { message: name + ': editor command row must fit above activity records' }).toBeLessThanOrEqual(1);
      const measured = await geometry();
      expect(measured.right).toBeLessThanOrEqual(measured.mountRight + 1);
      expect(measured.cursorRow).toBe(measured.rows - 1);
      checks.push({ name, ...measured, remoteVimSizeMatched: true });
      await page.screenshot({ path: path.join(output, name + '.png'), scale: 'css' });
      await command('\x1b');
    }
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1440, 900));
    await editorVisible('expanded');
    await page.locator('#terminal-file-progress > summary').click();
    await expect(page.locator('#terminal-file-progress')).not.toHaveAttribute('open', '');
    await editorVisible('collapsed');
    await page.locator('#terminal-file-progress > summary').click();
    await editorVisible('reopened');
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(740, 700));
    await editorVisible('small-window');
    for (const index of [1, 2]) {
      const filename = path.join(root, `fictional-${index}-${'long-name-'.repeat(8)}.txt`);
      await fs.writeFile(filename, 'Fictional layout fixture\n');
      await call('sftpUploadPath', { id, path: server.home, localPath: filename });
    }
    await expect(page.locator('#terminal-file-progress .file-transfer')).toHaveCount(3);
    await expect(page.locator('#terminal-file-progress .file-transfer[data-state=completed]')).toHaveCount(3);
    await editorVisible('wrapped-three-records');
    await page.locator('#workspace-mode [data-action=open-sftp]').click();
    await expect(page.locator('#content')).toHaveAttribute('data-view', 'sftp');
    await page.locator('#workspace-mode [data-action=workspace-terminal]').click();
    await expect(page.locator('#content')).toHaveAttribute('data-view', 'terminal');
    await expect(page.locator('#terminal-mount .xterm-screen')).toBeVisible();
    await editorVisible('returned-from-sftp');
    await command(':q!\r');
    await expect.poll(() => page.evaluate(id => state.sessions.get(id).terminal.buffer.active.type, id)).toBe('normal');
    expect(errors).toEqual([]);
    console.log(JSON.stringify({ result: 'passed', checks, output, scope: 'Source GUI, actual isolated loopback OpenSSH PTY and Vim; fictional files only. Not a packaged or cross-platform runtime test.' }, null, 2));
  } catch (error) {
    if (app) await (await app.firstWindow()).screenshot({ path: path.join(output, 'failure.png'), scale: 'css' }).catch(() => {});
    throw error;
  } finally {
    if (app) await app.close();
    await server.close();
    await fs.rm(root, { recursive: true, force: true });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
