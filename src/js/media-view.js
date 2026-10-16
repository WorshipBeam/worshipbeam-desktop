import * as api from './api.js';
import { on } from './shortcuts.js';
import { getPref, setPref } from './prefs.js';
import { icon } from './icons.js';
import { createListbox } from './components/listbox.js';
import { createGrid } from './components/grid.js';
import { createTabs } from './components/tabs.js';
import { openModal } from './components/modal.js';
import { el, field, input, confirmDialog, errorLine } from './components/form.js';
import { mediaUrl, describeMedia, loadMedia, pushDropHandler } from './media.js';
import { updateDisplay } from './display.js';
import { createAudioPlayer } from './media-player.js';
import { renderMediaRow, renderMediaCell, importIntoLibrary, chooseAndImport } from './media-row.js';

const TABS = [{ id: 'all', label: 'All' }, { id: 'image', label: 'Images' }, { id: 'video', label: 'Videos' }, { id: 'audio', label: 'Audio' }];
const EMPTY = {
  all: 'No media yet. Import images, videos or audio, or drop files here.',
  image: 'No images yet. Import some, or drop files here.',
  video: 'No videos yet. Import some, or drop files here.',
  audio: 'No audio yet. Import some, or drop files here.',
};
const ALL = ['image', 'video', 'audio'];

