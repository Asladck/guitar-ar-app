// How well do real finger movements become strikes? `npm run build && npm run test:hands`.
// A photo of a real hand with the index finger raised (Google's MediaPipe test picture) is cut
// out and swung across the strings with motion blur; every frame goes through the real MediaPipe
// hand tracking and the app's strike detection. Time is simulated, so the computer's speed
// doesn't matter. The photo is real, the movement is made up: it isn't a substitute for a person.
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { launch, serve } from './browser.mjs';

const PHOTO = 'https://storage.googleapis.com/mediapipe-assets/pointing_up.jpg';
await mkdir('test-results', { recursive: true });
const file = 'test-results/pointing_up.jpg';
if (!(await stat(file).catch(() => null))) {
  const r = await fetch(PHOTO);
  if (!r.ok) throw new Error(`${PHOTO}: HTTP ${r.status}`);
  await writeFile(file, Buffer.from(await r.arrayBuffer()));
}
const photo = 'data:image/jpeg;base64,' + (await readFile(file)).toString('base64');

// amp: px of finger travel either side of the strings; rate: strokes a second; hand: px, wrist to fingertip.
const base = { source: 'selfie', amp: 110, rate: 3, fps: 30, hand: 190, shutter: 1 / 60, seconds: 4 };
const cases = [
  { name: 'обычный бой, 30 fps', ...base },
  { name: 'обычный бой, задняя камера', ...base, source: 'rear' },
  { name: 'обычный бой, 15 fps', ...base, fps: 15 },
  { name: 'быстрый бой, 30 fps', ...base, rate: 6 },
  { name: 'быстрый бой, 15 fps', ...base, rate: 6, fps: 15 },
  { name: 'короткие взмахи', ...base, amp: 45 },
  { name: 'медленные взмахи', ...base, rate: 1 },
  { name: 'широкие взмахи', ...base, amp: 220 },
  { name: 'короткий верх: вверх только до толстой струны', ...base, top: 0.12 },
  { name: 'рука далеко (мелкая)', ...base, hand: 110 },
  { name: 'тёмная комната (выдержка 1/30)', ...base, shutter: 1 / 30 },
  { name: 'палец неподвижно на струнах', ...base, still: true },
  { name: 'палец дрожит на струнах', ...base, still: true, shake: 8 },
  { name: 'палец ведут вдоль струн', ...base, along: true },
].filter((c) => !process.env.ONLY || c.name.includes(process.env.ONLY));

