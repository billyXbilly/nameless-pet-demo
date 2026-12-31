import * as THREE from 'three';
import { clamp } from './utils.js';

/* ================================================================== v6 mochi-seed body surface
   Low, chubby dumpling-seed with the pointed seed tip of the Andrew v6 pixel sheet:
     · flat-ish heavy sit bottom, widest low (±0.5), long left slope rising to a soft seed tip
     · the tip sits just right of centre (silhouette shift +x at the crown) and is slightly pointed
     · width : height ≈ 1.2–1.3 : 1 (baseGenome sx 1.02 / sy 0.83)
   The body mesh, the 2D face decal and the three attachment anchors all sample seedPoint().

     morph.crown  : soft rim flare + top dip (absorbed tall/rim objects)
     morph.ridge  : soft dorsal swell on the back (absorbed round/soft objects) */

const PROFILE = [
  [-1.000, 0.000], [-0.992, 0.520], [-0.965, 0.735], [-0.910, 0.876], [-0.820, 0.958],
  [-0.700, 0.998], [-0.560, 1.000], [-0.400, 0.995], [-0.240, 0.982], [-0.080, 0.960],
  [0.080, 0.924], [0.240, 0.870], [0.395, 0.798], [0.540, 0.705], [0.670, 0.598],
  [0.785, 0.478], [0.878, 0.348], [0.945, 0.212], [0.985, 0.090], [1.000, 0.000],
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
    const s = t * t * (3 - 2 * t);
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

// the seed tip leans to +x: the crown drifts right, the low belly a touch left (hand-moulded)
function silShift(ny) {
  const t = clamp((ny - 0.05) / 0.95, 0, 1);
  const crown = 0.118 * t * t * (3 - 2 * t);
  const belly = -0.022 * clamp((-ny - 0.25) / 0.7, 0, 1);
  return crown + belly;
}
// lower-left flank is a little fuller
function silFlank(ny) { return Math.exp(-Math.pow((ny + 0.42) / 0.42, 2)); }

export function seedPoint(dir, a, b, c, morph, out = new THREE.Vector3()) {
  const nx = dir.x, ny = dir.y, nz = dir.z;
  const h = Math.hypot(nx, nz);
  const ax = h > 1e-6 ? nx / h : 0;
  const az = h > 1e-6 ? nz / h : 1;

  const w = seedWidth(ny);
  // asymmetric flanks: −x lower flank fuller, +x mid flank a hair sleeker
  const fx = 1 + 0.045 * Math.max(0, -ax) * silFlank(ny)
               - 0.030 * Math.max(0, ax) * Math.exp(-Math.pow((ny + 0.05) / 0.5, 2));
  let wx = w * fx;
  let wz = w * (1 + 0.050 * Math.max(0, az) * clamp((0.40 - ny) / 1.0, 0, 1)); // soft low-front belly
  let y = ny * b;
  const sh = silShift(ny);

  // v6 seed tip: a soft pointed nub on the upper crown (leans with the silhouette shift)
  {
    const tip = Math.exp(-(Math.pow((ny - 0.93) / 0.20, 2)));
    if (tip > 0.001) {
      const k = 1 + 0.34 * tip;
      wx *= k; wz *= k;
      y += 0.085 * b * tip;
    }
  }

  if (morph) {
    const crown = clamp(morph.crown || 0, 0, 1);
    const ridge = clamp(morph.ridge || 0, 0, 1);
    if (crown > 0) {
      const rim = Math.exp(-Math.pow((ny - 0.72) / 0.22, 2));
      const kf = 1 + 0.130 * crown * rim;
      wx *= kf; wz *= kf;
      y += 0.028 * b * crown * rim;
      const dip = Math.exp(-Math.pow((1 - ny) / 0.14, 2));
      y -= 0.040 * b * crown * dip;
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
