import * as THREE from 'three';
import {
  clamp, lerp, damp, easeOutCubic, easeOutBack, angleLerp, mulberry32, TAU,
} from './utils.js';
import { buildCreature, randomGenome } from './genome.js';
import { matteMat } from './clay.js';
import { registerCanvasRedraw } from './utils.js';

/* ==================================================================
   1:1 sumo battle — back-and-forth sumo, grotesque splatter twist.
   · early: ring cushion keeps both in the ring while they push, dash, dodge, counter, tumble
   · late (~10.5 s, v8.4): the ring slowly shrinks until someone is shoved off; HP also runs out
   · strong hits: hit-stop, camera shake, heavy thud, soft clay chips + star sparkles + dust puffs
     (v8.1: the old crimson gore was toned down to cute pastel clay crumbs & blush marks)
   · knockout: big recoil, particles, X / unfocused eyes, sprawled on the white floor
   HP bars + name tags + winner call-out live in the DOM overlay (app.js) — the pet itself still never speaks.
================================================================== */
const PLATFORM_Y = 0.1;
const PLATFORM_R = 2.5;
const RING_R = 2.42;
const K = 170, C = 11;

const CFG = {
  // v8.4 (Mash P1 #5): snappier round — early ring phase ~10.5 s (was 16 s), faster shrink, heavier hits,
  // so a whole round from Battle tap to winner call-out lands around 14–17 s at 60 fps.
  ringShrinkStart: 10.5,
  ringShrinkRate: 0.15,
  ringMin: 0.8,
  dashDur: 0.27,
  windupMin: 0.15,
  windupMax: 0.26,
  hardTimeout: 26,
  hpFloorTime: 10.5,     // hit points cannot reach 0 before the early back-and-forth is over
  damageScale: 1.85,     // heavier hits (same hit-stop feel) so HP actually runs out around the ring phase
  bumpScale: 1.4,
  bodyBound: 0.90,       // v8.6: early ring cushion keeps body centres inside 0.90×ringR (was 0.93) — no overhang at the lip
  outMaxR: 2.7,          // v8.6: knock-out slide is capped at this floor radius (still past the 2.5 platform edge) so the
                         // tumbling loser stays inside the portrait battle frame (≥ ~15px conservative margin) instead
                         // of sliding up to radius 4–8 off-screen
};

function makeFighterVisual(genome) {
  const root = new THREE.Group();
  const squashG = new THREE.Group();
  const pivotG = new THREE.Group();
  root.add(squashG);
  squashG.add(pivotG);
  const c = buildCreature(genome);
  pivotG.position.y = c.bodyCenterY;
  pivotG.add(c.group);
  return { root, squashG, pivotG, c };
}

