// Interactive editing canvas, drawn as an overlay on top of a preview of the screen (like a slide editor):
// click to select, Shift or Ctrl/Cmd+click to add more, drag on empty space to select an area, drag to move,
// drag the handles to resize one item, snap to guides, arrow keys to nudge.
// It only edits rectangles. The caller owns the data and draws the real preview underneath, so the editor can
// be used for themes now and for custom slides later.
//
// Coordinates are percentages of the screen (0-100), so they do not depend on the preview size. An item may be
// moved partly off the screen (the output clips it).
//   getItems(): [{ id, label, x, y, w, h }], bottom to top
//   onChange(id, rect): called while dragging or nudging, for a live preview
//   onCommit(): called when an interaction ends (save, add an undo step)
//   onSelect(ids, primaryId | null), onDelete(id), onDuplicate(id), onUndo(), onRedo()
//   (onDelete and onDuplicate get the main selected id; the caller acts on the whole selection)

const MIN = 1.5;            // smallest width or height, in percent
export const KEEP = 2;             // an item can be moved off the screen, but this much of it (percent) stays on it, so it can be grabbed
const SNAP_PX = 6;          // how close (in screen pixels) an edge must be to snap
const HANDLES = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
const round = (n) => Math.round(n * 100) / 100;
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));

export function createCanvasEditor({ box, getItems, onChange, onCommit, onSelect, onDelete, onDuplicate, onUndo, onRedo }) {
  const overlay = document.createElement('div');
  overlay.className = 'canvas-overlay';
  overlay.tabIndex = 0;
  overlay.setAttribute('role', 'group');
  overlay.setAttribute('aria-label', 'Canvas. Select an item, then use the arrow keys to move it.');
  const guides = document.createElement('div');
  guides.className = 'canvas-guides';
  overlay.append(guides);
  box.append(overlay);

  const nodes = new Map(); // id -> element
  let selected = null;          // the main selected item
  let picked = new Set();       // every selected item
  const marquee = document.createElement('div');
  marquee.className = 'canvas-marquee';
  marquee.hidden = true;
  overlay.append(marquee);
  let drag = null;
  let nudged = false;

  const byId = (id) => getItems().find((i) => i.id === id);

  function placeHandles(node) {
    node.querySelectorAll('.canvas-handle').forEach((h) => h.remove());
    for (const dir of HANDLES) {
      const h = document.createElement('div');
      h.className = `canvas-handle h-${dir}`;
      h.dataset.dir = dir;
      node.append(h);
    }
  }

  // Redraws the selection boxes from the caller's data. Call after anything that changes a rectangle.
  function refresh() {
    const items = getItems();
    const seen = new Set();
    for (const item of items) {
      let node = nodes.get(item.id);
      if (!node) {
        node = document.createElement('div');
        node.className = 'canvas-item';
        node.dataset.id = item.id;
        const label = document.createElement('span');
        label.className = 'canvas-label';
        node.append(label);
        nodes.set(item.id, node);
      }
      node.firstElementChild.textContent = item.label;
      node.style.left = `${item.x}%`;
      node.style.top = `${item.y}%`;
      node.style.width = `${item.w}%`;
      node.style.height = `${item.h}%`;
      const isSel = picked.has(item.id);
      node.classList.toggle('selected', isSel);
      // Only a single selected item can be resized.
      const handles = isSel && picked.size === 1;
      if (handles && !node.querySelector('.canvas-handle')) placeHandles(node);
      if (!handles) node.querySelectorAll('.canvas-handle').forEach((h) => h.remove());
      overlay.insertBefore(node, guides); // keeps the stacking order of the items
      seen.add(item.id);
    }
    for (const [id, node] of nodes) {
      if (!seen.has(id)) { node.remove(); nodes.delete(id); }
    }
    for (const id of [...picked]) if (!seen.has(id)) picked.delete(id);
    if (selected && !seen.has(selected)) selected = [...picked][0] ?? null;
  }

  // Selects the items `ids`; `primary` (default: the first) is the one the properties show.
  function setSelection(ids, primary = ids[0] ?? null, notify = true) {
    const same = ids.length === picked.size && ids.every((i) => picked.has(i)) && primary === selected;
    if (same) return;
    picked = new Set(ids);
    selected = primary;
    refresh();
    if (notify) onSelect([...picked], selected);
  }
  const select = (id, notify = true) => setSelection(id ? [id] : [], id, notify);

  // ----- snapping -----
  function lines(exclude) {
    const xs = [0, 5, 50, 95, 100];
    const ys = [0, 5, 50, 95, 100];
    for (const i of getItems()) {
      if (exclude.has(i.id)) continue;
      xs.push(i.x, i.x + i.w / 2, i.x + i.w);
      ys.push(i.y, i.y + i.h / 2, i.y + i.h);
    }
    return { xs, ys };
  }

  // Finds the candidate line closest to any of `points` (within the threshold). Returns the shift to apply.
  function snapAxis(points, candidates, threshold) {
    let best = null;
    for (const p of points) {
      for (const c of candidates) {
        const d = c - p;
        if (Math.abs(d) <= threshold && (best === null || Math.abs(d) < Math.abs(best.d))) best = { d, at: c };
      }
    }
    return best;
  }

  function drawGuides(xs, ys) {
    guides.replaceChildren();
    for (const x of xs) {
      const g = document.createElement('div');
      g.className = 'canvas-guide v';
      g.style.left = `${x}%`;
      guides.append(g);
    }
    for (const y of ys) {
      const g = document.createElement('div');
      g.className = 'canvas-guide h';
      g.style.top = `${y}%`;
      guides.append(g);
    }
  }

  // ----- pointer interaction -----
  overlay.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    overlay.focus({ preventScroll: true });
    const handle = e.target.closest('.canvas-handle');
    const node = e.target.closest('.canvas-item');
    const additive = e.shiftKey || e.metaKey || e.ctrlKey;
    if (!node) {
      // Empty space: drag out an area to select what it touches (Shift/Ctrl/Cmd adds to the selection).
      overlay.setPointerCapture(e.pointerId);
      drag = { mode: 'area', startX: e.clientX, startY: e.clientY, base: additive ? [...picked] : [], moved: false };
      if (!additive) select(null);
      e.preventDefault();
      return;
    }
    const id = node.dataset.id;
    if (additive) {
      // Toggle; no drag starts, so a click only changes the selection.
      const next = picked.has(id) ? [...picked].filter((i) => i !== id) : [...picked, id];
      setSelection(next, picked.has(id) ? next[0] ?? null : id);
      return;
    }
    // Pressing on something that is already selected keeps the whole selection, so it can be dragged together.
    if (!picked.has(id)) select(id);
    else if (selected !== id) setSelection([...picked], id);
    const ids = [...picked];
    const starts = new Map(ids.map((i) => [i, byId(i)]).filter(([, it]) => it).map(([i, it]) => [i, { x: it.x, y: it.y, w: it.w, h: it.h }]));
    if (!starts.size) return;
    overlay.setPointerCapture(e.pointerId);
    drag = {
      mode: handle && starts.size === 1 ? 'resize' : 'move',
      dir: handle?.dataset.dir,
      id,
      starts,
      startX: e.clientX,
      startY: e.clientY,
      rect: starts.get(id) ?? [...starts.values()][0],
      moved: false,
    };
    e.preventDefault();
  });

  overlay.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const bounds = overlay.getBoundingClientRect();
    if (drag.mode === 'area') { dragArea(e, bounds); return; }
    const dx = ((e.clientX - drag.startX) / bounds.width) * 100;
    const dy = ((e.clientY - drag.startY) / bounds.height) * 100;
    if (!drag.moved && Math.abs(e.clientX - drag.startX) + Math.abs(e.clientY - drag.startY) < 3) return; // a click, not a drag
    drag.moved = true;
    const r = drag.rect;
    const { xs, ys } = lines(new Set(drag.starts.keys()));
    const thX = (SNAP_PX / bounds.width) * 100;
    const thY = (SNAP_PX / bounds.height) * 100;
    const snapping = !e.altKey; // hold Alt to move freely
    let next;
    let gx = [];
    let gy = [];

    if (drag.mode === 'move') {
      // The selection moves as one block: its outer box is kept on the screen and snapped.
      const all = [...drag.starts.values()];
      const box = {
        x: Math.min(...all.map((a) => a.x)),
        y: Math.min(...all.map((a) => a.y)),
        r: Math.max(...all.map((a) => a.x + a.w)),
        b: Math.max(...all.map((a) => a.y + a.h)),
      };
      const bw = box.r - box.x;
      const bh = box.b - box.y;
      // Every item keeps a sliver on the screen, so the shift is limited by the item closest to leaving it.
      const lim = (key, size, d) => clamp(d, Math.max(...all.map((a) => KEEP - a[key] - a[size])), Math.min(...all.map((a) => 100 - KEEP - a[key])));
      let x = box.x + lim('x', 'w', dx);
      let y = box.y + lim('y', 'h', dy);
      if (snapping) {
        const sx = snapAxis([x, x + bw / 2, x + bw], xs, thX);
        const sy = snapAxis([y, y + bh / 2, y + bh], ys, thY);
        if (sx) { x = box.x + lim('x', 'w', x + sx.d - box.x); gx = [sx.at]; }
        if (sy) { y = box.y + lim('y', 'h', y + sy.d - box.y); gy = [sy.at]; }
      }
      drawGuides(gx, gy);
      for (const [id, a] of drag.starts) {
        onChange(id, { x: round(a.x + x - box.x), y: round(a.y + y - box.y), w: a.w, h: a.h });
      }
      refresh();
      return;
    } else {
      let left = r.x;
      let top = r.y;
      let right = r.x + r.w;
      let bottom = r.y + r.h;
      const dir = drag.dir;
      // An edge can be dragged to the screen's edge, but one that already sits past it is never pulled back in.
      const minX = Math.min(0, r.x), maxX = Math.max(100, r.x + r.w);
      const minY = Math.min(0, r.y), maxY = Math.max(100, r.y + r.h);
      if (dir.includes('w')) left = clamp(left + dx, minX, Math.min(right - MIN, 100 - KEEP));
      if (dir.includes('e')) right = clamp(right + dx, Math.max(left + MIN, KEEP), maxX);
      if (dir.includes('n')) top = clamp(top + dy, minY, Math.min(bottom - MIN, 100 - KEEP));
      if (dir.includes('s')) bottom = clamp(bottom + dy, Math.max(top + MIN, KEEP), maxY);
      if (snapping) {
        if (dir.includes('w')) { const s = snapAxis([left], xs, thX); if (s) { left = clamp(left + s.d, minX, Math.min(right - MIN, 100 - KEEP)); gx = [s.at]; } }
        if (dir.includes('e')) { const s = snapAxis([right], xs, thX); if (s) { right = clamp(right + s.d, Math.max(left + MIN, KEEP), maxX); gx = [s.at]; } }
        if (dir.includes('n')) { const s = snapAxis([top], ys, thY); if (s) { top = clamp(top + s.d, minY, Math.min(bottom - MIN, 100 - KEEP)); gy = [s.at]; } }
        if (dir.includes('s')) { const s = snapAxis([bottom], ys, thY); if (s) { bottom = clamp(bottom + s.d, Math.max(top + MIN, KEEP), maxY); gy = [s.at]; } }
      }
      // Shift on a corner keeps the shape.
      if (e.shiftKey && dir.length === 2) {
        const ratio = r.w / r.h;
        const w = right - left;
        const h = w / ratio;
        if (dir.includes('n')) top = clamp(bottom - h, minY, Math.min(bottom - MIN, 100 - KEEP));
        else bottom = clamp(top + h, Math.max(top + MIN, KEEP), maxY);
      }
      next = { x: left, y: top, w: right - left, h: bottom - top };
    }
    drawGuides(gx, gy);
    onChange(drag.id, { x: round(next.x), y: round(next.y), w: round(next.w), h: round(next.h) });
    refresh();
  });

  // Rubber band: selects every item the dragged area touches.
  function dragArea(e, bounds) {
    if (!drag.moved && Math.abs(e.clientX - drag.startX) + Math.abs(e.clientY - drag.startY) < 3) return;
    drag.moved = true;
    const x1 = clamp(Math.min(e.clientX, drag.startX) - bounds.left, 0, bounds.width);
    const x2 = clamp(Math.max(e.clientX, drag.startX) - bounds.left, 0, bounds.width);
    const y1 = clamp(Math.min(e.clientY, drag.startY) - bounds.top, 0, bounds.height);
    const y2 = clamp(Math.max(e.clientY, drag.startY) - bounds.top, 0, bounds.height);
    marquee.hidden = false;
    Object.assign(marquee.style, { left: `${x1}px`, top: `${y1}px`, width: `${x2 - x1}px`, height: `${y2 - y1}px` });
    const [px1, px2] = [x1 / bounds.width * 100, x2 / bounds.width * 100];
    const [py1, py2] = [y1 / bounds.height * 100, y2 / bounds.height * 100];
    const hit = getItems().filter((i) => i.x <= px2 && i.x + i.w >= px1 && i.y <= py2 && i.y + i.h >= py1).map((i) => i.id);
    const ids = [...new Set([...drag.base, ...hit])];
    setSelection(ids, ids.includes(selected) ? selected : ids[ids.length - 1] ?? null);
  }

  const endDrag = () => {
    if (!drag) return;
    const { moved, mode } = drag;
    drag = null;
    guides.replaceChildren();
    marquee.hidden = true;
    if (moved && mode !== 'area') onCommit();
  };
  overlay.addEventListener('pointerup', endDrag);
  overlay.addEventListener('pointercancel', endDrag);

  // ----- keyboard -----
  overlay.addEventListener('keydown', (e) => {
    const mod = e.metaKey || e.ctrlKey;
    if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); (e.shiftKey ? onRedo : onUndo)(); return; }
    if (mod && e.key.toLowerCase() === 'y') { e.preventDefault(); onRedo(); return; }
    if (mod && e.key.toLowerCase() === 'd') { e.preventDefault(); if (selected) onDuplicate(selected); return; }
    if (mod && e.key.toLowerCase() === 'a') { e.preventDefault(); const ids = getItems().map((i) => i.id); setSelection(ids, selected ?? ids[ids.length - 1] ?? null); return; }
    if (e.key === 'Escape') { if (selected) { e.stopPropagation(); select(null); } return; }
    if (!selected) return;
    if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); onDelete(selected); return; }
    const step = e.shiftKey ? 2 : 0.25;
    const move = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
    if (!move) return;
    e.preventDefault();
    // The whole selection moves together; each item keeps a sliver on the screen.
    const items = [...picked].map(byId).filter(Boolean);
    if (!items.length) return;
    const dx = clamp(move[0], Math.max(...items.map((i) => KEEP - i.x - i.w)), Math.min(...items.map((i) => 100 - KEEP - i.x)));
    const dy = clamp(move[1], Math.max(...items.map((i) => KEEP - i.y - i.h)), Math.min(...items.map((i) => 100 - KEEP - i.y)));
    for (const item of items) onChange(item.id, { x: round(item.x + dx), y: round(item.y + dy), w: item.w, h: item.h });
    nudged = true;
    refresh();
  });
  // One undo step per run of arrow presses, not one per key press.
  overlay.addEventListener('keyup', (e) => {
    if (nudged && e.key.startsWith('Arrow')) { nudged = false; onCommit(); }
  });

  refresh();
  return {
    refresh,
    select,
    setSelection,
    focus: () => overlay.focus({ preventScroll: true }),
    get selected() { return selected; },
    get picked() { return [...picked]; },
  };
}
