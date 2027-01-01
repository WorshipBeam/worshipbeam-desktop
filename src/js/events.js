import * as api from './api.js';
import { on } from './shortcuts.js';
import { createListbox } from './components/listbox.js';
import { createSelect } from './components/select.js';
import { el } from './components/form.js';
import { icon, grip } from './icons.js';
import { getPref, setPref } from './prefs.js';
import { showError } from './components/error-dialog.js';
import { openBackgroundPicker } from './background-picker.js';
import { describeBackground, coveredBackground, paintSwatch, toPayload } from './background.js';
import { loadMedia, itemFiles, filesBody } from './media.js';
import { createVersionSelect } from './bible-library.js';
import { createTransposeControl } from './components/transpose-control.js';
import { songOptions, getTranspose, keyChoices, keyLine } from './transpose.js';
import { toggleAudio, stopAudio, startAudio, audioPlayingId, onPlayback, playingMediaIds, setPlaybackOrigin, onVideoEnded, onAudioEnded, restartVideo, pauseNowPlaying, lengthOf } from './media-player.js';
import { createSectionPanel } from './section-panel.js';
import { renderMediaGridCard } from './media-card.js';
import { openCameraItemDialog, cameraOf } from './camera-item-dialog.js';
import { openMediaItemDialog } from './media-item-dialog.js';
import { resolveTheme, designRef } from './theme.js';
import { openDesignPicker } from './design-picker.js';
import { remoteDisplay, remoteText, remoteChords, clip } from './columns.js';
import { verseId } from './verse-highlight.js';
import { partAt } from './verse-split.js';
import { fromSongSlide, renderSlideRow, slidesHaveChords, stanzaMarks } from './slide-view.js';
import { followLive, createChangedBanner } from './live-slide.js';
import { renderSlideCard, cardable, slidesAsGrid, onSlideView } from './slide-cards.js';
import { renameInList } from './components/inline-rename.js';
import { attachContextMenu } from './components/context-menu.js';
import { openEventDialog, openNameDialog, today, confirmDeleteEvent, openSongPicker, openBibleDialog, openTextDialog, openClockDialog, openTimerDialog } from './event-dialogs.js';
import { createTabs } from './components/tabs.js';
import { openRunSheetExport } from './run-sheet-export.js';
import { openSectionColorDialog, sectionColorVar } from './section-color.js';

const KIND_TAG = { song: ['Song', 'verse'], bible: ['Bible', 'bridge'], slide: ['Text', 'chorus'], clock: ['Clock', 'ends'], timer: ['Timer', 'ends'], image: ['Image', 'verse'], video: ['Video', 'bridge'], audio: ['Audio', 'ends'], camera: ['Live', 'bridge'], design: ['Slide', 'chorus'], section: ['Section', 'custom'] };

