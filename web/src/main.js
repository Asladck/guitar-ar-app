// AR Guitar for the web: the camera picture, a 3D guitar placed on the person by body tracking,
// strumming with the real hand in the air, chords from finger gestures, the same patterns and
// recordings as the iOS app. «Демо» swaps the camera for a drawn guitarist so everything can be
// tried and tested without a camera. window.guitarAR is a small API for tests and screenshots.

import { GuitarView } from './guitar.js';
import { GuitarAudio } from './audio.js';
import { CHORDS, PATTERNS, PATTERN_SYMBOL, RhythmEngine, SteadyDelay } from './music.js';
import { GestureHold, INDEX_TIP, StrikeDetector, fingerState, palm, readGesture } from './hands.js';
import { DemoPerson } from './demo.js';

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const store = {
  get: (k, d) => {
    try {
      const v = localStorage.getItem('guitarAR.' + k);
      return v === null ? d : JSON.parse(v);
    } catch {
      return d;
    }
  },
  set: (k, v) => {
    try {
      localStorage.setItem('guitarAR.' + k, JSON.stringify(v));
    } catch {}
  },
};

const video = $('cam');
const overlay = $('overlay');
const octx = overlay.getContext('2d');
const guitar = new GuitarView($('gl'));
const audio = new GuitarAudio();
const engine = new RhythmEngine();
const demo = new DemoPerson();
$('demo-holder').appendChild(demo.canvas);
demo.canvas.hidden = true;

const strikes = new StrikeDetector();
const pointerStrikes = new StrikeDetector();
// Camera swings sound a steady time after the finger passed the strings, so an even strum stays even.
const steady = new SteadyDelay();
const chordHold = new GestureHold(0.15);
const fistHold = new GestureHold(0.4);

const state = {
  source: null, // 'rear' | 'selfie' | 'demo'
  chord: store.get('chord', 0),
  size: store.get('size', 1),
  indexGate: store.get('indexGate', false),
  skeleton: store.get('skeleton', true),
  // Temporary for testing (Aibar, 2026-12-22): the guitar stays in the middle of the screen
  // instead of following the body. Settings toggle; ?center=0 / ?center=1 override.
  centered: params.has('center') ? params.get('center') !== '0' : store.get('centered', true),
  bodySeen: -Infinity,
  strumSeen: -Infinity,
  fretSeen: -Infinity,
  handSinceStart: false,
  strikes: 0,
  strokes: 0,
  chordChanges: 0,
  fps: 0,
  trail: [],
  lastHands: [],
  smooth: null,
  frames: 0,
  tracker: null,
  trackerState: 'off',
  stream: null,
};
engine.mode = store.get('mode', 'easy');
engine.bpm = store.get('bpm', 90);
engine.pattern = PATTERNS[store.get('pattern', 1)] || PATTERNS[1];
engine.metronome = store.get('metronome', false);

let W = 0;
let H = 0;
let DPR = 1;
function resize() {
  W = window.innerWidth;
  H = window.innerHeight;
  DPR = Math.min(window.devicePixelRatio || 1, 2);
  guitar.resize(W, H);
  overlay.width = W * DPR;
  overlay.height = H * DPR;
  demo.resize(W, H, DPR);
}
window.addEventListener('resize', resize);
resize();

// ---------------------------------------------------------------- camera / sources

async function startSource(source) {
  state.source = source;
  $('start').hidden = true;
  $('hud').hidden = false;
  stopMusic(null);
  state.smooth = null;
  guitar.setPose({ visible: false });
  for (const b of document.querySelectorAll('#seg-source button')) b.classList.toggle('on', b.dataset.source === source);
  history.replaceState(null, '', `?mode=${source}`);

  if (state.stream) {
    state.stream.getTracks().forEach((t) => t.stop());
    state.stream = null;
  }
  if (source === 'demo') {
    video.hidden = true;
    demo.canvas.hidden = false;
    toast('Демо: гитарист нарисован, всё остальное — как с камерой', 3);
    return;
  }
  demo.canvas.hidden = true;
  video.hidden = false;
  video.classList.toggle('mirror', source === 'selfie');
  try {
    state.stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: source === 'selfie' ? 'user' : { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
    });
    video.srcObject = state.stream;
    await video.play().catch(() => {});
  } catch (e) {
    console.warn(e);
    toast('Нет доступа к камере — включаю демо. Разреши камеру в настройках браузера.', 5);
    return startSource('demo');
  }
  ensureTracker();
}

