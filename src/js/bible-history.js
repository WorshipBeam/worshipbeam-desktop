import { el } from './components/form.js';
import { createListbox } from './components/listbox.js';
import { getJson, setJson, getPref, setPref } from './prefs.js';
import { attachContextMenu } from './components/context-menu.js';

// The passages put live from the Bible tab, newest first, kept between sessions.
const KEY = 'bibleHistory';
const MAX = 50;

const same = (a, b) => a.book === b.book && a.chapter === b.chapter && a.verse === b.verse && a.translations.join() === b.translations.join();

export const loadHistory = () => getJson(KEY, []).filter((e) => e && e.book && e.label && Array.isArray(e.translations));

// entry: { book (usfm), chapter, verse, translations, label }. A repeat moves to the top.
export function recordLive(entry) {
  setJson(KEY, [entry, ...loadHistory().filter((e) => !same(e, entry))].slice(0, MAX));
  window.dispatchEvent(new Event('bible-history'));
}

// The History section under the book list: a toggle, a list that can be resized, and a button to clear it.
// onPick(entry) runs when one is chosen (click or Enter).
export function createHistoryPanel({ versions, onPick }) {
  const $ = (id) => document.getElementById(id);
  const toggle = $('history-toggle');
  let open = getPref('historyOpen') === '1';

  const list = createListbox({
    label: 'Bible history',
    getLabel: (e) => e.label,
    renderRow(row, e) {
      row.title = e.translations.map((t) => versions.find((v) => v.id === t)?.abbr ?? t).join(', ');
      row.append(el('span', 'grow', e.label), el('span', 'dim', e.translations.length > 1 ? `${e.translations.length} versions` : (versions.find((v) => v.id === e.translations[0])?.abbr ?? '')));
    },
    onPick,
    onActivate: onPick,
  });
  $('history-body').append(list.el);
  attachContextMenu(list, {
    build: (e) => [
      { label: 'Open', onClick: () => onPick(e) },
      'separator',
      { label: 'Remove from history', onClick: () => { setJson(KEY, loadHistory().filter((x) => !same(x, e))); sync(); } },
      { label: 'Clear history', onClick: () => { setJson(KEY, []); sync(); } },
    ],
  });

  function sync() {
    const entries = loadHistory();
    toggle.hidden = entries.length === 0;
    toggle.textContent = `History (${entries.length})`;
    toggle.setAttribute('aria-expanded', String(open));
    for (const id of ['history-body', 'split-hist', 'history-foot']) $(id).hidden = entries.length === 0 || !open;
    list.setItems(entries);
  }
  toggle.addEventListener('click', () => { open = !open; setPref('historyOpen', open ? '1' : '0'); sync(); });
  $('btn-history-clear').addEventListener('click', () => { setJson(KEY, []); sync(); });
  window.addEventListener('bible-history', sync);
  sync();
  return { focus: () => list.focus() };
}
