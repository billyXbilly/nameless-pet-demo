import * as THREE from 'three';
import { clamp, easeOutCubic, lerp, softenHex, darkenHex, lightenHex } from './utils.js';

const SLOTS = {
  rail: { x: 2.15, z: 0.25 },
  bumper: { x: -2.15, z: 0.4 },
  tower: { x: 0.1, z: -2.5 },
};

function matte(color, roughness = 0.92) {
  return new THREE.MeshStandardMaterial({ color, roughness, metalness: 0, flatShading: true });
}

function enableShadows(group) {
  group.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
  return group;
}

/* ---------------------------------------------------------------
   Decide which 1–2 structures the collected objects call for
--------------------------------------------------------------- */
export function computeStructureTypes(objects) {
  let round = 0, elastic = 0, soft = 0, long = 0, angular = 0, heavy = 0, round2 = 0, long2 = 0;
  for (const o of objects) {
    if (o.shape === 'round' || (o.roundness ?? 0) > 0.6) round++;
    if (o.shape === 'round') round2++;
    if (o.shape === 'long') long2++;
    if ((o.elasticity ?? 0) > 0.5) elastic++;
    if ((o.softness ?? 0) > 0.6) soft++;
    if (o.shape === 'long' || (o.length ?? 0) > 0.5) long++;
    if (o.shape === 'angular' || (o.spikiness ?? 0) > 0.3) angular++;
    if ((o.mass ?? 0) >= 1.0) heavy++;
  }
  const scores = {
    rail: round2 * 2.2 + round * 0.8 + long2 * 0.4 - 0.35,
    bumper: elastic * 2.0 + soft * 1.3 - 0.3,
    tower: long * 1.5 + angular * 0.9 + heavy * 0.9 + 0.25,
  };
  const ranked = Object.entries(scores).sort((a, b) => b[1] - a[1]);
  const picked = [ranked[0][0]];
  if (objects.length >= 3 && ranked[1][1] >= 1.2) picked.push(ranked[1][0]);
  // heavy-only piles still get something to climb
  if (!picked.length) picked.push('tower');
  return { types: picked, scores, traits: { round, elastic, soft, long, angular, heavy } };
}

/* ---------------------------------------------------------------
   Build one structure at its slot
--------------------------------------------------------------- */
function chooseSlot(base, out, bodies) {
  const cands = [[0, 0], [0.8, 0], [-0.8, 0], [0, 0.8], [0, -0.8], [0.7, 0.7], [-0.7, 0.7], [0.7, -0.7], [-0.7, -0.7]];
  let best = null, bestScore = -1e9;
  for (const [ox, oz] of cands) {
    const x = base.x + ox, z = base.z + oz;
    if (Math.hypot(x, z) > 2.75) continue;
    let score = Math.min(2.2, Math.hypot(x, z)) * 0.35; // prefer breathing room from the pet's home
    for (const b of bodies) {
      const d = Math.hypot(x - b.x, z - b.z) - b.r;
      score += Math.min(d, 1.3) * 1.4; // stay clear of dropped objects
    }
    for (const s of out) {
      const d = Math.hypot(x - s.group.position.x, z - s.group.position.z);
      score += Math.min(d, 2.4) * 1.6;
    }
    if (score > bestScore) { bestScore = score; best = { x, z }; }
  }
  return best || { x: base.x, z: base.z };
}

export function buildStructures(objects, palette, scene, bodies = []) {
  const { types, scores } = computeStructureTypes(objects);
  const out = [];
  for (const type of types) {
    const slot = chooseSlot(SLOTS[type], out, bodies);
    let s;
    if (type === 'rail') s = buildRail(slot, palette);
    else if (type === 'bumper') s = buildBumper(slot, palette);
    else s = buildTower(slot, palette);
    s.type = type;
    s.score = scores[type];
    s.t = 0;
    s.done = false;
    s.group.position.set(slot.x, 0, slot.z);
    s.group.rotation.y = s.rotY ?? 0;
    scene.add(s.group);
    out.push(s);
  }
  return out;
}

function makeParts(group, parts, delayStep = 0.16) {
  const list = [];
  parts.forEach((mesh, i) => {
    list.push({ mesh, baseY: mesh.position.y, delay: i * delayStep, landed: false });
    mesh.visible = false;
  });
  return list;
}

