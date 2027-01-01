import * as api from './api.js';
import { openModal } from './components/modal.js';
import { createListbox } from './components/listbox.js';
import { el, button } from './components/form.js';
import { showError } from './components/error-dialog.js';

// The download belongs to the app, not the dialog: closing the dialog does not stop it, and reopening it shows it.
const download = { code: null, progress: '', fraction: null, done: '', listeners: new Set(), watching: false };
const notify = () => download.listeners.forEach((f) => f());

function watchProgress() {
  if (download.watching) return;
  download.watching = true;
  api.listen('songs:progress', (e) => {
    const { code, stage, done, total } = e.payload;
    if (code !== download.code) return;
    download.fraction = total ? Math.min(1, done / total) : null;
    const percent = Math.round((download.fraction ?? 0) * 100);
    if (stage === 'add') download.progress = done < total ? `Adding songs ${percent}%` : 'Finishing';
    else download.progress = total ? `Downloading ${percent}%` : `Downloading ${(done / 1048576).toFixed(1)} MB`;
    notify();
  });
}

const count = (n, what) => `${n.toLocaleString('en-US')} ${what} ${n === 1 ? 'song' : 'songs'}`;

// One at a time. 'songs-changed' tells the song list (and the open song) to load again.
async function start(library) {
  if (download.code) return;
  watchProgress();
  download.code = library.code;
  download.progress = 'Starting';
  download.fraction = null;
  download.done = '';
  notify();
  try {
    const { added, updated } = await api.downloadSongLibrary(library.code);
    const parts = [added && count(added, 'new'), updated && count(updated, 'updated')].filter(Boolean);
    download.done = `${library.name}: ${parts.join(', ') || 'no changes'}.`;
    window.dispatchEvent(new Event('songs-changed'));
  } catch (e) {
    showError(e, 'Download failed');
  }
  download.code = null;
  notify();
}

// The list of song libraries, each with its own Download or Update button.
export function openSongDownloads({ onClosed = () => {} } = {}) {
  let libraries = null; // null until the list has arrived
  const status = el('div', 'form-hint');
  status.setAttribute('role', 'status');
  const retry = button('Try again', 'btn small', () => load());
  retry.hidden = true;
  const bar = el('div', 'progress');
  const fill = el('div', 'progress-fill');
  bar.append(fill);
  bar.setAttribute('role', 'progressbar');
  bar.setAttribute('aria-label', 'Download progress');

  const stateOf = (l) => {
    if (download.code === l.code) return download.progress;
    const size = l.size ? ` · ${Math.round(l.size / 1048576)} MB` : '';
    if (l.state === 'update') return `Update available${size}`;
    return l.state === 'downloaded' ? 'Downloaded' : `Not downloaded${size}`;
  };
  const canDownload = () => !download.code;
  // "Download again" brings back deleted songs; like an update, it keeps the songs the user changed.
  const actionOf = (l) => ({ none: 'Download', update: 'Update', downloaded: 'Download again' })[l.state];

  const list = createListbox({
    label: 'Song languages',
    getLabel: (l) => l.name,
    renderRow(row, l) {
      row.append(el('span', 'grow', l.name), el('span', 'dim', stateOf(l)));
      const acts = el('span', 'row-acts');
      if (canDownload()) {
        const btn = el('button', l.state === 'downloaded' ? 'btn small' : 'btn small primary', actionOf(l));
        btn.type = 'button';
        btn.setAttribute('aria-label', `${btn.textContent} ${l.name} songs`);
        acts.append(btn);
      }
      row.append(acts);
    },
    onActivate: (l) => { if (l && canDownload()) start(l); },
  });
  list.el.addEventListener('click', (e) => {
    const btn = e.target.closest('.row-acts button');
    if (btn) start(list.items[Number(btn.closest('.row').dataset.index)]);
  });

  function render() {
    const at = Math.max(0, list.selectedIndex);
    list.setItems(libraries ?? []);
    if (libraries?.length) list.select(Math.min(at, libraries.length - 1), { notify: false });
    if (libraries) status.textContent = download.done;
    // A bar that just moves while the size is not known.
    bar.hidden = !download.code;
    const known = download.fraction !== null;
    fill.classList.toggle('moving', !known);
    fill.style.transform = known ? `scaleX(${download.fraction})` : '';
    if (known) bar.setAttribute('aria-valuenow', String(Math.round(download.fraction * 100)));
    else bar.removeAttribute('aria-valuenow');
  }

  // Asked again after a download, so the row says "Downloaded".
  let token = 0;
  async function load() {
    const mine = ++token;
    retry.hidden = true;
    if (!libraries) status.textContent = 'Getting the song list';
    try {
      const found = await api.songLibraries();
      if (mine !== token) return;
      libraries = found;
      render();
    } catch (e) {
      if (mine !== token) return;
      status.textContent = String(e);
      retry.hidden = false;
    }
  }

  let busyBefore = download.code;
  const onChange = () => {
    render();
    if (busyBefore && !download.code) load();
    busyBefore = download.code;
  };

  openModal({
    title: 'Download songs',
    onClose: () => { ++token; download.done = ''; download.listeners.delete(onChange); list.destroy(); onClosed(); },
    build(body) {
      const box = el('div', 'picker-list song-library-list');
      box.append(list.el);
      body.append(box, bar, status, retry, el('div', 'form-hint', 'Downloaded songs are added to your library, work offline and can be edited. An update keeps the songs you have changed.'));
      download.listeners.add(onChange);
      render(); // a download may already be running
      list.focus();
    },
    actions: [{ label: 'Close', primary: true, onClick: (close) => close() }],
  });
  load();
}

// Shown over the song list while the library has no songs, with every way to get one.
export function createNoSongsNotice({ onNew, onImport, onSearchOnline, onFilled }) {
  const box = el('div', 'no-songs-notice');
  box.hidden = true;
  box.append(
    el('div', 'empty-title', 'No songs yet'),
    el('div', 'hint', 'Download a whole language, or add songs one at a time.'),
    // If songs arrived, the button to return focus to is gone.
    button('Download songs', 'btn primary', () => openSongDownloads({ onClosed: () => { if (box.hidden) onFilled(); } })),
    button('New song', 'btn', onNew),
    button('Import from this computer…', 'btn', () => onImport()),
    button('Search online…', 'btn', onSearchOnline),
  );
  return box;
}
