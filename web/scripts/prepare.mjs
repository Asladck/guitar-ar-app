// Gets the files the browser needs that don't live in git: the MediaPipe WASM runtime (copied
// from node_modules) and the two tracking models (downloaded once from Google's model storage).
// Runs before `npm run dev` and `npm run build`, so Vercel does it on every deploy.
import { cp, mkdir, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const wasmFrom = join(root, 'node_modules/@mediapipe/tasks-vision/wasm');
const wasmTo = join(root, 'public/mediapipe/wasm');
const models = {
  'hand_landmarker.task':
    'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task',
  'pose_landmarker_lite.task':
    'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task',
};

await mkdir(wasmTo, { recursive: true });
await cp(wasmFrom, wasmTo, { recursive: true, filter: (p) => !p.includes('mask_tracker') });

const modelDir = join(root, 'public/mediapipe/models');
await mkdir(modelDir, { recursive: true });
for (const [name, url] of Object.entries(models)) {
  const file = join(modelDir, name);
  const have = await stat(file).then((s) => s.size > 100000, () => false);
  if (have) continue;
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  await writeFile(file, Buffer.from(await response.arrayBuffer()));
  console.log(`downloaded ${name}`);
}
console.log('mediapipe files ready');
