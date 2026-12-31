import * as THREE from 'three';
import { clamp, hashString } from './utils.js';
import { applyClay } from './clay.js';
import { templateName, buildObjectGroupAI } from './cutout.js';

/* ==================================================================
   Photo → chubby INFLATED 3D cushion with the real photo as UV texture (v3)
   1) the lasso-cut silhouette alpha (analysis.cropCanvas) is resampled into a fine grid
   2) a chamfer distance transform gives "how deep inside the silhouette" each cell is
   3) height profile  h(d) = Hmax * sqrt(1 - (1-t)^2)  → quarter-ellipse rim, flat top = soft cushion/balloon
   4) boundary-adjacent vertices are snapped onto the 0.5 alpha contour (gradient step) so the outline is smooth,
      front (+h) and back (-h) surfaces share the rim → one continuous, rounded, genuinely 3D volume
   5) indexed BufferGeometry + computeVertexNormals → smooth shading, real photo UV mapped on front/back
   The same builder is reused for room objects, pet attachments and structure pieces.
================================================================== */

const INFLATE_LONG = 104; // grid cells along the long side

/* sample the silhouette mask into a vertex field F (0..1) on a (NX+1)x(NY+1) grid */
function getMaskSource(analysis) {
  if (analysis.maskCanvas) return analysis.maskCanvas;
  // legacy (v2 saved) analysis: the silhouette was the alpha channel of cropCanvas
  if (analysis.cropCanvas) {
    const cv = analysis.cropCanvas;
    const t = document.createElement('canvas');
    t.width = cv.width; t.height = cv.height;
    const tc = t.getContext('2d', { willReadFrequently: true });
    tc.drawImage(cv, 0, 0);
    const img = tc.getImageData(0, 0, cv.width, cv.height);
    let transparent = 0;
    for (let i = 0; i < img.data.length; i += 4) {
      const on = img.data[i + 3] >= 128 ? 255 : 0;
      if (!on) transparent++;
      img.data[i] = on; img.data[i + 1] = on; img.data[i + 2] = on; img.data[i + 3] = 255;
    }
    if (!transparent) return null;
    tc.putImageData(img, 0, 0);
    analysis._derivedMask = t;
    return t;
  }
  return null;
}

function sampleAlphaField(maskCv, NX0, NY0, PAD) {
  const bw = maskCv.width, bh = maskCv.height;
  const ctx = maskCv.getContext('2d', { willReadFrequently: true });
  const img = ctx.getImageData(0, 0, bw, bh).data;
  const GW = NX0 + 2 * PAD + 1, GH = NY0 + 2 * PAD + 1;
  const F = new Float32Array(GW * GH);
  const rx = Math.max(1, Math.round((bw / NX0) * 0.55));
  const ry = Math.max(1, Math.round((bh / NY0) * 0.55));
  for (let gj = 0; gj < GH; gj++) {
    const jj = gj - PAD;
    if (jj < 0 || jj > NY0) continue; // padded margin stays empty
    const cy = Math.min(bh - 1, Math.max(0, Math.round((jj / NY0) * (bh - 1))));
    for (let gi = 0; gi < GW; gi++) {
      const ii = gi - PAD;
      if (ii < 0 || ii > NX0) continue;
      const cx = Math.min(bw - 1, Math.max(0, Math.round((ii / NX0) * (bw - 1))));
      let sum = 0, cnt = 0;
      for (let y = cy - ry; y <= cy + ry; y++) {
        if (y < 0 || y >= bh) continue;
        for (let x = cx - rx; x <= cx + rx; x++) {
          if (x < 0 || x >= bw) continue;
          sum += img[(y * bw + x) * 4]; // mask canvas: white = silhouette (RGB, not alpha)
          cnt++;
        }
      }
      F[gj * GW + gi] = cnt ? (sum / cnt) / 255 : 0;
    }
  }
  return F;
}

function roundedBoxInflate(worldW, worldH, halfT) {
  // fallback when a photo texture is unavailable: a smooth rounded pillow
  const geo = new THREE.SphereGeometry(0.5, 32, 24);
  geo.scale(worldW, worldH, halfT * 2);
  return geo;
}

