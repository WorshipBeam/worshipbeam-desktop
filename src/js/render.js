import { applyChordVars } from './chord-style.js';
import { openVideoSource } from './camera-source.js';
// Shared by the control window's live monitor and the output window. Almost no imports, so the output
// window stays tiny. A column is { lines: [{ text, lang, tl? }], ref } (see columns.js).
const FONTS = {
  sans: '"Inter", "Noto Sans Malayalam", "Noto Sans Tamil", sans-serif',
};

// A font setting is "sans" (the bundled default) or the name of an installed font. An installed font is tried first;
// whatever it cannot draw (a script it lacks) falls back to the bundled fonts, and then to the system. ("serif" was
// once a second bundled font; a theme saved with it simply uses the default now.)
export function fontStack(name) {
  if (!name || name === 'sans' || name === 'serif') return FONTS.sans;
  return `"${String(name).replace(/["\\]/g, '')}", ${FONTS.sans}`;
}

// Scripts whose letters join, stack or reorder: Arabic and its relatives, the Indic scripts, Thai, Lao, Khmer, Myanmar,
// Tibetan. Space added between their letters can pull a word apart, so text in them is not spaced unless asked.
const JOINED = new RegExp('[' + [
  'Arabic', 'Syriac', 'Mongolian', 'Nko', 'Manichaean', 'Adlam', 'Phags_Pa',
  'Devanagari', 'Bengali', 'Gurmukhi', 'Gujarati', 'Oriya', 'Tamil', 'Telugu', 'Kannada', 'Malayalam', 'Sinhala', 'Kaithi', 'Sharada', 'Brahmi', 'Saurashtra',
  'Thai', 'Lao', 'Tai_Tham', 'Tai_Viet', 'Tai_Le', 'New_Tai_Lue', 'Khmer', 'Myanmar', 'Tibetan', 'Limbu', 'Lepcha', 'Meetei_Mayek',
  'Javanese', 'Balinese', 'Sundanese', 'Batak', 'Buginese', 'Cham',
].map((s) => `\\p{Script=${s}}`).join('') + '\\u0964\\u0965]', 'u'); // plus the danda marks, which belong to no one script
export const canSpace = (text) => !JOINED.test(text);

// Per-language text styles from the Fonts page: { ml: { font, weight, line_height, scale, align, dir } }. A line in that
// language gets them instead of the theme's font and spacing.
let languageStyles = {};
export function setLanguageStyles(map) {
  languageStyles = map ?? {};
}
// Languages written right to left. Lines in them run right to left unless the Fonts page says otherwise.
const RTL_LANGUAGES = new Set(['ar', 'fa', 'he', 'ur', 'ps', 'sd', 'yi', 'ug', 'ckb', 'dv']);
export const languageStylesKey = () => JSON.stringify(languageStyles);

// Used when no theme is given (matches the "Default" theme).
// A complete layer with the same defaults as the backend's.
export const blankLayer = (id, kind, extra = {}) => ({ id, name: '', kind, visible: true, locked: false, x: 10, y: 10, w: 20, h: 20, opacity: 100, rotation: 0, font: null, weight: null, color: null, align: null, valign: null, shadow: null, line_height: null, animation: null, animation_delay: 0, animation_ms: null, bar_animation: null, bar_animation_ms: null, bar_animation_delay: 0, text_case: 'none', letter_spacing: 0, space_all_scripts: false, outline_color: null, text_fill: 'solid', text_color2: '#ffe066', text_angle: 180, outline_width: 2, line_bg: null, line_pad: 1, line_gap: 0.8, line_radius: 0, line_fit: 'full', line_fill: 'solid', line_bg2: '#000000', line_angle: 90, size_mode: 'fixed', size: 6, shrink: true, scale: 100, fill_mode: 'solid', fill: '#1c6dd0', fill2: '#0b1d3a', angle: 180, fill_opacity: 100, radius: 0, border_color: null, border_width: 0, border_style: 'solid', box_shadow: 'none', pad: 0, text: '', layout: 'row', hide_when_empty: true, shape: 'rectangle', media_id: null, fit: 'contain', clock_format: '24h', show_seconds: false, source: 'item', next_lines: 'full', direction: 'column', gap: 1, grow: 1, marquee_dir: 'left', marquee_speed: 8, marquee_from: 'text', versions: 'all', qr: '', children: [], ...extra });
const plain = (id, kind, extra) => blankLayer(id, kind, { fill_mode: 'none', size_mode: 'auto', ...extra });
export const FALLBACK_THEME = {
  font: 'sans', weight: 500, color: '#ffffff', align: 'center', shadow: 'soft', line_height: 1.5, max_lines: 0,
  transition: 'fade', transition_ms: 250,
  background: { mode: 'inherit', color: '#000000', color2: '#16427a', angle: 180, media_id: null, fit: 'cover', dim: 0 },
  layers: [plain('g1', 'group', { name: 'Text', x: 5, y: 4, w: 90, h: 92, children: [plain('t1', 'lyrics'), plain('t2', 'translit', { scale: 62, opacity: 80 }), plain('t3', 'reference', { scale: 50, opacity: 85 })] })],
};

// A theme's own background, in the shape setBackground draws; null when the theme leaves it to the event.
export function themeBackground(b) {
  if (!b || b.mode === 'inherit') return null;
  if (b.mode === 'color') return { kind: 'color', color: b.color };
  if (b.mode === 'gradient') return { kind: 'gradient', css: `linear-gradient(${b.angle}deg, ${b.color}, ${b.color2})` };
  if (!b.url) return null;
  return b.video ? { kind: 'video', url: b.url, poster: b.poster, fit: b.fit, dim: b.dim, color: '#000000' } : { kind: 'image', url: b.url, fit: b.fit, dim: b.dim, color: '#000000' };
}

const SHADOWS = {
  none: 'none',
  soft: '0 0.04em 0.12em rgba(0, 0, 0, 0.6)',
  strong: '0 0.05em 0.1em rgba(0, 0, 0, 0.9), 0 0 0.3em rgba(0, 0, 0, 0.7)',
};

// Colors are '#rrggbb' or '#rrggbbaa' (the last two digits are the color's own opacity).
function colorParts(hex) {
  const n = parseInt(hex.slice(1, 7), 16);
  return { r: n >> 16, g: (n >> 8) & 255, b: n & 255, a: hex.length === 9 ? parseInt(hex.slice(7), 16) / 255 : 1 };
}

function rgba(hex, opacity) {
  const { r, g, b, a } = colorParts(hex);
  return `rgba(${r}, ${g}, ${b}, ${Math.round(a * opacity * 10) / 1000})`;
}

function applyThemeStyle(el, t) {
  el.style.color = t.color;
  el.style.fontFamily = fontStack(t.font);
  el.style.fontWeight = String(t.weight);
  el.style.textAlign = t.align;
}

// A lyric line with its chords above the words (the band's screen). Each chord sits over the word it starts.
function chordRow(line) {
  const row = document.createElement('div');
  row.className = line.chordsOnly ? 'line chords-only' : 'line chord-line';
  row.lang = line.lang;
  if (line.chordsOnly) {
    row.textContent = line.segments.filter((s) => s.chord).map((s) => s.chord).join('    ') || '\u00a0';
    return row;
  }
  for (const seg of line.segments) {
    const cell = document.createElement('span');
    cell.className = 'cw';
    const chord = document.createElement('span');
    chord.className = 'chord';
    chord.textContent = seg.chord ?? '';
    const text = document.createElement('span');
    text.className = 'ct';
    text.textContent = seg.text;
    cell.append(chord, text);
    row.append(cell);
  }
  return row;
}

// Puts a text in an element, with its highlighted parts (`marks`: [start, end] pairs) in spans of their own.
function fillMarked(el, text, marks) {
  if (!marks?.length) { el.textContent = text; return; }
  let at = 0;
  for (const [start, end] of marks) {
    const mark = document.createElement('span');
    mark.className = 'hl';
    mark.textContent = text.slice(start, end);
    el.append(text.slice(at, start), mark);
    at = end;
  }
  el.append(text.slice(at));
}

// Where the highlighted parts of a drawn line are in its text (upper case can have changed the length of the words).
function marksIn(line) {
  let at = 0;
  const marks = [];
  for (const n of line.childNodes) {
    const end = at + n.textContent.length;
    if (n.nodeType === Node.ELEMENT_NODE && n.classList.contains('hl')) marks.push([at, end]);
    at = end;
  }
  return marks;
}

// preview: the lists in the control window take the language's font and weight only, so their rows keep their size.
export function renderLines(container, lines, { preview = false } = {}) {
  for (const line of lines) {
    if (line.segments) { container.append(chordRow(line)); continue; }
    const el = document.createElement('div');
    el.className = line.first ? 'line tl tl-first' : line.tl ? 'line tl' : 'line';
    el.lang = line.lang;
    fillMarked(el, line.text, line.marks);
    const code = String(line.lang ?? '').split('-')[0];
    const s = languageStyles[code];
    const dir = s?.dir ?? (RTL_LANGUAGES.has(code) ? 'rtl' : null);
    if (dir) el.dir = dir;
    if (s) {
      if (!preview && s.align) el.style.textAlign = s.align;
      if (s.font) el.style.fontFamily = fontStack(s.font);
      if (s.weight) el.style.fontWeight = String(s.weight);
      if (!preview && s.line_height) el.style.lineHeight = String(s.line_height);
      if (!preview && s.scale && s.scale !== 100) el.style.fontSize = `${s.scale / 100}em`;
    }
    container.append(el);
  }
}

// Opacity/transform only, as short Web Animations (no animation library needed). A slide change plays two halves: the old
// text goes out, then the new text comes in. Sliding up or down keeps going the same way (the old text leaves upward as
// the new text rises); sliding left or right sends the old text back the way the new text comes from.
const FRAMES = {
  fade: [{ opacity: 0 }, { opacity: 1 }],
  slide: [{ opacity: 0, transform: 'translateY(14px)' }, { opacity: 1, transform: 'none' }],
  slidedown: [{ opacity: 0, transform: 'translateY(-14px)' }, { opacity: 1, transform: 'none' }],
  slideleft: [{ opacity: 0, transform: 'translateX(48px)' }, { opacity: 1, transform: 'none' }],
  slideright: [{ opacity: 0, transform: 'translateX(-48px)' }, { opacity: 1, transform: 'none' }],
  zoom: [{ opacity: 0, transform: 'scale(0.96)' }, { opacity: 1, transform: 'none' }],
};
const GOES_ON = { slide: 'translateY(-14px)', slidedown: 'translateY(14px)' }; // where the old text ends, when it keeps going
const EASE_IN = 'cubic-bezier(0.22, 0.61, 0.36, 1)';  // arrives quickly, settles gently
const EASE_OUT = 'cubic-bezier(0.25, 0.8, 0.5, 1)';  // leaves quickly at first, so the old words are soon out of the way
// The old words leave over this share of the animation time, quickly at first, while the new ones come in: the two texts are
// on the screen together only briefly and faintly. (Starting the new ones later would leave a dark moment in between.)
const LEAVE = 0.35;

