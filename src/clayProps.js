import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';

/* ================================================================== v9.0 clay prop library (12 props)
   "아예 고퀄로 가면 비용이 발생하나? … 클레이 펫 개념 도입하고, 클레이 특성상 주변 물건과 더 잘 합해지고."

   A hand-built, 100% on-device library of SMOOTH matte-clay props — the replacement for the angular
   low-res visual-hull voxels (`multiview3d`, kept in the codebase as the legacy path). Every prop is
   assembled from high-segment lathe / tube / bevel-extrude / soft sphere parts, vertex normals smoothed,
   and shaded with ONE shared matte-clay material family:

       · MeshStandardMaterial · metalness 0 · roughness 0.80–0.88 (default 0.84)
       · procedural clay micro-relief bump map (fine value-noise grain + faint thumb/fingerprint rings)
       · soft studio env response (envMapIntensity ≈ 1.0) so the props sit in the same light as the
         `.glb` clay buddies (Pebble · Blocky · Seed)

   Every builder returns `(primaryColor, accentColor, options) → THREE.Group` normalised to:
       · largest side = 1.0 (or options.size)
       · bottom on y = 0, centred in x/z, natural standing orientation facing +Z
   so the same prop can be (a) laid out on the library shelf, (b) dropped in the room as a clay toy, or
   (c) seated on a pet socket (head / side / back) through `buildClayAttach()` (per-prop attach rotation
   + slight embed — never a floating plate). */

export const CLAY_PROP_IDS = ['mug', 'bottle', 'pen', 'book', 'ball', 'box', 'hat', 'crown', 'flower', 'star', 'leaf', 'headphones'];

export const CLAY_PROPS = {
  mug: { id: 'mug', name: 'Mug', hint: 'Chubby cup + C handle', defaults: { primary: '#A9BCD0', accent: '#F4E9D4' } },
  bottle: { id: 'bottle', name: 'Bottle', hint: 'Round bottle + cap', defaults: { primary: '#A9C6B5', accent: '#ECBA92' } },
  pen: { id: 'pen', name: 'Pen', hint: 'Round pen + clip', defaults: { primary: '#E4B46D', accent: '#F5EAD3' } },
  book: { id: 'book', name: 'Book', hint: 'Soft book + cream pages', defaults: { primary: '#B792AB', accent: '#F5EBD8' } },
  ball: { id: 'ball', name: 'Ball', hint: 'Plump ball + stripe', defaults: { primary: '#E8A99B', accent: '#F7EBD8' } },
  box: { id: 'box', name: 'Box', hint: 'Round box + buttons', defaults: { primary: '#9FB2C7', accent: '#F1CB8F' } },
  hat: { id: 'hat', name: 'Hat', hint: 'Cozy beanie + pom', defaults: { primary: '#C7A6B9', accent: '#F5E7D0' } },
  crown: { id: 'crown', name: 'Crown', hint: 'Mini crown + beads', defaults: { primary: '#EBCB7D', accent: '#F6E9C9' } },
  flower: { id: 'flower', name: 'Flower', hint: '5 plump petals', defaults: { primary: '#E8A5B5', accent: '#F2D27F' } },
  // v9.1 (Andrew v9.0 review): the two bevel-extruded pillow props (star / leaf) use a slightly higher
  // roughness + gentler studio env → soft matte clay sheen instead of a lacquered highlight.
  star: { id: 'star', name: 'Star', hint: 'Soft 5-point star', defaults: { primary: '#EACB86', accent: '#F6E8C8' }, mat: { roughness: 0.88, envIntensity: 0.88, bumpScale: 0.026 } },
  leaf: { id: 'leaf', name: 'Leaf', hint: 'Plump leaf + vein', defaults: { primary: '#A8C09C', accent: '#EFDFC2' }, mat: { roughness: 0.88, envIntensity: 0.88, bumpScale: 0.026 } },
  headphones: { id: 'headphones', name: 'Headphones', hint: 'Arch band + ear cups', defaults: { primary: '#9BAAC1', accent: '#EBCBA2' } },
};

/* ---------------------------------------------------------------- clay micro-relief bump texture (shared) */
let _clayBump = null;
function _hash(ix, iy, seed) {
  let h = Math.imul(ix | 0, 374761393) ^ Math.imul(iy | 0, 668265263) ^ Math.imul(seed | 0, 1442695041);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}
