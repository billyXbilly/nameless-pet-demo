import * as THREE from 'three';
import {
  clamp, lerp, damp, easeOutCubic, easeOutBack, angleLerp, shortAngle, mulberry32, TAU,
} from './utils.js';
import { buildCreature, deriveGenome, R0 } from './genome.js';
import { makeRandomVirtualObject } from './objects.js';

const PLATFORM_Y = 0.22;
const PLATFORM_R = 2.5;
const RING_R = 2.42;
const K = 170, C = 11;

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
    this.maxSpeed = 1.9 + this.speed * 1.05;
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
    this.lungeT = 0.7 + Math.random() * 0.6;
    this.lungeFlash = 0;
    this.falling = false;
    this.out = false;
    this.fallSpin = 0;
    this.lie = 0;
    this.eyeOpen = 1;
    this.cheer = 0;
    this.wobblePhase = Math.random() * TAU;
    this.stuckT = 0;
  }

  get contactR() { return this.r + this.reach * 0.5; }

  dispose(scene) {
    if (this.visual.root.parent) this.visual.root.parent.remove(this.visual.root);
    const geos = new Set(), mats = new Set();
    this.visual.root.traverse((o) => {
      if (o.isMesh) {
        if (o.geometry) geos.add(o.geometry);
        (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => { if (m) mats.add(m); });
      }
    });
    geos.forEach((g) => g.dispose());
    mats.forEach((m) => m.dispose());
  }
}

export class SumoBattle {
  constructor({ scene, effects, audio, hooks }) {
    this.scene = scene;
    this.effects = effects;
    this.audio = audio;
    this.hooks = hooks || {};
    this.active = false;
    this.state = 'idle';
    this.t = 0;
    this.time = 0;
    this.fighters = [];
    this.result = null; // 'win' | 'lose' | null
    this.ringR = RING_R;
    this.pulseT = 0;
    this.countdownBeats = 0;
    this._buildPlatform();
  }

  _buildPlatform() {
    const g = new THREE.Group();
    const mat = new THREE.MeshStandardMaterial({ color: '#e6cfae', roughness: 0.95, metalness: 0 });
    const top = new THREE.Mesh(new THREE.CylinderGeometry(PLATFORM_R, PLATFORM_R + 0.12, PLATFORM_Y, 56), mat);
    top.position.y = PLATFORM_Y / 2;
    top.receiveShadow = true; top.castShadow = true;
    g.add(top);
    const ring = new THREE.Mesh(
      new THREE.TorusGeometry(RING_R, 0.06, 8, 72),
      new THREE.MeshStandardMaterial({ color: '#c96f4a', roughness: 0.85 })
    );
    ring.rotation.x = Math.PI / 2;
    ring.position.y = PLATFORM_Y + 0.012;
    ring.receiveShadow = true;
    g.add(ring);
    this.ringMesh = ring;
    const inner = new THREE.Mesh(
      new THREE.TorusGeometry(0.55, 0.035, 6, 40),
      new THREE.MeshStandardMaterial({ color: '#d6b892', roughness: 0.9 })
    );
    inner.rotation.x = Math.PI / 2;
    inner.position.y = PLATFORM_Y + 0.01;
    g.add(inner);
    for (const side of [-1, 1]) {
      const mark = new THREE.Mesh(
        new THREE.BoxGeometry(0.5, 0.015, 0.09),
        new THREE.MeshStandardMaterial({ color: '#c96f4a', roughness: 0.9 })
      );
      mark.position.set(side * 1.45, PLATFORM_Y + 0.008, 0);
      g.add(mark);
    }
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
    this.countdownBeats = 0;
    this.cameraSide = Math.random() < 0.5 ? 1 : -1;

    // opponent: unique genome built from a different random object mix
    const rng = mulberry32((Date.now() ^ Math.floor(Math.random() * 1e9)) >>> 0);
    const n = 2 + Math.floor(rng() * 3); // 2–4 objects
    const virtual = [];
    for (let i = 0; i < n; i++) virtual.push(makeRandomVirtualObject(rng));
    const oppGenome = deriveGenome(virtual, { stage: 1, seed: Math.floor(rng() * 1e9) });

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
    this.hooks.onExit && this.hooks.onExit();
  }

