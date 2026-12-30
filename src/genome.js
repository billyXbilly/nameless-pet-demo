import * as THREE from 'three';
import {
  clamp, lerp, mulberry32, hashString, lumpNoise,
  hexToHsv, hexSaturation, lightenHex, darkenHex, TAU,
} from './utils.js';

export const R0 = 0.46;

/* ---------------------------------------------------------------
   Palette: pick distinct, readable colours out of the collected objects
--------------------------------------------------------------- */
function paletteFromObjects(objects, rng) {
  if (!objects.length) {
    return {
      main: '#d8bd98', secondary: '#9db692', accent: '#e08c62',
      belly: '#f3e6d2', dark: '#7c6650',
    };
  }
  const candidates = [];
  objects.forEach((o, idx) => {
    o.colors.forEach((c, ci) => {
      const sat = hexSaturation(c);
      const hsv = hexToHsv(c);
      const vibrance = sat + hsv.v * 0.25;
      candidates.push({ c, score: vibrance + (ci === 0 ? 0.35 : 0) + (rng() * 0.05), idx, ci });
    });
  });
  candidates.sort((a, b) => b.score - a.score);
  const rgbDist = (a, b) => {
    const A = new THREE.Color(a), B = new THREE.Color(b);
    return Math.abs(A.r - B.r) + Math.abs(A.g - B.g) + Math.abs(A.b - B.b);
  };
  const pickDistinct = (from, existing, minD) => {
    for (let i = from; i < candidates.length; i++) {
      const c = candidates[i].c;
      if (existing.every((e) => rgbDist(e, c) > minD)) return { c, i };
    }
    return null;
  };
  let main = pickDistinct(0, [], 0).c;
  let firstIdx = 0;
  for (let i = 0; i < candidates.length; i++) {
    if (candidates[i].c === main) { firstIdx = i; break; }
  }
  const mainHsv = hexToHsv(main);
  // keep the body colour readable & toy-like
  if (mainHsv.v < 0.34) main = lightenHex(main, 0.16);
  if (mainHsv.s < 0.12) main = lightenHex(main, 0.04);
  // blend in a touch of the next object colour so multi-object mixes show
  if (objects.length > 1) {
    const other = pickDistinct(firstIdx + 1, [main], 0.25);
    if (other) {
      const mc = new THREE.Color(main).lerp(new THREE.Color(other.c), 0.18);
      main = '#' + mc.getHexString();
    }
  }
  const sec = pickDistinct(firstIdx + 1, [main], 0.22);
  const secondary = sec ? sec.c : lightenHex(main, 0.22);
  const acc = pickDistinct(sec ? sec.i + 1 : 0, [main, secondary], 0.2);
  let accent = acc ? acc.c : (rgbDist(main, secondary) > 0.05 ? lightenHex(secondary, 0.18) : darkenHex(main, 0.2));
  if (rgbDist(main, secondary) < 0.16) {
    // make secondary visibly different from main
    const c = new THREE.Color(secondary);
    const hsl = { h: 0, s: 0, l: 0 };
    c.getHSL(hsl);
    c.setHSL((hsl.h + 0.5) % 1, clamp(hsl.s * 1.1, 0.25, 0.9), clamp(hsl.l, 0.3, 0.75));
    // fall back to a soft neutral if complementary is too wild
    const comp = '#' + c.getHexString();
    accent = comp;
  }
  return {
    main,
    secondary,
    accent,
    belly: lightenHex(main, 0.24),
    dark: darkenHex(main, 0.26),
  };
}

