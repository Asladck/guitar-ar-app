// The 3D guitar, drawn with three.js over the camera picture. Built in code (no model file) in
// guitar units = metres: the neck points along +x, strings run along x, low E on top (+y),
// the top of the body faces the camera (+z). Body ends at x = 0, the nut is at x = 0.36.
//
// The scene uses a "screen world": at z = 0 one unit is one CSS pixel, origin at the screen's
// centre, y up. The guitar group is scaled from metres to pixels by the body tracker.

import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';

export const BRIDGE_X = -0.34;
export const NUT_X = 0.36;
export const STRING_Y = [0.021, 0.0126, 0.0042, -0.0042, -0.0126, -0.021]; // low E .. high e at the bridge
export const SOUNDHOLE_X = -0.1;
const TOP_Z = 0.056; // the face of the body (extrusion + bevel)
const STRING_Z = TOP_Z + 0.012;
const SEGMENTS = 40;

function bodyOutline() {
  // Half-widths along the body, from the tail (x = -0.48) to the neck joint (x = 0).
  const pts = [
    [-0.48, 0], [-0.472, 0.07], [-0.45, 0.13], [-0.41, 0.172], [-0.35, 0.188], [-0.29, 0.18],
    [-0.235, 0.152], [-0.19, 0.122], [-0.15, 0.124], [-0.105, 0.142], [-0.06, 0.142],
    [-0.025, 0.12], [-0.006, 0.07], [0, 0],
  ];
  const curve = new THREE.SplineCurve(pts.map(([x, y]) => new THREE.Vector2(x, y)));
  const top = curve.getPoints(80);
  const shape = new THREE.Shape();
  shape.moveTo(top[0].x, 0);
  for (const p of top) shape.lineTo(p.x, p.y);
  for (let i = top.length - 1; i >= 0; i--) shape.lineTo(top[i].x, -top[i].y);
  return shape;
}

function sunburstTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 512;
  const g = c.getContext('2d');
  const grad = g.createRadialGradient(256, 256, 40, 256, 256, 300);
  grad.addColorStop(0, '#f0b04a');
  grad.addColorStop(0.4, '#d47f22');
  grad.addColorStop(0.75, '#8a3d12');
  grad.addColorStop(1, '#2a0d05');
  g.fillStyle = grad;
  g.fillRect(0, 0, 512, 512);
  // Spruce grain: fine lines along the strings.
  for (let i = 0; i < 220; i++) {
    const y = Math.random() * 512;
    g.strokeStyle = `rgba(80,30,5,${0.04 + Math.random() * 0.08})`;
    g.lineWidth = 0.5 + Math.random() * 1.5;
    g.beginPath();
    g.moveTo(0, y);
    g.bezierCurveTo(170, y + Math.random() * 6 - 3, 340, y + Math.random() * 6 - 3, 512, y + Math.random() * 4 - 2);
    g.stroke();
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function rosetteTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const g = c.getContext('2d');
  g.translate(128, 128);
  const rings = [[124, '#1b0f08'], [118, '#e8d6a8'], [112, '#1b0f08'], [104, '#c58b3a'], [98, '#1b0f08'], [92, '#e8d6a8'], ];
  for (const [r, col] of rings) {
    g.beginPath();
    g.arc(0, 0, r, 0, Math.PI * 2);
    g.fillStyle = col;
    g.fill();
  }
  for (let i = 0; i < 48; i++) {
    g.rotate((Math.PI * 2) / 48);
    g.fillStyle = i % 2 ? '#3fd1c8' : '#f2b441';
    g.fillRect(100, -2, 10, 4);
  }
  g.globalCompositeOperation = 'destination-out';
  g.beginPath();
  g.arc(0, 0, 88, 0, Math.PI * 2);
  g.fill();
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function glowTexture() {
  const c = document.createElement('canvas');
  c.width = 8;
  c.height = 64;
  const g = c.getContext('2d');
  const grad = g.createLinearGradient(0, 0, 0, 64);
  grad.addColorStop(0, 'rgba(255,255,255,0)');
  grad.addColorStop(0.5, 'rgba(255,255,255,1)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 8, 64);
  return new THREE.CanvasTexture(c);
}

export class GuitarView {
  constructor(canvas) {
    this.renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true, preserveDrawingBuffer: false });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(35, 1, 10, 20000);
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    this.scene.environmentIntensity = 0.22;
    this.scene.add(new THREE.HemisphereLight(0xfff1dd, 0x223344, 0.7));
    const key = new THREE.DirectionalLight(0xffffff, 1.1);
    key.position.set(-0.5, 1, 1.2);
    this.scene.add(key);

    this.root = new THREE.Group(); // placed in screen pixels
    this.tilt = new THREE.Group(); // 3D tilt so it doesn't look like a sticker
    this.model = new THREE.Group(); // metres
    this.root.add(this.tilt);
    this.tilt.add(this.model);
    this.scene.add(this.root);
    this.build();

    this.vibration = new Float32Array(6); // amplitude per string, metres
    this.vibStart = new Float64Array(6);
    this.sparks = [];
    this.pose = { x: 0, y: 0, scale: 400, angle: 0.45, flip: false, yaw: 0, visible: false };
    this.shown = 0;
    this.lastShown = -1;
    this.time = 0;
  }

  build() {
    const m = this.model;
    const shape = bodyOutline();
    const sides = new THREE.MeshPhysicalMaterial({ color: 0x3a1a0a, roughness: 0.35, clearcoat: 1, clearcoatRoughness: 0.1 });
    const top = new THREE.MeshPhysicalMaterial({ map: sunburstTexture(), roughness: 0.55, clearcoat: 0.35, clearcoatRoughness: 0.2 });

    // Sunburst top: map the texture over the body's bounding box.
    const body = new THREE.ExtrudeGeometry(shape, { depth: 0.09, bevelEnabled: true, bevelThickness: 0.006, bevelSize: 0.006, bevelSegments: 3, curveSegments: 4 });
    body.translate(0, 0, -0.04);
    const uv = body.attributes.uv;
    const pos = body.attributes.position;
    for (let i = 0; i < uv.count; i++) uv.setXY(i, (pos.getX(i) + 0.49) / 0.5, (pos.getY(i) + 0.2) / 0.4);
    const bodyMesh = new THREE.Mesh(body, [top, sides]);
    m.add(bodyMesh);

    // Binding: a thin cream outline just under the face.
    const binding = new THREE.Mesh(
      new THREE.ExtrudeGeometry(shape, { depth: 0.004, bevelEnabled: true, bevelThickness: 0.001, bevelSize: 0.004, bevelSegments: 1 }),
      new THREE.MeshStandardMaterial({ color: 0xf0e2c0, roughness: 0.4 }),
    );
    binding.position.z = TOP_Z - 0.009;
    m.add(binding);

    // Sound hole + rosette.
    const hole = new THREE.Mesh(new THREE.CircleGeometry(0.043, 48), new THREE.MeshBasicMaterial({ color: 0x050302 }));
    hole.position.set(SOUNDHOLE_X, 0, TOP_Z + 0.0012);
    m.add(hole);
    const rosette = new THREE.Mesh(
      new THREE.PlaneGeometry(0.12, 0.12),
      new THREE.MeshStandardMaterial({ map: rosetteTexture(), transparent: true, roughness: 0.4 }),
    );
    rosette.material.userData.alwaysTransparent = true;
    rosette.position.set(SOUNDHOLE_X, 0, TOP_Z + 0.001);
    m.add(rosette);
    this.holeGlow = new THREE.Mesh(
      new THREE.RingGeometry(0.045, 0.06, 64),
      new THREE.MeshBasicMaterial({ color: 0xffb347, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false }),
    );
    this.holeGlow.position.set(SOUNDHOLE_X, 0, TOP_Z + 0.003);
    m.add(this.holeGlow);

    // Pickguard under the hole, on the strumming side.
    const guard = new THREE.Shape();
    guard.absarc(0, 0, 0.055, Math.PI * 0.95, Math.PI * 1.9, false);
    guard.absarc(0, 0, 0.068, Math.PI * 1.9, Math.PI * 0.95, true);
    const guardMesh = new THREE.Mesh(new THREE.ShapeGeometry(guard), new THREE.MeshPhysicalMaterial({ color: 0x120806, roughness: 0.2, clearcoat: 1 }));
    guardMesh.position.set(SOUNDHOLE_X, 0, TOP_Z + 0.0015);
    m.add(guardMesh);

    // Bridge and saddle.
    const wood = new THREE.MeshStandardMaterial({ color: 0x1d0e07, roughness: 0.5 });
    const bridge = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.15, 0.008), wood);
    bridge.position.set(BRIDGE_X - 0.008, 0, TOP_Z + 0.004);
    m.add(bridge);
    const saddle = new THREE.Mesh(new THREE.BoxGeometry(0.003, 0.075, 0.006), new THREE.MeshStandardMaterial({ color: 0xf6f0e0 }));
    saddle.position.set(BRIDGE_X, 0, TOP_Z + 0.01);
    m.add(saddle);

    // Neck, fretboard, frets and dots.
    const neckLen = NUT_X + 0.02;
    const neck = new THREE.Mesh(new THREE.BoxGeometry(neckLen, 0.05, 0.035), new THREE.MeshStandardMaterial({ color: 0x6b3a1a, roughness: 0.45 }));
    neck.position.set(neckLen / 2 - 0.02, 0, TOP_Z - 0.012);
    m.add(neck);
    const boardGeo = new THREE.BoxGeometry(NUT_X + 0.09, 1, 0.006);
    const board = new THREE.Mesh(boardGeo, new THREE.MeshStandardMaterial({ color: 0x150a06, roughness: 0.6 }));
    board.scale.y = 0.052;
    board.position.set((NUT_X - 0.09) / 2, 0, TOP_Z + 0.006);
    m.add(board);
    const fretMat = new THREE.MeshStandardMaterial({ color: 0xd8d8d8, metalness: 1, roughness: 0.25 });
    const scaleLen = NUT_X - BRIDGE_X;
    for (let f = 1; f <= 15; f++) {
      const x = NUT_X - scaleLen * (1 - Math.pow(2, -f / 12));
      if (x < -0.085) break;
      const fret = new THREE.Mesh(new THREE.BoxGeometry(0.0016, 0.052, 0.002), fretMat);
      fret.position.set(x, 0, TOP_Z + 0.0095);
      m.add(fret);
      if ([3, 5, 7, 9, 12, 15].includes(f)) {
        const prev = NUT_X - scaleLen * (1 - Math.pow(2, -(f - 1) / 12));
        const dots = f === 12 ? [-0.012, 0.012] : [0];
        for (const dy of dots) {
          const dot = new THREE.Mesh(new THREE.CircleGeometry(0.0035, 16), new THREE.MeshBasicMaterial({ color: 0xf3e6c8 }));
          dot.position.set((x + prev) / 2, dy, TOP_Z + 0.0092);
          m.add(dot);
        }
      }
    }
    const nut = new THREE.Mesh(new THREE.BoxGeometry(0.004, 0.054, 0.008), new THREE.MeshStandardMaterial({ color: 0xf6f0e0 }));
    nut.position.set(NUT_X, 0, TOP_Z + 0.01);
    m.add(nut);

    // Headstock with tuners.
    const head = new THREE.Shape();
    head.moveTo(0, -0.028);
    head.lineTo(0.17, -0.045);
    head.quadraticCurveTo(0.19, 0, 0.17, 0.045);
    head.lineTo(0, 0.028);
    head.closePath();
    const headMesh = new THREE.Mesh(
      new THREE.ExtrudeGeometry(head, { depth: 0.016, bevelEnabled: true, bevelThickness: 0.002, bevelSize: 0.002, bevelSegments: 2 }),
      new THREE.MeshPhysicalMaterial({ color: 0x24110a, roughness: 0.3, clearcoat: 1 }),
    );
    headMesh.position.set(NUT_X + 0.002, 0, TOP_Z - 0.006);
    m.add(headMesh);
    const pegMat = new THREE.MeshStandardMaterial({ color: 0xe8c66a, metalness: 1, roughness: 0.2 });
    for (let i = 0; i < 6; i++) {
      const side = i < 3 ? 1 : -1;
      const k = i % 3;
      const peg = new THREE.Mesh(new THREE.CylinderGeometry(0.006, 0.006, 0.014, 12), pegMat);
      peg.rotation.x = Math.PI / 2;
      peg.position.set(NUT_X + 0.04 + k * 0.045, side * 0.022, TOP_Z + 0.014);
      m.add(peg);
      const key = new THREE.Mesh(new THREE.BoxGeometry(0.012, 0.022, 0.006), pegMat);
      key.position.set(NUT_X + 0.04 + k * 0.045, side * (0.05 + k * 0.003), TOP_Z - 0.002);
      m.add(key);
    }

    // Strings: thin strips we bend when they ring, with an additive glow strip on top.
    this.strings = [];
    const glowTex = glowTexture();
    const length = NUT_X - BRIDGE_X;
    for (let i = 0; i < 6; i++) {
      const thick = 0.0022 - i * 0.00025;
      const geo = new THREE.PlaneGeometry(length, thick, SEGMENTS, 1);
      geo.translate((NUT_X + BRIDGE_X) / 2, 0, 0);
      const mat = new THREE.MeshStandardMaterial({
        color: i < 3 ? 0xd9a95b : 0xeeeeee, metalness: 0.9, roughness: 0.25, side: THREE.DoubleSide,
      });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.z = STRING_Z;
      const glowGeo = new THREE.PlaneGeometry(length, 0.014, SEGMENTS, 1);
      glowGeo.translate((NUT_X + BRIDGE_X) / 2, 0, 0);
      const glow = new THREE.Mesh(
        glowGeo,
        new THREE.MeshBasicMaterial({ color: 0xffb347, map: glowTex, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false }),
      );
      glow.position.z = STRING_Z + 0.001;
      m.add(mesh, glow);
      this.strings.push({ mesh, glow, base: geo.attributes.position.array.slice(), glowBase: glowGeo.attributes.position.array.slice() });
    }
    this.layoutStrings();

    // Sparks.
    const sparkGeo = new THREE.BufferGeometry();
    this.sparkPos = new Float32Array(300 * 3);
    sparkGeo.setAttribute('position', new THREE.BufferAttribute(this.sparkPos, 3));
    this.sparkPoints = new THREE.Points(
      sparkGeo,
      new THREE.PointsMaterial({ color: 0xffd27a, size: 0.008, transparent: true, opacity: 0.95, blending: THREE.AdditiveBlending, depthWrite: false }),
    );
    this.sparkPoints.frustumCulled = false;
    m.add(this.sparkPoints);
  }

  // Strings fan out slightly: wider at the bridge than at the nut.
  stringY(i, x) {
    const t = (x - BRIDGE_X) / (NUT_X - BRIDGE_X);
    return STRING_Y[i] * (1 - 0.18 * t);
  }

  layoutStrings() {
    for (let i = 0; i < 6; i++) {
      for (const [mesh, base] of [[this.strings[i].mesh, this.strings[i].base], [this.strings[i].glow, this.strings[i].glowBase]]) {
        const p = mesh.geometry.attributes.position.array;
        for (let v = 0; v < p.length; v += 3) p[v + 1] = base[v + 1] + this.stringY(i, base[v]);
        mesh.geometry.attributes.position.needsUpdate = true;
      }
    }
  }

  resize(width, height) {
    this.width = width;
    this.height = height;
    this.renderer.setSize(width, height, false);
    this.camera.aspect = width / height;
    this.camera.position.set(0, 0, height / 2 / Math.tan((this.camera.fov * Math.PI) / 360));
    this.camera.updateProjectionMatrix();
  }

  /** Where the guitar is on screen. x, y in CSS px from the top-left; scale in px per metre. */
  setPose(p) {
    this.pose = { ...this.pose, ...p };
  }

  /** Screen px (top-left origin) -> guitar metres {u: along strings, v: across, +v = low E side}. */
  toLocal(px, py) {
    const { x, y, scale, angle, flip } = this.pose;
    const dx = px - x;
    const dy = -(py - y);
    const turn = flip ? -angle : angle; // mirrored, the neck still rises: the turn is the other way
    const c = Math.cos(-turn);
    const s = Math.sin(-turn);
    let u = (dx * c - dy * s) / scale;
    const v = (dx * s + dy * c) / scale;
    if (flip) u = -u;
    return { u, v };
  }

  /** Guitar metres -> screen px (top-left origin). */
  toScreen(u, v) {
    const { x, y, scale, angle, flip } = this.pose;
    const uu = flip ? -u : u;
    const turn = flip ? -angle : angle;
    const c = Math.cos(turn);
    const s = Math.sin(turn);
    return { x: x + (uu * c - v * s) * scale, y: y - (uu * s + v * c) * scale };
  }

  /** A string was plucked: make it ring and glow. */
  pluck(stringIndex, strength, delay = 0) {
    this.vibration[stringIndex] = Math.max(this.vibration[stringIndex] * 0.5, 0.004 * strength + 0.002);
    this.vibStart[stringIndex] = this.time + delay;
  }

  /** A strike crossed the strings at u (metres along them): sparks fly. */
  burst(u, direction, strength) {
    const n = Math.round(10 + 20 * strength);
    for (let k = 0; k < n; k++) {
      const s = Math.floor(Math.random() * 6);
      this.sparks.push({
        x: u + (Math.random() - 0.5) * 0.05,
        y: this.stringY(s, u),
        z: STRING_Z + 0.004,
        vx: (Math.random() - 0.5) * 0.5,
        vy: (direction === 'U' ? 1 : -1) * (0.2 + Math.random() * 0.6),
        vz: 0.2 + Math.random() * 0.4,
        life: 0.4 + Math.random() * 0.4,
        age: 0,
      });
    }
    if (this.sparks.length > 300) this.sparks.splice(0, this.sparks.length - 300);
    this.holeGlow.material.opacity = Math.min(1, 0.5 + strength);
  }

  render(dt) {
    this.time += dt;
    const { x, y, scale, angle, flip, yaw, visible } = this.pose;
    this.shown += ((visible ? 1 : 0) - this.shown) * Math.min(1, dt * 8);
    this.root.visible = this.shown > 0.02;
    this.root.position.set(x - this.width / 2, this.height / 2 - y, 0);
    const pop = 0.85 + 0.15 * this.shown;
    this.root.scale.set(scale * pop * (flip ? -1 : 1), scale * pop, scale * pop);
    this.root.rotation.z = flip ? -angle : angle;
    this.tilt.rotation.set(-0.12, 0.18 + (yaw || 0), 0);
    this.applyFade();

    // Ringing strings: a standing wave, damping over ~1 s.
    for (let i = 0; i < 6; i++) {
      const age = this.time - this.vibStart[i];
      const amp = age < 0 ? 0 : this.vibration[i] * Math.exp(-age * 3);
      const { mesh, glow, base, glowBase } = this.strings[i];
      const wobble = amp * Math.sin(age * (55 + i * 9));
      for (const [mm, b] of [[mesh, base], [glow, glowBase]]) {
        const p = mm.geometry.attributes.position.array;
        for (let v = 0; v < p.length; v += 3) {
          const t = (b[v] - BRIDGE_X) / (NUT_X - BRIDGE_X);
          p[v + 1] = b[v + 1] + this.stringY(i, b[v]) + wobble * Math.sin(Math.PI * t);
        }
        mm.geometry.attributes.position.needsUpdate = true;
      }
      glow.material.opacity = Math.min(1, (amp / 0.006) * 1.2) * this.shown;
    }
    this.holeGlow.material.opacity *= Math.exp(-dt * 4);

    // Sparks.
    let n = 0;
    for (const s of this.sparks) {
      s.age += dt;
      s.x += s.vx * dt;
      s.y += s.vy * dt;
      s.z += s.vz * dt;
      s.vy *= 0.96;
      s.vx *= 0.96;
    }
    this.sparks = this.sparks.filter((s) => s.age < s.life);
    for (const s of this.sparks) {
      this.sparkPos[n * 3] = s.x;
      this.sparkPos[n * 3 + 1] = s.y;
      this.sparkPos[n * 3 + 2] = s.z;
      n++;
    }
    this.sparkPoints.geometry.setDrawRange(0, n);
    this.sparkPoints.geometry.attributes.position.needsUpdate = true;
    this.sparkPoints.material.size = 0.008;

    this.renderer.render(this.scene, this.camera);
  }

  applyFade() {
    if (Math.abs(this.shown - this.lastShown) < 0.001) return;
    this.lastShown = this.shown;
    this.model.traverse((o) => {
      if (!o.material || o === this.sparkPoints || o === this.holeGlow) return;
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      for (const mat of mats) {
        if (this.strings.some((s) => s.glow.material === mat)) continue;
        mat.transparent = this.shown < 0.99 || !!mat.userData.alwaysTransparent;
        mat.opacity = this.shown;
      }
    });
  }
}
