import { createStore } from './store.js';
import { icon } from './icons.js';
import * as api from './api.js';
import { initShortcuts, on } from './shortcuts.js';
import { initDesktopFeel, initTheme } from './desktop.js';
import { createListbox } from './components/listbox.js';
import { initSplitter } from './components/splitter.js';
import { openModal } from './components/modal.js';
import { createBibleView } from './bible.js';
import { createSelect } from './components/select.js';
import { buildColumn, modeFor, hiddenMarks } from './columns.js';
import { createMonitor } from './monitor.js';
import { createInkMemory } from './ink.js';
import { openSongEditor } from './song-editor.js';
import { openOnlineSongs, closeOnlineSongs } from './online-songs.js';
import { openSongDownloads, createNoSongsNotice } from './song-download.js';
import { openSongImport } from './song-import.js';
import { showError } from './components/error-dialog.js';
import { createEventsView } from './events.js';
import { createNowPlaying } from './now-playing.js';
import { openEventChooser } from './event-dialogs.js';
import { languageName, el } from './components/form.js';
import { showSettings } from './settings-dialog.js';
import { initRemote } from './remote-host.js';
import { createNoBibleNotice, createVersionSelect } from './bible-library.js';
import { reportVideo, setVideoCommander } from './media-player.js';
import { createTransposeControl } from './components/transpose-control.js';
import { createBibleSearch } from './bible-search.js';
import { initErrorLog } from './error-log.js';
import { songOptions, keyLine } from './transpose.js';
import { createMediaView } from './media-view.js';
import { createScreens } from './screens.js';
import { loadServiceTimer, timerWidget, createServiceTimerSection } from './service-timer.js';
import { loadThemes, loadDesigns, resolveTheme, enrichTheme, designOf } from './theme.js';
import { createViewBar } from './view-bar.js';
import { createEventSettings } from './event-settings.js';
import { loadMedia, refreshLinked, initFileDrop, pushDropHandler } from './media.js';
import { resolveBackground } from './background.js';
import { renderSlideRow, fromSongSlide, slidesHaveChords, stanzaMarks } from './slide-view.js';
import { followLive, createChangedBanner } from './live-slide.js';
import { renderSlideCard, cardable, slidesAsGrid, onSlideView, watchSlideView, redrawCards } from './slide-cards.js';
import { setLanguageStyles, languageStylesKey } from './render.js';
import { createVerseFitter } from './verse-split.js';
import { withHighlight, HIGHLIGHT_COLORS } from './verse-highlight.js';
import { createHighlightPanel } from './highlight-panel.js';
import { createHistoryPanel } from './bible-history.js';
import { startUpdates, announceUpdates, announceLibraryUpdate } from './updates.js';
import { loadDisplay, createDisplayPanel, applyChordStyle, applyCardSize } from './display.js';
import { getPref, setPref, getJson, setJson, livePreviewOn } from './prefs.js';
import { attachContextMenu, openContextMenu } from './components/context-menu.js';

initTheme();
initDesktopFeel();
initErrorLog();
initShortcuts();

const $ = (id) => document.getElementById(id);
let eventsView = null; // made further down; the store can change (the themes load) before that
let bibleView = null;  // the same
const store = createStore({
  tab: 'events',     // 'events' | 'songs' | 'bible' | 'media' | 'themes' | 'designs'
  lang: '',
  tag: '',           // the song tag the list is kept to
  song: null,        // loaded song
  live: null,        // { kind: 'song'|'verse', key, index, columns: [{ text, lang, ref }] } | null
  highlights: {},    // highlighted words of Bible verses, by version and verse, until the app closes (see verse-highlight.js)
  black: false,
  cleared: false,    // Clear was pressed: no content and no background until something goes live
  blank: false,      // the text is hidden but the background stays; the next slide shows again
  outputOpen: false,
  update: null,      // a newer version of the app on worshipbeam.com, if one was found
  serviceTimer: loadServiceTimer(), // the countdown or stopwatch shown by stage themes
  display: loadDisplay(),  // output look: colors, font, transliteration, transition
  media: {},             // library images by id
  mediaList: [],         // library images, most recently used first
  mediaFolders: [],      // the folders of the library: { id, name, kind, path, available }
  themes: {},            // themes by id
  themeList: [],
  designs: {},           // designed slides by id
  designList: [],
  settingsOpen: false,
  timerOpen: false,   // the service timer strip in the right pane is open
  showChords: false,     // chords above the lyrics in the slide list (control window only)
  previewScreen: '',     // the screen the Live preview mirrors ('' = the main preview)
  outputAspect: 16 / 9,  // width / height of the chosen output display
  autoLive: true,    // clicking/arrowing to a slide or verse shows it live immediately
  verseOnly: getPref('verseOnly') || null, // a verse in more than one Bible shows only this version (its abbreviation); null shows them all
});

// ---------- Song list ----------
const songs = createListbox({
  label: 'Songs',
  rowHeight: 30,
  getLabel: (s) => s.title,
  renderRow(row, s) {
    const t = document.createElement('span');
    t.className = 'grow';
    t.lang = s.lang;
    t.textContent = s.title;
    row.append(t);
  },
  onSelect: (s) => loadSong(s.id),
  onActivate: () => focusSlides(),
  multi: true,
});
$('songs-body').append(songs.el);
// Right-click (or the Menu key) on a song. The actions work on the song that was clicked; the song that is open stays open.
attachContextMenu(songs, {
  select: false,
  build: (s) => {
    const picked = songs.picked();
    if (picked.length > 1 && picked.includes(s)) return [{ label: `Delete ${picked.length} songs…`, onClick: () => confirmDeleteSongs(picked) }];
    return [
      { label: 'Edit…', onClick: () => editSongById(s.id, () => {}) },
      { label: 'Add to event…', onClick: () => addSongToEvent(s) },
      'separator',
      { label: 'Delete…', onClick: () => confirmDeleteSong(s) },
    ];
  },
});
on('item.delete', () => {
  if (store.get().tab !== 'songs' || document.activeElement !== songs.el) return false;
  const picked = songs.picked();
  if (!picked.length) return false;
  if (picked.length > 1) confirmDeleteSongs(picked);
  else confirmDeleteSong(picked[0]);
  return true;
});

// ---------- Slides ----------
watchSlideView(store);
for (const slot of document.querySelectorAll('[data-view-bar]')) slot.replaceWith(createViewBar(store)); // List / Grid and the card size, at the bottom of the panes of slides
const slides = createListbox({
  label: 'Slides',
  pageKeys: false,
  renderRow(row, slide, i) {
    const { display, showChords, song } = store.get();
    const shown = fromSongSlide(slide, song?.lang ?? '');
    const mark = song ? stanzaMarks(song.slides)[i] : null;
    if (slidesAsGrid() && cardable(shown)) renderSlideCard(row, shown, i, { store, themeId: store.get().display.themeIdSongs, first: i === 0, title: song?.title, songKey: keyLine(song), mark });
    else renderSlideRow(row, shown, i, display, showChords, mark);
  },
  onPick: (_, i) => { if (store.get().autoLive) goLive(i); },
  onActivate: (_, i) => goLive(i),
});
$('slides-body').append(slides.el);
slides.setGrid(slidesAsGrid());
onSlideView((on) => { slides.setGrid(on); rerenderSlides(); });
const songKey = createTransposeControl({ onChange: (id) => loadSong(id) });
$('transpose-slot-songs').append(songKey.el);

let songToken = 0;
async function loadSong(id) {
  const token = ++songToken;
  const song = await api.getSong(id, songOptions(store, id, store.get().display.themeIdSongs));
  if (token !== songToken) return;
  store.set({ song });
  $('slides-title').textContent = song.title;
  $('slides-title').lang = song.lang;
  slides.setItems(song.slides);
  $('btn-chords').hidden = !slidesHaveChords(song.slides);
  songKey.show(song, slidesHaveChords(song.slides));
  if (song.slides.length) slides.select(0, { notify: false });
  refreshLiveMarks();
  followLiveSong(song);
}

function focusSlides() {
  if (!slides.length) return;
  if (slides.selectedIndex < 0) slides.select(0, { notify: false });
  slides.focus();
}

