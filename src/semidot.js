import * as THREE from 'three';

/* ================================================================== v6 native semi-dot renderer
   Every frame is drawn three times at a LOW virtual resolution (default 2 css px per virtual dot)
   and composited up with NearestFilter so the whole toy is made of crisp square dots from the start:

     pass 1  colorRT   — the scene as shaded by MeshToonMaterial (3-band ramp) + shadows, sRGB
     pass 2  normalRT  — view-space normals (layer 0 solid meshes only), alpha 1 = solid surface
     pass 3  depthRT   — RGBADepthPacking depth of the same meshes
     composite quad    — per virtual pixel: if any 8-neighbour is background → silhouette edge;
                         if a neighbour jumps in view depth or its normal bends > ~72° → crease edge;
                         edge pixels become the 1-dot dark brown outline (#4A3B32),
                         everything else keeps the color pass texel.
                         Output is sRGB-encoded and drawn to the canvas full screen with NearestFilter.

   Why not an inverted-hull outline? v5's BackSide scaled shell covered concave meshes (the U cradle)
   and turned them into a black blob. Depth/normal edge detection works on ANY geometry — concave
   cradle, bottles, pots — and never paints over the surface itself, so nothing can smear black.

   Objects that must NOT get an outline (face decal, glow overlays, shadows, particles, sprites,
   decals) live on COLOR_ONLY_LAYER (layer 1): the color pass includes layer 1, the normal/depth
   passes only render layer 0. */

export const BG_COLOR = '#F3EFE6';
export const OUTLINE_COLOR = '#4A3B32';
export const COLOR_ONLY_LAYER = 1;

const NORMAL_VERT = /* glsl */`
  varying vec3 vN;
  void main() {
    vN = normalize(normalMatrix * normal);
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mv;
  }`;
const NORMAL_FRAG = /* glsl */`
  varying vec3 vN;
  void main() {
    gl_FragColor = vec4(normalize(vN) * 0.5 + 0.5, 1.0);
  }`;

const COMPOSITE_VERT = /* glsl */`
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }`;
const COMPOSITE_FRAG = /* glsl */`
  #include <packing>
  uniform sampler2D tColor;
  uniform sampler2D tNormal;
  uniform sampler2D tDepth;
  uniform vec2 uTexel;
  uniform vec3 uOutline;
  uniform float uNear;
  uniform float uFar;
  uniform float uDepthRel;
  uniform float uNormalCos;
  varying vec2 vUv;

  float windowToViewZ(float d) {
    float ndc = d * 2.0 - 1.0;
    return (2.0 * uNear * uFar) / (uFar + uNear - ndc * (uFar - uNear));
  }

  void main() {
    vec3 col = texture2D(tColor, vUv).rgb;           // already linear (sRGB texture decoded on sample)
    vec4 nC = texture2D(tNormal, vUv);
    if (nC.a < 0.5) {                                // background dot → keep the beige field
      gl_FragColor = vec4(col, 1.0);
      #include <colorspace_fragment>
      return;
    }
    vec3 n0 = normalize(nC.rgb * 2.0 - 1.0);
    float dC = unpackRGBAToDepth(texture2D(tDepth, vUv));
    float zC = windowToViewZ(dC);
    bool edge = false;
    for (int j = -1; j <= 1 && !edge; j++) {
      for (int i = -1; i <= 1; i++) {
        if (i == 0 && j == 0) continue;
        vec2 uv = vUv + vec2(float(i), float(j)) * uTexel;
        if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) continue;
        vec4 nN = texture2D(tNormal, uv);
        if (nN.a < 0.5) { edge = true; break; }       // silhouette against the room
        vec3 n1 = normalize(nN.rgb * 2.0 - 1.0);
        if (dot(n0, n1) < uNormalCos) { edge = true; break; }   // hard crease
        float zN = windowToViewZ(unpackRGBAToDepth(texture2D(tDepth, uv)));
        float rel = abs(zC - zN) / max(0.05, min(zC, zN));
        // occlusion jump only counts when the surface actually turns (a smooth surface seen at a grazing
        // angle changes depth quickly too — that must NOT become outline, or curves go black)
        if (rel > uDepthRel && dot(n0, n1) < 0.975) { edge = true; break; }
      }
    }
    vec3 outCol = edge ? uOutline : col;
    gl_FragColor = vec4(outCol, 1.0);
    #include <colorspace_fragment>
  }`;

