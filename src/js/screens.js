import * as api from './api.js';
import { createSelect } from './components/select.js';
import { colorControl, BG_PRESETS } from './components/color-control.js';
import { el, button, input, toggle as switchControl } from './components/form.js';
import { reportVideo } from './media-player.js';
import { themeSwatch } from './theme-swatch.js';
import { getJson, setJson, getPref } from './prefs.js';
import { createTypeAhead } from './components/type-ahead.js';
import { showError } from './components/error-dialog.js';
import { openContextMenu } from './components/context-menu.js';
import { createHelp } from './components/help.js';

// Screen manager: every connected display can present, each with its own theme, background and content (for
// example the stage screen shows a stage theme with the clock and timer, while the projector shows the song).
// Settings are remembered per display.
const PORT = 8765; // the first stream's port; each added stream gets the next free one
const DEFAULT_CONFIG = { on: false, themeId: null, tag: '', bgMode: 'follow', bgColor: '#000000', shows: 'live', via: 'window', network: 'local', port: PORT };
const STORAGE = 'screens';

// A display's identity. It survives the monitor list changing order, so a screen keeps its settings.
const screenKey = (m) => `${m.name}|${m.x},${m.y}|${m.width}x${m.height}`;
const windowLabel = (m) => `out-${m.index}`;
const MAX_TAG = 24;
// "Screen 2" or, when the screen has a label of its own (Choir, Singers…), "Screen 2 · Choir".
const withTag = (base, tag) => (tag ? `${base} · ${tag}` : base);

// A stream is not tied to a display. It goes out as a window to capture, or as a web address (its own port, so several
// streams can show different things). The first stream is "stream"; more are "stream-2", "stream-3"...
const STREAM_KEY = 'stream';
const STREAMS_STORAGE = 'streams';
const MAX_STREAMS = 8;
const viaAddress = (c) => c.via === 'address';
const streamLabel = (id) => (id === STREAM_KEY ? 'out-stream' : `out-${id}`); // the window of a stream
const addressLabel = (id) => `out-browser-${id}`; // a stream sent as a web address has no window; this stands in for it
const addressId = (label) => (label.startsWith('out-browser-') ? label.slice('out-browser-'.length) : null);

function loadConfig() {
  return getJson(STORAGE, {});
}

function loadStreams() {
  const saved = getJson(STREAMS_STORAGE, [STREAM_KEY]);
  const list = Array.isArray(saved) ? saved.filter((id, i, all) => typeof id === 'string' && /^stream(-\d+)?$/.test(id) && all.indexOf(id) === i) : [];
  return list.includes(STREAM_KEY) ? list.slice(0, MAX_STREAMS) : [STREAM_KEY, ...list].slice(0, MAX_STREAMS);
}

