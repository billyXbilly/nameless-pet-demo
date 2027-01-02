/* ================================================================== v9.0 photo → clay prop matcher (0-won, offline)
   One photo cutout (the tap-to-cut RGBA canvas from camera.js) → two clay colours + the best clay prop.

     1) COLOUR — main colour + accent colour
        · only opaque cutout pixels (alpha ≥ 140) count → the background never leaks in
        · pixels vote in coarse hue/sat/light buckets, weighted by frequency × saturation
        · both colours are pulled into the clay pastel family (never muddy, never neon):
          saturation clamped ≈ 0.16–0.42, lightness clamped ≈ 0.60–0.86, hue kept
        · accent = the strongest clearly-different bucket; if the photo is single-coloured the accent
          falls back to warm clay ivory (or a soft darker sibling), so every prop always has a clean
          two-tone clay look

     2) SILHOUETTE — three simple, explainable numbers (no ML model, no network):
        · aspect    = tall = bboxHeight / bboxWidth   (how tall the object is)
        · solidity  = area / convexHullArea            (spiky / hollow vs. solid block)
        · circularity = 4π·area / perimeter²           (round vs. boxy / pointy)
        These are compared with the 12 clay props' hand-tuned profiles.

   HONEST LIMIT: this is a shape-ratio heuristic, NOT a real object classifier. It cannot tell a mug from
   a drum or a book from a box beyond silhouette proportions; the picker lets the user tap any of the 12
   shapes to swap instantly, so the heuristic only has to be a good first guess. */

import { CLAY_PROP_IDS, CLAY_PROPS } from './clayProps.js';

