import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import {
  BeamScreenTrack,
  SPECTRAL_LETTERS,
  SceneHUDFrame,
  TIMELINE,
  clamp01,
  easeInOutCubic,
  easeOutCubic,
  smootherstep,
  smoothstep,
} from './constants';
import {
  createIdenticalRaindropGeometry,
  createInnerGlassCoreGeometry,
  createWaterToPrismGeometry,
} from './morphGeometry';
import {
  createDropletPrismMaterial,
  createIdenticalRaindropMaterial,
  createLightDustMaterial,
  createMeniscusPortalMaterial,
  createMonsoonBackdropMaterial,
  createMonsoonCloudPuffMaterial,
  createOpticalBeamMaterial,
  createRainStreakMaterial,
  type ShaderQualityMode,
} from './shaders';

// Reusable module-scope math helpers (zero GC in render loop)
const _dummy = new THREE.Object3D();
const _vStart = new THREE.Vector3();
const _vMid = new THREE.Vector3();
const _vFar = new THREE.Vector3();
const _vPrismProj = new THREE.Vector3();
const _vDir = new THREE.Vector3();

interface RainStreak {
  x: number;
  y: number;
  z: number;
  speed: number;
  length: number;
  slant: number;
}

interface BackgroundDrop {
  x: number;
  y: number;
  z: number;
  speed: number;
}

interface CloudLayerEntry {
  mesh: THREE.Mesh;
  material: THREE.ShaderMaterial;
  baseX: number;
  baseY: number;
  baseZ: number;
  driftSpeed: number;
  baseOpacity: number;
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
  quality?: ShaderQualityMode;
  onFrame: (frame: SceneHUDFrame) => void;
  onContextLost?: () => void;
  onPerformanceDegrade?: () => void;
}

export class PrismSceneEngine {
  private container: HTMLElement;
  private onFrame: (frame: SceneHUDFrame) => void;
  private onContextLost?: () => void;
  private onPerformanceDegrade?: () => void;
  private reducedMotion: boolean;
  private isSoftwareGl: boolean;
  private qualityMode: ShaderQualityMode;

  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private envRT: THREE.WebGLRenderTarget | null = null;

  // Natural volumetric monsoon atmosphere
  private backdropMaterial: THREE.ShaderMaterial;
  private backdropMesh: THREE.Mesh;
  private cloudPuffs: CloudLayerEntry[] = [];

  private rainMesh: THREE.InstancedMesh;
  private rainParticles: RainStreak[] = [];
  private rainMat: THREE.ShaderMaterial;

  private bgDropMesh: THREE.InstancedMesh;
  private bgDrops: BackgroundDrop[] = [];
  private bgDropMat: THREE.ShaderMaterial;

  // Camera-attached silky optical water meniscus refraction lens (Scene 3 entry)
  private meniscusPortalMesh: THREE.Mesh;
  private meniscusPortalMat: THREE.ShaderMaterial;

  // Single continuous Hero Raindrop -> Triangular Optical Glass Prism (composite 3-part assembly)
  private heroGroup: THREE.Group;
  private dropletPrismMesh: THREE.Mesh;
  private dropletPrismMat: THREE.ShaderMaterial;
  private innerGlassMesh: THREE.Mesh;
  private innerGlassMat: THREE.MeshStandardMaterial | THREE.MeshPhysicalMaterial;
  private internalRayMesh: THREE.Mesh;
  private internalRayMat: THREE.ShaderMaterial;

  // Optical Beams (pure white incoming beam + 7 spectral beams + sunlit dust motes)
  private whiteBeamMesh: THREE.Mesh;
  private whiteBeamMat: THREE.ShaderMaterial;
  private spectralBeams: SpectralBeamEntry[] = [];
  private dustPoints: THREE.Points;
  private dustMat: THREE.ShaderMaterial;

  // Timeline & playback state
  private timelineTime = 0;
  private ambientTime = 0;
  private postCompleteElapsed = 0;
  private slowFrameStreak = 0;
  private performanceDegraded = false;
  private lastTimestamp = 0;
  private isRunning = false;
  private isDisposed = false;
  private frameId = 0;
  private isMobile = false;
  private viewportW = 1440;
  private viewportH = 900;

  // Smooth damped camera state for ultra-fluid transitions
  private smoothCamX = 0;
  private smoothCamY = 0;
  private smoothCamZ = 11.4;
  private smoothLookX = 0;
  private smoothLookY = 1.6;
  private smoothFov = 42;
  private cameraInitialized = false;
  private lastWhiteWave = -0.25;
  private lastPrismPulse = 0;

  private beamTracks: BeamScreenTrack[] = SPECTRAL_LETTERS.map(() => ({
    startX: 0,
    startY: 0,
    midX: 0,
    midY: 0,
    farX: 0,
    farY: 0,
  }));

  private handleResizeBound: () => void;
  private handleVisibilityChangeBound: () => void;
  private handleContextLostBound: (e: Event) => void;
  private handleContextRestoredBound: () => void;

