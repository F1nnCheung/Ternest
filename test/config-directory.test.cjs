const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { configurationDirectory } = require('../lib/config-directory.cjs');

test('new installations use Ternest and existing vaults retain their actual directory', () => {
  const appData = path.resolve('test-application-data');
  const present = new Set();
  const exists = filename => present.has(filename);
  const vaultAt = name => path.join(appData, name, 'vault', 'local.vault');
  assert.equal(configurationDirectory(appData, exists), path.join(appData, 'Ternest'));
  for (const name of ['Harbor SSH', 'harbor-ssh', 'Harbor']) {
    present.clear();
    present.add(vaultAt(name));
    assert.equal(configurationDirectory(appData, exists), path.join(appData, name));
  }
  present.add(vaultAt('Ternest'));
  assert.equal(configurationDirectory(appData, exists), path.join(appData, 'Ternest'));
});
