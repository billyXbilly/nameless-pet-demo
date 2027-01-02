import * as THREE from 'three';
import { clamp } from './utils.js';

/* ================================================================== v8.5 — reusable 3D face-parts engine (FaceRig)
   The `.glb` clay creatures are one static mesh with the face painted INTO the texture, so expressions are
   drawn as 2D manga glyphs (glbface.js). For the upcoming BLANK clay `.glb` models (no painted eyes) this
   module supplies a real 3D face: separate clay eyes / pupils / highlights / brows / crescents / blush cheek
   pads / mouth / teeth / fangs built from small Three.js meshes and mounted on three anchors:

       FaceAnchorL  ·  FaceAnchorR  ·  FaceAnchorMouth

   Anchor resolution — `resolveFaceAnchors(group)`:
     1) if the model carries empties named FaceAnchorL / FaceAnchorR / FaceAnchorMouth, their world position
        and orientation are used (converted into the creature group's local frame), so the blank `.glb` can
        simply ship the three anchor nodes;
     2) otherwise the anchors are ray-cast from the front (+Z) onto the real model surface at the canonical
        layout: eyes at ±13 % of body width (24–28 % spacing), slightly above the middle, mouth 20 % of the
        width below the eye line. Works on any blank clay blob / capsule / sphere without extra data.

   Calm face measurements (checked by the preview unit tests, relative to body width W):
       dot-eye diameter 7.0 % W (6–8 % required) · spacing 26 % W (24–28 %) · protrusion 0.6 % W (≤ 1 %)

   Expressions (wordless, gap-moe — “평소엔 순하고 단순, 화나거나 기쁠 땐 엄청 과한 표정”):
       calm    → dark chocolate clay dot eyes + tiny dot mouth, natural blink every 2.6–5.4 s
       curious → slightly bigger dot eyes, small “o” mouth, one raised brow
       sulky   → half-lidded eyes, slanted brows, little pout
       angry   → furrowed slanted brows, shrunk pupils with a white highlight, wide open shouting mouth with
                 a teeth bar + two fangs, trembling
       happy   → big crescent `^ ^` closed-smile eyes with sparkle glints, rosy blush cheek pads, wide open
                 laughing mouth with tongue (evolve / pick map to happy)
       sleepy  → closed curved eyelid lines, clean 3D “Zz” mark, small “o” mouth
       ko      → X eyes

   OVERLAY SAFETY: on the current painted-face `.glb` textures the rig must stay OFF so its 3D eyes never
   double up with the painted ones — `overlay` defaults to `false` and the rig's root stays hidden until
   `setOverlay(true)` (preview scenes / blank models pass `overlay: true` or `spec.blank`). */

export const FACE_ANCHOR_NAMES = ['FaceAnchorL', 'FaceAnchorR', 'FaceAnchorMouth'];
export const FACE_RIG_SPEC = { eyeDiameter: 0.07, eyeSpacing: 0.26, eyeProtrusion: 0.006, minRatio: 0.06, maxRatio: 0.08, minSpacing: 0.24, maxSpacing: 0.28, maxProtrusion: 0.01 };

const EXPR_ALIAS = {
  calm: 'calm', idle: 'calm', curious: 'curious', sulky: 'sulky', sleepy: 'sleepy', sleep: 'sleepy',
  angry: 'angry', battle: 'angry', happy: 'happy', pick: 'happy', evolve: 'happy', ko: 'ko',
};

