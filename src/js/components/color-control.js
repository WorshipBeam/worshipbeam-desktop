export const FG_PRESETS = [['#ffffff', 'White'], ['#ffe066', 'Yellow'], ['#d0d0d0', 'Light grey'], ['#111111', 'Near black'], ['#000000', 'Black']];
export const BG_PRESETS = [['#000000', 'Black'], ['#0b1d3a', 'Navy'], ['#0f2a1a', 'Forest'], ['#ffffff', 'White'], ['#00b140', 'Chroma green'], ['#0047bb', 'Chroma blue']];

// Colour picker made of preset swatches plus a hex field (no native colour input).
export function colorControl(presets, label, get, set) {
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
  const hexInput = document.createElement('input');
  hexInput.className = 'input hex';
  hexInput.maxLength = 7;
  hexInput.spellcheck = false;
  hexInput.setAttribute('aria-label', `${label} hex value`);
  hexInput.addEventListener('input', () => {
    const ok = /^#[0-9a-f]{6}$/i.test(hexInput.value);
    hexInput.classList.toggle('invalid', !ok);
    if (ok) set(hexInput.value.toLowerCase());
  });
  wrap.append(...swatches.map(([, b]) => b), hexInput);
  return {
    el: wrap,
    sync() {
      const v = get();
      for (const [hex, b] of swatches) b.setAttribute('aria-pressed', String(hex === v));
      if (document.activeElement !== hexInput) { hexInput.value = v; hexInput.classList.remove('invalid'); }
    },
  };
}
