const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { Preferences } = require('../lib/preferences.cjs');

function renderer(platform, language) {
  let settings = '';
  let modals = 0;
  const inputs = new Map();
  const support = { insertAdjacentHTML() {} };
  const content = { innerHTML: '', querySelectorAll: () => [] };
  const subscribers = [];
  const context = vm.createContext({
    state: { query: '', view: 'vpn', status: { unlocked: true, preferences: new Preferences('').value }, sessions: new Map() },
    content, records: () => [], record: () => null, icon: () => '', escape: value => String(value),
    modal: () => { modals++; return new Promise(() => {}); }, closeModal: null,
    localStorage: { getItem: () => language, setItem() {} }, Event: class {},
    window: { ternest: { platform, subscribe(listener) { subscribers.push(listener); } }, addEventListener() {}, dispatchEvent() {} },
    document: { documentElement: {}, activeElement: null, addEventListener() {}, getElementById(id) {
      if (!settings.includes(`id="${id}"`)) return null;
      if (!inputs.has(id)) inputs.set(id, {});
      return inputs.get(id);
    } },
    $: selector => selector === '#preferences-error' ? { insertAdjacentHTML: (_position, html) => { settings = html; } } : selector === '.vpn-support' ? support : null
  });
  vm.runInContext(fs.readFileSync('ui/i18n.js', 'utf8'), context);
  context.t = context.window.t;
  for (const filename of ['ui/terminal-settings.js', 'ui/vpn.js']) vm.runInContext(fs.readFileSync(filename, 'utf8'), context);
  return { context, content, subscribers, settings: () => settings, modals: () => modals };
}

test('VPN terminal queued resize cannot touch a locked, replaced or detached console', () => {
  const page = renderer('darwin', 'zh-CN');
  const frames = [];
  let fitted = 0;
  let resized = 0;
  let disposed = 0;
  page.context.requestAnimationFrame = callback => frames.push(callback);
  page.context.window.ternest.vpnResize = () => resized++;
  const originalSelector = page.context.$;
  page.context.$ = selector => selector === '#vpn-terminal-mount' ? { append() {} } : originalSelector(selector);
  page.context.terminalFixture = { cols: 80, rows: 24, dispose() { disposed++; } };
  page.context.elementFixture = { isConnected: true };
  page.context.fitFixture = { fit() { fitted++; } };
  const attach = () => vm.runInContext('vpnTerminal = terminalFixture; vpnConsoleElement = elementFixture; vpnFit = fitFixture; vpnConsoleOpen = true; attachVpnTerminal();', page.context);
  attach();
  frames.shift()();
  assert.equal(fitted, 1); assert.equal(resized, 1);
  attach();
  page.subscribers.forEach(listener => listener({ event: 'locked' }));
  assert.equal(disposed, 1);
  assert.doesNotThrow(() => frames.shift()());
  assert.equal(fitted, 1); assert.equal(resized, 1);
  attach();
  vm.runInContext('vpnTerminal = { cols: 100, rows: 30 }; vpnConsoleElement = { isConnected: true };', page.context);
  frames.shift()();
  assert.equal(fitted, 1); assert.equal(resized, 1);
  attach();
  page.context.elementFixture.isConnected = false;
  frames.shift()();
  assert.equal(fitted, 1); assert.equal(resized, 1);
});

