import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { clamp, mulberry32, smoothstep, lumpNoise } from './utils.js';
import { matteMat } from './clay.js';
import { CLAY_KINDS, KIND_COUNT, FRIEND_KINDS, getBodyKind, kindIndex, kindMeta } from './bodies.js';
import { FaceDecal } from './face.js';
import { traitForSeed, TRAIT_IDS } from './traits.js';
import { createGlbModel, glbReady, GLB_KINDS } from './glbmodels.js';
import { GlbFace } from './glbface.js';
import { FaceRig } from './facerig.js';
import { buildClayAttach, CLAY_PROP_IDS, CLAY_PREFERRED_SLOT, tightBox3 } from './clayProps.js';

/* ================================================================== v7 genome — identity-preserving clay evolution
   The creature NEVER changes its base silhouette, base clay colour or dot-eye identity:
     · kind     0..3  (cream seed · blue pebble · yellow grain · green block) — fixed for life
     · color    the base matte-clay colour of that kind — always >=70% of the body stays this colour
     · stage    0 clean → 1 one embedded object feature → 2 two features → 3 three features
     · features[] every absorbed object leaves ONE sculpted, flush EMBEDDED feature (never a floating
                miniature, never a leaf/sprout):
                  slot 'side' : embedded clay pad on the flank   (yellow grain: ivory collar band)
                  slot 'head' : cup-rim / socket ring on top       (yellow grain: small button disc)
                  slot 'back' : recessed medallion disc on the back
                Each is tinted with the absorbed object's dominant colour (softened clay tint).
   Plus a tiny local colour bleed (≤16%) around the feature and a squash-&-stretch absorb beat (pet.js). */

export const FEATURE_SLOTS = ['side', 'head', 'back'];
export const MAX_STAGE = 3;

const IVORY = '#EDE4D5';
const objColors = (spec) => {
  const an = spec && spec.analysis ? spec.analysis : (spec || {});
  const c = (an.colors && an.colors.length ? an.colors : spec && spec.colors) || ['#C9A98C'];
  return c.filter(Boolean).slice(0, 3);
};

export function baseGenome(seed = 1, kind = 0) {
  const idx = kindIndex(kind);
  const meta = CLAY_KINDS[idx];
  const tr = traitForSeed((seed >>> 0) || 1);
  return {
    v: 7, kind: idx, seed: seed >>> 0, color: meta.color,
    stage: 0, features: [],
    trait: tr.id,
    stats: baseStats(idx),
    summary: `${meta.name} · 1단계 · 깨끗한 클레이`,
    fingerprint: `k${idx}s${(seed >>> 0).toString(36)}`,
  };
}

function baseStats(idx) {
  const base = [
    { power: 0.42, mass: 1.05, speed: 0.42, bounce: 0.30, reach: 0.30, wobble: 0.35 }, // 0 blue pebble
    { power: 0.68, mass: 1.15, speed: 0.46, bounce: 0.34, reach: 0.30, wobble: 0.30 }, // 1 green block
    { power: 0.58, mass: 0.78, speed: 0.78, bounce: 0.55, reach: 0.36, wobble: 0.75 }, // 2 yellow grain
    { power: 0.50, mass: 0.95, speed: 0.55, bounce: 0.45, reach: 0.32, wobble: 0.50 }, // 3 cream seed
  ][idx] || {};
  return { ...base };
}

function featureFromSpec(spec, slot, variant) {
  const an = spec && spec.analysis ? spec.analysis : {};
  const colors = objColors(spec);
  const label = an.aiLabel || spec.aiLabel || (an._template ? String(an._template) : null) || '물건';
  const f = {
    slot, variant,
    color: colors[0] || '#C9A98C',
    colors,
    fingerprint: an.fingerprint || spec.fingerprint || spec.id || ('f' + variant),
    label,
    method: spec.method || null,
  };
  // v9.0 clay fusion: a clay-library item becomes a smooth clay prop seated on the pet socket
  if (an.propId && CLAY_PROP_IDS.includes(an.propId)) {
    f.propId = an.propId;
    f.primaryColor = an.primaryColor || colors[0] || '#C9A98C';
    f.accentColor = an.accentColor || colors[1] || '#EDE4D5';
    f.clayScale = an.clayScale ?? 1;
  }
  return f;
}

