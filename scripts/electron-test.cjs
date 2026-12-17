const { app } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
if (!process.env.TERNEST_TEST_PROFILE || !path.isAbsolute(process.env.TERNEST_TEST_PROFILE)) throw new Error('An absolute isolated test profile is required');
fs.mkdirSync(process.env.TERNEST_TEST_PROFILE, { recursive: true });
app.setPath('userData', process.env.TERNEST_TEST_PROFILE);
// Existing UI fixtures assert Chinese labels independently of the host locale.
if (!process.env.TERNEST_TEST_LOCALE) app.getPreferredSystemLanguages = () => ['zh-CN'];
if (process.env.TERNEST_TEST_RECOVERY_MS) {
  const recovery = require('../lib/ssh-recovery.cjs');
  const Original = recovery.SshRecovery;
  recovery.SshRecovery = class extends Original { constructor(options) { super({ ...options, windowMs: Number(process.env.TERNEST_TEST_RECOVERY_MS), retryMs: 100 }); } };
}
if (process.env.TERNEST_TEST_ZMODEM_DIAGNOSTIC === '1') {
  // Only the isolated synthetic transfer fixture enables protocol diagnostics.
  const { TerminalZmodem } = require('../lib/terminal-zmodem.cjs');
  const cancel = TerminalZmodem.prototype.cancel;
  TerminalZmodem.prototype.cancel = function (error) {
    if (error && this.operation) {
      const session = this.operation.session;
      globalThis.ternestTestZmodemFailure = { error: String(error.message || error), gotFinish: Boolean(session._got_ZFIN), lastHeader: session._last_header_name, offset: session._file_offset, pendingHex: Buffer.from(session._input_buffer.slice(0, 128)).toString('hex') };
    }
    return cancel.call(this, error);
  };
}
require('../electron/main.cjs');
