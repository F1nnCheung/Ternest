const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const Zmodem = require('zmodem.js');
const { portableFilename } = require('./sftp.cjs');

const MAX_FILE_SIZE = 0xffffffff;
const MAX_FILES = 1000;

function supportReceiveFrames(session, trailingOutput) {
  if (session.type !== 'receive') return;
  // zmodem.js 0.1.10 only acknowledges ZCRCQ and expects ZEOF after a
  // data frame. lrzsz 0.13 also uses ZCRCW followed by another ZDATA.
  // Keep this compatibility fix local to the confirmed receive session.
  const consumeData = session._consume_ZDATA_data;
  session._consume_ZDATA_data = function (packet) {
    consumeData.call(this, packet);
    if (!packet.frame_end() || !this._offset_ok) return;
    const headers = this._next_header_handler;
    headers.ZDATA = function (header) {
      this._consume_ZDATA(header);
      this._next_subpacket_handler = this._consume_ZDATA_data;
      this._next_header_handler = headers;
    };
    if (packet.ack_expected()) this._send_header('ZACK', Zmodem.ENCODELIB.pack_u32_le(this._file_offset));
  };
  // Check ZFIN after every parsed packet so coalesced OO is not discarded.
  // ZMODEM's SESSION CLEANUP permits receivers to exit after a brief wait
  // whether OO arrived or not. File CRCs, ZEOF offset and size remain strict.
  // A sender may discard queued PTY output when restoring terminal modes,
  // leaving the shell prompt as the next bytes instead of OO.
  let finishTimer;
  const finish = () => {
    if (session.has_ended()) return;
    const buffer = session._input_buffer;
    const hasOO = buffer[0] === 79 && buffer[1] === 79;
    session._bytes_after_OO = buffer.slice(hasOO ? 2 : 0);
    buffer.length = 0;
    session._on_session_end();
  };
  session.on('session_end', () => clearTimeout(finishTimer));
  const consumeFinish = session._consume_ZFIN;
  session._consume_ZFIN = function () {
    consumeFinish.call(this);
    finishTimer = setTimeout(() => {
      if (this.has_ended()) return;
      finish();
      // This completion runs outside Sentry.consume(), so deliver any
      // incomplete optional marker here rather than dropping shell output.
      const trailing = this.get_trailing_bytes();
      if (trailing.length) trailingOutput(Buffer.from(trailing));
    }, 2000);
    finishTimer.unref?.();
  };
  session._consume_first = function () {
    let parsed;
    do {
      if (this._got_ZFIN) {
        if (!this._input_buffer.length || (this._input_buffer[0] === 79 && this._input_buffer.length < 2)) return;
        finish();
        return;
      }
      parsed = this._next_subpacket_handler ? this._parse_and_consume_subpacket() : this._parse_and_consume_header();
    } while (parsed && this._input_buffer.length);
  };
}

function wait(promise, signal) {
  return new Promise((resolve, reject) => {
    const abort = () => finish(signal.reason || new Error('ZMODEM 传输已取消'));
    const finish = (error, value) => { signal.removeEventListener('abort', abort); if (error) reject(error); else resolve(value); };
    if (signal.aborted) return abort();
    signal.addEventListener('abort', abort, { once: true });
    Promise.resolve(promise).then(value => finish(null, value), finish);
  });
}

class TerminalZmodem {
  constructor({ write, toTerminal, chooseUpload, chooseDownload, notify = () => {}, canTransfer = () => true, activity = () => {}, pause = () => {}, resume = () => {} }) {
    Object.assign(this, { write, toTerminal, chooseUpload, chooseDownload, notify, canTransfer, activity, pause, resume });
    this.closed = false;
    this.operation = null;
    this.outgoing = Promise.resolve();
    this.sentry = new Zmodem.Sentry({
      sender: octets => {
        const bytes = Buffer.from(octets);
        this.outgoing = this.outgoing.then(() => { if (!this.closed) return this.write(bytes); }).catch(error => this.cancel(error));
      },
      to_terminal: octets => { if (!this.operation || this.operation.ended) this.toTerminal(Buffer.from(octets)); },
      on_detect: detection => this.detect(detection),
      on_retract() {}
    });
  }

  get active() { return Boolean(this.operation); }

  feed(bytes) {
    if (this.closed) return;
    try {
      if (this.operation) { this.operation.unprocessed += bytes.length; this.touch(this.operation); }
      this.sentry.consume(new Uint8Array(bytes));
      if (this.operation?.unprocessed > 2 * 1024 * 1024) throw new Error('ZMODEM 数据包超出限制');
    } catch (error) { this.cancel(error); }
  }

