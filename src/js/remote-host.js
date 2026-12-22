// The control window's side of the remote control: starts and stops the remote's web server, sends it what the
// remote pages show, and carries out the commands they send. The pages themselves are remote.html and js/remote.js.
import * as api from './api.js';
import { getPref, setPref } from './prefs.js';
import { tagKind } from './slide-view.js';
import { remoteDisplay, remoteText, remoteChords } from './columns.js';
import { getTranspose, setTranspose, keyChoices } from './transpose.js';
import { showError } from './components/error-dialog.js';

const DEFAULT_PORT = 8766;

let controller = null;
export const getRemote = () => controller;

const newPin = () => String(crypto.getRandomValues(new Uint32Array(1))[0] % 1_000_000).padStart(6, '0');

export function initRemote({ store, eventsView, bible, bibleVersions, songs, toggleBlack, toggleBlank, clearOutput, annotate, audience }) {
  const remote = eventsView.remote;
  let running = null; // { port, ip } while the server is up
  const listeners = new Set();
  const changed = () => listeners.forEach((f) => f());
  let clients = []; // the phones and docks connected right now, as "iPhone (192.168.1.20)"
  api.listen('remote:clients', (e) => { clients = Array.isArray(e.payload) ? e.payload : []; changed(); });

  const settings = () => ({
    on: getPref('remoteOn') === '1',
    lan: getPref('remoteLan') === '1',
    port: Number(getPref('remotePort')) || DEFAULT_PORT,
    pin: getPref('remotePin') || (() => { const p = newPin(); setPref('remotePin', p); return p; })(),
  });

  // ----- what the remote pages show -----
  let pending = false;
  function publish() {
    if (!running || pending) return;
    pending = true;
    queueMicrotask(() => { // several changes at once (a new slide changes the item and the live slide) send one message
      pending = false;
      if (!running) return;
      const { live, black, blank, song, display } = store.get();
      const songState = song
        ? {
            id: song.id,
            title: song.title,
            lang: song.lang,
            slides: song.slides.map((s) => ({ ...remoteText({ text: s.text ?? '', lang: song.lang, translit: s.translit }, remoteDisplay(display), s), tag: s.label ?? '', kind: s.label ? tagKind(s.label) : '', cont: !!s.continued, chords: remoteChords(s.lines) })),
            info: { id: song.id, keys: keyChoices(song.original_key), shift: getTranspose(song.id) },
            liveSlide: live?.kind === 'song' && live.key === song.id && !live.changed ? live.index : -1,
          }
        : null;
      const state = { ...remote.snapshot(), song: songState, bible: bible.remote.snapshot(), black: !!black, blank: !!blank, translit: { song: display.translit, bible: display.translitBible }, chordStyle: { size: display.chordSize, color: display.chordColor, weight: display.chordWeight } };
      api.remotePublish(JSON.stringify(state)).catch((e) => failed('state', e));
      publishAudience();
    });
  }
  // What the audience sees, with the lines drawn on it, is a message of its own: however large it grows, the lists on
  // the pages keep updating.
  function publishAudience() {
    if (running) api.remotePublishAudience(JSON.stringify({ audience: audience() })).catch((e) => failed('preview', e));
  }
  const failed = (what, e) => api.logFrontendError(`The remote's ${what} could not be sent: ${e}`, 'remote').catch(() => {});
  remote.onChange(publish);
  bible.remote.onChange(publish);
  store.subscribe((_, changedKeys) => {
    // The last ones change only what the audience preview shows.
    if (changedKeys.some((k) => ['live', 'black', 'blank', 'cleared', 'song', 'display', 'themes', 'media', 'designs', 'serviceTimer', 'outputOpen', 'outputAspect'].includes(k))) publish();
  });
  // A screen's settings, or whether it follows what goes live, changed.
  window.addEventListener('screen-config', publish);
  window.addEventListener('screen-targets', publish);

  // The lines drawn on the live slide are part of what the pages show, so a page that is opened again, and a second
  // phone, have them too. They are sent once the drawing pauses, not for every point.
  let inkTimer = 0;
  function publishInk() {
    clearTimeout(inkTimer);
    inkTimer = setTimeout(publishAudience, 400);
  }

  // ----- commands from the pages -----
  async function run(c) {
    if (!running) return; // a command that was waiting when the remote was turned off
    await remote.ensureLoaded();
    const step = (d) => (c.scope === 'songs' ? songs.step(d) : c.scope === 'bible' ? bible.step(d) : eventsView.step(d));
    switch (c.action) {
      case 'next': return step(1);
      case 'prev': return step(-1);
      case 'black': return toggleBlack();
      case 'blank': return toggleBlank();
      case 'clear': return clearOutput();
      case 'open': return remote.open(c.item);
      case 'event_open': return remote.openEvent(c.id);
      case 'live': return remote.live(c.item, c.slide);
      case 'versions': return bibleVersions.set(c.ids);
      case 'key': return changeKey(c);
      case 'song_open': return songs.open(c.id);
      case 'song_live': return songs.live(c.id, c.slide);
      case 'chapter_open': await bible.remote.ensure(); return bible.remote.open(c.book, c.chapter);
      case 'verse_live': await bible.remote.ensure(); return bible.remote.live(c.book, c.chapter, c.verse);
      default: return undefined;
    }
  }
  // The key of the song open in the Songs tab or the run sheet, as the Key menu in those tabs changes it.
  async function changeKey({ scope, id, semitones }) {
    const open = scope === 'songs' ? store.get().song?.id : remote.currentSongId();
    if (id == null || id !== open) return undefined; // another song was opened since the phone drew its list
    setTranspose(id, semitones);
    return scope === 'songs' ? songs.open(id) : eventsView.refreshSlides();
  }
  // One command at a time, in the order they came, so quick taps on the phone do not overlap (a step reads where the last one ended).
  let queue = Promise.resolve();
  // A command that fails goes to the log (a popup in the middle of a service would be in the way); the next one still runs.
  api.listen('remote:command', (e) => {
    // The pointer and drawing must keep up with the finger, so they do not wait behind other commands.
    if (e.payload?.action === 'ink') {
      const { op, color, highlight, stroke, points, slide_key } = e.payload;
      if (!running) return;
      annotate({ op, color, highlight, stroke, points, slide_key });
      if (op === 'draw' || op === 'undo' || op === 'clear') publishInk();
      return;
    }
    queue = queue.then(() => run(e.payload)).catch((err) => api.logFrontendError(`Remote command ${e.payload?.action} failed: ${err}`, 'remote').catch(() => {}));
  });

  async function start() {
    const s = settings();
    clients = [];
    try {
      running = await api.remoteStart(s.port, s.lan, s.pin);
    } catch (e) {
      running = null;
      showError(`The remote could not start: ${e}`, 'Remote control');
    }
    changed(); // the Settings page shows what really happened, whichever way it went
    if (running) {
      // What the pages show comes from the Events and Bible tabs; failing to read it does not stop the server.
      try { await remote.ensureLoaded(); await bible.remote.ensure(); } catch { /* the phone shows what there is */ }
      publish();
    }
    return running;
  }
  async function stop() {
    running = null;
    clients = [];
    await api.remoteStop().catch(() => {});
    changed();
  }

  controller = {
    connected: () => clients.length,
    devices: () => clients,
    onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    info() {
      const s = settings();
      const host = s.lan && running?.ip ? running.ip : '127.0.0.1';
      const base = running ? `http://${host}:${running.port}/` : '';
      return { running: !!running, lan: s.lan, pin: s.pin, address: base, dockLink: base ? `${base}?pin=${s.pin}` : '', lanMissing: s.lan && !!running && !running.ip };
    },
    async setOn(on) {
      setPref('remoteOn', on ? '1' : '0');
      return on ? start() : stop();
    },
    async setLan(lan) {
      setPref('remoteLan', lan ? '1' : '0');
      if (running) await start();
      else changed();
    },
    async renewPin() {
      setPref('remotePin', newPin());
      if (running) await start(); // the old PIN and every device that was signed in stop working
      else changed();
    },
  };
  if (settings().on) start();
  return controller;
}
