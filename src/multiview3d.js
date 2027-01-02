import * as THREE from 'three';
import { clamp } from './utils.js';

/* ================================================================== v7 multi-view Visual Hull 3D reconstruction
   "2,3장 찍기 가자" — ZERO server cost, a REAL voxel/visual-hull object mesh instead of a puffed 2D balloon.

   How it works (all on-device, plain JS):
     1. every shot is reduced to a binary silhouette (+ photo colours) by the existing lasso analysis /
        on-device AI matte (camera.js + cutout.js)
     2. each view is normalized into a shared 128×128 canonical raster with ONE common scale for all shots
        (v8.7): the longest silhouette dimension over all views = 1.0 world unit = 64 px, and every view keeps
        its own bbox aspect ratio and silhouette centre — so a wide / flat object keeps its true W:H:D
        proportions instead of every view being normalized to the same height and clipped to a 1:1:1 cube
     3. a 28³ voxel grid is intersected against the extruded silhouettes — v8.6 orthogonal 3-axis
        (Front · Side · Top, the iPhone-cutout way: shoot front, turn 90°, shoot top from above):
          front (camera at +Z) : (X, Y)     side (camera at +X) : (−Z, Y)     top (camera at +Y, looking down) : (X, −Z)
        a voxel survives only if EVERY provided view says "solid" there  → the visual hull
        (the top mask carves the X-Z footprint — e.g. an L-shaped or oval top cuts the corners the
        front+side extrusion alone would leave as a box; legacy saved 'back' views are ignored so an
        old 3-view save still rebuilds as a valid 2-view hull)
     4. with only ONE photo the depth is not scanned — we carve a symmetric "puffed" extrusion
        (half-depth from the silhouette's distance transform), and the UI badge says so explicitly
     5. the largest 6-connected voxel island is turned into a watertight quad mesh, Laplacian-smoothed,
        and vertex-coloured by projecting each photo onto the faces it actually saw

   HONEST LIMITS (also stated in the UI badge / code): the visual hull cannot see CONCAVE interiors,
   under-cuts, handle holes or the unseen bottom/back; a 2-view hull (front+side, no top) is extruded
   straight through in Z as before; each view's centring is estimated from its own silhouette bounding box,
   and the common scale assumes the shots were taken at a similar distance (a photo taken much closer or
   farther still reads larger / smaller). */

export const CANON_RES = 128;
export const CANON_PX = 64; // pixels per world unit (object height = 1)

/** pack one analysis (maskCanvas + cropCanvas from photo.js) into a raw view */
export function viewFromAnalysis(analysis, axis) {
  if (!analysis || !analysis.maskCanvas || !analysis.cropCanvas) return null;
  const mcv = analysis.maskCanvas, ccv = analysis.cropCanvas;
  const w = mcv.width, h = mcv.height;
  const mctx = mcv.getContext('2d', { willReadFrequently: true });
  const cctx = ccv.getContext('2d', { willReadFrequently: true });
  const mimg = mctx.getImageData(0, 0, w, h).data;
  const cimg = cctx.getImageData(0, 0, Math.min(w, ccv.width), Math.min(h, ccv.height)).data;
  const cw = Math.min(w, ccv.width), ch = Math.min(h, ccv.height);
  const mask = new Uint8Array(w * h);
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      mask[i] = mimg[i * 4] > 127 ? 1 : 0;
      if (x < cw && y < ch) {
        const k = (y * cw + x) * 4;
        rgba[i * 4] = cimg[k]; rgba[i * 4 + 1] = cimg[k + 1]; rgba[i * 4 + 2] = cimg[k + 2]; rgba[i * 4 + 3] = 255;
      }
    }
  }
  return { axis, w, h, mask, rgba };
}

/** foreground bounding box of a raw view in source pixels (null when the mask is empty) */
export function maskBBox(view) {
  if (!view || !view.mask) return null;
  const { w, h, mask } = view;
  let minX = w, maxX = -1, minY = h, maxY = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!mask[y * w + x]) continue;
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
    }
  }
  if (maxX < 0) return null;
  return { minX, maxX, minY, maxY, bw: maxX - minX + 1, bh: maxY - minY + 1 };
}

/** v8.7: ONE shared scale for every raw view so each photo keeps its own bbox aspect ratio.
    The longest silhouette dimension across all views maps to CANON_PX px = 1 world unit, so any view fits
    inside the [-0.5, 0.5] voxel domain (no wide-axis clipping to 1:1:1). Returns null when no raw view. */
export function sharedScaleFor(rawViews) {
  let maxExt = 0;
  for (const v of rawViews || []) {
    if (!v || v.normalized) continue;
    const bb = maskBBox(v);
    if (!bb) continue;
    if (bb.bw > maxExt) maxExt = bb.bw;
    if (bb.bh > maxExt) maxExt = bb.bh;
  }
  return maxExt > 0 ? CANON_PX / maxExt : null;
}

