import { createMonitor } from './monitor.js';
import { buildColumn, modeFor, hiddenMarks } from './columns.js';
import { withHighlight } from './verse-highlight.js';
import { resolveTheme } from './theme.js';
import { resolveBackground } from './background.js';
import { thumbUrl } from './media.js';
import { markStanza, partLabel, stanzaNumber } from './slide-view.js';

// Slides as a grid of small previews. A card is a real stage (the same drawing code as the output) scaled down,
// with the theme's layers, so it shows how the words will sit on the screen. The first card always has the slide's own
// background; the others have it too, or plain white or black (the card background setting), so words of any color can
// be read. Only the cards on screen have a stage; one that scrolls away gives its stage back, so a long list costs little memory.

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
export const cardable = (slide) => slide.blank || slide.design || !slide.audio && !slide.media && !slide.summary && !slide.widget && slide.columns?.length > 0;

// The theme without clocks, timers and scrolling text (they move, a preview should not), and without its own background unless asked.
function previewTheme(theme, withBackground, media) {
  const keep = (layers) => layers
    .filter((l) => l.kind !== 'clock' && l.kind !== 'timer' && l.kind !== 'marquee')
    .map((l) => (l.children?.length ? { ...l, children: keep(l.children) } : l));
  let background = theme.background;
  if (background && !withBackground) background = { ...background, mode: 'inherit' };
  else if (background?.mode === 'image') { // a card is small: the picture's thumbnail, never the full file
    const m = media[background.media_id];
    const thumb = m && thumbUrl(m);
    if (thumb) background = { ...background, url: thumb, video: false };
  }
  return { ...theme, background, layers: keep(theme.layers ?? []) };
}

// The background of the slide's item (or the default one). A card is small, so a picture or a video's still frame
// is swapped for its thumbnail: the full file is never decoded once per card.
function backgroundFor(ctx, display, media) {
  const bg = resolveBackground(ctx.bg ?? null, display, media);
  if (bg.kind !== 'image' && bg.kind !== 'video') return bg;
  const m = media[ctx.bg?.media_id ?? display.bgMedia];
  const thumb = m && thumbUrl(m);
  if (thumb) return { ...bg, kind: 'image', url: thumb, poster: undefined };
  return bg.kind === 'video' ? { kind: 'color', color: '#000000' } : bg;
}

const PLAIN = { white: '#ffffff', black: '#000000' };

function stateFor(slide, ctx) {
  const { display: base, media } = ctx.store.get();
  const display = { ...base, ...ctx.overrides?.() }; // the event's and the item's own settings, over the current general ones
  // A designed slide is its own picture, so it always keeps its background.
  const plain = ctx.first || slide.design ? null : PLAIN[base.cardBg];
  // A plain card also replaces the theme's own background.
  const theme = previewTheme(resolveTheme(ctx.themeId ?? null, ctx.store), !plain, media);
  return {
    columns: slide.columns.map((c) => buildColumn(withHighlight(c, ctx.store.get().highlights), modeFor(c, display), hiddenMarks(display))),
    widget: null,
    background: plain ? { kind: 'color', color: plain } : backgroundFor(ctx, display, media),
    theme,
    info: { title: ctx.title ?? '', eventName: ctx.eventName ?? '', eventDate: ctx.eventDate ?? '', key: ctx.songKey ?? null, next: null, timer: null },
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

// Fills a list row with a card for `slide`. ctx: { store, overrides, themeId, bg, first, title, eventName, eventDate, songKey, mark }
// (mark: which stanza the slide belongs to, see stanzaMarks).
export function renderSlideCard(row, slide, index, ctx) {
  row.classList.add('slide-card');
  markStanza(row, ctx.mark, slide.tag);
  const box = document.createElement('div');
  box.className = 'card-preview';
  box.style.aspectRatio = String(ctx.store.get().outputAspect || 16 / 9);
  const label = document.createElement('div');
  label.className = 'card-label';
  if (ctx.mark && !ctx.mark.start) {
    label.append(partLabel(ctx.mark, slide.tag?.text));
  } else if (slide.tag) {
    const tag = document.createElement('span');
    tag.className = `tag tag-${slide.tag.kind}`;
    tag.textContent = slide.tag.text;
    label.append(tag);
  } else {
    const num = document.createElement('span');
    num.className = 'num';
    num.textContent = ctx.mark ? stanzaNumber(ctx.mark) : slide.part > 1 ? `${slide.verse} (${slide.part})` : String(slide.verse ?? index + 1);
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
// shows counts, and several changes in a row draw once.
const looks = (s) => {
  const d = s.display;
  return [s.media, s.themeList, s.designs, d.themeId, d.themeIdSongs, d.cardBg, d.bgMode, d.bg, d.bgMedia, d.bgDim, d.bgFit, d.translit, d.translitBible, d.showVersion, d.bookRef, d.hideNumbers, d.hideRepeats, JSON.stringify(d.langFonts), d.highlightColor, d.highlightStyle, s.highlights];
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
