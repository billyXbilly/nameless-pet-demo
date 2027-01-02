import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { buildClayProp, CLAY_PROP_IDS, CLAY_PROPS } from './clayProps.js';
import { LOW_CONFIDENCE } from './clayMatcher.js';
import { easeOutBack, clamp } from './utils.js';

/* ================================================================== v9.0 clay picker preview (in the scan overlay)
   A small second WebGL studio inside `#clay-picker` that shows the selected prop as a real smooth 3D clay
   object while the photo is still on the scan screen:

       · cream clay studio backdrop (CSS) + transparent renderer + soft contact shadow
       · same studio light rig / matte clay material as the pet room → what you see is what the pet gets
       · gentle idle sway + pop-in when the shape is swapped ("Tap a shape" grid, 12 pills)
       · grid cells show the two matched clay colours as a dot; the recommended shape carries a "Best" tag */

const S = { rate: 0.8, sway: 0.36 };

export class ClayPreview {
  constructor({ onSelect, audio } = {}) {
    this.onSelect = onSelect || null;
    this.audio = audio || null;
    this.root = document.getElementById('clay-picker');
    this.canvas = document.getElementById('clay-preview-canvas');
    this.grid = document.getElementById('clay-grid');
    this.metaEl = document.getElementById('clay-match-meta');
    this.titleEl = document.getElementById('clay-title');
    this.subEl = document.getElementById('clay-sub');
    this.visible = false;
    this.gl = null;
    this.t = 0;
    this.pop = 0;
    this.propId = null;
    this.primary = '#A9BCD0';
    this.accent = '#F4E9D4';
    this.recommended = null;
    this.confidence = 1;
    this.userPicked = false;
    this.prop = null;
    this.errors = [];
    this._cells = new Map();
    this._buildGrid();
    this._onResize = () => this._resize();
    window.addEventListener('resize', this._onResize);
  }

  _buildGrid() {
    if (!this.grid) return;
    this.grid.innerHTML = '';
    for (const id of CLAY_PROP_IDS) {
      const meta = CLAY_PROPS[id];
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'clay-cell';
      b.dataset.prop = id;
      b.setAttribute('aria-pressed', 'false');
      b.setAttribute('aria-label', meta.name);
      b.innerHTML = `<i class="clay-dot"></i><span>${meta.name}</span><em class="clay-best">Best</em>`;
      b.addEventListener('click', () => this._click(id));
      this.grid.appendChild(b);
      this._cells.set(id, b);
    }
  }

  _click(id) {
    if (!this.visible || this.disabled) return;
    this.audio && this.audio.play && this.audio.play('pop');
    if (this.onSelect) this.onSelect(id);
  }

  /* ---------------------------------------------------------------- GL studio (lazy) */
  _ensureGL() {
    if (this.gl) return true;
    if (!this.canvas) return false;
    try {
      const renderer = new THREE.WebGLRenderer({ canvas: this.canvas, antialias: true, alpha: true, powerPreference: 'high-performance' });
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      renderer.outputColorSpace = THREE.SRGBColorSpace;
      renderer.toneMapping = THREE.NoToneMapping;
      renderer.shadowMap.enabled = true;
      renderer.shadowMap.type = THREE.PCFSoftShadowMap;
      renderer.setClearColor(0x000000, 0);
      const scene = new THREE.Scene();
      try {
        const pmrem = new THREE.PMREMGenerator(renderer);
        scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
        scene.environmentIntensity = 0.52;   // same studio env as the pet room (clay.js setupStudio)
        pmrem.dispose();
      } catch (e) { /* direct lights still shade the clay */ }
      scene.add(new THREE.HemisphereLight('#FFFDF8', '#D9CBB8', 0.40));
      const sun = new THREE.DirectionalLight('#FFF9EE', 0.92);
      sun.position.set(-3.4, 6.4, 4.8);
      sun.castShadow = true;
      sun.shadow.mapSize.set(512, 512);
      sun.shadow.camera.left = -2; sun.shadow.camera.right = 2;
      sun.shadow.camera.top = 2; sun.shadow.camera.bottom = -2;
      sun.shadow.camera.near = 1; sun.shadow.camera.far = 20;
      sun.shadow.bias = -0.0006; sun.shadow.normalBias = 0.03;
      scene.add(sun);
      const fill = new THREE.DirectionalLight('#FFFFFF', 0.32); fill.position.set(4.6, 2.6, -2.8); scene.add(fill);
      const rim = new THREE.DirectionalLight('#FFEEDC', 0.18); rim.position.set(1.5, 3.2, -4.5); scene.add(rim);
      const floor = new THREE.Mesh(new THREE.CircleGeometry(3, 48), new THREE.ShadowMaterial({ color: new THREE.Color('#5d4c3c'), opacity: 0.22 }));
      floor.rotation.x = -Math.PI / 2; floor.position.y = -0.004; floor.receiveShadow = true; scene.add(floor);
      const camera = new THREE.PerspectiveCamera(32, 1, 0.05, 20);
      camera.position.set(0, 0.80, 2.42);
      camera.lookAt(0, 0.47, 0);
      const holder = new THREE.Group();
      scene.add(holder);
      this.gl = { renderer, scene, camera, holder };
      return true;
    } catch (err) {
      this.errors.push(String((err && err.message) || err));
      return false;
    }
  }

