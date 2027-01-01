import { clamp, rgbToHex, lightenHex, hashString } from './utils.js';

/* ------------------------------------------------------------------
   Lasso photo analysis — 100% local Canvas.
   Input : source canvas (pixels) + closed polygon drawn by the user (same pixel space)
   Steps : rasterize the loop → sample the whole loop border band as colour clusters (k-means, multi-sample) →
           classify background by colour-cluster distance + soft-shadow tolerance + edge contrast →
           flood-fill from the loop border → edge-contrast halo strip → morphology (open/close) →
           keep the real object silhouette → dominant colours / metrics / voxel grid / textured crop canvas.

   v3 cutout: a single averaged border colour failed whenever the loop crossed two surfaces (table + wall,
   shadow + bright floor) and left the lasso cut. Now every border colour cluster gets its own tolerance,
   and the boundary is refined with the luminance edge contrast + morphological open/close so only the
   object's own contour survives.
------------------------------------------------------------------- */

function kmeansBorder(data, idxs, kMax = 4, iters = 10) {
  const n = idxs.length;
  if (!n) return [];
  const stride = Math.max(1, Math.floor(n / 1400));
  const pts = [];
  for (let i = 0; i < n; i += stride) {
    const k4 = idxs[i] * 4;
    pts.push([data[k4], data[k4 + 1], data[k4 + 2]]);
  }
  if (!pts.length) return [];
  let mr = 0, mg = 0, mb = 0;
  for (const p of pts) { mr += p[0]; mg += p[1]; mb += p[2]; }
  mr /= pts.length; mg /= pts.length; mb /= pts.length;
  const centers = [[mr, mg, mb]];
  while (centers.length < kMax) {
    let best = -1, bi = 0;
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      let dmin = Infinity;
      for (const c of centers) {
        const d = Math.abs(p[0] - c[0]) + Math.abs(p[1] - c[1]) + Math.abs(p[2] - c[2]);
        if (d < dmin) dmin = d;
      }
      if (dmin > best) { best = dmin; bi = i; }
    }
    if (best < 24) break; // remaining pixels are close to existing clusters
    centers.push(pts[bi].slice());
  }
  const assign = new Int32Array(pts.length);
  for (let it = 0; it < iters; it++) {
    const sum = centers.map(() => [0, 0, 0, 0]);
    let moved = 0;
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      let bd = Infinity, bc = 0;
      for (let c = 0; c < centers.length; c++) {
        const cc = centers[c];
        const d = Math.abs(p[0] - cc[0]) + Math.abs(p[1] - cc[1]) + Math.abs(p[2] - cc[2]);
        if (d < bd) { bd = d; bc = c; }
      }
      if (assign[i] !== bc) { assign[i] = bc; moved++; }
      const s = sum[bc];
      s[0] += p[0]; s[1] += p[1]; s[2] += p[2]; s[3]++;
    }
    for (let c = 0; c < centers.length; c++) {
      const s = sum[c];
      if (s[3] > 0) centers[c] = [s[0] / s[3], s[1] / s[3], s[2] / s[3]];
    }
    if (moved === 0 && it > 1) break;
  }
  const stats = centers.map((c) => ({ r: c[0], g: c[1], b: c[2], count: 0, spread: 0 }));
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const c = stats[assign[i]];
    c.count++;
    c.spread += Math.abs(p[0] - c.r) + Math.abs(p[1] - c.g) + Math.abs(p[2] - c.b);
  }
  const out = [];
  const minCount = Math.max(4, pts.length * 0.08);
  for (const c of stats) {
    if (c.count < minCount) continue; // a sliver of object colour touched by the loop is not "background"
    c.spread /= c.count;
    const sum = Math.max(1, c.r + c.g + c.b);
    out.push({
      r: c.r, g: c.g, b: c.b, count: c.count,
      cr: c.r / sum, cg: c.g / sum, cb: c.b / sum,
      lum: (0.299 * c.r + 0.587 * c.g + 0.114 * c.b) / 255,
      tol: clamp(30 + c.spread * 1.9, 30, 88),
    });
  }
  if (out.length) return out;
  const sum = Math.max(1, mr + mg + mb);
  return [{
    r: mr, g: mg, b: mb, count: pts.length, cr: mr / sum, cg: mg / sum, cb: mb / sum,
    lum: (0.299 * mr + 0.587 * mg + 0.114 * mb) / 255, tol: 38,
  }];
}

