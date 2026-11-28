import * as api from './api.js';
import { createSelect } from './components/select.js';
import { colorControl, BG_PRESETS } from './components/color-control.js';
import { el, button, input, toggle as switchControl } from './components/form.js';
import { reportVideo } from './media-player.js';
import { themeSwatch } from './theme-swatch.js';
import { getJson, setJson } from './prefs.js';
import { showError } from './components/error-dialog.js';

// Screen manager: every connected display can present, each with its own theme, background and content (for
// example the stage screen shows a stage theme with the clock and timer, while the projector shows the song).
// Settings are remembered per display.
const DEFAULT_CONFIG = { on: false, themeId: null, tag: '', bgMode: 'follow', bgColor: '#000000', shows: 'live', via: 'window', network: 'local' };
const STORAGE = 'screens';

// A display's identity. It survives the monitor list changing order, so a screen keeps its settings.
const screenKey = (m) => `${m.name}|${m.x},${m.y}|${m.width}x${m.height}`;
const windowLabel = (m) => `out-${m.index}`;
const MAX_TAG = 24;
// "Screen 2" or, when the screen has a label of its own (Choir, Singers…), "Screen 2 · Choir".
const withTag = (base, tag) => (tag ? `${base} · ${tag}` : base);

// The stream output is not tied to a display. It goes out as a window to capture, or as a web address.
const STREAM = { stream: true, key: 'stream', label: 'out-stream' };

// The web address form of the stream output: a page served on this computer instead of a window.
const ADDRESS = { label: 'out-browser' };
const PORT = 8765;
const viaAddress = (c) => c.via === 'address';

function loadConfig() {
  return getJson(STORAGE, {});
}

