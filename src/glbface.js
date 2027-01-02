import * as THREE from 'three';
import { clamp, easeOutBack, registerCanvasRedraw } from './utils.js';

/* ================================================================== v8.1 → v8.5 expression layer for the static `.glb` creatures
   The `.glb` models are one baked clay mesh whose eyes are painted into the texture, so the procedural
   bead-eye decal (face.js) must NOT be drawn on top. GlbFace keeps the interface the rest of the game
   drives (setExpr / setLook / setTremble / setPulse / blink / update / dispose) and expresses moods in the
   wordless way the user asked for: a calm, simple everyday face; a HUGE, detailed burst when angry or
   happy (gap-moe). Each mood is a set of hand-drawn manga-style sprites hung around the head:

     calm    → nothing (only the gentle breathing body + a soft slow head tilt in pet.js)
     curious → small hand-drawn “?”
     sulky   → soft sweat drop
     sleepy  → clean Z z (unchanged from v8.4)
     angry   → balanced main anger vein (no longer covering the face) + mini vein + lightning bolt + zigzag
               spark + drifting steam puffs + small flame + hard shiver / boil / squash-and-stretch
     happy   → layered big star + spinning sparkles + heart + rosy BLUSH cheek pads + double-bounce rhythm
     ko      → swirling little stars + x mark (battle knock-out)

   v8.5 changes: the angry cluster is rebalanced (main vein 1.55 → 0.78 scale, pushed to the temple) and
   richer (multi-layer vein + mini vein + zigzag spark), happy gains blush cheek pads and a double bounce,
   and every sprite is additive to the BODY animation (breathing / tilt / shake in pet.js) instead of
   covering the creature. All sprites are 256 px ink+highlight canvas textures, 100% on-device. */

const INK = '#4a3b32';
const OUT = '#3a2a22';

