import { createSelect } from './components/select.js';
import { openBackgroundPicker } from './background-picker.js';
import { themeSwatch } from './theme-swatch.js';
import { resolveTheme } from './theme.js';
import { coveredBackground, describeBackground, paintSwatch } from './background.js';
import { createWarning } from './components/help.js';
import * as api from './api.js';
import { getJson, setJson } from './prefs.js';
import { CHORD_SIZES, CHORD_COLORS, CHORD_WEIGHTS, applyChordVars } from './chord-style.js';
import { VERSE_SPLIT_CHOICES } from './verse-split.js';

export const DEFAULT_DISPLAY = {
  bg: '#000000',         // background color (when bgMode is 'color')
  bgMode: 'color',       // 'color' | 'media' | 'camera': the live / default background (for a camera, `bg` holds its id and name as JSON)
  bgMedia: null,         // library image id
  bgDim: 0,              // 0-80: how much to darken an image or video
  bgFit: 'cover',        // 'cover' | 'contain' | 'stretch'
  themeId: null,         // the default theme (null: the first one), set in the Themes tab
  themeIdSongs: null,    // the Songs tab's own theme (null: the same as the default)
  themeIdBible: null,    // the Bible tab's own theme (null: the same as the default)
  langFonts: {},         // per-language text style: { ml: { font, weight, line_height, scale, align, dir } }
  showVersion: 'show',   // 'show' | 'hide': the Bible version after a reference, such as John 3:16 (KJV)
  hideNumbers: 'show',   // 'show' | 'hide': the number in front of a song line, such as "1."
  hideRepeats: 'show',   // 'show' | 'hide': repeat marks at the end of a song line, such as (2) or x2
  slideView: 'list',     // 'list' | 'grid': the slides of a song or item, as rows or as a grid of previews
  cardSize: 180,         // 120-360: the width of a slide card in the grid view, in px
  cardBg: 'black',       // 'background' | 'white' | 'black': what the grid cards after the first one sit on (black costs the least memory)
  blankBeforeSong: 'no', // 'no' | 'yes': Events tab, a blank slide (the background only) before each song's first slide
  translit: 'off',     // 'off' | 'both' | 'only': for songs
  translitBible: 'off', // the same, for Bible verses
  bookList: 'english',  // 'english' | 'own': Bible book names in the control window and the history (English, or the Bible's language); set in Settings, Bibles
  bookRef: 'own',       // 'own' | 'english' | 'both': the book name in the reference on the screen ("both": John (യോഹന്നാൻ) 3:16)
  maxLines: 0,         // 0 = every line of a stanza on one slide; otherwise longer stanzas are split into slides of at most this many lines
  verseSplitOn: false, // show long verses in parts (Settings, Output); the size below is offered only while this is on
  verseSplit: 72,      // then: a verse whose words would be smaller than this (pixels on a 1080-pixel-high screen) is shown in parts; 0 = never
  highlightStyle: 'fill', // 'fill' (a color behind the words) | 'underline' (a line under them)
  highlightColor: 'yellow', // 'yellow' | 'green' | 'blue' | 'pink': the color of the highlighted words of a verse
  bgTransition: 'fade', // 'fade' | 'none': how a changed background appears
  bgTransitionMs: 400,
  chordSize: 'medium',   // 'small' | 'medium' | 'large' | 'xlarge': chords above the lyrics, in the control window and on the remote
  chordColor: 'accent',  // 'accent' | 'text' | 'blue' | 'green' | 'red'
  chordWeight: 'bold',   // 'bold' | 'medium' | 'regular'
};

export { CHORD_SIZES, CHORD_COLORS, CHORD_WEIGHTS };

// The chord style as three CSS variables, so the lyric rows only use var(--chord-...).
export const applyChordStyle = (display, root = document.documentElement) => applyChordVars(root, display);

// The grid's card width as a CSS variable, so the grid only uses var(--card-min).
export const CARD_SIZE = { min: 120, max: 360 };
export const applyCardSize = (display, root = document.documentElement) => {
  const n = Number(display.cardSize);
  const size = Math.min(CARD_SIZE.max, Math.max(CARD_SIZE.min, Number.isFinite(n) ? n : DEFAULT_DISPLAY.cardSize));
  root.style.setProperty('--card-min', `${size}px`);
};