// outputStateFor(config) builds the state a screen draws, from the live content and that screen's settings.
// drawing() gives the lines drawn on the live slide, as the message that puts them on a screen.
export function createScreens({ store, outputStateFor, drawing }) {
  const $ = (id) => document.getElementById(id);
  let monitors = [];
  let config = loadConfig();
  const open = new Map(); // window label -> screen key
  const held = new Set(); // labels of screens that do not follow what goes live (they keep what they show)
  const lastSent = new Map(); // label -> the state last sent to that screen, so a held screen can be previewed
  let server = null; // { port, ip } while the web-address server runs

  const cfg = (key) => ({ ...DEFAULT_CONFIG, ...config[key] });
  const patch = (key, change) => {
    config[key] = { ...cfg(key), ...change };
    setJson(STORAGE, config);
    window.dispatchEvent(new Event('screen-config')); // a Live preview that mirrors this screen redraws
  };

  function note(text) {
    $('screens-status').hidden = true;
    if (text) showError(text);
  }

  // ----- sending state -----
  function pushTo(label, { force = false } = {}) {
    if (held.has(label) && !force) return;
    const key = open.get(label);
    if (!key) return;
    const state = outputStateFor(cfg(key));
    lastSent.set(label, state);
    if (label === ADDRESS.label) {
      api.browserOutputPublish(JSON.stringify(state)).catch(() => {});
      return;
    }
    api.emitTo(label, 'output:state', state);
  }
  const pushAll = () => { for (const label of open.keys()) pushTo(label); };

  // ----- the remote's pointer and drawing -----
  const noInk = () => ({ op: 'show', key: null, strokes: [] });
  const heldInk = new Map(); // label -> the lines a screen had when it stopped following
  // The web-address page keeps nothing while it is closed, so the server holds the lines for a page that opens later.
  let keepTimer = 0;
  function keepInk(message) {
    clearTimeout(keepTimer);
    api.browserOutputInk(JSON.stringify({ ink: message }), true).catch(() => {});
  }
  function sendInk(label, op) {
    if (label !== ADDRESS.label) { api.emitTo(label, 'output:ink', op); return; }
    api.browserOutputInk(JSON.stringify({ ink: op })).catch(() => {});
    if (op.op === 'show') keepInk(op);
    else if (op.op === 'draw' || op.op === 'undo' || op.op === 'clear') {
      clearTimeout(keepTimer); // once the drawing pauses, not for every point
      keepTimer = setTimeout(() => keepInk(drawing()), 300);
    }
  }
  // Puts the right lines on a screen that has just opened, started following again or changed what it shows.
  function refreshInk(label) {
    const key = open.get(label);
    if (key && !held.has(label)) sendInk(label, cfg(key).shows === 'live' ? drawing() : noInk());
  }
  // It goes to the screens that show the live slide itself (not the band's or the information screens) and follow it.
  function ink(op) {
    for (const [label, key] of open) if (!held.has(label) && cfg(key).shows === 'live') sendInk(label, op);
  }
  const labelOf = (key) => [...open].find(([, k]) => k === key)?.[0];
  // For a Live preview that mirrors a screen: whether new ink belongs on it, and the lines that screen has now.
  const takesInk = (key) => cfg(key).shows === 'live' && !held.has(labelOf(key));
  function previewInk(key) {
    if (cfg(key).shows !== 'live') return noInk();
    const label = labelOf(key);
    return held.has(label) ? heldInk.get(label) ?? noInk() : drawing();
  }
  // What the audience sees, and the shape of that screen, for the remote's preview.
  function audience() {
    const showing = [...open].filter(([, key]) => cfg(key).shows === 'live');
    const [label, key] = showing.find(([l]) => !held.has(l)) ?? showing[0] ?? [];
    const m = monitors.find((x) => screenKey(x) === key);
    const aspect = m ? m.width / m.height : key === STREAM.key ? 16 / 9 : store.get().outputAspect || 16 / 9;
    const state = (held.has(label) && lastSent.get(label)) || outputStateFor(key ? cfg(key) : DEFAULT_CONFIG);
    // A screen that keeps what it shows keeps its lines, and cannot be drawn on.
    const ink = held.has(label) ? { ...(heldInk.get(label) ?? noInk()), key: null } : drawing();
    return { state, ink, aspect, presenting: !!label, held: held.has(label) };
  }

  // ----- choosing which screens follow what goes live -----
  const nameOf = (label) => {
    const i = monitors.findIndex((m) => windowLabel(m) === label);
    return i >= 0 ? withTag(`Screen ${i + 1}`, cfg(screenKey(monitors[i])).tag) : withTag('Stream', cfg(STREAM.key).tag);
  };
  const targetsChanged = () => window.dispatchEvent(new Event('screen-targets'));
  function setFollowing(label, follow) {
    if (!open.has(label)) return;
    if (follow) {
      held.delete(label);
      pushTo(label); // jump straight to what is live
      refreshInk(label);
    } else {
      sendInk(label, { op: 'laser_off' });
      heldInk.set(label, drawing());
      if (label === ADDRESS.label) keepInk(heldInk.get(label));
      held.add(label);
    }
    targetsChanged();
  }

  function syncStore() {
    const first = monitors.find((m) => open.has(windowLabel(m)));
    const aspect = first ? first.width / first.height : open.has(STREAM.label) ? 16 / 9 : null;
    for (const label of held) if (!open.has(label)) held.delete(label);
    for (const label of lastSent.keys()) if (!open.has(label)) lastSent.delete(label);
    targetsChanged();
    store.set({ outputOpen: open.size > 0, ...(aspect ? { outputAspect: aspect } : {}) });
    $('btn-screens-stop').disabled = open.size === 0;
    $('btn-screens-start').disabled = open.size > 0;
    render();
  }

  // ----- starting and stopping -----
  // The server runs whenever the stream is switched on as a web address, so a streaming program can load the page before the service starts.
  // The page stays empty until presenting begins.
  async function syncObsServer() {
    try {
      if (cfg(STREAM.key).on && viaAddress(cfg(STREAM.key))) {
        if (server === null) server = await api.browserOutputStart(PORT, cfg(STREAM.key).network === 'lan');
      } else if (server !== null) {
        await api.browserOutputStop();
        server = null;
      }
    } catch (e) {
      note(String(e));
    }
    render();
  }

  async function start(key) {
    if (key === STREAM.key && viaAddress(cfg(key))) {
      await syncObsServer();
      open.set(ADDRESS.label, key);
      pushTo(ADDRESS.label);
      refreshInk(ADDRESS.label);
      syncStore();
      return;
    }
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
    if (open.get(ADDRESS.label) === key) {
      if (server !== null) await api.browserOutputPublish(JSON.stringify({ ...outputStateFor(cfg(key)), black: true, columns: [], widget: null }));
      sendInk(ADDRESS.label, noInk()); // the page stays open after presenting ends
      open.delete(ADDRESS.label);
      syncStore();
    }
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
    if (open.has(ADDRESS.label)) await stop(STREAM.key);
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
    window.dispatchEvent(new Event('screen-list'));
  }

  function pick(label, options, value, onChange) {
    const sel = createSelect({ label, onChange });
    sel.setOptions(options.map(([v, text, icon]) => ({ value: v, label: text, ...(icon ? { icon } : {}) })));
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
    const byAddress = m.stream && viaAddress(c);
    const live = open.has(byAddress ? ADDRESS.label : m.stream ? STREAM.label : windowLabel(m));
    const box = el('div', `screen-card${live ? ' presenting' : ''}`);

    const head = el('div', 'screen-head');
    let title;
    if (m.stream) {
      title = el('span', 'screen-title', withTag('Stream', c.tag));
      head.append(title, el('span', 'hint', byAddress ? 'Web address' : '1920×1080 window'));
    } else {
      title = el('span', 'screen-title', withTag(`Screen ${i + 1}`, c.tag));
      head.append(title, el('span', 'hint', `${m.name} · ${m.width}×${m.height}`));
      if (m.primary) head.append(el('span', 'screen-chip', 'Control display'));
    }
    if (live) head.append(el('span', 'screen-chip live', 'Presenting'));
    box.append(head);
    const tag = input(null, c.tag, 'Audience, Choir, Lobby…');
    tag.maxLength = MAX_TAG;
    tag.setAttribute('aria-label', 'Label for this screen');
    tag.addEventListener('input', () => {
      patch(key, { tag: tag.value.trim() });
      title.textContent = withTag(m.stream ? 'Stream' : `Screen ${i + 1}`, cfg(key).tag);
      targetsChanged(); // the Send to buttons use the label
    });
    box.append(row('Label', tag));
    box.append(row(m.stream ? 'Use the stream' : 'Use this screen', switchControl(m.stream ? 'Use the stream' : 'Use this screen', c.on, (v) => {
      patch(key, { on: v });
      if (m.stream) syncObsServer();
      if (presenting()) (v ? start(key) : stop(key));
    })));
    if (m.stream) {
      box.append(el('div', 'form-hint', byAddress
        ? 'Add a browser source (or a web page) in your streaming program and paste the address below. The picture can have a see-through background, so no green screen is needed. Choose below who can open it.'
        : 'A normal window for your streaming or meeting program to capture: choose "WorshipBeam Stream" as a window or screen source. It can show a different theme from the projector, for example the green screen lower third.'));
      box.append(row('Send as', pick('Send the stream as', [['window', 'A window to capture'], ['address', 'A web address']], c.via, async (v) => {
        const was = open.has(STREAM.label) || open.has(ADDRESS.label);
        if (was) await stop(key);
        patch(key, { via: v, ...(v === 'window' && c.bgMode === 'transparent' ? { bgMode: 'follow' } : {}) });
        await syncObsServer();
        if (was) await start(key);
        pushAll();
        render();
      })));
      if (byAddress) {
        box.append(row('Who can open it', pick('Who can open the stream address', [['local', 'This computer only'], ['lan', 'Other computers on this network']], c.network, async (v) => {
          patch(key, { network: v });
          if (server !== null) { await api.browserOutputStop(); server = null; }
          await syncObsServer();
          if (open.has(ADDRESS.label)) { pushTo(ADDRESS.label); refreshInk(ADDRESS.label); }
          render();
        })));
        if (c.network === 'lan') box.append(el('div', 'form-hint', server && !server.ip ? 'No network connection was found, so only this computer can open it for now.' : 'Anyone on this network who has the address can watch the screen. Use it on a network you trust. The system may ask to allow the connection through its firewall.'));
      }
    }
    if (byAddress && c.on) {
      const url = `http://${c.network === 'lan' && server?.ip ? server.ip : '127.0.0.1'}:${server?.port ?? PORT}/`;
      const copy = button('Copy', 'btn small', async () => {
        try { await navigator.clipboard.writeText(url); copy.textContent = 'Copied'; } catch { copy.textContent = 'Select and copy'; }
      });
      const line = el('div', 'obs-url');
      line.append(el('span', 'obs-url-text', url), copy);
      box.append(row('Address', line));
    }

    const themes = store.get().themeList.map((t) => [t.id, t.name, () => themeSwatch(t, store)]);
    box.append(row('Theme', pick('Theme', [['', 'Follow the live theme'], ...themes], c.themeId ?? '', (v) => {
      patch(key, { themeId: v === '' ? null : Number(v) });
      pushAll();
      render();
    })));

    const bgRow = row('Background', pick('Background', [['follow', 'Follow the live background'], ['color', 'Plain color'], ...(byAddress ? [['transparent', 'See-through']] : [])], c.bgMode, (v) => {
      patch(key, { bgMode: v });
      pushAll();
      render();
    }));
    box.append(bgRow);
    if (c.bgMode === 'color') {
      const cc = colorControl(BG_PRESETS, 'Screen background color', () => cfg(key).bgColor, (hex) => { patch(key, { bgColor: hex }); cc.sync(); pushAll(); });
      cc.sync();
      box.append(row('Color', cc.el));
    }

    box.append(row('Shows', pick('What this screen shows', [['live', 'The live slide'], ['chords', 'Lyrics with chords'], ['chordsonly', 'Chords only'], ['info', 'Clock, timer and info only']], c.shows, (v) => {
      patch(key, { shows: v });
      pushAll();
      for (const label of open.keys()) refreshInk(label);
    })));
    box.append(el('div', 'form-hint', c.shows === 'info'
      ? 'No slide text. Only the items in the theme that show information (clock, service timer, next slide, title).'
      : c.shows === 'chords' || c.shows === 'chordsonly'
        ? `For the band: a song shows ${c.shows === 'chords' ? 'its lyrics with the chords above the words' : 'only its chords'}, in the key you chose. Other slides show as usual.`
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
  api.listen('output:ready', (e) => { pushTo(e.payload?.label); refreshInk(e.payload?.label); });
  // A video item plays on the output screens; their state drives the player in the Events tab.
  api.listen('output:video-state', (e) => {
    const { label, ...state } = e.payload;
    reportVideo(label, state);
  });
  store.subscribe((_, changed) => { if (changed.includes('themeList')) render(); });
  $('btn-screens-stop').disabled = true;
  syncObsServer();

  return {
    ink,
    audience,
    takesInk,
    previewInk,
    activate: refresh,
    toggle,
    presenting,
    pushAll,
    // The screens that are presenting: [{ label, name, following }]. A screen that does not follow keeps what it shows.
    targets: () => [...open.keys()].map((label) => ({ label, name: nameOf(label), following: !held.has(label) })),
    setFollowing,
    // For the Live preview: every screen that is switched on, and the settings of one of them.
    previewChoices: () => [...monitors.map((m, i) => ({ value: screenKey(m), label: withTag(`Screen ${i + 1}`, cfg(screenKey(m)).tag) })), { value: STREAM.key, label: withTag('Stream', cfg(STREAM.key).tag) }].filter((c) => cfg(c.value).on),
    configOf: cfg,
    // What a screen that is set to keep what it shows is showing right now (null when it follows the live content).
    heldState(key) {
      const label = [...open].find(([l, k]) => k === key && held.has(l))?.[0];
      return label ? lastSent.get(label) ?? null : null;
    },
    // Finds the connected screens at startup, so the Live preview can offer them before the Screens tab is opened.
    async preload() {
      if (monitors.length) return;
      try { monitors = await api.listMonitors(); } catch { return; }
      window.dispatchEvent(new Event('screen-list'));
    },
    // Sends a video player command (toggle, seek, volume, mute, loop) to every output screen.
    sendVideo(cmd) { for (const label of open.keys()) api.emitTo(label, 'output:video', cmd); },
    start: startEnabled,
    stop: stopAll,
  };
}
