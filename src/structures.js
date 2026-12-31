import * as THREE from 'three';
import { clamp, lerp, easeOutCubic } from './utils.js';
import { applyClay } from './clay.js';

/* ==================================================================
   Object-built structures — NO preset props.
   Every piece is a clone of a 3D object the user actually brought via camera lasso.
   With 3+ objects the pet assembles them into one of:
     · lean  : objects laid flat stacked as a base + one object stood on its edge leaning on them (경사/기대기)
     · stack : objects laid flat, stacked unevenly into a small tower (쌓기)
     · line  : objects stood in a touching row like a fence / bridge (나란히 잇기)
   With 1–2 objects nothing is assembled.
================================================================== */

const SLOT_BASE = {
  cradle: { x: -1.75, z: -0.25 },
  lean: { x: 1.95, z: 0.35 },
  stack: { x: -1.85, z: 0.45 },
  line: { x: 0.15, z: -2.3 },
};

function chooseSlot(base, bodies) {
  const cands = [[0, 0], [0.8, 0], [-0.8, 0], [0, 0.8], [0, -0.8], [0.7, 0.7], [-0.7, 0.7], [0.7, -0.7], [-0.7, -0.7]];
  let best = null, bestScore = -1e9;
  for (const [ox, oz] of cands) {
    const x = base.x + ox, z = base.z + oz;
    if (Math.hypot(x, z) > 2.7) continue;
    let score = Math.min(2.2, Math.hypot(x, z)) * 0.35;
    for (const b of bodies) {
      const d = Math.hypot(x - b.x, z - b.z) - b.r;
      score += Math.min(d, 1.3) * 1.4;
    }
    if (score > bestScore) { bestScore = score; best = { x, z }; }
  }
  return best || { x: base.x, z: base.z };
}

export function computeStructureType(specs) {
  const n = specs.length;
  if (n < 3) return { type: null, scores: {} };
  let tall = 0, wide = 0, round = 0, soft = 0, longC = 0;
  for (const o of specs) {
    const aspect = o.aspect ?? o.analysis?.aspect ?? 1;
    const elong = o.elongation ?? Math.max(aspect, 1 / aspect);
    if (aspect < 0.86) tall++;
    if (aspect > 1.24) wide++;
    if (o.shape === 'round') round++;
    if (o.shape === 'soft' || (o.softness ?? 0) > 0.66) soft++;
    if (elong > 1.45) longC++;
  }
  const scores = {
    // v4: with 3+ objects the pet leans toward a U-cradle rhythm — the objects lie along a U-shaped trough
    cradle: 3.0 + longC * 0.5 + round * 0.3 + soft * 0.2 + 0.25 * n,
    lean: longC * 1.5 + tall * 1.7 + (n >= 3 ? 0.5 : 0),
    stack: wide * 1.3 + round * 0.9 + soft * 0.7 + 0.6,
    line: round * 1.1 + soft * 1.0 + (n >= 3 ? 0.35 : 0) - longC * 0.5,
  };
  // the U-cradle is the v4 default arrangement for any 3+ objects
  return { type: 'cradle', scores, ranked: Object.entries(scores).sort((a, b) => b[1] - a[1]) };
}

function makePiece(spec) {
  const holder = new THREE.Group();
  const orient = new THREE.Group();
  const clone = spec.build();
  clone.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(clone);
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  clone.position.sub(center);
  orient.add(clone);
  holder.add(orient);
  holder.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
  return { holder, orient, w: Math.max(0.15, size.x), h: Math.max(0.15, size.y), t: Math.max(0.06, size.z) };
}

function makePart(holder, delay, baseY) {
  return { holder, baseY, delay, landed: false };
}

function finalizeParts(group, parts, instant) {
  for (const p of parts) {
    if (instant) {
      p.holder.visible = true;
      p.holder.position.y = p.baseY;
      p.landed = true;
    } else {
      p.holder.visible = false;
    }
  }
  const self = {
    group, parts, t: instant ? 10 : 0, done: !!instant, instant: !!instant,
    update(dt) {
      if (this.instant) return;
      this.t += dt;
      for (const p of this.parts) {
        const k = clamp((this.t - p.delay) / 0.36, 0, 1);
        if (k <= 0) continue;
        p.holder.visible = true;
        p.holder.position.y = p.baseY + (1 - easeOutCubic(k)) * 1.15;
        if (k >= 1 && !p.landed) {
          p.landed = true;
          p.holder.position.y = p.baseY;
          this.onSnap && this.onSnap(p);
        }
      }
      if (this.t > 3.2 && !this.done) this.done = true;
    },
  };
  return self;
}

