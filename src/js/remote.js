// The remote control page, for a phone or an OBS dock. It signs in with the PIN, shows the live event that the app
// sends as server-sent events, and posts commands back. No framework; text goes in with textContent.
import { createMonitor } from './monitor.js';

const $ = (id) => document.getElementById(id);
const TOKEN_KEY = 'wbRemoteToken';

const dark = matchMedia('(prefers-color-scheme: dark)');
const applyTheme = () => { document.documentElement.dataset.theme = dark.matches ? 'dark' : 'light'; };
applyTheme();
dark.addEventListener('change', applyTheme);

const store = (() => {
  try { return localStorage; } catch { return null; }
})();
const getToken = () => { try { return store?.getItem(TOKEN_KEY) ?? ''; } catch { return ''; } };
const setToken = (t) => { try { if (t) store?.setItem(TOKEN_KEY, t); else store?.removeItem(TOKEN_KEY); } catch { /* the remote still works until the page is closed */ } };
let token = getToken();
// Chords show on this phone only when its owner asks; the choice stays on the phone.
let chordsOn = (() => { try { return store?.getItem('wb-chords') === '1'; } catch { return false; } })();
const saveChords = () => { try { store?.setItem('wb-chords', chordsOn ? '1' : '0'); } catch { /* it just is not remembered */ } };
// Original / Original + Latin / Latin only is a choice of this phone too: it never changes what the output shows.
const modes = { song: 'off', bible: 'off' };
for (const k of Object.keys(modes)) { try { { const saved = store?.getItem(`wb-translit-${k}`); modes[k] = ['off', 'both', 'only'].includes(saved) ? saved : 'off'; } } catch { /* the default stays */ } }
const saveMode = (k) => { try { store?.setItem(`wb-translit-${k}`, modes[k]); } catch { /* it just is not remembered */ } };
let source = null;
let state = null;

const el = (tag, className, text) => {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (text !== undefined) e.textContent = text;
  return e;
};

// ----- sign in -----
function showLogin(message = '') {
  source?.close();
  source = null;
  $('app').hidden = true;
  $('login').hidden = false;
  $('login-error').textContent = message;
  $('pin').focus();
}

async function signIn(pin) {
  const res = await fetch('/auth', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pin }) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.token) throw new Error(data.error || 'Could not sign in.');
  token = data.token;
  setToken(token);
}

$('login').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('login-go').disabled = true;
  try {
    await signIn($('pin').value.trim());
    $('pin').value = '';
    connect();
  } catch (err) {
    $('login-error').textContent = err.message === 'Failed to fetch' ? 'The app cannot be reached.' : err.message;
  }
  $('login-go').disabled = false;
});

