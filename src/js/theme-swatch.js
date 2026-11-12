import { el } from './components/form.js';
import { thumbUrl } from './media.js';

// A small picture of a theme (or of the first slide of a design): its own background, a color, a gradient or a picture,
// with "Aa" in its text color. A theme that leaves the background to the item shows a dashed frame. `row` is an entry of the
// theme list ({ theme }) or of the design list ({ slides }).
export function themeSwatch(row, store, { design = false } = {}) {
  const look = design ? row.slides?.[0] : row.theme;
  const b = look?.background;
  const box = el('span', 'theme-swatch');
  if (!b || b.mode === 'inherit') box.classList.add('plain');
  else if (b.mode === 'color') box.style.background = b.color;
  else if (b.mode === 'gradient') box.style.background = `linear-gradient(${b.angle}deg, ${b.color}, ${b.color2})`;
  else {
    const m = store.get().media[b.media_id];
    const url = m ? thumbUrl(m) : '';
    box.style.background = url ? `center / cover url("${url}")` : '#000';
  }
  const text = el('span', 'theme-swatch-text', 'Aa');
  text.style.color = look?.color ?? '#ffffff';
  box.append(text);
  return box;
}
