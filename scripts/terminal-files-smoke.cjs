const { _electron: electron, expect } = require('@playwright/test');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { startSftpServer } = require('../test/helpers/sftp-server.cjs');

async function main() {
  const rz = process.env.TERNEST_TEST_RZ || path.resolve('.tools/lrzsz-0.12.20/src/lrz');
  const sz = process.env.TERNEST_TEST_SZ || path.resolve('.tools/lrzsz-0.12.20/src/lsz');
  await fs.access(rz); await fs.access(sz);
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ternest-terminal-files-')));
  const local = path.join(root, 'local'), downloads = path.join(root, 'downloads');
  await fs.mkdir(local); await fs.mkdir(downloads);
  let shellTail = Buffer.alloc(0);
  const server = await startSftpServer({ interactiveShell: '/bin/bash', binaryShell: true, beforeWrite: async () => new Promise(resolve => setTimeout(resolve, 10)), onShellOutput: bytes => { shellTail = Buffer.concat([shellTail, Buffer.from(bytes)]).subarray(-1024); } });
  let app, page;
  const errors = [];
  try {
    app = await electron.launch({ executablePath: process.env.TERNEST_TEST_EXECUTABLE || undefined, args: process.env.TERNEST_TEST_EXECUTABLE ? [`--data-dir=${path.join(root, 'profile')}`] : [path.join(__dirname, 'electron-test.cjs')], env: { ...process.env, TERNEST_TEST_PROFILE: path.join(root, 'profile'), TERNEST_TEST_ZMODEM_DIAGNOSTIC: '1' }, timeout: 60000 });
    page = await app.firstWindow(); page.on('pageerror', error => errors.push(error.message));
    await page.waitForSelector('#content > *');
    await page.evaluate(() => window.ternestI18n.set('zh-CN'));
    const call = async (action, payload) => {
      const result = await page.evaluate(({ action, payload }) => window.ternest.call(action, payload), { action, payload });
      if (!result.ok) throw new Error(result.error); return result.data;
    };
    await call('save', { type: 'host', value: { name: 'Terminal transfers', address: '127.0.0.1', port: server.port, username: 'tester', auth: 'password', password: 'sftp-test-password' } });
    await page.reload(); await page.getByRole('button', { name: '连接', exact: true }).click();
    await page.getByRole('button', { name: '信任并连接', exact: true }).click();
    await expect(page.locator('.terminal-status')).toContainText('SSH 连接已建立');
    const id = await page.evaluate(() => state.activeSession);
    await expect.poll(() => call('shellDirectory', { id }).then(value => value.path)).toBe(server.home);
    await page.evaluate(() => window.ternestI18n.set('en'));
    const rzBytes = crypto.randomBytes(2 * 1024 * 1024 + 17);
    const rzFile = path.join(local, 'rz-binary.bin'); await fs.writeFile(rzFile, rzBytes);
    await app.evaluate(({ dialog }, filename) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [filename] }); }, rzFile);
    const command = value => page.evaluate(({ id, value }) => window.ternest.input(id, value), { id, value });
    const quote = value => `'${value.replaceAll("'", "'\\''")}'`;
    await command(`${quote(rz)} -b -e\r`);
    await expect(page.locator('#terminal-file-progress .file-transfer').filter({ hasText: 'rz-binary.bin' })).toHaveAttribute('data-state', 'running');
    await expect(page.locator('#terminal-file-progress .file-transfer').filter({ hasText: 'rz-binary.bin' }).locator('progress')).toBeVisible();
    await expect.poll(() => fs.readFile(path.join(server.home, 'rz-binary.bin')).then(value => value.equals(rzBytes), () => false), { timeout: 20000 }).toBe(true);
    await expect(page.locator('#terminal-file-progress .file-transfer').filter({ hasText: 'rz-binary.bin' })).toHaveAttribute('data-state', 'completed');
    await expect(page.locator('#terminal-file-progress')).toContainText('ZMODEM');
    await expect.poll(() => call('shellDirectory', { id }).then(value => value.ready)).toBe(true);

    await app.evaluate(({ dialog }, directory) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [directory] }); }, downloads);
    await command(`${quote(sz)} -b -e rz-binary.bin\r`);
    await expect(page.locator('#terminal-file-progress .file-transfer').filter({ hasText: 'Download rz-binary.bin' })).toHaveAttribute('data-state', 'running');
    await expect(page.locator('#terminal-file-progress .file-transfer').filter({ hasText: 'Download rz-binary.bin' }).locator('progress')).toBeVisible();
    await expect.poll(() => fs.readFile(path.join(downloads, 'rz-binary.bin')).then(value => value.equals(rzBytes), () => false), { timeout: 20000 }).toBe(true);
    await expect(page.locator('#terminal-file-progress .file-transfer').filter({ hasText: 'Download rz-binary.bin' })).toHaveAttribute('data-state', 'completed');
    await expect.poll(() => call('shellDirectory', { id }).then(value => value.ready)).toBe(true);

    const currentDirectory = path.join(server.home, 'current-upload');
    await fs.mkdir(currentDirectory);
    await command(`cd -- ${quote(currentDirectory)}\r`);
    await expect.poll(() => call('shellDirectory', { id }).then(value => value.path)).toBe(currentDirectory);
    const dropped = path.join(local, "拖拽 '$(touch INJECTED).bin"); const dropBytes = crypto.randomBytes(4 * 1024 * 1024 + 31); await fs.writeFile(dropped, dropBytes);
    await page.evaluate(() => { const input = document.createElement('input'); input.type = 'file'; input.id = 'drop-fixture'; input.hidden = true; document.body.append(input); });
    await page.locator('#drop-fixture').setInputFiles(dropped);
    const dataTransfer = await page.evaluateHandle(() => {
      const transfer = new DataTransfer();
      transfer.items.add(document.getElementById('drop-fixture').files[0]);
      return transfer;
    });
    await page.locator('.terminal-container').dispatchEvent('dragover', { dataTransfer });
    await expect(page.locator('.terminal-container')).toHaveClass(/terminal-drop-active/);
    await page.locator('.terminal-container').dispatchEvent('drop', { dataTransfer }); await dataTransfer.dispose();
    await expect(page.locator('dialog')).toHaveCount(0);
    const record = page.locator('#terminal-file-progress .file-transfer').filter({ hasText: path.basename(dropped) });
    await expect(record).toHaveAttribute('data-state', 'running');
    await expect(record.locator('progress')).toBeVisible();
    await fs.mkdir(path.join(__dirname, '../artifacts'), { recursive: true });
    await page.screenshot({ path: path.join(__dirname, '../artifacts/terminal-files-progress.png'), scale: 'css' });
    await expect(record).toHaveAttribute('data-state', 'completed', { timeout: 20000 });
    expect((await fs.readFile(path.join(currentDirectory, path.basename(dropped)))).equals(dropBytes)).toBe(true);
    expect(await fs.access(path.join(server.home, path.basename(dropped))).then(() => true, () => false)).toBe(false);
    expect(await fs.access(path.join(currentDirectory, 'INJECTED')).then(() => true, () => false)).toBe(false);
    await expect(page.locator('#terminal-file-progress .file-transfer')).toHaveCount(3);
    await page.locator('#workspace-mode [data-action=open-sftp]').click();
    await expect(page.locator('#file-transfers .file-transfer')).toHaveCount(3);
    await page.locator('#workspace-mode [data-action=workspace-terminal]').click();
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(740, 800));
    expect(await page.locator('#terminal-file-progress').evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
    await page.screenshot({ path: path.join(__dirname, '../artifacts/terminal-files-740.png'), scale: 'css' });

    await page.evaluate(({ id, source }) => uploadTerminalDrop(id, [source]), { id, source: dropped });
    await expect(page.locator('.file-conflict-dialog')).toBeVisible();
    await expect(page.locator('#modal-input')).toHaveCount(0);
    await expect(page.locator('.file-conflict-dialog [value=replace]')).toBeEnabled();
    await expect(page.locator('.file-conflict-dialog [value=duplicate]')).toBeVisible();
    await page.locator('.file-conflict-dialog [value=skip]').click();
    await expect(page.locator('#terminal-file-progress .file-transfer').first()).toHaveAttribute('data-state', 'skipped');
    const folder = path.join(local, 'same-folder');
    await fs.mkdir(folder); await fs.writeFile(path.join(folder, 'incoming'), 'new');
    await fs.mkdir(path.join(currentDirectory, 'same-folder'));
    await fs.writeFile(path.join(currentDirectory, 'same-folder', 'keep'), 'existing');
    await page.evaluate(({ id, source }) => uploadTerminalDrop(id, [source]), { id, source: folder });
    await expect(page.locator('.file-conflict-dialog')).toBeVisible();
    await expect(page.locator('#modal-input')).toHaveCount(0);
    await expect(page.locator('.file-conflict-dialog [value=replace]')).toBeEnabled();
    await expect(page.locator('.file-conflict-dialog [value=merge]')).toBeEnabled();
    await page.locator('.file-conflict-dialog [value=skip]').click();
    await expect(page.locator('#terminal-file-progress .file-transfer').first()).toHaveAttribute('data-state', 'skipped');
    expect(await fs.readFile(path.join(currentDirectory, 'same-folder', 'keep'), 'utf8')).toBe('existing');
    await app.evaluate(({ dialog }) => { dialog.showOpenDialog = async () => ({ canceled: true, filePaths: [] }); });
    await command(`${quote(sz)} -b -e ${quote(path.join(server.home, 'rz-binary.bin'))}\r`);
    await expect(page.locator('#terminal-file-progress .file-transfer').first()).toHaveAttribute('data-state', 'canceled');
    expect((await fs.readFile(path.join(downloads, 'rz-binary.bin'))).equals(rzBytes)).toBe(true);
    expect((await fs.readdir(downloads)).some(name => name.endsWith('.part'))).toBe(false);
    async function checkThreeRecordViewport() {
      const history = page.locator('#file-transfers');
      await expect.poll(() => history.evaluate(element => {
        const rows = [...element.querySelectorAll('.file-transfer')];
        const expected = rows.slice(0, 3).reduce((height, row) => height + row.getBoundingClientRect().height, 0);
        return Math.abs(element.clientHeight - expected);
      })).toBeLessThanOrEqual(1);
      expect(await history.evaluate(element => element.scrollHeight > element.clientHeight)).toBe(true);
      await history.evaluate(element => { element.scrollTop = element.scrollHeight; });
      expect(await history.evaluate(element => element.scrollTop > 0)).toBe(true);
      await expect(history.locator('.file-transfer').last()).toBeInViewport();
      await history.evaluate(element => { element.scrollTop = 0; });
    }
    await checkThreeRecordViewport();
    await page.locator('#workspace-mode [data-action=open-sftp]').click();
    await checkThreeRecordViewport();
    await page.locator('#workspace-mode [data-action=workspace-terminal]').click();
    await page.screenshot({ path: path.join(__dirname, '../artifacts/terminal-files-three-records.png'), scale: 'css' });
    expect(errors).toEqual([]);
    console.log(JSON.stringify({ result: 'passed', checks: ['real lrz/sz over binary SSH PTY with byte-for-byte integrity', 'native file/folder selection responses', 'terminal file drop uploads directly into the changed current directory without a directory dialog', 'file and folder name collisions still show Replace/Keep both/Merge/Skip choices', 'no fallback upload into the SSH home directory', 'shell metacharacters in filenames never execute', 'upload/download progress and completed records persist below terminal and SFTP', 'latest three records set viewport height; older records remain scrollable in terminal and SFTP', 'English 740px operation panel'] }, null, 2));
  } catch (error) {
    const files = await Promise.all((await fs.readdir(downloads)).map(async name => ({ name, bytes: (await fs.stat(path.join(downloads, name))).size })));
    const progress = await page?.locator('#terminal-file-progress').textContent().catch(() => null);
    const protocol = await app?.evaluate(() => globalThis.ternestTestZmodemFailure).catch(() => null);
    console.error(JSON.stringify({ diagnostic: 'terminal file transfer failed', errors, files, progress, protocol, isolatedShellTailHex: shellTail.toString('hex') }));
    throw error;
  } finally {
    console.log('Terminal files cleanup: closing isolated application');
    if (app) await app.close();
    console.log('Terminal files cleanup: closing loopback server');
    await server.close(); await fs.rm(root, { recursive: true, force: true });
    console.log('Terminal files cleanup: complete');
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
