import * as THREE from 'three';
import {
  clamp, lerp, damp, angleLerp, shortAngle, easeOutCubic, easeInOutQuad, easeOutBack, TAU,
} from './utils.js';
import { buildCreature, disposeCreature, baseGenome } from './genome.js';
import { Brain } from './behavior.js';
import { traitForGenome } from './traits.js';
import { makeContactShadow } from './clay.js';

const K_SQUASH = 190;
const C_SQUASH = 13;
const _swayEuler = new THREE.Euler();
const _swayQuat = new THREE.Quaternion();

/* delayed sample from the body-acceleration history (traveling-wave attachment lag) */
function delayedSample(hist, t) {
  if (!hist || !hist.length) return { ax: 0, ay: 0, az: 0 };
  if (t <= hist[0].t) return hist[0];
  for (let i = hist.length - 1; i >= 0; i--) if (hist[i].t <= t) return hist[i];
  return hist[0];
}

/* ================================================================== v7 matte-clay creature runtime
   Motion, autonomous behaviour (behavior.js Brain), the six-expression state machine (face.js) and the
   identity-preserving evolution beat. Everything is body language — no words. */

const STATE_EXPR = {
  idle: 'calm', wander: 'calm', stare: 'calm', wake: 'sleepy',
  curio: 'curious', beg: 'curious', startled: 'curious',
  playhop: 'happy', evolveCharge: 'happy',
  cradle: 'sleepy', sulky: 'sulky', angry: 'angry',
};

export class Pet {
  constructor({ scene, effects, audio, physics, hooks, symbols }) {
    this.scene = scene;
    this.effects = effects;
    this.audio = audio;
    this.physics = physics;
    this.symbols = symbols || null;
    this.hooks = hooks || {};

    this.root = new THREE.Group();
    this.squashG = new THREE.Group();
    this.pivotG = new THREE.Group();
    this.root.add(this.squashG);
    this.squashG.add(this.pivotG);
    scene.add(this.root);

    this.shadow = makeContactShadow(0.62);
    scene.add(this.shadow);

    this.pos = { x: -0.60, z: 0.14 };
    this.home = { x: -0.60, z: 0.14 };
    this.yaw = 0.12;
    this.targetYaw = 0.12;
    this.vel = { x: 0, z: 0 };
    this._prevPos = { x: this.pos.x, z: this.pos.z };

    this.baseY = 0;
    this.baseYTarget = 0;
    this.hopY = 0;
    this.hopT = 1; this.hopDur = 0.34; this.hopHeight = 0.16;
    this.hopQueued = 0;
    // v7.1.2 elastic hop state: anticipation crouch → stretch launch → air arc → landing squish
    this.anticT = 0; this.anticDurTotal = 0; this.pendingHop = null; this._anticLean = 0;
    this.airStretch = 0; this.hopDust = false; this.hopStretchK = 1; this.hopSound = false;
    // v7.1.2 touch: petting / dragging by the finger
    this._dragging = false; this.dragTarget = null; this._dragStroke = 0; this._strokes = 0; this._fling = null;

    this.squash = 0; this.squashVel = 0;
    this.tilt = 0; this.tiltTarget = 0;
    this.tiltSide = 1;
    this.settle = 0; // sleepy low settle
    this.breath = 0;
    this.tremble = 0;
    this.scaleExtra = 1;

    this.t = 0;
    this.state = 'idle';
    this.stateT = 0;
    this.stateDur = 0;
    this.idleT = 0;
    this.queue = [];
    this.phase = null;
    this.currentBody = null;

    this.genome = null;
    this.creature = null;
    this.ancestors = [];
    this.pendingGenome = null;
    this.returnedFromBattle = false;

    this.exprName = 'calm';
    this.exprOverride = null; // { name, t }
    this._pendingExpr = null; // { name, delay }
    this.exprHoldQueue = [];

    this.brain = new Brain();
    this.trait = null;
    this._thinkPause = 0;

    // gaze
    this.gazeActive = false;
    this.gazeTarget = new THREE.Vector3(0, 0.8, 3);
    this.lookAt = null; // world point to glance at (object)
    this._lookSm = new THREE.Vector3(0, 0.8, 3);

    // reactions
    this.greet = null;
    this.greetCooldown = 0;
    this.greetLog = [];
    this.onboarding = null;
    this.onboardGetPoint = null;
    this.voice = null;
    this.voiceLog = [];
    this.listening = false;

    // cradle
    this._zzzT = 0;
    this._cradleDelay = 0;
    this._restRestore = 0;

    // wobble etc
    this.pokeTimes = [];
    this._blink = 0;
    this._evolve = null;
    this._sulkyDir = { x: 0, z: 0 };
    this._swayT = 0;
    this._driveHist = [];
    this._prevVx = 0; this._prevVz = 0; this._prevHopVy = 0;

    this.buildGenome(null, 1);
  }

  /* ------------------------------------------------ model */
  buildGenome(genome, seed = 1) {
    this.genome = genome || baseGenome(seed, 0);
    this.trait = traitForGenome(this.genome);
    this.trait = this.trait || traitForGenome({ seed });
    this.brain.setGenome(this.genome);
    this._attachModel(this.genome);
  }

  _attachModel(genome) {
    if (this.creature) {
      disposeCreature(this.creature);
      if (this.creature && this.creature.face) this.creature.face.dispose();
    }
    const c = buildCreature(genome);
    this.pivotG.position.y = c.bodyCenterY;
    this.pivotG.add(c.group);
    this.creature = c;
    this._lookYaw = 0;
    this.pivotG.rotation.y = 0;
    this._setExpr(this._deriveExpr(), true);
  }

  get colliderR() { return this.creature ? this.creature.colliderR : 0.42; }
  get bodyCenterY() { return this.creature ? this.creature.bodyCenterY : 0.3; }
  get kind() { return this.genome ? this.genome.kind : 0; }

  _center() { return new THREE.Vector3(this.pos.x, this.baseY + this.hopY + this.bodyCenterY, this.pos.z); }
  _ground() { return new THREE.Vector3(this.pos.x, this.baseY + 0.04, this.pos.z); }

  /* ------------------------------------------------ expression control */
  _deriveExpr() {
    if (this.state === 'cradle') return this._cradleDelay > 0.85 ? 'sleepy' : 'calm';
    if (this.state === 'evolveCharge' && this._evolve && this._evolve.t < 0.2) return 'calm';
    return STATE_EXPR[this.state] || 'calm';
  }

  _setExpr(name, instant = false) {
    if (this.exprName === name && !instant) return;
    this.exprName = name;
    if (this.creature && this.creature.face) {
      this.creature.face.setExpr(name, instant ? { instant: true } : {});
    }
  }

  /** explicit expression preview / reaction; holds `hold` seconds then returns to the behaviour baseline */
  setExpression(name, hold = 2.4) {
    if (this.state === 'evolveCharge') return false;
    // body language lead: tilt starts now, the eyes follow ~0.12 s later for 'curious'
    if (name === 'curious') {
      this.tiltSide = Math.random() < 0.5 ? -1 : 1;
      this.tiltTarget = 0.19 * this.tiltSide;
      this._pendingExpr = { name, delay: 0.13 };
    } else {
      this._pendingExpr = null;
      this._setExpr(name);
    }
    if (name === 'happy') this._doubleHop();
    if (name === 'sulky') this._scootBack();
    if (name === 'sleepy') this._beginSettle();
    this.exprOverride = { name, t: hold };
    void this.exprHoldQueue;
    return true;
  }

  cycleExpression() {
    const order = ['calm', 'happy', 'curious', 'sleepy', 'sulky', 'angry'];
    const cur = this.exprOverride ? this.exprOverride.name : this.exprName;
    const i = order.indexOf(cur);
    const next = order[(i + 1) % order.length];
    this.setExpression(next, next === 'angry' ? 2.2 : 2.6);
    return next;
  }