export function loadDisplay() {
  const saved = getJson('display', {});
  // Before the Bible had its own setting, one choice covered both: keep it for the Bible.
  if (saved.translit && saved.translitBible === undefined) saved.translitBible = saved.translit;
  return { ...DEFAULT_DISPLAY, ...saved };
}

export function updateDisplay(store, patch) {
  const display = { ...store.get().display, ...patch };
  saveDisplay(display);
  store.set({ display });
}

function saveDisplay(d) {
  setJson('display', d);
}


// How the words of a new slide appear (a theme's default "Animation"; a text layer and an item can have their own).
export const TEXT_ANIMATIONS = [['none', 'None'], ['fade', 'Fade'], ['slide', 'Slide up'], ['slidedown', 'Slide down'], ['slideleft', 'Slide left'], ['slideright', 'Slide right'], ['zoom', 'Zoom'], ['words', 'Word by word'], ['wordsfade', 'Words fade'], ['wordspop', 'Words pop'], ['wordsslide', 'Words slide in'], ['wordsdrop', 'Words drop'], ['letters', 'Letter by letter'], ['lines', 'Line by line'], ['linesfade', 'Lines fade'], ['linesslide', 'Lines slide in'], ['blur', 'Blur in'], ['wordsblur', 'Words blur'], ['lettersblur', 'Letters blur'], ['linesblur', 'Lines blur']];
// How the bars behind the lines of a text layer appear, when they animate on their own.
export const BAR_ANIMATIONS = [['none', 'None'], ['fade', 'Fade'], ['slide', 'Slide up'], ['slidedown', 'Slide down'], ['slideleft', 'Slide left'], ['slideright', 'Slide right'], ['zoom', 'Zoom'], ['grow', 'Grow from the left'], ['growcenter', 'Grow from the center'], ['lines', 'Line by line'], ['linesfade', 'Lines fade'], ['linesslide', 'Lines slide in']];
// How a changed background arrives. "fade" is the original Fade, which is now called Crossfade.
export const BG_CHANGES = [['none', 'Instant'], ['fade', 'Crossfade'], ['dipblack', 'Fade through black'], ['dipwhite', 'Fade through white'], ['zoomin', 'Zoom in'], ['zoomout', 'Zoom out'], ['pushleft', 'Push left'], ['pushright', 'Push right'], ['pushup', 'Push up'], ['pushdown', 'Push down'], ['slideleft', 'Slide in from the right'], ['slideright', 'Slide in from the left'], ['slideup', 'Slide in from the bottom'], ['slidedown', 'Slide in from the top']];

function row(label, control) {
  const r = document.createElement('div');
  r.className = 'setting-row';
  const l = document.createElement('span');
  l.className = 'setting-label';
  l.textContent = label;
  r.append(l, control);
  return r;
}

function choice(label, options, get, set) {
  const sel = createSelect({ label, onChange: set });
  sel.setOptions(options.map(([value, text]) => ({ value, label: text })));
  return { el: sel.el, sync: () => sel.setValue(get()) };
}