/** normalize a raw view into the shared canonical raster (centred on its silhouette bbox) */
export function normalizeView(view, sharedScale = null) {
  if (!view) return null;
  if (view.normalized) return view;
  const { w, h, mask, rgba } = view;
  const bbox = maskBBox(view);
  if (!bbox) return null;
  const { minX, maxX, minY, maxY, bh, bw } = bbox;
  if (bh < 8 || bw < 8) return null;
  const scale = sharedScale || (CANON_PX / bh); // canonical px per source px
  const cx = (minX + maxX + 1) / 2, cy = (minY + maxY + 1) / 2;
  const R = CANON_RES;
  const nm = new Uint8Array(R * R);
  const nrgb = new Float32Array(R * R * 3);
  for (let oy = 0; oy < R; oy++) {
    for (let ox = 0; ox < R; ox++) {
      const sx = Math.round(cx + (ox + 0.5 - R / 2) / scale - 0.5);
      const sy = Math.round(cy + (oy + 0.5 - R / 2) / scale - 0.5);
      if (sx < 0 || sy < 0 || sx >= w || sy >= h) continue;
      const i = sy * w + sx;
      if (!mask[i]) continue;
      const o = oy * R + ox;
      nm[o] = 1;
      nrgb[o * 3] = rgba[i * 4]; nrgb[o * 3 + 1] = rgba[i * 4 + 1]; nrgb[o * 3 + 2] = rgba[i * 4 + 2];
    }
  }
  // drop empty normalized views (bad mask). v8.7: with the common longest-axis scale a thin side view can
  // legitimately land on fewer canonical pixels than the old per-view height fill, so the floor is 12 px
  // (an erased / blank mask still has 0 px and is dropped).
  let cnt = 0;
  for (let i = 0; i < R * R; i++) cnt += nm[i];
  if (cnt < 12) return null;
  // v8.8 (Andrew P0): keep BOTH silhouette extents (world units, longest axis = 1). extentX drove the single-view
  // puff radius and was lost in pack/unpack (restored views fell back to extentX=1 → depth +60.8 %), so the
  // canonical raster now carries extentX + extentY through save / restore.
  return { axis: view.axis, normalized: true, mask: nm, rgb: nrgb, scale, extentX: (bw * scale) / CANON_PX, extentY: (bh * scale) / CANON_PX, aspect: bw / bh };
}

/* ================================================================== v8.8 single-photo clay depth presets
   "사진 1장 → 실루엣·대표색 클레이 부풀림 + 깊이 선택 (Flat / Normal / Plump)"
   The single-view puff is a round clay cross-section: at a silhouette point whose distance to the edge is d
   (world units, longest silhouette axis = 1), its half-depth is z(d) = sqrt(2·R·d − d²) — a circle of radius R
   centred on the silhouette edge. R is picked from the measured max inscribed radius dmax so the deepest part
   of the object reaches the selected depth-to-height ratio T:
       zmax = T · silhouetteHeight / 2      (T = 0.40 / 0.72 / 1.00)
       zmax ≤ dmax : R = zmax        else : R = (zmax² + dmax²) / (2·dmax)
   zmax is capped at 0.5 (the ±0.5 voxel domain), so Plump on a tall thin object fills the full depth ≈ 1.0×. */
export const DEPTH_PRESETS = ['flat', 'normal', 'plump'];
export const DEPTH_RATIO = { flat: 0.40, normal: 0.72, plump: 1.00 };
export function normalizeDepthPreset(name) {
  return DEPTH_PRESETS.includes(name) ? name : 'normal';
}

/** silhouette extents (world units) of a canonical view — stored on new views, rebuilt from the mask for old saves */
export function viewExtent(view) {
  if (!view) return { ex: 1, ey: 1 };
  if (typeof view.extentX === 'number' && typeof view.extentY === 'number') return { ex: view.extentX, ey: view.extentY };
  const mask = view.mask;
  if (!mask) return { ex: view.extentX ?? 1, ey: view.extentY ?? 1 };
  const R = CANON_RES;
  let minX = R, maxX = -1, minY = R, maxY = -1;
  for (let y = 0; y < R; y++) for (let x = 0; x < R; x++) {
    if (!mask[y * R + x]) continue;
    if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y;
  }
  if (maxX < 0) return { ex: view.extentX ?? 1, ey: view.extentY ?? 1 };
  return { ex: (maxX - minX + 1) / CANON_PX, ey: (maxY - minY + 1) / CANON_PX };
}

function sampleCanon(view, u, v) {
  // u right, v up (world units, height of front object = 1)
  const ox = Math.floor(CANON_RES / 2 + u * CANON_PX);
  const oy = Math.floor(CANON_RES / 2 - v * CANON_PX);
  if (ox < 0 || oy < 0 || ox >= CANON_RES || oy >= CANON_RES) return 0;
  return view.mask[oy * CANON_RES + ox];
}

function sampleColor(view, u, v) {
  const ox = Math.floor(CANON_RES / 2 + u * CANON_PX);
  const oy = Math.floor(CANON_RES / 2 - v * CANON_PX);
  if (ox < 0 || oy < 0 || ox >= CANON_RES || oy >= CANON_RES) return null;
  const o = oy * CANON_RES + ox;
  if (!view.mask[o]) return null;
  return [view.rgb[o * 3], view.rgb[o * 3 + 1], view.rgb[o * 3 + 2]];
}

