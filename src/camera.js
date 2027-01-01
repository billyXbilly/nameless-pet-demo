import { analyzeLasso } from './photo.js';
import { clamp } from './utils.js';
import { analyzeWithAI, templateName, ai } from './cutout.js';
import { viewFromAnalysis, normalizeView, CANON_RES, DEMO_PRESETS } from './multiview3d.js';

export { templateName };

/* ================================================================== v7 2~3 shot multi-view scan overlay
   Guided capture of 2–3 photos (앞 → 옆 → 뒤) for the on-device Visual Hull reconstruction:

     · live camera (environment) OR uploaded photos (pick 2–3 at once, or 1 at a time)
     · 3-dot progress UI (no wordy text): dot 1 = 앞(front) · dot 2 = 옆(side) · dot 3 = 뒤(back)
     · after the first shot a GHOST SILHOUETTE guide of that shot is drawn over the viewfinder so the
       next angle can be lined up at a similar scale
     · each shot runs the existing on-device AI matte (cutout.js `ai` status / badge — never silent) +
       lasso analysis to get a clean silhouette + photo colours
     · ✓ finishes with whatever exists: 1 shot → honest symmetric 1-view estimate,
       2 shots → 2-view hull, 3 shots → 3-view hull
     · the ✦ demo button skips the camera and feeds a synthetic 3-view set (mug → bottle → box) into
       the exact same reconstruction path (handy without a camera / for testing) */

const AXES = ['front', 'side', 'back'];

export class CameraCapture {
  constructor({ onCapture, audio, onOpenChange }) {
    this.onCapture = onCapture; // (views, opts) => void   views = canonical view rasters
    this.audio = audio;
    this.onOpenChange = onOpenChange;
    this.overlay = document.getElementById('camera-overlay');
    this.canvas = document.getElementById('camera-canvas');
    this.ctx = this.canvas.getContext('2d');
    this.closeBtn = document.getElementById('camera-close');
    this.uploadBtn = document.getElementById('btn-upload');
    this.fileInput = document.getElementById('photo-input');
    this.shutterBtn = document.getElementById('scan-shutter');
    this.okBtn = document.getElementById('scan-ok');
    this.demoBtn = document.getElementById('scan-demo');
    this.dotsEl = document.getElementById('scan-dots');
    this.statusEl = document.getElementById('scan-status');
    this.stepEl = document.getElementById('scan-step');
    this.tipEl = document.getElementById('scan-tip');
    this.guideEl = document.getElementById('scan-guide');
    this._lastStep = '';

    this.video = document.createElement('video');
    this.video.playsInline = true;
    this.video.muted = true;
    this.video.autoplay = true;
    this.video.setAttribute('playsinline', '');

    this.open = false;
    this.mode = 'idle'; // idle | empty | live | photo
    this.stream = null;
    this.photoImg = null;
    this.shots = [];       // { axis, analysis, view, label, aiCutout }
    this.busy = false;
    this.busyLabel = '';
    this.lastResult = null;
    this.demoIdx = 0;
    this.salience = { salient: false, color: null };
    this.W = 0; this.H = 0;
    this._raf = 0;
    this._bind();
  }

  _bind() {
    this.closeBtn.addEventListener('click', () => this.close());
    this.uploadBtn.addEventListener('click', () => {
      if (!this.busy) this.fileInput.click();
    });
    this.fileInput.addEventListener('change', () => {
      const files = Array.from(this.fileInput.files || []);
      this.fileInput.value = '';
      if (files.length) this.handleFiles(files);
    });
    this.shutterBtn.addEventListener('click', () => this.captureShot());
    this.okBtn.addEventListener('click', () => this.finish());
    this.demoBtn.addEventListener('click', () => this.demoScan());
    window.addEventListener('keydown', (e) => { if (e.key === 'Escape' && this.open) this.close(); });
    window.addEventListener('resize', () => { if (this.open) this._resize(); });
  }

