import './style.css';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { clamp, lerp, easeInOutQuad, easeOutBack, mulberry32, hashString, TAU, redrawAllCanvasTextures } from './utils.js';
import { PhysicsWorld } from './physics.js';
import { Effects } from './effects.js';
import { ToyAudio } from './audio.js';
import { Pet } from './pet.js';
import { SumoBattle } from './battle.js';
import { buildShelter } from './structures.js';
import { buildCreature, disposeCreature, baseGenome, deriveGenome, switchKind, randomGenome } from './genome.js';
import { CLAY_KINDS, FRIEND_KINDS, kindIndex } from './bodies.js';
import { makeSpecFromViews, makeSpecFromResult, makeDemoSpec, restoreSpecFromPacked, makeClaySpec, DEMO_PRESETS } from './objects.js';
import { CameraCapture } from './camera.js';
import { GazeCamera } from './gaze.js';
import { VoiceController } from './voice.js';
import { Symbols } from './symbols.js';
import { subscribeAI, ai, aiDebug } from './cutout.js';
import { setupStudio, BG_COLOR } from './clay.js';
import { reconstructFromViews, viewFromAnalysis } from './multiview3d.js';
import { OpeningScene, OPENING_KINDS, OPENING_META } from './opening.js';
import { preloadGlbModels, glbEntry, glbReady, onGlbUpdate, GLB_KINDS, probeGlbPoint } from './glbmodels.js';

/* ------------------------------------------------------------------ renderer / scene (v7 museum matte-clay studio) */
const canvas = document.getElementById('scene');
let renderer;
try {
  renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false, powerPreference: 'high-performance' });
  if (!renderer || !renderer.getContext()) throw new Error('WebGL context unavailable');
} catch (err) {
  window.__showWebGLFallback && window.__showWebGLFallback(err);
  throw err;
}
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.NoToneMapping;

const scene = new THREE.Scene();
scene.background = new THREE.Color(BG_COLOR);
scene.fog = new THREE.Fog(BG_COLOR, 16, 38);
setupStudio(renderer, scene);

const camera = new THREE.PerspectiveCamera(36, window.innerWidth / window.innerHeight, 0.1, 60);
function aspectFov(aspect) { return aspect < 0.8 ? 44 : 36; }
/* v8.1: the battle camera sits far enough back that both whole bodies, their shadows and the whole
   dash distance stay in frame — also on portrait phones (wider battle FOV + higher, further rig). */
function makeBattleCam() {
  const aspect = window.innerWidth / Math.max(1, window.innerHeight);
  // v8.3 (Mash memo): portrait battle camera pulled back ~9% so the ring keeps ~7% side margins
  // (was 1.9%/2.3% — the ring edge nearly touched the phone edges)
  // v8.6: portrait battle rig pulled back to 1.24× + FOV 56→58. With the ring cushion body bound (0.90·ring)
  // and the knock-out slide cap (battle.js outMaxR 2.7) both bodies now stay inside the 390px frame with
  // ≥ ~40px fight margin and ≥ ~10px even when the loser tumbles off the cushion (was 3.6px / clipped).
  if (aspect < 0.8) return { pos: new THREE.Vector3(0, 5.38, 13.28), target: new THREE.Vector3(0, 0.30, 0.05) };
  if (aspect < 1.15) return { pos: new THREE.Vector3(0, 3.55, 7.9), target: new THREE.Vector3(0, 0.38, 0) };
  return { pos: new THREE.Vector3(0, 3.15, 6.95), target: new THREE.Vector3(0, 0.42, 0) };
}
function battleFov(aspect) { return aspect < 0.8 ? 58 : aspect < 1.15 ? 44 : 38; }
let CAM_BATTLE = makeBattleCam();
function makeHomeCam() {
  const aspect = window.innerWidth / Math.max(1, window.innerHeight);
  // v8.3 (Mash memo: mobile pet size/whitespace): portrait phones now view the studio from a gentle
  // front-left angle — the buddy sits nearer the lens (+~13% on-screen width) and is nudged off the left
  // edge, while the shelter stays fully inside the right margin. Desktop / tablet rigs are unchanged.
  if (aspect < 0.8) return { pos: new THREE.Vector3(-2.06, 1.65, 8.04), target: new THREE.Vector3(0.36, 0.39, 0.06) };
  if (aspect < 1.15) return { pos: new THREE.Vector3(0.55, 1.62, 6.0), target: new THREE.Vector3(0.32, 0.36, 0.05) };
  return { pos: new THREE.Vector3(0.55, 1.50, 5.35), target: new THREE.Vector3(0.32, 0.36, 0.05) };
}
camera.fov = aspectFov(window.innerWidth / Math.max(1, window.innerHeight));
camera.updateProjectionMatrix();
let CAM_HOME = makeHomeCam();
camera.position.copy(CAM_HOME.pos);

const controls = new OrbitControls(camera, renderer.domElement);
controls.target.copy(CAM_HOME.target);
controls.enableDamping = true;
controls.dampingFactor = 0.08;
controls.enablePan = false;
controls.minDistance = 2.3;
controls.maxDistance = 12;
controls.minPolarAngle = 0.2;
controls.maxPolarAngle = 1.5;
controls.rotateSpeed = 0.85;
controls.zoomSpeed = 0.9;

/* ------------------------------------------------------------------ floor: seamless warm studio sweep + soft shadows */
const floor = new THREE.Mesh(
  new THREE.CircleGeometry(26, 96),
  new THREE.ShadowMaterial({ color: new THREE.Color('#5d4c3c'), opacity: 0.20 })
);
floor.rotation.x = -Math.PI / 2;
floor.receiveShadow = true;
scene.add(floor);

/* soft studio lights for the matte clay (RoomEnvironment env map does the rest) */
const hemi = new THREE.HemisphereLight('#FFFDF8', '#D9CBB8', 0.40);
scene.add(hemi);
const sun = new THREE.DirectionalLight('#FFF9EE', 0.92);
sun.position.set(-3.4, 6.4, 4.8);
sun.castShadow = true;
sun.shadow.mapSize.set(1024, 1024);
sun.shadow.camera.left = -5.5; sun.shadow.camera.right = 5.5;
sun.shadow.camera.top = 5.5; sun.shadow.camera.bottom = -5.5;
sun.shadow.camera.near = 1; sun.shadow.camera.far = 24;
sun.shadow.bias = -0.0006;
sun.shadow.normalBias = 0.04;
sun.shadow.radius = 4;
scene.add(sun);
const fill = new THREE.DirectionalLight('#FFFFFF', 0.32);
fill.position.set(4.6, 2.6, -2.8);
scene.add(fill);
const backRim = new THREE.DirectionalLight('#FFEEDC', 0.18);
backRim.position.set(1.5, 3.2, -4.5);
scene.add(backRim);

const roomGroup = new THREE.Group();
scene.add(roomGroup);

/* ------------------------------------------------------------------ systems */
const audio = new ToyAudio();
const effects = new Effects(scene);
const symbols = new Symbols(scene);
const physics = new PhysicsWorld();
physics.onImpact = (body, strength) => {
  const s = clamp(strength / 5, 0.25, 1.2);
  audio.play('plop', { strength: s });
  if (strength > 2.2) {
    effects.dust(new THREE.Vector3(body.pos.x, 0.02, body.pos.z), { count: 4, colors: ['#D8CBB8', '#C6B6A0'], size: 0.26 });
  }
};

let stage = 0;
let generation = 1;
let chosen = false;       // v7.1: true once the first-visit creature choice is stored
let openingActive = false; // v7.1: wordless 3-creature opening on the studio floor
let showGhost = false;
let ancestorGhosts = [];
let ghostGroup = new THREE.Group();
ghostGroup.visible = false;
scene.add(ghostGroup);
let elapsed = 0;
let offlineReport = null;
let lastVoiceResult = null;
let texGuardT = 0;
let shakeAmt = 0;
let lastScan = null;
let glLostCount = 0;

function addShake(a) { shakeAmt = Math.min(0.4, Math.max(shakeAmt, a)); }

function observedBodies() { return physics.bodies.filter((b) => b.observed && !b.absorbed && !b.consumed); }

/* v9.1: one observation history for every path — the pet's own gaze (curio) and `Evolve with this` both log
   here, so `Evolve with this` no longer "skips" observation silently. */
let observedTotal = 0;
const observationLog = [];
function recordObservation(body, via = 'gaze') {
  observedTotal += 1;
  const an = (body && body.spec && body.spec.analysis) || {};
  observationLog.push({
    via, id: (body && body.spec && body.spec.id) || null,
    propId: an.propId || null, label: an.aiLabel || null, at: Date.now(),
  });
  if (observationLog.length > 24) observationLog.shift();
}

/* ------------------------------------------------------------------ shelter (matched to the clay kind) */
function shelterSpot() {
  const aspect = window.innerWidth / Math.max(1, window.innerHeight);
  // portrait phones: tuck the shelter a bit closer so creature + whole shelter fit inside the slim view
  if (aspect < 0.8) return { x: 0.94, z: -0.20, rotY: -0.18 };
  return { x: 1.22, z: 0.0, rotY: -0.24 };
}
let shelter = null;
function shelterScale() {
  // v8.3 (Mash memo, mobile pet size): portrait phones draw the shelter a bit smaller so the buddy + shelter fit
  // the narrower frame while the camera sits closer to the buddy.
  // v8.6 (Mash v8.4 review): the shelter read ~1.7–2× the pet's width — now 0.68 desktop · 0.62 portrait
  // (≈1.2–1.4× the pet, a little bench/bed beside it instead of a roof over it).
  const aspect = window.innerWidth / Math.max(1, window.innerHeight);
  return aspect < 0.8 ? 0.62 : 0.68;
}
function rebuildShelter(kind, opts = {}) {
  if (shelter) shelter.dispose();
  shelter = buildShelter(kind, { scale: shelterScale() });
  const spot = shelterSpot();
  shelter.group.position.set(spot.x, 0, spot.z);
  shelter.group.rotation.y = spot.rotY;
  roomGroup.add(shelter.group);
  if (opts.pop) {
    shelter.popIn = true;
    shelter.group.scale.setScalar(0.86 * shelter.baseScale);
  }
  return shelter;
}

/* ------------------------------------------------------------------ pet */
const pet = new Pet({
  scene, effects, audio, physics, symbols,
  hooks: {
    getShelter: () => shelter,
    onObserved: (body) => { recordObservation(body, 'gaze'); updateUI(); saveSoon(); },
    onEvolved: () => {
      refreshGhosts();
      stage = pet.genome.stage || 0;
      updateUI();
      // v9.1: the genome + ancestors were already committed and saved atomically in absorbIntoPet → no extra save
    },
    // v8.4 (Mash P0 #2): the growth beat ended — show a clear "Evolved!" call-out for a short beat,
    // then hand the hint back to the normal next-step guidance (\Tap Evolve to grow!\ / \All grown up!\).
    onEvolveDone: () => {
      evolvedUntil = performance.now() + 2000;
      updateUI();
      clearTimeout(evolveHintTimer);
      evolveHintTimer = setTimeout(() => { evolvedUntil = 0; updateUI(); }, 2050);
    },
  },
});
pet.getCameraPos = () => camera.position.clone();

