import { icon } from './icons.js';
import { prepareGenerativeEdit, finishGenerativeEdit } from './generative.js';
import { baseGrade, buffer, clamp, drawGrade, extend, inspect, loadImage, toBlob, paint, localPrompt,
  openLibrary, libraryAction, renderVideo } from './editor.js';

const $ = id => document.getElementById(id);
const canvas = $('canvas');
const stage = $('stage');
const video = $('video');
video.controls = false;
const artboard = $('artboard');
const dialog = $('dialog');
const tools = [
  ['inspect', 'Scan', 'scan'], ['adjust', 'Adjust', 'sliders'], ['reshape', 'Reshape', 'reshape'],
  ['expand', 'Expand', 'expand'], ['fill', 'Fill', 'fill'], ['outfit', 'Outfit', 'outfit'],
  ['pose', 'Pose', 'pose'], ['video', 'Video', 'video']
];
const gradeFields = [['exposure', 'Exposure', -65, 65], ['contrast', 'Contrast', -65, 65],
  ['saturation', 'Saturation', -100, 100], ['warmth', 'Warmth', -65, 65], ['texture', 'Texture', -60, 80]];
const initialState = () => ({ bitmap: null, grade: baseGrade(), trim: null, label: 'Original media' });
const demo = {
  id: 'sandstone', name: 'sandstone.webp', src: '/assets/sandstone.webp',
  kind: 'image', blob: null, history: [initialState()], index: 0
};

const state = {
  title: 'Sandstone Editorial', assets: [demo], active: demo, tool: 'inspect', tab: 'inspect', zoom: 1,
  compare: false, busy: false, configured: false, localInpainting: false, analysis: null, database: null, brushSize: 72,
  fillSelecting: false, fillDrag: null, brushStrength: 62, color: '#556747', cloneAnchor: null, stroke: null, working: null, previewGrade: null
};
let toastTimer, saveTimer, videoFrame, saveQueue = Promise.resolve();
let lastAssetLoaded = null;
let mediaRevision = 0;
const escapeHTML = value => String(value).replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
}[char]));
const current = (asset = state.active) => asset.history[asset.index];
const canEditPhoto = () => state.active.kind === 'image';
const formatTime = seconds => {
  if (!Number.isFinite(seconds)) return '0:00';
  return Math.floor(seconds / 60) + ':' + String(Math.floor(seconds % 60)).padStart(2, '0');
};
const copyBitmap = source => {
  const output = buffer(source.width || source.naturalWidth, source.height || source.naturalHeight);
  output.getContext('2d').drawImage(source, 0, 0);
  return output;
};

const transport = document.createElement('div');
transport.className = 'transport';
transport.hidden = true;
transport.innerHTML = '<button id="playback" type="button">Play</button><input aria-label="Video position" id="seek" type="range" min="0" step="0.05"><span id="play-time"></span>';
stage.append(transport);

function status(message) { $('status').textContent = message; }
function toast(message) {
  $('toast').textContent = message;
  status(message);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('toast').textContent = ''; }, 4500);
}

function renderTitle() {
  $('project-title').innerHTML = escapeHTML(state.title) + icon('chevronDown');
}
function assetThumbnail(asset) {
  if (asset.kind === 'video') return '<span class="media-placeholder">' + icon('video') + '</span>';
  return '<img alt="" src="' + escapeHTML(asset.src) + '">';
}
function renderLibrary() {
  $('media-count').textContent = String(state.assets.length).padStart(2, '0');
  $('media-list').innerHTML = state.assets.map(asset =>
    '<button class="media-card" data-asset="' + asset.id + '" aria-current="' + (asset === state.active) + '">' +
    assetThumbnail(asset) + '<span class="media-copy"><strong>' + escapeHTML(asset.name) + '</strong><small>' +
    (asset.kind === 'video' ? 'Video' : 'Photo') + (asset === demo ? ' · Starter image' : ' · Imported') + '</small></span></button>'
  ).join('') + '<button id="add-media" class="add-media">' + icon('plus') + ' Add media</button>';
}

function dimensions() {
  if (!canEditPhoto()) return [video.videoWidth, video.videoHeight];
  const image = state.compare ? state.active.image : state.working || current().bitmap || state.active.image;
  return image ? [image.width, image.height] : [0, 0];
}
function fit() {
  const [width, height] = dimensions();
  if (!width || !height || stage.clientWidth < 1) return;
  const style = getComputedStyle(stage);
  const maxWidth = stage.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
  const maxHeight = stage.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom) - (canEditPhoto() ? 0 : 28);
  const scale = Math.max(.01, Math.min(maxWidth / width, maxHeight / height)) * state.zoom;
  artboard.style.width = Math.round(width * scale) + 'px';
  artboard.style.height = Math.round(height * scale) + 'px';
  drawFillSelection();
  $('zoom-reset').textContent = Math.round(state.zoom * 100) + '%';
  $('stage-meta').textContent = width + ' × ' + height + ' PX';
}

function paintPreview() {
  const asset = state.active;
  const source = canEditPhoto() ? (state.compare ? asset.image : state.working || current().bitmap || asset.image) : video;
  const [width, height] = dimensions();
  if (!source || !width || !height || (!canEditPhoto() && video.readyState < 2)) return;
  const limit = !canEditPhoto() && !video.paused ? 1000 : 1500;
  const scale = Math.min(1, limit / Math.max(width, height));
  const w = Math.round(width * scale);
  const h = Math.round(height * scale);
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
  drawGrade(canvas, source, state.compare ? baseGrade() : state.previewGrade || current().grade);
}
function renderCanvas() {
  $('canvas-type').textContent = canEditPhoto() ? 'Image canvas' : 'Video canvas';
  $('source-pill').textContent = state.compare || state.active.index === 0 ? 'ORIGINAL' : 'EDITED';
  $('compare').setAttribute('aria-pressed', state.compare);
  canvas.style.cursor = canEditPhoto() && ['reshape', 'fill', 'outfit'].includes(state.tool) ? 'crosshair' : 'default';
  fit();
  paintPreview();
}
function updateTransport() {
  const trim = state.compare ? null : current().trim;
  $('seek').min = trim?.start || 0;
  $('seek').max = trim?.end || video.duration || 0;
  $('seek').value = video.currentTime;
  $('playback').textContent = video.paused ? 'Play' : 'Pause';
  $('play-time').textContent = formatTime(video.currentTime) + ' / ' + formatTime(video.duration);
}
function tickVideo() {
  if (canEditPhoto() || video.paused) return;
  const trim = state.compare ? null : current().trim;
  if (trim && video.currentTime >= trim.end) {
    video.pause();
    video.currentTime = trim.end;
  }
  paintPreview();
  updateTransport();
  if (!video.paused) videoFrame = requestAnimationFrame(tickVideo);
}

