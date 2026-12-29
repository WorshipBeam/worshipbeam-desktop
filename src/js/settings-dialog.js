import { openModal } from './components/modal.js';
import { createSelect } from './components/select.js';
import { createTabs } from './components/tabs.js';
import { confirmDialog, el, toggle } from './components/form.js';
import { createHelp } from './components/help.js';
import { getRemote } from './remote-host.js';
import { makeQr, drawQr } from './qr.js';
import { getThemePref, setThemePref } from './desktop.js';
import { resetThemes, resetSettings } from './reset.js';
import { openBibleDownloads } from './bible-library.js';
import { createDiagnosticsSection } from './error-log.js';
import { createOutputSettings, updateDisplay, CHORD_SIZES, CHORD_COLORS, CHORD_WEIGHTS } from './display.js';
import { createFontSelect } from './components/font-select.js';
import { languageName } from './components/form.js';
import { openSongExport } from './song-export.js';
import { SCRIPT_OF, sampleText } from './fonts.js';
import { openLanguagePicker } from './components/language-select.js';
import { getJson, setJson, livePreviewOn, setPref } from './prefs.js';
import * as api from './api.js';
import { autoCheckOn, setAutoCheck, betaOn, setBeta, checkForUpdates, installUpdate, shownVersion } from './updates.js';
import { renderLines, setLanguageStyles } from './render.js';
import { showError } from './components/error-dialog.js';
import { icon } from './icons.js';

// Reset options. Each asks first and says what changes and what is kept.
function resetSection(store, themeSelect) {
  const status = el('div', 'form-hint');
  const THEMES = 'All themes go back to the originals (Default, Boxed, Lower third, Lower third on green screen, Side panel). Custom themes and your edits are deleted, and events and run-sheet items that used a theme go back to the default theme.';
  const SETTINGS = 'The default background, the background fade, the fonts by language, Live on select, the Chords toggle and how chords look, light or dark mode, pane sizes, the languages you added, and which event was used last.';
  const KEPT = 'Songs, the Bible, events and run sheets, and imported media are never touched. Each item\'s own background and transition stay as they are.';

  function entry(title, text, label, run, steps) {
    const wrap = el('div', 'reset-row');
    const head = el('div', 'form-section', title);
    const btn = el('button', 'btn', label);
    btn.type = 'button';
    btn.addEventListener('click', async () => {
      status.textContent = '';
      const ok = await confirmDialog({
        openModal,
        title: label,
        confirmLabel: 'Reset',
        build(body) {
          const reset = el('div', 'confirm-text');
          reset.append(el('strong', '', 'Will be reset: '), steps.join(' '));
          const kept = el('div', 'confirm-text');
          kept.append(el('strong', '', 'Not touched: '), KEPT);
          body.append(reset, kept);
        },
      });
      if (!ok) return;
      try {
        await run();
        themeSelect.setValue(getThemePref());
        status.textContent = 'Done.';
      } catch (e) {
        showError(e);
      }
    });
    wrap.append(head, el('div', 'hint', text), btn);
    return wrap;
  }

  return [
    el('div', 'hint', 'Each reset asks first and says what changes. Songs, the Bible, events and media are never touched.'),
    entry('Themes', 'Put the themes back to how they came.', 'Reset themes', () => resetThemes(store), [THEMES]),
    entry('Other settings', 'Put display and layout preferences back to the start.', 'Reset settings', async () => resetSettings(store), [SETTINGS]),
    entry('Both', 'A factory reset of how the app looks and behaves, keeping all your data.', 'Reset themes and settings', async () => { await resetThemes(store); resetSettings(store); }, [THEMES, SETTINGS]),
    status,
  ];
}

// `help` (optional): a "?" next to the label with this text.
function settingRow(label, control, help = null) {
  const row = el('div', 'setting-row');
  const name = el('span', 'setting-label', label);
  if (help) name.append(createHelp(help));
  row.append(name, control);
  return row;
}

