import * as THREE from 'three';
import {
  clamp, lerp, mulberry32, hashString, smoothstep, lightenHex, darkenHex, TAU, rgbToHex,
} from './utils.js';
import { buildObjectGroup } from './objects.js';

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

/* ------------------------------------------------------------------ clean base pet (stage 0)
   Pure soft ivory clay egg + two clean eyes + tiny feet. No noise, no horns/ears/antennae/patches. */
export const CLEAN_PALETTE = {
  main: '#f4efe4', secondary: '#eee6d6', accent: '#e3d6c0',
  belly: '#fbf8f1', dark: '#c9bca7',
};

export function baseGenome(seed = 1) {
  return {
    seed: seed >>> 0,
    stage: 0,
    palette: { ...CLEAN_PALETTE },
    body: {
      sx: 0.94, sy: 1.04, sz: 0.94,
      faceted: false, roughness: 0.98,
      gradient: 0, patterns: 0,
    },
    patterns: 0,
    arms: false,
    patches: [],
    attachments: [],
    eye: { r: 0.092, gap: 0.168, asym: 0 },
    stats: { mass: 0.85, bounce: 0.35, speed: 1.1, reach: 0.06, wobble: 0.12, power: 0.9 },
    sources: [],
    summary: 'clean',
    fingerprint: 'clean',
  };
}

/* ------------------------------------------------------------------ palette purely from the brought objects */
function paletteFromObjects(objs) {
  const ivory = [244, 239, 228];
  let r = 0, g = 0, b = 0;
  for (const o of objs) { const c = hexRgb(o.colors[0]); r += c[0]; g += c[1]; b += c[2]; }
  r /= objs.length; g /= objs.length; b /= objs.length;
  // blend with ivory so the clay body keeps its toy-like matte look
  let R = lerp(r, ivory[0], 0.32), G = lerp(g, ivory[1], 0.32), B = lerp(b, ivory[2], 0.32);
  let hsl = rgbToHsl(R, G, B);
  if (hsl.l < 0.42) hsl.l = 0.42 + (hsl.l - 0.2) * 0.2;
  if (hsl.l > 0.82) hsl.l = 0.82;
  if (hsl.s < 0.1) hsl.s = Math.min(0.22, hsl.s + 0.09);
  const main = hslHex(hsl.h, hsl.s, hsl.l);

  // secondary: most distinct second colour among the objects (else a shifted tone of main)
  let secondary = null;
  for (const o of objs) {
    for (const c of o.colors) {
      if (rgbDistHex(main, c) > 0.14) { secondary = c; break; }
    }
    if (secondary) break;
  }
  if (!secondary) {
    secondary = hslHex((hsl.h + 0.07) % 1, clamp(hsl.s * 1.05, 0.15, 0.8), clamp(hsl.l - 0.13, 0.2, 0.8));
  } else {
    const s2 = rgbToHsl(...hexRgb(secondary));
    secondary = hslHex(s2.h, clamp(s2.s, 0.15, 0.85), clamp(s2.l, 0.28, 0.72));
  }
  if (rgbDistHex(main, secondary) < 0.12) {
    const s2 = rgbToHsl(...hexRgb(secondary));
    secondary = hslHex(s2.h, clamp(s2.s * 1.15, 0.25, 0.85), clamp(s2.l > 0.5 ? s2.l - 0.18 : s2.l + 0.18, 0.25, 0.8));
  }
  // accent: a third distinct colour or complement of the main hue
  let accent = null;
  for (const o of objs) {
    for (const c of o.colors) {
      if (rgbDistHex(main, c) > 0.16 && rgbDistHex(secondary, c) > 0.16) { accent = c; break; }
    }
    if (accent) break;
  }
  if (!accent) accent = hslHex((hsl.h + 0.5) % 1, clamp(hsl.s * 1.1, 0.3, 0.8), clamp(hsl.l, 0.38, 0.62));
  const accentH = rgbToHsl(...hexRgb(accent));
  accent = hslHex(accentH.h, clamp(accentH.s, 0.25, 0.85), clamp(accentH.l, 0.32, 0.7));

  return {
    main,
    secondary,
    accent,
    belly: hslHex(hsl.h, clamp(hsl.s * 0.7, 0, 0.6), clamp(hsl.l + 0.2, 0, 0.94)),
    dark: hslHex(hsl.h, clamp(hsl.s * 1.05, 0, 0.7), clamp(hsl.l - 0.2, 0.18, 0.7)),
  };
}

