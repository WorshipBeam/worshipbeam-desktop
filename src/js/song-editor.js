import * as api from './api.js';
import { openModal } from './components/modal.js';
import { createSelect } from './components/select.js';
import { canTransliterate, autoTransliterate } from './columns.js';
import { attachAutocomplete } from './components/autocomplete.js';
import { on } from './shortcuts.js';
import { placePopup } from './components/popup.js';
import { tagKind } from './slide-view.js';
import { el, button, field, input, textarea } from './components/form.js';
import { createLanguageSelect } from './components/language-select.js';
import { showError } from './components/error-dialog.js';
import { KEY_NAMES, normalizeKey } from './transpose.js';
import { createTextTools } from './song-text-tools.js';


// Stanza types. `label` is what is stored ("Verse" is numbered automatically by the backend).
const KINDS = [
  ['verse', 'Verse', 'Verse'],
  ['chorus', 'Chorus', 'Chorus'],
  ['prechorus', 'Pre-chorus', 'Pre-Chorus'],
  ['bridge', 'Bridge', 'Bridge'],
  ['tag', 'Tag', 'Tag'],
  ['intro', 'Intro', 'Intro'],
  ['outro', 'Outro', 'Outro'],
  ['ending', 'Ending', 'Ending'],
  ['custom', 'Custom', null],
  ['none', 'No label', null],
];
const DEFAULT_KEYS = { chorus: 'c', prechorus: 'p', bridge: 'b', tag: 't', intro: 'i', outro: 'o', ending: 'e' };

function kindOfLabel(label) {
  if (!label) return { kind: 'none', custom: '' };
  const l = label.toLowerCase();
  if (/^verse( \d+)?$/.test(l)) return { kind: 'verse', custom: '' };
  if (l === 'pre-chorus' || l === 'prechorus') return { kind: 'prechorus', custom: '' };
  const hit = KINDS.find(([k]) => k === l);
  return hit && hit[0] !== 'custom' && hit[0] !== 'none' ? { kind: hit[0], custom: '' } : { kind: 'custom', custom: label };
}

const TIME_SIGNATURES = ['2/4', '3/4', '4/4', '6/8', '12/8'];

// The service a link is on, named from its domain or a subdomain of it. The most specific comes first.
const LINK_SERVICES = [
  ['music.youtube.com', 'YouTube Music'], ['youtube.com', 'YouTube'], ['youtu.be', 'YouTube'],
  ['music.apple.com', 'Apple Music'], ['spotify.com', 'Spotify'], ['spotify.link', 'Spotify'],
  ['music.amazon.com', 'Amazon Music'], ['music.amazon.in', 'Amazon Music'],
  ['jiosaavn.com', 'JioSaavn'], ['soundcloud.com', 'SoundCloud'],
];

/** The service's name, else the domain; null when it is not a web address. */
function linkName(link) {
  if (!/^https?:\/\//.test(link)) return null;
  let host;
  try { host = new URL(link).hostname; } catch { return null; }
  if (!host) return null;
  const found = LINK_SERVICES.find(([domain]) => host === domain || host.endsWith(`.${domain}`));
  return found ? found[1] : host.replace(/^www\./, '');
}
const ROOTS = ['C', 'C#', 'Db', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
const QUALITIES = [['', 'Major'], ['m', 'Minor'], ['7', '7'], ['m7', 'Minor 7'], ['maj7', 'Major 7'], ['sus4', 'Sus 4'], ['sus2', 'Sus 2'], ['6', '6'], ['add9', 'Add 9'], ['dim', 'Diminished'], ['aug', 'Augmented']];

// Small popover with root + chord type pickers; inserts "[Am7]" at the caret of `ta`.
function openChordPicker(anchor, ta) {
  const start = ta.selectionStart;
  const end = ta.selectionEnd;
  const pop = el('div', 'popover');
  let root = 'C';
  let quality = '';
  const preview = el('div', 'chord-preview');
  const show = () => { preview.textContent = `[${root}${quality}]`; };
  const rootSel = createSelect({ label: 'Chord root', onChange: (v) => { root = v; show(); } });
  rootSel.setOptions(ROOTS.map((r) => ({ value: r, label: r })));
  rootSel.setValue(root);
  const qualSel = createSelect({ label: 'Chord type', onChange: (v) => { quality = v; show(); } });
  qualSel.setOptions(QUALITIES.map(([v, l]) => ({ value: v, label: l })));
  qualSel.setValue(quality);
  show();
  let off = () => {};
  const close = () => {
    off();
    document.removeEventListener('pointerdown', outside, true);
    pop.remove();
    ta.focus();
  };
  function outside(e) { if (!pop.contains(e.target) && !e.target.closest('.select-popup') && e.target !== anchor) close(); }
  const insert = () => {
    ta.setRangeText(`[${root}${quality}]`, start, end, 'end');
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    close();
  };
  pop.append(
    el('div', 'popover-title', 'Insert chord at the cursor'),
    rootSel.el,
    qualSel.el,
    preview,
    (() => {
      const row = el('div', 'popover-actions');
      row.append(button('Cancel', 'btn small', close), button('Insert', 'btn small primary', insert));
      return row;
    })(),
  );
  document.body.append(pop);
  placePopup(pop, anchor);
  document.addEventListener('pointerdown', outside, true);
  off = on('escape', () => { close(); return true; });
  pop.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.target.closest('.select-btn')) { e.preventDefault(); insert(); }
  });
  rootSel.el.focus();
}

