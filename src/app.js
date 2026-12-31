import './style.css';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { clamp, lerp, easeInOutQuad, easeOutBack, mulberry32, hashString, TAU, redrawAllCanvasTextures } from './utils.js';
import { PhysicsWorld } from './physics.js';
import { Effects } from './effects.js';
import { ToyAudio } from './audio.js';
import { Pet } from './pet.js';
import { SumoBattle } from './battle.js';
import { buildStructures, disposeStructures, buildRestCradle } from './structures.js';
import { buildPhotoObject } from './objects.js';
import { baseGenome, deriveGenome, buildCreature } from './genome.js';
import { CameraCapture } from './camera.js';
import { GazeCamera } from './gaze.js';
import { VoiceController } from './voice.js';
import { SemidotFX, BG_COLOR, OUTLINE_COLOR, COLOR_ONLY_LAYER } from './semidot.js';
import { Symbols } from './symbols.js';
import { subscribeAI, ai, aiDebug } from './cutout.js';

/* ------------------------------------------------------------------ renderer / scene (v6 warm beige semi-dot studio) */
const canvas = document.getElementById('scene');
let renderer;
try {
  renderer = new THREE.WebGLRenderer({ canvas, antialias: false, alpha: false, powerPreference: 'high-performance' });
  if (!renderer || !renderer.getContext()) throw new Error('WebGL context unavailable');
} catch (err) {
  // v4 WebGL fallback (Andrew P0): show the clean fallback UI instead of a blank white screen
  window.__showWebGLFallback && window.__showWebGLFallback(err);
  throw err;
}
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.NoToneMapping; // toon palette is authored in display colours

const scene = new THREE.Scene();
scene.background = new THREE.Color(BG_COLOR);
scene.fog = new THREE.Fog(BG_COLOR, 18, 42);
const camera = new THREE.PerspectiveCamera(40, window.innerWidth / window.innerHeight, 0.3, 40);
const CAM_BATTLE = { pos: new THREE.Vector3(0, 3.1, 5.7), target: new THREE.Vector3(0, 0.55, 0) };
function makeHomeCam() {
  const aspect = window.innerWidth / Math.max(1, window.innerHeight);
  if (aspect < 0.8) return { pos: new THREE.Vector3(0.42, 2.1, 6.4), target: new THREE.Vector3(0.22, 0.42, 0) };
  if (aspect < 1.15) return { pos: new THREE.Vector3(0.45, 2.0, 5.6), target: new THREE.Vector3(0.22, 0.42, 0) };
  return { pos: new THREE.Vector3(0.50, 2.0, 5.25), target: new THREE.Vector3(0.24, 0.42, 0) };
}
let CAM_HOME = makeHomeCam();
camera.position.copy(CAM_HOME.pos);

const controls = new OrbitControls(camera, renderer.domElement);
controls.target.copy(CAM_HOME.target);
controls.enableDamping = true;
controls.dampingFactor = 0.08;
controls.enablePan = false;
controls.minDistance = 2.3;
controls.maxDistance = 9.5;
controls.minPolarAngle = 0.2;
controls.maxPolarAngle = 1.5;
controls.rotateSpeed = 0.85;
controls.zoomSpeed = 0.9;

/* ------------------------------------------------------------------ v6 beige floor: soft lavender contact shadow (like the pixel sheet) */
const floor = new THREE.Mesh(
  new THREE.CircleGeometry(18, 72),
  new THREE.ShadowMaterial({ color: new THREE.Color('#6E547A'), opacity: 0.24 })
);
floor.rotation.x = -Math.PI / 2;
floor.receiveShadow = true;
scene.add(floor);

/* v6 lighting for the 3-band toon ramp (lights are tuned so a lit surface renders at its own palette hex):
   warm sky / sandy bounce hemisphere + warm key from upper-left-front (highlight on the upper-left, like the
   sheet) + a soft cool-warm fill from the right-back. MeshToonMaterial ignores scene.environment. */
const hemi = new THREE.HemisphereLight('#FFFFFF', '#E8C3AD', 0.72);
scene.add(hemi);
const sun = new THREE.DirectionalLight('#FFFDF7', 2.30);
sun.position.set(-3.6, 6.0, 5.2);
sun.castShadow = true;
sun.shadow.mapSize.set(1024, 1024);
sun.shadow.camera.left = -6.5; sun.shadow.camera.right = 6.5;
sun.shadow.camera.top = 6.5; sun.shadow.camera.bottom = -6.5;
sun.shadow.camera.near = 1; sun.shadow.camera.far = 24;
sun.shadow.bias = -0.0008;
sun.shadow.normalBias = 0.05;
scene.add(sun);
const fill = new THREE.DirectionalLight('#FFF6EC', 0.42);
fill.position.set(4.5, 2.4, -3.2);
scene.add(fill);

const roomGroup = new THREE.Group();
scene.add(roomGroup);

/* v6 U-shaped cradle: mint quilted trough on a wooden bench (room prop; the pet naps inside) */
const restCradle = buildRestCradle(roomGroup, {});
let cradleRockT = 0;

/* v6 native semi-dot renderer: low-res 3-pass render + depth/normal outline composite (see semidot.js) */
const semidot = new SemidotFX({ renderer, scene, camera, pixelCss: 2 });
window.__namelessSemidot = semidot;
semidot.markColorOnly(floor);
const symbols = new Symbols(scene);

/* ------------------------------------------------------------------ systems */
const audio = new ToyAudio();
const effects = new Effects(scene);
const physics = new PhysicsWorld();
physics.onImpact = (body, strength, kind) => {
  const s = clamp(strength / 5, 0.25, 1.25);
  audio.play('plop', { strength: s });
  if (kind === 'ground' && strength > 2.2) {
    effects.ring(new THREE.Vector3(body.pos.x, 0.03, body.pos.z), {
      color: body.spec.colors?.[0] || '#ffe3a6', from: 0.06, to: body.r * 2.2, dur: 0.35, opacity: 0.35,
    });
  }
};

let stage = 0;
let generation = 1;
let builtObservedKey = '';
let structureList = [];
let showGhost = false;
let ancestorGhosts = [];
let ghostGroup = new THREE.Group();
ghostGroup.visible = false;
semidot.markColorOnly(ghostGroup);
scene.add(ghostGroup);
let elapsed = 0;
let offlineReport = null;
let lastVoiceResult = null;
let texGuardT = 0;
let shakeAmt = 0;

function addShake(a) { shakeAmt = Math.min(0.5, Math.max(shakeAmt, a)); }

// observed objects not yet absorbed by an evolution
function observedBodies() { return physics.bodies.filter((b) => b.observed && !b.absorbed); }
function observedKey() { return observedBodies().map((b) => b.uid).sort((a, b) => a - b).join(','); }

/* ------------------------------------------------------------------ pet */
const pet = new Pet({
  scene, effects, audio, physics, symbols,
  hooks: {
    getCradle: () => restCradle,
    canBuild: () => observedBodies().length >= 3 && observedKey() !== builtObservedKey,
    requestStructures: () => rebuildStructures(),
    getStructureCenter: () => {
      const s = structureList[0];
      if (!s) return null;
      return new THREE.Vector3(s.group.position.x, 0.6, s.group.position.z);
    },
    getPlayStructure: () => {
      if (!structureList.length) return null;
      const idx = (stage + generation) % structureList.length;
      return structureList[idx];
    },
    isReady: () => observedBodies().length >= 1,
    onObserved: () => { updateUI(); saveSoon(); },
    onReadyChange: (ready) => { evolveBtn.classList.toggle('ready', ready); updateUI(); },
    onEvolved: (genome) => {
      audio.play('sparkle');
      refreshGhosts();
      updateUI();
      saveSoon();
    },
  },
});
pet.buildGenome(baseGenome((Date.now() % 100000) + 3), 1);
pet.getCameraPos = () => camera.position.clone();