// ---------- Search ----------
const search = $('search');
// The box is shared by the Songs and Bible tabs: each keeps its own text while the other is shown.
const searchText = { songs: '', bible: '' };
const songQuery = () => (store.get().tab === 'songs' ? search.value : searchText.songs);
let searchToken = 0;
async function runSearch() {
  const token = ++searchToken;
  const { lang, tag } = store.get();
  const hits = await api.searchSongs(songQuery(), lang || null, tag || null);
  if (token !== searchToken) return;
  songs.setItems(hits);
}
search.addEventListener('input', () => {
  search.classList.remove('invalid');
  if (store.get().tab === 'songs') runSearch();
  // Words that name no book are searched for in the verses as they are typed.
  else bibleSearch.type(bibleView?.filterBooks(search.value) ? '' : search.value);
});
search.addEventListener('keydown', async (e) => {
  if (e.isComposing) return;
  if (store.get().tab === 'songs') {
    if (e.key === 'ArrowDown' || e.key === 'Enter') { songs.focus(); e.preventDefault(); }
  } else if (e.key === 'Enter') {
    e.preventDefault();
    bibleSearch.close(); // a search still waiting must not open over the passage
    // A reference (John 3:16) goes there; anything else is searched for as words in the verses.
    const found = (await bible.goTo(search.value)) || (await bibleSearch.run(search.value));
    search.classList.toggle('invalid', !found && search.value.trim() !== '');
  } else if (e.key === 'ArrowDown') {
    bible.focus();
    e.preventDefault();
  }
});

// Song language filter: options come from the library, so new languages appear automatically.
const langSelect = createSelect({ label: 'Song language', onChange: (lang) => store.set({ lang }) });
$('lang-select').append(langSelect.el);
// The tag filter is only there once some song has a tag.
const tagSelect = createSelect({ label: 'Song tag', onChange: (tag) => store.set({ tag }) });
$('tag-select').append(tagSelect.el);
function loadSongTags() {
  return api.songTags().then((tags) => {
    if (!tags.includes(store.get().tag)) store.set({ tag: '' });
    tagSelect.setOptions([{ value: '', label: 'All tags' }, ...tags.map((t) => ({ value: t, label: t }))]);
    tagSelect.setValue(store.get().tag);
    $('tag-select').hidden = !tags.length;
  });
}
// An empty library offers every way to get songs (the actions are defined further down).
const noSongs = createNoSongsNotice({ onFilled: () => songs.focus(), onNew: () => newSong(), onImport: () => importSongs(), onSearchOnline: () => searchOnline() });
$('songs-body').append(noSongs);
// The list is covered while the notice shows, so focus moves to what can be seen.
function showNoSongs(empty) {
  const onList = document.activeElement === songs.el;
  const onNotice = noSongs.contains(document.activeElement);
  noSongs.hidden = !empty;
  songs.el.inert = empty;
  if (empty && onList) noSongs.querySelector('button').focus();
  else if (!empty && onNotice) songs.focus();
}
function loadSongLanguages() {
  loadSongTags();
  return api.songLanguages().then((codes) => {
    showNoSongs(!codes.length);
    langSelect.setOptions([
      { value: '', label: 'All languages' },
      ...codes.map((code) => ({ value: code, label: languageName(code) })),
    ]);
    langSelect.setValue(store.get().lang);
  });
}
loadSongLanguages();
// Songs were added from a file (Settings > Data): show them in the list.
// This can arrive long after a download was started, so what the user is looking at stays where it is.
window.addEventListener('songs-changed', async () => {
  loadSongLanguages();
  eventsView?.songsChanged();
  const selected = songs.selectedItem?.id;
  const { scrollTop } = songs.el;
  await runSearch();
  const at = songs.items.findIndex((s) => s.id === selected);
  if (at >= 0) songs.select(at, { notify: false });
  songs.el.scrollTop = scrollTop;
  reloadOpenSong();
});
// Loads the open song again only if it changed, keeping the slide that was selected.
async function reloadOpenSong() {
  const open = store.get().song;
  if (!open) return;
  const fresh = await api.getSong(open.id, songOptions(store, open.id, store.get().display.themeIdSongs));
  if (store.get().song?.id !== open.id || JSON.stringify(fresh) === JSON.stringify(store.get().song)) return;
  const at = slides.selectedIndex;
  await loadSong(open.id);
  const { live } = store.get();
  if (at >= 0 && slides.length && !(live?.kind === 'song' && live.key === open.id)) slides.select(Math.min(at, slides.length - 1), { notify: false });
}

runSearch();
loadMedia(store).then(() => refreshLinked(store, { force: true })).catch(() => {}); // the library, for backgrounds and the Media tab; then the linked folders are looked at again
loadThemes(store);
loadDesigns(store);
initFileDrop(); // register the file-drop listeners once

// ---------- Live / output ----------
// The theme of what is live. Blank hides a designed slide's layers too (they are the slide), so only its background stays.
// A picture, video or camera item is the content itself, so the theme's layers (a shape, a logo) are not drawn over it;
// a screen with a stage theme of its own still shows that theme's clock and next slide (see outputStateFor).
const liveTheme = (live, blank) => {
  // An event item has its event's theme or its own; a song or a verse from the Songs or Bible tab can have the tab's own (else the default).
  const { themeIdSongs, themeIdBible } = store.get().display;
  const theme = resolveTheme(live?.theme ?? (live?.kind === 'verse' ? themeIdBible : live?.kind === 'song' ? themeIdSongs : null) ?? null, store);
  return live?.bg?.own || (blank && isDesign(live?.theme)) ? { ...theme, layers: [] } : theme;
};

// What Clear leaves: no picture or video, only a plain color.
const plainBackground = (display) => ({ kind: 'color', color: display.bgMode === 'color' ? display.bg : '#000000' });

// Which slide is live, so the output can tell a new slide that has the same words (a repeated chorus) from a changed setting.
const slideOf = (live) => (live ? `${live.kind}|${live.key}|${live.index}${live.part ? `|${live.part}` : ''}` : null); // a part of a long verse is a slide of its own

// A verse in more than one Bible can be shown in one of them only (the Live pane's version buttons), which keeps the
// text large. A verse without that version, or a song, shows every column.
const shownColumns = (live, only) => {
  const cols = live?.columns ?? [];
  if (!only || cols.length < 2) return cols;
  const pick = cols.find((c) => c.version === only);
  return pick ? [pick] : cols;
};

// A section can change its background its own way: while one of its items is live, that replaces the setting.
// The item that is live can also have display settings of its own (transliteration, stanza numbers ...), which replace the general ones.
const displayOf = (live, display) => ({ ...display, ...(live?.display ?? {}), ...(live?.bgfx ? { bgTransition: live.bgfx.name, ...(live.bgfx.ms != null ? { bgTransitionMs: live.bgfx.ms } : {}) } : {}) });

// The words on the screens: what is live, by its display settings, with the highlighted words of a verse marked.
function liveColumns({ live, blank, display, highlights, verseOnly }) {
  if (!live || blank) return [];
  const d = displayOf(live, display);
  return shownColumns(live, verseOnly).map((c) => buildColumn(withHighlight(c, highlights), modeFor(c, d), hiddenMarks(d)));
}

function outputState() {
  const { live, black, blank, cleared, display, media, verseOnly } = store.get();
  return {
    slide: slideOf(live),
    columns: liveColumns(store.get()),
    widget: blank ? null : live?.widget ?? null,
    background: cleared ? plainBackground(display) : resolveBackground(live?.bg, display, media),
    transition: live?.transition ?? null,
    theme: liveTheme(live, blank),
    info: infoState(),
    black,
    display: displayOf(live, display),
  };
}

// Long verses are measured on a hidden copy of the main screen (its theme, settings and shape) and shown in parts when
// their words would be too small. context: { kind, theme, display } of the slide the verse would be.
const verseFit = createVerseFitter({
  aspect: () => store.get().outputAspect,
  shown: (columns) => shownColumns({ columns }, store.get().verseOnly),
  onFonts: () => resplitVerses(),
  enabled: ({ display = null }) => { const d = displayOf({ display }, store.get().display); return !!(d.verseSplitOn && Number(d.verseSplit)); },
  makeState(columns, { kind = 'verse', theme = null, display = null } = {}) {
    const live = { kind, theme, display };
    const d = displayOf(live, store.get().display);
    return {
      slide: 'measure',
      columns: columns.map((c) => buildColumn(c, modeFor(c, d), hiddenMarks(d))),
      widget: null,
      background: { kind: 'color', color: '#000000' },
      transition: null,
      theme: liveTheme(live, false),
      info: { ...infoState(), next: null },
      black: false,
      display: d,
    };
  },
});

// Splits the verses again, in both tabs, after something that decides their parts changed.
function resplitVerses() {
  bibleView?.resplit();
  eventsView?.refreshVerses();
}

// The verse and slide lists mark highlighted words in the same color and style as the screens (see layout.css).
function styleListMarks({ display }) {
  for (const [name] of HIGHLIGHT_COLORS) document.body.classList.toggle(`hl-${name}`, name === display.highlightColor);
  document.body.classList.toggle('marks-underline', display.highlightStyle === 'underline');
}
styleListMarks(store.get());
store.subscribe((s, changed) => {
  if (changed.includes('display')) styleListMarks(s);
  if (!changed.includes('highlights')) return;
  bibleView?.redraw();
  eventsView?.redrawVerses();
});

