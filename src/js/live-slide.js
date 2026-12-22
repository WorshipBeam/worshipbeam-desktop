// Editing a song, or splitting its slides differently, never changes what is on the screen. The live slide is marked
// only where a slide still shows exactly the same; otherwise a banner says to send one again.
import { el } from './components/form.js';

// Chords count, except after a key change: then the band's screen follows with the same words.
const shows = (a, b) => JSON.stringify(a.columns) === JSON.stringify(b.columns) && (a.songKey !== b.songKey || JSON.stringify(a.chords) === JSON.stringify(b.chords));

// `live` after its song's slides were drawn again. `slideAt(i)` is what sending slide `i` of `count` would put on the
// screen. The slide nearest the old place wins (a chorus can repeat). With no match, `changed` is set and the screen
// stays as it is.
export function followLive(live, count, slideAt) {
  const near = Math.max(0, Math.min(live.index, count - 1));
  for (let d = 0; d < count; d++) {
    for (const i of d ? [near - d, near + d] : [near]) {
      if (i < 0 || i >= count) continue;
      const slide = slideAt(i);
      if (shows(live, slide)) return slide;
    }
  }
  return { ...live, changed: true };
}

// The yellow line above a slide list, hidden until `.hidden` is turned off.
export function createChangedBanner() {
  const banner = el('div', 'compat-banner', 'This song has changed. The screen still shows the old slide. Select a slide to show it.');
  banner.setAttribute('role', 'status');
  banner.hidden = true;
  return banner;
}
