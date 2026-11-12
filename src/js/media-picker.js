import { openModal } from './components/modal.js';
import { el } from './components/form.js';
import { showError } from './components/error-dialog.js';
import { createMediaBrowser } from './media-browser.js';

const WORDS = { visual: ['picture or video', 'Pictures and videos', 'a picture or video'], image: ['image', 'Images', 'an image'], video: ['video', 'Videos', 'a video'], audio: ['audio file', 'Audio', 'an audio file'] };

// The media library as a pane of folders and a list of files, for dialogs that choose a file. `kinds` says what can be
// chosen. It is the same browser as the Media tab, without the folder management. `importTo` is the folder that files
// imported from here go to (the theme designer's pictures go to the theme folder).
export function createMediaPicker({ store, kinds, selectedId = null, importTo = null, onActivate = () => {}, onSelect = () => {} }) {
  const browser = createMediaBrowser({ store, kinds, manage: false, prefs: 'picker', importTo, onSelect, onActivate });
  const box = el('div', 'mb-picker drop-zone');
  box.append(browser.foldersEl, browser.libraryEl);
  return { browser, el: box, init: () => { if (selectedId != null) browser.showItem(selectedId); } };
}

// Choose one library file of a kind (importing a new one if needed). onPick(item) runs when it is chosen; it may be
// async, and if it throws the message shows in the dialog and the dialog stays open. extra(body) can add fields
// below the list (it is called once the dialog exists, so it may focus them).
export function openMediaPicker({ store, kind = 'image', title = 'Choose an image', confirmLabel = 'Use image', selectedId = null, importTo = null, extra = null, onPick }) {
  const [, , article] = WORDS[kind];
  const kinds = kind === 'visual' ? ['image', 'video'] : [kind]; // 'visual': a picture or a video
  let close = () => {};
  async function choose(m) {
    if (!m) { showError(`Choose ${article}, or import one.`); return; }
    try {
      await onPick(m);
      close();
    } catch (e) {
      showError(e);
    }
  }
  const picker = createMediaPicker({ store, kinds, selectedId, importTo, onActivate: (m) => choose(m) });
  close = openModal({
    title,
    wide: true,
    onClose: () => picker.browser.destroy(),
    build(body) {
      body.append(picker.el);
      extra?.(body);
      picker.init();
      picker.browser.focus();
    },
    actions: [
      { label: 'Cancel', onClick: (c) => c() },
      { label: confirmLabel, primary: true, onClick: () => choose(picker.browser.selected) },
    ],
  });
}
