import * as api from './api.js';
import { openModal } from './components/modal.js';
import { createSelect } from './components/select.js';
import { createListbox } from './components/listbox.js';
import { el, field, input, textarea, confirmDialog, errorLine } from './components/form.js';
import { createLanguageSelect } from './components/language-select.js';
import { openBackgroundPicker } from './background-picker.js';
import { openBibleDownloads, createVersionSelect } from './bible-library.js';
import { describeBackground, toPayload } from './background.js';
import { getPref, setPref } from './prefs.js';

export const today = () => {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

// ---------- Event: new / edit / delete ----------
// Asks for a name (a duplicate, a template, an event started from a template) and calls onSubmit(name).
// onSubmit may throw: the message shows in the dialog and it stays open.
export function openNameDialog({ title, label = 'Name', value, confirmLabel, onSubmit }) {
  const name = input('name-dialog', value);
  const error = errorLine();
  let closeDialog = () => {};
  async function submit() {
    if (!name.value.trim()) { error.textContent = 'Type a name.'; name.focus(); return; }
    try {
      await onSubmit(name.value);
      closeDialog();
    } catch (e) {
      error.textContent = String(e);
    }
  }
  closeDialog = openModal({
    title,
    onEnter: submit,
    build(body) {
      body.append(field(label, 'name-dialog', name), error);
      name.focus();
      name.select();
    },
    actions: [{ label: 'Cancel', onClick: (close) => close() }, { label: confirmLabel, primary: true, onClick: submit }],
  });
}

// templates: the saved templates a new event can start from. onDuplicate / onSaveTemplate / onUseTemplate(event, close)
// add buttons to the edit dialog (an event can be duplicated or saved as a template; a template can be used).
export function openEventDialog({ store, event = null, templates = [], onSaved, onDelete = null, onDuplicate = null, onSaveTemplate = null, onUseTemplate = null }) {
  // A new event is named after today's date until you type something else.
  const name = input('event-name', event ? event.name : today(), 'e.g. Sunday service');
  const error = errorLine();
  let closeDialog = () => {};

  // The event's theme (an item can still use its own).
  let themeId = event?.theme_id ?? null;
  const themeSel = createSelect({ label: 'Theme', onChange: (v) => { themeId = v === '' ? null : Number(v); } });
  themeSel.setOptions([{ value: '', label: 'Default theme' }, ...store.get().themeList.map((t) => ({ value: t.id, label: t.name }))]);
  themeSel.setValue(themeId ?? '');

  // The event's own starting background (used until a run-sheet item sets another).
  let bg = event?.bg ?? { mode: 'inherit', color: null, media_id: null, dim: 0 };
  const bgBtn = el('button', 'btn bg-button');
  bgBtn.type = 'button';
  const bgChip = el('span', 'bg-chip');
  const bgText = el('span', 'bg-button-text');
  bgBtn.append(bgChip, bgText);
  function showBg() {
    const { display, media } = store.get();
    const inherited = bg.mode === 'inherit';
    const d = describeBackground(inherited ? null : bg, display, media);
    bgText.textContent = inherited ? 'Default background' : d.label;
    bgChip.style.backgroundColor = d.color;
    bgChip.style.backgroundImage = d.image ? `url("${d.image}")` : 'none';
  }
  bgBtn.addEventListener('click', () => {
    openBackgroundPicker({
      store,
      title: 'Event background',
      current: bg,
      inheritLabel: 'Use the default background',
      onPick: async (picked) => { bg = picked; showBg(); },
    });
  });

  // A new event can start from a template, which brings its items, background and theme.
  let startFrom = '';
  const startSel = createSelect({ label: 'Start from', onChange: (v) => { startFrom = v; syncStart(); } });
  startSel.setOptions([{ value: '', label: 'An empty run sheet' }, ...templates.map((t) => ({ value: String(t.id), label: t.name, sub: `${t.items} item${t.items === 1 ? '' : 's'}` }))]);
  startSel.setValue('');
  const bgField = el('div', 'field');
  const themeField = el('div', 'field');
  function syncStart() { bgField.hidden = themeField.hidden = startFrom !== ''; }

  async function save(close) {
    error.textContent = '';
    if (!name.value.trim()) { error.textContent = 'Give the event a name.'; name.focus(); return; }
    const payload = { name: name.value };
    try {
      const id = event ? event.id : startFrom ? await api.copyEvent(Number(startFrom), name.value, false) : await api.createEvent(payload);
      if (event) await api.updateEvent(event.id, payload);
      if (!startFrom) {
        await api.setEventBackground(id, toPayload(bg));
        await api.setEventTheme(id, themeId);
      }
      close();
      onSaved(id);
    } catch (e) {
      error.textContent = String(e);
    }
  }

  closeDialog = openModal({
    title: event ? (event.template ? 'Edit template' : 'Edit event') : 'New event',
    onEnter: () => save(closeDialog),
    build(body) {
      bgField.append(el('label', '', 'Background'), bgBtn);
      themeField.append(el('label', '', 'Theme'), themeSel.el);
      const startField = el('div', 'field');
      startField.append(el('label', '', 'Start from'), startSel.el);
      startField.hidden = !!event || !templates.length;
      body.append(field(event?.template ? 'Template name' : 'Event name', 'event-name', name), startField, themeField, bgField, error);
      showBg();
      syncStart();
      name.focus();
      name.select();
    },
    actions: [
      ...(event && onDelete ? [{ label: 'Delete', danger: true, left: true, onClick: () => onDelete(event, closeDialog) }] : []),
      ...(event && !event.template && onDuplicate ? [{ label: 'Duplicate', left: true, onClick: () => onDuplicate(event, closeDialog) }] : []),
      ...(event && !event.template && onSaveTemplate ? [{ label: 'Save as template', left: true, onClick: () => onSaveTemplate(event, closeDialog) }] : []),
      ...(event?.template && onUseTemplate ? [{ label: 'Use template', left: true, onClick: () => onUseTemplate(event, closeDialog) }] : []),
      { label: 'Cancel', onClick: (close) => close() },
      { label: event ? 'Save' : 'Create', primary: true, onClick: save },
    ],
  });
}

export function confirmDeleteEvent(event) {
  return confirmDialog({
    openModal,
    title: event.template ? 'Delete template' : 'Delete event',
    confirmLabel: 'Delete',
    build(body) {
      const p = el('div', 'confirm-text');
      p.append('Delete ', el('strong', '', event.name), ' and its run sheet? The songs and Bible text are not affected.');
      body.append(p);
    },
  });
}

// ---------- Add a song ----------
export function openSongPicker({ onPick }) {
  const search = input('picker-search', '', 'Search title or lyrics');
  const error = errorLine();
  let token = 0;
  let closeDialog = () => {};

  const list = createListbox({
    label: 'Songs',
    rowHeight: 30,
    getLabel: (s) => s.title,
    renderRow(row, s) {
      const t = el('span', 'grow', s.title);
      t.lang = s.lang;
      row.append(t);
    },
    onActivate: (s) => pick(s),
  });

  async function run() {
    const mine = ++token;
    const hits = await api.searchSongs(search.value, null);
    if (mine !== token) return;
    list.setItems(hits);
  }
  async function pick(song) {
    if (!song) { error.textContent = 'Choose a song from the list.'; return; }
    try {
      await onPick(song);
      closeDialog();
    } catch (e) {
      error.textContent = String(e);
    }
  }
  search.addEventListener('input', () => { error.textContent = ''; run(); });
  search.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'Enter') {
      e.preventDefault();
      list.focus();
      if (list.selectedIndex < 0) list.select(0, { notify: false });
    }
  });

  closeDialog = openModal({
    title: 'Add song',
    build(body) {
      const box = el('div', 'picker-list');
      box.append(list.el);
      body.append(field('Find a song', 'picker-search', search), box, error);
      search.focus();
      run();
    },
    actions: [
      { label: 'Cancel', onClick: (close) => close() },
      { label: 'Add song', primary: true, onClick: () => pick(list.selectedItem) },
    ],
  });
}

