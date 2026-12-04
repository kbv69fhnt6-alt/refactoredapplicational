import { buffer } from './editor.js';

const providerSizes = [[1024, 1024], [1536, 1024], [1024, 1536]];

export function prepareGenerativeEdit(image, mode, options) {
  if (mode !== 'fill' && mode !== 'expand') {
    const scale = Math.min(1, 1800 / Math.max(image.width, image.height));
    if (scale === 1) return { source: image };
    const source = buffer(Math.round(image.width * scale), Math.round(image.height * scale));
    source.getContext('2d').drawImage(image, 0, 0, source.width, source.height);
    return { source };
  }

  const margin = mode === 'expand' ? Math.round(Math.min(image.width, image.height) * options.percent / 100) : 0;
  const left = options.sides === 'vertical' ? 0 : margin;
  const top = options.sides === 'horizontal' ? 0 : margin;
  const width = image.width + left * 2;
  const height = image.height + top * 2;
  if (Math.max(width, height) > 12000 || width * height > 45_000_000) {
    throw new Error('The result would exceed the canvas limit. Use a smaller image or margin.');
  }
  const [providerWidth, providerHeight] = providerSizes.reduce((best, candidate) =>
    aspectDifference(candidate, width / height) < aspectDifference(best, width / height) ? candidate : best);
  const scale = Math.min(providerWidth / width, providerHeight / height);
  const frame = {
    width: Math.round(width * scale), height: Math.round(height * scale),
    x: Math.round((providerWidth - width * scale) / 2), y: Math.round((providerHeight - height * scale) / 2)
  };
  const scaleX = frame.width / width;
  const scaleY = frame.height / height;
  const original = {
    x: frame.x + left * scaleX, y: frame.y + top * scaleY,
    w: image.width * scaleX, h: image.height * scaleY
  };
  const source = buffer(providerWidth, providerHeight);
  const context = source.getContext('2d');
  context.drawImage(image, original.x, original.y, original.w, original.h);

  const mask = buffer(providerWidth, providerHeight);
  const maskContext = mask.getContext('2d');
  maskContext.fillStyle = '#fff';
  if (mode === 'expand') {
    maskContext.fillRect(Math.floor(original.x), Math.floor(original.y), Math.ceil(original.w), Math.ceil(original.h));
  } else {
    const { x, y, w, h } = options.region;
    maskContext.fillRect(0, 0, providerWidth, providerHeight);
    maskContext.clearRect(original.x + x * scaleX, original.y + y * scaleY, w * scaleX, h * scaleY);
  }
  return { source, mask, size: providerWidth + 'x' + providerHeight, frame, width, height, left, top, region: options.region };
}

function aspectDifference([width, height], ratio) {
  return Math.abs(Math.log(width / height / ratio));
}

export function finishGenerativeEdit(original, edited, request) {
  if (!request.frame) {
    const image = buffer(edited.naturalWidth, edited.naturalHeight);
    image.getContext('2d').drawImage(edited, 0, 0);
    return image;
  }
  const { width, height, frame, region, left, top, source } = request;
  const output = buffer(width, height);
  const context = output.getContext('2d');
  const responseScaleX = edited.naturalWidth / source.width;
  const responseScaleY = edited.naturalHeight / source.height;
  if (!region) {
    context.drawImage(edited, frame.x * responseScaleX, frame.y * responseScaleY,
      frame.width * responseScaleX, frame.height * responseScaleY, 0, 0, width, height);
    context.clearRect(left, top, original.width, original.height);
    context.drawImage(original, left, top);
    return output;
  }

  const { x, y, w, h } = region;
  const scaleX = frame.width / width;
  const scaleY = frame.height / height;
  const patch = buffer(w, h);
  const patchContext = patch.getContext('2d');
  patchContext.drawImage(edited,
    (frame.x + x * scaleX) * responseScaleX, (frame.y + y * scaleY) * responseScaleY,
    w * scaleX * responseScaleX, h * scaleY * responseScaleY, 0, 0, w, h);
  softenBoundary(patchContext, w, h);
  context.drawImage(original, 0, 0);
  context.drawImage(patch, x, y);
  return output;
}

function softenBoundary(context, width, height) {
  const feather = Math.min(12, Math.min(width, height) * .08);
  context.globalCompositeOperation = 'destination-in';
  for (const [x, y] of [[width, 0], [0, height]]) {
    const edge = feather / (x || y);
    const gradient = context.createLinearGradient(0, 0, x, y);
    gradient.addColorStop(0, 'transparent');
    gradient.addColorStop(edge, '#000');
    gradient.addColorStop(1 - edge, '#000');
    gradient.addColorStop(1, 'transparent');
    context.fillStyle = gradient;
    context.fillRect(0, 0, width, height);
  }
}
