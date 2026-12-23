// Guitar sound in the browser: the same University of Iowa nylon-guitar recordings the iOS app
// uses (encoded to MP3 by scripts/encode-samples.sh), played through Web Audio on its own clock.
// A fret that wasn't recorded borrows the nearest recording, retuned. A muted stroke ("✕") is
// the start of the note, low-passed and cut short, with a little noise slap of the palm.

import { CHORDS } from './music.js';

const OPEN = [40, 45, 50, 55, 59, 64]; // MIDI notes of the open strings, low E first
const MAX_BORROW = 3;

export class GuitarAudio {
  constructor() {
    this.ctx = null;
    this.buffers = new Map(); // "mf_s1_f0" -> AudioBuffer
    this.loaded = 0;
    this.total = 0;
    this.notesPlayed = 0;
    this.voices = [[], [], [], [], [], []]; // per string: what still rings, to fade on a new note
    this.pending = []; // strokes handed to the audio clock that haven't started yet
    this.collect = null; // the stroke being put together: its sources, to stop it before it starts
    this.onNote = null; // (stringIndex, time, strength) for the visuals
  }

  get ready() {
    return this.ctx !== null;
  }

  get now() {
    return this.ctx ? this.ctx.currentTime : performance.now() / 1000;
  }

  /** Must be called from a user gesture (tap/click/key), browsers keep audio locked until then. */
  async unlock() {
    if (!this.ctx) {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      this.ctx = new Ctx({ latencyHint: 'interactive' });
      const comp = this.ctx.createDynamicsCompressor();
      comp.threshold.value = -10;
      comp.knee.value = 6;
      comp.ratio.value = 6;
      comp.attack.value = 0.003;
      comp.release.value = 0.15;
      this.master = this.ctx.createGain();
      this.master.gain.value = 0.9;
      this.master.connect(comp).connect(this.ctx.destination);
      this.noise = this.makeNoise();
      this.load();
    }
    if (this.ctx.state !== 'running') await this.ctx.resume().catch(() => {});
  }

  async load() {
    const names = await fetch('samples/index.json').then((r) => r.json());
    this.total = names.length;
    // Gentle takes first: they're the ones most strokes use.
    names.sort((a, b) => (a.startsWith('mf') ? 0 : 1) - (b.startsWith('mf') ? 0 : 1));
    await Promise.all(
      names.map(async (name) => {
        try {
          const data = await fetch(`samples/${name}.mp3`).then((r) => r.arrayBuffer());
          const buffer = await this.ctx.decodeAudioData(data);
          this.buffers.set(name, buffer);
        } catch (e) {
          console.warn('sample failed', name, e);
        }
        this.loaded++;
      }),
    );
  }

