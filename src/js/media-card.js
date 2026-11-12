import { el } from './components/form.js';
import { createSelect } from './components/select.js';
import { createAudioPlayer, createVideoPlayer } from './media-player.js';
import { thumbUrl, describeMedia } from './media.js';
import { audioArt } from './media-row.js';
import { markStanza } from './slide-view.js';
import { icon } from './icons.js';

// The card a picture, video or audio file shows in the Slides pane: a picture of it on a 16:9 screen (so the chosen fit
// is visible before going live) beside its name and what it is, the file's own settings, and the player. An item with
// several files has a card for each. The settings save at once.
// `slide` has { media | audio, item, file, fileIndex, start, setFit(fit), setAutoplay(bool), setRepeat(bool) }.

const FITS = [
  { value: 'fit', label: 'Fit', css: 'contain' },
  { value: 'fill', label: 'Fill', css: 'cover' },
  { value: 'stretch', label: 'Stretch', css: 'fill' },
];

// A drop-down for how this file fills the screen.
function fitControl(img, slide, { label = true } = {}) {
  const group = el('div', 'media-option');
  if (label) group.append(el('span', 'hint', 'On screen'));
  const select = createSelect({
    label: 'How it fills the screen',
    onChange: (v) => {
      if (img) img.style.objectFit = FITS.find((f) => f.value === v).css;
      slide.setFit?.(v);
    },
  });
  select.setOptions(FITS.map(({ value, label }) => ({ value, label })));
  const current = slide.file?.fit ?? slide.item?.media_fit ?? 'fit';
  select.setValue(current);
  if (img) img.style.objectFit = FITS.find((f) => f.value === current)?.css ?? 'contain';
  group.append(select.el);
  return group;
}

function autoplayControl(slide) {
  const group = el('div', 'seg');
  const b = el('button', 'seg-btn text', 'Auto play');
  b.type = 'button';
  b.title = 'Start the video as soon as it goes live';
  const show = () => b.setAttribute('aria-pressed', String(slide.item?.autoplay !== false));
  b.addEventListener('click', () => { slide.setAutoplay?.(slide.item?.autoplay === false); show(); });
  show();
  group.append(b);
  return group;
}

// Clicking a setting is not picking the slide (that could send it live): the card keeps its clicks.
// The list is found when the button is pressed: a click that redraws the card has detached it by the time it ends.
function keepClicks(card) {
  let list = null;
  card.addEventListener('pointerdown', () => { list = card.closest('.listbox'); }, true);
  for (const type of ['click', 'dblclick']) {
    card.addEventListener(type, (e) => {
      if (!e.target.closest('.media-options, .audio-player')) return;
      e.stopPropagation();
      // After a mouse click the list gets the keyboard back, so the arrow keys keep working (a key press does not move it).
      if (type === 'click' && e.detail > 0 && !e.target.closest('input')) (list ?? card.closest('.listbox'))?.focus();
    });
  }
}

// The List view: the same row as the Media tab (picture, name, type and size), with the file's own setting at the right
// and, for a video or a sound, its player under it.
export function renderMediaCard(body, slide) {
  const media = slide.audio ?? slide.media;
  const card = el('div', 'media-card');
  keepClicks(card);
  const first = !slide.fileIndex; // the item's own settings (auto play) are shown once, on its first card

  let art;
  let img = null;
  if (slide.audio) {
    art = audioArt();
  } else {
    art = el('img', 'thumb');
    art.src = thumbUrl(media);
    art.alt = '';
    art.draggable = false;
    img = art;
    art.title = 'Show it on the screen';
    art.addEventListener('click', () => slide.start?.());
  }
  const line = el('div', 'media-line');
  const name = el('span', 'grow', media.name);
  name.title = media.name;
  line.append(art, name, el('span', 'dim', describeMedia(media)));
  const options = el('div', 'media-options');
  if (!slide.audio) options.append(fitControl(img, slide));
  if (media.kind === 'video' && first) options.append(autoplayControl(slide));
  if (options.childElementCount) line.append(options);
  card.append(line);

  if (slide.audio) {
    card.append(createAudioPlayer(slide.audio, { repeat: !!slide.item?.repeat, onRepeat: first ? slide.setRepeat : null, origin: slide.origin }).el);
  } else if (media.kind === 'video') {
    // The video plays in the Live preview or on the output, so only its controls are needed here.
    card.append(createVideoPlayer(media, { start: slide.start, autoplay: () => slide.item?.autoplay !== false, repeat: !!slide.item?.repeat, onRepeat: slide.setRepeat }).el);
  }
  body.append(card);
}

// The Grid view: a card like the Media tab's and the song slides' cards. The picture is drawn on a screen of the output's
// shape, so what Fit, Fill and Stretch do shows. The player is not here: the clip in the top bar plays and pauses it.
export function renderMediaGridCard(row, slide, index, ctx) {
  const media = slide.audio ?? slide.media;
  row.classList.add('slide-card', 'media-grid-card');
  markStanza(row, null, slide.tag);
  keepClicks(row);
  const box = el('div', 'card-preview media-art');
  box.style.aspectRatio = String(ctx.store.get().outputAspect || 16 / 9);
  let img = null;
  if (slide.audio) {
    box.classList.add('media-tile');
    box.append(icon('music', 28));
  } else {
    img = el('img', 'media-frame-img');
    img.src = thumbUrl(media);
    img.alt = '';
    img.draggable = false;
    box.append(img);
    if (media.kind === 'video') {
      const badge = el('span', 'cell-badge');
      badge.append(icon('play', 10));
      box.append(badge);
    }
  }
  const label = el('div', 'card-label media-card-label');
  const top = el('div', 'media-card-top');
  if (slide.tag) top.append(el('span', `tag tag-${slide.tag.kind}`, slide.tag.text));
  const options = el('div', 'media-options');
  if (!slide.audio) options.append(fitControl(img, slide, { label: false }));
  top.append(options);
  const name = el('div', 'media-card-name', media.name);
  name.title = `${media.name} · ${describeMedia(media)}`;
  label.append(top, name);
  row.append(box, label);
}