// What stage items (clock, service timer, next slide, title) show.
function infoState() {
  const { live, serviceTimer } = store.get();
  return { title: live?.title ?? '', eventName: live?.eventName ?? '', eventDate: live?.eventDate ?? '', key: live?.songKey ?? null, next: live?.next ?? null, timer: timerWidget(serviceTimer) };
}

const isDesign = (ref) => !!designOf(ref, store); // a designed slide that still exists

// The state for one screen: the live content, with that screen's own theme, background and content settings.
function outputStateFor(config) {
  const state = outputState();
  const { themes } = store.get();
  // A designed slide is its own theme, so a screen's theme does not replace it.
  if (config.themeId != null && themes[config.themeId] && !isDesign(store.get().live?.theme)) state.theme = enrichTheme(themes[config.themeId].theme, store);
  // A screen's own background is what it shows (a stream overlay depends on it), so a theme's never covers it.
  if (config.bgMode === 'color') state.background = { kind: 'color', color: config.bgColor, own: true };
  if (config.bgMode === 'transparent') state.background = { kind: 'color', color: 'transparent', own: true };
  if (config.shows === 'info') {
    state.columns = [];
    state.widget = null;
  }
  // The band's screen: the lyrics with the chords above them, or only the chords. Anything that is not a song stays as it is.
  const live = store.get().live;
  if ((config.shows === 'chords' || config.shows === 'chordsonly') && live?.chords && state.columns.length) {
    const lang = live.columns[0].lang;
    const only = config.shows === 'chordsonly';
    state.columns = [{ ref: '', lines: live.chords.map((segments) => ({ text: segments.map((x) => x.text).join(''), segments, lang, chordsOnly: only })) }];
  }
  return state;
}

// ---------- Drawings from the remote ----------
// Lines belong to the slide they were drawn on: they leave the screens with it and come back with it.
const drawings = createInkMemory();
// The slide whose lines are on the screens; null when none can be (the screen is black, or the words are hidden).
// Its text is part of the key, so an edited or replaced slide starts clean.
const inkKey = (s) => (s.black || s.blank ? null : `${slideOf(s.live)}|${shownColumns(s.live, s.verseOnly).map((c) => c.text).join('\n')}`);
// The short form of a key (FNV-1a). A phone sends it back with what it draws, so lines never land on another slide.
const inkId = (key) => { let h = 0x811c9dc5; for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 0x01000193); return h >>> 0; };
let inkShown = inkKey(store.get());
const currentInk = () => (inkShown === null
  ? { op: 'show', key: null, strokes: [] }
  : { op: 'show', key: inkId(inkShown), strokes: drawings.strokes(inkShown), full: drawings.full(inkShown) });

const screens = createScreens({ store, outputStateFor, drawing: currentInk });

// Under each Live preview: which presenting screens follow what goes live. A screen switched off keeps what it
// shows (the stage screen can stay on the song while the audience screen shows a QR code).
function drawTargets() {
  const targets = screens.targets();
  for (const box of document.querySelectorAll('.live-targets')) {
    box.hidden = targets.length < 2;
    const foot = box.closest('.pane-foot.targets-only');
    if (foot) foot.hidden = box.hidden; // a bar with nothing else in it
    box.replaceChildren();
    if (box.hidden) continue;
    box.append('Send to');
    for (const t of targets) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'btn';
      b.textContent = t.name;
      b.setAttribute('aria-pressed', String(t.following));
      b.title = t.following ? `${t.name} follows what goes live. Click to keep it as it is.` : `${t.name} keeps what it shows. Click to follow again.`;
      b.addEventListener('click', () => screens.setFollowing(t.label, !t.following));
      box.append(b);
    }
  }
}
window.addEventListener('screen-targets', drawTargets);
window.addEventListener('screen-targets', () => { if (store.get().previewScreen) renderLiveMonitor(store.get()); }); // a screen may have started or stopped following

// In each Live pane's header: which screen the preview mirrors, with that screen's own theme, background and content.
const previewPickers = [...document.querySelectorAll('.pane-live .pane-head')].map((head) => {
  const sel = createSelect({ label: 'Screen to preview', onChange: (v) => store.set({ previewScreen: v }) });
  const slot = document.createElement('span');
  slot.className = 'pane-actions';
  slot.append(sel.el);
  head.append(slot);
  return { sel, slot };
});
function drawPreviewPickers() {
  const choices = screens.previewChoices();
  const known = choices.some((c) => c.value === store.get().previewScreen);
  if (!known && store.get().previewScreen) store.set({ previewScreen: '' }); // the screen went away
  for (const { sel, slot } of previewPickers) {
    slot.hidden = !choices.length;
    sel.setOptions([{ value: '', label: 'Main preview' }, ...choices]);
    sel.setValue(store.get().previewScreen);
  }
}
window.addEventListener('screen-list', drawPreviewPickers);
screens.preload();
window.addEventListener('screen-config', () => {
  drawPreviewPickers(); // a screen may have been switched on or off
  if (store.get().previewScreen) renderLiveMonitor(store.get());
});

// ---------- Version buttons in the Live pane ----------
// While a verse in two or three Bibles is live, buttons in the Quick control panel choose which of them the screens
// show: one version alone (large text), or all of them side by side. The choice is remembered, so the next verse
// and the next run keep it.
const verseOnlyBars = [...document.querySelectorAll('.pane-live .live-status')].map((status) => {
  const panel = document.createElement('div');
  panel.className = 'quick-control';
  const heading = document.createElement('div');
  heading.className = 'form-section';
  heading.textContent = 'Quick control';
  const row = document.createElement('div');
  row.className = 'verse-only-row';
  row.hidden = true;
  const label = document.createElement('span');
  label.textContent = 'Show';
  const bar = document.createElement('span');
  bar.className = 'seg';
  bar.setAttribute('role', 'group');
  bar.setAttribute('aria-label', 'Bible version on the screen');
  row.append(label, bar);
  panel.append(heading, row);
  status.parentElement.querySelector('.live-scroll').prepend(panel); // scrolls with the sections below, which keep their size
  return bar;
});
function setVerseOnly(only) {
  store.set({ verseOnly: only });
  setPref('verseOnly', only ?? '');
}
function syncVerseOnly(s) {
  const versions = (s.live?.columns ?? []).map((c) => c.version).filter(Boolean);
  const shown = versions.length >= 2 ? shownColumns(s.live, s.verseOnly) : [];
  const alone = shown.length === 1 ? shown[0].version : null;
  const choices = versions.length >= 2 ? [...versions.map((v) => ({ value: v, label: v, title: `Show only ${v} on the screen` })),
    { value: null, label: versions.length === 2 ? 'Both' : 'All', title: 'Show every version side by side' }]
    .map((c) => ({ ...c, title: `${c.title} (Cmd/Ctrl+L switches)` })) : [];
  // The buttons are rebuilt only when the versions change, so the one with keyboard focus stays where it is.
  const set = JSON.stringify(choices.map((c) => c.value));
  for (const bar of verseOnlyBars) {
    bar.closest('.verse-only-row').hidden = !choices.length;
    if (bar.dataset.set !== set) {
      bar.dataset.set = set;
      bar.replaceChildren(...choices.map((c) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'seg-btn text';
        b.textContent = c.label;
        b.title = c.title;
        b.addEventListener('click', () => setVerseOnly(c.value));
        return b;
      }));
    }
    choices.forEach((c, i) => bar.children[i].setAttribute('aria-pressed', String(c.value === alone)));
  }
}
syncVerseOnly(store.get());
// Cmd/Ctrl+L walks the same buttons: the first version, the next one ..., then all of them, then the first again.
on('verse.version', () => {
  const s = store.get();
  const versions = (s.live?.columns ?? []).map((c) => c.version).filter(Boolean);
  if (versions.length < 2) return false;
  const shown = shownColumns(s.live, s.verseOnly);
  const at = shown.length === 1 ? versions.indexOf(shown[0].version) : versions.length; // all shown = after the last
  const next = (at + 1) % (versions.length + 1);
  setVerseOnly(next === versions.length ? null : versions[next]);
});

function pushOutput() {
  if (screens.presenting()) screens.pushAll();
}

function goLive(index) {
  const song = store.get().song;
  if (!song || index < 0 || index >= song.slides.length) return;
  slides.select(index, { notify: false });
  setLive(songLive(song, index));
}

// The song was loaded again (edited, another key, another lines-per-slide limit): the screen is left as it is.
function followLiveSong(song) {
  const { live } = store.get();
  if (live?.kind !== 'song' || live.key !== song.id) return;
  const next = followLive(live, song.slides.length, (i) => songLive(song, i));
  if (JSON.stringify(next) !== JSON.stringify(live)) store.set({ live: next }); // not setLive: a blank stays
  if (song.slides.length) slides.select(Math.min(next.index, song.slides.length - 1), { notify: false });
}

