const { _electron: electron, expect } = require('@playwright/test');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { startForwardServer, roundtrip } = require('../test/helpers/forward-server.cjs');

async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ternest-forward-ui-'));
  const server = await startForwardServer();
  let app;
  const errors = [];
  const launch = async () => {
    app = await electron.launch({ executablePath: process.env.TERNEST_TEST_EXECUTABLE || undefined, args: process.env.TERNEST_TEST_EXECUTABLE ? [`--data-dir=${root}`] : [path.join(__dirname, 'electron-test.cjs')], env: { ...process.env, TERNEST_TEST_PROFILE: root }, timeout: 60000 });
    const page = await app.firstWindow(); page.on('pageerror', error => errors.push(error.message)); await page.waitForSelector('#unlock-form'); return page;
  };
  try {
    let page = await launch();
    async function call(action, payload) {
      const result = await page.evaluate(({ action, payload }) => window.ternest.call(action, payload), { action, payload });
      if (!result.ok) throw new Error(result.error); return result.data;
    }
    await call('create', { password: 'correct horse battery staple' });
    await call('save', { type: 'host', value: { name: '转发测试主机', address: '127.0.0.1', port: server.port, username: 'tester', auth: 'password', password: 'forward-test-password' } });
    await page.reload();
    await expect(page.locator('#nav [data-view=sftp]')).toHaveCount(0);
    await page.getByRole('button', { name: '连接', exact: true }).click();
    await page.getByRole('button', { name: '信任并连接', exact: true }).click();
    await expect(page.locator('.terminal-status')).toContainText('SSH 连接已建立');
    await expect(page.locator('#workspace-mode [data-action=open-forwards]')).toHaveCount(0);
    await page.locator('#hosts-tab').click();
    await page.locator('[data-view=forwards]').click();
    await expect(page.locator('#forward-form')).toBeVisible();
    const started = [];
    const bytes = crypto.randomBytes(65536 + 31);
    for (const kind of ['local', 'remote']) {
      await page.locator('#forward-name').fill(`${kind} test`);
      await page.locator('#forward-kind').selectOption(kind);
      await page.locator('#forward-listen-port').fill('0');
      await page.locator('#forward-target-port').fill(String(server.echoPort));
      await page.getByRole('button', { name: '保存规则', exact: true }).click();
      const row = page.locator('#forward-rules tr').filter({ hasText: `${kind} test` });
      await expect(row).toBeVisible();
      await row.getByRole('button', { name: '启动', exact: true }).click();
      await expect(row).toContainText('运行中');
      const status = await call('forwardList');
      const rules = await call('status');
      const rule = rules.records.find(item => item.type === 'forward' && item.value.name === `${kind} test`);
      const runtime = Object.values(status).flat().find(item => item.id === rule.id);
      started.push({ ...runtime, name: `${kind} test` });
      expect(await roundtrip(runtime.port, bytes)).toEqual(bytes);
      await expect(row.getByRole('button', { name: '编辑', exact: true })).toBeDisabled();
    }
    await fs.mkdir(path.join(__dirname, '../artifacts'), { recursive: true });
    await page.screenshot({ path: path.join(__dirname, '../artifacts/forwarding.png'), scale: 'css' });
    await page.locator('#lock-button').click();
    await expect(page.locator('#unlock-form')).toBeVisible();
    for (const rule of started) expect(await roundtrip(rule.port, bytes)).toEqual(bytes);
    expect((await page.evaluate(() => window.ternest.call('forwardList'))).ok).toBe(false);
    await page.locator('#vault-password').fill('correct horse battery staple');
    await page.getByRole('button', { name: '解锁保险库', exact: true }).click();
    await expect(page.locator('.forward-workspace')).toBeVisible();
    await expect(page.locator('.forward-state.running')).toHaveCount(2);
    expect(server.authentications()).toBe(1);
    for (const rule of started) {
      const row = page.locator('#forward-rules tr').filter({ hasText: rule.name });
      await row.getByRole('button', { name: '停止', exact: true }).click();
      await expect(row).toContainText('已停止');
      await expect.poll(() => roundtrip(rule.port, bytes).then(() => false, () => true)).toBe(true);
    }
    await app.evaluate(({ Menu }) => Menu.getApplicationMenu().getMenuItemById('open-settings').click());
    await page.locator('#language-preference').selectOption('en');
    await page.locator('#workspace-tabs [data-action=session]').first().click();
    await expect(page.locator('.forward-intro h2')).toHaveText('Port forwarding');
    await expect(page.getByRole('button', { name: 'Save rule', exact: true })).toBeVisible();
    await app.close(); app = null;
    page = await launch();
    await page.locator('#vault-password').fill('correct horse battery staple');
    await page.locator('#unlock-form [type=submit]').click();
    await page.locator('[data-view=forwards]').click();
    await expect(page.locator('#forward-rules tr')).toHaveCount(2);
    await expect(page.locator('.forward-state.running')).toHaveCount(0);
    expect(errors).toEqual([]);
    console.log(JSON.stringify({ result: 'passed', checks: ['rules saved through UI', 'local and remote TCP roundtrip', 'listeners remain active while locked', 'unlock restores forwarding page and running state', 'stop releases both listening ports', 'saved rules survive application restart without automatic listeners', 'SFTP sidebar entry removed'] }, null, 2));
  } finally { if (app) await app.close(); await server.close(); await fs.rm(root, { recursive: true, force: true }); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
