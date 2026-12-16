const path = require('node:path');
const { spawnSync } = require('node:child_process');

if (process.platform === 'win32') throw new Error('The isolated OpenSSH server fixture requires macOS or Linux. Run npm test for Windows source and simulated-server checks.');
const result = spawnSync(process.execPath, ['--test', path.join(__dirname, '../test/sftp-openssh.test.cjs')], {
  stdio: 'inherit',
  env: { ...process.env, TERNEST_TEST_OPENSSH: '1', TERNEST_TEST_LARGE_SFTP: process.argv.includes('--large') ? '1' : process.env.TERNEST_TEST_LARGE_SFTP || '' }
});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
