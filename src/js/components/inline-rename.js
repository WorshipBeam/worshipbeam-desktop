import { input } from './form.js';

let active = false;

// Turns row `index` of `list` into a text box, like renaming a file in Finder or Explorer. Enter or leaving the box keeps
// the name, Escape keeps the old one. The row is put back first, then `onDone(name)` is called with the trimmed name (null
// when nothing was changed) so the caller can save it. Returns false when the row is not on screen or another rename is open.
export function renameInList({ list, index, value, label, onDone }) {
  const rowEl = list.rowEl(index);
  if (active || !rowEl) return false;
  active = true;
  const field = input('', value);
  field.classList.add('row-edit');
  field.setAttribute('aria-label', label);
  rowEl.replaceChildren(field);
  field.focus();
  field.select();
  let done = false;
  const finish = (keep) => {
    if (done) return;
    done = true;
    active = false;
    const name = field.value.trim();
    list.setItems(list.items, { keepSelection: true }); // the row is drawn again from its item
    list.focus();
    onDone(keep && name && name !== value ? name : null);
  };
  field.addEventListener('keydown', (e) => {
    e.stopPropagation(); // the list and the shortcuts must not act on what is typed here
    if (e.key === 'Enter') { e.preventDefault(); finish(true); }
    else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
  });
  field.addEventListener('blur', () => finish(true));
  for (const type of ['click', 'dblclick', 'mousedown']) field.addEventListener(type, (e) => e.stopPropagation());
  return true;
}
