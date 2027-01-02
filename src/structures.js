import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { clamp, easeOutBack } from './utils.js';
import { matteMat, CLAY_TONE } from './clay.js';
import { kindIndex } from './bodies.js';

/* ================================================================== v7 sculpted clay shelters (one per body kind)
   Directly after the reference sheets (`andrew-4body.png`, `v7-clay-alt-1-blue.png`, `-2-green.png`, `-3-grain.png`):
     cream_seed   → U-shaped cradle (curved trough)
     blue_pebble  → flat gap shelter (two slabs + pillars, pebble slides into the slot)
     yellow_grain → C-shaped curved arc wall (grain curls inside the arc)
     green_block  → stepped block stairs (monolith sits on the top step against the wedge backrest)
   All in warm grey-beige matte clay (#C9C2B8) with soft bevels — no stripes, no outlines. */

const SHELTER_TONE = CLAY_TONE;         // #C9C2B8
const SHELTER_TONE_D = '#BAB3A9';       // underside / tray a touch deeper
const SHELTER_TONE_L = '#CCC5BB';       // top slab a touch lighter

function extrudeProfile(shape, depth, bevel = 0.045) {
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth,
    bevelEnabled: true,
    bevelThickness: bevel,
    bevelSize: bevel,
    bevelSegments: 4,
    curveSegments: 18,
    steps: 1,
  });
  geo.translate(0, 0, -depth / 2);
  geo.computeVertexNormals();
  return geo;
}

function rbox(w, h, d, r = 0.045) {
  const geo = new RoundedBoxGeometry(w, h, d, 4, Math.min(r, Math.min(w, h, d) * 0.45));
  geo.computeVertexNormals();
  return geo;
}

function addMesh(group, geo, mat, x, y, z, cast = true) {
  const m = new THREE.Mesh(geo, mat);
  m.position.set(x, y, z);
  m.castShadow = cast;
  m.receiveShadow = true;
  group.add(m);
  return m;
}

/* ---------------------------------------------------------------- 1) cream seed — U cradle */
function buildUCradle(group) {
  const mat = matteMat({ color: SHELTER_TONE });
  const s = new THREE.Shape();
  // outer silhouette (x right, y up) traced clockwise from bottom-left
  s.moveTo(-0.95, 0.0);
  s.lineTo(-0.95, 0.34);
  s.quadraticCurveTo(-0.95, 0.55, -0.80, 0.56);
  s.quadraticCurveTo(-0.66, 0.57, -0.60, 0.42);
  // inner trough: a soft semicircle the seed ball rests in
  s.quadraticCurveTo(-0.52, 0.20, -0.30, 0.12);
  s.quadraticCurveTo(-0.12, 0.075, 0.0, 0.075);
  s.quadraticCurveTo(0.12, 0.075, 0.30, 0.12);
  s.quadraticCurveTo(0.52, 0.20, 0.60, 0.42);
  s.quadraticCurveTo(0.66, 0.57, 0.80, 0.56);
  s.quadraticCurveTo(0.95, 0.55, 0.95, 0.34);
  s.lineTo(0.95, 0.0);
  s.closePath();
  const geo = extrudeProfile(s, 0.62, 0.048);
  addMesh(group, geo, mat, 0, 0, 0);
  // v8.6 (Mash v8.4 review): rest spot is OUTSIDE the structure on the open floor — left-front, facing the
  // camera — so the cradle/roof never covers the sleeping pet's head or its Zz. (local coords, × baseScale)
  return { rest: { x: -2.1, z: 0.5, lift: 0.0, yaw: 0.22 }, width: 2.0, depth: 0.72, height: 0.6 };
}

/* ---------------------------------------------------------------- 2) blue pebble — flat gap shelter */
function buildGapSlab(group) {
  const mat = matteMat({ color: SHELTER_TONE });
  const matD = matteMat({ color: SHELTER_TONE_D });
  const matL = matteMat({ color: SHELTER_TONE_L });
  // bottom tray
  addMesh(group, rbox(1.90, 0.12, 0.96, 0.045), matD, 0, 0.06, 0);
  // chunky left / right side walls (flush with the slab edges; form the slot mouth)
  addMesh(group, rbox(0.24, 0.48, 0.96, 0.06), mat, -0.83, 0.34, 0);
  addMesh(group, rbox(0.24, 0.48, 0.96, 0.06), mat, 0.83, 0.34, 0);
  // back wall closing the slot
  addMesh(group, rbox(1.42, 0.48, 0.16, 0.055), mat, 0, 0.34, -0.40);
  // thick rounded top slab resting on the walls (slight front overhang — the reference sandwich)
  addMesh(group, rbox(1.94, 0.185, 1.04, 0.065), matL, 0, 0.6475, 0.02);
  // v8.6: sleep BESIDE the shelter (left-front open floor), not inside the slot under the top slab
  return { rest: { x: -2.15, z: 0.5, lift: 0.0, yaw: 0.22 }, width: 1.98, depth: 1.08, height: 0.74 };
}