for (const platform of ['darwin', 'win32']) {
  for (const language of ['zh-CN', 'en']) {
    test(`${platform} ${language} renders only applicable terminal settings and VPN instructions`, () => {
      const page = renderer(platform, language);
      vm.runInContext('renderLocalTerminalSettings(); renderVpnContents();', page.context);
      const settings = page.settings();
      const mac = platform === 'darwin';
      assert.equal(settings.includes('id="local-terminal-option-meta"'), mac);
      assert.equal(settings.includes('value="menlo"'), mac);
      assert.equal(settings.includes('value="consolas"'), !mac);
      assert.match(settings, /local-terminal-copy-paste/);
      assert.match(settings, /local-terminal-type/);
      assert.doesNotMatch(page.content.innerHTML, mac ? /Windows|UAC|PowerShell/ : /macOS|sudo|Homebrew|Option/);
      assert.match(page.content.innerHTML, mac ? /macOS/ : /Windows/);
      assert.match(page.content.innerHTML, /DNS/);
      const card = vm.runInContext('vpnConnection = { active: true, state: "connecting", id: "test", protocol: "ovpn" }; vpnConnectionCard();', page.context);
      assert.doesNotMatch(card, mac ? /Windows|UAC/ : /macOS|sudo|Homebrew/);
      if (!mac) assert.match(card, /UAC/);
      const helper = vm.runInContext('vpnSystemHelper()', page.context);
      assert.equal(helper.includes('vpn-helper'), false);
      assert.equal(page.modals(), 0);
    });
  }
  test(`${platform} ignores settings from the other platform when applying a local terminal`, () => {
    const page = renderer(platform, 'zh-CN');
    const options = vm.runInContext(`state.status.preferences.localTerminalOptionMeta = true;
      state.status.preferences.localTerminalFont = '${platform === 'darwin' ? 'consolas' : 'menlo'}';
      const session = { kind: 'local', terminal: { options: {} } };
      applyLocalTerminalSettings(session); session.terminal.options;`, page.context);
    assert.equal(options.macOptionIsMeta, platform === 'darwin');
    assert.doesNotMatch(options.fontFamily, platform === 'darwin' ? /Consolas|Cascadia/ : /SFMono|Menlo/);
  });
}

test('macOS helper controls expose approval and removal only in eligible states', () => {
  const page = renderer('darwin', 'zh-CN');
  page.context.window.ternest.macVpnSystemHelper = true;
  for (const status of ['not-packaged', 'signing-required', 'installation-required', 'approval-required', 'not-registered', 'enabled']) {
    page.context.helperStatus = status;
    const html = vm.runInContext('vpnEngines = { ovpn: { helper: { status: helperStatus } } }; vpnSystemHelper();', page.context);
    assert.equal(html.includes('data-vpn-action="helper"'), ['approval-required', 'not-registered', 'enabled'].includes(status));
    assert.doesNotMatch(html, /type="password"/);
  }
  const html = vm.runInContext('vpnConnection.active = true; vpnSystemHelper()', page.context);
  assert.match(html, /data-vpn-action="helper" disabled/);
});

for (const platform of ['darwin', 'win32']) {
  test(`${platform} VPN console follows connecting, connected and failed states`, () => {
    const page = renderer(platform, 'zh-CN');
    page.context.record = (_type, id) => id === 'test' ? { id, value: { name: 'Example VPN', endpoints: ['vpn.example.com:1194'] } } : null;
    function update(connection) {
      page.context.connection = { id: 'test', protocol: 'ovpn', active: true, output: '', error: '', ...connection };
      vm.runInContext('updateVpnConnection(connection)', page.context);
      return vm.runInContext('vpnConsoleOpen', page.context);
    }
    assert.equal(update({ state: 'connecting' }), true);
    assert.match(vm.runInContext('vpnConnectionCard()', page.context), /id="vpn-console-panel"[^>]*>\s*<header>/);
    assert.equal(update({ state: 'connecting', output: 'Waiting for authorization' }), true);
    assert.equal(update({ state: 'connected' }), false);
    vm.runInContext('vpnConsoleOpen = true', page.context);
    assert.equal(update({ state: 'connected', output: 'Tunnel ready' }), true);
    assert.equal(update({ state: 'connecting' }), true);
    assert.equal(update({ state: 'connected' }), false);
    assert.equal(update({ state: 'error', active: false, error: 'VPN 认证失败，请检查凭据' }), true);
    const failureCard = vm.runInContext('vpnConnectionCard()', page.context);
    assert.match(failureCard, /class="vpn-hero"/);
    assert.match(failureCard, /VPN 认证失败/);
    assert.match(failureCard, /id="vpn-console-panel"[^>]*>\s*<header>/);
    assert.equal(update({ state: 'disconnected', active: false, error: 'VPN 认证失败，请检查凭据' }), true);
    assert.match(vm.runInContext('vpnConnectionCard()', page.context), /class="vpn-hero"/);
    assert.equal(update({ state: 'disconnected', active: false }), false);
    assert.equal(vm.runInContext('vpnConnectionCard()', page.context), '');
    update({ id: 'deleted-profile', state: 'error', active: false, error: 'Failed' });
    assert.equal(vm.runInContext('vpnConnectionCard()', page.context), '');
  });
}