function songLive(song, index) {
  const following = song.slides[index + 1];
  return {
    kind: 'song',
    key: song.id,
    index,
    columns: [{ text: song.slides[index].text, lang: song.lang, ref: '', translit: song.slides[index].translit }],
    chords: song.slides[index].lines.map((l) => l.segments),
    title: song.title,
    eventName: '',
    songKey: keyLine(song),
    next: following ? { lines: following.text.split('\n').map((text) => ({ text, lang: song.lang })) } : null,
  };
}

function setLive(live) {
  store.set({ live, blank: false, cleared: false }); // a new slide ends a blank or a clear
}

function step(delta) {
  const { song, live } = store.get();
  if (!song) return false;
  const base = live?.kind === 'song' && live.key === song.id && !live.changed ? live.index + delta : Math.max(slides.selectedIndex, 0);
  goLive(Math.max(0, Math.min(song.slides.length - 1, base)));
}

const changedBanner = createChangedBanner();
slides.el.parentElement.before(changedBanner);

function refreshLiveMarks() {
  const { song, live } = store.get();
  for (let i = 0; i < slides.length; i++) {
    slides.markRow(i, 'is-live', live?.kind === 'song' && live.key === song?.id && !live.changed && live.index === i);
  }
  changedBanner.hidden = !(live?.kind === 'song' && live.key === song?.id && live.changed);
}

// What decides how songs are split into slides: the setting, and each theme's own lines per slide.
function linesSignature(s) {
  return JSON.stringify([s.display.maxLines, s.display.themeId, s.display.themeIdSongs, (s.themeList ?? []).map((t) => [t.id, t.theme.max_lines])]);
}
// What decides how long verses are split into parts: the setting, the themes, the fonts and the shape of the screen.
function verseSignature(s) {
  return JSON.stringify([s.display.verseSplitOn, s.display.verseSplit, s.display.themeId, s.display.themeIdBible, s.display.translitBible, s.display.showVersion, s.display.bookRef, s.outputAspect, s.themeList, languageStylesKey(), s.verseOnly]);
}
let shownVerseSplit = verseSignature(store.get());
let shownMaxLines = linesSignature(store.get());
let shownTranslit = store.get().display.translit;
let shownFonts = JSON.stringify(store.get().display.langFonts);
setLanguageStyles(store.get().display.langFonts);
applyChordStyle(store.get().display);
applyCardSize(store.get().display);
function rerenderSlides() {
  const { song, display } = store.get();
  shownTranslit = display.translit;
  if (!song) return;
  slides.setItems(song.slides, { keepSelection: true });
  refreshLiveMarks();
}

store.subscribe((s, changed) => {
  if (changed.includes('autoLive')) $('btn-autolive').setAttribute('aria-pressed', String(s.autoLive)); // also follows a settings reset
  if (changed.includes('song')) {
    $('btn-song-edit').disabled = !s.song;
    $('btn-add-song-event').disabled = !s.song;
  }
  if (changed.includes('previewScreen')) {
    for (const { sel } of previewPickers) sel.setValue(s.previewScreen);
    renderLiveMonitor(s);
  }
  if (changed.includes('outputAspect')) for (const m of monitors) m.setAspect(s.outputAspect);
  if (changed.includes('lang') || changed.includes('tag')) {
    runSearch();
  }
  if (changed.includes('tab')) { applyTab(s.tab); renderLiveMonitor(s); } // the preview that is on screen may be the one to play a video
  if (changed.includes('media') || changed.includes('themeList') || changed.includes('designs') || changed.includes('serviceTimer')) { pushOutput(); renderLiveMonitor(s); }
  if (changed.includes('media') || changed.includes('themeList') || changed.includes('designs') || changed.includes('display') || changed.includes('highlights')) redrawCards(s); // the slide previews follow the theme and settings
  if (changed.includes('display')) {
    setLanguageStyles(s.display.langFonts);
    applyChordStyle(s.display);
    applyCardSize(s.display);
    pushOutput();
    renderLiveMonitor(s);
    const fonts = JSON.stringify(s.display.langFonts);
    if (fonts !== shownFonts) {
      shownFonts = fonts;
      rerenderSlides(); // the lists take the language's font too
      window.dispatchEvent(new Event('language-fonts'));
    }
    if (s.display.translit !== shownTranslit) rerenderSlides();
  }
  if (changed.includes('display') || changed.includes('themeList')) {
    const lines = linesSignature(s);
    if (lines !== shownMaxLines) {
      shownMaxLines = lines;
      if (s.song) loadSong(s.song.id); // long stanzas are split (or joined) differently now
      eventsView?.refreshSlides();
    }
  }
  if (['display', 'themeList', 'outputAspect', 'verseOnly'].some((k) => changed.includes(k))) {
    const parts = verseSignature(s);
    if (parts !== shownVerseSplit) {
      shownVerseSplit = parts;
      queueMicrotask(resplitVerses); // long verses may be split into other parts now; after this change has reached the screens
    }
  }
  if (changed.includes('showChords')) {
    for (const id of ['btn-chords', 'btn-chords-ev']) $(id).setAttribute('aria-pressed', String(s.showChords));
    rerenderSlides();
  }
  if (changed.includes('live') || changed.includes('verseOnly')) syncVerseOnly(s);
  if (changed.includes('live') || changed.includes('verseOnly') || changed.includes('highlights') || changed.includes('black') || changed.includes('blank') || changed.includes('outputOpen')) {
    pushOutput();
    refreshLiveMarks();
    renderLiveMonitor(s);
  }
  if (changed.includes('black')) $('btn-black').setAttribute('aria-pressed', String(s.black));
  if (changed.includes('blank')) $('btn-blank').setAttribute('aria-pressed', String(s.blank));
  if (changed.includes('outputOpen')) {
    $('btn-output').setAttribute('aria-pressed', String(s.outputOpen));
    $('btn-output-label').textContent = s.outputOpen ? 'Stop presenting' : 'Present';
    $('btn-output').title = s.outputOpen ? 'Stop presenting (Cmd/Ctrl+O)' : 'Present on the chosen screens (Cmd/Ctrl+O)';
  }
});

// With no output open, a video item plays in the Live preview that is on screen; its buttons control that.
const makeMonitors = () => [...document.querySelectorAll('.live-monitor')].map((box, i) => {
  const live = livePreviewOn();
  const m = createMonitor(box, {
    playsVideoItems: () => !store.get().outputOpen && box.offsetParent !== null,
    onVideo: (state) => reportVideo(`preview-${i}`, state),
    video: live, camera: live, scroll: live,
  });
  m.setAspect(store.get().outputAspect || 16 / 9);
  return m;
});
let monitors = makeMonitors();
// Choosing words of the live verse to highlight, in the Quick control panel.
for (const panel of document.querySelectorAll('.pane-live .quick-control')) {
  panel.append(createHighlightPanel(store, { idle: !panel.closest('#panes'), shownColumns }));
}
// The Live preview setting changed: the screens are made again with or without moving content.
window.addEventListener('live-preview-changed', () => {
  for (const m of monitors) m.destroy();
  monitors = makeMonitors();
  renderLiveMonitor(store.get());
  syncMonitorInk();
});
setVideoCommander((cmd) => { screens.sendVideo(cmd); for (const m of monitors) m.control(cmd); });

function renderLiveMonitor(s) {
  const state = s.previewScreen ? screens.heldState(s.previewScreen) ?? outputStateFor(screens.configOf(s.previewScreen)) : {
    slide: slideOf(s.live),
    columns: liveColumns(s),
    widget: s.blank ? null : s.live?.widget ?? null,
    background: s.cleared ? plainBackground(s.display) : resolveBackground(s.live?.bg, s.display, s.media),
    transition: s.live?.transition ?? null,
    theme: liveTheme(s.live, s.blank),
    info: infoState(),
    black: s.black,
    display: displayOf(s.live, s.display),
  };
  for (const m of monitors) if (m.visible()) m.render(state); // the others catch up when their tab opens
  // One quiet line under the preview: a dot, what is live and where. Nothing live means no line at all (the
  // preview is blank already), and whether the output is open is shown by the Output button, not repeated here.
  // A verse shown in parts adds the part, with buttons to the part before and after.
  for (const st of document.querySelectorAll('.live-status')) {
    const ref = shownColumns(s.live, s.verseOnly)[0]?.ref;
    const text = s.black ? 'Black screen' : s.blank && s.live ? 'Blank (background only)' : s.live ? `Live · ${s.live.changed ? 'earlier version' : ref || `slide ${s.live.index + 1}`}` : '';
    st.hidden = !text;
    if (!text) continue;
    const { dot, label, nav } = statusParts(st);
    dot.className = s.black ? 'live-dot black' : 'live-dot';
    label.textContent = text;
    const parts = s.live?.parts > 1 && !s.black ? s.live : null;
    nav.box.hidden = !parts;
    if (!parts) continue;
    nav.count.textContent = `Part ${parts.part} of ${parts.parts}`;
    nav.prev.disabled = parts.part <= 1;
    nav.next.disabled = parts.part >= parts.parts;
  }
}

