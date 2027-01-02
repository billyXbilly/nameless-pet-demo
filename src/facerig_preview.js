import * as THREE from 'three';
import { FaceRig, FACE_RIG_SPEC, FACE_ANCHOR_NAMES } from './facerig.js';
import { clamp } from './utils.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

/* ================================================================== v8.5 — `?facerig=preview` debug / proof scene
   A standalone on-device preview of the 3D face-parts engine (src/facerig.js). It mounts the rig on BLANK
   matte-clay test blobs (the stand-in for the upcoming blank `.glb` clay models) and shows the four faces:

       calm (soft dot eyes) · angry (battle rage) · happy (joy / evolve) · sleepy (sleep)

   Query: ?facerig=preview            → 4 buddies in a row
          ?facerig=preview&expr=angry → one big solo face (calm | angry | happy | sleepy | curious | sulky | ko)
   Exposes window.__facerigPreview = { getState, setExpr, solo, runTests } for Playwright verification. */

const STATE_DEFS = [
  { expr: 'calm', title: 'calm', sub: 'Soft dot eyes', color: '#A3AF97' },
  { expr: 'angry', title: 'angry', sub: 'Battle rage', color: '#9AA6B8' },
  { expr: 'happy', title: 'happy', sub: 'Joy & evolve', color: '#E8C77A' },
  { expr: 'sleepy', title: 'sleepy', sub: 'Sleep', color: '#EAE1D4' },
];

function matteClay(color) {
  return new THREE.MeshStandardMaterial({ color, roughness: 0.94, metalness: 0.0, envMapIntensity: 0.7 });
}

function makeBlankBuddy(color) {
  const g = new THREE.Group();
  const mat = matteClay(color);
  // blank matte-clay blob (sphere + two nub feet) — no painted face at all; the FaceRig supplies the face
  const body = new THREE.Mesh(new THREE.SphereGeometry(0.46, 48, 36), mat);
  body.scale.set(1.0, 1.06, 0.94);
  body.castShadow = true; body.receiveShadow = true;
  g.add(body);
  const footGeo = new THREE.SphereGeometry(0.105, 20, 14);
  for (const sx of [-0.2, 0.2]) {
    const foot = new THREE.Mesh(footGeo, mat);
    foot.position.set(sx, -0.44, 0.08); foot.scale.set(1, 0.6, 1.15); foot.castShadow = true;
    g.add(foot);
  }
  const shadow = new THREE.Mesh(
    new THREE.CircleGeometry(0.58, 40),
    new THREE.MeshBasicMaterial({ color: '#5a4a3a', transparent: true, opacity: 0.16, depthWrite: false })
  );
  shadow.rotation.x = -Math.PI / 2; shadow.position.y = -0.505;
  shadow.userData.faceRigSkip = true;      // helper disc — not part of the body bounds for FaceAnchor ray-casts
  g.add(shadow);
  return g;
}

