import * as THREE from 'three';
import { clamp } from './utils.js';
import { matteMat } from './clay.js';
import { buildClayProp, CLAY_PROPS } from './clayProps.js';
import {
  reconstructFromViews, viewFromAnalysis, packViews, unpackViews, DEMO_PRESETS,
  makeDemoViews, makeDemoTwoView,
} from './multiview3d.js';

/* ================================================================== v7 reconstructed photo objects
   Every object brought into the room is a real reconstructed 3D mesh (multi-view visual hull in
   multiview3d.js) — never a puffed 2D balloon. The mesh is matte-shaded with the real photo colours
   projected onto the faces that saw them. */

let OBJ_UID = 1;

/* v7.1: canvas relief → bump texture (photo brightness/edges, no UV seam wrap) */
function reliefTexture(canvas) {
  if (!canvas) return null;
  const tex = new THREE.CanvasTexture(canvas);
  tex.flipY = false;
  tex.colorSpace = THREE.NoColorSpace;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  return tex;
}

/* PBR contrast against the matte clay pet: glossy glazed ceramic / glass, semi-gloss ceramic, satin plastic */
export function objectMaterialParams(result) {
  const m = (result && result.material) || {};
  return {
    roughness: m.roughness ?? 0.42,
    metalness: m.metalness ?? 0.03,
    envIntensity: m.envIntensity ?? 1.0,
    bumpScale: m.bumpScale ?? 1.4,
  };
}

export function buildReconstructedGroup(result) {
  const p = objectMaterialParams(result);
  const mat = matteMat({
    vertexColors: true,
    roughness: p.roughness,
    metalness: p.metalness,
    envIntensity: p.envIntensity,
    bumpMap: reliefTexture(result.reliefCanvas),
    bumpScale: p.bumpScale,
  });
  mat.userData.pbr = { ...p };
  const mesh = new THREE.Mesh(result.geometry, mat);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  const g = new THREE.Group();
  g.add(mesh);
  g.userData.mesh = mesh;
  g.userData.material = mat;
  return g;
}

const METHOD_LABEL = {
  single: '1뷰 대칭 추정',
  hull2: '2뷰 실루엣 교차',
  hull3: '3축(Front·Side·Top) 실루엣 교차',
};

export function makeSpecFromResult(result, opts = {}) {
  const id = opts.id || ('scan-' + (OBJ_UID++) + '-' + Date.now());
  const r = result;
  const s = r.size || { x: 0.6, y: 0.66, z: 0.6 };
  const aspect = s.x / Math.max(0.05, s.y);
  const roundness = r.method === 'single' ? 0.5 : clamp(1 - Math.abs(aspect - 1) * 0.4, 0.3, 0.9);
  const mass = clamp(0.55 + s.x * s.y * s.z * 3.2, 0.5, 1.8);
  const elasticity = clamp(0.22 + (r.method === 'single' ? 0.16 : 0.05), 0.1, 0.7);
  const analysis = {
    fingerprint: opts.fingerprint || ('mv' + (id.replace(/[^a-z0-9]/gi, '') + '').slice(-14)),
    colors: [r.averageColor],
    aiLabel: opts.label || null,
    _template: opts.template || null,
    shape: r.method === 'single' ? 'extruded' : 'hull',
    roundness: +roundness.toFixed(2), aspect: +aspect.toFixed(2),
    softness: 0.55, elasticity: +elasticity.toFixed(2), mass: +mass.toFixed(2),
    method: r.method, methodLabel: METHOD_LABEL[r.method] || r.method,
    viewsUsed: r.viewsUsed.slice(), voxelCount: r.voxelCount, gridN: r.gridN,
    honest: r.honest, nViews: r.nViews,
    brightness: 0.55, saturation: 0.3, foodLike: false, size: opts.size ?? 0.66,
    aiCutout: !!opts.aiCutout, cutoutMode: opts.cutoutMode || null, tapSeeded: !!opts.tapSeeded,
    material: r.material || null,
    depthPreset: r.depthPreset || null,   // v8.8: single-photo clay depth choice (Flat / Normal / Plump)
    depthRatio: r.depthRatio ?? null,     // measured z/y of the built single-view toy
    viewsPacked: opts.viewsPacked || null,
  };
  return {
    id, source: opts.source || 'scan',
    analysis,
    colors: analysis.colors,
    aiLabel: analysis.aiLabel,
    template: analysis._template,
    fingerprint: analysis.fingerprint,
    method: r.method,
    methodLabel: METHOD_LABEL[r.method] || r.method,
    colliderR: r.colliderR,
    mass, elasticity,
    rollFactor: 0.28,
    upright: true,
    size: opts.size ?? 0.66,
    build: () => buildReconstructedGroup(r),
    _result: r,
  };
}

