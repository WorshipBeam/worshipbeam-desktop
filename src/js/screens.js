import * as api from './api.js';
import { createSelect } from './components/select.js';
import { colorControl, BG_PRESETS } from './components/color-control.js';
import { el } from './components/form.js';
import { reportVideo } from './media-player.js';
import { getJson, setJson } from './prefs.js';

// Screen manager: every connected display can present, each with its own theme, background and content (for
// example the stage screen shows a stage theme with the clock and timer, while the projector shows the song).
// Settings are remembered per display.
const DEFAULT_CONFIG = { on: false, themeId: null, bgMode: 'follow', bgColor: '#000000', shows: 'live' };
const STORAGE = 'screens';

// A display's identity. It survives the monitor list changing order, so a screen keeps its settings.
const screenKey = (m) => `${m.name}|${m.x},${m.y}|${m.width}x${m.height}`;
const windowLabel = (m) => `out-${m.index}`;

// The stream window (for OBS Window Capture) is a screen that is not tied to a display.
const STREAM = { stream: true, key: 'stream', label: 'out-stream' };

function loadConfig() {
  return getJson(STORAGE, {});
}

// outputStateFor(config) builds the state a screen draws, from the live content and that screen's settings.
export function createScreens({ store, outputStateFor }) {
  const $ = (id) => document.getElementById(id);
  let monitors = [];
  let config = loadConfig();
  const open = new Map(); // window label -> screen key

  const cfg = (key) => ({ ...DEFAULT_CONFIG, ...config[key] });
  const patch = (key, change) => {
    config[key] = { ...cfg(key), ...change };
    setJson(STORAGE, config);
  };

  function note(text) {
    $('screens-status').textContent = text;
    $('screens-status').hidden = !text;
  }

  // ----- sending state -----
  function pushTo(label) {
    const key = open.get(label);
    if (key) api.emitTo(label, 'output:state', outputStateFor(cfg(key)));
  }
  const pushAll = () => { for (const label of open.keys()) pushTo(label); };

  function syncStore() {
    const first = monitors.find((m) => open.has(windowLabel(m)));
    const aspect = first ? first.width / first.height : open.has(STREAM.label) ? 16 / 9 : null;
    store.set({ outputOpen: open.size > 0, ...(aspect ? { outputAspect: aspect } : {}) });
    $('btn-screens-stop').disabled = open.size === 0;
    $('btn-screens-start').disabled = open.size > 0;
    render();
  }

  // ----- starting and stopping -----
  async function start(key) {
    if (key === STREAM.key) {
      if (open.has(STREAM.label)) return;
      try {
        await api.openStreamWindow();
        open.set(STREAM.label, key);
        syncStore();
      } catch (e) {
        note(String(e));
      }
      return;
    }
    const m = monitors.find((x) => screenKey(x) === key);
    if (!m || open.has(windowLabel(m))) return;
    try {
      await api.openScreen(windowLabel(m), m.x, m.y);
      open.set(windowLabel(m), key);
      syncStore();
    } catch (e) {
      note(String(e));
    }
  }

  async function stop(key) {
    for (const [label, k] of open) if (k === key) await api.closeScreen(label);
  }

  async function startEnabled() {
    note('');
    if (!monitors.length) await refresh();
    let keys = [...monitors.map(screenKey), STREAM.key].filter((k) => cfg(k).on);
    if (!keys.length) {
      // Nothing chosen yet: the first screen that is not the control display, else the only one.
      const pick = monitors.find((m) => !m.primary) ?? monitors[0];
      if (!pick) { note('No screens were found.'); return; }
      patch(screenKey(pick), { on: true });
      keys = [screenKey(pick)];
    }
    for (const k of keys) await start(k);
  }

  async function stopAll() {
    await api.closeAllScreens();
  }

  const presenting = () => open.size > 0;
  const toggle = () => (presenting() ? stopAll() : startEnabled());

  // ----- the Screens tab -----
  async function refresh() {
    try {
      monitors = await api.listMonitors();
    } catch (e) {
      note(String(e));
    }
    render();
  }

  function pick(label, options, value, onChange) {
    const sel = createSelect({ label, onChange });
    sel.setOptions(options.map(([v, text]) => ({ value: v, label: text })));
    sel.setValue(value);
    return sel.el;
  }

  function row(label, control) {
    const r = el('div', 'setting-row');
    r.append(el('span', 'setting-label', label), control);
    return r;
  }

  function card(m, i) {
    const key = m.stream ? STREAM.key : screenKey(m);
    const c = cfg(key);
    const live = open.has(m.stream ? STREAM.label : windowLabel(m));
    const box = el('div', `screen-card${live ? ' presenting' : ''}`);

    const head = el('div', 'screen-head');
    if (m.stream) {
      head.append(el('span', 'screen-title', 'Stream window'), el('span', 'hint', '1920×1080 window'));
    } else {
      head.append(el('span', 'screen-title', `Screen ${i + 1}`), el('span', 'hint', `${m.name} · ${m.width}×${m.height}`));
      if (m.primary) head.append(el('span', 'screen-chip', 'Control display'));
    }
    if (live) head.append(el('span', 'screen-chip live', 'Presenting'));
    box.append(head);
    if (m.stream) box.append(el('div', 'form-hint', 'A normal window for OBS. Add a Window Capture source and choose "WorshipBeam Stream". It can show a different theme from the projector, for example the green screen lower third.'));

    box.append(row(m.stream ? 'Use this window' : 'Use this screen', pick(m.stream ? 'Use this window' : 'Use this screen', [[false, 'No'], [true, 'Yes']], c.on, (v) => {
      patch(key, { on: v });
      if (presenting()) (v ? start(key) : stop(key));
    })));

    const themes = store.get().themeList.map((t) => [t.id, t.name]);
    box.append(row('Theme', pick('Theme', [['', 'Follow the live theme'], ...themes], c.themeId ?? '', (v) => {
      patch(key, { themeId: v === '' ? null : Number(v) });
      pushAll();
      render();
    })));

    const bgRow = row('Background', pick('Background', [['follow', 'Follow the live background'], ['color', 'Plain colour']], c.bgMode, (v) => {
      patch(key, { bgMode: v });
      pushAll();
      render();
    }));
    box.append(bgRow);
    if (c.bgMode === 'color') {
      const cc = colorControl(BG_PRESETS, 'Screen background colour', () => cfg(key).bgColor, (hex) => { patch(key, { bgColor: hex }); cc.sync(); pushAll(); });
      cc.sync();
      box.append(row('Colour', cc.el));
    }

    box.append(row('Shows', pick('What this screen shows', [['live', 'The live slide'], ['info', 'Clock, timer and info only']], c.shows, (v) => {
      patch(key, { shows: v });
      pushAll();
    })));
    box.append(el('div', 'form-hint', c.shows === 'info'
      ? 'No slide text. Only the items in the theme that show information (clock, service timer, next slide, title).'
      : 'Shows the live slide in the chosen theme. A stage theme can also show the clock, service timer, next slide and title.'));
    return box;
  }

  function render() {
    const body = $('screens-body');
    body.replaceChildren();
    if (!monitors.length) body.append(el('div', 'screens-empty', 'No screens found yet. Use Refresh.'));
    monitors.forEach((m, i) => body.append(card(m, i)));
    body.append(card(STREAM, monitors.length));
  }

  // ----- wiring -----
  $('btn-screens-start').addEventListener('click', startEnabled);
  $('btn-screens-stop').addEventListener('click', stopAll);
  $('btn-screens-refresh').addEventListener('click', refresh);
  $('btn-screens-identify').addEventListener('click', () => api.identifyScreens().catch((e) => note(String(e))));
  api.listen('screen:closed', (e) => {
    open.delete(e.payload);
    reportVideo(e.payload, { gone: true });
    syncStore();
  });
  api.listen('output:ready', (e) => pushTo(e.payload?.label));
  // A video item plays on the output screens; their state drives the player in the Events tab.
  api.listen('output:video-state', (e) => {
    const { label, ...state } = e.payload;
    reportVideo(label, state);
  });
  store.subscribe((_, changed) => { if (changed.includes('themeList')) render(); });
  $('btn-screens-stop').disabled = true;

  return {
    activate: refresh,
    toggle,
    presenting,
    pushAll,
    // Sends a video player command (toggle, seek, volume, mute, loop) to every output screen.
    sendVideo(cmd) { for (const label of open.keys()) api.emitTo(label, 'output:video', cmd); },
    start: startEnabled,
    stop: stopAll,
  };
}
