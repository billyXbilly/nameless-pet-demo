import * as THREE from 'three';

/* ================================================================== v6 native semi-dot toon material kit
   The whole toy is shaded as a 3-step cel/pixel work from the very first frame (there is no soft-clay
   mode and no post filter toggle any more):
     · toonRamp()  — an 8-texel DataTexture with NearestFilter read by three's MeshToonMaterial
                     (gradientMap.r).  Values are a scalar irradiance multiplier split into 3 visible
                     bands:  shade 0.62  ·  mid 0.80  ·  lit 1.0
     · toonMat()   — MeshToonMaterial with that ramp, the one material every toy mesh uses
     · toonTex()   — CANVAS TEXTURE helper: NearestFilter, no mips (crisp pixel texels)
   Shading brightness is tuned in app.js lights so a lit surface renders at its own palette colour. */

let _ramp = null;

/** 8×1 banded toon ramp (NearestFilter DataTexture). three reads gradientMap.r only. */
export function toonRamp() {
  if (_ramp) return _ramp;
  const N = 8;
  const data = new Uint8Array(N * 4);
  // coord.x = NdotL*0.5+0.5 → texel index floor(coord*8):
  //   0..4  (NdotL < 0.25)          → shade band
  //   5     (0.25 … 0.50)           → mid band
  //   6..7  (NdotL > 0.50)          → lit band
  const vals = [0.74, 0.74, 0.74, 0.74, 0.74, 0.87, 1.0, 1.0];
  for (let i = 0; i < N; i++) {
    const v = Math.round(vals[i] * 255);
    data[i * 4] = v; data[i * 4 + 1] = v; data[i * 4 + 2] = v; data[i * 4 + 3] = 255;
  }
  const tex = new THREE.DataTexture(data, N, 1, THREE.RGBAFormat);
  tex.minFilter = THREE.NearestFilter;
  tex.magFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.colorSpace = THREE.NoColorSpace;
  tex.needsUpdate = true;
  _ramp = tex;
  return tex;
}

/** the single material factory for every toon-shaded mesh in the toy */
export function toonMat(opts = {}) {
  const m = new THREE.MeshToonMaterial({
    color: opts.color ?? '#ffffff',
    vertexColors: !!opts.vertexColors,
    map: opts.map || null,
    transparent: !!opts.transparent,
    opacity: opts.opacity ?? 1,
    side: opts.side ?? THREE.FrontSide,
    gradientMap: toonRamp(),
  });
  if (opts.depthWrite === false) m.depthWrite = false;
  if (opts.emissive) {
    m.emissive = new THREE.Color(opts.emissive);
    m.emissiveIntensity = opts.emissiveIntensity ?? 0;
  }
  if (opts.polygonOffset) {
    m.polygonOffset = true;
    m.polygonOffsetFactor = opts.polygonOffsetFactor ?? -1;
    m.polygonOffsetUnits = opts.polygonOffsetUnits ?? -1;
  }
  return m;
}

/** crisp pixel texture: CanvasTexture with NearestFilter on both axes, no mipmaps */
export function toonTex(canvas, { repeat = null, colorSpace = THREE.SRGBColorSpace } = {}) {
  if (!canvas) return null;
  const tex = new THREE.CanvasTexture(canvas);
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.colorSpace = colorSpace;
  tex.anisotropy = 1;
  if (repeat) {
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(repeat[0], repeat[1]);
  }
  tex.needsUpdate = true;
  return tex;
}

export const CLAY = {
  roughness: 0.92,
  bumpScale: 0.0055,
};