function _tileNoise(x, y, period, seed) {
  const fx = (x / 256) * period, fy = (y / 256) * period;
  const ix = Math.floor(fx), iy = Math.floor(fy);
  const tx = fx - ix, ty = fy - iy;
  const sx = tx * tx * (3 - 2 * tx), sy = ty * ty * (3 - 2 * ty);
  const w = (a) => ((a % period) + period) % period;
  const a = _hash(w(ix), w(iy), seed), b = _hash(w(ix + 1), w(iy), seed);
  const c = _hash(w(ix), w(iy + 1), seed), d = _hash(w(ix + 1), w(iy + 1), seed);
  return (a + (b - a) * sx) + ((c + (d - c) * sx) - (a + (b - a) * sx)) * sy;
}

/** procedural matte-clay bump map: soft clay lumps + fine grain + faint thumb/fingerprint rings (tileable) */
export function clayBumpTexture() {
  if (_clayBump) return _clayBump;
  const S = 256;
  const cv = document.createElement('canvas');
  cv.width = cv.height = S;
  const ctx = cv.getContext('2d');
  const img = ctx.createImageData(S, S);
  const d = img.data;
  // 5 fingerprint ring centres (wrapped so the tile stays seamless)
  const prints = [
    [0.22, 0.30, 0.115, 46, 0.4], [0.70, 0.24, 0.100, 52, 2.1], [0.48, 0.66, 0.135, 40, 4.0],
    [0.86, 0.78, 0.095, 55, 1.2], [0.08, 0.86, 0.105, 49, 3.3],
  ];
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const u = x / S, v = y / S;
      // multi-octave clay lumps (largest amplitude on the low frequencies → soft hand-pressed surface)
      let n = 0;
      n += (_tileNoise(x, y, 4, 11) - 0.5) * 34;
      n += (_tileNoise(x, y, 9, 23) - 0.5) * 20;
      n += (_tileNoise(x, y, 22, 37) - 0.5) * 10;
      n += (_tileNoise(x, y, 64, 53) - 0.5) * 5;
      // faint fingerprint arcs (rings around the thumb centre, wrapped distance)
      for (const [cx, cy, rad, freq, ph] of prints) {
        let dx = u - cx, dy = v - cy;
        dx -= Math.round(dx); dy -= Math.round(dy);
        const dist = Math.hypot(dx, dy);
        if (dist < rad) {
          const fall = 1 - dist / rad;
          const ring = Math.sin(dist * freq + ph + _tileNoise(x, y, 7, 71) * 1.3);
          n += ring * fall * fall * 9;
        }
      }
      // fine clay grain
      n += (_hash(x, y, 99) - 0.5) * 6;
      const val = Math.max(0, Math.min(255, Math.round(128 + n)));
      const k = (y * S + x) * 4;
      d[k] = val; d[k + 1] = val; d[k + 2] = val; d[k + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  _clayBump = new THREE.CanvasTexture(cv);
  _clayBump.colorSpace = THREE.NoColorSpace;
  _clayBump.wrapS = _clayBump.wrapT = THREE.RepeatWrapping;
  _clayBump.repeat.set(3, 3);
  _clayBump.minFilter = THREE.LinearMipmapLinearFilter;
  _clayBump.magFilter = THREE.LinearFilter;
  _clayBump.needsUpdate = true;
  return _clayBump;
}

/* ---------------------------------------------------------------- shared matte-clay material */
export const CLAY_MAT = { roughness: 0.84, metalness: 0.0, bumpScale: 0.032, envIntensity: 1.0 };

export function makeClayMaterial(color, opts = {}) {
  const m = new THREE.MeshStandardMaterial({
    color: new THREE.Color(color || '#D8CFC2'),
    roughness: opts.roughness ?? CLAY_MAT.roughness,
    metalness: 0,
    bumpMap: opts.bumpMap === false ? null : clayBumpTexture(),
    bumpScale: opts.bumpScale ?? CLAY_MAT.bumpScale,
    envMapIntensity: opts.envIntensity ?? CLAY_MAT.envIntensity,
    flatShading: false,
  });
  m.userData.clay = true;
  m.userData.propColor = '#' + m.color.getHexString();
  return m;
}

/* ---------------------------------------------------------------- exact (vertex-level) bounds
   Box3.setFromObject() transforms each geometry's LOCAL box corners, so any rotated mesh reports a padded
   AABB. v9.1 grounding/seating needs the REAL lowest vertex. tightBox3 measures every vertex in the
   subtree's parent/world frame (root must be top-level OR at identity: buildClayProp's inner, a rotated
   `clayAttach` wrap, or a socket holder in the creature group frame). */
const _tbV = new THREE.Vector3();
const _tbM = new THREE.Matrix4();
export function tightBox3(root) {
  root.updateMatrixWorld(true);
  const box = new THREE.Box3();
  box.makeEmpty();
  root.traverse((o) => {
    if (!o.isMesh || !o.geometry) return;
    const pos = o.geometry.attributes && o.geometry.attributes.position;
    if (!pos) return;
    _tbM.copy(o.matrixWorld);
    for (let i = 0; i < pos.count; i++) {
      _tbV.fromBufferAttribute(pos, i).applyMatrix4(_tbM);
      box.expandByPoint(_tbV);
    }
  });
  return box;
}

/* ---------------------------------------------------------------- geometry helpers (all smooth, high-segment) */
const V2 = THREE.Vector2;
const V3 = THREE.Vector3;

function _smoothProfile(pts, sub = 5) {
  if (pts.length < 3) return pts.map((p) => new V2(Math.max(0.0008, p[0]), p[1]));
  const curve = new THREE.CatmullRomCurve3(pts.map((p) => new V3(p[0], p[1], 0)), false, 'catmullrom', 0.5);
  const out = curve.getPoints(Math.max(8, (pts.length - 1) * sub));
  return out.map((p) => new V2(Math.max(0.0008, p.x), p.y));
}

function lathe(pts, segs = 56, smooth = true) {
  const profile = smooth ? _smoothProfile(pts) : pts.map((p) => new V2(Math.max(0.0008, p[0]), p[1]));
  const g = new THREE.LatheGeometry(profile, segs);
  g.computeVertexNormals();
  return g;
}

function ball(r, w = 40, h = 28) { return new THREE.SphereGeometry(r, w, h); }

function capsule(r, len, capSeg = 14, radial = 28) { return new THREE.CapsuleGeometry(r, len, capSeg, radial); }

function torus(R, tube, radial = 20, tubular = 64, arc = Math.PI * 2) {
  const g = new THREE.TorusGeometry(R, tube, radial, tubular, arc);
  g.computeVertexNormals();
  return g;
}

function tube(points, r, tubular = 64, radial = 20, closed = false) {
  const curve = new THREE.CatmullRomCurve3(points.map((p) => new V3(p[0], p[1], p[2] ?? 0)), closed, 'catmullrom', 0.5);
  const g = new THREE.TubeGeometry(curve, tubular, r, radial, closed);
  g.computeVertexNormals();
  return g;
}

function rbox(w, h, d, radius = 0.12, seg = 8) {
  return new RoundedBoxGeometry(w, h, d, seg, Math.min(radius, Math.min(w, h, d) * 0.49));
}

/** rounded-polygon shape (every corner is a quadratic fillet) */
function roundedShape(points, radii) {
  const shape = new THREE.Shape();
  const n = points.length;
  const starts = [], ends = [];
  for (let i = 0; i < n; i++) {
    const p = points[i], prev = points[(i + n - 1) % n], next = points[(i + 1) % n];
    const v0 = [prev[0] - p[0], prev[1] - p[1]], v1 = [next[0] - p[0], next[1] - p[1]];
    const l0 = Math.hypot(v0[0], v0[1]) || 1, l1 = Math.hypot(v1[0], v1[1]) || 1;
    const r = radii[i] ?? radii[0] ?? 0.05;
    const t0 = Math.min(r, l0 * 0.45), t1 = Math.min(r, l1 * 0.45);
    ends.push([p[0] + (v0[0] / l0) * t0, p[1] + (v0[1] / l0) * t0]);
    starts.push([p[0] + (v1[0] / l1) * t1, p[1] + (v1[1] / l1) * t1]);
  }
  shape.moveTo(ends[0][0], ends[0][1]);
  for (let i = 0; i < n; i++) {
    const p = points[i];
    shape.quadraticCurveTo(p[0], p[1], starts[i][0], starts[i][1]);
    const e = ends[(i + 1) % n];
    shape.lineTo(e[0], e[1]);
  }
  shape.closePath();
  return shape;
}

/* v9.1: ExtrudeGeometry is non-indexed, so computeVertexNormals() gives FLAT facets on every bevel strip.
   Weld the face normals of coincident vertex positions (area-weighted) → one smooth pillow surface across
   cap + bevel layers, while the uv attribute stays intact for the clay bump map. */
function weldSmoothNormals(geo, eps = 1e-4) {
  const pos = geo.attributes.position;
  const n = pos.count;
  if (!geo.attributes.normal) geo.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(n * 3), 3));
  const nor = geo.attributes.normal;
  const acc = new Map();
  const vA = new THREE.Vector3(), vB = new THREE.Vector3(), vC = new THREE.Vector3();
  const ab = new THREE.Vector3(), ac = new THREE.Vector3(), fn = new THREE.Vector3();
  const key = (x, y, z) => `${Math.round(x / eps)},${Math.round(y / eps)},${Math.round(z / eps)}`;
  for (let i = 0; i + 2 < n; i += 3) {
    vA.fromBufferAttribute(pos, i); vB.fromBufferAttribute(pos, i + 1); vC.fromBufferAttribute(pos, i + 2);
    ab.subVectors(vB, vA); ac.subVectors(vC, vA); fn.crossVectors(ab, ac);   // area-weighted face normal
    for (const v of [vA, vB, vC]) {
      const k = key(v.x, v.y, v.z);
      let a = acc.get(k);
      if (!a) { a = [0, 0, 0]; acc.set(k, a); }
      a[0] += fn.x; a[1] += fn.y; a[2] += fn.z;
    }
  }
  for (let i = 0; i < n; i++) {
    const a = acc.get(key(pos.getX(i), pos.getY(i), pos.getZ(i)));
    const l = a ? Math.hypot(a[0], a[1], a[2]) : 0;
    if (a && l > 1e-9) nor.setXYZ(i, a[0] / l, a[1] / l, a[2] / l);
    else nor.setXYZ(i, 0, 1, 0);
  }
  nor.needsUpdate = true;
  return geo;
}