// ----- commands -----
async function send(action, extra = {}) {
  try {
    const res = await fetch('/cmd', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Token': token }, body: JSON.stringify({ action, ...extra }) });
    if (res.status === 403) { setToken(''); token = ''; showLogin('Sign in again.'); }
  } catch {
    setConnection('lost');
  }
}
// Next and Previous step through whatever the current tab is showing.
const SCOPE = { run: 'events', songs: 'songs', bible: 'bible' };
$('btn-next').addEventListener('click', () => send('next', { scope: SCOPE[nav.tab] }));
$('btn-prev').addEventListener('click', () => send('prev', { scope: SCOPE[nav.tab] }));
$('btn-black').addEventListener('click', () => send('black'));

// ----- where we are: a tab, and how far into it (a run sheet opens into slides, the Bible into chapters and verses) -----
// run: items > slides (and a list of events, from the Events button)   songs: search > slides   bible: books > chapters > verses
const TOP = { run: 'items', songs: 'search', bible: 'books' };
let nav = { tab: 'run', sub: 'items' };
let wanted = null; // what was tapped and the app is still opening: { kind, ...ids }

function go(next, { push = false } = {}) {
  nav = next;
  if (push) history.pushState(nav, '');
  else history.replaceState(nav, '');
  draw();
}
history.replaceState(nav, '');
window.addEventListener('popstate', (e) => { wanted = null; nav = e.state ?? { tab: nav.tab, sub: TOP[nav.tab] }; draw(); }); // the phone's own back gesture or button
$('btn-back').addEventListener('click', () => history.back());
for (const b of document.querySelectorAll('.tab')) {
  b.addEventListener('click', () => {
    wanted = null;
    if (b.dataset.tab === nav.tab) return;
    $('q').value = '';
    bibleFound = null;
    go({ tab: b.dataset.tab, sub: TOP[b.dataset.tab] });
  });
}

function setConnection(status) {
  const dot = $('dot');
  dot.dataset.status = status;
  dot.setAttribute('aria-label', { ok: 'Connected', wait: 'Connecting', lost: 'Connection lost' }[status]);
}

function row(index, className, parts) {
  const b = el('button', `row ${className}`);
  b.type = 'button';
  b.dataset.index = String(index);
  b.setAttribute('role', 'option');
  b.append(...parts);
  return b;
}
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const message = (text) => el('div', 'empty-list', text);

function show(title, subtitle, rows, lang = '', label = '') {
  $('title').textContent = title;
  $('title').lang = lang;
  $('subtitle').textContent = subtitle;
  $('list').setAttribute('aria-label', label || title);
  $('list').classList.remove('as-grid');
  $('list').replaceChildren(...rows);
}

// ----- events: which event the run sheet shows -----
// The button in the header leads to the events (run sheet) or to the Bible versions (Bible books).
$('btn-action').addEventListener('click', () => {
  if (nav.tab === 'run') go({ tab: 'run', sub: 'events' }, { push: true });
  else if (nav.tab === 'bible') go({ tab: 'bible', sub: 'versions' }, { push: true });
});

// Transliteration: songs and the Bible each have their own setting, kept on this phone. The output is not affected.
$('translit').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-mode]');
  const kind = translitKind();
  if (b && kind) { modes[kind] = b.dataset.mode; saveMode(kind); draw(); }
});
function translitKind() {
  if (!state) return null;
  if (nav.tab === 'songs' && nav.sub === 'slides') return 'song';
  if (nav.tab === 'bible' && nav.sub === 'verses') return 'bible';
  if (nav.tab === 'run' && nav.sub === 'slides') {
    const kind = state.items[state.shown]?.kind;
    return kind === 'song' ? 'song' : kind === 'bible' ? 'bible' : null;
  }
  return null;
}

// The size, color and weight chosen in the app's Settings for chords.
const CHORD_SIZE = { small: '0.65em', medium: '0.75em', large: '0.9em', xlarge: '1.05em' }; // the same as chord-style.js
const CHORD_COLOR = { accent: 'var(--accent-fg)', text: 'inherit', blue: 'var(--chord-blue)', green: 'var(--chord-green)', red: 'var(--chord-red)' };
const CHORD_WEIGHT = { bold: '700', medium: '500', regular: '400' };
function applyChordStyle(cs) {
  const root = document.documentElement.style;
  root.setProperty('--chord-size', CHORD_SIZE[cs?.size] ?? CHORD_SIZE.medium);
  root.setProperty('--chord-color', CHORD_COLOR[cs?.color] ?? CHORD_COLOR.accent);
  root.setProperty('--chord-weight', CHORD_WEIGHT[cs?.weight] ?? CHORD_WEIGHT.bold);
}

// The chord bar: Chords on or off for this phone, and the key of the song that is open.
function chordTarget() {
  if (!state) return null;
  if (nav.tab === 'songs' && nav.sub === 'slides') return { scope: 'songs', info: state.song?.info, slides: state.song?.slides };
  if (nav.tab === 'run' && nav.sub === 'slides' && state.items[state.shown]?.kind === 'song') return { scope: 'events', info: state.songInfo, slides: state.slides };
  return null;
}
function drawChordBar() {
  const target = chordTarget();
  const has = !!target?.info && !!target.slides?.some((s) => s.chords);
  $('chordbar').hidden = !has;
  if (!has) return;
  $('btn-chords').setAttribute('aria-pressed', String(chordsOn));
  const pick = $('key-select');
  const { keys, shift } = target.info;
  // The menu is only rebuilt when the keys change, so a picker that is open on the phone is not closed under the finger.
  if (pick.dataset.keys !== keys.map((k) => k.label).join('|')) {
    pick.replaceChildren(...keys.map((k) => { const o = el('option', '', `Key: ${k.label}`); o.value = k.value; return o; }));
    pick.dataset.keys = keys.map((k) => k.label).join('|');
  }
  pick.value = String(shift);
}
$('btn-chords').addEventListener('click', () => { chordsOn = !chordsOn; saveChords(); draw(); });
$('key-select').addEventListener('change', () => {
  const t = chordTarget();
  if (t) send('key', { scope: t.scope, id: t.info.id, semitones: Number($('key-select').value) });
});