function rebuildStructures(opts = {}) {
  if (structureList.length) {
    physics.ramp = null;
    disposeStructures(structureList, roomGroup);
    structureList = [];
  }
  const specs = physics.bodies.map((b) => b.spec);
  if (specs.length < 3) return false;
  const bodySpots = physics.bodies.map((b) => ({ x: b.pos.x, z: b.pos.z, r: b.r }));
  structureList = buildStructures(specs, pet.genome.palette, roomGroup, bodySpots, opts);
  for (const s of structureList) {
    s.onSnap = (part) => {
      audio.play('snap');
      if (part && part.holder) {
        const p = new THREE.Vector3();
        part.holder.getWorldPosition(p);
        effects.burst(p, { count: 3, colors: ['#fff2cf', pet.genome.palette.accent], speed: 0.6, up: 0.8, size: 0.3, life: 0.45, spread: 0.1 });
      }
    };
  }
  const rampStruct = structureList.find((s) => s.ramp);
  physics.ramp = rampStruct ? rampStruct.ramp : null;
  builtObservedKey = observedKey();
  audio.play('chime');
  updateUI();
  saveSoon();
  return structureList.length > 0;
}

/* ------------------------------------------------------------------ battle (with camera shake hook) */
const battle = new SumoBattle({
  scene, effects, audio,
  hooks: {
    onEnter: () => {
      roomGroup.visible = false;
      pet.root.visible = false;
      ghostGroup.visible = false;
      if (pet.bang) pet.bang.visible = false;
      pet.greet = null;
      document.body.classList.add('in-battle');
      battleBtn.classList.add('active');
      animateCamera(CAM_BATTLE.pos, CAM_BATTLE.target, 1.0);
      updateUI();
    },
    onExit: () => {
      roomGroup.visible = true;
      pet.root.visible = true;
      ghostGroup.visible = showGhost;
      document.body.classList.remove('in-battle');
      battleBtn.classList.remove('active');
      animateCamera(CAM_HOME.pos, CAM_HOME.target, 0.9);
      pet.onReturnFromBattle();
      updateUI();
    },
    onResult: (result) => { pet.onBattleResult(result); updateUI(); saveSoon(); },
    onShake: (a) => addShake(a),
    getCameraPos: () => camera.position,
  },
});

