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

// How a song is loaded for showing: lines per slide from the display settings, and its key change.
export const songOptions = (store, songId) => ({ maxLines: store.get().display.maxLines, transpose: getTranspose(songId) });
