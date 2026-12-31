import { analyzeLasso } from './photo.js';
import { clamp, lightenHex } from './utils.js';
import { analyzeWithAI, templateName, ai, aiDebug } from './cutout.js';

export { templateName };

/* ==================================================================
   Camera / photo viewfinder overlay with finger-drawn lasso capture.
   - live : getUserMedia({ video: { facingMode: 'environment' } })
   - photo: gallery / file upload fallback (also small always-available button)
   - draw a loop around an object → on release the inside is cropped locally (Canvas only),
     background is estimated from the loop border, then the object flies into the room.
   - salience hint: a tiny pet indicator (no text) nods/hops when something vivid is in frame.
================================================================== */
export class CameraCapture {
  constructor({ onCapture, onAIResult, audio, onOpenChange }) {
    this.onCapture = onCapture;
    this.onAIResult = onAIResult;
    this.audio = audio;
    this.onOpenChange = onOpenChange;
    this.overlay = document.getElementById('camera-overlay');
    this.canvas = document.getElementById('camera-canvas');
    this.ctx = this.canvas.getContext('2d');
    this.flyEl = document.getElementById('lasso-fly');
    this.closeBtn = document.getElementById('camera-close');
    this.uploadBtn = document.getElementById('btn-upload');
    this.fileInput = document.getElementById('photo-input');
    this.petInd = document.getElementById('camera-pet');
    this.video = document.createElement('video');
    this.video.playsInline = true;
    this.video.muted = true;
    this.video.autoplay = true;
    this.video.setAttribute('playsinline', '');
    this.open = false;
    this.mode = 'idle'; // idle | empty | live | photo
    this.stream = null;
    this.photoImg = null;
    this.points = [];
    this.drawing = false;
    this.phase = 'idle'; // idle | drawing | flying
    this.pointerId = null;
    this.W = 0; this.H = 0;
    this.salience = { salient: false, color: null, sat: 0, bright: 0, score: 0, cx: 0.5, cy: 0.5, fraction: 0, warm: false };
    this._sampleT = 0;
    this._raf = 0;
    this._lastExcite = 0;
    this._exciteTimer = 0;
    this._photoExcited = false;
    this._salCanvas = document.createElement('canvas');
    this._salCanvas.width = 48; this._salCanvas.height = 48;
    this._salCtx = this._salCanvas.getContext('2d', { willReadFrequently: true });
    this._bind();
  }

  _bind() {
    this.closeBtn.addEventListener('click', () => this.close());
    this.uploadBtn.addEventListener('click', () => {
      if (this.phase === 'idle' || this.mode === 'live') this.fileInput.click();
    });
    this.fileInput.addEventListener('change', () => {
      const f = this.fileInput.files && this.fileInput.files[0];
      if (f) this.handleFile(f);
      this.fileInput.value = '';
    });
    this.canvas.addEventListener('pointerdown', (e) => this._onDown(e));
    this.canvas.addEventListener('pointermove', (e) => this._onMove(e));
    this.canvas.addEventListener('pointerup', (e) => this._onUp(e));
    this.canvas.addEventListener('pointercancel', (e) => this._onCancel(e));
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
    this.points = []; this.phase = 'idle'; this.drawing = false; this.pointerId = null;
    this.mode = 'empty';
    this.photoImg = null;
    this.salience = { salient: false, color: null, sat: 0, bright: 0, score: 0, cx: 0.5, cy: 0.5, fraction: 0, warm: false };
    this._photoExcited = false;
    this._updatePetIndicator();
    this._syncModeUI();
    this.onOpenChange && this.onOpenChange(true);
    this._loopStart();
    this._tryLive();
  }

