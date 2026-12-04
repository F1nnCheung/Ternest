const { _electron: electron, expect } = require('@playwright/test');
const { Server, utils } = require('ssh2');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const makeKey = () => crypto.generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs1', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } }).privateKey;

async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ternest-security-'));
  const clientKey = makeKey();
  const parsed = utils.parseKey(clientKey);
  const keyFile = path.join(root, 'id_rsa'); await fs.writeFile(keyFile, clientKey, { mode: 0o600 });
  let authenticationCount = 0;
  let impostorAuthenticationCount = 0;
  let server;
  let app;
  async function listen(port, impersonating = false) {
    server = new Server({ hostKeys: [makeKey()] }, client => {
      client.on('error', () => {});
      client.on('authentication', context => {
        if (impersonating) { impostorAuthenticationCount++; return context.reject(); }
        if (context.method === 'publickey' && context.username === 'tester' && context.key.data.equals(parsed.getPublicSSH()) && (!context.signature || parsed.verify(context.blob, context.signature, context.hashAlgo))) {
          if (context.signature) authenticationCount++;
          context.accept();
        } else context.reject();
      });
      client.on('ready', () => client.on('session', accept => {
        const session = accept(); session.on('pty', acceptPty => acceptPty());
        session.on('shell', acceptShell => acceptShell().write('KEY_AUTH_OK\r\n'));
      }));
    });
    await new Promise(resolve => server.listen(port, '127.0.0.1', resolve));
    return server.address().port;
  }
  try {
    const port = await listen(0);
    app = await electron.launch({ executablePath: process.env.TERNEST_TEST_EXECUTABLE || undefined, args: process.env.TERNEST_TEST_EXECUTABLE ? [`--data-dir=${path.join(root, 'profile')}`] : [path.join(__dirname, 'electron-test.cjs')], env: { ...process.env, TERNEST_TEST_PROFILE: path.join(root, 'profile') }, timeout: 60000 });
    const page = await app.firstWindow(); await page.waitForSelector('#content > *');
    async function call(action, payload = {}) {
      const result = await page.evaluate(async ({ action, payload }) => window.ternest.call(action, payload), { action, payload });
      if (!result.ok) throw new Error(result.error);
      return result.data;
    }
    await call('create', { question: '我第一所学校的名称是什么？', answer: 'isolated-test-answer', password: 'correct horse battery staple' });
    await app.evaluate(({ dialog }, filename) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [filename] }); }, keyFile);
    const imported = await call('importKey');
    const key = imported.records.find(record => record.type === 'key');
    if (!key || JSON.stringify(imported).includes('BEGIN RSA PRIVATE KEY')) throw new Error('Private key leaked to renderer');
    const saved = await call('save', { type: 'host', value: { name: 'Key auth test', address: '127.0.0.1', port, username: 'tester', auth: 'key', keyId: key.id } });
    const hostId = saved.records.find(record => record.type === 'host').id;
    await page.evaluate(() => { window.securityEvents = []; window.ternest.subscribe(message => window.securityEvents.push(message)); });
    const events = () => page.evaluate(() => window.securityEvents);
    let connected = await call('connect', { id: hostId });
    await expect.poll(async () => (await events()).some(event => event.event === 'trust' && event.id === connected.id)).toBe(true);
    let prompt = (await events()).find(event => event.event === 'trust' && event.id === connected.id);
    if (authenticationCount !== 0) throw new Error('Authentication sent before host trust');
    await call('trust', { token: prompt.token, accept: false });
    await expect.poll(async () => (await events()).some(event => event.event === 'disconnected' && event.id === connected.id)).toBe(true);
    if (authenticationCount !== 0) throw new Error('Rejected fingerprint still authenticated');
    connected = await call('connect', { id: hostId });
    await expect.poll(async () => (await events()).some(event => event.event === 'trust' && event.id === connected.id)).toBe(true);
    prompt = (await events()).find(event => event.event === 'trust' && event.id === connected.id);
    await call('trust', { token: prompt.token, accept: true });
    await expect.poll(async () => (await events()).some(event => event.event === 'connected' && event.id === connected.id)).toBe(true);
    if (authenticationCount !== 1) throw new Error('RSA signature authentication failed');
    await call('disconnect', { id: connected.id });
    await new Promise(resolve => server.close(resolve));
    await listen(port, true);
    connected = await call('connect', { id: hostId });
    await expect.poll(async () => (await events()).some(event => event.event === 'error' && event.id === connected.id && event.message.includes('指纹发生变化'))).toBe(true);
    await expect.poll(async () => (await events()).some(event => event.event === 'disconnected' && event.id === connected.id)).toBe(true);
    if (impostorAuthenticationCount !== 0) throw new Error('Credentials sent to changed host key');
    console.log(JSON.stringify({ result: 'passed', checks: ['private key import', 'private key absent from renderer', 'no authentication before host trust', 'reject fingerprint prevents authentication', 'RSA signature authentication', 'changed server fingerprint blocks connection before authentication'] }, null, 2));
  } finally {
    if (app) await app.close();
    if (server) await new Promise(resolve => server.close(resolve));
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
