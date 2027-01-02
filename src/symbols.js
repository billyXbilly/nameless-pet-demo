import * as THREE from 'three';
import { clamp, easeOutBack, TAU, registerCanvasRedraw } from './utils.js';

/* ================================================================== v6 wordless pixel symbols
   Tiny dot-grid glyphs that pop above the pet (never words):
     · zzz    — sleeping in the U cradle (three rising Z's)
     · note   — play hop / happy spin (♪)
     · spark  — little burst of delight (✦, drawn on the spot)
     · hearts? no — keep the set small.
   Each glyph is authored as a character grid and turned into a NearestFilter canvas texture; the
   sprites live on the color-only layer so they are rendered in the color pass and never outlined. */

const PALETTE = {
  O: '#7B6957', // soft taupe line
  W: '#FBF3E4', // cream fill
  Y: '#EFBC66', // soft amber
  A: '#DE9A4C', // soft orange
  K: '#8E7F73', // soft taupe
  R: '#D97862',
};

const GRIDS = {
  // v8.4: cream Z with a thin taupe outline (the old grid was almost all outline → a brown box)
  z: [
    'OOOOOOO',
    'OWWWWWO',
    'OOOOWWO',
    'OOOWWOO',
    'OOWWOOO',
    'OWWWWWO',
    'OOOOOOO',
  ],
  note: [
    '....OOOOO',
    '....OYYYO',
    '....OYOYO',
    '....OYOYO',
    '....OYOYO',
    '..OOOYOOO',
    '.OYYYYOO.',
    '.OYYYOOO.',
    '.OOOOOO..',
  ],
  spark: [
    '...O...',
    '..OYO..',
    '.OYAYO.',
    'OYAWAYO',
    '.OYAYO.',
    '..OYO..',
    '...O...',
  ],
  drop: [
    '..OO..',
    '.OWWO.',
    'OWWWWO',
    'OWWWWO',
    '.OWWO.',
    '..OO..',
  ],
};

function gridTexture(rows, dot = 6) {
  const w = rows[0].length, h = rows.length;
  const cv = document.createElement('canvas');
  cv.width = w * dot; cv.height = h * dot;
  const ctx = cv.getContext('2d');
  const paint = () => {
    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, cv.width, cv.height);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const ch = rows[y][x];
        if (ch === '.' || !PALETTE[ch]) continue;
        ctx.fillStyle = PALETTE[ch];
        ctx.fillRect(x * dot, y * dot, dot, dot);
      }
    }
  };
  paint();
  const tex = new THREE.CanvasTexture(cv);
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.colorSpace = THREE.SRGBColorSpace;
  registerCanvasRedraw(() => { paint(); tex.needsUpdate = true; });
  return tex;
}

export class Symbols {
  constructor(scene) {
    this.scene = scene;
    this.tex = {};
    for (const k of Object.keys(GRIDS)) this.tex[k] = gridTexture(GRIDS[k]);
    this.items = [];
    this.pool = [];
  }

  _sprite(map) {
    let s = this.pool.pop();
    if (!s) {
      const mat = new THREE.SpriteMaterial({ transparent: true, depthWrite: false, depthTest: false });
      s = new THREE.Sprite(mat);
      s.center.set(0.5, 0.5);
      s.renderOrder = 7;
      this.scene.add(s);
    }
    s.material.map = map;
    s.material.opacity = 1;
    s.material.needsUpdate = true;
    s.visible = true;
    return s;
  }

  /** pop one glyph at world position pos (anchor = bottom-centre of the glyph) */
  pop(kind = 'note', pos, opts = {}) {
    const map = this.tex[kind] || this.tex.note;
    const sp = this._sprite(map);
    const sc = opts.scale ?? (kind === 'z' ? 0.20 : kind === 'spark' ? 0.17 : 0.22);
    const dur = opts.dur ?? (kind === 'z' ? 1.5 : 1.05);
    sp.position.copy(pos);
    sp.scale.setScalar(0.01);
    sp.material.rotation = (opts.rot ?? 0);
    this.items.push({
      sprite: sp, kind, t: 0, dur, scale: sc,
      vx: opts.vx ?? 0, vy: opts.vy ?? (kind === 'z' ? 0.34 : 0.30), vz: opts.vz ?? 0,
      drift: opts.drift ?? (kind === 'z' ? 0.10 : 0),
      sway: opts.sway ?? (kind === 'z' ? 0.9 : 0.0),
      rot: opts.rot ?? 0,
      rotV: opts.rotV ?? (kind === 'spark' ? 2.4 : 0),
      delay: opts.delay ?? 0,
    });
    return sp;
  }

  /** three Z's rising from the sleeping pet's head */
  zzz(basePos, dir = 1) {
    for (let i = 0; i < 3; i++) {
      const p = new THREE.Vector3(basePos.x + 0.05 * dir * (1 + i * 0.4), basePos.y + 0.03 * i, basePos.z);
      this.pop('z', p, {
        scale: 0.13 + i * 0.03,
        dur: 1.8,
        delay: i * 0.50,
        vx: (0.26 + i * 0.04) * dir, vy: 0.28, drift: 0.08 * dir, sway: 0.7,
      });
    }
  }

  update(dt) {
    for (let i = this.items.length - 1; i >= 0; i--) {
      const it = this.items[i];
      if (it.delay > 0) { it.delay -= dt; it.sprite.visible = false; continue; }
      it.sprite.visible = true;
      it.t += dt;
      const k = clamp(it.t / it.dur, 0, 1);
      const sp = it.sprite;
      sp.position.x += (it.vx + Math.sin(it.t * 5.2) * it.drift * it.sway) * dt;
      sp.position.y += it.vy * dt;
      sp.position.z += it.vz * dt;
      const pop = easeOutBack(clamp(it.t / 0.22, 0, 1));
      const fade = 1 - clamp((it.t - (it.dur - 0.32)) / 0.32, 0, 1);
      sp.scale.setScalar(it.scale * Math.max(0.01, pop));
      sp.material.opacity = fade;
      sp.material.rotation = it.rot + it.rotV * it.t;
      if (it.t >= it.dur) {
        sp.visible = false;
        this.pool.push(sp);
        this.items.splice(i, 1);
      }
    }
  }
}
