import * as api from './api.js';
import { getPref, setPref } from './prefs.js';
import { icon } from './icons.js';
import { createListbox } from './components/listbox.js';
import { createGrid } from './components/grid.js';
import { createTabs } from './components/tabs.js';
import { openModal } from './components/modal.js';
import { el, input, button, confirmDialog } from './components/form.js';
import { renameInList } from './components/inline-rename.js';
import { attachContextMenu, openContextMenu } from './components/context-menu.js';
import { showError } from './components/error-dialog.js';
import { on } from './shortcuts.js';
import { loadMedia, pushDropHandler, refreshLinked, importFromUrl } from './media.js';
import { renderMediaRow, renderMediaCell, importIntoLibrary, chooseAndImport } from './media-row.js';
import { updateDisplay } from './display.js';

export const ALL_FOLDERS = 'all';
export const NO_FOLDER = 'none';

const TYPE_LABELS = { image: 'Images', video: 'Videos', audio: 'Audio' };
const KIND_WORDS = { image: 'images', video: 'videos', audio: 'audio' };
const norm = (s) => s.normalize('NFC').toLowerCase();

// The library of images, videos and audio, as two pieces that a screen puts where it likes: `foldersEl` (the folders)
// and `libraryEl` (a search box, the files as a list or a grid, a size slider). The Media tab puts them in two panes
// and the pickers put them side by side in a dialog. This module owns what they show (the folder, the search, the
// type, the view, the picked files); the screen decides what a selection does.
//
//   store     the app store (mediaList, mediaFolders).
//   kinds     which kinds of file can be chosen here (the type tabs appear when there is more than one).
//   manage    folders can be made, renamed, deleted and linked, and files dragged into them (the Media tab).
//   prefs     the prefix of the saved choices (folder, type, view, size); screens keep their own.
//   addFolders  the + button (a new folder, or a linked folder) without the rest of manage; manage includes it.
//   multi     Shift and Ctrl/Cmd+click pick several files (the Media tab always can); chosen() lists them, in the order they were picked.
//   onPicks(n) runs when the number of picked files changes.
//   importTo  the folder that new files go into when "All media" is showing (the theme designer uses its own).
//   onSelect(item | null) runs when the selection changes; onActivate(item) on double-click or Enter.
//
// Returns { foldersEl, libraryEl, list, grid, selected, picks, folder, render(keepId), setFolder(id), showItem(id),
// importFiles(), focus(), destroy() }.
export function createMediaBrowser({ store, kinds = ['image', 'video', 'audio'], manage = false, prefs = 'media', importTo = null, multi = false, addFolders = false, onPicks = () => {}, onSelect = () => {}, onActivate = () => {} }) {
  const key = (name) => `${prefs}${name}`;
  const types = [{ id: 'all', label: 'All' }, ...kinds.filter((k) => TYPE_LABELS[k]).map((k) => ({ id: k, label: TYPE_LABELS[k] }))];
  let type = types.some((t) => t.id === getPref(key('Tab'))) ? getPref(key('Tab')) : 'all';
  let view = getPref(key('View')) === 'list' ? 'list' : 'grid';
  let thumb = Math.min(260, Math.max(80, Number(getPref(key('Thumb'))) || 132));
  let folder = ALL_FOLDERS;
  const savedFolder = getPref(key('Folder'));
  if (savedFolder === NO_FOLDER) folder = NO_FOLDER;
  else if (savedFolder && savedFolder !== ALL_FOLDERS && Number.isFinite(Number(savedFolder))) folder = Number(savedFolder);
  let search = '';
  let folderSearch = '';
  let selectedId = null;
  let picks = new Set();

  const state = () => store.get();
  const folders = () => state().mediaFolders ?? [];
  const folderById = (id) => folders().find((f) => f.id === id) ?? null;
  const folderName = () => (folder === ALL_FOLDERS ? 'All media' : folder === NO_FOLDER ? 'Unfiled' : folderById(folder)?.name ?? 'Folder');
  const current = () => (typeof folder === 'number' ? folderById(folder) : null);

  // ----- folders -----
  const folderRows = () => {
    const q = norm(folderSearch.trim());
    const rows = [
      { id: ALL_FOLDERS, kind: 'all', name: 'All media' },
      ...folders(),
      { id: NO_FOLDER, kind: 'none', name: 'Unfiled' },
    ];
    return q ? rows.filter((f) => f.kind !== 'all' && f.kind !== 'none' && norm(f.name).includes(q)) : rows;
  };

  const folderList = createListbox({
    label: 'Folders',
    rowHeight: 30,
    getLabel: (f) => f.name,
    renderRow(row, f) {
      row.dataset.folder = String(f.id);
      row.classList.toggle('droppable', f.kind === 'folder' || f.kind === 'theme' || f.kind === 'none');
      row.classList.toggle('offline', f.kind === 'linked' && !f.available);
      const art = el('span', `folder-icon ${f.kind}`);
      art.append(icon(f.kind === 'all' ? 'layout-grid' : f.kind === 'linked' ? 'folder-link' : 'folder', 16));
      row.append(art, el('span', 'grow', f.name));
      if (f.kind === 'linked' && !f.available) row.title = `${f.path}\nThis folder cannot be found now. If it is on a drive, plug the drive in.`;
      else if (f.kind === 'linked') row.title = f.path;
    },
    onSelect: (f) => setFolder(f.id),
  });

  const foldersEl = el('div', 'mb-folders');
  const folderHead = el('div', 'pane-head');
  const folderActions = el('span', 'pane-actions');
  folderHead.append(el('span', 'title', 'Folders'), folderActions);
  const folderSearchBox = input('', '', 'Search folders');
  folderSearchBox.setAttribute('aria-label', 'Search folders');
  folderSearchBox.classList.add('mb-search');
  const folderSearchRow = el('div', 'mb-search-row');
  folderSearchRow.append(folderSearchBox);
  const folderBody = el('div', 'pane-body');
  folderBody.append(folderList.el);
  foldersEl.append(folderHead, folderSearchRow, folderBody);

  const iconButton = (name, label, onClick) => {
    const b = el('button', 'btn small icon-btn');
    b.type = 'button';
    b.title = label;
    b.setAttribute('aria-label', label);
    b.append(icon(name, 14));
    b.addEventListener('click', onClick);
    return b;
  };
  if (manage || addFolders) {
    // One plus button with a menu: a folder made here, or a folder on the computer shown as it is.
    const add = iconButton('plus', 'Add a folder', () => {
      const r = add.getBoundingClientRect();
      openContextMenu({
        x: r.left,
        y: r.bottom,
        items: [
          { label: 'New folder', onClick: () => newFolder() },
          { label: 'Link a folder on this computer…', onClick: () => linkFolder() },
        ],
      });
    });
    add.setAttribute('aria-haspopup', 'menu');
    folderActions.append(add);
  }

  function drawFolders() {
    const rows = folderRows();
    folderList.setItems(rows);
    const at = rows.findIndex((f) => f.id === folder);
    if (at >= 0) folderList.select(at, { notify: false });
  }

  folderSearchBox.addEventListener('input', () => { folderSearch = folderSearchBox.value; drawFolders(); });
  folderSearchBox.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && folderSearch) { e.preventDefault(); e.stopPropagation(); folderSearchBox.value = ''; folderSearch = ''; drawFolders(); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); folderList.focus(); }
  });

  function setFolder(id, { keepSearch = false } = {}) {
    if (id !== ALL_FOLDERS && id !== NO_FOLDER && !folderById(id)) id = ALL_FOLDERS;
    const moved = id !== folder;
    folder = id;
    setPref(key('Folder'), id);
    if (moved && !keepSearch) clearSearch();
    drawFolders();
    render(moved ? null : selectedId);
    if (moved && typeof id === 'number' && folderById(id)?.kind === 'linked') refreshLinked(store); // a folder you open is looked at again
  }

  // ----- the library side -----
  const libraryEl = el('div', 'mb-library');
  const head = el('div', 'pane-head');
  const titleEl = el('span', 'title');
  const headActions = el('span', 'pane-actions');
  head.append(titleEl, headActions);

  const seg = el('div', 'seg');
  seg.setAttribute('role', 'group');
  seg.setAttribute('aria-label', 'View');
  const viewButtons = {};
  for (const [id, label] of [['list', 'List'], ['grid', 'Grid']]) {
    const b = el('button', 'seg-btn');
    b.type = 'button';
    b.title = `${label} view`;
    b.setAttribute('aria-label', `${label} view`);
    b.append(icon(id === 'grid' ? 'layout-grid' : 'list', 14));
    b.addEventListener('click', () => { setView(id); active().focus(); });
    viewButtons[id] = b;
    seg.append(b);
  }
  // One Import button: the menu offers files from this computer, or a picture from a web address (images only).
  const importBtn = button('Import', 'btn small primary has-menu', () => {
    if (!kinds.includes('image')) { importFiles(); return; }
    const r = importBtn.getBoundingClientRect();
    openContextMenu({ x: r.left, y: r.bottom, items: [
      { label: 'Files…', onClick: () => importFiles() },
      { label: 'Picture from a web address…', onClick: () => importWeb() },
    ] });
  });
  importBtn.classList.toggle('has-menu', kinds.includes('image')); // no menu (and no caret) where only videos or audio can be added
  if (kinds.includes('image')) importBtn.setAttribute('aria-haspopup', 'menu');

  const searchBox = input('', '', 'Search media');
  searchBox.setAttribute('aria-label', 'Search media');
  searchBox.classList.add('mb-search');
  const slider = el('input', 'size-range');
  slider.type = 'range';
  slider.min = '80';
  slider.max = '260';
  slider.step = '10';
  slider.value = String(thumb);
  slider.title = 'Thumbnail size';
  slider.setAttribute('aria-label', 'Thumbnail size');
  const toolbar = el('div', 'mb-toolbar');
  toolbar.append(searchBox);
  headActions.append(importBtn);
  const foot = el('div', 'mb-foot'); // the view and the size are at the bottom, like the status bar of a file manager
  foot.append(slider, seg);

  const tabs = types.length > 2
    ? createTabs({ label: 'Media type', tabs: types, value: type, onChange: (id) => { type = id; setPref(key('Tab'), id); render(selectedId); } })
    : null;
  const tabsRow = el('div', 'media-tabs-row');
  if (tabs) tabsRow.append(tabs.el);
  tabsRow.hidden = !tabs;

  const body = el('div', 'pane-body drop-zone');
  const empty = el('div', 'empty-state');
  empty.hidden = true;
  const emptyText = el('span');
  const emptyAction = button('Search all media', 'btn small', () => { setFolder(ALL_FOLDERS, { keepSearch: true }); });
  empty.append(emptyText, emptyAction);

  const select = (m) => {
    selectedId = m?.id ?? null;
    if (picks.size) { picks.clear(); markPicks(); }
    onSelect(m ?? null);
    onPicks(m ? 1 : 0);
  };
  const list = createListbox({
    label: 'Media library',
    rowHeight: 52,
    getLabel: (m) => m.name,
    renderRow(row, m) { // rows are drawn again as the list scrolls, so the picked ones are marked here
      row.classList.toggle('multi', picks.size > 1 && picks.has(m.id));
      renderMediaRow(row, m);
    },
    onSelect: select,
    onActivate: (m) => onActivate(m),
  });
  const grid = createGrid({
    label: 'Media library, grid',
    getLabel: (m) => m.name,
    renderCell(cell, m) {
      cell.classList.toggle('multi', picks.size > 1 && picks.has(m.id));
      renderMediaCell(cell, m);
    },
    onSelect: select,
    onActivate: (m) => onActivate(m),
  });
  list.el.style.setProperty('--row-h', '52px'); // a row is as tall as the space it is given (the thumbnail needs it)
  grid.el.style.setProperty('--cell-min', `${thumb}px`);
  body.append(list.el, grid.el, empty);
  libraryEl.append(head, toolbar, tabsRow, body, foot);
  const active = () => (view === 'grid' ? grid : list);

  const paintSlider = () => slider.style.setProperty('--fill', `${((thumb - 80) / (260 - 80)) * 100}%`);
  paintSlider();
  slider.addEventListener('input', () => {
    thumb = Number(slider.value);
    paintSlider();
    grid.el.style.setProperty('--cell-min', `${thumb}px`);
  });
  slider.addEventListener('change', () => setPref(key('Thumb'), thumb));

  function setView(next) {
    view = next;
    setPref(key('View'), next);
    render(selectedId);
  }

  const clearSearch = () => { search = ''; searchBox.value = ''; };
  searchBox.addEventListener('input', () => { search = searchBox.value; render(selectedId); });
  searchBox.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      if (search) { clearSearch(); render(selectedId); } else active().focus();
    } else if (e.key === 'ArrowDown') { e.preventDefault(); active().focus(); }
  });

  // What is shown: the folder, the type and the search together.
  function visible() {
    const q = norm(search.trim());
    return state().mediaList.filter((m) => kinds.includes(m.kind)
      && (folder === ALL_FOLDERS || (folder === NO_FOLDER ? m.folder_id == null : m.folder_id === folder))
      && (type === 'all' || m.kind === type)
      && (!q || norm(m.name).includes(q)));
  }

  // `quiet`: the library was reloaded under an open screen (a thumbnail was made, a folder was scanned). What is picked and
  // what the preview shows stay as they are; only the list is drawn again.
  function render(keepId = selectedId, { quiet = false } = {}) {
    const here = state().mediaList.filter((m) => kinds.includes(m.kind)
      && (folder === ALL_FOLDERS || (folder === NO_FOLDER ? m.folder_id == null : m.folder_id === folder)));
    tabs?.setCount('all', here.length);
    for (const t of types.slice(1)) tabs?.setCount(t.id, here.filter((m) => m.kind === t.id).length);
    const items = visible();
    const f = current();
    titleEl.textContent = folderName();
    const linked = f?.kind === 'linked';
    importBtn.disabled = linked;
    importBtn.title = linked ? 'This folder shows the files that are in it on disk. Copy files into that folder to add them.' : `Add files to ${folderName()}`;
    slider.hidden = view !== 'grid';
    list.el.hidden = view !== 'list' || !items.length;
    grid.el.hidden = view !== 'grid' || !items.length;
    for (const [id, b] of Object.entries(viewButtons)) b.setAttribute('aria-pressed', String(id === view));
    empty.hidden = items.length > 0;
    if (!items.length) {
      const q = search.trim();
      emptyAction.hidden = !(q && folder !== ALL_FOLDERS);
      // What can be chosen here, in words: a dialog that only takes audio says "audio", not "pictures, videos or audio".
      const what = kinds.length >= 3 ? 'pictures, videos or audio' : kinds.map((k) => KIND_WORDS[k]).join(' or ');
      emptyText.textContent = q ? `Nothing in ${folderName()} matches "${q}".`
        : f && !f.available ? 'This folder cannot be found. If it is on a drive, plug the drive in.'
        : linked ? `This folder has no ${what}.`
        : folder === ALL_FOLDERS || type !== 'all' ? `No ${type === 'all' ? what : KIND_WORDS[type]} yet. Import files, or drop them here.`
        : `This folder has no ${what}. Import files here${manage ? ', or drag files onto it from another folder' : ''}.`;
    }
    const widget = active();
    widget.setItems(items);
    const at = items.findIndex((m) => m.id === keepId);
    const pick = at >= 0 ? at : items.length ? 0 : -1;
    if (pick >= 0) widget.select(pick, { notify: false });
    if (quiet && at >= 0 && items[pick].id === selectedId) {
      const kept = new Set([...picks].filter((id) => items.some((m) => m.id === id)));
      picks = kept.size > 1 ? kept : new Set();
      markPicks();
      return;
    }
    select(items[pick] ?? null);
  }

  // ----- several files picked (Shift or Ctrl/Cmd+click) -----
  function markPicks() {
    const widget = active();
    widget.items.forEach((m, n) => widget.markRow(n, 'multi', picks.size > 1 && picks.has(m.id)));
    if (picks.size > 1) onPicks(picks.size);
  }
  // The files that are chosen: the picked ones (in the order they were picked), else the selected one.
  const chosen = () => {
    const all = state().mediaList;
    if (picks.size > 1) return [...picks].map((id) => all.find((m) => m.id === id)).filter(Boolean);
    return selectedId == null ? [] : all.filter((m) => m.id === selectedId);
  };
  // Picks every file that is shown (the folder, the type and the search together).
  function selectAll() {
    const items = active().items;
    if (items.length < 2) return;
    picks = new Set(items.map((m) => m.id));
    markPicks();
  }
  if (manage || multi) {
    for (const widget of [list, grid]) {
      // Here and not in the shortcut registry: the registry is off while a dialog is open, and the pickers are dialogs. The
      // physical key is read too, so it works with an Indic keyboard layout, where the key is not an "a".
      widget.el.addEventListener('keydown', (e) => {
        if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && (e.code === 'KeyA' || e.key.toLowerCase() === 'a')) { e.preventDefault(); selectAll(); }
      });
    }
    for (const [widget, rowClass] of [[list, '.row'], [grid, '.cell']]) {
      widget.el.addEventListener('click', (ev) => {
        const rowEl = ev.target.closest(rowClass);
        if (!rowEl || !(ev.shiftKey || ev.metaKey || ev.ctrlKey)) return;
        ev.stopPropagation();
        widget.focus();
        const items = widget.items;
        const index = Number(rowEl.dataset.index);
        const id = items[index].id;
        if (ev.shiftKey) {
          const a = Math.max(0, items.findIndex((m) => m.id === selectedId));
          picks = new Set(items.slice(Math.min(a, index), Math.max(a, index) + 1).map((m) => m.id));
        } else {
          if (picks.size < 2) picks = new Set(selectedId == null ? [] : [selectedId]);
          if (picks.has(id) && id !== selectedId) picks.delete(id);
          else picks.add(id);
        }
        markPicks();
      }, true);
    }
  }

  // ----- dragging files onto a folder (pointer events, so there is no browser drag picture) -----
  const droppable = (f) => f && (f.kind === 'folder' || f.kind === 'theme' || f.kind === 'none');
  const folderAt = (x, y) => {
    const row = document.elementFromPoint(x, y)?.closest('.row[data-folder]');
    if (!row || !foldersEl.contains(row)) return null;
    const id = row.dataset.folder;
    return { row, id: id === NO_FOLDER ? NO_FOLDER : Number(id) };
  };
  async function moveInto(ids, target) {
    try {
      await api.moveMedia(ids, target === NO_FOLDER ? null : target);
      await loadMedia(store);
    } catch (e) {
      showError(e);
    }
  }
  if (manage) {
    for (const [widget, rowClass] of [[list, '.row'], [grid, '.cell']]) {
      widget.el.addEventListener('pointerdown', (e) => {
        const rowEl = e.target.closest(rowClass);
        if (e.button !== 0 || !rowEl || e.shiftKey || e.metaKey || e.ctrlKey) return;
        const m = widget.items[Number(rowEl.dataset.index)];
        if (!m || m.linked) return; // a linked file belongs to its folder on disk
        const startX = e.clientX;
        const startY = e.clientY;
        let chip = null;
        let over = null;
        const dragged = () => (picks.size > 1 && picks.has(m.id) ? [...picks] : [m.id]);
        const mark = (row) => { if (over !== row) { over?.classList.remove('drop-over'); over = row; over?.classList.add('drop-over'); } };
        const moveHandler = (ev) => {
          if (!chip) {
            if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < 6) return;
            chip = el('div', 'drag-chip', dragged().length > 1 ? `${dragged().length} files` : m.name);
            document.body.append(chip);
          }
          chip.style.transform = `translate(${ev.clientX + 12}px, ${ev.clientY + 12}px)`;
          const at = folderAt(ev.clientX, ev.clientY);
          const f = at ? folderRowsById(at.id) : null;
          mark(at && droppable(f) && !(at.id === folder) ? at.row : null);
        };
        const stop = (cancel, ev) => {
          document.removeEventListener('pointermove', moveHandler);
          document.removeEventListener('pointerup', upHandler);
          document.removeEventListener('pointercancel', cancelHandler);
          document.removeEventListener('keydown', keyHandler, true);
          const target = over ? (over.dataset.folder === NO_FOLDER ? NO_FOLDER : Number(over.dataset.folder)) : null;
          mark(null);
          if (!chip) return;
          chip.remove();
          // The release is followed by a click on the row: swallow it, so the drop does not also select.
          const swallow = (c) => c.stopPropagation();
          widget.el.addEventListener('click', swallow, { capture: true, once: true });
          setTimeout(() => widget.el.removeEventListener('click', swallow, true), 0);
          if (!cancel && target != null) moveInto(dragged(), target);
          void ev;
        };
        const upHandler = (ev) => stop(false, ev);
        const cancelHandler = (ev) => stop(true, ev);
        const keyHandler = (ev) => { if (ev.key === 'Escape') { ev.stopPropagation(); stop(true, ev); } };
        document.addEventListener('pointermove', moveHandler);
        document.addEventListener('pointerup', upHandler);
        document.addEventListener('pointercancel', cancelHandler);
        document.addEventListener('keydown', keyHandler, true);
      });
    }
  }
  const folderRowsById = (id) => folderRows().find((f) => f.id === id) ?? null;

  // ----- importing -----
  // Into the folder that is showing; "All media" and "Unfiled" leave the files unfiled (or in `importTo`).
  // `importTo` may be a function that makes the folder when it is first needed (the theme folder).
  const importTarget = async () => (typeof folder === 'number' && current()?.kind !== 'linked' ? folder : typeof importTo === 'function' ? importTo() : importTo);
  const showStatus = (text) => { if (text) showError(text, 'Import problem'); };
  function showImported(done) {
    if (!done.length) return;
    const last = done[done.length - 1];
    if (type !== 'all' && type !== last.kind) { type = 'all'; tabs?.select('all', { notify: false }); setPref(key('Tab'), 'all'); }
    clearSearch();
    if (folder !== ALL_FOLDERS && folder !== (last.folder_id ?? NO_FOLDER)) folder = last.folder_id ?? NO_FOLDER;
    drawFolders();
    render(last.id);
    active().focus();
  }
  async function importPaths(paths, target) {
    const folderId = target === undefined ? await importTarget() : target;
    showImported(await importIntoLibrary({ store, paths, kinds, onStatus: showStatus, folder: folderId }));
  }
  // A picture from a web address: type or paste the address, look at the picture, then import it into the library.
  async function importWeb() {
    if (current()?.kind === 'linked') return;
    const target = await importTarget();
    const address = input('web-picture-url', '', 'Web address of the picture');
    address.setAttribute('aria-label', 'Web address of the picture');
    address.classList.add('web-url');
    const frame = el('div', 'web-preview');
    const shown = el('img');
    shown.alt = '';
    shown.draggable = false;
    shown.hidden = true;
    const note = el('div', 'web-preview-note', 'The picture shows here.');
    frame.append(shown, note);
    let busy = false;
    let previewed = ''; // the address whose picture is showing
    const importButton = () => address.closest('.modal')?.querySelector('.modal-actions .btn.primary'); // this dialog's own button (another dialog may be open under it)
    const ready = () => { const b = importButton(); if (b) b.disabled = busy || previewed !== address.value.trim(); };
    async function preview() {
      const url = address.value.trim();
      if (!url || url === previewed || busy) return;
      busy = true;
      previewed = '';
      shown.hidden = true;
      note.hidden = false;
      note.textContent = 'Loading…';
      ready();
      try {
        const path = await api.previewMediaUrl(url);
        shown.src = api.convertFileSrc(path);
        shown.hidden = false;
        note.hidden = true;
        previewed = url;
      } catch (e) {
        note.textContent = String(e);
      }
      busy = false;
      ready();
    }
    address.addEventListener('change', preview);
    address.addEventListener('input', (e) => { if (e.inputType === 'insertFromPaste') preview(); else ready(); });
    address.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      if (previewed === address.value.trim()) importButton()?.click(); else preview();
    });
    openModal({
      title: 'Import from web',
      build(body) {
        body.append(address, frame);
        address.focus();
        ready();
      },
      canClose: () => !busy,
      onClose: () => { api.discardMediaPreview().catch(() => {}); }, // the picture kept for the preview is not needed any more
      actions: [
        { label: 'Cancel', onClick: (close) => close() },
        {
          label: 'Import',
          primary: true,
          onClick: async (close) => {
            if (busy || previewed !== address.value.trim()) return;
            busy = true;
            address.disabled = true;
            ready();
            const notes = [];
            const item = await importFromUrl(previewed, store, (msg) => notes.push(msg), target).catch((e) => { notes.push(String(e)); return null; });
            busy = false;
            address.disabled = false;
            if (!item) { note.hidden = false; note.textContent = notes.join(' '); shown.hidden = true; previewed = ''; ready(); return; }
            close();
            showStatus(notes.join(' '));
            showImported([item]);
          },
        },
      ],
    });
  }
  async function importFiles() {
    if (current()?.kind === 'linked') return;
    showImported(await chooseAndImport({ store, kinds, onStatus: showStatus, folder: await importTarget() }));
  }

  // Files dropped on the window: onto a folder of the list they go there, anywhere else into the folder that is showing.
  const offDrop = pushDropHandler((paths, at) => {
    if (!libraryEl.isConnected || libraryEl.offsetParent === null) return false; // another screen is showing
    const hit = at ? folderAt(at.x, at.y) : null;
    const target = hit && droppable(folderRowsById(hit.id)) ? (hit.id === NO_FOLDER ? null : hit.id) : undefined;
    if (hit && target === undefined) { showStatus('A linked folder shows the files that are in it on disk. Copy files into that folder to add them.'); return true; }
    if (target === undefined && current()?.kind === 'linked') { showStatus('A linked folder shows the files that are in it on disk. Copy files into that folder to add them.'); return true; }
    importPaths(paths, target);
    return true;
  });

  // ----- managing folders -----
  // A new folder is made at once with a free name and its row opens for typing, like a new folder in Finder or Explorer.
  async function newFolder() {
    const names = new Set(folders().map((f) => f.name.toLowerCase()));
    let name = 'New folder';
    for (let n = 2; names.has(name.toLowerCase()); n++) name = `New folder ${n}`;
    try {
      const f = await api.createMediaFolder(name);
      await loadMedia(store);
      folderSearchBox.value = '';
      folderSearch = '';
      setFolder(f.id);
      renameFolder(f);
    } catch (e) {
      showError(e);
    }
  }
  function renameFolder(f) {
    const index = folderList.items.findIndex((x) => x.id === f.id);
    if (index < 0) return;
    folderList.select(index, { notify: false });
    renameInList({
      list: folderList,
      index,
      value: f.name,
      label: 'Folder name',
      async onDone(name) {
        if (name == null) return;
        try {
          await api.renameMediaFolder(f.id, name);
          await loadMedia(store);
        } catch (e) {
          showError(e);
          renameFolder(f); // the name was refused: ask again
        }
      },
    });
  }
  async function linkFolder() {
    const path = await api.chooseFolder();
    if (!path) return;
    try {
      const f = await api.linkMediaFolder([].concat(path)[0]);
      await loadMedia(store);
      setFolder(f.id);
      refreshLinked(store, { force: true }); // the pictures of its files are made in the background
    } catch (e) {
      showError(e);
    }
  }
  async function deleteFolder(f) {
    const linked = f.kind === 'linked';
    const usage = linked ? await api.mediaFolderUsage(f.id) : { events: 0, items: 0 };
    const parts = [];
    if (usage.events) parts.push(`${usage.events} event${usage.events > 1 ? 's' : ''}`);
    if (usage.items) parts.push(`${usage.items} run-sheet item${usage.items > 1 ? 's' : ''}`);
    const ok = await confirmDialog({
      openModal,
      title: linked ? 'Unlink folder' : 'Delete folder',
      confirmLabel: linked ? 'Unlink' : 'Delete',
      build(bodyEl) {
        const p = el('div', 'confirm-text');
        p.append(linked ? 'Unlink ' : 'Delete ', el('strong', '', f.name), linked
          ? '? Its files are not deleted or changed: they stay in the folder on your computer, and the app stops listing them.'
          : '? The files in it are not deleted. They move to Unfiled.');
        if (parts.length) p.append(` They are used by ${parts.join(' and ')}. A background goes back to its default, and a run-sheet item that plays one shows as missing.`);
        bodyEl.append(p);
      },
    });
    if (!ok) return;
    const { display, mediaList } = state();
    const mine = new Set(mediaList.filter((m) => m.folder_id === f.id).map((m) => m.id));
    await api.deleteMediaFolder(f.id);
    if (linked && display.bgMode === 'media' && mine.has(display.bgMedia)) updateDisplay(store, { bgMode: 'color', bgMedia: null });
    await loadMedia(store);
    setFolder(ALL_FOLDERS);
    folderList.focus();
  }
  let offDelete = () => {};
  if (manage || addFolders) { // the folders can be renamed, deleted and unlinked from the Media tab and from the dialogs
    attachContextMenu(folderList, {
      build(f) {
        if (f.kind === 'all' || f.kind === 'none') return null;
        return [
          { label: 'Rename…', onClick: () => renameFolder(f) },
          'separator',
          { label: f.kind === 'linked' ? 'Unlink…' : 'Delete folder…', onClick: () => deleteFolder(f) },
        ];
      },
    });
    offDelete = on('item.delete', (e) => {
      if (e.key !== 'Delete' || document.activeElement !== folderList.el) return false;
      const f = folderList.selectedItem;
      if (f && f.kind !== 'all' && f.kind !== 'none') { deleteFolder(f); return true; }
      return false;
    });
    folderList.el.addEventListener('keydown', (e) => {
      const f = folderList.selectedItem;
      if (e.key === 'F2' && f && f.kind !== 'all' && f.kind !== 'none' && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey) { e.preventDefault(); renameFolder(f); }
    });
  }

  // The library or its folders changed: draw them again (a deleted folder falls back to All media).
  const unsubscribe = store.subscribe((_, changed) => {
    if (!changed.includes('mediaList') && !changed.includes('mediaFolders')) return;
    if (typeof folder === 'number' && !folderById(folder)) folder = ALL_FOLDERS;
    drawFolders();
    render(selectedId, { quiet: true });
  });

  drawFolders();
  render(null);

  return {
    foldersEl,
    libraryEl,
    list,
    grid,
    folderList,
    get selected() { return state().mediaList.find((m) => m.id === selectedId) ?? null; },
    get picks() { return picks; },
    selectAll,
    chosen,
    // Picks these files (the file of an item that is being edited), showing the first.
    setPicks(ids) {
      if (!ids.length) return;
      this.showItem(ids[0]);
      if (ids.length > 1) { picks = new Set(ids); markPicks(); } else onPicks(1);
    },
    get folder() { return folder; },
    clearPicks() { picks.clear(); markPicks(); },
    markPicks,
    visible,
    render,
    setFolder,
    importFiles,
    importPaths,
    focus: () => active().focus(),
    active,
    // Shows one file: the folder or search that hides it is set aside.
    showItem(id) {
      const m = state().mediaList.find((x) => x.id === id);
      if (!m) { render(null); return; }
      if (type !== 'all' && type !== m.kind) { type = 'all'; tabs?.select('all', { notify: false }); }
      clearSearch();
      if (folder !== ALL_FOLDERS && folder !== (m.folder_id ?? NO_FOLDER)) folder = m.folder_id ?? NO_FOLDER;
      drawFolders();
      render(id);
    },
    destroy() {
      offDrop();
      offDelete();
      unsubscribe?.();
    },
  };
}