export async function mountFacerigPreview() {
  const params = new URLSearchParams(location.search);
  const soloExpr = (params.get('expr') || '').toLowerCase();
  const soloMode = !!soloExpr;
  const wantBlank = (params.get('model') || '') === 'blank';   // real blank blue-pebble .glb (no painted face)

  document.body.classList.add('facerig-preview');
  for (const id of ['opening-ui', 'ui', 'glb-loader', 'camera-overlay', 'battle-hp', 'battle-winner', 'webgl-fallback', 'gaze-pip', 'gaze-preview']) {
    const el = document.getElementById(id);
    if (el) el.style.display = 'none';
  }
  const canvas = document.getElementById('scene');
  canvas.style.display = 'block';
  canvas.style.width = '100vw'; canvas.style.height = '100vh';

  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false, preserveDrawingBuffer: true });
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.08;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color('#F3EFE6');
  const camera = new THREE.PerspectiveCamera(30, 1, 0.1, 50);
  try {
    const pmrem = new THREE.PMREMGenerator(renderer);
    scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  } catch (e) { /* direct lights still work */ }

  // soft studio lights (same warm cream studio mood as the game)
  scene.add(new THREE.HemisphereLight('#fff8ec', '#c9b9a2', 1.15));
  const key = new THREE.DirectionalLight('#fff3dd', 2.1);
  key.position.set(-2.4, 4.2, 4.6);
  key.castShadow = true; key.shadow.mapSize.set(1024, 1024); key.shadow.bias = -0.0006;
  key.shadow.camera.left = -4; key.shadow.camera.right = 4; key.shadow.camera.top = 3; key.shadow.camera.bottom = -3;
  scene.add(key);
  const rim = new THREE.DirectionalLight('#dfe8ff', 0.85);
  rim.position.set(3.2, 2.0, -2.4);
  scene.add(rim);

  // huge seamless cream floor (same tone as the backdrop → no horizon line, only soft shadows on it)
  const floor = new THREE.Mesh(new THREE.CircleGeometry(60, 64), new THREE.MeshStandardMaterial({ color: '#F2ECE1', roughness: 1.0, metalness: 0 }));
  floor.rotation.x = -Math.PI / 2; floor.position.y = -0.508; floor.receiveShadow = true;
  scene.add(floor);

  // real blank clay .glb (blue pebble, no painted eyes) — ?facerig=preview&model=blank
  let blankTpl = null;
  if (wantBlank) {
    const gltf = await new GLTFLoader().loadAsync(`${import.meta.env.BASE_URL}models/blank-blue-pebble.glb`);
    const root = gltf.scene;
    root.traverse((o) => {
      if (!o.isMesh) return;
      const m = o.material;
      if (m.map) m.map.colorSpace = THREE.SRGBColorSpace;
      m.metalness = 0; m.roughness = 1.0; m.envMapIntensity = 1.15; m.needsUpdate = true;
      o.castShadow = true; o.receiveShadow = true;
    });
    // the TRELLIS blank export faces −Z (the first preview showed its tail side) → turn its face to +Z
    root.rotation.y = Math.PI;
    root.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(root);
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    const sc = 0.62 / Math.max(1e-4, size.y);
    root.scale.setScalar(sc);
    root.position.set(-center.x * sc, -box.min.y * sc + 0.07, -center.z * sc);   // bottom sits on the floor, centred in x/z
    const wrap = new THREE.Group();
    wrap.add(root);
    blankTpl = wrap;
  }
  function makeGlbBuddy(tpl) {
    const g = new THREE.Group();
    const inst = tpl.clone(true);
    inst.traverse((o) => {
      if (!o.isMesh) return;
      o.material = o.material.clone();
      o.material.metalness = 0; o.material.roughness = 1.0; o.material.envMapIntensity = 1.15;
      if (o.material.map) o.material.map.colorSpace = THREE.SRGBColorSpace;
      o.castShadow = true; o.receiveShadow = true;
    });
    g.add(inst);
    const shadow = new THREE.Mesh(new THREE.CircleGeometry(0.55, 40), new THREE.MeshBasicMaterial({ color: '#5a4a3a', transparent: true, opacity: 0.16, depthWrite: false }));
    shadow.rotation.x = -Math.PI / 2; shadow.position.y = 0.004; shadow.scale.set(1.0, 1.45, 1);
    shadow.userData.faceRigSkip = true;
    g.add(shadow);
    return g;
  }

  const defs = soloMode ? [STATE_DEFS.find((d) => d.expr === (soloExpr === 'sleep' ? 'sleepy' : soloExpr)) || { expr: soloExpr, title: soloExpr, sub: '', color: '#A3AF97' }] : STATE_DEFS;

  const entries = [];
  const xs = defs.length === 1 ? [0] : [-2.52, -0.84, 0.84, 2.52];
  defs.forEach((def, i) => {
    const g = wantBlank ? makeGlbBuddy(blankTpl) : makeBlankBuddy(def.color);
    const baseY = wantBlank ? -0.508 : 0;
    g.position.set(xs[i], baseY, 0);
    scene.add(g);
    const rig = new FaceRig({ group: g, overlay: true, expr: def.expr });
    entries.push({ def, group: g, rig, homeX: xs[i], t: Math.random() * 3, baseY });
  });

  // HTML labels (easy English)
  const labels = document.createElement('div');
  labels.id = 'facerig-labels';
  labels.className = 'fr-labels' + (soloMode ? ' solo' : '');
  labels.innerHTML = entries.map((e) => `<div class="fr-card"><b>${e.def.title}</b><span>${e.def.sub}</span></div>`).join('')
    + (params.get('ui') === '0' ? '' : '');
  document.body.appendChild(labels);
  const tag = document.createElement('div');
  tag.className = 'fr-tag';
  tag.textContent = '3D face parts · FaceRig preview' + (wantBlank ? ' · blank .glb' : ' · test blob') + (soloMode ? ' · ' + entries[0].rig.expr : '');
  document.body.appendChild(tag);

  function resize() {
    const w = window.innerWidth, h = window.innerHeight;
    renderer.setSize(w, h, false);
    camera.aspect = w / Math.max(1, h);
    camera.updateProjectionMatrix();
  }
  window.addEventListener('resize', resize);
  resize();

  let last = performance.now();
  let fps = 0;
  function frame(now) {
    const dt = clamp((now - last) / 1000, 0.001, 0.05);
    last = now; fps = fps * 0.9 + (1 / dt) * 0.1;
    for (const e of entries) {
      e.t += dt;
      const rig = e.rig;
      const expr = rig.expr;
      let py = 0, pz = 0, rz = 0, sx = 1, sy = 1;
      if (expr === 'angry') {
        const tr = 0.95 + 0.2 * Math.sin(e.t * 16);
        rig.setTremble(tr); rig.setPulse(0.6 + 0.4 * Math.sin(e.t * 6));
        pz = (Math.sin(e.t * 47.3) * 0.022 + Math.sin(e.t * 39.1 + 1.1) * 0.014);
        rz = Math.sin(e.t * 51) * 0.03;
        sy = 1 + Math.sin(e.t * 26.3) * 0.03; sx = 1 / Math.sqrt(sy);
      } else if (expr === 'happy') {
        rig.setTremble(0); rig.setPulse(0.2);
        py = Math.abs(Math.sin(e.t * 5.2)) * 0.055 + Math.abs(Math.sin(e.t * 10.4 + 0.7)) * 0.022;
        rz = Math.sin(e.t * 9.3) * 0.06;
        sy = 1 + py * 0.4; sx = 1 / Math.sqrt(sy);
      } else {
        rig.setTremble(0); rig.setPulse(0);
        sy = 1 + Math.sin(e.t * 2.1) * 0.012; sx = 1 / Math.sqrt(sy);
        rz = Math.sin(e.t * 0.8) * 0.03;
        rig.setLook(Math.sin(e.t * 0.45) * 0.3, Math.sin(e.t * 0.3) * 0.1);
      }
      e.group.position.set(e.homeX, e.baseY + py, pz);
      e.group.rotation.z = rz;
      e.group.scale.set(sx, sy, sx);
      rig.update(dt);
    }
    if (wantBlank) {
      camera.position.set(0, soloMode ? -0.02 : 0.5, soloMode ? 2.0 : 8.25);
      camera.lookAt(0, soloMode ? -0.19 : -0.17, 0.12);
    } else {
      camera.position.set(0, soloMode ? 0.42 : 0.55, soloMode ? 2.85 : 8.15);
      camera.lookAt(0, soloMode ? -0.01 : -0.06, 0);
    }
    renderer.render(scene, camera);
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);

  function setExpr(i, name) {
    const e = entries[i] || entries[0];
    if (!e) return;
    e.rig.setExpr(name, { instant: false });
    const card = labels.querySelectorAll('.fr-card b')[i];
    if (card) card.textContent = e.rig.expr;
  }
  function solo(name) {
    location.search = '?facerig=preview&expr=' + encodeURIComponent(name);
  }

  /* ---------------------------------------------------------------- in-browser unit / visual checks */
  function runTests() {
    const tests = [];
    const addT = (name, pass, detail) => tests.push({ name, pass: !!pass, detail });
    const tg = new THREE.Group();
    const testBody = new THREE.Mesh(new THREE.SphereGeometry(0.46, 32, 24), matteClay('#A3AF97'));
    testBody.scale.set(1.0, 1.06, 0.94);
    tg.add(testBody);
    const rig = new FaceRig({ group: tg, overlay: true, expr: 'calm', faceWidth: 0.92 });
    const geoOK = (() => {
      let n = 0, bad = 0;
      rig.root.traverse((o) => {
        if (o.isMesh) {
          n++;
          const p = o.geometry && o.geometry.attributes && o.geometry.attributes.position;
          if (!p || !p.count) bad++;
        }
      });
      return { n, bad };
    })();
    addT('3d_parts_exist', geoOK.n >= 20 && geoOK.bad === 0, { meshes: geoOK.n, badGeometry: geoOK.bad });
    const m0 = rig.getMetrics();
    addT('anchors_resolved', FACE_ANCHOR_NAMES.every((k) => Array.isArray(m0.anchors[k]) && m0.anchors[k].every((v) => Number.isFinite(v))), { source: m0.source, anchors: m0.anchors });
    addT('calm_eye_diameter_6to8pct', m0.eyeDiameterRatio >= FACE_RIG_SPEC.minRatio && m0.eyeDiameterRatio <= FACE_RIG_SPEC.maxRatio, { ratio: m0.eyeDiameterRatio });
    addT('calm_eye_spacing_24to28pct', m0.eyeSpacingRatio >= FACE_RIG_SPEC.minSpacing && m0.eyeSpacingRatio <= FACE_RIG_SPEC.maxSpacing, { ratio: m0.eyeSpacingRatio });
    addT('calm_eye_protrusion_le_1pct', m0.eyeProtrusionRatio <= FACE_RIG_SPEC.maxProtrusion, { ratio: m0.eyeProtrusionRatio });
    // calm blink: simulate 8 s at 60 fps, record the smallest eye height ratio
    const calmEyeSy = rig.parts.eyeL.cur.sy;
    let minK = 1, blinked = false;
    for (let i = 0; i < 480; i++) {
      rig.update(1 / 60);
      const k = rig.parts.eyeL.cur.sy / Math.max(1e-5, calmEyeSy);
      if (k < minK) minK = k;
      if (rig._blinkP > 0.4) blinked = true;
    }
    for (let i = 0; i < 30; i++) rig.update(1 / 60);
    const backK = rig.parts.eyeL.cur.sy / Math.max(1e-5, calmEyeSy);
    addT('calm_blink_happens_and_recovers', blinked && minK < 0.4 && backK > 0.85, { minHeightRatio: +minK.toFixed(3), after: +backK.toFixed(3) });

    // angry: furrowed brows, small pupil + highlight, open mouth + teeth + fangs
    rig.setExpr('angry', { instant: true });
    rig.setTremble(1); rig.setPulse(1);
    for (let i = 0; i < 6; i++) rig.update(1 / 60);
    const mA = rig.getMetrics();
    const calmPupilSy = calmEyeSy;
    addT('angry_brows_pupils_mouth',
      mA.browOp > 0.9 && mA.browRotL < -0.3 && mA.glintOp > 0.9 && mA.mouthOpenOp > 0.9 && mA.teethOp > 0.9 && mA.fangOp > 0.9 && mA.pupilScale.y < calmPupilSy * 0.95,
      { browOp: mA.browOp, browRotL: mA.browRotL, glintOp: mA.glintOp, mouthOpenOp: mA.mouthOpenOp, teethOp: mA.teethOp, fangOp: mA.fangOp, pupilSy: mA.pupilScale.y, calmSy: +calmPupilSy.toFixed(4) });

    // happy: crescent ^ ^ eyes + sparkle glints + blush pads + laughing mouth + tongue
    rig.setExpr('happy', { instant: true });
    for (let i = 0; i < 6; i++) rig.update(1 / 60);
    const mH = rig.getMetrics();
    addT('happy_crescent_blush_mouth',
      mH.crescentOp > 0.9 && mH.glintOp > 0.9 && mH.blushOp > 0.8 && mH.mouthOpenOp > 0.9 && mH.tongueOp > 0.9 && mH.pupilScale.op < 0.1,
      { crescentOp: mH.crescentOp, glintOp: mH.glintOp, blushOp: mH.blushOp, mouthOpenOp: mH.mouthOpenOp, tongueOp: mH.tongueOp, dotOp: mH.pupilScale.op });

    // sleepy: closed line eyes + small o mouth
    rig.setExpr('sleepy', { instant: true });
    for (let i = 0; i < 6; i++) rig.update(1 / 60);
    const mS = rig.getMetrics();
    addT('sleepy_closed_eyes_o_mouth', mS.lidOp > 0.9 && mS.mouthRingOp > 0.9 && mS.pupilScale.op < 0.1, { lidOp: mS.lidOp, mouthRingOp: mS.mouthRingOp, dotOp: mS.pupilScale.op });
    addT('expr_aliases_pick_evolve_map_happy', (() => { rig.setExpr('evolve'); const a = rig.expr; rig.setExpr('pick'); return a === 'happy' && rig.expr === 'happy'; })(), {});
    rig.dispose();

    // overlay default false (painted-face .glb safety)
    const tg2 = new THREE.Group();
    tg2.add(new THREE.Mesh(new THREE.SphereGeometry(0.46, 16, 12), matteClay('#9AA6B8')));
    const rigOff = new FaceRig({ group: tg2, expr: 'calm' });
    const offState = rigOff.getMetrics();
    const onState = rigOff.setOverlay(true);
    addT('overlay_default_off', offState.overlay === false && offState.visible === false && onState === true && rigOff.root.visible === true, { defaultOverlay: offState.overlay, defaultVisible: offState.visible });
    rigOff.dispose();

    if (wantBlank && entries[0]) {
      const mB = entries[0].rig.getMetrics();
      addT('blank_glb_rig_mounted', mB.overlay === true && mB.visible === true && FACE_ANCHOR_NAMES.every((k) => Array.isArray(mB.anchors[k])) && entries[0].rig.root.parent === entries[0].group,
        { model: 'blank-blue-pebble.glb', source: mB.source, width: mB.width, spacingRatio: mB.eyeSpacingRatio, anchors: mB.anchors });
    }
    const failed = tests.filter((t) => !t.pass).map((t) => t.name);
    return { pass: failed.length === 0, total: tests.length, failed, tests };
  }

  const api = {
    ready: true,
    mode: soloMode ? 'solo' : 'lineup',
    getState() {
      return {
        mode: soloMode ? 'solo' : 'lineup',
        model: wantBlank ? 'blank-blue-pebble.glb' : 'test-blob',
        fps: +fps.toFixed(1),
        entries: entries.map((e) => ({ expr: e.rig.expr, overlay: e.rig.overlay, visible: e.rig.root.visible, rig: e.rig.getMetrics() })),
      };
    },
    setExpr, solo, runTests,
    _scene: scene, _entries: entries,
  };
  window.__facerigPreview = api;
  return api;
}
