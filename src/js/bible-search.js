import * as api from './api.js';
import { on } from './shortcuts.js';
import { createListbox } from './components/listbox.js';
import { placePopup } from './components/popup.js';
import { el } from './components/form.js';
import { showError } from './components/error-dialog.js';

// Search the Bible by the words in its verses. The results open in a list under the search box; choosing one
// opens that chapter at the verse. getTranslation() says which version to search (the first one chosen).
export function createBibleSearch({ input, getTranslation, getNames = () => 'own', onPick }) {
  const popup = el('div', 'select-popup search-popup');
  popup.hidden = true;
  const head = el('div', 'search-head hint');
  let token = 0;
  let waiting = 0; // the short pause after typing, before the words are searched for
  let offEscape = () => {};

  const list = createListbox({
    label: 'Verses found',
    getLabel: (h) => h.label,
    renderRow(row, h) {
      row.title = h.text;
      row.append(el('span', 'ref', h.label));
      const text = el('span', 'grow dim', h.text);
      row.append(text);
    },
    onActivate: (h) => choose(h),
  });
  popup.append(head, list.el);
  document.body.append(popup);

  function close() {
    clearTimeout(waiting);
    if (popup.hidden) { token++; return; }
    popup.hidden = true;
    offEscape();
    token++; // a search that is still running must not reopen it
  }

  function choose(hit) {
    if (!hit) return;
    close();
    onPick(hit);
  }

  function open() {
    popup.hidden = false;
    popup.style.minWidth = `${Math.max(input.getBoundingClientRect().width, 360)}px`;
    placePopup(popup, input, list.el);
    offEscape();
    offEscape = on('escape', () => { close(); input.focus(); return true; });
  }

  document.addEventListener('pointerdown', (e) => {
    if (!popup.contains(e.target) && e.target !== input) close(); // also drops a search that is still waiting
  }, true);
  list.el.addEventListener('keydown', (e) => { if (e.key === 'Tab') close(); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' && !popup.hidden && list.length) {
      list.focus();
      e.preventDefault();
      e.stopPropagation(); // the Bible tab's own ArrowDown (focus the verse list) is not wanted now
    }
  }, true);

  const search = {
    // Called as the text changes: searches after a short pause. Text that is too short, or ends in a number (a
    // reference being typed), closes the results instead.
    type(text) {
      clearTimeout(waiting);
      token++; // a search for the earlier words must not show its results now
      const query = text.trim();
      // Words in Indic and other scripts are often only two letters long (ദൈവം), so they need less than Latin ones.
      const shortest = /\p{Script=Latin}/u.test(query) ? 3 : 2;
      if ([...new Intl.Segmenter().segment(query)].length < shortest || /\p{N}$|[:.]$/u.test(query)) close();
      else waiting = setTimeout(() => search.run(query), 250);
    },
    // Searches and shows the results. Resolves true if anything was found.
    async run(text) {
      clearTimeout(waiting);
      const query = text.trim();
      const translation = getTranslation();
      if (!query || !translation) return false;
      const mine = ++token;
      if (popup.hidden) { // while open, the earlier results stay until the new ones are in, so it does not flicker
        list.setItems([]);
        head.textContent = 'Searching…';
        open();
      }
      let hits = [];
      try {
        hits = await api.searchBible(translation, query, getNames());
      } catch (e) {
        if (mine === token) { head.textContent = ''; showError(e); }
        return false;
      }
      if (mine !== token) return false;
      head.textContent = hits.length ? `${hits.length === 100 ? 'First 100' : hits.length} verse${hits.length === 1 ? '' : 's'} with “${query}”` : `No verse has all of “${query}”.`;
      list.setItems(hits);
      if (hits.length) list.select(0, { notify: false });
      placePopup(popup, input, list.el);
      return hits.length > 0;
    },
    close,
    get isOpen() { return !popup.hidden; },
    focusResults() { if (list.length) list.focus(); },
  };
  return search;
}