function puffExtrude(shape, depth, bevelThickness, bevelSize, bevelSegments = 10, curveSegments = 20) {
  const g = new THREE.ExtrudeGeometry(shape, {
    depth, bevelEnabled: true, bevelThickness, bevelSize, bevelSegments, curveSegments, steps: 1,
  });
  // centre the puff on z = 0 so the prop's thickness is symmetric around its face plane
  g.translate(0, 0, -depth / 2);
  weldSmoothNormals(g);
  return g;
}

/* ---------------------------------------------------------------- the 12 props (cached geometry parts) */
const _partsCache = {};

function P(geo, role, pos, rot, scale) {
  geo.userData.shared = true;
  geo.computeBoundingSphere();
  return { geo, role, pos: pos || [0, 0, 0], rot: rot || [0, 0, 0], scale: scale || [1, 1, 1] };
}

function buildPartsMug() {
  // chubby cup: hollow lathe body + smooth C-shaped handle + inner rim/drink
  const body = lathe([
    [0.00, 0.00], [0.22, 0.00], [0.34, 0.035], [0.40, 0.14], [0.418, 0.32], [0.408, 0.52],
    [0.386, 0.70], [0.372, 0.80], [0.365, 0.86], [0.338, 0.895], [0.305, 0.862],
    [0.300, 0.78], [0.312, 0.62], [0.318, 0.44], [0.300, 0.28], [0.235, 0.20], [0.12, 0.175], [0.00, 0.17],
  ], 56);
  const handle = tube([
    [0.36, 0.70, 0], [0.50, 0.72, 0], [0.60, 0.63, 0], [0.625, 0.47, 0], [0.56, 0.31, 0], [0.43, 0.255, 0], [0.345, 0.29, 0],
  ], 0.075, 64, 20);
  const hEndA = ball(0.078, 24, 18); const hEndB = ball(0.078, 24, 18);
  const rim = torus(0.333, 0.027, 16, 64); rim.rotateX(Math.PI / 2); rim.translate(0, 0.888, 0);
  const drink = ball(0.285, 36, 20);
  return [
    P(body, 'p'), P(handle, 'p'), P(hEndA, 'p', [0.36, 0.70, 0]), P(hEndB, 'p', [0.345, 0.29, 0]),
    P(rim, 'a', [0, 0, 0]), P(drink, 'a', [0, 0.70, 0], [0, 0, 0], [1, 0.16, 1]),
  ];
}

