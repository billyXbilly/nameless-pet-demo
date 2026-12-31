import * as THREE from 'three';
import { clamp, TAU, registerCanvasRedraw } from './utils.js';
import { seedPoint } from './seedShape.js';

/* ==================================================================
   v3 face — a high-resolution 2D CanvasTexture painted onto a thin curved
   decal patch that hugs the pet's front surface (no protruding 3D eyeballs).

   The face is laid out in angular coordinates on the body front:
     phi   : horizontal angle from +z (radians, ±FACE_W_RAD)
     theta : elevation angle (radians, FACE_TH_MIN .. FACE_TH_MAX)
   The canvas is drawn with an isotropic px-per-radian scale so circles stay round.

   Expressions (original — no third-party character likeness):
     neutral / happy / excited / curious / sulk / shy / angry / ko
   The angry face is the high-density one: bulging eyes with pin-prick jittering
   pupils, thick V brows, furrowed glabella creases, side tremble arcs (( )),
   clenched grid teeth, a popping forehead vein and sweat drops.
================================================================== */

export const FACE_W_RAD = 0.86;
export const FACE_TH_MAX = 0.52;
export const FACE_TH_MIN = -0.66;

const CW = 768;
const CH = 585;
const SC = 480; // px per radian (same on both axes)
const CX = CW / 2;
const CY = CH / 2;
const TH_MID = (FACE_TH_MAX + FACE_TH_MIN) / 2;

const INK = '#2b1c1a';
const INK_SOFT = '#402f26';
const CHEEK = '#F3A493';
const MOUTH_DARK = '#6e2f2b';
const TONGUE = '#f39a90';
const TEETH = '#fffdf3';
const BLUSH = [255, 118, 132];

const xr = (phi) => CX + phi * SC;
const yr = (th) => CY - (th - TH_MID) * SC;

function ellipsePath(ctx, cx, cy, rx, ry, rot = 0) {
  ctx.beginPath();
  ctx.ellipse(cx, cy, Math.max(0.01, rx), Math.max(0.01, ry), rot, 0, TAU);
}

function roundedRectPath(ctx, x, y, w, h, r) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.lineTo(x + w - rr, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rr);
  ctx.lineTo(x + w, y + h - rr);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
  ctx.lineTo(x + rr, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rr);
  ctx.lineTo(x, y + rr);
  ctx.quadraticCurveTo(x, y, x + rr, y);
  ctx.closePath();
}

function star4Path(ctx, cx, cy, r, inner = 0.3) {
  ctx.beginPath();
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * TAU - Math.PI / 2;
    const rr = i % 2 === 0 ? r : r * inner;
    const x = cx + Math.cos(a) * rr, y = cy + Math.sin(a) * rr;
    if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  }
  ctx.closePath();
}

export class FaceTexture {
  constructor({ eye = { gap: 0.232, r: 0.092 }, body = null } = {}) {
    this.canvas = document.createElement('canvas');
    this.canvas.width = CW;
    this.canvas.height = CH;
    this.ctx = this.canvas.getContext('2d');
    this.texture = new THREE.CanvasTexture(this.canvas);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.texture.anisotropy = 8;
    this.texture.generateMipmaps = true;

    // v5: the two matte-black dots sit in the classic cute mascot lower-face band (~44% of the body
    // height from the bottom → theta ≈ −0.06 rad on the chubby seed), slightly larger, warmly spaced
    this.eyePhi = clamp((eye.gap ?? 0.246) * 1.12, 0.16, 0.31);
    this.eyeTheta = -0.06;
    this.eyeR = clamp((eye.r ?? 0.104) * 1.72, 0.155, 0.205);
    this.mouthTheta = -0.155;

    // v6: deadpan dot radius in world units → ~5 virtual dots across on a 64–96 dot wide body
    // (Andrew v6 spec: eye 0.06B–0.08B → here 0.06B diameter)
    this.dotWorldR = 0.0300 * clamp((eye.r ?? 0.098) / 0.098, 0.85, 1.15);
    this.body = body || null;
    this._metrics();

    this.p = null;
    this.lastSig = '';
    this.lastDrawAt = -1e9;
    this.drawCount = 0;
    this.render({ expr: 'deadpan', eyeOpen: 1 }, true);
  }

  /* pixel radii that map a canvas ellipse to a visually round dot on the curved body surface:
     the decal is uniform in (phi, theta) radians, but the surface stretch differs per axis. */
  _metrics() {
    let dPhi = 0.36, dTh = 0.55;
    const bd = this.body;
    if (bd && bd.a && bd.b && bd.c) {
      try {
        const e = 0.01;
        const pt = (phi, th) => seedPoint(
          new THREE.Vector3(Math.cos(th) * Math.sin(phi), Math.sin(th), Math.cos(th) * Math.cos(phi)).normalize(),
          bd.a, bd.b, bd.c, bd.morph || null, new THREE.Vector3(),
        );
        const p0 = pt(this.eyePhi, this.eyeTheta);
        const d1 = p0.distanceTo(pt(this.eyePhi + e, this.eyeTheta)) / e;
        const d2 = p0.distanceTo(pt(this.eyePhi, this.eyeTheta + e)) / e;
        if (Number.isFinite(d1) && d1 > 0.05) dPhi = d1;
        if (Number.isFinite(d2) && d2 > 0.05) dTh = d2;
      } catch (err) { /* keep fallback metric */ }
    }
    this.dotRx = this.dotWorldR * SC / dPhi;
    this.dotRy = this.dotWorldR * SC / dTh;
  }

