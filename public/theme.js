'use strict';

const themeControl = (() => {
  const key = 'orp-theme';
  const system = matchMedia('(prefers-color-scheme: dark)');
  const choices = { light: 'Claro', dark: 'Oscuro', system: 'Sistema' };
  const defaultPreference = 'light';
  let preference = defaultPreference;

  function readPreference() {
    try {
      const saved = localStorage.getItem(key);
      preference = Object.hasOwn(choices, saved) ? saved : defaultPreference;
    } catch { /* The selector still works for the current page. */ }
  }

  function applyTheme() {
    const theme = preference === 'system' ? (system.matches ? 'dark' : 'light') : preference;
    document.documentElement.dataset.theme = theme;
    document.querySelector('link[rel="icon"]').href = `/logo-${theme}.svg`;
    for (const select of document.querySelectorAll('[data-theme-picker]')) select.value = preference;
  }

  readPreference();
  applyTheme();
  system.addEventListener('change', applyTheme);
  window.addEventListener('storage', (event) => {
    if (event.key !== key && event.key !== null) return;
    readPreference();
    applyTheme();
  });
  document.addEventListener('change', (event) => {
    const select = event.target;
    if (!select.matches('[data-theme-picker]') || !Object.hasOwn(choices, select.value)) return;
    preference = select.value;
    try { localStorage.setItem(key, preference); } catch { /* Storage can be disabled. */ }
    applyTheme();
  });

  return () => `<label class="theme-picker">Apariencia <select data-theme-picker>
    ${Object.entries(choices).map(([value, label]) => `<option value="${value}"${value === preference ? ' selected' : ''}>${label}</option>`).join('')}
  </select></label>`;
})();
