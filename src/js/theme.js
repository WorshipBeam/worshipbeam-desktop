import * as api from './api.js';
import { FALLBACK_THEME } from './render.js';
import { thumbUrl } from './media.js';

// Reloads the themes into the store.
export async function loadThemes(store) {
  const list = await api.listThemes();
  store.set({ themeList: list, themes: Object.fromEntries(list.map((t) => [t.id, t])) });
  return list;
}

// Reloads the designed slides into the store.
export async function loadDesigns(store) {
  const list = await api.listDesigns();
  store.set({ designList: list, designs: Object.fromEntries(list.map((d) => [d.id, d])) });
  return list;
}

// The theme to draw with. `id` is the one chosen for the event or item (null: the default theme from the
// right pane, else the first theme in the list).
// The designed slide a theme reference points at, or undefined. A designed slide is written "d" and its id (see
// events.js); one that was deleted gives undefined.
export const designOf = (ref, store) => (typeof ref === 'string' && ref.startsWith('d') ? store.get().designs[Number(ref.slice(1))] : undefined);

export function resolveTheme(id, store) {
  const { themes, themeList, display } = store.get();
  const design = designOf(id, store);
  if (design) return enrichTheme(design.theme, store); // its own background and layers are the theme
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
    background: bg && bg.mode === 'image' && media[bg.media_id]?.path
      ? { ...bg, url: api.convertFileSrc(media[bg.media_id].path), ...(media[bg.media_id].kind === 'video' ? { video: true, poster: thumbUrl(media[bg.media_id]) } : {}) }
      : bg,
    layers: (theme.layers ?? []).map(withUrl),
  };
}
