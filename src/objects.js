import * as THREE from 'three';
import { mulberry32, clamp, lightenHex, darkenHex } from './utils.js';

function mat(color, opts = {}) {
  return new THREE.MeshStandardMaterial({
    color,
    roughness: opts.roughness ?? 0.92,
    metalness: 0,
    flatShading: opts.flat ?? true,
    emissive: opts.emissive ?? '#000000',
    emissiveIntensity: opts.emissiveIntensity ?? 0,
  });
}

function shadow(group) {
  group.traverse((o) => {
    if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; }
  });
  return group;
}

/* ---------------- tray object builders (centered on their own origin) ---------------- */

function buildBranch(rng) {
  const g = new THREE.Group();
  const bark = mat('#7c5433');
  const barkDark = mat('#5f3f26');
  const leaf = mat('#8fae6b');
  const main = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.085, 0.95, 6), bark);
  main.rotation.z = Math.PI / 2;
  main.rotation.y = 0.08;
  g.add(main);
  const seg2 = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.058, 0.42, 6), barkDark);
  seg2.position.set(0.44, 0.06, 0.02);
  seg2.rotation.z = Math.PI / 2 - 0.32;
  g.add(seg2);
  const twig1 = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.034, 0.3, 5), bark);
  twig1.position.set(-0.18, 0.11, 0.04);
  twig1.rotation.z = 0.7;
  g.add(twig1);
  const twig2 = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.03, 0.24, 5), barkDark);
  twig2.position.set(0.16, -0.1, -0.03);
  twig2.rotation.z = -0.9;
  g.add(twig2);
  const lf = new THREE.Mesh(new THREE.ConeGeometry(0.07, 0.2, 5), leaf);
  lf.position.set(-0.24, 0.27, 0.04);
  lf.rotation.z = -0.4;
  g.add(lf);
  // knots
  const knot = new THREE.Mesh(new THREE.SphereGeometry(0.05, 6, 5), barkDark);
  knot.position.set(0.1, 0.04, 0.04);
  g.add(knot);
  g.rotation.z = (rng() - 0.5) * 0.2;
  return shadow(g);
}

function buildStone(rng) {
  const g = new THREE.Group();
  const rock = mat('#97938c', { flat: true });
  const main = new THREE.Mesh(new THREE.DodecahedronGeometry(0.3, 0), rock);
  main.scale.set(1.12, 0.82, 0.95);
  main.rotation.set(rng() * 3, rng() * 3, rng() * 3);
  g.add(main);
  const speck = new THREE.Mesh(new THREE.DodecahedronGeometry(0.07, 0), mat('#b7b3aa'));
  speck.position.set(0.16, 0.12, 0.14);
  speck.rotation.set(rng(), rng(), 0);
  g.add(speck);
  const flat = new THREE.Mesh(new THREE.DodecahedronGeometry(0.06, 0), mat('#7f7b74'));
  flat.position.set(-0.16, -0.1, 0.12);
  g.add(flat);
  return shadow(g);
}

function buildMug(rng) {
  const g = new THREE.Group();
  const body = mat('#f1e7d3');
  const cylinder = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.215, 0.42, 12, 1, true), body);
  const inner = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.24, 0.04, 12), mat('#4a2f22'));
  inner.position.y = 0.2;
  const bottom = new THREE.Mesh(new THREE.CylinderGeometry(0.215, 0.215, 0.03, 12), body);
  bottom.position.y = -0.2;
  // double-sided so the open top shows inside
  cylinder.material = mat('#f1e7d3');
  cylinder.material.side = THREE.DoubleSide;
  const inside = new THREE.Mesh(new THREE.CylinderGeometry(0.215, 0.2, 0.36, 12, 1, true), mat('#e3d5bb'));
  inside.material.side = THREE.BackSide;
  inside.position.y = -0.01;
  const band = new THREE.Mesh(new THREE.TorusGeometry(0.235, 0.028, 6, 14), mat('#cf6f4d'));
  band.rotation.x = Math.PI / 2;
  band.position.y = 0.02;
  const handle = new THREE.Mesh(new THREE.TorusGeometry(0.125, 0.036, 6, 12, Math.PI * 1.25), mat('#f1e7d3'));
  handle.position.set(0.25, 0.0, 0);
  handle.rotation.z = -Math.PI * 0.62;
  handle.rotation.y = 0;
  g.add(cylinder, inner, bottom, inside, band, handle);
  g.rotation.y = (rng() - 0.5) * 0.6;
  return shadow(g);
}