function renderTools() {
  $('tool-rail').innerHTML = tools.map(([id, label, glyph]) =>
    '<button class="tool-button" type="button" data-tool="' + id + '" aria-pressed="' + (id === state.tool && state.tab === 'inspect') + '">' +
    '<span>' + icon(glyph) + '</span>' + label + '</button>'
  ).join('');
}

function head(glyph, title, description) {
  return '<div class="analysis-title"><span class="analysis-icon">' + icon(glyph) + '</span><h2>' + title +
    '</h2></div><p class="muted">' + description + '</p>';
}
function metric(label, value) {
  return '<div class="metric"><span class="metric-label">' + label + '</span><strong>' + value + '</strong></div>';
}
function recommendation(glyph, label, action) {
  return '<button class="recommendation" data-action="' + action + '">' + icon(glyph) + label +
    '<span class="arrow">' + icon('arrow') + '</span></button>';
}
function range(id, label, min, max, value) {
  return '<label class="control"><span class="control-title">' + label + '<output for="' + id + '" id="' + id + '-value">' + value +
    '</output></span><input type="range" id="' + id + '" min="' + min + '" max="' + max + '" value="' + value + '"></label>';
}

function scan(announce = false) {
  const [w, h] = dimensions();
  if (!w || !h) return;
  paintPreview();
  state.analysis = inspect(canvas);
  if (announce) {
    renderInspector();
    toast(canEditPhoto() ? 'Image analysis updated.' : 'Analysis updated for the current video frame.');
  }
}

function analysisPanel() {
  const [w, h] = dimensions();
  const data = state.analysis;
  const isVideo = !canEditPhoto();
  return head('scan', isVideo ? 'Frame analysis' : 'Image analysis',
    isVideo ? 'Review the current frame for lighting and detail.' : 'A closer look at your image before you edit.') +
    '<div class="metrics">' + metric('Dimensions', w ? w + ' × ' + h : '—') +
    metric(isVideo ? 'Duration' : 'Aspect ratio', isVideo ? formatTime(video.duration) : w ? ratio(w, h) : '—') +
    metric('Exposure', data?.exposure || '—') + metric('Edge detail', data?.detail || '—') +
    metric('Brightness', data?.brightness || '—') + metric('Clipped pixels', data?.clipped || '—') + '</div>' +
    '<section class="inspector-section"><h3 class="section-label">DOMINANT COLORS</h3><div class="palette">' +
    (data?.palette || []).map(color => '<button class="swatch" style="background:' + color + '" title="Copy ' + color +
      '" aria-label="Copy color ' + color + '" data-action="copy:' + color + '"></button>').join('') +
    '</div></section><section class="inspector-section"><h3 class="section-label">QUICK EDITS</h3><div class="recommendations">' +
    recommendation('sun', 'Add warmth', 'prompt:warm') +
    recommendation('texture', 'Enhance texture', 'prompt:texture') +
    (isVideo ? recommendation('trim', 'Trim this video', 'tool:video') : recommendation('expand', 'Extend the frame', 'tool:expand')) +
    '</div><button class="secondary scan-button" data-action="rescan">' + icon('scan') + ' Run scan</button></section>';
}
function ratio(w, h) {
  let a = w, b = h;
  while (b) [a, b] = [b, a % b];
  return Math.max(w / a, h / a) <= 30 ? w / a + ':' + h / a : (w / h).toFixed(2) + ':1';
}
function renderInspector() {
  $('tab-inspect').setAttribute('aria-selected', state.tab === 'inspect');
  $('tab-history').setAttribute('aria-selected', state.tab === 'history');
  $('inspector-content').setAttribute('aria-labelledby', 'tab-' + state.tab);
  let html;
  if (state.tab === 'history') {
    html = head('history', 'Edit history', 'Select an earlier step to return to it.') + '<div class="history-list">' +
      state.active.history.map((step, index) => '<button class="history-row" data-action="history:' + index +
        '" aria-current="' + (index === state.active.index) + '">' + icon(index ? 'history' : 'image') + escapeHTML(step.label) + '</button>').join('') + '</div>';
  } else if (state.tool === 'inspect') {
    html = analysisPanel();
  } else if (state.tool === 'adjust') {
    html = head('sliders', 'Adjust', 'Refine the color, lighting and fine detail.') +
      '<div class="control-stack">' + gradeFields.map(([id, label, min, max]) => range(id, label, min, max, current().grade[id])).join('') +
      '<button class="secondary" data-action="reset-grade">Reset adjustments</button></div>';
  } else if (state.tool === 'video') {
    html = canEditPhoto() ? head('video', 'Video tools', 'Import a clip to trim, scan or export a frame.') +
      '<div class="control-stack"><button class="secondary" data-action="import">' + icon('upload') + ' Import video</button></div>' :
      head('video', 'Video tools', 'Set a playback range or capture the current frame.') +
      '<form class="control-stack" id="trim-form"><label class="control">Start (seconds)<input class="text-field" name="start" type="number" required min="0" step="any" value="' +
      (current().trim?.start || 0) + '"></label><label class="control">End (seconds)<input class="text-field" name="end" type="number" required min="0" step="any" value="' +
      (current().trim?.end || video.duration || 0) + '"></label><button class="primary" type="submit">' + icon('trim') +
      ' Apply trim</button><button class="secondary" type="button" data-action="capture">' + icon('image') +
      ' Capture frame as photo</button></form>';
  } else if (!canEditPhoto()) {
    const [, label, glyph] = tools.find(([id]) => id === state.tool);
    html = head(glyph, label, 'Capture a video frame to use this photo tool.') +
      '<div class="control-stack"><button class="primary" data-action="capture">' + icon('image') + ' Capture frame</button></div>';
  } else if (state.tool === 'expand') {
    html = head('expand', 'Expand frame', 'Extend the canvas around the original image.') +
      '<form id="expand-form" class="control-stack">' + range('expand-size', 'Margin per edge (%)', 5, 50, 15) +
      '<label class="control">Edges<select name="sides"><option value="all">All edges</option><option value="horizontal">Left and right</option><option value="vertical">Top and bottom</option></select></label>' +
      '<label class="control">Edge treatment<select name="mode"><option value="mirror">Mirror edges</option><option value="soft">Soften mirrored edges</option><option value="solid">Solid color</option></select></label>' +
      '<label class="control">Margin color<input name="color" type="color" value="#a48b70"></label>' +
      '<button class="primary" type="submit">' + icon('expand') + ' Expand image</button>' +
      '<button class="secondary" type="button" data-action="generate:expand">' + icon('sparkles') + ' Generative expansion</button></form>';
  } else if (state.tool === 'pose') {
    html = head('pose', 'Pose & orientation', 'Turn or mirror the image, or describe a new pose.') +
      '<div class="control-stack"><button class="secondary" data-action="rotate">' + icon('redo') + ' Rotate 90° clockwise</button>' +
      '<button class="secondary" data-action="flip">' + icon('compare') + ' Flip horizontally</button>' +
      '<button class="primary" data-action="generate:pose">' + icon('sparkles') + ' Describe a new pose</button></div>';
  } else {
    const [, label, glyph] = tools.find(([id]) => id === state.tool);
    const copy = {
      reshape: ['Refine a silhouette or move details within the frame.', 'Drag gently over the area you want to move. Use a larger brush for smoother transitions.'],
      fill: ['Paint over a region using pixels from a nearby area.', 'Hold Alt or Option and click to choose a source, then paint where you want to fill.'],
      outfit: ['Recolor clothing while retaining folds and texture.', 'Choose a color and paint over the fabric. Use a small brush around seams and edges.']
    }[state.tool];
    html = head(glyph, label, copy[0]) + '<div class="control-stack">' +
      range('brush-size', 'Brush size', 15, 260, state.brushSize) + range('brush-strength', 'Strength', 5, 100, state.brushStrength) +
      (state.tool === 'outfit' ? '<label class="control">Fabric color<input type="color" id="fabric-color" value="' + state.color + '"></label>' : '') +
      (state.tool === 'fill' ? '<button class="secondary" data-action="pick-source">' + icon('cursor') + ' Pick fill source</button>' : '') +
      '</div><p class="instructions">' + copy[1] + '</p>' +
      (state.tool !== 'reshape' ? '<div class="control-stack"><button class="primary" data-action="' +
        (state.fillSelecting ? 'cancel-selection' : 'generate:' + state.tool) + '">' + icon(state.fillSelecting ? 'close' : 'sparkles') +
        (state.fillSelecting ? ' Cancel selection' : state.tool === 'fill' ? ' Generative fill' : ' Describe a new outfit') + '</button>' +
        (state.fillSelecting ? '<p class="muted">Drag a rectangle on the image to select the area to fill.</p>' : '') + '</div>' : '');
  }
  $('inspector-content').innerHTML = html;
}