// Media tab: the library of images, videos and audio, in tabs by type and as a list or a grid of pictures.
// Import (button or drop), preview, rename, delete.
export function createMediaView({ store }) {
  const $ = (id) => document.getElementById(id);
  const previewPlayers = [];
  let selectedId = null;
  let tab = TABS.some((t) => t.id === getPref('mediaTab')) ? getPref('mediaTab') : 'all';
  let view = getPref('mediaView') === 'list' ? 'list' : 'grid';

  const select = (m) => { selectedId = m?.id ?? null; showPreview(m ?? null); };
  const list = createListbox({
    label: 'Media library',
    rowHeight: 52,
    getLabel: (m) => m.name,
    renderRow: renderMediaRow,
    onSelect: select,
  });
  const grid = createGrid({ label: 'Media library, grid', getLabel: (m) => m.name, renderCell: renderMediaCell, onSelect: select });
  const active = () => (view === 'grid' ? grid : list);
  $('media-list-body').prepend(list.el, grid.el);

  // ----- tabs and the list / grid switch -----
  const tabs = createTabs({
    label: 'Media type',
    tabs: TABS,
    value: tab,
    onChange: (id) => { tab = id; setPref('mediaTab', id); render(selectedId); },
  });
  $('media-tabs-slot').append(tabs.el);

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
    b.addEventListener('click', () => setView(id));
    viewButtons[id] = b;
    seg.append(b);
  }
  $('media-view-toggle').append(seg);

  function setView(next) {
    view = next;
    setPref('mediaView', next);
    render(selectedId);
    active().focus();
  }

  function showStatus(text) {
    $('media-status').textContent = text;
    $('media-status').hidden = !text;
  }

  // Empties the preview, freeing a playing video's decoder and a picture's decoded copy.
  function releasePreview() {
    const box = $('media-preview');
    for (const p of previewPlayers.splice(0)) p.dispose();
    for (const v of box.querySelectorAll('video')) { v.pause(); v.removeAttribute('src'); v.load(); }
    box.replaceChildren();
  }

  function showPreview(m) {
    releasePreview();
    $('media-title').textContent = m ? m.name : 'Preview';
    $('btn-media-rename').disabled = !m;
    $('btn-media-delete').disabled = !m;
    // The preview is only built while the Media tab is on screen. A looping video in a hidden tab would keep
    // decoding (CPU, graphics and file reads) for as long as the app runs.
    if (!m || $('media-panes').hidden) return;
    const box = $('media-preview');
    let shown;
    if (m.kind === 'audio') {
      const player = createAudioPlayer(m);
      previewPlayers.push(player);
      box.append(player.el, el('div', 'media-info hint', describeMedia(m)));
      return;
    }
    if (m.kind === 'video') {
      shown = el('video', 'media-preview-img');
      shown.muted = true;
      shown.loop = true;
      shown.autoplay = true;
      shown.playsInline = true;
      shown.src = mediaUrl(m);
    } else {
      shown = el('img', 'media-preview-img');
      shown.src = mediaUrl(m);
      shown.alt = m.name;
      shown.draggable = false;
    }
    box.append(shown, el('div', 'media-info hint', describeMedia(m)));
  }

  // Draws the tab counts and the chosen type, in the chosen view. Only the visible one gets the items.
  function render(keepId = selectedId) {
    const all = store.get().mediaList;
    tabs.setCount('all', all.length);
    for (const kind of ALL) tabs.setCount(kind, all.filter((m) => m.kind === kind).length);
    const items = tab === 'all' ? all : all.filter((m) => m.kind === tab);
    list.el.hidden = view !== 'list' || !items.length;
    grid.el.hidden = view !== 'grid' || !items.length;
    for (const [id, b] of Object.entries(viewButtons)) b.setAttribute('aria-pressed', String(id === view));
    const empty = $('media-empty');
    empty.hidden = items.length > 0;
    empty.textContent = EMPTY[tab];
    const widget = active();
    widget.setItems(items);
    const at = items.findIndex((m) => m.id === keepId);
    const pick = at >= 0 ? at : items.length ? 0 : -1;
    if (pick >= 0) widget.select(pick, { notify: false });
    select(items[pick] ?? null);
  }

  const current = () => store.get().mediaList.find((m) => m.id === selectedId) ?? null;

  // After an import: show what was added, even if it is not in the type that is showing.
  function showImported(done) {
    if (!done.length) return;
    const last = done[done.length - 1];
    if (tab !== 'all' && tab !== last.kind) {
      tab = 'all';
      tabs.select('all', { notify: false });
      setPref('mediaTab', 'all');
    }
    render(last.id);
    active().focus();
  }

  // Used by the Import button and by dropping files onto the Media tab. The status line only shows problems and
  // warnings; the list itself shows what was added.
  const importPaths = async (paths) => showImported(await importIntoLibrary({ store, paths, kinds: ALL, onStatus: showStatus }));
  const importFiles = async () => showImported(await chooseAndImport({ store, kinds: ALL, onStatus: showStatus }));

  function rename() {
    const m = current();
    if (!m) return;
    const name = input('media-name', m.name);
    const error = errorLine();
    openModal({
      title: `Rename ${m.kind}`,
      onEnter: () => name.closest('.modal').querySelector('.btn.primary').click(),
      build(body) {
        body.append(field('Name', 'media-name', name), error);
        name.focus();
        name.select();
      },
      actions: [
        { label: 'Cancel', onClick: (close) => close() },
        {
          label: 'Save',
          primary: true,
          async onClick(close) {
            try {
              await api.renameMedia(m.id, name.value);
              await loadMedia(store);
              render(m.id);
              close();
            } catch (e) {
              error.textContent = String(e);
            }
          },
        },
      ],
    });
  }

  async function remove() {
    const m = current();
    if (!m) return;
    const usage = await api.mediaUsage(m.id);
    const { display } = store.get();
    const live = display.bgMode === 'media' && display.bgMedia === m.id;
    const parts = [];
    if (usage.events) parts.push(`${usage.events} event${usage.events > 1 ? 's' : ''}`);
    if (usage.items) parts.push(`${usage.items} run-sheet item${usage.items > 1 ? 's' : ''}`);
    if (live) parts.push('the default background');
    const ok = await confirmDialog({
      openModal,
      title: 'Delete from library',
      confirmLabel: 'Delete',
      build(body) {
        const p = el('div', 'confirm-text');
        p.append('Delete ', el('strong', '', m.name), ' from the library?');
        if (parts.length) p.append(` It is used by ${parts.join(' and ')}. A background goes back to its default, and a run-sheet item that plays this file shows as missing.`);
        body.append(p);
      },
    });
    if (!ok) return;
    await api.deleteMedia(m.id);
    if (live) updateDisplay(store, { bgMode: 'color', bgMedia: null });
    // Land on the neighbour of what was deleted.
    const widget = active();
    const at = widget.selectedIndex;
    await loadMedia(store);
    const items = widget.items;
    const after = items[at + 1] ?? items[at - 1] ?? null;
    render(after && after.id !== m.id ? after.id : null);
    active().focus();
  }

  $('btn-media-import').addEventListener('click', importFiles);
  // Files dropped on the window land here while the Media tab is showing.
  pushDropHandler((paths) => (store.get().tab === 'media' ? (importPaths(paths), true) : false));
  $('media-list-body').classList.add('drop-zone');
  $('btn-media-rename').addEventListener('click', rename);
  $('btn-media-delete').addEventListener('click', remove);
  on('item.delete', (e) => (e.key === 'Delete' && (document.activeElement === list.el || document.activeElement === grid.el) ? remove() : false));
  store.subscribe((_, changed) => {
    if (changed.includes('mediaList')) render();
    if (changed.includes('tab') && store.get().tab !== 'media') releasePreview();
  });

  return {
    focus: () => active().focus(),
    activate: () => { render(); active().focus(); },
  };
}