function buildBall(rng) {
  const g = new THREE.Group();
  const ball = new THREE.Mesh(new THREE.IcosahedronGeometry(0.26, 2), mat('#e2533c', { flat: false, roughness: 0.5 }));
  g.add(ball);
  const stripe = new THREE.Mesh(new THREE.TorusGeometry(0.262, 0.035, 8, 22), mat('#f6d35f', { flat: false, roughness: 0.55 }));
  stripe.rotation.x = 0.5;
  stripe.rotation.y = 0.3;
  g.add(stripe);
  const stripe2 = new THREE.Mesh(new THREE.TorusGeometry(0.262, 0.03, 8, 22), mat('#fbf3e4', { flat: false, roughness: 0.55 }));
  stripe2.rotation.x = -0.6;
  stripe2.rotation.y = 1.2;
  g.add(stripe2);
  g.rotation.set(rng() * 2, rng() * 2, 0);
  return shadow(g);
}

function buildSponge(rng) {
  const g = new THREE.Group();
  const yellow = mat('#f2cc4a');
  const green = mat('#4e8a5f');
  const top = new THREE.Mesh(new THREE.BoxGeometry(0.48, 0.25, 0.36), yellow);
  top.position.y = 0.045;
  const scr = new THREE.Mesh(new THREE.BoxGeometry(0.48, 0.09, 0.36), green);
  scr.position.y = -0.125;
  g.add(top, scr);
  const poreMat = mat('#d9ad2b');
  for (let i = 0; i < 7; i++) {
    const p = new THREE.Mesh(new THREE.BoxGeometry(0.055, 0.02, 0.055), poreMat);
    p.position.set((rng() - 0.5) * 0.36, 0.17, (rng() - 0.5) * 0.26);
    g.add(p);
  }
  // slightly rounded silhouette: bevel-like side blocks
  g.rotation.y = (rng() - 0.5) * 0.5;
  return shadow(g);
}

function buildRemote(rng) {
  const g = new THREE.Group();
  const body = mat('#3e4452');
  const shell = new THREE.Mesh(new THREE.BoxGeometry(0.54, 0.13, 0.19), body);
  g.add(shell);
  const topPlate = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.02, 0.15), mat('#4c5364'));
  topPlate.position.y = 0.07;
  g.add(topPlate);
  const cols = ['#e2533c', '#f6d35f', '#5bb8a6', '#f3ede0', '#e2533c', '#5bb8a6'];
  let i = 0;
  for (let row = 0; row < 2; row++) {
    for (let c = 0; c < 3; c++) {
      const b = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 0.025, 8), mat(cols[i++]));
      b.position.set(-0.1 + c * 0.1, 0.085, -0.035 + row * 0.07);
      b.castShadow = false;
      g.add(b);
    }
  }
  const ir = new THREE.Mesh(new THREE.SphereGeometry(0.045, 8, 6), mat('#8c2f2a'));
  ir.position.set(0.255, 0, 0);
  g.add(ir);
  g.rotation.y = (rng() - 0.5) * 0.4;
  return shadow(g);
}

export const TRAY_ITEMS = [
  {
    id: 'branch', icon: '🪵', label: '나뭇가지', shape: 'long',
    mass: 0.55, elasticity: 0.22, softness: 0.15, spikiness: 0.38, length: 0.85, roundness: 0.12,
    colliderR: 0.36, rollFactor: 0.2, upright: false,
    colors: ['#7c5433', '#5f3f26', '#8fae6b'], build: buildBranch,
  },
  {
    id: 'stone', icon: '🪨', label: '돌멩이', shape: 'round',
    mass: 2.3, elasticity: 0.05, softness: 0.1, spikiness: 0.25, length: 0.15, roundness: 0.5,
    colliderR: 0.31, rollFactor: 0.5, upright: false,
    colors: ['#97938c', '#b7b3aa', '#7f7b74'], build: buildStone,
  },
  {
    id: 'mug', icon: '☕', label: '머그컵', shape: 'loop',
    mass: 1.15, elasticity: 0.12, softness: 0.2, spikiness: 0.05, length: 0.1, roundness: 0.7,
    colliderR: 0.3, rollFactor: 0.3, upright: true,
    colors: ['#f1e7d3', '#cf6f4d', '#4a2f22'], build: buildMug,
  },
  {
    id: 'ball', icon: '🔴', label: '고무공', shape: 'round',
    mass: 0.45, elasticity: 0.95, softness: 0.33, spikiness: 0, length: 0, roundness: 1,
    colliderR: 0.27, rollFactor: 1, upright: false,
    colors: ['#e2533c', '#f6d35f', '#fbf3e4'], build: buildBall,
  },
  {
    id: 'sponge', icon: '🧽', label: '스펀지', shape: 'soft',
    mass: 0.22, elasticity: 0.55, softness: 1, spikiness: 0, length: 0.1, roundness: 0.35,
    colliderR: 0.3, rollFactor: 0.08, upright: true,
    colors: ['#f2cc4a', '#4e8a5f', '#d9ad2b'], build: buildSponge,
  },
  {
    id: 'remote', icon: '📱', label: '리모컨', shape: 'long',
    mass: 0.35, elasticity: 0.2, softness: 0.1, spikiness: 0.15, length: 0.7, roundness: 0.25,
    colliderR: 0.29, rollFactor: 0.12, upright: true,
    colors: ['#3e4452', '#e2533c', '#f6d35f'], build: buildRemote,
  },
];