function drawEvents() {
  const rows = (state.events ?? []).map((e, i) => {
    const name = el('span', 'grow', e.name);
    const detail = [e.date, plural(e.items, 'item', 'items')].filter(Boolean).join(' · ');
    const r = row(i, 'item', [name, el('span', 'detail', detail)]);
    const current = e.id === state.event?.id;
    r.classList.toggle('is-live', current);
    r.setAttribute('aria-selected', String(current));
    return r;
  });
  if (!rows.length) rows.push(message('No events yet. Create one in the app.'));
  show('Events', 'Choose one to run', rows, '', 'Events');
  $('list').children[(state.events ?? []).findIndex((e) => e.id === state.event?.id)]?.scrollIntoView({ block: 'nearest' });
}

// ----- run sheet -----
function drawRunItems() {
  const rows = state.items.map((it, i) => {
    // A section is a heading over the items that follow, not something to open.
    if (it.kind === 'section') {
      const head = el('div', 'section-head', it.title);
      head.setAttribute('role', 'presentation');
      if (it.color) head.dataset.color = it.color;
      if (it.lang) head.lang = it.lang;
      return head;
    }
    const title = el('span', 'grow', it.title);
    if (it.lang) title.lang = it.lang;
    const r = row(i, 'item', [el('span', 'tag', it.kind), title, el('span', 'chev', '›')]);
    const live = i === state.liveItem;
    r.classList.toggle('is-live', live);
    r.setAttribute('aria-selected', String(live));
    if (live) r.append(el('span', 'live-mark', 'On screen'));
    return r;
  });
  if (!rows.length) rows.push(message(state.event ? 'This run sheet is empty.' : 'Open an event in the app.'));
  show(state.event?.name ?? 'No event', state.event ? plural(state.items.filter((it) => it.kind !== 'section').length, 'item', 'items') : '', rows, '', 'Run sheet');
  $('list').children[state.liveItem]?.scrollIntoView({ block: 'nearest' });
}

// The text of a slide or verse, with its Latin transliteration under it (mode 'both') or in its place ('only').
function chordRows(lines, lang) {
  const wrap = el('span', 'chord-rows');
  for (const line of lines) {
    const row = el('span', 'cl');
    row.lang = lang ?? '';
    for (const seg of line) {
      const cell = el('span', 'cw');
      cell.append(el('span', 'chord', seg.c), el('span', 'ct', seg.t));
      row.append(cell);
    }
    wrap.append(row);
  }
  return wrap;
}

function fillText(box, s, mode) {
  if (chordsOn && s.chords && mode !== 'only') {
    box.append(chordRows(s.chords, s.lang));
    if ((mode === 'both') && s.latin) { const under = el('span', 'latin', s.latin); under.lang = 'en'; box.append(under); }
    return;
  }
  const latin = mode === 'both' || mode === 'only' ? s.latin : '';
  if (latin && mode === 'only') {
    const lines = latin.split('\n');
    box.textContent = s.text.split('\n').map((l, i) => lines[i] || l).join('\n');
    box.lang = 'en';
  } else if (latin) {
    const original = el('span', 'orig', s.text);
    original.lang = s.lang ?? '';
    const under = el('span', 'latin', latin);
    under.lang = 'en';
    box.append(original, under);
  } else {
    box.textContent = s.text;
    box.lang = s.lang ?? '';
  }
}

