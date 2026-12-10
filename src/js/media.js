import * as api from './api.js';
import { openModal } from './components/modal.js';
import { el } from './components/form.js';

export const mediaUrl = (m) => api.convertFileSrc(m.path);
// Thumbnail for lists; an image can stand in for its own thumbnail, a video cannot.
export const thumbUrl = (m) => (m.thumb ? api.convertFileSrc(m.thumb) : m.kind === 'image' ? mediaUrl(m) : '');

// The files of a picture, video or audio run-sheet item: [{ id, fit }]. An item can hold several (listed in its body as
// JSON); an older one has only `media_id`. `fit` is null when the file uses the item's own fit.
export function itemFiles(item) {
  try {
    const list = JSON.parse(item.body ?? '')?.files;
    if (Array.isArray(list) && list.length) return list.map((f) => ({ id: f.id, fit: f.fit ?? null }));
  } catch { /* no list: a single file */ }
  return item.media_id != null ? [{ id: item.media_id, fit: null }] : [];
}
// The `body` that stores a list of files (none for a single file with no fit of its own, which is how older items are).
export const filesBody = (files) => (files.length > 1 || files.some((f) => f.fit) ? JSON.stringify({ files: files.map((f) => (f.fit ? { id: f.id, fit: f.fit } : { id: f.id })) }) : null);

export const formatBytes = (n) => (n >= 1073741824 ? `${(n / 1073741824).toFixed(1)} GB` : n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
export const describeMedia = (m) => `${m.kind === 'video' ? 'Video · ' : m.kind === 'audio' ? 'Audio · ' : ''}${formatBytes(m.bytes)}`;

const LARGE_VIDEO = 300 * 1024 * 1024;
const EXTENSIONS = {
  image: ['png', 'jpg', 'jpeg', 'webp', 'gif'],
  video: ['mp4', 'm4v', 'mov', 'webm'],
  audio: ['mp3', 'm4a', 'wav', 'ogg', 'oga', 'flac'],
};

// Reloads the library into the store (most recently used first).
export async function loadMedia(store) {
  const [list, folders] = await Promise.all([api.listMedia(), api.listMediaFolders()]);
  store.set({ mediaList: list, media: Object.fromEntries(list.map((m) => [m.id, m])), mediaFolders: folders });
  return list;
}

// ----- linked folders: files that stay where they are on the user's disk -----
// The folders are looked at again when the app starts, when the Media tab is opened, when the window comes back to
// the front and on request (no timer). A scan that finds changes reloads the library, and the pictures of new files
// are made one by one in the background.
let scanning = null;
let lastScan = 0;
const SCAN_GAP = 3000; // a window that keeps losing and gaining focus does not rescan every time
const triedThumbs = new Set(); // a file whose picture could not be made (a file that changes later gets another try after a restart)

export function refreshLinked(store, { force = false, id = null } = {}) {
  if (!store.get().mediaFolders.some((f) => f.kind === 'linked')) return Promise.resolve(false);
  if (scanning) return scanning;
  if (!force && Date.now() - lastScan < SCAN_GAP) return Promise.resolve(false);
  scanning = (async () => {
    try {
      const report = await api.scanMediaFolders(id);
      lastScan = Date.now();
      const changed = report.added + report.removed + report.changed > 0;
      if (changed || force) await loadMedia(store); // a forced look also shows a drive that came or went
      return changed;
    } finally {
      scanning = null;
    }
  })();
  scanning.then(() => makeLinkedThumbs(store)).catch(() => {});
  return scanning;
}

let makingThumbs = false;
async function makeLinkedThumbs(store) {
  if (makingThumbs) return;
  makingThumbs = true;
  try {
    const made = new Set(); // done in this run (the list in the store is only reloaded now and then)
    let unseen = 0; // pictures made since the library was last reloaded
    for (;;) {
      const next = store.get().mediaList.find((m) => m.linked && !m.thumb && m.kind !== 'audio' && !m.missing && !made.has(m.id) && !triedThumbs.has(m.id));
      if (!next) break;
      try {
        const url = api.convertFileSrc(next.path);
        const blob = await withTimeout(next.kind === 'video' ? videoThumb(url) : imageThumb(url));
        await api.saveMediaThumb(next.id, new Uint8Array(await blob.arrayBuffer()));
        made.add(next.id);
        unseen++;
      } catch {
        triedThumbs.add(next.id); // it stays listed without a picture, and is not tried again until the app restarts
      }
      if (unseen >= 12) { unseen = 0; await loadMedia(store); } // the pictures show up as they are made
    }
    if (unseen > 0) await loadMedia(store);
  } finally {
    makingThumbs = false;
  }
}

// ----- thumbnails, made from the copy in the library (the asset route allows reading it back) -----
const withTimeout = (promise, ms = 20000) =>
  Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new Error('timed out')), ms))]);

const once = (target, ok) =>
  new Promise((resolve, reject) => {
    target.addEventListener(ok, () => resolve(), { once: true });
    target.addEventListener('error', () => reject(new Error('cannot be loaded')), { once: true });
  });

function toJpeg(source, width, height) {
  const scale = Math.min(1, 320 / width);
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  canvas.getContext('2d').drawImage(source, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('thumbnail failed'))), 'image/jpeg', 0.8));
}

async function imageThumb(url) {
  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.src = url;
  await img.decode();
  return toJpeg(img, img.naturalWidth, img.naturalHeight);
}

// Also proves the system video player can decode the file; a video it cannot play is of no use as a background.
async function videoThumb(url) {
  const v = document.createElement('video');
  v.crossOrigin = 'anonymous';
  v.muted = true;
  v.preload = 'auto';
  v.playsInline = true;
  v.src = url;
  try {
    await once(v, 'loadeddata');
    v.currentTime = Math.min(1, (v.duration || 2) / 2);
    await once(v, 'seeked');
    return await toJpeg(v, v.videoWidth, v.videoHeight);
  } finally {
    v.removeAttribute('src');
    v.load(); // release the decoder
  }
}

