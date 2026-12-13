import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import {
  BeamScreenTrack,
  SPECTRAL_LETTERS,
  SceneHUDFrame,
  TIMELINE,
  clamp01,
  easeInOutCubic,
  easeInOutQuart,
  easeOutCubic,
  smootherstep,
  smoothstep,
} from './constants';
import {
  createInnerCrystalCoreGeometry,
  createWaterToPrismGeometry,
} from './morphGeometry';
import {
  createCloudBackdropMaterial,
  createCloudPuffMaterial,
  createDropletPrismMaterial,
  createLightBeamMaterial,
  createMeniscusPortalMaterial,
  createOpticalFlareMaterial,
} from './shaders';

// Reusable module-scope math helpers (zero GC in render loop)
const _dummy = new THREE.Object3D();
const _vStart = new THREE.Vector3();
const _vMid = new THREE.Vector3();
const _vFar = new THREE.Vector3();
const _vPrismProj = new THREE.Vector3();
const _vDir = new THREE.Vector3();

interface RainParticle {
  x: number;
  y: number;
  z: number;
  speed: number;
  length: number;
}

interface MicroDroplet {
  x: number;
  y: number;
  z: number;
  speed: number;
  scale: number;
  driftPhase: number;
}

interface InteriorCrystalParticle {
  angle: number;
  elevation: number;
  outerRadius: number;
  innerRadius: number;
  orbitSpeed: number;
  spinSpeed: number;
  baseScale: number;
  phase: number;
}

interface CloudPuffEntry {
  mesh: THREE.Mesh;
  material: THREE.ShaderMaterial;
  baseX: number;
  baseY: number;
  baseZ: number;
  driftSpeed: number;
}

interface SpectralBeamEntry {
  mesh: THREE.Mesh;
  material: THREE.ShaderMaterial;
  specIndex: number;
}

function detectSoftwareWebGL(): boolean {
  try {
    const probeCanvas = document.createElement('canvas');
    const gl = probeCanvas.getContext('webgl2') || probeCanvas.getContext('webgl');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param) || '');
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return true;
  }
}

export function isWebGLAvailable(): boolean {
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
    if (!gl) return false;
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return true;
  } catch {
    return false;
  }
}

export interface PrismEngineOptions {
  container: HTMLElement;
  reducedMotion: boolean;
  onFrame: (frame: SceneHUDFrame) => void;
  onContextLost?: () => void;
}

export class PrismSceneEngine {
  private container: HTMLElement;
  private onFrame: (frame: SceneHUDFrame) => void;
  private onContextLost?: () => void;
  private reducedMotion: boolean;
  private isSoftwareGl: boolean;

  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private envRT: THREE.WebGLRenderTarget;

  // Atmospheric environment
  private backdropMaterial: THREE.ShaderMaterial;
  private backdropMesh: THREE.Mesh;
  private cloudPuffs: CloudPuffEntry[] = [];

  private lightningGroup: THREE.Group;
  private lightningLines: THREE.Line[] = [];
  private lightningLight: THREE.PointLight;

  private rainMesh: THREE.InstancedMesh;
  private rainParticles: RainParticle[] = [];
  private rainMat: THREE.MeshBasicMaterial;

  private microDropMesh: THREE.InstancedMesh;
  private microDrops: MicroDroplet[] = [];
  private microDropMat: THREE.MeshPhysicalMaterial;

  // Camera-attached optical water-surface penetration portal
  private meniscusPortalMesh: THREE.Mesh;
  private meniscusPortalMat: THREE.ShaderMaterial;

  // Composite Hero Water Droplet -> Crystal Prism Group (single continuous identity)
  private heroGroup: THREE.Group;
  private dropletPrismMesh: THREE.Mesh;
  private dropletPrismMat: THREE.ShaderMaterial;
  private innerCoreMesh: THREE.Mesh;
  private innerCoreMat: THREE.MeshPhysicalMaterial;
  private whiteGlintMesh: THREE.Mesh;
  private whiteGlintMat: THREE.ShaderMaterial;
  private interiorParticlesMesh: THREE.InstancedMesh;
  private interiorParticlesMat: THREE.MeshPhysicalMaterial;
  private interiorParticles: InteriorCrystalParticle[] = [];
  private internalRayMesh: THREE.Mesh;
  private internalRayMat: THREE.ShaderMaterial;
  private impactFlareMesh: THREE.Mesh;
  private impactFlareMat: THREE.ShaderMaterial;

  // Optical Beams
  private whiteBeamMesh: THREE.Mesh;
  private whiteBeamMat: THREE.ShaderMaterial;
  private spectralBeams: SpectralBeamEntry[] = [];

  // Animation state
  private timelineTime = 0;
  private lastTimestamp = 0;
  private isRunning = false;
  private isDisposed = false;
  private frameId = 0;
  private isMobile = false;
  private viewportW = 1440;
  private viewportH = 900;

  // Cached screen tracks
  private beamTracks: BeamScreenTrack[] = SPECTRAL_LETTERS.map(() => ({
    startX: 0,
    startY: 0,
    midX: 0,
    midY: 0,
    farX: 0,
    farY: 0,
  }));

  private handleResizeBound: () => void;
  private handleContextLostBound: (e: Event) => void;
  private handleContextRestoredBound: () => void;

