import * as THREE from 'three';
import { clamp } from './utils.js';

const GRAVITY = 16.5;
const FIXED = 1 / 120;
const MAX_SPEED = 12;
const ROOM_RADIUS = 5.3;

let UID = 1;

export class Body {
  constructor(spec, group, position) {
    this.uid = UID++;
    this.spec = spec;
    this.group = group;
    this.pos = position.clone();
    this.vel = new THREE.Vector3();
    this.r = spec.colliderR;
    this.mass = Math.max(0.15, spec.mass);
    this.invMass = 1 / this.mass;
    this.elasticity = clamp(spec.elasticity, 0.02, 0.98);
    this.rollFactor = spec.rollFactor ?? 0.15;
    this.upright = !!spec.upright;
    this.sleeping = false;
    this.sleepTimer = 0;
    this.onGround = false;
    this.onRamp = false;
    this.quat = new THREE.Quaternion();
    this.tiltQuat = new THREE.Quaternion();
    this.yaw = (Math.random() - 0.5) * 0.8;
    this.spinAxis = new THREE.Vector3();
    this.observed = false;
    this.observing = false;
    this.age = 0;
    this.alpha = 1;
    this.dropFrom = this.pos.y;
    this.bounceCount = 0;
    this.lastBounceY = 0;
  }
}

export class PhysicsWorld {
  constructor() {
    this.bodies = [];
    this.ramp = null;
    this.onImpact = null; // (body, strength, kind)
    this.accum = 0;
  }

  add(spec, group, position, velocity) {
    const b = new Body(spec, group, position);
    if (velocity) b.vel.copy(velocity);
    this.bodies.push(b);
    this.wakeNear(b.pos, 1.2);
    return b;
  }

  remove(body) {
    const i = this.bodies.indexOf(body);
    if (i >= 0) this.bodies.splice(i, 1);
    if (body.group.parent) body.group.parent.remove(body.group);
  }

  clear() {
    for (const b of this.bodies) if (b.group.parent) b.group.parent.remove(b.group);
    this.bodies = [];
  }

  wake(body) {
    body.sleeping = false;
    body.sleepTimer = 0;
  }

  wakeNear(pos, radius) {
    for (const b of this.bodies) {
      if (b.sleeping && b.pos.distanceTo(pos) < radius + b.r) this.wake(b);
    }
  }

  applyImpulse(body, impulse, wake = true) {
    if (wake) this.wake(body);
    body.vel.addScaledVector(impulse, body.invMass);
    const sp = body.vel.length();
    if (sp > MAX_SPEED) body.vel.multiplyScalar(MAX_SPEED / sp);
  }

  // ground height under (x,z), from the floor + optional rail/ramp structure
  groundAt(x, z) {
    let h = 0;
    let slope = null;
    if (this.ramp) {
      const rp = this.ramp;
      const dx = x - rp.low.x, dz = z - rp.low.z;
      const u = dx * rp.dir.x + dz * rp.dir.y;
      const perp = -dx * rp.dir.y + dz * rp.dir.x;
      if (u >= 0 && u <= rp.length && Math.abs(perp) <= rp.width * 0.5) {
        h = (rp.height * u) / rp.length;
        slope = { x: -rp.dir.x * (rp.height / rp.length), z: -rp.dir.y * (rp.height / rp.length) };
      }
    }
    return { h, slope };
  }

  update(dt) {
    dt = Math.min(dt, 0.05);
    this.accum += dt;
    let steps = 0;
    while (this.accum >= FIXED && steps < 6) {
      this._step(FIXED);
      this.accum -= FIXED;
      steps++;
    }
    if (steps === 6) this.accum = 0;
    this._syncVisual(dt);
  }

