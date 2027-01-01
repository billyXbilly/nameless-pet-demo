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
import { CLAY_KINDS, KIND_COUNT, kindIndex } from './bodies.js';
import { makeSpecFromViews, makeSpecFromResult, makeDemoSpec, restoreSpecFromPacked, DEMO_PRESETS } from './objects.js';
import { CameraCapture } from './camera.js';
import { GazeCamera } from './gaze.js';
import { VoiceController } from './voice.js';
import { Symbols } from './symbols.js';
import { subscribeAI, ai, aiDebug } from './cutout.js';
import { setupStudio, BG_COLOR } from './clay.js';
import { reconstructFromViews, viewFromAnalysis } from './multiview3d.js';
import { supportY } from './grounding.js';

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
function makeBattleCam() {
  const aspect = window.innerWidth / Math.max(1, window.innerHeight);
  const fov = aspectFov(aspect);
  const dist = Math.max(6.7, 5.9 / (2 * Math.tan(fov * Math.PI / 360) * aspect));
  return {pos:new THREE.Vector3(0, 0.48+dist*0.42, dist*0.91),target:new THREE.Vector3(0,0.48,0)};
}
function aspectFov(aspect) { return aspect < 0.8 ? 44 : 36; }
function makeHomeCam() {
  const aspect = window.innerWidth / Math.max(1, window.innerHeight);
  // portrait phones: pull back & widen so the creature AND its whole shelter stay in frame side by side
  if (aspect < 0.8) return { pos: new THREE.Vector3(0.36, 2.35, 9.5), target: new THREE.Vector3(0.36, 0.34, 0.02) };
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
controls.maxDistance = 24;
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
const hemi = new THREE.HemisphereLight('#FFFDF8', '#D9CBB8', 0.30);
scene.add(hemi);
const sun = new THREE.DirectionalLight('#FFF9EE', 0.84);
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
const fill = new THREE.DirectionalLight('#FFFFFF', 0.12);
fill.position.set(4.6, 2.6, -2.8);
scene.add(fill);
const backRim = new THREE.DirectionalLight('#FFEEDC', 0.10);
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

/* ------------------------------------------------------------------ shelter (matched to the clay kind) */
function shelterSpot() {
  const aspect = window.innerWidth / Math.max(1, window.innerHeight);
  // portrait phones: tuck the shelter a bit closer so creature + whole shelter fit inside the slim view
  if (aspect < 0.8) return { x: 0.94, z: -0.20, rotY: -0.18 };
  return { x: 1.22, z: 0.0, rotY: -0.24 };
}
let shelter = null;
function rebuildShelter(kind, opts = {}) {
  if (shelter) shelter.dispose();
  shelter = buildShelter(kind);
  const spot = shelterSpot();
  shelter.group.position.set(spot.x, 0, spot.z);
  shelter.group.rotation.y = spot.rotY;
  roomGroup.add(shelter.group);
  if (opts.pop) {
    shelter.popIn = true;
    shelter.group.scale.setScalar(0.86);
  }
  return shelter;
}

/* ------------------------------------------------------------------ pet */
const pet = new Pet({
  scene, effects, audio, physics, symbols,
  hooks: {
    getShelter: () => shelter,
    onObserved: () => { updateUI(); saveSoon(); },
    onEvolved: () => {
      refreshGhosts();
      stage = pet.genome.stage || 0;
      updateUI();
      saveSoon();
    },
  },
});
pet.getCameraPos = () => camera.position.clone();

const initialSeed = (Date.now() % 100000) + 3;
let bootKind = 0; // 파란 넙적이 (default #1 per user)
pet.buildGenome(baseGenome(initialSeed, bootKind), 1);
rebuildShelter(pet.genome.kind);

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
      battleBtn.setAttribute('aria-label','배틀 나가기');
      const cam = makeBattleCam();
      animateCamera(cam.pos, cam.target, 0.9);
      updateUI();
    },
    onExit: () => {
      roomGroup.visible = true;
      pet.root.visible = true;
      pet.shadow.visible = true;
      ghostGroup.visible = showGhost;
      document.body.classList.remove('in-battle');
      battleBtn.classList.remove('active');
      battleBtn.setAttribute('aria-label','1대1 스모 배틀');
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
  if (battle.active || camAnim || focusLock) return;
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
  const sRad = shelter ? Math.max(shelter.width, shelter.depth) * 0.5 + 0.15 : 1.0;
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
function startAbsorbFx(targets) {
  absorbFx = {
    t: 0, dur: 1.15,
    items: targets.map((b, i) => {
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
    for (const it of absorbFx.items) { it.b.consumed = true; it.b.group.visible = false; }
    absorbFx = null;
    saveSoon();
  }
}

function requestEvolve() {
  audio.unlock();
  if (battle.active) return;
  if (pet.state === 'evolveCharge') return;
  const obs = observedBodies();
  if (obs.length < 1) {
    // no absorbed object yet → confused little head tilt
    audio.play('curious');
    pet.setExpression('curious', 1.4);
    return;
  }
  const chosen = obs[0];
  const specs = [chosen.spec];
  const nextGenome = deriveGenome(pet.genome, specs, { seed: pet.genome.seed, kind: pet.genome.kind });
  if (nextGenome.stage === (pet.genome.stage || 0)) {
    // already fully embedded (3 features) → just happy
    pet.setExpression('happy', 1.6);
    return;
  }
  startAbsorbFx([chosen]);
  pet.startEvolve(nextGenome);
  stage = nextGenome.stage;
  updateUI();
  saveSoon();
}

function nextGeneration() {
  audio.unlock();
  if (battle.active || pet.state === 'evolveCharge') return;
  physics.clear();
  absorbFx = null;
  generation += 1;
  const newKind = (kindIndex(pet.genome.kind) + 1) % KIND_COUNT;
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
  onCapture: (views, opts = {}) => {
    audio.unlock();
    stopOnboarding();
    if (opts.demo) {
      const spec = makeDemoSpec(opts.demo, opts.nViews || 3);
      if (spec) { spawnObject(spec, spec.build()); lastScan = spec.analysis; showScanBadge(spec); }
      return;
    }
    let spec = null;
    try { spec = makeSpecFromViews(views, { aiCutout: opts.aiCutout, cutoutMode: opts.cutoutMode, label: opts.label }); } catch (e) { console.warn('reconstruct failed', e); }
    if (spec) {
      spawnObject(spec, spec.build());
      lastScan = spec.analysis;
      showScanBadge(spec);
    }
  },
  onOpenChange: () => { updateUI(); },
});

function showScanBadge(spec) {
  const an = spec.analysis || {};
  const n = an.nViews || 1;
  const methodTxt = n >= 3 ? '3뷰 3D 복원' : n === 2 ? '2뷰 3D 복원' : '1뷰 대칭 추정';
  if (spec.source === 'demo') {showBadge('✓ 예시 '+methodTxt+' · '+(an.aiLabel||'사물'), 'ok');return;}
  const aiTxt = an.aiCutout ? 'AI 누끼' : 'AI offline · 색 누끼';
  const labelTxt = an.aiLabel ? ` · ${an.aiLabel}` : '';
  showBadge(`✓ ${methodTxt} · ${aiTxt}${labelTxt}`, an.aiCutout ? 'ok' : 'warn');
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

function showBadge(text, cls = 'ok') {
  if (!aiBadge) return;
  aiBadge.classList.remove('hidden');
  aiBadge.dataset.cls = cls;
  if (aiBadgeText) aiBadgeText.textContent = text;
  if (aiBadgeBar) aiBadgeBar.style.width = cls === 'ok' ? '100%' : '0%';
  aiBadge.classList.remove('indet');
}
function hideBadge() { if (aiBadge) aiBadge.classList.add('hidden'); }

function aiBadgeInfo(st) {
  switch (st.phase) {
    case 'runtime': return { text: 'AI 엔진 준비 중…', pct: null, cls: 'load' };
    case 'seg-model': return { text: `AI 누끼 모델 준비 ${st.pct ?? 0}%`, pct: st.pct ?? 0, cls: 'load' };
    case 'segment': return { text: 'AI 누끼 분석 중…', pct: null, cls: 'load' };
    case 'cls-model': return { text: `사물 인식 모델 준비 ${st.pct ?? 0}%`, pct: st.pct ?? 0, cls: 'load' };
    case 'classify': return { text: '사물 인식 중…', pct: null, cls: 'load' };
    case 'done': {
      if (st.cutout === 'ai-matte') return { text: `AI ✓ ${st.label || '누끼'}`, pct: 100, cls: 'ok' };
      return { text: `AI 누끼 offline · fallback${st.label ? ' · ' + st.label : ''}`, pct: 100, cls: 'warn' };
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
  if (st.phase === 'done') aiDoneAt = performance.now();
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
  if (pointer.seen) return;
  pointer.seen = true;
  pet.greetWave(source);
}
function updatePointerFromEvent(e) {
  pointer.x = (e.clientX / Math.max(1, window.innerWidth)) * 2 - 1;
  pointer.y = -((e.clientY / Math.max(1, window.innerHeight)) * 2 - 1);
  pointer.lastT = elapsed;
}
window.addEventListener('pointermove', (e) => { updatePointerFromEvent(e); noteUserSeen('pointer'); }, { passive: true });
window.addEventListener('pointerdown', (e) => { updatePointerFromEvent(e); noteUserSeen('touch'); }, { passive: true });
window.addEventListener('focus', () => { if (elapsed > 1.5) pet.greetWave('return'); });
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && elapsed > 1.5) pet.greetWave('return');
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

/* ------------------------------------------------------------------ battle HP bars */
const battleHpEl = document.getElementById('battle-hp');
const hpMeFill = battleHpEl ? battleHpEl.querySelector('.hp-me .hp-fill') : null;
const hpFoeFill = battleHpEl ? battleHpEl.querySelector('.hp-foe .hp-fill') : null;
const hpMeFlash = battleHpEl ? battleHpEl.querySelector('.hp-me .hp-flash') : null;
const hpFoeFlash = battleHpEl ? battleHpEl.querySelector('.hp-foe .hp-flash') : null;
function updateBattleHpUI() {
  if (!battle.active || !hpMeFill) return;
  const h = battle.getHp();
  hpMeFill.style.width = clamp(h.player, 0, 100).toFixed(1) + '%';
  hpFoeFill.style.width = clamp(h.opponent, 0, 100).toFixed(1) + '%';
  hpMeFlash.style.opacity = clamp(h.flashPlayer, 0, 1).toFixed(2);
  hpFoeFlash.style.opacity = clamp(h.flashOpponent, 0, 1).toFixed(2);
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
const exprPill = document.getElementById('expr-pill');
const kindBtns = Array.from(document.querySelectorAll('#kind-pill .kind-dot'));
const exprDots = Array.from(document.querySelectorAll('#expr-pill button[data-expr]'));
const stageMarkers = Array.from(document.querySelectorAll('.stage-markers i'));

for (const b of [micBtn, camMicBtn]) if (b) b.addEventListener('click', toggleMic);

const ICONS = {
  soundOn: '<svg viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9.5v5h3.2L12 18.5v-13L7.2 9.5H4z"/><path d="M15.5 9a4.2 4.2 0 0 1 0 6"/><path d="M18 6.5a7.6 7.6 0 0 1 0 11"/></svg>',
  soundOff: '<svg viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9.5v5h3.2L12 18.5v-13L7.2 9.5H4z"/><path d="M16 9.5l5 5"/><path d="M21 9.5l-5 5"/></svg>',
};
soundBtn.innerHTML = ICONS.soundOn;
soundBtn.addEventListener('click', () => {
  audio.unlock();
  const on = audio.toggle();
  soundBtn.innerHTML = on ? ICONS.soundOn : ICONS.soundOff;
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
exprDots.forEach(b => b.addEventListener('click', () => {
  audio.unlock();
  if (battle.active) return;
  pet.setExpression(b.dataset.expr, 2.6);
  syncExprUI();
}));
function syncExprUI() {
  const name = pet.exprName;
  exprDots.forEach(d => {
    const selected = d.dataset.expr === name;
    d.classList.toggle('active', selected);
    d.setAttribute('aria-pressed', String(selected));
  });
}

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

/* ------------------------------------------------------------------ canvas interactions (poke / drag objects) */
let tapDown = null;
let dragBody = null;
let dragHoverT = 0;

const touchRay = new THREE.Raycaster();
function castAt(x, y) {
  touchRay.setFromCamera(new THREE.Vector2(x / window.innerWidth * 2 - 1, 1 - y / window.innerHeight * 2), camera);
}
function pickBodyAt(clientX, clientY) {
  castAt(clientX, clientY);
  let best = null, nearest = Infinity;
  for (const b of physics.bodies) {
    if (b.consumed || b.absorbed || !b.group.visible) continue;
    const hits = touchRay.intersectObject(b.group, true);
    if (hits.length && hits[0].distance < nearest) { best = b; nearest = hits[0].distance; }
  }
  return best;
}
function petAt(clientX, clientY) {
  if (!pet.creature) return false;
  castAt(clientX, clientY);
  const pickable = [...pet.creature.bodyMeshes, ...pet.creature.limbs.map(l => l.mesh)];
  return touchRay.intersectObjects(pickable, false).length > 0;
}
let touchPointer = null, priorControls = true;
function releaseTouch() {
  if (touchPointer != null) {
    controls.enabled = priorControls;
    try { if (canvas.hasPointerCapture(touchPointer)) canvas.releasePointerCapture(touchPointer); } catch {}
    touchPointer = null;
  }
}
canvas.addEventListener('pointerdown', (e) => {
  if (touchPointer !== null && touchPointer !== e.pointerId) return;
  audio.unlock();
  pet.wake();
  const onPet = !battle.active && petAt(e.clientX, e.clientY);
  tapDown = { x: e.clientX, y: e.clientY, lastX:e.clientX, lastY:e.clientY, path:0,
    pointerId:e.pointerId, t: performance.now(), moved: false, onPet };
  if (battle.active) return;
  if (onPet) {
    touchPointer = e.pointerId; priorControls = controls.enabled; controls.enabled = false;
    try { canvas.setPointerCapture(e.pointerId); } catch {}
    return;
  }
  const b = pickBodyAt(e.clientX, e.clientY);
  if (b && !petAt(e.clientX, e.clientY)) {
    dragBody = b;
    b.sleeping = true;
    try { canvas.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
  }
}, { passive: true });

canvas.addEventListener('pointermove', (e) => {
  if (!tapDown || e.pointerId !== tapDown.pointerId) return;
  tapDown.path += Math.hypot(e.clientX-tapDown.lastX, e.clientY-tapDown.lastY);
  tapDown.lastX=e.clientX; tapDown.lastY=e.clientY;
  if (tapDown.path > 8) tapDown.moved = true;
}, { passive: true });

canvas.addEventListener('pointerup', (e) => {
  const tap = tapDown;
  if (tap && e.pointerId !== tap.pointerId) return;
  tapDown = null;
  releaseTouch();
  if (battle.active) return;
  if (tap && tap.onPet) {
    if (tap.path >= 18 && performance.now()-tap.t > 90) pet.reactTouch();
    else if (tap.path < 10) pet.poke();
    return;
  }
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
canvas.addEventListener('pointercancel', (e) => { if (tapDown && tapDown.pointerId !== e.pointerId) return; tapDown = null; if (dragBody) dragBody.sleeping = false; dragBody = null; releaseTouch(); });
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
function updateUI() {
  const hasAncestors = pet.ancestors.length > 0;
  ghostBtn.classList.toggle('hidden', !hasAncestors);
  ghostBtn.classList.toggle('active', showGhost);
  eggBtn.classList.toggle('hidden', !(hasAncestors || stage > 0 || physics.bodies.length > 0));
  const ready = observedBodies().length >= 1 && pet.state !== 'evolveCharge' && (pet.genome.stage || 0) < 3;
  evolveBtn.classList.toggle('ready', ready && pet.state === 'idle');
  evolveBtn.classList.toggle('dim', !ready);
  evolveBtn.dataset.state = pet.genome.stage >= 3 ? 'full' : ready ? 'ready' : 'waiting';
  stageMarkers.forEach((m,i)=>m.classList.toggle('filled',i<(pet.genome.stage || 0)));
  document.querySelector('.stage-markers').setAttribute('aria-label', '진화 진행 '+(pet.genome.stage || 0)+'/3');
  document.body.classList.toggle('in-battle', battle.active);
  syncExprUI();
  if (ai.phase !== 'idle' && performance.now() >= badgeHoldUntil && ai.phase !== 'done' && ai.phase !== 'failed') renderAIStatus(ai);
  const collected = Math.min(3, observedBodies().length);
  const dash = 131.9;
  const fillRing = document.querySelector('#btn-evolve .ring-fill');
  if (fillRing) {
    const seg = collected >= 3 ? dash : (dash / 3) * collected * 0.94;
    fillRing.style.strokeDashoffset = String(dash - seg);
    fillRing.style.stroke = (ready && pet.state === 'idle') ? 'rgba(255, 150, 40, 1)' : '';
  }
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
  if (!battle.active) animateCamera(CAM_HOME.pos, CAM_HOME.target, 0.35);
  else {const cam=makeBattleCam();animateCamera(cam.pos,cam.target,0.35);}
}
window.addEventListener('resize', onResize);

/* ================================================================== persistence (v7)
   localStorage: genome (kind/colour/stage/features), ancestors, objects (packed canonical views),
   pet pose/brain, lastSeenAt. On reopen the elapsed time is applied as a light offline drift. */
const SAVE_KEY = 'namelessPetV7';
let saveTimer = 0;
let lastSavedAt = 0;
let lastSig = '';

function serializeGenome(g) {
  if (!g) return null;
  return {
    v: 7, kind: g.kind, seed: g.seed, color: g.color, stage: g.stage,
    features: (g.features || []).map((f) => ({ ...f })), trait: g.trait, stats: { ...g.stats },
    summary: g.summary, fingerprint: g.fingerprint,
  };
}
function saveState() {
  try {
    const specs = physics.bodies.map((b) => ({
      id: b.spec.id, source: b.spec.source || 'scan', method: b.spec.method || null,
      label: b.spec.analysis?.aiLabel || null,
      fingerprint: b.spec.fingerprint,
      pos: [b.pos.x, b.pos.y, b.pos.z], quat: [b.quat.x, b.quat.y, b.quat.z, b.quat.w], yaw: b.yaw,
      observed: !!b.observed, absorbed: !!b.absorbed, consumed: !!b.consumed, scale: b.scaleT,
      viewsPacked: b.spec.analysis?.viewsPacked || null,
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
        shape: b.spec.analysis?.shape,
      },
    }));
    const data = {
      version: 7, lastSeenAt: Date.now(), generation, stage,
      pet: { pos: { x: pet.pos.x, z: pet.pos.z }, yaw: pet.yaw, brain: pet.brain.getState() },
      genome: serializeGenome(pet.genome),
      ancestors: pet.ancestors.map(serializeGenome),
      specs, showGhost,
    };
    localStorage.setItem(SAVE_KEY, JSON.stringify(data));
    lastSavedAt = performance.now();
  } catch (e) { /* quota or privacy mode — ignore */ }
}
function saveSoon() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => { saveTimer = 0; saveState(); }, 400);
}
function saveSig() {
  const b = physics.bodies.map((x) => `${x.pos.x.toFixed(1)},${x.pos.z.toFixed(1)},${x.observed ? 1 : 0},${x.absorbed ? 1 : 0}`);
  return `${b.join('|')}#${pet.state}#${pet.genome.stage}#${pet.genome.kind}#${generation}#${showGhost ? 1 : 0}`;
}
function saveOnExit() { if (window.__skipUnloadSave) return; saveState(); }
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

  generation = data.generation || 1;
  stage = data.stage || 0;
  showGhost = !!data.showGhost;

  // objects: rebuild each visual hull from its packed canonical views
  for (const s of data.specs || []) {
    if (!s.viewsPacked || !s.viewsPacked.length) continue;
    let spec = null;
    try {
      spec = await restoreSpecFromPacked(s.viewsPacked, {
        id: s.id, source: s.source, label: s.analysis?.aiLabel || null, template: s.analysis?._template || null,
        aiCutout: s.analysis?.aiCutout, cutoutMode: s.analysis?.cutoutMode,
        fingerprint: s.analysis?.fingerprint,
      });
    } catch (e) { spec = null; }
    if (!spec) continue;
    // restore saved analysis scalars (method etc.)
    Object.assign(spec.analysis, s.analysis || {}, { viewsPacked: s.viewsPacked });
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

  if (battle.active) {
    battle.update(dt);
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
    pet.update(dt, camera.position);
    if (hadOnboard && !pet.onboarding && cameraBtn) cameraBtn.classList.remove('onboard');
    if (!greeted && elapsed > 0.9 && !pet.exprOverride) {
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
}

/* ------------------------------------------------------------------ debug / test hook */
window.__namelessPet = {
  getState() {
    const bodies = physics.bodies;
    const c = pet.creature;
    return {
      version: 7,
      petState: pet.state,
      expr: pet.exprName,
      exprOverride: pet.exprOverride ? { name: pet.exprOverride.name, t: +pet.exprOverride.t.toFixed(2) } : null,
      stage, generation,
      kind: kindIndex(pet.genome.kind),
      kindId: CLAY_KINDS[kindIndex(pet.genome.kind)].id,
      genomeSummary: pet.genome.summary,
      genomeColor: pet.genome.color,
      genomeStage: pet.genome.stage,
      features: (pet.genome.features || []).map((f) => ({ slot: f.slot, color: f.color, label: f.label })),
      bodyColor: c && c.bodyMat ? '#' + c.bodyMat.color.getHexString() : null,
      objectCount: bodies.length,
      observedCount: observedBodies().length,
      objects: bodies.map((b) => ({
        id: b.spec.id, source: b.spec.source, method: b.spec.method, methodLabel: b.spec.methodLabel,
        label: b.spec.analysis?.aiLabel || null, nViews: b.spec.analysis?.nViews,
        observed: !!b.observed, absorbed: !!b.absorbed, consumed: !!b.consumed,
        x: +b.pos.x.toFixed(2), z: +b.pos.z.toFixed(2),
        viewsUsed: b.spec.analysis?.viewsUsed || null, honest: b.spec.analysis?.honest || null,
      })),
      shelter: shelter ? { type: shelter.type, x: +shelter.group.position.x.toFixed(2), z: +shelter.group.position.z.toFixed(2) } : null,
      morphology: c ? {
        bodyCenterY: +c.bodyCenterY.toFixed(3), height: +c.height.toFixed(3),
        limbcCount: c.limbs ? c.limbs.length : 0,
        limbRoles: c.limbs ? c.limbs.map((l) => l.role) : [],
        features: c.features ? c.features.length : 0,
        faceDraws: c.face.drawCount,
        faceExpr: c.face.expr,
        flatShading: c.bodyMat.flatShading,
        roughness: c.bodyMat.roughness,
        hasOutline: false,
      } : null,
      bg: BG_COLOR,
      paletteApplied: c && c.bodyMat ? !c.bodyMat.gradientMap : null,
      face: c && c.face && c.face.p ? { ...c.face.p, draws: c.face.drawCount } : null,
      battle: battle.getSummary(),
      camera: cameraCapture.getDebug(),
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
      motion: {phase:pet.hopPhase, hopY:pet.hopY, supportY:supportY(c), planeY:pet.baseY+pet.hopY},
      savedAt: lastSavedAt ? 1 : 0,
    };
  },
  _pet: pet, _physics: physics, _battle: battle, _scene: scene, _floor: floor, _sun: sun,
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
};

/* ------------------------------------------------------------------ boot */
(async function boot() {
  updateMicUI();
  syncKindUI();
  let restored = false;
  try { restored = await restoreSaved(); } catch (e) { console.warn('restore failed', e); }
  if (!restored) {
    offlineReport = null;
    pet.buildGenome(baseGenome(initialSeed, bootKind), 1);
    rebuildShelter(pet.genome.kind);
  }
  lastSig = saveSig();
  syncKindUI();
  updateUI();
  if (physics.bodies.length === 0) startOnboarding();
  requestAnimationFrame(frame);
  saveSoon();
})();