/* ------------------------------------------------------------------ patches: deterministic directions from the seed */
function makePatches(objs, seed) {
  const n = objs.length;
  const patches = [];
  for (let i = 0; i < n; i++) {
    const y = 1 - (2 * (i + 0.5)) / Math.max(1, n + 0.6);
    const r = Math.sqrt(Math.max(0, 1 - y * y));
    const theta = i * 2.399963 + (seed % 997) * 0.01;
    let dx = Math.cos(theta) * r, dy = y * 0.85 + 0.05, dz = Math.sin(theta) * r;
    // keep the face clear
    if (dz > 0.28 && Math.abs(dy) < 0.62) dz = -Math.abs(dz) - 0.25;
    const len = Math.hypot(dx, dy, dz) || 1;
    dx /= len; dy /= len; dz /= len;
    patches.push({ dir: [dx, dy, dz], color: objs[i].colors[0], strength: 0.74 });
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
  const widthFactor = clamp((avgAspect - 1) * 0.62, -0.30, 0.34);
  const scaleUp = clamp(1 + Math.min(0.08, (n - 1) * 0.025) + (avgSize - 0.74) * 0.25, 0.92, 1.16);
  const sx = clamp((0.94 + widthFactor) * scaleUp, 0.68, 1.32);
  const sz = clamp((0.94 + widthFactor * 0.78) * scaleUp, 0.68, 1.26);
  const sy = clamp((1.04 - widthFactor * 0.72 + (avgElong > 1.5 ? 0.06 : 0)) * scaleUp, 0.74, 1.42);
  const faceted = avgSpike > 0.26 || angularCount / n >= 0.5;
  const roughness = clamp(0.97 - avgEl * 0.18, 0.68, 0.99);

  const palette = paletteFromObjects(list);
  const patterns = clamp(0.42 + 0.14 * n, 0.42, 0.95);
  const patches = makePatches(list, seed);

  // --- attachments: the actual brought objects, in miniature, placed on deterministic slots
  const SLOT_ORDER = ['top', 'right', 'back', 'hand', 'left', 'badge'];
  const attachments = list.map((o, i) => {
    const slot = SLOT_ORDER[i % SLOT_ORDER.length];
    const target = slot === 'top' ? 0.36 : slot === 'badge' ? 0.24 : slot === 'hand' ? 0.30 : 0.31;
    const size = Math.max(0.3, o.size || 0.72);
    const scale = clamp(target / size, 0.24, 0.9) * (slot === 'badge' ? 0.82 : 1);
    return {
      slot,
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

  const eyeR = clamp(0.092 + (avgCirc - 0.5) * 0.02, 0.088, 0.112);
  const gap = clamp(0.168 + widthFactor * 0.045, 0.135, 0.215);

  const summary = `${n} object${n > 1 ? 's' : ''} · ${avgAspect < 0.85 ? 'tall' : avgAspect > 1.2 ? 'wide' : 'round'} body ${sx.toFixed(2)}×${sy.toFixed(2)} · ${palette.main} · ${attachments.length} attached`;

  return {
    seed,
    stage,
    palette,
    body: {
      sx: +sx.toFixed(3), sy: +sy.toFixed(3), sz: +sz.toFixed(3),
      faceted, roughness: +roughness.toFixed(3),
      gradient: +(0.82 * patterns).toFixed(3), patterns: +patterns.toFixed(3),
    },
    patterns: +patterns.toFixed(3),
    arms: n >= 2,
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

/* ------------------------------------------------------------------ Creature mesh builder */
export function buildCreature(genome) {
  const { palette: pal, body: b, eye } = genome;
  const group = new THREE.Group();
  const sx = b.sx, sy = b.sy, sz = b.sz;
  const a = R0 * sx, bb = R0 * sy, c = R0 * sz;

  const surfacePoint = (dx, dy, dz, inset = 1) => {
    const d = new THREE.Vector3(dx, dy, dz).normalize();
    const t = 1 / Math.sqrt((d.x / a) ** 2 + (d.y / bb) ** 2 + (d.z / c) ** 2);
    return d.multiplyScalar(t * inset);
  };

  /* ---- smooth body (clean egg at stage 0; gradients & object-colour patches once evolved) ---- */
  const segW = b.faceted ? 18 : 46;
  const segH = b.faceted ? 14 : 32;
  const bodyGeo = new THREE.SphereGeometry(R0, segW, segH);
  const pos = bodyGeo.attributes.position;
  const colors = new Float32Array(pos.count * 3);
  const cMain = new THREE.Color(pal.main);
  const cSec = new THREE.Color(pal.secondary);
  const cBelly = new THREE.Color(pal.belly);
  const patchCols = (genome.patches || []).map((p) => new THREE.Color(p.color));
  const tmp = new THREE.Color();
  for (let i = 0; i < pos.count; i++) {
    const nx = pos.getX(i) / R0, ny = pos.getY(i) / R0, nz = pos.getZ(i) / R0;
    // soft pear shape (slightly wider bottom) — no noise, no lumps
    const pear = 1 + 0.05 * clamp(-ny, 0, 1);
    pos.setXYZ(i, nx * R0 * sx * pear, ny * R0 * sy, nz * R0 * sz * pear);

    tmp.copy(cMain);
    if (b.gradient > 0) {
      const low = clamp((0.15 - ny) / 1.15, 0, 1);
      tmp.lerp(cBelly, Math.pow(low, 1.5) * b.gradient * 0.72);
      const back = clamp(-nz, 0, 1);
      tmp.lerp(cSec, Math.pow(back, 1.6) * b.gradient * 0.4);
    }
    if (genome.patches && genome.patches.length) {
      for (let p = 0; p < genome.patches.length; p++) {
        const pt = genome.patches[p];
        const d = nx * pt.dir[0] + ny * pt.dir[1] + nz * pt.dir[2];
        if (d > 0.24) {
          const k = smoothstep(0.24, 0.86, d) * pt.strength;
          tmp.lerp(patchCols[p], k);
        }
      }
    }
    colors[i * 3] = tmp.r; colors[i * 3 + 1] = tmp.g; colors[i * 3 + 2] = tmp.b;
  }
  bodyGeo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  bodyGeo.computeVertexNormals();
  const bodyMat = new THREE.MeshStandardMaterial({
    vertexColors: true, roughness: b.roughness, metalness: 0,
    flatShading: b.faceted, emissive: new THREE.Color('#ffcf8a'), emissiveIntensity: 0,
  });
  const bodyMesh = new THREE.Mesh(bodyGeo, bodyMat);
  bodyMesh.castShadow = true; bodyMesh.receiveShadow = true;
  group.add(bodyMesh);

  /* ---- eyes (rolling pupils — clean symmetric at stage 0) ---- */
  const eyeSep = eye.gap * sx;
  const eyeY = 0.21 * bb;
  const eyeRBase = eye.r * (0.96 + 0.1 * Math.min(1, sy));
  const makeEye = (side) => {
    const r = eyeRBase * (side < 0 ? 1 + eye.asym : 1 - eye.asym);
    const dir = new THREE.Vector3(side * eyeSep, eyeY, 1).normalize();
    const sp = surfacePoint(dir.x, dir.y, dir.z, 1.0);
    const holder = new THREE.Group();
    holder.position.copy(sp).multiplyScalar(0.935);
    const white = new THREE.Mesh(
      new THREE.SphereGeometry(r, 18, 14),
      new THREE.MeshStandardMaterial({ color: '#fbf8f0', roughness: 0.28, metalness: 0 })
    );
    white.castShadow = true;
    const pupilPivot = new THREE.Group();
    const pupil = new THREE.Mesh(
      new THREE.SphereGeometry(r * 0.55, 14, 10),
      new THREE.MeshStandardMaterial({ color: '#221d1a', roughness: 0.22, metalness: 0 })
    );
    const glint = new THREE.Mesh(
      new THREE.SphereGeometry(r * 0.19, 8, 6),
      new THREE.MeshBasicMaterial({ color: '#ffffff' })
    );
    glint.position.set(r * 0.2, r * 0.22, r * 0.44);
    pupilPivot.add(pupil, glint);
    pupilPivot.position.set(0, 0, r * 0.6);
    holder.add(white, pupilPivot);
    holder.userData = { r, side };
    group.add(holder);
    return { holder, pupilPivot, white, r };
  };
  const eyeL = makeEye(-1);
  const eyeR = makeEye(1);

  /* ---- tiny minimal mouth ---- */
  const mouthGeo = new THREE.TorusGeometry(0.034, 0.0085, 5, 10, Math.PI);
  const mouthMat = new THREE.MeshStandardMaterial({ color: '#3a2b23', roughness: 0.8 });
  const mouth = new THREE.Mesh(mouthGeo, mouthMat);
  const mouthPos = surfacePoint(0, -0.14 * sy, 1, 1.0);
  mouth.position.copy(mouthPos).multiplyScalar(0.995);
  mouth.rotation.z = Math.PI;
  group.add(mouth);

  /* ---- faint blush (expression only) ---- */
  const blushMat = new THREE.MeshStandardMaterial({
    color: pal.accent, roughness: 1, transparent: true, opacity: 0,
  });
  for (const side of [-1, 1]) {
    const dir = new THREE.Vector3(side * (eyeSep + 0.105 * sx), eyeY - 0.16 * sy, 1).normalize();
    const p = surfacePoint(dir.x, dir.y, dir.z, 0.97);
    const cheek = new THREE.Mesh(new THREE.SphereGeometry(0.075, 9, 7), blushMat);
    cheek.position.copy(p);
    cheek.lookAt(p.clone().multiplyScalar(2));
    cheek.scale.set(1.15, 0.8, 0.16);
    group.add(cheek);
  }

  /* ---- tiny clean feet ---- */
  const feetMat = new THREE.MeshStandardMaterial({
    color: genome.stage === 0 ? '#e7dcc9' : darkenHex(pal.main, 0.07), roughness: 0.95,
  });
  for (const side of [-1, 1]) {
    const foot = new THREE.Mesh(new THREE.SphereGeometry(0.1, 12, 9), feetMat);
    foot.scale.set(1.05, 0.58, 1.3);
    foot.position.set(side * 0.185 * sx, -bb * 0.97, 0.11 * sz);
    foot.castShadow = true;
    group.add(foot);
  }

  /* ---- stubby arms only once the pet has collected 2+ objects (used for waving / holding) ---- */
  const arms = [];
  if (genome.arms) {
    const armMat = new THREE.MeshStandardMaterial({ color: pal.main, roughness: b.roughness, metalness: 0 });
    for (const side of [-1, 1]) {
      const pivot = new THREE.Group();
      pivot.position.copy(surfacePoint(side * 0.9, -0.14, 0.3, 0.93));
      const arm = new THREE.Mesh(new THREE.CapsuleGeometry(0.052, 0.14, 4, 6), armMat);
      arm.position.set(side * 0.045, -0.08, 0);
      arm.rotation.z = side * 0.55;
      arm.castShadow = true;
      pivot.add(arm);
      pivot.userData.side = side;
      pivot.userData.baseZ = 0;
      group.add(pivot);
      arms.push(pivot);
    }
  }

  /* ---- attachments: the actual brought objects, miniaturised and merged onto the body ---- */
  const attachmentNodes = [];
  const atts = genome.attachments || [];
  for (let i = 0; i < atts.length; i++) {
    const att = atts[i];
    if (!att.analysis) continue;
    let mini;
    try { mini = buildObjectGroup(att.analysis, { scale: att.scale }); } catch (e) { continue; }
    const holder = new THREE.Group();
    holder.add(mini);
    let p;
    switch (att.slot) {
      case 'top':
        p = surfacePoint(0, 1, 0.06, 0.96);
        holder.position.copy(p).add(new THREE.Vector3(0, 0.01, 0));
        holder.rotation.set(-0.24, 0.05, 0.02);
        break;
      case 'right':
        p = surfacePoint(0.93, 0.18, 0.2, 0.96);
        holder.position.copy(p).add(new THREE.Vector3(0.02, 0, 0));
        holder.rotation.set(0.05, Math.PI * 0.46, 0.06);
        break;
      case 'back':
        p = surfacePoint(0, 0.3, -1, 0.96);
        holder.position.copy(p).add(new THREE.Vector3(0, 0, -0.02));
        holder.rotation.set(0, Math.PI, 0.03);
        break;
      case 'hand':
        p = surfacePoint(0.78, -0.3, 0.55, 1.0);
        holder.position.copy(p).add(new THREE.Vector3(0.03, -0.07, 0.04));
        holder.rotation.set(0.08, 0.52, 0.12);
        break;
      case 'left':
        p = surfacePoint(-0.93, 0.08, 0.2, 0.96);
        holder.position.copy(p).add(new THREE.Vector3(-0.02, 0, 0));
        holder.rotation.set(0.04, -Math.PI * 0.46, -0.06);
        break;
      case 'badge':
      default:
        p = surfacePoint(0, 0.52, 0.84, 1.0);
        holder.position.copy(p).add(new THREE.Vector3(0, 0.01, 0.01));
        holder.rotation.set(0.05, 0.0, 0);
        break;
    }
    holder.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
    group.add(holder);
    attachmentNodes.push({ holder, slot: att.slot, index: i });
  }

  return {
    group,
    bodyMesh,
    bodyMat,
    eyes: { left: eyeL, right: eyeR },
    mouth,
    blushMat,
    antennae: [],
    wings: [],
    tail: null,
    arms,
    attachments: attachmentNodes,
    height: bb * 2,
    bodyCenterY: bb,
    colliderR: R0 * Math.cbrt(sx * sy * sz) * 0.95,
  };
}
