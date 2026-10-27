import { el } from './components/form.js';
import { icon } from './icons.js';
import { nowPlaying, pauseNowPlaying, stopNowPlaying, onMediaTick } from './media-player.js';

// The clip in the top bar that shows audio or a video playing (or paused) from any tab, with Pause and Stop. It is
// empty and hidden when nothing is playing. A video plays on the output screen, so only the controls are here.

const fmt = (s) => {
  if (!Number.isFinite(s) || s < 0) return '0:00';
  return `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
};

function iconButton(label, name, onClick) {
  const b = el('button', 'audio-btn');
  b.type = 'button';
  b.title = label;
  b.setAttribute('aria-label', label);
  b.append(icon(name, 14));
  b.addEventListener('click', onClick);
  return b;
}

export function createNowPlaying({ store, host, onOpen }) {
  const mark = el('span', 'playing-mark');
  const name = el('span', 'now-name');
  const time = el('span', 'now-time');
  // The icon, name and time are one button: it leads to the item that is playing.
  const open = el('button', 'now-open');
  open.type = 'button';
  open.append(mark, name, time);
  open.setAttribute('aria-label', 'Show what is playing'); // the visible text changes with the time, the name stays steady
  open.addEventListener('click', () => onOpen(nowPlaying()?.origin ?? null));
  const toggle = iconButton('Pause', 'pause', () => pauseNowPlaying());
  const stop = iconButton('Stop', 'square', () => stopNowPlaying());
  host.append(open, toggle, stop);
  host.setAttribute('role', 'group');
  host.setAttribute('aria-label', 'Now playing');

  // Only what changed is written, because this runs several times a second while something plays.
  const shown = { key: '', time: '', playing: null };
  function sync() {
    const n = nowPlaying();
    host.hidden = !n;
    if (!n) { shown.key = ''; return; }
    const label = n.name ?? store.get().media[n.mediaId]?.name ?? (n.kind === 'video' ? 'Video' : 'Audio');
    const key = `${n.kind}:${n.mediaId}:${label}:${n.origin ? 'to' : 'no'}`;
    if (shown.key !== key) {
      shown.key = key;
      name.textContent = label;
      mark.replaceChildren(icon(n.kind === 'video' ? 'play' : 'volume-2', 14));
      const where = n.origin ? (n.origin.tab === 'media' ? ' Click to show it in the Media tab.' : ' Click to show it in the run sheet.') : '';
      open.title = `${n.kind === 'video' ? 'Playing on the output' : 'Playing'}: ${label}.${where}`;
    }
    const t = n.dur ? `${fmt(n.pos)} / ${fmt(n.dur)}` : fmt(n.pos);
    if (t !== shown.time) { shown.time = t; time.textContent = t; }
    if (n.playing !== shown.playing) {
      shown.playing = n.playing;
      toggle.replaceChildren(icon(n.playing ? 'pause' : 'play', 14));
      toggle.title = n.playing ? 'Pause' : 'Play';
      toggle.setAttribute('aria-label', toggle.title);
      host.classList.toggle('is-paused', !n.playing);
    }
  }
  onMediaTick(sync);
  sync();
}
