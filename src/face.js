import * as THREE from 'three';
import { clamp, lerp, easeInOutQuad } from './utils.js';
import { EYE_INK } from './clay.js';

/* ================================================================== v7 flush clay expressions
   Tiny dark matte bead eyes that sit flush on the sculpted body (a decal patch that samples the body's
   own surface()), morphing smoothly between six readable expressions — ZERO blush, ZERO leaves,
   ZERO anime eyes. Matches the 6-expression rows of the official v7 reference sheets:

     calm     ·  ·        tiny round bead dots (default), gentle periodic blink
     happy    ⌒  ⌒       dots morph into minimal upward arcs + a tiny smile curve
     curious  •  ·  o    one eye lifts & widens, angled brow pulse, tiny "o" mouth
     sleepy   —  —       slow lower into flat dashes + tiny flat mouth + slow breathing
     sulky   ‾•  ‾•  ⌢   half-lids, eyes glance sideways away, small frown, one tilted brow
     angry    \•/ \•/    V-brows, gritted-teeth box, subtle red vein pulse (battle / loud anger)

   Every expression is a numeric parameter vector; setExpr() only swaps the target and update(dt)
   eases the current vector toward it (staggered 0.18 s – 0.35 s), so nothing ever snaps. */

export const EXPRESSIONS = ['calm', 'happy', 'curious', 'sleepy', 'sulky', 'angry'];

const ZERO = {
  eyeOpen: 1, eyeArc: 0, eyeFlat: 0, eyeHalf: 0,
  eyeScaleL: 1, eyeScaleR: 1, eyeRaiseL: 0, eyeRaiseR: 0,
  lookX: 0, lookY: 0,
  mouthSmile: 0, mouthFrown: 0, mouthO: 0, mouthGrit: 0, mouthFlat: 0,
  browAngle: 0, browCurious: 0, browTilt: 0, vein: 0, ko: 0,
  pulse: 0, tremble: 0,
};

export const EXPR_TARGETS = {
  calm: { ...ZERO },
  happy: { ...ZERO, eyeArc: 1, mouthSmile: 1 },
  curious: { ...ZERO, eyeRaiseL: 15, eyeScaleL: 1.0, eyeScaleR: 1.16, eyeArc: 0, mouthO: 1, browCurious: 0.85, lookX: 6 },
  sleepy: { ...ZERO, eyeFlat: 1, eyeOpen: 0.15, mouthFlat: 1 },
  sulky: { ...ZERO, eyeHalf: 1, mouthFrown: 1, browTilt: 1, lookX: -13, eyeRaiseL: -2, eyeRaiseR: -2 },
  angry: { ...ZERO, eyeScaleL: 1.06, eyeScaleR: 1.06, browAngle: 1, mouthGrit: 1, vein: 0.9, pulse: 1 },
  ko: { ...ZERO, ko: 1, mouthFlat: 1 },
};

// canvas-space ink constants
const CW = 512, CH = 512;
const INK = EYE_INK;
const MOUTH_INK = '#2b2522';
const TEETH_FILL = '#F4EEE4';
const VEIN_RED = '#C2452F';