/* ------------------------------------------------------------------ v7.1 wordless first-visit opening */
const opening = new OpeningScene({
  scene, effects, audio,
  onPick: (kind) => enterFromOpening(kind),
  onSelect: (i, kind) => {
    showOpeningCard(i, kind);
    if (i >= 0) focusOpeningPreview(i); else resetOpeningCamera();
    updateUI();
  },
});
/* ---- v8.1 guided opening DOM: “Pick a friend” · name card · Back / Pick */
const openingUI = {
  title: document.getElementById('op-title'),
  sub: document.getElementById('op-sub'),
  hint: document.getElementById('op-hint'),
  card: document.getElementById('pick-card'),
  avatar: document.getElementById('pick-avatar'),
  name: document.getElementById('pick-name'),
  trait: document.getElementById('pick-trait'),
  ok: document.getElementById('pick-ok'),
  back: document.getElementById('pick-back'),
};
const KIND_UI = {
  0: { name: 'Pebble', color: '#9AA6B8', shape: '50% / 44%', w: '38px', h: '27px' },
  1: { name: 'Blocky', color: '#A3AF97', shape: '26%', w: '30px', h: '33px' },
  2: { name: 'Grain', color: '#E0C58A', shape: '50% 50% 42% 46%', w: '34px', h: '24px' },
  3: { name: 'Seed', color: '#EAE1D4', shape: '46%', w: '29px', h: '32px' },
};
function showOpeningCard(idx, kind) {
  const meta = OPENING_META[kind] || KIND_UI[kind];
  if (idx < 0 || !meta || !openingUI.card) {
    document.body.classList.remove('op-selected');
    if (openingUI.card) { openingUI.card.classList.remove('show'); openingUI.card.setAttribute('aria-hidden', 'true'); }
    return;
  }
  const k = KIND_UI[kind] || { color: '#9AA6B8' };
  openingUI.name.textContent = meta.name;
  openingUI.trait.textContent = meta.trait;
  if (openingUI.avatar) {
    openingUI.avatar.style.setProperty('--c', k.color);
    const av = openingUI.avatar.firstElementChild;
    if (av) { av.style.width = k.w; av.style.height = k.h; av.style.borderRadius = k.shape; }
  }
  document.body.classList.add('op-selected');
  openingUI.card.classList.add('show');
  openingUI.card.setAttribute('aria-hidden', 'false');
}
function focusOpeningPreview(i) {
  const e = opening.entries[i];
  if (!e) return;
  const a = window.innerWidth / Math.max(1, window.innerHeight);
  const base = makeOpeningCam();
  const pos = new THREE.Vector3(base.pos.x + e.x * 0.40, base.pos.y * (a < 0.8 ? 0.99 : 0.94), base.pos.z * (a < 0.8 ? 0.94 : 0.90));
  const tgt = new THREE.Vector3(e.x * 0.78, 0.52, 0.08);
  animateCamera(pos, tgt, 0.65);
}
function resetOpeningCamera(dur = 0.55) {
  const b = makeOpeningCam();
  animateCamera(b.pos, b.target, dur);
}
if (openingUI.ok) openingUI.ok.addEventListener('click', () => { audio.unlock(); opening.confirm(); });
if (openingUI.back) openingUI.back.addEventListener('click', () => { audio.unlock(); opening.cancel(); });
function makeOpeningCam() {
  const aspect = window.innerWidth / Math.max(1, window.innerHeight);
  if (aspect < 0.8) return { pos: new THREE.Vector3(0, 2.0, 10.7), target: new THREE.Vector3(0, 0.42, 0.02) };
  if (aspect < 1.15) return { pos: new THREE.Vector3(0, 1.48, 6.3), target: new THREE.Vector3(0, 0.42, 0.02) };
  return { pos: new THREE.Vector3(0, 1.30, 4.72), target: new THREE.Vector3(0, 0.42, 0.03) };
}
let CAM_OPENING = makeOpeningCam();
function openOpening() {
  chosen = false;
  openingActive = true;
  document.body.classList.add('in-opening');
  // hide the normal room + pet while the three candidates stand side by side on the studio floor
  roomGroup.visible = false;
  pet.root.visible = false;
  pet.shadow.visible = false;
  ghostGroup.visible = false;
  controls.enabled = false;
  camAnim = null;
  opening.setLayout(window.innerWidth / Math.max(1, window.innerHeight));
  opening.open();
  showOpeningCard(-1, null);
  CAM_OPENING = makeOpeningCam();
  camera.position.copy(CAM_OPENING.pos);
  controls.target.copy(CAM_OPENING.target);
  controls.update();
  panTarget.cur.copy(controls.target); panTarget.prev.copy(controls.target);
  hideBadge();
}
function enterFromOpening(kind) {
  if (!openingActive) return;
  openingActive = false;
  chosen = true;
  opening.close();
  document.body.classList.remove('in-opening');
  document.body.classList.remove('op-selected');
  showOpeningCard(-1, null);
  const idx = kindIndex(kind);
  const seed = ((Date.now() % 100000) + 3) >>> 0;
  pet.resetFor(baseGenome(seed, idx));
  stage = 0; generation = 1;
  physics.clear();
  absorbFx = null;
  rebuildShelter(idx, { pop: true });
  roomGroup.visible = true;
  pet.root.visible = true;
  pet.shadow.visible = true;
  ghostGroup.visible = showGhost && pet.ancestors.length > 0;
  controls.enabled = true;
  CAM_HOME = makeHomeCam();
  animateCamera(CAM_HOME.pos, CAM_HOME.target, 0.85);
  syncKindUI();
  refreshGhosts();
  audio.unlock && audio.unlock();
  audio.play('sparkle');
  audio.play('happy');
  effects.ring(new THREE.Vector3(pet.pos.x, 0.04, pet.pos.z), { color: '#FFE3B0', from: 0.32, to: 2.4, dur: 0.8, opacity: 0.8 });
  effects.motes(pet._center(), { count: 14, colors: ['#FFF8E2', pet.genome.color, '#FFE7B0'], speed: 1.0, up: 1.3, size: 0.3, life: 0.9, spread: 0.25 });
  pet.squashVel -= 1.2;
  pet.setExpression('happy', 1.5);
  greeted = true;
  pet.greetCooldown = 0;
  pet.greetWave('welcome');
  updateUI();
  saveSoon();
  if (physics.bodies.length === 0) startOnboarding();
}

const initialSeed = (Date.now() % 100000) + 3;
let bootKind = 0; // 파란 넙적이 (default #1 per user)
pet.buildGenome(baseGenome(initialSeed, bootKind), 1);
rebuildShelter(pet.genome.kind);

/* ------------------------------------------------------------------ v8: `.glb` clay models
   preloadGlbModels() runs at the very start of boot() (three-bead wordless pulse while ~2.3 MB downloads).
   If a model finishes after boot (slow network) this subscriber swaps late arrivals into the pet and the
   opening; a failed model keeps the procedural matte-clay body as the safe fallback. */
onGlbUpdate((idx) => {
  if (!glbReady(idx)) return;
  try {
    if (pet.creature && !pet.creature.glbMode && kindIndex(pet.genome.kind) === idx) pet._attachModel(pet.genome);
    if (opening && opening.entries && opening.entries.length) opening.refreshCreatures();
    if (ghostGroup.visible) refreshGhosts();
  } catch (err) { console.warn('[glb] late swap failed', err); }
});

/* ------------------------------------------------------------------ battle */
const battle = new SumoBattle({
  scene, effects, audio,
  hooks: {
    onEnter: () => {
      roomGroup.visible = false;
      pet.root.visible = false;
      pet.shadow.visible = false;
      ghostGroup.visible = false;
      document.body.classList.add('in-battle');
      battleBtn.classList.add('active');
      if (battleWinnerEl) { battleWinnerEl.classList.remove('show'); battleWinnerEl.textContent = ''; lastWinnerTxt = ''; }
      CAM_BATTLE = makeBattleCam();
      camera.fov = battleFov(window.innerWidth / Math.max(1, window.innerHeight));
      camera.updateProjectionMatrix();
      // v8.6: the portrait battle rig sits ~14.2 from its target; raise the orbit zoom-out limit (home: 12)
      // so OrbitControls.update() does not pull the battle camera back in (it silently clamped 13.28 → 11.25).
      controls.maxDistance = 16;
      animateCamera(CAM_BATTLE.pos, CAM_BATTLE.target, 1.0);
      updateUI();
    },
    onExit: () => {
      roomGroup.visible = true;
      pet.root.visible = true;
      pet.shadow.visible = true;
      ghostGroup.visible = showGhost;
      document.body.classList.remove('in-battle');
      battleBtn.classList.remove('active');
      if (battleWinnerEl) { battleWinnerEl.classList.remove('show'); battleWinnerEl.textContent = ''; lastWinnerTxt = ''; }
      if (hpColMe) { hpColMe.classList.remove('win', 'lose'); hpColFoe.classList.remove('win', 'lose'); }
      camera.fov = aspectFov(window.innerWidth / Math.max(1, window.innerHeight));
      camera.updateProjectionMatrix();
      controls.maxDistance = 12;
      animateCamera(CAM_HOME.pos, CAM_HOME.target, 0.9);
      pet.onReturnFromBattle();
      updateUI();
    },
    onResult: (result) => { pet.onBattleResult(result); updateUI(); saveSoon(); },
    onShake: (a) => addShake(a),
    getCameraPos: () => camera.position,
  },
});

/* ------------------------------------------------------------------ camera animation + focus pan */
let camAnim = null;
const panTarget = (() => { const v = new THREE.Vector3(0.3, 0.42, 0.05); return { cur: v.clone(), prev: v.clone() }; })();
function animateCamera(toPos, toTarget, dur = 1.0) {
  camAnim = {
    t: 0, dur,
    fromPos: camera.position.clone(), toPos: toPos.clone(),
    fromTarget: controls.target.clone(), toTarget: toTarget.clone(),
  };
}
function updateCameraAnim(dt) {
  if (!camAnim) return;
  camAnim.t += dt;
  const k = easeInOutQuad(clamp(camAnim.t / camAnim.dur, 0, 1));
  camera.position.lerpVectors(camAnim.fromPos, camAnim.toPos, k);
  controls.target.lerpVectors(camAnim.fromTarget, camAnim.toTarget, k);
  panTarget.cur.copy(controls.target);
  panTarget.prev.copy(controls.target);
  if (camAnim.t >= camAnim.dur) camAnim = null;
}
let focusLock = false;
function updateFocusPan(dt) {
  if (battle.active || camAnim || focusLock || openingActive) return;
  const home = new THREE.Vector3(CAM_HOME.target.x, CAM_HOME.target.y, CAM_HOME.target.z);
  let desired = home;
  const pr = Math.hypot(pet.pos.x, pet.pos.z);
  if (pr > 0.75) {
    const k = Math.min(0.55, (pr - 0.25) / pr);
    desired = new THREE.Vector3(home.x + pet.pos.x * k * 0.45, home.y, home.z + pet.pos.z * k * 0.5);
  }
  panTarget.cur.lerp(desired, 1 - Math.exp(-2.4 * dt));
  const dx = panTarget.cur.x - panTarget.prev.x;
  const dy = panTarget.cur.y - panTarget.prev.y;
  const dz = panTarget.cur.z - panTarget.prev.z;
  if (Math.abs(dx) + Math.abs(dy) + Math.abs(dz) > 1e-5) {
    camera.position.x += dx; camera.position.y += dy; camera.position.z += dz;
    controls.target.x += dx; controls.target.y += dy; controls.target.z += dz;
    panTarget.prev.copy(panTarget.cur);
  }
}

/* ------------------------------------------------------------------ onboarding + begging */
function makeCameraButtonPoint() {
  const b = cameraBtn.getBoundingClientRect();
  const cx = (b.left + b.right) / 2, cy = (b.top + b.bottom) / 2;
  const ndc = new THREE.Vector3((cx / window.innerWidth) * 2 - 1, -((cy / window.innerHeight) * 2 - 1), 0.5);
  const p = ndc.unproject(camera);
  const near = new THREE.Vector3(pet.pos.x, 0.03, pet.pos.z + 0.7);
  return p.lerp(near, 0.65);
}
function startOnboarding() {
  if (cameraBtn) cameraBtn.classList.add('onboard');
  pet.startOnboarding(makeCameraButtonPoint, 10);
}
function stopOnboarding() {
  if (cameraBtn) cameraBtn.classList.remove('onboard');
  pet.stopOnboarding();
}
let begArmed = true;
let begCooldown = 0;
function tryBeg(reason) {
  if (!begArmed || begCooldown > 0 || battle.active) return;
  if (['beg', 'evolveCharge', 'cradle'].includes(pet.state)) return;
  begArmed = false;
  begCooldown = 38;
  pet.startBegging(reason);
}
function updateBegging(dt) {
  if (begCooldown > 0) begCooldown = Math.max(0, begCooldown - dt);
  if (battle.active || begCooldown > 0 || pet.state === 'evolveCharge' || pet.state === 'cradle' || pet.state === 'toRest') return;
  if (physics.bodies.length === 0 && elapsed > 11 && begArmed) tryBeg('idle');
}

