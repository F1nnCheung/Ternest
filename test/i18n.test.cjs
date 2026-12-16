const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function setup(saved = 'zh-CN', { systemLanguage, locale, storageError = false } = {}) {
  const storage = new Map([['ternest-language', saved]]);
  const events = [];
  const context = { document: { documentElement: {} }, navigator: { languages: locale ? [locale] : [], language: locale }, localStorage: { getItem: key => { if (storageError) throw new Error('unavailable'); return storage.get(key); }, setItem: (key, value) => { if (storageError) throw new Error('unavailable'); storage.set(key, value); } }, Event: class { constructor(type) { this.type = type; } } };
  context.window = { ternest: systemLanguage ? { systemLanguage } : undefined, dispatchEvent: event => events.push(event.type) };
  vm.runInNewContext(fs.readFileSync('ui/i18n.js', 'utf8'), context);
  return { ...context.window, document: context.document, storage, events };
}

test('language preference is validated, persisted and applied to interface text', () => {
  const app = setup('invalid', { systemLanguage: 'zh-CN' });
  assert.equal(app.ternestI18n.language, 'zh-CN');
  assert.equal(app.t('所有主机'), '所有主机');
  app.ternestI18n.set('en');
  assert.equal(app.t('所有主机'), 'All hosts');
  assert.equal(app.t('同名文件已存在，请重命名后重试'), 'A file with this name already exists. Rename it and try again.');
  assert.equal(app.document.documentElement.lang, 'en');
  assert.equal(app.storage.get('ternest-language'), 'en');
  assert.deepEqual(app.events, ['ternest-language-change']);
  assert.equal(setup('en').t('本机目录'), 'Local directory');
  app.ternestI18n.set('unsupported');
  assert.equal(app.ternestI18n.language, 'en');
  app.ternestI18n.set('zh-CN');
  assert.equal(app.t('所有主机'), '所有主机');
});

test('first launch follows the system without saving an automatic preference', () => {
  for (const systemLanguage of ['zh-CN', 'en']) {
    const app = setup(null, { systemLanguage, locale: systemLanguage === 'en' ? 'zh-CN' : 'fr-FR' });
    assert.equal(app.ternestI18n.language, systemLanguage);
    assert.equal(app.document.documentElement.lang, systemLanguage);
    assert.equal(app.storage.get('ternest-language'), null);
    assert.equal(setup('invalid', { systemLanguage }).ternestI18n.language, systemLanguage);
    assert.equal(setup(null, { systemLanguage, storageError: true }).ternestI18n.language, systemLanguage);
  }
});

test('saved manual choices override the system, including selecting the current default', () => {
  for (const saved of ['zh-CN', 'en']) {
    assert.equal(setup(saved, { systemLanguage: saved === 'en' ? 'zh-CN' : 'en' }).ternestI18n.language, saved);
    const app = setup(null, { systemLanguage: saved });
    app.ternestI18n.set(saved);
    assert.equal(app.storage.get('ternest-language'), saved);
    assert.deepEqual(app.events, []);
  }
});

test('browser previews fall back to their preferred language or English', () => {
  assert.equal(setup(null, { locale: 'zh-TW' }).ternestI18n.language, 'zh-CN');
  assert.equal(setup(null, { locale: 'fr-FR' }).ternestI18n.language, 'en');
  assert.equal(setup(null).ternestI18n.language, 'en');
});

test('localized templates translate only developer text and preserve interpolated user data', () => {
  const app = setup('en');
  const userValue = '名称 <script> & 密码';
  assert.equal(app.h`<label>名称</label><span>${userValue}</span>`, `<label>Name</label><span>${userValue}</span>`);
  assert.equal(app.t('<button aria-label="上传文件">上传文件</button>'), '<button aria-label="Upload file">Upload file</button>');
  assert.equal(app.h`${5} 个项目`, '5 items');
  assert.equal(app.h`关闭 ${'所有主机'} 页签`, 'Close 所有主机 tab');
  assert.equal(app.t('Unknown server error'), 'Unknown server error');
  assert.equal(app.t('无法删除远程项目\n/home/dist\n没有删除权限，请检查当前账号对目录及其内容的访问权限'), 'Cannot delete remote item\n/home/dist\nPermission denied. Check the current account’s access to the directory and its contents.');
});
