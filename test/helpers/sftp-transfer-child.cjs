const { Client } = require('ssh2');
const { SftpFiles } = require('../../lib/sftp.cjs');

process.once('message', async ({ connection, direction, source, directory }) => {
  const client = new Client();
  try {
    await new Promise((resolve, reject) => client.once('ready', resolve).once('error', reject).connect(connection));
    const files = new SftpFiles(client, update => { if (process.connected) process.send(update); });
    const result = direction === 'upload' ? await files.upload(source, directory) : await files.downloadTo(source, directory);
    await files.transfers.get(result.transferId).done;
  } catch (error) {
    if (process.connected) process.send({ state: 'failed', error: error.message });
    process.exitCode = 1;
  } finally { client.destroy(); process.disconnect(); }
});
