import * as THREE from 'three';
import { clamp } from './utils.js';

/* ================================================================== v4.1 seed body surface — exact concept-sheet gourd
   Direction → point on the matte ceramic seed silhouette measured from the approved concept sheet
   (downloads/v4-concept-1-seed.png, leftmost creature):
     · wide, fuller, heavy rounded bottom that swells on the lower-left (−x) flank
     · tapers softly to a narrower rounded crown that drifts a touch toward +x
     · profile fitted to the sheet: half-width / half-height ≈ 0.76 at ny≈−0.45, 0.64 at ny≈0.07, 0.33 at ny≈0.87
   · morph.crown  : soft vase-rim flare + top dimple (absorbed tall/rim objects)
   · morph.ridge  : soft dorsal swell on the back (absorbed round/soft objects)
   The body mesh, face decal and slot anchors all call this one function so everything hugs the surface. */

// sheet-normalised half-width (× half-height) → units of a = R0·sx
const W_TOP = 1.15;

// cross-section core: rounder crown (superellipse p=2), fuller squared-off bottom (p=2.6)
function silCore(ny) {
  const p = ny >= 0 ? 2.0 : 2.6;
  const t = Math.max(0, 1 - Math.pow(Math.abs(ny), p));
  return Math.pow(t, 1 / p);
}
// sheet fit: ~0.65·W_TOP above the equator, swelling to ~0.95·W_TOP toward the heavy bottom
function silG(ny) {
  const x = clamp((-0.05 - ny) / 0.80, 0, 1);
  const s = x * x * (3 - 2 * x);
  return (0.65 + 0.30 * s) * W_TOP;
}
// lateral drift of the section centre: crown toward +x, low belly toward −x
function silShift(ny) {
  const crown = 0.13 * Math.exp(-Math.pow((ny - 0.12) / 0.55, 2));
  const belly = -0.085 * clamp((-ny - 0.35) / 0.65, 0, 1);
  return crown + belly;
}
// asymmetric flank swell (lower-left flank fuller)
function silFlank(ny) { return Math.exp(-Math.pow((ny + 0.50) / 0.36, 2)); }

export function seedWidth(ny) { return silCore(ny) * silG(ny); }

export function seedPoint(dir, a, b, c, morph, out = new THREE.Vector3()) {
  const nx = dir.x, ny = dir.y, nz = dir.z;
  const h = Math.hypot(nx, nz);
  const ax = h > 1e-6 ? nx / h : 0;
  const az = h > 1e-6 ? nz / h : 1;

  const w = seedWidth(ny);
  // asymmetric flanks: −x lower flank fuller, +x upper flank sleeker
  const fx = 1 + 0.065 * Math.max(0, -ax) * silFlank(ny)
               - 0.035 * Math.max(0, ax) * Math.exp(-Math.pow((ny + 0.05) / 0.55, 2));
  let wx = w * fx;
  let wz = w * (1 + 0.035 * Math.max(0, az) * clamp((0.35 - ny) / 0.9, 0, 1)); // gentle low-front belly
  let y = ny * b;
  const sh = silShift(ny);

  if (morph) {
    const crown = clamp(morph.crown || 0, 0, 1);
    const ridge = clamp(morph.ridge || 0, 0, 1);
    if (crown > 0) {
      const rim = Math.exp(-Math.pow((ny - 0.70) / 0.26, 2));
      const kf = 1 + 0.20 * crown * rim;
      wx *= kf; wz *= kf;
      y += 0.045 * b * crown * rim;
      const dip = Math.exp(-Math.pow((1 - ny) / 0.16, 2));
      y -= 0.06 * b * crown * dip;
    }
    if (ridge > 0) {
      const back = Math.max(0, -az);
      const band = Math.exp(-Math.pow((ny - 0.15) / 0.45, 2));
      const kr = 1 + 0.16 * ridge * back * back * band;
      wx *= kr; wz *= kr;
    }
  }
  const x = (ax * wx + sh) * a;
  const z = az * wz * c;
  return out.set(x, y, z);
}
