import * as THREE from 'three';
import { clamp, TAU } from './utils.js';
import { buildCreature, disposeCreature, baseGenome } from './genome.js';
import { makeContactShadow } from './clay.js';

/* ================================================================== v7.1 wordless first-visit opening
   On the very first visit (no saved choice yet) three matte-clay creatures — 파란 넙적이 · 초록 각돌 · 크림 쌀알 —
   stand side by side on the studio floor with ZERO text. Each breathes, sways and blinks on its own.
   Tapping one makes it hop happily, rings a soft clay ring + light motes, and after ~0.95 s hands its kind
   to app.js (which boots the normal room with that creature and stores the choice in localStorage). */

export const OPENING_KINDS = [0, 1, 3]; // blue_pebble · green_block · cream_seed

/* contact-shadow size factor per body kind (flat pebble spreads widest) */
function shadowKind(kind) { return kind === 0 ? 1.28 : kind === 3 ? 0.95 : 1.0; }

export class OpeningScene {
  constructor({ scene, effects, audio, onPick }) {
    this.scene = scene;
    this.effects = effects;
    this.audio = audio;
    this.onPick = onPick || (() => {});
    this.group = new THREE.Group();
    this.group.visible = false;
    scene.add(this.group);
    this.entries = [];
    this.active = false;
    this.t = 0;
    this.picked = -1;
    this.pickDone = false;
    this.ptr = { x: 0, y: 0, sx: 0, sy: 0 };
    this.spacing = 1.32;
    this._build();
  }

  _build() {
    for (let i = 0; i < OPENING_KINDS.length; i++) {
      const kind = OPENING_KINDS[i];
      const seed = (101 + kind * 37) >>> 0;
      const genome = baseGenome(seed, kind);
      const c = buildCreature(genome);
      const root = new THREE.Group();
      const squashG = new THREE.Group();
      const pivotG = new THREE.Group();
      root.add(squashG); squashG.add(pivotG);
      pivotG.position.y = c.bodyCenterY;
      pivotG.add(c.group);
      this.group.add(root);
      const shadow = makeContactShadow(0.62);
      this.group.add(shadow);
      const e = {
        kind, genome, c, root, squashG, pivotG, shadow,
        x: 0, z: 0.02, baseYaw: 0, phase: i * 1.37,
        t: 0, hopT: 1, hopDur: 0.32, hopH: 0.05, hopQueued: 0, hopY: 0,
        squash: 0, squashVel: 0, nextHop: 1.4 + i * 0.9,
        pick: false, pickT: 0, lookX: 0, lookY: 0,
        baseScale: 1,
      };
      this.entries.push(e);
      this._applyBase(genome.color || null, c);
    }
    this.setLayout(window.innerWidth / Math.max(1, window.innerHeight));
  }

  _applyBase(colorHex, c) {
    void colorHex; void c;
  }

  /** v8: rebuild every candidate with the current model source (called when a .glb arrives late) */
  refreshCreatures() {
    for (const e of this.entries) {
      const old = e.c;
      if (old && old.face && old.face.dispose) old.face.dispose();
      disposeCreature(old);
      const c = buildCreature(e.genome);
      e.c = c;
      e.pivotG.position.y = c.bodyCenterY;
      e.pivotG.add(c.group);
      c.face.setExpr('calm', { instant: true });
      c.face.setLook(e.lookX || 0, e.lookY || 0);
      e.shadow.scale.setScalar(shadowKind(e.kind) * 1.02);
    }
  }

  /** side-by-side layout: wide screens spread out, portrait phones tuck together so all three fit */
  setLayout(aspect) {
    const s = aspect < 0.8 ? 0.84 : aspect < 1.15 ? 1.12 : 1.34;
    this.spacing = s;
    const xs = [-s, 0, s];
    const zs = [0.06, -0.02, 0.06];
    const yaws = [0.27, 0.0, -0.27];
    for (let i = 0; i < this.entries.length; i++) {
      const e = this.entries[i];
      e.x = xs[i]; e.z = zs[i]; e.baseYaw = yaws[i];
      e.root.position.set(e.x, 0, e.z);
      e.root.rotation.y = e.baseYaw;
      e.shadow.position.set(e.x, 0.006, e.z + 0.02);
    }
  }

