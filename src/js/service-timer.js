import { widgetTime } from './render.js';
import { createSelect } from './components/select.js';
import { el, input } from './components/form.js';
import { getJson, setJson, setPref } from './prefs.js';

// The service timer: one countdown or stopwatch that you control from the right pane. Any theme can show it
// (a "Service timer" item), on any screen, whatever slide is live. It carries absolute timestamps, so every
// screen shows the same value without being told each second.
const KEY = 'serviceTimer';
const DEFAULTS = { mode: 'down', durationMs: 300000 };

const fresh = (mode, durationMs) => ({
  mode,
  durationMs,
  running: false,
  endsAt: null,
  startedAt: null,
  remainingMs: durationMs,
  elapsedMs: 0,
});

export function loadServiceTimer() {
  const saved = getJson(KEY, {});
  const mode = saved.mode === 'up' ? 'up' : 'down';
  const ms = Number.isFinite(saved.durationMs) && saved.durationMs > 0 ? saved.durationMs : DEFAULTS.durationMs;
  return fresh(mode, ms);
}

const save = (t) => setJson(KEY, { mode: t.mode, durationMs: t.durationMs });

export function startTimer(t, now = Date.now()) {
  if (t.running) return t;
  if (t.mode === 'down') {
    const left = t.remainingMs > 0 ? t.remainingMs : t.durationMs; // starting a finished countdown begins again
    return { ...t, running: true, remainingMs: left, endsAt: now + left };
  }
  return { ...t, running: true, startedAt: now };
}

export function pauseTimer(t, now = Date.now()) {
  if (!t.running) return t;
  if (t.mode === 'down') return { ...t, running: false, remainingMs: Math.max(0, t.endsAt - now), endsAt: null };
  return { ...t, running: false, elapsedMs: t.elapsedMs + (now - t.startedAt), startedAt: null };
}

export const resetTimer = (t) => fresh(t.mode, t.durationMs);
export const setTimerMode = (t, mode) => fresh(mode, t.durationMs);
export const setTimerDuration = (t, durationMs) => fresh(t.mode, durationMs);

// What a screen needs to draw the timer.
export const timerWidget = (t) => ({
  type: 'timer',
  mode: t.mode,
  target: null,
  running: t.running,
  endsAt: t.endsAt,
  remainingMs: t.remainingMs,
  startedAt: t.startedAt,
  elapsedMs: t.elapsedMs,
});

// The service timer in the right pane: a strip like "Display settings" that shows the time and opens the controls.
// Every change goes through store.serviceTimer, which also updates the screens.
export function createServiceTimerSection(store) {
  const section = el('div', 'timer-section');
  const head = el('button', 'settings-toggle');
  head.type = 'button';
  const value = el('span', 'toggle-value');
  head.append(el('span', '', 'Service timer'), value);
  const wrap = el('div', 'service-timer');
  const toggle = el('button', 'btn small primary', 'Start');
  toggle.type = 'button';
  const reset = el('button', 'btn small', 'Reset');
  reset.type = 'button';
  const minutes = input('', '5');
  minutes.inputMode = 'numeric';
  minutes.maxLength = 4;
  minutes.setAttribute('aria-label', 'Countdown minutes');
  const minutesBox = el('div', 'number-field');
  minutesBox.append(minutes, el('span', 'hint', 'minutes'));
  const mode = createSelect({ label: 'Timer type', onChange: (v) => set(setTimerMode(store.get().serviceTimer, v)) });
  mode.setOptions([{ value: 'down', label: 'Countdown' }, { value: 'up', label: 'Stopwatch' }]);

  const set = (t) => { save(t); store.set({ serviceTimer: t }); };

  toggle.addEventListener('click', () => {
    const t = store.get().serviceTimer;
    set(t.running ? pauseTimer(t) : startTimer(t));
  });
  reset.addEventListener('click', () => set(resetTimer(store.get().serviceTimer)));
  minutes.addEventListener('change', () => {
    const m = Number(minutes.value);
    if (Number.isFinite(m) && m >= 1 && m <= 1440) set(setTimerDuration(store.get().serviceTimer, Math.round(m * 60000)));
    else minutes.value = String(Math.round(store.get().serviceTimer.durationMs / 60000));
  });

  const buttons = el('div', 'timer-buttons');
  buttons.append(toggle, reset);
  const settings = el('div', 'timer-settings');
  settings.append(mode.el, minutesBox);
  wrap.append(buttons, settings);
  section.append(head, wrap);

  const syncOpen = () => {
    const open = store.get().timerOpen;
    head.setAttribute('aria-expanded', String(open));
    wrap.hidden = !open;
  };
  head.addEventListener('click', () => {
    const open = !store.get().timerOpen;
    store.set({ timerOpen: open });
    setPref('timerOpen', open ? '1' : '0');
  });
  syncOpen();

  let ticker = null;
  function paint() {
    const t = store.get().serviceTimer;
    const { text, done } = widgetTime(timerWidget(t));
    value.textContent = text;
    value.classList.toggle('done', done && t.mode === 'down');
    toggle.textContent = t.running ? 'Pause' : t.mode === 'down' ? (t.remainingMs < t.durationMs ? 'Resume' : 'Start') : t.elapsedMs > 0 ? 'Resume' : 'Start';
    mode.setValue(t.mode);
    minutesBox.hidden = t.mode !== 'down';
    if (document.activeElement !== minutes) minutes.value = String(Math.round(t.durationMs / 60000));
  }

  // Ticks once a second, only while the timer runs and this panel is on screen.
  function schedule() {
    clearTimeout(ticker);
    ticker = null;
    paint();
    if (store.get().serviceTimer.running && head.offsetParent !== null) {
      ticker = setTimeout(schedule, 1000 - (Date.now() % 1000));
    }
  }

  store.subscribe((_, changed) => {
    if (changed.includes('timerOpen')) syncOpen();
    if (changed.includes('serviceTimer') || changed.includes('tab')) schedule();
  });
  schedule();
  return section;
}
