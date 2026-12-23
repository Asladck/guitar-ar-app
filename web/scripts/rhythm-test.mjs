// Is the beat even? `npm run test:rhythm` (no browser, a second or two).
// «Авто»: the pattern on the audio clock while the page's frames come unevenly, with a slow frame
// now and then, the tempo or the pattern changed mid-bar. «Сам»: even swings of uneven size, seen
// by a camera at 30/24/15 fps, through the app's strike detection: how even are the sounds?
import { PATTERNS, RhythmEngine, SteadyDelay } from '../src/music.js';
import { StrikeDetector } from '../src/hands.js';

let failed = 0;
const check = (ok, what) => {
  if (!ok) failed++;
  console.log(`${ok ? '✓' : '✗'} ${what}`);
};
const ms = (s) => `${Math.round(s * 1000)} мс`;
let seed = 11;
const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);

// ---------------------------------------------------------------- «Авто»
function easy({ seconds = 12, frame = () => 1 / 60, at = {} } = {}) {
  const e = new RhythmEngine();
  e.pattern = PATTERNS[1];
  const out = [];
  let now = 0.5;
  e.onStrike('D', 1, now);
  for (; now < seconds; now += frame(now)) {
    for (const [t, f] of Object.entries(at)) if (now >= Number(t) && !f.done) (f.done = true), f(e, now, out);
    const sounds = [];
    e.update(now, sounds);
    for (const s of sounds) out.push({ ...s, handed: now });
  }
  return { e, out };
}
const onGrid = (out, start, slot) => out.every((s) => {
  const k = (s.time - start) / slot;
  return Math.abs(k - Math.round(k)) < 1e-6;
});

{
  const slot = 60 / 90 / 2;
  // Frames from 16 ms to 120 ms apart, and a 350 ms stall every 2.5 s (a slow phone, the hand model).
  const { e, out } = easy({ frame: (t) => (t % 2.5 < 0.02 ? 0.35 : 0.016 + 0.1 * rnd()) });
  const start = out[0].time;
  const late = out.filter((s) => s.time > s.handed + 1e-9 ? false : s.time < s.handed - 1e-9);
  check(onGrid(out, start, slot), 'Авто: все удары на сетке, хотя кадры идут неровно');
  check(late.length === 0, `Авто: ни один удар не отдан в прошлое (${late.length})`);
  check(e.skipped === 0, `Авто: ни один удар не потерян из-за медленного кадра (${e.skipped})`);
  const bars = (out.at(-1).time - start) / (8 * slot);
  check(Math.abs(out.length - bars * 6) <= 6, `Авто: ${out.length} ударов за ${bars.toFixed(1)} такта «Поп»`);
}
{
  // The swing that starts it was seen in a slow frame: the first stroke is still on the beat.
  const e = new RhythmEngine();
  const out = [];
  e.onStrike('D', 1, 1.0);
  for (const now of [1.2, 1.216, 1.232]) e.update(now, out);
  const r = [];
  for (let now = 1.25; now < 3; now += 0.016) e.update(now, r);
  out.push(...r);
  const gap = out[1].time - out[0].time;
  check(out[0].kind === 'D' && Math.abs(gap - 2 * e.slotSeconds) < 1e-6, `Авто: первый удар не съеден и не сжат (до второго ${ms(gap)})`);
}
{
  // Tempo changed mid-bar: no burst of strokes, no hole; the gaps just change.
  const retime = (e, now, out) => {
    e.rewind(now);
    for (let i = out.length - 1; i >= 0; i--) if (out[i].time >= e.nextTime - 0.005) out.splice(i, 1);
  };
  const out = easy({ seconds: 8, at: { 3.1: (e, n, o) => (retime(e, n, o), (e.bpm = 140)), 5.3: (e, n, o) => (retime(e, n, o), (e.bpm = 70)) } }).out;
  const gaps = out.slice(1).map((s, i) => s.time - out[i].time);
  const min = Math.min(...gaps);
  const max = Math.max(...gaps);
  check(min > 60 / 140 / 2 - 1e-6 && max < 2 * (60 / 70 / 2) + 1e-6, `Авто: смена темпа на ходу без сбоя (промежутки ${ms(min)}–${ms(max)})`);
}
{
  // Pattern changed mid-bar: what was handed out ahead is taken back (as main.js retime() does),
  // and the new one starts from its first stroke on the very next slot.
  let switchedAt = 0;
  const retime = (e, now, out) => {
    e.rewind(now);
    for (let i = out.length - 1; i >= 0; i--) if (out[i].time >= e.nextTime - 0.005) out.splice(i, 1);
  };
  const { e, out } = easy({ seconds: 6, at: { 2.05: (e, now, out) => (retime(e, now, out), (e.pattern = PATTERNS[3]), (switchedAt = now)) } });
  const first = out.find((s) => s.time > switchedAt + 0.01);
  check(first && first.kind === 'D' && first.strength === 1 && first.time - switchedAt <= e.slotSeconds + 0.011,
    `Авто: новый рисунок начинается со своей первой доли на следующей восьмой (через ${ms(first.time - switchedAt)})`);
}

// ---------------------------------------------------------------- «Сам»
function free({ fps, bpm = 90, seconds = 16, steady = true }) {
  const slot = 60 / bpm / 2;
  const det = new StrikeDetector();
  const hold = new SteadyDelay();
  const sounds = [];
  for (let k = 0; k * (1 / fps) < seconds; k++) {
    const shot = k / fps;
    const seenLate = 0.03 + 0.05 * rnd(); // the hand model's own time, different every frame
    // Every swing a different size (6..14 cm either side), crossing the strings at (n + 0.5) slots.
    const n = Math.floor(shot / slot + 0.5);
    const amp = 0.06 + 0.08 * (((Math.sin(n * 12.9898) * 43758.5453) % 1 + 1) % 1);
    const hit = det.update({ u: -0.17, v: amp * Math.cos((shot / slot) * Math.PI) }, shot);
    if (hit) {
      const known = shot + seenLate;
      sounds.push(steady ? known + hold.hold(hit.time, known) : known);
    }
  }
  const gaps = sounds.slice(4).map((t, i) => t - sounds[i + 3] - slot);
  const mean = gaps.reduce((a, b) => a + b, 0) / gaps.length;
  const sd = Math.sqrt(gaps.reduce((a, b) => a + (b - mean) ** 2, 0) / gaps.length);
  return { count: sounds.length, expected: Math.floor(seconds / slot), sd, worst: Math.max(...gaps.map(Math.abs)), delay: hold.delay };
}
for (const fps of [30, 24, 15]) {
  const before = free({ fps, steady: false });
  const after = free({ fps });
  check(after.count >= after.expected - 1 && after.sd < 0.012 && after.sd < before.sd / 2,
    `Сам, ${fps} кадр/с: ${after.count}/${after.expected} взмахов, разброс интервалов ${ms(before.sd)} → ${ms(after.sd)} (худший ${ms(before.worst)} → ${ms(after.worst)}), звук через ${ms(after.delay)} после струн`);
}

process.exit(failed ? 1 : 0);
