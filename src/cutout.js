import * as THREE from 'three';
import { clamp, hashString } from './utils.js';
import { applyClay } from './clay.js';


/* ================================================================== v5 Method A — on-device AI cutout + shape-template classification
   1) AI background removal, attempted FIRST when the user crops/uploads an object:
        `@imgly/background-removal` is lazy-imported from the CDN only at that moment (never during
        page load), runs fully on-device (WASM/ONNX), costs nothing and sends nothing anywhere.
        While the model (~44 MB quint8) downloads/runs, the viewfinder shows a minimal non-text
        loading ring. On ANY failure (offline, blocked CDN, unsupported browser, timeout, crash)
        this module resolves `null` and the existing k-means/morphology canvas cutout takes over —
        zero crashes, zero server cost.
   2) templateName(analysis): classify the cutout silhouette into one of three recognizable 3D
        primitive templates from cheap scalar metrics:
          cylinder — cups/pots/cans/bottles/vases (roughly as wide as tall, soft convex sides)
          box      — books/phones/cartons/remotes (rectangular, high corner fill)
          sphere   — fruit/balls/round toys/plush (round, high circularity)
        Anything ambiguous keeps the beloved puffy-cushion inflate. */

/* ------------------------------------------------------------------ AI cutout (lazy, on-device) */
let aiState = 'idle'; // idle | loading | ready | failed
let aiRemove = null;

export function aiCutoutState() { return aiState; }

function withTimeout(promise, ms, tag) {
  let timer = null;
  const t = new Promise((_, rej) => { timer = setTimeout(() => rej(new Error(tag + ' timeout')), ms); });
  return Promise.race([promise, t]).finally(() => clearTimeout(timer));
}

async function loadAiModel() {
  if (aiState === 'ready') return true;
  if (aiState === 'failed' || aiState === 'loading') return false;
  aiState = 'loading';
  try {
    // lazy CDN import — never in the initial bundle, never at page load
    const mod = await withTimeout(import(/* @vite-ignore */ 'https://cdn.jsdelivr.net/npm/@imgly/background-removal@1.6.0/+esm'), 20000, 'module');
    const removeBackground = mod.removeBackground || (mod.default && mod.default.removeBackground);
    if (!removeBackground) throw new Error('no removeBackground export');
    aiRemove = (input) => removeBackground(input, {
      publicPath: 'https://staticimgly.com/@imgly/background-removal-data/1.6.0/dist/',
      output: { format: 'image/png', quality: 1 },
    });
    aiState = 'ready';
    return true;
  } catch (err) {
    aiState = 'failed';
    aiRemove = null;
    return false;
  }
}

/* source canvas -> AI silhouette mask canvas, or null on any failure */
async function aiMaskFromCanvas(srcCanvas, deadlineMs) {
  const ok = await loadAiModel();
  if (!ok) return null;
  try {
    const blob = await new Promise((res, rej) => {
      if (srcCanvas.toBlob) srcCanvas.toBlob((b) => (b ? res(b) : rej(new Error('toBlob null'))), 'image/png', 1);
      else rej(new Error('no toBlob'));
    });
    const out = await withTimeout(aiRemove(blob), deadlineMs || 45000, 'inference');
    const img = await withTimeout(createImageBitmap(out), 8000, 'decode');
    const w = img.width, h = img.height;
    const cv = document.createElement('canvas');
    cv.width = w; cv.height = h;
    const ctx = cv.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, 0, 0);
    const d = ctx.getImageData(0, 0, w, h).data;
    const mask = document.createElement('canvas');
    mask.width = w; mask.height = h;
    const mctx = mask.getContext('2d', { willReadFrequently: true });
    const mi = mctx.createImageData(w, h);
    let on = 0;
    for (let i = 0; i < w * h; i++) {
      const a = d[i * 4 + 3] >= 128 ? 255 : 0;
      if (a) on++;
      mi.data[i * 4] = a; mi.data[i * 4 + 1] = a; mi.data[i * 4 + 2] = a; mi.data[i * 4 + 3] = 255;
    }
    mctx.putImageData(mi, 0, 0);
    if (on < w * h * 0.02 || on > w * h * 0.985) return null; // no usable subject
    return mask;
  } catch (err) {
    aiState = 'failed'; // a crashed model stays retired for the session - silent canvas fallback
    return null;
  }
}