  constructor(options: PrismEngineOptions) {
    this.container = options.container;
    this.reducedMotion = options.reducedMotion;
    this.onFrame = options.onFrame;
    this.onContextLost = options.onContextLost;
    this.onPerformanceDegrade = options.onPerformanceDegrade;
    this.isSoftwareGl = detectSoftwareWebGL();

    this.viewportW = Math.max(1, this.container.clientWidth || window.innerWidth);
    this.viewportH = Math.max(1, this.container.clientHeight || window.innerHeight);
    this.isMobile = this.viewportW < 768;
    this.qualityMode = this.isSoftwareGl
      ? 'optimized'
      : (options.quality ?? (this.isMobile ? 'optimized' : 'high'));

    // 1. WebGL renderer tuned per quality tier (mobile caps DPR & disables MSAA)
    this.renderer = new THREE.WebGLRenderer({
      antialias: this.qualityMode === 'high' && !this.isSoftwareGl,
      powerPreference: this.qualityMode === 'optimized' ? 'default' : 'high-performance',
      alpha: false,
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.1;
    const pixelRatio = this.getTargetPixelRatio();
    this.renderer.setPixelRatio(pixelRatio);
    this.renderer.setSize(this.viewportW, this.viewportH);
    this.renderer.shadowMap.enabled = false;
    this.renderer.setClearColor(0x060708, 1);

    const canvas = this.renderer.domElement;
    canvas.style.display = 'block';
    canvas.style.width = '100%';
    canvas.style.height = '100%';
    this.container.appendChild(canvas);

    // 2. Scene, Camera (macro near=0.02), natural atmospheric fog & RoomEnvironment (desktop high tier)
    this.scene = new THREE.Scene();
    this.scene.fog = new THREE.FogExp2(0x08090c, 0.022);

    this.camera = new THREE.PerspectiveCamera(
      this.isMobile ? 54 : 42,
      this.viewportW / this.viewportH,
      0.02,
      140,
    );
    this.scene.add(this.camera);

    if (this.qualityMode === 'high' && !this.isSoftwareGl) {
      const pmremGenerator = new THREE.PMREMGenerator(this.renderer);
      const roomEnv = new RoomEnvironment();
      this.envRT = pmremGenerator.fromScene(roomEnv, 0.04);
      this.scene.environment = this.envRT.texture;
      roomEnv.dispose();
      pmremGenerator.dispose();
    }

    // 3. Natural Overcast Daylight & Studio Neutral 3-Point Lighting
    const overcastHemi = new THREE.HemisphereLight(0xe4e8ec, 0x16181b, 1.35);
    this.scene.add(overcastHemi);

    const keyLight = new THREE.DirectionalLight(0xf6f8fa, 1.9);
    keyLight.position.set(-4.5, 6.5, 6.0);
    this.scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0xd4dae0, 1.2);
    rimLight.position.set(5.5, 3.2, -3.5);
    this.scene.add(rimLight);

    // 4. Sculpted Volumetric Monsoon Sky Backdrop
    this.backdropMaterial = createMonsoonBackdropMaterial(this.qualityMode);
    this.backdropMaterial.uniforms.uResolution.value.set(this.viewportW, this.viewportH);
    const backdropGeo = new THREE.PlaneGeometry(2, 2);
    this.backdropMesh = new THREE.Mesh(backdropGeo, this.backdropMaterial);
    this.backdropMesh.frustumCulled = false;
    this.backdropMesh.renderOrder = -100;
    this.scene.add(this.backdropMesh);

    // 5. Layered 3D Monsoon Storm Clouds & Parallax Mist
    this.buildMonsoonClouds();

    // 6. Feathered Atmospheric Rain Streaks & Organic Identical Liquid-Glass Raindrops
    const rainSetup = this.buildRainSystem();
    this.rainMesh = rainSetup.rainMesh;
    this.rainMat = rainSetup.rainMat;
    this.bgDropMesh = rainSetup.bgDropMesh;
    this.bgDropMat = rainSetup.bgDropMat;

    // 7. Camera-Attached Optical Meniscus Refraction Lens
    this.meniscusPortalMat = createMeniscusPortalMaterial();
    const portalGeo = new THREE.PlaneGeometry(0.45, 0.45);
    this.meniscusPortalMesh = new THREE.Mesh(portalGeo, this.meniscusPortalMat);
    this.meniscusPortalMesh.position.set(0, 0, -0.14);
    this.meniscusPortalMesh.renderOrder = 30;
    this.meniscusPortalMesh.frustumCulled = false;
    this.camera.add(this.meniscusPortalMesh);
    this.updatePortalPlaneSize();

    // 8. Hero Raindrop -> Triangular Optical Glass Prism (composite 3-part assembly)
    this.heroGroup = new THREE.Group();
    const heroSetup = this.buildHeroDropletPrism();
    this.dropletPrismMesh = heroSetup.dropletPrismMesh;
    this.dropletPrismMat = heroSetup.dropletPrismMat;
    this.innerGlassMesh = heroSetup.innerGlassMesh;
    this.innerGlassMat = heroSetup.innerGlassMat;
    this.internalRayMesh = heroSetup.internalRayMesh;
    this.internalRayMat = heroSetup.internalRayMat;
    this.scene.add(this.heroGroup);

    // 9. Volumetric Optical Beams + Floating Sunlit Dust Motes
    const beamSetup = this.buildOpticalBeams(pixelRatio);
    this.whiteBeamMesh = beamSetup.whiteBeamMesh;
    this.whiteBeamMat = beamSetup.whiteBeamMat;
    this.spectralBeams = beamSetup.spectralBeams;
    this.dustPoints = beamSetup.dustPoints;
    this.dustMat = beamSetup.dustMat;

    if (!this.isSoftwareGl) {
      this.renderer.compile(this.scene, this.camera);
    }

    this.handleResizeBound = this.handleResize.bind(this);
    this.handleVisibilityChangeBound = this.handleVisibilityChange.bind(this);
    this.handleContextLostBound = (e: Event) => {
      e.preventDefault();
      this.stopLoop();
      this.onContextLost?.();
    };
    this.handleContextRestoredBound = () => {
      this.renderAtTime(this.timelineTime);
      if (!this.reducedMotion && this.timelineTime < TIMELINE.COMPLETE) {
        this.startLoop();
      }
    };

    window.addEventListener('resize', this.handleResizeBound);
    document.addEventListener('visibilitychange', this.handleVisibilityChangeBound);
    canvas.addEventListener('webglcontextlost', this.handleContextLostBound, false);
    canvas.addEventListener('webglcontextrestored', this.handleContextRestoredBound, false);

    if (this.reducedMotion) {
      this.timelineTime = TIMELINE.COMPLETE;
      this.ambientTime = TIMELINE.COMPLETE;
      this.updateScene(this.timelineTime, 0, true);
      this.renderer.render(this.scene, this.camera);
      this.emitHUDFrame();
    } else {
      this.timelineTime = 0;
      this.ambientTime = 0;
      this.updateScene(0, 0, true);
      this.renderer.render(this.scene, this.camera);
      this.emitHUDFrame();
      if (!document.hidden) {
        this.startLoop();
      }
    }
  }

  private getTargetPixelRatio(): number {
    if (this.isSoftwareGl) return 0.7;
    const raw = window.devicePixelRatio || 1;
    return this.qualityMode === 'optimized' ? Math.min(raw, 1.25) : Math.min(raw, 2);
  }

  private updatePortalPlaneSize(): void {
    const dist = 0.14;
    const vFov = THREE.MathUtils.degToRad(this.camera.fov);
    const height = 2 * Math.tan(vFov / 2) * dist * 1.18;
    const width = height * this.camera.aspect;
    this.meniscusPortalMesh.scale.set(width / 0.45, height / 0.45, 1);
  }

  private buildMonsoonClouds(): void {
    const allCloudConfigs = [
      // Primary cumulonimbus canopy
      { x: -0.4, y: 4.1, z: -2.8, sx: 14.2, sy: 5.6, seed: 1.1, brightness: 0.78, speed: 0.065, opacity: 0.72 },
      { x: -4.8, y: 3.7, z: -4.2, sx: 13.0, sy: 5.4, seed: 2.7, brightness: 0.64, speed: 0.052, opacity: 0.68 },
      { x: 4.8, y: 3.8, z: -4.0, sx: 13.4, sy: 5.5, seed: 4.3, brightness: 0.60, speed: -0.058, opacity: 0.68 },
      { x: -1.8, y: 2.8, z: -6.8, sx: 17.5, sy: 6.4, seed: 9.2, brightness: 0.48, speed: 0.036, opacity: 0.64 },
      { x: 2.6, y: 2.7, z: -7.1, sx: 16.8, sy: 6.2, seed: 11.5, brightness: 0.44, speed: -0.034, opacity: 0.62 },
      // Mid-horizon enveloping storm mist banks
      { x: -5.6, y: 0.6, z: -5.8, sx: 13.2, sy: 5.2, seed: 6.1, brightness: 0.46, speed: 0.044, opacity: 0.46 },
      { x: 5.8, y: 0.4, z: -5.6, sx: 13.2, sy: 5.2, seed: 7.4, brightness: 0.44, speed: -0.042, opacity: 0.46 },
      { x: 0.2, y: -1.4, z: -7.4, sx: 18.0, sy: 5.6, seed: 16.4, brightness: 0.34, speed: 0.025, opacity: 0.38 },
      // Near-camera passing storm mist wisps
      { x: -3.2, y: 2.4, z: 3.2, sx: 7.4, sy: 3.4, seed: 13.3, brightness: 0.54, speed: 0.11, opacity: 0.24 },
      { x: 3.4, y: 1.9, z: 4.0, sx: 7.2, sy: 3.2, seed: 15.8, brightness: 0.50, speed: -0.10, opacity: 0.22 },
    ];

    // Mobile/optimized mode renders 3 primary depth clouds to cut fragment overdraw by 70%
    const cloudConfigs =
      this.qualityMode === 'optimized'
        ? [allCloudConfigs[0], allCloudConfigs[2], allCloudConfigs[5]]
        : allCloudConfigs;

    const planeGeo = new THREE.PlaneGeometry(1, 1);
    for (const cfg of cloudConfigs) {
      const mat = createMonsoonCloudPuffMaterial(cfg.seed, cfg.brightness, this.qualityMode);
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
        baseOpacity: cfg.opacity,
      });
    }
  }

  private buildRainSystem(): {
    rainMesh: THREE.InstancedMesh;
    rainMat: THREE.ShaderMaterial;
    bgDropMesh: THREE.InstancedMesh;
    bgDropMat: THREE.ShaderMaterial;
  } {
    const rainCount = this.qualityMode === 'optimized' ? 28 : 110;
    const rainGeo = new THREE.PlaneGeometry(0.016, 0.62);
    const rainMat = createRainStreakMaterial();
    const rainMesh = new THREE.InstancedMesh(rainGeo, rainMat, rainCount);
    rainMesh.frustumCulled = false;
    rainMesh.renderOrder = -12;

    for (let i = 0; i < rainCount; i++) {
      const r1 = (Math.sin(i * 12.9898 + 1.2) * 43758.5453) % 1;
      const u1 = r1 < 0 ? r1 + 1 : r1;
      const r2 = (Math.sin(i * 78.233 + 3.7) * 43758.5453) % 1;
      const u2 = r2 < 0 ? r2 + 1 : r2;
      const r3 = (Math.sin(i * 41.123 + 7.9) * 43758.5453) % 1;
      const u3 = r3 < 0 ? r3 + 1 : r3;

      this.rainParticles.push({
        x: (u1 - 0.5) * 20.0,
        y: (u2 - 0.5) * 13.0,
        z: -6.2 + u3 * 5.2,
        speed: 6.2 + u3 * 2.4,
        length: 0.72 + u3 * 0.55,
        slant: -0.055,
      });
    }
    this.scene.add(rainMesh);

    const dropCount = this.qualityMode === 'optimized' ? 24 : 96;
    const dropGeo = createIdenticalRaindropGeometry(0.088);
    const bgDropMat = createIdenticalRaindropMaterial();
    const bgDropMesh = new THREE.InstancedMesh(dropGeo, bgDropMat, dropCount);
    bgDropMesh.frustumCulled = false;
    bgDropMesh.renderOrder = 2;

    const goldenAngle = 2.39996323;
    for (let i = 0; i < dropCount; i++) {
      // Natural organic phyllotaxis/Fibonacci cylinder volume — ZERO artificial rectangular grid!
      const frac = (i + 0.5) / dropCount;
      const angle = i * goldenAngle;
      const radius = 0.95 + Math.sqrt(frac) * 6.4;

      const sY = Math.sin(i * 37.3 + 9.2) * 43758.5453;
      const uY = sY - Math.floor(sY);
      const sZ = Math.sin(i * 63.9 + 2.5) * 43758.5453;
      const uZ = sZ - Math.floor(sZ);

      let x = Math.cos(angle) * radius * 1.25;
      const y = (uY - 0.5) * 10.8;
      const z = -2.8 + uZ * 6.2;

      // Keep tight center corridor clear for the selected identical hero raindrop
      if (Math.abs(x) < 0.85 && Math.abs(z) < 1.25) {
        x += x >= 0 ? 1.05 : -1.05;
      }

      this.bgDrops.push({
        x,
        y,
        z,
        speed: 2.35, // Strictly identical uniform fall speed
      });
    }
    this.scene.add(bgDropMesh);

    return { rainMesh, rainMat, bgDropMesh, bgDropMat };
  }

  private buildHeroDropletPrism(): {
    dropletPrismMesh: THREE.Mesh;
    dropletPrismMat: THREE.ShaderMaterial;
    innerGlassMesh: THREE.Mesh;
    innerGlassMat: THREE.MeshStandardMaterial | THREE.MeshPhysicalMaterial;
    internalRayMesh: THREE.Mesh;
    internalRayMat: THREE.ShaderMaterial;
  } {
    const morphDetail = this.qualityMode === 'optimized' ? 14 : 22;
    const morphGeo = createWaterToPrismGeometry(morphDetail);
    const dropletPrismMat = createDropletPrismMaterial();
    const dropletPrismMesh = new THREE.Mesh(morphGeo, dropletPrismMat);
    dropletPrismMesh.renderOrder = 12;
    this.heroGroup.add(dropletPrismMesh);

    const innerGeo = createInnerGlassCoreGeometry();
    const innerGlassMat =
      this.qualityMode === 'high'
        ? new THREE.MeshPhysicalMaterial({
            color: 0xe8edf3,
            roughness: 0.04,
            metalness: 0.06,
            clearcoat: 1.0,
            clearcoatRoughness: 0.03,
            transparent: true,
            opacity: 0.0,
            depthWrite: false,
            envMapIntensity: 1.55,
          })
        : new THREE.MeshStandardMaterial({
            color: 0xe8edf3,
            roughness: 0.08,
            metalness: 0.12,
            transparent: true,
            opacity: 0.0,
            depthWrite: false,
          });
    const innerGlassMesh = new THREE.Mesh(innerGeo, innerGlassMat);
    innerGlassMesh.scale.setScalar(0.5);
    innerGlassMesh.renderOrder = 9;
    this.heroGroup.add(innerGlassMesh);

    const internalRayGeo = new THREE.PlaneGeometry(1.08, 0.22);
    const internalRayMat = createOpticalBeamMaterial(new THREE.Color(0xffffff), true);
    const internalRayMesh = new THREE.Mesh(internalRayGeo, internalRayMat);
    internalRayMesh.position.set(0.02, -0.02, 0.04);
    internalRayMesh.rotation.z = 0.05;
    internalRayMesh.renderOrder = 13;
    this.heroGroup.add(internalRayMesh);

    return {
      dropletPrismMesh,
      dropletPrismMat,
      innerGlassMesh,
      innerGlassMat,
      internalRayMesh,
      internalRayMat,
    };
  }

  private buildOpticalBeams(pixelRatio: number): {
    whiteBeamMesh: THREE.Mesh;
    whiteBeamMat: THREE.ShaderMaterial;
    spectralBeams: SpectralBeamEntry[];
    dustPoints: THREE.Points;
    dustMat: THREE.ShaderMaterial;
  } {
    const whiteBeamGeo = new THREE.PlaneGeometry(1, 0.26);
    whiteBeamGeo.translate(0.5, 0, 0);
    const whiteBeamMat = createOpticalBeamMaterial(new THREE.Color(0xffffff), true);
    const whiteBeamMesh = new THREE.Mesh(whiteBeamGeo, whiteBeamMat);
    whiteBeamMesh.renderOrder = 14;
    this.scene.add(whiteBeamMesh);

    const spectralBeams: SpectralBeamEntry[] = [];
    const rainbowGeo = new THREE.PlaneGeometry(1, 0.36);
    rainbowGeo.translate(0.5, 0, 0);

    for (const spec of SPECTRAL_LETTERS) {
      const col = new THREE.Color(spec.rgb[0], spec.rgb[1], spec.rgb[2]);
      const mat = createOpticalBeamMaterial(col, false);
      const mesh = new THREE.Mesh(rainbowGeo, mat);
      mesh.renderOrder = 14;
      this.scene.add(mesh);
      spectralBeams.push({ mesh, material: mat, specIndex: spec.index });
    }

    const dustCount = this.qualityMode === 'optimized' ? 18 : 70;
    const positions = new Float32Array(dustCount * 3);
    const colors = new Float32Array(dustCount * 3);
    const sizes = new Float32Array(dustCount);
    const phases = new Float32Array(dustCount);

    const anchors = this.getResponsiveAnchors();
    for (let i = 0; i < dustCount; i++) {
      const spec = SPECTRAL_LETTERS[i % SPECTRAL_LETTERS.length];
      const s1 = Math.sin(i * 23.1 + 1.9) * 43758.5453;
      const u1 = s1 - Math.floor(s1);
      const s2 = Math.sin(i * 51.7 + 4.3) * 43758.5453;
      const u2 = s2 - Math.floor(s2);
      const s3 = Math.sin(i * 89.3 + 7.1) * 43758.5453;
      const u3 = s3 - Math.floor(s3);

      const angleRad = THREE.MathUtils.degToRad(
        this.isMobile ? spec.mobileAngleDeg : spec.desktopAngleDeg,
      );
      const distAlong = 0.6 + u1 * (anchors.rainbowLength * 0.72);
      const jitter = (u2 - 0.5) * 0.36;

      positions[i * 3] = anchors.prismX + 0.45 + Math.cos(angleRad) * distAlong;
      positions[i * 3 + 1] =
        anchors.prismY + spec.exitOffset * 0.8 + Math.sin(angleRad) * distAlong + jitter;
      positions[i * 3 + 2] = (u3 - 0.5) * 0.55;

      colors[i * 3] = spec.rgb[0];
      colors[i * 3 + 1] = spec.rgb[1];
      colors[i * 3 + 2] = spec.rgb[2];
      sizes[i] = 0.65 + u3 * 1.1;
      phases[i] = u2 * Math.PI * 2;
    }

    const dustGeo = new THREE.BufferGeometry();
    dustGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    dustGeo.setAttribute('aColor', new THREE.BufferAttribute(colors, 3));
    dustGeo.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));
    dustGeo.setAttribute('aPhase', new THREE.BufferAttribute(phases, 1));

    const dustMat = createLightDustMaterial();
    dustMat.uniforms.uPixelRatio.value = pixelRatio;
    const dustPoints = new THREE.Points(dustGeo, dustMat);
    dustPoints.frustumCulled = false;
    dustPoints.renderOrder = 15;
    this.scene.add(dustPoints);

    return { whiteBeamMesh, whiteBeamMat, spectralBeams, dustPoints, dustMat };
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
        prismY: 1.9,
        prismScale: 0.84,
        whiteOriginX: -5.4,
        whiteOriginY: 3.1,
        rainbowLength: 5.6,
        camZWide: 11.8,
        camZFinal: 10.6,
        camYFinal: 0.35,
      };
    }

    return {
      prismX: -2.45,
      prismY: 0.78,
      prismScale: 1.02,
      whiteOriginX: -11.8,
      whiteOriginY: -0.65,
      rainbowLength: 10.6,
      camZWide: 11.2,
      camZFinal: 8.6,
      camYFinal: 0.16,
    };
  }

  private updateScene(t: number, dt: number, snapCamera = false): void {
    const anchors = this.getResponsiveAnchors();
    const animT = Math.min(t, TIMELINE.COMPLETE);
    const liveT = this.reducedMotion ? animT : this.ambientTime;

    // Subtle, realistic distant sheet-lightning cloud illumination during opening storm
    const pulse1 = Math.exp(-Math.pow((animT - 0.58) / 0.14, 2)) * 0.72;
    const pulse2 = Math.exp(-Math.pow((animT - 0.86) / 0.10, 2)) * 0.38;
    const pulse3 = Math.exp(-Math.pow((animT - 1.72) / 0.16, 2)) * 0.55;
    const lightning = (pulse1 + pulse2 + pulse3) * (1.0 - smoothstep(2.6, 3.2, animT));

    // -------------------------------------------------------------------------
    // 1. Silky Droplet Entry (Scene 3) & Atmospheric Studio Transition
    // -------------------------------------------------------------------------
    const enterFactor = smootherstep(2.75, 3.32, animT);
    const exitFactor = smootherstep(3.62, 4.25, animT);
    const insideFactor = clamp01(enterFactor * (1.0 - exitFactor));

    const entryWaveP = clamp01((animT - 2.7) / 0.78);
    const entryWaveIntensity =
      animT >= 2.7 && animT <= 3.48 ? Math.sin(entryWaveP * Math.PI) * 0.85 : 0;

    const exitWaveP = clamp01((animT - 3.62) / 0.62);
    const exitWaveIntensity =
      animT >= 3.62 && animT <= 4.24 ? Math.sin(exitWaveP * Math.PI) * 0.28 : 0;

    const portalIntensity = Math.max(entryWaveIntensity, exitWaveIntensity);
    const portalWaveP = entryWaveIntensity >= exitWaveIntensity ? entryWaveP : exitWaveP;
    this.meniscusPortalMesh.visible = portalIntensity > 0.004 || insideFactor > 0.004;
    this.meniscusPortalMat.uniforms.uTime.value = liveT;
    this.meniscusPortalMat.uniforms.uWaveProgress.value = portalWaveP;
    this.meniscusPortalMat.uniforms.uIntensity.value = portalIntensity;
    this.meniscusPortalMat.uniforms.uSubmergedRim.value = insideFactor;

    // Continuous smooth transition: natural storm sky -> obsidian optical studio
    const studioDarken = smootherstep(3.95, 5.65, animT) * 0.94;

    // -------------------------------------------------------------------------
    // 2. Volumetric Monsoon Cloud Backdrop & 3D Cloud Layers
    // -------------------------------------------------------------------------
    this.backdropMaterial.uniforms.uTime.value = liveT;
    this.backdropMaterial.uniforms.uInsideAmount.value = insideFactor;
    this.backdropMaterial.uniforms.uStudioDarken.value = studioDarken;
    this.backdropMaterial.uniforms.uLightning.value = lightning;

    for (const c of this.cloudPuffs) {
      c.material.uniforms.uTime.value = liveT;
      c.material.uniforms.uLightning.value = lightning;
      c.mesh.position.x = c.baseX + Math.sin(liveT * 0.22 + c.baseZ) * 0.34 + liveT * c.driftSpeed;
      const cloudFadeOut = 1.0 - smootherstep(3.85, 5.65, animT) * 0.82;
      const cloudVis = (1.0 - insideFactor * 0.92) * cloudFadeOut;
      c.mesh.visible = cloudVis > 0.01;
      c.material.uniforms.uOpacity.value = c.baseOpacity * cloudVis;
    }

    // -------------------------------------------------------------------------
    // 3. Hero Raindrop -> Continuous Triangular Glass Prism Morph
    // -------------------------------------------------------------------------
    // Single smooth gravity-damped fall curve (no piecewise jump at 1.3s!)
    const fallProgress = smootherstep(0.0, 2.75, animT);
    const dropFallY = THREE.MathUtils.lerp(2.45, 0.58, fallProgress);

    const repositionBlend = smootherstep(4.55, 5.75, animT);
    const aliveBlend = smootherstep(TIMELINE.SCENE5_END, TIMELINE.SCENE5_END + 1.4, animT);
    const idleFloatY =
      !this.reducedMotion && aliveBlend > 0.001
        ? Math.sin((liveT - TIMELINE.SCENE5_END) * 0.85) * 0.032 * aliveBlend
        : 0;

    const finalHeroY = THREE.MathUtils.lerp(dropFallY, anchors.prismY, repositionBlend) + idleFloatY;
    const finalHeroX = THREE.MathUtils.lerp(
      THREE.MathUtils.lerp(0.12, 0.0, smootherstep(0.2, 2.1, animT)),
      anchors.prismX,
      repositionBlend,
    );
    this.heroGroup.position.set(finalHeroX, finalHeroY, 0);

    // Continuous C2-smooth hero scale using blended bell curves
    const approachGrow = smootherstep(0.95, 2.85, animT);
    const macroBloom = smootherstep(2.65, 3.32, animT) * (1.0 - smootherstep(3.58, 4.55, animT));
    const showcaseSettle = smootherstep(4.55, 5.75, animT);
    const baseScale = THREE.MathUtils.lerp(
      THREE.MathUtils.lerp(0.155, 1.38, approachGrow),
      anchors.prismScale,
      showcaseSettle,
    );
    const heroScale = baseScale + macroBloom * 1.82;
    this.heroGroup.scale.setScalar(heroScale);

    // Continuous transformation of the SAME water droplet into a triangular glass prism
    const morphProgress = smootherstep(3.65, 5.55, animT);

    const teardropFactor =
      THREE.MathUtils.lerp(0.95, 0.04, smootherstep(2.2, 3.15, animT)) * (1.0 - morphProgress);

    const wobbleStrength =
      THREE.MathUtils.lerp(0.28, 0.44, insideFactor) * (1.0 - smootherstep(3.65, 4.95, animT));

    const facetLines =
      smootherstep(3.65, 4.3, animT) * (1.0 - smootherstep(5.1, 5.7, animT));

    const beamCharge = smootherstep(TIMELINE.WHITE_BEAM_HIT - 0.05, 6.45, animT);
    const dispersion = smootherstep(TIMELINE.WHITE_BEAM_HIT + 0.06, 6.75, animT);

    // Subtle internal prism pulse during Stage 3-4 light writing that settles smoothly in Stage 5
    const pulseRise = smootherstep(TIMELINE.LETTERS_FORM_START, TIMELINE.LIGHT_WRITE_START + 0.35, animT);
    const pulseDecay = 1.0 - smootherstep(TIMELINE.LIGHT_WRITE_END, TIMELINE.LOGO_STABILIZE_END, animT) * 0.85;
    const prismPulse = clamp01(pulseRise * pulseDecay) * 0.65;
    this.lastPrismPulse = prismPulse;
    this.lastWhiteWave = -0.25;

    const u = this.dropletPrismMat.uniforms;
    u.uTime.value = liveT;
    u.uMorph.value = morphProgress;
    u.uTeardrop.value = teardropFactor;
    u.uWobble.value = wobbleStrength;
    u.uFacetLines.value = facetLines;
    u.uStudioDarken.value = studioDarken;
    u.uInsideFactor.value = insideFactor;
    u.uBeamCharge.value = beamCharge;
    u.uDispersion.value = dispersion;
    u.uPulseGlow.value = prismPulse;
    u.uLightning.value = lightning;
    u.uAlpha.value = 1.0;

    // Alive subtle prism rotation & tilt so glass facets catch light continuously
    const transformSpin = Math.sin(smootherstep(3.65, 5.65, animT) * Math.PI) * 0.42;
    const idleSpinY =
      !this.reducedMotion && aliveBlend > 0.001
        ? Math.sin((liveT - TIMELINE.SCENE5_END) * 0.55) * 0.048 * aliveBlend
        : 0;
    const idleTiltX =
      !this.reducedMotion && aliveBlend > 0.001
        ? Math.cos((liveT - TIMELINE.SCENE5_END) * 0.42) * 0.02 * aliveBlend
        : 0;
    const targetRotY = (this.isMobile ? 0.16 : 0.2) + idleSpinY;
    const targetRotX = -0.04 + idleTiltX;
    const rotSettle = smootherstep(4.8, 5.7, animT);
    this.heroGroup.rotation.y = THREE.MathUtils.lerp(
      Math.sin(animT * 0.55) * 0.035 + transformSpin,
      targetRotY,
      rotSettle,
    );
    this.heroGroup.rotation.x = THREE.MathUtils.lerp(
      0.025 * insideFactor,
      targetRotX,
      rotSettle,
    );

    const coreVis = morphProgress > 0.32;
    this.innerGlassMesh.visible = coreVis;
    if (coreVis) {
      const coreP = smootherstep(0.32, 1.0, morphProgress);
      this.innerGlassMesh.scale.setScalar(THREE.MathUtils.lerp(0.32, 0.72, coreP));
      this.innerGlassMat.opacity = coreP * (0.2 + prismPulse * 0.08);
    }

    const internalRayProgress = easeOutCubic(clamp01((animT - TIMELINE.WHITE_BEAM_HIT) / 0.36));
    this.internalRayMesh.visible = internalRayProgress > 0.005;
    this.internalRayMat.uniforms.uProgress.value = internalRayProgress;
    this.internalRayMat.uniforms.uIntensity.value = 0.88 + prismPulse * 0.32;
    this.internalRayMat.uniforms.uTime.value = liveT;

    // -------------------------------------------------------------------------
    // 4. CONTINUOUS ONE-TAKE CINEMATIC CAMERA (PRESERVED FRAMING, NO EXTRA ZOOM)
    // -------------------------------------------------------------------------
    const pushInP = smootherstep(0.0, 3.28, animT);
    const pullBackP = smootherstep(3.62, 5.75, animT);
    const wideToMacroDist = THREE.MathUtils.lerp(anchors.camZWide, 0.62, easeInOutCubic(pushInP));
    const targetCamDist = THREE.MathUtils.lerp(wideToMacroDist, anchors.camZFinal, pullBackP);

    const orbitArc =
      Math.sin(smootherstep(0.0, 3.2, animT) * Math.PI) * 0.055 +
      Math.sin(smootherstep(3.45, 5.75, animT) * Math.PI) * 0.34;
    const elevArc =
      THREE.MathUtils.lerp(-0.24, 0.0, smootherstep(0.0, 1.6, animT)) +
      Math.sin(smootherstep(3.55, 5.75, animT) * Math.PI) * 0.26;

    const framingBlend = smootherstep(4.55, 5.9, animT);
    const targetLookX = THREE.MathUtils.lerp(
      finalHeroX,
      this.isMobile ? 0.0 : 0.2,
      framingBlend,
    );
    const targetLookY = THREE.MathUtils.lerp(
      finalHeroY,
      anchors.camYFinal,
      framingBlend,
    );

    const stormDrift = (1.0 - framingBlend) * 0.045;
    const settledBreath = framingBlend * 0.02;
    const microX = Math.sin(liveT * 0.72) * (stormDrift + settledBreath);
    const microY = Math.cos(liveT * 0.58) * (stormDrift * 0.7 + settledBreath * 0.6);

    const targetCamX = targetLookX + Math.sin(orbitArc) * targetCamDist + microX;
    const targetCamY = targetLookY + elevArc + microY;
    const targetCamZ = Math.cos(orbitArc) * targetCamDist;

    const baseFov = this.isMobile ? 54 : 42;
    const targetFov =
      baseFov + insideFactor * 6.5 - Math.sin(pullBackP * Math.PI) * 2.5;

    if (snapCamera || !this.cameraInitialized || dt <= 0) {
      this.smoothCamX = targetCamX;
      this.smoothCamY = targetCamY;
      this.smoothCamZ = targetCamZ;
      this.smoothLookX = targetLookX;
      this.smoothLookY = targetLookY;
      this.smoothFov = targetFov;
      this.cameraInitialized = true;
    } else {
      const safeDt = Math.min(dt, 0.05);
      const dampLambda = 9.5;
      this.smoothCamX = THREE.MathUtils.damp(this.smoothCamX, targetCamX, dampLambda, safeDt);
      this.smoothCamY = THREE.MathUtils.damp(this.smoothCamY, targetCamY, dampLambda, safeDt);
      this.smoothCamZ = THREE.MathUtils.damp(this.smoothCamZ, targetCamZ, dampLambda, safeDt);
      this.smoothLookX = THREE.MathUtils.damp(this.smoothLookX, targetLookX, dampLambda, safeDt);
      this.smoothLookY = THREE.MathUtils.damp(this.smoothLookY, targetLookY, dampLambda, safeDt);
      this.smoothFov = THREE.MathUtils.damp(this.smoothFov, targetFov, 7.5, safeDt);
    }

    if (Math.abs(this.camera.fov - this.smoothFov) > 0.01) {
      this.camera.fov = this.smoothFov;
      this.camera.updateProjectionMatrix();
      this.updatePortalPlaneSize();
    }

    this.camera.position.set(this.smoothCamX, this.smoothCamY, this.smoothCamZ);
    this.camera.lookAt(this.smoothLookX, this.smoothLookY, 0);
    this.camera.updateMatrixWorld();

    // -------------------------------------------------------------------------
    // 5. Scene 5: Pure White Light Beam Entering Left Prism Face
    // -------------------------------------------------------------------------
    const whiteProgress = easeOutCubic(
      clamp01((animT - TIMELINE.SCENE5_START) / (TIMELINE.WHITE_BEAM_HIT - TIMELINE.SCENE5_START)),
    );
    this.whiteBeamMesh.visible = whiteProgress > 0.002;
    if (this.whiteBeamMesh.visible) {
      const entryWorldX = finalHeroX - 0.5 * anchors.prismScale;
      const entryWorldY = finalHeroY + 0.02 * anchors.prismScale;
      const dx = entryWorldX - anchors.whiteOriginX;
      const dy = entryWorldY - anchors.whiteOriginY;
      const len = Math.hypot(dx, dy);
      const angle = Math.atan2(dy, dx);

      this.whiteBeamMesh.position.set(anchors.whiteOriginX, anchors.whiteOriginY, 0.05);
      this.whiteBeamMesh.rotation.set(0, 0, angle);
      this.whiteBeamMesh.scale.set(len, this.isMobile ? 0.78 : 1.0, 1);

      this.whiteBeamMat.uniforms.uProgress.value = whiteProgress;
      this.whiteBeamMat.uniforms.uIntensity.value = 1.08 + prismPulse * 0.18;
      this.whiteBeamMat.uniforms.uPulseBoost.value = prismPulse;
      this.whiteBeamMat.uniforms.uTime.value = liveT;
    }

    // -------------------------------------------------------------------------
    // 6. Seven Spectral Beams: Connected to Prism & Gently Energized During Writing
    // -------------------------------------------------------------------------
    const beamWriteEnergize =
      smootherstep(TIMELINE.PARTICLES_EMERGE_START, TIMELINE.LIGHT_WRITE_START + 0.25, animT) *
      (1.0 - smootherstep(TIMELINE.LIGHT_WRITE_END, TIMELINE.LOGO_STABILIZE_END, animT));
    const beamSettleSoften = smootherstep(TIMELINE.LOGO_STABILIZE_START, TIMELINE.COMPLETE, animT) * 0.22;
    const beamGlobalIntensity = 0.96 + beamWriteEnergize * 0.28 - beamSettleSoften;

    for (let i = 0; i < this.spectralBeams.length; i++) {
      const entry = this.spectralBeams[i];
      const spec = SPECTRAL_LETTERS[i];

      const startOffset = TIMELINE.RAINBOW_START + i * 0.075;
      const beamProg = easeOutCubic(clamp01((animT - startOffset) / 0.88));
      entry.mesh.visible = beamProg > 0.002;

      const angleDeg = this.isMobile ? spec.mobileAngleDeg : spec.desktopAngleDeg;
      const angleRad = THREE.MathUtils.degToRad(angleDeg);

      const exitWorldX = finalHeroX + (0.44 - Math.abs(spec.exitOffset) * 0.2) * anchors.prismScale;
      const exitWorldY = finalHeroY + spec.exitOffset * 0.88 * anchors.prismScale;

      entry.mesh.position.set(exitWorldX, exitWorldY, 0.03 - i * 0.004);
      entry.mesh.rotation.set(0, 0, angleRad);
      entry.mesh.scale.set(anchors.rainbowLength, this.isMobile ? 0.68 : 1.0, 1);

      const perBeamPulse =
        smootherstep(spec.writeStart - 0.15, spec.writeStart + 0.2, animT) *
        (1.0 - smootherstep(spec.writeEnd, spec.writeEnd + 0.45, animT));

      entry.material.uniforms.uProgress.value = beamProg;
      entry.material.uniforms.uIntensity.value = beamGlobalIntensity + perBeamPulse * 0.18;
      entry.material.uniforms.uWhiteWave.value = -0.25;
      entry.material.uniforms.uPulseBoost.value = beamWriteEnergize * 0.45 + perBeamPulse * 0.55;
      entry.material.uniforms.uCodeLine.value = 0.0;
      entry.material.uniforms.uTime.value = liveT;

      _vDir.set(Math.cos(angleRad), Math.sin(angleRad), 0);
      _vStart.set(exitWorldX, exitWorldY, 0.03);
      _vMid
        .copy(_vStart)
        .addScaledVector(_vDir, anchors.rainbowLength * (this.isMobile ? 0.34 : 0.35));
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

    const dustFade = smootherstep(TIMELINE.RAINBOW_START + 0.4, TIMELINE.RAINBOW_START + 1.8, animT);
    this.dustPoints.visible = dustFade > 0.01;
    this.dustMat.uniforms.uTime.value = liveT;
    this.dustMat.uniforms.uOpacity.value = dustFade * (0.42 + beamWriteEnergize * 0.14 - beamSettleSoften * 0.4);

    // -------------------------------------------------------------------------
    // 7. Identical Liquid-Glass Raindrops & Feathered Rain Streaks
    // -------------------------------------------------------------------------
    const exteriorVis =
      1.0 - smootherstep(2.55, 3.05, animT) * (1.0 - smootherstep(3.85, 4.35, animT));
    const opticalClear = 1.0 - smootherstep(4.2, 5.55, animT);
    const rainAlpha = exteriorVis * opticalClear;

    this.rainMesh.visible = rainAlpha > 0.01;
    this.rainMat.uniforms.uOpacity.value = 0.24 * rainAlpha;
    this.rainMat.uniforms.uLightning.value = lightning;

    this.bgDropMesh.visible = rainAlpha > 0.01;
    this.bgDropMat.uniforms.uOpacity.value = 0.92 * rainAlpha;
    this.bgDropMat.uniforms.uLightning.value = lightning;

    const stepDt = this.reducedMotion ? 0 : Math.min(dt, 0.05);
    const rainTimeScale = THREE.MathUtils.lerp(
      1.0,
      0.28,
      smootherstep(1.15, 2.35, animT) * (1.0 - smootherstep(4.2, 5.1, animT)),
    );

    if (this.rainMesh.visible) {
      for (let i = 0; i < this.rainParticles.length; i++) {
        const p = this.rainParticles[i];
        p.y -= p.speed * stepDt * rainTimeScale;
        p.x += p.slant * p.speed * stepDt * rainTimeScale;
        if (p.y < -6.5) {
          p.y = 6.5;
          p.x = ((i * 7.13) % 20) - 10;
        }
        _dummy.position.set(p.x, p.y, p.z);
        _dummy.rotation.set(0, 0, -p.slant);
        _dummy.scale.set(1, p.length, 1);
        _dummy.updateMatrix();
        this.rainMesh.setMatrixAt(i, _dummy.matrix);
      }
      this.rainMesh.instanceMatrix.needsUpdate = true;
    }

    if (this.bgDropMesh.visible) {
      for (let i = 0; i < this.bgDrops.length; i++) {
        const d = this.bgDrops[i];
        d.y -= d.speed * stepDt * rainTimeScale;
        if (d.y < -5.4) d.y = 5.4;
        _dummy.position.set(d.x, d.y, d.z);
        _dummy.rotation.set(0, 0, 0);
        _dummy.scale.set(1, 1, 1); // Strictly identical teardrop shape & scale for every drop
        _dummy.updateMatrix();
        this.bgDropMesh.setMatrixAt(i, _dummy.matrix);
      }
      this.bgDropMesh.instanceMatrix.needsUpdate = true;
    }
  }

  private emitHUDFrame(): void {
    const anchors = this.getResponsiveAnchors();
    _vPrismProj.set(anchors.prismX, anchors.prismY, 0).project(this.camera);
    this.onFrame({
      time: this.timelineTime,
      ambientTime: this.reducedMotion ? this.timelineTime : this.ambientTime,
      isComplete: this.timelineTime >= TIMELINE.COMPLETE,
      isMobile: this.isMobile,
      beamTracks: this.beamTracks,
      prismScreenX: (_vPrismProj.x * 0.5 + 0.5) * this.viewportW,
      prismScreenY: (-_vPrismProj.y * 0.5 + 0.5) * this.viewportH,
      whiteWaveProgress: this.lastWhiteWave,
      prismPulse: this.lastPrismPulse,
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
          this.frameId = window.setTimeout(cb, 16);
        }
      };
      this.frameId = window.setTimeout(poll, 5);
    } else {
      this.frameId = window.setTimeout(cb, 16);
    }
  }

  private tick = (): void => {
    if (this.isDisposed || !this.isRunning || document.hidden) return;

    const now = performance.now();
    const rawDeltaMs = this.lastTimestamp > 0 ? now - this.lastTimestamp : 16.7;
    const maxDt = this.isSoftwareGl ? 0.65 : 0.1;
    const dt = this.lastTimestamp > 0 ? Math.min(rawDeltaMs / 1000, maxDt) : 0.016;
    this.lastTimestamp = now;

    // Runtime slow-frame watchdog: automatically downgrade mobile/laggy GPUs to lightweight fallback
    if (
      !this.performanceDegraded &&
      !this.isSoftwareGl &&
      this.qualityMode === 'optimized' &&
      this.timelineTime > 0.35 &&
      this.timelineTime < TIMELINE.COMPLETE
    ) {
      if (rawDeltaMs > 60) {
        this.slowFrameStreak += 1;
        if (this.slowFrameStreak >= 10) {
          this.performanceDegraded = true;
          this.stopLoop();
          this.onPerformanceDegrade?.();
          return;
        }
      } else {
        this.slowFrameStreak = Math.max(0, this.slowFrameStreak - 1);
      }
    }

    this.timelineTime = Math.min(TIMELINE.COMPLETE, this.timelineTime + dt);
    this.ambientTime += dt;

    if (this.timelineTime >= TIMELINE.COMPLETE) {
      this.postCompleteElapsed += dt;
    }

    this.updateScene(this.timelineTime, dt, false);
    this.renderer.render(this.scene, this.camera);
    this.emitHUDFrame();

    // Stop software-GL loop cleanly after completion settle; hardware GPUs keep subtle living prism breathing while visible
    if (
      this.timelineTime >= TIMELINE.COMPLETE &&
      this.isSoftwareGl &&
      this.postCompleteElapsed >= 0.45
    ) {
      this.stopLoop();
      return;
    }

    if (this.isSoftwareGl) {
      this.afterDraw(this.tick);
    } else {
      this.frameId = requestAnimationFrame(this.tick);
    }
  };

  private handleVisibilityChange(): void {
    if (this.isDisposed) return;
    if (document.hidden) {
      this.stopLoop();
    } else if (
      !this.reducedMotion &&
      !this.performanceDegraded &&
      !(this.isSoftwareGl && this.timelineTime >= TIMELINE.COMPLETE && this.postCompleteElapsed >= 0.45)
    ) {
      this.startLoop();
    }
  }

  private startLoop(): void {
    if (this.isRunning || this.isDisposed || document.hidden) return;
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
    this.cameraInitialized = false;
    this.postCompleteElapsed = 0;
    this.slowFrameStreak = 0;
    this.timelineTime = this.reducedMotion ? TIMELINE.COMPLETE : 0;
    this.ambientTime = this.timelineTime;
    this.updateScene(this.timelineTime, 0, true);
    this.renderer.render(this.scene, this.camera);
    this.emitHUDFrame();
    if (!this.reducedMotion) {
      this.startLoop();
    }
  }

  public skipToEnd(): void {
    if (this.isDisposed) return;
    this.stopLoop();
    this.cameraInitialized = false;
    this.timelineTime = TIMELINE.COMPLETE;
    this.ambientTime = TIMELINE.COMPLETE;
    this.postCompleteElapsed = 0.5;
    this.updateScene(this.timelineTime, 0, true);
    this.renderer.render(this.scene, this.camera);
    this.emitHUDFrame();
  }

  public renderAtTime(t: number): void {
    if (this.isDisposed) return;
    this.timelineTime = Math.max(0, Math.min(TIMELINE.COMPLETE, t));
    this.ambientTime = this.timelineTime;
    this.updateScene(this.timelineTime, 0, true);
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

    const pixelRatio = this.getTargetPixelRatio();
    this.renderer.setSize(this.viewportW, this.viewportH);
    this.renderer.setPixelRatio(pixelRatio);
    this.backdropMaterial.uniforms.uResolution.value.set(this.viewportW, this.viewportH);
    this.dustMat.uniforms.uPixelRatio.value = pixelRatio;

    this.updateScene(this.timelineTime, 0, true);
    this.renderer.render(this.scene, this.camera);
    this.emitHUDFrame();
  }

  public dispose(): void {
    this.isDisposed = true;
    this.stopLoop();

    window.removeEventListener('resize', this.handleResizeBound);
    document.removeEventListener('visibilitychange', this.handleVisibilityChangeBound);
    const canvas = this.renderer.domElement;
    canvas.removeEventListener('webglcontextlost', this.handleContextLostBound);
    canvas.removeEventListener('webglcontextrestored', this.handleContextRestoredBound);

    this.scene.traverse((obj) => {
      if (
        (obj as THREE.Mesh).isMesh ||
        (obj as THREE.Line).isLine ||
        (obj as THREE.Points).isPoints
      ) {
        const mesh = obj as THREE.Mesh;
        mesh.geometry?.dispose();
        if (Array.isArray(mesh.material)) {
          mesh.material.forEach((m) => m.dispose());
        } else {
          mesh.material?.dispose();
        }
      }
    });

    this.envRT?.dispose();
    this.renderer.dispose();
    if (canvas.parentElement === this.container) {
      this.container.removeChild(canvas);
    }
  }
}
