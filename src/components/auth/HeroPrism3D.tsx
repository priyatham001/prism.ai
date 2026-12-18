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
  grad.addColorStop(0, 'rgba(255, 255, 255, 1)');
  grad.addColorStop(0.28, 'rgba(186, 230, 253, 0.85)');
  grad.addColorStop(0.62, 'rgba(139, 92, 246, 0.35)');
  grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  const tex = new THREE.CanvasTexture(c);
  tex.needsUpdate = true;
  return tex;
}

/**
 * Generates an optical equilateral crystal triangular prism standing upright
 * with clean chamfered bevels so refractive highlights catch every crystal ridge.
 */
function createCrystalPrismGeometry(): THREE.BufferGeometry {
  const shape = new THREE.Shape();
  const radius = 0.86;
  const topY = radius * 1.08;
  const botY = -radius * 0.62;
  const sideX = radius * 0.96;

  shape.moveTo(0, topY);
  shape.lineTo(-sideX, botY);
  shape.lineTo(sideX, botY);
  shape.closePath();

  const geom = new THREE.ExtrudeGeometry(shape, {
    depth: 0.72,
    bevelEnabled: true,
    bevelThickness: 0.065,
    bevelSize: 0.055,
    bevelSegments: 3,
    curveSegments: 1,
  });
  geom.center();
  geom.computeVertexNormals();
  return geom;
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

  // Live reactive refs so React state changes update the 3D crystal smoothly without recreating WebGLRenderer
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
    const pixelRatio = Math.min(window.devicePixelRatio || 1, isSoftwareGl ? 1.1 : 2);

    renderer.setPixelRatio(pixelRatio);
    renderer.setSize(width, height, false);
    renderer.setClearColor(0x000000, 0);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.2;

    const canvas = renderer.domElement;
    canvas.style.width = '100%';
    canvas.style.height = '100%';
    canvas.style.display = 'block';
    canvas.style.pointerEvents = 'none';
    container.innerHTML = '';
    container.appendChild(canvas);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(34, width / height, 0.1, 40);
    camera.position.set(0, 0.12, 5.4);

    // Environment map for authentic glass Fresnel & internal crystal reflections
    const pmremGenerator = new THREE.PMREMGenerator(renderer);
    let envRT: THREE.WebGLRenderTarget | null = null;
    let roomEnv: RoomEnvironment | null = null;
    try {
      roomEnv = new RoomEnvironment();
      envRT = pmremGenerator.fromScene(roomEnv, 0.04);
      scene.environment = envRT.texture;
    } catch {
      // Fallback to directional/point lighting if PMREM unavailable
    }

    // Studio & spectral prism lights
    const ambientLight = new THREE.AmbientLight(0xdbeafe, 0.55);
    scene.add(ambientLight);

    const keyLight = new THREE.DirectionalLight(0xffffff, 2.2);
    keyLight.position.set(3.2, 4.4, 4.5);
    scene.add(keyLight);

    const cyanLight = new THREE.PointLight(0x00e5ff, 6.2, 14, 1.5);
    cyanLight.position.set(-2.5, 1.2, 2.4);
    scene.add(cyanLight);

    const violetLight = new THREE.PointLight(0x8b35ff, 6.4, 14, 1.5);
    violetLight.position.set(2.4, -0.9, 2.1);
    scene.add(violetLight);

    const magentaRimLight = new THREE.PointLight(0xb44cff, 4.2, 12, 1.5);
    magentaRimLight.position.set(0.1, 2.5, -2.4);
    scene.add(magentaRimLight);

    // Root hero assembly (float + mouse parallax)
    const rootGroup = new THREE.Group();
    scene.add(rootGroup);

    // Prism spinning group (360° vertical Y spin + subtle crystal tilt)
    const prismGroup = new THREE.Group();
    prismGroup.rotation.x = 0.18;
    prismGroup.rotation.z = -0.07;
    rootGroup.add(prismGroup);

    // Outer optical crystal triangular prism
    const outerGeom = createCrystalPrismGeometry();
    const outerMat = new THREE.MeshPhysicalMaterial({
      color: new THREE.Color('#c7eeff'),
      emissive: new THREE.Color('#1d4ed8'),
      emissiveIntensity: 0.22,
      transmission: 0.88,
      opacity: 0.92,
      transparent: true,
      roughness: 0.06,
      metalness: 0.04,
      ior: 1.56,
      thickness: 1.35,
      iridescence: 1.0,
      iridescenceIOR: 1.42,
      iridescenceThicknessRange: [180, 620],
      clearcoat: 1.0,
      clearcoatRoughness: 0.05,
      envMapIntensity: 1.65,
      side: THREE.DoubleSide,
    });
    const outerPrism = new THREE.Mesh(outerGeom, outerMat);
    outerPrism.scale.setScalar(1.12);
    prismGroup.add(outerPrism);

    // Inner glowing spectral core crystal
    const innerGeom = createCrystalPrismGeometry();
    const innerMat = new THREE.MeshPhysicalMaterial({
      color: new THREE.Color('#7dd3fc'),
      emissive: new THREE.Color('#6d28d9'),
      emissiveIntensity: 0.95,
      roughness: 0.14,
      metalness: 0.12,
      transparent: true,
      opacity: 0.42,
      transmission: 0.45,
      iridescence: 0.85,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const innerPrism = new THREE.Mesh(innerGeom, innerMat);
    innerPrism.scale.setScalar(0.58);
    prismGroup.add(innerPrism);

    // Crisp luminous crystal edge highlights
    const edgesGeom = new THREE.EdgesGeometry(outerGeom, 16);
    const edgesMat = new THREE.LineBasicMaterial({
      color: new THREE.Color('#67e8f9'),
      transparent: true,
      opacity: 0.62,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const edgeWire = new THREE.LineSegments(edgesGeom, edgesMat);
    edgeWire.scale.setScalar(1.124);
    prismGroup.add(edgeWire);

    // Concentric 3D orbital energy rings around crystal
    const ringSpecs = [
      { radius: 1.46, tube: 0.0085, color: '#00E5FF', tiltX: 1.18, tiltY: 0.42, speed: 0.42, opacity: 0.56 },
      { radius: 1.68, tube: 0.007, color: '#8B35FF', tiltX: -1.04, tiltY: -0.58, speed: -0.34, opacity: 0.48 },
      { radius: 1.88, tube: 0.006, color: '#38BDF8', tiltX: 0.84, tiltY: 1.12, speed: 0.25, opacity: 0.34 },
    ];

    const ringPivot = new THREE.Group();
    rootGroup.add(ringPivot);

    const ringMeshes: Array<{
      mesh: THREE.Mesh;
      geom: THREE.TorusGeometry;
      mat: THREE.MeshBasicMaterial;
      speed: number;
      baseOpacity: number;
    }> = [];

    for (const spec of ringSpecs) {
      const rGeom = new THREE.TorusGeometry(spec.radius, spec.tube, 10, 96);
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

    // Orbiting luminous particle constellation around the crystal
    const orbitCount = isSoftwareGl ? 28 : 48;
    const orbitPositions = new Float32Array(orbitCount * 3);
    const orbitSeeds: Array<{
      radius: number;
      theta: number;
      phi: number;
      speed: number;
      yAmp: number;
    }> = [];

    for (let i = 0; i < orbitCount; i++) {
      const radius = 1.28 + ((i * 37) % 100) / 100 * 0.85;
      const theta = (i / orbitCount) * Math.PI * 2;
      const phi = (((i * 73) % 100) / 100 - 0.5) * 1.1;
      const speed = (i % 2 === 0 ? 1 : -1) * (0.22 + ((i * 19) % 100) / 420);
      orbitSeeds.push({ radius, theta, phi, speed, yAmp: 0.14 + (i % 5) * 0.04 });

      orbitPositions[i * 3] = Math.cos(theta) * radius;
      orbitPositions[i * 3 + 1] = Math.sin(phi) * 0.72;
      orbitPositions[i * 3 + 2] = Math.sin(theta) * radius;
    }

    const particleGeom = new THREE.BufferGeometry();
    particleGeom.setAttribute('position', new THREE.BufferAttribute(orbitPositions, 3));
    const particleTex = createSoftParticleTexture();
    const particleMat = new THREE.PointsMaterial({
      size: 0.13,
      map: particleTex ?? undefined,
      color: new THREE.Color('#a5f3fc'),
      transparent: true,
      opacity: 0.82,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      sizeAttenuation: true,
    });
    const orbitPoints = new THREE.Points(particleGeom, particleMat);
    rootGroup.add(orbitPoints);

    // Pre-compile outside animation loop on capable hardware
    if (!isSoftwareGl) {
      try {
        renderer.compile(scene, camera);
      } catch {
        // Non-fatal
      }
    }

    // Pointer interactivity state
    let pointerNormX = 0;
    let pointerNormY = 0;
    let smoothRotX = 0.18;
    let smoothRotZ = -0.07;
    let smoothScale = 1.0;
    let spinAccum = 0.45;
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

    const targetCyanColor = new THREE.Color('#00E5FF');
    const targetVioletColor = new THREE.Color('#8B35FF');
    const edgeCyanColor = new THREE.Color('#67E8F9');
    const edgeVioletColor = new THREE.Color('#C084FC');
    const edgeLightModeColor = new THREE.Color('#4F46E5');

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

      // Target spin speed & glow boost from real UI auth state
      const targetSpeed =
        auth === 'loading' ? 2.15 : auth === 'success' ? 2.8 : focus !== 'idle' ? 1.25 : 1.0;
      const targetBoost =
        auth === 'loading' ? 1.55 : auth === 'success' ? 1.85 : focus !== 'idle' ? 1.25 : 1.0;

      speedFactor = THREE.MathUtils.damp(speedFactor, targetSpeed, 4.2, dt);
      lightIntensityBoost = THREE.MathUtils.damp(lightIntensityBoost, targetBoost, 4.5, dt);

      // Smooth 360-degree vertical rotation (~1 revolution every 15s at idle speed)
      const baseOmega = (Math.PI * 2) / 15;
      spinAccum += baseOmega * speedFactor * dt;
      prismGroup.rotation.y = spinAccum;

      // Gentle floating levitation + damped mouse/focus tilt
      rootGroup.position.y = Math.sin(elapsed * 1.15) * 0.125;

      const focusTiltOffset = focus === 'email' ? 0.11 : focus === 'password' ? -0.09 : 0;
      const desiredRotX = 0.18 + Math.sin(elapsed * 0.65) * 0.05 + pointerNormY * 0.18;
      const desiredRotZ = -0.06 + Math.cos(elapsed * 0.5) * 0.04 - pointerNormX * 0.14 + focusTiltOffset;

      smoothRotX = THREE.MathUtils.damp(smoothRotX, desiredRotX, 5.0, dt);
      smoothRotZ = THREE.MathUtils.damp(smoothRotZ, desiredRotZ, 5.0, dt);
      prismGroup.rotation.x = smoothRotX;
      prismGroup.rotation.z = smoothRotZ;

      const desiredScale = auth === 'success' ? 1.08 : auth === 'loading' ? 1.04 : 1.0;
      smoothScale = THREE.MathUtils.damp(smoothScale, desiredScale, 4.5, dt);
      rootGroup.scale.setScalar(smoothScale);

      // Shift refraction lighting dynamically across crystal faces
      cyanLight.position.x = -2.4 * Math.cos(elapsed * 0.55) + pointerNormX * 0.9;
      cyanLight.position.y = 1.1 + Math.sin(elapsed * 0.7) * 0.7;
      violetLight.position.x = 2.4 * Math.cos(elapsed * 0.48) - pointerNormX * 0.8;
      violetLight.position.y = -0.9 + Math.cos(elapsed * 0.62) * 0.65;

      const cyanFocusBias = focus === 'email' ? 1.45 : focus === 'password' ? 0.75 : 1.0;
      const violetFocusBias = focus === 'password' ? 1.5 : focus === 'email' ? 0.82 : 1.0;
      cyanLight.intensity = (isLight ? 4.8 : 6.2) * lightIntensityBoost * cyanFocusBias;
      violetLight.intensity = (isLight ? 5.2 : 6.5) * lightIntensityBoost * violetFocusBias;
      magentaRimLight.intensity = (isLight ? 3.5 : 4.4) * lightIntensityBoost;

      // Soft pulsing glow on crystal inner core and bevel edges
      const pulse = 0.5 + 0.5 * Math.sin(elapsed * 1.9);
      innerMat.emissiveIntensity = (0.75 + pulse * 0.35) * lightIntensityBoost;
      outerMat.emissiveIntensity = isLight ? 0.14 : 0.2 + pulse * 0.08 * lightIntensityBoost;

      if (isLight) {
        edgesMat.color.lerp(edgeLightModeColor, 0.08);
        edgesMat.blending = THREE.NormalBlending;
        edgesMat.opacity = 0.52 + pulse * 0.16;
      } else {
        const desiredEdge = focus === 'password' ? edgeVioletColor : edgeCyanColor;
        edgesMat.color.lerp(desiredEdge, 0.06);
        edgesMat.blending = THREE.AdditiveBlending;
        edgesMat.opacity = (0.48 + pulse * 0.22) * Math.min(1.3, lightIntensityBoost);
      }

      // Independent orbital ring rotation
      for (let i = 0; i < ringMeshes.length; i++) {
        const r = ringMeshes[i];
        r.mesh.rotation.z += r.speed * speedFactor * dt;
        r.mesh.rotation.y += r.speed * 0.35 * speedFactor * dt;
        r.mat.opacity = isLight
          ? r.baseOpacity * 0.85
          : Math.min(0.9, r.baseOpacity * (0.88 + pulse * 0.2) * lightIntensityBoost);
        r.mat.color.lerp(
          focus === 'password' && i === 0
            ? targetVioletColor
            : focus === 'email' && i === 1
              ? targetCyanColor
              : i % 2 === 0
                ? targetCyanColor
                : targetVioletColor,
          0.04,
        );
      }

      // Orbiting particles around crystal
      const posAttr = particleGeom.attributes.position as THREE.BufferAttribute;
      for (let i = 0; i < orbitCount; i++) {
        const seed = orbitSeeds[i];
        const ang = seed.theta + elapsed * seed.speed * speedFactor;
        const rDyn = seed.radius * (1 + Math.sin(elapsed * 0.8 + i) * 0.045);
        posAttr.setXYZ(
          i,
          Math.cos(ang) * rDyn,
          Math.sin(seed.phi + elapsed * 0.65 + i * 0.4) * 0.65 + Math.sin(ang * 2) * seed.yAmp,
          Math.sin(ang) * rDyn,
        );
      }
      posAttr.needsUpdate = true;
      particleMat.opacity = (isLight ? 0.52 : 0.78) * Math.min(1.2, lightIntensityBoost);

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

  // Clean, luminous static fallback when Reduce Motion is active or WebGL is unavailable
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
                ? 'drop-shadow(0 18px 34px rgba(59, 130, 246, 0.22))'
                : 'drop-shadow(0 0 38px rgba(0, 207, 255, 0.34)) drop-shadow(0 0 56px rgba(139, 53, 255, 0.28))',
          }}
        >
          <svg viewBox="0 0 220 220" className="w-full h-full" fill="none">
            <defs>
              <linearGradient id="staticPrismLeft" x1="110" y1="22" x2="36" y2="178" gradientUnits="userSpaceOnUse">
                <stop offset="0%" stopColor="#E0F7FF" stopOpacity="0.9" />
                <stop offset="50%" stopColor="#00CFFF" stopOpacity="0.65" />
                <stop offset="100%" stopColor="#8B35FF" stopOpacity="0.72" />
              </linearGradient>
              <linearGradient id="staticPrismRight" x1="110" y1="22" x2="184" y2="178" gradientUnits="userSpaceOnUse">
                <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.88" />
                <stop offset="52%" stopColor="#8B35FF" stopOpacity="0.64" />
                <stop offset="100%" stopColor="#00E5FF" stopOpacity="0.72" />
              </linearGradient>
              <linearGradient id="staticPrismBase" x1="36" y1="178" x2="184" y2="178" gradientUnits="userSpaceOnUse">
                <stop offset="0%" stopColor="#6366F1" stopOpacity="0.72" />
                <stop offset="50%" stopColor="#00E5FF" stopOpacity="0.58" />
                <stop offset="100%" stopColor="#B44CFF" stopOpacity="0.75" />
              </linearGradient>
            </defs>
            <ellipse
              cx="110"
              cy="116"
              rx="88"
              ry="34"
              transform="rotate(-18 110 116)"
              stroke="#00CFFF"
              strokeOpacity="0.45"
              strokeWidth="1.2"
            />
            <ellipse
              cx="110"
              cy="116"
              rx="92"
              ry="36"
              transform="rotate(24 110 116)"
              stroke="#8B35FF"
              strokeOpacity="0.4"
              strokeWidth="1.2"
            />
            <path d="M110 24L36 176L110 132V24Z" fill="url(#staticPrismLeft)" />
            <path d="M110 24L184 176L110 132V24Z" fill="url(#staticPrismRight)" />
            <path d="M36 176H184L110 132L36 176Z" fill="url(#staticPrismBase)" />
            <path
              d="M110 24L36 176H184L110 24Z"
              stroke="rgba(255,255,255,0.68)"
              strokeWidth="1.5"
              strokeLinejoin="round"
            />
            <line x1="110" y1="24" x2="110" y2="132" stroke="rgba(255,255,255,0.58)" strokeWidth="1.2" />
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
      {/* Soft ambient radial prism aura behind the 3D WebGL stage (never overlays canvas with backdrop-blur) */}
      <div
        className="pointer-events-none absolute inset-4 rounded-full blur-3xl transition-opacity duration-500"
        style={{
          background:
            theme === 'light'
              ? 'radial-gradient(circle, rgba(56,189,248,0.2) 0%, rgba(139,92,246,0.16) 45%, transparent 74%)'
              : 'radial-gradient(circle, rgba(0,207,255,0.22) 0%, rgba(139,53,255,0.2) 48%, transparent 74%)',
          opacity: authState === 'loading' ? 0.95 : 0.72,
        }}
      />
      <div ref={containerRef} className="relative z-10 w-full h-full" />
    </div>
  );
};
