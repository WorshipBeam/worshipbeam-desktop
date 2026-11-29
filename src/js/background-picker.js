import * as api from './api.js';
import { openModal } from './components/modal.js';
import { createSelect } from './components/select.js';
import { colorControl, BG_PRESETS } from './components/color-control.js';
import { el, button } from './components/form.js';
import { thumbUrl, mediaUrl, loadMedia } from './media.js';
import { createMediaPicker } from './media-picker.js';
import { toPayload } from './background.js';
import { resolveTheme } from './theme.js';
import { showError } from './components/error-dialog.js';

const DIMS = [[0, 'None'], [20, '20%'], [40, '40%'], [60, '60%'], [80, '80%']];
const FITS = [['cover', 'Fill the screen (crop)'], ['contain', 'Fit inside (no crop)'], ['stretch', 'Stretch']];
const FIT_CSS = { cover: 'cover', contain: 'contain', stretch: 'fill' };

// The color a theme's lyrics layer sets for itself, if it does; otherwise the words have the theme's color.
function lyricsColor(layers = []) {
  for (const l of layers) {
    const color = l.kind === 'lyrics' ? l.color : lyricsColor(l.children);
    if (color) return color;
  }
  return null;
}

// Choose a background: inherit (only when `inheritLabel` is given), a color, or an image from the library.
// current: { mode, color, media_id, dim }. onPick receives the same shape. theme: the one the words will be drawn with.
export function openBackgroundPicker({ store, title = 'Background', current, theme = resolveTheme(null, store), inheritLabel = null, onPick }) {
  let mode = current.mode === 'inherit' && !inheritLabel ? 'color' : current.mode;
  let color = current.color ?? '#000000';
  let mediaId = current.media_id ?? null;
  let dim = current.dim ?? 0;
  let fit = current.fit ?? 'cover';

  // ----- live preview of the choice -----
  const preview = el('div', 'bg-preview');
  const previewImg = el('img', 'bg-preview-img');
  previewImg.alt = '';
  previewImg.draggable = false;
  const previewDim = el('div', 'bg-preview-dim');
  const previewNote = el('div', 'bg-preview-note');
  const previewSample = el('div', 'bg-preview-sample', 'Sample text');
  preview.append(previewImg, previewDim, previewSample, previewNote);
  function showPreview() {
    const m = store.get().media[mediaId];
    previewImg.hidden = !(mode === 'media' && m);
    previewDim.hidden = previewImg.hidden;
    previewNote.hidden = mode !== 'inherit';
    previewSample.hidden = mode === 'inherit';
    previewSample.style.color = lyricsColor(theme.layers) ?? theme.color; // how the theme's text color reads on this background
    previewNote.textContent = inheritLabel ?? '';
    preview.style.background = mode === 'media' ? '#000000' : mode === 'color' ? color : 'transparent';
    if (!previewImg.hidden) {
      previewImg.src = m.kind === 'video' ? thumbUrl(m) : mediaUrl(m); // a still frame is enough for a preview
      previewImg.style.objectFit = FIT_CSS[fit] ?? 'cover';
      previewDim.style.background = `rgba(0, 0, 0, ${dim / 100})`;
    }
  }

  // ----- tabs -----
  const tabs = el('div', 'tabs bg-tabs');
  tabs.setAttribute('role', 'tablist');
  const panels = {};
  const tabButtons = {};
  const modes = [...(inheritLabel ? [['inherit', inheritLabel]] : []), ['color', 'Color'], ['media', 'Image / video']];
  for (const [m, label] of modes) {
    const b = button(label, 'tab', () => setMode(m));
    b.setAttribute('role', 'tab');
    tabButtons[m] = b;
    tabs.append(b);
  }
  function setMode(next) {
    mode = next;
    for (const [m] of modes) {
      tabButtons[m].setAttribute('aria-selected', String(m === mode));
      panels[m].hidden = m !== mode;
    }
    showPreview();
  }

  if (inheritLabel) {
    panels.inherit = el('div', 'form-hint', 'Uses the background of the item above, then the event\'s own background, then the default.');
  }

  const colors = colorControl(BG_PRESETS, 'Background color', () => color, (hex) => { color = hex; colors.sync(); showPreview(); });
  panels.color = el('div', 'bg-panel');
  panels.color.append(colors.el);
  colors.sync();

  // ----- image list: the library's folders and files -----
  const BACKGROUND_KINDS = ['image', 'video']; // audio cannot be a background
  const picker = createMediaPicker({
    store,
    kinds: BACKGROUND_KINDS,
    selectedId: mediaId,
    onSelect: (m) => { if (m) { mediaId = m.id; showPreview(); } },
    onActivate: () => document.querySelector('.modal-actions .btn.primary')?.click(),
  });
  picker.el.classList.add('short');

  const dimSelect = createSelect({ label: 'Darken the image', onChange: (v) => { dim = Number(v); showPreview(); } });
  dimSelect.setOptions(DIMS.map(([value, label]) => ({ value, label })));
  dimSelect.setValue(DIMS.some(([v]) => v === dim) ? dim : 0);
  const dimField = el('div', 'dim-row');
  dimField.append(el('span', 'hint', 'Darken (keeps text readable)'), dimSelect.el);

  const fitSelect = createSelect({ label: 'How it fills the screen', onChange: (v) => { fit = v; showPreview(); } });
  fitSelect.setOptions(FITS.map(([value, label]) => ({ value, label })));
  fitSelect.setValue(fit);
  const fitField = el('div', 'dim-row');
  fitField.append(el('span', 'hint', 'Fit'), fitSelect.el);

  panels.media = el('div', 'bg-panel');
  panels.media.append(picker.el, fitField, dimField);

  async function apply(close) {
    if (mode === 'media' && mediaId == null) { showError('Choose an image or video, or import one.'); return; }
    const result = mode === 'inherit' ? { mode: 'inherit' } : mode === 'color' ? { mode, color } : { mode, media_id: mediaId, dim, fit };
    try {
      await onPick(toPayload(result));
      if (result.media_id) { await api.touchMedia(result.media_id); await loadMedia(store); }
      close();
    } catch (e) {
      showError(e);
    }
  }

  openModal({
    title,
    wide: true,
    onClose: () => picker.browser.destroy(),
    build(body) {
      body.append(tabs, ...Object.values(panels), preview);
      picker.init();
      setMode(mode);
      (tabButtons[mode]).focus();
    },
    actions: [
      { label: 'Cancel', onClick: (close) => close() },
      { label: 'Apply', primary: true, onClick: apply },
    ],
  });
}