export function buildInflateGeometry(analysis) {
  const worldW = analysis.worldW ?? analysis.grid?.worldW ?? 0.7;
  const worldH = analysis.worldH ?? analysis.grid?.worldH ?? 0.7;
  const thickness = analysis.thickness ?? clamp(Math.max(worldW, worldH) * 0.4, 0.24, 0.44);
  const Hmax0 = thickness * 0.5;
  const cv = analysis.cropCanvas;
  const maskCv = cv ? getMaskSource(analysis) : null;
  if (!cv || !maskCv || cv.width < 5 || cv.height < 5) return roundedBoxInflate(worldW, worldH, Hmax0);

  const PAD = 2; // cells of empty margin around the silhouette box (guarantees a closed rim everywhere)
  const long = Math.max(maskCv.width, maskCv.height);
  const NX0 = Math.max(6, Math.round(INFLATE_LONG * maskCv.width / long));
  const NY0 = Math.max(6, Math.round(INFLATE_LONG * maskCv.height / long));
  const GW = NX0 + 2 * PAD + 1, GH = NY0 + 2 * PAD + 1;
  const F = sampleAlphaField(maskCv, NX0, NY0, PAD);
  const idx = (i, j) => j * GW + i;
  const inside = new Uint8Array(GW * GH);
  let insideCount = 0;
  for (let v = 0; v < GW * GH; v++) if (F[v] >= 0.5) { inside[v] = 1; insideCount++; }
  if (insideCount < 4) return roundedBoxInflate(worldW, worldH, Hmax0);

  // exact Euclidean distance transform to the boundary (boundary = outside cells that touch an inside cell)
  const boundary = [];
  for (let j = 0; j < GH; j++) {
    for (let i = 0; i < GW; i++) {
      const v = idx(i, j);
      if (inside[v]) continue;
      let adj = false;
      for (let dj = -1; dj <= 1 && !adj; dj++) {
        for (let di = -1; di <= 1; di++) {
          if (!di && !dj) continue;
          const ii = i + di, jj = j + dj;
          if (ii < 0 || jj < 0 || ii >= GW || jj >= GH) continue;
          if (inside[idx(ii, jj)]) { adj = true; break; }
        }
      }
      if (adj) boundary.push(i, j);
    }
  }
  const dist = new Float32Array(GW * GH);
  let dmax = 1;
  for (let j = 0; j < GH; j++) {
    for (let i = 0; i < GW; i++) {
      const v = idx(i, j);
      if (!inside[v]) continue;
      let best = 1e9;
      for (let b = 0; b < boundary.length; b += 2) {
        const dx = i - boundary[b], dy = j - boundary[b + 1];
        const d2 = dx * dx + dy * dy;
        if (d2 < best) best = d2;
      }
      const d = Math.max(0.5, Math.sqrt(best) - 0.5);
      dist[v] = d;
      if (d > dmax) dmax = d;
    }
  }

  const cellX = worldW / NX0, cellY = worldH / NY0;
  const dRef = Math.max(1.3, dmax * 0.62);
  const Hmax = Hmax0 * clamp(0.55 + 0.45 * (dmax / 7), 0.55, 1.0);

  // height field from the distance transform (quarter-ellipse rim → flat pillow top), then lightly smoothed
  let hf = new Float32Array(GW * GH);
  for (let j = 0; j < GH; j++) {
    for (let i = 0; i < GW; i++) {
      const v = idx(i, j);
      if (!inside[v]) continue;
      const t = clamp((dist[v] - 0.35) / dRef, 0, 1);
      hf[v] = Hmax * Math.sqrt(Math.max(0, 1 - (1 - t) * (1 - t)));
    }
  }
  for (let pass = 0; pass < 3; pass++) {
    const next = new Float32Array(hf);
    for (let j = 1; j < GH - 1; j++) {
      for (let i = 1; i < GW - 1; i++) {
        const v = idx(i, j);
        if (!inside[v]) continue;
        const avgN = (hf[v - 1] + hf[v + 1] + hf[v - GW] + hf[v + GW]) * 0.25;
        next[v] = hf[v] * 0.45 + avgN * 0.55;
      }
    }
    hf = next;
  }

  // vertex presence: inside, or outside-but-adjacent to an inside vertex (the rim)
  const state = new Uint8Array(GW * GH); // 0 none, 1 inside, 2 rim
  for (let j = 0; j < GH; j++) {
    for (let i = 0; i < GW; i++) {
      const v = idx(i, j);
      if (inside[v]) { state[v] = 1; continue; }
      let adj = false;
      for (let dj = -1; dj <= 1 && !adj; dj++) {
        for (let di = -1; di <= 1; di++) {
          if (!di && !dj) continue;
          const ii = i + di, jj = j + dj;
          if (ii < 0 || jj < 0 || ii >= GW || jj >= GH) continue;
          if (inside[idx(ii, jj)]) { adj = true; break; }
        }
      }
      if (adj) state[v] = 2;
    }
  }

  const gridXY = (i, j) => [((i - PAD) / NX0 - 0.5) * worldW, (0.5 - (j - PAD) / NY0) * worldH];
  const gridUV = (i, j) => [(i - PAD) / NX0, 1 - (j - PAD) / NY0];

  // rim vertices: snap onto the 0.5 contour (gradient step), clamp the step, relax along the outline
  const rimXY = new Map();
  for (let j = 0; j < GH; j++) {
    for (let i = 0; i < GW; i++) {
      const v = idx(i, j);
      if (state[v] !== 2) continue;
      let [x, y] = gridXY(i, j);
      const [xg, yg] = [x, y];
      const i0 = Math.max(0, i - 1), i1 = Math.min(GW - 1, i + 1);
      const j0 = Math.max(0, j - 1), j1 = Math.min(GH - 1, j + 1);
      const gx = (F[idx(i1, j)] - F[idx(i0, j)]) / Math.max(1, i1 - i0);
      const gy = (F[idx(i, j1)] - F[idx(i, j0)]) / Math.max(1, j1 - j0);
      const g2 = gx * gx + gy * gy;
      if (g2 > 1e-4) {
        let s = (F[v] - 0.5) / g2;
        const len = Math.hypot(s * gx, s * gy);
        if (len > 0.55) s *= 0.55 / len;
        x -= s * gx * cellX;
        y += s * gy * cellY;
      }
      const offL = Math.hypot((x - xg) / cellX, (y - yg) / cellY);
      if (offL > 0.55) { x = xg + ((x - xg) / offL) * 0.55; y = yg + ((y - yg) / offL) * 0.55; }
      rimXY.set(v, [x, y]);
    }
  }
  for (let pass = 0; pass < 2 && rimXY.size; pass++) {
    const smoothed = new Map();
    for (const [v, p] of rimXY) {
      const i = v % GW, j = (v - i) / GW;
      let sx = 0, sy = 0, c = 0;
      for (let dj = -1; dj <= 1; dj++) {
        for (let di = -1; di <= 1; di++) {
          if (!di && !dj) continue;
          const ii = i + di, jj = j + dj;
          if (ii < 0 || jj < 0 || ii >= GW || jj >= GH) continue;
          const q = rimXY.get(idx(ii, jj));
          if (q) { sx += q[0]; sy += q[1]; c++; }
        }
      }
      smoothed.set(v, c ? [p[0] * 0.55 + (sx / c) * 0.45, p[1] * 0.55 + (sy / c) * 0.45] : p);
    }
    for (const [v] of rimXY) rimXY.set(v, smoothed.get(v));
  }

  const positions = [], uvs = [], frontI = new Int32Array(GW * GH).fill(-1), backI = new Int32Array(GW * GH).fill(-1);
  for (let j = 0; j < GH; j++) {
    for (let i = 0; i < GW; i++) {
      const v = idx(i, j);
      const st = state[v];
      if (!st) continue;
      if (st === 1) {
        const [x, y] = gridXY(i, j);
        const [uF, vF] = gridUV(i, j);
        const h = hf[v];
        const vf = positions.length / 3;
        positions.push(x, y, h);
        uvs.push(uF, vF);
        const vb = positions.length / 3;
        positions.push(x, y, -h);
        uvs.push(1 - uF, vF);
        frontI[v] = vf; backI[v] = vb;
      } else {
        // texture uv: average of the adjacent inside vertices → the rim always samples inside the silhouette
        let su = 0, sv = 0, sc = 0;
        for (let dj = -1; dj <= 1; dj++) {
          for (let di = -1; di <= 1; di++) {
            if (!di && !dj) continue;
            const ii = i + di, jj = j + dj;
            if (ii < 0 || jj < 0 || ii >= GW || jj >= GH) continue;
            if (!inside[idx(ii, jj)]) continue;
            su += (ii - PAD) / NX0; sv += 1 - (jj - PAD) / NY0; sc++;
          }
        }
        const uF = sc ? su / sc : (i - PAD) / NX0, vF = sc ? sv / sc : 1 - (j - PAD) / NY0;
        const p = rimXY.get(v);
        const vi = positions.length / 3;
        positions.push(p[0], p[1], 0);
        uvs.push(uF, vF);
        frontI[v] = vi; backI[v] = vi;
      }
    }
  }

  const indices = [];
  for (let j = 0; j < GH - 1; j++) {
    for (let i = 0; i < GW - 1; i++) {
      const A = idx(i, j), B = idx(i + 1, j), C = idx(i, j + 1), D = idx(i + 1, j + 1);
      if (!(inside[A] || inside[B] || inside[C] || inside[D])) continue;
      if (frontI[A] < 0 || frontI[B] < 0 || frontI[C] < 0 || frontI[D] < 0) continue;
      // front (+z)
      indices.push(frontI[A], frontI[C], frontI[D], frontI[A], frontI[D], frontI[B]);
      // back (−z)
      indices.push(backI[A], backI[D], backI[C], backI[A], backI[B], backI[D]);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  const vcount = positions.length / 3;
  geo.setIndex(vcount > 65535 ? new THREE.Uint32BufferAttribute(indices, 1) : new THREE.Uint16BufferAttribute(indices, 1));
  geo.computeVertexNormals();
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return geo;
}

/* ------------------------------------------------------------------ shape-template dispatch (v5 Method A)
   The cutout silhouette is classified into cylinder / box / sphere / inflate and built by the
   template builder in cutout.js; the classic puffy cushion stays the fallback for anything
   ambiguous (and for saved v2–v4 objects, whose analysis has no _template field yet). */
export function buildObjectGroup(analysis, opts = {}) {
  const kind = analysis._template || templateName(analysis);
  if (kind !== 'inflate' && analysis.cropCanvas) {
    try {
      const built = buildObjectGroupAI(analysis, { ...opts, _template: kind });
      if (built && built.group) {
        built.group.userData.__templateKind = built.kind;
        return built.group;
      }
    } catch (err) { /* fall through to the puffy cushion */ }
  }
  return buildInflateObjectGroup(analysis, opts);
}

/* the v3 puffy-cushion builder (now also the template fallback) */
export function buildInflateObjectGroup(analysis, opts = {}) {
  const group = new THREE.Group();
  const geometry = buildInflateGeometry(analysis);

  // one soft clay-like material: the real cropped photo is UV-mapped over the inflated front/back (rim samples the edge pixels)
  const mat = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.72, metalness: 0 });
  applyClay(mat, { roughness: 0.72, bumpScale: 0.004, createToonTwin: true });
  if (analysis.cropCanvas) {
    const tex = new THREE.CanvasTexture(analysis.cropCanvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    tex.needsUpdate = true;
    mat.map = tex;
    mat.needsUpdate = true;
  } else {
    mat.color.set(analysis.colors?.[0] || '#cccccc');
  }

  const mesh = new THREE.Mesh(geometry, mat);
  mesh.castShadow = true;
  mesh.receiveShadow = false; // avoids shadow-map acne on the steep inflated rim
  group.add(mesh);

  if (opts.scale && opts.scale !== 1) group.scale.setScalar(opts.scale);
  return group;
}

/* ------------------------------------------------------------------ photo -> object spec */
export function buildPhotoObject(analysis, id = 'photo', source = 'photo') {
  return {
    id,
    icon: '🖼️',
    label: '사진 물건',
    source,
    shape: analysis.shape,
    mass: analysis.mass,
    elasticity: analysis.elasticity,
    softness: analysis.softness,
    spikiness: analysis.spikiness,
    length: analysis.length,
    roundness: analysis.roundness,
    elongation: analysis.elongation,
    fillRatio: analysis.fillRatio,
    brightness: analysis.brightness,
    saturation: analysis.saturation,
    circularity: analysis.circularity,
    aspect: analysis.aspect,
    foodLike: !!analysis.foodLike,
    salience: analysis.salience ?? 0.5,
    colliderR: analysis.colliderR,
    rollFactor: analysis.shape === 'round' ? 0.55 : 0.1,
    upright: analysis.shape !== 'round',
    colors: analysis.colors,
    size: analysis.size,
    fingerprint: analysis.fingerprint,
    analysis,
    _template: analysis._template || null,
    build: () => buildObjectGroup(analysis, { scale: 1 }),
  };
}

/* ------------------------------------------------------------------ virtual objects for battle opponents
   Clean procedural silhouettes that go through the same genome/attachment pipeline
   (no random horns/spikes — opponent pets are decorated with their own virtual objects). */
function gridCells(w, h, fn) {
  const out = [];
  for (let gy = 0; gy < h; gy++) for (let gx = 0; gx < w; gx++) if (fn(gx, gy, w, h)) out.push([gx, gy]);
  return out;
}

const VIRTUAL_TEMPLATES = [
  {
    name: 'bottle', w: 6, h: 12, shape: 'long',
    cells: gridCells(6, 12, (x, y) => (y < 3 ? (x >= 2 && x <= 3) : (x >= 1 && x <= 4))),
  },
  {
    name: 'ball', w: 9, h: 9, shape: 'round',
    cells: gridCells(9, 9, (x, y, w, h) => {
      const dx = (x + 0.5) / w * 2 - 1, dy = (y + 0.5) / h * 2 - 1;
      return dx * dx + dy * dy <= 0.82;
    }),
  },
  {
    name: 'book', w: 12, h: 8, shape: 'flat',
    cells: gridCells(12, 8, () => true),
  },
  {
    name: 'leaf', w: 9, h: 11, shape: 'soft',
    cells: gridCells(9, 11, (x, y, w, h) => {
      const cx = Math.abs(x - 4.2 + (y - 5) * 0.26);
      return cx < (2.5 * Math.sin(Math.PI * (y + 1) / (h + 1)) + 0.5);
    }),
  },
  {
    name: 'cup', w: 8, h: 8, shape: 'round',
    cells: gridCells(8, 8, (x, y) => (x >= 1 && x <= 5 && y >= 1 && y <= 6) || (y >= 2 && y <= 4 && x === 7)),
  },
  {
    name: 'pencil', w: 3, h: 12, shape: 'long',
    cells: gridCells(3, 12, (x, y) => (y < 11 ? x < 2 : x === 0)),
  },
  {
    name: 'star', w: 9, h: 9, shape: 'angular',
    cells: gridCells(9, 9, (x, y) => {
      const dx = Math.abs(x - 4), dy = Math.abs(y - 4);
      return dx <= 1 || dy <= 1 || (dx + dy <= 4 && dx >= 2 && dy >= 2);
    }),
  },
  {
    name: 'pillow', w: 10, h: 7, shape: 'soft',
    cells: gridCells(10, 7, (x, y, w, h) => {
      const dx = Math.abs((x + 0.5) / w * 2 - 1), dy = Math.abs((y + 0.5) / h * 2 - 1);
      return dx * dx * dx + dy * dy * dy <= 0.95;
    }),
  },
];

function virtualAnalysis(tpl, rng, idx) {
  const gridW = tpl.w, gridH = tpl.h;
  const hue = (rng() * 1.0) % 1;
  const sat = 0.42 + rng() * 0.34;
  const lit = 0.36 + rng() * 0.2;
  const c1 = new THREE.Color().setHSL(hue, sat, lit);
  const c2 = new THREE.Color().setHSL((hue + 0.07) % 1, clamp(sat + 0.08, 0, 1), clamp(lit - 0.14, 0.2, 0.88));
  const c3 = new THREE.Color().setHSL((hue + 0.5) % 1, clamp(sat * 0.9, 0.2, 0.85), clamp(lit + 0.12, 0.3, 0.85));
  const colors = ['#' + c1.getHexString(), '#' + c2.getHexString(), '#' + c3.getHexString()];
  const cells = tpl.cells.map(([gx, gy]) => {
    const t = (gy / Math.max(1, gridH - 1)) * 0.6 + rng() * 0.25;
    const col = c1.clone().lerp(c2, clamp(t, 0, 1));
    if (rng() < 0.08) col.lerp(c3, 0.6);
    return { gx, gy, color: '#' + col.getHexString(), occupancy: 1 };
  });
  const fillRatio = clamp(cells.length / (gridW * gridH), 0.15, 1);
  const elongation = Math.max(gridW / gridH, gridH / gridW) * 0.94;
  const aspect = gridW / gridH;
  const circularity = tpl.shape === 'round' ? 0.82 : tpl.shape === 'soft' ? 0.64 : tpl.shape === 'flat' ? 0.62 : 0.46;
  const spikiness = tpl.shape === 'angular' ? 0.55 : tpl.shape === 'long' ? 0.22 : 0.1;
  const avgSat = sat * 0.9;
  const avgBright = lit * 0.85;
  const warm = hue < 0.15 || hue > 0.92;
  const size = clamp(0.52 + 0.24 * Math.sqrt(fillRatio), 0.52, 0.82);
  const worldW = size * (gridW / Math.max(gridW, gridH));
  const worldH = size * (gridH / Math.max(gridW, gridH));
  const thickness = clamp(size * 0.42, 0.24, 0.44);
  const colliderR = clamp(Math.max(worldW, worldH) * 0.42 + thickness * 0.1, 0.22, 0.5);

  // opaque bled texture (background pre-filled with the average colour) + binary silhouette mask canvas
  const avgCol = colors[0];
  const cropCanvas = document.createElement('canvas');
  const px = 14;
  cropCanvas.width = gridW * px; cropCanvas.height = gridH * px;
  const ctx = cropCanvas.getContext('2d');
  ctx.fillStyle = avgCol;
  ctx.fillRect(0, 0, cropCanvas.width, cropCanvas.height);
  for (const c of cells) {
    ctx.fillStyle = c.color;
    ctx.fillRect(c.gx * px, c.gy * px, px, px);
  }
  const maskCanvas = document.createElement('canvas');
  maskCanvas.width = gridW * px; maskCanvas.height = gridH * px;
  const mctx = maskCanvas.getContext('2d');
  mctx.fillStyle = '#000';
  mctx.fillRect(0, 0, maskCanvas.width, maskCanvas.height);
  mctx.fillStyle = '#fff';
  for (const c of cells) {
    mctx.fillRect(c.gx * px, c.gy * px, px, px);
  }

  const elasticity = clamp(tpl.shape === 'round' ? 0.68 : tpl.shape === 'soft' ? 0.45 : 0.18, 0.1, 0.9);
  const softness = clamp(tpl.shape === 'soft' ? 0.8 : tpl.shape === 'round' ? 0.55 : 0.3, 0, 1);
  const mass = clamp(0.5 + fillRatio * 0.7 + (tpl.shape === 'flat' ? 0.3 : 0), 0.35, 2.0);
  const length = clamp((elongation - 1) * 0.85, 0, 1);
  const fpSrc = [tpl.name, idx, gridW, gridH, colors.join('')].join('|');
  const fingerprint = 'v' + hashString(fpSrc).toString(36);
  const cellSize = size / Math.max(gridW, gridH, 1);

  return {
    fallback: false,
    loopFrac: 0.03,
    worldW: +worldW.toFixed(3),
    worldH: +worldH.toFixed(3),
    thickness: +thickness.toFixed(3),
    colors,
    shape: tpl.shape,
    mass: +mass.toFixed(2),
    elasticity: +elasticity.toFixed(2),
    softness: +softness.toFixed(2),
    spikiness: +spikiness.toFixed(2),
    length: +length.toFixed(2),
    roundness: +circularity.toFixed(2),
    elongation: +elongation.toFixed(2),
    fillRatio: +fillRatio.toFixed(2),
    brightness: +avgBright.toFixed(2),
    saturation: +avgSat.toFixed(2),
    circularity,
    aspect: +aspect.toFixed(3),
    foodLike: warm && avgSat > 0.3,
    warmFrac: warm ? 0.8 : 0.1,
    salience: 0.6,
    silhouettePx: { w: gridW, h: gridH, longSide: Math.max(gridW, gridH) },
    grid: { w: gridW, h: gridH, cells, cellSize, thickness, worldW: gridW * cellSize, worldH: gridH * cellSize },
    colliderR,
    size,
    cropCanvas,
    maskCanvas,
    fingerprint,
    virtualName: tpl.name,
  };
}

export function makeVirtualObjects(rng, n) {
  const used = new Set();
  const out = [];
  let guard = 0;
  while (out.length < n && guard < 30) {
    guard++;
    const ti = Math.floor(rng() * VIRTUAL_TEMPLATES.length);
    if (used.has(ti)) continue;
    used.add(ti);
    const analysis = virtualAnalysis(VIRTUAL_TEMPLATES[ti], rng, out.length);
    out.push(buildPhotoObject(analysis, 'virtual-' + VIRTUAL_TEMPLATES[ti].name + '-' + out.length, 'virtual'));
  }
  return out;
}