/* ---------------------------------------------------------------
   Genome derivation
--------------------------------------------------------------- */
export function baseGenome(seed = 1, inherit = null) {
  const rng = mulberry32(seed);
  const pal = {
    main: '#d8bd98', secondary: '#9db692', accent: '#e08c62',
    belly: '#f3e6d2', dark: '#7c6650',
  };
  if (inherit) {
    pal.main = '#' + new THREE.Color(inherit.palette.main).lerp(new THREE.Color('#d8bd98'), 0.55).getHexString();
    pal.secondary = inherit.palette.secondary;
    pal.accent = inherit.palette.accent;
    pal.belly = lightenHex(pal.main, 0.24);
    pal.dark = darkenHex(pal.main, 0.26);
  }
  return {
    seed,
    stage: 0,
    palette: pal,
    body: {
      sx: 0.93 + rng() * 0.12, sy: 0.97 + rng() * 0.08, sz: 0.9 + rng() * 0.1,
      lumpiness: 0.085 + rng() * 0.03, faceted: false, roughness: 0.96,
    },
    traits: {
      ears: 'floppy', earCount: 1, horns: 0, spikes: 0, tail: 2, tailType: 'puff',
      antennae: 1, shell: false, loops: 0, wings: false, legs: false, crest: true,
      patterns: 0.4, cheeks: true, patches: 3,
    },
    eye: { r: 0.1, gap: 0.175, asym: 0.07 + rng() * 0.05 },
    stats: { mass: 0.85, bounce: 0.35, speed: 1.1, reach: 0.06, wobble: 0.12, power: 0.9 },
    sources: [],
    summary: inherit ? 'base baby (1 inherited colour)' : 'base baby',
  };
}

