const path = require('node:path');
const crypto = require('node:crypto');
const { filename, SftpFiles } = require('./sftp.cjs');
const { ArchiveTools } = require('./archive-tools.cjs');

function archiveOptions(value) {
  if (!value || !['compress', 'extract'].includes(value.operation) || typeof value.directory !== 'string' || !value.directory.startsWith('/') || value.directory.length > 4096 || /[\0\r\n]/.test(value.directory)) throw new Error('压缩或解压参数无效');
  const options = { operation: value.operation, directory: value.directory };
  if (value.operation === 'compress') {
    if (!['tar.gz', 'zip'].includes(value.format) || !Array.isArray(value.names) || !value.names.length || value.names.length > 5000) throw new Error('压缩或解压参数无效');
    options.format = value.format;
    options.names = [...new Set(value.names.map(filename))];
    options.name = filename(value.name);
    if (!options.name.toLowerCase().endsWith(`.${value.format}`) || options.names.includes(options.name)) throw new Error('压缩包名称或扩展名无效');
  } else {
    options.source = filename(value.source);
    if (!/\.(zip|tar|tar\.gz|tgz)$/i.test(options.source)) throw new Error('不支持此压缩格式，请选择 ZIP、TAR、TAR.GZ 或 TGZ');
    if (!['current', 'folder'].includes(value.destination)) throw new Error('压缩或解压参数无效');
    options.destination = value.destination;
    if (value.destination === 'folder') options.name = filename(value.name);
  }
  return options;
}

class RemoteArchives {
  constructor(client, notify, files) {
    this.notify = notify; this.job = null; this.closed = false;
    this.ownsFiles = !files;
    this.files = files || new SftpFiles(client, () => {});
    this.tools = new ArchiveTools(client, this.files);
    this.pendingDetection = null;
  }

  async detect() {
    if (this.closed) return { compress: [], extract: [] };
    if (!this.pendingDetection) this.pendingDetection = this.tools.detect().finally(() => { this.pendingDetection = null; });
    return this.pendingDetection;
  }

  start(value) {
    if (this.closed) throw new Error('SSH 会话已断开');
    if (this.job) throw new Error('当前会话已有压缩或解压任务，请等待完成');
    const options = archiveOptions(value);
    const job = { jobId: crypto.randomUUID(), operation: options.operation, name: options.operation === 'extract' ? options.source : options.name, directory: options.directory, state: 'running', stage: 'checking', files: 0, completedFiles: 0, bytes: 0, total: 0 };
    const controller = new AbortController();
    let lastNotice = 0;
    const publish = (force = false) => {
      if (!force && Date.now() - lastNotice < 150) return;
      lastNotice = Date.now(); this.notify({ ...job });
    };
    this.job = { job, controller, publish };
    publish(true);
    Promise.resolve().then(() => this.tools.run(options, update => {
      if (controller.signal.aborted) return;
      const changed = update.stage && update.stage !== job.stage;
      Object.assign(job, update); publish(changed);
    }, controller.signal)).then(result => {
      Object.assign(job, result); job.state = 'completed';
    }).catch(error => {
      if (error === controller.signal.reason) job.state = 'canceled';
      else {
        job.state = 'failed';
        job.error = this.closed ? '连接中断，服务器任务可能仍在运行，请检查目标目录' : error.message;
      }
    }).finally(() => { this.job = null; publish(true); });
    return { ...job };
  }

  cancel(jobId) {
    const active = this.job;
    if (!active || active.job.jobId !== jobId || active.job.operation !== 'extract' || active.job.stage === 'cleaning') return { canceled: false };
    if (!active.controller.signal.aborted) {
      active.controller.abort();
      active.job.stage = 'canceling';
      active.publish(true);
    }
    return { canceled: true };
  }

  close() { this.closed = true; this.tools.close(); if (this.ownsFiles) this.files.close(); }
}

module.exports = { RemoteArchives, archiveOptions };
