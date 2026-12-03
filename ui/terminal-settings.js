const localTerminalFontFallback = `"MesloLGS NF", "MesloLGS Nerd Font Mono", "JetBrainsMono Nerd Font Mono", "Symbols Nerd Font Mono", ${window.ternest.platform === 'darwin' ? '"SFMono-Regular", Menlo' : window.ternest.platform === 'win32' ? 'Consolas, "Cascadia Mono"' : '"Liberation Mono"'}, monospace`;
const localTerminalFonts = {
  system: { name: '系统等宽字体', family: localTerminalFontFallback },
  'meslolgs-nf': { name: 'MesloLGS NF', family: localTerminalFontFallback },
  'source-code-pro': { name: 'Source Code Pro', family: `"Source Code Pro", ${localTerminalFontFallback}` },
  'jetbrains-mono': { name: 'JetBrains Mono', family: `"JetBrains Mono", ${localTerminalFontFallback}` },
  ...(window.ternest.platform === 'darwin' ? { menlo: { name: 'Menlo', family: `Menlo, ${localTerminalFontFallback}` } } : {}),
  ...(window.ternest.platform === 'win32' ? { consolas: { name: 'Consolas', family: `Consolas, ${localTerminalFontFallback}` } } : {})
};
function applyLocalTerminalSettings(session) {
  if (session.kind !== 'local') return;
  const preferences = state.status?.preferences;
  if (!preferences) return;
  session.terminal.options.fontFamily = (localTerminalFonts[preferences.localTerminalFont] || localTerminalFonts.system).family;
  session.terminal.options.fontSize = preferences.localTerminalFontSize || 14;
  session.terminal.options.macOptionIsMeta = window.ternest.platform === 'darwin' && Boolean(preferences.localTerminalOptionMeta);
  session.terminal.options.drawBoldTextInBrightColors = preferences.localTerminalBrightBold !== false;
  if (session.opened && session.element.isConnected) session.fit.fit();
}
function renderLocalTerminalSettings() {
  const preferences = state.status.preferences;
  const toggles = [
    ['local-terminal-copy-paste', 'localTerminalCopyPaste', '选中复制、右键粘贴', '选中文本即复制到系统剪贴板，右键直接粘贴'],
    ['local-terminal-bell', 'localTerminalBell', '提示音', '收到终端响铃信号时播放系统提示音'],
    ...(window.ternest.platform === 'darwin' ? [['local-terminal-option-meta', 'localTerminalOptionMeta', 'Option 作为 Meta 键', '开启后 Option 组合键发送 Meta 序列']] : []),
    ['local-terminal-bright-bold', 'localTerminalBrightBold', '粗体使用亮色', '使用 ANSI 亮色显示粗体文本']
  ];
  const rows = toggles.map(([id, name, label, description]) => `<div class="settings-row"><div><label for="${id}">${t(label)}</label><span>${t(description)}</span></div><input class="settings-switch" id="${id}" type="checkbox" role="switch" aria-label="${t(label)}" ${preferences[name] ? 'checked' : ''}></div>`).join('');
  $('#preferences-error').insertAdjacentHTML('beforebegin', `<div class="panel local-terminal-panel"><h2>${t('本机终端')}</h2><p>${t('仅影响本机终端，偏好保存在当前设备')}</p><div class="settings-row"><div><label for="local-terminal-font">${t('字体')}</label><span>${t('图标提示符需安装 MesloLGS NF 等 Nerd Font；未安装字体时回退')}</span></div><select id="local-terminal-font" aria-label="${t('字体')}">${Object.entries(localTerminalFonts).map(([value, font]) => `<option value="${value}" ${preferences.localTerminalFont === value ? 'selected' : ''}>${t(font.name)}</option>`).join('')}</select></div><div class="settings-row"><div><label for="local-terminal-font-size">${t('字号')}</label><span>${t('调整后立即应用到已打开的本机终端')}</span></div><select id="local-terminal-font-size" aria-label="${t('字号')}">${Array.from({ length: 23 }, (_, index) => index + 10).map(size => `<option value="${size}" ${preferences.localTerminalFontSize === size ? 'selected' : ''}>${size} px</option>`).join('')}</select></div>${rows}<div class="settings-row"><div><label for="local-terminal-type">${t('终端类型（TERM）')}</label><span>${t('设置新建 Shell 的 TERM 环境变量；下次新建终端生效，显示仍使用 xterm 渲染')}</span></div><select id="local-terminal-type" aria-label="${t('终端类型（TERM）')}">${['xterm-256color', 'xterm', 'linux', 'vt100'].map(value => `<option value="${value}" ${preferences.localTerminalType === value ? 'selected' : ''}>${value}</option>`).join('')}</select></div></div>`);
  const fields = [['local-terminal-font', 'localTerminalFont'], ['local-terminal-font-size', 'localTerminalFontSize'], ['local-terminal-type', 'localTerminalType'], ...toggles.map(([id, name]) => [id, name])];
  for (const [id, name] of fields) {
    const input = document.getElementById(id);
    input.onchange = async () => {
      const value = input.type === 'checkbox' ? input.checked : name === 'localTerminalFontSize' ? Number(input.value) : input.value;
      input.disabled = true;
      try {
        const result = await call('preferences', { [name]: value });
        if (!state.status?.unlocked) return;
        state.status = result;
        for (const session of state.sessions.values()) applyLocalTerminalSettings(session);
        if (state.view === 'sync') renderSync();
      } catch (error) { if ($('#preferences-error')) $('#preferences-error').textContent = error.message; if (input.isConnected) input.disabled = false; }
    };
  }
}
