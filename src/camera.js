import { analyzeLasso } from './photo.js';
import { clamp } from './utils.js';
import { analyzeWithAI, classifyTapObject, templateName, ai } from './cutout.js';
import { cutoutAtTap, redrawCutout } from './tapcut.js';
import { viewFromAnalysis, normalizeView, CANON_RES, DEMO_PRESETS } from './multiview3d.js';
import { matchClay, ensureBodyContrast, LOW_CONFIDENCE } from './clayMatcher.js';
import { ClayPreview } from './clayPreview.js';
import { CLAY_PROPS } from './clayProps.js';

export { templateName };

/* ================================================================== v8.2 tap-to-cut + step-by-step loading
   "손가락으로 누르면 해당 물체를 딸 수 있게" · "시간이 오래 걸리면 로딩 표기를"

   Per shot (v8.6 orthogonal 3-axis: 1/3 Front → 2/3 Side (90°) → 3/3 Top (from above) — the three axes
   the capture actually stores: front, side, top, the iPhone-cutout way: front, turn 90°, shoot from above):
     view   live camera / picked photo / empty backdrop (v8.1 guides + ghost silhouette)
       ↓ shutter or photo chosen → the frame freezes
     tap    "Tap the object to cut out" — finger tap = foreground seed
            → pastel ring + pulse at the tap, chip "Selected! Cutting out..."
     loading translucent clay card: spinner · step pips 1/4…4/4 · stage text · progress bar ·
             live elapsed seconds (0.1s ticks) · long-wait hint · Cancel (aborts, back to the tap screen)
             1/4 Loading AI...  → 2/4 Finding the object... → 3/4 Cutting it out... → 4/4 Building 3D shape...
     preview the cutout of the tapped object — "Tap again to change" · [Tap again] [Use]
       ↓ Use → next shot (or Done / auto-finish)

   The tap is REAL input to the cutout: cutoutAtTap() (tapcut.js) picks the AI-matte blob at the tap,
   or colour-grows from the tap colour when the matte missed that object / AI is offline. See tapcut.js
   for the honest limits (no SAM-level promptable segmentation on an on-device 0-won build). */

const AXES = ['front', 'side', 'top'];
const STEP_TITLES = { 1: 'Loading AI...', 2: 'Finding the object...', 3: 'Cutting it out...', 4: 'Building 3D shape...' };
// v8.7 (Andrew P0): a cutout smaller than this has no usable object — analyzeLasso's own trustMask floor is
// 24 crop px. Below it the preview's Done button is disabled and nothing is saved / passed to the next shot.
const MIN_CUT_PX = 24;

function nextFrame() {
  return new Promise((resolve) => {
    let done = false;
    const fin = () => { if (!done) { done = true; resolve(); } };
    requestAnimationFrame(() => setTimeout(fin, 0));
    setTimeout(fin, 140);
  });
}
function wait(ms) { return new Promise((r) => setTimeout(r, Math.max(0, ms))); }

export class CameraCapture {
  constructor({ onCapture, audio, onOpenChange, getBodyColor }) {
    this.onCapture = onCapture; // (views, opts) => void   views = canonical view rasters
    this.audio = audio;
    this.onOpenChange = onOpenChange;
    this.getBodyColor = getBodyColor || null;   // v9.1: current pet body clay colour for the contrast guard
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
    // v8.2 tap / loading / preview UI
    this.tapChip = document.getElementById('tap-chip');
    this.retakeBtn = document.getElementById('scan-retake');
    this.againBtn = document.getElementById('scan-again');
    this.useBtn = document.getElementById('scan-use');
    this.loadingEl = document.getElementById('scan-loading');
    this.slTitle = document.getElementById('sl-title');
    this.slStepnum = document.getElementById('sl-stepnum');
    this.slElapsed = document.getElementById('sl-elapsed');
    this.slHint = document.getElementById('sl-hint');
    this.slBar = document.getElementById('sl-bar');
    this.slBarFill = document.getElementById('sl-bar-fill');
    this.slPct = document.getElementById('sl-pct');
    this.slPips = Array.from(document.querySelectorAll('#sl-pips i'));
    this.cancelBtn = document.getElementById('scan-cancel');
    // v8.5 touch fix tools (+ Add / - Erase / Undo) in the cutout preview
    this.cutToolsEl = document.getElementById('cut-tools');
    this.cutAddBtn = document.getElementById('cut-add');
    this.cutEraseBtn = document.getElementById('cut-erase');
    this.cutUndoBtn = document.getElementById('cut-undo');
    // v8.8: photo 1 clay depth picker (Flat / Normal / Plump) + Finish (1 photo) on the front-shot preview
    this.depthPicker = document.getElementById('depth-picker');
    this.depthBtns = Array.from(document.querySelectorAll('.depth-opt'));
    this.finish1Btn = document.getElementById('scan-finish1');
    this._lastStep = '';

    this.video = document.createElement('video');
    this.video.playsInline = true;
    this.video.muted = true;
    this.video.autoplay = true;
    this.video.setAttribute('playsinline', '');

    this.open = false;
    this.mode = 'idle'; // idle | empty | live | photo
    this.stage = 'view'; // view | tap | preview | loading
    this.stream = null;
    this.photoImg = null;
    this.shots = [];       // { axis, analysis, view, label, aiCutout, tapped, method }
    this.busy = false;
    this.busyLabel = '';
    this.lastResult = null;
    this.demoIdx = 0;
    this.salience = { salient: false, color: null };
    this.W = 0; this.H = 0;
    this._raf = 0;
    // v8.2 state
    this.freeze = null;    // { canvas, w, h, fit: 'cover'|'contain' }
    this.tap = null;       // { cx, cy (canvas px), x, y (source px), t0 }
    this.pending = null;   // { axis, analysis, view, aiCutout, label, method, tap }
    this.previewCanvas = null;
    this.queue = [];       // photos picked together → tapped one after another
    this.multiMode = false;
    this.job = null;       // { id, kind: 'cut'|'finish', cancelled }
    this.jobSeq = 0;
    this._tapHint = '';
    this.loading = { active: false, step: 0, title: '', t0: 0, timer: 0, elapsed: 0, pct: null, job: null };
    // v8.5 cutout fix state
    this.brush = null;          // null | 'add' | 'erase'
    this.cutSession = null;     // { data, w, h, mask } crop-space pixels of the cutout being previewed
    this.undoStack = [];        // mask snapshots before each brush stroke
    this.cutEdits = 0;
    this.cutBaseArea = 0;
    this.cutEmpty = false;      // v8.7: true when the painted mask has no usable object (0 px / too small)
    this._stroke = null;
    this.previewRect = null;
    // v8.8 single-photo clay depth preset (saved with the toy and restored after reload) — legacy voxel path
    this.depthPreset = 'normal';
    this._failTip = '';
    // v9.0 clay match (photo 1 cutout → smooth clay prop from the 12-prop library: propId / primary / accent)
    this.clay = null;
    this.clayPickerEl = document.getElementById('clay-picker');
    this.claySaveBtn = document.getElementById('clay-save');
    this.clayEvolveBtn = document.getElementById('clay-evolve');
    this.clayPreview = new ClayPreview({ audio, onSelect: (id) => this.selectClayProp(id) });
    this._bind();
  }