/** evolve: keep kind/colour, accumulate one new embedded feature per absorbed object (max 3) */
export function deriveGenome(prev, absorbedSpecs = [], opts = {}) {
  const g = prev ? JSON.parse(JSON.stringify(prev)) : baseGenome(opts.seed ?? 1, opts.kind ?? 0);
  const idx = kindIndex(g.kind);
  const meta = CLAY_KINDS[idx];
  g.stage = clamp(g.stage || 0, 0, MAX_STAGE);
  g.features = Array.isArray(g.features) ? g.features : [];
  const specs = (absorbedSpecs || []).filter(Boolean);
  if (g.stage < MAX_STAGE && specs.length) {
    const usedSlots = new Set(g.features.map((f) => f.slot));
    const freeSlots = FEATURE_SLOTS.filter((s) => !usedSlots.has(s));
    let slot = freeSlots[0] || FEATURE_SLOTS[g.stage % FEATURE_SLOTS.length];
    const spec = specs[specs.length - 1]; // the newest absorbed object shapes this stage
    // v9.0: a clay prop prefers its natural socket (crown / hat / flower on the head, book / ball on the side…)
    const specAn = (spec && spec.analysis) || {};
    if (specAn.propId && CLAY_PREFERRED_SLOT[specAn.propId] && freeSlots.includes(CLAY_PREFERRED_SLOT[specAn.propId])) {
      slot = CLAY_PREFERRED_SLOT[specAn.propId];
    }
    g.features.push(featureFromSpec(spec, slot, g.stage));
    g.stage += 1;
    // stats grow a little with each absorbed object (object-driven battle strength)
    const an = spec.analysis || {};
    const soft = clamp(an.softness ?? 0.5, 0, 1), el = clamp(an.elasticity ?? 0.3, 0, 1);
    g.stats = g.stats || baseStats(idx);
    g.stats.mass = +(g.stats.mass + 0.06 * (an.mass ?? 1) / 1.2).toFixed(3);
    g.stats.power = +(g.stats.power + 0.10 + soft * 0.06).toFixed(3);
    g.stats.bounce = +(g.stats.bounce + el * 0.07).toFixed(3);
    g.stats.speed = +(g.stats.speed + 0.03).toFixed(3);
    g.stats.wobble = +(g.stats.wobble + 0.04).toFixed(3);
  }
  const last = g.features[g.features.length - 1];
  g.summary = `${meta.name} · ${g.stage + 1}단계 · ` + (g.features.length
    ? g.features.map((f) => `${f.slot === 'side' ? '옆' : f.slot === 'head' ? '위' : '뒤'}:${f.label}`).join(' + ')
    : '깨끗한 클레이');
  g.fingerprint = `${g.fingerprint.split('|')[0]}|${g.stage}|${g.features.map((f) => f.fingerprint).join(',')}`;
  void last;
  return g;
}

/** switch the creature's clay body kind while keeping its evolution features */
export function switchKind(genome, kind) {
  const idx = kindIndex(kind);
  const g = genome ? JSON.parse(JSON.stringify(genome)) : baseGenome(1, idx);
  g.kind = idx;
  g.color = CLAY_KINDS[idx].color;
  const meta = CLAY_KINDS[idx];
  g.summary = `${meta.name} · ${(g.stage || 0) + 1}단계 · ` + ((g.features || []).length
    ? g.features.map((f) => `${f.slot === 'side' ? '옆' : f.slot === 'head' ? '위' : '뒤'}:${f.label}`).join(' + ')
    : '깨끗한 클레이');
  return g;
}

/** opponent genome for the battle arena (random kind + 1–2 synthetic absorbed-object features) */
export function randomGenome(rng = Math.random) {
  // v8.3: opponents are drawn from the three modelled friends only (Pebble · Blocky · Seed) — never Grain
  const kind = FRIEND_KINDS[Math.floor(rng() * FRIEND_KINDS.length)];
  const seed = Math.floor(rng() * 1e9) >>> 0;
  const g = baseGenome(seed, kind);
  const palette = [
    ['#C96F4A', '#E0A47A'], ['#6E8FB8', '#A9C0DA'], ['#D8B25E', '#EBD79B'],
    ['#8E9E7A', '#BEC8AC'], ['#9C7BA8', '#C6AFD0'], ['#B85F5F', '#DBA3A3'],
  ];
  const n = 1 + Math.floor(rng() * 2);
  for (let i = 0; i < n; i++) {
    const pal = palette[Math.floor(rng() * palette.length)];
    g.features.push({
      slot: FEATURE_SLOTS[g.features.length % FEATURE_SLOTS.length],
      variant: i, color: pal[0], colors: pal, fingerprint: 'opp' + seed + '_' + i,
      label: ['머그', '병', '돌', '열매'][Math.floor(rng() * 4)], method: 'demo',
    });
    g.stage += 1;
  }
  g.stage = Math.min(MAX_STAGE, g.stage);
  const tr = TRAIT_IDS[Math.floor(rng() * TRAIT_IDS.length)];
  g.trait = tr;
  g.stats.power += 0.05 + rng() * 0.1;
  g.summary = `${CLAY_KINDS[kind].name} · ${g.stage + 1}단계 경쟁자`;
  return g;
}

/* ---------------------------------------------------------------- feature meshes (embedded clay) */
function featureHolder(anchor, alignAxis = 'y') {
  const holder = new THREE.Group();
  holder.position.copy(anchor.pos);
  if (alignAxis === 'y') {
    holder.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), anchor.normal.clone().normalize());
  } else if (alignAxis === 'z') {
    holder.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), anchor.axis.clone().normalize());
  }
  return holder;
}

/* v8.1 — pastel clay tone for the code-built evolution attachments: every absorbed-object colour is pulled
   toward warm ivory and its saturation/lightness clamped so the caps, rims and pads sit in the same soft
   matte family as the brightened `.glb` clay instead of popping out as dark, saturated plastic. */
const _ivoryCol = new THREE.Color('#E7DCC8');   // v8.1 warm cream clay (was stark near-white #EDE4D5)
function pastelize(c, mix = 0.44, maxS = 0.23, minL = 0.56, maxL = 0.86) {
  const o = c.clone().lerp(_ivoryCol, mix);
  const hsl = { h: 0, s: 0, l: 0 };
  o.getHSL(hsl);
  o.setHSL(hsl.h, Math.min(hsl.s, maxS), Math.min(maxL, Math.max(hsl.l, minL)));
  return o;
}

/* v9.0 — smooth clay prop seated on a pet socket (holder +Y = socket normal, handled by featureHolder).
   The prop lives inside a `settle` group so the evolve swap can squash-&-bounce it onto the body (pet.js). */