async function ensureTracker() {
  if (state.tracker || state.trackerState === 'loading') return;
  state.trackerState = 'loading';
  toast('Загружаю нейросети для тела и рук…', 10);
  try {
    const { Tracker } = await import('./tracking.js');
    const tracker = new Tracker();
    await tracker.init(params.get('delegate') === 'cpu');
    state.tracker = tracker;
    state.trackerState = 'ready';
    toast('Встань в кадр по пояс — гитара появится на тебе', 4);
  } catch (e) {
    console.error(e);
    state.trackerState = 'error';
    toast('Не получилось загрузить трекинг: ' + e.message, 6);
  }
}

// Normalized landmark (0..1 of the source picture) -> screen px, like object-fit: cover.
function toScreen(p) {
  if (state.source === 'demo') return { x: p.x * W, y: p.y * H, z: (p.z || 0) * W, visibility: p.visibility ?? 1 };
  const vw = state.testFrame?.width || video.videoWidth || 1280;
  const vh = state.testFrame?.height || video.videoHeight || 720;
  const k = Math.max(W / vw, H / vh);
  const ox = (W - vw * k) / 2;
  const oy = (H - vh * k) / 2;
  let x = ox + p.x * vw * k;
  if (state.source === 'selfie') x = W - x;
  return { x, y: oy + p.y * vh * k, z: (p.z || 0) * vw * k, visibility: p.visibility ?? 1 };
}

// ---------------------------------------------------------------- guitar on the body

const lerp = (a, b, t) => a + (b - a) * t;

function markBody(pose, now) {
  if (pose[11]?.visibility > 0.5 && pose[12]?.visibility > 0.5) state.bodySeen = now;
}
/** Test mode: the guitar in the middle of the screen, the same size whatever the camera sees. */
function placeCentered() {
  const scale = (Math.min(W * 0.8, H * 0.95) / 1.05) * state.size * 0.8;
  const flip = state.source === 'selfie'; // in the mirror the neck goes to the player's left = screen left
  guitar.setPose({ x: 0, y: 0, scale, angle: 0.35, flip });
  const c = guitar.toScreen(0.03, 0); // the middle of the guitar, tail to headstock
  guitar.setPose({ x: W / 2 - c.x, y: H * 0.52 - c.y, visible: true });
}

