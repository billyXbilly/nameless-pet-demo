import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

/* ================================================================== v7 museum matte-clay material kit
   Back to the sculpted matte-clay family of `downloads/3d-pet-team-concepts/andrew-4body.png`:
     · ONE physically-based matte material (MeshStandardMaterial, roughness ~0.95, metalness 0)
       lit by a soft studio environment (RoomEnvironment PMREM) + a warm key light.
     · NO toon ramp, NO pixel snap, NO dark outlines, NO stripes.
   The tactile "hand-pressed clay" micro grain is sculpted directly into the geometry
   (tiny low-frequency vertex noise) instead of a bump map, so it needs no UVs and never stripes. */

export const BG_COLOR = '#F5EFE6';
export const CLAY_TONE = '#C9C2B8';      // warm grey-beige of the shelter sculptures
export const EYE_INK = '#262220';        // matte dark bead eyes

/** create the studio environment + background (call once after the renderer exists) */
export function setupStudio(renderer, scene) {
  const pmrem = new THREE.PMREMGenerator(renderer);
  pmrem.compileEquirectangularShader();
  const env = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environment = env;
  scene.environmentIntensity = 0.52;
  scene.background = new THREE.Color(BG_COLOR);
  pmrem.dispose();
  return env;
}

/** the single matte-clay material factory (also serves the semi-gloss PBR object materials via opts) */
export function matteMat(opts = {}) {
  const m = new THREE.MeshStandardMaterial({
    color: opts.color ?? '#ffffff',
    roughness: opts.roughness ?? 0.95,
    metalness: opts.metalness ?? 0,
    vertexColors: !!opts.vertexColors,
    transparent: !!opts.transparent,
    opacity: opts.opacity ?? 1,
    side: opts.side ?? THREE.FrontSide,
    map: opts.map || null,
    bumpMap: opts.bumpMap || null,
    bumpScale: opts.bumpScale ?? 1,
    flatShading: false,
  });
  m.envMapIntensity = opts.envIntensity ?? 0.55;
  if (opts.depthWrite === false) m.depthWrite = false;
  if (opts.emissive) {
    m.emissive = new THREE.Color(opts.emissive);
    m.emissiveIntensity = opts.emissiveIntensity ?? 0;
  }
  if (opts.polygonOffset) {
    m.polygonOffset = true;
    m.polygonOffsetFactor = opts.polygonOffsetFactor ?? -2;
    m.polygonOffsetUnits = opts.polygonOffsetUnits ?? -2;
  }
  return m;
}

/* ---------------------------------------------------------------- soft contact-shadow blob
   A radial gradient plane placed just above the floor under a creature: gives the soft anchored
   shadow of the reference sheet even where the shadow map is faint. */
let _shadowTex = null;
export function contactShadowTexture() {
  if (_shadowTex) return _shadowTex;
  const cv = document.createElement('canvas');
  cv.width = 128; cv.height = 128;
  const ctx = cv.getContext('2d');
  const g = ctx.createRadialGradient(64, 64, 2, 64, 64, 62);
  g.addColorStop(0, 'rgba(70,52,38,0.55)');
  g.addColorStop(0.45, 'rgba(70,52,38,0.30)');
  g.addColorStop(1, 'rgba(70,52,38,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  _shadowTex = new THREE.CanvasTexture(cv);
  _shadowTex.colorSpace = THREE.SRGBColorSpace;
  return _shadowTex;
}

export function makeContactShadow(radius = 0.5) {
  const mesh = new THREE.Mesh(
    new THREE.PlaneGeometry(radius * 2, radius * 2),
    new THREE.MeshBasicMaterial({
      map: contactShadowTexture(), transparent: true, depthWrite: false, opacity: 0.65,
      polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
    })
  );
  mesh.rotation.x = -Math.PI / 2;
  mesh.position.y = 0.006;
  mesh.renderOrder = 1;
  return mesh;
}
