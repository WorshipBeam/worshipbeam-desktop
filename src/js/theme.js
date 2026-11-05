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
// A slide of a design is written "d" and the design's id, then "." and the slide's number when it is not the first
// (see events.js): d12 is the first slide of design 12, d12.2 its third.
export const designRef = (id, slide = 0) => (slide > 0 ? `d${id}.${slide}` : `d${id}`);
const parseDesignRef = (ref) => {
  const m = typeof ref === 'string' ? /^d(\d+)(?:\.(\d+))?$/.exec(ref) : null;
  return m ? { id: Number(m[1]), slide: Number(m[2] ?? 0) } : null;
};

// The design a theme reference points at, or undefined; one that was deleted gives undefined.
export const designOf = (ref, store) => {
  const r = parseDesignRef(ref);
  return r ? store.get().designs[r.id] : undefined;
};

// The theme of the slide a reference points at (the first slide when the design has fewer slides than that now).
const designSlideOf = (ref, store) => {
  const design = designOf(ref, store);
  return design ? design.slides[parseDesignRef(ref).slide] ?? design.slides[0] : undefined;
};

export function resolveTheme(id, store) {
  const { themes, themeList, display } = store.get();
  const slide = designSlideOf(id, store);
  if (slide) return enrichTheme(slide, store); // its own background and layers are the theme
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