function makeSplatTexture(seed) {
  const cv = document.createElement('canvas');
  cv.width = 128; cv.height = 128;
  const ctx = cv.getContext('2d');
  const rngMul = (r) => { let x = r >>> 0; return () => { x = (x + 0x6D2B79F5) >>> 0; let t = Math.imul(x ^ (x >>> 15), 1 | x); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; };
  const paint = () => {
  const rng = rngMul(seed);
  ctx.clearRect(0, 0, 128, 128);
  // v8.1: cute clay crumbs & star sprinkles (was crimson blood splat)
  const cols = ['#EFE0C8', '#E7D3B6', '#F7EFE0'];
  const blobs = 3 + Math.floor(rng() * 3);
  for (let i = 0; i < blobs; i++) {
    const ang = rng() * TAU;
    const r = i === 0 ? 0 : 12 + rng() * 20;
    const cx = 64 + Math.cos(ang) * r, cy = 64 + Math.sin(ang) * r;
    const rad = i === 0 ? 15 + rng() * 6 : 6 + rng() * 8;
    ctx.fillStyle = cols[Math.floor(rng() * cols.length)];
    ctx.beginPath();
    for (let k = 0; k <= 10; k++) {
      const a = (k / 10) * TAU;
      const rr = rad * (0.78 + rng() * 0.36);
      const x = cx + Math.cos(a) * rr, y = cy + Math.sin(a) * rr;
      if (k === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.closePath();
    ctx.fill();
  }
  // tiny 4-point stars around the crumbs
  const star = (cx, cy, R) => {
    ctx.beginPath();
    for (let k = 0; k < 8; k++) {
      const a = (k / 8) * TAU - Math.PI / 2, rr = k % 2 === 0 ? R : R * 0.34;
      const x = cx + Math.cos(a) * rr, y = cy + Math.sin(a) * rr;
      if (k === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.closePath(); ctx.fill();
  };
  for (let i = 0; i < 7; i++) {
    const ang = rng() * TAU;
    const r = 26 + rng() * 34;
    const cx = 64 + Math.cos(ang) * r, cy = 64 + Math.sin(ang) * r;
    ctx.fillStyle = i % 3 === 0 ? '#FFE38F' : cols[Math.floor(rng() * cols.length)];
    star(cx, cy, 3 + rng() * 5);
  }
  };
  paint();
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  registerCanvasRedraw(() => { paint(); tex.needsUpdate = true; });
  return tex;
}

/* ---------------------------------------------------------------- ink droplets + persistent decals */
function makeDropletGeometry(r) {
  // smooth teardrop: sphere with the upper half gently tapered to a rounded tip
  const geo = new THREE.SphereGeometry(r, 22, 16);
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    const ny = clamp(y / r, -1, 1);
    const up = Math.max(0, ny);
    const taper = 1 - 0.62 * Math.pow(up, 1.6);
    pos.setXYZ(i, x * taper, y * (1 + 0.18 * up), z * taper);
  }
  geo.computeVertexNormals();
  return geo;
}

class InkFX {
  constructor(scene) {
    this.scene = scene;
    this.maxDrops = 96;
    // v4: smooth high-segment teardrop droplets (round bottom, soft tapered tip) instead of faceted icosahedrons
    const geo = makeDropletGeometry(0.034);
    const mat = matteMat({ color: '#EBD9BC' });   // v8.1 soft clay chip colour (set per hit)
    this.mesh = new THREE.InstancedMesh(geo, mat, this.maxDrops);
    this.mesh.frustumCulled = false;
    this.dummy = new THREE.Object3D();
    this.drops = [];
    for (let i = 0; i < this.maxDrops; i++) {
      this.drops.push({ alive: false, pos: new THREE.Vector3(), vel: new THREE.Vector3(), life: 0, maxLife: 1, size: 1 });
    }
    scene.add(this.mesh);
    this._zeroAll();

    this.splatTextures = [makeSplatTexture(11), makeSplatTexture(23), makeSplatTexture(37), makeSplatTexture(59)];
    this.decalGroup = new THREE.Group();
    this.decalGroup.visible = false;
    scene.add(this.decalGroup);
    this.maxDecals = 46;
    this.decals = [];
    const decalGeo = new THREE.PlaneGeometry(1, 1);
    for (let i = 0; i < this.maxDecals; i++) {
      const m = new THREE.Mesh(decalGeo, new THREE.MeshBasicMaterial({
        map: this.splatTextures[i % 4], transparent: true, depthWrite: false, opacity: 0.62,
        polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
      }));
      m.rotation.x = -Math.PI / 2;
      m.visible = false;
      this.decalGroup.add(m);
      this.decals.push(m);
    }
    this.decalIdx = 0;
  }

  reset() {
    for (const d of this.drops) d.alive = false;
    this._zeroAll();
    for (const m of this.decals) m.visible = false;
    this.decalIdx = 0;
    this.decalGroup.visible = false;
  }

  _zeroAll() {
    this.dummy.position.set(0, -50, 0);
    this.dummy.scale.setScalar(0.0001);
    this.dummy.rotation.set(0, 0, 0);
    this.dummy.updateMatrix();
    for (let i = 0; i < this.maxDrops; i++) this.mesh.setMatrixAt(i, this.dummy.matrix);
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  splat(pos, dir, count = 12, power = 1, tint = null) {
    if (tint) this.mesh.material.color.set(tint);
    let spawned = 0;
    for (let i = 0; i < this.maxDrops && spawned < count; i++) {
      const d = this.drops[i];
      if (d.alive) continue;
      d.alive = true; d.life = 0; d.maxLife = 0.5 + Math.random() * 0.55;
      d.pos.copy(pos);
      const a = Math.random() * TAU;
      const el = 0.25 + Math.random() * 0.9;
      const sp = (1.4 + Math.random() * 2.4) * power;
      d.vel.set(Math.cos(a) * sp * 0.7 + dir.x * sp * 0.6, Math.sin(el) * sp * 0.9 + 1.0, Math.sin(a) * sp * 0.7 + dir.z * sp * 0.6);
      d.size = 0.6 + Math.random() * 1.35;
      spawned++;
    }
  }

  addDecal(x, z, scale, onFloor) {
    const m = this.decals[this.decalIdx % this.maxDecals];
    this.decalIdx++;
    m.material.map = this.splatTextures[Math.floor(Math.random() * this.splatTextures.length)];
    const cd = Math.hypot(x, z);
    const floor = onFloor || cd > PLATFORM_R;
    m.position.set(x, (floor ? 0.012 : PLATFORM_Y + 0.015) + (this.decalIdx % 9) * 0.0006, z);
    m.scale.setScalar(scale);
    m.rotation.z = Math.random() * TAU;
    m.visible = true;
    this.decalGroup.visible = true;
  }

  update(dt) {
    let dirty = false;
    for (let i = 0; i < this.maxDrops; i++) {
      const d = this.drops[i];
      if (!d.alive) continue;
      d.life += dt;
      d.vel.y -= 11 * dt;
      d.pos.addScaledVector(d.vel, dt);
      const cd = Math.hypot(d.pos.x, d.pos.z);
      const floorY = cd <= PLATFORM_R ? PLATFORM_Y + 0.03 : 0.03;
      if (d.pos.y <= floorY) {
        d.alive = false;
        if (Math.random() < 0.55) this.addDecal(d.pos.x, d.pos.z, 0.16 + d.size * 0.1, cd > PLATFORM_R);
      } else if (d.life > d.maxLife) {
        d.alive = false;
      }
      if (d.alive) {
        this.dummy.position.copy(d.pos);
        this.dummy.scale.setScalar(d.size * 1.35);
        this.dummy.rotation.set(d.life * 3, d.life * 2, 0);
      } else {
        this.dummy.position.set(0, -50, 0);
        this.dummy.scale.setScalar(0.0001);
        this.dummy.rotation.set(0, 0, 0);
      }
      this.dummy.updateMatrix();
      this.mesh.setMatrixAt(i, this.dummy.matrix);
      dirty = true;
    }
    if (dirty) this.mesh.instanceMatrix.needsUpdate = true;
  }
}

class Fighter {
  constructor(genome, side, effects) {
    this.genome = genome;
    this.side = side; // -1 left, +1 right
    this.visual = makeFighterVisual(genome);
    this.effects = effects;
    this.stats = genome.stats;
    this.r = Math.max(0.4, this.visual.c.colliderR);
    this.mass = this.stats.mass;
    this.invMass = 1 / this.mass;
    this.bounce = this.stats.bounce;
    this.speed = this.stats.speed;
    this.reach = this.stats.reach;
    this.wobble = this.stats.wobble;
    this.power = this.stats.power;
    this.maxSpeed = 1.9 + this.speed * 1.15;
    this.accel = 3.6 + this.speed * 1.7;
    this.x = side * 1.45; this.z = 0;
    this.vx = 0; this.vz = 0;
    this.y = PLATFORM_Y;
    this.vy = 0;
    this.hopPhase = Math.random();
    this.hopY = 0;
    this.yaw = side < 0 ? Math.PI / 2 : -Math.PI / 2;
    this.squash = 0; this.squashVel = 0;
    this.tiltX = 0; this.tiltZ = 0;
    this.spinY = 0;
    this.lungeFlash = 0;
    this.dashKick = 0;       // v7.1.2 dash launch stretch timer
    this.windupVis = 0;      // smoothed anticipation crouch (0..1)
    this.stretchVis = 0;     // smoothed dash stretch (0..1)
    this.recoilVis = 0;      // attacker bounce-back after impact
    this.trailT = 0;
    this.falling = false;
    this.out = false;
    this.outTimer = 0;
    this.landed = false;
    this.fallSpin = 0;
    this.lie = 0;
    this.eyeOpen = 1;
    this.cheer = 0;
    this.wobblePhase = Math.random() * TAU;
    this.stuckT = 0;
    // battle state
    this.state = 'neutral'; // neutral | push | windup | dash | recover | dodge | tumble
    this.stateT = 0;
    this.thinkT = 0.35 + Math.random() * 0.6;
    this.windupDur = 0.2;
    this.dashDirX = 0; this.dashDirZ = 0; this.dashSpeed = 4;
    this.dodgeCd = 0;
    this.counterT = 0;
    this.pushT = 0;
    this.retreatT = 0;
    this.bumpCd = 0;
    this.damage = 0;
    this.stains = 0;
    this.fatigue = 1;
    this.dent = 0;
    this.dentSeed = Math.random() * TAU;
    this.hitFlash = 0;
    this.tumbleT = 0;
    this.fainted = false;
    this.cheerT = 0;
    this.maxHp = 100;
    this.hp = 100;
    this.hpFlash = 0;

    // v8.1: soft blush 'clay smudge' marks hidden until hits accumulate (was crimson bruises/scratches)
    this.stainMeshes = [];
    const stainMatA = matteMat({ color: '#E2AC9F' });
    const stainMatB = matteMat({ color: '#CE9386' });
    stainMatA.transparent = true; stainMatA.opacity = 0.88;
    stainMatB.transparent = true; stainMatB.opacity = 0.88;
    const surf = this.visual.c.surface;
    for (let i = 0; i < 12; i++) {
      const t = (i + 0.5) / 12;
      const y = 0.86 - t * 1.7;
      const th = i * 2.39996 + 1.3;
      const rr = Math.sqrt(Math.max(0, 1 - y * y * 0.7));
      let dx = Math.cos(th) * rr, dy = y * 0.72, dz = Math.sin(th) * rr;
      if (dz > 0.3 && Math.abs(dy) < 0.45) dz = -Math.abs(dz) - 0.3;
      const d = new THREE.Vector3(dx, dy, dz).normalize();
      const pos = new THREE.Vector3();
      try { surf(d, pos); } catch (e) { pos.copy(d).multiplyScalar(this.r); }
      if (this.visual.c.anchors && this.visual.c.kind === 2) pos.multiplyScalar(0.75);
      const isScratch = i % 4 === 3;
      const m = isScratch
        ? new THREE.Mesh(new THREE.BoxGeometry(0.115, 0.017, 0.016), i % 2 ? stainMatA : stainMatB)
        : new THREE.Mesh(new THREE.SphereGeometry(0.050 + (i % 3) * 0.010, 20, 14), i % 2 ? stainMatA : stainMatB);
      m.position.copy(pos);
      m.lookAt(pos.clone().multiplyScalar(2));
      if (!isScratch) m.scale.set(1.15, 0.9, 0.22);
      m.visible = false;
      m.castShadow = false;
      this.visual.c.group.add(m);
      this.stainMeshes.push(m);
    }
  }

  get contactR() { return this.r + this.reach * 0.5; }

  dispose(scene) {
    if (this.visual.root.parent) this.visual.root.parent.remove(this.visual.root);
    const geos = new Set(), mats = new Set();
    this.visual.root.traverse((o) => {
      if (o.isMesh) {
        if (o.geometry) geos.add(o.geometry);
        (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => {
          if (!m) return;
          mats.add(m);
        });
      }
    });
    geos.forEach((g) => { if (!g.userData || !g.userData.shared) g.dispose(); });
    mats.forEach((m) => { if (m && !(m.userData && m.userData.shared)) m.dispose(); });
  }
}

export class SumoBattle {
  constructor({ scene, effects, audio, hooks }) {
    this.scene = scene;
    this.effects = effects;
    this.audio = audio;
    this.hooks = hooks || {};
    this.getCam = (this.hooks.getCameraPos || (() => new THREE.Vector3(0, 3.1, 5.7)));
    this.active = false;
    this.state = 'idle';
    this.t = 0;
    this.time = 0;
    this.fighters = [];
    this.result = null; // 'win' | 'lose' | null
    this.ringR = RING_R;
    this.pulseT = 0;
    this.countdownBeats = 0;
    this.hitStop = 0;
    this._face = 0;
    this.hpShown = { p: 100, o: 100 };
    this.hpFlashDisp = { p: 0, o: 0 };
    this._buildPlatform();
    this.ink = new InkFX(scene);
  }

  /* ------------------------------------------------ HP (textless bar, smoothed visuals) */
  _damage(f, amt) {
    if (!f) return;
    const before = f.hp;
    f.hp = Math.max(0, f.hp - amt);
    // keep the knock-out from coming before the early ring phase is over (~10.5 s of back-and-forth)
    if (this.state === 'fight' && this.time < CFG.hpFloorTime && f.hp < 3) f.hp = 3;
    if (f.hp < before) {
      f.hpFlash = 1;
      this.hpFlashDisp[f === this.player ? 'p' : 'o'] = 1;
    }
  }

  _updateHpSmooth(dt) {
    if (!this.player || !this.opponent) return;
    this.hpShown.p = damp(this.hpShown.p, this.player.hp, 4.2, dt);
    this.hpShown.o = damp(this.hpShown.o, this.opponent.hp, 4.2, dt);
    const f = Math.exp(-4.6 * dt);
    this.hpFlashDisp.p *= f;
    this.hpFlashDisp.o *= f;
  }

  getHp() {
    return {
      active: this.active,
      player: this.hpShown.p,
      opponent: this.hpShown.o,
      flashPlayer: this.hpFlashDisp.p,
      flashOpponent: this.hpFlashDisp.o,
      hp: [this.player ? this.player.hp : 100, this.opponent ? this.opponent.hp : 100],
    };
  }

  _buildPlatform() {
    // v3: completely plain, minimal pure-white circular disc — a thin smooth 128-seg round plate,
    // only a hairline rim (also used to show the late shrinking ring). No decorative double rings / marks.
    const g = new THREE.Group();
    // v6: the round plate is a plain warm-cream toon disc (3-band shading + the renderer's outline)
    const topMat = matteMat({ color: '#F8F0E1' });
    const sideMat = matteMat({ color: '#D9CBB4' });
    const top = new THREE.Mesh(new THREE.CylinderGeometry(PLATFORM_R, PLATFORM_R, PLATFORM_Y, 72, 1), [sideMat, topMat, sideMat]);
    top.position.y = PLATFORM_Y / 2;
    top.receiveShadow = false; top.castShadow = false; // no self-shadow artefacts on the plain arena disc
    g.add(top);
    const ring = new THREE.Mesh(
      new THREE.TorusGeometry(RING_R, 0.005, 8, 160),
      new THREE.MeshBasicMaterial({ color: '#D9C9AE', transparent: true, opacity: 0.9 })
    );
    ring.rotation.x = Math.PI / 2;
    ring.position.y = PLATFORM_Y + 0.004;
    g.add(ring);
    this.ringMesh = ring;
    // soft faint contact shadow under the plate
    const halo = new THREE.Mesh(
      new THREE.CircleGeometry(PLATFORM_R * 1.05, 96),
      new THREE.ShadowMaterial({ opacity: 0.06 })
    );
    halo.rotation.x = -Math.PI / 2;
    halo.position.y = 0.004;
    halo.receiveShadow = true;
    g.add(halo);
    g.visible = false;
    this.platform = g;
    this.scene.add(g);
  }

  enter(playerGenome) {
    if (this.active) return;
    this.active = true;
    this.state = 'intro';
    this.t = 0;
    this.time = 0;
    this.result = null;
    this.ringR = RING_R;
    this.ringMesh.scale.setScalar(1);
    this.countdownBeats = 0;
    this.hitStop = 0;
    this._face = 0;
    this.hpShown = { p: 100, o: 100 };
    this.hpFlashDisp = { p: 0, o: 0 };
    this.cameraSide = Math.random() < 0.5 ? 1 : -1;
    this.ink.reset();

    // opponent: clean genome built from a virtual object mix (same object-driven pipeline)
    const rng = mulberry32((Date.now() ^ Math.floor(Math.random() * 1e9)) >>> 0);
    const oppGenome = randomGenome(rng);

    this.playerGenome = playerGenome;
    const player = new Fighter(playerGenome, -1, this.effects);
    const opp = new Fighter(oppGenome, 1, this.effects);
    this.fighters = [player, opp];
    this.player = player;
    this.opponent = opp;
    for (const f of this.fighters) {
      f.visual.root.visible = true;
      this.scene.add(f.visual.root);
      f.visual.root.scale.setScalar(0.01);
    }
    this.platform.visible = true;
    this.audio.play('drum', { gain: 0.28 });
    this.hooks.onEnter && this.hooks.onEnter();
  }

  exit() {
    if (!this.active) return;
    for (const f of this.fighters) f.dispose(this.scene);
    this.fighters = [];
    this.platform.visible = false;
    this.active = false;
    this.state = 'idle';
    this.result = null;
    this.hitStop = 0;
    this.ink.reset();
    this.hooks.onExit && this.hooks.onExit();
  }

  update(dt) {
    if (!this.active) return;
    this._updateHpSmooth(Math.min(dt, 0.05));
    if (this.hitStop > 0) {
      this.hitStop -= dt;
      return;
    }
    dt = Math.min(dt, 0.05);
    this.t += dt;

    if (this.state === 'intro') {
      const k = clamp(this.t / 0.75, 0, 1);
      for (const f of this.fighters) f.visual.root.scale.setScalar(easeOutBack(k));
      this._face = clamp(this.t / 0.55, 0, 1);
      if (this.t > 0.8) { this.state = 'countdown'; this.t = 0; this.countdownBeats = 0; }
    } else if (this.state === 'countdown') {
      this._face = 1;
      const beat = Math.floor(this.t / 0.34);
      if (beat > this.countdownBeats && this.countdownBeats < 3) {
        this.countdownBeats++;
        this.audio.play('drum', { gain: 0.34 });
        this.effects.ring(new THREE.Vector3(0, PLATFORM_Y + 0.03, 0), { color: '#ffe0a8', from: 0.4, to: 2.3, dur: 0.5, opacity: 0.7 });
        for (const f of this.fighters) f.squashVel -= 1.4;
      }
      if (this.countdownBeats >= 3 && this.t > 1.1) {
        this.state = 'fight'; this.t = 0; this.time = 0;
        this.audio.play('happy');
      }
    } else if (this.state === 'fight') {
      this._updateFight(dt);
    } else if (this.state === 'falling') {
      this._updateFalling(dt);
    } else if (this.state === 'result') {
      this._updateResult(dt);
    }

    this.ink.update(dt);
    this._updateVisuals(dt);
  }

  /* ------------------------------------------------ fight AI + physics */
  _fighterAI(f, o, dt, tt) {
    f.stateT += dt;
    f.thinkT -= dt;
    f.dodgeCd = Math.max(0, f.dodgeCd - dt);
    f.counterT = Math.max(0, f.counterT - dt);
    f.pushT = Math.max(0, f.pushT - dt);
    f.retreatT = Math.max(0, f.retreatT - dt);
    f.bumpCd = Math.max(0, f.bumpCd - dt);
    f.lungeFlash = Math.max(0, f.lungeFlash - dt);

    let dx = o.x - f.x, dz = o.z - f.z;
    const dist = Math.hypot(dx, dz) || 1e-4;
    dx /= dist; dz /= dist;

    // constant circling pressure toward the opponent
    const steer = (f.state === 'windup' ? 0.8 : f.state === 'dash' ? 0 : 3.0) * f.fatigue;
    const wob = Math.sin(tt * 2.4 + f.wobblePhase) * f.wobble * 1.15;
    f.vx += (dx - dz * wob) * steer * dt;
    f.vz += (dz + dx * wob) * steer * dt;

    // dodge reaction to an incoming windup / dash
    if ((o.state === 'windup' || o.state === 'dash') && dist < 1.8 && f.dodgeCd <= 0
      && ['neutral', 'push'].includes(f.state) && Math.random() < dt * 6) {
      const side = Math.random() < 0.5 ? 1 : -1;
      f.vx += -dz * side * 3.8; f.vz += dx * side * 3.8;
      f.state = 'dodge'; f.stateT = 0; f.dodgeCd = 0.85;
      f.squashVel -= 1.6;
      this.audio.play('whoosh');
      return;
    }

    // counter attack right after being hit
    if (f.counterT > 0 && f.counterT < 0.12 && f.state === 'neutral' && dist < 1.7) {
      f.counterT = 0;
      this._startWindup(f, o, 0.13);
      return;
    }

    if (f.state === 'windup') {
      // telegraph: pull back, crouch, tremble
      f.vx -= dx * 2.6 * dt; f.vz -= dz * 2.6 * dt;
      if (f.stateT >= f.windupDur) {
        f.state = 'dash'; f.stateT = 0;
        const ddx = o.x - f.x, ddz = o.z - f.z;
        const dl = Math.hypot(ddx, ddz) || 1;
        f.dashDirX = ddx / dl; f.dashDirZ = ddz / dl;
        f.dashSpeed = (4.5 + f.speed * 0.6) * (0.85 + Math.random() * 0.3) * f.fatigue;
        f.vx = f.dashDirX * f.dashSpeed; f.vz = f.dashDirZ * f.dashSpeed;
        f.squashVel -= 2.6;
        f.lungeFlash = 0.25;
        // v7.1.2 launch: stretch pop + dust kick at the takeoff foot
        f.dashKick = 0.30;
        f.trailT = 0;
        this.effects.dust(new THREE.Vector3(f.x, PLATFORM_Y + 0.04, f.z), { count: 5, colors: ['#D8CBB8', '#C6B6A0', '#E4D8C6'], size: 0.26, speed: 0.6 });
        this.audio.play('boing', { pitch: 0.55 + Math.random() * 0.3 });
      }
    } else if (f.state === 'dash') {
      // little dust trail kicked up while sliding in for the hit
      f.trailT = (f.trailT || 0) + dt;
      if (f.trailT > 0.055) {
        f.trailT = 0;
        this.effects.dust(new THREE.Vector3(f.x, PLATFORM_Y + 0.03, f.z), { count: 1, colors: ['#D8CBB8', '#C6B6A0'], size: 0.18, speed: 0.25 });
      }
      if (f.stateT < 0.09) {
        const k = 1 - f.stateT / 0.09;
        f.dashDirX = f.dashDirX * (1 - 0.35 * k) + dx * (0.35 * k);
        f.dashDirZ = f.dashDirZ * (1 - 0.35 * k) + dz * (0.35 * k);
        const l = Math.hypot(f.dashDirX, f.dashDirZ) || 1;
        f.dashDirX /= l; f.dashDirZ /= l;
        f.vx = f.dashDirX * f.dashSpeed; f.vz = f.dashDirZ * f.dashSpeed;
      }
      if (f.stateT >= CFG.dashDur) {
        f.state = 'recover'; f.stateT = 0; f.thinkT = 0.16 + Math.random() * 0.2;
      }
    } else if (f.state === 'recover') {
      if (f.stateT >= 0.2) { f.state = 'neutral'; f.stateT = 0; }
    } else if (f.state === 'tumble') {
      if (f.stateT >= 0.42) { f.state = 'neutral'; f.stateT = 0; f.thinkT = 0.12; }
    } else {
      if (f.state === 'dodge' && f.stateT > 0.18) { f.state = 'neutral'; f.stateT = 0; }
      if (f.state === 'push') {
        f.vx += dx * 3.0 * dt; f.vz += dz * 3.0 * dt;
        if (f.pushT <= 0) f.state = 'neutral';
      }
      if (f.retreatT > 0) {
        const cd = Math.hypot(f.x, f.z) || 1;
        f.vx += (-f.x / cd) * 2.6 * dt; f.vz += (-f.z / cd) * 2.6 * dt;
      }
      if (f.state === 'neutral' && f.thinkT <= 0) this._chooseAction(f, o, dist);
    }
  }

  _startWindup(f, o, dur) {
    f.state = 'windup'; f.stateT = 0;
    f.windupDur = dur ?? (CFG.windupMin + Math.random() * (CFG.windupMax - CFG.windupMin));
    f.thinkT = 0.5;
    f.squashVel -= 2.4;
    // telegraph dust puff under the feet so the wind-up reads as a coiled spring
    this.effects.dust(new THREE.Vector3(f.x, PLATFORM_Y + 0.03, f.z), { count: 2, colors: ['#D8CBB8', '#E4D8C6'], size: 0.2, speed: 0.3 });
  }

  _chooseAction(f, o, dist) {
    const r = Math.random();
    const edgeRisk = Math.hypot(f.x, f.z) / this.ringR;
    f.thinkT = 0.3 + Math.random() * 0.45;
    if (dist > 1.05) {
      if (r < 0.44) { this._startWindup(f, o); return; }
      if (r < 0.72) { f.pushT = 0.45; f.state = 'push'; f.stateT = 0; return; }
      if (edgeRisk > 0.6 && r < 0.86) { f.retreatT = 0.5; return; }
      return;
    }
    if (r < 0.42) { this._startWindup(f, o, 0.14 + Math.random() * 0.08); return; }
    if (r < 0.66) { f.pushT = 0.5; f.state = 'push'; f.stateT = 0; return; }
    if (r < 0.8 && edgeRisk > 0.55) { f.retreatT = 0.45; return; }
    if (r < 0.92) { f.retreatT = 0.22; f.thinkT = 0.12; return; }
  }

  _updateFight(dt) {
    this.time += dt;
    const time = this.time;
    if (time > CFG.ringShrinkStart) {
      const targetR = Math.max(CFG.ringMin, RING_R - (time - CFG.ringShrinkStart) * CFG.ringShrinkRate);
      if (targetR < this.ringR) this.ringR = targetR;
      this.ringMesh.scale.setScalar(this.ringR / RING_R);
      if (Math.random() < dt * 1.6) {
        this.effects.ring(new THREE.Vector3(0, PLATFORM_Y + 0.03, 0), { color: '#ffd9a0', from: this.ringR * 0.95, to: this.ringR * 1.05, dur: 0.45, opacity: 0.35 });
      }
    }
    const [a, b] = this.fighters;
    const tt = this.t + this.time;

    for (const f of this.fighters) {
      const o = f === a ? b : a;
      this._fighterAI(f, o, dt, tt);
    }

    for (const f of this.fighters) {
      const fr = Math.exp(-(f.state === 'dodge' ? 4.0 : 2.05) * dt);
      f.vx *= fr; f.vz *= fr;
      const sp = Math.hypot(f.vx, f.vz);
      const maxSp = f.maxSpeed * (f.state === 'dash' ? 2.5 : 1.0) * f.fatigue;
      if (sp > maxSp) { f.vx *= maxSp / sp; f.vz *= maxSp / sp; }
      f.x += f.vx * dt; f.z += f.vz * dt;
      const cd = Math.hypot(f.x, f.z);
      if (cd > 8) { f.x *= 8 / cd; f.z *= 8 / cd; }
    }

    this._collide(dt);

    // ring cushion: early on, neither can be pushed out — they struggle at the edge
    for (const f of this.fighters) {
      if (f.falling) continue;
      const cd = Math.hypot(f.x, f.z) || 1e-4;
      const nx = f.x / cd, nz = f.z / cd;
      if (time < CFG.ringShrinkStart) {
        const edge = this.ringR * 0.78;
        if (cd > edge) {
          const over = cd - edge;
          f.vx -= nx * (over * 16 + 1.0) * dt;
          f.vz -= nz * (over * 16 + 1.0) * dt;
        }
        const hard = this.ringR * CFG.bodyBound;
        if (cd > hard) {
          f.x = nx * hard; f.z = nz * hard;
          const vn = f.vx * nx + f.vz * nz;
          if (vn > 0) { f.vx -= vn * nx * 1.3; f.vz -= vn * nz * 1.3; }
        }
      } else if (cd > this.ringR * 0.99) {
        // late: slight inward drift only — strong hits can shove past the shrinking line
        f.vx -= nx * 2.2 * dt; f.vz -= nz * 2.2 * dt;
      }
    }

    // sanitize NaN
    for (const f of this.fighters) {
      if (!Number.isFinite(f.x) || !Number.isFinite(f.z)) { f.x = f.side * 1.45; f.z = 0; f.vx = 0; f.vz = 0; }
    }

    // ring-out only once the ring has started shrinking
    if (time >= CFG.ringShrinkStart) {
      for (const f of this.fighters) {
        if (f.falling) continue;
        if (Math.hypot(f.x, f.z) > this.ringR) {
          this._startFall(f);
          break;
        }
      }
    }

    // textless HP bar running out (only after the early ring phase) → knock-out
    if (this.state === 'fight' && time >= CFG.hpFloorTime) {
      for (const f of this.fighters) {
        if (f.falling) continue;
        if (f.hp <= 0) {
          const o = f === a ? b : a;
          const dx2 = f.x - o.x, dz2 = f.z - o.z;
          const dl = Math.hypot(dx2, dz2) || 1;
          this._startFall(f, dx2 / dl, dz2 / dl);
          break;
        }
      }
    }

    // hard timeout
    if (this.state === 'fight' && this.time > CFG.hardTimeout) {
      const weak = a.damage >= b.damage ? a : b;
      weak.hp = 0;
      this._startFall(weak);
    }
  }

  _startFall(f, pushX = null, pushZ = null) {
    if (f.falling) return;
    f.falling = true; f.fainted = true; f.hp = 0; f.fallSpin = 0; f.vy = 2.4;
    let nx, nz;
    if (pushX != null) { nx = pushX; nz = pushZ; }
    else { const d = Math.hypot(f.x, f.z) || 1; nx = f.x / d; nz = f.z / d; }
    f.vx = f.vx * 1.25 + nx * 2.0;
    f.vz = f.vz * 1.25 + nz * 2.0;
    f.state = 'tumble';
    this.state = 'falling';
    this.t = 0;
    this.audio.play('ko');
    this.hooks.onShake && this.hooks.onShake(0.32);
    this.ink.splat(new THREE.Vector3(f.x, PLATFORM_Y + 0.5, f.z), new THREE.Vector3(nx, 0, nz), 9, 1.25, '#F0DFC4');
    this.effects.burst(new THREE.Vector3(f.x, PLATFORM_Y + 0.4, f.z), { count: 16, colors: ['#ffffff', '#ffd9a0', '#E9D3B2'], speed: 1.9, up: 1.7, size: 0.5, life: 0.85 });
    this.effects.motes(new THREE.Vector3(f.x, PLATFORM_Y + 0.45, f.z), { count: 18, colors: ['#FFF8E2', '#FFD9A0', '#FFFFFF'], speed: 1.8, up: 1.7, size: 0.34, life: 0.9, spread: 0.2 });
  }

  _knock(f, nx, nz, power) {
    f.vx += nx * power;
    f.vz += nz * power;
  }

  _addStain(f, chance = 1) {
    if (Math.random() > chance) return;
    if (f.stains >= f.stainMeshes.length) return;
    f.stainMeshes[f.stains].visible = true;
    f.stains++;
  }

  _registerHit(attacker, defender, pos, power, nx, nz, heavy) {
    defender.damage += 1;
    this._damage(defender, (heavy ? 5.6 + 3.8 * power : 2.2 + 1.6 * power) * CFG.damageScale);
    defender.hitFlash = 0.22;
    defender.dent = Math.min(0.32, defender.dent + 0.05 + 0.02 * power);
    defender.dentSeed = Math.random() * TAU;
    defender.counterT = 0.2 + Math.random() * 0.12;
    defender.fatigue = Math.max(0.6, 1 - defender.damage * 0.055);
    this._addStain(defender, 0.85);
    if (attacker) this._addStain(attacker, 0.35);
    if (attacker) { attacker.squashVel -= heavy ? 3.0 : 1.4; attacker.recoilVis = 1; }
    defender.squashVel -= heavy ? 2.2 : 1.0;
    this.hitStop = Math.max(this.hitStop, heavy ? 0.075 + Math.random() * 0.02 : 0.038);
    this.hooks.onShake && this.hooks.onShake((heavy ? 0.19 : 0.085) * power);
    this.effects.ring(new THREE.Vector3(pos.x, PLATFORM_Y + 0.06, pos.z), { color: heavy ? '#FFD9A0' : '#FFF0CC', from: 0.12, to: heavy ? 1.55 : 0.95, dur: heavy ? 0.32 : 0.24, opacity: heavy ? 0.85 : 0.6 });
    this.audio.play('thud', { strength: 0.8 + power * 0.35 });
    this.audio.play('splat', { strength: 0.7 + power * 0.3 });
    // v8.1: clay chips fly in the struck buddy's own clay colour, fewer & softer than the old blood droplets
    const chipHex = defender && defender.genome && defender.genome.color ? defender.genome.color : '#EBD9BC';
    this.ink.splat(pos, new THREE.Vector3(nx * 0.7, 0, nz * 0.7), heavy ? 8 : 3, 0.9 + power * 0.35, chipHex);
    const gx = pos.x + nx * 0.3, gz = pos.z + nz * 0.3;
    if (heavy) this.ink.addDecal(gx, gz, 0.26 + Math.random() * 0.18, false);
    this.ink.addDecal(pos.x + (Math.random() - 0.5) * 0.55, pos.z + (Math.random() - 0.5) * 0.55, 0.13 + Math.random() * 0.12, false);
    // stars + warm sparkles burst on the impact (cute 'pow' instead of gore)
    this.effects.burst(pos, { count: heavy ? 14 : 5, colors: ['#fff1c8', '#ffd28a', '#FFE38F', '#FFFFFF'], speed: 1.5, up: 1.25, size: 0.42, life: 0.45, spread: 0.12 });
    // light motes + clay dust puffs on every hit (lazy_owen studio particles, no bloom)
    this.effects.motes(pos, { count: heavy ? 12 : 5, colors: ['#FFF8E2', '#FFE3AC', '#FFFFFF'], speed: 1.55, up: 1.35, size: 0.30, life: heavy ? 0.62 : 0.42, spread: 0.12 });
    if (heavy) {
      this.effects.dust(new THREE.Vector3(pos.x, PLATFORM_Y + 0.05, pos.z), { count: 7, colors: ['#D8CBB8', '#C6B6A0', '#E4D8C6'], size: 0.30, speed: 0.55 });
      this.effects.dust(new THREE.Vector3(pos.x, PLATFORM_Y + 0.25, pos.z), { count: 4, colors: ['#EFE0C8', '#F7EFE0'], size: 0.24, speed: 0.7 });
    }
  }

  _collide(dt) {
    const [a, b] = this.fighters;
    const dx = b.x - a.x, dz = b.z - a.z;
    const d = Math.hypot(dx, dz) || 0.0001;
    const nx = dx / d, nz = dz / d;
    const minD = a.contactR + b.contactR;
    if (d >= minD) { a.stuckT = 0; b.stuckT = 0; return; }

    const overlap = minD - d;
    const totalInv = a.invMass + b.invMass;
    a.x -= nx * overlap * (a.invMass / totalInv) * 0.72;
    a.z -= nz * overlap * (a.invMass / totalInv) * 0.72;
    b.x += nx * overlap * (b.invMass / totalInv) * 0.72;
    b.z += nz * overlap * (b.invMass / totalInv) * 0.72;

    const rvx = b.vx - a.vx, rvz = b.vz - a.vz;
    const vn = rvx * nx + rvz * nz;
    if (vn >= 0) return;
    const approach = Math.max(0, -vn);
    const aDash = a.state === 'dash', bDash = b.state === 'dash';
    const impactPos = new THREE.Vector3((a.x + b.x) / 2, PLATFORM_Y + 0.42, (a.z + b.z) / 2);

    if (aDash || bDash) {
      const e = clamp((a.bounce + b.bounce) * 0.35, 0.08, 0.5);
      const j = (-(1 + e) * vn) / totalInv;
      a.vx -= nx * j * a.invMass; a.vz -= nz * j * a.invMass;
      b.vx += nx * j * b.invMass; b.vz += nz * j * b.invMass;

      if (aDash && bDash) {
        this._knock(a, -nx, -nz, 2.3); this._knock(b, nx, nz, 2.3);
        this._registerHit(a, b, impactPos, 0.9, nx, nz, true);
        this._damage(a, 6.4 * CFG.damageScale);
        this._addStain(a, 1);
        a.state = 'tumble'; a.stateT = 0; a.tumbleT = 0.4;
        b.state = 'tumble'; b.stateT = 0; b.tumbleT = 0.4;
      } else if (aDash) {
        const power = clamp(a.dashSpeed / 5.0, 0.7, 1.4) * (0.72 + a.fatigue * 0.32);
        this._knock(b, nx, nz, 3.3 * power);
        this._knock(a, -nx, -nz, 1.3 * power);
        this._registerHit(a, b, impactPos, power, nx, nz, true);
        b.state = 'tumble'; b.stateT = 0; b.tumbleT = 0.44;
        a.state = 'recover'; a.stateT = 0; a.thinkT = 0.15;
      } else {
        const power = clamp(b.dashSpeed / 5.0, 0.7, 1.4) * (0.72 + b.fatigue * 0.32);
        this._knock(a, -nx, -nz, 3.3 * power);
        this._knock(b, nx, nz, 1.3 * power);
        this._registerHit(b, a, impactPos, power, -nx, -nz, true);
        a.state = 'tumble'; a.stateT = 0; a.tumbleT = 0.44;
        b.state = 'recover'; b.stateT = 0; b.thinkT = 0.15;
      }
      return;
    }

    // ordinary sumo bump & push
    const e = clamp((a.bounce + b.bounce) * 0.32, 0.05, 0.45);
    const j = (-(1 + e) * vn) / totalInv;
    a.vx -= nx * j * a.invMass; a.vz -= nz * j * a.invMass;
    b.vx += nx * j * b.invMass; b.vz += nz * j * b.invMass;

    const pushA = 2.6 * (b.mass / (a.mass + b.mass)) * 2.0 * (a.state === 'push' ? 1.7 : 1) * a.fatigue;
    const pushB = 2.6 * (a.mass / (a.mass + b.mass)) * 2.0 * (b.state === 'push' ? 1.7 : 1) * b.fatigue;
    a.vx -= nx * pushA * dt; a.vz -= nz * pushA * dt;
    b.vx += nx * pushB * dt; b.vz += nz * pushB * dt;

    a.vx -= nx * a.wobble * 0.75; a.vz -= nz * a.wobble * 0.75;
    b.vx += nx * b.wobble * 0.75; b.vz += nz * b.wobble * 0.75;
    const perpA = (Math.random() - 0.5) * a.wobble * 2.2;
    const perpB = (Math.random() - 0.5) * b.wobble * 2.2;
    a.vx += -nz * perpA; a.vz += nx * perpA;
    b.vx += -nz * perpB; b.vz += nx * perpB;

    if (approach > 1.1 && a.bumpCd <= 0) {
      a.bumpCd = 0.32; b.bumpCd = 0.32;
      const strength = clamp(approach / 4, 0.25, 1.1);
      this._damage(a, (0.4 + 0.7 * strength) * CFG.bumpScale);
      this._damage(b, (0.4 + 0.7 * strength) * CFG.bumpScale);
      a.squashVel -= 1.4 * strength; b.squashVel -= 1.4 * strength;
      this.audio.play('hit', { strength: 0.55 + strength * 0.4, pitch: 0.65 + Math.random() * 0.4 });
      this.effects.burst(impactPos, { count: 4, colors: ['#fff1c8', '#ffd28a'], speed: 1.0, up: 0.9, size: 0.32, life: 0.35, spread: 0.1 });
      this.effects.motes(impactPos, { count: 4, colors: ['#FFF8E2', '#FFE3AC'], speed: 1.0, up: 1.0, size: 0.26, life: 0.4, spread: 0.1 });
      this.ink.splat(impactPos, new THREE.Vector3(nx, 0, nz), 2, 0.5, this.player ? this.player.genome.color : null);
      if (strength > 0.75) {
        this.hitStop = Math.max(this.hitStop, 0.03);
        this.hooks.onShake && this.hooks.onShake(0.05);
      }
    }

    // stuck escape
    const speedSum = Math.hypot(a.vx, a.vz) + Math.hypot(b.vx, b.vz);
    if (speedSum < 0.7) {
      a.stuckT += dt; b.stuckT += dt;
      if (a.stuckT > 0.9) {
        const ang = Math.random() * TAU;
        const ex = Math.cos(ang), ez = Math.sin(ang);
        a.vx += ex * 2.2 - nx * 1.2; a.vz += ez * 2.2 - nz * 1.2;
        b.vx -= ex * 2.2 + nx * 1.2; b.vz -= ez * 2.2 + nz * 1.2;
        a.squashVel -= 1.5; b.squashVel -= 1.5;
        a.stuckT = 0; b.stuckT = 0;
        this.audio.play('boing', { pitch: 0.8 });
      }
    } else { a.stuckT = 0; b.stuckT = 0; }
  }

  _updateFalling(dt) {
    for (const f of this.fighters) {
      if (f.falling && !f.out) {
        f.vy -= 13 * dt;
        f.y += f.vy * dt;
        f.x += f.vx * dt * 0.72;
        f.z += f.vz * dt * 0.72;
        // v8.6: cap the knock-out slide so the loser lands just off the cushion (and stays in the mobile frame)
        const outCd = Math.hypot(f.x, f.z);
        if (outCd > CFG.outMaxR) { f.x *= CFG.outMaxR / outCd; f.z *= CFG.outMaxR / outCd; }
        f.vx *= Math.exp(-1.4 * dt); f.vz *= Math.exp(-1.4 * dt);
        f.fallSpin += dt * 6.5;
        if (f.y <= 0.02) {
          f.y = 0.02;
          f.vy = 0;
          f.vx *= 0.45; f.vz *= 0.45;
          if (!f.landed) {
            f.landed = true;
            this.audio.play('thud', { strength: 0.75 });
            this.hooks.onShake && this.hooks.onShake(0.12);
            this.ink.splat(new THREE.Vector3(f.x, 0.18, f.z), new THREE.Vector3(f.vx, 0, f.vz).normalize(), 5, 0.9, f.genome.color);
            this.ink.addDecal(f.x, f.z, 0.32, true);
          }
          f.outTimer += dt;
          if (f.outTimer > 0.35) f.out = true;
        }
      }
    }
    if (this.t > 1.05) this._finishRound();
  }

  _finishRound() {
    const faller = this.fighters.find((f) => f.falling);
    if (!faller) return;
    this.result = faller === this.player ? 'lose' : 'win';
    this.state = 'result';
    this.t = 0;
    this.audio.play(this.result === 'win' ? 'win' : 'lose');
    const winner = this.fighters.find((f) => f !== faller);
    if (winner) {
      winner.cheer = 1;
      winner.vx = 0; winner.vz = 0;
      this.effects.ring(new THREE.Vector3(winner.x, PLATFORM_Y + 0.03, winner.z), { color: '#ffe3a6', from: 0.4, to: 1.9, dur: 0.9, opacity: 0.55 });
      this.effects.burst(new THREE.Vector3(winner.x, PLATFORM_Y + 0.7, winner.z), { count: 18, colors: ['#fff1c4', '#ffd27a', '#ffffff'], speed: 1.6, up: 2.1, size: 0.5, life: 1.0 });
    }
    faller.vx = 0; faller.vz = 0;
    this.hooks.onResult && this.hooks.onResult(this.result);
  }

  _updateResult(dt) {
    for (const f of this.fighters) {
      if (f.falling && !f.out) {
        f.vy -= 13 * dt;
        f.y += f.vy * dt;
        f.fallSpin += dt * 4;
        if (f.y <= 0.02) { f.y = 0.02; f.vy = 0; f.out = true; }
      }
    }
  }

  _updateVisuals(dt) {
    for (const f of this.fighters) {
      const v = f.visual;
      const c = v.c;
      const side = f.side;
      f.cheerT += dt;
      f.tumbleT = Math.max(0, f.tumbleT - dt);
      f.hitFlash = Math.max(0, f.hitFlash - dt);
      f.dent = damp(f.dent, 0, 0.45, dt);
      f.squashVel += (-K * f.squash - C * f.squashVel) * dt;
      f.squash = clamp(f.squash + f.squashVel * dt, -0.4, 0.4);

      const sp = Math.hypot(f.vx, f.vz);
      const fainted = f.fainted || (f.falling && this.state === 'result');
      if (!f.falling) {
        if (this.state === 'fight') {
          f.hopPhase += dt * (2.2 + sp * 0.55);
          const fr = f.hopPhase - Math.floor(f.hopPhase);
          f.hopY = Math.sin(fr * Math.PI) * 0.16 * (0.5 + clamp(sp / 3, 0, 1));
          if (fr < 0.08 && Math.abs(f._lastFrac ?? 0) > 0.9) f.squashVel -= 1.0;
          f._lastFrac = fr;
        } else if (f.cheer > 0) {
          f.hopPhase += dt * 2.4;
          const fr = f.hopPhase - Math.floor(f.hopPhase);
          f.hopY = Math.sin(fr * Math.PI) * 0.24 * f.cheer;
          f.spinY = easeOutCubic(Math.min(1, f.cheerT / 0.8)) * TAU;
        } else {
          f.hopY = damp(f.hopY, 0, 10, dt);
        }
      }

      // facing — 3/4 toward the camera so the 2D angry face stays readable all through the fight
      const o = f === this.player ? this.opponent : this.player;
      const camP = this.getCam();
      const camYaw = Math.atan2(camP.x - f.x, camP.z - f.z);
      let faceYaw;
      if (f.falling) faceYaw = f.yaw;
      else if (this.state === 'result' && f.cheer > 0) faceYaw = camYaw;
      else if (sp > 0.6) faceYaw = Math.atan2(f.vx, f.vz);
      else faceYaw = Math.atan2(o.x - f.x, o.z - f.z);
      if (!f.falling && this.state !== 'result') faceYaw = angleLerp(faceYaw, camYaw, 0.52);
      f.yaw = angleLerp(f.yaw, faceYaw, 1 - Math.exp(-8 * dt));

      const tiltX = clamp(sp * 0.06, 0, 0.22);
      f.tiltZ = damp(f.tiltZ, clamp((f.lungeFlash > 0 ? 0.18 : 0), 0, 0.3) * Math.sin(side), 8, dt);

      const lying = (this.state === 'result' || f.out) && f.falling;
      f.lie = damp(f.lie, lying ? 1 : 0, 6, dt);

      // grotesque face ramp + trembling
      const face = this._face;
      let tremble = face * 0.5;
      if (f.state === 'windup') tremble = 1.6;
      else if (this.state === 'countdown' || this.state === 'intro') tremble = 0.9;
      else if (this.state === 'result' && f.cheer <= 0) tremble = 0;
      const jr = (Math.random() - 0.5) * 0.05 * tremble * (f.falling ? 0 : 1);
      const jz = (Math.random() - 0.5) * 0.02 * tremble * (f.falling ? 0 : 1);

      // squashed deformation from accumulated dents
      const dn = f.dent;
      const d1 = 1 + dn * 0.5 * Math.cos(f.dentSeed);
      const d2 = 1 - dn * 0.38 * Math.sin(f.dentSeed);

      // v7.1.2 wind-up crouch + dash stretch + post-hit recoil (readable anticipation & impact)
      f.dashKick = Math.max(0, (f.dashKick || 0) - dt);
      f.recoilVis = Math.max(0, (f.recoilVis || 0) - dt * 5.5);
      const wantWind = f.state === 'windup' ? clamp(f.stateT / Math.max(0.05, f.windupDur), 0, 1) : 0;
      f.windupVis = damp(f.windupVis || 0, wantWind, 16, dt);
      const wantStretch = f.state === 'dash' && f.dashKick > 0 ? clamp(f.dashKick / 0.30, 0, 1) : 0;
      f.stretchVis = damp(f.stretchVis || 0, wantStretch, 18, dt);

      const baseSy = clamp(1 + f.squash - f.windupVis * 0.15 + f.stretchVis * 0.10 + Math.sin(this.time * 5 + side) * 0.01, 0.5, 1.7);
      const baseSxz = 1 / Math.sqrt(baseSy);
      const stretchZ = 1 + 0.30 * f.stretchVis;
      const stretchX = 1 - 0.14 * f.stretchVis;
      v.squashG.scale.set(baseSxz * stretchX * d1, baseSy * d2, baseSxz * stretchZ * d1);
      v.squashG.position.y = -f.lie * (c.bodyCenterY - c.colliderR * 0.8);
      v.root.position.set(f.x, f.y + f.hopY, f.z);
      v.root.rotation.y = f.yaw;

      let tumbleAngle = 0;
      if (f.state === 'tumble' && !f.falling) {
        const k = clamp(1 - f.tumbleT / 0.44, 0, 1);
        tumbleAngle = easeOutCubic(k) * TAU * (side < 0 ? 1 : -1);
      }
      v.pivotG.rotation.set(tiltX + f.lie * -1.25 + jr + tumbleAngle - f.windupVis * 0.30 - f.stretchVis * 0.12 - f.recoilVis * 0.16, f.spinY, f.tiltZ + jz + (f.falling ? f.fallSpin : 0));

      // v3 face: high-density angry 2D decal all through the fight, X-eyed "ko" on knock-out, happy for the winner
      f.eyeOpen = damp(f.eyeOpen, 1, 12, dt);
      const dx = o.x - f.x, dz = o.z - f.z;
      const local = new THREE.Vector3(dx, 0.1, dz).applyAxisAngle(new THREE.Vector3(0, 1, 0), -f.yaw).normalize();
      const lookX = clamp(local.x * 1.7, -1, 1);
      const lookY = clamp(local.y * 1.5, -1, 1);
      let expr;
      if (fainted) expr = 'ko';
      else if (this.state === 'result' && f.cheer > 0) expr = 'deadpan'; // fight over → back to the calm concept dots
      else expr = 'angry';
      if (c.face) {
        const wantExpr = fainted ? 'ko' : (this.state === 'result' && f.cheer > 0) ? 'happy' : 'angry';
        if (f._faceExpr !== wantExpr) {
          f._faceExpr = wantExpr;
          c.face.setExpr(wantExpr, { dur: 0.2 });
        }
        c.face.setLook(lookX, lookY);
        c.face.setTremble(fainted ? 0 : clamp(tremble, 0, 2.0));
        c.face.setPulse(clamp(0.35 + 0.65 * face + (f.state === 'windup' || f.state === 'dash' ? 0.15 : 0), 0, 1));
        c.face.update(dt);
      }

      // v8.1 soft-body clay: battle rage shakes the upper body, dashes stretch and lag it
      if (c.soft) {
        const pv = f._softPrev || (f._softPrev = { vx: f.vx, vz: f.vz });
        const axw = clamp((f.vx - pv.vx) / Math.max(1e-3, dt), -34, 34);
        const azw = clamp((f.vz - pv.vz) / Math.max(1e-3, dt), -34, 34);
        pv.vx = f.vx; pv.vz = f.vz;
        const cosD = Math.cos(-f.yaw), sinD = Math.sin(-f.yaw);
        const lax = axw * cosD + azw * sinD;
        const laz = -axw * sinD + azw * cosD;
        const cheering = this.state === 'result' && f.cheer > 0;
        c.soft.step(dt, {
          ax: lax, az: laz, squash: f.squash + f.stretchVis * 0.12 - f.windupVis * 0.14,
          energy: 1, angry: fainted || cheering ? 0 : 1, happy: cheering ? 1 : 0, breathe: this.time * 5,
        });
      }

      if (c.tail) c.tail.rotation.y = Math.sin(this.time * 8 + side) * 0.3 * (0.5 + sp * 0.2);
      // v4.1: no arms on the concept creature — the battle rage is carried by the face and the shaking body

      // body emissive: hit flash (crimson) else faint mood glow
      if (f.hitFlash > 0) {
        c.bodyMat.emissive.set('#ff9a70');            // v8.1: warm coral flash (was crimson)
        c.bodyMat.emissiveIntensity = f.hitFlash * 0.7;
      } else if (this.state === 'fight' && !f.falling) {
        c.bodyMat.emissive.set('#fff0d8');
        c.bodyMat.emissiveIntensity = 0.03 + (f.lungeFlash > 0 ? 0.14 : 0);
      } else {
        c.bodyMat.emissiveIntensity = damp(c.bodyMat.emissiveIntensity, 0, 6, dt);
      }
    }
  }

  getSummary() {
    if (!this.active) return null;
    return {
      active: this.active,
      state: this.state,
      result: this.result,
      time: +this.time.toFixed(2),
      ringR: +this.ringR.toFixed(2),
      hitStop: +this.hitStop.toFixed(3),
      damage: this.fighters.map((f) => f.damage),
      hp: this.fighters.map((f) => +f.hp.toFixed(1)),
      hpShown: [+this.hpShown.p.toFixed(1), +this.hpShown.o.toFixed(1)],
      stains: this.fighters.map((f) => f.stains),
      decalsVisible: this.ink.decals.filter((m) => m.visible).length,
      opponentSummary: this.opponent ? this.opponent.genome.summary : null,
      opponentAttachments: this.opponent ? (this.opponent.genome.features || []).length : 0,
      opponentStats: this.opponent ? Object.fromEntries(Object.entries(this.opponent.stats).map(([k, v]) => [k, +v.toFixed(2)])) : null,
      playerStats: this.player ? Object.fromEntries(Object.entries(this.player.stats).map(([k, v]) => [k, +v.toFixed(2)])) : null,
      vis: this.fighters.map((f) => ({
        state: f.state, windup: +(f.windupVis || 0).toFixed(2), stretch: +(f.stretchVis || 0).toFixed(2),
        recoil: +(f.recoilVis || 0).toFixed(2), lungeFlash: +(f.lungeFlash || 0).toFixed(2),
      })),
    };
  }
}