  _doubleHop() {
    if (this.state === 'cradle' || this.state === 'evolveCharge') return;
    this.hopQueued = Math.max(this.hopQueued, 2);
    if (this.hopT >= 1 && this.anticT <= 0) this._startHop(0.20, 0.30, { antic: 0.085, sound: false });
  }

  _scootBack() {
    const fx = Math.sin(this.yaw), fz = Math.cos(this.yaw);
    this._sulkyDir = { x: -fx, z: -fz };
    this._sulkScootT = 0;
  }

  _beginSettle() { this._settleWant = 1; }

  /* ------------------------------------------------ external events */
  setListening(on) {
    const v = !!on;
    if (this.listening === v) return;
    this.listening = v;
    if (v && this.state === 'cradle') this._setState('wake', 0.7);
  }

  wake() {
    if (this.state === 'cradle') {
      this._setState('wake', 0.6);
    }
    if (this.state === 'beg' || this.state === 'curio') {
      this._setState('idle', 0);
    }
  }

  startOnboarding(getPoint, dur = 10) {
    this.onboarding = { t: 0, dur, waves: 0, nextWave: 2.6 };
    this.onboardGetPoint = getPoint || null;
  }
  stopOnboarding() { this.onboarding = null; this.onboardGetPoint = null; }

  greetWave(reason = 'hello') {
    if (this.state === 'evolveCharge' || this.state === 'cradle') return false;
    if (this.greetCooldown > 0) return false;
    this.greetCooldown = 2.2;
    this.greet = { t: 0, dur: 1.5, reason };
    this.greetLog.push({ reason, at: +this.t.toFixed(2) });
    if (this.greetLog.length > 10) this.greetLog.shift();
    this.greetCooldown = 2.2;
    this.audio.play('happy');
    this.squashVel -= 1.2;
    this.hopQueued = Math.max(this.hopQueued, 1);
    this.setExpression('happy', 1.3);
    if (this.symbols) this.symbols.pop('spark', new THREE.Vector3(this.pos.x + 0.25, this.bodyCenterY * 2 + 0.34, this.pos.z), { scale: 0.2 });
    return true;
  }

  reactVoice(kind, opts = {}) {
    if (this.state === 'evolveCharge') return false;
    if (this.state === 'cradle' && !['sleep', 'stretch', 'sleepy'].includes(kind)) this._setState('wake', 0.6);
    this.voice = { kind, t: 0, dur: opts.dur ?? 1.6, opts };
    this.voiceLog.push({ kind, at: +this.t.toFixed(2), text: opts.text || '' });
    if (this.voiceLog.length > 12) this.voiceLog.shift();
    const c = this._center();
    switch (kind) {
      case 'yes': case 'praise': case 'greet': case 'play':
        this.audio.play(kind === 'praise' ? 'giggle' : 'happy');
        this.effects.burst(c, { count: 6, colors: ['#fff1c4', '#fff'], speed: 1.0, up: 1.5, size: 0.34, life: 0.7 });
        this.setExpression('happy', 1.8);
        this.squashVel -= 1.1;
        break;
      case 'no': case 'sulk': case 'unsure':
        this.audio.play(kind === 'no' ? 'nope' : kind === 'sulk' ? 'sulk' : 'curious');
        this.setExpression('sulky', 2.0);
        break;
      case 'anger': case 'fight':
        this.audio.play('huff');
        this.setExpression('angry', 2.0);
        this.effects.burst(c, { count: 5, colors: ['#e6a08a', '#c2452f'], speed: 1.1, up: 1.4, size: 0.3, life: 0.6 });
        break;
      case 'sleep': case 'stretch': case 'sleepy':
        this.audio.play('sleepy');
        this.setExpression('sleepy', 2.4);
        break;
      default:
        this.audio.play('curious');
        this.setExpression('curious', 1.8);
    }
    return true;
  }

  reactTouch() { return this.reactVoice('praise'); }

  poke() {
    if (this.state === 'evolveCharge') return false;
    if (this.state === 'cradle') this._setState('wake', 0.6);
    // v7.1.2 immediate touch response: squash recoil + tiny hop + forced blink + curious head tilt + sound/symbol
    this.tiltSide = Math.random() < 0.5 ? -1 : 1;
    this.squashVel -= 3.0;
    this.audio.play('pop');
    this.audio.play('boing', { pitch: 1.15 + Math.random() * 0.2, gain: 0.32 });
    if (this.creature && this.creature.face) this.creature.face.blink();
    const c = this._center();
    this.effects.burst(c, { count: 5, colors: ['#fff1c4', '#fff'], speed: 0.8, up: 1.0, size: 0.28, life: 0.5 });
    this.effects.motes(c, { count: 4, colors: ['#FFF8E2', '#FFE7B0'], speed: 0.6, up: 0.9, size: 0.2, life: 0.5, spread: 0.2 });
    this._startHop(0.078, 0.25, { antic: 0, dust: false, sound: false });
    this.pokeTimes.push(this.t);
    this.pokeTimes = this.pokeTimes.filter((x) => this.t - x < 4.2);
    if (this.pokeTimes.length >= 3) {
      this.pokeTimes.length = 0;
      this.startSulk(2.6);
      return true;
    }
    if (this.brain && this.brain.energy < 0.22) { this.startStartled(); return true; }
    if (this.pokeTimes.length === 1) {
      // first touch → curious duck-head tilt (eyes follow 0.13 s later) + tiny spark
      this.setExpression('curious', 1.25);
      if (this.symbols) this.symbols.pop('spark', new THREE.Vector3(this.pos.x + 0.18, this.baseY + this.bodyCenterY * 2 + 0.16, this.pos.z), { scale: 0.15 });
    } else {
      this.setExpression('happy', 1.6);
      this.hopQueued = Math.max(this.hopQueued, 1);
      if (this.symbols) this.symbols.pop('note', new THREE.Vector3(this.pos.x + 0.22, this.baseY + this.bodyCenterY * 2 + 0.2, this.pos.z), { scale: 0.17 });
    }
    return true;
  }

  /* ------------------------------------------------ v7.1.2 drag & pet (쓰다듬기) */
  beginDrag() {
    if (this.state === 'evolveCharge') return false;
    if (this.state === 'cradle') this._setState('wake', 0.6);
    this._dragging = true;
    this._fling = null;
    this.dragTarget = { x: this.pos.x, z: this.pos.z };
    this._dragStroke = 0;
    this._anticT = 0; this.anticT = 0; this.pendingHop = null;
    this._setExpr('curious');
    this.exprOverride = { name: 'curious', t: 0.8 };
    this.squashVel -= 1.2;
    this.audio.play('curious');
    return true;
  }
  dragTo(x, z) {
    if (!this._dragging) return;
    this.dragTarget = { x: clamp(x, -2.4, 2.4), z: clamp(z, -1.8, 1.6) };
  }
  endDrag(fling = null) {
    if (!this._dragging) return;
    this._dragging = false;
    this.tiltTarget = 0;
    this._thinkPause = 0.4;
    if (fling && Math.hypot(fling.vx, fling.vz) > 0.6) {
      this._fling = { vx: clamp(fling.vx, -3.2, 3.2), vz: clamp(fling.vz, -3.2, 3.2) };
      this._startHop(0.12, 0.3, { antic: 0, dust: false, sound: false });
      this.setExpression('curious', 0.9);
    } else {
      this.squashVel -= 1.6;
      this.effects.dust(new THREE.Vector3(this.pos.x, 0.02, this.pos.z), { count: 3, colors: ['#D8CBB8', '#C9B9A2'], size: 0.22, speed: 0.4 });
    }
  }
  _applyDrag(dt) {
    const tgt = this.dragTarget;
    if (tgt) {
      const k = 1 - Math.exp(-18 * dt);
      const nx = clamp(lerp(this.pos.x, tgt.x, k), -2.4, 2.4);
      const nz = clamp(lerp(this.pos.z, tgt.z, k), -1.8, 1.6);
      const dx = nx - this.pos.x, dz = nz - this.pos.z;
      const dist = Math.hypot(dx, dz);
      this.pos.x = nx; this.pos.z = nz;
      this._dragStroke += dist;
      const iv = 1 / Math.max(1e-4, dt);
      const wvx = dx * iv, wvz = dz * iv;
      const cosD = Math.cos(-this.yaw), sinD = Math.sin(-this.yaw);
      const lvx = wvx * cosD + wvz * sinD;
      const lvz = -wvx * sinD + wvz * cosD;
      // dangling lean opposite the drag direction + eyes up at the finger
      this.tiltTarget = clamp(-lvx * 0.048, -0.42, 0.42);
      if (dist > 1e-4) this.targetYaw = this.yaw + clamp(lvx * 0.5, -0.7, 0.7) * dt * 2.0;
      if (this._dragStroke > 0.62) { this._dragStroke = 0; this._petStroke(); }
    }
    // held body stretches a little downward like soft clay
    this.squash = damp(this.squash, -0.035, 8, dt);
  }
  _petStroke() {
    // stroking along the pet: delighted wiggle + sparkles + soft giggle
    this.audio.play('giggle');
    this.setExpression('happy', 1.0);
    this.squashVel += 2.2;
    const c = this._center();
    this.effects.motes(c, { count: 6, colors: ['#FFF8E2', '#FFE7B0', '#FFFFFF'], speed: 0.7, up: 1.0, size: 0.22, life: 0.7, spread: 0.24 });
    if (this.symbols) this.symbols.pop('spark', new THREE.Vector3(this.pos.x + 0.16, this.baseY + this.hopY + this.bodyCenterY * 2 + 0.1, this.pos.z), { scale: 0.15 });
    this._strokes = (this._strokes || 0) + 1;
    this.brain.notify && this.brain.notify('petted');
  }

