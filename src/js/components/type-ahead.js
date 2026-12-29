// Type-ahead for lists and grids: typing characters jumps to the first item whose label starts with them.
// Unicode-aware (NFC, locale case folding) so Indic scripts work; the typed text resets after a short pause.
const PAUSE_MS = 700; // typing after a pause this long starts a new word
export function createTypeAhead(getLabel) {
  let typed = '';
  let typedAt = 0;
  return {
    // True while characters typed a moment ago still count (a space then belongs to the word, not to the list).
    get active() { return typed.length > 0 && performance.now() - typedAt <= PAUSE_MS; },
    // Returns the index to jump to, or -1.
    press(ch, items, selected) {
      const now = performance.now();
      typed = now - typedAt > PAUSE_MS ? ch : typed + ch;
      typedAt = now;
      const needle = typed.normalize('NFC').toLocaleLowerCase();
      const n = items.length;
      const start = typed.length > 1 ? Math.max(selected, 0) : selected + 1;
      for (let k = 0; k < n; k++) {
        const i = (start + k) % n;
        // A label can be several names for the same item (a book in two languages); any of them counts.
        if ([getLabel(items[i])].flat().some((label) => label.normalize('NFC').toLocaleLowerCase().startsWith(needle))) return i;
      }
      return -1;
    },
  };
}