export function deriveGenome(objects, opts = {}) {
  const stage = opts.stage ?? 1;
  if (!objects || !objects.length) return baseGenome(opts.seed ?? 7, opts.inherit ?? null);
  const seed = opts.seed ?? (hashString(objects.map((o) => o.id + (o.uid ?? '')).join('|')) ^ (stage * 2654435761)) >>> 0;
  const rng = mulberry32(seed);
  const n = objects.length;

  const counts = { round: 0, long: 0, angular: 0, soft: 0, loop: 0, flat: 0, photo: 0 };
  let massSum = 0, elasticSum = 0, softSum = 0, spikeSum = 0, lengthSum = 0, roundSum = 0;
  let maxSpike = 0, heavyCount = 0, longCount = 0, roundCount = 0, softCount = 0, loopCount = 0, angularCount = 0;
  objects.forEach((o) => {
    const shape = o.shape in counts ? o.shape : 'flat';
    counts[shape]++;
    if (o.source === 'photo') counts.photo++;
    massSum += clamp(o.mass / 2.0, 0, 1.2);
    elasticSum += clamp(o.elasticity, 0, 1);
    softSum += clamp(o.softness, 0, 1);
    spikeSum += clamp(o.spikiness, 0, 1);
    lengthSum += clamp(o.length, 0, 1);
    roundSum += clamp(o.roundness, 0, 1);
    maxSpike = Math.max(maxSpike, o.spikiness || 0);
    if (o.mass >= 1.0) heavyCount++;
    if (shape === 'long') longCount++;
    if (shape === 'round') roundCount++;
    if (shape === 'soft') softCount++;
    if (shape === 'loop') loopCount++;
    if (shape === 'angular') angularCount++;
  });
  const avgMass = massSum / n;
  const avgElastic = elasticSum / n;
  const avgSoft = softSum / n;
  const avgSpike = spikeSum / n;
  const avgLength = lengthSum / n;
  const avgRound = roundSum / n;
  // long thin things: ratio of length trait vs mass
  const lengthScore = clamp(avgLength * 0.75 + longCount / n * 0.35, 0, 1);
  const heavyScore = clamp(heavyCount / n * 0.6 + avgMass * 0.55, 0, 1);

  const palette = paletteFromObjects(objects, rng);

  const sx = clamp(0.93 + 0.3 * heavyScore + 0.14 * avgSoft - 0.16 * lengthScore + (rng() - 0.5) * 0.1, 0.74, 1.36);
  const sy = clamp(0.97 + 0.22 * lengthScore + 0.14 * avgElastic - 0.2 * heavyScore + (rng() - 0.5) * 0.1, 0.74, 1.34);
  const sz = clamp(0.9 + 0.24 * heavyScore + 0.12 * avgSoft - 0.08 * lengthScore + (rng() - 0.5) * 0.08, 0.72, 1.3);
  const faceted = maxSpike > 0.34 || angularCount > 0;

  const traits = {
    ears: null, earCount: 0,
    horns: 0, spikes: 0, tail: 1, tailType: 'thin',
    antennae: 0, shell: false, loops: 0, wings: false, legs: false, crest: false,
    patterns: clamp(0.45 + (n - 3) * 0.08, 0.4, 0.95), cheeks: true,
    patches: clamp(Math.round(2 + n * 0.7), 1, 7),
  };

  // soft objects → floppy ears, round → round bear ears, otherwise sometimes
  if (softCount > 0) { traits.ears = 'floppy'; traits.earCount = 2; }
  else if (roundCount > 0) { traits.ears = 'round'; traits.earCount = 2; }
  else if (lengthCountGate(longCount, n) && rng() < 0.6) { traits.ears = 'long'; traits.earCount = 2; }
  else if (rng() < 0.35) { traits.ears = 'floppy'; traits.earCount = 1; }

  // spiky / angular → horns & back spikes
  if (maxSpike > 0.28) {
    traits.horns = clamp(Math.round(maxSpike * 4 + angularCount * 0.8), 1, 4);
  } else if (rng() < 0.2) {
    traits.horns = 1;
  }
  if (maxSpike > 0.22 || angularCount > 0) {
    traits.spikes = clamp(Math.round(avgSpike * 7 + angularCount * 1.5 + roundCount * 0.5), 1, 9);
  }

  // tail from long / round / general count
  traits.tail = clamp(Math.round(1 + lengthScore * 2.6 + (roundCount ? 0.8 : 0)), 1, 4);
  traits.tailType = longCount > 0 ? 'long' : (roundCount > 0 ? 'puff' : 'thin');

  // elastic → antennae; light + elastic → little wings
  if (avgElastic > 0.4) traits.antennae = clamp(Math.round(avgElastic * 2.2), 1, 2);
  if (avgElastic > 0.58 && avgMass < 0.42) traits.wings = true;

  // heavy + round → domed shell; heavy → four stubby legs
  if (heavyCount > 0 && (roundCount > 0 || rng() < 0.5) && rng() < 0.75) traits.shell = true;
  if (heavyScore > 0.52) traits.legs = true;

  // loop-shaped objects (mug handle etc.) → rings
  traits.loops = clamp(loopCount, 0, 2);

  // crest when there is no other head decoration
  traits.crest = (!traits.ears && traits.horns === 0) ? true : rng() < 0.25;

  const eyeR = clamp(0.095 + avgSoft * 0.022 + (n >= 4 ? 0.008 : 0), 0.088, 0.125);
  const gap = clamp(0.168 + heavyScore * 0.035 - avgSoft * 0.025, 0.135, 0.215);

  const stats = {
    mass: clamp(0.55 + 0.7 * clamp(avgMass, 0, 1.3), 0.5, 2.0),
    bounce: clamp(0.22 + 0.6 * avgElastic, 0.15, 0.95),
    speed: clamp(1.35 - 0.5 * clamp(avgMass, 0, 1.3) + 0.4 * avgElastic, 0.6, 1.85),
    reach: clamp(0.32 * lengthScore + 0.32 * maxSpike, 0, 0.6),
    wobble: clamp(0.08 + 0.32 * lengthScore + 0.25 * maxSpike, 0.05, 0.7),
    power: clamp(0.8 + 0.45 * clamp(avgMass, 0, 1.3), 0.6, 1.5),
  };

  const label = [];
  if (traits.ears) label.push(`${traits.ears} ears x${traits.earCount}`);
  if (traits.horns) label.push(`horns x${traits.horns}`);
  if (traits.spikes) label.push(`spikes x${traits.spikes}`);
  if (traits.tail) label.push(`${traits.tailType} tail x${traits.tail}`);
  if (traits.antennae) label.push(`antennae x${traits.antennae}`);
  if (traits.shell) label.push('shell');
  if (traits.loops) label.push(`loops x${traits.loops}`);
  if (traits.wings) label.push('wings');
  if (traits.legs) label.push('legs');

  return {
    seed,
    stage,
    palette,
    body: {
      sx, sy, sz,
      lumpiness: clamp(0.05 + 0.1 * avgSoft + 0.03 * (1 - maxSpike), 0.05, 0.16),
      faceted,
      roughness: clamp(0.97 - avgElastic * 0.22, 0.62, 0.98),
    },
    traits,
    eye: { r: eyeR, gap, asym: 0.06 + rng() * 0.08 },
    stats,
    sources: objects.map((o) => ({ id: o.id, shape: o.shape, colors: o.colors })),
    summary: label.join(', ') || 'plain blob',
  };
}