/** reconstruct from raw / canonical views and return a physics-ready spec */
export function makeSpecFromViews(views, opts = {}) {
  const result = reconstructFromViews(views, { height: opts.height ?? 0.66, res: opts.res, depthPreset: opts.depthPreset });
  if (!result) return null;
  if (opts.material && result.material) result.material = { ...result.material, ...opts.material };
  // keep the 3 small canonical view rasters with the spec so the object survives a page reload
  let packed = opts.viewsPacked || null;
  if (!packed) { try { packed = packViews(views); } catch (e) { packed = null; } }
  return makeSpecFromResult(result, { ...opts, viewsPacked: packed });
}

/** one-shot single-photo object (existing lasso / AI analysis): honest symmetric 1-view estimate */
export function makeSpecFromAnalysis(analysis, opts = {}) {
  const view = viewFromAnalysis(analysis, 'front');
  if (!view) return null;
  return makeSpecFromViews([view], {
    ...opts,
    source: 'scan',
    aiCutout: analysis.aiCutout,
    cutoutMode: analysis.cutoutMode || (analysis.aiCutout ? 'ai' : 'canvas-fallback'),
    label: analysis.aiLabel || analysis._template || null,
  });
}

/* demo preset PBR presets (glazed bottle/glass, semi-gloss mug, satin plastic box) */
const DEMO_MATERIAL = {
  bottle: { gloss: 0.92, roughness: 0.20, metalness: 0.06, envIntensity: 1.30, bumpScale: 2.2 },
  mug: { gloss: 0.74, roughness: 0.30, metalness: 0.03, envIntensity: 1.16, bumpScale: 2.0 },
  box: { gloss: 0.42, roughness: 0.44, metalness: 0.00, envIntensity: 0.96, bumpScale: 1.6 },
};

/** 1-tap demo action: the given preset's 2- or 3-view silhouette set → real visual hull */
export function makeDemoSpec(preset = 'mug', nViews = 3, opts = {}) {
  const mod = preset;
  const views = nViews === 2 ? makeDemoTwoView(mod) : makeDemoViews(mod);
  const viewsPacked = packViews(views);
  return makeSpecFromViews(views, {
    ...opts,
    source: 'demo',
    label: mod,
    template: mod,
    // v8.3 (Andrew P0 #3): a Demo toy is an analytic silhouette set — NOT a photo and NOT an AI cutout.
    // Keeping aiCutout false stops the badge from claiming "3-photo 3D · AI cutout" (app.js shows "Demo sample · N-view").
    aiCutout: false,
    cutoutMode: 'demo',
    material: DEMO_MATERIAL[mod] || null,
    viewsPacked,
  });
}

/** restore a saved reconstructed object from its packed views (async) */
export async function restoreSpecFromPacked(packed, opts = {}) {
  const views = await unpackViews(packed);
  if (!views || !views.length) return null;
  return makeSpecFromViews(views, { ...opts, viewsPacked: packed });
}

/* ================================================================== v9.0 clay library item (smooth matte-clay prop)
   `clay` = { propId, primaryColor, accentColor, scale } → a physics-ready toy spec whose group is a smooth
   matte-clay prop (built fresh per instance from clayProps.js). Saved fields (propId / colours / scale) are
   sufficient to rebuild the exact same item after a reload. */
export const CLAY_OBJ_SIZE = 0.62;

function disposeClayGroup(g) {
  if (!g) return;
  g.traverse((o) => {
    if (!o.isMesh) return;
    const ms = Array.isArray(o.material) ? o.material : [o.material];
    for (const m of ms) if (m && !m.userData?.shared) m.dispose();
  });
}