// The pieces of a status line under a Live preview, made once and then only updated, so a part button that was just
// clicked stays where it is (and keeps focus when it has it).
const statusOf = new WeakMap();
function statusParts(st) {
  if (statusOf.has(st)) return statusOf.get(st);
  const dot = document.createElement('span');
  const label = document.createElement('span');
  label.className = 'live-text';
  const box = document.createElement('span');
  box.className = 'part-nav';
  const button = (name, title, delta) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'btn small icon-only';
    b.title = title;
    b.setAttribute('aria-label', title);
    b.append(icon(name, 14));
    b.addEventListener('mousedown', (e) => e.preventDefault()); // a click leaves focus in the list, so the arrow keys still work there
    b.addEventListener('click', () => stepPart(delta));
    return b;
  };
  const prev = button('chevron-left', 'Previous part of this verse (Left arrow)', -1);
  const next = button('chevron-right', 'Next part of this verse (Right arrow)', 1);
  const count = document.createElement('span');
  count.className = 'part-count';
  box.append(prev, count, next);
  st.replaceChildren(dot, label, box);
  const parts = { dot, label, nav: { box, prev, next, count } };
  statusOf.set(st, parts);
  return parts;
}

// Steps through the parts of the verse that is live, whichever tab is open: the Bible tab's verse, or an event's slides.
function stepPart(delta) {
  const { live } = store.get();
  if (!(live?.parts > 1)) return;
  if (live.kind === 'verse') bible.step(delta);
  else if (live.kind === 'event' && eventsView.holds(live)) eventsView.step(delta); // not while another event is open
}

// A laser pointer or a drawing made on the remote, over what the audience sees: it goes to the screens and the Live
// previews.
function showInk(op) {
  screens.ink(op);
  // A Live preview that mirrors a screen which gets no ink (not following, or not showing the slide) is left alone.
  const { previewScreen } = store.get();
  if (previewScreen && !screens.takesInk(previewScreen)) return;
  for (const m of monitors) m.ink(op);
}
// Puts on the Live previews the lines of what they show.
function syncMonitorInk() {
  const { previewScreen } = store.get();
  const ink = previewScreen ? screens.previewInk(previewScreen) : currentInk();
  for (const m of monitors) m.ink(ink);
}
function annotate(op) {
  if (op.op === 'laser_off') return showInk(op);
  // Drawn on a slide that has left, or while nothing can be drawn on.
  if (inkShown === null || op.slide_key !== inkId(inkShown)) return undefined;
  const taken = drawings.record(inkShown, op);
  if (taken) showInk(taken);
  return undefined;
}
store.subscribe((s, changed) => {
  const key = inkKey(s);
  if (key !== inkShown) {
    inkShown = key;
    screens.ink(currentInk());
    syncMonitorInk();
  } else if (changed.includes('previewScreen')) {
    syncMonitorInk();
  }
});
// A screen started or stopped following, or its settings changed.
for (const type of ['screen-targets', 'screen-config']) window.addEventListener(type, syncMonitorInk);
function toggleBlack() { store.set({ black: !store.get().black }); }
function toggleBlank() { store.set({ blank: !store.get().blank }); }
function clearOutput() { store.set({ live: null, cleared: true }); }

// ---------- Song editing ----------
async function revealSong(id) {
  await loadSongLanguages(); // it may be the first song, or the first in its language
  await runSearch();
  if (!songs.items.some((s) => s.id === id)) {
    // Hidden by the current filter: show everything so the saved song is visible.
    searchText.songs = '';
    if (store.get().tab === 'songs') search.value = '';
    langSelect.setValue('');
    tagSelect.setValue('');
    store.set({ lang: '', tag: '' });
    await runSearch();
  }
  const i = songs.items.findIndex((s) => s.id === id);
  if (i >= 0) songs.select(i, { notify: false });
  await loadSong(id);
}

function newSong() {
  openSongEditor({ defaultLang: store.get().lang, onSaved: revealSong });
}

function removeDeleted(...ids) {
  loadSongLanguages(); // the last song (or the last with a tag) may be gone
  const { live, song } = store.get();
  if (live?.kind === 'song' && ids.includes(live.key)) store.set({ live: null });
  if (ids.includes(song?.id)) {
    store.set({ song: null });
    $('slides-title').textContent = 'Slides';
    $('slides-title').lang = '';
    slides.setItems([]);
    $('btn-chords').hidden = true;
    songKey.show(null);
  }
  runSearch();
}

async function editSong() {
  const { song } = store.get();
  if (!song) return;
  // The editor works on the song as stored, not as shown (which may be transposed or split).
  openSongEditor({ song: await api.getSong(song.id), onSaved: revealSong, onDelete: confirmDeleteSong });
}

// onDeleted runs after the song is gone (the editor uses it to close itself).
// Edit a song from somewhere else (the Events tab) without leaving that tab.
async function editSongById(id, onChanged) {
  const song = await api.getSong(id);
  openSongEditor({
    song,
    onSaved: async () => {
      if (store.get().song?.id === id) await loadSong(id); // keep the Songs tab in step
      loadSongTags();
      runSearch();
      onChanged();
    },
    onDelete: (s, closeEditor) => confirmDeleteSong(s, () => { closeEditor(); onChanged(); }),
  });
}

function confirmDeleteSongs(targets) {
  let busy = false;
  openModal({
    title: 'Delete songs',
    canClose: () => !busy,
    build(body) {
      const p = document.createElement('div');
      p.className = 'confirm-text';
      p.append('Delete ');
      const count = document.createElement('strong');
      count.textContent = `${targets.length} songs`;
      p.append(count, '? This cannot be undone.');
      body.append(p);
    },
    actions: [
      { label: 'Cancel', onClick: (close) => { if (!busy) close(); } },
      {
        label: 'Delete',
        danger: true,
        async onClick(close) {
          if (busy) return;
          busy = true;
          const button = document.querySelector('.modal-actions .btn.danger');
          button.textContent = 'Deleting…';
          button.setAttribute('aria-busy', 'true');
          const cancel = button.previousElementSibling;
          cancel.disabled = true;
          const ids = targets.map((s) => s.id);
          try {
            await api.deleteSongs(ids);
          } catch (e) {
            busy = false;
            button.textContent = 'Delete';
            button.removeAttribute('aria-busy');
            cancel.disabled = false;
            showError(e);
            return;
          }
          busy = false;
          close();
          removeDeleted(...ids);
          songs.focus();
        },
      },
    ],
  });
}

function confirmDeleteSong(target, onDeleted = () => {}) {
  if (!target) return;
  openModal({
    title: 'Delete song',
    build(body) {
      const p = document.createElement('div');
      p.className = 'confirm-text';
      p.append('Delete ');
      const name = document.createElement('strong');
      name.lang = target.lang;
      name.textContent = target.title;
      p.append(name, '? This cannot be undone.');
      body.append(p);
    },
    actions: [
      { label: 'Cancel', onClick: (close) => close() },
      {
        label: 'Delete',
        danger: true,
        async onClick(close) {
          await api.deleteSong(target.id);
          close();
          removeDeleted(target.id);
          onDeleted();
        },
      },
    ],
  });
}

// Hotkeys from stanza tags (1-9, c, b ... or @x). Pressing the key again goes to the next stanza with it.
function jumpToStanza(e) {
  const { tab, song, live } = store.get();
  if (tab === 'events') return eventsView.jump(e.key.toLowerCase());
  if (tab !== 'songs' || !song) return false;
  const key = e.key.toLowerCase();
  const matches = song.slides.flatMap((sl, i) => (sl.key === key ? [i] : []));
  if (!matches.length) return false;
  const current = live?.kind === 'song' && live.key === song.id && !live.changed ? live.index : slides.selectedIndex;
  goLive(matches.find((i) => i > current) ?? matches[0]);
}


