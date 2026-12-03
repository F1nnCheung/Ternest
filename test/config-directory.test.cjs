const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { configurationDirectory } = require('../lib/config-directory.cjs');

test('configuration always uses the Ternest application directory', () => {
  const appData = path.resolve('test-application-data');
  assert.equal(configurationDirectory(appData), path.join(appData, 'Ternest'));
});