/* ------------------------------------------------------------------ camera animation */
let camAnim = null;
let panTarget = (() => { const v = new THREE.Vector3(0, 0.5, 0); const cv = v.clone(); return { cur: v, prev: cv }; })();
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
  const home = new THREE.Vector3(CAM_HOME.target.x, 0.5, 0);
  let desired = home;
  const st = pet.state;
  if (['idea', 'buildWatch', 'play'].includes(st) && structureList.length) {
    const idx = (stage + generation) % structureList.length;
    const s = structureList[idx];
    desired = new THREE.Vector3(s.group.position.x * 0.78, 0.45, s.group.position.z * 0.78);
  } else {
    const pr = Math.hypot(pet.pos.x, pet.pos.z);
    if (pr > 0.75) {
      const k = Math.min(0.9, (pr - 0.25) / pr);
      desired = new THREE.Vector3(pet.pos.x * k, 0.5, pet.pos.z * k);
    }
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

/* ------------------------------------------------------------------ v4 wordless onboarding (camera-button pulse + glance/wave) */
function makeCameraButtonPoint() {
  const b = cameraBtn.getBoundingClientRect();
  const cx = (b.left + b.right) / 2, cy = (b.top + b.bottom) / 2;
  const ndc = new THREE.Vector3((cx / window.innerWidth) * 2 - 1, -((cy / window.innerHeight) * 2 - 1), 0.5);
  const p = ndc.unproject(camera);
  const dir = p.sub(camera.position).normalize();
  // bias the glance target to just in front of the pet toward the bottom camera button so the look-down reads clearly
  const near = new THREE.Vector3(pet.pos.x, 0.03, pet.pos.z + 0.7);
  if (dir.y < -0.02) {
    const t = (0.12 - camera.position.y) / dir.y;
    if (t > 0 && t < 30) {
      const hit = camera.position.clone().addScaledVector(dir, t);
      const bias = window.innerWidth / Math.max(1, window.innerHeight) < 0.8 ? 0.55 : 0.68;
      return hit.lerp(near, bias);
    }
  }
  return near;
}
function startOnboarding() {
  if (cameraBtn) cameraBtn.classList.add('onboard');
  pet.startOnboarding(makeCameraButtonPoint, 10);
}
function stopOnboarding() {
  if (cameraBtn) cameraBtn.classList.remove('onboard');
  pet.stopOnboarding();
}

/* ------------------------------------------------------------------ v5 wordless begging (screen press)
   The pet scurries up and presses its face on the glass when it wants something. Three triggers:
   empty room at start, salient object in the open viewfinder, ~25s idle without a new object.
   Stops instantly on tap / fed / camera closed. */
let begArmed = true;      // one beg per trigger window
let begCooldown = 0;      // seconds until begging may trigger again

function tryBeg(reason) {
  if (!begArmed || begCooldown > 0 || battle.active) return;
  if (pet.state === 'beg' || pet.state === 'evolveCharge' || pet.state === 'sleep') return;
  begArmed = false;
  begCooldown = 40; // long cooldown so it never becomes spam
  pet.startBegging(reason);
}
function stopBeg(reason) {
  if (pet.state === 'beg') pet.stopBegging();
}

function updateBegging(dt) {
  if (begCooldown > 0) begCooldown = Math.max(0, begCooldown - dt);
  if (pet.state === 'beg') {
    // camera closed / object fed → stop immediately
    if (cameraCapture.isOpen() === false && pet.phase?.reason === 'viewfinder') stopBeg();
    return;
  }
  if (battle.active || begCooldown > 0) return;
  // trigger 1 & 3: empty room (start or long idle) → a gentle beg for an object
  if (physics.bodies.length === 0 && elapsed > 12 && begArmed) tryBeg('idle');
  // trigger 2: the viewfinder is open and spots something vivid
  if (cameraCapture.isOpen() && cameraCapture.salience?.salient) tryBeg('viewfinder');
}

/* ------------------------------------------------------------------ spawning objects */
function pickDropSpot(r, radius = 1.55) {
  // narrow portrait phones see a much slimmer slice of the floor — keep drops inside the visible band
  const aspect = window.innerWidth / Math.max(1, window.innerHeight);
  const narrow = aspect < 0.8;
  const limX = narrow ? 0.8 : 2.4;
  const limZ = narrow ? 1.0 : 2.4;
  let best = null, bestScore = -1e9;
  for (let i = 0; i < 16; i++) {
    const ang = Math.random() * TAU;
    const d = 0.55 + Math.random() * radius;
    const x = clamp(pet.pos.x + Math.sin(ang) * d, -limX, limX);
    const z = clamp(pet.pos.z + Math.cos(ang) * d, -limZ, limZ);
    if (Math.hypot(x, z) > 3.3) continue;
    let minD = 99;
    for (const b of physics.bodies) minD = Math.min(minD, Math.hypot(b.pos.x - x, b.pos.z - z) - (b.r + r));
    for (const s of structureList) minD = Math.min(minD, Math.hypot(s.group.position.x - x, s.group.position.z - z) - 1.2);
    minD = Math.min(minD, Math.hypot(x, z) - 1.15);
    const score = minD - Math.max(0, z - 1.0) * 0.35 + Math.random() * 0.15;
    if (score > bestScore) { bestScore = score; best = { x, z }; }
  }
  return best || { x: pet.pos.x + 1.1, z: pet.pos.z + 0.4 };
}

function spawnObject(spec, group) {
  const spot = pickDropSpot(spec.colliderR);
  group.position.set(spot.x, 2.05 + Math.random() * 0.35, spot.z);
  group.rotation.set(0, 0, 0);
  roomGroup.add(group);
  const body = physics.add(spec, group, group.position, new THREE.Vector3((Math.random() - 0.5) * 0.5, 0, (Math.random() - 0.5) * 0.5));
  body.scaleT = 0;
  body.absorbed = false;
  body.yaw = (Math.random() - 0.5) * 0.35;
  if (!body.upright) body.quat.setFromEuler(new THREE.Euler(0, body.yaw, 0));
  body.group.scale.setScalar(0.01);
  body.group.position.copy(body.pos);
  audio.play('whoosh');
  stopOnboarding();
  pet.onBodyDropped(body);
  updateUI();
  saveSoon();
  return body;
}

/* ------------------------------------------------------------------ v4 absorption beat (objects fly into the pet as it evolves) */
let absorbFx = null;
function startAbsorbFx() {
  const targets = physics.bodies.filter((b) => !b.consumed);
  absorbFx = {
    t: 0, dur: 1.28,
    items: targets.map((b, i) => {
      b.sleeping = true;
      b.vel.set(0, 0, 0);
      b.absorbed = true;
      return {
        b,
        from: b.group.position.clone(),
        fromScale: b.group.scale.x || 1,
        dir: (i % 2 ? 1 : -1),
      };
    }),
  };
}

function updateAbsorbFx(dt) {
  if (!absorbFx) return;
  absorbFx.t += dt;
  const tx = pet.pos.x, ty = pet.baseY + pet.hopY + pet.lift + pet.bodyCenterY, tz = pet.pos.z;
  const k = easeInOutQuad(clamp((absorbFx.t - 0.12) / (absorbFx.dur - 0.12), 0, 1));
  for (const it of absorbFx.items) {
    const b = it.b;
    if (k <= 0) continue;
    const x = lerp(it.from.x, tx, k) + Math.sin(k * Math.PI * 3) * 0.16 * it.dir * (1 - k);
    const z = lerp(it.from.z, tz, k) + Math.cos(k * Math.PI * 3) * 0.16 * it.dir * (1 - k);
    const arc = Math.sin(k * Math.PI) * 0.55;
    const y = lerp(it.from.y, ty, k) + arc;
    b.group.position.set(x, y, z);
    const sc = Math.max(0.02, it.fromScale * (1 - 0.94 * k));
    b.group.scale.setScalar(sc);
    b.group.rotation.y += dt * 6 * it.dir;
  }
  if (absorbFx.t >= absorbFx.dur) {
    for (const it of absorbFx.items) {
      it.b.consumed = true;
      it.b.group.visible = false;
    }
    absorbFx = null;
    saveSoon();
  }
}

/* ------------------------------------------------------------------ evolution / generations */
function requestEvolve() {
  audio.unlock();
  if (battle.active) return;
  if (pet.state !== 'evolveReady') {
    pet.confuse();
    audio.play('curious');
    return;
  }
  const specs = physics.bodies.filter((b) => !b.consumed).map((b) => b.spec);
  const nextStage = stage + 1;
  const nextGenome = deriveGenome(specs, { stage: nextStage });
  pet.ancestors.push(pet.genome);
  if (pet.ancestors.length > 4) pet.ancestors.shift();
  stage = nextStage;
  for (const b of physics.bodies) b.absorbed = true;
  builtObservedKey = observedKey();
  startAbsorbFx();
  pet.startEvolve(nextGenome);
  updateUI();
  saveSoon();
}

function nextGeneration() {
  audio.unlock();
  if (battle.active) return;
  if (pet.state === 'evolveCharge') return;
  physics.clear();
  if (structureList.length) {
    physics.ramp = null;
    disposeStructures(structureList, roomGroup);
    structureList = [];
  }
  builtObservedKey = '';
  generation += 1;
  stage = 0;
  const baby = baseGenome(((Date.now() & 0xffffff) + generation * 7919) >>> 0);
  pet.resetFor(baby);
  evolveBtn.classList.remove('ready');
  audio.play('sparkle');
  audio.play('happy');
  effects.ring(new THREE.Vector3(0, 0.04, 0), { color: '#fff1c4', from: 0.3, to: 3.0, dur: 0.9, opacity: 0.85 });
  effects.burst(new THREE.Vector3(0, 0.7, 0), { count: 24, colors: [baby.palette.main, baby.palette.secondary, baby.palette.accent, '#fff'], speed: 1.8, up: 2.0, size: 0.5, life: 1.1, spread: 0.35 });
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
        if (o.geometry) o.geometry.dispose();
        (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => {
          if (!m) return;
          m.dispose();
        });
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
    new THREE.Vector3(-1.35, 0, 0.3), new THREE.Vector3(1.35, 0, 0.35),
    new THREE.Vector3(-0.95, 0, -1.25), new THREE.Vector3(0.95, 0, -1.25),
  ];
  pet.ancestors.slice(-4).forEach((genome, i) => {
    let c;
    try { c = buildCreature(genome); } catch (e) { return; }
    const holder = new THREE.Group();
    holder.add(c.group);
    const spot = spots[i % spots.length];
    holder.position.copy(spot);
    holder.rotation.y = Math.atan2(-spot.x, -spot.z) * 0.7;
    c.group.position.y = c.bodyCenterY;
    c.group.position.z = 0;
    if (c.face) c.face.render({ expr: 'deadpan', lookX: 0, lookY: 0, eyeOpen: 1, t: 0 }, true);
    holder.traverse((o) => {
      if (o.isMesh) {
        o.castShadow = false;
        o.receiveShadow = false;
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        mats.forEach((m) => {
          if (!m) return;
          m.transparent = true;
          m.opacity = 0.32;
          m.depthWrite = false;
          if (m.color && !m.map) m.color.lerp(new THREE.Color('#dbe7ef'), 0.55);
          if (m.emissive) { m.emissive.set('#c7d8e4'); m.emissiveIntensity = 0.22; }
        });
      }
    });
    ghostGroup.add(holder);
    ancestorGhosts.push({ holder, baseY: 0, phase: i * 1.7 });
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

/* ------------------------------------------------------------------ v6 AI refinement: swap the lasso placeholder for its AI-refined twin */
function disposeObjectGroup(g) {
  if (!g) return;
  if (g.parent) g.parent.remove(g);
  g.traverse((o) => {
    if (o.isMesh) {
      if (o.geometry) o.geometry.dispose();
      (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => {
        if (!m) return;
        m.dispose();
      });
    }
  });
}

function rebuildBodyWithAnalysis(body, analysis) {
  let spec, group;
  try {
    spec = buildPhotoObject(analysis, body.spec.id, body.spec.source || 'photo');
    group = spec.build();
  } catch (err) {
    console.warn('[nameless-pet] rebuild after AI failed', err);
    return;
  }
  const pos = body.pos.clone();
  const yaw = body.yaw;
  const quat = body.quat.clone();
  const observed = body.observed;
  group.position.copy(pos);
  roomGroup.add(group);
  const nb = physics.add(spec, group, pos, new THREE.Vector3());
  nb.yaw = yaw;
  nb.quat.copy(quat);
  nb.observed = observed;
  nb.sleeping = true;
  nb.onGround = true;
  nb.scaleT = 1;
  group.scale.setScalar(1);
  const oldGroup = body.group;
  physics.remove(body);
  disposeObjectGroup(oldGroup);
  pet.replaceBodyRef && pet.replaceBodyRef(body, nb);
}

function replaceObjectAfterAI(base, replacement, res) {
  const body = physics.bodies.find((b) => b.spec.analysis === base && !b.consumed);
  if (!body) { updateUI(); saveSoon(); return; }
  // rebuild when the silhouette was re-cut by the AI matte or when the label changed the template
  const oldTpl = body.spec.template || body.spec._template;
  const newTpl = replacement._template || oldTpl;
  const changed = replacement !== base || newTpl !== oldTpl || (replacement.aiLabel || null) !== (body.spec.aiLabel || null)
    || (replacement.cutoutMode || null) !== (body.spec.cutoutMode || null);
  if (changed) rebuildBodyWithAnalysis(body, replacement);
  updateUI();
  saveSoon();
}

/* ------------------------------------------------------------------ camera capture (lasso) */
const cameraCapture = new CameraCapture({
  audio,
  onCapture: (analysis) => {
    try {
      const spec = buildPhotoObject(analysis, 'photo-' + Date.now());
      const group = spec.build();
      spawnObject(spec, group);
    } catch (err) {
      console.warn('object build failed', err);
    }
  },
  onAIResult: (base, replacement, res) => replaceObjectAfterAI(base, replacement, res),
  onOpenChange: () => { updateUI(); },
});

/* ------------------------------------------------------------------ voice (Web Speech API, body-only answers) */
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
    cameraHint: cameraCapture.isOpen() ? cameraCapture.getSceneHint() : null,
    attachedColors: (pet.genome.attachments || []).map((a) => a.analysis?.colors?.[0] || a.colors?.[0]).filter(Boolean),
  };
}

function handleVoiceResult(res) {
  lastVoiceResult = res;
  audio.unlock();
  if (battle.active) { updateUI(); return; }
  const kind = res.gesture || 'listen';
  pet.reactVoice(kind, { text: res.text, decision: res.decision, intent: res.intent });
  if (cameraCapture.isOpen()) cameraCapture.signalPet(kind);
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

function toggleMic() {
  audio.unlock();
  voice.toggle();
}

/* ------------------------------------------------------------------ v3 gaze (pointer + front camera), greeting wave & textless HP bars */
const gazeBtn = document.getElementById('btn-gaze');
const gazePreview = document.getElementById('gaze-preview');
const pointer = { x: 0, y: 0, lastT: -999, seen: false };

const gazeCam = new GazeCamera({
  videoEl: gazePreview,
  onPresence: () => { updateUI(); },
});
const gaze = { active: false, source: 'none', x: 0, y: 0, sx: 0, sy: 0, camPresent: false, vfPresent: false };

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
window.addEventListener('pointermove', (e) => {
  updatePointerFromEvent(e);
  noteUserSeen('pointer');
}, { passive: true });
window.addEventListener('pointerdown', (e) => {
  updatePointerFromEvent(e);
  noteUserSeen('touch');
}, { passive: true });
window.addEventListener('focus', () => { if (elapsed > 1.5) pet.greetWave('return'); });
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && elapsed > 1.5) pet.greetWave('return');
});