function placeGuitar(pose, now, dt) {
  if (state.centered) {
    if (pose) markBody(pose, now);
    placeCentered();
    return;
  }
  if (!pose) return;
  const L = pose.map(toScreen);
  const rs = L[12];
  const ls = L[11];
  if (rs.visibility < 0.5 || ls.visibility < 0.5) return;
  const S = Math.hypot(ls.x - rs.x, ls.y - rs.y);
  if (S < 30) return;
  state.bodySeen = now;
  const mid = { x: (rs.x + ls.x) / 2, y: (rs.y + ls.y) / 2 };
  // Down the body: towards the hips if they're seen, else square to the shoulders.
  const across = { x: (ls.x - rs.x) / S, y: (ls.y - rs.y) / S };
  let down = { x: -across.y, y: across.x };
  if (down.y < 0) down = { x: -down.x, y: -down.y };
  let hip = { x: mid.x + down.x * S * 1.35, y: mid.y + down.y * S * 1.35 };
  const rh = L[24];
  const lh = L[23];
  if (rh.visibility > 0.5 && lh.visibility > 0.5 && rh.y < H * 1.05) hip = { x: (rh.x + lh.x) / 2, y: (rh.y + lh.y) / 2 };
  // The body of the guitar sits on the chest, a little to the player's right (Aibar,
  // 2026-12-22: on the belly it was too low and too big to test with); the neck rises
  // towards the left shoulder.
  const anchor = {
    x: lerp(mid.x, hip.x, 0.4) - across.x * S * 0.1,
    y: lerp(mid.y, hip.y, 0.4) - across.y * S * 0.1,
  };
  const target = { x: ls.x + across.x * S * 0.6 - down.x * S * 0.25, y: ls.y + across.y * S * 0.6 - down.y * S * 0.25 };
  const dx = target.x - anchor.x;
  const dy = -(target.y - anchor.y);
  const flip = dx < 0;
  const angle = Math.max(0.12, Math.min(0.75, Math.atan2(dy, Math.abs(dx))));
  const scale = (S / 0.62) * state.size; // about two thirds of a real guitar against the shoulders
  const goal = { anchorX: anchor.x, anchorY: anchor.y, scale, angle, flip };
  const s = state.smooth;
  const a = 1 - Math.exp(-dt * 14);
  if (!s || s.flip !== flip) state.smooth = goal;
  else for (const k of ['anchorX', 'anchorY', 'scale', 'angle']) s[k] = lerp(s[k], goal[k], a);
  const g = state.smooth;
  // Body point (-0.2 m along the strings) goes on the anchor.
  guitar.setPose({ x: 0, y: 0, scale: g.scale, angle: g.angle, flip: g.flip });
  const off = guitar.toScreen(-0.2, 0);
  guitar.setPose({ x: g.anchorX - off.x, y: g.anchorY - off.y, visible: true });
}

// ---------------------------------------------------------------- hands

function handleHands(hands, now) {
  state.lastHands = [];
  if (!guitar.pose.visible) return;
  const list = hands.map((h) => {
    const pts = h.map(toScreen);
    const p = palm(pts);
    // The palm tells which hand it is; the index fingertip is what strikes the strings.
    const tip = pts[INDEX_TIP];
    return { pts, palm: p, local: guitar.toLocal(p.x, p.y), tip, tipLocal: guitar.toLocal(tip.x, tip.y) };
  });
  let strum = null;
  let fret = null;
  if (list.length >= 2) {
    list.sort((a, b) => a.local.u - b.local.u);
    strum = list[0];
    fret = list[list.length - 1];
  } else if (list.length === 1) {
    if (list[0].local.u > 0.08) fret = list[0];
    else strum = list[0];
  }
  state.lastHands = list.map((h) => ({ ...h, role: h === strum ? 'strum' : 'fret' }));

  // Chord from the fretting hand; a fist from either hand stops «Авто».
  let fist = false;
  if (fret) {
    state.fretSeen = now;
    const g = readGesture(fret.pts);
    if (g === 'fist') fist = true;
    const held = chordHold.update(typeof g === 'number' ? g : null, now);
    if (held) setChord(held - 1, 'жест');
  } else chordHold.update(null, now);
  if (strum && readGesture(strum.pts) === 'fist') fist = true;
  if (fistHold.update(fist ? 'fist' : null, now) && engine.playing) stopMusic('кулак');

  if (strum) {
    state.strumSeen = now;
    state.handSinceStart = true;
    state.trail.push({ x: strum.tip.x, y: strum.tip.y, t: now });
    const gateOk = !state.indexGate || fingerState(strum.pts, 0) === 'straight';
    const hit = strikes.update(strum.tipLocal, now);
    if (hit && gateOk) {
      // `now` is when the frame was taken; tracking it took a while since (tests: their own clock).
      const late = state.testFrame ? 0 : Math.max(0, performance.now() / 1000 - now);
      onStrike(hit, steady.hold(hit.time, now + late));
    }
  } else strikes.missed(now);
}

