import { updateDisplay } from './display.js';
import { icon } from './icons.js';
import * as api from './api.js';
import { createListbox } from './components/listbox.js';
import { buildColumn, remoteDisplay, remoteText } from './columns.js';
import { renderLines } from './render.js';
import { recordLive } from './bible-history.js';
import { verseId, withHighlight } from './verse-highlight.js';
import { partAt } from './verse-split.js';
import { bookGroup, shortNames, testamentHeads } from './book-grid.js';

// Bible tab: books | chapters | verses | cross references. All data comes from Rust.
export function createBibleView({ store, setLive, versions, initial, verseFit, shownColumns }) {
  const $ = (id) => document.getElementById(id);
  let translations = [...initial];   // one to three, in display order; the first drives names and cross refs
  let namesByT = {};                // translation -> { usfm: { name, english } }
  let booksByT = {};                // translation -> [{ usfm, name, chapters }]
  let books = [];
  let book = null;        // usfm
  let chapter = 1;
  let verses = [];
  let ready = false;
  let chapterToken = 0;
  const remoteListeners = new Set();
  const changed = () => remoteListeners.forEach((f) => f());
  let xrefToken = 0;

  const langOf = (t) => versions.find((v) => v.id === t)?.lang ?? '';
  const primary = () => translations[0];
  const lang = () => langOf(primary());
  // The control window names books in English; the reference on the screen follows its own display setting.
  const nameIn = (usfm, t, mode) => {
    const n = namesByT[t]?.[usfm];
    if (!n) return usfm;
    if (mode === 'english') return n.english;
    if (mode === 'both' && n.english !== n.name) return `${n.english} (${n.name})`;
    return mode === 'both' ? n.english : n.name;
  };
  const screenMode = () => store.get().display.bookRef;
  const listName = (usfm) => nameIn(usfm, primary(), 'english');
  const bookName = (usfm, t = primary()) => nameIn(usfm, t, screenMode());
  // The first chosen Bible that calls the book something else than English does, or null.
  function ownName(usfm) {
    for (const t of translations) {
      const n = namesByT[t]?.[usfm];
      if (n && n.name !== n.english) return { name: n.name, lang: langOf(t) };
    }
    return null;
  }
  // With more than one Bible chosen, each column is labeled with its version.
  function showVersionHeader() {
    const box = $('verses-versions');
    box.replaceChildren();
    box.hidden = translations.length < 2;
    if (box.hidden) return;
    const spacer = document.createElement('span');
    spacer.className = 'spacer';
    const cols = document.createElement('div');
    cols.className = 'cols';
    for (const t of translations) {
      const label = document.createElement('span');
      label.textContent = versions.find((v) => v.id === t)?.abbr ?? t;
      cols.append(label);
    }
    box.append(spacer, cols);
  }
  const bookIndex = (usfm) => books.findIndex((b) => b.usfm === usfm);
  // The book list keeps to what is typed in the search box, by the start of a word of the book's name, in English or
  // the Bible's language. A chapter and verse typed after the name ("john 3:16") are not part of it.
  let bookQuery = '';
  let listed = []; // the books in the list
  let shortByBook = new Map(); // usfm -> short name, filled only for the grid
  let heads = new Map(); // usfm -> the testament heading drawn above that book
  const fold = (text) => text.normalize('NFC').toLocaleLowerCase();
  const matching = () => {
    const found = bookQuery ? books.filter((b) => [listName(b.usfm), ...translations.map((t) => nameIn(b.usfm, t, 'own'))].some((name) => ` ${fold(name)}`.includes(` ${bookQuery}`))) : books;
    return found.length ? found : books; // words that name no book are searched for in the verses, not here
  };
  function listBooks() {
    listed = matching();
    const grid = store.get().display.bookView === 'grid';
    const short = grid ? shortNames(books.map((b) => listName(b.usfm))) : [];
    shortByBook = new Map(grid ? books.map((b, i) => [b.usfm, short[i]]) : []);
    heads = testamentHeads(listed.map((b) => b.usfm));
    booksList.setItems(listed);
    const at = listed.findIndex((b) => b.usfm === book);
    if (at >= 0) booksList.select(at, { notify: false });
  }

  const booksList = createListbox({
    label: 'Books',
    // English names, with the Bible's own name under each in the list (Settings, Bibles). The grid has short names only.
    getLabel: (b) => [listName(b.usfm), ...translations.map((t) => nameIn(b.usfm, t, 'own'))], // typing finds either name
    renderRow(row, b) {
      row.classList.add('book-card');
      const short = shortByBook.get(b.usfm); // grid only
      const own = !short && store.get().display.bookSub ? ownName(b.usfm) : null;
      const names = document.createElement('span');
      names.className = 'grow book-names';
      const name = document.createElement('span');
      name.lang = 'en';
      name.textContent = short ?? listName(b.usfm);
      names.append(name);
      if (own) {
        const sub = document.createElement('span');
        sub.className = 'book-sub';
        sub.lang = own.lang;
        sub.textContent = own.name;
        names.append(sub);
      }
      row.dataset.group = bookGroup(b.usfm);
      if (heads.has(b.usfm)) row.dataset.testament = heads.get(b.usfm);
      if (short) { // a grid cell: the full name is on hover and for screen readers
        row.title = listName(b.usfm);
        row.setAttribute('aria-label', listName(b.usfm));
      }
      row.append(names);
    },
    onSelect: (b) => openChapter(b.usfm, 1),
    onActivate: () => chaptersList.focus(),
  });

  const chaptersList = createListbox({
    label: 'Chapters',
    rowHeight: 28,
    getLabel: (n) => String(n),
    renderRow(row, n) {
      row.classList.add('chapter');
      row.textContent = String(n);
    },
    onSelect: (n) => openChapter(book, n),
    onActivate: () => versesList.focus(),
  });

  const versesList = createListbox({
    label: 'Verses',
    pageKeys: false,
    renderRow(row, v) {
      row.classList.add('verse');
      const n = document.createElement('span');
      n.className = 'num';
      n.textContent = String(v.num);
      const cols = document.createElement('div');
      cols.className = 'cols';
      v.texts.forEach((text, k) => {
        const c = document.createElement('div');
        c.className = 'col';
        const t = translations[k] ?? primary();
        const column = { text, lang: langOf(t), ref: '', verse: verseId(book, chapter, v.num), version: versions.find((x) => x.id === t)?.abbr ?? t };
        // The version only finds the column's highlight; transliteration follows the Bible setting either way.
        renderLines(c, buildColumn(withHighlight(column, store.get().highlights), store.get().display.translitBible).lines, { preview: true });
        cols.append(c);
      });
      row.append(n, cols);
    },
    onSelect: (v) => loadCrossRefs(v),
    onPick: (_, i) => { if (store.get().autoLive) goLive(i); },
    onActivate: (_, i) => goLive(i),
  });

  const xrefsList = createListbox({
    label: 'Cross references',
    renderRow(row, x) {
      row.classList.add('xref');
      const head = document.createElement('div');
      const label = document.createElement('span');
      label.className = 'label';
      label.lang = 'en';
      label.textContent = x.label;
      const votes = document.createElement('span');
      votes.className = 'votes';
      votes.textContent = `  ${x.votes}`;
      head.append(label, votes);
      const text = document.createElement('div');
      text.className = 'text';
      text.lang = lang();
      text.textContent = x.text;
      row.append(head, text);
    },
    onActivate: (x) => openChapter(x.book, x.chapter, x.verse, true),
  });

  $('books-body').append(booksList.el);
  booksList.el.classList.add('book-list');
  // List or grid, chosen in the Books heading.
  const viewButtons = [['list', 'list', 'Books as a list'], ['grid', 'layout-grid', 'Books as a grid']].map(([view, name, label]) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'seg-btn';
    button.title = label;
    button.setAttribute('aria-label', label);
    button.append(icon(name, 14));
    button.addEventListener('click', () => updateDisplay(store, { bookView: view }));
    button.dataset.view = view;
    return button;
  });
  $('book-view').append(...viewButtons);
  let shownView = null;
  function showBookView() {
    const view = store.get().display.bookView;
    if (view === shownView) return;
    shownView = view;
    booksList.setGrid(view === 'grid');
    for (const b of viewButtons) b.setAttribute('aria-pressed', String(b.dataset.view === view));
    if (books.length) listBooks(); // the rows differ between the views
  }
  showBookView();
  $('chapters-body').append(chaptersList.el);
  $('verses-body').append(versesList.el);
  $('xrefs-body').append(xrefsList.el);

  function refreshLiveMarks() {
    const { live } = store.get();
    verses.forEach((v, i) => versesList.markRow(i, 'is-live', live?.kind === 'verse' && live.key === v.id));
  }
  let shownTranslit = store.get().display.translitBible;
  let shownSub = store.get().display.bookSub;
  let shownRef = store.get().display.bookRef;
  window.addEventListener('language-fonts', () => { if (verses.length) { versesList.setItems(verses, { keepSelection: true }); refreshLiveMarks(); } });
  store.subscribe((s, changed) => {
    if (changed.includes('live')) refreshLiveMarks();
    if (changed.includes('display') && (s.display.bookSub !== shownSub || s.display.bookRef !== shownRef)) {
      shownSub = s.display.bookSub;
      shownRef = s.display.bookRef;
      if (books.length) {
        listBooks();
        if (book) {
          $('verses-title').textContent = `${listName(book)} ${chapter}`;
          $('verses-title').lang = 'en';
          const v = verses[versesList.selectedIndex];
          if (v) loadCrossRefs(v);
        }
      }
    }
    if (changed.includes('display')) showBookView();
    if (changed.includes('display') && s.display.translitBible !== shownTranslit) {
      shownTranslit = s.display.translitBible;
      if (verses.length) { versesList.setItems(verses, { keepSelection: true }); refreshLiveMarks(); }
    }
  });

  // Loads a chapter and optionally selects a verse number. Does not move focus unless asked.
  async function openChapter(usfm, ch, verseNum = null, focusVerses = false) {
    const token = ++chapterToken;
    const bookChanged = usfm !== book;
    const data = await api.bibleChapter(translations, usfm, ch);
    if (token !== chapterToken) return;
    book = usfm;
    chapter = ch;
    verses = data;
    if (bookChanged) {
      const n = books.find((b) => b.usfm === usfm)?.chapters ?? 1;
      chaptersList.setItems(Array.from({ length: n }, (_, i) => i + 1));
    }
    // A filtered list can leave the open book out: then nothing in it is selected, and the typed filter stays.
    const at = listed.findIndex((b) => b.usfm === usfm);
    if (at >= 0) booksList.select(at, { notify: false });
    else if (booksList.selectedIndex >= 0) booksList.setItems(listed);
    chaptersList.select(ch - 1, { notify: false });
    $('verses-title').textContent = `${listName(usfm)} ${ch}`;
    $('verses-title').lang = 'en';
    showVersionHeader();
    versesList.setItems(verses);
    const idx = verseNum == null ? 0 : Math.max(0, verses.findIndex((v) => v.num === verseNum));
    if (verses.length) {
      versesList.select(idx, { notify: false });
      loadCrossRefs(verses[idx]);
    } else {
      xrefsList.setItems([]);
      xrefsCount = 0;
      syncXrefs();
    }
    refreshLiveMarks();
    if (focusVerses) versesList.focus();
    changed();
  }

  // Related verses stay out of the way: hidden when there are none, collapsed until asked for.
  let xrefsCount = 0;
  let xrefsOpen = false;
  const xrefsToggle = $('xrefs-toggle');
  function syncXrefs() {
    xrefsToggle.hidden = xrefsCount === 0;
    xrefsToggle.textContent = `Related verses (${xrefsCount})`;
    xrefsToggle.setAttribute('aria-expanded', String(xrefsOpen));
    $('xrefs-body').hidden = xrefsCount === 0 || !xrefsOpen;
    $('split-xrefs').hidden = $('xrefs-body').hidden;
  }
  xrefsToggle.addEventListener('click', () => { xrefsOpen = !xrefsOpen; syncXrefs(); });

  async function loadCrossRefs(verse) {
    const token = ++xrefToken;
    const list = await api.crossRefs(primary(), verse.id, 'english');
    if (token !== xrefToken) return;
    xrefsList.setItems(list);
    xrefsCount = list.length;
    syncXrefs();
  }

  // A long verse is shown in parts (see verse-split.js): the parts of the one that is live, so stepping goes through them.
  let liveParts = null; // { key, index, parts: [columns per part] }
  const columnsOf = (v) => {
    const columns = translations.map((t, k) => ({
      text: v.texts[k],
      lang: langOf(t),
      ref: `${bookName(book, t)} ${chapter}:${v.num}`,
      verse: verseId(book, chapter, v.num),
      version: versions.find((x) => x.id === t)?.abbr ?? t,
    }));
    return columns.some((c) => c.text) ? columns.filter((c) => c.text) : columns;
  };

  // What of the live verse changes with the part shown: its words, the part number and what comes next.
  function partLive(p) {
    const { parts, following } = liveParts;
    const next = parts[p + 1]?.[0] ?? following;
    return {
      columns: parts[p],
      part: parts.length > 1 ? p + 1 : undefined,
      parts: parts.length > 1 ? parts.length : undefined,
      next: next?.text ? { lines: [{ text: next.text, lang: next.lang }] } : null,
    };
  }

  const splitVerse = (columns) => (verseFit ? verseFit.split(columns, { kind: 'verse' }) : [columns]);

  // `part`: which part of the verse to show, from 0; 'last' for its last part (stepping back into it).
  function goLive(index, part = 0) {
    const v = verses[index];
    if (!v) return;
    versesList.select(index, { notify: false });
    if (liveParts?.key !== v.id || store.get().live?.key !== v.id) { // another verse, not another part of this one
      loadCrossRefs(v);
      recordLive({ book, chapter, verse: v.num, translations: [...translations], label: `${listName(book)} ${chapter}:${v.num}` });
    }
    // Measured again each time (a setting or the theme may have changed); a verse measured before is remembered.
    const columns = columnsOf(v);
    const following = verses[index + 1]?.texts[0];
    liveParts = { key: v.id, columns, parts: splitVerse(columns), following: following ? { text: following, lang: langOf(translations[0]) } : null };
    const p = part === 'last' ? liveParts.parts.length - 1 : Math.max(0, Math.min(liveParts.parts.length - 1, part));
    setLive({
      kind: 'verse',
      key: v.id,
      index,
      title: `${bookName(book)} ${chapter}:${v.num}`,
      eventName: '',
      ...partLive(p),
    });
  }

  // The way verses are split may have changed (the versions on screen, a setting, the theme, a font): the live verse is
  // split again and stays at the words it showed, whichever chapter is open.
  function resplit() {
    const { live } = store.get();
    if (live?.kind !== 'verse' || live.key !== liveParts?.key) return;
    const parts = splitVerse(liveParts.columns);
    if (JSON.stringify(parts) === JSON.stringify(liveParts.parts)) return;
    liveParts.parts = parts;
    // Not setLive: a blank or black screen stays as it is.
    store.set({ live: { ...live, ...partLive(partAt(parts, shownColumns(live)[0])) } });
  }

  async function step(delta) {
    const { live } = store.get();
    // Inside a verse shown in parts, the next part comes first, whichever chapter is open.
    if (live?.kind === 'verse' && live.parts > 1 && liveParts?.key === live.key) {
      const p = live.part - 1 + delta;
      if (p >= 0 && p < live.parts) return setLive({ ...live, ...partLive(p) });
    }
    const liveIdx = live?.kind === 'verse' ? verses.findIndex((v) => v.id === live.key) : -1;
    const next = liveIdx >= 0 ? liveIdx + delta : Math.max(versesList.selectedIndex, 0);
    if (next >= 0 && next < verses.length) return goLive(next, liveIdx >= 0 && delta < 0 ? 'last' : 0);
    // Walk into the neighboring chapter or book.
    const b = books[bookIndex(book)];
    let [nb, nc] = [b, chapter + delta];
    if (nc < 1 || nc > b.chapters) {
      nb = books[bookIndex(book) + delta];
      if (!nb) return;
      nc = delta > 0 ? 1 : nb.chapters;
    }
    await openChapter(nb.usfm, nc);
    if (delta > 0) goLive(0);
    else goLive(verses.length - 1, 'last');
  }

  async function loadBooks() {
    for (const t of translations) {
      if (namesByT[t]) continue;
      const list = await api.bibleBooks(t);
      namesByT[t] = Object.fromEntries(list.map((b) => [b.usfm, { name: b.name, english: b.english }]));
      booksByT[t] = list;
    }
    books = booksByT[primary()];
    listBooks();
    changed();
  }

  return {
    async activate() {
      if (!translations.length) return;
      if (!ready) {
        ready = true;
        await loadBooks();
        await openChapter(books[0].usfm, 1);
      }
      // The book may have changed while the tab was hidden, when the list could not scroll to it.
      if (booksList.selectedIndex >= 0) booksList.select(booksList.selectedIndex, { notify: false });
      versesList.focus();
    },
    async setTranslations(list) {
      if (list.join() === translations.join()) return;
      const wasEmpty = !translations.length;
      translations = list;
      showVersionHeader();
      if (!list.length) { // the last Bible was removed
        ready = false;
        book = null;
        listed = [];
        for (const l of [booksList, chaptersList, versesList, xrefsList]) l.setItems([]);
        return;
      }
      if (wasEmpty && !ready) { // the first Bible was downloaded while this tab is open
        ready = true;
        await loadBooks();
        await openChapter(books[0].usfm, 1);
        return;
      }
      if (!ready) return;
      const [usfm, ch, num] = [book, chapter, verses[versesList.selectedIndex]?.num ?? null];
      await loadBooks();
      book = null; // force the chapter list to rebuild
      await openChapter(usfm, ch, num);
    },
    // Returns false when the text is not a valid reference.
    // Opens a chapter at a verse (from a word-search result).
    async openVerse(usfm, ch, num) {
      if (!translations.length) return;
      await openChapter(usfm, ch, num, true);
    },
    // Opens a passage from the history, and shows the verse live when Live on select is on.
    async showVerse(usfm, ch, num) {
      if (!translations.length) return;
      await openChapter(usfm, ch, num, true);
      if (store.get().autoLive && versesList.selectedIndex >= 0) goLive(versesList.selectedIndex);
    },
    async goTo(text) {
      if (!translations.length) return false;
      const ref = await api.parseReference(primary(), text);
      if (!ref) return false;
      await openChapter(ref.book, ref.chapter, ref.verse, true);
      // A reference that names a verse shows it live when Live on select is on.
      if (ref.verse != null && store.get().autoLive && versesList.selectedIndex >= 0) goLive(versesList.selectedIndex);
      return true;
    },
    step,
    resplit,
    filterBooks(text) {
      const query = fold(text.trim()).replace(/\s+\d[\d\s:.,–-]*$/u, '');
      if (query !== bookQuery) {
        bookQuery = query;
        if (books.length) listBooks();
      }
      return listed.length < books.length; // the text names a book
    },
    // Highlighted words are marked in the verse list too.
    redraw() {
      if (!verses.length) return;
      versesList.setItems(verses, { keepSelection: true });
      refreshLiveMarks();
    },
    // What the remote control shows and does. It works whichever tab is showing.
    remote: {
      async ensure() {
        if (!translations.length || ready) return;
        try {
          await loadBooks();
          if (!books.length) return;
          await openChapter(books[0].usfm, 1);
          ready = true; // only once it worked, so a failure is tried again the next time
        } catch { /* the next command, or opening the Bible tab, tries again */ }
      },
      onChange(fn) { remoteListeners.add(fn); return () => remoteListeners.delete(fn); },
      snapshot() {
        if (!translations.length || !books.length) return null;
        const { live } = store.get();
        return {
          versions: translations.map((t) => versions.find((v) => v.id === t)?.abbr ?? t).join(' + '),
          translations: [...translations],
          available: versions.map((v) => ({ id: v.id, abbr: v.abbr, name: v.name, lang: v.lang })),
          lang: lang(),
          books: books.map((b) => ({ usfm: b.usfm, name: listName(b.usfm), chapters: b.chapters })),
          book,
          chapter,
          verses: verses.map((v) => {
            const t = remoteText({ text: v.texts.find(Boolean) ?? '', lang: lang(), version: primary(), ref: `${v.num}` }, remoteDisplay(store.get().display), v, 300);
            return { num: v.num, text: t.text, latin: t.latin };
          }),
          liveVerse: live?.kind === 'verse' ? verses.findIndex((v) => v.id === live.key) : -1,
        };
      },
      open: (usfm, ch) => openChapter(usfm, ch),
      async live(usfm, ch, num) {
        if (usfm !== book || ch !== chapter) await openChapter(usfm, ch, num);
        const i = verses.findIndex((v) => v.num === num);
        if (i >= 0) goLive(i);
      },
    },
    // What is selected right now, for "Add to event".
    current: () => ({
      translations: [...translations],
      book,
      chapter,
      verse: verses[versesList.selectedIndex]?.num ?? null,
      bookName: book ? bookName(book) : '',
    }),
    el: versesList.el,
    focus: () => versesList.focus(),
  };
}
