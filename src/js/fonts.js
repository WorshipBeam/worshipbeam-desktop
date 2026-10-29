import * as api from './api.js';

// The fonts installed on this computer: [{ name, scripts }]. Read once (the scan starts with the app and runs in the
// background; a call that comes before it is done waits for it) and kept for the session. Resolves to an empty list if
// the scan fails.
let installed = null;
export function loadSystemFonts() {
  installed ??= api.listSystemFonts().catch(() => []);
  return installed;
}

// Which script a language is written in, as the font list names it.
// A language written in a script we have no check for (or none) is not filtered: every installed font is offered.
export const SCRIPT_OF = {
  ml: 'ml', ta: 'ta', te: 'te', kn: 'kn', hi: 'hi', bn: 'bn', gu: 'gu', pa: 'pa', or: 'or', si: 'si', en: 'latin',
  mr: 'hi', ne: 'hi', sa: 'hi', as: 'bn', // Devanagari and Bengali script are shared
  es: 'latin', fr: 'latin', de: 'latin', it: 'latin', pt: 'latin', nl: 'latin', sv: 'latin', da: 'latin', fi: 'latin', pl: 'latin', id: 'latin', ms: 'latin', tr: 'latin', vi: 'latin', sw: 'latin',
};

// One short line in a language, for showing a font. The common languages have a sentence; any other shows the
// language's own name for itself (in its own script), which is always available.
export function sampleText(code) {
  if (SAMPLE_TEXT[code]) return SAMPLE_TEXT[code];
  try { return new Intl.DisplayNames([code], { type: 'language' }).of(code) ?? code; } catch { return code; }
}

const SAMPLE_TEXT = {
  ml: 'ദൈവം സ്നേഹം ആകുന്നു',
  ta: 'தேவன் அன்பாகவே இருக்கிறார்',
  te: 'దేవుడు ప్రేమాస్వరూపి',
  kn: 'ದೇವರು ಪ್ರೀತಿಯಾಗಿದ್ದಾನೆ',
  hi: 'परमेश्वर प्रेम है',
  bn: 'ঈশ্বর প্রেম',
  en: 'God is love',
};
