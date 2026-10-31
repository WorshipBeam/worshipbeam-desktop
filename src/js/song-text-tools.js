import { el, button } from './components/form.js';

// Helpers for the Text tab of the song editor: label the selected lines as a verse, chorus and so on, or turn them into
// a transliteration, instead of typing `#Chorus` and `~` by hand. The edits are plain functions on the text, so they
// are easy to check; `createTextTools` only wires them to the text box.

const LABELS = [['Verse', 'Verse'], ['Chorus', 'Chorus'], ['Pre-chorus', 'Pre-Chorus'], ['Bridge', 'Bridge'], ['Tag', 'Tag'], ['Intro', 'Intro'], ['Outro', 'Outro'], ['Ending', 'Ending']];

const isBlank = (l) => l.trim() === '';

// The lines of `text` with where each starts, so a line range can be turned into a text range.
function linesOf(text) {
  let start = 0;
  return text.split('\n').map((t) => {
    const line = { t, start };
    start += t.length + 1;
    return line;
  });
}

// The first and last line a selection touches. A selection that ends at the very start of a line does not include it.
function lineRange(lines, a, b) {
  const at = (pos) => {
    let i = 0;
    while (i + 1 < lines.length && lines[i + 1].start <= pos) i++;
    return i;
  };
  const first = at(a);
  const last = b > a && lines[at(b)].start === b ? Math.max(first, at(b) - 1) : at(b);
  return [first, last];
}

// The stanza (lines up to the blank ones) that line `i` belongs to.
function stanzaOf(lines, i) {
  let s = i;
  let e = i;
  while (s > 0 && !isBlank(lines[s - 1].t)) s--;
  while (e + 1 < lines.length && !isBlank(lines[e + 1].t)) e++;
  return [s, e];
}

const replacing = (lines, from, to, replacement, selectFrom, selectLength) => ({
  from: lines[from].start,
  to: lines[to].start + lines[to].t.length,
  replacement,
  select: [lines[from].start + selectFrom, lines[from].start + selectFrom + selectLength],
});

// Labels the stanza at the selection (or at the cursor). When only some of its lines are selected, the stanza is split so
// that the selected lines become the labeled one. Returns `{ from, to, replacement, select }` to apply, or null.
export function labelStanza(text, a, b, label) {
  const lines = linesOf(text);
  let [i, j] = a === b ? stanzaOf(lines, lineRange(lines, a, b)[0]) : lineRange(lines, a, b);
  if (isBlank(lines[i].t)) return null;
  const [s, e] = stanzaOf(lines, i);
  j = Math.min(j, e);
  const hasTag = lines[s].t.startsWith('#');
  const content = s + (hasTag ? 1 : 0);
  i = Math.max(i, content);
  if (i > j) return null;
  let verses = 0;
  for (const l of lines.slice(0, s)) {
    const m = /^#\s*verse\s*(\d+)/i.exec(l.t.trim());
    if (m) verses = Math.max(verses, Number(m[1]));
  }
  const tag = `#${label === 'Verse' ? `Verse ${verses + 1}` : label}`;
  const text_ = (from, to) => lines.slice(from, to + 1).map((l) => l.t);
  const before = text_(content, i - 1);
  const chosen = [tag, ...text_(i, j)];
  const after = text_(j + 1, e);
  const blocks = [];
  if (before.length) blocks.push([...(hasTag ? [lines[s].t] : []), ...before]);
  blocks.push(chosen);
  if (after.length) blocks.push(after);
  const joined = blocks.map((bl) => bl.join('\n'));
  const replacement = joined.join('\n\n');
  const chosenAt = before.length ? joined[0].length + 2 : 0;
  return replacing(lines, s, e, replacement, chosenAt, joined[before.length ? 1 : 0].length);
}

// Turns the selected lines into a transliteration (`~` in front), or back into ordinary lines when they all are one.
// Without a selection it works on the line the cursor is on. Tag lines and blank lines are left alone.
export function toggleTransliteration(text, a, b) {
  const lines = linesOf(text);
  const [i, j] = lineRange(lines, a, b);
  const chosen = lines.slice(i, j + 1).filter((l) => !isBlank(l.t) && !l.t.startsWith('#'));
  if (!chosen.length) return null;
  const off = chosen.every((l) => l.t.startsWith('~'));
  const out = lines.slice(i, j + 1).map((l) => {
    if (isBlank(l.t) || l.t.startsWith('#')) return l.t;
    return off ? l.t.slice(1).replace(/^\s+/, '') : l.t.startsWith('~') ? l.t : `~${l.t}`;
  });
  const replacement = out.join('\n');
  return replacing(lines, i, j, replacement, 0, replacement.length);
}

// Puts a result into the text box as an edit the user can undo with Ctrl/Cmd+Z, and selects the changed text.
function apply(area, edit) {
  if (!edit) return;
  area.focus();
  area.setSelectionRange(edit.from, edit.to);
  // insertText keeps the browser's undo history; setRangeText is the fallback where it is unavailable.
  if (!document.execCommand?.('insertText', false, edit.replacement)) {
    area.setRangeText(edit.replacement, edit.from, edit.to, 'end');
    area.dispatchEvent(new Event('input', { bubbles: true }));
  }
  area.setSelectionRange(...edit.select);
}

// The row of buttons above the text box. They do not take the focus from it, so the selection stays.
export function createTextTools(area) {
  const row = el('div', 'text-tools');
  row.setAttribute('role', 'toolbar');
  row.setAttribute('aria-label', 'Label or transliterate the selected lines');
  const tool = (label, title, edit) => {
    const b = button(label, 'btn small', () => apply(area, edit(area.value, area.selectionStart, area.selectionEnd)), title);
    b.addEventListener('mousedown', (e) => e.preventDefault());
    return b;
  };
  row.append(el('span', 'hint', 'Label'));
  for (const [name, label] of LABELS) row.append(tool(name, `Label the selected lines (or the stanza at the cursor) as ${name}`, (t, a, b) => labelStanza(t, a, b, label)));
  row.append(tool('Transliteration', 'Make the selected lines a transliteration, or back to normal lines', toggleTransliteration));
  return row;
}