/** the room toy group for a clay item: prop centred on the body origin (−h/2 below = bottom on the floor) */
export function buildClayObjectGroup(clay = {}) {
  const propId = CLAY_PROPS[clay.propId] ? clay.propId : 'mug';
  const meta = CLAY_PROPS[propId];
  const primaryColor = clay.primaryColor || meta.defaults.primary;
  const accentColor = clay.accentColor || meta.defaults.accent;
  const sizeWorld = CLAY_OBJ_SIZE * clamp(Number(clay.scale) || 1, 0.5, 1.4);
  const outer = new THREE.Group();
  const prop = buildClayProp(propId, primaryColor, accentColor, { size: sizeWorld });
  if (!prop) return outer;
  prop.position.y = -prop.userData.size.y * 0.5;
  outer.add(prop);
  outer.userData.material = prop.userData.material;
  outer.userData.clay = { propId, primaryColor, accentColor, scale: clamp(Number(clay.scale) || 1, 0.5, 1.4), sizeWorld };
  outer.userData.tris = prop.userData.tris;
  outer.userData.parts = prop.userData.parts;
  return outer;
}

export function makeClaySpec(clay = {}, opts = {}) {
  const propId = CLAY_PROPS[clay.propId] ? clay.propId : (CLAY_PROPS[clay.recommended] ? clay.recommended : 'mug');
  const meta = CLAY_PROPS[propId];
  const primaryColor = clay.primaryColor || meta.defaults.primary;
  const accentColor = clay.accentColor || meta.defaults.accent;
  const scale = clamp(Number(clay.scale) || 1, 0.5, 1.4);
  const sizeWorld = CLAY_OBJ_SIZE * scale;
  const id = opts.id || ('clay-' + propId + '-' + (OBJ_UID++) + '-' + Date.now());
  let dims = { x: sizeWorld, y: sizeWorld, z: sizeWorld };
  let tris = 0, parts = 0;
  try {
    const probe = buildClayProp(propId, primaryColor, accentColor, { size: sizeWorld });
    if (probe) { dims = probe.userData.size; tris = probe.userData.tris; parts = probe.userData.parts; disposeClayGroup(probe); }
  } catch (e) { /* geometry probe is only for the collider size */ }
  const colliderR = clamp(0.5 * Math.max(dims.y, Math.max(dims.x, dims.z) * 0.9), 0.16, 0.34);
  const mass = clamp(0.5 + dims.x * dims.y * dims.z * 1.5, 0.5, 1.5);
  const label = opts.label || meta.name;
  const analysis = {
    fingerprint: opts.fingerprint || ('clay' + propId + String(primaryColor).replace('#', '') + String(accentColor).replace('#', '')),
    colors: [primaryColor, accentColor],
    aiLabel: label,
    _template: propId,
    propId, primaryColor, accentColor, clayScale: scale,
    shape: 'clay', roundness: 0.72, aspect: +(dims.x / Math.max(0.05, dims.y)).toFixed(2),
    softness: 0.62, elasticity: 0.30, mass: +mass.toFixed(2),
    method: 'clay', methodLabel: 'Clay library', viewsUsed: ['front'], voxelCount: 0, gridN: 0,
    honest: 'Clay prop matched from 1 photo (silhouette ratio heuristic + clay colours)',
    nViews: 1, brightness: 0.6, saturation: 0.3, foodLike: false, size: sizeWorld,
    aiCutout: false, cutoutMode: 'clay', tapSeeded: false,
    material: { roughness: 0.84, metalness: 0, envIntensity: 1.0, bumpScale: 0.032 },
    depthPreset: null, depthRatio: null, viewsPacked: null,
    clay: { propId, primaryColor, accentColor, scale },
  };
  const clayCfg = { propId, primaryColor, accentColor, scale };
  return {
    id, source: opts.source || 'clay',
    analysis, colors: analysis.colors, aiLabel: label, template: propId,
    fingerprint: analysis.fingerprint, method: 'clay', methodLabel: 'Clay library',
    colliderR, mass, elasticity: 0.30, rollFactor: 0.22, upright: true, size: sizeWorld,
    build: () => buildClayObjectGroup(clayCfg),
    _result: { size: dims, colliderR, tris, parts, material: analysis.material, clay: clayCfg },
  };
}

export { DEMO_PRESETS };
