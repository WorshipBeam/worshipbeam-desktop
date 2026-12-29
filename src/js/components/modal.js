import { on } from '../shortcuts.js';

// Modal with focus trap; restores focus to the previously focused element on close.
// build(bodyEl) fills the body; actions: [{ label, primary, danger, left, onClick(close) }]; onClose runs after closing.
// canClose() is asked before Escape or a backdrop click closes the dialog (not for explicit buttons).
// onEnter() runs when Enter is pressed in a one-line text field of the dialog (the usual "submit").
export function openModal({ title, build, actions, onClose = () => {}, wide = false, canClose = () => true, onEnter = null }) {
  const previous = document.activeElement;
  const backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop';
  const box = document.createElement('div');
  box.className = wide ? 'modal wide' : 'modal';
  box.setAttribute('role', 'dialog');
  box.setAttribute('aria-modal', 'true');
  const h = document.createElement('div');
  h.className = 'modal-title';
  h.textContent = title;
  box.setAttribute('aria-label', title);
  const body = document.createElement('div');
  body.className = 'modal-body';
  const bar = document.createElement('div');
  bar.className = 'modal-actions';

  let off = () => {};
  const close = () => {
    off();
    backdrop.remove();
    onClose();
    if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
  };

  // Parts made inert (while work runs, say) cannot take focus, so Tab must not count them.
  const focusables = () => [...box.querySelectorAll('button:not(:disabled), input:not(:disabled), textarea:not(:disabled), [tabindex="0"]')].filter((e) => !e.closest('[inert]') && e.getAttribute('tabindex') !== '-1'); // nor do the unchosen tabs
  for (const a of actions) {
    const b = document.createElement('button');
    b.className = 'btn' + (a.primary ? ' primary' : '') + (a.danger ? ' danger' : '') + (a.left ? ' left' : '');
    b.textContent = a.label;
    b.addEventListener('click', () => a.onClick(close));
    bar.append(b);
  }
  const lefts = bar.querySelectorAll('.btn.left');
  lefts[lefts.length - 1]?.classList.add('left-end');
  box.append(h, body, bar);
  backdrop.append(box);
  document.body.append(backdrop);
  build(body);

  box.addEventListener('keydown', (e) => {
    if (onEnter && e.key === 'Enter' && e.target instanceof HTMLInputElement && !e.isComposing) {
      e.preventDefault();
      onEnter();
      return;
    }
    if (e.key !== 'Tab') return;
    const f = focusables();
    const first = f[0], last = f[f.length - 1];
    if (e.shiftKey && document.activeElement === first) { last.focus(); e.preventDefault(); }
    else if (!e.shiftKey && document.activeElement === last) { first.focus(); e.preventDefault(); }
  });
  backdrop.addEventListener('mousedown', (e) => { if (e.target === backdrop && canClose()) close(); });
  off = on('escape', () => { if (canClose()) close(); return true; });
  (focusables()[0] ?? box).focus();
  return close;
}
