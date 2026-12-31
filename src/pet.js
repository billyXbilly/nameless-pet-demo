import * as THREE from 'three';
import {
  clamp, lerp, damp, angleLerp, shortAngle, easeOutCubic, easeInOutQuad, easeOutBack, smoothstep, TAU,
} from './utils.js';
import { buildCreature, baseGenome } from './genome.js';
import { makeBangTexture } from './face.js';
import { Brain } from './behavior.js';
import { traitForGenome } from './traits.js';

const K_SQUASH = 190;
const C_SQUASH = 13;

export class Pet {
  constructor({ scene, effects, audio, physics, hooks, symbols }) {
    this.scene = scene;
    this.effects = effects;
    this.audio = audio;
    this.physics = physics;
    this.hooks = hooks || {};
    this.symbols = symbols || null;

    this.root = new THREE.Group();
    this.squashG = new THREE.Group();
    this.pivotG = new THREE.Group();
    this.root.add(this.squashG);
    this.squashG.add(this.pivotG);
    scene.add(this.root);

    this.pos = { x: 0, z: 0 };
    this.home = { x: 0, z: 0 };
    this.yaw = 0.15;
    this.baseY = 0;
    this.hopY = 0;
    this.hopPhase = 0;
    this.hopIndex = 0;
    this.hopDur = 0.36;
    this.hopHeight = 0.15;

    this.squash = 0;
    this.squashVel = 0;
    this.lie = 0;
    this.lieTarget = 0;
    this.tiltX = 0;
    this.tiltZ = 0;
    this.spinY = 0;
    this.lift = 0;
    this.tremble = 0;
    this.armRaise = 0;
    this.eyeOpen = 1;
    this.eyeWide = 1;
    this.mouthSmile = 1;
    this.blush = 0.5;

    this.lookTarget = new THREE.Vector3(0, 0.6, 2);
    this.lookSmoothed = new THREE.Vector3(0, 0.6, 2);
    this.pupil = { lx: 0, ly: 0, rx: 0, ry: 0 };

    this.t = 0;
    this.state = 'idle';
    this.stateT = 0;
    this.stateDur = 0;
    this.idleT = 0;
    this.queue = [];
    this.currentBody = null;
    this.ready = false;
    this.bodies = []; // set by main (getter)
    this.getBodies = () => physics.bodies;
    this.getCameraPos = () => new THREE.Vector3(0, 2.6, 5.2);

    this.genome = null;
    this.creature = null;
    this.ancestors = [];
    this.pendingGenome = null;
    this.phase = null; // sub phase for complex states
    this.blinkTimer = 2 + Math.random() * 3;
    this.ringTimer = 0;
    this.shiverTimer = 0;

    // voice / touch reactions (body-only gestures)
    this.voice = null;
    this.voiceLog = [];
    this.listening = false;
    this.tasteT = 0;

    // v3: live gaze (pointer / front camera) + greeting wave with a vector "!" mark
    this.gazeTarget = new THREE.Vector3(0, 0.9, 3.2);
    this.gazeActive = false;
    this.greet = null;
    this.greetCooldown = 0;
    this.greetLog = [];
    // v4: wordless onboarding (first 10s with 0 objects → glance down at the camera button & wave)
    this.onboarding = null;
    this.onboardGetPoint = null;
    // v4: soft tint gradient fades in after evolving
    this.tintFade = 1;

    /* ---- v6 autonomous creature brain: drives, nature, eye-lead, sulk/startle ---------- */
    this.brain = new Brain();
    this.trait = null;
    this._leadT = 0;
    this._leadActive = false;
    this._tiltHold = 0;
    this._tiltT = 2.4 + Math.random() * 2.5;
    this._tiltDir = 1;
    this._doubleBlinkT = 0;
    this._zzzT = 0;
    this._hopStartIdx = -1;
    this.pendingReaction = null; // 'sulk' | 'play_hop' queued from a battle result
    this._buildBang();

    this.buildGenome(null, 1);
  }

  /* ------------------------------------------------ v4 wordless onboarding (Mash) ------------------------------------------------ */
  startOnboarding(getPoint, dur = 10) {
    this.onboarding = { t: 0, dur, waveAt: [3.0, 6.3, 8.9], waves: 0 };
    this.onboardGetPoint = getPoint || null;
  }

  stopOnboarding() {
    this.onboarding = null;
    this.onboardGetPoint = null;
  }

