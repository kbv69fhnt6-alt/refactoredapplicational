export const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
export const baseGrade = () => ({ exposure: 0, contrast: 0, saturation: 0, warmth: 0, texture: 0 });
export function buffer(width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}
export function loadImage(url) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('This image could not be opened.'));
    image.src = url;
  });
}
export function toBlob(canvas, mime = 'image/png', quality) {
  return new Promise((resolve, reject) => canvas.toBlob(
    blob => blob ? resolve(blob) : reject(new Error('The selected format could not be exported.')), mime, quality
  ));
}

export function drawGrade(canvas, source, grade) {
  const context = canvas.getContext('2d', { willReadFrequently: true });
  context.clearRect(0, 0, canvas.width, canvas.height);
  context.filter = 'brightness(' + (1 + grade.exposure / 100) + ') contrast(' + (1 + grade.contrast / 100) +
    ') saturate(' + (1 + grade.saturation / 100) + ')';
  context.drawImage(source, 0, 0, canvas.width, canvas.height);
  context.filter = 'none';
  if (!grade.warmth && !grade.texture) return;
  const w = canvas.width;
  const h = canvas.height;
  const frame = context.getImageData(0, 0, w, h);
  const pixels = frame.data;
  const original = grade.texture ? new Uint8ClampedArray(pixels) : null;
  const sharpness = grade.texture / 190;
  const warmth = grade.warmth * .55;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      if (original && x && x < w - 1 && y && y < h - 1) {
        for (let c = i; c < i + 3; c++) {
          const highFrequency = original[c] - (original[c - 4] + original[c + 4] + original[c - w * 4] + original[c + w * 4]) / 4;
          pixels[c] = original[c] + highFrequency * sharpness;
        }
      }
      pixels[i] += warmth;
      pixels[i + 1] += warmth * .15;
      pixels[i + 2] -= warmth * .8;
    }
  }
  context.putImageData(frame, 0, 0);
}

export function inspect(source) {
  const small = buffer(144, 144);
  const context = small.getContext('2d', { willReadFrequently: true });
  context.drawImage(source, 0, 0, 144, 144);
  const data = context.getImageData(0, 0, 144, 144).data;
  const bins = new Map();
  let light = 0, grain = 0, edgeCount = 0, clipped = 0, count = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < 128) continue;
    const r = data[i], g = data[i+1], b = data[i+2];
    const luma = r * .2126 + g * .7152 + b * .0722;
    light += luma;
    clipped += Number(luma > 249 || luma < 6);
    count++;
    if (i % 576 && data[i - 1] >= 128) {
      grain += Math.abs(luma - (data[i-4] * .2126 + data[i-3] * .7152 + data[i-2] * .0722));
      edgeCount++;
    }
    const id = (r >> 5) * 64 + (g >> 5) * 8 + (b >> 5);
    const bin = bins.get(id) || [0, 0, 0, 0];
    bin[0]++; bin[1] += r; bin[2] += g; bin[3] += b;
    bins.set(id, bin);
  }
  const palette = [...bins.values()].sort((a, b) => b[0] - a[0]).slice(0, 5).map(([n, ...rgb]) =>
    '#' + rgb.map(value => Math.round(value / n).toString(16).padStart(2, '0')).join(''));
  const brightness = Math.round(100 * light / (255 * (count || 1)));
  return {
    palette,
    brightness: brightness + '%',
    exposure: count ? (brightness < 34 ? 'Low key' : brightness > 70 ? 'High key' : 'Balanced') : 'Transparent',
    detail: !count ? '—' : grain / (edgeCount || 1) > 15 ? 'High' : grain / (edgeCount || 1) > 5 ? 'Moderate' : 'Soft',
    clipped: Math.round(100 * clipped / (count || 1)) + '%'
  };
}

