export const FG_PRESETS = [['#ffffff', 'White'], ['#ffe066', 'Yellow'], ['#d0d0d0', 'Light gray'], ['#111111', 'Near black'], ['#000000', 'Black']];
export const BG_PRESETS = [['#000000', 'Black'], ['#0b1d3a', 'Navy'], ['#0f2a1a', 'Forest'], ['#ffffff', 'White'], ['#00b140', 'Chroma green'], ['#0047bb', 'Chroma blue']];

import { openColorPicker } from './color-picker.js';

// Color picker made of preset swatches and a button that opens the full picker, which has the hex field (no native color input).
export function colorControl(presets, label, get, set, { alpha = false } = {}) {
  const wrap = document.createElement('div');
  wrap.className = 'color-control';
  const swatches = presets.map(([hex, name]) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'swatch';
    b.title = name;
    b.setAttribute('aria-label', `${label}: ${name}`);
    b.style.background = hex;
    b.addEventListener('click', () => set(hex));
    return [hex, b];
  });
  const custom = document.createElement('button');
  custom.type = 'button';
  custom.className = 'swatch swatch-custom';
  custom.title = 'Pick any color';
  custom.setAttribute('aria-label', `${label}: pick any color`);
  custom.setAttribute('aria-haspopup', 'dialog');
  custom.addEventListener('click', () => openColorPicker(custom, get(), label, (hex) => set(hex), { alpha }));
  wrap.append(...swatches.map(([, b]) => b), custom);
  return {
    el: wrap,
    sync() {
      const v = get();
      for (const [hex, b] of swatches) b.setAttribute('aria-pressed', String(hex === v));
      // A color that is not a preset shows on the picker button itself, so the current color is always visible.
      const own = /^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(v ?? '') && !swatches.some(([hex]) => hex === v);
      // The picker button keeps its rainbow ring, so it never looks like a preset; its middle shows the chosen color.
      custom.classList.toggle('has-color', own);
      if (own) custom.style.setProperty('--own', v); else custom.style.removeProperty('--own');
      custom.setAttribute('aria-pressed', String(own));
      custom.title = own ? `${v}: pick any color` : 'Pick any color';
    },
  };
}
