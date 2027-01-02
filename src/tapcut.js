import { clamp } from './utils.js';
import { cropGeom, morph } from './photo.js';

/* ================================================================== v8.5 tap-to-cut (100% on-device, zero upload)
   "손가락으로 누르면 해당 물체를 딸 수 있게" — v8.5 perceptual boundary + touch fix

   The user taps the object on a frozen frame. That tap coordinate (source-frame pixel) is the FOREGROUND SEED:

     1) AI matte present (ORMbg, Apache-2.0) — label its connected blobs and pick the blob NEAREST to the tap
        (the blob under the finger, else the closest one within finger reach).
     2) Perceptual colour split (v8.5) — inside the chosen blob, grow the region around the tap in a perceptual
        colour space (OKLab, ΔE×100 instead of raw RGB L1) with an EDGE/GRADIENT BARRIER: a strong edge between
        a pixel and the seed colour stops the growth, so a same-ish coloured neighbour or a shaded contact
        seam no longer floods into the mask. The split is accepted only when the grown region is a real share
        of the blob (5–92 %) and the removed part is clearly different (ΔE) with a real edge along the cut.
        Enclosed holes (logos etc.) are filled back.
     3) Background / shadow trim (v8.5) — the AI matte can keep a cast floor shadow or a thin background halo.
        From the OUTER boundary of the blob, flood only through pixels that are background-like (OKLab ΔE to
        the background ring outside the blob) or cast-shadow-like (same hue as the background, 45–94 % of its
        luminance, low gradient). Strong object edges stop the flood. Shadow trim is capped (≤45 % of the blob)
        so a translucent glass bottle is not eaten.
     4) Neighbour fragments: a single object can come out of the matte as several broken blobs (glass, water,
        specular holes). Nearby fragments within R are adopted only when they are small or colour-compatible
        with the tap region — a different-coloured neighbour blob is not adopted.
     5) Tap NOT on the AI matte (offline / missed) — the same OKLab + edge-barrier region grow runs on the raw
        photo pixels from the tap colour.
     6) Edge finishing (v8.5) — the final binary silhouette gets a 1-px inward FEATHER alpha and EDGE COLOUR
        DECONTAMINATION (edge colours are rebuilt from the interior clay/object colours instead of the mixed
        background-contaminated boundary pixels), producing a soft anti-aliased RGBA cutout canvas plus the
        binary mask the 3D pipeline consumes.
     7) Touch fix (camera.js) — `+ Add` / `- Erase` brush edits the same crop-space mask, `Undo` steps back
        one stroke, `redrawCutout()` rebuilds the cutout canvas and the caller re-runs analyzeLasso.

   HONEST LIMITS: ORMbg takes no click/box prompt and we do not ship SAM (no 400 MB+ click-segmentation model
   on a 0-won, on-device web build). This is still "tap → perceptual region / blob at the tap", not SAM-level
   promptable segmentation: two touching objects of the SAME colour with no edge between them cannot be split
   by colour alone (the gradient barrier can only stop where an edge/shading seam exists), and a strongly
   multi-coloured single object can only split along the accepted share / edge rules. */

/* ---------------------------------------------------------------- OKLab perceptual colour space (ΔE×100 scale) */
function buildLab(data, w, h) {
  const n = w * h;
  const L = new Float32Array(n), A = new Float32Array(n), B = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const k = i * 4;
    let r = data[k] / 255, g = data[k + 1] / 255, b = data[k + 2] / 255;
    r = r <= 0.04045 ? r / 12.92 : Math.pow((r + 0.055) / 1.055, 2.4);
    g = g <= 0.04045 ? g / 12.92 : Math.pow((g + 0.055) / 1.055, 2.4);
    b = b <= 0.04045 ? b / 12.92 : Math.pow((b + 0.055) / 1.055, 2.4);
    const l_ = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
    const m_ = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
    const s_ = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
    L[i] = (0.2104542553 * l_ + 0.7936177850 * m_ - 0.0040720468 * s_) * 100;
    A[i] = (1.9779984951 * l_ - 2.4285922050 * m_ + 0.4505937099 * s_) * 100;
    B[i] = (0.0259040371 * l_ + 0.7827717662 * m_ - 0.8086757660 * s_) * 100;
  }
  return { L, A, B };
}

/** OKLab gradient magnitude per pixel (central difference on L/a/b) — the edge barrier strength */
function buildGrad(lab, w, h) {
  const { L, A, B } = lab;
  const n = w * h;
  const g = new Float32Array(n);
  for (let y = 0; y < h; y++) {
    const ym = y > 0 ? y - 1 : y, yp = y < h - 1 ? y + 1 : y;
    for (let x = 0; x < w; x++) {
      const xm = x > 0 ? x - 1 : x, xp = x < w - 1 ? x + 1 : x;
      const iL = y * w + xm, iR = y * w + xp, iU = ym * w + x, iD = yp * w + x;
      const gxL = (L[iR] - L[iL]) * 0.5, gyL = (L[iD] - L[iU]) * 0.5;
      const gxA = (A[iR] - A[iL]) * 0.5, gyA = (A[iD] - A[iU]) * 0.5;
      const gxB = (B[iR] - B[iL]) * 0.5, gyB = (B[iD] - B[iU]) * 0.5;
      g[y * w + x] = Math.sqrt(gxL * gxL + gyL * gyL + gxA * gxA + gyA * gyA + gxB * gxB + gyB * gyB);
    }
  }
  return g;
}

