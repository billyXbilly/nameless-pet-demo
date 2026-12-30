// Tiny Web Audio synth — all sounds are generated locally, no assets.
export class ToyAudio {
  constructor() {
    this.enabled = true;
    this.ctx = null;
    this.master = null;
    this.noiseBuf = null;
    this.lastPlay = new Map();
  }

  unlock() {
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      try {
        this.ctx = new AC();
        this.master = this.ctx.createGain();
        this.master.gain.value = 0.55;
        const comp = this.ctx.createDynamicsCompressor();
        comp.threshold.value = -18;
        comp.ratio.value = 6;
        this.master.connect(comp).connect(this.ctx.destination);
        const len = this.ctx.sampleRate * 0.6;
        this.noiseBuf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
        const data = this.noiseBuf.getChannelData(0);
        for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
      } catch (e) { this.ctx = null; }
    }
    if (this.ctx && this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
  }

  setEnabled(v) { this.enabled = v; }
  toggle() { this.enabled = !this.enabled; return this.enabled; }

  _gate(name, ms) {
    const now = performance.now();
    if ((this.lastPlay.get(name) || 0) + ms > now) return false;
    this.lastPlay.set(name, now);
    return true;
  }

  _tone({ freq = 440, to = null, dur = 0.15, type = 'sine', gain = 0.15, delay = 0, attack = 0.008 }) {
    if (!this.ctx) return;
    const t0 = this.ctx.currentTime + delay;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t0);
    if (to != null) osc.frequency.exponentialRampToValueAtTime(Math.max(20, to), t0 + dur);
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(gain, t0 + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(g).connect(this.master);
    osc.start(t0);
    osc.stop(t0 + dur + 0.03);
  }

  _noise({ dur = 0.1, gain = 0.1, freq = 1200, q = 1, type = 'lowpass', delay = 0 }) {
    if (!this.ctx || !this.noiseBuf) return;
    const t0 = this.ctx.currentTime + delay;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    const f = this.ctx.createBiquadFilter();
    f.type = type; f.frequency.setValueAtTime(freq, t0); f.Q.value = q;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(gain, t0);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    src.connect(f).connect(g).connect(this.master);
    src.start(t0);
    src.stop(t0 + dur + 0.02);
  }

