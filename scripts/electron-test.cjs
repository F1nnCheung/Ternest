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
require('../electron/main.cjs');
