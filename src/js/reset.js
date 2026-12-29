import * as api from './api.js';
import { DEFAULT_DISPLAY, updateDisplay } from './display.js';
import { loadThemes } from './theme.js';
import { setThemePref } from './desktop.js';
import { removePref } from './prefs.js';

// Settings kept in this window's own storage. "Reset settings" clears exactly these. Songs, the Bible, events,
// run sheets and the media library live elsewhere and are never touched here.
const PREFERENCE_KEYS = [
  'display',      // default background, transitions, default theme
  'autoLive', 'verseOnly', 'showChords', 'settingsOpen', 'timerOpen',
  'w-list', 'w-slides', 'w-right', 'w-props', 'w-media', 'w-folders', 'h-events', // pane sizes
  'lastEvent', 'customLangs', 'fontLangs',
  'updateCheck', 'betaUpdates', 'lastUpdateCheck', 'updateInfo', // the update check
  'theme',        // light / dark mode
  'livePreview', 'previewAnimation', // the Live pane's preview
];
const SIZE_VARIABLES = ['--w-list', '--w-slides', '--w-right', '--w-props', '--w-media', '--w-folders', '--h-events'];

// Back to the original themes; the default theme choice is cleared because theme numbers are reused.
export async function resetThemes(store) {
  await api.resetThemes();
  updateDisplay(store, { themeId: null, themeIdSongs: null, themeIdBible: null });
  await loadThemes(store);
}

// Puts the display and layout preferences back to how the app first starts, without reloading the window.
export function resetSettings(store) {
  for (const key of PREFERENCE_KEYS) removePref(key); // if storage is unavailable the in-memory reset below still applies
  for (const name of SIZE_VARIABLES) document.documentElement.style.removeProperty(name);
  setThemePref('system');
  window.dispatchEvent(new Event('live-preview-changed')); // the preview is back to its default
  store.set({ display: { ...DEFAULT_DISPLAY }, autoLive: true, verseOnly: null, showChords: false, settingsOpen: false, timerOpen: false, update: null });
}