  open() {
    this.active = true;
    this.picked = -1;
    this.pickDone = false;
    this.t = 0;
    this.group.visible = true;
    for (const e of this.entries) {
      e.pick = false; e.pickT = 0;
      e.hopT = 1; e.hopY = 0; e.hopQueued = 0;
      e.squash = 0; e.squashVel = 0;
      e.c.face.setExpr('calm', { instant: true });
      e.c.face.setLook(0, 0);
      e.root.visible = true;
      e.shadow.visible = true;
    }
  }

  close() {
    this.active = false;
    this.group.visible = false;
  }

  /** normalized pointer (−1..1) — the three creatures glance gently toward the finger/cursor */
  setPointer(nx, ny) {
    this.ptr.x = clamp(nx, -1, 1);
    this.ptr.y = clamp(ny, -1, 1);
  }

  _pickIndex(i) {
    if (this.picked >= 0 || !this.entries[i]) return;
    this.picked = i;
    const e = this.entries[i];
    e.pick = true; e.pickT = 0;
    e.c.face.setExpr('happy', { dur: 0.14 });
    e.hopT = 0; e.hopDur = 0.34; e.hopH = 0.26; e.hopQueued = 1;
    e.squashVel += 2.0;
    this.audio.unlock && this.audio.unlock();
    this.audio.play('happy');
    this.audio.play('sparkle');
    const c = new THREE.Vector3(e.x, e.c.bodyCenterY + 0.1, e.z);
    this.effects.ring(new THREE.Vector3(e.x, 0.04, e.z), { color: '#FFE3B0', from: 0.32, to: 2.2, dur: 0.75, opacity: 0.8 });
    this.effects.motes(c, { count: 16, colors: ['#FFF8E2', e.genome.color, '#FFE7B0'], speed: 1.05, up: 1.3, size: 0.28, life: 0.9, spread: 0.26 });
    this.effects.dust(new THREE.Vector3(e.x, 0.03, e.z), { count: 8, colors: [e.genome.color, '#EFE6D6', '#D8CBB6'], size: 0.34, speed: 0.6, spread: 0.24 });
    this.effects.burst(c, { count: 12, colors: ['#FFF1C4', '#FFFFFF', e.genome.color], speed: 1.1, up: 1.3, size: 0.34, life: 0.75, spread: 0.2 });
  }

  /** screen-space hit test → index of tapped creature (−1 if none) */
  hit(clientX, clientY, camera, w, h) {
    if (!this.active || this.picked >= 0) return -1;
    let best = -1, bestD = Infinity;
    const v = new THREE.Vector3();
    for (let i = 0; i < this.entries.length; i++) {
      const e = this.entries[i];
      v.set(e.x, e.hopY + e.c.bodyCenterY, e.z).project(camera);
      if (v.z >= 1) continue;
      const sx = (v.x * 0.5 + 0.5) * w;
      const sy = (-v.y * 0.5 + 0.5) * h;
      const d = Math.hypot(clientX - sx, clientY - sy);
      const reach = Math.max(64, Math.min(w, h) * 0.19);
      if (d < reach && d < bestD) { bestD = d; best = i; }
    }
    if (best >= 0) this._pickIndex(best);
    return best;
  }

  /** screen positions for verification / debug */
  screenPositions(camera, w, h) {
    const v = new THREE.Vector3();
    return this.entries.map((e) => {
      v.set(e.x, e.hopY + e.c.bodyCenterY, e.z).project(camera);
      return { kind: e.kind, x: (v.x * 0.5 + 0.5) * w, y: (-v.y * 0.5 + 0.5) * h };
    });
  }

