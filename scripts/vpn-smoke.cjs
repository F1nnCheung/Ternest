const { _electron: electron, expect } = require('@playwright/test');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { Vault } = require('../lib/vault.cjs');
const { checkPasswordField } = require('./helpers/password-field.cjs');

async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ternest-vpn-ui-'));
  const profile = path.join(root, 'Example.ovpn');
  const configuration = 'client\ndev tun\nauth-user-pass\nremote vpn.example.com 1194\nns-cert-type server\n<ca>\nCERTIFICATE_TEST_MATERIAL\n</ca>\n<key>\nPRIVATE_TEST_MATERIAL\n</key>\n';
  const wgProfile = path.join(root, 'Private WG.conf');
  const wgKey = Buffer.alloc(32, 1).toString('base64');
  const wgConfiguration = `[Interface]\nPrivateKey = ${wgKey}\nAddress = 10.20.0.2/32\nDNS = 10.20.0.1\n[Peer]\nPublicKey = ${Buffer.alloc(32, 2).toString('base64')}\nAllowedIPs = 10.20.0.0/24\nEndpoint = wg.example.com:51820\n`;
  await fs.writeFile(profile, configuration); await fs.writeFile(wgProfile, wgConfiguration);
  const errors = [];
  let app;
  try {
    app = await electron.launch({ executablePath: process.env.TERNEST_TEST_EXECUTABLE || undefined, args: process.env.TERNEST_TEST_EXECUTABLE ? [`--data-dir=${root}`] : [path.join(__dirname, 'electron-test.cjs')], env: { ...process.env, TERNEST_TEST_PROFILE: root }, timeout: 60000 });
    const page = await app.firstWindow(); page.on('pageerror', error => errors.push(error.message));
    await page.waitForSelector('#content > *');
    async function call(action, payload) {
      const result = await page.evaluate(({ action, payload }) => window.ternest.call(action, payload), { action, payload });
      if (!result.ok) throw new Error(result.error); return result.data;
    }
    async function importProfile(filename) {
      await app.evaluate(({ dialog }, filename) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [filename] }); }, filename);
      await page.locator('#new-button').click(); await expect(page.locator('#vpn-form')).toBeVisible();
    }
    async function stored(id) {
      const vault = new Vault(path.join(root, 'vault'));
      try { await vault.unlock('correct horse battery staple'); return structuredClone(vault.find(id, 'vpn').value); } finally { vault.lock(); }
    }
    async function edit(id) { await page.locator(`.vpn-table [data-vpn-action=edit][data-id="${id}"]`).click(); await expect(page.locator('#vpn-form')).toBeVisible(); }
    async function save() {
      await page.locator('#vpn-form [type=submit]').click();
      try { await expect(page.locator('#vpn-form')).toHaveCount(0); }
      catch (error) {
        const detail = await page.locator('#vpn-form').evaluate(form => ({ error: form.querySelector('#vpn-form-error').textContent, invalid: [...form.elements].filter(element => element.validity && !element.validity.valid).map(element => element.name) }));
        throw new Error(`${error.message}\n${JSON.stringify(detail)}`);
      }
    }
    await call('create', { question: '我第一所学校的名称是什么？', answer: 'isolated-test-answer', password: 'correct horse battery staple' }); await page.reload();
    await page.locator('[data-view=vpn]').click();
    await expect(page.locator('.topbar')).toBeVisible();
    await expect(page.locator('#search')).toBeVisible();
    const platformText = await page.locator('.vpn-support-body').textContent();
    expect(platformText).not.toMatch(process.platform === 'darwin' ? /Windows|UAC/ : /macOS|sudo|Homebrew/);
    if (process.platform === 'darwin') {
      expect(await page.evaluate(() => window.ternest.macVpnSystemHelper)).toBe(false);
      expect(platformText).not.toMatch(/Touch ID|签名|系统组件/);
      expect((await page.evaluate(() => window.ternest.call('vpnMacHelper', { action: 'register' }))).ok).toBe(false);
    }
    await expect(page.locator('.empty')).toContainText('添加第一份 VPN 配置');
    await expect(page.locator('.vpn-table')).toHaveCount(0);
    await expect(page.locator('.vpn-hero')).toHaveCount(0);
    await expect(page.locator('#vpn-terminal')).toHaveCount(0);
    async function checkAddButtons() {
      const sizes = await page.locator('#vpn-manual-button, #new-button, .vpn-empty-actions .button').evaluateAll(buttons => buttons.map(button => {
        const bounds = button.getBoundingClientRect();
        return { width: bounds.width, height: bounds.height, top: bounds.top };
      }));
      expect(sizes).toHaveLength(4);
      expect(new Set(sizes.map(bounds => bounds.width)).size).toBe(1);
      expect(new Set(sizes.map(bounds => bounds.height)).size).toBe(1);
      expect(sizes[0].top).toBe(sizes[1].top);
      expect(sizes[2].top).toBe(sizes[3].top);
    }
    await checkAddButtons();
    await page.evaluate(() => window.ternestI18n.set('en'));
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(740, 700));
    await checkAddButtons();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.evaluate(() => window.ternestI18n.set('zh-CN'));
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1440, 900));
    async function manual() { await page.locator('#vpn-manual-button').click(); await expect(page.locator('#vpn-form')).toBeVisible(); }
    async function removeManual(id) {
      await page.locator(`.vpn-table [data-vpn-action=remove][data-id="${id}"]`).click();
      await page.locator('dialog [value=accept]').click();
      await expect(page.locator('.empty')).toBeVisible();
    }
    await page.locator('.empty [data-vpn-action=manual]').click();
    await expect(page.locator('#vpn-protocol')).toHaveValue('ovpn');
    await checkPasswordField(page, '#vpn-password');
    await expect(page.locator('#vpn-manual-button')).toBeHidden();
    await expect(page.locator('.topbar')).toBeHidden();
    await expect(page.locator('#vpn-client-identity')).not.toHaveAttribute('open');
    await expect(page.locator('#vpn-tls-options')).not.toHaveAttribute('open');
    await expect(page.locator('#vpn-save-password')).not.toBeChecked();
    await page.locator('#vpn-name').fill('Canceled manual');
    await page.locator('[data-vpn-action=cancel]').click();
    expect((await call('status')).records.filter(item => item.type === 'vpn')).toHaveLength(0);
    await manual();
    await page.locator('#vpn-name').fill('Manual account');
    await page.locator('#vpn-server').fill('manual.example.com');
    await page.locator('#vpn-port').fill('443');
    await page.locator('#vpn-transport').selectOption('tcp-client');
    await page.locator('#vpn-ca').fill('MANUAL_CA_FIXTURE');
    await page.locator('#vpn-username').fill('manual-user');
    await page.locator('#vpn-password').fill('MANUAL_SAVED_SECRET');
    await page.locator('#vpn-save-password').check();
    await page.locator('#vpn-authentication').selectOption('certificate');
    await expect(page.locator('#vpn-username')).toHaveCount(0);
    await expect(page.locator('#vpn-client-certificate')).toBeVisible();
    await expect(page.locator('#vpn-client-certificate')).toHaveAttribute('required');
    await expect(page.locator('#vpn-private-key')).toHaveAttribute('required');
    await page.locator('#vpn-client-certificate').fill('MANUAL_CERT_FIXTURE');
    await page.locator('#vpn-private-key').fill('MANUAL_KEY_FIXTURE');
    await page.locator('#vpn-authentication').selectOption('account');
    await expect(page.locator('#vpn-username')).toHaveValue('manual-user');
    await expect(page.locator('#vpn-password')).toHaveValue('MANUAL_SAVED_SECRET');
    await expect(page.locator('#vpn-save-password')).toBeChecked();
    await expect(page.locator('#vpn-client-certificate')).not.toHaveAttribute('required');
    await page.locator('#vpn-tls-options summary').click();
    await page.locator('#vpn-tlsProtection').selectOption('tls-crypt');
    await page.locator('#vpn-tls-options summary').click();
    await page.locator('#vpn-form [type=submit]').click();
    await expect(page.locator('#vpn-tls-options')).toHaveAttribute('open');
    await expect(page.locator('#vpn-tls-key')).toBeFocused();
    await page.locator('#vpn-tls-key').fill('MANUAL_TLS_FIXTURE');
    await page.locator('#vpn-tls-options summary').click();
    const foldStates = await page.evaluate(() => {
      document.getElementById('vpn-tls-options').open = true;
      renderVpnEditor();
      const opened = document.getElementById('vpn-tls-options').open;
      document.getElementById('vpn-tls-options').open = false;
      renderVpnEditor();
      return { opened, closed: !document.getElementById('vpn-tls-options').open };
    });
    expect(foldStates).toEqual({ opened: true, closed: true });
    await page.locator('#vpn-mode').selectOption('text');
    await page.locator('#vpn-mode').selectOption('fields');
    await page.evaluate(() => { window.ternestI18n.set('en'); window.ternestTheme.set('dark'); });
    await expect(page.locator('#vpn-tls-options summary')).toHaveText('Server verification and TLS (optional)');
    await expect(page.locator('#vpn-tls-options')).not.toHaveAttribute('open');
    await expect(page.locator('#vpn-tls-key')).toHaveValue('MANUAL_TLS_FIXTURE');
    await expect(page.locator('#vpn-client-certificate')).toHaveValue('MANUAL_CERT_FIXTURE');
    await expect(page.locator('#vpn-private-key')).toHaveValue('MANUAL_KEY_FIXTURE');
    await page.evaluate(() => { window.ternestTheme.set('light'); window.ternestI18n.set('zh-CN'); });
    await fs.mkdir(path.join(__dirname, '../artifacts'), { recursive: true });
    await page.evaluate(() => { content.scrollTop = 0; });
    await page.screenshot({ path: path.join(__dirname, '../artifacts/vpn-manual-ovpn.png'), scale: 'css' });
    await save();
    let manualRecord = (await call('status')).records.find(item => item.type === 'vpn');
    expect(manualRecord.value.endpoints).toEqual(['manual.example.com:443']);
    expect(manualRecord.value.hasPassword).toBe(true);
    expect(manualRecord.value.config).toBeUndefined();
    expect(JSON.stringify(await call('status'))).not.toMatch(/MANUAL_SAVED_SECRET|MANUAL_TLS_FIXTURE/);
    expect((await stored(manualRecord.id)).config).toContain('proto tcp-client');
    expect((await stored(manualRecord.id)).config).toContain('<tls-crypt>\nMANUAL_TLS_FIXTURE');
    expect(await fs.readFile(path.join(root, 'vault/local.vault'), 'utf8')).not.toMatch(/MANUAL_SAVED_SECRET|MANUAL_TLS_FIXTURE/);
    await removeManual(manualRecord.id);
    await manual();
    await page.locator('#vpn-protocol').selectOption('wireguard');
    await expect(page.locator('#vpn-username')).toHaveCount(0);
    await expect(page.locator('#vpn-peer-options')).not.toHaveAttribute('open');
    await expect(page.locator('#vpn-keepalive')).toHaveValue('25');
    await page.locator('#vpn-name').fill('Manual tunnel');
    await page.locator('#vpn-wg-private-key').fill(wgKey);
    await checkPasswordField(page, '#vpn-wg-private-key');
    await page.locator('#vpn-addresses').fill('10.30.0.2/32');
    await page.locator('#vpn-peer-public-key').fill(Buffer.alloc(32, 2).toString('base64'));
    await page.locator('#vpn-endpoint').fill('manual.example.com:51820');
    await page.locator('#vpn-allowed-i-ps').fill('10.30.0.0/24');
    await page.locator('#vpn-peer-options summary').click();
    const presharedKey = Buffer.alloc(32, 3).toString('base64');
    await page.locator('#vpn-preshared-key').fill(presharedKey);
    await checkPasswordField(page, '#vpn-preshared-key');
    await page.locator('#vpn-peer-options summary').click();
    await page.locator('#vpn-mode').selectOption('text');
    await page.locator('#vpn-mode').selectOption('fields');
    await expect(page.locator('#vpn-peer-options')).not.toHaveAttribute('open');
    await expect(page.locator('#vpn-preshared-key')).toHaveValue(presharedKey);
    await page.evaluate(() => { content.scrollTop = 0; });
    await page.screenshot({ path: path.join(__dirname, '../artifacts/vpn-manual-wireguard.png'), scale: 'css' });
    await save();
    manualRecord = (await call('status')).records.find(item => item.type === 'vpn');
    expect(manualRecord.value.protocol).toBe('wireguard');
    expect((await stored(manualRecord.id)).config).toContain('AllowedIPs = 10.30.0.0/24');
    expect((await stored(manualRecord.id)).config).toContain('PersistentKeepalive = 25');
    expect((await stored(manualRecord.id)).config).toContain(`PresharedKey = ${presharedKey}`);
    expect(JSON.stringify(await call('status'))).not.toContain(wgKey);
    await removeManual(manualRecord.id);
    await manual();
    await page.locator('#vpn-mode').selectOption('text');
    await page.locator('#vpn-name').fill('Manual text');
    await page.locator('#vpn-config').fill(configuration + 'up /tmp/untrusted-script\n');
    await page.locator('#vpn-form [type=submit]').click();
    await expect(page.locator('#vpn-form-error')).toContainText('VPN');
    await expect(page.locator('#vpn-config')).toHaveValue(configuration + 'up /tmp/untrusted-script\n');
    expect((await call('status')).records.filter(item => item.type === 'vpn')).toHaveLength(0);
    await page.locator('#vpn-config').fill(configuration);
    await page.evaluate(() => window.ternestI18n.set('en'));
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(740, 700));
    await expect(page.locator('.panel h2')).toHaveText('Add VPN manually');
    await expect(page.locator('#vpn-config')).toHaveValue(configuration);
    await expect(page.locator('#vpn-mode option[value=text]')).toHaveText('Full configuration text');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.evaluate(() => window.ternestTheme.set('dark'));
    await page.screenshot({ path: path.join(__dirname, '../artifacts/vpn-manual-text-740.png'), scale: 'css' });
    await page.evaluate(() => { window.ternestTheme.set('light'); window.ternestI18n.set('zh-CN'); });
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1440, 900));
    await save();
    manualRecord = (await call('status')).records.find(item => item.type === 'vpn');
    expect((await stored(manualRecord.id)).config).toContain('remote-cert-tls server');
    await removeManual(manualRecord.id);
    const beforeRejected = (await call('status')).records.filter(item => item.type === 'vpn').length;
    expect((await page.evaluate(() => window.ternest.call('vpnSave', { manual: true, value: { name: 'Invalid', protocol: 'ovpn', mode: 'text', config: 'client\nup /tmp/untrusted\n' } }))).ok).toBe(false);
    expect((await page.evaluate(() => window.ternest.call('vpnSave', { manual: true, id: 'missing', value: { name: 'Invalid' } }))).ok).toBe(false);
    expect((await call('status')).records.filter(item => item.type === 'vpn')).toHaveLength(beforeRejected);
    await manual();
    await page.locator('#vpn-password').fill('DRAFT_SECRET_FIXTURE');
    await page.locator('#vpn-ca').fill('DRAFT_CA_FIXTURE');
    await call('lock'); await expect(page.locator('#unlock-form')).toBeVisible();
    expect((await page.evaluate(() => window.ternest.call('vpnSave', { manual: true, value: {} }))).ok).toBe(false);
    expect(await page.evaluate(() => vpnDraft)).toBe(null);
    expect(await page.evaluate(() => document.body.innerHTML)).not.toContain('DRAFT_SECRET_FIXTURE');
    await page.locator('#vault-password').fill('correct horse battery staple'); await page.locator('#unlock-form [type=submit]').click();
    await expect(page.locator('.empty')).toBeVisible();
    await manual(); await expect(page.locator('#vpn-password')).toHaveValue('');
    await expect(page.locator('#vpn-ca')).toHaveValue('');
    await page.locator('[data-vpn-action=cancel]').click();
    await importProfile(profile);
    expect((await call('status')).records.filter(item => item.type === 'vpn')).toHaveLength(0);
    await expect(page.locator('#vpn-save-password')).not.toBeChecked();
    expect(await page.evaluate(() => document.body.textContent.includes('PRIVATE_TEST_MATERIAL'))).toBe(false);
    await page.locator('[data-vpn-action=cancel]').click();
    await expect(page.locator('.empty')).toBeVisible();
    await importProfile(profile);
    await page.locator('#vpn-name').fill('Private network');
    await page.locator('#vpn-username').fill('vpn-user');
    await page.locator('#vpn-password').fill('UNSAVED_PASSWORD_FIXTURE');
    await save();
    const record = (await call('status')).records.find(item => item.type === 'vpn');
    expect(record.value.config).toBeUndefined(); expect(record.value.password).toBeUndefined();
    expect(record.value.username).toBe('vpn-user'); expect(record.value.hasPassword).toBe(false);
    expect((await stored(record.id)).password).toBe('');
    await expect(page.locator('.vpn-inspector .inspector-title')).toHaveText('Private network');
    await edit(record.id);
    await expect(page.locator('#vpn-password')).toHaveValue('');
    await page.locator('#vpn-password').fill('SAVED_PASSWORD_FIXTURE');
    await page.locator('#vpn-save-password').check(); await save();
    expect((await stored(record.id)).password).toBe('SAVED_PASSWORD_FIXTURE');
    const safe = (await call('status')).records.find(item => item.id === record.id).value;
    expect(safe.hasPassword).toBe(true); expect(safe.password).toBeUndefined();
    expect(JSON.stringify(await call('status'))).not.toContain('SAVED_PASSWORD_FIXTURE');
    expect(await fs.readFile(path.join(root, 'vault/local.vault'), 'utf8')).not.toContain('SAVED_PASSWORD_FIXTURE');
    await edit(record.id); await page.locator('#vpn-name').fill('Private network renamed'); await save();
    expect((await stored(record.id)).password).toBe('SAVED_PASSWORD_FIXTURE');
    await edit(record.id); await page.locator('#vpn-save-password').uncheck(); await save();
    expect((await stored(record.id)).password).toBe('');
    await importProfile(wgProfile); await expect(page.locator('#vpn-username')).toHaveCount(0); await save();
    const wireguard = (await call('status')).records.find(item => item.value.protocol === 'wireguard');
    expect(JSON.stringify(await call('status'))).not.toContain(wgKey);
    await page.locator(`tr[data-vpn-id="${record.id}"]`).click();
    await expect(page.locator('.vpn-inspector .inspector-title')).toHaveText('Private network renamed');
    await page.locator(`tr[data-vpn-id="${record.id}"]`).focus();
    const rowIds = await page.locator('.vpn-table tbody tr').evaluateAll(rows => rows.map(row => row.dataset.vpnId));
    await page.keyboard.press(rowIds.indexOf(record.id) < rowIds.indexOf(wireguard.id) ? 'ArrowDown' : 'ArrowUp');
    await expect(page.locator('.vpn-inspector .inspector-title')).toHaveText('Private WG');
    await page.locator('#search').fill('no-such-profile');
    await expect(page.locator('.empty')).toContainText('没有匹配的 VPN 配置');
    await expect(page.locator('.vpn-inspector')).toHaveCount(0);
    await page.locator('#search').press('Escape'); await expect(page.locator('.vpn-table tbody tr')).toHaveCount(2);
    await fs.writeFile(profile, configuration + 'up /tmp/untrusted-script\n');
    await app.evaluate(({ dialog }, filename) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [filename] }); }, profile);
    await page.locator('#new-button').click(); await expect(page.locator('#toast')).toContainText('VPN');
    expect((await call('status')).records.filter(item => item.type === 'vpn')).toHaveLength(2);
    await page.locator('#lock-button').click(); await expect(page.locator('#unlock-form')).toBeVisible();
    expect((await page.evaluate(() => window.ternest.call('vpnSave', { id: 'invalid' }))).ok).toBe(false);
    await page.locator('#vault-password').fill('correct horse battery staple'); await page.locator('#unlock-form [type=submit]').click();
    await expect(page.locator('.vpn-table tbody tr')).toHaveCount(2);
    await page.evaluate(() => {
      const original = call;
      // Connection events below are UI fixtures; installed host engines must not
      // decide whether the simulated failed connection can be retried.
      window.vpnTestRuntimes = {
        ovpn: { supported: true, available: false },
        wireguard: { supported: true, available: false }
      };
      call = async (action, payload) => {
        if (action === 'vpnStatus') { const result = await original(action, payload); return { ...result, runtimes: window.vpnTestRuntimes, connection: window.vpnTestSnapshot || result.connection }; }
        if (action === 'vpnAuthorize') { window.vpnTestAuthorization = payload; return { ...window.vpnTestSnapshot, authorization: null, active: !payload.cancel, state: payload.cancel ? 'disconnected' : 'connecting' }; }
        return original(action, payload);
      };
      renderVpn();
    });
    await expect.poll(() => page.evaluate(() => vpnEngines?.ovpn?.available)).toBe(false);
    await expect(page.locator(`tr[data-vpn-id="${record.id}"] [data-vpn-action=connect]`)).toBeDisabled();
    await page.evaluate(() => {
      window.vpnTestRuntimes.ovpn.available = true;
      renderVpn();
    });
    await expect(page.locator(`tr[data-vpn-id="${record.id}"] [data-vpn-action=connect]`)).toBeEnabled();
    async function connectionEvent(patch) {
      const snapshot = { event: 'vpn', id: record.id, protocol: 'ovpn', state: 'disconnected', active: false, output: '', error: '', ...patch };
      await page.evaluate(value => { window.vpnTestSnapshot = value; }, snapshot);
      await app.evaluate(({ BrowserWindow }, value) => BrowserWindow.getAllWindows()[0].webContents.send('ternest:event', value), snapshot);
      if (snapshot.active || (snapshot.state === 'error' || snapshot.error) && await page.evaluate(id => Boolean(record('vpn', id)), snapshot.id)) await expect(page.locator('.vpn-hero')).toHaveAttribute('data-vpn-state', snapshot.state);
      else await expect(page.locator('.vpn-hero')).toHaveCount(0);
    }
    if (process.platform === 'darwin') {
      await expect(page.locator('.vpn-helper')).toHaveCount(0);
      await expect(page.locator('#modal-input')).toHaveCount(0);
      await connectionEvent({ state: 'connecting', active: true, authorization: { token: 'admin-dialog-fixture' } });
      await expect(page.locator('dialog h2')).toHaveText('macOS 管理员授权');
      await expect(page.locator('#modal-input')).toHaveAttribute('type', 'password');
      await expect(page.locator('#modal-input')).toBeFocused();
      await checkPasswordField(page, '#modal-input');
      await expect(page.locator('#vpn-console-panel')).toBeVisible();
      await page.locator('#modal-input').fill('LOCAL_ADMIN_DIALOG_FIXTURE');
      await page.locator('dialog [value=accept]').click();
      await expect.poll(() => page.evaluate(() => window.vpnTestAuthorization?.password)).toBe('LOCAL_ADMIN_DIALOG_FIXTURE');
      await expect(page.locator('dialog')).toHaveCount(0);
      expect(await page.evaluate(() => vpnConnection.output.includes('LOCAL_ADMIN_DIALOG_FIXTURE'))).toBe(false);
      await connectionEvent({ state: 'connecting', active: true, authorization: { token: 'admin-enter-fixture' } });
      await page.locator('#modal-input').fill('LOCAL_ADMIN_ENTER_FIXTURE');
      await page.locator('#modal-input').press('Enter');
      await expect.poll(() => page.evaluate(() => window.vpnTestAuthorization?.token)).toBe('admin-enter-fixture');
      expect(await page.evaluate(() => window.vpnTestAuthorization)).toEqual({ token: 'admin-enter-fixture', password: 'LOCAL_ADMIN_ENTER_FIXTURE' });
      await expect(page.locator('dialog')).toHaveCount(0);
      expect(await page.evaluate(() => vpnConnection.output.includes('LOCAL_ADMIN_ENTER_FIXTURE'))).toBe(false);
      await connectionEvent({ state: 'connecting', active: true, authorization: { token: 'admin-cancel-keyboard-fixture' } });
      await page.locator('#modal-input').fill('NEVER_SUBMIT_CANCEL_FIXTURE');
      await page.locator('dialog [value=cancel]').focus();
      await page.keyboard.press('Enter');
      await expect.poll(() => page.evaluate(() => window.vpnTestAuthorization?.token)).toBe('admin-cancel-keyboard-fixture');
      expect(await page.evaluate(() => window.vpnTestAuthorization)).toEqual({ token: 'admin-cancel-keyboard-fixture', cancel: true });
      await connectionEvent({ state: 'connecting', active: true, authorization: { token: 'admin-retry-fixture' } });
      await expect(page.locator('#modal-input')).toHaveValue('');
      await expect(page.locator('#modal-input')).toHaveAttribute('type', 'password');
      await page.locator('dialog [value=cancel]').click();
      await expect.poll(() => page.evaluate(() => window.vpnTestAuthorization?.token)).toBe('admin-retry-fixture');
      expect(await page.evaluate(() => window.vpnTestAuthorization)).toEqual({ token: 'admin-retry-fixture', cancel: true });
      await connectionEvent({ state: 'disconnected' });
      await connectionEvent({ state: 'connecting', active: true, authorization: { token: 'admin-expired-fixture' } });
      await expect(page.locator('dialog')).toBeVisible();
      await connectionEvent({ state: 'error', error: 'VPN 进程已退出，请检查授权终端和网络状态' });
      await expect(page.locator('dialog')).toHaveCount(0);
      await connectionEvent({ state: 'connecting', active: true, authorization: { token: 'admin-lock-fixture' } });
      await call('lock'); await expect(page.locator('#unlock-form')).toBeVisible();
      await expect(page.locator('dialog')).toHaveCount(0);
      expect(await page.evaluate(() => window.vpnTestAuthorization?.token)).toBe('admin-retry-fixture');
      await page.locator('#vault-password').fill('correct horse battery staple'); await page.locator('#unlock-form [type=submit]').click();
      await expect(page.locator('dialog')).toBeVisible();
      await expect(page.locator('#modal-input')).toHaveValue('');
      await connectionEvent({ state: 'disconnected' });
      await expect(page.locator('dialog')).toHaveCount(0);
    }
    await connectionEvent({ state: 'connecting', active: true, output: 'Administrator password: ' });
    await expect(page.locator('#vpn-connection-state')).toHaveText('正在连接 / 等待授权');
    await expect(page.locator('#vpn-console-panel')).toBeVisible();
    await expect(page.locator('.vpn-hero [data-vpn-action=console]')).toHaveAttribute('aria-expanded', 'true');
    await expect(page.locator('.vpn-hero [data-vpn-action=console]')).toBeDisabled();
    await page.locator('#vpn-terminal .xterm-helper-textarea').focus();
    await expect(page.locator('#vpn-terminal .xterm-helper-textarea')).toBeFocused();
    expect(await page.locator('.vpn-hero #vpn-console-panel').count()).toBe(1);
    await page.evaluate(() => { window.vpnTestTerminal = vpnTerminal; });
    await connectionEvent({ state: 'connected', active: true, data: 'Tunnel ready\r\n', output: 'Tunnel ready\r\n' });
    expect(await page.evaluate(() => vpnTerminal === window.vpnTestTerminal)).toBe(true);
    await expect(page.locator('#vpn-console-panel')).toBeHidden();
    await expect(page.locator('.vpn-hero [data-vpn-action=console]')).toBeEnabled();
    await expect(page.locator('.vpn-hero [data-vpn-action=console]')).toBeFocused();
    await expect(page.locator('#vpn-connection-state')).toHaveText('已连接');
    expect((await page.locator('.vpn-hero').boundingBox()).height).toBeLessThan(180);
    await page.locator('[data-vpn-action=console]').click(); await expect(page.locator('#vpn-console-panel')).toBeVisible();
    expect(await page.evaluate(() => vpnTerminal === window.vpnTestTerminal)).toBe(true);
    await connectionEvent({ state: 'connected', active: true, data: 'Keepalive\r\n', output: 'Tunnel ready\r\nKeepalive\r\n' });
    await expect(page.locator('#vpn-console-panel')).toBeVisible();
    await connectionEvent({ state: 'connecting', active: true, output: 'Reconnecting\r\n' });
    await expect(page.locator('#vpn-console-panel')).toBeVisible();
    await connectionEvent({ state: 'error', output: 'AUTH_FAILED\r\n', data: 'AUTH_FAILED\r\n', error: 'VPN 认证失败，请检查凭据' });
    await expect(page.locator('#vpn-console-panel')).toBeVisible();
    await expect(page.locator('#vpn-error')).toContainText('VPN 认证失败');
    await expect(page.locator('.vpn-hero [data-vpn-action=connect]')).toBeEnabled();
    expect(await page.evaluate(() => vpnTerminal === window.vpnTestTerminal)).toBe(true);
    await expect.poll(() => page.evaluate(() => {
      const buffer = vpnTerminal.buffer.active;
      return Array.from({ length: buffer.length }, (_value, index) => buffer.getLine(index).translateToString()).join('\n');
    })).toContain('AUTH_FAILED');
    await connectionEvent({ state: 'connecting', active: true });
    await expect(page.locator('#vpn-console-panel')).toBeVisible();
    await connectionEvent({ state: 'connected', active: true });
    await expect(page.locator('#vpn-console-panel')).toBeHidden();
    await page.locator('[data-vpn-action=console]').click();
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1440, 900));
    await fs.mkdir(path.join(__dirname, '../artifacts'), { recursive: true });
    await page.evaluate(() => { content.scrollTop = 0; });
    await page.screenshot({ path: path.join(__dirname, '../artifacts/vpn.png'), scale: 'css' });
    expect((await page.locator('.vpn-hero').boundingBox()).height).toBeLessThan(430);
    expect((await page.locator('.vpn-table thead').boundingBox()).y).toBeLessThan(700);
    await connectionEvent({ state: 'disconnecting', active: true });
    await expect(page.locator('.vpn-hero [data-vpn-action=disconnect]')).toBeDisabled();
    await connectionEvent({ id: wireguard.id, protocol: 'wireguard', state: 'connected', active: true });
    await expect(page.locator('#vpn-connection-state')).toHaveText('隧道已启用');
    await expect(page.locator('#vpn-state-description')).toContainText('尚未确认服务器握手');
    await connectionEvent({ id: wireguard.id, protocol: 'wireguard', state: 'error', active: true, error: 'VPN 清理失败，请重试断开并检查授权终端' });
    await expect(page.locator('.vpn-hero [data-vpn-action=disconnect]')).toHaveText('重试断开');
    await expect(page.locator('#vpn-error')).toContainText('清理失败');
    await expect(page.locator('#vpn-console-panel')).toBeVisible();
    await page.evaluate(() => window.ternestTheme.set('dark'));
    await page.screenshot({ path: path.join(__dirname, '../artifacts/vpn-error-dark.png'), scale: 'css' });
    await page.evaluate(() => window.ternestI18n.set('en'));
    await connectionEvent({ state: 'connecting', active: true });
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(740, 700));
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect(await page.locator('.vpn-hero').evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
    await page.screenshot({ path: path.join(__dirname, '../artifacts/vpn-connecting-740.png'), scale: 'css' });
    if (process.platform === 'darwin') {
      await expect(page.locator('.vpn-helper')).toHaveCount(0);
      await connectionEvent({ state: 'connecting', active: true, authorization: { token: 'admin-english-fixture' } });
      await expect(page.locator('dialog h2')).toHaveText('macOS administrator authorization');
      await checkPasswordField(page, '#modal-input', 'en');
      await expect(page.locator('#modal-input')).toHaveValue('');
      expect(await page.locator('dialog').evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
      await page.screenshot({ path: path.join(__dirname, '../artifacts/vpn-authorization-740.png'), scale: 'css' });
      await page.locator('#modal-input').fill('LOCAL_ADMIN_ENGLISH_ENTER_FIXTURE');
      await page.locator('#modal-input').press('Enter');
      await expect.poll(() => page.evaluate(() => window.vpnTestAuthorization?.token)).toBe('admin-english-fixture');
      expect(await page.evaluate(() => window.vpnTestAuthorization)).toEqual({ token: 'admin-english-fixture', password: 'LOCAL_ADMIN_ENGLISH_ENTER_FIXTURE' });
      await expect(page.locator('dialog')).toHaveCount(0);
      await connectionEvent({ state: 'connecting', active: true, authorization: { token: 'admin-english-escape-fixture' } });
      await expect(page.locator('#modal-input')).toHaveValue('');
      await page.keyboard.press('Escape');
      await expect.poll(() => page.evaluate(() => window.vpnTestAuthorization?.token)).toBe('admin-english-escape-fixture');
      expect(await page.evaluate(() => window.vpnTestAuthorization)).toEqual({ token: 'admin-english-escape-fixture', cancel: true });
    }
    await connectionEvent({ state: 'disconnected' });
    await expect(page.locator('#vpn-error')).toBeHidden();
    await expect(page.locator('#vpn-console-panel')).toBeHidden();
    await page.locator(`.vpn-table [data-vpn-action=remove][data-id="${record.id}"]`).click();
    await page.locator('dialog [value=accept]').click();
    await expect(page.locator('.vpn-table tbody tr')).toHaveCount(1);
    await page.locator(`.vpn-table [data-vpn-action=remove][data-id="${wireguard.id}"]`).click();
    await page.locator('dialog [value=accept]').click();
    await expect(page.locator('.empty')).toBeVisible();
    await expect(page.locator('.vpn-hero')).toHaveCount(0);
    await connectionEvent({ state: 'error', error: 'VPN 进程已退出，请检查授权终端和网络状态' });
    await expect(page.locator('.empty')).toBeVisible();
    expect(errors).toEqual([]);
    console.log(JSON.stringify({ result: 'passed', checks: ['shared toolbar, full empty state, searchable keyboard-selected list and inspector', 'staged import saves only on submit and cancel leaves no profile', 'manual account and WireGuard fields save canonical encrypted profiles; raw text shares validation', 'manual cancel creates no record; invalid and locked saves are rejected; lock clears draft secrets', 'manual protocol changes, English, light/dark themes and narrow text form preserve input', 'optional encrypted password, clear and blank-preserve semantics', 'password and private material absent from public state', 'WireGuard omits account fields', 'card remains after failure and hides after clean disconnect and deleting all profiles', 'connecting keeps console expanded, success collapses it, failure preserves terminal output', 'password dialog restored with system helper controls hidden by default', 'administrator password submit, retry, cancel, lock clearing and English modal', 'terminal instance and buffer retained; success returns focus to console toggle', 'cleanup failures, protocol-specific status, bilingual modal, themes and 740px layout'], limitation: 'Connection events are simulated; no real VPN or administrator elevation' }, null, 2));
  } finally { if (app) await app.close(); await fs.rm(root, { recursive: true, force: true }); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