/* single-view distance transform (chamfer 3-4 approximation) → world distance to the silhouette edge */
function distanceTransform(mask, R) {
  const INF = 1e9;
  const d = new Float32Array(R * R);
  for (let i = 0; i < R * R; i++) d[i] = mask[i] ? INF : 0;
  const a = 1, b = Math.SQRT2;
  for (let y = 0; y < R; y++) for (let x = 0; x < R; x++) {
    const i = y * R + x;
    if (!d[i]) continue;
    if (x > 0) d[i] = Math.min(d[i], d[i - 1] + a);
    if (y > 0) d[i] = Math.min(d[i], d[i - R] + a);
    if (x > 0 && y > 0) d[i] = Math.min(d[i], d[i - R - 1] + b);
    if (x < R - 1 && y > 0) d[i] = Math.min(d[i], d[i - R + 1] + b);
  }
  for (let y = R - 1; y >= 0; y--) for (let x = R - 1; x >= 0; x--) {
    const i = y * R + x;
    if (!d[i]) continue;
    if (x < R - 1) d[i] = Math.min(d[i], d[i + 1] + a);
    if (y < R - 1) d[i] = Math.min(d[i], d[i + R] + a);
    if (x < R - 1 && y < R - 1) d[i] = Math.min(d[i], d[i + R + 1] + b);
    if (x > 0 && y < R - 1) d[i] = Math.min(d[i], d[i + R - 1] + b);
  }
  // edge pixels are ~1px from outside (d==0 outside) → convert to world units & inset by half a pixel
  for (let i = 0; i < R * R; i++) d[i] = Math.max(0, d[i] - 0.5) / CANON_PX;
  return d;
}

const FACE_DEFS = [
  // dir, 4 corner offsets (CCW seen from outside, normal = dir)
  { d: [1, 0, 0], c: [[1, 0, 0], [1, 1, 0], [1, 1, 1], [1, 0, 1]] },
  { d: [-1, 0, 0], c: [[0, 0, 0], [0, 0, 1], [0, 1, 1], [0, 1, 0]] },
  { d: [0, 1, 0], c: [[0, 1, 0], [0, 1, 1], [1, 1, 1], [1, 1, 0]] },
  { d: [0, -1, 0], c: [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]] },
  { d: [0, 0, 1], c: [[0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]] },
  { d: [0, 0, -1], c: [[0, 0, 0], [0, 1, 0], [1, 1, 0], [1, 0, 0]] },
];

/**
 * Reconstruct a watertight matte 3D mesh from 1–3 normalized silhouette views.
 * @param {Array} rawViews  views from viewFromAnalysis() / normalizeView() / demoViews()
 * @param {object} opts     { res=28, height=0.66, smoothIters=2 }
 */