/** resolve FaceAnchorL / FaceAnchorR / FaceAnchorMouth in the group's local frame */
export function resolveFaceAnchors(group, opts = {}) {
  group.updateMatrixWorld(true);
  const invG = new THREE.Matrix4().copy(group.matrixWorld).invert();
  const gq = group.getWorldQuaternion(new THREE.Quaternion()).invert();
  const found = {};
  group.traverse((o) => { if (FACE_ANCHOR_NAMES.includes(o.name)) found[o.name] = o; });
  // body bounds only (helper meshes such as a contact-shadow disc opt out with userData.faceRigSkip)
  const bodyMeshes = [];
  group.traverse((o) => { if (o.isMesh && !o.userData.faceRigSkip) bodyMeshes.push(o); });
  const box = new THREE.Box3();
  for (const m of bodyMeshes) box.expandByObject(m);
  if (box.isEmpty()) box.setFromObject(group);
  // convert the world-space box into the group's local frame
  const bc = box.getCenter(new THREE.Vector3()).applyMatrix4(invG);
  const bs = box.getSize(new THREE.Vector3());
  const boxMin = new THREE.Vector3(bc.x - bs.x / 2, bc.y - bs.y / 2, bc.z - bs.z / 2);
  const boxMax = new THREE.Vector3(bc.x + bs.x / 2, bc.y + bs.y / 2, bc.z + bs.z / 2);
  const size = bs;
  const center = bc;
  const W = Math.max(size.x, 1e-3), H = Math.max(size.y, 1e-3), D = Math.max(size.z, 1e-3);

  if (FACE_ANCHOR_NAMES.every((n) => found[n])) {
    const anchors = {};
    for (const n of FACE_ANCHOR_NAMES) {
      const o = found[n];
      const p = new THREE.Vector3(); o.getWorldPosition(p); p.applyMatrix4(invG);
      const q = new THREE.Quaternion(); o.getWorldQuaternion(q); q.premultiply(gq);
      const normal = new THREE.Vector3(0, 0, 1).applyQuaternion(q);
      if (normal.lengthSq() < 1e-6) normal.set(0, 0, 1);
      anchors[n] = { name: n, pos: p, normal: normal.normalize(), fromNode: true };
    }
    return { anchors, width: opts.faceWidth || W, height: H, depth: D, source: 'named' };
  }

  // ray-cast from +Z onto the real surface at the canonical layout (group-local coordinates → world)
  const raycaster = new THREE.Raycaster();
  const dir = new THREE.Vector3(0, 0, -1).transformDirection(group.matrixWorld);
  const meshes = bodyMeshes;
  const surf = (x, y) => {
    if (meshes.length) {
      const origin = new THREE.Vector3(x, y, boxMax.z + Math.max(0.5, D)).applyMatrix4(group.matrixWorld);
      raycaster.set(origin, dir);
      raycaster.near = 0; raycaster.far = Math.max(2, D * 4 + 2);
      const hits = raycaster.intersectObjects(meshes, false);
      if (hits.length) {
        const p = hits[0].point.clone().applyMatrix4(invG);
        let n = new THREE.Vector3(0, 0, 1);
        if (hits[0].face) { n = hits[0].face.normal.clone().transformDirection(hits[0].object.matrixWorld); n.applyQuaternion(gq); n.normalize(); }
        return { pos: p, normal: n, hit: true };
      }
    }
    return { pos: new THREE.Vector3(x, y, boxMax.z - Math.max(0.004, 0.02 * W)), normal: new THREE.Vector3(0, 0, 1), hit: false };
  };
  const eyeX = 0.5 * FACE_RIG_SPEC.eyeSpacing * W;
  const eyeY = center.y + 0.02 * H;
  const mouthY = eyeY - 0.15 * W;
  const L = surf(center.x - eyeX, eyeY);
  const R = surf(center.x + eyeX, eyeY);
  const M = surf(center.x, mouthY);
  const anchors = {
    FaceAnchorL: { name: 'FaceAnchorL', ...L },
    FaceAnchorR: { name: 'FaceAnchorR', ...R },
    FaceAnchorMouth: { name: 'FaceAnchorMouth', ...M },
  };
  return { anchors, width: opts.faceWidth || W, height: H, depth: D, source: 'raycast' };
}