  lookAtPoint(x, y, z) { this.lookAt = new THREE.Vector3(x, y, z); }

  turnToward(x, z) {
    if (this.state === 'evolveCharge') return;
    const dx = x - this.pos.x, dz = z - this.pos.z;
    if (Math.hypot(dx, dz) > 0.05) this.targetYaw = Math.atan2(dx, dz);
  }

  onBodyDropped(body) {
    this.brain.notify('dropped');
    this._thinkPause = 0.25;
    if (this.state === 'cradle') { /* stay dozing */ }
    this.setExpression('curious', 1.2);
    this.queue.push({ body });
  }

  inspectBody(body) {
    if (!body || this.state === 'evolveCharge') return false;
    if (this.state === 'cradle') this._setState('wake', 0.6);
    this.queue.push({ body });
    if (['idle', 'wander', 'stare', 'playhop'].includes(this.state)) this._startNextTask();
    return true;
  }

  startBegging(reason = 'idle') {
    if (['evolveCharge', 'beg', 'cradle', 'toRest'].includes(this.state)) return false;
    this._setState('beg', 7.0);
    this.phase = { reason, stage: 'go', pressed: false };
    return true;
  }
  stopBegging() {
    if (this.state !== 'beg') return;
    this._setState('idle', 0);
  }

  startSulk(dur = 2.6) {
    if (this.state === 'evolveCharge') return;
    this._setState('sulky', dur);
    this.setExpression('sulky', dur);
    this.audio.play('sulk');
  }

  startStartled() {
    if (this.state === 'evolveCharge') return;
    this._setState('startled', 0.55);
    this.tiltTarget = 0.16;
    this.squashVel -= 1.6;
    this._setExpr('curious');
    this.exprOverride = { name: 'curious', t: 0.6 };
    const fx = Math.sin(this.yaw), fz = Math.cos(this.yaw);
    this._startHop(0.11, 0.30, { antic: 0.045, dust: false, sound: false });
    this.vel.x -= fx * 0.9; this.vel.z -= fz * 0.9;
  }

  onBattleResult(result) {
    this.returnedFromBattle = true;
    if (result === 'win') {
      this.brain.notify('battle_win');
      this.setExpression('happy', 2.2);
      this.hopQueued = 2;
    } else {
      this.brain.notify('battle_lose');
      this._setState('sulky', 2.4);
      this.setExpression('sulky', 2.4);
    }
  }
  onReturnFromBattle() { this.returnedFromBattle = true; }

  /* ------------------------------------------------ evolution */
  /** v9.1 (Andrew P0 #1) — ATOMIC evolve commit.
      The genome (new embedded feature + stage +1 + ancestor) updates NOW, in the same synchronous tick as the
      item consumption and the single save(); only the visible creature mesh swap stays at the 0.42 s beat.
      A reload at ANY frame of the squash-&-bounce animation therefore restores genome WITH the feature and
      the consumed toy — never "toy gone, genome lost". */
  commitEvolve(nextGenome) {
    if (this.state === 'evolveCharge') return false;
    const prevGenome = this.genome;
    this.ancestors.push(prevGenome);
    if (this.ancestors.length > 4) this.ancestors.shift();
    this.pendingGenome = nextGenome;
    this.genome = nextGenome;
    this._setState('evolveCharge', 1.05);
    this._evolve = { t: 0, swapped: false, dur: 1.05, fromGenome: prevGenome };
    this.exprOverride = null;
    this._pendingExpr = null;
    this.audio.play('curious');
    return true;
  }

  startEvolve(nextGenome, opts = {}) {
    if (opts.commitNow) return this.commitEvolve(nextGenome);
    if (this.state === 'evolveCharge') return false;
    this.pendingGenome = nextGenome;
    this._setState('evolveCharge', 1.05);
    this._evolve = { t: 0, swapped: false, dur: 1.05, fromGenome: this.genome };
    this.exprOverride = null;
    this._pendingExpr = null;
    this.audio.play('curious');
    return true;
  }

  updateEvolve(dt) {
    const e = this._evolve;
    if (!e) return;
    e.t += dt;
    const k = clamp(e.t / e.dur, 0, 1);
    // squash down to charge, then snap back (squash-&-stretch absorb beat ~1.0 s)
    if (e.t < 0.42) {
      const a = easeInOutQuad(e.t / 0.42);
      this.squash = lerp(this.squash, -0.26, a * 0.35 + 0.05);
    }
    if (!e.swapped && e.t >= 0.42) {
      e.swapped = true;
      this.squashVel += 3.4; // stretch pop
      const prevGenome = e.fromGenome || this.genome;
      const oldColor = new THREE.Color(prevGenome.color || '#9AA6B8');
      if (!e.fromGenome) { this.ancestors.push(prevGenome); if (this.ancestors.length > 4) this.ancestors.shift(); }
      this.genome = this.pendingGenome || this.genome;
      this._attachModel(this.genome);
      // v9.0 clay fusion: the freshly absorbed clay prop drops in with a squash-&-bounce settle on its socket
      try {
        const cNew = this.creature;
        const lastFeat = cNew && cNew.features && cNew.features.length ? cNew.features[cNew.features.length - 1] : null;
        if (lastFeat && lastFeat.isClay && lastFeat.settle) {
          lastFeat.arrive = { t: 0, dur: 0.95, delay: 0.06 };
          lastFeat.settle.scale.setScalar(0.2);
          lastFeat.settle.position.y = 0.16;
        }
      } catch (e) { /* settle is cosmetic — never block the evolve swap */ }
      const c = this._center();
      // soft clay dust + light motes + sparkle ring so the evolution is unmistakable
      this.effects.burst(c, {
        count: 26, colors: [this.genome.color, '#' + oldColor.getHexString(), '#EFE6D6', '#D8CBB6'],
        speed: 1.7, up: 1.9, size: 0.42, life: 1.0, spread: 0.3,
      });
      // v7.1: light particles + clay dust puffs around the absorb beat (lazy_owen studio particles, no bloom)
      this.effects.motes(c, {
        count: 18, colors: ['#FFF8E2', this.genome.color, '#FFE7B0'],
        speed: 1.15, up: 1.35, size: 0.26, life: 0.95, spread: 0.26,
      });
      this.effects.dust(this._ground(), {
        count: 12, colors: [this.genome.color, '#EFE6D6', '#D8CBB6'],
        size: 0.38, speed: 0.75, spread: 0.34,
      });
      this.effects.ring(this._ground(), { color: '#E7D9BF', from: 0.35, to: 2.8, dur: 0.85, opacity: 0.8 });
      this.audio.play('sparkle');
      this._setExpr('happy', true);
      this.exprOverride = { name: 'happy', t: 1.8 };
      this.hopQueued = 1;
      this.tremble = 0.6;
      if (this.hooks.onEvolved) this.hooks.onEvolved(this.genome);
    }
    if (e.t >= e.dur) {
      this._evolve = null;          // clear BEFORE _setState: the guard blocks leaving evolveCharge while _evolve is set
      this.pendingGenome = null;
      if (this.state === 'evolveCharge') this._setState('idle', 0);
      // v8.4 (Mash P0 #2): tell the UI the growth beat is over so the hint can switch to "Evolved!"
      if (this.hooks.onEvolveDone) this.hooks.onEvolveDone(this.genome);
    }
    void k;
  }