function syncGazeUI() {
  if (!gazeBtn) return;
  gazeBtn.classList.toggle('active', gazeCam.active);
  gazeBtn.classList.toggle('unsupported', !!gazeCam.error && !gazeCam.active);
  // v5: tiny pulsing live dot + selfie pip while tracking is really on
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
    else {
      const ok = await gazeCam.enable();
      if (!ok) audio.play('nope');
    }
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
      // v5: face (re-)entered view → unmistakable fresh "!" + cute hop, and the pip goes live-green
      pet.squashVel -= 2.4;
      const pip = document.getElementById('gaze-pip');
      if (pip) pip.classList.add('live');
    }
  } else {
    if (gaze.camPresent) {
      const pip = document.getElementById('gaze-pip');
      if (pip) pip.classList.remove('live');
    }
    gaze.camPresent = false;
    if (cameraCapture.isOpen()) {
      const sal = cameraCapture.salience;
      if (sal && sal.color) {
        src = 'viewfinder';
        gx = clamp((sal.cx - 0.5) * 2.6, -1, 1);
        gy = clamp((0.5 - sal.cy) * 2.6, -1, 1);
        if (sal.salient && !gaze.vfPresent) { gaze.vfPresent = true; pet.greetWave('camera'); }
        if (!sal.salient) gaze.vfPresent = false;
      }
    } else if (elapsed - pointer.lastT < 14) {
      src = 'pointer'; gx = pointer.x; gy = pointer.y;
    }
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
  if (gaze.active) pet.gazeTarget.set(gaze.sx * 2.4, 1.0 + gaze.sy * 2.4, 2.7);
}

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

// v5: the mic lives in the top pill — bind both mic buttons here (single declaration point)
for (const b of [micBtn, camMicBtn]) b.addEventListener('click', toggleMic);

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

/* v6 on-device AI status badge (progress bar / result / `AI offline · fallback`) — no silent fallback */
const aiBadge = document.getElementById('ai-badge');
const aiBadgeText = aiBadge ? aiBadge.querySelector('.ai-text') : null;
const aiBadgeBar = aiBadge ? aiBadge.querySelector('.ai-bar b') : null;
const camAi = document.getElementById('camera-ai');
const camAiText = camAi ? camAi.querySelector('span') : null;
const camAiBar = camAi ? camAi.querySelector('b') : null;
let aiDoneAt = 0;

function aiBadgeInfo(st) {
  switch (st.phase) {
    case 'runtime': return { text: 'AI 엔진 준비 중…', pct: null, cls: 'load' };
    case 'seg-model': return { text: `AI 누끼 모델 준비 ${st.pct ?? 0}%`, pct: st.pct ?? 0, cls: 'load' };
    case 'segment': return { text: 'AI 누끼 분석 중…', pct: null, cls: 'load' };
    case 'cls-model': return { text: `사물 인식 모델 준비 ${st.pct ?? 0}%`, pct: st.pct ?? 0, cls: 'load' };
    case 'classify': return { text: '사물 인식 중…', pct: null, cls: 'load' };
    case 'done': {
      const tpl = st.template ? ` → ${st.template}` : '';
      if (st.cutout === 'ai-matte') return { text: `AI ✓ ${st.label || '누끼'}${tpl}`, pct: 100, cls: 'ok' };
      return { text: `AI 누끼 offline · fallback${st.label ? ' · ' + st.label : ''}${tpl}`, pct: 100, cls: 'warn' };
    }
    case 'failed': return { text: 'AI offline · fallback', pct: null, cls: 'fail' };
    default: return null;
  }
}

function renderAIStatus(st) {
  const info = aiBadgeInfo(st);
  if (!info) {
    if (aiBadge) aiBadge.classList.add('hidden');
    if (camAi) camAi.classList.add('hidden');
    return;
  }
  if (st.phase === 'done') aiDoneAt = performance.now();
  const indeterminate = info.pct == null && info.cls === 'load';
  for (const [el, txt, bar] of [[aiBadge, aiBadgeText, aiBadgeBar], [camAi, camAiText, camAiBar]]) {
    if (!el) continue;
    el.classList.remove('hidden');
    el.dataset.phase = st.phase;
    el.dataset.cls = info.cls;
    if (txt) txt.textContent = info.text;
    if (bar) {
      const pct = Math.max(0, Math.min(100, info.pct ?? 0));
      if (bar === camAiBar) {
        bar.style.width = info.cls === 'fail' ? '0px' : (info.pct == null ? '54px' : Math.round(54 * pct / 100) + 'px');
      } else if (info.cls === 'fail') { bar.style.width = '0%'; }
      else if (indeterminate) { bar.style.width = '38%'; }
      else bar.style.width = pct + '%';
    }
    el.classList.toggle('indet', indeterminate);
  }
  // keep the camera overlay chip out of the way when the viewfinder is closed
  if (camAi && !cameraCapture.isOpen()) camAi.classList.add('hidden');
}
if (typeof subscribeAI === 'function') subscribeAI(renderAIStatus);

cameraBtn.addEventListener('click', () => {
  audio.unlock();
  if (battle.active) return;
  stopOnboarding();
  stopBeg(); // tapping the camera answers the beg
  cameraCapture.openOverlay();
});

evolveBtn.addEventListener('click', requestEvolve);
battleBtn.addEventListener('click', () => {
  audio.unlock();
  if (battle.active) {
    battle.exit();
  } else {
    if (pet.state === 'evolveCharge') return;
    battle.enter(pet.genome);
  }
});
ghostBtn.addEventListener('click', toggleGhost);
eggBtn.addEventListener('click', nextGeneration);

// tap / stroke the pet → happy squish reaction; v5: tap a dropped object to bounce it (the pet
// turns & looks), drag an object to toss/slide it toward the pet (it hops over to inspect). Dragging
// empty floor still orbits the camera.
let tapDown = null;
let dragBody = null;
let dragHoverT = 0;

function pickBodyAt(clientX, clientY) {
  let best = null, bestD = 0.62; // generous finger radius in NDC-ish units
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
    const radius = Math.max(72, window.innerHeight * 0.17);
    return Math.hypot(clientX - sx, clientY - sy) < radius;
  } catch (err) { return false; }
}