function nativeContext(platform, language) {
  const messages = {};
  const electron = {
    app: { getPath: name => `/test/${name}`, getName: () => 'Ternest', getVersion: () => 'test', setName() {}, requestSingleInstanceLock: () => true, on() {}, whenReady: () => ({ then() {} }), setAboutPanelOptions: options => { messages.about = options.credits; } },
    Menu: { buildFromTemplate: value => value, setApplicationMenu(value) { messages.menu = value; } },
    dialog: { showMessageBox: async (_window, options) => { messages.confirm = options; return { response: 0 }; } }
  };
  const main = path.resolve('electron/main.cjs');
  const nativeRequire = createRequire(main);
  const context = vm.createContext({ require: name => name === 'electron' ? electron : nativeRequire(name), __dirname: path.dirname(main), process: { platform, argv: [], env: {} }, console });
  vm.runInContext(fs.readFileSync(main, 'utf8'), context);
  vm.runInContext(`interfaceLanguage = '${language}'; installApplicationMenu(); vault = { requireUnlocked() {}, find: () => ({ id: 'test', value: {} }) };`, context);
  return { context, messages };
}

for (const platform of ['darwin', 'win32']) {
  for (const language of ['zh-CN', 'en']) {
    test(`${platform} ${language} exposes six creation actions, documentation and platform-appropriate About`, () => {
      const { messages } = nativeContext(platform, language);
      const flatten = items => items.flatMap(item => [item, ...(Array.isArray(item.submenu) ? flatten(item.submenu) : [])]);
      const items = flatten(messages.menu);
      const creation = items.filter(item => /^new-(host|forward|vpn-import|vpn-manual|key|snippet)$/.test(item.id));
      assert.equal(creation.length, 6);
      assert.ok(!items.some(item => item.id === 'open-sftp-menu'));
      const fileMenu = messages.menu.find(item => item.label === (language === 'en' ? 'File' : '文件'));
      assert.ok(!fileMenu.submenu.some(item => ['全部主机', 'All hosts', 'SFTP 文件', 'SFTP Files'].includes(item.label)));
      assert.deepEqual(Array.from(creation, item => item.label), language === 'en' ? ['New host','New forwarding rule','Import VPN','New VPN','Import key','New snippet'] : ['新建主机','新建转发规则','导入 VPN','新建 VPN','导入密钥','新建命令片段']);
      const help = items.find(item => item.id === 'help-menu');
      assert.ok(help.submenu.some(item => item.id === 'open-documentation'));
      assert.ok(help.submenu.some(item => item.id === 'report-issue'));
      const aboutParent = messages.menu.find(item => item.submenu?.some?.(child => child.id === 'about-ternest'));
      assert.equal(aboutParent.label, platform === 'darwin' ? 'Ternest' : language === 'en' ? 'Help' : '帮助');
      assert.equal(items.filter(item => item.id === 'check-updates').length, 1);
    });
    test(`${platform} ${language} native About and VPN confirmation omit the other platform`, async () => {
      const { context, messages } = nativeContext(platform, language);
      await vm.runInContext('action("vpnConnect", { id: "test" })', context);
      const opposite = platform === 'darwin' ? /Windows|UAC/ : /macOS|sudo|Homebrew/;
      assert.doesNotMatch(messages.about, opposite);
      assert.match(messages.about, platform === 'darwin' ? /macOS/ : /Windows/);
      assert.doesNotMatch(messages.confirm.detail, opposite);
      assert.match(messages.confirm.detail, platform === 'darwin' ? /弹出输入框|app dialog/ : /UAC/);
      assert.equal(messages.confirm.title, language === 'en' ? 'Connect VPN' : '连接 VPN');
    });
  }
}
