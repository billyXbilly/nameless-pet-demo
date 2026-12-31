import * as THREE from 'three';

/* ================================================================== v5 soft clay surface
   Two tiny procedural tileable canvas maps shared by every clay-ish surface in the toy:
     · bumpMap      — micro hand-moulded grain (2 octaves of wrapped value noise + a faint
                      ping-pong streak), a few KB, one texture upload, negligible GPU cost
     · roughnessMap — a very gentle 0.86 … 0.99 roughness variation so the matte clay is not
                      glass-flat; the mean sits at ≈0.92 (roughness ~0.92)
   The maps are generated once and re-used (same texture object) so the cost stays at one upload. */

let _bump = null;
let _rough = null;

function hash2(ix, iy, seed) {
  let h = ix * 374761393 + iy * 668265263 + seed * 2147483647;
  h = (h ^ (h >>> 13)) * 1274126177;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

// periodic (tileable) value noise: lattice of `n` cells wraps around the canvas edge
function valueNoise(x, y, n, seed) {
  const fx = x * n, fy = y * n;
  const ix = Math.floor(fx), iy = Math.floor(fy);
  const tx = fx - ix, ty = fy - iy;
  const sx = tx * tx * (3 - 2 * tx), sy = ty * ty * (3 - 2 * ty);
  const w = (a, b) => ((a % n) + n) % n;
  const v00 = hash2(w(ix), w(iy), seed);
  const v10 = hash2(w(ix + 1), w(iy), seed);
  const v01 = hash2(w(ix), w(iy + 1), seed);
  const v11 = hash2(w(ix + 1), w(iy + 1), seed);
  const a = v00 + (v10 - v00) * sx;
  const b = v01 + (v11 - v01) * sx;
  return a + (b - a) * sy;
}

function buildMaps() {
  const N = 128;
  const canvas = document.createElement('canvas');
  canvas.width = N; canvas.height = N;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const img = ctx.createImageData(N, N);
  const rCanvas = document.createElement('canvas');
  rCanvas.width = N; rCanvas.height = N;
  const rctx = rCanvas.getContext('2d', { willReadFrequently: true });
  const rimg = rctx.createImageData(N, N);
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const u = x / N, v = y / N;
      // two octaves of wrapped value noise + a faint horizontal "pressed by a thumb" streak
      let n = valueNoise(u, v, 6, 11) * 0.62 + valueNoise(u, v, 17, 29) * 0.28;
      n += Math.sin((v * 2 + Math.sin(u * Math.PI * 2) * 0.35) * Math.PI * 2) * 0.035;
      n += (hash2(x, y, 77) - 0.5) * 0.06; // fine grain, breaks up the banding
      const k = (y * N + x) * 4;
      const g = Math.round(118 + (n - 0.5) * 96); // mid-grey band for the bump
      img.data[k] = g; img.data[k + 1] = g; img.data[k + 2] = g; img.data[k + 3] = 255;
      // roughness: mostly 0.90 with slow clay-clump variation (never glossy)
      const r = Math.round(226 + (valueNoise(u, v, 9, 5) - 0.5) * 30 + (n - 0.5) * 10);
      rimg.data[k] = r; rimg.data[k + 1] = r; rimg.data[k + 2] = r; rimg.data[k + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  rctx.putImageData(rimg, 0, 0);
  const bump = new THREE.CanvasTexture(canvas);
  bump.wrapS = bump.wrapT = THREE.RepeatWrapping;
  bump.repeat.set(3, 3);
  bump.anisotropy = 4;
  bump.colorSpace = THREE.NoColorSpace;
  const rough = new THREE.CanvasTexture(rCanvas);
  rough.wrapS = rough.wrapT = THREE.RepeatWrapping;
  rough.repeat.set(2, 2);
  rough.anisotropy = 2;
  rough.colorSpace = THREE.NoColorSpace;
  return { bump, rough };
}

export function clayMaps() {
  if (!_bump) {
    const m = buildMaps();
    _bump = m.bump;
    _rough = m.rough;
  }
  return { bump: _bump, rough: _rough };
}

/* 4-band toon ramp for the Semi-Pixel 3D look (Never's End style stepped shading) */
let _ramp = null;
export function toonRamp() {
  if (_ramp) return _ramp;
  const cv = document.createElement('canvas');
  cv.width = 4; cv.height = 1;
  const ctx = cv.getContext('2d');
  const stops = ['#5d564d', '#94897a', '#cfc4b2', '#fdf9ef']; // deep shade → lit clay
  for (let i = 0; i < 4; i++) {
    ctx.fillStyle = stops[i];
    ctx.fillRect(i, 0, 1, 1);
  }
  const tex = new THREE.CanvasTexture(cv);
  tex.minFilter = THREE.NearestFilter;
  tex.magFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.colorSpace = THREE.NoColorSpace;
  _ramp = tex;
  return _ramp;
}

/* shared knobs for the soft matte clay look */
export const CLAY = {
  roughness: 0.92,
  bumpScale: 0.0055,
};

/** apply the shared clay bump / roughness maps to a MeshStandardMaterial-like material.
    createToonTwin: also build a lazily-swapped MeshToonMaterial twin (same maps/colours) that the
    Semi-Pixel toggle can switch in. */
export function applyClay(mat, { bumpScale = CLAY.bumpScale, roughness = CLAY.roughness, rough = 0.55, createToonTwin = false } = {}) {
  if (!mat) return mat;
  const { bump, rough: rmap } = clayMaps();
  mat.bumpMap = bump;
  mat.bumpScale = bumpScale;
  if (rough > 0) {
    mat.roughnessMap = rmap;
    mat.roughness = roughness;
  } else {
    mat.roughness = roughness;
  }
  mat.metalness = mat.metalness ?? 0;
  mat.needsUpdate = true;
  if (createToonTwin && !(mat.userData && mat.userData.__twin)) {
    const toon = new THREE.MeshToonMaterial({
      color: mat.color ? mat.color.clone() : new THREE.Color('#ffffff'),
      vertexColors: !!mat.vertexColors,
      map: mat.map || null,
      transparent: !!mat.transparent,
      opacity: mat.opacity ?? 1,
      depthWrite: mat.depthWrite ?? true,
      side: mat.side ?? THREE.FrontSide,
      gradientMap: toonRamp(),
    });
    toon.bumpMap = bump;
    toon.bumpScale = bumpScale;
    if (mat.emissive) toon.emissive = mat.emissive.clone();
    mat.userData.__twin = toon;
  }
  return mat;
}

/* keep the twin roughly in sync with fields the toy mutates directly on the soft material */
export function syncTwin(mat) {
  const twin = materialTwin(mat);
  if (!twin) return;
  if (mat.color && twin.color) twin.color.copy(mat.color);
  if (twin.emissive && mat.emissive) {
    twin.emissive.copy(mat.emissive);
    twin.emissiveIntensity = mat.emissiveIntensity;
  }
  twin.opacity = mat.opacity;
  twin.transparent = mat.transparent;
}

/* a material can carry both a soft (standard) and a toon twin while the pixel toggle swaps them;
   writes that the toy does every frame (emissive glow, opacity) must reach whichever one is live. */
export function materialTwin(mat) {
  if (!mat) return null;
  return mat.userData && mat.userData.__twin ? mat.userData.__twin : null;
}

export function setEmissiveIntensity(mat, colorHex, intensity) {
  if (!mat) return;
  for (const m of [mat, materialTwin(mat)]) {
    if (!m || !m.emissive) continue;
    if (colorHex) m.emissive.set(colorHex);
    m.emissiveIntensity = intensity;
  }
}

export function setOpacity(mat, value) {
  if (!mat) return;
  for (const m of [mat, materialTwin(mat)]) {
    if (!m) continue;
    m.opacity = value;
    m.transparent = true;
  }
}
