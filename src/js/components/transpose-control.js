import { el } from './form.js';
import { createSelect } from './select.js';
import { getTranspose, setTranspose, keyChoices } from '../transpose.js';

// "Key: G ▾": a menu of the keys a song can be moved to, named from its own key. Choosing one moves the song's chords;
// the stored song never changes. onChange(songId) runs after a change so the caller can show the song again.
export function createTransposeControl({ onChange }) {
  const box = el('span', 'transpose');
  box.hidden = true;
  let song = null;
  const select = createSelect({
    label: 'Key',
    onChange: (v) => {
      if (!song) return;
      setTranspose(song.id, Number(v));
      onChange(song.id);
    },
  });
  box.append(select.el);

  return {
    el: box,
    // Call with the loaded song (and whether it has chords), or null to hide the control.
    show(next, hasChords = true) {
      song = next && hasChords ? next : null;
      box.hidden = !song;
      if (!song) return;
      select.setOptions(keyChoices(song.original_key));
      select.setValue(String(getTranspose(song.id)));
    },
  };
}
