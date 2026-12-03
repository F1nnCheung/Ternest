const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { build } = require('./build-mac-vpn.cjs');
const { vpnProfile } = require('../lib/vpn.cjs');

if (process.platform !== 'darwin') {
  console.log('Native macOS helper checks require macOS');
  process.exit(0);
}
const bundle = build(process.arch);
const executable = path.join(bundle, 'Contents/MacOS/TernestVPNBridge');
const helper = path.join(bundle, 'Contents/Library/LaunchServices/Ternest VPN Helper.app/Contents/MacOS/TernestVPNHelper');
const run = (mode, input) => JSON.parse(execFileSync(executable, [mode], { input: input && JSON.stringify(input), encoding: 'utf8', timeout: 15000 }));
assert.equal(run('status').status, 'signing-required');
assert.throws(() => execFileSync(executable, ['register'], { encoding: 'utf8', timeout: 5000 }), error => JSON.parse(error.stdout).error === 'signing-required');
assert.throws(() => execFileSync(helper, ['daemon'], { encoding: 'utf8', timeout: 5000 }), error => error.status === 77);
const base = 'client\ndev tun\nremote vpn.example.com 1194\nauth-user-pass\n<ca>\nTEST_CERTIFICATE\n</ca>\n';
const profile = vpnProfile({ name: 'Native', config: base });
assert.equal(run('validate', profile).valid, true);
for (const option of ['up /tmp/script', 'plugin /tmp/plugin', 'config /tmp/nested', 'auth-user-pass /tmp/password', 'script-security 2', 'dev tap', 'remote-cert-tls client', 'log /tmp/log', 'management 127.0.0.1 7777', 'setenv PATH /tmp']) assert.equal(run('validate', { ...profile, config: profile.config + option + '\n' }).valid, false, option);
const key = Buffer.alloc(32, 1).toString('base64');
const wireguard = vpnProfile({ name: 'Native', config: `[Interface]\nPrivateKey = ${key}\nAddress = 10.0.0.2/32\n[Peer]\nPublicKey = ${key}\nAllowedIPs = 10.0.0.0/24\nEndpoint = vpn.example.com:51820\n` });
assert.equal(run('validate', wireguard).valid, true);
for (const setting of ['PostUp = touch /tmp/unsafe', 'PreDown = unsafe', 'SaveConfig = true', 'DNS = $(touch /tmp/unsafe)', 'DNS = 10.0.0.1; touch /tmp/unsafe', 'Table = 100', 'Address = `id`']) assert.equal(run('validate', { ...wireguard, config: wireguard.config + setting + '\n' }).valid, false, setting);
for (const value of [{ protocol: 'ovpn', config: 1 }, { protocol: 'invalid', config: base }, { ...profile, config: profile.config + '\x00' }]) assert.equal(run('validate', value).valid, false);
assert.deepEqual(run('self-test'), { ready: true, cleanupFailed: true, removed: true, exitCode: 0, protectedSystem: true, rejectsUserDirectory: true });
assert.match(fs.readFileSync(path.join(bundle, 'Contents/Library/LaunchDaemons/io.github.F1nnCheung.Ternest.vpn.plist'), 'utf8'), /BundleProgram/);
console.log(JSON.stringify({ result: 'passed', checks: ['native compiler and bundled service metadata', 'unsigned build cannot register or run a privileged daemon', 'native constrained profile validation rejects script and file directives', 'real unprivileged PTY lifecycle, cleanup failure, retry and temporary file removal'], limitation: 'No ServiceManagement registration, system authorization, Touch ID, root execution or real network connection was performed' }, null, 2));