canvas.addEventListener('pointerdown', (e) => {
  audio.unlock();
  pet.wake();
  tapDown = { x: e.clientX, y: e.clientY, t: performance.now(), moved: false };
  if (battle.active) return;
  // object grab wins over camera orbit
  const b = pickBodyAt(e.clientX, e.clientY);
  if (b && !petAt(e.clientX, e.clientY)) {
    dragBody = b;
    b.sleeping = true;
    try { canvas.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
  }
}, { passive: true });

canvas.addEventListener('pointermove', (e) => {
  if (!dragBody) return;
  if (tapDown) tapDown.moved = true;
  // drag along the floor plane: unproject the pointer to y = dragBody rest height
  try {
    const ndc = new THREE.Vector3((e.clientX / window.innerWidth) * 2 - 1, -(e.clientY / window.innerHeight) * 2 + 1, 0.5);
    ndc.unproject(camera);
    const dir = ndc.sub(camera.position).normalize();
    const t = (dragBody.r + 0.02 - camera.position.y) / dir.y;
    if (t > 0 && t < 40) {
      const target = camera.position.clone().addScaledVector(dir, t);
      const lim = 4.6;
      target.x = clamp(target.x, -lim, lim);
      target.z = clamp(target.z, -lim, lim);
      const dToPet = Math.hypot(target.x - pet.pos.x, target.z - pet.pos.z);
      if (dToPet < pet.colliderR + dragBody.r + 0.05) {
        // keep the dragged object just outside the pet's body (no clipping through the pet)
        const nx = (target.x - pet.pos.x) / (dToPet || 1), nz = (target.z - pet.pos.z) / (dToPet || 1);
        target.x = pet.pos.x + nx * (pet.colliderR + dragBody.r + 0.06);
        target.z = pet.pos.z + nz * (pet.colliderR + dragBody.r + 0.06);
      }
      dragBody.vel.set(0, 0, 0);
      dragBody.pos.set(target.x, dragBody.r + 0.02, target.z);
      dragBody.group.position.copy(dragBody.pos);
      dragHoverT += 0.016;
      // the pet notices the incoming object immediately
      if (dragHoverT > 0.25) {
        dragHoverT = 0;
        pet.lookAtPoint(target.x, 0.3, target.z);
      }
    }
  } catch (err) { /* ignore */ }
}, { passive: true });

function releaseDrag(tossV) {
  const b = dragBody;
  dragBody = null;
  dragHoverT = 0;
  if (!b) return;
  b.sleeping = false;
  b.sleepTimer = 0;
  if (tossV) {
    physics.applyImpulse(b, tossV.clone().multiplyScalar(Math.min(1.6, b.mass * 0.55)));
    audio.play('whoosh', { strength: 0.5 });
    // the pet hops over to inspect the tossed object
    pet.inspectBody(b);
  }
}

canvas.addEventListener('pointerup', (e) => {
  const wasDrag = !!dragBody;
  const tap = tapDown;
  tapDown = null;
  if (wasDrag) {
    // throw velocity from the last pointer movement (screen-space → world heuristic)
    let toss = null;
    if (tap && tap.moved) {
      const v = new THREE.Vector3(((e.movementX || 0) / window.innerWidth) * 9, 0, ((e.movementY || 0) / window.innerHeight) * 6);
      if (v.lengthSq() > 0.02) toss = v;
    }
    releaseDrag(toss);
    return;
  }
  if (!tap || battle.active) return;
  const moved = Math.hypot(e.clientX - tap.x, e.clientY - tap.y);
  const dtMs = performance.now() - tap.t;
  if (moved > 10 || dtMs > 450) return;
  if (petAt(e.clientX, e.clientY)) {
    // v5 pet poke: squash-and-stretch bounce + soft pop + a shy little tilt
    pet.poke();
    stopBeg(); // a tap on the pet answers the beg
    return;
  }
  const b = pickBodyAt(e.clientX, e.clientY);
  if (b) {
    // v5 object touch: a small bounce + the pet turns & looks at it
    physics.applyImpulse(b, new THREE.Vector3((Math.random() - 0.5) * 0.6, 1.1, (Math.random() - 0.5) * 0.6));
    audio.play('boing', { pitch: 1.1 + Math.random() * 0.3 });
    effects.burst(new THREE.Vector3(b.pos.x, b.pos.y + b.r, b.pos.z), { count: 3, colors: ['#fff2cf', b.spec.colors?.[0] || '#fff'], speed: 0.5, up: 0.7, size: 0.26, life: 0.4, spread: 0.12 });
    pet.lookAtPoint(b.pos.x, b.pos.y, b.pos.z);
    pet.turnToward(b.pos.x, b.pos.z);
  }
});
canvas.addEventListener('pointercancel', () => {
  tapDown = null;
  releaseDrag(null);
});
canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); glLostCount++; }, false);
canvas.addEventListener('webglcontextrestored', () => {
  // three.js re-creates GL resources, but CanvasTextures need a fresh upload flag
  const refresh = () => {
    scene.traverse((o) => {
      if (!o.material) return;
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      for (const m of mats) {
        if (!m) continue;
        if (m.map) m.map.needsUpdate = true;
        if (m.alphaMap) m.alphaMap.needsUpdate = true;
        m.needsUpdate = true;
      }
    });
  };
  refresh();
  redrawAllCanvasTextures();
  setTimeout(refresh, 120);
  setTimeout(refresh, 400);
}, false);
let glLostCount = 0;

function updateUI() {
  const hasAncestors = pet.ancestors.length > 0;
  ghostBtn.classList.toggle('hidden', !hasAncestors);
  ghostBtn.classList.toggle('active', showGhost);
  eggBtn.classList.toggle('hidden', !(hasAncestors || stage > 0 || physics.bodies.length > 0));
  evolveBtn.classList.toggle('ready', pet.state === 'evolveReady');
  evolveBtn.classList.toggle('dim', pet.state !== 'evolveReady');
  document.body.classList.toggle('in-battle', battle.active);
  document.body.classList.toggle('camera-open', cameraCapture.isOpen());
  if (ai.phase !== 'idle') renderAIStatus(ai);
  // v6 evolve progress ring: 0→3 collected objects as a subtle arc (no numbers); full at ready
  const collected = Math.min(3, observedBodies().length);
  const dash = 131.9;
  const fillRing = document.querySelector('#btn-evolve .ring-fill');
  if (fillRing) {
    const seg = collected >= 3 ? dash : (dash / 3) * collected * 0.94;
    fillRing.style.strokeDashoffset = String(dash - seg);
    if (pet.state === 'evolveReady') fillRing.style.stroke = 'rgba(255, 150, 40, 1)';
    else fillRing.style.stroke = '';
  }
}

/* ------------------------------------------------------------------ resize */
function onResize() {
  const w = window.innerWidth, h = window.innerHeight;
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(w, h);
  semidot.setViewport(w, h, renderer.getPixelRatio());
  CAM_HOME = makeHomeCam();
  if (!battle.active) animateCamera(CAM_HOME.pos, CAM_HOME.target, 0.35);
}
window.addEventListener('resize', onResize);

/* ================================================================== persistence + offline play
   localStorage: objects (analysis + crop dataURL), pose, structure, genome, ancestors, pet state, lastSeenAt.
   On reopen, elapsed time since lastSeenAt is simulated: objects moved, unassembled pile 3+ → assembled structure,
   sleep/mood change, evolve-ready. */
const SAVE_KEY = 'namelessPetV3';
let saveTimer = 0;
let lastSavedAt = 0;
let lastSig = '';