function slideRows(slides, liveIndex, kind, mode = 'off') {
  const rows = slides.map((s, i) => {
    const body = el('span', 'grow slide-text');
    fillText(body, s, mode);
    const head = s.cont ? el('span', 'part', '↳') : s.tag ? el('span', `tag tag-${s.kind || 'custom'}`, s.tag) : null;
    const r = row(i, kind, head ? [head, body] : [body]);
    r.classList.toggle('is-live', i === liveIndex);
    r.setAttribute('aria-selected', String(i === liveIndex));
    return r;
  });
  return rows.length ? rows : [message('Nothing to show here.')];
}

function drawRunSlides() {
  const item = state.items[state.shown];
  if (wanted && state.shown !== wanted.item) return show(item?.title ?? 'Slides', 'Opening', [message('Opening')], item?.lang ?? '');
  wanted = null;
  const slides = state.slides.map((s) => ({ ...s, lang: s.lang }));
  const kind = translitKind();
  show(item?.title ?? 'Slides', plural(slides.length, 'slide', 'slides'), slideRows(slides, state.shown === state.liveItem ? state.liveSlide : -1, 'slide', kind ? modes[kind] : 'off'), item?.lang ?? '', 'Slides');
  $('list').children[state.liveSlide]?.scrollIntoView({ block: 'nearest' });
}

// ----- songs -----
let songHits = null; // null until the first answer
let songQuery = '';
let searchToken = 0;
let searchTimer = 0;
let songsAsked = false;

async function searchSongs(q) {
  const mine = ++searchToken;
  try {
    const res = await fetch(`/api/songs?q=${encodeURIComponent(q)}`, { headers: { 'X-Token': token } });
    if (res.status === 403) { setToken(''); token = ''; showLogin('Sign in again.'); return; }
    const hits = await res.json();
    if (mine !== searchToken) return; // a newer search is on its way
    songHits = hits;
    songQuery = q;
    if (nav.tab === 'songs' && nav.sub === 'search') draw();
  } catch {
    setConnection('lost');
  }
}
// The one search box searches the songs or the Bible, whichever tab is open. It empties when the tab changes.
const searchNow = () => (nav.tab === 'songs' ? searchSongs : searchBible)($('q').value.trim());
$('q').addEventListener('input', () => {
  clearTimeout(searchTimer);
  if (nav.tab === 'bible') { // the Bible is searched only when Enter is pressed; emptying the box just clears the results
    if (!$('q').value.trim() && bibleFound) searchBible('');
    return;
  }
  searchTimer = setTimeout(searchNow, 250); // songs: one search when typing pauses
});
$('q').addEventListener('keydown', (e) => {
  if (e.key !== 'Enter') return;
  e.preventDefault();
  clearTimeout(searchTimer);
  searchNow();
  $('q').blur(); // closes the phone's keyboard so the results can be seen
});

function drawSongSearch() {
  if (!songsAsked) { songsAsked = true; searchSongs(''); }
  const rows = (songHits ?? []).map((h, i) => {
    const title = el('span', 'grow', h.title);
    title.lang = h.lang;
    const r = row(i, 'item', [title, el('span', 'chev', '›')]);
    r.classList.toggle('is-live', state.song?.id === h.id && state.song.liveSlide >= 0);
    return r;
  });
  if (songHits !== null && !rows.length) rows.push(message(songQuery ? 'No song found.' : 'There are no songs yet.'));
  if (songHits === null) rows.push(message('Loading'));
  show('Songs', songHits === null || songQuery ? '' : 'A to Z', rows, '', 'Songs');
}

function drawSongSlides() {
  const song = state.song;
  if (!song || song.id !== nav.songId) return show('Song', 'Opening', [message('Opening')]);
  show(song.title, plural(song.slides.length, 'slide', 'slides'), slideRows(song.slides.map((s) => ({ ...s, lang: song.lang })), song.liveSlide, 'slide', modes.song), song.lang, 'Slides');
  $('list').children[song.liveSlide]?.scrollIntoView({ block: 'nearest' });
}

