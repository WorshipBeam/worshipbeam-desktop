// Highlighted words of a Bible verse. The operator picks words (see highlight-panel.js) and every screen shows them marked.
// A highlight is a list of word numbers in the text of one version, so it also finds its words in the transliteration.
// Highlights last while the app is open: a verse that comes back has its own again, and the next start is clean.

export const HIGHLIGHT_COLORS = [['yellow', 'Yellow'], ['green', 'Green'], ['blue', 'Blue'], ['pink', 'Pink']];
// How the words are marked, in the chosen color: a color behind them, or a line under them.
export const HIGHLIGHT_STYLES = [['fill', 'Highlight'], ['underline', 'Underline']];

// Scripts written without spaces between words: a run of their letters is cut into words by the browser.
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;

// The words of a text as { start, end }, punctuation included with the word it touches.
export function wordsIn(text, lang = '') {
  const out = [];
  for (const m of text.matchAll(/\S+/gu)) {
    const end = m.index + m[0].length;
    if (!UNSPACED.test(m[0])) { out.push({ start: m.index, end }); continue; }
    let seg;
    try { seg = new Intl.Segmenter(lang || undefined, { granularity: 'word' }); } catch { seg = new Intl.Segmenter(undefined, { granularity: 'word' }); }
    const first = out.length;
    for (const s of seg.segment(m[0])) {
      const at = m.index + s.index;
      if (s.isWordLike || out.length === first) out.push({ start: at, end: at + s.segment.length });
      else out[out.length - 1].end = at + s.segment.length; // punctuation stays with the word before it
    }
  }
  return out;
}

// The places to mark in one line, as [start, end] pairs. `picked` holds word numbers of the whole text and `first` is the
// number of the line's first word. Neighboring words are marked as one, with the space between them.
export function marksOf(words, picked, first = 0) {
  const marks = [];
  let before = false;
  words.forEach((w, i) => {
    const on = picked.has(first + i);
    if (on && before) marks[marks.length - 1][1] = w.end;
    else if (on) marks.push([w.start, w.end]);
    before = on;
  });
  return marks;
}

// Which highlight belongs to a live column: its version and verse. Words are numbered from the start of the whole verse, and
// a part of a long verse knows the number of its first word (`firstWord`), so highlights survive another way of splitting.
export const verseId = (book, chapter, num) => `${book}.${chapter}.${num}`;
export const highlightKey = (c) => `${c.version}|${c.verse}`;
export const canHighlight = (c) => !!c?.version && !!c.verse && !!c.text?.trim();
export const withHighlight = (c, highlights) => {
  const picked = canHighlight(c) ? highlights[highlightKey(c)] : null;
  return picked?.length ? { ...c, picked: picked.map((n) => n - (c.firstWord ?? 0)) } : c;
};

// Highlights: { "KJV|JHN.3.16": [word numbers] }.
// `highlights` with the words of one verse replaced (an empty list removes it).
export function setHighlight(highlights, key, words) {
  const { [key]: _old, ...rest } = highlights;
  if (words.length) rest[key] = [...words].sort((a, b) => a - b);
  return rest;
}