function updateHistoryButtons() {
  $('undo').disabled = state.busy || state.active.index === 0;
  $('redo').disabled = state.busy || state.active.index === state.active.history.length - 1;
}

function setTool(tool) {
  clearFillSelection();
  cursorRing.hidden = true;
  if (!tools.some(([id]) => id === tool)) return;
  state.tool = tool;
  state.tab = 'inspect';
  state.picking = false;
  if (tool === 'inspect' && !state.analysis) scan();
  renderTools();
  renderInspector();
  renderCanvas();
}
function commit(patch, label) {
  const asset = state.active;
  asset.history.splice(asset.index + 1);
  asset.history.push({ ...current(), ...patch, label });
  if (asset.history.length > 21) asset.history.splice(1, 1);
  asset.index = asset.history.length - 1;
  state.compare = false;
  state.previewGrade = null;
  renderCanvas();
  scan();
  renderInspector();
  updateHistoryButtons();
  persistSoon();
  toast(label);
}
function selectStep(index) {
  if (state.busy || index < 0 || index >= state.active.history.length) return;
  clearFillSelection();
  state.active.index = index;
  state.compare = false;
  state.previewGrade = null;
  if (!canEditPhoto()) enforceTrim();
  renderCanvas();
  scan();
  renderInspector();
  updateHistoryButtons();
  persistSoon();
  status(current().label);
}

async function selectAsset(asset) {
  if (state.busy) return;
  const revision = ++mediaRevision;
  video.pause();
  cancelAnimationFrame(videoFrame);
  if (asset.kind === 'image') {
    try {
      asset.image ||= await loadImage(asset.src);
    } catch (error) {
      if (revision === mediaRevision) toast(error.message);
      return;
    }
  }
  if (revision !== mediaRevision) return;
  clearFillSelection();
  state.active = asset;
  state.compare = false;
  state.zoom = 1;
  state.cloneAnchor = null;
  state.working = null;
  state.previewGrade = null;
  state.analysis = null;
  state.picking = false;
  transport.hidden = canEditPhoto();
  if (!canEditPhoto()) {
    if (lastAssetLoaded !== asset) {
      lastAssetLoaded = asset;
      video.src = asset.src;
    } else if (video.readyState >= 2) {
      enforceTrim();
    }
  }
  renderCanvas();
  renderLibrary();
  scan();
  renderInspector();
  updateHistoryButtons();
  persistSoon();
}

