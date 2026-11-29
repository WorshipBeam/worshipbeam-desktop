import { placePopup } from './popup.js';
import { on } from '../shortcuts.js';
import { icon } from '../icons.js';

// A small "?" button next to a setting. Its text shows in one tooltip that all the buttons share: after a short wait when the
// pointer rests on the button, at once on keyboard focus or a click. Escape, moving away, clicking elsewhere and scrolling
// close it. The text is read when the tooltip opens, so it can be a function that gives the current text (a size in pixels).
// The text is also the button's accessible label, so a screen reader reads it on focus. A warning (createWarning) is the
// same button and tooltip with a yellow warning sign instead of the "?".
const texts = new WeakMap(); // button -> text, or a function that returns it
let tip = null;
let owner = null;
let waiting = null;
let pressed = null; // the button the pointer went down on: where the button takes focus on a click (Windows, Linux), that click opens the tip, not the focus
let offEscape = () => {};
let wired = false;

const textOf = (btn) => {
  const t = texts.get(btn);
  return typeof t === 'function' ? t() : t;
};

// The label is the help text, so a text that is computed can have changed since the button was made. Refreshed whenever the
// pointer or the focus arrives, before the tip itself opens.
function refreshLabel(btn) {
  btn.setAttribute('aria-label', `${btn.classList.contains('warn-btn') ? 'Warning' : 'Help'}: ${textOf(btn)}`);
}

function hide() {
  clearTimeout(waiting);
  waiting = null;
  if (!owner) return;
  owner.setAttribute('aria-expanded', 'false');
  owner = null;
  tip.hidden = true;
  offEscape();
}

function show(btn) {
  clearTimeout(waiting);
  waiting = null;
  if (owner === btn) return;
  hide();
  if (!tip) {
    tip = document.createElement('div');
    tip.className = 'help-tip';
    tip.setAttribute('role', 'tooltip');
    document.body.append(tip);
  }
  tip.textContent = textOf(btn);
  refreshLabel(btn);
  tip.hidden = false;
  placePopup(tip, btn);
  owner = btn;
  btn.setAttribute('aria-expanded', 'true');
  offEscape = on('escape', () => { hide(); return true; });
}

const buttonAt = (e) => e.target.closest?.('.help-btn') ?? null;

// One set of listeners for every button (event delegation), added when the first button is made.
function wire() {
  if (wired) return;
  wired = true;
  document.addEventListener('pointerover', (e) => {
    if (owner && !owner.isConnected) hide(); // its panel was rebuilt while the tip was open
    const btn = buttonAt(e);
    if (btn) refreshLabel(btn);
    if (btn && btn !== owner && !waiting) waiting = setTimeout(() => show(btn), 350); // one wait, not a poll
  });
  document.addEventListener('pointerout', (e) => {
    const btn = buttonAt(e);
    if (btn && !btn.contains(e.relatedTarget)) hide();
  });
  document.addEventListener('focusin', (e) => {
    const btn = buttonAt(e);
    if (!btn) return;
    refreshLabel(btn);
    if (btn !== pressed) show(btn);
  });
  document.addEventListener('focusout', (e) => { if (buttonAt(e)) { pressed = null; hide(); } });
  document.addEventListener('click', (e) => {
    const btn = buttonAt(e);
    pressed = null;
    if (!btn) return;
    if (owner === btn) hide(); else show(btn);
  });
  document.addEventListener('pointerdown', (e) => { pressed = buttonAt(e); if (!pressed) hide(); }, true);
  // The focus on a press comes before the pointer goes up, so by then `pressed` has done its job. Without this a press that is
  // dragged off the button (no click) would leave it set, and the next keyboard focus on that button would show nothing.
  for (const type of ['pointerup', 'pointercancel']) document.addEventListener(type, () => { pressed = null; }, true);
  document.addEventListener('scroll', hide, true);
}

function createTipButton(text) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'help-btn';
  btn.setAttribute('aria-expanded', 'false');
  texts.set(btn, text);
  wire();
  return btn;
}

// `text`: the help, or a function that returns it when the tooltip opens.
export function createHelp(text) {
  const btn = createTipButton(text);
  btn.textContent = '?';
  refreshLabel(btn);
  return btn;
}

// Returns { el, show(words) }: show(words) shows the sign with that text, show(null) hides it.
export function createWarning() {
  const btn = createTipButton('');
  btn.classList.add('warn-btn');
  btn.append(icon('triangle-alert', 16));
  btn.hidden = true;
  const show = (words) => {
    if (owner === btn && words !== texts.get(btn)) hide();
    btn.hidden = !words;
    texts.set(btn, words ?? '');
    refreshLabel(btn);
  };
  return { el: btn, show };
}