  resetFor(newGenome) {
    this.ancestors = [];
    this.pendingGenome = null;
    this._evolve = null;
    this.queue = [];
    this._dragging = false; this.dragTarget = null; this._fling = null;
    this.anticT = 0; this.pendingHop = null; this.airStretch = 0; this._anticLean = 0;
    this.pos.x = this.home.x; this.pos.z = this.home.z;
    this.baseY = 0; this.baseYTarget = 0;
    this._setState('idle', 0);
    this.exprOverride = null;
    this.buildGenome(newGenome, newGenome.seed || 1);
    this.squashVel -= 1.8;
  }

  /* ------------------------------------------------ state machine */
  _setState(state, dur = 0) {
    if (this.state === 'evolveCharge' && state !== 'evolveCharge' && this._evolve) return;
    this.state = state;
    this.stateT = 0;
    this.stateDur = dur;
    this.phase = null;
    if (state !== 'cradle') { this.baseYTarget = 0; this._settleWant = 0; }
    const d = this._deriveExpr();
    if (!this.exprOverride) this._setExpr(d);
  }

  _startNextTask() {
    if (this.queue.length && this.state !== 'evolveCharge') {
      const task = this.queue.shift();
      if (task && task.body && !task.body.consumed && !task.body.absorbed) {
        this.currentBody = task.body;
        this._setState('curio', 6.0);
        return true;
      }
    }
    return false;
  }

  _chooseAction() {
    const bodies = this.physics.bodies.filter((b) => !b.consumed && !b.absorbed);
    const hasUnobserved = bodies.some((b) => !b.observed);
    const shelter = this.hooks.getShelter ? this.hooks.getShelter() : null;
    const pick = this.brain.choose({
      hasObjects: bodies.length > 0,
      hasUnobserved,
      cradle: !!shelter,
      structures: !!shelter,
      gazeActive: this.gazeActive,
    });
    return { pick, bodies, shelter };
  }

  _beginAction(pick, bodies, shelter) {
    switch (pick.type) {
      case 'rest_cradle': {
        if (!shelter) { this._pickWander(); return; }
        this._setState('toRest', 5.0);
        this.phase = { target: this._shelterSpot(shelter), shelter };
        break;
      }
      case 'curious_inspect': {
        const cand = bodies.filter((b) => !b.observed);
        const body = (cand.length ? cand : bodies)[Math.floor(Math.random() * Math.max(1, (cand.length ? cand : bodies).length))];
        if (body) {
          this.currentBody = body;
          this._setState('curio', 6.0);
        } else this._pickPlay();
        break;
      }
      case 'play_hop': this._pickPlay(); break;
      case 'stare_user': this._setState('stare', 2.6 + Math.random() * 2); this.brain.notify('stared'); break;
      case 'wander': default: this._pickWander(); break;
    }
  }

  _pickWander() {
    // wander inside the visible room band, avoiding the shelter
    const shelter = this.hooks.getShelter ? this.hooks.getShelter() : null;
    let spot = null;
    for (let i = 0; i < 14; i++) {
      const ang = Math.random() * TAU;
      const rad = 0.5 + Math.random() * 1.3;
      const x = clamp(this.home.x + Math.cos(ang) * rad, -2.2, 2.2);
      const z = clamp(this.home.z + Math.sin(ang) * rad, -1.6, 1.5);
      if (shelter) {
        const sx = shelter.group.position.x, sz = shelter.group.position.z;
        const sScale = shelter.baseScale ?? (shelter.group.scale.x || 1);
        if (Math.hypot(x - sx, z - sz) < Math.max(shelter.width, shelter.depth) * sScale * 0.5 + 0.35) continue;
      }
      spot = { x, z };
      break;
    }
    if (!spot) spot = { x: this.home.x + (Math.random() < 0.5 ? -0.5 : 0.5), z: this.home.z + 0.3 };
    this.phase = { target: spot };
    this._setState('wander', 5.0);
  }

  _pickPlay() {
    this._setState('playhop', 2.4);
    this.phase = { hops: 0, next: 0, jump: null };
    this.setExpression('happy', 2.4);
    this.hopQueued = Math.max(this.hopQueued, 2);
  }

  _shelterSpot(shelter) {
    const g = shelter.group;
    const r = shelter.rest;
    // v8.3: the shelter can be drawn at a smaller base scale on portrait phones → scale its rest spot too
    // v8.6: rest is no longer inside the shelter — each kit's rest offset is on the open floor beside it
    const s = shelter.baseScale ?? (g.scale.x || 1);
    const cy = Math.cos(g.rotation.y || 0), sy = Math.sin(g.rotation.y || 0);
    const lx = (r.x || 0) * s, lz = (r.z || 0) * s;
    return {
      x: g.position.x + lx * cy + lz * sy,
      z: g.position.z - lx * sy + lz * cy,
      lift: (r.lift || 0) * s,
      yaw: (g.rotation.y || 0) + (r.yaw || 0),
    };
  }

  /** force the creature to go and rest inside its shelter (used by UI/tests & night sleep) */
  goRest() {
    const shelter = this.hooks.getShelter ? this.hooks.getShelter() : null;
    if (!shelter || this.state === 'evolveCharge') return false;
    this.queue = [];
    this._setState('toRest', 5.0);
    this.phase = { target: this._shelterSpot(shelter), shelter };
    return true;
  }

