import { placePopup } from './popup.js';
import { on } from '../shortcuts.js';

// A small "?" button next to a setting. Its text shows in one tooltip that all the buttons share: after a short wait when the
// pointer rests on the button, at once on keyboard focus or a click. Escape, moving away, clicking elsewhere and scrolling
// close it. The text is read when the tooltip opens, so it can be a function that gives the current text (a size in pixels).
// The text is also the button's accessible label, so a screen reader reads it on focus.
const texts = new WeakMap(); // button -> text, or a function that returns it
let tip = null;
let owner = null;
let waiting = null;
let offEscape = () => {};
let wired = false;

const textOf = (btn) => {
  const t = texts.get(btn);
  return typeof t === 'function' ? t() : t;
};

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
    if (btn && btn !== owner && !waiting) waiting = setTimeout(() => show(btn), 350); // one wait, not a poll
  });
  document.addEventListener('pointerout', (e) => {
    const btn = buttonAt(e);
    if (btn && !btn.contains(e.relatedTarget)) hide();
  });
  document.addEventListener('focusin', (e) => { const btn = buttonAt(e); if (btn) show(btn); });
  document.addEventListener('focusout', (e) => { if (buttonAt(e)) hide(); });
  document.addEventListener('click', (e) => {
    const btn = buttonAt(e);
    if (!btn) return;
    if (owner === btn) hide(); else show(btn);
  });
  document.addEventListener('pointerdown', (e) => { if (!buttonAt(e)) hide(); }, true);
  document.addEventListener('scroll', hide, true);
}

// `text`: the help, or a function that returns it when the tooltip opens.
export function createHelp(text) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'help-btn';
  btn.textContent = '?';
  btn.setAttribute('aria-expanded', 'false');
  texts.set(btn, text);
  btn.setAttribute('aria-label', `Help: ${textOf(btn)}`);
  wire();
  return btn;
}
