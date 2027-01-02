import * as THREE from 'three';
import { setupStudio, BG_COLOR } from './clay.js';
import { buildClayProp, CLAY_PROP_IDS, CLAY_PROPS, CLAY_MAT, propInfo } from './clayProps.js';
import { clamp } from './utils.js';

/* ================================================================== v9.0 `?claylib=preview` — clay prop shelf
   One clean beige-studio screen showing ALL 12 smooth matte-clay props side by side so the user and the
   teammates can judge the quality at a glance:

       · same studio light rig + matte clay material as the pet room (`clay.js setupStudio`, RoomEnvironment)
       · 4×3 shelf on wide screens, 3×4 on portrait phones; soft floor shadows, name label under each prop
       · exposes window.__clayLib.getState() for Playwright verification */

const ELEV = 0.72;   // camera elevation (rad) — high enough that the 3 shelf rows never overlap
const FOV = 30;

export async function mountClayLibPreview() {
  document.title = 'Clay Buddy · v9.1 · Clay Library';
  document.body.classList.add('claylib-preview');
  for (const id of ['opening-ui', 'ui', 'glb-loader', 'camera-overlay', 'battle-hp', 'battle-winner', 'webgl-fallback', 'gaze-pip', 'gaze-preview']) {
    const el = document.getElementById(id);
    if (el) el.style.display = 'none';
  }
  const canvas = document.getElementById('scene');
  canvas.style.display = 'block';
  canvas.style.width = '100vw'; canvas.style.height = '100vh';

  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false, preserveDrawingBuffer: true });
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.NoToneMapping;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;

  const scene = new THREE.Scene();
  setupStudio(renderer, scene);          // bg #F5EFE6 + RoomEnvironment (envIntensity 0.52) — identical to the room
  scene.fog = new THREE.Fog(BG_COLOR, 20, 46);

  // identical studio lights to app.js (so the shelf shows exactly how the clay props read in the room)
  scene.add(new THREE.HemisphereLight('#FFFDF8', '#D9CBB8', 0.40));
  const sun = new THREE.DirectionalLight('#FFF9EE', 0.92);
  sun.position.set(-3.4, 6.4, 4.8);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.camera.left = -6.5; sun.shadow.camera.right = 6.5;
  sun.shadow.camera.top = 6.5; sun.shadow.camera.bottom = -6.5;
  sun.shadow.camera.near = 1; sun.shadow.camera.far = 30;
  sun.shadow.bias = -0.0006; sun.shadow.normalBias = 0.04; sun.shadow.radius = 4;
  scene.add(sun);
  const fill = new THREE.DirectionalLight('#FFFFFF', 0.32); fill.position.set(4.6, 2.6, -2.8); scene.add(fill);
  const rim = new THREE.DirectionalLight('#FFEEDC', 0.18); rim.position.set(1.5, 3.2, -4.5); scene.add(rim);

  const floor = new THREE.Mesh(new THREE.CircleGeometry(40, 96), new THREE.ShadowMaterial({ color: new THREE.Color('#5d4c3c'), opacity: 0.20 }));
  floor.rotation.x = -Math.PI / 2; floor.receiveShadow = true; scene.add(floor);

  const camera = new THREE.PerspectiveCamera(FOV, window.innerWidth / Math.max(1, window.innerHeight), 0.1, 120);

  // ---- DOM shell: top tag, bottom note, per-prop labels
  const tag = document.createElement('div');
  tag.className = 'cl-tag';
  tag.innerHTML = `<b>Clay Library</b><span>12 smooth matte-clay props · v9.1</span>`;
  document.body.appendChild(tag);
  const note = document.createElement('div');
  note.className = 'cl-note';
  note.textContent = `?claylib=preview · 100% on-device · matte clay: roughness ${CLAY_MAT.roughness} · metalness 0`;
  document.body.appendChild(note);
  const labels = [];
  const errors = [];

  // ---- layout (cols × rows by aspect)
  const layout = { cols: 4, rows: 3, sx: 1.56, sz: 1.95 };
  if (window.innerWidth / Math.max(1, window.innerHeight) < 0.8) { layout.cols = 3; layout.rows = 4; layout.sx = 1.42; layout.sz = 1.70; }
  const items = [];
  CLAY_PROP_IDS.forEach((id, i) => {
    const meta = CLAY_PROPS[id];
    const g = buildClayProp(id, meta.defaults.primary, meta.defaults.accent);
    const col = i % layout.cols, row = Math.floor(i / layout.cols);
    const x = (col - (layout.cols - 1) / 2) * layout.sx;
    const z = (row - (layout.rows - 1) / 2) * layout.sz;
    const ry = [0.20, -0.16, 0.14, -0.20, -0.1, 0.22, -0.18, 0.16, 0.10, -0.12, 0.18, -0.14][i] || 0;
    g.position.set(x, 0, z);
    g.rotation.y = ry;
    scene.add(g);
    const lab = document.createElement('div');
    lab.className = 'cl-label';
    lab.innerHTML = `<b>${meta.name}</b><span>${meta.hint}</span>`;
    document.body.appendChild(lab);
    labels.push(lab);
    items.push({ id, name: meta.name, group: g, baseX: x, baseZ: z, ry, phase: i * 0.7, info: propInfo(id) });
  });

  function frameCamera() {
    const aspect = window.innerWidth / Math.max(1, window.innerHeight);
    camera.aspect = aspect;
    const gridW = (layout.cols - 1) * layout.sx + 1.2;
    const gridD = (layout.rows - 1) * layout.sz + 1.2;
    const fitW = gridW * 1.14;
    const fitH = (gridD * Math.sin(ELEV) + 1.25 * Math.cos(ELEV)) * 1.20;
    const tan = Math.tan((FOV * Math.PI / 180) / 2);
    const D = Math.max(fitW / (2 * tan * aspect), fitH / (2 * tan));
    const target = new THREE.Vector3(0, 0.30, 0.10);
    camera.position.set(target.x, target.y + Math.sin(ELEV) * D, target.z + Math.cos(ELEV) * D);
    camera.lookAt(target);
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight, false);
  }
  frameCamera();
  window.addEventListener('resize', () => {
    const aspect = window.innerWidth / Math.max(1, window.innerHeight);
    const wantCols = aspect < 0.8 ? 3 : 4;
    if (wantCols !== layout.cols) { location.reload(); return; }
    frameCamera();
  });

  const _v = new THREE.Vector3();
  function placeLabels() {
    const W = window.innerWidth, H = window.innerHeight;
    const small = W < 640;
    const offY = small ? 18 : 26;
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      _v.set(it.baseX, 0.0, it.baseZ).project(camera);
      const sx = (_v.x + 1) / 2 * W, sy = (1 - _v.y) / 2 * H + offY;
      labels[i].style.transform = `translate(-50%, 0) translate(${sx.toFixed(1)}px, ${clamp(sy, 0, H - 10).toFixed(1)}px)`;
    }
  }

  let triangles = 0;
  for (const it of items) triangles += it.info ? it.info.tris : 0;

  const state = {
    getState() {
      return {
        ready: true, mode: 'claylib', bg: BG_COLOR, title: document.title,
        count: items.length,
        layout: { cols: layout.cols, rows: layout.rows },
        material: { roughness: CLAY_MAT.roughness, metalness: CLAY_MAT.metalness, bumpScale: CLAY_MAT.bumpScale, envIntensity: CLAY_MAT.envIntensity, bumpMap: true },
        triangles,
        props: items.map((it) => ({
          id: it.id, name: it.name, tris: it.info ? it.info.tris : 0, parts: it.info ? it.info.parts : 0,
          size: it.group.userData.size, pos: [+it.baseX.toFixed(2), +it.baseZ.toFixed(2)],
          primary: it.group.userData.primary, accent: it.group.userData.accent,
          roughness: +it.group.userData.material.roughness.toFixed(2), metalness: it.group.userData.material.metalness,
          bump: !!it.group.userData.material.bumpMap,
          localMinY: it.group.userData.localMinY !== undefined ? it.group.userData.localMinY : null,
          envIntensity: +it.group.userData.material.envMapIntensity.toFixed(2),
        })),
        camera: { pos: camera.position.toArray().map((v) => +v.toFixed(2)), fov: camera.fov },
        errors: errors.slice(),
      };
    },
  };
  window.__clayLib = state;

  let last = performance.now(), t = 0;
  function frame(now) {
    requestAnimationFrame(frame);
    const dt = Math.min(0.05, Math.max(0.001, (now - last) / 1000));
    last = now; t += dt;
    for (const it of items) {
      it.group.position.y = Math.sin(t * 1.15 + it.phase) * 0.014 + 0.014;
      it.group.rotation.y = it.ry + Math.sin(t * 0.55 + it.phase * 0.6) * 0.06;
    }
    placeLabels();
    renderer.render(scene, camera);
  }
  requestAnimationFrame(frame);
  placeLabels();
}