/* ------------------------------------------------------------------ template classification */
export function templateName(analysis) {
  if (!analysis) return 'inflate';
  const aspect = clamp(analysis.aspect ?? 1, 0.2, 5);          // w / h
  const circ = clamp(analysis.circularity ?? analysis.roundness ?? 0.4, 0, 1);
  const fill = clamp(analysis.fillRatio ?? 0.5, 0, 1);
  const elong = clamp(analysis.elongation ?? Math.max(aspect, 1 / aspect), 1, 4);
  const spikes = clamp(analysis.spikiness ?? 0, 0, 1);

  // sphere: clearly round — high circularity, generous fill, not elongated
  if (circ >= 0.72 && fill >= 0.62 && elong <= 1.28) return 'sphere';
  // box: rectangular silhouette — high fill, low circularity, near-square corners (low edge complexity)
  if (fill >= 0.74 && circ <= 0.56 && spikes <= 0.30 && elong <= 1.55) return 'box';
  // cylinder: taller than wide (or mildly wider), convex soft sides, not obviously round
  if (aspect <= 1.24 && circ <= 0.72 && fill >= 0.42 && spikes <= 0.42 && elong <= 1.6) return 'cylinder';
  return 'inflate';
}

/* ------------------------------------------------------------------ template geometry builders (all photo-textured) */
function texFromCanvas(canvas) {
  if (!canvas) return null;
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

function edgeColor(analysis, fallback = '#cccccc') {
  return (analysis && analysis.colors && analysis.colors[0]) || fallback;
}

// — cylinder: lathe pot/cup/can with the photo wrapped around the body
function buildCylinder(analysis, w, h) {
  const rTop = w * 0.5 * (0.86 + 0.10 * clamp(1 - (analysis.taperTop ?? 0), 0, 1));
  const rBot = w * 0.5 * (0.86 + 0.10 * clamp(1 - (analysis.taperBottom ?? 0), 0, 1));
  const pts = [];
  const N = 12;
  for (let i = 0; i <= N; i++) {
    const t = i / N;
    const y = -h / 2 + t * h;
    // soft outward bulge at the belly — a pot, not a plain tube
    const bulge = 1 + 0.045 * Math.sin(t * Math.PI);
    pts.push(new THREE.Vector2(Math.max(0.015, (rTop + (rBot - rTop) * t) * bulge), y));
  }
  pts.push(new THREE.Vector2(Math.max(0.015, rBot * 0.55), -h / 2 - h * 0.045));
  const geo = new THREE.LatheGeometry(pts, 48);
  geo.computeVertexNormals();
  return geo;
}

// — box: rounded/chamfered box matching the aspect
function buildBox(analysis, w, h) {
  const d = clamp(Math.min(w, h) * 0.62, 0.03, 0.4);
  const geo = new THREE.BoxGeometry(w, h, d, 2, 2, 2);
  const pos = geo.attributes.position;
  const c = Math.min(w, h, d) * 0.16; // chamfer via corner-normalised push
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    const sx = Math.sign(x) * (Math.abs(x) > w / 2 - 1e-5 ? 1 : 0);
    const sy = Math.sign(y) * (Math.abs(y) > h / 2 - 1e-5 ? 1 : 0);
    const sz = Math.sign(z) * (Math.abs(z) > d / 2 - 1e-5 ? 1 : 0);
    // pull corners in along the diagonal for a soft chamfer
    if (sx && sy && sz) {
      pos.setXYZ(i, x - sx * c * 0.5, y - sy * c * 0.5, z - sz * c * 0.5);
    }
  }
  geo.computeVertexNormals();
  return geo;
}

// — sphere: smooth ellipsoid
function buildSphere(analysis, w, h) {
  const geo = new THREE.SphereGeometry(0.5, 40, 28);
  geo.scale(w, h, Math.min(w, h) * (0.86 + 0.14 * clamp(analysis.roundness ?? 0.6, 0, 1)));
  return geo;
}

