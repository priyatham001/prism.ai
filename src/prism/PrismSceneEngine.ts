import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import {
  BeamScreenTrack,
  SPECTRAL_LETTERS,
  SceneHUDFrame,
  TIMELINE,
  clamp01,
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
  createOpticalFlareMaterial,
} from './shaders';

// Reusable module-scope math objects (zero GC allocations inside render loop)
const _dummy = new THREE.Object3D();
const _vStart = new THREE.Vector3();
const _vMid = new THREE.Vector3();
const _vFar = new THREE.Vector3();
const _vPrismProj = new THREE.Vector3();
const _vDir = new THREE.Vector3();
const _vAxisZ = new THREE.Vector3(0, 0, 1);
const _vAxisX = new THREE.Vector3(1, 0, 0);
const _quat = new THREE.Quaternion();

interface RainParticle {
  x: number;
  y: number;
  z: number;
  speed: number;
  length: number;
  opacity: number;
}

interface MicroDroplet {
  x: number;
  y: number;
  z: number;
  speed: number;
  scale: number;
  driftPhase: number;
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

  // Scene elements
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

  // Composite Hero Water Droplet -> Crystal Prism Group
  private heroGroup: THREE.Group;
  private dropletPrismMesh: THREE.Mesh;
  private dropletPrismMat: THREE.ShaderMaterial;
  private innerCoreMesh: THREE.Mesh;
  private innerCoreMat: THREE.MeshPhysicalMaterial;
  private meniscusMesh: THREE.Mesh;
  private meniscusMat: THREE.MeshPhysicalMaterial;
  private microBubblesGroup: THREE.Group;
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
    this.renderer.toneMappingExposure = 1.12;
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

    // 2. Scene, Camera, Horizon Fog & Studio Environment Map
    this.scene = new THREE.Scene();
    this.scene.fog = new THREE.FogExp2(0x050814, 0.026);

    this.camera = new THREE.PerspectiveCamera(
      this.isMobile ? 54 : 42,
      this.viewportW / this.viewportH,
      0.1,
      120,
    );
    this.camera.position.set(0, 1.4, this.isMobile ? 11.4 : 9.4);

    const pmremGenerator = new THREE.PMREMGenerator(this.renderer);
    const roomEnv = new RoomEnvironment();
    this.envRT = pmremGenerator.fromScene(roomEnv, 0.04);
    this.scene.environment = this.envRT.texture;
    roomEnv.dispose();
    pmremGenerator.dispose();

    // 3. Balanced 3-Point Studio + Storm Atmospheric Lighting Rig
    const hemiLight = new THREE.HemisphereLight(0x88b4ff, 0x1a103a, 1.15);
    this.scene.add(hemiLight);

    const keyLight = new THREE.DirectionalLight(0xeef6ff, 1.85);
    keyLight.position.set(-4.5, 6.5, 6.0);
    this.scene.add(keyLight);

    const purpleRimLight = new THREE.DirectionalLight(0x9b5cff, 1.35);
    purpleRimLight.position.set(5.5, 3.0, -3.5);
    this.scene.add(purpleRimLight);

    const pinkFillLight = new THREE.PointLight(0xe048a8, 2.2, 22, 1.6);
    pinkFillLight.position.set(4.2, 4.5, -2.0);
    this.scene.add(pinkFillLight);

    this.lightningLight = new THREE.PointLight(0xc8deff, 0, 34, 1.4);
    this.lightningLight.position.set(-0.6, 5.2, -3.0);
    this.scene.add(this.lightningLight);

    // 4. Full-screen Volumetric Cloud Backdrop
    this.backdropMaterial = createCloudBackdropMaterial();
    this.backdropMaterial.uniforms.uResolution.value.set(this.viewportW, this.viewportH);
    const backdropGeo = new THREE.PlaneGeometry(2, 2);
    this.backdropMesh = new THREE.Mesh(backdropGeo, this.backdropMaterial);
    this.backdropMesh.frustumCulled = false;
    this.backdropMesh.renderOrder = -100;
    this.scene.add(this.backdropMesh);

    // 5. Layered 3D Volumetric Storm Clouds
    this.buildVolumetricClouds();

    // 6. Subtle Branching Lightning Filaments in Upper Canopy
    this.lightningGroup = new THREE.Group();
    this.buildLightningBolts();
    this.scene.add(this.lightningGroup);