function buildClayFeature(f, anchor, i) {
  const prim = f.primaryColor || f.color || (f.colors && f.colors[0]) || '#C9A98C';
  const acc = f.accentColor || (f.colors && f.colors[1]) || '#EDE4D5';
  const attach = buildClayAttach(f.propId, prim, acc);
  if (!attach) return null;
  const holder = new THREE.Group();
  holder.position.copy(anchor.pos);
  const n = anchor.normal.clone().normalize();
  if (f.slot === 'head') {
    // the head ray-anchor normal leans diagonally off the shoulder (blocky: −0.60 x) — pull it strongly toward
    // world-up (v9.1: 0.80) so the prop stands upright on the crown instead of jutting sideways over the face
    n.lerp(new THREE.Vector3(0, 1, 0), 0.80).normalize();
    holder.position.addScaledVector(anchor.normal, -0.022);
  }
  holder.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), n);
  const settle = new THREE.Group();
  settle.name = 'claySettle';
  settle.add(attach);
  holder.add(settle);
  const meshes = [];
  attach.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; meshes.push(o); } });
  return {
    holder, settle, slot: f.slot, index: i, label: f.label, isClay: true, propId: f.propId,
    primaryColor: prim, accentColor: acc, color: f.color || prim, clayMeshes: meshes.length,
    basePos: holder.position.clone(), baseQuat: holder.quaternion.clone(),
    swayX: 0, swayZ: 0, velX: 0, velZ: 0,
    spr: { ax: 0, az: 0, vx: 0, vz: 0, delay: 0.045 + i * 0.06, k: 112 / (1 + i * 0.28), c: 8.6 },
  };
}

/* ================================================================== v9.1 — seat a clay prop on the REAL body surface
   Andrew's v9.0 review measured Leaf/Flower attach faces floating +.112/+.043 and Crown +.078. Three causes:
     (1) Box3.setFromObject pads the box of rotated meshes → the prop's true bottom was above y=0
     (2) the per-prop `embed` was in prop-local units, shrunk again by the socket scale (~0.3) → ~0.01 mm
     (3) a flat prop base on a curved head top floats at its rim
   v9.1 fixes all three: the exact lowest contact vertices ray-cast along −socket-normal onto the real body
   meshes, and the holder shifts along −normal until the WORST contact gap = −CLAY_SEAT_EMBED (slightly sunk).
   Head sockets are clamped behind the face plane (no attachment can sit in front of the eyes/mouth). */
const CLAY_SEAT_EMBED = 0.015;
const _seatRay = new THREE.Raycaster();
const _seatN = new THREE.Vector3();
const _seatV = new THREE.Vector3();
const _seatDir = new THREE.Vector3();
const _seatHitN = new THREE.Vector3();

function clayAttachVertexArray(holder) {
  // vertices of the attach in the holder's parent (creature group) frame
  holder.updateMatrixWorld(true);
  const out = [];
  holder.traverse((o) => {
    if (!o.isMesh || !o.geometry) return;
    const pos = o.geometry.attributes && o.geometry.attributes.position;
    if (!pos) return;
    const m = o.matrixWorld;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
      out.push(m.elements[0] * x + m.elements[4] * y + m.elements[8] * z + m.elements[12],
               m.elements[1] * x + m.elements[5] * y + m.elements[9] * z + m.elements[13],
               m.elements[2] * x + m.elements[6] * y + m.elements[10] * z + m.elements[14]);
    }
  });
  return out;
}

function faceProtectBox(face, W) {
  if (!face) return null;
  const { L, R, M } = face;
  return {
    x0: Math.min(L.x, R.x) - 0.08 * W, x1: Math.max(L.x, R.x) + 0.08 * W,
    y0: M.y - 0.12 * W, y1: Math.max(L.y, R.y) + 0.10 * W,
    z0: Math.min(L.z, R.z, M.z) - 0.06 * W,
  };
}

function measureSeatGap(pts, nrm, bodyMeshes, dbg, opts = {}) {
  // worst (largest) gap between bottom-band vertices and the body surface along −normal
  const alignMin = opts.alignMin ?? 0.45;
  const refN = opts.refN ?? null;
  const maxDrop = opts.maxDrop ?? 1e9;
  let minN = Infinity, maxN = -Infinity;
  for (let i = 0; i < pts.length; i += 3) {
    const d = pts[i] * nrm.x + pts[i + 1] * nrm.y + pts[i + 2] * nrm.z;
    if (d < minN) minN = d; if (d > maxN) maxN = d;
  }
  const H = Math.max(1e-4, maxN - minN);
  const band = minN + H * 0.30;
  const count = pts.length / 3;
  const stride = Math.max(1, Math.floor(count / 160));
  let gapMax = -Infinity, gapMin = Infinity, hits = 0, overhang = 0, dropped = 0;
  for (let i = 0; i < count; i += stride) {
    const px = pts[i * 3], py = pts[i * 3 + 1], pz = pts[i * 3 + 2];
    const dn = px * nrm.x + py * nrm.y + pz * nrm.z;
    if (dn > band) continue;
    _seatV.set(px + nrm.x * 0.9, py + nrm.y * 0.9, pz + nrm.z * 0.9);
    _seatRay.set(_seatV, _seatDir.copy(nrm).negate());
    _seatRay.near = 0; _seatRay.far = 2.4;
    const hit = _seatRay.intersectObjects(bodyMeshes, false)[0];
    if (!hit) continue;
    // v9.1: ignore overhang hits on the body's rounded shoulder / side (face normal not facing the socket):
    // a flat base that sticks out past the crown edge is not "resting" on that side wall — counting it as a
    // contact gap would sink the whole prop into the body.
    _seatHitN.copy(hit.face ? hit.face.normal : _seatDir).transformDirection(hit.object.matrixWorld);
    const align = _seatHitN.x * nrm.x + _seatHitN.y * nrm.y + _seatHitN.z * nrm.z;
    const hitN = hit.point.x * nrm.x + hit.point.y * nrm.y + hit.point.z * nrm.z;
    if (align < alignMin) { overhang++; continue; }
    if (refN !== null && hitN < refN - maxDrop) { dropped++; continue; }
    const gap = (px - hit.point.x) * nrm.x + (py - hit.point.y) * nrm.y + (pz - hit.point.z) * nrm.z;
    if (gap > gapMax) gapMax = gap;
    if (gap < gapMin) gapMin = gap;
    if (dbg && dbg.length < 60) dbg.push([+(px).toFixed(3), +(py).toFixed(3), +(pz).toFixed(3), +(hit.point.y).toFixed(3), +gap.toFixed(3), +dn.toFixed(3), +align.toFixed(2)]);
    hits++;
  }
  return { gapMax: hits ? gapMax : null, gapMin: hits ? gapMin : null, hits, overhang, dropped, band: +band.toFixed(3), minN: +minN.toFixed(3), maxN: +maxN.toFixed(3) };
}

