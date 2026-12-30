import { convertFileSrc } from './api.js';
import { thumbUrl } from './media.js';
import { cameraOf } from './camera-item-dialog.js';
import { themeBackground } from './render.js';

// `value` when it is a color code, else black. The default color's setting also holds a camera (its id and name as JSON)
// while live video is chosen, and that must never be shown or drawn as a color.
export const colorOr = (value, fallback = '#000000') => (/^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(value ?? '') ? value : fallback);

// The background the output should draw, from a setting { mode, color, media_id, dim } that may be
// null (use the live/default background from the display settings). Missing images fall back to color.
export function resolveBackground(bg, display, media) {
  const src = bg ?? { mode: display.bgMode, color: display.bg, media_id: display.bgMedia, dim: display.bgDim, fit: display.bgFit };
  if (src.mode === 'camera') {
    const source = cameraOf({ body: src.color }); // a Live video item: its source is kept as JSON
    if (source) return { kind: 'camera', deviceId: source.id, label: source.label, fit: src.fit ?? 'contain', color: '#000000', own: !!src.own };
  }
  if (src.mode === 'media') {
    const m = media[src.media_id];
    if (m?.path) {
      const look = { url: convertFileSrc(m.path), dim: src.dim ?? 0, fit: src.fit ?? 'cover', color: '#000000', own: !!src.own };
      if (src.once) { look.once = true; look.mediaId = m.id; look.autoplay = src.autoplay !== false; look.loop = !!src.loop; } // a video item plays once, with sound; a background video loops silently
      // A video also carries a still frame: previews show that instead of decoding a second video.
      return m.kind === 'video' ? { kind: 'video', poster: thumbUrl(m), ...look } : { kind: 'image', ...look };
    }
  }
  return { kind: 'color', color: colorOr(src.color ?? display.bg) };
}

// Small description for chips and buttons: { color, image (thumbnail url or null), label }.
export function describeBackground(bg, display, media) {
  const src = bg ?? { mode: display.bgMode, color: display.bg, media_id: display.bgMedia };
  if (src.mode === 'camera') return { color: '#000000', image: null, label: `Live video: ${cameraOf({ body: src.color })?.label ?? 'not chosen'}` };
  if (src.mode === 'media' && media[src.media_id]) {
    const m = media[src.media_id];
    return { color: '#000000', image: convertFileSrc(m.thumb ?? m.path), label: m.name };
  }
  const color = colorOr(src.color ?? display.bg);
  return { color, image: null, label: `Color ${color}` };
}

// For a Background button when the theme has a background of its own, which covers the one chosen there: what the
// button shows instead, turned off. null when the theme leaves the background to the app. `design`: a designed slide.
export function coveredBackground(theme, design = false) {
  const own = themeBackground(theme.background);
  if (!own) return null;
  return {
    color: own.color ?? '#000000', image: own.kind === 'image' ? own.url : own.poster || null, gradient: own.css ?? null,
    label: design ? 'Set by the design' : 'Set by the theme', disabled: true,
    warning: design ? 'The design has its own background. Change it in the design editor.' : 'The theme has its own background. Change it in Edit themes, or pick another theme.',
  };
}

// Draws a described background on a small square: its color, then its picture or gradient.
export function paintSwatch(node, { color, image, gradient }) {
  node.style.backgroundColor = color;
  node.style.backgroundImage = gradient ?? (image ? `url("${image}")` : 'none');
}

// Payload the backend expects for a setting chosen in the picker.
export const toPayload = (bg) => ({ mode: bg.mode, color: bg.color ?? null, media_id: bg.media_id ?? null, dim: bg.dim ?? 0, fit: bg.fit ?? null });
