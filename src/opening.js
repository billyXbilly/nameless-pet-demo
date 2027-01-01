import * as THREE from 'three';
import { clamp, TAU } from './utils.js';
import { buildCreature, disposeCreature, baseGenome } from './genome.js';
import { FRIEND_KINDS } from './bodies.js';
import { makeContactShadow } from './clay.js';

/* ================================================================== v8.1 guided first-visit opening
   On the very first visit (no saved choice yet) three matte-clay friends — Pebble · Blocky · Seed — stand side
   by side on the studio floor. The DOM guides (index.html #opening-ui) say “Pick a friend”, and the flow is
   two-step so nobody gets teleported by a stray tap:

     tap a friend   → onSelect(i, kind): it hops happily, grows & comes forward, the others step back,
                      the camera leans in and the name card slides up (name · one-line trait · Back / Pick)
     Pick button    → confirm(): the big over-the-top happy celebration, then after ~0.95 s onPick(kind)
     Back button    → cancel(): back to the wide line-up, card slides away
   The creature itself still never speaks: only wiggles, hops and faces. */

export const OPENING_KINDS = FRIEND_KINDS; // [0, 1, 3] blue_pebble · green_block · cream_seed (no yellow_grain)

/* simple-English name + one-line trait shown on the pick card */
export const OPENING_META = {
  0: { name: 'Pebble', trait: 'Calm & round' },
  1: { name: 'Blocky', trait: 'Strong & boxy' },
  3: { name: 'Seed', trait: 'Small & gentle' },
};

/* contact-shadow size factor per body kind (flat pebble spreads widest) */
function shadowKind(kind) { return kind === 0 ? 1.28 : kind === 3 ? 0.95 : 1.0; }

export class OpeningScene {
  constructor({ scene, effects, audio, onPick, onSelect }) {
    this.scene = scene;
    this.effects = effects;
    this.audio = audio;
    this.onPick = onPick || (() => {});
    this.onSelect = onSelect || (() => {});
    this.preview = -1;         // friend currently previewed (card open) but not confirmed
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
        sel: false, dispScale: 1, zCur: null,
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
    this.preview = -1;
    this.pickDone = false;
    this.t = 0;
    this.group.visible = true;
    for (const e of this.entries) {
      e.pick = false; e.pickT = 0; e.sel = false; e.dispScale = 1; e.zCur = null;
      e.hopT = 1; e.hopY = 0; e.hopQueued = 0;
      e.squash = 0; e.squashVel = 0;
      e.c.face.setExpr('calm', { instant: true });
      e.c.face.setLook(0, 0);
      e.root.visible = true;
      e.root.position.set(e.x, 0, e.z);
      e.root.scale.setScalar(1);
      e.shadow.visible = true;
    }
  }
  /** the index of the friend currently previewed on the card (-1 = nobody) */
  previewIndex() { return this.preview; }
  previewKind() { return this.preview >= 0 && this.entries[this.preview] ? this.entries[this.preview].kind : null; }

  close() {
    this.active = false;
    this.group.visible = false;
  }

  /** normalized pointer (−1..1) — the three creatures glance gently toward the finger/cursor */
  setPointer(nx, ny) {
    this.ptr.x = clamp(nx, -1, 1);
    this.ptr.y = clamp(ny, -1, 1);
  }

  /** step 1 — tap a friend: preview it (hop + happy face + zoom-in + name card); nothing is committed yet */
  select(i) {
    if (this.picked >= 0 || !this.entries[i]) return;
    if (this.preview === i) return;
    this.preview = i;
    const e = this.entries[i];
    for (const o of this.entries) {
      o.sel = o === e;
      o.pick = false; o.pickT = 0;
    }
    this.audio.unlock && this.audio.unlock();
    this.audio.play('pop');
    e.c.face.setExpr('happy', { dur: 0.9, instant: false });
    e.hopT = 0; e.hopDur = 0.36; e.hopH = 0.17; e.hopQueued = 1;
    e.squashVel += 1.4;
    const c = new THREE.Vector3(e.x, e.c.bodyCenterY + 0.1, e.z);
    this.effects.ring(new THREE.Vector3(e.x, 0.04, e.z), { color: '#FFE8BC', from: 0.26, to: 1.5, dur: 0.55, opacity: 0.7 });
    this.effects.motes(c, { count: 10, colors: ['#FFF8E2', e.genome.color, '#FFE7B0'], speed: 0.85, up: 1.15, size: 0.26, life: 0.8, spread: 0.22 });
    this.onSelect(i, e.kind);
  }

  /** back to the wide line-up */
  cancel() {
    if (this.picked >= 0) return;
    if (this.preview < 0) return;
    this.preview = -1;
    for (const o of this.entries) { o.sel = false; }
    this.audio.play('pop', { pitch: 0.9 });
    this.onSelect(-1, null);
  }

