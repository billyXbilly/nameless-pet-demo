import * as THREE from 'three';

export const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
export const lerp = (a, b, t) => a + (b - a) * t;
export const damp = (cur, target, lambda, dt) => lerp(cur, target, 1 - Math.exp(-lambda * dt));
export const smoothstep = (a, b, x) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
export const easeOutCubic = (t) => 1 - Math.pow(1 - clamp(t, 0, 1), 3);
export const easeInOutQuad = (t) => {
  t = clamp(t, 0, 1);
  return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
};
export const easeOutBack = (t) => {
  t = clamp(t, 0, 1);
  const c1 = 1.70158, c3 = c1 + 1;
  return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
};
export const TAU = Math.PI * 2;

export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function hashString(str) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function angleLerp(a, b, t) {
  let d = ((b - a + Math.PI) % TAU + TAU) % TAU - Math.PI;
  return a + d * t;
}

export function shortAngle(a) {
  return ((a + Math.PI) % TAU + TAU) % TAU - Math.PI;
}

export function rgbToHex(r, g, b) {
  const c = (v) => clamp(Math.round(v), 0, 255).toString(16).padStart(2, '0');
  return `#${c(r)}${c(g)}${c(b)}`;
}

export function hexToHsv(hex) {
  const c = new THREE.Color(hex);
  const r = c.r, g = c.g, b = c.b;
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
  return { h, s: mx === 0 ? 0 : d / mx, v: mx };
}

export function hexSaturation(hex) {
  const hsv = hexToHsv(hex);
  return hsv.s * hsv.v;
}

export function softenHex(hex, amount = 0.25, to = '#f3e7d6') {
  return '#' + new THREE.Color(hex).lerp(new THREE.Color(to), amount).getHexString();
}

export function lightenHex(hex, amount = 0.3) {
  const c = new THREE.Color(hex);
  const hsl = { h: 0, s: 0, l: 0 };
  c.getHSL(hsl);
  c.setHSL(hsl.h, hsl.s, clamp(hsl.l + amount, 0, 1));
  return '#' + c.getHexString();
}

export function darkenHex(hex, amount = 0.2) {
  const c = new THREE.Color(hex);
  const hsl = { h: 0, s: 0, l: 0 };
  c.getHSL(hsl);
  c.setHSL(hsl.h, hsl.s * 1.05, clamp(hsl.l - amount, 0.04, 1));
  return '#' + c.getHexString();
}

export function hexToRgba(hex, a) {
  const c = new THREE.Color(hex);
  return `rgba(${Math.round(c.r * 255)},${Math.round(c.g * 255)},${Math.round(c.b * 255)},${a})`;
}

// cheap deterministic 3D value noise-ish function for lumpy surfaces
export function lumpNoise(x, y, z, seed = 0) {
  const s = seed * 0.137;
  return (
    Math.sin(x * 2.3 + y * 1.7 + s) * 0.5 +
    Math.sin(y * 2.9 - z * 2.1 + s * 1.7) * 0.3 +
    Math.sin(z * 3.3 + x * 1.3 - s * 0.6) * 0.2
  );
}

export function pickWeighted(rng, items, weights) {
  let sum = 0;
  for (const w of weights) sum += w;
  let r = rng() * sum;
  for (let i = 0; i < items.length; i++) {
    r -= weights[i];
    if (r <= 0) return items[i];
  }
  return items[items.length - 1];
}

/* Detached 2D canvases (the tiny dot-grid sources behind our textures) can be hibernated — blanked — by
   the browser under memory pressure. Every canvas texture registers a painter here so the app can repaint
   them from code if their pixels ever vanish (called periodically from the render loop). */
const canvasRedrawers = new Set();
export function registerCanvasRedraw(fn) {
  canvasRedrawers.add(fn);
  return fn;
}
export function redrawAllCanvasTextures() {
  for (const fn of canvasRedrawers) { try { fn(); } catch (e) { /* ignore */ } }
}

export function makeCanvasTexture(w, h, draw) {
  const canvas = document.createElement('canvas');
  canvas.width = w; canvas.height = h;
  const ctx = canvas.getContext('2d');
  draw(ctx, w, h);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  registerCanvasRedraw(() => { draw(ctx, w, h); tex.needsUpdate = true; });
  return tex;
}