// Text that comes in a piece at a time: by word, letter or line. `from` is where a piece starts (null: it only fades in);
// opacity and transform only. The words are what Intl.Segmenter says they are (a conjunct is never split), and the little
// punctuation that follows a word comes in with it. Letters are only cut out of words in a script whose letters stand
// alone (Latin, Cyrillic, Greek): cutting Malayalam, Tamil, Arabic and the like would break how the letters join, so
// those words come in whole. Text kept in bars (see applyBars) is cut into its own lines, so it comes in by line.
const STAGGER = {
  words: { by: 'words', from: 'translateY(0.25em)' },
  wordsfade: { by: 'words', from: null },
  wordspop: { by: 'words', from: 'scale(0.8)' },
  wordsslide: { by: 'words', from: 'translateX(-0.6em)' },
  wordsdrop: { by: 'words', from: 'translateY(-0.5em)' },
  letters: { by: 'letters', from: null },
  lines: { by: 'lines', from: 'translateY(0.25em)' },
  linesfade: { by: 'lines', from: null },
  linesslide: { by: 'lines', from: 'translateX(-1.2em)' },
  // Blur is the one effect that is not opacity or transform only. It is applied only while a piece comes in (the frames end
  // with no filter and nothing is kept afterwards), is small, and never touches the old words, which leave with a plain fade.
  wordsblur: { by: 'words', from: null, blur: true },
  lettersblur: { by: 'letters', from: null, blur: true },
  linesblur: { by: 'lines', from: null, blur: true },
};
// How soft a piece starts: about 0.6% of the screen height (6 pixels at 1080p), never more than 10.
const blurFilter = (el, amount) => `blur(${amount ? Math.min(10, Math.max(2, Math.round((el.closest('.stage')?.offsetHeight ?? 1080) * 0.006))) : 0}px)`;
const STEP = { words: 0.3, letters: 0.08, lines: 0.5 }; // of the transition time, between one piece and the next
const SEPARATE_LETTERS = /^[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{N}]+$/u;
const wordSplitters = new Map();
const graphemeSplitters = new Map();
function splitter(cache, lang, granularity) {
  if (!cache.has(lang)) {
    let seg;
    try { seg = new Intl.Segmenter(lang, { granularity }); } catch { seg = new Intl.Segmenter(undefined, { granularity }); } // an unknown language tag
    cache.set(lang, seg);
  }
  return cache.get(lang);
}

// Puts the text back as it was, so it can be cut up another way.
function uncut(root) {
  for (const p of root.querySelectorAll('[data-p]')) p.replaceWith(p.textContent);
  for (const w of root.querySelectorAll('[data-pw]')) w.replaceWith(...w.childNodes);
  root.normalize();
}

function piecesIn(root, unit) {
  const made = root.querySelectorAll('[data-p]');
  if (made.length) {
    if (made[0].dataset.p === unit) return [...made]; // this text was cut up this way before
    uncut(root);
  }
  const pieces = [];
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const texts = [];
  for (let n = walk.nextNode(); n; n = walk.nextNode()) if (n.nodeValue.trim()) texts.push(n);
  const piece = (text, inline) => {
    const p = document.createElement('span');
    p.dataset.p = unit;
    if (!inline) p.style.display = 'inline-block'; // a block can move; an inline piece only fades
    p.textContent = text;
    pieces.push(p);
    return p;
  };
  for (const node of texts) {
    const lang = node.parentElement?.closest('[lang]')?.lang || undefined;
    const items = []; // { word, text } in order: the words, and what lies between them
    let prefix = ''; // an opening quote or bracket comes in with the word after it
    for (const { segment, isWordLike } of splitter(wordSplitters, lang, 'word').segment(node.nodeValue)) {
      const last = items.at(-1);
      const space = /\s/.test(segment);
      if (isWordLike) { items.push({ word: true, text: prefix + segment }); prefix = ''; }
      else if (last?.word && !space) last.text += segment; // closing punctuation stays with its word
      else if (!space) prefix += segment;
      else { if (prefix) { items.push({ word: false, text: prefix }); prefix = ''; } items.push({ word: false, text: segment }); }
    }
    if (prefix) items.push({ word: false, text: prefix });
    const out = document.createDocumentFragment();
    for (const item of items) {
      if (!item.word) { out.append(item.text); continue; }
      if (unit === 'letters' && SEPARATE_LETTERS.test(item.text.replace(/[^\p{L}\p{N}]/gu, ''))) {
        const word = document.createElement('span');
        word.dataset.pw = '';
        word.style.display = 'inline-block'; // the word does not break across lines
        for (const { segment } of splitter(graphemeSplitters, lang, 'grapheme').segment(item.text)) word.append(piece(segment, true));
        out.append(word);
      } else {
        out.append(piece(item.text, false));
      }
    }
    node.replaceWith(out);
  }
  return pieces;
}

// Gradient text is the gradient behind the whole text block, cut to the letters. A piece that is fading or moving is painted
// apart from its parent, so the parent's gradient would not reach it and its letters would stay clear. Each piece gets its
// own copy of the gradient, placed so that it shows the same part of it that the piece sits on in the block.
function sliceGradient(holder, pieces) {
  const whole = holder.getBoundingClientRect();
  const k = whole.width / (holder.offsetWidth || 1) || 1; // a scaled preview measures smaller than it is laid out
  const size = `${holder.offsetWidth}px ${holder.offsetHeight}px`;
  for (const p of pieces) {
    const r = p.getBoundingClientRect();
    p.style.backgroundImage = holder.style.backgroundImage;
    p.style.backgroundSize = size;
    p.style.backgroundRepeat = 'no-repeat';
    p.style.backgroundPosition = `${(whole.left - r.left) / k}px ${(whole.top - r.top) / k}px`;
    p.style.backgroundClip = 'text';
    p.style.webkitBackgroundClip = 'text';
  }
}

// The pieces a text comes in by. Text in bars comes by line (a bar is cut with its line), unless the bars animate on their
// own (`data-bars-apart`): then the words are free to come in any way, and by line means the text of each bar.
function piecesFor(el, by) {
  const apart = el.dataset.barsApart === '1';
  const unit = by === 'lines' || (!apart && el.querySelector('.bar-line')) ? 'lines' : by;
  return { unit, pieces: unit === 'lines' ? [...el.querySelectorAll(apart ? '.bar-text' : '.line')] : piecesIn(el, unit) };
}

function playStaggered(el, name, ms, delay = 0) {
  const { by, from } = STAGGER[name];
  const { unit, pieces } = piecesFor(el, by);
  if (!pieces.length) { playTransition(el, 'fade', ms, delay); return; } // nothing to take apart (a title, a clock): fade it
  const holder = el.querySelector('.text-gradient');
  if (holder) sliceGradient(holder, pieces);
  // The color behind highlighted words comes in while the words do.
  if (unit !== 'lines') el.querySelectorAll('.hl').forEach((h) => h.animate([{ backgroundColor: 'transparent' }, {}], { duration: ms, delay, easing: EASE_IN, fill: 'backwards' }));
  const step = Math.min(ms * STEP[unit], Math.max(0, 1500 - ms) / pieces.length); // the whole reveal is over within 1.5 s (or one piece's own time, if longer)
  const start = delay;
  const { blur } = STAGGER[name];
  const frames = [{ opacity: 0, ...(from ? { transform: from } : {}) }, { opacity: 1, ...(from ? { transform: 'none' } : {}) }];
  pieces.forEach((p, i) => {
    const delayOf = start + i * step;
    p.animate(frames, { duration: ms, delay: delayOf, easing: EASE_IN, fill: 'backwards' });
    // The blur is its own animation with no fill, so a piece is only filtered while it is coming in, not while it waits its turn.
    if (blur) p.animate([{ filter: blurFilter(el, true) }, { filter: blurFilter(el, false) }], { duration: ms, delay: delayOf, easing: EASE_IN });
  });
}

// The new text comes in as soon as the slide changes, while the old words leave. `delay` makes it wait, so a text can come
// after the others; with no animation it then simply appears when the delay is over.
function playTransition(el, name, ms = 250, delay = 0) {
  if (STAGGER[name]) { playStaggered(el, name, ms, delay); return; }
  if (el.dataset.barsApart === '1') { el.querySelectorAll('.bar-text').forEach((t) => playTransition(t, name, ms, delay)); return; } // the bars have their own animation
  if (el.dataset.boxed === '1') el = el.firstElementChild; // the box behind the words stays put
  const wait = delay;
  const frames = name === 'blur' ? FRAMES.fade : FRAMES[name];
  if (!frames) {
    if (delay > 0) el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 1, delay: wait, fill: 'backwards' });
    return;
  }
  // The layer's own opacity is where the fade ends, so a half-see-through layer does not flash to full first.
  const own = el.style.opacity === '' ? 1 : Number(el.style.opacity);
  const scaled = frames.map((f) => (f.opacity === undefined ? f : { ...f, opacity: f.opacity * own }));
  const run = ms;
  el.animate(scaled, { duration: run, delay: wait, easing: EASE_IN, fill: 'backwards' });
  if (name === 'blur') el.animate([{ filter: blurFilter(el, true) }, { filter: blurFilter(el, false) }], { duration: run, delay: wait, easing: EASE_IN }); // filtered only while it comes in
}

function playOut(el, name, ms) {
  const own = el.style.opacity === '' ? 1 : Number(el.style.opacity);
  const frames = GOES_ON[name]
    ? [{ opacity: own, transform: 'none' }, { opacity: 0, transform: GOES_ON[name] }]
    : [...(FRAMES[name] ?? FRAMES.fade)].reverse().map((f) => (f.opacity === undefined ? f : { ...f, opacity: f.opacity * own }));
  return el.animate(frames, { duration: ms * LEAVE, easing: EASE_OUT, fill: 'forwards' });
}