// ---------- Add / edit a Bible passage ----------
export async function openBibleDialog({ versions, defaultTranslations, item = null, onSave }) {
  if (!versions.length) return openBibleDownloads(versions); // nothing to pick from yet
  const usable = defaultTranslations.filter((t) => versions.some((v) => v.id === t));
  let translations = item?.translations?.length ? item.translations : usable.length ? usable : [versions[0].id];
  let found = null; // { book, chapter, verse_start, verse_end, label, count }
  let checkToken = 0;
  let closeDialog = () => {};

  const reference = input('passage-ref', '', 'e.g. John 3:16-18, or John 3 for the whole chapter');
  const status = el('div', 'passage-status');
  const error = errorLine();

  const versionSelect = createVersionSelect({ versions, onChange: (list) => { translations = list; check(); } });
  versionSelect.setValue(translations);

  // Prefill when editing: "John 3:16-18" using the first version's book name.
  if (item) {
    const names = Object.fromEntries((await api.bibleBooks(translations[0])).map((b) => [b.usfm, b.name]));
    const verses = item.verse_start ? `:${item.verse_start}${item.verse_end && item.verse_end !== item.verse_start ? `-${item.verse_end}` : ''}` : '';
    reference.value = `${names[item.book] ?? item.book} ${item.chapter}${verses}`;
  }

  async function check() {
    const mine = ++checkToken;
    error.textContent = '';
    found = null;
    status.textContent = '';
    if (!reference.value.trim()) return;
    const ref = await api.parseReference(translations[0], reference.value);
    if (mine !== checkToken) return;
    if (!ref) { status.textContent = 'Not found. Try a book name and chapter, like John 3:16.'; return; }
    const end = ref.verse_end ?? ref.verse ?? null;
    const verses = await api.biblePassage(translations, ref.book, ref.chapter, ref.verse, end);
    if (mine !== checkToken) return;
    if (!verses.length) { status.textContent = 'That verse does not exist.'; return; }
    const last = verses[verses.length - 1];
    const label = verses.length > 1 ? `${verses[0].refs[0]}–${last.num}` : verses[0].refs[0];
    found = { book: ref.book, chapter: ref.chapter, verse_start: ref.verse ?? null, verse_end: ref.verse ? end : null, label };
    status.replaceChildren(el('strong', '', label), ` · ${verses.length} verse${verses.length > 1 ? 's' : ''}`);
  }

  async function save() {
    if (!found) { await check(); }
    if (!found) { error.textContent = 'Type a Bible reference first.'; reference.focus(); return; }
    try {
      await onSave({ kind: 'bible', translations, book: found.book, chapter: found.chapter, verse_start: found.verse_start, verse_end: found.verse_end });
      closeDialog();
    } catch (e) {
      error.textContent = String(e);
    }
  }
  reference.addEventListener('input', check);
  reference.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); save(); } });

  closeDialog = openModal({
    title: item ? 'Edit Bible passage' : 'Add Bible passage',
    build(body) {
      const versionField = el('div', 'field');
      versionField.append(el('label', '', 'Versions'), versionSelect.el);
      body.append(versionField, field('Reference', 'passage-ref', reference), status, error);
      reference.focus();
      if (item) check();
    },
    actions: [
      { label: 'Cancel', onClick: (close) => close() },
      { label: item ? 'Save' : 'Add passage', primary: true, onClick: save },
    ],
  });
}