  _bind() {
    this.closeBtn.addEventListener('click', () => this.close());
    this.uploadBtn.addEventListener('click', () => {
      if (!this.busy && (this.stage === 'view' || this.stage === 'tap')) this.fileInput.click();
    });
    this.fileInput.addEventListener('change', () => {
      const files = Array.from(this.fileInput.files || []);
      this.fileInput.value = '';
      if (files.length) this.handleFiles(files);
    });
    this.shutterBtn.addEventListener('click', () => this.captureShot());
    this.okBtn.addEventListener('click', () => this.finish());
    this.demoBtn.addEventListener('click', () => this.demoScan());
    this.retakeBtn.addEventListener('click', () => this.retake());
    this.againBtn.addEventListener('click', () => this.backToTap());
    this.useBtn.addEventListener('click', () => this.usePending());
    this.cancelBtn.addEventListener('click', () => this.cancelLoading());
    if (this.cutAddBtn) this.cutAddBtn.addEventListener('click', () => this._setBrush(this.brush === 'add' ? null : 'add'));
    if (this.cutEraseBtn) this.cutEraseBtn.addEventListener('click', () => this._setBrush(this.brush === 'erase' ? null : 'erase'));
    if (this.cutUndoBtn) this.cutUndoBtn.addEventListener('click', () => this.undoCut());
    for (const b of this.depthBtns) b.addEventListener('click', () => this.setDepthPreset(b.dataset.depth));
    if (this.finish1Btn) this.finish1Btn.addEventListener('click', () => this.finishOnePhoto());
    // v9.0 clay picker actions
    if (this.claySaveBtn) this.claySaveBtn.addEventListener('click', () => this.clayFinish('save'));
    if (this.clayEvolveBtn) this.clayEvolveBtn.addEventListener('click', () => this.clayFinish('evolve'));
    this.canvas.addEventListener('pointerdown', (e) => this._onPointerDown(e));
    this.canvas.addEventListener('pointermove', (e) => this._onPointerMove(e));
    window.addEventListener('pointerup', (e) => this._onPointerUp(e));
    window.addEventListener('pointercancel', (e) => this._onPointerUp(e));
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
    this._abortJob();
    this._endLoading();
    this._hideChip();
    this.shots = [];
    this.busy = false;
    this.photoImg = null;
    this.mode = 'empty';
    this.stage = 'view';
    this.freeze = null;
    this.tap = null;
    this.pending = null;
    this.previewCanvas = null;
    this.queue = [];
    this.multiMode = false;
    this._tapHint = '';
    this.lastResult = null;
    this.demoIdx = 0;
    this.depthPreset = 'normal';
    this._failTip = '';
    this._lastStep = '';
    this.clay = null;
    this.clayPreview.hide();
    this._resetCutState();
    this._syncUI();
    this.onOpenChange && this.onOpenChange(true);
    this._loopStart();
    this._tryLive();
  }

