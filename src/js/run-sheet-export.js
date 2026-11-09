import * as api from './api.js';
import { openModal } from './components/modal.js';
import { createSelect } from './components/select.js';
import { el, field } from './components/form.js';
import { allTransposes, getTranspose } from './transpose.js';
import { showError } from './components/error-dialog.js';

const KIND_LABEL = { song: 'Song', bible: 'Bible', slide: 'Text', clock: 'Clock', timer: 'Timer', image: 'Image', video: 'Video', audio: 'Audio' };
const CONTENT = [
  ['outline', 'The run sheet only'],
  ['lyrics', 'With song lyrics and slide text'],
  ['chords', 'With lyrics, chords and slide text'],
];

// A file name that is safe on every system.
const fileName = (name) => `${name.replace(/[\\/:*?"<>|]/g, '-').trim() || 'Run sheet'}.txt`;

// One lyric line: with chords, each chord sits above the words it belongs to.
function lyricLine(line, lang, chords) {
  const row = el('div', 'print-line');
  row.lang = lang;
  if (!chords || !line.segments.some((s) => s.chord)) {
    row.textContent = line.text;
    return row;
  }
  row.classList.add('with-chords');
  for (const seg of line.segments) {
    const part = el('span', 'print-seg');
    part.append(el('span', 'print-chord', seg.chord ?? ''), el('span', 'print-words', seg.text));
    row.append(part);
  }
  return row;
}

// Builds the printable run sheet into #print-sheet (hidden on screen, the only thing shown when printing).
async function buildSheet({ event, items, content }) {
  const sheet = document.getElementById('print-sheet');
  sheet.replaceChildren();
  sheet.append(el('h1', '', event.name));
  if (event.date) sheet.append(el('div', 'print-date', event.date));
  // A section header stands over the items under it, so each section starts a new numbered list that goes on counting.
  let list = el('ol', 'print-items');
  let count = 0;
  for (const item of items) {
    if (item.kind === 'section') {
      if (list.children.length) sheet.append(list);
      const heading = el('h2', 'print-section', item.title);
      heading.lang = item.lang ?? '';
      sheet.append(heading);
      list = el('ol', 'print-items');
      list.start = count + 1;
      continue;
    }
    count += 1;
    const li = el('li', 'print-item');
    const head = el('div', 'print-item-head');
    head.append(el('span', 'print-kind', KIND_LABEL[item.kind] ?? 'Item'));
    const title = el('span', 'print-title', item.title);
    if (item.lang) title.lang = item.lang;
    head.append(title);
    li.append(head);
    if (item.kind === 'song' && !item.missing) {
      const song = await api.getSong(item.song_id, { transpose: getTranspose(item.song_id) });
      const details = [song.key ? `key ${song.key}` : '', song.author ?? ''].filter(Boolean).join(', ');
      if (details) head.append(el('span', 'print-details', details));
      if (content !== 'outline') {
        for (const slide of song.slides) {
          const block = el('div', 'print-stanza');
          block.append(el('div', 'print-label', slide.label ?? ''));
          for (const line of slide.lines) if (line.text.trim() || line.segments.some((s) => s.chord)) block.append(lyricLine(line, song.lang, content === 'chords'));
          li.append(block);
        }
      }
    } else if (item.kind === 'slide' && content !== 'outline') {
      const block = el('div', 'print-stanza');
      for (const text of (item.body ?? '').split('\n')) {
        const line = el('div', 'print-line', text);
        line.lang = item.lang ?? 'en';
        block.append(line);
      }
      li.append(block);
    } else if (['bible', 'clock', 'timer'].includes(item.kind)) {
      head.append(el('span', 'print-details', item.subtitle.split(' · ').pop()));
    }
    list.append(li);
  }
  if (list.children.length) sheet.append(list);
}

const clearSheet = () => document.getElementById('print-sheet').replaceChildren();

// Opens the system print dialog (which can also save a PDF).
async function print(options) {
  await buildSheet(options);
  window.addEventListener('afterprint', clearSheet, { once: true }); // the same function twice is one listener
  await api.printPage();
}

export function openRunSheetExport({ event, items }) {
  let content = 'lyrics';
  const select = createSelect({ label: 'What to include', onChange: (v) => { content = v; } });
  select.setOptions(CONTENT.map(([value, label]) => ({ value, label })));
  select.setValue(content);
  const status = el('div', 'form-hint');
  let busy = false;

  async function run(work) {
    if (busy) return;
    busy = true;
    status.textContent = '';
    try {
      await work();
    } catch (e) {
      showError(e);
    }
    busy = false;
  }

  const saveText = () => run(async () => {
    const path = await api.chooseSavePath({ defaultPath: fileName(event.name), filters: [{ name: 'Text file', extensions: ['txt'] }] });
    if (!path) return;
    const text = await api.exportRunSheetText(event.id, content !== 'outline', content === 'chords', allTransposes());
    await api.saveTextFile(path.toLowerCase().endsWith('.txt') ? path : `${path}.txt`, text);
    status.textContent = 'Saved.';
  });

  const printIt = (close) => run(async () => {
    close(); // the dialog must not be in the printed page
    await print({ event, items, content });
  });

  openModal({
    title: `Print or save "${event.name}"`,
    build(body) {
      body.append(field('Include', 'export-content', select.el), el('div', 'form-hint', 'Print opens the system print dialog, where you can also choose Save as PDF. Songs use the key chosen for them in the song list.'), status);
    },
    actions: [
      { label: 'Close', onClick: (close) => close() },
      { label: 'Save as text file', onClick: saveText },
      { label: 'Print or save as PDF', primary: true, onClick: printIt },
    ],
  });
}