function dE(lab, i, m) {
  const dL = lab.L[i] - m[0], dA = lab.A[i] - m[1], dB = lab.B[i] - m[2];
  return Math.sqrt(dL * dL + dA * dA + dB * dB);
}

function countMask(mask) {
  let c = 0;
  for (let i = 0; i < mask.length; i++) if (mask[i]) c++;
  return c;
}

/** label 4-connected foreground blobs; remember each blob's pixels, nearest pixel to the tap and Lab mean */
function componentsOf(fg, w, h, seed, lab) {
  const n = w * h;
  const label = new Int32Array(n);
  const comps = [];
  let cur = 0;
  const stack = [];
  for (let i = 0; i < n; i++) {
    if (!fg[i] || label[i]) continue;
    cur++;
    stack.length = 0;
    stack.push(i);
    label[i] = cur;
    let area = 0, minD = Infinity, minI = i;
    let sL = 0, sA = 0, sB = 0;
    const pixels = [];
    while (stack.length) {
      const idx = stack.pop();
      area++;
      pixels.push(idx);
      if (lab) { sL += lab.L[idx]; sA += lab.A[idx]; sB += lab.B[idx]; }
      const x = idx % w, y = (idx - x) / w;
      const dx = x + 0.5 - seed.x, dy = y + 0.5 - seed.y;
      const d = Math.sqrt(dx * dx + dy * dy);
      if (d < minD) { minD = d; minI = idx; }
      if (x > 0) { const j = idx - 1; if (fg[j] && !label[j]) { label[j] = cur; stack.push(j); } }
      if (x < w - 1) { const j = idx + 1; if (fg[j] && !label[j]) { label[j] = cur; stack.push(j); } }
      if (y > 0) { const j = idx - w; if (fg[j] && !label[j]) { label[j] = cur; stack.push(j); } }
      if (y < h - 1) { const j = idx + w; if (fg[j] && !label[j]) { label[j] = cur; stack.push(j); } }
    }
    comps.push({ id: cur, area, minD, minI, pixels, mean: lab ? [sL / area, sA / area, sB / area] : null });
  }
  return { label, comps };
}

/** v8.2/v8.5: one object can come out of the matte as several broken blobs (glass, water, specular holes).
    Grow the chosen blob up to R px through gaps and adopt every blob it touches — but (v8.5) skip a nearby
    blob that is large AND clearly a different colour from the tap region (a touching neighbour object). */
function mergeNearbyBlobs(label, comps, chosen, w, h, R, opts = {}) {
  const n = w * h;
  const out = new Uint8Array(n);
  const dist = new Int16Array(n).fill(-1);
  const byId = new Map(comps.map((c) => [c.id, c]));
  const adopted = new Set([chosen.id]);
  const merged = [];
  const seedMean = opts.mean || null;
  const maxD = opts.mergeDE ?? 13;
  const skipped = [];
  const queue = [];
  for (const i of chosen.pixels) { out[i] = 1; dist[i] = 0; queue.push(i); }
  let head = 0;
  while (head < queue.length) {
    const idx = queue[head++];
    const d = dist[idx];
    if (d >= R) continue;
    const x = idx % w, y = (idx - x) / w;
    const pushNb = (j) => {
      if (out[j]) { if (dist[j] < 0) { dist[j] = d + 1; queue.push(j); } return; }
      if (label[j]) {
        const id = label[j];
        if (adopted.has(id)) return;
        const c = byId.get(id);
        if (!c) return;
        // v8.5 guard: a big different-coloured neighbour blob is a separate object, not a fragment of this one
        if (seedMean && c.mean && c.area > chosen.area * 0.32) {
          const cL = c.mean[0] - seedMean[0], cA = c.mean[1] - seedMean[1], cB = c.mean[2] - seedMean[2];
          const cd = Math.sqrt(cL * cL + cA * cA + cB * cB);
          if (cd > maxD) { skipped.push(id); adopted.add(id); return; }
        }
        adopted.add(id);
        merged.push(id);
        for (const p of c.pixels) { if (!out[p]) { out[p] = 1; dist[p] = d + 1; queue.push(p); } }
        return;
      }
      if (dist[j] < 0) { dist[j] = d + 1; queue.push(j); }
    };
    if (x > 0) pushNb(idx - 1);
    if (x < w - 1) pushNb(idx + 1);
    if (y > 0) pushNb(idx - w);
    if (y < h - 1) pushNb(idx + w);
  }
  return { mask: out, adopted: adopted.size, merged, skipped };
}