// A section heading, with a "?" for what the section is about.
function heading(title, help = null) {
  const h = el('div', 'form-section', title);
  if (help) h.append(createHelp(help));
  return h;
}

// The running version, a check button, the automatic check, and a newer version if one was found.
function updatesSection(store) {
  const version = el('span', 'hint', '');
  Promise.all([api.getAppVersion(), api.getAppBuild().catch(() => 0)]).then(([v, b]) => { version.textContent = `WorshipBeam ${shownVersion(v, b)}`; }).catch(() => {});
  const status = el('div', 'update-status');
  const show = (result) => {
    status.replaceChildren();
    const info = result?.info ?? store.get().update;
    const line = (kind, name, text) => {
      const row = el('div', `update-line ${kind}`);
      row.append(icon(name, 16), el('span', '', text));
      return row;
    };
    if (result?.state === 'current') status.append(line('ok', 'circle-check', `You are up to date (version ${shownVersion(info.current, info.current_build)}).`));
    else if (result?.state === 'none') status.append(line('info', 'info', 'No update has been published yet.'));
    else if (result?.state === 'offline') status.append(line('warn', 'triangle-alert', 'Could not reach worshipbeam.com. Check the internet connection and try again.'));
    const found = store.get().update;
    if (found) {
      const box = el('div', 'update-box');
      const head = el('div', 'update-head');
      head.append(icon('download', 16), el('strong', '', `Version ${shownVersion(found.version, found.build)}${found.channel === 'beta' ? ' (beta)' : ''} is available`), found.released ? el('span', 'hint', `(${found.released})`) : '');
      box.append(head);
      if (found.notes) box.append(el('div', 'update-notes', found.notes));
      if (found.channel === 'beta') {
        const warn = el('div', 'update-line warn');
        warn.append(icon('triangle-alert', 16), el('span', '', 'This is a beta. Try it during the week, not before a service.'));
        box.append(warn);
      }
      box.append(el('div', 'hint', found.installable ? 'WorshipBeam downloads it, installs it and restarts. Your songs, events, themes and settings are kept.' : 'Close WorshipBeam, then open the downloaded installer. Your songs, events, themes and settings are kept.'));
      const link = found.download ?? found.page;
      if (found.installable) {
        const go = el('button', 'btn primary', 'Update and restart');
        go.type = 'button';
        go.addEventListener('click', () => installUpdate(store));
        box.append(go);
      } else if (link) {
        const go = el('button', 'btn primary', 'Download');
        go.type = 'button';
        go.addEventListener('click', () => api.openDownload(link).catch(() => {}));
        box.append(go);
      }
      status.append(box);
    }
  };
  const check = el('button', 'btn', 'Check for updates');
  check.type = 'button';
  let checking = 0;
  const runCheck = async () => {
    checking++;
    check.disabled = true;
    status.replaceChildren(el('div', 'hint', 'Checking…'));
    const result = await checkForUpdates(store);
    if (--checking === 0) { show(result); check.disabled = false; } // the last check running shows the answer
  };
  check.addEventListener('click', runCheck);
  const auto = createSelect({ label: 'Check for updates automatically', onChange: (v) => setAutoCheck(v === 'on') });
  auto.setOptions([{ value: 'on', label: 'Once a day' }, { value: 'off', label: 'Never' }]);
  auto.setValue(autoCheckOn() ? 'on' : 'off');
  const beta = createSelect({
    label: 'Beta versions',
    onChange: async (v) => {
      if (v === 'on') {
        const ok = await confirmDialog({
          openModal,
          title: 'Turn on beta versions?',
          confirmLabel: 'Turn on',
          danger: false,
          build(body) {
            body.append(el('div', 'confirm-text', 'Beta versions are still being checked and may have problems. Do not use one in a live service until you have tried it on your own setup.'));
            body.append(el('div', 'hint', 'If you use WorshipBeam on weekends, try a beta during the week, not on Sunday morning.'));
          },
        });
        if (!ok) { beta.setValue('off'); return; }
      }
      setBeta(v === 'on');
      runCheck();
    },
  });
  beta.setOptions([{ value: 'off', label: 'Off' }, { value: 'on', label: 'On' }]);
  beta.setValue(betaOn() ? 'on' : 'off');
  show(null);
  return [
    el('div', 'form-section', 'Updates'),
    settingRow('Version', version),
    settingRow('Automatic check', auto.el),
    settingRow('Beta versions', beta.el),
    el('div', 'hint', 'Get new versions early. They may still have problems, so try them during the week, not before a service.'),
    check,
    status,
  ];
}