function persistSoon() {
  if (!state.database) return;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    const project = {
      title: state.title, active: state.active.id, assets: state.assets.map(asset => {
        const { bitmap, ...edits } = current(asset);
        return { id: asset.id, name: asset.name, kind: asset.kind, blob: asset.blob, edits, bitmap };
      })
    };
    saveQueue = saveQueue.catch(() => {}).then(async () => {
      for (const asset of project.assets) {
        if (asset.bitmap) asset.bitmap = await toBlob(asset.bitmap);
      }
      await libraryAction(state.database, 'readwrite', store => store.put(project, 'active'));
    }).catch(() => status('Browser storage is full or unavailable.'));
  }, 350);
}

async function restore() {
  try {
    state.database = await openLibrary();
    const project = await libraryAction(state.database, 'readonly', store => store.get('active'));
    if (!project) return;
    state.title = project.title || state.title;
    for (const item of project.assets) {
      let asset = demo;
      if (item.id !== demo.id) {
        asset = { ...item, src: URL.createObjectURL(item.blob), history: [initialState()], index: 0 };
        state.assets.push(asset);
      }
      if (item.edits.label !== 'Original media' || item.bitmap) {
        let bitmap = null;
        if (item.bitmap) {
          const url = URL.createObjectURL(item.bitmap);
          try { bitmap = copyBitmap(await loadImage(url)); } finally { URL.revokeObjectURL(url); }
        }
        asset.history.push({ ...item.edits, bitmap });
        asset.index = 1;
      }
    }
    state.active = state.assets.find(asset => asset.id === project.active) || demo;
  } catch (error) {
    console.warn('Could not restore the local project.', error);
  }
}

function modal(title, body) {
  $('dialog-content').innerHTML = '<div class="dialog-heading"><h2>' + title + '</h2><button type="button" class="icon-button" data-close aria-label="Close">' +
    icon('close') + '</button></div>' + body;
  if (!dialog.open) dialog.showModal();
}
function importDialog(files, onlyVideo = false) {
  if (state.busy) return;
  modal('Import media', '<p class="muted">Open a photo or video from this device. Your project is saved in this browser.</p>' +
    '<form id="permission-form"><div class="dialog-fields"><label class="checkline"><input type="checkbox" required> ' +
    '<span>I’m at least 16 and have permission to edit the selected media and any people shown.</span></label></div>' +
    '<div class="dialog-actions"><button type="button" class="secondary" data-close>Cancel</button><button class="primary" type="submit">' +
    (files ? 'Import selected files' : 'Choose files') + '</button></div></form>');
  $('permission-form').addEventListener('submit', event => {
    event.preventDefault();
    dialog.close();
    if (files) void importFiles(files);
    else {
      $('file-input').accept = onlyVideo ? 'video/*' : 'image/*,video/*';
      $('file-input').click();
    }
  });
}

function createAsset(blob, kind, name) {
  return { id: crypto.randomUUID(), blob, kind, name, src: URL.createObjectURL(blob), history: [initialState()], index: 0 };
}
async function importFiles(files) {
  const added = [], failed = [];
  for (const file of files) {
    const kind = file.type.startsWith('image/') ? 'image' : file.type.startsWith('video/') ? 'video' : null;
    if (!kind || file.type === 'image/svg+xml' || file.size > 250 * 1024 * 1024) {
      failed.push(file.name);
      continue;
    }
    const asset = createAsset(file, kind, file.name);
    try {
      if (kind === 'image') asset.image = await loadImage(asset.src);
      else await validateVideo(asset.src);
      state.assets.push(asset);
      added.push(asset);
    } catch {
      failed.push(file.name);
      URL.revokeObjectURL(asset.src);
    }
  }
  if (added.length) await selectAsset(added[0]);
  if (failed.length) toast('Could not open ' + failed.join(', ') + '. Use supported photos or video up to 250 MB.');
  else if (added.length) toast('Imported ' + added.length + (added.length === 1 ? ' file.' : ' files.'));
}
function validateVideo(url) {
  return new Promise((resolve, reject) => {
    const probe = document.createElement('video');
    function cleanup() {
      probe.onloadeddata = null;
      probe.onerror = null;
      probe.removeAttribute('src');
      probe.load();
    }
    probe.preload = 'auto';
    probe.onloadeddata = () => {
      const valid = probe.videoWidth && Number.isFinite(probe.duration) && probe.duration > 0;
      cleanup();
      if (valid) resolve(); else reject(new Error('Video duration is unavailable.'));
    };
    probe.onerror = () => { cleanup(); reject(new Error('Unsupported video format.')); };
    probe.src = url;
  });
}

function busy(on, message) {
  state.busy = on;
  $('export').disabled = on;
  $('upload').disabled = on;
  $('prompt-form').querySelector('button').disabled = on;
  updateHistoryButtons();
  if (message) status(message);
}

function renderFullImage() {
  const source = state.compare ? state.active.image : current().bitmap || state.active.image;
  const output = buffer(source.width, source.height);
  drawGrade(output, source, state.compare ? baseGrade() : current().grade);
  return output;
}

function performExpansion(percent, mode, color, sides, grade = {}) {
  const source = current().bitmap || copyBitmap(state.active.image);
  if (Math.max(source.width, source.height) * (1 + percent / 50) > 12000) {
    toast('This expansion would exceed the 12,000 px editing limit. Choose a smaller margin.');
    return;
  }
  commit({ bitmap: extend(source, percent, mode, color, sides), grade: { ...current().grade, ...grade } },
    'Expanded image by ' + percent + '% per edge');
}

function applyLocal(input) {
  const parsed = localPrompt(input);
  if (parsed.structural || (!parsed.expand && !Object.keys(parsed.grade).length)) return false;
  if (parsed.expand) {
    if (!canEditPhoto()) { toast('Capture a frame before expanding a video image.'); return true; }
    performExpansion(parsed.percent, 'mirror', '#a48b70', parsed.axes, parsed.grade);
  } else {
    commit({ grade: { ...current().grade, ...parsed.grade } }, 'Prompt · ' + input);
  }
  return true;
}