// ---------- Add / edit a text slide ----------
export async function openTextDialog({ item = null, defaultLang = 'en', onSave }) {
  const existing = await api.songLanguages();
  let lang = item?.lang ?? defaultLang;
  const title = input('slide-title', item?.custom_title, 'Optional, shown in the run sheet');
  const body = textarea('text-slide', item?.body);
  body.id = 'slide-body';
  body.lang = lang;
  body.placeholder = 'Type the text to show, e.g. a welcome message or announcement.';
  const error = errorLine();
  let closeDialog = () => {};

  const langSelect = createLanguageSelect({ label: 'Language', value: lang, existing, onChange: (v) => { lang = v; body.lang = v; } });

  async function save() {
    error.textContent = '';
    if (!body.value.trim()) { error.textContent = 'Type the text for the slide.'; body.focus(); return; }
    try {
      await onSave({ kind: 'slide', title: title.value, lang, body: body.value });
      closeDialog();
    } catch (e) {
      error.textContent = String(e);
    }
  }

  closeDialog = openModal({
    title: item ? 'Edit text slide' : 'Add text slide',
    build(bodyEl) {
      const row = el('div', 'field-row two');
      const langField = el('div', 'field');
      langField.append(el('label', '', 'Language'), langSelect.el);
      row.append(field('Title', 'slide-title', title), langField);
      bodyEl.append(
        row,
        field('Text', 'slide-body', body),
        el('div', 'form-hint', 'A blank line starts a new slide. Start a slide with #Heading to give it a coloured label.'),
        error,
      );
      bodyEl.addEventListener('keydown', (e) => {
        if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); save(); }
      });
      body.focus();
    },
    actions: [
      { label: 'Cancel', onClick: (close) => close() },
      { label: item ? 'Save' : 'Add slide', primary: true, onClick: save },
    ],
  });
}

