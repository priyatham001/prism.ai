import React, { useEffect, useRef, useState } from 'react';
import {
  AlertOctagon,
  AlertTriangle,
  Archive,
  ArrowRight,
  CheckCircle2,
  FileCode2,
  Files,
  FolderOpen,
  GitBranch,
  Loader2,
  X,
} from 'lucide-react';
import type { EndgameVisualSession, UploadVisualKind } from './uploadMetadata';

interface EndgameDisintegrationOverlayProps {
  session: EndgameVisualSession;
  onCancel: () => void;
  onEnterWorkspace: () => void;
}

interface StarDustParticle {
  // Normalized silhouette offset in [-260, +260] (matching 520x520 offscreen canvas)
  sx: number;
  sy: number;
  // 3D world position relative to canvas center
  x: number;
  y: number;
  z: number; // -260 (near camera) .. 0 (object plane) .. +360 (background)
  prevScreenX: number;
  prevScreenY: number;
  vx: number;
  vy: number;
  vz: number;
  releaseThreshold: number;
  released: boolean;
  baseSize: number;
  alpha: number;
  r: number;
  g: number;
  b: number;
  twinklePhase: number;
  curlOffset: number;
  glint: boolean;
  streamLane: number;
}

const OFFSCREEN_SIZE = 520;

function easeInOutCubic(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return c < 0.5 ? 4 * c * c * c : 1 - Math.pow(-2 * c + 2, 3) / 2;
}

function easeOutCubic(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return 1 - Math.pow(1 - c, 3);
}

function inferExtensionBadge(title: string): string {
  const dot = title.lastIndexOf('.');
  if (dot <= 0 || dot >= title.length - 1) return 'CODE';
  return title.slice(dot + 1, dot + 6).toUpperCase();
}

/**
 * Renders a crisp, high-resolution (520x520) dimensional 3D-styled upload object
 * with specular highlights, reflections, shadows, and clear recognizable geometry.
 */