function openGenerator(mode, startingPrompt = '', options = {}) {
  if (state.busy) return;
  if (!canEditPhoto()) { toast('Capture a frame before using generative photo edits.'); return; }
  const title = { expand: 'Generative expansion', outfit: 'Change outfit', pose: 'Change pose', fill: 'Generative fill', image: 'Edit with a prompt' }[mode];
  if (!state.configured && state.localInpainting && ['fill', 'expand'].includes(mode)) {
    const instruction = mode === 'fill'
      ? 'The local AI model reconstructs the selection from the surrounding photo.'
      : 'The local AI model extends the surrounding photo into the selected margins.';
    modal(title, '<p class="muted">' + instruction + ' Your photo is processed in this workspace.</p>' +
      '<div class="dialog-actions"><button class="secondary" data-close>Cancel</button>' +
      '<button class="primary" type="button" id="run-local-ai">' + icon('sparkles') + ' Generate edit</button></div>');
    $('run-local-ai').addEventListener('click', () => {
      dialog.close();
      void generate(mode, '', null, { ...options, provider: 'local' });
    });
    return;
  }
  if (!state.configured) {
    modal(title, '<p class="muted">Connect an image-editing service to use generative prompts and reference photos. ' +
      'Local prompts such as “add warmth and enhance texture” or “expand 15%” work immediately.</p>' +
      '<div class="dialog-actions"><button class="primary" data-close>Back to editor</button></div>');
    return;
  }
  const description = {
    expand: 'Describe what should appear beyond the current image edges.',
    outfit: 'Describe the new clothing and how it should fit or drape.',
    pose: 'Describe the new posture, expression, and camera angle.',
    fill: 'Describe what should appear within the selected area.',
    image: 'Describe the changes and what the editor should preserve.'
  }[mode];
  modal(title, '<p class="muted">' + description + '</p><form id="generator-form"><div class="dialog-fields">' +
    '<label>Your edit<textarea class="text-field" name="prompt" rows="4" required maxlength="1200">' +
    escapeHTML(startingPrompt) + '</textarea></label><label>Reference photo (optional)<input name="reference" type="file" accept="image/png,image/jpeg,image/webp"></label>' +
    '<label class="checkline"><input required type="checkbox"> <span>I have permission to edit and share these images with the configured image provider.</span></label></div>' +
    '<div class="dialog-actions"><button class="secondary" data-close type="button">Cancel</button><button class="primary" type="submit">' +
    icon('sparkles') + ' Generate edit</button></div></form>');
  $('generator-form').addEventListener('submit', event => {
    event.preventDefault();
    const data = new FormData(event.target);
    const prompt = String(data.get('prompt')).trim();
    if (!prompt) return;
    dialog.close();
    void generate(mode, prompt, data.get('reference'), options);
  });
}

async function generate(mode, prompt, reference, options) {
  busy(true, 'Generating photo edit…');
  try {
    const inputAsset = state.active;
    const original = renderFullImage();
    const payload = prepareGenerativeEdit(original, mode, options);
    const body = new FormData();
    body.append('image', await toBlob(payload.source), 'source.png');
    if (payload.mask) body.append('mask', await toBlob(payload.mask), 'mask.png');
    if (payload.size) body.append('size', payload.size);
    if (reference?.size) {
      if (reference.size > 8 * 1024 * 1024 || !['image/jpeg', 'image/png', 'image/webp'].includes(reference.type)) {
        throw new Error('Use a PNG, JPEG, or WebP reference under 8 MB.');
      }
      body.append('reference', reference);
    }
    body.append('mode', mode);
    if (options.provider) body.append('provider', options.provider);
    body.append('prompt', prompt);
    const response = await fetch('/api/edit', { method: 'POST', body });
    if (!response.ok) {
      const failure = await response.json().catch(() => ({}));
      throw new Error(failure.error || 'The image service could not complete the edit. Please try again.');
    }
    const output = URL.createObjectURL(await response.blob());
    try {
      const bitmap = finishGenerativeEdit(original, await loadImage(output), payload);
      if (state.active === inputAsset) {
        const action = mode === 'expand' ? 'AI expansion' : mode === 'fill' ? 'AI fill' : 'Generative edit';
        commit({ bitmap, grade: baseGrade() }, prompt ? action + ' · ' + prompt : action + ' · Local model');
      }
    } finally {
      URL.revokeObjectURL(output);
    }
  } catch (error) {
    toast(error.message);
  } finally {
    busy(false);
  }
}