  /** step 2 — Pick button: the over-the-top happy celebration, then hand the kind to app.js after ~0.95 s */
  confirm() {
    if (this.picked >= 0) return;
    if (this.preview < 0) return;
    const i = this.preview;
    this.picked = i;
    const e = this.entries[i];
    e.sel = false; e.pick = true; e.pickT = 0;
    e.c.face.setExpr('happy', { dur: 0.14, instant: true });
    e.hopT = 0; e.hopDur = 0.34; e.hopH = 0.30; e.hopQueued = 2;
    e.squashVel += 2.4;
    this.audio.unlock && this.audio.unlock();
    this.audio.play('happy');
    this.audio.play('sparkle');
    const c = new THREE.Vector3(e.x, e.c.bodyCenterY + 0.12, e.z);
    this.effects.ring(new THREE.Vector3(e.x, 0.04, e.z), { color: '#FFE3B0', from: 0.32, to: 2.4, dur: 0.75, opacity: 0.85 });
    this.effects.motes(c, { count: 22, colors: ['#FFF8E2', e.genome.color, '#FFE7B0'], speed: 1.25, up: 1.5, size: 0.30, life: 0.95, spread: 0.28 });
    this.effects.dust(new THREE.Vector3(e.x, 0.03, e.z), { count: 10, colors: [e.genome.color, '#EFE6D6', '#D8CBB6'], size: 0.36, speed: 0.65, spread: 0.26 });
    this.effects.burst(c, { count: 22, colors: ['#FFF1C4', '#FFE066', '#FFFFFF', '#FF9AA8', e.genome.color], speed: 1.5, up: 1.6, size: 0.44, life: 0.85, spread: 0.22 });
  }

  /** debug / test helper: select + confirm in one step (old _pickIndex behaviour) */
  _pickIndex(i) {
    if (this.picked >= 0 || !this.entries[i]) return;
    this.preview = i;
    this.confirm();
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
    if (best >= 0) this.select(best);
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
        if (e.hopT >= 1 && e.hopQueued === 0 && e.hopY === 0 && e.pickT < 0.8) {
          // joyful chain bounce — the over-the-top happy celebration
          e.hopT = 0; e.hopDur = 0.30; e.hopH = 0.24 + Math.random() * 0.06;
        }
      } else if (e.sel) {
        // previewed friend: eager little happy hops between glances
        e.nextHop -= dt * 1.6;
        if (e.nextHop <= 0 && e.hopT >= 1) {
          e.nextHop = 0.9 + Math.random() * 0.8;
          e.hopT = 0; e.hopDur = 0.30; e.hopH = 0.12;
          e.squashVel -= 0.9;
        }
      }

      // preview focus: chosen friend grows & steps forward, the others politely shrink back
      const wantS = this.preview < 0 ? 1 : (i === this.preview ? 1.16 : 0.86);
      e.dispScale += (wantS - e.dispScale) * (1 - Math.exp(-9 * dt));
      e.root.scale.setScalar(e.dispScale);
      if (e.zCur == null) e.zCur = e.z;
      const wantZ = this.preview < 0 ? e.z : (i === this.preview ? e.z + 0.30 : e.z - 0.06);
      e.zCur += (wantZ - e.zCur) * (1 - Math.exp(-7 * dt));

      // breathing + idle sway
      const br = Math.sin(this.t * 2.05 + e.phase);
      const sy = clamp(1 + e.squash + br * 0.017, 0.6, 1.45);
      const sxz = 1 / Math.sqrt(sy);
      e.squashG.scale.set(sxz, sy, sxz);
      e.root.position.set(e.x, e.hopY, e.zCur == null ? e.z : e.zCur);
      // glance toward the pointer a little, gently sway otherwise
      const toward = e.pick ? 0 : this.ptr.sx * 0.10;
      e.root.rotation.y = e.baseYaw + toward + Math.sin(this.t * 0.62 + e.phase) * 0.045;
      const tilt = e.pick ? Math.sin(e.pickT * 9) * 0.05 : Math.sin(this.t * 0.9 + e.phase) * 0.022 + this.ptr.sy * 0.03;
      e.pivotG.rotation.x = tilt;
      e.pivotG.rotation.z = Math.sin(this.t * 0.78 + e.phase * 1.3) * 0.02;
      // v8.1 soft-body clay: gentle breathing shimmer while idle, big bouncy ripple on pick
      if (e.c.soft) {
        e.c.soft.step(dt, {
          ax: this.ptr.sx * 4, az: this.ptr.sy * 3,
          squash: e.squash,
          energy: clamp(Math.abs(e.squash) * 2 + (e.hopT < 1 ? 0.4 : 0) + (e.pick ? 0.6 : 0), 0, 1),
          angry: 0, happy: e.pick ? 1 : 0, breathe: this.t * 2.05 + e.phase,
        });
      }

      // face: calm dots by default; previewed / picked friend beams with the big happy sparkles
      const wantExpr = (e.pick || e.sel) ? 'happy' : 'calm';
      if (e.c.face && e.c.face.expr !== wantExpr) e.c.face.setExpr(wantExpr, e.pick ? { dur: 0.14 } : { dur: 0.5 });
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
      const sh = clamp(1.02 - e.hopY * 1.6, 0.6, 1.05) * shadowKind(e.kind) * e.dispScale;
      e.shadow.scale.setScalar(sh);
      e.shadow.position.set(e.x, 0.006, (e.zCur == null ? e.z : e.zCur) + 0.02);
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
