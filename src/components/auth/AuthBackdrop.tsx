import React, { useEffect, useRef } from 'react';

interface SpectralRaySpec {
  readonly rgb: readonly [number, number, number];
  readonly exitOffset: number; // -1 (lower) to +1 (upper) on right prism face
  readonly baseAngleRad: number;
  readonly swayAmp: number;
  readonly swaySpeed: number;
  readonly phase: number;
  readonly baseAlpha: number;
}

interface GlassParticle {
  x: number; // normalized 0..1
  y: number; // normalized 0..1
  vx: number;
  vy: number;
  size: number;
  angle: number;
  vAngle: number;
  kind: 'shard' | 'diamond' | 'mote';
  baseOpacity: number;
  phase: number;
  fadeSpeed: number;
  depth: number; // 0.3..1.0 parallax weight
}

const SPECTRAL_RAYS: readonly SpectralRaySpec[] = [
  { rgb: [239, 68, 68], exitOffset: 0.44, baseAngleRad: -0.25, swayAmp: 0.022, swaySpeed: 0.24, phase: 0.2, baseAlpha: 0.15 }, // Red
  { rgb: [249, 115, 22], exitOffset: 0.29, baseAngleRad: -0.155, swayAmp: 0.02, swaySpeed: 0.27, phase: 1.1, baseAlpha: 0.135 }, // Orange
  { rgb: [234, 179, 8], exitOffset: 0.145, baseAngleRad: -0.06, swayAmp: 0.018, swaySpeed: 0.22, phase: 2.0, baseAlpha: 0.125 }, // Yellow
  { rgb: [34, 197, 94], exitOffset: 0.0, baseAngleRad: 0.035, swayAmp: 0.019, swaySpeed: 0.26, phase: 2.9, baseAlpha: 0.135 }, // Green
  { rgb: [59, 130, 246], exitOffset: -0.145, baseAngleRad: 0.125, swayAmp: 0.021, swaySpeed: 0.25, phase: 3.8, baseAlpha: 0.145 }, // Blue
  { rgb: [99, 102, 241], exitOffset: -0.29, baseAngleRad: 0.215, swayAmp: 0.02, swaySpeed: 0.23, phase: 4.7, baseAlpha: 0.145 }, // Indigo
  { rgb: [168, 85, 247], exitOffset: -0.44, baseAngleRad: 0.305, swayAmp: 0.024, swaySpeed: 0.21, phase: 5.5, baseAlpha: 0.155 }, // Violet
] as const;

function createParticles(count: number): GlassParticle[] {
  const list: GlassParticle[] = [];
  for (let i = 0; i < count; i++) {
    const s1 = Math.sin(i * 17.31 + 1.1) * 43758.5453;
    const u1 = s1 - Math.floor(s1);
    const s2 = Math.sin(i * 43.17 + 3.9) * 43758.5453;
    const u2 = s2 - Math.floor(s2);
    const s3 = Math.sin(i * 79.83 + 7.2) * 43758.5453;
    const u3 = s3 - Math.floor(s3);
    const s4 = Math.sin(i * 107.5 + 2.4) * 43758.5453;
    const u4 = s4 - Math.floor(s4);

    const driftAngle = u3 * Math.PI * 2;
    const speed = 0.004 + u4 * 0.009; // calm slow organic float (fraction of viewport / sec)
    const kind: GlassParticle['kind'] = i % 3 === 0 ? 'shard' : i % 3 === 1 ? 'diamond' : 'mote';

    list.push({
      x: u1,
      y: u2,
      vx: Math.cos(driftAngle) * speed,
      vy: Math.sin(driftAngle) * speed - 0.0018,
      size: kind === 'mote' ? 1.8 + u3 * 2.1 : 3.0 + u4 * 4.2,
      angle: u2 * Math.PI * 2,
      vAngle: (u1 - 0.5) * 0.22,
      kind,
      baseOpacity: kind === 'mote' ? 0.24 + u3 * 0.22 : 0.18 + u4 * 0.18,
      phase: u1 * Math.PI * 2,
      fadeSpeed: 0.35 + u2 * 0.35,
      depth: 0.35 + u3 * 0.65,
    });
  }
  return list;
}

