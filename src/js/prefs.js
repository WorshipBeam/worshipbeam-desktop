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


// Live preview (Settings > General). On: the control window's small screen shows what the projector shows (transitions,
// background video, scrolling text, a camera feed). Off: a plain still preview, which costs the least. Whoever had
// switched the old Preview animation off keeps a still preview.
export const livePreviewOn = () => {
  const v = getPref('livePreview');
  return v == null ? getPref('previewAnimation') !== '0' : v === '1';
};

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