// The old words leave the way the new ones arrive: piece by piece from the start, each fading out. (Cut up the same way
// as when they came in, so a word is never split in the middle of a conjunct.)
function playStaggeredOut(el, name, ms) {
  const { by } = STAGGER[name];
  const { unit, pieces } = piecesFor(el, by);
  if (!pieces.length) return [playOut(el, 'fade', ms)];
  const holder = el.querySelector('.text-gradient');
  if (holder) sliceGradient(holder, pieces);
  const step = Math.min(ms * STEP[unit], Math.max(0, 1500 - ms) / pieces.length);
  if (unit !== 'lines') el.querySelectorAll('.hl').forEach((h) => h.animate([{}, { backgroundColor: 'transparent' }], { duration: ms * LEAVE, easing: EASE_OUT, fill: 'forwards' }));
  return pieces.map((p, i) => p.animate([{ opacity: 1 }, { opacity: 0 }], { duration: ms * LEAVE, delay: i * step, easing: EASE_OUT, fill: 'forwards' }));
}

// The bars behind the lines of text, when they animate on their own (a layer's "Bar" settings): all together, or one after
// the other for the line variants. Opacity and transform only.
const BAR_FRAMES = {
  ...FRAMES,
  grow: [{ transform: 'scaleX(0)', transformOrigin: '0 50%' }, { transform: 'none', transformOrigin: '0 50%' }],
  growcenter: [{ transform: 'scaleX(0)', transformOrigin: '50% 50%' }, { transform: 'none', transformOrigin: '50% 50%' }],
};
function barStep(name, ms, count) {
  return STAGGER[name] ? Math.min(ms * STEP.lines, Math.max(0, 1500 - ms) / count) : 0;
}
function playBars(bars, name, ms, delay = 0) {
  if (!bars.length) return;
  const staggered = STAGGER[name];
  const frames = staggered
    ? [{ opacity: 0, ...(staggered.from ? { transform: staggered.from } : {}) }, { opacity: 1, ...(staggered.from ? { transform: 'none' } : {}) }]
    : BAR_FRAMES[name];
  if (!frames) { // no animation: with a delay the bars simply appear when it is over
    if (delay > 0) bars.forEach((b) => b.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 1, delay, fill: 'backwards' }));
    return;
  }
  const step = barStep(name, ms, bars.length);
  bars.forEach((b, i) => b.animate(frames, { duration: ms, delay: delay + i * step, easing: EASE_IN, fill: 'backwards' }));
}
function playBarsOut(bars, name, ms) {
  const step = barStep(name, ms, bars.length);
  return bars.map((b, i) => (STAGGER[name]
    ? b.animate([{ opacity: 1 }, { opacity: 0 }], { duration: ms * LEAVE, delay: i * step, easing: EASE_OUT, fill: 'forwards' })
    : playOut(b, name, ms)));
}

// Keyframes shared by the background changes below.
const FADE = [{ opacity: 0 }, { opacity: 1 }];
const move = (from, to) => [{ transform: from }, { transform: to }];

const pad = (n) => String(n).padStart(2, '0');
const duration = (secs) => {
  const h = Math.floor(secs / 3600);
  return h > 0 ? `${h}:${pad(Math.floor(secs % 3600 / 60))}:${pad(secs % 60)}` : `${pad(Math.floor(secs / 60))}:${pad(secs % 60)}`;
};

// Text for a clock/timer widget at time `now` (ms since epoch). Widgets carry absolute timestamps, so the
// control window and the output window show the same value without being kept in sync every second.
//   { type: 'clock', format: '24h' | '12h', seconds }
//   { type: 'timer', mode: 'down' | 'until' | 'up', target: 'HH:MM', running, endsAt, remainingMs, startedAt, elapsedMs }
export function widgetTime(w, now = Date.now()) {
  if (w.type === 'clock') {
    const d = new Date(now);
    const h = w.format === '12h' ? d.getHours() % 12 || 12 : d.getHours();
    const tail = w.seconds ? `:${pad(d.getSeconds())}` : '';
    const text = `${w.format === '12h' ? h : pad(h)}:${pad(d.getMinutes())}${tail}`;
    return { text: w.format === '12h' ? `${text} ${d.getHours() < 12 ? 'AM' : 'PM'}` : text, done: false };
  }
  if (w.mode === 'up') {
    const ms = w.elapsedMs + (w.running ? now - w.startedAt : 0);
    return { text: duration(Math.floor(ms / 1000)), done: false };
  }
  let ms;
  if (w.mode === 'until') {
    const [h, m] = w.target.split(':').map(Number);
    const at = new Date(now);
    at.setHours(h, m, 0, 0);
    ms = at.getTime() - now;
  } else {
    ms = w.running ? w.endsAt - now : w.remainingMs;
  }
  return { text: duration(Math.ceil(Math.max(0, ms) / 1000)), done: ms <= 0 };
}

// Does the widget change by itself as time passes? (A paused timer does not need a tick.)
const ticks = (w) => w.type === 'clock' || w.mode === 'until' || w.running;

// How a changed background arrives (Settings > General > Background change). The new background is drawn over the old one;
// `in` is how it arrives, `out` how the old one leaves (it stays underneath when there is none), `through` a color to fade
// through. Opacity and transform only. "fade" is the original, and it keeps its name because the setting is saved by it.
const BG_EASE = 'cubic-bezier(0.45, 0, 0.2, 1)';
const BG_CHANGES = {
  fade: {},
  dipblack: { through: '#000000', in: [{ opacity: 0 }, { opacity: 0, offset: 0.5 }, { opacity: 1, offset: 0.5 }, { opacity: 1 }], ease: 'linear' },
  dipwhite: { through: '#ffffff', in: [{ opacity: 0 }, { opacity: 0, offset: 0.5 }, { opacity: 1, offset: 0.5 }, { opacity: 1 }], ease: 'linear' },
  zoomin: { in: [{ opacity: 0, transform: 'scale(0.85)' }, { opacity: 1, transform: 'none' }] },
  zoomout: { in: [{ opacity: 0, transform: 'scale(1.15)' }, { opacity: 1, transform: 'none' }] },
  pushleft: { in: move('translateX(100%)', 'none'), out: move('none', 'translateX(-100%)'), ease: BG_EASE },
  pushright: { in: move('translateX(-100%)', 'none'), out: move('none', 'translateX(100%)'), ease: BG_EASE },
  pushup: { in: move('translateY(100%)', 'none'), out: move('none', 'translateY(-100%)'), ease: BG_EASE },
  pushdown: { in: move('translateY(-100%)', 'none'), out: move('none', 'translateY(100%)'), ease: BG_EASE },
  slideleft: { in: move('translateX(100%)', 'none'), ease: BG_EASE },
  slideright: { in: move('translateX(-100%)', 'none'), ease: BG_EASE },
  slideup: { in: move('translateY(100%)', 'none'), ease: BG_EASE },
  slidedown: { in: move('translateY(-100%)', 'none'), ease: BG_EASE },
};

