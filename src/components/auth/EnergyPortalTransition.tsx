import React, { useEffect, useRef } from 'react';

export interface EnergyPortalTransitionProps {
  /** Called right after crossing the event horizon so the workspace fades in cleanly */
  onRevealWorkspace: () => void;
  /** Called after the dissolve completes to unmount the portal overlay */
  onComplete: () => void;
}

interface PortalParticle {
  angle: number;
  baseRadius: number;
  z: number;
  speedZ: number;
  spinSpeed: number;
  size: number;
  hue: number;
  alpha: number;
  tail: number;
}

interface EnergyStream {
  angle: number;
  phase: number;
  speed: number;
  hue: number;
  width: number;
}

const PORTAL_HUES = [196, 218, 248, 274, 305, 185];

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function easeOutCubic(t: number): number {
  const x = clamp01(t);
  return 1 - Math.pow(1 - x, 3);
}

function easeInOutCubic(t: number): number {
  const x = clamp01(t);
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
}

function easeInExpo(t: number): number {
  const x = clamp01(t);
  return x === 0 ? 0 : Math.pow(2, 10 * x - 10);
}

export const EnergyPortalTransition: React.FC<EnergyPortalTransitionProps> = ({
  onRevealWorkspace,
  onComplete,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const onRevealRef = useRef(onRevealWorkspace);
  const onCompleteRef = useRef(onComplete);

  useEffect(() => {
    onRevealRef.current = onRevealWorkspace;
    onCompleteRef.current = onComplete;
  }, [onRevealWorkspace, onComplete]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      onRevealRef.current();
      onCompleteRef.current();
      return;
    }

    let storedReduceMotion = false;
    try {
      storedReduceMotion = window.localStorage.getItem('prism_reduce_motion') === 'true';
    } catch {
      // Ignore storage access restrictions
    }

    const reducedMotion =
      storedReduceMotion ||
      (typeof window !== 'undefined' &&
        (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false));
    const isCoarseOrSmall =
      typeof window !== 'undefined' &&
      (window.innerWidth < 768 || window.matchMedia?.('(pointer: coarse)').matches);

    // Reduced-motion path: calm glowing circular fade into workspace (~0.62s)
    if (reducedMotion) {
      let rafId = 0;
      let width = window.innerWidth;
      let height = window.innerHeight;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);

      const resize = () => {
        width = window.innerWidth;
        height = window.innerHeight;
        canvas.width = Math.round(width * dpr);
        canvas.height = Math.round(height * dpr);
        canvas.style.width = `${width}px`;
        canvas.style.height = `${height}px`;
      };
      resize();

      const start = performance.now();
      let revealed = false;

      const drawReduced = (now: number) => {
        const elapsed = (now - start) / 1000;
        if (!revealed && elapsed >= 0.34) {
          revealed = true;
          onRevealRef.current();
        }
        if (elapsed >= 0.65) {
          onCompleteRef.current();
          return;
        }

        const overlayAlpha =
          elapsed < 0.34 ? easeOutCubic(elapsed / 0.24) : 1 - easeOutCubic((elapsed - 0.34) / 0.31);

        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, width, height);
        ctx.fillStyle = `rgba(6, 8, 14, ${(0.92 * overlayAlpha).toFixed(3)})`;
        ctx.fillRect(0, 0, width, height);

        const cx = width * 0.5;
        const cy = height * 0.5;
        const radius = Math.min(width, height) * (0.24 + elapsed * 0.28);
        const glow = ctx.createRadialGradient(cx, cy, 0, cx, cy, radius);
        glow.addColorStop(0, `rgba(186, 230, 253, ${(0.28 * overlayAlpha).toFixed(3)})`);
        glow.addColorStop(0.45, `rgba(139, 92, 246, ${(0.22 * overlayAlpha).toFixed(3)})`);
        glow.addColorStop(1, 'rgba(6, 8, 14, 0)');
        ctx.fillStyle = glow;
        ctx.beginPath();
        ctx.arc(cx, cy, radius, 0, Math.PI * 2);
        ctx.fill();

        rafId = window.requestAnimationFrame(drawReduced);
      };

      rafId = window.requestAnimationFrame(drawReduced);
      window.addEventListener('resize', resize);
      return () => {
        window.cancelAnimationFrame(rafId);
        window.removeEventListener('resize', resize);
      };
    }

    // Full cinematic 3D Dimensional Energy Portal sequence
    let width = window.innerWidth;
    let height = window.innerHeight;
    let dpr = Math.min(window.devicePixelRatio || 1, 2);

    const resize = () => {
      width = window.innerWidth;
      height = window.innerHeight;
      dpr = Math.min(window.devicePixelRatio || 1, isCoarseOrSmall ? 1.5 : 2);
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
    };
    resize();
    window.addEventListener('resize', resize);

    const particleCount = isCoarseOrSmall ? 68 : 155;
    const particles: PortalParticle[] = Array.from({ length: particleCount }, (_, i) => ({
      angle: (i / particleCount) * Math.PI * 2 + Math.random() * 0.5,
      baseRadius: 0.42 + Math.random() * 1.15,
      z: 0.15 + Math.random() * 2.4,
      speedZ: 0.35 + Math.random() * 0.75,
      spinSpeed: (Math.random() > 0.5 ? 1 : -1) * (0.4 + Math.random() * 1.05),
      size: 1.1 + Math.random() * 2.2,
      hue: PORTAL_HUES[i % PORTAL_HUES.length],
      alpha: 0.45 + Math.random() * 0.5,
      tail: 0.08 + Math.random() * 0.16,
    }));

    const streamCount = isCoarseOrSmall ? 14 : 24;
    const streams: EnergyStream[] = Array.from({ length: streamCount }, (_, i) => ({
      angle: (i / streamCount) * Math.PI * 2 + (Math.random() - 0.5) * 0.18,
      phase: Math.random(),
      speed: 0.48 + Math.random() * 0.42,
      hue: PORTAL_HUES[i % PORTAL_HUES.length],
      width: 1 + Math.random() * 1.6,
    }));

    // Timeline constants (seconds): total ~2.25s
    const T_SINGULARITY_END = 0.36;
    const T_RINGS_FORMED = 1.02;
    const T_CAMERA_PLUNGE_START = 0.96;
    const T_EVENT_HORIZON = 1.72;
    const T_FLASH_PEAK = 1.84;
    const T_REVEAL_WORKSPACE = 1.95;
    const T_COMPLETE = 2.25;

    const ringSpecs = [
      { radiusScale: 1.0, tiltX: 0.24, tiltY: -0.18, speed: 0.95, hueA: 196, hueB: 256, segments: 3 },
      { radiusScale: 0.84, tiltX: -0.2, tiltY: 0.25, speed: -1.25, hueA: 266, hueB: 215, segments: 4 },
      { radiusScale: 0.69, tiltX: 0.18, tiltY: 0.22, speed: 1.55, hueA: 298, hueB: 192, segments: 3 },
      { radiusScale: 0.54, tiltX: -0.26, tiltY: -0.14, speed: -1.9, hueA: 220, hueB: 282, segments: 5 },
      { radiusScale: 0.4, tiltX: 0.14, tiltY: -0.22, speed: 2.3, hueA: 186, hueB: 315, segments: 3 },
    ];

    let rafId = 0;
    let lastNow = performance.now();
    const startNow = lastNow;
    let revealed = false;

    const renderFrame = (now: number) => {
      const dt = Math.min(0.05, Math.max(0.001, (now - lastNow) / 1000));
      lastNow = now;
      const t = (now - startNow) / 1000;

      if (!revealed && t >= T_REVEAL_WORKSPACE) {
        revealed = true;
        onRevealRef.current();
      }
      if (t >= T_COMPLETE) {
        onCompleteRef.current();
        return;
      }

      const cx = width * 0.5;
      const cy = height * 0.5;
      const minDim = Math.min(width, height);
      const maxDim = Math.max(width, height);

      // Master overlay opacity: smoothly enters over 0.34s while card fades, dissolves cleanly at end
      const enterAlpha = easeOutCubic(t / 0.34);
      const exitFade =
        t >= T_REVEAL_WORKSPACE
          ? 1 - easeOutCubic((t - T_REVEAL_WORKSPACE) / (T_COMPLETE - T_REVEAL_WORKSPACE))
          : 1;

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);

      // Deep space-time backdrop layer
      ctx.fillStyle = `rgba(4, 5, 11, ${(0.97 * enterAlpha * exitFade).toFixed(3)})`;
      ctx.fillRect(0, 0, width, height);

      // Portal expansion + forward camera plunge factor
      const openProgress = easeOutCubic((t - 0.12) / (T_RINGS_FORMED - 0.12));
      const plungeProgress =
        t > T_CAMERA_PLUNGE_START
          ? easeInExpo((t - T_CAMERA_PLUNGE_START) / (T_EVENT_HORIZON - T_CAMERA_PLUNGE_START))
          : 0;

      // Base portal radius grows from singularity to screen-filling and then past edges
      const basePortalRadius =
        minDim * (0.04 + openProgress * 0.31 + plungeProgress * 2.95);

      ctx.save();
      ctx.globalAlpha = enterAlpha * exitFade;

      // Ambient dimensional aurora around portal
      if (t < T_EVENT_HORIZON + 0.15) {
        const auraRadius = Math.max(minDim * 0.45, basePortalRadius * 1.9);
        const aura = ctx.createRadialGradient(cx, cy, basePortalRadius * 0.25, cx, cy, auraRadius);
        aura.addColorStop(0, 'rgba(56, 189, 248, 0.24)');
        aura.addColorStop(0.28, 'rgba(139, 92, 246, 0.22)');
        aura.addColorStop(0.58, 'rgba(168, 85, 247, 0.1)');
        aura.addColorStop(1, 'rgba(4, 5, 11, 0)');
        ctx.fillStyle = aura;
        ctx.fillRect(0, 0, width, height);
      }

      // Singularity ignition point (Phase 1)
      if (t < T_SINGULARITY_END + 0.25) {
        const singAlpha =
          t < 0.22
            ? easeOutCubic(t / 0.22)
            : 1 - clamp01((t - 0.22) / (T_SINGULARITY_END + 0.03));
        const singR = minDim * (0.02 + easeOutCubic(t / T_SINGULARITY_END) * 0.13);
        const sg = ctx.createRadialGradient(cx, cy, 0, cx, cy, singR);
        sg.addColorStop(0, `rgba(255, 255, 255, ${(0.95 * singAlpha).toFixed(3)})`);
        sg.addColorStop(0.25, `rgba(125, 211, 252, ${(0.72 * singAlpha).toFixed(3)})`);
        sg.addColorStop(0.65, `rgba(139, 92, 246, ${(0.34 * singAlpha).toFixed(3)})`);
        sg.addColorStop(1, 'rgba(0, 0, 0, 0)');
        ctx.fillStyle = sg;
        ctx.beginPath();
        ctx.arc(cx, cy, singR, 0, Math.PI * 2);
        ctx.fill();
      }

      // Volumetric radial rays from portal rim
      if (openProgress > 0.08 && t < T_FLASH_PEAK) {
        const rayOpacity =
          Math.min(1, openProgress * 1.15) * (1 - clamp01((t - T_EVENT_HORIZON) / 0.18));
        const rayCount = isCoarseOrSmall ? 12 : 20;
        ctx.save();
        ctx.globalCompositeOperation = 'screen';
        for (let i = 0; i < rayCount; i++) {
          const baseAng = (i / rayCount) * Math.PI * 2 + t * 0.28 * (i % 2 === 0 ? 1 : -0.7);
          const innerR = Math.max(8, basePortalRadius * 0.42);
          const outerR = Math.max(basePortalRadius * 1.65, maxDim * 0.72);
          const spread = 0.035 + (i % 3) * 0.015;
          const hue = PORTAL_HUES[i % PORTAL_HUES.length];

          const rg = ctx.createRadialGradient(cx, cy, innerR, cx, cy, outerR);
          rg.addColorStop(0, `hsla(${hue}, 92%, 72%, ${(0.18 * rayOpacity).toFixed(3)})`);
          rg.addColorStop(0.45, `hsla(${(hue + 28) % 360}, 86%, 62%, ${(0.075 * rayOpacity).toFixed(3)})`);
          rg.addColorStop(1, 'rgba(0, 0, 0, 0)');

          ctx.fillStyle = rg;
          ctx.beginPath();
          ctx.moveTo(cx + Math.cos(baseAng - spread) * innerR, cy + Math.sin(baseAng - spread) * innerR);
          ctx.lineTo(cx + Math.cos(baseAng - spread * 2.2) * outerR, cy + Math.sin(baseAng - spread * 2.2) * outerR);
          ctx.lineTo(cx + Math.cos(baseAng + spread * 2.2) * outerR, cy + Math.sin(baseAng + spread * 2.2) * outerR);
          ctx.lineTo(cx + Math.cos(baseAng + spread) * innerR, cy + Math.sin(baseAng + spread) * innerR);
          ctx.closePath();
          ctx.fill();
        }
        ctx.restore();
      }

      // Space-time ripple waves radiating around the gateway
      if (openProgress > 0.12 && t < T_EVENT_HORIZON) {
        ctx.save();
        ctx.globalCompositeOperation = 'screen';
        for (let rIdx = 0; rIdx < 3; rIdx++) {
          const waveCycle = (t * 0.72 + rIdx * 0.33) % 1;
          const waveRadius = basePortalRadius * (0.95 + waveCycle * 1.45);
          const waveAlpha = (1 - waveCycle) * 0.22 * openProgress;
          if (waveAlpha > 0.01 && waveRadius < maxDim * 1.2) {
            ctx.strokeStyle = `hsla(${220 + rIdx * 28}, 90%, 72%, ${waveAlpha.toFixed(3)})`;
            ctx.lineWidth = 1.6;
            ctx.beginPath();
            ctx.arc(cx, cy, waveRadius, 0, Math.PI * 2);
            ctx.stroke();
          }
        }
        ctx.restore();
      }

      // Inward-flowing energy streams spiraling toward the portal core
      if (openProgress > 0.1 && t < T_EVENT_HORIZON + 0.08) {
        ctx.save();
        ctx.globalCompositeOperation = 'screen';
        for (const stream of streams) {
          stream.phase = (stream.phase + dt * (stream.speed + plungeProgress * 1.4)) % 1;
          const rStart = basePortalRadius * (1.85 - stream.phase * 1.45);
          const rEnd = Math.max(4, rStart - basePortalRadius * 0.34);
          const swirlAngle = stream.angle + stream.phase * 1.8 + t * 0.65;
          const swirlEnd = swirlAngle + 0.42;
          const alpha = Math.sin(stream.phase * Math.PI) * 0.55 * openProgress;
          if (alpha <= 0.02 || rStart > maxDim * 1.4) continue;

          const x1 = cx + Math.cos(swirlAngle) * rStart;
          const y1 = cy + Math.sin(swirlAngle) * rStart;
          const x2 = cx + Math.cos(swirlEnd) * rEnd;
          const y2 = cy + Math.sin(swirlEnd) * rEnd;
          const ctrlR = (rStart + rEnd) * 0.52;
          const ctrlAng = (swirlAngle + swirlEnd) * 0.5 + 0.16;
          const cpx = cx + Math.cos(ctrlAng) * ctrlR;
          const cpy = cy + Math.sin(ctrlAng) * ctrlR;

          const sg = ctx.createLinearGradient(x1, y1, x2, y2);
          sg.addColorStop(0, `hsla(${stream.hue}, 92%, 70%, 0)`);
          sg.addColorStop(0.5, `hsla(${stream.hue}, 95%, 74%, ${alpha.toFixed(3)})`);
          sg.addColorStop(1, `hsla(${(stream.hue + 40) % 360}, 95%, 82%, 0)`);

          ctx.strokeStyle = sg;
          ctx.lineWidth = stream.width * (1 + plungeProgress * 1.2);
          ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.moveTo(x1, y1);
          ctx.quadraticCurveTo(cpx, cpy, x2, y2);
          ctx.stroke();
        }
        ctx.restore();
      }

      // Deep black central event horizon opening
      if (t < T_EVENT_HORIZON + 0.14) {
        const coreR = Math.max(2, basePortalRadius * 0.37);
        const coreGrad = ctx.createRadialGradient(cx, cy, coreR * 0.15, cx, cy, coreR * 1.22);
        coreGrad.addColorStop(0, 'rgba(1, 2, 6, 0.99)');
        coreGrad.addColorStop(0.76, 'rgba(3, 5, 14, 0.97)');
        coreGrad.addColorStop(0.92, 'rgba(99, 102, 241, 0.42)');
        coreGrad.addColorStop(1, 'rgba(56, 189, 248, 0)');
        ctx.fillStyle = coreGrad;
        ctx.beginPath();
        ctx.arc(cx, cy, coreR * 1.22, 0, Math.PI * 2);
        ctx.fill();
      }

      // Concentric counter-rotating 3D-tilted energy rings (blue, violet, purple, cyan + rainbow reflections)
      if (t < T_EVENT_HORIZON + 0.15) {
        ctx.save();
        ctx.globalCompositeOperation = 'screen';
        for (let rIdx = 0; rIdx < ringSpecs.length; rIdx++) {
          const spec = ringSpecs[rIdx];
          // Stagger each ring depth slightly so moving into the portal pushes outer rings past screen edges first
          const depthOffset = 1 + plungeProgress * (1.8 + (ringSpecs.length - rIdx) * 0.55);
          const ringRadius = basePortalRadius * spec.radiusScale * depthOffset;
          if (ringRadius > maxDim * 1.35 || ringRadius < 4) continue;

          const appear = easeOutCubic((openProgress - rIdx * 0.05) / 0.55);
          if (appear <= 0) continue;

          const tiltSquashX = 1 - Math.abs(Math.sin(t * 0.7 + spec.tiltX * 4)) * 0.12 * (1 - plungeProgress);
          const tiltSquashY = 1 - Math.abs(Math.cos(t * 0.6 + spec.tiltY * 4)) * 0.14 * (1 - plungeProgress);
          const rot = t * spec.speed;

          ctx.save();
          ctx.translate(cx, cy);
          ctx.rotate(spec.tiltX * 0.8 + rot * 0.2);
          ctx.scale(tiltSquashX, tiltSquashY);

          // Main continuous spectral halo ring
          const ringGrad = ctx.createConicGradient(rot, 0, 0);
          ringGrad.addColorStop(0, `hsla(${spec.hueA}, 95%, 72%, ${(0.76 * appear).toFixed(3)})`);
          ringGrad.addColorStop(0.28, `hsla(${spec.hueB}, 90%, 68%, ${(0.52 * appear).toFixed(3)})`);
          ringGrad.addColorStop(0.5, `hsla(318, 86%, 72%, ${(0.64 * appear).toFixed(3)})`);
          ringGrad.addColorStop(0.75, `hsla(${spec.hueA}, 94%, 74%, ${(0.45 * appear).toFixed(3)})`);
          ringGrad.addColorStop(1, `hsla(${spec.hueA}, 95%, 72%, ${(0.76 * appear).toFixed(3)})`);

          ctx.strokeStyle = ringGrad;
          ctx.lineWidth = (2.1 + (1 - rIdx * 0.12)) * (1 + plungeProgress * 2.2);
          ctx.beginPath();
          ctx.arc(0, 0, ringRadius, 0, Math.PI * 2);
          ctx.stroke();

          // Segmented rotating plasma arcs for kinetic precision
          const arcSpan = (Math.PI * 2) / spec.segments;
          for (let s = 0; s < spec.segments; s++) {
            const startAng = rot + s * arcSpan;
            const endAng = startAng + arcSpan * 0.44;
            ctx.strokeStyle = `hsla(${s % 2 === 0 ? spec.hueA : spec.hueB}, 98%, 82%, ${(0.88 * appear).toFixed(3)})`;
            ctx.lineWidth = (1.6 + plungeProgress * 2.5);
            ctx.lineCap = 'round';
            ctx.beginPath();
            ctx.arc(0, 0, ringRadius * 1.015, startAng, endAng);
            ctx.stroke();
          }

          ctx.restore();
        }
        ctx.restore();
      }

      // 3D Tunnel particles: swirl calmly into core at first, then streak forward past camera during plunge
      ctx.save();
      ctx.globalCompositeOperation = 'screen';
      const camSpeedFactor = 0.22 + plungeProgress * 3.8;
      for (const p of particles) {
        p.angle += p.spinSpeed * dt * (0.65 + plungeProgress * 0.8);
        p.z -= p.speedZ * dt * camSpeedFactor;
        if (p.z <= 0.08) {
          p.z = 2.35 + Math.random() * 0.35;
          p.angle = Math.random() * Math.PI * 2;
        }

        const perspective = 1.05 / p.z;
        const projR = basePortalRadius * p.baseRadius * perspective * 0.56;
        const px = cx + Math.cos(p.angle) * projR;
        const py = cy + Math.sin(p.angle) * projR;

        if (px < -80 || px > width + 80 || py < -80 || py > height + 80) continue;

        const prevZ = p.z + p.tail * (0.5 + plungeProgress * 2.4);
        const prevPerspective = 1.05 / prevZ;
        const prevR = basePortalRadius * p.baseRadius * prevPerspective * 0.56;
        const tx = cx + Math.cos(p.angle - p.spinSpeed * 0.05) * prevR;
        const ty = cy + Math.sin(p.angle - p.spinSpeed * 0.05) * prevR;

        const alpha = p.alpha * openProgress * Math.min(1, perspective * 0.85);
        if (alpha <= 0.02) continue;

        ctx.strokeStyle = `hsla(${p.hue}, 94%, 76%, ${alpha.toFixed(3)})`;
        ctx.lineWidth = Math.max(0.8, p.size * Math.min(2.4, perspective));
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(tx, ty);
        ctx.lineTo(px, py);
        ctx.stroke();
      }
      ctx.restore();

      // Phase 4: Crossing Event Horizon -> Controlled Luminous Flash + Brief Obsidian Breath
      if (t >= T_EVENT_HORIZON) {
        if (t <= T_FLASH_PEAK) {
          const flashUp = easeOutCubic((t - T_EVENT_HORIZON) / (T_FLASH_PEAK - T_EVENT_HORIZON));
          const flashGrad = ctx.createRadialGradient(cx, cy, 0, cx, cy, maxDim * 0.92);
          flashGrad.addColorStop(0, `rgba(248, 250, 255, ${(0.95 * flashUp).toFixed(3)})`);
          flashGrad.addColorStop(0.32, `rgba(186, 230, 253, ${(0.82 * flashUp).toFixed(3)})`);
          flashGrad.addColorStop(0.68, `rgba(139, 92, 246, ${(0.45 * flashUp).toFixed(3)})`);
          flashGrad.addColorStop(1, 'rgba(6, 8, 15, 0)');
          ctx.fillStyle = flashGrad;
          ctx.fillRect(0, 0, width, height);
        } else if (t < T_REVEAL_WORKSPACE) {
          const settle = easeInOutCubic(
            (t - T_FLASH_PEAK) / (T_REVEAL_WORKSPACE - T_FLASH_PEAK),
          );
          const residualFlash = 1 - settle;
          ctx.fillStyle = `rgba(6, 8, 14, ${(0.25 + settle * 0.72).toFixed(3)})`;
          ctx.fillRect(0, 0, width, height);
          const softBloom = ctx.createRadialGradient(cx, cy, 0, cx, cy, maxDim * 0.85);
          softBloom.addColorStop(0, `rgba(224, 242, 254, ${(0.85 * residualFlash).toFixed(3)})`);
          softBloom.addColorStop(0.45, `rgba(167, 139, 250, ${(0.35 * residualFlash).toFixed(3)})`);
          softBloom.addColorStop(1, 'rgba(6, 8, 14, 0)');
          ctx.fillStyle = softBloom;
          ctx.fillRect(0, 0, width, height);
        } else {
          // Light reveal wash dissolving cleanly into workspace
          const revealFade =
            1 - easeOutCubic((t - T_REVEAL_WORKSPACE) / (T_COMPLETE - T_REVEAL_WORKSPACE));
          const revealBloom = ctx.createRadialGradient(cx, cy, 0, cx, cy, maxDim * 0.9);
          revealBloom.addColorStop(0, `rgba(226, 238, 255, ${(0.32 * revealFade).toFixed(3)})`);
          revealBloom.addColorStop(0.5, `rgba(139, 92, 246, ${(0.18 * revealFade).toFixed(3)})`);
          revealBloom.addColorStop(1, 'rgba(6, 8, 14, 0)');
          ctx.fillStyle = revealBloom;
          ctx.fillRect(0, 0, width, height);
        }
      }

      ctx.restore();
      rafId = window.requestAnimationFrame(renderFrame);
    };

    rafId = window.requestAnimationFrame(renderFrame);
    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener('resize', resize);
    };
  }, []);

  return (
    <div
      data-testid="energy-portal-overlay"
      role="status"
      aria-live="polite"
      aria-label="Entering PRISM AI workspace"
      className="fixed inset-0 z-[70] pointer-events-auto overflow-hidden select-none"
    >
      <canvas ref={canvasRef} className="block w-full h-full" aria-hidden="true" />
    </div>
  );
};
