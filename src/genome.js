import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { clamp, mulberry32, smoothstep, lumpNoise } from './utils.js';
import { matteMat } from './clay.js';
import { CLAY_KINDS, KIND_COUNT, getBodyKind, kindIndex, kindMeta } from './bodies.js';
import { FaceDecal } from './face.js';
import { traitForSeed, TRAIT_IDS } from './traits.js';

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
  return {
    slot, variant,
    color: colors[0] || '#C9A98C',
    colors,
    fingerprint: an.fingerprint || spec.fingerprint || spec.id || ('f' + variant),
    label,
    method: spec.method || null,
  };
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
    const slot = freeSlots[0] || FEATURE_SLOTS[g.stage % FEATURE_SLOTS.length];
    const spec = specs[specs.length - 1]; // the newest absorbed object shapes this stage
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
  const kind = Math.floor(rng() * KIND_COUNT);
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

function buildFeature(f, kd, kindIdx, i) {
  const slot = f.slot;
  if (!kd.anchors[slot]) return null;
  const anchor = kd.anchors[slot];
  const raw = new THREE.Color(f.color || (f.colors && f.colors[0]) || '#C9A98C');
  const soft = raw.clone().lerp(new THREE.Color('#EDE4D5'), 0.14);
  const softHex = '#' + soft.getHexString();
  const darkHex = '#' + raw.clone().lerp(new THREE.Color('#6E665E'), 0.35).getHexString();
  const ivory = IVORY;
  const colorScale = clamp(kd.height / 0.72, 0.7, 1.18);

  let holder, meshes = [];

  if (slot === 'side' && kindIdx === 2) {
    // YELLOW GRAIN: ivory collar band wrapped around the neck
    holder = featureHolder(anchor, 'z');
    const bandMat = matteMat({ color: '#' + new THREE.Color(ivory).lerp(raw, 0.10).getHexString() });
    const g = new THREE.TorusGeometry(0.198, 0.052, 16, 44);
    g.scale(1, 1, 1.9); // wider along the neck axis
    const m = new THREE.Mesh(g, bandMat);
    holder.add(m); meshes.push(m);
  } else if (slot === 'head' && kindIdx === 2) {
    // YELLOW GRAIN: small embedded button disc on the head-top
    holder = featureHolder(anchor, 'y');
    holder.position.addScaledVector(anchor.normal, -0.006);
    const discMat = matteMat({ color: softHex });
    const rimMat = matteMat({ color: ivory });
    const disc = new THREE.Mesh(new THREE.CylinderGeometry(0.058, 0.06, 0.026, 28), discMat);
    disc.position.y = 0.004; holder.add(disc); meshes.push(disc);
    const rim = new THREE.Mesh(new THREE.TorusGeometry(0.062, 0.016, 12, 32), rimMat);
    rim.rotation.x = Math.PI / 2; rim.position.y = 0.012; holder.add(rim); meshes.push(rim);
  } else if (slot === 'head') {
    // cup-rim / recessed socket ring lying flush on the top of the body
    holder = featureHolder(anchor, 'y');
    holder.position.addScaledVector(anchor.normal, -0.017);
    const green = kindIdx === 1;
    const rimHex = green
      ? '#' + new THREE.Color('#9BA3A9').lerp(raw, 0.35).getHexString()
      : '#' + new THREE.Color(ivory).lerp(raw, 0.06).getHexString();
    const rimMat = matteMat({ color: rimHex });
    const innerMat = matteMat({ color: green ? darkHex : '#' + new THREE.Color(ivory).lerp(new THREE.Color('#8A8174'), 0.45).getHexString() });
    const R = (green ? 0.092 : 0.098) * colorScale;
    const tube = 0.024 * colorScale;
    const rim = new THREE.Mesh(new THREE.TorusGeometry(R, tube, 16, 40), rimMat);
    rim.rotation.x = Math.PI / 2; rim.position.y = 0.014; holder.add(rim); meshes.push(rim);
    const fill = new THREE.Mesh(new THREE.CylinderGeometry(R - tube * 0.55, R - tube * 0.55, 0.022, 36), innerMat);
    fill.position.y = -0.006; holder.add(fill); meshes.push(fill);
  } else if (slot === 'side') {
    // embedded clay pad on the flank (obj colour, flush, half sunk)
    holder = featureHolder(anchor, 'y');
    holder.position.addScaledVector(anchor.normal, -0.016);
    const dims = { 0: [0.28, 0.19], 1: [0.24, 0.20], 3: [0.25, 0.19] }[kindIdx] || [0.26, 0.2];
    const padMat = matteMat({ color: softHex });
    const pad = new THREE.Mesh(new RoundedBoxGeometry(dims[0], 0.04, dims[1], 4, 0.04), padMat);
    pad.position.y = 0.004; holder.add(pad); meshes.push(pad);
  } else {
    // back medallion: ivory ring + recessed clay disc
    holder = featureHolder(anchor, 'y');
    holder.position.addScaledVector(anchor.normal, -0.010);
    const rimMat = matteMat({ color: '#' + new THREE.Color(ivory).lerp(raw, 0.08).getHexString() });
    const discMat = matteMat({ color: softHex });
    const R = 0.082 * colorScale;
    const rim = new THREE.Mesh(new THREE.TorusGeometry(R, 0.02 * colorScale, 12, 36), rimMat);
    rim.rotation.x = Math.PI / 2; rim.position.y = 0.01; holder.add(rim); meshes.push(rim);
    const disc = new THREE.Mesh(new THREE.CylinderGeometry(R - 0.012, R - 0.012, 0.022, 30), discMat);
    disc.position.y = -0.004; holder.add(disc); meshes.push(disc);
  }

  for (const m of meshes) { m.castShadow = true; m.receiveShadow = true; }
  return {
    holder, slot, index: i, label: f.label, color: f.color,
    basePos: holder.position.clone(), baseQuat: holder.quaternion.clone(),
    swayX: 0, swayZ: 0, velX: 0, velZ: 0,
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

/* ---------------------------------------------------------------- creature builder */
export function buildCreature(genome) {
  const idx = kindIndex(genome.kind);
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

  for (const node of features) group.add(node.holder);

  return {
    group, bodyMesh: bodyMeshes[0], bodyMeshes, bodyMat, face, faceMesh: face.mesh,
    surface: kd.surface, anchors: kd.anchors, features, limbs,
    height: kd.height, bodyCenterY: kd.bodyCenterY, colliderR: kd.colliderR,
    trait, kind: idx, meta, summary: genome.summary, faceSpec: kd.face,
  };
}

export function disposeCreature(c) {
  if (!c) return;
  c.group.traverse((o) => {
    if (o.isMesh) {
      if (o.geometry && o.geometry !== _limbGeo) o.geometry.dispose();
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      for (const m of mats) if (m && !m.userData?.shared) m.dispose();
    }
  });
  if (c.group.parent) c.group.parent.remove(c.group);
}

export { CLAY_KINDS, kindIndex, kindMeta, mulberry32 };
