const path = require('node:path');
const { execFileSync } = require('node:child_process');

async function verifyMacSignature(bundle) {
  if (process.platform !== 'darwin') throw new Error('macOS signature verification requires macOS');
  execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', '--verbose=2', bundle], { stdio: 'inherit' });
  const details = require('node:child_process').spawnSync('/usr/bin/codesign', ['--display', '--verbose=4', bundle], { encoding: 'utf8' });
  if (details.status !== 0) throw new Error('Could not read the macOS code signing identity');
  const team = (details.stdout + details.stderr).match(/TeamIdentifier=([A-Z0-9]{10})\b/)?.[1];
  if (team) {
    const entitlementOutput = require('node:child_process').spawnSync('/usr/bin/codesign', ['--display', '--entitlements', ':-', bundle], { encoding: 'utf8' });
    const entitlementJSON = require('node:child_process').spawnSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', '-'], { input: entitlementOutput.stdout, encoding: 'utf8' });
    if (entitlementOutput.status !== 0 || entitlementJSON.status !== 0) throw new Error('Could not verify production macOS entitlements');
    const entitlements = JSON.parse(entitlementJSON.stdout);
    for (const name of ['com.apple.security.cs.disable-library-validation', 'com.apple.security.cs.allow-dyld-environment-variables', 'com.apple.security.get-task-allow']) {
      if (entitlements[name] === true) throw new Error(`Signed VPN builds must not enable ${name}`);
    }
    const { getCurrentFuseWire, FuseV1Options } = require('@electron/fuses');
    const fuses = await getCurrentFuseWire(path.join(bundle, 'Contents/MacOS', path.basename(bundle, '.app')));
    for (const [name, expected] of [['RunAsNode', 48], ['EnableNodeOptionsEnvironmentVariable', 48], ['EnableNodeCliInspectArguments', 48], ['EnableEmbeddedAsarIntegrityValidation', 49], ['OnlyLoadAppFromAsar', 49]]) {
      if (fuses[FuseV1Options[name]] !== expected) throw new Error(`Signed VPN builds require the ${name} fuse to be ${expected === 49 ? 'enabled' : 'disabled'}`);
    }
    const bridge = path.join(bundle, 'Contents/Library/LoginItems/Ternest VPN.app');
    for (const [nativeBundle, identifier] of [[bridge, 'io.github.F1nnCheung.Ternest.vpn.bridge'], [path.join(bridge, 'Contents/Library/LaunchServices/Ternest VPN Helper.app'), 'io.github.F1nnCheung.Ternest.vpn.helper']]) {
      const native = require('node:child_process').spawnSync('/usr/bin/codesign', ['--display', '--verbose=4', nativeBundle], { encoding: 'utf8' });
      if (native.status !== 0 || !native.stderr.includes(`Identifier=${identifier}\n`) || !native.stderr.includes(`TeamIdentifier=${team}\n`)) throw new Error('Native VPN components must use the expected identifier and the main app signing team');
    }
  }
}

module.exports = async context => {
  if (context.electronPlatformName !== 'darwin') return;
  await verifyMacSignature(path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`));
};

if (require.main === module) {
  if (process.argv.length !== 3) throw new Error('Usage: node scripts/verify-mac-signature.cjs /path/to/Ternest.app');
  verifyMacSignature(path.resolve(process.argv[2])).catch(error => { console.error(error); process.exitCode = 1; });
}