  makeNoise() {
    const length = Math.ceil(this.ctx.sampleRate * 0.05);
    const buffer = this.ctx.createBuffer(1, length, this.ctx.sampleRate);
    const d = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) d[i] = (Math.random() * 2 - 1) * Math.exp(-i / (0.004 * this.ctx.sampleRate));
    return buffer;
  }

  find(stringIndex, fret, hard) {
    const dyn = hard ? ['ff', 'mf'] : ['mf', 'ff'];
    for (let distance = 0; distance <= MAX_BORROW; distance++) {
      for (const d of dyn) {
        for (const side of [-1, 1]) {
          const f = fret + side * distance;
          const b = this.buffers.get(`${d}_s${stringIndex + 1}_f${f}`);
          if (b) return { buffer: b, rate: Math.pow(2, (fret - f) / 12) };
        }
      }
    }
    return null;
  }

  /** One string at a time on the audio clock. */
  note(stringIndex, fret, volume, time, muted) {
    if (!this.ctx) return;
    const ctx = this.ctx;
    const t = Math.max(time, ctx.currentTime);
    const sample = this.find(stringIndex, fret, volume > 0.8);
    const out = ctx.createGain();
    // Silent until its start: a stop that cancels what's scheduled leaves it silent, not at full gain.
    out.gain.value = 0;
    out.connect(this.master);

    // Fade what still rings on this string, a string plays one note at a time.
    for (const g of this.voices[stringIndex]) {
      g.cancelScheduledValues(t);
      g.setTargetAtTime(0, t, 0.012);
    }
    this.voices[stringIndex] = [out.gain];

    let src;
    if (sample) {
      src = ctx.createBufferSource();
      src.buffer = sample.buffer;
      src.playbackRate.value = sample.rate;
    } else {
      // Not loaded yet: a plucked-string-ish tone so the first strokes aren't silent.
      src = ctx.createOscillator();
      src.type = 'triangle';
      src.frequency.value = 440 * Math.pow(2, (OPEN[stringIndex] + fret - 69) / 12);
    }

    if (muted) {
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 1500;
      src.connect(lp).connect(out);
      out.gain.setValueAtTime(volume, t);
      out.gain.setTargetAtTime(0, t + 0.004, 0.012);
      src.start(t);
      src.stop(t + 0.12);
      this.collect?.push(slap);
      const slap = ctx.createBufferSource();
      slap.buffer = this.noise;
      const slapLp = ctx.createBiquadFilter();
      slapLp.type = 'lowpass';
      slapLp.frequency.value = 3000;
      const slapGain = ctx.createGain();
      slapGain.gain.value = 0.25 * volume;
      slap.connect(slapLp).connect(slapGain).connect(this.master);
      slap.start(t);
    } else {
      src.connect(out);
      out.gain.setValueAtTime(sample ? volume : volume * 0.25, t);
      if (!sample) out.gain.setTargetAtTime(0, t, 0.35);
      src.start(t);
      src.stop(t + 3.2);
    }
    this.collect?.push(src);
    this.notesPlayed++;
    this.onNote?.(stringIndex, t, volume, muted);
  }

  /** One stroke of a chord: strings one after another, low to high down, high to low up. */
  strum(kind, chordIndex, volume, time) {
    if (!this.ctx) return;
    const stroke = { kind, volume, time: Math.max(time, this.ctx.currentTime), sources: [] };
    this.collect = stroke.sources;
    try {
      this.strings(kind, chordIndex, volume, time);
    } finally {
      this.collect = null;
    }
    const now = this.ctx.currentTime;
    this.pending = this.pending.filter((p) => p.time > now);
    if (stroke.time > now + 0.005) this.pending.push(stroke);
  }

  /**
   * Strokes already handed to the audio clock but not started yet, from `from` on: stopped before
   * they sound. Returns them, so they can be played again (another chord).
   */
  cancel(from, clicks = true) {
    const gone = this.pending.filter((p) => p.time >= from && (clicks || !p.click));
    this.pending = this.pending.filter((p) => !gone.includes(p));
    for (const p of gone) {
      for (const src of p.sources) {
        try {
          src.stop(0);
        } catch {}
        src.disconnect();
      }
    }
    return gone;
  }

  /** The chord changed: strokes not started yet play the new one. */
  rechord(chordIndex) {
    if (!this.ctx) return;
    for (const p of this.cancel(this.ctx.currentTime + 0.01, false)) this.strum(p.kind, chordIndex, p.volume, p.time);
  }

  strings(kind, chordIndex, volume, time) {
    const frets = CHORDS[chordIndex].frets;
    const roll = (kind === 'X' ? 0.5 : 1) * (0.008 - 0.0045 * Math.min(1, Math.max(0, volume)));
    const level = kind === 'U' ? volume * 0.85 : kind === 'X' ? volume * 0.9 : volume;
    let n = 0;
    for (let k = 0; k < 6; k++) {
      const i = kind === 'U' ? 5 - k : k;
      if (frets[i] < 0) continue;
      this.note(i, frets[i], level, time + n * roll, kind === 'X');
      n++;
    }
  }

  click(time, accent) {
    if (!this.ctx) return;
    const o = this.ctx.createOscillator();
    o.frequency.value = accent ? 1500 : 1000;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.25, time);
    g.gain.setTargetAtTime(0, time, 0.008);
    o.connect(g).connect(this.master);
    o.start(time);
    o.stop(time + 0.05);
    if (time > this.ctx.currentTime + 0.005) this.pending.push({ click: true, time, sources: [o] });
  }

  silence(fade = 0.3) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.cancel(t);
    for (const list of this.voices) {
      for (const g of list) {
        g.cancelScheduledValues(t);
        g.setTargetAtTime(0, t, fade / 3);
      }
    }
  }
}