/** local colour of the tap in OKLab: mean + mean absolute ΔE over a small disc around the start pixel */
function colourStats(lab, w, h, startIdx, allowed) {
  const sx = startIdx % w, sy = (startIdx - sx) / w;
  const r0 = Math.max(3, Math.round(0.022 * Math.min(w, h)));
  let sL = 0, sA = 0, sB = 0, c = 0;
  for (let y = Math.max(0, sy - r0); y <= Math.min(h - 1, sy + r0); y++) {
    for (let x = Math.max(0, sx - r0); x <= Math.min(w - 1, sx + r0); x++) {
      const dx = x - sx, dy = y - sy;
      if (dx * dx + dy * dy > r0 * r0) continue;
      const i = y * w + x;
      if (allowed && !allowed[i]) continue;
      sL += lab.L[i]; sA += lab.A[i]; sB += lab.B[i]; c++;
    }
  }
  if (!c) { sL = lab.L[startIdx]; sA = lab.A[startIdx]; sB = lab.B[startIdx]; c = 1; }
  const mean = [sL / c, sA / c, sB / c];
  let mad = 0, mc = 0;
  for (let y = Math.max(0, sy - r0); y <= Math.min(h - 1, sy + r0); y++) {
    for (let x = Math.max(0, sx - r0); x <= Math.min(w - 1, sx + r0); x++) {
      const dx = x - sx, dy = y - sy;
      if (dx * dx + dy * dy > r0 * r0) continue;
      const i = y * w + x;
      if (allowed && !allowed[i]) continue;
      const dL = lab.L[i] - mean[0], dA = lab.A[i] - mean[1], dB = lab.B[i] - mean[2];
      mad += Math.sqrt(dL * dL + dA * dA + dB * dB); mc++;
    }
  }
  const avgMad = mc ? mad / mc : 2.5;
  // ΔE×100 tolerance: tight for flat clay colours, looser for textured/noisy surfaces (still perceptually scaled)
  const T = clamp(9.0 + 2.5 * avgMad, 9.0, 26);
  return { mean, mad: avgMad, T, r0 };
}

/** OKLab region grow from the tap colour with an EDGE/GRADIENT BARRIER (v8.5).
    A neighbour joins only when its colour is within T of the tap colour AND it does not sit across a strong
    edge whose colour already steps away from the tap colour (so contact seams stop the flood). */
function colourGrow(lab, grad, w, h, startIdx, allowed, stats, opts = {}) {
  const n = w * h;
  const mask = new Uint8Array(n);
  const mean = stats.mean, T = stats.T;
  const barrier = opts.barrier ?? 9.5;
  const tight = T * 0.5;
  if (allowed && !allowed[startIdx]) return mask;
  const stack = [startIdx];
  mask[startIdx] = 1;
  while (stack.length) {
    const idx = stack.pop();
    const x = idx % w, y = (idx - x) / w;
    const tryPush = (j) => {
      if (mask[j]) return;
      if (allowed && !allowed[j]) return;
      const de = dE(lab, j, mean);
      if (de > T) return;
      // edge barrier: a strong gradient pixel whose colour already differs from the tap colour is a boundary
      if (grad[j] > barrier && de > tight) return;
      mask[j] = 1; stack.push(j);
    };
    if (x > 0) tryPush(idx - 1);
    if (x < w - 1) tryPush(idx + 1);
    if (y > 0) tryPush(idx - w);
    if (y < h - 1) tryPush(idx + w);
  }
  return mask;
}

/** mean ΔE×100 of the excluded part of a blob vs the tap colour, plus edge strength along the cut */
function cutStats(lab, grad, w, h, compMask, grown, mean) {
  let sum = 0, c = 0;
  let edgeSum = 0, edgeN = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (!grown[i]) {
        if (compMask[i]) {
          const dL = lab.L[i] - mean[0], dA = lab.A[i] - mean[1], dB = lab.B[i] - mean[2];
          sum += Math.sqrt(dL * dL + dA * dA + dB * dB); c++;
        }
        continue;
      }
      // grown pixel on the boundary touching an excluded comp pixel → the cut edge strength
      const left = x > 0 ? i - 1 : i, right = x < w - 1 ? i + 1 : i, up = y > 0 ? i - w : i, down = y < h - 1 ? i + w : i;
      const touch = (compMask[left] && !grown[left]) || (compMask[right] && !grown[right])
        || (compMask[up] && !grown[up]) || (compMask[down] && !grown[down]);
      if (touch) { edgeSum += grad[i]; edgeN++; }
    }
  }
  return { excludedDE: c ? sum / c : 0, cutEdge: edgeN ? edgeSum / edgeN : 0, excludedN: c, cutN: edgeN };
}

