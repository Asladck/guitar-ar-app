// «Демо»: a drawn guitarist instead of the camera, with made-up body and hand landmarks in the
// same format MediaPipe gives. The whole app runs on it as on a real person (guitar placement,
// strike detection, finger gestures, sound), so it can be tried, tested and screenshotted on a
// computer with no camera, or headless in CI. The right hand strums on the eighths at the set
// tempo; the left hand shows 1, 4, 2, 3 fingers — Am F C G — a bar each.

const PROGRESSION = [1, 4, 2, 3];

export class DemoPerson {
  constructor() {
    this.canvas = document.createElement('canvas');
    this.ctx = this.canvas.getContext('2d');
    this.t = 0;
    this.bokeh = Array.from({ length: 26 }, () => ({
      x: Math.random(), y: Math.random() * 0.7, r: 0.01 + Math.random() * 0.05,
      hue: [35, 190, 280, 330][Math.floor(Math.random() * 4)], a: 0.08 + Math.random() * 0.18, s: Math.random() * 6,
    }));
    this.pose = null;
    this.hands = [];
    this.strumming = true;
  }

  /** w, h in CSS px (the same units the app's landmarks are turned into); drawn at dpr. */
  resize(w, h, dpr) {
    this.canvas.width = Math.round(w * dpr);
    this.canvas.height = Math.round(h * dpr);
    this.w = w;
    this.h = h;
    this.dpr = dpr;
  }

  /**
   * Moves the guitarist on by dt. guitar = the GuitarView (to put the hands on the strings),
   * slotSeconds = an eighth at the current tempo.
   */
  update(dt, guitar, slotSeconds) {
    this.t += dt;
    const { w, h, t } = this;
    const S = Math.min(w * 0.3, h * 0.2);
    const cx = w / 2 + Math.sin(t * 0.7) * S * 0.06;
    const sy = h * 0.4 + Math.sin(t * 1.3) * S * 0.02;
    const P = (x, y, z = 0) => ({ x, y, z, visibility: 0.99 });
    const body = {
      nose: P(cx + S * 0.03, sy - S * 0.72),
      rs: P(cx - S * 0.5, sy), // the player's right shoulder: on the viewer's left
      ls: P(cx + S * 0.5, sy),
      rh: P(cx - S * 0.33, sy + S * 1.45),
      lh: P(cx + S * 0.33, sy + S * 1.45),
    };
    this.body = body;
    this.S = S;

    // Landmarks for MediaPipe's 33-point pose, the ones the app reads filled in.
    const pose = Array.from({ length: 33 }, () => ({ x: 0, y: 0, z: 0, visibility: 0 }));
    const put = (i, p) => (pose[i] = { x: p.x / w, y: p.y / h, z: 0, visibility: 0.99 });
    put(0, body.nose);
    put(11, body.ls);
    put(12, body.rs);
    put(23, body.lh);
    put(24, body.rh);

    this.hands = [];
    this.handScreens = [];
    if (guitar && guitar.pose.visible) {
      const scale = guitar.pose.scale;
      const hs = 0.085 * scale; // wrist to middle knuckle, px
      // Strumming hand: across the strings by the sound hole, down on each beat, up between.
      const phase = (t / slotSeconds) * Math.PI;
      const v = this.strumming ? 0.1 * Math.cos(phase) : 0.1;
      const u = -0.17 + 0.015 * Math.sin(phase * 0.5);
      const strumPalm = guitar.toScreen(u, v);
      const strumDir = norm(sub(strumPalm, body.rs));
      const strum = makeHand(strumPalm, rotate(strumDir, -0.5), hs, 4, true);
      // The index fingertip is what strikes: move the hand so the tip, not the palm, is there.
      const shift = sub(strumPalm, strum[8]);
      for (const p of strum) {
        p.x += shift.x;
        p.y += shift.y;
      }
      // Fretting hand: on the neck, fingers up over the strings.
      const bar = Math.floor(t / (slotSeconds * 8)) % PROGRESSION.length;
      const fingers = PROGRESSION[bar];
      const fretPalm = guitar.toScreen(0.23, -0.035);
      const up = sub(guitar.toScreen(0.23, 0.1), fretPalm);
      const fret = makeHand(fretPalm, rotate(norm(up), guitar.pose.flip ? 0.25 : -0.25), hs, fingers, false);
      this.hands = [strum, fret].map((hand) => hand.map((p) => ({ x: p.x / w, y: p.y / h, z: p.z / w })));
      this.handScreens = [strum, fret];
      pose[16] = { x: strum[0].x / w, y: strum[0].y / h, z: 0, visibility: 0.99 };
      pose[15] = { x: fret[0].x / w, y: fret[0].y / h, z: 0, visibility: 0.99 };
      this.strumHand = strum;
      this.fretHand = fret;
    }
    this.pose = pose;
    this.draw();
  }

