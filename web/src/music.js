// The music, the same rules as the iOS app (Assets/Scripts/Logic/GuitarRhythmEngine.cs,
// GuitarStrummer.cs): chords, strumming patterns and the three ways to play.
//   easy     — «Авто»: one swing starts the pattern, it keeps playing on its own tempo.
//   assisted — «С помощью»: each swing plays the pattern's next stroke if the direction is right.
//   free     — «Сам»: every swing plays at once.

export const CHORDS = [
  { name: 'Am', frets: [-1, 0, 2, 2, 1, 0] },
  { name: 'C', frets: [-1, 3, 2, 0, 1, 0] },
  { name: 'G', frets: [3, 2, 0, 0, 0, 3] },
  { name: 'F', frets: [-1, -1, 3, 2, 1, 1] },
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
    // Two bars, from Aibar's lesson video: ↓ on 1, 3, 6, 7, 8 and ↑ on 4и, 5и, 8и.
    name: 'Восьмёрка', length: 16,
    hits: hits([[0, 'D', 1], [4, 'D', 0.85], [7, 'U', 0.65], [9, 'U', 0.65], [10, 'D', 0.85], [12, 'D', 0.85],
      [14, 'D', 0.8], [15, 'U', 0.65]]),
  },
];

export const PATTERN_SYMBOL = { D: '↓', U: '↑', X: '✕' };

const LOOKAHEAD = 0.12; // s of sounds handed to the audio clock ahead of time
const START_LEAD = 0.03; // the first stroke after the starting swing
const ASSIST_RESET = 2.0; // s without a swing and «С помощью» starts the bar again

export class RhythmEngine {
  constructor() {
    this.mode = 'easy';
    this.bpm = 90;
    this.pattern = PATTERNS[1];
    this.metronome = false;
    this.playing = false;
    this.startTime = 0;
    this.nextSlot = 0; // absolute slot index not yet handed out (easy)
    this.assistIndex = 0;
    this.assistLast = -Infinity;
    this.lastRejection = null;
  }

  get slotSeconds() {
    return 60 / this.bpm / 2;
  }

  start(now) {
    this.playing = true;
    this.startTime = now + START_LEAD;
    this.nextSlot = 0;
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

  /** Easy: sounds due within the lookahead window. */
  update(now, out) {
    if (!this.playing) return;
    const slot = this.slotSeconds;
    const len = this.pattern.length;
    while (this.startTime + this.nextSlot * slot < now + LOOKAHEAD) {
      const t = this.startTime + this.nextSlot * slot;
      const inBar = this.nextSlot % len;
      if (t >= now - 0.05) {
        const hit = this.pattern.hits.find((h) => h.slot === inBar);
        if (hit) out.push({ time: Math.max(t, now), kind: hit.kind, strength: hit.strength });
        if (this.metronome && inBar % 2 === 0) out.push({ time: Math.max(t, now), click: true, accent: inBar === 0 });
      }
      this.nextSlot++;
    }
  }

  /** Where the music is now: slot in the pattern and phase 0..1 inside it, or null. */
  position(now) {
    if (this.mode !== 'easy' || !this.playing) return null;
    const s = (now - this.startTime) / this.slotSeconds;
    if (s < 0) return null;
    return { slot: Math.floor(s) % this.pattern.length, phase: s - Math.floor(s) };
  }
}
