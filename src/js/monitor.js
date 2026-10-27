import { createStage } from './render.js';
import { previewAnimationOn } from './prefs.js';

const VIRTUAL_WIDTH = 1920;

// Turns a ".live-monitor" box into a scaled-down replica of the output stage.
// aspect: width / height of the output display.
// options.playsVideoItems(): true while this preview should play a video item itself (when there is no output).
// options.onVideo(state): reports that video's state, like an output window does.
// options.scroll: true to let scrolling text move (only the theme editor's preview does; other previews show it at rest).
export function createMonitor(box, { playsVideoItems = () => false, onVideo = null, scroll = false } = {}) {
  const stageEl = document.createElement('div');
  stageEl.className = 'stage';
  const content = document.createElement('div');
  content.className = 'content';
  stageEl.append(content);
  box.append(stageEl);
  const stage = createStage(stageEl, content, box, { video: false, playItems: playsVideoItems, onVideo, scroll });
  let aspect = 16 / 9;

  function layout() {
    const w = box.clientWidth;
    if (!w) return;
    stageEl.style.width = `${VIRTUAL_WIDTH}px`;
    stageEl.style.height = `${VIRTUAL_WIDTH / aspect}px`;
    stageEl.style.transform = `scale(${w / VIRTUAL_WIDTH})`;
    stage.refit();
  }
  const resize = new ResizeObserver(layout);
  resize.observe(box);

  return {
    render: (state, { animate = previewAnimationOn() } = {}) => stage.render(state, { animate }),
    layout,
    destroy() { resize.disconnect(); stageEl.remove(); },
    control: (cmd) => stage.control(cmd),
    fittedSize: (id) => stage.fittedSize(id),
    visible: () => box.offsetParent !== null, // only the preview that is on screen is drawn
    setAspect(a) {
      aspect = a;
      box.style.aspectRatio = String(a);
      layout();
    },
  };
}
