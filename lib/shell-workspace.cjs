const crypto = require('node:crypto');

function directoryPath(value) {
  if (typeof value !== 'string' || !value.startsWith('/') || value.length > 8192 || /[\x00-\x1f\x7f]/.test(value)) throw new Error('目录路径无效');
  return value;
}
function shellBootstrap(shell, token) {
  const name = shell.split('/').at(-1);
  const format = `\\033]777;ternest;${token};prompt;%s\\007`;
  const busy = `printf '\\033]777;ternest;${token};busy;\\007'`;
  if (name === 'fish') return ` function __ternest_report --on-event fish_prompt; printf '${format}' (string join '' (printf '%s' "$PWD" | base64)); end; function __ternest_busy --on-event fish_preexec; ${busy}; end\r`;
  const report = `__ternest_report() { local __ternest_status=$?; printf '${format}' "$(printf '%s' "$PWD" | base64 | tr -d '\\r\\n')"; return "$__ternest_status"; };`;
  if (name === 'bash') return ` ${report} case "$(declare -p PROMPT_COMMAND 2>/dev/null)" in 'declare -a'*) PROMPT_COMMAND+=(__ternest_report);; *) PROMPT_COMMAND="\${PROMPT_COMMAND:+$PROMPT_COMMAND; }__ternest_report";; esac\r`;
  if (name === 'zsh') return ` ${report} __ternest_busy() { ${busy}; }; precmd_functions+=(__ternest_report); preexec_functions+=(__ternest_busy)\r`;
  return '';
}
function detectShell(client) {
  return new Promise(resolve => {
    let channel;
    let output = '';
    let finished = false;
    const finish = value => { if (finished) return; finished = true; clearTimeout(timer); resolve(value); };
    const timer = setTimeout(() => { finish(''); channel?.close(); }, 2000);
    client.exec('printf \'%s\' "$SHELL"', (error, stream) => {
      if (error || finished) { stream?.close(); finish(''); return; }
      channel = stream;
      stream.on('data', data => { output += data.toString('utf8'); if (output.length > 512) { finish(''); stream.close(); } });
      stream.on('error', () => finish(''));
      stream.on('close', () => finish(output.trim()));
      stream.stderr.on('data', () => {});
    });
  });
}
class ShellWorkspace {
  constructor({ shell, write, notify, canWrite = () => true }) {
    this.token = crypto.randomBytes(16).toString('hex');
    this.prefix = `\x1b]777;ternest;${this.token};`;
    this.bootstrap = shellBootstrap(shell, this.token);
    this.supported = Boolean(this.bootstrap);
    this.initializing = this.supported;
    this.buffer = '';
    this.path = '';
    this.ready = false;
    this.pending = '';
    Object.assign(this, { write, notify, canWrite });
  }
  snapshot() { return { supported: this.supported, path: this.path, ready: this.ready, pending: Boolean(this.pending) }; }
  input() { this.ready = false; }
  changeDirectory(value) {
    const directory = directoryPath(value);
    if (!this.supported) throw new Error('此 Shell 尚未启用目录同步，支持 Bash、Zsh 和 Fish');
    if (directory === this.path && this.ready && !this.pending) return this.snapshot();
    this.pending = directory; this.resume();
    return this.snapshot();
  }
  resume() {
    if (!this.pending || !this.ready || !this.canWrite()) return;
    const destination = this.pending;
    this.pending = ''; this.ready = false;
    this.write(` cd -- '${destination.replaceAll("'", "'\\''")}'\r`);
  }
  feed(data) {
    this.buffer += data;
    let output = '';
    while (this.buffer) {
      const start = this.buffer.indexOf(this.prefix);
      if (start === -1) {
        let retained = Math.min(this.buffer.length, this.prefix.length - 1);
        while (retained && !this.prefix.startsWith(this.buffer.slice(-retained))) retained--;
        if (!this.initializing) output += this.buffer.slice(0, this.buffer.length - retained);
        this.buffer = retained ? this.buffer.slice(-retained) : '';
        break;
      }
      if (!this.initializing) output += this.buffer.slice(0, start);
      this.buffer = this.buffer.slice(start);
      const end = this.buffer.indexOf('\x07', this.prefix.length);
      if (end === -1) {
        if (this.buffer.length > 65536) { this.buffer = ''; this.ready = false; }
        break;
      }
      const payload = this.buffer.slice(this.prefix.length, end);
      this.buffer = this.buffer.slice(end + 1);
      if (payload === 'busy;') this.ready = false;
      else if (payload.startsWith('prompt;')) {
        const encoded = payload.slice(7);
        if (!/^[A-Za-z0-9+/]*={0,2}$/.test(encoded)) continue;
        try { this.path = directoryPath(Buffer.from(encoded, 'base64').toString('utf8')); } catch { continue; }
        this.initializing = false; this.supported = true; this.ready = true;
        this.notify(this.snapshot()); this.resume();
      }
    }
    return output;
  }
}
module.exports = { ShellWorkspace, detectShell, shellBootstrap, directoryPath };
