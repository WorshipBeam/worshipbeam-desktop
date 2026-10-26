import { field, input } from './components/form.js';
import { createSelect } from './components/select.js';
import { openMediaPicker } from './media-picker.js';

const WORDS = { image: 'image', video: 'video', audio: 'audio file' };

// Add or edit an Image, Video or Audio run-sheet item: choose a library file (importing one if needed) and
// give it an optional title. onSave receives the item payload for the backend.
export function openMediaItemDialog({ store, kind, item = null, onSave }) {
  const word = WORDS[kind];
  const title = input('media-item-title', item?.custom_title, 'Optional, replaces the file name in the run sheet');
  let autoplay = item?.autoplay ?? true;
  const autoplaySelect = createSelect({ label: 'Auto play', onChange: (v) => { autoplay = v === 'yes'; } });
  autoplaySelect.setOptions([{ value: 'yes', label: 'Yes, start when it goes live' }, { value: 'no', label: 'No, wait for Play' }]);
  autoplaySelect.setValue(autoplay ? 'yes' : 'no');

  openMediaPicker({
    store,
    kind,
    title: item ? `Edit ${word}` : `Add ${word}`,
    confirmLabel: item ? 'Save' : `Add ${word}`,
    selectedId: item?.media_id,
    extra(body) {
      body.append(field('Title (optional)', 'media-item-title', title));
      if (kind === 'video') body.append(field('Auto play', 'media-item-autoplay', autoplaySelect.el));
    },
    onPick: (m) => onSave({ kind, media_id: m.id, title: title.value, ...(kind === 'video' ? { autoplay } : {}), repeat: item?.repeat ?? false, ...(kind !== 'audio' ? { media_fit: item?.media_fit ?? 'fit' } : {}) }),
  });
}