  detect(detection) {
    if (this.closed || this.operation || !this.canTransfer()) { detection.deny(); return; }
    const session = detection.confirm();
    supportReceiveFrames(session, bytes => this.toTerminal(bytes));
    const op = { session, controller: new AbortController(), transferId: crypto.randomUUID(), protocol: 'zmodem', direction: session.type === 'send' ? 'upload' : 'download', name: 'ZMODEM', total: 0, bytes: 0, files: 0, completedFiles: 0, state: 'running', stage: 'choosing', pending: Promise.resolve(), unprocessed: 0, lastNotice: 0 };
    op.end = new Promise(resolve => { op.resolveEnd = resolve; });
    session.on('session_end', () => { op.ended = true; op.resolveEnd(); });
    this.operation = op;
    this.publish(op, true);
    op.done = Promise.resolve().then(() => this.run(op)).catch(error => {
      op.state = op.controller.signal.aborted && !op.failure ? 'canceled' : 'failed';
      op.error = op.failure || (op.state === 'failed' ? String(error?.message || error) : '');
      if (!op.ended) { try { session.abort(); } catch {} }
    }).finally(async () => {
      clearTimeout(op.timer);
      await op.pending.catch(() => {});
      this.resume();
      if (this.operation === op) this.operation = null;
      this.publish(op, true);
    });
  }

  guard(op) {
    op.controller.signal.throwIfAborted();
    if (this.closed || this.operation !== op || !this.canTransfer()) throw new Error('ZMODEM 传输已取消');
  }

  touch(op) {
    this.activity();
    if (op.stage === 'choosing' || op.controller.signal.aborted) return;
    clearTimeout(op.timer);
    op.timer = setTimeout(() => this.cancel(new Error('ZMODEM 传输超时')), 30000);
    op.timer.unref?.();
  }

  publish(op, force = false) {
    if (!force && Date.now() - op.lastNotice < 150) return;
    op.lastNotice = Date.now();
    const { transferId, protocol, direction, name, total, bytes, files, completedFiles, skippedFiles = 0, state, stage, error } = op;
    this.notify({ transferId, protocol, direction, name, total, bytes, files, completedFiles, skippedFiles, state, stage, error: error || '' });
  }

  async run(op) {
    this.guard(op);
    if (op.direction === 'upload') {
      const sources = await wait(this.chooseUpload(), op.controller.signal);
      this.guard(op);
      if (!sources?.length) { this.cancel(); return; }
      if (sources.length > MAX_FILES) throw new Error('ZMODEM 文件数量超出限制');
      const entries = [];
      for (const source of sources) {
        const attrs = await fsp.lstat(source);
        if (!attrs.isFile()) throw new Error('ZMODEM 仅支持普通文件，文件夹请使用拖拽上传');
        if (!Number.isSafeInteger(attrs.size) || attrs.size > MAX_FILE_SIZE) throw new Error('ZMODEM 单文件不能超过 4 GB');
        entries.push({ source, attrs, name: portableFilename(path.basename(source)) });
      }
      op.files = entries.length; op.total = entries.reduce((sum, entry) => sum + entry.attrs.size, 0);
      op.stage = 'transferring'; this.touch(op);
      for (const entry of entries) await this.sendFile(op, entry);
      await wait(op.session.close(), op.controller.signal);
    } else {
      const directory = await wait(this.chooseDownload(), op.controller.signal);
      this.guard(op);
      if (!directory) { this.cancel(); return; }
      op.directory = await fsp.realpath(directory);
      op.stage = 'transferring'; this.touch(op);
      op.session.on('offer', offer => {
        if (++op.files > MAX_FILES) { this.cancel(new Error('ZMODEM 文件数量超出限制')); return; }
        op.pending = op.pending.then(() => this.receiveFile(op, offer));
        op.pending.catch(error => this.cancel(error));
      });
      op.session.start();
      await wait(op.end, op.controller.signal);
      await op.pending;
    }
    this.guard(op);
    op.state = op.files && op.skippedFiles === op.files ? 'skipped' : 'completed';
  }

