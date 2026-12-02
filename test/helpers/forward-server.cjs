const net = require('node:net');
const crypto = require('node:crypto');
const { Server } = require('ssh2');

async function startForwardServer() {
  const clients = new Set(), listeners = new Set(), sockets = new Set();
  let authentications = 0;
  const hostKey = crypto.generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs1', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } }).privateKey;
  const echo = net.createServer(socket => { sockets.add(socket); socket.on('error', () => {}); socket.on('close', () => sockets.delete(socket)); socket.pipe(socket); });
  await new Promise(resolve => echo.listen(0, '127.0.0.1', resolve));
  const server = new Server({ hostKeys: [hostKey] }, client => {
    clients.add(client);
    const forwards = new Map();
    client.on('error', () => {});
    client.on('authentication', context => { if (context.method === 'password' && context.username === 'tester' && context.password === 'forward-test-password') { authentications++; context.accept(); } else context.reject(); });
    client.on('ready', () => {
      client.on('session', accept => {
        const session = accept(); session.on('pty', acceptPty => acceptPty()); session.on('window-change', acceptChange => acceptChange?.()); session.on('shell', acceptShell => acceptShell().write('FORWARD_TEST_SHELL\r\n'));
      });
      client.on('tcpip', (accept, reject, details) => {
        if (details.destIP !== '127.0.0.1') return reject();
        const socket = net.connect(details.destPort, details.destIP);
        sockets.add(socket); socket.on('close', () => sockets.delete(socket));
        socket.once('connect', () => { const channel = accept(); channel.on('error', () => socket.destroy()); channel.on('close', () => socket.destroy()); socket.pipe(channel).pipe(socket); });
        socket.on('error', () => { try { reject(); } catch {} });
      });
      client.on('request', (accept, reject, name, details) => {
        if (!['tcpip-forward', 'cancel-tcpip-forward'].includes(name)) return reject?.();
        const key = `${details.bindAddr}:${details.bindPort}`;
        if (name === 'cancel-tcpip-forward') {
          const listener = forwards.get(key);
          if (!listener) return reject();
          forwards.delete(key); listeners.delete(listener); listener.close(); accept(); return;
        }
        if (details.bindAddr !== '127.0.0.1') return reject();
        const listener = net.createServer(socket => {
          sockets.add(socket); socket.on('error', () => {}); socket.on('close', () => sockets.delete(socket));
          client.forwardOut(details.bindAddr, listener.address().port, socket.remoteAddress, socket.remotePort, (error, channel) => {
            if (error) return socket.destroy();
            channel.on('error', () => socket.destroy()); channel.on('close', () => socket.destroy()); socket.pipe(channel).pipe(socket);
          });
        });
        listener.once('error', () => reject());
        listener.listen(details.bindPort, details.bindAddr, () => { forwards.set(`${details.bindAddr}:${listener.address().port}`, listener); listeners.add(listener); accept(listener.address().port); });
      });
    });
    client.on('close', () => { clients.delete(client); for (const listener of forwards.values()) { listeners.delete(listener); listener.close(); } });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return { port: server.address().port, echoPort: echo.address().port, authentications: () => authentications, async close() {
    for (const client of clients) client._sock?.destroy();
    for (const socket of sockets) socket.destroy();
    for (const listener of listeners) listener.close();
    await Promise.all([new Promise(resolve => server.close(resolve)), new Promise(resolve => echo.close(resolve))]);
  } };
}
function roundtrip(port, bytes) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1');
    const chunks = []; let received = 0;
    socket.setTimeout(5000, () => socket.destroy(new Error('TCP roundtrip timed out')));
    socket.once('connect', () => socket.write(bytes));
    socket.on('data', chunk => { chunks.push(chunk); received += chunk.length; if (received === bytes.length) { socket.destroy(); resolve(Buffer.concat(chunks)); } });
    socket.on('error', reject);
  });
}
module.exports = { startForwardServer, roundtrip };