// outputStateFor(config) builds the state a screen draws, from the live content and that screen's settings.
// drawing() gives the lines drawn on the live slide, as the message that puts them on a screen.
export function createScreens({ store, outputStateFor, drawing }) {
  const $ = (id) => document.getElementById(id);
  let monitors = [];
  let config = loadConfig();
  let streams = loadStreams();
  let selected = null; // the screen or stream being edited in the Screens tab
  const isStream = (key) => streams.includes(key);
  // A stream's name comes from its id, so removing one does not rename the others.
  const streamName = (id) => (id === STREAM_KEY ? 'Stream' : `Stream ${id.split('-')[1]}`);
  const typeAhead = createTypeAhead((item) => item.title);
  // The remote control's port, and the ports the streams use or got: a stream must not take any of them.
  const portInUse = (n, except) => n === (Number(getPref('remotePort')) || 8766) || streams.some((id) => id !== except && (cfg(id).port === n || servers.get(id)?.port === n));
  const open = new Map(); // window label -> screen key
  const held = new Set(); // labels of screens that do not follow what goes live (they keep what they show)
  const lastSent = new Map(); // label -> the state last sent to that screen, so a held screen can be previewed
  const servers = new Map(); // stream id -> { port, ip } while that stream's web-address server runs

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
    const aid = addressId(label);
    if (aid) {
      api.browserOutputPublish(aid, JSON.stringify(state)).catch(() => {});
      return;
    }
    api.emitTo(label, 'output:state', state);
  }
  const pushAll = () => { for (const label of open.keys()) pushTo(label); };

  // ----- the remote's pointer and drawing -----
  const noInk = () => ({ op: 'show', key: null, strokes: [] });
  const heldInk = new Map(); // label -> the lines a screen had when it stopped following
  // The web-address page keeps nothing while it is closed, so the server holds the lines for a page that opens later.
  const keepTimers = new Map(); // stream id -> timer
  function keepInk(id, message) {
    clearTimeout(keepTimers.get(id));
    api.browserOutputInk(id, JSON.stringify({ ink: message }), true).catch(() => {});
  }
  function sendInk(label, op) {
    const aid = addressId(label);
    if (!aid) { api.emitTo(label, 'output:ink', op); return; }
    api.browserOutputInk(aid, JSON.stringify({ ink: op })).catch(() => {});
    if (op.op === 'show') keepInk(aid, op);
    else if (op.op === 'draw' || op.op === 'undo' || op.op === 'clear') {
      clearTimeout(keepTimers.get(aid)); // once the drawing pauses, not for every point
      keepTimers.set(aid, setTimeout(() => keepInk(aid, drawing()), 300));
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
    const aspect = m ? m.width / m.height : isStream(key) ? 16 / 9 : store.get().outputAspect || 16 / 9;
    const state = (held.has(label) && lastSent.get(label)) || outputStateFor(key ? cfg(key) : DEFAULT_CONFIG);
    // A screen that keeps what it shows keeps its lines, and cannot be drawn on.
    const ink = held.has(label) ? { ...(heldInk.get(label) ?? noInk()), key: null } : drawing();
    return { state, ink, aspect, presenting: !!label, held: held.has(label) };
  }

  // ----- choosing which screens follow what goes live -----
  const nameOf = (label) => {
    const i = monitors.findIndex((m) => windowLabel(m) === label);
    if (i >= 0) return withTag(`Screen ${i + 1}`, cfg(screenKey(monitors[i])).tag);
    const id = streams.find((s) => streamLabel(s) === label || addressLabel(s) === label) ?? STREAM_KEY;
    return withTag(streamName(id), cfg(id).tag);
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
      if (addressId(label)) keepInk(addressId(label), heldInk.get(label));
      held.add(label);
    }
    targetsChanged();
  }

  function syncStore() {
    const first = monitors.find((m) => open.has(windowLabel(m)));
    const aspect = first ? first.width / first.height : [...open.values()].some(isStream) ? 16 / 9 : null;
    for (const label of held) if (!open.has(label)) held.delete(label);
    for (const label of lastSent.keys()) if (!open.has(label)) lastSent.delete(label);
    targetsChanged();
    store.set({ outputOpen: open.size > 0, ...(aspect ? { outputAspect: aspect } : {}) });
    $('btn-screens-stop').disabled = open.size === 0;
    $('btn-screens-start').disabled = open.size > 0;
    render();
  }

  // ----- starting and stopping -----
  // A stream sent as a web address has a server that runs whenever the stream is switched on, so a streaming program can
  // load the page before the service starts. The page stays empty until presenting begins.
  // The changes to servers run one after another, so two quick changes cannot start the same server twice.
  let serverQueue = Promise.resolve();
  const queued = (task) => {
    const run = serverQueue.then(task, task);
    serverQueue = run.catch(() => {});
    return run;
  };

  async function runSync() {
    for (const id of streams) {
      const c = cfg(id);
      try {
        if (c.on && viaAddress(c)) {
          if (!servers.has(id)) servers.set(id, await api.browserOutputStart(id, c.port, c.network === 'lan'));
        } else if (servers.has(id)) {
          await api.browserOutputStop(id);
          servers.delete(id);
        }
      } catch (e) {
        note(String(e));
      }
    }
    render();
  }
  const syncServers = () => queued(runSync);

  // Starts one stream's server again, for a new port or a change of who can open it.
  const restartServer = (id) => queued(async () => {
    if (servers.has(id)) { await api.browserOutputStop(id).catch(() => {}); servers.delete(id); }
    await runSync();
    const label = addressLabel(id);
    if (open.has(label)) { pushTo(label); refreshInk(label); }
  });

  async function start(key) {
    if (isStream(key) && viaAddress(cfg(key))) {
      await syncServers();
      const label = addressLabel(key);
      open.set(label, key);
      pushTo(label);
      refreshInk(label);
      syncStore();
      return;
    }
    if (isStream(key)) {
      const label = streamLabel(key);
      if (open.has(label)) return;
      try {
        await api.openStreamWindow(label);
        open.set(label, key);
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
    const label = addressLabel(key);
    if (open.get(label) === key) {
      if (servers.has(key)) await api.browserOutputPublish(key, JSON.stringify({ ...outputStateFor(cfg(key)), black: true, columns: [], widget: null }));
      sendInk(label, noInk()); // the page stays open after presenting ends
      open.delete(label);
      syncStore();
    }
    for (const [l, k] of open) if (k === key) await api.closeScreen(l);
  }

  async function startEnabled() {
    note('');
    if (!monitors.length) await refresh();
    let keys = [...monitors.map(screenKey), ...streams].filter((k) => cfg(k).on);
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
    for (const id of streams) if (open.has(addressLabel(id))) await stop(id);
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

  function row(label, control, help) {
    const r = el('div', 'setting-row');
    const name = el('span', 'setting-label', label);
    if (help) name.append(createHelp(help));
    r.append(name, control);
    return r;
  }

  // The screens and streams, in the order of the list: [{ key, stream, title, sub, m }].
  function items() {
    return [
      ...monitors.map((m, i) => ({ key: screenKey(m), stream: false, m, title: withTag(`Screen ${i + 1}`, cfg(screenKey(m)).tag), base: `Screen ${i + 1}`, sub: `${m.name} · ${m.width}×${m.height}` })),
      ...streams.map((id) => ({ key: id, stream: true, title: withTag(streamName(id), cfg(id).tag), base: streamName(id), sub: viaAddress(cfg(id)) ? `Web address · port ${servers.get(id)?.port ?? cfg(id).port}` : 'Window · 1920×1080' })),
    ];
  }
  const isLive = (item) => open.has(item.stream ? (viaAddress(cfg(item.key)) ? addressLabel(item.key) : streamLabel(item.key)) : windowLabel(item.m));

  function listRow(item) {
    const c = cfg(item.key);
    const live = isLive(item);
    const r = el('div', `row screen-row${live ? ' presenting' : ''}${c.on ? '' : ' off'}`);
    r.setAttribute('role', 'option');
    r.setAttribute('aria-selected', String(item.key === selected));
    r.dataset.key = item.key;
    r.id = `screen-opt-${item.key}`;
    const text = el('span', 'grow screen-row-text');
    text.append(el('span', 'screen-row-title', item.title), el('span', 'dim screen-row-sub', item.sub));
    r.append(el('span', 'screen-dot'), text);
    if (live) r.append(el('span', 'screen-chip live', 'Presenting'));
    else if (item.m?.primary) r.append(el('span', 'screen-chip', 'Control'));
    const sw = switchControl(`Use ${item.base}`, c.on, (v) => useScreen(item.key, v));
    sw.tabIndex = -1;
    sw.addEventListener('click', (e) => e.stopPropagation());
    r.append(sw);
    return r;
  }

  function useScreen(key, v) {
    patch(key, { on: v });
    if (isStream(key)) syncServers();
    if (presenting()) (v ? start(key) : stop(key));
    render();
  }

  function select(key, focus = false) {
    selected = key;
    render();
    if (focus) $('screens-panes').querySelector(`.screens-side [data-key="${key}"]`)?.closest('.listbox')?.focus();
  }

  function sectionOf(title, ...rows) {
    const s = el('div', 'section-group');
    const body = el('div', 'section-group-body');
    body.append(...rows);
    s.append(el('div', 'form-section', title), body);
    return s;
  }

  // The settings of the chosen screen or stream, in groups: what it is, how it goes out, how it looks, what it shows.
  function detail(item) {
    const { key } = item;
    const c = cfg(key);
    const m = item.m;
    const byAddress = item.stream && viaAddress(c);
    const live = isLive(item);
    const box = el('div', 'screen-detail section-panel');

    const title = $('screens-detail-title');
    title.textContent = item.title;
    const head = el('div', 'screen-head');
    head.append(el('span', 'hint', item.stream ? (byAddress ? 'A web page for a streaming program' : 'A window for a streaming or meeting program') : `${m.name} · ${m.width}×${m.height}`));
    if (m?.primary) head.append(el('span', 'screen-chip', 'Control display'));
    if (live) head.append(el('span', 'screen-chip live', 'Presenting'));
    box.append(head);

    // General
    const tag = input(null, c.tag, 'Audience, Choir, Lobby…');
    tag.maxLength = MAX_TAG;
    tag.setAttribute('aria-label', 'Label for this screen');
    tag.addEventListener('input', () => {
      patch(key, { tag: tag.value.trim() });
      const t = withTag(item.base, cfg(key).tag);
      title.textContent = t;
      const rowTitle = $('screens-panes').querySelector(`[data-key="${key}"] .screen-row-title`);
      $('screens-detail-title').textContent = t;
      if (rowTitle) rowTitle.textContent = t;
      targetsChanged(); // the Send to buttons use the label
    });
    box.append(sectionOf('General',
      row('Label', tag),
      row(item.stream ? 'Use the stream' : 'Use this screen', switchControl(item.stream ? 'Use the stream' : 'Use this screen', c.on, (v) => useScreen(key, v))),
    ));

    // How a stream goes out
    if (item.stream) {
      const out = [row('Send as', pick('Send the stream as', [['window', 'A window to capture'], ['address', 'A web address']], c.via, async (v) => {
        const was = open.has(streamLabel(key)) || open.has(addressLabel(key));
        if (was) await stop(key);
        patch(key, { via: v, ...(v === 'window' && c.bgMode === 'transparent' ? { bgMode: 'follow' } : {}) });
        await syncServers();
        if (was) await start(key);
        pushAll();
        render();
      }))];
      out.push(el('div', 'form-hint', byAddress
        ? 'Add a browser source (or a web page) in your streaming program and paste the address below. The picture can have a see-through background, so no green screen is needed.'
        : 'A normal window for your streaming or meeting program to capture: choose its name as a window or screen source. It can show a different theme from the projector, for example the green screen lower third.'));
      if (byAddress) {
        out.push(row('Who can open it', pick('Who can open the stream address', [['local', 'This computer only'], ['lan', 'Other computers on this network']], c.network, (v) => {
          patch(key, { network: v });
          restartServer(key);
        })));
        const run = servers.get(key);
        if (c.network === 'lan') out.push(el('div', 'form-hint', run && !run.ip ? 'No network connection was found, so only this computer can open it for now.' : 'Anyone on this network who has the address can watch the screen. Use it on a network you trust. The system may ask to allow the connection through its firewall.'));
        const port = input(null, String(run?.port ?? c.port));
        port.inputMode = 'numeric';
        port.setAttribute('aria-label', 'Port of this stream');
        port.className = 'input port-input';
        port.addEventListener('change', () => {
          const n = Number(port.value.trim());
          if (!Number.isInteger(n) || n < 1024 || n > 65535) { port.value = String(cfg(key).port); note('A port is a number from 1024 to 65535.'); return; }
          if (portInUse(n, key)) { port.value = String(cfg(key).port); note(`Port ${n} is already used by another stream or by the remote control.`); return; }
          patch(key, { port: n });
          restartServer(key);
        });
        out.push(row('Port', port));
        if (c.on) {
          const url = `http://${c.network === 'lan' && run?.ip ? run.ip : '127.0.0.1'}:${run?.port ?? c.port}/`;
          const copy = button('Copy', 'btn small', async () => {
            try { await navigator.clipboard.writeText(url); copy.textContent = 'Copied'; } catch { copy.textContent = 'Select and copy'; }
          });
          const line = el('div', 'obs-url');
          line.append(el('span', 'obs-url-text', url), copy);
          out.push(row('Address', line));
          if (run && run.port !== c.port) out.push(el('div', 'form-hint', `Port ${c.port} was busy, so this stream uses ${run.port} for now.`));
        } else {
          const line = el('div', 'obs-url');
          out.push(row('Address', line, 'Turn this stream on to get its address.'));
        }
      }
      box.append(sectionOf('Output', ...out));
    }

    // Look
    const themes = store.get().themeList.map((t) => [t.id, t.name, () => themeSwatch(t, store)]);
    const look = [row('Theme', pick('Theme', [['', 'Follow the live theme'], ...themes], c.themeId ?? '', (v) => {
      patch(key, { themeId: v === '' ? null : Number(v) });
      pushAll();
      render();
    }))];
    look.push(row('Background', pick('Background', [['follow', 'Follow the live background'], ['color', 'Plain color'], ...(byAddress ? [['transparent', 'See-through']] : [])], c.bgMode, (v) => {
      patch(key, { bgMode: v });
      pushAll();
      render();
    })));
    if (c.bgMode === 'color') {
      const cc = colorControl(BG_PRESETS, 'Screen background color', () => cfg(key).bgColor, (hex) => { patch(key, { bgColor: hex }); cc.sync(); pushAll(); });
      cc.sync();
      look.push(row('Color', cc.el));
    }
    box.append(sectionOf('Look', ...look));

    // Content
    box.append(sectionOf('Content',
      row('Shows', pick('What this screen shows', [['live', 'The live slide'], ['chords', 'Lyrics with chords'], ['chordsonly', 'Chords only'], ['info', 'Clock, timer and info only']], c.shows, (v) => {
        patch(key, { shows: v });
        pushAll();
        for (const label of open.keys()) refreshInk(label);
        render();
      })),
      el('div', 'form-hint', c.shows === 'info'
        ? 'No slide text. Only the items in the theme that show information (clock, service timer, next slide, title).'
        : c.shows === 'chords' || c.shows === 'chordsonly'
          ? `For the band: a song shows ${c.shows === 'chords' ? 'its lyrics with the chords above the words' : 'only its chords'}, in the key you chose. Other slides show as usual.`
          : 'Shows the live slide in the chosen theme. A stage theme can also show the clock, service timer, next slide and title.'),
    ));
    if (item.stream && key !== STREAM_KEY) box.append(sectionOf('Remove', button('Remove this stream', 'btn small', () => removeStream(key), 'Delete this stream and its settings')));
    return box;
  }

  async function addStream(via = 'address') {
    if (streams.length >= MAX_STREAMS) { note(`There can be up to ${MAX_STREAMS} streams.`); return; }
    const next = Math.max(...streams.map((id) => Number(id.split('-')[1] ?? 1))) + 1;
    const id = `stream-${next}`;
    let port = PORT + 1;
    while (portInUse(port)) port += 1;
    streams = [...streams, id];
    setJson(STREAMS_STORAGE, streams);
    patch(id, { via, port });
    selected = id;
    render();
    window.dispatchEvent(new Event('screen-list'));
  }

  async function removeStream(id) {
    if (id === STREAM_KEY) return;
    await stop(id);
    await queued(async () => {
      if (servers.has(id)) { await api.browserOutputStop(id).catch(() => {}); servers.delete(id); }
    });
    clearTimeout(keepTimers.get(id));
    keepTimers.delete(id);
    for (const label of [streamLabel(id), addressLabel(id)]) {
      held.delete(label);
      heldInk.delete(label);
      lastSent.delete(label);
    }
    streams = streams.filter((s) => s !== id);
    setJson(STREAMS_STORAGE, streams);
    delete config[id];
    setJson(STORAGE, config);
    selected = STREAM_KEY;
    targetsChanged();
    render();
    window.dispatchEvent(new Event('screen-list'));
    window.dispatchEvent(new Event('screen-config'));
  }

  // Where the keyboard focus is in the tab, so it can be put back after the lists and settings are drawn again.
  function focusSpot() {
    const a = document.activeElement;
    if (!a || !$('screens-panes').contains(a)) return null;
    return { pane: a.closest('#screens-list-body, #streams-list-body, #screens-body')?.id, list: a.classList.contains('listbox'), key: a.closest('.screen-row')?.dataset.key, label: a.getAttribute('aria-label') };
  }
  function restoreFocus(spot) {
    const pane = spot?.pane && $(spot.pane);
    if (!pane) return;
    let target = null;
    if (spot.list) target = pane.querySelector('.listbox');
    else if (spot.key) target = [...pane.querySelectorAll('.screen-row')].find((r) => r.dataset.key === spot.key)?.querySelector('[role="switch"]');
    else if (spot.label) target = [...pane.querySelectorAll('[aria-label]')].find((x) => x.getAttribute('aria-label') === spot.label);
    target?.focus();
  }

  function render() {
    const spot = focusSpot();
    const all = items();
    if (!all.some((i) => i.key === selected)) selected = (all.find((i) => isLive(i)) ?? all[0]).key;

    // Two lists, Screens and Streams, that act as one choice: the arrow keys go from the last screen to the first stream.
    const makeList = (label, rows) => {
      const list = el('div', 'listbox screens-list');
      list.tabIndex = 0;
      list.setAttribute('role', 'listbox');
      list.setAttribute('aria-label', label);
      list.addEventListener('keydown', (e) => {
        if (e.metaKey || e.ctrlKey || e.altKey || e.target !== list) return;
        const at = all.findIndex((i) => i.key === selected);
        const page = Math.max(1, Math.floor(list.clientHeight / (list.querySelector('.screen-row')?.offsetHeight || 44)) - 1);
        let to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: all.length - 1, PageDown: at + page, PageUp: at - page }[e.key];
        if (e.key === 'Enter') { // on to the settings of the chosen screen
          e.preventDefault();
          $('screens-body').querySelector('button, input')?.focus();
          return;
        }
        if (to === undefined && e.key.length === 1) to = typeAhead.press(e.key, all, at); // Unicode-aware, like the other lists
        if (to === undefined || to < 0) return;
        e.preventDefault();
        select(all[Math.min(all.length - 1, to)].key, true);
      });
      list.addEventListener('click', (e) => {
        const r = e.target.closest('.screen-row');
        if (r) select(r.dataset.key, true);
      });
      list.addEventListener('contextmenu', (e) => {
        const r = e.target.closest('.screen-row');
        if (!r) return;
        e.preventDefault();
        const item = all.find((i) => i.key === r.dataset.key);
        if (!item) return;
        if (selected !== item.key) select(item.key);
        const run = servers.get(item.key);
        const c = cfg(item.key);
        const url = item.stream && viaAddress(c) && c.on ? `http://${c.network === 'lan' && run?.ip ? run.ip : '127.0.0.1'}:${run?.port ?? c.port}/` : null;
        openContextMenu({ x: e.clientX, y: e.clientY, items: [
          { label: c.on ? 'Turn off' : 'Turn on', onClick: () => { useScreen(item.key, !c.on); } },
          url && { label: 'Copy address', onClick: () => navigator.clipboard.writeText(url) },
          !item.stream && { label: 'Identify screens', onClick: () => api.identifyScreens() },
          item.stream && item.key !== STREAM_KEY && 'separator',
          item.stream && item.key !== STREAM_KEY && { label: 'Remove stream', onClick: () => removeStream(item.key) },
        ] });
      });
      if (!rows.length) list.append(el('div', 'listbox-empty', 'No screens found yet. Use Refresh.'));
      for (const item of rows) list.append(listRow(item));
      const chosen = rows.find((i) => i.key === selected);
      if (chosen) list.setAttribute('aria-activedescendant', `screen-opt-${chosen.key}`);
      return list;
    };
    $('screens-list-body').replaceChildren(makeList('Screens', all.filter((i) => !i.stream)));
    $('streams-list-body').replaceChildren(makeList('Streams', all.filter((i) => i.stream)));
    $('btn-stream-add').disabled = streams.length >= MAX_STREAMS;
    $('screens-body').replaceChildren(detail(all.find((i) => i.key === selected)));
    $('screens-panes').querySelector('.screens-side .row[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
    restoreFocus(spot);
  }

  // ----- wiring -----
  $('btn-stream-add').addEventListener('click', () => {
    const r = $('btn-stream-add').getBoundingClientRect();
    openContextMenu({ x: r.left, y: r.bottom, items: [
      { label: 'Web address stream', onClick: () => addStream('address') },
      { label: 'Window stream', onClick: () => addStream('window') },
    ] });
  });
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
  syncServers();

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
    previewChoices: () => [...monitors.map((m, i) => ({ value: screenKey(m), label: withTag(`Screen ${i + 1}`, cfg(screenKey(m)).tag) })), ...streams.map((id) => ({ value: id, label: withTag(streamName(id), cfg(id).tag) }))].filter((c) => cfg(c.value).on),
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
