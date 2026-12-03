const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const root = path.join(__dirname, '..');
const service = 'io.github.F1nnCheung.Ternest.vpn';

function plist(values) {
  return `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict>${values}</dict></plist>\n`;
}

function build(architecture = process.arch) {
  if (process.platform !== 'darwin') throw new Error('The macOS VPN helper must be built on macOS');
  if (!['x64', 'arm64'].includes(architecture)) throw new Error('Unsupported macOS VPN helper architecture');
  const bundle = path.join(root, '.tools/mac-vpn', architecture, 'Ternest VPN.app');
  fs.rmSync(bundle, { recursive: true, force: true });
  const helper = path.join(bundle, 'Contents/Library/LaunchServices/Ternest VPN Helper.app');
  for (const [folder, identifier, executable] of [[bundle, `${service}.bridge`, 'TernestVPNBridge'], [helper, `${service}.helper`, 'TernestVPNHelper']]) {
    fs.mkdirSync(path.join(folder, 'Contents/MacOS'), { recursive: true });
    fs.writeFileSync(path.join(folder, 'Contents/Info.plist'), plist(`<key>CFBundleIdentifier</key><string>${identifier}</string><key>CFBundleName</key><string>Ternest VPN</string><key>CFBundleExecutable</key><string>${executable}</string><key>CFBundlePackageType</key><string>APPL</string><key>CFBundleVersion</key><string>1</string><key>LSMinimumSystemVersion</key><string>13.0</string><key>LSUIElement</key><true/>`));
    execFileSync('/usr/bin/xcrun', ['clang', '-fobjc-arc', '-fblocks', '-Wall', '-Wextra', '-Wno-unused-parameter', '-Werror=implicit-function-declaration', '-target', `${architecture === 'x64' ? 'x86_64' : 'arm64'}-apple-macos13.0`, '-framework', 'Foundation', '-framework', 'ServiceManagement', '-framework', 'Security', path.join(root, 'electron/mac-vpn/main.m'), '-o', path.join(folder, 'Contents/MacOS', executable)], { stdio: 'inherit' });
  }
  fs.mkdirSync(path.join(bundle, 'Contents/Library/LaunchDaemons'), { recursive: true });
  fs.writeFileSync(path.join(bundle, 'Contents/Library/LaunchDaemons', `${service}.plist`), plist(`<key>Label</key><string>${service}</string><key>BundleProgram</key><string>Contents/Library/LaunchServices/Ternest VPN Helper.app/Contents/MacOS/TernestVPNHelper</string><key>ProgramArguments</key><array><string>TernestVPNHelper</string><string>daemon</string></array><key>MachServices</key><dict><key>${service}</key><true/></dict><key>ProcessType</key><string>Interactive</string><key>ExitTimeOut</key><integer>30</integer><key>Umask</key><integer>63</integer>`));
  return bundle;
}

module.exports = async context => {
  if (context.electronPlatformName !== 'darwin') return;
  const identity = context.packager.platformSpecificBuildOptions.identity;
  if (identity && identity !== '-') {
    context.packager.config.electronFuses = { runAsNode: false, enableNodeOptionsEnvironmentVariable: false, enableNodeCliInspectArguments: false, enableEmbeddedAsarIntegrityValidation: true, onlyLoadAppFromAsar: true };
    context.packager.platformSpecificBuildOptions.entitlements = path.join(root, 'electron/mac-vpn/release-entitlements.plist');
    context.packager.platformSpecificBuildOptions.entitlementsInherit = context.packager.platformSpecificBuildOptions.entitlements;
  }
  build(context.arch === 3 ? 'arm64' : 'x64');
};
module.exports.build = build;
if (require.main === module) console.log(build(process.argv[2] || process.arch));