function serializeAnalysis(a) {
  if (!a) return null;
  const out = {};
  for (const k of Object.keys(a)) {
    if (k === '_template') { out[k] = a[k]; continue; }
    if (k.startsWith('_')) continue; // caches (canvases, semidot textures) — rebuilt on load
    const v = a[k];
    if (v === null || typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') out[k] = v;
    else if (k === 'grid' || k === 'silhouettePx') { try { out[k] = JSON.parse(JSON.stringify(v)); } catch (e) { /* skip */ } }
  }
  return out;
}

function serializeGenome(g) {
  if (!g) return null;
  const attachments = (g.attachments || []).map((a) => ({
    slot: a.slot, variant: a.variant ?? 0, scale: a.scale, fingerprint: a.fingerprint, colors: a.colors,
    analysisFp: a.analysis?.fingerprint || a.fingerprint,
  }));
  return {
    seed: g.seed, stage: g.stage, palette: g.palette, body: g.body, morph: g.morph,
    tint: g.tint, tint2: g.tint2, patterns: g.patterns,
    arms: g.arms, patches: g.patches, attachments, eye: g.eye, stats: g.stats,
    sources: g.sources, summary: g.summary, fingerprint: g.fingerprint,
  };
}

function saveState() {
  try {
    const analyses = {};
    const crops = {};
    const masks = {};
    const regAnalysis = (an) => {
      if (!an || !an.fingerprint) return;
      if (!analyses[an.fingerprint]) analyses[an.fingerprint] = serializeAnalysis(an);
      if (an.cropCanvas && !crops[an.fingerprint]) {
        try { crops[an.fingerprint] = an.cropCanvas.toDataURL('image/png'); } catch (e) { /* ignore */ }
      }
      if (an.maskCanvas && !masks[an.fingerprint]) {
        try { masks[an.fingerprint] = an.maskCanvas.toDataURL('image/png'); } catch (e) { /* ignore */ }
      }
    };
    for (const b of physics.bodies) regAnalysis(b.spec.analysis);
    for (const att of pet.genome.attachments || []) regAnalysis(att.analysis);
    for (const g of pet.ancestors) for (const att of g.attachments || []) regAnalysis(att.analysis);

    const specs = physics.bodies.map((b) => ({
      id: b.spec.id,
      source: b.spec.source || 'photo',
      fp: b.spec.analysis?.fingerprint || b.spec.fingerprint,
      pos: [b.pos.x, b.pos.y, b.pos.z],
      quat: [b.quat.x, b.quat.y, b.quat.z, b.quat.w],
      yaw: b.yaw,
      observed: !!b.observed,
      absorbed: !!b.absorbed,
      consumed: !!b.consumed,
      sleeping: !!b.sleeping,
      scale: b.scaleT,
    }));
    const structure = structureList[0] ? {
      type: structureList[0].type,
      x: structureList[0].group.position.x,
      z: structureList[0].group.position.z,
      rotY: structureList[0].group.rotation.y,
    } : null;
    const data = {
      version: 3,
      lastSeenAt: Date.now(),
      generation, stage, builtObservedKey,
      pet: { pos: { x: pet.pos.x, z: pet.pos.z }, yaw: pet.yaw, state: pet.state, brain: pet.brain ? pet.brain.getState() : null },
      genome: serializeGenome(pet.genome),
      ancestors: pet.ancestors.map(serializeGenome),
      specs, structure, analyses, crops, masks,
    };
    localStorage.setItem(SAVE_KEY, JSON.stringify(data));
    lastSavedAt = performance.now();
  } catch (e) { /* quota or privacy mode — ignore */ }
}

function saveSoon() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = 0;
    saveState();
  }, 350);
}

function saveSig() {
  const b = physics.bodies.map((x) => `${x.pos.x.toFixed(1)},${x.pos.z.toFixed(1)},${x.observed ? 1 : 0},${x.absorbed ? 1 : 0}`);
  return `${b.join('|')}#${pet.state}#${stage}#${generation}#${structureList.length}#${pet.genome.summary}#${showGhost ? 1 : 0}`;
}

function saveOnExit() {
  if (window.__skipUnloadSave) return; // test hook: lets verification edit lastSeenAt then reload
  saveState();
}
window.addEventListener('pagehide', saveOnExit);
window.addEventListener('beforeunload', saveOnExit);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') saveOnExit();
});

function loadImg(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('img decode failed'));
    img.src = url;
  });
}

async function restoreSaved() {
  let data = null;
  try {
    const raw = localStorage.getItem(SAVE_KEY);
    if (!raw) return false;
    data = JSON.parse(raw);
  } catch (e) { return false; }
  if (!data || data.version !== 3) return false;

  // rebuild analysis map + crop canvases (+ v3 silhouette mask canvases)
  const crops = data.crops || {};
  const masks = data.masks || {};
  const canvasByFp = {};
  const maskByFp = {};
  await Promise.all(Object.entries(crops).map(async ([fp, url]) => {
    try {
      const img = await loadImg(url);
      const cv = document.createElement('canvas');
      cv.width = img.naturalWidth || img.width || 1;
      cv.height = img.naturalHeight || img.height || 1;
      cv.getContext('2d', { willReadFrequently: true }).drawImage(img, 0, 0);
      canvasByFp[fp] = cv;
    } catch (e) { /* skip */ }
  }));
  await Promise.all(Object.entries(masks).map(async ([fp, url]) => {
    try {
      const img = await loadImg(url);
      const cv = document.createElement('canvas');
      cv.width = img.naturalWidth || img.width || 1;
      cv.height = img.naturalHeight || img.height || 1;
      cv.getContext('2d', { willReadFrequently: true }).drawImage(img, 0, 0);
      maskByFp[fp] = cv;
    } catch (e) { /* skip */ }
  }));
  const analysisMap = {};
  for (const [fp, anScalars] of Object.entries(data.analyses || {})) {
    const an = { ...anScalars };
    if (canvasByFp[fp]) an.cropCanvas = canvasByFp[fp];
    if (maskByFp[fp]) an.maskCanvas = maskByFp[fp];
    // legacy v2 saves: silhouette lived in cropCanvas alpha and there was no mask canvas.
    // v3 needs an opaque (colour-bled) texture + a separate mask canvas → rebuild both here.
    if (!maskByFp[fp] && canvasByFp[fp]) {
      try {
        const cv = canvasByFp[fp];
        const w = cv.width, h = cv.height;
        const ctx = cv.getContext('2d', { willReadFrequently: true });
        const img = ctx.getImageData(0, 0, w, h);
        const maskCv = document.createElement('canvas');
        maskCv.width = w; maskCv.height = h;
        const mctx = maskCv.getContext('2d', { willReadFrequently: true });
        const mimg = mctx.createImageData(w, h);
        let sr = 0, sg = 0, sb = 0, sc = 0;
        for (let i = 0; i < w * h; i++) {
          const k = i * 4;
          const on = img.data[k + 3] >= 128;
          if (on) { sr += img.data[k]; sg += img.data[k + 1]; sb += img.data[k + 2]; sc++; }
          mimg.data[k] = on ? 255 : 0; mimg.data[k + 1] = on ? 255 : 0; mimg.data[k + 2] = on ? 255 : 0; mimg.data[k + 3] = 255;
        }
        mctx.putImageData(mimg, 0, 0);
        const ar = sc ? sr / sc : 200, ag = sc ? sg / sc : 200, ab = sc ? sb / sc : 200;
        for (let pass = 0; pass < 8; pass++) {
          let changed = 0;
          const snap = new Uint8ClampedArray(img.data);
          for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
            const k = (y * w + x) * 4;
            if (snap[k + 3] > 0) continue;
            let r = 0, g = 0, b = 0, c = 0;
            for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
              const xx = x + dx, yy = y + dy;
              if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
              const kk = (yy * w + xx) * 4;
              if (snap[kk + 3] === 0) continue;
              r += snap[kk]; g += snap[kk + 1]; b += snap[kk + 2]; c++;
            }
            if (c) { img.data[k] = r / c; img.data[k + 1] = g / c; img.data[k + 2] = b / c; changed++; }
          }
          if (!changed) break;
        }
        for (let i = 0; i < w * h; i++) {
          const k = i * 4;
          if (img.data[k + 3] === 0) { img.data[k] = ar; img.data[k + 1] = ag; img.data[k + 2] = ab; }
          img.data[k + 3] = 255;
        }
        ctx.putImageData(img, 0, 0);
        an.maskCanvas = maskCv;
      } catch (e) { /* leave legacy analysis; inflate falls back to alpha-derived mask */ }
    }
    analysisMap[fp] = an;
  }

  // objects
  for (const sSp of data.specs || []) {
    const an = analysisMap[sSp.fp];
    if (!an) continue;
    let spec, group;
    try { spec = buildPhotoObject(an, sSp.id, sSp.source || 'photo'); group = spec.build(); } catch (e) { continue; }
    const pos = new THREE.Vector3(...(sSp.pos || [0, 0.35, 0]));
    group.position.copy(pos);
    roomGroup.add(group);
    const body = physics.add(spec, group, pos, new THREE.Vector3());
    body.yaw = sSp.yaw ?? 0;
    if (Array.isArray(sSp.quat) && sSp.quat.length === 4) body.quat.set(sSp.quat[0], sSp.quat[1], sSp.quat[2], sSp.quat[3]);
    body.observed = !!sSp.observed;
    body.absorbed = !!sSp.absorbed;
    body.sleeping = true;
    body.onGround = true;
    body.scaleT = sSp.consumed ? 0 : (sSp.scale ?? 1);
    group.scale.setScalar(1);
    if (sSp.consumed) {
      body.consumed = true;
      group.visible = false;
    }
  }

  // genomes
  const hydrateGenome = (g) => {
    if (!g) return null;
    const out = { ...g };
    out.attachments = (g.attachments || []).map((a) => ({
      slot: a.slot, variant: a.variant ?? 0, scale: a.scale, fingerprint: a.fingerprint, colors: a.colors,
      analysis: analysisMap[a.analysisFp || a.fingerprint] || null,
    }));
    return out;
  };

  generation = data.generation || 1;
  stage = data.stage || 0;
  builtObservedKey = data.builtObservedKey ?? '';
  const genome = hydrateGenome(data.genome) || baseGenome(1);
  pet.buildGenome(genome, 1);
  pet.ancestors = (data.ancestors || []).map(hydrateGenome).filter(Boolean);
  if (data.pet) {
    pet.pos.x = data.pet.pos?.x ?? 0;
    pet.pos.z = data.pet.pos?.z ?? 0;
    pet.yaw = data.pet.yaw ?? 0.15;
  }
  pet.newbornReset();
  if (data.pet && data.pet.brain && pet.brain) {
    const b = data.pet.brain;
    pet.brain.mood = clamp(Number(b.mood) || 0, -1, 1);
    pet.brain.energy = clamp(Number(b.energy) || 0.8, 0, 1);
    pet.brain.curiosity = clamp(Number(b.curiosity) || 0.5, 0, 1);
    pet.brain.boredom = clamp(Number(b.boredom) || 0.1, 0, 1);
  }

  // structure
  if (data.structure && physics.bodies.length >= 3) {
    try {
      structureList = buildStructures(physics.bodies.map((b) => b.spec), pet.genome.palette, roomGroup, [], {
        type: data.structure.type, slot: { x: data.structure.x, z: data.structure.z }, rotY: data.structure.rotY, instant: true,
      });
      const rampStruct = structureList.find((s) => s.ramp);
      physics.ramp = rampStruct ? rampStruct.ramp : null;
      for (const s of structureList) {
        s.onSnap = (part) => {
          audio.play('snap');
          if (part && part.holder) {
            const p = new THREE.Vector3();
            part.holder.getWorldPosition(p);
            effects.burst(p, { count: 3, colors: ['#fff2cf', pet.genome.palette.accent], speed: 0.6, up: 0.8, size: 0.3, life: 0.45, spread: 0.1 });
          }
        };
      }
      builtObservedKey = data.builtObservedKey ?? builtObservedKey;
    } catch (e) { structureList = []; }
  }

  // pet state
  const savedState = data.pet?.state || 'idle';
  if (savedState === 'evolveReady') pet._setState('evolveReady');
  else if (savedState === 'sleep') pet._setState('sleep');
  else pet._setState('idle');

  // ---- offline simulation (time the app was closed: the pet kept playing & building by itself)
  const lastSeenAt = data.lastSeenAt || Date.now();
  const elapsedSec = Math.max(0, (Date.now() - lastSeenAt) / 1000);
  offlineReport = applyOfflineProgress(elapsedSec);
  updateUI();
  saveState();
  return true;
}

