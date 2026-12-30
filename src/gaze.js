import { clamp } from './utils.js';

/* ==================================================================
   Front-camera gaze tracker (v3) — "is it really looking at me?"
   Uses the user's front camera (only when they turn it on with the 👁 button) and does a very
   light, fully local analysis on a tiny 64×48 frame sampled ~14 times a second:
     · skin-colour pixels (YCbCr rule) + frame-to-frame luminance motion
     · centre-weighted centroid of those pixels → where the person/face/hand is (x, y in -1..1, mirrored like a selfie)
     · presence with hysteresis → onPresence(true/false) for the "!" + wave greeting
   No frames are stored or sent anywhere.
================================================================== */

export class GazeCamera {
  constructor({ videoEl = null, onPresence = null } = {}) {
    this.video = videoEl || document.createElement('video');
    this.video.muted = true;
    this.video.playsInline = true;
    this.video.setAttribute('playsinline', '');
    this.video.setAttribute('muted', '');
    this.canvas = document.createElement('canvas');
    this.canvas.width = 64;
    this.canvas.height = 48;
    this.ctx = this.canvas.getContext('2d', { willReadFrequently: true });
    this.onPresence = onPresence;
    this.active = false;
    this.stream = null;
    this.error = null;
    this.present = false;
    this.presenceT = 0;
    this.x = 0; this.y = 0;
    this.tx = 0; this.ty = 0;
    this.skinFrac = 0;
    this.motionFrac = 0;
    this.prevLum = null;
    this.lastSample = -1e9;
    this.samples = 0;
    this.frames = [];
    this.video.addEventListener('loadedmetadata', () => {
      try { this.video.play(); } catch (e) { /* ignore */ }
    });
  }

  get supported() {
    return !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
  }

  async enable() {
    if (this.active) return true;
    if (!this.supported) { this.error = 'unsupported'; return false; }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'user' }, width: { ideal: 320 }, height: { ideal: 240 } },
        audio: false,
      });
      this.stream = stream;
      this.video.srcObject = stream;
      try { await this.video.play(); } catch (e) { /* autoplay may still resume */ }
      this.active = true;
      this.error = null;
      this.prevLum = null;
      this.presenceT = 0;
      this.present = false;
      this.x = 0; this.y = 0; this.tx = 0; this.ty = 0;
      this.samples = 0;
      return true;
    } catch (err) {
      this.error = String((err && (err.name || err.message)) || err);
      this.active = false;
      return false;
    }
  }

  disable() {
    if (this.stream) {
      try { this.stream.getTracks().forEach((t) => t.stop()); } catch (e) { /* ignore */ }
    }
    this.stream = null;
    try { this.video.srcObject = null; } catch (e) { /* ignore */ }
    this.active = false;
    this.present = false;
    this.presenceT = 0;
    this.prevLum = null;
    if (this.onPresence) this.onPresence(false);
  }

  async toggle() {
    if (this.active) { this.disable(); return false; }
    return this.enable();
  }

  /* call every frame with real elapsed dt (seconds) and a wall clock in ms */
  update(dt, now) {
    if (!this.active) return;
    const v = this.video;
    if (v.readyState < 2 || !v.videoWidth) return;
    if (now - this.lastSample < 70) return; // ~14 Hz
    const step = (now - this.lastSample) / 1000;
    this.lastSample = now;
    const W = this.canvas.width, H = this.canvas.height;
    try {
      this.ctx.drawImage(v, 0, 0, W, H);
    } catch (e) { return; }
    let data;
    try { data = this.ctx.getImageData(0, 0, W, H).data; } catch (e) { return; }
    this.samples++;

    const lum = new Float32Array(W * H);
    let totalW = 0, sumWX = 0, sumWY = 0;
    let skinCount = 0, motionCount = 0;
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const i = y * W + x;
        const k = i * 4;
        const r = data[k], g = data[k + 1], b = data[k + 2];
        const l = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
        lum[i] = l;
        // YCbCr skin rule (classic, generous for varied lighting)
        const cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b;
        const cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;
        const skin = (cb >= 77 && cb <= 132 && cr >= 132 && cr <= 180 && l > 0.18 && r > g && r > b * 0.95) ? 1 : 0;
        const motion = this.prevLum && Math.abs(l - this.prevLum[i]) > 0.055 ? 1 : 0;
        if (skin) skinCount++;
        if (motion && !skin) motionCount++;
        if (skin || motion) {
          const nx = (x + 0.5) / W * 2 - 1; // -1..1
          const ny = (y + 0.5) / H * 2 - 1;
          const cw = 1 - 0.42 * Math.hypot(nx, ny); // prefer the centre of the frame
          const w = (skin ? 1.0 : 0.75) * Math.max(0.2, cw);
          totalW += w; sumWX += w * nx; sumWY += w * ny;
        }
      }
    }
    this.prevLum = lum;
    this.skinFrac = skinCount / (W * H);
    this.motionFrac = motionCount / (W * H);
    const rawPresent = this.skinFrac > 0.012 || this.motionFrac > 0.02;
    if (rawPresent) this.presenceT = 0.7;
    else this.presenceT = Math.max(0, this.presenceT - Math.max(0.07, step));

    if (totalW > 0.5) {
      // mirrored selfie coordinates: user's right → +x, user up → +y
      const cx = sumWX / totalW, cy = sumWY / totalW;
      this.tx = clamp(-cx * 1.55, -1, 1);
      this.ty = clamp(-cy * 1.55, -1, 1);
    } else {
      this.tx *= 0.9; this.ty *= 0.9;
    }
    const k = 0.28;
    this.x += (this.tx - this.x) * k;
    this.y += (this.ty - this.y) * k;

    const nowPresent = this.presenceT > 0;
    if (nowPresent !== this.present) {
      this.present = nowPresent;
      if (this.onPresence) this.onPresence(nowPresent);
    }
  }

  getState() {
    return {
      active: this.active,
      present: this.present,
      x: +this.x.toFixed(3),
      y: +this.y.toFixed(3),
      skinFrac: +this.skinFrac.toFixed(3),
      motionFrac: +this.motionFrac.toFixed(3),
      samples: this.samples,
      error: this.error,
    };
  }
}