  /* ------------------------------------------------ per-frame update */
  update(dt, cameraPos) {
    dt = Math.min(dt, 0.05);
    this.t += dt;
    this.stateT += dt;
    this._prevPos.x = this.pos.x; this._prevPos.z = this.pos.z;

    // blink-less external timers
    if (this.greetCooldown > 0) this.greetCooldown = Math.max(0, this.greetCooldown - dt);
    if (this.exprOverride) {
      this.exprOverride.t -= dt;
      if (this.exprOverride.t <= 0) {
        this.exprOverride = null;
        if (!this._pendingExpr) this._setExpr(this._deriveExpr());
      }
    }
    if (this._pendingExpr) {
      this._pendingExpr.delay -= dt;
      if (this._pendingExpr.delay <= 0) { this._setExpr(this._pendingExpr.name); this._pendingExpr = null; }
    }

    if (this.state === 'evolveCharge') {
      this.updateEvolve(dt);
      this._updateMotion(dt, cameraPos);
      return;
    }

    // brain drives
    const activity = ({ idle: 'idle', wander: 'walk', playhop: 'play', cradle: 'rest', curio: 'curio', stare: 'idle', beg: 'curio' }[this.state] || 'idle');
    this.brain.update(dt, this._dragging ? 'curio' : activity);

    // v7.1.2 thrown pet: short slide with friction until it settles with a squish + dust
    if (!this._dragging && this._fling) {
      const f = this._fling;
      this.pos.x = clamp(this.pos.x + f.vx * dt, -2.4, 2.4);
      this.pos.z = clamp(this.pos.z + f.vz * dt, -1.8, 1.6);
      const dec = Math.exp(-4.6 * dt);
      f.vx *= dec; f.vz *= dec;
      if (Math.hypot(f.vx, f.vz) < 0.24) {
        this._fling = null;
        this.squashVel -= 2.6;
        this.effects.dust(new THREE.Vector3(this.pos.x, 0.02, this.pos.z), { count: 4, colors: ['#D8CBB8', '#C9B9A2', '#E4D8C6'], size: 0.24, speed: 0.5 });
      }
    }

    if (this._dragging) {
      // held by the finger: the autonomous state machine pauses (drag follow / petting lives in _applyDrag)
    } else switch (this.state) {
      case 'idle': {
        this.idleT += dt;
        this._thinkPause -= dt;
        const drifts = Math.sin(this.t * 0.8) * 0.06;
        this.tilt = damp(this.tilt, this._idleTilt || 0, 3, dt);
        this.targetYaw = this.yaw + drifts * dt;
        if (this._thinkPause <= 0 && this.brain.thinkT <= 0) {
          if (this._startNextTask()) break;
          const { pick, bodies, shelter } = this._chooseAction();
          this._beginAction(pick, bodies, shelter);
        }
        break;
      }
      case 'wander': {
        const tp = this.phase && this.phase.target;
        if (!tp) { this._setState('idle', 0); break; }
        const arrived = this._walkToward(tp.x, tp.z, 0.92 * (this.trait?.speed ?? 1), dt, 0.08);
        if (arrived || this.stateT > this.stateDur) {
          this.brain.notify('woke');
          this._setState('idle', 0);
        }
        break;
      }
      case 'curio': {
        const body = this.currentBody;
        if (!body || body.consumed || body.absorbed) { this.currentBody = null; this._setState('idle', 0); break; }
        const d = Math.hypot(body.pos.x - this.pos.x, body.pos.z - this.pos.z);
        const stopAt = body.r + this.colliderR + 0.22;
        if (d > stopAt + 0.06) {
          this._walkToward(body.pos.x, body.pos.z, 1.05 * (this.trait?.speed ?? 1), dt, stopAt);
          this.lookAtPoint(body.pos.x, body.pos.y + 0.1, body.pos.z);
        } else {
          // arrived: inspect it (lean in, curious face, sniff little bounces)
          this.targetYaw = Math.atan2(body.pos.x - this.pos.x, body.pos.z - this.pos.z);
          this.tiltTarget = 0.16 * (this.stateT % 2 < 1 ? 1 : -1);
          this.lookAtPoint(body.pos.x, body.pos.y + 0.12, body.pos.z);
          if (this.stateT > 0.55 && !body.observed) {
            body.observed = true;
            this.brain.notify('observed');
            this.audio.play('curious');
            this.squashVel -= 0.8;
            this.effects.burst(new THREE.Vector3(body.pos.x, body.pos.y + 0.2, body.pos.z), { count: 4, colors: ['#fff1c4', this.genome.color], speed: 0.6, up: 0.8, size: 0.26, life: 0.5 });
            if (this.hooks.onObserved) this.hooks.onObserved(body);
          }
          if (this.stateT > 1.9 || (body.observed && this.stateT > 1.2)) {
            this.currentBody = null;
            this.tiltTarget = 0;
            if (!this._startNextTask()) this._setState('idle', 0);
          }
        }
        break;
      }
      case 'playhop': {
        this.phase.next -= dt;
        if (this.tilt === 0) this.tiltTarget = 0;
        if (this.phase.next <= 0 && this.phase.hops < 3) {
          this.phase.hops++;
          this.phase.next = 0.66;
          // elastic play hop: crouch anticipation → stretch launch → arc → squish + dust
          const ang = this.yaw + (Math.random() - 0.5) * 1.2;
          this._startHop(0.22 + Math.random() * 0.03, 0.36, { antic: 0.085, sound: true, push: { x: Math.sin(ang) * 0.95, z: Math.cos(ang) * 0.95 } });
          // hop around in a little arc
          this.vel.x += Math.sin(ang) * 1.4; this.vel.z += Math.cos(ang) * 1.4;
          if (this.symbols) this.symbols.pop('note', new THREE.Vector3(this.pos.x + 0.22, this.baseY + this.bodyCenterY * 2 + 0.2, this.pos.z), { scale: 0.2 });
          if (this.phase.hops >= 2) this.audio.play('happy');
        }
        if (this.stateT > 2.0) {
          this.brain.notify('play_done');
          this.phase = null;
          this._setState('idle', 0);
        }
        break;
      }
      case 'stare': {
        // face the user / camera straight on, dots follow the pointer
        if (cameraPos) {
          const dx = cameraPos.x - this.pos.x, dz = cameraPos.z - this.pos.z;
          this.targetYaw = Math.atan2(dx, dz);
          this.lookAtPoint(cameraPos.x, cameraPos.y - 0.8, cameraPos.z);
        }
        if (this.stateT > this.stateDur) this._setState('idle', 0);
        break;
      }
      case 'beg': {
        // scurry toward the camera side & press the face on the glass
        const cam = cameraPos ? { x: cameraPos.x, z: cameraPos.z } : { x: 0, z: 6 };
        const len = Math.hypot(cam.x - this.home.x, cam.z - this.home.z) || 1;
        const tx = this.home.x + ((cam.x - this.home.x) / len) * 0.85;
        const tz = this.home.z + ((cam.z - this.home.z) / len) * 0.85;
        const arrived = this._walkToward(tx, tz, 1.15, dt, 0.05);
        if (arrived || this.stateT > 2.4) {
          this.phase.stage = 'press';
          this.targetYaw = Math.atan2(cam.x - this.pos.x, cam.z - this.pos.z);
          this.lookAtPoint(cam.x, cam.y - 0.9, cam.z);
          this.squashVel -= Math.max(0, 0.6 - this.stateT * 0.2) * dt * 6;
        }
        if (this.stateT > this.stateDur) this._setState('idle', 0);
        break;
      }
      case 'toRest': {
        const sp = this.phase && this.phase.target;
        if (!sp) { this._setState('idle', 0); break; }
        const arrived = this._walkToward(sp.x, sp.z, 0.85 * (this.trait?.speed ?? 1), dt, 0.05);
        if (arrived || this.stateT > this.stateDur) {
          this.pos.x = sp.x; this.pos.z = sp.z;
          this.yaw = sp.yaw; this.targetYaw = sp.yaw;
          this.baseYTarget = sp.lift;
          this._cradleDelay = 0;
          this._setState('cradle', 9.0 + Math.random() * 5.0);
          this._zzzT = 0.8;
        }
        break;
      }
      case 'cradle': {
        this._cradleDelay += dt;
        this.baseY = damp(this.baseY, this.baseYTarget, 6, dt);
        this.tilt = damp(this.tilt, 0, 4, dt);
        this.settle = damp(this.settle, 1, 2.2, dt);
        if (this._cradleDelay > 0.9) {
          this._zzzT -= dt;
          if (this._zzzT <= 0) {
            this._zzzT = 1.7;
            // v8.4 (Mash P1 #3): the `.glb` creatures already draw a clean hand-drawn "z z" in their
            // sleepy face (GlbFace). The old pixel-sprite Z's (brown boxes) duplicated it and read as broken
            // glyphs, so they are now kept only for the procedural fallback face.
            const faceKind = this.creature && this.creature.face ? this.creature.face.kind : null;
            if (this.symbols && faceKind !== 'glb') {
              this.symbols.zzz(new THREE.Vector3(this.pos.x + 0.14, this.baseY + this.bodyCenterY * 2 + 0.06, this.pos.z), 1);
            }
          }
        }
        if (this.stateT > this.stateDur) {
          this.brain.notify('rest_done');
          this.baseYTarget = 0;
          this._settleWant = 0;
          this._setState('wake', 0.9);
        }
        break;
      }
      case 'wake': {
        this.settle = damp(this.settle, 0, 4, dt);
        this.baseY = damp(this.baseY, 0, 6, dt);
        if (this.stateT > this.stateDur) this._setState('idle', 0);
        break;
      }
      case 'sulky': {
        this.tilt = damp(this.tilt, -0.1, 6, dt);
        if (this._sulkScootT != null && this._sulkScootT < 0.42) {
          const step = dt * 0.35;
          this._sulkScootT += dt;
          this.pos.x = clamp(this.pos.x + this._sulkyDir.x * step, -2.4, 2.4);
          this.pos.z = clamp(this.pos.z + this._sulkyDir.z * step, -1.8, 1.6);
        }
        if (this.stateT > this.stateDur) { this.tiltTarget = 0; this._setState('idle', 0); }
        break;
      }
      case 'startled': {
        if (this.stateT > this.stateDur) { this.tiltTarget = 0; this._setState('idle', 0); }
        break;
      }
      default: this._setState('idle', 0);
    }

    // gentle idle: when no explicit expression holds, follow the state baseline
    if (!this._dragging && !this.exprOverride && !this._pendingExpr) {
      const want = this._deriveExpr();
      if (want !== this.exprName) this._setExpr(want);
    }

    // posture targets for the current expression baseline
    if (!this._dragging) {
      if (this.state !== 'sulky' && this.state !== 'curio' && this.state !== 'startled') {
        if (this._pendingExpr == null) this.tiltTarget = damp(this.tiltTarget, 0, 4, dt);
      }
      if (this.exprOverride && this.exprOverride.name === 'curious') this.tiltTarget = 0.17 * this.tiltSide;
      else if (this.pokeTimes && this.exprOverride && this.exprOverride.name === 'sleepy') this._settleWant = 1;
      else if (this.exprOverride && this.exprOverride.name !== 'sulky') this._settleWant = 0;
    } else {
      this._applyDrag(dt);
    }

    this.tilt = damp(this.tilt, this.tiltTarget, 5.5, dt);
    if (!(this.state === 'cradle' || this.state === 'toRest')) this.settle = damp(this.settle, this._settleWant || 0, 3.2, dt);

    // onboarding wave loop
    if (this.onboarding) {
      this.onboarding.t += dt;
      if (this.onboarding.t > this.onboarding.nextWave && this.onboarding.waves < 3) {
        this.onboarding.waves++;
        this.onboarding.nextWave += 2.9;
        if (this.onboardGetPoint) {
          const p = this.onboardGetPoint();
          this.lookAtPoint(p.x, p.y, p.z);
          this.turnToward(p.x, p.z);
        }
        this.greetWave('onboard');
      }
      if (this.onboarding.t > this.onboarding.dur) this.stopOnboarding();
    }

    this._updateMotion(dt, cameraPos);
  }

