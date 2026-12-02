const fs = require('node:fs');
const path = require('node:path');

function configurationDirectory(appData, exists = fs.existsSync) {
  const directory = path.join(appData, 'Ternest');
  if (exists(path.join(directory, 'vault', 'local.vault'))) return directory;
  const legacy = ['Harbor SSH', 'harbor-ssh', 'Harbor'].map(name => path.join(appData, name));
  return legacy.find(candidate => exists(path.join(candidate, 'vault', 'local.vault'))) || directory;
}

module.exports = { configurationDirectory };
