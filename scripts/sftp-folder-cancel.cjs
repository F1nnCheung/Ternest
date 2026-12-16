const { _electron: electron, expect } = require('@playwright/test');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { startSftpServer } = require('../test/helpers/sftp-server.cjs');
const { launchPackagedApp } = require('./helpers/packaged-app.cjs');

async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ternest-folder-cancel-'));
  const local = path.join(root, 'local');
  const gate = () => { let release; const promise = new Promise(resolve => { release = resolve; }); return { promise, release }; };
  const writeGate = gate(), removeGate = gate(), requestGate = gate();
  let writing = false, cleaning = false, requestHeld = false;
  const server = await startSftpServer({
    beforeWrite: async remote => { if (remote.endsWith('/held.bin')) { writing = true; await writeGate.promise; } },
    beforeRemove: async remote => { if (remote.endsWith('/held.bin')) { cleaning = true; await removeGate.promise; } },
    beforeRequest: async (event, args) => {
      if (event === 'REALPATH' && args[0] === '/home/held-request') { requestHeld = true; await requestGate.promise; }
    }
  });
  let app;
  try {
    const source = path.join(local, 'cancel-folder');
    await fs.mkdir(source, { recursive: true });
    await fs.writeFile(path.join(source, 'held.bin'), Buffer.alloc(512 * 1024, 19));
    for (let index = 0; index < 24; index++) await fs.mkdir(path.join(source, `empty-${index}`));
    await fs.mkdir(path.join(server.home, 'cancel-folder'));
    await fs.writeFile(path.join(server.home, 'cancel-folder', 'original'), 'original target');
    await fs.mkdir(path.join(server.home, 'held-request'));
    const marker = path.join(local, 'marker'); await fs.writeFile(marker, 'isolated queue probe');
    const profile = path.join(root, 'profile');
    app = process.env.TERNEST_TEST_EXECUTABLE ? await launchPackagedApp(process.env.TERNEST_TEST_EXECUTABLE, profile) : await electron.launch({ args: [path.join(__dirname, 'electron-test.cjs')], env: { ...process.env, TERNEST_TEST_PROFILE: profile }, timeout: 60000 });
    const page = await app.firstWindow();
    const errors = []; page.on('pageerror', error => errors.push(error.message));
    await page.waitForSelector('#content > *');
    await page.evaluate(() => window.ternestI18n.set('zh-CN'));
    async function call(action, payload) {
      const result = await page.evaluate(({ action, payload }) => window.ternest.call(action, payload), { action, payload });
      if (!result.ok) throw new Error(result.error); return result.data;
    }
    await call('create', { question: '我第一所学校的名称是什么？', answer: 'isolated-test-answer', password: 'correct horse battery staple' });
    await call('save', { type: 'host', value: { name: 'Isolated folder cancel test', address: '127.0.0.1', port: server.port, username: 'tester', auth: 'password', password: 'sftp-test-password' } });
    await page.reload();
    await page.getByRole('button', { name: '连接', exact: true }).click();
    await page.getByRole('button', { name: '信任并连接', exact: true }).click();
    await expect(page.locator('.terminal-status')).toContainText('SSH 连接已建立');
    await page.locator('#workspace-mode [data-action=open-sftp]').click();
    await page.locator('#local-path').fill(local);
    await page.getByRole('button', { name: '前往本机目录', exact: true }).click();
    const left = page.locator('[data-pane=local]');
    await left.locator('.file-name').filter({ hasText: /^cancel-folder$/ }).click();
    await left.getByRole('button', { name: '上传到右侧', exact: true }).click();
    await page.locator('.file-conflict-dialog [value=replace]').click();
    await expect.poll(() => writing).toBe(true);
    // Hold a different request in the main action queue while the upload is active.
    await page.evaluate(marker => {
      window.ternestHeldAction = window.ternest.call('sftpUploadPath', { id: state.activeSession, localPath: marker, path: '/home/held-request' });
    }, marker);
    await expect.poll(() => requestHeld).toBe(true);
    const record = page.locator('.file-transfer').filter({ hasText: '上传 cancel-folder' }).first();
    await record.locator('[data-file-action=cancel]').click();
    await expect(record).toContainText('正在取消…');
    await expect(record.locator('[data-file-action=cancel], [data-file-action=pause]')).toHaveCount(0);
    writeGate.release();
    // If cancel was queued, the upload cannot reach cleanup until requestGate opens.
    await expect.poll(() => cleaning).toBe(true);
    await expect(record).toContainText('正在清理临时文件');
    await expect(record).toContainText('清理进度');
    expect(await fs.readFile(path.join(server.home, 'cancel-folder', 'original'), 'utf8')).toBe('original target');
    await fs.mkdir(path.join(__dirname, '../artifacts'), { recursive: true });
    await page.screenshot({ path: path.join(__dirname, '../artifacts/sftp-folder-cancel.png'), scale: 'css' });
    removeGate.release();
    await expect(record).toHaveAttribute('data-state', 'canceled');
    expect(await fs.readdir(path.join(server.home, 'cancel-folder'))).toEqual(['original']);
    expect((await fs.readdir(server.home)).some(name => name.startsWith('.ternest-'))).toBe(false);
    requestGate.release();
    const held = await page.evaluate(() => window.ternestHeldAction);
    expect(held.ok).toBe(true);
    await expect.poll(() => fs.readFile(path.join(server.home, 'held-request', 'marker'), 'utf8').catch(() => '')).toBe('isolated queue probe');
    expect(errors).toEqual([]);
    console.log(JSON.stringify({ result: 'passed', checks: ['folder upload cancel bypasses a held main action queue request', 'immediate canceling status and disabled duplicate controls', 'cleanup progress before completion', 'existing destination and local source preserved', 'temporary files removed after in-flight writes drain'] }, null, 2));
  } finally {
    writeGate.release(); removeGate.release(); requestGate.release();
    if (app) await app.close(); await server.close(); await fs.rm(root, { recursive: true, force: true });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
