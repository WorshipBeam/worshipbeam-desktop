import { createMonitor } from './monitor.js';
import { buildColumn, modeFor, hiddenMarks } from './columns.js';
import { resolveTheme } from './theme.js';

// Slides as a grid of small previews. A card is a real stage (the same drawing code as the output) scaled down,
// on black and with the theme's text layers, so it shows how the words will sit on the screen. Only the cards on
// screen have a stage; one that scrolls away gives its stage back, so a long list costs little memory.

// Whether the slides show as a grid is the Slide view setting (Settings > Display). The list is the default: it needs
// no previews, so it costs the least memory.
let asGrid = false;
const viewListeners = new Set();
export const slidesAsGrid = () => asGrid;
export const onSlideView = (fn) => { viewListeners.add(fn); };
export function watchSlideView(store) {
  asGrid = store.get().display.slideView === 'grid';
  store.subscribe((s, changed) => {
    if (!changed.includes('display') || (s.display.slideView === 'grid') === asGrid) return;
    asGrid = !asGrid;
    for (const fn of viewListeners) fn(asGrid);
  });
}

// Songs, Bible verses and text slides have a card; pictures, videos, audio and clocks keep their own row.
export const cardable = (slide) => slide.blank || !slide.audio && !slide.media && !slide.summary && !slide.widget && slide.columns?.length > 0;

// The theme without its background (cards are black) and without clocks and timers (they tick, a preview should not).
function previewTheme(theme) {
  const keep = (layers) => layers
    .filter((l) => l.kind !== 'clock' && l.kind !== 'timer')
    .map((l) => (l.children?.length ? { ...l, children: keep(l.children) } : l));
  return { ...theme, background: theme.background ? { ...theme.background, mode: 'inherit' } : theme.background, layers: keep(theme.layers ?? []) };
}

function stateFor(slide, ctx) {
  const { display } = ctx.store.get();
  return {
    columns: slide.columns.map((c) => buildColumn(c, modeFor(c, display), hiddenMarks(display))),
    widget: null,
    background: { kind: 'color', color: '#000000', text: null },
    theme: previewTheme(resolveTheme(ctx.themeId ?? null, ctx.store)),
    info: { title: ctx.title ?? '', eventName: ctx.eventName ?? '', key: ctx.songKey ?? null, next: null, timer: null },
    black: false,
    display,
  };
}

const cards = new Map(); // preview box -> { mount, unmount }
const drawn = new Set(); // cards that have a stage right now, as { draw }
let observer = null;
function watch(box) {
  observer ??= new IntersectionObserver((entries) => {
    for (const e of entries) {
      const card = cards.get(e.target);
      if (!e.target.isConnected) { // the list was rebuilt: forget this card
        card?.unmount();
        cards.delete(e.target);
        observer.unobserve(e.target);
      } else if (card) {
        if (e.isIntersecting) card.mount(); else card.unmount();
      }
    }
  }, { rootMargin: '200px' });
  observer.observe(box);
}

// A rebuilt list drops its old boxes. The observer is not sure to report a box that was already off screen, so
// once the new cards are made, any card whose box left the page gives its stage back here.
let sweeping = false;
function sweepSoon() {
  if (sweeping) return;
  sweeping = true;
  queueMicrotask(() => {
    sweeping = false;
    for (const [box, card] of cards) {
      if (box.isConnected) continue;
      card.unmount();
      cards.delete(box);
      observer?.unobserve(box);
    }
  });
}

// Fills a list row with a card for `slide`. ctx: { store, themeId, title, eventName, songKey }.
export function renderSlideCard(row, slide, index, ctx) {
  row.classList.add('slide-card');
  const box = document.createElement('div');
  box.className = 'card-preview';
  box.style.aspectRatio = String(ctx.store.get().outputAspect || 16 / 9);
  const label = document.createElement('div');
  label.className = 'card-label';
  if (slide.tag) {
    const tag = document.createElement('span');
    tag.className = `tag tag-${slide.tag.kind}`;
    tag.textContent = slide.tag.text;
    label.append(tag);
  } else {
    const num = document.createElement('span');
    num.className = 'num';
    num.textContent = String(slide.verse ?? index + 1);
    label.append(num);
  }
  if (slide.key) {
    const key = document.createElement('span');
    key.className = 'key';
    key.title = `Press ${slide.key} to show this slide`;
    key.textContent = `[${slide.key}]`;
    label.append(key);
  }
  row.append(box, label);

  let monitor = null;
  const entry = {
    draw() { monitor?.render(stateFor(slide, ctx), { animate: false }); },
    mount() {
      if (monitor) return;
      monitor = createMonitor(box);
      monitor.layout();
      drawn.add(entry);
      entry.draw();
    },
    unmount() {
      if (!monitor) return;
      monitor.destroy();
      monitor = null;
      drawn.delete(entry);
    },
  };
  cards.set(box, entry);
  watch(box);
  sweepSoon();
}

// A theme, the display settings or the pictures changed: draw the cards that are on screen again. Only what a card
// shows counts (not, say, the background), and several changes in a row draw once.
const looks = (s) => {
  const d = s.display;
  return [s.media, s.themeList, d.themeId, d.translit, d.translitBible, d.showVersion, d.hideNumbers, d.hideRepeats, JSON.stringify(d.langFonts)];
};
let seen = [];
let queued = false;
export function redrawCards(s) {
  const now = looks(s);
  if (now.every((v, i) => v === seen[i])) return;
  seen = now;
  if (queued) return;
  queued = true;
  requestAnimationFrame(() => {
    queued = false;
    for (const card of drawn) card.draw();
  });
}
