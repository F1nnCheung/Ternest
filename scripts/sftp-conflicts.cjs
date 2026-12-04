const { _electron: electron, expect } = require('@playwright/test');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { startSftpServer } = require('../test/helpers/sftp-server.cjs');

async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ternest-conflicts-'));
  const local = path.join(root, 'local');
  await fs.mkdir(local);
  const server = await startSftpServer();
  const fixtures = [['alpha10.txt', 10, '2023-01-01'], ['alpha2.log', 20, '2021-01-01'], ['beta.txt', 3, '2022-01-01']];
  for (const directory of [local, server.home]) {
    await fs.mkdir(path.join(directory, 'folder'));
    await fs.writeFile(path.join(directory, '.hidden'), 'hidden');
    for (const [name, size, date] of fixtures) {
      await fs.writeFile(path.join(directory, name), 'A'.repeat(size));
      await fs.utimes(path.join(directory, name), new Date(date), new Date(date));
    }
  }
  let app;
  try {
    const profile = path.join(root, 'profile');
    app = await electron.launch({ executablePath: process.env.TERNEST_TEST_EXECUTABLE || undefined, args: process.env.TERNEST_TEST_EXECUTABLE ? [`--data-dir=${profile}`] : [path.join(__dirname, 'electron-test.cjs')], env: { ...process.env, TERNEST_TEST_PROFILE: profile }, timeout: 60000 });
    const page = await app.firstWindow();
    const errors = []; page.on('pageerror', error => errors.push(error.message));
    await page.waitForSelector('#content > *');
    async function call(action, payload) {
      const result = await page.evaluate(({ action, payload }) => window.ternest.call(action, payload), { action, payload });
      if (!result.ok) throw new Error(result.error); return result.data;
    }
    await call('create', { question: '我第一所学校的名称是什么？', answer: 'isolated-test-answer', password: 'correct horse battery staple' });
    await call('save', { type: 'host', value: { name: 'Transfer verification', address: '127.0.0.1', port: server.port, username: 'tester', auth: 'password', password: 'sftp-test-password' } });
    await page.reload();
    await page.getByRole('button', { name: '连接', exact: true }).click();
    await page.getByRole('button', { name: '信任并连接', exact: true }).click();
    await expect(page.locator('.terminal-status')).toContainText('SSH 连接已建立');
    await page.locator('#workspace-mode [data-action=open-sftp]').click();
    const left = page.locator('[data-pane=local]'), right = page.locator('[data-pane=remote]');
    await page.locator('#local-path').fill(local);
    await page.getByRole('button', { name: '前往本机目录', exact: true }).click();
    await expect(left.locator('.file-name')).toHaveCount(4);
    await expect(right.locator('.file-name')).toHaveCount(4);
    async function checkSortLabels() {
      for (const pane of [left, right]) {
        const labels = await pane.locator('[data-file-sort]').evaluateAll(buttons => buttons.map(button => {
          const label = button.querySelector('span');
          const arrow = button.querySelector('.icon').getBoundingClientRect();
          const bounds = button.getBoundingClientRect();
          return { text: label.textContent, fits: label.scrollWidth <= label.clientWidth && arrow.right <= bounds.right + 1 };
        }));
        expect(labels).toHaveLength(4);
        for (const label of labels) expect(label.fits, `Truncated column label: ${label.text}`).toBe(true);
      }
    }
    await checkSortLabels();
    await page.evaluate(() => window.ternestI18n.set('en'));
    await checkSortLabels();
    await page.evaluate(() => window.ternestI18n.set('zh-CN'));
    async function names(pane, expected) { await expect(pane.locator('.file-name')).toHaveText(expected); }
    for (const pane of [left, right]) {
      await names(pane, ['folder', 'alpha2.log', 'alpha10.txt', 'beta.txt']);
      await expect(pane.locator('.file-item-count')).toContainText('显示 4 项 · 共 5 项');
      await pane.locator('[data-file-action=hidden]').click();
      await expect(pane.locator('.file-item-count')).toHaveText('5 个项目');
      await pane.locator('[data-file-action=hidden]').click();
      await pane.locator('[data-file-search]').fill('alpha');
      await expect(pane.locator('.file-item-count')).toContainText('显示 2 项 · 共 5 项');
      await pane.locator('[data-file-search]').fill('');
      await pane.locator('[data-file-sort=name]').click();
      await names(pane, ['folder', 'beta.txt', 'alpha10.txt', 'alpha2.log']);
      await expect(pane.locator('thead th').first()).toHaveAttribute('aria-sort', 'descending');
      await pane.locator('[data-file-sort=name]').press('Enter');
      await names(pane, ['folder', 'alpha2.log', 'alpha10.txt', 'beta.txt']);
      await pane.locator('[data-file-sort=modified]').click();
      await names(pane, ['folder', 'alpha10.txt', 'beta.txt', 'alpha2.log']);
      await pane.locator('[data-file-sort=modified]').click();
      await names(pane, ['folder', 'alpha2.log', 'beta.txt', 'alpha10.txt']);
      await pane.locator('[data-file-sort=kind]').click();
      await checkSortLabels();
      await names(pane, ['folder', 'alpha2.log', 'alpha10.txt', 'beta.txt']);
      await pane.locator('[data-file-sort=kind]').click();
      await checkSortLabels();
      await names(pane, ['folder', 'alpha10.txt', 'beta.txt', 'alpha2.log']);
      await pane.locator('[data-file-sort=size]').click();
      await names(pane, ['folder', 'alpha2.log', 'alpha10.txt', 'beta.txt']);
      await pane.locator('[data-file-sort=size]').click();
      await names(pane, ['folder', 'beta.txt', 'alpha10.txt', 'alpha2.log']);
      await pane.locator('[data-file-action=refresh]').click();
      await names(pane, ['folder', 'beta.txt', 'alpha10.txt', 'alpha2.log']);
    }
    await left.locator('[data-file-sort=name]').click();
    await names(right, ['folder', 'beta.txt', 'alpha10.txt', 'alpha2.log']);
    const file = pane => pane.locator('.file-name').filter({ hasText: /^alpha10\.txt$/ });
    async function upload() { await file(left).click(); await left.getByRole('button', { name: '上传到右侧', exact: true }).click(); await expect(page.locator('.file-conflict-dialog')).toBeVisible(); }
    async function download() { await file(right).click(); await right.getByRole('button', { name: '下载到左侧', exact: true }).click(); await expect(page.locator('.file-conflict-dialog')).toBeVisible(); }
    const localFile = path.join(local, 'alpha10.txt'), remoteFile = path.join(server.home, 'alpha10.txt');
    await upload();
    await expect(page.locator('.file-conflict-dialog')).toContainText(`/home/${path.basename(localFile)}`);
    await page.locator('.file-conflict-dialog [value=skip]').click();
    await expect(page.locator('.file-transfer').first()).toContainText('已跳过');
    expect(await fs.readFile(remoteFile, 'utf8')).toBe('A'.repeat(10));
    await upload(); await page.locator('.file-conflict-dialog [value=duplicate]').click();
    await expect.poll(() => fs.readFile(path.join(server.home, 'alpha10 (2).txt'), 'utf8').catch(() => '')).toBe('A'.repeat(10));
    await fs.writeFile(localFile, 'replaced from local');
    await upload(); await page.locator('.file-conflict-dialog [value=replace]').click();
    await expect.poll(() => fs.readFile(remoteFile, 'utf8').catch(error => { if (error.code === 'ENOENT') return null; throw error; })).toBe('replaced from local');
    await fs.writeFile(remoteFile, 'downloaded from server');
    await download(); await page.locator('.file-conflict-dialog [value=replace]').click();
    await expect.poll(() => fs.readFile(localFile, 'utf8').catch(error => { if (error.code === 'ENOENT') return null; throw error; })).toBe('downloaded from server');
    await download(); await page.locator('.file-conflict-dialog [value=duplicate]').click();
    await expect.poll(() => fs.readFile(path.join(local, 'alpha10 (2).txt'), 'utf8').catch(() => '')).toBe('downloaded from server');
    await left.locator('.file-name').filter({ hasText: /^folder$/ }).click();
    await left.getByRole('button', { name: '上传到右侧', exact: true }).click();
    await expect(page.locator('.file-conflict-dialog [value=replace]')).toBeDisabled();
    await page.locator('.file-conflict-dialog [value=skip]').click();
    await left.locator('[data-file-all]').check();
    await left.getByRole('button', { name: '上传到右侧', exact: true }).click();
    await expect(page.locator('.file-conflict-dialog')).toBeVisible();
    await page.locator('.file-conflict-dialog [value=stop]').click();
    await expect.poll(() => page.evaluate(() => fileJobs.length + startingFileJobs)).toBe(0);
    await expect(page.locator('.file-conflict-dialog')).toHaveCount(0);
    await upload();
    await call('lock'); await expect(page.locator('#unlock-form')).toBeVisible();
    await expect(page.locator('dialog')).toHaveCount(0);
    await page.locator('#vault-password').fill('correct horse battery staple');
    await page.locator('#unlock-form [type=submit]').click();
    await expect(page.locator('.file-conflict-dialog')).toBeVisible();
    await page.locator('.file-conflict-dialog .modal-close').click();
    await expect.poll(() => page.evaluate(() => fileJobs.length + startingFileJobs)).toBe(0);
    await page.evaluate(() => { window.ternestI18n.set('en'); window.ternestTheme.set('dark'); });
    await file(left).click(); await left.getByRole('button', { name: 'Upload to right pane', exact: true }).click();
    await expect(page.locator('.file-conflict-dialog [value=duplicate]')).toHaveText('Keep both');
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(740, 700));
    expect(await page.locator('dialog').evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
    await fs.mkdir(path.resolve(__dirname, '../artifacts'), { recursive: true });
    await page.screenshot({ path: path.resolve(__dirname, '../artifacts/sftp-conflict-740.png'), scale: 'css' });
    await page.locator('.file-conflict-dialog [value=skip]').click();
    await expect(page.locator('.file-transfer').first()).toContainText('Skipped');
    expect(errors).toEqual([]);
    console.log(JSON.stringify({ result: 'passed', checks: ['name, date, type and numeric size sorting in both panes', 'folders first, keyboard sort and independent state after refresh', 'plain and filtered item counts', 'upload and download replace or keep both', 'skip and batch stop', 'folder replacement disabled', 'lock closes prompts and resumes safely', 'English dark 740px conflict dialog'], screenshot: 'artifacts/sftp-conflict-740.png' }, null, 2));
  } finally { if (app) await app.close(); await server.close(); await fs.rm(root, { recursive: true, force: true }); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