function buildPartsBottle() {
  // rounded bottle + neck lip + soft cap + belly band
  const body = lathe([
    [0.00, 0.00], [0.24, 0.00], [0.33, 0.05], [0.372, 0.18], [0.385, 0.36], [0.37, 0.52],
    [0.315, 0.63], [0.235, 0.705], [0.165, 0.745], [0.150, 0.80], [0.158, 0.845], [0.00, 0.845],
  ], 56);
  const lip = torus(0.158, 0.032, 16, 56); lip.rotateX(Math.PI / 2); lip.translate(0, 0.845, 0);
  const cap = lathe([
    [0.00, 0.825], [0.165, 0.825], [0.185, 0.86], [0.192, 0.925], [0.182, 0.975], [0.125, 1.00], [0.00, 1.008],
  ], 48);
  const band = torus(0.362, 0.034, 16, 64); band.rotateX(Math.PI / 2); band.translate(0, 0.37, 0);
  return [P(body, 'p'), P(lip, 'p'), P(cap, 'a'), P(band, 'a')];
}

function buildPartsPen() {
  // round pen barrel + soft cap + clip + band
  const barrel = capsule(0.112, 0.50, 14, 32);
  const tip = lathe([[0.00, 0.00], [0.035, 0.008], [0.075, 0.05], [0.105, 0.12], [0.112, 0.20], [0.00, 0.20]], 40);
  const cap = lathe([
    [0.00, 0.71], [0.122, 0.71], [0.135, 0.75], [0.138, 0.86], [0.13, 0.94], [0.10, 0.985], [0.045, 1.00], [0.00, 1.002],
  ], 44);
  const band = torus(0.132, 0.028, 14, 48); band.rotateX(Math.PI / 2); band.translate(0, 0.72, 0);
  const clip = tube([
    [0.00, 0.70, 0.135], [0.005, 0.74, 0.158], [0.01, 0.86, 0.155], [0.012, 0.955, 0.135], [0.012, 0.982, 0.075],
  ], 0.026, 40, 14);
  return [
    P(barrel, 'p', [0, 0.355, 0]), P(tip, 'p', [0, 0.0, 0]),
    P(cap, 'a', [0, 0, 0]), P(band, 'a'), P(clip, 'a'),
  ];
}

