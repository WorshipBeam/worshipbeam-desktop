import { createSelect } from './select.js';
import { el } from './form.js';
import { loadSystemFonts } from '../fonts.js';

// A font choice: the bundled default font, then the fonts installed on this computer (only those that can draw
// `script`, when one is given). A font that is set but not installed is kept in the list and flagged, so a theme from
// another computer shows what it asked for.
//   inherit: adds "Same as theme" (value ''), for an override.
export function createFontSelect({ label, script = null, inherit = false, onChange }) {
  const wrap = el('div', 'font-select');
  const select = createSelect({ label, searchable: true, onChange: (v) => { value = v; flag(); onChange(v); } });
  const note = el('div', 'form-hint');
  note.hidden = true;
  wrap.append(select.el, note);

  let value = '';
  let fonts = null; // null until the scan has finished
  const bundled = [{ value: 'sans', label: 'Default' }];

  function flag() {
    const missing = fonts && value && value !== 'sans' && value !== 'serif' && !fonts.some((f) => f.name === value);
    // The installed fonts are still being read when the app has only just started; the list fills in by itself.
    note.hidden = !missing && !!fonts;
    note.textContent = !fonts ? 'Loading the fonts installed on this computer…' : missing ? `"${value}" is not installed on this computer, so the bundled font is used instead.` : '';
  }

  function fill() {
    const list = (fonts ?? []).filter((f) => !script || f.scripts.includes(script)).map((f) => ({ value: f.name, label: f.name }));
    const options = [...(inherit ? [{ value: '', label: 'Same as theme' }] : []), ...bundled, ...list];
    // A chosen font that is not in the list (not installed, or not for this script) still has to show.
    if (value && !options.some((o) => o.value === value)) {
      const installed = fonts?.some((f) => f.name === value);
      options.push({ value, label: !fonts ? value : installed ? `${value} (may lack this language)` : `${value} (not installed)` });
    }
    select.setOptions(options);
    select.setValue(value);
    flag();
  }

  fill();
  loadSystemFonts().then((list) => { fonts = list; fill(); });

  return {
    el: wrap,
    setValue(v) { value = v === 'serif' ? 'sans' : (v ?? ''); fill(); },
  };
}
