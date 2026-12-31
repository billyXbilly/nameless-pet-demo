import * as THREE from 'three';
import { clamp } from './utils.js';

/* ================================================================== v4 seed body surface
   Direction → point on the smooth asymmetric seed silhouette (매끈 덜컹씨앗).
   · fuller bottom, gently narrower crown (egg / seed)
   · asymmetric flanks: left-lower flank fuller, upper-right sleeker, crown leans left
   · morph.crown  : soft vase-rim flare + top dimple (absorbed tall/rim objects)
   · morph.ridge  : soft dorsal swell on the back (absorbed round/soft objects)
   The body mesh, face decal and slot anchors all call this one function so everything hugs the surface. */
export function seedPoint(dir, a, b, c, morph, out = new THREE.Vector3()) {
  const nx = dir.x, ny = dir.y, nz = dir.z;
  const up = Math.max(0, ny), dn = Math.max(0, -ny);
  let r = 1 + 0.19 * Math.pow(dn, 1.55) - 0.115 * Math.pow(up, 1.9);
  r *= 1 + 0.12 * Math.max(0, -nx) * (0.35 + 0.65 * clamp(0.4 - ny, 0, 1))
         - 0.05 * Math.max(0, nx) * up;
  r *= 1 + 0.035 * Math.max(0, nz) * clamp(0.3 - ny, 0, 1);
  let x = nx * a * r, y = ny * b * r, z = nz * c * r;
  // gentle lean of the seed crown toward -x, base counter-shifts a touch
  x -= 0.15 * a * Math.pow(up, 2.1);
  x += 0.04 * a * dn;

  if (morph) {
    const crown = clamp(morph.crown || 0, 0, 1);
    const ridge = clamp(morph.ridge || 0, 0, 1);
    if (crown > 0) {
      const rim = Math.exp(-Math.pow((ny - 0.70) / 0.26, 2));
      const kf = 1 + 0.22 * crown * rim;
      x *= kf; z *= kf;
      y += 0.045 * b * crown * rim;
      const dip = Math.exp(-Math.pow((1 - ny) / 0.16, 2));
      y -= 0.07 * b * crown * dip;
    }
    if (ridge > 0) {
      const back = Math.max(0, -nz);
      const band = Math.exp(-Math.pow((ny - 0.15) / 0.45, 2));
      const kr = 1 + 0.18 * ridge * back * back * band;
      x *= kr; z *= kr;
    }
  }
  return out.set(x, y, z);
}
