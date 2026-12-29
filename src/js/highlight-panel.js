import { el } from './components/form.js';
import { icon } from './icons.js';
import { openModal } from './components/modal.js';
import { updateDisplay } from './display.js';
import { HIGHLIGHT_COLORS, HIGHLIGHT_STYLES, canHighlight, highlightKey, setHighlight, wordsIn } from './verse-highlight.js';

// Under a Live preview while a Bible verse is live: its words. Click a word, or drag across several, to highlight them on
// the screens; do the same on highlighted words to remove it.
// With no verse live, one line stays while there are highlights, to clear them all after a service (`idle`: false for none).
export function createHighlightPanel(store, { idle = true, shownColumns = (live) => live?.columns ?? [] } = {}) {
  const panel = el('section', 'highlight-panel');
  panel.setAttribute('aria-label', 'Highlight words of the verse');
  panel.hidden = true;
  const head = el('div', 'highlight-head');
  const title = el('span', 'highlight-title', 'Mark words');
  title.title = 'Click or drag across words to highlight them on the screens';
  const styles = el('span', 'seg');
  styles.setAttribute('role', 'group');
  styles.setAttribute('aria-label', 'How words are marked');
  const styleButtons = HIGHLIGHT_STYLES.map(([name, label]) => {
    const b = el('button', 'seg-btn');
    b.type = 'button';
    b.title = label;
    b.setAttribute('aria-label', label);
    b.append(icon(name === 'underline' ? 'underline' : 'highlighter', 14));
    b.addEventListener('click', () => updateDisplay(store, { highlightStyle: name }));
    styles.append(b);
    return { b, name };
  });
  const tools = el('div', 'highlight-head');
  const swatches = HIGHLIGHT_COLORS.map(([name, label]) => {
    const b = el('button', `swatch hl-${name}`);
    b.type = 'button';
    b.title = label;
    b.setAttribute('aria-label', `${label} highlight`);
    b.addEventListener('click', () => updateDisplay(store, { highlightColor: name }));
    tools.append(b);
    return { b, name };
  });
  head.append(title, styles);
  const clear = el('button', 'btn small', 'Clear');
  clear.type = 'button';
  clear.title = 'Remove the highlight from the words shown here';
  const clearAll = el('button', 'btn small', 'Clear all…');
  clearAll.type = 'button';
  clearAll.title = 'Remove the highlights from every verse';
  clearAll.addEventListener('click', confirmClearAll);
  tools.append(clear, clearAll);
  const body = el('div', 'highlight-words');
  panel.append(head, tools, body);
  panel.addEventListener('mousedown', (e) => e.preventDefault()); // focus stays in the verse list, so the arrow keys still work there

  let shown = '';
  let words = []; // { node, key, n }: every word, in order
  let drag = null; // { from, to, on }: words being dragged across

  // Only the versions on the screen (see the Quick control's version buttons).
  const columns = () => shownColumns(store.get().live, store.get().verseOnly).filter(canHighlight).slice(0, 3);
  const isPicked = (w) => (store.get().highlights[w.key] ?? []).includes(w.n);
  const inDrag = (i) => drag && words[i].key === words[drag.from].key && i >= Math.min(drag.from, drag.to) && i <= Math.max(drag.from, drag.to);

  function paint() {
    words.forEach((w, i) => {
      const on = inDrag(i) ? drag.on : isPicked(w);
      if (w.node.getAttribute('aria-pressed') !== String(on)) w.node.setAttribute('aria-pressed', String(on));
    });
    clear.disabled = !words.some(isPicked);
  }

  function change(highlights) {
    store.set({ highlights });
  }

  // A verse highlighted in two versions counts once.
  const markedVerses = () => new Set(Object.keys(store.get().highlights).map((key) => key.slice(key.lastIndexOf('|') + 1))).size;
  function confirmClearAll() {
    const n = markedVerses();
    openModal({
      title: 'Clear all highlights?',
      build: (box) => box.append(el('p', '', `The highlights of ${n === 1 ? '1 verse' : `${n} verses`} are removed, also from the screen. This cannot be undone.`)),
      actions: [{ label: 'Cancel', onClick: (close) => close() }, { label: 'Clear all', danger: true, onClick: (close) => { close(); change({}); } }],
    });
  }

  function apply() {
    const key = words[drag.from].key;
    const picked = new Set(store.get().highlights[key] ?? []);
    words.forEach((w, i) => { if (inDrag(i)) picked[drag.on ? 'add' : 'delete'](w.n); });
    drag = null;
    change(setHighlight(store.get().highlights, key, [...picked]));
    paint();
  }

  const wordAt = (e) => {
    const node = document.elementFromPoint(e.clientX, e.clientY)?.closest('.highlight-word');
    return node && body.contains(node) ? words.findIndex((w) => w.node === node) : -1;
  };
  body.addEventListener('pointerdown', (e) => {
    const i = e.button === 0 ? wordAt(e) : -1;
    if (i < 0) return;
    drag = { from: i, to: i, on: !isPicked(words[i]) };
    body.setPointerCapture(e.pointerId);
    paint();
  });
  body.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const i = wordAt(e);
    if (i < 0 || i === drag.to || words[i].key !== words[drag.from].key) return; // one version at a time
    drag.to = i;
    paint();
  });
  body.addEventListener('pointerup', () => { if (drag) apply(); });
  body.addEventListener('pointercancel', () => { drag = null; paint(); });
  // With the keyboard: Tab reaches the words, the arrows go from word to word, Space or Enter switches one.
  body.addEventListener('keydown', (e) => {
    const i = words.findIndex((w) => w.node === e.target);
    if (i < 0 || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === ' ' || e.key === 'Enter') {
      drag = { from: i, to: i, on: !isPicked(words[i]) };
      apply();
    } else if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      const next = words[i + (e.key === 'ArrowRight' ? 1 : -1)];
      if (next) { words[i].node.tabIndex = -1; next.node.tabIndex = 0; next.node.focus(); }
    } else return;
    e.preventDefault();
  });
  clear.addEventListener('click', () => {
    // Only the words shown: another part of a long verse keeps its highlight.
    let { highlights } = store.get();
    for (const key of new Set(words.map((w) => w.key))) {
      const here = new Set(words.filter((w) => w.key === key).map((w) => w.n));
      highlights = setHighlight(highlights, key, (highlights[key] ?? []).filter((n) => !here.has(n)));
    }
    change(highlights);
  });

  function draw() {
    const { display } = store.get();
    for (const { b, name } of swatches) b.setAttribute('aria-pressed', String(name === display.highlightColor));
    for (const { b, name } of styleButtons) b.setAttribute('aria-pressed', String(name === display.highlightStyle));
    body.className = `highlight-words hl-${display.highlightColor}${display.highlightStyle === 'underline' ? ' underline' : ''}`;
    const cols = columns();
    const n = markedVerses();
    panel.hidden = !cols.length && !(idle && n);
    title.textContent = cols.length || !n ? 'Mark words' : n === 1 ? '1 highlighted verse' : `${n} highlighted verses`;
    for (const x of [styles, ...swatches.map((s) => s.b), clear, body]) x.hidden = !cols.length;
    clearAll.disabled = !n;
    const now = JSON.stringify(cols.map((c) => [highlightKey(c), c.lang, c.firstWord, c.text]));
    if (now !== shown) {
      shown = now;
      drag = null;
      const focused = body.contains(document.activeElement); // the focused word is about to be replaced
      words = [];
      body.replaceChildren(...cols.map((c) => {
        const p = el('div', 'highlight-text');
        if (cols.length > 1) p.append(el('span', 'highlight-version', c.version));
        const text = el('span');
        text.lang = c.lang;
        text.dir = 'auto';
        const key = highlightKey(c);
        let at = 0;
        wordsIn(c.text, c.lang).forEach((w, n) => {
          text.append(c.text.slice(at, w.start));
          const node = el('span', 'highlight-word', c.text.slice(w.start, w.end));
          node.setAttribute('role', 'button');
          node.tabIndex = words.length ? -1 : 0;
          words.push({ node, key, n: (c.firstWord ?? 0) + n });
          text.append(node);
          at = w.end;
        });
        p.append(text);
        return p;
      }));
      body.scrollTop = 0;
      if (focused) words[0]?.node.focus();
    }
    paint();
  }
  store.subscribe((_, changed) => { if (['live', 'highlights', 'display', 'verseOnly'].some((k) => changed.includes(k))) draw(); });
  draw();
  return panel;
}
