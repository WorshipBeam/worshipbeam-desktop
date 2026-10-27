import { el } from './components/form.js';
import { createAudioPlayer, createVideoPlayer } from './media-player.js';
import { thumbUrl } from './media.js';
import { icon } from './icons.js';

// The card an image, video or audio item shows in the Slides pane: a preview on a 16:9 screen (so the chosen fit is
// visible before going live), the item's own settings as buttons that save at once, and the player.
// `slide` has { media | audio, item, start, setFit(fit), setAutoplay(bool), setRepeat(bool) }.

const FITS = [['fit', 'Fit', 'contain', 'The whole picture shows, with bars where it does not match the screen'], ['fill', 'Fill', 'cover', 'The picture covers the screen, and what sticks out is cropped'], ['stretch', 'Stretch', 'fill', 'The picture is stretched to the screen']];

function fitControl(frame, img, slide) {
  const group = el('div', 'seg');
  group.setAttribute('role', 'group');
  group.setAttribute('aria-label', 'How it fills the screen');
  const buttons = new Map();
  const show = (fit) => {
    for (const [id, b] of buttons) b.setAttribute('aria-pressed', String(id === fit));
    if (img) img.style.objectFit = FITS.find((f) => f[0] === fit)[2];
  };
  for (const [id, label, , tip] of FITS) {
    const b = el('button', 'seg-btn text', label);
    b.type = 'button';
    b.title = tip;
    b.addEventListener('click', () => { show(id); slide.setFit?.(id); });
    buttons.set(id, b);
    group.append(b);
  }
  show(slide.item?.media_fit ?? 'fit');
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

export function renderMediaCard(body, slide) {
  const card = el('div', 'media-card');
  // Clicking a setting is not picking the slide (that could send it live): the card keeps its clicks.
  // The list is found when the button is pressed: a click that redraws the card has detached it by the time it ends.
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

  if (slide.audio) {
    const name = el('div', 'media-name');
    name.append(icon('music', 14), el('span', 'grow', slide.audio.name));
    card.append(name, createAudioPlayer(slide.audio, { repeat: !!slide.item?.repeat, onRepeat: slide.setRepeat, origin: slide.origin }).el);
    body.append(card);
    return;
  }

  const frame = el('div', 'media-frame');
  frame.title = 'Show it on the screen';
  const url = thumbUrl(slide.media);
  let img = null;
  if (url) {
    img = el('img', 'media-frame-img');
    img.src = url;
    img.alt = '';
    img.draggable = false;
    frame.append(img);
  } else {
    frame.append(icon('play', 22));
  }
  frame.addEventListener('click', () => slide.start?.());
  const options = el('div', 'media-options');
  options.append(fitControl(frame, img, slide));
  if (slide.media.kind === 'video') options.append(autoplayControl(slide));
  card.append(frame, options);
  if (slide.media.kind === 'video') {
    // The video plays in the Live preview or on the output, so only its controls are needed here.
    card.append(createVideoPlayer(slide.media, { start: slide.start, autoplay: () => slide.item?.autoplay !== false, repeat: !!slide.item?.repeat, onRepeat: slide.setRepeat }).el);
  }
  body.append(card);
}