/* ------------------------------------------------------------------ spawning objects */
function pickDropSpot(r, radius = 1.5) {
  const aspect = window.innerWidth / Math.max(1, window.innerHeight);
  const narrow = aspect < 0.8;
  const limX = narrow ? 0.8 : 2.1;
  const limZ = narrow ? 0.9 : 1.9;
  let best = null, bestScore = -1e9;
  const sx = shelter ? shelter.group.position.x : 1.22, sz = shelter ? shelter.group.position.z : 0;
  const sRad = shelter ? Math.max(shelter.width, shelter.depth) * (shelter.baseScale ?? 1) * 0.5 + 0.15 : 1.0;
  for (let i = 0; i < 18; i++) {
    const ang = Math.random() * TAU;
    const d = 0.55 + Math.random() * radius;
    const x = clamp(pet.pos.x + Math.sin(ang) * d, -limX, limX);
    const z = clamp(pet.pos.z + Math.cos(ang) * d, -limZ, limZ);
    let minD = 99;
    for (const b of physics.bodies) minD = Math.min(minD, Math.hypot(b.pos.x - x, b.pos.z - z) - (b.r + r));
    minD = Math.min(minD, Math.hypot(x - sx, z - sz) - sRad - r);
    minD = Math.min(minD, Math.hypot(x - pet.pos.x, z - pet.pos.z) - 0.75 - r);
    const score = minD - Math.max(0, z - 1.0) * 0.25 + Math.random() * 0.12;
    if (score > bestScore) { bestScore = score; best = { x, z }; }
  }
  return best || { x: pet.pos.x + 1.1, z: pet.pos.z + 0.4 };
}

function spawnObject(spec, group) {
  const spot = pickDropSpot(spec.colliderR);
  group.position.set(spot.x, 2.0 + Math.random() * 0.3, spot.z);
  group.rotation.set(0, 0, 0);
  roomGroup.add(group);
  const body = physics.add(spec, group, group.position, new THREE.Vector3((Math.random() - 0.5) * 0.4, 0, (Math.random() - 0.5) * 0.4));
  body.scaleT = 0;
  body.absorbed = false;
  body.yaw = (Math.random() - 0.5) * 0.5;
  body.quat.setFromEuler(new THREE.Euler(0, body.yaw, 0));
  body.group.scale.setScalar(0.01);
  body.group.position.copy(body.pos);
  audio.play('whoosh');
  stopOnboarding();
  pet.onBodyDropped(body);
  updateUI();
  saveSoon();
  return body;
}

/* ------------------------------------------------------------------ evolution: absorb beat */
let absorbFx = null;
function startAbsorbFx(targets = null) {
  // v8.3: absorb ONLY the toys chosen for this Evolve (one observed toy) — other toys stay on the floor.
  const list = Array.isArray(targets) ? targets : physics.bodies.filter((b) => !b.consumed);
  absorbFx = {
    t: 0, dur: 0.5, // v8.4: the toy is absorbed into the pet by the swap beat (~0.42 s) so it never covers the new look
    items: list.map((b, i) => {
      b.sleeping = true;
      b.vel.set(0, 0, 0);
      b.absorbed = true;
      return { b, from: b.group.position.clone(), fromScale: b.group.scale.x || 1, dir: i % 2 ? 1 : -1 };
    }),
  };
}
function updateAbsorbFx(dt) {
  if (!absorbFx) return;
  absorbFx.t += dt;
  const tx = pet.pos.x, ty = pet.baseY + pet.hopY + pet.bodyCenterY, tz = pet.pos.z;
  const k = easeInOutQuad(clamp((absorbFx.t - 0.08) / (absorbFx.dur - 0.08), 0, 1));
  for (const it of absorbFx.items) {
    const b = it.b;
    const x = lerp(it.from.x, tx, k) + Math.sin(k * Math.PI * 3) * 0.14 * it.dir * (1 - k);
    const z = lerp(it.from.z, tz, k) + Math.cos(k * Math.PI * 3) * 0.14 * it.dir * (1 - k);
    const arc = Math.sin(k * Math.PI) * 0.5;
    const y = lerp(it.from.y, ty, k) + arc;
    b.group.position.set(x, y, z);
    b.group.scale.setScalar(Math.max(0.02, it.fromScale * (1 - 0.94 * k)));
    b.group.rotation.y += dt * 6 * it.dir;
  }
  if (absorbFx.t >= absorbFx.dur) {
    for (const it of absorbFx.items) { it.b.group.visible = false; }
    absorbFx = null;
    // v9.1: the consumed state was already committed + saved atomically with the genome → no extra save here
  }
}

/* ================================================================== v9.1 (Andrew P0 #1) — atomic absorb & evolve
   One synchronous state update + ONE immediate save():
       observation (observed + brain notify + observation log)  →  item absorbed + consumed  →  genome/stage
   The squash-&-bounce beat (pet.commitEvolve → absorbFx) is pure animation on top of the committed state, so a
   reload at ANY frame restores the same genome (feature attached) AND the consumed toy — never "toy gone, genome
   missing". Used by BOTH `Evolve with this` (clay item) and the Evolve button. */
function absorbIntoPet(target, opts = {}) {
  if (!target || !target.spec || target.consumed) return { ok: false, reason: 'invalid' };
  if (battle.active) return { ok: false, reason: 'busy' };
  if (pet.state === 'evolveCharge') return { ok: false, reason: 'busy' };
  const prevGenome = pet.genome;
  const nextGenome = deriveGenome(prevGenome, [target.spec], { seed: prevGenome.seed, kind: prevGenome.kind });
  if (nextGenome.stage === (prevGenome.stage || 0)) return { ok: false, reason: 'full', nextGenome };
  const via = opts.via || 'evolve';
  let firstObserved = false;
  // ---- ONE synchronous state update: observation + consumption + genome ------------------------------
  if (!target.observed) {
    target.observed = true;
    firstObserved = true;
    if (pet.brain && pet.brain.notify) pet.brain.notify('observed');
    recordObservation(target, via);
  }
  target.absorbed = true;
  target.consumed = true;
  const committed = pet.commitEvolve(nextGenome);      // genome/features/stage change NOW; mesh swaps at the beat
  if (!committed) return { ok: false, reason: 'busy' };
  stage = nextGenome.stage;
  // ---- ONE immediate save (cancel any pending debounce so an older snapshot can never overwrite this) --
  if (saveTimer) { clearTimeout(saveTimer); saveTimer = 0; }
  saveState();
  updateUI();
  return { ok: true, nextGenome, prevGenome, via, firstObserved };
}

/* ------------------------------------------------------------------ v9.0 clay fusion: absorb a clay item into the pet */
function clayEvolveWith(body) {
  if (!body || body.consumed || body.absorbed) return false;
  if (battle.active || pet.state === 'evolveCharge' || !body.spec) return false;
  const res = absorbIntoPet(body, { via: 'clay-evolve' });
  if (!res.ok) {
    if (res.reason === 'full') {
      // already fully grown (3 features) → the clay item stays on the floor as a toy and the pet is happy
      pet.setExpression('happy', 1.5);
      updateUI();
    }
    return false;
  }
  startAbsorbFx([body]);
  return true;
}

function requestEvolve() {
  audio.unlock();
  if (battle.active) return;
  if (pet.state === 'evolveCharge') return;
  // v8.3 fix (Andrew P0 #1): one Evolve = ONE observed toy → ONE feature.
  // Before: every non-consumed body on the floor (observed or not) was absorbed and marked consumed,
  // while deriveGenome only kept the newest spec — so an unobserved mug vanished and the buddy the pet had
  // actually looked at was the one NOT reflected. Now the target is the newest OBSERVED toy; unobserved toys
  // stay on the floor, and other observed toys wait for the next Evolve.
  const obs = observedBodies();
  if (obs.length < 1) {
    // no absorbed object yet → confused little head tilt
    audio.play('curious');
    pet.setExpression('curious', 1.4);
    return;
  }
  const target = obs[obs.length - 1];
  // v9.1: atomic commit (observation already logged by the gaze) + single save, same path as `Evolve with this`
  const res = absorbIntoPet(target, { via: 'evolve-button' });
  if (!res.ok) {
    if (res.reason === 'full') pet.setExpression('happy', 1.6);   // already fully embedded (3 features) → just happy
    return;
  }
  startAbsorbFx([target]);
}

function nextGeneration() {
  audio.unlock();
  if (battle.active || pet.state === 'evolveCharge') return;
  physics.clear();
  absorbFx = null;
  generation += 1;
  // v8.3: cycle only the three GLB friends (Pebble → Blocky → Seed) — no Grain
  const curSlot = Math.max(0, FRIEND_KINDS.indexOf(kindIndex(pet.genome.kind)));
  const newKind = FRIEND_KINDS[(curSlot + 1) % FRIEND_KINDS.length];
  const baby = baseGenome(((Date.now() & 0xffffff) + generation * 7919) >>> 0, newKind);
  pet.resetFor(baby);
  rebuildShelter(newKind, { pop: true });
  stage = 0;
  audio.play('sparkle');
  audio.play('happy');
  effects.ring(new THREE.Vector3(0, 0.04, 0), { color: '#E7D9BF', from: 0.3, to: 2.8, dur: 0.8, opacity: 0.7 });
  effects.burst(new THREE.Vector3(pet.pos.x, 0.7, pet.pos.z), { count: 18, colors: [baby.color, '#EFE6D6', '#fff'], speed: 1.6, up: 1.9, size: 0.42, life: 1.0, spread: 0.3 });
  refreshGhosts();
  syncKindUI();
  updateUI();
  saveSoon();
}

function switchCreatureKind(kind, opts = {}) {
  const idx = kindIndex(kind);
  if (pet.state === 'evolveCharge') return;
  if (idx === kindIndex(pet.genome.kind) && !opts.force) return;
  audio.unlock();
  physics.wakeNear && physics.wakeNear(new THREE.Vector3(pet.pos.x, 0, pet.pos.z), 99);
  const g = switchKind(pet.genome, idx);
  stage = g.stage || 0;
  // clear observed state on existing objects? keep them
  pet.buildGenome(g, g.seed || 1);
  rebuildShelter(idx, { pop: true });
  if (['cradle', 'toRest', 'beg', 'curio', 'sulky', 'stare', 'wander', 'playhop'].includes(pet.state)) {
    pet._setState('idle', 0);
    pet.baseY = 0; pet.baseYTarget = 0; pet.settle = 0;
    pet.pos.x = pet.home.x; pet.pos.z = pet.home.z; pet.yaw = 0.12; pet.targetYaw = 0.12;
  }
  pet.squashVel -= 1.4;
  pet.setExpression('curious', 1.2);
  effects.burst(pet._center(), { count: 10, colors: ['#EFE6D6', g.color, '#fff'], speed: 1.0, up: 1.3, size: 0.34, life: 0.7 });
  audio.play('pop');
  syncKindUI();
  refreshGhosts();
  updateUI();
  saveSoon();
}

/* ------------------------------------------------------------------ ancestor ghosts */
function clearGhosts() {
  for (const g of ghostGroup.children.slice()) {
    ghostGroup.remove(g);
    g.traverse((o) => {
      if (o.isMesh) {
        if (o.geometry && !o.geometry.userData.shared) o.geometry.dispose();
        (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => { if (m) m.dispose(); });
      }
    });
  }
  ancestorGhosts = [];
}
function refreshGhosts() {
  clearGhosts();
  ghostGroup.visible = showGhost && pet.ancestors.length > 0;
  if (!ghostGroup.visible) return;
  const spots = [
    new THREE.Vector3(-1.45, 0, -0.55), new THREE.Vector3(0.1, 0, -1.35),
    new THREE.Vector3(-1.05, 0, 0.75), new THREE.Vector3(1.0, 0, -1.35),
  ];
  pet.ancestors.slice(-4).forEach((genome, i) => {
    let c;
    try { c = buildCreature(genome); } catch (e) { return; }
    const holder = new THREE.Group();
    holder.add(c.group);
    const spot = spots[i % spots.length];
    holder.position.copy(spot);
    holder.rotation.y = Math.atan2(camera.position.x - spot.x, camera.position.z - spot.z) * 0.7;
    c.group.position.y = c.bodyCenterY;
    holder.traverse((o) => {
      if (o.isMesh) {
        o.castShadow = false; o.receiveShadow = false;
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        mats.forEach((m) => {
          if (!m) return;
          m.transparent = true;
          m.opacity = 0.26;
          m.depthWrite = false;
        });
      }
    });
    ghostGroup.add(holder);
    ancestorGhosts.push({ holder, phase: i * 1.7 });
  });
}
function toggleGhost() {
  if (!pet.ancestors.length) return;
  showGhost = !showGhost;
  refreshGhosts();
  ghostBtn.classList.toggle('active', showGhost);
  audio.unlock();
  audio.play('chime');
  updateUI();
}