function pageGeneral(store) {
  const theme = createSelect({ label: 'Color mode', onChange: setThemePref });
  theme.setOptions([
    { value: 'system', label: 'Match system' },
    { value: 'light', label: 'Light' },
    { value: 'dark', label: 'Dark' },
  ]);
  theme.setValue(getThemePref());
  return {
    // After "Reset settings" the controls are put back to their saved values.
    select: { setValue(v) { theme.setValue(v); } },
    nodes: [
      el('div', 'form-section', 'Appearance'),
      settingRow('Color mode', theme.el, 'How the control window looks. The output screens use their theme.'),
      ...updatesSection(store),
    ],
  };
}

function pageOutput(store) {
  const live = createSelect({ label: 'Live preview', onChange: (v) => { setPref('livePreview', v === 'on' ? '1' : '0'); window.dispatchEvent(new Event('live-preview-changed')); } });
  live.setOptions([{ value: 'on', label: 'On' }, { value: 'off', label: 'Off' }]);
  live.setValue(livePreviewOn() ? 'on' : 'off');
  window.addEventListener('live-preview-changed', () => live.setValue(livePreviewOn() ? 'on' : 'off')); // after Reset settings
  const chordPick = (label, options, key) => {
    const sel = createSelect({ label, onChange: (v) => updateDisplay(store, { [key]: v }) });
    sel.setOptions(options.map(([value, text]) => ({ value, label: text })));
    sel.setValue(store.get().display[key]);
    return settingRow(label, sel.el);
  };
  return [
    heading('Slides', 'Animations, their speeds and next-slide lines are set per theme, in the Themes tab.'),
    settingRow('Live preview', live.el, 'On: the preview shows what the projector shows, including video and live feeds. Off: a still preview that uses less CPU and memory.'),
    Object.assign(createOutputSettings(store, 'slides'), { className: 'settings-gap' }),
    el('div', 'form-section', 'Background'),
    createOutputSettings(store, 'background'),
    heading('Chords', 'How the chords look above the lyrics in the control window, on the remote and on a screen set to show chords. The projector never shows them.'),
    chordPick('Size', CHORD_SIZES, 'chordSize'),
    chordPick('Color', CHORD_COLORS, 'chordColor'),
    chordPick('Weight', CHORD_WEIGHTS, 'chordWeight'),
  ];
}

