import { el } from './components/form.js';
import { mediaUrl } from './media.js';
import { icon } from './icons.js';
import { getPref, setPref } from './prefs.js';

// Players for run-sheet audio and video items, drawn the same way.
// - Audio plays on this computer only (never on the output screens). There is one audio element for the whole
//   app, so only one file plays at a time and it keeps playing while you move around the run sheet.
// - A video item plays on the output screens. The output window reports its state and takes commands, so the
//   player here is a remote control for it.
let audio = null;
let nowPlaying_ = null; // library item loaded into `audio`
let video = null;      // state reported by the output screen playing a video item
let sendVideo = () => {};
const players = new Set(); // visible players, each with a sync() that redraws it
export const lengthOf = (id) => durations.get(id) ?? 0; // a file's length in seconds, once it has been read
const durations = new Map(); // library id -> seconds, read from the file so the length shows before playing
const probing = new Set();

const fmt = (s) => {
  if (!Number.isFinite(s) || s < 0) return '0:00';
  const m = Math.floor(s / 60);
  return `${m}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
};

function savedVolume() {
  const v = Number(getPref('audioVolume', 1));
  return Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 1;
}

// Told when the set of files being played changes (run-sheet rows mark what is playing).
const playbackListeners = new Set();
export const onPlayback = (fn) => { playbackListeners.add(fn); };
// Library ids of the audio and video files that are playing right now.
export function playingMediaIds() {
  const ids = new Set();
  if (audio && !audio.paused && nowPlaying_) ids.add(nowPlaying_.id);
  if (video?.playing) ids.add(video.mediaId);
  return ids;
}
let playingKey = '';
let audioOrigin = null; // { eventId, itemId } of the run-sheet item the audio was started from
let videoOrigin = null; // { eventId, itemId, mediaId }
export const setPlaybackOrigin = (kind, origin) => { if (kind === 'video') videoOrigin = origin; else audioOrigin = origin; };
const tickListeners = new Set(); // told after every change of any player (the clip in the top bar follows them)
export const onMediaTick = (fn) => { tickListeners.add(fn); };

// What is playing or paused right now, for the top bar: { kind, mediaId, name?, playing, pos, dur } or null. A video
// plays on the output; its name is looked up by the caller.
export function nowPlaying() {
  if (audio && nowPlaying_ && !audio.ended && (!audio.paused || audio.currentTime > 0)) {
    return { kind: 'audio', mediaId: nowPlaying_.id, name: nowPlaying_.name, playing: !audio.paused, pos: audio.currentTime, dur: Number.isFinite(audio.duration) ? audio.duration : 0, origin: audioOrigin };
  }
  if (video && !video.ended && (video.playing || video.time > 0)) {
    return { kind: 'video', mediaId: video.mediaId, playing: !!video.playing, pos: video.time, dur: video.duration || 0, origin: videoOrigin?.mediaId === video.mediaId ? videoOrigin : null }; // the origin of another video is not this one's
  }
  return null;
}

export function pauseNowPlaying() {
  const n = nowPlaying();
  if (!n) return;
  if (n.kind === 'audio') toggleAudio(nowPlaying_);
  else sendVideo({ type: 'toggle' });
}

export function stopNowPlaying() {
  const n = nowPlaying();
  if (!n) return;
  if (n.kind === 'audio') { stopAudio(); return; }
  if (n.playing) sendVideo({ type: 'toggle' });
  sendVideo({ type: 'seek', value: 0 });
}

function syncAll() {
  for (const fn of tickListeners) fn();
  const key = [...playingMediaIds()].join(',');
  if (key !== playingKey) {
    playingKey = key;
    for (const fn of playbackListeners) fn();
  }
  for (const p of players) {
    if (p.el.isConnected) p.sync();
    else players.delete(p); // its row was removed from the list
  }
}

export const setVideoCommander = (fn) => { sendVideo = fn; };
let startWhenReady = null; // library id of a video the user pressed Play on before it was live
// For a section that plays its items: told when a video reaches its end (with its library id), and a video can be
// started even when its item has Auto play off.
const videoEndListeners = new Set();
export const onVideoEnded = (fn) => { videoEndListeners.add(fn); return () => videoEndListeners.delete(fn); };
export const playVideoWhenReady = (mediaId) => { startWhenReady = mediaId; };
// Plays the video on the output again from its start (a section that comes back to the same clip, which is still on the screen).
export const restartVideo = () => sendVideo({ type: 'restart' });
const videoStates = new Map(); // where it plays (an output window, or the Live preview) -> its last state
// Called by whatever is playing a video item; { gone: true } says it stopped.
export function reportVideo(where, state) {
  const before = videoStates.get(where);
  if (state?.gone) videoStates.delete(where); else videoStates.set(where, state);
  video = videoStates.values().next().value ?? null;
  // Told once, when the video reaches its end: it keeps saying "ended" in every report that follows (a volume change, a pause).
  if (state?.ended && state.mediaId != null && !(before?.ended && before.mediaId === state.mediaId)) for (const fn of videoEndListeners) fn(state.mediaId);
  if (video && video.mediaId === startWhenReady && !video.playing) {
    startWhenReady = null;
    sendVideo({ type: 'toggle' });
  }
  syncAll();
}

// Reads a file's length from its metadata (without playing it).
function probeLength(media) {
  if (durations.has(media.id) || probing.has(media.id)) return;
  probing.add(media.id);
  const m = document.createElement(media.kind === 'video' ? 'video' : 'audio');
  m.preload = 'metadata';
  m.muted = true;
  const done = () => {
    if (Number.isFinite(m.duration) && m.duration > 0) durations.set(media.id, m.duration);
    probing.delete(media.id);
    m.removeAttribute('src');
    m.load(); // release the file
    syncAll();
  };
  m.addEventListener('loadedmetadata', done, { once: true });
  m.addEventListener('error', done, { once: true });
  m.src = mediaUrl(media);
}

const audioEndListeners = new Set();
export const onAudioEnded = (fn) => { audioEndListeners.add(fn); return () => audioEndListeners.delete(fn); };

function engine() {
  if (audio) return audio;
  audio = new Audio();
  audio.preload = 'metadata';
  audio.volume = savedVolume();
  for (const type of ['timeupdate', 'durationchange', 'play', 'pause', 'ended', 'loadedmetadata', 'error']) audio.addEventListener(type, syncAll);
  audio.addEventListener('ended', () => { for (const fn of audioEndListeners) fn(nowPlaying_?.id); });
  audio.addEventListener('error', () => { for (const fn of audioEndListeners) fn(nowPlaying_?.id); }); // a file that cannot play must not hold a section up
  return audio;
}

export function stopAudio() {
  if (!audio) return;
  audio.pause();
  audio.removeAttribute('src');
  audio.load();
  nowPlaying_ = null;
  syncAll();
}

// Starts or pauses a file (also used by Enter on an audio slide).
export function toggleAudio(media, repeat = false, origin = null) {
  const a = engine();
  if (origin) audioOrigin = origin;
  if (nowPlaying_?.id !== media.id) {
    audioOrigin = origin; // a file started from somewhere else (the Media tab) has no run-sheet item to lead to
    nowPlaying_ = media;
    a.loop = repeat;
    a.src = mediaUrl(media);
  }
  if (a.paused) a.play().catch(() => syncAll());
  else a.pause();
  syncAll();
}

// Starts a file from its beginning (a section that plays its items); a file that is already playing is left alone.
export function startAudio(media, repeat = false, origin = null) {
  const a = engine();
  audioOrigin = origin;
  if (nowPlaying_?.id !== media.id || a.ended) {
    nowPlaying_ = media;
    a.loop = repeat;
    a.src = mediaUrl(media);
  }
  if (a.paused) a.play().catch(() => syncAll());
  syncAll();
}

export const audioPlayingId = () => (audio && !audio.paused ? nowPlaying_?.id ?? null : null);

const setFill = (input) => input.style.setProperty('--fill', `${(Number(input.value) / Number(input.max)) * 100}%`);

function range(label, max, className) {
  const r = el('input', `audio-range ${className}`);
  r.type = 'range';
  r.min = '0';
  r.max = String(max);
  r.value = '0';
  r.setAttribute('aria-label', label);
  return r;
}

function iconButton(label) {
  const b = el('button', 'audio-btn');
  b.type = 'button';
  b.title = label;
  b.setAttribute('aria-label', label);
  return b;
}

// The shared look. `driver` says where the state comes from and what the buttons do:
// state() -> { active, playing, pos, dur, error, volume (0..1), loop }, toggle(), seek(0..1), setVolume(0..1), setLoop(bool).
function buildPlayer(media, driver) {
  const play = iconButton('Play');
  play.classList.add('audio-play');
  const elapsed = el('span', 'audio-time', '0:00');
  const total = el('span', 'audio-time', '0:00');
  const seek = range('Position', 1000, 'audio-seek');
  const loop = iconButton('Repeat');
  loop.append(icon('repeat', 16));
  const mute = iconButton('Mute');
  const vol = range('Volume', 100, 'audio-volume');
  const note = el('div', 'audio-note');
  const row = el('div', 'audio-row');
  row.append(play, elapsed, seek, total, loop, mute, vol);
  const box = el('div', 'audio-player');
  box.append(row, note);

  const shown = {}; // what the icons show now, so they are only rebuilt when it changes
  const setIcon = (button, key, name) => {
    if (shown[key] === name) return;
    shown[key] = name;
    button.replaceChildren(icon(name, key === 'play' ? 18 : 16));
  };

  let seeking = false;
  let adjusting = false;
  function sync() {
    const s = driver.state();
    setIcon(play, 'play', s.playing ? 'pause' : 'play');
    play.title = s.playing ? 'Pause' : 'Play';
    play.setAttribute('aria-label', play.title);
    const dur = s.active && s.dur > 0 ? s.dur : durations.get(media.id) ?? 0;
    if (!seeking) {
      seek.value = dur && s.active ? String(Math.round((s.pos / dur) * 1000)) : '0';
      setFill(seek);
    }
    elapsed.textContent = fmt(s.active ? s.pos : 0);
    total.textContent = fmt(dur);
    if (!adjusting) {
      vol.value = String(Math.round(s.volume * 100));
      setFill(vol);
    }
    setIcon(mute, 'mute', s.volume === 0 ? 'volume-x' : s.volume < 0.5 ? 'volume-1' : 'volume-2');
    mute.title = s.volume === 0 ? 'Unmute' : 'Mute';
    mute.setAttribute('aria-label', mute.title);
    loop.setAttribute('aria-pressed', String(!!s.loop));
    loop.title = s.loop ? 'Repeat: on' : 'Repeat: off';
    note.textContent = s.error ? 'This file cannot be played.' : '';
    note.hidden = !s.error;
  }

  play.addEventListener('click', () => driver.toggle());
  loop.addEventListener('click', () => { driver.setLoop(!driver.state().loop); sync(); });
  seek.addEventListener('pointerdown', () => { seeking = true; });
  seek.addEventListener('input', () => { setFill(seek); driver.seek(Number(seek.value) / 1000); });
  seek.addEventListener('change', () => { seeking = false; sync(); });
  vol.addEventListener('pointerdown', () => { adjusting = true; });
  vol.addEventListener('change', () => { adjusting = false; });
  let before = 1; // the volume to come back to after Mute
  vol.addEventListener('input', () => { setFill(vol); driver.setVolume(Number(vol.value) / 100); });
  mute.addEventListener('click', () => {
    const now = driver.state().volume;
    if (now > 0) { before = now; driver.setVolume(0); } else driver.setVolume(before || 1);
  });

  const handle = { el: box, sync, dispose: () => players.delete(handle) };
  players.add(handle);
  probeLength(media);
  sync();
  return handle;
}

// Audio: plays here. onRepeat(bool) is told when the repeat button is used.
export function createAudioPlayer(media, { repeat = false, onRepeat = null, origin = null } = {}) {
  let loop = repeat;
  return buildPlayer(media, {
    state() {
      const active = nowPlaying_?.id === media.id && audio;
      return {
        active: !!active,
        playing: !!active && !audio.paused,
        pos: active ? audio.currentTime : 0,
        dur: active && Number.isFinite(audio.duration) ? audio.duration : 0,
        error: !!active && !!audio.error,
        volume: audio ? audio.volume : savedVolume(),
        loop: active ? audio.loop : loop,
      };
    },
    toggle: () => toggleAudio(media, loop, origin),
    setLoop(v) {
      loop = v;
      if (nowPlaying_?.id === media.id && audio) audio.loop = v;
      onRepeat?.(v);
    },
    seek(fraction) {
      if (nowPlaying_?.id === media.id && Number.isFinite(audio.duration)) audio.currentTime = fraction * audio.duration;
    },
    setVolume(v) {
      engine().volume = v;
      setPref('audioVolume', v);
      syncAll();
    },
  });
}

// Video item: remote control for the output screens. `start()` takes the item live; that starts the video by
// itself when the item has Auto play on, otherwise Play also starts it once it is live.
export function createVideoPlayer(media, { start, autoplay = true, repeat = false, onRepeat = null }) {
  let loop = repeat;
  const mine = () => !!video && video.mediaId === media.id;
  return buildPlayer(media, {
    state: () => ({
      active: mine(),
      playing: mine() && video.playing,
      pos: mine() ? video.time : 0,
      dur: mine() ? video.duration : 0,
      error: false,
      volume: mine() ? (video.muted ? 0 : video.volume) : 1,
      loop: mine() ? video.loop : loop,
    }),
    setLoop(v) {
      loop = v;
      if (mine()) sendVideo({ type: 'loop', value: v });
      onRepeat?.(v);
    },
    toggle() {
      if (mine()) return sendVideo({ type: 'toggle' });
      if (!(typeof autoplay === 'function' ? autoplay() : autoplay)) startWhenReady = media.id;
      start?.();
    },
    seek: (fraction) => { if (mine()) sendVideo({ type: 'seek', value: fraction }); },
    setVolume: (v) => { if (mine()) sendVideo({ type: 'volume', value: v }); },
  });
}