// Add (song = null) or edit a song. onSaved(id) runs after a successful save.
// onDelete(song, closeEditor) lets the caller confirm and delete; it calls closeEditor once the song is gone.
const COMMON_TAGS = ['Praise', 'Worship', 'Thanksgiving', 'Prayer', 'Hope', 'Faith', 'Comfort', 'Christmas', 'Good Friday', 'Easter',
  'Holy Communion', 'Baptism', 'Wedding', 'Funeral', 'Dedication', 'Children', 'Second Coming'];

export async function openSongEditor({ song = null, defaultLang = '', text = '', onSaved, onDelete = null }) {
  const existing = await api.songLanguages();
  let lang = song?.lang ?? (defaultLang || existing[0] || 'ml');
  let dirty = false;
  let armed = false;
  let mode = 'cards'; // 'cards' | 'text'
  let closeDialog = () => {};
  const cards = [];

  const title = input('song-title', song?.title, 'Song title');
  const author = input('song-author', song?.author);
  const tags = input('song-tags', song?.tags?.split(',').join(', '), 'Hope, Funeral, Wedding…');
  // Both suggest what the library already uses; the tags also offer the common occasions.
  const links = input('song-links', song?.links?.split(',').join(', '), 'YouTube, Apple Music, Spotify… separated by commas');
  // Names each link as it is typed, and points out what is not one.
  const linksHint = el('div', 'form-hint');
  const readLinks = () => links.value.split(/[\s,]+/).filter(Boolean);
  const showLinks = () => { linksHint.textContent = readLinks().map((l) => linkName(l) ?? `Not a link: ${l}`).join(' · '); };
  links.addEventListener('input', showLinks);
  showLinks();
  const authorList = attachAutocomplete(author, { label: 'Writers' });
  const tagList = attachAutocomplete(tags, { label: 'Tags', multi: true, options: COMMON_TAGS });
  api.songAuthors().then((used) => authorList.setOptions(used)).catch(() => {});
  api.songTags().then((used) => {
    const has = new Set(used.map((t) => t.toLowerCase()));
    tagList.setOptions([...used, ...COMMON_TAGS.filter((t) => !has.has(t.toLowerCase()))]);
  }).catch(() => {});
  // The musical key is chosen from a menu, so the Key menu and the chord spelling can always read it.
  const key = (() => {
    let value = normalizeKey(song?.key);
    const select = createSelect({ label: 'Musical key', onChange: (v) => { value = v; markDirty(); } });
    const options = [{ value: '', label: 'No key' }, ...KEY_NAMES.map((k) => ({ value: k, label: k }))];
    if (value && !KEY_NAMES.includes(value)) options.push({ value, label: `${value} (as typed)` }); // never lose a key that cannot be read
    select.setOptions(options);
    select.setValue(value);
    return { el: select.el, get value() { return value; } };
  })();
  const tempo = input('song-tempo', song?.tempo, 'BPM');
  tempo.inputMode = 'numeric';
  tempo.maxLength = 3;
  const timeSignature = (() => {
    let value = song?.time_signature ?? '';
    const select = createSelect({ label: 'Time signature', onChange: (v) => { value = v; markDirty(); } });
    const values = TIME_SIGNATURES.includes(value) || !value ? TIME_SIGNATURES : [...TIME_SIGNATURES, value];
    select.setOptions([{ value: '', label: 'None' }, ...values.map((v) => ({ value: v, label: v }))]);
    select.setValue(value);
    return { el: select.el, get value() { return value; } };
  })();
  const langSelect = createLanguageSelect({
    label: 'Language',
    value: lang,
    existing,
    onChange: (v) => { lang = v; applyLang(); markDirty(); },
  });

  const note = el('div', 'form-hint');
  const cardsBox = el('div', 'cards');
  const addBar = el('div', 'add-bar');
  const textArea = textarea('text-mode', '');
  textArea.id = 'song-text';
  textArea.setAttribute('aria-label', 'Song text');
  const textHint = el(
    'div', 'form-hint',
    'Start a slide with #Verse 1, #Chorus or #Bridge @b to label it (@x sets the hotkey). ' +
    'Chords go inline like [C]word, and pasting a chord sheet (chords above the words, or ChordPro) converts it. Lines starting with ~ are a transliteration. Separate slides with a blank line.',
  );
  const textView = el('div', 'text-view');
  textView.append(createTextTools(textArea), textArea, textHint);
  textView.hidden = true;
  const cardsView = el('div', 'cards-view');
  cardsView.append(cardsBox, addBar);

  function markDirty() {
    dirty = true;
    armed = false;
    note.textContent = '';
  }
  for (const e of [title, author, tags, links, tempo]) e.addEventListener('input', markDirty);
  textArea.addEventListener('input', markDirty);
  textArea.addEventListener('paste', async (e) => {
    const text = e.clipboardData?.getData('text') ?? '';
    if (!text.includes('\n')) return;
    e.preventDefault();
    const range = { start: textArea.selectionStart, end: textArea.selectionEnd };
    const converted = await convertPaste(text);
    insertAt(textArea, converted, range);
    if (converted !== text) note.textContent = 'Chords moved into the words.';
  });

  function applyLang() {
    textArea.lang = lang;
    for (const c of cards) { c.lyrics.lang = lang; c.tlText.lang = 'en'; if (c.tlOpen) refreshAuto(c); }
  }

  // ----- cards -----
  const labelOf = (c) => KINDS.find(([k]) => k === c.kind)?.[2] ?? (c.kind === 'custom' ? c.custom.value.trim() || null : null);
  const stanzas = () => cards.map((c) => ({ label: labelOf(c), key: c.hotkey.value.trim() || null, lyrics: c.lyrics.value, translit: ownTl(c) || null }));

  function renumber() {
    let verse = 0;
    cards.forEach((c, i) => {
      if (c.kind === 'verse') verse++;
      c.number.textContent = c.kind === 'verse' ? String(verse) : '';
      c.el.dataset.kind = tagKind(labelOf(c) ?? 'custom');
      c.hotkey.placeholder = (c.kind === 'verse' ? (verse <= 9 ? String(verse) : '') : DEFAULT_KEYS[c.kind] ?? '');
      c.custom.hidden = c.kind !== 'custom';
      c.up.disabled = i === 0;
      c.down.disabled = i === cards.length - 1;
    });
  }

  function layout() {
    cardsBox.replaceChildren(...cards.map((c) => c.el));
    renumber();
  }

  const fitRows = (ta) => { ta.rows = Math.max(3, Math.min(14, ta.value.split('\n').length + 1)); };

  // The automatic Latin spelling of the lyrics, kept in the search index so the song can be found by typing it.
  async function autoSearchText(body) {
    if (!canTransliterate(lang)) return null;
    const slides = await api.previewSlides(body);
    return slides.flatMap((s) => s.text.split('\n')).filter(Boolean).map((l) => autoTransliterate(l, lang)).join('\n');
  }

  // A slide's transliteration box holds the automatic spelling until it is typed in. Only what was typed is saved
  // with the song (as `~` lines), so an untouched box keeps following the lyrics.
  const ownTl = (c) => (c.manual ? c.tlText.value : '');

  function showTlState(c) {
    c.tlText.classList.toggle('auto', !c.manual);
    c.tlHint.textContent = c.manual ? 'Your own version. Clear the box to go back to automatic.'
      : canTransliterate(lang) ? 'Automatic. Type in the box to correct it.'
        : "Automatic transliteration isn't available for this language. Type the Latin spelling.";
  }

  async function refreshAuto(c) {
    showTlState(c);
    if (c.manual) return;
    const run = ++c.tlRun;
    let latin = '';
    if (canTransliterate(lang)) {
      const slides = await api.previewSlides(c.lyrics.value.replace(/\n[ \t]*\n/g, '\n'));
      latin = slides.map((s) => s.text).join('\n').split('\n').filter(Boolean).map((l) => autoTransliterate(l, lang)).join('\n');
    }
    if (run !== c.tlRun || c.manual) return; // typed in, or asked again, while waiting
    const box = c.tlText;
    if (box.value === latin) return;
    const { selectionStart, selectionEnd } = box;
    box.value = latin;
    // Clicked into while this was being made: the cursor stays where it was put.
    if (document.activeElement === box) box.setSelectionRange(selectionStart, selectionEnd);
    fitRows(box);
  }

  function makeCard(init = {}) {
    const c = { kind: init.kind ?? 'verse', tlOpen: !!init.translit, manual: !!init.translit, tlRun: 0 };
    c.el = el('div', 'card');

    const kindSel = createSelect({ label: 'Slide type', onChange: (v) => { c.kind = v; markDirty(); renumber(); if (v === 'custom') c.custom.focus(); } });
    kindSel.setOptions(KINDS.map(([value, label]) => ({ value, label })));
    kindSel.setValue(c.kind);
    c.number = el('span', 'card-number');
    c.custom = input('', init.custom ?? '', 'Name, e.g. Interlude');
    c.custom.classList.add('card-custom');
    c.custom.setAttribute('aria-label', 'Slide name');
    c.hotkey = el('input', 'input card-key');
    c.hotkey.maxLength = 1;
    c.hotkey.value = init.key ?? '';
    c.hotkey.autocomplete = 'off';
    c.hotkey.setAttribute('aria-label', 'Hotkey: press this key to show this slide');
    c.hotkey.title = 'Hotkey: press this key to show this slide';
    const keyWrap = el('label', 'card-keywrap');
    keyWrap.append(el('span', 'hint', 'Key'), c.hotkey);

    const tools = el('div', 'card-tools');
    c.up = button('Up', 'btn small', () => move(c, -1));
    c.down = button('Down', 'btn small', () => move(c, 1));
    tools.append(c.up, c.down, button('Duplicate', 'btn small', () => duplicate(c)), button('Remove', 'btn small', () => remove(c)));
    const head = el('div', 'card-head');
    head.append(kindSel.el, c.number, c.custom, keyWrap, tools);

    c.lyrics = textarea('card-lyrics', init.lyrics);
    c.lyrics.lang = lang;
    c.lyrics.setAttribute('aria-label', 'Lyrics of this slide');
    c.lyrics.placeholder = 'Type or paste the lyrics. Pasting a whole song splits it into slides.';
    fitRows(c.lyrics);

    const foot = el('div', 'card-foot');
    const chordBtn = button('Add chord', 'btn small', () => openChordPicker(chordBtn, c.lyrics), 'Insert a chord at the cursor');
    c.tlToggle = button('Transliteration', 'btn small', () => toggleTl(c));
    c.tlToggle.setAttribute('aria-expanded', 'false');
    foot.append(chordBtn, c.tlToggle);

    c.tl = el('div', 'card-tl');
    c.tlText = textarea('card-translit', init.translit);
    c.tlText.lang = 'en';
    c.tlText.setAttribute('aria-label', 'Transliteration of this slide');
    c.tlText.placeholder = 'Latin spelling of this slide';
    c.tlHint = el('span', 'hint');
    c.tl.append(c.tlText, c.tlHint);
    c.tl.hidden = true;

    c.el.append(head, c.lyrics, foot, c.tl);

    for (const t of [c.lyrics, c.tlText, c.custom, c.hotkey]) t.addEventListener('input', markDirty);
    c.lyrics.addEventListener('input', () => fitRows(c.lyrics));
    c.tlText.addEventListener('input', () => {
      c.manual = !!c.tlText.value.trim();
      showTlState(c);
      fitRows(c.tlText);
    });
    c.tlText.addEventListener('change', () => { if (!c.manual) refreshAuto(c); }); // cleared: automatic again
    c.lyrics.addEventListener('change', () => { if (c.tlOpen) refreshAuto(c); }); // fires when leaving the box
    // A blank line (Enter on an empty line) ends the slide: what follows goes into a new slide of the same type, as in the Text tab.
    c.lyrics.addEventListener('input', (e) => {
      if (e.inputType !== 'insertLineBreak') return;
      const ta = c.lyrics;
      const at = ta.selectionStart;
      const head = ta.value.slice(0, at);
      // Enter at the end of a line in the middle of the lyrics leaves the caret on an empty line already (a blank line),
      // so that splits at once; at the very end it takes a second Enter, so a new line can still be typed.
      const blankAbove = /\n[ \t]*\n$/.test(head);
      const blankHere = head.endsWith('\n') && ta.value[at] === '\n';
      if (!blankAbove && !blankHere) return;
      if (c.manual) return; // its transliteration covers the whole slide and cannot be divided here
      const before = head.replace(/\s+$/, '');
      if (!before) { ta.value = ta.value.slice(at); ta.setSelectionRange(0, 0); fitRows(ta); return; }
      const rest = ta.value.slice(at).replace(/^\s+/, '');
      ta.value = before;
      fitRows(ta);
      if (c.tlOpen) refreshAuto(c);
      const next = addCard({ kind: c.kind, custom: c.custom.value, key: '', lyrics: rest }, c);
      next.lyrics.focus();
      next.lyrics.setSelectionRange(0, 0);
    });
    // Backspace at the very start of a slide joins it to the one above (the opposite of a blank line splitting it).
    // A slide with a hotkey or its own transliteration, or of another type, stays, so nothing is lost without asking.
    c.lyrics.addEventListener('keydown', (e) => {
      const ta = c.lyrics;
      if (e.key !== 'Backspace' || e.isComposing || ta.selectionStart !== 0 || ta.selectionEnd !== 0) return;
      const i = cards.indexOf(c);
      const prev = cards[i - 1];
      if (i < 1 || c.hotkey.value.trim() || c.manual) return;
      if (c.kind !== prev.kind || (c.kind === 'custom' && c.custom.value.trim() !== prev.custom.value.trim())) return; // a different type would be lost
      e.preventDefault();
      const end = prev.lyrics.value.replace(/\s+$/, '').length;
      const rest = ta.value.replace(/^\s+/, '');
      cards.splice(i, 1);
      layout();
      markDirty();
      insertAt(prev.lyrics, rest ? `${end ? '\n' : ''}${rest}` : '', { start: end, end: prev.lyrics.value.length });
      const join = end ? end + 1 : 0;
      prev.lyrics.setSelectionRange(join, join);
      fitRows(prev.lyrics);
      if (prev.tlOpen) refreshAuto(prev);
    });
    c.lyrics.addEventListener('paste', (e) => {
      const text = e.clipboardData?.getData('text') ?? '';
      if (!text.includes('\n')) return;
      e.preventDefault();
      pasteLyrics(c, text);
    });
    if (c.tlOpen) openTl(c);
    return c;
  }

  function openTl(c) {
    c.tlOpen = true;
    c.tl.hidden = false;
    c.tlToggle.setAttribute('aria-expanded', 'true');
    fitRows(c.tlText);
    refreshAuto(c);
  }
  function toggleTl(c) {
    if (c.tlOpen) {
      c.tlOpen = false;
      c.tl.hidden = true;
      c.tlToggle.setAttribute('aria-expanded', 'false');
    } else {
      openTl(c);
    }
  }

  function addCard(init, after = null) {
    const c = makeCard(init);
    const at = after ? cards.indexOf(after) + 1 : cards.length;
    cards.splice(at, 0, c);
    layout();
    markDirty();
    return c;
  }
  function move(c, d) {
    const i = cards.indexOf(c);
    cards.splice(i, 1);
    cards.splice(i + d, 0, c);
    layout();
    markDirty();
    c.lyrics.focus();
  }
  function duplicate(c) {
    const copy = addCard({ kind: c.kind, custom: c.custom.value, key: '', lyrics: c.lyrics.value, translit: ownTl(c) }, c);
    copy.lyrics.focus();
  }
  function remove(c) {
    const i = cards.indexOf(c);
    cards.splice(i, 1);
    if (!cards.length) cards.push(makeCard());
    layout();
    markDirty();
    (cards[Math.min(i, cards.length - 1)]).lyrics.focus();
  }

  function cardsFromSlides(slides) {
    cards.length = 0;
    for (const s of slides) {
      const { kind, custom } = kindOfLabel(s.label);
      cards.push(makeCard({ kind, custom, key: s.custom_key ?? '', lyrics: s.raw, translit: s.translit ?? '' }));
    }
    if (!cards.length) cards.push(makeCard());
    layout();
  }

  // Pasting several paragraphs (or text with # tags) fills the card and adds one new card per slide.
  // The text of a paste with its chords moved into the words. If that fails the paste goes in as it was, so nothing is lost.
  async function convertPaste(text) {
    try {
      return await api.convertChords(text);
    } catch (e) {
      showError(e);
      return text;
    }
  }

  // Puts text where the caret was when the paste happened (the caret may have moved while the text was converted), the
  // way typing does, so Undo still works.
  function insertAt(ta, text, { start, end }) {
    ta.focus();
    ta.setSelectionRange(start, end);
    if (document.execCommand('insertText', false, text)) return;
    ta.setRangeText(text, start, end, 'end');
    ta.dispatchEvent(new Event('input', { bubbles: true }));
  }

  // A pasted chord sheet (chords above the words, or ChordPro) becomes inline chords. A whole song splits into slides.
  async function pasteLyrics(c, text) {
    const range = { start: c.lyrics.selectionStart, end: c.lyrics.selectionEnd };
    const converted = await convertPaste(text);
    if (/\n[ \t]*\n/.test(converted.replace(/\r\n/g, '\n'))) return pasteSong(c, converted);
    insertAt(c.lyrics, converted, range);
    if (converted !== text) note.textContent = 'Chords moved into the words.';
    return undefined;
  }

  async function pasteSong(c, text) {
    const slides = await api.previewSlides(text);
    if (!slides.length) return;
    const made = slides.map((s) => {
      const parsed = s.label ? kindOfLabel(s.label) : { kind: 'verse', custom: '' };
      return { ...parsed, key: s.custom_key ?? '', lyrics: s.raw, translit: s.translit ?? '' };
    });
    const empty = !c.lyrics.value.trim();
    let after = c;
    made.forEach((init, i) => {
      if (i === 0 && empty) {
        c.lyrics.value = init.lyrics;
        fitRows(c.lyrics);
        c.tlText.value = init.translit;
        c.manual = !!init.translit;
        if (c.manual || c.tlOpen) openTl(c);
      } else {
        after = addCard(init, after);
      }
    });
    markDirty();
    note.textContent = `Split into ${slides.length} slides. Check the types and move them around if needed.`;
  }

  // ----- add bar -----
  const moreSel = createSelect({
    label: 'Add another kind of slide',
    placeholder: 'More',
    onChange: (v) => { moreSel.setValue(''); addAndFocus(v); },
  });
  moreSel.setOptions(KINDS.filter(([k]) => !['verse', 'chorus', 'bridge'].includes(k)).map(([value, label]) => ({ value, label: value === 'none' ? 'Unlabeled slide' : label })));
  const addAndFocus = (kind) => {
    const c = addCard({ kind });
    (kind === 'custom' ? c.custom : c.lyrics).focus();
    c.el.scrollIntoView({ block: 'nearest' });
  };
  addBar.append(
    el('span', 'hint', 'Add slide:'),
    button('Verse', 'btn small', () => addAndFocus('verse')),
    button('Chorus', 'btn small', () => addAndFocus('chorus')),
    button('Bridge', 'btn small', () => addAndFocus('bridge')),
    moreSel.el,
  );

  // ----- view switch (slides <-> plain text) -----
  const tabs = el('div', 'tabs mode-tabs');
  tabs.setAttribute('role', 'tablist');
  const tabCards = button('Slides', 'tab', () => setMode('cards'));
  const tabText = button('Text', 'tab', () => setMode('text'), 'Edit the whole song as plain text');
  for (const t of [tabCards, tabText]) t.setAttribute('role', 'tab');
  tabs.append(tabCards, tabText);

  async function setMode(next) {
    if (next === mode) return;
    if (next === 'text') textArea.value = await api.composeBody(stanzas());
    else cardsFromSlides(await api.previewSlides(textArea.value));
    mode = next;
    cardsView.hidden = next !== 'cards';
    textView.hidden = next !== 'text';
    tabCards.setAttribute('aria-selected', String(next === 'cards'));
    tabText.setAttribute('aria-selected', String(next === 'text'));
    (next === 'text' ? textArea : cards[0].lyrics).focus();
  }

  // ----- initial content -----
  if (song) cardsFromSlides(song.slides);
  else cards.push(makeCard());
  layout();
  textArea.lang = lang;
  tabCards.setAttribute('aria-selected', 'true');
  tabText.setAttribute('aria-selected', 'false');
  // Text from outside (the web window) starts in the Text tab, where a blank line already separates the slides.
  if (text && !song) {
    textArea.value = text;
    mode = 'text';
    cardsView.hidden = true;
    textView.hidden = false;
    tabCards.setAttribute('aria-selected', 'false');
    tabText.setAttribute('aria-selected', 'true');
    dirty = true;
  }

  async function save(close) {
    if (!title.value.trim()) { title.focus(); showError('Give the song a title.'); return; }
    const hasLyrics = mode === 'text' ? textArea.value.trim() : cards.some((c) => c.lyrics.value.trim());
    if (!hasLyrics) {
      (mode === 'text' ? textArea : cards[0].lyrics).focus();
      showError('Add some lyrics.');
      return;
    }
    const bpm = tempo.value.trim() ? Number(tempo.value) : null;
    if (bpm !== null && !(Number.isInteger(bpm) && bpm >= 30 && bpm <= 300)) {
      tempo.focus();
      showError('Tempo is a number from 30 to 300.');
      return;
    }
    const notLink = readLinks().find((l) => !linkName(l));
    if (notLink) {
      links.focus();
      showError(`Links start with https:// or http://. Check "${notLink}".`);
      return;
    }
    const payload = { links: links.value, title: title.value, lang, author: author.value, key: key.value, tempo: bpm, time_signature: timeSignature.value, tags: tags.value };
    if (mode === 'text') payload.body = textArea.value;
    else payload.stanzas = stanzas();
    try {
      // The Latin spelling only helps search, so a failure to make it never stops the song from being saved.
      payload.search_extra = await autoSearchText(mode === 'text' ? payload.body : await api.composeBody(payload.stanzas)).catch(() => null);
      const id = song ? song.id : await api.createSong(payload);
      if (song) await api.updateSong(song.id, payload);
      dirty = false;
      close();
      onSaved(id);
    } catch (e) {
      showError(e);
    }
  }

  closeDialog = openModal({
    onClose: () => { authorList.destroy(); tagList.destroy(); },
    title: song ? 'Edit song' : 'New song',
    wide: true,
    // Escape or a backdrop click with unsaved changes needs a second press.
    canClose() {
      if (!dirty || armed) return true;
      armed = true;
      note.textContent = 'Unsaved changes. Press Escape again to discard them.';
      return false;
    },
    build(bodyEl) {
      const row = el('div', 'field-row four');
      const langWrap = el('div', 'field');
      langWrap.append(el('label', '', 'Language'), langSelect.el);
      const keyWrap = el('div', 'field');
      keyWrap.append(el('label', '', 'Musical key'), key.el);
      const timeWrap = el('div', 'field');
      timeWrap.append(el('label', '', 'Time signature'), timeSignature.el);
      row.append(langWrap, keyWrap, field('Tempo', 'song-tempo', tempo), timeWrap);
      const modeRow = el('div', 'mode-row');
      modeRow.append(el('span', 'hint', 'Lyrics'), tabs);
      bodyEl.append(field('Title', 'song-title', title), field('Author', 'song-author', author), field('Tags', 'song-tags', tags), field('Links', 'song-links', links), linksHint, row, modeRow, cardsView, textView, note);
      bodyEl.addEventListener('keydown', (e) => {
        if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); save(closeDialog); }
      });
      title.focus();
    },
    actions: [
      ...(song && onDelete
        ? [{ label: 'Delete', danger: true, left: true, onClick: () => onDelete(song, () => { dirty = false; closeDialog(); }) }]
        : []),
      { label: 'Cancel', onClick: (close) => close() },
      { label: 'Save', primary: true, onClick: save },
    ],
  });
}
