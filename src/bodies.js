import * as THREE from 'three';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { clamp, lumpNoise, mulberry32 } from './utils.js';

/* ================================================================== v7 matte-clay creature bodies (4 kinds, with tiny stubby limbs)
   Primary visual source of truth = the v4 matte-clay concept sheets WITH stubby limbs:
     `downloads/v4-concept-2-pebble.png` (blue flat pebble + 4 tiny legs, two-slab gap shelter)
     `downloads/v4-concept-3-block.png`  (sage rounded monolith + 2 tiny arms + 2 short legs, stairs)
     `downloads/v4-concept-1-seed.png`   (cream smooth teardrop seed + 2 short feet, U cradle)
   and the v7 sheet for the 4th quirky option:
     `downloads/v7-clay-alt-3-grain.png` (mustard 3-segment curved grain, C-arc shelter)

   Order (user's favourites first): 0 blue_pebble (default) · 1 green_block · 2 yellow_grain · 3 cream_seed

   Every body is a star-shaped surface r(dir) from softly-beveled half-spaces (a p-norm smooth polytope)
   so it reads as hand-pressed matte clay — NO flat-shaded triangles, NO stripes, NO outlines.
   The same surface() function drives the mesh, the flush 2D face patch and the embedded evolution
   anchors. Tiny limbs are separate little clay nubs defined per kind in `limbs` (pivot frame). */

export const CLAY_KINDS = [
  {
    id: 'blue_pebble', name: '파란 넙적이', short: '파랑', color: '#8A9EB0',
    shelter: 'gap_slab', shelterName: '틈 쉼터',
  },
  {
    id: 'green_block', name: '초록 각돌', short: '초록', color: '#A3AF97',
    shelter: 'stairs', shelterName: '계단 쉼터',
  },
  {
    id: 'yellow_grain', name: '노란 마디', short: '노랑', color: '#E0C58A',
    shelter: 'c_arc', shelterName: 'C 곡선 쉼터',
  },
  {
    id: 'cream_seed', name: '크림 씨앗', short: '크림', color: '#E6DCCB',
    shelter: 'u_cradle', shelterName: 'U자 홈',
  },
];

export const KIND_COUNT = CLAY_KINDS.length;

/* v8.3 (Mash P0 #2): the three friends that have a real `.glb` model (Pebble · Blocky · Seed).
   The 4th procedural body (yellow_grain, index 2) has no model, so it is kept out of the opening,
   the top-left switcher, "New" generation cycling and battle opponents — the game stays 3-kind everywhere. */
export const FRIEND_KINDS = [0, 1, 3];

/* ---------------------------------------------------------------- helpers */
const PHI = (1 + Math.sqrt(5)) / 2;

let _unitGeo = null;
function unitSphereGeo() {
  if (_unitGeo) return _unitGeo;
  let g = new THREE.IcosahedronGeometry(1, 4); // 2562 verts / 5120 tris, indexed
  g.deleteAttribute('uv');
  g.deleteAttribute('normal');
  g = mergeVertices(g, 1e-4);
  g.computeVertexNormals();
  _unitGeo = g;
  return g;
}

function norm(v) { return v.clone().normalize(); }

// p-norm soft polytope: half-spaces n·x <= p, exponent k (bigger = crisper facets, smaller = rounder)
function softPolytopeR(planes, k, d) {
  let s = 0;
  for (let i = 0; i < planes.length; i++) {
    const pl = planes[i];
    const dot = pl.n.x * d.x + pl.n.y * d.y + pl.n.z * d.z;
    if (dot > 0) s += Math.pow(dot / pl.p, k);
  }
  if (s <= 0) return 0;
  return Math.pow(s, -1 / k);
}

function icosaPlanes(pBase, jitter, seed) {
  const rng = mulberry32(seed);
  const verts = [];
  const a = 1, b = PHI;
  for (const s1 of [-1, 1]) for (const s2 of [-1, 1]) {
    verts.push(new THREE.Vector3(0, s1 * a, s2 * b));
    verts.push(new THREE.Vector3(s1 * a, s2 * b, 0));
    verts.push(new THREE.Vector3(s2 * b, 0, s1 * a));
  }
  return verts.map((v) => {
    const n = v.clone().normalize();
    return { n, p: pBase * (1 - jitter + 2 * jitter * rng()) };
  });
}

