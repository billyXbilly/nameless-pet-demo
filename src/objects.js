import * as THREE from 'three';
import { clamp } from './utils.js';
import { matteMat } from './clay.js';
import {
  reconstructFromViews, viewFromAnalysis, packViews, unpackViews, DEMO_PRESETS,
  makeDemoViews, makeDemoTwoView,
} from './multiview3d.js';

/* ================================================================== v7 reconstructed photo objects
   Every object brought into the room is a real reconstructed 3D mesh (multi-view visual hull in
   multiview3d.js) — never a puffed 2D balloon. The mesh is matte-shaded with the real photo colours
   projected onto the faces that saw them. */

let OBJ_UID = 1;

export function buildReconstructedGroup(result) {
  const mat = matteMat({ vertexColors: true, roughness: 0.88, envIntensity: 0.55 });
  const mesh = new THREE.Mesh(result.geometry, mat);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  const g = new THREE.Group();
  g.add(mesh);
  g.userData.mesh = mesh;
  return g;
}

const METHOD_LABEL = {
  single: '1뷰 대칭 추정',
  hull2: '2뷰 실루엣 교차',
  hull3: '3뷰 실루엣 교차',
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
    aiCutout: !!opts.aiCutout, cutoutMode: opts.cutoutMode || null,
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
  const result = reconstructFromViews(views, { height: opts.height ?? 0.66, res: opts.res });
  if (!result) return null;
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
    aiCutout: false,
    cutoutMode: 'synthetic',
    viewsPacked,
  });
}

/** restore a saved reconstructed object from its packed views (async) */
export async function restoreSpecFromPacked(packed, opts = {}) {
  const views = await unpackViews(packed);
  if (!views || !views.length) return null;
  return makeSpecFromViews(views, { ...opts, viewsPacked: packed });
}

export { DEMO_PRESETS };
