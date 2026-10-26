import { transliterate, supports } from './vendor/transliterationkit/index.js';

// Turns a live column { text, lang, ref, translit? } into display lines, applying the transliteration
// mode: 'off' | 'both' (the whole paragraph, then its Latin transliteration below) | 'only'.
// A hand-written transliteration (`translit`, from the song's ~ lines) wins over the automatic one.
// Languages the kit doesn't support are shown unchanged unless a hand-written transliteration exists.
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
export const modeFor = (column, display) => (column.version ? display.translitBible : display.translit);

// A Bible column keeps its version beside the reference; the theme's reference layer shows it (or not, by the Bible version setting).
// Which song markings the display settings hide.
export const hiddenMarks = (d) => ({ numbers: d.hideNumbers === 'hide', repeats: d.hideRepeats === 'hide' });

export function buildColumn({ text, lang, ref, version, translit }, mode, hide = {}) {
  const plainRef = ref;
  const noRef = !plainRef;
  const clean = (hide.numbers || hide.repeats) && noRef ? (l) => stripMarks(l, hide) : (l) => l;
  const lines = text.split('\n').map(clean);
  const latin = translit ? translit.split('\n').map(clean) : supports(lang) ? lines.map((l) => transliterate(l, lang)) : null;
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

// Automatic transliteration of one line, for pre-filling a song's ~ lines in the editor.
export const canTransliterate = (lang) => supports(lang);
export const autoTransliterate = (text, lang) => transliterate(text, lang);