export function reconstructFromViews(rawViews, opts = {}) {
  const list = (rawViews || []).filter(Boolean);
  if (!list.length) return null;
  // v8.7 (Andrew P0): one common scale from ALL raw views' silhouette extents (longest-axis based).
  // Previously camera.js normalized every shot on its own (height → 64 px), so a W180 H120 D160 object had
  // each view clipped to the ±0.5 voxel box → 1:1:1. Pre-normalized views (demo presets, saved rasters)
  // already carry their own shared canonical scale and are used as-is (sharedScale stays null for them).
  const sharedScale = sharedScaleFor(list);
  const frontRaw = list.find((v) => v.axis === 'front') || list[0];
  const front = normalizeView(frontRaw, sharedScale);
  if (!front) return null;
  // make sure the primary view is tagged front for the mask math
  front.axis = 'front';
  // v8.6 orthogonal axes: front → side → top. Only these three carve the hull (a legacy saved 'back'
  // view from v8.5 and earlier is dropped here, so old saved objects rebuild as a 2-view hull).
  const order = { front: 0, side: 1, top: 2 };
  const seen = new Set(['front']);
  const others = list.filter((v) => v !== frontRaw && (v.axis === 'side' || v.axis === 'top') && !seen.has(v.axis))
    .map((v) => normalizeView(v, sharedScale)).filter(Boolean)
    .filter((v) => { if (seen.has(v.axis)) return false; seen.add(v.axis); return true; });
  const views = [front, ...others].sort((a, b) => (order[a.axis] ?? 9) - (order[b.axis] ?? 9));
  const hasSide = views.some((v) => v.axis === 'side');
  const hasTop = views.some((v) => v.axis === 'top');
  const nViews = (hasSide ? 1 : 0) + (hasTop ? 1 : 0) + 1;
  const method = !hasSide && !hasTop ? 'single' : (hasSide && hasTop) ? 'hull3' : 'hull2';

  const N = opts.res ?? (method === 'hull3' ? 30 : 28);
  const solid = new Uint8Array(N * N * N);
  const idx = (i, j, k) => (k * N + j) * N + i;

  let dFront = null;
  let singleR = 0.34;
  let depthUsed = null;
  if (method === 'single') {
    dFront = distanceTransform(front.mask, CANON_RES);
    const preset = normalizeDepthPreset(opts.depthPreset);
    depthUsed = preset;
    let dmax = 0;
    for (let i = 0; i < dFront.length; i++) if (dFront[i] > dmax) dmax = dFront[i];
    const ext = viewExtent(front);
    // target depth-to-height ratio → deepest half-depth in world units (silhouette height = ext.ey)
    const zmaxTarget = Math.min(0.5, Math.max(0.02, (DEPTH_RATIO[preset] * ext.ey) / 2));
    if (dmax > 1e-4) {
      singleR = zmaxTarget <= dmax ? zmaxTarget : (zmaxTarget * zmaxTarget + dmax * dmax) / (2 * dmax);
    } else {
      singleR = clamp(0.30 * ext.ex + 0.13, 0.18, 0.46);
    }
    singleR = clamp(singleR, 0.06, 4);
  }

  for (let k = 0; k < N; k++) {
    for (let j = 0; j < N; j++) {
      for (let i = 0; i < N; i++) {
        const X = (i + 0.5) / N - 0.5, Y = (j + 0.5) / N - 0.5, Z = (k + 0.5) / N - 0.5;
        if (!sampleCanon(front, X, Y)) continue;
        if (method === 'single') {
          const ox = Math.floor(CANON_RES / 2 + X * CANON_PX), oy = Math.floor(CANON_RES / 2 - Y * CANON_PX);
          const dpp = dFront[oy * CANON_RES + ox];
          if (dpp <= 0.001) continue;
          const zmax = Math.sqrt(Math.max(0, 2 * singleR * dpp - dpp * dpp));
          if (Math.abs(Z) > zmax) continue;
        } else {
          let ok = true;
          for (const v of views) {
            if (v === front) continue;
            if (v.axis === 'side' && !sampleCanon(v, -Z, Y)) { ok = false; break; }
            // top view: image right = +X, image up = −Z (front of the object at the bottom of the top photo)
            if (v.axis === 'top' && !sampleCanon(v, X, -Z)) { ok = false; break; }
          }
          if (!ok) continue;
        }
        solid[idx(i, j, k)] = 1;
      }
    }
  }

  // keep only the largest 6-connected island (drops stray speckles)
  const visited = new Uint8Array(N * N * N);
  let best = [], voxelCount = 0;
  const stack = [];
  for (let s = 0; s < N * N * N; s++) {
    if (!solid[s] || visited[s]) continue;
    const comp = [];
    stack.length = 0; stack.push(s); visited[s] = 1;
    while (stack.length) {
      const cur = stack.pop(); comp.push(cur);
      const ci = cur % N, cj = Math.floor(cur / N) % N, ck = Math.floor(cur / (N * N));
      if (ci > 0 && solid[cur - 1] && !visited[cur - 1]) { visited[cur - 1] = 1; stack.push(cur - 1); }
      if (ci < N - 1 && solid[cur + 1] && !visited[cur + 1]) { visited[cur + 1] = 1; stack.push(cur + 1); }
      if (cj > 0 && solid[cur - N] && !visited[cur - N]) { visited[cur - N] = 1; stack.push(cur - N); }
      if (cj < N - 1 && solid[cur + N] && !visited[cur + N]) { visited[cur + N] = 1; stack.push(cur + N); }
      if (ck > 0 && solid[cur - N * N] && !visited[cur - N * N]) { visited[cur - N * N] = 1; stack.push(cur - N * N); }
      if (ck < N - 1 && solid[cur + N * N] && !visited[cur + N * N]) { visited[cur + N * N] = 1; stack.push(cur + N * N); }
    }
    if (comp.length > best.length) best = comp;
  }
  if (!best.length) return null;
  for (let s = 0; s < N * N * N; s++) solid[s] = 0;
  for (const s of best) solid[s] = 1;
  voxelCount = best.length;

  // ---- surface extraction (exposed voxel faces, welded corners)
  const cornerMap = new Map();
  const pos = [];
  const tri = [];
  const corner = (ci, cj, ck) => {
    const key = (ck * (N + 1) + cj) * (N + 1) + ci;
    let id = cornerMap.get(key);
    if (id == null) {
      id = pos.length / 3;
      cornerMap.set(key, id);
      pos.push(ci / N - 0.5, cj / N - 0.5, ck / N - 0.5);
    }
    return id;
  };
  for (let k = 0; k < N; k++) for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    if (!solid[idx(i, j, k)]) continue;
    for (const f of FACE_DEFS) {
      const ni = i + f.d[0], nj = j + f.d[1], nk = k + f.d[2];
      if (ni >= 0 && nj >= 0 && nk >= 0 && ni < N && nj < N && nk < N && solid[idx(ni, nj, nk)]) continue;
      const q = f.c.map(([a, b, c]) => corner(i + a, j + b, k + c));
      tri.push(q[0], q[1], q[2], q[0], q[2], q[3]);
    }
  }
  if (!tri.length) return null;

  // ---- Laplacian smoothing (a few iterations) → soft clay-like hull
  const iters = opts.smoothIters ?? 2;
  const nV = pos.length / 3;
  const adj = Array.from({ length: nV }, () => new Set());
  for (let t = 0; t < tri.length; t += 3) {
    const a = tri[t], b = tri[t + 1], c = tri[t + 2];
    adj[a].add(b); adj[a].add(c); adj[b].add(a); adj[b].add(c); adj[c].add(a); adj[c].add(b);
  }
  const px = new Float32Array(pos);
  for (let it = 0; it < iters; it++) {
    const nx = new Float32Array(px);
    for (let v = 0; v < nV; v++) {
      const nb = adj[v];
      if (!nb.size) continue;
      let sx = 0, sy = 0, sz = 0;
      for (const u of nb) { sx += px[u * 3]; sy += px[u * 3 + 1]; sz += px[u * 3 + 2]; }
      const k = 0.55 / nb.size;
      nx[v * 3] = px[v * 3] + (sx * k - px[v * 3] * 0.55);
      nx[v * 3 + 1] = px[v * 3 + 1] + (sy * k - px[v * 3 + 1] * 0.55);
      nx[v * 3 + 2] = px[v * 3 + 2] + (sz * k - px[v * 3 + 2] * 0.55);
    }
    px.set(nx);
  }

  // ---- vertex normals
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(px, 3));
  geo.setIndex(tri);
  geo.computeVertexNormals();
  const nrm = geo.attributes.normal;

  // ---- average photo colour (fallback + matte cohesion)
  let avgR = 0, avgG = 0, avgB = 0, avgN = 0;
  for (let o = 0; o < CANON_RES * CANON_RES; o++) {
    if (!front.mask[o]) continue;
    avgR += front.rgb[o * 3]; avgG += front.rgb[o * 3 + 1]; avgB += front.rgb[o * 3 + 2]; avgN++;
  }
  if (avgN) { avgR /= avgN; avgG /= avgN; avgB /= avgN; } else { avgR = avgG = avgB = 180; }
  const avg = new THREE.Color();
  avg.setRGB(avgR / 255, avgG / 255, avgB / 255, THREE.SRGBColorSpace);

  // ---- vertex colours projected from the views that actually saw each face
  const side = views.find((v) => v.axis === 'side') || null;
  const top = views.find((v) => v.axis === 'top') || null;
  const col = new Float32Array(nV * 3);
  const c3 = new THREE.Color();
  const acc = [0, 0, 0];
  const add = (rgb, w) => { if (!rgb || w <= 0) return; acc[0] += rgb[0] * w; acc[1] += rgb[1] * w; acc[2] += rgb[2] * w; wsum += w; };
  let wsum = 0;
  for (let v = 0; v < nV; v++) {
    const X = px[v * 3], Y = px[v * 3 + 1], Z = px[v * 3 + 2];
    const nx = nrm.getX(v), ny = nrm.getY(v), nz = nrm.getZ(v);
    acc[0] = acc[1] = acc[2] = 0; wsum = 0;
    if (nz > 0.02) add(sampleColor(front, X, Y), Math.pow(nz, 1.4));
    if (side) {
      if (nx > 0.02) add(sampleColor(side, -Z, Y), Math.pow(nx, 1.4));
      else if (nx < -0.02) add(sampleColor(side, Z, Y), Math.pow(-nx, 1.4) * 0.8); // mirrored guess for the far side
    }
    if (top) {
      // the top photo colours the upward faces; the unseen bottom mirrors it (like the side's far side)
      if (ny > 0.02) add(sampleColor(top, X, -Z), Math.pow(ny, 1.4));
      else if (ny < -0.02) add(sampleColor(top, X, -Z), Math.pow(-ny, 1.4) * 0.8);
    }
    if (nz < -0.02) add(sampleColor(front, X, Y), Math.pow(-nz, 1.4) * 0.85); // colour bleed to the unseen back
    let r, g, b;
    if (wsum > 0.001) { r = acc[0] / wsum; g = acc[1] / wsum; b = acc[2] / wsum; }
    else { r = avgR; g = avgG; b = avgB; }
    // gentle matte cohesion: 20% toward the object average
    r = r * 0.8 + avgR * 0.2; g = g * 0.8 + avgG * 0.2; b = b * 0.8 + avgB * 0.2;
    c3.setRGB(clamp(r, 0, 255) / 255, clamp(g, 0, 255) / 255, clamp(b, 0, 255) / 255, THREE.SRGBColorSpace);
    col[v * 3] = c3.r; col[v * 3 + 1] = c3.g; col[v * 3 + 2] = c3.b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));

  // ---- v7.1 relief UVs (planar per dominant axis: front quadrant / side quadrant) + bump canvas + PBR gloss
  const uv = new Float32Array(nV * 2);
  for (let v = 0; v < nV; v++) {
    const X = px[v * 3], Y = px[v * 3 + 1], Z = px[v * 3 + 2];
    const nx = nrm.getX(v), nz = nrm.getZ(v);
    const useSide = !!side && Math.abs(nx) > Math.abs(nz) * 1.1 + 0.14;
    let ox, oy;
    if (useSide) {
      ox = 128 + 64 + (-Z) * CANON_PX;
      oy = 64 - Y * CANON_PX;
    } else {
      ox = 64 + X * CANON_PX;
      oy = 64 - Y * CANON_PX;
    }
    ox = useSide ? clamp(ox, 130, 254) : clamp(ox, 2, 126);
    oy = clamp(oy, 2, 126);
    uv[v * 2] = ox / 256;
    uv[v * 2 + 1] = oy / CANON_RES; // texture flipY=false → v measured from the top row
  }
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  let reliefCanvas = null;
  try { reliefCanvas = buildReliefCanvas(front, side); } catch (e) { reliefCanvas = null; }
  const gloss = estimateGloss(front, side);
  const material = {
    gloss: +gloss.toFixed(2),
    roughness: +(0.62 - 0.38 * gloss).toFixed(2),      // 0.62 satin → 0.24 glazed ceramic
    metalness: +clamp((gloss - 0.60) * 0.42, 0, 0.22).toFixed(2),
    envIntensity: +(0.82 + 0.46 * gloss).toFixed(2),
    bumpScale: 1.4,
  };

  // ---- normalize size & centre: world height = opts.height
  geo.computeBoundingBox();
  const bb = geo.boundingBox;
  const center = new THREE.Vector3(); bb.getCenter(center);
  const size = new THREE.Vector3(); bb.getSize(size);
  const targetH = opts.height ?? 0.66;
  const s = targetH / Math.max(1e-4, size.y);
  geo.translate(-center.x, -center.y, -center.z);
  geo.scale(s, s, s);
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  const outSize = size.clone().multiplyScalar(s);
  const maxDim = Math.max(outSize.x, outSize.y, outSize.z);

  return {
    geometry: geo,
    method, nViews, voxelCount, gridN: N,
    size: { x: outSize.x, y: outSize.y, z: outSize.z },
    colliderR: clamp(maxDim * 0.44, 0.18, 0.46),
    averageColor: '#' + avg.getHexString(),
    viewsUsed: views.map((v) => v.axis),
    depthPreset: depthUsed,
    depthRatio: depthUsed ? +(outSize.z / Math.max(1e-4, outSize.y)).toFixed(3) : null,
    reliefCanvas, material,
    honest: method === 'single'
      ? '1뷰 대칭 추정(깊이 스캔 아님)' : method === 'hull2'
        ? '2뷰(Front·Side) 실루엣 교차(숨은 오목면 추정 불가)' : '3축(Front·Side·Top) 실루엣 교차(숨은 오목면 추정 불가)',
  };
}

