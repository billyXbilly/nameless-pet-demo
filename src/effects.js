import * as THREE from 'three';
import { TAU, makeCanvasTexture } from './utils.js';

function starTexture() {
  return makeCanvasTexture(64, 64, (ctx, w, h) => {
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