function applyOfflineProgress(elapsedSec) {
  const report = {
    elapsed: +elapsedSec.toFixed(1), moved: 0, builtStructure: false,
    petState: pet.state, ready: false, slept: false, applied: false,
  };
  if (elapsedSec < 15) return report;
  report.applied = true;
  const bodies = physics.bodies;
  const specs = bodies.map((b) => b.spec);
  const seedBase = (Math.floor(elapsedSec) * 2654435761 ^ hashString(specs.map((s) => s.fingerprint || s.id).join('|'))) >>> 0;
  const rng = mulberry32(seedBase);

  // objects end up in new places (the pet played with them)
  const placedList = [];
  for (const b of bodies) {
    if (b.consumed) continue;
    let placed = null;
    for (let attempt = 0; attempt < 28; attempt++) {
      const ang = rng() * TAU;
      const rad = 0.75 + rng() * 2.0;
      const x = Math.cos(ang) * rad, z = Math.sin(ang) * rad;
      if (placedList.every((s) => Math.hypot(s.x - x, s.z - z) > s.r + b.r + 0.2)) { placed = { x, z }; break; }
    }
    if (!placed) placed = { x: (rng() - 0.5) * 2.4, z: (rng() - 0.5) * 2.4 };
    placedList.push({ ...placed, r: b.r });
    b.pos.set(placed.x, b.r + 0.01, placed.z);
    b.vel.set(0, 0, 0);
    b.yaw = rng() * TAU;
    b.quat.setFromEuler(new THREE.Euler(0, b.yaw, 0));
    b.sleeping = true;
    b.onGround = true;
    b.scaleT = 1;
    b.group.scale.setScalar(1);
    report.moved++;
  }

  // an unassembled pile of 3+ → the pet built a structure on its own while away
  if (!structureList.length && specs.length >= 3) {
    report.builtStructure = !!rebuildStructures({ instant: true });
  } else if (structureList.length) {
    report.builtStructure = true;
  }

  // mood: long absence → asleep; shorter → pottering about near the objects
  const unabsorbedObserved = observedBodies().length;
  if (elapsedSec > 600) {
    pet._setState('sleep');
    if (pet.brain) { pet.brain.energy = 1; pet.brain.boredom = 0.25; }
    report.slept = true;
  } else {
    pet._setState('idle');
    if (pet.brain) { pet.brain.energy = clamp(0.35 + Math.min(0.6, elapsedSec / 500), 0, 1); pet.brain.boredom = clamp(0.2 + elapsedSec / 600, 0, 0.8); }
    if (bodies.length) {
      const b = bodies[bodies.length - 1];
      const ang = rng() * TAU;
      pet.pos.x = clamp(b.pos.x + Math.cos(ang) * (b.r + 0.75), -2.2, 2.2);
      pet.pos.z = clamp(b.pos.z + Math.sin(ang) * (b.r + 0.75), -2.2, 2.2);
    }
  }

  // observed but not yet evolved → evolve-ready
  if (unabsorbedObserved >= 1) {
    if (pet.state === 'sleep') {
      report.willBeReady = true;
      report.ready = true;
    } else {
      pet._setState('evolveReady');
      report.ready = true;
    }
  }
  report.petState = pet.state;
  return report;
}

/* ------------------------------------------------------------------ main loop */
let last = performance.now();
let elapsed_t = 0;
let fpsAvg = 60;
let greeted = false;

function frame(now) {
  requestAnimationFrame(frame);
  const dt = Math.min(0.05, Math.max(0.001, (now - last) / 1000));
  last = now;
  elapsed += dt;
  elapsed_t += dt;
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
    for (const s of structureList) s.update(dt);
    updateGaze(dt);
    const hadOnboard = !!pet.onboarding;
    pet.update(dt, camera.position);
    if (hadOnboard && !pet.onboarding && cameraBtn) cameraBtn.classList.remove('onboard');
    if (!greeted && elapsed > 0.8) {
      greeted = true;
      pet.squashVel -= 0.9;
      effects.burst(new THREE.Vector3(pet.pos.x, 0.8, pet.pos.z), { count: 6, colors: ['#fff1c4', '#fff'], speed: 0.7, up: 1.0, size: 0.35, life: 0.8 });
      // if we come back after being away, a happy hop follows the wake-up; otherwise a waving hello with the "!"
      if (offlineReport && offlineReport.applied) {
        setTimeout(() => {
          if (battle.active) return;
          if (pet.state === 'sleep') pet.reactVoice('stretch');
          else pet.reactVoice('greet');
          pet.greetCooldown = 0;
          pet.greetWave('return');
        }, 500);
      } else {
        pet.greetWave('welcome');
      }
    }
    for (const g of ancestorGhosts) {
      g.holder.position.y = Math.sin(elapsed * 1.4 + g.phase) * 0.025;
      g.holder.scale.y = 1 + Math.sin(elapsed * 1.4 + g.phase) * 0.012;
      g.holder.rotation.y += dt * 0.12;
    }
    // periodic autosave when anything meaningful changed
    if (now - lastSavedAt > 1500) {
      const sig = saveSig();
      if (sig !== lastSig) {
        lastSig = sig;
        saveState();
      }
    }
  }

  controls.update();
  symbols.update(dt);
  // detached 2D canvases can be hibernated (blanked) by the browser under memory pressure → repaint them from code
  texGuardT += dt;
  if (texGuardT > 2.5) { texGuardT = 0; redrawAllCanvasTextures(); }

  if (shakeAmt > 0.0006) {
    const tt = now * 0.001;
    const sx = (Math.sin(tt * 93.1) + Math.sin(tt * 57.7)) * 0.5 * shakeAmt;
    const sy = (Math.sin(tt * 81.3 + 1.7) + Math.sin(tt * 43.9)) * 0.5 * shakeAmt;
    const sz = Math.sin(tt * 67.1 + 0.6) * 0.4 * shakeAmt;
    camera.position.x += sx; camera.position.y += sy; camera.position.z += sz;
    semidot.render();
    camera.position.x -= sx; camera.position.y -= sy; camera.position.z -= sz;
    shakeAmt *= Math.exp(-7.5 * dt);
  } else {
    semidot.render();
  }
}