function seatClayNode(node, ctx) {
  const holder = node.holder;
  const bodyMeshes = ctx && ctx.bodyMeshes;
  if (!bodyMeshes || !bodyMeshes.length) return;
  const nrm = _seatN.set(0, 1, 0).applyQuaternion(holder.quaternion).normalize();
  const face = ctx.face || null;
  const W = ctx.width || 0.9;
  // ---- head socket clamp: never in front of the face plane (keeps props on the crown, behind the forehead)
  if (node.slot === 'head' && face) {
    const faceZ = Math.min(face.L.z, face.R.z, face.M.z);
    const maxZ = faceZ - 0.24 * W;
    if (holder.position.z > maxZ) holder.position.z = maxZ;
    const maxX = 0.30 * W;                       // keep the footprint on the crown, not hanging off a corner
    if (holder.position.x > maxX) holder.position.x = maxX;
    if (holder.position.x < -maxX) holder.position.x = -maxX;
    const eyeY = Math.max(face.L.y, face.R.y);
    const minSocketY = eyeY + 0.10 * W;
    if (holder.position.y < minSocketY) holder.position.y = minSocketY;
  }
  holder.updateMatrixWorld(true);
  let pts = clayAttachVertexArray(holder);
  const dbg = ctx.dbg || null;
  // socket-centre surface height reference (to drop overhang hits far below the crown)
  let refN = null;
  {
    _seatV.copy(holder.position).addScaledVector(nrm, 0.9);
    _seatRay.set(_seatV, _seatDir.copy(nrm).negate());
    _seatRay.near = 0; _seatRay.far = 2.4;
    const h0 = _seatRay.intersectObjects(bodyMeshes, false)[0];
    if (h0) refN = h0.point.x * nrm.x + h0.point.y * nrm.y + h0.point.z * nrm.z;
  }
  const seatOpts = { alignMin: 0.45, refN, maxDrop: 0.13 * W };
  let m = measureSeatGap(pts, nrm, bodyMeshes, dbg ? (node._seatDebug = []) : null, seatOpts);
  node._seatPre = { gapMax: m.gapMax, gapMin: m.gapMin, hits: m.hits, overhang: m.overhang, dropped: m.dropped, band: m.band, minN: m.minN, maxN: m.maxN, refN };
  node.seatGapBefore = m.gapMax === null ? null : +m.gapMax.toFixed(4);
  if (m.hits > 0) {
    // shift along −normal so the worst contact gap = −embed — capped at half the prop height so a flat
    // bottom wider than the curved crown never vanishes completely into the body.
    const Hn = Math.max(1e-4, m.maxN - m.minN);
    const want = m.gapMax + CLAY_SEAT_EMBED;
    const maxSink = Hn * 0.50;
    const delta = Math.min(want, maxSink);
    node.seatClamped = want > maxSink + 1e-6;
    holder.position.addScaledVector(nrm, -delta);
    holder.updateMatrixWorld(true);
    node.seatShift = +(node.seatShift || 0) - delta;
    pts = clayAttachVertexArray(holder);
  }
  // ---- face protect guard: if any attach vertex reaches into the face window (in front of the face),
  // lift the whole prop along +Y until the front overhang clears the eye line.
  let guardLift = 0;
  const fb = faceProtectBox(face, W);
  if (fb) {
    let overMinY = Infinity;
    for (let i = 0; i < pts.length; i += 3) {
      const x = pts[i], y = pts[i + 1], z = pts[i + 2];
      if (x >= fb.x0 && x <= fb.x1 && z >= fb.z0 && y <= fb.y1) { if (y < overMinY) overMinY = y; }
    }
    if (overMinY < fb.y1) {
      guardLift = fb.y1 - overMinY;
      holder.position.y += guardLift;
      holder.updateMatrixWorld(true);
      pts = clayAttachVertexArray(holder);
    }
  }
  const finalM = measureSeatGap(pts, nrm, bodyMeshes, null, seatOpts);
  node.seatGap = finalM.gapMax === null ? null : +finalM.gapMax.toFixed(4);
  node.seatGapMin = finalM.gapMin === null ? null : +finalM.gapMin.toFixed(4);
  node.seatHits = finalM.hits;
  node.seatGuardLift = +guardLift.toFixed(4);
  node.seatEmbed = CLAY_SEAT_EMBED;
  node.seatClamped = !!node.seatClamped;
  node.seatNormal = [+nrm.x.toFixed(3), +nrm.y.toFixed(3), +nrm.z.toFixed(3)];
  // seating moved/scaled the holder → refresh the sway rest pose + color-bleed anchor
  node.basePos = holder.position.clone();
  node.baseQuat = holder.quaternion.clone();
}