// ---------- Wiring ----------
// Black, Blank and Clear are icon buttons; the name stays as the tooltip and the accessible label.
for (const [id, name] of [['btn-black', 'monitor-off'], ['btn-blank', 'type-off'], ['btn-clear', 'eraser']]) {
  const b = $(id);
  b.setAttribute('aria-label', b.textContent);
  b.classList.add('icon-only');
  b.replaceChildren(icon(name, 16));
}
$('btn-black').addEventListener('click', toggleBlack);
$('btn-blank').addEventListener('click', toggleBlank);
$('btn-clear').addEventListener('click', clearOutput);
// Right-click on a live preview: the same three controls as the toolbar buttons.
for (const monitor of document.querySelectorAll('.live-monitor')) {
  monitor.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    const { black, blank } = store.get();
    openContextMenu({
      x: e.clientX,
      y: e.clientY,
      items: [
        { label: black ? 'Show the screen' : 'Black screen', keys: 'Mod+B', onClick: toggleBlack },
        { label: blank ? 'Show the text' : 'Hide the text', keys: 'Mod+Shift+B', onClick: toggleBlank },
        'separator',
        { label: 'Clear everything', keys: 'Mod+Backspace', onClick: clearOutput },
      ],
    });
  });
}
$('btn-output').addEventListener('click', () => screens.toggle());
$('btn-settings').addEventListener('click', () => showSettings({ store, versions, importSongs }));
// The window is closing: let the theme editor save an edit made in the last moment, then the app quits.
window.__TAURI__.event.listen('app:closing', () => { themeView?.flush(); designView?.flush(); });
// A newer version is shown as a small mark on the Settings button, never as a pop-up over a service.
store.subscribe((s, changed) => {
  if (!changed.includes('update')) return;
  $('btn-settings').classList.toggle('has-update', !!s.update);
  $('btn-settings').title = s.update ? `Settings. Version ${s.update.version} is available.` : 'Settings (Cmd/Ctrl+,)';
});
announceUpdates(store);
startUpdates(store);
announceLibraryUpdate(store, () => {
  const { song, tab } = store.get();
  if (song) removeDeleted(song.id); else { loadSongTags(); runSearch(); }
  if (tab === 'events') eventsView.activate();
});
$('btn-song-edit').addEventListener('click', editSong);
$('btn-song-new').addEventListener('click', newSong);
const importSongs = (paths) => openSongImport({
  paths,
  onImported: () => { loadSongLanguages(); runSearch(); },
});
const searchOnline = () => openOnlineSongs({ query: search.value, onAdded: (id) => { loadSongLanguages(); revealSong(id); } });
// One button with a menu of the places songs can come from.
const importButton = $('btn-song-import');
importButton.append(icon('chevron-down', 12));
importButton.addEventListener('click', () => {
  const r = importButton.getBoundingClientRect();
  openContextMenu({
    x: r.left,
    y: r.bottom,
    items: [
      { label: 'From this computer…', onClick: () => importSongs() },
      { label: 'Search online…', onClick: searchOnline },
      { label: 'Download songs…', onClick: () => openSongDownloads() },
    ],
  });
});
// Something that arrives from outside (lyrics sent by the web window, a songs file) waits until every open dialog is
// closed, so nothing is hidden under it. One job per kind: a newer one replaces the one still waiting.
const waiting = new Map();
const watchDialogs = new MutationObserver(() => runWaiting());
let startingJob = false;
async function runWaiting() {
  if (startingJob || document.querySelector('.modal-backdrop')) return;
  const [kind, job] = waiting.entries().next().value ?? [];
  if (!job) return watchDialogs.disconnect();
  waiting.delete(kind);
  startingJob = true;
  try {
    await job(); // opens its dialog; the next job waits for that one to close
  } catch (e) {
    showError(e);
  }
  startingJob = false;
  runWaiting();
}
function whenNoDialog(kind, job) {
  waiting.set(kind, job);
  watchDialogs.observe(document.body, { childList: true });
  runWaiting();
}
// Lyrics selected in the web window become a new song.
const openWebSong = (text) => openSongEditor({ defaultLang: store.get().lang, text, onSaved: (id) => { loadSongLanguages(); revealSong(id); } });
window.__TAURI__.event.listen('web:selection', (e) => {
  closeOnlineSongs();
  whenNoDialog('web-song', () => openWebSong(e.payload.text));
});
on('song.edit', () => {
  const { tab, song } = store.get();
  if (tab === 'events') return eventsView.edit();
  return tab === 'songs' && song ? editSong() : false;
});
on('slide.jump', jumpToStanza);
for (const id of ['btn-chords', 'btn-chords-ev']) {
  $(id).addEventListener('click', () => {
    const showChords = !store.get().showChords;
    store.set({ showChords });
    setPref('showChords', showChords ? '1' : '0');
  });
}
if (getPref('showChords') === '1') store.set({ showChords: true });

// ---------- Add the current song / verse to an event ----------
function announce(text) {
  for (const el of document.querySelectorAll('.add-status')) {
    el.textContent = text;
    el.hidden = !text;
  }
  if (text) setTimeout(() => announce(''), 4000);
}

function addSongToEvent(song = store.get().song) {
  if (!song) return;
  openEventChooser({
    store,
    title: 'Add song to event',
    onChoose: async (eventId, eventName) => {
      await api.addEventItem(eventId, { kind: 'song', song_id: song.id });
      announce(`Added to ${eventName}`);
    },
  });
}

function addPassageToEvent() {
  const cur = bible.current();
  if (!cur.book) return;
  openEventChooser({
    store,
    title: 'Add Bible passage to event',
    // Choose between the selected verse and the whole chapter.
    extra(body) {
      const chapterLabel = `${cur.bookName} ${cur.chapter}`;
      const choices = [
        ...(cur.verse ? [{ value: 'verse', label: `${chapterLabel}:${cur.verse}` }] : []),
        { value: 'chapter', label: `${chapterLabel} (whole chapter)` },
      ];
      const wrap = document.createElement('div');
      wrap.className = 'field';
      const label = document.createElement('label');
      label.textContent = 'Passage';
      let which = choices[0].value;
      const select = createSelect({ label: 'Passage', onChange: (v) => { which = v; } });
      select.setOptions(choices);
      select.setValue(which);
      wrap.append(label, select.el);
      body.append(wrap);
      return () => which;
    },
    onChoose: async (eventId, eventName, which) => {
      const verse = which === 'verse' ? cur.verse : null;
      await api.addEventItem(eventId, {
        kind: 'bible',
        translations: cur.translations,
        book: cur.book,
        chapter: cur.chapter,
        verse_start: verse,
        verse_end: verse,
      });
      announce(`Added to ${eventName}`);
    },
  });
}

on('event.add', () => {
  const { tab } = store.get();
  if (tab === 'songs') return addSongToEvent();
  if (tab === 'bible') return addPassageToEvent();
  return false;
});
$('btn-add-song-event').addEventListener('click', () => addSongToEvent());
$('btn-add-verse-event').addEventListener('click', addPassageToEvent);

// File > New Event (native menu)
api.listen('menu:new-event', () => {
  if (document.querySelector('.modal-backdrop')) return;
  switchTab('events');
  eventsView.newEvent();
});

// File > New Song (native menu)
api.listen('menu:new-song', () => {
  if (document.querySelector('.modal-backdrop')) return;
  store.set({ tab: 'songs' });
  newSong();
});
on('settings.open', () => showSettings({ store, versions, importSongs }));

const stepActive = (d) => {
  const { tab } = store.get();
  if (tab === 'media' || tab === 'themes' || tab === 'designs' || tab === 'screens') return false;
  return tab === 'events' ? eventsView.step(d) : tab === 'songs' ? step(d) : bible.step(d);
};
// A key pressed in an output window (arrow keys, Page Up / Page Down) steps the slides like the same key here.
api.listen('output:key', (e) => { if (e.payload?.action === 'black') toggleBlack(); else if (e.payload?.action === 'blank') toggleBlank(); else if (e.payload?.action === 'clear') clearOutput(); });
api.listen('output:step', (e) => { if (e.payload?.delta) stepActive(Math.sign(e.payload.delta)); });
on('slide.next', () => stepActive(1));
on('slide.prev', () => stepActive(-1));
for (const t of ['events', 'songs', 'bible', 'media', 'themes', 'designs', 'screens']) on(`tab.${t}`, () => switchTab(t));
on('timer.toggle', () => (store.get().tab === 'events' ? eventsView.toggleTimer() : false));
on('item.up', () => (store.get().tab === 'events' ? eventsView.moveSelected(-1) : false));
on('item.down', () => (store.get().tab === 'events' ? eventsView.moveSelected(1) : false));
on('output.black', toggleBlack);
on('output.blank', toggleBlank);
// Cmd/Ctrl+Backspace deletes a line inside text fields, so only clear the output elsewhere.
on('output.clear', (e) => (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement ? false : clearOutput()));
on('output.dialog', () => screens.toggle()); // Cmd/Ctrl+O: start or stop presenting on the chosen screens
on('search.focus', () => {
  if (!['songs', 'bible'].includes(store.get().tab)) return false; // only these tabs have a search box
  search.focus();
  search.select();
});
on('escape', () => {
  const { tab } = store.get();
  const songsTab = tab === 'songs';
  if (tab === 'screens') return false;
  if (tab === 'events' || tab === 'media' || tab === 'themes' || tab === 'designs') {
    const view = { events: eventsView, media: mediaView, themes: themeView, designs: designView }[tab];
    if (!view || view.el.contains(document.activeElement)) return false;
    view.focus();
    return true;
  }
  if (search.value) {
    search.value = '';
    search.classList.remove('invalid');
    if (songsTab) runSearch();
    else { bibleView?.filterBooks(''); bibleSearch.close(); }
    return true;
  }
  const home = songsTab ? songs : bible;
  if (!home.el?.contains(document.activeElement) && document.activeElement !== home.el) {
    home.focus();
    return true;
  }
  return false;
});

