import React, { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';

export type PrismFocusZone = 'idle' | 'email' | 'password';
export type PrismAuthFeedback = 'idle' | 'loading' | 'success' | 'error';

export interface HeroPrism3DProps {
  reduceMotion?: boolean;
  focusZone?: PrismFocusZone;
  authState?: PrismAuthFeedback;
  theme?: 'dark' | 'light';
  className?: string;
}

function detectSoftwareGl(): boolean {
  if (typeof document === 'undefined') return false;
  try {
    const probe = document.createElement('canvas');
    const gl = probe.getContext('webgl2') || probe.getContext('webgl');
    if (!gl) return true;
    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    if (dbg) {
      const rendererName = String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) || '');
      if (/swiftshader|llvmpipe|softpipe|software/i.test(rendererName)) {
        return true;
      }
    }
    return false;
  } catch {
    return true;
  }
}

function createSoftParticleTexture(): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const size = 64;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d');
  if (!ctx) return null;

  const half = size * 0.5;
  const grad = ctx.createRadialGradient(half, half, 0, half, half, half);
  grad.addColorStop(0, 'rgba(255, 255, 255, 0.95)');
  grad.addColorStop(0.32, 'rgba(165, 243, 252, 0.72)');
  grad.addColorStop(0.68, 'rgba(139, 92, 246, 0.25)');
  grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  const tex = new THREE.CanvasTexture(c);
  tex.needsUpdate = true;
  return tex;
}

/**
 * Builds a mathematically symmetrical, sharp-faceted equilateral triangular optical crystal prism.
 * Using non-indexed geometry guarantees crisp flat optical crystal surfaces rather than smoothed
 * slab-like extrusions.
 */
function createSymmetricalOpticalPrismGeometry(
  radius = 0.88,
  height = 1.56,
): THREE.BufferGeometry {
  const indexed = new THREE.CylinderGeometry(radius, radius, height, 3, 1, false);
  const faceted = indexed.toNonIndexed();
  indexed.dispose();
  faceted.computeVertexNormals();
  return faceted;
}

/**
 * Builds a subtly tapered equilateral crystal apex prism for the inner spectral core
 * so internal refraction reveals layered geometric depth inside the glass body.
 */
function createSpectralCoreGeometry(): THREE.BufferGeometry {
  const indexed = new THREE.CylinderGeometry(0.34, 0.56, 1.08, 3, 1, false);
  const faceted = indexed.toNonIndexed();
  indexed.dispose();
  faceted.computeVertexNormals();
  return faceted;
}

