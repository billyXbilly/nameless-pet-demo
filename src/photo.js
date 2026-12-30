import { clamp, rgbToHex, hexToHsv, lightenHex, darkenHex } from './utils.js';

// 100% local photo analysis: background estimate -> foreground mask -> silhouette grid + dominant colors + simple traits.
export async function analyzePhoto(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = await loadImage(url);
    const MAX = 200;
    const scale = Math.min(1, MAX / Math.max(img.width, img.height));
    const w = Math.max(8, Math.round(img.width * scale));
    const h = Math.max(8, Math.round(img.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w; canvas.height = h;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, 0, 0, w, h);
    const data = ctx.getImageData(0, 0, w, h).data;
    return analyzePixels(data, w, h);
  } finally {
    URL.revokeObjectURL(url);
  }
}

function loadImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('image decode failed'));
    img.src = url;
  });
}

function y_of(i, w) { return Math.floor(i / w); }

function analyzePixels(data, w, h) {
  const n = w * h;
  const lum = new Float32Array(n);
  let lumSum = 0;
  // border pixels for background estimate
  const border = [];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const l = (0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]) / 255;
      lum[y * w + x] = l;
      lumSum += l;
      if (x < 2 || y < 2 || x >= w - 2 || y >= h - 2) {
        border.push([data[i], data[i + 1], data[i + 2]]);
      }
    }
  }
  const avgLum = lumSum / n;

  // background = median-ish border colour
  const bg = [0, 0, 0];
  for (const p of border) { bg[0] += p[0]; bg[1] += p[1]; bg[2] += p[2]; }
  bg[0] /= border.length; bg[1] /= border.length; bg[2] /= border.length;
  let bgVar = 0;
  for (const p of border) bgVar += Math.abs(p[0] - bg[0]) + Math.abs(p[1] - bg[1]) + Math.abs(p[2] - bg[2]);
  bgVar /= border.length;

  // foreground mask: colour distance from the background, but ignore soft cast shadows
  // (shadows keep the background's hue and are only moderately darker)
  let mask = new Uint8Array(n);
  const thresh = clamp(38 + bgVar * 1.1, 38, 90);
  const bgSum = Math.max(1, bg[0] + bg[1] + bg[2]);
  const bgLum = (0.299 * bg[0] + 0.587 * bg[1] + 0.114 * bg[2]) / 255;
  const bgCr = bg[0] / bgSum, bgCg = bg[1] / bgSum, bgCb = bg[2] / bgSum;
  let fgCount = 0;
  for (let i = 0; i < n; i++) {
    const k = i * 4;
    const r = data[k], g = data[k + 1], b = data[k + 2];
    const dist = Math.abs(r - bg[0]) + Math.abs(g - bg[1]) + Math.abs(b - bg[2]);
    if (dist <= thresh) continue;
    const sum = Math.max(1, r + g + b);
    const chroma = Math.abs(r / sum - bgCr) + Math.abs(g / sum - bgCg) + Math.abs(b / sum - bgCb);
    const l = lum[i];
    const ratio = bgLum > 0.05 ? l / bgLum : 1;
    const shadowLike = chroma < 0.035 && ratio > 0.5 && ratio < 1.5;
    if (shadowLike) continue;
    mask[i] = 1; fgCount++;
  }
  const fgRatio = fgCount / n;
  let usedFallback = false;
  if (fgRatio < 0.045 || fgRatio > 0.95) {
    // No clear background separation: treat the framed photo as a rounded relief tile.
    usedFallback = true;
    mask = new Uint8Array(n);
    const cx = w / 2, cy = h / 2;
    const rx = w * 0.46, ry = h * 0.46;
    fgCount = 0;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const dx = (x - cx) / rx, dy = (y - cy) / ry;
      if (dx * dx + dy * dy <= 1) { mask[y * w + x] = 1; fgCount++; }
    }
  }

  // bbox of mask
  let minX = w, minY = h, maxX = 0, maxY = 0;
  const fgPixels = [];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (mask[y * w + x]) {
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
      fgPixels.push([x, y]);
    }
  }
  const bw = maxX - minX + 1, bh = maxY - minY + 1;
  const area = fgCount;

  // perimeter (pixel edge count) & circularity
  let perim = 0;
  for (let y = minY; y <= maxY; y++) for (let x = minX; x <= maxX; x++) {
    if (!mask[y * w + x]) continue;
    if (x === 0 || !mask[y * w + x - 1]) perim++;
    if (x === w - 1 || !mask[y * w + x + 1]) perim++;
    if (y === 0 || !mask[(y - 1) * w + x]) perim++;
    if (y === h - 1 || !mask[(y + 1) * w + x]) perim++;
  }
  const circularity = clamp((4 * Math.PI * area) / (perim * perim + 1e-6), 0, 1);
  const elongation = Math.max(bw / bh, bh / bw);
  const rectPerim = 2 * (bw + bh);
  const edgeComplexity = clamp(perim / rectPerim, 1, 2.4);
  const spikiness = clamp((edgeComplexity - 1.05) * 0.85, 0, 1);
  const fillRatio = clamp(area / (bw * bh), 0, 1);

  // colour stats (foreground)
  let rSum = 0, gSum = 0, bSum = 0, satSum = 0, lSum = 0;
  const buckets = new Map();
  for (const [x, y] of fgPixels) {
    const k = (y * w + x) * 4;
    const r = data[k], g = data[k + 1], b = data[k + 2];
    rSum += r; gSum += g; bSum += b;
    lSum += lum[y * w + x];
    const hsv = { h: 0, s: 0, v: 0 };
    rgbHsv(r, g, b, hsv);
    satSum += hsv.s * hsv.v;
    const key = ((r >> 5) << 6) | ((g >> 5) << 3) | (b >> 5);
    let bk = buckets.get(key);
    if (!bk) { bk = { r: 0, g: 0, b: 0, c: 0 }; buckets.set(key, bk); }
    bk.r += r; bk.g += g; bk.b += b; bk.c++;
  }
  const avgSat = satSum / fgPixels.length;
  const avgBright = lSum / fgPixels.length;

  // dominant colours: sort buckets by count, pick perceptually distinct ones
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
  // brighten colours that are almost black so the toy reads on the warm floor
  for (let i = 0; i < colors.length; i++) {
    const hsv = hexToHsv(colors[i]);
    if (hsv.v < 0.22) colors[i] = lightenHex(colors[i], 0.25);
  }

  // silhouette grid (max 9 cells on the long side)
  const G = 9;
  const gridW = clamp(Math.round((G * bw) / Math.max(bw, bh)), 2, G);
  const gridH = clamp(Math.round((G * bh) / Math.max(bw, bh)), 2, G);
  const cells = [];
  for (let gy = 0; gy < gridH; gy++) {
    for (let gx = 0; gx < gridW; gx++) {
      const x0 = minX + Math.floor((gx * bw) / gridW);
      const x1 = minX + Math.max(x0 + 1, Math.floor(((gx + 1) * bw) / gridW));
      const y0 = minY + Math.floor((gy * bh) / gridH);
      const y1 = minY + Math.max(y0 + 1, Math.floor(((gy + 1) * bh) / gridH));
      let cnt = 0, tot = 0, cr = 0, cg = 0, cb = 0;
      for (let y = y0; y < Math.min(y1, h); y++) for (let x = x0; x < Math.min(x1, w); x++) {
        tot++;
        if (mask[y * w + x]) {
          cnt++;
          const k = (y * w + x) * 4;
          cr += data[k]; cg += data[k + 1]; cb += data[k + 2];
        }
      }
      if (tot > 0 && cnt / tot >= 0.4) {
        let col;
        if (cnt > 0) col = rgbToHex(cr / cnt, cg / cnt, cb / cnt);
        else col = colors[0];
        // quantize cell colour to the picked palette when close, so the model stays clean
        let best = col, bestD = 1e9;
        for (const pc of colors) {
          const a = hexRgb(col), b = hexRgb(pc);
          const d = Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]);
          if (d < bestD) { bestD = d; best = pc; }
        }
        col = bestD < 110 ? best : lightenHex(col, 0.06);
        cells.push({ gx, gy, color: col });
      }
    }
  }
  if (cells.length < 2) {
    // guarantee something visible
    cells.push({ gx: 0, gy: 0, color: colors[0] });
    if (gridW > 1) cells.push({ gx: 1, gy: 0, color: colors[1 % colors.length] });
  }

  const longSide = Math.max(bw, bh);
  const size = clamp(0.6 + 0.26 * (longSide / Math.max(w, h)), 0.56, 0.86); // world max extent
  const cellSize = size / Math.max(gridW, gridH, 1);
  const thickness = clamp(cellSize * 1.2, 0.14, 0.3);
  const worldW = gridW * cellSize;
  const worldH = gridH * cellSize;
  const colliderR = clamp(Math.max(worldW, worldH) * 0.44 + thickness * 0.18, 0.26, 0.5);

  // trait guesses
  let shape = 'flat';
  if (elongation > 1.6) shape = 'long';
  else if (circularity > 0.6 && fillRatio > 0.5) shape = 'round';
  else if (spikiness > 0.32) shape = 'angular';
  else if (avgBright > 0.62 && avgSat < 0.42) shape = 'soft';
  const elasticity = clamp(shape === 'round' ? 0.62 + (1 - spikiness) * 0.15 : 0.14 + (1 - spikiness) * 0.12, 0.1, 0.85);
  const softness = clamp(0.35 + (avgBright - 0.45) * 0.5 + (1 - spikiness) * 0.35 - avgSat * 0.35, 0, 1);
  const mass = clamp(0.4 + fillRatio * 0.8 + (1 - avgBright) * 0.55 + (area / n) * 0.5, 0.35, 2.2);
  const length = clamp((elongation - 1) * 0.9, 0, 1);

  return {
    fallback: usedFallback,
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
    grid: { w: gridW, h: gridH, cells, cellSize, thickness, worldW, worldH },
    colliderR,
    size,
    aspect: w / h,
  };
}

function rgbHsv(r, g, b, out) {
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

function hexRgb(hex) {
  const v = parseInt(hex.slice(1), 16);
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
}
