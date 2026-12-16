const test = require('node:test');
const assert = require('node:assert/strict');
const { languageForLocale, systemLanguage } = require('../lib/interface-language.cjs');

test('Chinese locale variants use Chinese; other and missing locales use English', () => {
  for (const locale of ['zh', 'zh-CN', 'zh-TW', 'zh-Hant-HK', 'zh_SG.UTF-8', 'ZH_cn', ' zh_CN@variant ']) assert.equal(languageForLocale(locale), 'zh-CN', locale);
  for (const locale of ['en-US', 'fr_FR.UTF-8', 'ja-JP', 'C', 'C.UTF-8', 'POSIX', 'zhang', '', undefined, null]) assert.equal(languageForLocale(locale), 'en', String(locale));
});

test('Linux honors POSIX message locale precedence including English fallback locales', () => {
  const language = (env, locale = 'zh-CN') => systemLanguage({ platform: 'linux', env, locale });
  assert.equal(language({ LC_ALL: 'en_US.UTF-8', LC_MESSAGES: 'zh_CN.UTF-8', LANG: 'zh_CN.UTF-8' }), 'en');
  assert.equal(language({ LC_ALL: 'zh_TW.UTF-8', LANG: 'en_US.UTF-8' }), 'zh-CN');
  assert.equal(language({ LC_ALL: '', LC_MESSAGES: 'fr_FR.UTF-8', LANG: 'zh_CN.UTF-8' }), 'en');
  assert.equal(language({ LC_ALL: ' ', LC_MESSAGES: 'zh_HK.UTF-8', LANG: 'en_US.UTF-8' }), 'zh-CN');
  assert.equal(language({ LANG: 'zh_CN.UTF-8', LC_TIME: 'en_US.UTF-8' }), 'zh-CN');
  for (const locale of ['C', 'C.UTF-8', 'POSIX', 'invalid']) assert.equal(language({ LANG: locale }), 'en');
  assert.equal(language({}, 'zh-Hant'), 'zh-CN');
  assert.equal(language({}, 'de-DE'), 'en');
  assert.equal(systemLanguage({ platform: 'linux' }), 'en');
});

test('macOS and Windows use the system language independently of shell environment', () => {
  for (const platform of ['darwin', 'win32']) {
    assert.equal(systemLanguage({ platform, env: { LANG: 'en_US.UTF-8' }, locale: 'zh-TW' }), 'zh-CN');
    assert.equal(systemLanguage({ platform, env: { LC_ALL: 'zh_CN.UTF-8' }, locale: 'fr-FR' }), 'en');
  }
});
