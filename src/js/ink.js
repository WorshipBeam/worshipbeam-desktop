// A laser pointer and freehand drawing over a slide, made on the remote and shown on the screens, the Live preview and
// the remote's own preview. Positions are fractions (0 to 1) of the screen's width and height, so they land in the
// same place at any size. Nothing is added to the page until something is drawn.

const NS = 'http://www.w3.org/2000/svg';
const HEIGHT = 1000; // the drawing's own units: the screen is this tall, and as wide as its shape makes it
const COLORS = { red: '#ff3b30', yellow: '#ffd60a', green: '#34c759', blue: '#0a84ff', white: '#ffffff' };
const LASER_IDLE_MS = 15000; // a pointer whose "off" never arrived (the phone lost the network) goes away by itself

// The lines drawn on each slide, so they are there again when the slide comes back. Kept while the app is open; the
// pointer is not kept. The limits keep one slide small enough to send whole to a screen or a phone. What the screens
// draw is only what was taken here, so they never show a line that would be missing later.
const MAX_SLIDES = 200;
const MAX_SLIDE_STROKES = 200;
const MAX_SLIDE_POINTS = 8000;
const MIN_STEP = 0.003; // points of a line closer together than this (as a fraction of the screen) add nothing to it
export function createInkMemory() {
  const slides = new Map(); // slide key -> Map(stroke id -> { stroke, color, points }), oldest first
  const count = (strokes) => [...(strokes?.values() ?? [])].reduce((n, s) => n + s.points.length, 0);
  const full = (key) => { const strokes = slides.get(key); return count(strokes) >= MAX_SLIDE_POINTS || strokes?.size >= MAX_SLIDE_STROKES; };
  // Takes a drawing message and answers with what to show for it: the message, with only the points that were kept,
  // or null when there is nothing to show.
  function record(key, message) {
    const { op, stroke, color, points, highlight } = message;
    let strokes = slides.get(key);
    if (op === 'draw') {
      const line = strokes?.get(stroke);
      if (!line && strokes?.size >= MAX_SLIDE_STROKES) return null;
      const room = MAX_SLIDE_POINTS - count(strokes);
      const kept = [];
      let last = line?.points[line.points.length - 1];
      for (const p of points ?? []) {
        if (kept.length >= room) break;
        if (last && Math.hypot(p[0] - last[0], p[1] - last[1]) < MIN_STEP) continue;
        kept.push(p);
        last = p;
      }
      if (!kept.length) return null;
      if (!strokes) {
        if (slides.size >= MAX_SLIDES) slides.delete(slides.keys().next().value);
        strokes = new Map();
        slides.set(key, strokes);
      }
      if (!line) strokes.set(stroke, { stroke, color, highlight: !!highlight, points: [] });
      strokes.get(stroke).points.push(...kept);
      return { ...message, points: kept };
    }
    if (op === 'undo') strokes?.delete([...strokes.keys()].pop());
    if (op === 'clear' || strokes?.size === 0) slides.delete(key);
    return message;
  }
  return { record, full, strokes: (key) => [...(slides.get(key)?.values() ?? [])] };
}

export function createInk(host) {
  let svg = null;
  let observer = null;
  let laser = null; // { el, point }
  let laserTimer = 0;
  let width = HEIGHT * (16 / 9);
  const strokes = new Map(); // stroke id -> { el, points }, oldest first

  const at = ([x, y]) => `${(x * width).toFixed(1)} ${(y * HEIGHT).toFixed(1)}`;
  // A single point is a line of almost no length, which the round ends draw as a dot.
  const trace = (points) => `M${points.map(at).join(' L')}${points.length === 1 ? ' l0.1 0' : ''}`;
  function place() {
    if (!laser) return;
    laser.el.setAttribute('cx', String(laser.point[0] * width));
    laser.el.setAttribute('cy', String(laser.point[1] * HEIGHT));
  }
  function layout() {
    if (!svg || !host.clientHeight) return; // hidden: laid out when it shows
    width = (HEIGHT * host.clientWidth) / host.clientHeight;
    svg.setAttribute('viewBox', `0 0 ${width} ${HEIGHT}`);
    for (const s of strokes.values()) s.el.setAttribute('d', trace(s.points));
    place();
  }
  function mount() {
    if (svg) return;
    svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('class', 'ink');
    svg.setAttribute('aria-hidden', 'true');
    host.append(svg);
    layout();
    observer = new ResizeObserver(layout);
    observer.observe(host);
  }
  function unmountIfEmpty() {
    if (!svg || strokes.size || laser) return;
    observer.disconnect();
    svg.remove();
    svg = null;
  }
  function laserOff() {
    clearTimeout(laserTimer);
    laser?.el.remove();
    laser = null;
  }

  // `show` replaces whatever is there with the `strokes` of a slide.
  function apply({ op, points, stroke, color, highlight, strokes: slide }) {
    if (op === 'show') {
      apply({ op: 'clear' });
      for (const s of slide ?? []) apply({ ...s, op: 'draw' });
      return;
    }
    if (op === 'laser' && points?.length) {
      mount();
      if (!laser) {
        const el = document.createElementNS(NS, 'circle');
        el.setAttribute('class', 'ink-laser');
        el.setAttribute('r', '11');
        svg.append(el);
        laser = { el };
      }
      laser.point = points[points.length - 1];
      place();
      clearTimeout(laserTimer);
      laserTimer = setTimeout(() => { laserOff(); unmountIfEmpty(); }, LASER_IDLE_MS);
      return;
    }
    if (op === 'draw' && points?.length) {
      mount();
      let s = strokes.get(stroke);
      if (!s) {
        const el = document.createElementNS(NS, 'path');
        el.setAttribute('class', highlight ? 'ink-stroke ink-highlight' : 'ink-stroke');
        el.setAttribute('stroke', COLORS[color] ?? COLORS.red);
        svg.insertBefore(el, laser?.el ?? null); // the pointer stays on top
        s = { el, points: [] };
        strokes.set(stroke, s);
      }
      s.points.push(...points);
      s.el.setAttribute('d', trace(s.points));
      return;
    }
    if (op === 'laser_off') laserOff();
    else if (op === 'undo') remove([...strokes.keys()].pop());
    else if (op === 'clear') { laserOff(); for (const id of [...strokes.keys()]) remove(id); }
    unmountIfEmpty();
  }
  function remove(id) {
    strokes.get(id)?.el.remove();
    strokes.delete(id);
  }

  return {
    apply,
    dispose() { apply({ op: 'clear' }); },
  };
}