function buildFeature(f, kd, kindIdx, i, ctx = null) {
  const slot = f.slot;
  if (!kd.anchors[slot]) return null;
  const anchor = kd.anchors[slot];
  // v9.0: a clay-library feature builds its own smooth clay prop on the socket (no legacy code-shape)
  if (f.propId && CLAY_PROP_IDS.includes(f.propId)) {
    const clayNode = buildClayFeature(f, anchor, i);
    if (clayNode) return clayNode;
  }
  const raw = new THREE.Color(f.color || (f.colors && f.colors[0]) || '#C9A98C');
  // v8.4 (Mash P1 #4): pull the attachment colour further toward the warm ivory clay family (less
  // saturated / lighter) so a bright scanned toy never pops out of the matte pastel body.
  const soft = pastelize(raw, 0.46);
  const softHex = '#' + soft.getHexString();
  const darkHex = '#' + pastelize(raw, 0.30, 0.20, 0.46).multiplyScalar(0.92).getHexString();
  const ivory = IVORY;
  // v7.1: attachments are sized from the body's real extents (v7 scaled them from height only, so the flat
  // blue pebble got 0.7× features that read as tiny thin plates). Now every attachment is a chunky clay piece.
  const W = kd.width || 0.9;      // body width  (x)
  const D = kd.depth || 0.9;      // body depth  (z)
  const H = kd.height || 0.7;

  let holder, meshes = [];

  if (slot === 'side' && kindIdx === 2) {
    // YELLOW GRAIN: ivory collar band wrapped around the neck (thicker clay tube)
    holder = featureHolder(anchor, 'z');
    const bandMat = matteMat({ color: '#' + new THREE.Color(ivory).lerp(raw, 0.10).getHexString() });
    const g = new THREE.TorusGeometry(0.205, 0.064, 18, 48);
    g.scale(1, 1, 1.85); // wider along the neck axis
    const m = new THREE.Mesh(g, bandMat);
    holder.add(m); meshes.push(m);
  } else if (slot === 'head' && kindIdx === 2) {
    // YELLOW GRAIN: chunky embedded button disc on the head-top
    holder = featureHolder(anchor, 'y');
    holder.position.addScaledVector(anchor.normal, -0.012);
    const discMat = matteMat({ color: softHex });
    const rimMat = matteMat({ color: ivory });
    const disc = new THREE.Mesh(new THREE.CylinderGeometry(0.074, 0.078, 0.050, 30), discMat);
    disc.position.y = 0.010; holder.add(disc); meshes.push(disc);
    const rim = new THREE.Mesh(new THREE.TorusGeometry(0.080, 0.024, 14, 36), rimMat);
    rim.rotation.x = Math.PI / 2; rim.position.y = 0.028; holder.add(rim); meshes.push(rim);
  } else if (slot === 'head' && kindIdx === 1) {
    // GREEN BLOCK: thick terracotta-style lid + knob sitting on the monolith crown (master sheet row 3)
    holder = featureHolder(anchor, 'y');
    holder.position.addScaledVector(anchor.normal, -0.028);
    const lidMat = matteMat({ color: '#' + pastelize(raw.clone().lerp(new THREE.Color('#D7A07E'), 0.35), 0.40, 0.20, 0.58, 0.84).getHexString() });
    const knobMat = matteMat({ color: '#' + pastelize(new THREE.Color('#E7DCC8').lerp(raw, 0.14), 0.2, 0.2, 0.56, 0.84).getHexString() });
    const lidR = W * 0.265;
    const lid = new THREE.Mesh(new THREE.SphereGeometry(lidR, 32, 18, 0, Math.PI * 2, 0, Math.PI * 0.52), lidMat);
    lid.scale.set(1, 0.42, 1); lid.position.y = 0.012; holder.add(lid); meshes.push(lid);
    const rim = new THREE.Mesh(new THREE.TorusGeometry(lidR * 0.97, lidR * 0.16, 14, 40), lidMat);
    rim.rotation.x = Math.PI / 2; rim.position.y = 0.012; holder.add(rim); meshes.push(rim);
    const knob = new THREE.Mesh(new THREE.SphereGeometry(lidR * 0.24, 20, 14), knobMat);
    knob.scale.set(1, 0.82, 1); knob.position.y = lidR * 0.42 + 0.012; holder.add(knob); meshes.push(knob);
  } else if (slot === 'head') {
    // BLUE PEBBLE / CREAM SEED: thick cream cup rim (master-sheet cup collar) with a recessed clay bottom
    holder = featureHolder(anchor, 'y');
    const cream = kindIdx === 3;
    const outerR = W * (cream ? 0.26 : 0.145);   // outer radius of the rim (blue ≈ 0.15, cream ≈ 0.19)
    const tube = outerR * (cream ? 0.27 : 0.235);
    const R = outerR - tube;
    holder.position.addScaledVector(anchor.normal, cream ? -0.045 : -0.030);
    if (cream) {
      // the sheet shows the cream seed's cup rim perched at a jaunty tilt
      holder.quaternion.multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(0.10, 0, 0.24)));
    }
    const rimHex = '#' + pastelize(new THREE.Color('#E7DCC8').lerp(raw, 0.42), 0.0, 0.22, 0.42, 0.79).getHexString();
    const rimMat = matteMat({ color: rimHex });
    const innerMat = matteMat({ color: '#' + new THREE.Color('#E7DCC8').lerp(new THREE.Color('#9A8E7C'), 0.38).getHexString() });
    const rimGeo = new THREE.TorusGeometry(R, tube, 18, 48);
    rimGeo.scale(1, 1, 1.62); // taller clay wall along the normal (thick cup lip, not a wire ring)
    const rim = new THREE.Mesh(rimGeo, rimMat);
    rim.rotation.x = Math.PI / 2; rim.position.y = tube * 0.6; holder.add(rim); meshes.push(rim);
    const fill = new THREE.Mesh(new THREE.CylinderGeometry(R + tube * 0.15, R - tube * 0.15, tube * 1.95, 36), innerMat);
    fill.position.y = tube * 0.35; holder.add(fill); meshes.push(fill);
  } else if (slot === 'side') {
    holder = featureHolder(anchor, 'y');
    if (kindIdx === 1) {
      // GREEN BLOCK: thick rolled scroll stuck vertically on the flank (chunky clay roll)
      holder.position.addScaledVector(anchor.normal, -0.060);
      const rollMat = matteMat({ color: softHex });
      const capMat = matteMat({ color: '#' + pastelize(new THREE.Color('#E7DCC8').lerp(raw, 0.16), 0, 0.2, 0.5, 0.81).getHexString() });
      const roll = new THREE.Mesh(new THREE.CapsuleGeometry(0.082, 0.15, 10, 24), rollMat);
      roll.rotation.z = Math.PI / 2; // capsule axis → vertical (world y) after the holder aligns y→normal
      roll.position.y = 0.020; holder.add(roll); meshes.push(roll);
      const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.062, 0.062, 0.034, 24), capMat);
      cap.rotation.z = Math.PI / 2; cap.position.set(0.018, 0.106, 0); holder.add(cap); meshes.push(cap);
    } else if (kindIdx === 3) {
      // CREAM SEED: thick round ribbed cap disc (the blue-grey cap of the master sheet, in object colour)
      holder.position.addScaledVector(anchor.normal, -0.045);
      const capMat = matteMat({ color: softHex });
      const rimMat = matteMat({ color: '#' + pastelize(raw.clone().lerp(new THREE.Color('#F0EAE0'), 0.38), 0.1, 0.2).getHexString() });
      const disc = new THREE.Mesh(new THREE.CylinderGeometry(0.110, 0.119, 0.090, 30), capMat);
      disc.position.y = 0.048; holder.add(disc); meshes.push(disc);
      const rim = new THREE.Mesh(new THREE.TorusGeometry(0.110, 0.023, 14, 40), rimMat);
      rim.rotation.x = Math.PI / 2; rim.position.y = 0.088; holder.add(rim); meshes.push(rim);
      // raised ribs so the silhouette reads as a chunky ridged cap
      for (let q = 0; q < 8; q++) {
        const a = (q / 8) * Math.PI * 2;
        const rib = new THREE.Mesh(new THREE.CapsuleGeometry(0.013, 0.074, 4, 8), rimMat);
        rib.position.set(Math.cos(a) * 0.114, 0.046, Math.sin(a) * 0.114);
        holder.add(rib); meshes.push(rib);
      }
    } else {
      // BLUE PEBBLE: thick wavy clay handle pad (-v7 was a 0.04 thin plate)
      holder.position.addScaledVector(anchor.normal, -0.052);
      const padMat = matteMat({ color: softHex });
      const pad = new THREE.Mesh(new RoundedBoxGeometry(0.30, 0.12, 0.21, 5, 0.055), padMat);
      pad.position.y = 0.030; holder.add(pad); meshes.push(pad);
      // outer rolled lobe → wavy handle silhouette like the master sheet
      const lobe = new THREE.Mesh(new THREE.SphereGeometry(0.075, 20, 14), padMat);
      lobe.scale.set(1.55, 0.72, 1.0); lobe.position.set(0.02, 0.095, 0); holder.add(lobe); meshes.push(lobe);
    }
  } else {
    // back medallion: thick ivory ring + recessed clay disc
    holder = featureHolder(anchor, 'y');
    holder.position.addScaledVector(anchor.normal, -0.022);
    const rimMat = matteMat({ color: '#' + pastelize(new THREE.Color('#E7DCC8').lerp(raw, 0.40), 0.0, 0.22, 0.42, 0.79).getHexString() });
    const discMat = matteMat({ color: softHex });
    const R = clamp(W * 0.085, 0.085, 0.125);
    const rim = new THREE.Mesh(new THREE.TorusGeometry(R, R * 0.36, 14, 40), rimMat);
    rim.rotation.x = Math.PI / 2; rim.position.y = 0.020; holder.add(rim); meshes.push(rim);
    const disc = new THREE.Mesh(new THREE.CylinderGeometry(R - R * 0.22, R - R * 0.22, 0.058, 32), discMat);
    disc.position.y = 0.002; holder.add(disc); meshes.push(disc);
  }

  for (const m of meshes) {
    m.castShadow = true; m.receiveShadow = true;
    // same matte-clay PBR family as the `.glb` bodies (matte roughness, soft studio env response)
    const mats = Array.isArray(m.material) ? m.material : [m.material];
    for (const mt of mats) {
      if (!mt) continue;
      mt.roughness = 0.97;
      mt.metalness = 0;
      mt.envMapIntensity = 0.82; // v8.4: was 0.9 → less sheen, closer to the matte clay body
    }
  }
  return {
    holder, slot, index: i, label: f.label,
    basePos: holder.position.clone(), baseQuat: holder.quaternion.clone(),
    swayX: 0, swayZ: 0, velX: 0, velZ: 0,
    // v7.1 traveling-wave spring state (damped angular spring + per-feature delay, driven in pet.js)
    spr: { ax: 0, az: 0, vx: 0, vz: 0, delay: 0.035 + i * 0.055, k: 120 / (1 + i * 0.28), c: 9.2 },
  };
}