  _startHop(h, dur, opts = {}) {
    if (this.state === 'cradle' || this.state === 'evolveCharge') return;
    const antic = opts.antic ?? (h >= 0.12 ? 0.085 : 0);
    if (antic > 0 && this.hopT >= 1 && this.anticT <= 0) {
      // crouch first: squash spring pulls down, body leans back a touch, then launches
      this.anticT = antic; this.anticDurTotal = antic;
      this.pendingHop = { h, dur, dust: opts.dust !== false, stretch: opts.stretch ?? 1, sound: opts.sound !== false, push: opts.push || null };
      this.squashVel -= 2.8;
      return;
    }
    this._launchHop({ h, dur, dust: opts.dust !== false, stretch: opts.stretch ?? 1, sound: opts.sound !== false, push: opts.push || null });
  }

  _launchHop(p) {
    this.hopT = 0; this.hopDur = p.dur; this.hopHeight = p.h;
    this.hopDust = p.dust; this.hopStretchK = p.stretch; this.hopSound = !!p.sound;
    this.squashVel += 6.5; // stretch pop
    this._airVx = p.push ? p.push.x : 0; this._airVz = p.push ? p.push.z : 0;
    if (p.dust) this.effects.dust(new THREE.Vector3(this.pos.x, 0.02, this.pos.z), { count: 3, colors: ['#D8CBB8', '#C9B9A2', '#E4D8C6'], size: 0.20, speed: 0.45 });
    if (p.sound) this.audio.play('boing', { pitch: 1.05 + Math.random() * 0.25, gain: 0.22 });
  }

  _walkToward(tx, tz, speed, dt, stopDist = 0.06) {
    const dx = tx - this.pos.x, dz = tz - this.pos.z;
    const dist = Math.hypot(dx, dz);
    if (dist <= stopDist) return true;
    this.targetYaw = Math.atan2(dx, dz);
    const step = Math.min(dist - stopDist * 0.5, speed * dt);
    this.pos.x += (dx / dist) * step;
    this.pos.z += (dz / dist) * step;
    // little waddle bob: hop every ~0.32 s while walking (no anticipation, no dust — tiny and springy)
    this._walkT = (this._walkT || 0) + dt;
    if (this._walkT > 0.32 && this.hopT >= 1 && this.anticT <= 0) {
      this._walkT = 0;
      this._startHop(0.06, 0.24, { antic: 0, dust: false, stretch: 0.6, sound: false });
      this.squashVel -= 0.9;
    }
    return false;
  }

