import * as api from './api.js';
import { getPref, setPref } from './prefs.js';
import { openModal } from './components/modal.js';
import { el } from './components/form.js';
import { showError } from './components/error-dialog.js';

// Looking for a newer version of the app on worshipbeam.com. It only ever tells the user; the user downloads the
// installer. Every failure is quiet unless the user asked for the check.
const DAY = 24 * 60 * 60 * 1000;

export const autoCheckOn = () => getPref('updateCheck') !== '0'; // on unless switched off
export const setAutoCheck = (on) => setPref('updateCheck', on ? '1' : '0');

// Resolves to { state: 'newer' | 'current' | 'none' | 'offline', info }. 'none': the site has no update file yet.
// The newer version, if any, is also put in the store (`update`) and remembered for the next start.
export async function checkForUpdates(store) {
  let result;
  try {
    const status = await api.checkForUpdates();
    result = status ? { state: status.newer ? 'newer' : 'current', info: status } : { state: 'none' };
    setPref('lastUpdateCheck', String(Date.now()));
  } catch {
    result = { state: 'offline' };
  }
  const found = result.state === 'newer' ? result.info : null;
  setPref('updateInfo', found ? JSON.stringify(found) : '');
  store.set({ update: found });
  return result;
}

// At start-up: show a version found earlier (if it is still newer than the one running), then, if it has been a day
// since the last check, look again in the background.
export async function startUpdates(store) {
  try {
    const saved = JSON.parse(getPref('updateInfo', '') || 'null');
    if (saved && saved.current === (await api.getAppVersion())) store.set({ update: saved });
  } catch { /* a damaged note is simply ignored */ }
  if (autoCheckOn() && Date.now() - Number(getPref('lastUpdateCheck', '0')) > DAY) checkForUpdates(store);
}

// A new version is announced once: a small dialog the first time it is found. Never while presenting (the dialog
// would sit on the control window mid-service); it is offered again at the next start. Settings always shows it.
export function announceUpdates(store) {
  let open = false;
  const maybe = () => {
    const found = store.get().update;
    if (!found || open || store.get().outputOpen || document.querySelector('.modal-backdrop') || getPref('updateAnnounced') === found.version) return;
    open = true;
    setPref('updateAnnounced', found.version);
    openModal({
      title: 'Update available',
      onClose: () => { open = false; },
      build(body) {
        body.append(el('div', 'confirm-text', `WorshipBeam ${found.version} is available. You have ${found.current}.`));
        if (found.notes) body.append(el('div', 'update-notes', found.notes));
        body.append(el('div', 'hint', 'Close WorshipBeam, then open the downloaded installer. Your songs, events, themes and settings are kept.'));
      },
      actions: [
        { label: 'Later', onClick: (close) => close() },
        ...((found.download ?? found.page) ? [{ label: 'Download', primary: true, onClick: (close) => { api.openDownload(found.download ?? found.page).catch(() => {}); close(); } }] : []),
      ],
    });
  };
  store.subscribe((_, changed) => { if (changed.includes('update')) maybe(); });
}

// A newer song library came with this version of the app. Updating replaces the user's songs, so it is only ever done
// when the user agrees, and a copy of the old library is kept. Asked at every start until the user updates; never
// while presenting or over another dialog. `onUpdated` runs once the new library is in place.
export async function announceLibraryUpdate(store, onUpdated) {
  let available = false;
  try { available = await api.libraryUpdateAvailable(); } catch { return; }
  if (!available || store.get().outputOpen || document.querySelector('.modal-backdrop')) return;
  let busy = false;
  const error = el('div', 'form-error');
  error.setAttribute('role', 'alert');
  openModal({
    title: 'Song library update',
    build(body) {
      body.append(
        el('div', 'confirm-text', 'This version comes with an updated song library: corrected lyrics, and songs can now be found by typing them in English letters.'),
        el('div', 'confirm-text', 'Updating replaces your song library. Songs you added and changes you made to songs will be removed. This cannot be undone. Songs you added stay in your events as text slides.'),
      );
      body.append(error);
    },
    actions: [
      { label: 'Not now', onClick: (close) => close() },
      {
        label: 'Update songs',
        danger: true,
        async onClick(close) {
          if (busy) return;
          busy = true;
          try {
            await api.applyLibraryUpdate();
          } catch (e) {
            showError(e);
            busy = false;
            return;
          }
          close();
          onUpdated();
        },
      },
    ],
  });
}