function buildPartsBook() {
  // soft rounded book: front/back covers + spine + cream page block + ribbon
  const coverF = rbox(0.64, 0.92, 0.06, 0.028, 6);
  const coverB = rbox(0.64, 0.92, 0.06, 0.028, 6);
  const spine = rbox(0.10, 0.92, 0.31, 0.048, 6);
  const pages = rbox(0.65, 0.85, 0.19, 0.038, 6);
  const ribbon = rbox(0.10, 0.15, 0.032, 0.016, 4);
  return [
    P(coverF, 'p', [0, 0.50, 0.115]), P(coverB, 'p', [0, 0.50, -0.115]),
    P(spine, 'p', [-0.315, 0.50, 0.0]), P(pages, 'a', [0.025, 0.50, 0.0]),
    P(ribbon, 'a', [0.13, 0.985, 0.0], [0.06, 0, 0.1]),
  ];
}

function buildPartsBall() {
  // plump ball + accent stripe band + button dot
  const body = ball(0.45, 48, 36);
  const band = new THREE.SphereGeometry(0.456, 48, 12, 0, Math.PI * 2, 1.30, 0.26);
  band.computeVertexNormals();
  const buttonA = ball(0.10, 28, 20);
  const buttonB = ball(0.10, 28, 20);
  return [
    P(body, 'p', [0, 0.45, 0], [0, 0, 0], [1, 0.97, 1]),
    P(band, 'a', [0, 0.45, 0], [0, 0, 0], [1, 0.97, 1]),
    P(buttonA, 'a', [0, 0.46, 0.445], [0, 0, 0], [1, 1, 0.45]),
    P(buttonB, 'a', [0, 0.46, -0.445], [0, 0, 0], [1, 1, 0.45]),
  ];
}

function buildPartsBox() {
  // rounded cube / remote-like box + accent screen panel + 3 plump buttons
  const body = rbox(0.88, 0.62, 0.78, 0.17, 8);
  const panel = rbox(0.46, 0.26, 0.07, 0.06, 6);
  const btnGeo = ball(0.085, 24, 16);
  return [
    P(body, 'p', [0, 0.31, 0]),
    P(panel, 'a', [-0.09, 0.37, 0.375]),
    P(btnGeo, 'a', [0.235, 0.40, 0.38], [0, 0, 0], [1, 1, 0.5]),
    P(btnGeo, 'a', [0.235, 0.28, 0.38], [0, 0, 0], [1, 1, 0.5]),
    P(btnGeo, 'a', [-0.28, 0.60, -0.02], [0, 0, 0], [1, 0.55, 1]),
    P(btnGeo, 'a', [0.0, 0.60, -0.02], [0, 0, 0], [1, 0.55, 1]),
    P(btnGeo, 'a', [0.28, 0.60, -0.02], [0, 0, 0], [1, 0.55, 1]),
  ];
}

function buildPartsHat() {
  // cozy clay beanie: slouchy dome + rolled cuff + pom-pom
  const dome = lathe([
    [0.00, 0.17], [0.20, 0.165], [0.34, 0.17], [0.405, 0.20], [0.44, 0.32], [0.432, 0.47],
    [0.385, 0.61], [0.30, 0.72], [0.19, 0.79], [0.00, 0.815],
  ], 56);
  const cuff = torus(0.40, 0.095, 22, 64); cuff.rotateX(Math.PI / 2); cuff.translate(0, 0.19, 0);
  const pom = ball(0.135, 32, 24);
  return [P(dome, 'p'), P(cuff, 'a'), P(pom, 'a', [0.02, 0.885, 0], [0, 0, 0], [1, 0.94, 1])];
}