  update(dt) {
    if (!this.active) return;
    dt = Math.min(dt, 0.05);
    this.t += dt;

    if (this.state === 'intro') {
      const k = clamp(this.t / 0.75, 0, 1);
      for (const f of this.fighters) f.visual.root.scale.setScalar(easeOutBack(k));
      if (this.t > 0.8) { this.state = 'countdown'; this.t = 0; this.countdownBeats = 0; }
    } else if (this.state === 'countdown') {
      // three drum beats, ring pulses — no numbers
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
      this.t += 0; // t already +=dt
      this._updateFalling(dt);
    } else if (this.state === 'result') {
      this._updateResult(dt);
    }

    this._updateVisuals(dt);
  }

  _updateFight(dt) {
    this.time += dt;
    // sudden-death: ring slowly shrinks after 26s so a round always ends
    if (this.time > 22) {
      this.ringR = Math.max(0.85, this.ringR - dt * 0.22);
      this.ringMesh.scale.setScalar(this.ringR / RING_R);
      if (Math.random() < dt * 2) {
        this.effects.ring(new THREE.Vector3(0, PLATFORM_Y + 0.03, 0), { color: '#ffd9a0', from: this.ringR * 0.95, to: this.ringR * 1.05, dur: 0.4, opacity: 0.4 });
      }
    }
    const [a, b] = this.fighters;
    const t = this.t + this.time;

    for (const f of this.fighters) {
      const o = f === a ? b : a;
      let dx = o.x - f.x, dz = o.z - f.z;
      const d = Math.hypot(dx, dz) || 1;
      dx /= d; dz /= d;
      // steer toward the opponent, with a wobbling lateral drift for long/spiky builds
      const wob = Math.sin(t * 2.6 + f.wobblePhase) * f.wobble * 1.35;
      const sx = dx - dz * wob, sz = dz + dx * wob;
      f.vx += sx * f.accel * dt;
      f.vz += sz * f.accel * dt;

      // ground friction
      const fr = Math.exp(-2.1 * dt);
      f.vx *= fr; f.vz *= fr;

      // periodic lunge hop
      f.lungeT -= dt;
      if (f.lungeT <= 0) {
        f.lungeT = 1.05 + Math.random() * 0.75;
        f.vx += dx * (0.65 + f.speed * 0.4);
        f.vz += dz * (0.65 + f.speed * 0.4);
        f.squashVel -= 2.0;
        f.lungeFlash = 0.25;
      }
      if (f.lungeFlash > 0) f.lungeFlash -= dt;

      // speed clamp
      const sp = Math.hypot(f.vx, f.vz);
      if (sp > f.maxSpeed) { f.vx *= f.maxSpeed / sp; f.vz *= f.maxSpeed / sp; }

      // keep inside for now (ring-out handled below)
      f.x += f.vx * dt;
      f.z += f.vz * dt;
      // soft safety: don't drift far beyond the platform before detection
      const cd = Math.hypot(f.x, f.z);
      if (cd > 8) { f.x *= 8 / cd; f.z *= 8 / cd; }
    }

    // collision between fighters (sumo shove + elastic bump)
    {
      const dx = b.x - a.x, dz = b.z - a.z;
      const d = Math.hypot(dx, dz) || 0.0001;
      const nx = dx / d, nz = dz / d;
      const minD = a.contactR + b.contactR;
      if (d < minD) {
        const overlap = minD - d;
        const totalInv = a.invMass + b.invMass;
        a.x -= nx * overlap * (a.invMass / totalInv) * 0.7;
        a.z -= nz * overlap * (a.invMass / totalInv) * 0.7;
        b.x += nx * overlap * (b.invMass / totalInv) * 0.7;
        b.z += nz * overlap * (b.invMass / totalInv) * 0.7;

        const rvx = b.vx - a.vx, rvz = b.vz - a.vz;
        const vn = rvx * nx + rvz * nz;
        if (vn < 0) {
          const e = clamp((a.bounce + b.bounce) * 0.5 * 0.65, 0.05, 0.85);
          const j = (-(1 + e) * vn) / totalInv;
          a.vx -= nx * j * a.invMass; a.vz -= nz * j * a.invMass;
          b.vx += nx * j * b.invMass; b.vz += nz * j * b.invMass;

          // continuous sumo push: heavier shoves lighter more
          const pushA = 1.6 * (b.mass / (a.mass + b.mass)) * 2.0;
          const pushB = 1.6 * (a.mass / (a.mass + b.mass)) * 2.0;
          a.vx -= nx * pushA * dt; a.vz -= nz * pushA * dt;
          b.vx += nx * pushB * dt; b.vz += nz * pushB * dt;

          // long / spiky builds lose balance on contact: extra self recoil + sideways skid
          a.vx -= nx * a.wobble * 0.9; a.vz -= nz * a.wobble * 0.9;
          b.vx += nx * b.wobble * 0.9; b.vz += nz * b.wobble * 0.9;
          const perpA = (Math.random() - 0.5) * a.wobble * 2.6;
          const perpB = (Math.random() - 0.5) * b.wobble * 2.6;
          a.vx += -nz * perpA; a.vz += nx * perpA;
          b.vx += -nz * perpB; b.vz += nx * perpB;

          const strength = clamp(Math.abs(vn) / 3.5, 0.25, 1.4);
          a.squashVel -= 1.5 * strength; b.squashVel -= 1.5 * strength;
          this.audio.play('hit', { strength: 0.7 + strength * 0.5, pitch: 0.8 + Math.random() * 0.5 });
          const mx = (a.x + b.x) / 2, mz = (a.z + b.z) / 2;
          this.effects.burst(new THREE.Vector3(mx, PLATFORM_Y + 0.5, mz), {
            count: 4, colors: ['#fff1c8', '#ffd28a'], speed: 1.1, up: 1.0, size: 0.35, life: 0.4, spread: 0.1,
          });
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
      } else { a.stuckT = 0; b.stuckT = 0; }
    }

    // sanitize NaN
    for (const f of this.fighters) {
      if (!Number.isFinite(f.x) || !Number.isFinite(f.z)) { f.x = f.side * 1.45; f.z = 0; f.vx = 0; f.vz = 0; }
    }

    // ring-out check
    for (const f of this.fighters) {
      if (Math.hypot(f.x, f.z) > this.ringR) {
        f.falling = true;
        f.fallSpin = 0;
        f.vy = 0;
        this.state = 'falling';
        this.t = 0;
        this.audio.play('whoosh');
        break;
      }
    }

    // hard timeout safety
    if (this.state === 'fight' && this.time > 70) {
      // decide by distance from centre (smaller wins) — practically unreachable
      const [p, o] = this.fighters;
      const pf = Math.hypot(p.x, p.z) > Math.hypot(o.x, o.z) ? p : o;
      pf.falling = true;
      this.state = 'falling'; this.t = 0;
    }
  }

  _updateFalling(dt) {
    for (const f of this.fighters) {
      if (f.falling && !f.out) {
        f.vy -= 12 * dt;
        f.y += f.vy * dt;
        f.x += f.vx * dt * 0.6;
        f.z += f.vz * dt * 0.6;
        f.fallSpin += dt * 5;
        if (f.y < PLATFORM_Y - 2.2) f.out = true;
      }
    }
    if (this.t > 0.95) {
      // who fell out first: the one flagged falling
      const faller = this.fighters.find((f) => f.falling);
      this.result = faller === this.player ? 'lose' : 'win';
      this.state = 'result';
      this.t = 0;
      this.audio.play(this.result === 'win' ? 'win' : 'lose');
      const winner = this.fighters.find((f) => f !== faller);
      if (winner) {
        winner.cheer = 1;
        this.effects.ring(new THREE.Vector3(winner.x, PLATFORM_Y + 0.03, winner.z), { color: '#ffe3a6', from: 0.4, to: 1.9, dur: 0.9, opacity: 0.55 });
        this.effects.burst(new THREE.Vector3(winner.x, PLATFORM_Y + 0.7, winner.z), { count: 18, colors: ['#fff1c4', '#ffd27a', '#ffffff'], speed: 1.6, up: 2.1, size: 0.5, life: 1.0 });
      }
      for (const f of this.fighters) if (!f.falling) { f.vx = 0; f.vz = 0; }
      this.hooks.onResult && this.hooks.onResult(this.result);
    }
  }

  _updateResult(dt) {
    for (const f of this.fighters) {
      if (f.falling && !f.out) {
        f.vy -= 12 * dt;
        f.y += f.vy * dt;
        f.fallSpin += dt * 4;
        if (f.y < PLATFORM_Y - 2.6) f.out = true;
      }
    }
  }

  _updateVisuals(dt) {
    const t = this.t;
    for (const f of this.fighters) {
      const v = f.visual;
      // squash spring
      f.squashVel += (-K * f.squash - C * f.squashVel) * dt;
      f.squash = clamp(f.squash + f.squashVel * dt, -0.4, 0.4);

      const sp = Math.hypot(f.vx, f.vz);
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
          f.spinY = easeOutCubic(Math.min(1, t / 0.8)) * TAU;
        } else {
          f.hopY = damp(f.hopY, 0, 10, dt);
        }
      }

      // facing
      const o = f === this.player ? this.opponent : this.player;
      let faceYaw;
      if (f.falling) faceYaw = f.yaw;
      else if (this.state === 'result' && f.cheer > 0) faceYaw = Math.atan2(o.x - f.x, o.z - f.z);
      else if (Math.hypot(f.vx, f.vz) > 0.6) faceYaw = Math.atan2(f.vx, f.vz);
      else faceYaw = Math.atan2(o.x - f.x, o.z - f.z);
      f.yaw = angleLerp(f.yaw, faceYaw, 1 - Math.exp(-8 * dt));

      // lean into acceleration
      const tiltX = clamp(sp * 0.06, 0, 0.22);
      f.tiltZ = damp(f.tiltZ, clamp((f.lungeFlash > 0 ? 0.18 : 0), 0, 0.3) * Math.sin(f.side), 8, dt);

      // pose
      const lying = (this.state === 'result' || f.out) && f.falling;
      f.lie = damp(f.lie, lying ? 1 : 0, 6, dt);
      const sy = clamp(1 + f.squash + Math.sin(this.time * 5 + f.side) * 0.01, 0.5, 1.6);
      v.squashG.scale.set(1 / Math.sqrt(sy), sy, 1 / Math.sqrt(sy));
      v.squashG.position.y = -f.lie * (v.c.bodyCenterY - v.c.colliderR * 0.8);
      v.root.position.set(f.x, f.y + f.hopY, f.z);
      v.root.rotation.y = f.yaw;
      v.pivotG.rotation.set(tiltX + f.lie * -1.25, f.spinY, f.tiltZ + (f.falling ? f.fallSpin : 0));

      // eyes toward opponent (or closed when out)
      const c = v.c;
      let eyeOpen = 1;
      if (this.state === 'result') {
        if (f.cheer > 0) eyeOpen = 0.35;
        else if (f.falling) eyeOpen = 0;
      }
      if (f.falling && this.state !== 'result') eyeOpen = 1.2;
      f.eyeOpen = damp(f.eyeOpen, eyeOpen, 12, dt);
      const dx = o.x - f.x, dz = o.z - f.z;
      const local = new THREE.Vector3(dx, 0.1, dz).applyAxisAngle(new THREE.Vector3(0, 1, 0), -f.yaw).normalize();
      const px = clamp(local.x * 1.6, -0.75, 0.75);
      const py = clamp(local.y * 1.2, -0.35, 0.35);
      const pz = Math.sqrt(Math.max(0.05, 1 - px * px - py * py));
      for (const key of ['left', 'right']) {
        const eye = c.eyes[key];
        eye.pupilPivot.position.set(px * eye.r * 0.6, py * eye.r * 0.6, pz * eye.r * 0.6);
        const es = Math.max(0.06, f.eyeOpen);
        eye.holder.scale.set(eyeOpen > 1 ? 1.12 : 1, es, 1);
      }
      const m = this.state === 'result' && f.cheer > 0 ? 1.3 : (f.falling ? -0.2 : 1);
      c.mouth.rotation.z = lerp(0, Math.PI, clamp((m + 1) / 2, 0, 1));
      if (c.tail) c.tail.rotation.y = Math.sin(this.time * 8 + f.side) * 0.3 * (0.5 + sp * 0.2);
      if (c.arms) c.arms.forEach((arm) => {
        const side = arm.userData.side;
        const up = this.state === 'result' && f.cheer > 0 ? 1 : 0.25;
        arm.rotation.z = side * (0.15 + up * 1.7 + Math.sin(this.time * 10 + side) * 0.1);
      });
      if (c.wings) c.wings.forEach((w) => { w.rotation.z = -Math.sin(this.time * 22) * 0.5 * w.userData.side; });
      if (this.state === 'fight' && !f.falling) {
        c.bodyMat.emissiveIntensity = 0.04 + (f.lungeFlash > 0 ? 0.18 : 0);
        c.bodyMat.emissive.set(f.genome.palette.accent);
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
      opponentSummary: this.opponent ? this.opponent.genome.summary : null,
      opponentStats: this.opponent ? Object.fromEntries(Object.entries(this.opponent.stats).map(([k, v]) => [k, +v.toFixed(2)])) : null,
      playerStats: this.player ? Object.fromEntries(Object.entries(this.player.stats).map(([k, v]) => [k, +v.toFixed(2)])) : null,
    };
  }
}