/** wait = how long after now the swing's sound is due (camera swings: see SteadyDelay). */
function onStrike(hit, wait = 0) {
  state.strikes++;
  state.lastStrike = hit.direction;
  const now = audio.now + wait;
  const wasPlaying = engine.playing;
  const sound = engine.onStrike(hit.direction, hit.strength, now);
  if (sound) playStroke(sound.kind, 0.6 + 0.4 * sound.strength, sound.time, hit.u ?? -0.17);
  else if (engine.mode === 'assisted' && engine.lastRejection) toast(engine.lastRejection, 1);
  if (!wasPlaying && engine.playing) {
    state.handSinceStart = performance.now() / 1000 - state.strumSeen < 0.5;
    toast('Играем! Кулак или ■ — стоп', 2.5);
  }
  guitar.burst(hit.u ?? -0.17, hit.direction, hit.strength);
}

function playStroke(kind, volume, time, u) {
  audio.strum(kind, state.chord, volume, time);
  state.strokes++;
  if (u === undefined) {
    // A pattern stroke: sparks when it sounds, not when it's scheduled.
    setTimeout(() => guitar.burst(-0.17, kind === 'U' ? 'U' : 'D', volume), Math.max(0, (time - audio.now) * 1000));
  }
  const badge = $('chord-badge');
  badge.classList.add('hit');
  setTimeout(() => badge.classList.remove('hit'), Math.max(120, (time - audio.now) * 1000 + 120));
}

audio.onNote = (i, t, volume) => guitar.pluck(i, volume, Math.max(0, t - audio.now));

function setChord(i, why) {
  if (i < 0 || i >= CHORDS.length || i === state.chord) return;
  state.chord = i;
  state.chordChanges++;
  // «Авто» hands its strokes to the audio clock ahead of time: those not sounding yet change too.
  audio.rechord(i);
  store.set('chord', i);
  renderChord();
  if (why === 'жест') toast(`${CHORDS[i].name} ✋`, 0.8);
}

/** «Авто» while playing: the strokes handed out ahead are taken back, to be played the new way. */
function retime() {
  if (!engine.playing) return;
  engine.rewind(audio.now);
  audio.cancel(engine.nextTime - 0.005);
}

function playMusic() {
  if (engine.mode !== 'easy' || engine.playing) return;
  engine.start(audio.now);
  state.handSinceStart = performance.now() / 1000 - state.strumSeen < 0.5;
  toast('Играем! Кулак или ■ — стоп', 2.5);
}

function stopMusic(reason) {
  const was = engine.playing;
  engine.stop();
  audio.silence(0.3);
  if (was && reason) toast(reason === 'кнопка' ? 'Стоп' : `Стоп: ${reason}. Взмахни, чтобы начать снова`, 2.5);
}

// ---------------------------------------------------------------- mouse / touch / keys

let pointerDown = false;
$('stage').addEventListener('pointerdown', (e) => {
  audio.unlock();
  pointerDown = true;
  pointerStrikes.reset();
  pointerStrikes.update(guitar.toLocal(e.clientX, e.clientY), e.timeStamp / 1000);
});
$('stage').addEventListener('pointermove', (e) => {
  if (!pointerDown || !guitar.pose.visible) return;
  const hit = pointerStrikes.update(guitar.toLocal(e.clientX, e.clientY), e.timeStamp / 1000);
  if (hit) onStrike(hit);
});
window.addEventListener('pointerup', () => (pointerDown = false));

window.addEventListener('keydown', (e) => {
  if (e.target.tagName === 'INPUT') return;
  audio.unlock();
  if (e.key === 'ArrowDown' || e.key === 'j') onStrike({ direction: 'D', strength: 0.85, u: -0.17 });
  else if (e.key === 'ArrowUp' || e.key === 'k') onStrike({ direction: 'U', strength: 0.7, u: -0.17 });
  else if (e.key >= '1' && e.key <= '7') setChord(Number(e.key) - 1);
  else if (e.key === ' ') engine.playing ? stopMusic('кнопка') : playMusic();
  else if (e.key === 's' || e.key === 'S') screenshot();
  else return;
  e.preventDefault();
});

