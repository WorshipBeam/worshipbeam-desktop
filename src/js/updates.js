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
// Beta versions are off unless the user opts in. The check then also reads the beta file and offers the higher version.
export const betaOn = () => getPref('betaUpdates') === '1';
export const setBeta = (on) => setPref('betaUpdates', on ? '1' : '0');

// Resolves to { state: 'newer' | 'current' | 'none' | 'offline', info }. 'none': the site has no update file yet.
// The newer version, if any, is also put in the store (`update`) and remembered for the next start.
let latestCheck = 0;
export async function checkForUpdates(store) {
  const mine = ++latestCheck; // a check that is overtaken by a newer one (the Beta switch) does not store its answer
  let result;
  try {
    const status = await api.checkForUpdates(betaOn());
    result = status ? { state: status.newer ? 'newer' : 'current', info: status } : { state: 'none' };
    setPref('lastUpdateCheck', String(Date.now()));
  } catch {
    result = { state: 'offline' };
  }
  // Offline says nothing about what is out there: a version found earlier stays shown.
  if (result.state === 'offline' || mine !== latestCheck) return result;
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
    const [version, build] = await Promise.all([api.getAppVersion(), api.getAppBuild()]);
    if (saved && saved.current === version && saved.current_build === build && (saved.channel !== 'beta' || betaOn())) store.set({ update: saved }); // a beta found earlier is dropped once Beta is off
  } catch { /* a damaged note is simply ignored */ }
  if (autoCheckOn() && Date.now() - Number(getPref('lastUpdateCheck', '0')) > DAY) checkForUpdates(store);
}

// "Update and restart": downloads the signed update, installs it and restarts. The app closes the output screens when it
// restarts, so it is refused while presenting. A failure is shown in a pop-up, with the manual download as the fallback.
let installing = false;
export async function installUpdate(store) {
  if (installing) return;
  if (store.get().outputOpen) { showError('Stop presenting first. WorshipBeam restarts to finish the update, which would close the screens.'); return; }
  const text = el('div', 'confirm-text', 'Downloading…');
  const bar = el('div', 'progress');
  const fill = el('div', 'progress-fill moving');
  bar.append(fill);
  const close = openModal({ title: 'Updating WorshipBeam', canClose: () => false, build(body) { body.append(text, bar, el('div', 'hint', 'WorshipBeam restarts when it is done. Your songs, events, themes and settings are kept.')); }, actions: [] });
  installing = true;
  let off = () => {};
  try {
    off = await api.listen('update:progress', (e) => {
      const [done, total] = e.payload;
      if (total) { fill.classList.remove('moving'); fill.style.transform = `scaleX(${Math.min(1, done / total)})`; text.textContent = `Downloading… ${Math.round((done / total) * 100)}%`; }
    });
    await api.installUpdate(betaOn() ? store.get().update?.channel ?? 'stable' : 'stable'); // restarts the app when it succeeds
  } catch (e) {
    off();
    installing = false;
    close();
    showError(`${e}\n\nYou can still download the installer from worshipbeam.com/download.`, 'Update');
  }
}

// "1.0.0 (14)": the version with its build number, which tells two builds of one version apart.
export const shownVersion = (version, build) => (build ? `${version} (${build})` : version);
const announceKey = (found) => `${found.version}+${found.build ?? 0}`;

// A new version is announced once: a small dialog the first time it is found. Never while presenting (the dialog
// would sit on the control window mid-service); it is offered again at the next start. Settings always shows it.
export function announceUpdates(store) {
  let open = false;
  const maybe = () => {
    const found = store.get().update;
    if (!found || open || store.get().outputOpen || document.querySelector('.modal-backdrop') || getPref('updateAnnounced') === announceKey(found)) return;
    open = true;
    setPref('updateAnnounced', announceKey(found));
    openModal({
      title: 'Update available',
      onClose: () => { open = false; },
      build(body) {
        body.append(el('div', 'confirm-text', `WorshipBeam ${shownVersion(found.version, found.build)} is available. You have ${shownVersion(found.current, found.current_build)}.`));
        if (found.notes) body.append(el('div', 'update-notes', found.notes));
        body.append(el('div', 'hint', found.installable ? 'WorshipBeam downloads it, installs it and restarts. Your songs, events, themes and settings are kept.' : 'Close WorshipBeam, then open the downloaded installer. Your songs, events, themes and settings are kept.'));
      },
      actions: [
        { label: 'Later', onClick: (close) => close() },
        ...(found.installable ? [{ label: 'Update and restart', primary: true, onClick: (close) => { close(); installUpdate(store); } }]
          : (found.download ?? found.page) ? [{ label: 'Download', primary: true, onClick: (close) => { api.openDownload(found.download ?? found.page).catch(() => {}); close(); } }] : []),
      ],
    });
  };
  store.subscribe((_, changed) => { if (changed.includes('update')) maybe(); });
}

// Built-in content the app brought up to date when it started (the app names the area, such as "themes"). The user is
// told once for each: never while presenting or over another dialog, and then the message waits for the next start.
const UPGRADE_NOTES = {
  themes: [
    'The built-in themes have a new design, and there are new themes to choose from. A built-in theme you had changed is kept as a copy named “(before update)”. Your other themes are untouched.',
    'Each lyrics layer in a theme shows one Bible version: the first layer in the list the first version, the next layer the second. To show more versions, add more lyrics layers.',
  ],
};

export async function announceUpgrades(store) {
  const pending = new Set(JSON.parse(getPref('pendingUpgrades', '[]')));
  try { for (const area of await api.takeUpgrades()) pending.add(area); } catch { /* nothing to tell */ }
  const areas = [...pending].filter((a) => UPGRADE_NOTES[a]);
  const save = (list) => setPref('pendingUpgrades', JSON.stringify(list));
  if (!areas.length) { save([]); return; }
  if (store.get().outputOpen || document.querySelector('.modal-backdrop')) { save(areas); return; }
  save(areas); // forgotten only once the user has closed the message
  openModal({
    title: 'Updated',
    onClose: () => save([]),
    build(body) { for (const a of areas) body.append(...UPGRADE_NOTES[a].map((t) => el('div', 'confirm-text', t))); },
    actions: [{ label: 'OK', primary: true, onClick: (close) => close() }],
  });
}

// A newer song library came with this version of the app. Updating replaces the user's songs, so it is only ever done
// when the user agrees, and a copy of the old library is kept. Asked at every start until the user updates; never
// while presenting or over another dialog. `onUpdated` runs once the new library is in place.
export async function announceLibraryUpdate(store, onUpdated) {
  let available = false;
  try { available = await api.libraryUpdateAvailable(); } catch { return; }
  if (!available || store.get().outputOpen || document.querySelector('.modal-backdrop')) return;
  let busy = false;
  openModal({
    title: 'Song library update',
    build(body) {
      body.append(
        el('div', 'confirm-text', 'This version comes with an updated song library: corrected lyrics, and songs can now be found by typing them in English letters.'),
        el('div', 'confirm-text', 'Updating replaces your song library. Songs you added and changes you made to songs will be removed. This cannot be undone. Songs you added stay in your events as text slides.'),
      );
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
