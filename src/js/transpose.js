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

// The keys a song can be moved to, as the Key menu lists them: one per semitone from -5 to +6, named from the song's own
// key ("G", "Am"). A song with no usable key gets "+2 semitones" and so on. Flat keys are spelled the usual way (Bb, Eb).
const MAJOR = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
const MINOR = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'G#', 'A', 'Bb', 'B'];
const ROOTS = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

export function keyChoices(originalKey) {
  const m = /^([A-G])([#b♯♭]?)(m(?!aj)|min)?/.exec(String(originalKey ?? '').trim());
  const out = [];
  for (let n = -5; n <= 6; n++) {
    let label;
    if (n === 0) label = m ? `${originalKey.trim()} (original)` : 'Original key';
    else if (m) {
      const root = (ROOTS[m[1]] + (m[2] === '#' || m[2] === '♯' ? 1 : m[2] ? -1 : 0) + n + 120) % 12;
      label = (m[3] ? MINOR : MAJOR)[root] + (m[3] ? 'm' : '');
    } else label = n > 0 ? `+${n} semitones` : `−${-n} semitones`;
    out.push({ value: String(n), label });
  }
  return out;
}

// The song editor's key menu: "No key", then every major key and every minor key. A key saved in another spelling
// ("G major", "gm", "Gb") is shown as the matching one; one that cannot be read stays as it was, as its own entry.
export const KEY_NAMES = [...MAJOR, ...MINOR.map((k) => `${k}m`)];

// The key with the tempo and time signature, as a slide's Key layer shows them: "F 100 4/4". Null when there are none.
export const keyLine = (song) => [song?.key, song?.tempo, song?.time_signature].filter(Boolean).join(' ') || null;

export function normalizeKey(text) {
  const t = String(text ?? '').trim();
  if (!t || KEY_NAMES.includes(t)) return t;
  const m = /^([A-Ga-g])\s*([#b♯♭]?)\s*(m|min|minor|maj|major|M)?$/.exec(t);
  if (!m) return t;
  const minor = /^(m|min|minor)$/.test(m[3] ?? '');
  const root = (ROOTS[m[1].toUpperCase()] + (m[2] === '#' || m[2] === '♯' ? 1 : m[2] ? -1 : 0) + 12) % 12;
  return minor ? `${MINOR[root]}m` : MAJOR[root];
}

// How a song is loaded for showing: lines per slide (the theme's choice, else the display setting), and its key change.
// `themeId` is the theme the song is shown with (null: the default theme).
// `itemLines`: lines per slide that the run-sheet item has chosen for itself (it beats the theme's and the display setting).
export const songOptions = (store, songId, themeId = null, itemLines = null) => ({ maxLines: itemLines ?? linesPerSlide(store, themeId), transpose: getTranspose(songId) });

// A designed slide has no line limit. Only the number is read, so the theme is not copied.
export function linesPerSlide(store, themeId = null) {
  const { themes, themeList, display } = store.get();
  const theme = designOf(themeId, store) ? null : (themes[themeId] ?? themes[display.themeId] ?? themeList?.[0])?.theme;
  return theme?.max_lines || display.maxLines;
}
