const { _electron: electron, expect } = require('@playwright/test');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { startSftpServer } = require('../test/helpers/sftp-server.cjs');
const { closeTestApplication } = require('./electron-close.cjs');

async function main() {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ternest-workbench-')));
  const local = path.join(root, 'local');
  let readGate;
  let releaseReads;
  const server = await startSftpServer({ slowReadMs: 15, beforeRead: () => readGate });
  await fs.mkdir(local);
  for (const directory of [local, server.home]) {
    await fs.writeFile(path.join(directory, '.secret.txt'), 'hidden');
    await fs.mkdir(path.join(directory, '.secret-folder'));
    await fs.mkdir(path.join(directory, '文件夹'));
  }
  await fs.writeFile(path.join(local, 'upload.txt'), 'filtered upload content');
  await fs.writeFile(path.join(server.home, 'visible.txt'), 'download content');
  await fs.writeFile(path.join(server.home, '文件夹', '.inside.txt'), 'inside');
  await fs.writeFile(path.join(server.home, '文件夹', 'background.bin'), Buffer.alloc(2 * 1024 * 1024, 37));
  await fs.utimes(path.join(server.home, 'visible.txt'), new Date('2025-04-03T12:30:00Z'), new Date('2025-04-03T12:30:00Z'));
  let app;
  const errors = [];
  try {
    const profile = path.join(root, 'profile');
    app = await electron.launch({ executablePath: process.env.TERNEST_TEST_EXECUTABLE || undefined, args: process.env.TERNEST_TEST_EXECUTABLE ? [`--data-dir=${profile}`] : [path.join(__dirname, 'electron-test.cjs')], env: { ...process.env, TERNEST_TEST_PROFILE: profile }, timeout: 60000 });
    const page = await app.firstWindow();
    page.on('pageerror', error => errors.push(error.message));
    await page.waitForSelector('#content > *');
    async function call(action, payload) {
      const result = await page.evaluate(({ action, payload }) => window.ternest.call(action, payload), { action, payload });
      if (!result.ok) throw new Error(result.error);
      return result.data;
    }
    await call('create', { question: '我第一所学校的名称是什么？', answer: 'isolated-test-answer', password: 'correct horse battery staple' });
    await call('save', { type: 'host', value: { name: '文件工作台验证', address: '127.0.0.1', port: server.port, username: 'tester', auth: 'password', password: 'sftp-test-password' } });
    await page.reload();
    await page.getByRole('button', { name: '连接', exact: true }).click();
    await page.getByRole('button', { name: '信任并连接', exact: true }).click();
    await expect(page.locator('.terminal-status')).toContainText('SSH 连接已建立');
    await page.locator('#workspace-mode [data-action=open-sftp]').hover();
    await expect(page.getByRole('tooltip')).toHaveText('打开服务器文件管理');
    await page.locator('#workspace-mode [data-action=open-sftp]').click();
    const left = page.locator('[data-pane=local]');
    const right = page.locator('[data-pane=remote]');
    await page.locator('#local-path').fill(local);
    await page.getByRole('button', { name: '前往本机目录', exact: true }).click();
    await expect(left.locator('.file-name')).toHaveCount(2);
    await expect(right.locator('.file-name')).toHaveCount(2);
    await expect(page.locator('#sidebar-toggle, [data-file-action=choose], [data-file-action=open], [data-action=open-forwards]')).toHaveCount(0);
    for (const pane of [left, right]) {
      const search = pane.locator('.file-search');
      const input = search.locator('input');
      await expect(search).toHaveCSS('width', '28px');
      await expect(pane.locator('.file-filterbar')).toHaveCount(0);
      expect(await pane.evaluate(element => {
        const pathbar = element.querySelector('.file-pathbar');
        const drives = element.querySelector('.file-drives');
        // Windows runners may expose several drives, adding the intended disk
        // selector between the path bar and file list.
        if (drives && Math.abs(drives.getBoundingClientRect().top - pathbar.getBoundingClientRect().bottom) > 1) return Infinity;
        return Math.abs(element.querySelector('.file-table-wrap').getBoundingClientRect().top - (drives || pathbar).getBoundingClientRect().bottom);
      })).toBeLessThanOrEqual(1);
      await expect(pane.locator('.file-selection-actions')).toBeHidden();
      const buttonStyle = await pane.locator('[data-file-action=mkdir]').evaluate(element => {
        const style = getComputedStyle(element);
        return { height: style.height, width: style.width, borderRadius: style.borderRadius, backgroundColor: style.backgroundColor, color: style.color };
      });
      for (const [property, value] of Object.entries(buttonStyle)) await expect(search).toHaveCSS(property.replace(/[A-Z]/g, character => `-${character.toLowerCase()}`), value);
      expect(await search.evaluate(element => element.nextElementSibling.dataset.fileAction)).toBe('mkdir');
      await input.focus();
      await expect.poll(() => search.evaluate(element => element.getBoundingClientRect().width)).toBeGreaterThan(100);
      await expect(input).toBeFocused();
      await input.fill(pane === left ? 'LOAD' : 'SIB');
      await expect(pane.locator('.file-name')).toHaveCount(1);
      await pane.locator('.file-pathbar input').focus();
      await expect.poll(() => search.evaluate(element => element.getBoundingClientRect().width)).toBeGreaterThan(100);
      await input.fill('');
      await pane.locator('.file-pathbar input').focus();
      await expect(search).toHaveCSS('width', '28px');
      await expect(pane.locator('.file-name')).toHaveCount(2);
    }
    for (const pane of [left, right]) {
      await expect(pane.locator('thead th')).toHaveText(['名称', '更新时间', '文件类型', '大小']);
      await expect(pane.locator('.file-row-actions')).toHaveCount(0);
      await expect(pane.locator('.file-name').filter({ hasText: '.secret' })).toHaveCount(0);
    }
    const visible = right.locator('tr[data-entry]').filter({ hasText: 'visible.txt' });
    await expect(visible.locator('td')).toHaveCount(4);
    await expect(visible.locator('.file-modified')).toContainText('2025');
    await expect(visible.locator('.file-kind')).toHaveText('TXT 文件');
    await expect(visible.locator('.file-bytes')).toHaveText('16 B');
    for (const pane of [left, right]) {
      await pane.getByRole('button', { name: '新建文件夹', exact: true }).hover();
      await expect(page.getByRole('tooltip')).toHaveText('新建文件夹');
      await pane.getByRole('button', { name: '新建文件夹', exact: true }).click();
      await page.locator('#modal-input').fill('新文件夹');
      await page.getByRole('button', { name: '创建', exact: true }).click();
      await expect(pane.locator('.file-name')).toHaveCount(3);
    }
    expect((await fs.stat(path.join(local, '新文件夹'))).isDirectory()).toBe(true);
    const remoteSearch = right.locator('[data-file-search]');
    await remoteSearch.fill('visible');
    await expect(right.locator('.file-name')).toHaveCount(1);
    await remoteSearch.fill('.secret');
    await expect(right.locator('.file-name')).toHaveCount(0);
    await expect(right.locator('.file-parent')).toBeVisible();
    await right.locator('[data-file-action=hidden]').click();
    await expect(right.locator('.file-name')).toHaveCount(2);
    await expect(left.locator('.file-name')).toHaveCount(3);
    await right.locator('[data-file-action=hidden]').click();
    await expect(right.locator('.file-name')).toHaveCount(0);
    await remoteSearch.fill('');
    await expect(right.locator('.file-name')).toHaveCount(3);
    await left.locator('[data-file-search]').fill('upload.txt');
    await expect(left.locator('.file-name')).toHaveCount(1);
    await left.locator('tr[data-entry]').dragTo(right.locator('.file-pane-footer'));
    await expect(right.locator('.file-name').filter({ hasText: 'upload.txt' })).toBeVisible();
    expect(await fs.readFile(path.join(server.home, 'upload.txt'), 'utf8')).toBe('filtered upload content');
    await left.locator('[data-file-search]').fill('');
    await visible.click({ button: 'right' });
    await page.getByRole('menuitem', { name: '重命名', exact: true }).click();
    await page.locator('#modal-input').fill('renamed.txt');
    await page.locator('dialog').getByRole('button', { name: '重命名', exact: true }).click();
    await expect(right.locator('.file-name').filter({ hasText: 'renamed.txt' })).toBeVisible();
    await right.locator('.file-name').filter({ hasText: 'renamed.txt' }).click();
    await right.getByRole('button', { name: '下载到左侧', exact: true }).click();
    await expect.poll(() => fs.readFile(path.join(local, 'renamed.txt'), 'utf8').catch(() => '')).toBe('download content');
    await right.locator('.file-name').filter({ hasText: '文件夹' }).filter({ hasNotText: '新文件夹' }).dblclick();
    await expect(page.locator('#file-path')).toHaveValue('/home/文件夹');
    await right.locator('[data-file-action=hidden]').click();
    await right.locator('[data-file-search]').fill('inside');
    await expect(right.locator('.file-name')).toHaveText('.inside.txt');
    const sessionId = await page.evaluate(() => state.activeSession);
    const tabCount = await page.locator('#workspace-tabs [role=tab]').count();
    await left.locator('[data-file-search]').fill('upload');
    await call('sftpDownloadTo', { id: sessionId, path: '/home/文件夹/background.bin', localPath: local });
    await page.locator('#lock-button').click();
    await expect(page.locator('#unlock-form')).toBeVisible();
    await expect(page.locator('.file-pane')).toHaveCount(0);
    await expect(page.locator('#session-nav')).toBeEmpty();
    const denied = await page.evaluate(id => window.ternest.call('sftpList', { id, path: '/home' }), sessionId);
    expect(denied.ok).toBe(false);
    await expect.poll(() => fs.stat(path.join(local, 'background.bin')).then(attrs => attrs.size).catch(() => 0)).toBe(2 * 1024 * 1024);
    await expect(page.locator('.file-pane')).toHaveCount(0);
    await expect(page.locator('#toast')).not.toHaveClass(/show/);
    await page.locator('#vault-password').fill('wrong password');
    await page.getByRole('button', { name: '解锁保险库', exact: true }).click();
    await expect(page.locator('#unlock-error')).not.toBeEmpty();
    await expect(page.locator('.file-pane')).toHaveCount(0);
    await page.locator('#vault-password').fill('correct horse battery staple');
    await page.getByRole('button', { name: '解锁保险库', exact: true }).click();
    await expect(page.locator('.file-panes')).toBeVisible();
    expect(await page.evaluate(() => state.activeSession)).toBe(sessionId);
    await expect(page.locator('#workspace-tabs [role=tab]')).toHaveCount(tabCount);
    await expect(page.locator('#file-path')).toHaveValue('/home/文件夹');
    await expect(page.locator('#local-path')).toHaveValue(local);
    await expect(left.locator('[data-file-search]')).toHaveValue('upload');
    await expect(left.locator('.file-name')).toHaveText('upload.txt');
    await expect(right.locator('[data-file-search]')).toHaveValue('inside');
    await expect(right.locator('[data-file-action=hidden]')).toHaveAttribute('aria-pressed', 'true');
    await expect(right.locator('.file-name')).toHaveText('.inside.txt');
    expect(server.authentications()).toBe(1);
    await right.locator('[data-file-search]').fill('');
    await left.locator('[data-file-search]').fill('');
    await right.locator('.file-parent').click();
    await right.locator('[data-file-action=hidden]').click();
    const batch = path.join(local, '批量资料');
    const downloads = path.join(local, '批量下载');
    await fs.mkdir(batch); await fs.mkdir(downloads); await fs.mkdir(path.join(batch, 'empty'));
    await fs.writeFile(path.join(batch, '.excluded.txt'), 'hidden selection fixture');
    for (let index = 0; index < 8; index++) await fs.writeFile(path.join(batch, `file-${index}.bin`), Buffer.alloc(512 * 1024, index + 1));
    await fs.mkdir(path.join(server.home, 'batch-target'));
    await page.locator('#local-path').fill(batch);
    await page.getByRole('button', { name: '前往本机目录', exact: true }).click();
    await page.locator('#file-path').fill('/home/batch-target');
    await page.getByRole('button', { name: '前往', exact: true }).click();
    await expect(left.locator('.file-name')).toHaveCount(9);
    await expect(page.locator('[data-file-action=upload], [data-file-action=uploadFolder]')).toHaveCount(0);
    await left.locator('.file-name').filter({ hasText: 'empty' }).click();
    await expect(page.locator('#local-path')).toHaveValue(batch);
    await expect(left.locator('tr.selected')).toHaveCount(1);
    await left.locator('.file-name').filter({ hasText: 'empty' }).dblclick();
    await expect(page.locator('#local-path')).toHaveValue(path.join(batch, 'empty'));
    await left.locator('.file-parent').click();
    await left.locator('[data-file-all]').check();
    await expect(left.locator('tr.selected')).toHaveCount(9);
    await expect(right.locator('tr.selected')).toHaveCount(0);
    await left.locator('[data-file-all]').uncheck();
    const modifier = process.platform === 'darwin' ? 'Meta' : 'Control';
    await left.locator('.file-name').filter({ hasText: 'file-0.bin' }).click();
    await left.locator('.file-name').filter({ hasText: 'file-1.bin' }).click({ modifiers: [modifier] });
    await expect(left.locator('tr.selected')).toHaveCount(2);
    await left.locator('.file-name').filter({ hasText: 'file-0.bin' }).click();
    await left.locator('.file-name').filter({ hasText: 'file-3.bin' }).click({ modifiers: ['Shift'] });
    await expect(left.locator('tr.selected')).toHaveCount(4);
    await page.keyboard.press(`${modifier}+A`);
    await expect(left.locator('tr.selected')).toHaveCount(9);
    await left.locator('[data-file-search]').fill('file-0');
    await left.locator('[data-file-all]').check();
    await expect(left.locator('tr.selected')).toHaveCount(1);
    await left.locator('[data-file-search]').fill('');
    await left.locator('[data-file-all]').check();
    await left.getByRole('button', { name: '上传到右侧', exact: true }).click();
    await expect.poll(() => fs.readdir(path.join(server.home, 'batch-target')).then(names => names.filter(name => !name.startsWith('.ternest-')).length), { timeout: 30000 }).toBe(9);
    await expect(right.locator('.file-name')).toHaveCount(9);
    expect(await fs.readdir(path.join(server.home, 'batch-target'))).not.toContain('.excluded.txt');
    await page.locator('#local-path').fill(downloads);
    await page.getByRole('button', { name: '前往本机目录', exact: true }).click();
    await right.locator('[data-file-all]').check();
    readGate = new Promise(resolve => { releaseReads = resolve; });
    await right.getByRole('button', { name: '下载到左侧', exact: true }).click();
    expect(await page.evaluate(() => fileJobs.length)).toBeGreaterThan(0);
    await page.locator('#lock-button').click();
    await expect(page.locator('#unlock-form')).toBeVisible();
    releaseReads(); readGate = undefined;
    await expect.poll(() => fs.access(path.join(downloads, 'file-0.bin')).then(() => true, () => false)).toBe(true);
    expect(await page.evaluate(() => fileJobs.length)).toBeGreaterThan(0);
    await page.locator('#vault-password').fill('correct horse battery staple');
    await page.getByRole('button', { name: '解锁保险库', exact: true }).click();
    await expect(page.locator('.file-panes')).toBeVisible();
    await expect.poll(() => fs.readdir(downloads).then(names => names.filter(name => !name.startsWith('.ternest-')).length), { timeout: 30000 }).toBe(9);
    for (let index = 0; index < 8; index++) expect(await fs.readFile(path.join(downloads, `file-${index}.bin`))).toEqual(Buffer.alloc(512 * 1024, index + 1));
    await fs.mkdir(path.join(__dirname, '../artifacts'), { recursive: true });
    await page.screenshot({ path: path.join(__dirname, '../artifacts/sftp-workbench.png'), scale: 'css' });
    for (const width of [900, 740]) {
      await app.evaluate(({ BrowserWindow }, width) => BrowserWindow.getAllWindows()[0].setContentSize(width, 700), width);
      await expect.poll(() => page.evaluate(() => innerWidth)).toBe(width);
      await expect(right.locator('thead th')).toHaveCount(4);
      for (const pane of [left, right]) {
        await pane.locator('[data-file-search]').focus();
        await expect.poll(() => pane.locator('.file-search').evaluate(element => element.getBoundingClientRect().width)).toBeGreaterThan(60);
        expect(await pane.locator('[data-file-action=mkdir]').evaluate(element => {
          const bounds = element.getBoundingClientRect();
          const paneBounds = element.closest('.file-pane').getBoundingClientRect();
          return bounds.left >= paneBounds.left && bounds.right <= paneBounds.right;
        })).toBe(true);
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    }
    await right.locator('.file-name').filter({ hasText: 'file-0.bin' }).click({ button: 'right' });
    await expect(page.getByRole('menu')).toBeVisible();
    await app.evaluate(({ Menu }) => Menu.getApplicationMenu().getMenuItemById('open-settings').click());
    await expect(page.locator('#theme-preference')).toBeVisible();
    await expect(page.getByRole('menu')).toHaveCount(0);
    await page.locator('#workspace-tabs [data-action=session]').first().click();
    await expect(page.locator('.file-panes')).toBeVisible();
    await right.locator('[data-file-search]').fill('file-');
    await expect(right.locator('.file-name')).toHaveCount(8);
    await expect(right.locator('.file-table-wrap')).toHaveAttribute('aria-busy', 'false');
    await right.locator('[data-file-all]').check();
    await right.getByRole('button', { name: '删除', exact: true }).click();
    await page.locator('dialog').getByRole('button', { name: '删除', exact: true }).click();
    await expect.poll(() => fs.readdir(path.join(server.home, 'batch-target'))).toEqual(['empty']);
    expect(errors).toEqual([]);
    console.log(JSON.stringify({ result: 'passed', checks: ['hidden entries excluded by default', 'independent show/hide and current-folder search', 'four metadata columns without action column', 'local and remote mkdir', 'hover tooltip', 'filtered drag uses correct original entry', 'context menu rename and toolbar download', 'locked operations denied', 'wrong password keeps workspace hidden', 'unlock restores page, host, directories, search and hidden setting without SSH reauthentication', 'narrow window tables retain columns'] }, null, 2));
  } finally {
    releaseReads?.();
    console.log('SFTP workbench cleanup: closing isolated application');
    try {
      if (app) await closeTestApplication(app);
    } finally {
      console.log('SFTP workbench cleanup: closing loopback server');
      await server.close();
      await fs.rm(root, { recursive: true, force: true });
      console.log('SFTP workbench cleanup: complete');
    }
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
