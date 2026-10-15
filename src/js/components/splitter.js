import { getPref, setPref } from '../prefs.js';
// Splitter that resizes one CSS variable. Pointer drag + arrow keys.
//   axis 'x': a vertical bar between side-by-side panes (resizes width)
//   axis 'y': a horizontal bar between stacked areas (resizes the height of the area above it)
// `max` may be a function (for limits that depend on the window size).
// `measure` returns the current size of the area being resized (default: the previous sibling).
export function initSplitter(handle, { container, variable, min, max, storageKey, measure = null, axis = 'x', invert = false }) {
  const vertical = axis === 'y';
  const apply = (px) => {
    const top = typeof max === 'function' ? max() : max;
    const v = Math.max(min, Math.min(top, Math.round(px)));
    container.style.setProperty(variable, `${v}px`);
    return v;
  };
  // The variable may be unset (CSS fallback), so measure the area itself.
  const read = () => {
    if (measure) return measure();
    // invert: the bar resizes the pane after it (dragging left makes that pane wider)
    const r = (invert ? handle.nextElementSibling : handle.previousElementSibling).getBoundingClientRect();
    return vertical ? r.height : r.width;
  };
  const save = (v) => setPref(storageKey, v);

  const saved = Number(getPref(storageKey));
  if (saved) apply(saved);

  handle.setAttribute('role', 'separator');
  handle.setAttribute('aria-orientation', vertical ? 'horizontal' : 'vertical');
  handle.tabIndex = 0;

  const coord = (e) => (vertical ? e.clientY : e.clientX);
  let start = 0, startSize = 0;
  handle.addEventListener('pointerdown', (e) => {
    handle.setPointerCapture(e.pointerId);
    handle.classList.add('dragging');
    start = coord(e);
    startSize = read();
  });
  handle.addEventListener('pointermove', (e) => {
    if (handle.hasPointerCapture(e.pointerId)) apply(startSize + (invert ? -1 : 1) * (coord(e) - start));
  });
  const end = (e) => {
    if (!handle.hasPointerCapture(e.pointerId)) return;
    handle.releasePointerCapture(e.pointerId);
    handle.classList.remove('dragging');
    save(read());
  };
  handle.addEventListener('pointerup', end);
  handle.addEventListener('pointercancel', end);
  handle.addEventListener('keydown', (e) => {
    const step = e.shiftKey ? 48 : 16;
    const shrink = (vertical ? 'ArrowUp' : 'ArrowLeft');
    const grow = (vertical ? 'ArrowDown' : 'ArrowRight');
    const sign = invert ? -1 : 1;
    if (e.key === shrink) save(apply(read() - sign * step));
    else if (e.key === grow) save(apply(read() + sign * step));
    else return;
    e.preventDefault();
  });
}
