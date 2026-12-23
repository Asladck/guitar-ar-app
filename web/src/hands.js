// Reading the hands, like the iOS app's Logic folder: finger gestures pick a chord
// (1-4 fingers = Am C G F, a fist stops), and a strike is the strumming hand crossing the strings.
// Hands come in as 21 MediaPipe landmarks already turned into screen pixels {x, y, z}.

const MCP = [5, 9, 13, 17];
export const INDEX_TIP = 8; // the point that strikes the strings (Aibar, 2026-12-22: not the palm)

function angleAt(a, b, c) {
  const ux = a.x - b.x, uy = a.y - b.y, uz = a.z - b.z;
  const vx = c.x - b.x, vy = c.y - b.y, vz = c.z - b.z;
  const dot = ux * vx + uy * vy + uz * vz;
  const len = Math.hypot(ux, uy, uz) * Math.hypot(vx, vy, vz) || 1;
  // 0 = straight (the joints in line), 180 = folded back.
  return 180 - (Math.acos(Math.max(-1, Math.min(1, dot / len))) * 180) / Math.PI;
}

const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

export function handSize(h) {
  return dist(h[0], h[9]);
}

/** 'straight' | 'bent' | 'unknown' for finger f (0 index .. 3 little). */
export function fingerState(h, f) {
  const size = handSize(h);
  if (size < 1) return 'unknown';
  const m = MCP[f];
  const bend = angleAt(h[m], h[m + 1], h[m + 2]) + 0.5 * angleAt(h[m + 1], h[m + 2], h[m + 3]);
  const reach = (dist(h[m + 3], h[0]) - dist(h[m], h[0])) / size;
  if (bend <= 40 && reach >= 0.3) return 'straight';
  if (bend >= 70 || reach <= 0.1) return 'bent';
  return 'unknown';
}

/** 1..4 straight fingers counted from the index (the rest bent), 'fist', or null. */
export function readGesture(h) {
  const states = [0, 1, 2, 3].map((f) => fingerState(h, f));
  if (states.every((s) => s === 'bent')) return 'fist';
  let n = 0;
  while (n < 4 && states[n] === 'straight') n++;
  if (n === 0) return null;
  for (let f = n; f < 4; f++) if (states[f] !== 'bent') return n === 4 ? 4 : null;
  return n;
}

export function palm(h) {
  const x = (h[0].x + h[5].x + h[9].x + h[17].x) / 4;
  const y = (h[0].y + h[5].y + h[9].y + h[17].y) / 4;
  return { x, y };
}

/** Holds a gesture for `hold` seconds before it counts. */
export class GestureHold {
  constructor(hold) {
    this.hold = hold;
    this.current = null;
    this.since = 0;
    this.fired = null;
  }

  /** Returns the gesture once when it has been held long enough, else null. */
  update(gesture, now) {
    if (gesture !== this.current) {
      this.current = gesture;
      this.since = now;
      this.fired = null;
      return null;
    }
    if (gesture !== null && this.fired !== gesture && now - this.since >= this.hold) {
      this.fired = gesture;
      return gesture;
    }
    return null;
  }
}

/**
 * A strike is the strumming hand's index fingertip crossing the strings' middle, in guitar
 * metres: from the low E side (+v) to the high e side (−v) is down, the other way up. A swing
 * starts where the finger turns round (it has come back `turnBack` from its furthest point), so a
 * short upstroke that only brushes the thin strings and turns round before passing the low E
 * still counts, and so does the downstroke after it. The swing must start at least `reach` from
 * the middle (out by the outer strings), pass the middle fast enough, and gives one strike.
 */
export class StrikeDetector {
  constructor() {
    this.reach = 0.015; // m from the strings' middle where a swing must start (the outer strings are at ±0.021)
    this.turnBack = 0.01; // m back from the furthest point: the finger has turned round
    this.uMin = -0.5;
    this.uMax = 0.08;
    this.minSpeed = 0.35; // m/s across the strings
    this.maxGap = 0.2; // s without the hand that a swing survives
    this.prev = null;
    this.lastStrike = -Infinity;
    this.trail = [];
    this.reset();
  }

  reset() {
    this.prev = null;
    this.dir = 0; // the swing under way: -1 going down (towards −v), +1 going up, 0 not known yet
    this.from = 0; // where it started (v)
    this.far = 0; // the furthest the finger has got in that direction
    this.struck = false; // this swing has played
  }

  /**
   * The hand wasn't found in this frame. Mid-swing it's blurred and tracking drops it for a
   * frame or two, so where the finger was is remembered for a moment: found again on the other
   * side of the strings, it's a strike.
   */
  missed(t) {
    if (this.prev && t - this.prev.t > this.maxGap) this.reset();
  }

  /**
   * p = {u, v} in metres, t in seconds (when the camera frame was taken). Returns
   * {direction:'D'|'U', strength, u, time} or null. `time` is when the fingertip passed the
   * strings' middle, between this frame and the one before: when the frames happen to fall
   * changes from swing to swing, the swing doesn't, so sounds timed by it keep an even strum even.
   */
  update(p, t) {
    this.missed(t);
    const prev = this.prev;
    this.prev = { ...p, t };
    if (p.u < this.uMin || p.u > this.uMax) {
      this.reset();
      return null;
    }
    if (!prev) {
      this.far = this.from = p.v;
      return null;
    }
    // Follow the movement: a turn round starts a new swing from the furthest point.
    if (this.dir === 0) {
      if (Math.abs(p.v - this.from) >= this.turnBack) this.newSwing(p.v > this.from ? 1 : -1, this.from);
      else if (Math.abs(p.v) > Math.abs(this.from)) this.far = this.from = p.v;
    } else if ((p.v - this.far) * this.dir > 0) {
      this.far = p.v;
    } else if ((this.far - p.v) * this.dir >= this.turnBack) {
      this.newSwing(-this.dir, this.far);
    }

    let result = null;
    const crossed = this.dir !== 0 && !this.struck && Math.sign(this.from) === -this.dir &&
      (this.dir < 0 ? prev.v > 0 && p.v <= 0 : prev.v < 0 && p.v >= 0);
    if (crossed && Math.abs(this.from) >= this.reach && t - this.lastStrike > 0.07) {
      const dt = Math.max(1e-3, t - prev.t);
      const speed = Math.abs(p.v - prev.v) / dt;
      if (speed >= this.minSpeed) {
        const f = prev.v === p.v ? 1 : Math.max(0, Math.min(1, prev.v / (prev.v - p.v)));
        result = {
          direction: this.dir < 0 ? 'D' : 'U',
          strength: Math.max(0.35, Math.min(1, speed / 2.5)),
          u: p.u,
          time: prev.t + f * (t - prev.t),
        };
        this.lastStrike = t;
      }
      this.struck = true;
    }
    return result;
  }

  newSwing(dir, from) {
    this.dir = dir;
    this.from = from;
    this.far = from;
    this.struck = false;
  }
}
