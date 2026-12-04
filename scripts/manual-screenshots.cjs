const { _electron: electron, expect } = require('@playwright/test');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { startSftpServer } = require('../test/helpers/sftp-server.cjs');

async function main() {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ternest-manual-')));
  const output = path.resolve(__dirname, '../docs/images/manual');
  const local = path.join(root, '演示文件');
  await fs.mkdir(local); await fs.mkdir(output, { recursive: true });
  const server = await startSftpServer({ execCommands: true });
  let app;
  try {
    for (const folder of [local, server.home]) {
      await fs.mkdir(path.join(folder, '项目资料'));
      await fs.writeFile(path.join(folder, '使用说明.txt'), 'Ternest 演示文件，不含真实资料\n');
      await fs.writeFile(path.join(folder, 'deployment.log'), 'Example deployment completed\n');
    }
    app = await electron.launch({ args: [path.resolve(__dirname, 'electron-test.cjs')], env: { ...process.env, TERNEST_TEST_PROFILE: path.join(root, 'profile') }, timeout: 60000 });
    const page = await app.firstWindow();
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1440, 900));
    const errors = []; page.on('pageerror', error => errors.push(error.message));
    await page.waitForSelector('#content > *');
    async function call(action, payload) {
      const result = await page.evaluate(({ action, payload }) => window.ternest.call(action, payload), { action, payload });
      if (!result.ok) throw new Error(result.error);
      return result.data;
    }
    async function capture(name, region) {
      await page.evaluate(() => { document.activeElement.blur(); const toast = document.querySelector('#toast'); toast.classList.remove('show'); toast.style.opacity = '0'; });
      await page.mouse.move(0, 0);
      if (region) await page.locator(region).screenshot({ path: path.join(output, `${name}.png`), scale: 'css' });
      else await page.screenshot({ path: path.join(output, `${name}.png`), scale: 'css' });
    }
    await page.evaluate(() => { window.ternestTheme.set('light'); window.ternestI18n.set('zh-CN'); });
    await page.locator('[data-view=sync]').click();
    await page.locator('#workspace-lock-enabled').click();
    await capture('vault', '.vault-security-dialog');
    await page.getByRole('button', { name: '取消', exact: true }).click();
    await call('create', { question: '我第一所学校的名称是什么？', answer: 'isolated-test-answer', password: 'manual fixture password', dataPassword: 'manual fixture data password' }); await page.reload();
    await call('enableBackups', { currentPassword: 'manual fixture password', newPassword: 'manual fixture data password', confirmation: 'manual fixture data password' });
    await page.locator('#new-button').click();
    await page.locator('#host-name').fill('应用服务器');
    await page.locator('#host-address').fill('app.example.com');
    await page.locator('#host-user').fill('deploy');
    await page.locator('#host-group').fill('生产环境');
    await capture('host-form', '.panel');
    await page.locator('[data-action=cancel-form]').click();
    const status = await call('save', { type: 'host', value: { name: '文件传输演示', address: '127.0.0.1', port: server.port, username: 'tester', auth: 'password', password: 'sftp-test-password' } });
    const host = status.records.find(item => item.type === 'host');
    await page.reload();
    await page.locator('[data-view=forwards]').click();
    await page.locator('#new-button').click();
    await page.locator('#forward-name').fill('数据库只读连接');
    await page.locator('#forward-listen-port').fill('15432');
    await page.locator('#forward-target-port').fill('5432');
    await capture('forward-form', '.forward-form-panel');
    await page.locator('[data-forward-action=cancel]').click();
    await call('save', { type: 'snippet', value: { name: '查看磁盘空间', command: 'df -h' } });
    await page.locator('[data-view=snippets]').click();
    await expect(page.locator('.library-inspector')).toBeVisible();
    await capture('snippets');
    await page.locator('[data-view=sync]').click();
    await page.locator('.sync-panel').scrollIntoViewIfNeeded();
    await capture('sync', '.sync-panel');
    await page.evaluate(() => window.ternestI18n.set('en'));
    await capture('sync.en', '.sync-panel');
    await page.evaluate(() => window.ternestI18n.set('zh-CN'));
    await page.locator('[data-vault-security=change]').click();
    await expect(page.locator('.vault-security-forgot')).toBeVisible();
    await capture('change-password', '.vault-security-dialog');
    await page.locator('.vault-security-forgot').click();
    await expect(page.locator('.vault-security-question')).toBeVisible();
    await capture('recovery', '.vault-security-dialog');
    await page.getByRole('button', { name: '取消', exact: true }).click();
    await page.locator('.security-panel').scrollIntoViewIfNeeded();
    await capture('lock-settings', '.security-panel');
    await page.locator('[data-view=hosts]').click();
    await page.locator(`.host-row[data-host="${host.id}"] [data-action=connect]`).click();
    await page.getByRole('button', { name: '信任并连接', exact: true }).click();
    await expect(page.locator('.terminal-status')).toContainText('SSH 连接已建立');
    await page.locator('#workspace-mode [data-action=open-sftp]').click();
    await page.locator('#local-path').fill(local);
    await page.getByRole('button', { name: '前往本机目录', exact: true }).click();
    await expect(page.locator('[data-pane=local] .file-name')).toHaveCount(3);
    await expect(page.locator('[data-pane=remote] .file-name')).toHaveCount(3);
    const id = await page.evaluate(() => state.activeSession);
    const upload = path.join(local, '部署清单.txt'); await fs.writeFile(upload, 'Fictional release checklist\n');
    await call('sftpUploadPath', { id, path: server.home, localPath: upload });
    await expect.poll(() => page.evaluate(() => [...fileTransfers.values()].some(item => item.state === 'completed'))).toBe(true);
    await call('sftpArchive', { id, operation: 'compress', directory: server.home, names: ['项目资料', '使用说明.txt'], format: 'zip', name: '项目资料.zip' });
    await expect(page.locator('[data-operation=compress]')).toContainText('已完成');
    await call('sftpArchive', { id, operation: 'extract', directory: server.home, source: '项目资料.zip', destination: 'folder', name: '解压结果' });
    await expect(page.locator('[data-operation=extract]')).toContainText('已完成');
    await fs.mkdir(path.join(server.home, '待清理目录')); await fs.writeFile(path.join(server.home, '待清理目录', 'demo.txt'), 'demo');
    await call('sftpRemove', { id, paths: [path.join(server.home, '待清理目录')] });
    await expect(page.locator('[data-operation=remove]')).toContainText('删除成功');
    await page.locator('[data-pane=remote]').getByRole('button', { name: '刷新', exact: true }).click();
    await expect(page.locator('[data-pane=remote] .file-name').filter({ hasText: '解压结果' })).toBeVisible();
    await capture('sftp');
    await page.evaluate(() => window.ternestI18n.set('en'));
    await capture('sftp.en');
    expect(errors).toEqual([]);
    console.log(JSON.stringify({ result: 'passed', output, note: 'Isolated fixture vault, fictional host form, loopback-only SSH/SFTP demo. No real host, VPN, forwarding listener or user files used.' }, null, 2));
  } finally {
    if (app) await app.close();
    await server.close();
    await fs.rm(root, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
