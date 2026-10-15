import { el } from './form.js';
import { getTranspose, setTranspose } from '../transpose.js';

// "−  Key G → A  +": moves a song's chords up or down a semitone at a time. The middle button goes back to the
// original key. onChange(songId) runs after a change so the caller can show the song again.
export function createTransposeControl({ onChange }) {
  const box = el('span', 'seg transpose');
  box.setAttribute('role', 'group');
  box.setAttribute('aria-label', 'Key');
  const down = el('button', 'seg-btn text', '−');
  const label = el('button', 'seg-btn text transpose-label');
  const up = el('button', 'seg-btn text', '+');
  for (const b of [down, label, up]) b.type = 'button';
  down.title = 'Down one semitone';
  up.title = 'Up one semitone';
  down.setAttribute('aria-label', 'Down one semitone');
  up.setAttribute('aria-label', 'Up one semitone');
  box.append(down, label, up);
  box.hidden = true;
  let song = null;

  function paint() {
    if (!song) return;
    const n = getTranspose(song.id);
    const shift = n > 0 ? `+${n}` : n < 0 ? `−${-n}` : '';
    label.textContent = n === 0
      ? (song.original_key ? `Key ${song.original_key}` : 'Original key')
      : (song.original_key && song.key ? `${song.original_key} → ${song.key}` : `${shift} semitones`);
    label.title = n === 0 ? 'The original key' : `${shift} from the original. Click to go back.`;
    label.setAttribute('aria-label', label.title);
  }
  const move = (delta) => {
    if (!song) return;
    setTranspose(song.id, getTranspose(song.id) + delta);
    paint();
    onChange(song.id);
  };
  down.addEventListener('click', () => move(-1));
  up.addEventListener('click', () => move(1));
  label.addEventListener('click', () => { if (song && getTranspose(song.id) !== 0) move(-getTranspose(song.id)); });

  return {
    el: box,
    // Call with the loaded song (and whether it has chords), or null to hide the control.
    show(next, hasChords = true) {
      song = next && hasChords ? next : null;
      box.hidden = !song;
      paint();
    },
  };
}
