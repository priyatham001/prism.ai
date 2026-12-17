import React, { useEffect, useRef } from 'react';

interface GlassPaneSpec {
  readonly cxFrac: number;
  readonly cyFrac: number;
  readonly widthFrac: number;
  readonly heightFrac: number;
  readonly baseAngle: number;
  readonly sweepSpeed: number;
  readonly phase: number;
  readonly depth: number;
  readonly hueOffset: number;
}

interface FloatingGlassParticle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  angle: number;
  vAngle: number;
  kind: 'pane' | 'orb' | 'glimmer';
  baseOpacity: number;
  phase: number;
  fadeSpeed: number;
  depth: number;
  tint: readonly [number, number, number];
}

const GLASS_PANES: readonly GlassPaneSpec[] = [
  { cxFrac: 0.16, cyFrac: 0.24, widthFrac: 0.36, heightFrac: 0.54, baseAngle: -0.32, sweepSpeed: 0.08, phase: 0.4, depth: 0.55, hueOffset: 245 },
  { cxFrac: 0.84, cyFrac: 0.28, widthFrac: 0.38, heightFrac: 0.5, baseAngle: 0.26, sweepSpeed: 0.07, phase: 2.1, depth: 0.65, hueOffset: 205 },
  { cxFrac: 0.22, cyFrac: 0.78, widthFrac: 0.42, heightFrac: 0.42, baseAngle: 0.18, sweepSpeed: 0.06, phase: 3.8, depth: 0.45, hueOffset: 285 },
  { cxFrac: 0.8, cyFrac: 0.76, widthFrac: 0.34, heightFrac: 0.48, baseAngle: -0.24, sweepSpeed: 0.075, phase: 5.0, depth: 0.7, hueOffset: 310 },
];

const PARTICLE_TINTS: readonly (readonly [number, number, number])[] = [
  [167, 139, 250], // Violet
  [96, 165, 250],  // Blue
  [56, 189, 248],  // Cyan
  [192, 132, 252], // Purple
  [232, 121, 249], // Magenta
  [226, 232, 240], // Glass silver
];

