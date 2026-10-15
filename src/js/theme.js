import * as api from './api.js';
import { FALLBACK_THEME } from './render.js';

// Reloads the themes into the store.
export async function loadThemes(store) {
  const list = await api.listThemes();
  store.set({ themeList: list, themes: Object.fromEntries(list.map((t) => [t.id, t])) });
  return list;
}

// The theme to draw with. `id` is the one chosen for the event or item (null: the default theme from the
// right pane, else the first theme in the list).
export function resolveTheme(id, store) {
  const { themes, themeList, display } = store.get();
  return enrichTheme((themes[id] ?? themes[display.themeId] ?? themeList[0])?.theme ?? FALLBACK_THEME, store);
}

// A copy of the theme where image items carry the address to load (an image deleted from the library
// simply has none and is skipped).
export function enrichTheme(theme, store) {
  const { media } = store.get();
  const withUrl = (l) => ({
    ...l,
    ...(l.kind === 'image' && media[l.media_id]?.path ? { url: api.convertFileSrc(media[l.media_id].path) } : {}),
    ...(l.children?.length ? { children: l.children.map(withUrl) } : {}),
  });
  const bg = theme.background;
  return {
    ...theme,
    background: bg && bg.mode === 'image' && media[bg.media_id]?.path ? { ...bg, url: api.convertFileSrc(media[bg.media_id].path) } : bg,
    layers: (theme.layers ?? []).map(withUrl),
  };
}
