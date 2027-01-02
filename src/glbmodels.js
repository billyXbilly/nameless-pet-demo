import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { clamp } from './utils.js';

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
/* v8.1 soft-body: local-space axes of each raw model (fwd = toward the face, side = creature's right) */
const SOFT_AXES = {
  0: { fwd: [-1, 0, 0], side: [0, 0, 1] },   // pebble raw head is −X (wrap yaw +90°)
  1: { fwd: [0, 0, 1], side: [1, 0, 0] },
  3: { fwd: [0, 0, 1], side: [1, 0, 0] },
};

export const GLB_KINDS = {
  0: {
    id: 'blue_pebble', url: url('models/blue-pebble.glb'),
    yaw: Math.PI / 2,          // raw model: head at −X, tail at +X → turn the face to +Z
    height: 0.62,              // ≈ procedural pebble height (0.46 body + 0.07 feet); its slim whale body reads better a bit taller
    colliderR: 0.46, shadow: 1.30, softAmp: 1.0, env: 1.15,
    anchors: {                 // ray directions (normalised group frame, +Z = face)
      head: [0.0, 0.95, 0.45], side: [1, 0.30, -0.18], back: [0, 0.50, -1],
    },
    emoteY: 0.20, emoteSize: 0.26, emoteZ: 0.34,
    blush: [0.33, -0.17],   // v8.5 happy cheek pads (group-local world position on the painted face)
  },
  1: {
    id: 'green_block', url: url('models/green-block.glb'),
    yaw: 0, height: 1.02, colliderR: 0.42, shadow: 1.0, softAmp: 1.0, env: 1.15,
    anchors: { head: [-0.62, 0.74, 0.36], side: [1, 0.2, -0.3], back: [0.0, 0.24, -1] },
    emoteY: 0.20, emoteSize: 0.30, emoteZ: 0.0,
    blush: [0.235, 0.065],
  },
  3: {
    id: 'cream_seed', url: url('models/cream-seed.glb'),
    yaw: 0, height: 1.05, colliderR: 0.45, shadow: 0.97, softAmp: 1.0, env: 1.15,
    anchors: { head: [-0.42, 0.90, 0.06], side: [-1, 0.16, -0.10], back: [0.05, 0.25, -1] },
    // the seed already wears its own bottle-cap cup on top → the evolution cup rim is scaled down to a little
    // pot that sits beside it on the left shoulder instead of covering it
    featureScale: { head: 0.62 },
    emoteY: 0.18, emoteSize: 0.30, emoteZ: 0.0,
    blush: [0.165, 0.02],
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

/* ---------------------------------------------------------------- v8.1 soft-body vertex layer
   The `.glb` body is one rigid mesh, so the clay softness is drawn in the vertex shader: vertices bend more
   the higher they sit (base pinned on the floor), the upper body puffs out when the rig squashes, and a
   travelling ripple runs up the body while it hops / shakes. Driven per creature by `SoftBody`. */
const SOFT_VERT_PARS = `
attribute float aSoft;
uniform vec3 uSoftFwd;
uniform vec3 uSoftSide;
uniform vec3 uSoftBend;   // x: fwd/side bend (raw model units) · z: upper-body puff
uniform float uSoftTime;
uniform float uSoftPhase;
uniform float uSoftWave;
`;
const SOFT_VERT_BODY = `
  {
    float st = clamp(aSoft, 0.0, 1.0);
    float wBend = pow(st, 1.55);
    float wTop = smoothstep(0.22, 1.0, st);
    transformed += uSoftFwd * (uSoftBend.x * wBend);
    transformed += uSoftSide * (uSoftBend.y * wBend);
    transformed.xz *= 1.0 + uSoftBend.z * wTop;
    float ph = st * 3.35 - uSoftTime * 3.1 + uSoftPhase;
    float wav = uSoftWave * pow(st, 1.25);
    transformed += uSoftSide * (sin(ph) * wav);
    transformed += uSoftFwd * (sin(ph * 0.83 + 1.1) * wav * 0.55);
  }
`;

const _softMatTag = () => 'glb-soft-v1';

/** per-creature soft-body drive (springy upper-body lag + clay ripple + squash puff) */
class SoftBody {
  constructor(idx, phase = 0) {
    const spec = GLB_KINDS[idx];
    const ax = SOFT_AXES[idx] || { fwd: [0, 0, 1], side: [1, 0, 0] };
    this.amp = spec.softAmp ?? 1;
    this.uniforms = {
      uSoftFwd: { value: new THREE.Vector3(...ax.fwd).normalize() },
      uSoftSide: { value: new THREE.Vector3(...ax.side).normalize() },
      uSoftBend: { value: new THREE.Vector3(0, 0, 0) },
      uSoftTime: { value: phase * 4.1 },
      uSoftPhase: { value: phase * 2.7 },
      uSoftWave: { value: 0.006 },
    };
    this.fwd = 0; this.fwdV = 0;
    this.side = 0; this.sideV = 0;
    this.puff = 0;
    this.wave = 0.006;
    this.t = phase * 1.7;
    this.energy = 0;         // 0 calm → 1 hype (happy jump / battle rage)
    this._n = Math.random() * 10;
  }

  /** dt seconds; ax/az = creature-local acceleration (m/s²); squash = rig squash (−crouch … +stretch) */
  step(dt, { ax = 0, az = 0, squash = 0, energy = 0, angry = 0, happy = 0, breathe = 0 } = {}) {
    const amp = this.amp;
    this.t += dt;
    const hype = Math.max(energy, angry, happy);
    // upper body lags behind the accelerating body (opposite to accel)
    let tgtF = clamp(-az * 0.0065, -0.10, 0.10) * amp;
    let tgtS = clamp(-ax * 0.0065, -0.10, 0.10) * amp;
    if (angry > 0) {
      // rage: hard shaking of the upper clay (fast + uneven)
      tgtF += Math.sin(this.t * 38 + this._n) * 0.035 * angry * amp;
      tgtS += Math.sin(this.t * 31 + this._n * 1.7) * 0.05 * angry * amp;
    }
    if (happy > 0) {
      // joy: big bouncy left-right sway of the top
      tgtS += Math.sin(this.t * 9.2) * 0.075 * happy * amp;
      tgtF += Math.sin(this.t * 6.1 + 0.6) * 0.035 * happy * amp;
    }
    // spring towards target (soft clay: low k, moderate damping → wobble after the body stops)
    const k = 78 + 70 * hype, c = 8.5 + 2.5 * hype;
    const sub = 2, h = dt / sub;
    for (let i = 0; i < sub; i++) {
      this.fwdV += (-k * (this.fwd - tgtF) - c * this.fwdV) * h;
      this.sideV += (-k * (this.side - tgtS) - c * this.sideV) * h;
      this.fwd += this.fwdV * h; this.side += this.sideV * h;
    }
    this.fwd = clamp(this.fwd, -0.22, 0.22); this.side = clamp(this.side, -0.22, 0.22);
    // puff: crouch (negative squash) bulges the upper body sideways; stretch narrows it a touch
    const puffTgt = clamp(-squash * 0.55, -0.06, 0.16) * amp;
    this.puff += (puffTgt - this.puff) * (1 - Math.exp(-16 * dt));
    // ripple amplitude: calm = tiny breathing shimmer only; hype = lively clay jiggle
    const waveTgt = (0.0045 + 0.010 * Math.abs(squash) + 0.030 * hype + 0.0025 * Math.sin(breathe)) * amp;
    this.wave += (waveTgt - this.wave) * (1 - Math.exp(-10 * dt));
    const u = this.uniforms;
    u.uSoftBend.value.set(this.fwd, this.side, this.puff);
    u.uSoftWave.value = this.wave;
    u.uSoftTime.value = this.t;
  }
}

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
    // v8.1: normalised height (0 = base, 1 = top) for the soft-body vertex shader
    if (!g.attributes.aSoft && g.attributes.position) {
      const bb = g.boundingBox;
      const posA = g.attributes.position;
      const arr = new Float32Array(posA.count);
      const y0 = bb.min.y, y1 = bb.max.y, inv = 1 / Math.max(1e-5, y1 - y0);
      for (let i = 0; i < posA.count; i++) arr[i] = (posA.getY(i) - y0) * inv;
      g.setAttribute('aSoft', new THREE.BufferAttribute(arr, 1));
    }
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
  const soft = new SoftBody(idx, Math.random());
  inst.traverse((o) => {
    if (!o.isMesh) return;
    o.castShadow = true;
    o.receiveShadow = true;
    const m = o.material.clone();                 // per-creature material → hit flash / anger glow stay local
    // v8.1 matte-clay material fix (the raw TRELLIS export read dark/muddy in three.js):
    //   · baseColor must be sampled as sRGB (else the pastel clay is gamma-crushed)
    //   · clay is a dielectric: no metalness (the baked metal channel was up to 0.9 → grey metal look)
    //   · roughness comes from the rebuilt matte map (≈0.90); no wet highlights on clay
    if (m.map) m.map.colorSpace = THREE.SRGBColorSpace;
    if (m.emissiveMap) m.emissiveMap.colorSpace = THREE.SRGBColorSpace;
    m.metalness = 0;
    m.metalnessMap = null;
    m.roughness = 1.0;                            // × roughnessMap (G) = 0.90 matte
    m.envMapIntensity = spec.env ?? 1.15;         // studio key + RoomEnvironment
    m.flatShading = false;
    m.userData.clonedGlb = true;
    // v8.1 soft-body vertex shader (per-creature uniforms)
    m.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, soft.uniforms);
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\n' + SOFT_VERT_PARS)
        .replace('#include <begin_vertex>', '#include <begin_vertex>\n' + SOFT_VERT_BODY);
    };
    m.customProgramCacheKey = _softMatTag;
    m.needsUpdate = true;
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
    wrap, mats, material: mats[0] || null, soft,
    dims, anchors, surface,
    height: dims.height, bodyCenterY: dims.height * 0.5,
    colliderR: spec.colliderR, shadow: spec.shadow,
    tris: e.tpl.tris, scale: s,
    baseEnvIntensity: spec.env ?? 1.15,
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
