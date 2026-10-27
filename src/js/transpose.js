import { designOf } from './theme.js';
import { getJson, setJson } from './prefs.js';

// The key change chosen for each song (semitones, -5 to +6), kept with the other preferences.
// A song's stored chords are never changed; this only says how it is shown and printed.
const KEY = 'transpose';

export const allTransposes = () => getJson(KEY, {});
export const getTranspose = (songId) => Number(allTransposes()[songId]) || 0;

export function setTranspose(songId, semitones) {
  const all = allTransposes();
  const wrapped = ((semitones % 12) + 12) % 12;
  const value = wrapped > 6 ? wrapped - 12 : wrapped; // -5 .. +6
  if (value === 0) delete all[songId];
  else all[songId] = value;
  setJson(KEY, all);
  return value;
}

// How a song is loaded for showing: lines per slide (the theme's choice, else the display setting), and its key change.
// `themeId` is the theme the song is shown with (null: the default theme).
export const songOptions = (store, songId, themeId = null) => ({ maxLines: linesPerSlide(store, themeId), transpose: getTranspose(songId) });

// A designed slide has no line limit. Only the number is read, so the theme is not copied.
export function linesPerSlide(store, themeId = null) {
  const { themes, themeList, display } = store.get();
  const theme = designOf(themeId, store) ? null : (themes[themeId] ?? themes[display.themeId] ?? themeList?.[0])?.theme;
  return theme?.max_lines || display.maxLines;
}
