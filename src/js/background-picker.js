import * as api from './api.js';
import { openModal } from './components/modal.js';
import { createSelect } from './components/select.js';
import { createListbox } from './components/listbox.js';
import { colorControl, BG_PRESETS } from './components/color-control.js';
import { el, button, errorLine } from './components/form.js';
import { thumbUrl, mediaUrl, loadMedia, pushDropHandler } from './media.js';
import { renderMediaRow, importIntoLibrary, chooseAndImport } from './media-row.js';
import { toPayload } from './background.js';
import { resolveTheme } from './theme.js';
import { showError } from './components/error-dialog.js';

const DIMS = [[0, 'None'], [20, '20%'], [40, '40%'], [60, '60%'], [80, '80%']];
const FITS = [['cover', 'Fill the screen (crop)'], ['contain', 'Fit inside (no crop)'], ['stretch', 'Stretch']];
const FIT_CSS = { cover: 'cover', contain: 'contain', stretch: 'fill' };

// Choose a background: inherit (only when `inheritLabel` is given), a color, or an image from the library.
// current: { mode, color, media_id, dim }. onPick receives the same shape.
export function openBackgroundPicker({ store, title = 'Background', current, inheritLabel = null, onPick }) {
  let mode = current.mode === 'inherit' && !inheritLabel ? 'color' : current.mode;
  let color = current.color ?? '#000000';
  let mediaId = current.media_id ?? null;
  let dim = current.dim ?? 0;
  let fit = current.fit ?? 'cover';
  const text = current.text ?? null; // kept as it is: the text color is changed in the right pane, so there is one place for it
  const error = errorLine();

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
    previewSample.style.color = text ?? resolveTheme(null, store).color; // how the current text color reads on this background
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
    error.textContent = '';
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

  // ----- image list -----
  const list = createListbox({
    label: 'Images and videos',
    rowHeight: 52,
    getLabel: (m) => m.name,
    renderRow: renderMediaRow,
    onSelect: (m) => { mediaId = m.id; showPreview(); },
  });
  const listBox = el('div', 'picker-list short');
  listBox.append(list.el);
  const emptyNote = el('div', 'form-hint', 'The library is empty. Use Import to add an image or video, or drop files here.');

  function refreshList(selectId = mediaId) {
    const items = store.get().mediaList.filter((m) => m.kind !== 'audio');
    list.setItems(items);
    emptyNote.hidden = items.length > 0;
    listBox.hidden = items.length === 0;
    const i = items.findIndex((m) => m.id === selectId);
    if (i >= 0) { list.select(i, { notify: false }); mediaId = items[i].id; }
  }

  const BACKGROUND_KINDS = ['image', 'video']; // audio cannot be a background
  const showStatus = (text) => { if (text) showError(text, 'Import problem'); };
  function added(done) {
    if (!done.length) return;
    refreshList(done[done.length - 1].id);
    showPreview();
  }
  const importPaths = async (paths) => added(await importIntoLibrary({ store, paths, kinds: BACKGROUND_KINDS, onStatus: showStatus }));
  const importFiles = async () => added(await chooseAndImport({ store, kinds: BACKGROUND_KINDS, onStatus: showStatus }));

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

  panels.media = el('div', 'bg-panel drop-zone');
  const importRow = el('div', 'bg-import-row');
  importRow.append(button('Import', 'btn small', importFiles));
  panels.media.append(importRow, emptyNote, listBox, fitField, dimField);

  async function apply(close) {
    if (mode === 'media' && mediaId == null) { error.textContent = 'Choose an image or video, or import one.'; return; }
    const result = mode === 'inherit' ? { mode: 'inherit' } : mode === 'color' ? { mode, color, text } : { mode, media_id: mediaId, dim, fit, text };
    try {
      await onPick(toPayload(result));
      if (result.media_id) { await api.touchMedia(result.media_id); await loadMedia(store); }
      close();
    } catch (e) {
      error.textContent = String(e);
    }
  }

  // Files dropped while this dialog is open are imported into the library.
  const popDrop = pushDropHandler((paths) => { if (mode !== 'media') setMode('media'); importPaths(paths); return true; });

  openModal({
    title,
    onClose: popDrop,
    build(body) {
      body.append(tabs, ...Object.values(panels), preview, error);
      refreshList();
      setMode(mode);
      (tabButtons[mode]).focus();
    },
    actions: [
      { label: 'Cancel', onClick: (close) => close() },
      { label: 'Apply', primary: true, onClick: apply },
    ],
  });
}
