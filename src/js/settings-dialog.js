import { openModal } from './components/modal.js';
import { createSelect } from './components/select.js';
import { createTabs } from './components/tabs.js';
import { confirmDialog, el } from './components/form.js';
import { getThemePref, setThemePref } from './desktop.js';
import { resetThemes, resetSettings } from './reset.js';
import { openBibleDownloads } from './bible-library.js';
import { createDiagnosticsSection } from './error-log.js';
import { createOutputSettings, updateDisplay } from './display.js';
import { createFontSelect } from './components/font-select.js';
import { languageName } from './components/form.js';
import { SCRIPT_OF, sampleText } from './fonts.js';
import { openLanguagePicker } from './components/language-select.js';
import { getJson, setJson, previewAnimationOn, setPref } from './prefs.js';
import * as api from './api.js';
import { autoCheckOn, setAutoCheck, checkForUpdates } from './updates.js';
import { renderLines, setLanguageStyles } from './render.js';
import { showError } from './components/error-dialog.js';

// Reset options. Each asks first and says what changes and what is kept.
function resetSection(store, themeSelect) {
  const status = el('div', 'form-hint');
  const THEMES = 'All themes go back to the originals (Default, Boxed, Lower third, Lower third on green screen, Side panel). Custom themes and your edits are deleted, and events and run-sheet items that used a theme go back to the default theme.';
  const SETTINGS = 'The default background, the background fade, the fonts by language, Live on select, the Chords toggle, light or dark mode, pane sizes, the languages you added, and which event was used last.';
  const KEPT = 'Songs, the Bible, events and run sheets, and imported media are never touched. Each item\'s own background, text color and transition stay as they are.';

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

// Songs in and out as one file: a backup, or a way to move the library to another computer.
function songsSection() {
  const status = el('div', 'form-hint');
  const FILES = [{ name: 'WorshipBeam songs', extensions: ['wbsongs'] }];
  const withExt = (p) => (p.toLowerCase().endsWith('.wbsongs') ? p : `${p}.wbsongs`);
  const exportBtn = el('button', 'btn', 'Export songs…');
  const importBtn = el('button', 'btn', 'Import songs…');
  exportBtn.type = importBtn.type = 'button';

  async function run(button, work) {
    exportBtn.disabled = importBtn.disabled = true;
    status.textContent = '';
    try {
      await work();
    } catch (e) {
      showError(e);
    }
    exportBtn.disabled = importBtn.disabled = false;
    button.focus();
  }

  exportBtn.addEventListener('click', () => run(exportBtn, async () => {
    const picked = await api.chooseSavePath({ defaultPath: 'WorshipBeam songs.wbsongs', filters: FILES });
    if (!picked) return;
    const count = await api.exportSongs(withExt(picked));
    status.textContent = `Saved ${count} songs.`;
  }));
  importBtn.addEventListener('click', () => run(importBtn, async () => {
    const picked = await api.chooseFiles({ multiple: false, filters: FILES });
    const path = Array.isArray(picked) ? picked[0] : picked;
    if (!path) return;
    const { added, skipped, invalid } = await api.importSongs(path);
    window.dispatchEvent(new Event('songs-changed'));
    status.textContent = `Added ${added} songs. ${skipped} were already in the library${invalid ? ` and ${invalid} could not be read` : ''}.`;
  }));

  const buttons = el('div', 'reset-row');
  buttons.append(exportBtn, ' ', importBtn);
  return [
    el('div', 'form-section', 'Songs'),
    el('div', 'hint', 'Export saves the whole song library as one file, for a backup or for another computer. Import adds the songs from such a file. Songs that are already in the library are skipped, and a song with the same title but different words is added as a separate song, so nothing is overwritten.'),
    buttons,
    status,
  ];
}

function settingRow(label, control) {
  const row = el('div', 'setting-row');
  row.append(el('span', 'setting-label', label), control);
  return row;
}

// The running version, a check button, the automatic check, and a newer version if one was found.
function updatesSection(store) {
  const version = el('span', 'hint', '');
  api.getAppVersion().then((v) => { version.textContent = `WorshipBeam ${v}`; }).catch(() => {});
  const status = el('div', 'update-status');
  const show = (result) => {
    status.replaceChildren();
    const info = result?.info ?? store.get().update;
    if (result?.state === 'current') status.append(el('div', 'hint', `You are up to date (version ${info.current}).`));
    else if (result?.state === 'none') status.append(el('div', 'hint', 'No update has been published yet.'));
    else if (result?.state === 'offline') status.append(el('div', 'hint', 'Could not reach worshipbeam.com. Check the internet connection and try again.'));
    const found = store.get().update;
    if (found) {
      const box = el('div', 'update-box');
      box.append(el('strong', '', `Version ${found.version} is available`), found.released ? el('span', 'hint', ` (${found.released})`) : '');
      if (found.notes) box.append(el('div', 'update-notes', found.notes));
      box.append(el('div', 'hint', 'Close WorshipBeam, then open the downloaded installer. Your songs, events, themes and settings are kept.'));
      const link = found.download ?? found.page;
      if (link) {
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
  check.addEventListener('click', async () => {
    check.disabled = true;
    status.replaceChildren(el('div', 'hint', 'Checking…'));
    show(await checkForUpdates(store));
    check.disabled = false;
  });
  const auto = createSelect({ label: 'Check for updates automatically', onChange: (v) => setAutoCheck(v === 'on') });
  auto.setOptions([{ value: 'on', label: 'Once a day' }, { value: 'off', label: 'Never' }]);
  auto.setValue(autoCheckOn() ? 'on' : 'off');
  show(null);
  return [
    el('div', 'form-section', 'Updates'),
    settingRow('Version', version),
    settingRow('Automatic check', auto.el),
    el('div', 'hint', 'Reads one small file from worshipbeam.com, once a day when the app starts, and tells you if a newer version is out. Nothing else is sent, and nothing is installed without you.'),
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
  return { select: theme, nodes: [el('div', 'form-section', 'Appearance'), settingRow('Color mode', theme.el), el('div', 'hint', 'How the control window looks. The output screens use their theme.'), ...updatesSection(store)] };
}

function pageOutput(store) {
  const preview = createSelect({ label: 'Preview animation', onChange: (v) => setPref('previewAnimation', v === 'on' ? '1' : '0') });
  preview.setOptions([{ value: 'on', label: 'On' }, { value: 'off', label: 'Off' }]);
  preview.setValue(previewAnimationOn() ? 'on' : 'off');
  return [
    el('div', 'form-section', 'Slides'),
    el('div', 'hint', 'Slide transition, speed and next-slide lines are set per theme, in the Themes tab.'),
    settingRow('Preview animation', preview.el),
    el('div', 'hint', 'Plays the slide transition in the small screen preview of the control window. Turn it off on a slow computer. The output screens are not affected.'),
    el('div', 'form-section', 'Background'),
    createOutputSettings(store),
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

function pageBibles(versions) {
  const manage = el('button', 'btn', 'Manage Bibles');
  manage.type = 'button';
  manage.addEventListener('click', () => openBibleDownloads(versions));
  return [el('div', 'form-section', 'Bible versions'), el('div', 'hint', 'Download more Bibles, or remove ones you do not use.'), manage];
}

let settingsDialogOpen = false;
export function showSettings({ store, versions }) {
  if (settingsDialogOpen) return;
  settingsDialogOpen = true;
  openModal({
    title: 'Settings',
    wide: true,
    onClose: () => { settingsDialogOpen = false; },
    build(body) {
      const general = pageGeneral(store);
      // Each page is built the first time it is opened (the Fonts page starts reading the installed fonts).
      const builders = {
        general: () => general.nodes,
        output: () => pageOutput(store),
        fonts: () => pageFonts(store, versions),
        bibles: () => pageBibles(versions),
        data: () => songsSection(),
        support: () => [createDiagnosticsSection(), el('div', 'form-section', 'Reset'), ...resetSection(store, general.select)],
      };
      const pages = {};
      const page = el('div', 'settings-page');
      const show = (id) => page.replaceChildren(...(pages[id] ??= builders[id]()));
      const tabs = createTabs({
        label: 'Settings sections',
        tabs: [{ id: 'general', label: 'General' }, { id: 'output', label: 'Output' }, { id: 'fonts', label: 'Fonts' }, { id: 'bibles', label: 'Bibles' }, { id: 'data', label: 'Data' }, { id: 'support', label: 'Problems & reset' }],
        onChange: show,
      });
      tabs.el.classList.add('settings-tabs');
      show('general');
      body.append(tabs.el, page);
    },
    actions: [{ label: 'Close', primary: true, onClick: (close) => close() }],
  });
}
