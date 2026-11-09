// Runs before the page's styles, so the first thing painted already has the right colors (no light flash in dark mode).
// A plain script, not a module: modules wait for all their imports. The same choice is applied again by desktop.js.
(() => {
  let pref = null;
  try { pref = localStorage.getItem('theme'); } catch { /* storage can be blocked: follow the system */ }
  const dark = pref === 'dark' || (pref !== 'light' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
})();
