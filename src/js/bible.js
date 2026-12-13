import * as api from './api.js';
import { createListbox } from './components/listbox.js';
import { buildColumn, remoteDisplay, remoteText } from './columns.js';
import { renderLines } from './render.js';
import { recordLive } from './bible-history.js';

// Bible tab: books | chapters | verses | cross references. All data comes from Rust.
export function createBibleView({ store, setLive, versions, initial }) {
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
  // Book names follow two display settings: the book list (the Bible's own language or English) and the reference
  // on the screen (own, English, or English with the own name in brackets).
  const nameIn = (usfm, t, mode) => {
    const n = namesByT[t]?.[usfm];
    if (!n) return usfm;
    if (mode === 'english') return n.english;
    if (mode === 'both' && n.english !== n.name) return `${n.english} (${n.name})`;
    return mode === 'both' ? n.english : n.name;
  };
  const listMode = () => store.get().display.bookList;
  const screenMode = () => store.get().display.bookRef;
  const listName = (usfm, t = primary()) => nameIn(usfm, t, listMode());
  const bookName = (usfm, t = primary()) => nameIn(usfm, t, screenMode());
  const listLang = () => (listMode() === 'english' ? 'en' : lang());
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

  const booksList = createListbox({
    label: 'Books',
    rowHeight: 28,
    getLabel: (b) => listName(b.usfm),
    renderRow(row, b) {
      const t = document.createElement('span');
      t.className = 'grow';
      t.lang = listLang();
      t.textContent = listName(b.usfm);
      row.append(t);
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
        const lang = langOf(translations[k] ?? primary());
        renderLines(c, buildColumn({ text, lang, ref: '' }, store.get().display.translitBible).lines, { preview: true });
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
      label.lang = listLang();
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
  $('chapters-body').append(chaptersList.el);
  $('verses-body').append(versesList.el);
  $('xrefs-body').append(xrefsList.el);

  function refreshLiveMarks() {
    const { live } = store.get();
    verses.forEach((v, i) => versesList.markRow(i, 'is-live', live?.kind === 'verse' && live.key === v.id));
  }
  let shownTranslit = store.get().display.translitBible;
  let shownList = store.get().display.bookList;
  let shownRef = store.get().display.bookRef;
  window.addEventListener('language-fonts', () => { if (verses.length) { versesList.setItems(verses, { keepSelection: true }); refreshLiveMarks(); } });
  store.subscribe((s, changed) => {
    if (changed.includes('live')) refreshLiveMarks();
    if (changed.includes('display') && (s.display.bookList !== shownList || s.display.bookRef !== shownRef)) {
      shownList = s.display.bookList;
      shownRef = s.display.bookRef;
      if (books.length) {
        booksList.setItems(books, { keepSelection: true });
        if (book) {
          $('verses-title').textContent = `${listName(book)} ${chapter}`;
          $('verses-title').lang = listLang();
          const v = verses[versesList.selectedIndex];
          if (v) loadCrossRefs(v);
        }
      }
    }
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
    booksList.select(bookIndex(usfm), { notify: false });
    chaptersList.select(ch - 1, { notify: false });
    $('verses-title').textContent = `${listName(usfm)} ${ch}`;
    $('verses-title').lang = listLang();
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
    const list = await api.crossRefs(primary(), verse.id, listMode());
    if (token !== xrefToken) return;
    xrefsList.setItems(list);
    xrefsCount = list.length;
    syncXrefs();
  }

  function goLive(index) {
    const v = verses[index];
    if (!v) return;
    versesList.select(index, { notify: false });
    loadCrossRefs(v);
    let columns = translations.map((t, k) => ({
      text: v.texts[k],
      lang: langOf(t),
      ref: `${bookName(book, t)} ${chapter}:${v.num}`,
      version: versions.find((x) => x.id === t)?.abbr ?? t,
    }));
    if (columns.some((c) => c.text)) columns = columns.filter((c) => c.text);
    recordLive({ book, chapter, verse: v.num, translations: [...translations], label: `${listName(book)} ${chapter}:${v.num}` });
    const following = verses[index + 1]?.texts[0];
    setLive({
      kind: 'verse',
      key: v.id,
      index,
      columns,
      title: `${bookName(book)} ${chapter}:${v.num}`,
      eventName: '',
      next: following ? { lines: [{ text: following, lang: langOf(translations[0]) }] } : null,
    });
  }

  async function step(delta) {
    const { live } = store.get();
    const liveIdx = live?.kind === 'verse' ? verses.findIndex((v) => v.id === live.key) : -1;
    const next = liveIdx >= 0 ? liveIdx + delta : Math.max(versesList.selectedIndex, 0);
    if (next >= 0 && next < verses.length) return goLive(next);
    // Walk into the neighboring chapter or book.
    const b = books[bookIndex(book)];
    let [nb, nc] = [b, chapter + delta];
    if (nc < 1 || nc > b.chapters) {
      nb = books[bookIndex(book) + delta];
      if (!nb) return;
      nc = delta > 0 ? 1 : nb.chapters;
    }
    await openChapter(nb.usfm, nc);
    goLive(delta > 0 ? 0 : verses.length - 1);
  }

  async function loadBooks() {
    for (const t of translations) {
      if (namesByT[t]) continue;
      const list = await api.bibleBooks(t);
      namesByT[t] = Object.fromEntries(list.map((b) => [b.usfm, { name: b.name, english: b.english }]));
      booksByT[t] = list;
    }
    books = booksByT[primary()];
    booksList.setItems(books, { keepSelection: true });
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