  _step(dt) {
    const bodies = this.bodies;
    for (const b of bodies) b.age += dt;

    // integrate awake bodies
    for (const b of bodies) {
      if (b.sleeping) continue;
      b.vel.y -= GRAVITY * dt;

      const g = this.groundAt(b.pos.x, b.pos.z);
      const groundH = g.h + b.r;
      const wasAir = !b.onGround;

      // ramp slope acceleration for grounded bodies
      if (g.slope && b.pos.y <= groundH + 0.08) {
        const sLen = Math.hypot(g.slope.x, g.slope.z);
        if (sLen > 0.001) {
          const a = GRAVITY * 0.82 * (sLen / Math.sqrt(1 + sLen * sLen));
          b.vel.x += (g.slope.x / sLen) * a * dt;
          b.vel.z += (g.slope.z / sLen) * a * dt;
        }
        b.onRamp = true;
      } else {
        b.onRamp = false;
      }

      // air drag
      b.vel.x *= Math.exp(-0.12 * dt * 6);
      b.vel.z *= Math.exp(-0.12 * dt * 6);

      // speed clamp
      const sp = b.vel.length();
      if (sp > MAX_SPEED) b.vel.multiplyScalar(MAX_SPEED / sp);

      b.pos.addScaledVector(b.vel, dt);

      // floor / ramp contact
      b.onGround = false;
      if (b.pos.y <= groundH) {
        b.pos.y = groundH;
        if (b.vel.y < 0) {
          const impact = -b.vel.y;
          if (impact > 1.0) {
            if (this.onImpact && b.age > 0.05) this.onImpact(b, impact, 'ground');
            b.bounceCount++;
            if (!b.observed) b.vel.y = impact * b.elasticity;
            else b.vel.y = impact * b.elasticity * 0.8;
            if (b.vel.y < 0.9) b.vel.y = 0;
          } else {
            b.vel.y = 0;
          }
        }
        // friction on the ground
        const fric = b.onRamp ? 0.5 : (b.rollFactor >= 0.8 ? 0.55 : (b.rollFactor >= 0.4 ? 1.4 : 3.6));
        const dampF = Math.exp(-fric * dt * (b.rollFactor >= 0.8 ? 1 : 2.2));
        if (b.vel.y === 0) {
          b.vel.x *= dampF; b.vel.z *= dampF;
        }
        b.onGround = b.vel.y === 0;
      }

      // keep inside the room (soft circular wall)
      const dist = Math.hypot(b.pos.x, b.pos.z);
      if (dist > ROOM_RADIUS) {
        const nx = b.pos.x / dist, nz = b.pos.z / dist;
        b.pos.x = nx * ROOM_RADIUS; b.pos.z = nz * ROOM_RADIUS;
        const vn = b.vel.x * nx + b.vel.z * nz;
        if (vn > 0) {
          b.vel.x -= vn * nx * 1.4; b.vel.z -= vn * nz * 1.4;
        }
      }

      // sleep
      if (b.onGround && b.vel.lengthSq() < 0.012) {
        b.sleepTimer += dt;
        if (b.sleepTimer > 0.55) {
          b.sleeping = true;
          b.vel.set(0, 0, 0);
        }
      } else {
        b.sleepTimer = 0;
      }
    }

    // pairwise collisions
    for (let i = 0; i < bodies.length; i++) {
      for (let j = i + 1; j < bodies.length; j++) {
        const a = bodies[i], b = bodies[j];
        if (a.sleeping && b.sleeping) continue;
        const dx = b.pos.x - a.pos.x, dy = b.pos.y - a.pos.y, dz = b.pos.z - a.pos.z;
        const distSq = dx * dx + dy * dy + dz * dz;
        const minD = a.r + b.r;
        if (distSq >= minD * minD || distSq < 1e-8) continue;
        const dist = Math.sqrt(distSq);
        const nx = dx / dist, ny = dy / dist, nz = dz / dist;
        const overlap = minD - dist;
        const totalInv = a.invMass + b.invMass;
        const pushA = overlap * (a.invMass / totalInv);
        const pushB = overlap * (b.invMass / totalInv);
        a.pos.x -= nx * pushA; a.pos.y -= ny * pushA * 0.4; a.pos.z -= nz * pushA;
        b.pos.x += nx * pushB; b.pos.y += ny * pushB * 0.4; b.pos.z += nz * pushB;
        const rvx = b.vel.x - a.vel.x, rvy = b.vel.y - a.vel.y, rvz = b.vel.z - a.vel.z;
        const vn = rvx * nx + rvy * ny + rvz * nz;
        if (vn < 0) {
          const e = Math.min(a.elasticity, b.elasticity) * 0.7;
          const jImp = (-(1 + e) * vn) / totalInv;
          a.vel.x -= nx * jImp * a.invMass; a.vel.y -= ny * jImp * a.invMass; a.vel.z -= nz * jImp * a.invMass;
          b.vel.x += nx * jImp * b.invMass; b.vel.y += ny * jImp * b.invMass; b.vel.z += nz * jImp * b.invMass;
          if (Math.abs(vn) > 1.4 && this.onImpact) this.onImpact(a, Math.abs(vn) * 0.6, 'object');
          this.wake(a); this.wake(b);
        }
      }
    }
  }

  _syncVisual(dt) {
    const up = new THREE.Vector3(0, 1, 0);
    const axis = new THREE.Vector3();
    const q = new THREE.Quaternion();
    for (const b of this.bodies) {
      b.group.position.copy(b.pos);
      const speed = Math.hypot(b.vel.x, b.vel.z);
      if (b.rollFactor >= 0.45) {
        // rolling without slipping around the ground normal
        if (speed > 0.01) {
          axis.set(-b.vel.z, 0, b.vel.x).normalize(); // up × v
          const angle = (speed * dt) / Math.max(0.12, b.r) * b.rollFactor;
          q.setFromAxisAngle(axis, angle);
          b.quat.premultiply(q);
        }
        b.group.quaternion.copy(b.quat);
      } else {
        // upright-ish objects: lean with motion, restore when still
        const leanAngle = clamp(speed * 0.09, 0, 0.4) * b.rollFactor * 2.2;
        if (speed > 0.02) {
          axis.set(-b.vel.z, 0, b.vel.x).normalize();
          b.tiltQuat.setFromAxisAngle(axis, leanAngle);
        } else {
          b.tiltQuat.slerp(new THREE.Quaternion(), 1 - Math.exp(-4 * dt));
        }
        q.setFromAxisAngle(up, b.yaw);
        b.quat.copy(b.tiltQuat).multiply(q);
        b.group.quaternion.copy(b.quat);
      }
      // gentle pop-in scale handled in main loop via body.scale
    }
  }
}