/** fill enclosed holes (background enclosed by the mask — e.g. a dark logo inside the tapped colour) */
function fillHoles(mask, w, h) {
  const n = w * h;
  const out = new Uint8Array(mask);
  const seen = new Uint8Array(n);
  const stack = [];
  const seedBg = (i) => { if (!out[i] && !seen[i]) { seen[i] = 1; stack.push(i); } };
  for (let x = 0; x < w; x++) { seedBg(x); seedBg((h - 1) * w + x); }
  for (let y = 0; y < h; y++) { seedBg(y * w); seedBg(y * w + w - 1); }
  while (stack.length) {
    const idx = stack.pop();
    const x = idx % w, y = (idx - x) / w;
    if (x > 0 && !out[idx - 1] && !seen[idx - 1]) { seen[idx - 1] = 1; stack.push(idx - 1); }
    if (x < w - 1 && !out[idx + 1] && !seen[idx + 1]) { seen[idx + 1] = 1; stack.push(idx + 1); }
    if (y > 0 && !out[idx - w] && !seen[idx - w]) { seen[idx - w] = 1; stack.push(idx - w); }
    if (y < h - 1 && !out[idx + w] && !seen[idx + w]) { seen[idx + w] = 1; stack.push(idx + w); }
  }
  for (let i = 0; i < n; i++) if (!out[i] && !seen[i]) out[i] = 1;
  return out;
}

/** fill only SMALL enclosed holes (≤ maxRatio of the mask) — labels, glossy reflections, matte drop-outs —
    while leaving real openings like a mug-handle loop (usually 15–25 % of the object) transparent */
function fillSmallHoles(mask, w, h, maxRatio = 0.08) {
  const n = w * h;
  const out = new Uint8Array(mask);
  let fgArea = 0;
  for (let i = 0; i < n; i++) if (out[i]) fgArea++;
  const seen = new Uint8Array(n);
  const stack = [];
  const seedBg = (i) => { if (!out[i] && !seen[i]) { seen[i] = 1; stack.push(i); } };
  for (let x = 0; x < w; x++) { seedBg(x); seedBg((h - 1) * w + x); }
  for (let y = 0; y < h; y++) { seedBg(y * w); seedBg(y * w + w - 1); }
  const flood = (i0) => {
    const q = [i0]; seen[i0] = 1;
    let head = 0;
    while (head < q.length) {
      const idx = q[head++];
      const x = idx % w, y = (idx - x) / w;
      const nb = [];
      if (x > 0) nb.push(idx - 1);
      if (x < w - 1) nb.push(idx + 1);
      if (y > 0) nb.push(idx - w);
      if (y < h - 1) nb.push(idx + w);
      for (const j of nb) if (!out[j] && !seen[j]) { seen[j] = 1; q.push(j); }
    }
    return q;
  };
  while (stack.length) flood(stack.pop());
  for (let i = 0; i < n; i++) {
    if (out[i] || seen[i]) continue;
    const hole = flood(i);
    if (hole.length <= fgArea * maxRatio) for (const p of hole) out[p] = 1;
  }
  return out;
}

/* ---------------------------------------------------------------- v8.5 background ring model + shadow/halo trim */
function kmeansLab(pixels, lab, k = 3) {
  if (!pixels.length) return [];
  const step = Math.max(1, Math.floor(pixels.length / 900));
  const pts = [];
  for (let i = 0; i < pixels.length; i += step) pts.push(pixels[i]);
  const centers = [];
  for (let c = 0; c < k; c++) {
    const p = pts[Math.floor((c + 0.5) * pts.length / k) % pts.length];
    centers.push([lab.L[p], lab.A[p], lab.B[p], 0]);
  }
  for (let it = 0; it < 8; it++) {
    for (const c of centers) { c[3] = 0; c[4] = 0; c[5] = 0; c[6] = 0; }
    for (const p of pts) {
      const L = lab.L[p], A = lab.A[p], B = lab.B[p];
      let bi = 0, bd = Infinity;
      for (let c = 0; c < centers.length; c++) {
        const cc = centers[c];
        const dL = L - cc[0], dA = A - cc[1], dB = B - cc[2];
        const d = dL * dL + dA * dA + dB * dB;
        if (d < bd) { bd = d; bi = c; }
      }
      const c = centers[bi];
      c[3] += L; c[4] += A; c[5] += B; c[6]++;
    }
    for (const c of centers) if (c[6]) { c[0] = c[3] / c[6]; c[1] = c[4] / c[6]; c[2] = c[5] / c[6]; }
  }
  return centers.filter((c) => c[6] > 0).map((c) => ({ L: c[0], A: c[1], B: c[2], n: c[6] }));
}

/** sample PURE background just outside the mask → OKLab clusters.
    v8.5: skip the 1-px contact band (anti-aliased edge blends live there) and skip high-gradient pixels, so the
    background model is the real wall/table colour, not the object's own blurred edge. */
