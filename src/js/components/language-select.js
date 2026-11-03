import { getJson, setJson } from '../prefs.js';
import { createSelect } from './select.js';
import { createListbox } from './listbox.js';
import { openModal } from './modal.js';
import { el, input, languageName, COMMON_LANGS } from './form.js';

// Languages offered in the "Other language" picker. Any language code can also be typed.
const MORE_LANGS = [
  'gu', 'pa', 'mr', 'ur', 'or', 'as', 'ne', 'si', 'sa', 'ar', 'he', 'fa', 'es', 'fr', 'de', 'it', 'pt', 'ru', 'uk', 'pl',
  'nl', 'sv', 'da', 'fi', 'el', 'tr', 'zh', 'ja', 'ko', 'th', 'vi', 'id', 'ms', 'tl', 'sw', 'am', 'af', 'zu', 'yo', 'ha',
];
const OTHER = '__other';

// Every language the app offers by name, as codes.
export const ALL_LANGUAGE_CODES = [...new Set([...COMMON_LANGS, ...MORE_LANGS])];

function savedLanguages() {
  return getJson('customLangs', []);
}
export function saveLanguage(code) {
  const all = new Set(savedLanguages());
  all.add(code);
  setJson('customLangs', [...all]);
}

// Picker for a language that is not in the dropdown yet. onPick(code) gets a lower-case language code.
export function openLanguagePicker({ onPick, onCancel }) {
  const search = input('lang-search', '', 'Type a language name or code, e.g. Gujarati or gu');
  let rows = [];
  let done = false;
  const list = createListbox({
    label: 'Languages',
    getLabel: (r) => r.name,
    renderRow(row, r) {
      row.append(el('span', 'grow', r.name), el('span', 'dim', r.code));
    },
    onActivate: (r) => choose(r),
  });

  const all = [...MORE_LANGS, ...COMMON_LANGS].map((code) => ({ code, name: languageName(code) })).sort((a, b) => a.name.localeCompare(b.name));
  function refresh() {
    const q = search.value.trim().toLowerCase();
    rows = q ? all.filter((r) => r.name.toLowerCase().includes(q) || r.code.startsWith(q)) : all;
    // Any 2-3 letter code is accepted even if it is not in the list.
    if (/^[a-z]{2,3}$/.test(q) && !rows.some((r) => r.code === q)) rows = [...rows, { code: q, name: `Use code "${q}"` }];
    list.setItems(rows);
    if (rows.length) list.select(0, { notify: false });
  }
  function choose(r) {
    if (!r) return;
    done = true;
    onPick(r.code);
    close();
  }
  search.addEventListener('input', refresh);
  search.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); list.focus(); }
    else if (e.key === 'Enter') { e.preventDefault(); choose(list.selectedItem); }
  });

  const close = openModal({
    title: 'Other language',
    onClose: () => { if (!done) onCancel(); },
    build(body) {
      const box = el('div', 'picker-list short');
      box.append(list.el);
      body.append(search, box);
      refresh();
      search.focus();
    },
    actions: [
      { label: 'Cancel', onClick: (c) => c() },
      { label: 'Use language', primary: true, onClick: () => choose(list.selectedItem) },
    ],
  });
}

// A language dropdown (English names) with an "Other language" choice that opens the picker.
// `existing` are codes already used in the library. onChange(code) runs for every real choice.
export function createLanguageSelect({ label, value, existing = [], onChange }) {
  let current = value;
  let codes = [...new Set([...COMMON_LANGS, ...existing, ...savedLanguages(), value].filter(Boolean))];
  const select = createSelect({
    label,
    onChange: (v) => {
      if (v !== OTHER) { current = v; onChange(v); return; }
      select.setValue(current); // stay on the old language unless a new one is picked
      openLanguagePicker({
        onPick: (code) => {
          saveLanguage(code);
          if (!codes.includes(code)) codes = [...codes, code];
          render();
          current = code;
          select.setValue(code);
          onChange(code);
        },
        onCancel: () => {},
      });
    },
  });
  function render() {
    select.setOptions([...codes.map((c) => ({ value: c, label: languageName(c) })), { value: OTHER, label: 'Other language' }]);
    select.setValue(current);
  }
  render();
  return { el: select.el, setValue(v) { current = v; select.setValue(v); }, get value() { return current; } };
}