// ---------------------------------------------------------------- UI

let toastTimer = 0;
function toast(text, seconds = 2) {
  $('toast').textContent = text;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ($('toast').textContent = ''), seconds * 1000);
}

const HINTS = ['☝ 1 палец', '✌ 2 пальца', '🤟 3 пальца', '🖐 4 пальца', 'кнопкой', 'кнопкой', 'кнопкой'];
function renderChord() {
  $('chord-name').textContent = CHORDS[state.chord].name;
  $('chord-hint').textContent = HINTS[state.chord];
  for (const c of document.querySelectorAll('.chip')) c.classList.toggle('on', Number(c.dataset.i) === state.chord);
}

function buildChips() {
  $('chips').innerHTML = CHORDS.map(
    (c, i) => `<button class="chip" data-i="${i}">${c.name}${i < 4 ? `<small>${i + 1}✋</small>` : ''}</button>`,
  ).join('');
  for (const c of document.querySelectorAll('.chip')) c.addEventListener('click', () => setChord(Number(c.dataset.i)));
}

function renderPattern() {
  const p = engine.pattern;
  $('pattern-name').textContent = `${p.name} · ${{ easy: 'Авто', assisted: 'С помощью', free: 'Сам' }[engine.mode]}`;
  $('pattern-bpm').textContent = `${engine.bpm} уд/мин`;
  $('slots').style.gridTemplateColumns = `repeat(${p.length}, 1fr)`;
  $('slots').innerHTML = Array.from({ length: p.length }, (_, s) => {
    const hit = p.hits.find((h) => h.slot === s);
    const count = s % 2 === 0 ? String(s / 2 + 1) : 'и';
    return `<div class="slot ${hit ? 'has' : ''}" data-slot="${s}"><b>${hit ? PATTERN_SYMBOL[hit.kind] : '·'}</b><i>${count}</i></div>`;
  }).join('');
  for (const b of document.querySelectorAll('#seg-mode button')) b.classList.toggle('on', b.dataset.mode === engine.mode);
  for (const b of document.querySelectorAll('#seg-pattern button')) b.classList.toggle('on', b.dataset.i === String(PATTERNS.indexOf(p)));
  $('btn-play').disabled = engine.mode !== 'easy';
  $('bpm').value = engine.bpm;
  $('bpm-value').textContent = engine.bpm;
}

let lastSlot = -1;
function renderLive(now) {
  const pos = engine.position(audio.now);
  const slot = pos ? pos.slot : -1;
  const next = engine.mode === 'assisted' ? engine.pattern.hits[engine.assistNext].slot : -1;
  const key = slot * 100 + next;
  if (key !== lastSlot) {
    lastSlot = key;
    for (const el of $('slots').children) {
      const s = Number(el.dataset.slot);
      el.classList.toggle('now', s === slot);
      el.classList.toggle('next', s === next);
    }
  }
  const play = $('btn-play');
  play.classList.toggle('playing', engine.playing);
  play.textContent = engine.playing ? '■' : '▶';
  $('st-body').classList.toggle('ok', now - state.bodySeen < 0.5);
  $('st-strum').classList.toggle('ok', now - state.strumSeen < 0.5);
  $('st-fret').classList.toggle('ok', now - state.fretSeen < 0.5);
  $('st-fps').textContent = `${Math.round(state.fps)} fps`;
}