/* ================================================================== v7.1 photo relief (bump) map + material gloss estimate
   From the reels: a 2–3 view Visual Hull should not look like a smooth matte balloon — it gets a light
   bump/normal relief generated from the captured photo's own brightness and edges, so studio light
   catches tiny ridges and specks on the object surface. The relief is packed as one 256×128 canvas:
   left 128² = front-view relief, right 128² = side-view relief (or front copy when no side view). */
function buildReliefCanvas(front, side) {
  const R = CANON_RES;
  const cv = document.createElement('canvas');
  cv.width = R * 2; cv.height = R;
  const ctx = cv.getContext('2d');
  const img = ctx.createImageData(R * 2, R);
  const paint = (view, xOff) => {
    if (!view) return;
    const lum = new Float32Array(R * R);
    for (let i = 0; i < R * R; i++) {
      if (!view.mask[i]) { lum[i] = 0; continue; }
      lum[i] = (0.299 * view.rgb[i * 3] + 0.587 * view.rgb[i * 3 + 1] + 0.114 * view.rgb[i * 3 + 2]) / 255;
    }
    // one 3×3 masked blur removes photo noise while keeping the soft clay micro-relief
    const bl = new Float32Array(R * R);
    for (let y = 0; y < R; y++) for (let x = 0; x < R; x++) {
      let s = 0, n = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const xx = x + dx, yy = y + dy;
        if (xx < 0 || yy < 0 || xx >= R || yy >= R) continue;
        const i = yy * R + xx;
        if (!view.mask[i]) continue;
        s += lum[i]; n++;
      }
      bl[y * R + x] = n ? s / n : 0;
    }
    for (let y = 0; y < R; y++) for (let x = 0; x < R; x++) {
      const i = y * R + x;
      let h = 0;
      if (view.mask[i]) {
        const xm = x > 0 ? i - 1 : i, xp = x < R - 1 ? i + 1 : i;
        const ym = y > 0 ? i - R : i, yp = y < R - 1 ? i + R : i;
        // Sobel on the raw luminance → crisp micro edges; plus a high-pass grain for photo texture
        const gx = (bl[xp] - bl[xm]) * 2 + (lum[xp] - lum[xm]);
        const gy = (bl[yp] - bl[ym]) * 2 + (lum[yp] - lum[ym]);
        const edge = Math.min(1, Math.hypot(gx, gy) * 4.5);
        const grain = clamp((lum[i] - bl[i]) * 3.2, -0.35, 0.35);
        h = clamp(0.40 + bl[i] * 0.34 + edge * 0.40 + grain, 0, 1);
      }
      const v = Math.round(h * 255);
      const o = (y * R * 2 + xOff + x) * 4;
      img.data[o] = v; img.data[o + 1] = v; img.data[o + 2] = v; img.data[o + 3] = 255;
    }
  };
  paint(front, 0);
  paint(side || front, R);
  ctx.putImageData(img, 0, 0);
  return cv;
}

