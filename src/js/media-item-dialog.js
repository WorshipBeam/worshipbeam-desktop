import { field, input } from './components/form.js';
import { createSelect } from './components/select.js';
import { openMediaPicker } from './media-picker.js';
import { itemFiles, filesBody } from './media.js';

const WORDS = { image: 'image', video: 'video', audio: 'audio file' };
const PLURAL = { image: 'images', video: 'videos', audio: 'audio files' };

// Add or edit an Image, Video or Audio run-sheet item: choose a library file (importing one if needed) and
// give it an optional title. onSave receives the item payload for the backend.
export function openMediaItemDialog({ store, kind, item = null, onSave }) {
  const word = WORDS[kind];
  const title = input('media-item-title', item?.custom_title, 'Optional, replaces the file name in the run sheet');
  let autoplay = item?.autoplay ?? true;
  const autoplaySelect = createSelect({ label: 'Auto play', onChange: (v) => { autoplay = v === 'yes'; } });
  autoplaySelect.setOptions([{ value: 'yes', label: 'Yes, start when it goes live' }, { value: 'no', label: 'No, wait for Play' }]);
  autoplaySelect.setValue(autoplay ? 'yes' : 'no');

  const before = item ? itemFiles(item) : []; // the files of an item that is edited, with the fit each one has
  openMediaPicker({
    store,
    kind,
    multi: true,
    title: item ? `Edit ${word}` : `Add ${PLURAL[kind]}`,
    confirmLabel: item ? 'Save' : `Add ${word}`,
    selectedId: item ? (before.length > 1 ? before.map((f) => f.id) : item.media_id) : null,
    extra(body) {
      body.append(field('Title (optional)', 'media-item-title', title));
      if (kind === 'video') body.append(field('Auto play', 'media-item-autoplay', autoplaySelect.el));
    },
    // Several files make one item with a slide for each; each keeps the fit it had.
    onPick: (picked) => {
      const files = picked.map((m) => ({ id: m.id, fit: before.find((f) => f.id === m.id)?.fit ?? null }));
      return onSave({ kind, media_id: files[0].id, body: filesBody(files), title: title.value, ...(kind === 'video' ? { autoplay } : {}), repeat: item?.repeat ?? false, ...(kind !== 'audio' ? { media_fit: item?.media_fit ?? 'fit' } : {}) });
    },
  });
}
