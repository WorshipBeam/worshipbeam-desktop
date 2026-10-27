// The only keyboard-shortcut registry. Actions map to bindings; components subscribe by action name.
// "Mod" is Cmd on macOS and Ctrl elsewhere. Bindings are plain data so they can become user-configurable.
const isMac = /Mac|iPhone|iPad/.test(navigator.platform);

const bindings = {
  'search.focus': ['Mod+f', 'Mod+k'],
  'slide.next': ['ArrowRight', 'PageDown'],
  'slide.prev': ['ArrowLeft', 'PageUp'],
  'tab.events': ['Mod+1'],
  'tab.songs': ['Mod+2'],
  'tab.bible': ['Mod+3'],
  'tab.media': ['Mod+4'],
  'tab.themes': ['Mod+5'],
  'tab.designs': ['Mod+6'],
  'tab.screens': ['Mod+7'],
  'theme.save': ['Mod+s'],
  'timer.toggle': ['Mod+Shift+t'],
  'item.up': ['Alt+ArrowUp'],
  'item.down': ['Alt+ArrowDown'],
  'output.black': ['Mod+b'],
  'output.blank': ['Mod+Shift+b'],
  'output.clear': ['Mod+Backspace'],
  'output.dialog': ['Mod+o'],
  'settings.open': ['Mod+,'],
  'event.add': ['Mod+Shift+a'],
  'song.edit': ['Mod+e'],
  // Jump to a tagged stanza: 1-9 for Verse N, c = Chorus, b = Bridge ... or any key set with @x.
  'slide.jump': [...'0123456789abcdefghijklmnopqrstuvwxyz'],
  'item.delete': ['Delete', 'Backspace'],
  'escape': ['Escape'],
};

const handlers = new Map(); // action -> [fn]; later registrations run first

export function on(action, fn) {
  const list = handlers.get(action) ?? [];
  list.push(fn);
  handlers.set(action, list);
  return () => {
    const i = list.indexOf(fn);
    if (i >= 0) list.splice(i, 1);
  };
}

function describe(e) {
  const mod = isMac ? e.metaKey : e.ctrlKey;
  const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  return { mod, key, shift: e.shiftKey, alt: e.altKey };
}

function matches(binding, d) {
  const parts = binding.split('+');
  const key = parts.pop();
  return (
    key === d.key &&
    parts.includes('Mod') === d.mod &&
    parts.includes('Shift') === d.shift &&
    parts.includes('Alt') === d.alt
  );
}

function isTextField(el) {
  return el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement;
}

export function initShortcuts() {
  document.addEventListener('keydown', (e) => {
    if (e.isComposing) return;
    const d = describe(e);
    for (const [action, list] of Object.entries(bindings)) {
      const hit = list.find((b) => matches(b, d));
      if (!hit) continue;
      // While a dialog is open only Escape is a shortcut (no second editor, no tab switching behind it).
      if (action !== 'escape' && document.querySelector('.modal-backdrop')) return;
      const global = hit.includes('Mod+') || action === 'escape';
      // Plain keys must not fire while typing, or when a widget already handled the key.
      if (!global && (isTextField(e.target) || e.defaultPrevented)) return;
      const fns = handlers.get(action) ?? [];
      for (let i = fns.length - 1; i >= 0; i--) {
        if (fns[i](e) !== false) {
          e.preventDefault();
          return;
        }
      }
    }
  });
}
