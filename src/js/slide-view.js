import { buildColumn, modeFor } from './columns.js';
import { createAudioPlayer, createVideoPlayer } from './media-player.js';
import { thumbUrl } from './media.js';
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

// Coloured pill for a stanza label ("Verse 1", "Chorus" ...). Colour comes from the label's type.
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

// Fills a list row for a slide: coloured tag (or position number), hotkey hint, and the content.
export function renderSlideRow(row, slide, index, display, showChords) {
  // Bible verses use the same row layout as the Bible tab: verse number, then one column per version.
  if (slide.verse != null) {
    row.classList.add('verse');
    const num = document.createElement('span');
    num.className = 'num';
    num.textContent = String(slide.verse);
    const cols = document.createElement('div');
    cols.className = 'cols';
    for (const c of slide.columns) {
      const col = document.createElement('div');
      col.className = 'col';
      renderLines(col, buildColumn({ ...c, ref: '' }, modeFor(c, display)).lines, { preview: true });
      cols.append(col);
    }
    row.append(num, cols);
    return;
  }
  row.classList.add('slide');
  const head = document.createElement('div');
  head.className = 'slide-head';
  if (slide.tag) {
    const tag = document.createElement('span');
    tag.className = `tag tag-${slide.tag.kind}`;
    tag.textContent = slide.tag.text;
    head.append(tag);
  } else {
    const num = document.createElement('span');
    num.className = 'num';
    num.textContent = String(index + 1);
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
  if (slide.audio) {
    body.append(createAudioPlayer(slide.audio, { repeat: !!slide.item?.repeat, onRepeat: slide.setRepeat }).el);
  } else if (slide.media) {
    if (slide.media.kind === 'video') {
      // The video plays in the Live preview or on the output, so only its controls are needed here.
      body.append(createVideoPlayer(slide.media, { start: slide.start, autoplay: slide.item?.autoplay !== false, repeat: !!slide.item?.repeat, onRepeat: slide.setRepeat }).el);
    } else {
      const thumb = document.createElement('img');
      thumb.className = 'slide-media-thumb';
      thumb.src = thumbUrl(slide.media);
      thumb.alt = '';
      thumb.draggable = false;
      thumb.addEventListener('click', () => slide.start?.());
      body.append(thumb);
    }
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
