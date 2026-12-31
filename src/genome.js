import * as THREE from 'three';
import {
  clamp, lerp, mulberry32, hashString, smoothstep, lightenHex, darkenHex, TAU, rgbToHex,
} from './utils.js';
import { buildObjectGroup } from './objects.js';
import { FaceTexture, buildFacePatch } from './face.js';
import { seedPoint } from './seedShape.js';
import { applyClay, CLAY } from './clay.js';
export { seedPoint } from './seedShape.js';

export const R0 = 0.46;

/* ------------------------------------------------------------------ raw colour helpers (sRGB HSV/HSL) */
function hexRgb(hex) {
  const v = parseInt(hex.replace('#', ''), 16);
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
}
function rgbToHsl(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
  const l = (mx + mn) / 2;
  const d = mx - mn;
  let h = 0, s = 0;
  if (d > 1e-6) {
    s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
    if (mx === r) h = ((g - b) / d) % 6;
    else if (mx === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h /= 6;
    if (h < 0) h += 1;
  }
  return { h, s, l };
}
function hslToRgb(h, s, l) {
  h = ((h % 1) + 1) % 1;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const hp = h * 6;
  const x = c * (1 - Math.abs((hp % 2) - 1));
  let r = 0, g = 0, b = 0;
  if (hp < 1) { r = c; g = x; } else if (hp < 2) { r = x; g = c; } else if (hp < 3) { g = c; b = x; }
  else if (hp < 4) { g = x; b = c; } else if (hp < 5) { r = x; b = c; } else { r = c; b = x; }
  const m = l - c / 2;
  return [Math.round((r + m) * 255), Math.round((g + m) * 255), Math.round((b + m) * 255)];
}
function hslHex(h, s, l) { const [r, g, b] = hslToRgb(h, s, l); return rgbToHex(r, g, b); }
function rgbDistHex(a, b) {
  const A = hexRgb(a), B = hexRgb(b);
  return (Math.abs(A[0] - B[0]) + Math.abs(A[1] - B[1]) + Math.abs(A[2] - B[2])) / 765;
}
function chroma(hex) {
  const hsl = rgbToHsl(...hexRgb(hex));
  return hsl.s * (1 - Math.abs(hsl.l - 0.5) * 0.8);
}

/* ------------------------------------------------------------------ v5 clean base pet (stage 0)
   매끈 덜컹씨앗 v5: chubby low mochi-seed clay figurine — warm cream `#e8dfd1` with a slightly deeper
   `#dfd4c3` base shading, soft micro-grain clay surface, two chubby stubby feet set a little wider.
   No bumps, no arms, no attachments. width : height ≈ 1 : 1.05. */
export const CLEAN_PALETTE = {
  main: '#e8dfd1', secondary: '#dfd4c3', accent: '#d6cab7',
  belly: '#f3eee3', dark: '#bfb39f',
};

export function baseGenome(seed = 1) {
  return {
    seed: seed >>> 0,
    stage: 0,
    palette: { ...CLEAN_PALETTE },
    body: {
      sx: 0.98, sy: 1.10, sz: 0.96,
      faceted: false, roughness: CLAY.roughness,
      gradient: 0, patterns: 0,
    },
    morph: { crown: 0, sprout: 0, ridge: 0 },
    tint: null,
    tint2: null,
    patterns: 0,
    arms: false,
    patches: [],
    attachments: [],
    eye: { r: 0.092, gap: 0.232, asym: 0 },
    stats: { mass: 0.85, bounce: 0.35, speed: 1.1, reach: 0.06, wobble: 0.12, power: 0.9 },
    sources: [],
    summary: 'clean',
    fingerprint: 'clean',
  };
}

/* ------------------------------------------------------------------ colour from the brought objects
   v4: the body stays warm matte cream; the objects' dominant colour becomes a soft pastel TINT
   that blooms as a gradient over the crown rim and back when the pet evolves. */
function pastelize(hex, { sMin = 0.16, sMax = 0.50, sMul = 0.78, lBase = 0.70 } = {}) {
  const hsl = rgbToHsl(...hexRgb(hex));
  const l = clamp(lBase + (hsl.l - 0.5) * 0.14, 0.64, 0.82);
  return hslHex(hsl.h, clamp(hsl.s * sMul, sMin, sMax), l);
}

function paletteFromObjects(objs) {
  const base = [237, 232, 223]; // 매끈 덜컹씨앗 warm matte ceramic #ede8df
  let r = 0, g = 0, b = 0;
  for (const o of objs) { const c = hexRgb(o.colors[0]); r += c[0]; g += c[1]; b += c[2]; }
  r /= objs.length; g /= objs.length; b /= objs.length;
  // very light wash of the objects' average on the cream clay
  const R = lerp(base[0], r, 0.14), G = lerp(base[1], g, 0.14), B = lerp(base[2], b, 0.14);
  const hsl = rgbToHsl(R, G, B);
  const main = hslHex(hsl.h, clamp(hsl.s, 0, 0.16), clamp(hsl.l, 0.82, 0.93));
  const belly = hslHex(hsl.h, clamp(hsl.s * 0.6, 0, 0.10), clamp(hsl.l + 0.06, 0.9, 0.97));

  // dominant colour: most chromatic first colour among the brought objects
  let dom = objs[0].colors[0], domScore = -1;
  for (const o of objs) {
    const sc = chroma(o.colors[0]) * (0.6 + 0.4 * clamp(o.size ?? 0.7, 0.3, 1));
    if (sc > domScore) { domScore = sc; dom = o.colors[0]; }
  }
  // secondary distinct colour among the objects (else a shifted tone of the dominant)
  let sec = null;
  for (const o of objs) {
    for (const c of o.colors) {
      if (rgbDistHex(dom, c) > 0.10) { sec = c; break; }
    }
    if (sec) break;
  }
  const domHsl = rgbToHsl(...hexRgb(dom));
  if (!sec) sec = hslHex((domHsl.h + 0.06) % 1, clamp(domHsl.s * 0.9, 0.18, 0.45), 0.72);
  if (chroma(dom) < 0.06) {
    // nearly grey/white objects → give the tint a gentle warm clay tone so the gradient still reads
    dom = hslHex(0.10, 0.16, 0.72);
  }

  return {
    main,
    secondary: pastelize(sec, { sMax: 0.46, lBase: 0.74 }),
    accent: pastelize(dom, { sMax: 0.52, sMul: 0.88, lBase: 0.64 }),
    belly,
    dark: darkenHex(main, 0.14),
    tint: pastelize(dom, { sMax: 0.50, sMul: 0.82, lBase: 0.68 }),
    tint2: pastelize(sec, { sMax: 0.44, sMul: 0.74, lBase: 0.76 }),
  };
}

/* ------------------------------------------------------------------ patches: deterministic directions from the seed (kept for data compat; body uses soft tint) */
function makePatches(objs, seed) {
  const n = objs.length;
  const patches = [];
  for (let i = 0; i < n; i++) {
    const y = 1 - (2 * (i + 0.5)) / Math.max(1, n + 0.6);
    const r = Math.sqrt(Math.max(0, 1 - y * y));
    const theta = i * 2.399963 + (seed % 997) * 0.01;
    let dx = Math.cos(theta) * r, dy = y * 0.85 + 0.05, dz = Math.sin(theta) * r;
    if (dz > 0.28 && Math.abs(dy) < 0.62) dz = -Math.abs(dz) - 0.25;
    const len = Math.hypot(dx, dy, dz) || 1;
    dx /= len; dy /= len; dz /= len;
    patches.push({ dir: [dx, dy, dz], color: objs[i].colors[0], strength: 0.5 });
  }
  return patches;
}

/* ------------------------------------------------------------------ object-driven genome derivation
   No random appendages. Everything comes from the real brought objects' analysis:
   aspect ratio / roundness / angularity / size / brightness / saturation / dominant colours.
   Deterministic: the same set of objects (sorted by fingerprint) → the same pet. */
export function deriveGenome(objects, opts = {}) {
  const list = (objects || [])
    .filter((o) => o && o.colors && o.colors.length)
    .slice()
    .sort((a, b) => String(a.fingerprint || a.id).localeCompare(String(b.fingerprint || b.id)));
  if (!list.length) return baseGenome(opts.seed ?? 7);
  const stage = opts.stage ?? 1;
  const key = list.map((o) => o.fingerprint || o.id).join('|');
  const seed = hashString(key) >>> 0;
  const n = list.length;

  let aspectSum = 0, elongSum = 0, circSum = 0, spikeSum = 0, fillSum = 0, brightSum = 0, satSum = 0;
  let sizeSum = 0, massSum = 0, elSum = 0, softSum = 0, lenSum = 0, salSum = 0;
  let angularCount = 0;
  for (const o of list) {
    const aspect = clamp(o.aspect ?? o.analysis?.aspect ?? 1, 0.4, 2.6);
    aspectSum += aspect;
    elongSum += clamp(o.elongation ?? Math.max(aspect, 1 / aspect), 1, 3);
    circSum += clamp(o.roundness ?? o.circularity ?? 0.5, 0, 1);
    spikeSum += clamp(o.spikiness ?? 0, 0, 1);
    fillSum += clamp(o.fillRatio ?? o.analysis?.fillRatio ?? 0.6, 0, 1);
    brightSum += clamp(o.brightness ?? o.analysis?.brightness ?? 0.5, 0, 1);
    satSum += clamp(o.saturation ?? o.analysis?.saturation ?? 0.45, 0, 1);
    sizeSum += clamp(o.size ?? 0.72, 0.3, 1.2);
    massSum += clamp(o.mass ?? 0.8, 0.2, 2.2);
    elSum += clamp(o.elasticity ?? 0.2, 0, 1);
    softSum += clamp(o.softness ?? 0.4, 0, 1);
    lenSum += clamp(o.length ?? 0, 0, 1);
    salSum += clamp(o.salience ?? 0.5, 0, 1);
    if (o.shape === 'angular') angularCount++;
  }
  const avgAspect = aspectSum / n;
  const avgElong = elongSum / n;
  const avgCirc = circSum / n;
  const avgSpike = spikeSum / n;
  const avgFill = fillSum / n;
  const avgBright = brightSum / n;
  const avgSat = satSum / n;
  const avgSize = sizeSum / n;
  const avgMass = massSum / n;
  const avgEl = elSum / n;
  const avgSoft = softSum / n;
  const avgLen = lenSum / n;
  const avgSal = salSum / n;

  // --- body proportions from real silhouette aspect ratios (tall → slender tall, wide → flat chubby)
  const widthFactor = clamp((avgAspect - 1) * 0.52, -0.24, 0.28);
  const scaleUp = clamp(1 + Math.min(0.07, (n - 1) * 0.022) + (avgSize - 0.74) * 0.22, 0.93, 1.14);
  // v5: stays chubby at every stage — width:height drifts only 1:1.02 … 1:1.12
  const sx = clamp((0.98 + widthFactor) * scaleUp, 0.74, 1.26);
  const sz = clamp((0.96 + widthFactor * 0.74) * scaleUp, 0.72, 1.20);
  const sy = clamp((1.10 - widthFactor * 0.34 + (avgElong > 1.6 ? 0.045 : 0)) * scaleUp, 0.90, 1.34);
  const faceted = false; // v5: always smooth-shaded clay seed
  const roughness = clamp(0.945 - avgEl * 0.045, 0.88, 0.965);

  const palette = paletteFromObjects(list);
  const patterns = clamp(0.42 + 0.14 * n, 0.42, 0.95);
  const gradient = clamp(0.66 + 0.12 * n, 0.66, 0.96);
  const patches = makePatches(list, seed);

  // --- deterministic proportion morphs (cause: the objects' own measured properties)
  const tallK = clamp((avgElong - 1.1) * 1.3, 0, 1);           // tall objects → crown flares up like a vase rim
  const crown = clamp(0.42 + 0.34 * tallK + 0.14 * clamp(1 - avgAspect, 0, 1) + 0.04 * n, 0.36, 1);
  const sprout = clamp(0.30 + avgLen * 0.58 + avgSpike * 0.34 + 0.06 * n, 0.30, 1); // long/pointy → side sprout stub
  const ridge = clamp(0.32 + avgFill * 0.50 + avgSoft * 0.24 + 0.05 * n, 0.32, 1);   // round/soft → rear ridge
  const morph = {
    crown: +crown.toFixed(2),
    sprout: +sprout.toFixed(2),
    ridge: +ridge.toFixed(2),
  };

  // --- attachments: the actual brought objects, in miniature, seated in the 3 anchored slots
  const SLOT_ORDER = ['head', 'side', 'back'];
  const attachments = list.map((o, i) => {
    const slot = SLOT_ORDER[i % 3];
    const variant = Math.floor(i / 3) % 2;
    const target = slot === 'head' ? 0.34 : slot === 'side' ? 0.30 : 0.26;
    const size = Math.max(0.3, o.size || 0.72);
    const scale = clamp(target / size, 0.22, 0.88) * (slot === 'back' ? 0.9 : 1) * (variant ? 0.82 : 1);
    return {
      slot,
      variant,
      scale: +scale.toFixed(3),
      fingerprint: o.fingerprint || o.id,
      colors: o.colors.slice(),
      analysis: o.analysis || null,
    };
  });

  const stats = {
    mass: clamp(0.55 + avgMass * 0.55 + n * 0.08, 0.5, 2.1),
    bounce: clamp(0.22 + avgEl * 0.55, 0.15, 0.95),
    speed: clamp(1.35 - avgMass * 0.32 + avgEl * 0.35, 0.6, 1.85),
    reach: clamp(0.06 + avgLen * 0.22 + avgSpike * 0.2, 0.04, 0.5),
    wobble: clamp(0.1 + avgLen * 0.2 + avgSpike * 0.25, 0.05, 0.65),
    power: clamp(0.8 + avgMass * 0.35 + n * 0.05, 0.6, 1.6),
  };

  const eyeR = clamp(0.104 + (avgCirc - 0.5) * 0.02, 0.098, 0.122);
  const gap = clamp(0.246 + widthFactor * 0.045, 0.21, 0.285);

  const summary = `${n} object${n > 1 ? 's' : ''} · ${avgAspect < 0.85 ? 'tall' : avgAspect > 1.2 ? 'wide' : 'round'} seed ${sx.toFixed(2)}×${sy.toFixed(2)} · tint ${palette.tint} · slots ${attachments.map((a) => a.slot).join('/')}`;

  return {
    seed,
    stage,
    palette,
    tint: palette.tint,
    tint2: palette.tint2,
    morph,
    body: {
      sx: +sx.toFixed(3), sy: +sy.toFixed(3), sz: +sz.toFixed(3),
      faceted, roughness: +roughness.toFixed(3),
      gradient: +gradient.toFixed(3), patterns: +patterns.toFixed(3),
    },
    patterns: +patterns.toFixed(3),
    arms: false, // v4.1: the concept creature has no arms at all
    patches,
    attachments,
    eye: { r: +eyeR.toFixed(3), gap: +gap.toFixed(3), asym: 0.015 },
    stats,
    sources: list.map((o) => ({
      id: o.id, fingerprint: o.fingerprint || o.id, shape: o.shape,
      colors: o.colors.slice(), aspect: o.aspect, size: o.size,
    })),
    summary,
    fingerprint: key,
  };
}

/* legacy v2/v3 attachment slots → the 3 v4 anchors */
function normalizeSlot(slot) {
  if (slot === 'head' || slot === 'side' || slot === 'back') return slot;
  if (slot === 'top') return 'head';
  if (slot === 'back' || slot === 'badge') return 'back';
  return 'side'; // right / left / hand
}

function normalizeMorph(genome) {
  if (genome.morph && typeof genome.morph === 'object') {
    return {
      crown: clamp(genome.morph.crown || 0, 0, 1),
      sprout: clamp(genome.morph.sprout || 0, 0, 1),
      ridge: clamp(genome.morph.ridge || 0, 0, 1),
    };
  }
  if (genome.stage > 0) return { crown: 0.6, sprout: 0.55, ridge: 0.55 };
  return { crown: 0, sprout: 0, ridge: 0 };
}

/* ------------------------------------------------------------------ Creature mesh builder */
export function buildCreature(genome) {
  const pal = genome.palette || CLEAN_PALETTE;
  const b0 = genome.body || { sx: 0.98, sy: 1.10, sz: 0.96, roughness: CLAY.roughness, gradient: 0 };
  const b = {
    sx: b0.sx ?? 0.98, sy: b0.sy ?? 1.10, sz: b0.sz ?? 0.96,
    roughness: b0.roughness ?? CLAY.roughness, gradient: b0.gradient ?? 0, faceted: false,
  };
  const eye = genome.eye || { r: 0.104, gap: 0.246 };
  const morph = normalizeMorph(genome);
  const stage = genome.stage || 0;
  const group = new THREE.Group();
  const sx = b.sx, sy = b.sy, sz = b.sz;
  const a = R0 * sx, bb = R0 * sy, c = R0 * sz;

  const surfacePoint = (dx, dy, dz, inset = 1) => {
    const d = new THREE.Vector3(dx, dy, dz).normalize();
    return seedPoint(d, a, bb, c, morph).multiplyScalar(inset);
  };

  /* ---- smooth asymmetric seed body (clean warm cream at stage 0; soft gradient tint once evolved)
     v4: smooth-shaded high-segment custom surface — flatShading stays false ---- */
  const segW = 76;
  const segH = 56;
  const bodyGeo = new THREE.SphereGeometry(R0, segW, segH);
  const pos = bodyGeo.attributes.position;
  const dirs = new Float32Array(pos.count * 3);
  const p = new THREE.Vector3();

  const grad = clamp(b.gradient || 0, 0, 1);
  const cMain = new THREE.Color(pal.main || CLEAN_PALETTE.main);
  const cBelly = new THREE.Color(pal.belly || CLEAN_PALETTE.belly);
  const cBase = new THREE.Color(pal.secondary || CLEAN_PALETTE.secondary);
  const tintHex = genome.tint || pal.accent || pal.secondary || CLEAN_PALETTE.accent;
  const tint2Hex = genome.tint2 || pal.secondary || CLEAN_PALETTE.secondary;
  const cTint = new THREE.Color(tintHex);
  const cTint2 = new THREE.Color(tint2Hex);

  const cleanColors = new Float32Array(pos.count * 3);
  const finalColors = new Float32Array(pos.count * 3);
  const tmp = new THREE.Color();
  for (let i = 0; i < pos.count; i++) {
    const nx = pos.getX(i) / R0, ny = pos.getY(i) / R0, nz = pos.getZ(i) / R0;
    const len = Math.hypot(nx, ny, nz) || 1;
    const dx = nx / len, dy = ny / len, dz = nz / len;
    dirs[i * 3] = dx; dirs[i * 3 + 1] = dy; dirs[i * 3 + 2] = dz;
    p.set(dx, dy, dz);
    seedPoint(p, a, bb, c, morph, p);
    pos.setXYZ(i, p.x, p.y, p.z);

    // v5 warm clay: bright cream body, a whisper of belly light on the lower front and a deeper
    // #dfd4c3 base shading toward the sit-line so the figurine sits on the white floor with weight
    tmp.copy(cMain);
    tmp.lerp(cBelly, Math.pow(clamp((0.05 - dy) / 1.05, 0, 1), 1.5) * 0.40);
    const baseK = Math.pow(clamp((-dy - 0.26) / 0.74, 0, 1), 1.45) * 0.74;
    tmp.lerp(cBase, baseK);
    cleanColors[i * 3] = tmp.r; cleanColors[i * 3 + 1] = tmp.g; cleanColors[i * 3 + 2] = tmp.b;

    if (grad > 0) {
      // soft gradient tint: blooms from the crown rim down + wraps the back (like the blue-cream rim in the concept)
      const topK = smoothstep(0.0, 0.95, dy + 0.14 * Math.max(0, dz));
      const backK = Math.pow(Math.max(0, -dz), 1.25) * (0.30 + 0.70 * smoothstep(-0.45, 0.55, dy));
      const kMain = clamp(Math.max(topK, backK * 0.96), 0, 1) * grad * 0.90;
      tmp.lerp(cTint, kMain);
      // secondary pastel hugging the very rim and deepest back
      const rimK = Math.exp(-Math.pow((dy - 0.86) / 0.17, 2)) * 0.55 + Math.pow(Math.max(0, -dz), 2.4) * 0.28;
      tmp.lerp(cTint2, clamp(rimK, 0, 1) * grad * 0.52);
    }
    finalColors[i * 3] = tmp.r; finalColors[i * 3 + 1] = tmp.g; finalColors[i * 3 + 2] = tmp.b;
  }
  bodyGeo.setAttribute('color', new THREE.BufferAttribute(finalColors.slice(), 3));
  bodyGeo.computeVertexNormals();
  // weld the sphere seam normals so the back has no visible seam line
  {
    const nrm = bodyGeo.attributes.normal;
    for (let j = 0; j <= segH; j++) {
      const i0 = j * (segW + 1), i1 = i0 + segW;
      const nx = nrm.getX(i0) + nrm.getX(i1), ny = nrm.getY(i0) + nrm.getY(i1), nz = nrm.getZ(i0) + nrm.getZ(i1);
      const l = Math.hypot(nx, ny, nz) || 1;
      nrm.setXYZ(i0, nx / l, ny / l, nz / l);
      nrm.setXYZ(i1, nx / l, ny / l, nz / l);
    }
    nrm.needsUpdate = true;
  }
  bodyGeo.computeBoundingBox();
  const box = bodyGeo.boundingBox;
  const yMin = box.min.y, yMax = box.max.y;
  const footLift = 0.055;
  const bodyCenterY = -yMin + footLift;
  const height = (yMax - yMin) + footLift;

  const bodyMat = new THREE.MeshStandardMaterial({
    vertexColors: true, roughness: b.roughness, metalness: 0,
    flatShading: false, emissive: new THREE.Color('#ffcf8a'), emissiveIntensity: 0,
  });
  applyClay(bodyMat, { roughness: b.roughness, createToonTwin: true });
  const bodyMesh = new THREE.Mesh(bodyGeo, bodyMat);
  bodyMesh.castShadow = true; bodyMesh.receiveShadow = true;
  group.add(bodyMesh);

  /* ---- face: high-res 2D CanvasTexture expression painted on a thin curved decal hugged onto the new seed front.
     No protruding 3D eyeball spheres / torus mouth / cheek balls — every expression is drawn in 2D. ---- */
  const face = new FaceTexture({ eye, body: { a, b: bb, c, morph } });
  const faceGeo = buildFacePatch(a, bb, c, face, { offset: 1.008, morph });
  const faceMat = new THREE.MeshStandardMaterial({
    map: face.texture, transparent: true, roughness: 0.86, metalness: 0,
    depthWrite: false, side: THREE.DoubleSide,
    polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
    emissive: new THREE.Color('#ffffff'), emissiveMap: face.texture, emissiveIntensity: 0.2,
  });
  applyClay(faceMat, { roughness: 0.86, bumpScale: 0.0025, createToonTwin: true });
  const faceTwin = faceMat.userData.__twin;
  const faceMesh = new THREE.Mesh(faceGeo, faceMat);
  faceMesh.renderOrder = 3;
  faceMesh.castShadow = false;
  faceMesh.receiveShadow = false;
  group.add(faceMesh);

  /* ---- two short chubby rounded feet (little clay pegs) tucked under the heavy bottom, set a little wider ---- */
  const feetMat = new THREE.MeshStandardMaterial({
    color: stage === 0 ? '#ded4c2' : darkenHex(pal.main || CLEAN_PALETTE.main, 0.05), roughness: 0.94,
  });
  applyClay(feetMat, { roughness: 0.94, bumpScale: 0.0035, createToonTwin: true });
  const footR = 0.086, footLen = 0.030;
  const footGeo = new THREE.CapsuleGeometry(footR, footLen, 12, 22);
  for (const side of [-1, 1]) {
    const foot = new THREE.Mesh(footGeo, feetMat);
    foot.position.set(side * 0.185 * sx, -bodyCenterY + footR + footLen / 2 - 0.004, 0.148 * sz);
    foot.rotation.x = -0.20;
    foot.rotation.z = side * -0.045;
    foot.castShadow = true;
    foot.receiveShadow = true;
    group.add(foot);
  }

  /* ---- v4.1: no arms — the concept creature is only the smooth gourd body and the two feet ---- */
  const arms = [];

  /* ---- rear ridge / sprout stub from morph (deterministic, from object properties) ---- */
  if (stage > 0 && morph.sprout > 0.02) {
    const sp = clamp(morph.sprout, 0, 1);
    const baseDir = new THREE.Vector3(0.82, 0.40, -0.22).normalize();
    const P0 = seedPoint(baseDir, a, bb, c, morph);
    const sprout = new THREE.Group();
    sprout.position.copy(P0).addScaledVector(baseDir, -0.03);
    const growDir = baseDir.clone().multiplyScalar(0.62).add(new THREE.Vector3(0.10, 1.0, -0.12)).normalize();
    sprout.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), growDir);
    const stemLen = 0.10 + 0.15 * sp;
    const stemMat = new THREE.MeshStandardMaterial({ color: '#8a6a4d', roughness: 0.9 });
    const stem = new THREE.Mesh(new THREE.CapsuleGeometry(0.016, stemLen, 6, 12), stemMat);
    stem.position.y = stemLen / 2 + 0.01;
    stem.castShadow = true;
    sprout.add(stem);
    const leafMat = new THREE.MeshStandardMaterial({
      color: '#' + new THREE.Color('#8fa878').lerp(cTint, 0.30).getHexString(), roughness: 0.86,
    });
    const leafGeo = new THREE.SphereGeometry(0.055, 18, 12);
    for (const [ang, sc] of [[0.85, 1.0], [-0.7, 0.78]]) {
      const leaf = new THREE.Mesh(leafGeo, leafMat);
      leaf.scale.set(0.42 * sc, 1.45 * sc, 0.22 * sc);
      leaf.position.set(Math.sin(ang) * 0.075 * sc, stemLen + 0.055 + Math.cos(ang) * 0.035, -0.015);
      leaf.rotation.z = -ang * 0.9;
      leaf.rotation.x = 0.25;
      leaf.castShadow = true;
      sprout.add(leaf);
    }
    const seedBud = new THREE.Mesh(new THREE.SphereGeometry(0.026, 14, 10), stemMat);
    seedBud.position.set(0.015, stemLen + 0.115, -0.02);
    sprout.add(seedBud);
    group.add(sprout);
  }

  /* ---- attachments: the actual brought objects, miniaturised, seated snugly in the 3 anchored slots ---- */
  const attachmentNodes = [];
  const atts = genome.attachments || [];
  for (let i = 0; i < atts.length; i++) {
    const att = atts[i];
    if (!att.analysis) continue;
    let mini;
    try { mini = buildObjectGroup(att.analysis, { scale: att.scale }); } catch (e) { continue; }
    mini.updateMatrixWorld(true);
    const mbox = new THREE.Box3().setFromObject(mini);
    const msize = mbox.getSize(new THREE.Vector3());
    const mw = Math.max(0.05, msize.x), mh = Math.max(0.05, msize.y), md = Math.max(0.04, msize.z);

    const slot = normalizeSlot(att.slot);
    const variant = (att.variant ?? Math.floor(i / 3)) % 2;
    const holder = new THREE.Group();
    holder.add(mini);

    if (slot === 'head') {
      // angled hat / cap slot on the crown
      const d0 = variant === 0 ? new THREE.Vector3(0.10, 1.0, 0.18) : new THREE.Vector3(-0.26, 0.92, -0.10);
      const dir = d0.normalize();
      const P = seedPoint(dir, a, bb, c, morph);
      holder.position.copy(P);
      holder.position.y += mh * (0.5 - 0.42); // bottom sinks ~42% into the narrower crown so it sits, not floats
      holder.position.x -= variant === 0 ? 0.015 : 0.02;
      holder.rotation.set(
        variant === 0 ? -0.30 : -0.16,
        variant === 0 ? 0.22 : -0.42,
        variant === 0 ? 0.34 : -0.28,
      );
    } else if (slot === 'side') {
      // flank tucked slot (variant 1 → opposite flank)
      const s0 = variant === 0 ? new THREE.Vector3(0.95, 0.02, 0.36) : new THREE.Vector3(-0.95, 0.06, 0.30);
      const dir = s0.normalize();
      const P = seedPoint(dir, a, bb, c, morph);
      const yaw = Math.atan2(dir.x, dir.z);
      holder.rotation.set(0.05, yaw, variant === 0 ? -0.10 : 0.14);
      holder.position.copy(P).addScaledVector(dir, -0.36 * md); // nestled: part of its thickness inside the flank
    } else {
      // rear badge / pack slot facing backward (variant 1 → lower back)
      const b0v = variant === 0 ? new THREE.Vector3(0.0, 0.22, -1.0) : new THREE.Vector3(0.22, -0.18, -1.0);
      const dir = b0v.normalize();
      const P = seedPoint(dir, a, bb, c, morph);
      const yaw = Math.atan2(dir.x, dir.z);
      holder.rotation.set(variant === 0 ? -0.06 : 0.10, yaw, 0.04);
      holder.position.copy(P).addScaledVector(dir, -0.36 * md);
    }
    holder.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
    group.add(holder);
    attachmentNodes.push({ holder, slot: att.slot, normSlot: slot, variant, index: i, size: [mw, mh, md] });
  }

  return {
    group,
    bodyMesh,
    bodyMat,
    face,
    faceMesh,
    faceMat,
    faceTwin,
    antennae: [],
    wings: [],
    tail: null,
    arms,
    attachments: attachmentNodes,
    colorFade: { clean: cleanColors, final: finalColors },
    morph,
    height,
    bodyCenterY,
    colliderR: R0 * Math.cbrt(sx * sy * sz) * 0.95,
  };
}