// One button that shows the current default background and opens the picker.
function backgroundControl(store, tab, override = null) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'btn bg-button';
  const swatch = document.createElement('span');
  swatch.className = 'bg-chip';
  const text = document.createElement('span');
  text.className = 'bg-button-text';
  btn.append(swatch, text);
  // A warning beside the button when a theme's own background covers this choice; its tooltip says why.
  const box = document.createElement('div');
  box.className = 'bg-control';
  const warning = createWarning();
  box.append(btn, warning.el);
  btn.addEventListener('click', () => {
    if (override) { override.open(); return; } // e.g. the Events tab: edit the selected item instead
    const { display } = store.get();
    openBackgroundPicker({
      store,
      title: 'Default background',
      theme: resolveTheme(tab === 'bible' ? display.themeIdBible : display.themeIdSongs, store),
      current: { mode: display.bgMode, color: display.bg, media_id: display.bgMedia, dim: display.bgDim, fit: display.bgFit },
      onPick: async (bg) => {
        const look = bg.mode === 'media' ? { bgMode: 'media', bgMedia: bg.media_id, bgDim: bg.dim, bgFit: bg.fit ?? 'cover' }
          : bg.mode === 'camera' ? { bgMode: 'camera', bg: bg.color, bgFit: bg.fit ?? 'cover' }
          : { bgMode: 'color', bg: bg.color };
        updateDisplay(store, look);
      },
    });
  });
  return {
    el: box,
    sync() {
      const { display, media } = store.get();
      let d = override?.describe();
      if (!d) {
        d = coveredBackground(resolveTheme(tab === 'bible' ? display.themeIdBible : display.themeIdSongs, store));
        if (!d) {
          const m = display.bgMode === 'media' ? media[display.bgMedia] : null;
          d = display.bgMode === 'camera' ? describeBackground(null, display, media) : { label: m ? m.name : `Color ${display.bg}`, color: m ? '#000000' : display.bg, image: m ? api.convertFileSrc(m.thumb ?? m.path) : null };
        }
      }
      text.textContent = d.label;
      paintSwatch(swatch, d);
      btn.disabled = !!d.disabled;
      warning.show(d.warning);
    },
  };
}

function settingSetter(store) {
  return (k, num) => (v) => {
    const display = { ...store.get().display, [k]: num ? Number(v) : v };
    saveDisplay(display);
    store.set({ display });
  };
}

// The set-once output options, shown in the Settings dialog (the right pane keeps what changes during a service).
// `section` is which ones: the 'background' ones or the 'slides' ones.
export function createOutputSettings(store, section) {
  const get = (k) => () => store.get().display[k];
  const set = settingSetter(store);
  const controls = {
    background: [
      ['Background change', choice('Background change', BG_CHANGES, get('bgTransition'), set('bgTransition'))],
      ['Background speed', choice('Background change speed', [[200, 'Fast'], [400, 'Normal'], [800, 'Slow'], [1500, 'Very slow']], get('bgTransitionMs'), set('bgTransitionMs', true))],
    ],
    slides: [
      ['Blank before songs', choice('Add a blank slide before each song in an event', [['no', 'No'], ['yes', 'Yes, in events']], get('blankBeforeSong'), set('blankBeforeSong'))],
      ['Split long verses', choice('Show long Bible verses in parts; the size is chosen in the Bible display settings', [['off', 'Off'], ['on', 'On']], () => (store.get().display.verseSplitOn ? 'on' : 'off'), (v) => updateDisplay(store, { verseSplitOn: v === 'on' }))],
    ],
  }[section];
  const body = document.createElement('div');
  for (const [label, c] of controls) body.append(row(label, c.el));
  for (const [, c] of controls) c.sync();
  return body;
}

// Builds the "Display" panel. Several instances can exist; all follow store.display.
// `background` (optional) replaces what the Background button edits, e.g. the selected run-sheet item.
// Which tabs a setting is for. The Events tab holds both songs and Bible items, so it shows everything.
const ONLY_ON = {
  'Bible version': ['bible', 'events'],
  'Book name': ['bible', 'events'],
  'Stanza numbers': ['songs', 'events'],
  'Repeat marks': ['songs', 'events'],
  'Lines per slide': ['songs', 'events'],
  'Split long verses': ['bible', 'events'],
  'Item animation': ['events'],
};

// The display settings an item can have of its own: [setting, label, choices, kinds of item it is for].
const SHOW_HIDE = [['show', 'Show'], ['hide', 'Hide']];
const TRANSLIT_CHOICES = [['off', 'Original only'], ['both', 'Original + Latin'], ['only', 'Latin only']];
const ITEM_DISPLAY = [
  ['translit', 'Transliteration', TRANSLIT_CHOICES, ['song', 'slide'], 'Song transliteration'],
  ['translitBible', 'Transliteration', TRANSLIT_CHOICES, ['bible'], 'Bible transliteration'],
  ['showVersion', 'Bible version', SHOW_HIDE, ['bible']],
  ['hideNumbers', 'Stanza numbers', SHOW_HIDE, ['song', 'slide']],
  ['hideRepeats', 'Repeat marks', SHOW_HIDE, ['song', 'slide']],
  ['maxLines', 'Lines per slide', [[0, 'All lines'], [1, '1 line'], [2, '2 lines'], [3, '3 lines'], [4, '4 lines'], [6, '6 lines']], ['song']],
  ['verseSplit', 'Split long verses', VERSE_SPLIT_CHOICES, ['bible']],
];
const NUMERIC = new Set(['maxLines', 'verseSplit']);