  _resize() {
    if (!this.gl || !this.canvas) return;
    const w = this.canvas.clientWidth || this.canvas.parentElement?.clientWidth || 300;
    const h = this.canvas.clientHeight || this.canvas.parentElement?.clientHeight || 300;
    if (w < 2 || h < 2) return;
    this.gl.renderer.setSize(w, h, false);
    this.gl.camera.aspect = w / h;
    // keep the prop comfortably framed on wide desktop canvases too
    const dist = this.gl.camera.aspect > 1.5 ? 2.42 * (1 + (this.gl.camera.aspect - 1.5) * 0.22) : 2.42;
    this.gl.camera.position.set(0, 0.80, dist);
    this.gl.camera.lookAt(0, 0.47, 0);
    this.gl.camera.updateProjectionMatrix();
  }

  _disposeProp() {
    if (!this.prop) return;
    if (this.gl) this.gl.holder.remove(this.prop);
    this.prop.traverse((o) => {
      if (o.isMesh) {
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        for (const m of mats) if (m && !m.userData?.shared) m.dispose();
      }
    });
    this.prop = null;
  }

  _rebuild(animate) {
    if (!this._ensureGL()) return;
    this._disposeProp();
    const g = buildClayProp(this.propId, this.primary, this.accent);
    if (!g) return;
    this.prop = g;
    this.gl.holder.add(g);
    this.pop = animate ? 0 : 1;
    this._resize();
  }

  /* ---------------------------------------------------------------- public API */
  /** show the picker with clay state { propId, primary, accent, recommended, confidence, userPicked } */
  show(state) {
    this.visible = true;
    this.disabled = false;
    this.propId = state.propId;
    this.primary = state.primary;
    this.accent = state.accent;
    this.recommended = state.recommended || state.propId;
    this.confidence = state.confidence ?? 1;
    this.userPicked = !!state.userPicked;
    this.t = 0;
    this._syncUI();
    this._rebuild(true);
    this._startLoop();
  }

  /** v9.1: match quality state — confidence < 0.25 → honest "Not sure · Pick a shape" (no Best fit tag) */
  setMatch({ recommended, confidence, userPicked } = {}) {
    if (recommended !== undefined && recommended !== null) this.recommended = recommended;
    if (confidence !== undefined && confidence !== null) this.confidence = confidence;
    if (userPicked !== undefined) this.userPicked = !!userPicked;
    this._syncUI();
  }

  get lowConfidence() { return this.confidence < LOW_CONFIDENCE && !this.userPicked; }

  hide() {
    this.visible = false;
    this._stopLoop();
    this._disposeProp();
  }

  setDisabled(v) { this.disabled = !!v; if (this.root) this.root.classList.toggle('busy', this.disabled); }

