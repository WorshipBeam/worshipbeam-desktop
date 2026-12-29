import * as api from './api.js';
import { on } from './shortcuts.js';
import { createListbox } from './components/listbox.js';
import { createSelect } from './components/select.js';
import { colorControl, BG_PRESETS, FG_PRESETS } from './components/color-control.js';
import { createCanvasEditor } from './components/canvas-editor.js';
import { openModal } from './components/modal.js';
import { el, input, textarea, confirmDialog, checkbox } from './components/form.js';
import { icon, grip } from './icons.js';
import { createFontSelect } from './components/font-select.js';
import { createMonitor } from './monitor.js';
import { loadThemes, loadDesigns, enrichTheme } from './theme.js';
import { loadMedia } from './media.js';
import { themeSwatch } from './theme-swatch.js';
import { getJson, setJson } from './prefs.js';
import { openMediaPicker } from './media-picker.js';
import { updateDisplay, TEXT_ANIMATIONS, BAR_ANIMATIONS } from './display.js';
import { createHelp } from './components/help.js';
import { blankLayer, fontStack, canSpace } from './render.js';
import { showError } from './components/error-dialog.js';
import { renameInList } from './components/inline-rename.js';
import { attachContextMenu } from './components/context-menu.js';

const SAMPLE_INFO = {
  title: 'Amazing Grace',
  eventName: 'Sunday service',
  eventDate: new Date().toISOString().slice(0, 10),
  key: 'G',
  next: { lines: [{ text: 'How sweet the sound', lang: 'en' }, { text: 'That saved a wretch like me', lang: 'en' }] },
  timer: { type: 'timer', mode: 'down', target: null, running: false, endsAt: null, remainingMs: 272000, startedAt: null, elapsedMs: 0 },
};

// What each kind of layer is called and drawn as in the layers list.
const KINDS = {
  group: ['Group', 'folder'],
  lyrics: ['Lyrics / verses', 'music'],
  translit: ['Transliteration', 'languages'],
  reference: ['Reference', 'book'],
  title: ['Title', 'heading'],
  next: ['Next slide', 'skip-forward'],
  key: ['Song key', 'music'],
  clock: ['Clock', 'clock'],
  timer: ['Service timer', 'timer'],
  text: ['Text', 'type'],
  marquee: ['Scrolling text', 'move-horizontal'],
  image: ['Image', 'image'],
  shape: ['Shape', 'square'],
  qr: ['QR code', 'qr-code'],
};
const SHAPES = { rectangle: ['Rectangle', 'square'], ellipse: ['Ellipse', 'circle'], triangle: ['Triangle', 'triangle'], line: ['Line', 'minus'], arrow: ['Arrow', 'arrow-right'] };
const TEXT_KINDS = ['lyrics', 'translit', 'reference', 'title', 'next', 'key', 'clock', 'timer', 'text', 'marquee'];
// The layers a designed slide can have: the others show a song or a verse.
const DESIGN_KINDS = ['group', 'clock', 'timer', 'text', 'image', 'shape', 'qr'];
const MAX_LAYERS = 60;
const HISTORY_CHARS = 4_000_000;
const MAX_SLIDES = 50; // a design (the same limit as the Rust side)
const MAX_CHILDREN = 8;

const ADD_OPTIONS = [
  ['group', 'Group'], ['lyrics', 'Lyrics / verses'], ['translit', 'Transliteration'], ['reference', 'Reference'],
  ['title', 'Title'], ['next', 'Next slide'], ['key', 'Song key'], ['clock', 'Clock'], ['timer', 'Service timer'], ['text', 'Text'], ['marquee', 'Scrolling text'], ['image', 'Image…'], ['qr', 'QR code'],
  ['shape:rectangle', 'Rectangle'], ['shape:ellipse', 'Ellipse'], ['shape:triangle', 'Triangle'], ['shape:line', 'Line'], ['shape:arrow', 'Arrow'],
];

// A new layer's starting values (on top of the backend's defaults, see blankLayer).
const START = {
  group: { x: 10, y: 10, w: 60, h: 40, fill_mode: 'none', size_mode: 'auto' },
  lyrics: { x: 5, y: 8, w: 90, h: 50, fill_mode: 'none', size_mode: 'auto' },
  translit: { x: 5, y: 60, w: 90, h: 16, fill_mode: 'none', size_mode: 'auto', scale: 62, opacity: 80 },
  reference: { x: 5, y: 80, w: 90, h: 10, fill_mode: 'none', size_mode: 'auto', scale: 50, opacity: 85 },
  title: { x: 28, y: 3, w: 44, h: 8, fill_mode: 'none', size: 3.5, weight: 500, align: 'center' },
  next: { x: 3, y: 72, w: 94, h: 24, fill_mode: 'none', size: 4, weight: 400, text: 'Next', align: 'left', valign: 'top' },
  key: { x: 78, y: 12, w: 19, h: 7, fill_mode: 'none', size: 3.5, weight: 500, text: 'Key', align: 'right' },
  clock: { x: 78, y: 3, w: 19, h: 8, fill_mode: 'none', size: 5, weight: 700, align: 'right' },
  timer: { x: 3, y: 3, w: 20, h: 8, fill_mode: 'none', size: 5, weight: 700, align: 'left' },
  text: { x: 30, y: 4, w: 40, h: 10, fill_mode: 'none', text: 'Your text', size: 5, weight: 700, align: 'center' },
  marquee: { x: 0, y: 88, w: 100, h: 10, fill_mode: 'none', text: 'Your text', size: 5, weight: 700, opacity: 60 },
  image: { x: 3, y: 3, w: 16, h: 16, fill_mode: 'none' },
  qr: { x: 78, y: 62, w: 16, h: 28.4, fill_mode: 'solid', fill: '#ffffff', color: '#000000', pad: 1.2, radius: 8, text: 'https://' },
  shape: {},
};
const START_SHAPE = {
  rectangle: { x: 30, y: 40, w: 40, h: 20 },
  ellipse: { x: 35, y: 35, w: 30, h: 30 },
  triangle: { x: 35, y: 30, w: 30, h: 40 },
  line: { x: 20, y: 49, w: 60, h: 2, fill: '#ffffff', border_width: 6 },
  arrow: { x: 20, y: 46, w: 40, h: 8, fill: '#ffffff', border_width: 6 },
};

const clone = (o) => JSON.parse(JSON.stringify(o));

// Copied layers wait here, so they can be pasted into another theme too. `child`: it was copied out of a group.
let layerClipboard = [];
let pasteCount = 0;

// `help` (optional): a "?" next to the label with this text, or a function that returns it when the tooltip opens.
const row = (label, control, help = null) => {
  const r = el('div', 'setting-row');
  const name = el('span', 'setting-label', label);
  if (help) name.append(createHelp(help));
  r.append(name, control);
  return r;
};
const section = (title, help = null) => {
  const s = el('div', 'form-section', title);
  if (help) s.append(createHelp(help));
  return s;
};
const hint = (text) => el('div', 'form-hint', text);

