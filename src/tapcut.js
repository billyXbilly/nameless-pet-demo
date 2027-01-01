import { clamp } from './utils.js';
import { cropGeom, morph } from './photo.js';

/* ================================================================== v8.2 tap-to-cut (100% on-device, zero upload)
   "손가락으로 누르면 해당 물체를 딸 수 있게"

   The user taps the object on a frozen frame. That tap coordinate (source-frame pixel) is the FOREGROUND SEED
   for the cutout — it is not just decoration:

     1) AI matte present (ORMbg, Apache-2.0) — label its connected blobs and keep the blob the finger is on
        (or the blob whose nearest pixel is within finger reach). Tapping another object → another blob.
     2) Conservative colour split — when the chosen blob looks merged (two touching colours), grow a
        region from the tap using the tap's own local colour (tolerance from the local colour noise).
        The split is accepted ONLY when the grown region is a real share of the blob (18–88 %) and the
        removed part is clearly a different colour (L1 ≥ 140). Enclosed holes (logos etc.) are filled back.
     3) Tap is NOT on the AI matte (the model missed that object, or AI is offline) — the same colour
        region grow runs on the raw photo pixels from the tap, so the object the finger chose is cut out
        from photo colours alone (this is the tap-seeded replacement of the v8.1 whole-frame colour cutout).
     4) If everything fails: the nearest AI blob within reach, else null → the camera overlay asks to tap again.

   HONEST LIMITS: ORMbg takes no click/box prompt and we do not ship SAM (no 400 MB+ click-segmentation
   model on a 0-won, on-device web build). So this is "tap → pick the blob / colour region at the tap",
   not SAM-level promptable segmentation: a strongly multi-coloured object whose colours differ by more
   than the tolerance can be split only along the accepted 18–88 % rule, and two objects of almost the
   same colour that touch each other stay one piece. */

function countMask(mask) {
  let c = 0;
  for (let i = 0; i < mask.length; i++) if (mask[i]) c++;
  return c;
}

/** label 4-connected foreground blobs; also remember each blob's pixels and nearest pixel to the tap seed */
function componentsOf(fg, w, h, seed) {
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
    const pixels = [];
    while (stack.length) {
      const idx = stack.pop();
      area++;
      pixels.push(idx);
      const x = idx % w, y = (idx - x) / w;
      const dx = x + 0.5 - seed.x, dy = y + 0.5 - seed.y;
      const d = Math.sqrt(dx * dx + dy * dy);
      if (d < minD) { minD = d; minI = idx; }
      if (x > 0) { const j = idx - 1; if (fg[j] && !label[j]) { label[j] = cur; stack.push(j); } }
      if (x < w - 1) { const j = idx + 1; if (fg[j] && !label[j]) { label[j] = cur; stack.push(j); } }
      if (y > 0) { const j = idx - w; if (fg[j] && !label[j]) { label[j] = cur; stack.push(j); } }
      if (y < h - 1) { const j = idx + w; if (fg[j] && !label[j]) { label[j] = cur; stack.push(j); } }
    }
    comps.push({ id: cur, area, minD, minI, pixels });
  }
  return { label, comps };
}

/** v8.2: one object can come out of the matte as several broken blobs (glass, water, specular holes).
    Grow the chosen blob up to R px through gaps and adopt every blob it touches, so the tap still keeps
    the whole object — while separate objects farther than R px stay separate. */
function mergeNearbyBlobs(label, comps, chosen, w, h, R) {
  const n = w * h;
  const out = new Uint8Array(n);
  const dist = new Int16Array(n).fill(-1);
  const byId = new Map(comps.map((c) => [c.id, c]));
  const adopted = new Set([chosen.id]);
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
        adopted.add(id);
        const c = byId.get(id);
        if (!c) return;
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
  return { mask: out, adopted: adopted.size };
}

