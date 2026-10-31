import * as api from './api.js';
import { openModal } from './components/modal.js';
import { createListbox } from './components/listbox.js';
import { canTransliterate, autoTransliterate } from './columns.js';
import { el, button, input, languageName } from './components/form.js';
import { showError } from './components/error-dialog.js';

let closeOpenDialog = null;
// Closes the Search online dialog if it is open (the web window hands its selected text to a new song instead).
export const closeOnlineSongs = () => closeOpenDialog?.();

// Search the online song catalog and copy a song into the library. Nothing is requested until the user presses Enter
// or Search, so the service is never asked while someone is still typing. `onAdded(id)` runs after a song was added
// (or found already in the library) so the page can show it.
export function openOnlineSongs({ query = '', onAdded }) {
  let previewToken = 0;
  let searchToken = 0;
  let current = null; // the song shown in the preview
  let busy = false;
  let noMatch = false; // the last search found nothing: only then is searching the web offered
  let closeDialog = () => {};
  let previewTimer = 0;
  const fetched = new Map(); // songs already loaded, so moving back over a row asks nothing

  const field = input('online-q', query, 'Title, lyrics or English-letter spelling');
  field.setAttribute('aria-label', 'Search the online catalog');
  const go = button('Search', 'btn', () => runSearch());
  const status = el('div', 'form-hint');
  status.setAttribute('role', 'status');
  const preview = el('div', 'online-preview');
  preview.tabIndex = 0; // a focus stop, so the keyboard can scroll a long song
  preview.setAttribute('role', 'region');
  preview.setAttribute('aria-label', 'Song preview');

  const results = createListbox({
    label: 'Online songs',
    rowHeight: 30,
    getLabel: (s) => s.title,
    renderRow(row, s) {
      const t = el('span', 'grow');
      t.lang = s.lang;
      t.textContent = s.title;
      row.append(t, el('span', 'dim', s.local_id ? 'In library' : languageName(s.lang)));
    },
    onSelect: (s) => showPreview(s),
    onActivate: () => add(),
  });

  const addButton = () => field.closest('.modal')?.querySelector('.modal-actions .btn.primary');
  function syncAction() {
    const b = addButton();
    if (!b) return;
    // Not disabled while adding: the button the user just pressed keeps focus. `add` ignores presses meanwhile.
    b.disabled = !current;
    b.setAttribute('aria-busy', String(busy));
    b.textContent = busy ? 'Adding…' : current?.local_id ? 'Show in library' : 'Add to library';
    const web = b.parentElement.querySelector('.btn.left');
    if (web) web.disabled = !noMatch;
  }

  // The song is requested once the selection settles, not for every row an arrow key passes.
  function showPreview(hit) {
    const token = ++previewToken;
    clearTimeout(previewTimer);
    current = null;
    preview.replaceChildren(el('div', 'hint', 'Loading…'));
    syncAction();
    const known = fetched.get(hit.id);
    if (known) return renderPreview(known);
    previewTimer = setTimeout(() => {
      api.onlineSong(hit.id).then(
        (song) => {
          fetched.set(hit.id, song);
          if (token === previewToken) renderPreview(song);
        },
        (e) => {
          if (token !== previewToken) return;
          preview.replaceChildren(el('div', 'form-error', String(e)));
        },
      );
    }, 200);
  }

  function renderPreview(song) {
    current = song;
    preview.replaceChildren();
    const head = el('div', 'online-title', song.title);
    head.lang = song.lang;
    const meta = [languageName(song.lang), song.author, song.key && `Key ${song.key}`].filter(Boolean).join(' · ');
    preview.append(head, el('div', 'hint', meta));
    if (song.local_id) preview.append(el('div', 'hint', 'This song is already in your library.'));
    for (const slide of song.slides) {
      const block = el('div', 'online-slide');
      if (slide.label) block.append(el('div', 'online-label', slide.label));
      const text = el('div', 'online-text', slide.text);
      text.lang = song.lang;
      block.append(text);
      preview.append(block);
    }
    syncAction();
  }

  async function runSearch() {
    const q = field.value.trim();
    if (Array.from(q).length < 2) {
      status.textContent = 'Type at least two letters.';
      return;
    }
    const token = ++searchToken;
    ++previewToken;
    clearTimeout(previewTimer);
    current = null;
    noMatch = false;
    status.textContent = 'Searching…';
    preview.replaceChildren();
    syncAction();
    try {
      const { songs: hits, more } = await api.searchOnlineSongs(q, null);
      if (token !== searchToken) return;
      results.setItems(hits);
      noMatch = !hits.length;
      syncAction();
      status.textContent = hits.length ? `${hits.length} found${more ? ' (there may be more, search for more words to narrow it)' : ''}` : 'No songs found. You can search the web for the lyrics.';
      if (hits.length) results.select(0);
    } catch (e) {
      if (token !== searchToken) return;
      results.setItems([]);
      status.textContent = '';
      showError(e);
    }
  }

  async function add() {
    if (!current || busy) return;
    const song = current;
    if (song.local_id) {
      closeDialog();
      onAdded(song.local_id);
      return;
    }
    busy = true;
    syncAction();
    try {
      // The Latin spelling only helps search, so a failure to make it never stops the song from being added.
      const latin = canTransliterate(song.lang)
        ? song.slides.flatMap((s) => s.text.split('\n')).filter(Boolean).map((l) => autoTransliterate(l, song.lang)).join('\n')
        : null;
      const { id } = await api.addOnlineSong(song.id, latin);
      closeDialog();
      onAdded(id);
    } catch (e) {
      busy = false;
      showError(e);
      syncAction();
    }
  }

  // The song may simply not be in the catalog: a small window searches the web, and its selected text becomes a new song.
  function openWeb() {
    api.openWebBrowser(field.value).catch(showError);
  }

  closeDialog = openModal({
    title: 'Search online',
    wide: true,
    onClose: () => { clearTimeout(previewTimer); ++previewToken; ++searchToken; closeOpenDialog = null; },
    // Escape or a click outside must not close the dialog while a song is being added.
    canClose: () => !busy,
    onEnter: () => (document.activeElement === field ? runSearch() : null),
    build(body) {
      const bar = el('div', 'online-bar');
      bar.append(field, go);
      const cols = el('div', 'online');
      const left = el('div', 'online-list');
      left.append(results.el);
      cols.append(left, preview);
      body.append(bar, status, cols, el('div', 'form-hint', 'The song is copied into your library. After that it works offline and you can edit it like any other song.'));
      field.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowDown' && results.length) { results.focus(); e.preventDefault(); }
      });
    },
    actions: [
      { label: 'Search the web…', left: true, onClick: () => openWeb() },
      { label: 'Close', onClick: (close) => { if (!busy) close(); } },
      { label: 'Add to library', primary: true, onClick: () => add() },
    ],
  });
  closeOpenDialog = () => closeDialog();
  syncAction();
  field.focus();
  field.select();
  if (query.trim()) runSearch();
}
