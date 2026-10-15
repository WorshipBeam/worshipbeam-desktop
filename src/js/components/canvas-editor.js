// Interactive editing canvas, drawn as an overlay on top of a preview of the screen (like a slide editor):
// click to select, drag to move, drag the handles to resize, snap to guides, arrow keys to nudge.
// It only edits rectangles. The caller owns the data and draws the real preview underneath, so the editor can
// be used for themes now and for custom slides later.
//
// Coordinates are percentages of the screen (0-100), so they do not depend on the preview size.
//   getItems(): [{ id, label, x, y, w, h }], bottom to top
//   onChange(id, rect): called while dragging or nudging, for a live preview
//   onCommit(): called when an interaction ends (save, add an undo step)
//   onSelect(id | null), onDelete(id), onDuplicate(id), onUndo(), onRedo()

const MIN = 1.5;            // smallest width or height, in percent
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
  let selected = null;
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
      const isSel = item.id === selected;
      node.classList.toggle('selected', isSel);
      if (isSel && !node.querySelector('.canvas-handle')) placeHandles(node);
      if (!isSel) node.querySelectorAll('.canvas-handle').forEach((h) => h.remove());
      overlay.insertBefore(node, guides); // keeps the stacking order of the items
      seen.add(item.id);
    }
    for (const [id, node] of nodes) {
      if (!seen.has(id)) { node.remove(); nodes.delete(id); }
    }
    if (selected && !seen.has(selected)) selected = null;
  }

  function select(id, notify = true) {
    if (id === selected) return;
    selected = id;
    refresh();
    if (notify) onSelect(id);
  }

  // ----- snapping -----
  function lines(excludeId) {
    const xs = [0, 5, 50, 95, 100];
    const ys = [0, 5, 50, 95, 100];
    for (const i of getItems()) {
      if (i.id === excludeId) continue;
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
    if (!node) { select(null); return; }
    const id = node.dataset.id;
    select(id);
    const item = byId(id);
    if (!item) return;
    overlay.setPointerCapture(e.pointerId);
    drag = {
      mode: handle ? 'resize' : 'move',
      dir: handle?.dataset.dir,
      id,
      startX: e.clientX,
      startY: e.clientY,
      rect: { x: item.x, y: item.y, w: item.w, h: item.h },
      moved: false,
    };
    e.preventDefault();
  });

  overlay.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const bounds = overlay.getBoundingClientRect();
    const dx = ((e.clientX - drag.startX) / bounds.width) * 100;
    const dy = ((e.clientY - drag.startY) / bounds.height) * 100;
    if (!drag.moved && Math.abs(e.clientX - drag.startX) + Math.abs(e.clientY - drag.startY) < 3) return; // a click, not a drag
    drag.moved = true;
    const r = drag.rect;
    const { xs, ys } = lines(drag.id);
    const thX = (SNAP_PX / bounds.width) * 100;
    const thY = (SNAP_PX / bounds.height) * 100;
    const snapping = !e.altKey; // hold Alt to move freely
    let next;
    let gx = [];
    let gy = [];

    if (drag.mode === 'move') {
      let x = clamp(r.x + dx, 0, 100 - r.w);
      let y = clamp(r.y + dy, 0, 100 - r.h);
      if (snapping) {
        const sx = snapAxis([x, x + r.w / 2, x + r.w], xs, thX);
        const sy = snapAxis([y, y + r.h / 2, y + r.h], ys, thY);
        if (sx) { x = clamp(x + sx.d, 0, 100 - r.w); gx = [sx.at]; }
        if (sy) { y = clamp(y + sy.d, 0, 100 - r.h); gy = [sy.at]; }
      }
      next = { x, y, w: r.w, h: r.h };
    } else {
      let left = r.x;
      let top = r.y;
      let right = r.x + r.w;
      let bottom = r.y + r.h;
      const dir = drag.dir;
      if (dir.includes('w')) left = clamp(left + dx, 0, right - MIN);
      if (dir.includes('e')) right = clamp(right + dx, left + MIN, 100);
      if (dir.includes('n')) top = clamp(top + dy, 0, bottom - MIN);
      if (dir.includes('s')) bottom = clamp(bottom + dy, top + MIN, 100);
      if (snapping) {
        if (dir.includes('w')) { const s = snapAxis([left], xs, thX); if (s) { left = clamp(left + s.d, 0, right - MIN); gx = [s.at]; } }
        if (dir.includes('e')) { const s = snapAxis([right], xs, thX); if (s) { right = clamp(right + s.d, left + MIN, 100); gx = [s.at]; } }
        if (dir.includes('n')) { const s = snapAxis([top], ys, thY); if (s) { top = clamp(top + s.d, 0, bottom - MIN); gy = [s.at]; } }
        if (dir.includes('s')) { const s = snapAxis([bottom], ys, thY); if (s) { bottom = clamp(bottom + s.d, top + MIN, 100); gy = [s.at]; } }
      }
      // Shift on a corner keeps the shape.
      if (e.shiftKey && dir.length === 2) {
        const ratio = r.w / r.h;
        const w = right - left;
        const h = w / ratio;
        if (dir.includes('n')) top = clamp(bottom - h, 0, bottom - MIN);
        else bottom = clamp(top + h, top + MIN, 100);
      }
      next = { x: left, y: top, w: right - left, h: bottom - top };
    }
    drawGuides(gx, gy);
    onChange(drag.id, { x: round(next.x), y: round(next.y), w: round(next.w), h: round(next.h) });
    refresh();
  });

  const endDrag = () => {
    if (!drag) return;
    const moved = drag.moved;
    drag = null;
    guides.replaceChildren();
    if (moved) onCommit();
  };
  overlay.addEventListener('pointerup', endDrag);
  overlay.addEventListener('pointercancel', endDrag);

  // ----- keyboard -----
  overlay.addEventListener('keydown', (e) => {
    const mod = e.metaKey || e.ctrlKey;
    if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); (e.shiftKey ? onRedo : onUndo)(); return; }
    if (mod && e.key.toLowerCase() === 'y') { e.preventDefault(); onRedo(); return; }
    if (mod && e.key.toLowerCase() === 'd') { e.preventDefault(); if (selected) onDuplicate(selected); return; }
    if (e.key === 'Escape') { if (selected) { e.stopPropagation(); select(null); } return; }
    if (!selected) return;
    if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); onDelete(selected); return; }
    const step = e.shiftKey ? 2 : 0.25;
    const move = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
    if (!move) return;
    e.preventDefault();
    const item = byId(selected);
    if (!item) return;
    onChange(selected, {
      x: round(clamp(item.x + move[0], 0, 100 - item.w)),
      y: round(clamp(item.y + move[1], 0, 100 - item.h)),
      w: item.w,
      h: item.h,
    });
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
    focus: () => overlay.focus({ preventScroll: true }),
    get selected() { return selected; },
  };
}
