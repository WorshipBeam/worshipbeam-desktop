import * as api from './api.js';
import { openModal } from './components/modal.js';
import { createListbox } from './components/listbox.js';
import { createSelect } from './components/select.js';
import { createTabs } from './components/tabs.js';
import { pushDropHandler } from './media.js';
import { canTransliterate, autoTransliterate } from './columns.js';
import { el, button, checkbox, languageName } from './components/form.js';
import { ALL_LANGUAGE_CODES } from './components/language-select.js';
import { showError } from './components/error-dialog.js';
import { getPref, setPref } from './prefs.js';

// The apps and file types songs can be imported from. A new importer is added here and in `song_import.rs`.
const SOURCES = [
  { value: 'openlp', label: 'OpenLP', hint: 'In OpenLP, choose File > Export > Song and pick a folder, then choose the .xml files from that folder here. You can also choose the song database (.sqlite) from the songs folder of your OpenLP data.', extensions: ['xml', 'sqlite'] },
  // OpenSong files have no extension, so the file chooser cannot filter them.
  { value: 'opensong', label: 'OpenSong', hint: 'Choose the song files in the Songs folder of your OpenSong data. They usually have no file extension.', extensions: null },
  { value: 'verseview', label: 'VerseView', hint: 'Choose an XML file exported from VerseView, or the songs.db file in the VerseView application folder. Songs typed for old non-Unicode fonts cannot be imported.', extensions: ['xml', 'db'] },
  { value: 'text', label: 'Text files', hint: 'One song per file, named after the song. Separate slides with a blank line. Labels such as Chorus or Verse 1, and chord sheets, are understood.', extensions: ['txt', 'cho', 'chopro', 'chordpro'] },
  { value: 'worshipbeam', label: 'WorshipBeam', hint: 'A .wbsongs file exported from WorshipBeam.', extensions: ['wbsongs'] },
];
const extensionOf = (path) => /\.([^./\\]*)$/.exec(path)?.[1].toLowerCase() ?? '';
// Whether files with these names can come from this source. OpenSong files usually have no extension, so it takes any
// file that is not plainly another source's.
function takes(source, paths) {
  const others = SOURCES.flatMap((s) => s.extensions ?? []).filter((e) => e !== 'xml');
  return paths.every((p) => (source.extensions ? source.extensions.includes(extensionOf(p)) : !others.includes(extensionOf(p))));
}
const STATUS = { new: 'New', library: 'In library', repeated: 'Repeated in files', invalid: 'Cannot add' };
const isRepeat = (s) => s.status === 'library' || s.status === 'repeated';
// The tabs above the list. An unreadable file has no status: it is one of those that cannot be added.
const TABS = [
  { id: 'all', label: 'All', has: () => true },
  { id: 'new', label: 'New', has: (s) => s.status === 'new' },
  { id: 'repeated', label: 'Repeated', has: isRepeat },
  { id: 'invalid', label: 'Cannot add', has: (s) => s.status === 'invalid' || !!s.file },
];

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

const STAGES = { reading: 'Reading files', checking: 'Checking songs', adding: 'Adding songs' };
// Songs spelled out between two repaints while preparing the search spelling.
const SPELL_CHUNK = 50;
// Resolves after the window has had a chance to repaint. A hidden window draws no frames, so the wait is also capped:
// an import carries on while the app is minimized.
const repaint = () => new Promise((done) => {
  const cap = setTimeout(done, 100);
  requestAnimationFrame(() => setTimeout(() => { clearTimeout(cap); done(); }));
});