export function morph(fg, w, h, mode, r = 1) {
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = y * w + x;
      const c = fg[idx];
      if (mode === 'erode') {
        let keep = 1;
        if (!c) keep = 0;
        else {
          for (let d = 1; d <= r && keep; d++) {
            if (x - d < 0 || !fg[idx - d]) keep = 0;
            else if (x + d >= w || !fg[idx + d]) keep = 0;
            else if (y - d < 0 || !fg[idx - d * w]) keep = 0;
            else if (y + d >= h || !fg[idx + d * w]) keep = 0;
          }
        }
        out[idx] = keep;
      } else {
        let grow = c ? 1 : 0;
        if (!grow) {
          for (let d = 1; d <= r && !grow; d++) {
            if (x - d >= 0 && fg[idx - d]) grow = 1;
            else if (x + d < w && fg[idx + d]) grow = 1;
            else if (y - d >= 0 && fg[idx - d * w]) grow = 1;
            else if (y + d < h && fg[idx + d * w]) grow = 1;
          }
        }
        out[idx] = grow;
      }
    }
  }
  return out;
}

/* ------------------------------------------------------------------ v5: AI-masked entry
   Same pipeline as analyzeLasso, but the silhouette stages are replaced by the given binary
   foreground mask (Uint8Array over this crop's pixel space). All metric/texture stages shared.
   Implemented by re-entering analyzeLasso with { maskCanvas } — the mask swap happens inside. */
