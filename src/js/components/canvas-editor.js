// Interactive editing canvas, drawn as an overlay on top of a preview of the screen (like a slide editor):
// click to select, Shift or Ctrl/Cmd+click to add more, drag on empty space to select an area, drag to move,
// drag the handles to resize one item, snap to guides, arrow keys to nudge.
// It only edits rectangles. The caller owns the data and draws the real preview underneath, so the editor can
// be used for themes now and for custom slides later.
//
// Coordinates are percentages of the screen (0-100), so they do not depend on the preview size. An item may be
// moved partly or fully off the screen (the output clips it).
//   getItems(): [{ id, label, x, y, w, h }], bottom to top
//   onChange(id, rect): called while dragging or nudging, for a live preview
//   onCommit(): called when an interaction ends (save, add an undo step)
//   onSelect(ids, primaryId | null), onDelete(id), onDuplicate(id), onCopy(id), onPaste(), onUndo(), onRedo()
//   (onDelete and onDuplicate get the main selected id; the caller acts on the whole selection)

const MIN = 1.5;            // smallest width or height, in percent
const FAR = 100;            // an item can be moved off the screen entirely, as far as this many percent past an edge
const SNAP_PX = 6;          // how close (in screen pixels) an edge must be to snap
const HANDLES = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w', 'rot']; // 'rot' turns the item
const round = (n) => Math.round(n * 100) / 100;
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));