function bindUI() {
  for (const b of document.querySelectorAll('[data-start]')) {
    b.addEventListener('click', () => {
      audio.unlock();
      startSource(b.dataset.start);
    });
  }
  for (const b of document.querySelectorAll('#seg-source button')) b.addEventListener('click', () => startSource(b.dataset.source));
  for (const b of document.querySelectorAll('#seg-mode button')) {
    b.addEventListener('click', () => {
      stopMusic(null);
      engine.mode = b.dataset.mode;
      store.set('mode', engine.mode);
      renderPattern();
      toast({ easy: 'Авто: взмахни — бой играет сам', assisted: 'С помощью: бей по стрелкам, в своём темпе', free: 'Сам: каждый взмах — удар' }[engine.mode], 2.5);
    });
  }
  $('seg-pattern').innerHTML = PATTERNS.map((p, i) => `<button data-i="${i}">${p.name}</button>`).join('');
  for (const b of document.querySelectorAll('#seg-pattern button')) {
    b.addEventListener('click', () => {
      retime();
      engine.pattern = PATTERNS[Number(b.dataset.i)];
      store.set('pattern', Number(b.dataset.i));
      renderPattern();
    });
  }
  $('btn-play').addEventListener('click', () => {
    audio.unlock();
    engine.playing ? stopMusic('кнопка') : playMusic();
  });
  $('btn-settings').addEventListener('click', () => ($('sheet').hidden = !$('sheet').hidden));
  $('btn-close').addEventListener('click', () => ($('sheet').hidden = true));
  $('btn-shot').addEventListener('click', screenshot);
  $('bpm').addEventListener('input', (e) => {
    retime();
    engine.bpm = Number(e.target.value);
    store.set('bpm', engine.bpm);
    renderPattern();
  });
  $('size').value = Math.round(state.size * 100);
  $('size-value').textContent = `${Math.round(state.size * 100)}%`;
  $('size').addEventListener('input', (e) => {
    state.size = Number(e.target.value) / 100;
    store.set('size', state.size);
    $('size-value').textContent = `${e.target.value}%`;
  });
  for (const [id, key] of [['metronome', 'metronome'], ['index-gate', 'indexGate'], ['skeleton', 'skeleton'], ['centered', 'centered']]) {
    const el = $(id);
    el.checked = key === 'metronome' ? engine.metronome : state[key];
    el.addEventListener('change', () => {
      if (key === 'metronome') engine.metronome = el.checked;
      else state[key] = el.checked;
      store.set(key, el.checked);
    });
  }
  buildChips();
  renderChord();
  renderPattern();
}

// ---------------------------------------------------------------- screenshot

function composite() {
  const c = document.createElement('canvas');
  c.width = W * DPR;
  c.height = H * DPR;
  const g = c.getContext('2d');
  if (state.source === 'demo') g.drawImage(demo.canvas, 0, 0, c.width, c.height);
  else if (video.videoWidth) {
    const k = Math.max(c.width / video.videoWidth, c.height / video.videoHeight);
    const w = video.videoWidth * k;
    const h = video.videoHeight * k;
    g.save();
    if (state.source === 'selfie') {
      g.translate(c.width, 0);
      g.scale(-1, 1);
    }
    g.drawImage(video, (c.width - w) / 2, (c.height - h) / 2, w, h);
    g.restore();
  }
  guitar.render(0); // draw now so the WebGL buffer is fresh in this task
  g.drawImage(guitar.renderer.domElement, 0, 0, c.width, c.height);
  g.drawImage(overlay, 0, 0, c.width, c.height);
  g.font = `${700} ${16 * DPR}px Inter, -apple-system, sans-serif`;
  g.fillStyle = 'rgba(255,255,255,0.75)';
  g.fillText(`🎸 AR Guitar · ${CHORDS[state.chord].name}`, 16 * DPR, c.height - 18 * DPR);
  return c;
}

async function screenshot() {
  const c = composite();
  $('flash').classList.add('on');
  requestAnimationFrame(() => $('flash').classList.remove('on'));
  const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
  const name = `ar-guitar-${new Date().toISOString().replace(/[:.]/g, '-')}.png`;
  const file = new File([blob], name, { type: 'image/png' });
  if (navigator.canShare?.({ files: [file] }) && /iPhone|iPad|Android/i.test(navigator.userAgent)) {
    navigator.share({ files: [file] }).catch(() => {});
  } else {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }
  toast('📸 Скриншот сохранён', 1.5);
}