function buildRail(slot, pal) {
  const L = 2.3, W = 0.62, H = 0.95;
  const group = new THREE.Group();
  const dirX = slot.x, dirZ = slot.z;
  const len = Math.hypot(dirX, dirZ);
  const dx = dirX / len, dz = dirZ / len;
  const rotY = Math.atan2(-dz, dx); // local +x points outward (uphill)

  const deckCol = softenHex(pal.main, 0.45, '#efe0c8');
  const supCol = softenHex(pal.secondary, 0.25, '#d8b78f');
  const railCol = softenHex(pal.accent, 0.1, '#e8a37d');
  const deckMat = matte(deckCol, 0.88);
  const supMat = matte(supCol, 0.9);
  const railMat = matte(railCol, 0.8);

  const slope = Math.atan2(H, L);
  const deckLen = Math.hypot(L, H);
  const deck = new THREE.Mesh(new THREE.BoxGeometry(deckLen, 0.075, W), deckMat);
  deck.position.set(0, H / 2 + 0.05, 0);
  deck.rotation.z = slope;
  group.add(deck);
  // side rails (groove)
  for (const side of [-1, 1]) {
    const rail = new THREE.Mesh(new THREE.BoxGeometry(deckLen * 1.02, 0.11, 0.075), railMat);
    rail.position.set(0, H / 2 + 0.145, side * (W / 2 - 0.02));
    rail.rotation.z = slope;
    group.add(rail);
  }
  // stripes on the deck (visual rhythm)
  const stripeMat = matte(lightenHex(railCol, 0.2), 0.9);
  for (let i = 0; i < 4; i++) {
    const u = (i + 0.5) / 4;
    const s = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.02, W * 0.72), stripeMat);
    s.position.set(-L / 2 + u * L, H * u + 0.095, 0);
    s.rotation.z = slope;
    group.add(s);
  }
  const supHigh = new THREE.Mesh(new THREE.BoxGeometry(0.34, H, W * 0.86), supMat);
  supHigh.position.set(L / 2 - 0.3, H / 2, 0);
  const supMid = new THREE.Mesh(new THREE.BoxGeometry(0.2, H * 0.52, W * 0.86), supMat);
  supMid.position.set(0.12, H * 0.26, 0);
  const supLow = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.16, W * 0.92), supMat);
  supLow.position.set(-L / 2 + 0.1, 0.08, 0);
  const cap = new THREE.Mesh(new THREE.SphereGeometry(0.11, 8, 6), railMat);
  cap.position.set(L / 2 - 0.05, H + 0.14, 0);
  group.add(supHigh, supMid, supLow, cap);
  enableShadows(group);

  const parts = makeParts(group, [supLow, supMid, supHigh, deck, group.children[1], group.children[2], ...group.children.filter((c) => c.material === stripeMat), cap], 0.12);

  const lowWorld = { x: slot.x - dx * (L / 2), z: slot.z - dz * (L / 2) };
  const ramp = {
    low: lowWorld, dir: { x: dx, z: dz }, length: L, width: W * 0.66, height: H * 0.985,
  };
  // play path in local coords (u along slope from low to high)
  const localPoint = (u, heightOffset = 0) => new THREE.Vector3(-L / 2 + u * L, (H * clamp(u, 0, 1)) + heightOffset, 0);
  return {
    group, parts, rotY, ramp,
    play: {
      kind: 'rail', L, H, W,
      approach: localPoint(-0.28, 0),
      climbStart: localPoint(0.04),
      top: localPoint(0.94),
      slideEnd: localPoint(-0.32),
    },
    update(dt) {
      this.t += dt;
      for (const p of this.parts) {
        const k = clamp((this.t - p.delay) / 0.36, 0, 1);
        if (k <= 0) continue;
        p.mesh.visible = true;
        p.mesh.position.y = p.baseY + (1 - easeOutCubic(k)) * 1.15;
        if (k >= 1 && !p.landed) { p.landed = true; this.onSnap && this.onSnap(p); }
      }
      if (this.t > 3 && !this.done) this.done = true;
    },
  };
}

