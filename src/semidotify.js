import * as THREE from 'three';
import { clamp } from './utils.js';
import { toonTex } from './clay.js';
import { registerCanvasRedraw } from './utils.js';

/* ================================================================== v6 photo → semi-dot texture pipeline
   Any real photo that was cut out (the lasso crop + its silhouette mask) is re-drawn as a small
   dot-grid texture so it lives in exactly the same world as the pet:
     1. downsample the cut-out photo into dot cells (cell colour = mean of the silhouette pixels)
     2. k-means (k≤6) limited palette
     3. 3-level shading quantisation: every palette colour's lightness snaps to one of three bands
        (dark / mid / light quantiles of the object's own luminance)
     4. optional baked 1-dot outline (#4A3B32) around the silhouette (used by the puffy-cushion mesh
        whose UV edge IS the silhouette; template meshes get the outline from the renderer instead)
     5. NearestFilter CanvasTexture (no mipmaps) → crisp texels
   Results are cached on the analysis object. */

export const OUTLINE_HEX = '#4A3B32';

function rgbToHsl(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
  const l = (mx + mn) / 2;
  const d = mx - mn;
  let h = 0, s = 0;
  if (d > 1e-6) {
    s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
    if (mx === r) h = ((g - b) / d) % 6;
    else if (mx === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h /= 6; if (h < 0) h += 1;
  }
  return [h, s, l];
}
function hslToRgb(h, s, l) {
  h = ((h % 1) + 1) % 1;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const hp = h * 6;
  const x = c * (1 - Math.abs((hp % 2) - 1));
  let r = 0, g = 0, b = 0;
  if (hp < 1) { r = c; g = x; } else if (hp < 2) { r = x; g = c; } else if (hp < 3) { g = c; b = x; }
  else if (hp < 4) { g = x; b = c; } else if (hp < 5) { r = x; b = c; } else { r = c; b = x; }
  const m = l - c / 2;
  return [Math.round((r + m) * 255), Math.round((g + m) * 255), Math.round((b + m) * 255)];
}
function hexToRgb(hex) {
  const v = parseInt(hex.replace('#', ''), 16);
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
}

/**
 * Build (or fetch cached) semi-dot texture for an analysis.
 * returns { canvas, texture, tw, th, palette } or null when there is no crop.
 */
export function semidotTexture(analysis, opts = {}) {
  if (!analysis || !analysis.cropCanvas) return null;
  const outline = !!opts.outline;
  const key = outline ? '_sdCanvasO' : '_sdCanvas';
  const tkey = outline ? '_sdTexO' : '_sdTex';
  if (analysis[key] && analysis[tkey]) return { canvas: analysis[key], texture: analysis[tkey], tw: analysis[key].width, th: analysis[key].height, palette: analysis._sdPaletteO || analysis._sdPalette || null };

  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  let paletteHexes = [];
  const paint = () => {
    const crop = analysis.cropCanvas;
    const mask = analysis.maskCanvas || null;
    const cw = crop.width, ch = crop.height;
    const longSide = Math.max(cw, ch);
    // dot count along the long side: follows the object's world size (~1 dot ≈ 2.5 cm of toy)
    const wantLong = opts.texLong ?? clamp(Math.round((analysis.size ?? 0.7) * 46), 16, 40);
    const tw = Math.max(5, Math.round(wantLong * cw / longSide));
    const th = Math.max(5, Math.round(wantLong * ch / longSide));

    // source pixel buffers
    const cctx = crop.getContext('2d', { willReadFrequently: true });
    const src = cctx.getImageData(0, 0, cw, ch).data;
    let mdata = null, mw = 0, mh = 0;
    if (mask) {
      mw = mask.width; mh = mask.height;
      mdata = mask.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, mw, mh).data;
    }

    const N = tw * th;
    const cells = new Float32Array(N * 3);
    const lum = new Float32Array(N);
    const inside = new Uint8Array(N);
    let inCount = 0;
    for (let gy = 0; gy < th; gy++) {
      for (let gx = 0; gx < tw; gx++) {
        const x0 = Math.floor(gx * cw / tw), x1 = Math.max(x0 + 1, Math.floor((gx + 1) * cw / tw));
        const y0 = Math.floor(gy * ch / th), y1 = Math.max(y0 + 1, Math.floor((gy + 1) * ch / th));
        let r = 0, g = 0, b = 0, tot = 0, on = 0;
        for (let y = y0; y < Math.min(y1, ch); y++) {
          for (let x = x0; x < Math.min(x1, cw); x++) {
            tot++;
            if (mdata) {
              const mx = Math.min(mw - 1, Math.floor((x / cw) * mw));
              const my = Math.min(mh - 1, Math.floor((y / ch) * mh));
              if (mdata[(my * mw + mx) * 4] > 127) {
                on++;
                const k = (y * cw + x) * 4;
                r += src[k]; g += src[k + 1]; b += src[k + 2];
              }
            } else {
              on++;
              const k = (y * cw + x) * 4;
              r += src[k]; g += src[k + 1]; b += src[k + 2];
            }
          }
        }
        const i = gy * tw + gx;
        if (tot > 0 && on / tot >= 0.4) {
          inside[i] = 1; inCount++;
          cells[i * 3] = r / on; cells[i * 3 + 1] = g / on; cells[i * 3 + 2] = b / on;
          lum[i] = 0.299 * cells[i * 3] + 0.587 * cells[i * 3 + 1] + 0.114 * cells[i * 3 + 2];
        }
      }
    }
    if (inCount < 4) return null;

    // luminance quantiles over the silhouette
    const lumList = [];
    for (let i = 0; i < N; i++) if (inside[i]) lumList.push(lum[i]);
    lumList.sort((a, b) => a - b);
    const q = (p) => lumList[clamp(Math.floor(p * (lumList.length - 1)), 0, lumList.length - 1)];
    const Ld = q(0.16), Lm = q(0.50), Ll = q(0.86);

    // k-means palette (k ≤ 6), deterministic init at luminance quantiles
    const K = Math.min(6, Math.max(3, Math.round(inCount / 14)));
    const sortedIdx = [];
    for (let i = 0; i < N; i++) if (inside[i]) sortedIdx.push(i);
    sortedIdx.sort((a, b) => lum[a] - lum[b]);
    const centers = [];
    for (let k = 0; k < K; k++) {
      const idx = sortedIdx[Math.floor(((k + 0.5) / K) * (sortedIdx.length - 1))];
      centers.push([cells[idx * 3], cells[idx * 3 + 1], cells[idx * 3 + 2]]);
    }
    const assign = new Int32Array(N).fill(-1);
    for (let it = 0; it < 7; it++) {
      const sums = centers.map(() => [0, 0, 0, 0]);
      for (const i of sortedIdx) {
        let best = 0, bd = 1e12;
        for (let k = 0; k < K; k++) {
          const dr = cells[i * 3] - centers[k][0], dg = cells[i * 3 + 1] - centers[k][1], db = cells[i * 3 + 2] - centers[k][2];
          const d = dr * dr + dg * dg + db * db;
          if (d < bd) { bd = d; best = k; }
        }
        assign[i] = best;
        sums[best][0] += cells[i * 3]; sums[best][1] += cells[i * 3 + 1]; sums[best][2] += cells[i * 3 + 2]; sums[best][3]++;
      }
      for (let k = 0; k < K; k++) {
        if (sums[k][3] > 0) centers[k] = [sums[k][0] / sums[k][3], sums[k][1] / sums[k][3], sums[k][2] / sums[k][3]];
      }
    }
    // 3-band shading quantisation: snap each palette colour's lightness to dark / mid / light tier
    const palette = centers.map((c) => {
      const [h, s, l] = rgbToHsl(c[0], c[1], c[2]);
      const lv = 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2];
      let tier;
      if (lv < (Ld + Lm) / 2) tier = Ld / 255;
      else if (lv < (Lm + Ll) / 2) tier = Lm / 255;
      else tier = Ll / 255;
      const l2 = clamp(l + (tier - l) * 0.85, 0.05, 0.97);
      return hslToRgb(h, clamp(s * 1.04, 0, 1), l2);
    });

    // paint dot cells
    const out = new Uint8ClampedArray(N * 4);
    const ol = hexToRgb(OUTLINE_HEX);
    const bleedSrc = new Uint8Array(N); // 1 = has colour
    for (let i = 0; i < N; i++) {
      if (!inside[i]) continue;
      const c = palette[assign[i]] || centers[0];
      out[i * 4] = c[0]; out[i * 4 + 1] = c[1]; out[i * 4 + 2] = c[2]; out[i * 4 + 3] = 255;
      bleedSrc[i] = 1;
    }
    if (outline) {
      for (let gy = 0; gy < th; gy++) {
        for (let gx = 0; gx < tw; gx++) {
          const i = gy * tw + gx;
          if (!inside[i]) continue;
          const edge = gx === 0 || gy === 0 || gx === tw - 1 || gy === th - 1
            || !inside[i - 1] || !inside[i + 1] || !inside[i - tw] || !inside[i + tw];
          if (edge) { out[i * 4] = ol[0]; out[i * 4 + 1] = ol[1]; out[i * 4 + 2] = ol[2]; out[i * 4 + 3] = 255; }
        }
      }
    }
    // bleed colours outward so UV-edge sampling never hits black
    for (let pass = 0; pass < 6; pass++) {
      const snap = new Uint8ClampedArray(out);
      const snapS = new Uint8Array(bleedSrc);
      let changed = 0;
      for (let gy = 0; gy < th; gy++) {
        for (let gx = 0; gx < tw; gx++) {
          const i = gy * tw + gx;
          if (snapS[i]) continue;
          let r = 0, g = 0, b = 0, c = 0;
          const nb = [[-1, 0], [1, 0], [0, -1], [0, 1]];
          for (const [dx, dy] of nb) {
            const x = gx + dx, y = gy + dy;
            if (x < 0 || y < 0 || x >= tw || y >= th) continue;
            const j = y * tw + x;
            if (!snapS[j]) continue;
            r += snap[j * 4]; g += snap[j * 4 + 1]; b += snap[j * 4 + 2]; c++;
          }
          if (c) {
            out[i * 4] = r / c; out[i * 4 + 1] = g / c; out[i * 4 + 2] = b / c; out[i * 4 + 3] = 255;
            bleedSrc[i] = 1; changed++;
          }
        }
      }
      // fill any remaining with the mean colour
      if (!changed) break;
    }
    for (let i = 0; i < N; i++) {
      if (out[i * 4 + 3] !== 0) continue;
      const c = palette[0] || [200, 200, 200];
      out[i * 4] = c[0]; out[i * 4 + 1] = c[1]; out[i * 4 + 2] = c[2]; out[i * 4 + 3] = 255;
    }

    canvas.width = tw; canvas.height = th;
    const img = ctx.createImageData(tw, th);
    img.data.set(out);
    ctx.putImageData(img, 0, 0);
    paletteHexes = palette.map((c) => '#' + c.map((v) => Math.round(clamp(v, 0, 255)).toString(16).padStart(2, '0')).join(''));
    return paletteHexes;
  };
  paletteHexes = paint();
  const texture = toonTex(canvas);
  analysis[key] = canvas;
  analysis[tkey] = texture;
  if (outline) analysis._sdPaletteO = paletteHexes; else analysis._sdPalette = paletteHexes;
  // repaint if the detached 2D canvas ever gets hibernated by the browser
  registerCanvasRedraw(() => { paint(); texture.needsUpdate = true; });
  return { canvas, texture, tw: canvas.width, th: canvas.height, palette: paletteHexes };
}
