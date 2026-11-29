import { el } from './components/form.js';
import { icon } from './icons.js';
import { updateDisplay, CARD_SIZE, applyCardSize } from './display.js';

// The card background buttons, the card size slider and the List / Grid buttons at the bottom of a pane of slides.
// All write the same display settings, so every pane that has the bar shows the same choice and the bars follow each other.
export function createViewBar(store) {
  const bar = el('div', 'mb-foot slide-view-bar');
  const view = el('div', 'seg');
  view.setAttribute('role', 'group');
  view.setAttribute('aria-label', 'Show slides as');
  const buttons = {};
  for (const [id, label] of [['list', 'List'], ['grid', 'Grid']]) {
    const b = el('button', 'seg-btn');
    b.type = 'button';
    b.title = `${label} view`;
    b.setAttribute('aria-label', `${label} view`);
    b.append(icon(id === 'grid' ? 'layout-grid' : 'list', 14));
    b.addEventListener('click', () => updateDisplay(store, { slideView: id }));
    buttons[id] = b;
    view.append(b);
  }
  const back = el('div', 'seg');
  back.setAttribute('role', 'group');
  back.setAttribute('aria-label', 'Card background');
  const backButtons = {};
  for (const [id, label] of [['background', 'Slide background on all cards'], ['white', 'White cards after the first'], ['black', 'Black cards after the first']]) {
    const b = el('button', 'seg-btn');
    b.type = 'button';
    b.title = label;
    b.setAttribute('aria-label', label);
    b.append(id === 'background' ? icon('image', 14) : el('span', `card-bg-chip ${id}`));
    b.addEventListener('click', () => updateDisplay(store, { cardBg: id }));
    backButtons[id] = b;
    back.append(b);
  }
  const size = el('input', 'size-range');
  size.type = 'range';
  size.min = String(CARD_SIZE.min);
  size.max = String(CARD_SIZE.max);
  size.step = '10';
  size.title = 'Card size';
  size.setAttribute('aria-label', 'Card size');
  const paint = () => size.style.setProperty('--fill', `${((size.value - CARD_SIZE.min) / (CARD_SIZE.max - CARD_SIZE.min)) * 100}%`);
  // Dragging only resizes the cards; the setting is saved when the slider is let go.
  size.addEventListener('input', () => { applyCardSize({ cardSize: Number(size.value) }); paint(); });
  size.addEventListener('change', () => updateDisplay(store, { cardSize: Number(size.value) }));
  const sync = () => {
    const { slideView, cardSize, cardBg } = store.get().display;
    for (const [id, b] of Object.entries(backButtons)) b.setAttribute('aria-pressed', String(cardBg === id));
    for (const [id, b] of Object.entries(buttons)) b.setAttribute('aria-pressed', String(slideView === id));
    back.hidden = size.hidden = slideView !== 'grid';
    size.value = String(cardSize);
    paint();
  };
  store.subscribe((_, changed) => { if (changed.includes('display')) sync(); });
  sync();
  bar.append(back, size, view);
  return bar;
}
