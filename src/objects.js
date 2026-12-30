import * as THREE from 'three';
import { clamp, darkenHex, rgbToHex, hashString } from './utils.js';

/* ==================================================================
   Photo → high-resolution silhouette extrusion with real-photo UV mapping
   1) trace the silhouette contour from the cropped alpha canvas (marching-edge + simplify + Chaikin smoothing)
   2) THREE.Shape + ExtrudeGeometry (chunky, slight bevel)
   3) front/back faces UV-mapped 0..1 to the actual cropped photo (CanvasTexture), sides in the object's dominant colour
   The same builder is reused for room objects, pet attachments and structure pieces.
================================================================== */

function gridFromCanvas(canvas, MAXG = 132) {
  const W = canvas.width, H = canvas.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const data = ctx.getImageData(0, 0, W, H).data;
  const gw = Math.max(8, Math.round(MAXG * W / Math.max(W, H)));
  const gh = Math.max(8, Math.round(MAXG * H / Math.max(W, H)));
  const occ = new Uint8Array(gw * gh);
  for (let gy = 0; gy < gh; gy++) {
    const y0 = Math.floor(gy * H / gh), y1 = Math.max(y0 + 1, Math.floor((gy + 1) * H / gh));
    for (let gx = 0; gx < gw; gx++) {
      const x0 = Math.floor(gx * W / gw), x1 = Math.max(x0 + 1, Math.floor((gx + 1) * W / gw));
      let cnt = 0, tot = 0;
      for (let y = y0; y < y1 && y < H; y++) for (let x = x0; x < x1 && x < W; x++) {
        tot++;
        if (data[(y * W + x) * 4 + 3] > 128) cnt++;
      }
      if (tot && cnt / tot >= 0.46) occ[gy * gw + gx] = 1;
    }
  }
  return { occ, gw, gh };
}

function traceLoops(occ, gw, gh) {
  const edges = new Map();
  const addEdge = (x0, y0, x1, y1) => {
    const k = x0 + ',' + y0;
    let a = edges.get(k);
    if (!a) { a = []; edges.set(k, a); }
    a.push([x1, y1]);
  };
  for (let y = 0; y < gh; y++) {
    for (let x = 0; x < gw; x++) {
      if (!occ[y * gw + x]) continue;
      if (y === 0 || !occ[(y - 1) * gw + x]) addEdge(x, y, x + 1, y);
      if (x === gw - 1 || !occ[y * gw + x + 1]) addEdge(x + 1, y, x + 1, y + 1);
      if (y === gh - 1 || !occ[(y + 1) * gw + x]) addEdge(x + 1, y + 1, x, y + 1);
      if (x === 0 || !occ[y * gw + x - 1]) addEdge(x, y + 1, x, y);
    }
  }
  let remaining = 0;
  for (const a of edges.values()) remaining += a.length;
  const loops = [];
  let guard = 0;
  while (remaining > 0 && guard++ < 4000) {
    let startKey = null, startEnd = null;
    for (const [k, a] of edges) {
      if (a.length) { startKey = k; startEnd = a.pop(); remaining--; break; }
    }
    if (startKey == null) break;
    const [sx, sy] = startKey.split(',').map(Number);
    const loop = [[sx, sy], startEnd];
    let cx = startEnd[0], cy = startEnd[1];
    let closed = false;
    while (true) {
      const a = edges.get(cx + ',' + cy);
      if (!a || !a.length) break;
      const pick = a.pop(); remaining--;
      if (pick[0] === sx && pick[1] === sy) { closed = true; break; }
      loop.push(pick);
      cx = pick[0]; cy = pick[1];
      if (loop.length > 30000) break;
    }
    if (closed && loop.length >= 6) loops.push(loop);
  }
  return loops;
}

function loopSignedArea(loop) {
  let s = 0;
  for (let i = 0; i < loop.length; i++) {
    const [x0, y0] = loop[i], [x1, y1] = loop[(i + 1) % loop.length];
    s += x0 * y1 - x1 * y0;
  }
  return s / 2;
}

