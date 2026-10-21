import * as api from './api.js';
import { openModal } from './components/modal.js';
import { createListbox } from './components/listbox.js';
import { canTransliterate, autoTransliterate } from './columns.js';
import { el, button, input, languageName } from './components/form.js';

// Search the online song catalog and copy a song into the library. Nothing is requested until the user presses Enter
// or Search, so the service is never asked while someone is still typing. `onAdded(id)` runs after a song was added
// (or found already in the library) so the page can show it.
export function openOnlineSongs({ query = '', onAdded }) {
  let previewToken = 0;
  let searchToken = 0;
  let current = null; // the song shown in the preview
  let busy = false;
  let closeDialog = () => {};

  const field = input('online-q', query, 'Title, lyrics or English-letter spelling');
  field.setAttribute('aria-label', 'Search the online catalog');
  const go = button('Search', 'btn', () => runSearch());
  const status = el('div', 'form-hint');
  status.setAttribute('role', 'status');
  const preview = el('div', 'online-preview');
  preview.tabIndex = -1;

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
    b.disabled = !current || busy;
    b.textContent = current?.local_id ? 'Show in library' : 'Add to library';
  }

  function showPreview(hit) {
    const token = ++previewToken;
    current = null;
    preview.replaceChildren(el('div', 'hint', 'Loading…'));
    syncAction();
    api.onlineSong(hit.id).then(
      (song) => {
        if (token !== previewToken) return;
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
      },
      (e) => {
        if (token !== previewToken) return;
        preview.replaceChildren(el('div', 'form-error', String(e)));
      },
    );
  }

  async function runSearch() {
    const q = field.value.trim();
    if (Array.from(q).length < 2) {
      status.textContent = 'Type at least two letters.';
      return;
    }
    const token = ++searchToken;
    ++previewToken;
    current = null;
    status.textContent = 'Searching…';
    preview.replaceChildren();
    syncAction();
    try {
      const hits = await api.searchOnlineSongs(q, null);
      if (token !== searchToken) return;
      results.setItems(hits);
      status.textContent = hits.length ? `${hits.length} found${hits.length >= 50 ? ' (showing the first 50, search for more words to narrow it)' : ''}` : 'No songs found.';
      if (hits.length) results.select(0);
    } catch (e) {
      if (token !== searchToken) return;
      results.setItems([]);
      status.textContent = String(e);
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
      status.textContent = String(e);
      syncAction();
    }
  }

  closeDialog = openModal({
    title: 'Search online',
    wide: true,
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
      { label: 'Close', onClick: (close) => close() },
      { label: 'Add to library', primary: true, onClick: () => add() },
    ],
  });
  syncAction();
  field.focus();
  field.select();
  if (query.trim()) runSearch();
}
