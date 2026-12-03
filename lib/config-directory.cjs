const path = require('node:path');

function configurationDirectory(appData) {
  return path.join(appData, 'Ternest');
}

module.exports = { configurationDirectory };
