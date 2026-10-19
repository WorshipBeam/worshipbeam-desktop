// Small settings kept in this window's local storage. Storage can be missing or refuse writes (a private window,
// blocked site data), so every call is safe: reading gives the fallback, writing says whether it worked.
export function getPref(key, fallback = null) {
  try {
    const v = localStorage.getItem(key);
    return v === null ? fallback : v;
  } catch {
    return fallback;
  }
}

export function setPref(key, value) {
  try {
    localStorage.setItem(key, String(value));
    return true;
  } catch {
    return false;
  }
}

// The slide transition in the control window's Live pane: on unless switched off in Settings.
export const previewAnimationOn = () => getPref('previewAnimation') !== '0';

export function removePref(key) {
  try { localStorage.removeItem(key); } catch {}
}

// A JSON value; anything missing or unreadable gives the fallback.
export function getJson(key, fallback) {
  try {
    const v = JSON.parse(localStorage.getItem(key) ?? 'null');
    return v ?? fallback;
  } catch {
    return fallback;
  }
}

export const setJson = (key, value) => setPref(key, JSON.stringify(value));