/* ---------------------------------------------------------------- stack: flat objects piled up */
function buildStack(specs) {
  const group = new THREE.Group();
  const parts = [];
  const steps = [];
  let y = 0;
  const n = specs.length;
  specs.forEach((spec, i) => {
    const pc = makePiece(spec);
    const yaw = ((i * 37) % 11 - 5) * 0.035;
    const ox = (i === 0 ? 0 : (i % 2 ? 0.13 : -0.11)) * Math.min(1, pc.w * 1.4);
    const oz = (i === 0 ? 0 : ((i * 7) % 5 - 2) * 0.045);
    pc.orient.rotation.x = -Math.PI / 2;
    pc.holder.rotation.y = yaw;
    const top = y + pc.t;
    pc.holder.position.set(ox, y + pc.t / 2, oz);
    group.add(pc.holder);
    parts.push(makePart(pc.holder, i * 0.14, pc.holder.position.y));
    steps.push(new THREE.Vector3(ox, top, oz));
    y = top;
  });
  const s = finalizeParts(group, parts, false);
  s.play = {
    kind: 'tower',
    approach: new THREE.Vector3(-0.9, 0, 0.45),
    steps,
    jumpOff: new THREE.Vector3((steps[n - 1]?.x || 0) + 0.95, 0, 0.85),
  };
  return s;
}

/* ---------------------------------------------------------------- lean: flat base stack + one object leaning on its edge */
function buildLean(specs) {
  const group = new THREE.Group();
  const parts = [];
  // ramp piece: the object with the largest long side
  const sorted = specs.slice().sort((a, b) => {
    const la = Math.max(a.analysis?.worldW ?? 0.6, a.analysis?.worldH ?? 0.6);
    const lb = Math.max(b.analysis?.worldW ?? 0.6, b.analysis?.worldH ?? 0.6);
    return lb - la;
  });
  const rampSpec = sorted[0];
  const supportSpecs = sorted.slice(1);

  // support stack (laid flat) at the high end
  let ySup = 0;
  const supX = 0.18; // temporary, shifted after ramp geometry is known
  const supPositions = [];
  for (let i = 0; i < supportSpecs.length; i++) {
    const pc = makePiece(supportSpecs[i]);
    pc.orient.rotation.x = -Math.PI / 2;
    pc.holder.rotation.y = ((i * 29) % 9 - 4) * 0.04;
    const top = ySup + pc.t;
    supPositions.push({ pc, y: ySup + pc.t / 2, top, w: pc.w });
    ySup = top;
  }
  const Hsup = ySup;

  // ramp piece: stand on its long edge
  const rampPc = makePiece(rampSpec);
  const isWide = rampPc.w >= rampPc.h;
  const L = isWide ? rampPc.w : rampPc.h;
  const S = isWide ? rampPc.h : rampPc.w;
  if (isWide) rampPc.orient.rotation.z = Math.PI / 2; // long axis vertical
  const phi = Math.max(0.34, Math.acos(clamp(Hsup / Math.max(L, 0.2), 0.22, 0.94)));
  const run = L * Math.sin(phi);
  const Htop = L * Math.cos(phi);
  const Xlow = -(run * 0.55 + S * 0.25);
  rampPc.holder.rotation.z = -phi;
  rampPc.holder.position.set(Xlow + (L / 2) * Math.sin(phi), (L / 2) * Math.cos(phi), 0);
  group.add(rampPc.holder);
  parts.push(makePart(rampPc.holder, 0, rampPc.holder.position.y));

  // place support stack near the high end
  const supW = supPositions[0]?.w || 0.4;
  const Xsup = Xlow + run + supW * 0.28;
  supPositions.forEach((sp, i) => {
    sp.pc.holder.position.set(Xsup, sp.y, 0);
    group.add(sp.pc.holder);
    parts.push(makePart(sp.pc.holder, 0.14 + i * 0.14, sp.y));
  });

  const s = finalizeParts(group, parts, false);
  s.play = {
    kind: 'rail',
    L: run,
    H: Htop,
    W: Math.max(0.24, S * 0.45),
    approach: new THREE.Vector3(Xlow - 0.5, 0, 0.35),
    climbStart: new THREE.Vector3(Xlow, 0, 0),
    top: new THREE.Vector3(Xlow + run * 0.94, Htop * 0.94, 0),
    slideEnd: new THREE.Vector3(Xlow - run * 0.25, 0, 0),
  };
  s._rampLocal = { Xlow, run, Htop, S };
  return s;
}