// Both tabs share the same width variables, set on <html>, so pane sizes stay put when switching.
const root = document.documentElement;
const widths = {
  '--w-list': { min: 220, max: 600, storageKey: 'w-list' },
  '--w-right': { min: 240, max: 700, storageKey: 'w-right', invert: true }, // the live pane keeps its width when the others are resized
};
initSplitter($('split-1'), { container: root, variable: '--w-list', ...widths['--w-list'] });
initSplitter($('split-2'), { container: root, variable: '--w-right', ...widths['--w-right'] });
// Height of the events list above the run sheet (Events tab).
initSplitter($('split-rows'), {
  container: root,
  variable: '--h-events',
  min: 70,
  max: () => Math.max(120, $('pane-events').clientHeight - 200),
  storageKey: 'h-events',
  axis: 'y',
});
initSplitter($('split-t1'), { container: root, variable: '--w-list', ...widths['--w-list'] });
initSplitter($('split-t2'), { container: root, variable: '--w-props', min: 260, max: 620, storageKey: 'w-props', invert: true });
initSplitter($('dz-split-t1'), { container: root, variable: '--w-list', ...widths['--w-list'] });
initSplitter($('dz-split-t2'), { container: root, variable: '--w-props', min: 260, max: 620, storageKey: 'w-props', invert: true });
// The media library gets most of the width; the preview beside it stays small.
initSplitter($('split-s1'), { container: root, variable: '--w-screens', min: 220, max: 520, storageKey: 'w-screens' });
initSplitter($('split-m0'), { container: root, variable: '--w-folders', min: 150, max: 420, storageKey: 'w-folders' });
initSplitter($('split-m1'), { container: root, variable: '--w-media', min: 320, max: 1200, storageKey: 'w-media' });
initSplitter($('split-e1'), { container: root, variable: '--w-list', ...widths['--w-list'] });
initSplitter($('split-e2'), { container: root, variable: '--w-right', ...widths['--w-right'] });
initSplitter($('split-b1'), { container: root, variable: '--w-list', ...widths['--w-list'] });
// Heights of the related verses (under the verses) and the history (under the books): the bar resizes the area below it.
// While the Bible tab is hidden there is no height to limit by, and the saved one is kept as it is.
initSplitter($('split-xrefs'), { container: root, variable: '--h-xrefs', min: 60, max: () => ($('verses-body').parentElement.clientHeight ? Math.max(120, $('verses-body').parentElement.clientHeight - 160) : Infinity), storageKey: 'h-xrefs', axis: 'y', invert: true });
initSplitter($('split-hist'), { container: root, variable: '--h-history', min: 60, max: () => ($('pane-books').clientHeight ? Math.max(120, $('pane-books').clientHeight - 200) : Infinity), storageKey: 'h-history', axis: 'y', invert: true });
initSplitter($('split-b2'), { container: root, variable: '--w-right', ...widths['--w-right'] });
// The Themes and Designs panes: the list at the top, then (Designs) the slides of the design, then the layers, which take the rest.
// The bar under the list resizes the list; the bar under the slides resizes the slides list.
// The most a bar may grow its area to: what is left of the pane after `reserve()` pixels for the rest. A pane that is not on
// screen has no height yet, so a saved size must not be cut down by it.
const roomIn = (id, reserve) => () => {
  const h = $(id).closest('.pane').clientHeight;
  return h ? Math.max(120, h - reserve()) : 4000;
};
const heightOf = (find) => () => find().getBoundingClientRect().height;
initSplitter($('split-th-list'), { container: root, variable: '--h-theme-list', min: 80, max: roomIn('themes-list-body', () => 260), storageKey: 'h-theme-list', axis: 'y', measure: heightOf(() => $('themes-list-body')) });
initSplitter($('dz-split-list'), { container: root, variable: '--h-dz-list', min: 80, max: roomIn('dz-themes-list-body', () => $('dz-slides-host').offsetHeight + 260), storageKey: 'h-dz-list', axis: 'y', measure: heightOf(() => $('dz-themes-list-body')) });
initSplitter($('dz-split-slides'), { container: root, variable: '--h-dz-slides', min: 48, max: roomIn('dz-themes-list-body', () => $('dz-themes-list-body').offsetHeight + 260), storageKey: 'h-dz-slides', axis: 'y', measure: heightOf(() => document.querySelector('#dz-slides-host .slides-list')) });

// ---------- Service timer (right pane) ----------
for (const slot of document.querySelectorAll('.timer-slot')) slot.append(createServiceTimerSection(store));

// ---------- Display settings (right pane) ----------
// The Events view is created later, so the panel talks to it through this holder.
let eventsTarget = null;
const eventsBackground = {
  listeners: [],
  describe: () => eventsTarget?.describe() ?? { color: '#000000', image: null, label: 'Select an item', disabled: true },
  open: () => eventsTarget?.open(),
  getTheme: () => eventsTarget?.getTheme() ?? null,
  setTheme: (id) => eventsTarget?.setTheme(id),
  themeDisabled: () => !eventsTarget || eventsTarget.themeDisabled(),
  itemDisplay: {
    kind: () => eventsTarget?.itemDisplay?.kind() ?? null,
    get: () => eventsTarget?.itemDisplay?.get() ?? {},
    set: (key, value) => eventsTarget?.itemDisplay?.set(key, value),
  },
  title: () => eventsTarget?.title?.() ?? null,
  getTransition: () => eventsTarget?.getTransition() ?? null,
  setTransition: (t) => eventsTarget?.setTransition(t),
  transitionDisabled: () => !eventsTarget || eventsTarget.transitionDisabled(),
  onChange(cb) { this.listeners.push(cb); },
};
if (getPref('settingsOpen') === '1') store.set({ settingsOpen: true });
if (getPref('timerOpen') === '1') store.set({ timerOpen: true });
for (const slot of document.querySelectorAll('.settings-slot')) {
  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.className = 'settings-toggle';
  toggle.textContent = slot.closest('#events-panes') ? 'Item settings' : slot.closest('#bible-panes') ? 'Bible display' : 'Songs display';
  // On the Events tab the Background setting edits the selected run-sheet item.
  const tab = slot.closest('#events-panes') ? 'events' : slot.closest('#bible-panes') ? 'bible' : 'songs';
  const panel = createDisplayPanel(store, slot.closest('#events-panes') ? {
    tab,
    openThemes: () => switchTab('themes'),
    theme: { get: eventsBackground.getTheme, set: eventsBackground.setTheme, disabled: eventsBackground.themeDisabled },
    background: eventsBackground,
    backgroundLabel: 'Item background',
    itemTitle: eventsBackground.title,
    itemDisplay: eventsBackground.itemDisplay,
    itemTransition: { get: eventsBackground.getTransition, set: eventsBackground.setTransition, disabled: eventsBackground.transitionDisabled },
  } : { tab, openThemes: () => switchTab('themes') });
  slot.append(toggle, panel);
  const sync = () => {
    const open = store.get().settingsOpen;
    toggle.setAttribute('aria-expanded', String(open));
    panel.hidden = !open;
  };
  toggle.addEventListener('click', () => {
    const open = !store.get().settingsOpen;
    store.set({ settingsOpen: open });
    setPref('settingsOpen', open ? '1' : '0');
  });
  store.subscribe((_, changed) => { if (changed.includes('settingsOpen')) sync(); });
  sync();
}