const server = await serve(4174);
const browser = await launch();
let failed = 0;
async function run(list) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  await page.goto(server.url + '?mode=selfie&center=1&delegate=cpu');
  await page.waitForFunction(() => window.guitarAR.state().tracker === 'ready', null, { timeout: 60000 });
  await page.evaluate(async (src) => {
    window.guitarAR.setMode('free');
    const img = new Image();
    img.src = src;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = img.width;
    c.height = img.height;
    const g = c.getContext('2d');
    g.drawImage(img, 0, 0);
    const d = g.getImageData(0, 0, c.width, c.height);
    for (let i = 0; i < d.data.length; i += 4) {
      // Skin is clearly redder than the grey wall.
      const red = d.data[i] - d.data[i + 2];
      d.data[i + 3] = Math.max(0, Math.min(255, (red - 28) * 14));
    }
    g.putImageData(d, 0, 0);
    window.hand = c;
    window.clock = performance.now() / 1000 + 1;
  }, photo);
  const out = [];
  for (const k of list) {
    const r = await page.evaluate(async (k) => {
      const api = window.guitarAR;
      if (api.state().source !== k.source) await api.start(k.source);
      const W = 1280, H = 720;
      const canvas = document.createElement('canvas');
      canvas.width = W / 2; // the hand model shrinks the picture to 224 px anyway
      canvas.height = H / 2;
      const g = canvas.getContext('2d', { willReadFrequently: true });
      g.scale(0.5, 0.5);
      const mirror = k.source === 'selfie';
      const tipX = 170, tipY = 66; // the fingertip in the photo
      const s = k.hand / 230;
      const at = (t) => {
        const phase = Math.PI * k.rate * t;
        let px = k.shake ? k.shake * Math.sin(2 * Math.PI * 5 * t) : k.still || k.along ? 0 : k.amp * Math.cos(phase);
        if (k.top && px > 0) px *= k.top; // a short stroke: up only to the low E, down from there
        const c = api.toScreen(k.along ? -0.2 + 0.1 * Math.cos(phase) : -0.17, 0);
        const n = api.toScreen(k.along ? -0.2 + 0.1 * Math.cos(phase) : -0.17, 0.1);
        const l = Math.hypot(n.x - c.x, n.y - c.y);
        return { x: c.x + ((n.x - c.x) / l) * px, y: c.y + ((n.y - c.y) / l) * px, turn: (px / 400) };
      };
      const hand = (t) => {
        const p = at(t);
        g.save();
        // The camera sees the unmirrored picture; the hand comes from the player's right.
        g.translate(mirror ? W - p.x : p.x, p.y);
        g.rotate(1.9 - p.turn);
        g.scale(s, s);
        g.drawImage(window.hand, -tipX, -tipY);
        g.restore();
      };
      const layer = document.createElement('canvas');
      layer.width = W / 2;
      layer.height = H / 2;
      const sum = layer.getContext('2d', { willReadFrequently: true });
      const res = { found: 0, frames: 0, err: [], strikes: [], shot: null };
      api.feedFrame(canvas, (window.clock += 1)); // puts the guitar in place for this camera
      const start = (window.clock += 1);
      const began = performance.now();
      const N = Math.round(k.seconds * k.fps);
      for (let i = 0; i < N; i++) {
        const t = i / k.fps;
        // The room, then the hand smeared over the shutter time.
        const room = () => {
          const grad = g.createLinearGradient(0, 0, W, H);
          grad.addColorStop(0, '#8f979c');
          grad.addColorStop(1, '#4c5358');
          g.globalAlpha = 1;
          g.fillStyle = grad;
          g.fillRect(0, 0, W, H);
        };
        for (let b = 0; b < 6; b++) {
          room();
          hand(t + (k.shutter * b) / 6);
          sum.globalAlpha = 1 / (b + 1);
          sum.drawImage(canvas, 0, 0);
        }
        sum.globalAlpha = 1;
        const r = api.feedFrame(layer, start + t);
        res.frames++;
        (res.trace ||= []).push(`${t.toFixed(2)} h${r.hands} ${r.local ? r.local.u.toFixed(2) + ',' + r.local.v.toFixed(2) : '-'} ${r.struck || ''}`);
        if (r.tip) {
          res.found++;
          const p = at(t + k.shutter / 2);
          res.err.push(Math.hypot(r.tip.x - p.x, r.tip.y - p.y));
        }
        if (r.struck) res.strikes.push({ t, dir: r.struck });
        if (i === 4) res.shot = layer.toDataURL('image/jpeg', 0.8);
      }
      window.clock = start + k.seconds;
      api.stop();
      res.ms = (performance.now() - began) / N;
      return res;
    }, k);
    // Strokes that really happened: the finger is on the strings at (n + 0.5) / rate, down first.
    const real = [];
    if (!k.still && !k.along) for (let n = 0; (n + 1) / k.rate <= k.seconds + 1e-6; n++) real.push({ t: (n + 0.5) / k.rate, dir: n % 2 ? 'U' : 'D' });
    const left = [...r.strikes];
    let caught = 0;
    const late = [];
    for (const s of real) {
      const i = left.findIndex((x) => x.dir === s.dir && x.t > s.t - 0.06 && x.t < s.t + 0.6 / k.rate + 0.03);
      if (i >= 0) {
        late.push(left[i].t - s.t);
        left.splice(i, 1);
        caught++;
      }
    }
    r.err.sort((a, b) => a - b);
    if (process.env.TRACE) console.log(k.name + '\n' + r.trace.slice(0, Math.round(k.fps * 1.4)).join('\n'));
    if (process.env.TIMING) console.log(k.name, `${r.ms.toFixed(0)} ms/frame`);
    out.push({ name: k.name, real: real.length, caught, extra: left.length, found: r.found / r.frames,
      err: r.err[Math.floor(r.err.length / 2)] ?? NaN, late: late.length ? late.reduce((a, b) => a + b, 0) / late.length : null });
    await writeFile(`test-results/hand-${cases.indexOf(k)}.jpg`, Buffer.from(r.shot.split(',')[1], 'base64'));
  }
  await page.close();
  return out;
}
try {
  const half = Math.ceil(cases.length / 2);
  const results = (await Promise.all([run(cases.slice(0, half)), run(cases.slice(half))])).flat();
  for (const r of results) {
    const ok = r.caught >= r.real * 0.9 && r.extra <= r.real * 0.1;
    if (!ok) failed++;
    console.log(`${ok ? '✓' : '✗'} ${r.name}: поймано ${r.caught}/${r.real}, лишних ${r.extra}; рука видна в ${Math.round(r.found * 100)}% кадров, ошибка кончика ${r.err.toFixed(0)} px${r.late === null ? '' : `, распознан через ${(r.late * 1000).toFixed(0)} мс после струн`}`);
  }
} finally {
  await browser.close();
  server.close();
}
process.exit(failed ? 1 : 0);
