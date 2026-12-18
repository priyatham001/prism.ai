import React, { useEffect, useRef } from 'react';
import type { PrismFocusZone } from './HeroRobot3D';

export interface AuthBackdropProps {
  reduceMotion?: boolean;
  focusZone?: PrismFocusZone;
  isAuthenticating?: boolean;
  theme?: 'dark' | 'light';
}

interface StarParticle {
  x: number;
  y: number;
  r: number;
  depth: number;
  phase: number;
  speed: number;
  baseAlpha: number;
  tint: readonly [number, number, number];
}

interface NeuralNode {
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
  depth: number;
  phase: number;
  tint: readonly [number, number, number];
}

interface EdgePulse {
  fromIdx: number;
  toIdx: number;
  progress: number;
  speed: number;
  hue: 'cyan' | 'violet';
}

const STAR_TINTS: readonly (readonly [number, number, number])[] = [
  [226, 232, 240], // Star white
  [186, 230, 253], // Soft cyan
  [221, 214, 254], // Soft violet
  [191, 219, 254], // Ice blue
];

const NEURAL_TINTS: readonly (readonly [number, number, number])[] = [
  [0, 207, 255],   // Cyan Electric (#00CFFF)
  [139, 53, 255],  // Violet Glow (#8B35FF)
  [180, 76, 255],  // Neon Purple (#B44CFF)
  [56, 189, 248],  // Cyan-blue
];

function seeded(i: number, salt: number): number {
  const s = Math.sin(i * 47.93 + salt * 19.7) * 43758.5453;
  return s - Math.floor(s);
}

function createStars(count: number): StarParticle[] {
  const list: StarParticle[] = [];
  for (let i = 0; i < count; i++) {
    list.push({
      x: seeded(i, 1.1),
      y: seeded(i, 2.3),
      r: 0.45 + seeded(i, 3.7) * 1.15,
      depth: 0.25 + seeded(i, 4.9) * 0.75,
      phase: seeded(i, 5.5) * Math.PI * 2,
      speed: 0.45 + seeded(i, 6.2) * 0.85,
      baseAlpha: 0.22 + seeded(i, 7.8) * 0.55,
      tint: STAR_TINTS[i % STAR_TINTS.length],
    });
  }
  return list;
}

function createNeuralNodes(count: number): NeuralNode[] {
  const nodes: NeuralNode[] = [];
  for (let i = 0; i < count; i++) {
    const angle = seeded(i, 9.1) * Math.PI * 2;
    const speed = 0.0055 + seeded(i, 10.4) * 0.011;
    nodes.push({
      x: seeded(i, 11.7),
      y: seeded(i, 12.9),
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed,
      r: 1.15 + seeded(i, 13.3) * 1.65,
      depth: 0.45 + seeded(i, 14.2) * 0.55,
      phase: seeded(i, 15.6) * Math.PI * 2,
      tint: NEURAL_TINTS[i % NEURAL_TINTS.length],
    });
  }
  return nodes;
}

/**
 * Deep Space Prism Environment:
 * 1. Deep navy / cosmic blue foundation (#030817 -> #07142B) with soft purple & cyan nebula illumination
 * 2. Multi-depth twinkling starfield
 * 3. Living neural network particles connecting softly when close + subtle energy pulses along links
 * 4. Subtle horizontal bottom energy wave & smooth mouse parallax
 * 5. Reactive intensity adjustments when focusing email/password or authenticating, with zero restart flicker
 */