function bgRingModel(mask, lab, grad, w, h) {
  const n = w * h;
  const dilateN = (src, r) => {
    let cur = new Uint8Array(n);
    for (let i = 0; i < n; i++) cur[i] = src[i] ? 1 : 0;
    for (let step = 0; step < r; step++) {
      const nxt = new Uint8Array(cur);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const i = y * w + x;
          if (cur[i]) continue;
          if ((x > 0 && cur[i - 1]) || (x < w - 1 && cur[i + 1]) || (y > 0 && cur[i - w]) || (y < h - 1 && cur[i + w])) nxt[i] = 1;
        }
      }
      cur = nxt;
    }
    return cur;
  };
  const inner = dilateN(mask, 2);
  const outer = dilateN(mask, 6);
  const ring = [], fallback = [];
  for (let i = 0; i < n; i++) {
    if (mask[i] || !outer[i]) continue;
    if (grad[i] > 7.5) continue;
    if (!inner[i]) ring.push(i); else fallback.push(i);
  }
  const pts = ring.length >= 24 ? ring : (ring.concat(fallback));
  return kmeansLab(pts, lab, 3);
}

function nearestBg(clusters, L, A, B) {
  let bi = 0, bd = Infinity;
  for (let c = 0; c < clusters.length; c++) {
    const cc = clusters[c];
    const dL = L - cc.L, dA = A - cc.A, dB = B - cc.B;
    const d = Math.sqrt(dL * dL + dA * dA + dB * dB);
    if (d < bd) { bd = d; bi = c; }
  }
  return { cluster: clusters[bi], dE: bd };
}

/** v8.5: trim a cast shadow / thin background halo that came attached to the AI matte.
    Flood outward-in from the blob boundary through pixels that are background-like (thin halo band) or
    cast-shadow-like (same hue as the background, darker, low gradient). Strong edges stop the flood. */
function trimOuterBackground(mask, lab, grad, w, h, opts = {}) {
  const n = w * h;
  const origArea = countMask(mask);
  const out = new Uint8Array(mask);
  const info = { trimmedHalo: 0, trimmedShadow: 0, trimSkipped: false, bgClusters: 0 };
  if (origArea < 24) return { mask: out, info };
  const clusters = bgRingModel(mask, lab, grad, w, h);
  info.bgClusters = clusters.length;
  if (!clusters.length) return { mask: out, info };
  const barrier = opts.barrier ?? 9.5;
  // object mean colour inside the mask (to protect the object's own colours)
  let mL = 0, mA = 0, mB = 0, mc = 0;
  const step = Math.max(1, Math.floor(origArea / 3000));
  for (let i = 0; i < n; i += step) if (mask[i]) { mL += lab.L[i]; mA += lab.A[i]; mB += lab.B[i]; mc++; }
  const objMean = [mL / Math.max(1, mc), mA / Math.max(1, mc), mB / Math.max(1, mc)];

  const removableHalo = new Uint8Array(n);
  const removableShadow = new Uint8Array(n);
  const seen = new Uint8Array(n);
  const queue = [];
  // seed: mask pixels touching the outside
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (!mask[i]) continue;
      const border = x === 0 || y === 0 || x === w - 1 || y === h - 1
        || !mask[i - 1] || !mask[i + 1] || !mask[i - w] || !mask[i + w];
      if (border) { seen[i] = 1; queue.push(i, 0); }
    }
  }
  let head = 0;
  while (head < queue.length) {
    const idx = queue[head++]; const depth = queue[head++];
    const L = lab.L[idx], A = lab.A[idx], B = lab.B[idx];
    const nb = nearestBg(clusters, L, A, B);
    const bc = nb.cluster;
    const g = grad[idx];
    const dChroma = Math.sqrt((A - bc.A) * (A - bc.A) + (B - bc.B) * (B - bc.B));
    const lumRatio = bc.L > 1 ? L / bc.L : 1;
    // thin halo band: right at the outer edge and already background-coloured
    // (v8.5) halo trim is limited to FLAT background band (low gradient) so a low-contrast white mug edge
    // (white clay on a light-grey wall) is not nibbled away — the real object silhouette carries an edge ridge.
    const isHalo = depth < 2 && nb.dE <= 6.4 && g <= 4.4 && L <= bc.L + 0.5;
    // cast shadow: same hue as the background ring, 45–95 % of its luminance, low gradient, not the object colour
    const dObj = Math.sqrt((L - objMean[0]) * (L - objMean[0]) + (A - objMean[1]) * (A - objMean[1]) + (B - objMean[2]) * (B - objMean[2]));
    const isShadow = lumRatio >= 0.45 && lumRatio <= 0.95 && dChroma <= 7.0 && (bc.L - L) >= 1.8
      && g <= barrier * 0.9 && dObj > 2.5;
    if (isHalo) removableHalo[idx] = 1;
    if (isShadow) removableShadow[idx] = 1;
    if (!isHalo && !isShadow) continue;
    const x = idx % w, y = (idx - x) / w;
    const push = (j) => { if (mask[j] && !seen[j]) { seen[j] = 1; queue.push(j, depth + 1); } };
    if (x > 0) push(idx - 1);
    if (x < w - 1) push(idx + 1);
    if (y > 0) push(idx - w);
    if (y < h - 1) push(idx + w);
  }
  let nHalo = countMask(removableHalo), nShadow = countMask(removableShadow);
  // guard: never eat more than 45 % of the blob as "shadow" (translucent glass bottle stays intact)
  if (nShadow + nHalo > origArea * 0.45) {
    info.trimSkipped = true;
    nShadow = 0;
    for (let i = 0; i < n; i++) removableShadow[i] = 0;
    if (nHalo > origArea * 0.2) { nHalo = 0; for (let i = 0; i < n; i++) removableHalo[i] = 0; }
  }
  for (let i = 0; i < n; i++) if (removableHalo[i] || removableShadow[i]) out[i] = 0;
  const after = countMask(out);
  if (after < Math.max(24, origArea * 0.1)) { return { mask: new Uint8Array(mask), info: { ...info, trimSkipped: true } }; }
  info.trimmedHalo = nHalo;
  info.trimmedShadow = nShadow;
  return { mask: out, info };
}