// The one stage implementation, used by the output window and (scaled down) by the control window's
// preview, so the preview is exactly what the projector shows.
//   stage:    element with class "stage" and a fixed size; content: its ".content" child
//   backdrop: element behind the stage (shows pure black for "black screen")
// state: { columns: [{ lines, ref }], black, display }
// options.video: false for small previews, which show a video's still frame instead of playing it.
// options.preview: a small copy in the control window. It plays a video item only when playItems() says so (with no output open), so the sound is not doubled.
// options.scroll: false for previews, which show scrolling text at rest instead of moving.
// options.playItems(): lets such a preview play a video item (not a looping background) while it returns true.
export function createStage(stage, content, backdrop, { video = true, camera = false, preview = false, onVideo = null, playItems = () => false, scroll = true } = {}) {
  let current = null;
  let lastSignature = '';
  let lastShown = false; // whether the last draw had text on the screen (to know when something is leaving)
  const visible = (s) => !s.black && (!!s.widget || s.columns.length > 0);
  let theme = FALLBACK_THEME;

  // Layers, bottom to top: the background, then the theme's layers in order. The clock / timer widget (a
  // full-screen countdown) takes the place and box of the first group.
  const widgetArea = document.createElement('div');
  widgetArea.className = 'theme-area';
  const widgetPanel = document.createElement('div');
  widgetPanel.className = 'theme-panel';
  content.className = 'content';
  widgetPanel.append(content);
  widgetArea.append(widgetPanel);
  widgetArea.hidden = true;
  const layerHost = document.createElement('div');
  layerHost.className = 'layer-host';
  // The layers that were on the screen a moment ago, fading out under the new ones (see fadeOutOld).
  const outHost = document.createElement('div');
  outHost.className = 'layer-host layer-out';
  stage.append(outHost, layerHost, widgetArea);
  const imageNodes = new Map(); // layer id -> its element, reused so pictures do not reload while editing
  const fitHints = new Map(); // layer id -> the text size that fitted last time
  const fitted = new Map(); // layer id -> the text size the layer was drawn at, as a fraction of the screen height
  let lastLayerKey = null; // what the layers were last drawn for; the same again needs no redraw

  // Background layer behind the text. A new background fades in over the old one; the same background
  // arriving again (next song, same look) changes nothing, so a moving background keeps playing.
  const bgHost = document.createElement('div');
  bgHost.className = 'stage-bg';
  stage.prepend(bgHost);
  let bgKey = null;
  const FIT = { cover: 'cover', contain: 'contain', stretch: 'fill' };
  // Stops a layer's videos and frees their decoders before the layer goes away.
  const release = (layer) => {
    for (const v of layer.querySelectorAll('video')) {
      v.srcObject?.getTracks().forEach((t) => t.stop()); // a camera or capture card is let go
      v.srcObject = null;
      if (v.dataset.once) onVideo?.({ gone: true });
      v.pause();
      v.removeAttribute('src');
      v.load();
    }
    layer.remove();
  };
  let held = false; // the stage is not on screen (its tab is hidden): background videos wait
  const syncVideo = (black) => {
    for (const v of bgHost.querySelectorAll('video')) {
      if (v.srcObject) { // live video: nothing is shown while hidden, so stop sending frames
        v.srcObject.getTracks().forEach((t) => { t.enabled = !(black || held || document.hidden); });
        continue;
      }
      if (black || held || document.hidden) {
        if (!v.paused) v.dataset.resume = '1';
        v.pause(); // nothing is visible, so do not decode
      } else if (!v.dataset.once || v.dataset.resume) {
        delete v.dataset.resume; // a video item that was paused on purpose stays paused
        v.play().catch(() => {});
      }
    }
  };
  const onVisibility = () => { syncVideo(!!current?.black); scheduleLive(!!current?.black); };
  document.addEventListener('visibilitychange', onVisibility);

  // A camera or capture card, drawn full screen. Only the output windows open it; previews show a plain frame.
  function liveVideoLayer(layer, bg) {
    const note = (text) => {
      const n = document.createElement('div');
      n.className = 'bg-note';
      n.textContent = text;
      layer.append(n);
    };
    if (!camera) {
      if (!video) note(bg.label ? `Live video: ${bg.label}` : 'Live video'); // the control window's previews only
      return;
    }
    const v = document.createElement('video');
    v.className = 'bg-img';
    v.muted = true;
    v.autoplay = true;
    v.playsInline = true;
    v.disablePictureInPicture = true;
    v.style.objectFit = FIT[bg.fit] ?? 'contain';
    layer.append(v);
    openVideoSource({ id: bg.deviceId, label: bg.label }, { width: { ideal: 1920 }, height: { ideal: 1080 } }).then((stream) => {
      if (!layer.isConnected) { stream.getTracks().forEach((t) => t.stop()); return; } // this layer went away while it was starting
      v.srcObject = stream;
      stream.getVideoTracks()[0]?.addEventListener('ended', () => { v.srcObject = null; note('The video source was disconnected.'); });
      v.play().catch(() => {});
    }, () => note('The video source is not available.'));
  }

  function setBackground(bg, display) {
    const plays = bg.once ? !preview || playItems() : video; // a video item plays on the output; a preview plays it only when it stands in for the output
    if (bg.kind === 'video' && !plays) bg = { ...bg, kind: 'image', url: bg.poster };
    // The playback options do not change the layer, so they must not trigger a fade or restart the video.
    const { loop: _loop, autoplay: _autoplay, own: _own, ...look } = bg;
    const key = JSON.stringify(look);
    if (key === bgKey) return;
    const first = bgKey === null;
    bgKey = key;
    const layer = document.createElement('div');
    layer.className = 'bg-layer';
    layer.style.background = bg.kind === 'gradient' ? bg.css : bg.kind === 'color' ? bg.color : bg.color ?? '#000000';
    if (bg.kind === 'camera') liveVideoLayer(layer, bg);
    if (bg.kind === 'image' || bg.kind === 'video') {
      let media;
      if (bg.kind === 'video') {
        media = document.createElement('video');
        media.muted = !bg.once;
        media.loop = !bg.once || !!bg.loop;
        media.autoplay = !bg.once || bg.autoplay !== false;
        media.playsInline = true;
        media.disablePictureInPicture = true;
        media.poster = bg.poster;
        media.src = bg.url;
        if (bg.once) {
          // A video item plays once, with sound, and reports its state so the control window can show a player.
          media.dataset.once = '1';
          const report = () => onVideo?.({ mediaId: bg.mediaId, playing: !media.paused && !media.ended, time: media.currentTime, duration: media.duration || 0, muted: media.muted, volume: media.volume, ended: media.ended, loop: media.loop });
          for (const type of ['timeupdate', 'play', 'pause', 'ended', 'loadedmetadata', 'volumechange']) media.addEventListener(type, report);
          // The system may refuse to start a video with sound: play it silently rather than not at all.
          if (media.autoplay) media.play().catch(() => { media.muted = true; media.play().catch(() => {}); });
          else media.preload = 'auto'; // waits for Play, showing its first frame
        }
      } else {
        media = document.createElement('img');
        media.alt = '';
        media.draggable = false;
        media.src = bg.url;
      }
      media.className = 'bg-img';
      media.style.objectFit = FIT[bg.fit] ?? 'cover';
      layer.append(media);
      if (bg.dim) {
        const dim = document.createElement('div');
        dim.className = 'bg-dim';
        dim.style.background = `rgba(0, 0, 0, ${bg.dim / 100})`;
        layer.append(dim);
      }
    }
    const old = [...bgHost.children];
    bgHost.append(layer);
    if (first || !old.length) return;
    const drop = () => old.forEach(release);
    const name = display.bgTransition ?? 'fade';
    const ms = display.bgTransitionMs ?? 400;
    if (name === 'none' || ms <= 0) return drop();
    const spec = BG_CHANGES[name] ?? BG_CHANGES.fade; // a setting this version does not know crossfades
    const runs = [layer.animate(spec.in ?? FADE, { duration: ms, easing: spec.ease ?? 'ease-out', fill: 'backwards' })];
    if (spec.out) for (const o of old) runs.push(o.animate(spec.out, { duration: ms, easing: spec.ease, fill: 'forwards' }));
    if (spec.through) {
      // Fade through a color: a sheet of it comes over the old background, the new one is swapped in underneath at the
      // darkest point, and the sheet goes away again.
      const sheet = document.createElement('div');
      sheet.className = 'bg-layer';
      sheet.style.background = spec.through;
      bgHost.append(sheet);
      runs.push(sheet.animate([{ opacity: 0 }, { opacity: 1, offset: 0.5 }, { opacity: 0 }], { duration: ms, easing: 'linear' }));
      Promise.allSettled(runs.map((a) => a.finished)).then(() => sheet.remove());
    }
    Promise.allSettled(runs.map((a) => a.finished)).then(drop);
  }
  let ticker = null;
  const stopTicking = () => { clearTimeout(ticker); ticker = null; };

  // ----- the theme's layers -----
  let info = {}; // { title, eventName, key, next: { lines }, timer } sent with every state
  let liveTicks = [];
  let liveTicker = null;
  let gradientCount = 0;
  const TEXT_KINDS = ['lyrics', 'translit', 'reference', 'title', 'next', 'key', 'clock', 'timer', 'text', 'marquee'];
  const LABELLED = ['lyrics', 'translit', 'reference', 'title', 'next', 'key'];
  const ANIMATED = ['lyrics', 'translit', 'reference']; // only the text moves on a slide change, never its box
  const VALIGN = { top: '0 0 auto 0', middle: 'auto 0', bottom: 'auto 0 0 0' };
  const px = (v) => `${v}px`;

  function liveText(l) {
    if (l.kind === 'clock') return widgetTime({ type: 'clock', format: l.clock_format, seconds: l.show_seconds }).text;
    if (l.kind === 'timer') return info.timer ? widgetTime(info.timer).text : '00:00';
    return '';
  }

  function updateTicks() {
    for (const { el, l } of liveTicks) el.textContent = liveText(l);
    scheduleLive(false);
  }

  // One-shot timeout aimed at the next second, only while a clock or a running timer is on screen.
  function scheduleLive(black) {
    clearTimeout(liveTicker);
    liveTicker = null;
    const needed = liveTicks.some(({ l }) => l.kind === 'clock' || (l.kind === 'timer' && info.timer?.running));
    if (needed && !black && !document.hidden) liveTicker = setTimeout(updateTicks, 1000 - (Date.now() % 1000));
  }

  const fillPaint = (l) => (l.fill_mode === 'solid' ? rgba(l.fill, l.fill_opacity) : l.fill_mode === 'gradient' ? `linear-gradient(${l.angle}deg, ${rgba(l.fill, l.fill_opacity)}, ${rgba(l.fill2, l.fill_opacity)})` : 'transparent');
  const boxShadow = (kind, k) => ({ soft: `0 ${4 * k}px ${14 * k}px rgba(0, 0, 0, 0.35)`, strong: `0 ${8 * k}px ${28 * k}px rgba(0, 0, 0, 0.6)` }[kind] ?? 'none');

  // The box behind a layer's text (fill, corners, border, shadow, padding), for a screen k times a 1080-pixel one.
  function boxStyle(node, l, k, H) {
    const border = l.border_color && l.border_width;
    node.style.background = fillPaint(l);
    node.style.borderRadius = l.radius ? px(l.radius * k) : '0';
    node.style.border = border ? `${l.border_width * k}px ${l.border_style} ${l.border_color}` : 'none';
    node.style.boxShadow = l.fill_mode !== 'none' || border ? boxShadow(l.box_shadow, k) : 'none';
    node.style.padding = l.pad ? px((H * l.pad) / 100) : '0';
  }

  // Only the style fields a layer sets itself; the rest follows the theme.
  function textStyle(node, l) {
    if (l.font) node.style.fontFamily = fontStack(l.font);
    if (l.weight) node.style.fontWeight = String(l.weight);
    if (l.color) node.style.color = l.color;
    if (l.align) node.style.textAlign = l.align;
    if (l.shadow) node.style.textShadow = SHADOWS[l.shadow] ?? 'none';
    if (l.line_height) node.style.lineHeight = String(l.line_height);
  }

  // Text colored by a gradient: the gradient is the background of the text block, cut to the shape of the letters. A
  // text-shadow would show through the clear letters, so the shadow is drawn around the finished letters instead.
  function gradientText(node, text, l) {
    text.classList.add('text-gradient'); // the copy that fades out keeps its gradient
    text.style.backgroundImage = `linear-gradient(${l.text_angle}deg, currentColor, ${l.text_color2})`;
    text.style.backgroundClip = 'text';
    text.style.webkitBackgroundClip = 'text';
    text.style.webkitTextFillColor = 'transparent';
    const shadow = l.shadow ? SHADOWS[l.shadow] ?? 'none' : layerHost.style.textShadow; // the layer's own, else the theme's
    node.style.textShadow = 'none';
    if (shadow && shadow !== 'none') {
      // "x y blur color" for each comma-separated shadow (commas inside rgba() do not count)
      const parts = shadow.split(/,(?![^(]*\))/).map((p) => p.trim()).filter(Boolean);
      text.style.filter = parts.map((p) => `drop-shadow(${p})`).join(' ');
    }
  }

  // Upper or lower case, by the rules of each line's own language (so Turkish i and Greek final sigma come out right).
  // Scripts without case, such as Indic scripts, Arabic and Thai, come through unchanged. Clocks and timers redraw their own text, so they are left as they are.
  function applyCase(text, mode) {
    if (mode !== 'upper' && mode !== 'lower') return;
    const walk = document.createTreeWalker(text, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      const lang = n.parentElement?.closest('[lang]')?.lang || undefined;
      try {
        n.nodeValue = mode === 'upper' ? n.nodeValue.toLocaleUpperCase(lang) : n.nodeValue.toLocaleLowerCase(lang);
      } catch {
        // A language tag the browser does not accept: use the plain rules.
        n.nodeValue = mode === 'upper' ? n.nodeValue.toUpperCase() : n.nodeValue.toLowerCase();
      }
    }
  }

  // Space between letters. By default a line gets it only when it holds no script whose letters join or combine
  // (spacing can pull those apart); the layer can ask for every script to be spaced.
  function applySpacing(text, em, allScripts) {
    if (!em) return;
    const walk = document.createTreeWalker(text, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      if (allScripts || canSpace(n.nodeValue)) n.parentElement.style.letterSpacing = `${em}em`;
    }
  }

  // A bar behind each line of lyrics or transliteration, with space between the bars. A bar belongs to a line as it
  // is drawn on the screen: a lyric line that wraps gets one bar for each part, so the bars always follow the text.
  // Here the lines only get their bar settings; `resplit` cuts them into bars once the width and text size are known.
  function applyBars(text, l, k, H, group) {
    const align = l.align ?? group?.align ?? current?.theme?.align;
    const edge = { left: 'flex-start', center: 'center', right: 'flex-end', justify: 'flex-start' }[align ?? 'center'];
    const bars = {
      paint: l.line_fill === 'gradient' ? `linear-gradient(${l.line_angle}deg, ${l.line_bg}, ${l.line_bg2})` : l.line_bg,
      pad: px((H * l.line_pad) / 100),
      gap: px((H * l.line_gap) / 100),
      radius: l.line_radius ? px(l.line_radius * k) : '0',
      fit: l.line_fit,
      edge,
      justify: align === 'justify',
    };
    for (const box of text.classList.contains('layer-text') && text.querySelector('.layer-col') ? text.querySelectorAll('.layer-col') : [text]) {
      box.style.display = 'flex';
      box.style.flexDirection = 'column';
      box.style.gap = bars.gap;
      for (const line of box.children) {
        line.classList.add('bar-line');
        line._bars = bars;
        line.dataset.full = line.textContent;
        line._marks = marksIn(line); // cutting the line into bars draws its words again
        line.style.display = 'flex';
        line.style.flexDirection = 'column';
        line.style.gap = bars.gap;
      }
    }
  }

  // Cuts each bar line under `root` into the lines the text wraps into, and gives each its own bar. The words are
  // measured in place (a word is whatever Intl.Segmenter says, so a conjunct is never split), and the measuring is
  // done again whenever the text size changes, because the line breaks move with it.
  const wordCutters = new Map();
  const cutter = (lang, granularity) => {
    const key = `${lang}|${granularity}`;
    if (!wordCutters.has(key)) {
      let seg;
      try { seg = new Intl.Segmenter(lang, { granularity }); } catch { seg = new Intl.Segmenter(undefined, { granularity }); } // an unknown language tag
      wordCutters.set(key, seg);
    }
    return wordCutters.get(key);
  };
  const spanOf = (text) => {
    const w = document.createElement('span');
    w.textContent = text;
    return w;
  };
  function resplit(root) {
    const lines = [...root.querySelectorAll('.bar-line')].filter((line) => line.dataset.full.trim());
    if (!lines.length) return;
    // Two passes, so the page is laid out once for all the lines rather than once for each: first every line gets
    // its words, then the words are measured.
    const probes = lines.map((line) => {
      const b = line._bars;
      const lang = line.lang || undefined;
      const probe = document.createElement('div');
      probe.style.paddingInline = b.pad; // the same width the bars will have, so the breaks match
      probe.style.overflowWrap = 'anywhere'; // a word wider than the layer still breaks (see below)
      const words = [...cutter(lang, 'word').segment(line.dataset.full)].map((seg) => spanOf(seg.segment));
      probe.append(...words);
      line.replaceChildren(probe);
      return { line, b, lang, probe, words };
    });
    for (const p of probes) {
      // A word wider than the layer is cut between its letters (whole grapheme clusters, so a conjunct stays whole).
      const room = p.probe.clientWidth - 2 * parseFloat(p.b.pad);
      p.words = p.words.flatMap((w) => {
        if (w.offsetWidth <= room) return [w];
        const pieces = [...cutter(p.lang, 'grapheme').segment(w.textContent)].map((seg) => spanOf(seg.segment));
        w.replaceWith(...pieces);
        return pieces;
      });
    }
    const cut = probes.map((p) => {
      const rows = [''];
      let top = null;
      for (const w of p.words) {
        if (w.textContent.trim() && (top === null || Math.abs(w.offsetTop - top) > 1)) {
          if (top !== null) rows.push('');
          top = w.offsetTop;
        }
        rows[rows.length - 1] += w.textContent;
      }
      return rows;
    });
    probes.forEach(({ line, b }, n) => {
      const rows = cut[n];
      let at = 0; // where the row starts in the whole line
      line.replaceChildren(...rows.map((t, i) => {
        // The bar is a box of its own behind the text, so it can animate apart from the words.
        const part = document.createElement('div');
        part.className = 'bar-part';
        const bg = document.createElement('div');
        bg.className = 'bar-bg';
        bg.style.cssText = `background: ${b.paint}; border-radius: ${b.radius};`;
        const text = document.createElement('span');
        text.className = 'bar-text';
        const from = at + t.length - t.trimStart().length;
        const shown = t.trim();
        at += t.length;
        fillMarked(text, shown, line._marks
          .map(([s, e]) => [Math.max(0, s - from), Math.min(shown.length, e - from)])
          .filter(([s, e]) => e > s));
        part.append(bg, text);
        part.style.cssText = `white-space: nowrap; padding: ${b.pad};`;
        if (b.fit === 'text') { part.style.width = 'fit-content'; part.style.alignSelf = b.edge; }
        else if (b.justify && i < rows.length - 1) part.style.textAlignLast = 'justify';
        return part;
      }));
    });
  }

  // {event} and {date} in a text layer become the event's name and date (an event's date as a long date, such as
  // "October 26, 2026"); with no event or no date they become nothing, so the screen never shows the braces.
  function fillPlaceholders(t) {
    if (!t.includes('{')) return t;
    const [y, m, d] = String(info.eventDate ?? '').split('-').map(Number);
    const date = y ? new Date(y, m - 1, d).toLocaleDateString(undefined, { dateStyle: 'long' }) : '';
    return t.replaceAll('{event}', info.eventName ?? '').replaceAll('{date}', date);
  }

  // Fills a layer's text element. Returns false when there is nothing to show.
  function fillText(text, l, cols) {
    // In the theme editor, a text layer shows its own name, so every layer can be found without choosing a sample.
    const label = current?.labels?.[l.id];
    if (label !== undefined && LABELLED.includes(l.kind)) {
      const line = document.createElement('div');
      line.className = 'line'; // so a line-by-line animation has a line to bring in
      line.textContent = label;
      text.append(line);
      return true;
    }
    // The versions on screen: up to three when a lyrics layer shows them all, else one for each lyrics layer. A theme
    // with no lyrics layer can still name them.
    const onScreen = cols.slice(0, Math.max(versionOf.size, allVersions ? 3 : 0) || 3);
    if (l.kind === 'lyrics' && l.versions !== 'one') {
      const row = l.layout === 'row';
      text.style.display = 'flex';
      text.style.flexDirection = row ? 'row' : 'column';
      text.style.gap = row ? px(stage.offsetWidth * 0.04) : '0.4em';
      for (const c of cols.slice(0, 3)) {
        const lines = c.lines.filter((x) => !x.tl);
        if (!lines.length) continue;
        const col = document.createElement('div');
        col.className = 'layer-col';
        renderLines(col, lines.map((x) => ({ ...x, first: false })));
        text.append(col);
      }
      return text.childElementCount > 0;
    }
    if (l.kind === 'lyrics') {
      // One version for each lyrics layer: the first layer in the list shows the first version, the next layer the
      // next one, and so on. A song has one version, so the other lyrics layers stay empty.
      const c = cols[versionOf.get(l.id) ?? 0];
      const lines = c ? c.lines.filter((x) => !x.tl) : [];
      if (!lines.length) return false;
      const col = document.createElement('div');
      col.className = 'layer-col';
      renderLines(col, lines.map((x) => ({ ...x, first: false })));
      text.append(col);
      return true;
    }
    if (l.kind === 'translit') {
      for (const c of onScreen) renderLines(text, c.lines.filter((x) => x.tl && x.text !== '').map((x) => ({ text: x.text, lang: x.lang, marks: x.marks })));
      return text.childElementCount > 0;
    }
    if (l.kind === 'reference') {
      // One reference, from the first version, with every version shown named after it: John 3:16 (KJV, ASV).
      // The Bible version setting in the right pane turns the names off.
      const ref = onScreen.find((c) => c.ref)?.ref;
      if (ref) {
        const names = current?.display?.showVersion === 'hide' ? [] : [...new Set(onScreen.map((c) => c.version).filter(Boolean))];
        const line = document.createElement('div');
        line.textContent = names.length ? `${ref} (${names.join(', ')})` : ref;
        text.append(line);
      }
      return text.childElementCount > 0;
    }
    if (l.kind === 'text') {
      text.textContent = fillPlaceholders(l.text);
      return l.text !== '';
    }
    if (l.kind === 'marquee') {
      const upDown = l.marquee_dir === 'up' || l.marquee_dir === 'down';
      let words = l.marquee_from === 'lyrics'
        ? onScreen.flatMap((c) => c.lines.filter((x) => !x.tl).map((x) => x.text)).join(upDown ? '\n' : '   •   ')
        : fillPlaceholders(l.text);
      // The theme editor has no sample lyrics, so scrolling lyrics show the layer's name there.
      if (l.marquee_from === 'lyrics' && !words.trim()) words = current?.labels?.[l.id] ?? '';
      if (!words) return false;
      // One copy of the words; drawLayers repeats it to fill the layer once the size is known.
      const track = document.createElement('div');
      track.className = upDown ? 'marquee-track marquee-vertical' : 'marquee-track';
      const unit = document.createElement('span');
      unit.className = 'marquee-unit';
      unit.textContent = words;
      const lang = cols.flatMap((c) => c.lines).find((x) => !x.tl)?.lang;
      if (l.marquee_from === 'lyrics' && lang) unit.lang = lang;
      track.append(unit);
      text.append(track);
      return true;
    }
    if (l.kind === 'title') {
      text.textContent = (l.source === 'event' ? info.eventName : info.title) ?? '';
      return text.textContent !== '';
    }
    if (l.kind === 'key') {
      text.textContent = info.key ? `${l.text ? `${l.text} ` : ''}${info.key}` : '';
      return text.textContent !== '';
    }
    if (l.kind === 'next') {
      const lines = (l.next_lines === 'first' ? info.next?.lines.slice(0, 1) : info.next?.lines) ?? [];
      if (l.text && lines.length) {
        const label = document.createElement('div');
        label.className = 'next-label';
        label.textContent = l.text;
        text.append(label);
      }
      for (const line of lines) {
        const row = document.createElement('div');
        row.lang = line.lang ?? '';
        row.textContent = line.text;
        text.append(row);
      }
      return lines.length > 0;
    }
    // clock, timer
    text.textContent = liveText(l);
    liveTicks.push({ el: text, l });
    return true;
  }

  // One text layer (also used for the members of a group). Null when empty and allowed to collapse.
  function buildText(l, cols, k, H, group) {
    const node = document.createElement('div');
    node.className = `layer layer-${l.kind}`;
    node.dataset.lid = l.id; // so the copy of this text that leaves later knows which layer it was (see fadeOutOld)
    const text = document.createElement('div');
    text.className = 'layer-text';
    const filled = fillText(text, l, cols);
    if (!filled && l.hide_when_empty) {
      liveTicks = liveTicks.filter((t) => t.el !== text);
      return null;
    }
    if (l.kind !== 'clock' && l.kind !== 'timer') applyCase(text, l.text_case !== 'none' ? l.text_case : group?.text_case); // a clock or timer redraws its own text every second
    const spaced = l.letter_spacing ? l : group; // the layer's own spacing, else its group's
    applySpacing(text, spaced?.letter_spacing || 0, !!spaced?.space_all_scripts);
    const outline = l.outline_color ? l : group?.outline_color ? group : null;
    if (outline?.outline_width) {
      // The stroke is painted under the letters, so only its outer half shows: twice the width gives the width asked for.
      node.style.webkitTextStroke = `${outline.outline_width * 2 * k}px ${outline.outline_color}`;
      node.style.paintOrder = 'stroke fill';
    }
    const barred = !!l.line_bg && (l.kind === 'lyrics' || l.kind === 'translit');
    if (barred) {
      applyBars(text, l, k, H, group);
      if (l.bar_animation) node.dataset.barsApart = '1'; // the bars animate on their own (see playTransition, playBars)
    }
    node.style.opacity = String(l.opacity / 100);
    textStyle(node, l);
    boxStyle(node, l, k, H); // an optional background, corners, border and padding behind the text
    if (l.fill_mode !== 'none' || (l.border_color && l.border_width)) node.dataset.boxed = '1'; // see playTransition
    if (l.text_fill === 'gradient' && !barred) gradientText(node, text, l); // a bar would cover the gradient
    text.style.margin = VALIGN[l.valign ?? 'middle'];
    node.append(text);
    if (group) {
      node.style.fontSize = `${l.scale / 100}em`;
      node.style.flex = group.direction === 'row' ? `${l.grow} 1 0` : '0 0 auto';
    }
    return node;
  }

  function place(node, l, W, H) {
    node.style.left = px((W * l.x) / 100);
    node.style.top = px((H * l.y) / 100);
    node.style.width = px((W * l.w) / 100);
    node.style.height = px((H * l.h) / 100);
    if (l.rotation) node.style.transform = `rotate(${l.rotation}deg)`;
  }

  // A group places its text in a row or a column. A shape or picture inside it fills the whole group, like a box.
  // The group's layers are stacked as the layers list shows them: the first is in front, so a box that is last
  // in the list is behind the text, and one moved above the text covers it.
  function buildGroup(g, cols, k, W, H) {
    const kids = g.children.filter((c) => c.visible);
    const flow = [];
    const nodes = [];
    kids.forEach((c, i) => {
      let node;
      if (TEXT_KINDS.includes(c.kind)) {
        node = buildText(c, cols, k, H, g);
        if (!node) return;
        flow.push(node);
        if (ANIMATED.includes(c.kind)) animated.push({ node, l: c });
        node.style.position = 'relative';
      } else if (c.kind === 'shape' || c.kind === 'image' || c.kind === 'qr') {
        node = c.kind === 'shape' ? buildShape(c, k, W, H) : c.kind === 'qr' ? buildQr(c, k, H) : buildImage(c, k);
        node.classList.add('layer-backdrop');
        node.dataset.lid = c.id; // so the theme editor can outline it on the canvas (see rectOf)
      } else return;
      node.style.zIndex = String(kids.length - i);
      nodes.push(node);
    });
    if (!flow.length && g.hide_when_empty) return null;
    const node = document.createElement('div');
    node.className = 'layer layer-group';
    place(node, g, W, H);
    node.style.flexDirection = g.direction;
    node.style.gap = px((H * g.gap) / 100);
    node.style.opacity = String(g.opacity / 100);
    node.style.padding = g.pad ? px((H * g.pad) / 100) : '0';
    textStyle(node, g);
    node.append(...nodes);
    if (g.direction === 'column' && flow.length) {
      // Auto margins place the group's texts without clipping their start edge when they overflow.
      const v = g.valign ?? 'middle';
      if (v !== 'top') flow[0].style.marginTop = 'auto';
      if (v !== 'bottom') flow[flow.length - 1].style.marginBottom = 'auto';
    }
    return node;
  }

  const svgEl = (tag, attrs) => {
    const e = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [name, value] of Object.entries(attrs)) e.setAttribute(name, value);
    return e;
  };

  function buildShape(l, k, W, H) {
    let node;
    if (l.shape === 'rectangle' || l.shape === 'ellipse') {
      node = document.createElement('div');
      boxStyle(node, { ...l, pad: 0 }, k, H);
      if (l.shape === 'ellipse') node.style.borderRadius = '50%';
    } else {
      // Triangles, lines and arrows are drawn as paths. Lines and arrows take their color from the fill and
      // their thickness from the border width.
      const stroked = l.shape !== 'triangle';
      const width = stroked ? Math.max(1, l.border_width || 6) * k : l.border_color && l.border_width ? l.border_width * k : 0;
      const gid = `wbg${++gradientCount}`;
      node = svgEl('svg', { viewBox: '0 0 100 100', preserveAspectRatio: 'none' });
      node.style.overflow = 'visible';
      node.style.display = 'block';
      const defs = svgEl('defs', {});
      let paint = l.fill_mode === 'none' ? 'none' : l.fill.slice(0, 7);
      let paintOpacity = (l.fill_opacity / 100) * (l.fill_mode === 'solid' ? colorParts(l.fill).a : 1);
      if (l.fill_mode === 'gradient') {
        const dx = Math.sin((l.angle * Math.PI) / 180);
        const dy = -Math.cos((l.angle * Math.PI) / 180);
        const grad = svgEl('linearGradient', { id: gid, gradientUnits: 'userSpaceOnUse', x1: 50 - 50 * dx, y1: 50 - 50 * dy, x2: 50 + 50 * dx, y2: 50 + 50 * dy });
        const stop = (offset, c) => svgEl('stop', { offset, 'stop-color': c.slice(0, 7), 'stop-opacity': colorParts(c).a * paintOpacity });
        grad.append(stop('0', l.fill), stop('1', l.fill2));
        defs.append(grad);
        paint = `url(#${gid})`;
        paintOpacity = 1;
      }
      node.append(defs);
      const line = { 'vector-effect': 'non-scaling-stroke', 'stroke-linejoin': 'round' };
      if (l.border_style === 'dashed') line['stroke-dasharray'] = `${Math.max(width, 1) * 2.5} ${Math.max(width, 1) * 1.5}`;
      if (l.shape === 'triangle') {
        const border = l.border_color && l.border_width;
        node.append(svgEl('polygon', { points: '50,0 100,100 0,100', fill: paint, 'fill-opacity': paintOpacity, ...(border ? { stroke: l.border_color, 'stroke-width': width, ...line } : {}) }));
      } else {
        const d = l.shape === 'line' ? 'M 0 50 L 100 50' : 'M 0 50 L 100 50 M 78 12 L 100 50 L 78 88';
        node.append(svgEl('path', { d, fill: 'none', stroke: paint, 'stroke-opacity': paintOpacity, 'stroke-width': width, 'stroke-linecap': 'round', ...line }));
      }
      if (l.box_shadow !== 'none') node.style.filter = `drop-shadow(${l.box_shadow === 'soft' ? `0 ${4 * k}px ${8 * k}px rgba(0, 0, 0, 0.4)` : `0 ${8 * k}px ${16 * k}px rgba(0, 0, 0, 0.7)`})`;
    }
    node.classList.add('layer', 'layer-shape');
    node.style.opacity = String(l.opacity / 100);
    if (node instanceof HTMLElement && l.box_shadow !== 'none' && l.fill_mode === 'none' && !l.border_color) node.style.boxShadow = 'none';
    return node;
  }

  // A QR code: its squares (made by the backend from the layer's text) as one path, on a box that is the quiet zone around it.
  function buildQr(l, k, H) {
    const node = document.createElement('div');
    node.className = 'layer layer-qr';
    node.style.opacity = String(l.opacity / 100);
    boxStyle(node, l, k, H); // the background (with its see-through color), corners, margin, border and shadow, like any box
    node.style.boxSizing = 'border-box';
    const [size, bits = ''] = (l.qr ?? '').split(':');
    const n = Number(size);
    if (!(n > 0) || bits.length !== n * n) return node; // no text yet: nothing to draw
    let d = '';
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        if (bits[y * n + x] !== '1') continue;
        let run = 1;
        while (x + run < n && bits[y * n + x + run] === '1') run++;
        d += `M${x} ${y}h${run}v1h-${run}z`;
        x += run;
      }
    }
    const svg = svgEl('svg', { viewBox: `0 0 ${n} ${n}`, preserveAspectRatio: 'xMidYMid meet', 'shape-rendering': 'crispEdges' });
    svg.style.cssText = 'display:block;width:100%;height:100%';
    svg.append(svgEl('path', { d, fill: l.color ?? '#000000' }));
    node.append(svg);
    return node;
  }

  function buildImage(l, k) {
    let node = imageNodes.get(l.id);
    if (!node) {
      node = document.createElement('div');
      const img = document.createElement('img');
      img.alt = '';
      img.draggable = false;
      node.append(img);
      imageNodes.set(l.id, node);
    }
    node.className = 'layer layer-image';
    const img = node.firstElementChild;
    if ((l.url ?? '') !== img.dataset.src) {
      img.dataset.src = l.url ?? '';
      if (l.url) img.src = l.url;
      else img.removeAttribute('src');
    }
    img.style.objectFit = { cover: 'cover', contain: 'contain', stretch: 'fill' }[l.fit] ?? 'contain';
    img.style.borderRadius = l.radius ? px(l.radius * k) : '0';
    img.hidden = !l.url;
    node.style.opacity = String(l.opacity / 100);
    node.style.borderRadius = l.radius ? px(l.radius * k) : '0';
    node.style.border = l.border_color && l.border_width ? `${l.border_width * k}px ${l.border_style} ${l.border_color}` : 'none';
    node.style.boxShadow = boxShadow(l.box_shadow, k);
    return node;
  }

  // Largest font size (px) that does not overflow, up to `cap`; bisection, no polling. `guess` is the size that fitted
  // last time: consecutive slides usually fit at nearly the same size, so two measurements often settle it.
  function bisect(apply, overflows, availH, cap, lo = 16, guess = 0) {
    let hi = Math.max(lo * 2, Math.floor(Math.min(availH / 2, cap)));
    if (guess > lo && guess < hi) {
      apply(guess);
      if (overflows()) hi = guess - 1;
      else {
        lo = guess;
        apply(guess + 3);
        if (overflows()) { apply(lo); return lo; }
        lo = guess + 3;
      }
    }
    while (hi - lo > 2) {
      const mid = (lo + hi) >> 1;
      apply(mid);
      if (overflows()) hi = mid - 1;
      else lo = mid;
    }
    apply(lo);
    return lo;
  }

  // Automatic: as large as fits. Fixed: the layer's size, which still shrinks if the text is too long unless
  // the layer says otherwise. Everything in a group scales from the group's size, so it stays in proportion.
  function fitLayer(node, l, H) {
    const fixed = l.size_mode === 'fixed';
    const cap = fixed ? (H * l.size) / 100 : Infinity;
    const setSize = (size) => { node.style.fontSize = px(size); resplit(node); }; // the bars follow the line breaks
    setSize(cap === Infinity ? 16 : cap);
    if (fixed && !l.shrink) return breakWideWords(node);
    const over = () => node.scrollHeight > node.clientHeight || node.scrollWidth > node.clientWidth
      || [...node.children].some((c) => c.scrollHeight > c.clientHeight || c.scrollWidth > c.clientWidth);
    if (fixed && !over()) return; // the usual case: the text fits at its size, so one measurement is enough
    const cs = getComputedStyle(node);
    const availH = node.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
    fitHints.set(l.id, bisect(setSize, over, availH, cap, fixed ? 8 : 16, fitHints.get(l.id) ?? 0));
    breakWideWords(node);
  }

  // Versions or languages side by side: a word that is still wider than its column (the text cannot shrink further, or
  // shrinking is switched off) would run into the next column. It is broken between letters instead (whole grapheme
  // clusters, so a conjunct stays whole). The size is tried first, so a word that fits at a smaller size is never cut.
  function breakWideWords(node) {
    for (const col of node.querySelectorAll('.layer-col')) {
      if (col.scrollWidth > col.clientWidth) col.style.overflowWrap = 'anywhere';
    }
  }

  // Puts a copy of the text that is on the screen under the layers and fades it out, so the old words leave instead of
  // vanishing. Only the words fade (boxes, pictures and stage items stay as drawn). `plan(layer)` says how each one
  // leaves ({ name, ms }): the way it arrives, so a text that comes in word by word also goes word by word. Returns false
  // when there was nothing to fade. Call it before the layers are drawn again.
  let outToken = 0;
  function fadeOutOld(plan) {
    const token = ++outToken;
    outHost.replaceChildren();
    if (!layerHost.childElementCount) return false;
    outHost.style.lineHeight = layerHost.style.lineHeight;
    outHost.style.textShadow = layerHost.style.textShadow;
    outHost.append(...[...layerHost.children].map((n) => n.cloneNode(true)));
    const words = outHost.querySelectorAll('.layer-lyrics, .layer-translit, .layer-reference');
    if (!words.length) { outHost.replaceChildren(); return false; }
    // A layer's own box is drawn at once by the new layers, so the old words fade over it, not hidden beneath it.
    outHost.classList.toggle('over', [...words].some((w) => w.dataset.boxed === '1'));
    const was = new Map(animated.map(({ l }) => [l.id, l])); // the layers that were drawn, before they are drawn again
    const runs = [];
    for (const w of words) {
      const l = was.get(w.dataset.lid);
      const { name, ms } = plan(l);
      if (w.dataset.barsApart === '1' && l?.bar_animation) { // the bars leave their own way, and so do the words
        const bars = [...w.querySelectorAll('.bar-bg')];
        if (l.bar_animation === 'none') bars.forEach((b) => b.remove());
        else runs.push(...playBarsOut(bars, l.bar_animation, l.bar_animation_ms ?? ms));
        if (name === 'none') w.querySelectorAll('.bar-text').forEach((t) => t.remove());
        else if (STAGGER[name]) runs.push(...playStaggeredOut(w, name, ms));
        else runs.push(...[...w.querySelectorAll('.bar-text')].map((t) => playOut(t, name, ms)));
      } else if (name === 'none') w.remove(); // no animation: it is gone at once
      else runs.push(...(STAGGER[name] ? playStaggeredOut(w, name, ms) : [playOut(w, name, ms)]));
    }
    Promise.allSettled(runs.map((a) => a.finished)).then(() => { if (token === outToken) outHost.replaceChildren(); });
    return true;
  }

  // Draws every layer of the theme for the current content. Pictures are reused, and so is a text layer or group that
  // is exactly as it was drawn last time (editing one layer in the theme designer leaves the others untouched: no
  // rebuild, no new fitting, no flicker). Anything that moves or ticks by itself is always drawn again.
  // Which version each one-version lyrics layer shows: counted down the layers list. `allVersions` is true when a
  // lyrics layer shows every version in its own box.
  const versionOf = new Map();
  let allVersions = false;
  // The list shows the top-level layers last first, and the layers of a group in their own order.
  // A hidden layer, or a layer in a hidden group, is not drawn and does not take a version.
  function numberLyrics(layers) {
    for (const x of [...layers].reverse()) {
      if (!x.visible) continue;
      for (const l of [x, ...(x.children ?? [])]) {
        if (!l.visible || l.kind !== 'lyrics') continue;
        if (l.versions === 'one') versionOf.set(l.id, versionOf.size);
        else allVersions = true;
      }
    }
  }
  let animated = [];
  let layerCache = new Map(); // layer id -> { key, node, size } from the last draw
  const moving = (l) => l.kind === 'marquee' || l.kind === 'clock' || l.kind === 'timer' || (l.children ?? []).some(moving);
  function drawLayers(t, cols) {
    const W = stage.offsetWidth;
    const H = stage.offsetHeight;
    const k = H / 1080; // pixel sizes in a theme are for a 1080-pixel-high screen
    layerHost.style.lineHeight = String(t.line_height ?? 1.5);
    layerHost.style.textShadow = SHADOWS[t.shadow] ?? 'none';
    liveTicks = [];
    animated = [];
    versionOf.clear();
    allVersions = false;
    numberLyrics(t.layers ?? []);
    const fits = [];
    const nodes = [];
    const seen = new Set();
    const kept = [];
    const nextCache = new Map();
    const context = JSON.stringify([{ ...t, layers: 0, background: 0 }, cols, current?.labels ?? null, [...versionOf], allVersions, info, languageStylesKey(), W, H]);
    for (const l of t.layers ?? []) {
      if (l.kind === 'image') seen.add(l.id);
      for (const c of l.children ?? []) if (c.kind === 'image') seen.add(c.id);
      if (!l.visible) continue;
      const cacheable = (l.kind === 'group' || l.kind === 'qr' || TEXT_KINDS.includes(l.kind)) && !moving(l);
      const key = cacheable ? context + JSON.stringify(l) : null;
      const hit = key && layerCache.get(l.id);
      if (hit && hit.key === key) {
        nodes.push(hit.node);
        kept.push({ l, size: hit.size });
        nextCache.set(l.id, hit);
        if (ANIMATED.includes(l.kind)) animated.push({ node: hit.node, l });
        continue;
      }
      let node = null;
      if (l.kind === 'group') node = buildGroup(l, cols, k, W, H);
      else if (TEXT_KINDS.includes(l.kind)) {
        node = buildText(l, cols, k, H, null);
        if (node) place(node, l, W, H);
      } else if (l.kind === 'image') {
        node = buildImage(l, k);
        place(node, l, W, H);
      } else if (l.kind === 'shape') {
        node = buildShape(l, k, W, H);
        place(node, l, W, H);
      } else if (l.kind === 'qr') {
        node = buildQr(l, k, H);
        place(node, l, W, H);
      }
      if (!node) continue;
      nodes.push(node);
      if (l.kind === 'group' || TEXT_KINDS.includes(l.kind)) fits.push({ node, l });
      if (ANIMATED.includes(l.kind)) animated.push({ node, l });
    }
    for (const id of [...imageNodes.keys()]) if (!seen.has(id)) imageNodes.delete(id);
    layerHost.replaceChildren(...nodes);
    fitted.clear();
    for (const { l, size } of kept) fitted.set(l.id, size);
    for (const { node, l } of fits) {
      fitLayer(node, l.kind === 'marquee' ? { ...l, size_mode: 'fixed', shrink: false } : l, H); // one line that scrolls, so it never shrinks
      const size = parseFloat(node.style.fontSize) / H;
      fitted.set(l.id, size);
      if (!moving(l)) nextCache.set(l.id, { key: context + JSON.stringify(l), node, size });
    }
    layerCache = nextCache;
    startMarquees(fits.filter(({ l }) => l.kind === 'marquee'), W);
  }

  // Scrolling text: the words are repeated until they cover the layer, then the whole row slides by one repeat,
  // forever, so the end joins the start. Only a transform moves. The phase comes from one clock, so a redraw
  // (a new slide) does not make the text jump back to the start.
  const marqueeStart = performance.now();
  function startMarquees(list, W) {
    if (!scroll) return; // the control window's previews show scrolling text at rest: a moving preview costs memory and CPU
    const screenH = stage.offsetHeight;
    for (const { node, l } of list) {
      const track = node.querySelector('.marquee-track');
      const unit = track?.firstElementChild;
      const vertical = l.marquee_dir === 'up' || l.marquee_dir === 'down';
      const axis = vertical ? 'Y' : 'X';
      const one = vertical ? unit?.offsetHeight : unit?.offsetWidth; // layout pixels: a preview's stage is scaled down, which would change a measured box
      if (!one) continue;
      const copies = Math.max(1, Math.ceil((vertical ? node.clientHeight : node.clientWidth) / one));
      for (let i = 1; i < copies * 2; i++) track.append(unit.cloneNode(true));
      const period = one * copies;
      const ms = (period / (((vertical ? screenH : W) * l.marquee_speed) / 100)) * 1000; // the speed is a share of the screen's width, or of its height when scrolling up or down
      const forward = l.marquee_dir === 'left' || l.marquee_dir === 'up'; // toward the start of the track
      const at = (n) => `translate${axis}(${n}px)`;
      const anim = track.animate([{ transform: forward ? at(0) : at(-period) }, { transform: forward ? at(-period) : at(0) }], { duration: ms, iterations: Infinity, easing: 'linear' });
      anim.currentTime = (performance.now() - marqueeStart) % ms;
    }
  }

  // The first group (or lyrics layer) gives the clock / timer widget its place and box.
  const anchorOf = (t) => (t.layers ?? []).find((l) => l.visible && (l.kind === 'group' || l.kind === 'lyrics')) ?? FALLBACK_THEME.layers[0];

  function layoutWidget(t) {
    const a = anchorOf(t);
    const W = stage.offsetWidth;
    const H = stage.offsetHeight;
    widgetArea.style.left = px((W * a.x) / 100);
    widgetArea.style.top = px((H * a.y) / 100);
    widgetArea.style.width = px((W * a.w) / 100);
    widgetArea.style.height = px((H * a.h) / 100);
    const back = (a.children ?? []).find((c) => c.visible && c.kind === 'shape');
    boxStyle(widgetPanel, back ? { ...back, pad: a.pad } : { ...a, fill_mode: 'none', border_color: null, box_shadow: 'none' }, H / 1080, H);
    content.style.margin = 'auto 0';
    content.style.lineHeight = String(t.line_height ?? 1.5);
  }

  function fitWidget(t) {
    const a = anchorOf(t);
    const cs = getComputedStyle(widgetPanel);
    const availH = widgetPanel.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
    const availW = widgetPanel.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
    const cap = a.size_mode === 'fixed' ? (stage.offsetHeight * a.size) / 100 : Infinity;
    bisect((size) => { content.style.fontSize = px(size); }, () => content.scrollHeight > availH || content.scrollWidth > availW, availH, cap);
  }

  // Clock / timer: fitted once using the widest possible text, then only the text changes each second.
  // A one-shot timeout aimed at the next second boundary runs only while the widget actually changes.
  function renderWidget(w) {
    content.replaceChildren();
    const col = document.createElement('div');
    col.className = 'col';
    if (w.title) {
      const t = document.createElement('div');
      t.className = 'widget-title';
      t.textContent = w.title;
      col.append(t);
    }
    const time = document.createElement('div');
    time.className = 'widget-time';
    time.lang = 'en';
    col.append(time);
    content.append(col);
    const first = widgetTime(w).text;
    time.textContent = w.type === 'timer' && w.mode === 'up' ? '88:88:88' : first.replace(/\d/g, '8');
    fitWidget(theme);
    const update = () => {
      const { text, done } = widgetTime(w);
      time.textContent = text;
      time.classList.toggle('done', done);
      ticker = ticks(w) && !done ? setTimeout(update, 1000 - (Date.now() % 1000)) : null;
    };
    update();
  }

  const stageApi = {
    render(state, { animate = false } = {}) {
      current = state;
      stopTicking();
      backdrop.style.background = state.background?.color === 'transparent' ? 'transparent' : '#000'; // transparent: the OBS browser source
      theme = state.theme ?? FALLBACK_THEME;
      info = state.info ?? {};
      setLanguageStyles(state.display?.langFonts);
      layoutWidget(theme);
      // A theme can force a plain screen color (a lower third keyed over video).
      const background = state.background ?? { kind: 'color', color: state.display.bg };
      // An image, video or camera item is the content itself, and a screen can have a background of its own: a theme's
      // background covers neither.
      setBackground((!background.own && themeBackground(theme.background)) || background, state.display);
      syncVideo(state.black);
      // An item can have its own transition; otherwise the theme's applies.
      const transition = state.transition ?? theme.transition ?? 'fade';
      const speed = theme.transition_ms ?? 250;
      applyThemeStyle(stage, theme);
      applyChordVars(stage, state.display, true); // for a screen that shows chords
      stage.dataset.highlight = state.display?.highlightColor ?? 'yellow'; // the color of highlighted words (see stage.css)
      stage.dataset.highlightStyle = state.display?.highlightStyle ?? 'fill';
      // Going to black, and back, fades the whole screen at the speed of the theme's transition.
      if (animate) stage.style.transitionDuration = transition === 'none' ? '0ms' : `${Math.max(200, Math.min(speed, 600))}ms`;
      stage.style.transitionTimingFunction = 'ease-in-out';
      stage.classList.toggle('hidden', state.black);
      if (state.widget && visible(state)) {
        lastShown = false;
        lastLayerKey = null;
        drawLayers(theme, []);
        scheduleLive(state.black);
        widgetArea.hidden = false;
        renderWidget(state.widget);
        const w = state.widget;
        const signature = [w.type, w.mode, w.title, w.format, w.seconds, w.target].join('|');
        if (animate && signature !== lastSignature) playTransition(content, STAGGER[transition] ? 'fade' : transition, speed); // a clock rewrites its text every second: nothing to cut up
        lastSignature = signature;
        return;
      }
      widgetArea.hidden = true;
      const shown = visible(state);
      const cols = shown ? state.columns : [];
      const key = JSON.stringify([theme, cols, state.labels ?? null, info, state.display?.showVersion, languageStylesKey(), stage.offsetWidth, stage.offsetHeight]);
      // Animate only when the slide itself changed (a repeated line is another slide), not when a setting did.
      // Highlighting words does not make another slide either, so the marks are left out.
      const signature = JSON.stringify([state.slide ?? null, state.columns], (k, v) => (k === 'marks' ? undefined : v));
      const changed = signature !== lastSignature;
      if (key !== lastLayerKey) {
        lastLayerKey = key;
        // The words on the screen leave when another slide comes or when the screen is cleared (not for black: the whole screen fades).
        // Each leaves the way it arrives (see fadeOutOld).
        if (animate && lastShown && !state.black && (!shown || changed)) {
          fadeOutOld((l) => ({ name: state.transition ?? l?.animation ?? theme.transition ?? 'fade', ms: l?.animation_ms ?? speed }));
        }
        drawLayers(theme, cols);
      }
      scheduleLive(state.black); // stage items such as a clock keep ticking, and a logo shows even with no text on screen
      lastShown = shown;
      if (!shown) {
        if (!state.black) lastSignature = null; // the same slide shown again after a clear comes in again
        return;
      }
      // Each text has its own animation, else the item's, else the theme's (an item's replaces both).
      if (animate && changed) {
        for (const { node, l } of animated) {
          const ms = l.animation_ms ?? speed;
          playTransition(node, state.transition ?? l.animation ?? theme.transition ?? 'fade', ms, l.animation_delay ?? 0);
          if (node.dataset.barsApart === '1') playBars([...node.querySelectorAll('.bar-bg')], l.bar_animation, l.bar_animation_ms ?? ms, l.bar_animation_delay ?? 0);
        }
      }
      lastSignature = signature;
    },
    // How large a layer's text was drawn last time, as a fraction of the screen height (the designer's text editor
    // uses it, so the text keeps its size while it is typed). Undefined for a layer that has not been drawn.
    fittedSize: (id) => fitted.get(id),
    // Where a drawn layer is on the screen, as percentages of it (the theme editor outlines a layer that sits inside
    // a group, which has no position of its own). Null when it is not drawn.
    rectOf(id) {
      const n = layerHost.querySelector(`[data-lid="${CSS.escape(id)}"]`);
      const s = stage.getBoundingClientRect();
      if (!n || !s.width || !s.height) return null;
      const r = n.getBoundingClientRect();
      return { x: ((r.left - s.left) / s.width) * 100, y: ((r.top - s.top) / s.height) * 100, w: (r.width / s.width) * 100, h: (r.height / s.height) * 100 };
    },
    // Commands from the control window's video player: toggle, seek (0 to 1), volume (0 to 1), mute and loop (true or false).
    control(cmd) {
      const v = bgHost.lastElementChild?.querySelector('video[data-once]');
      if (!v) return;
      if (cmd.type === 'toggle') {
        if (v.ended) v.currentTime = 0;
        if (v.paused) v.play().catch(() => {});
        else v.pause();
      } else if (cmd.type === 'seek' && Number.isFinite(v.duration)) {
        v.currentTime = Math.min(1, Math.max(0, cmd.value)) * v.duration;
      } else if (cmd.type === 'volume') {
        v.volume = Math.min(1, Math.max(0, cmd.value));
        v.muted = v.volume === 0;
      } else if (cmd.type === 'restart') {
        v.currentTime = 0;
        v.play().catch(() => {});
      } else if (cmd.type === 'loop') {
        v.loop = !!cmd.value;
      } else if (cmd.type === 'mute') {
        v.muted = !!cmd.muted;
      }
    },
    // Pauses (true) or resumes (false) the background videos, for a stage whose window or tab is out of sight.
    hold(on) {
      held = on;
      syncVideo(!!current?.black);
    },
    refit() {
      if (!current) return;
      lastLayerKey = null;
      layerCache = new Map(); // a font or a size may have changed under the same theme: fit everything again
      layoutWidget(theme);
      if (current.widget && visible(current)) {
        fitWidget(theme);
        drawLayers(theme, []);
      } else {
        drawLayers(theme, visible(current) ? current.columns : []);
      }
      scheduleLive(current.black);
    },
  };
  // A font that finishes loading changes the size of the words, so the text is fitted again (and scrolling text, whose loop
  // is measured, starts over). Otherwise the first verse in a script would change size at the next thing that redraws it.
  const onFonts = () => stageApi.refit();
  document.fonts?.addEventListener('loadingdone', onFonts);
  stageApi.dispose = () => {
    [...bgHost.children].forEach(release);
    document.removeEventListener('visibilitychange', onVisibility);
    document.fonts?.removeEventListener('loadingdone', onFonts);
  };
  return stageApi;
}