/* ---------------------------------------------------------------- line: objects stood side by side like a fence / bridge */
function buildLine(specs) {
  const group = new THREE.Group();
  const parts = [];
  const pieces = specs.map((spec) => makePiece(spec));
  const stepW = pieces.map((pc) => pc.w);
  const gaps = pieces.map((pc, i) => (i === 0 ? 0 : (stepW[i - 1] + stepW[i]) * 0.5 * 0.86));
  const total = gaps.reduce((a, b) => a + b, 0);
  let x = -total / 2;
  const steps = [];
  pieces.forEach((pc, i) => {
    x += gaps[i];
    const yaw = (i % 2 ? 1 : -1) * 0.1 + ((i * 17) % 5 - 2) * 0.015;
    const lean = (i % 2 ? 1 : -1) * 0.06;
    pc.holder.rotation.set(0, yaw, lean);
    pc.holder.position.set(x, pc.h / 2, 0);
    group.add(pc.holder);
    parts.push(makePart(pc.holder, i * 0.14, pc.h / 2));
    steps.push(new THREE.Vector3(x, pc.h, 0));
  });
  const s = finalizeParts(group, parts, false);
  s.play = {
    kind: 'tower',
    approach: new THREE.Vector3(-total / 2 - 0.65, 0, 0.35),
    steps,
    jumpOff: new THREE.Vector3(total / 2 + 0.85, 0, 0.85),
  };
  return s;
}

/* ---------------------------------------------------------------- cradle: objects laid along a U-shaped trough (v4 rhythm) */
function buildCradle(specs) {
  const group = new THREE.Group();
  const parts = [];
  const pieces = specs.map((spec) => makePiece(spec));
  const n = pieces.length;
  const total = Math.max(0.9, pieces.reduce((a, pc) => a + pc.w, 0) * 0.86);
  const half = total / 2;
  const armH = 0.20 + Math.min(0.26, total * 0.11);
  const curveY = (x) => armH * Math.pow(x / Math.max(0.4, half), 2);
  const steps = [];
  pieces.forEach((pc, i) => {
    const u = n === 1 ? 0 : (i / (n - 1)) * 2 - 1;
    const x = u * half;
    const slope = (2 * armH * x) / Math.pow(Math.max(0.4, half), 2);
    const tilt = -Math.atan(slope);
    const y = curveY(x);
    // lie flat like cushions stacked in a trough, each tilted to follow the U curve
    pc.orient.rotation.x = -Math.PI / 2;
    const yaw = (((i * 23) % 7) - 3) * 0.03;
    pc.holder.rotation.set(0, yaw, tilt);
    pc.holder.position.set(x, y + pc.t / 2 + 0.012, i % 2 ? 0.045 : -0.045);
    group.add(pc.holder);
    parts.push(makePart(pc.holder, i * 0.14, pc.holder.position.y));
    steps.push(new THREE.Vector3(x, y + pc.t, 0));
  });
  const s = finalizeParts(group, parts, false);
  s.play = {
    kind: 'tower',
    approach: new THREE.Vector3(-half - 0.65, 0, 0.4),
    steps,
    jumpOff: new THREE.Vector3(half + 0.9, 0, 0.9),
  };
  return s;
}