function analyzeLassoWithMask(srcCanvas, polygon, aiMaskRef, w, h) {
  const cv = document.createElement('canvas');
  cv.width = w; cv.height = h;
  const ctx = cv.getContext('2d', { willReadFrequently: true });
  const img = ctx.createImageData(w, h);
  for (let i = 0; i < w * h; i++) {
    const on = aiMaskRef[i] ? 255 : 0;
    img.data[i * 4] = on; img.data[i * 4 + 1] = on; img.data[i * 4 + 2] = on; img.data[i * 4 + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return analyzeLasso(srcCanvas, polygon, { maskCanvas: cv, _fromMask: true });
}

/* v8.2: shared crop geometry — a source-frame polygon → the padded, ≤420px analysis crop.
   analyzeLasso() and the tap-cutout module (tapcut.js) both use this so a tap coordinate maps
   into exactly the same crop pixel space. */
export function cropGeom(SW, SH, polygon) {
  if (!polygon || polygon.length < 4) return null;
  // 1) bounding box of the loop
  let minX = SW, minY = SH, maxX = 0, maxY = 0;
  for (const [px, py] of polygon) {
    if (px < minX) minX = px; if (px > maxX) maxX = px;
    if (py < minY) minY = py; if (py > maxY) maxY = py;
  }
  minX = clamp(Math.floor(minX), 0, SW - 1);
  minY = clamp(Math.floor(minY), 0, SH - 1);
  maxX = clamp(Math.ceil(maxX), 1, SW);
  maxY = clamp(Math.ceil(maxY), 1, SH);
  const bw0 = maxX - minX, bh0 = maxY - minY;
  if (bw0 < 12 || bh0 < 12) return null;

  // lasso screen-area ratio → world size of the object (small loop = petite, big loop = chunky)
  let polyArea2 = 0;
  for (let i = 0; i < polygon.length; i++) {
    const [x0, y0] = polygon[i], [x1, y1] = polygon[(i + 1) % polygon.length];
    polyArea2 += x0 * y1 - x1 * y0;
  }
  const loopArea = Math.abs(polyArea2) / 2;
  const loopFrac = clamp(loopArea / Math.max(1, SW * SH), 0.002, 0.6);

  // analysis resolution (max 420 on the long side — high-res silhouette + texture)
  // v3: the analysis crop is padded beyond the loop so we can also sample the ring just OUTSIDE the loop —
  // that ring is the real background (pure wall/table/floor), never the object the loop was drawn around.
  const MAX = 420;
  const padPx = Math.max(6, Math.round(Math.min(bw0, bh0) * 0.1));
  const cx0 = clamp(minX - padPx, 0, SW - 1), cy0 = clamp(minY - padPx, 0, SH - 1);
  const cx1 = clamp(maxX + padPx, 1, SW), cy1 = clamp(maxY + padPx, 1, SH);
  const bwC = Math.max(12, cx1 - cx0), bhC = Math.max(12, cy1 - cy0);
  const scale = Math.min(1, MAX / Math.max(bwC, bhC));
  const w = Math.max(12, Math.round(bwC * scale));
  const h = Math.max(12, Math.round(bhC * scale));
  return { SW, SH, minX, minY, maxX, maxY, bw0, bh0, loopArea, loopFrac, padPx, cx0, cy0, cx1, cy1, bwC, bhC, scale, w, h };
}

export function analyzeLasso(srcCanvas, polygon, opts = {}) {
  const SW = srcCanvas.width, SH = srcCanvas.height;
  const CG = cropGeom(SW, SH, polygon);
  if (!CG) return null;
  const { minX, minY, maxX, maxY, bw0, bh0, loopFrac, padPx, cx0, cy0, cx1, cy1, bwC, bhC, scale, w, h } = CG;
  const lassoSize = clamp(0.40 + 1.55 * Math.sqrt(loopFrac), 0.40, 0.96);

  // 2) colour pixels of the padded loop bbox
  const cCan = document.createElement('canvas');
  cCan.width = w; cCan.height = h;
  const cctx = cCan.getContext('2d', { willReadFrequently: true });
  cctx.imageSmoothingEnabled = true;
  cctx.imageSmoothingQuality = 'high';
  cctx.drawImage(srcCanvas, cx0, cy0, bwC, bhC, 0, 0, w, h);
  const imgData = cctx.getImageData(0, 0, w, h);
  const data = imgData.data;

  // 3) loop mask
  const mCan = document.createElement('canvas');
  mCan.width = w; mCan.height = h;
  const mctx = mCan.getContext('2d', { willReadFrequently: true });
  mctx.fillStyle = '#000'; mctx.fillRect(0, 0, w, h);
  mctx.fillStyle = '#fff';
  mctx.beginPath();
  polygon.forEach(([px, py], i) => {
    const x = (px - cx0) * scale, y = (py - cy0) * scale;
    if (i === 0) mctx.moveTo(x, y); else mctx.lineTo(x, y);
  });
  mctx.closePath();
  mctx.fill();
  const mdata = mctx.getImageData(0, 0, w, h).data;
  const n = w * h;
  const mask = new Uint8Array(n);
  let maskCount = 0;
  for (let i = 0; i < n; i++) {
    if (mdata[i * 4] > 127) { mask[i] = 1; maskCount++; }
  }
  if (maskCount < 48) return null;

  // v5/v6: a precomputed (AI) silhouette mask replaces the flood-fill stages when given.
  // (`_fromMask` marks the recursive re-entry that already carries the plain binary mask — guard it,
  //  otherwise analyzeLassoWithMask would re-enter this branch forever.)
  if (!opts._fromMask && opts.maskCanvas && opts.maskCanvas.width > 4 && opts.maskCanvas.height > 4) {
    try {
      const am = document.createElement('canvas');
      am.width = w; am.height = h;
      const amctx = am.getContext('2d', { willReadFrequently: true });
      amctx.imageSmoothingEnabled = false;
      amctx.drawImage(opts.maskCanvas, 0, 0, w, h);
      const ad = amctx.getImageData(0, 0, w, h).data;
      let aiCount = 0;
      const aiMask = new Uint8Array(n);
      for (let i = 0; i < n; i++) {
        // inside the loop AND subject on the AI matte — the loop stays the final word on framing
        if (mask[i] && ad[i * 4] > 127) { aiMask[i] = 1; aiCount++; }
      }
      // accept the AI silhouette when it kept a sane share of the loop interior
      // (loops are usually drawn loosely around an object, so the subject may be well under 25% of the loop).
      // v8.2: a tap-selected mask (cutoutAtTap) is already the object the finger chose, so its share is
      // trusted even when the object is small inside a full-frame crop (trustMask).
      const minShare = opts.trustMask ? 0.001 : 0.06;
      if (aiCount >= Math.max(opts.trustMask ? 24 : 48, maskCount * minShare) && aiCount <= maskCount + 8) {
        return analyzeLassoWithMask(srcCanvas, polygon, aiMask, w, h);
      }
    } catch (err) { /* fall through to the pure-canvas pipeline */ }
  }

  // 4) background colour samples: the ring just OUTSIDE the loop (multi-sample clusters)
  const padScaled = Math.max(2, Math.round(padPx * scale));
  let curRing = mask.slice();
  for (let step = 0; step < padScaled; step++) {
    const nxt = new Uint8Array(n);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const idx = y * w + x;
        if (curRing[idx]) { nxt[idx] = 1; continue; }
        if ((x > 0 && curRing[idx - 1]) || (x < w - 1 && curRing[idx + 1]) || (y > 0 && curRing[idx - w]) || (y < h - 1 && curRing[idx + w])) nxt[idx] = 1;
      }
    }
    curRing = nxt;
  }
  const outerPix = [];
  for (let i = 0; i < n; i++) if (curRing[i] && !mask[i]) outerPix.push(i);

  let borderPix = outerPix;
  if (outerPix.length < 40) {
    // tiny loop / outer ring clipped at the photo edge → fall back to the inner border band of the loop
    const band = Math.max(3, Math.round(Math.min(w, h) * 0.07));
    const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1], [0.707, 0.707], [-0.707, 0.707], [0.707, -0.707], [-0.707, -0.707]];
    borderPix = [];
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const idx = y * w + x;
        if (!mask[idx]) continue;
        let isBorder = false;
        if (x === 0 || y === 0 || x === w - 1 || y === h - 1) isBorder = true;
        else {
          for (const [ox, oy] of DIRS) {
            const sx = Math.round(x + ox * band), sy = Math.round(y + oy * band);
            if (sx < 0 || sy < 0 || sx >= w || sy >= h || !mask[sy * w + sx]) { isBorder = true; break; }
          }
        }
        if (isBorder) borderPix.push(idx);
      }
    }
  }
  const clusters = kmeansBorder(data, borderPix, 4);

  // luminance (all pixels — the outer background ring is classified too) + edge contrast (sobel-lite) inside the loop
  const lum = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const k = i * 4;
    lum[i] = (0.299 * data[k] + 0.587 * data[k + 1] + 0.114 * data[k + 2]) / 255;
  }
  const grad = new Float32Array(n);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = y * w + x;
      if (!mask[idx]) continue;
      const l = lum[idx];
      const lx = (x > 0 && mask[idx - 1]) ? lum[idx - 1] : l;
      const rx = (x < w - 1 && mask[idx + 1]) ? lum[idx + 1] : l;
      const uy = (y > 0 && mask[idx - w]) ? lum[idx - w] : l;
      const dy = (y < h - 1 && mask[idx + w]) ? lum[idx + w] : l;
      grad[idx] = Math.hypot(rx - lx, dy - uy) * 0.5;
    }
  }

  // 5) background-like classification: any background colour cluster close enough, or a soft cast shadow of one
  const bgLike = new Uint8Array(n);
  const ratioArr = new Float32Array(n); // dmin / tol : <=1 means "background coloured"
  for (let i = 0; i < n; i++) {
    const k = i * 4;
    const r = data[k], g = data[k + 1], b = data[k + 2];
    let bd = Infinity, bc = clusters[0];
    for (const c of clusters) {
      const d = Math.abs(r - c.r) + Math.abs(g - c.g) + Math.abs(b - c.b);
      if (d < bd) { bd = d; bc = c; }
    }
    const ratio = bd / bc.tol;
    ratioArr[i] = ratio;
    let like = ratio <= 1;
    if (!like) {
      // soft cast shadow / highlight with the same hue as the nearest background surface
      const sum = Math.max(1, r + g + b);
      const chroma = Math.abs(r / sum - bc.cr) + Math.abs(g / sum - bc.cg) + Math.abs(b / sum - bc.cb);
      const lr = bc.lum > 0.04 ? lum[i] / bc.lum : 1;
      if (chroma < 0.05 && lr > 0.48 && lr < 1.34 && ratio < 2.4) like = true;
    }
    bgLike[i] = like ? 1 : 0;
  }

  // 6) flood-fill background from the loop border (4-connected)
  const bgMask = new Uint8Array(n);
  const stack = [];
  for (const idx of borderPix) {
    if (bgLike[idx] && !bgMask[idx]) { bgMask[idx] = 1; stack.push(idx); }
  }
  while (stack.length) {
    const idx = stack.pop();
    const x = idx % w, y = (idx - x) / w;
    if (x > 0) { const j = idx - 1; if (mask[j] && bgLike[j] && !bgMask[j]) { bgMask[j] = 1; stack.push(j); } }
    if (x < w - 1) { const j = idx + 1; if (mask[j] && bgLike[j] && !bgMask[j]) { bgMask[j] = 1; stack.push(j); } }
    if (y > 0) { const j = idx - w; if (mask[j] && bgLike[j] && !bgMask[j]) { bgMask[j] = 1; stack.push(j); } }
    if (y < h - 1) { const j = idx + w; if (mask[j] && bgLike[j] && !bgMask[j]) { bgMask[j] = 1; stack.push(j); } }
  }

  let fg = new Uint8Array(n);
  let fgCount = 0;
  for (let i = 0; i < n; i++) if (mask[i] && !bgMask[i]) { fg[i] = 1; fgCount++; }

  let usedFallback = false;
  if (opts._fromMask && opts.maskCanvas) {
    // v5 Method A: the on-device AI matte (loop-clamped, pre-scaled to this crop) IS the silhouette —
    // skip the colour flood-fill / halo / morphology stages entirely
    const md = opts.maskCanvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, w, h).data;
    fg = new Uint8Array(n);
    fgCount = 0;
    for (let i = 0; i < n; i++) if (md[i * 4] > 127) { fg[i] = 1; fgCount++; }
  } else if (fgCount / maskCount < 0.045) {
    // the loop sits entirely on the object (or the bg estimate swallowed it): keep the loop interior
    usedFallback = true;
    fg = mask.slice();
    fgCount = maskCount;
  } else {
    // 7) edge-contrast halo strip: peel boundary pixels that still read as background colour and have low edge contrast
    for (let pass = 0; pass < 2; pass++) {
      const strip = [];
      for (let y = 1; y < h - 1; y++) {
        for (let x = 1; x < w - 1; x++) {
          const idx = y * w + x;
          if (!fg[idx]) continue;
          const boundary = !fg[idx - 1] || !fg[idx + 1] || !fg[idx - w] || !fg[idx + w];
          if (!boundary) continue;
          if (ratioArr[idx] <= 1.2 && grad[idx] < 0.17) strip.push(idx);
        }
      }
      if (!strip.length) break;
      for (const idx of strip) fg[idx] = 0;
    }
    // 8) morphology: opening (erode → dilate) removes fringe/specks, closing (dilate → erode) fills pinholes
    fg = morph(fg, w, h, 'erode', 1);
    fg = morph(fg, w, h, 'dilate', 1);
    fg = morph(fg, w, h, 'dilate', 1);
    fg = morph(fg, w, h, 'erode', 1);
    // second gentle halo strip on the cleaned silhouette (soft shadows hugging the object)
    for (let pass = 0; pass < 2; pass++) {
      const strip = [];
      for (let y = 1; y < h - 1; y++) {
        for (let x = 1; x < w - 1; x++) {
          const idx = y * w + x;
          if (!fg[idx]) continue;
          const boundary = !fg[idx - 1] || !fg[idx + 1] || !fg[idx - w] || !fg[idx + w];
          if (!boundary) continue;
          if (ratioArr[idx] <= 0.95 && grad[idx] < 0.13) strip.push(idx); // only clear background-coloured pixels
        }
      }
      if (!strip.length) break;
      for (const idx of strip) fg[idx] = 0;
    }

    fgCount = 0;
    for (let i = 0; i < n; i++) if (fg[i]) fgCount++;

    // connected components — keep the main object (+ large attached parts)
    const label = new Int32Array(n);
    const comps = [];
    let cur = 0;
    for (let i = 0; i < n; i++) {
      if (!fg[i] || label[i]) continue;
      cur++;
      let area = 0;
      const q = [i];
      label[i] = cur;
      while (q.length) {
        const idx = q.pop(); area++;
        const x = idx % w, y = (idx - x) / w;
        if (x > 0) { const j = idx - 1; if (fg[j] && !label[j]) { label[j] = cur; q.push(j); } }
        if (x < w - 1) { const j = idx + 1; if (fg[j] && !label[j]) { label[j] = cur; q.push(j); } }
        if (y > 0) { const j = idx - w; if (fg[j] && !label[j]) { label[j] = cur; q.push(j); } }
        if (y < h - 1) { const j = idx + w; if (fg[j] && !label[j]) { label[j] = cur; q.push(j); } }
      }
      comps.push({ id: cur, area });
    }
    comps.sort((a, b) => b.area - a.area);
    const largest = comps[0]?.area || 0;
    const keep = new Set(comps.filter((c) => c.area >= Math.max(16, largest * 0.1)).map((c) => c.id));
    const fg2 = new Uint8Array(n);
    let cnt = 0;
    for (let i = 0; i < n; i++) if (fg[i] && keep.has(label[i])) { fg2[i] = 1; cnt++; }
    fg = fg2; fgCount = cnt;
    if (fgCount / maskCount < 0.03) {
      usedFallback = true;
      fg = mask.slice();
      fgCount = maskCount;
    }
  }

  // 8.5) trim one pixel off the silhouette so background-mixed anti-alias fringe stays out of the texture
  {
    const er = morph(fg, w, h, 'erode', 1);
    let erCount = 0;
    for (let i = 0; i < n; i++) if (er[i]) erCount++;
    if (erCount > fgCount * 0.35) { fg = er; fgCount = erCount; }
  }

  // 9) bbox & shape metrics
  let bx0 = w, by0 = h, bx1 = 0, by1 = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!fg[y * w + x]) continue;
      if (x < bx0) bx0 = x; if (x > bx1) bx1 = x;
      if (y < by0) by0 = y; if (y > by1) by1 = y;
    }
  }
  const bw = bx1 - bx0 + 1, bh = by1 - by0 + 1;
  const area = fgCount;

  let perim = 0;
  for (let y = by0; y <= by1; y++) {
    for (let x = bx0; x <= bx1; x++) {
      if (!fg[y * w + x]) continue;
      if (x === 0 || !fg[y * w + x - 1]) perim++;
      if (x === w - 1 || !fg[y * w + x + 1]) perim++;
      if (y === 0 || !fg[(y - 1) * w + x]) perim++;
      if (y === h - 1 || !fg[(y + 1) * w + x]) perim++;
    }
  }
  const circularity = clamp((4 * Math.PI * area) / (perim * perim + 1e-6), 0, 1);
  const elongation = Math.max(bw / bh, bh / bw);
  const rectPerim = 2 * (bw + bh);
  const edgeComplexity = clamp(perim / rectPerim, 1, 2.4);
  const spikiness = clamp((edgeComplexity - 1.05) * 0.85, 0, 1);
  const fillRatio = clamp(area / (bw * bh), 0, 1);
  const aspect = bw / bh; // > 1 wide, < 1 tall

  // 10) colour statistics over the real silhouette
  let rSum = 0, gSum = 0, bSum = 0, satSum = 0, lSum = 0, warmCount = 0;
  const buckets = new Map();
  const hsv = { h: 0, s: 0, v: 0 };
  for (let y = by0; y <= by1; y++) {
    for (let x = bx0; x <= bx1; x++) {
      const idx = y * w + x;
      if (!fg[idx]) continue;
      const k = idx * 4;
      const r = data[k], g = data[k + 1], b = data[k + 2];
      rSum += r; gSum += g; bSum += b;
      lSum += lum[idx];
      rgbHsv(r, g, b, hsv);
      satSum += hsv.s * hsv.v;
      if (hsv.s > 0.22 && hsv.v > 0.16 && (hsv.h < 0.145 || hsv.h > 0.93)) warmCount++;
      const key = ((r >> 5) << 6) | ((g >> 5) << 3) | (b >> 5);
      let bk = buckets.get(key);
      if (!bk) { bk = { r: 0, g: 0, b: 0, c: 0 }; buckets.set(key, bk); }
      bk.r += r; bk.g += g; bk.b += b; bk.c++;
    }
  }
  const avgSat = satSum / Math.max(1, area);
  const avgBright = lSum / Math.max(1, area);
  const warmFrac = warmCount / Math.max(1, area);
  const sorted = [...buckets.values()].sort((a, b) => b.c - a.c).map((b) => ({
    r: b.r / b.c, g: b.g / b.c, b: b.b / b.c, c: b.c,
  }));
  const picked = [];
  for (const item of sorted) {
    const tooClose = picked.some((p) =>
      Math.abs(p.r - item.r) + Math.abs(p.g - item.g) + Math.abs(p.b - item.b) < 70);
    if (!tooClose) picked.push(item);
    if (picked.length >= 3) break;
  }
  while (picked.length < 3 && sorted.length) picked.push(sorted[0]);
  if (!picked.length) picked.push({ r: rSum / area, g: gSum / area, b: bSum / area });
  const colors = picked.map((c) => rgbToHex(c.r, c.g, c.b));
  for (let i = 0; i < colors.length; i++) {
    const v = parseInt(colors[i].slice(1), 16);
    const mx = Math.max((v >> 16) & 255, (v >> 8) & 255, v & 255) / 255;
    if (mx < 0.2) colors[i] = lightenHex(colors[i], 0.25);
  }

  // 11) voxel grid (max 14 cells on the long side) with the real average colour of each cell
  const G = 14;
  const gridW = clamp(Math.round((G * bw) / Math.max(bw, bh)), 2, G);
  const gridH = clamp(Math.round((G * bh) / Math.max(bw, bh)), 2, G);
  const cells = [];
  for (let gy = 0; gy < gridH; gy++) {
    for (let gx = 0; gx < gridW; gx++) {
      const x0 = bx0 + Math.floor((gx * bw) / gridW);
      const x1 = bx0 + Math.max(x0 + 1, Math.floor(((gx + 1) * bw) / gridW));
      const y0 = by0 + Math.floor((gy * bh) / gridH);
      const y1 = by0 + Math.max(y0 + 1, Math.floor(((gy + 1) * bh) / gridH));
      let cnt = 0, tot = 0, cr = 0, cg = 0, cb = 0;
      for (let y = y0; y < Math.min(y1, by1 + 1); y++) {
        for (let x = x0; x < Math.min(x1, bx1 + 1); x++) {
          tot++;
          const idx = y * w + x;
          if (fg[idx]) {
            cnt++;
            const k = idx * 4;
            cr += data[k]; cg += data[k + 1]; cb += data[k + 2];
          }
        }
      }
      if (tot > 0 && cnt / tot >= 0.4) {
        // slightly lifted very dark cells so the toy reads on the warm floor
        let rr = cr / cnt, gg = cg / cnt, bl2 = cb / cnt;
        const mx = Math.max(rr, gg, bl2) / 255;
        let hex = rgbToHex(rr, gg, bl2);
        if (mx < 0.16) hex = lightenHex(hex, 0.22);
        cells.push({ gx, gy, color: hex, occupancy: +(cnt / tot).toFixed(2) });
      }
    }
  }
  if (cells.length < 2) {
    cells.push({ gx: 0, gy: 0, color: colors[0], occupancy: 1 });
    if (gridW > 1) cells.push({ gx: 1, gy: 0, color: colors[1 % colors.length], occupancy: 1 });
  }

  const longSide = Math.max(bw, bh);
  // world size follows the drawn loop's share of the screen (clamped so physics/screen stay safe)
  const size = lassoSize;
  const cellSize = size / Math.max(gridW, gridH, 1);
  // v3: chubby inflated cushion thickness (full depth)
  const thickness = clamp(size * 0.42, 0.24, 0.44);
  const worldW = size * (bw / longSide);
  const worldH = size * (bh / longSide);
  const colliderR = clamp(Math.max(worldW, worldH) * 0.42 + thickness * 0.1, 0.22, 0.5);

  // 12) texture crop canvas (real pixels) + separate silhouette mask canvas
  //     The texture is opaque with the silhouette colours bled outward, so the inflated 3D rim / UV edges
  //     never sample transparent black; the geometry mask lives in its own black/white canvas.
  const baseCanvas = document.createElement('canvas');
  baseCanvas.width = bw; baseCanvas.height = bh;
  const c2 = baseCanvas.getContext('2d', { willReadFrequently: true });
  const outImg = c2.createImageData(bw, bh);
  let mR = 0, mG = 0, mB = 0, mC = 0;
  for (let y = 0; y < bh; y++) {
    for (let x = 0; x < bw; x++) {
      const idx = (by0 + y) * w + (bx0 + x);
      const k = (y * bw + x) * 4;
      if (fg[idx]) {
        const s = idx * 4;
        outImg.data[k] = data[s];
        outImg.data[k + 1] = data[s + 1];
        outImg.data[k + 2] = data[s + 2];
        outImg.data[k + 3] = 255;
        mR += data[s]; mG += data[s + 1]; mB += data[s + 2]; mC++;
      } else {
        outImg.data[k + 3] = 255; // RGB 0 = "empty" marker during the bleed passes
      }
    }
  }
  const avg = mC ? [mR / mC, mG / mC, mB / mC] : [200, 200, 200];
  for (let pass = 0; pass < 8; pass++) {
    let changed = 0;
    const snap = new Uint8ClampedArray(outImg.data);
    for (let y = 0; y < bh; y++) {
      for (let x = 0; x < bw; x++) {
        const k = (y * bw + x) * 4;
        if (snap[k] || snap[k + 1] || snap[k + 2]) continue;
        let r = 0, g = 0, b = 0, c = 0;
        if (x + 1 < bw) { const kk = k + 4; if (snap[kk] || snap[kk + 1] || snap[kk + 2]) { r += snap[kk]; g += snap[kk + 1]; b += snap[kk + 2]; c++; } }
        if (x > 0) { const kk = k - 4; if (snap[kk] || snap[kk + 1] || snap[kk + 2]) { r += snap[kk]; g += snap[kk + 1]; b += snap[kk + 2]; c++; } }
        if (y + 1 < bh) { const kk = k + bw * 4; if (snap[kk] || snap[kk + 1] || snap[kk + 2]) { r += snap[kk]; g += snap[kk + 1]; b += snap[kk + 2]; c++; } }
        if (y > 0) { const kk = k - bw * 4; if (snap[kk] || snap[kk + 1] || snap[kk + 2]) { r += snap[kk]; g += snap[kk + 1]; b += snap[kk + 2]; c++; } }
        if (c) { outImg.data[k] = r / c; outImg.data[k + 1] = g / c; outImg.data[k + 2] = b / c; changed++; }
      }
    }
    if (!changed) break;
  }
  for (let i = 0; i < bw * bh; i++) {
    const k = i * 4;
    if (!outImg.data[k] && !outImg.data[k + 1] && !outImg.data[k + 2]) {
      outImg.data[k] = avg[0]; outImg.data[k + 1] = avg[1]; outImg.data[k + 2] = avg[2];
    }
  }
  c2.putImageData(outImg, 0, 0);
  // 2× smooth-upscaled texture canvas so the inflated cushion never shows blocky texels when magnified
  const cropCanvas = document.createElement('canvas');
  cropCanvas.width = bw * 2; cropCanvas.height = bh * 2;
  const c3 = cropCanvas.getContext('2d', { willReadFrequently: true });
  c3.imageSmoothingEnabled = true;
  c3.imageSmoothingQuality = 'high';
  c3.drawImage(baseCanvas, 0, 0, bw * 2, bh * 2);

  const maskCanvas = document.createElement('canvas');
  maskCanvas.width = bw; maskCanvas.height = bh;
  const m2 = maskCanvas.getContext('2d', { willReadFrequently: true });
  const maskImg = m2.createImageData(bw, bh);
  for (let y = 0; y < bh; y++) {
    for (let x = 0; x < bw; x++) {
      const idx = (by0 + y) * w + (bx0 + x);
      const k = (y * bw + x) * 4;
      const on = fg[idx] ? 255 : 0;
      maskImg.data[k] = on; maskImg.data[k + 1] = on; maskImg.data[k + 2] = on; maskImg.data[k + 3] = 255;
    }
  }
  m2.putImageData(maskImg, 0, 0);

  // 13) traits
  let shape = 'flat';
  if (elongation > 1.55) shape = 'long';
  else if (circularity > 0.6 && fillRatio > 0.55) shape = 'round';
  else if (spikiness > 0.3) shape = 'angular';
  else if (avgBright > 0.62 && avgSat < 0.42) shape = 'soft';
  const elasticity = clamp(shape === 'round' ? 0.62 + (1 - spikiness) * 0.15 : 0.14 + (1 - spikiness) * 0.12, 0.1, 0.85);
  const softness = clamp(0.35 + (avgBright - 0.45) * 0.5 + (1 - spikiness) * 0.35 - avgSat * 0.35, 0, 1);
  const mass = clamp(0.4 + fillRatio * 0.8 + (1 - avgBright) * 0.55 + (area / n) * 0.5, 0.35, 2.2);
  const length = clamp((elongation - 1) * 0.9, 0, 1);
  const foodLike = warmFrac > 0.42 && avgSat > 0.28 && avgBright > 0.18;
  const bgLumMain = clusters.reduce((a, b) => (b.count > a.count ? b : a), clusters[0]).lum;
  const salience = clamp(avgSat * 0.75 + Math.abs(avgBright - bgLumMain) * 0.35 + warmFrac * 0.1, 0, 1);

  // reproducibility fingerprint (quantized so minor noise doesn't change the genome)
  const q = (v) => Math.round(v / 24) * 24;
  const fpCells = cells.map((c) => {
    const v = parseInt(c.color.slice(1), 16);
    return `${c.gx},${c.gy},${q((v >> 16) & 255)},${q((v >> 8) & 255)},${q(v & 255)}`;
  }).join(';');
  const fpSrc = [gridW, gridH, fpCells, Math.round(aspect * 12), Math.round(fillRatio * 12), Math.round(circularity * 12)].join('|');
  const fingerprint = 'o' + hashString(fpSrc).toString(36);

  return {
    fallback: usedFallback,
    aiCutout: !!opts._fromMask,
    loopFrac: +loopFrac.toFixed(4),
    worldW: +worldW.toFixed(3),
    worldH: +worldH.toFixed(3),
    thickness: +thickness.toFixed(3),
    colors,
    shape,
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
    circularity: +circularity.toFixed(2),
    aspect: +aspect.toFixed(3),
    foodLike,
    warmFrac: +warmFrac.toFixed(2),
    salience: +salience.toFixed(2),
    silhouettePx: { w: bw, h: bh, longSide },
    grid: { w: gridW, h: gridH, cells, cellSize, thickness, worldW, worldH },
    colliderR,
    size,
    bgClusters: clusters.length,
    cropCanvas,
    maskCanvas,
    fingerprint,
  };
}

export function rgbHsv(r, g, b, out) {
  r /= 255; g /= 255; b /= 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
  const d = mx - mn;
  let h = 0;
  if (d > 1e-6) {
    if (mx === r) h = ((g - b) / d) % 6;
    else if (mx === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h /= 6;
    if (h < 0) h += 1;
  }
  out.h = h;
  out.s = mx === 0 ? 0 : d / mx;
  out.v = mx;
}
