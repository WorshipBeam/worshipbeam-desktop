import { createListbox } from './listbox.js';
import { on } from '../shortcuts.js';
import { placePopup } from './popup.js';

// Dropdown built from a button + popup listbox, so it looks the same on every OS and can grow.
// Single mode: value is a string. Multi mode: value is an array in selection order (min 1, max `max`).
// options: [{ value, label, short?, sub?, lang?, icon? }]  (icon() returns a small element drawn before the label, in the list and on the button)
// searchable: a search box above the list narrows it as you type (for long lists, such as the installed fonts).
// action: { label, onClick } adds a last row that runs onClick instead of choosing a value (e.g. "Manage Bibles…").
export function createSelect({ label, multi = false, max = 2, placeholder = '', searchable = false, action = null, onChange = () => {} }) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'select-btn';
  btn.setAttribute('aria-haspopup', 'listbox');
  btn.setAttribute('aria-expanded', 'false');
  btn.setAttribute('aria-label', label);
  const btnIcon = document.createElement('span');
  btnIcon.className = 'select-icon';
  btnIcon.hidden = true;
  const btnText = document.createElement('span');
  btnText.className = 'select-text';
  btn.append(btnIcon, btnText);

  let options = [];
  let shown = []; // what the open list shows: the options, narrowed by the search
  let search = null;
  let value = multi ? [] : '';
  let popup = null;
  let list = null;
  let offEscape = () => {};

  const actionOption = action && { value: '__action', label: action.label, action: true };
  const withAction = (list) => (action ? [...list, actionOption] : list);
  const find = (v) => options.find((o) => o.value === v);
  const isOn = (o) => (multi ? value.includes(o.value) : value === o.value);

  function renderButton() {
    const picked = (multi ? value : [value]).map(find).filter(Boolean);
    btnText.textContent = picked.length ? picked.map((o) => o.short ?? o.label).join(' + ') : placeholder;
    btnText.lang = picked.length === 1 ? picked[0].lang ?? '' : '';
    const icon = picked.length === 1 ? picked[0].icon : null;
    btnIcon.hidden = !icon;
    btnIcon.replaceChildren(...(icon ? [icon()] : []));
  }

  function close() {
    if (!popup) return;
    offEscape();
    document.removeEventListener('pointerdown', outside, true);
    list.destroy();
    popup.remove();
    popup = list = search = null;
    btn.setAttribute('aria-expanded', 'false');
    btn.focus();
  }

  function outside(e) {
    if (!popup.contains(e.target) && !btn.contains(e.target)) close();
  }

  function choose(o) {
    if (o.action) {
      close();
      action.onClick();
      return;
    }
    if (multi) {
      const on = value.includes(o.value);
      if (on && value.length === 1) return;
      if (!on && value.length >= max) return;
      value = on ? value.filter((v) => v !== o.value) : [...value, o.value];
      list.setItems(shown, { keepSelection: true });
      renderButton();
      onChange([...value]);
    } else {
      value = o.value;
      renderButton();
      close();
      onChange(value);
    }
  }

  function open() {
    if (popup || !options.length) return;
    list = createListbox({
      label,
      renderRow(row, o) {
        if (o.action) {
          row.classList.add('action-row');
          row.append(Object.assign(document.createElement('span'), { className: 'grow', textContent: o.label }));
          return;
        }
        if (multi) {
          const c = document.createElement('span');
          c.className = 'check' + (isOn(o) ? ' on' : '');
          row.append(c);
          row.classList.toggle('disabled', !isOn(o) && value.length >= max);
        }
        if (o.icon) row.append(o.icon());
        const t = document.createElement('span');
        t.className = 'grow';
        t.lang = o.lang ?? '';
        t.textContent = o.label;
        row.append(t);
        if (o.sub) {
          const d = document.createElement('span');
          d.className = 'dim';
          d.textContent = o.sub;
          row.title = `${o.label}: ${o.sub}`; // the full name when it is shortened
          row.append(d);
        }
      },
      onActivate: choose,
    });
    popup = document.createElement('div');
    popup.className = 'select-popup';
    if (!searchable && options.length > 10) popup.classList.add('long'); // a longer list shows more rows before it scrolls
    popup.append(list.el);
    const r = btn.getBoundingClientRect();
    popup.style.minWidth = `${Math.max(r.width, 200)}px`;
    document.body.append(popup);
    shown = withAction(options);
    list.setItems(shown);
    if (searchable) {
      search = document.createElement('input');
      search.className = 'input select-search';
      search.type = 'text';
      search.placeholder = 'Search';
      search.autocomplete = 'off';
      search.spellcheck = false;
      search.setAttribute('aria-label', `Search ${label}`);
      popup.classList.add('searchable');
      popup.prepend(search);
      search.addEventListener('input', () => applySearch());
      search.addEventListener('keydown', (e) => {
        const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
        if (step) { e.preventDefault(); if (shown.length) list.select(Math.max(0, Math.min(shown.length - 1, list.selectedIndex + step)), { notify: false }); }
        else if (e.key === 'Enter') { e.preventDefault(); if (list.selectedItem) choose(list.selectedItem); }
        else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
        else if (e.key === 'Tab') close();
      });
    }
    placePopup(popup, btn, list.el);
    list.select(Math.max(0, shown.findIndex(isOn)), { notify: false });
    (search ?? list).focus();
    btn.setAttribute('aria-expanded', 'true');
    list.el.addEventListener('click', (e) => {
      const row = e.target.closest('.row');
      if (row) choose(shown[Number(row.dataset.index)]);
    });
    list.el.addEventListener('keydown', (e) => { if (e.key === 'Tab') close(); });
    document.addEventListener('pointerdown', outside, true);
    offEscape = on('escape', () => { close(); return true; });
  }

  // Narrows the open list to the options whose label holds what was typed (case does not matter).
  function applySearch() {
    const q = search.value.normalize('NFC').trim().toLowerCase();
    shown = q ? options.filter((o) => o.label.normalize('NFC').toLowerCase().includes(q)) : withAction(options); // the action row is not a search result
    list.setItems(shown);
    const at = shown.findIndex(isOn);
    if (shown.length) list.select(q || at < 0 ? 0 : at, { notify: false });
    placePopup(popup, btn, list.el);
  }

  btn.addEventListener('click', () => (popup ? close() : open()));
  btn.addEventListener('keydown', (e) => {
    if (['ArrowDown', 'ArrowUp'].includes(e.key)) { open(); e.preventDefault(); }
  });

  return {
    el: btn,
    setOptions(next) {
      options = next;
      renderButton();
      if (list) { if (search) applySearch(); else { shown = withAction(options); list.setItems(shown, { keepSelection: true }); } } // a list that is open when the options arrive (the installed fonts) fills in
    },
    setValue(v) { value = v; renderButton(); },
    get value() { return multi ? [...value] : value; },
  };
}
