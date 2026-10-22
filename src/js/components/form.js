// Small DOM helpers shared by dialogs. Text always goes in with textContent / value.
export function el(tag, className, text) {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (text !== undefined) e.textContent = text;
  return e;
}

// Where a dialog reports an error. Setting its text shows the error in a popup over the dialog (after the current
// handler finishes, so a focus() call that follows the assignment does not pull focus out of the popup). Clearing it
// does nothing, so existing `error.textContent = ''` calls stay harmless.
export function errorLine() {
  const e = el('div', 'form-error');
  Object.defineProperty(e, 'textContent', {
    get: () => '',
    set(text) { if (text) queueMicrotask(() => import('./error-dialog.js').then((m) => m.showError(text))); },
  });
  return e;
}

export function button(label, className, onClick, title) {
  const b = el('button', className, label);
  b.type = 'button';
  if (title) b.title = title;
  b.addEventListener('click', onClick);
  return b;
}

// An on/off switch. Returns the button; onChange gets the new value.
export function toggle(label, value, onChange) {
  const b = el('button', 'switch');
  b.type = 'button';
  b.setAttribute('role', 'switch');
  b.setAttribute('aria-label', label);
  b.setAttribute('aria-checked', String(!!value));
  b.append(el('span', 'switch-knob'));
  b.addEventListener('click', () => {
    const next = b.getAttribute('aria-checked') !== 'true';
    b.setAttribute('aria-checked', String(next));
    onChange(next);
  });
  return b;
}

export function field(labelText, id, control) {
  const wrap = el('div', 'field');
  const label = el('label', '', labelText);
  label.htmlFor = id;
  wrap.append(label, control);
  return wrap;
}

export function input(id, value, placeholder = '') {
  const e = el('input', 'input');
  if (id) e.id = id;
  e.type = 'text';
  e.autocomplete = 'off';
  e.spellcheck = false;
  e.value = value ?? '';
  e.placeholder = placeholder;
  return e;
}

export function textarea(className, value) {
  const t = el('textarea', `textarea ${className}`);
  t.spellcheck = false;
  t.value = value ?? '';
  return t;
}

export const COMMON_LANGS = ['ml', 'ta', 'te', 'kn', 'hi', 'bn', 'en'];

// Language names are always shown in English ("Malayalam", not the native script).
const englishNames = new Intl.DisplayNames(['en'], { type: 'language' });
export function languageName(code) {
  try { return englishNames.of(code) ?? code; } catch { return code; }
}

// Resolves to true when the user confirms. Cancel is focused first, so Enter never deletes by accident.
export function confirmDialog({ openModal, title, build, confirmLabel, danger = true }) {
  return new Promise((resolve) => {
    let answered = false;
    const answer = (value, close) => { answered = true; resolve(value); close(); };
    openModal({
      title,
      build,
      onClose: () => { if (!answered) resolve(false); },
      actions: [
        { label: 'Cancel', onClick: (close) => answer(false, close) },
        { label: confirmLabel, danger, primary: !danger, onClick: (close) => answer(true, close) },
      ],
    });
  });
}