    // 7. Natural Falling Rain + Glistening Micro-Droplets (InstancedMesh)
    const rainSetup = this.buildRainSystem();
    this.rainMesh = rainSetup.rainMesh;
    this.rainMat = rainSetup.rainMat;
    this.microDropMesh = rainSetup.microDropMesh;
    this.microDropMat = rainSetup.microDropMat;

    // 8. Composite Hero Water Droplet -> Crystal Prism Assembly
    this.heroGroup = new THREE.Group();
    const heroSetup = this.buildHeroDropletPrism();
    this.dropletPrismMesh = heroSetup.dropletPrismMesh;
    this.dropletPrismMat = heroSetup.dropletPrismMat;
    this.innerCoreMesh = heroSetup.innerCoreMesh;
    this.innerCoreMat = heroSetup.innerCoreMat;
    this.meniscusMesh = heroSetup.meniscusMesh;
    this.meniscusMat = heroSetup.meniscusMat;
    this.microBubblesGroup = heroSetup.microBubblesGroup;
    this.internalRayMesh = heroSetup.internalRayMesh;
    this.internalRayMat = heroSetup.internalRayMat;
    this.impactFlareMesh = heroSetup.impactFlareMesh;
    this.impactFlareMat = heroSetup.impactFlareMat;
    this.scene.add(this.heroGroup);

    // 9. Pure White Incoming Beam + Exactly 7 Distinct Spectral Rainbow Beams
    const beamSetup = this.buildOpticalBeams();
    this.whiteBeamMesh = beamSetup.whiteBeamMesh;
    this.whiteBeamMat = beamSetup.whiteBeamMat;
    this.spectralBeams = beamSetup.spectralBeams;

    // Pre-warm shaders on hardware GPUs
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

