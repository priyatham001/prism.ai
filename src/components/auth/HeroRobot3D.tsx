import React, { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';

export type PrismFocusZone = 'idle' | 'email' | 'password';
export type PrismAuthFeedback = 'idle' | 'loading' | 'success' | 'error';

export interface HeroRobot3DProps {
  reduceMotion?: boolean;
  focusZone?: PrismFocusZone;
  passwordVisible?: boolean;
  typingPulse?: number;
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

/**
 * Rounded rectangle path helper for the glossy black OLED face visor & screen.
 */
function createRoundedRectShape(width: number, height: number, radius: number): THREE.Shape {
  const s = new THREE.Shape();
  const hw = width * 0.5;
  const hh = height * 0.5;
  const r = Math.min(radius, hw, hh);
  s.moveTo(-hw + r, -hh);
  s.lineTo(hw - r, -hh);
  s.quadraticCurveTo(hw, -hh, hw, -hh + r);
  s.lineTo(hw, hh - r);
  s.quadraticCurveTo(hw, hh, hw - r, hh);
  s.lineTo(-hw + r, hh);
  s.quadraticCurveTo(-hw, hh, -hw, hh - r);
  s.lineTo(-hw, -hh + r);
  s.quadraticCurveTo(-hw, -hh, -hw + r, -hh);
  return s;
}

/**
 * Builds the smooth teardrop bell-dome robot torso via LatheGeometry.
 */
function createTorsoGeometry(): THREE.LatheGeometry {
  const points: THREE.Vector2[] = [
    new THREE.Vector2(0.0, -0.72),
    new THREE.Vector2(0.32, -0.72),
    new THREE.Vector2(0.55, -0.68),
    new THREE.Vector2(0.66, -0.58),
    new THREE.Vector2(0.675, -0.4),
    new THREE.Vector2(0.65, -0.15),
    new THREE.Vector2(0.59, 0.14),
    new THREE.Vector2(0.5, 0.42),
    new THREE.Vector2(0.38, 0.62),
    new THREE.Vector2(0.24, 0.72),
    new THREE.Vector2(0.11, 0.755),
    new THREE.Vector2(0.0, 0.76),
  ];
  const geom = new THREE.LatheGeometry(points, 56);
  geom.computeVertexNormals();
  return geom;
}

/**
 * Builds a smooth rounded pill/mitt arm via LatheGeometry.
 */
function createArmGeometry(): THREE.LatheGeometry {
  const points: THREE.Vector2[] = [
    new THREE.Vector2(0.0, -0.58),
    new THREE.Vector2(0.095, -0.56),
    new THREE.Vector2(0.165, -0.47),
    new THREE.Vector2(0.185, -0.32),
    new THREE.Vector2(0.165, -0.1),
    new THREE.Vector2(0.14, 0.08),
    new THREE.Vector2(0.115, 0.18),
    new THREE.Vector2(0.06, 0.23),
    new THREE.Vector2(0.0, 0.24),
  ];
  const geom = new THREE.LatheGeometry(points, 36);
  geom.computeVertexNormals();
  return geom;
}

/**
 * Builds one of the two subtle rounded ear crests along the upper-left/right crown of the head.
 */
function createEarCrestGeometry(): THREE.ExtrudeGeometry {
  const shape = new THREE.Shape();
  shape.moveTo(-0.24, -0.06);
  shape.quadraticCurveTo(-0.2, 0.24, -0.02, 0.29);
  shape.quadraticCurveTo(0.14, 0.28, 0.25, -0.02);
  shape.quadraticCurveTo(0.06, -0.12, -0.24, -0.06);

  const geom = new THREE.ExtrudeGeometry(shape, {
    depth: 0.22,
    bevelEnabled: true,
    bevelSegments: 8,
    steps: 1,
    bevelSize: 0.08,
    bevelThickness: 0.09,
    curveSegments: 24,
  });
  geom.center();
  geom.computeVertexNormals();
  return geom;
}

/**
 * Creates the subtle illuminated power icon texture centered on the torso front.
 */
function createPowerSymbolTexture(): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const cx = size * 0.5;
  const cy = size * 0.52;

  // Soft radial halo behind the power icon
  const halo = ctx.createRadialGradient(cx, cy, 4, cx, cy, 94);
  halo.addColorStop(0, 'rgba(235, 248, 255, 0.55)');
  halo.addColorStop(0.45, 'rgba(186, 230, 253, 0.16)');
  halo.addColorStop(1, 'rgba(255, 255, 255, 0)');
  ctx.fillStyle = halo;
  ctx.fillRect(0, 0, size, size);

  ctx.save();
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 17;
  ctx.lineCap = 'round';
  ctx.shadowColor = 'rgba(224, 247, 255, 0.92)';
  ctx.shadowBlur = 18;

  // Open circle arc
  ctx.beginPath();
  ctx.arc(cx, cy + 4, 46, -Math.PI * 0.3, Math.PI * 1.3, false);
  ctx.stroke();

  // Vertical power stem
  ctx.beginPath();
  ctx.moveTo(cx, cy - 52);
  ctx.lineTo(cx, cy - 8);
  ctx.stroke();
  ctx.restore();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Creates a soft radial contact shadow texture for the floor beneath the robot.
 */
function createContactShadowTexture(): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const half = size * 0.5;
  const grad = ctx.createRadialGradient(half, half, 8, half, half, half);
  grad.addColorStop(0, 'rgba(0, 0, 0, 0.72)');
  grad.addColorStop(0.42, 'rgba(0, 0, 0, 0.36)');
  grad.addColorStop(0.76, 'rgba(0, 0, 0, 0.1)');
  grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

interface FaceDrawParams {
  blinkAmount: number; // 0 = open, 1 = closed
  lookX: number; // -1..1
  lookY: number; // -1..1
  eyePower: number; // 0..1 entrance reveal
  smileOpen: number; // 0..1
  mood: 'neutral' | 'shy' | 'peek' | 'happy' | 'curious';
}

/**
 * Draws the glossy black screen facial expression (scanline cyan-blue eyes + friendly cyan smile)
 * onto an offscreen canvas texture to match the attached visual reference cleanly.
 */
function drawRobotFaceCanvas(ctx: CanvasRenderingContext2D, w: number, h: number, p: FaceDrawParams) {
  ctx.clearRect(0, 0, w, h);

  // Subtle dark OLED screen gradient background with soft rounded mask
  const pad = 10;
  const rw = w - pad * 2;
  const rh = h - pad * 2;
  const rad = 76;

  ctx.save();
  ctx.beginPath();
  ctx.roundRect(pad, pad, rw, rh, rad);
  ctx.clip();

  const bgGrad = ctx.createRadialGradient(w * 0.44, h * 0.32, 20, w * 0.5, h * 0.5, w * 0.68);
  bgGrad.addColorStop(0, '#0f1620');
  bgGrad.addColorStop(0.55, '#070a0f');
  bgGrad.addColorStop(1, '#040609');
  ctx.fillStyle = bgGrad;
  ctx.fillRect(0, 0, w, h);

  if (p.eyePower > 0.02) {
    const offsetX = p.lookX * 22;
    const offsetY = -p.lookY * 14;
    const leftEyeX = w * 0.33 + offsetX;
    const rightEyeX = w * 0.67 + offsetX;
    const eyeY = h * 0.45 + offsetY;
    const eyeW = 108;
    const baseEyeH = p.mood === 'peek' ? 76 : p.mood === 'shy' ? 42 : 66;
    const eyeH = Math.max(8, baseEyeH * (1 - p.blinkAmount * 0.92));

    ctx.globalAlpha = Math.min(1, p.eyePower);

    const drawSingleEye = (cx: number, cy: number) => {
      if (p.mood === 'happy' && p.blinkAmount < 0.4) {
        // Cheerful upward cyan ^ ^ arc eyes on auth success
        ctx.save();
        ctx.strokeStyle = '#22e2ff';
        ctx.lineWidth = 15;
        ctx.lineCap = 'round';
        ctx.shadowColor = 'rgba(0, 217, 255, 0.95)';
        ctx.shadowBlur = 24;
        ctx.beginPath();
        ctx.arc(cx, cy + 16, 42, Math.PI * 1.15, Math.PI * 1.85, false);
        ctx.stroke();
        ctx.restore();
        return;
      }

      ctx.save();
      // Ambient cyan outer bloom
      const glowGrad = ctx.createRadialGradient(cx, cy, 8, cx, cy, 82);
      glowGrad.addColorStop(0, 'rgba(28, 224, 255, 0.36)');
      glowGrad.addColorStop(0.55, 'rgba(14, 165, 233, 0.14)');
      glowGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = glowGrad;
      ctx.beginPath();
      ctx.arc(cx, cy, 82, 0, Math.PI * 2);
      ctx.fill();

      // Pill-rounded digital eye clip
      const cornerR = Math.min(24, eyeH * 0.48);
      ctx.beginPath();
      ctx.roundRect(cx - eyeW * 0.5, cy - eyeH * 0.5, eyeW, eyeH, cornerR);
      ctx.clip();

      const eyeGrad = ctx.createLinearGradient(cx, cy - eyeH * 0.5, cx, cy + eyeH * 0.5);
      eyeGrad.addColorStop(0, '#5ef2ff');
      eyeGrad.addColorStop(0.5, '#19d4ff');
      eyeGrad.addColorStop(1, '#0ca8e8');
      ctx.fillStyle = eyeGrad;
      ctx.fillRect(cx - eyeW * 0.5, cy - eyeH * 0.5, eyeW, eyeH);

      // Authentic horizontal scanline slits like the visual reference
      if (eyeH > 18) {
        ctx.fillStyle = 'rgba(4, 18, 32, 0.52)';
        const startY = Math.floor(cy - eyeH * 0.5);
        const endY = Math.ceil(cy + eyeH * 0.5);
        for (let sy = startY + 3; sy < endY; sy += 7) {
          ctx.fillRect(cx - eyeW * 0.5, sy, eyeW, 2.1);
        }
      }

      // Soft inner top highlight band
      ctx.fillStyle = 'rgba(255, 255, 255, 0.22)';
      ctx.fillRect(cx - eyeW * 0.36, cy - eyeH * 0.36, eyeW * 0.72, Math.max(3, eyeH * 0.14));
      ctx.restore();
    };

    drawSingleEye(leftEyeX, eyeY);
    drawSingleEye(rightEyeX, eyeY);

    // Friendly cyan smile centered under the eyes
    if (p.smileOpen > 0.04) {
      ctx.save();
      ctx.globalAlpha = Math.min(1, p.eyePower * p.smileOpen);
      const smileX = w * 0.5 + offsetX * 0.85;
      const smileY = h * 0.69 + offsetY * 0.75;
      const smileWidth = p.mood === 'happy' ? 48 : p.mood === 'curious' ? 30 : 38;
      const smileDip = p.mood === 'happy' ? 14 : p.mood === 'curious' ? 4 : 8.5;

      ctx.strokeStyle = '#2ee6ff';
      ctx.lineWidth = p.mood === 'happy' ? 10 : 8.5;
      ctx.lineCap = 'round';
      ctx.shadowColor = 'rgba(34, 211, 238, 0.9)';
      ctx.shadowBlur = 16;

      ctx.beginPath();
      ctx.moveTo(smileX - smileWidth, smileY - 2);
      ctx.quadraticCurveTo(smileX, smileY + smileDip, smileX + smileWidth, smileY - 2);
      ctx.stroke();
      ctx.restore();
    }
  }

  // Subtle curved glass sheen reflection across top-left corner of black screen
  const glassSheen = ctx.createLinearGradient(0, 0, w * 0.75, h * 0.65);
  glassSheen.addColorStop(0, 'rgba(255, 255, 255, 0.13)');
  glassSheen.addColorStop(0.28, 'rgba(255, 255, 255, 0.03)');
  glassSheen.addColorStop(0.6, 'rgba(255, 255, 255, 0)');
  ctx.fillStyle = glassSheen;
  ctx.fillRect(pad, pad, rw, rh);

  ctx.restore();
}

export const HeroRobot3D: React.FC<HeroRobot3DProps> = ({
  reduceMotion = false,
  focusZone = 'idle',
  passwordVisible = false,
  typingPulse = 0,
  authState = 'idle',
  theme = 'dark',
  className = '',
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [webglUnavailable, setWebglUnavailable] = useState(false);

  const reduceMotionRef = useRef(reduceMotion);
  const focusZoneRef = useRef<PrismFocusZone>(focusZone);
  const passwordVisibleRef = useRef(passwordVisible);
  const typingActivityRef = useRef(0);
  const authStateRef = useRef<PrismAuthFeedback>(authState);
  const themeRef = useRef<'dark' | 'light'>(theme);

  useEffect(() => {
    reduceMotionRef.current = reduceMotion;
  }, [reduceMotion]);

  useEffect(() => {
    focusZoneRef.current = focusZone;
  }, [focusZone]);

  useEffect(() => {
    passwordVisibleRef.current = passwordVisible;
  }, [passwordVisible]);

  useEffect(() => {
    if (typingPulse > 0) {
      typingActivityRef.current = 1;
    }
  }, [typingPulse]);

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

    const width = Math.max(64, container.clientWidth || 170);
    const height = Math.max(64, container.clientHeight || 180);
    const pixelRatio = Math.min(window.devicePixelRatio || 1, isSoftwareGl ? 1.25 : 2);

    renderer.setPixelRatio(pixelRatio);
    renderer.setSize(width, height, false);
    renderer.setClearColor(0x000000, 0);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.06;
    renderer.outputColorSpace = THREE.SRGBColorSpace;

    const canvas = renderer.domElement;
    canvas.style.width = '100%';
    canvas.style.height = '100%';
    canvas.style.display = 'block';
    canvas.style.pointerEvents = 'none';
    container.innerHTML = '';
    container.appendChild(canvas);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(31, width / height, 0.1, 40);
    camera.position.set(0, 0.34, 6.25);
    camera.lookAt(0, 0.14, 0);

    const pmremGenerator = new THREE.PMREMGenerator(renderer);
    let envRT: THREE.WebGLRenderTarget | null = null;
    let roomEnv: RoomEnvironment | null = null;
    try {
      roomEnv = new RoomEnvironment();
      envRT = pmremGenerator.fromScene(roomEnv, 0.04);
      scene.environment = envRT.texture;
    } catch {
      // Studio directional lights provide clean fallback illumination
    }

    // Three-point + subtle cyan-blue rim lighting for crisp porcelain white contrast
    const hemiLight = new THREE.HemisphereLight(0xf8fafc, 0x1e293b, 0.72);
    scene.add(hemiLight);

    const keyLight = new THREE.DirectionalLight(0xffffff, 2.05);
    keyLight.position.set(-2.9, 4.2, 4.4);
    scene.add(keyLight);

    const fillLight = new THREE.DirectionalLight(0xdbeafe, 0.75);
    fillLight.position.set(3.4, 1.4, 2.6);
    scene.add(fillLight);

    const rimLight = new THREE.DirectionalLight(0x93c5fd, 1.35);
    rimLight.position.set(1.6, 2.8, -3.6);
    scene.add(rimLight);

    const stageGlowLight = new THREE.PointLight(0x38bdf8, 0.9, 8, 2);
    stageGlowLight.position.set(0.35, 0.85, 2.2);
    scene.add(stageGlowLight);

    // Reusable studio materials
    const whiteShellMat = new THREE.MeshPhysicalMaterial({
      color: new THREE.Color('#f4f6f9'),
      roughness: 0.18,
      metalness: 0.03,
      clearcoat: 0.86,
      clearcoatRoughness: 0.14,
      envMapIntensity: 0.95,
    });

    const darkJointMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#1f242c'),
      roughness: 0.42,
      metalness: 0.52,
    });

    const visorBezelMat = new THREE.MeshPhysicalMaterial({
      color: new THREE.Color('#070a0f'),
      roughness: 0.06,
      metalness: 0.15,
      clearcoat: 1.0,
      clearcoatRoughness: 0.04,
      envMapIntensity: 1.15,
    });

    const wheelTireMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#272b33'),
      roughness: 0.48,
      metalness: 0.3,
    });

    const wheelHubMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#9ca3af'),
      roughness: 0.28,
      metalness: 0.65,
    });

    // Root stage container
    const stageGroup = new THREE.Group();
    scene.add(stageGroup);

    // Soft radial contact shadow on floor
    const shadowTex = createContactShadowTexture();
    const shadowGeom = new THREE.PlaneGeometry(2.35, 1.45);
    const shadowMat = new THREE.MeshBasicMaterial({
      map: shadowTex ?? undefined,
      transparent: true,
      opacity: 0.62,
      depthWrite: false,
    });
    const shadowMesh = new THREE.Mesh(shadowGeom, shadowMat);
    shadowMesh.rotation.x = -Math.PI * 0.5;
    shadowMesh.position.set(0, -1.04, 0.05);
    stageGroup.add(shadowMesh);

    // Animated robot root
    const robotRoot = new THREE.Group();
    robotRoot.position.set(0, -0.02, 0);
    stageGroup.add(robotRoot);

    // -------------------------------------------------------------------------
    // TORSO + CHEST DETAILS + WHEELS
    // -------------------------------------------------------------------------
    const torsoGroup = new THREE.Group();
    torsoGroup.position.set(0, -0.28, 0);
    robotRoot.add(torsoGroup);

    const torsoGeom = createTorsoGeometry();
    const torsoMesh = new THREE.Mesh(torsoGeom, whiteShellMat);
    torsoGroup.add(torsoMesh);

    // Subtle upper-chest indicator dot (matching reference chest highlight)
    const chestDotGeom = new THREE.SphereGeometry(0.022, 16, 16);
    const chestDotMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color('#ffffff'),
      toneMapped: false,
    });
    const chestDot = new THREE.Mesh(chestDotGeom, chestDotMat);
    chestDot.position.set(0, 0.41, 0.49);
    torsoGroup.add(chestDot);

    // Subtle illuminated power icon centered lower-front on torso
    const powerTex = createPowerSymbolTexture();
    const powerGeom = new THREE.PlaneGeometry(0.32, 0.32);
    const powerMat = new THREE.MeshBasicMaterial({
      map: powerTex ?? undefined,
      transparent: true,
      opacity: 0.94,
      depthWrite: false,
      toneMapped: false,
    });
    const powerMesh = new THREE.Mesh(powerGeom, powerMat);
    powerMesh.position.set(0, -0.27, 0.665);
    powerMesh.rotation.x = -0.14;
    torsoGroup.add(powerMesh);

    // Subtle dual bottom wheel feet tucked beneath the lower skirt
    const wheelGeom = new THREE.CylinderGeometry(0.115, 0.115, 0.09, 28);
    const hubGeom = new THREE.CylinderGeometry(0.052, 0.052, 0.096, 20);
    const wheelOffsets = [-0.34, 0.34];
    for (const wx of wheelOffsets) {
      const wheelPivot = new THREE.Group();
      wheelPivot.position.set(wx, -0.66, 0.2);
      wheelPivot.rotation.z = Math.PI * 0.5;
      const tire = new THREE.Mesh(wheelGeom, wheelTireMat);
      const hub = new THREE.Mesh(hubGeom, wheelHubMat);
      wheelPivot.add(tire, hub);
      torsoGroup.add(wheelPivot);
    }

    // -------------------------------------------------------------------------
    // COMPACT ROUNDED ARMS
    // -------------------------------------------------------------------------
    const armGeom = createArmGeometry();

    // Viewer-left arm (relaxed side pose)
    const leftArmPivot = new THREE.Group();
    leftArmPivot.position.set(-0.56, 0.27, 0.04);
    torsoGroup.add(leftArmPivot);
    const leftArmMesh = new THREE.Mesh(armGeom, whiteShellMat);
    leftArmMesh.position.set(0, -0.16, 0);
    leftArmPivot.add(leftArmMesh);
    leftArmPivot.rotation.set(0.1, 0, -0.36);

    // Viewer-right arm (friendly slight raised greeting wave like reference)
    const rightArmPivot = new THREE.Group();
    rightArmPivot.position.set(0.56, 0.25, 0.06);
    torsoGroup.add(rightArmPivot);
    const rightArmMesh = new THREE.Mesh(armGeom, whiteShellMat);
    rightArmMesh.position.set(0, -0.16, 0);
    rightArmPivot.add(rightArmMesh);
    rightArmPivot.rotation.set(-0.24, 0.12, 1.04);

    // -------------------------------------------------------------------------
    // NECK JOINT + LARGE ROUNDED-RECTANGULAR HEAD + EAR DETAILS + OLED FACE
    // -------------------------------------------------------------------------
    const neckGeom = new THREE.CylinderGeometry(0.125, 0.145, 0.26, 28);
    const neckMesh = new THREE.Mesh(neckGeom, darkJointMat);
    neckMesh.position.set(0, 0.54, 0);
    robotRoot.add(neckMesh);

    const headPivot = new THREE.Group();
    headPivot.position.set(0, 0.96, 0.02);
    robotRoot.add(headPivot);

    // Rounded rectangular main head
    const headGeom = new RoundedBoxGeometry(1.48, 1.18, 0.92, 8, 0.34);
    const headMesh = new THREE.Mesh(headGeom, whiteShellMat);
    headPivot.add(headMesh);

    // Subtle sculpted top ear crests (matching the reference robot crown silhouette)
    const crestGeom = createEarCrestGeometry();
    const leftCrest = new THREE.Mesh(crestGeom, whiteShellMat);
    leftCrest.position.set(-0.46, 0.54, -0.05);
    leftCrest.rotation.set(-0.18, 0.18, 0.22);
    headPivot.add(leftCrest);

    const rightCrest = new THREE.Mesh(crestGeom, whiteShellMat);
    rightCrest.position.set(0.46, 0.54, -0.05);
    rightCrest.rotation.set(-0.18, -0.18, -0.22);
    headPivot.add(rightCrest);

    // Small circular side ear caps
    const earOuterGeom = new THREE.CylinderGeometry(0.19, 0.2, 0.1, 32);
    const earRingGeom = new THREE.TorusGeometry(0.12, 0.014, 12, 32);
    const earRingMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#cbd5e1'),
      roughness: 0.32,
      metalness: 0.2,
    });

    for (const side of [-1, 1] as const) {
      const earGroup = new THREE.Group();
      earGroup.position.set(side * 0.74, 0.02, -0.02);
      const earCap = new THREE.Mesh(earOuterGeom, whiteShellMat);
      earCap.rotation.z = Math.PI * 0.5;
      const earRing = new THREE.Mesh(earRingGeom, earRingMat);
      earRing.rotation.y = Math.PI * 0.5;
      earRing.position.x = side * 0.052;
      earGroup.add(earCap, earRing);
      headPivot.add(earGroup);
    }

    // Glossy black face bezel
    const visorShape = createRoundedRectShape(1.18, 0.88, 0.24);
    const visorGeom = new THREE.ExtrudeGeometry(visorShape, {
      depth: 0.06,
      bevelEnabled: true,
      bevelSegments: 6,
      steps: 1,
      bevelSize: 0.032,
      bevelThickness: 0.032,
      curveSegments: 24,
    });
    visorGeom.center();
    const visorMesh = new THREE.Mesh(visorGeom, visorBezelMat);
    visorMesh.position.set(0, -0.01, 0.435);
    headPivot.add(visorMesh);

    // Animated OLED cyan eyes + friendly smile CanvasTexture
    const faceCanvas = document.createElement('canvas');
    faceCanvas.width = 512;
    faceCanvas.height = 384;
    const faceCtx = faceCanvas.getContext('2d');
    const faceTex = new THREE.CanvasTexture(faceCanvas);
    faceTex.colorSpace = THREE.SRGBColorSpace;
    faceTex.minFilter = THREE.LinearFilter;
    faceTex.magFilter = THREE.LinearFilter;

    const screenGeom = new THREE.PlaneGeometry(1.12, 0.84);
    const screenMat = new THREE.MeshBasicMaterial({
      map: faceTex,
      transparent: true,
      toneMapped: false,
    });
    const screenMesh = new THREE.Mesh(screenGeom, screenMat);
    screenMesh.position.set(0, -0.01, 0.49);
    headPivot.add(screenMesh);

    if (faceCtx) {
      drawRobotFaceCanvas(faceCtx, faceCanvas.width, faceCanvas.height, {
        blinkAmount: 0,
        lookX: 0.14,
        lookY: 0,
        eyePower: 0.1,
        smileOpen: 0.1,
        mood: 'neutral',
      });
      faceTex.needsUpdate = true;
    }

    if (!isSoftwareGl) {
      try {
        renderer.compile(scene, camera);
      } catch {
        // Non-fatal
      }
    }

    let pointerNormX = 0;
    let pointerNormY = 0;
    const handlePointerMove = (e: PointerEvent) => {
      if (isCoarsePointer || e.pointerType === 'touch') return;
      const rect = container.getBoundingClientRect();
      const vw = Math.max(1, window.innerWidth);
      const vh = Math.max(1, window.innerHeight);
      // Center reference bias around the robot stage while reacting naturally across screen
      const rx = (e.clientX - (rect.left + rect.width * 0.5)) / (vw * 0.55);
      const ry = (e.clientY - (rect.top + rect.height * 0.5)) / (vh * 0.55);
      pointerNormX = THREE.MathUtils.clamp(rx, -1, 1);
      pointerNormY = THREE.MathUtils.clamp(ry, -1, 1);
    };

    const handlePointerLeave = () => {
      pointerNormX = 0;
      pointerNormY = 0;
    };

    const handleResize = () => {
      if (!container || !renderer) return;
      const nextW = Math.max(64, container.clientWidth);
      const nextH = Math.max(64, container.clientHeight);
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

    // Smoothed procedural animation state
    let entranceScale = 0.84;
    let entranceLift = -0.24;
    let eyePower = 0.05;
    let smileOpen = 0.0;
    let blinkTimer = 2.1;
    let blinkProgress = 0; // > 0 when actively blinking
    let smoothHeadYaw = 0.14;
    let smoothHeadPitch = 0.04;
    let smoothHeadRoll = -0.05;
    let smoothBodyYaw = 0.16;
    let smoothLookX = 0.15;
    let smoothLookY = 0.0;
    let smoothLeftArmZ = -0.36;
    let smoothRightArmZ = 1.04;
    let smoothRightArmX = -0.24;
    let successElapsed = 0;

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
      const pwdVisible = passwordVisibleRef.current;
      const auth = authStateRef.current;

      // Decay typing pulse smoothly
      if (typingActivityRef.current > 0) {
        typingActivityRef.current = Math.max(0, typingActivityRef.current - dt * 1.9);
      }
      const typing = typingActivityRef.current;

      // 1. Entrance choreography: smooth scale + float + eye illumination + smile
      entranceScale = THREE.MathUtils.damp(entranceScale, 1.0, 5.2, dt);
      entranceLift = THREE.MathUtils.damp(entranceLift, 0, 5.2, dt);
      if (elapsed > 0.12) {
        eyePower = THREE.MathUtils.damp(eyePower, 1.0, 4.4, dt);
      }
      if (elapsed > 0.36) {
        smileOpen = THREE.MathUtils.damp(smileOpen, 1.0, 4.0, dt);
      }

      // 2. Natural periodic eye blink
      blinkTimer -= dt;
      if (blinkTimer <= 0 && blinkProgress === 0) {
        blinkProgress = 0.001;
      }
      let blinkAmount = 0;
      if (blinkProgress > 0) {
        blinkProgress += dt * 5.6;
        if (blinkProgress >= 1) {
          blinkProgress = 0;
          blinkTimer = 2.8 + Math.random() * 2.6;
          blinkAmount = 0;
        } else {
          blinkAmount = Math.sin(blinkProgress * Math.PI);
        }
      }

      // 3. Determine expressive pose targets per form & auth state
      let targetBodyYaw = 0.16 + pointerNormX * 0.08;
      let targetHeadYaw = 0.12 + pointerNormX * 0.2;
      let targetHeadPitch = 0.02 + pointerNormY * 0.1;
      let targetHeadRoll = -0.045 + Math.sin(elapsed * 0.9) * 0.035;
      let targetLookX = 0.14 + Math.sin(elapsed * 0.55) * 0.08 + pointerNormX * 0.38;
      let targetLookY = -pointerNormY * 0.35;
      let targetLeftArmZ = -0.36 + Math.sin(elapsed * 1.35) * 0.045;
      let targetRightArmZ = 1.02 + Math.sin(elapsed * 2.1) * 0.08;
      let targetRightArmX = -0.22;
      let mood: FaceDrawParams['mood'] = 'neutral';

      if (focus === 'email') {
        // Turns gently toward right login form with attentive eyes
        targetBodyYaw = 0.26;
        targetHeadYaw = 0.34;
        targetHeadPitch = 0.04 + typing * 0.05;
        targetHeadRoll = -0.04;
        targetLookX = 0.58;
        targetLookY = -0.04 + Math.sin(elapsed * 3.5) * 0.04 * typing;
        targetRightArmZ = 1.12 + typing * 0.12;
      } else if (focus === 'password') {
        if (pwdVisible) {
          // Peeks curiously toward password field when user toggles visibility
          mood = 'peek';
          targetBodyYaw = 0.24;
          targetHeadYaw = 0.36;
          targetHeadPitch = 0.07;
          targetHeadRoll = 0.06;
          targetLookX = 0.62;
          targetLookY = 0.08;
          targetRightArmZ = 0.86;
          targetRightArmX = -0.32;
        } else {
          // Playful shy / privacy look-away when entering hidden password
          mood = 'shy';
          targetBodyYaw = -0.06;
          targetHeadYaw = -0.28;
          targetHeadPitch = -0.14;
          targetHeadRoll = 0.12;
          targetLookX = -0.45;
          targetLookY = 0.38;
          targetLeftArmZ = -0.58;
          targetRightArmZ = 1.48;
          targetRightArmX = -0.62;
        }
      } else if (auth === 'error') {
        mood = 'curious';
        targetHeadRoll = 0.14;
        targetHeadPitch = 0.06;
        targetLookX = 0.25;
      }

      if (auth === 'loading') {
        targetHeadPitch = Math.sin(elapsed * 5.2) * 0.06;
        targetRightArmZ = 1.24 + Math.sin(elapsed * 4.5) * 0.14;
        stageGlowLight.intensity = 1.25 + Math.sin(elapsed * 6) * 0.25;
        powerMat.opacity = 0.82 + Math.sin(elapsed * 6) * 0.18;
      } else if (auth === 'success') {
        successElapsed += dt;
        mood = 'happy';
        targetBodyYaw = 0.08;
        targetHeadYaw = 0.1;
        targetHeadPitch = Math.sin(successElapsed * 8) * 0.11;
        targetHeadRoll = Math.sin(successElapsed * 5) * 0.06;
        targetRightArmZ = 1.42 + Math.sin(successElapsed * 11) * 0.32;
        targetRightArmX = -0.42;
        targetLeftArmZ = -0.52 - Math.sin(successElapsed * 9) * 0.14;
        stageGlowLight.intensity = 1.45;
        powerMat.opacity = 1.0;
      } else {
        successElapsed = 0;
        stageGlowLight.intensity = THREE.MathUtils.damp(stageGlowLight.intensity, 0.85, 4, dt);
        powerMat.opacity = 0.92 + Math.sin(elapsed * 1.8) * 0.07;
      }

      // 4. Damped transforms (GC-free smooth physics feel)
      smoothBodyYaw = THREE.MathUtils.damp(smoothBodyYaw, targetBodyYaw, 5.2, dt);
      smoothHeadYaw = THREE.MathUtils.damp(smoothHeadYaw, targetHeadYaw, 6.2, dt);
      smoothHeadPitch = THREE.MathUtils.damp(smoothHeadPitch, targetHeadPitch, 6.0, dt);
      smoothHeadRoll = THREE.MathUtils.damp(smoothHeadRoll, targetHeadRoll, 5.8, dt);
      smoothLookX = THREE.MathUtils.damp(smoothLookX, targetLookX, 7.5, dt);
      smoothLookY = THREE.MathUtils.damp(smoothLookY, targetLookY, 7.5, dt);
      smoothLeftArmZ = THREE.MathUtils.damp(smoothLeftArmZ, targetLeftArmZ, 6.0, dt);
      smoothRightArmZ = THREE.MathUtils.damp(smoothRightArmZ, targetRightArmZ, 6.6, dt);
      smoothRightArmX = THREE.MathUtils.damp(smoothRightArmX, targetRightArmX, 6.6, dt);

      const floatY = Math.sin(elapsed * 1.65) * 0.042;
      const breathScale = 1 + Math.sin(elapsed * 1.65) * 0.008;

      robotRoot.position.y = -0.02 + entranceLift + floatY;
      robotRoot.scale.set(
        entranceScale * breathScale,
        entranceScale * (2 - breathScale),
        entranceScale * breathScale,
      );
      robotRoot.rotation.y = smoothBodyYaw;

      headPivot.rotation.set(smoothHeadPitch, smoothHeadYaw, smoothHeadRoll);
      leftArmPivot.rotation.z = smoothLeftArmZ;
      rightArmPivot.rotation.z = smoothRightArmZ;
      rightArmPivot.rotation.x = smoothRightArmX;

      // Ground contact shadow stays grounded and softly responds to float elevation
      const shadowScale = 1 - floatY * 1.2;
      shadowMesh.scale.set(shadowScale, shadowScale, 1);
      shadowMat.opacity = 0.62 - floatY * 1.4;

      // Update OLED facial expression texture
      if (faceCtx) {
        drawRobotFaceCanvas(faceCtx, faceCanvas.width, faceCanvas.height, {
          blinkAmount,
          lookX: smoothLookX,
          lookY: smoothLookY,
          eyePower,
          smileOpen,
          mood,
        });
        faceTex.needsUpdate = true;
      }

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

      torsoGeom.dispose();
      armGeom.dispose();
      crestGeom.dispose();
      headGeom.dispose();
      earOuterGeom.dispose();
      earRingGeom.dispose();
      visorGeom.dispose();
      screenGeom.dispose();
      neckGeom.dispose();
      chestDotGeom.dispose();
      powerGeom.dispose();
      wheelGeom.dispose();
      hubGeom.dispose();
      shadowGeom.dispose();

      whiteShellMat.dispose();
      darkJointMat.dispose();
      earRingMat.dispose();
      visorBezelMat.dispose();
      screenMat.dispose();
      wheelTireMat.dispose();
      wheelHubMat.dispose();
      chestDotMat.dispose();
      powerMat.dispose();
      shadowMat.dispose();

      faceTex.dispose();
      powerTex?.dispose();
      shadowTex?.dispose();

      roomEnv?.dispose?.();
      envRT?.dispose();
      pmremGenerator.dispose();
      renderer?.dispose();
      if (canvas.parentNode === container) {
        container.removeChild(canvas);
      }
    };
  }, [reduceMotion]);

  // Crisp, studio-accurate static fallback when Reduce Motion is enabled or WebGL is unavailable
  if (reduceMotion || webglUnavailable) {
    return (
      <div
        className={`relative flex items-center justify-center select-none ${className}`}
        aria-hidden="true"
      >
        <div className="relative flex items-center justify-center w-full h-full max-w-full max-h-full">
          <svg viewBox="0 0 280 330" className="w-full h-full drop-shadow-[0_24px_34px_rgba(0,0,0,0.55)]" fill="none">
            <defs>
              <radialGradient id="robotBodyGrad" cx="38%" cy="30%" r="72%">
                <stop offset="0%" stopColor="#ffffff" />
                <stop offset="68%" stopColor="#eef2f7" />
                <stop offset="100%" stopColor="#cbd5e1" />
              </radialGradient>
              <linearGradient id="robotVisorGrad" x1="82" y1="68" x2="212" y2="162" gradientUnits="userSpaceOnUse">
                <stop offset="0%" stopColor="#1c2430" />
                <stop offset="50%" stopColor="#090c11" />
                <stop offset="100%" stopColor="#05070a" />
              </linearGradient>
              <radialGradient id="robotFloorShadow" cx="50%" cy="50%" r="50%">
                <stop offset="0%" stopColor="#000000" stopOpacity="0.65" />
                <stop offset="100%" stopColor="#000000" stopOpacity="0" />
              </radialGradient>
            </defs>

            {/* Soft ground contact shadow */}
            <ellipse cx="144" cy="304" rx="68" ry="14" fill="url(#robotFloorShadow)" />

            {/* Subtle wheels */}
            <circle cx="106" cy="292" r="11" fill="#272b33" />
            <circle cx="106" cy="292" r="4.5" fill="#9ca3af" />
            <circle cx="176" cy="292" r="11" fill="#272b33" />
            <circle cx="176" cy="292" r="4.5" fill="#9ca3af" />

            {/* Right greeting arm */}
            <rect
              x="192"
              y="168"
              width="32"
              height="62"
              rx="16"
              transform="rotate(42 208 198)"
              fill="url(#robotBodyGrad)"
            />

            {/* Torso dome */}
            <path
              d="M84 282C84 218 104 176 142 176C180 176 198 218 198 282C198 292 176 296 142 296C108 296 84 292 84 282Z"
              fill="url(#robotBodyGrad)"
            />

            {/* Left relaxed arm */}
            <rect
              x="56"
              y="206"
              width="32"
              height="66"
              rx="16"
              transform="rotate(20 72 238)"
              fill="url(#robotBodyGrad)"
            />

            {/* Power symbol on torso */}
            <path
              d="M134 252A11 11 0 1 0 150 252"
              stroke="#ffffff"
              strokeWidth="3.2"
              strokeLinecap="round"
            />
            <line x1="142" y1="244" x2="142" y2="256" stroke="#ffffff" strokeWidth="3.2" strokeLinecap="round" />

            {/* Neck */}
            <rect x="131" y="158" width="22" height="22" rx="6" fill="#22262e" />

            {/* Top ear crests */}
            <path d="M84 68C84 44 104 42 120 62Z" fill="url(#robotBodyGrad)" />
            <path d="M204 68C204 44 184 42 168 62Z" fill="url(#robotBodyGrad)" />

            {/* Side ear hub */}
            <circle cx="77" cy="112" r="14" fill="url(#robotBodyGrad)" />
            <circle cx="75" cy="112" r="8" stroke="#cbd5e1" strokeWidth="1.4" />

            {/* Main head shell */}
            <rect x="78" y="54" width="136" height="112" rx="34" fill="url(#robotBodyGrad)" />

            {/* Glossy black screen */}
            <rect x="92" y="68" width="112" height="84" rx="22" fill="url(#robotVisorGrad)" />

            {/* Cyan digital eyes */}
            <rect x="110" y="96" width="28" height="20" rx="8" fill="#1ed6ff" />
            <rect x="158" y="96" width="28" height="20" rx="8" fill="#1ed6ff" />
            {/* Friendly cyan smile */}
            <path
              d="M138 128Q148 134 158 128"
              stroke="#2ee6ff"
              strokeWidth="3.2"
              strokeLinecap="round"
            />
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
      <div ref={containerRef} className="relative z-10 w-full h-full" />
    </div>
  );
};