  async _tryLive() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      this._autoPromptUpload();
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
      if (this.open && this.mode !== 'photo') {
        this.mode = 'live';
        this._syncModeUI();
        this._updatePetIndicator();
      }
    } catch (err) {
      if (!this.open) return;
      if (this.mode !== 'photo') this.mode = 'empty';
      this._syncModeUI();
      this._autoPromptUpload();
    }
  }

  _autoPromptUpload() {
    if (!this.open) return;
    try { this.fileInput.click(); } catch (e) { /* file picker may need a direct gesture */ }
  }

  _syncModeUI() {
    this.overlay.dataset.mode = this.mode;
    const empty = this.mode === 'empty';
    if (this.uploadBtn) {
      this.uploadBtn.classList.toggle('prominent', empty);
      const span = this.uploadBtn.querySelector('span');
      if (span) span.textContent = empty ? '사진 선택' : '사진';
    }
  }

  close() {
    if (!this.open) return;
    this.open = false;
    if (this.stream) {
      this.stream.getTracks().forEach((t) => t.stop());
      this.stream = null;
    }
    this.video.srcObject = null;
    if (this._raf) cancelAnimationFrame(this._raf);
    this._raf = 0;
    if (this._exciteTimer) clearTimeout(this._exciteTimer);
    this.overlay.classList.add('hidden');
    document.body.classList.remove('camera-open');
    this.points = []; this.drawing = false; this.phase = 'idle'; this.pointerId = null;
    this.photoImg = null; this.mode = 'idle';
    this.flyEl.classList.add('hidden');
    if (this.petInd) this.petInd.className = 'camera-pet hidden';
    this.onOpenChange && this.onOpenChange(false);
  }

  isOpen() { return this.open; }

  /* ------------------------------------------------ photo file fallback */
  handleFile(file) {
    if (!file || !this.open) return;
    if (this.stream) {
      this.stream.getTracks().forEach((t) => t.stop());
      this.stream = null;
      this.video.srcObject = null;
    }
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      if (!this.open) return;
      this.photoImg = img;
      this.mode = 'photo';
      this.points = []; this.phase = 'idle'; this.drawing = false;
      this._photoExcited = false;
      this._lastExcite = 0;
      this._syncModeUI();
      this._updatePetIndicator();
      this._sampleSalience();
    };
    img.onerror = () => { URL.revokeObjectURL(url); };
    img.src = url;
  }

  _resize() {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    this.W = Math.max(2, Math.round(window.innerWidth * dpr));
    this.H = Math.max(2, Math.round(window.innerHeight * dpr));
    this.canvas.width = this.W;
    this.canvas.height = this.H;
  }

  _loopStart() {
    const loop = () => {
      if (!this.open) return;
      this._raf = requestAnimationFrame(loop);
      this._draw();
      const now = performance.now();
      if (now - this._sampleT > 230) {
        this._sampleT = now;
        this._sampleSalience();
      }
    };
    this._raf = requestAnimationFrame(loop);
  }

  _sourceReady() {
    return (this.mode === 'live' && this.video.readyState >= 2 && this.video.videoWidth > 0)
      || (this.mode === 'photo' && !!this.photoImg);
  }

  /* ------------------------------------------------ drawing */
  _drawSource(ctx, canvasW, canvasH) {
    ctx.fillStyle = '#131210';
    ctx.fillRect(0, 0, canvasW, canvasH);
    if (this.mode === 'live' && this.video.readyState >= 2 && this.video.videoWidth) {
      const vw = this.video.videoWidth, vh = this.video.videoHeight;
      const s = Math.max(canvasW / vw, canvasH / vh);
      const dw = vw * s, dh = vh * s;
      ctx.drawImage(this.video, (canvasW - dw) / 2, (canvasH - dh) / 2, dw, dh);
      return true;
    }
    if (this.mode === 'photo' && this.photoImg) {
      const iw = this.photoImg.naturalWidth, ih = this.photoImg.naturalHeight;
      const s = Math.min(canvasW / iw, canvasH / ih);
      const dw = iw * s, dh = ih * s;
      ctx.drawImage(this.photoImg, (canvasW - dw) / 2, (canvasH - dh) / 2, dw, dh);
      return true;
    }
    return false;
  }

  _draw() {
    const ctx = this.ctx, W = this.canvas.width, H = this.canvas.height;
    ctx.clearRect(0, 0, W, H);
    if (!this._drawSource(ctx, W, H)) return;
    if (this.points.length < 2) return;
    const k = W / Math.max(1, window.innerWidth);
    ctx.save();
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    if (this.phase === 'flying') {
      const pulse = 0.5 + 0.5 * Math.sin(performance.now() * 0.02);
      ctx.beginPath();
      this.points.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      ctx.closePath();
      ctx.fillStyle = `rgba(255, 246, 224, ${0.2 + pulse * 0.28})`;
      ctx.fill();
      ctx.shadowColor = 'rgba(255, 236, 190, 1)';
      ctx.shadowBlur = (16 + pulse * 16) * k;
      ctx.strokeStyle = 'rgba(255, 251, 240, 0.98)';
      ctx.lineWidth = 5 * k;
      ctx.stroke();
    } else {
      ctx.beginPath();
      this.points.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      ctx.strokeStyle = 'rgba(255, 250, 238, 0.26)';
      ctx.lineWidth = 12 * k;
      ctx.stroke();
      ctx.shadowColor = 'rgba(255, 232, 185, 0.9)';
      ctx.shadowBlur = 10 * k;
      ctx.strokeStyle = 'rgba(255, 251, 242, 0.96)';
      ctx.lineWidth = 4.5 * k;
      ctx.stroke();
    }
    ctx.restore();
  }

  _pt(e) {
    const r = this.canvas.getBoundingClientRect();
    return [
      (e.clientX - r.left) * (this.canvas.width / r.width),
      (e.clientY - r.top) * (this.canvas.height / r.height),
    ];
  }

  _onDown(e) {
    if (!this._sourceReady() || this.phase !== 'idle') return;
    e.preventDefault();
    try { this.canvas.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    this.audio.unlock();
    this.drawing = true;
    this.phase = 'drawing';
    this.pointerId = e.pointerId;
    this.points = [this._pt(e)];
  }

  _onMove(e) {
    if (!this.drawing) return;
    if (this.pointerId != null && e.pointerId != null && e.pointerId !== this.pointerId) return;
    const p = this._pt(e);
    const last = this.points[this.points.length - 1];
    if (!last || Math.hypot(p[0] - last[0], p[1] - last[1]) >= 2.2) this.points.push(p);
  }

  _onUp(e) {
    if (!this.drawing) return;
    if (this.pointerId != null && e.pointerId != null && e.pointerId !== this.pointerId) return;
    this.drawing = false;
    const p = this._pt(e);
    const last = this.points[this.points.length - 1];
    if (!last || Math.hypot(p[0] - last[0], p[1] - last[1]) > 1.5) this.points.push(p);
    if (this.phase !== 'drawing') return;
    if (!this._validLoop()) {
      this.phase = 'idle';
      this.points = [];
      return;
    }
    this._commit();
  }

  _onCancel() {
    if (!this.drawing) return;
    this.drawing = false;
    this.phase = 'idle';
    this.points = [];
  }

  _validLoop() {
    const pts = this.points;
    if (pts.length < 5) return false;
    let minX = 1e9, minY = 1e9, maxX = -1e9, maxY = -1e9, area2 = 0;
    for (let i = 0; i < pts.length; i++) {
      const [x0, y0] = pts[i], [x1, y1] = pts[(i + 1) % pts.length];
      if (x0 < minX) minX = x0; if (x0 > maxX) maxX = x0;
      if (y0 < minY) minY = y0; if (y0 > maxY) maxY = y0;
      area2 += x0 * y1 - x1 * y0;
    }
    const w = maxX - minX, h = maxY - minY;
    const minDim = Math.max(24, Math.min(this.W, this.H) * 0.045);
    if (Math.min(w, h) < minDim) return false;
    const area = Math.abs(area2) / 2;
    if (area < this.W * this.H * 0.0022) return false;
    return true;
  }

  _commit() {
    this.phase = 'flying';
    const pts = this.points.slice();
    // clean source frame (no lasso stroke)
    const srcCanvas = document.createElement('canvas');
    srcCanvas.width = this.W; srcCanvas.height = this.H;
    const sctx = srcCanvas.getContext('2d', { willReadFrequently: true });
    this._drawSource(sctx, this.W, this.H);

    let analysis = null;
    try { analysis = analyzeLasso(srcCanvas, pts); } catch (err) { console.warn('lasso analysis failed', err); analysis = null; }
    if (!analysis) {
      this.phase = 'idle';
      this.points = [];
      return;
    }
    this.audio.play('whoosh');

    // v6: the placeholder object is spawned RIGHT NOW (with the instant canvas cut) so the room reacts
    // immediately and an AI refinement that finishes later can always find its placeholder body — the
    // on-device inference blocks the main thread for a few seconds, which would otherwise delay the
    // fly-in completion callback past the AI result.
    try { this.onCapture && this.onCapture(analysis); } catch (err) { console.warn('spawn placeholder failed', err); }

    const crop = analysis.cropCanvas;
    let bx0 = 1e9, by0 = 1e9, bx1 = -1e9, by1 = -1e9;
    for (const [x, y] of pts) {
      if (x < bx0) bx0 = x; if (x > bx1) bx1 = x;
      if (y < by0) by0 = y; if (y > by1) by1 = y;
    }
    const cssK = window.innerWidth / Math.max(1, this.W);
    const left = bx0 * cssK, top = by0 * cssK;
    const wCss = (bx1 - bx0) * cssK, hCss = (by1 - by0) * cssK;
    this.flyEl.width = crop.width; this.flyEl.height = crop.height;
    const fctx = this.flyEl.getContext('2d');
    fctx.clearRect(0, 0, crop.width, crop.height);
    fctx.drawImage(crop, 0, 0);
    this.flyEl.style.left = left + 'px';
    this.flyEl.style.top = top + 'px';
    this.flyEl.style.width = wCss + 'px';
    this.flyEl.style.height = hCss + 'px';
    this.flyEl.classList.remove('hidden');
    const dx = window.innerWidth / 2 - (left + wCss / 2);
    const dy = window.innerHeight / 2 - (top + hCss / 2);
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      if (!this.open) return;
      this.flyEl.classList.add('hidden');
      this.points = [];
      this.phase = 'idle';
      this.close();
    };
    let anim = null;
    try {
      anim = this.flyEl.animate([
        { transform: 'translate(0px, 0px) scale(1) rotate(0deg)', opacity: 1, filter: 'drop-shadow(0 0 14px rgba(255,240,200,0.95))' },
        { transform: `translate(${dx}px, ${dy}px) scale(0.12) rotate(-10deg)`, opacity: 0, filter: 'drop-shadow(0 0 24px rgba(255,240,200,1))' },
      ], { duration: 520, easing: 'cubic-bezier(.35,0,.25,1)', fill: 'forwards' });
    } catch (e) { /* ignore */ }
    if (anim && anim.finished && anim.finished.then) anim.finished.then(finish).catch(finish);
    else setTimeout(finish, 520);
    setTimeout(finish, 900); // safety net

    // v6 on-device AI runs right after the fly-in: matte + real object label (progress shown in the badge)
    this._aiRefine(srcCanvas, pts, analysis);
  }

  /* v6: on-device AI pass — ORMBG matte + MobileNetV2 label, then rebuild the object as a semi-dot template.
     The AI status object (cutout.js `ai`) drives the progress bar / `AI offline · fallback` badge in app.js.
     On a clean AI matte we re-run analyzeLasso with that matte; on failure the canvas cutout stays and the
     badge says so (never silent). The refined object replaces this capture's placeholder via onAIResult. */
  async _aiRefine(srcCanvas, pts, baseAnalysis) {
    this.lastBase = baseAnalysis;
    let res = null;
    try {
      res = await analyzeWithAI(srcCanvas, pts, analyzeLasso);
    } catch (err) {
      res = { maskCanvas: null, label: null, template: null, cutout: 'canvas-fallback', error: String(err && err.message || err) };
    }
    if (!this.onAIResult || !baseAnalysis) return;
    let replacement = null;
    if (res.maskCanvas) {
      try {
        const better = analyzeLasso(srcCanvas, pts, { maskCanvas: res.maskCanvas });
        if (better && better.aiCutout) {
          better.cutoutMode = 'ai';
          replacement = better;
        }
      } catch (err) { /* keep canvas cutout */ }
    }
    const target = replacement || baseAnalysis;
    target.cutoutMode = replacement ? 'ai' : 'canvas-fallback';
    if (res.label || res.labelRaw) {
      target.aiLabel = res.label;
      target.aiLabelRaw = res.labelRaw;
      target.aiScore = res.score;
      target.aiTemplate = res.template;
    } else if (!replacement) {
      target.aiLabel = null; target.aiTemplate = null;
    }
    if (target.aiTemplate) {
      target._template = target.aiTemplate;
      target.templateSource = 'ai-label';
    } else {
      target._template = templateName({ ...target, _template: null, aiTemplate: null });
      target.templateSource = 'shape-heuristic';
    }
    try {
      this.onAIResult(baseAnalysis, replacement || baseAnalysis, res);
    } catch (err) { console.warn('[nameless-pet] onAIResult failed', err); }
    this.lastRefine = {
      hasMask: !!res.maskCanvas, accepted: !!replacement, label: res.label || null,
      template: target._template || null, templateSource: target.templateSource || null,
      cutoutMode: target.cutoutMode || null, error: res.error || null,
    };
  }

  /* ------------------------------------------------ light salience hint (saturation + contrast blocks) */
  _sampleSalience() {
    if (!this._sourceReady()) {
      this._updatePetIndicator();
      return;
    }
    const N = 48;
    const c = this._salCtx;
    c.clearRect(0, 0, N, N);
    this._drawSource(c, N, N);
    let data;
    try { data = c.getImageData(0, 0, N, N).data; } catch (e) { return; }
    const lum = new Float32Array(N * N), sat = new Float32Array(N * N), warm = new Float32Array(N * N), voidPx = new Uint8Array(N * N);
    let lSum = 0, count = 0;
    for (let i = 0; i < N * N; i++) {
      const k = i * 4;
      const r = data[k], g = data[k + 1], b = data[k + 2];
      const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
      const d = mx - mn;
      lum[i] = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
      sat[i] = mx === 0 ? 0 : d / mx;
      let h = 0;
      if (d > 1e-6) {
        if (mx === r) h = ((g - b) / d) % 6;
        else if (mx === g) h = (b - r) / d + 2;
        else h = (r - g) / d + 4;
        h /= 6; if (h < 0) h += 1;
      }
      warm[i] = (sat[i] > 0.22 && (h < 0.145 || h > 0.93)) ? 1 : 0;
      // near-black low-saturation pixels (letterbox bars / deep shadow) are ignored
      voidPx[i] = (lum[i] <= 0.085 && sat[i] < 0.22) ? 1 : 0;
      if (!voidPx[i]) { lSum += lum[i]; count++; }
    }
    const meanLum = count ? lSum / count : 0.5;
    const B = 8, cell = N / B;
    const blocks = [];
    for (let by = 0; by < B; by++) {
      for (let bx = 0; bx < B; bx++) {
        let s = 0, l = 0, wm = 0, rS = 0, gS = 0, bS = 0, cnt = 0, valid = 0;
        for (let y = by * cell; y < (by + 1) * cell; y++) {
          for (let x = bx * cell; x < (bx + 1) * cell; x++) {
            const i = Math.floor(y) * N + Math.floor(x);
            const k = i * 4;
            cnt++;
            if (voidPx[i]) continue;
            valid++;
            s += sat[i]; l += lum[i]; wm += warm[i];
            rS += data[k]; gS += data[k + 1]; bS += data[k + 2];
          }
        }
        const isDark = valid / cnt < 0.5;
        const vn = Math.max(1, valid);
        const avgS = s / vn, avgL = l / vn, wf = wm / vn;
        // flat low-saturation brightness shifts alone don't make an object vivid
        const contrast = Math.abs(avgL - meanLum) * (avgS > 0.16 ? 1 : 0.3);
        const cx = (bx + 0.5) / B, cy = (by + 0.5) / B;
        const centerW = Math.max(0, 1 - Math.hypot(cx - 0.5, cy - 0.5) * 1.5);
        const score = (avgS * 0.62 + contrast * 0.55 + wf * 0.08) * (0.7 + centerW * 0.5);
        blocks.push({
          cx, cy, isDark,
          score: isDark ? 0 : score,
          avgS, avgL, wf, color: [rS / vn, gS / vn, bS / vn],
        });
      }
    }
    const sorted = blocks.slice().sort((a, b) => b.score - a.score);
    const topScore = sorted[0]?.score || 0;
    const salientBlocks = blocks.filter((b) => !b.isDark && b.score >= Math.max(0.24, topScore * 0.5));
    const fraction = salientBlocks.length / Math.max(1, blocks.filter((b) => !b.isDark).length);
    const salient = fraction >= 0.03 && topScore >= 0.3;
    const hexOf = (r, g, b) => '#' + [r, g, b].map((v) => Math.round(clamp(v, 0, 255)).toString(16).padStart(2, '0')).join('');
    if (salient) {
      let r = 0, g = 0, b = 0, s = 0, l = 0, wm = 0, cx = 0, cy = 0;
      for (const bl of salientBlocks) {
        r += bl.color[0]; g += bl.color[1]; b += bl.color[2];
        s += bl.avgS; l += bl.avgL; wm += bl.wf; cx += bl.cx; cy += bl.cy;
      }
      const nn = salientBlocks.length;
      this.salience = {
        salient: true, color: hexOf(r / nn, g / nn, b / nn),
        sat: +(s / nn).toFixed(2), bright: +(l / nn).toFixed(2),
        score: +topScore.toFixed(2), fraction: +fraction.toFixed(2),
        warm: (wm / nn) > 0.4, cx: cx / nn, cy: cy / nn,
      };
    } else {
      const mid = blocks.filter((b) => !b.isDark && Math.hypot(b.cx - 0.5, b.cy - 0.5) < 0.3 && b.score > 0.04);
      if (mid.length) {
        let r = 0, g = 0, b = 0, s = 0, l = 0, wm = 0;
        for (const bl of mid) { r += bl.color[0]; g += bl.color[1]; b += bl.color[2]; s += bl.avgS; l += bl.avgL; wm += bl.wf; }
        const nn = mid.length;
        this.salience = {
          salient: false, color: hexOf(r / nn, g / nn, b / nn),
          sat: +(s / nn).toFixed(2), bright: +(l / nn).toFixed(2),
          score: +topScore.toFixed(2), fraction: +fraction.toFixed(2),
          warm: (wm / nn) > 0.4, cx: 0.5, cy: 0.5,
        };
      } else {
        this.salience = {
          salient: false, color: null, sat: 0, bright: 0,
          score: +topScore.toFixed(2), fraction: +fraction.toFixed(2),
          warm: false, cx: 0.5, cy: 0.5,
        };
      }
    }
    // indicator excitement — no text, just the little pet nodding/hopping
    const now = performance.now();
    if (this.salience.salient) {
      if (this.mode === 'photo') {
        if (!this._photoExcited) { this._photoExcited = true; this._lastExcite = now; this.signalPet('excited'); }
      } else if (now - this._lastExcite > 2600) {
        this._lastExcite = now;
        this.signalPet('excited');
      }
    }
    this._updatePetIndicator();
  }

  _updatePetIndicator() {
    if (!this.petInd) return;
    const show = this.open && (this.mode === 'live' || this.mode === 'photo');
    this.petInd.classList.toggle('hidden', !show);
  }

  /* show a gesture on the tiny corner pet (no words) */
  signalPet(kind) {
    if (!this.petInd) return;
    const map = {
      yes: 'excited', excited: 'excited', praise: 'shy', no: 'no',
      anger: 'no', sulk: 'sulk', unsure: 'curious', listen: 'curious',
      greet: 'excited', play: 'excited', touch: 'shy',
    };
    const cls = map[kind] || 'curious';
    this.petInd.classList.remove('excited', 'no', 'shy', 'sulk', 'curious');
    // force reflow to restart the animation
    void this.petInd.offsetWidth;
    this.petInd.classList.add(cls);
    this._updatePetIndicator();
    if (this._exciteTimer) clearTimeout(this._exciteTimer);
    this._exciteTimer = setTimeout(() => {
      if (this.petInd) this.petInd.classList.remove(cls);
    }, 1500);
  }

  /* a lightweight pseudo-object for the voice "갖고 싶어?" evaluation while the viewfinder is open */
  getSceneHint() {
    if (!this.open) return null;
    const s = this.salience;
    if (!s.color) return null;
    return {
      id: 'camera-scene',
      source: 'camera',
      colors: [s.color, lightenHex(s.color, 0.18), lightenHex(s.color, 0.32)],
      fingerprint: 'cam-' + s.color + (s.warm ? '-warm' : '-cool'),
      roundness: 0.58, spikiness: 0.08, aspect: 1, elongation: 1,
      fillRatio: 0.6, brightness: s.bright, saturation: s.sat,
      salience: s.salient ? 1 : 0.4,
      foodLike: s.warm && s.sat > 0.3,
      size: 0.65, mass: 0.8, elasticity: 0.3, softness: 0.5, length: 0,
    };
  }

  getDebug() {
    return {
      open: this.open, mode: this.mode, phase: this.phase,
      salience: { ...this.salience },
      hasPhoto: !!this.photoImg,
      points: this.points.length,
      aiCutoutState: ai.phase,
      ai: aiDebug(),
      lastRefine: this.lastRefine || null,
    };
  }
}