export function getTrayItem(id) {
  return TRAY_ITEMS.find((t) => t.id === id);
}

/* ---------------- photo -> low-poly voxel silhouette object ---------------- */

export function buildPhotoObject(analysis, id = 'photo') {
  const { grid, colors } = analysis;
  const cell = grid.cellSize;
  const group = new THREE.Group();
  const geometry = new THREE.BoxGeometry(1, 1, 1);
  const material = new THREE.MeshStandardMaterial({
    color: '#ffffff', roughness: 0.85, metalness: 0, flatShading: true,
  });
  const count = grid.cells.length;
  const mesh = new THREE.InstancedMesh(geometry, material, count);
  const dummy = new THREE.Object3D();
  const col = new THREE.Color();
  grid.cells.forEach((c, i) => {
    dummy.position.set(
      (c.gx - (grid.w - 1) / 2) * cell,
      ((grid.h - 1) / 2 - c.gy) * cell,
      0
    );
    dummy.scale.set(cell * 0.985, cell * 0.985, grid.thickness);
    dummy.rotation.set(0, 0, 0);
    dummy.updateMatrix();
    mesh.setMatrixAt(i, dummy.matrix);
    mesh.setColorAt(i, col.set(c.color));
  });
  mesh.instanceMatrix.needsUpdate = true;
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  group.add(mesh);
  // round edges illusion: a slightly darker back plate
  const plate = new THREE.Mesh(
    new THREE.BoxGeometry(grid.worldW * 0.98, grid.worldH * 0.98, grid.thickness * 0.7),
    mat(darkenHex(colors[0], 0.12))
  );
  plate.position.z = -grid.thickness * 0.12;
  plate.castShadow = true;
  group.add(plate);

  return {
    id,
    icon: '🖼️',
    label: '사진 물건',
    source: 'photo',
    shape: analysis.shape,
    mass: analysis.mass,
    elasticity: analysis.elasticity,
    softness: analysis.softness,
    spikiness: analysis.spikiness,
    length: analysis.length,
    roundness: analysis.roundness,
    colliderR: analysis.colliderR,
    rollFactor: analysis.shape === 'round' ? 0.55 : 0.1,
    upright: analysis.shape !== 'round',
    colors: analysis.colors,
    build: () => shadow(group),
    analysis,
  };
}

/* ---------------- procedural random object for AI opponent genomes ---------------- */
export function makeRandomVirtualObject(rng) {
  const base = TRAY_ITEMS[Math.floor(rng() * TRAY_ITEMS.length)];
  const shiftHue = (rng() - 0.5) * 0.12;
  const c = new THREE.Color(base.colors[0]);
  const hsl = { h: 0, s: 0, l: 0 };
  c.getHSL(hsl);
  c.setHSL((hsl.h + shiftHue + 1) % 1, clamp(hsl.s + (rng() - 0.5) * 0.15, 0, 1), clamp(hsl.l + (rng() - 0.5) * 0.1, 0.25, 0.85));
  const colors = ['#' + c.getHexString(), lightenHex(base.colors[1], (rng() - 0.5) * 0.15), base.colors[2]];
  return {
    ...base,
    id: base.id + '-v' + Math.floor(rng() * 1000),
    colors,
    mass: clamp(base.mass * (0.75 + rng() * 0.6), 0.2, 2.6),
    elasticity: clamp(base.elasticity + (rng() - 0.5) * 0.25, 0.02, 1),
    softness: clamp(base.softness + (rng() - 0.5) * 0.25, 0, 1),
    spikiness: clamp(base.spikiness + (rng() - 0.5) * 0.3, 0, 1),
    length: clamp(base.length + (rng() - 0.5) * 0.25, 0, 1),
  };
}

export function buildObjectMesh(spec, instanceSeed) {
  const rng = mulberry32(instanceSeed >>> 0);
  const g = spec.build(rng);
  return g;
}
