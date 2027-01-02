import { createMonitor } from './monitor.js';
import { wordsIn } from './verse-highlight.js';

// Long verses: rather than shrinking a verse until it cannot be read, it is shown in parts. A verse is measured on a hidden
// copy of the screen (the same stage, theme, fonts and shape); when its words would be smaller than the setting allows,
// it is split into as few parts as keep them at that size or larger.

export const MAX_PARTS = 10;
// The choices of the setting: the smallest text size, in pixels on a 1080-pixel-high screen (0: never split, only shrink).
// Seen from the back of a room, or on a TV, words need to be large: the larger sizes are for that.
export const VERSE_SPLIT_CHOICES = [
  [0, 'Never (shrink to fit)'],
  [36, 'Text under 36 px (very small)'],
  [48, 'Text under 48 px (small)'],
  [60, 'Text under 60 px'],
  [72, 'Text under 72 px (medium)'],
  [84, 'Text under 84 px'],
  [96, 'Text under 96 px (large)'],
  [108, 'Text under 108 px'],
  [120, 'Text under 120 px (very large)'],
];

// How good a place between two words is for a break: lower is better. `gap` is what lies between them.
const SENTENCE = /[.?!।॥。！？][\s"'”’)\]]*$|[.?!।॥。！？]["'”’)\]]*\s/u;
const CLAUSE = /[;:；：]/u;
const COMMA = /[,，、—–]/u;
function gapPenalty(gap, spaced) {
  if (SENTENCE.test(gap)) return 0;
  if (gap.includes('\n')) return 0.3;
  if (CLAUSE.test(gap)) return 0.5;
  if (COMMA.test(gap)) return 1;
  if (/\s/u.test(gap)) return 2.5;
  return spaced ? 6 : 2.5; // inside a hyphenated word, or between words of a script written without spaces
}

// Quotes and brackets that open what follows: they come after a space, which closing ones never do.
// The space is part of the match: a lookbehind would stop the whole app loading on WebKit before Safari 16.4 (macOS 12).
const OPENING = /\s(?:[\p{Ps}\p{Pi}"'„‚]\s?)+$/u;

const segmenters = new Map();
const wordsOf = (lang) => {
  if (!segmenters.has(lang)) {
    try { segmenters.set(lang, new Intl.Segmenter(lang || undefined, { granularity: 'word' })); } catch { segmenters.set(lang, new Intl.Segmenter(undefined, { granularity: 'word' })); }
  }
  return segmenters.get(lang);
};

// Splits a text into `n` parts at word boundaries (never inside a word, so a conjunct stays whole), preferring the end of a
// sentence, then of a clause, and keeping the parts close in length. Returns fewer parts when there are not enough words.
export function splitText(text, n, lang = '') {
  const source = String(text ?? '');
  if (n <= 1 || !source.trim()) return [source];
  const spaced = /\s/u.test(source.trim());
  // Places a part may start: before each word but the first. Punctuation stays with the word before it.
  const cuts = []; // { at, penalty }
  let lastWordEnd = -1;
  for (const s of wordsOf(lang).segment(source)) {
    if (!s.isWordLike) continue;
    if (lastWordEnd >= 0) {
      const open = source.slice(lastWordEnd, s.index).match(OPENING);
      const at = open ? lastWordEnd + open.index + 1 : s.index; // + 1: past the space
      cuts.push({ at, penalty: gapPenalty(source.slice(lastWordEnd, at), spaced) });
    }
    lastWordEnd = s.index + s.segment.length;
  }
  const parts = Math.min(n, cuts.length + 1);
  if (parts <= 1) return [source];
  // Best breaks by dynamic programming over the places: the cost of a part is how far its length is from an even share.
  const points = [0, ...cuts.map((c) => c.at), source.length];
  const penalty = [0, ...cuts.map((c) => c.penalty), 0];
  const lengthOf = (a, b) => source.slice(points[a], points[b]).trim().length;
  const target = source.trim().length / parts;
  const partCost = (a, b) => { const d = (lengthOf(a, b) - target) / target; return 8 * d * d; };
  const last = points.length - 1;
  // best[k][j]: the least cost of k parts covering the text up to point j; from[k][j]: where the last of them starts.
  const best = [new Array(points.length).fill(Infinity)];
  const from = [[]];
  best[0][0] = 0;
  for (let k = 1; k <= parts; k++) {
    best[k] = new Array(points.length).fill(Infinity);
    from[k] = [];
    for (let j = k; j <= last; j++) {
      if (k < parts && j === last) continue; // only the last part ends at the end
      if (k === parts && j !== last) continue;
      for (let i = k - 1; i < j; i++) {
        if (best[k - 1][i] === Infinity) continue;
        const c = best[k - 1][i] + partCost(i, j) + (j === last ? 0 : penalty[j]);
        if (c < best[k][j]) { best[k][j] = c; from[k][j] = i; }
      }
    }
  }
  const bounds = [last];
  for (let k = parts, j = last; k > 0; k--) { j = from[k][j]; bounds.unshift(j); }
  const out = [];
  for (let k = 0; k < parts; k++) out.push(source.slice(points[bounds[k]], points[bounds[k + 1]]).trim());
  return out;
}

// Splits every version of a verse into the same number of parts, so part 2 of one version is beside part 2 of the other.
// A version too short for that many parts is left out of the parts it has no words for.
export function splitColumns(columns, n) {
  const pieces = columns.map((c) => splitText(c.text, n, c.lang));
  const count = Math.max(...pieces.map((p) => p.length));
  // The number of each part's first word in the whole verse, so highlighted words are found again (see verse-highlight.js).
  const firstWords = columns.map((c, i) => {
    const words = wordsIn(c.text, c.lang);
    let at = 0;
    return pieces[i].map((p) => {
      const start = c.text.indexOf(p, at);
      at = start + p.length;
      return words.filter((w) => w.end <= start).length;
    });
  });
  return Array.from({ length: count }, (_, k) => columns
    .map((c, i) => ({ ...c, text: pieces[i][k] ?? '', firstWord: firstWords[i][k] ?? 0, translit: null }))
    .filter((c) => c.text));
}

// The part to show after a verse was split another way: the last one that starts at or before `column`'s first word, in
// the same version. So the words that were on screen are still there, and none are skipped.
export function partAt(parts, column) {
  let at = 0;
  parts.forEach((cols, k) => {
    const c = cols.find((x) => x.version === column?.version) ?? cols[0]; // the version was taken away: by the first one
    if (c && (c.firstWord ?? 0) <= (column.firstWord ?? 0)) at = k;
  });
  return at;
}

// The measuring screen. `makeState(columns, context)` gives the stage state the screen would get for those columns (the
// theme and display settings come from `context`), and `aspect()` the shape of the screen. Created on first use.
// `shown(columns)` gives the versions that are on the screen: only those have to fit, but every version is cut into the
// same number of parts. `onFonts()` is called when a font arrived, so verses already split can be split again.
export function createVerseFitter({ makeState, aspect, shown = (cols) => cols, enabled = () => true, onFonts = () => {} }) {
  let box = null;
  let probe = null;
  let shape = 0;
  const cache = new Map(); // what was measured -> the parts, so a verse shown again is not measured again
  // Words measured before their font arrived were the wrong width.
  // The measuring screen is fitted again first: it has not redrawn yet when this runs.
  document.fonts?.addEventListener('loadingdone', () => { cache.clear(); probe?.layout(); onFonts(); });

  function ensure() {
    if (!probe) {
      box = document.createElement('div');
      box.className = 'verse-probe'; // not "live-monitor": those are the Live previews
      box.setAttribute('aria-hidden', 'true');
      document.body.append(box);
      probe = createMonitor(box);
    }
    const a = aspect() || 16 / 9;
    if (a !== shape) { shape = a; probe.setAspect(a); }
  }

  // The size of the smallest words on the screen (pixels on a 1080-pixel-high screen), and whether any text runs out of its box.
  function measure(state) {
    probe.render(state, { animate: false });
    const stage = box.querySelector('.stage');
    const H = stage.offsetHeight || 1080;
    const words = stage.querySelectorAll('.layer-host:not(.layer-out) .layer-lyrics');
    if (!words.length) return { size: Infinity, over: false }; // the theme shows no lyrics: nothing to split for
    let size = Infinity;
    let over = false;
    for (const w of words) {
      size = Math.min(size, (parseFloat(getComputedStyle(w).fontSize) / H) * 1080);
      if (w.scrollHeight > w.clientHeight + 1 || w.scrollWidth > w.clientWidth + 1) over = true;
    }
    return { size, over };
  }

  return {
    // The parts to show for a verse: one array of columns per part ([columns] when it fits, or splitting is off).
    // context: { kind, theme, display } of the live slide it would be (display: the item's own settings, or null).
    split(columns, context = {}) {
      if (!enabled(context)) return [columns]; // before anything is built for measuring
      const state = makeState(shown(columns), context);
      const floor = state.display?.verseSplitOn ? Number(state.display.verseSplit) || 0 : 0;
      if (!floor || !columns.some((c) => c.text)) return [columns];
      ensure();
      const key = JSON.stringify([columns, shown(columns).map((c) => c.version), state.theme, state.display, shape]);
      if (cache.has(key)) return cache.get(key);
      const fits = (cols) => { const m = measure(makeState(shown(cols), context)); return !m.over && m.size >= floor - 0.5; };
      const whole = measure(state);
      let parts = [columns];
      if (whole.over || whole.size < floor - 0.5) {
        // The area of the words grows with the square of their size, so this many parts is about what is needed.
        const guess = Number.isFinite(whole.size) && whole.size > 0 ? Math.ceil((floor / whole.size) ** 2) : 2;
        for (let n = Math.max(2, Math.min(MAX_PARTS, guess - 1)); n <= MAX_PARTS; n++) {
          parts = splitColumns(columns, n);
          if (parts.length < n || parts.every(fits)) break; // the words run out, or every part is large enough
        }
      }
      if (cache.size > 300) cache.delete(cache.keys().next().value);
      cache.set(key, parts);
      return parts;
    },
  };
}