/* ---------------------------------------------------------------- v8.5 edge feather + colour decontamination */
/** Build the finished cutout: soft alpha (1-px inward feather) + decontaminated edge colours (RGBA canvas)
    and the binary mask canvas that the 3D analysis consumes. */
function buildCutoutArtifacts(data, w, h, mask, out = {}) {
  const n = w * h;
  const alpha = new Uint8Array(n);
  const interior = new Uint8Array(n);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (!mask[i]) continue;
      let cnt = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy; if (yy < 0 || yy >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx; if (xx < 0 || xx >= w) continue;
          if (mask[yy * w + xx]) cnt++;
        }
      }
      if (cnt === 9) { interior[i] = 1; alpha[i] = 255; }
      else alpha[i] = Math.round(clamp(0.40 + 0.60 * (cnt / 9), 0.34, 1) * 255);
    }
  }
  const cv = document.createElement('canvas');
  cv.width = w; cv.height = h;
  const ctx = cv.getContext('2d', { willReadFrequently: true });
  const img = ctx.createImageData(w, h);
  const D = img.data;
  let decontamPx = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (!mask[i]) continue;
      const k = i * 4;
      D[k] = data[k]; D[k + 1] = data[k + 1]; D[k + 2] = data[k + 2]; D[k + 3] = alpha[i];
      if (interior[i]) continue;
      // edge pixel: rebuild its colour from nearby INTERIOR pixels (no background-mixed fringe colour left)
      let r = 0, g = 0, b = 0, c = 0;
      for (let dy = -2; dy <= 2; dy++) {
        const yy = y + dy; if (yy < 0 || yy >= h) continue;
        for (let dx = -2; dx <= 2; dx++) {
          const xx = x + dx; if (xx < 0 || xx >= w) continue;
          const j = yy * w + xx;
          if (!interior[j]) continue;
          const wgt = 1 / (1 + dx * dx + dy * dy);
          const jk = j * 4;
          r += data[jk] * wgt; g += data[jk + 1] * wgt; b += data[jk + 2] * wgt; c += wgt;
        }
      }
      if (c > 0) {
        // 80 % interior clay colour + 20 % original → removes the background halo tint from the blend
        D[k] = Math.round(r / c * 0.8 + data[k] * 0.2);
        D[k + 1] = Math.round(g / c * 0.8 + data[k + 1] * 0.2);
        D[k + 2] = Math.round(b / c * 0.8 + data[k + 2] * 0.2);
        decontamPx++;
      }
    }
  }
  ctx.putImageData(img, 0, 0);

  const mCan = document.createElement('canvas');
  mCan.width = w; mCan.height = h;
  if (!out.mctx) out.mctx = mCan.getContext('2d', { willReadFrequently: true });
  const mctx = out.mctx;
  mctx.canvas.width = w; mctx.canvas.height = h;
  const mImg = mctx.createImageData(w, h);
  for (let i = 0; i < n; i++) {
    const on = mask[i] ? 255 : 0;
    mImg.data[i * 4] = on; mImg.data[i * 4 + 1] = on; mImg.data[i * 4 + 2] = on; mImg.data[i * 4 + 3] = 255;
  }
  mctx.putImageData(mImg, 0, 0);
  let edgePx = 0;
  for (let i = 0; i < n; i++) if (mask[i] && !interior[i]) edgePx++;
  return { cutoutCanvas: cv, maskCanvas: mCan, alpha, decontamPx, edgePx };
}

/** re-render the cutout after a user brush edit (+ Add / - Erase / Undo) — same crop-space mask, new soft edge */
export function redrawCutout(session) {
  if (!session || !session.mask || !session.data) return null;
  const { data, w, h, mask } = session;
  const art = buildCutoutArtifacts(data, w, h, mask, session);
  const area = countMask(mask);
  return { maskCanvas: art.maskCanvas, cutoutCanvas: art.cutoutCanvas, alpha: art.alpha, area, decontamPx: art.decontamPx, edgePx: art.edgePx };
}