// How text in each language looks on the output screens. A language left on "Same as theme" follows the theme.
// The page lists the languages the app really has: those of the songs in the library and of the Bibles installed, any
// that already has a style, and the ones added here with "Add a language". (The languages the song editor's picker
// remembers are not used: that list also holds languages that were only tried.)
function pageFonts(store, versions) {
  const pick = (label, options, value, onChange) => {
    const sel = createSelect({ label, onChange });
    sel.setOptions(options.map(([v, text]) => ({ value: v, label: text })));
    sel.setValue(value);
    return sel.el;
  };
  const root = el('div');

  function card(code) {
    const box = el('div', 'lang-card');
    const sample = el('div', 'lang-sample');
    const get = () => store.get().display.langFonts?.[code] ?? {};
    const draw = () => { sample.replaceChildren(); renderLines(sample, [{ text: sampleText(code), lang: code }]); };
    const save = (patch) => {
      const next = { ...get(), ...patch };
      for (const k of Object.keys(next)) if (next[k] === null || next[k] === '' || (k === 'scale' && next[k] === 100)) delete next[k];
      const all = { ...(store.get().display.langFonts ?? {}) };
      if (Object.keys(next).length) all[code] = next;
      else delete all[code];
      setLanguageStyles(all); // the sample below redraws now; the rest of the app follows the store
      updateDisplay(store, { langFonts: all });
      draw();
    };
    const name = languageName(code);
    const font = createFontSelect({ label: `${name} font`, script: SCRIPT_OF[code] ?? null, inherit: true, onChange: (v) => save({ font: v }) });
    font.setValue(get().font ?? '');
    const s = get();
    box.append(
      el('div', 'lang-name', name === code ? code : `${name} (${code})`),
      sample,
      settingRow('Font', font.el),
      settingRow('Weight', pick(`${name} weight`, [['', 'Same as theme'], ['400', 'Regular'], ['500', 'Medium'], ['700', 'Bold']], String(s.weight ?? ''), (v) => save({ weight: v === '' ? null : Number(v) }))),
      settingRow('Line spacing', pick(`${name} line spacing`, [['', 'Same as theme'], ['1.2', 'Tight'], ['1.5', 'Normal'], ['1.75', 'Loose'], ['2', 'Very loose'], ['2.25', 'Extra loose']], String(s.line_height ?? ''), (v) => save({ line_height: v === '' ? null : Number(v) }))),
      settingRow('Direction', pick(`${name} direction`, [['', 'Automatic'], ['ltr', 'Left to right'], ['rtl', 'Right to left']], s.dir ?? '', (v) => save({ dir: v === '' ? null : v }))),
      settingRow('Alignment', pick(`${name} alignment`, [['', 'Same as theme'], ['left', 'Left'], ['center', 'Center'], ['right', 'Right']], s.align ?? '', (v) => save({ align: v === '' ? null : v }))),
      settingRow('Size', pick(`${name} size`, [['80', '80%'], ['90', '90%'], ['100', '100% (normal)'], ['110', '110%'], ['120', '120%'], ['135', '135%'], ['150', '150%']], String(s.scale ?? 100), (v) => save({ scale: Number(v) }))),
    );
    draw();
    return box;
  }

  async function render() {
    const songLangs = await api.songLanguages().catch(() => []);
    const codes = [...new Set([
      ...songLangs, ...versions.map((v) => v.lang), ...getJson('fontLangs', []), ...Object.keys(store.get().display.langFonts ?? {}),
    ].filter(Boolean).map((c) => c.split('-')[0].toLowerCase()))];
    const add = el('button', 'btn', 'Add a language');
    add.type = 'button';
    add.addEventListener('click', () => openLanguagePicker({ onPick: (code) => { setJson('fontLangs', [...new Set([...getJson('fontLangs', []), code])]); render(); }, onCancel: () => {} }));
    root.replaceChildren(
      el('div', 'form-section', 'Fonts by language'),
      el('div', 'hint', 'Choose a font, weight, line spacing and size for the languages you use. They apply to the output screens, the previews and the slide lists. A font must be installed on this computer; the list shows the fonts that can draw each language. Songs and Bibles in another language appear here too, or add one yourself.'),
      ...(codes.length ? codes.map(card) : [el('div', 'hint', 'No languages yet. Add one below.')]),
      add,
    );
  }
  root.append(el('div', 'hint', 'Loading…'));
  render();
  return [root];
}