/* ---------------------------------------------------------------- tiny stubby limb geometry (shared) */
let _limbGeo = null;
function limbGeometry() {
  if (_limbGeo) return _limbGeo;
  const g = new THREE.SphereGeometry(1, 18, 14);
  const n = g.attributes.position.count;
  const col = new Float32Array(n * 3);
  for (let i = 0; i < n * 3; i++) col[i] = 0.88; // a touch deeper than the body clay, like the reference nubs
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  _limbGeo = g;
  return g;
}

/* ---------------------------------------------------------------- v8 `.glb` creature (static sculpted mesh)
   Same contract as the procedural builder: a group centred on the body with the floor at y = −bodyCenterY,
   evolution features anchored on the real model surface, and a face layer with the same API. */
function buildGlbCreature(genome, idx) {
  const model = createGlbModel(idx);
  if (!model) return null;
  const meta = kindMeta(idx);
  const trait = traitForSeed(genome.seed ?? 1);
  const spec = GLB_KINDS[idx] || {};
  const group = new THREE.Group();
  group.add(model.wrap);

  const bodyMeshes = [];
  model.wrap.traverse((o) => { if (o.isMesh) bodyMeshes.push(o); });

  // face layer + 3D face rig are resolved on the CLEAN body first (ray-cast anchors on the bare .glb mesh),
  // before any attachment holder joins the group — the face anchors also drive the v9.1 face-protect clamp.
  const face = new GlbFace({
    group,
    topY: model.dims.height * 0.5 + (spec.emoteY ?? 0.2),
    size: spec.emoteSize ?? 0.28,
    blush: spec.blush || null, bodyW: model.dims.width, bodyH: model.dims.height,
  });
  if (spec.emoteZ) face.emoteZ = spec.emoteZ;
  let faceRig = null;
  try { faceRig = new FaceRig({ group, overlay: !!(spec && spec.blank), expr: 'calm' }); } catch (e) { faceRig = null; }
  const faceAnchors = faceRig && faceRig.anchors ? {
    L: faceRig.anchors.FaceAnchorL.pos, R: faceRig.anchors.FaceAnchorR.pos, M: faceRig.anchors.FaceAnchorMouth.pos,
  } : null;
  const seatCtx = { bodyMeshes, face: faceAnchors, width: model.dims.width };

  // evolution attachments: sized from the .glb's real extents, placed on its real surface (ray anchors)
  const kdGlb = { width: model.dims.width, depth: model.dims.depth, height: model.dims.height, anchors: model.anchors };
  // v8.4 (Mash P1 #4): scale cap — an attachment may never grow past ~1/3 of the body's largest side,
  // and a head piece must stay narrower than 40% of the body width (side pieces ≤45% of body height).
  // This keeps the lid on the tall Blocky crown (was 45% of the body's largest side, covering the pet)
  // and trims the Pebble flank pad to sit in proportion.
  const refDim = Math.max(model.dims.width, model.dims.height, model.dims.depth);
  const capForSlot = {
    head: Math.min(refDim * 0.30, model.dims.width * 0.30),
    side: Math.min(refDim * 0.34, model.dims.height * 0.45),
    back: refDim * 0.30,
  };
  const features = [];
  for (const f of genome.features || []) {
    const node = buildFeature(f, kdGlb, idx, features.length, seatCtx);
    if (!node) continue;
    let fs = (spec.featureScale || {})[f.slot] || 1;
    if (node.isClay) {
      // v9.1: cap from the exact rotated bounds (tight box in the holder frame, not a padded AABB)
      const fb = tightBox3(node.holder);
      const fsize = fb.getSize(new THREE.Vector3());
      const fMax = Math.max(fsize.x, fsize.y, fsize.z);
      const cap = capForSlot[f.slot] || refDim * 0.34;
      if (fMax * fs > cap) fs = cap / Math.max(1e-4, fMax);
      node.appliedScale = +fs.toFixed(3);
      if (Math.abs(fs - 1) > 1e-4) node.holder.scale.setScalar(fs);
      // v9.1: seat on the real body surface (raycast gap = −embed) + face-protect clamp
      group.updateMatrixWorld(true);
      seatClayNode(node, seatCtx);
      node.seated = true;
    } else {
      node.holder.updateWorldMatrix(true, true);
      const fsize = new THREE.Box3().setFromObject(node.holder).getSize(new THREE.Vector3());
      const fMax = Math.max(fsize.x, fsize.y, fsize.z);
      const cap = capForSlot[f.slot] || refDim * 0.34;
      if (fMax * fs > cap) fs = cap / Math.max(1e-4, fMax);
      node.appliedScale = +fs.toFixed(3);
      if (Math.abs(fs - 1) > 1e-4) node.holder.scale.setScalar(fs);
    }
    features.push(node);
  }
  for (let i = 0; i < features.length; i++) {
    const fdef = (genome.features || [])[i];
    features[i].color = fdef ? (fdef.color || (fdef.colors && fdef.colors[0])) : null;
  }
  for (const node of features) group.add(node.holder);

  return {
    group, bodyMesh: bodyMeshes[0], bodyMeshes, bodyMat: model.material, face, faceRig, faceMesh: null,
    soft: model.soft || null, surface: model.surface, anchors: model.anchors, features, limbs: [],
    height: model.height, bodyCenterY: model.bodyCenterY, colliderR: model.colliderR,
    trait, kind: idx, meta, summary: genome.summary, faceSpec: null,
    glbMode: true, glbTris: model.tris, glbScale: model.scale, glbDims: { width: model.dims.width, height: model.dims.height, depth: model.dims.depth },
    shadow: model.shadow, floorOffset: +(model.dims.minY + model.bodyCenterY).toFixed(4),
  };
}