function buildBumper(slot, pal) {
  const group = new THREE.Group();
  const baseCol = softenHex(pal.secondary, 0.2, '#d8b78f');
  const padCol = softenHex(pal.accent, 0.08, '#e8a37d');
  const springCol = softenHex(pal.main, 0.3, '#efe0c8');
  const baseMat = matte(baseCol, 0.9);
  const padMat = matte(padCol, 0.75);
  const springMat = matte(springCol, 0.7);

  const base = new THREE.Mesh(new THREE.BoxGeometry(1.2, 0.16, 1.2), baseMat);
  base.position.y = 0.08;
  group.add(base);
  // corner springs
  const springs = [];
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    const coil = new THREE.Mesh(new THREE.TorusGeometry(0.075, 0.026, 6, 12), springMat);
    coil.rotation.x = Math.PI / 2;
    coil.position.set(sx * 0.43, 0.3, sz * 0.43);
    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.24, 6), springMat);
    post.position.set(sx * 0.43, 0.26, sz * 0.43);
    const coil2 = coil.clone(); coil2.position.y = 0.4;
    group.add(post, coil, coil2);
    springs.push(coil, coil2);
  }
  const padGroup = new THREE.Group();
  const pad = new THREE.Mesh(new THREE.BoxGeometry(0.98, 0.12, 0.98), padMat);
  pad.position.y = 0.0;
  const dome = new THREE.Mesh(new THREE.SphereGeometry(0.3, 12, 8), matte(lightenHex(padCol, 0.18), 0.7));
  dome.scale.set(1, 0.35, 1);
  dome.position.y = 0.1;
  const button = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.13, 0.06, 10), matte(springCol, 0.7));
  button.position.y = 0.17;
  padGroup.add(pad, dome, button);
  padGroup.position.y = 0.56;
  group.add(padGroup);
  enableShadows(group);

  const parts = makeParts(group, [base, ...springs, padGroup], 0.09);
  const self = {
    group, parts, rotY: 0.2, padGroup,
    play: {
      kind: 'bumper',
      approach: new THREE.Vector3(-0.95, 0, 0.5),
      pad: new THREE.Vector3(0, 0.62, 0),
    },
    springT: 0,
    hit() { this.springT = 0.0001; },
    update(dt) {
      this.t += dt;
      for (const p of this.parts) {
        const k = clamp((this.t - p.delay) / 0.36, 0, 1);
        if (k <= 0) continue;
        p.mesh.visible = true;
        p.mesh.position.y = p.baseY + (1 - easeOutCubic(k)) * 1.15;
        if (k >= 1 && !p.landed) { p.landed = true; this.onSnap && this.onSnap(p); }
      }
      if (this.springT > 0) {
        this.springT += dt;
        const k = this.springT / 0.55;
        if (k >= 1) { this.springT = 0; this.padGroup.position.y = 0.56; this.padGroup.scale.set(1, 1, 1); }
        else {
          const wob = Math.sin(k * Math.PI * 3) * (1 - k);
          this.padGroup.position.y = 0.56 - wob * 0.22;
          this.padGroup.scale.set(1 + wob * 0.08, 1 - wob * 0.14, 1 + wob * 0.08);
        }
      }
      if (this.t > 3 && !this.done) this.done = true;
    },
  };
  return self;
}

function buildTower(slot, pal) {
  const group = new THREE.Group();
  const woodCol = softenHex(pal.main, 0.4, '#efe0c8');
  const blockCols = [
    softenHex(pal.secondary, 0.15, '#d8b78f'),
    softenHex(pal.accent, 0.1, '#e8a37d'),
    softenHex(pal.main, 0.3, '#efe0c8'),
  ];
  const stepH = 0.36, stepD = 0.56, stepZ = 1.0;
  const partsMeshes = [];
  for (let i = 0; i < 3; i++) {
    const h = stepH * (i + 1);
    const step = new THREE.Mesh(new THREE.BoxGeometry(stepD, h, stepZ), matte(blockCols[i], 0.9));
    step.position.set(-0.62 + i * stepD, h / 2, 0);
    group.add(step);
    partsMeshes.push(step);
  }
  // leaning plank from the ground up to the top step
  const plankLen = Math.hypot(1.9, 1.08);
  const plank = new THREE.Mesh(new THREE.BoxGeometry(plankLen, 0.07, 0.48), matte(woodCol, 0.88));
  plank.position.set(-0.62 - 0.55, 0.54, 0.34);
  plank.rotation.z = Math.atan2(1.08, 1.6);
  plank.rotation.y = 0.0;
  group.add(plank);
  partsMeshes.push(plank);
  // little flag on top
  const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.025, 0.5, 5), matte('#8d7a64', 0.9));
  pole.position.set(0.5, stepH * 3 + 0.25, -0.3);
  const flag = new THREE.Mesh(new THREE.ConeGeometry(0.1, 0.26, 4), matte(pal.accent, 0.8));
  flag.position.set(0.5, stepH * 3 + 0.42, -0.22);
  flag.rotation.z = -Math.PI / 2;
  flag.rotation.y = 0.3;
  group.add(pole, flag);
  partsMeshes.push(pole, flag);
  enableShadows(group);

  const parts = makeParts(group, partsMeshes, 0.12);
  const topY = stepH * 3;
  return {
    group, parts, rotY: 0.12,
    play: {
      kind: 'tower',
      approach: new THREE.Vector3(-1.25, 0, 0.35),
      steps: [
        new THREE.Vector3(-0.62, stepH, 0.34),
        new THREE.Vector3(-0.06, stepH * 2, 0.34),
        new THREE.Vector3(0.5, topY, 0.34),
      ],
      jumpOff: new THREE.Vector3(1.55, 0, 1.25),
    },
    update(dt) {
      this.t += dt;
      for (const p of this.parts) {
        const k = clamp((this.t - p.delay) / 0.36, 0, 1);
        if (k <= 0) continue;
        p.mesh.visible = true;
        p.mesh.position.y = p.baseY + (1 - easeOutCubic(k)) * 1.15;
        if (k >= 1 && !p.landed) { p.landed = true; this.onSnap && this.onSnap(p); }
      }
      if (this.t > 3 && !this.done) this.done = true;
    },
  };
}

export function disposeStructures(list, scene) {
  for (const s of list) {
    scene.remove(s.group);
    s.group.traverse((o) => {
      if (o.isMesh) {
        o.geometry.dispose();
        if (Array.isArray(o.material)) o.material.forEach((m) => m.dispose());
        else o.material.dispose();
      }
    });
  }
}