export class SemidotFX {
  constructor({ renderer, scene, camera, pixelCss = 2 }) {
    this.renderer = renderer;
    this.scene = scene;
    this.camera = camera;
    this.pixelCss = pixelCss;
    this.cssW = 2; this.cssH = 2;
    this.lowW = 2; this.lowH = 2;
    this.outlineColor = new THREE.Color(OUTLINE_COLOR);
    this.frames = 0;

    camera.layers.enable(COLOR_ONLY_LAYER);

    this.colorRT = new THREE.WebGLRenderTarget(2, 2, {
      minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter,
      depthBuffer: true, generateMipmaps: false,
    });
    this.colorRT.texture.colorSpace = THREE.SRGBColorSpace;
    this.colorRT.texture.generateMipmaps = false;

    this.normalRT = new THREE.WebGLRenderTarget(2, 2, {
      minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter,
      depthBuffer: true, generateMipmaps: false,
    });
    this.normalRT.texture.colorSpace = THREE.NoColorSpace;

    this.depthRT = new THREE.WebGLRenderTarget(2, 2, {
      minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter,
      depthBuffer: true, generateMipmaps: false,
    });
    this.depthRT.texture.colorSpace = THREE.NoColorSpace;

    this.normalMat = new THREE.ShaderMaterial({
      vertexShader: NORMAL_VERT, fragmentShader: NORMAL_FRAG, side: THREE.FrontSide,
    });
    this.depthMat = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });

    this.quadScene = new THREE.Scene();
    this.quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this.quadMat = new THREE.ShaderMaterial({
      uniforms: {
        tColor: { value: this.colorRT.texture },
        tNormal: { value: this.normalRT.texture },
        tDepth: { value: this.depthRT.texture },
        uTexel: { value: new THREE.Vector2(1 / 2, 1 / 2) },
        uOutline: { value: this.outlineColor },
        uNear: { value: 0.3 },
        uFar: { value: 40 },
        uDepthRel: { value: 0.045 },
        uNormalCos: { value: 0.28 },
      },
      vertexShader: COMPOSITE_VERT,
      fragmentShader: COMPOSITE_FRAG,
      depthTest: false,
      depthWrite: false,
    });
    const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.quadMat);
    quad.frustumCulled = false;
    this.quadScene.add(quad);

    this._applySize();
  }

  /** put a whole subtree on the color-only layer (no outline in the normal/depth passes) */
  markColorOnly(root) {
    if (!root) return root;
    root.layers.set(COLOR_ONLY_LAYER);
    root.traverse((o) => o.layers.set(COLOR_ONLY_LAYER));
    return root;
  }

  setViewport(w, h, dpr = 1) {
    this.cssW = Math.max(2, w);
    this.cssH = Math.max(2, h);
    this.dpr = dpr;
    this._applySize();
  }

  setPixelSize(px) {
    this.pixelCss = Math.max(1, px);
    this._applySize();
  }

  _applySize() {
    const w = Math.max(2, Math.round(this.cssW / this.pixelCss));
    const h = Math.max(2, Math.round(this.cssH / this.pixelCss));
    if (w === this.lowW && h === this.lowH && this.colorRT.width === w) return;
    this.lowW = w; this.lowH = h;
    for (const rt of [this.colorRT, this.normalRT, this.depthRT]) rt.setSize(w, h);
    this.quadMat.uniforms.uTexel.value.set(1 / w, 1 / h);
  }

  getInfo() {
    return {
      mode: 'semidot', pixelCss: this.pixelCss, lowRes: [this.lowW, this.lowH],
      css: [this.cssW, this.cssH], frames: this.frames, outline: OUTLINE_COLOR,
    };
  }

  render() {
    const r = this.renderer, scene = this.scene, camera = this.camera;
    if (!r) return;
    const prevAuto = r.shadowMap.autoUpdate;
    // ---- pass 1: color (with this frame's shadow map)
    r.shadowMap.autoUpdate = false;
    r.shadowMap.needsUpdate = true;
    r.setRenderTarget(this.colorRT);
    r.render(scene, camera);
    r.shadowMap.needsUpdate = false;

    // ---- pass 2 + 3: normals & depth (solid layer 0 only, no scene background / fog)
    const bg = scene.background;
    const fog = scene.fog;
    scene.background = null;
    scene.fog = null;
    camera.layers.set(0);
    const prevClear = r.getClearColor(new THREE.Color());
    const prevAlpha = r.getClearAlpha();

    r.setClearColor(0x000000, 0);
    scene.overrideMaterial = this.normalMat;
    r.setRenderTarget(this.normalRT);
    r.render(scene, camera);

    scene.overrideMaterial = this.depthMat;
    r.setRenderTarget(this.depthRT);
    r.render(scene, camera);

    scene.overrideMaterial = null;
    r.setClearColor(prevClear, prevAlpha);
    scene.background = bg;
    scene.fog = fog;
    camera.layers.enable(COLOR_ONLY_LAYER);

    // ---- composite to the screen
    this.quadMat.uniforms.uNear.value = camera.near;
    this.quadMat.uniforms.uFar.value = camera.far;
    r.setRenderTarget(null);
    r.render(this.quadScene, this.quadCam);
    r.shadowMap.autoUpdate = prevAuto;
    this.frames++;
  }
}