// Choose an app, choose its files, check what was found, then add the new songs to the library.
// `paths` opens the dialog with files already chosen (a .wbsongs file opened from the system or dropped on the window).
// onImported() runs after songs were added.
export function openSongImport({ paths: initial = [], onImported }) {
  const saved = getPref('songImportSource', 'openlp');
  let source = initial.length ? 'worshipbeam' : SOURCES.some((s) => s.value === saved) ? saved : 'openlp';
  let lang = '';
  let paths = initial;
  let found = [];
  let errors = [];
  let fingerprint = ''; // what the preview read; the import is refused if the files no longer match it
  let token = 0;
  let duplicates = false; // off each time the dialog opens, so songs are never doubled by habit
  let busy = false;
  let closed = false;
  let closeDialog = () => {};
  let locked = [];
  let popDrop = () => {};

  const hint = el('div', 'form-hint import-hint');
  const status = el('div', 'form-hint');
  status.setAttribute('role', 'status');
  const fill = el('div', 'progress-fill');
  const progress = el('div', 'progress import-progress');
  progress.setAttribute('role', 'progressbar');
  progress.setAttribute('aria-label', 'Import progress');
  progress.append(fill);
  progress.hidden = true;
  let working = false; // progress reports are only shown while a read or an import is running
  let unlisten = () => {};

  // With no total the bar just moves: reading one large file has no steps to count.
  function showProgress(label, done = 0, total = 0) {
    const known = total > 1;
    progress.hidden = false;
    fill.classList.toggle('moving', !known);
    fill.style.transform = known ? `scaleX(${done / total})` : '';
    if (known) progress.setAttribute('aria-valuenow', String(Math.round((done / total) * 100)));
    else progress.removeAttribute('aria-valuenow');
    status.textContent = known ? `${label}: ${done.toLocaleString('en-US')} of ${total.toLocaleString('en-US')}` : `${label}…`;
  }
  function startProgress(label) {
    working = true;
    showProgress(label);
  }
  function endProgress() {
    working = false;
    progress.hidden = true;
  }
  const preview = el('div', 'online-preview');
  preview.tabIndex = 0;
  preview.setAttribute('role', 'region');
  preview.setAttribute('aria-label', 'Song preview');

  const list = createListbox({
    label: 'Songs found',
    rowHeight: 30,
    getLabel: (s) => s.title ?? s.file,
    renderRow(row, s) {
      const name = el('span', 'grow', s.title ?? s.file);
      if (s.lang) name.lang = s.lang;
      row.append(name, el('span', 'dim', s.file ? 'Unreadable' : `${languageName(s.lang)} · ${STATUS[s.status]}`));
    },
    onSelect: (s) => showPreview(s),
  });

  const tabs = createTabs({ label: 'Show songs', tabs: TABS, onChange: () => showTab() });

  // The songs of the chosen tab. Unreadable files come first, so they are not missed at the end of a long list.
  function showTab() {
    const all = [...errors, ...found];
    for (const t of TABS) tabs.setCount(t.id, all.filter(t.has).length);
    list.setItems(all.filter(TABS.find((t) => t.id === tabs.value).has));
    if (list.items.length) list.select(0, { notify: false });
    showPreview(list.items[0]);
  }

  const sourceSelect = createSelect({
    label: 'Import from',
    onChange(v) {
      if (v === source) return;
      source = v;
      setPref('songImportSource', v);
      paths = [];
      syncSource();
      load();
    },
  });
  sourceSelect.setOptions(SOURCES.map(({ value, label }) => ({ value, label })));
  sourceSelect.setValue(source);

  const langSelect = createSelect({
    label: 'Language',
    searchable: true,
    onChange(v) { lang = v; load(); },
  });
  langSelect.setOptions([
    { value: '', label: 'Automatic' },
    ...ALL_LANGUAGE_CODES.map((c) => ({ value: c, label: languageName(c) })),
  ]);
  langSelect.setValue('');
  const langField = el('div', 'import-pick');
  langField.append(el('span', 'dim', 'Language'), langSelect.el);

  const choose = button('Choose files…', 'btn', async () => {
    const info = SOURCES.find((s) => s.value === source);
    try {
      const filters = info.extensions ? [{ name: info.label, extensions: info.extensions }] : undefined;
      const picked = await api.chooseFiles({ multiple: true, filters });
      if (!picked || closed) return;
      paths = [].concat(picked);
      load();
    } catch (e) {
      showError(e);
    }
  });

  // Whether this song is one the Import button would add.
  const wanted = (s) => s.status === 'new' || (duplicates && isRepeat(s));
  // Songs already in the library that the files can give tags to.
  const tagCount = () => found.filter((s) => s.adds_tags).length;

  const duplicateRow = checkbox('Also import repeated songs', duplicates, (on) => {
    if (busy) return;
    duplicates = on;
    showPreview(list.selectedItem);
    status.textContent = summary();
    syncButton();
  });
  duplicateRow.classList.add('import-duplicates');
  duplicateRow.hidden = true;

  const importButton = () => hint.closest('.modal')?.querySelector('.modal-actions .btn.primary');
  function syncButton() {
    // The choice only shows when there is something to choose about.
    duplicateRow.hidden = !found.some(isRepeat);
    const b = importButton();
    if (!b) return;
    const n = found.filter(wanted).length;
    // Not disabled while importing: the button just pressed keeps focus, and `run` ignores presses meanwhile.
    b.disabled = !n && !tagCount();
    b.setAttribute('aria-busy', String(busy));
    b.textContent = busy ? 'Importing…' : n ? `Import ${plural(n, 'song')}` : tagCount() ? 'Add tags' : 'Import';
  }

  function syncSource() {
    hint.textContent = SOURCES.find((s) => s.value === source).hint;
    // A songs file already says what language each song is in.
    langField.hidden = source === 'worshipbeam';
  }

  function showPreview(s) {
    preview.replaceChildren();
    if (!s) return;
    const head = el('div', 'online-title', s.title ?? s.file);
    if (s.lang) head.lang = s.lang;
    preview.append(head);
    if (s.file) {
      preview.append(el('div', 'form-error', s.reason));
      return;
    }
    const meta = [languageName(s.lang), s.author].filter(Boolean).join(' · ');
    preview.append(el('div', 'hint', meta));
    const fate = duplicates ? 'added too' : 'skipped';
    if (s.status === 'library') preview.append(el('div', 'hint', `This song is already in your library, so it will be ${fate}.`));
    if (s.status === 'repeated') {
      const kept = found[s.repeat_of];
      const name = el('span', '', kept.title);
      name.lang = kept.lang;
      const note = el('div', 'hint');
      note.append('This repeats “', name, `”, which will be imported. This copy will be ${fate}.`);
      preview.append(note);
    }
    if (s.problem) preview.append(el('div', 'form-error', s.problem));
    for (const stanza of s.text.split('\n\n')) {
      const text = el('div', 'online-text online-slide', stanza);
      text.lang = s.lang;
      preview.append(text);
    }
  }

  function summary() {
    if (!paths.length) return 'Choose files, or drop them here.';
    const count = (state) => found.filter((s) => s.status === state).length;
    return [
      `${plural(count('new'), 'new song')}`,
      count('library') && `${count('library')} already in the library`,
      tagCount() && `${tagCount()} of those will get tags`,
      count('repeated') && `${count('repeated')} repeated in the files`,
      count('invalid') && `${count('invalid')} cannot be added`,
      errors.length && `${plural(errors.length, 'file')} unreadable`,
    ].filter(Boolean).join(', ');
  }

  async function load() {
    const mine = ++token;
    endProgress();
    found = [];
    errors = [];
    // New files or settings start on All, so the last tab cannot hide what was found.
    tabs.select('all', { notify: false });
    showTab();
    syncButton();
    status.textContent = summary();
    if (!paths.length) return;
    startProgress(STAGES.reading);
    try {
      const result = await api.previewSongImport(source, paths, lang || null);
      if (mine !== token || closed) return;
      endProgress();
      ({ songs: found, errors, fingerprint } = result);
      showTab();
      status.textContent = summary();
    } catch (e) {
      if (mine !== token || closed) return;
      endProgress();
      status.textContent = '';
      showError(e);
    }
    syncButton();
  }

  // The Latin spelling only helps search, so a failure to make it never stops a song from being added.
  function latin(song) {
    if (!wanted(song) || song.has_translit || !canTransliterate(song.lang)) return null;
    try {
      return song.text.split('\n').filter(Boolean).map((l) => autoTransliterate(l, song.lang)).join('\n');
    } catch {
      return null;
    }
  }

  // The Latin spelling is made here (the transliteration engine is JavaScript), a few songs at a time so the window
  // keeps drawing.
  async function spellAll(songs) {
    const out = [];
    for (let i = 0; i < songs.length; i++) {
      if (i % SPELL_CHUNK === 0) {
        showProgress('Preparing search', i, songs.length);
        await repaint();
      }
      out.push(latin(songs[i]));
    }
    return out;
  }

  // Nothing about the import can be changed while it runs.
  function lock(on) {
    busy = on;
    for (const part of locked) part.inert = on;
    syncButton();
  }

  async function run() {
    if (busy || (!found.some(wanted) && !tagCount())) return;
    lock(true);
    startProgress('Preparing search');
    try {
      const extra = await spellAll(found);
      showProgress(STAGES.reading);
      const result = await api.importSongFiles(source, paths, lang || null, extra, duplicates, fingerprint);
      closeDialog();
      onImported();
      const lines = result.added || !result.tagged ? [`${plural(result.added, 'song')} added to your library.`] : [];
      if (result.tagged) lines.push(`Tags added to ${plural(result.tagged, 'song')} already there.`);
      if (result.skipped) lines.push(`${result.skipped} skipped because they are repeated.`);
      const failed = result.invalid + errors.length;
      if (failed) lines.push(`${failed} could not be added.`);
      openModal({
        title: 'Songs imported',
        build: (body) => body.append(el('div', 'confirm-text', lines.join('\n'))),
        actions: [{ label: 'OK', primary: true, onClick: (close) => close() }],
      });
    } catch (e) {
      lock(false);
      load(); // the files may have changed: show what they hold now
      showError(e);
    }
  }

  closeDialog = openModal({
    title: 'Import songs',
    wide: true,
    canClose: () => !busy,
    onClose: () => { closed = true; unlisten(); popDrop(); list.destroy(); },
    build(body) {
      const bar = el('div', 'import-bar drop-zone');
      const from = el('div', 'import-pick');
      from.append(el('span', 'dim', 'Import from'), sourceSelect.el);
      bar.append(from, choose, langField);
      const panes = el('div', 'online');
      const listBox = el('div', 'online-list');
      listBox.append(list.el);
      panes.append(listBox, preview);
      locked = [bar, tabs.el, duplicateRow];
      body.append(bar, hint, tabs.el, panes, status, progress, duplicateRow);
    },
    actions: [
      { label: 'Cancel', onClick: (close) => { if (!busy) close(); } },
      { label: 'Import', primary: true, onClick: () => run() },
    ],
  });
  popDrop = pushDropHandler((all) => {
    const dropped = all.filter((p) => !/\.(wbtheme|wbslide)$/i.test(p));
    if (!dropped.length) return false; // theme files go to whoever adds those
    if (busy) return true;
    // When the chosen app cannot have made these files, the dropdown follows them.
    if (!takes(SOURCES.find((s) => s.value === source), dropped)) {
      const fits = SOURCES.find((s) => s.extensions && takes(s, dropped));
      if (fits) {
        source = fits.value;
        sourceSelect.setValue(source);
        syncSource();
      }
    }
    paths = dropped;
    load();
    return true;
  });
  api.listen('songs:import-progress', ({ payload: p }) => {
    if (working && STAGES[p.stage]) showProgress(STAGES[p.stage], p.done, p.total);
  }).then((off) => { if (closed) off(); else unlisten = off; });
  syncSource();
  sourceSelect.el.focus();
  load();
}
