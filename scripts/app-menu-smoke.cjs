const { _electron: electron, expect } = require('@playwright/test');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');

async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ternest-app-menu-'));
  let app;
  try {
    app = await electron.launch({executablePath:process.env.TERNEST_TEST_EXECUTABLE || undefined,args:process.env.TERNEST_TEST_EXECUTABLE ? [`--data-dir=${root}`] : [path.join(__dirname,'electron-test.cjs')],env:{...process.env,TERNEST_TEST_PROFILE:root},timeout:60000});
    const page = await app.firstWindow();
    const errors=[]; page.on('pageerror',error=>errors.push(error.message));
    await page.waitForSelector('#content > *');
    await app.evaluate(({shell}) => { global.ternestOpenedLinks=[]; shell.openExternal=async url=>{global.ternestOpenedLinks.push(url);}; });
    async function menu(id) { await app.evaluate(({Menu},id)=>Menu.getApplicationMenu().getMenuItemById(id).click(),id); }
    async function call(action,payload) {
      const result=await page.evaluate(({action,payload})=>window.ternest.call(action,payload),{action,payload});
      if(!result.ok)throw new Error(result.error); return result.data;
    }
    await call('create', { password: 'menu fixture password', question: '我第一所学校的名称是什么？', answer: 'isolated-test-answer' });
    await call('lock');
    await expect(page.locator('#unlock-form')).toBeVisible();
    await menu('about-ternest');
    await expect(page.locator('.about-dialog')).toBeVisible();
    await expect(page.locator('.about-heading p')).toContainText(`v${require('../package.json').version}`);
    await page.locator('[data-product-link=documentation]').click();
    await expect.poll(()=>app.evaluate(()=>global.ternestOpenedLinks.at(-1))).toBe('https://f1nncheung.github.io/Ternest/help/');
    await page.keyboard.press('Escape');
    await expect(page.locator('#unlock-form')).toBeVisible();
    await menu('new-host');
    await expect(page.locator('#host-form')).toHaveCount(0);
    await page.locator('#vault-password').fill('menu fixture password');
    await page.locator('#unlock-form [type=submit]').click();
    await expect(page.locator('#host-form')).toBeVisible();
    for(const [id,selector] of [['new-forward','#forward-form'],['new-vpn-manual','#vpn-form'],['new-key','#key-form'],['new-snippet','#snippet-form'],['new-host','#host-form']]) {
      await menu(id); await expect(page.locator(selector)).toBeVisible();
      await expect(page.locator('.sidebar')).toBeVisible();
    }
    const profile=path.join(root,'Office.ovpn');
    await fs.writeFile(profile,'client\ndev tun\nremote vpn.example.com 1194\nauth-user-pass\n<ca>\nMANUAL_FIXTURE\n</ca>\n');
    await app.evaluate(({dialog},filename)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[filename]});},profile);
    await menu('new-vpn-import');
    await expect(page.locator('#vpn-form')).toBeVisible();
    await expect(page.locator('#vpn-protocol')).toHaveCount(0);
    await expect(page.locator('.vpn-editor-heading')).toContainText('保存 VPN 配置');
    await page.locator('[data-vpn-action=cancel]').click();
    await menu('open-documentation');
    await expect.poll(()=>app.evaluate(()=>global.ternestOpenedLinks.at(-1))).toBe('https://f1nncheung.github.io/Ternest/help/');
    await menu('report-issue');
    await expect.poll(()=>app.evaluate(()=>global.ternestOpenedLinks.at(-1))).toBe('https://github.com/F1nnCheung/Ternest/issues');
    const version='1.2.0';
    const fixture={tag_name:`v${version}`,assets:['macOS-x64.dmg','macOS-arm64.dmg','Windows-x64-Setup.exe','Windows-x64-Portable.exe'].map(suffix=>{const name=`Ternest-${version}-${suffix}`;return {name,state:'uploaded',browser_download_url:`https://github.com/F1nnCheung/Ternest/releases/download/v${version}/${name}`};})};
    async function response(mode,data) { await app.evaluate((_electron,{mode,data})=>{global.fetch=async url=>{global.ternestUpdateRequest=url;if(mode==='error')throw new Error('fixture network failure');return {ok:true,status:200,json:async()=>data};};},{mode,data}); }
    await response('success',fixture);
    await menu('check-updates');
    await expect(page.locator('[data-update-status]')).toContainText('发现新版本 v1.2.0');
    expect(await app.evaluate(()=>global.ternestUpdateRequest)).toBe('https://api.github.com/repos/F1nnCheung/Ternest/releases/latest');
    const info=await call('appInfo');
    const download=page.locator('[data-update-downloads] .button').first();
    await expect(download).toBeVisible();
    await download.click();
    const suffix=info.platform==='darwin'?`macOS-${info.arch}.dmg`:`Windows-${info.arch}-Setup.exe`;
    await expect.poll(()=>app.evaluate(()=>global.ternestOpenedLinks.at(-1))).toBe(`https://github.com/F1nnCheung/Ternest/releases/download/v1.2.0/Ternest-1.2.0-${suffix}`);
    const invalid=await page.evaluate(()=>window.ternest.call('openUpdateDownload',{name:'https://untrusted.example/file.exe'}));
    expect(invalid.ok).toBe(false);
    await page.screenshot({path:path.join(__dirname,'../artifacts/about-update.png'),scale:'css'});
    await response('success',{...fixture,tag_name:'v1.0.1'});
    await page.locator('[data-check-updates]').click();
    await expect(page.locator('[data-update-status]')).toHaveText('当前已是最新版本');
    await expect(page.locator('[data-update-downloads] button')).toHaveCount(0);
    await response('error');
    await page.locator('[data-check-updates]').click();
    await expect(page.locator('[data-update-status]')).toHaveText('暂时无法检查更新，请稍后重试');
    await expect(page.locator('[data-check-updates]')).toBeEnabled();
    await page.keyboard.press('Escape');
    for(const language of ['zh-CN','en']) {
      await page.evaluate(language=>window.ternestI18n.set(language),language);
      for(const width of [1440,740]) {
        await app.evaluate(({BrowserWindow},width)=>BrowserWindow.getAllWindows()[0].setContentSize(width,900),width);
        await page.mouse.move(0,0);
        await page.evaluate(()=>document.activeElement.blur());
        const layout=await page.locator('.sidebar-bottom').evaluate(node=>{
          const caption=node.querySelector('.vault-caption').getBoundingClientRect();const settings=node.querySelector('.sidebar-settings').getBoundingClientRect();
          return {sameRow:settings.top>=caption.top&&settings.bottom<=caption.bottom,separate:settings.left>=caption.right,overflow:node.scrollWidth>node.clientWidth};
        });
        expect(layout).toEqual({sameRow:true,separate:true,overflow:false});
        const settingsStyle = await page.locator('.sidebar-settings').evaluate(node => { const style = getComputedStyle(node); return { background: style.backgroundColor, borderWidth: style.borderTopWidth, radius: style.borderRadius }; });
        await expect.poll(()=>page.locator('.sidebar-settings').evaluate(node=>getComputedStyle(node).backgroundColor)).toBe('rgba(0, 0, 0, 0)');
        expect(settingsStyle.borderWidth).toBe('0px');
        expect(settingsStyle.radius).toBe('6px');
        await page.locator('.sidebar-settings').hover();
        await expect.poll(()=>page.locator('.sidebar-settings').evaluate(node=>{const color=getComputedStyle(node).backgroundColor;const alpha=color.match(/rgba\([^,]+,[^,]+,[^,]+,\s*([\d.]+)\)/)?.[1];return node.matches(':hover') && (alpha === undefined ? color.startsWith('rgb(') : Number(alpha)>=0.99);})).toBe(true);
      }
    }
    await page.locator('.sidebar-settings').click();
    await expect(page.locator('.about-panel')).toBeVisible();
    await page.locator('.about-panel [data-action=about]').click();
    await expect(page.locator('.about-dialog')).toBeVisible();
    await expect(page.locator('[data-check-updates]')).toHaveText('Check for updates');
    await page.keyboard.press('Escape');
    await page.evaluate(()=>window.ternestI18n.set('zh-CN'));
    await app.evaluate(()=>{global.fetch=()=>new Promise(resolve=>{global.ternestFinishUpdate=resolve;});});
    await menu('check-updates');
    await expect(page.locator('[data-update-status]')).toHaveText('正在检查更新…');
    await call('lock');
    await expect(page.locator('#unlock-form')).toBeVisible();
    await expect(page.locator('.about-dialog')).toHaveCount(0);
    await app.evaluate((_electron,data)=>global.ternestFinishUpdate({ok:true,status:200,json:async()=>data}),fixture);
    await menu('new-vpn-manual');
    await expect(page.locator('#unlock-form')).toBeVisible();
    await page.locator('#vault-password').fill('menu fixture password');
    await page.locator('#unlock-form [type=submit]').click();
    await expect(page.locator('#vpn-protocol')).toBeVisible();
    expect(errors).toEqual([]);
    console.log(JSON.stringify({result:'passed',checks:['six File creation actions and locked action resumption','website documentation and feedback menus','about available while locked and in settings','manual latest/up-to-date/error checks with matching platform downloads','download allowlist rejects arbitrary URLs','locking remains responsive during a pending update request','single-row vault and settings in both languages at 1440/740px'],limitation:'Release and external browser calls are fixtures; no actual download or installation'},null,2));
  } finally {if(app)await app.close();await fs.rm(root,{recursive:true,force:true});}
}

main().catch(error=>{console.error(error);process.exitCode=1;});
