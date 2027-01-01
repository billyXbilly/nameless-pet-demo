import * as THREE from 'three';
import { TAU, makeCanvasTexture, registerCanvasRedraw } from './utils.js';

function starTexture() {
  const tex = makeCanvasTexture(64, 64, (ctx, w, h) => {
    ctx.clearRect(0, 0, w, h);
    const g = ctx.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, w / 2);
    g.addColorStop(0, 'rgba(255,255,255,1)');
    g.addColorStop(0.25, 'rgba(255,250,230,0.95)');
    g.addColorStop(0.55, 'rgba(255,230,170,0.35)');
    g.addColorStop(1, 'rgba(255,220,150,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = 'rgba(255,255,255,0.95)';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.moveTo(w / 2, 4); ctx.lineTo(w / 2, h - 4);
    ctx.moveTo(4, h / 2); ctx.lineTo(w - 4, h / 2);
    ctx.stroke();
  });
  // point sprites sample without screen-space derivatives → mipmaps made the spark read as blocky pixels
  tex.generateMipmaps = false;
  tex.minFilter = THREE.LinearFilter; tex.magFilter = THREE.LinearFilter;
  return tex;
}

/* soft round clay-dust puff (radial gradient, linear filtered — no square pixels) */
function dustColorTexture() {
  const cv = document.createElement('canvas');
  cv.width = 32; cv.height = 32;
  const ctx = cv.getContext('2d');
  const paint = () => {
    ctx.clearRect(0, 0, 32, 32);
    const g = ctx.createRadialGradient(16, 16, 1, 16, 16, 15);
    g.addColorStop(0, 'rgba(255,255,255,0.95)');
    g.addColorStop(0.55, 'rgba(255,255,255,0.75)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 32, 32);
  };
  paint();
  const tex = new THREE.CanvasTexture(cv);
  tex.generateMipmaps = false;
  tex.minFilter = THREE.LinearFilter; tex.magFilter = THREE.LinearFilter;
  registerCanvasRedraw(() => { paint(); tex.needsUpdate = true; });
  return tex;
}

/* soft round light mote (radial glow, additive — v7.1 "가법운 빛 입자", no bloom pass) */
function moteColorTexture() {
  const cv = document.createElement('canvas');
  cv.width = 32; cv.height = 32;
  const ctx = cv.getContext('2d');
  const paint = () => {
    ctx.clearRect(0, 0, 32, 32);
    const g = ctx.createRadialGradient(16, 16, 0, 16, 16, 15);
    g.addColorStop(0, 'rgba(255,255,255,1)');
    g.addColorStop(0.35, 'rgba(255,250,235,0.9)');
    g.addColorStop(0.7, 'rgba(255,238,205,0.35)');
    g.addColorStop(1, 'rgba(255,230,180,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 32, 32);
  };
  paint();
  const tex = new THREE.CanvasTexture(cv);
  tex.generateMipmaps = false;
  tex.minFilter = THREE.LinearFilter; tex.magFilter = THREE.LinearFilter;
  registerCanvasRedraw(() => { paint(); tex.needsUpdate = true; });
  return tex;
}

export class Effects {
  constructor(scene) {
    this.scene = scene;
    this.max = 220;
    this.particles = [];
    const geo = new THREE.BufferGeometry();
    this.posArr = new Float32Array(this.max * 3);
    this.colArr = new Float32Array(this.max * 3);
    this.sizeArr = new Float32Array(this.max);
    this.alphaArr = new Float32Array(this.max);
    geo.setAttribute('position', new THREE.BufferAttribute(this.posArr, 3));
    geo.setAttribute('pcolor', new THREE.BufferAttribute(this.colArr, 3));
    geo.setAttribute('psize', new THREE.BufferAttribute(this.sizeArr, 1));
    geo.setAttribute('palpha', new THREE.BufferAttribute(this.alphaArr, 1));
    this.geo = geo;
    const mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: { map: { value: starTexture() } },
      vertexShader: `
        attribute vec3 pcolor; attribute float psize; attribute float palpha;
        varying vec3 vColor; varying float vAlpha;
        void main() {
          vColor = pcolor; vAlpha = palpha;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = psize * (260.0 / max(0.1, -mv.z));
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: `
        uniform sampler2D map; varying vec3 vColor; varying float vAlpha;
        void main() {
          vec4 t = texture2D(map, gl_PointCoord);
          gl_FragColor = vec4(vColor * t.rgb, t.a * vAlpha);
          if (gl_FragColor.a < 0.01) discard;
        }`,
    });
    this.points = new THREE.Points(geo, mat);
    this.points.frustumCulled = false;
    scene.add(this.points);

    /* ---- v6 dust puffs (opaque square dots, normal blending) ---- */
    this.dmax = 90;
    this.dustP = [];
    const dgeo = new THREE.BufferGeometry();
    this.dPos = new Float32Array(this.dmax * 3);
    this.dCol = new Float32Array(this.dmax * 3);
    this.dSize = new Float32Array(this.dmax);
    this.dAlpha = new Float32Array(this.dmax);
    dgeo.setAttribute('position', new THREE.BufferAttribute(this.dPos, 3));
    dgeo.setAttribute('pcolor', new THREE.BufferAttribute(this.dCol, 3));
    dgeo.setAttribute('psize', new THREE.BufferAttribute(this.dSize, 1));
    dgeo.setAttribute('palpha', new THREE.BufferAttribute(this.dAlpha, 1));
    this.dgeo = dgeo;
    const dmat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      depthTest: false, // tiny puffs must read even when kicked up right behind the pet / trough
      blending: THREE.NormalBlending,
      uniforms: { map: { value: dustColorTexture() } },
      vertexShader: `
        attribute vec3 pcolor; attribute float psize; attribute float palpha;
        varying vec3 vColor; varying float vAlpha;
        void main() {
          vColor = pcolor; vAlpha = palpha;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = psize * (150.0 / max(0.1, -mv.z));
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: `
        uniform sampler2D map; varying vec3 vColor; varying float vAlpha;
        void main() {
          vec4 t = texture2D(map, gl_PointCoord);
          if (t.a < 0.02) discard;
          // palette hex → linear in THREE.Color → back to display sRGB for the colour pass
          gl_FragColor = vec4(pow(vColor, vec3(0.4545)), t.a * vAlpha);
        }`,
    });
    this.dustPoints = new THREE.Points(dgeo, dmat);
    this.dustPoints.frustumCulled = false;
    scene.add(this.dustPoints);

    /* ---- v7.1 light motes (soft round additive light particles) ---- */
    this.mmax = 90;
    this.motesP = [];
    const mgeo = new THREE.BufferGeometry();
    this.mPos = new Float32Array(this.mmax * 3);
    this.mCol = new Float32Array(this.mmax * 3);
    this.mSize = new Float32Array(this.mmax);
    this.mAlpha = new Float32Array(this.mmax);
    mgeo.setAttribute('position', new THREE.BufferAttribute(this.mPos, 3));
    mgeo.setAttribute('pcolor', new THREE.BufferAttribute(this.mCol, 3));
    mgeo.setAttribute('psize', new THREE.BufferAttribute(this.mSize, 1));
    mgeo.setAttribute('palpha', new THREE.BufferAttribute(this.mAlpha, 1));
    this.mgeo = mgeo;
    const mmat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      uniforms: { map: { value: moteColorTexture() } },
      vertexShader: `
        attribute vec3 pcolor; attribute float psize; attribute float palpha;
        varying vec3 vColor; varying float vAlpha;
        void main() {
          vColor = pcolor; vAlpha = palpha;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = psize * (150.0 / max(0.1, -mv.z));
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: `
        uniform sampler2D map; varying vec3 vColor; varying float vAlpha;
        void main() {
          vec4 t = texture2D(map, gl_PointCoord);
          gl_FragColor = vec4(vColor * t.rgb * 1.12, t.a * vAlpha);
          if (gl_FragColor.a < 0.01) discard;
        }`,
    });
    this.motePoints = new THREE.Points(mgeo, mmat);
    this.motePoints.frustumCulled = false;
    scene.add(this.motePoints);

    // pulsing rings
    this.rings = [];
    for (let i = 0; i < 5; i++) {
      const mesh = new THREE.Mesh(
        new THREE.RingGeometry(0.86, 1.0, 48),
        new THREE.MeshBasicMaterial({ color: '#ffe3a6', transparent: true, opacity: 0, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending })
      );
      mesh.rotation.x = -Math.PI / 2;
      mesh.visible = false;
      scene.add(mesh);
      this.rings.push({ mesh, t: 1, dur: 1, from: 0.3, to: 2.5 });
    }
  }

  burst(pos, opt = {}) {
    const count = opt.count ?? 14;
    const colors = opt.colors ?? ['#ffe7a8', '#fff3d6', '#ffd27a'];
    const speed = opt.speed ?? 1.4;
    const up = opt.up ?? 1.4;
    const size = opt.size ?? 0.5;
    const life = opt.life ?? 0.9;
    const spread = opt.spread ?? 0.15;
    for (let i = 0; i < count; i++) {
      if (this.particles.length >= this.max) this.particles.shift();
      const a = Math.random() * TAU;
      const el = Math.random() * 1.2;
      const sp = speed * (0.35 + Math.random() * 0.8);
      const col = new THREE.Color(colors[Math.floor(Math.random() * colors.length)]);
      this.particles.push({
        pos: new THREE.Vector3(
          pos.x + (Math.random() - 0.5) * spread,
          pos.y + (Math.random() - 0.5) * spread,
          pos.z + (Math.random() - 0.5) * spread
        ),
        vel: new THREE.Vector3(Math.cos(a) * Math.cos(el) * sp, up * (0.5 + Math.random() * 0.9), Math.sin(a) * Math.cos(el) * sp),
        life: 0, maxLife: life * (0.6 + Math.random() * 0.7),
        size: size * (0.5 + Math.random() * 0.8),
        col, grav: opt.gravity ?? 1.6, drag: opt.drag ?? 1.1,
      });
    }
  }

  /* v6 little dust puffs kicked up under the feet on every hop landing / skid */
  dust(pos, opt = {}) {
    const count = opt.count ?? 4;
    const colors = opt.colors ?? ['#C9A47C', '#D6B38D', '#B98F66'];
    const dirX = opt.dirX ?? 0, dirZ = opt.dirZ ?? 0;
    const spread = opt.spread ?? 0.10;
    const size = opt.size ?? 0.36;
    for (let i = 0; i < count; i++) {
      if (this.dustP.length >= this.dmax) this.dustP.shift();
      const a = Math.random() * TAU;
      const sp = (opt.speed ?? 0.35) * (0.4 + Math.random() * 0.8);
      const col = new THREE.Color(colors[Math.floor(Math.random() * colors.length)]);
      this.dustP.push({
        pos: new THREE.Vector3(
          pos.x + (Math.random() - 0.5) * spread - dirX * (0.05 + Math.random() * 0.08),
          pos.y + 0.02 + Math.random() * 0.03,
          pos.z + (Math.random() - 0.5) * spread - dirZ * (0.05 + Math.random() * 0.08)
        ),
        vel: new THREE.Vector3(Math.cos(a) * sp - dirX * sp * 0.8, 0.35 + Math.random() * 0.5, Math.sin(a) * sp - dirZ * sp * 0.8),
        life: 0, maxLife: 0.40 + Math.random() * 0.26,
        size: size * (0.7 + Math.random() * 0.7),
        col, grav: 2.2, drag: 3.2,
      });
    }
  }

  /* v7.1 light motes: tiny warm glowing specks that drift up & fade (evolution absorb, battle impact, pick) */
  motes(pos, opt = {}) {
    const count = opt.count ?? 8;
    const colors = opt.colors ?? ['#FFF7E0', '#FFE8B8', '#FFFFFF'];
    const speed = opt.speed ?? 0.9;
    const up = opt.up ?? 1.2;
    const size = opt.size ?? 0.28;
    const life = opt.life ?? 0.8;
    const spread = opt.spread ?? 0.14;
    for (let i = 0; i < count; i++) {
      if (this.motesP.length >= this.mmax) this.motesP.shift();
      const a = Math.random() * TAU;
      const el = Math.random() * 1.1;
      const sp = speed * (0.35 + Math.random() * 0.85);
      const col = new THREE.Color(colors[Math.floor(Math.random() * colors.length)]);
      this.motesP.push({
        pos: new THREE.Vector3(
          pos.x + (Math.random() - 0.5) * spread,
          pos.y + (Math.random() - 0.5) * spread,
          pos.z + (Math.random() - 0.5) * spread
        ),
        vel: new THREE.Vector3(Math.cos(a) * Math.cos(el) * sp, up * (0.45 + Math.random() * 0.85), Math.sin(a) * Math.cos(el) * sp),
        life: 0, maxLife: life * (0.6 + Math.random() * 0.7),
        size: size * (0.55 + Math.random() * 0.9),
        col, grav: opt.gravity ?? 0.5, drag: opt.drag ?? 1.7,
      });
    }
  }

  ring(pos, opt = {}) {
    const r = this.rings.find((x) => x.t >= x.dur) || this.rings[0];
    r.mesh.position.copy(pos);
    r.mesh.material.color.set(opt.color ?? '#ffe3a6');
    r.t = 0; r.dur = opt.dur ?? 0.8; r.from = opt.from ?? 0.3; r.to = opt.to ?? 2.6;
    r.opacity = opt.opacity ?? 0.9;
    r.mesh.visible = true;
    r.follow = opt.follow ?? null;
  }

  update(dt) {
    // particles
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.life += dt;
      if (p.life >= p.maxLife) { this.particles.splice(i, 1); continue; }
      p.vel.y -= p.grav * dt;
      p.vel.multiplyScalar(Math.exp(-p.drag * dt));
      p.pos.addScaledVector(p.vel, dt);
    }
    for (let i = 0; i < this.max; i++) {
      if (i < this.particles.length) {
        const p = this.particles[i];
        const k = p.life / p.maxLife;
        this.posArr[i * 3] = p.pos.x; this.posArr[i * 3 + 1] = p.pos.y; this.posArr[i * 3 + 2] = p.pos.z;
        this.colArr[i * 3] = p.col.r; this.colArr[i * 3 + 1] = p.col.g; this.colArr[i * 3 + 2] = p.col.b;
        const fade = Math.sin(Math.min(1, k * 1.15) * Math.PI);
        this.sizeArr[i] = p.size * (0.6 + 0.6 * Math.sin(k * Math.PI));
        this.alphaArr[i] = fade;
      } else {
        this.sizeArr[i] = 0; this.alphaArr[i] = 0;
      }
    }
    this.geo.attributes.position.needsUpdate = true;
    this.geo.attributes.pcolor.needsUpdate = true;
    this.geo.attributes.psize.needsUpdate = true;
    this.geo.attributes.palpha.needsUpdate = true;

    // dust puffs
    for (let i = this.dustP.length - 1; i >= 0; i--) {
      const p = this.dustP[i];
      p.life += dt;
      if (p.life >= p.maxLife) { this.dustP.splice(i, 1); continue; }
      p.vel.y -= p.grav * dt;
      p.vel.multiplyScalar(Math.exp(-p.drag * dt));
      p.pos.addScaledVector(p.vel, dt);
    }
    for (let i = 0; i < this.dmax; i++) {
      if (i < this.dustP.length) {
        const p = this.dustP[i];
        const k = p.life / p.maxLife;
        this.dPos[i * 3] = p.pos.x; this.dPos[i * 3 + 1] = p.pos.y; this.dPos[i * 3 + 2] = p.pos.z;
        this.dCol[i * 3] = p.col.r; this.dCol[i * 3 + 1] = p.col.g; this.dCol[i * 3 + 2] = p.col.b;
        this.dSize[i] = p.size * (0.7 + 0.5 * k);
        this.dAlpha[i] = Math.min(1, (1 - k) * 1.6);
      } else {
        this.dSize[i] = 0; this.dAlpha[i] = 0;
      }
    }
    this.dgeo.attributes.position.needsUpdate = true;
    this.dgeo.attributes.pcolor.needsUpdate = true;
    this.dgeo.attributes.psize.needsUpdate = true;
    this.dgeo.attributes.palpha.needsUpdate = true;

    // light motes
    for (let i = this.motesP.length - 1; i >= 0; i--) {
      const p = this.motesP[i];
      p.life += dt;
      if (p.life >= p.maxLife) { this.motesP.splice(i, 1); continue; }
      p.vel.y -= p.grav * dt;
      p.vel.multiplyScalar(Math.exp(-p.drag * dt));
      p.pos.addScaledVector(p.vel, dt);
    }
    for (let i = 0; i < this.mmax; i++) {
      if (i < this.motesP.length) {
        const p = this.motesP[i];
        const k = p.life / p.maxLife;
        this.mPos[i * 3] = p.pos.x; this.mPos[i * 3 + 1] = p.pos.y; this.mPos[i * 3 + 2] = p.pos.z;
        this.mCol[i * 3] = p.col.r; this.mCol[i * 3 + 1] = p.col.g; this.mCol[i * 3 + 2] = p.col.b;
        this.mSize[i] = p.size * (0.7 + 0.5 * Math.sin(k * Math.PI));
        this.mAlpha[i] = Math.sin(Math.min(1, k * 1.05) * Math.PI);
      } else {
        this.mSize[i] = 0; this.mAlpha[i] = 0;
      }
    }
    this.mgeo.attributes.position.needsUpdate = true;
    this.mgeo.attributes.pcolor.needsUpdate = true;
    this.mgeo.attributes.psize.needsUpdate = true;
    this.mgeo.attributes.palpha.needsUpdate = true;

    for (const r of this.rings) {
      if (r.t >= r.dur) { r.mesh.visible = false; continue; }
      r.t += dt;
      const k = Math.min(1, r.t / r.dur);
      const s = r.from + (r.to - r.from) * (1 - Math.pow(1 - k, 2.2));
      r.mesh.scale.set(s, s, s);
      r.mesh.material.opacity = (1 - k) * (r.opacity ?? 0.9);
      if (r.follow) r.mesh.position.copy(r.follow());
    }
  }
}
