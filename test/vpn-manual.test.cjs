const test = require('node:test');
const assert = require('node:assert/strict');
const { manualVpnProfile } = require('../lib/vpn-manual.cjs');
const { vpnProfile } = require('../lib/vpn.cjs');

const account = { name: 'Manual', protocol: 'ovpn', mode: 'fields', server: 'vpn.example.com', port: '1194', transport: 'udp', authentication: 'account', ca: 'CA_TEST_MATERIAL', tlsProtection: 'none', username: 'vpn-user', password: '', savePassword: false };
const key = Buffer.alloc(32, 1).toString('base64');
const tunnel = { name: 'Manual WG', protocol: 'wireguard', mode: 'fields', wgPrivateKey: key, addresses: '10.0.0.2/32, fd00::2/128', dns: '10.0.0.1', peerPublicKey: Buffer.alloc(32, 2).toString('base64'), endpoint: '[2001:db8::1]:51820', allowedIPs: '10.0.0.0/24, ::/0', keepalive: '25' };

test('manual account fields produce the same constrained canonical profile as imported text', () => {
  const value = manualVpnProfile(account);
  assert.deepEqual(value.endpoints, ['vpn.example.com:1194']);
  assert.match(value.config, /auth-user-pass\n/);
  assert.match(value.config, /remote-cert-tls server/);
  assert.deepEqual(vpnProfile(value), value);
  const text = manualVpnProfile({ ...account, mode: 'text', config: value.config });
  assert.deepEqual(text, value);
  const tcp = manualVpnProfile({ ...account, server: '2001:db8::1', port: '443', transport: 'tcp6-client', serverName: 'vpn.example.com' });
  assert.match(tcp.config, /proto tcp6-client/);
  assert.match(tcp.config, /verify-x509-name "vpn.example.com" name/);
});

test('manual certificate profiles require a paired client identity and explicit TLS protection', () => {
  const value = manualVpnProfile({ ...account, authentication: 'certificate', clientCertificate: 'CLIENT_TEST_MATERIAL', privateKey: 'PRIVATE_TEST_MATERIAL', tlsProtection: 'tls-auth', tlsKey: 'TLS_TEST_MATERIAL', keyDirection: '1' });
  assert.doesNotMatch(value.config, /auth-user-pass/);
  assert.match(value.config, /<cert>\nCLIENT_TEST_MATERIAL/);
  assert.match(value.config, /<key>\nPRIVATE_TEST_MATERIAL/);
  assert.match(value.config, /<tls-auth>/);
  assert.match(value.config, /key-direction 1/);
  assert.match(manualVpnProfile({ ...account, tlsProtection: 'tls-crypt', tlsKey: 'TLS_TEST_MATERIAL' }).config, /<tls-crypt>/);
  for (const extra of [{ authentication: 'certificate' }, { clientCertificate: 'CERT_TEST' }, { privateKey: 'KEY_TEST' }, { tlsProtection: 'plugin' }, { tlsProtection: 'tls-auth', tlsKey: 'TLS_TEST', keyDirection: '2' }]) assert.throws(() => manualVpnProfile({ ...account, ...extra }), /VPN|证书/);
});

test('manual WireGuard fields validate keys, addresses, optional values and IPv6 endpoints', () => {
  const value = manualVpnProfile(tunnel);
  assert.equal(value.protocol, 'wireguard');
  assert.deepEqual(value.endpoints, ['[2001:db8::1]:51820']);
  assert.match(value.config, /DNS = 10.0.0.1/);
  assert.match(value.config, /PersistentKeepalive = 25/);
  assert.deepEqual(vpnProfile(value), value);
  assert.match(manualVpnProfile({ ...tunnel, presharedKey: key }).config, /PresharedKey/);
  const minimal = manualVpnProfile({ ...tunnel, dns: '', keepalive: '' });
  assert.doesNotMatch(minimal.config, /DNS|PersistentKeepalive/);
  assert.deepEqual(manualVpnProfile({ name: value.name, protocol: 'wireguard', mode: 'text', config: value.config }), value);
  for (const extra of [{ wgPrivateKey: 'bad' }, { endpoint: 'vpn.example.com:70000' }, { addresses: '10.0.0.2/99' }, { dns: 'example.com' }, { keepalive: '-1' }, { presharedKey: 'bad' }]) assert.throws(() => manualVpnProfile({ ...tunnel, ...extra }), /WireGuard|VPN/);
});

test('manual fields reject directive injection and full text preserves import safety limits', () => {
  for (const extra of [{ server: 'vpn.example.com\nup /tmp/script' }, { port: '0' }, { port: '70000' }, { transport: 'udp\nplugin /tmp/plugin' }, { ca: 'CA\n</ca>\nup /tmp/script' }, { serverName: 'name"\nconfig /tmp/file' }, { ca: 'x'.repeat(262145) }, { mode: 'unknown' }]) assert.throws(() => manualVpnProfile({ ...account, ...extra }), /VPN|CA/);
  const value = manualVpnProfile(account);
  for (const directive of ['up /tmp/script', 'plugin /tmp/plugin', 'config /tmp/file', 'auth-user-pass /tmp/password']) assert.throws(() => manualVpnProfile({ ...account, mode: 'text', config: value.config + directive }), /VPN/);
  assert.throws(() => manualVpnProfile({ ...tunnel, endpoint: 'vpn.example.com:51820\nPostUp = bad' }), /VPN/);
  assert.throws(() => manualVpnProfile({ ...account, protocol: 'ikev2' }), /VPN/);
});