function removeCollinear(loop) {
  const out = [];
  const n = loop.length;
  for (let i = 0; i < n; i++) {
    const p = loop[(i - 1 + n) % n], c = loop[i], q = loop[(i + 1) % n];
    const cross = (c[0] - p[0]) * (q[1] - p[1]) - (c[1] - p[1]) * (q[0] - p[0]);
    if (cross !== 0) out.push(c);
  }
  return out;
}

function rdp(points, eps) {
  if (points.length < 3) return points;
  const [ax, ay] = points[0], [bx, by] = points[points.length - 1];
  let maxD = -1, idx = 0;
  const dx = bx - ax, dy = by - ay;
  const len = Math.hypot(dx, dy) || 1e-9;
  for (let i = 1; i < points.length - 1; i++) {
    const d = Math.abs((points[i][0] - ax) * dy - (points[i][1] - ay) * dx) / len;
    if (d > maxD) { maxD = d; idx = i; }
  }
  if (maxD > eps) {
    const left = rdp(points.slice(0, idx + 1), eps);
    const right = rdp(points.slice(idx), eps);
    return left.slice(0, -1).concat(right);
  }
  return [points[0], points[points.length - 1]];
}

function simplifyClosed(loop, eps) {
  const n = loop.length;
  let far = 0, fd = -1;
  for (let i = 1; i < n; i++) {
    const d = Math.hypot(loop[i][0] - loop[0][0], loop[i][1] - loop[0][1]);
    if (d > fd) { fd = d; far = i; }
  }
  const a = rdp(loop.slice(0, far + 1), eps);
  const b = rdp(loop.slice(far).concat([loop[0]]), eps);
  return a.slice(0, -1).concat(b.slice(0, -1));
}

function chaikinClosed(loop, iters = 2) {
  let pts = loop;
  for (let k = 0; k < iters; k++) {
    const out = [];
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i], q = pts[(i + 1) % pts.length];
      out.push([p[0] * 0.75 + q[0] * 0.25, p[1] * 0.75 + q[1] * 0.25]);
      out.push([p[0] * 0.25 + q[0] * 0.75, p[1] * 0.25 + q[1] * 0.75]);
    }
    pts = out;
  }
  return pts;
}

function roundedRectShape(w, h, r) {
  const s = new THREE.Shape();
  const x = -w / 2, y = -h / 2;
  r = Math.min(r, w / 2, h / 2);
  s.moveTo(x + r, y);
  s.lineTo(x + w - r, y); s.quadraticCurveTo(x + w, y, x + w, y + r);
  s.lineTo(x + w, y + h - r); s.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  s.lineTo(x + r, y + h); s.quadraticCurveTo(x, y + h, x, y + h - r);
  s.lineTo(x, y + r); s.quadraticCurveTo(x, y, x + r, y);
  return s;
}

function buildShapes(analysis) {
  const worldW = analysis.worldW, worldH = analysis.worldH;
  if (analysis._shapeCache && analysis._shapeCache.worldW === worldW && analysis._shapeCache.worldH === worldH
    && analysis._shapeCache.canvas === analysis.cropCanvas) {
    return analysis._shapeCache.shapes;
  }
  let shapes = null;
  if (analysis.cropCanvas) {
    try {
      const { occ, gw, gh } = gridFromCanvas(analysis.cropCanvas);
      const loops = traceLoops(occ, gw, gh);
      const outer = [], holes = [];
      for (const lp of loops) {
        const area = loopSignedArea(lp);
        if (area > 0) outer.push({ pts: lp, area });
        else if (area < 0) holes.push({ pts: lp, area: Math.abs(area) });
      }
      outer.sort((a, b) => b.area - a.area);
      if (outer.length) {
        const toWorld = (pts) => pts.map(([gx, gy]) => [
          (gx / gw - 0.5) * worldW,
          (0.5 - gy / gh) * worldH,
        ]);
        const smooth = (pts, area) => {
          let p = removeCollinear(pts);
          p = simplifyClosed(p, 0.75);
          if (p.length < 4) p = pts;
          p = chaikinClosed(p, 2);
          return toWorld(p);
        };
        const mainArea = outer[0].area;
        const mainW = smooth(outer[0].pts, mainArea);
        const main = new THREE.Shape(mainW.map(([x, y]) => new THREE.Vector2(x, y)));
        for (const h of holes) {
          if (h.area < mainArea * 0.012) continue;
          const hw = smooth(h.pts, h.area);
          if (hw.length < 4) continue;
          const path = new THREE.Path(hw.map(([x, y]) => new THREE.Vector2(x, y)));
          main.holes.push(path);
        }
        shapes = [main];
        for (let i = 1; i < outer.length; i++) {
          if (outer[i].area < mainArea * 0.05) continue;
          const ow = smooth(outer[i].pts, outer[i].area);
          if (ow.length < 4) continue;
          shapes.push(new THREE.Shape(ow.map(([x, y]) => new THREE.Vector2(x, y))));
        }
      }
    } catch (e) { shapes = null; }
  }
  if (!shapes) shapes = [roundedRectShape(worldW * 0.98, worldH * 0.98, Math.min(worldW, worldH) * 0.12)];
  analysis._shapeCache = { worldW, worldH, canvas: analysis.cropCanvas, shapes };
  return shapes;
}