export function createCanvasEditor({ box, getItems, onChange, onCommit, onSelect, onDelete, onDuplicate, onCopy = () => {}, onPaste = () => {}, onUndo, onRedo, onEditText = null }) {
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
  const hoverMark = document.createElement('div');
  hoverMark.className = 'canvas-mark';
  hoverMark.hidden = true;
  overlay.append(hoverMark);
  const marks = []; // outlines of layers that are inside a group (they have no box of their own to select)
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
    overlay.classList.toggle('has-selection', picked.size > 0); // with nothing selected the outlines hide, so the preview is clear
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
      node.style.transform = item.r ? `rotate(${item.r}deg)` : ''; // the box turns with the layer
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

  // Outlines one area (or none) while the pointer is over its row in the layers list.
  function setHover(r) {
    hoverMark.hidden = !r;
    if (r) Object.assign(hoverMark.style, { left: `${r.x}%`, top: `${r.y}%`, width: `${r.w}%`, height: `${r.h}%` });
  }

  // Outlines areas of the screen, given as { x, y, w, h } in percent. Only a highlight: it cannot be clicked.
  function setMarks(rects) {
    while (marks.length < rects.length) {
      const m = document.createElement('div');
      m.className = 'canvas-mark';
      overlay.append(m);
      marks.push(m);
    }
    marks.forEach((m, i) => {
      const r = rects[i];
      m.hidden = !r;
      if (r) Object.assign(m.style, { left: `${r.x}%`, top: `${r.y}%`, width: `${r.w}%`, height: `${r.h}%` });
    });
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
    if (e.button !== 0 || e.target.closest('.canvas-text-edit')) return; // the text editor takes its own clicks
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
    const starts = new Map(ids.map((i) => [i, byId(i)]).filter(([, it]) => it).map(([i, it]) => [i, { x: it.x, y: it.y, w: it.w, h: it.h, r: it.r ?? 0 }]));
    if (!starts.size) return;
    overlay.setPointerCapture(e.pointerId);
    drag = {
      mode: handle && starts.size === 1 ? (handle.dataset.dir === 'rot' ? 'rotate' : 'resize') : 'move',
      dir: handle?.dataset.dir,
      id,
      starts,
      startX: e.clientX,
      startY: e.clientY,
      rect: starts.get(id) ?? [...starts.values()][0],
      moved: false,
    };
    if (drag.mode === 'rotate') {
      const box = node.getBoundingClientRect(); // a turned box is as large as its corners, and has the same center
      drag.center = { x: box.left + box.width / 2, y: box.top + box.height / 2 };
    }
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
    if (drag.mode === 'rotate') {
      // The handle is above the box, so straight up is 0 degrees. Shift turns in steps of 15.
      let deg = (Math.atan2(e.clientY - drag.center.y, e.clientX - drag.center.x) * 180) / Math.PI + 90;
      if (e.shiftKey) deg = Math.round(deg / 15) * 15;
      deg = Math.round(deg);
      if (deg > 180) deg -= 360; // the angle from straight up runs from -90 to 270
      onChange(drag.id, { rotation: deg });
      refresh();
      return;
    }
    if (drag.mode === 'resize' && r.r) { resizeTurned(e, bounds); return; }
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
      // Items may leave the screen, but not go further than the saved theme allows.
      const lim = (key, size, d) => clamp(d, Math.max(...all.map((a) => -FAR - a[key])), Math.min(...all.map((a) => FAR - a[key])));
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
      // An edge can go past the screen's edge, as far as the saved theme allows (a layer is at most 100% wide or high).
      const hiL = (right) => Math.min(right - MIN, FAR);
      const hiT = (bottom) => Math.min(bottom - MIN, FAR);
      const minX = () => Math.max(-FAR, right - 100), maxX = () => left + 100;
      const minY = () => Math.max(-FAR, bottom - 100), maxY = () => top + 100;
      if (dir.includes('w')) left = clamp(left + dx, minX(), hiL(right));
      if (dir.includes('e')) right = clamp(right + dx, left + MIN, maxX());
      if (dir.includes('n')) top = clamp(top + dy, minY(), hiT(bottom));
      if (dir.includes('s')) bottom = clamp(bottom + dy, top + MIN, maxY());
      if (snapping) {
        if (dir.includes('w')) { const s = snapAxis([left], xs, thX); if (s) { left = clamp(left + s.d, minX(), hiL(right)); gx = [s.at]; } }
        if (dir.includes('e')) { const s = snapAxis([right], xs, thX); if (s) { right = clamp(right + s.d, left + MIN, maxX()); gx = [s.at]; } }
        if (dir.includes('n')) { const s = snapAxis([top], ys, thY); if (s) { top = clamp(top + s.d, minY(), hiT(bottom)); gy = [s.at]; } }
        if (dir.includes('s')) { const s = snapAxis([bottom], ys, thY); if (s) { bottom = clamp(bottom + s.d, top + MIN, maxY()); gy = [s.at]; } }
      }
      // Shift on a corner keeps the shape.
      if (e.shiftKey && dir.length === 2) {
        const ratio = r.w / r.h;
        const w = right - left;
        const h = w / ratio;
        if (dir.includes('n')) top = clamp(bottom - h, minY(), hiT(bottom));
        else bottom = clamp(top + h, top + MIN, maxY());
      }
      next = { x: left, y: top, w: right - left, h: bottom - top };
    }
    drawGuides(gx, gy);
    onChange(drag.id, { x: round(next.x), y: round(next.y), w: round(next.w), h: round(next.h) });
    refresh();
  });

  // Resizing a turned item: the pointer's movement is taken along the item's own sides, and the side opposite the
  // handle stays where it is on the screen (the center moves half as far).
  function resizeTurned(e, bounds) {
    const r = drag.rect;
    const W = bounds.width;
    const H = bounds.height;
    const turn = (r.r * Math.PI) / 180;
    const cos = Math.cos(turn);
    const sin = Math.sin(turn);
    const mx = e.clientX - drag.startX;
    const my = e.clientY - drag.startY;
    const lx = mx * cos + my * sin;
    const ly = -mx * sin + my * cos;
    const dir = drag.dir;
    let w = (r.w * W) / 100;
    let h = (r.h * H) / 100;
    const w0 = w;
    const h0 = h;
    if (dir.includes('e')) w += lx;
    if (dir.includes('w')) w -= lx;
    if (dir.includes('s')) h += ly;
    if (dir.includes('n')) h -= ly;
    w = Math.max(w, (MIN * W) / 100);
    h = Math.max(h, (MIN * H) / 100);
    const sx = dir.includes('e') ? (w - w0) / 2 : dir.includes('w') ? -(w - w0) / 2 : 0;
    const sy = dir.includes('s') ? (h - h0) / 2 : dir.includes('n') ? -(h - h0) / 2 : 0;
    const cx = ((r.x + r.w / 2) * W) / 100 + sx * cos - sy * sin;
    const cy = ((r.y + r.h / 2) * H) / 100 + sx * sin + sy * cos;
    const wp = (w / W) * 100;
    const hp = (h / H) * 100;
    const x = clamp((cx / W) * 100 - wp / 2, -FAR, FAR);
    const y = clamp((cy / H) * 100 - hp / 2, -FAR, FAR);
    onChange(drag.id, { x: round(x), y: round(y), w: round(wp), h: round(hp) });
    refresh();
  }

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
    if (e.target.closest('.canvas-text-edit')) return; // typing in the text: Delete and the arrows are the text's
    const mod = e.metaKey || e.ctrlKey;
    if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); (e.shiftKey ? onRedo : onUndo)(); return; }
    if (mod && e.key.toLowerCase() === 'y') { e.preventDefault(); onRedo(); return; }
    if (mod && e.key.toLowerCase() === 'd') { e.preventDefault(); if (selected) onDuplicate(selected); return; }
    if (mod && e.key.toLowerCase() === 'c') { e.preventDefault(); if (selected) onCopy(selected); return; }
    if (mod && e.key.toLowerCase() === 'v') { e.preventDefault(); onPaste(); return; }
    if (mod && e.key.toLowerCase() === 'a') { e.preventDefault(); const ids = getItems().map((i) => i.id); setSelection(ids, selected ?? ids[ids.length - 1] ?? null); return; }
    if (e.key === 'Escape') { if (selected) { e.stopPropagation(); select(null); } return; }
    if (!selected) return;
    if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); onDelete(selected); return; }
    const step = e.shiftKey ? 2 : 0.25;
    const move = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
    if (!move) return;
    e.preventDefault();
    // The whole selection moves together.
    const items = [...picked].map(byId).filter(Boolean);
    if (!items.length) return;
    const dx = clamp(move[0], Math.max(...items.map((i) => -FAR - i.x)), Math.min(...items.map((i) => FAR - i.x)));
    const dy = clamp(move[1], Math.max(...items.map((i) => -FAR - i.y)), Math.min(...items.map((i) => FAR - i.y)));
    for (const item of items) onChange(item.id, { x: round(item.x + dx), y: round(item.y + dy), w: item.w, h: item.h });
    nudged = true;
    refresh();
  });
  // One undo step per run of arrow presses, not one per key press.
  overlay.addEventListener('keyup', (e) => {
    if (nudged && e.key.startsWith('Arrow')) { nudged = false; onCommit(); }
  });

  // Double-click a layer to type its text right on the canvas (the caller says which layers have text).
  overlay.addEventListener('dblclick', (e) => {
    const node = e.target.closest('.canvas-item');
    if (node && !e.target.closest('.canvas-handle, .canvas-text-edit')) onEditText?.(node.dataset.id);
  });

  // Edits a layer's text where it sits, like a slide editor: the text is typed straight into the layer, in the layer's
  // own font, size, color and alignment (`style`, CSS properties from the caller), with no box of its own. Plain text
  // only. onInput(value) follows every key; onDone() runs when it ends (Escape, Cmd/Ctrl+Enter or a click elsewhere).
  function editText(id, { value, style, onInput, onDone }) {
    const node = nodes.get(id);
    if (!node || node.querySelector('.canvas-text-edit')) return;
    const frame = document.createElement('div'); // fills the layer and places the text the way the layer does
    frame.className = 'canvas-text-edit';
    Object.assign(frame.style, { alignItems: style.alignItems, padding: style.padding });
    const field = document.createElement('div');
    field.className = 'canvas-text-input';
    field.contentEditable = 'true';
    field.spellcheck = false;
    field.setAttribute('role', 'textbox');
    field.setAttribute('aria-multiline', 'true');
    field.setAttribute('aria-label', 'Edit the text');
    field.textContent = value;
    for (const k of ['fontFamily', 'fontSize', 'fontWeight', 'color', 'textAlign', 'lineHeight', 'textShadow']) if (style[k] != null) field.style[k] = style[k];
    // (The screen decides line by line; one text box cannot, so a text that mixes joined and other scripts is judged as a whole.)
    // As on the screen: spacing goes only to text without joined scripts (every script when the layer says so), and upper
    // or lower case only to text that has cased letters.
    const looks = (text) => {
      field.style.letterSpacing = style.allScripts || style.canSpace(text) ? style.letterSpacing ?? '' : '';
      field.style.textTransform = /[\p{Lu}\p{Ll}]/u.test(text) ? style.textTransform ?? '' : '';
    };
    looks(value);
    frame.append(field);
    node.append(frame);
    frame.addEventListener('mousedown', (e) => { if (e.target === frame) { e.preventDefault(); field.focus(); } });
    field.addEventListener('paste', (e) => { // plain text, whatever was copied
      e.preventDefault();
      document.execCommand('insertText', false, e.clipboardData.getData('text/plain'));
    });
    field.addEventListener('input', () => { const text = field.innerText.replace(/\n$/, ''); looks(text); onInput(text); });
    field.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' || (e.key === 'Enter' && (e.metaKey || e.ctrlKey))) {
        e.preventDefault();
        e.stopPropagation();
        overlay.focus({ preventScroll: true }); // leaving the text ends the edit
      }
    });
    field.addEventListener('blur', () => {
      if (!frame.isConnected) return;
      frame.remove();
      onDone();
    });
    field.focus();
    const end = document.createRange(); // the caret goes to the end of the text
    end.selectNodeContents(field);
    end.collapse(false);
    getSelection().removeAllRanges();
    getSelection().addRange(end);
  }

  refresh();
  return {
    refresh,
    setMarks,
    setHover,
    editText,
    select,
    setSelection,
    focus: () => overlay.focus({ preventScroll: true }),
    get selected() { return selected; },
    get picked() { return [...picked]; },
  };
}
