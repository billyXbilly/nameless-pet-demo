import * as THREE from 'three';
import { clamp } from './utils.js';

/* ================================================================== v5 chubby mochi-seed body surface
   v4.1 read as a tall, pointy gourd. v5 resculpts the creature into a low, chubby collectible clay
   figurine — a soft "mochi seed": broad rounded shoulders, a full heavy bottom that sits on the floor,
   gently domed crown, and width : height ≈ 1 : 1.05–1.10 (see baseGenome sx/sy).

   The silhouette is a single art-directed profile table (ny: −1 bottom … +1 top → half-width, peak 1.0)
   interpolated with a smoothstep so the surface has no curvature banding. The body mesh, the face decal
   and the three attachment anchors all call seedPoint() so everything hugs the one surface.
     · morph.crown  : soft rim flare + top dimple (absorbed tall/rim objects)  — now a crown ridge
     · morph.ridge  : soft dorsal swell on the back (absorbed round/soft objects) */

const PROFILE = [
  [-1.000, 0.000], [-0.975, 0.315], [-0.930, 0.560], [-0.862, 0.725], [-0.770, 0.848],
  [-0.650, 0.928], [-0.500, 0.975], [-0.330, 0.997], [-0.150, 1.000], [0.040, 0.998],
  [0.220, 0.983], [0.390, 0.952], [0.545, 0.899], [0.680, 0.822], [0.790, 0.716],
  [0.880, 0.575], [0.944, 0.408], [0.985, 0.205], [1.000, 0.000],
];

const TAB_N = 321;
const TAB = new Float32Array(TAB_N);
(function buildTable() {
  let k = 0;
  for (let i = 0; i < TAB_N; i++) {
    const ny = (i / (TAB_N - 1)) * 2 - 1;
    while (k < PROFILE.length - 2 && ny > PROFILE[k + 1][0]) k++;
    const [n0, w0] = PROFILE[k];
    const [n1, w1] = PROFILE[k + 1];
    const t = clamp((ny - n0) / Math.max(1e-6, n1 - n0), 0, 1);
    const s = t * t * (3 - 2 * t); // smoothstep between knots → C1-continuous clay silhouette
    TAB[i] = w0 + (w1 - w0) * s;
  }
})();

/** half-width of the seed at normalised height ny (−1 bottom … +1 top), peak ≈ 1.0 */
export function seedWidth(ny) {
  const f = clamp((ny + 1) * 0.5, 0, 1) * (TAB_N - 1);
  const i = Math.floor(f);
  const j = Math.min(TAB_N - 1, i + 1);
  return TAB[i] + (TAB[j] - TAB[i]) * (f - i);
}

// gentle asymmetric lean: the crown drifts a touch toward +x, the low belly toward −x
function silShift(ny) {
  const crown = 0.042 * Math.exp(-Math.pow((ny - 0.28) / 0.58, 2));
  const belly = -0.030 * clamp((-ny - 0.22) / 0.62, 0, 1);
  return crown + belly;
}
// lower-left flank is a little fuller (hand-moulded, never lumpy)
function silFlank(ny) { return Math.exp(-Math.pow((ny + 0.42) / 0.40, 2)); }

export function seedPoint(dir, a, b, c, morph, out = new THREE.Vector3()) {
  const nx = dir.x, ny = dir.y, nz = dir.z;
  const h = Math.hypot(nx, nz);
  const ax = h > 1e-6 ? nx / h : 0;
  const az = h > 1e-6 ? nz / h : 1;

  const w = seedWidth(ny);
  // asymmetric flanks: −x lower flank fuller, +x mid flank a hair sleeker
  const fx = 1 + 0.050 * Math.max(0, -ax) * silFlank(ny)
               - 0.028 * Math.max(0, ax) * Math.exp(-Math.pow((ny + 0.02) / 0.55, 2));
  let wx = w * fx;
  let wz = w * (1 + 0.040 * Math.max(0, az) * clamp((0.42 - ny) / 1.05, 0, 1)); // soft low-front belly
  let y = ny * b;
  const sh = silShift(ny);

  if (morph) {
    const crown = clamp(morph.crown || 0, 0, 1);
    const ridge = clamp(morph.ridge || 0, 0, 1);
    if (crown > 0) {
      // absorbed tall/rim objects → a soft raised crown ridge with a tiny dip in the very middle
      const rim = Math.exp(-Math.pow((ny - 0.74) / 0.22, 2));
      const kf = 1 + 0.150 * crown * rim;
      wx *= kf; wz *= kf;
      y += 0.032 * b * crown * rim;
      const dip = Math.exp(-Math.pow((1 - ny) / 0.14, 2));
      y -= 0.045 * b * crown * dip;
    }
    if (ridge > 0) {
      const back = Math.max(0, -az);
      const band = Math.exp(-Math.pow((ny - 0.12) / 0.46, 2));
      const kr = 1 + 0.150 * ridge * back * back * band;
      wx *= kr; wz *= kr;
    }
  }
  const x = (ax * wx + sh) * a;
  const z = az * wz * c;
  return out.set(x, y, z);
}