/* glossy / satin / matte: estimated from how much bright specular area & tonal contrast the photo has */
function estimateGloss(front, side) {
  let n = 0, sum = 0, sum2 = 0, hi = 0;
  const scan = (v) => {
    if (!v) return;
    for (let i = 0; i < CANON_RES * CANON_RES; i++) {
      if (!v.mask[i]) continue;
      const l = (0.299 * v.rgb[i * 3] + 0.587 * v.rgb[i * 3 + 1] + 0.114 * v.rgb[i * 3 + 2]) / 255;
      n++; sum += l; sum2 += l * l; if (l > 0.84) hi++;
    }
  };
  scan(front); scan(side);
  if (!n) return 0.45;
  const mean = sum / n;
  const sd = Math.sqrt(Math.max(0, sum2 / n - mean * mean));
  return clamp(0.18 + (hi / n) * 2.3 + clamp((sd - 0.09) * 1.0, 0, 0.42), 0, 1);
}

/* ================================================================== demo multi-view presets (no camera needed)
   Used by the 1-tap demo button in the scan overlay AND by headless verification: analytic silhouettes
   drawn into the canonical raster (already normalized, height = 1). */
function canonView(axis, inside, colorFn) {
  const R = CANON_RES;
  const mask = new Uint8Array(R * R);
  const rgb = new Float32Array(R * R * 3);
  for (let oy = 0; oy < R; oy++) {
    for (let ox = 0; ox < R; ox++) {
      const u = (ox + 0.5 - R / 2) / CANON_PX;
      const v = (R / 2 - (oy + 0.5)) / CANON_PX;
      const c = inside(u, v);
      if (!c) continue;
      const o = oy * R + ox;
      mask[o] = 1;
      const rgbv = colorFn(u, v, c);
      rgb[o * 3] = rgbv[0]; rgb[o * 3 + 1] = rgbv[1]; rgb[o * 3 + 2] = rgbv[2];
    }
  }
  return { axis, normalized: true, mask, rgb, scale: 1, extentX: 1, extentY: 1 };
}

