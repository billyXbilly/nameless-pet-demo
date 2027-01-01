import * as THREE from 'three';
import { clamp, easeOutBack } from './utils.js';

/* ================================================================== v8 — expression layer for the static `.glb` creatures
   The `.glb` models are one baked clay mesh whose eyes are painted into the texture, so the procedural
   bead-eye decal (face.js) must NOT be drawn on top (that would give the creature four eyes).
   GlbFace keeps the exact same interface the rest of the game drives (setExpr / setLook / setTremble /
   setPulse / blink / update / dispose) but expresses moods the wordless way: one small clay-tone glyph
   hovering over the head (anger vein · curious “?” · sulky sweat drop · sleepy z) — happy/calm stay clean
   because the pet already pops ✦ / ♪ symbols and hops for those. */

const INK = '#4a3b32';
const RED = '#C2452F';
const DROP = '#9FBCC9';
const DROP_EDGE = '#5E7079';

const GLYPH_EXPR = {
  angry: 'vein',
  curious: 'ask',
  sulky: 'drop',
  sleepy: 'zz',
};

const _texCache = {};
function glyphTexture(name) {
  if (_texCache[name]) return _texCache[name];
  const cv = document.createElement('canvas');
  cv.width = 128; cv.height = 128;
  const ctx = cv.getContext('2d');
  ctx.clearRect(0, 0, 128, 128);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  if (name === 'vein') {
    // four-arc anger vein (same motif face.js uses for the bead-eye creatures)
    ctx.strokeStyle = RED;
    ctx.lineWidth = 11;
    const s = 27;
    for (let q = 0; q < 4; q++) {
      ctx.save();
      ctx.translate(64, 64);
      ctx.rotate((q * Math.PI) / 2 + Math.PI / 4);
      ctx.beginPath();
      ctx.arc(s * 0.78, 0, s * 0.78, Math.PI * 0.62, Math.PI * 1.38);
      ctx.stroke();
      ctx.restore();
    }
  } else if (name === 'ask') {
    ctx.fillStyle = INK;
    ctx.strokeStyle = INK;
    ctx.lineWidth = 13;
    // hand-drawn “?” — arc + short stem + dot
    ctx.beginPath();
    ctx.arc(64, 46, 24, Math.PI * 0.95, Math.PI * 2.25);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(70, 68); ctx.lineTo(64, 86);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(63, 108, 8.5, 0, Math.PI * 2);
    ctx.fill();
  } else if (name === 'drop') {
    ctx.fillStyle = DROP;
    ctx.strokeStyle = DROP_EDGE;
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.moveTo(64, 16);
    ctx.bezierCurveTo(84, 46, 100, 62, 100, 80);
    ctx.bezierCurveTo(100, 102, 84, 114, 64, 114);
    ctx.bezierCurveTo(44, 114, 28, 102, 28, 80);
    ctx.bezierCurveTo(28, 62, 44, 46, 64, 16);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = 'rgba(255,255,255,0.7)';
    ctx.beginPath();
    ctx.ellipse(52, 86, 7, 12, -0.4, 0, Math.PI * 2);
    ctx.fill();
  } else if (name === 'zz') {
    ctx.fillStyle = INK;
    ctx.font = 'bold 66px system-ui, -apple-system, "Apple SD Gothic Neo", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('z', 46, 52);
    ctx.font = 'bold 44px system-ui, -apple-system, "Apple SD Gothic Neo", sans-serif';
    ctx.fillText('z', 88, 90);
  }
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  _texCache[name] = tex;
  return tex;
}

const GLYPH_OFFSET = {
  vein: [0.17, 0.06], ask: [0.16, 0.05], drop: [-0.17, 0.04], zz: [0.17, 0.06],
};

export class GlbFace {
  constructor({ group, topY = 0.3, size = 0.28, side = 1 }) {
    this.kind = 'glb';
    this.group = group;
    this.size = size;
    this.side = side;
    this.expr = 'calm';
    this.p = { expr: 'calm', lookX: 0, lookY: 0, eyeOpen: 1 };
    this.look = { x: 0, y: 0 };
    this.tremble = 0;
    this.pulse = 0;
    this.drawCount = 0;
    this.t = 0;
    this._glyph = '';
    this._pop = 0;
    this._fade = 0;
    this._blinkPop = 0;
    this._mat = new THREE.SpriteMaterial({ map: null, transparent: true, depthWrite: false, depthTest: false, opacity: 0 });
    this.sprite = new THREE.Sprite(this._mat);
    this.sprite.center.set(0.5, 0.5);
    this.sprite.position.set(0, topY, 0.02);
    this.sprite.scale.setScalar(0.001);
    this.sprite.visible = false;
    this.sprite.renderOrder = 7;
    group.add(this.sprite);
  }

  _setGlyph(name) {
    if (this._glyph === name) return;
    this._glyph = name;
    if (name) {
      this._mat.map = glyphTexture(name);
      this._mat.needsUpdate = true;
      const off = GLYPH_OFFSET[name] || [0.15, 0.05];
      this.sprite.position.x = off[0] * this.side;
      this._pop = 0;
      this.drawCount++;
    }
    this.sprite.visible = !!name;
  }

  setExpr(name, opts = {}) {
    const glyph = GLYPH_EXPR[name] || '';
    if (this.expr === name && !opts.instant && !opts.dur) { /* keep */ }
    this.expr = name;
    this.p.expr = name;
    this._setGlyph(glyph);
    if (opts.instant) { this._pop = 1; this._fade = 1; }
    void opts;
  }

  setLook(x, y) {
    this.look.x = clamp(x, -1, 1);
    this.look.y = clamp(y, -1, 1);
    this.p.lookX = this.look.x; this.p.lookY = this.look.y;
  }
  setPulse(v) { this.pulse = clamp(v, 0, 1); }
  setTremble(v) { this.tremble = clamp(v, 0, 2.4); }

  /** the painted eyes cannot blink — answer a tap with a tiny glyph pop instead (used sparingly) */
  blink() { this._blinkPop = 1; }

  update(dt) {
    this.t += dt;
    if (this._blinkPop > 0) this._blinkPop = Math.max(0, this._blinkPop - dt / 0.22);
    if (!this._glyph) { this.sprite.visible = false; return; }
    this.sprite.visible = true;
    this._pop = Math.min(1, this._pop + dt / 0.26);
    this._fade = Math.min(1, this._fade + dt / 0.16);
    const pop = easeOutBack(this._pop);
    const angry = this.expr === 'angry';
    const wob = angry
      ? 1 + 0.10 * Math.sin(this.t * 13) + 0.05 * this.tremble
      : 1 + 0.035 * Math.sin(this.t * 2.6);
    const sc = this.size * (0.30 + 0.70 * pop) * wob * (1 + 0.14 * this._blinkPop);
    this.sprite.scale.set(sc, sc, 1);
    this._mat.opacity = clamp(this._fade * (angry ? 0.82 + 0.18 * Math.sin(this.t * 11) : 0.94), 0, 1);
    this._mat.rotation = angry ? Math.sin(this.t * 9) * 0.12 : Math.sin(this.t * 1.9) * 0.05;
  }

  dispose() {
    if (this.sprite.parent) this.sprite.parent.remove(this.sprite);
    this._mat.dispose();
  }
}