const _geoms = {};
function geom(name) {
  if (_geoms[name]) return _geoms[name];
  if (name === 'sphere') _geoms[name] = new THREE.SphereGeometry(1, 24, 16);
  else if (name === 'arc') _geoms[name] = new THREE.TorusGeometry(1, 0.2, 10, 26, Math.PI);   // upper semicircle
  else if (name === 'ring') _geoms[name] = new THREE.TorusGeometry(1, 0.32, 10, 24);          // full “o”
  else if (name === 'cone') _geoms[name] = new THREE.ConeGeometry(1, 1, 12);                  // apex +Y
  else if (name === 'box') _geoms[name] = new THREE.BoxGeometry(1, 1, 1);
  else if (name === 'plane') _geoms[name] = new THREE.PlaneGeometry(1, 1);
  return _geoms[name];
}

/* v8.7: the sleepy “Z” glyph — one clean cream Z with a soft taupe clay outline (drawn on a 256² canvas) */
let _zzTex = null;
function zzTexture() {
  if (_zzTex) return _zzTex;
  if (typeof document === 'undefined') return null;
  const cv = document.createElement('canvas');
  cv.width = 256; cv.height = 256;
  const ctx = cv.getContext('2d');
  const paint = () => {
    ctx.clearRect(0, 0, 256, 256);
    ctx.lineJoin = 'round'; ctx.lineCap = 'round';
    const z = (w, col) => {
      ctx.beginPath(); ctx.moveTo(58, 68); ctx.lineTo(198, 68); ctx.lineTo(58, 188); ctx.lineTo(198, 188);
      ctx.lineWidth = w; ctx.strokeStyle = col; ctx.stroke();
    };
    z(64, '#7B6957');   // soft taupe outline
    z(30, '#FBF3E4');   // cream clay fill
  };
  paint();
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.magFilter = THREE.LinearFilter; tex.minFilter = THREE.LinearFilter; tex.generateMipmaps = false;
  _zzTex = tex;
  return tex;
}

