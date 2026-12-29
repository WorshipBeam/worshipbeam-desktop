import { createSelect } from './components/select.js';
import { createHelp } from './components/help.js';
import { el, input, toggle } from './components/form.js';
import { BG_CHANGES } from './display.js';

const ENDS = [
  { value: 'stop', label: 'Stop on the last one' },
  { value: 'loop', label: 'Start again from the first' },
  { value: 'random', label: 'Again, in a random order' },
];

// What a section can do besides grouping its items, shown where its slides would be (a section has none), under headings.
// Every change is saved at once. `onChange(patch)` is called with the settings that changed; it saves them.
export function createSectionPanel({ onChange }) {
  const root = el('div', 'section-panel');
  root.hidden = true;
  let section = {};

  const row = (label, control, help) => {
    const r = el('div', 'setting-row');
    const l = el('span', 'setting-label', label);
    if (help) l.append(createHelp(help));
    r.append(l, control);
    return r;
  };

  // A heading with its settings under it.
  // A number field with its unit after it.
  const withUnit = (field, unit) => {
    const box = el('div', 'input-unit');
    box.append(field, el('span', 'hint', unit));
    return box;
  };

  const group = (title, build) => {
    const wrap = el('div', 'section-group');
    const body = el('div', 'section-group-body');
    build(body);
    wrap.append(el('div', 'form-section', title), body);
    return wrap;
  };

  function show(it) {
    section = it.section ?? {};
    root.replaceChildren();
    const save = (patch) => { section = { ...section, ...patch }; onChange(patch); };

    root.append(group('Play the items by themselves', (body) => {
      const secondsRow = () => {
        const seconds = input('section-seconds', String(section.seconds ?? 8));
        seconds.type = 'number';
        seconds.min = '1';
        seconds.max = '3600';
        seconds.step = '1';
        seconds.addEventListener('change', () => {
          const n = Math.round(Number(seconds.value));
          if (Number.isFinite(n) && n >= 1 && n <= 3600) save({ seconds: n });
          else seconds.value = String(section.seconds ?? 8);
        });
        return row('Time per slide', withUnit(seconds, 'seconds'), 'How long a picture, a lyric slide, a live video or any other slide stays. Videos and audio play to their end.');
      };
      const endSelect = createSelect({ label: 'When it reaches the last one', onChange: (v) => save({ end: v }) });
      endSelect.setOptions(ENDS);
      endSelect.setValue(section.end ?? 'stop');
      const more = el('div', 'section-more');
      more.append(secondsRow(), row('At the end', endSelect.el, 'Stop on the last item, start again from the first, or start again with the items in a new random order.'));
      more.hidden = !section.auto;
      const sw = toggle('Play the items one after another', !!section.auto, (v) => { more.hidden = !v; save({ auto: v }); });
      body.append(row('Auto-play', sw, 'Puts a Play button on the section. It plays the items under it one after another.'), more);
    }));

    root.append(group('Background change effect', (body) => {
      const fx = createSelect({ label: 'Background change', onChange: (v) => { speedRow.hidden = !v; save({ bgfx: v || null, ...(v ? {} : { bgfx_ms: null }) }); } });
      fx.setOptions([{ value: '', label: 'Same as the default' }, ...BG_CHANGES.map(([value, label]) => ({ value, label }))]);
      fx.setValue(section.bgfx ?? '');
      const speed = input('section-fx-ms', section.bgfx_ms == null ? '' : String(section.bgfx_ms));
      speed.type = 'number';
      speed.min = '0';
      speed.max = '5000';
      speed.step = '50';
      speed.placeholder = 'Default';
      speed.addEventListener('change', () => {
        const text = speed.value.trim();
        const n = Math.round(Number(text));
        if (text === '') save({ bgfx_ms: null });
        else if (Number.isFinite(n) && n >= 0 && n <= 5000) save({ bgfx_ms: n });
        else speed.value = section.bgfx_ms == null ? '' : String(section.bgfx_ms);
      });
      const speedRow = row('Speed', withUnit(speed, 'milliseconds'), 'How long the change lasts, from 0 to 5000 milliseconds. Empty uses the default speed.');
      speedRow.hidden = !section.bgfx;
      body.append(row('Effect', fx.el, 'How the background changes while an item of this section goes live. It replaces the setting in Settings > General for this section. The background itself is chosen in the display settings on the right.'), speedRow);
    }));
  }

  return { el: root, show };
}
