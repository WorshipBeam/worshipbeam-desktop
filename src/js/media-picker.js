import { openModal } from './components/modal.js';
import { createListbox } from './components/listbox.js';
import { el, button } from './components/form.js';
import { pushDropHandler } from './media.js';
import { renderMediaRow, importIntoLibrary, chooseAndImport } from './media-row.js';
import { showError } from './components/error-dialog.js';

const WORDS = { visual: ['picture or video', 'Pictures and videos', 'a picture or video'], image: ['image', 'Images', 'an image'], video: ['video', 'Videos', 'a video'], audio: ['audio file', 'Audio', 'an audio file'] };

// Choose one library file of a kind (importing a new one if needed). onPick(item) runs when it is chosen; it may be
// async, and if it throws the message shows in the dialog and the dialog stays open. extra(body) can add fields
// below the list (it is called once the dialog exists, so it may focus them).
export function openMediaPicker({ store, kind = 'image', title = 'Choose an image', confirmLabel = 'Use image', selectedId = null, extra = null, onPick }) {
  const [word, plural, article] = WORDS[kind];
  const kinds = kind === 'visual' ? ['image', 'video'] : [kind]; // 'visual': a picture or a video
  const ofKind = () => store.get().mediaList.filter((m) => kinds.includes(m.kind));

  const list = createListbox({
    label: plural,
    rowHeight: 52,
    getLabel: (m) => m.name,
    renderRow: renderMediaRow,
    onActivate: (m) => choose(m),
  });
  const box = el('div', 'picker-list short drop-zone');
  box.append(list.el);
  const empty = el('div', 'form-hint', `The library has no ${word}s yet. Use Import, or drop files here.`);

  function refresh(selectId) {
    const items = ofKind();
    list.setItems(items);
    box.hidden = !items.length;
    empty.hidden = items.length > 0;
    const i = items.findIndex((m) => m.id === selectId);
    if (items.length) list.select(i >= 0 ? i : 0, { notify: false });
  }

  const showStatus = (text) => { if (text) showError(text, 'Import problem'); };
  const added = (mine) => refresh(mine.length ? mine[mine.length - 1].id : undefined);
  const importPaths = async (paths) => added(await importIntoLibrary({ store, paths, kinds, onStatus: showStatus }));
  const importFiles = async () => added(await chooseAndImport({ store, kinds, onStatus: showStatus }));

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

  const popDrop = pushDropHandler((paths) => { importPaths(paths); return true; });
  close = openModal({
    title,
    onClose: popDrop,
    build(body) {
      const row = el('div', 'bg-import-row');
      row.append(button('Import', 'btn small', importFiles));
      body.append(row, empty, box);
      extra?.(body);
      refresh(selectedId);
      list.focus();
    },
    actions: [
      { label: 'Cancel', onClick: (c) => c() },
      { label: confirmLabel, primary: true, onClick: () => choose(list.selectedItem) },
    ],
  });
}