/* ---------------------------------------------------------------- colour helpers */
export function rgbToHsl(r, g, b) {
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
  const l = (mx + mn) / 2;
  let h = 0, s = 0;
  const d = mx - mn;
  if (d > 1e-6) {
    s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
    if (mx === r) h = ((g - b) / d + (g < b ? 6 : 0));
    else if (mx === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h /= 6;
  }
  return [h, s, l];
}

export function hslToRgb(h, s, l) {
  h = ((h % 1) + 1) % 1;
  if (s <= 0) return [l, l, l];
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const f = (t) => {
    t = ((t % 1) + 1) % 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  return [f(h + 1 / 3), f(h), f(h - 1 / 3)];
}

export function rgbToHex(r, g, b) {
  const c = (v) => Math.max(0, Math.min(255, Math.round(v * 255))).toString(16).padStart(2, '0');
  return '#' + c(r) + c(g) + c(b);
}

export function hexToRgb(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || '').trim());
  if (!m) return [0.7, 0.66, 0.6];
  const n = parseInt(m[1], 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

/** pull any colour into the matte clay pastel family (hue kept · never muddy · never neon) */
export function clayizeRgb(r, g, b, opts = {}) {
  let [h, s, l] = rgbToHsl(r, g, b);
  // washed-out / near-white pixels get a warm ivory hue instead of an arbitrary red-shifted hue
  if (s < 0.06) h = 0.105;
  const sMin = opts.sMin ?? 0.16, sMax = opts.sMax ?? 0.42;
  let s2 = 0.20 + s * 0.36;
  s2 = Math.max(sMin, Math.min(sMax, s2));
  let l2 = 0.68 + (l - 0.5) * 0.26;
  l2 = Math.max(opts.lMin ?? 0.60, Math.min(opts.lMax ?? 0.86, l2));
  const out = hslToRgb(h, s2, l2);
  return { rgb: out, hsl: [h, s2, l2] };
}

export function clayizeHex(hex, opts = {}) {
  const [r, g, b] = hexToRgb(hex);
  const { rgb } = clayizeRgb(r, g, b, opts);
  return rgbToHex(rgb[0], rgb[1], rgb[2]);
}

/** warm clay ivory — the default accent when the photo has only one colour */
export const CLAY_IVORY = '#F4E9D4';

/** v9.1 (Andrew v9.0 review): below this score gap the silhouette guess is NOT trustworthy → the picker
    drops the "Best fit" claim and says "Not sure · Pick a shape" instead. */
export const LOW_CONFIDENCE = 0.25;

/* ---------------------------------------------------------------- OKLab colour distance + body-contrast guard
   v9.1 (Mash criterion): if the matched primary is too close to the pet's current body clay colour the fused
   prop melts into the body. Measure the perceptual OKLab distance and, when it is under ~0.13, nudge the
   primary's lightness (away from the body) + saturation just enough that the prop still reads as its own clay. */
export function srgbToOklab(r, g, b) {
  const lin = (c) => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
  const R = lin(r), G = lin(g), B = lin(b);
  const l = 0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B;
  const m = 0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B;
  const s = 0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B;
  const l_ = Math.cbrt(l), m_ = Math.cbrt(m), s_ = Math.cbrt(s);
  return [
    0.2104542553 * l_ + 0.7936177850 * m_ - 0.0040720468 * s_,
    1.9779984951 * l_ - 2.4285922050 * m_ + 0.4505937099 * s_,
    0.0259040371 * l_ + 0.7827717662 * m_ - 0.8086757660 * s_,
  ];
}
export function oklabOfHex(hex) {
  const [r, g, b] = hexToRgb(hex);
  const [L, a, bb] = srgbToOklab(r, g, b);
  return { L, a, b: bb };
}
export function oklabDelta(hexA, hexB) {
  const a = oklabOfHex(hexA), b = oklabOfHex(hexB);
  return Math.hypot(a.L - b.L, a.a - b.a, a.b - b.b);
}
export function ensureBodyContrast(hex, bodyHex, opts = {}) {
  if (!bodyHex) return { hex, adjusted: false, deltaE: null, deltaL: null, before: hex, beforeDeltaE: null, bodyColor: bodyHex || null };
  const minDelta = opts.minDelta ?? 0.13;
  const cand = oklabOfHex(hex), body = oklabOfHex(bodyHex);
  const dE = Math.hypot(cand.L - body.L, cand.a - body.a, cand.b - body.b);
  const dL = cand.L - body.L;
  if (dE >= minDelta) return { hex, adjusted: false, deltaE: +dE.toFixed(4), deltaL: +dL.toFixed(4), before: hex, beforeDeltaE: +dE.toFixed(4), bodyColor: bodyHex };
  const [r, g, b] = hexToRgb(hex);
  const [h, s, l] = rgbToHsl(r, g, b);
  const [br, bg, bb2] = hexToRgb(bodyHex);
  const bL = rgbToHsl(br, bg, bb2)[2];
  const dir = l >= bL ? 1 : -1;   // move AWAY from the body's lightness first
  // gentle steps: take the FIRST nudge that clears the threshold (don't over-wash a pastel colour)
  const tries = [[dir * 0.06, 0.07], [dir * 0.09, 0.09], [dir * 0.12, 0.11], [dir * 0.16, 0.14],
    [-dir * 0.07, 0.09], [-dir * 0.10, 0.11], [-dir * 0.14, 0.13], [-dir * 0.18, 0.16], [dir * 0.20, 0.18]];
  let best = null, first = null;
  for (const [dl, ds] of tries) {
    const nl = Math.max(0.40, Math.min(0.90, l + dl));
    const ns = Math.max(0.14, Math.min(0.58, s + ds));
    const c = rgbToHex(...hslToRgb(h, ns, nl));
    const co = oklabOfHex(c);
    const ce = Math.hypot(co.L - body.L, co.a - body.a, co.b - body.b);
    const cand2 = { hex: c, deltaE: ce, deltaL: co.L - body.L };
    if (!best || ce > best.deltaE) best = cand2;
    if (!first && ce >= minDelta + 0.01) first = cand2;
  }
  const pick = first || best;
  if (!pick || pick.deltaE <= dE + 0.004) {
    return { hex, adjusted: false, deltaE: +dE.toFixed(4), deltaL: +dL.toFixed(4), before: hex, beforeDeltaE: +dE.toFixed(4), bodyColor: bodyHex };
  }
  return { hex: pick.hex, adjusted: true, deltaE: +pick.deltaE.toFixed(4), deltaL: +pick.deltaL.toFixed(4), before: hex, beforeDeltaE: +dE.toFixed(4), bodyColor: bodyHex };
}

/** soft sibling accent: a slightly deeper, a touch more saturated analogue of the primary */
export function siblingAccent(primaryHsl) {
  const [h, s, l] = primaryHsl;
  const out = hslToRgb(h + 0.055, Math.min(0.42, s + 0.10), Math.max(0.55, l - 0.13));
  return rgbToHex(out[0], out[1], out[2]);
}

/* ---------------------------------------------------------------- palette extraction */
/**
 * Extract two clay-family colours from an RGBA cutout.
 * @param {{data: Uint8ClampedArray|Uint8Array, width: number, height: number}} img
 * @returns {{primary:string, accent:string, rawPrimary:string, rawAccent:string|null, accentSource:string, pixels:number}}
 */
export function extractClayPalette(img, opts = {}) {
  const { data, width: w, height: h } = img;
  const n = w * h;
  const step = Math.max(1, Math.floor(Math.sqrt(n / 26000)));   // sample ≈26k pixels max → instant on phones
  const bins = new Map();
  let totalW = 0;
  const alphaAt = (x, y) => (x < 0 || y < 0 || x >= w || y >= h) ? 0 : data[(y * w + x) * 4 + 3];
  for (let y = 0; y < h; y += step) {
    for (let x = 0; x < w; x += step) {
      const k = (y * w + x) * 4;
      if (data[k + 3] < 170) continue;      // v9.1: ignore feather/halo pixels — only solid cutout core votes
      const r = data[k] / 255, g = data[k + 1] / 255, b = data[k + 2] / 255;
      const [hh, ss, ll] = rgbToHsl(r, g, b);
      // deep shadow / blown highlight pixels vote less
      let wgt = 1 + ss * 1.15;
      if (ll < 0.07 || ll > 0.97) wgt *= 0.30;
      // v9.1 background / shadow residue suppression (Andrew v9.0 review — blue mug picked a pink-ish primary):
      //   · dark neutral pixels = cast-shadow / dark outline crumbs → almost no vote
      //   · bright neutral pixels = leftover white backdrop / glare → little vote
      //   · cutout-edge pixels (a neighbour is transparent) = contaminated halo → little vote
      if (ss < 0.10 && ll < 0.34) wgt *= 0.22;
      if (ss < 0.08 && ll > 0.88) wgt *= 0.25;
      if (alphaAt(x - 1, y) < 128 || alphaAt(x + 1, y) < 128 || alphaAt(x, y - 1) < 128 || alphaAt(x, y + 1) < 128) wgt *= 0.35;
      const key = ss < 0.10
        ? `n${Math.min(4, Math.floor(ll * 5))}`
        : `h${Math.floor(hh * 18)}s${Math.min(2, Math.floor(ss * 3))}l${Math.min(2, Math.floor(ll * 3))}`;
      let bin = bins.get(key);
      if (!bin) { bin = { r: 0, g: 0, b: 0, w: 0, n: 0, hh: 0, ss: 0, ll: 0 }; bins.set(key, bin); }
      bin.r += r * wgt; bin.g += g * wgt; bin.b += b * wgt; bin.w += wgt; bin.n += 1;
      bin.hh += hh * wgt; bin.ss += ss * wgt; bin.ll += ll * wgt;
      totalW += wgt;
    }
  }
  const list = Array.from(bins.values()).map((b) => ({
    r: b.r / b.w, g: b.g / b.w, b: b.b / b.w,
    h: b.hh / b.w, s: b.ss / b.w, l: b.ll / b.w,
    w: b.w, n: b.n, share: b.w / Math.max(1e-6, totalW),
  }));
  if (!list.length) {
    // empty / fully transparent input → calm neutral clay defaults
    const p = clayizeHex(CLAY_PROPS.mug.defaults.primary);
    return { primary: p, accent: CLAY_IVORY, rawPrimary: CLAY_PROPS.mug.defaults.primary, rawAccent: null, accentSource: 'default', pixels: 0 };
  }
  list.sort((a, b) => b.w - a.w);
  // the primary = strongest weighted bucket, blended a little with the 2nd bucket of similar hue (less noise)
  const top = list[0];
  let pR = top.r, pG = top.g, pB = top.b;
  if (list[1] && hueDist(list[1].h, top.h) < 0.08 && list[1].s >= 0.10) {
    const share = Math.min(0.45, list[1].w / top.w);
    pR = pR * (1 - share) + list[1].r * share; pG = pG * (1 - share) + list[1].g * share; pB = pB * (1 - share) + list[1].b * share;
  }
  const prim = clayizeRgb(pR, pG, pB);
  const primary = rgbToHex(prim.rgb[0], prim.rgb[1], prim.rgb[2]);
  const rawPrimary = rgbToHex(pR, pG, pB);

  // accent = strongest bucket clearly different from the primary (in hue, saturation or lightness)
  let accentBin = null, best = 0;
  for (let i = 1; i < list.length; i++) {
    const b = list[i];
    if (b.share < 0.025) continue;
    const d = colourDistance(b, top);
    if (d < 0.24) continue;
    const score = b.share * (0.55 + d);
    if (score > best) { best = score; accentBin = b; }
  }
  let accent, rawAccent = null, accentSource;
  if (accentBin) {
    // accent a touch livelier than the primary but still clay-soft
    const a = clayizeRgb(accentBin.r, accentBin.g, accentBin.b, { sMin: 0.20, sMax: 0.46, lMin: 0.56, lMax: 0.84 });
    accent = rgbToHex(a.rgb[0], a.rgb[1], a.rgb[2]);
    rawAccent = rgbToHex(accentBin.r, accentBin.g, accentBin.b);
    accentSource = 'photo';
  } else {
    // single-colour photo → warm ivory, unless the primary itself is already ivory-ish → deeper sibling
    const pDistIvory = colourDistance({ h: prim.hsl[0], s: prim.hsl[1], l: prim.hsl[2] }, { h: 0.105, s: 0.26, l: 0.89 });
    if (pDistIvory < 0.16) {
      accent = siblingAccent(prim.hsl);
      accentSource = 'sibling';
    } else {
      accent = CLAY_IVORY;
      accentSource = 'ivory';
    }
  }
  if (accent === primary) { accent = siblingAccent(prim.hsl); accentSource = 'sibling'; }
  return { primary, accent, rawPrimary, rawAccent, accentSource, pixels: Math.round(totalW) };
}

function hueDist(a, b) {
  let d = Math.abs(a - b) % 1;
  return Math.min(d, 1 - d);
}
function colourDistance(a, b) {
  const dh = hueDist(a.h, b.h) * 1.25;
  const dl = a.l - b.l, ds = (a.s - b.s) * 0.6;
  // low-saturation colours have unreliable hue → damp the hue term
  const hWeight = Math.min(a.s, b.s) < 0.12 ? 0.25 : 1;
  return Math.sqrt((dh * hWeight) ** 2 + dl * dl + ds * ds);
}

/* ---------------------------------------------------------------- silhouette features */
/**
 * Measure aspect / solidity / circularity from an alpha mask.
 * @param {{data?: Uint8ClampedArray|Uint8Array, width: number, height: number, mask?: Uint8Array}} img
 *   give the RGBA `data` (alpha ≥ 128 = object) or a binary `mask` (1 = object)
 */
export function silhouetteFeatures(img) {
  const w = img.width, h = img.height;
  const data = img.data || null;
  const maskArr = img.mask || null;
  const on = (x, y) => {
    const i = y * w + x;
    return maskArr ? maskArr[i] > 0 : data[i * 4 + 3] >= 128;
  };
  let minX = w, maxX = -1, minY = h, maxY = -1, area = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!on(x, y)) continue;
      area++;
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
    }
  }
  if (area < 16) {
    return { area, bbox: { w: 0, h: 0 }, tall: 1, aspect: 1, solidity: 0, circularity: 0, perimeter: 0, hullArea: 0 };
  }
  const bw = maxX - minX + 1, bh = maxY - minY + 1;
  // boundary points (for the convex hull) + contour-traced perimeter (Moore, diagonal steps √2)
  const pts = [];
  const stepB = Math.max(1, Math.floor(Math.sqrt(area / 9000)));
  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      if (!on(x, y)) continue;
      const left = x === 0 || !on(x - 1, y);
      const right = x === w - 1 || !on(x + 1, y);
      const up = y === 0 || !on(x, y - 1);
      const down = y === h - 1 || !on(x, y + 1);
      if ((left || right || up || down) && ((x - minX) % stepB === 0) && ((y - minY) % stepB === 0)) pts.push([x, y]);
    }
  }
  const perimeter = tracePerimeter(on, w, h, minX, minY, maxX, maxY);
  const hull = convexHull(pts);
  const hullArea = Math.max(0.5, polygonArea(hull));
  const solidity = Math.min(1, area / hullArea);
  const circularity = Math.min(1, (4 * Math.PI * area) / Math.max(1e-6, perimeter * perimeter));
  return {
    area, bbox: { w: bw, h: bh }, tall: bh / Math.max(1, bw), aspect: bw / Math.max(1, bh),
    solidity: +solidity.toFixed(4), circularity: +circularity.toFixed(4), perimeter: +perimeter.toFixed(1), hullArea: +hullArea.toFixed(1),
  };
}

