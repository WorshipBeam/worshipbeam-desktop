import { transliterate, supports } from './vendor/transliterationkit/index.js';
import { marksOf, wordsIn } from './verse-highlight.js';

// Turns a live column { text, lang, ref, translit? } into display lines, applying the transliteration
// mode: 'off' | 'both' (the whole paragraph, then its Latin transliteration below) | 'only'.
// A hand-written transliteration (`translit`, from the song's ~ lines) wins over the automatic one.
// Languages the kit doesn't support are shown unchanged unless a hand-written transliteration exists.
// The transliteration kit garbles two common Malayalam spellings, so it is given the modern forms: an old-style chillu
// (consonant, virama, zero-width joiner) and "nta" typed with a chillu n. Only the Latin spelling is made from them.
const CHILLU = { '\u0d23': '\u0d7a', '\u0d28': '\u0d7b', '\u0d30': '\u0d7c', '\u0d32': '\u0d7d', '\u0d33': '\u0d7e', '\u0d15': '\u0d7f' };
const spell = (text, lang) => transliterate(lang === 'ml'
  ? text.replace(/([\u0d23\u0d28\u0d30\u0d32\u0d33\u0d15])\u0d4d\u200d/g, (_, c) => CHILLU[c]).replace(/\u0d7b\u0d4d?\u0d31/g, '\u0d28\u0d4d\u0d31')
  : text, lang);
// A line that is already in Latin letters (English words in a Malayalam song, say) needs no transliteration.
const latinOnly = (line) => !/[^\u0000-\u024F\u1E00-\u1EFF\u2000-\u206F\s]/.test(line);

// Song lines often carry a stanza number ("1. ") or a repeat mark ("(2)", "(3x)", "x2", "[x2]") that the singers do not need
// on screen. A Bible column has a reference and is never touched.
const LEADING_NUMBER = /^\s*\p{Nd}{1,2}(?:\s*[.)]\s*|\s+)(?=\S)/u;
const REPEAT_MARK = /\s*[(\[]\s*(?:\d{1,2}\s*[x×]?|[x×]\s*\d{1,2})\s*[)\]]\s*$|\s+(?:\d{1,2}\s*[x×]|[x×]\s*\d{1,2})\s*$/iu;
export const stripMarks = (line, { numbers = true, repeats = true } = {}) => {
  if (numbers) line = line.replace(LEADING_NUMBER, '');
  return repeats ? line.replace(REPEAT_MARK, '') : line;
};

// Which transliteration mode applies to a column: Bible columns carry the version they came from, songs do not.
// The remote shows the Latin text whenever there is any, whatever the output shows; the phone picks what to display.
export const remoteDisplay = (d) => ({ ...d, translit: 'both', translitBible: 'both' });
export const modeFor = (column, display) => (column.version ? display.translitBible : display.translit);

// Which song markings the display settings hide.
export const hiddenMarks = (d) => ({ numbers: d.hideNumbers === 'hide', repeats: d.hideRepeats === 'hide' });

// Adds the marks of a verse's highlighted words (`picked`: word numbers in the whole text) to its lines. A transliterated
// line is marked at the same words when it has as many words as the line it was made from.
function markLines(column, source, lang, picked) {
  const set = new Set(picked);
  let first = 0;
  const own = source.map((text) => {
    const words = wordsIn(text, lang);
    const at = { first, count: words.length };
    first += words.length;
    return at;
  });
  let i = 0;
  let j = 0;
  const lines = column.lines.map((line) => {
    const from = own[line.tl ? j++ : i++];
    const words = from && line.text ? wordsIn(line.text, line.lang) : [];
    const marks = words.length && words.length === from.count ? marksOf(words, set, from.first) : [];
    return marks.length ? { ...line, marks } : line;
  });
  return { ...column, lines };
}

export function buildColumn(column, mode, hide = {}) {
  const built = makeColumn(column, mode, hide);
  return column.picked?.length ? markLines(built, column.text.split('\n'), column.lang, column.picked) : built;
}

function makeColumn({ text, lang, ref, version, translit }, mode, hide) {
  const plainRef = ref;
  const noRef = !plainRef;
  const clean = (hide.numbers || hide.repeats) && noRef ? (l) => stripMarks(l, hide) : (l) => l;
  const lines = text.split('\n').map(clean);
  const latin = translit ? translit.split('\n').map(clean) : supports(lang) ? lines.map((l) => spell(l, lang)) : null;
  if (mode === 'off' || !latin) {
    return { ref, version, lines: lines.map((t) => ({ text: t, lang })) };
  }
  // The lines that need no transliteration become null, so the rest still line up with their own lyric line.
  const needed = latin.map((t, i) => (lines[i] !== undefined && (latinOnly(lines[i]) || t === lines[i]) ? null : t));
  if (mode === 'only') return { ref, version, lines: latin.map((t, i) => ({ text: needed[i] ?? lines[i] ?? t, lang: 'en' })) };
  return {
    ref,
    version,
    lines: [
      ...lines.map((t) => ({ text: t, lang })),
      // An empty entry keeps its place, so side-by-side rows stay level; the output skips empty ones.
      ...needed.map((t, i) => ({ text: t ?? '', lang: 'en', tl: true, first: i === 0 })),
    ],
  };
}

// Cuts a text to at most `max` UTF-16 units without splitting a letter and its marks (a conjunct stays whole).
const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
export function clip(text, max) {
  if (text.length <= max) return text;
  let out = '';
  for (const { segment } of graphemes.segment(text)) {
    if (out.length + segment.length > max) break;
    out += segment;
  }
  return out;
}

// A song slide's chords for the remote: each line as [{ c: chord, t: the words after it }], or null if the slide has none.
export function remoteChords(lines) {
  if (!lines?.some((l) => l.segments.some((s) => s.chord))) return null;
  return lines.slice(0, 40).map((l) => l.segments.map((s) => ({ c: s.chord ?? '', t: clip(s.text, 120) })));
}

// For the remote control's lists: the lyric (or verse) lines as the screen shows them, and the Latin lines that go with
// them ('' when the mode is off, the language has no transliteration, or the text is Latin already). The remote puts the
// Latin under the original, or in its place, by the mode. Both are cut to `max`. `owner` is the slide or verse the column
// belongs to: the answer is kept for it until the settings that shape it change, so a new live slide does not
// transliterate everything again.
const remembered = new WeakMap();
export function remoteText(column, display, owner = column, max = 400) {
  const mode = modeFor(column, display);
  if (mode === 'off') return { text: clip(column.text, max), latin: '' };
  const key = `${mode}|${display.hideNumbers}|${display.hideRepeats}|${max}`;
  const hit = remembered.get(owner);
  if (hit?.key === key) return hit.value;
  const built = buildColumn(column, 'both', hiddenMarks(display));
  const latin = built.lines.filter((l) => l.tl).map((l) => l.text);
  const value = { text: clip(built.lines.filter((l) => !l.tl).map((l) => l.text).join('\n'), max), latin: latin.some(Boolean) ? clip(latin.join('\n'), max) : '' };
  remembered.set(owner, { key, value });
  return value;
}

// Automatic transliteration of one line, for pre-filling a song's ~ lines in the editor.
export const canTransliterate = (lang) => supports(lang);
export const autoTransliterate = (text, lang) => spell(text, lang);
