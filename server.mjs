import http from 'node:http';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inpaintLocally, localInpaintingAvailable } from './local-ai.mjs';

const root = fileURLToPath(new URL('./public', import.meta.url)).replace(/\/$/, '');
const key = process.env.OPENAI_API_KEY?.trim();
const imageModel = process.env.OPENAI_IMAGE_MODEL || 'gpt-image-1.5';
const contentTypes = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.webp': 'image/webp', '.woff2': 'font/woff2'
};
const mime = new Set(['image/png', 'image/webp', 'image/jpeg']);
const sizes = new Set(['auto', '1024x1024', '1536x1024', '1024x1536']);
const descriptions = {
  image: 'Make the requested edit to the first image.',
  expand: 'Extend the scene into the transparent margins. Match perspective, light and texture, preserving the original center.',
  outfit: 'Replace the clothing as requested. Preserve the wearer’s identity, pose, camera and lighting. Keep the subject clothed.',
  pose: 'Change the pose as requested. Preserve the subject’s identity, outfit and the lighting.',
  fill: 'Fill only the area selected by the transparent portion of the mask. Match the surrounding scene.'
};
let generating = false;

function json(response, status, value) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(value));
}

function sendImage(response, bytes) {
  response.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' });
  response.end(bytes);
}

async function edit(request, response) {
  const origin = request.headers.origin;
  const host = (request.headers['x-forwarded-host'] || request.headers.host || '').split(',')[0].trim();
  if (origin && origin !== 'https://' + host && origin !== 'http://' + host) {
    return json(response, 403, { error: 'Open the editor directly to submit an edit.' });
  }
  const contentType = request.headers['content-type'] || '';
  const limit = 30 * 1024 * 1024;
  if (!contentType.startsWith('multipart/form-data;') || Number(request.headers['content-length']) > limit) {
    return json(response, 400, { error: 'Use the editor to submit an image under 30 MB.' });
  }
  if (generating) return json(response, 429, { error: 'An edit is already rendering. Try again once it finishes.' });
  generating = true;
  try {
    const chunks = [];
    let size = 0;
    for await (const chunk of request.iterator({ destroyOnReturn: false })) {
      size += chunk.length;
      if (size > limit) {
        request.resume();
        return json(response, 413, { error: 'The edit exceeds the 30 MB upload limit.' });
      }
      chunks.push(chunk);
    }
    let input;
    try {
      input = await new Response(Buffer.concat(chunks), { headers: { 'Content-Type': contentType } }).formData();
    } catch {
      return json(response, 400, { error: 'The edit upload could not be read.' });
    }
    const prompt = String(input.get('prompt') || '').trim();
    const local = input.get('provider') === 'local';
    const source = input.get('image');
    const reference = input.get('reference');
    const mask = input.get('mask');
    const mode = String(input.get('mode') || 'image');
    const outputSize = String(input.get('size') || 'auto');
    if (!Object.hasOwn(descriptions, mode) || !sizes.has(outputSize) || (!local && !prompt) || prompt.length > 1200 || !source?.size || !mime.has(source.type) ||
      (reference && (!reference.size || reference.size > 8 * 1024 * 1024 || !mime.has(reference.type))) ||
      (['fill', 'expand'].includes(mode) && !mask) || (mask && (!mask.size || mask.type !== 'image/png'))) {
      return json(response, 400, { error: 'Check the prompt and image formats, then try again.' });
    }

    if (local) {
      if (!['fill', 'expand'].includes(mode) || source.type !== 'image/png' || reference) {
        return json(response, 400, { error: 'Local AI supports PNG fill and expansion.' });
      }
      if (!localInpaintingAvailable()) {
        return json(response, 503, { error: 'Local AI is not installed on this server.' });
      }
      try {
        return sendImage(response, await inpaintLocally(source, mask, mode));
      } catch {
        return json(response, 502, { error: 'Local AI could not render this area. Try a smaller selection or margin.' });
      }
    }
    if (!key) return json(response, 503, { error: 'OpenAI is not configured on this server.' });

    const body = new FormData();
    body.set('model', imageModel);
    body.set('quality', 'high');
    body.set('size', outputSize);
    body.set('output_format', 'png');
    body.set('input_fidelity', 'high');
    body.set('prompt', descriptions[mode] + ' Work in a photorealistic style, preserving natural skin and fabric texture. ' +
      'Keep subjects clothed and edits non-explicit. If a second image is present, use it as the authorized visual reference. User instructions: ' + prompt);
    body.append('image[]', source);
    if (reference) body.append('image[]', reference);
    if (mask) body.set('mask', mask);

    const provider = await fetch('https://api.openai.com/v1/images/edits', {
      method: 'POST', headers: { Authorization: 'Bearer ' + key },
      body, signal: AbortSignal.timeout(280_000)
    });
    if (!provider.ok) {
      const details = await provider.json().catch(() => ({}));
      const code = details.error?.code;
      if (provider.status === 401 || provider.status === 403) {
        return json(response, 503, { error: 'The configured API project could not access the image model.' });
      }
      if (code === 'insufficient_quota' || code === 'billing_hard_limit_reached') {
        return json(response, 503, { error: 'The OpenAI project has reached its API billing or usage limit.' });
      }
      if (provider.status === 429) {
        return json(response, 429, { error: 'The image provider is busy. Wait a moment and try again.' });
      }
      if (code === 'content_policy_violation' || code === 'moderation_blocked') {
        return json(response, 422, { error: 'The image provider declined the image or prompt. Try a different edit.' });
      }
      console.warn('Image provider rejected the edit:', provider.status);
      return json(response, 502, { error: 'The image provider could not complete the edit.' });
    }
    const result = await provider.json();
    const encoded = result.data?.[0]?.b64_json;
    if (!encoded) return json(response, 502, { error: 'The image provider returned no image.' });
    sendImage(response, Buffer.from(encoded, 'base64'));
  } catch (error) {
    console.warn('Image provider request failed:', error.name);
    if (!response.headersSent) json(response, 502, { error: 'Could not reach the image provider within the allotted time.' });
  } finally {
    generating = false;
  }
}

const server = http.createServer(async (request, response) => {
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Referrer-Policy', 'same-origin');
  response.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' blob: data:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; form-action 'self'");
  try {
    const path = decodeURIComponent(new URL(request.url, 'http://local').pathname);
    if (path === '/api/config' && request.method === 'GET') {
      return json(response, 200, { generativeEdits: Boolean(key), localInpainting: localInpaintingAvailable() });
    }
    if (path === '/api/edit' && request.method === 'POST') return await edit(request, response);
    if (request.method !== 'GET' && request.method !== 'HEAD') return json(response, 405, { error: 'Method not allowed.' });
    const filename = resolve(root, '.' + (path === '/' ? '/index.html' : path));
    if (!filename.startsWith(root + sep) || !contentTypes[extname(filename)]) return json(response, 404, { error: 'Page not found.' });
    const info = await stat(filename).catch(() => null);
    if (!info?.isFile()) return json(response, 404, { error: 'Page not found.' });
    response.writeHead(200, { 'Content-Type': contentTypes[extname(filename)], 'Content-Length': info.size });
    if (request.method === 'HEAD') return response.end();
    const stream = createReadStream(filename);
    stream.on('error', () => response.destroy());
    stream.pipe(response);
  } catch {
    if (!response.headersSent) json(response, 400, { error: 'Invalid request.' });
  }
});
server.listen(Number(process.env.PORT || 3000), '0.0.0.0', () => console.log('Formroom Studio listening on port ' + server.address().port));