export function extend(source, border, mode, color, sides = 'all') {
  const w = source.width;
  const h = source.height;
  const n = Math.round(Math.min(w, h) * border / 100);
  const x = sides === 'vertical' ? 0 : n;
  const y = sides === 'horizontal' ? 0 : n;
  const output = buffer(w + 2 * x, h + 2 * y);
  const context = output.getContext('2d');
  if (mode === 'solid') {
    context.fillStyle = color;
    context.fillRect(0, 0, output.width, output.height);
  } else {
    const tilesX = x ? [-1, 0, 1] : [0];
    const tilesY = y ? [-1, 0, 1] : [0];
    for (const dx of tilesX) {
      for (const dy of tilesY) {
        if (!dx && !dy) continue;
        context.save();
        context.translate(x + (dx === 1 ? 2 * w : 0), y + (dy === 1 ? 2 * h : 0));
        context.scale(dx ? -1 : 1, dy ? -1 : 1);
        if (mode === 'soft') context.filter = 'blur(' + Math.max(1, Math.min(16, n / 8)) + 'px)';
        context.drawImage(source, 0, 0);
        context.restore();
      }
    }
    if (mode === 'soft') {
      context.globalCompositeOperation = 'destination-over';
      context.fillStyle = color;
      context.fillRect(0, 0, output.width, output.height);
      context.globalCompositeOperation = 'source-over';
    }
  }
  context.drawImage(source, x, y);
  return output;
}

export function paint(target, source, mode, point, movement, radius, strength, color, cloneOffset) {
  const x0 = Math.max(0, Math.floor(point.x - radius));
  const y0 = Math.max(0, Math.floor(point.y - radius));
  const w = Math.min(target.width - x0, Math.ceil(radius * 2));
  const h = Math.min(target.height - y0, Math.ceil(radius * 2));
  if (w < 1 || h < 1) return;
  const destination = target.getContext('2d', { willReadFrequently: true });
  const from = source.getContext('2d', { willReadFrequently: true });
  const output = destination.getImageData(x0, y0, w, h);
  const offset = mode === 'fill' ? cloneOffset : movement;
  const padX = Math.ceil(Math.abs(offset.x)) + 2;
  const padY = Math.ceil(Math.abs(offset.y)) + 2;
  const sx = Math.max(0, x0 - padX);
  const sy = Math.max(0, y0 - padY);
  const sample = from.getImageData(sx, sy,
    Math.min(source.width, x0 + w + padX) - sx,
    Math.min(source.height, y0 + h + padY) - sy);
  const tint = [1, 3, 5].map(i => parseInt(color.slice(i, i + 2), 16));
  const tintLuma = tint[0] * .2126 + tint[1] * .7152 + tint[2] * .0722;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const distance = Math.hypot(x0 + x - point.x, y0 + y - point.y) / radius;
      if (distance >= 1) continue;
      const falloff = (1 - distance * distance) ** 2;
      const i = (y * w + x) * 4;
      const power = falloff * strength / 100;
      const dir = mode === 'reshape' ? -power : 1;
      const u = clamp(x0 + x - sx + offset.x * dir, 0, sample.width - 1);
      const v = clamp(y0 + y - sy + offset.y * dir, 0, sample.height - 1);
      const left = Math.floor(u), top = Math.floor(v);
      const right = Math.min(left + 1, sample.width - 1), bottom = Math.min(top + 1, sample.height - 1);
      const du = u - left, dv = v - top;
      const originalIdx = ((y0 + y - sy) * sample.width + x0 + x - sx) * 4;
      const light = sample.data[originalIdx] * .2126 + sample.data[originalIdx + 1] * .7152 + sample.data[originalIdx + 2] * .0722;
      for (let c = 0; c < 4; c++) {
        if (mode === 'outfit') {
          if (c < 3) output.data[i + c] = sample.data[originalIdx + c] * (1 - power) + clamp(tint[c] + (light - tintLuma) * .77, 0, 255) * power;
          continue;
        }
        const upper = sample.data[(top * sample.width + left) * 4 + c] * (1 - du) + sample.data[(top * sample.width + right) * 4 + c] * du;
        const lower = sample.data[(bottom * sample.width + left) * 4 + c] * (1 - du) + sample.data[(bottom * sample.width + right) * 4 + c] * du;
        const value = upper * (1 - dv) + lower * dv;
        output.data[i + c] = mode === 'reshape' ? value : value * power + sample.data[originalIdx + c] * (1 - power);
      }
    }
  }
  destination.putImageData(output, x0, y0);
}