function exportDialog() {
  if (state.busy) return;
  const isPhoto = canEditPhoto();
  modal('Export ' + (isPhoto ? 'image' : 'video'), '<p class="muted">Download ' + (isPhoto ? 'a copy at full edited resolution.' : 'your current edit or the original video.') +
    '</p><form id="export-form"><div class="dialog-fields"><label>File name<input class="text-field" name="filename" required maxlength="120" value="' +
    escapeHTML(state.active.name.replace(/\.[^.]+$/, '') + '-edit') + '"></label><label>Format<select name="format">' +
    (isPhoto ? '<option value="png">PNG · lossless</option><option value="jpeg">JPEG · high quality</option><option value="webp">WebP · high quality</option>' :
      '<option value="webm">WebM · rendered edit (up to 1920 px)</option><option value="original">Original source file</option><option value="frame">PNG · current frame</option>') +
    '</select></label></div><div class="dialog-actions"><button type="button" class="secondary" data-close>Cancel</button><button type="submit" class="primary">' +
    icon('download') + ' Download</button></div></form>');
  $('export-form').addEventListener('submit', event => {
    event.preventDefault();
    const fields = new FormData(event.target);
    dialog.close();
    void exportMedia(String(fields.get('filename')).trim(), fields.get('format'));
  });
}
function download(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}
function fullVideoFrame() {
  if (video.readyState < 2) throw new Error('Wait for the video frame to finish loading.');
  const frame = buffer(video.videoWidth, video.videoHeight);
  drawGrade(frame, video, state.compare ? baseGrade() : current().grade);
  return frame;
}
async function exportMedia(rawName, format) {
  const name = rawName.replace(/[\\/:*?"<>|]/g, '-').trim() || 'formroom-edit';
  busy(true, 'Preparing export…');
  try {
    let blob, extension = format;
    if (canEditPhoto()) {
      const mime = 'image/' + format;
      blob = await toBlob(renderFullImage(), mime, .96);
      if (blob.type !== mime) throw new Error('Your browser could not encode that image format.');
      if (format === 'jpeg') extension = 'jpg';
    } else if (format === 'original') {
      blob = state.active.blob;
      extension = state.active.name.includes('.') ? state.active.name.split('.').at(-1) : 'mp4';
    } else if (format === 'frame') {
      blob = await toBlob(fullVideoFrame());
      extension = 'png';
    } else {
      video.pause();
      const edit = state.compare ? initialState() : current();
      blob = await renderVideo(state.active.src, edit, progress => status('Rendering video · ' + progress + '%'));
      if (!blob.size) throw new Error('The video encoder returned an empty file.');
    }
    download(blob, name + '.' + extension);
    toast('Export ready · ' + name + '.' + extension);
  } catch (error) {
    toast(error.message);
  } finally {
    busy(false);
  }
}

async function captureFrame() {
  if (state.busy || canEditPhoto()) return;
  video.pause();
  try {
    const output = await toBlob(fullVideoFrame());
    const name = state.active.name.replace(/\.[^.]+$/, '') + '-frame-' + Math.round(video.currentTime * 100) + '.png';
    const asset = createAsset(output, 'image', name);
    state.assets.push(asset);
    await selectAsset(asset);
    setTool('inspect');
    toast('Captured frame added to project.');
  } catch (error) {
    toast(error.message);
  }
}
function enforceTrim() {
  if (video.readyState < 2) return;
  const trim = state.compare ? null : current().trim;
  if (trim && (video.currentTime < trim.start || video.currentTime >= trim.end)) video.currentTime = trim.start;
  updateTransport();
}
function transform(rotate) {
  const source = current().bitmap || state.active.image;
  if (!source) return;
  const output = rotate ? buffer(source.height, source.width) : buffer(source.width, source.height);
  const context = output.getContext('2d');
  if (rotate) { context.translate(output.width, 0); context.rotate(Math.PI / 2); }
  else { context.translate(output.width, 0); context.scale(-1, 1); }
  context.drawImage(source, 0, 0);
  commit({ bitmap: output }, rotate ? 'Rotated image 90°' : 'Flipped image horizontally');
}
function zoom(factor) {
  state.zoom = clamp(state.zoom * factor, .35, 4);
  fit();
}

const cursorRing = document.createElement('div');
cursorRing.className = 'brush-ring';
cursorRing.hidden = true;
stage.append(cursorRing);
const fillBox = document.createElement('div');
fillBox.className = 'fill-selection';
fillBox.hidden = true;
fillBox.setAttribute('aria-hidden', 'true');
artboard.append(fillBox);

function clearFillSelection() {
  state.fillSelecting = false;
  state.fillDrag = null;
  fillBox.hidden = true;
}
function fillRegion() {
  const { start, end } = state.fillDrag;
  return { x: Math.floor(Math.min(start.x, end.x)), y: Math.floor(Math.min(start.y, end.y)),
    w: Math.ceil(Math.abs(start.x - end.x)), h: Math.ceil(Math.abs(start.y - end.y)) };
}
function drawFillSelection() {
  if (!state.fillDrag) { fillBox.hidden = true; return; }
  const [width, height] = dimensions();
  const { x, y, w, h } = fillRegion();
  Object.assign(fillBox.style, { left: 100 * x / width + '%', top: 100 * y / height + '%',
    width: 100 * w / width + '%', height: 100 * h / height + '%' });
  fillBox.hidden = false;
}
function brushPoint(event) {
  const position = canvas.getBoundingClientRect();
  const [w, h] = dimensions();
  return { x: clamp((event.clientX - position.left) / position.width * w, 0, w - 1),
    y: clamp((event.clientY - position.top) / position.height * h, 0, h - 1) };
}
function brushRadius() {
  return Math.min(...dimensions()) * state.brushSize / 1700;
}
function canPaint() {
  return !state.busy && canEditPhoto() && !state.compare && state.tab === 'inspect' &&
    ['reshape', 'fill', 'outfit'].includes(state.tool) && state.active.image;
}
canvas.addEventListener('pointerdown', event => {
  if (!canPaint() || event.button !== 0 || state.stroke) return;
  const point = brushPoint(event);
  if (state.fillSelecting) {
    if (state.fillDrag) return;
    event.preventDefault();
    canvas.setPointerCapture(event.pointerId);
    state.fillDrag = { id: event.pointerId, start: point, end: point };
    drawFillSelection();
    return;
  }
  if (state.tool === 'fill' && (event.altKey || state.picking)) {
    state.cloneAnchor = point;
    state.picking = false;
    toast('Fill source set. Paint over the target area.');
    return;
  }
  event.preventDefault();
  canvas.setPointerCapture(event.pointerId);
  const source = current().bitmap || state.active.image;
  state.working = copyBitmap(source);
  const radius = brushRadius();
  const anchor = state.cloneAnchor;
  const offset = anchor ? { x: anchor.x - point.x, y: anchor.y - point.y } :
    { x: point.x > source.width / 2 ? -radius * 1.8 : radius * 1.8, y: 0 };
  state.stroke = { id: event.pointerId, mode: state.tool, last: point, radius, offset, dirty: false,
    source: state.tool === 'reshape' ? state.working : copyBitmap(source) };
  if (state.tool !== 'reshape') {
    paint(state.working, state.stroke.source, state.tool, point, { x: 0, y: 0 }, radius, state.brushStrength, state.color, offset);
    state.stroke.dirty = true;
    paintPreview();
  }
});
canvas.addEventListener('pointermove', event => {
  if (!canPaint()) { cursorRing.hidden = true; return; }
  if (state.fillSelecting) {
    if (state.fillDrag?.id === event.pointerId) {
      state.fillDrag.end = brushPoint(event);
      drawFillSelection();
    }
    return;
  }
  const box = stage.getBoundingClientRect();
  const size = brushRadius() * 2 * canvas.getBoundingClientRect().width / dimensions()[0];
  Object.assign(cursorRing.style, { left: (event.clientX - box.left) + 'px', top: (event.clientY - box.top) + 'px',
    width: size + 'px', height: size + 'px' });
  cursorRing.hidden = event.pointerType === 'touch';
  const stroke = state.stroke;
  if (!stroke || stroke.id !== event.pointerId) return;
  const point = brushPoint(event);
  const dx = point.x - stroke.last.x;
  const dy = point.y - stroke.last.y;
  const distance = Math.hypot(dx, dy);
  if (distance < .8) return;
  const steps = clamp(Math.ceil(distance / Math.max(2, stroke.radius * .33)), 1, 24);
  for (let step = 1; step <= steps; step++) {
    const p = { x: stroke.last.x + dx * step / steps, y: stroke.last.y + dy * step / steps };
    paint(state.working, stroke.source, stroke.mode, p, { x: dx / steps, y: dy / steps }, stroke.radius,
      state.brushStrength, state.color, stroke.offset);
  }
  stroke.last = point;
  stroke.dirty = true;
  paintPreview();
});
function finishStroke(event, cancelled) {
  if (state.fillDrag?.id === event.pointerId) {
    if (!cancelled) state.fillDrag.end = brushPoint(event);
    const region = fillRegion();
    state.fillDrag = null;
    if (cancelled || region.w < 10 || region.h < 10) {
      drawFillSelection();
      if (!cancelled) toast('Drag a larger rectangle to select an area.');
      return;
    }
    state.fillSelecting = false;
    renderInspector();
    openGenerator('fill', '', { region });
    return;
  }
  const stroke = state.stroke;
  if (!stroke || stroke.id !== event.pointerId) return;
  const bitmap = state.working;
  state.stroke = null;
  state.working = null;
  if (cancelled || !stroke.dirty) { paintPreview(); return; }
  const label = { reshape: 'Reshaped photo detail', outfit: 'Recolored fabric', fill: 'Filled brush area' }[stroke.mode];
  commit({ bitmap }, label);
}
canvas.addEventListener('pointerup', event => finishStroke(event, false));
canvas.addEventListener('pointercancel', event => finishStroke(event, true));
canvas.addEventListener('lostpointercapture', event => finishStroke(event, true));
canvas.addEventListener('pointerleave', () => { cursorRing.hidden = true; });

document.querySelectorAll('[data-icon]').forEach(node => { node.innerHTML = icon(node.dataset.icon); });
new ResizeObserver(fit).observe(stage);
$('tool-rail').addEventListener('click', event => {
  const button = event.target.closest('[data-tool]');
  if (button) setTool(button.dataset.tool);
});
for (const tab of ['inspect', 'history']) {
  $('tab-' + tab).addEventListener('click', () => {
    clearFillSelection();
    state.tab = tab;
    renderTools();
    renderInspector();
  });
}
$('inspector-content').addEventListener('click', event => {
  const button = event.target.closest('[data-action]');
  if (!button || state.busy) return;
  const [action, value] = button.dataset.action.split(':');
  switch (action) {
    case 'rescan': scan(true); break;
    case 'copy': navigator.clipboard.writeText(value).then(() => toast('Copied ' + value), () => toast('Color value: ' + value)); break;
    case 'prompt': {
      const prompt = value === 'warm' ? 'Warm the tones' : 'Enhance fine texture';
      $('prompt').value = prompt;
      if (applyLocal(prompt)) $('prompt').value = '';
      break;
    }
    case 'tool': setTool(value); break;
    case 'history': selectStep(Number(value)); break;
    case 'reset-grade': commit({ grade: baseGrade() }, 'Reset adjustments'); break;
    case 'import': importDialog(null, true); break;
    case 'capture': void captureFrame(); break;
    case 'rotate': transform(true); break;
    case 'flip': transform(false); break;
    case 'cancel-selection': clearFillSelection(); renderInspector(); break;
    case 'pick-source': clearFillSelection(); renderInspector(); state.picking = true; toast('Click the area you want to sample.'); break;
    case 'generate': {
      if (value === 'fill' && (state.configured || state.localInpainting) && canEditPhoto()) {
        state.compare = false;
        state.fillSelecting = true;
        cursorRing.hidden = true;
        renderCanvas();
        renderInspector();
      } else if (value === 'expand') {
        const form = new FormData($('expand-form'));
        openGenerator(value, '', { percent: Number($('expand-size').value), sides: form.get('sides') });
      } else {
        openGenerator(value);
      }
      break;
    }
  }
});
$('inspector-content').addEventListener('input', event => {
  const input = event.target;
  if (input.id === 'fabric-color') state.color = input.value;
  if (input.type !== 'range') return;
  const value = Number(input.value);
  const output = $(input.id + '-value');
  if (output) output.value = value;
  if (input.id === 'brush-size') state.brushSize = value;
  if (input.id === 'brush-strength') state.brushStrength = value;
  if (!state.busy && Object.hasOwn(baseGrade(), input.id)) {
    state.compare = false;
    state.previewGrade = { ...current().grade, [input.id]: value };
    renderCanvas();
  }
});
$('inspector-content').addEventListener('change', event => {
  const input = event.target;
  if (!state.busy && input.type === 'range' && Object.hasOwn(baseGrade(), input.id)) {
    const grade = { ...current().grade, [input.id]: Number(input.value) };
    commit({ grade }, 'Adjusted ' + input.id);
    $(input.id)?.focus();
  }
});
$('inspector-content').addEventListener('submit', event => {
  event.preventDefault();
  if (state.busy) return;
  const fields = new FormData(event.target);
  if (event.target.id === 'expand-form') {
    performExpansion(Number($('expand-size').value), fields.get('mode'), fields.get('color'), fields.get('sides'));
  }
  if (event.target.id === 'trim-form') {
    const start = Number(fields.get('start')), end = Number(fields.get('end'));
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end > video.duration || end - start < .1) {
      toast('Choose a trim range of at least 0.1 seconds within the clip.');
      return;
    }
    commit({ trim: { start, end } }, 'Trimmed video · ' + formatTime(start) + '–' + formatTime(end));
    enforceTrim();
  }
});
$('prompt-form').addEventListener('submit', event => {
  event.preventDefault();
  const input = $('prompt');
  const value = input.value.trim();
  if (!value) { input.focus(); return; }
  if (state.busy) return;
  if (applyLocal(value)) input.value = '';
  else openGenerator('image', value);
});
$('project-title').addEventListener('click', () => {
  modal('Rename project', '<form id="rename-form"><div class="dialog-fields"><label>Project name<input class="text-field" name="title" required maxlength="70" value="' +
    escapeHTML(state.title) + '"></label></div><div class="dialog-actions"><button class="secondary" data-close type="button">Cancel</button>' +
    '<button class="primary" type="submit">Save name</button></div></form>');
  $('rename-form').addEventListener('submit', event => {
    event.preventDefault();
    const title = String(new FormData(event.target).get('title')).trim();
    if (!title) return;
    state.title = title;
    renderTitle();
    persistSoon();
    dialog.close();
  });
});
$('compare').addEventListener('click', () => {
  if (state.busy) return;
  clearFillSelection();
  state.compare = !state.compare;
  if (!canEditPhoto()) enforceTrim();
  renderCanvas();
  scan();
  if (state.tool === 'inspect') renderInspector();
});
$('fit').addEventListener('click', () => { state.zoom = 1; fit(); status('Fit to canvas'); });
$('zoom-out').addEventListener('click', () => zoom(.8));
$('zoom-in').addEventListener('click', () => zoom(1.25));
$('zoom-reset').addEventListener('click', () => { state.zoom = 1; fit(); });
$('upload').addEventListener('click', () => importDialog());
$('export').addEventListener('click', exportDialog);
$('undo').addEventListener('click', () => selectStep(state.active.index - 1));
$('redo').addEventListener('click', () => selectStep(state.active.index + 1));
$('help').addEventListener('click', () => modal('Studio help',
  '<ul class="muted"><li>Import media and use Scan to review its color and exposure.</li>' +
  '<li>Use Adjust for color and texture. Drag across the image with Reshape, Fill, or Outfit.</li>' +
  '<li>Try “warm the tones,” “soften texture,” or “expand 20% horizontally” in the prompt editor.</li>' +
  '<li>Video tools let you trim a clip or capture a photo from the current frame.</li>' +
  '<li>Use Compare to view the source and History to move between edits. Ctrl or Cmd + Z undoes the last edit.</li></ul>' +
  '<div class="dialog-actions"><button class="primary" data-close>Back to editor</button></div>'));
$('file-input').addEventListener('change', event => {
  const files = [...event.target.files];
  event.target.value = '';
  if (files.length) void importFiles(files);
});
$('media-list').addEventListener('click', event => {
  if (event.target.closest('#add-media')) importDialog();
  const button = event.target.closest('[data-asset]');
  const asset = state.assets.find(item => item.id === button?.dataset.asset);
  if (asset && asset !== state.active) void selectAsset(asset);
});
dialog.addEventListener('close', clearFillSelection);
dialog.addEventListener('click', event => {
  if (event.target.closest('[data-close]') || event.target === dialog) dialog.close();
});
document.addEventListener('keydown', event => {
  if (!dialog.open && event.key === 'Escape' && state.fillSelecting) {
    clearFillSelection();
    renderInspector();
    return;
  }
  if (dialog.open || event.target.closest('input, textarea, select') || !(event.ctrlKey || event.metaKey)) return;
  if (!['z', 'y'].includes(event.key.toLowerCase())) return;
  event.preventDefault();
  selectStep(state.active.index + (event.shiftKey || event.key.toLowerCase() === 'y' ? 1 : -1));
});
for (const eventName of ['dragenter', 'dragover']) {
  stage.addEventListener(eventName, event => {
    if (!event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    stage.classList.add('is-dragging');
  });
}
stage.addEventListener('dragleave', event => { if (!stage.contains(event.relatedTarget)) stage.classList.remove('is-dragging'); });
stage.addEventListener('drop', event => {
  event.preventDefault();
  stage.classList.remove('is-dragging');
  const files = [...event.dataTransfer.files];
  if (files.length) importDialog(files);
});
$('playback').addEventListener('click', () => {
  if (video.paused) { enforceTrim(); void video.play().catch(() => toast('Video playback could not start.')); }
  else video.pause();
});
$('seek').addEventListener('input', event => { video.currentTime = Number(event.target.value); });
video.addEventListener('loadeddata', () => {
  if (canEditPhoto()) return;
  enforceTrim();
  renderCanvas();
  scan();
  renderInspector();
});
video.addEventListener('play', () => { cancelAnimationFrame(videoFrame); tickVideo(); });
video.addEventListener('pause', updateTransport);
video.addEventListener('ended', updateTransport);
video.addEventListener('seeked', () => {
  if (canEditPhoto()) return;
  paintPreview();
  updateTransport();
});
video.addEventListener('error', () => { if (!canEditPhoto()) toast('This clip could not be decoded.'); });

fetch('/api/config').then(response => response.json()).then(config => {
  state.configured = config.generativeEdits;
  state.localInpainting = config.localInpainting;
  if (state.configured) $('privacy').textContent = 'Local editing · AI sharing by request';
  else if (state.localInpainting) $('privacy').textContent = 'AI edits run in this workspace';
}).catch(() => {});
renderTools();
renderLibrary();
renderInspector();
await restore();
renderTitle();
await selectAsset(state.active);
