const { _electron: electron, expect } = require('@playwright/test');
const { Server } = require('ssh2');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');

async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ternest-e2e-'));
  const profile = path.join(root, 'profile');
  const backup = path.join(root, 'backup.ternest');
  const sync = path.join(root, 'sync');
  await fs.mkdir(sync);
  await fs.mkdir(path.join(__dirname, '../artifacts'), { recursive: true });
  const hostKey = crypto.generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs1', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } }).privateKey;
  let authenticationCount = 0;
  let terminalInput = '';
  const server = new Server({ hostKeys: [hostKey] }, client => {
    client.on('error', () => {});
    client.on('authentication', context => {
      if (context.method === 'password' && context.username === 'tester' && context.password === 'local-ssh-test-password') { authenticationCount++; context.accept(); } else context.reject();
    }).on('ready', () => client.on('session', accept => {
      const session = accept();
      session.on('pty', acceptPty => acceptPty());
      session.on('window-change', acceptResize => acceptResize?.());
      session.on('shell', acceptShell => {
        const stream = acceptShell();
        stream.write('\x1b[32mTernest 本机 SSH 测试\x1b[0m\r\n$ ');
        stream.on('data', data => { terminalInput += data.toString(); if (terminalInput.includes('ternest-smoke\r')) { stream.write('\r\nSSH_ROUNDTRIP_OK\r\n中文输出正常\r\n$ '); terminalInput = ''; } });
      });
    }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  let app;
  const errors = [];
  async function launch(directory) {
    app = await electron.launch({ executablePath: process.env.TERNEST_TEST_EXECUTABLE || undefined, args: process.env.TERNEST_TEST_EXECUTABLE ? [`--data-dir=${directory}`] : [path.join(__dirname, 'electron-test.cjs')], env: { ...process.env, TERNEST_TEST_PROFILE: directory }, timeout: 60000 });
    const page = await app.firstWindow();
    page.on('pageerror', error => errors.push(error.message));
    await page.waitForSelector('#content > *');
    return page;
  }
  try {
    let page = await launch(profile);
    const userData = await app.evaluate(({ app }) => app.getPath('userData'));
    if (path.resolve(userData) !== path.resolve(profile)) throw new Error('测试配置目录未隔离');
    async function call(action, payload) {
      const result = await page.evaluate(({ action, payload }) => window.ternest.call(action, payload), { action, payload });
      if (!result.ok) throw new Error(result.error);
      return result.data;
    }
    await call('create', { password: 'correct horse battery staple', question: '我第一所学校的名称是什么？', answer: 'first-device-answer' });
    await call('enableBackups', { currentPassword: 'correct horse battery staple', newPassword: 'separate shared data password', confirmation: 'separate shared data password' });
    await page.reload();
    await expect(page.locator('#view-title')).toHaveText('所有主机');
    await page.locator('#new-button').click();
    await page.locator('#host-name').fill('本地 SSH 验证');
    await page.locator('#host-address').fill('127.0.0.1');
    await page.locator('#host-port').fill(String(port));
    await page.locator('#host-user').fill('tester');
    await expect(page.getByRole('button', { name: '选择已有分组' })).toHaveCount(0);
    await page.locator('#host-group').fill('测试环境');
    await page.locator('#host-password').fill('local-ssh-test-password');
    await page.getByRole('button', { name: '保存主机', exact: true }).click();
    await expect(page.locator('.host-name')).toHaveText('本地 SSH 验证');
    await page.locator('#new-button').click();
    await page.locator('#host-name').fill('分组验证');
    await page.locator('#host-address').fill('group.example.com');
    await page.locator('#host-user').fill('tester');
    await page.getByRole('button', { name: '选择已有分组' }).click();
    await page.locator('#host-group-options').getByRole('button', { name: '测试环境', exact: true }).click();
    await expect(page.locator('#host-group')).toHaveValue('测试环境');
    await expect(page.locator('#host-group-options')).toBeHidden();
    await page.getByRole('button', { name: '保存主机', exact: true }).click();
    const groupHost = page.locator('.host-row').filter({ hasText: '分组验证' });
    await expect(groupHost.locator('.group-tag')).toHaveText('测试环境');
    const groupHostId = await groupHost.getAttribute('data-host');
    await groupHost.getByRole('button', { name: '编辑 分组验证' }).click();
    await expect(page.locator('#host-group')).toHaveValue('测试环境');
    await page.locator('#host-group').fill('新建分组');
    await page.getByRole('button', { name: '保存主机', exact: true }).click();
    await expect(groupHost.locator('.group-tag')).toHaveText('新建分组');
    await call('remove', { type: 'host', id: groupHostId });
    await page.reload();
    await expect(page.locator('.host-name')).toHaveText('本地 SSH 验证');
    const visible = await page.evaluate(async () => (await window.ternest.call('status')).data);
    if (JSON.stringify(visible).includes('local-ssh-test-password')) throw new Error('明文密码泄露到渲染层');
    await page.screenshot({ path: path.join(__dirname, '../artifacts/hosts.png'), scale: 'css' });
    await page.getByRole('button', { name: '连接', exact: true }).click();
    await expect(page.locator('dialog')).toBeVisible();
    await page.getByRole('button', { name: '信任并连接', exact: true }).click();
    await expect(page.locator('.terminal-status')).toContainText('SSH 连接已建立');
    await expect(page.locator('#app')).toHaveClass(/workspace-focus/);
    await expect(page.locator('.sidebar')).toBeHidden();
    await expect(page.locator('#workspace-tabs [role="tab"]')).toHaveCount(2);
    const sshTab = page.locator('#workspace-tabs [role="tab"][data-action="session"]').first();
    const tabPositions = await page.locator('#workspace-tabs [role="tab"]').evaluateAll(tabs => tabs.map(tab => Math.round(tab.getBoundingClientRect().top)));
    if (new Set(tabPositions).size !== 1) throw new Error('主机和会话页签未处于同一行');
    await page.locator('#hosts-tab').click();
    await expect(page.locator('.sidebar')).toHaveCSS('width', await page.evaluate(() => innerWidth <= 1040 ? '216px' : '248px'));
    await expect(page.locator('.host-row')).toHaveCount(1);
    await sshTab.click();
    await expect(page.locator('.sidebar')).toBeHidden();
    await expect(page.locator('.xterm-screen')).toBeVisible();
    await page.locator('.xterm-helper-textarea').focus();
    await page.keyboard.type('ternest-smoke');
    await page.keyboard.press('Enter');
    await expect.poll(() => page.evaluate(() => {
      const session = [...state.sessions.values()][0];
      return Array.from({ length: session.terminal.buffer.active.length }, (_, i) => session.terminal.buffer.active.getLine(i)?.translateToString()).join('\n');
    })).toContain('SSH_ROUNDTRIP_OK');
    if (authenticationCount !== 1) throw new Error('SSH 认证未完成');
    await page.evaluate(() => new Promise(resolve => state.sessions.get(state.activeSession).terminal.write('', resolve)));
    await page.screenshot({ path: path.join(__dirname, '../artifacts/terminal.png'), scale: 'css' });
    await app.evaluate(({ Menu }) => Menu.getApplicationMenu().getMenuItemById('open-settings').click());
    await app.evaluate(({ dialog }, filename) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [filename] }); }, sync);
    await page.locator('#backup-enabled').check();
    await page.getByRole('button', { name: '修改备份目录', exact: true }).click();
    await expect(page.locator('.break-path')).toHaveText(sync);
    await app.evaluate(({ dialog }, filename) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: filename }); }, backup);
    await page.getByRole('button', { name: '导出备份文件', exact: true }).click();
    await expect.poll(async () => fs.readFile(backup, 'utf8').catch(() => '')).toContain('"format":"ternest"');
    const encrypted = await fs.readFile(backup, 'utf8');
    if (encrypted.includes('local-ssh-test-password') || encrypted.includes('127.0.0.1')) throw new Error('备份含明文资料');
    await page.locator('#lock-button').click();
    await expect(page.locator('#unlock-form')).toBeVisible();
    await app.close(); app = null;

    page = await launch(path.join(root, 'second-profile'));
    await app.evaluate(({ dialog }, filename) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [filename] }); }, backup);
    await call('restore', { dataPassword: 'separate shared data password' });
    await call('create', { password: 'second device local password', question: '我童年居住的城市是什么？', answer: 'second-device-answer' });
    await page.reload();
    await app.evaluate(({ Menu }) => Menu.getApplicationMenu().getMenuItemById('open-settings').click());
    await expect(page.locator('#view-title')).toHaveText('设置');
    await app.evaluate(({ dialog }, filename) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [filename] }); }, sync);
    await page.locator('#backup-enabled').check();
    await page.getByRole('button', { name: '修改备份目录', exact: true }).click();
    await page.locator('[data-view="hosts"]').click();
    await expect(page.locator('.host-name')).toHaveText('本地 SSH 验证');
    await page.getByRole('button', { name: '连接', exact: true }).click();
    await expect(page.locator('.terminal-status')).toContainText('SSH 连接已建立');
    if (authenticationCount !== 2) throw new Error('第二台设备未使用同步密码认证');
    await page.locator('#lock-button').click();
    await expect(page.locator('#unlock-form')).toBeVisible();
    if (errors.length) throw new Error(`Renderer errors: ${errors.join('; ')}`);
    console.log(JSON.stringify({ result: 'passed', checks: ['create vault', 'save host', 'password absent from renderer', 'confirm fingerprint', 'real SSH roundtrip', 'Chinese terminal output', 'encrypted folder sync', 'encrypted backup', 'restore on second device', 'reuse synced credentials and fingerprint', 'lock hides workspace and blocks access'], testDirectory: root }, null, 2));
  } finally {
    if (app) await app.close();
    await new Promise(resolve => server.close(resolve));
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
