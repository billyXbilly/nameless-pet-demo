import { clamp } from './utils.js';
import { traitForGenome } from './traits.js';

/* ================================================================== v6 autonomous behaviour brain
   The pet is no longer a breathing statue: between the scripted moments (a newly dropped object,
   evolving, voice, begging) it decides what to do next from four inner drives and its own nature:

     mood      −1 … +1   recent praise / play / battle win or loss, decays toward calm
     energy     0 … 1    drained by wandering/playing, restored by dozing in the U cradle
     curiosity  0 … 1    jumps to 1 when a new object lands, decays over time
     boredom    0 … 1    grows while nothing happens, reset by events

   choose() weights six autonomous actions against those drives × the individual's trait:
     rest_cradle · wander · curious_inspect · play_hop · stare_user · (sulk / startled are event-driven)
   The Pet (pet.js) turns the chosen action into motion; the brain only decides and remembers. */

export const ACTIONS = ['rest_cradle', 'wander', 'curious_inspect', 'play_hop', 'stare_user'];

export class Brain {
  constructor() {
    this.trait = null;
    this.mood = 0.15;
    this.energy = 0.82;
    this.curiosity = 0.55;
    this.boredom = 0.12;
    this.thinkT = 0.9;
    this.lastAction = null;
    this.lastActionAt = 0;
    this.actionCounts = { rest_cradle: 0, wander: 0, curious_inspect: 0, play_hop: 0, stare_user: 0, sulk: 0, startled: 0 };
    this.pokeTimes = [];
    this.log = [];
    this.t = 0;
  }

  setGenome(genome) {
    this.trait = traitForGenome(genome);
    return this.trait;
  }

  _log(entry) {
    entry.at = +this.t.toFixed(1);
    this.log.push(entry);
    if (this.log.length > 24) this.log.shift();
  }

  /* ---------------------------------------------------------------- events */
  /** returns a suggested immediate reaction: 'sulk' | 'startled' | 'happy' | null */
  notify(kind, extra = {}) {
    switch (kind) {
      case 'poke': {
        this.pokeTimes.push(this.t);
        this.pokeTimes = this.pokeTimes.filter((x) => this.t - x < 4.5);
        if (this.pokeTimes.length >= 3) {
          this.pokeTimes.length = 0;
          this.mood = clamp(this.mood - 0.55, -1, 1);
          this._log({ event: 'poke→sulk' });
          return 'sulk';
        }
        this.mood = clamp(this.mood + 0.10, -1, 1);
        this.energy = clamp(this.energy + 0.02, 0, 1);
        return this.energy < 0.25 ? 'startled' : 'happy';
      }
      case 'dropped':
        this.curiosity = 1;
        this.boredom = Math.max(0, this.boredom - 0.65);
        this.mood = clamp(this.mood + 0.18, -1, 1);
        this.thinkT = Math.min(this.thinkT, 0.3);
        break;
      case 'observed':
        this.curiosity = Math.max(0.18, this.curiosity - 0.42);
        this.boredom = Math.max(0, this.boredom - 0.25);
        this.mood = clamp(this.mood + 0.12, -1, 1);
        break;
      case 'touched_object':
        this.curiosity = Math.max(0.15, this.curiosity - 0.35);
        this.energy = clamp(this.energy - 0.03, 0, 1);
        break;
      case 'battle_lose':
        this.mood = clamp(this.mood - 0.75, -1, 1);
        this.energy = clamp(this.energy - 0.35, 0.2, 1);
        this.boredom = 0;
        this._log({ event: 'battle_lose' });
        return 'sulk';
      case 'battle_win':
        this.mood = clamp(this.mood + 0.65, -1, 1);
        this.energy = clamp(this.energy - 0.28, 0.15, 1);
        this.boredom = 0;
        this._log({ event: 'battle_win' });
        return 'play_hop';
      case 'play_done':
        this.boredom = Math.max(0, this.boredom - 0.5);
        this.mood = clamp(this.mood + 0.18, -1, 1);
        break;
      case 'rest_done':
        this.boredom = Math.max(0, this.boredom - 0.2);
        this.mood = clamp(this.mood + 0.1, -1, 1);
        break;
      case 'stared':
        this.boredom = Math.max(0, this.boredom - 0.35);
        this.mood = clamp(this.mood + 0.05, -1, 1);
        break;
      case 'woke':
        break;
      case 'offline_slept':
        this.energy = 1; this.boredom = 0.25;
        break;
      default: break;
    }
    return null;
  }

