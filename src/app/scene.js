/**
 * TreeSong Live 3D PBR Studio Viewport
 * - ACESFilmicToneMapping + PCFSoftShadowMap + sRGB
 * - Procedural Sky-to-Ground PMREM IBL for authentic outdoor bounce & canopy shading
 * - Sun azimuth/elevation controls, earth ground disc, smooth camera inspection presets
 */
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

export class StudioScene {
  constructor(canvas) {
    this.canvas = canvas;
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.06;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    this.scene = new THREE.Scene();
    this.scene.fog = new THREE.FogExp2(0x9fbcd8, 0.0042);

    this.camera = new THREE.PerspectiveCamera(42, 1, 0.05, 400);
    this.camera.position.set(14, 9, 18);

    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.07;
    this.controls.maxPolarAngle = Math.PI * 0.495;
    this.controls.minDistance = 0.45;
    this.controls.maxDistance = 80;
    this.controls.target.set(0, 6.5, 0);

    this._buildSkyAndEnvironment();
    this._buildLights();
    this._buildGround();

    this.sunElevation = 36;
    this.sunAzimuth = 38;
    this.updateSun();

    this._camAnim = null;
    this._onResize = () => this.resize();
    window.addEventListener('resize', this._onResize);
    this.resize();
  }

  _buildSkyAndEnvironment() {
    const skyGeo = new THREE.SphereGeometry(220, 32, 20);
    const skyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      uniforms: {
        uTop: { value: new THREE.Color(0x4c84c8) },
        uHorizon: { value: new THREE.Color(0xc9dff0) },
        uGround: { value: new THREE.Color(0x4c543e) },
        uSunDir: { value: new THREE.Vector3(0.6, 0.55, 0.55).normalize() },
      },
      vertexShader: `
        varying vec3 vDir;
        void main() {
          vDir = normalize(position);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform vec3 uTop;
        uniform vec3 uHorizon;
        uniform vec3 uGround;
        uniform vec3 uSunDir;
        varying vec3 vDir;
        void main() {
          vec3 d = normalize(vDir);
          float h = d.y;
          vec3 col = h >= 0.0
            ? mix(uHorizon, uTop, pow(clamp(h, 0.0, 1.0), 0.52))
            : mix(uHorizon, uGround, pow(clamp(-h * 3.0, 0.0, 1.0), 0.7));
          float sunDot = max(dot(d, normalize(uSunDir)), 0.0);
          col += vec3(1.0, 0.94, 0.82) * (pow(sunDot, 22.0) * 0.25 + pow(sunDot, 360.0) * 1.4);
          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });
    this.skyMat = skyMat;
    this.skyMesh = new THREE.Mesh(skyGeo, skyMat);
    this.scene.add(this.skyMesh);

    // Bake procedural sky dome into PMREM IBL for physically-based outdoor reflections & bounce.
    this.pmrem = new THREE.PMREMGenerator(this.renderer);
    this._bakeEnv();
  }

  _bakeEnv() {
    const envScene = new THREE.Scene();
    const envSphere = new THREE.Mesh(
      new THREE.SphereGeometry(20, 24, 16),
      this.skyMat,
    );
    envScene.add(envSphere);
    const rt = this.pmrem.fromScene(envScene, 0.04);
    if (this.scene.environment) this.scene.environment.dispose();
    this.scene.environment = rt.texture;
    envSphere.geometry.dispose();
  }

  _buildLights() {
    this.hemi = new THREE.HemisphereLight(0xc2deff, 0x4b5539, 0.65);
    this.scene.add(this.hemi);

    this.sun = new THREE.DirectionalLight(0xfff4e0, 2.75);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    this.sun.shadow.camera.near = 2;
    this.sun.shadow.camera.far = 90;
    const d = 16;
    this.sun.shadow.camera.left = -d;
    this.sun.shadow.camera.right = d;
    this.sun.shadow.camera.top = d + 6;
    this.sun.shadow.camera.bottom = -6;
    this.sun.shadow.bias = -0.00045;
    this.sun.shadow.normalBias = 0.025;
    this.scene.add(this.sun);

    // Subtle cool sky rim fill from opposite side so shadowed trunk wounds stay readable.
    this.rim = new THREE.DirectionalLight(0x9bc4f2, 0.45);
    this.rim.position.set(-16, 10, -14);
    this.scene.add(this.rim);
  }

  _buildGround() {
    const geo = new THREE.CircleGeometry(65, 64);
    geo.rotateX(-Math.PI / 2);

    // Procedural organic meadow/soil radial texture on a canvas.
    const cv = document.createElement('canvas');
    cv.width = 512;
    cv.height = 512;
    const ctx = cv.getContext('2d');
    const grad = ctx.createRadialGradient(256, 256, 8, 256, 256, 256);
    grad.addColorStop(0, '#3e4231');
    grad.addColorStop(0.14, '#475435');
    grad.addColorStop(0.55, '#4b5b39');
    grad.addColorStop(1, '#586848');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 512, 512);
    // Subtle grain speckles
    for (let i = 0; i < 6500; i++) {
      const x = Math.random() * 512;
      const y = Math.random() * 512;
      ctx.fillStyle = Math.random() > 0.5 ? 'rgba(255,255,220,0.035)' : 'rgba(20,25,15,0.045)';
      ctx.fillRect(x, y, 2, 2);
    }
    const tex = new THREE.CanvasTexture(cv);
    tex.colorSpace = THREE.SRGBColorSpace;

    const mat = new THREE.MeshStandardMaterial({
      map: tex,
      roughness: 0.96,
      metalness: 0.0,
    });
    this.ground = new THREE.Mesh(geo, mat);
    this.ground.receiveShadow = true;
    this.scene.add(this.ground);
  }

  updateSun(elevationDeg = this.sunElevation, azimuthDeg = this.sunAzimuth) {
    this.sunElevation = elevationDeg;
    this.sunAzimuth = azimuthDeg;
    const el = THREE.MathUtils.degToRad(elevationDeg);
    const az = THREE.MathUtils.degToRad(azimuthDeg);
    const dir = new THREE.Vector3(
      Math.cos(el) * Math.sin(az),
      Math.sin(el),
      Math.cos(el) * Math.cos(az),
    ).normalize();
    this.sun.position.copy(dir).multiplyScalar(32);
    this.rim.position.set(-dir.x * 20, Math.max(6, dir.y * 14), -dir.z * 20);
    this.skyMat.uniforms.uSunDir.value.copy(dir);
  }

  resize() {
    const parent = this.canvas.parentElement;
    if (!parent) return;
    const w = Math.max(1, parent.clientWidth);
    const h = Math.max(1, parent.clientHeight);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h, false);
  }

  /**
   * Smoothly animate camera to an inspection angle for the current TreeSongTree.
   */
  focusPreset(preset, tree) {
    if (!tree) return;
    const box = new THREE.Box3().setFromObject(tree);
    if (box.isEmpty()) return;
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    const h = Math.max(4, size.y);
    const r = Math.max(size.x, size.z) * 0.5;
    const crownBase = h * (tree.params.trunkRatio ?? 0.30);

    let target = new THREE.Vector3(0, h * 0.48, 0);
    let pos = new THREE.Vector3(h * 0.95, h * 0.48, h * 1.15);

    if (preset === 'full') {
      const dist = Math.max(h * 1.28, r * 2.55);
      target.set(center.x, h * 0.48, center.z);
      pos.set(center.x + dist * 0.55, h * 0.45, center.z + dist * 0.88);
    } else if (preset === 'trunk') {
      target.set(0, Math.max(1.1, crownBase * 0.42), 0);
      pos.set(2.1, Math.max(1.25, crownBase * 0.46), 3.1);
    } else if (preset === 'base') {
      // The trunk base and root flare, from a little above the ground.
      const rb = tree.skeleton?.trunkBaseRadius ?? 0.4;
      target.set(0, rb * 1.2, 0);
      pos.set(rb * 4, rb * 1.5, rb * 6);
    } else if (preset === 'seams') {
      target.set(0, crownBase * 1.08, 0);
      pos.set(2.8, crownBase * 0.95, 3.6);
    } else if (preset === 'near') {
      // Standing a few metres from the crown's edge at eye height, looking at its lower half.
      target.set(center.x, h * 0.22, center.z);
      pos.set(center.x + r * 1.3, 1.7, center.z + r * 2.4);
    } else if (preset === 'under') {
      // Looking up into the crown from beside the trunk, where leaf undersides dominate.
      target.set(center.x, h * 0.72, center.z);
      pos.set(center.x + r * 0.55, Math.max(1.6, crownBase * 0.8), center.z + r * 0.75);
    } else if (preset === 'macro') {
      // Find a sunlit outer leaf site for a crisp macro inspection!
      const sites = tree.skeleton?.leafSites;
      if (sites && sites.length) {
        let best = sites[0];
        let bestScore = -1e9;
        for (let i = 0; i < sites.length; i += Math.max(1, Math.floor(sites.length / 180))) {
          const s = sites[i];
          const p = s.origin;
          const sc = p.z * 1.2 + p.x * 0.5 - Math.abs(p.y - h * 0.62) * 0.5;
          if (sc > bestScore) {
            bestScore = sc;
            best = s;
          }
        }
        const bp = best.origin;
        target.copy(bp);
        const out = new THREE.Vector3(bp.x, 0.15, bp.z).normalize();
        pos.copy(bp).addScaledVector(out, 1.15).add(new THREE.Vector3(0.25, 0.18, 0.25));
      }
    }

    this._camAnim = {
      startPos: this.camera.position.clone(),
      endPos: pos,
      startTarget: this.controls.target.clone(),
      endTarget: target,
      t: 0,
      duration: 0.45,
    };
  }

  render(dt) {
    if (this._camAnim) {
      this._camAnim.t = Math.min(1, this._camAnim.t + dt / this._camAnim.duration);
      const ease = 1 - Math.pow(1 - this._camAnim.t, 3);
      this.camera.position.lerpVectors(this._camAnim.startPos, this._camAnim.endPos, ease);
      this.controls.target.lerpVectors(this._camAnim.startTarget, this._camAnim.endTarget, ease);
      if (this._camAnim.t >= 1) this._camAnim = null;
    }
    this.controls.update();
    this.renderer.render(this.scene, this.camera);
  }
}
