import { el, field, input, errorLine } from './components/form.js';
import { createSelect } from './components/select.js';
import { openModal } from './components/modal.js';
import { listVideoSources } from './camera-source.js';

// What a Live video item holds in its body: { id, label } of a camera or capture card.
export function cameraOf(item) {
  try {
    const s = JSON.parse(item?.body ?? '');
    return typeof s?.id === 'string' ? { id: s.id, label: typeof s.label === 'string' ? s.label : 'Video source' } : null;
  } catch {
    return null;
  }
}

const stopStream = (stream) => stream?.getTracks().forEach((t) => t.stop());

// Add or edit a Live video item: choose a camera or capture card from the ones connected, see it, and give it an
// optional title. onSave receives the item payload for the backend. The source is only opened while this dialog is.
export function openCameraItemDialog({ item = null, onSave }) {
  const saved = cameraOf(item);
  const title = input('camera-item-title', item?.custom_title, 'Optional, replaces the source name in the run sheet');
  const error = errorLine();
  const preview = el('video', 'camera-preview');
  preview.muted = true;
  preview.autoplay = true;
  preview.playsInline = true;
  let stream = null;
  let devices = [];
  let chosen = null;
  let closed = false;

  const select = createSelect({ label: 'Video source', onChange: (id) => show(id) });

  async function show(id) {
    chosen = devices.find((d) => d.deviceId === id) ?? null;
    stopStream(stream);
    stream = null;
    preview.srcObject = null;
    error.textContent = '';
    if (!chosen) return;
    try {
      const next = await navigator.mediaDevices.getUserMedia({ video: { deviceId: { exact: id } }, audio: false });
      if (closed || chosen?.deviceId !== id) { stopStream(next); return; }
      stream = next;
      preview.srcObject = next;
    } catch {
      error.textContent = 'This source could not be opened. It may be in use by another program.';
    }
  }

  async function load() {
    try {
      devices = await listVideoSources();
    } catch {
      error.textContent = 'No video source could be opened. Connect a camera or capture card, and allow WorshipBeam to use the camera in the system settings.';
      return;
    }
    if (closed) return;
    if (!devices.length) { error.textContent = 'No camera or capture card was found.'; return; }
    select.setOptions(devices.map((d) => ({ value: d.deviceId, label: d.label })));
    const start = devices.find((d) => d.deviceId === saved?.id) ?? devices.find((d) => d.label && d.label === saved?.label) ?? devices[0];
    select.setValue(start.deviceId);
    if (saved && start.deviceId !== saved.id && start.label !== saved.label) error.textContent = `"${saved.label}" is not connected. Choose another source.`;
    show(start.deviceId);
  }

  openModal({
    title: item ? 'Edit live video' : 'Add live video',
    build(body) {
      body.append(
        el('div', 'form-hint', 'Shows a camera or capture card full screen on the output. There is no sound.'),
        field('Source', 'camera-item-source', select.el),
        preview,
        field('Title (optional)', 'camera-item-title', title),
        error,
      );
      load();
    },
    onClose: () => { closed = true; stopStream(stream); preview.srcObject = null; },
    actions: [
      { label: 'Cancel', onClick: (close) => close() },
      {
        label: item ? 'Save' : 'Add live video',
        primary: true,
        onClick: (close) => {
          if (!chosen) { error.textContent = 'Choose a video source.'; return; }
          onSave({ kind: 'camera', title: title.value, body: JSON.stringify({ id: chosen.deviceId, label: chosen.label }) });
          close();
        },
      },
    ],
  });
}