// Theme editor: the themes and the selected theme's layers on the left, a slide-style canvas in the middle, and
// the properties of the selected layer on the right. The canvas draws with the same stage code as the projector.
// Every change is saved straight away.
// With mode 'design' the same editor works on designed slides (a background and layers for one slide of an event): its
// own list, its own pane ids (prefixed dz-) and only the layers that need no song or verse.
export function createThemeView({ store, mode = 'theme' }) {
  const design = mode === 'design';
  const $ = (id) => document.getElementById((design ? 'dz-' : '') + id);
  const listKey = design ? 'designList' : 'themeList';
  const mapKey = design ? 'designs' : 'themes';
  const rows = () => store.get()[listKey];
  const byId = () => store.get()[mapKey];
  const load = design ? loadDesigns : loadThemes;
  const noun = design ? 'slide' : 'theme';     // as the .wbslide and .wbtheme files call them
  const listNoun = design ? 'design' : 'theme'; // what the list on the left holds
  let currentId = null;
  let locked = false;         // the theme comes from a newer version of the app: it is shown, not changed
  let draft = null;           // the theme being edited: the slide `slideAt` of `deck`
  let deck = [];              // every slide of the design being edited (a theme has just one)
  let slideAt = 0;
  let name = '';
  let selected = null;        // the id of the main selected layer
  let picks = new Set();      // every selected layer (a click selects one; Shift or Ctrl/Cmd+click adds more)
  let cursor = null;          // the end of a Shift+arrow range
  let justDragged = false;
  let history = [];
  let hIndex = -1;
  let saving = Promise.resolve();
  let posInputs = {};
  const collapsed = new Set(); // groups folded shut in the layers list
  const monitor = createMonitor($('theme-preview'), { scroll: true, video: true }); // the editor's preview shows scrolling text moving and plays a background video

  const defaultId = () => (design ? null : store.get().display.themeId ?? rows()[0]?.id);

  // ----- theme list -----
  let themePicks = new Set(); // several themes selected (Shift or Ctrl/Cmd+click), for deleting them together
  let query = ''; // what the search box above the list holds
  const norm = (text) => text.normalize('NFC').toLowerCase();
  // The themes the list shows: all of them, or the ones whose name holds what was typed.
  const shown = () => {
    const q = norm(query.trim());
    return q ? rows().filter((t) => norm(t.name).includes(q)) : rows();
  };

  const themeList = createListbox({
    label: design ? 'Designs' : 'Themes',
    getLabel: (t) => t.name,
    renderRow(r, t) {
      r.classList.toggle('multi', themePicks.size > 1 && themePicks.has(t.id));
      r.append(themeSwatch(t, store, { design }), el('span', 'grow', t.name));
      if (t.newer) {
        const mark = el('span', 'compat-mark');
        mark.setAttribute('role', 'img');
        mark.setAttribute('aria-label', 'Made with a newer version');
        mark.title = 'Made with a newer version of WorshipBeam';
        mark.append(icon('triangle-alert', 14));
        r.append(mark);
      }
      if (!design && t.id === defaultId()) r.append(el('span', 'dim', 'default'));
    },
    onSelect: async (t) => {
      if (themePicks.size) { themePicks.clear(); markThemes(); }
      if (t.id === currentId) return;
      if (await confirmLeave()) { choose(t.id); return; }
      const i = themeList.items.findIndex((x) => x.id === currentId);
      if (i >= 0) themeList.select(i, { notify: false }); // stay on the theme being edited
    },
  });
  $('themes-list-body').append(themeList.el);
  const searchBox = input('', '', design ? 'Search designs' : 'Search themes');
  searchBox.classList.add('mb-search');
  searchBox.setAttribute('aria-label', design ? 'Search designs' : 'Search themes');
  const searchRow = el('div', 'mb-search-row');
  searchRow.append(searchBox);
  $('themes-list-body').before(searchRow);
  searchBox.addEventListener('input', () => { query = searchBox.value; showList(); });
  searchBox.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && query) { e.preventDefault(); e.stopPropagation(); searchBox.value = ''; query = ''; showList(); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); themeList.focus(); }
  });

  function markThemes() {
    themeList.items.forEach((t, n) => themeList.markRow(n, 'multi', themePicks.size > 1 && themePicks.has(t.id)));
    syncTools();
  }

  // Shift+click selects a range, Ctrl/Cmd+click adds or removes one. The theme being edited does not change.
  themeList.el.addEventListener('click', (ev) => {
    const rowEl = ev.target.closest('.row');
    if (!rowEl || !(ev.shiftKey || ev.metaKey || ev.ctrlKey)) return;
    ev.stopPropagation();
    themeList.focus();
    const items = themeList.items;
    const index = Number(rowEl.dataset.index);
    const id = items[index].id;
    if (ev.shiftKey) {
      const a = Math.max(0, items.findIndex((t) => t.id === currentId));
      themePicks = new Set(items.slice(Math.min(a, index), Math.max(a, index) + 1).map((t) => t.id));
    } else {
      if (themePicks.size < 2) themePicks = new Set([currentId]);
      if (themePicks.has(id) && id !== currentId) themePicks.delete(id);
      else themePicks.add(id);
    }
    markThemes();
  }, true);

  // ----- finding layers -----
  const find = (id) => {
    for (const l of draft?.layers ?? []) {
      if (l.id === id) return { layer: l, parent: null };
      const c = l.children.find((x) => x.id === id);
      if (c) return { layer: c, parent: l };
    }
    return null;
  };
  const layerOf = (id) => find(id)?.layer;
  const topOf = (id) => { const f = find(id); return f?.parent ?? f?.layer ?? null; }; // what shows on the canvas
  const allLayers = () => (draft?.layers ?? []).flatMap((l) => [l, ...l.children]);
  const nameOf = (l) => {
    if (l.name) return l.name;
    if (l.kind === 'text') return `Text: ${l.text.split('\n')[0] || '(empty)'}`;
    if (l.kind === 'marquee' && l.marquee_from === 'text') return `Scrolling: ${l.text.split('\n')[0] || '(empty)'}`;
    if (l.kind === 'image') return `Image: ${store.get().media[l.media_id]?.name ?? '(none chosen)'}`;
    if (l.kind === 'qr') return `QR code: ${l.text.trim() || '(empty)'}`;
    if (l.kind === 'shape') return SHAPES[l.shape][0];
    return KINDS[l.kind][0];
  };
  const iconOf = (l) => (l.kind === 'shape' ? SHAPES[l.shape][1] : KINDS[l.kind][1]);
  const firstId = () => draft?.layers.at(-1)?.id ?? null;

  function nextId() {
    const used = new Set(allLayers().map((l) => l.id));
    let i = 1;
    while (used.has(`l${i}`)) i++;
    return `l${i}`;
  }

  // ----- canvas -----
  function canvasItems() {
    if (!draft) return [];
    return draft.layers.filter((l) => l.visible && !l.locked).map((l) => ({ id: l.id, label: nameOf(l), x: l.x, y: l.y, w: l.w, h: l.h, r: l.rotation }));
  }

  const canvas = createCanvasEditor({
    box: $('theme-canvas-wrap'),
    getItems: canvasItems,
    onChange(id, r) {
      Object.assign(layerOf(id), r);
      drawPreview();
      syncPosition();
    },
    onCommit: () => commit(),
    onSelect: (ids, primary) => selectFromCanvas(ids, primary),
    onDelete: (id) => removeLayer(id),
    onDuplicate: (id) => duplicateLayer(id),
    onCopy: (id) => copyLayers(id),
    onPaste: () => pasteLayers(),
    onUndo: () => undo(),
    onRedo: () => redo(),
    onEditText(id) {
      const l = layerOf(id);
      if (!l || l.kind !== 'text' || l.locked) return;
      // The text is typed where it sits: the box takes the layer's own look, sized for the canvas as it is on screen.
      const H = $('theme-canvas-wrap').clientHeight;
      const px = (v) => `${Math.round(v * 100) / 100}px`;
      const fitted = monitor.fittedSize(id); // read before the text steps aside: an automatic size depends on the text
      editingId = id;
      drawPreview(); // the layer's own text steps aside, so the two are never on top of each other
      canvas.editText(id, {
        value: l.text,
        style: {
          fontFamily: fontStack(l.font ?? draft.font),
          fontSize: px(fitted ? H * fitted : (H * l.size) / 100), // the size the layer was drawn at, shrunk or automatic included
          fontWeight: String(l.weight ?? draft.weight),
          color: l.color ?? draft.color,
          textAlign: l.align ?? draft.align,
          lineHeight: String(l.line_height ?? draft.line_height),
          textTransform: { upper: 'uppercase', lower: 'lowercase' }[l.text_case] ?? 'none',
          letterSpacing: l.letter_spacing ? `${l.letter_spacing}em` : null,
          allScripts: !!l.space_all_scripts,
          canSpace,
          alignItems: { top: 'flex-start', middle: 'center', bottom: 'flex-end' }[l.valign ?? 'middle'],
          padding: l.pad ? px((H * l.pad) / 100) : '0',
        },
        onInput(v) { l.text = v; renderLayers(); },
        onDone() { editingId = null; changed(); renderPanel(); },
      });
    },
  });

  // While a layer's text is typed on the canvas, the preview keeps its box but not its text.
  function withoutEditedText(theme) {
    const l = editingId && theme.layers.find((x) => x.id === editingId);
    if (l) l.text = '\u200b';
    return theme;
  }

  // Nothing to edit (the last slide was deleted): the canvas and the panels are emptied.
  function showNone() {
    lock(false);
    deck = [];
    slideAt = 0;
    draft = null;
    renderSlides();
    selected = null;
    picks = new Set();
    history = [];
    hIndex = -1;
    renderLayers();
    renderPanel();
    canvas.refresh();
    drawPreview();
    syncTools();
  }

  let editingId = null; // the text layer being typed into on the canvas

  function drawPreview(animate) {
    if (!draft) {
      monitor.render({ columns: [], widget: null, background: { kind: 'color', color: '#000000' }, theme: { font: 'sans', weight: 500, color: '#ffffff', align: 'center', shadow: 'none', line_height: 1.5, transition: 'none', transition_ms: 0, background: { mode: 'inherit' }, layers: [] }, transition: null, info: SAMPLE_INFO, black: false, display: store.get().display }, { animate: false });
      return;
    }
    monitor.render(previewState(design ? [] : [{ ref: '', lines: [{ text: ' ', lang: 'en' }] }], design ? null : layerNames()), animate ? { animate: true } : undefined);
    syncMarks(); // the layers may have moved: an outlined layer inside a group follows
  }

  // The preview shows each text layer's name instead of sample text, so every layer can be seen and found.
  function layerNames() {
    const names = {};
    const walk = (list) => { for (const l of list) { names[l.id] = nameOf(l); if (l.children?.length) walk(l.children); } };
    walk(draft.layers);
    return names;
  }

  function previewState(columns, labels = null) {
    const { display } = store.get();
    return {
      columns,
      labels,
      widget: null,
      background: { kind: 'color', color: 'transparent' }, // not the background chosen in Songs or Settings: the editor shows the theme alone, on a checkerboard
      theme: withoutEditedText(enrichTheme(draft, store)),
      transition: null,
      info: SAMPLE_INFO,
      black: false,
      display,
    };
  }

  // Changing the transition shows it once: the preview is cleared, then the sample comes in the way it will on the screen.
  // A designed slide has no sample text to bring in, so it is only redrawn.
  function playTransitionPreview() {
    if (!draft) return;
    monitor.render(previewState([]), { animate: false }); // cleared at once: the old text must not fade out over the new
    drawPreview(true);
  }

  // ----- saving and undo -----
  function note(text, bad = false) {
    if (bad) { showError(text); return; }
    $('theme-status').textContent = text;
    $('theme-status').hidden = !text;
    $('theme-status').classList.toggle('bad', bad);
  }

  // Edits change only the draft and the preview here. The theme (and the live output) changes when Save is pressed.
  let dirty = false;
  function syncSave() {
    $('btn-theme-save').disabled = !dirty;
    $('btn-theme-revert').disabled = !dirty;
    $('theme-unsaved').hidden = !dirty;
  }
  function save() {
    if (locked) return;
    dirty = true;
    syncSave();
  }

  function flushSave() {
    if (!draft || !currentId || !dirty) return saving;
    dirty = false;
    syncSave();
    const id = currentId;
    const snapshot = clone(deck);
    const title = name;
    saving = saving.then(async () => {
      try {
        await (design ? api.updateDesign : api.updateTheme)(id, title, design ? snapshot : snapshot[0]);
        note('');
        // The live output follows if this theme is on screen. Only this theme changed, so there is no need to
        // fetch every theme again.
        const map = byId();
        if (map[id]) {
          const row = design ? { ...map[id], name: title, slides: snapshot } : { ...map[id], name: title, theme: snapshot[0] };
          store.set({ [mapKey]: { ...map, [id]: row }, [listKey]: rows().map((t) => (t.id === id ? row : t)) });
        }
      } catch (e) {
        if (currentId === id) { dirty = true; syncSave(); }
        note(String(e), true);
      }
    });
    return saving;
  }
  window.addEventListener('pagehide', () => { flushSave(); });

  // Asks what to do with unsaved changes before the theme is left. Resolves true when it is fine to go on.
  function confirmLeave() {
    if (!dirty) return Promise.resolve(true);
    return new Promise((resolve) => {
      let answered = false;
      const answer = (value, close) => { answered = true; resolve(value); close(); };
      openModal({
        title: 'Unsaved changes',
        build(body) {
          body.append(el('div', 'confirm-text', `Save the changes to "${name}" before leaving it?`));
        },
        onClose: () => { if (!answered) resolve(false); },
        actions: [
          { label: 'Cancel', onClick: (close) => answer(false, close) },
          { label: 'Discard', onClick: (close) => answer(true, close) },
          { label: 'Save', primary: true, onClick: (close) => { flushSave().then(() => answer(true, close)); } },
        ],
      });
    });
  }

  const snapshotKey = () => JSON.stringify({ name, deck, at: slideAt });

  function pushHistory() {
    const key = snapshotKey();
    if (history[hIndex] === key) return;
    history = history.slice(0, hIndex + 1);
    history.push(key);
    // A design keeps every slide in each entry, so the history is also capped by size (about 8 MB of text).
    let size = history.reduce((n, k) => n + k.length, 0);
    while (history.length > 2 && (history.length > 100 || size > HISTORY_CHARS)) size -= history.shift().length;
    hIndex = history.length - 1;
    syncTools();
  }

  function commit() {
    pushHistory();
    save();
    renderSlides();
  }

  function restore(key) {
    const s = JSON.parse(key);
    name = s.name;
    deck = s.deck;
    slideAt = Math.min(s.at, deck.length - 1);
    draft = deck[slideAt];
    renderSlides();
    if (selected && !find(selected)) selected = firstId();
    picks = new Set(selected ? [selected] : []);
    renderPanel();
    renderLayers();
    drawPreview();
    canvas.refresh();
    syncTools();
    save();
  }

  function undo() {
    if (hIndex > 0) restore(history[--hIndex]);
  }
  function redo() {
    if (hIndex < history.length - 1) restore(history[++hIndex]);
  }

  // After any edit made in the form.
  // A QR code's squares are made by the backend from the layer's text. This asks for them for every QR layer whose text they
  // were not made from yet (a new layer, a typed change, a paste, an undo), and writes them on that layer, not on whatever is selected then.
  const qrFor = new WeakMap(); // layer -> the text its squares were asked for
  function syncQr() {
    for (const layer of allLayers()) {
      if (layer.kind !== 'qr' || qrFor.get(layer) === layer.text) continue;
      const text = layer.text;
      qrFor.set(layer, text);
      const set = (q) => { if (layer.text === text && layer.qr !== q) { layer.qr = q; changed(); } };
      api.qrSquares(text).then(set).catch((e) => { set(''); if (layer.text === text) note(String(e), true); });
    }
  }

  function changed(redraw = true) {
    syncQr();
    if (redraw) drawPreview();
    canvas.refresh();
    renderLayers();
    commit();
  }

  // ----- form controls (each edits `getObj()[key]`; getObj is re-read each time so undo cannot leave a stale object) -----
  // `inherit` (a function giving the value to show when the field is empty) makes the field optional: empty means
  // "same as the theme" and is stored as null; a "Same as theme" button empties it.
  function num(getObj, key, { min, max, step = 1, unit = '', range = null, inherit = null, fallback = null, rebuild = false, play = false, resetTitle = 'Use the value of the theme', resetLabel = 'Same as theme' }) {
    const box = el('div', 'number-field');
    const shown = () => { const v = getObj()[key] ?? (fallback ? fallback() : null); return v == null ? '' : String(v); }; // a layer with no value of its own shows the one it follows
    const field = input('', shown(), inherit ? String(inherit()) : '');
    field.inputMode = 'decimal';
    field.setAttribute('aria-label', key);
    const current = () => { const v = parseFloat(field.value); return Number.isFinite(v) ? v : inherit ? Number(inherit()) : NaN; }; // 0 is a value too
    const done = () => { if (play && !design) { changed(false); playTransitionPreview(); } else changed(); };
    const apply = (v) => {
      if (inherit && field.value.trim() === '' && v !== v) { getObj()[key] = null; done(); if (rebuild) renderPanel(); return; } // emptied
      if (!Number.isFinite(v)) { field.value = shown(); return; }
      const [lo, hi] = range ? range(getObj()) : [min, max];
      v = Math.round(Math.min(hi, Math.max(lo, Math.round(v / step) * step)) * 100) / 100;
      getObj()[key] = v;
      field.value = String(v);
      done();
      if (rebuild) renderPanel();
    };
    field.addEventListener('change', () => apply(parseFloat(field.value)));
    field.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        e.preventDefault();
        apply(current() + (e.key === 'ArrowUp' ? step : -step) * (e.shiftKey ? 5 : 1));
      }
    });
    box.append(field, el('span', 'hint', unit));
    if (inherit) {
      const reset = button(resetLabel, () => { field.value = ''; getObj()[key] = null; done(); }, { title: resetTitle });
      box.append(reset);
    }
    return { el: box, field };
  }

  const position = (getRect) => ['x', 'y', 'w', 'h'].map((k, i) => {
    const label = ['Left', 'Top', 'Width', 'Height'][i];
    // A layer may be placed anywhere within these limits, even entirely off the screen (the same as dragging, and the saved theme's).
    const range = i < 2 ? () => [-100, 100] : () => [0.5, 100];
    const n = num(getRect, k, { min: -100, max: 100, step: 0.5, unit: '%', range });
    posInputs[k] = { field: n.field, getRect };
    return row(label, n.el);
  });

  // Keeps the position fields in step while the layer is dragged on the canvas.
  function syncPosition() {
    for (const [k, { field, getRect }] of Object.entries(posInputs)) field.value = String(getRect()[k]);
  }

  // nullable: adds a "Same as theme" choice that stores null.
  function choice(label, getObj, key, options, { numeric = false, rebuild = false, nullable = false, fallback = undefined, play = false, inheritLabel = 'Same as theme' } = {}) {
    const sel = createSelect({
      label,
      onChange: (v) => {
        getObj()[key] = nullable && v === '' ? null : numeric ? Number(v) : v === 'true' ? true : v === 'false' ? false : v;
        if (play && !design) { changed(false); playTransitionPreview(); } else changed();
        if (rebuild) renderPanel();
      },
    });
    sel.setOptions([...(nullable ? [['', inheritLabel]] : []), ...options].map(([value, text]) => ({ value, label: text })));
    sel.setValue(getObj()[key] ?? fallback ?? (nullable ? '' : undefined));
    return sel.el;
  }

  const yesNo = (label, getObj, key, rebuild = false) => choice(label, getObj, key, [[false, 'No'], [true, 'Yes']], { rebuild });

  function color(label, getObj, key, presets, optional = null, { alpha = false, rebuild = false, fallback = null } = {}) {
    const cc = colorControl(presets, label, () => getObj()[key] ?? fallback, (hex) => { getObj()[key] = hex; cc.sync(); changed(); if (rebuild) renderPanel(); }, { alpha });
    const wrap = el('div', 'color-optional');
    if (optional) {
      const none = el('button', 'btn small', optional);
      none.type = 'button';
      none.addEventListener('click', () => { getObj()[key] = null; cc.sync(); changed(); if (rebuild) renderPanel(); });
      const base = cc.sync;
      cc.sync = () => { base(); none.setAttribute('aria-pressed', String(getObj()[key] == null)); };
      wrap.append(none);
    }
    wrap.append(cc.el);
    cc.sync();
    return wrap;
  }

  const button = (label, onClick, { title = '' } = {}) => {
    const b = el('button', 'btn small', label);
    b.type = 'button';
    if (title) b.title = title;
    b.addEventListener('click', onClick);
    return b;
  };

  // ----- the slides of a design -----
  // A design is one or more slides, each with its own background and layers. `deck` holds them all and `draft` is the one on
  // the canvas. Undo and redo cover the whole design, so adding or moving a slide can be undone too.
  const slidesHost = design ? $('slides-host') : null;
  let slideList = null;
  const slideButtons = {};
  const firstTextOf = (slide) => {
    const walk = (layers) => {
      for (const l of layers) {
        if (l.kind === 'text' && l.text.trim()) return l.text.trim().split('\n')[0];
        const inner = walk(l.children ?? []);
        if (inner) return inner;
      }
      return '';
    };
    return walk([...slide.layers].reverse()); // the top layer is last in the list
  };
  if (design) {
    slidesHost.append(el('div', 'layers-head', 'Slides in this design'));
    const tools = el('div', 'layers-tools');
    Object.assign(slideButtons, {
      add: button('Add', () => addSlide(), { title: 'Add a slide after this one, with the same background' }),
    });
    tools.append(...Object.values(slideButtons));
    slidesHost.append(tools);
    slideList = createListbox({
      label: 'Slides in this design',
      pageKeys: false,
      getLabel: (s) => firstTextOf(s),
      renderRow(r, s, i) {
        const text = firstTextOf(s);
        const line = el('span', 'slide-row');
        line.append(...(deck.length > 1 ? [grip()] : []), el('span', 'slide-num', String(i + 1)), el('span', `slide-text${text ? '' : ' dim'}`, text || '(no text)'));
        r.append(line);
      },
      onSelect: (_, i) => { if (i !== slideAt) selectSlide(i); },
      onReorder: (from, to) => moveSlide(from, to),
    });
    attachContextMenu(slideList, {
      build: (_, i) => [
        { label: 'Add slide', disabled: deck.length >= MAX_SLIDES, onClick: addSlide },
        { label: 'Duplicate', disabled: deck.length >= MAX_SLIDES, onClick: duplicateSlide },
        'separator',
        { label: 'Move up', disabled: i === 0, onClick: () => stepSlide(-1) },
        { label: 'Move down', disabled: i === deck.length - 1, onClick: () => stepSlide(1) },
        'separator',
        { label: 'Delete', disabled: deck.length < 2, onClick: removeSlide },
      ],
    });
    const box = el('div', 'slides-list');
    box.append(slideList.el);
    slidesHost.append(box);
  }

  function renderSlides() {
    if (!design) return;
    slidesHost.hidden = !deck.length;
    $('split-slides').hidden = !deck.length;
    slideList.setItems(deck, { keepSelection: true });
    if (deck.length) slideList.select(slideAt, { notify: false });
    syncSlideTools();
  }

  function syncSlideTools() {
    if (!design) return;
    slideButtons.add.disabled = !draft || deck.length >= MAX_SLIDES;
  }

  // Shows another slide of the design on the canvas.
  function selectSlide(i) {
    if (i < 0 || i >= deck.length) return;
    slideAt = i;
    draft = deck[i];
    editingId = null;
    selected = null;
    picks = new Set();
    cursor = null;
    renderSlides();
    renderLayers();
    renderPanel();
    drawPreview();
    canvas.refresh();
    syncTools();
  }

  function addSlide() {
    if (!draft) return;
    if (deck.length >= MAX_SLIDES) { note(`A design can have at most ${MAX_SLIDES} slides.`, true); return; }
    deck.splice(slideAt + 1, 0, { ...clone(draft), layers: [] }); // the same background, ready for new layers
    slideAt += 1;
    draft = deck[slideAt];
    afterSlideChange();
  }

  function duplicateSlide() {
    if (!draft) return;
    if (deck.length >= MAX_SLIDES) { note(`A design can have at most ${MAX_SLIDES} slides.`, true); return; }
    deck.splice(slideAt + 1, 0, clone(draft));
    slideAt += 1;
    draft = deck[slideAt];
    afterSlideChange();
  }

  function removeSlide() {
    if (deck.length < 2) return;
    deck.splice(slideAt, 1);
    slideAt = Math.min(slideAt, deck.length - 1);
    draft = deck[slideAt];
    afterSlideChange();
  }

  function moveSlide(from, to) {
    if (from === to || to < 0 || to >= deck.length) return;
    const [moved] = deck.splice(from, 1);
    deck.splice(to, 0, moved);
    slideAt = to;
    draft = deck[slideAt];
    afterSlideChange();
  }
  const stepSlide = (by) => moveSlide(slideAt, slideAt + by);

  // After slides were added, removed or moved: the new current slide is shown, and the change can be undone.
  function afterSlideChange() {
    editingId = null;
    selected = null;
    picks = new Set();
    cursor = null;
    renderLayers();
    renderPanel();
    drawPreview();
    canvas.refresh();
    commit();
    syncTools();
    slideList.focus();
  }

  // ----- the layers list -----
  const layersHost = $('layers-host');
  layersHost.append(el('div', 'layers-head', 'Layers'));
  const layerTools = el('div', 'layers-tools');
  const toolButtons = {
    group: button('Group', () => groupLayer(selected), { title: 'Put the selected layers in one new group' }),
    ungroup: button('Ungroup', () => ungroupLayer(selected), { title: 'Dissolve the group, or take the selected layer out of it' }),
  };
  layerTools.append(...Object.values(toolButtons));
  layersHost.append(layerTools);

  const layerList = createListbox({
    label: 'Layers',
    getLabel: (e) => nameOf(e.layer),
    renderRow(r, e) {
      const l = e.layer;
      const wrap = el('div', 'layer-row');
      wrap.style.paddingLeft = `${e.depth * 14}px`;
      if (l.kind === 'group') {
        const fold = el('span', 'layer-toggle layer-fold');
        fold.dataset.act = 'fold';
        fold.title = collapsed.has(l.id) ? 'Show the group' : 'Hide the group\'s layers';
        fold.append(icon(collapsed.has(l.id) ? 'chevron-right' : 'chevron-down', 14));
        wrap.append(fold);
      } else if (draft?.layers.some((x) => x.kind === 'group')) {
        wrap.append(el('span', 'layer-fold-gap')); // the width of the fold arrow, so every row's icon lines up
      }
      const label = el('span', 'layer-name', nameOf(l));
      const lock = el('span', 'layer-toggle');
      lock.dataset.act = 'lock';
      lock.title = l.locked ? 'Unlock' : 'Lock';
      lock.append(icon(l.locked ? 'lock' : 'unlock', 14));
      const eye = el('span', 'layer-toggle');
      eye.dataset.act = 'eye';
      eye.title = l.visible ? 'Hide' : 'Show';
      eye.append(icon(l.visible ? 'eye' : 'eye-off', 14));
      wrap.append(icon(iconOf(l), 14), label, lock, eye);
      wrap.classList.toggle('off', !l.visible);
      r.append(grip(), wrap);
    },
    onSelect: (e) => setSelected(e.id, false),
  });
  const layerBox = el('div', 'layers-list');
  layerBox.append(layerList.el);
  layersHost.append(layerBox);

  // Top layer first, like a layers panel; a group's layers follow it, indented.
  function layerEntries() {
    if (!draft) return [];
    return [...draft.layers].reverse().flatMap((l) => [
      { id: l.id, layer: l, depth: 0, parentId: null },
      ...(l.kind === 'group' && !collapsed.has(l.id) ? l.children.map((c) => ({ id: c.id, layer: c, depth: 1, parentId: l.id })) : []),
    ]);
  }

  // The selected layers, in the order the list shows them.
  const pickedIds = () => layerEntries().filter((e) => picks.has(e.id)).map((e) => e.id);
  const targetsOf = (id) => (picks.has(id) ? pickedIds() : [id]);

  // The canvas shows top-level layers; a picked layer inside a group is shown as its group.
  // A layer inside a group has no box on the canvas (its group does), so its place on the screen is outlined.
  function syncMarks() {
    const rects = [];
    for (const id of picks) if (find(id)?.parent) rects.push(monitor.rectOf(id));
    canvas.setMarks(rects.filter(Boolean));
  }

  // The pointer is over a row of the layers list: that layer is outlined on the preview.
  function hoverLayer(id) {
    const f = id ? find(id) : null;
    const l = f?.layer;
    canvas.setHover(!l || !l.visible ? null : f.parent ? monitor.rectOf(id) : { x: l.x, y: l.y, w: l.w, h: l.h });
  }

  function syncCanvas() {
    const tops = [...new Set(pickedIds().map((id) => topOf(id)?.id).filter(Boolean))];
    canvas.setSelection(tops, topOf(selected)?.id ?? tops[0] ?? null, false);
  }

  function renderLayers() {
    syncCanvas();
    syncMarks();
    hoverLayer(null); // the rows were drawn again: the pointer is over another one now
    const entries = layerEntries();
    layerList.setItems(entries);
    const i = entries.findIndex((e) => e.id === selected);
    if (i >= 0) layerList.select(i, { notify: false });
    entries.forEach((e, n) => layerList.markRow(n, 'multi', picks.size > 1 && picks.has(e.id)));
  }

  // Shift+click selects a range, Ctrl/Cmd+click adds or removes one layer.
  function extendTo(index, { range }) {
    const entries = layerList.items;
    const id = entries[index].id;
    if (range && selected) {
      const a = entries.findIndex((e) => e.id === selected);
      picks = new Set(entries.slice(Math.min(a, index), Math.max(a, index) + 1).map((e) => e.id));
    } else if (picks.has(id) && picks.size > 1) {
      picks.delete(id);
      if (selected === id) selected = [...picks][0];
    } else {
      picks.add(id);
      selected = id;
    }
    cursor = id;
    renderLayers();
    renderPanel();
    syncTools();
  }

  // The eye, lock and fold buttons inside rows act without selecting the row; the others select.
  layerList.el.addEventListener('mouseover', (ev) => {
    const row = ev.target.closest('.row');
    hoverLayer(row ? layerList.items[Number(row.dataset.index)]?.id ?? null : null);
  });
  layerList.el.addEventListener('mouseleave', () => hoverLayer(null));
  layerList.el.addEventListener('click', (ev) => {
    if (justDragged) { ev.stopPropagation(); return; }
    const rowEl = ev.target.closest('.row');
    const t = ev.target.closest('[data-act]');
    if (!draft || !rowEl) return;
    const index = Number(rowEl.dataset.index);
    if (!t) {
      if (ev.shiftKey || ev.metaKey || ev.ctrlKey) {
        ev.stopPropagation();
        layerList.focus();
        extendTo(index, { range: ev.shiftKey });
      }
      return;
    }
    ev.stopPropagation();
    const id = layerList.items[index].id;
    if (t.dataset.act === 'fold') {
      if (!collapsed.delete(id)) collapsed.add(id);
      renderLayers();
      return;
    }
    const key = t.dataset.act === 'eye' ? 'visible' : 'locked';
    const value = !layerOf(id)[key];
    for (const x of targetsOf(id)) layerOf(x)[key] = value;
    changed();
    if (picks.has(id)) renderPanel();
  }, true);

  // Capture phase, so these run instead of the list's own single-selection keys.
  layerList.el.addEventListener('keydown', (ev) => {
    if (!draft) return;
    if (ev.shiftKey && (ev.key === 'ArrowUp' || ev.key === 'ArrowDown') && selected) {
      ev.preventDefault();
      ev.stopImmediatePropagation();
      const entries = layerList.items;
      const from = entries.findIndex((e) => e.id === (cursor ?? selected));
      const to = Math.max(0, Math.min(entries.length - 1, from + (ev.key === 'ArrowUp' ? -1 : 1)));
      const a = entries.findIndex((e) => e.id === selected);
      picks = new Set(entries.slice(Math.min(a, to), Math.max(a, to) + 1).map((e) => e.id));
      cursor = entries[to].id;
      renderLayers();
      renderPanel();
      syncTools();
    } else if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === 'a') {
      ev.preventDefault();
      ev.stopImmediatePropagation();
      picks = new Set(layerList.items.map((e) => e.id));
      renderLayers();
      renderPanel();
      syncTools();
    }
  }, true);

  layerList.el.addEventListener('keydown', (ev) => {
    if (!draft || !selected) return;
    if (ev.altKey && (ev.key === 'ArrowUp' || ev.key === 'ArrowDown')) {
      ev.preventDefault();
      stepLayer(selected, ev.key === 'ArrowUp' ? -1 : 1);
    } else if ((ev.key === 'Delete' || ev.key === 'Backspace') && !ev.metaKey && !ev.ctrlKey) {
      ev.preventDefault();
      removeLayer(selected);
    } else if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === 'c') {
      ev.preventDefault();
      copyLayers(selected);
    }
  });
  layerList.el.addEventListener('keydown', (ev) => {
    if (draft && (ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === 'v') {
      ev.preventDefault();
      pasteLayers();
    }
  });

  // Right-click (or the Menu key) on a layer: the same actions as the buttons and shortcuts, for every selected layer.
  function setLayerFlag(id, key, value) {
    for (const x of targetsOf(id)) layerOf(x)[key] = value;
    changed();
    renderPanel();
  }
  attachContextMenu(layerList, {
    keep: (e) => picks.size > 1 && picks.has(e.id),
    build(e) {
      if (!draft) return null;
      const id = e.id;
      const l = layerOf(id);
      const one = picks.size < 2;
      return [
        { label: 'Copy', keys: 'Mod+C', onClick: () => copyLayers(id) },
        { label: 'Paste', keys: 'Mod+V', disabled: !layerClipboard.length, onClick: () => pasteLayers() },
        { label: 'Duplicate', keys: 'Mod+D', onClick: () => duplicateLayer(id) },
        'separator',
        { label: l.visible ? 'Hide' : 'Show', onClick: () => setLayerFlag(id, 'visible', !l.visible) },
        { label: l.locked ? 'Unlock' : 'Lock', onClick: () => setLayerFlag(id, 'locked', !l.locked) },
        'separator',
        { label: 'Group', disabled: toolButtons.group.disabled, onClick: () => groupLayer(id) },
        { label: 'Ungroup', disabled: toolButtons.ungroup.disabled, onClick: () => ungroupLayer(id) },
        'separator',
        { label: 'Move up', keys: 'Alt+Up', disabled: !one, onClick: () => stepLayer(id, -1) },
        { label: 'Move down', keys: 'Alt+Down', disabled: !one, onClick: () => stepLayer(id, 1) },
        'separator',
        { label: 'Delete', keys: 'Delete', onClick: () => removeLayer(id) },
      ];
    },
  });

  // Dragging a row moves it (and every other selected layer) to where it is dropped: between layers, into a group
  // (the middle of a group's row), or out of one.
  layerList.el.addEventListener('pointerdown', (ev) => {
    const rowEl = ev.target.closest('.row');
    if (ev.button !== 0 || ev.target.closest('[data-act]') || !rowEl || ev.shiftKey || ev.metaKey || ev.ctrlKey) return;
    const startY = ev.clientY;
    const source = layerList.items[Number(rowEl.dataset.index)].id;
    let active = false;
    let marked = null;
    let drop = null;
    const clear = () => { if (marked) layerList.markRow(marked.index, marked.cls, false); marked = null; };
    const move = (e) => {
      if (!active && Math.abs(e.clientY - startY) < 5) return;
      active = true;
      const over = document.elementFromPoint(e.clientX, e.clientY)?.closest('.layers-list .row');
      clear();
      drop = null;
      if (!over) return;
      const index = Number(over.dataset.index);
      const entry = layerList.items[index];
      const box = over.getBoundingClientRect();
      const rel = (e.clientY - box.top) / box.height;
      let cls;
      if (entry.layer.kind === 'group' && rel > 0.25 && rel < 0.75) {
        cls = 'drop-into';
        drop = { parentId: entry.id, where: 'end' };
      } else if (entry.layer.kind === 'group' && rel >= 0.75 && !collapsed.has(entry.id)) {
        cls = 'drop-below';
        drop = { parentId: entry.id, where: 'start' };
      } else {
        cls = rel >= 0.5 ? 'drop-below' : 'drop-above';
        drop = { parentId: entry.parentId, refId: entry.id, below: rel >= 0.5 };
      }
      layerList.markRow(index, cls, true);
      marked = { index, cls };
    };
    const up = () => {
      document.removeEventListener('pointermove', move);
      document.removeEventListener('pointerup', up);
      clear();
      if (!active) return;
      justDragged = true;
      setTimeout(() => { justDragged = false; }, 0);
      if (drop) moveLayers(picks.has(source) ? pickedIds() : [source], drop);
    };
    document.addEventListener('pointermove', move);
    document.addEventListener('pointerup', up);
  });

  // drop: { parentId, refId, below } puts the layers beside refId; { parentId, where: 'start' | 'end' } puts them
  // at the start or end of a group. A layer that leaves a group takes the group's place on the screen.
  function moveLayers(ids, drop) {
    const group = drop.parentId ? layerOf(drop.parentId) : null;
    const movers = layerEntries().filter((e) => ids.includes(e.id)).map((e) => e.layer)
      .filter((l) => l.id !== drop.refId && l !== group && !(group && l.kind === 'group'));
    if (!movers.length) return;
    const stays = group ? group.children.filter((c) => !movers.includes(c)).length : 0;
    if (group && stays + movers.length > MAX_CHILDREN) { note(`A group can hold at most ${MAX_CHILDREN} layers.`, true); return; }
    const from = new Map(movers.map((l) => [l, find(l.id).parent]));
    for (const l of movers) {
      const f = find(l.id);
      const list = f.parent ? f.parent.children : draft.layers;
      list.splice(list.indexOf(l), 1);
    }
    const list = group ? group.children : draft.layers;
    let at;
    if (drop.where === 'start') at = 0;
    else if (drop.where === 'end') at = list.length;
    else {
      const r = list.indexOf(layerOf(drop.refId));
      // The screen's layers are listed top first (the reverse of how they are stored); a group's are listed in order.
      at = (group ? drop.below : !drop.below) ? r + 1 : r;
    }
    list.splice(at, 0, ...(group ? movers : [...movers].reverse()));
    for (const l of movers) {
      const p = from.get(l);
      if (p && !group) Object.assign(l, { x: p.x, y: p.y, w: p.w, h: p.h, size_mode: 'auto' });
    }
    if (group) collapsed.delete(group.id);
    picks = new Set(movers.map((l) => l.id));
    selected = movers[0].id;
    changed();
    renderPanel();
    syncTools();
  }

  // One step up (-1) or down (+1) the list.
  function stepLayer(id, dir) {
    const f = find(id);
    if (!f) return;
    const list = f.parent ? f.parent.children : draft.layers;
    const i = list.indexOf(f.layer);
    const j = i + (f.parent ? dir : -dir);
    if (j < 0 || j >= list.length) return;
    [list[i], list[j]] = [list[j], list[i]];
    changed();
    layerList.focus();
  }

  // ----- selection -----
  // Clicking, Shift/Ctrl-clicking or dragging an area on the canvas.
  function selectFromCanvas(ids, primary) {
    picks = new Set(ids);
    selected = primary;
    cursor = primary;
    renderLayers();
    renderPanel();
    syncTools();
  }

  function setSelected(id) {
    selected = id;
    picks = new Set(id ? [id] : []);
    cursor = id;
    renderLayers();
    renderPanel();
    syncTools();
  }

  // ----- the properties panel -----
  // The layout never changes: layer or theme, who is selected, then tabs. Only the content under the tabs changes,
  // and the chosen tab stays put while you click through different layers.
  let activeTab = 'content';
  const form = $('theme-form');

  const header = el('div', 'prop-header');
  const tabBar = el('div', 'props-tabs tabs');
  form.before(header, tabBar);

  // Which tabs a layer has.
  function tabsFor(l, parent) {
    const pos = parent ? [] : [['position', 'Position']];
    if (l.kind === 'group') return [['content', 'Layout'], ['style', 'Style'], ...pos];
    if (TEXT_KINDS.includes(l.kind)) return [['content', 'Content'], ['style', 'Style'], ...pos];
    if (l.kind === 'image') return [['content', 'Image'], ...pos, ['box', 'Border']];
    if (l.kind === 'qr') return [['content', 'QR code'], ...pos];
    return [['content', 'Look'], ...pos];
  }

  // A font choice for `getObj()[key]`: the bundled fonts and the ones installed on this computer.
  function fontControl(label, getObj, key, { inherit = false, fallback = '' } = {}) {
    const fs = createFontSelect({ label, inherit, onChange: (v) => { getObj()[key] = v === '' ? null : v; changed(); } });
    fs.setValue(getObj()[key] ?? fallback);
    return fs.el;
  }

  const spacingOpen = new Set(); // layers whose Letter spacing section is open, even at an amount of 0

  // The value a text layer follows when it sets none: its group's, else the theme's (groups do not nest, so one level).
  const followed = (L, key) => L()[key] ?? find(L().id)?.parent?.[key] ?? draft[key];

  // Rebuild the panel and put keyboard focus back on the control that was used, so Tab carries on from there.
  function rebuildKeepingFocus(fk) {
    renderPanel();
    for (const c of form.querySelectorAll('[data-fk]')) if (c.dataset.fk === fk) { c.focus(); break; }
  }

  // What a layer in a group gets from the group when it sets nothing itself.
  function inheritedOf(L, key) {
    const f = find(L().id);
    return f?.parent?.[key] ?? null;
  }

  // Icon buttons for one choice, like the alignment buttons of a text editor. A layer with no value of its own shows
  // `fallback` as pressed.
  function iconChoice(label, getObj, key, options, fallback) {
    const seg = el('div', 'seg');
    seg.setAttribute('role', 'group');
    seg.setAttribute('aria-label', label);
    const current = getObj()[key] ?? fallback;
    for (const [value, name, text] of options) {
      const b = el('button', 'seg-btn');
      b.type = 'button';
      b.title = text;
      b.setAttribute('aria-label', text);
      b.setAttribute('aria-pressed', String(current === value));
      b.dataset.fk = `${label}:${value}`;
      b.append(icon(name, 15));
      b.addEventListener('click', () => {
        const o = getObj();
        if (o[key] !== value) for (const c of o.children ?? []) c[key] = null; // a new choice for a group applies to everything in it
        o[key] = value;
        changed();
        rebuildKeepingFocus(b.dataset.fk);
      });
      seg.append(b);
    }
    return seg;
  }

  // An optional feature with a checkbox, like Stroke or Shadow in a presentation app: the settings of the feature show
  // only while it is on, so the panel lists what can be turned on and nothing that does not apply.
  // `setOn(true)` gives it a starting value, `setOn(false)` switches it off. `help` is explained at the checkbox.
  function feature(label, isOn, setOn, rows, help = null) {
    const head = el('div', 'feature-head');
    const box = checkbox(label, isOn(), (v) => { setOn(v); changed(); rebuildKeepingFocus(`feature:${label}`); });
    box.querySelector('input').dataset.fk = `feature:${label}`;
    head.append(box);
    if (help) head.append(createHelp(help));
    return [head, ...(isOn() ? rows() : [])];
  }

  // A bar behind each line of lyrics or transliteration. The other fields show once the checkbox is on.
  function lineBarRows(L) {
    const gradient = L().line_fill === 'gradient';
    return feature('Line bars', () => !!L().line_bg, (on) => { L().line_bg = on ? '#000000b3' : null; }, () => [
      row(gradient ? 'Color 1' : 'Bar color', color('Line bar color', L, 'line_bg', BG_PRESETS, null, { alpha: true })),
      row('Bar fill', choice('Bar fill', L, 'line_fill', [['solid', 'Solid color'], ['gradient', 'Gradient']], { rebuild: true })),
      ...(gradient
        ? [
            row('Color 2', color('Second line bar color', L, 'line_bg2', BG_PRESETS, null, { alpha: true })),
            row('Direction', num(L, 'line_angle', { min: 0, max: 360, step: 5, unit: '°' }).el),
            row('', angleButtons(L, 'line_angle')),
          ]
        : []),
      row('Width', choice('Bar width', L, 'line_fit', [['full', 'Full width'], ['text', 'Fit the text']])),
      row('Padding', num(L, 'line_pad', { min: 0, max: 10, step: 0.25, unit: '%' }).el),
      row('Gap', num(L, 'line_gap', { min: 0, max: 10, step: 0.25, unit: '%' }).el),
      row('Corners', num(L, 'line_radius', { min: 0, max: 200, step: 2, unit: 'px' }).el),
    ]);
  }

  // The text color. Off, the text follows its group or the theme; on, it has a color of its own: solid, or a gradient
  // from one color to a second. A gradient is not offered with line bars, which would cover it.
  function textColorRows(L) {
    const bars = L().line_bg && ['lyrics', 'translit'].includes(L().kind);
    const solidOnly = bars || L().kind === 'group'; // a group's layers do not take a gradient from it
    const gradient = !solidOnly && L().text_fill === 'gradient';
    return feature('Text color', () => L().color != null || gradient, (on) => {
      L().color = on ? followed(L, 'color') : null;
      if (!on) L().text_fill = 'solid';
    }, () => [
      ...(solidOnly ? [] : [row('Type', choice('Text fill', L, 'text_fill', [['solid', 'Solid color'], ['gradient', 'Gradient']], { rebuild: true }))]),
      row(gradient ? 'Color 1' : 'Color', color('Text color', L, 'color', FG_PRESETS, null, { fallback: followed(L, 'color') })),
      ...(gradient
        ? [
            row('Color 2', color('Second text color', L, 'text_color2', FG_PRESETS)),
            row('Direction', num(L, 'text_angle', { min: 0, max: 360, step: 5, unit: '°' }).el),
            row('', angleButtons(L, 'text_angle')),
          ]
        : []),
    ]);
  }

  // The style fields a layer can override (empty means "same as the theme").
  function styleRows(L) {
    const shadowOn = () => followed(L, 'shadow') !== 'none';
    return [
      row('Font', fontControl('Font', L, 'font', { fallback: followed(L, 'font') }), 'Text in a language that has its own font under Settings → Fonts uses that font instead.'),
      row('Weight', choice('Weight', L, 'weight', [[400, 'Regular'], [500, 'Medium'], [700, 'Bold']], { numeric: true, fallback: followed(L, 'weight') })),
      row('Align', iconChoice('Alignment', L, 'align', [['left', 'align-left', 'Left'], ['center', 'align-center', 'Center'], ['right', 'align-right', 'Right'], ['justify', 'align-justify', 'Justify']], inheritedOf(L, 'align') ?? draft.align)),
      row('Vertical', iconChoice('Vertical position', L, 'valign', [['top', 'align-vertical-start', 'Top'], ['middle', 'align-vertical-center', 'Middle'], ['bottom', 'align-vertical-end', 'Bottom']], 'middle')), // a layer with no value is drawn in the middle; a group's value places the group's own content
      ...(['clock', 'timer'].includes(L().kind) ? [] : [row('Letter case', choice('Letter case', L, 'text_case', [['none', 'As written'], ['upper', 'UPPERCASE'], ['lower', 'lowercase']]))]), // a clock or timer redraws its own text
      row('Line spacing', num(L, 'line_height', { min: 0.5, max: 4, step: 0.05, unit: '× size', fallback: () => followed(L, 'line_height') }).el),
      ...textColorRows(L),
      ...feature('Shadow', shadowOn, (on) => { L().shadow = on ? 'soft' : 'none'; }, () => [
        row('Strength', choice('Text shadow', L, 'shadow', [['soft', 'Soft'], ['strong', 'Strong']], { fallback: followed(L, 'shadow') })),
      ]),
      ...feature('Outline', () => !!L().outline_color, (on) => { L().outline_color = on ? '#000000' : null; }, () => [
        row('Color', color('Text outline color', L, 'outline_color', FG_PRESETS, null)),
        row('Size', num(L, 'outline_width', { min: 0.5, max: 20, step: 0.5, unit: 'px' }).el),
      ]),
      ...feature('Letter spacing', () => !!L().letter_spacing || spacingOpen.has(L().id), (on) => { spacingOpen[on ? 'add' : 'delete'](L().id); L().letter_spacing = on ? 0.05 : 0; if (!on) L().space_all_scripts = false; }, () => [ // stays open while the amount is typed as 0
        row('Amount', num(L, 'letter_spacing', { min: -0.5, max: 2, step: 0.05, unit: 'em' }).el),
        row('Other scripts', choice('Space out every script', L, 'space_all_scripts', [[false, 'Not spaced'], [true, 'Spaced too']]), 'Letter spacing applies to scripts written as separate letters, such as Latin, Cyrillic and Greek. Spacing scripts whose letters join (Malayalam, Tamil, Hindi, Arabic, Thai and others) can pull words apart, so they are left alone unless you choose Spaced too.'),
      ]),
      ...(['lyrics', 'translit'].includes(L().kind) ? lineBarRows(L) : []),
    ];
  }

  // How this text appears on a new slide. Only lyrics, transliteration and reference animate.
  function animationRows(L) {
    if (!['lyrics', 'translit', 'reference'].includes(L().kind)) return [];
    const on = () => (L().animation ?? draft.transition) !== 'none';
    return feature('Animation', on, (v) => { L().animation = v ? (draft.transition !== 'none' ? null : 'fade') : 'none'; }, () => [
      row('Effect', choice('Animation', L, 'animation', TEXT_ANIMATIONS.filter(([value]) => value !== 'none'), { fallback: draft.transition, play: true })),
      row('Speed', num(L, 'animation_ms', { min: 50, max: 3000, step: 50, unit: 'ms', fallback: () => draft.transition_ms, play: true }).el),
      row('Start', choice('Animation start', L, 'animation_delay', [[0, 'With the others'], [300, 'Short delay'], [600, 'Medium delay'], [1000, 'Long delay']], { numeric: true, play: true })),
      // The bars behind the lines come in with the text, or on their own.
      ...(L().line_bg && ['lyrics', 'translit'].includes(L().kind) ? [
        row('Bar effect', choice('Bar animation', L, 'bar_animation', BAR_ANIMATIONS, { nullable: true, play: true, rebuild: true, inheritLabel: 'With the text' })),
        ...(L().bar_animation ? [
          row('Bar speed', num(L, 'bar_animation_ms', { min: 50, max: 3000, step: 50, unit: 'ms', inherit: () => L().animation_ms ?? draft.transition_ms, play: true, resetTitle: 'Use the speed of the text', resetLabel: 'Same as text' }).el),
          row('Bar start', choice('Bar animation start', L, 'bar_animation_delay', [[0, 'With the text'], [300, 'Short delay'], [600, 'Medium delay'], [1000, 'Long delay']], { numeric: true, play: true })),
        ] : []),
      ] : []),
    ]);
  }

  // The size of a group or a layer on the screen, or of a layer inside a group.
  function sizeRows(L, parent) {
    if (parent) return [row('Size', num(L, 'scale', { min: 20, max: 200, step: 2, unit: '% of the group' }).el)];
    if (L().kind === 'marquee') return [row('Size', num(L, 'size', { min: 1, max: 40, step: 0.5, unit: '% of height' }).el)]; // one line that always keeps its size
    const fixed = L().size_mode === 'fixed';
    return [
      row('Size', choice('Text size', L, 'size_mode', [['auto', 'Auto: as large as fits'], ['fixed', 'Fixed size']], { rebuild: true }), 'Auto makes the text as large as the layer allows. Fixed keeps one size.'),
      ...(fixed
        ? [
            row('Fixed size', num(L, 'size', { min: 1, max: 40, step: 0.5, unit: '% of height' }).el, () => `About ${Math.round(L().size * 10.8)} px on a 1080p screen, ${Math.round(L().size * 7.2)} px on 720p.`),
            row('Long text', choice('Shrink long text', L, 'shrink', [[true, 'Shrink to fit'], [false, 'Keep the size (may overflow)']], { rebuild: true })),
          ]
        : []),
    ];
  }

  // Quick gradient directions for whatever object has an `angle`.
  function angleButtons(getObj, key = 'angle') {
    const quick = el('div', 'layout-buttons');
    for (const [label, angle] of [['↓', 180], ['↑', 0], ['→', 90], ['←', 270], ['↘', 135], ['↗', 45]]) {
      quick.append(button(label, () => { getObj()[key] = angle; changed(); renderPanel(); }, { title: `${angle}°` }));
    }
    return quick;
  }

  // The fill of a box or shape: none, one color or a gradient. A line or an arrow is drawn in its fill color, so it
  // always has one (its rows are these, without the checkbox).
  function fillRows(L) {
    const mode = L().fill_mode;
    const rows = [row('Fill', choice('Fill', L, 'fill_mode', [['none', 'None'], ['solid', 'Solid color'], ['gradient', 'Gradient']], { rebuild: true }))];
    if (mode !== 'none') {
      rows.push(row(mode === 'gradient' ? 'Color 1' : 'Color', color('Fill color', L, 'fill', BG_PRESETS, null, { alpha: true })));
      if (mode === 'gradient') {
        rows.push(row('Color 2', color('Second fill color', L, 'fill2', BG_PRESETS, null, { alpha: true })));
        rows.push(row('Direction', num(L, 'angle', { min: 0, max: 360, step: 5, unit: '°' }).el));
        rows.push(row('', angleButtons(L, 'angle')));
      }
      rows.push(row('Fill opacity', num(L, 'fill_opacity', { min: 0, max: 100, step: 5, unit: '%' }).el));
    }
    return rows;
  }

  function borderRows(L, extra = null, after = () => {}) {
    return feature('Border', () => L().border_width > 0, (on) => {
      L().border_width = on ? 2 : 0;
      if (on) L().border_color ??= '#ffffff';
      else after();
    }, () => [
      row('Width', num(L, 'border_width', { min: 1, max: 20, unit: 'px', rebuild: true }).el),
      row('Color', color('Border color', L, 'border_color', FG_PRESETS, 'None')),
      row('Style', choice('Border style', L, 'border_style', [['solid', 'Solid'], ['dashed', 'Dashed']])),
      ...(extra ? extra() : []),
    ]);
  }

  function boxShadowRows(L, label = 'Box shadow') {
    return feature('Shadow', () => L().box_shadow !== 'none', (on) => { L().box_shadow = on ? 'soft' : 'none'; }, () => [
      row('Strength', choice(label, L, 'box_shadow', [['soft', 'Soft'], ['strong', 'Strong']])),
    ]);
  }

  // The look of a box or shape: a fill, corners, a border and a shadow, each switched on when it is wanted.
  function boxRows(L, { shape = false, shadow = true, padding = false } = {}) {
    const gradient = L().fill_mode === 'gradient';
    // Rounded corners (and the space around text) show with the Fill, or with the Border when there is only a border.
    const corners = () => [
      ...(!shape || L().shape === 'rectangle' ? [row('Corner radius', num(L, 'radius', { min: 0, max: 200, step: 2, unit: 'px' }).el)] : []),
      ...(padding ? [row('Padding', num(L, 'pad', { min: 0, max: 20, step: 0.5, unit: '% of height' }).el)] : []),
    ];
    // Without a box there is no Padding field, so none is left behind.
    const dropPadding = () => { if (padding && L().fill_mode === 'none' && !L().border_width) L().pad = 0; };
    return [
      ...feature('Fill', () => L().fill_mode !== 'none', (on) => { L().fill_mode = on ? 'solid' : 'none'; dropPadding(); }, () => [
        row('Type', choice('Fill type', L, 'fill_mode', [['solid', 'Solid color'], ['gradient', 'Gradient']], { rebuild: true })),
        row(gradient ? 'Color 1' : 'Color', color('Fill color', L, 'fill', BG_PRESETS, null, { alpha: true })),
        ...(gradient
          ? [
              row('Color 2', color('Second fill color', L, 'fill2', BG_PRESETS, null, { alpha: true })),
              row('Direction', num(L, 'angle', { min: 0, max: 360, step: 5, unit: '°' }).el),
              row('', angleButtons(L, 'angle')),
            ]
          : []),
        row('Opacity', num(L, 'fill_opacity', { min: 0, max: 100, step: 5, unit: '%' }).el),
        ...corners(),
      ]),
      ...borderRows(L, L().fill_mode === 'none' ? corners : null, dropPadding),
      ...(shadow ? boxShadowRows(L) : []),
    ];
  }

  // The angle in degrees; the field follows the rotate handle on the canvas.
  function rotateField(L) {
    const n = num(L, 'rotation', { min: -180, max: 180, step: 1, unit: '°' });
    posInputs.rotation = { field: n.field, getRect: L };
    return n.el;
  }

  // Where the layer sits on the screen, with quick alignment.
  function positionRows(L, rotatable) {
    const align = el('div', 'layout-buttons');
    const put = (patch) => () => { Object.assign(L(), patch(L())); changed(); syncPosition(); };
    const half = (v) => Math.round(((100 - v) / 2) * 100) / 100;
    align.append(
      button('Left', put(() => ({ x: 0 }))),
      button('Center', put((l) => ({ x: half(l.w) }))),
      button('Right', put((l) => ({ x: Math.round((100 - l.w) * 100) / 100 }))),
      button('Top', put(() => ({ y: 0 }))),
      button('Middle', put((l) => ({ y: half(l.h) }))),
      button('Bottom', put((l) => ({ y: Math.round((100 - l.h) * 100) / 100 }))),
      button('Fill screen', put(() => ({ x: 0, y: 0, w: 100, h: 100 }))),
    );
    return [
      ...position(L),
      row('Align', align),
      ...(rotatable ? [row('Rotate', rotateField(L))] : []),
    ];
  }

  // Which group the layer belongs to; changing it moves the layer.
  function groupRow(id) {
    const groups = draft.layers.filter((g) => g.kind === 'group');
    const f = find(id);
    if (!groups.length && !f.parent) return [];
    const sel = createSelect({ label: 'In group', onChange: (v) => moveToGroup(id, v === '' ? null : v) });
    sel.setOptions([{ value: '', label: 'None (free on the screen)' }, ...groups.map((g) => ({ value: g.id, label: nameOf(g) }))]);
    sel.setValue(f.parent?.id ?? '');
    return [row('In group', sel.el)];
  }

  function addToGroupButtons() {
    const wrap = el('div', 'layout-buttons');
    wrap.append(button('Box', () => addBackground(selected), { title: 'A rectangle behind the text' }));
    for (const kind of ['lyrics', 'translit', 'reference', 'title', 'text'].filter((k) => !design || DESIGN_KINDS.includes(k))) wrap.append(button(KINDS[kind][0], () => insertLayer(kind)));
    return wrap;
  }

  function contentRows(id) {
    const f = find(id);
    const L = () => layerOf(id);
    const kind = L().kind;
    const emptyRow = () => row('When empty', choice('When there is nothing to show', L, 'hide_when_empty', [[true, 'Take no space'], [false, 'Keep the space and box']]));
    if (kind === 'group') {
      return [
        row('Arrange', choice('Arrange the layers', L, 'direction', [['column', 'One above the other'], ['row', 'Side by side']], { rebuild: true })),
        ...(L().direction === 'column' ? [row('Vertical', choice('Vertical position', L, 'valign', [['top', 'Top'], ['middle', 'Middle'], ['bottom', 'Bottom']]))] : []),
        row('Gap', num(L, 'gap', { min: 0, max: 10, step: 0.5, unit: '% of height' }).el),
        row('Padding', num(L, 'pad', { min: 0, max: 20, step: 0.5, unit: '% of height' }).el),
        emptyRow(),
        section('Add to this group', 'A box is a rectangle layer inside the group. It fills the whole group. Like the layers on the screen, the first in the list is in front: a box at the bottom of the list is behind the text, and one moved above the text covers it.'),
        addToGroupButtons(),
      ];
    }
    const rows = [];
    if (kind === 'lyrics') {
      rows.push(row('Bible versions', choice('Bible versions', L, 'versions', [['all', 'All in this box'], ['one', 'One per box']], { rebuild: true }), 'All in this box shows up to three versions here. With One per box, the first such layer in the list shows the first version, the next the second, and so on. A song has one version.'));
      if (L().versions !== 'one') rows.push(row('Arrange', choice('Several Bible versions', L, 'layout', [['row', 'Side by side'], ['column', 'One above the other']])));
      rows.push(emptyRow());
    } else if (kind === 'translit') {
      rows.push(section(KINDS.translit[0], 'The Latin transliteration of the song, when it is switched on.'), emptyRow());
    } else if (kind === 'reference') {
      rows.push(section(KINDS.reference[0], 'The verse reference, such as John 3:16.'), emptyRow());
    } else if (kind === 'title') {
      rows.push(section(KINDS.title[0], 'Shows the name of the current song or passage, or the event.'), row('Shows', choice('Title source', L, 'source', [['item', 'Current song or passage'], ['event', 'Event name']])), emptyRow());
    } else if (kind === 'next') {
      const label = input('', L().text, 'e.g. Next');
      label.setAttribute('aria-label', 'Label before the next slide');
      label.addEventListener('input', () => { L().text = label.value; drawPreview(); });
      label.addEventListener('change', () => changed());
      rows.push(section(KINDS.next[0], 'Shows the text of the next slide, so performers see what is coming.'), row('Label', label), row('Lines', choice('Lines of the next slide', L, 'next_lines', [['full', 'All lines'], ['first', 'First line only']])), emptyRow());
    } else if (kind === 'key') {
      const label = input('', L().text, 'e.g. Key');
      label.setAttribute('aria-label', 'Label before the key');
      label.addEventListener('input', () => { L().text = label.value; drawPreview(); });
      label.addEventListener('change', () => changed());
      rows.push(section(KINDS.key[0], 'Shows the key of the current song, such as G, with any key change you chose. Nothing shows for items without a key.'), row('Label', label), emptyRow());
    } else if (kind === 'clock') {
      rows.push(section(KINDS.clock[0], 'Shows the current time on this screen.'), row('Format', choice('Clock format', L, 'clock_format', [['24h', '24-hour (13:30)'], ['12h', '12-hour (1:30 PM)']])), row('Seconds', yesNo('Show seconds', L, 'show_seconds')));
    } else if (kind === 'timer') {
      rows.push(section(KINDS.timer[0], 'Shows the service timer. Start, pause and reset it in the right pane.'));
    } else if (kind === 'marquee') {
      const custom = L().marquee_from === 'text';
      rows.push(
        section(KINDS.marquee[0], 'Text that scrolls across the layer over and over. Put it behind the lyrics and lower its opacity for a background effect.'),
        row('Shows', choice('Scrolling text source', L, 'marquee_from', [['text', 'Your own text'], ['lyrics', 'The lyrics on screen']], { rebuild: true })),
      );
      if (custom) {
        const box = textarea('item-text', L().text);
        box.setAttribute('aria-label', 'Scrolling text');
        box.addEventListener('input', () => { L().text = box.value; drawPreview(); renderLayers(); });
        box.addEventListener('change', () => changed());
        rows.push(row('Text', box), emptyRow());
      }
      rows.push(
        row('Direction', choice('Scroll direction', L, 'marquee_dir', [['left', 'Right to left'], ['right', 'Left to right'], ['up', 'Bottom to top'], ['down', 'Top to bottom']])),
        row('Speed', num(L, 'marquee_speed', { min: 1, max: 60, step: 1, unit: '% of the screen per second' }).el),
      );
    } else if (kind === 'text') {
      const box = textarea('item-text', L().text);
      box.setAttribute('aria-label', 'Text');
      box.addEventListener('input', () => { L().text = box.value; drawPreview(); renderLayers(); });
      box.addEventListener('change', () => changed());
      rows.push(row('Text', box, design ? 'Type {event} for the name of the event and {date} for its date. They are filled in when the slide is shown.' : null), emptyRow());
    }
    if (f.parent) rows.push(row('Width share', num(L, 'grow', { min: 1, max: 10, unit: 'parts' }).el));
    return [...rows, ...groupRow(id)];
  }

  function formFor(id, tab) {
    const f = find(id);
    const L = () => layerOf(id);
    const kind = L().kind;
    const isText = kind === 'group' || TEXT_KINDS.includes(kind);
    if (tab === 'position') return positionRows(L, !f.parent); // a layer inside a group is placed by the group
    if (isText) {
      if (tab === 'content') return contentRows(id);
      return [...sizeRows(L, f.parent), row('Opacity', num(L, 'opacity', { min: 0, max: 100, step: 5, unit: '%' }).el), ...styleRows(L), ...animationRows(L), ...(kind === 'group' ? [] : boxRows(L, { shadow: false, padding: true }))];
    }
    const opacity = row('Opacity', num(L, 'opacity', { min: 0, max: 100, step: 5, unit: '%' }).el);
    if (kind === 'image') {
      if (tab === 'content') {
        const choose = el('button', 'btn', L().media_id ? 'Change image' : 'Choose an image');
        choose.type = 'button';
        choose.addEventListener('click', () => pickImage((m) => { L().media_id = m.id; changed(); renderPanel(); }));
        return [row('Image', choose), row('Fit', choice('Fit', L, 'fit', [['contain', 'Fit inside'], ['cover', 'Fill (crop)'], ['stretch', 'Stretch']])), opacity, ...groupRow(id)];
      }
      return [
        row('Corner radius', num(L, 'radius', { min: 0, max: 200, step: 2, unit: 'px' }).el),
        ...borderRows(L),
        ...boxShadowRows(L),
      ];
    }
    if (kind === 'qr') {
      const code = input('', L().text, 'A web address, payment link or phone number');
      code.setAttribute('aria-label', 'What the QR code holds');
      code.maxLength = 500;
      code.addEventListener('input', () => { L().text = code.value; syncQr(); });
      code.addEventListener('change', () => changed());
      return [
        section(KINDS.qr[0], 'A code people scan with a phone camera, for a giving page, a Wi-Fi sign-in or a welcome form. Keep the code dark on a light background, and large enough to scan from the back of the room.'),
        row('Holds', code),
        row('Code color', color('Code color', L, 'color', FG_PRESETS, 'Black')),
        row('Background', choice('QR background', L, 'fill_mode', [['solid', 'Color'], ['none', 'None (see-through)']], { rebuild: true })),
        ...(L().fill_mode === 'none' ? [] : [row('Color', color('QR background color', L, 'fill', BG_PRESETS, null))]),
        row('Margin', num(L, 'pad', { min: 0, max: 6, step: 0.2, unit: '% of height' }).el),
        row('Corner radius', num(L, 'radius', { min: 0, max: 100, step: 2, unit: 'px' }).el),
        opacity,
        ...groupRow(id),
      ];
    }
    // shapes
    const stroked = L().shape === 'line' || L().shape === 'arrow';
    const type = createSelect({ label: 'Shape', onChange: (v) => { L().shape = v; if (v === 'line' || v === 'arrow') L().border_width = Math.max(L().border_width, 4); changed(); renderPanel(); } });
    type.setOptions(Object.entries(SHAPES).map(([value, [label]]) => ({ value, label })));
    type.setValue(L().shape);
    if (stroked) {
      // Lines and arrows are drawn in the fill color; the border width is how thick they are.
      const mode = L().fill_mode === 'none' ? 'solid' : L().fill_mode;
      if (L().fill_mode === 'none') L().fill_mode = mode;
      return [row('Shape', type.el), ...groupRow(id), ...fillRows(L), row('Thickness', num(L, 'border_width', { min: 1, max: 20, unit: 'px' }).el), row('Style', choice('Line style', L, 'border_style', [['solid', 'Solid'], ['dashed', 'Dashed']])), ...boxShadowRows(L, 'Shadow'), opacity];
    }
    return [row('Shape', type.el), ...groupRow(id), ...boxRows(L, { shape: true }), opacity];
  }

  // The theme's own background. Left on "Use the current background", the background chosen elsewhere (item, section, event or the default) shows.
  function backgroundRows() {
    const B = () => draft.background;
    const mode = B().mode;
    const rows = [
      row('Background', choice('Background', B, 'mode', [['inherit', 'Use the current background'], ['color', 'Color'], ['gradient', 'Gradient'], ['image', 'Picture or video']], { rebuild: true }), 'The background that is chosen outside the theme shows behind it: the item\'s, section\'s or event\'s in a run sheet, else the default background chosen in the display settings. Choose another option to give the theme a background of its own, which replaces it. A plain green color is for a lower third keyed over video.'),
    ];
    if (mode === 'inherit') return rows;
    if (mode === 'color' || mode === 'gradient') {
      rows.push(row(mode === 'gradient' ? 'Color 1' : 'Color', color('Background color', B, 'color', [...BG_PRESETS, ['#00b140', 'Chroma green'], ['#0047bb', 'Chroma blue']])));
    }
    if (mode === 'gradient') {
      rows.push(row('Color 2', color('Second background color', B, 'color2', BG_PRESETS)), row('Direction', num(B, 'angle', { min: 0, max: 360, step: 5, unit: '°' }).el));
      rows.push(row('', angleButtons(B)));
    }
    if (mode === 'image') {
      const choose = button(B().media_id ? 'Change picture or video' : 'Choose a picture or video', () => pickBackground((m) => { B().media_id = m.id; changed(); renderPanel(); }));
      rows.push(
        row('Picture or video', choose),
        row('Fit', choice('Picture or video fit', B, 'fit', [['cover', 'Fill (crop)'], ['contain', 'Fit inside'], ['stretch', 'Stretch']])),
        row('Darken', num(B, 'dim', { min: 0, max: 80, step: 5, unit: '%' }).el),
      );
      if (!B().media_id) rows.push(hint('Choose a picture or video from your media library. Until then the current background shows.'));
    }
    return rows;
  }

  // Settings that belong to the theme as a whole (for a design: to the slide on the canvas). The name is changed in the list.
  function themeRows() {
    const T = () => draft;
    return [
      ...(design ? [] : [
        section('Songs'),
        row('Lines per slide', choice('Lines per slide', T, 'max_lines', [[0, 'Follow the setting'], [1, '1 line'], [2, '2 lines'], [3, '3 lines'], [4, '4 lines'], [6, '6 lines']], { numeric: true }), 'Longer song stanzas are split into slides of at most this many lines. "Follow the setting" uses Settings → Display.'),
      ]),
      section('Background'),
      ...backgroundRows(),
    ];
  }

  // What can be done to several selected layers at once.
  function multiRows() {
    const buttons = (...b) => { const d = el('div', 'layout-buttons'); d.append(...b); return d; };
    const setAll = (key, value) => () => { for (const x of pickedIds()) layerOf(x)[key] = value; changed(); };
    // Lines the selected layers on the screen up with each other.
    const align = (how) => () => {
      const ls = pickedIds().map(layerOf).filter((l) => draft.layers.includes(l));
      if (ls.length < 2) return;
      const lo = (key, size) => Math.min(...ls.map((l) => l[key]));
      const hi = (key, size) => Math.max(...ls.map((l) => l[key] + l[size]));
      const r = (v) => Math.round(v * 100) / 100;
      for (const l of ls) {
        if (how === 'left') l.x = lo('x');
        else if (how === 'center') l.x = r((lo('x') + hi('x', 'w')) / 2 - l.w / 2);
        else if (how === 'right') l.x = r(hi('x', 'w') - l.w);
        else if (how === 'top') l.y = lo('y');
        else if (how === 'middle') l.y = r((lo('y') + hi('y', 'h')) / 2 - l.h / 2);
        else l.y = r(hi('y', 'h') - l.h);
      }
      changed();
    };
    const id = selected;
    return [
      section('Several layers', 'Drag them in the Layers list to move them together, or press Delete to remove them.'),
      row('Group', buttons(button('Group', () => groupLayer(id), { title: 'Put them in one new group' }), button('Ungroup', () => ungroupLayer(id)))),
      row('Show', buttons(button('Show all', setAll('visible', true)), button('Hide all', setAll('visible', false)))),
      row('Lock', buttons(button('Lock all', setAll('locked', true)), button('Unlock all', setAll('locked', false)))),
      row('Align', buttons(...['left', 'center', 'right', 'top', 'middle', 'bottom'].map((how) => button(how[0].toUpperCase() + how.slice(1), align(how)))), 'Aligns the layers on the screen with each other.'),
      row('Copies', buttons(button('Duplicate', () => duplicateLayer(id)), button('Delete', () => removeLayer(id)))),
    ];
  }

  // Redraws the header, the tabs and the content below them.
  function renderPanel() {
    posInputs = {};
    form.replaceChildren();
    header.replaceChildren();
    $('theme-props-title').textContent = 'Properties';
    if (!draft) { tabBar.hidden = true; return; }
    // With nothing selected (a click outside every layer) the panel shows the whole theme.
    if (picks.size > 1) {
      tabBar.hidden = true;
      header.append(el('div', 'selected-banner', `${picks.size} layers selected`));
      form.append(...multiRows());
      return;
    }
    const f = find(selected);
    tabBar.hidden = !f;
    if (!f) { form.append(...themeRows()); return; }
    const L = () => layerOf(selected);
    const nameField = input('layer-name', L().name, nameOf(L()));
    nameField.setAttribute('aria-label', 'Layer name');
    nameField.addEventListener('change', () => { L().name = nameField.value.trim().slice(0, 40); changed(); });
    const flags = el('div', 'layout-buttons');
    const hidden = button(L().visible ? 'Visible' : 'Hidden', () => { L().visible = !L().visible; changed(); renderPanel(); });
    hidden.setAttribute('aria-pressed', String(!L().visible));
    const locked = button(L().locked ? 'Locked' : 'Unlocked', () => { L().locked = !L().locked; changed(); renderPanel(); });
    locked.setAttribute('aria-pressed', String(L().locked));
    flags.append(hidden, locked);
    header.append(row('Name', nameField), row('Layer', flags));
    const tabs = tabsFor(L(), f.parent);
    if (!tabs.some(([k]) => k === activeTab)) activeTab = tabs[0][0];
    tabBar.replaceChildren(...tabs.map(([key, label]) => {
      const b = el('button', 'tab', label);
      b.type = 'button';
      b.setAttribute('aria-selected', String(key === activeTab));
      b.addEventListener('click', () => { activeTab = key; renderPanel(); });
      return b;
    }));
    form.append(...formFor(selected, activeTab));
  }

  // ----- adding, removing and arranging layers -----
  // New files imported from these pickers go to the "Theme assets" folder (made the first time).
  const assetsFolder = () => api.themeAssetsFolder().catch(() => null);

  function pickImage(onPick) {
    openMediaPicker({ store, importTo: assetsFolder, onPick });
  }

  function pickBackground(onPick) {
    openMediaPicker({ store, kind: 'visual', title: 'Choose a picture or video', confirmLabel: 'Use it', importTo: assetsFolder, onPick });
  }

  function addLayer(value) {
    if (!draft) return;
    const [kind, shape] = value.split(':');
    if (kind === 'image') return pickImage((m) => insertLayer('image', { media_id: m.id }));
    return insertLayer(kind, shape ? { shape, ...START_SHAPE[shape] } : {});
  }

  // Text goes into the selected group (after the selected layer in it); everything else goes on top of the screen.
  function insertLayer(kind, extra = {}) {
    if (!draft) return;
    if (allLayers().length >= MAX_LAYERS) { note(`A theme can have at most ${MAX_LAYERS} layers.`, true); return; }
    const layer = blankLayer(nextId(), kind, { ...START[kind], ...extra });
    const sel = find(selected);
    const group = sel ? (sel.layer.kind === 'group' ? sel.layer : sel.parent) : null;
    if (group && TEXT_KINDS.includes(kind) && kind !== 'marquee') { // scrolling text runs across the screen, so it is never inside a group
      if (group.children.length >= MAX_CHILDREN) { note(`A group can hold at most ${MAX_CHILDREN} layers.`, true); return; }
      layer.scale = kind === 'translit' ? 62 : kind === 'reference' ? 50 : 100;
      group.children.splice(sel.parent ? group.children.indexOf(sel.layer) + 1 : group.children.length, 0, layer);
      collapsed.delete(group.id);
    } else {
      draft.layers.push(layer);
    }
    setSelected(layer.id, false);
    changed();
    canvas.focus();
  }

  // Puts the selected layers on the screen into one new group, which takes the place of the topmost of them.
  // Text flows inside the group (side by side if they were laid out in a row); a shape or picture fills it, at the back.
  function groupLayer(id) {
    const layers = targetsOf(id).map(find).filter((f) => f && !f.parent && f.layer.kind !== 'group').map((f) => f.layer);
    if (!layers.length) return;
    if (allLayers().length >= MAX_LAYERS) { note(`A theme can have at most ${MAX_LAYERS} layers.`, true); return; }
    if (layers.length > MAX_CHILDREN) { note(`A group can hold at most ${MAX_CHILDREN} layers.`, true); return; }
    const x0 = Math.min(...layers.map((l) => l.x));
    const y0 = Math.min(...layers.map((l) => l.y));
    const x1 = Math.max(...layers.map((l) => l.x + l.w));
    const y1 = Math.max(...layers.map((l) => l.y + l.h));
    const backs = layers.filter((l) => l.kind === 'shape' || l.kind === 'image' || l.kind === 'qr');
    const flow = layers.filter((l) => !backs.includes(l)).sort((a, b) => a.y - b.y || a.x - b.x);
    const spread = (key) => (flow.length > 1 ? Math.max(...flow.map((l) => l[key])) - Math.min(...flow.map((l) => l[key])) : 0);
    const g = blankLayer(nextId(), 'group', { ...START.group, x: x0, y: y0, w: x1 - x0, h: y1 - y0, direction: spread('x') > spread('y') ? 'row' : 'column' });
    g.children = [...flow, ...backs]; // the first in the list is in front
    const top = layers.reduce((a, b) => (draft.layers.indexOf(a) > draft.layers.indexOf(b) ? a : b));
    draft.layers = draft.layers.flatMap((l) => (l === top ? [g] : layers.includes(l) ? [] : [l]));
    setSelected(g.id, false);
    changed();
  }

  // A group is dissolved (its layers keep its place on the screen); a layer in a group steps out of it.
  function ungroupLayer(id) {
    const out = [];
    for (const x of targetsOf(id)) {
      const f = find(x);
      const g = f?.parent ?? (f?.layer.kind === 'group' ? f.layer : null);
      if (!g) continue;
      const moved = f.parent ? [f.layer] : g.children;
      for (const c of moved) Object.assign(c, { x: g.x, y: g.y, w: g.w, h: g.h, size_mode: 'auto' });
      if (f.parent) {
        g.children = g.children.filter((c) => c !== f.layer);
        draft.layers.splice(draft.layers.indexOf(g) + 1, 0, f.layer);
      } else {
        draft.layers.splice(draft.layers.indexOf(g), 1, ...moved);
      }
      out.push(...moved.map((c) => c.id));
    }
    if (!out.length) return;
    setSelected(out[0], false);
    picks = new Set(out);
    changed();
    renderPanel();
  }

  // A rectangle over the group's whole area, at the back of the group (the end of its list): the group's box.
  function addBackground(groupId) {
    const g = layerOf(groupId);
    if (!g || g.kind !== 'group') return;
    if (g.children.length >= MAX_CHILDREN) { note(`A group can hold at most ${MAX_CHILDREN} layers.`, true); return; }
    const box = blankLayer(nextId(), 'shape', { name: 'Box', fill: '#000000', fill_opacity: 55, radius: 24 });
    g.children.push(box); // last in the list is the back, so the box sits behind the text
    collapsed.delete(g.id);
    setSelected(box.id, false);
    changed();
  }

  function moveToGroup(id, groupId) {
    const f = find(id);
    if (!f) return;
    const to = groupId ? layerOf(groupId) : null;
    if (groupId && (!to || to.children.length >= MAX_CHILDREN)) { note(`A group can hold at most ${MAX_CHILDREN} layers.`, true); renderPanel(); return; }
    const l = f.layer;
    const from = f.parent;
    if (from) from.children = from.children.filter((c) => c !== l);
    else draft.layers = draft.layers.filter((c) => c !== l);
    if (to) to.children.push(l);
    else {
      Object.assign(l, { x: from.x, y: from.y, w: from.w, h: from.h, size_mode: 'auto' });
      draft.layers.splice(draft.layers.indexOf(from) + 1, 0, l);
    }
    setSelected(id, false);
    changed();
  }

  function removeLayer(id) {
    const parents = [];
    for (const x of targetsOf(id)) {
      const f = find(x);
      if (!f) continue; // already gone with its group
      (f.parent ? f.parent.children : draft.layers).splice((f.parent ? f.parent.children : draft.layers).indexOf(f.layer), 1);
      if (f.parent) parents.push(f.parent.id);
    }
    selected = parents.find((p) => find(p)) ?? firstId();
    picks = new Set(selected ? [selected] : []);
    drawPreview();
    canvas.refresh();
    renderLayers();
    renderPanel();
    commit();
    syncTools();
  }

  function copyLayers(id) {
    const found = targetsOf(id).map(find).filter(Boolean);
    if (!found.length) return;
    layerClipboard = found.map((f) => ({ layer: clone(f.layer), child: !!f.parent }));
    pasteCount = 0;
  }

  // Pasted layers go on top of the screen, a little off from the original; layers copied out of a group go into the
  // selected group instead (or onto the screen as they are when none is selected).
  function pasteLayers() {
    if (!draft || !layerClipboard.length) return;
    // A designed slide has no song or verse to show, so layers of those kinds copied from a theme are left out.
    const source = design
      ? layerClipboard
        .filter((c) => DESIGN_KINDS.includes(c.layer.kind))
        .map((c) => ({ ...c, layer: { ...c.layer, children: c.layer.children.filter((k) => DESIGN_KINDS.includes(k.kind)) } }))
      : layerClipboard;
    if (!source.length) { note('Those layers show a song or a verse, so they cannot go in a slide.', true); return; }
    const needed = source.reduce((n, c) => n + 1 + c.layer.children.length, 0);
    if (allLayers().length + needed > MAX_LAYERS) { note(`A theme can have at most ${MAX_LAYERS} layers.`, true); return; }
    const taken = new Set(allLayers().map((l) => l.id));
    const fresh = () => { let i = 1; while (taken.has(`l${i}`)) i++; taken.add(`l${i}`); return `l${i}`; };
    const sel = find(selected);
    const group = sel ? (sel.layer.kind === 'group' ? sel.layer : sel.parent) : null;
    pasteCount += 1;
    const pasted = [];
    for (const { layer, child } of source) {
      const copy = clone(layer);
      copy.id = fresh();
      for (const c of copy.children) c.id = fresh();
      if (child && group && group.children.length < MAX_CHILDREN) {
        group.children.push(copy);
        collapsed.delete(group.id);
      } else {
        const shift = 2 * pasteCount;
        const base = child ? START[copy.kind] : null; // a layer from a group has no box of its own: start from the usual one
        if (base) Object.assign(copy, { x: base.x ?? 10, y: base.y ?? 10, w: base.w ?? 40, h: base.h ?? 20, scale: 100, size_mode: 'auto' });
        Object.assign(copy, { x: Math.max(0, Math.min(copy.x + shift, 100 - copy.w)), y: Math.max(0, Math.min(copy.y + shift, 100 - copy.h)) });
        draft.layers.push(copy);
      }
      pasted.push(copy.id);
    }
    setSelected(pasted[0], false);
    picks = new Set(pasted);
    changed();
    renderPanel();
  }

  function duplicateLayer(id) {
    const found = targetsOf(id).map(find).filter(Boolean);
    const needed = found.reduce((n, f) => n + 1 + f.layer.children.length, 0);
    if (allLayers().length + needed > MAX_LAYERS) { note(`A theme can have at most ${MAX_LAYERS} layers.`, true); return; }
    const taken = new Set(allLayers().map((l) => l.id));
    const fresh = () => { let i = 1; while (taken.has(`l${i}`)) i++; taken.add(`l${i}`); return `l${i}`; };
    const copies = [];
    for (const f of found) {
      if (f.parent && f.parent.children.length >= MAX_CHILDREN) { note(`A group can hold at most ${MAX_CHILDREN} layers.`, true); continue; }
      const copy = clone(f.layer);
      copy.id = fresh();
      for (const c of copy.children) c.id = fresh();
      if (!f.parent) Object.assign(copy, { x: Math.min(copy.x + 2, 100 - copy.w), y: Math.min(copy.y + 2, 100 - copy.h) });
      const list = f.parent ? f.parent.children : draft.layers;
      list.splice(list.indexOf(f.layer) + 1, 0, copy);
      copies.push(copy.id);
    }
    if (!copies.length) return;
    setSelected(copies[0], false);
    picks = new Set(copies);
    changed();
    renderPanel();
  }

  // ----- toolbar -----
  function syncTools() {
    const f = draft && selected ? find(selected) : null;
    const l = f?.layer;
    const picked = [...picks].map(find).filter(Boolean);
    toolButtons.group.disabled = !picked.some((p) => !p.parent && p.layer.kind !== 'group');
    toolButtons.ungroup.disabled = !picked.some((p) => p.parent || p.layer.kind === 'group');
    add.el.disabled = !draft;
    syncSlideTools();
    $('btn-undo').disabled = hIndex <= 0;
    $('btn-redo').disabled = hIndex >= history.length - 1;
    $('btn-theme-duplicate').disabled = !currentId || locked || themePicks.size > 1;
  }

  const add = createSelect({ label: 'Add a layer', placeholder: 'Add layer', onChange: (value) => { add.setValue(''); addLayer(value); } });
  add.setOptions(ADD_OPTIONS.filter(([value]) => !design || DESIGN_KINDS.includes(value.split(':')[0])).map(([value, label]) => ({ value, label })));
  $('layer-add-slot').append(add.el);
  $('btn-undo').addEventListener('click', undo);
  $('btn-redo').addEventListener('click', redo);

  // ----- themes from a newer version -----
  const banner = el('div', 'compat-banner', `This ${listNoun} was made with a newer version of WorshipBeam and may not look right. Update the app to edit it.`);
  banner.setAttribute('role', 'status');
  banner.hidden = true;
  $('theme-canvas-wrap').closest('.canvas-stage').before(banner);
  // Everything that edits goes quiet, so what this version does not know cannot be lost.
  function lock(on) {
    locked = on;
    banner.hidden = !on;
    for (const id of ['theme-form', 'layers-host', 'theme-canvas-wrap', 'layer-add-slot', ...(design ? ['slides-host'] : [])]) $(id).inert = on;
  }

  // ----- choosing and managing themes -----
  function choose(id) {
    const t = byId()[id];
    if (!t) return;
    dirty = false; // the theme being left was saved or discarded by the caller
    syncSave();
    if (themePicks.size) { themePicks.clear(); markThemes(); }
    currentId = id;
    lock(!!t.newer);
    name = t.name;
    deck = design ? clone(t.slides) : [clone(t.theme)];
    slideAt = 0;
    draft = deck[0];
    selected = null; // nothing is selected when a theme opens, so the panel shows the whole theme
    picks = new Set();
    history = [];
    hIndex = -1;
    pushHistory();
    renderSlides();
    renderLayers();
    renderPanel();
    drawPreview();
    canvas.refresh();
    syncCanvas();
    syncTools();
  }

  // Draws the list (narrowed by the search) with the theme being edited selected, when it is in it.
  function showList() {
    const items = shown();
    themeList.setItems(items);
    const i = items.findIndex((t) => t.id === currentId);
    if (i >= 0) themeList.select(i, { notify: false });
  }

  function renderThemes(selectId = currentId) {
    const all = rows();
    // A theme that was just made, imported or chosen must be seen: the search that hides it is cleared.
    if (query && selectId != null && all.some((t) => t.id === selectId) && !shown().some((t) => t.id === selectId)) { query = ''; searchBox.value = ''; }
    const items = shown();
    themeList.setItems(items);
    const i = items.findIndex((t) => t.id === selectId);
    if (i >= 0) themeList.select(i, { notify: false });
    const k = all.findIndex((t) => t.id === selectId);
    return all[k >= 0 ? k : 0];
  }

  async function duplicateTheme() {
    if (!draft || locked) return;
    // The copy takes the draft as it is on screen, unsaved changes included; the original keeps its saved version.
    try {
      const id = await (design ? api.createDesign : api.createTheme)(`${name} copy`, design ? deck : draft);
      await load(store);
      renderThemes(id);
      choose(id);
      renameCurrent(); // the copy's name is typed in the list, like a new file in Finder
    } catch (e) {
      showError(e, `Could not duplicate ${listNoun}`);
    }
  }

  // ----- renaming in the list -----
  // A rename is saved at once, apart from the unsaved edits on the canvas, which stay unsaved.
  function renameCurrent() {
    const id = currentId;
    if (!id || locked) return;
    renameInList({
      list: themeList,
      index: themeList.items.findIndex((t) => t.id === id),
      value: byId()[id].name,
      label: `${design ? 'Design' : 'Theme'} name`,
      onDone: (value) => { if (value) applyRename(id, value); },
    });
  }
  async function applyRename(id, value) {
    const row = byId()[id];
    if (!row || value === row.name) return;
    try {
      await saving; // after a save that is still running, so the two do not cross
      await (design ? api.updateDesign(id, value, row.slides) : api.updateTheme(id, value, row.theme));
      if (id === currentId) name = value; // the next Save keeps the new name
      const map = byId();
      const renamed = { ...map[id], name: value };
      store.set({ [mapKey]: { ...map, [id]: renamed }, [listKey]: rows().map((t) => (t.id === id ? renamed : t)) });
    } catch (e) {
      showError(e, `Could not rename ${listNoun}`);
    }
  }

  themeList.el.addEventListener('dblclick', (ev) => {
    const rowEl = ev.target.closest('.row');
    const item = rowEl && themeList.items[Number(rowEl.dataset.index)];
    if (item && item.id === currentId && !ev.shiftKey && !ev.metaKey && !ev.ctrlKey) renameCurrent();
  });
  themeList.el.addEventListener('keydown', (ev) => {
    if ((ev.key === 'F2' || ev.key === 'Enter') && currentId && !ev.shiftKey && !ev.metaKey && !ev.ctrlKey && !ev.altKey && themePicks.size < 2) {
      ev.preventDefault();
      renameCurrent();
    }
  });

  function setDefaultTheme() {
    updateDisplay(store, { themeId: currentId });
    renderThemes();
    syncTools();
  }

  // Right-click (or the Menu key) on a theme or design. The actions work on the one being edited, so they only run while
  // the row that was clicked is still that one. With several selected, only Delete applies.
  attachContextMenu(themeList, {
    keep: (t) => themePicks.size > 1 && themePicks.has(t.id),
    build(t) {
      const several = themePicks.size > 1;
      const act = (fn) => () => { if (several || t.id === currentId) fn(); };
      return [
        { label: 'Rename', keys: 'F2', disabled: several || !!t.newer, onClick: act(renameCurrent) },
        { label: 'Duplicate', disabled: several || !!t.newer, onClick: act(duplicateTheme) },
        ...(design ? [] : [{ label: 'Use as default', disabled: several || t.id === defaultId(), onClick: act(setDefaultTheme) }]),
        'separator',
        { label: 'Export…', disabled: several || !!t.newer, onClick: act(exportTheme) },
        'separator',
        { label: several ? `Delete ${themePicks.size} ${listNoun}s` : 'Delete', onClick: act(removeTheme) },
      ];
    },
  });

  async function removeTheme() {
    if (!currentId) return;
    const ids = themePicks.size > 1 ? [...themePicks] : [currentId];
    const themes = byId();
    const ok = await confirmDialog({
      openModal,
      title: ids.length > 1 ? `Delete ${listNoun}s` : `Delete ${listNoun}`,
      confirmLabel: 'Delete',
      build(body) {
        const p = el('div', 'confirm-text');
        const after = design ? 'Run-sheet items that use it show as missing.' : 'Events and items that use it go back to the default theme.';
        if (ids.length > 1) p.append('Delete ', el('strong', '', `${ids.length} ${listNoun}s`), `? ${design ? 'Run-sheet items that use them show as missing.' : 'Events and items that use them go back to the default theme.'}`);
        else p.append('Delete ', el('strong', '', themes[ids[0]].name), `? ${after}`);
        body.append(p);
      },
    });
    if (!ok) return;
    dirty = false;
    syncSave();
    themePicks.clear();
    try {
      const wasDefault = !design && ids.includes(store.get().display.themeId);
      for (const id of ids) await (design ? api.deleteDesign : api.deleteTheme)(id);
      if (wasDefault) updateDisplay(store, { themeId: null });
      for (const key of ['themeIdSongs', 'themeIdBible']) if (!design && ids.includes(store.get().display[key])) updateDisplay(store, { [key]: null }); // theme numbers are reused
      currentId = null;
      draft = null;
      deck = [];
      await load(store);
      const next = renderThemes(null);
      if (next) choose(next.id); else showNone();
    } catch (e) {
      note(String(e), true);
      await load(store);
      const next = renderThemes(null);
      if (next) choose(next.id); else showNone();
    }
  }

  // A theme goes out as a .wbtheme file (with the pictures it uses) and comes in the same way.
  const ext = design ? 'wbslide' : 'wbtheme';
  const THEME_FILES = [{ name: `WorshipBeam ${noun}`, extensions: [ext] }];

  async function exportTheme() {
    if (!currentId) return;
    try {
      if (dirty) { note(`Save the ${noun} first, then export it.`, true); return; }
      const picked = await api.chooseSavePath({ defaultPath: `${name}.${ext}`, filters: THEME_FILES });
      if (!picked) return;
      const warning = await (design ? api.exportDesign : api.exportTheme)(currentId, picked.toLowerCase().endsWith(`.${ext}`) ? picked : `${picked}.${ext}`);
      if (warning) showError(warning, 'Video not included'); // the file is saved, but without the video background
      else note(`Saved "${name}" as a ${noun} file.`);
    } catch (e) {
      note(String(e), true);
    }
  }

  async function importTheme() {
    if (!(await confirmLeave())) return;
    try {
      const picked = await api.chooseFiles({ multiple: true, filters: THEME_FILES });
      await importPaths(Array.isArray(picked) ? picked : picked ? [picked] : [], true);
    } catch (e) {
      note(String(e), true);
    }
  }

  // Adds the themes in .wbtheme files (or the designs in .wbslide files) and opens the last one added. A file that cannot be
  // added does not stop the others: what went wrong is listed once at the end. Also used when files are double-clicked.
  async function importPaths(paths, leaveChecked = false) {
    if (!paths.length) return;
    if (!leaveChecked && !(await confirmLeave())) return;
    const added = [];
    const failed = [];
    for (const path of paths) {
      try {
        added.push(await (design ? api.importDesign : api.importTheme)(path));
        await loadMedia(store); // the theme's pictures are new library items, which the next file may share
      } catch (e) {
        failed.push({ file: String(path).split(/[\\/]/).pop(), message: String(e) });
      }
    }
    if (added.length) {
      await load(store);
      renderThemes(added.at(-1));
      choose(added.at(-1));
      note(added.length === 1 ? `Added "${byId()[added[0]]?.name ?? `the ${noun}`}".` : `Added ${added.length} ${listNoun}s.`);
    }
    if (failed.length === 1) {
      const { message } = failed[0];
      showError(message, message === `This ${noun} is already in your list.` ? `${design ? 'Slide' : 'Theme'} already added` : `Could not add ${noun}`);
    } else if (failed.length) {
      showError(failed.map((f) => `${f.file}: ${f.message}`).join('\n'), `Could not add ${failed.length} files`);
    }
  }

  $('btn-theme-save').addEventListener('click', () => flushSave());
  $('btn-theme-revert').addEventListener('click', () => { if (currentId) choose(currentId); });
  on('theme.save', () => {
    if ($('btn-theme-save').offsetParent === null) return false; // the Themes tab is not on screen
    flushSave();
  });
  $('btn-theme-duplicate').addEventListener('click', duplicateTheme);
  $('btn-theme-import').addEventListener('click', importTheme);
  if (design) {
    $('btn-theme-new').addEventListener('click', async () => {
      if (!(await confirmLeave())) return;
      try {
        const id = await api.createDesign('New design', null);
        await load(store);
        renderThemes(id);
        choose(id);
        renameCurrent();
      } catch (e) {
        showError(e, 'Could not create design');
      }
    });
  }

  // ----- the screen shape of the preview -----
  // Only how the editor draws the preview: nothing is saved in the theme, whose positions are percentages of any screen.
  // It lets a theme be checked against a different screen (a portrait pillar, an LED wall, a long strip).
  const SHAPES_KEY = 'preview-shape';
  const SHAPE_PRESETS = [
    ['output', 'Same as the output'], ['1.7778', '16:9 widescreen'], ['1.6', '16:10'], ['1.3333', '4:3'], ['2.3333', '21:9 ultrawide'],
    ['0.5625', '9:16 portrait'], ['3', '3:1 wide wall'], ['6', '6:1 long strip'], ['custom', 'Custom size…'],
  ];
  const shape = { preset: 'output', w: 3840, h: 1080, ...getJson(SHAPES_KEY, {}) };
  const wrap = $('theme-canvas-wrap');
  const sizeW = input('', String(shape.w));
  const sizeH = input('', String(shape.h));
  const customSize = el('span', 'pane-actions');
  for (const [box, label] of [[sizeW, 'Preview width in pixels'], [sizeH, 'Preview height in pixels']]) {
    box.classList.add('shape-size');
    box.inputMode = 'numeric';
    box.setAttribute('aria-label', label);
  }
  customSize.append(sizeW, el('span', 'hint', '×'), sizeH);
  const aspectOf = () => {
    if (shape.preset === 'output') return store.get().outputAspect || 16 / 9;
    if (shape.preset === 'custom') return Math.min(12, Math.max(1 / 12, shape.w / shape.h));
    return Number(shape.preset);
  };
  function applyShape() {
    const a = aspectOf();
    // A tall shape is limited by the height of the window, so the whole screen stays in view.
    wrap.style.width = a >= 1.2 ? '100%' : `min(100%, max(160px, calc(60vh * ${a})))`;
    wrap.style.margin = a >= 1.2 ? '' : '0 auto';
    monitor.setAspect(a);
    canvas.refresh();
    drawPreview();
  }
  const shapeSel = createSelect({
    label: 'Screen shape of the preview',
    onChange: (v) => {
      shape.preset = v;
      customSize.hidden = v !== 'custom';
      setJson(SHAPES_KEY, shape);
      applyShape();
    },
  });
  shapeSel.setOptions(SHAPE_PRESETS.map(([value, label]) => ({ value, label })));
  shapeSel.setValue(shape.preset);
  customSize.hidden = shape.preset !== 'custom';
  const readSize = () => {
    const w = Math.round(Number(sizeW.value)), h = Math.round(Number(sizeH.value));
    const ok = w >= 1 && h >= 1 && w <= 20000 && h <= 20000;
    sizeW.classList.toggle('invalid', !(w >= 1 && w <= 20000));
    sizeH.classList.toggle('invalid', !(h >= 1 && h <= 20000));
    if (!ok) return;
    Object.assign(shape, { w, h });
    setJson(SHAPES_KEY, shape);
    applyShape();
  };
  sizeW.addEventListener('input', readSize);
  sizeH.addEventListener('input', readSize);
  $('theme-sample-slot').prepend(shapeSel.el, customSize);
  applyShape();

  store.subscribe((_, changed2) => {
    if (changed2.includes(listKey)) {
      showList();
    }
    if (changed2.includes('outputAspect') && shape.preset === 'output') applyShape();
    if (changed2.includes('display') || changed2.includes('media')) {
      drawPreview();
      renderLayers();
      syncTools();
    }
  });

  syncTools();
  return {
    el: themeList.el,
    focus: () => themeList.focus(),
    importPaths,
    flush: () => flushSave(), // used when the app is closing: unsaved changes are saved rather than lost
    activate() {
      const first = renderThemes(currentId);
      if (first && !draft) choose(first.id); else if (!first) showNone();
      themeList.focus();
    },
  };
}
