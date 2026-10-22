import { createTypeAhead } from './type-ahead.js';

let uid = 0;

// Single-focus-stop grid of cards (a listbox laid out in columns), for things that are best seen as pictures.
// Arrow keys move by one card (left/right) or one row (up/down); Home/End, PageUp/PageDown, Enter and type-ahead
// work as in the list. Cards are created once per setItems; the browser skips drawing the ones off screen.
//   renderCell(cellEl, item, index) fills a card; getLabel(item) enables type-ahead.
export function createGrid({ label, renderCell, getLabel = null, onSelect = () => {}, onActivate = () => {} }) {
  const id = `grid${uid++}`;
  const el = document.createElement('div');
  el.className = 'grid';
  el.setAttribute('role', 'listbox');
  el.setAttribute('aria-label', label);
  el.tabIndex = 0;
  const typeAhead = createTypeAhead(getLabel);

  let items = [];
  let selected = -1;
  let cells = [];

  function setItems(next, { keepSelection = false } = {}) {
    items = next;
    if (!keepSelection) selected = -1;
    selected = Math.min(selected, items.length - 1);
    cells = items.map((item, i) => {
      const cell = document.createElement('div');
      cell.className = 'cell';
      cell.id = `${id}-${i}`;
      cell.dataset.index = String(i);
      cell.setAttribute('role', 'option');
      cell.setAttribute('aria-selected', String(i === selected));
      renderCell(cell, item, i);
      return cell;
    });
    el.replaceChildren(...cells);
    if (!keepSelection) el.scrollTop = 0;
    el.removeAttribute('aria-activedescendant');
    if (selected >= 0) sync(false);
  }

  function sync(notify) {
    cells.forEach((c, i) => c.setAttribute('aria-selected', String(i === selected)));
    if (selected < 0) return;
    cells[selected].scrollIntoView({ block: 'nearest' });
    el.setAttribute('aria-activedescendant', `${id}-${selected}`);
    if (notify) onSelect(items[selected], selected);
  }

  function select(i, { notify = true } = {}) {
    if (!items.length) return;
    i = Math.max(0, Math.min(items.length - 1, i));
    if (i === selected && notify) return;
    selected = i;
    sync(notify);
  }

  // How many cards share the first row, which is how far Up and Down move.
  function columns() {
    if (!cells.length) return 1;
    const top = cells[0].offsetTop;
    let n = 0;
    while (n < cells.length && cells[n].offsetTop === top) n++;
    return Math.max(1, n);
  }

  function pageSize() {
    const rowHeight = cells[0] ? cells[0].offsetHeight + 8 : 100;
    return columns() * Math.max(1, Math.floor(el.clientHeight / rowHeight) - 1);
  }

  el.addEventListener('keydown', (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    let handled = true;
    const from = selected < 0 ? 0 : selected;
    switch (e.key) {
      case 'ArrowRight': select(selected < 0 ? 0 : from + 1); break;
      case 'ArrowLeft': select(selected < 0 ? 0 : from - 1); break;
      case 'ArrowDown': select(selected < 0 ? 0 : from + columns()); break;
      case 'ArrowUp': select(selected < 0 ? 0 : from - columns()); break;
      case 'Home': select(0); break;
      case 'End': select(items.length - 1); break;
      case 'PageDown': select(from + pageSize()); break;
      case 'PageUp': select(from - pageSize()); break;
      case 'Enter': if (selected >= 0) onActivate(items[selected], selected); break;
      default:
        handled = false;
        if (getLabel && e.key.length === 1 && !(e.key === ' ' && !typeAhead.active)) {
          const i = typeAhead.press(e.key, items, selected);
          if (i >= 0) select(i);
          handled = true;
        }
    }
    if (handled) e.preventDefault();
  });

  el.addEventListener('click', (e) => {
    const cell = e.target.closest('.cell');
    if (!cell) return;
    el.focus();
    select(Number(cell.dataset.index));
  });
  el.addEventListener('dblclick', (e) => {
    const cell = e.target.closest('.cell');
    if (cell) onActivate(items[Number(cell.dataset.index)], Number(cell.dataset.index));
  });

  return {
    el,
    setItems,
    select,
    focus: () => el.focus(),
    get selectedIndex() { return selected; },
    get selectedItem() { return items[selected]; },
    get length() { return items.length; },
    get items() { return items; },
    markRow(i, cls, on) { cells[i]?.classList.toggle(cls, on); },
  };
}