  private buildVolumetricClouds(): void {
    const cloudConfigs = [
      // Central gathering storm canopy right above the droplet origin
      { x: 0.0, y: 4.35, z: -2.2, sx: 11.5, sy: 4.6, seed: 1.1, tint: 0x3b4899, speed: 0.07 },
      { x: -3.8, y: 4.1, z: -3.4, sx: 10.5, sy: 4.8, seed: 2.7, tint: 0x2462d4, speed: 0.055 },
      { x: 3.9, y: 4.25, z: -3.2, sx: 11.0, sy: 5.0, seed: 4.3, tint: 0x7c34c4, speed: -0.06 },
      { x: 5.6, y: 3.4, z: -4.5, sx: 10.0, sy: 4.4, seed: 6.1, tint: 0xc93b8b, speed: -0.045 },
      { x: -5.8, y: 3.3, z: -4.8, sx: 10.2, sy: 4.5, seed: 7.4, tint: 0x1d4ed8, speed: 0.05 },
      // Deep atmospheric mid-canopy banks
      { x: -1.4, y: 3.25, z: -5.6, sx: 13.5, sy: 5.2, seed: 9.2, tint: 0x4f35a6, speed: 0.04 },
      { x: 2.2, y: 3.1, z: -5.9, sx: 13.0, sy: 5.0, seed: 11.5, tint: 0x8b34b8, speed: -0.038 },
      // Soft foreground upper veil framing top corners
      { x: -4.5, y: 4.85, z: -0.6, sx: 8.2, sy: 3.3, seed: 13.3, tint: 0x2557b8, speed: 0.085 },
      { x: 4.5, y: 4.9, z: -0.7, sx: 8.4, sy: 3.4, seed: 15.8, tint: 0x7a2ca8, speed: -0.08 },
      // Subtle lower horizon mist banks (keep center unobstructed)
      { x: -4.8, y: -3.5, z: -6.2, sx: 11.5, sy: 3.8, seed: 18.2, tint: 0x1c316e, speed: 0.035 },
      { x: 4.8, y: -3.6, z: -6.4, sx: 11.5, sy: 3.8, seed: 21.6, tint: 0x3f1d69, speed: -0.035 },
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
      const z = -3.8;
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
      { x: -1.1, y: 6.1, seed: 1.7, color: 0xe6f0ff },
      { x: 1.5, y: 6.3, seed: 4.9, color: 0xdec8ff },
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
    // 1. Slender natural falling rain streaks
    const rainCount = 240;
    const rainGeo = new THREE.PlaneGeometry(0.015, 0.46);
    const rainMat = new THREE.MeshBasicMaterial({
      color: 0xa6c8ff,
      transparent: true,
      opacity: 0.34,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const rainMesh = new THREE.InstancedMesh(rainGeo, rainMat, rainCount);
    rainMesh.frustumCulled = false;
    rainMesh.renderOrder = -10;

    for (let i = 0; i < rainCount; i++) {
      // Deterministic pseudo-random distribution across full storm volume
      const s1 = Math.sin(i * 12.9898 + 1.2) * 43758.5453;
      const r1 = s1 - Math.floor(s1);
      const s2 = Math.sin(i * 78.233 + 3.7) * 43758.5453;
      const r2 = s2 - Math.floor(s2);
      const s3 = Math.sin(i * 41.123 + 7.9) * 43758.5453;
      const r3 = s3 - Math.floor(s3);

      const p: RainParticle = {
        x: (r1 - 0.5) * 18.0,
        y: (r2 - 0.5) * 13.0,
        z: -5.5 + r3 * 7.8,
        speed: 4.8 + r3 * 4.4,
        length: 0.65 + r2 * 0.9,
        opacity: 0.25 + r3 * 0.5,
      };
      this.rainParticles.push(p);

      // Subtle purple/blue/pink environmental reflection tint per rain streak
      const tint = new THREE.Color();
      if (p.x < -1.5) tint.setHex(0x7cb8ff);
      else if (p.x > 1.8) tint.setHex(0xc996ff);
      else tint.setHex(0xb8d4ff);
      rainMesh.setColorAt(i, tint);
    }
    if (rainMesh.instanceColor) rainMesh.instanceColor.needsUpdate = true;
    this.scene.add(rainMesh);

    // 2. Smaller glistening water droplets falling around the hero droplet
    const dropCount = 72;
    const dropGeo = new THREE.SphereGeometry(0.042, 10, 10);
    const microDropMat = new THREE.MeshPhysicalMaterial({
      color: 0xd8ecff,
      roughness: 0.06,
      metalness: 0.08,
      clearcoat: 1.0,
      clearcoatRoughness: 0.05,
      transparent: true,
      opacity: 0.72,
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

      // Keep an open halo directly around the hero center so smaller droplets frame it cleanly
      let x = (r1 - 0.5) * 11.0;
      if (Math.abs(x) < 1.15) x += x >= 0 ? 1.15 : -1.15;

      this.microDrops.push({
        x,
        y: (r2 - 0.5) * 11.0,
        z: -2.4 + r3 * 4.4,
        speed: 1.35 + r3 * 1.45,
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
    meniscusMesh: THREE.Mesh;
    meniscusMat: THREE.MeshPhysicalMaterial;
    microBubblesGroup: THREE.Group;
    internalRayMesh: THREE.Mesh;
    internalRayMat: THREE.ShaderMaterial;
    impactFlareMesh: THREE.Mesh;
    impactFlareMat: THREE.ShaderMaterial;
  } {
    // Part 1: Unified morphing water-droplet-to-crystal-prism outer optical shell
    const morphGeo = createWaterToPrismGeometry(20);
    const dropletPrismMat = createDropletPrismMaterial();
    const dropletPrismMesh = new THREE.Mesh(morphGeo, dropletPrismMat);
    dropletPrismMesh.renderOrder = 12;
    this.heroGroup.add(dropletPrismMesh);

    // Part 2: Inner refractive crystal chamber (blooms gently inside during crystallization & refraction)
    const innerGeo = createInnerCrystalCoreGeometry();
    const innerCoreMat = new THREE.MeshPhysicalMaterial({
      color: 0xdbeafe,
      emissive: new THREE.Color(0x60a5fa),
      emissiveIntensity: 0.0,
      roughness: 0.08,
      metalness: 0.1,
      clearcoat: 1.0,
      transparent: true,
      opacity: 0.0,
      depthWrite: false,
      envMapIntensity: 1.6,
    });
    const innerCoreMesh = new THREE.Mesh(innerGeo, innerCoreMat);
    innerCoreMesh.scale.setScalar(0.76);
    innerCoreMesh.renderOrder = 9;
    this.heroGroup.add(innerCoreMesh);

    // Part 3: Liquid meniscus filament connecting the gathering droplet to the storm cloud (Scene 1 -> 2)
    const meniscusPoints = [
      new THREE.Vector2(0.18, 0.0),
      new THREE.Vector2(0.08, 0.35),
      new THREE.Vector2(0.032, 0.85),
      new THREE.Vector2(0.018, 1.45),
      new THREE.Vector2(0.065, 2.15),
    ];
    const meniscusGeo = new THREE.LatheGeometry(meniscusPoints, 18);
    const meniscusMat = new THREE.MeshPhysicalMaterial({
      color: 0xcbe8ff,
      roughness: 0.05,
      metalness: 0.05,
      clearcoat: 1.0,
      transparent: true,
      opacity: 0.65,
      depthWrite: false,
      envMapIntensity: 1.7,
    });
    const meniscusMesh = new THREE.Mesh(meniscusGeo, meniscusMat);
    meniscusMesh.position.set(0, 0.88, 0);
    meniscusMesh.renderOrder = 11;
    this.heroGroup.add(meniscusMesh);

    // Part 4: Delicate internal micro-bubbles inside the liquid water droplet (fade out during crystallization)
    const microBubblesGroup = new THREE.Group();
    const bubbleGeo = new THREE.SphereGeometry(0.036, 10, 10);
    const bubbleMat = new THREE.MeshPhysicalMaterial({
      color: 0xe6f4ff,
      roughness: 0.04,
      metalness: 0.12,
      clearcoat: 1.0,
      transparent: true,
      opacity: 0.65,
      depthWrite: false,
    });
    const bubbleCoords: [number, number, number, number][] = [
      [-0.18, -0.15, 0.22, 1.1],
      [0.14, -0.26, 0.16, 0.85],
      [-0.06, -0.34, 0.25, 0.7],
      [0.22, -0.05, 0.12, 0.6],
      [-0.24, 0.06, 0.10, 0.55],
      [0.04, -0.18, -0.12, 0.75],
    ];
    for (const [bx, by, bz, bs] of bubbleCoords) {
      const b = new THREE.Mesh(bubbleGeo, bubbleMat);
      b.position.set(bx, by, bz);
      b.scale.setScalar(bs);
      b.renderOrder = 10;
      microBubblesGroup.add(b);
    }
    this.heroGroup.add(microBubblesGroup);

    // Part 5: Internal refracted white-light ray passing inside the crystal glass (Scene 4-6)
    const internalRayGeo = new THREE.PlaneGeometry(1.18, 0.24);
    const internalRayMat = createLightBeamMaterial(new THREE.Color(0xffffff), true);
    const internalRayMesh = new THREE.Mesh(internalRayGeo, internalRayMat);
    internalRayMesh.position.set(0.02, -0.03, 0.04);
    internalRayMesh.rotation.z = 0.06;
    internalRayMesh.renderOrder = 13;
    this.heroGroup.add(internalRayMesh);

    // Part 6: Optical impact flash & entry gleam on the left refractive crystal face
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
      meniscusMesh,
      meniscusMat,
      microBubblesGroup,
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
    // 1. Incoming Pure White Light Beam (origin at UV x=0, tip at UV x=1)
    const whiteBeamGeo = new THREE.PlaneGeometry(1, 0.34);
    // Shift geometry so local X=0 is beam start and X=1 is beam end
    whiteBeamGeo.translate(0.5, 0, 0);
    const whiteBeamMat = createLightBeamMaterial(new THREE.Color(0xffffff), true);
    const whiteBeamMesh = new THREE.Mesh(whiteBeamGeo, whiteBeamMat);
    whiteBeamMesh.renderOrder = 14;
    this.scene.add(whiteBeamMesh);

    // 2. Exactly 7 Distinct Spectral Rainbow Beams (P-R-I-S-M-A-I)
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
    cloudY: number;
    prismX: number;
    prismY: number;
    prismScale: number;
    whiteOriginX: number;
    whiteOriginY: number;
    rainbowLength: number;
    camZStart: number;
    camZMid: number;
    camZEnd: number;
    camYEnd: number;
  } {
    if (this.isMobile) {
      // Vertically recomposed mobile layout: prism sits upper-center, white enters upper-left,
      // 7 spectral rays fan downward-right so all 7 colors stay cleanly visible with zero overflow
      return {
        cloudY: 4.15,
        prismX: -0.35,
        prismY: 1.48,
        prismScale: 0.92,
        whiteOriginX: -5.4,
        whiteOriginY: 3.65,
        rainbowLength: 6.2,
        camZStart: 11.4,
        camZMid: 9.8,
        camZEnd: 10.6,
        camYEnd: 0.25,
      };
    }

    // Desktop wide cinematic framing: prism sits slightly left-of-center & slightly above horizon
    // so wide rainbow beams sweep across right two-thirds and PRISM AI lockup sits gracefully below
    return {
      cloudY: 3.45,
      prismX: -1.55,
      prismY: 0.72,
      prismScale: 1.05,
      whiteOriginX: -11.6,
      whiteOriginY: -0.78,
      rainbowLength: 11.4,
      camZStart: 9.4,
      camZMid: 7.75,
      camZEnd: 8.35,
      camYEnd: 0.12,
    };
  }

  private computeLightningIntensity(t: number): { intensity: number; posX: number; posY: number; activeBolt: number } {
    if (this.reducedMotion) {
      return { intensity: 0, posX: 0.45, posY: 0.8, activeBolt: -1 };
    }

    // Subtle natural double-flicker storm lightning pulses in Scenes 1 & 2
    const pulse = (center: number, width: number, amp: number) => {
      const d = (t - center) / width;
      return Math.exp(-d * d) * amp;
    };

    const strike1 = pulse(0.95, 0.08, 0.85) + pulse(1.12, 0.055, 0.55);
    const strike2 = pulse(2.25, 0.09, 0.92) + pulse(2.42, 0.06, 0.62);
    const strike3 = pulse(4.15, 0.10, 0.42);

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
    // Freeze subtle motion cleanly once complete (t >= 15s)
    const settled = t >= TIMELINE.COMPLETE;
    const animT = Math.min(t, TIMELINE.COMPLETE);

    // 1. Lightning & Volumetric Clouds
    const lightning = this.computeLightningIntensity(animT);
    this.lightningLight.intensity = lightning.intensity * 6.5;

    for (let i = 0; i < this.lightningLines.length; i++) {
      const mat = this.lightningLines[i].material as THREE.LineBasicMaterial;
      mat.opacity = lightning.activeBolt === i ? lightning.intensity * 0.88 : 0;
    }

    this.backdropMaterial.uniforms.uTime.value = animT;
    this.backdropMaterial.uniforms.uLightning.value = lightning.intensity;
    this.backdropMaterial.uniforms.uLightningPos.value.set(lightning.posX, lightning.posY);

    for (const c of this.cloudPuffs) {
      c.material.uniforms.uTime.value = animT;
      c.material.uniforms.uLightning.value = lightning.intensity * 0.85;
      c.mesh.position.x = c.baseX + Math.sin(animT * 0.22 + c.baseZ) * 0.38 + animT * c.driftSpeed;
      // Gently clear central clouds slightly once brand reveal arrives
      const revealDim = 1.0 - smoothstep(12.2, 14.8, animT) * 0.16;
      c.material.uniforms.uOpacity.value = 0.72 * revealDim;
    }

    // 2. Hero Water Droplet -> Crystal Prism Position, Scale & Continuous Morph
    const gatherProgress = easeOutCubic(
      clamp01((animT - TIMELINE.DROPLET_GATHER_START) / (TIMELINE.SCENE1_END - TIMELINE.DROPLET_GATHER_START)),
    );
    const fallProgress = easeInOutQuart(
      clamp01((animT - TIMELINE.SCENE2_START) / (TIMELINE.SCENE2_END - TIMELINE.SCENE2_START)),
    );

    // Smoothly shift horizontally from center-cloud (x=0) during fall to optical anchor (prismX)
    const dropStartX = this.isMobile ? anchors.prismX : -0.45;
    const heroX = THREE.MathUtils.lerp(dropStartX, anchors.prismX, smoothstep(3.1, 5.2, animT));
    // Vertical descent: gathers under cloud, falls in slow motion 3-5s, stops dead-steady at prismY
    const gatherHangY = anchors.cloudY - 0.38 - gatherProgress * 0.42;
    const heroY = THREE.MathUtils.lerp(gatherHangY, anchors.prismY, fallProgress);

    // Subtle buoyant micro-hover ONLY during 5.0-5.4s settling, completely rock-steady during morph & beams
    const settleBounce =
      animT >= 4.7 && animT <= 5.7
        ? Math.sin((animT - 4.7) * Math.PI * 2.0) * 0.045 * (1.0 - smoothstep(5.0, 5.7, animT))
        : 0;

    this.heroGroup.position.set(heroX, heroY + settleBounce, 0);

    // Scale grows organically while gathering under cloud (0.85-3.0s), then holds crisp scale
    const heroScale =
      animT < TIMELINE.DROPLET_GATHER_START
        ? 0.001
        : THREE.MathUtils.lerp(0.12, anchors.prismScale, smoothstep(0.85, 2.85, animT));
    this.heroGroup.scale.setScalar(heroScale);

    // CRITICAL SCENE 3 (5.0s - 8.0s): EXPLICIT CONTINUOUS WATER -> CRYSTAL TRANSFORMATION
    const morphProgress = smootherstep(5.25, 7.85, animT);

    // Teardrop elongates while hanging & falling, rounds gently into sphere at 4.7-5.3s before morphing
    const teardropFactor =
      animT < 3.0
        ? 1.0
        : THREE.MathUtils.lerp(1.0, 0.12, smoothstep(4.35, 5.25, animT)) * (1.0 - morphProgress);

    // Hydrodynamic liquid wobble fades completely to crystal stillness as morph completes
    const wobbleStrength =
      (0.35 + smoothstep(2.9, 3.4, animT) * 0.65 - smoothstep(4.6, 5.5, animT) * 0.65) *
      (1.0 - smoothstep(5.1, 6.8, animT));

    // Magical white-blue energy develops inside the water droplet (5.0s - 8.0s)
    const crystalEnergy =
      smoothstep(5.0, 5.75, animT) * (1.0 - smoothstep(7.35, 8.35, animT));

    // Geometric facet lines trace visibly across the droplet as triangular facets form (5.15s - 7.95s)
    const facetLines =
      smoothstep(5.15, 5.9, animT) * (1.0 - smoothstep(7.3, 8.2, animT));

    // Internal rainbow reflections emerge gradually inside the newly formed crystal (6.3s - 10.5s)
    const dispersion =
      smoothstep(6.25, 8.0, animT) * 0.55 + smoothstep(8.85, 10.4, animT) * 0.45;

    // White beam impact flash & internal refraction charge
    const beamCharge = smoothstep(TIMELINE.WHITE_BEAM_HIT, 9.65, animT);
    const impactFlash =
      smoothstep(TIMELINE.WHITE_BEAM_HIT - 0.08, TIMELINE.WHITE_BEAM_HIT + 0.14, animT) *
      (1.0 - smoothstep(TIMELINE.WHITE_BEAM_HIT + 0.18, 9.85, animT));

    // Update droplet-prism shader uniforms
    const u = this.dropletPrismMat.uniforms;
    u.uTime.value = animT;
    u.uMorph.value = morphProgress;
    u.uTeardrop.value = teardropFactor;
    u.uWobble.value = wobbleStrength;
    u.uCrystalEnergy.value = crystalEnergy;
    u.uFacetLines.value = facetLines;
    u.uDispersion.value = dispersion;
    u.uBeamCharge.value = beamCharge;
    u.uImpactFlash.value = impactFlash;
    u.uLightning.value = lightning.intensity;
    u.uAlpha.value = smoothstep(0.85, 1.45, animT);

    // Subtle rotation: gentle natural liquid turn while falling -> iconic 3D crystal showcase yaw
    const targetRotY = this.isMobile ? 0.18 : 0.24;
    const targetRotX = this.isMobile ? -0.04 : -0.05;
    this.heroGroup.rotation.y = THREE.MathUtils.lerp(
      Math.sin(animT * 0.9) * 0.12,
      targetRotY,
      smoothstep(4.8, 7.8, animT),
    );
    this.heroGroup.rotation.x = THREE.MathUtils.lerp(0.02, targetRotX, smoothstep(5.0, 7.8, animT));

    // Meniscus water neck connecting droplet to cloud (stretches & pinches off right at 3.0s)
    const meniscusVisible = animT >= 0.85 && animT < 3.35;
    this.meniscusMesh.visible = meniscusVisible;
    if (meniscusVisible) {
      const pinch = smoothstep(2.72, 3.22, animT);
      this.meniscusMat.opacity = (1.0 - pinch) * 0.62 * smoothstep(0.85, 1.4, animT);
      this.meniscusMesh.scale.set(1.0 - pinch * 0.82, 0.7 + gatherProgress * 0.65, 1.0 - pinch * 0.82);
    }

    // Internal liquid micro-bubbles visible in water droplet, fading as crystal solidifies
    const bubblesOpacity = smoothstep(1.2, 2.2, animT) * (1.0 - smoothstep(5.2, 6.6, animT));
    this.microBubblesGroup.visible = bubblesOpacity > 0.01;
    if (this.microBubblesGroup.visible) {
      this.microBubblesGroup.rotation.y = animT * 0.35;
      for (const child of this.microBubblesGroup.children) {
        const m = (child as THREE.Mesh).material as THREE.MeshPhysicalMaterial;
        m.opacity = bubblesOpacity * 0.68;
      }
    }

    // Inner crystal core chamber glows during crystallization & refraction
    const coreVisible = animT >= 5.0;
    this.innerCoreMesh.visible = coreVisible;
    if (coreVisible) {
      const coreScale = THREE.MathUtils.lerp(0.28, 0.72, morphProgress);
      this.innerCoreMesh.scale.setScalar(coreScale);
      this.innerCoreMat.opacity = clamp01(crystalEnergy * 0.42 + beamCharge * 0.24);
      this.innerCoreMat.emissiveIntensity = crystalEnergy * 1.45 + impactFlash * 1.8 + beamCharge * 0.45;
    }

    // Internal refraction light shaft inside the prism glass (8.88s - 15s)
    const internalRayProgress = easeOutCubic(clamp01((animT - TIMELINE.WHITE_BEAM_HIT) / 0.85));
    this.internalRayMesh.visible = internalRayProgress > 0.005;
    this.internalRayMat.uniforms.uTime.value = animT;
    this.internalRayMat.uniforms.uProgress.value = internalRayProgress;
    this.internalRayMat.uniforms.uIntensity.value = 0.82 + impactFlash * 0.65;

    // Optical impact flare at left crystal entry facet
    const flareStrength = impactFlash * 1.35 + beamCharge * 0.42;
    this.impactFlareMesh.visible = flareStrength > 0.01;
    this.impactFlareMat.uniforms.uIntensity.value = flareStrength;
    const flareScale = 0.85 + impactFlash * 0.65;
    this.impactFlareMesh.scale.setScalar(flareScale);

    // 3. Camera Choreography (slow push-in during Scene 1, smooth follow in Scene 2, poised framing in Scenes 3-6)
    const camZ =
      animT < 5.0
        ? THREE.MathUtils.lerp(anchors.camZStart, anchors.camZMid, smoothstep(0.0, 5.0, animT))
        : THREE.MathUtils.lerp(anchors.camZMid, anchors.camZEnd, smoothstep(10.2, 14.5, animT));

    const camFollowY = THREE.MathUtils.lerp(
      anchors.cloudY - 0.65,
      anchors.prismY,
      smoothstep(2.7, 5.2, animT),
    );
    const camY = THREE.MathUtils.lerp(camFollowY, anchors.camYEnd, smoothstep(10.0, 14.2, animT));
    const camX = THREE.MathUtils.lerp(
      this.isMobile ? 0 : -0.25,
      this.isMobile ? 0.08 : 0.25,
      smoothstep(8.2, 13.8, animT),
    );

    this.camera.position.set(camX, camY, camZ);
    const lookX = THREE.MathUtils.lerp(heroX * 0.4, this.isMobile ? 0.05 : 0.35, smoothstep(8.5, 13.8, animT));
    const lookY = THREE.MathUtils.lerp(
      THREE.MathUtils.lerp(anchors.cloudY - 0.75, anchors.prismY, smoothstep(2.8, 5.1, animT)),
      anchors.camYEnd,
      smoothstep(10.0, 14.2, animT),
    );
    this.camera.lookAt(lookX, lookY, 0);
    this.camera.updateMatrixWorld();

    // Update backdrop prism atmospheric aura UV
    _vPrismProj.set(heroX, heroY, 0).project(this.camera);
    this.backdropMaterial.uniforms.uPrismUv.value.set(
      _vPrismProj.x * 0.5 + 0.5,
      _vPrismProj.y * 0.5 + 0.5,
    );
    this.backdropMaterial.uniforms.uPrismGlow.value =
      crystalEnergy * 0.85 + beamCharge * 0.75 + impactFlash * 0.65;

    // 4. Scene 4: Pure White Light Beam Entering From Left (8.0s - 10.0s+)
    const whiteProgress = easeOutCubic(
      clamp01((animT - TIMELINE.SCENE4_START) / (TIMELINE.WHITE_BEAM_HIT - TIMELINE.SCENE4_START)),
    );
    this.whiteBeamMesh.visible = whiteProgress > 0.002;
    if (this.whiteBeamMesh.visible) {
      // Exact left facet impact point in world space
      const entryWorldX = heroX - 0.54 * anchors.prismScale;
      const entryWorldY = heroY + (this.isMobile ? 0.08 : 0.02) * anchors.prismScale;
      const dx = entryWorldX - anchors.whiteOriginX;
      const dy = entryWorldY - anchors.whiteOriginY;
      const len = Math.hypot(dx, dy);
      const angle = Math.atan2(dy, dx);

      this.whiteBeamMesh.position.set(anchors.whiteOriginX, anchors.whiteOriginY, 0.05);
      this.whiteBeamMesh.rotation.set(0, 0, angle);
      this.whiteBeamMesh.scale.set(len, this.isMobile ? 0.82 : 1.0, 1);

      this.whiteBeamMat.uniforms.uTime.value = animT;
      this.whiteBeamMat.uniforms.uProgress.value = whiteProgress;
      this.whiteBeamMat.uniforms.uIntensity.value = 1.05 + impactFlash * 0.35;
    }

    // 5. Scene 5: Exactly 7 Distinct Rainbow-Coloured Light Beams (10.0s - 13.0s+)
    for (let i = 0; i < this.spectralBeams.length; i++) {
      const entry = this.spectralBeams[i];
      const spec = SPECTRAL_LETTERS[i];

      // Smooth sequential fan-out beginning at 9.85s -> fully extended by ~11.2s
      const startOffset = 9.82 + i * 0.06;
      const beamProg = easeOutCubic(clamp01((animT - startOffset) / 1.05));
      entry.mesh.visible = beamProg > 0.002;

      const angleDeg = this.isMobile ? spec.mobileAngleDeg : spec.desktopAngleDeg;
      const angleRad = THREE.MathUtils.degToRad(angleDeg);

      // Exit point along the crystal prism's right dispersive facet
      const exitWorldX = heroX + (0.48 - Math.abs(spec.exitOffset) * 0.22) * anchors.prismScale;
      const exitWorldY = heroY + spec.exitOffset * 0.92 * anchors.prismScale;

      entry.mesh.position.set(exitWorldX, exitWorldY, 0.03 - i * 0.004);
      entry.mesh.rotation.set(0, 0, angleRad);
      entry.mesh.scale.set(anchors.rainbowLength, this.isMobile ? 0.72 : 1.0, 1);

      entry.material.uniforms.uTime.value = animT;
      entry.material.uniforms.uProgress.value = beamProg;
      entry.material.uniforms.uIntensity.value = 0.96;

      // Project exact 3D beam trajectory points to 2D screen coordinates for the 7 DOM letters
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

    // 6. Update Natural Rain & Smaller Falling Droplets
    const rainDensity = 1.0 - smoothstep(8.2, 13.8, animT) * 0.62;
    this.rainMat.opacity = (0.32 + lightning.intensity * 0.16) * rainDensity;
    this.microDropMat.opacity = (0.72 + lightning.intensity * 0.15) * (1.0 - smoothstep(8.5, 13.5, animT) * 0.55);

    const stepDt = settled || this.reducedMotion ? 0 : Math.min(dt, 0.05);
    // Slow-motion rain feel during Scenes 2 & 3 so the hero droplet commands attention
    const rainTimeScale = THREE.MathUtils.lerp(
      1.0,
      0.42,
      smoothstep(2.8, 4.2, animT) * (1.0 - smoothstep(7.8, 9.2, animT)),
    );

    for (let i = 0; i < this.rainParticles.length; i++) {
      const p = this.rainParticles[i];
      p.y -= p.speed * stepDt * rainTimeScale;
      p.x -= 0.45 * stepDt * rainTimeScale; // subtle natural wind slant
      if (p.y < -6.5) {
        p.y = 6.5;
        p.x = ((p.x + 9.0) % 18.0) - 9.0;
      }

      _dummy.position.set(p.x, p.y, p.z);
      _dummy.rotation.set(0, 0, -0.075);
      _dummy.scale.set(1, p.length, 1);
      _dummy.updateMatrix();
      this.rainMesh.setMatrixAt(i, _dummy.matrix);
    }
    this.rainMesh.instanceMatrix.needsUpdate = true;

    for (let i = 0; i < this.microDrops.length; i++) {
      const d = this.microDrops[i];
      d.y -= d.speed * stepDt * (rainTimeScale * 0.85);
      if (d.y < -5.5) {
        d.y = 5.5;
      }
      const swayX = Math.sin(animT * 0.9 + d.driftPhase) * 0.06;
      _dummy.position.set(d.x + swayX, d.y, d.z);
      _dummy.rotation.set(0, 0, 0);
      _dummy.scale.set(d.scale * 0.85, d.scale * 1.28, d.scale * 0.85);
      _dummy.updateMatrix();
      this.microDropMesh.setMatrixAt(i, _dummy.matrix);
    }
    this.microDropMesh.instanceMatrix.needsUpdate = true;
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

    // Scene 6 rule: Stop the main animation once complete while keeping everything visible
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

// Prevent unused helper warning for orientation vectors if needed later
void _vAxisZ;
void _vAxisX;
void _quat;