// ---------- Tabs ----------
const versions = await api.bibleVersions();
const pickVersion = () => (versions.find((v) => v.lang === 'ml') ?? versions[0])?.id;
const noBible = createNoBibleNotice(versions);
$('bible-panes').append(noBible);
const syncNoBible = () => { noBible.hidden = versions.length > 0; $('bible-panes').classList.toggle('no-bible', !versions.length); };
window.addEventListener('bible-versions', syncNoBible);
syncNoBible();
// The chosen Bible versions are remembered between runs; versions that were removed since are dropped.
const saveVersions = (list) => setJson('bibleVersions', list);
const savedVersions = getJson('bibleVersions', []).filter((id) => versions.some((v) => v.id === id)).slice(0, 3);
const initialVersions = savedVersions.length ? savedVersions : [pickVersion()].filter(Boolean);
const bible = createBibleView({ store, setLive, versions, initial: initialVersions, verseFit, shownColumns: (live) => shownColumns(live, store.get().verseOnly) });
bibleView = bible;
const bibleSearch = createBibleSearch({
  input: search,
  getTranslation: () => bible.current().translations[0],
  getLang: () => versions.find((v) => v.id === bible.current().translations[0])?.lang ?? '',
  getNames: () => 'english',
  onPick: (hit) => bible.showVerse(hit.book, hit.chapter, hit.verse),
});
const versionSelect = createVersionSelect({ versions, onChange: (list) => { saveVersions(list); bible.setTranslations(list); }, live: true });
versionSelect.setValue(initialVersions);
$('versions-select').append(versionSelect.el);
createHistoryPanel({
  versions,
  async onPick(e) {
    const list = e.translations.filter((id) => versions.some((v) => v.id === id));
    if (list.length && list.join() !== versionSelect.value.join()) {
      versionSelect.setValue(list);
      saveVersions(list);
      await bible.setTranslations(list);
    }
    await bible.showVerse(e.book, e.chapter, e.verse);
  },
});
// A Bible was downloaded or removed: drop selections that no longer exist (the picker's options update by themselves).
window.addEventListener('bible-versions', () => {
  const kept = versionSelect.value.filter((id) => versions.some((v) => v.id === id));
  const next = kept.length ? kept : [pickVersion()].filter(Boolean);
  versionSelect.setValue(next);
  saveVersions(next);
  bible.setTranslations(next);
});
const placeholders = {
  songs: 'Search title or lyrics',
  bible: 'Go to a verse (John 3:16) or search words',
};
const TABS = ['events', 'songs', 'bible', 'media', 'themes', 'designs', 'screens'];
const VIEWS = { events: 'events-panes', songs: 'panes', bible: 'bible-panes', media: 'media-panes', themes: 'themes-panes', designs: 'designs-panes', screens: 'screens-panes' };

const bibleVersionIds = pickVersion();
const mediaView = createMediaView({ store });
// The theme editor is built (and its code loaded) the first time the Themes tab is opened, which keeps start-up
// and idle memory down for the services that never touch it.
let themeView = null;
let themeViewLoading = null;
function openThemeView() {
  themeViewLoading ??= import('./theme-view.js').then((m) => { themeView = m.createThemeView({ store }); return themeView; });
  themeViewLoading.then((view) => { if (store.get().tab === 'themes') view.activate(); });
}
// The same editor, for designed slides, is built the first time the Designs tab is opened.
let designView = null;
let designViewLoading = null;
function openDesignView() {
  designViewLoading ??= import('./theme-view.js').then((m) => { designView = m.createThemeView({ store, mode: 'design' }); return designView; });
  designViewLoading.then((view) => { if (store.get().tab === 'designs') view.activate(); });
}
// A file opened from the system (double-click): a .wbtheme or .wbslide file is added and shown in its tab (Themes or
// Designs), and a songs file is shown in the Import songs dialog, where it can be checked before it is added.
async function openOpenedFiles() {
  const paths = await api.takeOpenedFiles();
  await openThemeFiles(paths);
  openSongFiles(paths);
}
// Shows the songs files among `paths` in the Import songs dialog, once no other dialog is open. Returns whether there
// were any.
const isSongsFile = (p) => /\.wbsongs$/i.test(p);
const songFilesWaiting = new Set();
function openSongFiles(paths) {
  const found = paths.filter(isSongsFile);
  if (!found.length) return false;
  for (const p of found) songFilesWaiting.add(p);
  whenNoDialog('song-files', () => {
    const files = [...songFilesWaiting];
    songFilesWaiting.clear();
    switchTab('songs');
    importSongs(files);
  });
  return true;
}

// Adds the theme and design files among `paths` and shows them in their tabs. Returns whether there were any.
const isThemeFile = (p) => /\.(wbtheme|wbslide)$/i.test(p);
async function openThemeFiles(paths) {
  const themes = paths.filter((p) => p.toLowerCase().endsWith('.wbtheme'));
  const slides = paths.filter((p) => p.toLowerCase().endsWith('.wbslide'));
  if (themes.length) {
    switchTab('themes');
    openThemeView();
    const view = await themeViewLoading;
    await view.importPaths(themes);
  }
  if (slides.length) {
    switchTab('designs');
    openDesignView();
    const view = await designViewLoading;
    await view.importPaths(slides);
  }
  return themes.length + slides.length > 0;
}
// Theme, design and songs files dropped on the window are added from any tab. Anything else is passed on (the Media
// tab and the pickers take their own files).
pushDropHandler((paths) => {
  if (!paths.some((p) => isThemeFile(p) || isSongsFile(p))) return false;
  openThemeFiles(paths).then(() => openSongFiles(paths));
  return true;
});
eventsView = createEventsView({ store, setLive, versions, defaultTranslations: bibleVersionIds ? [bibleVersionIds] : [], editSong: editSongById, verseFit, shownColumns: (live) => shownColumns(live, store.get().verseOnly) });
document.querySelector('.event-settings-slot')?.append(createEventSettings(eventsView.eventDisplay, store)); // the open event's display settings, under the timer
const remoteControl = initRemote({
  store,
  annotate,
  audience: () => screens.audience(),
  eventsView,
  bible,
  bibleVersions: {
    // The same as choosing the versions in the Bible tab's picker.
    set(list) {
      const kept = list.filter((id) => versions.some((v) => v.id === id)).slice(0, 3);
      if (!kept.length) return undefined;
      versionSelect.setValue(kept);
      saveVersions(kept);
      return bible.setTranslations(kept);
    },
  },
  songs: {
    open: (id) => loadSong(id),
    async live(id, index) {
      if (store.get().song?.id !== id) await loadSong(id);
      goLive(index);
    },
    step: (delta) => step(delta),
  },
  toggleBlack,
  toggleBlank,
  clearOutput,
});
// The remote is never on without a sign: the button shows while its server is up and opens its page in Settings.
$('btn-remote').addEventListener('click', () => showSettings({ store, versions, importSongs, page: 'remote' }));
const showRemoteMark = () => {
  const on = remoteControl.info().running;
  const b = $('btn-remote');
  b.hidden = !on;
  const n = remoteControl.connected();
  b.classList.toggle('is-connected', n > 0);
  const text = `The remote control is on. ${n === 0 ? 'No devices are connected' : n === 1 ? '1 device is connected' : `${n} devices are connected`}. Click to see its address and PIN, or turn it off.`;
  b.title = text;
  b.setAttribute('aria-label', text);
};
remoteControl.onChange(showRemoteMark);
showRemoteMark();
// The clip in the top bar leads to the run-sheet item that is playing (the Events tab, with that item selected).
createNowPlaying({
  store,
  host: $('now-playing'),
  onOpen: (origin) => {
    // The tab opens with the playing item (or file) selected: what was selected there before does not win.
    const tab = origin?.tab === 'media' ? 'media' : 'events';
    if (tab === 'media') mediaView.want(origin.mediaId);
    else if (origin?.eventId != null && origin.itemId != null) eventsView.wantItem(origin.eventId, origin.itemId);
    if (store.get().tab === tab) (tab === 'media' ? mediaView : eventsView).activate();
    else switchTab(tab);
  },
});

function applyTab(tab) {
  bibleSearch.close();
  for (const t of TABS) {
    $(`tab-${t}`).setAttribute('aria-selected', String(t === tab));
    $(VIEWS[t]).hidden = t !== tab;
  }
  if (tab === 'songs' || tab === 'bible') {
    $(`search-slot-${tab}`).append(search);
    search.placeholder = placeholders[tab];
    search.classList.remove('invalid');
    search.setAttribute('aria-label', tab === 'songs' ? 'Search songs' : 'Go to Bible reference');
    search.value = searchText[tab];
  }
  if (tab === 'songs') songs.focus();
  else if (tab === 'bible') bible.activate();
  else if (tab === 'media') mediaView.activate();
  else if (tab === 'themes') openThemeView();
  else if (tab === 'designs') openDesignView();
  else if (tab === 'screens') screens.activate();
  else eventsView.activate();
}

function switchTab(tab) {
  const current = store.get().tab;
  if (current === 'songs' || current === 'bible') searchText[current] = search.value;
  store.set({ tab });
}

for (const t of TABS) $(`tab-${t}`).addEventListener('click', () => switchTab(t));
eventsTarget = eventsView.backgroundTarget;
eventsTarget.onChange(() => eventsBackground.listeners.forEach((f) => f()));
eventsBackground.listeners.forEach((f) => f());
eventsView.ready.then(() => eventsView.focus());

// ---------- Auto-live option ----------
if (getPref('autoLive') === '0') store.set({ autoLive: false });
$('btn-autolive').setAttribute('aria-pressed', String(store.get().autoLive));
$('btn-autolive').addEventListener('click', () => {
  const autoLive = !store.get().autoLive;
  store.set({ autoLive });
  $('btn-autolive').setAttribute('aria-pressed', String(autoLive));
  setPref('autoLive', autoLive ? '1' : '0');
});

renderLiveMonitor(store.get());

// Last, so everything it uses exists: pick up a file the system opened at launch, and any opened later.
api.listen('file:opened', openOpenedFiles);
openOpenedFiles();