function lengthCountGate(longCount, n) {
  return longCount / n >= 0.34;
}

/* ---------------------------------------------------------------
   Creature mesh builder
--------------------------------------------------------------- */
export function buildCreature(genome) {
  const { palette: pal, body: b, traits: tr, eye } = genome;
  const rng = mulberry32((genome.seed ^ 0x9e3779b9) >>> 0);
  const group = new THREE.Group();
  const sx = b.sx, sy = b.sy, sz = b.sz;
  const a = R0 * sx, bb = R0 * sy, c = R0 * sz;

  const surfacePoint = (dx, dy, dz, inset = 1) => {
    const d = new THREE.Vector3(dx, dy, dz).normalize();
    const t = 1 / Math.sqrt((d.x / a) ** 2 + (d.y / bb) ** 2 + (d.z / c) ** 2);
    return d.multiplyScalar(t * inset);
  };

  /* ---- body with lumpy displacement + vertex colour patches ---- */
  const bodyGeo = new THREE.SphereGeometry(R0, 26, 18);
  const pos = bodyGeo.attributes.position;
  const colors = new Float32Array(pos.count * 3);
  const cMain = new THREE.Color(pal.main);
  const cSec = new THREE.Color(pal.secondary);
  const cAcc = new THREE.Color(pal.accent);
  const cBelly = new THREE.Color(pal.belly);
  const tmp = new THREE.Color();
  for (let i = 0; i < pos.count; i++) {
    const nx = pos.getX(i) / R0, ny = pos.getY(i) / R0, nz = pos.getZ(i) / R0;
    const lump = lumpNoise(nx * 1.9, ny * 1.9, nz * 1.9, genome.seed % 97) * b.lumpiness
      + lumpNoise(nx * 4.2 + 3, ny * 4.2, nz * 4.2, (genome.seed % 53) + 5) * b.lumpiness * 0.35;
    const r = R0 * (1 + lump);
    let px = nx * r * sx, py = ny * r * sy, pz = nz * r * sz;
    // gentle pear shape: slightly wider at the bottom
    const pear = 1 + 0.08 * clamp(-ny, 0, 1);
    px *= pear; pz *= pear;
    pos.setXYZ(i, px, py, pz);

    // colour: main + patches of secondary/accent + lighter tummy
    tmp.copy(cMain);
    const n1 = lumpNoise(px * 3.4 + 11, py * 3.4, pz * 3.4, (genome.seed % 41) + 13) * 0.5 + 0.5;
    const n2 = lumpNoise(px * 5.1, py * 5.1 + 7, pz * 5.1, (genome.seed % 29) + 31) * 0.5 + 0.5;
    if (n1 > 0.66) tmp.lerp(cSec, clamp((n1 - 0.66) / 0.3, 0, 1) * tr.patterns * 0.85);
    if (n2 > 0.8) tmp.lerp(cAcc, clamp((n2 - 0.8) / 0.15, 0, 1) * tr.patterns * 0.6);
    const tummy = clamp((0.12 - py / (bb * 1.2)) * 1.4, 0, 1) * clamp(nz * 0.7 + 0.4, 0, 1);
    if (tummy > 0.05) tmp.lerp(cBelly, tummy * 0.55);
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

  /* ---- belly blobs ---- */
  const bellyMat = new THREE.MeshStandardMaterial({ color: pal.belly, roughness: 0.95, metalness: 0 });
  const belly = new THREE.Mesh(new THREE.SphereGeometry(R0 * 0.6, 14, 10), bellyMat);
  belly.scale.set(0.95 * sx, 0.8 * sy, 0.55 * sz);
  belly.position.set(0, -0.18 * bb, 0.52 * c);
  belly.castShadow = false;
  group.add(belly);

  /* ---- felt-coloured patches stuck on the body ---- */
  const patchMats = [
    new THREE.MeshStandardMaterial({ color: pal.secondary, roughness: 0.95 }),
    new THREE.MeshStandardMaterial({ color: pal.accent, roughness: 0.95 }),
    new THREE.MeshStandardMaterial({ color: pal.belly, roughness: 0.95 }),
  ];
  for (let i = 0; i < tr.patches; i++) {
    const dir = new THREE.Vector3(rng() * 2 - 1, rng() * 2 - 1, rng() * 2 - 1).normalize();
    if (dir.z > 0.55 && dir.y > -0.1 && dir.y < 0.55) dir.z *= 0.1; // keep the face clear
    dir.normalize();
    const p = surfacePoint(dir.x, dir.y, dir.z, 0.965);
    const size = 0.07 + rng() * 0.06;
    const patch = new THREE.Mesh(new THREE.SphereGeometry(size, 9, 7), patchMats[i % patchMats.length]);
    patch.position.copy(p);
    patch.lookAt(p.clone().multiplyScalar(2));
    patch.scale.set(1, 1, 0.28);
    patch.castShadow = false;
    group.add(patch);
  }

  /* ---- eyes (rolling pupils) ---- */
  const eyeSep = eye.gap * sx;
  const eyeY = 0.22 * bb;
  const eyeRBase = eye.r * (0.96 + 0.14 * Math.min(1, sy));
  const makeEye = (side) => {
    const r = eyeRBase * (side < 0 ? 1 + eye.asym : 1 - eye.asym);
    const dir = new THREE.Vector3(side * eyeSep, eyeY, 1).normalize();
    const sp = surfacePoint(dir.x, dir.y, dir.z, 1.0);
    const holder = new THREE.Group();
    holder.position.copy(sp).multiplyScalar(0.93);
    const white = new THREE.Mesh(
      new THREE.SphereGeometry(r, 16, 12),
      new THREE.MeshStandardMaterial({ color: '#fbf6ea', roughness: 0.3, metalness: 0 })
    );
    white.castShadow = true;
    const pupilPivot = new THREE.Group();
    const pupil = new THREE.Mesh(
      new THREE.SphereGeometry(r * 0.56, 14, 10),
      new THREE.MeshStandardMaterial({ color: '#221d1a', roughness: 0.22, metalness: 0 })
    );
    const glint = new THREE.Mesh(
      new THREE.SphereGeometry(r * 0.2, 8, 6),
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

  /* ---- mouth ---- */
  const mouthGeo = new THREE.TorusGeometry(0.045, 0.011, 5, 10, Math.PI);
  const mouthMat = new THREE.MeshStandardMaterial({ color: '#3a2b23', roughness: 0.8 });
  const mouth = new THREE.Mesh(mouthGeo, mouthMat);
  const mouthPos = surfacePoint(0, -0.1 * sy, 1, 1.0);
  mouth.position.copy(mouthPos).multiplyScalar(0.995);
  mouth.rotation.z = Math.PI; // smile arc
  group.add(mouth);

  /* ---- blush cheeks ---- */
  const blushMat = new THREE.MeshStandardMaterial({
    color: pal.accent, roughness: 1, transparent: true, opacity: 0.5,
  });
  for (const side of [-1, 1]) {
    const dir = new THREE.Vector3(side * (eyeSep + 0.11 * sx), eyeY - 0.17 * sy, 1).normalize();
    const p = surfacePoint(dir.x, dir.y, dir.z, 0.97);
    const cheek = new THREE.Mesh(new THREE.SphereGeometry(0.085, 9, 7), blushMat);
    cheek.position.copy(p);
    cheek.lookAt(p.clone().multiplyScalar(2));
    cheek.scale.set(1.15, 0.8, 0.16);
    group.add(cheek);
  }

  /* ---- appendages ---- */
  const mainMat = new THREE.MeshStandardMaterial({ color: pal.main, roughness: b.roughness });
  const secMat = new THREE.MeshStandardMaterial({ color: pal.secondary, roughness: 0.9, flatShading: true });
  const accMat = new THREE.MeshStandardMaterial({ color: pal.accent, roughness: 0.85, flatShading: true });
  const darkMat = new THREE.MeshStandardMaterial({ color: pal.dark, roughness: 0.9, flatShading: true });
  const add = (mesh) => { mesh.castShadow = true; group.add(mesh); return mesh; };

  // ears
  if (tr.ears && tr.earCount > 0) {
    const sides = tr.earCount >= 2 ? [-1, 1] : [-1];
    for (const side of sides) {
      if (tr.ears === 'round') {
        const base = surfacePoint(side * 0.52, 0.82, 0.05, 0.9);
        const ear = new THREE.Mesh(new THREE.SphereGeometry(0.15, 10, 8), secMat);
        ear.scale.set(0.95, 1.05 * Math.min(1.2, sy), 0.42);
        ear.position.copy(base).add(new THREE.Vector3(side * 0.03, 0.1, 0));
        ear.rotation.z = -side * 0.25;
        add(ear);
        const inner = new THREE.Mesh(new THREE.SphereGeometry(0.085, 8, 6), new THREE.MeshStandardMaterial({ color: pal.belly, roughness: 0.95 }));
        inner.scale.set(0.95, 1, 0.3);
        inner.position.copy(ear.position).add(new THREE.Vector3(0, 0, 0.055));
        group.add(inner);
      } else if (tr.ears === 'long') {
        const base = surfacePoint(side * 0.36, 0.95, 0.0, 0.9);
        const ear = new THREE.Group();
        const stalk = new THREE.Mesh(new THREE.CapsuleGeometry(0.065, 0.34, 4, 7), secMat);
        stalk.position.y = 0.2;
        const tip = new THREE.Mesh(new THREE.SphereGeometry(0.075, 8, 6), accMat);
        tip.position.y = 0.42;
        ear.add(stalk, tip);
        ear.position.copy(base);
        ear.rotation.z = -side * 0.3;
        ear.rotation.x = -0.1;
        ear.traverse((o) => { if (o.isMesh) o.castShadow = true; });
        group.add(ear);
      } else {
        // floppy ear: droopy flattened blob hanging down the side
        const base = surfacePoint(side * 0.78, 0.62, 0.02, 0.9);
        const ear = new THREE.Group();
        const droop = new THREE.Mesh(new THREE.SphereGeometry(0.18, 10, 8), secMat);
        droop.scale.set(0.62, 1.65, 0.42);
        droop.position.y = -0.19;
        ear.add(droop);
        ear.position.copy(base);
        ear.rotation.z = side * 0.35;
        ear.traverse((o) => { if (o.isMesh) o.castShadow = true; });
        group.add(ear);
      }
    }
  }

  // horns
  if (tr.horns > 0) {
    const positions = [];
    if (tr.horns === 1) positions.push([0.18, 0.95, 0.08]);
    else if (tr.horns === 2) positions.push([-0.42, 0.85, 0.05], [0.42, 0.85, 0.05]);
    else if (tr.horns === 3) positions.push([-0.5, 0.8, 0.02], [0, 0.98, 0.12], [0.5, 0.8, 0.02]);
    else positions.push([-0.52, 0.8, 0.15], [-0.4, 0.85, -0.2], [0.4, 0.85, -0.2], [0.52, 0.8, 0.15]);
    for (const p of positions) {
      const base = surfacePoint(p[0], p[1], p[2], 0.96);
      const h = 0.2 + rng() * 0.1;
      const horn = new THREE.Mesh(new THREE.ConeGeometry(0.07, h, 6), accMat);
      horn.position.copy(base).add(new THREE.Vector3(Math.sign(p[0]) * 0.03, h * 0.32, p[2] * 0.05));
      horn.rotation.z = -Math.sign(p[0]) * 0.3 * (p[0] === 0 ? 0.4 : 1);
      horn.rotation.x = -0.15;
      add(horn);
    }
  }

  // back spikes
  if (tr.spikes > 0) {
    for (let i = 0; i < tr.spikes; i++) {
      const t = 0.06 + (i / Math.max(1, tr.spikes - 1)) * 0.88; // top → back
      const ang = t * Math.PI * 0.62;
      const dy = Math.cos(ang), dz = -Math.sin(ang);
      const base = surfacePoint(0, dy, dz, 0.97);
      const size = 0.07 + 0.055 * Math.sin(Math.PI * t);
      const spike = new THREE.Mesh(new THREE.ConeGeometry(size * 0.62, size * 2.2, 5), secMat);
      spike.position.copy(base);
      spike.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, dy, dz).normalize());
      add(spike);
    }
  }

  // tail pivot group (wagged by controller)
  const tail = new THREE.Group();
  const tailBase = surfacePoint(0, -0.28, -1, 0.95);
  tail.position.copy(tailBase);
  const tailSegs = [];
  {
    let prev = new THREE.Vector3(0, 0, 0);
    const segCount = clamp(tr.tail, 1, 4);
    for (let i = 0; i < segCount; i++) {
      const k = i / Math.max(1, segCount - 1 || 1);
      const radius = tr.tailType === 'puff'
        ? lerp(0.13, 0.075, k) * (tr.tail === 1 ? 1.25 : 1)
        : lerp(0.085, 0.04, k);
      const seg = new THREE.Mesh(new THREE.SphereGeometry(radius, 9, 7), i === segCount - 1 ? accMat : secMat);
      const z = -(0.1 + i * (tr.tailType === 'long' ? 0.2 : 0.15));
      const y = 0.02 + Math.sin(k * Math.PI * 0.7) * (tr.tailType === 'long' ? 0.3 : 0.14);
      seg.position.set(0, y, z);
      seg.castShadow = true;
      tail.add(seg);
      tailSegs.push(seg);
      prev.set(0, y, z);
    }
    if (tr.tailType === 'long') {
      const tuft = new THREE.Mesh(new THREE.ConeGeometry(0.07, 0.18, 5), accMat);
      const last = tailSegs[tailSegs.length - 1];
      tuft.position.copy(last.position).add(new THREE.Vector3(0, 0.1, -0.08));
      tuft.rotation.x = -1.0;
      tuft.castShadow = true;
      tail.add(tuft);
    }
  }
  group.add(tail);

  // antennae (spring sway)
  const antennae = [];
  if (tr.antennae > 0) {
    const sides = tr.antennae >= 2 ? [-1, 1] : [1];
    for (const side of sides) {
      const pivot = new THREE.Group();
      pivot.position.copy(surfacePoint(side * 0.28, 0.94, 0.05, 0.94));
      const len = 0.34 + rng() * 0.08;
      const stalk = new THREE.Mesh(new THREE.CylinderGeometry(0.014, 0.02, len, 5), mainMat);
      stalk.position.y = len / 2;
      const tip = new THREE.Mesh(new THREE.SphereGeometry(0.05 + rng() * 0.015, 8, 6), accMat);
      tip.position.y = len + 0.02;
      pivot.add(stalk, tip);
      pivot.rotation.z = -side * 0.32;
      pivot.rotation.x = -0.12;
      pivot.traverse((o) => { if (o.isMesh) o.castShadow = true; });
      pivot.userData.baseZ = pivot.rotation.z;
      pivot.userData.baseX = pivot.rotation.x;
      group.add(pivot);
      antennae.push(pivot);
    }
  }

  // shell
  if (tr.shell) {
    const shellGeo = new THREE.SphereGeometry(R0 * 0.98, 16, 10, 0, TAU, 0, Math.PI * 0.58);
    const shellMat = new THREE.MeshStandardMaterial({ color: pal.secondary, roughness: 0.78, flatShading: true });
    const shell = new THREE.Mesh(shellGeo, shellMat);
    shell.scale.set(sx * 1.02, sy * 0.95, sz * 1.02);
    shell.position.set(0, 0.04 * bb, -0.06 * c);
    shell.rotation.x = -Math.PI * 0.36;
    shell.castShadow = true;
    group.add(shell);
    // ridges
    for (let i = 0; i < 2; i++) {
      const ridge = new THREE.Mesh(new THREE.TorusGeometry(R0 * (0.62 + i * 0.2), 0.022, 5, 14, Math.PI), accMat);
      ridge.scale.set(sx, sy, sz);
      ridge.position.set(0, (0.2 - i * 0.24) * bb, -0.28 * c - i * 0.1);
      ridge.rotation.x = 1.15;
      group.add(ridge);
    }
  }

  // side loops (handle-like rings)
  if (tr.loops > 0) {
    const sides = tr.loops >= 2 ? [-1, 1] : [-1];
    for (const side of sides) {
      const ring = new THREE.Mesh(new THREE.TorusGeometry(0.1, 0.028, 6, 12), accMat);
      ring.position.set(side * (a * 0.94), 0.08 * bb, -0.02 * c);
      ring.rotation.y = Math.PI / 2;
      ring.rotation.x = side * 0.2;
      ring.castShadow = true;
      group.add(ring);
    }
  }

  // wings
  const wings = [];
  if (tr.wings) {
    for (const side of [-1, 1]) {
      const pivot = new THREE.Group();
      pivot.position.copy(surfacePoint(side * 0.45, 0.3, -0.8, 0.88));
      const wing = new THREE.Mesh(
        new THREE.SphereGeometry(0.19, 10, 8),
        new THREE.MeshStandardMaterial({
          color: pal.accent, roughness: 0.6, transparent: true, opacity: 0.82,
        })
      );
      wing.scale.set(0.9, 0.28, 1.25);
      wing.position.set(side * 0.14, 0.04, -0.1);
      wing.castShadow = true;
      pivot.add(wing);
      pivot.userData.side = side;
      group.add(pivot);
      wings.push(pivot);
    }
  }

  // legs / feet
  if (tr.legs) {
    for (const sxSide of [-1, 1]) for (const szSide of [-1, 1]) {
      const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.075, 0.09, 0.22, 7), darkMat);
      leg.position.set(sxSide * 0.26 * sx, -bb * 0.9, szSide * 0.2 * sz);
      add(leg);
    }
  } else {
    for (const side of [-1, 1]) {
      const foot = new THREE.Mesh(new THREE.SphereGeometry(0.12, 9, 7), darkMat);
      foot.scale.set(1.05, 0.62, 1.45);
      foot.position.set(side * 0.2 * sx, -bb * 0.95, 0.1 * sz);
      add(foot);
    }
  }

  // arms (stubby, wave on happy / proud)
  const arms = [];
  for (const side of [-1, 1]) {
    const pivot = new THREE.Group();
    pivot.position.copy(surfacePoint(side * 0.92, -0.12, 0.32, 0.92));
    const arm = new THREE.Mesh(new THREE.CapsuleGeometry(0.06, 0.16, 4, 6), mainMat);
    arm.position.set(side * 0.05, -0.09, 0);
    arm.rotation.z = side * 0.55;
    arm.castShadow = true;
    pivot.add(arm);
    pivot.userData.side = side;
    pivot.userData.baseZ = 0;
    group.add(pivot);
    arms.push(pivot);
  }

  // crest (little tuft)
  if (tr.crest) {
    for (let i = 0; i < 3; i++) {
      const cone = new THREE.Mesh(new THREE.ConeGeometry(0.045, 0.2 + rng() * 0.08, 5), i === 1 ? accMat : secMat);
      const base = surfacePoint((i - 1) * 0.25, 0.97, 0.05, 0.96);
      cone.position.copy(base).add(new THREE.Vector3(0, 0.08, 0));
      cone.rotation.z = (i - 1) * -0.35;
      cone.rotation.x = -0.1;
      add(cone);
    }
  }

  return {
    group,
    bodyMesh,
    bodyMat,
    eyes: { left: eyeL, right: eyeR },
    mouth,
    blushMat,
    antennae,
    wings,
    tail,
    tailSegs,
    arms,
    height: bb * 2,
    bodyCenterY: bb,
    colliderR: R0 * Math.cbrt(sx * sy * sz) * 0.95,
  };
}
