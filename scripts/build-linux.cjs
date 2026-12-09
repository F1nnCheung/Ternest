const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');

async function main() {
  if (process.platform !== 'linux' || process.arch !== 'x64') throw new Error('Linux packages must be built on Linux x64');
  const projectDir = path.resolve(process.argv[2] || path.join(__dirname, '..'));
  const metadata = JSON.parse(fs.readFileSync(path.join(projectDir, 'package.json'), 'utf8'));
  if (metadata.name !== 'ternest') throw new Error('Expected a Ternest source directory');
  const { build, Platform, Arch } = createRequire(path.join(projectDir, 'package.json'))('electron-builder');
  await build({
    projectDir,
    targets: Platform.LINUX.createTarget(['AppImage', 'deb'], Arch.x64),
    publish: 'never',
    config: {
      ...metadata.build,
      npmRebuild: true,
      linux: {
        artifactName: 'Ternest-${version}-Linux-${arch}.${ext}',
        executableName: 'ternest',
        icon: 'ui/assets/app-icon.png',
        category: 'Development',
        maintainer: 'Ternest contributors <13993820+F1nnCheung@users.noreply.github.com>',
        synopsis: 'SSH and SFTP desktop workspace'
      }
    }
  });
}

main().catch(error => { console.error(error); process.exitCode = 1; });
