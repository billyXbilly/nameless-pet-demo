import { clamp, rgbToHex, lightenHex, hashString } from './utils.js';

/* ------------------------------------------------------------------
   Lasso photo analysis — 100% local Canvas.
   Input : source canvas (pixels) + closed polygon drawn by the user (same pixel space)
   Steps : rasterize the loop → estimate background colour from the loop border band →
           flood-fill background from the border → keep the real object silhouette →
           dominant colours / metrics / voxel grid / textured crop canvas.
------------------------------------------------------------------- */

export function analyzeLasso(srcCanvas, polygon) {
  const SW = srcCanvas.width, SH = srcCanvas.height;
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
  const lassoSize = clamp(0.40 + 1.55 * Math.sqrt(loopFrac), 0.40, 0.96);

  // analysis resolution (max 300 on the long side — high-res silhouette + texture)
  const MAX = 300;
  const scale = Math.min(1, MAX / Math.max(bw0, bh0));
  const w = Math.max(12, Math.round(bw0 * scale));
  const h = Math.max(12, Math.round(bh0 * scale));

  // 2) colour pixels of the loop bbox
  const cCan = document.createElement('canvas');
  cCan.width = w; cCan.height = h;
  const cctx = cCan.getContext('2d', { willReadFrequently: true });
  cctx.imageSmoothingEnabled = true;
  cctx.imageSmoothingQuality = 'high';
  cctx.drawImage(srcCanvas, minX, minY, bw0, bh0, 0, 0, w, h);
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
    const x = (px - minX) * scale, y = (py - minY) * scale;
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

  // 4) border band of the loop (outer edge inside the loop) → background colour estimate
  const band = Math.max(3, Math.round(Math.min(w, h) * 0.075));
  const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1], [0.707, 0.707], [-0.707, 0.707], [0.707, -0.707], [-0.707, -0.707]];
  const borderPix = [];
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
  let br = 0, bgG = 0, bb = 0;
  for (const idx of borderPix) { const k = idx * 4; br += data[k]; bgG += data[k + 1]; bb += data[k + 2]; }
  const bl = borderPix.length || 1;
  const bg = [br / bl, bgG / bl, bb / bl];
  let bgVar = 0;
  for (const idx of borderPix) {
    const k = idx * 4;
    bgVar += Math.abs(data[k] - bg[0]) + Math.abs(data[k + 1] - bg[1]) + Math.abs(data[k + 2] - bg[2]);
  }
  bgVar /= bl;

  const thresh = clamp(34 + bgVar * 1.35, 34, 92);
  const bgSum = Math.max(1, bg[0] + bg[1] + bg[2]);
  const bgLum = (0.299 * bg[0] + 0.587 * bg[1] + 0.114 * bg[2]) / 255;
  const bgCr = bg[0] / bgSum, bgCg = bg[1] / bgSum, bgCb = bg[2] / bgSum;

  // 5) background-like classification + flood fill from the loop border
  const bgLike = new Uint8Array(n);
  const lum = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    if (!mask[i]) continue;
    const k = i * 4;
    const r = data[k], g = data[k + 1], b = data[k + 2];
    lum[i] = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
    const dist = Math.abs(r - bg[0]) + Math.abs(g - bg[1]) + Math.abs(b - bg[2]);
    if (dist <= thresh) { bgLike[i] = 1; continue; }
    // soft cast shadow: keeps the background's hue, only moderately darker/lighter
    const sum = Math.max(1, r + g + b);
    const chroma = Math.abs(r / sum - bgCr) + Math.abs(g / sum - bgCg) + Math.abs(b / sum - bgCb);
    const ratio = bgLum > 0.04 ? lum[i] / bgLum : 1;
    if (chroma < 0.04 && ratio > 0.45 && ratio < 1.4) bgLike[i] = 1;
  }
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
  if (fgCount / maskCount < 0.045) {
    // the loop sits entirely on the object (or the bg estimate swallowed it): keep the loop interior
    usedFallback = true;
    fg = mask.slice();
    fgCount = maskCount;
  } else {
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
    const keep = new Set(comps.filter((c) => c.area >= Math.max(14, largest * 0.1)).map((c) => c.id));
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

  // 6) bbox & shape metrics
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

  // 7) colour statistics over the real silhouette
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

  // 8) voxel grid (max 14 cells on the long side) with the real average colour of each cell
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
  const thickness = clamp(size * 0.2, 0.1, 0.2);
  const worldW = size * (bw / longSide);
  const worldH = size * (bh / longSide);
  const colliderR = clamp(Math.max(worldW, worldH) * 0.42 + thickness * 0.12, 0.22, 0.5);

  // 9) texture crop canvas (real pixels, transparent outside the silhouette)
  const cropCanvas = document.createElement('canvas');
  cropCanvas.width = bw; cropCanvas.height = bh;
  const c2 = cropCanvas.getContext('2d');
  const outImg = c2.createImageData(bw, bh);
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
      } else {
        outImg.data[k + 3] = 0;
      }
    }
  }
  c2.putImageData(outImg, 0, 0);

  // 10) traits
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
  const salience = clamp(avgSat * 0.75 + Math.abs(avgBright - bgLum) * 0.35 + warmFrac * 0.1, 0, 1);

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
    cropCanvas,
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
