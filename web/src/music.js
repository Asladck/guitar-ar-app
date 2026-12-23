// The music, the same rules as the iOS app (Assets/Scripts/Logic/GuitarRhythmEngine.cs,
// GuitarStrummer.cs): chords, strumming patterns and the three ways to play.
//   easy     — «Авто»: one swing starts the pattern, it keeps playing on its own tempo.
//   assisted — «С помощью»: each swing plays the pattern's next stroke if the direction is right.
//   free     — «Сам»: every swing plays at once.

export const CHORDS = [
  { name: 'Am', frets: [-1, 0, 2, 2, 1, 0] },
  { name: 'C', frets: [-1, 3, 2, 0, 1, 0] },
  { name: 'G', frets: [3, 2, 0, 0, 0, 3] },
  { name: 'F', frets: [1, 3, 3, 2, 1, 1] }, // full barre (Aibar, 2026-12-23: no easy shapes)
  { name: 'Em', frets: [0, 2, 2, 0, 0, 0] },
  { name: 'D', frets: [-1, -1, 0, 2, 3, 2] },
  { name: 'E', frets: [0, 2, 2, 1, 0, 0] },
];

// D = down, U = up, X = palm-muted down. Slots are eighths (2 per beat), 4/4.
const hits = (list) => list.map(([slot, kind, strength]) => ({ slot, kind, strength }));
export const PATTERNS = [
  { name: 'Простой', length: 8, hits: hits([[0, 'D', 1], [2, 'D', 0.8], [4, 'D', 0.9], [6, 'D', 0.8]]) },
  {
    name: 'Поп', length: 8,
    hits: hits([[0, 'D', 1], [2, 'D', 0.85], [3, 'U', 0.65], [5, 'U', 0.65], [6, 'D', 0.85], [7, 'U', 0.65]]),
  },
  {
    name: 'Шестёрка', length: 8,
    hits: hits([[0, 'D', 1], [2, 'X', 0.85], [3, 'U', 0.65], [5, 'U', 0.65], [6, 'X', 0.85], [7, 'U', 0.65]]),
  },
  {
    // From the scheme Aibar sent (2026-12-23), one equal step each, read as eighths:
    // вниз-пауза-вниз-пауза-вверх-вверх-пауза-вверх-вниз-пауза-вниз-вверх,
    // ↓ _ ↓ _ ↑ ↑ | _ ↑ ↓ _ ↓ ↑ counted 1 и 2 и 3 и | 4 и 5 и 6 и.
    name: 'Восьмёрка', length: 12,
    hits: hits([[0, 'D', 1], [2, 'D', 0.85], [4, 'U', 0.7], [5, 'U', 0.65], [7, 'U', 0.65], [8, 'D', 0.85],
      [10, 'D', 0.85], [11, 'U', 0.65]]),
  },
];

export const PATTERN_SYMBOL = { D: '↓', U: '↑', X: '✕' };

// s of sounds handed to the audio clock ahead of time, at least: enough to ride over a stalled
// frame (the hand model's first runs, a hiccup). A chord change or a stop still reaches strokes
// handed out but not sounding yet (GuitarAudio.rechord / silence), so this costs no delay.
const LOOKAHEAD = 0.3;
const MAX_LOOKAHEAD = 0.5; // s, at most: a slow phone's frames can be this far apart
const START_LEAD = 0.03; // the first stroke after the starting swing
const LATE = 0.01; // s: a stroke this late or later is left out, it would break the beat
const ASSIST_RESET = 2.0; // s without a swing and «С помощью» starts the bar again

export class RhythmEngine {
  constructor() {
    this.mode = 'easy';
    this.bpm = 90;
    this._pattern = PATTERNS[1];
    this.metronome = false;
    this.playing = false;
    // «Авто» keeps its own grid: the next slot to hand out and when it is due. The time moves on
    // a slot at a time, so changing the tempo while playing changes the next gap, nothing else.
    this.nextSlot = 0;
    this.nextTime = 0;
    this.lastUpdate = null;
    this.skipped = 0; // slots left out because they were already late (tests, diagnostics)
    this.assistIndex = 0;
    this.assistLast = -Infinity;
    this.lastRejection = null;
  }

  get pattern() {
    return this._pattern;
  }

  /** A new pattern starts from its own first stroke on the next slot, not somewhere in its bar. */
  set pattern(p) {
    if (!p || p === this._pattern) return;
    this._pattern = p;
    this.nextSlot = 0;
    this.assistIndex = 0;
  }

  get slotSeconds() {
    return 60 / this.bpm / 2;
  }

  start(now) {
    this.playing = true;
    this.nextSlot = 0;
    this.nextTime = now + START_LEAD;
    this.lastUpdate = null;
  }

  stop() {
    this.playing = false;
  }