/** local colour of the tap: mean RGB + mean absolute deviation over a small disc around the start pixel */
function colourStats(data, w, h, startIdx, allowed) {
  const sx = startIdx % w, sy = (startIdx - sx) / w;
  const r0 = Math.max(3, Math.round(0.022 * Math.min(w, h)));
  let sr = 0, sg = 0, sb = 0, c = 0;
  for (let y = Math.max(0, sy - r0); y <= Math.min(h - 1, sy + r0); y++) {
    for (let x = Math.max(0, sx - r0); x <= Math.min(w - 1, sx + r0); x++) {
      const dx = x - sx, dy = y - sy;
      if (dx * dx + dy * dy > r0 * r0) continue;
      const i = y * w + x;
      if (allowed && !allowed[i]) continue;
      const k = i * 4;
      sr += data[k]; sg += data[k + 1]; sb += data[k + 2]; c++;
    }
  }
  if (!c) {
    const k = startIdx * 4;
    sr = data[k]; sg = data[k + 1]; sb = data[k + 2]; c = 1;
  }
  const mr = sr / c, mg = sg / c, mb = sb / c;
  let mad = 0, mc = 0;
  for (let y = Math.max(0, sy - r0); y <= Math.min(h - 1, sy + r0); y++) {
    for (let x = Math.max(0, sx - r0); x <= Math.min(w - 1, sx + r0); x++) {
      const dx = x - sx, dy = y - sy;
      if (dx * dx + dy * dy > r0 * r0) continue;
      const i = y * w + x;
      if (allowed && !allowed[i]) continue;
      const k = i * 4;
      mad += (Math.abs(data[k] - mr) + Math.abs(data[k + 1] - mg) + Math.abs(data[k + 2] - mb)) / 3;
      mc++;
    }
  }
  const avgMad = mc ? mad / mc : 8;
  // L1 (sum of 3 channels) tolerance: tight for flat colours, looser for textured/noisy surfaces
  const T = clamp(54 + 2.6 * avgMad, 56, 150);
  return { mean: [mr, mg, mb], mad: avgMad, T, r0 };
}