function flattenBottom(p, floorY, k = 0.3) {
  if (p.y < floorY) p.y = floorY + (p.y - floorY) * k;
  return p;
}

function grain(d, seed, ampLow, ampHigh) {
  let f = 1;
  if (ampLow) f += ampLow * lumpNoise(d.x * 2.1 + seed * 0.7, d.y * 2.1 - seed * 0.3, d.z * 2.1 + seed * 0.5, seed);
  if (ampHigh) f += ampHigh * lumpNoise(d.x * 8.5 - seed, d.y * 8.5 + seed * 0.6, d.z * 8.5 - seed * 0.4, seed + 7);
  return f;
}

function makeGeometryFromSurface(surfaceFn) {
  const base = unitSphereGeo();
  const geo = new THREE.BufferGeometry();
  const src = base.attributes.position;
  const pos = new Float32Array(src.count * 3);
  const d = new THREE.Vector3(), p = new THREE.Vector3();
  for (let i = 0; i < src.count; i++) {
    d.set(src.getX(i), src.getY(i), src.getZ(i)).normalize();
    surfaceFn(d, p);
    pos[i * 3] = p.x; pos[i * 3 + 1] = p.y; pos[i * 3 + 2] = p.z;
  }
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setIndex(base.index.clone());
  geo.computeVertexNormals();
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return geo;
}

/* underside height of a built geometry directly below (x, z) — lets tiny nubs be planted
   physically INTO the belly clay so they never float like loose beads */
function undersideAt(geo, x, z, rad = 0.13) {
  const pos = geo.attributes.position;
  let minY = Infinity;
  const r2 = rad * rad;
  for (let i = 0; i < pos.count; i++) {
    const vx = pos.getX(i), vz = pos.getZ(i);
    const dx = vx - x, dz = vz - z;
    if (dx * dx + dz * dz > r2) continue;
    const vy = pos.getY(i);
    if (vy < minY) minY = vy;
  }
  if (!Number.isFinite(minY)) minY = geo.boundingBox.min.y;
  return minY;
}

/* v7.1 — build a ground-contact foot that is embedded into the belly by construction.
   The nub's top is always pushed at least 1.25 × ry INSIDE the underside clay (max merge, no gap),
   while its bottom reaches the floor line (body bottom − protrude). Returns { pivot, size } + drop. */
function plantedFoot(geo, x, z, size, protrude, tiltZ = 0) {
  const [sx, sy, sz] = size;
  const ry = sy;
  const bottom = geo.boundingBox.min.y;
  const belly = undersideAt(geo, x, z, 0.14);
  const wantCenter = bottom - protrude + ry;      // foot bottom sits `protrude` below the body bottom
  const minCenter = belly + 0.25 * ry;            // or: top 1.25·ry buried inside the body → never detached
  const cy = Math.max(wantCenter, minCenter);
  const footBottom = cy - ry;
  const drop = Math.max(0, bottom - footBottom);  // how far this foot protrudes below the flat body bottom
  return { pivot: [x, cy, z], size: [sx, sy, sz], baseRot: [Math.abs(x) > 0.2 ? 0.08 : 0.1, 0, tiltZ], drop };
}