/* ---------------------------------------------------------------- public API */
export function buildStructures(specs, palette, scene, bodies = [], opts = {}) {
  if (!specs || specs.length < 3) return [];
  const { type, scores } = opts.type ? { type: opts.type, scores: { [opts.type]: 1 } } : computeStructureType(specs);
  if (!type) return [];
  const slot = opts.slot || chooseSlot(SLOT_BASE[type] || SLOT_BASE.cradle, bodies);
  const len = Math.hypot(slot.x, slot.z) || 1;
  const dx = slot.x / len, dz = slot.z / len;
  const rotY = opts.rotY ?? Math.atan2(-dz, dx);
  const instant = !!opts.instant;

  let s;
  if (type === 'cradle') s = buildCradle(specs);
  else if (type === 'lean') s = buildLean(specs);
  else if (type === 'line') s = buildLine(specs);
  else s = buildStack(specs);
  s.type = type;
  s.score = scores[type] ?? 1;
  s.parts.forEach((p) => { p.delay = p.delay + 0; });
  if (instant) {
    s.instant = true; s.done = true; s.t = 10;
    s.parts.forEach((p) => { p.holder.visible = true; p.holder.position.y = p.baseY; p.landed = true; });
  }
  s.group.position.set(slot.x, 0, slot.z);
  s.group.rotation.y = rotY;
  if (type === 'lean' && s._rampLocal) {
    const { Xlow, run, Htop, S } = s._rampLocal;
    const up = new THREE.Vector3(0, 1, 0);
    const lowW = new THREE.Vector3(Xlow, 0, 0).applyAxisAngle(up, rotY).add(s.group.position);
    s.ramp = {
      low: { x: lowW.x, z: lowW.z },
      dir: { x: dx, z: dz },
      length: run,
      width: Math.max(0.24, S * 0.45),
      height: Htop,
    };
  }
  scene.add(s.group);
  return [s];
}

export function disposeStructures(list, scene) {
  for (const s of list) {
    scene.remove(s.group);
    s.group.traverse((o) => {
      if (o.isMesh) {
        if (o.geometry) o.geometry.dispose();
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        mats.forEach((m) => {
          if (!m) return;
          if (m.map && m.map.isCanvasTexture) m.map.dispose();
          m.dispose();
        });
      }
    });
  }
}

/* ================================================================== v4.1 U-track cradle rest — exact concept-sheet cradle
   Sleek, low, elongated curved trough modelled on the cradle beside the leftmost seed in the concept sheet:
     · a soft dished floor inside a slim shell (thin walls, thin base)
     · the back wall rises into two rounded ears with a smooth concave saddle between them
     · the front lip stays low, the ends sweep around with rounded corners
   v5: warm light-gray matte ceramic (#d2cdc5) — under RoomEnvironment the INNER walls read bright
   and soft, never as harsh dark gray shadow. It is a fixed piece of the room ONLY — never a fake
   preset structure-spawn button; every structure the pet builds from fed objects is assembled
   solely from the user's captured objects. */
function roundedRectLoop(A, B, Rc, step) {
  // closed loop of the wall centre line in the XZ plane: { x, z, nx, nz } with outward normals
  const pts = [];
  const push = (x, z, nx, nz) => pts.push({ x, z, nx, nz });
  const nStraight = Math.max(2, Math.round((2 * (A - Rc)) / step));
  const nArc = Math.max(4, Math.round((Math.PI / 2 * Rc) / step));
  // front straight (+z): x from -(A-Rc) → +(A-Rc)
  for (let i = 0; i < nStraight; i++) {
    const x = lerp(-(A - Rc), A - Rc, i / nStraight);
    push(x, B, 0, 1);
  }
  // front-right corner arc: 90° → 0°
  for (let i = 0; i < nArc; i++) {
    const a = Math.PI / 2 * (1 - i / nArc);
    push((A - Rc) + Math.cos(a) * Rc, (B - Rc) + Math.sin(a) * Rc, Math.cos(a), Math.sin(a));
  }
  // right straight: z from B-Rc → -(B-Rc)
  for (let i = 0; i < nStraight; i++) {
    const z = lerp(B - Rc, -(B - Rc), i / nStraight);
    push(A, z, 1, 0);
  }
  // back-right corner arc: 0° → -90°
  for (let i = 0; i < nArc; i++) {
    const a = -Math.PI / 2 * (i / nArc);
    push((A - Rc) + Math.cos(a) * Rc, -(B - Rc) + Math.sin(a) * Rc, Math.cos(a), Math.sin(a));
  }
  // back straight (-z): x from +(A-Rc) → -(A-Rc)
  for (let i = 0; i < nStraight; i++) {
    const x = lerp(A - Rc, -(A - Rc), i / nStraight);
    push(x, -B, 0, -1);
  }
  // back-left corner arc: -90° → -180°
  for (let i = 0; i < nArc; i++) {
    const a = -Math.PI / 2 - (Math.PI / 2) * (i / nArc);
    push(-(A - Rc) + Math.cos(a) * Rc, -(B - Rc) + Math.sin(a) * Rc, Math.cos(a), Math.sin(a));
  }
  // left straight: z from -(B-Rc) → +(B-Rc)
  for (let i = 0; i < nStraight; i++) {
    const z = lerp(-(B - Rc), B - Rc, i / nStraight);
    push(-A, z, -1, 0);
  }
  // front-left corner arc: 180° → 90°
  for (let i = 0; i < nArc; i++) {
    const a = Math.PI - (Math.PI / 2) * (i / nArc);
    push(-(A - Rc) + Math.cos(a) * Rc, (B - Rc) + Math.sin(a) * Rc, Math.cos(a), Math.sin(a));
  }
  return pts;
}

