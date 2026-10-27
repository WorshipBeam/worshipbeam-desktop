import { on } from '../shortcuts.js';
import { placePopup } from './popup.js';

// A color picker popup: a saturation/brightness square, a hue slider and a hex field. Built from plain elements
// (no native color input). Dragging changes the preview only; the color is set when the mouse is released, when a
// key is pressed, or when a valid hex is typed, so one change makes one entry in an undo history.
// With `alpha`, a fourth slider sets the color's opacity and the value becomes '#rrggbbaa' (plain '#rrggbb' while opaque).

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

function hexToHsv(hex) {
  const n = parseInt(hex.slice(1, 7), 16); // the opacity digits, if any, are not part of the color
  const r = ((n >> 16) & 255) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255;
  const max = Math.max(r, g, b), d = max - Math.min(r, g, b);
  let h = 0;
  if (d) h = max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return { h: h * 60, s: max ? d / max : 0, v: max };
}

function hsvToHex({ h, s, v }) {
  const f = (n) => {
    const k = (n + h / 60) % 6;
    return Math.round((v - v * s * Math.max(0, Math.min(k, 4 - k, 1))) * 255);
  };
  return `#${[f(5), f(3), f(1)].map((x) => x.toString(16).padStart(2, '0')).join('')}`;
}

