(() => {
  const tooltip = document.createElement('div');
  tooltip.id = 'button-tooltip'; tooltip.className = 'button-tooltip'; tooltip.setAttribute('role', 'tooltip'); tooltip.hidden = true;
  let target;
  let timer;
  let originalTitle;
  let originalDescription;
  function hide() {
    clearTimeout(timer); tooltip.hidden = true;
    if (target) {
      if (originalTitle !== null) target.setAttribute('title', originalTitle);
      if (originalDescription === null) target.removeAttribute('aria-describedby'); else target.setAttribute('aria-describedby', originalDescription);
    }
    target = null;
  }
  function prepare(element, immediate = false) {
    if (target === element) return;
    hide();
    const label = element.dataset.tooltip || element.getAttribute('title') || element.getAttribute('aria-label') || element.textContent.trim();
    if (!label) return;
    target = element; originalTitle = element.getAttribute('title'); originalDescription = element.getAttribute('aria-describedby');
    element.removeAttribute('title');
    timer = setTimeout(() => {
      if (!element.isConnected) return hide();
      (document.querySelector('dialog[open]') || document.body).append(tooltip);
      tooltip.textContent = label; tooltip.hidden = false;
      element.setAttribute('aria-describedby', [originalDescription, tooltip.id].filter(Boolean).join(' '));
      const bounds = element.getBoundingClientRect();
      tooltip.style.left = `${Math.max(8, Math.min(bounds.left + bounds.width / 2 - tooltip.offsetWidth / 2, innerWidth - tooltip.offsetWidth - 8))}px`;
      tooltip.style.top = `${bounds.bottom + tooltip.offsetHeight + 12 > innerHeight ? Math.max(8, bounds.top - tooltip.offsetHeight - 8) : bounds.bottom + 8}px`;
    }, immediate ? 0 : 250);
  }
  document.addEventListener('pointerover', event => { const element = event.target.closest('button, summary'); if (element) prepare(element); });
  document.addEventListener('pointerout', event => { if (target && !target.contains(event.relatedTarget)) hide(); });
  document.addEventListener('focusin', event => { const element = event.target.closest('button, summary'); if (element) prepare(element, true); });
  document.addEventListener('focusout', hide);
  document.addEventListener('pointerdown', hide);
  document.addEventListener('keydown', event => { if (event.key === 'Escape') hide(); });
  document.addEventListener('scroll', hide, true);
  window.addEventListener('blur', hide);
  window.addEventListener('ternest-language-change', () => { if (target) originalTitle = target.getAttribute('title'); hide(); });
  window.ternest.subscribe(message => { if (message.event === 'locked') hide(); });
})();
