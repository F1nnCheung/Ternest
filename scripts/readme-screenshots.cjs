const { _electron: electron, expect } = require('@playwright/test');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');

async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ternest-readme-'));
  const output = path.resolve(__dirname, '../docs/images');
  await fs.mkdir(output, { recursive: true });
  let app;
  try {
    app = await electron.launch({ args: [path.resolve(__dirname, 'electron-test.cjs')], env: { ...process.env, TERNEST_TEST_PROFILE: root }, timeout: 60000 });
    const page = await app.firstWindow();
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1440, 900));
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.waitForSelector('#content > *');
    async function call(action, payload) {
      const result = await page.evaluate(({ action, payload }) => window.ternest.call(action, payload), { action, payload });
      if (!result.ok) throw new Error(result.error);
      return result.data;
    }
    await call('create', { question: '我第一所学校的名称是什么？', answer: 'isolated-test-answer', password: 'readme screenshot fixture password' });
    const fixtures = [
      ['Production API', 'api-01.example.com', 'deploy', 'Production', true],
      ['Read-only database', 'db-01.example.com', 'analyst', 'Production', true],
      ['Staging server', 'staging.example.com', 'deploy', 'Staging', false],
      ['Development server', 'dev.example.com', 'developer', 'Development', false],
      ['Backup archive', 'backup.example.com', 'backup', 'Infrastructure', false]
    ];
    for (const [name, address, username, group, favorite] of fixtures) await call('save', { type: 'host', value: { name, address, username, group, favorite, port: 22, auth: 'agent' } });
    await call('vpnSave', { manual: true, value: { name: 'Office network', protocol: 'ovpn', mode: 'text', config: 'client\ndev tun\nremote vpn.example.com 1194\nauth-user-pass\nremote-cert-tls server\n<ca>\nDOCUMENTATION_FIXTURE\n</ca>\n', username: 'team-member', savePassword: false } });
    const key = Buffer.alloc(32, 1).toString('base64');
    const publicKey = Buffer.alloc(32, 2).toString('base64');
    await call('vpnSave', { manual: true, value: { name: 'Lab tunnel', protocol: 'wireguard', mode: 'text', config: `[Interface]\nPrivateKey = ${key}\nAddress = 10.40.0.2/32\n[Peer]\nPublicKey = ${publicKey}\nAllowedIPs = 10.40.0.0/24\nEndpoint = lab.example.com:51820\n` } });
    await page.reload();
    for (const [language, suffix] of [['zh-CN', ''], ['en', '.en']]) {
      await page.evaluate(language => { window.ternestTheme.set('light'); window.ternestI18n.set(language); }, language);
      await page.locator('#nav [data-view=hosts]').click();
      await expect(page.locator('.host-row')).toHaveCount(5);
      await page.locator('.host-row').filter({ hasText: 'Production API' }).click();
      await expect(page.locator('.inspector-title')).toHaveText('Production API');
      await page.evaluate(() => { document.activeElement.blur(); document.getElementById('toast').classList.remove('show'); });
      expect(await page.locator('.brand-mark').evaluate(image => image.complete && image.naturalWidth > 0)).toBe(true);
      await page.screenshot({ path: path.join(output, `hosts${suffix}.png`), scale: 'css' });
      await page.locator('#nav [data-view=vpn]').click();
      await expect(page.locator('.vpn-table tbody tr')).toHaveCount(2);
      await page.locator('.vpn-table tbody tr').filter({ hasText: 'Office network' }).click();
      await expect(page.locator('.vpn-inspector .inspector-title')).toHaveText('Office network');
      await page.evaluate(() => document.activeElement.blur());
      await expect(page.locator('.vpn-hero')).toHaveCount(0);
      await page.screenshot({ path: path.join(output, `vpn${suffix}.png`), scale: 'css' });
    }
    expect(errors).toEqual([]);
    console.log(JSON.stringify({ result: 'passed', output, screenshots: ['hosts.png', 'hosts.en.png', 'vpn.png', 'vpn.en.png'], note: 'Fictional example.com data; no SSH or VPN connection is started' }, null, 2));
  } finally { if (app) await app.close(); await fs.rm(root, { recursive: true, force: true }); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