  async sendFile(op, { source, attrs, name }) {
    this.guard(op); op.name = name; this.publish(op, true);
    const input = await fsp.open(source, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
    try {
      const before = await input.stat();
      if (!before.isFile() || before.size !== attrs.size || before.mtimeMs !== attrs.mtimeMs) throw new Error('ZMODEM 源文件已变化');
      const transfer = await wait(op.session.send_offer({ name, size: attrs.size, mtime: new Date(attrs.mtimeMs), mode: attrs.mode & 0o777, files_remaining: op.files - op.completedFiles }), op.controller.signal);
      if (!transfer) { op.total -= attrs.size; op.skippedFiles = (op.skippedFiles || 0) + 1; op.completedFiles++; this.publish(op, true); return; }
      if (transfer.get_offset() !== 0) throw new Error('ZMODEM 续传不受支持，请使用 SFTP 断点续传');
      let position = 0;
      while (position < attrs.size) {
        this.guard(op);
        const buffer = Buffer.allocUnsafe(Math.min(32768, attrs.size - position));
        const { bytesRead } = await input.read(buffer, 0, buffer.length, position);
        if (!bytesRead) throw new Error('ZMODEM 源文件已变化');
        transfer.send(buffer.subarray(0, bytesRead));
        await wait(this.outgoing, op.controller.signal);
        position += bytesRead; op.bytes += bytesRead; this.touch(op); this.publish(op);
      }
      const after = await input.stat();
      if (after.size !== before.size || after.mtimeMs !== before.mtimeMs) throw new Error('ZMODEM 源文件已变化');
      await wait(transfer.end(), op.controller.signal);
      op.completedFiles++; this.publish(op, true);
    } finally { await input.close(); }
  }

  async receiveFile(op, offer) {
    this.guard(op);
    const { name: offeredName, size, mode } = offer.get_details();
    const name = portableFilename(offeredName);
    if ((mode && (mode & 0o170000) !== 0o100000) || !Number.isSafeInteger(size) || size < 0 || size > MAX_FILE_SIZE) throw new Error('ZMODEM 文件信息无效');
    op.name = name; op.total += size; this.publish(op, true);
    const temporary = path.join(op.directory, `.ternest-zmodem-${crypto.randomUUID()}.part`);
    const output = await fsp.open(temporary, fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY | (fs.constants.O_NOFOLLOW || 0), 0o600);
    let tail = Promise.resolve(); let received = 0; let queued = 0;
    try {
      await wait(offer.accept({ on_input: octets => {
        this.guard(op);
        const bytes = Buffer.from(octets); const position = received; received += bytes.length;
        if (received > size) throw new Error('ZMODEM 文件大小不匹配');
        op.unprocessed = 0; queued += bytes.length;
        if (queued > 1024 * 1024) this.pause();
        tail = tail.then(async () => {
          this.guard(op);
          let written = 0;
          while (written < bytes.length) {
            const { bytesWritten } = await output.write(bytes, written, bytes.length - written, position + written);
            if (!bytesWritten) throw new Error('ZMODEM 文件保存失败');
            written += bytesWritten;
          }
          queued -= bytes.length; op.bytes += bytes.length; this.touch(op); this.publish(op);
          if (queued < 512 * 1024) this.resume();
        });
        tail.catch(error => this.cancel(error));
      } }), op.controller.signal);
      await tail; this.guard(op);
      if (received !== size) throw new Error('ZMODEM 文件大小不匹配');
      await output.sync();
      // Exclusive links preserve existing files; incoming paths never escape the chosen folder.
      const extension = path.extname(name); const stem = name.slice(0, name.length - extension.length);
      for (let number = 1; number <= 10000; number++) {
        this.guard(op);
        const target = path.join(op.directory, portableFilename(number === 1 ? name : `${stem} (${number})${extension}`));
        try { await fsp.link(temporary, target); op.completedFiles++; return; }
        catch (error) { if (error.code !== 'EEXIST') throw error; }
      }
      throw new Error('无法生成可用的副本名称');
    } finally {
      await tail.catch(() => {});
      await output.close(); await fsp.unlink(temporary).catch(() => {}); this.resume();
    }
  }

  cancel(error) {
    const op = this.operation;
    if (!op) return { canceled: false };
    if (error && !op.controller.signal.aborted) op.failure = String(error.message || error);
    op.state = op.failure ? 'failed' : 'canceled';
    op.error = op.failure || '';
    op.controller.abort(error || new Error('ZMODEM 传输已取消'));
    clearTimeout(op.timer);
    if (!op.ended) { try { op.session.abort(); } catch {} }
    return { canceled: true };
  }

  close() { this.cancel(); this.closed = true; this.resume(); }
}

module.exports = { TerminalZmodem };