/**
 * Cut out the object at the tapped point (v8.5).
 * @param srcCanvas    full source frame (pixels of the shot)
 * @param polygon      frame polygon (the same one analyzeLasso gets — the whole frame in the tap flow)
 * @param aiMaskCanvas ORMbg binary matte over the same crop (or null when AI is offline)
 * @param seedSrc      { x, y } tapped point in srcCanvas pixel coordinates
 * @returns { maskCanvas, cutoutCanvas, method, area, info, session } | null
 */
export function cutoutAtTap(srcCanvas, polygon, aiMaskCanvas, seedSrc) {
  if (!srcCanvas || !seedSrc) return null;
  const SW = srcCanvas.width, SH = srcCanvas.height;
  const G = cropGeom(SW, SH, polygon);
  if (!G) return null;
  const { cx0, cy0, bwC, bhC, scale, w, h } = G;
  const n = w * h;

  // colour pixels of the analysis crop — identical sampling to analyzeLasso
  const cCan = document.createElement('canvas');
  cCan.width = w; cCan.height = h;
  const cctx = cCan.getContext('2d', { willReadFrequently: true });
  cctx.imageSmoothingEnabled = true;
  cctx.imageSmoothingQuality = 'high';
  cctx.drawImage(srcCanvas, cx0, cy0, bwC, bhC, 0, 0, w, h);
  const data = cctx.getImageData(0, 0, w, h).data;

  const sx = clamp((seedSrc.x - cx0) * scale, 0, w - 1);
  const sy = clamp((seedSrc.y - cy0) * scale, 0, h - 1);
  const seed = { x: sx, y: sy };
  const seedIdx = Math.floor(sy) * w + Math.floor(sx);

  const lab = buildLab(data, w, h);
  const grad = buildGrad(lab, w, h);
  const BARRIER = 9.5;

  const info = {
    v: '8.5', method: null, w, h, components: 0, aiFgArea: 0, compArea: 0, compDist: null,
    splitRatio: null, excludedDist: null, excludedDE: null, cutEdge: null, growArea: 0, growTol: null, area: 0,
    seedCrop: [+sx.toFixed(1), +sy.toFixed(1)],
    trimmedHalo: 0, trimmedShadow: 0, trimSkipped: false, bgClusters: 0,
    mergedComps: 0, mergeR: 0, skippedMerge: 0,
    decontamPx: 0, edgePx: 0, feather: '1px-inward', space: 'oklab',
  };

  let aiFg = null, label = null, comps = null;
  if (aiMaskCanvas && aiMaskCanvas.width > 4 && aiMaskCanvas.height > 4) {
    const am = document.createElement('canvas');
    am.width = w; am.height = h;
    const actx = am.getContext('2d', { willReadFrequently: true });
    actx.imageSmoothingEnabled = false;
    actx.drawImage(aiMaskCanvas, 0, 0, w, h);
    const ad = actx.getImageData(0, 0, w, h).data;
    aiFg = new Uint8Array(n);
    let aiCount = 0;
    for (let i = 0; i < n; i++) if (ad[i * 4] > 127) { aiFg[i] = 1; aiCount++; }
    info.aiFgArea = aiCount;
    if (aiCount > 0) {
      const res = componentsOf(aiFg, w, h, seed, lab);
      label = res.label; comps = res.comps;
      info.components = comps.length;
    }
  }

  let mask = null;

  // ---------- 1) AI matte present: keep the blob nearest the finger (tap inside → that blob) ----------
  if (comps && comps.length) {
    const hitId = aiFg[seedIdx] ? label[seedIdx] : 0;
    let chosen = hitId ? comps.find((c) => c.id === hitId) : null;
    const onBlob = !!chosen;
    if (!chosen) {
      // finger a few pixels beside the object: nearest connected component, within finger reach
      const near = comps.slice().sort((a, b) => a.minD - b.minD)[0];
      if (near && near.minD <= Math.max(5, 0.045 * Math.min(w, h))) chosen = near;
    }
    if (chosen) {
      const compMask = new Uint8Array(n);
      for (const p of chosen.pixels) compMask[p] = 1;
      info.compArea = chosen.area;
      info.compDist = +chosen.minD.toFixed(1);
      const startIdx = compMask[seedIdx] ? seedIdx : chosen.minI;
      const stats = colourStats(lab, w, h, startIdx, compMask);
      info.growTol = +stats.T.toFixed(1);

      let out = compMask, method = 'ai-component', splitTried = false;
      // perceptual split with edge barrier: is the blob really two things touching?
      if (onBlob && chosen.area > 0.004 * n) {
        splitTried = true;
        const grown = colourGrow(lab, grad, w, h, startIdx, compMask, stats, { barrier: BARRIER });
        const ga = countMask(grown);
        const ratio = ga / chosen.area;
        info.growArea = ga;
        info.splitRatio = +ratio.toFixed(2);
        if (ratio >= 0.05 && ratio <= 0.92 && ga >= 30) {
          const cs = cutStats(lab, grad, w, h, compMask, grown, stats.mean);
          info.excludedDE = +cs.excludedDE.toFixed(1);
          info.excludedDist = Math.round(cs.excludedDE * 5); // comparable scale to v8.4's L1 number
          info.cutEdge = +cs.cutEdge.toFixed(1);
          // v8.5: a split needs ALL THREE — a real share of the blob (18–88 %, like v8.2's 20–85 %; a small
          // patch inside one multi-coloured object like a bottle label is NOT a separate object), a clearly
          // different excluded colour (ΔE ≥ 8) AND a real edge along the cut (≥ 6.2; smooth shading on a white
          // mug or glass highlights have a low cut edge).
          const ratioOK = ratio >= 0.18 && ratio <= 0.88 && ga >= 60;
          const distinct = cs.excludedDE >= 8.0;
          const edgeOK = cs.cutEdge >= 6.2;
          if (ratioOK && distinct && edgeOK) {
            out = grown;
            method = 'ai-split';
          }
        }
      }
      // broken same-object fragments (glass, water, specular holes) → adopt nearby small/compatible blobs
      let mergedCount = 1, skipped = 0;
      const R = Math.max(3, Math.round(0.022 * Math.max(w, h)));
      info.mergeR = R;
      if (comps.length > 1) {
        const merged = mergeNearbyBlobs(label, comps, chosen, w, h, R, { mean: stats.mean, mergeDE: 13 });
        if (merged.adopted > 1) {
          if (method === 'ai-component') {
            out = merged.mask; mergedCount = merged.adopted; method = 'ai-component+near';
          } else {
            // we split the main blob; only adopt fragments inside the split region or clearly small
            for (const id of merged.merged) {
              const c = comps.find((cc) => cc.id === id);
              if (c && c.area <= chosen.area * 0.12) for (const p of c.pixels) out[p] = 1;
            }
          }
          skipped = merged.skipped.length;
        }
      }
      info.mergedComps = mergedCount;
      info.skippedMerge = skipped;

      // shadow / halo trim on the outer boundary of the blob
      const trimmed = trimOuterBackground(out, lab, grad, w, h, { barrier: BARRIER });
      out = trimmed.mask;
      info.trimmedHalo = trimmed.info.trimmedHalo;
      info.trimmedShadow = trimmed.info.trimmedShadow;
      info.trimSkipped = trimmed.info.trimSkipped;
      info.bgClusters = trimmed.info.bgClusters;

      mask = fillSmallHoles(out, w, h, 0.05);
      info.method = method;
    }
  }

  // ---------- 2) tap is not on the AI matte (missed object / AI offline): OKLab colour-grow from the tap ----------
  if (!mask) {
    const stats = colourStats(lab, w, h, seedIdx, null);
    info.growTol = +stats.T.toFixed(1);
    const grown = colourGrow(lab, grad, w, h, seedIdx, null, stats, { barrier: BARRIER });
    let ga = countMask(grown);
    info.growArea = ga;
    if (ga >= Math.max(36, 0.0006 * n) && ga <= 0.90 * n) {
      // open (drop specks) → close (fill notches) → fill enclosed holes
      let m = morph(morph(grown, w, h, 'erode', 1), w, h, 'dilate', 1);
      m = morph(morph(m, w, h, 'dilate', 1), w, h, 'erode', 1);
      m = fillHoles(m, w, h);
      const trimmed = trimOuterBackground(m, lab, grad, w, h, { barrier: BARRIER });
      m = trimmed.mask;
      info.trimmedHalo = trimmed.info.trimmedHalo;
      info.trimmedShadow = trimmed.info.trimmedShadow;
      info.trimSkipped = trimmed.info.trimSkipped;
      const ma = countMask(m);
      if (ma >= 24 && ma <= 0.92 * n) {
        mask = m;
        info.method = aiFg ? 'tap-color' : 'tap-color-only';
      }
    }
    if (!mask && comps && comps.length) {
      const near = comps.slice().sort((a, b) => a.minD - b.minD)[0];
      if (near && near.minD <= 0.30 * Math.max(w, h)) {
        const compMask = new Uint8Array(n);
        for (let i = 0; i < n; i++) if (label[i] === near.id) compMask[i] = 1;
        mask = compMask;
        info.method = 'ai-nearest';
        info.compArea = near.area;
        info.compDist = +near.minD.toFixed(1);
      }
    }
  }

  if (!mask) return null;
  mask = fillSmallHoles(mask, w, h, 0.05);
  const area = countMask(mask);
  if (area < 24) return null;
  info.area = area;

  // finished edge: 1-px inward feather + colour decontamination (soft RGBA cutout + binary analysis mask)
  const session = { data: new Uint8ClampedArray(data), w, h, mask: new Uint8Array(mask) };
  const art = buildCutoutArtifacts(session.data, w, h, mask, session);
  info.decontamPx = art.decontamPx;
  info.edgePx = art.edgePx;

  return {
    maskCanvas: art.maskCanvas, cutoutCanvas: art.cutoutCanvas,
    method: info.method, area, info, session,
  };
}