const shade = (base, l) => [clamp(base[0] * l, 0, 255), clamp(base[1] * l, 0, 255), clamp(base[2] * l, 0, 255)];

export const DEMO_PRESETS = ['bottle', 'box', 'mug'];

export function makeDemoViews(preset = 'mug') {
  if (preset === 'bottle') {
    const prof = (v) => {
      const y = v + 0.5; // 0..1 bottom→top
      if (y < 0.06) return 0.28;
      if (y < 0.62) return 0.30 - 0.04 * Math.abs(y - 0.32) / 0.3;
      if (y < 0.82) return 0.30 - 0.2 * Math.pow((y - 0.62) / 0.2, 0.7);
      return 0.12;
    };
    const base = [116, 158, 214];
    const mk = (axis) => canonView(axis,
      (u, v) => (Math.abs(v) <= 0.5 && Math.abs(u) < prof(v) ? 1 : 0),
      (u, v) => {
        const lit = 0.72 + 0.38 * (0.5 - u * 0.9) + 0.14 * Math.max(0, v * 2 + 0.3);
        const band = v < -0.24 ? [236, 240, 246] : v > 0.32 ? [62, 86, 140] : base;
        return shade(band, lit);
      });
    const top = canonView('top',
      // looking straight down: u = X, v = −Z. The widest part of the bottle (r ≈ 0.30) is a circle.
      (u, v) => (Math.hypot(u, v) <= 0.30 ? 1 : 0),
      (u, v) => shade([108, 148, 206], 0.84 + 0.2 * (0.5 - v * 0.9)));
    return [mk('front'), mk('side'), top];
  }
  if (preset === 'box') {
    const hw = 0.34, hd = 0.22, hh = 0.44;
    const base = [214, 168, 110];
    const front = canonView('front',
      (u, v) => (Math.abs(u) <= hw && Math.abs(v) <= hh ? 1 : 0),
      (u, v) => shade(base, 0.74 + 0.32 * (0.5 - u * 0.8) + 0.12 * v));
    const side = canonView('side',
      (u, v) => (Math.abs(u) <= hd && Math.abs(v) <= hh ? 1 : 0),
      (u, v) => shade(base, 0.66 + 0.26 * (0.5 - u * 0.8) + 0.1 * v));
    // top view (v8.6): the box footprint in X-Z — width 2·hw, depth 2·hd (v = −Z)
    const top = canonView('top',
      (u, v) => (Math.abs(u) <= hw && Math.abs(v) <= hd ? 1 : 0),
      (u, v) => shade(base, 0.82 + 0.16 * v - 0.1 * u));
    return [front, side, top];
  }
  // ---- mug: tapered cup body + C handle on +x (front view, handle seen edge-on from the side);
  //      v8.6: the top view shows the round rim + the small stub of the handle in the X-Z footprint.
  //      The hull still cannot carve the handle's inner hole (honest visual-hull limit).
  const bodyBase = [92, 118, 166];
  const handleBase = [84, 108, 156];
  const bodyAt = (v) => 0.29 + 0.03 * v; // slight taper
  const inBody = (u, v) => Math.abs(v) <= 0.33 && Math.abs(u) <= bodyAt(v) * Math.sqrt(1 - Math.pow(Math.max(0, Math.abs(v) - 0.25) / 0.09, 2) * 0.35);
  const inHandle = (u, v) => {
    const hx = u - 0.42, hy = v - 0.02;
    const d = Math.hypot(hx * 0.9, hy);
    return hx > -0.04 && d <= 0.19 && d >= 0.095 && Math.abs(v) <= 0.28;
  };
  const front = canonView('front',
    (u, v) => (inBody(u, v) || inHandle(u, v) ? (inBody(u, v) ? 1 : 2) : 0),
    (u, v, c) => {
      if (c === 2) return shade(handleBase, 0.72 + 0.3 * (0.5 - u * 0.6));
      const rimTop = v > 0.30 ? 1.14 : 1;
      return shade(bodyBase, (0.7 + 0.34 * (0.5 - u * 0.85) + 0.14 * v) * rimTop);
    });
  const side = canonView('side',
    (u, v) => (inBody(u, v) ? 1 : 0),
    (u, v) => shade(bodyBase, 0.68 + 0.3 * (0.5 - u * 0.8) + 0.14 * v));
  // top view: widest cup rim (r ≈ 0.30) + handle stub sticking out on +X (thin in Z)
  const inBodyTop = (u, v) => Math.hypot(u, v) <= 0.30;
  const inHandleTop = (u, v) => (u > 0.18 && u <= 0.63 && Math.abs(v) <= 0.075);
  const top = canonView('top',
    (u, v) => (inBodyTop(u, v) || inHandleTop(u, v) ? (inBodyTop(u, v) ? 1 : 2) : 0),
    (u, v, c) => (c === 2 ? shade(handleBase, 0.74 + 0.18 * (0.5 - v)) : shade(bodyBase, 0.78 + 0.16 * (0.5 - v * 0.8) - 0.06 * u)));
  return [front, side, top];
}