function computeCenter(surface0, flattenY = null, flattenK = 0.3) {
  const src = unitSphereGeo().attributes.position;
  const d = new THREE.Vector3(), p = new THREE.Vector3();
  let minX = 1e9, maxX = -1e9, minY = 1e9, maxY = -1e9, minZ = 1e9, maxZ = -1e9;
  for (let i = 0; i < src.count; i++) {
    d.set(src.getX(i), src.getY(i), src.getZ(i)).normalize();
    surface0(d, p);
    if (flattenY != null) flattenBottom(p, flattenY, flattenK);
    if (p.x < minX) minX = p.x; if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y; if (p.y > maxY) maxY = p.y;
    if (p.z < minZ) minZ = p.z; if (p.z > maxZ) maxZ = p.z;
  }
  return { c: new THREE.Vector3((minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2), minY, maxY };
}

function ellipsoidSurface(center, radii, rz, seed) {
  const cosR = Math.cos(rz || 0), sinR = Math.sin(rz || 0);
  return (dir, out) => {
    const lx = dir.x * cosR + dir.y * sinR;
    const ly = -dir.x * sinR + dir.y * cosR;
    const lz = dir.z;
    const r = 1 / Math.sqrt((lx / radii[0]) ** 2 + (ly / radii[1]) ** 2 + (lz / radii[2]) ** 2);
    const g = grain(dir, seed, 0.016, 0.004);
    const rr = r * g;
    const wx = lx * rr, wy = ly * rr, wz = lz * rr;
    out.set(center[0] + wx * cosR - wy * sinR, center[1] + wx * sinR + wy * cosR, center[2] + wz);
    return out;
  };
}

/* ---------------------------------------------------------------- kind builders (built once, cached) */

/* 0 ── BLUE FLAT PEBBLE · wide smooth dusty-blue pebble + 4 tiny stubby legs */
function buildBlue() {
  const planes = icosaPlanes(1.0, 0.06, 23);
  const K = 6.4; // nearly smooth with very soft facet hints
  const rx = 0.675, ry = 0.255, rz = 0.50;
  const surface0 = (dir, out) => {
    const r = softPolytopeR(planes, K, dir) * grain(dir, 5, 0.02, 0.005);
    out.set(dir.x * r * rx, dir.y * r * ry, dir.z * r * rz);
    flattenBottom(out, -ry * 0.82, 0.28);
    return out;
  };
  const { c } = computeCenter(surface0);
  const surface = (dir, out) => { surface0(dir, out); out.sub(c); return out; };
  const geo = makeGeometryFromSurface(surface);
  const h = geo.boundingBox.max.y - geo.boundingBox.min.y; // ≈ 0.46
  const width = geo.boundingBox.max.x - geo.boundingBox.min.x;
  const depth = geo.boundingBox.max.z - geo.boundingBox.min.z;
  const mk = (dir) => { const v = new THREE.Vector3(); surface(dir, v); return { pos: v, normal: dir.clone() }; };
  // v7.1: feet moved in under the flat belly and planted INTO the clay (v7 had them at ±0.40 where the
  // underside curls up, so they hung beneath it like loose beads). Now each nub's top melts into the belly.
  const feet = [
    plantedFoot(geo, -0.31, 0.20, [0.068, 0.074, 0.072], 0.072, 0.14),
    plantedFoot(geo, 0.31, 0.20, [0.068, 0.074, 0.072], 0.072, -0.14),
    plantedFoot(geo, -0.30, -0.19, [0.064, 0.070, 0.068], 0.068, 0.12),
    plantedFoot(geo, 0.30, -0.19, [0.064, 0.070, 0.068], 0.068, -0.12),
  ];
  const legDrop = Math.max(...feet.map((f) => f.drop), 0);
  return {
    kind: 'blue_pebble', color: '#8A9EB0',
    meshes: [{ geo, center: [0, 0, 0] }],
    surface,
    height: h, width, depth, bodyCenterY: h / 2 + legDrop, colliderR: 0.46,
    // v7.1: face nudged up onto the upper-front dome so the mouth never slips under the curved lower edge
    // (it was getting clipped in the top-down battle camera)
    face: { dir: norm(new THREE.Vector3(0.0, 0.30, 1)), span: 1.0, eyeGapWorld: 0.30, eyeRWorld: 0.041 },
    anchors: {
      head: mk(norm(new THREE.Vector3(0.02, 1, 0.05))),
      side: mk(norm(new THREE.Vector3(0.96, 0.22, 0.05))),
      back: mk(norm(new THREE.Vector3(-0.06, 0.24, -1))),
    },
    limbs: feet.map((f, i) => ({
      role: 'foot', pivot: f.pivot, size: f.size, childY: 0, baseRot: f.baseRot,
      side: i % 2 === 0 ? -1 : 1, front: i < 2 ? 1 : -1,
    })),
  };
}

/* 1 ── GREEN ROUNDED BLOCK · softly beveled sage monolith + 2 tiny arms + 2 short round legs */
function buildGreen() {
  const planes = [];
  const add = (x, y, z, p) => planes.push({ n: norm(new THREE.Vector3(x, y, z)), p });
  // six softly skewed faces — a tall hand-pressed monolith (h : w ≈ 1.2 : 1)
  add(1, 0.08, 0.04, 0.405); add(-1, 0.05, -0.03, 0.40);
  add(0.03, 1, 0.05, 0.485); add(0.02, -1, 0.02, 0.47);
  add(-0.04, 0.04, 1, 0.365); add(0.03, 0.02, -1, 0.37);
  // edge chamfers + corner cuts (softly beveled, not sharp)
  for (const sx of [-1, 1]) for (const sy of [-1, 1]) {
    add(sx, sy, 0, 0.50); add(sx, 0, sy, 0.46); add(0, sx, sy, 0.50);
  }
  for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) add(sx, sy, sz, 0.58);
  const K = 11; // softer bevels → rounded clay monolith (not hard facets)
  const surface0 = (dir, out) => {
    const r = softPolytopeR(planes, K, dir) * grain(dir, 9, 0.022, 0.007);
    out.set(dir.x * r, dir.y * r, dir.z * r);
    flattenBottom(out, -0.455, 0.32);
    return out;
  };
  const { c } = computeCenter(surface0);
  const surface = (dir, out) => { surface0(dir, out); out.sub(c); return out; };
  const geo = makeGeometryFromSurface(surface);
  const h = geo.boundingBox.max.y - geo.boundingBox.min.y; // ≈ 0.94
  const width = geo.boundingBox.max.x - geo.boundingBox.min.x;
  const depth = geo.boundingBox.max.z - geo.boundingBox.min.z;
  const legDrop = 0.09;
  const bottom = -h / 2;
  const halfW = geo.boundingBox.max.x; // ≈ 0.41
  const mk = (dir) => { const v = new THREE.Vector3(); surface(dir, v); return { pos: v, normal: dir.clone() }; };
  return {
    kind: 'green_block', color: '#A3AF97',
    meshes: [{ geo, center: [0, 0, 0] }],
    surface,
    height: h, width, depth, bodyCenterY: h / 2 + legDrop, colliderR: clamp(h * 0.45, 0.4, 0.5),
    face: { dir: norm(new THREE.Vector3(0.02, 0.13, 1)), span: 0.72, eyeGapWorld: 0.24, eyeRWorld: 0.038 },
    anchors: {
      head: mk(norm(new THREE.Vector3(-0.62, 0.74, 0.36))), // upper-left front corner socket
      side: mk(norm(new THREE.Vector3(1, 0.06, 0.08))),
      back: mk(norm(new THREE.Vector3(-0.04, 0.2, -1))),
    },
    limbs: [
      // 2 short round legs under the front
      { role: 'foot', pivot: [-0.17, bottom - legDrop + 0.070, 0.08], size: [0.076, 0.070, 0.080], childY: 0, baseRot: [0.04, 0, 0.03], side: -1, front: 1 },
      { role: 'foot', pivot: [0.17, bottom - legDrop + 0.070, 0.08], size: [0.076, 0.070, 0.080], childY: 0, baseRot: [0.04, 0, -0.03], side: 1, front: 1 },
      // 2 tiny stubby arms hanging from the shoulders at the flanks (half sunk into the clay)
      { role: 'arm', pivot: [-(halfW + 0.015), 0.0, 0.05], size: [0.062, 0.128, 0.068], childY: -0.09, baseRot: [0.06, 0, -0.26], side: -1, front: 1 },
      { role: 'arm', pivot: [halfW + 0.015, 0.0, 0.05], size: [0.062, 0.128, 0.068], childY: -0.09, baseRot: [0.06, 0, 0.26], side: 1, front: 1 },
    ],
  };
}

