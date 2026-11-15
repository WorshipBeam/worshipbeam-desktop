import * as api from './api.js';
import { attachContextMenu } from './components/context-menu.js';
import { el, input, field, languageName, confirmDialog } from './components/form.js';
import { openModal } from './components/modal.js';
import { createListbox } from './components/listbox.js';
import { createSelect } from './components/select.js';
import { createTabs } from './components/tabs.js';
import { pushDropHandler } from './media.js';
import { ALL_LANGUAGE_CODES } from './components/language-select.js';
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
  const select = createSelect({ label: 'Bible versions (choose up to three)', multi: true, max: 3, onChange, action: { label: 'Manage Bibles…', onClick: () => openBibleDownloads(versions) } });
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

// Every language the app knows can be chosen for an imported Bible; the file's own language is picked when it can be recognized.
const IMPORT_LANGUAGES = ALL_LANGUAGE_CODES.map((code) => ({ value: code, label: languageName(code) })).sort((a, b) => a.label.localeCompare(b.label));

const isXml = (p) => /\.(xml|osis)$/i.test(p);

// A popup with a progress bar while Bible files are read and added. It appears only if the work is not quick, and
// keeps Escape and clicks from closing it. set(message, fraction): a fraction of 0 to 1, or null for a bar that just moves.
function openBibleProgress(title) {
  const text = el('div', 'confirm-text');
  const bar = el('div', 'progress');
  const fill = el('div', 'progress-fill moving');
  bar.append(fill);
  let close = null;
  const timer = setTimeout(() => {
    close = openModal({ title, canClose: () => false, build(body) { body.append(text, bar); }, actions: [] });
  }, 250);
  return {
    set(message, fraction = null) {
      text.textContent = message;
      fill.classList.toggle('moving', fraction === null);
      fill.style.transform = fraction === null ? '' : `scaleX(${Math.max(0, Math.min(1, fraction))})`;
    },
    done() {
      clearTimeout(timer);
      close?.();
    },
  };
}

const STAGES = { reading: ['Reading the file', 0.05], saving: ['Saving verses', 0.1], finishing: ['Finishing', 0.97] };

// Shows what is in the chosen Zefania or OSIS XML files and lets the name, abbreviation and language be changed before they are added.
// Returns true when at least one Bible was added.
async function importFiles(paths, versions) {
  const reading = openBibleProgress('Reading Bibles');
  reading.set(paths.length === 1 ? 'Reading the file' : `Reading ${paths.length} files`);
  let previews;
  try {
    previews = await api.previewBibleFiles(paths);
  } catch (e) {
    showError(e, 'Import failed');
    return false;
  } finally {
    reading.done();
  }
  const good = previews.filter((p) => !p.error);
  const cards = [];

  // The dialog answers with the Bibles to add (and what the user changed), or null when it was cancelled.
  const chosen = await new Promise((resolve) => {
    let answered = false;
    const answer = (value, close) => { answered = true; resolve(value); close(); };
    openModal({
      title: previews.length === 1 ? 'Import Bible' : 'Import Bibles',
      wide: true,
      onClose: () => { if (!answered) resolve(null); },
      build(body) {
        body.append(el('div', 'form-hint', 'Check the details. The name and abbreviation are what you see in the Bible lists.'));
        for (const p of previews) {
          const card = el('div', 'import-card');
          card.append(el('div', 'import-file', p.file));
          if (p.error) {
            card.append(el('div', 'import-error', p.error));
            body.append(card);
            continue;
          }
          card.append(el('div', 'dim', `${p.books} books, ${p.verses.toLocaleString('en-US')} verses`));
          const n = cards.length;
          const name = input(`imp-name-${n}`, p.title);
          name.maxLength = 120;
          const abbr = input(`imp-abbr-${n}`, p.abbr);
          abbr.maxLength = 12;
          const lang = createSelect({ label: `Language of ${p.file}`, searchable: true });
          lang.setOptions([...IMPORT_LANGUAGES, { value: '', label: 'Other' }]);
          lang.setValue(p.language);
          lang.el.id = `imp-lang-${n}`;
          const row = el('div', 'import-fields');
          row.append(field('Name', `imp-name-${n}`, name), field('Abbreviation', `imp-abbr-${n}`, abbr), field('Language', `imp-lang-${n}`, lang.el));
          card.append(row);
          cards.push({ preview: p, name, abbr, lang });
          body.append(card);
        }
        if (!good.length) body.append(el('div', 'form-hint', 'None of these files can be added. Choose Zefania or OSIS XML Bible files (.xml).'));
      },
      actions: [
        { label: 'Cancel', onClick: (close) => answer(null, close) },
        ...(good.length ? [{ label: good.length === 1 ? 'Import' : `Import ${good.length} Bibles`, primary: true, onClick: (close) => answer(cards.map((c) => ({ file: c.preview.file, path: c.preview.path, choices: { title: c.name.value, abbr: c.abbr.value, language: c.lang.value } })), close) }] : []),
      ],
    });
  });
  if (!chosen) return false;

  // The work happens in the app's backend, which reports how far it has got.
  const progress = openBibleProgress(chosen.length === 1 ? 'Importing Bible' : 'Importing Bibles');
  let at = 0;
  let label = '';
  const unlisten = await api.listen('bible:import-progress', (e) => {
    const { stage, done, total } = e.payload;
    const [text, base] = STAGES[stage] ?? ['Working', 0];
    const within = stage === 'saving' && total ? base + 0.85 * (done / total) : base;
    const where = chosen.length > 1 ? `${at + 1} of ${chosen.length}: ` : '';
    progress.set(`${where}${label}: ${text}`, (at + within) / chosen.length);
  });
  const failures = [];
  let added = 0;
  try {
    for (const [i, c] of chosen.entries()) {
      at = i;
      label = c.choices.title || c.file;
      progress.set(`${chosen.length > 1 ? `${i + 1} of ${chosen.length}: ` : ''}${label}`, i / chosen.length);
      try {
        await api.importBible(c.path, c.choices);
        added++;
      } catch (e) {
        failures.push(`${c.file}: ${e}`);
      }
    }
    if (added) await refreshVersions(versions);
  } finally {
    unlisten();
    progress.done();
  }
  if (failures.length) showError(failures.join('\n'), 'Import failed');
  return added > 0;
}