/* cropCanvas of the object → matte-textured template group (front photo blended over the dominant colour) */
function templateMesh(analysis, kind) {
  const w = Math.max(0.08, analysis.worldW ?? 0.6);
  const h = Math.max(0.08, analysis.worldH ?? 0.6);
  let geo, mainUV;
  if (kind === 'sphere') { geo = buildSphere(analysis, w, h); mainUV = 'sphere'; }
  else if (kind === 'box') { geo = buildBox(analysis, w, h); mainUV = 'box'; }
  else { geo = buildCylinder(analysis, w, h); mainUV = 'lathe'; }

  const mat = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.88, metalness: 0 });
  applyClay(mat, { roughness: 0.88, bumpScale: 0.004, createToonTwin: true });
  const photo = texFromCanvas(analysis.cropCanvas);
  const flat = edgeColor(analysis);
  const flatTex = (() => {
    const cv = document.createElement('canvas');
    cv.width = cv.height = 8;
    const ctx = cv.getContext('2d');
    ctx.fillStyle = flat;
    ctx.fillRect(0, 0, 8, 8);
    return texFromCanvas(cv);
  })();

  if (mainUV === 'lathe') {
    // photo wraps the side wall; the rim/top cap takes the object's own dominant colour
    mat.map = photo || flatTex;
    if (photo) {
      mat.color = new THREE.Color('#b9b2a6').lerp(new THREE.Color('#ffffff'), 0.35); // keep the photo readable under studio light
    }
  } else if (mainUV === 'sphere') {
    // the front photo blended into the dominant colour so round things read round, not flat
    mat.map = photo || flatTex;
    if (photo) mat.color = new THREE.Color('#cfc9bd');
  } else {
    mat.map = photo || flatTex;
    if (photo) mat.color = new THREE.Color('#c4bdae');
  }
  const mesh = new THREE.Mesh(geo, mat);
  mesh.castShadow = true;
  mesh.receiveShadow = false;
  const group = new THREE.Group();
  group.add(mesh);
  return { group, mesh, kind };
}

/* ------------------------------------------------------------------ public entry
   Returns { group, mesh, kind } where kind is 'cylinder' | 'box' | 'sphere' | 'inflate'
   ('inflate' = the classic puffy cushion, kept for ambiguous shapes). */
export function buildObjectGroupAI(analysis, opts = {}) {
  const kind = analysis._template || templateName(analysis);
  if (kind === 'inflate' || !analysis.cropCanvas) {
    const group = legacyBuild(analysis, opts);
    const mesh = group.children.find((c) => c.isMesh) || null;
    return { group, mesh, kind: 'inflate' };
  }
  const { group, mesh } = templateMesh(analysis, kind);
  if (opts.scale && opts.scale !== 1) group.scale.setScalar(opts.scale);
  return { group, mesh, kind };
}

function legacyBuild(analysis, opts = {}) {
  return buildLegacyObjectGroup(analysis, opts);
}

/* the v3 canvas builder is injected once at boot (keeps modules decoupled) */
let buildLegacyObjectGroup = () => null;
export function setLegacyBuilder(fn) { buildLegacyObjectGroup = fn; }

/* ------------------------------------------------------------------ async capture path
   Runs the instant canvas pipeline so a result ALWAYS exists, then — time-boxed, lazily, only at
   this moment — wakes the on-device AI model and re-cuts the silhouette with its matte when it
   is ready. `analyzeLasso(srcCanvas, polygon, { maskCanvas })` is the v5-aware pipeline. */
export async function analyzeWithAI(srcCanvas, polygon, analyzeLasso, hooks = {}) {
  const base = analyzeLasso(srcCanvas, polygon);
  if (!base) return null;
  base.cutoutMode = 'canvas';
  base.aiAttempted = false;
  base.aiLoaded = false;
  if (hooks.onPhase) hooks.onPhase('ai');
  try {
    const mask = await aiMaskFromCanvas(srcCanvas, 45000);
    base.aiAttempted = true;
    if (mask) {
      const better = analyzeLasso(srcCanvas, polygon, { maskCanvas: mask });
      if (better && better.aiCutout) {
        better.aiAttempted = true;
        better.aiLoaded = true;
        better.cutoutMode = 'ai';
        if (hooks.onPhase) hooks.onPhase('ai-ok');
        return better;
      }
    }
  } catch (err) {
    base.aiAttempted = true;
  }
  base.aiLoaded = false;
  if (hooks.onPhase) hooks.onPhase('canvas-fallback');
  return base;
}
