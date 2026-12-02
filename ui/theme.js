(() => {
  const system = matchMedia('(prefers-color-scheme: dark)');
  let preference = 'system';
  try { preference = localStorage.getItem('ternest-theme') || localStorage.getItem('harbor-theme') || 'system'; } catch {}
  if (!['light', 'dark', 'system'].includes(preference)) preference = 'system';
  function apply() {
    document.documentElement.dataset.theme = preference === 'system' ? system.matches ? 'dark' : 'light' : preference;
    document.documentElement.style.colorScheme = document.documentElement.dataset.theme;
    window.dispatchEvent(new Event('ternest-theme-change'));
  }
  window.ternestTheme = {
    get preference() { return preference; },
    set(value) {
      if (!['light', 'dark', 'system'].includes(value)) return;
      preference = value;
      try { localStorage.setItem('ternest-theme', preference); } catch {}
      apply();
    },
    terminal() {
      return document.documentElement.dataset.theme === 'dark'
        ? { background: '#191d23', foreground: '#dfe3e9', cursor: '#96b6ef', selectionBackground: '#354766' }
        : { background: '#fafbfc', foreground: '#24282e', cursor: '#245cba', selectionBackground: '#cbdcf5', black: '#24282e', red: '#ab3434', green: '#277449', yellow: '#88620c', blue: '#245cba', magenta: '#8153a4', cyan: '#157780', white: '#697381', brightBlack: '#697381' };
    }
  };
  system.addEventListener('change', () => { if (preference === 'system') apply(); });
  apply();
})();