// ----- Bible versions -----
function drawVersions() {
  const bible = state.bible;
  const chosen = bible.translations;
  const rows = bible.available.map((v, i) => {
    const mark = el('span', 'check', chosen.includes(v.id) ? '✓' : '');
    const name = el('span', 'grow', `${v.abbr}  ${v.name}`);
    name.lang = v.lang;
    const r = row(i, 'item', [mark, name]);
    r.setAttribute('aria-selected', String(chosen.includes(v.id)));
    r.setAttribute('aria-checked', String(chosen.includes(v.id)));
    r.classList.toggle('is-picked', chosen.includes(v.id));
    return r;
  });
  show('Bible versions', 'Choose up to three', rows.length ? rows : [message('No Bible is installed in the app.')], '', 'Bible versions');
}

// ----- Bible -----
let bibleFound = null; // null = no search; otherwise { query, hits: [...] | null while searching }
let bibleToken = 0;

async function searchBible(q) {
  const mine = ++bibleToken;
  const primary = state?.bible?.translations?.[0];
  if (!q || !primary) { bibleFound = null; draw(); return; }
  bibleFound = { query: q, hits: null };
  draw();
  try {
    const res = await fetch(`/api/bible?q=${encodeURIComponent(q)}&t=${encodeURIComponent(primary)}`, { headers: { 'X-Token': token } });
    if (res.status === 403) { setToken(''); token = ''; showLogin('Sign in again.'); return; }
    const found = res.ok ? await res.json() : { hits: [] };
    if (mine !== bibleToken) return; // a newer search is on its way
    if (found.reference) { openPlace(found.reference); return; }
    bibleFound = { query: q, hits: found.hits ?? [] };
    draw();
  } catch {
    setConnection('lost');
  }
}

// A reference such as "John 3:16" goes straight there: the verse is shown live, a chapter just opens.
function openPlace({ book, chapter, verse }) {
  bibleFound = null;
  $('q').value = '';
  if (verse != null) send('verse_live', { book, chapter, verse }); else send('chapter_open', { book, chapter });
  go({ tab: 'bible', sub: 'verses', book, chapter }, { push: true });
}

function drawBibleFound() {
  const lang = state.bible.lang;
  const rows = (bibleFound.hits ?? []).map((h, i) => {
    const text = el('span', 'grow slide-text', h.text);
    text.lang = lang;
    const ref = el('span', 'tag', h.label);
    ref.lang = lang;
    const r = row(i, 'slide', [ref, text]);
    r.classList.add('verse-row');
    return r;
  });
  if (bibleFound.hits === null) rows.push(message('Searching'));
  else if (!rows.length) rows.push(message('No verse found.'));
  show('Bible', bibleFound.hits?.length ? plural(bibleFound.hits.length, 'verse found', 'verses found') : '', rows, '', 'Verses found');
}

function drawBible() {
  const bible = state.bible;
  if (!bible) return show('Bible', '', [message('No Bible is installed in the app.')]);
  const lang = bible.lang;
  const book = bible.books.find((b) => b.usfm === nav.book);
  if (nav.sub === 'versions') return drawVersions();
  if (nav.sub === 'books' && bibleFound) return drawBibleFound();
  if (nav.sub === 'books') {
    const rows = bible.books.map((b, i) => {
      const name = el('span', 'grow', b.name);
      name.lang = lang;
      const r = row(i, 'item', [name, el('span', 'chev', '›')]);
      r.classList.toggle('is-live', bible.liveVerse >= 0 && bible.book === b.usfm);
      return r;
    });
    return show('Bible', bible.versions, rows, '', 'Books');
  }
  if (nav.sub === 'chapters' && book) {
    const rows = Array.from({ length: book.chapters }, (_, i) => {
      const r = row(i, 'chapter', [el('span', '', String(i + 1))]);
      r.classList.toggle('is-live', bible.liveVerse >= 0 && bible.book === book.usfm && bible.chapter === i + 1);
      return r;
    });
    show(book.name, plural(book.chapters, 'chapter', 'chapters'), rows, lang, 'Chapters');
    $('list').classList.add('as-grid');
    return undefined;
  }
  if (nav.sub === 'verses' && book) {
    if (bible.book !== nav.book || bible.chapter !== nav.chapter) return show(`${book.name} ${nav.chapter}`, 'Opening', [message('Opening')], lang);
    const rows = bible.verses.map((v, i) => {
      const text = el('span', 'grow slide-text');
      fillText(text, { ...v, lang }, modes.bible);
      const r = row(i, 'slide', [el('span', 'tag', String(v.num)), text]);
      r.classList.add('verse-row');
      r.dataset.verse = String(v.num);
      r.classList.toggle('is-live', i === bible.liveVerse);
      r.setAttribute('aria-selected', String(i === bible.liveVerse));
      return r;
    });
    show(`${book.name} ${nav.chapter}`, plural(bible.verses.length, 'verse', 'verses'), rows.length ? rows : [message('Nothing to show here.')], lang, 'Verses');
    $('list').children[bible.liveVerse]?.scrollIntoView({ block: 'nearest' });
    return undefined;
  }
  nav = { tab: 'bible', sub: 'books' }; // the book is not in this Bible (the versions changed)
  return drawBible();
}