function buildPartsCrown() {
  // mini rounded crown: soft band puck + 5 rounded tips + accent beads + accent base ring
  const base = lathe([
    [0.00, 0.015], [0.30, 0.015], [0.385, 0.04], [0.415, 0.10], [0.42, 0.17], [0.405, 0.235], [0.36, 0.26], [0.00, 0.26],
  ], 56);
  const ring = torus(0.412, 0.032, 16, 64); ring.rotateX(Math.PI / 2); ring.translate(0, 0.085, 0);
  const tip = lathe([[0.00, 0.00], [0.105, 0.012], [0.115, 0.055], [0.098, 0.125], [0.058, 0.225], [0.022, 0.285], [0.00, 0.295]], 32);
  const bead = ball(0.062, 24, 18);
  const parts = [P(base, 'p'), P(ring, 'a')];
  for (let k = 0; k < 5; k++) {
    const a = (k / 5) * Math.PI * 2 + Math.PI / 2;
    const x = Math.cos(a) * 0.325, z = Math.sin(a) * 0.325;
    parts.push(P(tip, 'p', [x, 0.245, z], [0, -a + Math.PI / 2, 0]));
    parts.push(P(bead, 'a', [x, 0.245 + 0.30, z]));
  }
  return parts;
}

function buildPartsFlower() {
  // 5 plump petals around a soft stamen dome (faces +Z, standing upright)
  const petal = ball(0.20, 36, 26);
  const centre = ball(0.185, 36, 26);
  const stamen = ball(0.075, 24, 18);
  const parts = [];
  for (let k = 0; k < 5; k++) {
    const a = (k / 5) * Math.PI * 2 + Math.PI / 2;
    const cx = Math.cos(a) * 0.235, cy = 0.50 + Math.sin(a) * 0.235;
    // elongated petal pointing outward: long axis (local Y) rotated to the radial direction
    parts.push(P(petal, 'p', [cx, cy, 0.02], [0, 0, a - Math.PI / 2], [1.02, 1.42, 0.46]));
  }
  parts.push(P(centre, 'a', [0, 0.50, 0.15], [0, 0, 0], [1, 1, 0.62]));
  for (let k = 0; k < 5; k++) {
    const a = (k / 5) * Math.PI * 2 + Math.PI / 5;
    parts.push(P(stamen, 'p', [Math.cos(a) * 0.105, 0.50 + Math.sin(a) * 0.105, 0.235]));
  }
  return parts;
}

function buildPartsStar() {
  // soft pillowy 5-point star (rounded outline + bevel extrude) + accent centre dome
  const pts = [], radii = [];
  const R = 0.5, r = 0.255;
  for (let k = 0; k < 10; k++) {
    const a = -Math.PI / 2 + (k / 10) * Math.PI * 2;
    const rad = k % 2 === 0 ? R : r;
    pts.push([Math.cos(a) * rad, Math.sin(a) * rad]);
    radii.push(k % 2 === 0 ? 0.095 : 0.05);
  }
  const shape = roundedShape(pts, radii);
  // v9.1: deeper, rounder pillow bevel (more bevel layers + welded smooth normals → clay pillow, not facets)
  const star = puffExtrude(shape, 0.11, 0.175, 0.125, 16, 18);
  const dot = ball(0.085, 28, 20);
  const dot2 = ball(0.085, 28, 20);
  return [
    P(star, 'p', [0, 0.50, 0]),
    P(dot, 'a', [0, 0.50, 0.235], [0, 0, 0], [1, 1, 0.48]),
    P(dot2, 'a', [0, 0.50, -0.235], [0, 0, 0], [1, 1, 0.48]),
  ];
}