  constructor(options: PrismEngineOptions) {
    this.container = options.container;
    this.reducedMotion = options.reducedMotion;
    this.onFrame = options.onFrame;
    this.onContextLost = options.onContextLost;
    this.isSoftwareGl = detectSoftwareWebGL();

    this.viewportW = Math.max(1, this.container.clientWidth || window.innerWidth);
    this.viewportH = Math.max(1, this.container.clientHeight || window.innerHeight);
    this.isMobile = this.viewportW < 768;

    // 1. Renderer setup (Three.js r160+ color pipeline + software WebGL guard)
    this.renderer = new THREE.WebGLRenderer({
      antialias: !this.isSoftwareGl,
      powerPreference: 'high-performance',
      alpha: false,
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.14;
    this.renderer.setPixelRatio(
      this.isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, 2),
    );
    this.renderer.setSize(this.viewportW, this.viewportH);
    this.renderer.shadowMap.enabled = false;
    this.renderer.setClearColor(0x040712, 1);

    const canvas = this.renderer.domElement;
    canvas.style.display = 'block';
    canvas.style.width = '100%';
    canvas.style.height = '100%';
    this.container.appendChild(canvas);

    // 2. Scene, Camera (tight near=0.02 for macro droplet entry), Horizon Fog & RoomEnvironment
    this.scene = new THREE.Scene();
    this.scene.fog = new THREE.FogExp2(0x050814, 0.024);

    this.camera = new THREE.PerspectiveCamera(
      this.isMobile ? 54 : 42,
      this.viewportW / this.viewportH,
      0.02,
      140,
    );
    this.scene.add(this.camera);

    const pmremGenerator = new THREE.PMREMGenerator(this.renderer);
    const roomEnv = new RoomEnvironment();
    this.envRT = pmremGenerator.fromScene(roomEnv, 0.04);
    this.scene.environment = this.envRT.texture;
    roomEnv.dispose();
    pmremGenerator.dispose();

    // 3. Balanced 3-Point Studio + Storm Atmospheric Lighting Rig
    const hemiLight = new THREE.HemisphereLight(0x88b4ff, 0x1a103a, 1.2);
    this.scene.add(hemiLight);

    const keyLight = new THREE.DirectionalLight(0xeef6ff, 1.9);
    keyLight.position.set(-4.5, 6.5, 6.0);
    this.scene.add(keyLight);

    const purpleRimLight = new THREE.DirectionalLight(0x9b5cff, 1.4);
    purpleRimLight.position.set(5.5, 3.0, -3.5);
    this.scene.add(purpleRimLight);

    const pinkFillLight = new THREE.PointLight(0xe048a8, 2.2, 24, 1.5);
    pinkFillLight.position.set(4.2, 4.5, -2.0);
    this.scene.add(pinkFillLight);

    this.lightningLight = new THREE.PointLight(0xc8deff, 0, 36, 1.4);
    this.lightningLight.position.set(-0.6, 5.2, -3.0);
    this.scene.add(this.lightningLight);

    // 4. Full-Screen Volumetric Cloud Backdrop
    this.backdropMaterial = createCloudBackdropMaterial();
    this.backdropMaterial.uniforms.uResolution.value.set(this.viewportW, this.viewportH);
    const backdropGeo = new THREE.PlaneGeometry(2, 2);
    this.backdropMesh = new THREE.Mesh(backdropGeo, this.backdropMaterial);
    this.backdropMesh.frustumCulled = false;
    this.backdropMesh.renderOrder = -100;
    this.scene.add(this.backdropMesh);

    // 5. Layered 3D Volumetric Storm Clouds
    this.buildVolumetricClouds();

    // 6. Subtle Branching Lightning Filaments
    this.lightningGroup = new THREE.Group();
    this.buildLightningBolts();
    this.scene.add(this.lightningGroup);

    // 7. Natural Falling Rain + Smaller Water Droplets
    const rainSetup = this.buildRainSystem();
    this.rainMesh = rainSetup.rainMesh;
    this.rainMat = rainSetup.rainMat;
    this.microDropMesh = rainSetup.microDropMesh;
    this.microDropMat = rainSetup.microDropMat;

    // 8. Camera-Attached Optical Meniscus Entry Portal (for continuous droplet penetration)
    this.meniscusPortalMat = createMeniscusPortalMaterial();
    const portalGeo = new THREE.PlaneGeometry(0.45, 0.45);
    this.meniscusPortalMesh = new THREE.Mesh(portalGeo, this.meniscusPortalMat);
    this.meniscusPortalMesh.position.set(0, 0, -0.14);
    this.meniscusPortalMesh.renderOrder = 30;
    this.meniscusPortalMesh.frustumCulled = false;
    this.camera.add(this.meniscusPortalMesh);
    this.updatePortalPlaneSize();

    // 9. Composite Hero Water Droplet -> Crystal Prism Group
    this.heroGroup = new THREE.Group();
    const heroSetup = this.buildHeroDropletPrism();
    this.dropletPrismMesh = heroSetup.dropletPrismMesh;
    this.dropletPrismMat = heroSetup.dropletPrismMat;
    this.innerCoreMesh = heroSetup.innerCoreMesh;
    this.innerCoreMat = heroSetup.innerCoreMat;
    this.whiteGlintMesh = heroSetup.whiteGlintMesh;
    this.whiteGlintMat = heroSetup.whiteGlintMat;
    this.interiorParticlesMesh = heroSetup.interiorParticlesMesh;
    this.interiorParticlesMat = heroSetup.interiorParticlesMat;
    this.internalRayMesh = heroSetup.internalRayMesh;
    this.internalRayMat = heroSetup.internalRayMat;
    this.impactFlareMesh = heroSetup.impactFlareMesh;
    this.impactFlareMat = heroSetup.impactFlareMat;
    this.scene.add(this.heroGroup);

    // 10. Pure White Incoming Beam + Exactly 7 Distinct Spectral Rainbow Beams
    const beamSetup = this.buildOpticalBeams();
    this.whiteBeamMesh = beamSetup.whiteBeamMesh;
    this.whiteBeamMat = beamSetup.whiteBeamMat;
    this.spectralBeams = beamSetup.spectralBeams;

    if (!this.isSoftwareGl) {
      this.renderer.compile(this.scene, this.camera);
    }

    // Event Listeners
    this.handleResizeBound = this.handleResize.bind(this);
    this.handleContextLostBound = (e: Event) => {
      e.preventDefault();
      this.stopLoop();
      this.onContextLost?.();
    };
    this.handleContextRestoredBound = () => {
      this.renderAtTime(this.timelineTime);
      if (this.timelineTime < TIMELINE.COMPLETE && !this.reducedMotion) {
        this.startLoop();
      }
    };

    window.addEventListener('resize', this.handleResizeBound);
    canvas.addEventListener('webglcontextlost', this.handleContextLostBound, false);
    canvas.addEventListener('webglcontextrestored', this.handleContextRestoredBound, false);

    // Initial state
    if (this.reducedMotion) {
      this.timelineTime = TIMELINE.COMPLETE;
      this.updateScene(this.timelineTime, 0);
      this.renderer.render(this.scene, this.camera);
      this.emitHUDFrame();
    } else {
      this.timelineTime = 0;
      this.updateScene(0, 0);
      this.renderer.render(this.scene, this.camera);
      this.emitHUDFrame();
      this.startLoop();
    }
  }

  private updatePortalPlaneSize(): void {
    const dist = 0.14;
    const vFov = THREE.MathUtils.degToRad(this.camera.fov);
    const height = 2 * Math.tan(vFov / 2) * dist * 1.15;
    const width = height * this.camera.aspect;
    this.meniscusPortalMesh.scale.set(width / 0.45, height / 0.45, 1);
  }

  private buildVolumetricClouds(): void {
    const cloudConfigs = [
      { x: 0.0, y: 4.4, z: -2.4, sx: 12.0, sy: 4.8, seed: 1.1, tint: 0x3b4899, speed: 0.065 },
      { x: -4.0, y: 4.1, z: -3.6, sx: 11.0, sy: 4.9, seed: 2.7, tint: 0x2462d4, speed: 0.055 },
      { x: 4.1, y: 4.25, z: -3.4, sx: 11.4, sy: 5.0, seed: 4.3, tint: 0x7c34c4, speed: -0.06 },
      { x: 5.8, y: 3.4, z: -4.6, sx: 10.4, sy: 4.5, seed: 6.1, tint: 0xc93b8b, speed: -0.045 },
      { x: -6.0, y: 3.3, z: -4.8, sx: 10.4, sy: 4.5, seed: 7.4, tint: 0x1d4ed8, speed: 0.05 },
      { x: -1.4, y: 3.25, z: -5.8, sx: 14.0, sy: 5.3, seed: 9.2, tint: 0x4f35a6, speed: 0.04 },
      { x: 2.2, y: 3.1, z: -6.0, sx: 13.4, sy: 5.1, seed: 11.5, tint: 0x8b34b8, speed: -0.038 },
      { x: -4.6, y: 4.9, z: -0.8, sx: 8.6, sy: 3.5, seed: 13.3, tint: 0x2557b8, speed: 0.08 },
      { x: 4.6, y: 4.95, z: -0.9, sx: 8.6, sy: 3.5, seed: 15.8, tint: 0x7a2ca8, speed: -0.075 },
      { x: -4.8, y: -3.6, z: -6.4, sx: 12.0, sy: 3.9, seed: 18.2, tint: 0x1c316e, speed: 0.035 },
      { x: 4.8, y: -3.6, z: -6.5, sx: 12.0, sy: 3.9, seed: 21.6, tint: 0x3f1d69, speed: -0.035 },
    ];

    const planeGeo = new THREE.PlaneGeometry(1, 1);
    for (const cfg of cloudConfigs) {
      const mat = createCloudPuffMaterial(cfg.seed, new THREE.Color(cfg.tint));
      const mesh = new THREE.Mesh(planeGeo, mat);
      mesh.position.set(cfg.x, cfg.y, cfg.z);
      mesh.scale.set(cfg.sx, cfg.sy, 1);
      mesh.renderOrder = -40 + Math.round(cfg.z);
      this.scene.add(mesh);

      this.cloudPuffs.push({
        mesh,
        material: mat,
        baseX: cfg.x,
        baseY: cfg.y,
        baseZ: cfg.z,
        driftSpeed: cfg.speed,
      });
    }
  }

  private buildLightningBolts(): void {
    const createBoltPoints = (startX: number, startY: number, seed: number): THREE.Vector3[] => {
      const pts: THREE.Vector3[] = [];
      let cx = startX;
      let cy = startY;
      const z = -4.2;
      pts.push(new THREE.Vector3(cx, cy, z));
      for (let i = 1; i <= 11; i++) {
        const jx = Math.sin(i * 4.3 + seed * 7.1) * 0.42 + Math.cos(i * 9.1 + seed) * 0.18;
        cx += jx;
        cy -= 0.34 + (Math.sin(i * 3.1 + seed) * 0.5 + 0.5) * 0.16;
        pts.push(new THREE.Vector3(cx, cy, z));
      }
      return pts;
    };

    const boltConfigs = [
      { x: -1.4, y: 6.2, seed: 1.7, color: 0xe6f0ff },
      { x: 1.7, y: 6.4, seed: 4.9, color: 0xdec8ff },
    ];

    for (const b of boltConfigs) {
      const pts = createBoltPoints(b.x, b.y, b.seed);
      const geo = new THREE.BufferGeometry().setFromPoints(pts);
      const mat = new THREE.LineBasicMaterial({
        color: b.color,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const line = new THREE.Line(geo, mat);
      line.renderOrder = -25;
      this.lightningGroup.add(line);
      this.lightningLines.push(line);
    }
  }

  private buildRainSystem(): {
    rainMesh: THREE.InstancedMesh;
    rainMat: THREE.MeshBasicMaterial;
    microDropMesh: THREE.InstancedMesh;
    microDropMat: THREE.MeshPhysicalMaterial;
  } {
    const rainCount = 240;
    const rainGeo = new THREE.PlaneGeometry(0.016, 0.48);
    const rainMat = new THREE.MeshBasicMaterial({
      color: 0xa6c8ff,
      transparent: true,
      opacity: 0.36,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const rainMesh = new THREE.InstancedMesh(rainGeo, rainMat, rainCount);
    rainMesh.frustumCulled = false;
    rainMesh.renderOrder = -10;

    for (let i = 0; i < rainCount; i++) {
      const s1 = Math.sin(i * 12.9898 + 1.2) * 43758.5453;
      const r1 = s1 - Math.floor(s1);
      const s2 = Math.sin(i * 78.233 + 3.7) * 43758.5453;
      const r2 = s2 - Math.floor(s2);
      const s3 = Math.sin(i * 41.123 + 7.9) * 43758.5453;
      const r3 = s3 - Math.floor(s3);

      const p: RainParticle = {
        x: (r1 - 0.5) * 20.0,
        y: (r2 - 0.5) * 14.0,
        z: -6.0 + r3 * 9.5,
        speed: 4.8 + r3 * 4.2,
        length: 0.65 + r2 * 0.9,
      };
      this.rainParticles.push(p);

      const tint = new THREE.Color();
      if (p.x < -1.5) tint.setHex(0x7cb8ff);
      else if (p.x > 1.8) tint.setHex(0xc996ff);
      else tint.setHex(0xb8d4ff);
      rainMesh.setColorAt(i, tint);
    }
    if (rainMesh.instanceColor) rainMesh.instanceColor.needsUpdate = true;
    this.scene.add(rainMesh);

    // Surrounding smaller transparent water droplets (kept clear of the immediate macro axis)
    const dropCount = 78;
    const dropGeo = new THREE.SphereGeometry(0.044, 10, 10);
    const microDropMat = new THREE.MeshPhysicalMaterial({
      color: 0xd8ecff,
      roughness: 0.05,
      metalness: 0.08,
      clearcoat: 1.0,
      clearcoatRoughness: 0.04,
      transparent: true,
      opacity: 0.74,
      envMapIntensity: 1.8,
    });
    const microDropMesh = new THREE.InstancedMesh(dropGeo, microDropMat, dropCount);
    microDropMesh.frustumCulled = false;
    microDropMesh.renderOrder = 2;

    for (let i = 0; i < dropCount; i++) {
      const s1 = Math.sin(i * 91.7 + 4.1) * 43758.5453;
      const r1 = s1 - Math.floor(s1);
      const s2 = Math.sin(i * 37.3 + 9.2) * 43758.5453;
      const r2 = s2 - Math.floor(s2);
      const s3 = Math.sin(i * 63.9 + 2.5) * 43758.5453;
      const r3 = s3 - Math.floor(s3);

      let x = (r1 - 0.5) * 12.0;
      if (Math.abs(x) < 1.35) x += x >= 0 ? 1.35 : -1.35;

      this.microDrops.push({
        x,
        y: (r2 - 0.5) * 11.5,
        z: -2.8 + r3 * 6.0,
        speed: 1.55 + r3 * 1.5,
        scale: 0.55 + r2 * 0.95,
        driftPhase: r1 * Math.PI * 2,
      });

      const dropTint = new THREE.Color();
      if (x < -1.0) dropTint.setHex(0xa8d5ff);
      else if (x > 1.5) dropTint.setHex(0xe5b8ff);
      else dropTint.setHex(0xd8ecff);
      microDropMesh.setColorAt(i, dropTint);
    }
    if (microDropMesh.instanceColor) microDropMesh.instanceColor.needsUpdate = true;
    this.scene.add(microDropMesh);

    return { rainMesh, rainMat, microDropMesh, microDropMat };
  }

  private buildHeroDropletPrism(): {
    dropletPrismMesh: THREE.Mesh;
    dropletPrismMat: THREE.ShaderMaterial;
    innerCoreMesh: THREE.Mesh;
    innerCoreMat: THREE.MeshPhysicalMaterial;
    whiteGlintMesh: THREE.Mesh;
    whiteGlintMat: THREE.ShaderMaterial;
    interiorParticlesMesh: THREE.InstancedMesh;
    interiorParticlesMat: THREE.MeshPhysicalMaterial;
    internalRayMesh: THREE.Mesh;
    internalRayMat: THREE.ShaderMaterial;
    impactFlareMesh: THREE.Mesh;
    impactFlareMat: THREE.ShaderMaterial;
  } {
    // Part 1: Unified DoubleSide morphing water-droplet-to-crystal-prism shell
    const morphGeo = createWaterToPrismGeometry(20);
    const dropletPrismMat = createDropletPrismMaterial();
    const dropletPrismMesh = new THREE.Mesh(morphGeo, dropletPrismMat);
    dropletPrismMesh.renderOrder = 12;
    this.heroGroup.add(dropletPrismMesh);

    // Part 2: Inner refractive crystal chamber (emerges inside the droplet during crystallization)
    const innerGeo = createInnerCrystalCoreGeometry();
    const innerCoreMat = new THREE.MeshPhysicalMaterial({
      color: 0xe0f2fe,
      emissive: new THREE.Color(0x60a5fa),
      emissiveIntensity: 0.0,
      roughness: 0.06,
      metalness: 0.14,
      clearcoat: 1.0,
      transparent: true,
      opacity: 0.0,
      depthWrite: false,
      envMapIntensity: 1.8,
    });
    const innerCoreMesh = new THREE.Mesh(innerGeo, innerCoreMat);
    innerCoreMesh.scale.setScalar(0.5);
    innerCoreMesh.renderOrder = 9;
    this.heroGroup.add(innerCoreMesh);

    // Part 3: Subtle white reflection glint on the special raindrop in Scene 1 & 2
    const glintGeo = new THREE.PlaneGeometry(1.35, 1.35);
    const whiteGlintMat = createOpticalFlareMaterial();
    const whiteGlintMesh = new THREE.Mesh(glintGeo, whiteGlintMat);
    whiteGlintMesh.position.set(-0.22, 0.24, 0.56);
    whiteGlintMesh.renderOrder = 15;
    this.heroGroup.add(whiteGlintMesh);

    // Part 4: 180 Glowing White-Blue Interior Particles -> Crystalline Micro-Structures (Scene 3 & 4)
    const particleCount = 180;
    const shardGeo = new THREE.OctahedronGeometry(0.024, 0);
    const interiorParticlesMat = new THREE.MeshPhysicalMaterial({
      color: 0xe8f6ff,
      emissive: new THREE.Color(0x7dd3fc),
      emissiveIntensity: 1.4,
      roughness: 0.08,
      metalness: 0.25,
      clearcoat: 1.0,
      transparent: true,
      opacity: 0.0,
      depthWrite: false,
    });
    const interiorParticlesMesh = new THREE.InstancedMesh(
      shardGeo,
      interiorParticlesMat,
      particleCount,
    );
    interiorParticlesMesh.frustumCulled = false;
    interiorParticlesMesh.renderOrder = 11;

    for (let i = 0; i < particleCount; i++) {
      const s1 = Math.sin(i * 19.31 + 0.7) * 43758.5453;
      const r1 = s1 - Math.floor(s1);
      const s2 = Math.sin(i * 53.77 + 2.3) * 43758.5453;
      const r2 = s2 - Math.floor(s2);
      const s3 = Math.sin(i * 87.13 + 5.1) * 43758.5453;
      const r3 = s3 - Math.floor(s3);

      this.interiorParticles.push({
        angle: r1 * Math.PI * 2,
        elevation: (r2 - 0.5) * Math.PI * 0.85,
        outerRadius: 0.36 + r3 * 0.32,
        innerRadius: 0.08 + r1 * 0.36,
        orbitSpeed: (0.45 + r2 * 0.9) * (i % 2 === 0 ? 1 : -1),
        spinSpeed: 1.4 + r3 * 2.8,
        baseScale: 0.45 + r2 * 1.15,
        phase: r3 * Math.PI * 2,
      });

      const pCol = new THREE.Color();
      if (i % 5 === 0) pCol.setHex(0xffffff);
      else if (i % 3 === 0) pCol.setHex(0x93c5fd);
      else pCol.setHex(0xc4e8ff);
      interiorParticlesMesh.setColorAt(i, pCol);
    }
    if (interiorParticlesMesh.instanceColor) interiorParticlesMesh.instanceColor.needsUpdate = true;
    this.heroGroup.add(interiorParticlesMesh);

    // Part 5: Internal refracted white-light ray passing through the prism glass (Scene 5 & 6)
    const internalRayGeo = new THREE.PlaneGeometry(1.18, 0.24);
    const internalRayMat = createLightBeamMaterial(new THREE.Color(0xffffff), true);
    const internalRayMesh = new THREE.Mesh(internalRayGeo, internalRayMat);
    internalRayMesh.position.set(0.02, -0.03, 0.04);
    internalRayMesh.rotation.z = 0.06;
    internalRayMesh.renderOrder = 13;
    this.heroGroup.add(internalRayMesh);

    // Part 6: Optical impact flash on the left refractive face when white beam hits
    const flareGeo = new THREE.PlaneGeometry(2.7, 2.7);
    const impactFlareMat = createOpticalFlareMaterial();
    const impactFlareMesh = new THREE.Mesh(flareGeo, impactFlareMat);
    impactFlareMesh.position.set(-0.56, 0.04, 0.28);
    impactFlareMesh.renderOrder = 16;
    this.heroGroup.add(impactFlareMesh);

    return {
      dropletPrismMesh,
      dropletPrismMat,
      innerCoreMesh,
      innerCoreMat,
      whiteGlintMesh,
      whiteGlintMat,
      interiorParticlesMesh,
      interiorParticlesMat,
      internalRayMesh,
      internalRayMat,
      impactFlareMesh,
      impactFlareMat,
    };
  }

  private buildOpticalBeams(): {
    whiteBeamMesh: THREE.Mesh;
    whiteBeamMat: THREE.ShaderMaterial;
    spectralBeams: SpectralBeamEntry[];
  } {
    const whiteBeamGeo = new THREE.PlaneGeometry(1, 0.34);
    whiteBeamGeo.translate(0.5, 0, 0);
    const whiteBeamMat = createLightBeamMaterial(new THREE.Color(0xffffff), true);
    const whiteBeamMesh = new THREE.Mesh(whiteBeamGeo, whiteBeamMat);
    whiteBeamMesh.renderOrder = 14;
    this.scene.add(whiteBeamMesh);

    const spectralBeams: SpectralBeamEntry[] = [];
    const rainbowGeo = new THREE.PlaneGeometry(1, 0.44);
    rainbowGeo.translate(0.5, 0, 0);

    for (const spec of SPECTRAL_LETTERS) {
      const col = new THREE.Color(spec.rgb[0], spec.rgb[1], spec.rgb[2]);
      const mat = createLightBeamMaterial(col, false);
      const mesh = new THREE.Mesh(rainbowGeo, mat);
      mesh.renderOrder = 14;
      this.scene.add(mesh);
      spectralBeams.push({ mesh, material: mat, specIndex: spec.index });
    }

    return { whiteBeamMesh, whiteBeamMat, spectralBeams };
  }

  private getResponsiveAnchors(): {
    prismX: number;
    prismY: number;
    prismScale: number;
    whiteOriginX: number;
    whiteOriginY: number;
    rainbowLength: number;
    camZWide: number;
    camZFinal: number;
    camYFinal: number;
  } {
    if (this.isMobile) {
      return {
        prismX: -0.35,
        prismY: 1.48,
        prismScale: 0.92,
        whiteOriginX: -5.4,
        whiteOriginY: 3.65,
        rainbowLength: 6.2,
        camZWide: 12.2,
        camZFinal: 10.6,
        camYFinal: 0.25,
      };
    }

    return {
      prismX: -1.55,
      prismY: 0.72,
      prismScale: 1.05,
      whiteOriginX: -11.6,
      whiteOriginY: -0.78,
      rainbowLength: 11.4,
      camZWide: 11.2,
      camZFinal: 8.35,
      camYFinal: 0.12,
    };
  }

  private computeLightningIntensity(t: number): {
    intensity: number;
    posX: number;
    posY: number;
    activeBolt: number;
  } {
    if (this.reducedMotion) {
      return { intensity: 0, posX: 0.45, posY: 0.8, activeBolt: -1 };
    }

    const pulse = (center: number, width: number, amp: number) => {
      const d = (t - center) / width;
      return Math.exp(-d * d) * amp;
    };

    const strike1 = pulse(0.95, 0.08, 0.82) + pulse(1.12, 0.055, 0.52);
    const strike2 = pulse(2.35, 0.09, 0.88) + pulse(2.52, 0.06, 0.56);
    const strike3 = pulse(4.2, 0.09, 0.38);

    if (strike2 >= strike1 && strike2 >= strike3 && strike2 > 0.02) {
      return { intensity: Math.min(1, strike2), posX: 0.62, posY: 0.84, activeBolt: 1 };
    }
    if (strike1 >= strike3 && strike1 > 0.02) {
      return { intensity: Math.min(1, strike1), posX: 0.38, posY: 0.82, activeBolt: 0 };
    }
    return { intensity: Math.min(1, strike3), posX: 0.48, posY: 0.86, activeBolt: 0 };
  }

  private updateScene(t: number, dt: number): void {
    const anchors = this.getResponsiveAnchors();
    const settled = t >= TIMELINE.COMPLETE;
    const animT = Math.min(t, TIMELINE.COMPLETE);

    // -------------------------------------------------------------------------
    // 1. Inside-Droplet Immersion Factor (0 outside -> 1 inside droplet 6.2s-9.6s -> 0 outside)
    // -------------------------------------------------------------------------
    const enterFactor = smootherstep(5.95, 7.05, animT);
    const exitFactor = smootherstep(9.25, 10.65, animT);
    const insideFactor = clamp01(enterFactor * (1.0 - exitFactor));

    // Optical surface-tension penetration wave as camera pierces the liquid surface (5.85s - 7.15s)
    const entryWaveP = clamp01((animT - 5.85) / 1.3);
    const entryWaveIntensity =
      animT >= 5.85 && animT <= 7.15 ? Math.sin(entryWaveP * Math.PI) * 1.15 : 0;

    // Gentle secondary crystal-exit shimmer as camera pulls back out to orbit (9.3s - 10.4s)
    const exitWaveP = clamp01((animT - 9.3) / 1.1);
    const exitWaveIntensity =
      animT >= 9.3 && animT <= 10.4 ? Math.sin(exitWaveP * Math.PI) * 0.48 : 0;

    const portalIntensity = Math.max(entryWaveIntensity, exitWaveIntensity);
    const portalWaveP = entryWaveIntensity >= exitWaveIntensity ? entryWaveP : exitWaveP;
    this.meniscusPortalMesh.visible = portalIntensity > 0.004 || insideFactor > 0.004;
    this.meniscusPortalMat.uniforms.uTime.value = animT;
    this.meniscusPortalMat.uniforms.uWaveProgress.value = portalWaveP;
    this.meniscusPortalMat.uniforms.uIntensity.value = portalIntensity;
    this.meniscusPortalMat.uniforms.uSubmergedRim.value = insideFactor;

    // -------------------------------------------------------------------------
    // 2. Lightning & Volumetric Clouds
    // -------------------------------------------------------------------------
    const lightning = this.computeLightningIntensity(animT);
    const lightningExterior = lightning.intensity * (1.0 - insideFactor);
    this.lightningLight.intensity = lightningExterior * 6.5;

    for (let i = 0; i < this.lightningLines.length; i++) {
      const mat = this.lightningLines[i].material as THREE.LineBasicMaterial;
      mat.opacity = lightning.activeBolt === i ? lightningExterior * 0.88 : 0;
    }

    this.backdropMaterial.uniforms.uTime.value = animT;
    this.backdropMaterial.uniforms.uLightning.value = lightningExterior;
    this.backdropMaterial.uniforms.uLightningPos.value.set(lightning.posX, lightning.posY);
    this.backdropMaterial.uniforms.uInsideAmount.value = insideFactor;

    for (const c of this.cloudPuffs) {
      c.material.uniforms.uTime.value = animT;
      c.material.uniforms.uLightning.value = lightningExterior * 0.85;
      c.mesh.position.x = c.baseX + Math.sin(animT * 0.22 + c.baseZ) * 0.38 + animT * c.driftSpeed;
      const revealDim = 1.0 - smoothstep(14.5, 17.5, animT) * 0.16;
      const cloudVis = (1.0 - insideFactor * 0.92) * revealDim;
      c.mesh.visible = cloudVis > 0.01;
      c.material.uniforms.uOpacity.value = 0.72 * cloudVis;
    }

    // -------------------------------------------------------------------------
    // 3. Hero Raindrop -> Inside-Droplet Crystal Prism Position, Scale & Continuous Morph
    // -------------------------------------------------------------------------
    // Scene 1-2: Falling in natural slow motion from upper sky into center focus
    const fall1 = easeOutCubic(clamp01(animT / 3.0));
    const fall2 = easeInOutCubic(clamp01((animT - 3.0) / 3.0));
    const dropFallY =
      animT < 3.0
        ? THREE.MathUtils.lerp(3.15, 1.95, fall1)
        : THREE.MathUtils.lerp(1.95, 0.55, fall2);
    const finalHeroY = THREE.MathUtils.lerp(dropFallY, anchors.prismY, smootherstep(9.8, 12.2, animT));
    const finalHeroX = THREE.MathUtils.lerp(
      THREE.MathUtils.lerp(0.28, 0.0, smoothstep(0.5, 4.8, animT)),
      anchors.prismX,
      smootherstep(10.0, 12.2, animT),
    );
    this.heroGroup.position.set(finalHeroX, finalHeroY, 0);

    // Continuous macro scale:
    // - Scene 1 (0-3s): natural raindrop scale (0.34 -> 0.44)
    // - Scene 2 (3-5.95s): grows larger & larger during macro dolly-in until filling screen (0.44 -> 1.42)
    // - Scene 3-4 inside (5.95-9.3s): expansive luminous liquid chamber around the camera (1.42 -> 3.65)
    // - Scene 4 orbit pull-out (9.3-11.4s): returns smoothly to poised crystal showcase scale (3.65 -> prismScale)
    let heroScale: number;
    if (animT < 3.0) {
      heroScale = THREE.MathUtils.lerp(0.34, 0.44, smoothstep(0.0, 3.0, animT));
    } else if (animT < 5.95) {
      heroScale = THREE.MathUtils.lerp(0.44, 1.42, easeInOutCubic((animT - 3.0) / 2.95));
    } else if (animT < 9.3) {
      heroScale = THREE.MathUtils.lerp(1.42, 3.65, smootherstep(5.95, 7.25, animT));
    } else {
      heroScale = THREE.MathUtils.lerp(3.65, anchors.prismScale, smootherstep(9.3, 11.4, animT));
    }
    this.heroGroup.scale.setScalar(heroScale);

    // Scene 4 CRITICAL: Water-to-Prism transformation happens INSIDE the droplet (7.6s -> 10.8s)!
    const morphProgress = smootherstep(7.85, 10.75, animT);

    // Teardrop elongates while falling in Scenes 1-2, rounds into buoyant liquid sphere upon entry (5.8-7.4s)
    const teardropFactor =
      THREE.MathUtils.lerp(0.95, 0.08, smootherstep(5.5, 7.3, animT)) * (1.0 - morphProgress);

    // Liquid surface tension ripples slow down into serene macro waves, then freeze into crisp crystal
    const wobbleStrength =
      THREE.MathUtils.lerp(0.45, 0.65, insideFactor) * (1.0 - smoothstep(7.8, 10.0, animT));

    // Scene 1-2 subtle white reflection glint on the special raindrop
    const whiteGlint =
      smoothstep(0.4, 1.4, animT) * (1.0 - smoothstep(4.9, 5.9, animT));

    // Scene 4 glowing white-blue crystallization energy & geometric lines inside the droplet
    const crystalEnergy =
      smoothstep(7.2, 8.3, animT) * (1.0 - smoothstep(10.6, 11.9, animT));
    const facetLines =
      smoothstep(7.55, 8.5, animT) * (1.0 - smoothstep(10.5, 11.7, animT));

    // Increasingly colorful internal rainbow reflections as facets crystallize & beam hits
    const dispersion =
      smoothstep(8.4, 11.2, animT) * 0.68 + smoothstep(12.8, 14.0, animT) * 0.32;

    // Scene 5 white beam impact & internal refraction charge
    const beamCharge = smoothstep(TIMELINE.WHITE_BEAM_HIT, 13.55, animT);
    const impactFlash =
      smoothstep(TIMELINE.WHITE_BEAM_HIT - 0.08, TIMELINE.WHITE_BEAM_HIT + 0.14, animT) *
      (1.0 - smoothstep(TIMELINE.WHITE_BEAM_HIT + 0.18, 13.8, animT));

    // Update unified droplet-to-prism shader uniforms
    const u = this.dropletPrismMat.uniforms;
    u.uTime.value = animT;
    u.uMorph.value = morphProgress;
    u.uTeardrop.value = teardropFactor;
    u.uWobble.value = wobbleStrength;
    u.uWhiteGlint.value = whiteGlint;
    u.uInsideFactor.value = insideFactor;
    u.uCrystalEnergy.value = crystalEnergy;
    u.uFacetLines.value = facetLines;
    u.uDispersion.value = dispersion;
    u.uBeamCharge.value = beamCharge;
    u.uImpactFlash.value = impactFlash;
    u.uLightning.value = lightningExterior;
    u.uAlpha.value = 1.0;

    // Water rotates slowly during Scene 4 transformation, then aligns gracefully to showcase optical angle
    const slowRotate =
      smoothstep(7.2, 8.2, animT) * (animT - 7.2) * 0.34 * (1.0 - smoothstep(10.5, 12.1, animT));
    const targetRotY = this.isMobile ? 0.18 : 0.24;
    const targetRotX = this.isMobile ? -0.04 : -0.05;
    this.heroGroup.rotation.y = THREE.MathUtils.lerp(
      Math.sin(animT * 0.7) * 0.08 + slowRotate,
      targetRotY,
      smootherstep(10.6, 12.1, animT),
    );
    this.heroGroup.rotation.x = THREE.MathUtils.lerp(
      0.03 * insideFactor,
      targetRotX,
      smootherstep(10.6, 12.1, animT),
    );

    // Subtle white reflection glint star on the falling raindrop (Scene 1 & early Scene 2)
    this.whiteGlintMesh.visible = whiteGlint > 0.01;
    if (this.whiteGlintMesh.visible) {
      const pulseGlint = 0.72 + 0.28 * Math.sin(animT * 3.8);
      this.whiteGlintMat.uniforms.uIntensity.value = whiteGlint * pulseGlint * 1.1;
      this.whiteGlintMesh.scale.setScalar(0.65 + whiteGlint * 0.35);
    }

    // -------------------------------------------------------------------------
    // 4. Glowing White-Blue Interior Particles -> Crystalline Structures (Scene 3-4)
    // -------------------------------------------------------------------------
    const particleVis =
      smoothstep(6.65, 7.65, animT) * (1.0 - smoothstep(10.4, 11.75, animT));
    this.interiorParticlesMesh.visible = particleVis > 0.008;
    if (this.interiorParticlesMesh.visible) {
      const gatherT = smootherstep(7.3, 9.6, animT);
      const crystallizeT = smootherstep(8.1, 10.4, animT);
      this.interiorParticlesMat.opacity = particleVis * 0.92;
      this.interiorParticlesMat.emissiveIntensity = 1.2 + crystalEnergy * 1.4;

      for (let i = 0; i < this.interiorParticles.length; i++) {
        const p = this.interiorParticles[i];
        const radius = THREE.MathUtils.lerp(p.outerRadius, p.innerRadius, gatherT);
        const theta = p.angle + animT * p.orbitSpeed * (0.65 + gatherT * 0.7);
        const phi = p.elevation + Math.sin(animT * 1.1 + p.phase) * 0.16 * (1.0 - crystallizeT * 0.6);

        const px = Math.cos(phi) * Math.cos(theta) * radius;
        const py = Math.sin(phi) * radius * 0.9;
        const pz = Math.cos(phi) * Math.sin(theta) * radius;

        const s = p.baseScale * (0.65 + particleVis * 0.55);
        _dummy.position.set(px, py, pz);
        _dummy.rotation.set(
          animT * p.spinSpeed + p.phase,
          animT * p.spinSpeed * 0.8,
          p.angle,
        );
        _dummy.scale.set(
          s * (1.0 - crystallizeT * 0.25),
          s * (1.0 + crystallizeT * 1.15),
          s * (1.0 - crystallizeT * 0.25),
        );
        _dummy.updateMatrix();
        this.interiorParticlesMesh.setMatrixAt(i, _dummy.matrix);
      }
      this.interiorParticlesMesh.instanceMatrix.needsUpdate = true;
    }

    // Inner crystalline core chamber blooms as particles coalesce & during beam refraction
    const coreVisible = animT >= 7.6;
    this.innerCoreMesh.visible = coreVisible;
    if (coreVisible) {
      const coreScale = THREE.MathUtils.lerp(0.18, 0.72, morphProgress);
      this.innerCoreMesh.scale.setScalar(coreScale);
      this.innerCoreMat.opacity = clamp01(crystalEnergy * 0.36 + beamCharge * 0.24);
      this.innerCoreMat.emissiveIntensity =
        crystalEnergy * 1.55 + impactFlash * 1.85 + beamCharge * 0.45;
    }

    // Internal refraction light shaft inside the prism glass (Scene 5-6)
    const internalRayProgress = easeOutCubic(clamp01((animT - TIMELINE.WHITE_BEAM_HIT) / 0.72));
    this.internalRayMesh.visible = internalRayProgress > 0.005;
    this.internalRayMat.uniforms.uTime.value = animT;
    this.internalRayMat.uniforms.uProgress.value = internalRayProgress;
    this.internalRayMat.uniforms.uIntensity.value = 0.85 + impactFlash * 0.65;

    // Optical impact flare at left crystal entry facet
    const flareStrength = impactFlash * 1.4 + beamCharge * 0.42;
    this.impactFlareMesh.visible = flareStrength > 0.01;
    this.impactFlareMat.uniforms.uIntensity.value = flareStrength;
    this.impactFlareMesh.scale.setScalar(0.85 + impactFlash * 0.65);

    // -------------------------------------------------------------------------
    // 5. CONTINUOUS ONE-TAKE CAMERA CHOREOGRAPHY (ZERO CUTS!)
    // -------------------------------------------------------------------------
    let camDist: number;
    let orbitAngle = 0;
    let camElevOffset = 0;

    if (animT < 3.0) {
      // Scene 1: Wide establishing push-in
      const p = smoothstep(0.0, 3.0, animT);
      camDist = THREE.MathUtils.lerp(anchors.camZWide, anchors.camZWide - 1.8, p);
      orbitAngle = THREE.MathUtils.lerp(-0.08, 0.0, p);
      camElevOffset = THREE.MathUtils.lerp(-0.5, 0.0, p);
    } else if (animT < 5.95) {
      // Scene 2: Dramatic accelerating dolly-in & macro zoom until droplet completely fills screen
      const p = easeInOutQuart((animT - 3.0) / 2.95);
      camDist = THREE.MathUtils.lerp(anchors.camZWide - 1.8, 1.52, p);
      orbitAngle = Math.sin(p * Math.PI) * 0.06;
      camElevOffset = 0;
    } else if (animT < 9.2) {
      // Scene 3 & early Scene 4: Continuously pierce front curved meniscus into droplet interior
      const enterP = smootherstep(5.95, 7.25, animT);
      camDist = THREE.MathUtils.lerp(1.52, 0.52, enterP);
      orbitAngle = smoothstep(7.2, 9.2, animT) * 0.36;
      camElevOffset = Math.sin(smoothstep(6.5, 9.2, animT) * Math.PI) * 0.08;
    } else if (animT < 12.1) {
      // Scene 4 climax: Smooth continuous pull-out & full 360-degree orbital circle around crystal
      const orbitP = smootherstep(9.2, 12.1, animT);
      const distP = easeOutCubic(clamp01((animT - 9.2) / 2.2));
      camDist = THREE.MathUtils.lerp(0.52, anchors.camZFinal - 0.55, distP);
      orbitAngle = THREE.MathUtils.lerp(0.36, Math.PI * 2, orbitP);
      camElevOffset = Math.sin(orbitP * Math.PI) * 0.85;
    } else {
      // Scene 5 & 6: Poised cinema settle for white beam, 7 rainbow rays & PRISM AI reveal
      const p = smootherstep(12.1, 16.5, animT);
      camDist = THREE.MathUtils.lerp(anchors.camZFinal - 0.55, anchors.camZFinal, p);
      orbitAngle = 0;
      camElevOffset = 0;
    }

    // Target point: locked squarely onto the hero droplet through Scenes 1-4, then easing gracefully for wide beam framing
    const framingBlend = smootherstep(11.6, 15.6, animT);
    const lookX = THREE.MathUtils.lerp(
      finalHeroX,
      this.isMobile ? 0.05 : 0.35,
      framingBlend,
    );
    const lookY = THREE.MathUtils.lerp(
      finalHeroY,
      anchors.camYFinal,
      framingBlend,
    );

    const camPosX = lookX + Math.sin(orbitAngle) * camDist;
    const camPosZ = Math.cos(orbitAngle) * camDist;
    const camPosY = lookY + camElevOffset;

    this.camera.position.set(camPosX, camPosY, camPosZ);
    this.camera.lookAt(lookX, lookY, 0);
    this.camera.updateMatrixWorld();

    // Update backdrop atmospheric prism glow coordinates
    _vPrismProj.set(finalHeroX, finalHeroY, 0).project(this.camera);
    this.backdropMaterial.uniforms.uPrismUv.value.set(
      _vPrismProj.x * 0.5 + 0.5,
      _vPrismProj.y * 0.5 + 0.5,
    );
    this.backdropMaterial.uniforms.uPrismGlow.value =
      crystalEnergy * 0.9 + beamCharge * 0.78 + impactFlash * 0.65;

    // -------------------------------------------------------------------------
    // 6. Scene 5: Pure White Light Beam Entering Crystal (12.0s - 18.0s)
    // -------------------------------------------------------------------------
    const whiteProgress = easeOutCubic(
      clamp01((animT - TIMELINE.SCENE5_START) / (TIMELINE.WHITE_BEAM_HIT - TIMELINE.SCENE5_START)),
    );
    this.whiteBeamMesh.visible = whiteProgress > 0.002;
    if (this.whiteBeamMesh.visible) {
      const entryWorldX = finalHeroX - 0.54 * anchors.prismScale;
      const entryWorldY = finalHeroY + (this.isMobile ? 0.08 : 0.02) * anchors.prismScale;
      const dx = entryWorldX - anchors.whiteOriginX;
      const dy = entryWorldY - anchors.whiteOriginY;
      const len = Math.hypot(dx, dy);
      const angle = Math.atan2(dy, dx);

      this.whiteBeamMesh.position.set(anchors.whiteOriginX, anchors.whiteOriginY, 0.05);
      this.whiteBeamMesh.rotation.set(0, 0, angle);
      this.whiteBeamMesh.scale.set(len, this.isMobile ? 0.82 : 1.0, 1);

      this.whiteBeamMat.uniforms.uTime.value = animT;
      this.whiteBeamMat.uniforms.uProgress.value = whiteProgress;
      this.whiteBeamMat.uniforms.uIntensity.value = 1.08 + impactFlash * 0.35;
    }

    // -------------------------------------------------------------------------
    // 7. Scene 5-6: Exactly 7 Distinct Spectral Rainbow Beams (RED-P -> VIOLET-I)
    // -------------------------------------------------------------------------
    for (let i = 0; i < this.spectralBeams.length; i++) {
      const entry = this.spectralBeams[i];
      const spec = SPECTRAL_LETTERS[i];

      const startOffset = TIMELINE.RAINBOW_START + i * 0.065;
      const beamProg = easeOutCubic(clamp01((animT - startOffset) / 1.05));
      entry.mesh.visible = beamProg > 0.002;

      const angleDeg = this.isMobile ? spec.mobileAngleDeg : spec.desktopAngleDeg;
      const angleRad = THREE.MathUtils.degToRad(angleDeg);

      const exitWorldX = finalHeroX + (0.48 - Math.abs(spec.exitOffset) * 0.22) * anchors.prismScale;
      const exitWorldY = finalHeroY + spec.exitOffset * 0.92 * anchors.prismScale;

      entry.mesh.position.set(exitWorldX, exitWorldY, 0.03 - i * 0.004);
      entry.mesh.rotation.set(0, 0, angleRad);
      entry.mesh.scale.set(anchors.rainbowLength, this.isMobile ? 0.72 : 1.0, 1);

      entry.material.uniforms.uTime.value = animT;
      entry.material.uniforms.uProgress.value = beamProg;
      entry.material.uniforms.uIntensity.value = 0.98;

      // Project exact 3D beam trajectory points to 2D pixel space for the 7 DOM letters
      _vDir.set(Math.cos(angleRad), Math.sin(angleRad), 0);
      _vStart.set(exitWorldX, exitWorldY, 0.03);
      _vMid
        .copy(_vStart)
        .addScaledVector(_vDir, anchors.rainbowLength * (this.isMobile ? 0.34 : 0.36));
      _vFar
        .copy(_vStart)
        .addScaledVector(_vDir, anchors.rainbowLength * (this.isMobile ? 0.62 : 0.62));

      _vStart.project(this.camera);
      _vMid.project(this.camera);
      _vFar.project(this.camera);

      const track = this.beamTracks[i];
      track.startX = (_vStart.x * 0.5 + 0.5) * this.viewportW;
      track.startY = (-_vStart.y * 0.5 + 0.5) * this.viewportH;
      track.midX = (_vMid.x * 0.5 + 0.5) * this.viewportW;
      track.midY = (-_vMid.y * 0.5 + 0.5) * this.viewportH;
      track.farX = (_vFar.x * 0.5 + 0.5) * this.viewportW;
      track.farY = (-_vFar.y * 0.5 + 0.5) * this.viewportH;
    }

    // -------------------------------------------------------------------------
    // 8. Natural Falling Rain & Surrounding Droplets (fade cleanly while inside droplet)
    // -------------------------------------------------------------------------
    const exteriorVis = 1.0 - smoothstep(5.4, 6.4, animT) * (1.0 - smoothstep(10.0, 11.4, animT));
    const revealSoften = 1.0 - smoothstep(12.2, 16.5, animT) * 0.62;
    const rainAlpha = exteriorVis * revealSoften;

    this.rainMesh.visible = rainAlpha > 0.01;
    this.rainMat.opacity = (0.34 + lightningExterior * 0.16) * rainAlpha;
    this.microDropMesh.visible = rainAlpha > 0.01;
    this.microDropMat.opacity = (0.72 + lightningExterior * 0.14) * rainAlpha;

    const stepDt = settled || this.reducedMotion ? 0 : Math.min(dt, 0.05);
    // Dramatic slow-motion rain as the camera tracks and zooms into the hero raindrop
    const rainTimeScale = THREE.MathUtils.lerp(
      1.0,
      0.34,
      smoothstep(2.8, 4.4, animT) * (1.0 - smoothstep(11.0, 12.6, animT)),
    );

    if (this.rainMesh.visible) {
      for (let i = 0; i < this.rainParticles.length; i++) {
        const p = this.rainParticles[i];
        p.y -= p.speed * stepDt * rainTimeScale;
        p.x -= 0.42 * stepDt * rainTimeScale;
        if (p.y < -7.0) {
          p.y = 7.0;
          p.x = ((p.x + 10.0) % 20.0) - 10.0;
        }
        _dummy.position.set(p.x, p.y, p.z);
        _dummy.rotation.set(0, 0, -0.075);
        _dummy.scale.set(1, p.length, 1);
        _dummy.updateMatrix();
        this.rainMesh.setMatrixAt(i, _dummy.matrix);
      }
      this.rainMesh.instanceMatrix.needsUpdate = true;
    }

    if (this.microDropMesh.visible) {
      for (let i = 0; i < this.microDrops.length; i++) {
        const d = this.microDrops[i];
        d.y -= d.speed * stepDt * (rainTimeScale * 0.85);
        if (d.y < -5.8) d.y = 5.8;
        const swayX = Math.sin(animT * 0.9 + d.driftPhase) * 0.06;
        _dummy.position.set(d.x + swayX, d.y, d.z);
        _dummy.rotation.set(0, 0, 0);
        _dummy.scale.set(d.scale * 0.85, d.scale * 1.28, d.scale * 0.85);
        _dummy.updateMatrix();
        this.microDropMesh.setMatrixAt(i, _dummy.matrix);
      }
      this.microDropMesh.instanceMatrix.needsUpdate = true;
    }
  }

  private emitHUDFrame(): void {
    const anchors = this.getResponsiveAnchors();
    _vPrismProj.set(anchors.prismX, anchors.prismY, 0).project(this.camera);
    this.onFrame({
      time: this.timelineTime,
      isComplete: this.timelineTime >= TIMELINE.COMPLETE,
      isMobile: this.isMobile,
      beamTracks: this.beamTracks,
      prismScreenX: (_vPrismProj.x * 0.5 + 0.5) * this.viewportW,
      prismScreenY: (-_vPrismProj.y * 0.5 + 0.5) * this.viewportH,
    });
  }

  private afterDraw(cb: () => void): void {
    const gl = this.renderer.getContext() as WebGL2RenderingContext;
    if (gl && typeof gl.fenceSync === 'function') {
      const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      gl.flush();
      const poll = () => {
        if (this.isDisposed || !this.isRunning) {
          if (sync) gl.deleteSync(sync);
          return;
        }
        const state = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
        if (state === gl.UNSIGNALED) {
          this.frameId = window.setTimeout(poll, 5);
        } else {
          if (sync) gl.deleteSync(sync);
          this.frameId = window.setTimeout(cb, 80);
        }
      };
      this.frameId = window.setTimeout(poll, 5);
    } else {
      this.frameId = window.setTimeout(cb, 80);
    }
  }

  private tick = (): void => {
    if (this.isDisposed || !this.isRunning) return;

    const now = performance.now();
    const dt = this.lastTimestamp > 0 ? Math.min((now - this.lastTimestamp) / 1000, 0.1) : 0.016;
    this.lastTimestamp = now;

    this.timelineTime = Math.min(TIMELINE.COMPLETE, this.timelineTime + dt);
    this.updateScene(this.timelineTime, dt);
    this.renderer.render(this.scene, this.camera);
    this.emitHUDFrame();

    if (this.timelineTime >= TIMELINE.COMPLETE) {
      this.stopLoop();
      return;
    }

    if (this.isSoftwareGl) {
      this.afterDraw(this.tick);
    } else {
      this.frameId = requestAnimationFrame(this.tick);
    }
  };

  private startLoop(): void {
    if (this.isRunning || this.isDisposed) return;
    this.isRunning = true;
    this.lastTimestamp = performance.now();
    if (this.isSoftwareGl) {
      this.afterDraw(this.tick);
    } else {
      this.frameId = requestAnimationFrame(this.tick);
    }
  }

  private stopLoop(): void {
    this.isRunning = false;
    cancelAnimationFrame(this.frameId);
    clearTimeout(this.frameId);
  }

  public replay(): void {
    if (this.isDisposed) return;
    this.stopLoop();
    this.timelineTime = this.reducedMotion ? TIMELINE.COMPLETE : 0;
    this.updateScene(this.timelineTime, 0);
    this.renderer.render(this.scene, this.camera);
    this.emitHUDFrame();
    if (!this.reducedMotion) {
      this.startLoop();
    }
  }

  public skipToEnd(): void {
    if (this.isDisposed) return;
    this.stopLoop();
    this.timelineTime = TIMELINE.COMPLETE;
    this.updateScene(this.timelineTime, 0);
    this.renderer.render(this.scene, this.camera);
    this.emitHUDFrame();
  }

  public renderAtTime(t: number): void {
    if (this.isDisposed) return;
    this.timelineTime = Math.max(0, Math.min(TIMELINE.COMPLETE, t));
    this.updateScene(this.timelineTime, 0);
    this.renderer.render(this.scene, this.camera);
    this.emitHUDFrame();
  }

  private handleResize(): void {
    if (this.isDisposed) return;
    this.viewportW = Math.max(1, this.container.clientWidth || window.innerWidth);
    this.viewportH = Math.max(1, this.container.clientHeight || window.innerHeight);
    this.isMobile = this.viewportW < 768;

    this.camera.fov = this.isMobile ? 54 : 42;
    this.camera.aspect = this.viewportW / this.viewportH;
    this.camera.updateProjectionMatrix();
    this.updatePortalPlaneSize();

    this.renderer.setSize(this.viewportW, this.viewportH);
    this.renderer.setPixelRatio(
      this.isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, 2),
    );
    this.backdropMaterial.uniforms.uResolution.value.set(this.viewportW, this.viewportH);

    this.updateScene(this.timelineTime, 0);
    this.renderer.render(this.scene, this.camera);
    this.emitHUDFrame();
  }

  public dispose(): void {
    this.isDisposed = true;
    this.stopLoop();

    window.removeEventListener('resize', this.handleResizeBound);
    const canvas = this.renderer.domElement;
    canvas.removeEventListener('webglcontextlost', this.handleContextLostBound);
    canvas.removeEventListener('webglcontextrestored', this.handleContextRestoredBound);

    this.scene.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh || (obj as THREE.Line).isLine) {
        const mesh = obj as THREE.Mesh;
        mesh.geometry?.dispose();
        if (Array.isArray(mesh.material)) {
          mesh.material.forEach((m) => m.dispose());
        } else {
          mesh.material?.dispose();
        }
      }
    });

    this.envRT.dispose();
    this.renderer.dispose();
    if (canvas.parentElement === this.container) {
      this.container.removeChild(canvas);
    }
  }
}
