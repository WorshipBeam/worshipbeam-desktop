import * as api from './api.js';
import { openModal } from './components/modal.js';
import { createListbox } from './components/listbox.js';
import { createSelect } from './components/select.js';
import { el, button, input, languageName } from './components/form.js';
import { showError } from './components/error-dialog.js';

const plural = (n, word) => `${n.toLocaleString('en-US')} ${word}${n === 1 ? '' : 's'}`;

// Choose songs from the library (one by one, or all that match a search and a language), then save them to a
// .wbsongs file.
export function openSongExport() {
  let library = null; // every song, once loaded
  let loading = null; // the request for it, shared by everything that waits
  let matches = []; // songs that match the search, in any language
  let lang = '';
  let token = 0; // the latest search
  let showing = 0; // the search whose results are in the list
  const chosen = new Set(); // song ids; kept when the search or the language filter changes
  let busy = false;
  let closed = false;

  const status = el('div', 'form-hint');
  status.setAttribute('role', 'status');

  function paint(row, song) {
    const on = chosen.has(song.id);
    row.setAttribute('aria-checked', String(on));
    row.firstChild.classList.toggle('on', on);
  }

  const list = createListbox({
    label: 'Songs to export',
    rowHeight: 30,
    getLabel: (s) => s.title,
    renderRow(row, s) {
      const check = el('span', 'check');
      check.setAttribute('aria-hidden', 'true');
      const name = el('span', 'grow', s.title);
      name.lang = s.lang;
      row.append(check, name, el('span', 'dim', languageName(s.lang)));
      paint(row, s);
    },
    onToggle(s, i) {
      if (busy) return;
      if (!chosen.delete(s.id)) chosen.add(s.id);
      const row = list.rowEl(i);
      if (row) paint(row, s);
      sync();
    },
  });

  const langSelect = createSelect({
    label: 'Language',
    searchable: true,
    onChange(v) { lang = v; show(); },
  });

  const search = input('', '', 'Search songs');
  search.setAttribute('aria-label', 'Search songs');
  search.addEventListener('input', () => find());
  search.addEventListener('keydown', (e) => {
    if (e.isComposing || (e.key !== 'ArrowDown' && e.key !== 'Enter')) return;
    e.preventDefault();
    list.focus();
  });

  // Both act on the songs shown, so a language or a search result can be picked or dropped as a whole.
  function setShown(on) {
    // Not while a search is running: the list still holds the results of the one before.
    if (busy || showing !== token) return;
    list.items.forEach((s, i) => {
      if (on) chosen.add(s.id);
      else chosen.delete(s.id);
      const row = list.rowEl(i);
      if (row) paint(row, s);
    });
    sync();
  }
  const selectAll = button('Select all', 'btn', () => setShown(true));
  const unselectAll = button('Unselect all', 'btn', () => setShown(false));

  const exportButton = () => status.closest('.modal')?.querySelector('.modal-actions .btn.primary');
  function sync() {
    if (!library) return; // nothing to count yet
    const n = chosen.size;
    // Songs picked earlier and now filtered out are still exported, so say that they are there.
    const hidden = n - list.items.filter((s) => chosen.has(s.id)).length;
    status.textContent = `${n.toLocaleString('en-US')} of ${plural(library.length, 'song')} selected${hidden ? `, including ${hidden.toLocaleString('en-US')} not shown` : ''}`;
    const b = exportButton();
    if (!b) return;
    b.disabled = !n;
    b.textContent = n ? `Export ${plural(n, 'song')}` : 'Export';
  }

  function show() {
    list.setItems(lang ? matches.filter((s) => s.lang === lang) : matches);
    if (list.length) list.select(0, { notify: false });
    sync();
  }

  // Loads every song, once, and fills the language filter from them. A failed load is tried again by the next search.
  function loadLibrary() {
    loading ??= api.listExportSongs('').then((songs) => {
      library = songs;
      const counts = new Map();
      for (const s of songs) counts.set(s.lang, (counts.get(s.lang) ?? 0) + 1);
      const options = [...counts].map(([code, n]) => ({ value: code, label: `${languageName(code)} (${n.toLocaleString('en-US')})` }));
      options.sort((a, b) => a.label.localeCompare(b.label));
      langSelect.setOptions([{ value: '', label: 'All languages' }, ...options]);
      langSelect.setValue(lang);
    }).catch((e) => {
      loading = null;
      throw e;
    });
    return loading;
  }

  // The same search as the song list (titles and lyrics). A newer search overtakes an older one.
  async function find() {
    const mine = ++token;
    try {
      if (!library) {
        status.textContent = 'Loading songs…';
        await loadLibrary();
      }
      if (mine !== token || closed) return;
      const query = search.value;
      const songs = query.trim() ? await api.listExportSongs(query) : library;
      if (mine !== token || closed) return;
      matches = songs;
      showing = mine;
      show();
    } catch (e) {
      if (mine !== token || closed) return;
      if (!library) status.textContent = 'Your songs could not be loaded. Type in the search box to try again.';
      showError(e);
    }
  }

  async function run() {
    if (busy || !chosen.size) return;
    busy = true;
    try {
      const path = await api.chooseSavePath({ defaultPath: 'WorshipBeam songs.wbsongs', filters: [{ name: 'WorshipBeam songs', extensions: ['wbsongs'] }] });
      if (!path || closed) return;
      const count = await api.exportSongs(path, [...chosen]);
      close();
      openModal({
        title: 'Songs exported',
        build: (body) => body.append(el('div', 'confirm-text', `${plural(count, 'song')} saved.`)),
        actions: [{ label: 'OK', primary: true, onClick: (done) => done() }],
      });
    } catch (e) {
      showError(e);
    } finally {
      busy = false;
    }
  }

  const close = openModal({
    title: 'Export songs',
    wide: true,
    canClose: () => !busy,
    onClose: () => { closed = true; list.destroy(); },
    build(body) {
      const bar = el('div', 'import-bar');
      const pick = el('div', 'import-pick');
      pick.append(el('span', 'dim', 'Language'), langSelect.el);
      bar.append(search, pick);
      const box = el('div', 'export-list');
      box.append(list.el);
      const foot = el('div', 'export-foot');
      foot.append(status, selectAll, unselectAll);
      body.append(bar, box, foot);
    },
    actions: [
      { label: 'Cancel', onClick: (done) => { if (!busy) done(); } },
      { label: 'Export', primary: true, onClick: () => run() },
    ],
  });
  exportButton().disabled = true;
  search.focus();

  find();
}
