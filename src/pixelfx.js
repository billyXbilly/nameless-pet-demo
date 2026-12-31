import * as THREE from 'three';
import { clamp } from './utils.js';
import { toonRamp } from './clay.js';

/* ================================================================== v5 Semi-Pixel 3D look
   Never's End style toy render mode, OFF (Soft Clay) by default:
     ON  → every prepared mesh swaps to its MeshToonMaterial twin (4-band stepped shading), subtle
           dark inverted-hull outlines become visible on pet / cradle / objects, and the frame
           renders into a low-res WebGLRenderTarget upscaled with NearestFilter into crisp
           ~3 px virtual pixels (target 2–3 px so the angry/battle face stays readable).
     OFF → the soft clay look. Both material variants live for the mesh's lifetime; toggling
           allocates nothing and is instant.

   Meshes are registered with prepareMesh()/collect(); per-frame work is the swap check + render. */

let rendererRef = null;
let sceneRef = null;
let cameraRef = null;
let rtA = null;
let quadScene = null;
let quadCam = null;
let quadMat = null;
let enabled = false;
let pixelSize = 3;   // virtual pixel size in device px
let dprUsed = 1;
let width = 2, height = 2;
let meshes = [];

function ensureQuad() {
  if (quadScene) return;
  quadScene = new THREE.Scene();
  quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  quadMat = new THREE.ShaderMaterial({
    uniforms: { tex: { value: null } },
    vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
    fragmentShader: 'uniform sampler2D tex; varying vec2 vUv; void main(){ gl_FragColor = texture2D(tex, vUv); }',
  });
  quadScene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), quadMat));
}

function ensureRT(w, h) {
  if (rtA && rtA.width === w && rtA.height === h) return rtA;
  if (rtA) rtA.dispose();
  rtA = new THREE.WebGLRenderTarget(w, h, {
    minFilter: THREE.NearestFilter,
    magFilter: THREE.NearestFilter,
    depthBuffer: true,
  });
  return rtA;
}

let _outlineMat = null;
function outlineMaterial() {
  if (_outlineMat) return _outlineMat;
  _outlineMat = new THREE.MeshBasicMaterial({
    color: new THREE.Color('#453a30'),
    side: THREE.BackSide,
  });
  return _outlineMat;
}

/* build the toon twin (once) for one material */
function makeTwin(m) {
  const toon = new THREE.MeshToonMaterial({
    color: m.color ? m.color.clone() : new THREE.Color('#ffffff'),
    vertexColors: !!m.vertexColors,
    map: m.map || null,
    transparent: !!m.transparent,
    opacity: m.opacity ?? 1,
    depthWrite: m.depthWrite ?? true,
    side: m.side ?? THREE.FrontSide,
    gradientMap: toonRamp(),
  });
  toon.bumpMap = m.bumpMap || null;
  toon.bumpScale = m.bumpScale || 0.004;
  if (m.emissive) toon.emissive = m.emissive.clone();
  return toon;
}

const toonOf = (m) => (m && m.userData && m.userData.__twin) || null;

/* add a subtle dark inverted-hull outline shell around one mesh */
function addOutlineShell(mesh, widthUnits) {
  if (!mesh.geometry) return;
  const shell = new THREE.Mesh(mesh.geometry, outlineMaterial());
  shell.scale.setScalar(1 + Math.max(0.004, widthUnits));
  shell.userData.__outlineShell = true;
  shell.visible = enabled;
  shell.renderOrder = (mesh.renderOrder || 0) + 1;
  mesh.add(shell);
  mesh.userData.__outlineMesh = shell;
}

/* register a mesh: create its toon twin + optional inverted-hull outline */
export function prepareMesh(mesh, { outlineWidth = 0.016, outline = true } = {}) {
  if (!mesh || !mesh.isMesh || mesh.userData.__outlineShell) return;
  const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
  let ok = false;
  for (const m of mats) {
    if (!m) continue;
    if (!toonOf(m)) m.userData.__twin = makeTwin(m);
    m.userData.__outlineWidth = outlineWidth;
    ok = true;
  }
  if (ok && outline && !mesh.userData.__outlineMesh) addOutlineShell(mesh, outlineWidth);
  if (!meshes.includes(mesh)) meshes.push(mesh);
}

