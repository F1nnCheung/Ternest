const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFileSync } = require('node:child_process');
const { createRequire } = require('node:module');
const requireApplication = createRequire(path.join(process.env.TERNEST_TEST_APP_ARCHIVE || path.resolve('.'), 'package.json'));
const { MacPasswordVpnSession } = requireApplication('./lib/mac-vpn-password.cjs');
const { VpnConnection } = requireApplication('./lib/vpn.cjs');

const executable = process.env.TERNEST_TEST_OPENVPN || '/usr/local/opt/openvpn/sbin/openvpn';
for (const stage of ['username', 'password']) {
  test(`real OpenVPN can disconnect while waiting for ${stage} without VPN credentials`, { skip: process.platform !== 'darwin' || !fsSync.existsSync(executable), timeout: 15000 }, async context => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ternest-auth-stop-'));
    const certificate = path.join(root, 'ca.crt');
    execFileSync('/usr/bin/openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', path.join(root, 'key'), '-out', certificate, '-days', '1', '-subj', '/CN=localhost-test'], { stdio: 'ignore' });
    const config = `client\ndev tun\nproto tcp-client\nremote 127.0.0.1 9\nauth-user-pass\n<ca>\n${await fs.readFile(certificate, 'utf8')}</ca>\n`;
    let session;
    const connection = new VpnConnection({
      runtime: async () => ({ platform: 'darwin', supported: true, available: true, authorizationMode: 'password', executable, searchPath: '/usr/bin:/bin:/usr/sbin:/sbin' }),
      passwordSession: options => {
        session = new MacPasswordVpnSession({ spawn(_sudo, args, settings) {
          // Run only this test's rootless engine/supervisor; never execute sudo.
          const command = args.slice(args.indexOf('--') + 1);
          return requireApplication('node-pty').spawn(command[0], command.slice(1), settings);
        } });
        // Production validates tun profiles; this rootless test never opens a TUN.
        return session.start({ ...options, profile: { ...options.profile, config: options.profile.config.replace('dev tun', 'dev null') } });
      },
      notify() {}
    });
    context.after(async () => {
      if (connection.terminal) await connection.disconnect().catch(() => {});
      await fs.rm(root, { recursive: true, force: true });
    });
    await connection.connect('test', { name: 'Rootless test', config });
    async function waitPrompt(text) {
      const deadline = Date.now() + 5000;
      while (!connection.snapshot().output.includes(text)) {
        if (Date.now() > deadline) throw new Error('Missing auth prompt: ' + connection.snapshot().output);
        await new Promise(resolve => setTimeout(resolve, 10));
      }
    }
    await waitPrompt('Enter Auth Username:');
    if (stage === 'password') { connection.input('local-test-user\r'); await waitPrompt('Enter Auth Password:'); }
    const directory = session.directory;
    const stopping = connection.disconnect();
    assert.equal(connection.snapshot().state, 'disconnecting');
    await stopping;
    assert.equal(connection.snapshot().active, false);
    assert.equal(connection.snapshot().state, 'disconnected');
    assert.equal(connection.snapshot().error, '');
    await assert.rejects(fs.access(directory));
    assert.doesNotMatch(connection.snapshot().output, /VPN 尚未退出/);
  });
}
