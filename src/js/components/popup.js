// Positions a fixed popup next to its anchor so it never runs off the window: it opens below when there is
// room, otherwise above, shrinks its scrollable list to the space available, and stays inside horizontally.
// `list` is the scrollable element inside the popup (its max-height is adjusted).
export function placePopup(popup, anchor, list = null) {
  const margin = 8;
  const rect = anchor.getBoundingClientRect();
  popup.style.left = '0px';
  popup.style.top = '0px';
  if (list) list.style.maxHeight = '';
  const natural = popup.offsetHeight;
  const below = innerHeight - rect.bottom - margin;
  const above = rect.top - margin;
  const useAbove = natural > below && above > below;
  const room = Math.max(80, useAbove ? above : below);
  if (natural > room && list) {
    // Shrink the list (not the popup frame) so its own scrollbar takes over.
    const chrome = natural - list.offsetHeight;
    list.style.maxHeight = `${Math.max(60, room - chrome)}px`;
  }
  const height = popup.offsetHeight;
  const top = useAbove ? Math.max(margin, rect.top - height - 2) : rect.bottom + 2;
  const left = Math.max(margin, Math.min(rect.left, innerWidth - popup.offsetWidth - margin));
  popup.style.left = `${left}px`;
  popup.style.top = `${top}px`;
}