function colourGrow(data, w, h, startIdx, allowed, stats) {
  const n = w * h;
  const mask = new Uint8Array(n);
  const [mr, mg, mb] = stats.mean;
  const T = stats.T;
  if (allowed && !allowed[startIdx]) return mask;
  const stack = [startIdx];
  mask[startIdx] = 1;
  while (stack.length) {
    const idx = stack.pop();
    const x = idx % w, y = (idx - x) / w;
    const tryPush = (j) => {
      if (mask[j]) return;
      if (allowed && !allowed[j]) return;
      const k = j * 4;
      const d = Math.abs(data[k] - mr) + Math.abs(data[k + 1] - mg) + Math.abs(data[k + 2] - mb);
      if (d <= T) { mask[j] = 1; stack.push(j); }
    };
    if (x > 0) tryPush(idx - 1);
    if (x < w - 1) tryPush(idx + 1);
    if (y > 0) tryPush(idx - w);
    if (y < h - 1) tryPush(idx + w);
  }
  return mask;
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

/** mean L1 colour distance between the excluded part of a blob and the tap colour */
function excludedDist(data, w, h, compMask, grown, mean) {
  let sum = 0, c = 0;
  for (let i = 0; i < compMask.length; i++) {
    if (!compMask[i] || grown[i]) continue;
    const k = i * 4;
    sum += Math.abs(data[k] - mean[0]) + Math.abs(data[k + 1] - mean[1]) + Math.abs(data[k + 2] - mean[2]);
    c++;
  }
  return c ? sum / c : 0;
}

function maskToCanvas(mask, w, h) {
  const cv = document.createElement('canvas');
  cv.width = w; cv.height = h;
  const ctx = cv.getContext('2d', { willReadFrequently: true });
  const img = ctx.createImageData(w, h);
  for (let i = 0; i < w * h; i++) {
    const on = mask[i] ? 255 : 0;
    img.data[i * 4] = on; img.data[i * 4 + 1] = on; img.data[i * 4 + 2] = on; img.data[i * 4 + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return cv;
}

/**
 * Cut out the object at the tapped point.
 * @param srcCanvas    full source frame (pixels of the shot)
 * @param polygon      frame polygon (the same one analyzeLasso gets — the whole frame in the tap flow)
 * @param aiMaskCanvas ORMbg binary matte over the same crop (or null when AI is offline)
 * @param seedSrc      { x, y } tapped point in srcCanvas pixel coordinates
 * @returns { maskCanvas, method, area, info } | null   maskCanvas is binary white-on-black at the analysis crop size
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

  const info = {
    method: null, w, h, components: 0, aiFgArea: 0, compArea: 0, compDist: null,
    splitRatio: null, excludedDist: null, growArea: 0, growTol: null, area: 0,
    seedCrop: [+sx.toFixed(1), +sy.toFixed(1)],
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
      const res = componentsOf(aiFg, w, h, seed);
      label = res.label; comps = res.comps;
      info.components = comps.length;
    }
  }

  let mask = null;

  // ---------- 1) AI matte present: keep the blob the finger is on ----------
  if (comps && comps.length) {
    const hitId = aiFg[seedIdx] ? label[seedIdx] : 0;
    let chosen = hitId ? comps.find((c) => c.id === hitId) : null;
    const onBlob = !!chosen;
    if (!chosen) {
      // finger a few pixels beside the object: accept the nearest blob only within finger reach
      const near = comps.slice().sort((a, b) => a.minD - b.minD)[0];
      if (near && near.minD <= Math.max(5, 0.045 * Math.min(w, h))) chosen = near;
    }
    if (chosen) {
      const compMask = new Uint8Array(n);
      for (const p of chosen.pixels) compMask[p] = 1;
      info.compArea = chosen.area;
      info.compDist = +chosen.minD.toFixed(1);
      let out = compMask, method = 'ai-component';
      // one object can be several broken blobs (glass / water / holes) → adopt touching fragments
      const R = Math.max(3, Math.round(0.022 * Math.max(w, h)));
      let mergedCount = 1;
      if (comps.length > 1) {
        const merged = mergeNearbyBlobs(label, comps, chosen, w, h, R);
        if (merged.adopted > 1) { out = merged.mask; mergedCount = merged.adopted; method = 'ai-component+near'; }
      }
      info.mergedComps = mergedCount;
      info.mergeR = R;
      // conservative colour split — only when the finger is on ONE blob and it clearly holds two
      // different colours (>= 200 L1 ≈ 67/channel apart; the removed part must be 20–85 % of the blob)
      if (onBlob && mergedCount === 1 && chosen.area > 0.004 * n) {
        const stats = colourStats(data, w, h, chosen.minI, compMask);
        info.growTol = Math.round(stats.T);
        const grown = colourGrow(data, w, h, chosen.minI, compMask, stats);
        const ga = countMask(grown);
        const ratio = ga / chosen.area;
        info.growArea = ga;
        info.splitRatio = +ratio.toFixed(2);
        if (ratio >= 0.2 && ratio <= 0.85) {
          const ex = excludedDist(data, w, h, compMask, grown, stats.mean);
          info.excludedDist = Math.round(ex);
          if (ex >= 200) {
            out = fillHoles(grown, w, h);
            method = 'ai-split';
          }
        }
      }
      mask = fillSmallHoles(out, w, h, 0.10);
      info.method = method;
    }
  }

  // ---------- 2) tap is not on the AI matte (missed object / AI offline): colour-grow from the tap ----------
  if (!mask) {
    const stats = colourStats(data, w, h, seedIdx, null);
    info.growTol = Math.round(stats.T);
    const grown = colourGrow(data, w, h, seedIdx, null, stats);
    let ga = countMask(grown);
    info.growArea = ga;
    if (ga >= Math.max(36, 0.0006 * n) && ga <= 0.90 * n) {
      // open (drop specks) → close (fill notches) → fill enclosed holes
      let m = morph(morph(grown, w, h, 'erode', 1), w, h, 'dilate', 1);
      m = morph(morph(m, w, h, 'dilate', 1), w, h, 'erode', 1);
      m = fillHoles(m, w, h);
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
  const area = countMask(mask);
  if (area < 24) return null;
  info.area = area;
  return { maskCanvas: maskToCanvas(mask, w, h), method: info.method, area, info };
}