// The Bibles dialog body (call dispose() when it closes). Two lists: the Bibles on this computer and the ones
// that can be downloaded, with a search box and a language filter. Each row has its own buttons.
function createBibleSettings(versions) {
  const root = el('div', 'bible-manager');
  const status = el('div', 'form-hint');
  let remote = null; // null until the online list has arrived
  let importing = false;
  let query = '';
  let lang = '';

  const tabs = createTabs({ label: 'Bibles', tabs: [{ id: 'installed', label: 'Installed' }, { id: 'online', label: 'Available online' }], onChange: () => { render(); } });
  const search = input('bible-filter', '', 'Search Bibles');
  search.setAttribute('aria-label', 'Search Bibles');
  const langSelect = createSelect({ label: 'Language', onChange: (v) => { lang = v; render(); } });
  const toolbar = el('div', 'bible-toolbar');
  toolbar.append(search, langSelect.el);

  const importBtn = el('button', 'btn small', 'Import files…');
  const updateAll = el('button', 'btn small primary', 'Update all');
  importBtn.type = updateAll.type = 'button';
  importBtn.title = 'Add Bibles from Zefania or OSIS XML files (you can also drop them here)';

  const stateOf = (item) => {
    if (downloads.busy === item.id) return downloads.progress || 'Starting';
    if (downloads.queued.includes(item.id)) return 'Waiting';
    if (!item.local) return 'Not downloaded';
    if (item.update) return 'Update available';
    if (!item.local.removable) return 'Built in';
    return item.imported ? 'Imported' : 'Downloaded';
  };

  const list = createListbox({
    label: 'Bibles',
    getLabel: (b) => b.abbr,
    renderRow(row, b) {
      row.append(el('span', 'bible-abbr', b.abbr), el('span', 'grow', b.lang ? `${b.name} (${languageName(b.lang)})` : b.name), el('span', 'dim', stateOf(b)));
      const waiting = downloads.busy === b.id || downloads.queued.includes(b.id);
      const acts = el('span', 'row-acts');
      const add = (act, label, primary) => {
        const btn = el('button', primary ? 'btn small primary' : 'btn small', label);
        btn.type = 'button';
        btn.dataset.act = act;
        btn.setAttribute('aria-label', `${label} ${b.name}`);
        acts.append(btn);
      };
      if (!waiting) {
        if (!b.local) add('download', 'Download', true);
        else if (b.update) add('download', 'Update', true);
        if (b.local?.removable) add('remove', 'Remove');
      }
      row.append(acts);
    },
    onActivate: (b) => { if (b && (!b.local || b.update)) startDownload(b); },
  });

  const box = el('div', 'picker-list bible-list');
  box.append(list.el);
  const actions = el('div', 'bible-actions');
  actions.append(importBtn, el('span', 'grow'), updateAll);
  root.append(tabs.el, toolbar, box, actions, status, el('div', 'form-hint', 'Downloaded and imported Bibles work offline. To import your own, choose Import files or drop them here. Supported: Zefania and OSIS XML (.xml).'));

  function allItems() {
    const remoteById = new Map((remote ?? []).map((r) => [r.id, r]));
    const have = versions.map((v) => ({ id: v.id, abbr: v.abbr, name: v.name, lang: v.lang, local: v, imported: v.id.startsWith('my_'), update: (remoteById.get(v.id)?.revision ?? 0) > v.revision }));
    const more = (remote ?? []).filter((r) => !versions.some((v) => v.id === r.id)).map((r) => ({ id: r.id, abbr: r.abbr, name: r.name, lang: r.lang, local: null, imported: false, update: false }));
    return [...have, ...more];
  }

  const same = (text, q) => text.normalize('NFC').toLowerCase().includes(q);

  function render() {
    const all = allItems();
    const inTab = all.filter((b) => (tabs.value === 'installed' ? b.local : !b.local));
    tabs.setCount('installed', all.filter((b) => b.local).length);
    tabs.setCount('online', remote ? all.filter((b) => !b.local).length : 0);
    const langs = [...new Set(inTab.map((b) => b.lang).filter(Boolean))].sort((a, b) => languageName(a).localeCompare(languageName(b)));
    if (lang && !langs.includes(lang)) lang = '';
    langSelect.setOptions([{ value: '', label: 'All languages' }, ...langs.map((c) => ({ value: c, label: languageName(c) }))]);
    langSelect.setValue(lang);
    const q = query.normalize('NFC').trim().toLowerCase();
    const shown = inTab.filter((b) => (!lang || b.lang === lang) && (!q || same(b.abbr, q) || same(b.name, q) || same(languageName(b.lang), q)));
    const keep = list.selectedItem?.id;
    list.setItems(shown);
    const at = shown.findIndex((b) => b.id === keep);
    if (shown.length) list.select(at >= 0 ? at : 0, { notify: false });
    const updates = all.filter((b) => b.update && !downloads.queued.includes(b.id) && downloads.busy !== b.id);
    updateAll.hidden = !updates.length;
    updateAll.textContent = `Update all (${updates.length})`;
    if (!shown.length && tabs.value === 'online' && remote === null) status.textContent = downloads.error || 'Checking for more Bibles';
    else if (status.textContent === 'Checking for more Bibles') status.textContent = '';
  }

  const startDownload = (b) => queueDownload(b.id, versions);

  async function remove(b) {
    const ok = await confirmDialog({
      openModal,
      title: 'Remove Bible',
      confirmLabel: 'Remove',
      build(body) {
        const again = b.imported ? 'You can import the file again later.' : 'You can download it again later.';
        body.append(el('div', 'confirm-text', `Remove ${b.name}? Events that use it will need another version. ${again}`));
      },
    });
    if (!ok) { list.focus(); return; }
    try {
      await api.removeBible(b.id);
      await refreshVersions(versions);
    } catch (e) {
      showError(e);
    }
    render();
    list.focus();
  }

  async function startImport(paths) {
    if (importing) return; // a second drop or click while one is running
    importing = true;
    importBtn.disabled = true;
    try {
      if (await importFiles(paths, versions)) tabs.select('installed');
    } finally {
      importing = false;
      importBtn.disabled = false;
      render();
    }
  }

  // Right-click (or the Menu key) on a Bible: the same actions as the buttons in its row.
  attachContextMenu(list, {
    build(b) {
      if (downloads.busy === b.id || downloads.queued.includes(b.id)) return null;
      const items = [];
      if (!b.local) items.push({ label: 'Download', onClick: () => startDownload(b) });
      else if (b.update) items.push({ label: 'Update', onClick: () => startDownload(b) });
      if (b.local?.removable) items.push({ label: 'Remove…', onClick: () => remove(b) });
      return items;
    },
  });

  list.el.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-act]');
    if (!btn) return;
    const b = list.items[Number(btn.closest('.row').dataset.index)];
    if (btn.dataset.act === 'download') startDownload(b);
    else if (b.local) remove(b);
  });
  list.el.addEventListener('keydown', (e) => {
    if (e.target !== list.el || !['Delete', 'Backspace'].includes(e.key)) return;
    const b = list.selectedItem;
    if (b?.local?.removable) { e.preventDefault(); remove(b); }
  });
  search.addEventListener('input', () => { query = search.value; render(); });
  search.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); list.focus(); }
    else if (e.key === 'Escape' && search.value) { e.preventDefault(); e.stopPropagation(); search.value = ''; query = ''; render(); }
  });
  importBtn.addEventListener('click', async () => {
    const picked = await api.chooseFiles({ multiple: true, filters: [{ name: 'Zefania or OSIS XML Bible', extensions: ['xml', 'osis'] }] });
    if (picked) startImport(Array.isArray(picked) ? picked : [picked]);
  });
  updateAll.addEventListener('click', () => {
    allItems().filter((b) => b.update && !downloads.queued.includes(b.id) && downloads.busy !== b.id).forEach(startDownload);
  });

  const refresh = () => { status.textContent = downloads.error; render(); };
  downloads.listeners.add(refresh);
  const popDrop = pushDropHandler((paths) => {
    const xml = paths.filter(isXml);
    if (!xml.length) return false;
    startImport(xml);
    return true;
  });

  render();
  status.textContent = downloads.error || (remote === null ? 'Checking for more Bibles' : '');
  api.remoteBibles().then(
    (r) => { remote = r; status.textContent = ''; render(); },
    () => { status.textContent = ''; showError('Could not reach the online list. Downloaded Bibles still work.'); },
  );
  return { el: root, focus: () => list.focus(), dispose: () => { downloads.listeners.delete(refresh); popDrop(); list.destroy(); } };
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
