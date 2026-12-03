const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const assets = path.join(root, 'ui/assets');
const sizes = [16, 24, 32, 48, 64, 128, 256, 512, 1024];

async function render(directory) {
  const { app, BrowserWindow } = require('electron');
  app.setPath('userData', path.join(directory, 'profile'));
  await app.whenReady();
  const window = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } });
  await window.loadURL('data:text/html,<html><body></body></html>');
  const svg = fs.readFileSync(path.join(assets, 'app-icon.svg'), 'utf8');
  for (const size of sizes) {
    const result = await window.webContents.executeJavaScript(`(async () => {
      const image = new Image();
      image.src = ${JSON.stringify('data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64'))};
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = ${size}; canvas.height = ${size};
      canvas.getContext('2d').drawImage(image, 0, 0, ${size}, ${size});
      return canvas.toDataURL('image/png').split(',')[1];
    })()`);
    fs.writeFileSync(path.join(directory, `${size}.png`), Buffer.from(result, 'base64'));
  }
  window.destroy();
  app.quit();
}

function build() {
  const logo = fs.readFileSync(path.join(assets, 'logo.svg'), 'utf8');
  const symbol = logo.replace('<svg ', '<svg x="176" y="176" width="672" height="672" ').replace('#235CC3', '#FFFFFF');
  fs.writeFileSync(path.join(assets, 'app-icon.svg'), `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024"><rect x="64" y="64" width="896" height="896" rx="200" fill="#235CC3"/>${symbol.trim()}</svg>\n`);
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ternest-icons-'));
  try {
    const environment = { ...process.env };
    delete environment.ELECTRON_RUN_AS_NODE;
    const result = spawnSync(require('electron'), [__filename, '--render-icons', directory], { env: environment, stdio: 'inherit', timeout: 120000 });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error(`Icon rendering failed: ${result.status}`);
    const png = size => fs.readFileSync(path.join(directory, `${size}.png`));
    fs.writeFileSync(path.join(assets, 'app-icon.png'), png(1024));
    fs.writeFileSync(path.join(assets, 'window-icon.png'), png(256));
    const icoSizes = sizes.filter(size => size <= 256);
    const header = Buffer.alloc(6 + 16 * icoSizes.length);
    header.writeUInt16LE(1, 2); header.writeUInt16LE(icoSizes.length, 4);
    let offset = header.length;
    const images = icoSizes.map((size, index) => {
      const image = png(size);
      const entry = 6 + index * 16;
      header[entry] = size === 256 ? 0 : size;
      header[entry + 1] = size === 256 ? 0 : size;
      header.writeUInt16LE(1, entry + 4); header.writeUInt16LE(32, entry + 6);
      header.writeUInt32LE(image.length, entry + 8); header.writeUInt32LE(offset, entry + 12);
      offset += image.length;
      return image;
    });
    fs.writeFileSync(path.join(assets, 'icon.ico'), Buffer.concat([header, ...images]));
    const chunks = [[16, 'icp4'], [32, 'icp5'], [64, 'icp6'], [128, 'ic07'], [256, 'ic08'], [512, 'ic09'], [1024, 'ic10']].map(([size, type]) => {
      const image = png(size); const chunk = Buffer.alloc(8);
      chunk.write(type, 0, 4, 'ascii'); chunk.writeUInt32BE(image.length + 8, 4);
      return Buffer.concat([chunk, image]);
    });
    const icns = Buffer.alloc(8); icns.write('icns', 0, 4, 'ascii');
    icns.writeUInt32BE(8 + chunks.reduce((total, chunk) => total + chunk.length, 0), 4);
    fs.writeFileSync(path.join(assets, 'icon.icns'), Buffer.concat([icns, ...chunks]));
    console.log('Ternest icons generated from ui/assets/logo.svg');
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
}

if (process.versions.electron) render(process.argv[process.argv.indexOf('--render-icons') + 1]).catch(error => { console.error(error); require('electron').app.exit(1); });
else build();
