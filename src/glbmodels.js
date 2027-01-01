import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

/* ================================================================== v8 — `.glb` creature models (TRELLIS.2 Turbo → web-optimised)
   Three of the four clay creatures now use real sculpted/decoded 3D models (one static clay mesh each,
   painted eyes are baked in the 1024px WebP baseColor + metallicRoughness textures):
     kind 0  blue_pebble  → /models/blue-pebble.glb   (23,304 tris · 690 KB)  yaw +90° (head was −X)
     kind 1  green_block  → /models/green-block.glb   (24,240 tris · 850 KB)  already faces +Z
     kind 3  cream_seed   → /models/cream-seed.glb    (24,484 tris · 781 KB)  already faces +Z
     kind 2  yellow_grain → no .glb (keeps the procedural matte-clay body)
   Every model is normalised once per instance: yaw → scale to the procedural height → centred in x/z on the
   body's middle → `box.min.y` sits exactly on the floor line (`-height/2` under the pivot, so world y = 0).
   Evolution attachments (cup rim / side pad / back medallion) are ray-anchored onto the real .glb surface,
   and failed loads simply fall back to the procedural body (`glbReady(idx) === false`). */

const BASE = (import.meta && import.meta.env && import.meta.env.BASE_URL) || '/';
const url = (p) => `${BASE.replace(/\/$/, '')}/${p}`;

// spec.height = height in world units of the procedural creature it replaces (keeps camera/shelter framing)
export const GLB_KINDS = {
  0: {
    id: 'blue_pebble', url: url('models/blue-pebble.glb'),
    yaw: Math.PI / 2,          // raw model: head at −X, tail at +X → turn the face to +Z
    height: 0.62,              // ≈ procedural pebble height (0.46 body + 0.07 feet); its slim whale body reads better a bit taller
    colliderR: 0.46, shadow: 1.30,
    anchors: {                 // ray directions (normalised group frame, +Z = face)
      head: [0.0, 0.95, 0.45], side: [1, 0.30, -0.18], back: [0, 0.50, -1],
    },
    emoteY: 0.20, emoteSize: 0.26, emoteZ: 0.34,
  },
  1: {
    id: 'green_block', url: url('models/green-block.glb'),
    yaw: 0, height: 1.02, colliderR: 0.42, shadow: 1.0,
    anchors: { head: [-0.62, 0.74, 0.36], side: [1, 0.2, -0.3], back: [0.0, 0.24, -1] },
    emoteY: 0.20, emoteSize: 0.30, emoteZ: 0.0,
  },
  3: {
    id: 'cream_seed', url: url('models/cream-seed.glb'),
    yaw: 0, height: 1.05, colliderR: 0.45, shadow: 0.97,
    anchors: { head: [-0.42, 0.90, 0.06], side: [-1, 0.16, -0.10], back: [0.05, 0.25, -1] },
    // the seed already wears its own bottle-cap cup on top → the evolution cup rim is scaled down to a little
    // pot that sits beside it on the left shoulder instead of covering it
    featureScale: { head: 0.62 },
    emoteY: 0.18, emoteSize: 0.30, emoteZ: 0.0,
  },
};

const entries = {};   // idx → { status:'loading'|'ready'|'error', tpl, loadMs, bytes, tris, error }
const listeners = new Set();
let preloadPromise = null;
let preloadStartedAt = 0;