/** 2-view demo (front + side only) for exercising the 2-shot path */
export function makeDemoTwoView(preset = 'mug') {
  const v = makeDemoViews(preset);
  return [v[0], v[1]];
}

/* ================================================================== save / restore canonical views
   A reconstructed object saved in localStorage keeps its 3 small 128×128 canonical view rasters as PNG
   data-URLs so the visual hull can be rebuilt exactly after a reload (no server, a few KB per view). */
export function packViews(views) {
  const out = [];
  // v8.7: pack with the same common scale the reconstruction used, so a restored save rebuilds the same shape
  const shared = sharedScaleFor(views);
  for (const v of views || []) {
    const nv = v.normalized ? v : normalizeView(v, shared);
    if (!nv) continue;
    const R = CANON_RES;
    const cv = document.createElement('canvas');
    cv.width = R; cv.height = R;
    const ctx = cv.getContext('2d', { willReadFrequently: true });
    const img = ctx.createImageData(R, R);
    for (let o = 0; o < R * R; o++) {
      if (!nv.mask[o]) continue;
      img.data[o * 4] = clamp(nv.rgb[o * 3], 0, 255);
      img.data[o * 4 + 1] = clamp(nv.rgb[o * 3 + 1], 0, 255);
      img.data[o * 4 + 2] = clamp(nv.rgb[o * 3 + 2], 0, 255);
      img.data[o * 4 + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
    // v8.8: keep the silhouette extents next to the raster (exact doubles) so a restored single photo rebuilds
    // the very same puff depth (previously they were dropped → extentX fell back to 1 → +60.8 % depth)
    const ext = viewExtent(nv);
    out.push({ axis: nv.axis, url: cv.toDataURL('image/png'), extentX: ext.ex, extentY: ext.ey });
  }
  return out;
}

export async function unpackViews(packed) {
  const out = [];
  for (const p of packed || []) {
    try {
      const img = await new Promise((resolve, reject) => {
        const im = new Image();
        im.onload = () => resolve(im);
        im.onerror = () => reject(new Error('view decode failed'));
        im.src = p.url;
      });
      const R = CANON_RES;
      const cv = document.createElement('canvas');
      cv.width = R; cv.height = R;
      const ctx = cv.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(img, 0, 0, R, R);
      const d = ctx.getImageData(0, 0, R, R).data;
      const mask = new Uint8Array(R * R);
      const rgb = new Float32Array(R * R * 3);
      for (let o = 0; o < R * R; o++) {
        if (d[o * 4 + 3] > 127) {
          mask[o] = 1;
          rgb[o * 3] = d[o * 4]; rgb[o * 3 + 1] = d[o * 4 + 1]; rgb[o * 3 + 2] = d[o * 4 + 2];
        }
      }
      // v8.8: restore saved extents; legacy saves (no extent fields) recompute them from the canonical mask bbox
      const view = { axis: p.axis, normalized: true, mask, rgb, scale: 1 };
      if (typeof p.extentX === 'number' && typeof p.extentY === 'number') {
        view.extentX = p.extentX; view.extentY = p.extentY;
      } else {
        const ext = viewExtent(view);
        view.extentX = ext.ex; view.extentY = ext.ey;
      }
      out.push(view);
    } catch (e) { /* skip broken view */ }
  }
  return out;
}