/* 2 ── YELLOW SEGMENTED GRAIN · 3 curved mustard lobes (v7-alt-3 sheet), no limbs */
function buildYellow() {
  const lobes = [
    { c: [-0.44, 0.165, 0], r: [0.185, 0.158, 0.158], rz: 0.10, seed: 31 },
    { c: [-0.095, 0.2, 0], r: [0.255, 0.196, 0.186], rz: 0.13, seed: 37 },
    { c: [0.275, 0.465, 0], r: [0.252, 0.2, 0.186], rz: 0.72, seed: 41 }, // upright head lobe
  ];
  const built = lobes.map((l) => ({ l, fn: ellipsoidSurface(l.c, l.r, l.rz, l.seed) }));
  const src = unitSphereGeo().attributes.position;
  const d = new THREE.Vector3(), p = new THREE.Vector3();
  let minX = 1e9, maxX = -1e9, minY = 1e9, maxY = -1e9, minZ = 1e9, maxZ = -1e9;
  for (const b of built) {
    for (let i = 0; i < src.count; i += 3) {
      d.set(src.getX(i), src.getY(i), src.getZ(i)).normalize();
      b.fn(d, p);
      if (p.x < minX) minX = p.x; if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y; if (p.y > maxY) maxY = p.y;
      if (p.z < minZ) minZ = p.z; if (p.z > maxZ) maxZ = p.z;
    }
  }
  const ctr = new THREE.Vector3((minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2);
  const height = maxY - minY;
  const meshes = built.map((b) => {
    const fn = (dir, out) => { b.fn(dir, out); out.sub(ctr); return out; };
    return { geo: makeGeometryFromSurface(fn), center: [0, 0, 0] };
  });
  const headCenter = new THREE.Vector3(lobes[2].c[0], lobes[2].c[1], lobes[2].c[2]).sub(ctr);
  const headFn = built[2].fn;
  const surface = (dir, out) => { headFn(dir, out); out.sub(ctr); return out; };
  const neckWorld = new THREE.Vector3(0.105, 0.34, 0).sub(ctr);
  const neckAxis = norm(new THREE.Vector3(Math.cos(0.62), Math.sin(0.62), 0.05));
  const midC = new THREE.Vector3(lobes[1].c[0], lobes[1].c[1], lobes[1].c[2]).sub(ctr);
  const mkHead = (dir) => { const v = new THREE.Vector3(); surface(norm(dir), v); return { pos: v, normal: norm(dir) }; };
  return {
    kind: 'yellow_grain', color: '#E0C58A',
    meshes,
    surface,
    height, width: maxX - minX, depth: maxZ - minZ, bodyCenterY: height / 2, colliderR: 0.44,
    face: { dir: norm(new THREE.Vector3(0.4, 0.44, 0.8)), span: 0.82, eyeGapWorld: 0.09, eyeRWorld: 0.0205 },
    headCenter,
    neck: { pos: neckWorld, axis: neckAxis },
    midCenter: midC,
    anchors: {
      side: { pos: neckWorld.clone(), normal: neckAxis.clone(), collar: true, axis: neckAxis.clone() },
      head: mkHead(new THREE.Vector3(0.3, 0.82, 0.5)),
      back: (() => {
        const d0 = norm(new THREE.Vector3(0.12, 0.2, -1));
        const v = new THREE.Vector3();
        built[1].fn(d0, v); v.sub(ctr);
        return { pos: v, normal: d0 };
      })(),
    },
    limbs: [],
  };
}

/* 3 ── CREAM SEED · v7.1 plump rounded rice-grain (master sheet `v7-exact-cream-seed-sheet.png`) + 2 feet
   v7 was a pointed teardrop / peach; the master sheet is a chubby grain: broad rounded crown, full low belly,
   height : width ≈ 1.2 : 1, a whisper of lean, tiny feet planted into the underside. */
function buildCream() {
  const planes = icosaPlanes(1.0, 0.07, 11);
  const K = 6.0; // smooth egg with a whisper of hand-pressed facets
  const RX = 0.368, RY = 0.528, RZ = 0.340;
  const surface0 = (dir, out) => {
    const r = softPolytopeR(planes, K, dir) * grain(dir, 3, 0.015, 0.0045);
    const ny = dir.y;
    // master-sheet grain profile: full lower belly, soft waist around the middle, gently rounded crown (no point)
    const crown = clamp((ny - 0.02) / 0.98, 0, 1);
    const belly = clamp((-ny - 0.02) / 0.98, 0, 1);
    const waist = Math.exp(-Math.pow((ny - 0.22) / 0.30, 2));
    const wf = 1.05 - 0.16 * Math.pow(crown, 1.9) - 0.05 * Math.pow(belly, 1.8) - 0.032 * waist;
    const lean = 0.022 * Math.pow(crown, 1.6) + 0.006 * ny;
    let x = dir.x * r * RX * wf + lean * RX;
    let y = ny * r * RY;
    let z = dir.z * r * RZ * wf;
    // heavy soft sit bottom (slightly flattened so it settles like clay)
    const flat = -RY * 0.80;
    if (y < flat) y = flat + (y - flat) * 0.32;
    out.set(x, y, z);
    return out;
  };
  const { c } = computeCenter(surface0, null);
  const surface = (dir, out) => { surface0(dir, out); out.sub(c); return out; };
  const geo = makeGeometryFromSurface(surface);
  const h = geo.boundingBox.max.y - geo.boundingBox.min.y;
  const width = geo.boundingBox.max.x - geo.boundingBox.min.x;
  const depth = geo.boundingBox.max.z - geo.boundingBox.min.z;
  const mk = (dir) => { const v = new THREE.Vector3(); surface(dir, v); return { pos: v, normal: dir.clone() }; };
  const feet = [
    plantedFoot(geo, -0.125, 0.11, [0.072, 0.074, 0.078], 0.074, 0.07),
    plantedFoot(geo, 0.125, 0.11, [0.072, 0.074, 0.078], 0.074, -0.07),
  ];
  const legDrop = Math.max(...feet.map((f) => f.drop), 0);
  return {
    kind: 'cream_seed', color: '#E6DCCB',
    meshes: [{ geo, center: [0, 0, 0] }],
    surface,
    height: h, width, depth, bodyCenterY: h / 2 + legDrop, colliderR: clamp(h * 0.45, 0.36, 0.5),
    face: { dir: norm(new THREE.Vector3(0.04, 0.09, 1)), span: 0.78, eyeGapWorld: 0.195, eyeRWorld: 0.0275 },
    anchors: {
      head: mk(norm(new THREE.Vector3(0.02, 1, 0.08))),
      side: mk(norm(new THREE.Vector3(0.95, 0.24, 0.12))),
      back: mk(norm(new THREE.Vector3(0.03, 0.2, -1))),
    },
    limbs: feet.map((f, i) => ({
      role: 'foot', pivot: f.pivot, size: f.size, childY: 0, baseRot: f.baseRot,
      side: i === 0 ? -1 : 1, front: 1,
    })),
  };
}

const BUILDERS = [buildBlue, buildGreen, buildYellow, buildCream]; // order matches CLAY_KINDS

/** get the cached descriptor for a body kind id or index */
export function getBodyKind(kind) {
  let idx = typeof kind === 'number' ? kind : CLAY_KINDS.findIndex((k) => k.id === kind);
  if (idx < 0) idx = 0;
  idx = clamp(idx, 0, CLAY_KINDS.length - 1);
  const id = CLAY_KINDS[idx].id;
  if (!KIND_CACHE[id]) KIND_CACHE[id] = BUILDERS[idx]();
  return KIND_CACHE[id];
}
const KIND_CACHE = {};

export function kindIndex(kind) {
  if (typeof kind === 'number') return clamp(kind, 0, CLAY_KINDS.length - 1);
  const i = CLAY_KINDS.findIndex((k) => k.id === kind);
  return i < 0 ? 0 : i;
}

export function kindMeta(kind) {
  return CLAY_KINDS[kindIndex(kind)];
}
