// A right-click menu, drawn by the operating system (Tauri's native menu), so it looks and behaves like every other
// menu on that system. One menu is open at a time.
//
// openContextMenu({ x, y, items }): items are { label, onClick (may be async; a failure shows its error), keys?, disabled? } or 'separator'. `keys` is shown at the
// right as the menu's shortcut text, written like 'Alt+Up' or 'Mod+D' (Mod is Cmd on macOS and Ctrl elsewhere). It is only a
// label: the real shortcuts stay in shortcuts.js.
// attachContextMenu(list, { build }): opens the menu for the row under the pointer (the row is selected first), or for the
// selected row when the Menu key or Shift+F10 is pressed. build(item, index) returns the items, or null for none.
// select: false leaves the selection where it is, for menus whose actions are given the row's item.
// keep(item) is true for a row that is already part of a multiple selection, which a right-click must not collapse.
import { showError } from './error-dialog.js';
import { isMac } from '../platform.js';

const { Menu } = window.__TAURI__.menu;
const { LogicalPosition } = window.__TAURI__.dpi;

let last = null; // the menu opened before, whose native resource is freed when the next one opens
let opening = 0; // counts the calls, so a call that was overtaken by a newer one does not open its menu

async function build(entries, withKeys) {
  return Menu.new({
    items: entries.map((e, i) => (e === 'separator'
      ? { item: 'Separator' }
      : {
        id: `m${i}`,
        text: e.label,
        enabled: !e.disabled,
        action: () => Promise.resolve(e.onClick()).catch((err) => showError(err)), // a failed action shows its error
        ...(withKeys && e.keys ? { accelerator: e.keys.replace('Mod', 'CmdOrCtrl') } : {}),
      })),
  });
}

// macOS puts the menu's corner exactly under the pointer, which highlights the first item at once. A few pixels of gap, like
// Finder's menus, leave every item unhovered until the mouse moves.
const NUDGE = isMac ? 5 : 0;

export async function openContextMenu({ x, y, items }) {
  const entries = items.filter(Boolean);
  if (!entries.some((e) => e !== 'separator')) return;
  const mine = ++opening;
  try {
    const old = last;
    last = null;
    old?.close().catch(() => {});
    // A shortcut label the system cannot read must not cost the menu: it is shown without labels instead.
    const menu = await build(entries, true).catch(() => build(entries, false));
    if (mine !== opening) { menu.close().catch(() => {}); return; }
    last = menu;
    await menu.popup(new LogicalPosition(x + NUDGE, y + NUDGE));
  } catch (e) {
    showError(e, 'Could not open the menu');
  }
}

export function attachContextMenu(list, { build, keep = () => false, select = true }) {
  list.el.addEventListener('contextmenu', (e) => {
    const row = e.target.closest?.('.row, .cell');
    if (!row) return;
    e.preventDefault();
    const index = Number(row.dataset.index);
    if (select && index !== list.selectedIndex && !keep(list.items[index])) list.select(index);
    const items = build(list.items[index], index);
    if (items) openContextMenu({ x: e.clientX, y: e.clientY, items });
  });
  // The Menu key and Shift+F10 open it for the selected row, so it is not mouse-only.
  list.el.addEventListener('keydown', (e) => {
    if (e.key !== 'ContextMenu' && !(e.key === 'F10' && e.shiftKey)) return;
    const index = list.menuIndex ?? list.selectedIndex;
    if (index < 0) return;
    e.preventDefault();
    const rect = (list.rowEl?.(index) ?? list.el).getBoundingClientRect();
    const items = build(list.items[index], index);
    if (items) openContextMenu({ x: rect.left + 24, y: rect.bottom, items });
  });
}