export const HeroPrism3D: React.FC<HeroPrism3DProps> = ({
  reduceMotion = false,
  focusZone = 'idle',
  authState = 'idle',
  theme = 'dark',
  className = '',
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [webglUnavailable, setWebglUnavailable] = useState(false);

  const reduceMotionRef = useRef(reduceMotion);
  const focusZoneRef = useRef<PrismFocusZone>(focusZone);
  const authStateRef = useRef<PrismAuthFeedback>(authState);
  const themeRef = useRef<'dark' | 'light'>(theme);

  useEffect(() => {
    reduceMotionRef.current = reduceMotion;
  }, [reduceMotion]);

  useEffect(() => {
    focusZoneRef.current = focusZone;
  }, [focusZone]);

  useEffect(() => {
    authStateRef.current = authState;
  }, [authState]);

  useEffect(() => {
    themeRef.current = theme;
  }, [theme]);

  useEffect(() => {
    if (reduceMotion) return;
    const container = containerRef.current;
    if (!container) return;

    let renderer: THREE.WebGLRenderer | null = null;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: true,
        alpha: true,
        powerPreference: 'high-performance',
      });
    } catch {
      setWebglUnavailable(true);
      return;
    }

    const isSoftwareGl = detectSoftwareGl();
    const isCoarsePointer =
      typeof window !== 'undefined' &&
      (window.matchMedia?.('(pointer: coarse)').matches ?? false);

    const width = Math.max(200, container.clientWidth || 360);
    const height = Math.max(200, container.clientHeight || 340);
    const pixelRatio = Math.min(window.devicePixelRatio || 1, isSoftwareGl ? 1.25 : 2);

    renderer.setPixelRatio(pixelRatio);
    renderer.setSize(width, height, false);
    renderer.setClearColor(0x000000, 0);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.15;

    const canvas = renderer.domElement;
    canvas.style.width = '100%';
    canvas.style.height = '100%';
    canvas.style.display = 'block';
    canvas.style.pointerEvents = 'none';
    container.innerHTML = '';
    container.appendChild(canvas);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(32, width / height, 0.1, 40);
    camera.position.set(0, 0.34, 5.7);
    camera.lookAt(0, 0, 0);

    const pmremGenerator = new THREE.PMREMGenerator(renderer);
    let envRT: THREE.WebGLRenderTarget | null = null;
    let roomEnv: RoomEnvironment | null = null;
    try {
      roomEnv = new RoomEnvironment();
      envRT = pmremGenerator.fromScene(roomEnv, 0.04);
      scene.environment = envRT.texture;
    } catch {
      // Fallback gracefully to key + spectral point lights
    }

    // Controlled studio optical lighting for deep sapphire crystal contrast & rainbow edge glints
    const ambientLight = new THREE.AmbientLight(0x93c5fd, 0.38);
    scene.add(ambientLight);

    const keyLight = new THREE.DirectionalLight(0xe0f2fe, 1.9);
    keyLight.position.set(2.8, 4.2, 4.2);
    scene.add(keyLight);

    const cyanLight = new THREE.PointLight(0x00e5ff, 5.2, 14, 1.5);
    cyanLight.position.set(-2.3, 0.9, 2.5);
    scene.add(cyanLight);

    const violetLight = new THREE.PointLight(0x8b35ff, 5.4, 14, 1.5);
    violetLight.position.set(2.3, -0.8, 2.2);
    scene.add(violetLight);

    const refractionWarmRim = new THREE.PointLight(0x38bdf8, 3.6, 12, 1.5);
    refractionWarmRim.position.set(0, 2.6, -2.5);
    scene.add(refractionWarmRim);

    const rootGroup = new THREE.Group();
    scene.add(rootGroup);

    const prismGroup = new THREE.Group();
    prismGroup.rotation.x = 0.24;
    prismGroup.rotation.z = -0.04;
    rootGroup.add(prismGroup);

    // Outer symmetrical equilateral optical crystal prism (deep ocean/cyan refractive glass, never white slab)
    const outerGeom = createSymmetricalOpticalPrismGeometry(0.88, 1.54);
    const outerMat = new THREE.MeshPhysicalMaterial({
      color: new THREE.Color('#0f2c59'),
      emissive: new THREE.Color('#0a1936'),
      emissiveIntensity: 0.26,
      transmission: 0.86,
      opacity: 0.92,
      transparent: true,
      roughness: 0.05,
      metalness: 0.06,
      ior: 1.58,
      thickness: 1.25,
      attenuationColor: new THREE.Color('#1e40af'),
      attenuationDistance: 1.6,
      iridescence: 1.0,
      iridescenceIOR: 1.48,
      iridescenceThicknessRange: [220, 660],
      clearcoat: 1.0,
      clearcoatRoughness: 0.04,
      envMapIntensity: 1.55,
      flatShading: true,
      side: THREE.DoubleSide,
    });
    const outerPrism = new THREE.Mesh(outerGeom, outerMat);
    prismGroup.add(outerPrism);

    // Inner spectral core crystal for layered 3D optical refraction
    const innerGeom = createSpectralCoreGeometry();
    const innerMat = new THREE.MeshPhysicalMaterial({
      color: new THREE.Color('#22d3ee'),
      emissive: new THREE.Color('#6d28d9'),
      emissiveIntensity: 0.72,
      roughness: 0.12,
      metalness: 0.1,
      transparent: true,
      opacity: 0.34,
      transmission: 0.5,
      iridescence: 0.9,
      flatShading: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const innerPrism = new THREE.Mesh(innerGeom, innerMat);
    prismGroup.add(innerPrism);

    // Crisp luminous cyan edge frame along the 9 sharp triangular crystal edges
    const edgesGeom = new THREE.EdgesGeometry(outerGeom, 24);
    const edgesMat = new THREE.LineBasicMaterial({
      color: new THREE.Color('#38bdf8'),
      transparent: true,
      opacity: 0.72,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const edgeWire = new THREE.LineSegments(edgesGeom, edgesMat);
    edgeWire.scale.setScalar(1.003);
    prismGroup.add(edgeWire);

    // Secondary violet inner refraction wireframe around the inner crystal core
    const innerEdgesGeom = new THREE.EdgesGeometry(innerGeom, 24);
    const innerEdgesMat = new THREE.LineBasicMaterial({
      color: new THREE.Color('#a855f7'),
      transparent: true,
      opacity: 0.48,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const innerEdgeWire = new THREE.LineSegments(innerEdgesGeom, innerEdgesMat);
    prismGroup.add(innerEdgeWire);

    // Subtle background halo rings (max 2 clean arcs, placed spaciously behind/outside the crystal)
    const ringPivot = new THREE.Group();
    ringPivot.position.z = -0.55;
    rootGroup.add(ringPivot);

    const ringSpecs = [
      {
        radius: 1.72,
        tube: 0.0045,
        color: '#22D3EE',
        tiltX: 1.32,
        tiltY: 0.24,
        speed: 0.18,
        opacity: 0.28,
      },
      {
        radius: 1.98,
        tube: 0.004,
        color: '#8B5CF6',
        tiltX: -1.28,
        tiltY: -0.22,
        speed: -0.14,
        opacity: 0.22,
      },
    ];

    const ringMeshes: Array<{
      mesh: THREE.Mesh;
      geom: THREE.TorusGeometry;
      mat: THREE.MeshBasicMaterial;
      speed: number;
      baseOpacity: number;
    }> = [];

    for (const spec of ringSpecs) {
      const rGeom = new THREE.TorusGeometry(spec.radius, spec.tube, 8, 96);
      const rMat = new THREE.MeshBasicMaterial({
        color: new THREE.Color(spec.color),
        transparent: true,
        opacity: spec.opacity,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const rMesh = new THREE.Mesh(rGeom, rMat);
      rMesh.rotation.set(spec.tiltX, spec.tiltY, 0);
      ringPivot.add(rMesh);
      ringMeshes.push({
        mesh: rMesh,
        geom: rGeom,
        mat: rMat,
        speed: spec.speed,
        baseOpacity: spec.opacity,
      });
    }

    // Restrained star/photon motes orbiting cleanly outside the crystal silhouette
    const orbitCount = isSoftwareGl ? 16 : 24;
    const orbitPositions = new Float32Array(orbitCount * 3);
    const orbitSeeds: Array<{
      radius: number;
      theta: number;
      phi: number;
      speed: number;
      yAmp: number;
    }> = [];

    for (let i = 0; i < orbitCount; i++) {
      const radius = 1.62 + ((i * 37) % 100) / 100 * 0.72;
      const theta = (i / orbitCount) * Math.PI * 2;
      const phi = (((i * 73) % 100) / 100 - 0.5) * 0.9;
      const speed = (i % 2 === 0 ? 1 : -1) * (0.14 + ((i * 19) % 100) / 620);
      orbitSeeds.push({ radius, theta, phi, speed, yAmp: 0.08 + (i % 4) * 0.03 });

      orbitPositions[i * 3] = Math.cos(theta) * radius;
      orbitPositions[i * 3 + 1] = Math.sin(phi) * 0.65;
      orbitPositions[i * 3 + 2] = Math.sin(theta) * radius - 0.25;
    }

    const particleGeom = new THREE.BufferGeometry();
    particleGeom.setAttribute('position', new THREE.BufferAttribute(orbitPositions, 3));
    const particleTex = createSoftParticleTexture();
    const particleMat = new THREE.PointsMaterial({
      size: 0.095,
      map: particleTex ?? undefined,
      color: new THREE.Color('#a5f3fc'),
      transparent: true,
      opacity: 0.65,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      sizeAttenuation: true,
    });
    const orbitPoints = new THREE.Points(particleGeom, particleMat);
    rootGroup.add(orbitPoints);

    if (!isSoftwareGl) {
      try {
        renderer.compile(scene, camera);
      } catch {
        // Non-fatal
      }
    }

    let pointerNormX = 0;
    let pointerNormY = 0;
    let smoothRotX = 0.24;
    let smoothRotZ = -0.04;
    let smoothScale = 1.0;
    let spinAccum = 0.52;
    let speedFactor = 1.0;
    let lightIntensityBoost = 1.0;

    const handlePointerMove = (e: PointerEvent) => {
      if (isCoarsePointer || e.pointerType === 'touch') return;
      const vw = Math.max(1, window.innerWidth);
      const vh = Math.max(1, window.innerHeight);
      pointerNormX = (e.clientX / vw - 0.5) * 2;
      pointerNormY = (e.clientY / vh - 0.5) * 2;
    };

    const handlePointerLeave = () => {
      pointerNormX = 0;
      pointerNormY = 0;
    };

    const handleResize = () => {
      if (!container || !renderer) return;
      const nextW = Math.max(200, container.clientWidth);
      const nextH = Math.max(200, container.clientHeight);
      camera.aspect = nextW / nextH;
      camera.updateProjectionMatrix();
      renderer.setSize(nextW, nextH, false);
    };

    const resizeObserver =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => handleResize())
        : null;
    resizeObserver?.observe(container);

    let rafId = 0;
    let isDisposed = false;
    let isPaused = document.hidden;
    let lastNow = performance.now();
    let elapsed = 0;

    const handleVisibilityChange = () => {
      isPaused = document.hidden;
      if (!isPaused && !isDisposed && !rafId) {
        lastNow = performance.now();
        rafId = requestAnimationFrame(animate);
      }
    };

    const handleContextLost = (e: Event) => {
      e.preventDefault();
      isPaused = true;
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
    };

    const handleContextRestored = () => {
      isPaused = false;
      lastNow = performance.now();
      if (!isDisposed && !rafId) {
        rafId = requestAnimationFrame(animate);
      }
    };

    canvas.addEventListener('webglcontextlost', handleContextLost);
    canvas.addEventListener('webglcontextrestored', handleContextRestored);
    window.addEventListener('pointermove', handlePointerMove, { passive: true });
    window.addEventListener('mouseleave', handlePointerLeave, { passive: true });
    window.addEventListener('resize', handleResize, { passive: true });
    document.addEventListener('visibilitychange', handleVisibilityChange);

    const targetCyanColor = new THREE.Color('#22D3EE');
    const targetVioletColor = new THREE.Color('#8B5CF6');
    const edgeCyanColor = new THREE.Color('#38BDF8');
    const edgeVioletColor = new THREE.Color('#C084FC');
    const edgeLightModeColor = new THREE.Color('#2563EB');

    const animate = (now: number) => {
      if (isDisposed || isPaused || reduceMotionRef.current) {
        rafId = 0;
        return;
      }

      const rawDt = (now - lastNow) / 1000;
      lastNow = now;
      const dt = Math.min(Math.max(rawDt, 0.001), 0.05);
      elapsed += dt;

      const focus = focusZoneRef.current;
      const auth = authStateRef.current;
      const isLight = themeRef.current === 'light';

      const targetSpeed =
        auth === 'loading' ? 1.85 : auth === 'success' ? 2.4 : focus !== 'idle' ? 1.18 : 1.0;
      const targetBoost =
        auth === 'loading' ? 1.45 : auth === 'success' ? 1.7 : focus !== 'idle' ? 1.18 : 1.0;

      speedFactor = THREE.MathUtils.damp(speedFactor, targetSpeed, 4.0, dt);
      lightIntensityBoost = THREE.MathUtils.damp(lightIntensityBoost, targetBoost, 4.2, dt);

      // Calm, regal ~20s per revolution vertical rotation
      const baseOmega = (Math.PI * 2) / 20;
      spinAccum += baseOmega * speedFactor * dt;
      prismGroup.rotation.y = spinAccum;

      // Subtle floating levitation (~6px equivalent) + damped cursor tilt
      rootGroup.position.y = Math.sin(elapsed * 0.95) * 0.08;

      const focusTiltOffset = focus === 'email' ? 0.08 : focus === 'password' ? -0.07 : 0;
      const desiredRotX = 0.24 + Math.sin(elapsed * 0.5) * 0.03 + pointerNormY * 0.14;
      const desiredRotZ = -0.04 + Math.cos(elapsed * 0.42) * 0.025 - pointerNormX * 0.1 + focusTiltOffset;

      smoothRotX = THREE.MathUtils.damp(smoothRotX, desiredRotX, 4.8, dt);
      smoothRotZ = THREE.MathUtils.damp(smoothRotZ, desiredRotZ, 4.8, dt);
      prismGroup.rotation.x = smoothRotX;
      prismGroup.rotation.z = smoothRotZ;

      const desiredScale = auth === 'success' ? 1.06 : auth === 'loading' ? 1.02 : 1.0;
      smoothScale = THREE.MathUtils.damp(smoothScale, desiredScale, 4.5, dt);
      rootGroup.scale.setScalar(smoothScale);

      // Subtle spectral light shifts
      cyanLight.position.x = -2.3 * Math.cos(elapsed * 0.45) + pointerNormX * 0.7;
      cyanLight.position.y = 0.95 + Math.sin(elapsed * 0.55) * 0.5;
      violetLight.position.x = 2.3 * Math.cos(elapsed * 0.4) - pointerNormX * 0.65;
      violetLight.position.y = -0.8 + Math.cos(elapsed * 0.5) * 0.45;

      const cyanFocusBias = focus === 'email' ? 1.38 : focus === 'password' ? 0.8 : 1.0;
      const violetFocusBias = focus === 'password' ? 1.42 : focus === 'email' ? 0.85 : 1.0;
      cyanLight.intensity = (isLight ? 4.2 : 5.4) * lightIntensityBoost * cyanFocusBias;
      violetLight.intensity = (isLight ? 4.6 : 5.6) * lightIntensityBoost * violetFocusBias;
      refractionWarmRim.intensity = (isLight ? 2.8 : 3.8) * lightIntensityBoost;

      const pulse = 0.5 + 0.5 * Math.sin(elapsed * 1.45);
      innerMat.emissiveIntensity = (0.58 + pulse * 0.25) * lightIntensityBoost;
      outerMat.emissiveIntensity = isLight ? 0.16 : 0.22 + pulse * 0.06 * lightIntensityBoost;

      if (isLight) {
        outerMat.color.set('#1d4ed8');
        edgesMat.color.lerp(edgeLightModeColor, 0.08);
        edgesMat.blending = THREE.NormalBlending;
        edgesMat.opacity = 0.64 + pulse * 0.12;
      } else {
        outerMat.color.set('#0f2c59');
        const desiredEdge = focus === 'password' ? edgeVioletColor : edgeCyanColor;
        edgesMat.color.lerp(desiredEdge, 0.06);
        edgesMat.blending = THREE.AdditiveBlending;
        edgesMat.opacity = (0.62 + pulse * 0.16) * Math.min(1.25, lightIntensityBoost);
      }

      innerEdgeWire.rotation.y = -spinAccum * 0.15;

      for (let i = 0; i < ringMeshes.length; i++) {
        const r = ringMeshes[i];
        r.mesh.rotation.z += r.speed * speedFactor * dt;
        r.mat.opacity = isLight
          ? r.baseOpacity * 0.72
          : Math.min(0.45, r.baseOpacity * (0.9 + pulse * 0.15) * lightIntensityBoost);
        r.mat.color.lerp(i === 0 ? targetCyanColor : targetVioletColor, 0.04);
      }

      const posAttr = particleGeom.attributes.position as THREE.BufferAttribute;
      for (let i = 0; i < orbitCount; i++) {
        const seed = orbitSeeds[i];
        const ang = seed.theta + elapsed * seed.speed * speedFactor;
        const rDyn = seed.radius * (1 + Math.sin(elapsed * 0.65 + i) * 0.035);
        posAttr.setXYZ(
          i,
          Math.cos(ang) * rDyn,
          Math.sin(seed.phi + elapsed * 0.5 + i * 0.4) * 0.58 + Math.sin(ang * 2) * seed.yAmp,
          Math.sin(ang) * rDyn - 0.25,
        );
      }
      posAttr.needsUpdate = true;
      particleMat.opacity = (isLight ? 0.42 : 0.6) * Math.min(1.15, lightIntensityBoost);

      renderer?.render(scene, camera);
      rafId = requestAnimationFrame(animate);
    };

    if (!isPaused) {
      lastNow = performance.now();
      rafId = requestAnimationFrame(animate);
    }

    return () => {
      isDisposed = true;
      if (rafId) cancelAnimationFrame(rafId);
      resizeObserver?.disconnect();
      canvas.removeEventListener('webglcontextlost', handleContextLost);
      canvas.removeEventListener('webglcontextrestored', handleContextRestored);
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('mouseleave', handlePointerLeave);
      window.removeEventListener('resize', handleResize);
      document.removeEventListener('visibilitychange', handleVisibilityChange);

      outerGeom.dispose();
      outerMat.dispose();
      innerGeom.dispose();
      innerMat.dispose();
      edgesGeom.dispose();
      edgesMat.dispose();
      innerEdgesGeom.dispose();
      innerEdgesMat.dispose();
      for (const r of ringMeshes) {
        r.geom.dispose();
        r.mat.dispose();
      }
      particleGeom.dispose();
      particleMat.dispose();
      particleTex?.dispose();
      roomEnv?.dispose?.();
      envRT?.dispose();
      pmremGenerator.dispose();
      renderer?.dispose();
      if (canvas.parentNode === container) {
        container.removeChild(canvas);
      }
    };
  }, [reduceMotion]);

  // Crisp static optical crystal SVG fallback (Reduce Motion or WebGL unavailable)
  if (reduceMotion || webglUnavailable) {
    return (
      <div
        className={`relative flex items-center justify-center select-none ${className}`}
        aria-hidden="true"
      >
        <div
          className="relative flex items-center justify-center w-52 h-52 sm:w-64 sm:h-64"
          style={{
            filter:
              theme === 'light'
                ? 'drop-shadow(0 18px 34px rgba(37, 99, 235, 0.24))'
                : 'drop-shadow(0 0 34px rgba(34, 211, 238, 0.28)) drop-shadow(0 0 52px rgba(139, 92, 246, 0.24))',
          }}
        >
          <svg viewBox="0 0 220 220" className="w-full h-full" fill="none">
            <defs>
              <linearGradient id="staticPrismLeft" x1="110" y1="24" x2="48" y2="176" gradientUnits="userSpaceOnUse">
                <stop offset="0%" stopColor="#38BDF8" stopOpacity="0.62" />
                <stop offset="55%" stopColor="#1E3A8A" stopOpacity="0.72" />
                <stop offset="100%" stopColor="#6D28D9" stopOpacity="0.66" />
              </linearGradient>
              <linearGradient id="staticPrismRight" x1="110" y1="24" x2="172" y2="176" gradientUnits="userSpaceOnUse">
                <stop offset="0%" stopColor="#A5F3FC" stopOpacity="0.54" />
                <stop offset="50%" stopColor="#1D4ED8" stopOpacity="0.58" />
                <stop offset="100%" stopColor="#8B5CF6" stopOpacity="0.7" />
              </linearGradient>
              <linearGradient id="staticPrismBase" x1="48" y1="176" x2="172" y2="176" gradientUnits="userSpaceOnUse">
                <stop offset="0%" stopColor="#0EA5E9" stopOpacity="0.5" />
                <stop offset="50%" stopColor="#312E81" stopOpacity="0.75" />
                <stop offset="100%" stopColor="#A855F7" stopOpacity="0.56" />
              </linearGradient>
            </defs>
            {/* Outer clean halo arcs behind prism */}
            <ellipse
              cx="110"
              cy="116"
              rx="94"
              ry="28"
              transform="rotate(-14 110 116)"
              stroke="#22D3EE"
              strokeOpacity="0.28"
              strokeWidth="1"
            />
            <ellipse
              cx="110"
              cy="116"
              rx="96"
              ry="30"
              transform="rotate(14 110 116)"
              stroke="#8B5CF6"
              strokeOpacity="0.24"
              strokeWidth="1"
            />
            {/* Three faceted optical glass faces */}
            <path d="M110 26L48 176L110 144V26Z" fill="url(#staticPrismLeft)" />
            <path d="M110 26L172 176L110 144V26Z" fill="url(#staticPrismRight)" />
            <path d="M48 176H172L110 144L48 176Z" fill="url(#staticPrismBase)" />
            {/* Crisp luminous crystal edges */}
            <path
              d="M110 26L48 176H172L110 26Z"
              stroke="rgba(103, 232, 249, 0.78)"
              strokeWidth="1.4"
              strokeLinejoin="round"
            />
            <line x1="110" y1="26" x2="110" y2="144" stroke="rgba(196, 181, 253, 0.78)" strokeWidth="1.2" />
            <line x1="48" y1="176" x2="110" y2="144" stroke="rgba(56, 189, 248, 0.6)" strokeWidth="1" />
            <line x1="172" y1="176" x2="110" y2="144" stroke="rgba(167, 139, 250, 0.6)" strokeWidth="1" />
          </svg>
        </div>
      </div>
    );
  }

  return (
    <div
      className={`relative flex items-center justify-center select-none ${className}`}
      aria-hidden="true"
    >
      <div
        className="pointer-events-none absolute inset-6 rounded-full blur-3xl transition-opacity duration-500"
        style={{
          background:
            theme === 'light'
              ? 'radial-gradient(circle, rgba(37,99,235,0.18) 0%, rgba(139,92,246,0.14) 48%, transparent 74%)'
              : 'radial-gradient(circle, rgba(14,165,233,0.18) 0%, rgba(109,40,217,0.18) 48%, transparent 74%)',
          opacity: authState === 'loading' ? 0.9 : 0.68,
        }}
      />
      <div ref={containerRef} className="relative z-10 w-full h-full" />
    </div>
  );
};