/* ---------------------------------------------------------------- canvas art (256 px, thick outline + highlight) */
const ART = {
  vein(ctx) {
    // detailed 4-lobe manga anger vein: dark outline, crimson fill, hot highlight
    const lobe = (s, fill, lw) => {
      ctx.save(); ctx.translate(128, 128);
      for (let q = 0; q < 4; q++) {
        ctx.save(); ctx.rotate((q * Math.PI) / 2 + Math.PI / 4);
        ctx.strokeStyle = fill; ctx.lineWidth = lw; ctx.lineCap = 'round';
        ctx.beginPath(); ctx.arc(44, 0, 40, Math.PI * 0.60, Math.PI * 1.40); ctx.stroke();
        ctx.restore();
      }
      ctx.restore();
    };
    lobe(1, '#7E1611', 34);
    lobe(1, '#E8412E', 22);
    ctx.save(); ctx.translate(128, 128); ctx.rotate(Math.PI / 4);
    for (let q = 0; q < 4; q++) {
      ctx.save(); ctx.rotate(q * Math.PI / 2);
      ctx.strokeStyle = 'rgba(255,170,140,0.9)'; ctx.lineWidth = 5; ctx.lineCap = 'round';
      ctx.beginPath(); ctx.arc(44, 0, 40, Math.PI * 0.78, Math.PI * 1.22); ctx.stroke();
      ctx.restore();
    }
    ctx.restore();
  },
  veinSmall(ctx) {
    // v8.5 secondary 2-lobe anger vein that pops in beside the main mark (detail layer)
    const lobe = (fill, lw) => {
      ctx.save(); ctx.translate(128, 128);
      for (let q = 0; q < 2; q++) {
        ctx.save(); ctx.rotate(q * Math.PI + Math.PI / 4 + 0.2);
        ctx.strokeStyle = fill; ctx.lineWidth = lw; ctx.lineCap = 'round';
        ctx.beginPath(); ctx.arc(46, 0, 38, Math.PI * 0.62, Math.PI * 1.38); ctx.stroke();
        ctx.restore();
      }
      ctx.restore();
    };
    lobe('#7E1611', 32);
    lobe('#E8412E', 20);
    ctx.save(); ctx.translate(128, 128);
    for (let q = 0; q < 2; q++) {
      ctx.save(); ctx.rotate(q * Math.PI + Math.PI / 4 + 0.2);
      ctx.strokeStyle = 'rgba(255,176,148,0.9)'; ctx.lineWidth = 4.5; ctx.lineCap = 'round';
      ctx.beginPath(); ctx.arc(46, 0, 38, Math.PI * 0.80, Math.PI * 1.20); ctx.stroke();
      ctx.restore();
    }
    ctx.restore();
  },
  bolt(ctx) {
    // jagged lightning bolt, yellow fill with dark outline + white core highlight
    const path = () => {
      ctx.beginPath();
      ctx.moveTo(150, 14); ctx.lineTo(64, 140); ctx.lineTo(120, 136);
      ctx.lineTo(88, 244); ctx.lineTo(196, 104); ctx.lineTo(136, 108); ctx.closePath();
    };
    ctx.lineJoin = 'miter';
    path(); ctx.strokeStyle = '#8A4A10'; ctx.lineWidth = 20; ctx.stroke();
    path(); ctx.fillStyle = '#FFD43B'; ctx.fill();
    ctx.save(); ctx.clip();
    ctx.fillStyle = '#FFF7C2';
    ctx.beginPath(); ctx.moveTo(144, 30); ctx.lineTo(92, 126); ctx.lineTo(128, 124); ctx.closePath(); ctx.fill();
    ctx.restore();
  },
  spark(ctx) {
    // v8.5 zigzag crackle spark: two thin energy zigzags with a bright core + fiery orange edge
    const zig = (pts, lw, col) => {
      ctx.beginPath();
      pts.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
      ctx.strokeStyle = col; ctx.lineWidth = lw; ctx.lineJoin = 'miter'; ctx.lineCap = 'round'; ctx.stroke();
    };
    const a = [[176, 18], [110, 90], [152, 94], [84, 176]];
    const b = [[196, 122], [140, 186], [176, 188], [120, 246]];
    zig(a, 18, '#B4430F'); zig(b, 16, '#B4430F');
    zig(a, 9, '#FFD43B'); zig(b, 8, '#FFD43B');
    zig(a, 3.5, '#FFFBE0'); zig(b, 3, '#FFFBE0');
  },
  flame(ctx) {
    const path = () => {
      ctx.beginPath();
      ctx.moveTo(128, 18);
      ctx.bezierCurveTo(160, 76, 206, 108, 194, 168);
      ctx.bezierCurveTo(186, 220, 150, 240, 128, 240);
      ctx.bezierCurveTo(104, 240, 68, 220, 62, 168);
      ctx.bezierCurveTo(56, 122, 92, 104, 100, 78);
      ctx.bezierCurveTo(110, 100, 122, 104, 128, 18);
      ctx.closePath();
    };
    path(); ctx.strokeStyle = '#8F3208'; ctx.lineWidth = 18; ctx.lineJoin = 'round'; ctx.stroke();
    path(); ctx.fillStyle = '#FF7B2C'; ctx.fill();
    ctx.beginPath();
    ctx.moveTo(128, 104);
    ctx.bezierCurveTo(150, 140, 168, 160, 160, 196);
    ctx.bezierCurveTo(154, 220, 140, 228, 128, 228);
    ctx.bezierCurveTo(114, 228, 100, 220, 96, 194);
    ctx.bezierCurveTo(92, 164, 116, 150, 128, 104);
    ctx.closePath(); ctx.fillStyle = '#FFD24A'; ctx.fill();
    ctx.beginPath(); ctx.ellipse(128, 200, 12, 20, 0, 0, Math.PI * 2); ctx.fillStyle = '#FFF6CC'; ctx.fill();
  },
  steam(ctx) {
    // grumpy steam puff: three overlapping round puffs
    const puff = (x, y, r, fill) => { ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fillStyle = fill; ctx.fill(); };
    const cloud = (lw, fill) => {
      ctx.strokeStyle = fill; ctx.lineWidth = lw; ctx.lineJoin = 'round';
      const cs = [[128, 150, 52], [84, 162, 38], [172, 162, 38], [128, 106, 42]];
      for (const [x, y, r] of cs) { ctx.beginPath(); ctx.arc(x, y, r + lw / 2, 0, Math.PI * 2); ctx.fillStyle = fill; ctx.fill(); }
    };
    cloud(22, '#9D9487');
    cloud(0, '#F0EAE0');
    puff(112, 122, 16, '#FFFFFF'); puff(150, 142, 12, 'rgba(255,255,255,0.85)');
  },
  blush(ctx) {
    // v8.5 rosy cheek pad: soft pink oval + diagonal hatch + highlight
    const g = ctx.createRadialGradient(128, 128, 12, 128, 128, 112);
    g.addColorStop(0, 'rgba(255,132,150,0.92)');
    g.addColorStop(0.62, 'rgba(255,150,164,0.72)');
    g.addColorStop(1, 'rgba(255,170,180,0)');
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.ellipse(128, 128, 118, 84, 0, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = 'rgba(236,88,112,0.78)'; ctx.lineWidth = 11; ctx.lineCap = 'round';
    for (let i = -1; i <= 1; i++) {
      ctx.beginPath(); ctx.moveTo(96 + i * 34, 150); ctx.lineTo(120 + i * 34, 110); ctx.stroke();
    }
    ctx.fillStyle = 'rgba(255,255,255,0.72)';
    ctx.beginPath(); ctx.ellipse(88, 112, 20, 11, -0.5, 0, Math.PI * 2); ctx.fill();
  },
  star4(ctx) {
    // big four-point sparkle with a warm glow + crisp white core & cartoon outline
    const star = (cx, cy, R, r, fill, stroke, lw) => {
      ctx.beginPath();
      for (let i = 0; i < 8; i++) {
        const a = (i / 8) * Math.PI * 2 - Math.PI / 2;
        const rr = i % 2 === 0 ? R : r;
        const x = cx + Math.cos(a) * rr, y = cy + Math.sin(a) * rr;
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.closePath();
      if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = lw; ctx.lineJoin = 'round'; ctx.stroke(); }
      ctx.fillStyle = fill; ctx.fill();
    };
    const g = ctx.createRadialGradient(128, 128, 10, 128, 128, 120);
    g.addColorStop(0, 'rgba(255,246,200,0.95)');
    g.addColorStop(0.5, 'rgba(255,214,120,0.45)');
    g.addColorStop(1, 'rgba(255,214,120,0)');
    ctx.fillStyle = g; ctx.beginPath(); ctx.arc(128, 128, 120, 0, Math.PI * 2); ctx.fill();
    star(128, 128, 116, 34, '#FFE066', '#C47A14', 16);
    star(128, 128, 88, 24, '#FFF3B0', null, 0);
    star(128, 128, 54, 15, '#FFFFFF', null, 0);
    ctx.beginPath(); ctx.arc(100, 100, 10, 0, Math.PI * 2); ctx.fillStyle = 'rgba(255,255,255,0.95)'; ctx.fill();
  },
  star4s(ctx) {
    const g = ctx.createRadialGradient(128, 128, 4, 128, 128, 100);
    g.addColorStop(0, 'rgba(255,250,220,0.80)'); g.addColorStop(1, 'rgba(255,220,150,0)');
    ctx.fillStyle = g; ctx.beginPath(); ctx.arc(128, 128, 100, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath();
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2 - Math.PI / 2, rr = i % 2 === 0 ? 112 : 34;
      const x = 128 + Math.cos(a) * rr, y = 128 + Math.sin(a) * rr;
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.closePath(); ctx.strokeStyle = '#C9861F'; ctx.lineWidth = 10; ctx.lineJoin = 'miter'; ctx.stroke();
    ctx.fillStyle = '#FFF1A0'; ctx.fill();
    ctx.beginPath(); ctx.arc(128, 128, 22, 0, Math.PI * 2); ctx.fillStyle = '#FFFFFF'; ctx.fill();
  },
  heart(ctx) {
    const path = () => {
      ctx.beginPath();
      ctx.moveTo(128, 226);
      ctx.bezierCurveTo(20, 150, 26, 58, 84, 46);
      ctx.bezierCurveTo(110, 40, 128, 62, 128, 82);
      ctx.bezierCurveTo(128, 62, 146, 40, 172, 46);
      ctx.bezierCurveTo(230, 58, 236, 150, 128, 226);
      ctx.closePath();
    };
    path(); ctx.strokeStyle = '#8E2238'; ctx.lineWidth = 20; ctx.lineJoin = 'round'; ctx.stroke();
    path(); ctx.fillStyle = '#FF7E93'; ctx.fill();
    ctx.beginPath(); ctx.ellipse(86, 92, 20, 13, -0.6, 0, Math.PI * 2); ctx.fillStyle = 'rgba(255,255,255,0.85)'; ctx.fill();
  },
  ask(ctx) {
    ctx.strokeStyle = OUT; ctx.lineWidth = 46; ctx.lineCap = 'round';
    ctx.beginPath(); ctx.arc(128, 88, 48, Math.PI * 0.92, Math.PI * 2.1); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(140, 134); ctx.lineTo(124, 172); ctx.stroke();
    ctx.strokeStyle = INK; ctx.lineWidth = 26;
    ctx.beginPath(); ctx.arc(128, 88, 48, Math.PI * 0.92, Math.PI * 2.1); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(140, 134); ctx.lineTo(124, 172); ctx.stroke();
    ctx.beginPath(); ctx.arc(122, 214, 17, 0, Math.PI * 2); ctx.fillStyle = OUT; ctx.fill();
    ctx.beginPath(); ctx.arc(122, 214, 10, 0, Math.PI * 2); ctx.fillStyle = INK; ctx.fill();
  },
  drop(ctx) {
    const path = () => {
      ctx.beginPath();
      ctx.moveTo(128, 22);
      ctx.bezierCurveTo(168, 92, 200, 124, 200, 160);
      ctx.bezierCurveTo(200, 204, 168, 228, 128, 228);
      ctx.bezierCurveTo(88, 228, 56, 204, 56, 160);
      ctx.bezierCurveTo(56, 124, 88, 92, 128, 22);
      ctx.closePath();
    };
    path(); ctx.strokeStyle = '#42545C'; ctx.lineWidth = 20; ctx.lineJoin = 'round'; ctx.stroke();
    path(); ctx.fillStyle = '#A9C9D8'; ctx.fill();
    ctx.beginPath(); ctx.ellipse(104, 170, 14, 24, -0.4, 0, Math.PI * 2); ctx.fillStyle = 'rgba(255,255,255,0.8)'; ctx.fill();
  },
  zz(ctx) {
    ctx.fillStyle = OUT; ctx.strokeStyle = OUT; ctx.lineJoin = 'round';
    ctx.lineWidth = 16;
    const z = (x, y, s, rot) => {
      ctx.save(); ctx.translate(x, y); ctx.rotate(rot); ctx.scale(s, s);
      ctx.beginPath(); ctx.moveTo(-34, -34); ctx.lineTo(34, -34); ctx.lineTo(-34, 34); ctx.lineTo(34, 34);
      ctx.stroke();
      ctx.restore();
    };
    z(88, 88, 1.0, -0.12);
    z(158, 166, 0.72, 0.14);
  },
  ko(ctx) {
    ctx.strokeStyle = OUT; ctx.lineWidth = 22; ctx.lineCap = 'round';
    ctx.beginPath(); ctx.moveTo(54, 54); ctx.lineTo(118, 118); ctx.moveTo(118, 54); ctx.lineTo(54, 118); ctx.stroke();
    ctx.beginPath(); ctx.arc(168, 150, 44, 0.4, Math.PI * 1.9); ctx.stroke();
    ctx.strokeStyle = '#FFF3D0'; ctx.lineWidth = 10;
    ctx.beginPath(); ctx.moveTo(54, 54); ctx.lineTo(118, 118); ctx.moveTo(118, 54); ctx.lineTo(54, 118); ctx.stroke();
    ctx.beginPath(); ctx.arc(168, 150, 44, 0.4, Math.PI * 1.9); ctx.stroke();
  },
};

/* ---------------------------------------------------------------- mood → sprite layers
   x,y = offset from the head-top anchor (in glyph-size units), s = scale vs. base size,
   d = pop-in delay (s), w = bob/wobble amplitude, f = bob frequency, spin = constant spin (rad/s),
   tw = wobble rotation amplitude, boil = extra scale pulse with `setPulse` (angry), drift = rising steam,
   hop = 0 to opt out of the happy hop-bounce (cheek pads stay on the face) */
const MOODS = {
  calm: { layers: [] },
  curious: { layers: [{ art: 'ask', x: 0.16, y: 0.05, s: 0.80, d: 0.0, w: 0.035, f: 2.1, rot: 0.0, tw: 0.05 }] },
  sulky: { layers: [{ art: 'drop', x: -0.17, y: 0.04, s: 0.74, d: 0.0, w: 0.03, f: 1.5, tw: 0.02 }] },
  sleepy: { layers: [{ art: 'zz', x: 0.17, y: 0.06, s: 0.80, d: 0.0, w: 0.05, f: 0.9, tw: 0.04 }] },
  angry: {
    layers: [
      // v8.5 balanced rage cluster: main vein 0.78 (was 1.55 — it covered the face), pushed to the temple,
      // then a mini vein, bolt, zigzag crackle, two rising steam puffs and a small flame around the head rim
      { art: 'vein', x: 0.34, y: 0.02, s: 0.78, d: 0.0, w: 0.04, f: 15, tw: 0.15, boil: 1 },
      { art: 'bolt', x: 0.72, y: 0.30, s: 0.52, d: 0.04, w: 0.09, f: 11, tw: 0.24, rot: 0.24 },
      { art: 'veinSmall', x: 0.56, y: 0.34, s: 0.40, d: 0.09, w: 0.04, f: 13, tw: 0.20, boil: 1 },
      { art: 'spark', x: -0.60, y: 0.40, s: 0.52, d: 0.08, w: 0.08, f: 16, tw: 0.30, rot: -0.18 },
      { art: 'steam', x: -0.36, y: 0.18, s: 0.56, d: 0.12, w: 0.05, f: 2.7, tw: 0.05, drift: 1 },
      { art: 'flame', x: -0.10, y: 0.46, s: 0.40, d: 0.17, w: 0.07, f: 12, tw: 0.13, boil: 1 },
      { art: 'steam', x: 0.14, y: 0.60, s: 0.40, d: 0.23, w: 0.04, f: 2.2, tw: 0.04, drift: 1 },
    ],
  },
  happy: {
    layers: [
      // v8.5 gap-moe joy: big star + spinning sparkles + heart + rosy blush pads on both cheeks + extra tiny stars
      { art: 'star4', x: 0.24, y: 0.10, s: 0.82, d: 0.0, w: 0.07, f: 3.4, tw: 0.10, spin: 0.5 },
      { art: 'star4s', x: -0.42, y: 0.30, s: 0.50, d: 0.06, w: 0.10, f: 4.6, tw: 0.28, spin: 1.3 },
      { art: 'star4s', x: 0.62, y: 0.42, s: 0.36, d: 0.13, w: 0.12, f: 5.3, tw: 0.34, spin: -1.6 },
      { art: 'heart', x: -0.06, y: 0.54, s: 0.46, d: 0.10, w: 0.09, f: 3.9, tw: 0.12 },
      { art: 'star4s', x: 0.86, y: 0.10, s: 0.28, d: 0.22, w: 0.08, f: 6.1, tw: 0.4, spin: 1.9 },
      // (the two rosy cheek pads are appended per-creature in _setMood from `this.blush` world coords)
    ],
  },
  ko: { layers: [{ art: 'ko', x: 0.0, y: 0.10, s: 0.95, d: 0.0, w: 0.04, f: 1.4, tw: 0.10 }] },
};

const _texCache = {};
function artTexture(name) {
  if (_texCache[name]) return _texCache[name];
  const cv = document.createElement('canvas');
  cv.width = 256; cv.height = 256;
  const ctx = cv.getContext('2d');
  const paint = () => {
    ctx.clearRect(0, 0, 256, 256);
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    (ART[name] || ART.ask)(ctx);
  };
  paint();
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  // v8.1: re-paint on the shared canvas-texture guard — a long session (or a WebGL context loss) can
  // evict a 2D canvas backing store, which silently blanked the mood sprites before
  registerCanvasRedraw(() => { paint(); tex.needsUpdate = true; });
  _texCache[name] = tex;
  return tex;
}

const MAX_LAYERS = 8;

export class GlbFace {
  constructor({ group, topY = 0.3, size = 0.28, side = 1, blush = null, bodyW = 1, bodyH = 1 }) {
    this.kind = 'glb';
    this.group = group;
    this.topY = topY;
    this.size = size;
    this.side = side;
    // v8.5: world-space cheek centre [x, y] (relative to the creature group origin) for the happy blush pads.
    // Each `.glb` has its painted face at a different height, so the caller passes the per-kind calibration.
    this.blush = Array.isArray(blush) && blush.length === 2 ? blush : [0.30 * bodyW, -0.16 * bodyH];
    this.emoteZ = 0.02;
    this.expr = 'calm';
    this.p = { expr: 'calm', lookX: 0, lookY: 0, eyeOpen: 1 };
    this.look = { x: 0, y: 0 };
    this.tremble = 0;
    this.pulse = 0;
    this.drawCount = 0;
    this.t = 0;
    this._mood = null;
    this._layers = [];
    this._pop = 0;
    this._fade = 0;
    this._blinkPop = 0;
    this._exprT = 99;
    for (let i = 0; i < MAX_LAYERS; i++) {
      const mat = new THREE.SpriteMaterial({ map: null, transparent: true, depthWrite: false, depthTest: false, opacity: 0 });
      const sprite = new THREE.Sprite(mat);
      sprite.center.set(0.5, 0.5);
      sprite.position.set(0, topY, 0.02);
      sprite.scale.setScalar(0.001);
      sprite.visible = false;
      sprite.renderOrder = 7 + i;
      group.add(sprite);
      this._layers.push({ sprite, mat });
    }
  }

  _setMood(name) {
    this._mood = MOODS[name] || null;
    let layers = this._mood ? this._mood.layers : [];
    if (name === 'happy' && layers.length) {
      // v8.5 rosy cheek pads sit on the real cheeks (world coords) and stay put while the stars hop
      layers = layers.concat([
        { art: 'blush', world: 1, x: -this.blush[0], y: this.blush[1], s: 0.19, d: 0.04, w: 0.008, f: 2.2, tw: 0.02, hop: 0, pulse: 0 },
        { art: 'blush', world: 1, x: this.blush[0], y: this.blush[1], s: 0.19, d: 0.04, w: 0.008, f: 2.2, tw: 0.02, hop: 0, pulse: 0 },
      ]);
    }
    for (let i = 0; i < this._layers.length; i++) {
      const L = this._layers[i];
      const def = layers[i];
      if (def) {
        L.def = def;
        L.mat.map = artTexture(def.art);
        L.mat.blending = THREE.NormalBlending;
        L.mat.needsUpdate = true;
        L.sprite.visible = true;
      } else {
        L.def = null;
        L.sprite.visible = false;
      }
    }
  }

  setExpr(name, opts = {}) {
    if (this.expr !== name) {
      this.expr = name;
      this.p.expr = name;
      this._setMood(name);
      this.drawCount++;
      this._exprT = 0;
      this._pop = 0;
      this._fade = 0;
    }
    if (opts.instant) { this._pop = 1; this._fade = 1; this._exprT = 1; }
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
    this._exprT += dt;
    if (this._blinkPop > 0) this._blinkPop = Math.max(0, this._blinkPop - dt / 0.22);
    const mood = this._mood;
    if (!mood || !mood.layers.length) { for (const L of this._layers) L.sprite.visible = false; return; }
    this._fade = Math.min(1, this._fade + dt / 0.13);
    const angry = this.expr === 'angry';
    const happy = this.expr === 'happy';
    const boost = 1 + 0.14 * this._blinkPop;
    for (let i = 0; i < this._layers.length; i++) {
      const L = this._layers[i], d = L.def;
      if (!d) continue;
      const et = this._exprT - (d.d || 0);
      const pop = et <= 0 ? 0 : easeOutBack(clamp(et / 0.22, 0, 1));
      if (pop <= 0.001) { L.sprite.visible = false; continue; }
      L.sprite.visible = true;
      // idle bob + jitter
      const bobA = d.w || 0, bobF = d.f || 2;
      let ox = Math.sin(this.t * bobF + i * 1.7) * bobA * 0.6;
      let oy = Math.cos(this.t * bobF * 0.83 + i * 2.3) * bobA;
      let rot = (d.rot || 0) + Math.sin(this.t * (bobF * 0.7 + 1) + i) * (d.tw || 0.05) + (d.spin || 0) * this.t;
      let sc = d.s;
      if (angry) {
        // v8.5 boiling rage: hard shiver (stronger with setTremble) + pulse blow-up + uneven boil
        const tr = 0.6 + this.tremble * 0.55;
        ox += (Math.sin(this.t * 53 + i * 2.1) + Math.sin(this.t * 37 + i * 0.7)) * 0.018 * tr;
        oy += (Math.cos(this.t * 47 + i * 1.7) + Math.sin(this.t * 31 + i)) * 0.018 * tr;
        rot += Math.sin(this.t * 41 + i * 1.3) * (d.tw || 0.1) * 0.9 * tr;
        sc *= 1 + (d.boil ? 0.17 * this.pulse : 0.07) + 0.09 * Math.sin(this.t * 17 + i * 1.3);
        if (d.drift) oy += ((this.t * 0.55 + i * 0.37) % 1) * 0.15;
      } else if (happy) {
        // v8.5 joy: double-bounce rhythm (staggered per layer) + eager twinkle/spin; cheek pads stay put
        if (d.hop !== 0) {
          oy += (Math.abs(Math.sin(this.t * 5.2 + i * 0.8)) * 0.095 + Math.abs(Math.sin(this.t * 10.4 + i * 0.8 + 0.7)) * 0.032);
        }
        sc *= 1 + (d.pulse === 0 ? 0.05 : 0.12) * Math.sin(this.t * 7.4 + i * 1.1);
      }
      sc *= pop * boost;
      const gs = this.size;
      if (d.world) {
        // world-space fitting layer (blush pad): position in creature-group units, scale directly in world units
        L.sprite.position.set(
          d.x * this.side + ox * 0.04,
          d.y + oy * 0.04,
          this.emoteZ + i * 0.002,
        );
        L.sprite.scale.set(sc, sc, 1);
      } else {
        L.sprite.position.set(
          d.x * this.side * gs + ox * gs,
          this.topY + d.y * gs + oy * gs,
          this.emoteZ + i * 0.002,
        );
        L.sprite.scale.set(sc * gs * 1.35, sc * gs * 1.35, 1);
      }
      L.mat.rotation = rot;
      L.mat.opacity = clamp(this._fade * (angry ? 0.92 + 0.08 * Math.sin(this.t * 13 + i) : 0.97), 0, 1);
    }
  }

  dispose() {
    for (const L of this._layers) {
      if (L.sprite.parent) L.sprite.parent.remove(L.sprite);
      L.mat.dispose();
    }
    this._layers = [];
  }
}
