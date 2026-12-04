import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const python = fileURLToPath(new URL('./.formroom-ai/venv/bin/python', import.meta.url));
const model = fileURLToPath(new URL('./.formroom-ai/lama.onnx', import.meta.url));
const script = fileURLToPath(new URL('./scripts/inpaint.py', import.meta.url));

export function localInpaintingAvailable() {
  return existsSync(python) && existsSync(model);
}

export async function inpaintLocally(source, mask, mode) {
  const sourceBytes = Buffer.from(await source.arrayBuffer());
  const maskBytes = Buffer.from(await mask.arrayBuffer());
  const header = Buffer.alloc(4);
  header.writeUInt32BE(sourceBytes.length);
  return new Promise((resolve, reject) => {
    const child = execFile(python, [script, model, mode], {
      encoding: 'buffer', timeout: 60_000, maxBuffer: 16 * 1024 * 1024
    }, (error, output) => {
      if (error || !output.length) reject(new Error('Local model processing failed.'));
      else resolve(output);
    });
    child.stdin.on('error', reject);
    child.stdin.end(Buffer.concat([header, sourceBytes, maskBytes]));
  });
}
