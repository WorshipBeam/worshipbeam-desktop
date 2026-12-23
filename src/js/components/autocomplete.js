import { createListbox } from './listbox.js';
import { placePopup } from './popup.js';

// Suggestions under a text field, taken from what is already in use, so the same thing is not typed two ways. Anything
// else can still be typed. Focus stays in the field: the arrows move in the list, Enter takes the highlighted one and
// Escape closes it. With `multi` the field holds a comma-separated list and the part at the cursor is completed.
// A value typed with other capitals, spaces or dots is changed to the existing spelling on leaving the field.

const key = (s) => s.normalize('NFC').toLocaleLowerCase().replace(/[\s.]+/g, '');
const fold = (s) => s.normalize('NFC').toLocaleLowerCase();

export function attachAutocomplete(input, { label, options = [], multi = false }) {
  let all = options;
  // What the field held to begin with: retyping it with other capitals or dots is a correction, and stays.
  const items = (v) => (multi ? v.split(',') : [v]).map((s) => s.trim()).filter(Boolean);
  const started = new Set(items(input.value).map(key));
  let popup = null;
  let list = null;
  input.setAttribute('role', 'combobox');
  input.setAttribute('aria-autocomplete', 'list');
  input.setAttribute('aria-expanded', 'false');

  // The part of the field being written: the whole of it, or the item between the commas around the cursor.
  function part() {
    if (!multi) return { from: 0, to: input.value.length };
    const at = input.selectionStart ?? input.value.length;
    const from = input.value.lastIndexOf(',', at - 1) + 1;
    const comma = input.value.indexOf(',', at);
    return { from: at ? from : 0, to: comma < 0 ? input.value.length : comma };
  }

  function matches() {
    const { from, to } = part();
    const typed = fold(input.value.slice(from, to).trim());
    const taken = new Set(multi ? (input.value.slice(0, from) + input.value.slice(to)).split(',').map(key) : []);
    const found = all.filter((o) => !taken.has(key(o)) && fold(o).includes(typed));
    // Nothing to suggest when the only match is what is already there.
    if (found.length === 1 && found[0] === input.value.slice(from, to).trim()) return [];
    // What was typed in full comes first, so Enter does not swap it for a longer name.
    const rank = (o) => (fold(o) === typed ? 0 : fold(o).startsWith(typed) ? 1 : 2);
    return found.sort((a, b) => rank(a) - rank(b));
  }

  function close() {
    if (!popup) return;
    document.removeEventListener('scroll', scrolled, true);
    list.destroy();
    popup.remove();
    popup = list = null;
    input.setAttribute('aria-expanded', 'false');
  }
  const scrolled = (e) => { if (!popup.contains(e.target)) close(); };

  function show() {
    const found = matches();
    if (!found.length) return close();
    if (!popup) {
      list = createListbox({
        label,
        rowHeight: 30,
        renderRow(row, o) {
          row.append(Object.assign(document.createElement('span'), { className: 'grow', textContent: o }));
        },
        onPick: (o) => accept(o),
      });
      list.el.tabIndex = -1;
      popup = document.createElement('div');
      popup.className = 'select-popup suggestions';
      popup.addEventListener('mousedown', (e) => e.preventDefault()); // the field keeps the focus
      popup.append(list.el);
      popup.style.width = `${input.getBoundingClientRect().width}px`;
      document.body.append(popup);
      document.addEventListener('scroll', scrolled, true);
      input.setAttribute('aria-expanded', 'true');
    }
    list.el.style.height = `${Math.min(found.length, 8) * 30}px`;
    list.setItems(found);
    list.select(0, { notify: false });
    placePopup(popup, input, list.el);
    return undefined;
  }

  function accept(choice) {
    const { from, to } = part();
    const before = input.value.slice(0, from);
    const after = input.value.slice(to);
    const lead = from ? ' ' : '';
    const tail = multi && !after ? ', ' : after;
    input.value = before + lead + choice + tail;
    const caret = (before + lead + choice).length + (multi && !after ? 2 : 0);
    input.focus();
    input.setSelectionRange(caret, caret);
    close();
    input.dispatchEvent(new Event('change'));
    input.dispatchEvent(new Event('input'));
    close(); // the input event above opens it again
  }

  // The existing spelling of one typed item, when exactly one differs from it only by case, spaces or dots.
  function spelled(item) {
    if (started.has(key(item))) return item;
    const same = all.filter((o) => key(o) === key(item));
    return same.length && !same.includes(item) ? same[0] : item;
  }

  input.addEventListener('input', show);
  input.addEventListener('click', show);
  input.addEventListener('keydown', (e) => {
    if (e.isComposing) return;
    if (e.metaKey || e.ctrlKey || e.altKey) { close(); return; }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!popup) show();
      else list.select(list.selectedIndex + (e.key === 'ArrowDown' ? 1 : -1), { notify: false });
    } else if (popup && e.key === 'Enter') {
      e.preventDefault();
      accept(list.selectedItem);
    } else if (popup && e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation(); // closes the list, not the dialog
      close();
    } else if (e.key === 'Tab') close();
  });
  input.addEventListener('blur', (e) => {
    if (popup?.contains(e.relatedTarget)) return; // a click in the list
    close();
    const value = multi ? input.value.split(',').map((s) => s.trim()).filter(Boolean).map(spelled).join(', ') : spelled(input.value.trim());
    if (value !== input.value) {
      input.value = value;
      input.dispatchEvent(new Event('change'));
    }
  });

  return { setOptions(next) { all = next; }, destroy: close };
}