export class FaceRig {
  constructor({ group, anchors = null, overlay = false, expr = 'calm', faceWidth = null, palette = {} } = {}) {
    this.kind = 'facerig';
    this.group = group;
    let res;
    if (anchors && anchors.FaceAnchorL && anchors.FaceAnchorR && anchors.FaceAnchorMouth) {
      const L = anchors.FaceAnchorL.pos, R = anchors.FaceAnchorR.pos;
      res = { anchors, width: faceWidth || anchors.width || Math.max(0.1, Math.abs(R.x - L.x) / FACE_RIG_SPEC.eyeSpacing), height: anchors.height || 1, depth: 0.5, source: 'given' };
    } else {
      res = resolveFaceAnchors(group, { faceWidth });
    }
    this.anchors = res.anchors;
    this.width = faceWidth || res.width;
    this.source = res.source;
    this.overlay = !!overlay;          // default false — never cover painted-face .glb eyes
    this.enabled = this.overlay;
    this.expr = null;
    this.look = { x: 0, y: 0 };
    this.pulse = 0;
    this.tremble = 0;
    this.t = 0;
    this.drawCount = 0;
    this._blinkT = 2.2 + Math.random() * 2.0;
    this._blinkP = 0;

    const Lp = this.anchors.FaceAnchorL.pos, Rp = this.anchors.FaceAnchorR.pos, Mp = this.anchors.FaceAnchorMouth.pos;
    const xAxis = new THREE.Vector3().subVectors(Rp, Lp);
    this._spacing = xAxis.length();
    xAxis.normalize();
    const zAvg = new THREE.Vector3().add(this.anchors.FaceAnchorL.normal).add(this.anchors.FaceAnchorR.normal).add(this.anchors.FaceAnchorMouth.normal);
    if (zAvg.lengthSq() < 1e-6) zAvg.set(0, 0, 1);
    const yAxis = new THREE.Vector3().crossVectors(zAvg.normalize(), xAxis).normalize();
    const zAxis = new THREE.Vector3().crossVectors(xAxis, yAxis).normalize();
    const center = new THREE.Vector3().addVectors(Lp, Rp).multiplyScalar(0.5);
    const frame = new THREE.Matrix4().makeBasis(xAxis, yAxis, zAxis).setPosition(center);
    const invFrame = frame.clone().invert();
    this._frame = frame;
    this.local = {
      L: Lp.clone().applyMatrix4(invFrame),
      R: Rp.clone().applyMatrix4(invFrame),
      M: Mp.clone().applyMatrix4(invFrame),
    };

    this.root = new THREE.Group();
    this.root.name = 'FaceRig';
    this.root.matrixAutoUpdate = false;
    this.root.matrix.copy(frame);
    this.root.visible = this.enabled;
    group.add(this.root);

    const C = {
      dark: '#35241b', brow: '#3a281f', white: '#fff8ec', mouth: '#4a1d1b', tongue: '#ec8792',
      fang: '#fffbf2', blush: '#f2929f', ...palette,
    };
    this.parts = {};
    const add = (key, gname, color, baseOpacity = 1) => {
      const mat = new THREE.MeshStandardMaterial({ color, roughness: 0.84, metalness: 0.0, transparent: true, opacity: baseOpacity });
      const mesh = new THREE.Mesh(geom(gname), mat);
      mesh.name = key; mesh.renderOrder = 6; mesh.visible = false; mesh.frustumCulled = false; mesh.castShadow = false;
      this.root.add(mesh);
      const z = () => ({ x: 0, y: 0, z: 0, sx: 0.001, sy: 0.001, sz: 0.001, rx: 0, ry: 0, rz: 0, op: 0 });
      this.parts[key] = { mesh, mat, baseOpacity, cur: z(), tgt: z() };
    };
    // eyes
    add('eyeL', 'sphere', C.dark); add('eyeR', 'sphere', C.dark);
    add('glintL', 'sphere', C.white); add('glintR', 'sphere', C.white);
    add('browL', 'box', C.brow); add('browR', 'box', C.brow);
    add('arcL', 'arc', C.dark); add('arcR', 'arc', C.dark);
    add('lidL', 'arc', C.dark); add('lidR', 'arc', C.dark);
    add('x1L', 'box', C.dark); add('x2L', 'box', C.dark); add('x1R', 'box', C.dark); add('x2R', 'box', C.dark);
    add('blushL', 'sphere', C.blush, 0.9); add('blushR', 'sphere', C.blush, 0.9);
    // mouth
    add('mouthDot', 'sphere', C.mouth);
    add('mouthOpen', 'sphere', C.mouth);
    add('tongue', 'sphere', C.tongue);
    add('teeth', 'box', C.fang);
    add('fangL', 'cone', C.fang); add('fangR', 'cone', C.fang);
    add('mouthRing', 'ring', C.mouth);
    add('mouthPout', 'arc', C.mouth);
    // v8.7: clean “Zz” sleep mark (big Z + small z planes, shown only for sleepy)
    const zzt = zzTexture();
    if (zzt) {
      for (const key of ['zzBig', 'zzSmall']) {
        // depthTest off (like the app's mood glyph sprites) → the Zz always sits cleanly in front of the clay
        const mat = new THREE.MeshBasicMaterial({ map: zzt, transparent: true, opacity: 0, depthWrite: false, depthTest: false, side: THREE.DoubleSide, toneMapped: false });
        const mesh = new THREE.Mesh(geom('plane'), mat);
        mesh.name = key; mesh.renderOrder = 8; mesh.visible = false; mesh.frustumCulled = false;
        this.root.add(mesh);
        const z = () => ({ x: 0, y: 0, z: 0, sx: 0.001, sy: 0.001, sz: 1, rx: 0, ry: 0, rz: 0, op: 0 });
        this.parts[key] = { mesh, mat, baseOpacity: 1, cur: z(), tgt: z() };
      }
    }

    this.setExpr(expr || 'calm', { instant: true });
  }

  _hideAll() {
    for (const k in this.parts) this.parts[k].tgt.op = 0;
  }

