import { openModal } from './components/modal.js';
import { el } from './components/form.js';

// The colors of a run-sheet section: the name stored with it and the theme color it is drawn in (the same shades as the
// slide labels, so they suit both the light and the dark look).
export const SECTION_COLORS = [
  ['blue', 'Blue', '--tag-verse'],
  ['orange', 'Orange', '--tag-chorus'],
  ['purple', 'Purple', '--tag-prechorus'],
  ['green', 'Green', '--tag-bridge'],
  ['pink', 'Pink', '--tag-tag'],
  ['teal', 'Teal', '--tag-ends'],
  ['gray', 'Gray', '--tag-custom'],
];

// The CSS value for a stored color name, or null for the plain look.
export const sectionColorVar = (name) => {
  const hit = SECTION_COLORS.find(([key]) => key === name);
  return hit ? `var(${hit[2]})` : null;
};

// Choosing a color applies it at once. `current` is the stored name (or null).
export function openSectionColorDialog({ current, onPick }) {
  let close = () => {};
  const choose = (name) => { close(); onPick(name); };
  const choices = el('div', 'color-choices');
  for (const [name, label] of [['', 'No color'], ...SECTION_COLORS.map(([n, l]) => [n, l])]) {
    const b = el('button', 'swatch');
    b.type = 'button';
    b.title = label;
    b.setAttribute('aria-label', label);
    b.setAttribute('aria-pressed', String((current ?? '') === name));
    if (name) b.style.backgroundColor = sectionColorVar(name);
    else b.classList.add('swatch-none');
    b.addEventListener('click', () => choose(name || null));
    choices.append(b);
  }
  close = openModal({
    title: 'Section color',
    build(body) {
      body.append(choices);
      choices.querySelector('[aria-pressed="true"]')?.focus();
    },
    actions: [{ label: 'Cancel', onClick: (c) => c() }],
  });
}