/** Moore-neighbour contour trace from the top-left-most pixel; diagonal steps count √2. */
function tracePerimeter(on, w, h, minX, minY, maxX, maxY) {
  let sx = -1, sy = -1;
  outer: for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) if (on(x, y)) { sx = x; sy = y; break outer; }
  }
  if (sx < 0) return 0;
  const DX = [1, 1, 0, -1, -1, -1, 0, 1], DY = [0, 1, 1, 1, 0, -1, -1, -1]; // clockwise: E SE S SW W NW N NE
  const SQ2 = Math.SQRT2;
  let cx = sx, cy = sy, back = 4; // start: pretend we arrived from the west (outside)
  const seen = new Set();
  let per = 0, guard = 0;
  const maxSteps = Math.max(64, (maxX - minX + maxY - minY + 4) * 12);
  while (guard++ < maxSteps) {
    const key = (cy * 100003 + cx) * 8 + back;
    if (seen.has(key)) break;
    seen.add(key);
    let found = -1;
    for (let k = 1; k <= 8; k++) {
      const d = (back + k) & 7;
      const nx = cx + DX[d], ny = cy + DY[d];
      if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
      if (on(nx, ny)) { found = d; break; }
    }
    if (found < 0) break;
    const nx = cx + DX[found], ny = cy + DY[found];
    per += (found & 1) ? SQ2 : 1;
    cx = nx; cy = ny;
    back = (found + 4) & 7;
  }
  return per;
}

