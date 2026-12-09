const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { createRequire } = require('node:module');
const { execFileSync } = require('node:child_process');

async function main() {
  assert.equal(process.platform, 'linux');
  const source = path.resolve(process.argv[2] || path.join(__dirname, '..'));
  const requireSource = createRequire(path.join(source, 'package.json'));
  const asar = requireSource('@electron/asar');
  const metadata = requireSource('./package.json');
  const directory = path.join(source, 'dist');
  const report = { version: metadata.version, platform: 'linux', arch: 'x64', packages: [] };
  const temporary = fs.mkdtempSync(path.join(directory, 'verify-linux-'));
  try {
    for (const extension of ['AppImage', 'deb']) {
      const name = `Ternest-${metadata.version}-Linux-x64.${extension}`;
      const filename = path.join(directory, name);
      const extracted = path.join(temporary, extension);
      fs.mkdirSync(extracted);
      let app;
      if (extension === 'deb') {
        assert.equal(execFileSync('dpkg-deb', ['-f', filename, 'Version'], { encoding: 'utf8' }).trim(), metadata.version);
        assert.equal(execFileSync('dpkg-deb', ['-f', filename, 'Architecture'], { encoding: 'utf8' }).trim(), 'amd64');
        execFileSync('dpkg-deb', ['-x', filename, extracted]);
        app = path.join(extracted, 'opt/Ternest');
      } else {
        execFileSync(filename, ['--appimage-extract'], { cwd: extracted, stdio: 'pipe' });
        app = path.join(extracted, 'squashfs-root');
      }
      const executable = path.join(app, 'ternest');
      const header = fs.readFileSync(executable).subarray(0, 64);
      assert.equal(header.toString('hex', 0, 4), '7f454c46');
      assert.equal(header.readUInt16LE(18), 62);
      const archive = path.join(app, 'resources/app.asar');
      assert.equal(JSON.parse(asar.extractFile(archive, 'package.json')).version, metadata.version);
      let sources = 0;
      function verifySources(directory) {
        for (const entry of fs.readdirSync(path.join(source, directory), { withFileTypes: true })) {
          const relative = path.join(directory, entry.name);
          if (entry.isDirectory()) verifySources(relative);
          else { assert.deepEqual(asar.extractFile(archive, relative), fs.readFileSync(path.join(source, relative)), relative); sources++; }
        }
      }
      for (const directory of ['electron', 'lib', 'ui']) verifySources(directory);
      for (const name of ['LICENSE', 'THIRD_PARTY_NOTICES.md']) assert.deepEqual(asar.extractFile(archive, name), fs.readFileSync(path.join(source, name)));
      const nativeRoot = path.join(app, 'resources/app.asar/node_modules/node-pty');
      const probe = `const pty = require(${JSON.stringify(nativeRoot)}); const terminal = pty.spawn('/bin/sh', ['-c', 'printf TERNEST_PTY_OK'], { cols: 80, rows: 24, cwd: '/tmp', env: process.env }); let output = ''; const timeout = setTimeout(() => { terminal.kill(); process.exit(1); }, 10000); terminal.onData(data => output += data); terminal.onExit(({exitCode}) => { clearTimeout(timeout); if (exitCode !== 0 || !output.includes('TERNEST_PTY_OK')) process.exit(1); console.log('TERNEST_PTY_OK'); });`;
      const output = execFileSync(executable, ['-e', probe], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, encoding: 'utf8', timeout: 15000 });
      assert.ok(output.includes('TERNEST_PTY_OK'));
      for (const name of ['LICENSE.electron.txt', 'LICENSES.chromium.html']) assert.ok(fs.statSync(path.join(app, name)).size > 0);
      const bytes = fs.readFileSync(filename);
      report.packages.push({ name, bytes: bytes.length, sha256: crypto.createHash('sha256').update(bytes).digest('hex'), verifiedSourceFiles: sources, architecture: 'x64', nativeTerminal: 'passed' });
    }
    fs.writeFileSync(path.join(directory, 'verified-linux.json'), JSON.stringify(report, null, 2) + '\n');
    console.log(JSON.stringify(report, null, 2));
  } finally { fs.rmSync(temporary, { recursive: true, force: true }); }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