  /* ------------------------------------------------------------------ public */
  render(raw, force = false) {
    const p = {
      expr: raw.expr || 'neutral',
      lookX: clamp(raw.lookX ?? 0, -1, 1),
      lookY: clamp(raw.lookY ?? 0, -1, 1),
      lookGain: clamp(raw.lookGain ?? 0.42, 0.2, 0.9),
      eyeOpen: clamp(raw.eyeOpen ?? 1, 0, 1.3),
      eyeWide: clamp(raw.eyeWide ?? 1, 0.75, 1.4),
      smile: clamp(raw.smile ?? 0.6, -1.3, 1.5),
      mouthOpen: clamp(raw.mouthOpen ?? 0, 0, 1),
      blush: clamp(raw.blush ?? 0.4, 0, 1.2),
      tremble: clamp(raw.tremble ?? 0, 0, 2.5),
      intensity: clamp(raw.intensity ?? 0.5, 0, 1),
      t: raw.t ?? 0,
    };
    const q = (v, s) => Math.round(v / s) * s;
    let sig = [p.expr, q(p.lookX, 0.04), q(p.lookY, 0.04), q(p.lookGain, 0.08), q(p.eyeOpen, 0.04), q(p.eyeWide, 0.04),
      q(p.smile, 0.08), q(p.mouthOpen, 0.06), q(p.blush, 0.08), q(p.tremble, 0.2), q(p.intensity, 0.1)].join('|');
    if (p.tremble > 0.2 || p.expr === 'angry' || p.expr === 'excited') sig += '|' + Math.floor(p.t * 15);
    if (!force && sig === this.lastSig) return false;
    const now = (typeof performance !== 'undefined' ? performance.now() : Date.now());
    if (!force && now - this.lastDrawAt < 40) return false;
    this.lastSig = sig;
    this.lastDrawAt = now;
    this.drawCount++;
    this.p = p;
    this.paint(p);
    this.texture.needsUpdate = true;
    return true;
  }

  /* ------------------------------------------------------------------ dispatch */
  paint(p) {
    const ctx = this.ctx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, CW, CH);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.globalAlpha = 1;
    ctx.setLineDash([]);

    const angry = p.expr === 'angry';
    const jAmt = angry ? (0.55 + 0.45 * p.intensity) : p.tremble * 0.35;
    const jx = (Math.sin(p.t * 41.3) * 0.6 + Math.sin(p.t * 67.7 + 1.3) * 0.4) * SC * 0.013 * jAmt;
    const jy = (Math.sin(p.t * 53.1 + 0.7) * 0.6 + Math.sin(p.t * 79.3) * 0.4) * SC * 0.010 * jAmt;