// ---------------------------------------------------------------- overlay drawing

const BONES = [[0, 1], [1, 2], [2, 3], [3, 4], [0, 5], [5, 6], [6, 7], [7, 8], [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16], [13, 17], [0, 17], [17, 18], [18, 19], [19, 20]];

function drawOverlay(now) {
  octx.setTransform(DPR, 0, 0, DPR, 0, 0);
  octx.clearRect(0, 0, W, H);
  if (state.source === 'demo') {
    demo.drawFront(octx);
  }
  // Strumming hand trail.
  state.trail = state.trail.filter((p) => now - p.t < 0.35);
  if (state.trail.length > 1) {
    octx.lineCap = 'round';
    for (let i = 1; i < state.trail.length; i++) {
      const a = state.trail[i - 1];
      const b = state.trail[i];
      const k = 1 - (now - b.t) / 0.35;
      octx.strokeStyle = `rgba(255,179,71,${0.7 * k})`;
      octx.lineWidth = 3 + 12 * k;
      octx.shadowColor = '#ff9a3d';
      octx.shadowBlur = 20 * k;
      octx.beginPath();
      octx.moveTo(a.x, a.y);
      octx.lineTo(b.x, b.y);
      octx.stroke();
    }
    octx.shadowBlur = 0;
  }
  if (!state.skeleton) return;
  for (const h of state.lastHands) {
    const color = h.role === 'strum' ? '255,179,71' : '63,209,200';
    octx.strokeStyle = `rgba(${color},0.8)`;
    octx.lineWidth = 2;
    octx.beginPath();
    for (const [a, b] of BONES) {
      octx.moveTo(h.pts[a].x, h.pts[a].y);
      octx.lineTo(h.pts[b].x, h.pts[b].y);
    }
    octx.stroke();
    octx.fillStyle = `rgba(${color},1)`;
    for (const p of h.pts) {
      octx.beginPath();
      octx.arc(p.x, p.y, 2.5, 0, Math.PI * 2);
      octx.fill();
    }
    if (h.role === 'strum') {
      // The point that strikes: the index fingertip.
      octx.fillStyle = '#fff';
      octx.strokeStyle = `rgba(${color},1)`;
      octx.lineWidth = 4;
      octx.beginPath();
      octx.arc(h.tip.x, h.tip.y, 7, 0, Math.PI * 2);
      octx.fill();
      octx.stroke();
    }
  }
}

// ---------------------------------------------------------------- main loop

let lastT = performance.now() / 1000;
// The camera's frames as the browser timestamps them (requestVideoFrameCallback): the capture time
// where it's known, else when the frame was handed over. The page's own frame loop sees a camera
// frame up to a screen frame later, and later still after a slow frame.
let frameClock = null;
let lastFrameAt = 0;
function watchFrames() {
  if (!video.requestVideoFrameCallback) return;
  const onFrame = (t, meta) => {
    const ms = meta.captureTime || meta.presentationTime || t;
    frameClock = { mediaTime: meta.mediaTime, time: ms / 1000 };
    video.requestVideoFrameCallback(onFrame);
  };
  video.requestVideoFrameCallback(onFrame);
}
watchFrames();
let fpsAcc = 0;
let fpsN = 0;
const sounds = [];
function frame() {
  try {
    if (!state.testFrame) step(); // tests feed frames themselves
  } catch (e) {
    console.error(e);
  }
  requestAnimationFrame(frame);
}