export const AuthBackdrop: React.FC<AuthBackdropProps> = ({
  reduceMotion = false,
  focusZone = 'idle',
  isAuthenticating = false,
  theme = 'dark',
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const reduceMotionRef = useRef(reduceMotion);
  const focusZoneRef = useRef<PrismFocusZone>(focusZone);
  const isAuthRef = useRef(isAuthenticating);
  const themeRef = useRef<'dark' | 'light'>(theme);
  const triggerStaticRenderRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    reduceMotionRef.current = reduceMotion;
    triggerStaticRenderRef.current?.();
  }, [reduceMotion]);

  useEffect(() => {
    focusZoneRef.current = focusZone;
    triggerStaticRenderRef.current?.();
  }, [focusZone]);

  useEffect(() => {
    isAuthRef.current = isAuthenticating;
    triggerStaticRenderRef.current?.();
  }, [isAuthenticating]);

  useEffect(() => {
    themeRef.current = theme;
    triggerStaticRenderRef.current?.();
  }, [theme]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d', { alpha: true });
    if (!ctx) return;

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

    const stars = createStars(isLowPower ? 36 : 92);
    const nodes = createNeuralNodes(isLowPower ? 24 : 52);
    const pulses: EdgePulse[] = [];

    let ptrPixelX = vw * 0.5;
    let ptrPixelY = vh * 0.45;
    let smoothPixelX = ptrPixelX;
    let smoothPixelY = ptrPixelY;
    let ptrPresenceTarget = 0;
    let ptrPresence = 0;

    let rafId = 0;
    let isRunning = false;
    let elapsed = 4.2;
    let lastTs = 0;
    let pulseCooldown = 0.6;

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
        ptrPixelX = vw * 0.48;
        ptrPixelY = vh * 0.44;
        smoothPixelX = ptrPixelX;
        smoothPixelY = ptrPixelY;
      }
    };

    const handlePointerMove = (e: PointerEvent) => {
      if (isMobile || reduceMotionRef.current || e.pointerType !== 'mouse') return;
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
      const reduced = reduceMotionRef.current;
      const focus = focusZoneRef.current;
      const authenticating = isAuthRef.current;
      const isLight = themeRef.current === 'light';

      const posDamp = 1 - Math.exp(-6.5 * Math.min(dt, 0.08));
      const fadeDamp = 1 - Math.exp(-3.0 * Math.min(dt, 0.08));
      smoothPixelX += (ptrPixelX - smoothPixelX) * posDamp;
      smoothPixelY += (ptrPixelY - smoothPixelY) * posDamp;
      ptrPresence += (ptrPresenceTarget - ptrPresence) * fadeDamp;

      const ambientX = reduced ? 0 : Math.sin(t * 0.18) * 0.24;
      const ambientY = reduced ? 0 : Math.cos(t * 0.14) * 0.18;
      const normX =
        isMobile || reduced
          ? ambientX
          : ((smoothPixelX / Math.max(1, vw) - 0.5) * 2) * ptrPresence +
            ambientX * (1 - ptrPresence);
      const normY =
        isMobile || reduced
          ? ambientY
          : ((smoothPixelY / Math.max(1, vh) - 0.5) * 2) * ptrPresence +
            ambientY * (1 - ptrPresence);

      ctx.clearRect(0, 0, vw, vh);

      // ---------------------------------------------------------------------
      // LAYER 1: Nebula Atmospheric Clouds
      // ---------------------------------------------------------------------
      ctx.save();
      ctx.globalCompositeOperation = isLight ? 'source-over' : 'lighter';

      const cyanFocus = focus === 'email' ? 1.35 : 1.0;
      const violetFocus = focus === 'password' ? 1.4 : 1.0;
      const authGlowBoost = authenticating ? 1.3 : 1.0;

      const nebulae: readonly {
        rgb: readonly [number, number, number];
        alpha: number;
        xFrac: number;
        yFrac: number;
        scaleX: number;
        scaleY: number;
        speed: number;
        bias: number;
      }[] = [
        {
          rgb: isLight ? [14, 165, 233] : [0, 207, 255],
          alpha: (isLight ? 0.085 : 0.09) * cyanFocus * authGlowBoost,
          xFrac: 0.26,
          yFrac: 0.42,
          scaleX: 1.35,
          scaleY: 0.88,
          speed: 0.08,
          bias: 1.0,
        },
        {
          rgb: [139, 53, 255],
          alpha: (isLight ? 0.075 : 0.105) * violetFocus * authGlowBoost,
          xFrac: 0.72,
          yFrac: 0.34,
          scaleX: 1.45,
          scaleY: 0.92,
          speed: 0.065,
          bias: 1.0,
        },
        {
          rgb: [59, 130, 246],
          alpha: (isLight ? 0.065 : 0.085) * authGlowBoost,
          xFrac: 0.5,
          yFrac: 0.82,
          scaleX: 1.7,
          scaleY: 0.52,
          speed: 0.055,
          bias: 1.0,
        },
      ];

      const maxDim = Math.max(vw, vh);
      for (let i = 0; i < (isLowPower ? 2 : nebulae.length); i++) {
        const n = nebulae[i];
        const ph = t * n.speed + i * 2.1;
        const nx = vw * n.xFrac + (reduced ? 0 : Math.sin(ph) * vw * 0.045) - normX * 14;
        const ny = vh * n.yFrac + (reduced ? 0 : Math.cos(ph * 0.8) * vh * 0.04) - normY * 10;
        const radius = maxDim * 0.42;

        ctx.save();
        ctx.translate(nx, ny);
        ctx.scale(n.scaleX, n.scaleY);
        const grad = ctx.createRadialGradient(0, 0, 0, 0, 0, radius);
        const [r, g, b] = n.rgb;
        grad.addColorStop(0, `rgba(${r}, ${g}, ${b}, ${n.alpha.toFixed(4)})`);
        grad.addColorStop(0.5, `rgba(${r}, ${g}, ${b}, ${(n.alpha * 0.38).toFixed(4)})`);
        grad.addColorStop(1, `rgba(${r}, ${g}, ${b}, 0)`);
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(0, 0, radius, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
      ctx.restore();

      // ---------------------------------------------------------------------
      // LAYER 2: Distant Multi-Depth Starfield
      // ---------------------------------------------------------------------
      if (!isLight) {
        ctx.save();
        for (let i = 0; i < stars.length; i++) {
          const s = stars[i];
          const sx = ((s.x * vw + normX * 10 * s.depth) % vw + vw) % vw;
          const sy = ((s.y * vh + normY * 8 * s.depth) % vh + vh) % vh;
          const twinkle = reduced
            ? 0.72
            : 0.42 + 0.58 * (0.5 + 0.5 * Math.sin(t * s.speed + s.phase));
          const alpha = s.baseAlpha * twinkle;
          const [sr, sg, sb] = s.tint;
          ctx.fillStyle = `rgba(${sr}, ${sg}, ${sb}, ${alpha.toFixed(3)})`;
          ctx.beginPath();
          ctx.arc(sx, sy, s.r, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
      }

      // ---------------------------------------------------------------------
      // LAYER 3: Subtle Horizontal Cosmic Energy Horizon Wave
      // ---------------------------------------------------------------------
      ctx.save();
      ctx.globalCompositeOperation = isLight ? 'source-over' : 'lighter';
      const horizonY = vh * 0.86;
      const horizonGrad = ctx.createLinearGradient(0, horizonY, vw, horizonY);
      horizonGrad.addColorStop(0, 'rgba(0, 207, 255, 0)');
      horizonGrad.addColorStop(0.28, isLight ? 'rgba(56, 189, 248, 0.14)' : 'rgba(0, 207, 255, 0.14)');
      horizonGrad.addColorStop(0.55, isLight ? 'rgba(139, 92, 246, 0.14)' : 'rgba(139, 53, 255, 0.16)');
      horizonGrad.addColorStop(0.8, isLight ? 'rgba(59, 130, 246, 0.1)' : 'rgba(0, 229, 255, 0.11)');
      horizonGrad.addColorStop(1, 'rgba(0, 229, 255, 0)');

      ctx.strokeStyle = horizonGrad;
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      const step = Math.max(28, Math.round(vw / 24));
      for (let x = 0; x <= vw + step; x += step) {
        const wave =
          Math.sin(x * 0.0045 + t * (reduced ? 0 : 0.65)) * 11 +
          Math.cos(x * 0.008 - t * (reduced ? 0 : 0.42)) * 6;
        const y = horizonY + wave;
        if (x === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
      ctx.restore();

      // ---------------------------------------------------------------------
      // LAYER 4: Neural Intelligence Particle Network + Energy Pulses
      // ---------------------------------------------------------------------
      const pullStrength = authenticating ? 0.065 : 0;
      const speedScale = authenticating ? 1.55 : focus !== 'idle' ? 1.15 : 1.0;

      const screenNodes: Array<{ x: number; y: number; r: number; tint: readonly [number, number, number]; alpha: number }> =
        new Array(nodes.length);

      for (let i = 0; i < nodes.length; i++) {
        const n = nodes[i];
        if (!reduced && dt > 0) {
          n.x += n.vx * dt * speedScale;
          n.y += n.vy * dt * speedScale;

          if (pullStrength > 0) {
            n.x += (0.5 - n.x) * pullStrength * dt;
            n.y += (0.5 - n.y) * pullStrength * dt;
          }

          if (n.x < -0.05) n.x = 1.05;
          else if (n.x > 1.05) n.x = -0.05;
          if (n.y < -0.05) n.y = 1.05;
          else if (n.y > 1.05) n.y = -0.05;
        }

        const px = n.x * vw + normX * (isMobile ? 5 : 20 * n.depth);
        const py = n.y * vh + normY * (isMobile ? 4 : 15 * n.depth);

        // Keep central right auth-card text zone subtle so legibility stays razor sharp
        const cardCenterX = vw >= 1024 ? vw * 0.72 : vw * 0.5;
        const cardDist = Math.hypot((px - cardCenterX) / Math.max(1, vw * 0.2), (py - vh * 0.5) / Math.max(1, vh * 0.34));
        const cardDamp = Math.min(1, Math.max(0.32, (cardDist - 0.52) * 0.92));

        const cursorDist = Math.hypot(px - smoothPixelX, py - smoothPixelY);
        const cursorBoost =
          !reduced && !isMobile
            ? Math.max(0, 1 - cursorDist / (Math.min(vw, vh) * 0.32)) * ptrPresence
            : 0;

        const baseNodeAlpha =
          (isLight ? 0.28 : 0.42) +
          (reduced ? 0.1 : 0.16 * (0.5 + 0.5 * Math.sin(t * 0.8 + n.phase))) +
          cursorBoost * 0.35;

        screenNodes[i] = {
          x: px,
          y: py,
          r: n.r * (1 + cursorBoost * 0.35),
          tint: n.tint,
          alpha: Math.min(0.85, baseNodeAlpha * cardDamp * (authenticating ? 1.25 : 1)),
        };
      }

      const maxConnDist = Math.min(175, Math.max(115, vw * 0.125));
      const maxConnDistSq = maxConnDist * maxConnDist;

      ctx.save();
      ctx.globalCompositeOperation = isLight ? 'source-over' : 'lighter';

      // Track eligible links for occasional traveling neural pulse
      const candidateLinks: Array<[number, number]> = [];

      for (let i = 0; i < screenNodes.length; i++) {
        const a = screenNodes[i];
        for (let j = i + 1; j < screenNodes.length; j++) {
          const b = screenNodes[j];
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const dSq = dx * dx + dy * dy;
          if (dSq > maxConnDistSq) continue;

          const dist = Math.sqrt(dSq);
          const prox = 1 - dist / maxConnDist;
          const lineAlpha =
            prox *
            Math.min(a.alpha, b.alpha) *
            (isLight ? 0.32 : authenticating ? 0.52 : 0.34);

          if (lineAlpha < 0.015) continue;

          if (!reduced && candidateLinks.length < 36) {
            candidateLinks.push([i, j]);
          }

          const lineR =
            focus === 'email'
              ? 34
              : focus === 'password'
                ? 148
                : Math.round((a.tint[0] + b.tint[0]) * 0.5);
          const lineG =
            focus === 'email'
              ? 205
              : focus === 'password'
                ? 92
                : Math.round((a.tint[1] + b.tint[1]) * 0.5);
          const lineB = Math.round((a.tint[2] + b.tint[2]) * 0.5);

          ctx.strokeStyle = `rgba(${lineR}, ${lineG}, ${lineB}, ${lineAlpha.toFixed(3)})`;
          ctx.lineWidth = 0.75 + prox * 0.45;
          ctx.beginPath();
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(b.x, b.y);
          ctx.stroke();
        }
      }

      // Spawn & advance occasional subtle neural pulse packets
      if (!reduced && !isLowPower) {
        pulseCooldown -= dt * speedScale;
        if (pulseCooldown <= 0 && candidateLinks.length > 0 && pulses.length < 5) {
          const pair = candidateLinks[Math.floor(Math.random() * candidateLinks.length)];
          pulses.push({
            fromIdx: pair[0],
            toIdx: pair[1],
            progress: 0,
            speed: 0.75 + Math.random() * 0.65,
            hue: focus === 'password' ? 'violet' : Math.random() > 0.45 ? 'cyan' : 'violet',
          });
          pulseCooldown = authenticating ? 0.25 : 0.7 + Math.random() * 0.9;
        }

        for (let pIdx = pulses.length - 1; pIdx >= 0; pIdx--) {
          const p = pulses[pIdx];
          p.progress += dt * p.speed * speedScale;
          if (p.progress >= 1 || p.fromIdx >= screenNodes.length || p.toIdx >= screenNodes.length) {
            pulses.splice(pIdx, 1);
            continue;
          }
          const a = screenNodes[p.fromIdx];
          const b = screenNodes[p.toIdx];
          const px = a.x + (b.x - a.x) * p.progress;
          const py = a.y + (b.y - a.y) * p.progress;
          const fade = Math.sin(p.progress * Math.PI);
          const pulseColor =
            p.hue === 'cyan'
              ? `rgba(0, 229, 255, ${(0.85 * fade).toFixed(3)})`
              : `rgba(180, 76, 255, ${(0.85 * fade).toFixed(3)})`;

          ctx.fillStyle = pulseColor;
          ctx.beginPath();
          ctx.arc(px, py, 2.2, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      // Draw glowing neural particle nodes
      for (let i = 0; i < screenNodes.length; i++) {
        const node = screenNodes[i];
        if (node.alpha < 0.02) continue;
        const [r, g, b] = node.tint;

        const haloRadius = node.r * 3.4;
        const grad = ctx.createRadialGradient(node.x, node.y, 0, node.x, node.y, haloRadius);
        grad.addColorStop(0, `rgba(${isLight ? r : 255}, ${isLight ? g : 255}, 255, ${(node.alpha * 0.9).toFixed(3)})`);
        grad.addColorStop(0.35, `rgba(${r}, ${g}, ${b}, ${(node.alpha * 0.48).toFixed(3)})`);
        grad.addColorStop(1, `rgba(${r}, ${g}, ${b}, 0)`);

        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(node.x, node.y, haloRadius, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    };

    const tick = (now: number) => {
      if (!isRunning || document.hidden || reduceMotionRef.current) {
        isRunning = false;
        rafId = 0;
        return;
      }
      const dt = lastTs > 0 ? Math.min((now - lastTs) / 1000, 0.08) : 0.016;
      lastTs = now;
      elapsed += dt;
      renderScene(elapsed, dt);
      rafId = requestAnimationFrame(tick);
    };

    const start = () => {
      if (isRunning || document.hidden || reduceMotionRef.current) return;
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

    triggerStaticRenderRef.current = () => {
      if (reduceMotionRef.current) {
        stop();
        renderScene(elapsed, 0);
      } else if (!document.hidden) {
        start();
      }
    };

    const handleVisibilityChange = () => {
      if (document.hidden) {
        stop();
      } else if (!reduceMotionRef.current) {
        start();
      }
    };

    const onResize = () => {
      resize();
      if (reduceMotionRef.current) {
        renderScene(elapsed, 0);
      }
    };

    window.addEventListener('resize', onResize, { passive: true });
    window.addEventListener('pointermove', handlePointerMove, { passive: true });
    window.addEventListener('mouseout', handleMouseOut, { passive: true });
    document.addEventListener('visibilitychange', handleVisibilityChange);

    resize();
    if (reduceMotionRef.current) {
      renderScene(elapsed, 0);
    } else if (!document.hidden) {
      start();
    }

    return () => {
      stop();
      triggerStaticRenderRef.current = null;
      window.removeEventListener('resize', onResize);
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('mouseout', handleMouseOut);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, []);

  const isLight = theme === 'light';

  return (
    <div
      className={`pointer-events-none fixed inset-0 overflow-hidden transition-colors duration-500 ${
        isLight ? 'bg-[#EEF3FC]' : 'bg-[#030817]'
      }`}
      aria-hidden="true"
    >
      {/* Deep Space Cosmic Foundation Gradient */}
      <div
        className="absolute inset-0 transition-opacity duration-500"
        style={{
          background: isLight
            ? 'radial-gradient(ellipse 92% 72% at 24% 38%, rgba(186, 230, 253, 0.55) 0%, rgba(224, 231, 255, 0.5) 45%, #EEF3FC 100%)'
            : 'radial-gradient(ellipse 88% 72% at 25% 42%, rgba(15, 36, 82, 0.62) 0%, rgba(7, 20, 43, 0.88) 48%, #030817 100%)',
        }}
      />

      {/* Starfield, Nebula Clouds, Cosmic Horizon Wave & Living Neural Particle Network */}
      <canvas ref={canvasRef} className="absolute inset-0 w-full h-full" />

      {/* Subtle Readability & Outer Edge Vignette */}
      <div
        className="absolute inset-0"
        style={{
          background: isLight
            ? 'radial-gradient(circle at 72% 48%, rgba(255, 255, 255, 0.24) 0%, transparent 55%)'
            : 'radial-gradient(circle at 72% 50%, rgba(3, 8, 23, 0.26) 0%, rgba(3, 8, 23, 0.14) 44%, rgba(2, 5, 16, 0.64) 100%)',
        }}
      />
    </div>
  );
};
