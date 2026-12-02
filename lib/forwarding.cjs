const net = require('node:net');
const validation = require('./validation.cjs');

class PortForwarder {
  constructor(client, notify = () => {}) {
    this.client = client;
    this.notify = notify;
    this.rules = new Map();
    this.closed = false;
    this.incoming = (details, accept, reject) => {
      const rule = [...this.rules.values()].find(item => item.kind === 'remote' && !item.stopped && item.listenHost === details.destIP && item.port === details.destPort);
      if (!rule) return reject();
      const channel = accept();
      const socket = net.connect({ host: rule.targetHost, port: rule.targetPort, allowHalfOpen: true });
      socket.setTimeout(10000, () => socket.destroy(new Error('连接目标超时')));
      socket.once('connect', () => socket.setTimeout(0));
      this.bridge(rule, socket, channel);
    };
    client.on('tcp connection', this.incoming);
  }

  snapshot(rule) {
    return { id: rule.id, port: rule.port, state: rule.state, connections: rule.links.size, error: rule.error || '' };
  }

  publish(rule) { this.notify(this.snapshot(rule)); }
  list() { return [...this.rules.values()].map(rule => this.snapshot(rule)); }

  bridge(rule, socket, channel) {
    if (this.closed || rule.stopped) { socket.destroy(); channel.destroy(); return; }
    const pair = { socket, channel };
    rule.links.add(pair);
    this.publish(rule);
    const finish = error => {
      if (!rule.links.delete(pair)) return;
      if (error) rule.error = error.message;
      socket.destroy(); channel.destroy(); this.publish(rule);
    };
    socket.on('error', finish); channel.on('error', finish);
    socket.on('close', () => finish()); channel.on('close', () => finish());
    socket.pipe(channel).pipe(socket);
  }

  async start(id, value) {
    if (this.closed) throw new Error('SSH 会话已断开');
    if (this.rules.has(id)) throw new Error('此转发规则已启动');
    if (this.rules.size >= 24) throw new Error('每个会话最多启动 24 条转发规则');
    const config = validation.forward(value);
    const rule = { ...config, id, port: config.listenPort, state: 'starting', links: new Set(), pending: new Set(), stopped: false };
    this.rules.set(id, rule);
    try {
      if (rule.kind === 'local') {
        const server = net.createServer({ allowHalfOpen: true }, socket => {
          if (this.closed || rule.stopped) return socket.destroy();
          rule.pending.add(socket);
          socket.on('error', () => {});
          socket.once('close', () => rule.pending.delete(socket));
          this.client.forwardOut(socket.remoteAddress || rule.listenHost, socket.remotePort || 0, rule.targetHost, rule.targetPort, (error, channel) => {
            rule.pending.delete(socket);
            if (error) { rule.error = error.message; socket.destroy(); this.publish(rule); return; }
            if (socket.destroyed) return channel.destroy();
            this.bridge(rule, socket, channel);
          });
        });
        rule.server = server;
        await new Promise((resolve, reject) => {
          const failed = error => { server.off('listening', ready); reject(error); };
          const ready = () => { server.off('error', failed); resolve(); };
          server.once('error', failed); server.once('listening', ready);
          server.listen({ host: rule.listenHost, port: rule.listenPort, exclusive: true });
        });
        rule.port = server.address().port;
        server.on('error', error => { rule.error = error.message; this.publish(rule); });
      } else {
        rule.port = await new Promise((resolve, reject) => this.client.forwardIn(rule.listenHost, rule.listenPort, (error, port) => {
          if (error) reject(error); else { rule.port = port ?? rule.listenPort; resolve(rule.port); }
        }));
      }
      if (this.closed || rule.stopped) throw new Error('SSH 会话已断开');
      rule.state = 'running'; this.publish(rule);
      return this.snapshot(rule);
    } catch (error) {
      rule.error = error.message;
      if (rule.server?.listening && !this.rules.has(id)) await new Promise(resolve => rule.server.close(resolve));
      if (rule.kind === 'remote' && rule.port && !this.rules.has(id)) this.client.unforwardIn(rule.listenHost, rule.port, () => {});
      await this.stop(id).catch(() => {});
      throw error;
    }
  }

  async stop(id) {
    const rule = this.rules.get(id);
    if (!rule) return {};
    rule.stopped = true; rule.state = 'stopped';
    this.rules.delete(id);
    for (const socket of rule.pending) socket.destroy();
    for (const pair of [...rule.links]) { pair.socket.destroy(); pair.channel.destroy(); }
    try {
      if (rule.server?.listening) await new Promise(resolve => rule.server.close(resolve));
      else if (rule.kind === 'remote' && rule.port) await new Promise((resolve, reject) => this.client.unforwardIn(rule.listenHost, rule.port, error => error ? reject(error) : resolve()));
    } finally { this.publish(rule); }
    return {};
  }

  close() {
    this.closed = true;
    this.client.off('tcp connection', this.incoming);
    for (const id of [...this.rules.keys()]) this.stop(id).catch(() => {});
  }
}

module.exports = { PortForwarder };
