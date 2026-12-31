import * as THREE from 'three';
import { clamp, lerp, easeOutCubic } from './utils.js';
import { toonMat, toonTex } from './clay.js';
import { registerCanvasRedraw } from './utils.js';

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
          m.dispose();
        });
      }
    });
  }
}


/* ================================================================== v6 U-shaped cradle (Andrew v6 pixel sheet)
   Mint quilted U-trough on a warm wooden bench base:
     · the trough is a thick slab bent into a U along its length (ExtrudeGeometry of the top/bottom curve),
       mint green with a repeating dot-grid quilt texture (NearestFilter)
     · wooden rail + 4 chunky legs underneath
   It is a fixed room prop. The pet can walk to it and snuggle into the dip (pet hook `getCradle`).
   Returns geometry info: centre, local→world transform, dip surface height (topY) and the entry spot. */

function cradleTileCanvas() {
  const S = 16;
  const cv = document.createElement('canvas');
  cv.width = S; cv.height = S;
  const ctx = cv.getContext('2d');
  const paint = () => {
    ctx.fillStyle = '#A6D1A3';
    ctx.fillRect(0, 0, S, S);
    // quilt seam (darker line along two edges) + a soft highlight row
    ctx.fillStyle = '#8CBF92';
    ctx.fillRect(0, 0, S, 1); ctx.fillRect(0, 0, 1, S);
    ctx.fillStyle = '#BFE0B8';
    ctx.fillRect(1, 1, S - 1, 1); ctx.fillRect(1, 1, 1, S - 1);
    // one stray lighter square (hand-made quilt)
    ctx.fillStyle = '#B5DAB0';
    ctx.fillRect(6, 6, 4, 4);
  };
  paint();
  return { cv, paint };
}

export function buildRestCradle(scene, opts = {}) {
  const L = opts.length ?? 1.62;      // outer length (local x)
  const D = opts.depth ?? 0.56;       // outer depth (local z)
  const T = opts.thick ?? 0.125;      // slab thickness (chunky dot)
  const topY = opts.topY ?? 0.30;     // top-surface height at the dip centre
  const rise = opts.rise ?? 0.42;     // each end rises this much above the dip (parabola)
  const half = L / 2;
  const N = 26;

  // centre line c(u) = (u*half, topY - T/2 + rise*u²), normal n(u) from tangent
  const topPts = [], botPts = [];
  const cy = (u) => topY - T / 2 + rise * u * u;
  for (let i = 0; i <= N; i++) {
    const u = -1 + (2 * i) / N;
    const x = u * half, y = cy(u);
    const tx = half, ty = 2 * rise * u;
    const tl = Math.hypot(tx, ty) || 1;
    const nx = -ty / tl, ny = tx / tl; // upward-ish normal
    topPts.push([x + nx * T / 2, y + ny * T / 2]);
    botPts.push([x - nx * T / 2, y - ny * T / 2]);
  }
  const shape = new THREE.Shape();
  shape.moveTo(topPts[0][0], topPts[0][1]);
  for (let i = 1; i <= N; i++) shape.lineTo(topPts[i][0], topPts[i][1]);
  // rounded end caps: small arc from top end to bottom end
  for (let i = N; i >= 0; i--) shape.lineTo(botPts[i][0], botPts[i][1]);
  shape.closePath();

  const bev = 0.022;
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: D - 2 * bev, bevelEnabled: true, bevelThickness: bev, bevelSize: bev, bevelSegments: 1, curveSegments: 4, steps: 1,
  });
  geo.translate(0, 0, -(D - 2 * bev) / 2);

  const tile = cradleTileCanvas();
  const mintTex = toonTex(tile.cv, { repeat: [5.2, 5.2] });
  registerCanvasRedraw(() => { tile.paint(); mintTex.needsUpdate = true; });
  const mintMat = toonMat({ color: '#ffffff', map: mintTex });
  const trough = new THREE.Mesh(geo, mintMat);
  trough.castShadow = true; trough.receiveShadow = true;

  // wooden bench frame under the trough
  const woodRailMat = toonMat({ color: '#E9A962' });
  const woodLegMat = toonMat({ color: '#D38F4C' });
  const g = new THREE.Group();
  g.add(trough);
  const railY = 0.20;
  const rail = new THREE.Mesh(new THREE.BoxGeometry(L * 0.80, 0.075, D * 0.74), woodRailMat);
  rail.position.y = railY;
  rail.castShadow = true;
  g.add(rail);
  const legH = railY - 0.0375 + 0.04;
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const leg = new THREE.Mesh(new THREE.BoxGeometry(0.115, legH, 0.115), woodLegMat);
      leg.position.set(sx * L * 0.33, legH / 2, sz * D * 0.33);
      leg.castShadow = true;
      g.add(leg);
    }
  }

  const p = opts.position || { x: 1.30, z: 0.04 };
  const rotY = opts.rotY ?? -0.30;
  g.position.set(p.x, 0, p.z);
  g.rotation.y = rotY;
  scene.add(g);

  const c = Math.cos(rotY), s = Math.sin(rotY);
  const toWorld = (lx, lz) => ({ x: p.x + lx * c + lz * s, z: p.z - lx * s + lz * c });

  return {
    group: g, mesh: trough, width: L, height: topY + rise, depth: D, type: 'restCradle',
    topY, rise, halfLen: half,
    center: { x: p.x, z: p.z },
    toWorld,
    // where the pet stands before hopping in (in front of the low side of the trough, toward the room centre)
    entry: (() => { const w = toWorld(0, D / 2 + 0.36); return w; })(),
    // a point on the dip surface for a given local x (for the pet's sleep spot)
    floorAt: (u) => topY + rise * u * u,
    update() {},
  };
}