function step() {
  const now = performance.now() / 1000;
  const dt = Math.min(0.1, now - lastT);
  lastT = now;
  fpsAcc += dt;
  fpsN++;
  if (fpsAcc > 0.5) {
    state.fps = fpsN / fpsAcc;
    fpsAcc = 0;
    fpsN = 0;
  }
  state.frames++;

  if (state.source === 'demo') {
    demo.update(dt, guitar, engine.slotSeconds);
    placeGuitar(demo.pose, now, dt);
    handleHands(demo.hands, now);
  } else if (state.source && state.tracker) {
    const r = state.tracker.detect(video, performance.now());
    if (r) {
      // When the camera took the frame, if the browser says: the hand's movement is timed by it.
      const f = frameClock;
      const at = f && Math.abs(f.mediaTime - video.currentTime) < 1e-3 && f.time <= now && f.time > now - 0.25 ? f.time : now;
      const shot = Math.max(at, lastFrameAt + 1e-3);
      lastFrameAt = shot;
      placeGuitar(r.pose, now, dt);
      handleHands(r.hands, shot);
    }
  }
  if (state.source && state.centered) placeCentered();
  else if (state.source && now - state.bodySeen > 0.6) guitar.setPose({ visible: false });

  if (engine.playing && state.handSinceStart && now - state.strumSeen > 0.5) stopMusic('рука пропала');
  if (engine.playing && !guitar.pose.visible) stopMusic('гитара пропала');
  sounds.length = 0;
  engine.update(audio.now, sounds);
  for (const s of sounds) {
    if (s.click) audio.click(s.time, s.accent);
    else playStroke(s.kind, 0.9 * s.strength, s.time);
  }

  guitar.render(dt);
  drawOverlay(now);
  if (state.source) renderLive(now);
}

bindUI();
requestAnimationFrame(frame);

const autostart = params.get('mode');
if (['demo', 'rear', 'selfie'].includes(autostart)) startSource(autostart);
else $('start').hidden = false;

// ---------------------------------------------------------------- test API

window.__guitarView = guitar;
window.guitarAR = {
  state: () => ({
    source: state.source,
    chord: CHORDS[state.chord].name,
    mode: engine.mode,
    pattern: engine.pattern.name,
    playing: engine.playing,
    guitarVisible: guitar.pose.visible,
    guitarPose: { ...guitar.pose },
    strikes: state.strikes,
    strokes: state.strokes,
    notes: audio.notesPlayed,
    samplesLoaded: audio.loaded,
    samplesTotal: audio.total,
    chordChanges: state.chordChanges,
    tracker: state.trackerState,
    delegate: state.tracker?.delegate || null,
    strikePoint: state.lastHands.find((h) => h.role === 'strum')?.tipLocal || null,
    fps: Math.round(state.fps),
    frames: state.frames,
  }),
  start: (source) => startSource(source),
  unlockAudio: () => audio.unlock(),
  strum: (direction = 'D') => onStrike({ direction, strength: 0.85, u: -0.17 }),
  setChord: (name) => setChord(CHORDS.findIndex((c) => c.name === name)),
  setMode: (mode) => document.querySelector(`#seg-mode [data-mode="${mode}"]`)?.click(),
  setPattern: (name) => document.querySelector(`#seg-pattern [data-i="${PATTERNS.findIndex((p) => p.name === name)}"]`)?.click(),
  play: () => playMusic(),
  stop: () => stopMusic('кнопка'),
  /** Tests: one picture (canvas) through the real hand tracking and strike detection, at time t (s). */
  feedFrame: (canvas, t) => {
    state.testFrame = canvas;
    if (state.centered) placeCentered();
    const hands = state.tracker.detectHands(canvas, t * 1000);
    const before = state.strikes;
    handleHands(hands, t);
    const strum = state.lastHands.find((h) => h.role === 'strum');
    return { hands: hands.length, tip: strum ? { x: strum.tip.x, y: strum.tip.y } : null, local: strum?.tipLocal || null, struck: state.strikes > before ? state.lastStrike : null };
  },
  toScreen: (u, v) => guitar.toScreen(u, v),
  demoStrumming: (on) => (demo.strumming = on),
  screenshotDataURL: () => composite().toDataURL('image/png'),
};