export function onGlbUpdate(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
function notify(idx) {
  for (const fn of Array.from(listeners)) {
    try { fn(idx, entries[idx] || null); } catch (err) { console.warn('[glb] listener failed', err); }
  }
}

export function glbEntry(idx) { return entries[idx] || null; }
export function glbReady(idx) { const e = entries[idx]; return !!(e && e.status === 'ready'); }
export function glbStatus(idx) { const e = entries[idx]; return e ? e.status : 'idle'; }
export function glbHasModel(idx) { return Object.prototype.hasOwnProperty.call(GLB_KINDS, idx); }
export function glbLoadInfo() { return { startedAt: preloadStartedAt, entries: { ...entries } }; }

/* ---------------------------------------------------------------- template preparation */
function prepareTemplate(idx, gltf, ms) {
  const scene = gltf.scene;
  let tris = 0, meshCount = 0;
  scene.traverse((o) => {
    if (!o.isMesh) return;
    meshCount++;
    o.castShadow = true;
    o.receiveShadow = true;
    const g = o.geometry;
    if (!g.boundingBox) g.computeBoundingBox();
    if (!g.boundingSphere) g.computeBoundingSphere();
    g.userData.shared = true;      // shared across every instance → never disposed per creature
    tris += (g.index ? g.index.count : g.attributes.position.count) / 3;
  });
  const box = new THREE.Box3().setFromObject(scene);
  let bytes = 0;
  try {
    const res = performance.getEntriesByName(GLB_KINDS[idx].url);
    if (res.length && res[res.length - 1].transferSize) bytes = res[res.length - 1].transferSize;
  } catch (e) { /* ignore */ }
  return { scene, tris: Math.round(tris), meshCount, rawBox: box, bytes: bytes || null, loadMs: ms };
}

/** load all `.glb` models once (resolves when all settled OR after timeoutMs — late arrivals still notify) */
export function preloadGlbModels(timeoutMs = 7000) {
  if (preloadPromise) return preloadPromise;
  if (typeof performance !== 'undefined') preloadStartedAt = performance.now();
  const loader = new GLTFLoader();
  const jobs = Object.keys(GLB_KINDS).map((key) => {
    const idx = Number(key);
    const spec = GLB_KINDS[idx];
    entries[idx] = { status: 'loading', tris: 0, loadMs: null, bytes: null };
    const t0 = (typeof performance !== 'undefined' ? performance.now() : Date.now());
    return loader.loadAsync(spec.url).then((gltf) => {
      const ms = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0;
      const tpl = prepareTemplate(idx, gltf, ms);
      entries[idx] = { status: 'ready', tpl, tris: tpl.tris, loadMs: Math.round(ms), bytes: tpl.bytes, meshes: tpl.meshCount };
      notify(idx);
    }).catch((err) => {
      entries[idx] = { status: 'error', tris: 0, loadMs: null, bytes: null, error: String((err && err.message) || err) };
      console.warn('[glb] model load failed → procedural fallback:', spec.url, err);
      notify(idx);
    });
  });
  const all = Promise.all(jobs).then(() => true);
  const timeout = new Promise((resolve) => setTimeout(() => resolve(false), Math.max(0, timeoutMs)));
  preloadPromise = Promise.race([all, timeout]);
  return preloadPromise;
}

/* ---------------------------------------------------------------- per-instance model */
const _ray = new THREE.Raycaster();
const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _v3 = new THREE.Vector3();

/** build one normalised, material-cloned instance of a loaded `.glb` (null if not ready) */
export function createGlbModel(idx) {
  const e = entries[idx];
  if (!e || e.status !== 'ready' || !e.tpl) return null;
  const spec = GLB_KINDS[idx];
  const tpl = e.tpl;

  const wrap = new THREE.Group();
  wrap.name = `glb:${spec.id}`;
  const inst = tpl.scene.clone(true);
  const mats = [];
  inst.traverse((o) => {
    if (!o.isMesh) return;
    o.castShadow = true;
    o.receiveShadow = true;
    const m = o.material.clone();                 // per-creature material → hit flash / anger glow stay local
    m.envMapIntensity = spec.env ?? 1.7;          // studio key + RoomEnvironment (scene.environmentIntensity 0.42)
    m.userData.clonedGlb = true;
    o.material = m;
    mats.push(m);
  });
  wrap.add(inst);
  wrap.rotation.y = spec.yaw;
  wrap.updateMatrixWorld(true);

  let box = new THREE.Box3().setFromObject(wrap);
  const rawSize = box.getSize(new THREE.Vector3());
  const s = spec.height / Math.max(1e-5, rawSize.y);
  wrap.scale.setScalar(s);
  wrap.position.set(
    -(box.min.x + box.max.x) * 0.5 * s,
    -box.min.y * s - spec.height * 0.5,
    -(box.min.z + box.max.z) * 0.5 * s,
  );
  wrap.updateMatrixWorld(true);
  box = new THREE.Box3().setFromObject(wrap);
  const dims = {
    width: box.max.x - box.min.x,
    height: box.max.y - box.min.y,
    depth: box.max.z - box.min.z,
    scale: s,
    minY: box.min.y, maxY: box.max.y,
  };

  // independent probe (same geometry, same transform, never parented) for ray anchors + surface sampling
  const probe = wrap.clone(true);
  probe.updateMatrixWorld(true);

  const castDir = (dirArr) => {
    const d = _v1.set(dirArr[0], dirArr[1], dirArr[2]).normalize();
    _ray.set(_v2.copy(d).multiplyScalar(6), _v3.copy(d).negate());
    _ray.near = 0; _ray.far = 12;
    return _ray.intersectObject(probe, true);
  };

  const anchors = {};
  for (const slot of Object.keys(spec.anchors)) {
    const d = _v1.set(...spec.anchors[slot]).normalize();
    const hits = castDir(spec.anchors[slot]);
    // orientation = the direction the anchor ray came from (the “as seen from outside” normal): the raw
    // triangle normal of a thin fin / cap edge points sideways and would tip the attachment on its edge.
    if (hits.length) anchors[slot] = { pos: hits[0].point.clone(), normal: d.clone(), hit: true };
    else anchors[slot] = { pos: d.clone().multiplyScalar(Math.min(dims.width, dims.height) * 0.45), normal: d.clone(), hit: false };
  }

  const surface = (dir, out) => {
    const d = _v1.copy(dir).normalize();
    _ray.set(_v2.copy(d).multiplyScalar(6), _v3.copy(d).negate());
    _ray.near = 0; _ray.far = 12;
    const hits = _ray.intersectObject(probe, true);
    if (hits.length) return out.copy(hits[0].point);
    return out.copy(d).multiplyScalar(Math.min(dims.width, dims.height) * 0.4);
  };

  return {
    wrap, mats, material: mats[0] || null,
    dims, anchors, surface,
    height: dims.height, bodyCenterY: dims.height * 0.5,
    colliderR: spec.colliderR, shadow: spec.shadow,
    tris: e.tpl.tris, scale: s,
    baseEnvIntensity: spec.env ?? 1.7,
  };
}

/* debug helper: where does an anchor ray hit on the normalised model? (group-local coordinates) */
const _probeModels = {};
export function probeGlbPoint(idx, dirArr) {
  if (!Object.prototype.hasOwnProperty.call(_probeModels, idx)) _probeModels[idx] = createGlbModel(idx);
  const m = _probeModels[idx];
  if (!m) return null;
  const out = new THREE.Vector3();
  m.surface(new THREE.Vector3(dirArr[0], dirArr[1], dirArr[2]), out);
  return [+out.x.toFixed(3), +out.y.toFixed(3), +out.z.toFixed(3)];
}