// Proves the system can decode the audio file; one it cannot play is of no use in a run sheet.
async function audioCheck(url) {
  const a = new Audio();
  a.preload = 'metadata';
  a.src = url;
  try {
    await once(a, 'loadedmetadata');
  } finally {
    a.removeAttribute('src');
    a.load();
  }
}

// A popup with a progress bar while files are imported (a video can take a while). It appears only if the import
// is not quick, and keeps Escape and clicks from closing it.
function openProgress(total) {
  // One file has no steps to count, so its bar just moves back and forth until it is done.
  const text = el('div', 'confirm-text');
  const bar = el('div', 'progress');
  const fill = el('div', total === 1 ? 'progress-fill moving' : 'progress-fill');
  bar.append(fill);
  let close = null;
  const timer = setTimeout(() => {
    close = openModal({
      title: 'Importing media',
      canClose: () => false,
      build(body) { body.append(text, bar); },
      actions: [],
    });
  }, 250);
  return {
    update(n, name) {
      text.textContent = total > 1 ? `Importing ${n} of ${total}: ${name}` : `Importing ${name}`;
      if (total > 1) fill.style.transform = `scaleX(${(n - 1) / total})`; // the file being imported is not counted yet
    },
    done() {
      clearTimeout(timer);
      close?.();
    },
  };
}

const baseName = (path) => path.split(/[\\/]/).pop();

// Imports files by path, one at a time so the progress popup can say which one. Returns the items that worked;
// problems and notes go to `onNote` as text.
export async function importFromPaths(paths, store, onNote, folder = null) {
  const done = [];
  const progress = openProgress(paths.length);
  try {
    for (const [n, path] of paths.entries()) {
      progress.update(n + 1, baseName(path));
      const [outcome] = await api.importMediaPaths([path], folder);
      if (outcome.error) { onNote(outcome.error); continue; }
      const item = outcome.item;
      if (outcome.duplicate) { // already in the library: select it, but do not process or delete it
        onNote(`"${item.name}" is already in the library.`);
        done.push(item);
        continue;
      }
      if (await finishImport(item, onNote)) done.push(item);
    }
  } finally {
    progress.done();
  }
  await loadMedia(store);
  return done;
}

// Makes the thumbnail of a file that was just added (and so checks that this app can show it). A file it cannot show
// is taken out of the library again. Returns whether the file is usable.
async function finishImport(item, onNote) {
  try {
    const url = api.convertFileSrc(item.path);
    if (item.kind === 'audio') {
      await withTimeout(audioCheck(url)); // no thumbnail for audio
    } else {
      const blob = await withTimeout(item.kind === 'video' ? videoThumb(url) : imageThumb(url));
      await api.saveMediaThumb(item.id, new Uint8Array(await blob.arrayBuffer()));
    }
    if (item.kind === 'video' && item.bytes > LARGE_VIDEO) onNote(`"${item.name}" is large (${formatBytes(item.bytes)}). Smaller videos play more smoothly.`);
    return true;
  } catch {
    await api.deleteMedia(item.id);
    onNote(item.kind === 'video'
      ? `"${item.name}" cannot be played by this app. Try an H.264 MP4 video.`
      : item.kind === 'audio'
        ? `"${item.name}" cannot be played by this app. Try an MP3 or M4A file.`
        : `"${item.name}" is not an image this app can read.`);
    return false;
  }
}

// Downloads a picture from a web address into the library. Returns the new item, or null (the reason goes to `onNote`).
export async function importFromUrl(url, store, onNote, folder = null) {
  const outcome = await api.importMediaUrl(url, folder);
  if (outcome.error) { onNote(outcome.error); return null; }
  const item = outcome.item;
  if (outcome.duplicate) { onNote(`"${item.name}" is already in the library.`); return item; }
  const ok = await finishImport(item, onNote);
  await loadMedia(store);
  return ok ? item : null;
}

// System file chooser. Resolves with the chosen paths (an empty list if canceled).
export async function pickMediaFiles(kinds = ['image', 'video', 'audio']) {
  const names = { image: 'Images', video: 'Videos', audio: 'Audio' };
  const filters = [{ name: kinds.map((k) => names[k]).join(', '), extensions: kinds.flatMap((k) => EXTENSIONS[k]) }];
  const picked = await api.chooseFiles({ multiple: true, filters });
  return picked ? [].concat(picked) : [];
}

// ----- dropping files onto the window -----
// Whoever is on top of the stack gets the dropped paths (the Media tab, or an open background picker).
// A handler returns false to pass the drop on.
const dropHandlers = [];
export function pushDropHandler(fn) {
  dropHandlers.push(fn);
  return () => {
    const i = dropHandlers.indexOf(fn);
    if (i >= 0) dropHandlers.splice(i, 1);
  };
}

export function initFileDrop() {
  const mark = (on) => document.body.classList.toggle('dragging-files', on && dropHandlers.length > 0);
  api.listen('tauri://drag-enter', () => mark(true));
  api.listen('tauri://drag-leave', () => mark(false));
  api.listen('tauri://drag-drop', (e) => {
    mark(false);
    const paths = e.payload?.paths ?? [];
    const p = e.payload?.position; // where it was dropped (window pixels), for a drop onto a folder
    const at = p ? { x: p.x / devicePixelRatio, y: p.y / devicePixelRatio } : null;
    for (let i = dropHandlers.length - 1; paths.length && i >= 0; i--) {
      if (dropHandlers[i](paths, at) !== false) return;
    }
  });
}
