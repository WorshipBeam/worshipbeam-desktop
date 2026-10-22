import * as api from './api.js';
import { showError } from './components/error-dialog.js';

// Script errors and unhandled promise rejections are written to the app's log file (Settings has Open log folder
// and Copy log). Errors the app shows to the user itself are not repeated here.
export function initErrorLog() {
  const report = (message, source) => {
    // If even logging fails there is nothing more to do: it must never cause another error.
    api.logFrontendError(String(message).slice(0, 4000), source).catch(() => {});
  };
  window.addEventListener('error', (e) => report(e.message, `${e.filename ?? ''}:${e.lineno ?? 0}`));
  window.addEventListener('unhandledrejection', (e) => report(e.reason?.stack ?? e.reason, 'unhandled promise'));
}

// "Diagnostics" part of Settings: where the log is, and a way to copy it into an email.
export function createDiagnosticsSection() {
  const wrap = document.createElement('div');
  const title = document.createElement('div');
  title.className = 'form-section';
  title.textContent = 'Problems';
  const hint = document.createElement('div');
  hint.className = 'hint';
  hint.textContent = 'If something goes wrong, the app keeps a log. Copy it and send it to whoever helps you.';
  const status = document.createElement('div');
  status.className = 'form-hint';
  const row = document.createElement('div');
  row.className = 'reset-row';

  const button = (label, onClick) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'btn';
    b.textContent = label;
    b.addEventListener('click', async () => {
      status.textContent = '';
      try {
        status.textContent = await onClick();
      } catch (e) {
        showError(e);
      }
    });
    return b;
  };
  row.append(
    button('Copy log', async () => {
      await navigator.clipboard.writeText(await api.readLog());
      return 'The log is copied. Paste it into your message.';
    }),
    button('Open log folder', async () => {
      await api.openLogFolder();
      return '';
    }),
  );
  wrap.append(title, hint, row, status);
  return wrap;
}