  async _tryLive() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      this._setMode(this.mode === 'photo' ? 'photo' : 'empty');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' } }, audio: false,
      });
      if (!this.open || this.stage !== 'view' || this.mode === 'photo') {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      this.stream = stream;
      this.video.srcObject = stream;
      try { await this.video.play(); } catch (e) { /* ignore */ }
      if (this.open && this.stage === 'view' && this.mode !== 'photo') this._setMode('live');
    } catch (err) {
      if (this.open && this.stage === 'view' && this.mode !== 'photo') this._setMode('empty');
    }
  }

  _setMode(mode) {
    this.mode = mode;
    this.overlay.dataset.mode = mode;
    this._syncUI();
  }

  _stopStream() {
    if (this.stream) {
      this.stream.getTracks().forEach((t) => t.stop());
      this.stream = null;
    }
    this.video.srcObject = null;
  }

  _abortJob() {
    if (this.job) { this.job.cancelled = true; this.job = null; }
    this.busy = false;
  }

  close() {
    if (!this.open) return;
    this.open = false;
    this._abortJob();
    this._endLoading();
    this._hideChip();
    this._stopStream();
    if (this._raf) cancelAnimationFrame(this._raf);
    this._raf = 0;
    this.overlay.classList.add('hidden');
    document.body.classList.remove('camera-open');
    this.shots = [];
    this.photoImg = null;
    this.mode = 'idle';
    this.stage = 'view';
    this.freeze = null;
    this.tap = null;
    this.pending = null;
    this.previewCanvas = null;
    this.queue = [];
    this.multiMode = false;
    this._tapHint = '';
    this.clay = null;
    this.clayPreview.hide();
    this._resetCutState();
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
    if (!this.open || !files.length || this.busy) return;
    this._stopStream();
    const load = (file) => new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('decode failed')); };
      img.src = url;
    });
    (async () => {
      const imgs = [];
      for (const f of files) {
        if (!this.open) return;
        try { imgs.push(await load(f)); } catch (e) { /* skip unreadable file */ }
      }
      if (!imgs.length || !this.open || this.busy) return;
      // v8.2: every picked photo goes straight to the tap screen (tap the object to cut out).
      // 2–3 photos at once are queued: tap → preview → Use, then the next photo opens.
      this.multiMode = imgs.length >= 2;
      this.queue = imgs.slice(1);
      this.photoImg = imgs[0];
      this._setMode('photo');
      this._beginTap(this._snapshot(imgs[0]), 'contain');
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
    const k = W / Math.max(1, window.innerWidth);

    // v8.2 frozen-frame stages
    if (this.stage === 'tap' || this.stage === 'loading') {
      const dim = this.stage === 'loading' ? 0.44 : 0.07;
      if (!this._drawFreeze(ctx, W, H, dim)) { ctx.fillStyle = '#171512'; ctx.fillRect(0, 0, W, H); }
      if (this.stage === 'tap' && this.tap) this._drawTapRing(ctx, k);
      return;
    }
    if (this.stage === 'preview') {
      this._drawPreview(ctx, W, H, k);
      return;
    }

    // ---- view stage: live viewfinder / chosen photo / empty backdrop (v8.1)
    const has = this._drawSource(ctx, W, H, true);
    ctx.save();
    if (!has) {
      // empty state backdrop: soft vignette + faint guide circle
      const g = ctx.createRadialGradient(W / 2, H / 2, 10, W / 2, H / 2, Math.max(W, H) * 0.7);
      g.addColorStop(0, 'rgba(60,54,46,0.9)');
      g.addColorStop(1, 'rgba(22,20,17,0.98)');
      ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
    }
    // guide: ghost silhouette of the previous shot (stage >= 1) or a first-shot framing ellipse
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
    // v8.6: the 3rd shot is TOP (looking straight down). The side silhouette is not a useful overlay
    // for a top-down shot, so only the first step shows the ghost and the 3rd shows the plain ring.
    if (this.shots.length === 0) {
      drawRing(gR, 1);
    } else if (this.shots.length < 3) {
      // ghost silhouette of the previous shot inside the circle + thin ring so the next angle lines up
      const ghost = this.shots.length === 1 ? this._ghostOf(this.shots[0]) : null;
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
  }

  /* ------------------------------------------------ v8.2 frozen frame / tap ring / preview */
  _freezeRect(W, H) {
    const f = this.freeze;
    const s = f.fit === 'cover' ? Math.max(W / f.w, H / f.h) : Math.min(W / f.w, H / f.h);
    const dw = f.w * s, dh = f.h * s;
    return { dx: (W - dw) / 2, dy: (H - dh) / 2, dw, dh };
  }

  _canvasToSource(cx, cy) {
    const f = this.freeze;
    if (!f) return null;
    const r = this._freezeRect(this.canvas.width, this.canvas.height);
    const u = (cx - r.dx) / r.dw, v = (cy - r.dy) / r.dh;
    if (u < 0 || u > 1 || v < 0 || v > 1) return null; // letterbox margin of a contained photo
    return { x: clamp(u * f.w, 0, f.w - 1), y: clamp(v * f.h, 0, f.h - 1) };
  }

  _drawFreeze(ctx, W, H, dim) {
    const f = this.freeze;
    if (!f) return false;
    const r = this._freezeRect(W, H);
    ctx.fillStyle = '#171512'; ctx.fillRect(0, 0, W, H);
    ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(f.canvas, r.dx, r.dy, r.dw, r.dh);
    if (dim > 0) { ctx.fillStyle = `rgba(18,16,13,${dim})`; ctx.fillRect(0, 0, W, H); }
    return true;
  }

  _drawTapRing(ctx, k) {
    const tap = this.tap;
    if (!tap) return;
    const age = (performance.now() - tap.t0) / 1000;
    const R = 46 * k;
    ctx.save();
    // expanding pastel-amber pulse rings
    for (let i = 0; i < 2; i++) {
      const p = ((age * 0.9 + i * 0.5) % 1);
      const rad = R * (0.82 + p * 0.9);
      ctx.beginPath(); ctx.arc(tap.cx, tap.cy, rad, 0, Math.PI * 2);
      ctx.strokeStyle = `rgba(255, 214, 140, ${(1 - p) * 0.55})`;
      ctx.lineWidth = 3 * k; ctx.stroke();
    }
    // translucent amber-cream disc
    const g = ctx.createRadialGradient(tap.cx, tap.cy, R * 0.1, tap.cx, tap.cy, R);
    g.addColorStop(0, 'rgba(255, 242, 210, 0.45)');
    g.addColorStop(0.7, 'rgba(255, 224, 170, 0.28)');
    g.addColorStop(1, 'rgba(255, 214, 140, 0.12)');
    ctx.beginPath(); ctx.arc(tap.cx, tap.cy, R, 0, Math.PI * 2); ctx.fillStyle = g; ctx.fill();
    // crisp ring + dashed inner ring + centre dot
    ctx.beginPath(); ctx.arc(tap.cx, tap.cy, R, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(255, 238, 204, 0.97)'; ctx.lineWidth = 5 * k; ctx.stroke();
    ctx.beginPath(); ctx.arc(tap.cx, tap.cy, R * 0.62, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(255, 214, 140, 0.78)'; ctx.lineWidth = 2 * k; ctx.setLineDash([7 * k, 7 * k]); ctx.stroke(); ctx.setLineDash([]);
    ctx.beginPath(); ctx.arc(tap.cx, tap.cy, 5.5 * k, 0, Math.PI * 2); ctx.fillStyle = 'rgba(255,250,240,0.98)'; ctx.fill();
    ctx.restore();
  }

  _drawPreview(ctx, W, H, k) {
    ctx.fillStyle = '#1c1915'; ctx.fillRect(0, 0, W, H);
    const cyMid = H * 0.44;
    const g = ctx.createRadialGradient(W / 2, cyMid, 10, W / 2, cyMid, Math.max(W, H) * 0.62);
    g.addColorStop(0, 'rgba(78,68,55,0.88)'); g.addColorStop(1, 'rgba(20,18,15,1)');
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
    const cv = this.previewCanvas;
    if (!cv) return;
    const maxW = W * 0.70, maxH = H * 0.50;
    const s = Math.min(maxW / cv.width, maxH / cv.height);
    const dw = cv.width * s, dh = cv.height * s, dx = (W - dw) / 2, dy = cyMid - dh / 2;
    this.previewRect = { dx, dy, dw, dh };
    // pastel glow disc behind the cut-out object
    const gr = Math.max(dw, dh) * 0.66;
    const glow = ctx.createRadialGradient(W / 2, cyMid, gr * 0.2, W / 2, cyMid, gr);
    glow.addColorStop(0, 'rgba(255, 236, 200, 0.24)'); glow.addColorStop(1, 'rgba(255, 236, 200, 0)');
    ctx.beginPath(); ctx.arc(W / 2, cyMid, gr, 0, Math.PI * 2); ctx.fillStyle = glow; ctx.fill();
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.45)'; ctx.shadowBlur = 26 * k; ctx.shadowOffsetY = 10 * k;
    ctx.drawImage(cv, dx, dy, dw, dh);
    ctx.restore();
  }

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

  /* ------------------------------------------------ view stage: take a photo → freeze → tap */
  captureShot() {
    if (this.stage !== 'view' || !this._sourceReady() || this.busy || this.shots.length >= 3) return;
    this.audio.unlock && this.audio.unlock();
    const live = this.mode === 'live';
    const cv = live ? this._snapshotLive() : this._snapshot(this.photoImg);
    if (!cv || cv.width < 24 || cv.height < 24) return;
    this._beginTap(cv, live ? 'cover' : 'contain');
  }

  _beginTap(frameCanvas, fit) {
    this.freeze = { canvas: frameCanvas, w: frameCanvas.width, h: frameCanvas.height, fit };
    this.tap = null;
    this.pending = null;
    this.previewCanvas = null;
    this._tapHint = '';
    this._hideChip();
    this.stage = 'tap';
    this.busy = false;
    this._resetCutState();
    this.audio.play && this.audio.play('snap');
    this._syncUI();
  }

  _onPointerDown(e) {
    if (!this.open) return;
    if (this.stage === 'preview' && !this.busy) {
      e.preventDefault();
      // v8.5: with + Add / - Erase chosen, a drag on the picture paints the cutout edge; otherwise the
      // Re-tap button (or the preview tip) is the way to pick another object — no accidental exits.
      if (this.brush) this._beginStroke(e);
      return;
    }
    if (this.stage !== 'tap' || this.busy || !this.freeze) return;
    e.preventDefault();
    const rect = this.canvas.getBoundingClientRect();
    const cssX = e.clientX - rect.left, cssY = e.clientY - rect.top;
    const cx = cssX * (this.canvas.width / Math.max(1, rect.width));
    const cy = cssY * (this.canvas.height / Math.max(1, rect.height));
    const src = this._canvasToSource(cx, cy);
    if (!src) return;
    this.tap = { cx, cy, x: src.x, y: src.y, t0: performance.now() };
    this._showChip(cssX, cssY);
    this._setGuideTip('Selected! Cutting out...');
    this.audio.play && this.audio.play('snap');
    this._runTapJob(this.freeze, this.tap);
  }

  /* ------------------------------------------------ v8.5 cutout fix: + Add / - Erase brush · Undo · Re-tap */
  _resetCutState() {
    this.brush = null;
    this.undoStack = [];
    this.cutEdits = 0;
    this.cutBaseArea = 0;
    this.cutEmpty = false;
    this._stroke = null;
    this.cutSession = null;
    this.previewRect = null;
    this._syncCutUI();
  }

  /* ------------------------------------------------ v8.7 empty-cutout guard (Andrew P0) */
  _maskPx(mask) {
    if (!mask) return 0;
    let n = 0;
    for (let i = 0; i < mask.length; i++) if (mask[i]) n++;
    return n;
  }

  /** true only when the cutout being previewed still holds a real object (mask area + a valid view) */
  _cutHasObject() {
    const p = this.pending;
    if (!p || !p.view) return false;
    const S = this.cutSession;
    if (S && S.mask && this._maskPx(S.mask) < MIN_CUT_PX) return false;
    return true;
  }

  _setBrush(mode) {
    if (this.stage !== 'preview' || this.busy) return;
    this.brush = mode;
    this.audio.play && this.audio.play('pop');
    this._syncCutUI();
    this._updateGuide();
  }

  _syncCutUI() {
    const can = this.stage === 'preview' && !this.busy && !!this.cutSession;
    if (this.cutAddBtn) {
      this.cutAddBtn.classList.toggle('active', this.brush === 'add');
      this.cutAddBtn.setAttribute('aria-pressed', this.brush === 'add' ? 'true' : 'false');
    }
    if (this.cutEraseBtn) {
      this.cutEraseBtn.classList.toggle('active', this.brush === 'erase');
      this.cutEraseBtn.setAttribute('aria-pressed', this.brush === 'erase' ? 'true' : 'false');
    }
    if (this.cutUndoBtn) this.cutUndoBtn.disabled = !(can && this.undoStack.length > 0);
    // v8.7: Done on the cutout preview is disabled while the mask is empty / too small
    if (this.useBtn) {
      const empty = this.stage === 'preview' && !this._cutHasObject();
      this.useBtn.disabled = empty;
      this.useBtn.setAttribute('aria-disabled', empty ? 'true' : 'false');
      this.useBtn.classList.toggle('disabled', empty);
    }
    // v8.8: single-photo depth picker (only on the 1/3 · Front preview) + Finish (1 photo)
    this._syncDepthUI();
    if (this.cutToolsEl) this.cutToolsEl.dataset.brush = this.brush || 'none';
    if (this.canvas) this.canvas.style.cursor = (this.stage === 'preview' && this.brush) ? 'crosshair' : '';
  }

  /** v8.8: depth choice (easy English: Flat / Normal / Plump) shown just for the first-photo preview */
  setDepthPreset(name) {
    const next = ['flat', 'normal', 'plump'].includes(name) ? name : 'normal';
    if (this.busy) return;
    if (next !== this.depthPreset) {
      this.depthPreset = next;
      this.audio.play && this.audio.play('pop');
    }
    this._syncDepthUI();
  }

  _syncDepthUI() {
    const first = this.stage === 'preview' && this.shots.length === 0;
    const clayFlow = first && !!this.clay;
    if (this.overlay) {
      this.overlay.dataset.first = first ? '1' : '0';
      // v9.0: the 1-photo cutout preview now runs the clay library flow; the legacy voxel depth picker stays in code
      this.overlay.dataset.flow = clayFlow ? 'clay' : 'legacy';
    }
    if (!clayFlow && this.clayPreview && this.clayPreview.visible) this.clayPreview.hide();
    if (this.depthPicker) this.depthPicker.classList.toggle('show', first && !clayFlow);
    for (const b of this.depthBtns) {
      const on = b.dataset.depth === this.depthPreset;
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
      b.classList.toggle('on', on);
    }
    if (this.finish1Btn) {
      const empty = first && !this._cutHasObject();
      this.finish1Btn.disabled = empty;
      this.finish1Btn.setAttribute('aria-disabled', empty ? 'true' : 'false');
      this.finish1Btn.classList.toggle('disabled', empty);
    }
  }

  /* ------------------------------------------------ v9.0 clay match: 1-photo cutout → smooth clay prop */
  _matchFromCanvas(cv) {
    if (!cv || cv.width < 2 || cv.height < 2) return null;
    try {
      const ctx = cv.getContext('2d', { willReadFrequently: true });
      const img = ctx.getImageData(0, 0, cv.width, cv.height);
      return matchClay({ data: img.data, width: cv.width, height: cv.height });
    } catch (e) { return null; }
  }

  _defaultClayMatch() {
    return {
      propId: 'mug', name: 'Mug', primary: CLAY_PROPS.mug.defaults.primary, accent: CLAY_PROPS.mug.defaults.accent,
      confidence: 0, features3: null, ranking: [], palette: { accentSource: 'default' }, features: null,
    };
  }

  _initClayMatch(analysis) {
    let m = this._matchFromCanvas(analysis && analysis.cutoutCanvas) || this._matchFromCanvas(this.previewCanvas);
    if (!m) m = this._defaultClayMatch();
    // v9.1 (Mash): if the matched primary is too close to the pet's current body clay colour, nudge its
    // lightness/saturation away so the fused prop does not melt into the body.
    const bodyColor = this.getBodyColor ? this.getBodyColor() : null;
    const contrast = ensureBodyContrast(m.primary, bodyColor);
    const primary = contrast.adjusted ? contrast.hex : m.primary;
    this.clay = {
      propId: m.propId, recommended: m.propId, userPicked: false,
      primary, accent: m.accent, rawPrimary: m.primary, contrast, scale: 1,
      confidence: m.confidence, lowConfidence: m.confidence < LOW_CONFIDENCE,
      features: m.features3 || null,
      ranking: (m.ranking || []).slice(0, 4).map((r) => ({ id: r.id, distance: r.distance })),
      accentSource: m.palette ? m.palette.accentSource : null,
      cutSize: m.features && m.features.bbox ? { w: m.features.bbox.w, h: m.features.bbox.h } : null,
    };
    if (this.clayPreview) {
      this.clayPreview.show({
        propId: this.clay.propId, primary: this.clay.primary, accent: this.clay.accent,
        recommended: this.clay.recommended, confidence: this.clay.confidence, userPicked: false,
      });
    }
  }

  _refreshClayMatch(analysis) {
    if (!this.clay || !analysis) return;
    const m = this._matchFromCanvas(analysis.cutoutCanvas || this.previewCanvas);
    if (!m) return;
    const bodyColor = this.getBodyColor ? this.getBodyColor() : null;
    const contrast = ensureBodyContrast(m.primary, bodyColor);
    this.clay.rawPrimary = m.primary;
    this.clay.primary = contrast.adjusted ? contrast.hex : m.primary;
    this.clay.contrast = contrast;
    this.clay.accent = m.accent;
    this.clay.features = m.features3 || null;
    this.clay.ranking = (m.ranking || []).slice(0, 4).map((r) => ({ id: r.id, distance: r.distance }));
    this.clay.confidence = m.confidence; this.clay.lowConfidence = m.confidence < LOW_CONFIDENCE;
    this.clay.accentSource = m.palette ? m.palette.accentSource : null;
    this.clay.recommended = m.propId;
    if (!this.clay.userPicked) this.clay.propId = m.propId;
    if (this.clayPreview) {
      this.clayPreview.setMatch({ recommended: this.clay.recommended, confidence: this.clay.confidence, userPicked: !!this.clay.userPicked });
      this.clayPreview.setProp(this.clay.propId, this.clay.primary, this.clay.accent, { animate: false });
    }
  }

  /** user tapped one of the 12 shape pills → swap the 3D clay preview instantly */
  selectClayProp(id) {
    if (!this.clay || !CLAY_PROPS[id] || this.busy || this.stage !== 'preview') return;
    if (id === this.clay.propId) return;
    this.clay.propId = id;
    this.clay.userPicked = true;
    if (this.clayPreview) {
      this.clayPreview.setMatch({ recommended: this.clay.recommended, confidence: this.clay.confidence, userPicked: true });
      this.clayPreview.setProp(id, this.clay.primary, this.clay.accent, { animate: true });
    }
    this._updateGuide();
  }

  /** Save clay item (place it in the room) · Evolve with this (absorb & fuse into the pet) */
  clayFinish(mode) {
    if (!this.clay || this.busy || this.stage !== 'preview') return;
    if (!this._cutHasObject()) {
      this.cutEmpty = true;
      this.audio.play && this.audio.play('nope');
      return;
    }
    const meta = CLAY_PROPS[this.clay.propId] || { name: 'Clay item' };
    const payload = {
      propId: this.clay.propId, primaryColor: this.clay.primary, accentColor: this.clay.accent,
      scale: this.clay.scale || 1, recommended: this.clay.recommended, mode: mode === 'evolve' ? 'evolve' : 'save',
      label: meta.name, features: this.clay.features,
    };
    this.lastResult = { nViews: 1, axes: ['front'], source: 'clay', clay: payload };
    this.busy = true;
    if (this.clayPreview) this.clayPreview.setDisabled(true);
    let built = false;
    try {
      built = this.onCapture ? this.onCapture(null, { clay: payload, nViews: 1, source: 'clay', label: meta.name }) !== false : false;
    } catch (e) { console.warn('[nameless-pet] clay onCapture failed', e); built = false; }
    this.busy = false;
    if (this.clayPreview) this.clayPreview.setDisabled(false);
    if (!built) {
      this._failTip = 'Could not save it. Try again';
      this._syncUI();
      return;
    }
    this.audio.play && this.audio.play('chime');
    this.close();
  }

  _eventCanvasXY(e) {
    const rect = this.canvas.getBoundingClientRect();
    const cssX = e.clientX - rect.left, cssY = e.clientY - rect.top;
    return { cssX, cssY, cx: cssX * (this.canvas.width / Math.max(1, rect.width)), cy: cssY * (this.canvas.height / Math.max(1, rect.height)) };
  }

  _beginStroke(e) {
    if (!this.cutSession || !this.previewRect) return;
    const p = this._eventCanvasXY(e);
    const r = this.previewRect;
    if (p.cx < r.dx || p.cx > r.dx + r.dw || p.cy < r.dy || p.cy > r.dy + r.dh) return;
    this._stroke = { before: new Uint8Array(this.cutSession.mask), changed: false };
    try { this.canvas.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    this._applyBrushAt(p.cx, p.cy);
  }

  _onPointerMove(e) {
    if (!this.open || !this._stroke || this.stage !== 'preview' || !this.brush) return;
    e.preventDefault();
    const p = this._eventCanvasXY(e);
    this._applyBrushAt(p.cx, p.cy);
  }

  _onPointerUp() {
    if (!this._stroke) return;
    const st = this._stroke;
    this._stroke = null;
    if (!st.changed) return;
    this.undoStack.push(st.before);
    if (this.undoStack.length > 16) this.undoStack.shift();
    this.cutEdits += 1;
    this._reanalyzeCut();
    this._syncCutUI();
    this._updateGuide();
  }

  _applyBrushAt(cx, cy) {
    const S = this.cutSession, r = this.previewRect;
    if (!S || !r || !r.dw || !r.dh) return;
    const u = (cx - r.dx) / r.dw, v = (cy - r.dy) / r.dh;
    if (u < 0 || u > 1 || v < 0 || v > 1) return;
    const mx = u * S.w, my = v * S.h;
    const k = this.canvas.width / Math.max(1, window.innerWidth);
    // constant finger-sized brush on screen (≈22 css px radius), converted into the crop-space mask
    const rad = clamp(22 * S.w * k / r.dw, 5, 60);
    const val = this.brush === 'add' ? 1 : 0;
    const x0 = Math.max(0, Math.floor(mx - rad)), x1 = Math.min(S.w - 1, Math.ceil(mx + rad));
    const y0 = Math.max(0, Math.floor(my - rad)), y1 = Math.min(S.h - 1, Math.ceil(my + rad));
    const r2 = rad * rad;
    let touched = false;
    for (let y = y0; y <= y1; y++) {
      const dy = y - my;
      for (let x = x0; x <= x1; x++) {
        const dx = x - mx;
        if (dx * dx + dy * dy > r2) continue;
        const i = y * S.w + x;
        if (S.mask[i] !== val) { S.mask[i] = val; touched = true; }
      }
    }
    if (touched) {
      if (this._stroke) this._stroke.changed = true;
      const out = redrawCutout(S);
      if (out) {
        this.previewCanvas = out.cutoutCanvas;
        if (this.pending && this.pending.analysis) this.pending.analysis.cutoutCanvas = out.cutoutCanvas;
      }
    }
  }

  /** re-run the 3D analysis on the brush-edited mask so Done builds the corrected shape */
  _reanalyzeCut() {
    const p = this.pending, S = this.cutSession;
    if (!p || !S || !this.freeze) return;
    const out = redrawCutout(S);
    if (!out) return;
    const frame = this.freeze.canvas;
    const W = frame.width, H = frame.height;
    const poly = [[2, 2], [W - 2, 2], [W - 2, H - 2], [2, H - 2]];
    // v8.7: an erased-empty mask (0 px / under MIN_CUT_PX) is never re-analysed or kept as a view —
    // the old view is dropped (not carried over) and Done stays disabled until something is drawn back.
    if ((out.area || 0) < MIN_CUT_PX) {
      this.cutEmpty = true;
      this.pending = { ...p, view: null, rawView: null, empty: true, edited: true, edits: this.cutEdits };
      this.previewCanvas = out.cutoutCanvas;
      if (this.brush === 'erase') this.brush = 'add';   // Done is off → invite drawing the object back
      this._syncCutUI();
      this._updateGuide();
      return;
    }
    let analysis = null;
    try { analysis = analyzeLasso(frame, poly, { maskCanvas: out.maskCanvas, trustMask: true }); } catch (e) { analysis = null; }
    if (!analysis) {
      this.cutEmpty = true;
      this.pending = { ...p, view: null, rawView: null, empty: true, edited: true, edits: this.cutEdits };
      this.previewCanvas = out.cutoutCanvas;
      if (this.brush === 'erase') this.brush = 'add';
      this._syncCutUI();
      this._updateGuide();
      return;
    }
    const prev = p.analysis || {};
    analysis.cutoutMode = prev.cutoutMode || 'ai';
    analysis.aiCutout = !!prev.aiCutout;
    analysis.aiLabel = prev.aiLabel; analysis.aiTemplate = prev.aiTemplate;
    analysis.tapSeeded = true;
    const prevInfo = (prev.tap && prev.tap.info) ? prev.tap.info : {};
    analysis.tap = {
      x: prev.tap ? prev.tap.x : 0, y: prev.tap ? prev.tap.y : 0,
      method: prev.tap ? prev.tap.method : (p.method || 'brush'),
      info: { ...prevInfo, area: out.area, edited: true, edits: this.cutEdits, baseArea: this.cutBaseArea || prevInfo.baseArea || out.area },
    };
    analysis.cutoutCanvas = out.cutoutCanvas;
    let rawView = null, view = null;
    try { rawView = viewFromAnalysis(analysis, p.axis); view = rawView ? normalizeView(rawView) : null; } catch (e) { rawView = null; view = null; }
    this.cutEmpty = !view;
    this.pending = { ...p, analysis, view, rawView, edited: true, edits: this.cutEdits };
    this.previewCanvas = out.cutoutCanvas;
    if (this.shots.length === 0 && this.clay) this._refreshClayMatch(analysis);
    this._syncCutUI();
    this._updateGuide();
  }

  undoCut() {
    if (this.busy || this.stage !== 'preview' || !this.cutSession || !this.undoStack.length) return;
    const before = this.undoStack.pop();
    this.cutSession.mask.set(before);
    this._reanalyzeCut();
    this.audio.play && this.audio.play('pop');
    this._syncCutUI();
    this._updateGuide();
  }

  _showChip(cssX, cssY) {
    if (!this.tapChip) return;
    this.tapChip.textContent = 'Selected! Cutting out...';
    const x = clamp(cssX, 96, window.innerWidth - 96);
    const y = clamp(cssY, 168, window.innerHeight - 96);
    this.tapChip.style.left = x + 'px';
    this.tapChip.style.top = y + 'px';
    this.tapChip.classList.add('show');
  }

  _hideChip() { if (this.tapChip) this.tapChip.classList.remove('show'); }

  _newJob(kind) {
    const job = { id: ++this.jobSeq, kind, cancelled: false };
    this.job = job;
    return job;
  }

  _isCancelled(job) {
    return () => (!this.open || !this.job || this.job !== job || job.cancelled === true);
  }

  async _runTapJob(freeze, tap) {
    const job = this._newJob('cut');
    const isCancelled = this._isCancelled(job);
    this.busy = true;
    this._failTip = '';
    // keep the ring + chip on screen for a short beat so the tap lands visually before the card appears
    await wait(760 - (performance.now() - tap.t0));
    if (isCancelled()) return;
    this._hideChip();
    this.stage = 'loading';
    this._beginLoading(job, 1);
    this._syncUI();
    await nextFrame();

    const frame = freeze.canvas;
    const W = frame.width, H = frame.height;
    const poly = [[2, 2], [W - 2, 2], [W - 2, H - 2], [2, H - 2]];
    const seed = { x: tap.x, y: tap.y };
    const axis = AXES[this.shots.length] || 'top';

    // ---- 1/4 Loading AI... (engine + matte model, on-device; bar follows the real download %)
    let res = null;
    try { res = await analyzeWithAI(frame, poly, analyzeLasso, { isCancelled, skipLabel: true }); } catch (e) { res = null; }
    if (isCancelled()) return;
    // debug hook (verification): the raw on-device AI matte of the last tap job
    this.lastAi = res ? { maskCanvas: res.maskCanvas || null, label: res.label || null, cutout: res.cutout || null } : null;

    // ---- 2/4 Finding the object... (AI matte blob at the tap, or colour region grown from the tap)
    this._setLoadingStep(job, 2);
    await nextFrame();
    let sel = null;
    try {
      if (res && res.maskCanvas) sel = cutoutAtTap(frame, poly, res.maskCanvas, seed);
      else sel = cutoutAtTap(frame, poly, null, seed);
    } catch (e) { sel = null; }
    if (isCancelled()) return;

    // ---- 3/4 Cutting it out... (silhouette, colours, canonical view)
    this._setLoadingStep(job, 3);
    await nextFrame();
    let analysis = null;
    let aiCutout = false;
    try {
      if (sel && sel.maskCanvas) {
        analysis = analyzeLasso(frame, poly, { maskCanvas: sel.maskCanvas, trustMask: true });
        if (analysis) {
          analysis.cutoutMode = (sel.method === 'ai-component' || sel.method === 'ai-component+near' || sel.method === 'ai-split') ? 'ai'
            : (sel.method === 'tap-color' ? 'tap-color' : 'canvas-fallback');
          analysis.aiCutout = analysis.cutoutMode === 'ai';
          aiCutout = analysis.aiCutout;
        }
      }
      if (!analysis) {
        // last resort (AI offline and the tap colour grow spilled): v8.1 colour cutout over a tap-centred
        // window, so even this fallback still depends on where the finger tapped
        const rr = Math.max(36, Math.min(W, H) * 0.30);
        const ccx = clamp(tap.x, rr, Math.max(rr + 1, W - rr));
        const ccy = clamp(tap.y, rr, Math.max(rr + 1, H - rr));
        const win = [];
        for (let q = 0; q < 24; q++) {
          const a = (q / 24) * Math.PI * 2;
          win.push([clamp(ccx + Math.cos(a) * rr, 1, W - 1), clamp(ccy + Math.sin(a) * rr, 1, H - 1)]);
        }
        analysis = analyzeLasso(frame, win);
        if (analysis) { analysis.cutoutMode = 'canvas-fallback'; analysis.aiCutout = false; aiCutout = false; }
      }
      if (analysis) {
        analysis.tapSeeded = true;
        analysis.tap = {
          x: Math.round(tap.x), y: Math.round(tap.y),
          method: sel ? sel.method : 'fallback', info: sel ? sel.info : null,
        };
      }
    } catch (e) { analysis = null; }
    // v8.7: keep the RAW view (source pixels) for the common-scale 3D reconstruction, and the normalized
    // one only as the quick non-empty check + the next-shot ghost silhouette.
    let rawView = null, view = null;
    if (analysis) {
      try { rawView = viewFromAnalysis(analysis, axis); view = rawView ? normalizeView(rawView) : null; } catch (e) { rawView = null; view = null; }
    }
    // name only the tapped object (tight crop of the tap-selected silhouette) — full-frame label was wrong
    // when another object dominated the photo
    let label = (res && res.label) || null;
    let template = (res && res.template) || null;
    if (sel && sel.maskCanvas && res && res.maskCanvas) {
      try {
        const cl = await classifyTapObject(frame, poly, sel.maskCanvas, { isCancelled });
        if (cl && cl.label) { label = cl.label; template = cl.template || null; }
      } catch (e) { /* keep the matte-only result */ }
    }
    if (isCancelled()) return;
    if (analysis) {
      if (label) { analysis.aiLabel = label; analysis.aiTemplate = template; }
    }

    this._endLoading();
    this.busy = false;
    this.job = null;
    if (!view) {
      this.stage = 'tap';
      this.tap = null;
      this.pending = null;
      this._tapHint = 'Could not find it. Tap the object again';
      this._syncUI();
      return;
    }
    this.pending = {
      axis, analysis, view, rawView, empty: !view, aiCutout, label: label || null,
      method: sel ? sel.method : 'fallback',
      tap: { cx: tap.cx, cy: tap.cy, x: tap.x, y: tap.y },
    };
    this.cutEmpty = !view;
    // v8.5: keep the crop-space mask session so + Add / - Erase / Undo can edit the same cutout
    this.cutSession = (sel && sel.session) ? sel.session : null;
    this.undoStack = [];
    this.cutEdits = 0;
    this.cutBaseArea = sel ? sel.area : 0;
    this.brush = null;
    this._stroke = null;
    if (sel && sel.cutoutCanvas) analysis.cutoutCanvas = sel.cutoutCanvas;
    if (analysis && analysis.tap && analysis.tap.info) {
      analysis.tap.info.baseArea = this.cutBaseArea;
      analysis.tap.info.edited = false;
    }
    this._syncCutUI();
    this._buildPreviewCanvas(analysis);
    // v9.0: the first-photo cutout goes straight into the clay match (12-prop library + 2 clay colours)
    if (this.shots.length === 0) this._initClayMatch(analysis);
    this.stage = 'preview';
    this.audio.play && this.audio.play('pop');
    this._syncUI();
  }

  _buildPreviewCanvas(analysis) {
    // v8.5: tapcut already rendered the soft feathered / decontaminated RGBA cutout — use it directly
    if (analysis && analysis.cutoutCanvas) { this.previewCanvas = analysis.cutoutCanvas; return; }
    const cc = analysis && analysis.cropCanvas, mc = analysis && analysis.maskCanvas;
    if (!cc || !mc) { this.previewCanvas = null; return; }
    // cropCanvas is the 2× up-scaled photo texture; maskCanvas is the 1× silhouette (white on black).
    // Multiply the texture alpha by the mask so only the cut-out object shows in the preview.
    const W = cc.width, H = cc.height;
    const cv = document.createElement('canvas');
    cv.width = W; cv.height = H;
    const ctx = cv.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(cc, 0, 0);
    const img = ctx.getImageData(0, 0, W, H);
    const mcv = document.createElement('canvas');
    mcv.width = mc.width; mcv.height = mc.height;
    const mctx = mcv.getContext('2d', { willReadFrequently: true });
    mctx.drawImage(mc, 0, 0);
    const mdata = mctx.getImageData(0, 0, mc.width, mc.height).data;
    const mw = mc.width, mh = mc.height;
    for (let y = 0; y < H; y++) {
      const my = Math.min(mh - 1, (y * mh / H) | 0);
      for (let x = 0; x < W; x++) {
        const mx = Math.min(mw - 1, (x * mw / W) | 0);
        const m = mdata[(my * mw + mx) * 4];
        const k = (y * W + x) * 4;
        img.data[k + 3] = m;
      }
    }
    ctx.putImageData(img, 0, 0);
    this.previewCanvas = cv;
  }

  /* ------------------------------------------------ preview: [Tap again] [Use] */
  backToTap() {
    if (this.busy || !this.freeze) return;
    this.pending = null;
    this.tap = null;
    this.previewCanvas = null;
    this._tapHint = '';
    this._hideChip();
    this.clay = null;
    if (this.clayPreview) this.clayPreview.hide();
    this._resetCutState();
    this.stage = 'tap';
    this._syncUI();
  }

  usePending() {
    if (!this.pending || this.busy || this.stage !== 'preview') return;
    // v8.7 (Andrew P0): last check before a shot is saved / the flow moves on to Side / Top — a blank or
    // too-small mask can never pass (the Done button is disabled too, this blocks a stale click / key).
    if (!this._cutHasObject()) {
      this.cutEmpty = true;
      this.pending = { ...this.pending, view: null, rawView: null, empty: true };
      this._syncCutUI();
      this._updateGuide();
      this.audio.play && this.audio.play('nope');
      return;
    }
    const p = this.pending;
    this.shots.push({
      axis: p.axis, analysis: p.analysis, view: p.view, rawView: p.rawView, aiCutout: p.aiCutout, label: p.label,
      tapped: true, method: p.method, depthPreset: this.depthPreset,
    });
    this.cutEmpty = false;
    this.pending = null;
    this.freeze = null;
    this.tap = null;
    this.previewCanvas = null;
    this._hideChip();
    this.clay = null;
    if (this.clayPreview) this.clayPreview.hide();
    this._resetCutState();
    this.audio.play && this.audio.play('pop');

    if (this.queue.length) {
      // 2–3 photos picked together: open the next photo straight on the tap screen
      const img = this.queue.shift();
      this.photoImg = img;
      this._setMode('photo');
      this._beginTap(this._snapshot(img), 'contain');
      return;
    }
    this.photoImg = null;
    if (this.stream) this.mode = 'live'; else this.mode = 'empty';
    this.overlay.dataset.mode = this.mode;
    if (this.shots.length >= 3 || this.multiMode) {
      this.multiMode = false;
      this.finish();
      return;
    }
    this.stage = 'view';
    this._syncUI();
  }

  /** v8.8: finish straight from the 1/3 · Front cutout preview with the chosen clay depth (1 photo) */
  finishOnePhoto() {
    if (!this.pending || this.busy || this.stage !== 'preview' || this.shots.length > 0) return;
    if (!this._cutHasObject()) {
      this.cutEmpty = true;
      this.pending = { ...this.pending, view: null, rawView: null, empty: true };
      this._syncCutUI();
      this._updateGuide();
      this.audio.play && this.audio.play('nope');
      return;
    }
    const p = this.pending;
    this.shots.push({
      axis: p.axis, analysis: p.analysis, view: p.view, rawView: p.rawView, aiCutout: p.aiCutout, label: p.label,
      tapped: true, method: p.method, depthPreset: this.depthPreset,
    });
    this.cutEmpty = false;
    this.pending = null;
    this.freeze = null;
    this.tap = null;
    this.previewCanvas = null;
    this._hideChip();
    this.clay = null;
    if (this.clayPreview) this.clayPreview.hide();
    this._resetCutState();
    this.audio.play && this.audio.play('pop');
    this.finish();
  }

  retake() {
    if (this.busy) return;
    this.tap = null;
    this.freeze = null;
    this.pending = null;
    this.previewCanvas = null;
    this._tapHint = '';
    this._failTip = '';
    this._hideChip();
    this.clay = null;
    if (this.clayPreview) this.clayPreview.hide();
    this._resetCutState();
    this.queue = [];
    this.multiMode = false;
    if (this.mode === 'photo') {
      this.photoImg = null;
      this.mode = 'empty';
      this.overlay.dataset.mode = 'empty';
    }
    this.stage = 'view';
    this._syncUI();
    if (!this.stream && this.mode === 'empty') this._tryLive();
  }

  /* ------------------------------------------------ loading overlay (card + elapsed + cancel) */
  _beginLoading(job, step) {
    if (this.loading.timer) clearInterval(this.loading.timer);
    this.loading = { active: true, step, title: STEP_TITLES[step] || '', t0: performance.now(), timer: 0, elapsed: 0, pct: null, job };
    if (this.loadingEl) this.loadingEl.classList.remove('hidden');
    this._applyLoadingUI();
    this.loading.timer = setInterval(() => this._tickLoading(), 100);
  }

  _applyBar(pct) {
    if (this.slBar) this.slBar.classList.toggle('indet', pct == null);
    if (this.slBarFill && pct != null) this.slBarFill.style.width = pct + '%';
    if (this.slPct) this.slPct.textContent = pct != null ? pct + '%' : '';
  }

  _applyLoadingUI() {
    const L = this.loading;
    if (this.slTitle) this.slTitle.textContent = L.title;
    if (this.slStepnum) this.slStepnum.textContent = (L.step || 0) + '/4';
    for (const p of this.slPips) {
      const s = +p.dataset.s;
      p.classList.toggle('active', s === L.step);
      p.classList.toggle('done', s < L.step);
    }
    this._applyBar(L.pct);
    if (this.slElapsed) this.slElapsed.textContent = (L.elapsed || 0).toFixed(1) + 's';
    if (this.slHint) this.slHint.classList.toggle('show', (L.elapsed || 0) >= 1.2);
  }

  _tickLoading() {
    const L = this.loading;
    if (!L || !L.active) return;
    L.elapsed = (performance.now() - L.t0) / 1000;
    if (this.slElapsed) this.slElapsed.textContent = L.elapsed.toFixed(1) + 's';
    if (this.slHint) this.slHint.classList.toggle('show', L.elapsed >= 1.2);
    // step 1 bar follows the real model-download percentage of the on-device AI engine (only once it moves —
    // an honest "0%" held for seconds while the WASM session compiles reads like a freeze)
    if (L.job && L.job.kind === 'cut') {
      // model download in progress → determinate %; download finished (100 %) and the model is running → indeterminate
      const downloading = (ai.phase === 'runtime' || ai.phase === 'seg-model' || ai.phase === 'cls-model') && typeof ai.pct === 'number' && ai.pct >= 1 && ai.pct < 100;
      const pct = downloading ? clamp(Math.round(ai.pct), 0, 100) : null;
      if (pct !== L.pct) { L.pct = pct; this._applyBar(pct); }
    } else if (L.pct !== null) { L.pct = null; this._applyBar(null); }
  }

  _setLoadingStep(job, step) {
    if (!this.loading.active || !job || this.job !== job || job.cancelled) return;
    this.loading.step = step;
    this.loading.title = STEP_TITLES[step] || '';
    this.loading.pct = null;
    this._applyLoadingUI();
    this._updateGuide();
  }

  _endLoading() {
    if (this.loading && this.loading.timer) clearInterval(this.loading.timer);
    this.loading = { active: false, step: 0, title: '', t0: 0, timer: 0, elapsed: 0, pct: null, job: null };
    if (this.loadingEl) this.loadingEl.classList.add('hidden');
    if (this.slBar) this.slBar.classList.remove('indet');
  }

  cancelLoading() {
    if (!this.loading.active) return;
    const job = this.job;
    const kind = job ? job.kind : 'cut';
    if (job) job.cancelled = true;
    this.job = null;
    this._endLoading();
    this.busy = false;
    this._hideChip();
    this.tap = null;
    this.pending = null;
    this.previewCanvas = null;
    this._tapHint = '';
    this._resetCutState();
    // back to the screen the job came from
    this.stage = kind === 'finish' ? 'view' : 'tap';
    this.audio.play && this.audio.play('nope');
    this._syncUI();
  }

  /* ------------------------------------------------ finish → reconstruct (4/4 Building 3D shape...) */
  async finish() {
    if (!this.open || this.busy || this.stage === 'loading') return;
    const shots = this.shots.slice();
    if (!shots.length) return;
    const job = this._newJob('finish');
    const isCancelled = this._isCancelled(job);
    this.busy = true;
    this._hideChip();
    this.stage = 'loading';
    this._beginLoading(job, 4);
    this._syncUI();
    await nextFrame();
    await nextFrame();
    if (isCancelled()) return;

    // v8.7: only shots that still hold a real object pass; raw (source-pixel) views go to the reconstruction
    // so the common-scale normalisation can preserve each photo's aspect ratio.
    const validShots = shots.filter((s) => s.view && (s.rawView || s.view));
    const views = validShots.map((s) => s.rawView || s.view);
    if (!views.length) {
      this._endLoading(); this.busy = false; this.job = null; this.stage = 'view'; this._syncUI();
      return;
    }
    shots.length = 0; shots.push(...validShots);
    const opts = {
      aiCutout: shots.every((s) => s.aiCutout),
      cutoutMode: shots.every((s) => s.aiCutout) ? 'ai'
        : (shots.some((s) => s.analysis && s.analysis.cutoutMode === 'tap-color') ? 'tap-color' : 'canvas-fallback'),
      label: shots[0].label || null,
      nViews: views.length,
      tapSeeded: shots.every((s) => s.tapped),
      // v8.8: the clay depth choice only belongs to the 1-photo path (Flat / Normal / Plump)
      depthPreset: views.length === 1 ? (shots[0].depthPreset || this.depthPreset) : null,
    };
    this.lastResult = { nViews: views.length, axes: shots.map((s) => s.axis), tapSeeded: opts.tapSeeded, depthPreset: opts.depthPreset };
    // v8.8 (Andrew): a view set that cannot be rebuilt (null) must NOT chime + close as if it worked.
    // onCapture returns true only when the toy was really built.
    let built = false;
    try { built = this.onCapture ? this.onCapture(views, opts) !== false : false; } catch (e) { console.warn('[nameless-pet] onCapture failed', e); built = false; }
    if (!built) {
      this._endLoading();
      this.busy = false;
      this.job = null;
      this.shots = [];
      this.stage = 'view';
      this._failTip = 'Could not build it. Tap Photo to try again';
      this._syncUI();
      return;
    }
    this.audio.play && this.audio.play('chime');
    // keep the 4/4 card on screen for a short beat (real elapsed keeps ticking) so the build step is readable
    const shownMs = performance.now() - this.loading.t0;
    if (shownMs < 420) await wait(420 - shownMs);
    this._endLoading();
    this.busy = false;
    this.job = null;
    if (this.open) this.close();
  }

  /* ------------------------------------------------ 1-tap demo (no camera) */
  demoScan(preset = null, nViews = 3) {
    if (!this.open || this.busy) return;
    const mod = preset || DEMO_PRESETS[this.demoIdx % DEMO_PRESETS.length];
    this.demoIdx += 1;
    this.lastResult = { nViews, axes: AXES.slice(0, nViews), demo: mod };
    this.audio.play && this.audio.play('chime');
    try { this.onCapture && this.onCapture(null, { demo: mod, nViews, source: 'demo' }); } catch (e) { console.warn('[nameless-pet] demo capture failed', e); }
    this.close();
  }

  /* ------------------------------------------------ UI sync */
  _syncUI() {
    this.overlay.dataset.stage = this.stage;
    this.overlay.dataset.busy = this.busy ? '1' : '0';
    this._syncCutUI();
    if (this.dotsEl) {
      const kids = this.dotsEl.children;
      for (let i = 0; i < kids.length; i++) {
        kids[i].classList.toggle('filled', this.shots.length > i);
        kids[i].classList.toggle('active', this.shots.length === i && !this.busy && this.stage === 'view');
      }
    }
    if (this.okBtn) this.okBtn.classList.toggle('show', this.stage === 'view' && this.shots.length >= 1 && !this.busy);
    if (this.shutterBtn) this.shutterBtn.classList.toggle('disabled', this.busy || this.shots.length >= 3 || !this._sourceReady());
    if (this.statusEl) this.statusEl.textContent = this.busy ? '...' : '';
    this._updateGuide();
  }

  /** v8.1 guide + v8.2 tap / preview / loading tips — all short, easy English */
  _updateGuide() {
    if (!this.stepEl) return;
    const n = this.shots.length;
    const stage = this.stage;
    let step, tip;
    // v8.6: the labels name the real capture axes — front → side → top (looking down from above).
    if (n === 0) step = '1/3 · Front';
    else if (n === 1) step = '2/3 · Side (90°)';
    else if (n === 2) step = '3/3 · Top (from above)';
    else step = 'All 3 done';

    if (stage === 'tap') {
      tip = this._tapHint || (this.tap ? 'Selected! Cutting out...' : 'Tap the object to cut out');
    } else if (stage === 'preview') {
      // v9.0: 1-photo cutout → clay match (easy English: "Clay Match!" / "Tap a shape")
      // v9.1 (Andrew): low-confidence guess → honest "Not sure · Pick a shape" instead of a confident claim
      if (this.clay && this.shots.length === 0 && this._cutHasObject()) {
        const low = this.clay.confidence < LOW_CONFIDENCE && !this.clay.userPicked;
        tip = low ? 'Not sure · Pick a shape' : 'Clay Match! Tap a shape';
      }
      // v8.7: empty cutout → short easy-English prompt instead of the brush hint
      else if (!this._cutHasObject()) tip = 'Draw or tap an object first';
      else if (this.brush) tip = (this.brush === 'add' ? 'Brush on the photo to add' : 'Brush on the photo to erase');
      else if (this.shots.length === 0) tip = 'Pick a depth, then Finish (1 photo)';
      else tip = (this.cutEdits > 0 ? 'Looks good? Tap Done' : 'Fix with + Add or - Erase');
    } else if (stage === 'loading') {
      tip = (this.loading && this.loading.title) || 'Working...';
    } else {
      const ready = this._sourceReady();
      if (n === 0) tip = this._failTip || (ready ? 'Fit the toy inside the circle' : 'Tap Photo to pick one, or try Demo');
      else if (n === 1) tip = 'Line it up with the ghost, or tap Done';
      else if (n === 2) tip = 'Last one — point the camera down at the top';
      else tip = 'Tap Done to build your toy';
      if (this.busy) tip = 'Working on your photo...';
    }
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

  _setGuideTip(tip) {
    if (this.tipEl) this.tipEl.textContent = tip;
  }

  getSceneHint() { return null; }

  getDebug() {
    return {
      step: this.stepEl ? this.stepEl.textContent : null,
      tip: this.tipEl ? this.tipEl.textContent : null,
      open: this.open, mode: this.mode, busy: this.busy, stage: this.stage,
      shots: this.shots.length, axes: this.shots.map((s) => s.axis),
      shotInfo: this.shots.map((s) => ({ axis: s.axis, tapped: !!s.tapped, method: s.method || null, cutoutMode: s.analysis ? s.analysis.cutoutMode || null : null })),
      hasPhoto: !!this.photoImg,
      lastResult: this.lastResult,
      tap: this.tap ? { x: +this.tap.x.toFixed(1), y: +this.tap.y.toFixed(1), cx: +this.tap.cx.toFixed(1), cy: +this.tap.cy.toFixed(1) } : null,
      tapChip: this.tapChip ? { shown: this.tapChip.classList.contains('show'), text: this.tapChip.textContent } : null,
      pending: this.pending ? {
        axis: this.pending.axis, method: this.pending.method, label: this.pending.label,
        cutoutMode: this.pending.analysis ? this.pending.analysis.cutoutMode : null,
        colors: this.pending.analysis ? this.pending.analysis.colors : null,
        area: this.pending.analysis && this.pending.analysis.tap && this.pending.analysis.tap.info ? this.pending.analysis.tap.info.area : null,
        info: this.pending.analysis && this.pending.analysis.tap ? this.pending.analysis.tap.info : null,
        tap: this.pending.tap ? { x: Math.round(this.pending.tap.x), y: Math.round(this.pending.tap.y) } : null,
      } : null,
      loading: {
        active: !!this.loading.active, step: this.loading.step, title: this.loading.title,
        elapsed: +(this.loading.elapsed || 0).toFixed(2), pct: this.loading.pct,
        hintShown: !!(this.slHint && this.slHint.classList.contains('show')),
        cardShown: !!(this.loadingEl && !this.loadingEl.classList.contains('hidden')),
      },
      queue: this.queue.length, multiMode: this.multiMode,
      cut: {
        brush: this.brush,
        depthPreset: this.depthPreset,
        depthPickerShown: !!(this.depthPicker && this.depthPicker.classList.contains('show')),
        depthButtons: this.depthBtns.map((b) => ({ depth: b.dataset.depth, on: b.getAttribute('aria-pressed') === 'true', text: b.textContent }) ),
        finish1Shown: !!(this.finish1Btn && getComputedStyle(this.finish1Btn).display !== 'none'),
        finish1Disabled: !!(this.finish1Btn && this.finish1Btn.disabled),
        failTip: this._failTip || null,
        empty: !!this.cutEmpty || (this.stage === 'preview' && !this._cutHasObject()),
        canDone: this.stage === 'preview' && this._cutHasObject() && !this.busy,
        doneDisabled: !!(this.useBtn && this.useBtn.disabled),
        maskArea: this.cutSession && this.cutSession.mask ? this._maskPx(this.cutSession.mask) : null,
        undo: this.undoStack.length,
        canUndo: this.undoStack.length > 0 && !this.busy,
        edits: this.cutEdits,
        baseArea: this.cutBaseArea || null,
        edited: !!(this.pending && this.pending.analysis && this.pending.analysis.tap && this.pending.analysis.tap.info && this.pending.analysis.tap.info.edited),
        hasSession: !!this.cutSession,
        preview: this.previewCanvas ? { w: this.previewCanvas.width, h: this.previewCanvas.height } : null,
        buttons: {
          add: !!(this.cutAddBtn && this.cutAddBtn.classList.contains('active')),
          erase: !!(this.cutEraseBtn && this.cutEraseBtn.classList.contains('active')),
          undoDisabled: !!(this.cutUndoBtn && this.cutUndoBtn.disabled),
        },
        tip: this.tipEl ? this.tipEl.textContent : null,
      },
      aiPhase: ai.phase,
      clay: this.clay ? {
        flow: this.overlay ? this.overlay.dataset.flow || null : null,
        propId: this.clay.propId, recommended: this.clay.recommended, userPicked: !!this.clay.userPicked,
        primary: this.clay.primary, accent: this.clay.accent, scale: this.clay.scale,
        rawPrimary: this.clay.rawPrimary || null, contrast: this.clay.contrast || null,
        confidence: this.clay.confidence, lowConfidence: !!this.clay.lowConfidence, lowThreshold: LOW_CONFIDENCE,
        accentSource: this.clay.accentSource,
        features: this.clay.features, ranking: this.clay.ranking,
        preview: this.clayPreview ? this.clayPreview.getDebug() : null,
        source: this.clayPreview && this.clayPreview.sourceCanvas ? this.clayPreview.sourceCanvas : null,
      } : null,
      ai: { phase: ai.phase, pct: ai.pct, label: ai.label, cutout: ai.cutout, error: ai.error },
    };
  }
}