/* ------------------------------------------------------------------ scan capture → reconstructed 3D object */
const cameraCapture = new CameraCapture({
  audio,
  getBodyColor: () => (pet && pet.genome ? pet.genome.color : null),   // v9.1 contrast guard (Mash criterion)
  onCapture: (views, opts = {}) => {
    audio.unlock();
    stopOnboarding();
    // v9.0 clay library: photo 1 cutout → smooth matte-clay prop (propId + 2 clay colours) placed in the room
    if (opts.clay) {
      let spec = null;
      try { spec = makeClaySpec(opts.clay, { label: opts.label }); } catch (e) { console.warn('clay spec failed', e); spec = null; }
      if (!spec) return false;
      const body = spawnObject(spec, spec.build());
      lastScan = spec.analysis;
      showScanBadge(spec);
      // Evolve with this → after the clay item pops onto the floor, it is absorbed and fused onto the pet
      if (opts.clay.mode === 'evolve') {
        setTimeout(() => {
          try { clayEvolveWith(body); } catch (e) { console.warn('[nameless-pet] clay evolve failed', e); }
        }, 460);
      }
      return true;
    }
    if (opts.demo) {
      const spec = makeDemoSpec(opts.demo, opts.nViews || 3);
      if (spec) { spawnObject(spec, spec.build()); lastScan = spec.analysis; showScanBadge(spec); }
      return !!spec;
    }
    let spec = null;
    try { spec = makeSpecFromViews(views, { aiCutout: opts.aiCutout, cutoutMode: opts.cutoutMode, label: opts.label, tapSeeded: opts.tapSeeded, depthPreset: opts.depthPreset }); } catch (e) { console.warn('reconstruct failed', e); }
    if (spec) {
      spawnObject(spec, spec.build());
      lastScan = spec.analysis;
      showScanBadge(spec);
      return true;
    }
    // v8.8 (Andrew): views that could not be rebuilt return false → camera keeps the overlay open (no chime/close)
    return false;
  },
  onOpenChange: () => { updateUI(); },
});

function showScanBadge(spec) {
  const an = spec.analysis || {};
  const n = an.nViews || 1;
  // v9.0 clay library item (smooth clay prop matched from the photo)
  if (spec.method === 'clay' || an.cutoutMode === 'clay') {
    showBadge(`Clay item · ${an.aiLabel || 'clay'}`, 'ok');
    return;
  }
  // v8.3 (Andrew P0 #3): the built-in Demo toys are synthetic silhouettes — not a photo and not an AI cutout.
  // Label them honestly so a Demo sample can never be read as "3-photo 3D · AI cutout".
  if (spec.source === 'demo') {
    showBadge(`Demo sample · ${n}-view`, 'warn');
    return;
  }
  const methodTxt = n >= 3 ? '3-photo 3D' : n === 2 ? '2-photo 3D' : '1-photo guess';
  const aiTxt = an.aiCutout ? 'AI cutout' : (an.cutoutMode === 'tap-color' ? 'tap cutout' : 'AI offline · color cutout');
  const labelTxt = an.aiLabel ? ` · ${an.aiLabel}` : '';
  // v8.3 (Mash P0 #3): no check-mark glyph — some fonts draw ✓ as a tofu box. The green status dot says ok.
  showBadge(`${methodTxt} · ${aiTxt}${labelTxt}`, an.aiCutout || an.cutoutMode === 'tap-color' ? 'ok' : 'warn');
}

/* scan badge helper on the main AI badge element */
const aiBadge = document.getElementById('ai-badge');
const aiBadgeText = aiBadge ? aiBadge.querySelector('.ai-text') : null;
const aiBadgeBar = aiBadge ? aiBadge.querySelector('.ai-bar b') : null;
const camAi = document.getElementById('camera-ai');
const camAiText = camAi ? camAi.querySelector('span') : null;
const camAiBar = camAi ? camAi.querySelector('b') : null;
let aiDoneAt = 0;
let badgeHoldUntil = 0;
let badgeHideTimer = 0;

/* v7.1.2 clean studio: the badge is a small icon chip (dot + mini bar); its text stays as an aria-label */
function scheduleBadgeHide(ms = 3200) {
  if (badgeHideTimer) clearTimeout(badgeHideTimer);
  badgeHoldUntil = performance.now() + ms;
  badgeHideTimer = setTimeout(() => {
    badgeHideTimer = 0;
    if (performance.now() >= badgeHoldUntil - 50) hideBadge();
  }, ms + 40);
}

function showBadge(text, cls = 'ok') {
  if (!aiBadge) return;
  aiBadge.classList.remove('hidden');
  aiBadge.dataset.cls = cls;
  aiBadge.setAttribute('aria-label', text);
  aiBadge.setAttribute('title', text);
  if (aiBadgeText) aiBadgeText.textContent = text;
  if (aiBadgeBar) aiBadgeBar.style.width = cls === 'ok' ? '100%' : '0%';
  aiBadge.classList.remove('indet');
  if (cls !== 'load') scheduleBadgeHide(3400);
}
function hideBadge() { if (aiBadge) aiBadge.classList.add('hidden'); }

function aiBadgeInfo(st) {
  switch (st.phase) {
    case 'runtime': return { text: 'AI starting...', pct: null, cls: 'load' };
    case 'seg-model': return { text: `AI cutout model ${st.pct ?? 0}%`, pct: st.pct ?? 0, cls: 'load' };
    case 'segment': return { text: 'AI cutting out...', pct: null, cls: 'load' };
    case 'cls-model': return { text: `AI object model ${st.pct ?? 0}%`, pct: st.pct ?? 0, cls: 'load' };
    case 'classify': return { text: 'AI naming the object...', pct: null, cls: 'load' };
    case 'done': {
      if (st.cutout === 'ai-matte') return { text: `AI cutout · ${st.label || 'ready'}`, pct: 100, cls: 'ok' };
      return { text: `AI offline · color cutout${st.label ? ' · ' + st.label : ''}`, pct: 100, cls: 'warn' };
    }
    case 'failed': return { text: 'AI offline · fallback', pct: null, cls: 'fail' };
    default: return null;
  }
}
function renderAIStatus(st) {
  if (performance.now() < badgeHoldUntil) return;
  const info = aiBadgeInfo(st);
  if (!info) {
    hideBadge();
    if (camAi) camAi.classList.add('hidden');
    return;
  }
  if (st.phase === 'done') {
    aiDoneAt = performance.now();
    if (info.cls !== 'load') scheduleBadgeHide(3200);
  }
  if (aiBadge) { aiBadge.setAttribute('aria-label', info.text); aiBadge.setAttribute('title', info.text); }
  if (camAi) { camAi.setAttribute('aria-label', info.text); camAi.setAttribute('title', info.text); }
  const indeterminate = info.pct == null && info.cls === 'load';
  for (const [el, txt, bar] of [[aiBadge, aiBadgeText, aiBadgeBar], [camAi, camAiText, camAiBar]]) {
    if (!el) continue;
    el.classList.remove('hidden');
    el.dataset.cls = info.cls;
    if (txt) txt.textContent = info.text;
    if (bar) {
      const pct = Math.max(0, Math.min(100, info.pct ?? 0));
      if (bar === camAiBar) bar.style.width = info.cls === 'fail' ? '0px' : (info.pct == null ? '54px' : Math.round(54 * pct / 100) + 'px');
      else if (info.cls === 'fail') bar.style.width = '0%';
      else if (indeterminate) bar.style.width = '38%';
      else bar.style.width = pct + '%';
    }
    el.classList.toggle('indet', indeterminate);
  }
  if (camAi && !cameraCapture.isOpen()) camAi.classList.add('hidden');
}
if (typeof subscribeAI === 'function') subscribeAI(renderAIStatus);

/* ------------------------------------------------------------------ voice */
const camMicBtn = document.getElementById('camera-mic');
function pickTargetSpec() {
  const bodies = physics.bodies;
  for (let i = bodies.length - 1; i >= 0; i--) if (!bodies[i].absorbed) return bodies[i].spec;
  return bodies.length ? bodies[bodies.length - 1].spec : null;
}
function voiceContext() {
  return {
    genome: pet.genome,
    petState: pet.state,
    stage, generation,
    target: pickTargetSpec(),
    cameraOpen: cameraCapture.isOpen(),
    cameraHint: null,
    attachedColors: (pet.genome.features || []).map((f) => f.color || (f.colors && f.colors[0])).filter(Boolean),
  };
}
function handleVoiceResult(res) {
  lastVoiceResult = res;
  audio.unlock();
  if (battle.active) { updateUI(); return; }
  const kind = res.gesture || 'listen';
  pet.reactVoice(kind, { text: res.text, decision: res.decision, intent: res.intent });
  updateUI();
}
const voice = new VoiceController({
  audio,
  getContext: () => voiceContext(),
  onResult: (res) => handleVoiceResult(res),
  onStateChange: (st) => updateMicUI(st),
});
function updateMicUI(st) {
  const state = st || { listening: voice.listening, supported: voice.supported && !voice.unsupported, blocked: voice.blocked };
  for (const b of [micBtn, camMicBtn]) {
    if (!b) continue;
    b.classList.toggle('listening', !!state.listening);
    b.classList.toggle('unsupported', !state.supported);
    b.setAttribute('aria-pressed', state.listening ? 'true' : 'false');
  }
  pet.setListening(!!state.listening);
  updateUI();
}
function toggleMic() { audio.unlock(); voice.toggle(); }

/* ------------------------------------------------------------------ gaze (pointer / front camera) */
const gazeBtn = document.getElementById('btn-gaze');
const gazePreview = document.getElementById('gaze-preview');
const pointer = { x: 0, y: 0, lastT: -999, seen: false };
const gazeCam = new GazeCamera({ videoEl: gazePreview, onPresence: () => { updateUI(); } });
const gaze = { active: false, source: 'none', x: 0, y: 0, sx: 0, sy: 0, camPresent: false };
function noteUserSeen(source) {
  if (pointer.seen || openingActive) return;   // v8.1: no stray pixel-spark over the pick-a-friend line-up
  pointer.seen = true;
  pet.greetWave(source);
}
function updatePointerFromEvent(e) {
  pointer.x = (e.clientX / Math.max(1, window.innerWidth)) * 2 - 1;
  pointer.y = -((e.clientY / Math.max(1, window.innerHeight)) * 2 - 1);
  pointer.lastT = elapsed;
}
window.addEventListener('pointermove', (e) => {
  updatePointerFromEvent(e);
  if (openingActive) opening.setPointer((e.clientX / Math.max(1, window.innerWidth)) * 2 - 1, -((e.clientY / Math.max(1, window.innerHeight)) * 2 - 1));
  noteUserSeen('pointer');
}, { passive: true });
window.addEventListener('pointerdown', (e) => { updatePointerFromEvent(e); noteUserSeen('touch'); }, { passive: true });
window.addEventListener('focus', () => { if (elapsed > 1.5 && !openingActive) pet.greetWave('return'); });
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && elapsed > 1.5 && !openingActive) pet.greetWave('return');
});
function syncGazeUI() {
  if (!gazeBtn) return;
  gazeBtn.classList.toggle('active', gazeCam.active);
  gazeBtn.classList.toggle('unsupported', !!gazeCam.error && !gazeCam.active);
  gazeBtn.classList.toggle('tracking', gazeCam.active);
  gazeBtn.setAttribute('aria-pressed', gazeCam.active ? 'true' : 'false');
  if (gazePreview) gazePreview.classList.toggle('hidden', !gazeCam.active);
  const pip = document.getElementById('gaze-pip');
  if (pip) pip.classList.toggle('hidden', !gazeCam.active);
  updateUI();
}
if (gazeBtn) {
  gazeBtn.addEventListener('click', async () => {
    audio.unlock();
    if (gazeCam.active) gazeCam.disable();
    else { const ok = await gazeCam.enable(); if (!ok) audio.play('nope'); }
    syncGazeUI();
  });
}
function updateGaze(dt) {
  const nowMs = performance.now();
  gazeCam.update(dt, nowMs);
  const cg = gazeCam.getState();
  let src = 'none', gx = 0, gy = 0;
  if (cg.active && cg.present) {
    src = 'camera'; gx = cg.x; gy = cg.y;
    if (!gaze.camPresent) {
      gaze.camPresent = true; pet.greetCooldown = 0; pet.greetWave('camera');
      pet.squashVel -= 2.2;
      const pip = document.getElementById('gaze-pip');
      if (pip) pip.classList.add('live');
    }
  } else {
    if (gaze.camPresent) { const pip = document.getElementById('gaze-pip'); if (pip) pip.classList.remove('live'); }
    gaze.camPresent = false;
    if (elapsed - pointer.lastT < 14) { src = 'pointer'; gx = pointer.x; gy = pointer.y; }
  }
  gaze.source = src;
  gaze.active = src !== 'none';
  if (gaze.active) {
    gaze.x = gx; gaze.y = gy;
    const k = 1 - Math.exp(-11 * dt);
    gaze.sx += (gx - gaze.sx) * k;
    gaze.sy += (gy - gaze.sy) * k;
  }
  pet.gazeActive = gaze.active;
  if (gaze.active) pet.gazeTarget.set(gaze.sx * 2.4, 0.9 + gaze.sy * 2.0, 2.6);
}