  /** A swing from the hand. Returns a sound to play now, or null. */
  onStrike(direction, strength, now) {
    this.lastRejection = null;
    if (this.mode === 'free') {
      return { time: now, kind: direction, strength };
    }
    if (this.mode === 'easy') {
      if (!this.playing) this.start(now);
      return null;
    }
    // assisted
    if (now - this.assistLast > ASSIST_RESET) this.assistIndex = 0;
    const hit = this.pattern.hits[this.assistIndex % this.pattern.hits.length];
    const wanted = hit.kind === 'U' ? 'U' : 'D';
    if (direction !== wanted) {
      this.lastRejection = wanted === 'D' ? 'Сейчас удар вниз ↓' : 'Сейчас удар вверх ↑';
      return null;
    }
    this.assistLast = now;
    this.assistIndex++;
    return { time: now, kind: hit.kind, strength: Math.max(strength, hit.strength) };
  }

  /** The pattern's next stroke for «С помощью» (index into hits). */
  get assistNext() {
    return this.assistIndex % this.pattern.hits.length;
  }

  /**
   * Easy: hands out the sounds due before the next call could. Called once a frame, and a frame
   * can be slow (the camera's hand tracking runs in it), so how far ahead it looks follows how far
   * apart the calls are. A slot that has gone by anyway is left out, never played late: a late
   * stroke is what makes a beat limp.
   */
  update(now, out) {
    const gap = this.lastUpdate === null ? 0 : now - this.lastUpdate;
    this.lastUpdate = now;
    if (!this.playing || this.mode !== 'easy') return;
    const lookahead = Math.max(LOOKAHEAD, Math.min(MAX_LOOKAHEAD, 1.5 * gap));
    const len = this.pattern.length;
    if (this.nextSlot === 0 && this.nextTime < now) {
      // The starting swing's own frame was slow: start the bar now rather than lose its first
      // stroke (a hair ahead, so the audio clock can still place it exactly).
      this.nextTime = now + 0.01;
    }
    while (this.nextTime < now + lookahead) {
      const t = this.nextTime;
      const inBar = this.nextSlot % len;
      if (t >= now - LATE) {
        const hit = this.pattern.hits.find((h) => h.slot === inBar);
        if (hit) out.push({ time: Math.max(t, now), kind: hit.kind, strength: hit.strength });
        if (this.metronome && inBar % 2 === 0) out.push({ time: Math.max(t, now), click: true, accent: inBar === 0 });
      } else if (this.pattern.hits.some((h) => h.slot === inBar)) {
        this.skipped++;
      }
      this.nextSlot++;
      this.nextTime += this.slotSeconds;
    }
  }

  /**
   * Takes back the slots handed out ahead of `now` (their sounds must be cancelled too), so a new
   * pattern or tempo starts on the very next slot instead of after the look-ahead.
   */
  rewind(now) {
    if (!this.playing) return;
    while (this.nextSlot > 0 && this.nextTime - this.slotSeconds > now + 0.01) {
      this.nextTime -= this.slotSeconds;
      this.nextSlot--;
    }
  }

  /** Where the music is now: slot in the pattern and phase 0..1 inside it, or null. */
  position(now) {
    if (this.mode !== 'easy' || !this.playing) return null;
    const s = this.nextSlot - (this.nextTime - now) / this.slotSeconds;
    if (s < 0) return null;
    const len = this.pattern.length;
    return { slot: ((Math.floor(s) % len) + len) % len, phase: s - Math.floor(s) };
  }
}

/**
 * Keeps a played swing's sound a steady time after the swing itself. A strike is only known a
 * frame or two after the fingertip passed the strings, and that wait changes from swing to swing
 * (the swing's speed, where the camera frames fell, a slow frame): sounding each strike the moment
 * it's known turns an even strum uneven. Instead each sound is held back to the same delay after
 * its swing: the longest of the recent waits (most of them, a rare very late one is let through
 * late rather than delaying everything), never more than `max`.
 */
export class SteadyDelay {
  constructor(max = 0.1, keep = 12) {
    this.max = max;
    this.keep = keep;
    this.waits = [];
    this.delay = 0;
  }

  /** swingTime = when the finger passed the strings, now = when that was known (same clock, s).
   *  Returns how long to wait from now before the sound. */
  hold(swingTime, now) {
    const wait = Math.max(0, now - swingTime);
    if (wait < 0.5) {
      this.waits.push(wait);
      if (this.waits.length > this.keep) this.waits.shift();
      const sorted = [...this.waits].sort((a, b) => a - b);
      // The second longest of the last dozen: one stray late frame doesn't set the delay.
      this.delay = Math.min(this.max, sorted[Math.max(0, sorted.length - 2)]);
    }
    return Math.max(0, swingTime + this.delay - now);
  }

  reset() {
    this.waits.length = 0;
    this.delay = 0;
  }
}
