import { getPref, setPref, removePref } from './prefs.js';

// Removes the "website" behaviors: context menu, zoom, file-drop navigation, drag ghosts.
export function initDesktopFeel() {
  const editable = (t) => t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement;
  document.addEventListener('contextmenu', (e) => { if (!editable(e.target)) e.preventDefault(); });
  document.addEventListener('dragstart', (e) => e.preventDefault());
  document.addEventListener('dragover', (e) => e.preventDefault());
  document.addEventListener('drop', (e) => e.preventDefault());
  document.addEventListener('wheel', (e) => { if (e.ctrlKey) e.preventDefault(); }, { passive: false });
  document.addEventListener('click', (e) => {
    if (e.target instanceof Element && e.target.closest('a[href]')) e.preventDefault();
  });
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && ['+', '=', '-', '0'].includes(e.key)) e.preventDefault();
  });
}

// Theme preference: 'system' follows the OS, otherwise 'light' or 'dark'. Stored per user.
const systemDark = matchMedia('(prefers-color-scheme: dark)');

export function getThemePref() {
  const v = getPref('theme');
  return v === 'light' || v === 'dark' ? v : 'system';
}

// theme-boot.js repeats this choice, as a plain script that runs before the first paint; keep the two in step.
function applyTheme() {
  const pref = getThemePref();
  document.documentElement.dataset.theme = pref === 'system' ? (systemDark.matches ? 'dark' : 'light') : pref;
}

export function setThemePref(pref) {
  if (pref === 'system') removePref('theme');
  else setPref('theme', pref);
  applyTheme();
}

export function initTheme() {
  applyTheme();
  systemDark.addEventListener('change', applyTheme);
}