/* ------------------------------------------------------------------ battle HP bars + name tags + winner call-out (v8.3) */
const battleHpEl = document.getElementById('battle-hp');
const hpMeFill = battleHpEl ? battleHpEl.querySelector('.hp-me .hp-fill') : null;
const hpFoeFill = battleHpEl ? battleHpEl.querySelector('.hp-foe .hp-fill') : null;
const hpMeFlash = battleHpEl ? battleHpEl.querySelector('.hp-me .hp-flash') : null;
const hpFoeFlash = battleHpEl ? battleHpEl.querySelector('.hp-foe .hp-flash') : null;
const hpColMe = battleHpEl ? battleHpEl.querySelector('.hp-me') : null;
const hpColFoe = battleHpEl ? battleHpEl.querySelector('.hp-foe') : null;
const hpNameMe = document.getElementById('hp-name-me');
const hpNameFoe = document.getElementById('hp-name-foe');
const battleWinnerEl = document.getElementById('battle-winner');
function friendName(genome) {
  if (!genome) return 'Buddy';
  const k = kindIndex(genome.kind);
  return (OPENING_META[k] && OPENING_META[k].name) || (KIND_UI[k] && KIND_UI[k].name) || 'Buddy';
}
let lastWinnerTxt = '';
function updateBattleHpUI() {
  if (!battle.active || !hpMeFill) return;
  const h = battle.getHp();
  hpMeFill.style.width = clamp(h.player, 0, 100).toFixed(1) + '%';
  hpFoeFill.style.width = clamp(h.opponent, 0, 100).toFixed(1) + '%';
  hpMeFlash.style.opacity = clamp(h.flashPlayer, 0, 1).toFixed(2);
  hpFoeFlash.style.opacity = clamp(h.flashOpponent, 0, 1).toFixed(2);
  // v8.3 (Mash P0 #4): name tags under/over the bars so it is obvious whose HP bar is whose
  // ("Pebble (You)" on the left · "Blocky (Foe)" on the right) and a plain winner call-out.
  if (battle.player && hpNameMe) { const t = `${friendName(battle.player.genome)} (You)`; if (hpNameMe.textContent !== t) hpNameMe.textContent = t; }
  if (battle.opponent && hpNameFoe) { const t = `${friendName(battle.opponent.genome)} (Foe)`; if (hpNameFoe.textContent !== t) hpNameFoe.textContent = t; }
  const res = battle.state === 'result' && battle.result;
  if (battleWinnerEl) {
    let txt = '';
    if (res) {
      const winF = battle.result === 'win' ? battle.player : battle.opponent;
      const loseF = battle.result === 'win' ? battle.opponent : battle.player;
      const wName = friendName(winF ? winF.genome : null);
      const sameKind = !!(winF && loseF && kindIndex(winF.genome.kind) === kindIndex(loseF.genome.kind));
      if (battle.result === 'win') txt = sameKind ? `Your ${wName} wins!` : `${wName} wins!`;
      else txt = sameKind ? `Foe ${wName} wins!` : `${wName} wins!`;
    }
    if (txt !== lastWinnerTxt) {
      lastWinnerTxt = txt;
      battleWinnerEl.textContent = txt;
    }
    battleWinnerEl.classList.toggle('show', !!txt);
    if (hpColMe && hpColFoe) {
      hpColMe.classList.toggle('win', res === 'win');
      hpColMe.classList.toggle('lose', res === 'lose');
      hpColFoe.classList.toggle('win', res === 'lose');
      hpColFoe.classList.toggle('lose', res === 'win');
    }
  }
}

/* ------------------------------------------------------------------ UI wiring */
const evolveBtn = document.getElementById('btn-evolve');
const battleBtn = document.getElementById('btn-battle');
const soundBtn = document.getElementById('btn-sound');
const ghostBtn = document.getElementById('btn-history');
const eggBtn = document.getElementById('btn-generation');
const cameraBtn = document.getElementById('btn-camera');
const micBtn = document.getElementById('btn-mic');
const kindPill = document.getElementById('kind-pill');
const kindBtns = Array.from(document.querySelectorAll('#kind-pill .kind-dot'));
const evolveSegs = Array.from(document.querySelectorAll('#btn-evolve .ring-seg'));

for (const b of [micBtn, camMicBtn]) if (b) b.addEventListener('click', toggleMic);

const ICONS = {
  soundOn: '<svg viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9.5v5h3.2L12 18.5v-13L7.2 9.5H4z"/><path d="M15.5 9a4.2 4.2 0 0 1 0 6"/><path d="M18 6.5a7.6 7.6 0 0 1 0 11"/></svg>',
  soundOff: '<svg viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9.5v5h3.2L12 18.5v-13L7.2 9.5H4z"/><path d="M16 9.5l5 5"/><path d="M21 9.5l-5 5"/></svg>',
};
const soundIco = soundBtn.querySelector('.ico') || soundBtn;
soundIco.innerHTML = ICONS.soundOn;
soundBtn.addEventListener('click', () => {
  audio.unlock();
  const on = audio.toggle();
  soundIco.innerHTML = on ? ICONS.soundOn : ICONS.soundOff;
  soundBtn.classList.toggle('off', !on);
  if (on) audio.play('pop');
});

kindBtns.forEach((b) => {
  b.addEventListener('click', () => {
    const k = parseInt(b.dataset.kind, 10) || 0;
    switchCreatureKind(k);
  });
});
function syncKindUI() {
  const cur = kindIndex(pet.genome.kind);
  kindBtns.forEach((b) => b.classList.toggle('active', parseInt(b.dataset.kind, 10) === cur));
}
/* v7.1.2 — the expression strip is gone from the clean studio UI; expressions come from living behaviour.
   (cycleExpression stays available through the debug hook.) */
function syncExprUI() {}

cameraBtn.addEventListener('click', () => {
  audio.unlock();
  if (battle.active) return;
  stopOnboarding();
  if (pet.state === 'beg') pet.stopBegging();
  cameraCapture.openOverlay();
});
evolveBtn.addEventListener('click', requestEvolve);
battleBtn.addEventListener('click', () => {
  audio.unlock();
  if (battle.active) battle.exit();
  else {
    if (pet.state === 'evolveCharge') return;
    battle.enter(pet.genome);
  }
});
ghostBtn.addEventListener('click', toggleGhost);
eggBtn.addEventListener('click', nextGeneration);
const battleHomeBtn = document.getElementById('btn-battle-home');
if (battleHomeBtn) battleHomeBtn.addEventListener('click', () => { audio.unlock(); if (battle.active) battle.exit(); });

/* ------------------------------------------------------------------ canvas interactions (poke / pet / drag objects) */
let tapDown = null;
let dragBody = null;
let petDrag = null;
let dragHoverT = 0;

/* screen point → floor position (for petting / dragging the creature along the studio floor) */
const _floorPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -0.02);
const _floorRay = new THREE.Raycaster();
const _floorNdc = new THREE.Vector2();
function floorPointAt(clientX, clientY) {
  _floorNdc.set((clientX / Math.max(1, window.innerWidth)) * 2 - 1, -((clientY / Math.max(1, window.innerHeight)) * 2 - 1));
  _floorRay.setFromCamera(_floorNdc, camera);
  const p = new THREE.Vector3();
  return _floorRay.ray.intersectPlane(_floorPlane, p) ? p : null;
}

function pickBodyAt(clientX, clientY) {
  let best = null, bestD = 0.62;
  for (const b of physics.bodies) {
    if (b.consumed || b.absorbed) continue;
    const p = new THREE.Vector3(b.pos.x, b.pos.y, b.pos.z).project(camera);
    if (p.z >= 1) continue;
    const sx = (p.x * 0.5 + 0.5) * window.innerWidth;
    const sy = (-p.y * 0.5 + 0.5) * window.innerHeight;
    const d = Math.hypot(clientX - sx, clientY - sy);
    if (d < bestD) { bestD = d; best = b; }
  }
  return best;
}
function petAt(clientX, clientY) {
  try {
    const p = new THREE.Vector3(pet.pos.x, pet.baseY + pet.hopY + pet.bodyCenterY, pet.pos.z);
    p.project(camera);
    if (p.z >= 1) return false;
    const sx = (p.x * 0.5 + 0.5) * window.innerWidth;
    const sy = (-p.y * 0.5 + 0.5) * window.innerHeight;
    const radius = Math.max(72, window.innerHeight * 0.16);
    return Math.hypot(clientX - sx, clientY - sy) < radius;
  } catch (err) { return false; }
}

canvas.addEventListener('pointerdown', (e) => {
  audio.unlock();
  if (openingActive) {
    tapDown = { x: e.clientX, y: e.clientY, t: performance.now(), moved: false };
    return;
  }
  pet.wake();
  tapDown = { x: e.clientX, y: e.clientY, t: performance.now(), moved: false };
  if (battle.active) return;
  // v7.1.2 — touching the pet: hold & stroke to pet it, drag to move, quick tap to poke
  if (petAt(e.clientX, e.clientY)) {
    const fp = floorPointAt(e.clientX, e.clientY);
    petDrag = { startX: e.clientX, startY: e.clientY, t: performance.now(), moved: false, lastT: performance.now(), vx: 0, vz: 0 };
    pet.beginDrag();
    if (fp) pet.dragTo(fp.x, fp.z);
    controls.enabled = false;
    try { canvas.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    return;
  }
  const b = pickBodyAt(e.clientX, e.clientY);
  if (b) {
    dragBody = b;
    b.sleeping = true;
    try { canvas.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
  }
}, { passive: true });

canvas.addEventListener('pointermove', (e) => {
  if (!tapDown) return;
  if (Math.abs(e.clientX - tapDown.x) + Math.abs(e.clientY - tapDown.y) > 8) tapDown.moved = true;
  if (petDrag) {
    if (Math.hypot(e.clientX - petDrag.startX, e.clientY - petDrag.startY) > 8) petDrag.moved = true;
    const fp = floorPointAt(e.clientX, e.clientY);
    if (fp) {
      const now = performance.now();
      const dt = Math.max(0.008, (now - petDrag.lastT) / 1000);
      petDrag.vx = petDrag.vx * 0.55 + ((fp.x - pet.pos.x) / dt) * 0.45;
      petDrag.vz = petDrag.vz * 0.55 + ((fp.z - pet.pos.z) / dt) * 0.45;
      petDrag.lastT = now;
      pet.dragTo(fp.x, fp.z);
    }
  }
}, { passive: true });

canvas.addEventListener('pointerup', (e) => {
  const tap = tapDown;
  tapDown = null;
  if (openingActive) {
    if (!tap) return;
    const moved = Math.hypot(e.clientX - tap.x, e.clientY - tap.y);
    if (moved > 12 || performance.now() - tap.t > 700) return;
    opening.hit(e.clientX, e.clientY, camera, window.innerWidth, window.innerHeight);
    return;
  }
  if (petDrag) {
    const pd = petDrag; petDrag = null;
    controls.enabled = true;
    const moved = Math.hypot(e.clientX - pd.startX, e.clientY - pd.startY);
    if (!pd.moved && moved <= 10 && performance.now() - pd.t < 500) {
      // quick tap → poke recoil (curious head tilt → happy hop)
      pet.endDrag(null);
      pet.poke();
      if (pet.state === 'beg') pet.stopBegging();
    } else {
      const sp = Math.hypot(pd.vx, pd.vz);
      pet.endDrag(sp > 0.8 ? { vx: pd.vx * 0.55, vz: pd.vz * 0.55 } : null);
      if (sp > 0.8) audio.play('whoosh');
    }
    return;
  }
  if (battle.active) return;
  // object drag/throw
  if (dragBody) {
    const b = dragBody; dragBody = null;
    b.sleeping = false;
    let toss = null;
    if (tap && tap.moved) {
      const v = new THREE.Vector3(((e.movementX || 0) / window.innerWidth) * 9, 0, ((e.movementY || 0) / window.innerHeight) * 6);
      if (v.lengthSq() > 0.02) toss = v;
    }
    if (toss) {
      physics.applyImpulse(b, toss.clone().multiplyScalar(Math.min(1.6, b.mass * 0.55)));
      pet.inspectBody(b);
    } else {
      // simple click-release without moving → treat as a touch poke on the object
      physics.applyImpulse(b, new THREE.Vector3((Math.random() - 0.5) * 0.4, 0.8, (Math.random() - 0.5) * 0.4));
      audio.play('boing', { pitch: 1.1 + Math.random() * 0.2 });
    }
    return;
  }
  if (!tap) return;
  const moved = Math.hypot(e.clientX - tap.x, e.clientY - tap.y);
  if (moved > 10 || performance.now() - tap.t > 450) return;
  if (petAt(e.clientX, e.clientY)) {
    pet.poke();
    if (pet.state === 'beg') pet.stopBegging();
    return;
  }
  const b = pickBodyAt(e.clientX, e.clientY);
  if (b) {
    physics.applyImpulse(b, new THREE.Vector3((Math.random() - 0.5) * 0.5, 1.0, (Math.random() - 0.5) * 0.5));
    audio.play('boing', { pitch: 1.1 + Math.random() * 0.2 });
    effects.dust(new THREE.Vector3(b.pos.x, 0.02, b.pos.z), { count: 3, colors: ['#D8CBB8', '#C6B6A0'], size: 0.22 });
    pet.lookAtPoint(b.pos.x, b.pos.y, b.pos.z);
    pet.turnToward(b.pos.x, b.pos.z);
  }
});
canvas.addEventListener('pointercancel', () => {
  tapDown = null; dragBody = null;
  if (petDrag) { petDrag = null; pet.endDrag(null); if (!openingActive) controls.enabled = true; }
});
canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); glLostCount++; }, false);
canvas.addEventListener('webglcontextrestored', () => {
  // the PMREM studio environment is a GPU render target and does not survive a WebGL context loss —
  // rebuild it first, otherwise the matte clay loses its soft ambient light after a restore
  try { setupStudio(renderer, scene); } catch (e) { console.warn('studio env rebuild failed', e); }
  const refresh = () => {
    scene.traverse((o) => {
      if (!o.material) return;
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      for (const m of mats) {
        if (!m) continue;
        if (m.map) m.map.needsUpdate = true;
        m.needsUpdate = true;
      }
    });
  };
  refresh();
  redrawAllCanvasTextures();
  setTimeout(refresh, 150);
  setTimeout(refresh, 450);
}, false);