/* ------------------------------------------------------------------ debug / test hook */
window.__namelessPet = {
  getState() {
    const bodies = physics.bodies;
    return {
      petState: pet.state,
      ready: pet.state === 'evolveReady',
      voiceActive: pet.voice ? pet.voice.kind : null,
      listening: pet.listening,
      stage,
      generation,
      objectCount: bodies.length,
      observedCount: observedBodies().length,
      photoCount: bodies.filter((b) => b.spec.source === 'photo').length,
      objectIds: bodies.map((b) => b.spec.id),
      objectPositions: bodies.map((b) => ({
        x: +b.pos.x.toFixed(2), z: +b.pos.z.toFixed(2),
        observed: !!b.observed, absorbed: !!b.absorbed,
        foodLike: !!b.spec.foodLike, size: +b.spec.size.toFixed(2),
        loopFrac: b.spec.analysis?.loopFrac, fp: b.spec.fingerprint,
      })),
      structure: structureList.map((s) => ({ type: s.type, parts: s.parts.length, done: s.done, x: +s.group.position.x.toFixed(2), z: +s.group.position.z.toFixed(2) })),
      structuresDone: structureList.length > 0 && structureList.every((s) => s.done),
      genomeSummary: pet.genome.summary,
      genomePalette: pet.genome.palette,
      genomeSeed: pet.genome.seed,
      genomeBody: pet.genome.body,
      genomeMorph: pet.genome.morph || null,
      genomeTint: pet.genome.tint || null,
      genomeTint2: pet.genome.tint2 || null,
      attachments: (pet.genome.attachments || []).map((a) => ({ slot: a.slot, variant: a.variant ?? 0, scale: a.scale, fp: a.fingerprint, color: a.colors?.[0], hasAnalysis: !!a.analysis })),
      attachSlots: pet.creature && pet.creature.attachments ? pet.creature.attachments.map((a) => ({ slot: a.normSlot, variant: a.variant, size: a.size })) : [],
      morphology: pet.creature ? {
        bodyCenterY: +pet.creature.bodyCenterY.toFixed(3), height: +pet.creature.height.toFixed(3),
        bodyVerts: pet.creature.bodyMesh.geometry.attributes.position.count,
        tintFade: +pet.tintFade.toFixed(2), flatShading: pet.creature.bodyMat.flatShading,
        widthHeightRatio: (() => { const g = pet.creature.bodyMesh.geometry; g.computeBoundingBox(); const s = new THREE.Vector3(); g.boundingBox.getSize(s); return +(s.x / s.y).toFixed(3); })(),
      } : null,
      onboarding: pet.onboarding ? { active: true, t: +pet.onboarding.t.toFixed(2), dur: pet.onboarding.dur, waves: pet.onboarding.waves } : { active: false },
      onboardBtnClass: !!(cameraBtn && cameraBtn.classList.contains('onboard')),
      cradle: restCradle ? { x: restCradle.group.position.x, z: restCradle.group.position.z, w: restCradle.width, h: restCradle.height } : null,
      absorbActive: !!absorbFx,
      ancestors: pet.ancestors.length,
      ghostVisible: ghostGroup.visible,
      battle: battle.getSummary(),
      camera: cameraCapture.getDebug(),
      voice: voice.getDebug(),
      lastVoice: lastVoiceResult,
      voiceLog: pet.voiceLog.slice(-4),
      offline: offlineReport,
      face: pet.creature && pet.creature.face && pet.creature.face.p ? {
        expr: pet.creature.face.p.expr, lookX: +pet.creature.face.p.lookX.toFixed(2), lookY: +pet.creature.face.p.lookY.toFixed(2),
        lookGain: +pet.creature.face.p.lookGain.toFixed(2), eyeOpen: +pet.creature.face.p.eyeOpen.toFixed(2), draws: pet.creature.face.drawCount,
      } : null,
      greet: pet.greet ? { active: true, t: +pet.greet.t.toFixed(2), reason: pet.greet.reason } : { active: false, log: pet.greetLog.slice(-4) },
      greetLog: pet.greetLog.slice(-6),
      bangVisible: !!(pet.bang && pet.bang.visible),
      gaze: {
        active: gaze.active, source: gaze.source, x: +gaze.x.toFixed(2), y: +gaze.y.toFixed(2),
        cam: gazeCam.getState(), pointerSeen: pointer.seen,
      },
      hp: battle.active ? battle.getHp() : null,
      glLost: glLostCount,
      sound: audio.enabled,
      pixelMode: semidot.getInfo(),
      semidot: semidot.getInfo(),
      ai: aiDebug(),
      trait: pet.trait ? { id: pet.trait.id, name: pet.trait.name } : null,
      brain: pet.brain ? pet.brain.getState() : null,
      cradleStage: pet.state === 'cradle' && pet.phase ? pet.phase.stage : null,
      petBaseY: +pet.baseY.toFixed(3),
      symbols: { active: symbols.items.length, kinds: symbols.items.map((i) => i.kind) },
      dust: { active: effects.dustP.length },
      hopY: +pet.hopY.toFixed(3),
      bg: BG_COLOR, outline: OUTLINE_COLOR,
      objectModes: bodies.map((b) => ({
        id: b.spec.id, template: b.spec.template || b.spec._template || null, aiLabel: b.spec.aiLabel || null,
        aiScore: b.spec.aiScore ?? null, templateSource: b.spec.templateSource || null, cutoutMode: b.spec.cutoutMode || null,
        colorLayer: b.group.children.length ? b.group.children[0].layers.mask : null,
      })),
      beg: pet.state === 'beg' ? { active: true, t: +pet.stateT.toFixed(2), reason: pet.phase?.reason || null, stage: pet.phase?.stage || null } : { active: false },
      fps: +fpsAvg.toFixed(1),
      cam: camera.position.toArray().map((v) => +v.toFixed(2)),
      petPos: { x: +pet.pos.x.toFixed(2), z: +pet.pos.z.toFixed(2) },
      savedAt: lastSavedAt ? 1 : 0,
    };
  },
  _pet: pet, _physics: physics, _battle: battle, _scene: scene, _floor: floor, _sun: sun,
  _camera: camera, _controls: controls, _renderer: renderer, _cameraCapture: cameraCapture, _voice: voice,
  _gazeCam: gazeCam, _gaze: gaze, _pointer: pointer, _semidot: semidot, _symbols: symbols, _restCradle: restCradle,
  _ai: ai, _replaceAI: replaceObjectAfterAI, _rebuildBody: rebuildBodyWithAnalysis,
  _begControl: (on) => { begArmed = !!on; if (!on) stopBeg(); },
  _save: saveState, _deriveGenome: deriveGenome, _baseGenome: baseGenome,
  _isGlLost: () => renderer.getContext().isContextLost(),
  _setCam(pos, tgt, lock = true) {
    camera.position.set(pos[0], pos[1], pos[2]);
    controls.target.set(tgt[0], tgt[1], tgt[2]);
    controls.update();
    panTarget.cur.copy(controls.target);
    panTarget.prev.copy(controls.target);
    camAnim = null;
    focusLock = !!lock;
  },
};

/* ------------------------------------------------------------------ boot */
(async function boot() {
  semidot.setViewport(window.innerWidth, window.innerHeight, renderer.getPixelRatio());
  updateMicUI();
  let restored = false;
  try { restored = await restoreSaved(); } catch (e) { console.warn('restore failed', e); }
  if (!restored) {
    offlineReport = null;
    // fresh start: clean ivory baby
    pet.buildGenome(baseGenome((Date.now() % 100000) + 3), 1);
  }
  lastSig = saveSig();
  updateUI();
  if (physics.bodies.length === 0) startOnboarding();
  requestAnimationFrame(frame);
  saveSoon();
})();
