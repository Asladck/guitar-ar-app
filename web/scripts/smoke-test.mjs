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

  await page.goto(server.url + '?mode=demo');
  await page.evaluate(() => window.guitarAR.unlockAudio());
  await page.waitForTimeout(6000);
  let s = await page.evaluate(() => window.guitarAR.state());
  check(s.guitarVisible, 'guitar placed on the demo guitarist', JSON.stringify(s.guitarPose));
  check(s.strikes > 3, 'hand swings detected as strikes', `${s.strikes}`);
  check(s.playing, '«Авто» started from the first swing');
  check(s.strokes > 4 && s.notes > 10, 'pattern strokes played', `${s.strokes} strokes, ${s.notes} notes`);
  check(s.samplesLoaded === s.samplesTotal && s.samplesTotal > 50, 'guitar recordings loaded', `${s.samplesLoaded}/${s.samplesTotal}`);
  check(s.chordChanges >= 1, 'finger gestures changed the chord', `${s.chordChanges} changes, now ${s.chord}`);

  await page.evaluate(() => window.guitarAR.setMode('free'));
  const before = (await page.evaluate(() => window.guitarAR.state())).strokes;
  await page.waitForTimeout(2000);
  s = await page.evaluate(() => window.guitarAR.state());
  check(s.strokes - before >= 6, '«Сам»: every swing plays', `${s.strokes - before} strokes in 2 s`);

  await page.evaluate(() => window.guitarAR.setMode('assisted'));
  await page.waitForTimeout(2000);
  s = await page.evaluate(() => window.guitarAR.state());
  check(s.mode === 'assisted', '«С помощью» switches');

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
  check(camErrors.length === 0, 'camera mode: no errors', camErrors.slice(0, 3).join(' | '));
} finally {
  await browser.close();
  server.close();
}
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exit(failed ? 1 : 0);