function pointToSegmentDist(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-4) return Math.hypot(px - ax, py - ay);
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

function rotatePoint(
  x: number,
  y: number,
  cx: number,
  cy: number,
  cosA: number,
  sinA: number,
): { x: number; y: number } {
  const dx = x - cx;
  const dy = y - cy;
  return {
    x: cx + dx * cosA - dy * sinA,
    y: cy + dx * sinA + dy * cosA,
  };
}

/**
 * Living cinematic login background combining four synchronized optical layers:
 * 1. Soft aurora-style spectral light waves in deep obsidian space
 * 2. Large translucent floating holographic glass prism behind the login card
 * 3. Delicate moving spectral rays physically emerging from the prism
 * 4. Floating glass fragments & dust particles reflecting nearby spectral light
 * Respects prefers-reduced-motion, low-power mobile budgets, and page visibility.
 */
export const AuthBackdrop: React.FC = () => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d', { alpha: true });
    if (!ctx) return;

    const reducedMotion =
      typeof window !== 'undefined' &&
      (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false);

    const nav = navigator as Navigator & {
      deviceMemory?: number;
      connection?: { saveData?: boolean };
    };
    const coarsePointer = window.matchMedia?.('(pointer: coarse)').matches ?? false;

    let vw = Math.max(1, window.innerWidth);
    let vh = Math.max(1, window.innerHeight);
    let isMobile = coarsePointer || vw < 768;
    const isLowPower =
      isMobile ||
      Boolean(nav.connection?.saveData) ||
      (typeof nav.deviceMemory === 'number' && nav.deviceMemory <= 2);

    const particles = createParticles(isLowPower ? 18 : 38);

    // Smooth damped mouse parallax (disabled on mobile & reduced motion)
    let targetPtrX = 0;
    let targetPtrY = 0;
    let smoothPtrX = 0;
    let smoothPtrY = 0;

    const resize = () => {
      vw = Math.max(1, window.innerWidth);
      vh = Math.max(1, window.innerHeight);
      isMobile = coarsePointer || vw < 768;
      const dpr = Math.min(window.devicePixelRatio || 1, isLowPower ? 1.0 : 1.5);
      canvas.width = Math.max(1, Math.round(vw * dpr));
      canvas.height = Math.max(1, Math.round(vh * dpr));
      canvas.style.width = `${vw}px`;
      canvas.style.height = `${vh}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    let rafId = 0;
    let isRunning = false;
    let elapsed = 4.2; // start cleanly in a balanced optical phase
    let lastTs = 0;
    let hasRenderedOnce = false;

    const handlePointerMove = (e: PointerEvent) => {
      if (isMobile || reducedMotion || e.pointerType !== 'mouse') return;
      targetPtrX = (e.clientX / Math.max(1, vw) - 0.5) * 2;
      targetPtrY = (e.clientY / Math.max(1, vh) - 0.5) * 2;
    };

    const handlePointerLeave = (e: MouseEvent) => {
      if (!e.relatedTarget) {
        targetPtrX = 0;
        targetPtrY = 0;
      }
    };

    const renderScene = (t: number, dt: number) => {
      // Smoothly damp mouse parallax
      const damp = 1 - Math.exp(-3.4 * Math.min(dt, 0.08));
      smoothPtrX += (targetPtrX - smoothPtrX) * damp;
      smoothPtrY += (targetPtrY - smoothPtrY) * damp;

      ctx.clearRect(0, 0, vw, vh);

      // -----------------------------------------------------------------------
      // LAYER 1: Soft Aurora-Style Spectral Light Waves (subtle, deep dark)
      // -----------------------------------------------------------------------
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';

      const auroraWaveShift = Math.sin(t * 0.14) * vw * 0.06;
      const auroraYShift = Math.cos(t * 0.11) * vh * 0.045;
      const auroraColors: readonly [number, number, number, number][] = [
        [99, 102, 241, 0.105], // Indigo
        [59, 130, 246, 0.095], // Blue
        [34, 197, 94, 0.068], // Green
        [168, 85, 247, 0.095], // Violet
        [249, 115, 22, 0.058], // Warm orange whisper
      ];

      const waveCount = isLowPower ? 3 : auroraColors.length;
      for (let i = 0; i < waveCount; i++) {
        const [ar, ag, ab, aBase] = auroraColors[i];
        const wavePhase = t * (0.09 + i * 0.018) + i * 1.35;
        const cx =
          vw * (0.18 + i * 0.16) +
          Math.sin(wavePhase) * vw * 0.08 +
          auroraWaveShift * 0.5 -
          smoothPtrX * 12;
        const cy =
          vh * (0.24 + (i % 3) * 0.22) +
          Math.cos(wavePhase * 0.85) * vh * 0.065 +
          auroraYShift -
          smoothPtrY * 9;
        const radius = Math.max(vw, vh) * (0.38 + (i % 2) * 0.09);
        const breath = 0.8 + 0.2 * Math.sin(t * 0.22 + i * 1.9);

        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate(-0.22 + i * 0.08);
        ctx.scale(1.45, 0.72);
        const g = ctx.createRadialGradient(0, 0, 0, 0, 0, radius);
        g.addColorStop(0, `rgba(${ar}, ${ag}, ${ab}, ${(aBase * breath).toFixed(4)})`);
        g.addColorStop(0.45, `rgba(${ar}, ${ag}, ${ab}, ${(aBase * 0.44 * breath).toFixed(4)})`);
        g.addColorStop(1, `rgba(${ar}, ${ag}, ${ab}, 0)`);
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(0, 0, radius, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
      ctx.restore();

      // -----------------------------------------------------------------------
      // LAYER 2: Floating Holographic Triangular Glass Prism (Central Light Source)
      // Positioned cleanly behind/partially framing the centered login card
      // -----------------------------------------------------------------------
      const prismBaseX = isMobile ? vw * 0.24 : vw * 0.365;
      const prismBaseY = isMobile ? vh * 0.16 : vh * 0.49;
      const floatX = Math.sin(t * 0.18) * (isMobile ? 4 : 8) + smoothPtrX * (isMobile ? 0 : 14);
      const floatY = Math.cos(t * 0.14) * (isMobile ? 5 : 9) + smoothPtrY * (isMobile ? 0 : 10);
      const prismCx = prismBaseX + floatX;
      const prismCy = prismBaseY + floatY;

      const prismSize = isMobile
        ? Math.min(vw * 0.52, 200)
        : Math.min(Math.max(vw * 0.295, 310), 460);
      const prismRot = Math.sin(t * 0.11) * 0.036 + smoothPtrX * 0.015;
      const cosR = Math.cos(prismRot);
      const sinR = Math.sin(prismRot);

      const rawTop = { x: prismCx, y: prismCy - prismSize * 0.62 };
      const rawLeft = { x: prismCx - prismSize * 0.58, y: prismCy + prismSize * 0.42 };
      const rawRight = { x: prismCx + prismSize * 0.58, y: prismCy + prismSize * 0.42 };
      const rawCore = { x: prismCx, y: prismCy + prismSize * 0.08 };

      const vTop = rotatePoint(rawTop.x, rawTop.y, prismCx, prismCy, cosR, sinR);
      const vLeft = rotatePoint(rawLeft.x, rawLeft.y, prismCx, prismCy, cosR, sinR);
      const vRight = rotatePoint(rawRight.x, rawRight.y, prismCx, prismCy, cosR, sinR);
      const vCore = rotatePoint(rawCore.x, rawCore.y, prismCx, prismCy, cosR, sinR);

      // Soft ambient light pool inside prism
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      const prismAmbient = 0.8 + 0.2 * Math.sin(t * 0.35);
      const coreGlow = ctx.createRadialGradient(vCore.x, vCore.y, 0, vCore.x, vCore.y, prismSize * 0.72);
      coreGlow.addColorStop(0, `rgba(226, 232, 240, ${(0.075 * prismAmbient).toFixed(4)})`);
      coreGlow.addColorStop(0.45, `rgba(148, 163, 184, ${(0.032 * prismAmbient).toFixed(4)})`);
      coreGlow.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = coreGlow;
      ctx.beginPath();
      ctx.arc(vCore.x, vCore.y, prismSize * 0.72, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      // -----------------------------------------------------------------------
      // LAYER 3: Moving Spectral Light Rays Emerging Through the Prism
      // -----------------------------------------------------------------------
      const raySegments: {
        ax: number;
        ay: number;
        bx: number;
        by: number;
        rgb: readonly [number, number, number];
        intensity: number;
      }[] = [];

      ctx.save();
      ctx.globalCompositeOperation = 'lighter';

      // Subtle incoming white light beam hitting the left crystal face
      const entryX = vTop.x * 0.45 + vLeft.x * 0.55;
      const entryY = vTop.y * 0.45 + vLeft.y * 0.55;
      const inOriginX = -vw * 0.06;
      const inOriginY = entryY + vh * 0.14 + Math.sin(t * 0.2) * 10;

      const whiteBeamGrad = ctx.createLinearGradient(inOriginX, inOriginY, entryX, entryY);
      whiteBeamGrad.addColorStop(0, 'rgba(255, 255, 255, 0)');
      whiteBeamGrad.addColorStop(0.55, 'rgba(226, 232, 240, 0.07)');
      whiteBeamGrad.addColorStop(1, 'rgba(255, 255, 255, 0.2)');
      ctx.strokeStyle = whiteBeamGrad;
      ctx.lineWidth = isMobile ? 2.2 : 3.2;
      ctx.beginPath();
      ctx.moveTo(inOriginX, inOriginY);
      ctx.lineTo(entryX, entryY);
      ctx.stroke();

      // Soft internal white refraction line inside prism
      const exitMidX = (vTop.x + vRight.x) * 0.5;
      const exitMidY = (vTop.y + vRight.y) * 0.5;
      const innerRayGrad = ctx.createLinearGradient(entryX, entryY, exitMidX, exitMidY);
      innerRayGrad.addColorStop(0, 'rgba(255, 255, 255, 0.16)');
      innerRayGrad.addColorStop(1, 'rgba(220, 235, 255, 0.09)');
      ctx.strokeStyle = innerRayGrad;
      ctx.lineWidth = isMobile ? 2.0 : 2.8;
      ctx.beginPath();
      ctx.moveTo(entryX, entryY);
      ctx.lineTo(exitMidX, exitMidY);
      ctx.stroke();

      // Seven delicate spectral rays emerging from the right glass face
      const rayLength = Math.max(vw, vh) * (isMobile ? 0.68 : 0.84);
      for (let i = 0; i < SPECTRAL_RAYS.length; i++) {
        const spec = SPECTRAL_RAYS[i];
        const fracAlongExit = 0.5 - spec.exitOffset * 0.48;
        const sx = vTop.x + (vRight.x - vTop.x) * fracAlongExit;
        const sy = vTop.y + (vRight.y - vTop.y) * fracAlongExit;

        const angle =
          spec.baseAngleRad +
          prismRot * 0.85 +
          Math.sin(t * spec.swaySpeed + spec.phase) * spec.swayAmp +
          smoothPtrY * 0.025;
        const ex = sx + Math.cos(angle) * rayLength;
        const ey = sy + Math.sin(angle) * rayLength;

        const intensityWave = 0.72 + 0.28 * Math.sin(t * (0.32 + i * 0.04) + spec.phase);
        const alpha = spec.baseAlpha * intensityWave * (isMobile ? 0.82 : 1.0);
        const [r, g, b] = spec.rgb;

        raySegments.push({ ax: sx, ay: sy, bx: ex, by: ey, rgb: spec.rgb, intensity: intensityWave });

        // Soft volumetric atmospheric halo around ray
        const haloGrad = ctx.createLinearGradient(sx, sy, ex, ey);
        haloGrad.addColorStop(0, `rgba(${r}, ${g}, ${b}, ${(alpha * 0.95).toFixed(4)})`);
        haloGrad.addColorStop(0.35, `rgba(${r}, ${g}, ${b}, ${(alpha * 0.48).toFixed(4)})`);
        haloGrad.addColorStop(1, `rgba(${r}, ${g}, ${b}, 0)`);

        ctx.strokeStyle = haloGrad;
        ctx.lineWidth = isMobile ? 10 : 16;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(sx, sy);
        ctx.lineTo(ex, ey);
        ctx.stroke();

        // Thin delicate core filament
        const coreGrad = ctx.createLinearGradient(sx, sy, ex, ey);
        coreGrad.addColorStop(0, `rgba(255, 255, 255, ${(alpha * 1.15).toFixed(4)})`);
        coreGrad.addColorStop(0.25, `rgba(${r}, ${g}, ${b}, ${(alpha * 1.1).toFixed(4)})`);
        coreGrad.addColorStop(0.8, `rgba(${r}, ${g}, ${b}, ${(alpha * 0.22).toFixed(4)})`);
        coreGrad.addColorStop(1, `rgba(${r}, ${g}, ${b}, 0)`);

        ctx.strokeStyle = coreGrad;
        ctx.lineWidth = isMobile ? 1.1 : 1.5;
        ctx.beginPath();
        ctx.moveTo(sx, sy);
        ctx.lineTo(ex, ey);
        ctx.stroke();
      }
      ctx.restore();

      // -----------------------------------------------------------------------
      // Glass Prism Body & Holographic Chromatic Edge Refraction
      // -----------------------------------------------------------------------
      ctx.save();
      const facetSweep = 0.5 + 0.5 * Math.sin(t * 0.24 + smoothPtrX * 0.8);

      // Left translucent crystal facet
      const leftFacetGrad = ctx.createLinearGradient(vTop.x, vTop.y, vLeft.x, vLeft.y);
      leftFacetGrad.addColorStop(0, `rgba(255, 255, 255, ${(0.11 + facetSweep * 0.04).toFixed(4)})`);
      leftFacetGrad.addColorStop(0.55, 'rgba(148, 163, 184, 0.04)');
      leftFacetGrad.addColorStop(1, 'rgba(30, 41, 59, 0.05)');
      ctx.fillStyle = leftFacetGrad;
      ctx.beginPath();
      ctx.moveTo(vTop.x, vTop.y);
      ctx.lineTo(vLeft.x, vLeft.y);
      ctx.lineTo(vCore.x, vCore.y);
      ctx.closePath();
      ctx.fill();

      // Right translucent crystal facet with subtle dispersion tint
      const rightFacetGrad = ctx.createLinearGradient(vTop.x, vTop.y, vRight.x, vRight.y);
      rightFacetGrad.addColorStop(0, 'rgba(226, 232, 240, 0.075)');
      rightFacetGrad.addColorStop(0.55, 'rgba(99, 102, 241, 0.052)');
      rightFacetGrad.addColorStop(1, 'rgba(59, 130, 246, 0.032)');
      ctx.fillStyle = rightFacetGrad;
      ctx.beginPath();
      ctx.moveTo(vTop.x, vTop.y);
      ctx.lineTo(vRight.x, vRight.y);
      ctx.lineTo(vCore.x, vCore.y);
      ctx.closePath();
      ctx.fill();

      // Base glass facet
      const baseFacetGrad = ctx.createLinearGradient(vLeft.x, vLeft.y, vRight.x, vRight.y);
      baseFacetGrad.addColorStop(0, 'rgba(168, 85, 247, 0.045)');
      baseFacetGrad.addColorStop(0.5, 'rgba(255, 255, 255, 0.055)');
      baseFacetGrad.addColorStop(1, 'rgba(59, 130, 246, 0.045)');
      ctx.fillStyle = baseFacetGrad;
      ctx.beginPath();
      ctx.moveTo(vLeft.x, vLeft.y);
      ctx.lineTo(vRight.x, vRight.y);
      ctx.lineTo(vCore.x, vCore.y);
      ctx.closePath();
      ctx.fill();

      // Outer prism hairline glass rim + subtle holographic rainbow edge refraction
      ctx.globalCompositeOperation = 'lighter';

      const rainbowRim = ctx.createLinearGradient(vLeft.x, vLeft.y, vRight.x, vTop.y);
      rainbowRim.addColorStop(0, 'rgba(168, 85, 247, 0.34)');
      rainbowRim.addColorStop(0.22, 'rgba(59, 130, 246, 0.31)');
      rainbowRim.addColorStop(0.45, 'rgba(34, 197, 94, 0.26)');
      rainbowRim.addColorStop(0.68, 'rgba(250, 204, 21, 0.28)');
      rainbowRim.addColorStop(0.86, 'rgba(249, 115, 22, 0.31)');
      rainbowRim.addColorStop(1, 'rgba(239, 68, 68, 0.34)');

      ctx.strokeStyle = rainbowRim;
      ctx.lineWidth = 2.4;
      ctx.lineJoin = 'round';
      ctx.beginPath();
      ctx.moveTo(vTop.x, vTop.y);
      ctx.lineTo(vRight.x, vRight.y);
      ctx.lineTo(vLeft.x, vLeft.y);
      ctx.closePath();
      ctx.stroke();

      // Crisp crystal edge highlight & internal ridge lines
      ctx.strokeStyle = `rgba(255, 255, 255, ${(0.24 + facetSweep * 0.12).toFixed(3)})`;
      ctx.lineWidth = 1.05;
      ctx.beginPath();
      ctx.moveTo(vTop.x, vTop.y);
      ctx.lineTo(vRight.x, vRight.y);
      ctx.lineTo(vLeft.x, vLeft.y);
      ctx.closePath();
      ctx.moveTo(vTop.x, vTop.y);
      ctx.lineTo(vCore.x, vCore.y);
      ctx.moveTo(vLeft.x, vLeft.y);
      ctx.lineTo(vCore.x, vCore.y);
      ctx.moveTo(vRight.x, vRight.y);
      ctx.lineTo(vCore.x, vCore.y);
      ctx.stroke();

      ctx.restore();

      // -----------------------------------------------------------------------
      // LAYER 4: Floating Glass Particles Catching Spectral Ray Reflections
      // -----------------------------------------------------------------------
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';

      for (let i = 0; i < particles.length; i++) {
        const p = particles[i];

        if (!reducedMotion && dt > 0) {
          p.x += p.vx * dt;
          p.y += p.vy * dt;
          p.angle += p.vAngle * dt;

          if (p.x < -0.04) p.x = 1.04;
          else if (p.x > 1.04) p.x = -0.04;
          if (p.y < -0.04) p.y = 1.04;
          else if (p.y > 1.04) p.y = -0.04;
        }

        const px = p.x * vw + smoothPtrX * (isMobile ? 0 : 18 * p.depth);
        const py = p.y * vh + smoothPtrY * (isMobile ? 0 : 14 * p.depth);

        // Smooth fade in & out organically
        const cycle = 0.35 + 0.65 * (0.5 + 0.5 * Math.sin(t * p.fadeSpeed + p.phase));

        // Check proximity to spectral light rays to reflect spectral illumination
        let litBoost = 0;
        let litR = 216;
        let litG = 224;
        let litB = 236;

        for (let rIdx = 0; rIdx < raySegments.length; rIdx++) {
          const seg = raySegments[rIdx];
          const d = pointToSegmentDist(px, py, seg.ax, seg.ay, seg.bx, seg.by);
          if (d < 56) {
            const influence = (1 - d / 56) * seg.intensity;
            if (influence > litBoost) {
              litBoost = influence;
              litR = seg.rgb[0];
              litG = seg.rgb[1];
              litB = seg.rgb[2];
            }
          }
        }

        const alpha = Math.min(0.62, (p.baseOpacity + litBoost * 0.36) * cycle);
        if (alpha < 0.012) continue;

        const rCol = Math.round(220 + (litR - 220) * Math.min(1, litBoost * 1.1));
        const gCol = Math.round(228 + (litG - 228) * Math.min(1, litBoost * 1.1));
        const bCol = Math.round(240 + (litB - 240) * Math.min(1, litBoost * 1.1));

        if (p.kind === 'mote') {
          const rad = p.size * (1 + litBoost * 0.4);
          const g = ctx.createRadialGradient(px, py, 0, px, py, rad * 2.1);
          g.addColorStop(0, `rgba(255, 255, 255, ${(alpha * 0.85).toFixed(3)})`);
          g.addColorStop(0.45, `rgba(${rCol}, ${gCol}, ${bCol}, ${(alpha * 0.48).toFixed(3)})`);
          g.addColorStop(1, `rgba(${rCol}, ${gCol}, ${bCol}, 0)`);
          ctx.fillStyle = g;
          ctx.beginPath();
          ctx.arc(px, py, rad * 2.1, 0, Math.PI * 2);
          ctx.fill();
        } else {
          // Tiny faceted glass fragment (shard or rotated micro-diamond)
          ctx.save();
          ctx.translate(px, py);
          ctx.rotate(p.angle);
          ctx.beginPath();
          if (p.kind === 'shard') {
            ctx.moveTo(0, -p.size);
            ctx.lineTo(p.size * 0.85, p.size * 0.65);
            ctx.lineTo(-p.size * 0.72, p.size * 0.45);
          } else {
            ctx.moveTo(0, -p.size);
            ctx.lineTo(p.size * 0.58, 0);
            ctx.lineTo(0, p.size);
            ctx.lineTo(-p.size * 0.58, 0);
          }
          ctx.closePath();

          ctx.fillStyle = `rgba(${rCol}, ${gCol}, ${bCol}, ${(alpha * 0.24).toFixed(3)})`;
          ctx.fill();
          ctx.strokeStyle = `rgba(${rCol}, ${gCol}, ${bCol}, ${(alpha * 0.72).toFixed(3)})`;
          ctx.lineWidth = 0.75;
          ctx.stroke();
          ctx.restore();
        }
      }
      ctx.restore();
    };

    const tick = (now: number) => {
      if (!isRunning || document.hidden) return;
      const dt = lastTs > 0 ? Math.min((now - lastTs) / 1000, 0.08) : 0.016;
      lastTs = now;
      elapsed += dt;
      renderScene(elapsed, dt);
      rafId = requestAnimationFrame(tick);
    };

    const start = () => {
      if (isRunning || document.hidden) return;
      isRunning = true;
      lastTs = performance.now();
      rafId = requestAnimationFrame(tick);
    };

    const stop = () => {
      isRunning = false;
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
    };

    const handleVisibilityChange = () => {
      if (document.hidden) {
        stop();
      } else if (!reducedMotion) {
        start();
      }
    };

    const onResize = () => {
      resize();
      if (reducedMotion && hasRenderedOnce) {
        renderScene(elapsed, 0);
      }
    };

    window.addEventListener('resize', onResize, { passive: true });
    window.addEventListener('pointermove', handlePointerMove, { passive: true });
    window.addEventListener('mouseout', handlePointerLeave, { passive: true });
    document.addEventListener('visibilitychange', handleVisibilityChange);

    resize();
    if (reducedMotion) {
      renderScene(elapsed, 0);
      hasRenderedOnce = true;
    } else if (!document.hidden) {
      start();
    }

    return () => {
      stop();
      window.removeEventListener('resize', onResize);
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('mouseout', handlePointerLeave);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, []);

  return (
    <div
      className="pointer-events-none fixed inset-0 overflow-hidden bg-[#050608]"
      aria-hidden="true"
    >
      {/* Deep Obsidian Ambient Base Gradient */}
      <div
        className="absolute inset-0"
        style={{
          background:
            'radial-gradient(ellipse 85% 60% at 44% 38%, rgba(28, 32, 42, 0.24) 0%, rgba(10, 11, 15, 0.72) 56%, #050608 100%)',
        }}
      />

      {/* Unified Holographic Prism, Spectral Rays, Aurora Waves & Glass Particles Canvas */}
      <canvas ref={canvasRef} className="absolute inset-0 w-full h-full" />

      {/* Restrained Center & Outer Contrast Vignette Protecting Login Card Readability */}
      <div
        className="absolute inset-0"
        style={{
          background:
            'radial-gradient(circle at 50% 50%, rgba(5, 6, 8, 0.18) 0%, rgba(5, 6, 8, 0.1) 42%, rgba(4, 5, 7, 0.62) 100%)',
        }}
      />
    </div>
  );
};
