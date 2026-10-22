import * as api from './api.js';
import { el, languageName, confirmDialog } from './components/form.js';
import { openModal } from './components/modal.js';
import { createListbox } from './components/listbox.js';
import { createSelect } from './components/select.js';
import { showError } from './components/error-dialog.js';

// The Bible list is shared by reference (main, the Bible tab and the Events tab all read it).
// After a download or removal it is updated in place and 'bible-versions' tells the pickers to rebuild.
export async function refreshVersions(versions) {
  versions.splice(0, versions.length, ...(await api.bibleVersions()));
  window.dispatchEvent(new Event('bible-versions'));
}

// The "Bible versions (choose up to three)" picker used by the Bible tab, the Events tab and the passage dialog.
// live: also rebuild its options when a Bible is downloaded or removed (for pickers that last as long as the app).
export function createVersionSelect({ versions, onChange, live = false }) {
  const select = createSelect({ label: 'Bible versions (choose up to three)', multi: true, max: 3, onChange });
  const options = () => versions.map((v) => ({ value: v.id, label: v.abbr, short: v.abbr, sub: v.name, lang: v.lang }));
  select.setOptions(options());
  if (live) window.addEventListener('bible-versions', () => select.setOptions(options()));
  return select;
}

// Downloads belong to the app, not the dialog: closing the dialog does not stop them, and reopening it shows them.
const downloads = { busy: null, queued: [], progress: '', error: '', listeners: new Set(), watching: false };
const notify = () => downloads.listeners.forEach((f) => f());

function watchProgress() {
  if (downloads.watching) return;
  downloads.watching = true;
  api.listen('bible:progress', (e) => {
    const { id, done, total } = e.payload;
    if (id !== downloads.busy) return;
    downloads.progress = total ? `Downloading ${Math.min(100, Math.round((done / total) * 100))}%` : `Downloading ${(done / 1048576).toFixed(1)} MB`;
    notify();
  });
}

// Downloads run one after another; choosing more while one is running adds them to the queue.
async function queueDownload(id, versions) {
  if (downloads.busy === id || downloads.queued.includes(id)) return;
  watchProgress();
  downloads.queued.push(id);
  downloads.error = '';
  notify();
  if (downloads.busy !== null) return;
  while (downloads.queued.length) {
    downloads.busy = downloads.queued.shift();
    downloads.progress = '';
    notify();
    try {
      await api.downloadBible(downloads.busy);
      await refreshVersions(versions);
    } catch (e) {
      showError(e, 'Download failed');
    }
  }
  downloads.busy = null;
  notify();
}

// The Bibles dialog body (call dispose() when it closes): installed Bibles first, then the ones that
// can be downloaded. Actions apply to the selected row, like the other lists in the app.
function createBibleSettings(versions) {
  const root = el('div');
  const status = el('div', 'form-hint');
  const download = el('button', 'btn small primary', 'Download');
  const removeBtn = el('button', 'btn small', 'Remove');
  download.type = removeBtn.type = 'button';
  let remote = null; // null until the online list has arrived

  const stateOf = (item) => {
    if (downloads.busy === item.id) return downloads.progress || 'Starting';
    if (downloads.queued.includes(item.id)) return 'Waiting';
    if (!item.local) return 'Not downloaded';
    if (item.update) return 'Update available';
    return item.local.removable ? 'Downloaded' : 'Built in';
  };

  const list = createListbox({
    label: 'Bibles',
    getLabel: (b) => b.abbr,
    renderRow(row, b) {
      const abbr = el('span', 'bible-abbr', b.abbr);
      const name = el('span', 'grow', `${b.name} (${languageName(b.lang)})`);
      row.append(abbr, name, el('span', 'dim', stateOf(b)));
    },
    onSelect: syncButtons,
    onActivate: (b) => { if (b && (!b.local || b.update)) startDownload(b); },
  });

  const box = el('div', 'picker-list');
  box.append(list.el);
  const actions = el('div', 'bible-actions');
  actions.append(download, removeBtn);
  root.append(el('div', 'form-hint', 'Downloaded Bibles work offline.'), box, actions, status);

  function items() {
    const remoteById = new Map((remote ?? []).map((r) => [r.id, r]));
    const have = versions.map((v) => ({ id: v.id, abbr: v.abbr, name: v.name, lang: v.lang, local: v, update: (remoteById.get(v.id)?.revision ?? 0) > v.revision }));
    const more = (remote ?? []).filter((r) => !versions.some((v) => v.id === r.id)).map((r) => ({ id: r.id, abbr: r.abbr, name: r.name, lang: r.lang, local: null, update: false }));
    return [...have, ...more];
  }

  function syncButtons() {
    const b = list.selectedItem;
    download.hidden = !b || (b.local && !b.update);
    download.textContent = b?.local ? 'Update' : 'Download';
    removeBtn.hidden = !b?.local?.removable;
    const inQueue = !!b && (downloads.busy === b.id || downloads.queued.includes(b.id));
    download.disabled = inQueue;
    removeBtn.disabled = inQueue;
  }

  function render() {
    const keep = list.selectedItem?.id;
    list.setItems(items());
    const at = list.items.findIndex((b) => b.id === keep);
    if (list.length) list.select(at >= 0 ? at : 0, { notify: false });
    syncButtons();
  }

  const startDownload = (b) => queueDownload(b.id, versions);

  async function remove(b) {
    const ok = await confirmDialog({
      openModal,
      title: 'Remove Bible',
      confirmLabel: 'Remove',
      build(body) {
        body.append(el('div', 'confirm-text', `Remove ${b.name}? Events that use it will need another version. You can download it again later.`));
      },
    });
    if (!ok) return;
    try {
      await api.removeBible(b.id);
      await refreshVersions(versions);
      status.textContent = '';
    } catch (e) {
      showError(e);
    }
    render();
  }

  download.addEventListener('click', () => { const b = list.selectedItem; if (b) startDownload(b); });
  removeBtn.addEventListener('click', () => { const b = list.selectedItem; if (b?.local) remove(b); });

  const refresh = () => { status.textContent = downloads.error; render(); };
  downloads.listeners.add(refresh);

  render();
  status.textContent = downloads.error || 'Checking for more Bibles';
  api.remoteBibles().then(
    (r) => { remote = r; status.textContent = ''; render(); },
    () => { status.textContent = ''; showError('Could not reach the online list. Downloaded Bibles still work.'); },
  );
  return { el: root, focus: () => list.focus(), dispose: () => { downloads.listeners.delete(refresh); list.destroy(); } };
}

// A dialog with just the Bible list, for the "Download a Bible" buttons.
export function openBibleDownloads(versions) {
  let section = null;
  openModal({
    title: 'Bibles',
    onClose: () => section?.dispose(),
    build(body) {
      section = createBibleSettings(versions);
      body.append(section.el);
      section.focus();
    },
    actions: [{ label: 'Close', primary: true, onClick: (close) => close() }],
  });
}

// Shown over a Bible-only area while no Bible is installed.
export function createNoBibleNotice(versions) {
  const box = el('div', 'no-bible-notice');
  const btn = el('button', 'btn primary', 'Download a Bible');
  btn.type = 'button';
  btn.addEventListener('click', () => openBibleDownloads(versions));
  box.append(el('div', 'empty-title', 'No Bible installed'), el('div', 'hint', 'Download a Bible to read and show verses. It works offline afterwards.'), btn);
  return box;
}