function buildPartsLeaf() {
  // plump leaf (bevel-extruded teardrop) + stem + raised accent veins
  const shape = new THREE.Shape();
  shape.moveTo(0, -0.40);
  shape.bezierCurveTo(0.12, -0.38, 0.35, -0.20, 0.35, 0.02);
  shape.bezierCurveTo(0.35, 0.25, 0.15, 0.40, 0, 0.50);
  shape.bezierCurveTo(-0.15, 0.40, -0.35, 0.25, -0.35, 0.02);
  shape.bezierCurveTo(-0.35, -0.20, -0.12, -0.38, 0, -0.40);
  shape.closePath();
  // v9.1: plumper pillow blade — taller bevel, more layers, welded smooth normals
  const blade = puffExtrude(shape, 0.075, 0.155, 0.115, 16, 36);
  const stem = capsule(0.045, 0.09, 10, 20);
  const veinMid = capsule(0.028, 0.50, 8, 16);
  const veinSide = capsule(0.022, 0.14, 8, 14);
  const parts = [
    P(blade, 'p', [0, 0.46, 0]),
    P(stem, 'p', [0.0, 0.035, 0], [0, 0, 0.16]),
    P(veinMid, 'a', [0, 0.48, 0.178], [0, 0, 0.04]),
  ];
  // 3 pairs of side veins following the blade surface (front and a lighter set on the back)
  const sideY = [0.30, 0.46, 0.62];
  for (const y of sideY) {
    for (const sgn of [-1, 1]) {
      parts.push(P(veinSide, 'a', [sgn * 0.085, y, 0.178], [0, 0, sgn * 0.95]));
    }
  }
  const spineB = capsule(0.026, 0.44, 8, 14);
  parts.push(P(spineB, 'a', [0, 0.48, -0.178], [0, 0, 0.04]));
  return parts;
}

function buildPartsHeadphones() {
  // clay arch headband (tube along a smooth arc) + two plump ear cups + accent cushions
  const arcPts = [];
  for (let k = 0; k <= 8; k++) {
    const a = Math.PI * (k / 8);
    arcPts.push([Math.cos(a) * 0.43, 0.30 + Math.sin(a) * 0.62, 0]);
  }
  const band = tube(arcPts, 0.075, 72, 20);
  const cup = ball(0.185, 36, 26);
  const cushion = ball(0.125, 28, 20);
  return [
    P(band, 'p'),
    P(cup, 'p', [-0.455, 0.27, 0], [0, 0, 0], [0.64, 1.0, 1.0]),
    P(cup, 'p', [0.455, 0.27, 0], [0, 0, 0], [0.64, 1.0, 1.0]),
    P(cushion, 'a', [-0.395, 0.27, 0], [0, 0, 0], [0.55, 1.0, 1.0]),
    P(cushion, 'a', [0.395, 0.27, 0], [0, 0, 0], [0.55, 1.0, 1.0]),
  ];
}

const PART_BUILDERS = {
  mug: buildPartsMug, bottle: buildPartsBottle, pen: buildPartsPen, book: buildPartsBook, ball: buildPartsBall, box: buildPartsBox,
  hat: buildPartsHat, crown: buildPartsCrown, flower: buildPartsFlower, star: buildPartsStar, leaf: buildPartsLeaf, headphones: buildPartsHeadphones,
};

function getParts(propId) {
  if (!_partsCache[propId]) _partsCache[propId] = PART_BUILDERS[propId]();
  return _partsCache[propId];
}

/* ---------------------------------------------------------------- public builders */
/**
 * Build one smooth matte-clay prop.
 * @param {string} propId  one of CLAY_PROP_IDS
 * @param {string} primaryColor  body clay colour (hex)
 * @param {string} accentColor   accent clay colour (hex)
 * @param {object} [opts] { size?: number, roughness?, bumpScale?, envIntensity?, bumpMap? }
 * @returns {THREE.Group} normalised: largest side = size (default 1), bottom y=0, centred x/z, faces +Z
 */
export function buildClayProp(propId, primaryColor, accentColor, opts = {}) {
  const meta = CLAY_PROPS[propId];
  if (!meta) return null;
  const parts = getParts(propId);
  const prim = primaryColor || meta.defaults.primary;
  const acc = accentColor || meta.defaults.accent;
  const matOpts = { ...(meta.mat || {}), ...opts };
  const matP = makeClayMaterial(prim, matOpts);
  const matA = makeClayMaterial(acc, matOpts);
  const inner = new THREE.Group();
  inner.name = `clay:${propId}:inner`;
  for (const p of parts) {
    const mesh = new THREE.Mesh(p.geo, p.role === 'a' ? matA : matP);
    mesh.position.set(p.pos[0], p.pos[1], p.pos[2]);
    mesh.rotation.set(p.rot[0], p.rot[1], p.rot[2]);
    mesh.scale.set(p.scale[0], p.scale[1], p.scale[2]);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    inner.add(mesh);
  }
  inner.updateMatrixWorld(true);
  const box = tightBox3(inner);   // inner is at identity → exact vertex bounds in the prop frame
  const size = box.getSize(new V3());
  const center = box.getCenter(new V3());
  const maxDim = Math.max(size.x, size.y, size.z, 1e-4);
  const s = (opts.size ?? 1) / maxDim;
  inner.scale.setScalar(s);
  inner.position.set(-center.x * s, -box.min.y * s, -center.z * s);
  const wrap = new THREE.Group();
  wrap.name = `clay:${propId}`;
  wrap.add(inner);
  wrap.updateMatrixWorld(true);
  const grounded = tightBox3(wrap);   // residual check: local min.y must be 0 (float noise < 1e-6)
  wrap.userData = {
    clayProp: propId, name: meta.name, isClayProp: true,
    primary: '#' + matP.color.getHexString(), accent: '#' + matA.color.getHexString(),
    material: matP, materials: [matP, matA],
    size: { x: +(size.x * s).toFixed(4), y: +(size.y * s).toFixed(4), z: +(size.z * s).toFixed(4) },
    localMinY: +grounded.min.y.toFixed(6), localMaxY: +grounded.max.y.toFixed(6),
    grounding: { exact: true, method: 'vertex-tight', localMinY: +grounded.min.y.toFixed(6) },
    parts: parts.length,
    tris: propTriangles(propId),
  };
  return wrap;
}