/* drag bodies along the floor while holding */
let dragGroundT = 0;
function updateObjectDrag(dt) {
  void dt; void dragGroundT;
  // (pointermove handling simplified: dragging is disabled on touch to keep orbit smooth;
  //  objects respond to tap/toss via pointerup above)
}

/* ------------------------------------------------------------------ UI refresh */
const hintEl = document.getElementById('hint');
let lastHintText = '';
let evolvedUntil = 0;
let evolveHintTimer = 0;
function updateHint(ready) {
  if (!hintEl) return;
  let txt = '';
  const now = performance.now();
  if (!battle.active && !openingActive) {
    if (pet.state === 'evolveCharge') txt = 'Growing...';
    else if (now < evolvedUntil) txt = 'Evolved!';
    else if (ready) txt = 'Tap Evolve to grow!';
    else if ((pet.genome.stage || 0) >= 3) txt = 'All grown up! Try Battle';
    else if (!physics.bodies.some((b) => !b.consumed)) txt = 'Tap Scan to add a toy';
    else if (observedBodies().length === 0) txt = 'Your buddy is looking at the toy...';
  }
  if (txt !== lastHintText) {
    lastHintText = txt;
    hintEl.textContent = txt;
    hintEl.classList.toggle('show', !!txt);
  }
  hintEl.classList.toggle('evolved', txt === 'Evolved!');
}
function updateUI() {
  const hasAncestors = pet.ancestors.length > 0;
  ghostBtn.classList.toggle('hidden', !hasAncestors);
  ghostBtn.classList.toggle('active', showGhost);
  eggBtn.classList.toggle('hidden', !(hasAncestors || stage > 0 || physics.bodies.length > 0));
  const ready = observedBodies().length >= 1 && pet.state !== 'evolveCharge' && (pet.genome.stage || 0) < 3;
  evolveBtn.classList.toggle('ready', ready && pet.state === 'idle');
  evolveBtn.classList.toggle('dim', !ready);
  updateHint(ready);
  document.body.classList.toggle('in-battle', battle.active);
  if (ai.phase !== 'idle' && performance.now() >= badgeHoldUntil && ai.phase !== 'done' && ai.phase !== 'failed') renderAIStatus(ai);
  // v7.1.2 visual evolve gauge: 3 ring segments show the evolution stages reached (no numbers);
  // the next segment breathes with light when an observed object is ready to be absorbed
  const stageN = Math.min(3, pet.genome.stage || 0);
  evolveSegs.forEach((s, i) => {
    s.classList.toggle('on', i < stageN);
    s.classList.toggle('next', ready && i === stageN);
  });
  evolveBtn.classList.toggle('full', stageN >= 3);
  // the scan button glows softly while one or more observed objects wait on the floor
  if (cameraBtn) cameraBtn.classList.toggle('has-waiting', observedBodies().length > 0);
}

/* ------------------------------------------------------------------ resize */
function onResize() {
  const w = window.innerWidth, h = window.innerHeight;
  camera.aspect = w / h;
  camera.fov = aspectFov(w / h);
  camera.updateProjectionMatrix();
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(w, h);
  CAM_HOME = makeHomeCam();
  if (shelter) shelter.setScale(shelterScale());
  if (battle.active) {
    CAM_BATTLE = makeBattleCam();
    camera.fov = battleFov(w / h);
    camera.updateProjectionMatrix();
    controls.maxDistance = 16;
    camera.position.copy(CAM_BATTLE.pos);
    controls.target.copy(CAM_BATTLE.target);
    controls.update();
    panTarget.cur.copy(controls.target); panTarget.prev.copy(controls.target);
  } else if (openingActive) {
    opening.setLayout(w / h);
    CAM_OPENING = makeOpeningCam();
    camAnim = null;
    camera.position.copy(CAM_OPENING.pos);
    controls.target.copy(CAM_OPENING.target);
    controls.update();
    panTarget.cur.copy(controls.target); panTarget.prev.copy(controls.target);
  } else if (!battle.active) animateCamera(CAM_HOME.pos, CAM_HOME.target, 0.35);
}
window.addEventListener('resize', onResize);

/* ================================================================== persistence (v7)
   localStorage: genome (kind/colour/stage/features), ancestors, objects (packed canonical views),
   pet pose/brain, lastSeenAt. On reopen the elapsed time is applied as a light offline drift. */
const SAVE_KEY = 'namelessPetV7';
let saveTimer = 0;
let lastSavedAt = 0;
let lastSig = '';
let saveCount = 0;

function serializeGenome(g) {
  if (!g) return null;
  return {
    v: 7, kind: g.kind, seed: g.seed, color: g.color, stage: g.stage,
    features: (g.features || []).map((f) => ({ ...f })), trait: g.trait, stats: { ...g.stats },
    summary: g.summary, fingerprint: g.fingerprint,
  };
}
function saveState() {
  if (openingActive) return; // v7.1: no save until the first creature is chosen
  try {
    const specs = physics.bodies.map((b) => ({
      id: b.spec.id, source: b.spec.source || 'scan', method: b.spec.method || null,
      label: b.spec.analysis?.aiLabel || null,
      fingerprint: b.spec.fingerprint,
      pos: [b.pos.x, b.pos.y, b.pos.z], quat: [b.quat.x, b.quat.y, b.quat.z, b.quat.w], yaw: b.yaw,
      observed: !!b.observed, absorbed: !!b.absorbed, consumed: !!b.consumed, scale: b.scaleT,
      viewsPacked: b.spec.analysis?.viewsPacked || null,
      // v9.0: a clay-library item is rebuilt from propId + the two clay colours + scale (no voxel rasters)
      clay: b.spec.analysis?.clay || (b.spec.analysis?.propId ? {
        propId: b.spec.analysis.propId, primaryColor: b.spec.analysis.primaryColor,
        accentColor: b.spec.analysis.accentColor, scale: b.spec.analysis.clayScale ?? 1,
      } : null),
      analysis: {
        fingerprint: b.spec.analysis?.fingerprint, colors: b.spec.analysis?.colors,
        aiLabel: b.spec.analysis?.aiLabel || null, _template: b.spec.analysis?._template || null,
        method: b.spec.analysis?.method, methodLabel: b.spec.analysis?.methodLabel,
        viewsUsed: b.spec.analysis?.viewsUsed, nViews: b.spec.analysis?.nViews,
        honest: b.spec.analysis?.honest, voxelCount: b.spec.analysis?.voxelCount,
        aiCutout: b.spec.analysis?.aiCutout, cutoutMode: b.spec.analysis?.cutoutMode,
        size: b.spec.analysis?.size, mass: b.spec.analysis?.mass, elasticity: b.spec.analysis?.elasticity,
        roundness: b.spec.analysis?.roundness, aspect: b.spec.analysis?.aspect,
        softness: b.spec.analysis?.softness, brightness: b.spec.analysis?.brightness,
        saturation: b.spec.analysis?.saturation, foodLike: b.spec.analysis?.foodLike,
        shape: b.spec.analysis?.shape, material: b.spec.analysis?.material || null,
        depthPreset: b.spec.analysis?.depthPreset || null, depthRatio: b.spec.analysis?.depthRatio ?? null,
        propId: b.spec.analysis?.propId || null, primaryColor: b.spec.analysis?.primaryColor || null,
        accentColor: b.spec.analysis?.accentColor || null, clayScale: b.spec.analysis?.clayScale ?? null,
      },
    }));
    const data = {
      version: 7, v: '9.1', chosen, lastSeenAt: Date.now(), generation, stage,
      pet: { pos: { x: pet.pos.x, z: pet.pos.z }, yaw: pet.yaw, brain: pet.brain.getState() },
      genome: serializeGenome(pet.genome),
      ancestors: pet.ancestors.map(serializeGenome),
      specs, showGhost,
      // v9.1: observation count + recent history survive a reload like the rest of the state
      obs: { total: observedTotal, log: observationLog.slice(-12) },
    };
    localStorage.setItem(SAVE_KEY, JSON.stringify(data));
    lastSavedAt = performance.now();
    saveCount += 1;
  } catch (e) { /* quota or privacy mode — ignore */ }
}
function saveSoon() {
  if (openingActive) return;
  if (saveTimer) return;
  saveTimer = setTimeout(() => { saveTimer = 0; saveState(); }, 400);
}
function saveSig() {
  const b = physics.bodies.map((x) => `${x.pos.x.toFixed(1)},${x.pos.z.toFixed(1)},${x.observed ? 1 : 0},${x.absorbed ? 1 : 0}`);
  return `${b.join('|')}#${pet.state}#${pet.genome.stage}#${pet.genome.kind}#${generation}#${showGhost ? 1 : 0}`;
}
function saveOnExit() { if (openingActive) return; if (window.__skipUnloadSave) return; saveState(); }
window.addEventListener('pagehide', saveOnExit);
window.addEventListener('beforeunload', saveOnExit);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') saveOnExit(); });