// Rows for the display settings that an item or an event can have of its own, each with a "same as" choice first.
// `kind`: the kind of item they are for (null: every setting, for an event). `set(key, value | null)` saves a choice.
export function displaySettingRows({ values, kind = null, sameLabel, set, splitOn = false }) {
  const box = document.createElement('div');
  for (const [key, label, options, kinds, eventLabel] of ITEM_DISPLAY) {
    if (kind != null && !kinds.includes(kind)) continue;
    if (key === 'verseSplit' && !splitOn) continue;
    const sel = createSelect({ label, onChange: (v) => set(key, v === '' ? null : NUMERIC.has(key) ? Number(v) : v) });
    sel.setOptions([{ value: '', label: sameLabel }, ...options.map(([value, text]) => ({ value: String(value), label: text }))]);
    sel.setValue(values[key] == null ? '' : String(values[key]));
    box.append(row(kind == null ? eventLabel ?? label : label, sel.el));
  }
  return box;
}

export function createDisplayPanel(store, { tab = 'songs', background = null, backgroundLabel = 'Default background', itemTransition = null, theme = null, itemTitle = null, itemDisplay = null, openThemes = () => {} } = {}) {
  const get = (k) => () => store.get().display[k];
  const set = settingSetter(store);

  const controls = [
    [backgroundLabel, backgroundControl(store, tab, background)],
    ['Book name', choice('Book name in the reference on the screen', [['own', 'Bible language'], ['english', 'English'], ['both', 'English + Bible language']], get('bookRef'), set('bookRef'))],
    ['Bible version', choice('Show the Bible version after the reference', [['show', 'Show'], ['hide', 'Hide']], get('showVersion'), set('showVersion'))],
    ['Stanza numbers', choice('Stanza numbers', [['show', 'Show'], ['hide', 'Hide']], get('hideNumbers'), set('hideNumbers'))],
    ['Repeat marks', choice('Repeat marks such as (2) or x2', [['show', 'Show'], ['hide', 'Hide']], get('hideRepeats'), set('hideRepeats'))],
    ['Lines per slide', choice('Lines per slide', [[0, 'All lines'], [1, '1 line'], [2, '2 lines'], [3, '3 lines'], [4, '4 lines'], [6, '6 lines']], get('maxLines'), set('maxLines', true))],
    ['Split long verses', choice('Show a verse in parts when its words would be smaller than this, on a 1080-pixel-high screen', VERSE_SPLIT_CHOICES.filter(([v]) => v), get('verseSplit'), set('verseSplit', true))],
  ];
  // Songs and the Bible each have their own transliteration. The Events tab holds both, so it shows both.
  const TRANSLIT = [['off', 'Original only'], ['both', 'Original + Latin'], ['only', 'Latin only']];
  const songTranslit = choice('Song transliteration', TRANSLIT, get('translit'), set('translit'));
  const bibleTranslit = choice('Bible transliteration', TRANSLIT, get('translitBible'), set('translitBible'));
  controls.splice(1, 0, ...(tab === 'events' ? [['Song transliteration', songTranslit], ['Bible transliteration', bibleTranslit]] : [['Transliteration', tab === 'bible' ? bibleTranslit : songTranslit]]));
  // Theme: on Songs and Bible, the tab's own (or the default one, which is set in the Themes tab); on the Events tab, the selected item's own choice.
  {
    const tabKey = tab === 'bible' ? 'themeIdBible' : 'themeIdSongs';
    const sel = createSelect({
      label: theme ? 'Theme for this item' : tab === 'bible' ? 'Theme for the Bible' : 'Theme for songs',
      onChange: (v) => (theme ? theme.set(v === '' ? null : v) : updateDisplay(store, { [tabKey]: v === '' ? null : v })),
    });
    const edit = document.createElement('button');
    edit.type = 'button';
    edit.className = 'btn small';
    edit.textContent = 'Edit themes';
    edit.addEventListener('click', openThemes);
    const wrap = document.createElement('div');
    wrap.className = 'theme-row';
    wrap.append(sel.el, edit);
    controls.splice(1, 0, [theme ? 'Item theme' : tab === 'bible' ? 'Theme for the Bible' : 'Theme for songs', {
      el: wrap,
      sync() {
        const list = store.get().themeList.map((t) => ({ value: t.id, label: t.name, icon: () => themeSwatch(t, store) }));
        sel.setOptions(theme ? [{ value: '', label: 'Same as the event' }, ...list] : [{ value: '', label: 'Same as default' }, ...list]);
        sel.setValue(theme ? theme.get() ?? '' : store.get().display[tabKey] ?? '');
        sel.el.disabled = theme ? theme.disabled() : false;
      },
    }]);
  }
  if (itemTransition) {
    // Events tab: the selected run-sheet item can use its own animation instead of the theme's.
    const sel = createSelect({ label: 'Animation for this item', onChange: (v) => itemTransition.set(v === '' ? null : v) });
    const at = controls.findIndex(([label]) => label === 'Lines per slide') + 1;
    sel.setOptions([['', 'Same as theme'], ...TEXT_ANIMATIONS].map(([value, label]) => ({ value, label })));
    controls.splice(at, 0, ['Item animation', { el: sel.el, sync() { sel.setValue(itemTransition.get() ?? ''); sel.el.disabled = itemTransition.disabled(); } }]);
  }

  const shown = controls.filter(([label]) => !ONLY_ON[label] || ONLY_ON[label].includes(tab));
  const body = document.createElement('div');
  body.className = 'settings';
  // On the Events tab the panel holds only what the selected item (or section) has of its own; the defaults for every item
  // are in the display settings of the Songs and Bible tabs. With nothing selected there is a line saying so.
  const ITEM_ROWS = [backgroundLabel, 'Item theme', 'Item animation'];
  let itemHeading = null;
  let itemBox = null;
  let noItem = null;
  let drawItemDisplay = () => {};
  if (tab === 'events' && itemTitle) {
    itemHeading = document.createElement('div');
    itemHeading.className = 'form-section';
    itemBox = document.createElement('div');
    for (const [label, c] of shown.filter(([l]) => ITEM_ROWS.includes(l))) itemBox.append(row(label, c.el));
    // The display settings the selected item can have of its own, for the kind of item it is.
    const own = document.createElement('div');
    itemBox.append(own);
    drawItemDisplay = () => {
      own.replaceChildren(displaySettingRows({ values: itemDisplay?.get() ?? {}, kind: itemDisplay?.kind() ?? 'none', sameLabel: 'Same as the event', set: (k, v) => itemDisplay.set(k, v), splitOn: store.get().display.verseSplitOn }));
    };
    // The defaults for every item are not repeated here: they are in the Songs and Bible tabs' display settings.
    noItem = document.createElement('div');
    noItem.className = 'form-hint';
    noItem.textContent = 'Select an item or a section to change its settings.';
    body.append(itemHeading, itemBox, noItem);
  } else {
    for (const [label, c] of shown) body.append(row(label, c.el));
  }

  const sync = () => {
    if (itemHeading) {
      const title = itemTitle();
      itemHeading.hidden = itemBox.hidden = !title;
      noItem.hidden = !!title;
      itemHeading.textContent = title ?? '';
      drawItemDisplay();
    }
    for (const [label, c] of shown) {
      c.sync();
      if (label === 'Split long verses' && c.el.parentElement) c.el.parentElement.hidden = !store.get().display.verseSplitOn;
    }
  };
  store.subscribe((_, changed) => { if (changed.includes('display') || changed.includes('media') || changed.includes('themeList')) sync(); });
  background?.onChange(sync);
  sync();
  return body;
}