export class FaceDecal {
  constructor({ surface, faceSpec, centerRef = null, offset = 0.0045 }) {
    this.spec = faceSpec;
    this.surface = surface;
    this.centerRef = centerRef;

    // --- canvas + texture
    const cv = document.createElement('canvas');
    cv.width = CW; cv.height = CH;
    this.canvas = cv;
    this.ctx = cv.getContext('2d');
    this.texture = new THREE.CanvasTexture(cv);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.texture.anisotropy = 4;
    this.texture.minFilter = THREE.LinearFilter;
    this.texture.magFilter = THREE.LinearFilter;
    this.texture.generateMipmaps = false;

    // --- surface-hugging patch geometry
    const N = 24;
    const f = faceSpec.dir.clone().normalize();
    const upW = new THREE.Vector3(0, 1, 0);
    let right = new THREE.Vector3().crossVectors(upW, f);
    if (right.lengthSq() < 1e-5) right.set(1, 0, 0);
    right.normalize();
    const up = new THREE.Vector3().crossVectors(f, right).normalize();
    const span = faceSpec.span;

    const geo = new THREE.BufferGeometry();
    const verts = new Float32Array((N + 1) * (N + 1) * 3);
    const uvs = new Float32Array((N + 1) * (N + 1) * 2);
    const idx = [];
    const d = new THREE.Vector3(), p = new THREE.Vector3(), n = new THREE.Vector3();
    // first pass: sample the world patch and measure its real extents so the canvas maps to a
    // WORLD-SQUARE window (dots stay perfectly round on flat pebbles and tall blocks alike)
    const samples = [];
    let maxDx = 1e-4, maxDy = 1e-4;
    const center = new THREE.Vector3();
    {
      d.copy(f).normalize(); surface(d, p);
      if (this.centerRef) center.copy(this.centerRef); else center.set(0, 0, 0);
    }
    for (let j = 0; j <= N; j++) {
      const v = (j / N) * 2 - 1;
      for (let i = 0; i <= N; i++) {
        const u = (i / N) * 2 - 1;
        d.copy(f).addScaledVector(right, u * span).addScaledVector(up, v * span).normalize();
        surface(d, p);
        if (this.centerRef) n.copy(p).sub(this.centerRef); else n.copy(p);
        n.normalize();
        p.addScaledVector(n, offset);
        samples.push(p.x, p.y, p.z);
        const dx = Math.abs(u) * Math.hypot(p.x, p.y, p.z);
        const dy = Math.abs(v) * Math.hypot(p.x, p.y, p.z);
        if (dx > maxDx) maxDx = dx; if (dy > maxDy) maxDy = dy;
      }
    }
    // world half-extent along the face-right and face-up tangents (better estimate from deltas)
    const p00 = new THREE.Vector3().fromArray(samples, ((N / 2) * (N + 1) + N / 2) * 3);
    // wait: the centre sample is at i=N/2,j=N/2 when N even → handled below with direct measure
    let wHalf = 1e-4, hHalf = 1e-4;
    {
      const pu = new THREE.Vector3(), pv = new THREE.Vector3();
      d.copy(f).addScaledVector(right, span).normalize(); surface(d, pu);
      d.copy(f).addScaledVector(up, span).normalize(); surface(d, pv);
      wHalf = Math.max(1e-4, Math.abs(pu.clone().sub(p00).dot(right)));
      hHalf = Math.max(1e-4, Math.abs(pv.clone().sub(p00).dot(up)));
    }
    const S = Math.max(wHalf, hHalf);
    this.worldHalf = S;
    this.pxPerWorld = CW / (2 * S);
    // eye sizes come from world units (bodies.js) → px on this patch
    this.eyeGap = (faceSpec.eyeGapWorld ?? 0.2) * this.pxPerWorld;
    this.eyeR = (faceSpec.eyeRWorld ?? 0.03) * this.pxPerWorld;
    for (let j = 0; j <= N; j++) {
      const v = (j / N) * 2 - 1;
      for (let i = 0; i <= N; i++) {
        const u = (i / N) * 2 - 1;
        const k = (j * (N + 1) + i) * 3;
        verts[k] = samples[k]; verts[k + 1] = samples[k + 1]; verts[k + 2] = samples[k + 2];
        const k2 = (j * (N + 1) + i) * 2;
        uvs[k2] = 0.5 + (u * wHalf / S) * 0.5;
        uvs[k2 + 1] = 0.5 + (v * hHalf / S) * 0.5;
      }
    }
    void maxDx; void maxDy;
    for (let j = 0; j < N; j++) {
      for (let i = 0; i < N; i++) {
        const a = j * (N + 1) + i, b = a + 1, c = a + (N + 1), e = c + 1;
        idx.push(a, c, b, b, c, e);
      }
    }
    geo.setAttribute('position', new THREE.BufferAttribute(verts, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    this.geometry = geo;

    this.material = new THREE.MeshBasicMaterial({
      map: this.texture, transparent: true, depthWrite: false, side: THREE.DoubleSide,
      polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3,
      toneMapped: false,
    });
    this.mesh = new THREE.Mesh(geo, this.material);
    this.mesh.renderOrder = 4;
    this.mesh.castShadow = false;
    this.mesh.receiveShadow = false;
    this.mesh.frustumCulled = false;

    // --- blend state
    this.expr = 'calm';
    this.cur = { ...ZERO };
    this.target = { ...EXPR_TARGETS.calm };
    this.overrides = {};
    this.blendDur = 0.24;
    this.blendT = 1;
    this.from = { ...ZERO };
    this.blinkT = 2.2 + Math.random() * 2.8;
    this.blinkVal = 0;
    this.blinkPhase = 0;
    this.drawCount = 0;
    this._lastDrawSig = '';
    this._t = 0;
    this.p = { expr: 'calm', lookX: 0, lookY: 0, eyeOpen: 1 };
    this.draw();
  }

  /** set a new expression target (numeric fields can be overridden per call) */
  setExpr(name, opts = {}) {
    const base = EXPR_TARGETS[name] ? { ...EXPR_TARGETS[name] } : { ...EXPR_TARGETS.calm };
    const dur = opts.dur ?? (name === 'sleepy' ? 0.35 : name === 'curious' ? 0.2 : (this.expr === 'angry' || name === 'angry' ? 0.18 : 0.24));
    this.from = { ...this.cur };
    this.expr = name;
    this.target = { ...base };
    this.blendDur = dur;
    this.blendT = 0;
    if (opts.instant) {
      this.cur = { ...base };
      this.blendT = 1;
      this.draw();
    }
  }

  /** gaze / live override: look offsets in normalized −1..1 (applied on top of the blend) */
  setLook(x, y) {
    this.overrides.lookX = clamp(x, -1, 1);
    this.overrides.lookY = clamp(y, -1, 1);
  }

  setPulse(v) { this.overrides.pulse = clamp(v, 0, 1); }
  setTremble(v) { this.overrides.tremble = clamp(v, 0, 2.4); }

  /** v7.1.2 — force an immediate blink (tap / pet reaction feedback) */
  blink() { this.blinkPhase = 1; this.blinkT = 2.2 + Math.random() * 2.6; }

  update(dt) {
    this._t += dt;
    if (this.blendT < 1) {
      this.blendT = Math.min(1, this.blendT + dt / Math.max(0.01, this.blendDur));
      const k = easeInOutQuad(this.blendT);
      for (const key of Object.keys(ZERO)) {
        const a = this.from[key] ?? 0, b = this.target[key] ?? 0;
        this.cur[key] = a + (b - a) * k;
      }
    }
    // periodic blink in calm / curious / happy
    if (['calm', 'curious', 'happy'].includes(this.expr)) {
      this.blinkT -= dt;
      if (this.blinkT <= 0) { this.blinkPhase = 1; this.blinkT = 2.4 + Math.random() * 3.2; }
    }
    if (this.blinkPhase > 0) {
      this.blinkPhase -= dt / 0.16;
      if (this.blinkPhase <= 0) { this.blinkPhase = 0; this.blinkVal = 0; }
      else {
        const ph = 1 - Math.abs(this.blinkPhase * 2 - 1); // 0→1→0
        this.blinkVal = ph;
      }
    }
    this.draw();
  }

  draw() {
    const c = this.cur, ov = this.overrides;
    const lookX = (c.lookX || 0) + (ov.lookX != null ? ov.lookX * 12 : 0);
    const lookY = (c.lookY || 0) - (ov.lookY != null ? ov.lookY * 6 : 0);
    const pulse = (c.pulse || 0) + (ov.pulse || 0) * 0.0;
    const tremble = (c.tremble || 0) + (ov.tremble || 0);
    const blink = this.blinkVal;
    // signature to skip identical redraws
    const sig = [
      c.eyeOpen, c.eyeArc, c.eyeFlat, c.eyeHalf, c.eyeScaleL, c.eyeScaleR, c.eyeRaiseL, c.eyeRaiseR,
      c.mouthSmile, c.mouthFrown, c.mouthO, c.mouthGrit, c.mouthFlat, c.browAngle, c.browCurious,
      c.browTilt, c.vein, c.ko, Math.round(lookX * 2), Math.round(lookY * 2),
      Math.round(blink * 20), Math.round(pulse * 10), Math.round(tremble * 10),
    ].join(',');
    if (sig === this._lastDrawSig) return;
    this._lastDrawSig = sig;
    this.drawCount++;
    this.p.expr = this.expr; this.p.lookX = lookX / 12; this.p.lookY = lookY / 12; this.p.eyeOpen = c.eyeOpen * (1 - blink * 0.92);

    const ctx = this.ctx;
    ctx.clearRect(0, 0, CW, CH);
    ctx.save();
    if (tremble > 0.01) {
      const jx = Math.sin(this._t * 71) * tremble * 1.8, jy = Math.cos(this._t * 59) * tremble * 1.4;
      ctx.translate(jx, jy);
    }

    const r = this.eyeR;
    const gap = this.eyeGap;
    const cxL = CW / 2 - gap / 2, cxR = CW / 2 + gap / 2;
    // v7.1: the whole face sits a touch higher and the mouth a little closer to the eye line, so on low
    // flat bodies (blue pebble) the mouth never slides under the curved lower edge in the battle camera
    const eyeY = CH / 2 - r * 0.62;

    const open = c.eyeOpen * (1 - blink * 0.94);
    const drawDot = (cx, raise, scale, isLeft) => {
      const a = clamp(1 - Math.max(c.eyeArc, c.eyeFlat, c.ko), 0, 1);
      if (a > 0.01) {
        const rx = r * scale * (1 - 0.08 * c.eyeHalf);
        const ry = r * scale * (0.10 + 0.90 * open) * (1 - 0.42 * c.eyeHalf);
        ctx.save();
        ctx.globalAlpha = a;
        ctx.fillStyle = INK;
        ctx.beginPath();
        ctx.ellipse(cx + lookX, eyeY + raise + lookY, rx, Math.max(1.2, ry), 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
    };

    const drawArc = (cx, raise, isLeft) => {
      if (c.eyeArc <= 0.01) return;
      ctx.save();
      ctx.globalAlpha = clamp(c.eyeArc, 0, 1);
      ctx.strokeStyle = INK;
      ctx.lineWidth = r * 0.6;
      ctx.lineCap = 'round';
      ctx.beginPath();
      // minimal "^ ^" arc: upward opening downwards (∩ shape)
      ctx.arc(cx + lookX * 0.5, eyeY + raise + r * 1.15, r * 1.32, Math.PI * 1.17, Math.PI * 1.83);
      ctx.stroke();
      ctx.restore();
    };

    const drawFlat = (cx, raise) => {
      if (c.eyeFlat <= 0.01) return;
      ctx.save();
      ctx.globalAlpha = clamp(c.eyeFlat, 0, 1);
      ctx.strokeStyle = INK;
      ctx.lineWidth = r * 0.58;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(cx - r * 1.35, eyeY + raise + lookY * 0.4);
      ctx.lineTo(cx + r * 1.35, eyeY + raise + lookY * 0.4);
      ctx.stroke();
      ctx.restore();
    };

    const drawHalfLid = (cx, raise) => {
      if (c.eyeHalf <= 0.01) return;
      ctx.save();
      ctx.globalAlpha = clamp(c.eyeHalf, 0, 1);
      ctx.strokeStyle = INK;
      ctx.lineWidth = r * 0.58;
      ctx.lineCap = 'round';
      // the lid line sits across the top of the narrowed bead dot
      const lidY = eyeY + raise + lookY - r * 0.62;
      ctx.beginPath();
      ctx.moveTo(cx + lookX - r * 1.25, lidY + r * 0.18);
      ctx.lineTo(cx + lookX + r * 1.25, lidY - r * 0.1);
      ctx.stroke();
      ctx.restore();
    };

    const drawKo = (cx, raise) => {
      if (c.ko <= 0.01) return;
      ctx.save();
      ctx.globalAlpha = clamp(c.ko, 0, 1);
      ctx.strokeStyle = INK;
      ctx.lineWidth = r * 0.58;
      ctx.lineCap = 'round';
      const s = r * 1.25;
      ctx.beginPath();
      ctx.moveTo(cx - s, eyeY + raise - s); ctx.lineTo(cx + s, eyeY + raise + s);
      ctx.moveTo(cx + s, eyeY + raise - s); ctx.lineTo(cx - s, eyeY + raise + s);
      ctx.stroke();
      ctx.restore();
    };

    // eyes
    drawDot(cxL, c.eyeRaiseL, c.eyeScaleL, true);
    drawDot(cxR, c.eyeRaiseR, c.eyeScaleR, false);
    drawArc(cxL, c.eyeRaiseL, true);
    drawArc(cxR, c.eyeRaiseR, false);
    drawFlat(cxL, c.eyeRaiseL); drawFlat(cxR, c.eyeRaiseR);
    drawHalfLid(cxL, c.eyeRaiseL); drawHalfLid(cxR, c.eyeRaiseR);
    drawKo(cxL, c.eyeRaiseL); drawKo(cxR, c.eyeRaiseR);

    // ---- brows
    ctx.save();
    ctx.strokeStyle = INK;
    ctx.lineCap = 'round';
    if (c.browAngle > 0.01) {
      const w = r * (0.5 + 0.12 * pulse);
      ctx.globalAlpha = clamp(c.browAngle, 0, 1);
      ctx.lineWidth = w;
      const byL = eyeY + c.eyeRaiseL - r * 1.75;
      const byR = eyeY + c.eyeRaiseR - r * 1.75;
      // V-brows: outer ends high, inner ends low toward the nose bridge
      ctx.beginPath();
      ctx.moveTo(cxL - r * 1.15, byL - r * 0.42); ctx.lineTo(cxL + r * 1.05, byL + r * 0.42);
      ctx.moveTo(cxR + r * 1.15, byR - r * 0.42); ctx.lineTo(cxR - r * 1.05, byR + r * 0.42);
      ctx.stroke();
    }
    if (c.browCurious > 0.01) {
      ctx.globalAlpha = clamp(c.browCurious, 0, 1);
      ctx.lineWidth = r * 0.44;
      const by = eyeY + c.eyeRaiseL - r * 1.72;
      ctx.beginPath();
      ctx.moveTo(cxL - r * 0.95, by + r * 0.32); ctx.lineTo(cxL + r * 0.9, by - r * 0.3);
      ctx.stroke();
    }
    if (c.browTilt > 0.01) {
      ctx.globalAlpha = clamp(c.browTilt, 0, 1);
      ctx.lineWidth = r * 0.44;
      const by = eyeY + c.eyeRaiseR - r * 1.75;
      ctx.beginPath();
      ctx.moveTo(cxR - r * 0.9, by - r * 0.3); ctx.lineTo(cxR + r * 1.0, by + r * 0.35);
      ctx.stroke();
    }
    ctx.restore();

    // ---- mouth
    const my = CH / 2 + r * 1.92;
    ctx.save();
    ctx.strokeStyle = MOUTH_INK;
    ctx.fillStyle = MOUTH_INK;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    if (c.mouthSmile > 0.01) {
      ctx.globalAlpha = clamp(c.mouthSmile, 0, 1);
      ctx.lineWidth = r * 0.42;
      ctx.beginPath();
      ctx.moveTo(CW / 2 - r * 0.95, my - r * 0.1);
      ctx.quadraticCurveTo(CW / 2, my + r * 0.85, CW / 2 + r * 0.95, my - r * 0.1);
      ctx.stroke();
    }
    if (c.mouthO > 0.01) {
      ctx.globalAlpha = clamp(c.mouthO, 0, 1);
      ctx.lineWidth = r * 0.36;
      ctx.beginPath();
      ctx.arc(CW / 2 + r * 0.15, my, r * 0.36, 0, Math.PI * 2);
      ctx.stroke();
    }
    if (c.mouthFlat > 0.01) {
      ctx.globalAlpha = clamp(c.mouthFlat, 0, 1);
      ctx.lineWidth = r * 0.36;
      ctx.beginPath();
      ctx.moveTo(CW / 2 - r * 0.62, my); ctx.lineTo(CW / 2 + r * 0.62, my);
      ctx.stroke();
    }
    if (c.mouthFrown > 0.01) {
      ctx.globalAlpha = clamp(c.mouthFrown, 0, 1);
      ctx.lineWidth = r * 0.4;
      ctx.beginPath();
      ctx.moveTo(CW / 2 - r * 0.62, my + r * 0.26);
      ctx.quadraticCurveTo(CW / 2, my - r * 0.42, CW / 2 + r * 0.62, my + r * 0.26);
      ctx.stroke();
    }
    if (c.mouthGrit > 0.01) {
      ctx.globalAlpha = clamp(c.mouthGrit, 0, 1);
      const w = r * 3.0 * (1 + 0.05 * pulse), h = r * 1.32;
      const x0 = CW / 2 - w / 2, y0 = my - h / 2 + r * 0.1;
      const rr = h * 0.42;
      ctx.beginPath();
      ctx.moveTo(x0 + rr, y0);
      ctx.lineTo(x0 + w - rr, y0); ctx.quadraticCurveTo(x0 + w, y0, x0 + w, y0 + rr);
      ctx.lineTo(x0 + w, y0 + h - rr); ctx.quadraticCurveTo(x0 + w, y0 + h, x0 + w - rr, y0 + h);
      ctx.lineTo(x0 + rr, y0 + h); ctx.quadraticCurveTo(x0, y0 + h, x0, y0 + h - rr);
      ctx.lineTo(x0, y0 + rr); ctx.quadraticCurveTo(x0, y0, x0 + rr, y0);
      ctx.closePath();
      ctx.fillStyle = TEETH_FILL;
      ctx.fill();
      ctx.strokeStyle = INK;
      ctx.lineWidth = r * 0.34;
      ctx.stroke();
      // teeth dividers
      ctx.lineWidth = r * 0.24;
      const nDiv = 3;
      for (let i = 1; i <= nDiv; i++) {
        const xx = x0 + (w * i) / (nDiv + 1);
        ctx.beginPath(); ctx.moveTo(xx, y0 + r * 0.16); ctx.lineTo(xx, y0 + h - r * 0.16); ctx.stroke();
      }
      ctx.beginPath(); ctx.moveTo(x0 + r * 0.35, y0 + h / 2); ctx.lineTo(x0 + w - r * 0.35, y0 + h / 2); ctx.stroke();
    }
    ctx.restore();

    // ---- subtle red anger vein pulse (top-right of the brow line)
    if (c.vein > 0.01) {
      const pulseK = 0.82 + 0.18 * Math.sin(this._t * 11.5);
      ctx.save();
      ctx.globalAlpha = clamp(c.vein * pulseK, 0, 1);
      ctx.strokeStyle = VEIN_RED;
      ctx.lineWidth = r * 0.36;
      ctx.lineCap = 'round';
      const vx = CW / 2 + gap * 0.56, vy = eyeY - r * 3.15;
      const s = r * (0.9 + 0.12 * Math.sin(this._t * 11.5));
      for (let q = 0; q < 4; q++) {
        ctx.save();
        ctx.translate(vx, vy);
        ctx.rotate(q * Math.PI / 2 + Math.PI / 4);
        ctx.beginPath();
        ctx.arc(s * 0.72, 0, s * 0.72, Math.PI * 0.62, Math.PI * 1.38);
        ctx.stroke();
        ctx.restore();
      }
      ctx.restore();
    }

    ctx.restore();
    this.texture.needsUpdate = true;
  }

  dispose() {
    this.geometry.dispose();
    this.material.dispose();
    this.texture.dispose();
  }
}