export function buildRestCradle(scene, opts = {}) {
  const L = opts.length ?? 1.02;       // outer length (x)
  const D = opts.depth ?? 0.44;        // outer depth (z)
  const T = opts.wall ?? 0.072;        // slim wall thickness
  const H = opts.earHeight ?? 0.43;    // tall rounded ears on the back wall
  const HEnd = opts.endHeight ?? 0.175; // saddle valley
  const HFront = opts.frontHeight ?? 0.13; // low front lip
  const F = opts.floorTop ?? 0.050;    // floor top
  const RcOuter = opts.corner ?? 0.13; // plan corner radius (outer)

  const Ao = L / 2, Bo = D / 2;
  const A = Ao - T / 2, B = Bo - T / 2; // wall centre-line half extents
  const Rc = Math.max(0.03, RcOuter - T / 2);
  const rt = T / 2;

  // wall-height field around the rim: back wall = deep U-saddle rising into two rounded ears near the ends,
  // front lip stays low (only lifting a little toward the ears so the corners wrap up like the sheet)
  const rise = (t) => Math.pow(Math.sin(clamp((t - 0.20) / 0.46, 0, 1) * Math.PI / 2), 1.4);
  const backH = (u) => HEnd + (H - HEnd) * rise(Math.abs(u));
  const frontH = (u) => HFront + 0.055 * Math.pow(rise(Math.abs(u)), 1.5);

  const loop = roundedRectLoop(A, B, Rc, 0.022);
  const n = loop.length;
  const arcSteps = 7; // rim round-over segments
  const prof = 2 + (arcSteps + 1); // inner bottom + arc + outer bottom
  const pos = new Float32Array(n * prof * 3);
  const idx = [];
  for (let i = 0; i < n; i++) {
    const { x, z, nx, nz } = loop[i];
    const k = clamp((B - z) / (2 * B), 0, 1); // 0 at front lip → 1 at back wall
    const ss = k * k * (3 - 2 * k);
    const u = clamp(x / A, -1, 1);
    const h = lerp(frontH(u), backH(u), ss);
    let o = i * prof * 3;
    // inner bottom (slightly below the floor top so it is buried in the dished floor)
    pos[o] = x; pos[o + 1] = F - 0.006; pos[o + 2] = z; o += 3;
    // rounded rim: half-round over the wall thickness, from the inner face over to the outer face
    const cx = x + nx * rt, cz = z + nz * rt, cy = h - rt;
    for (let s = 0; s <= arcSteps; s++) {
      const a = Math.PI * (1 - s / arcSteps);
      const c = Math.cos(a), sn = Math.sin(a);
      pos[o] = cx + c * nx * rt; pos[o + 1] = cy + sn * rt; pos[o + 2] = cz + c * nz * rt; o += 3;
    }
    // outer bottom
    pos[o] = x + nx * T; pos[o + 1] = 0; pos[o + 2] = z + nz * T;
  }
  for (let i = 0; i < n; i++) {
    const i2 = (i + 1) % n;
    for (let j = 0; j < prof - 1; j++) {
      const a = i * prof + j, b = i2 * prof + j, c = i2 * prof + j + 1, d = i * prof + j + 1;
      idx.push(a, b, c, a, c, d);
    }
  }
  const shellGeo = new THREE.BufferGeometry();
  shellGeo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  shellGeo.setIndex(idx);
  shellGeo.computeVertexNormals();

  // dished floor: a rounded-rectangle grid whose height dips in the middle and rises gently into the walls
  const NX = 48, NZ = 24;
  const fA = Ao - 0.004, fB = Bo - 0.004, fR = Math.max(0.02, RcOuter - 0.004);
  const dish = opts.dish ?? 0.055;
  const fPos = new Float32Array((NX + 1) * (NZ + 1) * 3);
  const fIdx = [];
  const dishY = (x, z) => {
    const ex = Math.pow(Math.abs(x) / Ao, 2.2);
    const eb = Math.pow(Math.max(0, -z) / Bo, 2.2);
    const ef = Math.pow(Math.max(0, z) / Bo, 2.2);
    return F + dish * (0.50 * ex + 0.68 * eb + 0.08 * ef);
  };
  for (let j = 0; j <= NZ; j++) {
    for (let i = 0; i <= NX; i++) {
      let x = lerp(-fA, fA, i / NX), z = lerp(-fB, fB, j / NZ);
      const qx = Math.abs(x) - (fA - fR), qz = Math.abs(z) - (fB - fR);
      if (qx > 0 && qz > 0) {
        const l = Math.hypot(qx, qz);
        if (l > fR) { const s = fR / l; x = Math.sign(x) * ((fA - fR) + qx * s); z = Math.sign(z) * ((fB - fR) + qz * s); }
      }
      const o = (j * (NX + 1) + i) * 3;
      fPos[o] = x; fPos[o + 1] = dishY(x, z); fPos[o + 2] = z;
    }
  }
  for (let j = 0; j < NZ; j++) {
    for (let i = 0; i < NX; i++) {
      const a = j * (NX + 1) + i, b = a + 1, c = a + NX + 1, d = c + 1;
      fIdx.push(a, c, b, b, c, d);
    }
  }
  const floorGeo = new THREE.BufferGeometry();
  floorGeo.setAttribute('position', new THREE.BufferAttribute(fPos, 3));
  floorGeo.setIndex(fIdx);
  floorGeo.computeVertexNormals();

  const mat = new THREE.MeshStandardMaterial({ color: '#d2cdc5', roughness: 0.95, metalness: 0, side: THREE.DoubleSide });
  applyClay(mat, { roughness: 0.95, bumpScale: 0.006, createToonTwin: true });
  const shell = new THREE.Mesh(shellGeo, mat);
  shell.castShadow = true; shell.receiveShadow = true;
  const floor = new THREE.Mesh(floorGeo, mat);
  floor.castShadow = false; floor.receiveShadow = true;

  // thin base slab under the floor so the trough sits solid on the studio floor
  const baseShape = new THREE.Shape();
  {
    const w = Ao - 0.014, d = Bo - 0.014, r = Math.max(0.02, RcOuter - 0.014);
    baseShape.moveTo(-w + r, -d);
    baseShape.lineTo(w - r, -d);
    baseShape.quadraticCurveTo(w, -d, w, -d + r);
    baseShape.lineTo(w, d - r);
    baseShape.quadraticCurveTo(w, d, w - r, d);
    baseShape.lineTo(-w + r, d);
    baseShape.quadraticCurveTo(-w, d, -w, d - r);
    baseShape.lineTo(-w, -d + r);
    baseShape.quadraticCurveTo(-w, -d, -w + r, -d);
  }
  const bev = 0.014;
  const baseGeo = new THREE.ExtrudeGeometry(baseShape, {
    depth: Math.max(0.01, F - 2 * bev), bevelEnabled: true, bevelThickness: bev, bevelSize: bev, bevelSegments: 4, curveSegments: 12,
  });
  baseGeo.rotateX(-Math.PI / 2);
  baseGeo.translate(0, bev, 0);
  const base = new THREE.Mesh(baseGeo, mat);
  base.castShadow = true; base.receiveShadow = true;

  const g = new THREE.Group();
  g.add(shell, floor, base);
  const p = opts.position || { x: 0.83, z: 0.20 };
  g.position.set(p.x, 0, p.z);
  g.rotation.y = opts.rotY ?? -0.80;
  scene.add(g);
  return { group: g, mesh: shell, width: L, height: H, depth: D, type: 'restCradle', update() {} };
}