// Control the live event from a phone or an OBS dock. Off until it is switched on here.
function pageRemote() {
  const remote = getRemote();
  const root = el('div', 'remote-page');
  const copyButton = (text) => {
    const b = el('button', 'btn small', 'Copy');
    b.type = 'button';
    b.addEventListener('click', () => {
      navigator.clipboard?.writeText(text).then(() => { b.textContent = 'Copied'; }, () => { b.textContent = 'Could not copy'; });
    });
    return b;
  };
  // A labeled value that cannot be edited (it can be selected, and copied with the button).
  const valueField = (label, value) => {
    const input = el('input', 'input');
    input.type = 'text';
    input.readOnly = true;
    input.value = value;
    input.setAttribute('aria-label', label);
    input.addEventListener('focus', () => input.select());
    const line = el('div', 'remote-line');
    line.append(input, copyButton(value));
    const box = el('div', 'remote-field');
    box.append(el('div', 'remote-label', label), line);
    return box;
  };
  const switchRow = (label, control) => {
    const row = el('div', 'remote-switch');
    row.append(el('span', '', label), control);
    return row;
  };
  // A QR code of the dock link (it has the PIN in it), so a phone only has to scan it.
  const qrCanvas = (info) => {
    const matrix = makeQr(info.dockLink);
    if (!matrix) return null;
    const canvas = el('canvas', 'remote-qr');
    drawQr(canvas, matrix, 5);
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', 'QR code that opens the remote on a phone');
    return canvas;
  };

  function draw() {
    const info = remote.info();
    const on = toggle('Turn on the remote', info.running, async (value) => { await remote.setOn(value); });
    const lan = toggle('Allow phones on this network', info.lan, async (value) => { await remote.setLan(value); });
    const parts = [
      heading('Remote control', 'Show the open event, songs and Bible verses from a phone or an OBS dock. It is off until you turn it on.'),
      switchRow('Turn on the remote', on),
      switchRow('Allow phones on this network', lan),
      el('div', 'remote-note', info.lan ? 'Anyone on your network who has the PIN can control your screens.' : 'Only this computer can open it, which is enough for an OBS dock.'),
    ];
    if (info.running) {
      const qr = info.lan && !info.lanMissing ? qrCanvas(info) : null;
      const renew = el('button', 'btn small', 'New PIN');
      renew.type = 'button';
      renew.addEventListener('click', () => { remote.renewPin(); });
      const pin = el('div', 'remote-field');
      const pinLine = el('div', 'remote-line');
      pinLine.append(el('span', 'remote-pin', info.pin), renew);
      pin.append(el('div', 'remote-label', 'PIN'), pinLine);
      const fields = el('div', 'remote-fields');
      fields.append(valueField('Address', info.address), pin, el('div', 'remote-note', qr ? 'Scan the code with the phone camera, or open the address and type the PIN once.' : 'Open the address and type the PIN once. The phone remembers it.'));
      const card = el('div', 'remote-card');
      if (qr) card.append(qr);
      card.append(fields);
      parts.push(el('div', 'form-section', 'Connect'));
      if (info.lanMissing) parts.push(el('div', 'remote-note', 'No network address was found, so only this computer can open it. Connect to a network, then turn the remote off and on again.'));
      parts.push(card);
      const devices = remote.devices();
      parts.push(el('div', 'form-section', `Connected devices (${devices.length})`));
      if (devices.length) { const list = el('ul', 'remote-devices'); for (const d of devices) list.append(el('li', '', d)); parts.push(list); }
      else parts.push(el('div', 'remote-note', 'No device is connected.'));
      parts.push(heading('OBS dock', 'In OBS choose Docks, then Custom Browser Docks, and paste the link. It has the PIN in it, so there is nothing to type.'), valueField('Dock link', info.dockLink));
    }
    const focused = root.contains(document.activeElement) ? document.activeElement.getAttribute('aria-label') : null;
    root.replaceChildren(...parts);
    if (focused) [...root.querySelectorAll('[aria-label]')].find((e) => e.getAttribute('aria-label') === focused)?.focus(); // the page was rebuilt: focus stays on the same control
  }
  draw();
  const off = remote.onChange(() => { if (root.isConnected) draw(); else off(); }); // the dialog was closed
  return [root];
}

