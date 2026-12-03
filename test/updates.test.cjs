const test = require('node:test');
const assert = require('node:assert/strict');
const { newerVersion, releaseDownloadUrl, checkForUpdates } = require('../lib/updates.cjs');

const repository = 'https://github.com/F1nnCheung/Ternest';
function release(version = '1.2.0') {
  return {tag_name:`v${version}`, assets:['macOS-x64.dmg','macOS-arm64.dmg','Windows-x64-Setup.exe','Windows-x64-Portable.exe'].map(suffix => {
    const name = `Ternest-${version}-${suffix}`;
    return {name, state:'uploaded', browser_download_url:`${repository}/releases/download/v${version}/${name}`};
  })};
}
function response(data, status = 200) { return async () => ({ok:status >= 200 && status < 300, status, json:async () => data}); }

test('update versions compare numerically and ignore prerelease or invalid forms', () => {
  assert.equal(newerVersion('v1.0.10','1.0.9'),true);
  assert.equal(newerVersion('2.0.0','1.99.99'),true);
  for (const value of ['1.0.1','1.0.0','0.9.9','1.0.2-beta.1','v01.0.2','garbage']) assert.equal(newerVersion(value,'1.0.1'),false);
});

test('update check selects only published assets for the running system and architecture', async () => {
  for (const [platform, arch, names] of [['darwin','arm64',['macOS-arm64.dmg']],['darwin','x64',['macOS-x64.dmg']],['win32','x64',['Windows-x64-Setup.exe','Windows-x64-Portable.exe']],['win32','arm64',[]]]) {
    let request;
    const result = await checkForUpdates({currentVersion:'1.0.1', platform, arch, fetchImpl:async (...args) => { request=args; return response(release())(); }});
    assert.equal(result.available,true);
    assert.deepEqual(result.downloads.map(item => item.name),names.map(name => `Ternest-1.2.0-${name}`));
    assert.equal(request[0],'https://api.github.com/repos/F1nnCheung/Ternest/releases/latest');
    assert.equal(request[1].redirect,'error');
    assert.equal(JSON.stringify(request).includes('password'),false);
  }
});

test('download checks reject external hosts, alternate repositories, wrong names and credentials', async () => {
  const name = 'Ternest-1.2.0-macOS-x64.dmg';
  const path = `/F1nnCheung/Ternest/releases/download/v1.2.0/${name}`;
  for (const url of [`https://github.com.evil.example${path}`,`https://user:secret@github.com${path}`,`http://github.com${path}`,`https://github.com${path}?extra=true`,`https://github.com/Other/Project/releases/download/v1.2.0/${name}`,`${repository}/releases/download/v1.2.0/Other.dmg`]) assert.equal(releaseDownloadUrl(url,'v1.2.0',name),null);
  const data = release(); data.assets[0].browser_download_url = `https://untrusted.example/${name}`;
  const result = await checkForUpdates({currentVersion:'1.0.1',platform:'darwin',arch:'x64',fetchImpl:response(data)});
  assert.equal(result.available,true); assert.deepEqual(result.downloads,[]);
});

test('update checks handle unchanged versions, missing assets, unpublished releases and network errors', async () => {
  const unchanged = await checkForUpdates({currentVersion:'1.2.0',fetchImpl:response(release())});
  assert.equal(unchanged.available,false); assert.deepEqual(unchanged.downloads,[]);
  const missing = await checkForUpdates({currentVersion:'1.0.1',fetchImpl:response(null,404)});
  assert.equal(missing.latestVersion,null);
  for (const invalid of [{...release(),draft:true},{...release(),prerelease:true},release('1.2.0-beta')]) await assert.rejects(checkForUpdates({currentVersion:'1.0.1',fetchImpl:response(invalid)}),/版本信息无效/);
  await assert.rejects(checkForUpdates({currentVersion:'1.0.1',fetchImpl:response(null,403)}),/暂时无法检查更新/);
  await assert.rejects(checkForUpdates({currentVersion:'1.0.1',fetchImpl:async () => {throw new Error('private network message');}}),/暂时无法检查更新/);
});