function convexHull(points) {
  if (points.length <= 2) return points.slice();
  const p = points.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower = [];
  for (const q of p) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop();
    lower.push(q);
  }
  const upper = [];
  for (let i = p.length - 1; i >= 0; i--) {
    const q = p[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop();
    upper.push(q);
  }
  lower.pop(); upper.pop();
  return lower.concat(upper);
}
function polygonArea(poly) {
  let a = 0;
  for (let i = 0, n = poly.length; i < n; i++) {
    const p = poly[i], q = poly[(i + 1) % n];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return Math.abs(a) / 2;
}

/* ---------------------------------------------------------------- prop profiles + scoring
   Each clay prop's silhouette signature measured on the same pixel metrics the matcher uses
   (calibrated on synthetic silhouette renders — see work/clay-v9/test_matcher.mjs). */
export const CLAY_PROFILES = {
  mug:        { tall: 1.00, solidity: 0.89, circularity: 0.66 },
  bottle:     { tall: 1.62, solidity: 0.96, circularity: 0.64 },
  pen:        { tall: 3.80, solidity: 0.95, circularity: 0.43 },
  book:       { tall: 1.52, solidity: 0.97, circularity: 0.74 },
  ball:       { tall: 1.00, solidity: 0.985, circularity: 0.90 },
  box:        { tall: 0.95, solidity: 0.965, circularity: 0.79 },
  hat:        { tall: 0.98, solidity: 0.96, circularity: 0.84 },
  crown:      { tall: 1.00, solidity: 0.78, circularity: 0.50 },
  flower:     { tall: 1.00, solidity: 0.92, circularity: 0.62 },
  star:       { tall: 1.00, solidity: 0.58, circularity: 0.28 },
  leaf:       { tall: 1.45, solidity: 0.91, circularity: 0.64 },
  headphones: { tall: 1.00, solidity: 0.45, circularity: 0.50 },
};

const W_TALL = 1.00, W_SOL = 1.15, W_CIRC = 1.00;

/** score all 12 props for one silhouette feature set → sorted ranking (best first) */
export function rankClayProps(features) {
  const tall = Math.max(0.2, features.tall || 1);
  const sol = features.solidity ?? 0.9;
  const circ = features.circularity ?? 0.7;
  const out = CLAY_PROP_IDS.map((id) => {
    const p = CLAY_PROFILES[id];
    const d = W_TALL * Math.abs(Math.log(tall / p.tall))
      + W_SOL * Math.abs(sol - p.solidity)
      + W_CIRC * Math.abs(circ - p.circularity);
    return { id, name: CLAY_PROPS[id].name, distance: +d.toFixed(4), score: +Math.max(0, Math.exp(-1.8 * d)).toFixed(4) };
  });
  out.sort((a, b) => a.distance - b.distance);
  return out;
}

/**
 * Full clay match from ONE cutout image (RGBA pixels; alpha ≥ 128 = object).
 * @returns {{propId:string, name:string, primary:string, accent:string, features:object, ranking:Array, confidence:number, palette:object}}
 */
export function matchClay(cutout, opts = {}) {
  const palette = extractClayPalette(cutout, opts);
  const features = silhouetteFeatures(cutout);
  const ranking = rankClayProps(features);
  const top = ranking[0];
  const second = ranking[1];
  const confidence = second ? +Math.max(0, top.score - second.score).toFixed(3) : 1;
  return {
    propId: top.id, name: top.name, primary: palette.primary, accent: palette.accent,
    features, ranking, confidence, confidenceLow: confidence < LOW_CONFIDENCE, palette,
    features3: { tall: +features.tall.toFixed(3), solidity: features.solidity, circularity: features.circularity },
  };
}

/** lightweight match from scalar features only (debug / tests) */
export function matchClayFromFeatures(features) {
  const ranking = rankClayProps(features);
  return { propId: ranking[0].id, name: ranking[0].name, ranking, features };
}
