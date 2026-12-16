const { chromium } = require('@playwright/test');
const { spawn } = require('node:child_process');
const { once } = require('node:events');

async function launchPackagedApp(executable, profile) {
  const child = spawn(executable, ['--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0', '--use-mock-keychain', `--data-dir=${profile}`], {
    env: { ...process.env, NODE_OPTIONS: undefined, TERNEST_TEST_PROFILE: profile }, stdio: ['ignore', 'ignore', 'pipe']
  });
  let browser;
  const stop = async () => {
    await browser?.close().catch(() => {});
    if (child.pid && child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit');
      child.kill('SIGTERM');
      const timer = setTimeout(() => child.kill('SIGKILL'), 5000);
      try { await exited; } finally { clearTimeout(timer); }
    }
  };
  try {
    const endpoint = await new Promise((resolve, reject) => {
      let logs = '';
      const onData = data => {
        logs = (logs + data).slice(-8192);
        const address = logs.match(/DevTools listening on (ws:\/\/127\.0\.0\.1:[0-9]+\/devtools\/browser\/[^\s]+)/)?.[1];
        if (address) { cleanup(); resolve(address); }
      };
      const onExit = () => { cleanup(); reject(new Error(`Packaged app exited before its debug endpoint was ready: ${logs}`)); };
      const onError = error => { cleanup(); reject(error); };
      const timer = setTimeout(() => { cleanup(); reject(new Error(`Packaged app debug endpoint timed out: ${logs}`)); }, 30000);
      const cleanup = () => { clearTimeout(timer); child.stderr.off('data', onData); child.off('exit', onExit); child.off('error', onError); };
      child.stderr.on('data', onData); child.once('exit', onExit); child.once('error', onError);
    });
    child.stderr.resume();
    browser = await chromium.connectOverCDP(endpoint);
    return {
      async firstWindow() {
        const context = browser.contexts()[0];
        return context.pages().find(page => page.url().startsWith('file:')) || await context.waitForEvent('page');
      },
      async setContentSize(page, width, height) {
        const session = await page.context().newCDPSession(page);
        try {
          await session.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
          await page.waitForFunction(({ width, height }) => innerWidth === width && innerHeight === height, { width, height });
        } finally { await session.detach(); }
      },
      close: stop
    };
  } catch (error) { await stop(); throw error; }
}

module.exports = { launchPackagedApp };