/** per-prop attach orientation (applied before seating on a pet socket, aligned to the socket normal) */
export const CLAY_ATTACH = {
  mug: { rot: [0.16, 0.0, 0.06], embed: 0.06 },
  bottle: { rot: [0.12, 0.0, 0.08], embed: 0.07 },
  pen: { rot: [0.0, 0.0, -0.62], embed: 0.07 },
  book: { rot: [-0.34, 0.0, 0.14], embed: 0.05 },      // leaning back on the head, cover toward the camera
  ball: { rot: [0, 0.0, 0], embed: 0.12 },
  box: { rot: [0.05, 0.22, 0.0], embed: 0.09 },
  hat: { rot: [0.06, 0.0, 0.05], embed: 0.16 },
  crown: { rot: [0.0, 0.0, 0.0], embed: 0.08 },
  flower: { rot: [-0.62, 0.0, 0.22], embed: 0.05 },    // faces up-forward so the petals read from the front
  star: { rot: [-0.55, 0.0, 0.0], embed: 0.05 },
  leaf: { rot: [-0.60, 0.0, -0.42], embed: 0.05 },
  headphones: { rot: [0.0, 0.0, 0.0], embed: 0.06 },
};

/**
 * Build a clay prop seated for a pet socket: +Y = socket normal, bottom slightly embedded so it
 * hugs the clay body (never a floating plate). Largest side = 1.0 → caller applies the socket scale cap.
 */
export function buildClayAttach(propId, primaryColor, accentColor, opts = {}) {
  const g = buildClayProp(propId, primaryColor, accentColor, opts);
  if (!g) return null;
  const cfg = CLAY_ATTACH[propId] || { rot: [0, 0, 0], embed: 0.06 };
  g.rotation.set(cfg.rot[0], cfg.rot[1], cfg.rot[2]);
  g.updateMatrixWorld(true);
  // v9.1: exact ROTATED bounds in the holder frame (outer). tightBox3 uses world matrices, so g's own
  // rotation IS included (a Box3.setFromObject / inverted-root measure would ignore it again).
  // → the attach's true lowest vertex sits at −embed.
  const box = tightBox3(g);
  const center = box.getCenter(new V3());
  g.position.set(-center.x, -box.min.y - cfg.embed, -center.z);
  g.updateMatrixWorld(true);
  const outer = new THREE.Group();
  outer.name = `clayAttach:${propId}`;
  outer.add(g);
  outer.userData = { ...g.userData, clayAttach: true, attachProp: propId, attachEmbed: cfg.embed };
  return outer;
}

/** preferred pet socket for each prop when it is free (first evolve): most clay props read best on the head */
export const CLAY_PREFERRED_SLOT = {
  mug: 'head', bottle: 'head', pen: 'head', book: 'side', ball: 'side', box: 'head',
  hat: 'head', crown: 'head', flower: 'head', star: 'head', leaf: 'head', headphones: 'head',
};

export function propTriangles(propId) {
  if (!PART_BUILDERS[propId]) return 0;
  let n = 0;
  for (const p of getParts(propId)) {
    const g = p.geo;
    n += (g.index ? g.index.count : g.attributes.position.count) / 3;
  }
  return Math.round(n);
}

/** debug / verification descriptor for one prop */
export function propInfo(propId) {
  const meta = CLAY_PROPS[propId];
  if (!meta) return null;
  const parts = getParts(propId);
  return {
    id: propId, name: meta.name, hint: meta.hint,
    parts: parts.length, tris: propTriangles(propId),
    roles: { primary: parts.filter((p) => p.role === 'p').length, accent: parts.filter((p) => p.role === 'a').length },
    defaults: meta.defaults,
  };
}
