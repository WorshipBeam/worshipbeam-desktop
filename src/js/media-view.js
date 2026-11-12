import * as api from './api.js';
import { on } from './shortcuts.js';
import { openModal } from './components/modal.js';
import { createSelect } from './components/select.js';
import { el, field, input, confirmDialog } from './components/form.js';
import { mediaUrl, describeMedia, loadMedia, refreshLinked } from './media.js';
import { updateDisplay } from './display.js';
import { createAudioPlayer } from './media-player.js';
import { showError } from './components/error-dialog.js';
import { attachContextMenu } from './components/context-menu.js';
import { createMediaBrowser, NO_FOLDER } from './media-browser.js';

// Media tab: the library of images, videos and audio, in folders (made in the app, or linked from the computer), with
// a search, a list or a grid, a preview, rename, move and delete. The browsing itself is media-browser.js, which the
// pickers use too.
export function createMediaView({ store }) {
  const $ = (id) => document.getElementById(id);
  const previewPlayers = [];

  const browser = createMediaBrowser({
    store,
    manage: true,
    prefs: 'media',
    onSelect: (m) => showPreview(m),
  });
  $('media-folders-pane').append(browser.foldersEl);
  $('media-library-pane').append(browser.libraryEl);
  const { list, grid } = browser;
  const current = () => browser.selected;

  // Empties the preview, freeing a playing video's decoder and a picture's decoded copy.
  function releasePreview() {
    const box = $('media-preview');
    for (const p of previewPlayers.splice(0)) p.dispose();
    for (const v of box.querySelectorAll('video')) { v.pause(); v.removeAttribute('src'); v.load(); }
    box.replaceChildren();
  }

  function showPreview(m) {
    releasePreview();
    $('media-title').textContent = m ? m.name : 'Preview';
    // The preview is only built while the Media tab is on screen. A looping video in a hidden tab would keep
    // decoding (CPU, graphics and file reads) for as long as the app runs.
    if (!m || $('media-panes').hidden) return;
    const box = $('media-preview');
    if (m.missing) {
      box.append(el('div', 'media-info hint', 'This file is not in its folder any more.'));
      return;
    }
    let shown;
    if (m.kind === 'audio') {
      const player = createAudioPlayer(m, { origin: { tab: 'media', mediaId: m.id } }); // the top bar leads back to this file
      previewPlayers.push(player);
      box.append(player.el, el('div', 'media-info hint', describeMedia(m)));
      return;
    }
    if (m.kind === 'video') {
      shown = el('video', 'media-preview-img');
      shown.muted = true;
      shown.loop = true;
      shown.autoplay = true;
      shown.playsInline = true;
      shown.src = mediaUrl(m);
    } else {
      shown = el('img', 'media-preview-img');
      shown.src = mediaUrl(m);
      shown.alt = m.name;
      shown.draggable = false;
    }
    box.append(shown, el('div', 'media-info hint', describeMedia(m)));
  }

  function rename() {
    const m = current();
    if (!m) return;
    const name = input('media-name', m.name);
    openModal({
      title: `Rename ${m.kind}`,
      onEnter: () => name.closest('.modal').querySelector('.btn.primary').click(),
      build(body) {
        body.append(field('Name', 'media-name', name));
        name.focus();
        name.select();
      },
      actions: [
        { label: 'Cancel', onClick: (close) => close() },
        {
          label: 'Save',
          primary: true,
          async onClick(close) {
            try {
              await api.renameMedia(m.id, name.value);
              await loadMedia(store);
              browser.render(m.id);
              close();
            } catch (e) {
              showError(e);
            }
          },
        },
      ],
    });
  }

  // Files the library copied can be filed in any folder made in the app (or in none).
  function moveTo() {
    const chosen = browser.picks.size > 1 ? store.get().mediaList.filter((x) => browser.picks.has(x.id)) : [current()].filter(Boolean);
    if (!chosen.length || chosen.some((x) => x.linked)) return;
    let target = chosen[0].folder_id ?? NO_FOLDER;
    const pickFolder = createSelect({ label: 'Folder', onChange: (v) => { target = v === NO_FOLDER ? NO_FOLDER : Number(v); } });
    pickFolder.setOptions([
      { value: NO_FOLDER, label: 'Unfiled' },
      ...store.get().mediaFolders.filter((f) => f.kind !== 'linked').map((f) => ({ value: String(f.id), label: f.name })),
    ]);
    pickFolder.setValue(String(target));
    openModal({
      title: chosen.length > 1 ? `Move ${chosen.length} files` : 'Move to folder',
      build(body) { body.append(field('Folder', 'media-move-folder', pickFolder.el)); },
      actions: [
        { label: 'Cancel', onClick: (close) => close() },
        {
          label: 'Move',
          primary: true,
          async onClick(close) {
            try {
              await api.moveMedia(chosen.map((x) => x.id), target === NO_FOLDER ? null : target);
              await loadMedia(store);
              close();
            } catch (e) {
              showError(e);
            }
          },
        },
      ],
    });
  }

  async function remove() {
    const m = current();
    if (!m) return;
    const chosen = browser.picks.size > 1 ? store.get().mediaList.filter((x) => browser.picks.has(x.id)) : [m];
    if (chosen.some((x) => x.linked)) {
      showError('Files in a linked folder are not deleted from here. Delete them in the folder on your computer, or unlink the folder.', 'Linked folder');
      return;
    }
    const { display } = store.get();
    const live = chosen.some((x) => display.bgMode === 'media' && display.bgMedia === x.id);
    let events = 0;
    let items = 0;
    for (const x of chosen) {
      const usage = await api.mediaUsage(x.id);
      events += usage.events;
      items += usage.items;
    }
    const parts = [];
    if (events) parts.push(`${events} event${events > 1 ? 's' : ''}`);
    if (items) parts.push(`${items} run-sheet item${items > 1 ? 's' : ''}`);
    if (live) parts.push('the default background');
    const ok = await confirmDialog({
      openModal,
      title: 'Delete from library',
      confirmLabel: 'Delete',
      build(body) {
        const p = el('div', 'confirm-text');
        p.append('Delete ', el('strong', '', chosen.length > 1 ? `${chosen.length} files` : m.name), ' from the library?');
        if (parts.length) p.append(` ${chosen.length > 1 ? 'They are' : 'It is'} used by ${parts.join(' and ')}. A background goes back to its default, and a run-sheet item that plays ${chosen.length > 1 ? 'a deleted file' : 'this file'} shows as missing.`);
        body.append(p);
      },
    });
    if (!ok) return;
    const gone = new Set(chosen.map((x) => x.id));
    for (const x of chosen) await api.deleteMedia(x.id);
    if (live) updateDisplay(store, { bgMode: 'color', bgMedia: null });
    // Land on the neighbor of what was deleted.
    const widget = browser.active();
    const before = widget.items;
    const at = widget.selectedIndex;
    browser.clearPicks();
    await loadMedia(store);
    const after = before.slice(at + 1).find((x) => !gone.has(x.id)) ?? before.slice(0, at).reverse().find((x) => !gone.has(x.id)) ?? null;
    browser.render(after ? after.id : null);
    browser.focus();
  }

  // Right-click (or the Menu key) on a picture, video or sound. Select all always applies; with several selected, Rename does not.
  for (const widget of [list, grid]) {
    attachContextMenu(widget, {
      keep: (m) => browser.picks.size > 1 && browser.picks.has(m.id),
      build(m) {
        const several = browser.picks.size > 1;
        const act = (fn) => () => { if (several || current()?.id === m.id) fn(); };
        const stays = m.linked; // a file in a linked folder is not moved or deleted from here
        return [
          { label: 'Select all', keys: 'Mod+A', disabled: browser.active().items.length < 2, onClick: () => browser.selectAll() },
          'separator',
          { label: 'Rename…', disabled: several, onClick: act(rename) },
          { label: 'Move to folder…', disabled: stays, onClick: act(moveTo) },
          'separator',
          { label: several ? `Delete ${browser.picks.size} items…` : 'Delete…', disabled: stays, onClick: act(remove) },
        ];
      },
    });
  }
  on('item.delete', (e) => (e.key === 'Delete' && (document.activeElement === list.el || document.activeElement === grid.el) ? remove() : false));
  store.subscribe((_, changed) => {
    if (changed.includes('tab') && store.get().tab !== 'media') releasePreview();
  });
  // Coming back to the app after changing a linked folder: look at it again (not more than once in a few seconds).
  window.addEventListener('focus', () => { if (store.get().tab === 'media') refreshLinked(store); });

  let wanted = null; // a file to select on the next activate (the clip in the top bar leads here)
  return {
    focus: () => browser.focus(),
    want: (id) => { wanted = id; },
    activate: () => {
      if (wanted != null) {
        const id = wanted;
        wanted = null; // first, so a failure below cannot leave it for the next visit
        browser.showItem(id);
      } else {
        browser.render();
      }
      browser.focus();
      refreshLinked(store, { force: true }); // files that were added or removed in a linked folder
    },
  };
}