/* ---------------------------------------------------------------- 3) yellow grain — C-shaped arc wall */
function buildCArc(group) {
  const mat = matteMat({ color: SHELTER_TONE });
  const outer = 1.0, inner = 0.68;
  const a0 = 52, a1 = 308; // opening toward +x
  const s = new THREE.Shape();
  const r0 = a0 * Math.PI / 180, r1 = a1 * Math.PI / 180;
  s.moveTo(Math.cos(r0) * outer, Math.sin(r0) * outer);
  s.absarc(0, 0, outer, r0, r1, false);
  s.lineTo(Math.cos(r1) * inner, Math.sin(r1) * inner);
  s.absarc(0, 0, inner, r1, r0, true);
  s.closePath();
  const depth = 0.46;
  const geo = extrudeProfile(s, depth, 0.05);
  geo.rotateX(-Math.PI / 2);           // lay the C wall upright: extrude axis → +y
  geo.translate(0, depth / 2 + 0.05, 0); // sit on the floor (bevel adds 0.05 on both ends)
  addMesh(group, geo, mat, 0, 0, 0);
  // v8.6: rest just outside the C-arc wall on the left-front floor (open side, no wall over the pet)
  return { rest: { x: -2.2, z: 0.55, lift: 0.0, yaw: 0.22 }, width: 2.05, depth: 2.05, height: 0.56 };
}

/* ---------------------------------------------------------------- 4) green block — stepped block stairs */
function buildStairs(group) {
  const mat = matteMat({ color: SHELTER_TONE });
  const s = new THREE.Shape();
  s.moveTo(-1.06, 0.0);
  s.lineTo(-1.06, 1.0);
  s.quadraticCurveTo(-1.06, 1.08, -0.96, 1.08);
  s.lineTo(-0.64, 1.08);
  // sloped wedge backrest dropping toward the step
  s.quadraticCurveTo(-0.56, 1.02, -0.54, 0.86);
  s.lineTo(-0.44, 0.52);
  s.quadraticCurveTo(-0.42, 0.46, -0.34, 0.46);
  s.lineTo(0.18, 0.46);
  s.quadraticCurveTo(0.24, 0.46, 0.24, 0.40);
  s.lineTo(0.24, 0.28);
  s.quadraticCurveTo(0.24, 0.22, 0.30, 0.22);
  s.lineTo(1.02, 0.22);
  s.quadraticCurveTo(1.08, 0.22, 1.08, 0.16);
  s.lineTo(1.08, 0.0);
  s.closePath();
  const geo = extrudeProfile(s, 0.86, 0.045);
  addMesh(group, geo, mat, 0, 0, 0);
  // v8.6: rest on the floor beside the stairs (left-front), clear of the tall back wall at −x
  return { rest: { x: -2.25, z: 0.55, lift: 0.0, yaw: 0.22 }, width: 2.14, depth: 0.95, height: 1.12 };
}

const BUILDERS = {
  cream_seed: buildUCradle,
  blue_pebble: buildGapSlab,
  yellow_grain: buildCArc,
  green_block: buildStairs,
};

/** build the shelter for a kit — returns { group, type, rest, update(dt), dispose() }
 *  v8.3: `opts.scale` (default 1) — portrait phones draw the shelter a bit smaller (0.86) so the buddy can sit
 *  closer to the lens and read bigger without anything leaving the frame.
 *  v8.6 (Mash v8.4 review): the shelter was still ~1.7–2× the pet's width and its roof covered the pet when it
 *  slept inside — the app now draws it smaller (shelterScale: 0.68 desktop · 0.62 portrait) and every rest
 *  spot above sits on the open floor beside it. */
export function buildShelter(kind, opts = {}) {
  const idx = kindIndex(kind);
  const ids = ['blue_pebble', 'green_block', 'yellow_grain', 'cream_seed']; // matches CLAY_KINDS order
  const type = ids[idx];
  const group = new THREE.Group();
  const data = BUILDERS[type](group);
  const base = opts.scale ?? 1;
  let popT = 0;
  let done = false;
  group.scale.setScalar(base);
  return {
    group, type,
    rest: data.rest,
    width: data.width, depth: data.depth, height: data.height,
    popIn: false,
    baseScale: base,
    setScale(s) { this.baseScale = s; if (!this.popIn) group.scale.setScalar(s); },
    update(dt) {
      if (this.popIn && popT < 1) {
        popT = Math.min(1, popT + dt / 0.34);
        const s = (0.86 + 0.14 * easeOutBack(popT)) * this.baseScale;
        group.scale.setScalar(s);
        if (popT >= 1) { this.popIn = false; group.scale.setScalar(this.baseScale); }
      }
      void done;
    },
    dispose() {
      group.traverse((o) => {
        if (o.isMesh) {
          if (o.geometry) o.geometry.dispose();
          if (o.material) (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => m.dispose());
        }
      });
      if (group.parent) group.parent.remove(group);
    },
  };
}

export { clamp };