  /** per-frame drive dynamics. `activity` = 'idle' | 'walk' | 'play' | 'rest' | 'curio' | 'sleep' */
  update(dt, activity = 'idle') {
    this.t += dt;
    const tr = this.trait || {};
    const restBias = tr.restBias ?? 1;
    const drain = { idle: 0.012, walk: 0.035, play: 0.075, curio: 0.030, rest: -0.105, sleep: -0.08 }[activity] ?? 0.02;
    this.energy = clamp(this.energy - drain * dt, 0.02, 1);
    this.boredom = clamp(this.boredom + (activity === 'idle' || activity === 'walk' ? 0.026 : 0.004) * dt, 0, 1);
    this.curiosity = clamp(this.curiosity - 0.016 * dt, 0, 1);
    // mood drifts back to a mild calm; sleepy types are calmer, playful ones cheerier
    const calm = tr.id === 'playful' ? 0.22 : tr.id === 'sleepy' ? 0.02 : 0.1;
    this.mood += (calm - this.mood) * Math.min(1, 0.055 * dt);
    if (this.thinkT > 0) this.thinkT -= dt;
    void restBias;
  }

  /** pick the next autonomous action from the drives × trait. Returns { type, ... }. */
  choose(ctx = {}) {
    const tr = this.trait || {};
    const r = Math.random();
    const hasObj = !!ctx.hasObjects;
    const tired = this.energy < 0.30;
    const w = {};
    w.rest_cradle = (ctx.cradle ? 1 : 0) * (tr.restBias ?? 1) * (0.22 + Math.pow(1 - this.energy, 1.6) * 2.4 + this.boredom * 0.25);
    w.wander = (0.45 + this.boredom * 1.45) * (0.55 + this.energy * 0.6) * (ctx.structures ? 1.2 : 1);
    w.curious_inspect = hasObj
      ? (tr.curiousBias ?? 1) * (0.22 + this.curiosity * 1.5 + (ctx.hasUnobserved ? 0.9 : 0)) * (tired ? 0.3 : 1)
      : 0;
    w.play_hop = (tr.playBias ?? 1) * (0.30 + Math.max(0, this.mood) * 0.55 + this.energy * 0.35) * (tired ? 0.12 : 1);
    w.stare_user = (tr.stareBias ?? 1) * (0.30 + (ctx.gazeActive ? 0.85 : 0) + this.boredom * 0.30) * (tired ? 0.4 : 1);
    if (tired) { w.rest_cradle *= 2.2; w.play_hop *= 0.3; }
    // don't repeat the same action back-to-back too often
    if (this.lastAction && w[this.lastAction] != null) w[this.lastAction] *= 0.55;
    // jitter so equal weights feel organic
    let best = null, bestW = -1;
    for (const k of ACTIONS) {
      const jittered = (w[k] || 0) * (0.55 + r * 0.9);
      if (jittered > bestW) { bestW = jittered; best = k; }
    }
    if (!best || bestW <= 0.001) best = 'wander';
    this.lastAction = best;
    this.actionCounts[best] = (this.actionCounts[best] || 0) + 1;
    this._log({ pick: best, energy: +this.energy.toFixed(2), curiosity: +this.curiosity.toFixed(2), boredom: +this.boredom.toFixed(2), mood: +this.mood.toFixed(2) });
    // next decision will come after the action ends + a short pause
    this.thinkT = 2.2 + Math.random() * 3.4;
    return { type: best };
  }

  getState() {
    return {
      trait: this.trait ? this.trait.id : null,
      mood: +this.mood.toFixed(2), energy: +this.energy.toFixed(2),
      curiosity: +this.curiosity.toFixed(2), boredom: +this.boredom.toFixed(2),
      lastAction: this.lastAction, counts: { ...this.actionCounts }, log: this.log.slice(-5),
    };
  }
}