// Events tab: events list, the selected event's run sheet, and the slides of the selected run-sheet item.
// Presenting steps through the slides of an item and then on to the next item.
// editSong(songId, onChanged) opens the song editor (lyrics, chords, tags) and calls onChanged after a save or delete.
export function createEventsView({ store, setLive, versions, defaultTranslations, editSong, verseFit = null, shownColumns }) {
  const $ = (id) => document.getElementById(id);
  const langOfVersion = (t) => versions.find((v) => v.id === t)?.lang ?? '';

  let events = [];
  let event = null;       // selected event row
  let items = [];         // run sheet of the selected event
  let shown = -1;         // index of the item whose slides are in the slides list
  let slides = [];        // normalized slides of `shown`
  let wanted = null; // { eventId, itemId } to open on the next activate (see wantItem)
  const cache = new Map(); // item id -> slides, cleared whenever the run sheet reloads
  const songMeta = new Map(); // item id -> { id, key, original_key } of the song, for the key control
  let loadToken = 0;
  let loaded = false; // the events have been read at least once (the tab may not have been opened yet)
  // Sections group the items below them (up to the next section). A collapsed one hides them; that is only how the list
  // is drawn, so stepping through the service still goes through them.
  const collapsed = new Set(JSON.parse(getPref('collapsedSections', '[]')));
  let hidden = new Set(); // ids of the items inside collapsed sections
  // The display settings an item uses of its own: the event's, with the item's own on top (null when there are none).
  const displayOfItem = (it) => {
    const merged = { ...(event?.display ?? {}), ...(it?.display ?? {}) };
    return Object.keys(merged).length ? merged : null;
  };
  let auto = null; // the section that is playing its items: { sectionId, steps: [{ itemId, slide }], pos, timer, paused, ends, remaining, startedAt, driving }
  const remoteListeners = new Set();
  const itemsChanged = () => remoteListeners.forEach((f) => f());

  // ----- lists -----
  const eventsList = createListbox({
    label: 'Events',
    rowHeight: 30,
    getLabel: (e) => e.name,
    renderRow(row, e) {
      row.append(el('span', 'grow', e.name));
      row.append(el('span', 'dim', `${e.items}`));
    },
    onSelect: (e) => openEvent(e.id),
    onActivate: () => runList.focus(),
  });
  $('events-list-body').append(eventsList.el);

  const runList = createListbox({
    label: 'Run sheet',
    isHidden: (it) => hidden.has(it.id),
    renderRow(row, it, i) {
      const [text, kind] = KIND_TAG[it.kind];
      row.classList.add('run-item');
      row.classList.toggle('missing', it.missing);
      if (items.length > 1) row.append(grip()); // with one item there is nothing to reorder
      const color = sectionColorVar(items[sectionIndexOf(i)]?.section?.color); // the color of the section the item sits in
      if (color) {
        row.classList.add('has-section');
        row.style.setProperty('--section', color);
      }
      if (it.kind === 'section') {
        row.classList.add('run-section');
        const open = !collapsed.has(it.id);
        const chev = el('span', 'section-chev');
        chev.append(icon(open ? 'chevron-down' : 'chevron-right', 14));
        chev.title = open ? 'Collapse' : 'Expand';
        chev.addEventListener('click', (e) => { e.stopPropagation(); runList.focus(); toggleSection(it); });
        const name = el('span', 'grow', it.title);
        const n = sectionEnd(i) - i - 1;
        row.append(name);
        if (it.section?.auto) row.append(autoButton(it));
        row.append(el('span', 'section-count', String(n)), chev);
        return;
      }
      row.append(el('span', `tag tag-${kind}`, text));
      const title = el('span', 'grow', it.title);
      if (it.lang) title.lang = it.lang;
      row.append(title);
      if (it.kind === 'audio' || it.kind === 'video') {
        const mark = el('span', 'playing-mark');
        mark.title = it.kind === 'audio' ? 'Playing' : 'Playing on the output';
        mark.append(icon(it.kind === 'audio' ? 'volume-2' : 'play', 14));
        row.append(mark);
      }
      // Background chip: what shows behind the item. Solid where the item sets its own background, faded where it
      // inherits one or its theme's own background covers it.
      const { display, media } = store.get();
      const covered = coveredFor(it);
      const d = covered ?? describeBackground(it.eff, display, media);
      const chip = el('span', covered || it.bg.mode === 'inherit' ? 'bg-chip inherited' : 'bg-chip');
      paintSwatch(chip, d);
      chip.title = `Background: ${d.label}${!covered && it.bg.mode === 'inherit' ? ' (same as above)' : ''}`;
      row.append(chip);
    },
    onSelect: (_, i) => showItem(i),
    onActivate: (it) => { if (it.kind === 'section') toggleSection(it); else if (slidesList.length) slidesList.focus(); },
    onReorder: (from, to) => (items[from].kind === 'section' ? moveSectionTo(from, to) : moveItemTo(items[from], to)), // drag and drop in the run sheet
  });
  $('runsheet-body').append(runList.el);

  // Right-click (or the Menu key) on a run-sheet item. The actions work on the item that was clicked; the item that is open
  // stays open (Go live has to open it, to have slides to show).
  attachContextMenu(runList, {
    select: false,
    build: (it, i) => (it.kind === 'section'
      ? [
        { label: collapsed.has(it.id) ? 'Expand' : 'Collapse', onClick: () => toggleSection(it) },
        { label: 'Rename', keys: 'F2', onClick: () => renameSection(it) },
        { label: 'Color…', onClick: () => colorSection(it) },
        ...(it.section?.auto ? [{ label: auto?.sectionId === it.id ? 'Stop playing' : 'Play the items', onClick: () => (auto?.sectionId === it.id ? stopAuto() : startAuto(items.indexOf(it))) }] : []),
        'separator',
        { label: 'Add section above', onClick: () => addSection(i) },
        'separator',
        { label: 'Move up', keys: 'Alt+Up', disabled: i === 0, onClick: () => moveItem(-1, it) },
        { label: 'Move down', keys: 'Alt+Down', disabled: sectionEnd(i) >= items.length, onClick: () => moveItem(1, it) },
        'separator',
        { label: 'Remove section', keys: 'Delete', onClick: () => removeItem(it) },
      ]
      : [
        { label: 'Go live', disabled: it.missing, onClick: async () => { await showItem(i); goLive(0); } },
        { label: it.kind === 'song' ? 'Edit lyrics…' : 'Edit…', disabled: it.missing, onClick: () => editItem(it) },
        ...(it.kind === 'song' ? [{ label: 'Change song…', onClick: () => changeSong(it) }] : []),
        'separator',
        { label: 'Add section above', onClick: () => addSection(i) },
        'separator',
        { label: 'Move up', keys: 'Alt+Up', disabled: i === 0, onClick: () => moveItem(-1, it) },
        { label: 'Move down', keys: 'Alt+Down', disabled: i === items.length - 1, onClick: () => moveItem(1, it) },
        'separator',
        { label: 'Remove', keys: 'Delete', onClick: () => removeItem(it) },
      ]),
  });
  runList.el.addEventListener('keydown', (ev) => {
    const it = selectedItem();
    if (ev.key === 'F2' && it?.kind === 'section' && !ev.shiftKey && !ev.metaKey && !ev.ctrlKey && !ev.altKey) { ev.preventDefault(); renameSection(it); }
  });

  const slidesList = createListbox({
    label: 'Slides of this item',
    pageKeys: false,
    renderRow(row, slide, i) {
      const { display: general, showChords } = store.get();
      const own = displayOfItem(items[shown]);
      const display = own ? { ...general, ...own } : general; // the event's and the item's own display settings replace the general ones
      slide.start = () => goLive(i); // a video player starts its video by taking the item live
      slide.setRepeat = (value) => saveMedia(slide.item, { repeat: value });
      slide.setFit = (fit) => saveFileFit(slide, fit);
      slide.origin = { eventId: event?.id, itemId: slide.item?.id };
      const item = items[shown];
      const n = slides[0]?.blank ? i - 1 : i; // the blank slide is not counted, so the first lyric slide is still 1
      const mark = stanzaMarks(slides)[i];
      if (slide.design) row.classList.add('single-card'); // one preview, not stretched across the row
      if (slidesAsGrid() && (slide.media || slide.audio)) renderMediaGridCard(row, slide, n, { store });
      else if ((slide.design || slidesAsGrid()) && cardable(slide)) renderSlideCard(row, slide, n, { store, overrides: () => displayOfItem(item), themeId: themeOf(item, i), bg: item?.eff ?? null, first: i === 0, title: item?.title, eventName: event?.name, eventDate: event?.date, songKey: item?.kind === 'song' ? songMeta.get(item.id)?.line : null, mark });
      else renderSlideRow(row, slide, n, display, showChords, mark, store.get().highlights);
    },
    onPick: (_, i) => { if (store.get().autoLive && !slides[i]?.audio) goLive(i); }, // audio never starts by itself
    onActivate: (_, i) => goLive(i),
  });
  $('ev-slides-body').append(slidesList.el);
  slidesList.setGrid(slidesAsGrid());
  onSlideView((on) => { slidesList.setGrid(on); slidesList.setItems(slides, { keepSelection: true }); refreshMarks(); });

  // ----- events and templates -----
  // Templates are run sheets kept to start new events from. They have their own tab and are edited like events.
  let showingTemplates = false;
  const listTabs = createTabs({
    label: 'Events or templates',
    tabs: [{ id: 'events', label: 'Events' }, { id: 'templates', label: 'Templates' }],
    onChange: (id) => { showingTemplates = id === 'templates'; loadEvents(null); },
  });
  $('events-tabs-slot').append(listTabs.el);
  function showList(templates) { // switch to a list without reloading it twice
    showingTemplates = templates;
    listTabs.select(templates ? 'templates' : 'events', { notify: false });
  }

  // ----- loading -----
  async function loadEvents(selectId = event?.id, keep = null) {
    await saveNotes(); // so the fresh list below already has the note that was just typed
    loaded = true;
    events = await api.listEvents(showingTemplates);
    eventsList.setItems(events);
    $('events-count').textContent = events.length ? String(events.length) : '';
    $('events-empty').hidden = events.length > 0;
    $('events-empty').textContent = showingTemplates
      ? 'No templates yet. Open an event, choose Edit event and then Save as template.'
      : 'No events yet. Create one to plan your service.';
    $('btn-event-new').hidden = showingTemplates;
    $('btn-template-use').hidden = !showingTemplates;
    const i = events.findIndex((e) => e.id === selectId);
    const pick = i >= 0 ? i : events.length ? 0 : -1;
    if (pick >= 0) {
      eventsList.select(pick, { notify: false });
      await openEvent(events[pick].id, keep);
    } else {
      event = null;
      syncNotes();
      await loadItems();
    }
  }

  // `keep` ({ itemId, slide }) puts the selection back on the same run-sheet item and slide after a reload.
  async function openEvent(id, keep = null) {
    await saveNotes(); // the note of the event being left
    event = events.find((e) => e.id === id) ?? null;
    syncNotes();
    await loadItems(keep?.itemId ?? null, keep?.slide ?? 0, keep?.quiet ?? false);
  }

  // ----- the event's note: a collapsible box under the run sheet, saved as you type -----
  const notesToggle = $('btn-notes-toggle');
  const notesText = $('event-notes-text');
  let notesOpen = getPref('eventNotesOpen') === '1';
  let notesTimer = null;
  let notesDirty = false;
  const notesDrafts = new Map(); // event id -> text that could not be saved, kept so it is not lost

  function syncNotes() {
    notesToggle.disabled = !event;
    const draft = event ? notesDrafts.get(event.id) : undefined;
    notesText.value = draft ?? event?.notes ?? '';
    notesText.disabled = !event;
    notesDirty = draft !== undefined;
    clearTimeout(notesTimer);
    drawNotes();
  }
  function drawNotes() {
    const open = notesOpen && !!event;
    notesToggle.setAttribute('aria-expanded', String(open));
    notesToggle.querySelector('#notes-toggle-icon').replaceChildren(icon(open ? 'chevron-down' : 'chevron-right', 12));
    notesText.hidden = !open;
    $('notes-dot').hidden = open || !(event?.notes ?? '').trim();
  }
  async function saveNotes() {
    clearTimeout(notesTimer);
    if (!notesDirty || !event) return;
    notesDirty = false;
    const target = event;
    const value = notesText.value;
    try {
      await api.setEventNotes(target.id, value);
      target.notes = value.trimEnd();
      notesDrafts.delete(target.id);
    } catch (e) {
      notesDrafts.set(target.id, value); // shown again when this event is opened, and saved again on the next try
      showError(e);
    }
    if (target === event) drawNotes();
  }
  notesToggle.addEventListener('click', () => {
    notesOpen = !notesOpen;
    setPref('eventNotesOpen', notesOpen ? '1' : '0');
    drawNotes();
    if (notesOpen) notesText.focus();
  });
  notesText.addEventListener('input', () => {
    notesDirty = true;
    clearTimeout(notesTimer);
    notesTimer = setTimeout(saveNotes, 600); // one save after typing pauses
  });
  notesText.addEventListener('blur', saveNotes);
  document.addEventListener('visibilitychange', () => { if (document.hidden) saveNotes(); }); // the window is being hidden or closed

  // `quiet` (coming back to this tab): when the run sheet and the selected item's slides are as they were, the lists
  // stay as drawn instead of being rebuilt, which with slide previews is the slow part.
  async function loadItems(selectItemId = null, slide = 0, quiet = false) {
    const token = ++loadToken;
    cache.clear();
    const fresh = event ? await api.listEventItems(event.id) : [];
    if (token !== loadToken) return;
    $('runsheet-title').textContent = event ? event.name : 'Run sheet';
    if (quiet && selectItemId != null && shown >= 0 && items[shown]?.id === selectItemId && JSON.stringify(fresh) === JSON.stringify(items)) {
      const list = await resolve(items[shown]); // the song or passage itself may have been edited meanwhile
      if (token !== loadToken) return;
      if (JSON.stringify(list) === JSON.stringify(slides)) {
        cache.set(items[shown].id, slides);
        refreshMarks(); // what is live may have changed while the tab was away
        syncButtons();
        itemsChanged();
        return;
      }
    }
    items = fresh;
    if (auto && !items.some((x) => x.id === auto.sectionId)) { clearWait(auto); auto = null; }
    computeHidden();
    $('runsheet-empty').hidden = !event || items.length > 0;
    $('runsheet-empty-text').textContent = event ? 'This run sheet is empty. Use Add to put songs, Bible passages, text slides, images, videos or audio in it.' : '';
    runList.setItems(items);
    syncButtons();
    refreshMarks();
    refreshLiveBackground();
    refreshLiveDisplay();
    const i = selectItemId == null ? (items.length ? 0 : -1) : items.findIndex((it) => it.id === selectItemId);
    if (i >= 0) {
      runList.select(i, { notify: false });
      await showItem(i);
      const isLive = store.get().live?.key?.toString().startsWith(`${items[i].id}:`); // the live slide is already highlighted
      if (slide > 0 && !isLive && token === loadToken && slides[slide]) slidesList.select(slide, { notify: false });
    } else {
      shown = -1;
      slides = [];
      slidesList.setItems([]);
      slidesList.el.hidden = false; // nothing is open: the section settings of an item that was open go away
      sectionPanel.el.hidden = true;
      $('btn-chords-ev').hidden = true;
      $('ev-slides-title').textContent = 'Slides';
    }
    itemsChanged();
  }

  async function slidesFor(i) {
    const item = items[i];
    if (cache.has(item.id)) return cache.get(item.id);
    const age = splits;
    const list = await resolve(item);
    if (age === splits) cache.set(item.id, list); // unless the way verses are split changed meanwhile
    return list;
  }

  // ----- clock and timer items -----
  // Running state lives here (per item, in memory); widgets carry absolute timestamps so every window agrees.
  const timers = new Map();
  const timerState = (item) => {
    if (!timers.has(item.id)) timers.set(item.id, { running: false, endsAt: null, startedAt: null, remainingMs: (item.duration_secs ?? 0) * 1000, elapsedMs: 0 });
    return timers.get(item.id);
  };
  const widgetOf = (item) =>
    item.kind === 'clock'
      ? { type: 'clock', format: item.clock_format, seconds: item.show_seconds, title: item.custom_title ?? '' }
      : { type: 'timer', mode: item.timer_mode, target: item.target_time, title: item.custom_title ?? '', ...timerState(item) };

  function describe(item) {
    if (item.kind === 'clock') return `Shows the current time (${item.clock_format === '12h' ? '12-hour' : '24-hour'}${item.show_seconds ? ', with seconds' : ''}).`;
    if (item.timer_mode === 'down') return `Counts down from ${item.subtitle.split('Countdown ')[1]}. Use Start in this pane's header.`;
    if (item.timer_mode === 'until') return `Counts down to ${item.target_time} today, by itself.`;
    return 'Stopwatch: counts up from 0:00 when you press Start.';
  }

  // Turns a run-sheet item into the slides to show.
  async function resolve(item) {
    if (item.kind === 'section') return []; // a heading has no slides
    if (item.kind === 'clock' || item.kind === 'timer') {
      const [text] = KIND_TAG[item.kind];
      return [{ tag: { text, kind: 'ends' }, key: null, lang: 'en', song: null, columns: [], item, summary: describe(item) }];
    }
    if (item.kind === 'camera') {
      const [text, kind] = KIND_TAG.camera;
      return [{ tag: { text, kind }, key: null, lang: 'en', song: null, columns: [], item, summary: `Live video: ${cameraOf(item)?.label ?? 'no source'}` }];
    }
    if (item.kind === 'image' || item.kind === 'video' || item.kind === 'audio') {
      if (item.missing) return [];
      const [text, kind] = KIND_TAG[item.kind];
      const files = itemFiles(item);
      // One slide for each file; with several, the tag counts them (Image 1, Image 2 ...).
      return files.map((file, n) => {
        const media = store.get().media[file.id];
        const base = { tag: { text: files.length > 1 ? `${text} ${n + 1}` : text, kind }, key: null, lang: 'en', song: null, columns: [], item, file, fileIndex: n };
        if (!media || media.missing) return { ...base, summary: 'This file is not in the library any more.' };
        return item.kind === 'audio' ? { ...base, audio: media } : { ...base, media };
      });
    }
    if (item.kind === 'song') {
      if (item.missing) return [];
      const song = await api.getSong(item.song_id, songOptions(store, item.song_id, item.theme_eff ?? null, item.display?.maxLines ?? event?.display?.maxLines ?? null));
      songMeta.set(item.id, { id: song.id, key: song.key, original_key: song.original_key, line: keyLine(song) });
      const list = song.slides.map((s) => fromSongSlide(s, song.lang));
      return store.get().display.blankBeforeSong === 'yes' ? [blankSlide(song.lang), ...list] : list;
    }
    if (item.kind === 'design') {
      const base = { tag: { text: 'Slide', kind: 'chorus' }, key: null, lang: 'en', song: null, columns: [], item };
      if (item.missing) return [{ ...base, summary: 'This slide was deleted from the Designs tab.' }];
      const count = store.get().designs[item.design_id]?.slides.length ?? 1;
      return Array.from({ length: count }, () => ({ ...base, design: true }));
    }
    if (item.kind === 'slide') {
      const parsed = await api.previewSlides(item.body);
      return parsed.map((s) => fromSongSlide(s, item.lang || 'en'));
    }
    const verses = await api.biblePassage(item.translations, item.book, item.chapter, item.verse_start, item.verse_end, store.get().display.bookRef);
    const langs = item.translations.map(langOfVersion);
    // A long verse becomes a slide for each of its parts (see verse-split.js), measured with the item's theme and settings.
    const context = { kind: 'event', theme: item.theme_eff ?? null, display: displayOfItem(item) };
    const slidesOfVerses = [];
    let busySince = performance.now();
    for (const v of verses) {
      const columns = v.texts.map((text, k) => ({ text, lang: langs[k], ref: v.refs[k], verse: verseId(item.book, item.chapter, v.num), version: versions.find((x) => x.id === item.translations[k])?.abbr ?? item.translations[k], translit: null })).filter((c) => c.text);
      const parts = verseFit ? verseFit.split(columns, context) : [columns];
      parts.forEach((cols, k) => slidesOfVerses.push({ tag: null, verse: v.num, ...(parts.length > 1 ? { part: k + 1, parts: parts.length } : {}), key: null, lang: langs[0], song: null, columns: cols, source: { id: item.id, columns, context } }));
      // Measuring a long passage takes a while: let the window take input in between.
      if (performance.now() - busySince > 40) {
        await new Promise((done) => setTimeout(done));
        busySince = performance.now();
      }
    }
    return slidesOfVerses;
  }

  // A slide with nothing on it: the screen shows only the background, so the next slide appears out of a clean gap.
  const blankSlide = (lang) => ({ tag: { text: 'Blank', kind: 'custom' }, key: null, lang, song: null, columns: [], blank: true, summary: 'Nothing on the screen, only the background.' });

  let showing = 0; // only the item asked for last is shown, however long each one takes
  async function showItem(i) {
    if (i < 0 || i >= items.length) return;
    reveal(i);
    const mine = ++showing;
    const list = await slidesFor(i);
    if (mine !== showing) return;
    shown = i;
    slides = list;
    runList.select(i, { notify: false });
    $('ev-slides-title').textContent = items[i].title;
    $('ev-slides-title').lang = items[i].lang ?? '';
    slidesList.setItems(slides);
    if (slides.length) slidesList.select(0, { notify: false });
    const isSection = items[i].kind === 'section'; // a section has no slides: its settings take their place
    slidesList.el.hidden = isSection;
    sectionPanel.el.hidden = !isSection;
    if (isSection) sectionPanel.show(items[i]);
    followLiveSong();
    followLiveVerse();
    refreshMarks();
    syncButtons();
    syncTimerButtons();
    syncVersions();
    $('btn-chords-ev').hidden = !slidesHaveChords(slides); // only useful when the slides have chords
    songKey.show(items[i].kind === 'song' ? songMeta.get(items[i].id) ?? null : null, slidesHaveChords(slides));
    itemsChanged();
  }

  // The theme an item is drawn with: a designed slide is its own theme, written "d" and its id (see theme.js). A design
  // has a slide for each of its slides, so the slide's place picks which.
  const themeOf = (item, slideIndex = 0) => (item?.kind === 'design' ? designRef(item.design_id, slideIndex) : item?.theme_eff ?? null);

  // What an item puts behind (or instead of) its text: an image or video item fills the screen with its file.
  // A picture or video item with several files puts the one of the slide that is live behind the screen.
  const FIT_MODES = { fit: 'contain', fill: 'cover', stretch: 'stretch' };
  const bgOf = (item, slideIndex = 0) => item.kind === 'camera'
    ? { mode: 'camera', color: item.body, dim: 0, fit: 'contain', own: true }
    : (item.kind === 'image' || item.kind === 'video') && !item.missing
    ? (() => {
      const files = itemFiles(item);
      const file = files[Math.min(slideIndex, files.length - 1)] ?? { id: item.media_id, fit: null };
      return { mode: 'media', color: null, media_id: file.id, dim: 0, fit: FIT_MODES[file.fit ?? item.media_fit ?? 'fit'] ?? 'contain', once: item.kind === 'video', autoplay: true, loop: item.repeat, own: true };
    })()
    : item.eff ?? null;

  // What the Background button and the run-sheet square show when a theme's own background covers the item's, else null.
  // A picture, video or live video item is its own background, which a theme never covers. A design that was deleted
  // has no background of its own to speak of.
  const coveredFor = (item) => (bgOf(item)?.own || (item.kind === 'design' && item.missing)
    ? null
    : coveredBackground(resolveTheme(themeOf(item), store), item.kind === 'design'));

  // The live slide keeps the background of its item, which can change when the run sheet is edited.
  function refreshLiveBackground() {
    const { live } = store.get();
    if (live?.kind !== 'event') return;
    const it = items.find((x) => live.key.startsWith(`${x.id}:`));
    const changed = JSON.stringify(live.bg ?? null) !== JSON.stringify(it ? bgOf(it, live.index) : null)
      || (live.transition ?? null) !== (it?.transition ?? null)
      || (live.theme ?? null) !== (it ? themeOf(it, live.index) : null);
    if (it && changed) setLive({ ...live, bg: bgOf(it, live.index), transition: it.transition ?? null, theme: themeOf(it, live.index) });
  }

  // The live item's own display settings can change when the run sheet is edited.
  function refreshLiveDisplay() {
    const { live } = store.get();
    if (live?.kind !== 'event') return;
    const it = items.find((x) => live.key.startsWith(`${x.id}:`));
    if (it && JSON.stringify(live.display ?? null) !== JSON.stringify(displayOfItem(it))) setLive({ ...live, display: displayOfItem(it) });
  }

  // The text of the next slide, for stage screens: in this item, else the first slide of the next item.
  const nextLinesOf = (slide) => {
    const col = slide?.columns?.[0];
    return col?.text ? { lines: col.text.split('\n').filter(Boolean).map((text) => ({ text, lang: col.lang })) } : null;
  };
  // Returns undefined while the next item's slides are still being loaded (then fills it in).
  function nextAfter(slideIndex) {
    if (slides[slideIndex + 1]) return nextLinesOf(slides[slideIndex + 1]);
    const following = items[shown + 1];
    if (!following) return null;
    if (cache.has(following.id)) return nextLinesOf(cache.get(following.id).find((s) => !s.blank));
    const forKey = liveKey(shown, slideIndex);
    slidesFor(shown + 1).then((list) => {
      const cur = store.get().live;
      if (cur?.kind === 'event' && cur.key === forKey) setLive({ ...cur, next: nextLinesOf(list.find((s) => !s.blank)) });
    });
    return undefined;
  }

  // The settings of an audio, video or image item (repeat, auto play, fit) are saved as they change; the card itself
  // already shows the new value.
  async function saveMedia(item, patch) {
    if (!item) return;
    Object.assign(item, patch);
    const { id, kind, media_id: mediaId, custom_title: title, autoplay, repeat, media_fit: mediaFit, body } = item;
    try {
      await api.updateEventItem(id, { kind, media_id: mediaId, title, autoplay, repeat, media_fit: mediaFit, body });
      if ('media_fit' in patch || 'body' in patch) refreshLiveBackground(); // the output follows when this item is on it
    } catch {
      await loadItems(id); // it could not be saved: show what is really stored
    }
  }

  // How one picture or video of an item fills the screen: the item's own fit when it holds a single file, else the file's own.
  function saveFileFit(slide, fit) {
    const item = slide.item;
    const files = itemFiles(item);
    if (files.length < 2) { // one file: the item's own fit, and no leftover fit of the file's own that would override it
      files.forEach((f) => { f.fit = null; });
      return saveMedia(item, { media_fit: fit, body: filesBody(files) });
    }
    files[slide.fileIndex].fit = fit;
    slide.file.fit = fit;
    return saveMedia(item, { body: filesBody(files) });
  }

  // The key of a song item (and how long stanzas are split) changes what its slides look like.
  const songKey = createTransposeControl({ onChange: () => refreshSlides() });
  $('transpose-slot-ev').append(songKey.el);
  let splits = 0; // counts the times the slides became outdated
  async function refreshSlides() {
    splits++;
    cache.clear();
    if (shown >= 0) await showItem(shown);
  }

  // The slide of `list` that carries on from what is live: the same verse, at the words on the screen. -1 when none does.
  function verseSlideAt(list, live) {
    const verse = live.columns[0]?.verse;
    const places = list.map((s, n) => (verse && s.columns[0]?.verse === verse ? n : -1)).filter((n) => n >= 0);
    return places.length ? places[partAt(places.map((n) => list[n].columns), shownColumns(live)[0])] : -1;
  }

  // The shown passage was made again (split another way, or with other versions): the live verse moves to its new slide.
  function followLiveVerse() {
    const { live } = store.get();
    const it = items[shown];
    if (it?.kind !== 'bible' || live?.kind !== 'event' || !live.key.startsWith(`${it.id}:`)) return;
    const n = verseSlideAt(slides, live);
    if (n < 0) return;
    const next = slideLive(n);
    if (JSON.stringify(next) !== JSON.stringify(live)) store.set({ live: next }); // not setLive: a blank stays
    slidesList.select(n, { notify: false });
  }

  // What the live verse was made from, so it can be split again while its event is not open.
  let liveSource = null; // { id (of its item), columns (every version, whole), context }

  // The way long verses are split may have changed: the slides of Bible passages are made again. The selected slide stays
  // at its verse, and the live one at the words it showed.
  async function refreshVerses() {
    const age = ++splits; // only the latest of several changes in a row is applied
    for (const it of items) if (it.kind === 'bible') cache.delete(it.id);
    if (items[shown]?.kind === 'bible') {
      const at = slides[slidesList.selectedIndex];
      const { live } = store.get();
      const onLive = live?.kind === 'event' && live.key === liveKey(shown, slidesList.selectedIndex);
      await showItem(shown);
      if (age !== splits) return;
      const same = slides.findIndex((s) => s.verse === at?.verse && (s.part ?? 1) === (at?.part ?? 1));
      const sameVerse = slides.findIndex((s) => s.verse === at?.verse);
      if (!onLive && sameVerse >= 0) slidesList.select(same >= 0 ? same : sameVerse, { notify: false });
    }
    const { live } = store.get();
    if (live?.kind !== 'event') return;
    const i = items.findIndex((it) => live.key.startsWith(`${it.id}:`));
    if (i < 0) return resplitAway(live);
    if (i === shown || items[i].kind !== 'bible') return; // the shown one was moved by followLiveVerse
    const list = await slidesFor(i);
    const index = verseSlideAt(list, live);
    if (index < 0) return;
    const slide = list[index];
    const after = list[index + 1] ?? (items[i + 1] ? (await slidesFor(i + 1)).find((s) => !s.blank) : null);
    if (age !== splits || store.get().live !== live) return; // something else went live meanwhile
    store.set({ live: {
      ...live,
      key: liveKey(i, index),
      index,
      columns: slide.columns,
      part: slide.parts > 1 ? slide.part : undefined,
      parts: slide.parts > 1 ? slide.parts : undefined,
      next: nextLinesOf(after),
    } });
    refreshMarks();
  }

  // A live verse whose event is not open: only its words and part change. Its slide is found again when the event is opened.
  function resplitAway(live) {
    const source = liveSource;
    if (!source || !live.key.startsWith(`${source.id}:`) || source.columns[0]?.verse !== live.columns[0]?.verse) return;
    const parts = verseFit.split(source.columns, source.context);
    const k = partAt(parts, shownColumns(live)[0]);
    store.set({ live: {
      ...live,
      columns: parts[k],
      part: parts.length > 1 ? k + 1 : undefined,
      parts: parts.length > 1 ? parts.length : undefined,
      next: parts[k + 1] ? nextLinesOf({ columns: parts[k + 1] }) : live.next,
    } });
  }

  // ----- going live -----
  const liveKey = (itemIndex, slideIndex) => `${items[itemIndex].id}:${slideIndex}`;

  // The background change of the section an item sits in (it is used while one of its items is on the screen).
  const sectionFx = (i) => {
    const section = items[sectionIndexOf(i)]?.section;
    return section?.bgfx ? { name: section.bgfx, ms: section.bgfx_ms ?? null } : null;
  };

  function goLive(slideIndex) {
    if (shown < 0 || slideIndex < 0 || slideIndex >= slides.length) return;
    slidesList.select(slideIndex, { notify: false });
    const slide = slides[slideIndex];
    if (auto && !auto.driving) {
      // The operator moved on by hand: inside the section the timing carries on from here, anywhere else it stops.
      const at = auto.steps.findIndex((x) => x.itemId === items[shown]?.id && x.slide === slideIndex);
      if (at < 0) stopAuto();
      else { clearWait(auto); auto.pos = at; auto.paused = false; armWait(auto); refreshAutoUI(); }
    }
    if (slide.item?.kind === 'video') setPlaybackOrigin('video', { eventId: event.id, itemId: slide.item.id, mediaId: slide.media?.id ?? slide.item.media_id }); // the top bar leads back here
    if (slide.audio) { (auto?.driving ? startAudio : toggleAudio)(slide.audio, !!slide.item?.repeat, { eventId: event.id, itemId: slide.item.id }); return; } // audio plays here only, the output screens are not touched
    setLive(slideLive(slideIndex));
  }

  // The shown song was loaded again: if it is live, the screen is left as it is.
  function followLiveSong() {
    const { live } = store.get();
    const it = items[shown];
    if (it?.kind !== 'song' || live?.kind !== 'event' || !live.key.startsWith(`${it.id}:`)) return;
    const next = followLive(live, slides.length, slideLive);
    if (JSON.stringify(next) !== JSON.stringify(live)) store.set({ live: next }); // not setLive: a blank stays
    if (slides.length) slidesList.select(Math.min(next.index, slides.length - 1), { notify: false });
  }

  function slideLive(slideIndex) {
    const slide = slides[slideIndex];
    const key = liveKey(shown, slideIndex);
    if (slide.source) liveSource = slide.source;
    const upNext = nextAfter(slideIndex);
    return {
      kind: 'event',
      key,
      index: slideIndex,
      columns: slide.columns,
      ...(slide.parts > 1 ? { part: slide.part, parts: slide.parts } : {}),
      chords: items[shown].kind === 'song' && slide.song ? slide.song.lines.map((l) => l.segments) : null,
      title: items[shown].title,
      eventName: event?.name ?? '',
      eventDate: event?.date ?? '',
      next: upNext === undefined ? null : upNext,
      bg: bgOf(items[shown], slideIndex),
      bgfx: sectionFx(shown),
      display: displayOfItem(items[shown]),
      transition: items[shown].transition ?? null,
      theme: themeOf(items[shown], slideIndex),
      songKey: items[shown].kind === 'song' ? songMeta.get(items[shown].id)?.line ?? null : null,
      ...(slide.item && (slide.item.kind === 'clock' || slide.item.kind === 'timer') ? { widget: widgetOf(slide.item) } : {}),
    };
  }

  // ----- Bible versions for the shown item (Slides pane header, max 2) -----
  const versionSel = createVersionSelect({ versions, onChange: (list) => changeVersions(list), live: true });
  $('ev-versions-slot').append(versionSel.el);

  function syncVersions() {
    const it = items[shown];
    const isBible = it?.kind === 'bible';
    $('ev-versions-slot').hidden = !isBible;
    if (isBible) versionSel.setValue(it.translations);
  }

  async function changeVersions(list) {
    const it = items[shown];
    if (!it || it.kind !== 'bible') return;
    await api.updateEventItem(it.id, {
      kind: 'bible',
      translations: list,
      book: it.book,
      chapter: it.chapter,
      verse_start: it.verse_start,
      verse_end: it.verse_end,
    });
    await loadItems(it.id); // what is on screen follows the new versions (see followLiveVerse)
  }

  // ----- timer controls (Slides pane header) -----
  const shownTimer = () => {
    const it = items[shown];
    return it && it.kind === 'timer' && it.timer_mode !== 'until' ? it : null;
  };

  function syncTimerButtons() {
    const it = shownTimer();
    $('btn-timer-toggle').hidden = !it;
    $('btn-timer-reset').hidden = !it;
    if (!it) return;
    const st = timerState(it);
    const started = st.running || (it.timer_mode === 'down' ? st.remainingMs < it.duration_secs * 1000 : st.elapsedMs > 0);
    $('btn-timer-toggle').textContent = st.running ? 'Pause' : started ? 'Resume' : 'Start';
  }

  function pushLiveWidget(item) {
    const { live } = store.get();
    if (live?.kind === 'event' && live.key.startsWith(`${item.id}:`)) setLive({ ...live, widget: widgetOf(item) });
  }

  function toggleTimer() {
    const it = shownTimer();
    if (!it) return false;
    const st = timerState(it);
    const now = Date.now();
    if (it.timer_mode === 'down') {
      if (st.running) {
        st.remainingMs = Math.max(0, st.endsAt - now);
        st.running = false;
        st.endsAt = null;
      } else {
        if (st.remainingMs <= 0) st.remainingMs = it.duration_secs * 1000;
        st.endsAt = now + st.remainingMs;
        st.running = true;
      }
    } else if (st.running) {
      st.elapsedMs += now - st.startedAt;
      st.running = false;
      st.startedAt = null;
    } else {
      st.startedAt = now;
      st.running = true;
    }
    pushLiveWidget(it);
    syncTimerButtons();
  }

  function resetTimer() {
    const it = shownTimer();
    if (!it) return;
    timers.delete(it.id);
    pushLiveWidget(it);
    syncTimerButtons();
  }

  // Next / previous slide; at the end of an item, carries on into the neighboring item.
  async function step(delta) {
    let { live } = store.get();
    let itemIndex = shown;
    let slideIndex;
    const liveItem = live?.kind === 'event' ? items.findIndex((it) => live.key.startsWith(`${it.id}:`)) : -1;
    if (liveItem >= 0) {
      if (items[liveItem].kind === 'song' && liveItem !== shown) {
        await showItem(liveItem);
        live = store.get().live;
      }
      itemIndex = liveItem;
      // After the song changed, the highlighted slide is sent.
      slideIndex = live.changed ? Math.max(slidesList.selectedIndex, 0) : live.index + delta;
    } else {
      slideIndex = Math.max(slidesList.selectedIndex, 0); // nothing live yet: show the selected slide
    }
    if (itemIndex < 0) return;
    // Audio items are played from their own pane, so stepping passes over them.
    const steppable = (list, i) => i >= 0 && i < list.length && !list[i].audio;
    for (;;) {
      const list = await slidesFor(itemIndex);
      if (steppable(list, slideIndex)) break;
      itemIndex += delta;
      if (itemIndex < 0 || itemIndex >= items.length) return; // end of the run sheet
      const next = await slidesFor(itemIndex);
      slideIndex = delta > 0 ? 0 : next.length - 1;
      if (steppable(next, slideIndex)) break;
    }
    if (itemIndex !== shown) await showItem(itemIndex);
    if (itemIndex === shown) goLive(slideIndex);
  }

  // Hotkeys from stanza tags (1-9, c, b ...): next slide of the shown item with that key.
  function jump(key) {
    const matches = slides.flatMap((s, i) => (s.key === key ? [i] : []));
    if (!matches.length) return false;
    const { live } = store.get();
    const current = live?.kind === 'event' && !live.changed && shown >= 0 && live.key.startsWith(`${items[shown].id}:`) ? live.index : slidesList.selectedIndex;
    goLive(matches.find((i) => i > current) ?? matches[0]);
  }

  // Audio and video items that are playing get a mark, so it shows when you have moved on to another item.
  function refreshPlaying() {
    const playing = playingMediaIds();
    items.forEach((it, i) => runList.markRow(i, 'is-playing', (it.kind === 'audio' || it.kind === 'video') && itemFiles(it).some((f) => playing.has(f.id))));
  }
  onPlayback(refreshPlaying);

  const changedBanner = createChangedBanner();
  slidesList.el.parentElement.before(changedBanner);

  function refreshMarks() {
    refreshPlaying();
    const { live } = store.get();
    const isEvent = live?.kind === 'event';
    items.forEach((it, i) => runList.markRow(i, 'is-live', isEvent && live.key.startsWith(`${it.id}:`)));
    slides.forEach((_, i) => slidesList.markRow(i, 'is-live', isEvent && !live.changed && shown >= 0 && live.key === liveKey(shown, i)));
    changedBanner.hidden = !(isEvent && live.changed && shown >= 0 && live.key.startsWith(`${items[shown]?.id}:`));
  }
  let shownBg = store.get().display.bgMode;
  let shownBgColor = store.get().display.bg;
  let shownBgMedia = store.get().display.bgMedia;
  let shownTheme = store.get().display.themeId;
  let shownTranslit = `${store.get().display.translit}|${store.get().display.translitBible}`;
  let shownChords = store.get().showChords;
  let shownBlank = store.get().display.blankBeforeSong;
  let shownBookRef = store.get().display.bookRef;
  store.subscribe((s, changed) => {
    if (changed.includes('live')) refreshMarks();
    // A design gained or lost slides in the Designs tab: the item shows the new number of them.
    if (changed.includes('designs') && items[shown]?.kind === 'design' && !items[shown].missing && slides.length !== (s.designs[items[shown].design_id]?.slides.length ?? 1)) refreshSlides();
    // A theme can have a background of its own, so a changed theme can change the chips too.
    if (['media', 'themeList', 'designs'].some((k) => changed.includes(k)) || (changed.includes('display') && (s.display.bgMode !== shownBg || s.display.bg !== shownBgColor || s.display.bgMedia !== shownBgMedia || s.display.themeId !== shownTheme))) {
      shownTheme = s.display.themeId;
      shownBg = s.display.bgMode;
      shownBgColor = s.display.bg;
      shownBgMedia = s.display.bgMedia;
      if (items.length) runList.setItems(items, { keepSelection: true }); // chips show the new backgrounds
      notifyBackground();
    }
    if (changed.includes('display') && s.display.blankBeforeSong !== shownBlank) {
      shownBlank = s.display.blankBeforeSong;
      // The slides of a song gain or lose the blank one, so what is live moves by one place with them.
      const { live } = s;
      const at = live?.kind === 'event' ? live.key.lastIndexOf(':') : -1;
      const liveItem = at > 0 ? items.find((it) => String(it.id) === live.key.slice(0, at)) : null;
      if (liveItem?.kind === 'song') {
        const index = Math.max(0, live.index + (shownBlank === 'yes' ? 1 : -1));
        store.set({ live: { ...live, key: `${liveItem.id}:${index}`, index } });
      }
      refreshSlides().then(() => {
        const l = store.get().live;
        if (l?.kind === 'event' && shown >= 0 && l.key.startsWith(`${items[shown].id}:`) && l.index < slides.length) slidesList.select(l.index, { notify: false });
      });
    }
    if (changed.includes('display') && s.display.bookRef !== shownBookRef) {
      shownBookRef = s.display.bookRef;
      if (items[shown]?.kind === 'bible') refreshSlides(); // the references carry the book names
    }
    if ((changed.includes('display') && `${s.display.translit}|${s.display.translitBible}` !== shownTranslit) || (changed.includes('showChords') && s.showChords !== shownChords)) {
      shownTranslit = `${s.display.translit}|${s.display.translitBible}`;
      shownChords = s.showChords;
      if (slides.length) { slidesList.setItems(slides, { keepSelection: true }); refreshMarks(); }
    }
  });

  // ----- sections -----
  // Where the section that starts at `i` ends (the index after its last item).
  function sectionEnd(i) {
    let j = i + 1;
    while (j < items.length && items[j].kind !== 'section') j++;
    return j;
  }
  function computeHidden() {
    hidden = new Set();
    let inside = false;
    for (const it of items) {
      if (it.kind === 'section') inside = collapsed.has(it.id);
      else if (inside) hidden.add(it.id);
    }
  }
  const rememberCollapsed = () => setPref('collapsedSections', JSON.stringify([...collapsed].filter((id) => items.some((x) => x.id === id)))); // only sections that still exist
  // The section an item sits in (its index), or -1.
  function sectionIndexOf(i) {
    for (let j = i; j >= 0; j--) if (items[j].kind === 'section') return j;
    return -1;
  }
  async function toggleSection(it) {
    if (collapsed.has(it.id)) collapsed.delete(it.id);
    else collapsed.add(it.id);
    rememberCollapsed();
    computeHidden();
    runList.setItems(items, { keepSelection: true });
    // The open item went into the collapsed section: the section takes its place.
    const open = selectedItem();
    if (open && hidden.has(open.id)) await showItem(sectionIndexOf(items.indexOf(open)));
  }
  // An item that is about to be shown (stepping through the service, a link from elsewhere) opens the section it is in.
  function reveal(i) {
    if (!hidden.has(items[i].id)) return;
    collapsed.delete(items[sectionIndexOf(i)].id);
    rememberCollapsed();
    computeHidden();
    runList.setItems(items, { keepSelection: true });
  }

  // A new section is added with a placeholder name, which is then typed in the list (like a new design). `at` puts it
  // before the item at that place; without it, at the end.
  async function addSection(at = null) {
    if (!event) return;
    try {
      const id = await api.addEventItem(event.id, { kind: 'section', title: 'New section' });
      if (at != null) await api.moveEventItemTo(id, at);
      await loadEvents(event.id);
      await loadItems(id);
      const added = items.find((x) => x.id === id);
      if (added) renameSection(added);
    } catch (e) {
      showError(e, 'Could not add the section');
    }
  }

  function renameSection(it) {
    const stay = selectedItem()?.id ?? it.id;
    renameInList({
      list: runList,
      index: items.indexOf(it),
      value: it.title,
      label: 'Section name',
      onDone: async (name) => {
        if (!name) return;
        try {
          await api.updateEventItem(it.id, { kind: 'section', title: name, body: it.body ?? null }); // its settings stay: they are saved in the body
          await loadItems(stay, stay === it.id ? 0 : slidesList.selectedIndex);
        } catch (e) {
          showError(e, 'Could not rename the section');
        }
      },
    });
  }

  function colorSection(it) {
    const stay = selectedItem()?.id ?? it.id;
    openSectionColorDialog({
      current: it.section?.color ?? null,
      onPick: async (color) => {
        try {
          await api.updateEventItem(it.id, { kind: 'section', title: it.title, body: sectionBody(it, { color }) });
          await loadItems(stay, stay === it.id ? 0 : slidesList.selectedIndex);
        } catch (e) {
          showError(e, 'Could not set the color');
        }
      },
    });
  }

  // The body of a section with some of its settings changed (the server keeps a bare color name when there is nothing else).
  const sectionBody = (it, patch) => JSON.stringify({ ...it.section, ...patch });

  // The settings of the selected section, in the Slides pane (a section has no slides). Each change is saved at once.
  const sectionPanel = createSectionPanel({
    onChange: async (patch) => {
      const it = items[shown];
      if (it?.kind !== 'section') return;
      const next = { ...it.section, ...patch };
      try {
        await api.updateEventItem(it.id, { kind: 'section', title: it.title, body: JSON.stringify(next) });
        it.section = next;
        it.body = JSON.stringify(next);
        if (!next.auto && auto?.sectionId === it.id) stopAuto();
        else refreshAutoUI();
      } catch (e) {
        showError(e, 'Could not save the section');
        sectionPanel.show(it); // back to what is saved
      }
    },
  });
  $('ev-slides-body').append(sectionPanel.el);

  // ----- a section that plays its items one after another -----
  // Press Play on the section: its items go live one after another. A video or an audio file plays to its end; a
  // picture, a lyric slide, a live video and the rest stay for the section's time. At the end it stops, starts again,
  // or starts again in a new random order of its items. Next, Previous or a click on one of its slides carries on from
  // there; going anywhere else (or Clear) stops it.
  const shuffled = (list) => {
    const out = [...list];
    for (let i = out.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
  };

  // Every slide of the items in the section, as [item id, slide index]; random mixes the items, not the slides inside one.
  async function buildSteps(sectionIndex, random) {
    const groups = [];
    for (const it of items.slice(sectionIndex + 1, sectionEnd(sectionIndex))) {
      if (it.missing || it.kind === 'section') continue;
      const list = await slidesFor(items.indexOf(it));
      const steps = list.map((_, n) => ({ itemId: it.id, slide: n }));
      if (steps.length) groups.push(steps);
    }
    return (random ? shuffled(groups) : groups).flat();
  }

  const clearWait = (a) => { clearTimeout(a.timer); a.timer = null; a.ends = null; };

  function refreshAutoUI() {
    runList.setItems(items, { keepSelection: true });
    refreshMarks();
    refreshPlaying();
  }

  function stopAuto() {
    if (!auto) return;
    clearWait(auto);
    auto = null;
    refreshAutoUI();
  }

  async function startAuto(sectionIndex) {
    const sec = items[sectionIndex];
    if (!sec?.section?.auto) return;
    stopAuto();
    const steps = await buildSteps(sectionIndex, sec.section.end === 'random');
    if (!steps.length) { showError('Add something to this section first: there is nothing in it to play.', 'Nothing to play'); return; }
    auto = { sectionId: sec.id, steps, pos: 0, timer: null, paused: false, ends: null, remaining: 0, startedAt: 0, driving: false, lastClip: null };
    await playStep(0);
  }

  async function playStep(n) {
    const a = auto;
    if (!a) return;
    clearWait(a);
    a.pos = n;
    const step = a.steps[n];
    const index = items.findIndex((x) => x.id === step.itemId);
    if (index < 0) { stopAuto(); return; }
    a.driving = true;
    try {
      if (shown !== index) await showItem(index);
      if (auto !== a) return; // it was stopped while the item was opening
      goLive(step.slide);
    } finally {
      a.driving = false;
    }
    // The same clip again (a section of one video, or one that loops back to it) is still on the screen, at its end: start it over.
    const now = cache.get(step.itemId)?.[step.slide];
    const clip = now?.media?.kind === 'video' ? now.media.id : null;
    if (clip != null && a.lastClip === clip) restartVideo();
    a.lastClip = clip;
    refreshAutoUI();
    armWait(a);
  }

  // How long this slide stays: until its video or audio ends (with the file's length, and some grace, as a safety net in
  // case the end never comes, such as a video no screen is playing), else the section's time.
  function armWait(a) {
    const step = a.steps[a.pos];
    const it = items.find((x) => x.id === step?.itemId);
    const slide = it ? cache.get(it.id)?.[step.slide] : null;
    const section = items.find((x) => x.id === a.sectionId)?.section;
    let wait = (section?.seconds ?? 8) * 1000;
    if (slide?.audio) {
      a.ends = { audio: slide.audio.id };
      wait = ((lengthOf(slide.audio.id) || 300) + 5) * 1000;
    } else if (slide?.media?.kind === 'video' && !it.repeat) {
      a.ends = { video: slide.media.id };
      wait = ((lengthOf(slide.media.id) || 120) + 5) * 1000;
    }
    a.remaining = wait;
    a.startedAt = performance.now();
    if (!a.paused) a.timer = setTimeout(() => nextStep(a), wait);
  }

  async function nextStep(a) {
    if (auto !== a) return;
    clearWait(a);
    let n = a.pos + 1;
    if (n >= a.steps.length) {
      const end = items.find((x) => x.id === a.sectionId)?.section?.end ?? 'stop';
      if (end === 'stop') { stopAuto(); return; }
      if (end === 'random') {
        const at = items.findIndex((x) => x.id === a.sectionId);
        a.steps = await buildSteps(at, true);
        if (auto !== a || !a.steps.length) { stopAuto(); return; }
      }
      n = 0;
    }
    await playStep(n);
  }

  function pauseAuto() {
    if (!auto || auto.paused) return;
    auto.paused = true;
    clearTimeout(auto.timer);
    auto.timer = null;
    auto.remaining = Math.max(0, auto.remaining - (performance.now() - auto.startedAt));
    if (auto.ends) pauseNowPlaying(); // a video or sound that is playing waits too
    refreshAutoUI();
  }

  function resumeAuto() {
    const a = auto;
    if (!a?.paused) return;
    a.paused = false;
    a.startedAt = performance.now();
    a.timer = setTimeout(() => nextStep(a), a.remaining);
    if (a.ends) pauseNowPlaying(); // the same call plays it again
    refreshAutoUI();
  }

  // The Play button of a section that plays its items: play, pause and carry on.
  function autoButton(it) {
    const mine = auto?.sectionId === it.id;
    const b = el('button', `section-play${mine ? ' on' : ''}`);
    b.type = 'button';
    const running = mine && !auto.paused;
    b.append(icon(running ? 'pause' : 'play', 12));
    if (mine) b.append(el('span', 'auto-count', `${auto.pos + 1}/${auto.steps.length}`));
    b.title = running ? 'Pause' : mine ? 'Carry on' : 'Play the items of this section one after another';
    b.setAttribute('aria-label', b.title);
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      runList.focus();
      if (!mine) startAuto(items.indexOf(it));
      else if (running) pauseAuto();
      else resumeAuto();
    });
    b.addEventListener('dblclick', (e) => e.stopPropagation());
    return b;
  }

  // A video or sound that reaches its end moves the section on.
  // An end that comes within half a second of a slide starting is the one that was still being reported for the clip before it.
  const justStarted = () => performance.now() - (auto?.startedAt ?? 0) < 500;
  onVideoEnded((mediaId) => { if (auto?.ends?.video === mediaId && !auto.paused && !justStarted()) nextStep(auto); });
  onAudioEnded((mediaId) => { if (auto?.ends?.audio === mediaId && !auto.paused && !justStarted()) nextStep(auto); });
  // Something else on the output (Clear, a song from the Songs tab) ends it.
  store.subscribe((s, changed) => {
    if (auto && !auto.driving && changed.includes('live') && (!s.live || s.live.kind !== 'event')) stopAuto();
  });

  // A section moves together with the items under it, past the neighboring section.
  async function moveSection(delta, it) {
    const i = items.indexOf(it);
    const end = sectionEnd(i);
    const count = end - i;
    let to;
    if (delta < 0) {
      if (i === 0) return;
      let p = i - 1;
      while (p > 0 && items[p].kind !== 'section') p--;
      to = items[p].kind === 'section' ? p : 0;
    } else {
      if (end >= items.length) return;
      to = i + (sectionEnd(end) - end); // the section after it moves up past the block, which then lands behind it
    }
    await api.moveEventItemTo(it.id, to, count);
    await loadItems(selectedItem()?.id ?? it.id, 0);
    runList.focus();
  }

  // A section dropped on a place of the list (`to` is where the dragged row would end up on its own).
  async function moveSectionTo(from, to) {
    const count = sectionEnd(from) - from;
    const place = to >= from ? to + 1 : to; // the gap it was dropped in
    if (place >= from && place <= from + count) return; // inside its own items
    await api.moveEventItemTo(items[from].id, place > from ? place - count : place, count);
    await loadItems(items[from].id);
    runList.focus();
  }

  // ----- run sheet editing -----
  const addMenu = createSelect({
    label: 'Add to run sheet',
    placeholder: 'Add',
    onChange: (v) => { addMenu.setValue(''); addItem(v); },
  });
  addMenu.setOptions([
    { value: 'section', label: 'Section' },
    { value: 'song', label: 'Song' },
    { value: 'bible', label: 'Bible passage' },
    { value: 'slide', label: 'Text slide' },
    { value: 'design', label: 'Designed slide' },
    { value: 'clock', label: 'Clock' },
    { value: 'timer', label: 'Timer' },
    { value: 'image', label: 'Image' },
    { value: 'video', label: 'Video' },
    { value: 'audio', label: 'Audio' },
    { value: 'camera', label: 'Live video' },
  ]);
  $('add-item-slot').append(addMenu.el);

  const selectedItem = () => items[runList.selectedIndex] ?? null;

  function syncButtons() {
    const it = selectedItem();
    $('btn-event-edit').disabled = !event;
    $('btn-event-export').disabled = !event || !items.length;
    addMenu.el.disabled = !event;
    $('btn-item-edit').disabled = !it || it.missing;
    $('btn-item-edit').hidden = it?.kind === 'section'; // a section is renamed from its right-click menu
    $('btn-song-change').hidden = it?.kind !== 'song';
    notifyBackground();
  }

  async function addItem(kind) {
    if (!event) return;
    if (kind === 'section') { addSection(); return; }
    const add = async (payload) => {
      const id = await api.addEventItem(event.id, payload);
      await loadEvents(event.id); // refresh the item counts too
      await loadItems(id);
    };
    if (kind === 'song') openSongPicker({ onPick: (song) => add({ kind: 'song', song_id: song.id }) });
    else if (kind === 'bible') openBibleDialog({ versions, defaultTranslations, onSave: add });
    else if (kind === 'clock') openClockDialog({ onSave: add });
    else if (kind === 'timer') openTimerDialog({ onSave: add });
    else if (kind === 'camera') openCameraItemDialog({ onSave: add });
    else if (kind === 'design') openDesignPicker({ store, onPick: (d) => add({ kind: 'design', design_id: d.id }) });
    else if (kind === 'image' || kind === 'video' || kind === 'audio') openMediaItemDialog({ store, kind, onSave: add });
    else openTextDialog({ onSave: add });
  }

  // Edits an item of the run sheet: the selected one, or the one that was right-clicked (the selection stays where it is).
  function editItem(it = selectedItem()) {
    if (!it) return;
    if (it.kind === 'section') { renameSection(it); return; }
    const stay = selectedItem()?.id ?? it.id;
    const save = async (payload) => {
      await api.updateEventItem(it.id, payload);
      timers.delete(it.id); // changed settings start the timer afresh
      await loadItems(stay, stay === it.id ? 0 : slidesList.selectedIndex);
    };
    if (it.kind === 'song') {
      // Edit the lyrics themselves. What is on screen stays until a slide is sent again.
      editSong(it.song_id, async () => {
        await loadEvents(event.id);
        await loadItems(stay);
      });
    } else if (it.kind === 'bible') openBibleDialog({ versions, defaultTranslations, item: it, onSave: save });
    else if (it.kind === 'slide') openTextDialog({ item: it, onSave: save });
    else if (it.kind === 'clock') openClockDialog({ item: it, onSave: save });
    else if (it.kind === 'timer') openTimerDialog({ item: it, onSave: save });
    else if (it.kind === 'camera') openCameraItemDialog({ item: it, onSave: save });
    else if (it.kind === 'design') openDesignPicker({ store, selectedId: it.design_id, title: 'Change slide', confirmLabel: 'Use this slide', onPick: (d) => save({ kind: 'design', design_id: d.id, title: it.custom_title }) });
    else openMediaItemDialog({ store, kind: it.kind, item: it, onSave: save });
  }

  // Swaps the song of an item for another one; the item keeps its place in the run sheet.
  function changeSong(it) {
    const stay = selectedItem()?.id ?? it.id;
    openSongPicker({
      onPick: async (song) => {
        const { live } = store.get();
        const wasLive = live?.kind === 'event' && live.key.startsWith(`${it.id}:`);
        await api.updateEventItem(it.id, { kind: 'song', song_id: song.id });
        await loadItems(stay, stay === it.id ? 0 : slidesList.selectedIndex);
        if (wasLive && stay === it.id) (slides.length ? goLive(0) : setLive(null)); // the output follows the new song
      },
    });
  }

  async function removeItem(it = selectedItem()) {
    if (!it) return;
    const at = items.indexOf(it);
    const stay = selectedItem()?.id ?? null; // another item may be open: it stays open
    await api.removeEventItem(it.id);
    timers.delete(it.id);
    if (it.kind === 'audio' && audioPlayingId() === it.media_id) stopAudio();
    const { live } = store.get();
    if (live?.kind === 'event' && live.key.startsWith(`${it.id}:`)) setLive(null);
    await loadEvents(event.id);
    const after = stay === it.id || stay === null ? items[Math.min(at, items.length - 1)]?.id ?? null : stay;
    await loadItems(after, after === stay && stay !== it.id ? slidesList.selectedIndex : 0);
    runList.focus();
  }

  async function moveItemTo(it, index) {
    if (!it) return;
    await api.moveEventItemTo(it.id, index);
    await loadItems(it.id);
    runList.focus();
  }

  async function moveItem(delta, it = selectedItem()) {
    if (!it) return false;
    if (it.kind === 'section') { await moveSection(delta, it); return undefined; }
    const stay = selectedItem()?.id ?? it.id;
    await api.moveEventItem(it.id, delta);
    await loadItems(stay, stay === it.id ? 0 : slidesList.selectedIndex);
    runList.focus();
  }

  // The right pane's Background setting edits the selected item while this tab is open.
  const bgListeners = [];
  const notifyBackground = () => bgListeners.forEach((f) => f());
  function describeSelectedBackground() {
    const it = selectedItem();
    if (!it) return { color: '#000000', image: null, label: 'Select an item', disabled: true };
    const covered = coveredFor(it);
    if (covered) return covered;
    const { display, media } = store.get();
    const d = describeBackground(it.eff, display, media);
    return { ...d, label: it.bg.mode === 'inherit' ? `${d.label} (same as above)` : d.label, disabled: false };
  }

  function changeBackground() {
    const it = selectedItem();
    if (!it) return;
    openBackgroundPicker({
      store,
      title: it.kind === 'section' ? `Background of the section "${it.title}"` : `Background from "${it.title}" on`,
      current: it.bg,
      theme: resolveTheme(themeOf(it), store),
      inheritLabel: 'Same as the item above',
      onPick: async (bg) => {
        await api.setItemBackground(it.id, toPayload(bg));
        await loadItems(it.id);
        await loadMedia(store); // an image just used moves to the top of the picker
      },
    });
  }

  async function newEvent() {
    if (showingTemplates) showList(false); // a new event always goes in the events list
    const templates = await api.listEvents(true);
    openEventDialog({ store, templates, onSaved: async (id) => { showList(false); await loadEvents(id); } });
  }

  // A new event from the selected template (also offered in the template's Edit dialog).
  function useTemplate(template, closeEditor = () => {}) {
    openNameDialog({
      title: 'New event from this template',
      label: 'Event name',
      value: today(),
      confirmLabel: 'Create',
      async onSubmit(name) {
        const id = await api.copyEvent(template.id, name, false);
        closeEditor();
        showList(false);
        await loadEvents(id);
      },
    });
  }

  // Copies the event and its run sheet, then asks for the copy's name in the list.
  async function duplicateEvent(source = event) {
    if (!source || showingTemplates) return;
    try {
      const id = await api.copyEvent(source.id, `${source.name} (copy)`, false);
      await loadEvents(id);
      renameEvent();
    } catch (e) {
      showError(e, 'Could not duplicate event');
    }
  }

  // The name of the selected event or template is typed in the list. Enter or leaving the box keeps it, Escape keeps the old one.
  function renameEvent(current = event) {
    if (!current) return;
    renameInList({
      list: eventsList,
      index: events.findIndex((e) => e.id === current.id),
      value: current.name,
      label: showingTemplates ? 'Template name' : 'Event name',
      onDone: async (name) => {
        if (!name) return;
        try {
          await api.updateEvent(current.id, { name });
          await loadEvents(event?.id ?? current.id, keepOpen()); // the event that is open stays open
        } catch (e) {
          showError(e, 'Could not rename');
        }
      },
    });
  }
  eventsList.el.addEventListener('dblclick', (ev) => {
    const rowEl = ev.target.closest('.row');
    const item = rowEl && eventsList.items[Number(rowEl.dataset.index)];
    if (item && item.id === event?.id && !ev.shiftKey && !ev.metaKey && !ev.ctrlKey) renameEvent();
  });
  eventsList.el.addEventListener('keydown', (ev) => {
    if (ev.key === 'F2' && event && !ev.shiftKey && !ev.metaKey && !ev.ctrlKey && !ev.altKey) { ev.preventDefault(); renameEvent(); }
  });

  function editEvent(target = event) {
    if (!target) return;
    openEventDialog({
      store,
      event: target,
      onSaved: (id) => (target.id === event?.id ? loadEvents(id) : loadEvents(event?.id ?? id, keepOpen())),
      onSaveTemplate: saveAsTemplate,
      onUseTemplate: (ev, closeEditor) => useTemplate(ev, closeEditor),
      onDelete: deleteEvent,
    });
  }

  function saveAsTemplate(ev, closeEditor = () => {}) {
    openNameDialog({
      title: 'Save as template',
      label: 'Template name',
      value: `${ev.name} template`,
      confirmLabel: 'Save',
      async onSubmit(name) {
        const id = await api.copyEvent(ev.id, name, true);
        closeEditor();
        showList(true); // show where it went
        await loadEvents(id);
      },
    });
  }

  async function deleteEvent(ev, closeEditor = () => {}) {
    if (!(await confirmDeleteEvent(ev))) return;
    await api.deleteEvent(ev.id);
    closeEditor();
    if (ev.id !== event?.id) { await loadEvents(event?.id, keepOpen()); return; } // another one was open: it stays open
    const { live } = store.get();
    if (live?.kind === 'event') setLive(null);
    event = null;
    await loadEvents(null);
  }

  // What to keep when the list is reloaded around the event that is open: its run-sheet item and slide.
  const keepOpen = () => ({ itemId: selectedItem()?.id ?? null, slide: slidesList.selectedIndex, quiet: true });

  // Right-click (or the Menu key) on an event or template. The actions work on the one that was clicked; the event that is
  // open stays open.
  attachContextMenu(eventsList, {
    select: false,
    build: (ev) => (ev.template
      ? [
        { label: 'Use template', onClick: () => useTemplate(ev) },
        { label: 'Edit…', onClick: () => editEvent(ev) },
        { label: 'Rename', keys: 'F2', onClick: () => renameEvent(ev) },
        'separator',
        { label: 'Delete', onClick: () => deleteEvent(ev) },
      ]
      : [
        { label: 'Edit…', onClick: () => editEvent(ev) },
        { label: 'Rename', keys: 'F2', onClick: () => renameEvent(ev) },
        { label: 'Duplicate', onClick: () => duplicateEvent(ev) },
        { label: 'Save as template…', onClick: () => saveAsTemplate(ev) },
        'separator',
        { label: 'Print…', disabled: !ev.items, onClick: async () => openRunSheetExport({ event: ev, items: ev.id === event?.id ? items : await api.listEventItems(ev.id) }) },
        'separator',
        { label: 'Delete', onClick: () => deleteEvent(ev) },
      ]),
  });

  $('btn-event-edit').addEventListener('click', () => editEvent());
  $('btn-event-export').addEventListener('click', () => event && items.length && openRunSheetExport({ event, items }));
  $('btn-template-use').addEventListener('click', () => event && useTemplate(event));
  $('btn-event-new').addEventListener('click', newEvent);
  $('btn-item-edit').addEventListener('click', () => editItem());
  $('btn-song-change').addEventListener('click', () => { const it = selectedItem(); if (it) changeSong(it); });
  $('btn-timer-toggle').addEventListener('click', toggleTimer);
  $('btn-timer-reset').addEventListener('click', resetTimer);
  on('item.delete', () => (document.activeElement === runList.el ? removeItem() : false));

  return {
    el: runList.el,
    focus: () => (items.length ? runList.focus() : eventsList.focus()),
    // Reload on every visit: items may have been added from the Songs or Bible tab.
    activate() {
      const w = wanted;
      wanted = null;
      if (w) {
        showList(false); // the event is in the events list, not the templates
        return loadEvents(w.eventId, { itemId: w.itemId, slide: 0 }).then(() => runList.focus());
      }
      return loadEvents(event?.id, { itemId: selectedItem()?.id ?? null, slide: slidesList.selectedIndex, quiet: true }).then(() => (items.length ? runList.focus() : eventsList.focus()));
    },
    step,
    jump,
    // Songs were updated: the shown song gets its new words, on the same slide.
    async songsChanged() {
      const before = JSON.stringify(slides);
      cache.clear();
      if (items[shown]?.kind !== 'song' || JSON.stringify(await slidesFor(shown)) === before) return;
      const at = slidesList.selectedIndex;
      await refreshSlides();
      const { live } = store.get();
      if (at >= 0 && slides.length && !(live?.kind === 'event' && live.key.startsWith(`${items[shown].id}:`))) slidesList.select(Math.min(at, slides.length - 1), { notify: false });
    },
    // What the remote control shows and does. It works on the event open in this tab, whichever tab is showing.
    remote: {
      currentSongId: () => (items[shown]?.kind === 'song' ? items[shown].song_id ?? null : null),
      async ensureLoaded() { if (!loaded) await loadEvents(null); },
      onChange(fn) { remoteListeners.add(fn); return () => remoteListeners.delete(fn); },
      snapshot() {
        const { live } = store.get();
        const liveItem = live?.kind === 'event' ? items.findIndex((it) => live.key.startsWith(`${it.id}:`)) : -1;
        const { display } = store.get();
        const label = (s) => {
          if (s.blank) return { text: 'Blank', latin: '' };
          if (s.design) return { text: 'Designed slide', latin: '' };
          const column = s.columns?.[0];
          if (!column) return { text: clip(s.summary ?? '', 400), latin: '' };
          return remoteText(column, remoteDisplay(display), s);
        };
        const item = items[shown];
        const meta = item?.kind === 'song' ? songMeta.get(item.id) : null;
        return {
          event: event ? { id: event.id, name: event.name } : null,
          // Templates are not events: while the tab shows them the remote has no events to offer.
          events: showingTemplates ? [] : events.map((e) => ({ id: e.id, name: e.name, date: e.date ?? '', items: e.items })),
          items: items.map((it) => ({ title: it.title, kind: it.kind, lang: it.lang ?? '', color: it.section?.color ?? '' })),
          shown,
          slides: slides.map((s) => ({ ...label(s), lang: s.lang ?? '', tag: s.tag?.text ?? '', kind: s.tag?.kind ?? '', cont: !!s.song?.continued, chords: remoteChords(s.song?.lines) })),
          // The key of the song that is open, for the remote's chord bar.
          songInfo: meta ? { id: meta.id, keys: keyChoices(meta.original_key), shift: getTranspose(meta.id) } : null,
          liveItem,
          liveSlide: liveItem >= 0 && !live.changed ? live.index : -1,
        };
      },
      open: (i) => showItem(i),
      // Opens an event, the way choosing it in the Events tab does (the tab goes back to events if it showed templates).
      async openEvent(id) {
        if (showingTemplates) showList(false);
        await loadEvents(id);
      },
      async live(i, slide) {
        if (i !== shown) await showItem(i);
        if (i === shown) goLive(slide);
      },
    },
    refreshSlides,
    refreshVerses,
    // Whether what is live belongs to the open event.
    holds: (live) => items.some((it) => live.key.startsWith(`${it.id}:`)),
    // Highlighted words are marked in the slides of a Bible passage too.
    redrawVerses() {
      if (items[shown]?.kind !== 'bible' || !slides.length) return;
      slidesList.setItems(slides, { keepSelection: true });
      refreshMarks();
    },
    toggleTimer,
    edit: editItem,
    eventDisplay: {
      available: () => !!event && !showingTemplates,
      get: () => event?.display ?? {},
      async set(key, value) {
        if (!event) return;
        const next = { ...(event.display ?? {}) };
        if (value == null) delete next[key]; else next[key] = value;
        const stored = Object.keys(next).length ? next : null;
        try {
          await api.setEventDisplay(event.id, stored);
          event.display = stored;
          await refreshSlides(); // lines per slide changes the slides themselves
          await refreshVerses(); // also a live passage of another item
          refreshLiveDisplay();
          notifyBackground();
        } catch (e) {
          showError(e, 'Could not save the setting');
        }
      },
      onChange: (cb) => bgListeners.push(cb),
    },
    backgroundTarget: {
      // The item's own display settings (transliteration, stanza numbers, lines per slide ...), set from the right pane.
      itemDisplay: {
        kind: () => selectedItem()?.kind ?? null,
        get: () => selectedItem()?.display ?? {},
        async set(key, value) {
          const it = selectedItem();
          if (!it) return;
          const next = { ...(it.display ?? {}) };
          if (value == null) delete next[key]; else next[key] = value;
          try {
            await api.setItemDisplay(it.id, Object.keys(next).length ? next : null);
            await loadItems(it.id, Math.max(slidesList.selectedIndex, 0)); // lines per slide changes the slides themselves
          } catch (e) {
            showError(e, 'Could not save the setting');
          }
        },
      },
      // The heading of the item rows in the display settings: what is selected, or nothing (then there are no item rows).
      title: () => {
        const it = selectedItem();
        return !it ? null : it.kind === 'section' ? 'This section' : 'This item';
      },
      describe: describeSelectedBackground,
      open: changeBackground,
      onChange: (cb) => bgListeners.push(cb),
      getTheme: () => selectedItem()?.theme_id ?? null,
      themeDisabled: () => !selectedItem() || selectedItem().kind === 'design', // a designed slide is its own theme; a section's theme covers the items under it
      async setTheme(themeId) {
        const it = selectedItem();
        if (!it) return;
        await api.setItemTheme(it.id, themeId);
        await loadItems(it.id);
      },
      getTransition: () => selectedItem()?.transition ?? null,
      transitionDisabled: () => !selectedItem() || selectedItem().kind === 'section',
      async setTransition(transition) {
        const it = selectedItem();
        if (!it) return;
        await api.setItemTransition(it.id, transition);
        await loadItems(it.id);
      },
    },
    newEvent,
    // The clip in the top bar leads to an item: remembered here, and shown by the next activate (which the tab switch
    // calls), so the item that was selected before the tab was left does not win.
    wantItem(eventId, itemId) { wanted = { eventId, itemId }; },
    moveSelected: (delta) => (document.activeElement === runList.el ? moveItem(delta) : false),
    ready: loadEvents(null),
  };
}