  _T(key, x, y, z, sx, sy, sz, o = {}) {
    const t = this.parts[key].tgt;
    t.x = x; t.y = y; t.z = z; t.sx = sx; t.sy = sy; t.sz = sz;
    t.rx = o.rx || 0; t.ry = o.ry || 0; t.rz = o.rz || 0;
    t.op = o.op === undefined ? 1 : o.op;
  }

  _computeTargets() {
    this._hideAll();
    const W = this.width;
    const L = this.local.L, R = this.local.R, M = this.local.M;
    const rEye = 0.035 * W;                 // diameter 0.070 W
    const eyeDepth = 0.018 * W;
    const eyePro = 0.006 * W;               // calm protrusion 0.006 W ≤ 0.01 W
    const zL = L.z + eyePro - eyeDepth;
    const zR = R.z + eyePro - eyeDepth;
    const zMid = (L.z + R.z) * 0.5;
    const expr = this.expr || 'calm';

    const dot = (side, sx, sy, dy = 0, op = 1) => {
      const A = side === 'L' ? L : R;
      const z = side === 'L' ? zL : zR;
      this._T(side === 'L' ? 'eyeL' : 'eyeR', A.x, A.y + dy, z, rEye * sx, rEye * sy, eyeDepth, { op });
    };
    const glint = (side, dx, dy, s = 0.010 * W, op = 1, zAbs = null) => {
      const A = side === 'L' ? L : R;
      const z = zAbs !== null ? zAbs : (side === 'L' ? zL : zR) + eyeDepth * 0.82;
      this._T(side === 'L' ? 'glintL' : 'glintR', A.x + dx, A.y + dy, z, s, s, s * 0.45, { op });
    };
    const brows = (rzL, rzR, dy, len = 0.112 * W, th = 0.023 * W, op = 1) => {
      const z = zMid - 0.004 * W;
      this._T('browL', L.x, L.y + dy, z, len, th, 0.016 * W, { rz: rzL, op });
      this._T('browR', R.x, R.y + dy, z, len, th, 0.016 * W, { rz: rzR, op });
    };
    const arcs = (keyL, keyR, yOff, radius, rz) => {
      const s = radius; // torus gross radius ≈ 1.2 s
      this._T(keyL, L.x, L.y + yOff, L.z + 0.010 * W, s, s, s, { rz });
      this._T(keyR, R.x, R.y + yOff, R.z + 0.010 * W, s, s, s, { rz });
    };
    const blush = () => {
      const z = zMid - 0.004 * W;
      this._T('blushL', L.x * 1.24, L.y - 0.082 * W, z, 0.076 * W, 0.043 * W, 0.009 * W, { rz: 0.12 });
      this._T('blushR', R.x * 1.24, R.y - 0.082 * W, z, 0.076 * W, 0.043 * W, 0.009 * W, { rz: -0.12 });
    };

    if (expr === 'calm') {
      dot('L', 1, 1); dot('R', 1, 1);
      this._T('mouthDot', M.x, M.y, M.z - 0.005 * W, 0.017 * W, 0.012 * W, 0.010 * W);
    } else if (expr === 'curious') {
      dot('L', 1.12, 1.12, 0.002 * W); dot('R', 1.12, 1.12, 0.002 * W);
      glint('L', -0.012 * W, 0.012 * W, 0.008 * W); glint('R', -0.012 * W, 0.012 * W, 0.008 * W);
      // one raised brow (curious)
      const z = zMid - 0.004 * W;
      this._T('browR', R.x, R.y + 0.080 * W, z, 0.090 * W, 0.018 * W, 0.014 * W, { rz: 0.16 });
      this._T('mouthRing', M.x, M.y, M.z + 0.004 * W, 0.0075 * W, 0.0075 * W, 0.0075 * W);
    } else if (expr === 'sulky') {
      dot('L', 1.0, 0.52, -0.003 * W); dot('R', 1.0, 0.52, -0.003 * W);
      brows(0.24, -0.24, 0.056 * W, 0.090 * W, 0.018 * W, 0.9);
      this._T('mouthPout', M.x, M.y - 0.004 * W, M.z + 0.004 * W, 0.021 * W, 0.021 * W, 0.021 * W, { rz: 0 });
    } else if (expr === 'angry') {
      // shrunk constricted pupil + white highlight + furrowed brows
      dot('L', 0.90, 0.78, -0.004 * W); dot('R', 0.90, 0.78, -0.004 * W);
      glint('L', -0.010 * W, 0.012 * W, 0.0115 * W, 1, (L.z + eyePro - eyeDepth) + eyeDepth * 0.86);
      glint('R', -0.010 * W, 0.012 * W, 0.0115 * W, 1, (R.z + eyePro - eyeDepth) + eyeDepth * 0.86);
      brows(-0.44, 0.44, 0.058 * W, 0.114 * W, 0.024 * W);
      // wide shouting mouth + teeth bar + two fangs
      const mz = M.z - 0.004 * W;
      this._T('mouthOpen', M.x, M.y - 0.002 * W, mz, 0.060 * W, 0.050 * W, 0.020 * W);
      this._T('teeth', M.x, M.y + 0.030 * W, M.z + 0.008 * W, 0.088 * W, 0.014 * W, 0.013 * W);
      this._T('fangL', M.x - 0.036 * W, M.y + 0.018 * W, M.z + 0.010 * W, 0.013 * W, 0.034 * W, 0.012 * W, { rz: Math.PI });
      this._T('fangR', M.x + 0.036 * W, M.y + 0.018 * W, M.z + 0.010 * W, 0.013 * W, 0.034 * W, 0.012 * W, { rz: Math.PI });
      this._T('tongue', M.x, M.y - 0.032 * W, M.z + 0.004 * W, 0.032 * W, 0.016 * W, 0.010 * W);
    } else if (expr === 'happy') {
      // `^ ^` closed-smile crescent eyes + sparkle glints + rosy blush pads + big laughing mouth with tongue
      arcs('arcL', 'arcR', 0.006 * W, 0.039 * W, 0);
      glint('L', -0.018 * W, 0.024 * W, 0.0125 * W, 1, L.z + 0.015 * W);
      glint('R', 0.018 * W, 0.024 * W, 0.0125 * W, 1, R.z + 0.015 * W);
      blush();
      this._T('mouthOpen', M.x, M.y - 0.006 * W, M.z - 0.003 * W, 0.056 * W, 0.044 * W, 0.018 * W);
      this._T('tongue', M.x, M.y - 0.020 * W, M.z + 0.009 * W, 0.034 * W, 0.022 * W, 0.010 * W);
    } else if (expr === 'sleepy') {
      arcs('lidL', 'lidR', -0.002 * W, 0.038 * W, Math.PI);   // closed curved eyelid lines
      this._T('mouthRing', M.x, M.y, M.z + 0.004 * W, 0.009 * W, 0.009 * W, 0.009 * W);
      // v8.7 (Mash): clean “Zz” drifting up beside the right temple — small z first, bigger Z above-right
      if (this.parts.zzBig && this.parts.zzSmall) {
        const zz = Math.max(L.z, R.z) + 0.10 * W;
        this._T('zzSmall', R.x + 0.02 * W, R.y + 0.16 * W, zz, 0.120 * W, 0.120 * W, 1, { rz: -0.10, op: 0.96 });
        this._T('zzBig', R.x + 0.17 * W, R.y + 0.34 * W, zz, 0.175 * W, 0.175 * W, 1, { rz: 0.10, op: 1 });
      }
    } else if (expr === 'ko') {
      const bz = zMid + 0.006 * W;
      const len = 0.072 * W, th = 0.015 * W, dp = 0.015 * W;
      this._T('x1L', L.x, L.y, bz, len, th, dp, { rz: 0.78 });
      this._T('x2L', L.x, L.y, bz, len, th, dp, { rz: -0.78 });
      this._T('x1R', R.x, R.y, bz, len, th, dp, { rz: 0.78 });
      this._T('x2R', R.x, R.y, bz, len, th, dp, { rz: -0.78 });
      this._T('mouthPout', M.x, M.y - 0.004 * W, M.z + 0.004 * W, 0.022 * W, 0.022 * W, 0.022 * W, { rz: 0 });
    }
  }

