// Test-only shutdown: return from the inspector request before app.quit().
// A forced cleanup is always a test failure, never a successful shutdown.
async function closeTestApplication(application, timeout = 15000) {
  const child = application.process();
  if (child.exitCode !== null || child.signalCode !== null) throw new Error(`Test application exited early (${child.exitCode}, ${child.signalCode})`);
  let timer;
  const exited = new Promise(resolve => child.once('exit', (code, signal) => resolve({ code, signal })));
  const deadline = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Test application did not quit within the cleanup deadline')), timeout); });
  const log = message => console.log(`Test application shutdown: ${message.text()}`);
  application.on('console', log);
  try {
    await Promise.race([application.evaluate(({ app, BrowserWindow }) => {
      for (const event of ['before-quit', 'will-quit', 'quit']) app.once(event, () => console.log(event));
      for (const window of BrowserWindow.getAllWindows()) window.once('closed', () => console.log('window closed'));
      setTimeout(() => app.quit(), 0);
    }), deadline]);
    const { code, signal } = await Promise.race([exited, deadline]);
    if (code !== 0 || signal !== null) throw new Error(`Test application shutdown failed (${code}, ${signal})`);
    console.log('Test application shutdown: exited normally with code 0');
  } catch (error) {
    // Only this isolated child is terminated; preserve the failure for CI.
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    throw error;
  } finally {
    clearTimeout(timer);
    application.off('console', log);
  }
}

module.exports = { closeTestApplication };
