import { el } from './components/form.js';
import { icon } from './icons.js';
import { thumbUrl, describeMedia, pickMediaFiles, importFromPaths } from './media.js';

// Pieces shared by every list of library files (Media tab, background picker, image picker, run-sheet dialogs).

// Stand-in for the thumbnail of an audio file.
export function audioArt() {
  const art = el('span', 'audio-art');
  art.append(icon('music', 18));
  return art;
}

// One row: thumbnail (or audio icon), name, and kind and size.
export function renderMediaRow(row, m) {
  let art;
  if (m.kind === 'audio') {
    art = audioArt();
  } else {
    art = el('img', 'thumb');
    art.src = thumbUrl(m);
    art.alt = '';
    art.loading = 'lazy';
    art.draggable = false;
  }
  row.append(art, el('span', 'grow', m.name), el('span', 'dim', describeMedia(m)));
}

// One card of the grid view: picture (or an icon for audio), a badge for video, and the name.
export function renderMediaCell(cell, m) {
  const art = el('div', 'cell-art');
  if (m.kind === 'audio') {
    art.classList.add('cell-audio');
    art.append(icon('music', 28));
  } else {
    const img = el('img');
    img.src = thumbUrl(m);
    img.alt = '';
    img.loading = 'lazy';
    img.draggable = false;
    art.append(img);
    if (m.kind === 'video') {
      const badge = el('span', 'cell-badge');
      badge.append(icon('play', 10));
      art.append(badge);
    }
  }
  const name = el('div', 'cell-name', m.name);
  cell.title = m.name;
  cell.append(art, name);
}

const KIND_WORDS = { image: 'images', video: 'videos', audio: 'audio files' };

// Imports files into the library. Returns the new items of the wanted kinds (anything else is still added to the
// library, and the note says so). onStatus(text) gets the problems and warnings to show, or '' when there are none.
export async function importIntoLibrary({ store, paths, kinds, onStatus, folder = null }) {
  const notes = [];
  const done = await importFromPaths(paths, store, (msg) => notes.push(msg), folder);
  const wanted = done.filter((m) => kinds.includes(m.kind));
  if (wanted.length < done.length) notes.push(`Only ${kinds.map((k) => KIND_WORDS[k]).join(' and ')} can be used here. The others were added to the Media library.`);
  onStatus(notes.join(' '));
  return wanted;
}

// The Import button: ask for files, then import them.
export async function chooseAndImport({ store, kinds, onStatus, folder = null }) {
  onStatus('');
  const paths = await pickMediaFiles(kinds);
  return paths.length ? importIntoLibrary({ store, paths, kinds, onStatus, folder }) : [];
}