/* ---------------------------------------------------------------- creature builder */
export function buildCreature(genome) {
  const idx = kindIndex(genome.kind);
  if (glbReady(idx)) {
    const glbCreature = buildGlbCreature(genome, idx);
    if (glbCreature) return glbCreature;
  }
  const kd = getBodyKind(idx);
  const meta = kindMeta(idx);
  const trait = traitForSeed(genome.seed ?? 1);
  const group = new THREE.Group();

  const baseColor = new THREE.Color(genome.color || meta.color);
  const bodyMat = matteMat({ color: baseColor.clone(), vertexColors: true, emissive: '#fff0d8', emissiveIntensity: 0 });

  const features = [];
  for (const f of genome.features || []) {
    const node = buildFeature(f, kd, idx, features.length);
    if (node) features.push(node);
  }

  const bodyMeshes = [];
  for (const part of kd.meshes) {
    const geo = part.geo.clone();
    const pos = geo.attributes.position;
    const nV = pos.count;
    const colors = new Float32Array(nV * 3);
    const h = kd.height;
    for (let i = 0; i < nV; i++) {
      const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
      const t = clamp((y + h / 2) / Math.max(0.01, h), 0, 1);
      let mul = 0.895 + 0.105 * smoothstep(0.0, 0.34, t);
      mul += lumpNoise(x * 4.2, y * 4.2, z * 4.2, 5 + idx) * 0.012;
      let r = mul, g = mul, b = mul;
      // tiny local colour bleed around each embedded feature (keeps >=84% of the body pure base colour)
      for (const node of features) {
        const p = node.basePos;
        const d = Math.hypot(x - p.x, y - p.y, z - p.z);
        const reach = 0.34;
        if (d < reach) {
          const k = Math.pow(1 - d / reach, 2) * 0.16;
          const fc = new THREE.Color(node.color || '#C9A98C');
          r *= 1 + (clamp(fc.r / Math.max(0.02, baseColor.r), 0.6, 1.5) - 1) * k;
          g *= 1 + (clamp(fc.g / Math.max(0.02, baseColor.g), 0.6, 1.5) - 1) * k;
          b *= 1 + (clamp(fc.b / Math.max(0.02, baseColor.b), 0.6, 1.5) - 1) * k;
        }
      }
      colors[i * 3] = clamp(r, 0, 1.3); colors[i * 3 + 1] = clamp(g, 0, 1.3); colors[i * 3 + 2] = clamp(b, 0, 1.3);
    }
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    const mesh = new THREE.Mesh(geo, bodyMat);
    mesh.castShadow = true; mesh.receiveShadow = true;
    group.add(mesh);
    bodyMeshes.push(mesh);
  }
  // attach colour to feature nodes for the bleed math above (feature colors stored on node)
  for (let i = 0; i < features.length; i++) {
    const fdef = (genome.features || [])[i];
    features[i].color = fdef ? (fdef.color || (fdef.colors && fdef.colors[0])) : null;
  }

  const face = new FaceDecal({
    surface: kd.surface, faceSpec: kd.face,
    centerRef: kd.headCenter || null,
  });
  group.add(face.mesh);

  // tiny stubby limbs (4 feet / 2 feet + 2 arms / 2 feet) — part of the creature's identity
  const limbs = [];
  for (const ld of kd.limbs || []) {
    const holder = new THREE.Group();
    holder.position.set(ld.pivot[0], ld.pivot[1], ld.pivot[2]);
    holder.rotation.set(ld.baseRot[0], ld.baseRot[1], ld.baseRot[2]);
    const mesh = new THREE.Mesh(limbGeometry(), bodyMat);
    mesh.position.set(0, ld.childY || 0, 0);
    mesh.scale.set(ld.size[0], ld.size[1], ld.size[2]);
    mesh.castShadow = true; mesh.receiveShadow = true;
    holder.add(mesh);
    group.add(holder);
    limbs.push({
      group: holder, mesh, role: ld.role, side: ld.side ?? 1, front: ld.front ?? 1,
      basePos: holder.position.clone(), baseRot: { x: ld.baseRot[0], y: ld.baseRot[1], z: ld.baseRot[2] },
      baseScale: mesh.scale.clone(),
    });
  }

  for (const node of features) {
    // v9.0: procedural-buddy fallback (no `.glb`) — seat clay props at the same proportion cap as the glb path
    if (node.isClay) {
      const cap = Math.min((kd.width || 0.9) * 0.36, (kd.height || 0.7) * 0.42);
      node.holder.scale.setScalar(cap);
      node.appliedScale = +cap.toFixed(3);
      // v9.1: same real-surface seating on the procedural body meshes (no face anchors on this legacy path)
      group.updateMatrixWorld(true);
      seatClayNode(node, { bodyMeshes, face: null, width: kd.width || 0.9 });
      node.seated = true;
    }
    group.add(node.holder);
  }

  return {
    group, bodyMesh: bodyMeshes[0], bodyMeshes, bodyMat, face, faceMesh: face.mesh,
    surface: kd.surface, anchors: kd.anchors, features, limbs,
    height: kd.height, bodyCenterY: kd.bodyCenterY, colliderR: kd.colliderR,
    trait, kind: idx, meta, summary: genome.summary, faceSpec: kd.face,
  };
}

export function disposeCreature(c) {
  if (!c) return;
  if (c.faceRig) { try { c.faceRig.dispose(); } catch (e) { /* ignore */ } }
  c.group.traverse((o) => {
    if (o.isMesh) {
      if (o.geometry && o.geometry !== _limbGeo && !o.geometry.userData?.shared) o.geometry.dispose();
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      for (const m of mats) if (m && !m.userData?.shared) m.dispose();
    }
  });
  if (c.group.parent) c.group.parent.remove(c.group);
}

export { CLAY_KINDS, kindIndex, kindMeta, mulberry32 };