    // v4.1: every calm/normal expression is the deadpan two-dot face from the concept sheet.
    // ONLY anger / battle (detailed high-intensity face) and KO (X eyes) leave it.
    switch (p.expr) {
      case 'angry': this._paintAngry(ctx, p, jx, jy); break;
      case 'ko': this._paintKo(ctx, p); break;
      default: this._paintDeadpan(ctx, p); break;
    }
    ctx.globalAlpha = 1;
  }

  /* ------------------------------------------------------------------ v4.1 deadpan face: two small matte-black dots only
     (no brows, no mouth, no blush). A tiny pointer/camera look shift moves the dots,
     and a blink / sleep closes them into two flat horizontal slits. */
  _paintDeadpan(ctx, p) {
    const closed = p.eyeOpen <= 0.18;
    const shift = closed ? 0.3 : 1;
    const gain = p.lookGain ?? 0.42;
    // v6 pixel-sheet gloss: one soft cream highlight block on the upper-left crown
    if (!closed) {
      ctx.save();
      ctx.fillStyle = 'rgba(255, 252, 244, 0.9)';
      ctx.beginPath();
      ctx.ellipse(xr(-0.44), yr(0.34), 0.155 * SC, 0.062 * SC, -0.38, 0, TAU);
      ctx.fill();
      ctx.restore();
    }
    // v6 pixel-sheet cheeks: soft flat rose blocks just below-outside each dot (no hands, all face)
    const cheekA = closed ? 0.42 : clamp(Math.max(0.64, p.blush ?? 0.6), 0, 1) * 0.86;
    if (cheekA > 0.04) {
      ctx.save();
      ctx.fillStyle = CHEEK;
      ctx.globalAlpha = cheekA;
      for (const side of [-1, 1]) {
        const bx = xr(side * (this.eyePhi + 0.215));
        const by = yr(this.eyeTheta - 0.118);
        ctx.beginPath();
        ctx.ellipse(bx, by, this.dotRx * 1.55, this.dotRy * 0.92, 0, 0, TAU);
        ctx.fill();
      }
      ctx.restore();
    }
    for (const side of [-1, 1]) {
      // a whisper of natural asymmetry from the sheet: the right-hand dot sits a hair higher
      const cx = xr(side * this.eyePhi) + p.lookX * this.dotRx * gain * shift;
      const cy = yr(this.eyeTheta + (side > 0 ? 0.022 : 0)) - p.lookY * this.dotRy * gain * shift;
      const rx = this.dotRx, ry = this.dotRy;
      ctx.save();
      if (closed) {
        // sleeping: two clean flat slits (no round dot)
        const w = rx * 2.1, h = Math.max(3, ry * 0.52);
        ctx.fillStyle = INK;
        ctx.beginPath();
        if (ctx.roundRect) ctx.roundRect(cx - w / 2, cy - h / 2, w, h, h * 0.35);
        else roundedRectPath(ctx, cx - w / 2, cy - h / 2, w, h, h * 0.35);
        ctx.fill();
        ctx.restore();
        continue;
      }
      // flat matte ink dot — crisp after the virtual-dot downsample
      ctx.fillStyle = INK;
      ctx.beginPath();
      ctx.ellipse(cx, cy, rx, ry, 0, 0, TAU);
      ctx.fill();
      ctx.restore();
    }
  }

  /* ------------------------------------------------------------------ shared parts */
  _blush(ctx, a) {
    if (a <= 0.02) return;
    const R = this.eyeR * SC;
    for (const side of [-1, 1]) {
      const bx = xr(side * (this.eyePhi + this.eyeR * 1.0 + 0.115));
      const by = yr(this.eyeTheta - this.eyeR * 0.82);
      const rx = R * 1.04, ry = R * 0.66;
      const g = ctx.createRadialGradient(bx, by, 0, bx, by, rx);
      g.addColorStop(0, `rgba(${BLUSH[0]},${BLUSH[1]},${BLUSH[2]},${0.62 * a})`);
      g.addColorStop(0.55, `rgba(${BLUSH[0]},${BLUSH[1]},${BLUSH[2]},${0.33 * a})`);
      g.addColorStop(1, `rgba(${BLUSH[0]},${BLUSH[1]},${BLUSH[2]},0)`);
      ctx.save();
      ctx.translate(bx, by); ctx.scale(1, ry / rx); ctx.translate(-bx, -by);
      ctx.fillStyle = g;
      ctx.beginPath(); ctx.arc(bx, by, rx, 0, TAU); ctx.fill();
      ctx.restore();
    }
  }

  _blushHatch(ctx, a) {
    if (a <= 0.05) return;
    const R = this.eyeR * SC;
    ctx.strokeStyle = `rgba(232,92,108,${0.55 * a})`;
    ctx.lineWidth = R * 0.045;
    for (const side of [-1, 1]) {
      const bx = xr(side * (this.eyePhi + this.eyeR * 1.0 + 0.115));
      const by = yr(this.eyeTheta - this.eyeR * 0.82);
      for (let i = -1; i <= 1; i++) {
        ctx.beginPath();
        ctx.moveTo(bx + i * R * 0.22 - R * 0.07, by + R * 0.14);
        ctx.lineTo(bx + i * R * 0.22 + R * 0.07, by - R * 0.14);
        ctx.stroke();
      }
    }
  }

  // brow: inner/outer are vertical offsets in radians relative to the resting brow line
  _brow(ctx, side, { inner = 0, outer = 0, thick = 0.11, alpha = 0.7, arch = 0.4, len = 1 } = {}) {
    const R = this.eyeR * SC;
    const baseTh = this.eyeTheta + this.eyeR + 0.085;
    const inPhi = this.eyePhi - this.eyeR * 0.80 * len;
    const outPhi = this.eyePhi + this.eyeR * 1.02 * len;
    const x0 = xr(side * inPhi), x1 = xr(side * outPhi);
    const yIn = yr(baseTh + inner);
    const yOut = yr(baseTh + outer);
    const mx = (x0 + x1) / 2;
    const my = (yIn + yOut) / 2 - R * arch * 0.55;
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.strokeStyle = INK;
    ctx.lineWidth = R * thick;
    ctx.beginPath();
    ctx.moveTo(x0, yIn);
    ctx.quadraticCurveTo(mx, my, x1, yOut);
    ctx.stroke();
    ctx.restore();
  }

  _sparkle(ctx, x, y, r, color) {
    ctx.fillStyle = color;
    star4Path(ctx, x, y, r, 0.24);
    ctx.fill();
  }

  /* ------------------------------------------------------------------ eye
     mode: round | sparkle | droop | angry | happyArc | x
     opts: sizeMul, openMul, pupilScale, lookAmtX, lookAmtY, offX, offY, jx, jy, lidThick */
  _eye(ctx, side, p, mode, opts = {}) {
    const cx = xr(side * this.eyePhi);
    const cy = yr(this.eyeTheta);
    const R = this.eyeR * SC;
    const wide = p.eyeWide * (opts.sizeMul ?? 1) * (mode === 'angry' ? 1.1 : 1);
    const rx = R * wide;
    const jx = opts.jx ?? 0, jy = opts.jy ?? 0;

    /* --- X eyes (knocked out) --- */
    if (mode === 'x') {
      const r = R * 1.02;
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(side * 0.08);
      ctx.strokeStyle = INK;
      ctx.lineWidth = R * 0.27;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(-r, -r); ctx.quadraticCurveTo(r * 0.12, 0, r, r);
      ctx.moveTo(r, -r); ctx.quadraticCurveTo(-r * 0.12, 0, -r, r);
      ctx.stroke();
      ctx.restore();
      return;
    }

    /* --- happy closed arc (∩) --- */
    if (mode === 'happyArc') {
      ctx.save();
      ctx.strokeStyle = INK;
      ctx.lineWidth = R * 0.17;
      ctx.lineCap = 'round';
      const w = rx * 1.02;
      ctx.beginPath();
      ctx.moveTo(cx - w, cy + rx * 0.22);
      ctx.quadraticCurveTo(cx, cy - rx * 1.02, cx + w, cy + rx * 0.22);
      ctx.stroke();
      // tiny lash flick on the outer corner
      ctx.lineWidth = R * 0.09;
      ctx.beginPath();
      ctx.moveTo(cx + side * w * 1.02, cy + rx * 0.16);
      ctx.lineTo(cx + side * w * 1.24, cy - rx * 0.02);
      ctx.stroke();
      ctx.restore();
      return;
    }

    /* --- closed lids (blink / sleep) --- */
    const open = p.eyeOpen * (opts.openMul ?? 1);
    if (open <= 0.16) {
      ctx.save();
      ctx.strokeStyle = INK;
      ctx.lineWidth = R * 0.11;
      ctx.lineCap = 'round';
      const w = rx * 0.92;
      const sag = open <= 0.04 ? 0.42 : 0.3;
      ctx.beginPath();
      ctx.moveTo(cx - w, cy - R * 0.02);
      ctx.quadraticCurveTo(cx, cy + R * sag, cx + w, cy - R * 0.02);
      ctx.stroke();
      // lash ticks
      ctx.lineWidth = R * 0.07;
      ctx.beginPath();
      ctx.moveTo(cx + side * w * 0.85, cy + R * 0.1);
      ctx.lineTo(cx + side * w * 1.1, cy + R * 0.02);
      ctx.stroke();
      ctx.restore();
      return;
    }

    const angry = mode === 'angry';
    const droop = mode === 'droop';
    const round = angry ? 0.86 : (opts.round ?? 0.97);
    const ryMax = rx * round;
    const ry = Math.max(rx * 0.08, ryMax * Math.min(1.12, open));

    // angled lid (clips the eye): inner→outer in canvas coords
    let lid = null;
    if (angry || droop) {
      const innerX = cx - side * rx, outerX = cx + side * rx;
      if (angry) {
        // glaring: top lid drops toward the nose bridge
        lid = {
          x0: innerX - side * rx * 0.25, y0: cy - ry * 0.10,
          cq: { x: cx, y: cy - ry * 0.95 },
          x1: outerX + side * rx * 0.25, y1: cy - ry * 1.28,
          thick: 0.24,
        };
      } else {
        // droopy: outer corner sags
        lid = {
          x0: innerX - side * rx * 0.2, y0: cy - ry * 1.05,
          cq: { x: cx, y: cy - ry * 0.9 },
          x1: outerX + side * rx * 0.25, y1: cy - ry * 0.1,
          thick: 0.16,
        };
      }
    }
    const belowLidPath = () => {
      ctx.beginPath();
      ctx.moveTo(lid.x0, lid.y0);
      ctx.quadraticCurveTo(lid.cq.x, lid.cq.y, lid.x1, lid.y1);
      ctx.lineTo(lid.x1, cy + ry * 2.6);
      ctx.lineTo(lid.x0, cy + ry * 2.6);
      ctx.closePath();
    };

    /* ---- sclera + iris, clipped to the eye (and lid) ---- */
    ctx.save();
    ellipsePath(ctx, cx, cy, rx, ry);
    ctx.clip();
    if (lid) {
      belowLidPath();
      ctx.clip();
    }
    // sclera
    const sg = ctx.createRadialGradient(cx, cy - ry * 0.25, rx * 0.08, cx, cy, rx * 1.12);
    sg.addColorStop(0, '#ffffff');
    sg.addColorStop(0.68, '#fdfaf3');
    sg.addColorStop(1, '#eae0d1');
    ctx.fillStyle = sg;
    ctx.fillRect(cx - rx - 4, cy - ry - 4, rx * 2 + 8, ry * 2 + 8);

    // angry: faint veins creeping in from the corners
    if (angry) {
      ctx.strokeStyle = `rgba(206,54,38,${0.55 * (0.45 + 0.55 * p.intensity)})`;
      ctx.lineWidth = rx * 0.03;
      for (const s2 of [-1, 1]) {
        const bx0 = cx + s2 * rx * 0.98, by0 = cy - ry * 0.62 + jy;
        ctx.beginPath();
        ctx.moveTo(bx0, by0);
        ctx.quadraticCurveTo(cx + s2 * rx * 0.72, cy - ry * 0.42, cx + s2 * rx * 0.54, cy - ry * 0.22);
        ctx.moveTo(bx0, by0 + ry * 0.34);
        ctx.quadraticCurveTo(cx + s2 * rx * 0.76, cy - ry * 0.08, cx + s2 * rx * 0.58, cy + ry * 0.04);
        ctx.moveTo(bx0, by0 + ry * 0.66);
        ctx.quadraticCurveTo(cx + s2 * rx * 0.8, cy + ry * 0.2, cx + s2 * rx * 0.66, cy + ry * 0.28);
        ctx.stroke();
      }
    }

    // iris + pupil
    const pScale = opts.pupilScale ?? (angry ? 0.38 : 1);
    const irisR = rx * 0.63 * pScale;
    const lookAmtX = opts.lookAmtX ?? 0.30;
    const lookAmtY = opts.lookAmtY ?? 0.30;
    const px = cx + (opts.offX ?? 0) + p.lookX * rx * lookAmtX + jx;
    const py = cy + (opts.offY ?? 0) + ry * 0.03 - p.lookY * ry * lookAmtY + jy;

    const ig = ctx.createRadialGradient(px - irisR * 0.3, py - irisR * 0.34, irisR * 0.04, px, py, irisR * 1.1);
    ig.addColorStop(0, angry ? '#7b4a32' : '#7a563d');
    ig.addColorStop(0.45, '#3f2a1c');
    ig.addColorStop(1, '#170f0b');
    ctx.fillStyle = ig;
    ctx.beginPath(); ctx.arc(px, py, irisR, 0, TAU); ctx.fill();

    // warm lower iris glow + deep pupil
    ctx.save();
    ctx.beginPath(); ctx.arc(px, py, irisR, 0, TAU); ctx.clip();
    const lg = ctx.createLinearGradient(px, py, px, py + irisR * 1.1);
    lg.addColorStop(0, 'rgba(214,140,78,0)');
    lg.addColorStop(1, angry ? 'rgba(228,110,64,0.42)' : 'rgba(226,150,84,0.55)');
    ctx.fillStyle = lg;
    ctx.fillRect(px - irisR, py - irisR, irisR * 2, irisR * 2);
    ctx.fillStyle = '#0c0806';
    ctx.beginPath(); ctx.arc(px, py, irisR * (angry ? 0.52 : 0.54), 0, TAU); ctx.fill();
    ctx.restore();

    // highlights
    if (angry) {
      // tiny fierce pin-point glint only
      ctx.fillStyle = 'rgba(255,255,255,0.95)';
      ctx.beginPath(); ctx.arc(px - irisR * 0.32, py - irisR * 0.36, irisR * 0.2, 0, TAU); ctx.fill();
    } else {
      ctx.fillStyle = 'rgba(255,255,255,0.97)';
      ctx.beginPath();
      ctx.ellipse(px - irisR * 0.34, py - irisR * 0.38, irisR * 0.30, irisR * 0.24, -0.5, 0, TAU);
      ctx.fill();
      ctx.beginPath(); ctx.arc(px + irisR * 0.36, py + irisR * 0.34, irisR * 0.125, 0, TAU); ctx.fill();
      if (mode === 'sparkle') {
        this._sparkle(ctx, px - irisR * 0.02, py - irisR * 0.04, irisR * 0.54, 'rgba(255,255,255,0.94)');
        this._sparkle(ctx, px + irisR * 0.54, py + irisR * 0.04, irisR * 0.22, 'rgba(255,244,196,0.95)');
        ctx.fillStyle = 'rgba(255,255,255,0.85)';
        ctx.beginPath(); ctx.arc(px - irisR * 0.56, py + irisR * 0.42, irisR * 0.085, 0, TAU); ctx.fill();
      }
    }
    ctx.restore(); // clips

    /* ---- outline ---- */
    ctx.save();
    if (lid) {
      ellipsePath(ctx, cx, cy, rx, ry);
      ctx.clip();
      belowLidPath();
      ctx.clip();
    }
    ctx.strokeStyle = INK;
    ctx.lineWidth = rx * 0.088;
    ellipsePath(ctx, cx, cy, rx, ry);
    ctx.stroke();
    ctx.restore();

    if (lid) {
      ctx.save();
      ctx.strokeStyle = INK;
      ctx.lineWidth = rx * lid.thick;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(lid.x0, lid.y0);
      ctx.quadraticCurveTo(lid.cq.x, lid.cq.y, lid.x1, lid.y1);
      ctx.stroke();
      ctx.restore();
    }
  }

  /* ------------------------------------------------------------------ mouths */
  _mouthSmile(ctx, p, boost = 0) {
    const mx = xr(0), my = yr(this.mouthTheta);
    const s = clamp(p.smile + boost * 0.55, -1.4, 1.5);
    const w = 0.082 * SC * (1 + 0.08 * Math.max(0, s));
    if (Math.abs(s) < 0.2) {
      ctx.strokeStyle = INK_SOFT;
      ctx.lineWidth = 0.024 * SC;
      ctx.beginPath();
      ctx.moveTo(mx - w * 0.42, my);
      ctx.quadraticCurveTo(mx, my + 0.007 * SC, mx + w * 0.42, my);
      ctx.stroke();
      return;
    }
    const depth = s * 0.05 * SC;
    ctx.strokeStyle = INK_SOFT;
    ctx.lineWidth = 0.026 * SC;
    ctx.beginPath();
    ctx.moveTo(mx - w, my - Math.max(0, s) * 0.006 * SC);
    ctx.quadraticCurveTo(mx, my + depth * 1.85, mx + w, my - Math.max(0, s) * 0.006 * SC);
    ctx.stroke();
    if (s > 0.5) {
      // soft cheek lift ticks at the corners of a big smile
      ctx.lineWidth = 0.018 * SC;
      ctx.beginPath();
      ctx.moveTo(mx - w - 0.02 * SC, my - 0.012 * SC); ctx.lineTo(mx - w * 0.96, my - 0.03 * SC);
      ctx.moveTo(mx + w + 0.02 * SC, my - 0.012 * SC); ctx.lineTo(mx + w * 0.96, my - 0.03 * SC);
      ctx.stroke();
    }
  }

  _mouthOpenSmile(ctx, p, openK, excited) {
    const mx = xr(0), my = yr(this.mouthTheta - 0.012);
    const k = clamp(openK, 0.25, 1);
    const w = 0.108 * SC * (0.82 + 0.3 * k);
    const h = (0.034 + 0.082 * k) * SC;
    const topY = my - h * 0.34;
    const botY = my + h;
    const shape = () => {
      ctx.beginPath();
      ctx.moveTo(mx - w, topY);
      ctx.quadraticCurveTo(mx, topY + h * 0.10, mx + w, topY);
      ctx.quadraticCurveTo(mx + w * 0.82, botY, mx, botY);
      ctx.quadraticCurveTo(mx - w * 0.82, botY, mx - w, topY);
      ctx.closePath();
    };
    ctx.save();
    shape();
    ctx.fillStyle = MOUTH_DARK;
    ctx.fill();
    ctx.save();
    shape();
    ctx.clip();
    // tongue
    ctx.fillStyle = TONGUE;
    ctx.beginPath();
    ctx.ellipse(mx, botY - h * 0.12, w * 0.58, h * 0.42, 0, 0, TAU);
    ctx.fill();
    // upper teeth band
    ctx.fillStyle = TEETH;
    ctx.beginPath();
    ctx.moveTo(mx - w, topY - 2);
    ctx.quadraticCurveTo(mx, topY + h * 0.10, mx + w, topY - 2);
    ctx.lineTo(mx + w, topY + h * (excited ? 0.30 : 0.2));
    ctx.quadraticCurveTo(mx, topY + h * 0.40, mx - w, topY + h * (excited ? 0.30 : 0.2));
    ctx.closePath();
    ctx.fill();
    ctx.restore();
    ctx.strokeStyle = INK;
    ctx.lineWidth = 0.024 * SC;
    shape();
    ctx.stroke();
    ctx.restore();
  }

  _mouthO(ctx, p) {
    const mx = xr(0) + p.lookX * 0.012 * SC;
    const my = yr(this.mouthTheta - 0.004);
    ctx.fillStyle = MOUTH_DARK;
    ctx.strokeStyle = INK;
    ctx.lineWidth = 0.017 * SC;
    ctx.beginPath();
    ctx.ellipse(mx, my, 0.021 * SC, 0.028 * SC, 0, 0, TAU);
    ctx.fill();
    ctx.stroke();
  }

  _mouthFrown(ctx, p) {
    const mx = xr(0), my = yr(this.mouthTheta + 0.008);
    const w = 0.055 * SC;
    ctx.strokeStyle = INK_SOFT;
    ctx.lineWidth = 0.026 * SC;
    ctx.beginPath();
    ctx.moveTo(mx - w, my + 0.016 * SC);
    ctx.quadraticCurveTo(mx, my - 0.032 * SC, mx + w, my + 0.016 * SC);
    ctx.stroke();
  }

  _mouthWavy(ctx, p, wRad = 0.062, amp = 0.013) {
    const mx = xr(0), my = yr(this.mouthTheta);
    const w = wRad * SC;
    ctx.strokeStyle = INK_SOFT;
    ctx.lineWidth = 0.023 * SC;
    ctx.beginPath();
    ctx.moveTo(mx - w, my);
    ctx.bezierCurveTo(mx - w * 0.5, my - amp * SC, mx - w * 0.25, my + amp * SC, mx, my);
    ctx.bezierCurveTo(mx + w * 0.25, my - amp * SC, mx + w * 0.5, my + amp * SC, mx + w, my);
    ctx.stroke();
  }

  _mouthGrit(ctx, p) {
    const mx = xr(0), my = yr(this.mouthTheta - 0.012);
    const w = 0.166 * SC, h = 0.068 * SC;
    ctx.save();
    ctx.translate(mx, my);
    ctx.rotate(Math.sin(p.t * 37.1) * 0.022 * p.intensity);
    const shape = () => roundedRectPath(ctx, -w, -h, w * 2, h * 2, h * 0.34);
    // teeth fill
    shape();
    const tg = ctx.createLinearGradient(0, -h, 0, h);
    tg.addColorStop(0, '#ffffff');
    tg.addColorStop(0.5, TEETH);
    tg.addColorStop(1, '#e7dfcd');
    ctx.fillStyle = tg;
    ctx.fill();
    // grid teeth
    ctx.save();
    shape();
    ctx.clip();
    ctx.strokeStyle = INK;
    ctx.lineWidth = 0.011 * SC;
    ctx.beginPath();
    ctx.moveTo(-w, 0); ctx.lineTo(w, 0);
    ctx.stroke();
    const cols = 7;
    for (let i = 1; i < cols; i++) {
      const x = -w + (w * 2 * i) / cols;
      ctx.beginPath();
      ctx.moveTo(x + Math.sin(i * 2.1 + p.t * 44) * 1.5, -h);
      ctx.lineTo(x - Math.sin(i * 1.7 + p.t * 39) * 1.5, h);
      ctx.stroke();
    }
    ctx.restore();
    // heavy outline
    ctx.strokeStyle = INK;
    ctx.lineWidth = 0.024 * SC;
    shape();
    ctx.stroke();
    // clenched, down-turned mouth corners
    ctx.lineWidth = 0.022 * SC;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(-w - 0.006 * SC, -h * 0.2); ctx.quadraticCurveTo(-w - 0.022 * SC, h * 0.15, -w - 0.014 * SC, h * 0.75);
    ctx.moveTo(w + 0.006 * SC, -h * 0.2); ctx.quadraticCurveTo(w + 0.022 * SC, h * 0.15, w + 0.014 * SC, h * 0.75);
    ctx.stroke();
    ctx.restore();
  }

  _mouthLimp(ctx, p) {
    const mx = xr(0), my = yr(this.mouthTheta - 0.006);
    const w = 0.075 * SC;
    // limp wavy mouth, slightly open
    ctx.strokeStyle = INK_SOFT;
    ctx.lineWidth = 0.025 * SC;
    ctx.beginPath();
    ctx.moveTo(mx - w, my + 0.006 * SC);
    ctx.bezierCurveTo(mx - w * 0.4, my - 0.026 * SC, mx - w * 0.1, my + 0.03 * SC, mx + w * 0.15, my + 0.004 * SC);
    ctx.bezierCurveTo(mx + w * 0.4, my - 0.02 * SC, mx + w * 0.7, my + 0.022 * SC, mx + w, my + 0.004 * SC);
    ctx.stroke();
    // tiny tongue flopping out
    ctx.fillStyle = TONGUE;
    ctx.strokeStyle = INK;
    ctx.lineWidth = 0.014 * SC;
    ctx.beginPath();
    ctx.ellipse(mx + w * 0.36, my + 0.03 * SC, 0.022 * SC, 0.03 * SC, 0.2, 0, TAU);
    ctx.fill();
    ctx.stroke();
  }

  /* ------------------------------------------------------------------ expressions */
  _paintNeutral(ctx, p, jx, jy) {
    this._blush(ctx, p.blush * 0.72);
    for (const side of [-1, 1]) {
      this._brow(ctx, side, { inner: 0.004, outer: 0.004, thick: 0.105, alpha: 0.52, arch: 0.42 });
    }
    for (const side of [-1, 1]) this._eye(ctx, side, p, 'round', { jx, jy });
    if (p.mouthOpen > 0.14) this._mouthOpenSmile(ctx, p, p.mouthOpen, false);
    else this._mouthSmile(ctx, p, 0);
  }

  _paintHappy(ctx, p, jx, jy, excited) {
    this._blush(ctx, Math.max(p.blush, 0.55) * (excited ? 1.15 : 1));
    for (const side of [-1, 1]) {
      this._brow(ctx, side, { inner: 0.05, outer: 0.042, thick: 0.12, alpha: 0.68, arch: 0.8 });
    }
    const closedHappy = p.eyeOpen < 0.62;
    for (const side of [-1, 1]) {
      if (closedHappy) this._eye(ctx, side, p, 'happyArc', {});
      else this._eye(ctx, side, p, 'sparkle', { jx, jy });
    }
    if (excited || p.mouthOpen > 0.14) {
      this._mouthOpenSmile(ctx, p, excited ? Math.max(0.62, p.mouthOpen) : p.mouthOpen, excited);
    } else {
      this._mouthSmile(ctx, p, 0.75);
    }
    if (excited) {
      const spots = [
        [-0.56, 0.44, 0.062, 0.0], [0.58, 0.40, 0.052, 1.3], [0.50, -0.28, 0.046, 2.2],
        [-0.48, -0.24, 0.04, 3.1], [-0.64, 0.08, 0.03, 4.0], [0.66, 0.04, 0.034, 5.2],
      ];
      for (const [ph, th, rRad, ph0] of spots) {
        const tw = 0.55 + 0.45 * Math.sin(p.t * 7.5 + ph0);
        ctx.save();
        ctx.globalAlpha = 0.85 * tw;
        ctx.fillStyle = '#ffd257';
        star4Path(ctx, xr(ph), yr(th), rRad * SC * (0.6 + 0.5 * tw), 0.22);
        ctx.fill();
        ctx.fillStyle = '#fff7d6';
        star4Path(ctx, xr(ph), yr(th), rRad * SC * 0.5 * (0.6 + 0.5 * tw), 0.22);
        ctx.fill();
        ctx.restore();
      }
    }
  }

  _paintCurious(ctx, p, jx, jy) {
    this._blush(ctx, p.blush * 0.58);
    this._brow(ctx, -1, { inner: 0.012, outer: 0.002, thick: 0.12, alpha: 0.62, arch: 0.38 });
    this._brow(ctx, 1, { inner: 0.065, outer: 0.072, thick: 0.135, alpha: 0.82, arch: 1.0 });
    for (const side of [-1, 1]) this._eye(ctx, side, p, 'round', { sizeMul: 1.04, jx, jy });
    this._mouthO(ctx, p);
  }

  _paintSulk(ctx, p) {
    this._blush(ctx, p.blush * 0.5);
    for (const side of [-1, 1]) {
      this._brow(ctx, side, { inner: 0.055, outer: -0.025, thick: 0.12, alpha: 0.78, arch: 0.2 });
    }
    for (const side of [-1, 1]) {
      this._eye(ctx, side, p, 'droop', { jx: 0, jy: 0, offY: 0.012 * SC });
    }
    this._mouthFrown(ctx, p);
  }

  _paintShy(ctx, p, jx, jy) {
    this._blush(ctx, Math.max(0.9, p.blush) * 1.05);
    this._blushHatch(ctx, Math.max(0.8, p.blush));
    for (const side of [-1, 1]) {
      this._brow(ctx, side, { inner: 0.048, outer: 0.028, thick: 0.11, alpha: 0.6, arch: 0.62 });
    }
    for (const side of [-1, 1]) {
      this._eye(ctx, side, p, 'sparkle', { sizeMul: 0.98, lookAmtX: 0.16, lookAmtY: 0.2, jx, jy });
    }
    this._mouthWavy(ctx, p, 0.05, 0.009);
  }

  _vein(ctx, cx, cy, s, t, amt) {
    if (amt <= 0.05) return;
    const pulse = 0.88 + 0.12 * Math.sin(t * 10);
    const size = s * pulse;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.strokeStyle = `rgba(226,56,40,${0.92 * clamp(amt, 0, 1)})`;
    ctx.lineWidth = size * 0.24;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (let k = 0; k < 4; k++) {
      ctx.save();
      ctx.rotate((k * Math.PI) / 2 + Math.PI / 4);
      const a = size * 0.95, b = size * 0.38;
      ctx.beginPath();
      ctx.moveTo(a, -b);
      ctx.quadraticCurveTo(b * 0.4, -b, -b * 0.55, -b * 0.55);
      ctx.quadraticCurveTo(-b, -b * 0.4, -b, b);
      ctx.lineTo(-b, a);
      ctx.stroke();
      ctx.restore();
    }
    ctx.restore();
  }

  _sweat(ctx, x, y, r, phase, amt) {
    if (amt <= 0.05) return;
    const bob = ((phase + 0.01) % 1) * r * 0.8;
    const cy = y + bob;
    ctx.save();
    ctx.globalAlpha = clamp(0.55 + 0.45 * amt, 0, 1);
    ctx.beginPath();
    ctx.moveTo(x, cy - r * 1.4);
    ctx.bezierCurveTo(x + r * 0.95, cy - r * 0.1, x + r * 0.95, cy + r * 0.95, x, cy + r * 0.98);
    ctx.bezierCurveTo(x - r * 0.95, cy + r * 0.95, x - r * 0.95, cy - r * 0.1, x, cy - r * 1.4);
    ctx.closePath();
    ctx.fillStyle = '#a9ddff';
    ctx.fill();
    ctx.strokeStyle = '#4f9fd6';
    ctx.lineWidth = r * 0.2;
    ctx.stroke();
    ctx.fillStyle = 'rgba(255,255,255,0.9)';
    ctx.beginPath();
    ctx.ellipse(x - r * 0.28, cy + r * 0.15, r * 0.2, r * 0.32, -0.4, 0, TAU);
    ctx.fill();
    ctx.restore();
  }

  _trembleArcs(ctx, p, intensity, jx) {
    const R = this.eyeR * SC;
    const a = clamp(intensity, 0, 1);
    ctx.save();
    ctx.strokeStyle = INK;
    ctx.lineCap = 'round';
    for (const side of [-1, 1]) {
      const cx = xr(side * this.eyePhi), cy = yr(this.eyeTheta);
      for (let k = 0; k < 2; k++) {
        const rad = R * (1.52 + k * 0.34) + Math.sin(p.t * 33 + k * 1.7 + side) * R * 0.03;
        const mid = side < 0 ? Math.PI : 0;
        const span = 0.44 + Math.sin(p.t * 27 + side * 1.3 + k) * 0.06;
        ctx.lineWidth = R * (0.10 - k * 0.022);
        ctx.globalAlpha = (0.92 - k * 0.2) * (0.35 + 0.65 * a);
        ctx.beginPath();
        ctx.arc(cx, cy, rad, mid - span, mid + span);
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  _paintAngry(ctx, p, jx, jy) {
    const inten = clamp(p.intensity, 0, 1);
    // hot flush across the face — v4: soft elliptical radial gradient that fades to alpha 0
    // INSIDE the canvas bounds, so the decal never shows a rectangular edge
    {
      const fx = xr(0), fy = yr(0.14);
      const maxRx = Math.min(fx, CW - fx) - 30;
      const maxRy = Math.min(fy, CH - fy) - 24;
      const ry = Math.max(60, Math.min(200, maxRy));
      const rx = Math.max(90, Math.min(345, maxRx));
      ctx.save();
      ctx.translate(fx, fy);
      ctx.scale(1, ry / rx);
      const fg = ctx.createRadialGradient(0, 0, 0, 0, 0, rx);
      fg.addColorStop(0, `rgba(228,60,38,${0.07 + 0.07 * inten})`);
      fg.addColorStop(0.42, `rgba(228,60,38,${0.045 + 0.05 * inten})`);
      fg.addColorStop(0.72, `rgba(228,60,38,${0.018 + 0.02 * inten})`);
      fg.addColorStop(0.9, 'rgba(228,60,38,0.006)');
      fg.addColorStop(1, 'rgba(228,60,38,0)');
      ctx.fillStyle = fg;
      ctx.beginPath();
      ctx.arc(0, 0, rx, 0, TAU);
      ctx.fill();
      ctx.restore();
    }

    this._blush(ctx, 0.34 + 0.26 * inten);

    // thick, sharply-slanted V brows
    for (const side of [-1, 1]) {
      this._brow(ctx, side, { inner: -0.088, outer: 0.036, thick: 0.30, alpha: 0.98, arch: 0.1 });
    }
    // furrowed glabella creases between the brows
    ctx.save();
    ctx.strokeStyle = INK;
    ctx.lineWidth = SC * 0.016;
    const gx = xr(0);
    const gy0 = yr(this.eyeTheta + this.eyeR + 0.115);
    const gy1 = yr(this.eyeTheta + this.eyeR - 0.005);
    for (const [ox, tilt] of [[-0.028, 0.9], [0.028, -0.9], [0, 0]]) {
      ctx.beginPath();
      ctx.moveTo(gx + ox * SC + tilt * 9, gy0);
      ctx.lineTo(gx + ox * SC - tilt * 5, gy1);
      ctx.stroke();
    }
    // small knot lines between the brows
    ctx.lineWidth = SC * 0.013;
    ctx.beginPath();
    ctx.moveTo(gx - 0.02 * SC, gy1 + 0.012 * SC);
    ctx.quadraticCurveTo(gx, gy1 + 0.02 * SC, gx + 0.02 * SC, gy1 + 0.012 * SC);
    ctx.stroke();
    ctx.restore();

    // glaring eyes with pin-prick jittering pupils
    for (const side of [-1, 1]) this._eye(ctx, side, p, 'angry', { jx, jy });

    // side tremble arcs (( )) beside each eye
    this._trembleArcs(ctx, p, inten, jx);

    // clenched grid teeth
    this._mouthGrit(ctx, p);

    // popping forehead vein(s)
    this._vein(ctx, xr(0.31), yr(0.46), 0.105 * SC, p.t, inten);
    this._vein(ctx, xr(-0.38), yr(0.41), 0.062 * SC, p.t + 1.1, 0.85 * inten);

    // sweat drops
    this._sweat(ctx, xr(-0.51), yr(0.31), 0.043 * SC, 0.0, inten);
    this._sweat(ctx, xr(0.53), yr(0.08), 0.031 * SC, 0.55, inten);
  }

  _paintKo(ctx, p) {
    this._blush(ctx, p.blush * 0.2);
    for (const side of [-1, 1]) this._eye(ctx, side, p, 'x', {});
    this._mouthLimp(ctx, p);
  }
}

/* ------------------------------------------------------------------ curved decal patch that hugs the body front */
export function buildFacePatch(a, b, c, faceTexture, opts = {}) {
  const NU = 44, NV = 34;
  const positions = [], uvs = [], indices = [];
  const morph = opts.morph || null;
  const d = new THREE.Vector3();
  const pt = new THREE.Vector3();
  const k = opts.offset ?? 1.008;
  for (let j = 0; j <= NV; j++) {
    const v = j / NV;
    const theta = FACE_TH_MAX - v * (FACE_TH_MAX - FACE_TH_MIN);
    const ct = Math.cos(theta), st = Math.sin(theta);
    for (let i = 0; i <= NU; i++) {
      const u = i / NU;
      const phi = -FACE_W_RAD + u * 2 * FACE_W_RAD;
      d.set(ct * Math.sin(phi), st, ct * Math.cos(phi)).normalize();
      // v4: sample the exact same asymmetric seed surface as the body so the decal hugs it flush
      seedPoint(d, a, b, c, morph, pt);
      positions.push(pt.x * k, pt.y * k, pt.z * k);
      uvs.push(u, 1 - v);
    }
  }
  for (let j = 0; j < NV; j++) {
    for (let i = 0; i < NU; i++) {
      const A = j * (NU + 1) + i, B = A + 1, Cc = A + NU + 1, D = Cc + 1;
      indices.push(A, Cc, D, A, D, B);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  g.setIndex(indices);
  g.computeVertexNormals();
  return g;
}

/* ------------------------------------------------------------------ v6 pixel-dot vector "!" sprite (no text, only the mark)
   Drawn as an 11×16 grid of hard square dots (amber body + dark brown outline) and kept with NearestFilter
   so it reads as part of the same semi-dot world. */
export function makeBangTexture() {
  const grid = [
    '....OOOO...',
    '...OAAAO...',
    '...OAAAO...',
    '...OAAAO...',
    '...OAAAO...',
    '...OAAAO...',
    '...OAAAO...',
    '....OAAO...',
    '....OAAO...',
    '....OAO....',
    '.....OO....',
    '...........',
    '...OOOO....',
    '...OAAO....',
    '...OAAO....',
    '....OO.....',
  ];
  const cols = { O: '#4A3B32', A: '#FFA43A', H: '#FFD27A' };
  const S = 6; // px per dot
  const cols_n = grid[0].length, rows = grid.length;
  const cv = document.createElement('canvas');
  cv.width = cols_n * S; cv.height = rows * S;
  const ctx = cv.getContext('2d');
  const paint = () => {
    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, cv.width, cv.height);
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < cols_n; x++) {
        const ch = grid[y][x];
        if (ch === '.') continue;
        let c = cols[ch];
        if (ch === 'A' && x <= 4) c = cols.H; // left highlight column
        ctx.fillStyle = c;
        ctx.fillRect(x * S, y * S, S, S);
      }
    }
  };
  paint();
  const tex = new THREE.CanvasTexture(cv);
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.colorSpace = THREE.SRGBColorSpace;
  if (registerCanvasRedraw) registerCanvasRedraw(() => { paint(); tex.needsUpdate = true; });
  return tex;
}