// ---------- Choose an event to add something to (used from the Songs and Bible tabs) ----------
// extra(bodyEl) may add more controls and returns a function giving their value.
// onChoose(eventId, eventName, extraValue) does the adding.
export async function openEventChooser({ store, title, extra = null, onChoose }) {
  const events = await api.listEvents();
  const error = errorLine();
  let closeDialog = () => {};
  let readExtra = () => null;

  const list = createListbox({
    label: 'Events',
    getLabel: (e) => e.name,
    renderRow(row, e) {
      row.append(el('span', 'grow', e.name), el('span', 'dim', `${e.items} item${e.items === 1 ? '' : 's'}`));
    },
    onActivate: (e) => choose(e),
  });

  async function choose(ev) {
    if (!ev) { error.textContent = 'Choose an event.'; return; }
    try {
      await onChoose(ev.id, ev.name, readExtra());
      setPref('lastEvent', ev.id);
      closeDialog();
    } catch (e) {
      error.textContent = String(e);
    }
  }

  closeDialog = openModal({
    title,
    build(body) {
      if (extra) readExtra = extra(body);
      const box = el('div', 'picker-list short');
      box.append(list.el);
      if (events.length) body.append(el('div', 'form-hint', 'Add to which event?'), box);
      else body.append(el('div', 'form-hint', 'There are no events yet. Create one to add this to.'));
      body.append(error);
      list.setItems(events);
      let last = null;
      last = Number(getPref('lastEvent'));
      const at = events.findIndex((e) => e.id === last);
      if (events.length) list.select(at >= 0 ? at : 0, { notify: false });
      list.focus();
    },
    actions: [
      { label: 'New event', left: true, onClick: () => openEventDialog({ store, onSaved: (id) => api.listEvents().then((all) => choose(all.find((e) => e.id === id))) }) },
      { label: 'Cancel', onClick: (close) => close() },
      { label: 'Add', primary: true, onClick: () => choose(list.selectedItem) },
    ],
  });
}