function makeUVGenerator(worldW, worldH) {
  const uv = (i, vertices) => new THREE.Vector2(
    vertices[i * 3] / worldW + 0.5,
    vertices[i * 3 + 1] / worldH + 0.5
  );
  return {
    generateTopUV(geometry, vertices, indexA, indexB, indexC) {
      return [uv(indexA, vertices), uv(indexB, vertices), uv(indexC, vertices)];
    },
    generateSideWallUV(geometry, vertices, indexA, indexB, indexC, indexD) {
      const z = new THREE.Vector2(0.5, 0.5);
      return [z, z, z, z];
    },
  };
}

export function buildObjectGroup(analysis, opts = {}) {
  const worldW = analysis.worldW ?? analysis.grid?.worldW ?? 0.7;
  const worldH = analysis.worldH ?? analysis.grid?.worldH ?? 0.7;
  const thickness = analysis.thickness ?? clamp(Math.max(worldW, worldH) * 0.2, 0.1, 0.2);
  const group = new THREE.Group();

  const shapes = buildShapes(analysis);
  const bevelT = clamp(thickness * 0.16, 0.008, 0.026);
  const geometry = new THREE.ExtrudeGeometry(shapes, {
    depth: thickness,
    steps: 1,
    bevelEnabled: true,
    bevelThickness: bevelT,
    bevelSize: bevelT * 0.9,
    bevelSegments: 2,
    curveSegments: 8,
    UVGenerator: makeUVGenerator(worldW, worldH),
  });
  geometry.computeBoundingBox();
  const zc = (geometry.boundingBox.min.z + geometry.boundingBox.max.z) / 2;
  geometry.translate(0, 0, -zc);
  geometry.computeVertexNormals();

  // front/back caps: the real cropped photo as texture (UV 0..1 over the silhouette box)
  const faceMat = new THREE.MeshStandardMaterial({
    color: '#ffffff', roughness: 0.78, metalness: 0,
  });
  if (analysis.cropCanvas) {
    const tex = new THREE.CanvasTexture(analysis.cropCanvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    tex.needsUpdate = true;
    faceMat.map = tex;
    faceMat.alphaTest = 0.35;
    faceMat.needsUpdate = true;
  } else {
    faceMat.color.set(analysis.colors?.[0] || '#cccccc');
  }
  // side walls: single matte colour from the object's dominant colour
  const sideColor = darkenHex(analysis.colors?.[0] || '#c9bca7', 0.08);
  const sideMat = new THREE.MeshStandardMaterial({
    color: sideColor, roughness: 0.88, metalness: 0, flatShading: true,
  });

  const mesh = new THREE.Mesh(geometry, [faceMat, sideMat]);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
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
  const thickness = clamp(size * 0.2, 0.1, 0.2);
  const colliderR = clamp(Math.max(worldW, worldH) * 0.42 + thickness * 0.12, 0.22, 0.5);

  // tiny texture canvas painted from the grid (transparent outside silhouette)
  const cropCanvas = document.createElement('canvas');
  const px = 14;
  cropCanvas.width = gridW * px; cropCanvas.height = gridH * px;
  const ctx = cropCanvas.getContext('2d');
  for (const c of cells) {
    ctx.fillStyle = c.color;
    ctx.fillRect(c.gx * px, c.gy * px, px, px);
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