const alphaOf = (hex) => (/^#[0-9a-f]{8}$/i.test(hex ?? '') ? parseInt(hex.slice(7), 16) / 255 : 1);

let openPicker = null; // only one picker is open at a time

// Opens the picker below `anchor`. `color` is the current '#rrggbb' (or '#rrggbbaa'); `onPick(hex)` is called with each chosen color.
export function openColorPicker(anchor, color, label, onPick, { alpha = false } = {}) {
  openPicker?.close();
  const valid = alpha ? /^#[0-9a-f]{6}([0-9a-f]{2})?$/i : /^#[0-9a-f]{6}$/i;
  const hsv = valid.test(color ?? '') ? hexToHsv(color) : { h: 0, s: 0, v: 0 };
  let opacity = alpha ? alphaOf(color) : 1;

  const popup = document.createElement('div');
  popup.className = 'color-picker';
  popup.setAttribute('role', 'dialog');
  popup.setAttribute('aria-label', `${label} picker`);

  const area = document.createElement('div');
  area.className = 'cp-area';
  area.tabIndex = 0;
  area.setAttribute('role', 'slider');
  area.setAttribute('aria-label', 'Saturation and brightness');
  const areaThumb = document.createElement('div');
  areaThumb.className = 'cp-thumb';
  area.append(areaThumb);

  const hue = document.createElement('div');
  hue.className = 'cp-hue';
  hue.tabIndex = 0;
  hue.setAttribute('role', 'slider');
  hue.setAttribute('aria-label', 'Hue');
  hue.setAttribute('aria-valuemin', '0');
  hue.setAttribute('aria-valuemax', '359');
  const hueThumb = document.createElement('div');
  hueThumb.className = 'cp-thumb';
  hue.append(hueThumb);

  const fade = document.createElement('div'); // opacity, over a checkerboard so a see-through color can be seen
  fade.className = 'cp-alpha';
  fade.tabIndex = 0;
  fade.setAttribute('role', 'slider');
  fade.setAttribute('aria-label', 'Opacity');
  fade.setAttribute('aria-valuemin', '0');
  fade.setAttribute('aria-valuemax', '100');
  const fadeBar = document.createElement('div');
  fadeBar.className = 'cp-alpha-bar';
  const fadeThumb = document.createElement('div');
  fadeThumb.className = 'cp-thumb';
  fade.append(fadeBar, fadeThumb);

  const row = document.createElement('div');
  row.className = 'cp-row';
  const preview = document.createElement('div');
  preview.className = 'cp-preview';
  const hex = document.createElement('input');
  hex.className = 'input hex';
  hex.maxLength = alpha ? 9 : 7;
  hex.spellcheck = false;
  hex.setAttribute('aria-label', `${label} hex value`);
  row.append(preview, hex);
  popup.append(area, hue);
  if (alpha) popup.append(fade);
  popup.append(row);

  const current = () => {
    const base = hsvToHex(hsv);
    return alpha && opacity < 1 ? base + Math.round(opacity * 255).toString(16).padStart(2, '0') : base;
  };
  function draw() {
    const c = current();
    area.style.backgroundColor = hsvToHex({ h: hsv.h, s: 1, v: 1 });
    areaThumb.style.left = `${hsv.s * 100}%`;
    areaThumb.style.top = `${(1 - hsv.v) * 100}%`;
    areaThumb.style.background = c;
    hueThumb.style.left = `${(hsv.h / 360) * 100}%`;
    hueThumb.style.background = hsvToHex({ h: hsv.h, s: 1, v: 1 });
    preview.style.setProperty('--color', c);
    if (alpha) {
      const solid = hsvToHex(hsv);
      fadeBar.style.background = `linear-gradient(to right, transparent, ${solid})`;
      fadeThumb.style.left = `${opacity * 100}%`;
      fadeThumb.style.background = c;
      fade.setAttribute('aria-valuenow', String(Math.round(opacity * 100)));
    }
    area.setAttribute('aria-valuetext', `Saturation ${Math.round(hsv.s * 100)}%, brightness ${Math.round(hsv.v * 100)}%`);
    hue.setAttribute('aria-valuenow', String(Math.round(hsv.h)));
    if (document.activeElement !== hex) { hex.value = c; hex.classList.remove('invalid'); }
  }
  let dirty = false; // a drag changed the preview and the color has not been passed on yet
  const commit = () => { dirty = false; onPick(current()); };

  // Drag on a track: `move` turns the pointer's place (0..1 across, 0..1 down) into a change.
  function drag(track, move) {
    const at = (e) => {
      const r = track.getBoundingClientRect();
      move(clamp((e.clientX - r.left) / r.width, 0, 1), clamp((e.clientY - r.top) / r.height, 0, 1));
      dirty = true;
      draw();
    };
    track.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      track.setPointerCapture(e.pointerId);
      track.focus();
      at(e);
      e.preventDefault();
    });
    track.addEventListener('pointermove', (e) => { if (track.hasPointerCapture(e.pointerId)) at(e); });
    track.addEventListener('pointerup', (e) => { if (track.hasPointerCapture(e.pointerId)) track.releasePointerCapture(e.pointerId); });
    // Release, cancel and a lost window all end the capture: the color picked so far is the one to keep.
    track.addEventListener('lostpointercapture', () => { if (dirty) commit(); });
  }
  drag(area, (x, y) => { hsv.s = x; hsv.v = 1 - y; });
  drag(hue, (x) => { hsv.h = x * 359; });
  if (alpha) drag(fade, (x) => { opacity = Math.round(x * 100) / 100; });

  // Arrow keys: 1 step, Shift for 10.
  area.addEventListener('keydown', (e) => {
    const step = e.shiftKey ? 0.1 : 0.01;
    const d = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] }[e.key];
    if (!d) return;
    hsv.s = clamp(hsv.s + d[0], 0, 1);
    hsv.v = clamp(hsv.v + d[1], 0, 1);
    draw();
    commit();
    e.preventDefault();
  });
  hue.addEventListener('keydown', (e) => {
    const step = e.shiftKey ? 10 : 1;
    const d = { ArrowLeft: -step, ArrowDown: -step, ArrowRight: step, ArrowUp: step }[e.key];
    if (!d) return;
    hsv.h = clamp(hsv.h + d, 0, 359);
    draw();
    commit();
    e.preventDefault();
  });
  fade.addEventListener('keydown', (e) => {
    const step = e.shiftKey ? 0.1 : 0.01;
    const d = { ArrowLeft: -step, ArrowDown: -step, ArrowRight: step, ArrowUp: step }[e.key];
    if (!d) return;
    opacity = Math.round(clamp(opacity + d, 0, 1) * 100) / 100;
    draw();
    commit();
    e.preventDefault();
  });
  hex.addEventListener('input', () => {
    const v = hex.value.startsWith('#') ? hex.value : `#${hex.value}`;
    const ok = valid.test(v);
    hex.classList.toggle('invalid', !ok);
    if (!ok) return;
    Object.assign(hsv, hexToHsv(v));
    if (alpha) opacity = alphaOf(v);
    draw();
    onPick(v.toLowerCase());
  });
  hex.addEventListener('blur', draw); // an unfinished or invalid entry goes back to the chosen color

  let offEscape = () => {};
  const outside = (e) => { if (!popup.contains(e.target) && !anchor.contains(e.target)) close(); };
  const gone = new MutationObserver(() => { if (!anchor.isConnected) close(); }); // the panel that opened it was rebuilt
  function close() {
    if (openPicker?.popup !== popup) return;
    if (dirty) commit();
    openPicker = null;
    gone.disconnect();
    offEscape();
    document.removeEventListener('pointerdown', outside, true);
    popup.remove();
    if (anchor.isConnected) anchor.focus(); // never leave focus on the removed popup
  }
  popup.addEventListener('focusout', (e) => { if (e.relatedTarget && !popup.contains(e.relatedTarget)) close(); }); // Tab leaves the popup: it closes, so focus never gets past it into the page behind
  offEscape = on('escape', () => { close(); return true; });
  document.addEventListener('pointerdown', outside, true);
  gone.observe(document.body, { childList: true, subtree: true });

  document.body.append(popup);
  draw();
  placePopup(popup, anchor);
  area.focus();
  openPicker = { popup, close };
  return openPicker;
}

// Closes the open picker if there is one (e.g. when the panel that opened it is rebuilt).
export const closeColorPicker = () => openPicker?.close();
