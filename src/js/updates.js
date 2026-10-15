import * as api from './api.js';
import { getPref, setPref } from './prefs.js';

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