function renderDimensionalObjectOffscreen(
  kind: UploadVisualKind,
  title: string,
): HTMLCanvasElement {
  const S = OFFSCREEN_SIZE;
  const off = document.createElement('canvas');
  off.width = S;
  off.height = S;
  const ctx = off.getContext('2d');
  if (!ctx) return off;

  ctx.clearRect(0, 0, S, S);
  const cx = S / 2;
  const cy = S / 2;

  const rrect = (x: number, y: number, w: number, h: number, r: number) => {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r);
    ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
  };

  // Subtle ambient contact shadow underneath object base
  const floorShadow = ctx.createRadialGradient(cx, cy + 166, 18, cx, cy + 166, 175);
  floorShadow.addColorStop(0, 'rgba(2, 6, 23, 0.72)');
  floorShadow.addColorStop(0.5, 'rgba(14, 165, 233, 0.16)');
  floorShadow.addColorStop(1, 'rgba(2, 6, 23, 0)');
  ctx.fillStyle = floorShadow;
  ctx.beginPath();
  ctx.ellipse(cx, cy + 166, 175, 34, 0, 0, Math.PI * 2);
  ctx.fill();

  if (kind === 'folder') {
    // Back depth plate with extruded top tab
    const backGrad = ctx.createLinearGradient(86, 108, 434, 386);
    backGrad.addColorStop(0, '#1e3a8a');
    backGrad.addColorStop(0.45, '#312e81');
    backGrad.addColorStop(1, '#090d1a');

    ctx.fillStyle = backGrad;
    ctx.strokeStyle = 'rgba(125, 211, 252, 0.85)';
    ctx.lineWidth = 3;

    // Folder tab silhouette + back wall
    ctx.beginPath();
    ctx.moveTo(108, 106);
    ctx.lineTo(222, 106);
    ctx.quadraticCurveTo(238, 106, 248, 124);
    ctx.lineTo(260, 142);
    ctx.lineTo(410, 142);
    ctx.quadraticCurveTo(436, 142, 436, 168);
    ctx.lineTo(436, 368);
    ctx.quadraticCurveTo(436, 394, 410, 394);
    ctx.lineTo(110, 394);
    ctx.quadraticCurveTo(84, 394, 84, 368);
    ctx.lineTo(84, 132);
    ctx.quadraticCurveTo(84, 106, 108, 106);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Inner stepped depth shadow
    ctx.fillStyle = 'rgba(2, 6, 23, 0.55)';
    rrect(100, 152, 320, 44, 10);
    ctx.fill();

    // Inner source-file sheets peeking out of the folder
    const sheets = [
      { x: 118, y: 126, w: 284, h: 66, c1: '#312e81', c2: '#1e1b4b', stroke: 'rgba(167,139,250,0.6)' },
      { x: 108, y: 140, w: 304, h: 66, c1: '#0284c7', c2: '#1e3a8a', stroke: 'rgba(125,211,252,0.75)' },
      { x: 98, y: 156, w: 324, h: 66, c1: '#bae6fd', c2: '#38bdf8', stroke: 'rgba(240,249,255,0.9)' },
    ];
    for (const sh of sheets) {
      const sg = ctx.createLinearGradient(sh.x, sh.y, sh.x + sh.w, sh.y + sh.h);
      sg.addColorStop(0, sh.c1);
      sg.addColorStop(1, sh.c2);
      ctx.fillStyle = sg;
      ctx.strokeStyle = sh.stroke;
      ctx.lineWidth = 2;
      rrect(sh.x, sh.y, sh.w, sh.h, 12);
      ctx.fill();
      ctx.stroke();
    }

    // Main front angled 3D folder flap (slight perspective trapezoid)
    const frontGrad = ctx.createLinearGradient(74, 178, 446, 404);
    frontGrad.addColorStop(0, '#38bdf8');
    frontGrad.addColorStop(0.28, '#2563eb');
    frontGrad.addColorStop(0.68, '#4338ca');
    frontGrad.addColorStop(1, '#0f172a');

    ctx.fillStyle = frontGrad;
    ctx.strokeStyle = 'rgba(224, 242, 254, 0.92)';
    ctx.lineWidth = 3.2;

    ctx.beginPath();
    ctx.moveTo(92, 184);
    ctx.lineTo(428, 184);
    ctx.quadraticCurveTo(450, 184, 446, 208);
    ctx.lineTo(432, 374);
    ctx.quadraticCurveTo(430, 398, 404, 398);
    ctx.lineTo(116, 398);
    ctx.quadraticCurveTo(90, 398, 88, 374);
    ctx.lineTo(74, 208);
    ctx.quadraticCurveTo(70, 184, 92, 184);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Specular diagonal glass reflection on front plate
    ctx.save();
    ctx.clip();
    const refl = ctx.createLinearGradient(90, 160, 330, 360);
    refl.addColorStop(0, 'rgba(255, 255, 255, 0.28)');
    refl.addColorStop(0.45, 'rgba(255, 255, 255, 0.06)');
    refl.addColorStop(1, 'rgba(255, 255, 255, 0)');
    ctx.fillStyle = refl;
    ctx.beginPath();
    ctx.moveTo(60, 170);
    ctx.lineTo(295, 170);
    ctx.lineTo(190, 410);
    ctx.lineTo(60, 410);
    ctx.closePath();
    ctx.fill();
    ctx.restore();

    // Crisp rim highlight line on top edge of front flap
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.72)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(100, 191);
    ctx.lineTo(420, 191);
    ctx.stroke();

    // Embossed dimensional code emblem on folder face
    ctx.fillStyle = 'rgba(240, 249, 255, 0.94)';
    ctx.font = '700 44px ui-monospace, SFMono-Regular, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('</>', cx, 294);
  } else if (kind === 'zip') {
    // 3D beveled metallic archive container
    const boxGrad = ctx.createLinearGradient(110, 74, 410, 424);
    boxGrad.addColorStop(0, '#38bdf8');
    boxGrad.addColorStop(0.32, '#2563eb');
    boxGrad.addColorStop(0.68, '#4f46e5');
    boxGrad.addColorStop(1, '#090d1a');
    ctx.fillStyle = boxGrad;
    ctx.strokeStyle = 'rgba(224, 242, 254, 0.92)';
    ctx.lineWidth = 3.2;
    rrect(112, 74, 296, 344, 34);
    ctx.fill();
    ctx.stroke();

    // Side/top inner bevel frame
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.28)';
    ctx.lineWidth = 2;
    rrect(126, 88, 268, 316, 26);
    ctx.stroke();

    // Specular diagonal glass sheen
    ctx.save();
    rrect(112, 74, 296, 344, 34);
    ctx.clip();
    const sheen = ctx.createLinearGradient(100, 70, 360, 280);
    sheen.addColorStop(0, 'rgba(255, 255, 255, 0.25)');
    sheen.addColorStop(0.55, 'rgba(255, 255, 255, 0.04)');
    sheen.addColorStop(1, 'rgba(255, 255, 255, 0)');
    ctx.fillStyle = sheen;
    ctx.fillRect(100, 70, 310, 220);
    ctx.restore();

    // Recessed central zipper track
    ctx.fillStyle = 'rgba(9, 13, 26, 0.88)';
    rrect(cx - 18, 92, 36, 308, 8);
    ctx.fill();

    // Alternating glowing zipper teeth
    for (let y = 104; y < 388; y += 16) {
      const leftTooth = (y / 16) % 2 === 0;
      ctx.fillStyle = leftTooth ? '#e0f2fe' : '#67e8f9';
      rrect(leftTooth ? cx - 14 : cx + 1, y, 13, 8, 2);
      ctx.fill();
    }

    // Center metallic zipper pull clasp + ZIP badge
    const claspGrad = ctx.createLinearGradient(cx - 46, cy - 30, cx + 46, cy + 36);
    claspGrad.addColorStop(0, '#fde68a');
    claspGrad.addColorStop(0.5, '#f59e0b');
    claspGrad.addColorStop(1, '#b45309');
    ctx.fillStyle = claspGrad;
    ctx.strokeStyle = 'rgba(254, 243, 199, 0.95)';
    ctx.lineWidth = 2.6;
    rrect(cx - 46, cy - 32, 92, 62, 14);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = '#090d1a';
    ctx.font = '800 24px ui-sans-serif, system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('ZIP', cx, cy);
  } else if (kind === 'github') {
    // Dimensional orbital repository sphere/medallion
    const outerGrad = ctx.createRadialGradient(cx - 48, cy - 58, 18, cx, cy, 174);
    outerGrad.addColorStop(0, '#67e8f9');
    outerGrad.addColorStop(0.32, '#3b82f6');
    outerGrad.addColorStop(0.68, '#312e81');
    outerGrad.addColorStop(1, '#090d1a');
    ctx.fillStyle = outerGrad;
    ctx.strokeStyle = 'rgba(224, 242, 254, 0.92)';
    ctx.lineWidth = 3.5;
    ctx.beginPath();
    ctx.arc(cx, cy - 8, 162, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // Inner specular ring
    ctx.strokeStyle = 'rgba(125, 211, 252, 0.55)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(cx, cy - 8, 134, 0, Math.PI * 2);
    ctx.stroke();

    // Tilted 3D orbit halo around medallion
    ctx.save();
    ctx.translate(cx, cy - 8);
    ctx.rotate(-0.34);
    ctx.strokeStyle = 'rgba(167, 139, 250, 0.72)';
    ctx.lineWidth = 2.6;
    ctx.beginPath();
    ctx.ellipse(0, 0, 198, 56, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();

    // Embossed branch & commit topology
    ctx.strokeStyle = '#f8fafc';
    ctx.lineWidth = 8;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(cx - 44, cy + 58);
    ctx.lineTo(cx - 44, cy - 72);
    ctx.moveTo(cx - 44, cy + 10);
    ctx.bezierCurveTo(cx - 44, cy - 30, cx + 52, cy - 6, cx + 52, cy - 52);
    ctx.stroke();

    const nodes = [
      [cx - 44, cy - 72, '#38bdf8'],
      [cx - 44, cy + 58, '#a78bfa'],
      [cx + 52, cy - 52, '#34d399'],
    ] as const;
    for (const [nx, ny, col] of nodes) {
      ctx.fillStyle = col;
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.arc(nx, ny, 17, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
  } else if (kind === 'multiple_files') {
    // 3 fanned 3D layered programming file cards
    const cards = [
      { dx: -54, dy: -22, rot: -0.13, c1: '#4338ca', c2: '#0f172a', stroke: 'rgba(167,139,250,0.75)' },
      { dx: 52, dy: -12, rot: 0.12, c1: '#2563eb', c2: '#0f172a', stroke: 'rgba(103,232,249,0.82)' },
      { dx: 0, dy: 12, rot: 0, c1: '#0284c7', c2: '#090d1a', stroke: 'rgba(224,242,254,0.95)' },
    ];
    for (const card of cards) {
      ctx.save();
      ctx.translate(cx + card.dx, cy + card.dy);
      ctx.rotate(card.rot);
      const grad = ctx.createLinearGradient(-105, -140, 105, 140);
      grad.addColorStop(0, card.c1);
      grad.addColorStop(1, card.c2);
      ctx.fillStyle = grad;
      ctx.strokeStyle = card.stroke;
      ctx.lineWidth = 2.8;
      rrect(-104, -138, 208, 276, 22);
      ctx.fill();
      ctx.stroke();

      // Luminous code syntax bars
      const bars = ['#e0f2fe', '#67e8f9', '#c4b5fd', '#6ee7b7', '#bae6fd', '#fde68a'];
      for (let b = 0; b < 6; b += 1) {
        ctx.fillStyle = bars[b];
        ctx.globalAlpha = 0.85;
        rrect(-72, -88 + b * 32, 86 + ((b * 37) % 64), 10, 5);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
      ctx.restore();
    }
  } else {
    // Dimensional single programming source file card with dog-ear fold & ext badge
    const fileGrad = ctx.createLinearGradient(126, 68, 394, 418);
    fileGrad.addColorStop(0, '#38bdf8');
    fileGrad.addColorStop(0.35, '#2563eb');
    fileGrad.addColorStop(0.7, '#312e81');
    fileGrad.addColorStop(1, '#090d1a');

    ctx.fillStyle = fileGrad;
    ctx.strokeStyle = 'rgba(224, 242, 254, 0.94)';
    ctx.lineWidth = 3.2;

    ctx.beginPath();
    ctx.moveTo(150, 68);
    ctx.lineTo(324, 68);
    ctx.lineTo(394, 138);
    ctx.lineTo(394, 390);
    ctx.quadraticCurveTo(394, 416, 368, 416);
    ctx.lineTo(150, 416);
    ctx.quadraticCurveTo(124, 416, 124, 390);
    ctx.lineTo(124, 94);
    ctx.quadraticCurveTo(124, 68, 150, 68);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Dog-ear fold corner
    ctx.fillStyle = 'rgba(224, 242, 254, 0.38)';
    ctx.beginPath();
    ctx.moveTo(324, 68);
    ctx.lineTo(324, 138);
    ctx.lineTo(394, 138);
    ctx.closePath();
    ctx.fill();

    // Syntax lines on file face
    const lineColors = ['#f8fafc', '#67e8f9', '#c4b5fd', '#6ee7b7', '#bae6fd', '#fde68a', '#38bdf8'];
    for (let i = 0; i < 7; i += 1) {
      ctx.fillStyle = lineColors[i];
      ctx.globalAlpha = 0.88;
      rrect(162, 166 + i * 28, 86 + ((i * 43) % 116), 11, 5.5);
      ctx.fill();
    }
    ctx.globalAlpha = 1;

    // File extension pill at bottom of card
    const ext = inferExtensionBadge(title);
    ctx.fillStyle = 'rgba(9, 13, 26, 0.85)';
    ctx.strokeStyle = 'rgba(103, 232, 249, 0.8)';
    ctx.lineWidth = 2;
    rrect(162, 360, 88, 34, 10);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#e0f2fe';
    ctx.font = '700 16px ui-monospace, SFMono-Regular, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(ext, 206, 377);
  }

  return off;
}

/**
 * Multi-octave deterministic spatial noise for organic ragged Thanos-style
 * edge fracture and disintegration fronts (never a straight geometric wipe).
 */
function edgeNoise(x: number, y: number): number {
  return (
    Math.sin(x * 0.032 + y * 0.019) * 0.09 +
    Math.cos(x * 0.068 - y * 0.054) * 0.055 +
    Math.sin((x + y) * 0.115) * 0.03
  );
}

export const EndgameDisintegrationOverlay: React.FC<EndgameDisintegrationOverlayProps> = ({
  session,
  onCancel,
  onEnterWorkspace,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const labelRef = useRef<HTMLDivElement | null>(null);
  const backdropRef = useRef<HTMLDivElement | null>(null);

  const [reducedMotion, setReducedMotion] = useState(false);
  const [visualCaption, setVisualCaption] = useState('Materializing uploaded project');

  const sessionRef = useRef(session);
  sessionRef.current = session;
  const onEnterRef = useRef(onEnterWorkspace);
  onEnterRef.current = onEnterWorkspace;

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    setReducedMotion(mq.matches);
    const onChange = (ev: MediaQueryListEvent) => setReducedMotion(ev.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  // Accessible auto-enter under prefers-reduced-motion once files/report complete
  useEffect(() => {
    if (!reducedMotion) return;
    if (session.stagePhase === 'completed' && session.finalReport) {
      const t = window.setTimeout(() => onEnterRef.current(), 900);
      return () => window.clearTimeout(t);
    }
    return undefined;
  }, [reducedMotion, session.finalReport, session.stagePhase]);

  useEffect(() => {
    if (reducedMotion) return;
    const container = containerRef.current;
    const canvas = canvasRef.current;
    if (!container || !canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let width = container.clientWidth || 960;
    let height = container.clientHeight || 640;
    let dpr = Math.min(window.devicePixelRatio || 1, 2);

    const resize = () => {
      width = container.clientWidth || 960;
      height = container.clientHeight || 640;
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();

    const resizeObs = new ResizeObserver(resize);
    resizeObs.observe(container);

    // 1. Render dimensional 520x520 source object & sample silhouette dust particles directly from it
    const offscreen = renderDimensionalObjectOffscreen(session.uploadKind, session.objectTitle);
    const workCanvas = document.createElement('canvas');
    workCanvas.width = OFFSCREEN_SIZE;
    workCanvas.height = OFFSCREEN_SIZE;
    const workCtx = workCanvas.getContext('2d');

    const offCtx = offscreen.getContext('2d');
    const imgData = offCtx?.getImageData(0, 0, OFFSCREEN_SIZE, OFFSCREEN_SIZE);

    const isLowPower =
      (typeof navigator !== 'undefined' &&
        typeof navigator.hardwareConcurrency === 'number' &&
        navigator.hardwareConcurrency <= 4) ||
      width < 640;
    const targetParticleCount = isLowPower ? 1500 : 3400;

    // Sample only actual silhouette pixels (exclude pure faint floor shadow below y=422)
    const rawPixels: Array<{ sx: number; sy: number; r: number; g: number; b: number }> = [];
    if (imgData) {
      const step = isLowPower ? 3 : 2;
      const d = imgData.data;
      for (let py = 20; py < OFFSCREEN_SIZE - 45; py += step) {
        for (let px = 20; px < OFFSCREEN_SIZE - 20; px += step) {
          const idx = (py * OFFSCREEN_SIZE + px) * 4;
          if (d[idx + 3] > 90) {
            rawPixels.push({
              sx: px - OFFSCREEN_SIZE / 2,
              sy: py - OFFSCREEN_SIZE / 2,
              r: d[idx],
              g: d[idx + 1],
              b: d[idx + 2],
            });
          }
        }
      }
    }

    // Fisher-Yates shuffle so uniform star-dust coverage spans entire silhouette
    for (let i = rawPixels.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      const tmp = rawPixels[i];
      rawPixels[i] = rawPixels[j];
      rawPixels[j] = tmp;
    }

    // Cosmic highlight colors (blue, cyan, violet, white) blended gently with silhouette RGB
    const dustHighlights: ReadonlyArray<readonly [number, number, number]> = [
      [103, 232, 249], // cyan
      [56, 189, 248],  // sky blue
      [167, 139, 250], // violet
      [248, 250, 252], // crisp white star-dust
    ];

    const particles: StarDustParticle[] = rawPixels
      .slice(0, targetParticleCount)
      .map((p, idx) => {
        // Right-top edge -> left-bottom progressive diagonal sweep with organic fractal noise
        const baseOrder =
          0.5 -
          ((p.sx * 0.85 - p.sy * 0.25) / (OFFSCREEN_SIZE * 0.86));
        const noisyOrder =
          baseOrder + edgeNoise(p.sx, p.sy) + (Math.random() - 0.5) * 0.08;
        const releaseThreshold = Math.max(0.015, Math.min(0.985, noisyOrder));

        // Subtle blend of original pixel hue & cosmic dust highlights
        const tint = dustHighlights[idx % dustHighlights.length];
        const blend = Math.random() < 0.42 ? 0.65 : 0.22;
        const r = Math.round(p.r * (1 - blend) + tint[0] * blend);
        const g = Math.round(p.g * (1 - blend) + tint[1] * blend);
        const b = Math.round(p.b * (1 - blend) + tint[2] * blend);

        // Multi-directional velocity distribution:
        // ~35% drift forward toward camera, ~40% sideways/upward curl, ~25% recede into background
        const dirRoll = Math.random();
        let vz = 0;
        let vx = 0;
        let vy = 0;
        if (dirRoll < 0.35) {
          vz = -(0.65 + Math.random() * 1.45); // toward viewer
          vx = (Math.random() - 0.25) * 1.5;
          vy = -0.35 - Math.random() * 1.1;
        } else if (dirRoll < 0.75) {
          vz = (Math.random() - 0.5) * 0.5;
          vx = (Math.random() < 0.72 ? 1 : -1) * (0.65 + Math.random() * 1.85);
          vy = (Math.random() - 0.62) * 1.4;
        } else {
          vz = 0.75 + Math.random() * 1.55; // into deep background
          vx = (Math.random() - 0.35) * 1.1;
          vy = -0.25 + (Math.random() - 0.5) * 0.9;
        }

        return {
          sx: p.sx,
          sy: p.sy,
          x: 0,
          y: 0,
          z: (Math.random() - 0.5) * 12,
          prevScreenX: 0,
          prevScreenY: 0,
          vx,
          vy,
          vz,
          releaseThreshold,
          released: false,
          baseSize: 0.6 + Math.random() * 1.65,
          alpha: 0.55 + Math.random() * 0.45,
          r,
          g,
          b,
          twinklePhase: Math.random() * Math.PI * 2,
          curlOffset: Math.random() * Math.PI * 2,
          glint: Math.random() < 0.14,
          streamLane: idx % 4,
        };
      });

    // Organic glowing energy cracks seeded along the leading dissolving edge
    const cracks: Array<{
      pts: Array<{ x: number; y: number }>;
      trigger: number;
      color: string;
    }> = [];
    const crackColors = ['#67e8f9', '#38bdf8', '#a78bfa', '#f8fafc'];
    for (let i = 0; i < 28; i += 1) {
      const sx = 175 - i * 11 + (Math.random() - 0.5) * 32;
      const sy = (Math.random() - 0.5) * 240;
      const pts: Array<{ x: number; y: number }> = [{ x: sx, y: sy }];
      let cxp = sx;
      let cyp = sy;
      for (let seg = 0; seg < 6; seg += 1) {
        cxp -= 14 + Math.random() * 24;
        cyp += (Math.random() - 0.5) * 44;
        pts.push({ x: cxp, y: cyp });
      }
      const order = 0.5 - ((sx * 0.85 - sy * 0.25) / (OFFSCREEN_SIZE * 0.86));
      cracks.push({
        pts,
        trigger: Math.max(0, Math.min(0.9, order)),
        color: crackColors[i % crackColors.length],
      });
    }

    // Precompute ragged grid erosion tiles aligned with particle releaseThreshold
    const EROSION_TILE = 7;
    const erosionCells: Array<{ px: number; py: number; threshold: number }> = [];
    for (let py = 0; py < OFFSCREEN_SIZE; py += EROSION_TILE) {
      for (let px = 0; px < OFFSCREEN_SIZE; px += EROSION_TILE) {
        const sx = px + EROSION_TILE / 2 - OFFSCREEN_SIZE / 2;
        const sy = py + EROSION_TILE / 2 - OFFSCREEN_SIZE / 2;
        const baseOrder =
          0.5 - ((sx * 0.85 - sy * 0.25) / (OFFSCREEN_SIZE * 0.86));
        const threshold = Math.max(
          0.01,
          Math.min(0.99, baseOrder + edgeNoise(sx, sy)),
        );
        erosionCells.push({ px, py, threshold });
      }
    }

    // Ambient floating cosmic embers around enlarged object before full disintegration
    const ambientMotes = Array.from({ length: isLowPower ? 36 : 72 }, () => ({
      angle: Math.random() * Math.PI * 2,
      radius: 0.44 + Math.random() * 0.34,
      speed: (0.12 + Math.random() * 0.24) * (Math.random() < 0.5 ? 1 : -1),
      size: 0.8 + Math.random() * 1.4,
      phase: Math.random() * Math.PI * 2,
      color: dustHighlights[Math.floor(Math.random() * dustHighlights.length)],
    }));

    const startTime = performance.now();
    let lastTime = startTime;
    let rafId = 0;
    let lastCaption = '';
    let finishedTransition = false;

    const setCaption = (txt: string) => {
      if (txt !== lastCaption) {
        lastCaption = txt;
        setVisualCaption(txt);
      }
    };

    const FOCAL_LENGTH = 560;

    const frame = (now: number) => {
      const dt = Math.min(0.045, Math.max(0.004, (now - lastTime) / 1000));
      lastTime = now;
      const t = (now - startTime) / 1000;
      const curSession = sessionRef.current;

      // Exact slow-motion cinematic timeline (overlapping smooth stages):
      // 0.0s -> 2.0s   : Object appearance at moderate scale (~46% of peak)
      // 1.8s -> 5.2s   : Dramatic enlargement toward camera (peak = 38-45% central height)
      // 5.0s -> 7.0s   : Enlarged object holds while glowing cracks ignite along edge
      // 6.8s -> 8.8s   : Initial edge dust detachment
      // 8.4s -> 15.8s  : Full slow-motion silhouette disintegration into star-dust
      // 15.5s -> 18.6s : Deep 3D floating star-dust field
      // 18.3s -> 20.3s : Particle convergence into digital streams & fade reveal of existing UI
      const appearAlpha = easeOutCubic(t / 1.15);
      const zoomProgress = easeInOutCubic((t - 1.8) / 3.4);
      const crackProgress = Math.max(0, Math.min(1, (t - 5.0) / 2.2));

      // Smooth non-linear disintegration curve: gentle start (6.8s–8.8s), sweeping full dissolve (8.8s–15.8s)
      let disint = 0;
      if (t >= 6.8) {
        const initialPhase = Math.max(0, Math.min(1, (t - 6.8) / 2.0));
        const mainSweep = Math.max(0, Math.min(1, (t - 8.6) / 7.2));
        disint = Math.min(
          1,
          easeInOutCubic(initialPhase) * 0.14 + easeInOutCubic(mainSweep) * 0.86,
        );
      }

      const transitionProgress = Math.max(0, Math.min(1, (t - 18.3) / 2.0));

      if (t >= 20.35 && !finishedTransition) {
        finishedTransition = true;
        onEnterRef.current();
        return;
      }

      // Honest status caption (never invents findings or delays real backend)
      if (curSession.stagePhase === 'error') {
        setCaption(curSession.errorMessage || 'Upload or analysis encountered an error');
      } else if (transitionProgress > 0.02) {
        setCaption('Converging into PRISM AI analysis');
      } else if (disint >= 0.995) {
        setCaption(
          curSession.stagePhase === 'completed'
            ? 'Analysis ready · Transitioning to PRISM Studio'
            : 'Streaming cosmic code telemetry into analysis agents',
        );
      } else if (disint > 0.02) {
        setCaption('Dissolving project artifact into star-dust');
      } else if (crackProgress > 0.05) {
        setCaption('Forming luminous edge fractures');
      } else if (zoomProgress > 0.05 && zoomProgress < 0.98) {
        setCaption('Bringing uploaded project into focus');
      } else {
        setCaption('Uploaded project materialized');
      }

      // Responsive peak size: ~42% of available central workspace height (never clipped, 1:1 ratio)
      const peakBoxSize = Math.max(
        210,
        Math.min(width * 0.56, height * 0.43),
      );
      const scaleFactor = 0.48 + 0.52 * zoomProgress; // reaches 1.0 (peakBoxSize)
      const displaySize = peakBoxSize * scaleFactor;
      const objScale = displaySize / OFFSCREEN_SIZE;

      const cx = width / 2;
      const cy = height * 0.455 + Math.sin(t * 1.45) * 6;

      // Cross-fade overlay backdrop softly at transition end so real workspace emerges behind dust streams
      if (backdropRef.current) {
        const bgAlpha = 1 - easeInOutCubic(transitionProgress);
        backdropRef.current.style.opacity = String(bgAlpha);
      }

      // Keep project name DOM label positioned right underneath the dimensional object & smoothly dissolve it with the object
      if (labelRef.current) {
        const labelY = cy + displaySize * 0.47;
        const labelOpacity =
          appearAlpha *
          (1 - easeInOutCubic((disint - 0.55) / 0.4)) *
          (1 - transitionProgress);
        labelRef.current.style.transform = `translate3d(-50%, ${Math.round(labelY)}px, 0)`;
        labelRef.current.style.opacity = String(Math.max(0, Math.min(1, labelOpacity)));
      }

      ctx.clearRect(0, 0, width, height);

      // Soft surrounding cinematic energy aura behind the dimensional object
      if (disint < 0.99 && transitionProgress < 0.95) {
        const haloStrength =
          appearAlpha *
          (0.45 + 0.55 * zoomProgress) *
          (1 - easeInOutCubic(disint));
        const auraR = displaySize * 0.78;
        const aura = ctx.createRadialGradient(cx, cy, auraR * 0.12, cx, cy, auraR);
        aura.addColorStop(0, `rgba(56, 189, 248, ${0.32 * haloStrength})`);
        aura.addColorStop(0.42, `rgba(99, 102, 241, ${0.18 * haloStrength})`);
        aura.addColorStop(0.75, `rgba(167, 139, 250, ${0.08 * haloStrength})`);
        aura.addColorStop(1, 'rgba(15, 23, 42, 0)');
        ctx.fillStyle = aura;
        ctx.beginPath();
        ctx.arc(cx, cy, auraR, 0, Math.PI * 2);
        ctx.fill();

        // Ambient orbital energy motes softly circling before/during enlargement
        for (const mote of ambientMotes) {
          const ang = mote.angle + t * mote.speed;
          const rx = cx + Math.cos(ang) * displaySize * mote.radius;
          const ry = cy + Math.sin(ang) * displaySize * (mote.radius * 0.74);
          const mAlpha =
            haloStrength *
            (0.28 + 0.28 * Math.sin(t * 2.2 + mote.phase));
          ctx.fillStyle = `rgba(${mote.color[0]}, ${mote.color[1]}, ${mote.color[2]}, ${mAlpha})`;
          ctx.beginPath();
          ctx.arc(rx, ry, mote.size, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      // 2. Render & progressively dissolve the enlarged 3D object
      if (disint < 0.996 && workCtx) {
        workCtx.clearRect(0, 0, OFFSCREEN_SIZE, OFFSCREEN_SIZE);
        workCtx.drawImage(offscreen, 0, 0);

        // Glowing fracture veins radiating across the surface from the dissolving edge
        if (crackProgress > 0.01) {
          workCtx.save();
          workCtx.translate(OFFSCREEN_SIZE / 2, OFFSCREEN_SIZE / 2);
          for (const cr of cracks) {
            const localCrack = Math.max(
              0,
              Math.min(1, (crackProgress * 0.45 + disint * 0.95 - cr.trigger * 0.75) * 2.2),
            );
            if (localCrack <= 0.02) continue;
            workCtx.strokeStyle = cr.color;
            workCtx.globalAlpha = Math.min(0.95, localCrack) * (1 - disint * 0.65);
            workCtx.shadowColor = cr.color;
            workCtx.shadowBlur = 14;
            workCtx.lineWidth = 2.4;
            workCtx.beginPath();
            cr.pts.forEach((pt, idx) => {
              if (idx === 0) workCtx.moveTo(pt.x, pt.y);
              else workCtx.lineTo(pt.x, pt.y);
            });
            workCtx.stroke();
          }
          workCtx.restore();
        }

        // Organic ragged pixel-tile dissolution synchronized with particle detachment
        if (disint > 0.005) {
          // First paint subtle luminous glowing fracture sparks along the active erosion rim
          workCtx.save();
          workCtx.globalCompositeOperation = 'source-atop';
          for (const cell of erosionCells) {
            const delta = cell.threshold - disint;
            if (delta > 0 && delta < 0.065) {
              const intensity = 1 - delta / 0.065;
              workCtx.fillStyle = `rgba(103, 232, 249, ${intensity * 0.85})`;
              workCtx.fillRect(cell.px, cell.py, EROSION_TILE, EROSION_TILE);
            }
          }
          workCtx.restore();

          // Erase silhouette tiles whose organic threshold has passed
          workCtx.save();
          workCtx.globalCompositeOperation = 'destination-out';
          workCtx.fillStyle = '#000000';
          for (const cell of erosionCells) {
            if (disint >= cell.threshold) {
              workCtx.fillRect(cell.px, cell.py, EROSION_TILE + 0.5, EROSION_TILE + 0.5);
            }
          }
          workCtx.restore();
        }

        // Subtle high-frequency surface micro-tremor only right as fractures start
        const tremor =
          crackProgress > 0.25
            ? Math.min(2.4, crackProgress * 1.8) * (1 - disint * 0.35)
            : 0;
        const tx = tremor > 0 ? (Math.random() - 0.5) * tremor * 2 : 0;
        const ty = tremor > 0 ? (Math.random() - 0.5) * tremor * 2 : 0;

        ctx.save();
        ctx.globalAlpha = appearAlpha * (1 - Math.pow(disint, 4));
        ctx.drawImage(
          workCanvas,
          cx - displaySize / 2 + tx,
          cy - displaySize / 2 + ty,
          displaySize,
          displaySize,
        );
        ctx.restore();
      }

      // 3. Simulate & render 3,400+ tiny Thanos star-dust particles with 3D perspective depth
      const streamTargets = [
        { x: width * 0.22, y: height * 0.82 },
        { x: width * 0.41, y: height * 0.84 },
        { x: width * 0.6, y: height * 0.84 },
        { x: width * 0.78, y: height * 0.82 },
      ];

      for (let i = 0; i < particles.length; i += 1) {
        const p = particles[i];

        if (!p.released) {
          if (disint >= p.releaseThreshold) {
            p.released = true;
            // Originate directly from the exact zoomed silhouette pixel position!
            p.x = p.sx * objScale;
            p.y = p.sy * objScale;
            p.z = (Math.random() - 0.5) * 16;
            const projScale = FOCAL_LENGTH / Math.max(120, FOCAL_LENGTH + p.z);
            p.prevScreenX = cx + p.x * projScale;
            p.prevScreenY = cy + p.y * projScale;
          } else {
            continue;
          }
        }

        const prevProj = FOCAL_LENGTH / Math.max(120, FOCAL_LENGTH + p.z);
        p.prevScreenX = cx + p.x * prevProj;
        p.prevScreenY = cy + p.y * prevProj;

        if (transitionProgress > 0.01) {
          // Stage 5: Remaining star-dust converges into luminous digital streams revealing existing analysis UI
          const lane = streamTargets[p.streamLane];
          const tx = lane.x - cx + Math.sin(t * 4 + p.curlOffset) * 28 * (1 - transitionProgress);
          const ty = lane.y - cy + Math.cos(t * 3 + p.curlOffset) * 16 * (1 - transitionProgress);
          const pull = 2.6 + transitionProgress * 5.2;
          p.x += (tx - p.x) * Math.min(0.95, pull * dt);
          p.y += (ty - p.y) * Math.min(0.95, pull * dt);
          p.z += (0 - p.z) * Math.min(0.95, pull * dt);
        } else {
          // Natural multi-directional 3D curl-drift + realistic acceleration/deceleration
          const curlX =
            Math.sin(p.y * 0.012 + t * 0.9 + p.curlOffset) * 14 +
            Math.cos(p.z * 0.01 + t * 0.65) * 8;
          const curlY =
            Math.cos(p.x * 0.011 + t * 0.8 + p.curlOffset) * 11 - 6;

          p.vx += curlX * 0.018 * dt;
          p.vy += curlY * 0.018 * dt;

          // Gentle viscous drag for graceful slow-motion deceleration
          const drag = Math.pow(0.985, dt * 60);
          p.vx *= drag;
          p.vy *= drag;
          p.vz *= drag;

          p.x += p.vx * (dt * 42);
          p.y += p.vy * (dt * 42);
          p.z += p.vz * (dt * 36);
        }

        // Perspective 3D -> 2D projection
        const depthDenom = FOCAL_LENGTH + p.z;
        if (depthDenom <= 85) continue; // passed behind camera
        const persp = FOCAL_LENGTH / depthDenom;
        const sx = cx + p.x * persp;
        const sy = cy + p.y * persp;

        if (sx < -40 || sx > width + 40 || sy < -40 || sy > height + 40) continue;

        const twinkle =
          0.75 + 0.25 * Math.sin(t * 3.4 + p.twinklePhase);
        const fadeOut =
          transitionProgress > 0.25
            ? Math.max(0, 1 - (transitionProgress - 0.25) / 0.75)
            : 1;
        const depthFade = p.z > 240 ? Math.max(0.25, 1 - (p.z - 240) / 260) : 1;
        const drawAlpha = p.alpha * twinkle * fadeOut * depthFade;
        if (drawAlpha <= 0.02) continue;

        const radius = Math.max(0.45, Math.min(2.8, p.baseSize * persp));

        // Soft motion trail
        const trailDx = sx - p.prevScreenX;
        const trailDy = sy - p.prevScreenY;
        if (trailDx * trailDx + trailDy * trailDy > 0.25) {
          ctx.strokeStyle = `rgba(${p.r}, ${p.g}, ${p.b}, ${drawAlpha * 0.48})`;
          ctx.lineWidth = Math.max(0.55, radius * 0.9);
          ctx.beginPath();
          ctx.moveTo(p.prevScreenX - trailDx * 1.4, p.prevScreenY - trailDy * 1.4);
          ctx.lineTo(sx, sy);
          ctx.stroke();
        }

        // Crisp star-dust grain
        ctx.fillStyle = `rgba(${p.r}, ${p.g}, ${p.b}, ${drawAlpha})`;
        ctx.beginPath();
        ctx.arc(sx, sy, radius, 0, Math.PI * 2);
        ctx.fill();

        // Occasional delicate white/cyan star twinkle flare (tiny cross glint, not big blobs)
        if (p.glint && radius > 0.9 && twinkle > 0.88) {
          ctx.strokeStyle = `rgba(248, 250, 252, ${drawAlpha * 0.65})`;
          ctx.lineWidth = 0.75;
          const arm = radius * 2.4;
          ctx.beginPath();
          ctx.moveTo(sx - arm, sy);
          ctx.lineTo(sx + arm, sy);
          ctx.moveTo(sx, sy - arm);
          ctx.lineTo(sx, sy + arm);
          ctx.stroke();
        }
      }

      rafId = window.requestAnimationFrame(frame);
    };

    rafId = window.requestAnimationFrame(frame);

    return () => {
      window.cancelAnimationFrame(rafId);
      resizeObs.disconnect();
    };
  }, [reducedMotion, session.operationId, session.uploadKind, session.objectTitle]);

  const ObjectIcon =
    session.uploadKind === 'folder'
      ? FolderOpen
      : session.uploadKind === 'zip'
        ? Archive
        : session.uploadKind === 'github'
          ? GitBranch
          : session.uploadKind === 'multiple_files'
            ? Files
            : FileCode2;

  const backendReady = session.stagePhase === 'completed' && Boolean(session.finalReport);

  return (
    <section
      ref={containerRef}
      aria-label="PRISM AI Cinematic Upload Sequence"
      data-testid="endgame-disintegration-overlay"
      className="absolute inset-0 z-30 flex flex-col justify-between overflow-hidden select-none"
    >
      {/* Translucent cosmic veil that fades cleanly into the real PRISM workspace during final convergence */}
      <div
        ref={backdropRef}
        aria-hidden="true"
        className="absolute inset-0 bg-[#040712]/88 backdrop-blur-[2px] pointer-events-none transition-opacity duration-300"
      />

      {/* High-DPI Canvas Star-Dust & 3D Enlargement Engine */}
      {!reducedMotion && (
        <canvas
          ref={canvasRef}
          className="absolute inset-0 w-full h-full pointer-events-none"
        />
      )}

      {/* Real Uploaded Project / Repository / File Name centered directly underneath the 3D object */}
      {!reducedMotion && (
        <div
          ref={labelRef}
          style={{
            position: 'absolute',
            left: '50%',
            top: 0,
            transform: 'translate3d(-50%, 58%, 0)',
          }}
          className="z-10 pointer-events-none text-center px-4 max-w-lg"
        >
          <p className="text-base sm:text-xl font-semibold tracking-tight text-white drop-shadow-[0_4px_18px_rgba(0,0,0,0.9)] truncate">
            {session.objectTitle}
          </p>
          <div className="mt-1 flex items-center justify-center gap-2 text-xs text-sky-200/85">
            {session.branchName && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-indigo-400/40 bg-indigo-950/70 font-mono-dev text-[11px] text-indigo-200">
                <GitBranch className="w-3 h-3" />
                {session.branchName}
              </span>
            )}
            <span className="truncate drop-shadow-[0_2px_8px_rgba(0,0,0,0.9)]">
              {session.objectSubtitle}
            </span>
          </div>
        </div>
      )}

      {/* Minimal Top Action Bar (Skip Animation / Cancel) */}
      <div className="relative z-20 px-4 sm:px-6 pt-4 flex items-center justify-between gap-3">
        <div className="inline-flex items-center gap-2.5 min-w-0 px-3 py-1.5 rounded-xl border border-white/12 bg-slate-950/65 backdrop-blur-md">
          <ObjectIcon className="w-4 h-4 text-sky-300 shrink-0" />
          <span className="text-xs font-medium text-slate-200 truncate max-w-[260px]">
            {session.objectTitle}
          </span>
          <span className="text-[11px] text-slate-400 hidden sm:inline truncate">
            · {visualCaption}
          </span>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {session.files.length > 0 && (
            <button
              type="button"
              onClick={onEnterWorkspace}
              data-testid="skip-upload-animation-btn"
              className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl border text-xs font-medium transition-all cursor-pointer backdrop-blur-md ${
                backendReady
                  ? 'border-sky-400/60 bg-sky-500/25 hover:bg-sky-500/35 text-white shadow-[0_0_20px_rgba(56,189,248,0.28)]'
                  : 'border-white/15 bg-slate-950/70 hover:bg-slate-900/85 text-slate-200'
              }`}
            >
              <span>{backendReady ? 'View Analysis Results' : 'Skip Animation'}</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          )}
          <button
            type="button"
            onClick={onCancel}
            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl border border-white/15 bg-slate-950/70 hover:bg-slate-900/90 text-xs font-medium text-slate-300 hover:text-white transition-colors cursor-pointer backdrop-blur-md"
          >
            <X className="w-3.5 h-3.5" />
            <span>{session.stagePhase === 'error' ? 'Close' : 'Cancel'}</span>
          </button>
        </div>
      </div>

      {/* Reduced-Motion Accessible Fallback */}
      {reducedMotion && (
        <div className="relative z-20 flex-1 flex items-center justify-center px-6">
          <div className="max-w-md w-full rounded-2xl border border-white/15 bg-slate-950/90 backdrop-blur-md p-6 text-center space-y-3">
            <div className="w-16 h-16 mx-auto rounded-2xl border border-sky-400/40 bg-sky-500/15 flex items-center justify-center">
              <ObjectIcon className="w-8 h-8 text-sky-300" />
            </div>
            <div>
              <h3 className="text-base font-semibold text-white">{session.objectTitle}</h3>
              <p className="text-xs text-slate-400 mt-1">{session.objectSubtitle}</p>
            </div>
            <div className="flex items-center justify-center gap-2 text-xs text-sky-200">
              {session.stagePhase === 'completed' ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-400" />
              ) : session.stagePhase === 'error' ? (
                <AlertOctagon className="w-4 h-4 text-rose-400" />
              ) : (
                <Loader2 className="w-4 h-4 animate-spin text-sky-400" />
              )}
              <span>{visualCaption}</span>
            </div>
          </div>
        </div>
      )}

      {/* Subtle Real-State Status Footer (never blocks view or fabricates telemetry) */}
      <div className="relative z-20 px-4 sm:px-6 pb-4 flex flex-col items-center gap-2 pointer-events-auto">
        {session.stagePhase === 'error' && session.errorMessage && (
          <div
            role="alert"
            className="max-w-xl w-full rounded-xl border border-rose-500/45 bg-rose-950/88 backdrop-blur-md px-4 py-2.5 flex items-center justify-between gap-3 text-xs text-rose-100 shadow-lg"
          >
            <div className="flex items-center gap-2 min-w-0">
              <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
              <span className="truncate">{session.errorMessage}</span>
            </div>
            {session.files.length > 0 && (
              <button
                type="button"
                onClick={onEnterWorkspace}
                className="px-2.5 py-1 rounded-lg bg-rose-500/25 hover:bg-rose-500/40 text-white font-medium shrink-0 cursor-pointer"
              >
                Open Studio
              </button>
            )}
          </div>
        )}

        <div className="inline-flex items-center gap-2.5 px-3.5 py-1.5 rounded-full border border-white/10 bg-slate-950/65 backdrop-blur-md text-[11px] text-slate-300">
          {backendReady ? (
            <>
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
              <span>
                Multi-agent scan complete ({session.files.length} files ·{' '}
                {session.liveFindings.length} real findings)
              </span>
            </>
          ) : session.stagePhase === 'error' ? (
            <>
              <AlertOctagon className="w-3.5 h-3.5 text-rose-400 shrink-0" />
              <span>Scan halted</span>
            </>
          ) : (
            <>
              <Loader2 className="w-3.5 h-3.5 text-sky-400 animate-spin shrink-0" />
              <span>
                {session.activeAgents.length > 0
                  ? `Running real analysis: ${session.activeAgents.join(', ')}`
                  : session.files.length > 0
                    ? `Preparing PRISM AI agents for ${session.files.length} files`
                    : 'Extracting project files...'}
              </span>
            </>
          )}
        </div>
      </div>
    </section>
  );
};
