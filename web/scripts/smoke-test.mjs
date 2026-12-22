// End-to-end check in a real browser (headless Chromium): `npm run build && npm test`.
// Demo: the guitar sits on the drawn guitarist, the hand's swings are detected as strikes,
// the pattern plays notes, finger gestures change the chord, no errors on the page.
// Camera: with Chromium's fake camera the tracking models load and run.
import { launch, serve } from './browser.mjs';

const server = await serve();
const browser = await launch();
let failed = 0;
const check = (ok, what, detail = '') => {
  console.log(`${ok ? '✓' : '✗'} ${what}${detail ? ' — ' + detail : ''}`);
  if (!ok) failed++;
};

try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));

  await page.goto(server.url + '?mode=demo&center=0');
  await page.evaluate(() => window.guitarAR.unlockAudio());
  await page.waitForTimeout(6000);
  let s = await page.evaluate(() => window.guitarAR.state());
  check(s.guitarVisible, 'guitar placed on the demo guitarist', JSON.stringify(s.guitarPose));
  check(s.strikes > 3, 'hand swings detected as strikes', `${s.strikes}`);
  check(s.playing, '«Авто» started from the first swing');
  check(s.strokes > 4 && s.notes > 10, 'pattern strokes played', `${s.strokes} strokes, ${s.notes} notes`);
  check(s.samplesLoaded === s.samplesTotal && s.samplesTotal > 50, 'guitar recordings loaded', `${s.samplesLoaded}/${s.samplesTotal}`);
  check(s.chordChanges >= 1, 'finger gestures changed the chord', `${s.chordChanges} changes, now ${s.chord}`);

  // The drawn guitarist's fingertip swings ±0.1 m across the strings; the palm is elsewhere.
  const tips = await page.evaluate(async () => {
    const seen = [];
    for (let i = 0; i < 40; i++) {
      const p = window.guitarAR.state().strikePoint;
      if (p) seen.push(p.v);
      await new Promise((r) => setTimeout(r, 25));
    }
    return [Math.min(...seen), Math.max(...seen)];
  });
  check(tips[0] < -0.05 && tips[0] > -0.14 && tips[1] > 0.05 && tips[1] < 0.14, 'the index fingertip is the striking point', tips.map((v) => v.toFixed(2)).join(' … ') + ' m');

  await page.evaluate(() => window.guitarAR.setMode('free'));
  const before = (await page.evaluate(() => window.guitarAR.state())).strokes;
  await page.waitForTimeout(2000);
  s = await page.evaluate(() => window.guitarAR.state());
  check(s.strokes - before >= 6, '«Сам»: every swing plays', `${s.strokes - before} strokes in 2 s`);

  await page.evaluate(() => window.guitarAR.setMode('assisted'));
  await page.waitForTimeout(2000);
  s = await page.evaluate(() => window.guitarAR.state());
  check(s.mode === 'assisted', '«С помощью» switches');

  // Where the guitar is drawn must be where strikes are looked for, mirrored (selfie) or not.
  const gaps = await page.evaluate(() => {
    const g = window.__guitarView;
    const saved = { ...g.pose };
    const out = [false, true].map((flip) => {
      g.setPose({ x: 600, y: 400, scale: 400, angle: 0.5, flip, visible: true });
      g.shown = 1;
      g.render(0);
      g.root.updateMatrixWorld(true);
      const drawn = g.root.position.clone().set(0.36, 0, 0).applyMatrix4(g.root.matrixWorld);
      const math = g.toScreen(0.36, 0);
      const back = g.toLocal(math.x, math.y);
      return Math.hypot(drawn.x + g.width / 2 - math.x, g.height / 2 - drawn.y - math.y) + Math.abs(back.u - 0.36) * 400 + Math.abs(back.v) * 400;
    });
    g.setPose(saved);
    return out;
  });
  check(gaps.every((d) => d < 2), 'strikes are looked for where the guitar is drawn (normal, mirrored)', gaps.map((d) => d.toFixed(1) + ' px').join(', '));

  const shot = await page.evaluate(() => window.guitarAR.screenshotDataURL().length);
  check(shot > 50000, 'in-app screenshot renders', `${Math.round(shot / 1024)} KB`);
  check(errors.length === 0, 'no errors on the page', errors.slice(0, 3).join(' | '));

  const cam = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const camErrors = [];
  cam.on('pageerror', (e) => camErrors.push(e.message));
  await cam.goto(server.url + '?mode=selfie');
  await cam.waitForFunction(() => ['ready', 'error'].includes(window.guitarAR.state().tracker), null, { timeout: 60000 });
  await cam.waitForTimeout(2000);
  s = await cam.evaluate(() => window.guitarAR.state());
  check(s.tracker === 'ready', 'camera mode: body and hand tracking loaded', `${s.delegate}, ${s.fps} fps`);
  check(s.guitarVisible, 'camera mode: guitar in the centre of the screen (test mode, on by default)');
  check(camErrors.length === 0, 'camera mode: no errors', camErrors.slice(0, 3).join(' | '));
} finally {
  await browser.close();
  server.close();
}
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exit(failed ? 1 : 0);