  /** swap to another prop (user tap) or recolour the current one */
  setProp(propId, primary, accent, opts = {}) {
    const changed = propId !== this.propId || primary !== this.primary || accent !== this.accent;
    this.propId = propId;
    this.primary = primary;
    this.accent = accent;
    this._syncUI();
    if (changed) this._rebuild(opts.animate !== false);
  }

  setRecommended(propId) { this.recommended = propId; this._syncUI(); }

  _syncUI() {
    const low = this.lowConfidence;
    if (this.titleEl) this.titleEl.textContent = 'Clay Match!';
    // v9.1 (Andrew v9.0 review): the silhouette heuristic is a guess, not a classifier. When the score gap
    // is under LOW_CONFIDENCE (0.25) the picker says so honestly instead of claiming a "best fit".
    if (this.subEl) this.subEl.textContent = low ? 'Not sure · Pick a shape' : 'Tap a shape';
    for (const [id, b] of this._cells) {
      const on = id === this.propId;
      b.classList.toggle('on', on);
      b.classList.toggle('best', !low && id === this.recommended);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
      const dot = b.querySelector('.clay-dot');
      if (dot) dot.style.background = `linear-gradient(135deg, ${this.primary} 0 50%, ${this.accent} 50% 100%)`;
    }
    if (this.metaEl) {
      const meta = CLAY_PROPS[this.propId] || {};
      const tag = (!low && this.propId === this.recommended) ? ' · best fit' : '';
      this.metaEl.innerHTML = `<i style="background:${this.primary}"></i><i style="background:${this.accent}"></i><span>${meta.name || ''}${tag}</span>`;
    }
  }

  _startLoop() {
    if (this._raf) return;
    let last = performance.now();
    const tick = (now) => {
      if (!this.visible) { this._raf = 0; return; }
      this._raf = requestAnimationFrame(tick);
      const dt = Math.min(0.05, Math.max(0.001, (now - last) / 1000));
      last = now;
      this.t += dt;
      this._render(dt);
    };
    this._raf = requestAnimationFrame(tick);
  }
  _stopLoop() { if (this._raf) cancelAnimationFrame(this._raf); this._raf = 0; }

  _render(dt) {
    const gl = this.gl;
    if (!gl || !this.prop) return;
    if (!this.canvas.clientWidth || !this.canvas.clientHeight) return;
    // pop-in: squash & bounce from 0.70 → 1.06 → 1 (same clay feel as the evolve settle)
    if (this.pop < 1) {
      this.pop = Math.min(1, this.pop + dt / 0.30);
      const k = easeOutBack(this.pop);
      this.prop.scale.setScalar(0.70 + 0.30 * k);
      this.prop.position.y = (1 - this.pop) * (1 - this.pop) * 0.10;
    } else {
      this.prop.scale.setScalar(1);
      this.prop.position.y = Math.sin(this.t * 1.4) * 0.012;
    }
    gl.holder.rotation.y = Math.sin(this.t * S.rate + 0.4) * S.sway + 0.12;
    gl.renderer.render(gl.scene, gl.camera);
  }

  getDebug() {
    return {
      visible: this.visible, propId: this.propId, primary: this.primary, accent: this.accent,
      recommended: this.recommended, confidence: this.confidence, userPicked: !!this.userPicked,
      lowConfidence: this.lowConfidence, errors: this.errors.slice(),
      copy: {
        title: this.titleEl ? this.titleEl.textContent : null,
        sub: this.subEl ? this.subEl.textContent : null,
        meta: this.metaEl ? this.metaEl.textContent : null,
      },
      material: this.prop ? { roughness: +this.prop.userData.material.roughness.toFixed(2), metalness: 0, bump: !!this.prop.userData.material.bumpMap, bumpScale: +this.prop.userData.material.bumpScale.toFixed(3), envIntensity: +this.prop.userData.material.envMapIntensity.toFixed(2) } : null,
      propSize: this.prop ? this.prop.userData.size : null,
      canvas: this.canvas ? { w: this.canvas.clientWidth, h: this.canvas.clientHeight } : null,
      cells: Array.from(this._cells.values()).map((b) => ({ id: b.dataset.prop, on: b.classList.contains('on'), best: b.classList.contains('best') })),
    };
  }
}
