// Icons from Lucide (https://lucide.dev, ISC license, see vendor/lucide/LICENSE), copied in as plain shapes so
// the app needs no icon package and no network. Add an icon by copying its shapes from lucide.dev.
// icon(name) returns an <svg> that takes its color from the surrounding text (currentColor).
const SHAPES = {
  'align-left': [['path', { d: 'M21 5H3' }], ['path', { d: 'M15 12H3' }], ['path', { d: 'M17 19H3' }]],
  'align-center': [['path', { d: 'M21 5H3' }], ['path', { d: 'M17 12H7' }], ['path', { d: 'M19 19H5' }]],
  'align-right': [['path', { d: 'M21 5H3' }], ['path', { d: 'M21 12H9' }], ['path', { d: 'M21 19H7' }]],
  'align-justify': [['path', { d: 'M3 5h18' }], ['path', { d: 'M3 12h18' }], ['path', { d: 'M3 19h18' }]],
  'align-vertical-start': [['rect', { width: 14, height: 6, x: 5, y: 16, rx: 2 }], ['rect', { width: 10, height: 6, x: 7, y: 6, rx: 2 }], ['path', { d: 'M2 2h20' }]],
  'align-vertical-center': [['rect', { width: 14, height: 6, x: 5, y: 16, rx: 2 }], ['rect', { width: 10, height: 6, x: 7, y: 2, rx: 2 }], ['path', { d: 'M2 12h20' }]],
  'align-vertical-end': [['rect', { width: 14, height: 6, x: 5, y: 2, rx: 2 }], ['rect', { width: 10, height: 6, x: 7, y: 12, rx: 2 }], ['path', { d: 'M2 22h20' }]],
  play: [['path', { d: 'M5 5a2 2 0 0 1 3.008-1.728l11.997 6.998a2 2 0 0 1 .003 3.458l-12 7A2 2 0 0 1 5 19z' }]],
  pause: [['rect', { x: 14, y: 3, width: 5, height: 18, rx: 1 }], ['rect', { x: 5, y: 3, width: 5, height: 18, rx: 1 }]],
  'volume-2': [
    ['path', { d: 'M11 4.702a.705.705 0 0 0-1.203-.498L6.413 7.587A1.4 1.4 0 0 1 5.416 8H3a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2.416a1.4 1.4 0 0 1 .997.413l3.383 3.384A.705.705 0 0 0 11 19.298z' }],
    ['path', { d: 'M16 9a5 5 0 0 1 0 6' }],
    ['path', { d: 'M19.364 18.364a9 9 0 0 0 0-12.728' }],
  ],
  'volume-1': [
    ['path', { d: 'M11 4.702a.705.705 0 0 0-1.203-.498L6.413 7.587A1.4 1.4 0 0 1 5.416 8H3a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2.416a1.4 1.4 0 0 1 .997.413l3.383 3.384A.705.705 0 0 0 11 19.298z' }],
    ['path', { d: 'M16 9a5 5 0 0 1 0 6' }],
  ],
  'volume-x': [
    ['path', { d: 'M11 4.702a.7.7 0 0 0-1.203-.498L6.413 7.587A1.4 1.4 0 0 1 5.416 8H3a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2.416a1.4 1.4 0 0 1 .997.413l3.383 3.384A.7.7 0 0 0 11 19.298z' }],
    ['path', { d: 'm16.5 14.5 5-5' }],
    ['path', { d: 'm16.5 9.5 5 5' }],
  ],
  repeat: [['path', { d: 'm17 2 4 4-4 4' }], ['path', { d: 'M3 11v-1a4 4 0 0 1 4-4h14' }], ['path', { d: 'm7 22-4-4 4-4' }], ['path', { d: 'M21 13v1a4 4 0 0 1-4 4H3' }]],
  'layout-grid': [['rect', { width: 7, height: 7, x: 3, y: 3, rx: 1 }], ['rect', { width: 7, height: 7, x: 14, y: 3, rx: 1 }], ['rect', { width: 7, height: 7, x: 14, y: 14, rx: 1 }], ['rect', { width: 7, height: 7, x: 3, y: 14, rx: 1 }]],
  list: [['path', { d: 'M3 5h.01' }], ['path', { d: 'M3 12h.01' }], ['path', { d: 'M3 19h.01' }], ['path', { d: 'M8 5h13' }], ['path', { d: 'M8 12h13' }], ['path', { d: 'M8 19h13' }]],
  // Drawn for the theme editor in the same style (24-pixel grid, 2-pixel round strokes).
  eye: [['path', { d: 'M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z' }], ['circle', { cx: 12, cy: 12, r: 3 }]],
  'eye-off': [['path', { d: 'M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z' }], ['path', { d: 'M3 3l18 18' }]],
  lock: [['rect', { x: 5, y: 11, width: 14, height: 10, rx: 2 }], ['path', { d: 'M8 11V7a4 4 0 0 1 8 0v4' }]],
  unlock: [['rect', { x: 5, y: 11, width: 14, height: 10, rx: 2 }], ['path', { d: 'M8 11V7a4 4 0 0 1 7.5-2' }]],
  type: [['path', { d: 'M4 7V5h16v2' }], ['path', { d: 'M12 5v14' }], ['path', { d: 'M9 19h6' }]],
  heading: [['path', { d: 'M6 4v16' }], ['path', { d: 'M18 4v16' }], ['path', { d: 'M6 12h12' }]],
  'qr-code': [['rect', { width: 5, height: 5, x: 3, y: 3, rx: 1 }], ['rect', { width: 5, height: 5, x: 16, y: 3, rx: 1 }], ['rect', { width: 5, height: 5, x: 3, y: 16, rx: 1 }], ['path', { d: 'M21 16h-3a2 2 0 0 0-2 2v3' }], ['path', { d: 'M21 21v.01' }], ['path', { d: 'M12 7v3a2 2 0 0 1-2 2H7' }], ['path', { d: 'M3 12h.01' }], ['path', { d: 'M12 3h.01' }], ['path', { d: 'M12 16v.01' }], ['path', { d: 'M16 12h1' }], ['path', { d: 'M21 12v.01' }], ['path', { d: 'M12 21v-1' }]],
  image: [['rect', { x: 3, y: 3, width: 18, height: 18, rx: 2 }], ['circle', { cx: 9, cy: 9, r: 1.5 }], ['path', { d: 'm21 15-4-4-9 9' }]],
  square: [['rect', { x: 4, y: 4, width: 16, height: 16, rx: 2 }]],
  circle: [['circle', { cx: 12, cy: 12, r: 9 }]],
  'circle-check': [['circle', { cx: 12, cy: 12, r: 10 }], ['path', { d: 'm9 12 2 2 4-4' }]],
  'triangle-alert': [['path', { d: 'm21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3' }], ['path', { d: 'M12 9v4' }], ['path', { d: 'M12 17h.01' }]],
  info: [['circle', { cx: 12, cy: 12, r: 10 }], ['path', { d: 'M12 16v-4' }], ['path', { d: 'M12 8h.01' }]],
  download: [['path', { d: 'M12 15V3' }], ['path', { d: 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4' }], ['path', { d: 'm7 10 5 5 5-5' }]],
  triangle: [['path', { d: 'M12 4l9 16H3z' }]],
  minus: [['path', { d: 'M4 12h16' }]],
  'arrow-right': [['path', { d: 'M4 12h16' }], ['path', { d: 'm14 6 6 6-6 6' }]],
  'folder-link': [['path', { d: 'm6 14 1.5-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.54 6a2 2 0 0 1-1.95 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H18a2 2 0 0 1 2 2v2' }]],
  'folder-plus': [['path', { d: 'M12 10v6' }], ['path', { d: 'M9 13h6' }], ['path', { d: 'M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z' }]],
  plus: [['path', { d: 'M5 12h14' }], ['path', { d: 'M12 5v14' }]],
  search: [['circle', { cx: 11, cy: 11, r: 8 }], ['path', { d: 'm21 21-4.3-4.3' }]],
  'refresh-cw': [['path', { d: 'M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8' }], ['path', { d: 'M21 3v5h-5' }], ['path', { d: 'M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16' }], ['path', { d: 'M8 16H3v5' }]],
  folder: [['path', { d: 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z' }]],
  clock: [['circle', { cx: 12, cy: 12, r: 9 }], ['path', { d: 'M12 7v5l3 2' }]],
  timer: [['circle', { cx: 12, cy: 13, r: 8 }], ['path', { d: 'M12 9v4l2 2' }], ['path', { d: 'M9 2h6' }]],
  'grip-vertical': [[ 'circle', { cx: 9, cy: 12, r: 1 }], ['circle', { cx: 9, cy: 5, r: 1 }], ['circle', { cx: 9, cy: 19, r: 1 }], ['circle', { cx: 15, cy: 12, r: 1 }], ['circle', { cx: 15, cy: 5, r: 1 }], ['circle', { cx: 15, cy: 19, r: 1 }]],
  'move-horizontal': [['path', { d: 'm18 8 4 4-4 4' }], ['path', { d: 'M2 12h20' }], ['path', { d: 'm6 8-4 4 4 4' }]],
  'skip-forward': [['path', { d: 'm5 4 10 8-10 8z' }], ['path', { d: 'M19 5v14' }]],
  book: [['path', { d: 'M4 19.5A2.5 2.5 0 0 1 6.5 17H20' }], ['path', { d: 'M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z' }]],
  languages: [['path', { d: 'm5 8 6 6' }], ['path', { d: 'm4 14 6-6 2-3' }], ['path', { d: 'M2 5h12' }], ['path', { d: 'M7 2h1' }], ['path', { d: 'm22 22-5-10-5 10' }], ['path', { d: 'M14 18h6' }]],
  highlighter: [['path', { d: 'm9 11-6 6v3h9l3-3' }], ['path', { d: 'm22 12-4.6 4.6a2 2 0 0 1-2.8 0l-5.2-5.2a2 2 0 0 1 0-2.8L14 4' }]],
  underline: [['path', { d: 'M6 4v6a6 6 0 0 0 12 0V4' }], ['path', { d: 'M4 20h16' }]],
  sliders: [['path', { d: 'M21 4h-7' }], ['path', { d: 'M10 4H3' }], ['path', { d: 'M21 12h-9' }], ['path', { d: 'M8 12H3' }], ['path', { d: 'M21 20h-5' }], ['path', { d: 'M12 20H3' }], ['path', { d: 'M14 2v4' }], ['path', { d: 'M8 10v4' }], ['path', { d: 'M16 18v4' }]],
  smartphone: [['rect', { x: 5, y: 2, width: 14, height: 20, rx: 2 }], ['path', { d: 'M12 18h.01' }]],
  wrench: [['path', { d: 'M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z' }]],
  'chevron-left': [['path', { d: 'm15 18-6-6 6-6' }]],
  'chevron-right': [['path', { d: 'm9 6 6 6-6 6' }]],
  'chevron-down': [['path', { d: 'm6 9 6 6 6-6' }]],
  // The screen controls in the toolbar (Lucide monitor-off and eraser; "blank text" drawn in the same style).
  'monitor-off': [['path', { d: 'M17 17H4a2 2 0 0 1-2-2V5c0-1.5 1-2 1-2' }], ['path', { d: 'M22 15V5a2 2 0 0 0-2-2H9' }], ['path', { d: 'M8 21h8' }], ['path', { d: 'M12 17v4' }], ['path', { d: 'm2 2 20 20' }]],
  'type-off': [['path', { d: 'M4 7V5h16v2' }], ['path', { d: 'M12 5v14' }], ['path', { d: 'M9 19h6' }], ['path', { d: 'm3 3 18 18' }]],
  eraser: [['path', { d: 'm7 21-4.3-4.3c-1-1-1-2.5 0-3.4l9.6-9.6c1-1 2.5-1 3.4 0l5.6 5.6c1 1 1 2.5 0 3.4L13 21' }], ['path', { d: 'M22 21H7' }], ['path', { d: 'm5 11 9 9' }]],
  music: [['path', { d: 'M9 18V5l12-2v13' }], ['circle', { cx: 6, cy: 18, r: 3 }], ['circle', { cx: 18, cy: 16, r: 3 }]],
};

const NS = 'http://www.w3.org/2000/svg';

// The dots at the left of a row that can be dragged to a new place. The whole row drags; the dots only say so.
export function grip() {
  const g = document.createElement('span');
  g.className = 'row-grip';
  g.append(icon('grip-vertical', 12));
  return g;
}

export function icon(name, size = 16) {
  const svg = document.createElementNS(NS, 'svg');
  for (const [k, v] of Object.entries({ viewBox: '0 0 24 24', width: size, height: size, fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) svg.setAttribute(k, v);
  svg.classList.add('icon');
  for (const [tag, attrs] of SHAPES[name] ?? []) {
    const shape = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) shape.setAttribute(k, v);
    svg.append(shape);
  }
  return svg;
}