  draw() {
    const { ctx: g, w, h, t, body, S } = this;
    g.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    // The room: a dark stage with warm and neon lights out of focus.
    const bg = g.createLinearGradient(0, 0, 0, h);
    bg.addColorStop(0, '#1a1033');
    bg.addColorStop(0.6, '#0e0a1c');
    bg.addColorStop(1, '#07060d');
    g.fillStyle = bg;
    g.fillRect(0, 0, w, h);
    for (const b of this.bokeh) {
      const r = b.r * Math.max(w, h);
      const x = b.x * w + Math.sin(t * 0.2 + b.s) * 10;
      const y = b.y * h + Math.cos(t * 0.15 + b.s) * 8;
      const grad = g.createRadialGradient(x, y, 0, x, y, r);
      grad.addColorStop(0, `hsla(${b.hue},90%,65%,${b.a * (0.8 + 0.2 * Math.sin(t + b.s))})`);
      grad.addColorStop(1, `hsla(${b.hue},90%,65%,0)`);
      g.fillStyle = grad;
      g.fillRect(x - r, y - r, r * 2, r * 2);
    }
    const spot = g.createRadialGradient(w / 2, h * 0.55, 0, w / 2, h * 0.55, Math.max(w, h) * 0.6);
    spot.addColorStop(0, 'rgba(255,190,110,0.22)');
    spot.addColorStop(1, 'rgba(255,190,110,0)');
    g.fillStyle = spot;
    g.fillRect(0, 0, w, h);
    g.fillStyle = 'rgba(0,0,0,0.35)';
    g.fillRect(0, h * 0.86, w, h * 0.14);

    // The guitarist.
    const torso = '#2b3a67';
    const shade = '#1f2a4d';
    const skin = '#e0ac86';
    g.lineCap = 'round';
    g.lineJoin = 'round';
    // Legs (sitting edge of a stool, mostly hidden by the guitar).
    g.fillStyle = '#1b1b24';
    g.beginPath();
    g.moveTo(body.rh.x - S * 0.05, body.rh.y - S * 0.1);
    g.lineTo(body.rh.x - S * 0.15, h);
    g.lineTo(body.lh.x + S * 0.15, h);
    g.lineTo(body.lh.x + S * 0.05, body.lh.y - S * 0.1);
    g.fill();
    // Torso: a hoodie.
    g.fillStyle = torso;
    g.beginPath();
    g.moveTo(body.rs.x - S * 0.08, body.rs.y + S * 0.05);
    g.quadraticCurveTo(body.rs.x - S * 0.02, body.rs.y - S * 0.12, (body.rs.x + body.ls.x) / 2, body.rs.y - S * 0.1);
    g.quadraticCurveTo(body.ls.x + S * 0.02, body.ls.y - S * 0.12, body.ls.x + S * 0.08, body.ls.y + S * 0.05);
    g.lineTo(body.lh.x + S * 0.08, body.lh.y);
    g.lineTo(body.rh.x - S * 0.08, body.rh.y);
    g.closePath();
    g.fill();
    g.strokeStyle = shade;
    g.lineWidth = S * 0.02;
    g.beginPath();
    g.moveTo((body.rs.x + body.ls.x) / 2, body.rs.y - S * 0.05);
    g.lineTo((body.rh.x + body.lh.x) / 2, body.rh.y);
    g.stroke();
    // Neck and head.
    g.fillStyle = skin;
    g.fillRect(body.nose.x - S * 0.09, body.nose.y + S * 0.2, S * 0.18, S * 0.35);
    g.fillStyle = shade;
    g.beginPath();
    g.ellipse((body.rs.x + body.ls.x) / 2, body.rs.y - S * 0.08, S * 0.22, S * 0.08, 0, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = skin;
    g.beginPath();
    g.ellipse(body.nose.x, body.nose.y, S * 0.24, S * 0.29, 0, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = '#2a1a12';
    g.beginPath();
    g.ellipse(body.nose.x, body.nose.y - S * 0.16, S * 0.26, S * 0.17, 0, Math.PI, Math.PI * 2);
    g.fill();
    g.fillStyle = '#1b1b24';
    for (const dx of [-0.09, 0.09]) {
      g.beginPath();
      g.ellipse(body.nose.x + dx * S, body.nose.y - S * 0.01, S * 0.025, S * 0.035, 0, 0, Math.PI * 2);
      g.fill();
    }
    g.strokeStyle = '#8a4b3a';
    g.lineWidth = S * 0.02;
    g.beginPath();
    g.arc(body.nose.x, body.nose.y + S * 0.08, S * 0.08, 0.2 * Math.PI, 0.8 * Math.PI);
    g.stroke();
    // Fretting arm goes behind the guitar's neck, so it's drawn here, under the 3D layer.
    if (this.fretHand) this.drawArm(g, body.ls, this.fretHand, true);
  }

  /** The strumming arm is in front of the guitar: drawn on the overlay, above the 3D layer. */
  drawFront(g) {
    if (!this.strumHand || !this.body) return;
    this.drawArm(g, this.body.rs, this.strumHand, false);
  }

  drawArm(g, shoulder, hand, left) {
    const S = this.S;
    const wrist = hand[0];
    const mid = { x: (shoulder.x + wrist.x) / 2, y: (shoulder.y + wrist.y) / 2 };
    const dir = norm(sub(wrist, shoulder));
    const out = left ? { x: dir.y, y: -dir.x } : { x: -dir.y, y: dir.x };
    const elbow = { x: mid.x + out.x * S * 0.35 * (left ? -1 : 1), y: mid.y + Math.abs(out.y) * S * 0.25 + S * 0.15 };
    g.strokeStyle = '#2b3a67';
    g.lineWidth = S * 0.2;
    g.beginPath();
    g.moveTo(shoulder.x, shoulder.y + S * 0.05);
    g.lineTo(elbow.x, elbow.y);
    g.lineTo(wrist.x, wrist.y);
    g.stroke();
    g.strokeStyle = '#e0ac86';
    g.fillStyle = '#e0ac86';
    g.lineWidth = S * 0.055;
    g.beginPath();
    g.moveTo(hand[0].x, hand[0].y);
    for (const i of [1, 5, 9, 13, 17]) g.lineTo(hand[i].x, hand[i].y);
    g.closePath();
    g.fill();
    for (const f of [[1, 2, 3, 4], [5, 6, 7, 8], [9, 10, 11, 12], [13, 14, 15, 16], [17, 18, 19, 20]]) {
      g.beginPath();
      g.moveTo(hand[f[0]].x, hand[f[0]].y);
      for (const i of f.slice(1)) g.lineTo(hand[i].x, hand[i].y);
      g.stroke();
    }
  }
}

const sub = (a, b) => ({ x: a.x - b.x, y: a.y - b.y });
const norm = (a) => {
  const l = Math.hypot(a.x, a.y) || 1;
  return { x: a.x / l, y: a.y / l };
};
const rotate = (a, r) => ({ x: a.x * Math.cos(r) - a.y * Math.sin(r), y: a.x * Math.sin(r) + a.y * Math.cos(r) });

/**
 * 21 MediaPipe hand landmarks around a palm centre, fingers pointing along dir.
 * The first `straight` fingers (from the index) are straight, the rest curled.
 */
function makeHand(palm, dir, size, straight, fist) {
  const side = { x: -dir.y, y: dir.x };
  const at = (base, a, b) => ({ x: base.x + dir.x * a * size + side.x * b * size, y: base.y + dir.y * a * size + side.y * b * size, z: 0 });
  const wrist = at(palm, -0.55, 0);
  const pts = new Array(21);
  pts[0] = wrist;
  // Thumb, tucked along the side.
  pts[1] = at(wrist, 0.25, -0.3);
  pts[2] = at(wrist, 0.45, -0.45);
  pts[3] = at(wrist, 0.6, -0.5);
  pts[4] = at(wrist, 0.72, -0.5);
  const spread = [-0.27, -0.09, 0.09, 0.26];
  const length = [0.95, 1.0, 0.95, 0.8];
  for (let f = 0; f < 4; f++) {
    const m = 5 + f * 4;
    const mcp = at(wrist, 0.95 - Math.abs(spread[f]) * 0.3, spread[f]);
    pts[m] = mcp;
    const isStraight = f < straight && !(fist && straight === 0);
    if (isStraight) {
      const k = length[f];
      pts[m + 1] = at(mcp, 0.4 * k, spread[f] * 0.25);
      pts[m + 2] = at(mcp, 0.65 * k, spread[f] * 0.4);
      pts[m + 3] = at(mcp, 0.85 * k, spread[f] * 0.5);
    } else {
      pts[m + 1] = at(mcp, 0.28, 0);
      pts[m + 2] = at(mcp, 0.22, 0.02);
      pts[m + 3] = at(mcp, 0.05, 0.02);
    }
  }
  return pts;
}