  _snap() {
    for (const k in this.parts) {
      const P = this.parts[k];
      Object.assign(P.cur, P.tgt);
    }
  }

  setExpr(name, opts = {}) {
    const raw = String(name || 'calm').toLowerCase();
    const e = EXPR_ALIAS[raw] || 'calm';
    if (e === this.expr) return;
    this.expr = e;
    this._computeTargets();
    if (opts.instant) this._snap();
    this.drawCount++;
  }

  setLook(x, y) { this.look.x = clamp(x || 0, -1, 1); this.look.y = clamp(y || 0, -1, 1); }
  setTremble(v) { this.tremble = clamp(v || 0, 0, 2.4); }
  setPulse(v) { this.pulse = clamp(v || 0, 0, 1); }

  /** overlay gate: OFF by default so the rig never draws over the painted-face `.glb` textures */
  setOverlay(v) { this.overlay = !!v; this.enabled = this.overlay; this.root.visible = this.enabled; return this.enabled; }

  update(dt) {
    if (!this.enabled) return;
    this.t += dt;
    const dotted = (this.expr === 'calm' || this.expr === 'curious' || this.expr === 'sulky');
    if (dotted) {
      this._blinkT -= dt;
      if (this._blinkT <= 0) { this._blinkT = 2.6 + Math.random() * 2.8; this._blinkP = 1; }
    }
    if (this._blinkP > 0) this._blinkP = Math.max(0, this._blinkP - dt / 0.16);
    const blinkK = dotted ? Math.sin(Math.min(1, this._blinkP) * Math.PI) : 0;
    const k = 1 - Math.exp(-16 * dt);
    const W = this.width;
    const jit = this.expr === 'angry' ? 0.0032 * W * (0.35 + this.tremble) : 0;
    const jx = jit ? Math.sin(this.t * 57.0) * jit : 0;
    const jy = jit ? Math.cos(this.t * 43.0) * jit : 0;
    const lx = this.look.x * 0.010 * W, ly = this.look.y * 0.007 * W;
    for (const key in this.parts) {
      const P = this.parts[key], c = P.cur, t = P.tgt;
      let tx = t.x, ty = t.y, tz = t.z, tsx = t.sx, tsy = t.sy, tsz = t.sz, trx = t.rx, try_ = t.ry, trz = t.rz, top = t.op;
      const isEye = (key === 'eyeL' || key === 'eyeR' || key === 'arcL' || key === 'arcR' || key === 'lidL' || key === 'lidR' || key[0] === 'x');
      if (isEye) { tx += lx + jx; ty += ly + jy; }
      if (key === 'glintL' || key === 'glintR') { tx += lx + jx; ty += ly + jy; top *= (1 - blinkK); }
      if ((key === 'eyeL' || key === 'eyeR') && blinkK > 0) tsy *= 1 - 0.92 * blinkK;
      if (this.expr === 'angry') {
        tx += jx; ty += jy;
        if (key === 'browL' || key === 'browR' || key === 'teeth' || key === 'mouthOpen' || key === 'fangL' || key === 'fangR') {
          const pl = 1 + 0.06 * this.pulse; tsx *= pl; tsy *= pl;
        }
      }
      c.x += (tx - c.x) * k; c.y += (ty - c.y) * k; c.z += (tz - c.z) * k;
      c.sx += (tsx - c.sx) * k; c.sy += (tsy - c.sy) * k; c.sz += (tsz - c.sz) * k;
      c.rx += (trx - c.rx) * k; c.ry += (try_ - c.ry) * k; c.rz += (trz - c.rz) * k;
      c.op += (top - c.op) * k;
      const m = P.mesh;
      m.position.set(c.x, c.y, c.z);
      m.scale.set(Math.max(1e-4, c.sx), Math.max(1e-4, c.sy), Math.max(1e-4, c.sz));
      m.rotation.set(c.rx, c.ry, c.rz);
      m.visible = c.op > 0.02;
      P.mat.opacity = clamp(c.op * P.baseOpacity, 0, 1);
      if (key === 'zzBig' || key === 'zzSmall') {
        // gentle sleep drift: the Zz pair bobs and breathes a little
        const ph = key === 'zzBig' ? 0.6 : 0;
        m.position.y += Math.sin(this.t * 1.5 + ph) * 0.020 * W;
        m.position.x += Math.sin(this.t * 1.1 + ph) * 0.010 * W;
        P.mat.opacity *= 0.84 + 0.16 * Math.sin(this.t * 1.7 + ph);
        P.mat.opacity = clamp(P.mat.opacity, 0, 1);
      }
    }
  }

