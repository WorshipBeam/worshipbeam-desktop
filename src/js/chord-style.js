// How chords look: the size, color and weight chosen in Settings, as CSS variables. Shared by the control window and the
// band screens. (The remote page is a separate page and keeps its own small copy of these values in remote.js.)

export const CHORD_SIZES = [['small', 'Small'], ['medium', 'Medium'], ['large', 'Large'], ['xlarge', 'Extra large']];
export const CHORD_COLORS = [['accent', 'Accent'], ['text', 'Same as lyrics'], ['blue', 'Blue'], ['green', 'Green'], ['red', 'Red']];
export const CHORD_WEIGHTS = [['bold', 'Bold'], ['medium', 'Medium'], ['regular', 'Regular']];

const SIZE_EM = { small: '0.65em', medium: '0.75em', large: '0.9em', xlarge: '1.05em' };
const WEIGHT = { bold: '700', medium: '500', regular: '400' };
// In the control window the colors come from the theme tokens (they change with light and dark mode).
const APP_COLOR = { accent: 'var(--accent-fg)', text: 'inherit', blue: 'var(--chord-blue)', green: 'var(--chord-green)', red: 'var(--chord-red)' };
// A band screen has the theme's own background, usually dark, so the colors are the bright ones. "Accent" is amber there.
const SCREEN_COLOR = { accent: '#ffd23f', text: 'inherit', blue: '#6aa7ff', green: '#5fc88a', red: '#ff7b72' };

export function chordVars(display, onScreen = false) {
  const colors = onScreen ? SCREEN_COLOR : APP_COLOR;
  return {
    '--chord-size': SIZE_EM[display?.chordSize] ?? SIZE_EM.medium,
    '--chord-color': colors[display?.chordColor] ?? colors.accent,
    '--chord-weight': WEIGHT[display?.chordWeight] ?? WEIGHT.bold,
  };
}

export function applyChordVars(element, display, onScreen = false) {
  for (const [name, value] of Object.entries(chordVars(display, onScreen))) element.style.setProperty(name, value);
}
