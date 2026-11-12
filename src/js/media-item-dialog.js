import { field, input } from './components/form.js';
import { openMediaPicker } from './media-picker.js';
import { itemFiles, filesBody } from './media.js';

const WORDS = { image: 'image', video: 'video', audio: 'audio file' };
const PLURAL = { image: 'images', video: 'videos', audio: 'audio files' };

// Add or edit an Image, Video or Audio run-sheet item: choose a library file (importing one if needed) and
// give it an optional title. onSave receives the item payload for the backend.
export function openMediaItemDialog({ store, kind, item = null, onSave }) {
  const word = WORDS[kind];
  const title = input('media-item-title', item?.custom_title, 'Optional, replaces the file name in the run sheet');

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
    },
    // Several files make one item with a slide for each; each keeps the fit it had.
    onPick: (picked) => {
      const files = picked.map((m) => ({ id: m.id, fit: before.find((f) => f.id === m.id)?.fit ?? null }));
      let mediaFit = item?.media_fit ?? 'fit';
      if (files.length === 1 && files[0].fit) { mediaFit = files[0].fit; files[0].fit = null; } // a single file's fit is the item's own
      return onSave({ kind, media_id: files[0].id, body: filesBody(files), title: title.value, repeat: item?.repeat ?? false, ...(kind !== 'audio' ? { media_fit: mediaFit } : {}) });
    },
  });
}
