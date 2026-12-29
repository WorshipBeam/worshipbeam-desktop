import { buildColumn, modeFor } from './columns.js';
import { withHighlight } from './verse-highlight.js';
import { renderMediaCard } from './media-card.js';
import { renderLines } from './render.js';

// Draws one song slide in the control window: lyrics (optionally with chords above the words) and,
// depending on the display setting, its transliteration. Text goes in with textContent only.
// One lyric line with its chords above the words.
function chordLine(line, lang) {
  const row = document.createElement('div');
  row.className = 'chord-line';
  row.lang = lang;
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

function renderSlide(container, slide, lang, translitMode, showChords) {
  const col = buildColumn({ text: slide.text, lang, ref: '', translit: slide.translit }, translitMode);
  const withChords = showChords && slide.lines.some((l) => l.segments.some((s) => s.chord)) && translitMode !== 'only';
  const lyrics = col.lines.filter((l) => !l.tl);
  const latin = col.lines.filter((l) => l.tl);
  if (translitMode === 'both' && latin.length) {
    // The transliteration sits beside its line, one row per line, so the two stay level even when a line wraps.
    for (let i = 0; i < Math.max(lyrics.length, latin.length); i++) {
      const pair = document.createElement('div');
      pair.className = 'pair';
      const left = document.createElement('div');
      const right = document.createElement('div');
      if (withChords && slide.lines[i]) left.append(chordLine(slide.lines[i], lang));
      else if (lyrics[i]) renderLines(left, [lyrics[i]], { preview: true });
      if (latin[i]) renderLines(right, [{ ...latin[i], first: false }], { preview: true });
      pair.append(left, right);
      container.append(pair);
    }
    return;
  }
  if (!withChords) {
    renderLines(container, col.lines, { preview: true });
    return;
  }
  for (const line of slide.lines) container.append(chordLine(line, lang));
  renderLines(container, latin, { preview: true });
}

// Colored pill for a stanza label ("Verse 1", "Chorus" ...). Color comes from the label's type.
export function tagKind(label) {
  const l = label.toLowerCase();
  if (l.startsWith('verse')) return 'verse';
  if (l.startsWith('chorus')) return 'chorus';
  if (l === 'pre-chorus' || l === 'prechorus') return 'prechorus';
  if (l === 'bridge') return 'bridge';
  if (l === 'tag') return 'tag';
  if (['intro', 'outro', 'ending'].includes(l)) return 'ends';
  return 'custom';
}

// Which stanza each slide belongs to, so the lists can group them. `list` holds backend slides or slides as the lists
// show them (anything with a `song`); other slides (a verse, a picture) get null. A stanza is one block of lyrics: the
// parts a long block is split into by Lines per slide belong together. Each entry is
//   { n: stanza number from 1, part: 1.., start, end, hue: 0..5 (the color cycles) }.
const marksCache = new WeakMap();
export function stanzaMarks(list) {
  if (marksCache.has(list)) return marksCache.get(list);
  const lyric = (s) => (s.song ?? (s.lines ? s : null));
  const marks = [];
  let n = 0;
  let part = 0;
  let last = null;
  for (const s of list) {
    const song = lyric(s);
    if (!song) { marks.push(null); last = null; continue; }
    if (!song.continued || n === 0) { n += 1; part = 1; } else part += 1;
    const mark = { n, part, start: part === 1, end: true, hue: (n - 1) % 6 };
    if (part > 1 && last) last.end = false; // the slide before ends its stanza unless this one continues it
    marks.push(mark);
    last = mark;
  }
  // A stanza of several slides, and the stanza after it, start a new row in the grid.
  const size = new Map();
  for (const m of marks) if (m) size.set(m.n, (size.get(m.n) ?? 0) + 1);
  for (const m of marks) if (m) m.newRow = m.start && (size.get(m.n) > 1 || size.get(m.n - 1) > 1);
  marksCache.set(list, marks);
  return marks;
}

// Marks a list row or card as part of a stanza (see stanzaMarks).
// A slide with a tag takes the tag's color (verses blue, choruses orange, as the pill); the others cycle through six.
export function markStanza(row, mark, tag = null) {
  if (!mark) return;
  row.classList.add('stanza', mark.start ? 'stanza-start' : 'stanza-cont');
  row.classList.toggle('stanza-end', mark.end);
  row.classList.toggle('stanza-newrow', mark.newRow);
  if (tag) row.dataset.kind = tag.kind;
  else row.dataset.hue = String(mark.hue);
}

// The label of a later part of a stanza: quiet, so the first slide of a stanza stands out.
export function partLabel(mark, title = '') {
  const part = document.createElement('span');
  part.className = 'num part';
  part.textContent = `↳ ${mark.part}`;
  if (title) part.title = title;
  return part;
}

// What a slide without a name is called: its stanza number, and for a later part of a stanza the part ("3 (2)").
export const stanzaNumber = (mark) => (mark.start ? String(mark.n) : `${mark.n} (${mark.part})`);

// A slide as the lists show it:
//   { tag: { text, kind } | null, key, lang, song: <backend slide> | null, columns: [{ text, lang, ref, translit }] }
// `columns` is what goes live. `song` (lines with chords) is only set for lyric-style slides.
export function fromSongSlide(slide, lang) {
  return {
    tag: slide.label ? { text: slide.label, kind: tagKind(slide.label) } : null,
    key: slide.key,
    lang,
    song: slide,
    columns: [{ text: slide.text, lang, ref: '', translit: slide.translit }],
  };
}

// Fills a list row for a slide: colored tag (or position number), hotkey hint, and the content.
export function renderSlideRow(row, slide, index, display, showChords, mark = null, highlights = {}) {
  // Bible verses use the same row layout as the Bible tab: verse number, then one column per version.
  if (slide.verse != null) {
    row.classList.add('verse');
    const num = document.createElement('span');
    num.className = slide.part > 1 ? 'num part' : 'num'; // a later part of a long verse is quiet, like a later part of a stanza
    num.textContent = slide.part > 1 ? `↳ ${slide.part}` : String(slide.verse);
    if (slide.part > 1) num.title = `Verse ${slide.verse}, part ${slide.part} of ${slide.parts}`;
    const cols = document.createElement('div');
    cols.className = 'cols';
    for (const c of slide.columns) {
      const col = document.createElement('div');
      col.className = 'col';
      renderLines(col, buildColumn(withHighlight({ ...c, ref: '' }, highlights), modeFor(c, display)).lines, { preview: true });
      cols.append(col);
    }
    row.append(num, cols);
    return;
  }
  row.classList.add('slide');
  markStanza(row, mark, slide.tag);
  const head = document.createElement('div');
  head.className = 'slide-head';
  if (mark && !mark.start) {
    head.append(partLabel(mark, slide.tag?.text));
  } else if (slide.tag) {
    const tag = document.createElement('span');
    tag.className = `tag tag-${slide.tag.kind}`;
    tag.textContent = slide.tag.text;
    head.append(tag);
  } else {
    const num = document.createElement('span');
    num.className = 'num';
    num.textContent = mark ? stanzaNumber(mark) : String(index + 1);
    head.append(num);
  }
  if (slide.key) {
    const key = document.createElement('span');
    key.className = 'key';
    key.title = `Press ${slide.key} to show this slide`;
    key.textContent = `[${slide.key}]`;
    head.append(key);
  }
  const body = document.createElement('div');
  body.className = 'text';
  if (slide.audio || slide.media) {
    renderMediaCard(body, slide);
  } else if (slide.summary) {
    body.textContent = slide.summary;
  } else if (slide.song) {
    renderSlide(body, slide.song, slide.lang, display.translit, showChords);
  } else {
    const cols = document.createElement('div');
    cols.className = slide.columns.length > 1 ? 'cols' : '';
    for (const c of slide.columns) {
      const col = document.createElement('div');
      col.className = 'col';
      renderLines(col, buildColumn({ ...c, ref: '' }, modeFor(c, display)).lines, { preview: true });
      cols.append(col);
    }
    body.append(cols);
  }
  row.append(head, body);
}

// True if any slide has an inline chord. Accepts backend slides or the normalized ones (with `.song`).
export function slidesHaveChords(list) {
  return list.some((s) => (s.song ?? s).lines?.some((l) => l.segments.some((seg) => seg.chord)));
}