/* re-apply the current mode to every registered mesh (idempotent material swap) */
function syncMeshes() {
  for (let mi = meshes.length - 1; mi >= 0; mi--) {
    const mesh = meshes[mi];
    if (!mesh.parent) { meshes.splice(mi, 1); continue; } // absorbed/discarded — drop silently
    const soft = mesh.userData.__softMats ?? mesh.material;
    const softArr = Array.isArray(soft) ? soft : [soft];
    const isToonNow = Array.isArray(mesh.material)
      ? mesh.material.some((m) => meshes.includes(m))
      : false;
    const toonNow = (Array.isArray(mesh.material) ? mesh.material : [mesh.material])
      .some((m) => softArr.some((s) => s && toonOf(s) === m));
    if (!!enabled !== toonNow) {
      if (enabled) {
        mesh.userData.__softMats = soft;
        mesh.material = Array.isArray(soft) ? soft.map((m) => toonOf(m) || m) : toonOf(soft) || soft;
      } else {
        mesh.material = soft;
      }
    }
    // mirror per-frame knob writes (emissive glow / opacity) onto the twin
    for (const m of softArr) {
      if (!m) continue;
      const twin = toonOf(m);
      if (!twin) continue;
      if (m.emissive && twin.emissive) { twin.emissive.copy(m.emissive); twin.emissiveIntensity = m.emissiveIntensity; }
      twin.opacity = m.opacity;
      twin.transparent = m.transparent;
    }
    const shell = mesh.userData.__outlineMesh;
    if (shell) shell.visible = enabled;
  }
}

export class PixelFX {
  constructor({ renderer, scene, camera }) {
    rendererRef = renderer;
    sceneRef = scene;
    cameraRef = camera;
    meshes = [];
  }

  setViewport(w, h, dpr) {
    width = w; height = h; dprUsed = dpr;
  }

  /* walk a subtree and prepare every clay-ish mesh we have not seen yet */
  collect(root = sceneRef) {
    if (!root) return;
    root.traverse((o) => {
      if (!o.isMesh || o.userData.__outlineShell || meshes.includes(o)) return;
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      for (const m of mats) {
        if (!m || m.isSpriteMaterial || m.isShadowMaterial || m.isMeshBasicMaterial) return;
      }
      const geo = o.geometry;
      if (!geo) return;
      const bs = geo.boundingSphere || (geo.computeBoundingSphere(), geo.boundingSphere);
      if (!bs || !Number.isFinite(bs.radius) || bs.radius > 6) return;
      const wUnits = clamp(bs.radius * 0.045, 0.008, 0.026);
      prepareMesh(o, { outlineWidth: wUnits, outline: true });
    });
  }

  setEnabled(on) {
    enabled = !!on;
    syncMeshes();
  }
  isEnabled() { return enabled; }
  setPixelSize(px) { pixelSize = clamp(px, 2, 6); }
  getInfo() { return { enabled, pixelSize, rt: rtA ? [rtA.width, rtA.height] : null, dpr: dprUsed, meshes: meshes.length }; }

  render() {
    const renderer = rendererRef;
    if (!renderer) return;
    syncMeshes();
    if (!enabled) {
      renderer.render(sceneRef, cameraRef);
      return;
    }
    ensureQuad();
    const w = Math.max(2, Math.round(width * dprUsed / pixelSize));
    const h = Math.max(2, Math.round(height * dprUsed / pixelSize));
    const rt = ensureRT(w, h);
    renderer.setRenderTarget(rt);
    renderer.render(sceneRef, cameraRef);
    renderer.setRenderTarget(null);
    quadMat.uniforms.tex.value = rt.texture;
    renderer.render(quadScene, quadCam);
  }
}