function draw() {
  for (const b of document.querySelectorAll('.tab')) {
    const on = b.dataset.tab === nav.tab;
    b.setAttribute('aria-selected', String(on));
    b.tabIndex = on ? 0 : -1;
  }
  $('btn-back').hidden = nav.sub === TOP[nav.tab] || !$('preview').hidden;
  const action = nav.tab === 'run' && nav.sub === 'items' ? 'Events' : nav.tab === 'bible' && nav.sub === 'books' && state?.bible ? 'Versions' : '';
  $('btn-action').hidden = !action || !$('preview').hidden;
  $('btn-action').textContent = action;
  const kind = translitKind();
  $('translit').hidden = !kind;
  if (kind) for (const b of $('translit').querySelectorAll('button')) b.setAttribute('aria-checked', String(b.dataset.mode === modes[kind]));
  drawChordBar();
  const searching = (nav.tab === 'songs' && nav.sub === 'search') || (nav.tab === 'bible' && nav.sub === 'books' && !!state?.bible);
  $('search-row').hidden = !searching;
  const placeholder = nav.tab === 'bible' ? 'Words or a reference, then Enter' : 'Search songs';
  if ($('q').placeholder !== placeholder) { $('q').placeholder = placeholder; $('q').setAttribute('aria-label', placeholder); $('q').enterKeyHint = 'search'; }
  if (!state) return;
  $('btn-black').setAttribute('aria-pressed', String(!!state.black));
  drawPreview();
  if (nav.tab === 'run') (nav.sub === 'slides' ? drawRunSlides : nav.sub === 'events' ? drawEvents : drawRunItems)();
  else if (nav.tab === 'songs') (nav.sub === 'slides' ? drawSongSlides : drawSongSearch)();
  else drawBible();
}

$('list').addEventListener('click', (e) => {
  const r = e.target.closest('.row');
  if (!r || !state) return;
  const i = Number(r.dataset.index);
  if (nav.tab === 'run') {
    if (nav.sub === 'items') { wanted = { item: i }; send('open', { item: i }); go({ tab: 'run', sub: 'slides' }, { push: true }); }
    else if (nav.sub === 'events') { const e = state.events?.[i]; if (e) { send('event_open', { id: e.id }); history.back(); } }
    else send('live', { item: state.shown, slide: i });
  } else if (nav.tab === 'songs') {
    if (nav.sub === 'search') { const hit = songHits?.[i]; if (hit) { send('song_open', { id: hit.id }); go({ tab: 'songs', sub: 'slides', songId: hit.id }, { push: true }); } }
    else send('song_live', { id: state.song.id, slide: i });
  } else {
    const bible = state.bible;
    if (nav.sub === 'versions') {
      const v = bible.available[i];
      const now = bible.translations;
      const next = now.includes(v.id) ? now.filter((id) => id !== v.id) : [...now, v.id];
      if (next.length >= 1 && next.length <= 3) send('versions', { ids: next });
    } else if (nav.sub === 'books' && bibleFound) { const h = bibleFound.hits?.[i]; if (h) openPlace({ book: h.book, chapter: h.chapter, verse: h.verse }); }
    else if (nav.sub === 'books') go({ tab: 'bible', sub: 'chapters', book: bible.books[i].usfm }, { push: true });
    else if (nav.sub === 'chapters') { send('chapter_open', { book: nav.book, chapter: i + 1 }); go({ tab: 'bible', sub: 'verses', book: nav.book, chapter: i + 1 }, { push: true }); }
    else send('verse_live', { book: nav.book, chapter: nav.chapter, verse: Number(r.dataset.verse) });
  }
});