  /* ------------------------------------------------ open / close */
  openOverlay() {
    if (this.open) return;
    this.open = true;
    this.overlay.classList.remove('hidden');
    this.overlay.dataset.mode = 'empty';
    document.body.classList.add('camera-open');
    this._resize();
    this.shots = [];
    this.busy = false;
    this.photoImg = null;
    this.mode = 'empty';
    this.lastResult = null;
    this.demoIdx = 0;
    this._lastStep = '';
    this._syncUI();
    this.onOpenChange && this.onOpenChange(true);
    this._loopStart();
    this._tryLive();
  }

  async _tryLive() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      this._setMode('empty');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' } }, audio: false,
      });
      if (!this.open || this.mode === 'photo') {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      this.stream = stream;
      this.video.srcObject = stream;
      try { await this.video.play(); } catch (e) { /* ignore */ }
      if (this.open && this.mode !== 'photo') this._setMode('live');
    } catch (err) {
      if (this.open && this.mode !== 'photo') this._setMode('empty');
    }
  }

  _setMode(mode) {
    this.mode = mode;
    this.overlay.dataset.mode = mode;
    this._syncUI();
  }

  close() {
    if (!this.open) return;
    this.open = false;
    this.busy = false;
    if (this.stream) {
      this.stream.getTracks().forEach((t) => t.stop());
      this.stream = null;
    }
    this.video.srcObject = null;
    if (this._raf) cancelAnimationFrame(this._raf);
    this._raf = 0;
    this.overlay.classList.add('hidden');
    document.body.classList.remove('camera-open');
    this.shots = [];
    this.photoImg = null;
    this.mode = 'idle';
    this.onOpenChange && this.onOpenChange(false);
  }

  isOpen() { return this.open; }

  _resize() {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    this.W = Math.max(2, Math.round(window.innerWidth * dpr));
    this.H = Math.max(2, Math.round(window.innerHeight * dpr));
    this.canvas.width = this.W;
    this.canvas.height = this.H;
  }

  /* ------------------------------------------------ files */
  handleFiles(files) {
    if (!this.open || !files.length) return;
    if (this.stream) {
      this.stream.getTracks().forEach((t) => t.stop());
      this.stream = null;
      this.video.srcObject = null;
    }
    const load = (file) => new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('decode failed')); };
      img.src = url;
    });
    (async () => {
      if (files.length >= 2) {
        // pick 2–3 photos at once → shoot them in order as front → side → back
        this._setMode('photo');
        for (const f of files) {
          if (!this.open) return;
          if (this.shots.length >= 3) break;
          try {
            const img = await load(f);
            this.photoImg = img;
            await this._processSource(this._snapshot(img), img.naturalWidth, img.naturalHeight);
          } catch (e) { /* skip unreadable file */ }
        }
        this.photoImg = null;
        if (this.open) this.finish();
      } else {
        try {
          const img = await load(files[0]);
          if (!this.open) return;
          this.photoImg = img;
          this._setMode('photo');
        } catch (e) { /* ignore */ }
      }
    })();
  }

  /* ------------------------------------------------ source drawing */
  _sourceReady() {
    return (this.mode === 'live' && this.video.readyState >= 2 && this.video.videoWidth > 0)
      || (this.mode === 'photo' && !!this.photoImg);
  }

  _drawSource(ctx, W, H, cover = true) {
    ctx.fillStyle = '#171512';
    ctx.fillRect(0, 0, W, H);
    if (this.mode === 'live' && this.video.readyState >= 2 && this.video.videoWidth) {
      const vw = this.video.videoWidth, vh = this.video.videoHeight;
      const s = cover ? Math.max(W / vw, H / vh) : Math.min(W / vw, H / vh);
      const dw = vw * s, dh = vh * s;
      ctx.drawImage(this.video, (W - dw) / 2, (H - dh) / 2, dw, dh);
      return true;
    }
    if (this.mode === 'photo' && this.photoImg) {
      const iw = this.photoImg.naturalWidth, ih = this.photoImg.naturalHeight;
      const s = Math.min(W / iw, H / ih);
      const dw = iw * s, dh = ih * s;
      ctx.drawImage(this.photoImg, (W - dw) / 2, (H - dh) / 2, dw, dh);
      return true;
    }
    return false;
  }

  _snapshot(img) {
    const MAX = 960;
    const iw = img.naturalWidth || img.width, ih = img.naturalHeight || img.height;
    const s = Math.min(1, MAX / Math.max(iw, ih));
    const cv = document.createElement('canvas');
    cv.width = Math.max(2, Math.round(iw * s));
    cv.height = Math.max(2, Math.round(ih * s));
    cv.getContext('2d', { willReadFrequently: true }).drawImage(img, 0, 0, cv.width, cv.height);
    return cv;
  }

  _snapshotLive() {
    const vw = this.video.videoWidth, vh = this.video.videoHeight;
    const MAX = 960;
    const s = Math.min(1, MAX / Math.max(vw, vh));
    const cv = document.createElement('canvas');
    cv.width = Math.max(2, Math.round(vw * s));
    cv.height = Math.max(2, Math.round(vh * s));
    cv.getContext('2d', { willReadFrequently: true }).drawImage(this.video, 0, 0, cv.width, cv.height);
    return cv;
  }

  /* ------------------------------------------------ viewfinder loop + guides */
  _loopStart() {
    const loop = () => {
      if (!this.open) return;
      this._raf = requestAnimationFrame(loop);
      this._draw();
    };
    this._raf = requestAnimationFrame(loop);
  }

  _draw() {
    const ctx = this.ctx, W = this.canvas.width, H = this.canvas.height;
    ctx.clearRect(0, 0, W, H);
    const has = this._drawSource(ctx, W, H, true);
    const k = W / Math.max(1, window.innerWidth);
    ctx.save();
    if (!has) {
      // empty state backdrop: soft vignette + faint guide circle
      const g = ctx.createRadialGradient(W / 2, H / 2, 10, W / 2, H / 2, Math.max(W, H) * 0.7);
      g.addColorStop(0, 'rgba(60,54,46,0.9)');
      g.addColorStop(1, 'rgba(22,20,17,0.98)');
      ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
    }
    // guide: ghost silhouette of the previous shot (stage >= 1) or a first-shot framing ellipse
    const dots = this._dotsForStage(this.shots.length);
    ctx.lineCap = 'round';
    // v8.1 scan guide: a soft translucent circular frame in the middle of the viewfinder
    const gR = Math.min(W, H) * 0.30;
    const gx = W / 2, gy = H * 0.49;
    const drawRing = (R, alpha = 1) => {
      ctx.save();
      ctx.setLineDash([14 * k, 12 * k]);
      ctx.lineWidth = 3 * k; ctx.strokeStyle = `rgba(255,250,240,${0.82 * alpha})`;
      ctx.beginPath(); ctx.arc(gx, gy, R, 0, Math.PI * 2); ctx.stroke();
      ctx.setLineDash([]);
      ctx.lineWidth = 2 * k; ctx.strokeStyle = `rgba(255,250,240,${0.26 * alpha})`;
      ctx.beginPath(); ctx.arc(gx, gy, R * 0.56, 0, Math.PI * 2); ctx.stroke();
      // 4 amber ticks on the ring
      ctx.strokeStyle = `rgba(255,228,174,${0.95 * alpha})`; ctx.lineWidth = 4 * k; ctx.lineCap = 'round';
      for (let q = 0; q < 4; q++) {
        const a = q * Math.PI / 2 + Math.PI / 4;
        ctx.beginPath();
        ctx.moveTo(gx + Math.cos(a) * (R - 13 * k), gy + Math.sin(a) * (R - 13 * k));
        ctx.lineTo(gx + Math.cos(a) * (R + 13 * k), gy + Math.sin(a) * (R + 13 * k));
        ctx.stroke();
      }
      ctx.restore();
    };
    // soft spotlight so the circle reads on any background
    const lens = ctx.createRadialGradient(gx, gy, gR * 0.15, gx, gy, gR * 1.55);
    lens.addColorStop(0, 'rgba(255,250,240,0.07)');
    lens.addColorStop(0.65, 'rgba(255,250,240,0.10)');
    lens.addColorStop(1, 'rgba(255,250,240,0)');
    ctx.fillStyle = lens; ctx.beginPath(); ctx.arc(gx, gy, gR * 1.55, 0, Math.PI * 2); ctx.fill();
    if (this.shots.length === 0) {
      drawRing(gR, 1);
    } else if (this.shots.length < 3) {
      // ghost silhouette of the previous shot inside the circle + thin ring so the next angle lines up
      const ghost = this._ghostOf(this.shots[this.shots.length - 1]);
      drawRing(gR, 0.75);
      if (ghost) {
        const gh = gR * 1.62, gw = gh * ghost.aspect;
        ctx.globalAlpha = 0.72;
        ctx.drawImage(ghost.canvas, gx - gw / 2, gy - gh / 2, gw, gh);
        ctx.globalAlpha = 1;
      }
    }
    // busy spinner ring
    if (this.busy) {
      ctx.strokeStyle = 'rgba(255,240,210,0.9)';
      ctx.lineWidth = 4 * k;
      ctx.beginPath();
      const rr = 26 * k, t = performance.now() * 0.006;
      ctx.arc(W / 2, H * 0.5, rr, t, t + Math.PI * 1.3);
      ctx.stroke();
    }
    ctx.restore();
    void dots;
  }

  _dotsForStage(n) { return [n >= 1, n >= 2, n >= 3]; }

  _ghostOf(shot) {
    if (!shot || !shot.view) return null;
    const R = CANON_RES;
    const cv = document.createElement('canvas');
    cv.width = R; cv.height = R;
    const ctx = cv.getContext('2d');
    const img = ctx.createImageData(R, R);
    for (let o = 0; o < R * R; o++) {
      if (!shot.view.mask[o]) continue;
      img.data[o * 4] = 255; img.data[o * 4 + 1] = 244; img.data[o * 4 + 2] = 224; img.data[o * 4 + 3] = 92;
    }
    ctx.putImageData(img, 0, 0);
    return { canvas: cv, aspect: 1 };
  }

  /* ------------------------------------------------ one shot */
  async captureShot() {
    if (!this._sourceReady() || this.busy || this.shots.length >= 3) return;
    this.audio.unlock && this.audio.unlock();
    const cv = this.mode === 'live' ? this._snapshotLive() : this._snapshot(this.photoImg);
    if (this.mode === 'photo') { this.photoImg = null; this._setMode('empty'); }
    await this._processSource(cv);
    if (!this.open) return;
    if (this.shots.length >= 3) this.finish();
  }

  async _processSource(frameCanvas) {
    const W = frameCanvas.width, H = frameCanvas.height;
    const axis = AXES[this.shots.length] || 'back';
    const poly = [[2, 2], [W - 2, 2], [W - 2, H - 2], [2, H - 2]];
    this.busy = true;
    this.busyLabel = 'segment';
    this._syncUI();
    let analysis = null;
    let aiCutout = false;
    try {
      // 1) on-device AI matte (whole frame) — progress shown in the AI badge; never silent
      let res = null;
      try { res = await analyzeWithAI(frameCanvas, poly, analyzeLasso); } catch (e) { res = null; }
      if (res && res.maskCanvas) {
        try {
          const better = analyzeLasso(frameCanvas, poly, { maskCanvas: res.maskCanvas });
          if (better && better.aiCutout) {
            analysis = better;
            analysis.cutoutMode = 'ai';
            analysis.aiCutout = true;
            aiCutout = true;
          }
        } catch (e) { /* fall through to canvas cutout */ }
      }
      if (!analysis) {
        analysis = analyzeLasso(frameCanvas, poly);
        if (analysis) { analysis.cutoutMode = 'canvas-fallback'; analysis.aiCutout = false; }
      }
      if (analysis && res && res.label) {
        analysis.aiLabel = res.label;
        analysis.aiTemplate = res.template;
      }
    } catch (e) { analysis = null; }
    let view = null;
    if (analysis) {
      view = normalizeView(viewFromAnalysis(analysis, axis));
    }
    this.busy = false;
    this.busyLabel = '';
    if (view) {
      this.shots.push({ axis, analysis, view, aiCutout, label: (analysis && analysis.aiLabel) || null });
      this.audio.play && this.audio.play('pop');
    }
    this._syncUI();
  }

  /* ------------------------------------------------ finish → reconstruct */
  finish() {
    if (!this.open || this.busy) return;
    const shots = this.shots.slice();
    if (!shots.length) return;
    const views = shots.map((s) => s.view);
    const opts = {
      aiCutout: shots.every((s) => s.aiCutout),
      cutoutMode: shots.every((s) => s.aiCutout) ? 'ai' : 'canvas-fallback',
      label: shots[0].label || null,
      nViews: views.length,
    };
    this.lastResult = { nViews: views.length, axes: shots.map((s) => s.axis) };
    this.audio.play && this.audio.play('chime');
    try { this.onCapture && this.onCapture(views, opts); } catch (e) { console.warn('[nameless-pet] onCapture failed', e); }
    this.close();
  }

  /* ------------------------------------------------ 1-tap demo (no camera) */
  demoScan(preset = null, nViews = 3) {
    if (!this.open) return;
    const mod = preset || DEMO_PRESETS[this.demoIdx % DEMO_PRESETS.length];
    this.demoIdx += 1;
    this.lastResult = { nViews, axes: AXES.slice(0, nViews), demo: mod };
    this.audio.play && this.audio.play('chime');
    try { this.onCapture && this.onCapture(null, { demo: mod, nViews, source: 'demo' }); } catch (e) { console.warn('[nameless-pet] demo capture failed', e); }
    this.close();
  }

  /* ------------------------------------------------ minimal UI sync */
  _syncUI() {
    this.overlay.dataset.busy = this.busy ? '1' : '0';
    if (this.dotsEl) {
      const kids = this.dotsEl.children;
      for (let i = 0; i < kids.length; i++) {
        kids[i].classList.toggle('filled', this.shots.length > i);
        kids[i].classList.toggle('active', this.shots.length === i && !this.busy);
      }
    }
    if (this.okBtn) this.okBtn.classList.toggle('show', this.shots.length >= 1 && !this.busy);
    if (this.shutterBtn) this.shutterBtn.classList.toggle('disabled', this.busy || this.shots.length >= 3 || (!this._sourceReady() && !this.busy));
    if (this.statusEl) this.statusEl.textContent = this.busy ? '…' : '';
    this._updateGuide();
  }

  /** v8.1: short step-by-step English guide above the viewfinder */
  _updateGuide() {
    if (!this.stepEl) return;
    const n = this.shots.length;
    const ready = this._sourceReady();
    let step, tip;
    if (n === 0) {
      step = '1/3 · Front';
      tip = this.busy ? 'Working on your photo…' : ready ? 'Fit the toy inside the circle' : 'Tap Photo to pick one, or try Demo';
    } else if (n === 1) {
      step = '2/3 · Turn side (90°)';
      tip = this.busy ? 'Working on your photo…' : 'Line it up with the ghost, or tap Done';
    } else if (n === 2) {
      step = '3/3 · Top or back';
      tip = this.busy ? 'Working on your photo…' : 'Last one — top or back view';
    } else {
      step = 'All 3 done';
      tip = this.busy ? 'Working on your photo…' : 'Tap Done to build your toy';
    }
    if (this.busy && n < 3) tip = 'Working on your photo…';
    if (step !== this._lastStep) {
      this._lastStep = step;
      this.stepEl.textContent = step;
      if (this.guideEl) {
        this.guideEl.classList.remove('flash');
        void this.guideEl.offsetWidth;
        this.guideEl.classList.add('flash');
      }
    }
    if (this.tipEl) this.tipEl.textContent = tip;
  }

  getSceneHint() { return null; }

  getDebug() {
    return {
      step: this.stepEl ? this.stepEl.textContent : null,
      tip: this.tipEl ? this.tipEl.textContent : null,
      open: this.open, mode: this.mode, busy: this.busy,
      shots: this.shots.length, axes: this.shots.map((s) => s.axis),
      hasPhoto: !!this.photoImg,
      lastResult: this.lastResult,
      aiPhase: ai.phase,
      ai: { phase: ai.phase, pct: ai.pct, label: ai.label, cutout: ai.cutout, error: ai.error },
    };
  }
}
