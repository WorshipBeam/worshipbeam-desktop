import { openModal } from './components/modal.js';
import { createListbox } from './components/listbox.js';
import { el } from './components/form.js';
import { showError } from './components/error-dialog.js';

// Chooses one of the designed slides (made in the Designs tab) for a run-sheet item. onPick(design) may throw: the
// message shows and the dialog stays open.
export function openDesignPicker({ store, selectedId = null, title = 'Add slide', confirmLabel = 'Add slide', onPick }) {
  const designs = store.get().designList;
  let closeDialog = () => {};
  const list = createListbox({
    label: 'Slides',
    getLabel: (d) => d.name,
    renderRow: (row, d) => row.append(el('span', 'grow', d.name), ...(d.slides.length > 1 ? [el('span', 'dim', `${d.slides.length} slides`)] : [])),
    onActivate: (d) => pick(d),
  });
  async function pick(design) {
    if (!design) { showError('Choose a slide from the list.'); return; }
    try {
      await onPick(design);
      closeDialog();
    } catch (e) {
      showError(e);
    }
  }
  closeDialog = openModal({
    title,
    build(body) {
      if (!designs.length) {
        body.append(el('div', 'confirm-text', 'There are no slides yet. Make one in the Designs tab first.'));
        return;
      }
      const box = el('div', 'picker-list');
      box.append(list.el);
      body.append(box);
      list.setItems(designs);
      const at = designs.findIndex((d) => d.id === selectedId);
      list.select(at >= 0 ? at : 0, { notify: false });
      list.focus();
    },
    actions: [
      { label: 'Cancel', onClick: (close) => close() },
      ...(designs.length ? [{ label: confirmLabel, primary: true, onClick: () => pick(list.selectedItem) }] : []),
    ],
  });
}
