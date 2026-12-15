import { createStage } from './render.js';
import { livePreviewOn } from './prefs.js';
import { createInk } from './ink.js';

const VIRTUAL_WIDTH = 1920;

// Turns a ".live-monitor" box into a scaled-down replica of the output stage.
// aspect: width / height of the output display.
// options.playsVideoItems(): true while this preview should play a video item itself (when there is no output).
// options.onVideo(state): reports that video's state, like an output window does.
// options.scroll: true to let scrolling text move (only the theme editor's preview does; other previews show it at rest).
// options.camera: true to open a camera or capture card (the live preview setting does).
// options.video: true to play a background video (only the theme editor's preview does; other previews show its still frame).
//   The video waits while the preview is out of sight (another tab, or the window is hidden).
export function createMonitor(box, { playsVideoItems = () => false, onVideo = null, scroll = false, video = false, camera = false } = {}) {
  const stageEl = document.createElement('div');
  stageEl.className = 'stage';
  const content = document.createElement('div');
  content.className = 'content';
  stageEl.append(content);
  box.append(stageEl);
  const ink = createInk(box);
  const stage = createStage(stageEl, content, box, { video, camera, preview: true, playItems: playsVideoItems, onVideo, scroll });
  let aspect = 16 / 9;

  let laidOut = 0; // the width the stage was last laid out for
  function layout() {
    const w = box.clientWidth;
    if (!w) { laidOut = 0; return; } // hidden: the next time it has a width it is laid out again
    laidOut = w;
    stageEl.style.width = `${VIRTUAL_WIDTH}px`;
    stageEl.style.height = `${VIRTUAL_WIDTH / aspect}px`;
    stageEl.style.transform = `scale(${w / VIRTUAL_WIDTH})`;
    stage.refit();
  }
  // The observer reports once when it starts watching; skip that when the width is already laid out, so the stage is not drawn twice.
  const resize = new ResizeObserver(() => { if (box.clientWidth !== laidOut) layout(); });
  resize.observe(box);
  const sight = video ? new IntersectionObserver(([e]) => stage.hold(!e.isIntersecting)) : null;
  sight?.observe(box);

  return {
    render: (state, { animate = livePreviewOn() } = {}) => stage.render(state, { animate }),
    layout,
    destroy() { resize.disconnect(); sight?.disconnect(); ink.dispose(); stage.dispose(); stageEl.remove(); },
    ink: (op) => ink.apply(op),
    control: (cmd) => stage.control(cmd),
    fittedSize: (id) => stage.fittedSize(id),
    rectOf: (id) => stage.rectOf(id),
    visible: () => box.offsetParent !== null, // only the preview that is on screen is drawn
    setAspect(a) {
      aspect = a;
      box.style.aspectRatio = String(a);
      layout();
    },
  };
}
