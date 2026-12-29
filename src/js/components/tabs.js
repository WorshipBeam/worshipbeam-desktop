import { el } from './form.js';
import { icon } from '../icons.js';

// A row of tabs (one stop for Tab; Left/Right/Home/End move between them and show that tab).
// With `vertical` they are a column (a sidebar) and Up/Down move between them.
// tabs: [{ id, label, icon? }]. onChange(id) runs when the chosen tab changes. setCount(id, n) adds a small count.
export function createTabs({ label, tabs, value = tabs[0].id, onChange, vertical = false }) {
  const bar = el('div', 'tabs media-tabs');
  bar.setAttribute('role', 'tablist');
  bar.setAttribute('aria-label', label);
  if (vertical) bar.setAttribute('aria-orientation', 'vertical');
  const buttons = new Map();
  let current = value;

  for (const t of tabs) {
    const b = el('button', 'tab');
    b.type = 'button';
    b.setAttribute('role', 'tab');
    if (t.icon) b.append(icon(t.icon, 15));
    b.append(el('span', '', t.label), el('span', 'tab-count'));
    b.addEventListener('click', () => choose(t.id));
    buttons.set(t.id, b);
    bar.append(b);
  }

  function paint() {
    for (const [id, b] of buttons) {
      b.setAttribute('aria-selected', String(id === current));
      b.tabIndex = id === current ? 0 : -1;
    }
  }

  function choose(id, { focus = false, notify = true } = {}) {
    if (!buttons.has(id)) return;
    const changed = id !== current;
    current = id;
    paint();
    if (focus) buttons.get(id).focus();
    if (changed && notify) onChange(id);
  }

  bar.addEventListener('keydown', (e) => {
    const ids = tabs.map((t) => t.id);
    const at = ids.indexOf(current);
    const [forward, back] = vertical ? ['ArrowDown', 'ArrowUp'] : ['ArrowRight', 'ArrowLeft'];
    const next = { [forward]: ids[(at + 1) % ids.length], [back]: ids[(at + ids.length - 1) % ids.length], Home: ids[0], End: ids[ids.length - 1] }[e.key];
    if (!next) return;
    e.preventDefault();
    choose(next, { focus: true });
  });

  paint();
  return {
    el: bar,
    get value() { return current; },
    select: (id, options) => choose(id, options),
    setCount(id, n) { buttons.get(id).querySelector('.tab-count').textContent = n ? String(n) : ''; },
  };
}
