function renderVaultSecuritySettings() {
  const row = (title, description, action, label) => `<div class="settings-row"><div><strong>${t(title)}</strong><span>${t(description)}</span></div><button type="button" class="button" data-vault-security="${action}">${t(label)}</button></div>`;
  if (state.status.preferences.backupEnabled) $('.sync-panel .settings-row').insertAdjacentHTML('afterend', row('备份加密口令', '只用于加密备份文件，与工作台锁定口令独立', 'data-password', '修改备份加密口令'));
  if (state.status.workspaceLockEnabled) $('.security-panel').insertAdjacentHTML('beforeend', row('解锁口令', '用于解锁工作台，修改后不影响已有备份', 'change', '修改解锁口令') + row('密保问题', state.status.recoveryEnabled ? '已设置，可在忘记解锁口令时重设' : '未设置，请补充密保问题以便重设口令', 'setup', state.status.recoveryEnabled ? '更换密保' : '设置密保'));
}

async function openVaultSecurity(mode) {
  if (!['setup', 'change', 'data-password', 'recover', 'lock-enable', 'backup-enable'].includes(mode)) throw new Error(t('操作不支持'));
  const information = mode === 'recover' ? await call('recoveryInfo') : null;
  const recoveringUnlocked = mode === 'recover' && state.status?.unlocked;
  closeModal?.({ accepted: false });
  const root = $('#modal-root');
  const context = { phase: mode === 'recover' ? 'verify' : 'edit', token: '', busy: false };
  const title = t(({ setup: '设置密保问题', change: '修改解锁口令', 'data-password': '修改备份加密口令', recover: '重设解锁口令', 'lock-enable': '开启工作台锁定', 'backup-enable': '设置备份加密口令' })[mode]);
  root.innerHTML = `<dialog class="native-dialog vault-security-dialog" aria-labelledby="vault-security-title"><header class="vault-security-heading"><div class="vault-security-kicker"><img src="assets/logo.svg" width="20" height="20" alt=""><span>Ternest / ${t('本地保险库')}</span></div><button type="button" class="icon-button" data-security-close aria-label="${t('关闭')}">${icon('x')}</button></header><form><div data-security-body></div><p class="form-error" data-security-error role="alert"></p><footer class="vault-security-footer"><button type="button" class="text-button" data-security-back></button><button type="submit" class="button primary"></button></footer></form></dialog>`;
  const dialog = root.querySelector('dialog');
  const form = dialog.querySelector('form');
  const body = dialog.querySelector('[data-security-body]');
  const error = dialog.querySelector('[data-security-error]');
  const submit = form.querySelector('[type=submit]');
  const back = dialog.querySelector('[data-security-back]');
  const clearInputs = () => { for (const input of form.querySelectorAll('input')) if (input.type !== 'checkbox') input.value = ''; };
  const cancelPending = () => { if (context.token) call('cancelRecovery', { token: context.token }).catch(() => {}); context.token = ''; };
  closeModal = () => {
    clearInputs(); cancelPending(); closeModal = null; root.replaceChildren();
    if (context.phase === 'done' && state.status?.unlocked) { if (mode === 'recover' && !recoveringUnlocked) restoreWorkspace(); else { updateChrome(); renderSync(); } }
  };
  const close = () => { if (!context.busy) dialog.close(); };
  dialog.querySelector('[data-security-close]').onclick = close;
  dialog.onclose = () => { if (dialog.isConnected) closeModal?.(); };
  dialog.oncancel = event => { if (context.busy) event.preventDefault(); };
  const field = (name, label, options = {}) => `<div class="field"><label for="vault-security-${name}">${t(name === 'currentPassword' ? '当前解锁口令' : label)}</label><input id="vault-security-${name}" name="${name}" type="${name === 'answer' ? 'text' : 'password'}" ${name === 'answer' ? '' : `minlength="${options.minimum || 1}" maxlength="${options.maximum || 4096}"`} autocomplete="${name === 'currentPassword' ? 'current-password' : name === 'answer' ? 'off' : 'new-password'}" spellcheck="false" required>${name === 'currentPassword' ? `<button type="button" class="text-button vault-security-forgot" data-vault-security="recover">${t('忘记口令？')}</button>` : ''}${options.hint ? `<small>${t(options.hint)}</small>` : ''}</div>`;
  const note = text => `<aside class="vault-security-note">${escape(t(text))}</aside>`;
  const steps = (labels, position) => `<ol class="vault-security-steps">${labels.map((label, index) => `<li ${index === position ? 'aria-current="step"' : ''} class="${index < position ? 'complete' : index === position ? 'active' : ''}"><span>${index < position ? icon('check') : index + 1}</span><b>${t(label)}</b></li>`).join('')}</ol>`;
  const passwordFields = () => `<div class="vault-security-passwords">${field('newPassword', ['data-password', 'backup-enable'].includes(mode) ? '备份加密口令' : '新解锁口令', { minimum: 6, hint: '至少 6 个字符，建议使用独有的长口令' })}${field('confirmation', ['data-password', 'backup-enable'].includes(mode) ? '再次输入备份加密口令' : '再次输入新解锁口令', { minimum: 6 })}</div>`;
  const syncNote = () => note(mode === 'data-password' ? '新备份使用新的备份加密口令。旧备份仍需旧口令，解锁口令保持不变。' : '修改解锁口令不会更改备份加密口令或已有备份。');
  function render() {
    error.textContent = '';
    let contents = `<h2 id="vault-security-title">${context.phase === 'done' ? t('已完成') : title}</h2>`;
    let action = title;
    back.textContent = t('取消'); back.onclick = close;
    if (mode === 'recover') contents += steps(['验证身份', '设置新口令', '已完成'], ['verify', 'password', 'done'].indexOf(context.phase));
    if (context.phase === 'done') {
      contents += `<div class="vault-security-result">${icon('shield-check')}<strong>${t(mode === 'lock-enable' ? '工作台锁定已开启' : mode === 'backup-enable' ? '自动备份已开启' : mode === 'data-password' ? '备份加密口令已更新' : mode === 'setup' ? '密保已保存' : '解锁口令已更新')}</strong><p>${t('连接资料已重新加密，保存在这台设备')}</p></div>`;
      if (['recover', 'change', 'data-password'].includes(mode)) contents += syncNote();
      action = t('返回工作台'); back.hidden = true;
    } else if (mode === 'recover' && !information.enabled) {
      contents += `<p class="vault-security-intro">${t('未设置密保问题')}</p>${note('请使用正确的解锁口令；也可从其他设备导出备份，用数据加密密码在新保险库恢复。')}`;
      action = t('返回解锁'); back.hidden = true;
    } else if (mode === 'recover' && context.phase === 'verify') {
      contents += `<p class="vault-security-intro">${t('先验证恢复凭据，再设置新解锁口令')}</p>`;
      contents += `<div class="vault-security-question"><span>${t('密保问题')}</span><strong>${escape(vaultRecoveryQuestions.includes(information.question) ? t(information.question) : information.question)}</strong></div>${field('answer', '密保答案', { hint: '支持汉字、数字和英文，区分大小写' })}`;
      action = t('验证并继续');
    } else if (mode === 'recover' && context.phase === 'password') {
      contents += `<p class="vault-security-intro">${t('身份已验证，本次验证在 5 分钟内有效')}</p>${passwordFields()}${syncNote()}`;
      action = t(mode === 'data-password' ? '保存备份加密口令' : '保存新口令');
      back.textContent = t('重新验证'); back.onclick = () => { cancelPending(); context.phase = 'verify'; render(); };
    } else if (mode === 'setup' || mode === 'lock-enable') {
      contents += `<p class="vault-security-intro">${t('选一个问题，记住一个只有你知道的答案')}</p>${mode === 'lock-enable' ? passwordFields() : field('currentPassword', '当前主口令')}<div class="vault-security-field-group"><div class="field"><label for="vault-security-question">${t('密保问题')}</label><select id="vault-security-question" name="question" required><option value="">${t('请选择一个问题')}</option>${vaultRecoveryQuestions.map(question => `<option value="${escape(question)}">${escape(t(question))}</option>`).join('')}</select></div>${field('answer', '密保答案', { hint: '支持汉字、数字和英文，区分大小写' })}</div>`;
      action = t('保存密保');
    } else if (mode === 'change' || mode === 'data-password' || mode === 'backup-enable') {
      contents += `${state.status.workspaceLockEnabled ? field('currentPassword', '当前主口令') : ''}${passwordFields()}${note('备份加密口令请另行妥善保存，恢复备份时需要输入')}`;
      action = t(['data-password', 'backup-enable'].includes(mode) ? '保存备份加密口令' : '保存新口令');
    }
    clearInputs(); body.innerHTML = contents; submit.textContent = action;
    enhancePasswordFields(dialog);
    form.querySelector('input:not([type=checkbox]), select')?.focus();
  }
  form.onsubmit = async event => {
    event.preventDefault();
    if (context.busy) return;
    if (context.phase === 'done') { closeModal?.(); return; }
    if (mode === 'recover' && !information.enabled) { close(); return; }
    if (!form.reportValidity()) return;
    const values = Object.fromEntries(new FormData(form));
    error.textContent = '';
    if (values.newPassword !== values.confirmation) { error.textContent = t(['data-password', 'backup-enable'].includes(mode) ? '两次输入的备份加密口令不一致' : '两次输入的口令不一致'); return; }
    context.busy = true;
    dialog.querySelectorAll('button').forEach(button => { button.disabled = true; });
    try {
      let result;
      if (mode === 'recover' && context.phase === 'verify') {
        const verified = await call('verifyRecovery', values);
        if (!dialog.isConnected) { call('cancelRecovery', { token: verified.token }).catch(() => {}); return; }
        context.token = verified.token; context.phase = 'password'; render(); return;
      }
      if (mode === 'lock-enable') result = await call('enableWorkspaceLock', { ...values, password: values.newPassword });
      else if (mode === 'backup-enable') result = await call('enableBackups', values);
      else if (mode === 'recover') result = await call('completeRecovery', { token: context.token, newPassword: values.newPassword, confirmation: values.confirmation });
      else result = await call(({ change: 'changePassword', 'data-password': 'changeDataPassword', setup: 'setRecovery' })[mode], values);
      if (!dialog.isConnected) return;
      context.phase = 'done'; context.token = '';
      state.status = result;
      if (mode === 'lock-enable') {
        closeModal?.(); toast(t('工作台锁定已开启')); return;
      }
      render();
    } catch (failure) { if (dialog.isConnected) { error.textContent = failure.message; clearInputs(); form.querySelector('input')?.focus(); } }
    finally { context.busy = false; if (dialog.isConnected) dialog.querySelectorAll('button').forEach(button => { button.disabled = false; }); for (const name of Object.keys(values)) values[name] = ''; }
  };
  render(); dialog.showModal();
}

document.addEventListener('click', event => {
  const button = event.target.closest('[data-vault-security]');
  if (button && !button.disabled) openVaultSecurity(button.dataset.vaultSecurity).catch(error => toast(error.message));
});
