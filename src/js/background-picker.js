import * as api from './api.js';
import { openModal } from './components/modal.js';
import { createSelect } from './components/select.js';
import { colorControl, BG_PRESETS } from './components/color-control.js';
import { el } from './components/form.js';
import { thumbUrl, mediaUrl, loadMedia } from './media.js';
import { createMediaPicker } from './media-picker.js';
import { colorOr, toPayload } from './background.js';
import { cameraOf } from './camera-item-dialog.js';
import { listVideoSources } from './camera-source.js';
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
  const wasCamera = current.mode === 'camera';
  let color = colorOr(current.color); // a camera's id and name are not a color
  let source = wasCamera ? cameraOf({ body: current.color }) : null; // { id, label } of the camera or capture card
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
  const previewVideo = el('video', 'bg-preview-img');
  previewVideo.muted = true;
  previewVideo.autoplay = true;
  previewVideo.playsInline = true;
  previewVideo.hidden = true;
  preview.append(previewImg, previewVideo, previewDim, previewSample, previewNote);
  function showPreview() {
    const m = store.get().media[mediaId];
    previewImg.hidden = !(mode === 'media' && m);
    previewVideo.hidden = mode !== 'camera' || !previewVideo.srcObject;
    previewVideo.style.objectFit = FIT_CSS[fit] ?? 'cover';
    previewDim.hidden = previewImg.hidden;
    previewNote.hidden = mode !== 'inherit';
    previewSample.hidden = mode === 'inherit';
    previewSample.style.color = lyricsColor(theme.layers) ?? theme.color; // how the theme's text color reads on this background
    previewNote.textContent = inheritLabel ?? '';
    preview.style.background = mode === 'media' || mode === 'camera' ? '#000000' : mode === 'color' ? color : 'transparent';
    if (!previewImg.hidden) {
      previewImg.src = m.kind === 'video' ? thumbUrl(m) : mediaUrl(m); // a still frame is enough for a preview
      previewImg.style.objectFit = FIT_CSS[fit] ?? 'cover';
      previewDim.style.background = `rgba(0, 0, 0, ${dim / 100})`;
    }
  }

  // ----- the kind of background: a dropdown, so more kinds (a live feed, say) can be added later -----
  const panels = {};
  const modes = [...(inheritLabel ? [['inherit', inheritLabel]] : []), ['color', 'Color'], ['media', 'Picture or video'], ['camera', 'Live video (camera or capture card)']];
  const kindSelect = createSelect({ label: 'Kind of background', onChange: (v) => setMode(v) });
  kindSelect.setOptions(modes.map(([value, label]) => ({ value, label })));
  const kinds = el('div', 'dim-row bg-kinds');
  kinds.append(el('span', 'hint', 'Background'), kindSelect.el);
  function setMode(next) {
    mode = next;
    kindSelect.setValue(mode);
    for (const [m] of modes) panels[m].hidden = m !== mode;
    if (mode === 'camera') loadSources(); else stopStream(); // the camera is only open while its panel is shown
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
  const dimLabel = el('span', 'hint', 'Darken');
  dimLabel.title = 'Keeps text readable on a bright picture';
  dimField.append(dimLabel, dimSelect.el);

  const fitSelect = createSelect({ label: 'How it fills the screen', onChange: (v) => { fit = v; showPreview(); } });
  fitSelect.setOptions(FITS.map(([value, label]) => ({ value, label })));
  fitSelect.setValue(fit);
  const fitField = el('div', 'dim-row');
  fitField.append(el('span', 'hint', 'Fit'), fitSelect.el);

  panels.media = el('div', 'bg-panel');
  panels.media.append(picker.el, fitField, dimField);

  // ----- camera or capture card: the source is only opened while this dialog shows it -----
  let devices = [];
  let stream = null;
  let closed = false;
  const stopStream = () => { stream?.getTracks().forEach((t) => t.stop()); stream = null; previewVideo.srcObject = null; };
  const wanted = (id) => !closed && mode === 'camera' && source?.id === id; // still the chosen source, and its panel still showing
  const sourceSelect = createSelect({ label: 'Video source', onChange: (id) => showSource(id) });
  const sourceNote = el('div', 'form-hint', 'Shows a camera or capture card behind the text. There is no sound.');
  async function showSource(id) {
    const d = devices.find((x) => x.deviceId === id);
    stopStream();
    source = d ? { id: d.deviceId, label: d.label } : null;
    showPreview();
    if (!d) return;
    try {
      const next = await navigator.mediaDevices.getUserMedia({ video: { deviceId: { exact: id } }, audio: false });
      if (!wanted(id)) { next.getTracks().forEach((t) => t.stop()); return; }
      stream = next;
      previewVideo.srcObject = next;
      showPreview();
    } catch {
      showError('This source could not be opened. It may be in use by another program.');
    }
  }
  let sourcesLoaded = false;
  async function loadSources() {
    if (sourcesLoaded) { if (source && !stream) showSource(source.id); return; } // back on this panel: open the source again
    sourcesLoaded = true;
    try {
      devices = await listVideoSources();
    } catch {
      sourcesLoaded = false;
      showError('No video source could be opened. Connect a camera or capture card, and allow WorshipBeam to use the camera in the system settings.');
      return;
    }
    if (closed || mode !== 'camera') { sourcesLoaded = false; return; }
    if (!devices.length) { showError('No camera or capture card was found.'); return; }
    sourceSelect.setOptions(devices.map((d) => ({ value: d.deviceId, label: d.label })));
    const found = devices.find((d) => d.deviceId === source?.id) ?? devices.find((d) => d.label && d.label === source?.label);
    if (!found && source) { // the saved source is not connected: keep it until another is chosen, rather than swapping in a different camera
      sourceNote.textContent = `"${source.label}" is not connected. Choose another source, or keep it.`;
      return;
    }
    const start = found ?? devices[0];
    sourceSelect.setValue(start.deviceId);
    showSource(start.deviceId);
  }
  const sourceRow = el('div', 'dim-row');
  sourceRow.append(el('span', 'hint', 'Source'), sourceSelect.el);
  panels.camera = el('div', 'bg-panel');
  panels.camera.append(sourceNote, sourceRow, ...(() => {
    const row = el('div', 'dim-row');
    const camFit = createSelect({ label: 'How it fills the screen', onChange: (v) => { fit = v; showPreview(); } });
    camFit.setOptions(FITS.map(([value, label]) => ({ value, label })));
    camFit.setValue(fit);
    row.append(el('span', 'hint', 'Fit'), camFit.el);
    return [row];
  })());

  async function apply(close) {
    if (mode === 'camera' && !source) { showError('Choose a video source.'); return; }
    if (mode === 'media' && mediaId == null) { showError('Choose an image or video, or import one.'); return; }
    const result = mode === 'inherit' ? { mode: 'inherit' } : mode === 'color' ? { mode, color } : mode === 'camera' ? { mode, color: JSON.stringify(source), fit } : { mode, media_id: mediaId, dim, fit };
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
    onClose: () => { closed = true; stopStream(); picker.browser.destroy(); },
    build(body) {
      body.append(kinds, ...Object.values(panels), preview);
      picker.init();
      setMode(mode);
      kindSelect.el.focus();
    },
    actions: [
      { label: 'Cancel', onClick: (close) => close() },
      { label: 'Apply', primary: true, onClick: apply },
    ],
  });
}
