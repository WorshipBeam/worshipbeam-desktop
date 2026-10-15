import { transliterate, supports } from './vendor/transliterationkit/index.js';

// Turns a live column { text, lang, ref, translit? } into display lines, applying the transliteration
// mode: 'off' | 'both' (the whole paragraph, then its Latin transliteration below) | 'only'.
// A hand-written transliteration (`translit`, from the song's ~ lines) wins over the automatic one.
// Languages the kit doesn't support are shown unchanged unless a hand-written transliteration exists.
// A line that is already in Latin letters (English words in a Malayalam song, say) needs no transliteration.
const latinOnly = (line) => !/[^\u0000-\u024F\u1E00-\u1EFF\u2000-\u206F\s]/.test(line);

export function buildColumn({ text, lang, ref, translit }, mode) {
  const lines = text.split('\n');
  const latin = translit ? translit.split('\n') : supports(lang) ? lines.map((l) => transliterate(l, lang)) : null;
  if (mode === 'off' || !latin) {
    return { ref, lines: lines.map((t) => ({ text: t, lang })) };
  }
  // The lines that need no transliteration become null, so the rest still line up with their own lyric line.
  const needed = latin.map((t, i) => (lines[i] !== undefined && (latinOnly(lines[i]) || t === lines[i]) ? null : t));
  if (mode === 'only') return { ref, lines: latin.map((t, i) => ({ text: needed[i] ?? lines[i] ?? t, lang: 'en' })) };
  return {
    ref,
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