async function restoreSaved() {
  let data = null;
  try {
    const raw = localStorage.getItem(SAVE_KEY);
    if (!raw) return false;
    data = JSON.parse(raw);
  } catch (e) { return false; }
  if (!data || data.version !== 7 || !data.genome) return false;
  if (data.chosen === false) return false; // first-visit opening was not finished → show it again

  generation = data.generation || 1;
  stage = data.stage || 0;
  showGhost = !!data.showGhost;
  if (data.obs) {
    observedTotal = Number(data.obs.total) || 0;
    observationLog.length = 0;
    for (const o of (data.obs.log || []).slice(-12)) observationLog.push(o);
  }

  // objects: rebuild each visual hull from its packed canonical views, or each clay item from its clay payload
  for (const s of data.specs || []) {
    let spec = null;
    if (s.clay && s.clay.propId) {
      // v9.0 clay library item — exact same prop / colours / scale after reload
      try {
        spec = makeClaySpec(s.clay, { id: s.id, source: s.source || 'clay', label: s.analysis?.aiLabel || null });
      } catch (e) { spec = null; }
    } else if (s.viewsPacked && s.viewsPacked.length) {
      try {
        spec = await restoreSpecFromPacked(s.viewsPacked, {
          id: s.id, source: s.source, label: s.analysis?.aiLabel || null, template: s.analysis?._template || null,
          aiCutout: s.analysis?.aiCutout, cutoutMode: s.analysis?.cutoutMode,
          fingerprint: s.analysis?.fingerprint,
          // v8.8: rebuild the single-photo puff with the saved Flat / Normal / Plump choice (default Normal)
          depthPreset: s.analysis?.depthPreset || null,
        });
      } catch (e) { spec = null; }
      if (spec) {
        // restore saved analysis scalars — but keep the method / view / voxel numbers from THIS rebuild, because a
        // broken or dropped packed view can rebuild as a smaller hull than the saved label claims (v8.8 Andrew:
        // "3축 불일치 null" guard).
        const rebuilt = {
          method: spec.analysis.method, methodLabel: spec.analysis.methodLabel, viewsUsed: spec.analysis.viewsUsed,
          nViews: spec.analysis.nViews, voxelCount: spec.analysis.voxelCount, honest: spec.analysis.honest,
          shape: spec.analysis.shape, size: spec.analysis.size, depthPreset: spec.analysis.depthPreset,
          depthRatio: spec.analysis.depthRatio,
        };
        Object.assign(spec.analysis, s.analysis || {}, rebuilt, { viewsPacked: s.viewsPacked });
        if (s.analysis && s.analysis.material && spec._result && spec._result.material) {
          spec._result.material = { ...spec._result.material, ...s.analysis.material };
        }
      }
    }
    if (!spec) continue;
    let group = null;
    try { group = spec.build(); } catch (e) { continue; }
    const pos = new THREE.Vector3(...(s.pos || [0, 0.35, 0]));
    group.position.copy(pos);
    roomGroup.add(group);
    const body = physics.add(spec, group, pos, new THREE.Vector3());
    body.yaw = s.yaw ?? 0;
    if (Array.isArray(s.quat) && s.quat.length === 4) body.quat.set(s.quat[0], s.quat[1], s.quat[2], s.quat[3]);
    body.observed = !!s.observed;
    body.absorbed = !!s.absorbed;
    body.sleeping = true; body.onGround = true;
    body.scaleT = s.scale ?? 1;
    group.scale.setScalar(1);
    if (s.consumed) { body.consumed = true; group.visible = false; }
  }

  pet.buildGenome(data.genome, data.genome.seed || 1);
  pet.ancestors = (data.ancestors || []).filter(Boolean);
  rebuildShelter(pet.genome.kind);
  if (data.pet) {
    pet.pos.x = data.pet.pos?.x ?? pet.home.x;
    pet.pos.z = data.pet.pos?.z ?? pet.home.z;
    pet.yaw = data.pet.yaw ?? 0.12;
    pet.targetYaw = pet.yaw;
    if (data.pet.brain && pet.brain) {
      const b = data.pet.brain;
      pet.brain.mood = clamp(Number(b.mood) || 0.15, -1, 1);
      pet.brain.energy = clamp(Number(b.energy) || 0.8, 0, 1);
      pet.brain.curiosity = clamp(Number(b.curiosity) || 0.5, 0, 1);
      pet.brain.boredom = clamp(Number(b.boredom) || 0.1, 0, 1);
    }
  }
  const lastSeenAt = data.lastSeenAt || Date.now();
  const elapsedSec = Math.max(0, (Date.now() - lastSeenAt) / 1000);
  offlineReport = { elapsed: +elapsedSec.toFixed(1), applied: elapsedSec >= 15 };
  if (elapsedSec > 600 && pet.brain) { pet.brain.energy = 1; pet.brain.boredom = 0.3; }
  syncKindUI();
  refreshGhosts();
  updateUI();
  return true;
}

/* ------------------------------------------------------------------ main loop */
let last = performance.now();
let fpsAvg = 60;
let petPaused = false; // debug/test hook: lets verification pose exact hop / touch frames
let battlePaused = false; // debug/test hook: deterministic battle frame stepping
let greeted = false;

function frame(now) {
  requestAnimationFrame(frame);
  const dt = Math.min(0.05, Math.max(0.001, (now - last) / 1000));
  last = now;
  elapsed += dt;
  fpsAvg = fpsAvg * 0.95 + (1 / dt) * 0.05;

  updateCameraAnim(dt);
  updateFocusPan(dt);
  effects.update(dt);

  if (openingActive) {
    // v7.1 wordless first-visit opening: three clay creatures breathing side by side
    opening.update(dt, camera);
  } else if (battle.active) {
    if (!battlePaused) battle.update(dt);
    updateBattleHpUI();
  } else {
    physics.update(dt);
    updateAbsorbFx(dt);
    updateBegging(dt);
    for (const b of physics.bodies) {
      if (b.scaleT < 1) {
        b.scaleT = Math.min(1, b.scaleT + dt / 0.22);
        b.group.scale.setScalar(Math.max(0.01, easeOutBack(b.scaleT)));
        if (b.scaleT >= 1) b.group.scale.setScalar(1);
      }
    }
    if (shelter) shelter.update(dt);
    updateGaze(dt);
    const hadOnboard = !!pet.onboarding;
    if (!petPaused) pet.update(dt, camera.position);
    if (hadOnboard && !pet.onboarding && cameraBtn) cameraBtn.classList.remove('onboard');
    if (!greeted && elapsed > 0.9) {
      greeted = true;
      pet.squashVel -= 0.9;
      effects.burst(new THREE.Vector3(pet.pos.x, 0.6, pet.pos.z), { count: 6, colors: ['#EFE6D6', '#fff'], speed: 0.7, up: 1.0, size: 0.3, life: 0.8 });
      if (offlineReport && offlineReport.applied) { pet.greetCooldown = 0; pet.greetWave('return'); }
      else pet.greetWave('welcome');
    }
    for (const g of ancestorGhosts) {
      g.holder.position.y = Math.sin(elapsed * 1.4 + g.phase) * 0.02;
      g.holder.rotation.y += dt * 0.1;
    }
    if (now - lastSavedAt > 1800) {
      const sig = saveSig();
      if (sig !== lastSig) { lastSig = sig; saveState(); }
    }
    syncExprUI();
  }

  controls.update();
  symbols.update(dt);
  texGuardT += dt;
  if (texGuardT > 2.5) { texGuardT = 0; redrawAllCanvasTextures(); }

  if (shakeAmt > 0.0006) {
    const tt = now * 0.001;
    const sx = (Math.sin(tt * 93.1) + Math.sin(tt * 57.7)) * 0.5 * shakeAmt;
    const sy = (Math.sin(tt * 81.3 + 1.7) + Math.sin(tt * 43.9)) * 0.5 * shakeAmt;
    const sz = Math.sin(tt * 67.1 + 0.6) * 0.4 * shakeAmt;
    camera.position.x += sx; camera.position.y += sy; camera.position.z += sz;
    renderer.render(scene, camera);
    camera.position.x -= sx; camera.position.y -= sy; camera.position.z -= sz;
    shakeAmt *= Math.exp(-7.5 * dt);
  } else {
    renderer.render(scene, camera);
  }
  if (!loaderHidden) hideGlbLoader(); // v8: first frame is on screen → fade the bead loader out
}