export function localPrompt(prompt) {
  const input = prompt.toLowerCase();
  const grade = {};
  if (/\b(warm|warmer|golden|warmth)\b/.test(input)) grade.warmth = 20;
  if (/\b(cool|cooler|cold)\b/.test(input)) grade.warmth = -20;
  if (/\b(brighten|lighter|brighter)\b/.test(input)) grade.exposure = 14;
  if (/\b(darken|darker|moody)\b/.test(input)) grade.exposure = -13;
  if (/\b(contrast|contrasty)\b/.test(input)) grade.contrast = /(?:low|less|lower|reduce)(?:\s+the)?\s+contrast/.test(input) ? -18 : 18;
  if (/\b(vivid|saturate|more saturation)\b/.test(input)) grade.saturation = 26;
  if (/\b(muted|desaturate|less saturation)\b/.test(input)) grade.saturation = -28;
  if (/\b(monochrome|grayscale|black and white)\b/.test(input)) grade.saturation = -100;
  if (/\b(sharpen|detail|texture|crisper)\b/.test(input)) grade.texture = 42;
  if (/\b(smooth|smoothen|soften)\b/.test(input)) grade.texture = -32;
  const expand = /\b(expand|outpaint|extend|widen)\b/.test(input);
  const structural = /\b(replace|remove|change|add|swap|transform|turn|pose|outfit|clothing|dress|person|background|generative|fill)\b/.test(input);
  return { grade, expand, axes: /\b(widen|horizontal)\b/.test(input) ? 'horizontal' : /\b(vertical|taller)\b/.test(input) ? 'vertical' : 'all',
    percent: clamp(Number(input.match(/(\d+)\s*%/)?.[1] || 15), 5, 50), structural };
}

export function openLibrary() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('formroom-library', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('project');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
export function libraryAction(database, mode, callback) {
  if (!database) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction('project', mode);
    const request = callback(transaction.objectStore('project'));
    transaction.oncomplete = () => resolve(request.result);
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
  });
}

export async function renderVideo(sourceUrl, state, progress) {
  if (!window.MediaRecorder || !HTMLCanvasElement.prototype.captureStream) throw new Error('Video rendering requires a browser with MediaRecorder support.');
  const source = document.createElement('video');
  source.src = sourceUrl;
  source.preload = 'auto';
  let stream, recorder, frameId;
  const chunks = [];
  try {
    await new Promise((resolve, reject) => {
      source.onloadeddata = resolve;
      source.onerror = () => reject(new Error('The video could not be decoded.'));
    });
    const start = state.trim?.start || 0;
    const end = state.trim?.end || source.duration;
    if (start > 0) {
      await new Promise((resolve, reject) => {
        source.onseeked = resolve;
        source.onerror = () => reject(new Error('The video could not seek to the trim point.'));
        source.currentTime = start;
      });
    }
    const scale = Math.min(1, 1920 / Math.max(source.videoWidth, source.videoHeight));
    const output = buffer(Math.round(source.videoWidth * scale), Math.round(source.videoHeight * scale));
    drawGrade(output, source, state.grade);
    stream = output.captureStream(30);
    const capture = source.captureStream || source.mozCaptureStream;
    if (!capture) throw new Error('This browser cannot preserve audio during video export. Try Chrome or export the original file.');
    for (const track of capture.call(source).getAudioTracks()) stream.addTrack(track);
    const mime = ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'].find(type => MediaRecorder.isTypeSupported(type));
    if (!mime) throw new Error('This browser cannot encode WebM video.');
    recorder = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 12_000_000 });
    const finished = new Promise((resolve, reject) => {
      recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
      recorder.onstop = () => resolve(new Blob(chunks, { type: mime }));
      recorder.onerror = () => reject(new Error('The video encoder stopped unexpectedly.'));
    });
    recorder.start();
    await source.play();
    function frame() {
      if (source.ended || source.currentTime >= end) {
        source.pause();
        if (recorder.state !== 'inactive') recorder.stop();
        return;
      }
      drawGrade(output, source, state.grade);
      progress(Math.round(100 * (source.currentTime - start) / (end - start)));
      frameId = requestAnimationFrame(frame);
    }
    source.onended = () => frame();
    source.onerror = () => { source.pause(); if (recorder.state !== 'inactive') recorder.stop(); };
    frame();
    return await finished;
  } finally {
    cancelAnimationFrame(frameId);
    source.pause();
    if (recorder?.state === 'recording') recorder.stop();
    stream?.getTracks().forEach(track => track.stop());
    source.removeAttribute('src');
    source.load();
  }
}
