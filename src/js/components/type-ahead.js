// Type-ahead for lists and grids: typing characters jumps to the first item whose label starts with them.
// Unicode-aware (NFC, locale case folding) so Indic scripts work; the typed text resets after 700 ms.
export function createTypeAhead(getLabel) {
  let typed = '';
  let typedAt = 0;
  return {
    // True while characters typed a moment ago still count (a space then belongs to the word, not to the list).
    get active() { return typed.length > 0; },
    // Returns the index to jump to, or -1.
    press(ch, items, selected) {
      const now = performance.now();
      typed = now - typedAt > 700 ? ch : typed + ch;
      typedAt = now;
      const needle = typed.normalize('NFC').toLocaleLowerCase();
      const n = items.length;
      const start = typed.length > 1 ? Math.max(selected, 0) : selected + 1;
      for (let k = 0; k < n; k++) {
        const i = (start + k) % n;
        if (getLabel(items[i]).normalize('NFC').toLocaleLowerCase().startsWith(needle)) return i;
      }
      return -1;
    },
  };
}
