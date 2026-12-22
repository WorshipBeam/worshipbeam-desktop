import { createTypeAhead } from './type-ahead.js';
import { isMac } from '../platform.js';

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
  onToggle = null,    // (item, index) => void; for lists with a check on each row: a click or Space turns it on or off
  onPick = () => {},  // user-driven selection (click or keys), even when the row was already selected
  pageKeys = true,    // false lets PageUp/PageDown bubble to the global shortcut registry
  isHidden = null,    // (item, index) => boolean; a hidden row is not drawn and the keys step over it (a collapsed group)
  onReorder = null,   // (from, to) => void; rows can be dragged to a new place (plain lists only). `to` is the index the item ends up at
  multi = false,      // Shift and Ctrl/Cmd+click, Shift+arrows and Ctrl/Cmd+A pick several rows; picked() lists them
}) {
  const id = `lb${uid++}`;
  const el = document.createElement('div');
  el.className = 'listbox' + (rowHeight ? ' virtual' : '');
  el.setAttribute('role', 'listbox');
  el.setAttribute('aria-label', label);
  el.tabIndex = 0;
  if (multi) el.setAttribute('aria-multiselectable', 'true');
  const inner = document.createElement('div');
  inner.className = 'listbox-inner';
  el.append(inner);

  let items = [];
  let selected = -1;
  // Several rows. While `picking`, `picks` is what is highlighted (it can be nothing); otherwise the selected row is.
  // A range runs from `anchor` to `lead`. The selected row does not change while picking, so what it opened stays open.
  const picks = new Set();
  let picking = false;
  let anchor = -1;
  let lead = -1;
  const isOn = (i) => (picking ? picks.has(i) : i === selected);
  const rows = new Map(); // index -> row element
  const typeAhead = createTypeAhead(getLabel);
  let gridOn = false; // rows are laid out as cards in columns (see setGrid)

  function makeRow(i) {
    const row = document.createElement('div');
    row.className = 'row';
    row.id = `${id}-${i}`;
    row.dataset.index = String(i);
    row.setAttribute('role', 'option');
    row.setAttribute('aria-selected', String(isOn(i)));
    renderRow(row, items[i], i);
    row.hidden = !!isHidden?.(items[i], i);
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
    picks.clear();
    picking = false;
    anchor = -1;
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

  function markSelected() {
    for (const [i, row] of rows) row.setAttribute('aria-selected', String(isOn(i)));
  }

  function clearPicks() {
    anchor = -1;
    if (!picking) return;
    picking = false;
    picks.clear();
    markSelected();
    if (selected >= 0) el.setAttribute('aria-activedescendant', `${id}-${selected}`);
  }

  // Picks everything from the selected row to `to` (hidden rows are left out).
  function extendTo(to) {
    if (!items.length) return;
    to = Math.max(0, Math.min(items.length - 1, to));
    if (anchor < 0) anchor = selected < 0 ? to : selected;
    const from = anchor;
    picking = true;
    picks.clear();
    for (let i = Math.min(from, to); i <= Math.max(from, to); i++) if (!isHidden?.(items[i], i)) picks.add(i);
    lead = to;
    markSelected();
    ensureVisible(to);
    el.setAttribute('aria-activedescendant', `${id}-${to}`);
  }

  function toggle(i) {
    if (!picking && selected >= 0) picks.add(selected);
    picking = true;
    if (picks.has(i)) picks.delete(i);
    else picks.add(i);
    anchor = lead = i;
    markSelected();
  }

  function selectAll() {
    picking = true;
    items.forEach((item, i) => { if (!isHidden?.(item, i)) picks.add(i); });
    lead = selected < 0 ? 0 : selected;
    markSelected();
  }

  function syncSelection(notify) {
    markSelected();
    if (selected >= 0) {
      ensureVisible(selected);
      el.setAttribute('aria-activedescendant', `${id}-${selected}`);
      if (notify) onSelect(items[selected], selected);
    }
  }

  function select(i, { notify = true } = {}) {
    if (!items.length) return;
    i = Math.max(0, Math.min(items.length - 1, i));
    const wasPicking = picking;
    clearPicks();
    if (i === selected && notify) {
      if (wasPicking) ensureVisible(i); // the range may have scrolled away from it
      return;
    }
    selected = i;
    syncSelection(notify);
  }

  // User-driven navigation: select, then report a pick (always for clicks, only on change for keys).
  function pick(i, always = false) {
    const before = selected;
    select(i);
    if (selected >= 0 && (always || selected !== before)) onPick(items[selected], selected);
  }

  // The closest row that is shown, from `i` going in `dir` (-1 when there is none).
  function shownFrom(i, dir) {
    for (let j = i; j >= 0 && j < items.length; j += dir) if (!isHidden?.(items[j], j)) return j;
    return -1;
  }
  // One row up or down, over the hidden ones; where there is none the selection stays.
  const stepOver = (from, dir) => { const j = shownFrom(from + dir, dir); return j < 0 ? Math.max(from, 0) : j; };
  const nearestShown = (i, dir = 1) => {
    const at = Math.min(Math.max(i, 0), items.length - 1);
    const j = shownFrom(at, dir);
    return j >= 0 ? j : Math.max(shownFrom(at, -dir), 0);
  };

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

  function type(ch) {
    const i = typeAhead.press(ch, items, selected);
    if (i >= 0) pick(i);
  }

  el.addEventListener('keydown', (e) => {
    if (e.target !== el && e.target.closest('button, input, select, textarea')) return; // a control inside a row keeps its own keys
    // The physical key is read too, so Select all works with an Indic keyboard layout, where the key is not an "a".
    // Only when it types no Latin letter: on a French keyboard that physical key is Q.
    const mod = isMac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
    const isA = e.key.toLowerCase() === 'a' || (e.code === 'KeyA' && !/^[a-z]$/i.test(e.key));
    if (multi && mod && isA && !e.shiftKey && !e.altKey) {
      e.preventDefault();
      selectAll();
      return;
    }
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const at = picking ? lead : selected; // where the arrows move from
    if (multi && e.key === 'Escape' && picking) {
      e.preventDefault();
      e.stopPropagation(); // only drops the picks, not also the search text
      clearPicks();
      return;
    }
    if (multi && e.shiftKey) {
      const to = {
        ArrowDown: () => stepOver(at, 1), ArrowUp: () => stepOver(at, -1),
        Home: () => nearestShown(0), End: () => nearestShown(items.length - 1, -1),
        PageDown: () => nearestShown(at + pageSize()), PageUp: () => nearestShown(at - pageSize(), -1),
      }[e.key];
      if (to) { e.preventDefault(); extendTo(to()); return; }
    }
    let handled = true;
    switch (e.key) {
      case 'ArrowDown': {
        const n = columns();
        if (n === 1) pick(stepOver(at, 1));
        else if (at + n < items.length) pick(at + n);
        else if (Math.floor(at / n) < Math.floor((items.length - 1) / n)) pick(items.length - 1); // a short last line
        break;
      }
      case 'ArrowUp': {
        const n = columns();
        if (at < 0) pick(0);
        else if (n === 1) pick(stepOver(at, -1));
        else if (at - n >= 0) pick(at - n);
        break;
      }
      case 'ArrowRight': if (gridOn) pick(at + 1); else handled = false; break;
      case 'ArrowLeft': if (gridOn) pick(at < 0 ? 0 : at - 1); else handled = false; break;
      case 'Home': pick(nearestShown(0)); break;
      case 'End': pick(nearestShown(items.length - 1, -1)); break;
      case 'PageDown': if (pageKeys) pick(nearestShown(at + pageSize())); else handled = false; break;
      case 'PageUp': if (pageKeys) pick(nearestShown(at - pageSize(), -1)); else handled = false; break;
      case 'Enter': if (selected >= 0) onActivate(items[selected], selected); break;
      case ' ':
        if (typeAhead.active) type(' '); // part of what is being typed
        else if (onToggle && selected >= 0) onToggle(items[selected], selected);
        else if (getLabel || selected < 0) handled = false;
        else onActivate(items[selected], selected);
        break;
      default:
        handled = false;
        if (getLabel && e.key.length === 1) {
          type(e.key);
          handled = true;
        }
    }
    if (handled) e.preventDefault();
  });

  inner.addEventListener('click', (e) => {
    const row = e.target.closest('.row');
    if (!row) return;
    el.focus();
    const i = Number(row.dataset.index);
    if (multi && e.shiftKey) return extendTo(i);
    if (multi && (e.metaKey || e.ctrlKey)) return toggle(i);
    pick(i, true);
    onToggle?.(items[i], i);
  });
  inner.addEventListener('dblclick', (e) => {
    const row = e.target.closest('.row');
    if (row) onActivate(items[Number(row.dataset.index)], Number(row.dataset.index));
  });

  // Drag to reorder, with pointer events (no browser drag image). A line shows where the row will land; Escape cancels.
  if (onReorder && !rowHeight) {
    inner.addEventListener('pointerdown', (e) => {
      const row = e.target.closest('.row');
      if (e.button !== 0 || !row || e.target.closest('button, input, select, textarea')) return;
      const from = Number(row.dataset.index);
      const startY = e.clientY;
      let dragging = false;
      let drop = null; // { to, over, after }
      const unmark = () => { drop?.over.classList.remove('drop-before', 'drop-after'); drop = null; };
      const move = (ev) => {
        if (!dragging) {
          if (Math.abs(ev.clientY - startY) < 5) return;
          dragging = true;
          row.classList.add('dragging');
          el.classList.add('reordering');
        }
        const box = el.getBoundingClientRect();
        if (ev.clientY < box.top + 24) el.scrollTop -= 12;
        else if (ev.clientY > box.bottom - 24) el.scrollTop += 12;
        unmark();
        const over = document.elementFromPoint(ev.clientX, ev.clientY)?.closest('.row');
        if (!over || !inner.contains(over)) return;
        const index = Number(over.dataset.index);
        const r = over.getBoundingClientRect();
        const after = ev.clientY > r.top + r.height / 2;
        let to = after ? index + 1 : index;
        if (to > from) to -= 1; // the dragged row leaves its old place first
        if (to === from) return;
        drop = { to, over, after };
        over.classList.add(after ? 'drop-after' : 'drop-before');
      };
      const finish = (cancel) => {
        document.removeEventListener('pointermove', move);
        document.removeEventListener('pointerup', up);
        document.removeEventListener('pointercancel', cancel_);
        document.removeEventListener('keydown', key, true);
        row.classList.remove('dragging');
        el.classList.remove('reordering');
        const target = drop?.to;
        unmark();
        if (!dragging) return;
        // The release is followed by a click on the row: swallow it, so the drop does not also select.
        const swallow = (ev) => ev.stopPropagation();
        inner.addEventListener('click', swallow, { capture: true, once: true });
        setTimeout(() => inner.removeEventListener('click', swallow, true), 0);
        if (!cancel && target != null) onReorder(from, target);
      };
      const up = () => finish(false);
      const cancel_ = () => finish(true);
      const key = (ev) => { if (ev.key === 'Escape') { ev.stopPropagation(); finish(true); } };
      document.addEventListener('pointermove', move);
      document.addEventListener('pointerup', up);
      document.addEventListener('pointercancel', cancel_);
      document.addEventListener('keydown', key, true);
    });
  }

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
    picked: () => (picking ? [...picks].sort((a, b) => a - b).map((i) => items[i]) : selected >= 0 ? [items[selected]] : []),
    // The row the Menu key acts on: a highlighted one (-1 when there is none).
    get menuIndex() {
      if (!picking || picks.has(selected)) return selected;
      return picks.has(lead) ? lead : [...picks][0] ?? -1;
    },
    focus: () => el.focus(),
    get selectedIndex() { return selected; },
    get selectedItem() { return items[selected]; },
    get length() { return items.length; },
    get items() { return items; },
    setGrid(on) { gridOn = on; el.classList.toggle('as-grid', on); },
    rowEl: (i) => rows.get(i) ?? null,
    markRow(i, cls, on) { rows.get(i)?.classList.toggle(cls, on); },
    destroy() { ro?.disconnect(); },
  };
}