// ----- the audience preview, with a laser pointer and drawing -----
let monitor = null; // made the first time the preview is opened
let tool = 'laser';
let color = 'red';
let inkSlide; // the slide the lines on this phone's preview belong to
let inkLines = ''; // the lines the app last sent, as text, to see whether they changed
let audience = null; // what the audience sees, as the app last sent it
let touching = null; // { pointerId, stroke, point } while a finger is on the preview
let laserTimer = 0; // sends a resting pointer again, so the screens know the finger is still there

// Pictures are asked from this server, with the sign-in. (The app gives addresses of files on its computer.)
const FILE = /^(?:asset:\/\/localhost|http:\/\/asset\.localhost)\/(.+)$/;
function localize(v) {
  if (typeof v === 'string') return v.replace(FILE, (_, path) => `/file?p=${path}&t=${encodeURIComponent(token)}`);
  if (Array.isArray(v)) return v.map(localize);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, localize(x)]));
  return v;
}

function drawPreview() {
  if (!audience) return;
  // As on the screens, lines leave with their slide and come back with it. On the same slide they change when another
  // phone draws; while this one is drawing or still sending, its own picture is the newer one.
  const lines = JSON.stringify(audience.ink);
  const moved = audience.ink.key !== inkSlide;
  if (moved) { inkQueue.length = 0; stopTouch(); } // what was not sent yet belongs to the slide that left
  if (moved || (lines !== inkLines && !touching && !inkBusy)) {
    monitor?.ink(audience.ink);
    inkSlide = audience.ink.key;
    inkLines = lines;
  }
  if ($('preview').hidden || !monitor) return;
  $('screen').parentElement.style.setProperty('--aspect', String(audience.aspect));
  monitor.setAspect(audience.aspect);
  monitor.render(localize(audience.state), { animate: false });
  $('ink-note').textContent = audience.state.black ? 'The screen is black.'
    : audience.held ? 'The audience screen is not following what is live.'
    : audience.ink.key === null ? 'The text is hidden, so drawing is off.'
    : audience.ink.full ? 'This slide is full. Clear it to draw more.'
    : !audience.presenting ? 'No screen is presenting.' : '';
}
// Whether anything can be drawn on what the audience sees.
const canInk = () => !!audience && audience.ink.key !== null;

$('btn-preview').addEventListener('click', () => {
  const open = $('preview').hidden;
  $('preview').hidden = !open;
  $('app').classList.toggle('previewing', open);
  $('btn-preview').setAttribute('aria-pressed', String(open));
  if (open && !monitor) {
    monitor = createMonitor($('screen'));
    if (audience) monitor.ink(audience.ink); // lines drawn before this preview was opened
  } else if (!open) {
    endTouch();
  }
  draw();
});

// One request at a time, in order. Points made while one is on its way travel together in the next.
const inkQueue = [];
let inkBusy = false;
async function sendInk(message) {
  const op = { ...message, slide_key: inkSlide ?? undefined };
  monitor?.ink(op); // shown here at once
  const last = inkQueue[inkQueue.length - 1];
  if (op.op === 'laser' && last?.op === 'laser') inkQueue[inkQueue.length - 1] = op;
  else if (op.op === 'draw' && last?.op === 'draw' && last.stroke === op.stroke && last.points.length < 60) last.points.push(...op.points);
  else inkQueue.push({ ...op, points: op.points && [...op.points] });
  if (inkBusy) return;
  inkBusy = true;
  while (inkQueue.length) await send('ink', inkQueue.shift());
  inkBusy = false;
  drawPreview(); // lines that arrived meanwhile were waiting
}