// ---------- Add / edit a clock ----------
export function openClockDialog({ item = null, onSave }) {
  let format = item?.clock_format ?? '24h';
  let seconds = item?.show_seconds ?? false;
  const title = input('clock-title', item?.custom_title, 'Optional, shown above the time');
  const error = errorLine();
  let closeDialog = () => {};

  const formatSelect = createSelect({ label: 'Time format', onChange: (v) => { format = v; } });
  formatSelect.setOptions([{ value: '24h', label: '24-hour (13:30)' }, { value: '12h', label: '12-hour (1:30 PM)' }]);
  formatSelect.setValue(format);
  const secondsSelect = createSelect({ label: 'Seconds', onChange: (v) => { seconds = v === 'show'; } });
  secondsSelect.setOptions([{ value: 'hide', label: 'Hide seconds' }, { value: 'show', label: 'Show seconds' }]);
  secondsSelect.setValue(seconds ? 'show' : 'hide');

  async function save() {
    try {
      await onSave({ kind: 'clock', title: title.value, clock_format: format, show_seconds: seconds });
      closeDialog();
    } catch (e) {
      error.textContent = String(e);
    }
  }

  closeDialog = openModal({
    title: item ? 'Edit clock' : 'Add clock',
    onEnter: save,
    build(body) {
      const row = el('div', 'field-row two');
      const f1 = el('div', 'field');
      f1.append(el('label', '', 'Format'), formatSelect.el);
      const f2 = el('div', 'field');
      f2.append(el('label', '', 'Seconds'), secondsSelect.el);
      row.append(f1, f2);
      body.append(field('Title (optional)', 'clock-title', title), row, error);
      title.focus();
    },
    actions: [
      { label: 'Cancel', onClick: (close) => close() },
      { label: item ? 'Save' : 'Add clock', primary: true, onClick: save },
    ],
  });
}

// ---------- Add / edit a timer ----------
export function openTimerDialog({ item = null, onSave }) {
  let mode = item?.timer_mode ?? 'down';
  const total = item?.duration_secs ?? 300;
  const title = input('timer-title', item?.custom_title, 'Optional, e.g. Service starts in');
  const minutes = input('timer-min', String(Math.floor(total / 60)));
  const secs = input('timer-sec', String(total % 60));
  const target = input('timer-at', item?.target_time ?? '', 'HH:MM, 24-hour, e.g. 10:30');
  for (const e of [minutes, secs]) { e.inputMode = 'numeric'; e.maxLength = 4; }
  const error = errorLine();
  let closeDialog = () => {};

  const durationRow = el('div', 'field-row two');
  durationRow.append(field('Minutes', 'timer-min', minutes), field('Seconds', 'timer-sec', secs));
  const targetField = field('Counts down to (today)', 'timer-at', target);
  const hint = el('div', 'form-hint');
  const syncMode = () => {
    durationRow.hidden = mode !== 'down';
    targetField.hidden = mode !== 'until';
    hint.textContent = {
      down: 'Start, pause and reset it from the Slides pane while it is live.',
      until: 'Runs by itself and keeps counting however you change slides. It stops at 00:00.',
      up: 'Starts at 0:00 when you press Start. Pause and reset from the Slides pane.',
    }[mode];
  };

  const modeSelect = createSelect({ label: 'Timer type', onChange: (v) => { mode = v; syncMode(); } });
  modeSelect.setOptions([
    { value: 'down', label: 'Countdown for a set time' },
    { value: 'until', label: 'Countdown to a clock time' },
    { value: 'up', label: 'Stopwatch (count up)' },
  ]);
  modeSelect.setValue(mode);

  async function save() {
    error.textContent = '';
    const payload = { kind: 'timer', title: title.value, timer_mode: mode };
    if (mode === 'down') {
      const m = Number(minutes.value || 0);
      const sc = Number(secs.value || 0);
      if (!Number.isInteger(m) || !Number.isInteger(sc) || m < 0 || sc < 0) { error.textContent = 'Use whole numbers for minutes and seconds.'; minutes.focus(); return; }
      payload.duration_secs = m * 60 + sc;
    } else if (mode === 'until') {
      payload.target_time = target.value.trim();
    }
    try {
      await onSave(payload);
      closeDialog();
    } catch (e) {
      error.textContent = String(e);
    }
  }

  closeDialog = openModal({
    onEnter: save,
    title: item ? 'Edit timer' : 'Add timer',
    build(body) {
      const typeField = el('div', 'field');
      typeField.append(el('label', '', 'Type'), modeSelect.el);
      body.append(typeField, durationRow, targetField, field('Title (optional)', 'timer-title', title), hint, error);
      syncMode();
      (mode === 'until' ? target : minutes).focus();
    },
    actions: [
      { label: 'Cancel', onClick: (close) => close() },
      { label: item ? 'Save' : 'Add timer', primary: true, onClick: save },
    ],
  });
}