  /* ------------------------------------------------ v3 greeting: vector "!" pop + arm wave ------------------------------------------------ */
  _buildBang() {
    const tex = makeBangTexture();
    const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false, depthTest: false });
    const sprite = new THREE.Sprite(mat);
    sprite.center.set(0.5, 0.5);
    sprite.visible = false;
    sprite.scale.setScalar(0.42);
    sprite.renderOrder = 6;
    sprite.layers.set(1); // color-only: the "!" mark never enters the outline pass
    this.scene.add(sprite);
    this.bang = sprite;
    this.bangMat = mat;
  }

  greetWave(reason = 'hello') {
    if (this.state === 'evolveCharge') return false;
    if (this.greetCooldown > 0) return false;
    if (this.state === 'sleep') this._setState('wake', 0.7);
    this.greet = { t: 0, dur: 1.75, reason };
    this.greetCooldown = 2.0;
    this.greetLog.push({ reason, at: +this.t.toFixed(2) });
    if (this.greetLog.length > 12) this.greetLog.shift();
    this.audio.play('happy');
    this.squashVel -= 1.1;
    return true;
  }

  /* ------------------------------------------------ voice / touch reactions ------------------------------------------------ */
  setListening(on) {
    const v = !!on;
    if (this.listening === v) return;
    this.listening = v;
    if (v && this.state === 'sleep') this._setState('wake', 0.75);
  }

  reactVoice(kind, opts = {}) {
    if (this.state === 'evolveCharge') return false;
    const durations = {
      yes: 1.75, no: 1.6, unsure: 1.5, praise: 2.0, sulk: 2.1, anger: 1.9, greet: 1.4,
      stretch: 1.6, sleep: 1.3, play: 1.9, fight: 1.8, listen: 1.6, touch: 1.2,
    };
    if (this.state === 'sleep' && !['sleep', 'stretch'].includes(kind)) this._setState('wake', 0.7);
    if (['wander', 'lonely'].includes(this.state)) this._setState('idle');
    this.voice = { kind, t: 0, dur: opts.dur ?? durations[kind] ?? 1.5, opts };
    this.voiceLog.push({
      kind, at: +this.t.toFixed(2), text: opts.text || '',
      decision: opts.decision || null, intent: opts.intent || null,
    });
    if (this.voiceLog.length > 16) this.voiceLog.shift();

    const c = this._center();
    switch (kind) {
      case 'yes':
        this.audio.play('nod');
        this.effects.burst(c, { count: 5, colors: ['#fff1c4', '#fff'], speed: 1.0, up: 1.5, size: 0.4, life: 0.7 });
        break;
      case 'no': this.audio.play('nope'); break;
      case 'unsure': this.audio.play('curious'); break;
      case 'praise':
        this.audio.play('giggle');
        this.effects.burst(c, { count: 8, colors: ['#fff1c4', '#ffd9a0', '#fff'], speed: 1.2, up: 1.7, size: 0.42, life: 0.85 });
        break;
      case 'sulk': this.audio.play('sulk'); break;
      case 'anger': this.audio.play('huff'); break;
      case 'greet': this.audio.play('happy'); break;
      case 'stretch': this.audio.play('sleepy'); break;
      case 'sleep': this.audio.play('sleepy'); break;
      case 'play': this.audio.play('happy'); break;
      case 'fight': this.audio.play('drum', { gain: 0.26 }); break;
      case 'touch': this.audio.play('giggle'); break;
      default: this.audio.play('curious'); break;
    }
    if (kind === 'yes' || kind === 'praise' || kind === 'greet') this.squashVel -= 1.2;
    return true;
  }

  reactTouch() {
    if (this.state === 'evolveCharge') return false;
    if (this.state === 'sleep') this._setState('wake', 0.7);
    return this.reactVoice('touch', {});
  }

  /* ------------------------------------------------ v5 direct touch helpers (dock/object interplay) */
  // playful poke: squash-and-stretch bounce + soft pop + a shy tilt (called from app.js canvas tap)
  poke() {
    if (this.state === 'evolveCharge') return false;
    if (this.state === 'sleep') this._setState('wake', 0.7);
    this.squashVel -= 2.6;
    this._pokeTilt = 0.24 * (Math.random() < 0.5 ? -1 : 1);
    this.audio.play('pop');
    this._blinkT = 0.16; // a shy little blink
    this.effects.burst(this._center(), { count: 4, colors: ['#fff1c4', '#fff'], speed: 0.7, up: 0.9, size: 0.3, life: 0.5 });
    // v6: three quick pokes → sulks; a poke on a dozing/napping pet → startled recoil; otherwise just happy
    const react = this.brain ? this.brain.notify('poke') : 'happy';
    if (react === 'sulk') { this.startSulk(2.4); }
    else if (react === 'startled' && ['idle', 'wander', 'curio', 'cradle', 'playhop', 'stare', 'lonely'].includes(this.state)) { this.startStartled(); }
    return true;
  }

  // eyes + body drift toward a world point (object touched / dragged)
  lookAtPoint(x, y, z) {
    this.lookTarget.set(x, y, z);
  }

  /** a placeholder object was replaced by its AI-refined twin → re-point any reference to it */
  replaceBodyRef(oldB, newB) {
    if (this.currentBody === oldB) this.currentBody = newB;
    if (this.phase && this.phase.body === oldB) this.phase.body = newB;
    for (const q of this.queue) if (q && q.body === oldB) q.body = newB;
  }

  turnToward(x, z) {
    if (['evolveCharge', 'sleep'].includes(this.state)) return;
    this._faceDir(x - this.pos.x, z - this.pos.z, 0.016, 7);
  }

  // tossed/slid object → hop over and inspect it (reuses the inspect pipeline)
  inspectBody(body) {
    if (!body || this.state === 'evolveCharge' || this.state === 'sleep' === false) { /* allow from sleep */ }
    if (!body) return false;
    if (this.state === 'evolveCharge') return false;
    if (this.state === 'sleep') this._setState('wake', 0.6);
    this.queue.push({ body });
    if (['idle', 'evolveReady', 'lonely', 'wander', 'confused', 'fuss', 'beg'].includes(this.state)) this._startNextTask();
    return true;
  }

  /* ------------------------------------------------ v5 screen-press begging (wordless 조르기)
     The armless clay seed scurries right up to the camera plane and gently presses its face
     against the glass — soft front squash, wider curious dot eyes, tiny wiggle, "!" pop.
     Triggers (in app.js): empty room at start / salient object in the viewfinder / ~25s idle.
     Stops the moment it is tapped, fed, or the camera closes. */
  startBegging(reason = 'idle') {
    if (['evolveCharge', 'beg'].includes(this.state)) return false;
    if (this.state === 'sleep') this._setState('wake', 0.7);
    this._setState('beg');
    this.phase = { reason, stage: 'go', pressed: false };
    return true;
  }

  stopBegging() {
    if (this.state !== 'beg') return;
    this._setState('delight', 0.6); // hops happily back toward home
    this._moveHome = true;
  }

  /* ------------------------------------------------ model ------------------------------------------------ */
  buildGenome(genome, seed = 1) {
    this.genome = genome || baseGenome(seed);
    this.trait = traitForGenome(this.genome);
    this.brain.setGenome(this.genome);
    this._attachModel(this.genome);
  }

  _attachModel(genome, opts = {}) {
    if (this.creature) {
      this.pivotG.remove(this.creature.group);
      disposeGroup(this.creature.group);
    }
    const c = buildCreature(genome);
    this.pivotG.position.y = c.bodyCenterY;
    this.pivotG.add(c.group);
    this.creature = c;
    // v4: just-evolved body starts cream and the absorbed objects' colour tint blooms in smoothly
    if (opts.fade && (genome.stage || 0) > 0) {
      this.tintFade = 0;
      this._applyTintFade(0);
    } else {
      this.tintFade = 1;
    }
    // "soak" overlay: object colour seeping into the body before evolution (color-only layer, no outline)
    const soakMat = new THREE.MeshBasicMaterial({
      color: genome.palette.accent, transparent: true, opacity: 0, depthWrite: false,
    });
    const soak = new THREE.Mesh(c.bodyMesh.geometry, soakMat);
    soak.scale.setScalar(1.012);
    soak.layers.set(1);
    c.group.add(soak);
    this.soakOverlay = soak;
    this.soakMat = soakMat;
  }

  applyGenome(genome, opts = {}) {
    this.genome = genome;
    this.trait = traitForGenome(genome);
    this.brain.setGenome(genome);
    this._attachModel(genome, opts);
    this.squashVel -= 4.5;
  }

  _applyTintFade(k) {
    const c = this.creature;
    if (!c || !c.colorFade) return;
    const attr = c.bodyMesh.geometry.attributes.color;
    if (!attr) return;
    const { clean, final } = c.colorFade;
    const arr = attr.array;
    for (let i = 0; i < arr.length; i++) arr[i] = clean[i] + (final[i] - clean[i]) * k;
    attr.needsUpdate = true;
  }

  get colliderR() { return this.creature ? this.creature.colliderR : 0.42; }
  get bodyCenterY() { return this.creature ? this.creature.bodyCenterY : 0.46; }

  /* ------------------------------------------------ v6 autonomous actions (chosen by brain.js) ----------- */
  _cradle() { return (this.hooks.getCradle && this.hooks.getCradle()) || null; }

  // eyes lead the body: when the look target jumps > ~30°, the dots go first and the body yaw follows ~0.15s later
  _turnLead(dx, dz, dt, rate = 9) {
    if (Math.abs(dx) + Math.abs(dz) < 1e-5) return;
    const target = Math.atan2(dx, dz);
    const diff = Math.abs(shortAngle(this.yaw, target));
    if (!this._leadActive && diff > 0.5) { this._leadActive = true; this._leadT = 0.15; }
    if (this._leadT > 0) { this._leadT -= dt; return; }
    this._leadActive = false;
    this._faceDir(dx, dz, dt, rate);
  }

  startWanderTo(tx, tz) {
    if (!['idle', 'evolveReady', 'lonely', 'confused', 'wake'].includes(this.state)) return false;
    this._setState('wander');
    this.phase = { tx, tz, t: 0 };
    this.lookTarget.set(tx, 0.42, tz);
    return true;
  }

  startCurious(body) {
    if (!body) return false;
    if (!['idle', 'evolveReady', 'lonely', 'confused', 'wake'].includes(this.state)) return false;
    this._setState('curio');
    this.phase = { body, stage: 'go', t: 0, dur: 1.9 + Math.random() * 0.9, poked: false, rounds: 0, side: Math.random() < 0.5 ? -1 : 1, ang: 0, ang0: 0 };
    this.lookTarget.set(body.pos.x, body.pos.y, body.pos.z);
    return true;
  }

  startCradleRest() {
    const c = this._cradle();
    if (!c) return false;
    if (!['idle', 'evolveReady', 'lonely', 'confused', 'wake'].includes(this.state)) return false;
    this._setState('cradle');
    this.phase = { stage: 'go', t: 0, dur: 8 + Math.random() * 9, zzzT: 0.5 };
    this.lookTarget.set(c.center.x, 0.45, c.center.z);
    return true;
  }

  startPlayHop() {
    if (!['idle', 'evolveReady', 'lonely', 'confused', 'wake'].includes(this.state)) return false;
    this._setState('playhop');
    this.phase = { t: 0, jumps: 2 + (Math.random() < 0.5 ? 0 : 1), jd: 0.44, gap: 0.14, lastK: 0, spun: false, spinT: 0, noted: false };
    this.stateDur = this.phase.jumps * (this.phase.jd + this.phase.gap) + 0.62;
    this.audio.play('happy');
    return true;
  }

  startStare() {
    if (!['idle', 'evolveReady', 'lonely', 'confused', 'wake'].includes(this.state)) return false;
    this._setState('stare');
    this.phase = { stage: 'look', t: 0 };
    if (this.camPos) this.lookTarget.copy(this.camPos);
    return true;
  }

  startSulk(dur = 2.4) {
    if (['evolveCharge', 'evolved', 'sleep'].includes(this.state)) return false;
    this._setState('sulk', dur);
    this.phase = { t: 0, huffed: false };
    this.audio.play('sulk');
    return true;
  }

  startStartled() {
    if (!['idle', 'evolveReady', 'lonely', 'confused', 'wake', 'wander', 'curio', 'cradle', 'rest'].includes(this.state)) return false;
    this._setState('startled', 0.72);
    this.phase = { t: 0, jumped: false };
    return true;
  }

  // battle result → queued reaction once we are back in the room
  onBattleResult(result) {
    this.pendingReaction = result === 'lose' ? 'sulk' : result === 'win' ? 'play_hop' : null;
    if (result === 'lose') this.brain.notify('battle_lose');
    else if (result === 'win') this.brain.notify('battle_win');
  }

  onReturnFromBattle() {
    if (this.state === 'sleep') this._setState('wake', 0.5);
    this._setState('idle');
    const r = this.pendingReaction;
    this.pendingReaction = null;
    if (r === 'sulk') { this.audio.play('sulk'); this.startSulk(2.8); }
    else if (r === 'play_hop') { this._setState('idle'); this.squashVel -= 1.2; this.startPlayHop(); }
    this.brain.thinkT = 0.6;
  }

  /** decisive autonomous step: ask the brain what to do next */
  _autonomousStep() {
    const bodies = this.getBodies();
    const cradle = this._cradle();
    const ctx = {
      hasObjects: bodies.length > 0,
      hasUnobserved: bodies.some((b) => !b.observed && !b.absorbed && !b.consumed),
      cradle: !!cradle,
      structures: !!(this.hooks.getPlayStructure && this.hooks.getPlayStructure()),
      gazeActive: !!this.gazeActive,
    };
    const a = this.brain.choose(ctx);
    if (a.type === 'curious_inspect') {
      const b = this._pickInspectBody();
      if (b && this.startCurious(b)) return;
    } else if (a.type === 'rest_cradle' && cradle) {
      if (this.startCradleRest()) return;
    } else if (a.type === 'play_hop') {
      if (this.startPlayHop()) return;
    } else if (a.type === 'stare_user') {
      if (this.startStare()) return;
    }
    const spot = this._pickWanderSpot();
    if (!this.startWanderTo(spot.x, spot.z)) this.brain.thinkT = 1.2;
  }

  _pickInspectBody() {
    const bodies = this.getBodies().filter((b) => !b.absorbed && !b.consumed);
    if (!bodies.length) return null;
    // prefer the least-recently observed / nearest
    let best = null, bestScore = -1e9;
    for (const b of bodies) {
      const d = Math.hypot(b.pos.x - this.pos.x, b.pos.z - this.pos.z);
      const s = (b.observed ? 0 : 1.2) - d * 0.35 + Math.random() * 0.5;
      if (s > bestScore) { bestScore = s; best = b; }
    }
    return best;
  }

  _pickWanderSpot() {
    const bodies = this.getBodies();
    const cradle = this._cradle();
    let best = null, bestScore = -1e9;
    for (let i = 0; i < 14; i++) {
      const ang = Math.random() * TAU;
      const rad = 0.8 + Math.random() * 1.7;
      const x = clamp(Math.cos(ang) * rad, -2.3, 2.3);
      const z = clamp(Math.sin(ang) * rad * 0.85 + 0.1, -1.9, 2.0);
      let minD = 99;
      for (const b of bodies) minD = Math.min(minD, Math.hypot(x - b.pos.x, z - b.pos.z) - b.r - this.colliderR - 0.08);
      if (cradle) minD = Math.min(minD, Math.max(Math.abs(x - cradle.center.x), Math.abs(z - cradle.center.z)) - 0.75);
      const dFromMe = Math.hypot(x - this.pos.x, z - this.pos.z);
      const score = Math.min(minD, 1.2) * 1.5 + Math.min(dFromMe, 1.8) * 0.6 + Math.random() * 0.3;
      if (score > bestScore) { bestScore = score; best = { x, z }; }
    }
    return best || { x: 1.0, z: 0.6 };
  }

  /** test/debug entry to trigger a specific autonomous action */
  debugAction(name) {
    if (this.brain) this.brain.thinkT = 999; // hold autonomous picks while a scripted action runs
    if (!['idle', 'evolveReady', 'lonely', 'confused', 'wake'].includes(this.state)) {
      this.baseY = 0; this.spinY = 0;
      this._setState('idle');
    }
    if (name === 'wander') { const s = this._pickWanderSpot(); return this.startWanderTo(s.x, s.z); }
    if (name === 'curio') { const b = this._pickInspectBody() || this.currentBody; return this.startCurious(b); }
    if (name === 'cradle') return this.startCradleRest();
    if (name === 'playhop') return this.startPlayHop();
    if (name === 'stare') return this.startStare();
    if (name === 'sulk') return this.startSulk(2.8);
    if (name === 'startled') return this.startStartled();
    return false;
  }

  /* ------------------------------------------------ events from main ------------------------------------------------ */
  onBodyDropped(body) {
    this.queue.push({ body });
    this.brain && this.brain.notify('dropped');
    if (['idle', 'evolveReady', 'lonely', 'sleep', 'wander', 'confused', 'fuss', 'beg', 'curio', 'cradle', 'playhop', 'stare', 'sulk', 'startled'].includes(this.state)) {
      if (this.state === 'evolveReady') { this.ready = false; this.hooks.onReadyChange && this.hooks.onReadyChange(false); }
      if (this.state === 'sleep') { this._setState('wake', 0.85); }
      else if (this.state === 'cradle') { if (this.phase) { this.phase.stage = 'hopOut'; this.phase.t = 0; this.phase.fromX = this.pos.x; this.phase.fromZ = this.pos.z; this.phase.fromY = this.baseY; } }
      else if (this.state !== 'wake') { this._setState('wake', 0.35); }
    }
  }

  notifyReady(value) {
    if (this.ready === value) return;
    this.ready = value;
    this.hooks.onReadyChange && this.hooks.onReadyChange(value);
  }

  wake() {
    if (this.state === 'sleep') this._setState('wake', 0.85);
  }

  // returns 'ok' | 'notready' | 'busy'
  startEvolve(nextGenome) {
    if (this.state !== 'evolveReady') {
      if (['idle', 'proud', 'lonely'].includes(this.state)) {
        this._setState('confused', 0.85);
      }
      return 'notready';
    }
    this.pendingGenome = nextGenome;
    this.notifyReady(false);
    this._setState('evolveCharge', 1.65);
    this.audio.play('sparkle');
    return 'ok';
  }

  resetFor(genome) {
    this.queue.length = 0;
    this.currentBody = null;
    this.pendingGenome = null;
    this.ready = false;
    this.pos.x = this.home.x; this.pos.z = this.home.z;
    this.yaw = 0.15;
    this.baseY = 0; this.hopY = 0; this.hopPhase = 0; this.hopIndex = 0;
    this.spinY = 0; this.lift = 0; this.lie = 0; this.lieTarget = 0;
    this.squash = 0; this.squashVel = 0; this.phase = null;
    this._prevState = null;
    this.pendingReaction = null;
    this.brain = new Brain();
    this.applyGenome(genome);
    this._setState('idle');
  }

  // clear transient motion/state when a saved session is restored (genome & pos are set by the caller)
  newbornReset() {
    this.queue.length = 0;
    this.currentBody = null;
    this.pendingGenome = null;
    this.ready = false;
    this.baseY = 0; this.hopY = 0; this.hopPhase = 0; this.hopIndex = 0;
    this.spinY = 0; this.lift = 0; this.lie = 0; this.lieTarget = 0;
    this.squash = 0; this.squashVel = 0; this.phase = null;
    this.voice = null; this.listening = false;
    this._prevState = null;
  }

  confuse() {
    if (['idle', 'evolveReady'].includes(this.state)) {
      this._prevState = this.state;
      this._setState('confused', 0.85);
    }
  }

  /* ------------------------------------------------ state machine ------------------------------------------------ */
  _setState(name, dur = 0) {
    this.state = name;
    this.stateT = 0;
    this.stateDur = dur;
    this.phase = null;
    switch (name) {
      case 'idle':
        this.idleT = 0;
        this.nextWander = 4 + Math.random() * 4;
        this.lieTarget = 0;
        if (this.brain) this.brain.thinkT = Math.max(this.brain.thinkT || 0, 0.9);
        break;
      case 'curio':
      case 'cradle':
      case 'playhop':
      case 'stare':
      case 'startled':
        break;
      case 'sulk':
        this.lieTarget = 0;
        break;
      case 'notice':
        this.audio.play('curious');
        this.squashVel -= 1.6;
        break;
      case 'scared':
        this.audio.play('scared');
        this.phase = { jumped: false };
        break;
      case 'delight':
        this.audio.play('happy');
        this.effects.burst(this._center(), { count: 7, colors: [this.genome.palette.accent, '#fff0b8'], speed: 1.1, up: 1.6, size: 0.4, life: 0.7 });
        break;
      case 'grumpy':
        this.audio.play('grumpy');
        this.squashVel -= 1.2;
        break;
      case 'idea':
        this.audio.play('curious');
        this.phase = { burst: false };
        break;
      case 'buildWatch':
        break;
      case 'proud':
        this.audio.play('proud');
        break;
      case 'evolveReady':
        this.notifyReady(true);
        this.ringTimer = 0;
        break;
      case 'evolveCharge':
        this.phase = { burst: false };
        break;
      case 'evolved':
        this.audio.play('win');
        this.effects.ring(this._ground(), { color: this.genome.tint || '#fff1c4', from: 0.4, to: 3.4, dur: 0.9, opacity: 1 });
        this.effects.burst(this._center(), { count: 26, colors: [this.genome.tint || this.genome.palette.accent, this.genome.tint2 || this.genome.palette.secondary, this.genome.palette.accent, '#fff4cf'], speed: 2.0, up: 2.2, size: 0.55, life: 1.1, spread: 0.3 });
        break;
      case 'sleep':
        this.audio.play('sleepy');
        break;
      case 'lonely':
        this.lieTarget = 0;
        break;
      case 'wander':
        this.phase = { tx: this.home.x + (Math.random() - 0.5) * 2.4, tz: this.home.z + (Math.random() - 0.5) * 2.4 };
        break;
      case 'fuss':
        this.phase = { body: this._nearestBody(), stage: 'go', t: 0 };
        break;
      default:
        break;
    }
  }

  _center() {
    return new THREE.Vector3(this.pos.x, this.baseY + this.hopY + this.bodyCenterY, this.pos.z);
  }

  _ground() {
    return new THREE.Vector3(this.pos.x, this.baseY + 0.03, this.pos.z);
  }

  _nearestBody() {
    let best = null, bd = 1e9;
    for (const b of this.getBodies()) {
      const d = Math.hypot(b.pos.x - this.pos.x, b.pos.z - this.pos.z);
      if (d < bd) { bd = d; best = b; }
    }
    return best;
  }

  _startNextTask() {
    while (this.queue.length) {
      const task = this.queue.shift();
      const b = task.body;
      if (!this.getBodies().includes(b)) continue;
      this.currentBody = b;
      const scary = (b.spec.spikiness ?? 0) >= 0.5 || (b.spec.source === 'photo' && b.spec.mass > 1.75 && b.spec.roundness < 0.45);
      if (scary) this._setState('scared', 0.9);
      else this._setState('notice', 0.45);
      return;
    }
  }

  _afterTask() {
    this.currentBody = null;
    if (this.queue.length) { this._startNextTask(); return; }
    if (this.hooks.canBuild && this.hooks.canBuild()) {
      this._setState('idea', 0.95);
      return;
    }
    if (this.hooks.isReady && this.hooks.isReady()) {
      this._setState('evolveReady');
      return;
    }
    this._setState('idle');
  }

  /* ------------------------------------------------ movement ------------------------------------------------ */
  _faceDir(dx, dz, dt, rate = 9) {
    if (Math.abs(dx) + Math.abs(dz) < 1e-5) return;
    const target = Math.atan2(dx, dz);
    this.yaw = angleLerp(this.yaw, target, 1 - Math.exp(-rate * dt));
  }

  _advanceHop(dt, speed) {
    this.hopDur = clamp(0.4 - speed * 0.06, 0.24, 0.4);
    this.hopHeight = 0.08 + speed * 0.055;
    this.hopPhase += dt / this.hopDur;
    const idx = Math.floor(this.hopPhase);
    const f = this.hopPhase - Math.floor(this.hopPhase);
    if (idx !== this.hopIndex) {
      this.hopIndex = idx;
      // landing: squash + a little pixel-dust puff under the feet
      this.squashVel -= 2.0 + speed * 0.42;
      this.audio.play('step');
      const dx = Math.sin(this.yaw), dz = Math.cos(this.yaw);
      if (this.effects && this.effects.dust) {
        // puffs left behind the trailing edge of the hop (in front of the feet they'd be hidden by the body)
        this.effects.dust(new THREE.Vector3(this.pos.x - dx * 0.36, this.baseY + 0.03, this.pos.z - dz * 0.36), {
          count: speed > 1.4 ? 6 : 5, dirX: dx, dirZ: dz, speed: 0.30 + speed * 0.16, size: 0.44 + speed * 0.08, spread: 0.22,
        });
      }
    }
    // take-off stretch (squash & stretch: stretch up on ascent, spring compresses it on landing)
    if (this._hopStartIdx !== idx && f < 0.16) {
      this._hopStartIdx = idx;
      this.squashVel += 1.6 + speed * 0.3;
    }
    this.hopY = Math.sin(f * Math.PI) * this.hopHeight;
  }

  _stopHop(dt) {
    this.hopPhase = 0; this.hopIndex = 0;
    this.hopY = damp(this.hopY, 0, 14, dt);
  }

  _moveToward(tx, tz, speed, dt, face = true, lead = true) {
    const dx = tx - this.pos.x, dz = tz - this.pos.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 0.001) return 0;
    const step = Math.min(dist, speed * dt);
    this.pos.x += (dx / dist) * step;
    this.pos.z += (dz / dist) * step;
    if (face) { if (lead) this._turnLead(dx, dz, dt, 9); else this._faceDir(dx, dz, dt, 10); }
    this._advanceHop(dt, speed);
    return dist - step;
  }

  /* ------------------------------------------------ body poking ------------------------------------------------ */
  _pokeBody(body, strengthMul = 1) {
    const dx = body.pos.x - this.pos.x, dz = body.pos.z - this.pos.z;
    const d = Math.hypot(dx, dz) || 1;
    const nx = dx / d, nz = dz / d;
    const power = this.genome.stats?.power ?? 1;
    const impulseMag = (1.35 + 1.1 * power) * strengthMul;
    this.physics.applyImpulse(body, new THREE.Vector3(nx * impulseMag, 0.55, nz * impulseMag));
    this.squashVel -= 2.8;
    const el = body.spec.elasticity ?? 0.2;
    if (el > 0.5) this.audio.play('boing', { pitch: 0.8 + Math.random() * 0.5 });
    else {
      this.audio.play('hit', { strength: 0.45 + power * 0.3 });
    }
    this.effects.burst(new THREE.Vector3(body.pos.x, body.pos.y, body.pos.z), {
      count: 3, colors: ['#fff2cf', body.spec.colors?.[0] || '#ffe3a6'], speed: 0.7, up: 0.8, size: 0.3, life: 0.45, spread: 0.15,
    });
    // pet recoil: objects resist being pushed
    const resist = clamp(body.mass / 2.4, 0.05, 0.85);
    this.pos.x -= nx * resist * 0.12;
    this.pos.z -= nz * resist * 0.12;
  }

  /* ------------------------------------------------ main update ------------------------------------------------ */
  update(dt, cameraPos) {
    this.t += dt;
    this.stateT += dt;
    if (cameraPos) this.camPos = cameraPos;
    if (this.tasteT > 0) this.tasteT = Math.max(0, this.tasteT - dt);
    if (this.greetCooldown > 0) this.greetCooldown = Math.max(0, this.greetCooldown - dt);
    if (this.greet) { this.greet.t += dt; if (this.greet.t >= this.greet.dur) this.greet = null; }
    if (this.voice && ['wander', 'lonely'].includes(this.state)) this._setState('idle');

    // v6 brain drives follow what the pet is doing right now
    if (this.brain) {
      const act = ({ cradle: 'rest', sleep: 'sleep', playhop: 'play', play: 'play', delight: 'play', evolved: 'play',
        wander: 'walk', curio: 'curio', approach: 'curio', inspect: 'curio', stare: 'walk', beg: 'walk', fuss: 'curio' })[this.state] || 'idle';
      this.brain.update(dt, act);
    }

    switch (this.state) {
      case 'idle': this._updateIdle(dt); break;
      case 'wander': this._updateWander(dt); break;
      case 'curio': this._updateCurio(dt); break;
      case 'cradle': this._updateCradle(dt); break;
      case 'playhop': this._updatePlayHop(dt); break;
      case 'stare': this._updateStare(dt); break;
      case 'sulk': this._updateSulk(dt); break;
      case 'startled': this._updateStartled(dt); break;
      case 'fuss': this._updateFuss(dt); break;
      case 'notice': this._updateNotice(dt); break;
      case 'scared': this._updateScared(dt); break;
      case 'approach': this._updateApproach(dt); break;
      case 'inspect': this._updateInspect(dt); break;
      case 'delight':
        this._stopHop(dt);
        this.hopY = Math.abs(Math.sin((this.stateT / 0.34) * Math.PI)) * 0.24;
        this.spinY = easeOutCubic(this.stateT / this.stateDur) * TAU;
        if (this.stateT >= this.stateDur) { this.spinY = 0; this._afterTask(); }
        break;
      case 'grumpy':
        this._stopHop(dt);
        if (this.stateT >= this.stateDur) this._afterTask();
        break;
      case 'idea': this._updateIdea(dt); break;
      case 'buildWatch': this._updateBuildWatch(dt); break;
      case 'play': this._updatePlay(dt); break;
      case 'proud':
        this._stopHop(dt);
        if (this.stateT > 0.25 && this.stateT < 0.45) this.hopY = Math.sin(((this.stateT - 0.25) / 0.2) * Math.PI) * 0.14;
        else if (this.stateT >= 0.45) this.hopY = 0;
        if (this.stateT >= this.stateDur) {
          if (this.hooks.isReady && this.hooks.isReady()) {
            this._setState('evolveReady');
          } else this._setState('idle');
        }
        break;
      case 'evolveReady': this._updateEvolveReady(dt); break;
      case 'confused':
        this._stopHop(dt);
        if (this.stateT >= this.stateDur) {
          this._setState(this._prevState === 'evolveReady' ? 'evolveReady' : 'idle');
          this._prevState = null;
        }
        break;
      case 'evolveCharge': this._updateEvolveCharge(dt); break;
      case 'evolved':
        this._stopHop(dt);
        this.hopY = Math.abs(Math.sin((this.stateT / 0.4) * Math.PI)) * 0.22 * Math.max(0, 1 - this.stateT / 1.1);
        this.spinY = easeOutCubic(this.stateT / 0.9) * TAU;
        if (this.stateT >= this.stateDur) { this.spinY = 0; this._setState('idle'); }
        break;
      case 'lonely': this._updateLonely(dt); break;
      case 'beg': this._updateBeg(dt); break;
      case 'sleep': this._updateSleep(dt); break;
      case 'wake':
        this._stopHop(dt);
        if (this.stateT >= this.stateDur) {
          if (this.queue.length) this._startNextTask();
          else if (this.hooks.isReady && this.hooks.isReady()) this._setState('evolveReady');
          else this._setState('idle');
        }
        break;
      default: break;
    }

    // v3 live gaze: pointer / front-camera tracking drives the eyes whenever the pet isn't busy with something specific
    this._gazeBusyNow = false;
    if (this.greet && this.camPos && this.greet.reason !== 'onboard') {
      this.lookTarget.copy(this.camPos);
    } else if (this.gazeActive && this.gazeTarget) {
      const gazeBusy = ['notice', 'scared', 'approach', 'inspect', 'fuss', 'buildWatch', 'idea', 'evolveCharge', 'play', 'delight', 'evolved', 'beg', 'curio', 'cradle', 'playhop', 'stare', 'sulk', 'startled'].includes(this.state);
      this._gazeBusyNow = gazeBusy;
      const vSulk = this.voice && this.voice.kind === 'sulk';
      if (!gazeBusy && !vSulk) this.lookTarget.copy(this.gazeTarget);
      // v5 "it is REALLY looking at me": the WHOLE BODY follows the viewer — a lively yaw turn
      // (faster than v4.1) plus a subtle pitch/tilt toward the gaze height, on top of the dot-eye shift
      if (!gazeBusy && !vSulk && this.camPos && ['idle', 'evolveReady', 'confused', 'proud', 'wake', 'lonely'].includes(this.state)) {
        this._turnLead(this.camPos.x - this.pos.x, this.camPos.z - this.pos.z, dt, 4.6);
        // gaze offset (−1..1) → gentle whole-body lean toward whoever it is looking at
        const gx = this.gazeTarget.x - this.pos.x;
        const gz = this.gazeTarget.z - this.pos.z;
        const gd = Math.hypot(gx, gz) || 1;
        const side = (gx / gd) * Math.cos(this.yaw) - (gz / gd) * Math.sin(this.yaw); // −1..1 lateral
        this.gazeLean = damp(this.gazeLean ?? 0, clamp(side, -1, 1) * 0.16, 5, dt); // ±0.16 rad tilt
        // the eyes lead the body: a stronger horizontal bias toward the gaze offset
        this.gazeEyeBoost = clamp(Math.abs(this.gazeTarget.x) > 0.01 ? 1 : 0, 0, 1);
      } else if (!gazeBusy) {
        this.gazeLean = damp(this.gazeLean ?? 0, 0, 4, dt);
      }
    } else if (this.gazeLean) {
      this.gazeLean = damp(this.gazeLean, 0, 4, dt);
    }

    // v4 wordless onboarding: for the first ~10s with no objects, glance down at the camera button and wave
    if (this.onboarding) {
      const ob = this.onboarding;
      ob.t += dt;
      if (ob.waves < ob.waveAt.length && ob.t >= ob.waveAt[ob.waves]) {
        ob.waves++;
        if (!this.greet) { this.greetCooldown = 0; this.greetWave('onboard'); }
      }
      if (ob.t >= ob.dur) this.stopOnboarding();
    }
    if (this.onboarding && this.onboardGetPoint && !this.voice &&
        !(this.greet && this.greet.reason !== 'onboard') &&
        ['idle', 'wander', 'evolveReady', 'wake'].includes(this.state)) {
      try { this.lookTarget.copy(this.onboardGetPoint()); } catch (e) { /* ignore */ }
    }

    // v4.1 greeting / onboarding hello: turn the whole body toward whoever it is greeting (camera or the camera button)
    if (this.greet) {
      const dx = this.lookTarget.x - this.pos.x, dz = this.lookTarget.z - this.pos.z;
      if (Math.hypot(dx, dz) > 0.25) this._faceDir(dx, dz, dt, 5.2);
    }

    // face the player while showing off (proud / ready to evolve / freshly evolved)
    if (this.camPos && ['proud', 'evolveReady', 'evolved', 'confused'].includes(this.state) && this.stateT > 0.15) {
      this._faceDir(this.camPos.x - this.pos.x, this.camPos.z - this.pos.z, dt, 4.5);
    }

    // voice gesture / listening progress (body-only reaction)
    if (this.voice) {
      const v = this.voice;
      v.t += dt;
      if (v.kind === 'sulk') this.lookTarget.set(this.pos.x, 0.05, this.pos.z + 0.85);
      else if (this.camPos) this.lookTarget.copy(this.camPos);
      const cam = this.camPos;
      if (cam) {
        const dx = this.pos.x - cam.x, dz = this.pos.z - cam.z;
        const d = Math.hypot(dx, dz) || 1;
        const nx = dx / d, nz = dz / d; // away from the user
        const busy = ['play', 'inspect', 'approach', 'fuss', 'buildWatch', 'evolveCharge', 'notice', 'scared'].includes(this.state);
        if (v.kind === 'no' && v.t < 0.42 && !busy) {
          this.pos.x += nx * 1.25 * dt; this.pos.z += nz * 1.25 * dt;
          this._stopHop(dt);
          if (Math.hypot(this.pos.x, this.pos.z) > 2.2) { this.pos.x *= 0.98; this.pos.z *= 0.98; }
        } else if (v.kind === 'play' && !busy) {
          const tx = this.home.x - nx * 1.15, tz = this.home.z - nz * 1.15;
          if (Math.hypot(tx - this.pos.x, tz - this.pos.z) > 0.14) this._moveToward(tx, tz, 1.75, dt, false);
          else this._stopHop(dt);
          this._faceDir(-nx, -nz, dt, 10);
        }
      }
      if (v.t >= v.dur) {
        const k = v.kind;
        this.voice = null;
        if (k === 'sleep') this._setState('sleep');
        else if (k === 'stretch' && this.state === 'sleep') this._setState('wake', 0.5);
      }
    } else if (this.listening && this.camPos) {
      this.lookTarget.copy(this.camPos);
    }

    this._updateVisuals(dt);
  }

  _updateIdle(dt) {
    this._stopHop(dt);
    this.idleT += dt;
    if (this.voice) return;
    if (this.queue.length) { this._startNextTask(); return; }
    const bodies = this.getBodies();
    // gentle looking around (eyes wander softly even while the body rests)
    const cam = this.camPos || new THREE.Vector3(0, 2.6, 5.2);
    const lookPhase = Math.sin(this.t * 0.45);
    this.lookTarget.set(this.pos.x + lookPhase * 1.4, 0.6 + Math.sin(this.t * 0.3) * 0.2, this.pos.z + 1.6);
    if (Math.sin(this.t * 0.31 + 1) > 0.75) this.lookTarget.copy(cam);

    // v6: the brain decides the next autonomous action once its think timer runs out
    if (!this.onboarding && this.brain && this.brain.thinkT <= 0) {
      this._autonomousStep();
      return;
    }
    if (!this.onboarding && (!this.brain)) {
      if (this.idleT > this.nextWander && !bodies.length) { this._setState('wander'); return; }
    }
    if (!bodies.length && this.idleT > 28) { this._setState('lonely'); return; }
  }

  _updateWander(dt) {
    const p = this.phase;
    if (!p) { this._setState('idle'); return; }
    p.t = (p.t || 0) + dt;
    const sp = 0.95 * ((this.trait && this.trait.speed) || 1);
    this.lookTarget.set(p.tx, 0.42, p.tz);
    const rem = this._moveToward(p.tx, p.tz, sp, dt);
    if (rem < 0.1 || p.t > 4.4) {
      this._setState('idle');
      this.brain.thinkT = Math.max(this.brain.thinkT || 0, 1.1 + Math.random() * 1.6);
    }
  }

  /* v6 curious_inspect: walk up to an object, tilt the head and stare, maybe a tiny poke,
     sometimes walk around behind it for another peek */
  _updateCurio(dt) {
    const p = this.phase;
    const b = p && p.body;
    if (!p || !b || !this.getBodies().includes(b) || b.consumed) { this._setState('idle'); return; }
    const dx = b.pos.x - this.pos.x, dz = b.pos.z - this.pos.z;
    const dist = Math.hypot(dx, dz) || 1e-4;
    const reach = this.colliderR + b.r + 0.22;
    const speed = 1.35 * ((this.trait && this.trait.speed) || 1);
    this.lookTarget.set(b.pos.x, b.pos.y + 0.04, b.pos.z);
    if (p.stage === 'go') {
      p.t += dt;
      const tx = b.pos.x - (dx / dist) * reach, tz = b.pos.z - (dz / dist) * reach;
      const rem = this._moveToward(tx, tz, speed, dt);
      if (rem < 0.1 || dist < reach + 0.05) { p.stage = 'peek'; p.t = 0; p.poked = false; this.audio.play('curious'); }
      if (p.t > 6) { this._setState('idle'); }
    } else if (p.stage === 'peek') {
      p.t += dt;
      this._stopHop(dt);
      this._faceDir(dx, dz, dt, 8);
      if (!p.poked && p.t > 0.9 && (p.rounds > 0 || Math.random() < 0.75)) {
        p.poked = true;
        this._pokeBody(b, 0.55);
        this.brain.notify('touched_object');
      }
      if (p.t >= p.dur) {
        if (p.rounds < 1 && Math.random() < 0.65) {
          // scurry around behind the object for another look
          p.rounds++; p.stage = 'around'; p.t = 0;
          p.rad = b.r + this.colliderR + 0.2;
          p.ang = Math.atan2(this.pos.z - b.pos.z, this.pos.x - b.pos.x);
          p.angTo = p.ang + Math.PI * p.side;
        } else {
          this.brain.notify('observed');
          this._setState('idle');
          this.brain.thinkT = Math.max(this.brain.thinkT || 0, 1.3 + Math.random() * 2);
        }
      }
    } else if (p.stage === 'around') {
      p.t += dt;
      const step = (Math.PI * 1.9 * dt) * p.side;
      const remaining = (p.angTo - p.ang) * p.side;
      if (remaining > 0) p.ang += Math.abs(step) > Math.abs(remaining) ? (p.angTo - p.ang) : step;
      this.pos.x = b.pos.x + Math.cos(p.ang) * p.rad;
      this.pos.z = b.pos.z + Math.sin(p.ang) * p.rad;
      this._advanceHop(dt, 1.2);
      this._faceDir(-Math.sin(p.ang) * p.side, Math.cos(p.ang) * p.side, dt, 10);
      this.lookTarget.set(b.pos.x, b.pos.y + 0.04, b.pos.z);
      if ((p.angTo - p.ang) * p.side <= 0.04 || p.t > 6) {
        p.stage = 'peek'; p.t = 0; p.poked = false; p.dur = 1.6;
        this._stopHop(dt);
      }
    }
  }

  /* v6 rest_cradle: scurry to the U cradle, hop into the dip, close the eyes and doze (Zzz) */
  _updateCradle(dt) {
    const c = this._cradle();
    const p = this.phase;
    if (!c || !p) { this._setState('idle'); return; }
    const sp = 1.25 * ((this.trait && this.trait.speed) || 1);
    if (p.stage === 'go') {
      p.t += dt;
      this.lookTarget.set(c.center.x, 0.45, c.center.z);
      const rem = this._moveToward(c.entry.x, c.entry.z, sp, dt);
      if (rem < 0.12 || p.t > 6) {
        p.stage = 'hopIn'; p.t = 0;
        p.fromX = this.pos.x; p.fromZ = this.pos.z; p.fromY = this.baseY; p.hopDur = 0.55;
        this.audio.play('boing', { pitch: 1.2 });
      }
    } else if (p.stage === 'hopIn') {
      p.t += dt;
      this._stopHop(dt);
      const k = clamp(p.t / p.hopDur, 0, 1);
      this.pos.x = lerp(p.fromX, c.center.x, easeInOutQuad(k));
      this.pos.z = lerp(p.fromZ, c.center.z, easeInOutQuad(k));
      this.baseY = lerp(p.fromY, c.topY, k) + Math.sin(k * Math.PI) * 0.36;
      this._turnLead(c.center.x - this.pos.x, c.center.z - this.pos.z, dt, 8);
      if (k >= 1) {
        p.stage = 'rest'; p.t = 0; p.zzzT = 0.45;
        this.baseY = c.topY;
        this.squashVel -= 1.8;
        this.audio.play('sleepy');
      }
    } else if (p.stage === 'rest') {
      p.t += dt;
      this._stopHop(dt);
      this.lookTarget.set(this.pos.x + 0.05, this.baseY + 0.02, this.pos.z + 1.0);
      if (this.camPos) this._faceDir(this.camPos.x - this.pos.x, this.camPos.z - this.pos.z, dt, 1.4);
      p.zzzT -= dt;
      if (p.zzzT <= 0) {
        p.zzzT = 1.55;
        if (this.symbols) this.symbols.zzz(new THREE.Vector3(this.pos.x + 0.14, this.baseY + this.bodyCenterY * 1.95, this.pos.z), 1);
      }
      if (p.t >= p.dur || this.brain.energy >= 0.995) {
        p.stage = 'hopOut'; p.t = 0;
        p.fromX = this.pos.x; p.fromZ = this.pos.z; p.fromY = this.baseY;
        this.brain.notify('rest_done');
        this.audio.play('curious');
      }
      // interrupted by a new object → hop out first (onBodyDropped flips the stage)
    } else if (p.stage === 'hopOut') {
      p.t += dt;
      this._stopHop(dt);
      const k = clamp(p.t / 0.5, 0, 1);
      this.pos.x = lerp(p.fromX, c.entry.x, easeInOutQuad(k));
      this.pos.z = lerp(p.fromZ, c.entry.z, easeInOutQuad(k));
      this.baseY = lerp(p.fromY, 0, k) + Math.sin(k * Math.PI) * 0.30;
      if (k >= 1) {
        this.baseY = 0;
        this.squashVel -= 1.4;
        this._setState('idle');
        this.brain.thinkT = Math.max(this.brain.thinkT || 0, 1.2 + Math.random() * 1.6);
      }
    }
  }

  /* v6 play_hop: two-three excited hops in place + a happy full spin, with a pixel note */
  _updatePlayHop(dt) {
    const p = this.phase;
    if (!p) { this._setState('idle'); return; }
    p.t += dt;
    this._stopHop(dt);
    const cycle = p.jd + p.gap;
    const jumpEnd = p.jumps * cycle;
    if (p.t < jumpEnd) {
      const local = p.t % cycle;
      const k = clamp(local / p.jd, 0, 1);
      this.hopY = k < 1 ? Math.sin(k * Math.PI) * 0.30 : 0;
      if (p.t < 0.14 && !p.noted) {
        p.noted = true;
        if (this.symbols) this.symbols.pop('note', new THREE.Vector3(this.pos.x + 0.24, this.baseY + this.bodyCenterY * 1.75 + 0.22, this.pos.z), { scale: 0.22 });
      }
      if (k >= 0.999 && p.lastK < 0.999) {
        this.squashVel -= 2.8;
        this.audio.play('step');
        if (this.effects && this.effects.dust) this.effects.dust(new THREE.Vector3(this.pos.x, this.baseY, this.pos.z), { count: 3, speed: 0.35, size: 0.3 });
      }
      if (p.lastK >= 0.999 && k < 0.1) this.squashVel += 1.9;
      p.lastK = k;
    } else if (!p.spun) {
      p.spun = true; p.spinT = 0;
      this.hopY = 0;
      if (this.symbols) this.symbols.pop('note', new THREE.Vector3(this.pos.x - 0.2, this.baseY + this.bodyCenterY * 1.7 + 0.24, this.pos.z), { scale: 0.18, rot: -0.2 });
      this.audio.play('happy');
      this.squashVel -= 1.0;
    } else {
      p.spinT += dt;
      const k = clamp(p.spinT / 0.55, 0, 1);
      this.spinY = easeOutCubic(k) * TAU;
      if (k >= 1) {
        this.spinY = 0;
        this.brain.notify('play_done');
        this._setState('idle');
        this.brain.thinkT = Math.max(this.brain.thinkT || 0, 1.2 + Math.random() * 1.6);
      }
    }
  }

  /* v6 stare_user: suddenly locks eyes on you, pops a "!", hops closer and says hello wordlessly */
  _updateStare(dt) {
    const p = this.phase;
    if (!p) { this._setState('idle'); return; }
    const cam = this.camPos || new THREE.Vector3(0, 2.6, 5.2);
    this.lookTarget.copy(cam);
    if (p.stage === 'look') {
      p.t += dt;
      this._stopHop(dt);
      this._faceDir(cam.x - this.pos.x, cam.z - this.pos.z, dt, 6.5);
      if (p.t > 0.42) {
        p.stage = 'approach'; p.t = 0;
        this.greet = { t: 0, dur: 1.25, reason: 'stare' };
        this.squashVel -= 1.3;
        this.audio.play('curious');
        const dx = this.pos.x - cam.x, dz = this.pos.z - cam.z;
        const d = Math.hypot(dx, dz) || 1;
        const stop = 2.9; // stay a comfortable hop away from the lens
        const want = Math.max(0, d - stop);
        p.tx = clamp(this.pos.x + (dx / d) * want, -2.4, 2.4);
        p.tz = clamp(this.pos.z + (dz / d) * want, -2.2, 2.4);
        p.move = want > 0.12;
      }
    } else if (p.stage === 'approach') {
      p.t += dt;
      if (p.move) {
        const rem = this._moveToward(p.tx, p.tz, 1.75 * ((this.trait && this.trait.speed) || 1), dt, false);
        this._faceDir(cam.x - this.pos.x, cam.z - this.pos.z, dt, 8);
        if (rem < 0.1 || p.t > 2.2) { p.stage = 'hello'; p.t = 0; }
      } else { p.stage = 'hello'; p.t = 0; }
    } else if (p.stage === 'hello') {
      p.t += dt;
      this._stopHop(dt);
      this._faceDir(cam.x - this.pos.x, cam.z - this.pos.z, dt, 8);
      if (p.t > 0.55 && !p.hopped) {
        p.hopped = true;
        this.hopY = 0.16; this.squashVel -= 1.6;
        this.audio.play('happy');
        if (this.effects && this.effects.dust) this.effects.dust(new THREE.Vector3(this.pos.x, this.baseY, this.pos.z), { count: 2, speed: 0.3, size: 0.28 });
      }
      if (p.t > 0.55) this.hopY = damp(this.hopY, 0, 10, dt);
      if (p.t > 1.05) {
        this.brain.notify('stared');
        this._setState('idle');
        this.brain.thinkT = Math.max(this.brain.thinkT || 0, 1.4 + Math.random() * 1.8);
      }
    }
  }

  /* v6 sulk: turns its back to you and droops for a couple of seconds (3 pokes / lost a battle) */
  _updateSulk(dt) {
    const p = this.phase || (this.phase = { t: 0, huffed: false });
    p.t += dt;
    this._stopHop(dt);
    const cam = this.camPos || new THREE.Vector3(0, 2.6, 5.2);
    const ax = this.pos.x - cam.x, az = this.pos.z - cam.z;
    this._faceDir(ax, az, dt, 4.5);
    this.lookTarget.set(this.pos.x + ax * 0.01, 0.02, this.pos.z + az * 0.01);
    if (!p.huffed && p.t > 0.5) {
      p.huffed = true;
      this.squashVel -= 1.0;
      if (this.effects && this.effects.dust) this.effects.dust(new THREE.Vector3(this.pos.x, this.baseY, this.pos.z), { count: 2, speed: 0.25, size: 0.3 });
    }
    if (p.t >= this.stateDur) {
      this._setState('idle');
      this.brain.thinkT = Math.max(this.brain.thinkT || 0, 1.5 + Math.random() * 1.5);
    }
  }

  /* v6 startled: quick recoil hop backwards with wide eyes */
  _updateStartled(dt) {
    const p = this.phase || (this.phase = { t: 0, jumped: false });
    p.t += dt;
    const cam = this.camPos || new THREE.Vector3(0, 2.6, 5.2);
    const dx = this.pos.x - cam.x, dz = this.pos.z - cam.z;
    const d = Math.hypot(dx, dz) || 1;
    if (!p.jumped) {
      p.jumped = true;
      this.squashVel -= 3.0;
      this.audio.play('scared');
      this._faceDir(-dx, -dz, dt, 14);
    }
    this.lookTarget.copy(cam);
    if (p.t < 0.30) {
      this.pos.x += (dx / d) * 1.9 * dt;
      this.pos.z += (dz / d) * 1.9 * dt;
      this._stopHop(dt);
      this.hopY = Math.sin(clamp(p.t / 0.30, 0, 1) * Math.PI) * 0.20;
    } else {
      this._faceDir(cam.x - this.pos.x, cam.z - this.pos.z, dt, 6);
      this.hopY = damp(this.hopY, 0, 12, dt);
    }
    if (p.t >= this.stateDur) { this._setState('idle'); this.brain.thinkT = Math.max(this.brain.thinkT || 0, 1.2); }
  }

  _updateFuss(dt) {
    const p = this.phase;
    if (!p.body || !this.getBodies().includes(p.body)) { this._setState('idle'); return; }
    const b = p.body;
    const dx = b.pos.x - this.pos.x, dz = b.pos.z - this.pos.z;
    const dist = Math.hypot(dx, dz);
    const reach = this.colliderR + b.r + 0.12;
    this.lookTarget.set(b.pos.x, b.pos.y, b.pos.z);
    if (p.stage === 'go') {
      const nx = dx / (dist || 1), nz = dz / (dist || 1);
      const tx = b.pos.x - nx * reach, tz = b.pos.z - nz * reach;
      const rem = this._moveToward(tx, tz, 1.6, dt);
      if (rem < 0.08 || dist < reach + 0.05) { p.stage = 'nuzzle'; p.t = 0; this.audio.play('curious'); }
      if (this.stateT > 6) this._setState('idle');
    } else {
      this._stopHop(dt);
      this._faceDir(dx, dz, dt, 8);
      p.t += dt;
      if (Math.random() < dt * 3) this.effects.burst(new THREE.Vector3(b.pos.x, b.pos.y + 0.2, b.pos.z), { count: 2, colors: ['#ffe9b0', this.genome.palette.accent], speed: 0.5, up: 0.9, size: 0.3, life: 0.6, spread: 0.2 });
      if (p.t > 1.6) this._setState('idle');
    }
  }

  _updateNotice(dt) {
    const b = this.currentBody;
    if (!b) { this._afterTask(); return; }
    this._stopHop(dt);
    const dx = b.pos.x - this.pos.x, dz = b.pos.z - this.pos.z;
    this._faceDir(dx, dz, dt, 8);
    this.lookTarget.set(b.pos.x, b.pos.y, b.pos.z);
    if (this.stateT >= this.stateDur) this._setState('approach');
  }

  _updateScared(dt) {
    const b = this.currentBody;
    if (!b) { this._afterTask(); return; }
    const dx = this.pos.x - b.pos.x, dz = this.pos.z - b.pos.z;
    const d = Math.hypot(dx, dz) || 1;
    if (!this.phase.jumped && this.stateT > 0.08) {
      this.phase.jumped = true;
      this.squashVel -= 3.5;
    }
    if (this.stateT < 0.4) {
      this._moveToward(this.pos.x + (dx / d) * 1.6, this.pos.z + (dz / d) * 1.6, 2.6, dt, false);
      this._faceDir(-dx, -dz, dt, 14);
    } else {
      this._stopHop(dt);
      this._faceDir(b.pos.x - this.pos.x, b.pos.z - this.pos.z, dt, 8);
    }
    this.lookTarget.set(b.pos.x, b.pos.y, b.pos.z);
    if (this.stateT >= this.stateDur) this._setState('notice', 0.4);
  }

  _updateApproach(dt) {
    const b = this.currentBody;
    if (!b) { this._afterTask(); return; }
    const dx = b.pos.x - this.pos.x, dz = b.pos.z - this.pos.z;
    const dist = Math.hypot(dx, dz);
    const reach = this.colliderR + b.r + 0.14;
    this.lookTarget.set(b.pos.x, b.pos.y, b.pos.z);
    if (dist > reach) {
      const nx = dx / (dist || 1), nz = dz / (dist || 1);
      const tx = b.pos.x - nx * reach, tz = b.pos.z - nz * reach;
      const rem = this._moveToward(tx, tz, 2.35, dt);
      if (rem < 0.07) this._startInspect(b);
    } else {
      this._startInspect(b);
    }
    if (this.stateT > 6) this._startInspect(b);
  }

  _startInspect(b) {
    this.hopY = 0; this.hopPhase = 0; this.hopIndex = 0;
    this._setState('inspect', b.spec.foodLike ? 2.0 : (2.0 + (b.spec.roundness > 0.6 ? 0.4 : 0)));
    this.phase = {
      t: 0, pokeT: 0.25, pokes: 0, startPos: b.pos.clone(), moved: false,
      type: this._inspectType(b), side: Math.sign(Math.random() - 0.5) || 1, relocated: false,
    };
    this.audio.play('curious');
    this.lookTarget.set(b.pos.x, b.pos.y, b.pos.z);
  }

  _inspectType(b) {
    const s = b.spec;
    if (s.foodLike) return 'taste';
    if ((s.softness ?? 0) >= 0.75 && (s.elasticity ?? 0) < 0.75) return 'nuzzle';
    if ((s.roundness ?? 0) >= 0.6 && (b.rollFactor ?? 0) >= 0.45) return 'roll';
    if ((s.length ?? 0) >= 0.6) return 'long';
    if ((s.spikiness ?? 0) >= 0.42) return 'careful';
    return 'poke';
  }

  _updateInspect(dt) {
    const b = this.currentBody;
    const p = this.phase;
    if (!b || !this.getBodies().includes(b)) { this._afterTask(); return; }
    const dx = b.pos.x - this.pos.x, dz = b.pos.z - this.pos.z;
    const dist = Math.hypot(dx, dz);
    const reach = this.colliderR + b.r + 0.12;
    this.lookTarget.set(b.pos.x, b.pos.y, b.pos.z);
    if (!this.currentBodyStartPos) this.currentBodyStartPos = b.pos.clone();
    if (b.pos.distanceTo(p.startPos) > 0.16) p.moved = true;
    p.pokeT -= dt;

    const face = () => this._faceDir(b.pos.x - this.pos.x, b.pos.z - this.pos.z, dt, 10);

    if (p.type === 'taste') {
      // food-like object: hop over and chomp it a few times (squash + open mouth)
      if (dist > reach) {
        const nx2 = dx / (dist || 1), nz2 = dz / (dist || 1);
        this._moveToward(b.pos.x - nx2 * reach, b.pos.z - nz2 * reach, 2.1, dt);
      } else {
        this._stopHop(dt); face();
        if (p.pokeT <= 0 && p.pokes < 3) {
          p.pokeT = 0.4; p.pokes++;
          this.tasteT = 0.3;
          this.squashVel -= 1.1;
          this.audio.play('pop');
          this.effects.burst(new THREE.Vector3(b.pos.x, b.pos.y + 0.2, b.pos.z), { count: 3, colors: ['#ffd9a0', b.spec.colors?.[0] || '#fff', '#fff'], speed: 0.6, up: 1.0, size: 0.3, life: 0.55, spread: 0.12 });
        }
      }
    } else if (p.type === 'nuzzle') {
      // rub against it, happy squints
      if (dist > reach + 0.02) {
        const nx = dx / dist, nz = dz / dist;
        this._moveToward(b.pos.x - nx * reach, b.pos.z - nz * reach, 1.6, dt);
      } else {
        this._stopHop(dt);
        face();
        if (p.pokeT <= 0) {
          p.pokeT = 0.45;
          this.squashVel -= 0.8;
          this.effects.burst(new THREE.Vector3(b.pos.x, b.pos.y + 0.25, b.pos.z), { count: 2, colors: ['#ffe9b0', b.spec.colors?.[0] || '#fff'], speed: 0.4, up: 0.7, size: 0.28, life: 0.5, spread: 0.15 });
        }
      }
    } else if (p.type === 'roll') {
      const nx = dx / (dist || 1), nz = dz / (dist || 1);
      if (dist > reach) {
        this._moveToward(b.pos.x - nx * reach, b.pos.z - nz * reach, 2.3, dt);
      } else {
        this._stopHop(dt); face();
        if (p.pokeT <= 0) {
          p.pokeT = 0.55;
          this._pokeBody(b, 0.95);
          p.pokes++;
        }
      }
    } else if (p.type === 'long') {
      // poke one end, walk around to the other end, poke again
      const end = new THREE.Vector3(
        b.pos.x + (b.upright ? 1 : p.side) * 0.28, 0, b.pos.z
      );
      const isSecond = p.pokes >= 1;
      const sideSign = isSecond ? -p.side : p.side;
      const tx = b.pos.x + sideSign * (b.r + this.colliderR + 0.1);
      const tz = b.pos.z + sideSign * 0.1;
      const dToSpot = Math.hypot(tx - this.pos.x, tz - this.pos.z);
      if (dToSpot > 0.14) {
        this._moveToward(tx, tz, 1.8, dt);
      } else {
        this._stopHop(dt); face();
        if (p.pokeT <= 0 && p.pokes < 2) {
          p.pokeT = 0.75;
          this._pokeBody(b, 0.9);
          p.pokes++;
        }
      }
    } else {
      // poke / careful
      if (dist > reach) {
        const nx = dx / dist, nz = dz / dist;
        this._moveToward(b.pos.x - nx * reach, b.pos.z - nz * reach, 1.7, dt);
      } else {
        this._stopHop(dt); face();
        if (p.pokeT <= 0 && (p.type !== 'careful' || p.pokes < 1)) {
          p.pokeT = p.type === 'careful' ? 1.0 : 0.65;
          this._pokeBody(b, p.type === 'careful' ? 0.7 : 0.95);
          p.pokes++;
        }
      }
    }

    if (this.stateT >= this.stateDur) {
      // done observing
      b.observed = true;
      this.audio.play('pop');
      this.effects.ring(new THREE.Vector3(b.pos.x, 0.04, b.pos.z), { color: b.spec.colors?.[0] || '#ffe3a6', from: 0.2, to: 0.9, dur: 0.5, opacity: 0.6 });
      this.hooks.onObserved && this.hooks.onObserved(b);
      const s = b.spec;
      const happy = p.moved || p.type === 'nuzzle' || (s.elasticity ?? 0) > 0.45;
      if (happy) this._setState('delight', 0.65);
      else this._setState('grumpy', 0.8);
    }
  }

  _updateIdea(dt) {
    this._stopHop(dt);
    // step back from the pile, look at objects, then a tiny "aha" hop
    const bodies = this.getBodies();
    if (bodies.length) {
      let cx = 0, cz = 0;
      for (const b of bodies) { cx += b.pos.x; cz += b.pos.z; }
      cx /= bodies.length; cz /= bodies.length;
      this.lookTarget.set(cx, 0.4, cz);
      const dx = this.pos.x - cx, dz = this.pos.z - cz;
      const d = Math.hypot(dx, dz) || 1;
      if (this.stateT < 0.45 && d < 1.8) {
        this._moveToward(this.pos.x + (dx / d) * 2.2, this.pos.z + (dz / d) * 2.2, 1.4, dt, false);
      }
    }
    if (this.stateT > 0.55 && this.stateT < 0.85) {
      this.lookTarget.set(this.home.x, 1.0, this.home.z);
    }
    if (!this.phase.burst && this.stateT > 0.6) {
      this.phase.burst = true;
      this.squashVel -= 2.0;
      this.effects.burst(this._center(), { count: 10, colors: ['#fff1c4', this.genome.palette.accent, this.genome.palette.secondary], speed: 1.2, up: 1.5, size: 0.45, life: 0.8, spread: 0.2 });
      this.audio.play('chime');
    }
    if (this.stateT >= this.stateDur) {
      const built = this.hooks.requestStructures && this.hooks.requestStructures();
      if (built) this._setState('buildWatch', 1.65);
      else this._setState('idle');
    }
  }

  _updateBuildWatch(dt) {
    this._stopHop(dt);
    // look at the freshly built structure
    if (this.hooks.getStructureCenter) {
      const c = this.hooks.getStructureCenter();
      if (c) {
        this.lookTarget.copy(c);
        this._faceDir(c.x - this.pos.x, c.z - this.pos.z, dt, 5);
      }
    }
    // tiny proud nods while pieces drop
    if (this.stateT > this.stateDur) {
      this._startPlay();
    }
  }

  _startPlay() {
    const s = this.hooks.getPlayStructure && this.hooks.getPlayStructure();
    if (!s) { this._setState('proud', 0.8); return; }
    this._setState('play');
    this.phase = { s, stage: 'go', t: 0, data: null, hop: null };
    this.audio.play('curious');
  }

  _structurePoint(s, local) {
    // local → world (group has position + rotation.y)
    const v = local.clone();
    v.applyAxisAngle(new THREE.Vector3(0, 1, 0), s.group.rotation.y);
    v.x += s.group.position.x; v.z += s.group.position.z;
    return v;
  }

  _updatePlay(dt) {
    const p = this.phase;
    const s = p.s;
    if (!s) { this._setState('proud', 0.8); return; }
    if (!Number.isFinite(this.pos.x) || !Number.isFinite(this.pos.z) || !Number.isFinite(this.baseY)) {
      this.pos.x = this.home.x; this.pos.z = this.home.z; this.baseY = 0;
      this._setState('proud', 0.8);
      return;
    }
    p.t += dt;
    const kind = s.play.kind;

    if (p.stage === 'go') {
      const target = this._structurePoint(s, s.play.approach);
      this.lookTarget.set(target.x, 0.4, target.z);
      const rem = this._moveToward(target.x, target.z, 2.0, dt);
      if (rem < 0.1 || p.t > 4) { p.stage = 'act'; p.t = 0; p.data = this._initPlayData(s); }
      return;
    }
    if (p.stage === 'act') {
      if (kind === 'rail') this._playRail(dt, p, s);
      else if (kind === 'bumper') this._playBumper(dt, p, s);
      else this._playTower(dt, p, s);
    }
  }

  _initPlayData(s) {
    if (s.play.kind === 'rail') return { u: 0.0, phase: 'climb', t: 0 };
    if (s.play.kind === 'bumper') return { bounces: 0, next: 0, t: 0, start: { x: this.pos.x, z: this.pos.z } };
    return { step: 0, next: 0, t: 0, start: { x: this.pos.x, z: this.pos.z } };
  }

  _playRail(dt, p, s) {
    const d = p.data;
    const L = s.play.L, H = s.play.H;
    const dir = { x: s.ramp.dir.x, z: s.ramp.dir.z };
    const low = s.ramp.low;
    const worldAtU = (u) => ({
      x: low.x + dir.x * u * L,
      z: low.z + dir.z * u * L,
      y: H * clamp(u, 0, 1),
    });
    if (d.phase === 'climb') {
      d.u += dt * 0.72; // ~1.3s to climb
      const w = worldAtU(d.u);
      this.pos.x = w.x; this.pos.z = w.z; this.baseY = w.y;
      this._faceDir(dir.x, dir.z, dt, 14);
      this._advanceHop(dt, 1.5);
      this.lookTarget.set(w.x + dir.x * 0.5, w.y + 0.6, w.z + dir.z * 0.5);
      if (d.u >= 0.94) {
        d.phase = 'top'; d.t = 0; this.baseY = H * 0.94;
        this.hopY = 0; this.hopPhase = 0;
        this.audio.play('proud');
        this.effects.burst(new THREE.Vector3(w.x, w.y + 0.8, w.z), { count: 6, colors: ['#fff1c4', '#fff'], speed: 0.9, up: 1.2, size: 0.4, life: 0.7 });
      }
    } else if (d.phase === 'top') {
      d.t += dt;
      this._stopHop(dt);
      this._faceDir(-dir.x, -dir.z, dt, 12);
      this.lookTarget.copy(this.camPos || new THREE.Vector3(0, 2, 5));
      if (d.t > 0.55) {
        d.phase = 'slide'; d.t = 0; d.u = 0.94;
        this.audio.play('whoosh');
      }
    } else if (d.phase === 'slide') {
      d.t += dt;
      const k = Math.min(1, d.t / 0.85);
      d.u = lerp(0.94, -0.3, k * k * 0.92 + k * 0.08);
      const w = worldAtU(d.u);
      this.pos.x = w.x; this.pos.z = w.z;
      this.baseY = Math.max(0, w.y);
      this._faceDir(dir.x, dir.z, dt, 12);
      this.hopY = 0;
      this.spinY = 0;
      this.squashVel += dt * 0.5; // slight stretch while sliding
      this.lookTarget.set(w.x + dir.x, w.y + 0.4, w.z + dir.z);
      if (k >= 1) {
        this.baseY = 0;
        this.squashVel -= 3.2;
        this.audio.play('happy');
        this.effects.burst(new THREE.Vector3(this.pos.x, 0.4, this.pos.z), { count: 12, colors: ['#fff1c4', this.genome.palette.accent, this.genome.palette.secondary], speed: 1.6, up: 1.8, size: 0.5, life: 0.9 });
        this.effects.ring(new THREE.Vector3(this.pos.x, 0.04, this.pos.z), { color: '#ffe9b0', from: 0.2, to: 1.6, dur: 0.6 });
        this._setState('proud', 0.95);
      }
    }
  }

  _playBumper(dt, p, s) {
    const d = p.data;
    const padWorld = this._structurePoint(s, s.play.pad);
    d.t += dt;
    const hopDur = 0.5;
    if (d.bounces === 0 && d.next === 0) {
      // first jump from wherever we stand onto the pad
      d.from = { x: this.pos.x, z: this.pos.z };
      d.next = hopDur;
    }
    const heights = [1.15, 0.85, 0.5, 0.0];
    const totalHops = 3; // bounces on the pad
    const k = clamp(d.t / hopDur, 0, 1);
    if (d.bounces < totalHops + 1) {
      const from = d.bounces === 0 ? d.from : padWorld;
      const to = d.bounces < totalHops ? padWorld : { x: padWorld.x - 1.05, z: padWorld.z + 0.65 };
      const height = d.bounces === 0 ? 0.55 : heights[Math.min(d.bounces, heights.length - 1)];
      this.pos.x = lerp(from.x, to.x, k);
      this.pos.z = lerp(from.z, to.z, k);
      const baseY = d.bounces === 0 ? 0 : (d.bounces < totalHops ? 0.62 : lerp(0.62, 0, k));
      this.baseY = baseY;
      this.hopY = Math.sin(k * Math.PI) * height;
      this.spinY = 0;
      this._faceDir(to.x - from.x, to.z - from.z, dt, 12);
      this.lookTarget.copy(padWorld).add(new THREE.Vector3(0, 0.5, 0));
      if (k >= 1) {
        d.bounces++;
        d.t = 0;
        if (d.bounces <= totalHops) {
          s.hit && s.hit();
          this.squashVel -= 3.4;
          this.audio.play('boing', { pitch: 1 + d.bounces * 0.18 });
          this.effects.burst(new THREE.Vector3(this.pos.x, this.baseY + 0.3, this.pos.z), { count: 5, colors: ['#fff1c4', this.genome.palette.accent], speed: 1.0, up: 1.4, size: 0.4, life: 0.6 });
        } else {
          this.baseY = 0;
          this.squashVel -= 2.6;
          this.audio.play('happy');
          this.effects.ring(new THREE.Vector3(this.pos.x, 0.04, this.pos.z), { color: '#ffe9b0', from: 0.2, to: 1.4, dur: 0.5 });
          this._setState('proud', 0.95);
        }
      }
    }
  }

  _playTower(dt, p, s) {
    const d = p.data;
    const steps = s.play.steps;
    d.t += dt;
    const hopDur = 0.42;
    if (d.step < steps.length) {
      if (d.next === 0) {
        d.from = new THREE.Vector3(this.pos.x, this.baseY, this.pos.z);
        d.to = this._structurePoint(s, steps[d.step]);
        d.next = hopDur;
      }
      const k = clamp(d.t / hopDur, 0, 1);
      this.pos.x = lerp(d.from.x, d.to.x, easeInOutQuad(k));
      this.pos.z = lerp(d.from.z, d.to.z, easeInOutQuad(k));
      this.baseY = lerp(d.from.y, d.to.y, easeInOutQuad(k));
      this.hopY = Math.sin(k * Math.PI) * 0.26;
      this._faceDir(d.to.x - d.from.x, d.to.z - d.from.z, dt, 14);
      this.lookTarget.set(d.to.x, d.to.y + 0.6, d.to.z);
      if (k >= 1) {
        d.step++; d.t = 0; d.next = 0;
        this.squashVel -= 2.2;
        this.audio.play('step');
      }
    } else if (d.step === steps.length) {
      // pause on top, proud
      d.step++;
      d.t = 0;
      this.hopY = 0;
      this.audio.play('proud');
      this.effects.burst(this._center(), { count: 8, colors: ['#fff1c4', '#fff'], speed: 1.0, up: 1.4, size: 0.45, life: 0.8 });
    } else if (d.step === steps.length + 1) {
      if (d.t > 0.55) {
        d.step++; d.t = 0;
        d.from = new THREE.Vector3(this.pos.x, this.baseY, this.pos.z);
        d.to = this._structurePoint(s, s.play.jumpOff);
        d.to.y = 0;
      }
      this._stopHop(dt);
      this.lookTarget.copy(this.camPos || new THREE.Vector3(0, 2, 5));
    } else {
      const k = clamp(d.t / 0.75, 0, 1);
      this.pos.x = lerp(d.from.x, d.to.x, k);
      this.pos.z = lerp(d.from.z, d.to.z, k);
      this.baseY = lerp(d.from.y, d.to.y, k * k);
      this.hopY = Math.sin(k * Math.PI) * 0.75;
      this.spinY = k * TAU;
      this.lookTarget.set(this.pos.x, this.baseY + this.hopY + 0.4, this.pos.z + 0.5);
      if (k >= 1) {
        this.spinY = 0; this.baseY = 0;
        this.squashVel -= 3.8;
        this.audio.play('happy');
        this.effects.burst(new THREE.Vector3(this.pos.x, 0.4, this.pos.z), { count: 14, colors: ['#fff1c4', this.genome.palette.accent, this.genome.palette.secondary], speed: 1.7, up: 2.0, size: 0.5, life: 0.9 });
        this.effects.ring(new THREE.Vector3(this.pos.x, 0.04, this.pos.z), { color: '#ffe9b0', from: 0.25, to: 1.8, dur: 0.6 });
        this._setState('proud', 0.95);
      }
    }
  }

  _updateEvolveReady(dt) {
    this._stopHop(dt);
    if (this.queue.length) { this.notifyReady(false); this._startNextTask(); return; }
    this.ringTimer += dt;
    this.shiverTimer += dt;
    const cam = this.camPos || new THREE.Vector3(0, 2, 5);
    this.lookTarget.copy(cam);
    if (this.ringTimer > 2.4) {
      this.ringTimer = 0;
      this.effects.ring(this._ground(), { color: this.genome.palette.accent, from: 0.45, to: 1.5, dur: 0.9, opacity: 0.5 });
      this.squashVel -= 0.9;
    }
  }

  _updateEvolveCharge(dt) {
    const p = this.phase;
    this._stopHop(dt);
    const k = clamp(this.stateT / this.stateDur, 0, 1);
    this.lift = easeInOutQuad(k) * 0.5;
    this.spinY = k * TAU * 1.5;
    if (!p.burst && k > 0.62) {
      p.burst = true;
      this.effects.ring(this._ground(), { color: '#fff2c8', from: 0.5, to: 2.2, dur: 1.1, opacity: 0.85 });
      this.effects.burst(this._center(), { count: 16, colors: [this.genome.palette.accent, '#fff3cf', '#fff'], speed: 1.2, up: 1.6, size: 0.45, life: 0.9, spread: 0.45, gravity: -0.5 });
    }
    if (this.stateT >= this.stateDur) {
      const next = this.pendingGenome;
      this.pendingGenome = null;
      this.lift = 0;
      this.spinY = 0;
      this.applyGenome(next, { fade: true });
      this._setState('evolved', 1.45);
      this.hooks.onEvolved && this.hooks.onEvolved(next);
    }
  }

  _updateLonely(dt) {
    this._stopHop(dt);
    this.lookTarget.set(this.pos.x + 0.6, 0.0, this.pos.z + 1.2);
    if (this.getBodies().length || this.queue.length) { this._setState('idle'); return; }
    if (this.stateT > 7) this._setState('sleep');
  }

  /* v5 screen-press begging: scurry close to the camera, press the face on the glass, wiggle.
     Stays until stopped (tap / fed / camera closed) — then a happy hop back home. */
  _updateBeg(dt) {
    const p = this.phase || {};
    const cam = this.camPos || new THREE.Vector3(0, 2.6, 5.2);
    if (p.stage === 'go') {
      // scurry to a spot just in front of the camera, slightly below its look axis
      const dir = new THREE.Vector3(cam.x - this.pos.x, 0, cam.z - this.pos.z);
      const dist = dir.length() || 1;
      const stopDist = Math.max(1.15, dist - 3.1); // fill much of the screen but stay behind the near plane
      const tx = cam.x - (dir.x / dist) * stopDist;
      const tz = cam.z - (dir.z / dist) * stopDist;
      const rem = this._moveToward(tx, tz, 2.6, dt);
      this.lookTarget.set(cam.x, cam.y * 0.5, cam.z);
      if (rem < 0.12 || this.stateT > 3.4) {
        p.stage = 'press';
        this._stopHop(dt);
      }
    } else {
      this._stopHop(dt);
      this._faceDir(cam.x - this.pos.x, cam.z - this.pos.z, dt, 8);
      this.lookTarget.copy(cam);
      if (!p.pressed) {
        p.pressed = true;
        this.squashVel -= 1.8; // first soft glass-press squish
        this.audio.play('pop');
      }
      // gentle repeated press + tiny wiggle hops while begging
      const press = Math.sin(this.stateT * 3.1);
      if (press > 0.985) this.squashVel -= 0.9;
    }
    // hop back home when done
    if (this._moveHome) {
      const rem = this._moveToward(this.home.x, this.home.z, 1.9, dt);
      if (rem < 0.1) { this._moveHome = false; this._setState('idle'); }
    }
  }

  _updateSleep(dt) {
    this._stopHop(dt);
    // stay asleep even with objects lying around — only a newly dropped object wakes the pet
    if (this.queue.length) this._setState('wake', 0.7);
  }

  /* ------------------------------------------------ visual pose / eyes ------------------------------------------------ */
  _updateVisuals(dt) {
    // v4: smooth tint bloom after evolution (cream → absorbed dominant colour gradient)
    if (this.tintFade < 1) {
      this.tintFade = Math.min(1, this.tintFade + dt / 0.95);
      this._applyTintFade(easeInOutQuad(this.tintFade));
    }
    // squash & stretch spring
    this.squashVel += (-K_SQUASH * this.squash - C_SQUASH * this.squashVel) * dt;
    this.squash += this.squashVel * dt;
    this.squash = clamp(this.squash, -0.42, 0.45);

    const st = this.state;
    const t = this.stateT;
    const cam = this.camPos || new THREE.Vector3(0, 2.6, 5.2);

    // defaults
    let tiltX = 0, tiltZ = 0, eyeOpen = 1, eyeWide = 1, smile = 1, armRaise = 0, tremble = 0, scaleY = 0, blush = 0.38;
    let lieTarget = 0;
    let voiceHop = 0, voiceYaw = 0, bodyRoll = 0, sxzMult = 1, syMult = 1, mouthOpen = 0;
    let emissiveVoice = null, emissiveVoiceInt = 0;

    // v6 curious head-tilt (갸웃) at random intervals while resting / walking
    if (this._tiltHold > 0) this._tiltHold -= dt;
    else {
      this._tiltT -= dt;
      if (this._tiltT <= 0 && ['idle', 'wander', 'curio'].includes(this.state)) {
        this._tiltT = 2.2 + Math.random() * 3.4;
        this._tiltHold = 0.75;
        this._tiltDir = Math.random() < 0.5 ? -1 : 1;
      }
    }

    switch (st) {
      case 'idle': {
        tiltZ = Math.sin(this.t * 1.3) * 0.03;
        if (this._tiltHold > 0) tiltZ += this._tiltDir * 0.20 * Math.min(1, this._tiltHold / 0.22);
        if (this.idleT > 16) { eyeOpen = 0.75; }
        break;
      }
      /* ---- v6 autonomous behaviours ---- */
      case 'curio': {
        const p = this.phase;
        if (p && p.stage === 'peek') {
          tiltX = 0.14;
          tiltZ = Math.sin(this.t * 2.6) * 0.09 + 0.13 * Math.sin(this.t * 1.1);
          eyeWide = 1.1;
          if (p.poked && p.t > 1.0 && p.t < 1.22) tiltX = 0.28;
        } else { tiltX = 0.08; }
        break;
      }
      case 'cradle': {
        const p = this.phase || {};
        if (p.stage === 'rest') {
          tiltX = 0.15; eyeOpen = 0; tiltZ = Math.sin(this.t * 0.8) * 0.05; blush = 0.55;
        } else { tiltX = 0.06; }
        break;
      }
      case 'playhop': {
        const p = this.phase;
        eyeOpen = 0.42; blush = 0.78;
        if (p && p.spun) tiltZ = Math.sin(this.t * 18) * 0.05;
        break;
      }
      case 'stare': {
        const p = this.phase;
        eyeWide = 1.16;
        if (p && p.stage === 'hello') { eyeOpen = 0.5; blush = 0.72; tiltZ = Math.sin(this.t * 12) * 0.08; }
        break;
      }
      case 'sulk': {
        tiltX = 0.26; eyeOpen = 0.42; blush = 0.2; scaleY = -0.045; tremble = 0.16;
        break;
      }
      case 'startled': {
        eyeWide = 1.28; eyeOpen = 1.05; blush = 0.15; tremble = 0.65; tiltX = -0.06;
        break;
      }
      case 'notice':
        tiltZ = Math.sin(t * 9) * 0.11;
        eyeWide = 1.12;
        break;
      case 'scared':
        tremble = 1;
        eyeWide = 1.3;
        eyeOpen = 1.1;
        smile = -1;
        tiltX = t < 0.42 ? 0.22 : 0.08;
        break;
      case 'approach':
        tiltX = 0.1;
        eyeWide = 1.08;
        break;
      case 'inspect': {
        const p = this.phase;
        tiltX = 0.12;
        eyeWide = 1.05;
        if (p) {
          if (p.type === 'nuzzle') {
            tiltZ = Math.sin(this.t * 10) * 0.13;
            eyeOpen = 0.32; smile = 1.3; blush = 0.7;
          } else if (p.type === 'careful') {
            eyeWide = 1.18; tiltX = 0.16;
          } else {
            tiltZ = Math.sin(this.t * 5) * 0.08;
          }
          // lunge lunge right after a poke
          if (p.pokes > 0 && p.pokeT > 0.42 && p.pokeT < 0.55) tiltX = 0.3;
        }
        break;
      }
      case 'delight':
        eyeOpen = 0.3; smile = 1.35; blush = 0.75; armRaise = 1; tiltZ = Math.sin(t * 20) * 0.05;
        break;
      case 'grumpy':
        tremble = 0.7;
        tiltZ = Math.sin(t * 26) * 0.16 * Math.max(0, 1 - t / this.stateDur);
        eyeOpen = 0.55; smile = -1; blush = 0.15;
        break;
      case 'idea':
        tiltZ = Math.sin(t * 6.5) * 0.17;
        eyeWide = 1.15; t < 0.7 ? (eyeWide = 1.05) : null;
        break;
      case 'buildWatch': {
        tiltX = 0.01;
        if (Math.sin(t * 4.6) > 0.6) { eyeOpen = 0.35; smile = 1.2; }
        armRaise = Math.max(0, Math.sin(Math.min(1, t / 1.4) * Math.PI)) * 0.8;
        break;
      }
      case 'play': {
        const p = this.phase;
        eyeWide = 1.1;
        smile = 1.25;
        if (p && p.s && p.s.play.kind === 'rail' && p.data && p.data.phase === 'slide') {
          scaleY = 0.05; eyeOpen = 0.4;
        }
        if (p && p.s && p.s.play.kind === 'bumper') { eyeOpen = 0.45; armRaise = 1; }
        if (p && p.s && p.s.play.kind === 'tower') {
          armRaise = 0.5;
          if (p.data && p.data.step > p.s.play.steps.length) { eyeOpen = 0.4; }
        }
        break;
      }
      case 'proud':
        scaleY = 0.03;
        tiltX = -0.1;
        eyeOpen = 0.42; smile = 1.3; blush = 0.6;
        armRaise = 0.85;
        break;
      case 'evolveReady': {
        const pulse = 0.5 + 0.5 * Math.sin(this.t * 3.0);
        tremble = 0.35 + 0.35 * Math.sin(this.t * 5.1);
        scaleY = Math.sin(this.t * 2.6) * 0.025;
        tiltZ = Math.sin(this.t * 1.4) * 0.04;
        eyeWide = 1.08;
        blush = 0.55;
        // shiver burst every ~2.4s
        const ph = this.shiverTimer % 2.4;
        if (ph < 0.28) tremble = 1;
        break;
      }
      case 'confused':
        tiltZ = Math.sin(Math.min(1, t / 0.25) * Math.PI * 0.5) * 0.32 * (t < 0.6 ? 1 : 1 - (t - 0.6) / 0.25);
        eyeWide = 0.95; eyeOpen = 0.9; smile = 0;
        break;
      case 'evolveCharge': {
        const k = clamp(t / this.stateDur, 0, 1);
        tremble = 0.6 + k * 2.2;
        eyeOpen = clamp(1.2 - k * 0.8, 0.15, 1);
        tiltX = -0.08 * k;
        break;
      }
      case 'evolved':
        scaleY = 0.03;
        eyeOpen = 0.35; smile = 1.4; blush = 0.8; armRaise = 1;
        break;
      case 'lonely':
        tiltX = 0.18;
        tiltZ = Math.sin(this.t * 0.9) * 0.06;
        eyeOpen = 0.6; smile = -0.4; blush = 0.15;
        scaleY = -0.03;
        break;
      case 'beg': {
        // v5 screen-press begging: face pressed softly on the glass — flattened front, wider cheeks,
        // curious wide dot eyes, a tiny eager hop/wiggle. Still ONLY matte-black dots (no sparkles).
        const pressT = this.phase && this.phase.stage === 'press' ? this.stateT : 0;
        const pressK = this.phase && this.phase.stage === 'press' ? (0.5 + 0.5 * Math.sin(this.stateT * 3.1)) : 0;
        syMult = 1 - 0.10 * pressK;          // slightly squashed against the glass
        sxzMult = 1 + 0.075 * pressK;        // cheeks spread a touch wider
        eyeWide = 1.22 + 0.06 * pressK;
        eyeOpen = 1.05;
        smile = 0.8;
        blush = 0.55;
        tremble = 0.16 + 0.10 * Math.sin(this.stateT * 5.3);
        voiceHop = Math.abs(Math.sin(this.stateT * 2.5)) * 0.05; // tiny eager hops
        tiltX = 0.10;
        break;
      }
      case 'sleep':
        lieTarget = 1;
        eyeOpen = 0;
        smile = 0.2;
        tremble = 0;
        break;
      case 'wake':
        lieTarget = 0;
        scaleY = Math.sin((t / this.stateDur) * Math.PI) * 0.04;
        eyeOpen = 0.6 + 0.4 * (t / this.stateDur);
        break;
      default: break;
    }

    // voice gesture & listening pose overlays (body-only reactions)
    const vL = this.voice;
    if (vL) {
      if (st === 'sleep' && vL.kind !== 'sleep') lieTarget = 0;
      const vt = vL.t;
      const end = vL.dur - 0.3;
      const env = vt < end ? 1 : clamp(1 - (vt - end) / 0.3, 0, 1);
      switch (vL.kind) {
        case 'yes':
          tiltX = 0.34 * Math.abs(Math.sin(vt * Math.PI * 3.1)) * (vt < 1.25 ? 1 : env);
          eyeOpen = 0.45; eyeWide = 1.16; smile = 1.35; blush = 0.75; armRaise = 0.85;
          voiceHop = Math.max(0, Math.sin(clamp(vt / 0.55, 0, 1) * Math.PI)) * 0.24
            + Math.max(0, Math.sin(clamp((vt - 0.55) / 0.55, 0, 1) * Math.PI)) * 0.2;
          break;
        case 'no':
          voiceYaw = 0.55 * Math.sin(vt * Math.PI * 4.2) * env;
          tiltX = -0.08; tiltZ = 0.06; eyeOpen = 0.85; eyeWide = 1.12; smile = -1.2; blush = 0.15;
          tremble = 0.8 * env; armRaise = 0.3;
          emissiveVoice = '#ff5a3c'; emissiveVoiceInt = 0.1 * env;
          break;
        case 'unsure':
          tiltZ = 0.34 * easeOutCubic(clamp(vt / 0.25, 0, 1)) * env;
          voiceYaw = 0.08 * Math.sin(vt * 2.4) * env;
          eyeWide = 1.15; eyeOpen = 1.0; smile = 0.15; blush = 0.3;
          if (vt > 0.78 && vt < 0.92) eyeOpen = 0.08;
          break;
        case 'praise':
          bodyRoll = 0.15 * Math.sin(vt * Math.PI * 4.6) * env;
          voiceHop = Math.abs(Math.sin(vt * Math.PI * 3.2)) * 0.19 * (vt < 1.5 ? 1 : env);
          eyeOpen = 0.28; eyeWide = 1.1; smile = 1.45; blush = 1.0; armRaise = 0.8;
          break;
        case 'sulk':
          tiltX = 0.42 * easeOutCubic(clamp(vt / 0.3, 0, 1)) * env;
          scaleY = -0.07 * env;
          eyeOpen = 0.32; eyeWide = 0.95; smile = -1.25; blush = 0.2; tremble = 0.22;
          break;
        case 'anger':
          sxzMult = 1 + 0.07 * env; syMult = 1 - 0.09 * env;
          tremble = 1.5 * env; tiltX = -0.04; eyeOpen = 0.62; eyeWide = 1.18; smile = -1.35; blush = 0.35;
          voiceHop = Math.abs(Math.sin(vt * Math.PI * 5.5)) * 0.055 * env;
          emissiveVoice = '#ff5236'; emissiveVoiceInt = 0.15 * env;
          break;
        case 'greet':
          tiltX = 0.22 * Math.abs(Math.sin(vt * Math.PI * 2.2)) * env;
          voiceHop = Math.abs(Math.sin(vt * Math.PI * 2.5)) * 0.2 * (vt < 1.0 ? 1 : env);
          bodyRoll = 0.07 * Math.sin(vt * Math.PI * 4) * env;
          eyeOpen = 0.55; eyeWide = 1.1; smile = 1.35; blush = 0.65; armRaise = 0.95;
          break;
        case 'stretch': {
          const stK = Math.sin(clamp(vt / 0.95, 0, 1) * Math.PI);
          scaleY = 0.2 * stK; voiceHop = 0.04 * stK;
          eyeOpen = 0.08 + 0.92 * clamp((vt - 0.65) / 0.5, 0, 1);
          eyeWide = 1.05; smile = 0.7; armRaise = 1.0; mouthOpen = 0.7 * stK;
          break;
        }
        case 'sleep':
          tiltX = 0.14; eyeOpen = 0.05; smile = 0.35; scaleY = -0.05; blush = 0.25;
          break;
        case 'play':
          voiceHop = Math.abs(Math.sin(vt * Math.PI * 3.0)) * 0.22 * env;
          bodyRoll = 0.08 * Math.sin(vt * Math.PI * 6) * env;
          eyeOpen = 0.42; eyeWide = 1.14; smile = 1.4; blush = 0.75; armRaise = 0.9;
          break;
        case 'fight': {
          const k = easeOutCubic(clamp(vt / 0.25, 0, 1)) * env;
          tiltX = 0.24 * k; scaleY = -0.08 * k; tremble = 0.5 * env;
          eyeOpen = 0.72; eyeWide = 1.15; smile = -0.5; armRaise = 1.0;
          voiceHop = Math.abs(Math.sin(vt * Math.PI * 7)) * 0.055 * k;
          emissiveVoice = '#ff7a4a'; emissiveVoiceInt = 0.08 * k;
          break;
        }
        case 'touch':
          voiceHop = Math.abs(Math.sin(vt * Math.PI * 4)) * 0.16;
          bodyRoll = 0.1 * Math.sin(vt * Math.PI * 6) * env;
          eyeOpen = 0.35; smile = 1.4; blush = 0.9;
          break;
        case 'listen':
        default:
          tiltZ = 0.22 * easeOutCubic(clamp(vt / 0.25, 0, 1)) * env;
          eyeWide = 1.13; eyeOpen = 1.0; smile = 0.55;
          if (vt > 0.8 && vt < 0.95) eyeOpen = 0.08;
          break;
      }
    } else if (this.listening) {
      tiltZ += 0.16 + Math.sin(this.t * 2.2) * 0.04;
      eyeWide = 1.12; eyeOpen = 1.0; smile = 0.6;
    } else if (st === 'inspect' && this.phase && this.phase.type === 'taste') {
      mouthOpen = clamp(this.tasteT / 0.22, 0, 1);
      eyeOpen = 0.45; smile = 1.3; blush = 0.7;
    }

    // v4.1 greeting / onboarding hello without arms: subtle whole-body wobble + tiny hop + lean toward the user
    if (this.greet) {
      const g = this.greet, gt = g.t;
      const up = smoothstep(0, 0.24, gt) * (1 - smoothstep(g.dur - 0.38, g.dur - 0.06, gt));
      bodyRoll += Math.sin(gt * 12.5) * 0.15 * up;
      tiltZ += Math.sin(gt * 12.5 + 0.9) * 0.085 * up;
      tiltX += 0.10 * up;
      voiceHop += Math.abs(Math.sin(gt * Math.PI * 3.4)) * 0.07 * up;
      scaleY += 0.028 * Math.sin(gt * 25) * up;
    }

    // blinking (v6: sometimes a double blink)
    this.blinkTimer -= dt;
    if (this.blinkTimer <= 0) {
      this.blinkTimer = 2.2 + Math.random() * 3.6;
      this._blinkT = 0.14;
      if (Math.random() < 0.32) this._doubleBlinkT = 0.26;
    }
    if (this._doubleBlinkT > 0) {
      this._doubleBlinkT -= dt;
      if (this._doubleBlinkT <= 0) this._blinkT = 0.12;
    }
    const dozingNow = st === 'sleep' || (st === 'cradle' && this.phase && this.phase.stage === 'rest');
    if (this._blinkT > 0) {
      this._blinkT -= dt;
      if (st !== 'sleep' && !dozingNow) eyeOpen *= 0.08;
    }

    this.eyeOpen = damp(this.eyeOpen, eyeOpen, 16, dt);
    this.eyeWide = damp(this.eyeWide, eyeWide, 12, dt);
    this.mouthSmile = damp(this.mouthSmile, smile, 12, dt);
    this.armRaise = damp(this.armRaise, armRaise, 10, dt);
    this.lie = damp(this.lie, lieTarget, 5.5, dt);
    this.tiltX = damp(this.tiltX, tiltX, 10, dt);
    this.tiltZ = damp(this.tiltZ, tiltZ, 12, dt);
    this.blushV = damp(this.blushV ?? blush, blush, 8, dt);

    // breathing (slow & deep while dozing in the cradle or asleep)
    const dozing = dozingNow;
    const breath = dozing ? Math.sin(this.t * 1.3) * 0.032 : Math.sin(this.t * 2.4) * 0.017;
    const baseSy = clamp(1 + this.squash + breath + scaleY, 0.45, 1.75);
    const sy = baseSy * syMult;
    const sxz = (1 / Math.sqrt(baseSy)) * sxzMult;
    this.squashG.scale.set(sxz, sy, sxz);
    this.squashG.rotation.z = bodyRoll;

    // root transform
    const jx = tremble ? (Math.random() - 0.5) * 0.035 * tremble : 0;
    const jz = tremble ? (Math.random() - 0.5) * 0.035 * tremble : 0;
    const jr = tremble ? (Math.random() - 0.5) * 0.06 * tremble : 0;
    this.root.position.set(this.pos.x + jx, this.baseY + this.hopY + this.lift + voiceHop, this.pos.z + jz);
    this.root.rotation.y = this.yaw;

    this.squashG.position.y = -this.lie * (this.bodyCenterY - this.colliderR * 0.82);
    this.pivotG.rotation.set(this.tiltX + this.lie * -1.32 + jr + (this.gazeLean || 0) * 0.0, this.spinY + voiceYaw, this.tiltZ + jr * 0.6 + (this.gazeLean || 0));

    // creature details
    const c = this.creature;
    if (c) {
      /* ---- v3 2D face decal: pupils follow the gaze target, expression by state/voice ---- */
      this.root.updateMatrixWorld(true);
      const localTarget = this.root.worldToLocal(this.lookTarget.clone());
      localTarget.y -= this.bodyCenterY;
      localTarget.normalize();
      const lookX = clamp(localTarget.x * 2.0, -1, 1);
      const lookY = clamp(localTarget.y * 2.0, -1, 1);
      this._lookXY = { x: lookX, y: lookY, busy: this._gazeBusyNow };

      /* ---- v4.1 deadpan face: two matte-black dots in every calm state; ONLY anger / fight flips to the
         detailed high-intensity face. (Battle & KO are driven by battle.js.) ---- */
      let expr = 'deadpan';
      if (vL && (vL.kind === 'anger' || vL.kind === 'fight')) expr = 'angry';
      if (c.face) {
        // v5: while actively gazing, the dots lead the body turn — bigger horizontal pupil travel
        const boost = this.gazeActive && !this._gazeBusyNow ? 0.75 : 0.42;
        c.face.render({
          expr,
          lookX, lookY,
          lookGain: boost,
          eyeOpen: (st === 'sleep' || dozingNow) ? 0 : clamp(this.eyeOpen, 0, 1.3),
          eyeWide: this.eyeWide,
          smile: this.mouthSmile,
          mouthOpen: mouthOpen,
          blush: this.blushV * (this.genome.stage > 0 ? 1 : 0.85),
          tremble: expr === 'angry' ? 1 : clamp(tremble, 0, 2),
          intensity: expr === 'angry' ? 1 : 0.5,
          t: this.t,
        });
      }

      // antennae spring sway
      if (c.antennae && c.antennae.length) {
        c.antennae.forEach((ant, i) => {
          const sway = Math.sin(this.t * 3.2 + i * 1.4) * 0.1 + this.squashVel * 0.02;
          ant.rotation.z = ant.userData.baseZ + sway * (i === 0 ? -1 : 1);
          ant.rotation.x = ant.userData.baseX + Math.cos(this.t * 2.4 + i) * 0.06 - this.tiltX * 0.5;
        });
      }
      // wings flutter
      if (c.wings && c.wings.length) {
        const fl = (st === 'delight' || st === 'evolved' || st === 'proud' || this.hopY > 0.02) ? Math.sin(this.t * 26) * 0.7 + 0.5 : Math.sin(this.t * 2) * 0.08;
        c.wings.forEach((w) => {
          w.rotation.z = -(fl) * 0.9 * w.userData.side;
          w.rotation.y = 0.2 * w.userData.side;
        });
      }
      // tail wag
      if (c.tail) {
        c.tail.rotation.y = Math.sin(this.t * (st === 'delight' ? 14 : 3.4)) * 0.32;
        c.tail.rotation.x = Math.sin(this.t * 2.1) * 0.06;
      }
      // arms are gone in v4.1 — the greeting / onboarding hello is a whole-body wobble (see _updateVisuals)
      // glowing/seeping visuals
      if (st === 'evolveReady' || st === 'evolveCharge') {
        const nextAcc = (this.pendingGenome || this.genome).palette.accent;
        const pulse = 0.5 + 0.5 * Math.sin(this.t * 3.6);
        if (st === 'evolveReady') {
          c.bodyMat.emissive.set(this.genome.palette.accent);
          c.bodyMat.emissiveIntensity = 0.07 + pulse * 0.13;
          this.soakMat.color.set(this.genome.palette.accent);
          this.soakMat.opacity = 0.05 + pulse * 0.16;
        } else {
          const k = clamp(t / this.stateDur, 0, 1);
          c.bodyMat.emissive.set('#ffe6ad');
          c.bodyMat.emissiveIntensity = 0.1 + k * 0.85;
          this.soakMat.color.set('#fff1c4');
          this.soakMat.opacity = k * 0.5;
        }
      } else {
        c.bodyMat.emissiveIntensity = damp(c.bodyMat.emissiveIntensity, 0, 8, dt);
        this.soakMat.opacity = damp(this.soakMat.opacity, 0, 8, dt);
      }
      if (emissiveVoice) {
        c.bodyMat.emissive.set(emissiveVoice);
        c.bodyMat.emissiveIntensity = Math.max(c.bodyMat.emissiveIntensity, emissiveVoiceInt);
      }
    }

    // greeting "!" mark: pops above the head with a spring, bobs, fades at the end
    if (this.bang) {
      const g = this.greet;
      if (g) {
        const pop = easeOutBack(clamp(g.t / 0.26, 0, 1));
        const fade = 1 - smoothstep(g.dur - 0.32, g.dur - 0.02, g.t);
        const bob = Math.sin(g.t * 7.5) * 0.022;
        const rise = (1 - easeOutCubic(clamp(g.t / 0.22, 0, 1))) * -0.1;
        this.bang.visible = true;
        this.bangMat.opacity = clamp(fade, 0, 1);
        const sc = 0.44 * (0.3 + 0.7 * pop) * (0.94 + 0.06 * Math.sin(g.t * 15));
        this.bang.scale.set(sc, sc, 1);
        this.bang.position.set(
          this.pos.x,
          this.baseY + this.hopY + this.lift + this.bodyCenterY * 2 + 0.36 + bob + rise,
          this.pos.z,
        );
        this.bangMat.rotation = Math.sin(g.t * 9.5) * 0.07;
      } else if (this.bang.visible) {
        this.bang.visible = false;
      }
    }
  }
}

function disposeGroup(group) {
  const geos = new Set();
  const mats = new Set();
  group.traverse((o) => {
    if (o.isMesh) {
      if (o.geometry) geos.add(o.geometry);
      (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => {
        if (!m) return;
        mats.add(m);
      });
    }
  });
  geos.forEach((g) => g.dispose());
  mats.forEach((m) => m.dispose());
}

