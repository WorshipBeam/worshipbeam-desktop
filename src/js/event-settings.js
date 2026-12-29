import { el } from './components/form.js';
import { getPref, setPref } from './prefs.js';
import { displaySettingRows } from './display.js';

// "Event settings", an expandable part of the Events tab's right pane under the timer: the display settings (transliteration,
// stanza numbers, lines per slide ...) of the open event. Every item of the event follows them, unless it has its own. A
// setting left on "Same as default" follows the one in the Songs and Bible tabs. `target` is the events view's eventDisplay.
export function createEventSettings(target, store) {
  const wrap = el('div', 'event-settings');
  const toggle = el('button', 'settings-toggle', 'Event settings');
  toggle.type = 'button';
  const panel = el('div', 'settings');
  wrap.append(toggle, panel);
  let open = getPref('eventSettingsOpen') === '1';

  function sync() {
    wrap.hidden = !target.available(); // a template, or no event open
    toggle.setAttribute('aria-expanded', String(open));
    panel.hidden = !open || wrap.hidden;
    if (!panel.hidden) panel.replaceChildren(displaySettingRows({ values: target.get(), sameLabel: 'Same as default', set: (k, v) => target.set(k, v), splitOn: store.get().display.verseSplitOn }));
  }
  toggle.addEventListener('click', () => {
    open = !open;
    setPref('eventSettingsOpen', open ? '1' : '0');
    sync();
  });
  target.onChange(sync);
  store.subscribe((_, changed) => { if (changed.includes('display')) sync(); }); // a setting that is turned on has a row here
  sync();
  return wrap;
}
