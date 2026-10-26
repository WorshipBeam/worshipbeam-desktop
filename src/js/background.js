import { convertFileSrc } from './api.js';
import { thumbUrl } from './media.js';
import { cameraOf } from './camera-item-dialog.js';

// The background the output should draw, from a setting { mode, color, media_id, dim } that may be
// null (use the live/default background from the display settings). Missing images fall back to color.
export function resolveBackground(bg, display, media) {
  const src = bg ?? { mode: display.bgMode, color: display.bg, media_id: display.bgMedia, dim: display.bgDim, fit: display.bgFit };
  const text = bg?.text ?? null; // null: the default text color from the display settings
  if (src.mode === 'camera') {
    const source = cameraOf({ body: src.color }); // a Live video item: its source is kept as JSON
    if (source) return { kind: 'camera', deviceId: source.id, label: source.label, fit: 'contain', color: '#000000', text, own: !!src.own };
  }
  if (src.mode === 'media') {
    const m = media[src.media_id];
    if (m?.path) {
      const look = { url: convertFileSrc(m.path), dim: src.dim ?? 0, fit: src.fit ?? 'cover', color: '#000000', text, own: !!src.own };
      if (src.once) { look.once = true; look.mediaId = m.id; look.autoplay = src.autoplay !== false; look.loop = !!src.loop; } // a video item plays once, with sound; a background video loops silently
      // A video also carries a still frame: previews show that instead of decoding a second video.
      return m.kind === 'video' ? { kind: 'video', poster: thumbUrl(m), ...look } : { kind: 'image', ...look };
    }
  }
  return { kind: 'color', color: src.color ?? display.bg ?? '#000000', text };
}

// Small description for chips and buttons: { color, image (thumbnail url or null), label }.
export function describeBackground(bg, display, media) {
  const src = bg ?? { mode: display.bgMode, color: display.bg, media_id: display.bgMedia };
  if (src.mode === 'media' && media[src.media_id]) {
    const m = media[src.media_id];
    return { color: '#000000', image: convertFileSrc(m.thumb ?? m.path), label: m.name };
  }
  const color = src.color ?? display.bg ?? '#000000';
  return { color, image: null, label: `Color ${color}` };
}

// Payload the backend expects for a setting chosen in the picker.
export const toPayload = (bg) => ({ mode: bg.mode, color: bg.color ?? null, media_id: bg.media_id ?? null, dim: bg.dim ?? 0, text: bg.text ?? null, fit: bg.fit ?? null });
