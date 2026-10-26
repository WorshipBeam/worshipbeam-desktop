import { createTypeAhead } from './type-ahead.js';

// Single-focus-stop listbox. Fixed `rowHeight` => windowed rendering (only visible rows exist in the DOM);
// `rowHeight: null` => plain flow layout, for short lists with variable-height rows.
let uid = 0;

export function createListbox({
  label,
  rowHeight = null,
  renderRow,          // (rowEl, item, index) => void; must use textContent / DOM APIs
  getLabel = null,    // (item) => string; enables Unicode type-ahead
  onSelect = () => {},
  onActivate = () => {},
  onPick = () => {},  // user-driven selection (click or keys), even when the row was already selected
  pageKeys = true,    // false lets PageUp/PageDown bubble to the global shortcut registry
}) {
  const id = `lb${uid++}`;
  const el = document.createElement('div');
  el.className = 'listbox' + (rowHeight ? ' virtual' : '');
  el.setAttribute('role', 'listbox');
  el.setAttribute('aria-label', label);
  el.tabIndex = 0;
  const inner = document.createElement('div');
  inner.className = 'listbox-inner';
  el.append(inner);

  let items = [];
  let selected = -1;
  const rows = new Map(); // index -> row element
  const typeAhead = createTypeAhead(getLabel);
  let gridOn = false; // rows are laid out as cards in columns (see setGrid)

  function makeRow(i) {
    const row = document.createElement('div');
    row.className = 'row';
    row.id = `${id}-${i}`;
    row.dataset.index = String(i);
    row.setAttribute('role', 'option');
    row.setAttribute('aria-selected', String(i === selected));
    renderRow(row, items[i], i);
    if (rowHeight) row.style.transform = `translateY(${i * rowHeight}px)`;
    return row;
  }

  function render() {
    if (!rowHeight) return;
    const top = el.scrollTop;
    const first = Math.max(0, Math.floor(top / rowHeight) - 6);
    const last = Math.min(items.length - 1, Math.ceil((top + el.clientHeight) / rowHeight) + 6);
    for (const [i, row] of rows) {
      if (i < first || i > last) { row.remove(); rows.delete(i); }
    }
    for (let i = first; i <= last; i++) {
      if (!rows.has(i)) {
        const row = makeRow(i);
        rows.set(i, row);
        inner.append(row);
      }
    }
  }

  function setItems(next, { keepSelection = false } = {}) {
    items = next;
    rows.clear();
    inner.replaceChildren();
    if (!keepSelection) selected = -1;
    selected = Math.min(selected, items.length - 1);
    if (rowHeight) {
      inner.style.height = `${items.length * rowHeight}px`;
      if (!keepSelection) el.scrollTop = 0;
      render();
    } else {
      items.forEach((_, i) => { const r = makeRow(i); rows.set(i, r); inner.append(r); });
    }
    if (!items.length) {
      const empty = document.createElement('div');
      empty.className = 'listbox-empty';
      empty.textContent = 'Nothing to show';
      inner.append(empty);
    }
    el.removeAttribute('aria-activedescendant');
    if (selected >= 0) syncSelection(false);
  }

  function ensureVisible(i) {
    if (rowHeight) {
      const top = i * rowHeight;
      if (top < el.scrollTop) el.scrollTop = top;
      else if (top + rowHeight > el.scrollTop + el.clientHeight) el.scrollTop = top + rowHeight - el.clientHeight;
      render();
    } else {
      rows.get(i)?.scrollIntoView({ block: 'nearest' });
    }
  }

  function syncSelection(notify) {
    for (const [i, row] of rows) row.setAttribute('aria-selected', String(i === selected));
    if (selected >= 0) {
      ensureVisible(selected);
      el.setAttribute('aria-activedescendant', `${id}-${selected}`);
      if (notify) onSelect(items[selected], selected);
    }
  }

  function select(i, { notify = true } = {}) {
    if (!items.length) return;
    i = Math.max(0, Math.min(items.length - 1, i));
    if (i === selected && notify) return;
    selected = i;
    syncSelection(notify);
  }

  // User-driven navigation: select, then report a pick (always for clicks, only on change for keys).
  function pick(i, always = false) {
    const before = selected;
    select(i);
    if (selected >= 0 && (always || selected !== before)) onPick(items[selected], selected);
  }

  // How many cards share a line, which is how far Up and Down move in the grid. Counted from the first card, since
  // a full-width row (a picture or a clip) can come before it.
  function columns() {
    if (!gridOn) return 1;
    let f = 0;
    while (rows.get(f) && !rows.get(f).classList.contains('slide-card')) f++;
    const first = rows.get(f);
    if (!first) return 1;
    let n = 0;
    while (rows.get(f + n) && rows.get(f + n).offsetTop === first.offsetTop) n++;
    return Math.max(1, n);
  }

  function pageSize() {
    const h = rowHeight ?? Math.max(1, inner.scrollHeight / Math.max(1, items.length));
    return Math.max(1, Math.floor(el.clientHeight / h) - 1);
  }

  el.addEventListener('keydown', (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    let handled = true;
    switch (e.key) {
      case 'ArrowDown': {
        const n = columns();
        if (n === 1 || selected + n < items.length) pick(selected + n);
        else if (Math.floor(selected / n) < Math.floor((items.length - 1) / n)) pick(items.length - 1); // a short last line
        break;
      }
      case 'ArrowUp': {
        const n = columns();
        if (selected < 0) pick(0);
        else if (n === 1 || selected - n >= 0) pick(selected - n);
        break;
      }
      case 'ArrowRight': if (gridOn) pick(selected + 1); else handled = false; break;
      case 'ArrowLeft': if (gridOn) pick(selected < 0 ? 0 : selected - 1); else handled = false; break;
      case 'Home': pick(0); break;
      case 'End': pick(items.length - 1); break;
      case 'PageDown': if (pageKeys) pick(selected + pageSize()); else handled = false; break;
      case 'PageUp': if (pageKeys) pick(selected - pageSize()); else handled = false; break;
      case 'Enter': if (selected >= 0) onActivate(items[selected], selected); break;
      case ' ': if (getLabel || selected < 0) handled = false; else onActivate(items[selected], selected); break;
      default:
        handled = false;
        if (getLabel && e.key.length === 1 && !(e.key === ' ' && !typeAhead.active)) {
          const i = typeAhead.press(e.key, items, selected);
          if (i >= 0) pick(i);
          handled = true;
        }
    }
    if (handled) e.preventDefault();
  });

  inner.addEventListener('click', (e) => {
    const row = e.target.closest('.row');
    if (!row) return;
    el.focus();
    pick(Number(row.dataset.index), true);
  });
  inner.addEventListener('dblclick', (e) => {
    const row = e.target.closest('.row');
    if (row) onActivate(items[Number(row.dataset.index)], Number(row.dataset.index));
  });

  let ro = null;
  if (rowHeight) {
    el.addEventListener('scroll', render, { passive: true });
    ro = new ResizeObserver(render);
    ro.observe(el);
  }

  return {
    el,
    setItems,
    select,
    focus: () => el.focus(),
    get selectedIndex() { return selected; },
    get selectedItem() { return items[selected]; },
    get length() { return items.length; },
    get items() { return items; },
    setGrid(on) { gridOn = on; el.classList.toggle('as-grid', on); },
    markRow(i, cls, on) { rows.get(i)?.classList.toggle(cls, on); },
    destroy() { ro?.disconnect(); },
  };
}
