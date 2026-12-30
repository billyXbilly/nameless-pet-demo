import './style.css';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { clamp, lerp, easeInOutQuad, easeOutCubic, easeOutBack, TAU, makeCanvasTexture } from './utils.js';
import { PhysicsWorld } from './physics.js';
import { Effects } from './effects.js';
import { ToyAudio } from './audio.js';
import { Pet } from './pet.js';
import { SumoBattle } from './battle.js';
import { buildStructures, disposeStructures } from './structures.js';
import { TRAY_ITEMS, getTrayItem, buildObjectMesh, buildPhotoObject } from './objects.js';
import { analyzePhoto } from './photo.js';
import { baseGenome, deriveGenome, buildCreature } from './genome.js';

/* ------------------------------------------------------------------ renderer / scene */
const canvas = document.getElementById('scene');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.02;

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(40, window.innerWidth / window.innerHeight, 0.1, 80);
const CAM_BATTLE = { pos: new THREE.Vector3(0, 3.15, 5.9), target: new THREE.Vector3(0, 0.5, 0) };
function makeHomeCam() {
  const aspect = window.innerWidth / Math.max(1, window.innerHeight);
  if (aspect < 0.8) return { pos: new THREE.Vector3(0.15, 2.75, 6.25), target: new THREE.Vector3(0, 0.45, 0) };
  if (aspect < 1.15) return { pos: new THREE.Vector3(0.25, 2.5, 5.5), target: new THREE.Vector3(0, 0.5, 0) };
  return { pos: new THREE.Vector3(0.3, 2.55, 5.8), target: new THREE.Vector3(0.05, 0.5, 0) };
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

/* ------------------------------------------------------------------ warm studio floor & lights */
function floorTexture() {
  return makeCanvasTexture(512, 512, (ctx, w, h) => {
    const g = ctx.createRadialGradient(w * 0.5, h * 0.48, w * 0.05, w * 0.5, h * 0.5, w * 0.5);
    g.addColorStop(0, '#f6edde');
    g.addColorStop(0.55, '#efe0cb');
    g.addColorStop(1, '#e6d2b8');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
    // faint paper grain
    for (let i = 0; i < 2600; i++) {
      const x = Math.random() * w, y = Math.random() * h;
      ctx.fillStyle = Math.random() < 0.5 ? 'rgba(255,255,255,0.05)' : 'rgba(160,130,95,0.04)';
      ctx.fillRect(x, y, 1.5, 1.5);
    }
  });
}
const floor = new THREE.Mesh(
  new THREE.CircleGeometry(16, 72),
  new THREE.MeshStandardMaterial({ map: floorTexture(), roughness: 1, metalness: 0 })
);
floor.rotation.x = -Math.PI / 2;
floor.receiveShadow = true;
scene.add(floor);

const hemi = new THREE.HemisphereLight('#fff4e4', '#c7ae93', 0.85);
scene.add(hemi);
const sun = new THREE.DirectionalLight('#fff0d8', 2.35);
sun.position.set(4.2, 8.5, 4.5);
sun.castShadow = true;
sun.shadow.mapSize.set(window.innerWidth < 800 ? 1024 : 2048, window.innerWidth < 800 ? 1024 : 2048);
sun.shadow.camera.left = -6.5; sun.shadow.camera.right = 6.5;
sun.shadow.camera.top = 6.5; sun.shadow.camera.bottom = -6.5;
sun.shadow.camera.near = 1; sun.shadow.camera.far = 24;
sun.shadow.bias = -0.0004;
sun.shadow.normalBias = 0.02;
scene.add(sun);
const fill = new THREE.DirectionalLight('#ffe4c4', 0.38);
fill.position.set(-5, 3.5, -4);
scene.add(fill);

const roomGroup = new THREE.Group();
scene.add(roomGroup);

/* ------------------------------------------------------------------ systems */
const audio = new ToyAudio();
const effects = new Effects(scene);
const physics = new PhysicsWorld();
physics.onImpact = (body, strength, kind) => {
  const s = clamp(strength / 5, 0.25, 1.25);
  if (kind === 'ground') audio.play('plop', { strength: s });
  else audio.play('plop', { strength: s * 0.8 });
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
scene.add(ghostGroup);
let elapsed = 0;
let photoBusy = false;

function observedBodies() { return physics.bodies.filter((b) => b.observed); }
function observedKey() { return observedBodies().map((b) => b.uid).sort((a, b) => a - b).join(','); }

/* ------------------------------------------------------------------ pet */
const pet = new Pet({
  scene, effects, audio, physics,
  hooks: {
    canBuild: () => observedBodies().length >= 3 && observedKey() !== builtObservedKey,
    requestStructures: () => rebuildStructures(),
    getStructureCenter: () => {
      const s = structureList[0];
      if (!s) return null;
      return new THREE.Vector3(s.group.position.x, 0.75, s.group.position.z);
    },
    getPlayStructure: () => {
      if (!structureList.length) return null;
      // alternate which structure is played first
      const idx = (stage + generation) % structureList.length;
      return structureList[idx];
    },
    isReady: () => observedBodies().length >= 3,
    onObserved: () => { updateUI(); },
    onReadyChange: (ready) => { evolveBtn.classList.toggle('ready', ready); updateUI(); },
    onEvolved: (genome) => {
      audio.play('sparkle');
      refreshGhosts();
      updateUI();
    },
  },
});
const startSeed = (Date.now() % 100000) + 3;
pet.buildGenome(baseGenome(startSeed, null), 1);
pet.getCameraPos = () => camera.position.clone();

function rebuildStructures() {
  if (structureList.length) {
    physics.ramp = null;
    disposeStructures(structureList, roomGroup);
    structureList = [];
  }
  const specs = physics.bodies.map((b) => b.spec);
  if (!specs.length) return false;
  const bodySpots = physics.bodies.map((b) => ({ x: b.pos.x, z: b.pos.z, r: b.r }));
  structureList = buildStructures(specs, pet.genome.palette, roomGroup, bodySpots);
  for (const s of structureList) {
    s.onSnap = (part) => {
      audio.play('snap');
      if (part && part.mesh) {
        const p = new THREE.Vector3();
        part.mesh.getWorldPosition(p);
        effects.burst(p, { count: 3, colors: ['#fff2cf', pet.genome.palette.accent], speed: 0.6, up: 0.8, size: 0.3, life: 0.45, spread: 0.1 });
      }
    };
  }
  const rail = structureList.find((s) => s.type === 'rail');
  physics.ramp = rail ? rail.ramp : null;
  builtObservedKey = observedKey();
  audio.play('chime');
  updateUI();
  return structureList.length > 0;
}

/* ------------------------------------------------------------------ battle */
const battle = new SumoBattle({
  scene, effects, audio,
  hooks: {
    onEnter: () => {
      roomGroup.visible = false;
      pet.root.visible = false;
      ghostGroup.visible = false;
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
      updateUI();
    },
    onResult: () => { updateUI(); },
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

// gently pan the view (keeping the user's orbit angle & zoom) toward the structure being built / played
function updateFocusPan(dt) {
  if (battle.active || camAnim) return;
  const home = new THREE.Vector3(0.05, 0.5, 0);
  let desired = home;
  const st = pet.state;
  if (['idea', 'buildWatch', 'play'].includes(st) && structureList.length) {
    const idx = (stage + generation) % structureList.length;
    const s = structureList[idx];
    desired = new THREE.Vector3(s.group.position.x * 0.78, 0.45, s.group.position.z * 0.78);
  } else {
    // when the pet has wandered off (or just played on a structure), keep it in frame — especially on narrow phones
    const pr = Math.hypot(pet.pos.x, pet.pos.z);
    if (pr > 0.75) {
      const k = Math.min(0.82, (pr - 0.3) / pr);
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

/* ------------------------------------------------------------------ spawning objects */
function pickDropSpot(r, radius = 1.55) {
  let best = null, bestScore = -1e9;
  for (let i = 0; i < 14; i++) {
    const ang = Math.random() * TAU;
    const d = 0.55 + Math.random() * radius;
    const x = pet.pos.x + Math.sin(ang) * d;
    const z = pet.pos.z + Math.cos(ang) * d;
    if (Math.hypot(x, z) > 3.3) continue;
    let minD = 99;
    for (const b of physics.bodies) minD = Math.min(minD, Math.hypot(b.pos.x - x, b.pos.z - z) - (b.r + r));
    for (const s of structureList) minD = Math.min(minD, Math.hypot(s.group.position.x - x, s.group.position.z - z) - 1.2);
    minD = Math.min(minD, Math.hypot(x, z) - 1.15);
    // slightly avoid dropping right in front of the camera where objects block the view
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
  body.yaw = spec.source === 'photo' ? (Math.random() - 0.5) * 0.3 : (Math.random() - 0.5) * 1.8;
  if (!body.upright) body.quat.setFromEuler(new THREE.Euler(0, body.yaw, 0));
  body.group.scale.setScalar(0.01);
  body.group.position.copy(body.pos);
  audio.play('whoosh');
  pet.onBodyDropped(body);
  updateUI();
  return body;
}

function dropTrayItem(id) {
  audio.unlock();
  if (battle.active) return;
  const item = getTrayItem(id);
  if (!item) return;
  const group = buildObjectMesh(item, (Math.random() * 1e9) >>> 0);
  spawnObject({ ...item }, group);
}

async function handlePhotoFile(file) {
  if (!file || photoBusy || battle.active) return;
  photoBusy = true;
  audio.unlock();
  try {
    const analysis = await analyzePhoto(file);
    const spec = buildPhotoObject(analysis, 'photo-' + Date.now());
    const group = spec.build();
    spawnObject(spec, group);
  } catch (err) {
    console.warn('photo analysis failed', err);
  } finally {
    photoBusy = false;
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
  const specs = physics.bodies.map((b) => b.spec);
  const nextStage = stage + 1;
  const nextGenome = deriveGenome(specs, {
    stage: nextStage,
    seed: (((Date.now() & 0xffffff) ^ (nextStage * 2654435761)) >>> 0),
  });
  pet.ancestors.push(pet.genome);
  if (pet.ancestors.length > 4) pet.ancestors.shift();
  stage = nextStage;
  builtObservedKey = observedKey();
  pet.startEvolve(nextGenome);
  updateUI();
}

function nextGeneration() {
  audio.unlock();
  if (battle.active) return;
  if (pet.state === 'evolveCharge') return;
  const prevGenome = pet.genome;
  physics.clear();
  if (structureList.length) {
    physics.ramp = null;
    disposeStructures(structureList, roomGroup);
    structureList = [];
  }
  builtObservedKey = '';
  generation += 1;
  stage = 0;
  const baby = baseGenome(((Date.now() & 0xffffff) + generation * 7919) >>> 0, prevGenome);
  pet.resetFor(baby);
  evolveBtn.classList.remove('ready');
  audio.play('sparkle');
  audio.play('happy');
  effects.ring(new THREE.Vector3(0, 0.04, 0), { color: '#fff1c4', from: 0.3, to: 3.0, dur: 0.9, opacity: 0.85 });
  effects.burst(new THREE.Vector3(0, 0.7, 0), { count: 24, colors: [baby.palette.main, baby.palette.secondary, baby.palette.accent, '#fff'], speed: 1.8, up: 2.0, size: 0.5, life: 1.1, spread: 0.35 });
  refreshGhosts();
  updateUI();
}

/* ------------------------------------------------------------------ ancestor ghosts */
function clearGhosts() {
  for (const g of ghostGroup.children.slice()) {
    ghostGroup.remove(g);
    g.traverse((o) => {
      if (o.isMesh) {
        if (o.geometry) o.geometry.dispose();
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
    new THREE.Vector3(-1.35, 0, 0.3), new THREE.Vector3(1.35, 0, 0.35),
    new THREE.Vector3(-0.95, 0, -1.25), new THREE.Vector3(0.95, 0, -1.25),
  ];
  pet.ancestors.slice(-4).forEach((genome, i) => {
    const c = buildCreature(genome);
    const holder = new THREE.Group();
    holder.add(c.group);
    const spot = spots[i % spots.length];
    holder.position.copy(spot);
    holder.rotation.y = Math.atan2(-spot.x, -spot.z) * 0.7;
    c.group.position.y = c.bodyCenterY;
    c.group.position.z = 0;
    holder.traverse((o) => {
      if (o.isMesh) {
        o.castShadow = false;
        o.receiveShadow = false;
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        mats.forEach((m) => {
          m.transparent = true;
          m.opacity = 0.34;
          m.depthWrite = false;
          if (m.color) m.color.lerp(new THREE.Color('#dbe7ef'), 0.55);
          if (m.emissive) { m.emissive.set('#c7d8e4'); m.emissiveIntensity = 0.25; }
        });
      }
    });
    // eyes open, eyes slightly closed
    c.eyes.left.holder.scale.set(1, 0.55, 1);
    c.eyes.right.holder.scale.set(1, 0.55, 1);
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

/* ------------------------------------------------------------------ UI wiring */
const evolveBtn = document.getElementById('btn-evolve');
const battleBtn = document.getElementById('btn-battle');
const soundBtn = document.getElementById('btn-sound');
const ghostBtn = document.getElementById('btn-history');
const eggBtn = document.getElementById('btn-generation');
const photoInput = document.getElementById('photo-input');
const tray = document.getElementById('tray');

const ICONS = {
  soundOn: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9.5v5h3.2L12 18.5v-13L7.2 9.5H4z"/><path d="M15.5 9a4.2 4.2 0 0 1 0 6"/><path d="M18 6.5a7.6 7.6 0 0 1 0 11"/></svg>',
  soundOff: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9.5v5h3.2L12 18.5v-13L7.2 9.5H4z"/><path d="M16 9.5l5 5"/><path d="M21 9.5l-5 5"/></svg>',
};

soundBtn.innerHTML = ICONS.soundOn;
soundBtn.addEventListener('click', () => {
  audio.unlock();
  const on = audio.toggle();
  soundBtn.innerHTML = on ? ICONS.soundOn : ICONS.soundOff;
  soundBtn.classList.toggle('off', !on);
  if (on) audio.play('pop');
});

tray.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-item]');
  if (!btn) return;
  dropTrayItem(btn.dataset.item);
});

photoInput.addEventListener('change', () => {
  const f = photoInput.files && photoInput.files[0];
  if (f) handlePhotoFile(f);
  photoInput.value = '';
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

// tapping the 3D scene gently wakes a sleeping pet
canvas.addEventListener('pointerdown', () => { audio.unlock(); pet.wake(); }, { passive: true });
// let three.js restore its GL resources automatically if the context is ever lost (e.g. backgrounded phone)
canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); }, false);

function updateUI() {
  const hasAncestors = pet.ancestors.length > 0;
  ghostBtn.classList.toggle('hidden', !hasAncestors);
  ghostBtn.classList.toggle('active', showGhost);
  eggBtn.classList.toggle('hidden', !(hasAncestors || stage > 0 || physics.bodies.length > 0));
  evolveBtn.classList.toggle('ready', pet.state === 'evolveReady');
  evolveBtn.classList.toggle('dim', pet.state !== 'evolveReady');
  document.body.classList.toggle('in-battle', battle.active);
}

/* ------------------------------------------------------------------ resize */
function onResize() {
  const w = window.innerWidth, h = window.innerHeight;
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(w, h);
  CAM_HOME = makeHomeCam();
  if (!battle.active) {
    animateCamera(CAM_HOME.pos, CAM_HOME.target, 0.35);
  }
}
window.addEventListener('resize', onResize);

/* ------------------------------------------------------------------ main loop */
let last = performance.now();
let frameCount = 0;
let fpsAvg = 60;
let greeted = false;

function frame(now) {
  requestAnimationFrame(frame);
  const dt = Math.min(0.05, Math.max(0.001, (now - last) / 1000));
  last = now;
  elapsed += dt;
  frameCount++;
  fpsAvg = fpsAvg * 0.95 + (1 / dt) * 0.05;

  updateCameraAnim(dt);
  updateFocusPan(dt);
  effects.update(dt);

  if (battle.active) {
    battle.update(dt);
  } else {
    physics.update(dt);
    // pop-in scale + gentle hover for freshly dropped objects
    for (const b of physics.bodies) {
      if (b.scaleT < 1) {
        b.scaleT = Math.min(1, b.scaleT + dt / 0.22);
        b.group.scale.setScalar(Math.max(0.01, easeOutBack(b.scaleT)));
        if (b.scaleT >= 1) b.group.scale.setScalar(1);
      }
    }
    for (const s of structureList) s.update(dt);
    pet.update(dt, camera.position);
    if (!greeted && elapsed > 0.8) {
      greeted = true;
      pet.squashVel -= 0.9;
      effects.burst(new THREE.Vector3(pet.pos.x, 0.8, pet.pos.z), { count: 6, colors: ['#fff1c4', '#fff'], speed: 0.7, up: 1.0, size: 0.35, life: 0.8 });
    }
    // ghosts bob gently
    for (const g of ancestorGhosts) {
      g.holder.position.y = Math.sin(elapsed * 1.4 + g.phase) * 0.025;
      g.holder.scale.y = 1 + Math.sin(elapsed * 1.4 + g.phase) * 0.012;
      g.holder.rotation.y += dt * 0.12;
    }
  }

  controls.update();
  renderer.render(scene, camera);
}
requestAnimationFrame(frame);
updateUI();

/* ------------------------------------------------------------------ debug / test hook */
window.__namelessPet = {
  getState() {
    const bodies = physics.bodies;
    return {
      petState: pet.state,
      ready: pet.state === 'evolveReady',
      stage,
      generation,
      objectCount: bodies.length,
      observedCount: bodies.filter((b) => b.observed).length,
      photoCount: bodies.filter((b) => b.spec.source === 'photo').length,
      objectIds: bodies.map((b) => b.spec.id),
      structureTypes: structureList.map((s) => s.type),
      structuresDone: structureList.length > 0 && structureList.every((s) => s.done),
      genomeSummary: pet.genome.summary,
      genomePalette: pet.genome.palette,
      genomeSeed: pet.genome.seed,
      genomeTraits: pet.genome.traits,
      genomeStats: pet.genome.stats,
      bodyScale: pet.genome.body,
      ancestors: pet.ancestors.length,
      ghostVisible: ghostGroup.visible,
      battle: battle.getSummary(),
      sound: audio.enabled,
      fps: +fpsAvg.toFixed(1),
      camera: camera.position.toArray().map((v) => +v.toFixed(2)),
      canvas: { w: renderer.domElement.width, h: renderer.domElement.height },
      petPos: { x: +pet.pos.x.toFixed(2), z: +pet.pos.z.toFixed(2) },
    };
  },
  // exposed for the automated verification script only
  _pet: pet, _physics: physics, _battle: battle, _scene: scene, _floor: floor, _sun: sun, _camera: camera, _controls: controls, _renderer: renderer,
};
