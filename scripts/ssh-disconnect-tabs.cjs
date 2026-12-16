const { _electron: electron, expect } = require('@playwright/test');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { startSftpServer } = require('../test/helpers/sftp-server.cjs');
const { launchPackagedApp } = require('./helpers/packaged-app.cjs');

async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ternest-ssh-recovery-'));
  let gateNextRequest = false, releaseRequest;
  let transferGate, releaseTransfers, readBytes = 0, writtenBytes = 0;
  function holdTransfers() { readBytes = 0; writtenBytes = 0; transferGate = new Promise(resolve => { releaseTransfers = () => { transferGate = null; resolve(); }; }); }
  holdTransfers();
  const first = await startSftpServer({ slowReadMs: 10,
    beforeRead: async (_remote, _offset, size) => { readBytes += size; if (transferGate && readBytes >= 1024 * 1024) await transferGate; },
    beforeWrite: async (_remote, _offset, size) => { writtenBytes += size; if (transferGate && writtenBytes >= 1024 * 1024) await transferGate; await new Promise(resolve => setTimeout(resolve, 10)); }, beforeRequest: async event => {
    if (gateNextRequest && event === 'REALPATH') { gateNextRequest = false; await new Promise(resolve => { releaseRequest = resolve; }); }
  } });
  const second = await startSftpServer();
  let app;
  try {
    const profile = path.join(root, 'profile');
    const windowMs = process.env.TERNEST_TEST_EXECUTABLE ? 60000 : 4000;
    app = process.env.TERNEST_TEST_EXECUTABLE ? await launchPackagedApp(process.env.TERNEST_TEST_EXECUTABLE, profile) : await electron.launch({ args: [path.join(__dirname, 'electron-test.cjs')], env: { ...process.env, TERNEST_TEST_PROFILE: profile, TERNEST_TEST_RECOVERY_MS: String(windowMs) }, timeout: 60000 });
    const page = await app.firstWindow(); const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.waitForSelector('#content > *');
    await page.evaluate(() => window.ternestI18n.set('zh-CN'));
    async function call(action, payload) {
      const result = await page.evaluate(({ action, payload }) => window.ternest.call(action, payload), { action, payload });
      if (!result.ok) throw new Error(result.error); return result.data;
    }
    await call('create', { question: '我第一所学校的名称是什么？', answer: 'isolated-test-answer', password: 'correct horse battery staple' });
    for (const [name, server] of [['SSH A', first], ['SSH B', second]]) await call('save', { type: 'host', value: { name, address: '127.0.0.1', port: server.port, username: 'tester', auth: 'password', password: 'sftp-test-password' } });
    await page.reload();
    async function connect(name) {
      await page.locator('[data-action=hosts-home]').click();
      await page.locator('.host-table tbody tr').filter({ hasText: name }).getByRole('button', { name: '连接', exact: true }).click();
      if (await page.locator('.native-dialog').count()) await page.getByRole('button', { name: '信任并连接', exact: true }).click();
      await expect.poll(() => page.evaluate(() => Boolean(state.sessions.get(state.activeSession)?.connected))).toBe(true);
      return page.evaluate(() => state.activeSession);
    }
    const local = path.join(root, 'files'); await fs.mkdir(local);
    const upload = crypto.randomBytes(8 * 1024 * 1024 + 19), download = crypto.randomBytes(8 * 1024 * 1024 + 23);
    await fs.writeFile(path.join(local, 'upload.bin'), upload);
    await fs.writeFile(path.join(first.home, 'upload.bin'), 'original-upload');
    await fs.writeFile(path.join(first.home, 'download.bin'), download);
    await fs.writeFile(path.join(local, 'download.bin'), 'original-download');
    const a = await connect('SSH A');
    await page.evaluate(id => window.ternest.input(id, 'do-not-replay-this-command\r'), a);
    await expect.poll(() => first.shellInputs.filter(value => value.includes('do-not-replay-this-command')).length).toBe(1);
    async function replace(action, payload) {
      const conflict = await call(action, { ...payload, collision: 'ask' });
      return call(action, { ...payload, collision: 'replace', conflictToken: conflict.conflict.token });
    }
    const up = await replace('sftpUploadPath', { id: a, localPath: path.join(local, 'upload.bin'), path: '/home' });
    const down = await replace('sftpDownloadTo', { id: a, path: '/home/download.bin', localPath: local });
    await expect.poll(() => page.evaluate(ids => ids.every(id => fileTransfers.get(id)?.bytes > 0), [up.transferId, down.transferId])).toBe(true);
    const b = await connect('SSH B');
    await page.locator('#workspace-mode [data-action=open-sftp]').click();
    first.setAvailable(false);
    releaseTransfers();
    await expect.poll(() => page.evaluate(id => state.sessions.get(id)?.reconnecting, a)).toBe(true);
    await expect(page.locator(`#workspace-tabs [data-id="${a}"][data-action=session]`)).toHaveCount(1);
    expect(await page.evaluate(() => state.activeSession)).toBe(b);
    await expect(page.locator('#file-path')).toHaveValue('/home');
    expect((await fs.readFile(path.join(first.home, 'upload.bin'))).equals(Buffer.from('original-upload'))).toBe(true);
    expect((await fs.readFile(path.join(local, 'download.bin'))).equals(Buffer.from('original-download'))).toBe(true);
    first.setAvailable(true);
    await expect.poll(() => page.evaluate(id => state.sessions.get(id)?.connected, a), {timeout: 10000}).toBe(true);
    await expect.poll(() => page.evaluate(ids => ids.map(id => fileTransfers.get(id)?.state), [up.transferId, down.transferId]), {timeout: 30000}).toEqual(['completed', 'completed']);
    expect(await page.evaluate(ids => ids.every(id => fileTransfers.get(id)?.resumedBytes > 0), [up.transferId, down.transferId])).toBe(true);
    expect(await fs.readFile(path.join(first.home, 'upload.bin'))).toEqual(upload);
    expect(await fs.readFile(path.join(local, 'download.bin'))).toEqual(download);
    expect(await page.evaluate(() => state.activeSession)).toBe(b);
    await expect(page.locator('.native-dialog')).toHaveCount(0);
    expect(first.shellInputs.filter(value => value.includes('do-not-replay-this-command')).length).toBe(1);
    expect((await fs.readdir(local)).some(name => name.startsWith('.ternest-'))).toBe(false);
    // An outage while several collision prompts are queued is recovery, not
    // the user's "stop batch" choice. Every pending approval must survive.
    const conflictNames = ['conflict-a.txt', 'conflict-b.txt', 'conflict-c.txt'];
    for (const name of conflictNames) {
      await fs.writeFile(path.join(local, name), `incoming-${name}`);
      await fs.writeFile(path.join(first.home, name), `original-${name}`);
    }
    await page.evaluate(({ id, local, names }) => {
      window.queueConflictCount = 0;
      window.originalTransferEntry = transferEntry;
      transferEntry = async (...args) => {
        const result = await window.originalTransferEntry(...args);
        if (result.conflict) window.queueConflictCount++;
        return result;
      };
      enqueueFileJobs(id, 'local', names.map(name => local + '/' + name), '/home');
    }, { id: a, local, names: conflictNames });
    await expect.poll(() => page.evaluate(() => window.queueConflictCount)).toBe(3);
    await expect(page.locator('.native-dialog')).toHaveCount(1);
    first.setAvailable(false);
    await expect.poll(() => page.evaluate(id => state.sessions.get(id)?.reconnecting, a)).toBe(true);
    await expect.poll(() => page.evaluate(id => fileJobs.filter(job => job.id === id).length, a)).toBe(3);
    await expect(page.locator('.native-dialog')).toHaveCount(0);
    for (const name of conflictNames) expect(await fs.readFile(path.join(first.home, name), 'utf8')).toBe(`original-${name}`);
    first.setAvailable(true);
    await expect.poll(() => page.evaluate(id => state.sessions.get(id)?.connected, a), {timeout: 10000}).toBe(true);
    for (const name of conflictNames) await page.getByRole('button', { name: '替换', exact: true }).click();
    for (const name of conflictNames) await expect.poll(() => fs.readFile(path.join(first.home, name), 'utf8')).toBe(`incoming-${name}`);
    await expect.poll(() => page.evaluate(() => startingFileJobs + activeFileJobs.size)).toBe(0);
    await page.evaluate(() => { transferEntry = window.originalTransferEntry; });
    // A mutation queued behind an interrupted request must never run on the new transport.
    await fs.writeFile(path.join(first.home, 'keep.txt'), 'keep');
    gateNextRequest = true;
    await page.evaluate(({ id, local }) => {
      window.blockedTransfer = window.ternest.call('sftpUploadPath', { id, localPath: local + '/upload.bin', path: '/home' });
      window.staleRename = window.ternest.call('sftpRename', { id, path: '/home/keep.txt', name: 'should-not-exist.txt' });
    }, { id: a, local });
    await expect.poll(() => Boolean(releaseRequest)).toBe(true);
    first.setAvailable(false); releaseRequest();
    const stale = await page.evaluate(() => window.staleRename);
    expect(stale.ok).toBe(false); expect(stale.error).toContain('原操作已取消');
    first.setAvailable(true);
    await expect.poll(() => page.evaluate(id => state.sessions.get(id)?.connected, a), {timeout: 10000}).toBe(true);
    expect(await fs.readFile(path.join(first.home, 'keep.txt'), 'utf8')).toBe('keep');
    expect(await fs.access(path.join(first.home, 'should-not-exist.txt')).then(() => true, () => false)).toBe(false);
    holdTransfers();
    const interrupted = await replace('sftpDownloadTo', { id: a, path: '/home/download.bin', localPath: local });
    await expect.poll(() => page.evaluate(id => fileTransfers.get(id)?.bytes || 0, interrupted.transferId)).toBeGreaterThan(0);
    first.setAvailable(false);
    releaseTransfers();
    await expect.poll(() => page.evaluate(id => state.sessions.get(id)?.reconnecting, a)).toBe(true);
    await page.evaluate(({id, local}) => enqueueFileJobs(id, 'local', [local + '/upload.bin'], '/home'), {id: a, local});
    await expect.poll(() => page.evaluate(id => state.sessions.has(id), a), {timeout: windowMs + 10000}).toBe(false);
    expect(await page.evaluate(id => [...fileTransfers.values()].filter(t => t.sessionId === id && t.state !== 'completed').every(t => t.state === 'canceled'), a)).toBe(true);
    const authentications = first.authentications();
    first.setAvailable(true);
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await expect.poll(() => page.evaluate(() => state.sessions.size)).toBe(1);
    await new Promise(resolve => setTimeout(resolve, 600));
    expect(first.authentications()).toBe(authentications);
    expect(await page.evaluate(id => fileJobs.some(job => job.id === id), a)).toBe(false);
    expect(await page.evaluate(id => fileTransfers.get(id)?.state, interrupted.transferId)).toBe('canceled');
    expect(await fs.readFile(path.join(local, 'download.bin'))).toEqual(download);
    second.exitShells();
    await expect(page.locator('#workspace-tabs [data-action=session]')).toHaveCount(0);
    await expect(page.locator('.host-table')).toBeVisible();
    const canceled = await connect('SSH A');
    holdTransfers();
    const pending = await replace('sftpDownloadTo', { id: canceled, path: '/home/download.bin', localPath: local });
    await expect.poll(() => page.evaluate(id => fileTransfers.get(id)?.bytes || 0, pending.transferId)).toBeGreaterThan(0);
    first.setAvailable(false);
    releaseTransfers();
    await expect.poll(() => page.evaluate(id => state.sessions.get(id)?.reconnecting, canceled)).toBe(true);
    await page.locator(`[data-file-action=cancel][data-job="${pending.transferId}"]`).click();
    first.setAvailable(true);
    await expect.poll(() => page.evaluate(id => state.sessions.get(id)?.connected, canceled), {timeout: 10000}).toBe(true);
    expect(await page.evaluate(id => fileTransfers.get(id)?.state, pending.transferId)).toBe('canceled');
    await call('disconnect', {id: canceled});
    const manual = await connect('SSH A'); first.setAvailable(false);
    await expect.poll(() => page.evaluate(id => state.sessions.get(id)?.reconnecting, manual)).toBe(true);
    await page.locator(`#workspace-tabs .workspace-session-tab:has([data-id="${manual}"]) .workspace-tab-close`).click();
    first.setAvailable(true); await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await expect(page.locator('#workspace-tabs [data-action=session]')).toHaveCount(0);
    const locked = await connect('SSH A'); first.setAvailable(false);
    await expect.poll(() => page.evaluate(id => state.sessions.get(id)?.reconnecting, locked)).toBe(true);
    await call('lock'); await expect(page.locator('#unlock-form')).toBeVisible();
    first.setAvailable(true);
    await page.locator('#vault-password').fill('correct horse battery staple'); await page.locator('#unlock-form [type=submit]').click();
    await expect(page.locator('.host-table')).toBeVisible();
    expect(await page.evaluate(() => state.sessions.size)).toBe(0);
    expect(errors).toEqual([]);
    console.log(JSON.stringify({ result: 'passed', productionWindowSeconds: 60, testWindowSeconds: windowMs / 1000, checks: ['background outage preserves tab and active SFTP', 'upload and download automatically resume with retained bytes and final content match', 'queued conflict approvals survive a short outage without canceling the batch', 'repeated outage works after reconnect', 'timeout cancels queued work and online cannot revive it', 'normal exit and manual close remove tabs', 'locking cancels recovery'] }, null, 2));
  } finally { if (app) await app.close(); await first.close(); await second.close(); await fs.rm(root, { recursive: true, force: true }); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
