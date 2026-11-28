// Output window: renders text only. No UI, no store.
// The same page also runs as an OBS browser source, served by the app on this computer's own address. There it has
// no Tauri bridge and receives the state as server-sent events instead.
import { createStage } from './render.js';
import { createInk } from './ink.js';
import { initDesktopFeel } from './desktop.js';

initDesktopFeel(); // no right-click menu, zoom or file-drop navigation on the output and stream windows either

const tauri = window.__TAURI__;
const stageEl = document.getElementById('stage');
const content = document.getElementById('content');
const ink = createInk(document.body);

if (tauri) {
  const { invoke } = tauri.core;
  const { emit } = tauri.event;
  // Each screen's window has its own label (out-0, out-1 ...); the control window sends state to it by label.
  // The window's own listen() only hears events sent to this label (the global listen() hears every window's).
  const me = tauri.webviewWindow.getCurrentWebviewWindow();
  const label = me.label;
  const stage = createStage(stageEl, content, document.body, { camera: true, onVideo: (state) => emit('output:video-state', { label, ...state }) });

  me.listen('output:state', (e) => stage.render(e.payload, { animate: true })).then(() => emit('output:ready', { label }));
  me.listen('output:video', (e) => stage.control(e.payload));
  me.listen('output:ink', (e) => ink.apply(e.payload));
  new ResizeObserver(() => stage.refit()).observe(stageEl);

  // Escape ends the presentation on every screen (like PowerPoint), instead of leaving fullscreen.
  // The arrow keys and Page Up / Page Down move the slides from here too, B blacks the screen, X blanks the text and C clears it; the control window does the stepping.
  const KEYS = { b: 'black', c: 'clear', x: 'blank' };
  const STEP = { ArrowRight: 1, PageDown: 1, ArrowLeft: -1, PageUp: -1 };
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      invoke('close_all_screens');
    } else if (e.metaKey || e.ctrlKey || e.altKey) {
      return;
    } else if (STEP[e.key]) {
      e.preventDefault();
      emit('output:step', { delta: STEP[e.key] });
    } else if (KEYS[e.key.toLowerCase()]) {
      e.preventDefault();
      emit('output:key', { action: KEYS[e.key.toLowerCase()] });
    }
  });
} else {
  document.documentElement.style.background = 'transparent';
  document.body.style.background = 'transparent';
  const stage = createStage(stageEl, content, document.body, {});
  // Picture and video addresses point at files on the computer (asset://); the server hands the same files out here.
  const FILE = /^(?:asset:\/\/localhost|http:\/\/asset\.localhost)\/(.+)$/;
  const localize = (v) => {
    if (typeof v === 'string') return v.replace(FILE, '/file?p=$1');
    if (Array.isArray(v)) return v.map(localize);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, localize(x)]));
    return v;
  };
  // EventSource reconnects by itself when the app restarts the server.
  const source = new EventSource('/events');
  source.onmessage = (e) => {
    const data = JSON.parse(e.data);
    if (data.ink) ink.apply(data.ink);
    else stage.render(localize(data), { animate: true });
  };
  new ResizeObserver(() => stage.refit()).observe(stageEl);
}
