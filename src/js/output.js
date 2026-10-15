// Output window: renders text only. No UI, no store.
import { createStage } from './render.js';
import { initDesktopFeel } from './desktop.js';

initDesktopFeel(); // no right-click menu, zoom or file-drop navigation on the output and stream windows either

const { invoke } = window.__TAURI__.core;
const { emit } = window.__TAURI__.event;
// Each screen's window has its own label (out-0, out-1 ...); the control window sends state to it by label.
// The window's own listen() only hears events sent to this label (the global listen() hears every window's).
const me = window.__TAURI__.webviewWindow.getCurrentWebviewWindow();
const label = me.label;
const stageEl = document.getElementById('stage');
const stage = createStage(stageEl, document.getElementById('content'), document.body, { onVideo: (state) => emit('output:video-state', { label, ...state }) });

me.listen('output:state', (e) => stage.render(e.payload, { animate: true })).then(() => emit('output:ready', { label }));
me.listen('output:video', (e) => stage.control(e.payload));
new ResizeObserver(() => stage.refit()).observe(stageEl);

// Escape ends the presentation on every screen (like PowerPoint), instead of leaving fullscreen.
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    e.preventDefault();
    invoke('close_all_screens');
  }
});