  play(name, opt = {}) {
    if (!this.enabled) return;
    this.unlock();
    if (!this.ctx || this.ctx.state !== 'running') return;
    switch (name) {
      case 'pop':
        if (!this._gate('pop', 40)) return;
        this._tone({ freq: 460, to: 820, dur: 0.09, type: 'sine', gain: 0.16 });
        break;
      case 'plop': {
        if (!this._gate('plop', 50)) return;
        const s = opt.strength ?? 1;
        this._tone({ freq: 190, to: 70, dur: 0.14, type: 'sine', gain: 0.22 * s });
        this._noise({ dur: 0.06, gain: 0.05 * s, freq: 900 });
        break;
      }
      case 'boing': {
        if (!this._gate('boing', 60)) return;
        const p = opt.pitch ?? 1;
        this._tone({ freq: 170 * p, to: 420 * p, dur: 0.12, type: 'sine', gain: 0.14 });
        this._tone({ freq: 420 * p, to: 210 * p, dur: 0.18, type: 'sine', gain: 0.11, delay: 0.1 });
        break;
      }
      case 'curious':
        this._tone({ freq: 520, to: 720, dur: 0.11, type: 'triangle', gain: 0.09 });
        this._tone({ freq: 760, dur: 0.06, type: 'triangle', gain: 0.07, delay: 0.1 });
        break;
      case 'happy':
        this._tone({ freq: 620, dur: 0.09, type: 'triangle', gain: 0.1 });
        this._tone({ freq: 780, dur: 0.09, type: 'triangle', gain: 0.1, delay: 0.08 });
        this._tone({ freq: 980, dur: 0.14, type: 'triangle', gain: 0.09, delay: 0.16 });
        break;
      case 'proud':
        this._tone({ freq: 392, dur: 0.12, type: 'sine', gain: 0.12 });
        this._tone({ freq: 523, dur: 0.2, type: 'sine', gain: 0.12, delay: 0.1 });
        break;
      case 'grumpy':
        this._tone({ freq: 150, to: 110, dur: 0.2, type: 'sawtooth', gain: 0.06 });
        this._noise({ dur: 0.12, gain: 0.04, freq: 400 });
        break;
      case 'scared':
        this._tone({ freq: 880, to: 420, dur: 0.16, type: 'triangle', gain: 0.08 });
        break;
      case 'sleepy':
        this._tone({ freq: 220, to: 160, dur: 0.4, type: 'sine', gain: 0.05 });
        break;
      case 'sparkle':
        for (let i = 0; i < 5; i++) {
          this._tone({ freq: 1200 + i * 260 + Math.random() * 120, dur: 0.12, type: 'sine', gain: 0.045, delay: i * 0.045 });
        }
        break;
      case 'whoosh':
        this._noise({ dur: 0.25, gain: 0.06, freq: 600, type: 'bandpass', q: 1.2 });
        break;
      case 'drum': {
        const g = opt.gain ?? 0.3;
        this._tone({ freq: 120, to: 52, dur: 0.22, type: 'sine', gain: g });
        this._noise({ dur: 0.08, gain: g * 0.3, freq: 500 });
        break;
      }
      case 'hit': {
        if (!this._gate('hit', 70)) return;
        const s = opt.strength ?? 1;
        this._tone({ freq: 130, to: 50, dur: 0.16, type: 'sine', gain: 0.26 * s });
        this._noise({ dur: 0.07, gain: 0.09 * s, freq: 1100, type: 'bandpass', q: 0.8 });
        if (opt.pitch) this._tone({ freq: 260 * opt.pitch, to: 130 * opt.pitch, dur: 0.18, type: 'sine', gain: 0.1 * s, delay: 0.02 });
        break;
      }
      case 'evolve':
        [392, 523, 659, 784, 1046].forEach((f, i) => {
          this._tone({ freq: f, dur: 0.24, type: 'sine', gain: 0.11, delay: i * 0.09 });
          this._tone({ freq: f * 2, dur: 0.18, type: 'triangle', gain: 0.035, delay: i * 0.09 + 0.02 });
        });
        this._noise({ dur: 0.7, gain: 0.025, freq: 3200, type: 'highpass' });
        break;
      case 'win':
        [523, 659, 784, 1046].forEach((f, i) => this._tone({ freq: f, dur: 0.16, type: 'triangle', gain: 0.11, delay: i * 0.12 }));
        break;
      case 'lose':
        [392, 330, 262].forEach((f, i) => this._tone({ freq: f, dur: 0.2, type: 'sine', gain: 0.1, delay: i * 0.16 }));
        break;
      case 'step':
        if (!this._gate('step', 120)) return;
        this._tone({ freq: 180, to: 120, dur: 0.05, type: 'sine', gain: 0.05 });
        break;
      case 'snap':
        if (!this._gate('snap', 60)) return;
        this._tone({ freq: 520, to: 300, dur: 0.06, type: 'triangle', gain: 0.09 });
        break;
      case 'chime':
        this._tone({ freq: 880, dur: 0.3, type: 'sine', gain: 0.06 });
        this._tone({ freq: 1320, dur: 0.4, type: 'sine', gain: 0.04, delay: 0.05 });
        break;
      /* ---- voice reaction sounds ---- */
      case 'nod':
        this._tone({ freq: 620, to: 880, dur: 0.09, type: 'triangle', gain: 0.12 });
        this._tone({ freq: 880, to: 1100, dur: 0.1, type: 'triangle', gain: 0.11, delay: 0.11 });
        break;
      case 'nope':
        this._tone({ freq: 230, to: 120, dur: 0.18, type: 'sawtooth', gain: 0.07 });
        this._tone({ freq: 180, to: 90, dur: 0.22, type: 'sawtooth', gain: 0.065, delay: 0.16 });
        break;
      case 'giggle':
        this._tone({ freq: 880, dur: 0.07, type: 'sine', gain: 0.075 });
        this._tone({ freq: 1100, dur: 0.07, type: 'sine', gain: 0.07, delay: 0.075 });
        this._tone({ freq: 1320, dur: 0.1, type: 'sine', gain: 0.065, delay: 0.15 });
        break;
      case 'huff':
        this._noise({ dur: 0.24, gain: 0.085, freq: 480, type: 'lowpass' });
        this._tone({ freq: 140, to: 88, dur: 0.3, type: 'sawtooth', gain: 0.055 });
        break;
      case 'sulk':
        this._tone({ freq: 300, to: 170, dur: 0.42, type: 'sine', gain: 0.075 });
        this._noise({ dur: 0.18, gain: 0.03, freq: 350, type: 'lowpass' });
        break;
      /* ---- heavy battle sounds ---- */
      case 'thud': {
        if (!this._gate('thud', 60)) return;
        const s = opt.strength ?? 1;
        this._tone({ freq: 86, to: 32, dur: 0.3, type: 'sine', gain: 0.34 * s });
        this._noise({ dur: 0.14, gain: 0.12 * s, freq: 260, type: 'lowpass', q: 0.7 });
        this._tone({ freq: 180, to: 70, dur: 0.09, type: 'square', gain: 0.05 * s });
        break;
      }
      case 'splat': {
        if (!this._gate('splat', 55)) return;
        const s = opt.strength ?? 1;
        this._noise({ dur: 0.16, gain: 0.11 * s, freq: 1300, type: 'bandpass', q: 1.6 });
        this._tone({ freq: 420, to: 120, dur: 0.12, type: 'sawtooth', gain: 0.05 * s });
        break;
      }
      case 'ko': {
        this._tone({ freq: 70, to: 24, dur: 0.6, type: 'sine', gain: 0.4 });
        this._noise({ dur: 0.5, gain: 0.16, freq: 220, type: 'lowpass', q: 0.6 });
        this._tone({ freq: 240, to: 60, dur: 0.35, type: 'square', gain: 0.06 });
        break;
      }
      default:
        break;
    }
  }
}