function createParticles(count: number): FloatingGlassParticle[] {
  const list: FloatingGlassParticle[] = [];
  for (let i = 0; i < count; i++) {
    const s1 = Math.sin(i * 19.37 + 1.3) * 43758.5453;
    const u1 = s1 - Math.floor(s1);
    const s2 = Math.sin(i * 47.21 + 4.1) * 43758.5453;
    const u2 = s2 - Math.floor(s2);
    const s3 = Math.sin(i * 83.67 + 7.9) * 43758.5453;
    const u3 = s3 - Math.floor(s3);
    const s4 = Math.sin(i * 113.9 + 2.8) * 43758.5453;
    const u4 = s4 - Math.floor(s4);

    const driftAngle = u3 * Math.PI * 2;
    const speed = 0.0035 + u4 * 0.0085;
    const kind: FloatingGlassParticle['kind'] =
      i % 4 === 0 ? 'pane' : i % 3 === 0 ? 'glimmer' : 'orb';

    list.push({
      x: u1,
      y: u2,
      vx: Math.cos(driftAngle) * speed,
      vy: Math.sin(driftAngle) * speed - 0.0014,
      size: kind === 'pane' ? 3.2 + u4 * 4.2 : kind === 'glimmer' ? 1.8 + u3 * 2.2 : 2.0 + u4 * 2.8,
      angle: u2 * Math.PI * 2,
      vAngle: (u1 - 0.5) * 0.16,
      kind,
      baseOpacity: kind === 'glimmer' ? 0.22 + u3 * 0.22 : 0.14 + u4 * 0.16,
      phase: u1 * Math.PI * 2,
      fadeSpeed: 0.4 + u2 * 0.45,
      depth: 0.35 + u3 * 0.65,
      tint: PARTICLE_TINTS[i % PARTICLE_TINTS.length],
    });
  }
  return list;
}

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  const rad = Math.min(r, w * 0.5, h * 0.5);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.lineTo(x + w - rad, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
  ctx.lineTo(x + w, y + h - rad);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
  ctx.lineTo(x + rad, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
  ctx.lineTo(x, y + rad);
  ctx.quadraticCurveTo(x, y, x + rad, y);
  ctx.closePath();
}

/**
 * Dark futuristic glassmorphic login backdrop (NO prism object):
 * 1. Aurora-style spectral waves (violet, purple, blue, cyan, magenta, soft rainbow)
 * 2. Layered moving transparent glass surfaces with iridescent edge reflections
 * 3. Smooth interactive mouse-following light (or gentle ambient drift on touch)
 * 4. Floating translucent glass particles with soft glimmers & parallax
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

    const particles = createParticles(isLowPower ? 16 : 42);

    // Interactive cursor light state (normalized pixel coordinates + presence)
    let ptrPixelX = vw * 0.5;
    let ptrPixelY = vh * 0.38;
    let smoothPixelX = ptrPixelX;
    let smoothPixelY = ptrPixelY;
    let ptrPresenceTarget = 0;
    let ptrPresence = 0;

    let rafId = 0;
    let isRunning = false;
    let elapsed = 3.6;
    let lastTs = 0;
    let hasRenderedOnce = false;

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
      if (ptrPresenceTarget === 0) {
        ptrPixelX = vw * 0.5;
        ptrPixelY = vh * 0.38;
        smoothPixelX = ptrPixelX;
        smoothPixelY = ptrPixelY;
      }
    };

    const handlePointerMove = (e: PointerEvent) => {
      if (isMobile || reducedMotion || e.pointerType !== 'mouse') return;
      ptrPixelX = e.clientX;
      ptrPixelY = e.clientY;
      ptrPresenceTarget = 1;
    };

    const handleMouseOut = (e: MouseEvent) => {
      if (!e.relatedTarget) {
        ptrPresenceTarget = 0;
      }
    };

    const renderScene = (t: number, dt: number) => {
      // Smoothly interpolate cursor light position & presence
      const posDamp = 1 - Math.exp(-7.5 * Math.min(dt, 0.08));
      const fadeDamp = 1 - Math.exp(-3.2 * Math.min(dt, 0.08));
      smoothPixelX += (ptrPixelX - smoothPixelX) * posDamp;
      smoothPixelY += (ptrPixelY - smoothPixelY) * posDamp;
      ptrPresence += (ptrPresenceTarget - ptrPresence) * fadeDamp;

      // Normalized parallax (-1..+1) from cursor or calm ambient drift on touch
      const ambientX = Math.sin(t * 0.22) * 0.28;
      const ambientY = Math.cos(t * 0.17) * 0.22;
      const normX = isMobile
        ? ambientX
        : ((smoothPixelX / Math.max(1, vw) - 0.5) * 2) * ptrPresence + ambientX * (1 - ptrPresence);
      const normY = isMobile
        ? ambientY
        : ((smoothPixelY / Math.max(1, vh) - 0.5) * 2) * ptrPresence + ambientY * (1 - ptrPresence);

      ctx.clearRect(0, 0, vw, vh);

      // ---------------------------------------------------------------------
      // LAYER 1: Aurora & Rainbow Waves (Violet, Purple, Blue, Cyan, Magenta)
      // ---------------------------------------------------------------------
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';

      const auroraSpecs: readonly {
        rgb: readonly [number, number, number];
        alpha: number;
        xBase: number;
        yBase: number;
        tilt: number;
        scaleX: number;
        scaleY: number;
        speed: number;
      }[] = [
        { rgb: [124, 58, 237], alpha: 0.12, xBase: 0.2, yBase: 0.24, tilt: -0.28, scaleX: 1.55, scaleY: 0.68, speed: 0.09 }, // Violet
        { rgb: [59, 130, 246], alpha: 0.105, xBase: 0.78, yBase: 0.22, tilt: 0.22, scaleX: 1.5, scaleY: 0.72, speed: 0.11 }, // Blue
        { rgb: [34, 211, 238], alpha: 0.075, xBase: 0.82, yBase: 0.74, tilt: -0.18, scaleX: 1.4, scaleY: 0.66, speed: 0.08 }, // Cyan
        { rgb: [217, 70, 239], alpha: 0.085, xBase: 0.18, yBase: 0.78, tilt: 0.26, scaleX: 1.45, scaleY: 0.7, speed: 0.1 }, // Magenta
        { rgb: [168, 85, 247], alpha: 0.075, xBase: 0.52, yBase: 0.14, tilt: 0.08, scaleX: 1.65, scaleY: 0.58, speed: 0.07 }, // Purple rainbow bridge
      ];

      const waveCount = isLowPower ? 3 : auroraSpecs.length;
      const baseRadius = Math.max(vw, vh) * 0.4;
      for (let i = 0; i < waveCount; i++) {
        const w = auroraSpecs[i];
        const ph = t * w.speed + i * 1.4;
        const cx = vw * w.xBase + Math.sin(ph) * vw * 0.065 - normX * 16;
        const cy = vh * w.yBase + Math.cos(ph * 0.85) * vh * 0.055 - normY * 12;
        const breath = 0.82 + 0.18 * Math.sin(t * 0.25 + i * 1.7);

        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate(w.tilt + Math.sin(t * 0.08 + i) * 0.04);
        ctx.scale(w.scaleX, w.scaleY);

        const grad = ctx.createRadialGradient(0, 0, 0, 0, 0, baseRadius);
        const [r, g, b] = w.rgb;
        grad.addColorStop(0, `rgba(${r}, ${g}, ${b}, ${(w.alpha * breath).toFixed(4)})`);
        grad.addColorStop(0.48, `rgba(${r}, ${g}, ${b}, ${(w.alpha * 0.42 * breath).toFixed(4)})`);
        grad.addColorStop(1, `rgba(${r}, ${g}, ${b}, 0)`);

        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(0, 0, baseRadius, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
      ctx.restore();

      // ---------------------------------------------------------------------
      // LAYER 2: Glass Reflection Surfaces (translucent architectural panes)
      // ---------------------------------------------------------------------
      const activeLightX = isMobile
        ? vw * (0.5 + Math.sin(t * 0.24) * 0.26)
        : smoothPixelX * ptrPresence + vw * (0.5 + Math.sin(t * 0.2) * 0.22) * (1 - ptrPresence);
      const activeLightY = isMobile
        ? vh * (0.42 + Math.cos(t * 0.19) * 0.18)
        : smoothPixelY * ptrPresence + vh * (0.4 + Math.cos(t * 0.16) * 0.16) * (1 - ptrPresence);

      const paneCount = isLowPower ? 2 : GLASS_PANES.length;
      for (let i = 0; i < paneCount; i++) {
        const spec = GLASS_PANES[i];
        const cx = vw * spec.cxFrac + Math.sin(t * spec.sweepSpeed + spec.phase) * vw * 0.025 + normX * 22 * spec.depth;
        const cy = vh * spec.cyFrac + Math.cos(t * spec.sweepSpeed * 0.9 + spec.phase) * vh * 0.025 + normY * 16 * spec.depth;
        const pw = vw * spec.widthFrac;
        const ph = vh * spec.heightFrac;
        const rot = spec.baseAngle + Math.sin(t * 0.07 + spec.phase) * 0.035;

        // Proximity reaction when cursor light approaches glass plane
        const distToLight = Math.hypot(activeLightX - cx, activeLightY - cy);
        const proximity = Math.max(0, 1 - distToLight / (Math.max(vw, vh) * 0.45));
        const sheenBoost = proximity * (isMobile ? 0.35 : 0.65);

        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate(rot);

        // Translucent frosted glass body sheen
        const bodyGrad = ctx.createLinearGradient(-pw * 0.5, -ph * 0.5, pw * 0.5, ph * 0.5);
        bodyGrad.addColorStop(0, `rgba(255, 255, 255, ${(0.018 + sheenBoost * 0.035).toFixed(4)})`);
        bodyGrad.addColorStop(0.45, `rgba(139, 92, 246, ${(0.014 + sheenBoost * 0.028).toFixed(4)})`);
        bodyGrad.addColorStop(0.75, `rgba(56, 189, 248, ${(0.012 + sheenBoost * 0.024).toFixed(4)})`);
        bodyGrad.addColorStop(1, 'rgba(255, 255, 255, 0.004)');

        drawRoundedRectPath(ctx, -pw * 0.5, -ph * 0.5, pw, ph, 26);
        ctx.fillStyle = bodyGrad;
        ctx.fill();

        // Moving iridescent specular sweep inside glass plane
        const sweepOffset = Math.sin(t * 0.22 + spec.phase) * pw * 0.45;
        ctx.save();
        ctx.clip();
        ctx.globalCompositeOperation = 'lighter';
        const ribbonGrad = ctx.createLinearGradient(
          sweepOffset - pw * 0.26,
          -ph * 0.6,
          sweepOffset + pw * 0.26,
          ph * 0.6,
        );
        ribbonGrad.addColorStop(0, 'rgba(255, 255, 255, 0)');
        ribbonGrad.addColorStop(0.35, `rgba(167, 139, 250, ${(0.032 + sheenBoost * 0.04).toFixed(4)})`);
        ribbonGrad.addColorStop(0.5, `rgba(224, 242, 254, ${(0.048 + sheenBoost * 0.055).toFixed(4)})`);
        ribbonGrad.addColorStop(0.65, `rgba(232, 121, 249, ${(0.028 + sheenBoost * 0.036).toFixed(4)})`);
        ribbonGrad.addColorStop(1, 'rgba(255, 255, 255, 0)');
        ctx.fillStyle = ribbonGrad;
        ctx.fillRect(-pw * 0.5, -ph * 0.5, pw, ph);
        ctx.restore();

        // Soft holographic rainbow edge reflection
        ctx.globalCompositeOperation = 'lighter';
        const edgeGrad = ctx.createLinearGradient(-pw * 0.5, -ph * 0.5, pw * 0.5, ph * 0.5);
        const edgeAlpha = 0.09 + sheenBoost * 0.14;
        edgeGrad.addColorStop(0, `rgba(192, 132, 252, ${edgeAlpha.toFixed(3)})`);
        edgeGrad.addColorStop(0.35, `rgba(56, 189, 248, ${(edgeAlpha * 0.85).toFixed(3)})`);
        edgeGrad.addColorStop(0.7, `rgba(232, 121, 249, ${(edgeAlpha * 0.8).toFixed(3)})`);
        edgeGrad.addColorStop(1, `rgba(99, 102, 241, ${(edgeAlpha * 0.65).toFixed(3)})`);
        drawRoundedRectPath(ctx, -pw * 0.5, -ph * 0.5, pw, ph, 26);
        ctx.strokeStyle = edgeGrad;
        ctx.lineWidth = 1.1;
        ctx.stroke();

        ctx.restore();
      }

      // ---------------------------------------------------------------------
      // LAYER 3: Interactive Mouse-Following Circular Light (Blue/Purple/Rainbow)
      // ---------------------------------------------------------------------
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';

      const colorMix = 0.5 + 0.5 * Math.sin(t * 0.42);
      const colorMix2 = 0.5 + 0.5 * Math.cos(t * 0.31);
      // Smoothly shift between blue (59,130,246), purple (168,85,247), cyan (34,211,238), magenta (232,121,249)
      const lightR = Math.round(78 + colorMix * 116);
      const lightG = Math.round(108 + colorMix2 * 88);
      const lightB = Math.round(236 + (1 - colorMix) * 18);

      const lightStrength = isMobile ? 0.55 : 0.42 + ptrPresence * 0.58;
      const lightRadius = Math.min(vw, vh) * (isMobile ? 0.42 : 0.36);

      const cursorGrad = ctx.createRadialGradient(
        activeLightX,
        activeLightY,
        0,
        activeLightX,
        activeLightY,
        lightRadius,
      );
      cursorGrad.addColorStop(0, `rgba(${lightR}, ${lightG}, ${lightB}, ${(0.14 * lightStrength).toFixed(4)})`);
      cursorGrad.addColorStop(0.32, `rgba(139, 92, 246, ${(0.085 * lightStrength).toFixed(4)})`);
      cursorGrad.addColorStop(0.68, `rgba(56, 189, 248, ${(0.036 * lightStrength).toFixed(4)})`);
      cursorGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');

      ctx.fillStyle = cursorGrad;
      ctx.beginPath();
      ctx.arc(activeLightX, activeLightY, lightRadius, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      // ---------------------------------------------------------------------
      // LAYER 4: Floating Glass Particles (Never Obstructing Center Card Text)
      // ---------------------------------------------------------------------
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

        const px = p.x * vw + normX * (isMobile ? 6 : 22 * p.depth);
        const py = p.y * vh + normY * (isMobile ? 5 : 16 * p.depth);

        // Keep center card footprint calm so particles never clutter form text/buttons
        const distCenter = Math.hypot((px - vw * 0.5) / Math.max(1, vw * 0.24), (py - vh * 0.5) / Math.max(1, vh * 0.34));
        const centerDamp = Math.min(1, Math.max(0.28, (distCenter - 0.55) * 0.9));

        const cycle = 0.35 + 0.65 * (0.5 + 0.5 * Math.sin(t * p.fadeSpeed + p.phase));
        const distLight = Math.hypot(px - activeLightX, py - activeLightY);
        const cursorBoost = Math.max(0, 1 - distLight / (lightRadius * 0.95)) * lightStrength;

        const alpha = Math.min(0.68, (p.baseOpacity + cursorBoost * 0.34) * cycle * centerDamp);
        if (alpha < 0.012) continue;

        const [tr, tg, tb] = p.tint;
        const rCol = Math.round(tr + (lightR - tr) * cursorBoost * 0.65);
        const gCol = Math.round(tg + (lightG - tg) * cursorBoost * 0.65);
        const bCol = Math.round(tb + (lightB - tb) * cursorBoost * 0.65);

        if (p.kind === 'glimmer') {
          const rad = p.size * (1 + cursorBoost * 0.45);
          const g = ctx.createRadialGradient(px, py, 0, px, py, rad * 2.4);
          g.addColorStop(0, `rgba(255, 255, 255, ${(alpha * 0.9).toFixed(3)})`);
          g.addColorStop(0.42, `rgba(${rCol}, ${gCol}, ${bCol}, ${(alpha * 0.52).toFixed(3)})`);
          g.addColorStop(1, `rgba(${rCol}, ${gCol}, ${bCol}, 0)`);
          ctx.fillStyle = g;
          ctx.beginPath();
          ctx.arc(px, py, rad * 2.4, 0, Math.PI * 2);
          ctx.fill();
        } else if (p.kind === 'orb') {
          ctx.fillStyle = `rgba(${rCol}, ${gCol}, ${bCol}, ${(alpha * 0.24).toFixed(3)})`;
          ctx.strokeStyle = `rgba(${rCol}, ${gCol}, ${bCol}, ${(alpha * 0.68).toFixed(3)})`;
          ctx.lineWidth = 0.8;
          ctx.beginPath();
          ctx.arc(px, py, p.size, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        } else {
          // Tiny beveled square glass fragment (zero triangles)
          ctx.save();
          ctx.translate(px, py);
          ctx.rotate(p.angle);
          drawRoundedRectPath(ctx, -p.size * 0.85, -p.size * 0.65, p.size * 1.7, p.size * 1.3, 1.4);
          ctx.fillStyle = `rgba(${rCol}, ${gCol}, ${bCol}, ${(alpha * 0.2).toFixed(3)})`;
          ctx.fill();
          ctx.strokeStyle = `rgba(${rCol}, ${gCol}, ${bCol}, ${(alpha * 0.68).toFixed(3)})`;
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
    window.addEventListener('mouseout', handleMouseOut, { passive: true });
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
      window.removeEventListener('mouseout', handleMouseOut);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, []);

  return (
    <div
      className="pointer-events-none fixed inset-0 overflow-hidden bg-[#05060a]"
      aria-hidden="true"
    >
      {/* Deep Black & Charcoal Ambient Gradient */}
      <div
        className="absolute inset-0"
        style={{
          background:
            'radial-gradient(ellipse 88% 68% at 50% 35%, rgba(22, 26, 40, 0.34) 0%, rgba(10, 12, 18, 0.82) 55%, #040508 100%)',
        }}
      />

      {/* Unified Glass Reflections, Aurora Waves, Cursor Light & Floating Particles */}
      <canvas ref={canvasRef} className="absolute inset-0 w-full h-full" />

      {/* Center Readability Shield & Cinematic Outer Vignette */}
      <div
        className="absolute inset-0"
        style={{
          background:
            'radial-gradient(circle at 50% 50%, rgba(5, 6, 10, 0.34) 0%, rgba(5, 6, 10, 0.16) 40%, rgba(4, 5, 9, 0.68) 100%)',
        }}
      />
    </div>
  );
};