function pointOf(e) {
  const box = $('screen').getBoundingClientRect();
  const fraction = (n) => Math.round(Math.min(1, Math.max(0, n)) * 10000) / 10000;
  return [fraction((e.clientX - box.left) / box.width), fraction((e.clientY - box.top) / box.height)];
}
// The screens drop a pointer they have not heard of for a while, so a resting one is sent again until it is lifted.
function holdLaser() {
  clearTimeout(laserTimer);
  laserTimer = setTimeout(() => {
    if (!touching || touching.stroke !== null) return;
    sendInk({ op: 'laser', points: [touching.point] });
    holdLaser();
  }, 5000);
}
function touchAt(e) {
  const point = pointOf(e);
  if (touching.stroke === null) {
    touching.point = point;
    sendInk({ op: 'laser', points: [point] });
    holdLaser();
  } else if (!audience.ink.full) {
    sendInk({ op: 'draw', stroke: touching.stroke, color, highlight: tool === 'highlight' || undefined, points: [point] });
  }
}
function stopTouch() {
  clearTimeout(laserTimer);
  touching = null;
}
function endTouch() {
  if (!touching) return;
  const pointing = touching.stroke === null;
  stopTouch();
  if (pointing) sendInk({ op: 'laser_off' });
  else drawPreview();
}
$('screen').addEventListener('pointerdown', (e) => {
  if (!e.isPrimary || e.button !== 0 || !canInk()) return;
  e.preventDefault();
  $('screen').setPointerCapture(e.pointerId);
  touching = { pointerId: e.pointerId, stroke: tool !== 'laser' ? crypto.getRandomValues(new Uint32Array(1))[0] : null };
  touchAt(e);
});
$('screen').addEventListener('pointermove', (e) => { if (touching?.pointerId === e.pointerId) touchAt(e); });
for (const type of ['pointerup', 'pointercancel']) $('screen').addEventListener(type, (e) => { if (touching?.pointerId === e.pointerId) endTouch(); });

function choose(attribute, value) {
  for (const b of $('preview').querySelectorAll(`button[data-${attribute}]`)) b.setAttribute('aria-checked', String(b.dataset[attribute] === value));
}
$('preview').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.tool) { tool = b.dataset.tool; choose('tool', tool); }
  // Choosing a color means drawing with it.
  if (b.dataset.color) { color = b.dataset.color; choose('color', color); if (tool === 'laser') { tool = 'draw'; choose('tool', tool); } }
});
$('btn-undo').addEventListener('click', () => { if (canInk()) sendInk({ op: 'undo' }); });
$('btn-clear').addEventListener('click', () => { if (canInk()) sendInk({ op: 'clear' }); });

// ----- the live feed -----
function connect() {
  $('login').hidden = true;
  $('app').hidden = false;
  draw();
  source?.close();
  setConnection('wait');
  source = new EventSource(`/events?t=${encodeURIComponent(token)}`);
  source.onopen = () => setConnection('ok');
  source.onmessage = (e) => {
    let data;
    try { data = JSON.parse(e.data); } catch { return; }
    if (data.audience) { audience = data.audience; drawPreview(); return; }
    state = data;
    applyChordStyle(state.chordStyle);
    setConnection('ok');
    draw();
  };
  source.onerror = () => {
    // The browser tries again by itself when the connection dropped. A refused sign-in (the PIN changed, or the app restarted) ends it for good.
    if (source.readyState === EventSource.CLOSED) { setToken(''); token = ''; showLogin('Sign in again.'); }
    else setConnection('lost');
  };
}

// ----- start: a link with ?pin= signs in by itself (for the OBS dock), then the PIN is taken out of the address -----
(async () => {
  const params = new URLSearchParams(location.search);
  const pin = params.get('pin');
  if (pin) {
    history.replaceState(null, '', location.pathname);
    try { await signIn(pin); } catch (err) { showLogin(err.message); return; }
  }
  if (token) connect();
  else showLogin();
})();