/* ------------------------------------------------------------------ debug / test hook */
window.__namelessPet = {
  getState() {
    const bodies = physics.bodies;
    const c = pet.creature;
    return {
      version: 7,
      versionTag: '9.1',
      glb: {
        models: Object.keys(GLB_KINDS).map((k) => {
          const e = glbEntry(Number(k)) || {};
          return { kind: Number(k), id: GLB_KINDS[k].id, status: e.status || 'idle', tris: e.tris || 0, loadMs: e.loadMs ?? null, bytes: e.bytes ?? null, error: e.error || null };
        }),
        creatureMode: c ? (c.glbMode ? 'glb' : 'procedural') : null,
        creatureTris: c && c.glbMode ? c.glbTris : null,
        creatureScale: c && c.glbMode ? +c.glbScale.toFixed(3) : null,
        creatureDims: c && c.glbMode ? c.glbDims : null,
        anchoring: 'raycast',
      },
      opening: openingActive ? {
        active: true, kinds: OPENING_KINDS, picked: opening.picked,
        preview: opening.previewIndex(), previewKind: opening.previewKind(),
        cardShown: !!(openingUI.card && openingUI.card.classList.contains('show')),
        cardName: openingUI.name ? openingUI.name.textContent : '',
        cardTrait: openingUI.trait ? openingUI.trait.textContent : '',
        title: openingUI.title ? openingUI.title.textContent : '',
        hint: openingUI.hint ? openingUI.hint.textContent : '',
        screen: opening.screenPositions(camera, window.innerWidth, window.innerHeight).map((p) => ({ kind: p.kind, x: Math.round(p.x), y: Math.round(p.y) })),
      } : { active: false },
      chosen,
      petState: pet.state,
      expr: pet.exprName,
      exprOverride: pet.exprOverride ? { name: pet.exprOverride.name, t: +pet.exprOverride.t.toFixed(2) } : null,
      motion: {
        hopT: +pet.hopT.toFixed(3), hopY: +pet.hopY.toFixed(3), hopDur: +pet.hopDur.toFixed(2), hopHeight: +pet.hopHeight.toFixed(3),
        anticT: +pet.anticT.toFixed(3), airStretch: +pet.airStretch.toFixed(3), squash: +pet.squash.toFixed(3),
        tilt: +pet.tilt.toFixed(3), anticLean: +(pet._anticLean || 0).toFixed(3), hopQueued: pet.hopQueued,
      },
      touch: { dragging: !!pet._dragging, strokes: pet._strokes || 0, fling: !!pet._fling, pokes: (pet.pokeTimes || []).length },
      ui: {
        hint: hintEl ? hintEl.textContent : '',
        hintShown: !!(hintEl && hintEl.classList.contains('show')),
        dockLabels: Array.from(document.querySelectorAll('.dock-lbl')).map((e) => e.textContent),
        evolveSegs: Array.from(document.querySelectorAll('#btn-evolve .ring-seg')).map((s) => (s.classList.contains('on') ? 2 : s.classList.contains('next') ? 1 : 0)),
        evolveReady: evolveBtn.classList.contains('ready'),
        aiBadgeHidden: aiBadge ? aiBadge.classList.contains('hidden') : true,
        aiBadgeAria: aiBadge ? (aiBadge.getAttribute('aria-label') || '') : '',
        battleLabels: {
          me: hpNameMe ? hpNameMe.textContent : '',
          foe: hpNameFoe ? hpNameFoe.textContent : '',
          winner: battleWinnerEl ? battleWinnerEl.textContent : '',
          winnerShown: !!(battleWinnerEl && battleWinnerEl.classList.contains('show')),
        },
      },
      stage, generation,
      observedTotal, observationLog: observationLog.slice(-6),
      saveCount,
      kind: kindIndex(pet.genome.kind),
      kindId: CLAY_KINDS[kindIndex(pet.genome.kind)].id,
      genomeSummary: pet.genome.summary,
      genomeColor: pet.genome.color,
      genomeStage: pet.genome.stage,
      features: (pet.genome.features || []).map((f) => ({
        slot: f.slot, color: f.color, label: f.label,
        propId: f.propId || null, primaryColor: f.primaryColor || null, accentColor: f.accentColor || null, clayScale: f.clayScale ?? null,
      })),
      bodyColor: c && c.bodyMat ? '#' + c.bodyMat.color.getHexString() : null,
      objectCount: bodies.length,
      observedCount: observedBodies().length,
      objects: bodies.map((b) => ({
        id: b.spec.id, source: b.spec.source, method: b.spec.method, methodLabel: b.spec.methodLabel,
        label: b.spec.analysis?.aiLabel || null, nViews: b.spec.analysis?.nViews,
        observed: !!b.observed, absorbed: !!b.absorbed, consumed: !!b.consumed,
        x: +b.pos.x.toFixed(2), z: +b.pos.z.toFixed(2),
        viewsUsed: b.spec.analysis?.viewsUsed || null, honest: b.spec.analysis?.honest || null,
        depthPreset: b.spec.analysis?.depthPreset || null, depthRatio: b.spec.analysis?.depthRatio ?? null,
        voxelCount: b.spec.analysis?.voxelCount ?? null,
        propId: b.spec.analysis?.propId || null, primaryColor: b.spec.analysis?.primaryColor || null,
        accentColor: b.spec.analysis?.accentColor || null, clayScale: b.spec.analysis?.clayScale ?? null,
        clayTris: b.spec._result && b.spec._result.tris ? b.spec._result.tris : null,
        size: b.spec._result && b.spec._result.size ? { x: +b.spec._result.size.x.toFixed(3), y: +b.spec._result.size.y.toFixed(3), z: +b.spec._result.size.z.toFixed(3) } : null,
        material: b.group && b.group.userData && b.group.userData.material ? {
          roughness: +b.group.userData.material.roughness.toFixed(2),
          metalness: +b.group.userData.material.metalness.toFixed(2),
          envIntensity: +b.group.userData.material.envMapIntensity.toFixed(2),
          bump: !!b.group.userData.material.bumpMap,
          bumpScale: +b.group.userData.material.bumpScale.toFixed(3),
        } : null,
      })),
      shelter: shelter ? {
        type: shelter.type, x: +shelter.group.position.x.toFixed(2), z: +shelter.group.position.z.toFixed(2),
        scale: +shelter.group.scale.x.toFixed(2), baseScale: shelter.baseScale,
        width: +(shelter.width * (shelter.baseScale ?? 1)).toFixed(2), depth: +(shelter.depth * (shelter.baseScale ?? 1)).toFixed(2), height: +(shelter.height * (shelter.baseScale ?? 1)).toFixed(2),
        rest: shelter.rest,
        sleepSpot: (() => { const sp = pet._shelterSpot ? pet._shelterSpot(shelter) : null; return sp ? { x: +sp.x.toFixed(2), z: +sp.z.toFixed(2), lift: +sp.lift.toFixed(2), yaw: +sp.yaw.toFixed(2) } : null; })(),
      } : null,
      morphology: c ? {
        bodyCenterY: +c.bodyCenterY.toFixed(3), height: +c.height.toFixed(3),
        bodyBox: c.bodyMesh && c.bodyMesh.geometry && c.bodyMesh.geometry.boundingBox ? {
          w: +(c.bodyMesh.geometry.boundingBox.max.x - c.bodyMesh.geometry.boundingBox.min.x).toFixed(3),
          h: +(c.bodyMesh.geometry.boundingBox.max.y - c.bodyMesh.geometry.boundingBox.min.y).toFixed(3),
          d: +(c.bodyMesh.geometry.boundingBox.max.z - c.bodyMesh.geometry.boundingBox.min.z).toFixed(3),
        } : null,
        limbcCount: c.limbs ? c.limbs.length : 0,
        glbMode: !!c.glbMode,
        // floor contact measured in the creature's own frame (world box is skewed by breathing squash)
        bodyMinY: c.glbMode ? c.floorOffset : (c && c.bodyMeshes && c.bodyMeshes[0] ? +new THREE.Box3().setFromObject(c.group).min.y.toFixed(4) : null),
        limbRoles: c.limbs ? c.limbs.map((l) => l.role) : [],
        features: c.features ? c.features.length : 0,
        clayFeatures: c.features ? c.features.filter((f) => f.isClay).map((f) => ({
          slot: f.slot, propId: f.propId || null, label: f.label,
          primaryColor: f.primaryColor || null, accentColor: f.accentColor || null,
          appliedScale: f.appliedScale ?? null, meshes: f.clayMeshes ?? null,
          settling: !!f.arrive, settleT: f.arrive ? +f.arrive.t.toFixed(2) : null,
          settleScale: f.settle ? +f.settle.scale.x.toFixed(3) : null,
          holderPos: [+f.basePos.x.toFixed(3), +f.basePos.y.toFixed(3), +f.basePos.z.toFixed(3)],
          // v9.1 real-surface seating metrics (gap in world units; target = −0.015 clay sink)
          seated: !!f.seated, seatGap: f.seatGap ?? null, seatGapMin: f.seatGapMin ?? null,
          seatGapBefore: f.seatGapBefore ?? null, seatClamped: !!f.seatClamped,
          seatHits: f.seatHits ?? null, seatShift: f.seatShift !== undefined ? +f.seatShift.toFixed(4) : null,
          seatGuardLift: f.seatGuardLift ?? null, seatEmbed: f.seatEmbed ?? null, seatNormal: f.seatNormal || null,
        })) : [],
        featureSway: c.features ? c.features.map((f) => ({
          slot: f.slot, x: +(f.swayX || 0).toFixed(3), z: +(f.swayZ || 0).toFixed(3),
          springX: +(f.spr ? f.spr.ax : 0).toFixed(3), springZ: +(f.spr ? f.spr.az : 0).toFixed(3),
          delay: f.spr ? f.spr.delay : 0,
        })) : [],
        limbPivots: c.limbs ? c.limbs.map((l) => ({ role: l.role, y: +l.basePos.y.toFixed(3) })) : [],
        faceDraws: c.face.drawCount,
        faceExpr: c.face.expr,
        faceRig: c.faceRig ? c.faceRig.getMetrics() : null,
        flatShading: c.bodyMat.flatShading,
        roughness: c.bodyMat.roughness,
        hasOutline: false,
      } : null,
      bg: BG_COLOR,
      paletteApplied: c && c.bodyMat ? !c.bodyMat.gradientMap : null,
      face: c && c.face && c.face.p ? { ...c.face.p, draws: c.face.drawCount } : null,
      battle: battle.getSummary(),
      camera: cameraCapture.getDebug(),
      // v9.0 clay library: current picker state + fused clay props on the pet + clay items in the room
      clay: {
        flow: cameraCapture.getDebug().clay ? cameraCapture.getDebug().clay.flow : null,
        picker: cameraCapture.getDebug().clay,
        attached: c && c.features ? c.features.filter((f) => f.isClay).map((f) => ({
          slot: f.slot, propId: f.propId, primaryColor: f.primaryColor, accentColor: f.accentColor,
          appliedScale: f.appliedScale ?? null, settling: !!f.arrive, settleScale: f.settle ? +f.settle.scale.x.toFixed(3) : null,
        })) : [],
        items: bodies.filter((b) => b.spec.analysis && b.spec.analysis.propId).map((b) => ({
          id: b.spec.id, propId: b.spec.analysis.propId, primaryColor: b.spec.analysis.primaryColor,
          accentColor: b.spec.analysis.accentColor, scale: b.spec.analysis.clayScale ?? 1,
          tris: b.spec._result && b.spec._result.tris ? b.spec._result.tris : null,
          size: b.spec._result && b.spec._result.size ? { x: +b.spec._result.size.x.toFixed(3), y: +b.spec._result.size.y.toFixed(3), z: +b.spec._result.size.z.toFixed(3) } : null,
          observed: !!b.observed, absorbed: !!b.absorbed, consumed: !!b.consumed,
          pos: [b.pos.x, b.pos.y, b.pos.z].map((v) => +v.toFixed(3)),
        })),
      },
      lastScan: lastScan ? { method: lastScan.method, methodLabel: lastScan.methodLabel, nViews: lastScan.nViews, viewsUsed: lastScan.viewsUsed, honest: lastScan.honest } : null,
      ai: aiDebug(),
      voice: voice.getDebug(),
      lastVoice: lastVoiceResult,
      gaze: { active: gaze.active, source: gaze.source, cam: gazeCam.getState() },
      hp: battle.active ? battle.getHp() : null,
      ancestors: pet.ancestors.length,
      ghostVisible: ghostGroup.visible,
      brain: pet.brain ? pet.brain.getState() : null,
      trait: pet.trait ? { id: pet.trait.id } : null,
      fps: +fpsAvg.toFixed(1),
      glLost: glLostCount,
      cam: camera.position.toArray().map((v) => +v.toFixed(2)),
      petPos: { x: +pet.pos.x.toFixed(2), z: +pet.pos.z.toFixed(2) },
      savedAt: lastSavedAt ? 1 : 0,
    };
  },
  _pet: pet, _physics: physics, _battle: battle, _scene: scene, _floor: floor, _sun: sun, _shelter: () => shelter,
  _opening: opening, _openingActive: () => openingActive, _pickOpening: (i) => opening._pickIndex(i),
  _selectOpening: (i) => opening.select(i), _confirmPick: () => opening.confirm(), _cancelPick: () => opening.cancel(),
  _pausePet: (v) => { petPaused = !!v; },
  _pauseBattle: (v) => { battlePaused = !!v; },
  _stepBattle: (n = 1, h = 1 / 60) => { for (let i = 0; i < n; i++) battle.update(h); return battle.getSummary(); },
  _camera: camera, _controls: controls, _renderer: renderer, _cameraCapture: cameraCapture, _voice: voice,
  _gazeCam: gazeCam, _gaze: gaze, _symbols: symbols, _effects: effects, _ai: ai,
  _save: saveState, _switchKind: switchCreatureKind, _evolve: requestEvolve,
  _baseGenome: baseGenome, _deriveGenome: deriveGenome, _roundTrip: () => { saveState(); return localStorage.getItem(SAVE_KEY); },
  _reconstruct: reconstructFromViews, _viewFromAnalysis: viewFromAnalysis, _makeSpecFromViews: makeSpecFromViews,
  _makeDemoSpec: makeDemoSpec, _DEMO_PRESETS: DEMO_PRESETS,
  _spawnDemo: (preset = 'mug', nViews = 3) => {
    const spec = makeDemoSpec(preset, nViews);
    if (!spec) return null;
    const body = spawnObject(spec, spec.build());
    lastScan = spec.analysis;
    showScanBadge(spec);
    return body.spec.analysis;
  },
  _spawnSpec: (spec) => spawnObject(spec, spec.build()),
  // v9.0 clay library debug hooks (verification + screenshots)
  _makeClaySpec: makeClaySpec,
  _spawnClay: (clay) => {
    const spec = makeClaySpec(clay || {});
    const body = spawnObject(spec, spec.build());
    lastScan = spec.analysis;
    showScanBadge(spec);
    return body;
  },
  _clayEvolveWith: (body) => clayEvolveWith(body),
  _absorbIntoPet: (body, opts) => absorbIntoPet(body, opts),
  _setCam(pos, tgt, lock = true) {
    camera.position.set(pos[0], pos[1], pos[2]);
    controls.target.set(tgt[0], tgt[1], tgt[2]);
    controls.update();
    panTarget.cur.copy(controls.target);
    panTarget.prev.copy(controls.target);
    camAnim = null;
    focusLock = !!lock;
  },
  _isGlLost: () => renderer.getContext().isContextLost(),
  _setExpr: (name, hold = 2.4) => pet.setExpression(name, hold),
  _goRest: () => { begArmed = false; begCooldown = 30; return pet.goRest(); },
  _showBadge: showBadge,
  _glbProbe: (kind, dir) => probeGlbPoint(kind, dir),
};

/* ------------------------------------------------------------------ boot */
let loaderHidden = false;
function hideGlbLoader() {
  if (loaderHidden) return;
  loaderHidden = true;
  const el = document.getElementById('glb-loader');
  if (!el) return;
  el.classList.add('out');
  setTimeout(() => el.classList.add('hidden'), 460);
}
(async function boot() {
  updateMicUI();
  syncKindUI();
  // v8: the three `.glb` clay models are fetched first (≈2.3 MB total) behind a wordless bead pulse so the
  // opening never flashes a procedural stand-in. A timeout / failed fetch falls back to the clay bodies.
  try { await preloadGlbModels(7000); } catch (e) { console.warn('[glb] preload failed', e); }
  let restored = false;
  try { restored = await restoreSaved(); } catch (e) { console.warn('restore failed', e); }
  if (!restored) {
    offlineReport = null;
    pet.buildGenome(baseGenome(initialSeed, bootKind), 1);
    rebuildShelter(pet.genome.kind);
    openOpening();
  } else {
    chosen = true;
  }
  lastSig = saveSig();
  syncKindUI();
  updateUI();
  if (!openingActive && physics.bodies.length === 0) startOnboarding();
  requestAnimationFrame(frame);
  if (!openingActive) saveSoon();
})();