function pageBibles(store, versions) {
  const manage = el('button', 'btn', 'Manage Bibles');
  manage.type = 'button';
  manage.addEventListener('click', () => openBibleDownloads(versions));
  const books = createSelect({ label: 'Book names', onChange: (v) => updateDisplay(store, { bookList: v }) });
  books.setOptions([{ value: 'english', label: 'English' }, { value: 'own', label: "Bible's language" }]);
  books.setValue(store.get().display.bookList);
  const split = createSelect({ label: 'Split long verses', onChange: (v) => updateDisplay(store, { verseSplitOn: v === 'on' }) });
  split.setOptions([{ value: 'off', label: 'Off' }, { value: 'on', label: 'On' }]);
  const showSplit = (display) => split.setValue(display.verseSplitOn ? 'on' : 'off');
  showSplit(store.get().display);
  // Both also follow a settings reset.
  const unsubscribe = store.subscribe((s, changed) => {
    if (!changed.includes('display')) return;
    books.setValue(s.display.bookList);
    showSplit(s.display);
  });
  return {
    unsubscribe,
    nodes: [
      heading('Bible versions', 'Download more Bibles, or remove ones you do not use.'),
      manage,
      settingRow('Book names', books.el, 'Used in the book list, the history and search results. The name on the screen is the Book name setting in the Bible tab\'s display settings.'),
      settingRow('Split long verses', split.el, 'On: a long verse is shown in parts instead of in small text. How small the text may get is chosen in the Bible tab\'s display settings.'),
    ],
  };
}

function pageSongs(importSongs) {
  const open = el('button', 'btn', 'Import songs');
  open.type = 'button';
  open.addEventListener('click', () => importSongs());
  const save = el('button', 'btn', 'Export songs');
  save.type = 'button';
  save.addEventListener('click', () => openSongExport());
  return [
    heading('Import songs'),
    el('div', 'hint', 'Add songs from VerseView, OpenLP, OpenSong, text files or WorshipBeam. You can check them before they are added, and you choose whether songs already in your library are imported again.'),
    open,
    heading('Export songs'),
    el('div', 'hint', 'Save songs from your library to a WorshipBeam file, as a backup or to import on another computer. You choose which songs go in.'),
    save,
  ];
}

let settingsDialogOpen = false;
// `importSongs()` opens the Import songs dialog (the page refreshes its song list afterwards).
export function showSettings({ store, versions, importSongs, page: first = 'general' }) {
  if (settingsDialogOpen) return;
  settingsDialogOpen = true;
  let bibles = null;
  openModal({
    title: 'Settings',
    wide: true,
    onClose: () => { settingsDialogOpen = false; bibles?.unsubscribe(); },
    build(body) {
      const general = pageGeneral(store);
      // Each page is built the first time it is opened (the Fonts page starts reading the installed fonts).
      const builders = {
        general: () => general.nodes,
        output: () => pageOutput(store),
        fonts: () => pageFonts(store, versions),
        songs: () => pageSongs(importSongs),
        bibles: () => (bibles = pageBibles(store, versions)).nodes,
        remote: () => pageRemote(),
        support: () => [createDiagnosticsSection(), el('div', 'form-section', 'Reset'), ...resetSection(store, general.select)],
      };
      const pages = {};
      const page = el('div', 'settings-page');
      const show = (id) => page.replaceChildren(...(pages[id] ??= builders[id]()));
      const tabs = createTabs({
        label: 'Settings sections',
        tabs: [{ id: 'general', label: 'General' }, { id: 'output', label: 'Output' }, { id: 'fonts', label: 'Fonts' }, { id: 'songs', label: 'Songs' }, { id: 'bibles', label: 'Bibles' }, { id: 'remote', label: 'Remote' }, { id: 'support', label: 'Problems & reset' }],
        value: first,
        onChange: show,
      });
      tabs.el.classList.add('settings-tabs');
      show(first);
      body.classList.add('settings-body');
      body.append(tabs.el, page);
    },
    actions: [{ label: 'Close', primary: true, onClick: (close) => close() }],
  });
}