  _updateMotion(dt, cameraPos) {
    // yaw easing
    this.yaw = angleLerp(this.yaw, this.targetYaw, 1 - Math.exp(-6.5 * dt));
    // velocity (for secondary sway of embedded features)
    const vx = (this.pos.x - this._prevPos.x) / Math.max(1e-4, dt);
    const vz = (this.pos.z - this._prevPos.z) / Math.max(1e-4, dt);
    // body acceleration in the pet's local frame → drive signal for the attachment springs
    const hopVyNow = (this.hopY - (this._prevHopY || 0)) / Math.max(1e-4, dt);
    const aWx = clamp((vx - this._prevVx) / Math.max(1e-3, dt), -26, 26);
    const aWz = clamp((vz - this._prevVz) / Math.max(1e-3, dt), -26, 26);
    const aVy = clamp((hopVyNow - this._prevHopVy) / Math.max(1e-3, dt), -46, 46);
    this._prevVx = vx; this._prevVz = vz; this._prevHopVy = hopVyNow; this._prevHopY = this.hopY;
    const cosD = Math.cos(-this.yaw), sinD = Math.sin(-this.yaw);
    const laX = aWx * cosD + aWz * sinD;
    const laZ = -aWx * sinD + aWz * cosD;
    this._driveHist.push({ t: this.t, ax: laX, ay: aVy, az: laZ });
    while (this._driveHist.length && this.t - this._driveHist[0].t > 0.45) this._driveHist.shift();

    // ---- v7.1.2 elastic hop: anticipation crouch → stretch launch → air arc → landing squish + dust
    if (this.anticT > 0) {
      this.anticT -= dt;
      const k = 1 - clamp(this.anticT / Math.max(0.01, this.anticDurTotal), 0, 1);
      // hold the crouch down and lean back a touch — the coil before the spring
      this.squashVel -= 30 * dt * (1 - k * 0.45);
      this._anticLean = damp(this._anticLean, -0.17 * Math.sin(Math.min(1, k) * Math.PI * 0.5), 20, dt);
      if (this.anticT <= 0) {
        const p = this.pendingHop || { h: 0.18, dur: 0.3, dust: true, stretch: 1, sound: false, push: null };
        this.pendingHop = null;
        this._anticLean = 0.09; // whips forward into the launch, then decays
        this._launchHop(p);
      }
    } else if (this.hopT < 1) {
      this._anticLean = damp(this._anticLean || 0, 0, 12, dt);
      this.hopT += dt / this.hopDur;
      const k = clamp(this.hopT, 0, 1);
      // snappy takeoff, slightly hanging apex, soft drop
      this.hopY = Math.pow(Math.sin(Math.pow(k, 0.92) * Math.PI), 0.96) * this.hopHeight;
      // motion stretch along flight: stretch on the rise, gentle tuck on the fall
      const vy = Math.cos(k * Math.PI);
      this.airStretch = clamp(vy * 0.17 * (this.hopHeight / 0.2), -0.09, 0.24) * (this.hopStretchK ?? 1);
      if (this._airVx || this._airVz) {
        // short airborne drift so play hops visibly travel a little arc
        this.pos.x = clamp(this.pos.x + (this._airVx || 0) * dt * Math.sin(k * Math.PI), -2.3, 2.3);
        this.pos.z = clamp(this.pos.z + (this._airVz || 0) * dt * Math.sin(k * Math.PI), -1.7, 1.5);
      }
      if (k >= 1) {
        this.hopT = 1; this.hopY = 0; this.airStretch = 0; this._airVx = 0; this._airVz = 0;
        // landing squish: deeper for bigger hops, then the spring bounces back
        this.squashVel -= 3.0 + this.hopHeight * 4.5;
        if (this.hopDust !== false && this.hopHeight > 0.075) {
          this.effects.dust(new THREE.Vector3(this.pos.x, 0.02, this.pos.z), { count: this.hopHeight > 0.15 ? 5 : 3, colors: ['#D8CBB8', '#C9B9A2', '#E4D8C6'], size: 0.24, speed: 0.5 });
        }
        if (this.hopQueued > 0) {
          this.hopQueued -= 1;
          if (['playhop', 'startled'].includes(this.state) || this.exprOverride) this._startHop(0.19 + Math.random() * 0.03, 0.30, { antic: 0.075, sound: false });
        }
      }
    } else if (this.hopQueued > 0 && ['playhop'].includes(this.state)) {
      this.hopQueued -= 1;
      this._startHop(0.2, 0.32, { antic: 0.08, sound: true });
    }

    // squash spring
    this.squashVel += (-K_SQUASH * this.squash - C_SQUASH * this.squashVel) * dt;
    this.squash = clamp(this.squash + this.squashVel * dt, -0.38, 0.42);

    this.breath += dt * (this.state === 'cradle' ? 1.5 : 2.3);
    const breathAmp = this.state === 'cradle' ? 0.018 : 0.011;

    // v8.1 gap-moe: quiet everyday breathing, but a violent shake when angry and a bouncy wiggle when happy
    const exprMood = this.exprOverride ? this.exprOverride.name : this.exprName;
    const glbMood = this.creature && this.creature.glbMode;
    const rage = exprMood === 'angry' ? (glbMood ? 1 : 0.45) : 0;
    const joy = exprMood === 'happy' ? (glbMood ? 1 : 0.4) : 0;
    this._joyB = damp(this._joyB || 0, joy, 7, dt);
    this._rageJ = damp(this._rageJ || 0, rage, 9, dt);
    const rageShake = (Math.sin(this.t * 47.3) * 0.075 + Math.sin(this.t * 39.1 + 1.1) * 0.045) * this._rageJ;
    // v8.5 gap-moe: happy gets a double-bounce (two stacked hops), angry a squashed squash-and-stretch,
    // calm a quiet breathing body + a slow, gentle head tilt instead of a cartoon blink
    const joyBounce = (Math.abs(Math.sin(this.t * 7.4)) * 0.105 + Math.abs(Math.sin(this.t * 14.8)) * 0.032) * this._joyB * (this.hopT >= 1 ? 1 : 0.4);
    const joySway = Math.sin(this.t * 9.3) * 0.085 * this._joyB;
    const calmTilt = exprMood === 'calm' ? Math.sin(this.t * 0.82) * 0.032 + Math.sin(this.t * 0.37 + 1.1) * 0.015 : 0;
    const calmNod = exprMood === 'calm' ? Math.sin(this.t * 0.61 + 0.4) * 0.018 : 0;
    const rageSquash = Math.sin(this.t * 26.3) * 0.042 * this._rageJ;

    // root placement
    this.root.position.set(this.pos.x, this.baseY + this.hopY + joyBounce, this.pos.z);
    this.root.rotation.y = this.yaw;

    const slotSquash = (this.state === 'cradle' && this.creature && this.creature.kind === 0) ? 0.11 * this.settle : 0;
    const sy = clamp(1 + this.squash + Math.sin(this.breath) * breathAmp - 0.055 * this.settle - slotSquash + (this.airStretch || 0) + rageShake * 0.55 + rageSquash, 0.55, 1.55);
    const sxz = 1 / Math.sqrt(sy);
    this.squashG.scale.set(sxz, sy, sxz);
    this.pivotG.rotation.x = this.tilt * 0.72 + 0.05 * this.settle + (this._anticLean || 0) + rageShake * 0.5 + Math.sin(this.t * 6.2) * 0.05 * this._joyB + calmNod + Math.sin(this.t * 33.1) * 0.02 * this._rageJ;
    this.pivotG.rotation.z = this.tilt * 0.55 + joySway + rageShake * 0.8 + calmTilt;

    // contact shadow follows on the floor
    const shScale = clamp(1.05 - this.hopY * 0.9, 0.55, 1.1);
    const shSize = this.creature && this.creature.shadow
      ? 0.62 * this.creature.shadow
      : 0.62 + (this.creature ? (this.creature.kind === 0 ? 0.28 : this.creature.kind === 2 ? 0.12 : 0.02) : 0);
    this.shadow.position.set(this.pos.x, 0.006 + this.baseY * 0.02, this.pos.z + 0.02);
    this.shadow.scale.setScalar(shScale * (shSize / 0.62) / (1 + this.baseY * 0.4));
    this.shadow.material.opacity = clamp(0.62 - this.hopY * 1.1, 0.2, 0.7);

    // ---- face: gaze + expression params
    const c = this.creature;
    if (c && c.face) {
      let target = null;
      if (this.lookAt && this.state !== 'cradle') target = this.lookAt;
      else if (this.gazeActive) target = this.gazeTarget;
      else if (cameraPos) target = cameraPos;
      if (!target) target = new THREE.Vector3(this.pos.x, 1, this.pos.z + 3);
      this._lookSm.lerp(target, 1 - Math.exp(-7 * dt));
      const dx = this._lookSm.x - this.pos.x, dy = this._lookSm.y - (this.baseY + this.bodyCenterY), dz = this._lookSm.z - this.pos.z;
      const cosY = Math.cos(-this.yaw), sinY = Math.sin(-this.yaw);
      const lx = dx * cosY + dz * sinY;
      const lz = -dx * sinY + dz * cosY;
      const facing = lz > 0.05;
      const lxN = facing ? clamp(lx / Math.max(0.6, lz) * 0.9, -1, 1) : clamp(lx * 1.2, -1, 1);
      const lyN = clamp(dy / 1.4, -1, 1);
      c.face.setLook(this.state === 'cradle' ? 0 : lxN, this.state === 'cradle' ? -0.6 : lyN);
      // v8: the `.glb` bodies are one static mesh with painted eyes → a subtle head-turn follows the gaze
      if (c.glbMode) {
        const wantYaw = this.state === 'cradle' ? 0 : lxN * 0.16 * (facing ? 1 : 0.4);
        this._lookYaw = damp(this._lookYaw || 0, wantYaw, 5, dt);
        this.pivotG.rotation.y = this._lookYaw;
      }
      // expression micro params
      if (this.exprName === 'angry') {
        c.face.setTremble(0.9 + Math.sin(this.t * 16) * 0.25);
        c.face.setPulse(0.6 + 0.4 * Math.sin(this.t * 6));
      } else if (this.state === 'sulky') {
        c.face.setTremble(0.15);
      } else {
        c.face.setTremble(0);
      }
      c.face.update(dt);
      // v8.5: keep the 3D face-parts rig in step too (hidden while overlay=false on painted-face .glb)
      if (c.faceRig) {
        if (c.faceRig.expr !== this.exprName) c.faceRig.setExpr(this.exprName);
        c.faceRig.setLook(this.state === 'cradle' ? 0 : lxN, this.state === 'cradle' ? -0.6 : lyN);
        c.faceRig.setTremble(this.exprName === 'angry' ? 1 : 0);
        c.faceRig.setPulse(this.exprName === 'angry' ? 0.6 + 0.4 * Math.sin(this.t * 6) : 0);
        c.faceRig.update(dt);
      }
    }

    // ---- v8.1 soft-body vertex layer (`.glb` clay): upper body lags + ripples with hops, taps and rage
    if (c && c.soft) {
      const exprNow = this.exprOverride ? this.exprOverride.name : this.exprName;
      const angry = exprNow === 'angry' ? 1 : 0;
      const happy = exprNow === 'happy' ? 1 : (this.state === 'playhop' ? 0.45 : 0);
      const energy = clamp(Math.hypot(laX, laZ) / 16 + Math.abs(aVy) / 34 + Math.abs(this.squash) * 1.6 + (this.hopT < 1 ? 0.35 : 0), 0, 1);
      c.soft.step(dt, { ax: laX, az: laZ, squash: this.squash + (this.airStretch || 0), energy, angry, happy, breathe: this.breath });
    }

    // ---- feature secondary sway (v7.1 traveling-wave delayed springs)
    // every attachment is a damped angular spring chasing the body's acceleration from a per-feature
    // delayed history (0.035 s → 0.07 s → 0.145 s) → the cup rim / pad / cap lags behind the body through
    // walks, hops and reactions and keeps wobbling a beat after the body has settled.
    if (c && c.features && c.features.length) {
      for (let i = 0; i < c.features.length; i++) {
        const node = c.features[i];
        const sp = node.spr || (node.spr = { ax: 0, az: 0, vx: 0, vz: 0, delay: 0.035 + i * 0.055, k: 120 / (1 + i * 0.28), c: 9.2 });
        const drv = delayedSample(this._driveHist, this.t - sp.delay);
        // delayed acceleration + squash kick → desired lean angles (clay lag behind the body)
        const tgtZ = clamp(-drv.ax * 0.015 - this.squash * 0.30, -0.36, 0.36);
        const tgtX = clamp(drv.az * 0.014 + drv.ay * 0.0095, -0.34, 0.34);
        const sub = 2, h = dt / sub;
        for (let s2 = 0; s2 < sub; s2++) {
          sp.vx += (-sp.k * (sp.ax - tgtX) - sp.c * sp.vx) * h;
          sp.vz += (-sp.k * (sp.az - tgtZ) - sp.c * sp.vz) * h;
          sp.ax += sp.vx * h; sp.az += sp.vz * h;
        }
        sp.ax = clamp(sp.ax, -0.55, 0.55); sp.az = clamp(sp.az, -0.55, 0.55);
        node.swayX = sp.ax; node.swayZ = sp.az;
        _swayQuat.setFromEuler(_swayEuler.set(sp.ax, 0, sp.az));
        node.holder.quaternion.copy(node.baseQuat).multiply(_swayQuat);
        // v9.0 clay prop arrival: drop onto the socket, squash on landing, bounce and settle (clay, not rigid)
        if (node.arrive && node.settle) {
          const a = node.arrive;
          a.t += dt;
          const tt = a.t - a.delay;
          if (tt <= 0) {
            node.settle.scale.setScalar(0.2);
            node.settle.position.y = 0.16;
          } else {
            const pr = clamp(tt / a.dur, 0, 1);
            if (pr >= 1) {
              node.settle.scale.setScalar(1);
              node.settle.position.y = 0;
              node.arrive = null;
            } else {
              const c1 = 1.70158, c3 = c1 + 1;
              const grow = 1 + c3 * Math.pow(pr - 1, 3) + c1 * Math.pow(pr - 1, 2);  // easeOutBack (overshoot)
              const s = 0.2 + 0.8 * grow;
              const sq = 1 + Math.sin(pr * Math.PI * 3) * 0.20 * (1 - pr) * (1 - pr);
              node.settle.scale.set(s * (1 + (sq - 1) * 0.55), s * sq, s * (1 + (sq - 1) * 0.55));
              node.settle.position.y = (1 - pr) * (1 - pr) * 0.16;
            }
          }
        }
      }
    }

    // ---- limb choreography (tiny stubby feet & arms follow the expression — v7 exact sheets)
    if (c && c.limbs && c.limbs.length) {
      const exprNow = this.exprOverride ? this.exprOverride.name : this.exprName;
      const settled = this.state === 'cradle' || exprNow === 'sleepy';
      const moveAmp = clamp(Math.hypot(vx, vz) * 0.55, 0, 1);
      const kLimb = 1 - Math.exp(-10 * dt);
      for (const limb of c.limbs) {
        const b = limb.baseRot;
        let tx = b.x, tz = b.z, syMul = 1, sxMul = 1;
        if (limb.role === 'foot') {
          // walking / hopping wiggle
          tx += Math.sin(this.t * 9.5 + limb.side * 1.4 + limb.front * 0.9) * 0.26 * moveAmp;
          if (exprNow === 'happy') tx += Math.sin(this.t * 15 + limb.side * 1.7) * 0.34;
          if (settled) { tz += limb.side * 0.62; tx += 0.22 * limb.front; syMul = 0.68; sxMul = 1.18; } // legs melt flat
          else if (exprNow === 'sulky') { tx -= 0.34; tz += limb.side * 0.22; syMul = 0.86; } // tucked
          else if (exprNow === 'angry') { tz += limb.side * 0.20; tx -= 0.12; sxMul = 1.1; } // wide planted stance
          else if (exprNow === 'curious') { tx -= 0.16 * limb.front; tz += limb.side * 0.1; }
        } else if (limb.role === 'arm') {
          if (exprNow === 'happy') { tz = limb.side * 1.95; tx = 0.1; } // arms raised up!
          else if (exprNow === 'angry') { tz = limb.side * 1.02; tx = 0.34; } // hands on hips, wide stance
          else if (settled) { tz = limb.side * 0.02; tx = 0.3; syMul = 0.9; } // drooping, resting
          else if (exprNow === 'sulky') { tx = -1.05; tz = limb.side * 0.12; } // arms tucked across the front
          else if (exprNow === 'curious') { tz = limb.side < 0 ? -0.95 : b.z; tx = 0.05; } // one arm peeks out
          else { tx += Math.sin(this.t * 2.2 + limb.side) * 0.05; tz += Math.sin(this.t * 2.2 + limb.side * 2) * 0.04 + moveAmp * 0.12 * Math.sin(this.t * 9 + limb.side); }
        }
        limb.group.rotation.x += (tx - limb.group.rotation.x) * kLimb;
        limb.group.rotation.z += (tz - limb.group.rotation.z) * kLimb;
        limb.mesh.scale.y += (limb.baseScale.y * syMul - limb.mesh.scale.y) * kLimb;
        limb.mesh.scale.x += (limb.baseScale.x * sxMul - limb.mesh.scale.x) * kLimb;
        limb.mesh.scale.z += (limb.baseScale.z * sxMul - limb.mesh.scale.z) * kLimb;
      }
    }

    // body emissive for mood / anger
    if (c && c.bodyMat) {
      if (this.exprName === 'angry') {
        c.bodyMat.emissive.set('#c2452f');
        c.bodyMat.emissiveIntensity = 0.06 + 0.05 * Math.sin(this.t * 8);
      } else {
        c.bodyMat.emissive.set(this.genome.color || '#fff0d8');
        c.bodyMat.emissiveIntensity = damp(c.bodyMat.emissiveIntensity || 0, 0.0, 5, dt);
      }
    }
  }
}
