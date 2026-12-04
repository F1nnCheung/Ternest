const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function setup(saved = 'zh-CN') {
  const storage = new Map([['ternest-language', saved]]);
  const events = [];
  const context = { document: { documentElement: {} }, localStorage: { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value) }, Event: class { constructor(type) { this.type = type; } } };
  context.window = { dispatchEvent: event => events.push(event.type) };
  vm.runInNewContext(fs.readFileSync('ui/i18n.js', 'utf8'), context);
  return { ...context.window, document: context.document, storage, events };
}

test('language preference is validated, persisted and applied to interface text', () => {
  const app = setup('invalid');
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
