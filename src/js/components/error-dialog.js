import { openModal } from './modal.js';
import { el } from './form.js';

// Every error the user can hit is shown in a popup with an OK button, never as a small line that is easy to miss.
export function showError(message, title = 'Something went wrong') {
  openModal({
    title,
    build(body) { body.append(el('div', 'confirm-text', String(message))); },
    actions: [{ label: 'OK', primary: true, onClick: (close) => close() }],
  });
}