  getMetrics() {
    const W = this.width;
    const vis = {};
    for (const k in this.parts) if (this.parts[k].mesh.visible && this.parts[k].cur.op > 0.5) vis[k] = +this.parts[k].cur.op.toFixed(2);
    return {
      kind: 'facerig', expr: this.expr, overlay: this.overlay, enabled: this.enabled, visible: this.root.visible,
      source: this.source, width: +W.toFixed(4), drawCount: this.drawCount,
      anchors: {
        FaceAnchorL: this.local.L.toArray().map((v) => +v.toFixed(3)),
        FaceAnchorR: this.local.R.toArray().map((v) => +v.toFixed(3)),
        FaceAnchorMouth: this.local.M.toArray().map((v) => +v.toFixed(3)),
      },
      eyeDiameterRatio: FACE_RIG_SPEC.eyeDiameter, eyeSpacingRatio: +(this._spacing / W).toFixed(4), eyeProtrusionRatio: FACE_RIG_SPEC.eyeProtrusion,
      shown: vis,
      blinkT: +this._blinkT.toFixed(2),
      // numeric state for unit checks
      pupilScale: { x: +this.parts.eyeL.cur.sx.toFixed(4), y: +this.parts.eyeL.cur.sy.toFixed(4), op: +this.parts.eyeL.cur.op.toFixed(2) },
      browOp: +Math.max(this.parts.browL.cur.op, this.parts.browR.cur.op).toFixed(2),
      browRotL: +this.parts.browL.cur.rz.toFixed(3),
      crescentOp: +Math.max(this.parts.arcL.cur.op, this.parts.arcR.cur.op).toFixed(2),
      lidOp: +Math.max(this.parts.lidL.cur.op, this.parts.lidR.cur.op).toFixed(2),
      blushOp: +Math.max(this.parts.blushL.cur.op, this.parts.blushR.cur.op).toFixed(2),
      mouthOpenOp: +this.parts.mouthOpen.cur.op.toFixed(2),
      tongueOp: +this.parts.tongue.cur.op.toFixed(2),
      teethOp: +this.parts.teeth.cur.op.toFixed(2),
      fangOp: +this.parts.fangL.cur.op.toFixed(2),
      mouthRingOp: +this.parts.mouthRing.cur.op.toFixed(2),
      zzOp: this.parts.zzBig ? +Math.max(this.parts.zzBig.cur.op, this.parts.zzSmall.cur.op).toFixed(2) : 0,
      zzVisible: !!(this.parts.zzBig && this.parts.zzBig.mesh.visible && this.parts.zzBig.cur.op > 0.5),
      mouthDotOp: +this.parts.mouthDot.cur.op.toFixed(2),
      glintOp: +Math.max(this.parts.glintL.cur.op, this.parts.glintR.cur.op).toFixed(2),
    };
  }

  dispose() {
    if (this.root.parent) this.root.parent.remove(this.root);
    for (const k in this.parts) {
      const P = this.parts[k];
      P.mat.dispose();
    }
    this.parts = {};
  }
}