  update(dt, camera) {
    if (!this.active) return;
    dt = Math.min(dt, 0.05);
    this.t += dt;
    const kPtr = 1 - Math.exp(-5 * dt);
    this.ptr.sx += (this.ptr.x - this.ptr.sx) * kPtr;
    this.ptr.sy += (this.ptr.y - this.ptr.sy) * kPtr;

    for (let i = 0; i < this.entries.length; i++) {
      const e = this.entries[i];
      e.t += dt;
      // little hop spring
      if (e.hopT < 1) {
        e.hopT = Math.min(1, e.hopT + dt / e.hopDur);
        e.hopY = Math.sin(e.hopT * Math.PI) * e.hopH;
        if (e.hopT >= 1) {
          e.hopY = 0; e.squashVel -= 1.5;
          if (e.hopQueued > 0) {
            e.hopQueued -= 1;
            e.hopT = 0; e.hopDur = 0.32; e.hopH = e.pick ? 0.21 : 0.06;
          }
        }
      } else if (!e.pick) {
        e.nextHop -= dt;
        if (e.nextHop <= 0) {
          e.nextHop = 2.3 + Math.random() * 2.6;
          e.hopT = 0; e.hopDur = 0.30; e.hopH = 0.045;
          e.squashVel -= 0.55;
        }
      }
      // squash spring
      e.squashVel += (-150 * e.squash - 11 * e.squashVel) * dt;
      e.squash = clamp(e.squash + e.squashVel * dt, -0.22, 0.26);

      if (e.pick) {
        e.pickT += dt;
        if (e.pickT > 0.36 && e.hopT >= 1 && e.hopQueued === 0 && e.hopY === 0) {
          // second joyful bounce
          e.hopT = 0; e.hopDur = 0.32; e.hopH = 0.17;
        }
      }

      // breathing + idle sway
      const br = Math.sin(this.t * 2.05 + e.phase);
      const sy = clamp(1 + e.squash + br * 0.017, 0.6, 1.45);
      const sxz = 1 / Math.sqrt(sy);
      e.squashG.scale.set(sxz, sy, sxz);
      e.root.position.set(e.x, e.hopY, e.z);
      // glance toward the pointer a little, gently sway otherwise
      const toward = e.pick ? 0 : this.ptr.sx * 0.10;
      e.root.rotation.y = e.baseYaw + toward + Math.sin(this.t * 0.62 + e.phase) * 0.045;
      const tilt = e.pick ? Math.sin(e.pickT * 9) * 0.05 : Math.sin(this.t * 0.9 + e.phase) * 0.022 + this.ptr.sy * 0.03;
      e.pivotG.rotation.x = tilt;
      e.pivotG.rotation.z = Math.sin(this.t * 0.78 + e.phase * 1.3) * 0.02;

      // eyes: blink + soft pointer gaze
      const lx = clamp(this.ptr.sx - (e.x / 2.4), -1, 1) * 0.55;
      const ly = clamp(this.ptr.sy * 0.5, -0.6, 0.6);
      e.lookX += (lx - e.lookX) * kPtr;
      e.lookY += (ly - e.lookY) * kPtr;
      if (e.c.face) {
        e.c.face.setLook(e.lookX, e.lookY);
        e.c.face.setTremble(0);
        e.c.face.update(dt);
      }

      // contact shadow follows the hop
      const sh = clamp(1.02 - e.hopY * 1.6, 0.6, 1.05) * shadowKind(e.kind);
      e.shadow.scale.setScalar(sh);
      e.shadow.material.opacity = clamp(0.62 - e.hopY * 1.4, 0.22, 0.7);

      if (e.pick && !this.pickDone && e.pickT >= 0.95) {
        this.pickDone = true;
        this.onPick(e.kind);
      }
    }
    void camera; void TAU;
  }

  dispose() {
    for (const e of this.entries) {
      if (e.c && e.c.face && e.c.face.dispose) e.c.face.dispose();
      disposeCreature(e.c);
      if (e.shadow) {
        e.shadow.geometry.dispose();
        if (e.shadow.material) e.shadow.material.dispose();
      }
      this.group.remove(e.root);
      this.group.remove(e.shadow);
    }
    this.entries = [];
    if (this.group.parent) this.group.parent.remove(this.group);
  }
}
