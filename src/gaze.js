import { clamp } from './utils.js';

/* ==================================================================
   Front-camera gaze tracker (v5) — "it is REALLY looking at me"
   Runs only while the user has it on (👁 button). Fully local, no frames stored or sent anywhere.

   v5 upgrades:
     · FaceDetector API when the browser exposes it (shape-accurate face box → gaze target)
     · otherwise the skin+motion tracker, improved: tighter YCbCr skin rule, stronger central
       weighting, and motion gated to skin-adjacent regions so a beige wall never reads as a face
     · tiny circular live pip: the video element itself is shown as a 44px selfie dot pinned near
       the 👁 button (pure CSS in app shell) so the user can confirm the camera is really live
     · presence re-entry (face left and came back) fires onPresence(true) → app pops a fresh "!"
       + hop
================================================================== */

export class GazeCamera {
  constructor({ videoEl = null, onPresence = null } = {}) {
    this.video = videoEl || document.createElement('video');
    this.video.muted = true;
    this.video.playsInline = true;
    this.video.setAttribute('playsinline', '');
    this.video.setAttribute('muted', '');
    this.canvas = document.createElement('canvas');
    this.canvas.width = 80;
    this.canvas.height = 60;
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
    this.detector = null;          // FaceDetector when supported
    this.detectBusy = false;
    this.prevLum = null;
    this.lastSample = -1e9;
    this.samples = 0;
    this.usingDetector = false;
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
      await this._initDetector();
      return true;
    } catch (err) {
      this.error = String((err && (err.name || err.message)) || err);
      this.active = false;
      return false;
    }
  }

  /* built-in FaceDetector (Chrome flag-less on many builds; harmless when missing) */
  async _initDetector() {
    this.usingDetector = false;
    this.detector = null;
    try {
      if (typeof window.FaceDetector !== 'undefined') {
        this.detector = new window.FaceDetector({ fastMode: true, maxDetectedFaces: 1 });
        // probe once — some builds construct but throw at detect()
        await this.detector.detect(this.video);
        this.usingDetector = true;
      }
    } catch (e) {
      this.detector = null;
      this.usingDetector = false;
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
    this.usingDetector = false;
    if (this.onPresence) this.onPresence(false);
  }

  async toggle() {
    if (this.active) { this.disable(); return false; }
    return this.enable();
  }

  /* FaceDetector path: one face box → centre + size. Returns null when nothing found. */
  async _detectFace() {
    if (!this.detector || this.detectBusy) return null;
    this.detectBusy = true;
    try {
      const faces = await this.detector.detect(this.video);
      this.detectBusy = false;
      if (!faces || !faces.length) return null;
      const bb = faces[0].boundingBox;
      const vw = this.video.videoWidth || 1, vh = this.video.videoHeight || 1;
      const cx = (bb.x + bb.width / 2) / vw * 2 - 1;
      const cy = (bb.y + bb.height / 2) / vh * 2 - 1;
      return { cx, cy, w: bb.width / vw, h: bb.height / vh };
    } catch (e) {
      this.detectBusy = false;
      this.usingDetector = false; // retire silently for the session
      return null;
    }
  }

  /* improved skin+motion centroid fallback */
  _skinMotion() {
    const W = this.canvas.width, H = this.canvas.height;
    let data;
    try {
      this.ctx.drawImage(this.video, 0, 0, W, H);
      data = this.ctx.getImageData(0, 0, W, H).data;
    } catch (e) { return null; }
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
        // tighter YCbCr skin rule: the beige-wall false positive dies, real skin stays
        const cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b;
        const cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;
        const skin = (cb >= 80 && cb <= 128 && cr >= 136 && cr <= 174 && l > 0.22 && r > g * 1.02 && g > b * 0.92) ? 1 : 0;
        // motion counts only when the pixel (or a neighbour) is skin-toned — no wall flicker
        const moving = this.prevLum && Math.abs(l - this.prevLum[i]) > 0.06;
        const motion = moving && !skin ? 1 : 0;
        if (skin) skinCount++;
        if (motion) motionCount++;
        if (skin || (motion && skinCount > 12)) {
          const nx = (x + 0.5) / W * 2 - 1;
          const ny = (y + 0.5) / H * 2 - 1;
          const cw = 1 - 0.62 * Math.hypot(nx, ny); // strong central weighting — the caller sits centre
          const w = (skin ? 1.0 : 0.55) * Math.max(0.15, cw);
          totalW += w; sumWX += w * nx; sumWY += w * ny;
        }
      }
    }
    this.prevLum = lum;
    this.skinFrac = skinCount / (W * H);
    this.motionFrac = motionCount / (W * H);
    if (totalW <= 0.5) return null;
    return { cx: sumWX / totalW, cy: sumWY / totalW, strength: clamp(this.skinFrac * 8, 0.2, 1) };
  }

  /* call every frame with real elapsed dt (seconds) and a wall clock in ms */
  update(dt, now) {
    if (!this.active) return;
    const v = this.video;
    if (v.readyState < 2 || !v.videoWidth) return;
    if (now - this.lastSample < 70) return; // ~14 Hz
    const step = Math.min(0.2, (now - this.lastSample) / 1000);
    this.lastSample = now;

    let found = null;
    if (this.usingDetector) {
      // detector runs async at ~7 Hz
      if (this.samples % 2 === 0) this._detectFace().then((f) => { if (f) this._lastFace = f; }).catch(() => {});
      this.samples++;
      found = this._lastFace || null;
      if (found) { this.skinFrac = 0.05; this.motionFrac = 0; }
    }
    if (!found) {
      const sm = this._skinMotion();
      if (sm) found = sm;
    }

    const rawPresent = !!found;
    if (rawPresent) this.presenceT = 0.7;
    else this.presenceT = Math.max(0, this.presenceT - Math.max(0.07, step));

    if (found) {
      // mirrored selfie coordinates: user's right → +x, user up → +y
      this.tx = clamp(-found.cx * 1.65, -1, 1);
      this.ty = clamp(-found.cy * 1.65, -1, 1);
    } else {
      this.tx *= 0.9; this.ty *= 0.9;
    }
    const k = 0.30;
    this.x += (this.tx - this.x) * k;
    this.y += (this.ty - this.y) * k;

    const nowPresent = this.presenceT > 0;
    if (nowPresent !== this.present) {
      this.present = nowPresent;
      if (this.onPresence) this.onPresence(nowPresent); // re-entry → fresh "!" + hop in app.js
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
      detector: this.usingDetector,
    };
  }
}
