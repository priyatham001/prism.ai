import React, { useEffect, useRef } from 'react';
import {
  getConstellationState,
  subscribeConstellationEvents,
  subscribeConstellationState,
  type ConstellationAgentId,
  type ConstellationAgentStatus,
  type ConstellationRuntimeState,
} from './constellationBus';

interface LivingConstellationCanvasProps {
  theme: 'light' | 'dark';
}

interface StarParticle {
  x: number; // normalized [0, 1]
  y: number; // normalized [0, 1]
  vx: number; // normalized/sec
  vy: number;
  depth: number; // 0.15 .. 0.9
  size: number;
  alpha: number;
  twinkleSpeed: number;
  twinklePhase: number;
  tint: 'white' | 'blue' | 'cyan' | 'violet';
}

interface DustParticle {
  x: number; // px
  y: number; // px
  vx: number; // px/s
  vy: number; // px/s
  depth: number;
  size: number;
  alpha: number;
  hue: 'cyan' | 'blue' | 'violet' | 'slate';
}

interface NeuralNode {
  x: number;
  y: number;
  vx: number;
  vy: number;
  depth: number;
  radius: number;
  wanderPhase: number;
  wanderFreq: number;
  baseAlpha: number;
  highlight: number; // transient glow [0..1]
  hue: 'cyan' | 'indigo' | 'violet' | 'sky';
}

interface WaveParticle {
  stream: 0 | 1 | 2;
  u: number; // horizontal phase [0..1]
  speed: number; // px/s
  offsetY: number; // spread around wave crest
  depth: number;
  size: number;
  alpha: number;
  transferPhase: number;
  transferAmp: number;
  colorMix: number; // 0..1 gradient position
}

interface EnergyPulse {
  fromIdx: number;
  toIdx: number;
  progress: number;
  speed: number;
  hopsLeft: number;
  color: string;
}

interface ShockwaveRing {
  x: number;
  y: number;
  radius: number;
  maxRadius: number;
  alpha: number;
  color: string;
  lineWidth: number;
}

interface AgentTravelPulse {
  fromAgent: ConstellationAgentId;
  toAgent: ConstellationAgentId;
  progress: number;
  speed: number;
  color: string;
}

interface AgentConfig {
  id: ConstellationAgentId;
  label: string;
  anchorX: number;
  anchorY: number;
  darkColor: [number, number, number];
  lightColor: [number, number, number];
  orbitPhase: number;
}

const AGENT_CONFIGS: AgentConfig[] = [
  {
    id: 'security',
    label: 'SECURITY',
    anchorX: 0.13,
    anchorY: 0.24,
    darkColor: [255, 100, 124], // #FF647C Security Rose
    lightColor: [225, 29, 72],
    orbitPhase: 0.4,
  },
  {
    id: 'performance',
    label: 'PERFORMANCE',
    anchorX: 0.87,
    anchorY: 0.24,
    darkColor: [255, 184, 77], // #FFB84D Performance Amber
    lightColor: [217, 119, 6],
    orbitPhase: 1.9,
  },
  {
    id: 'quality',
    label: 'CODE QUALITY',
    anchorX: 0.14,
    anchorY: 0.77,
    darkColor: [53, 214, 160], // #35D6A0 Code Quality Emerald
    lightColor: [5, 150, 105],
    orbitPhase: 3.4,
  },
  {
    id: 'coordinator',
    label: 'COORDINATOR',
    anchorX: 0.86,
    anchorY: 0.76,
    darkColor: [167, 139, 250], // #A78BFA Coordinator Violet
    lightColor: [124, 58, 237],
    orbitPhase: 4.8,
  },
];

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function rgbStr(rgb: [number, number, number], alpha: number): string {
  return `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${clamp(alpha, 0, 1).toFixed(3)})`;
}

function computePerfScale(width: number): number {
  const cores = typeof navigator !== 'undefined' ? navigator.hardwareConcurrency || 4 : 4;
  let scale = 1;
  if (width < 640) scale = 0.55;
  else if (width < 1024) scale = 0.78;
  if (cores <= 2) scale *= 0.65;
  else if (cores <= 4) scale *= 0.85;
  return clamp(scale, 0.42, 1.1);
}

/**
 * LivingConstellationBackdrop
 * Unified 5-system background for PRISM AI's main workspace/chat surface:
 * 1. Deep-Space Foundation (CSS nebula layers + multi-depth twinkling starfield + cosmic dust)
 * 2. Neural Intelligence Network (spatial-grid dynamic connections + branching energy pulses)
 * 3. Four Multi-Agent Constellation Nodes (real backend state-bound, subtle peripheral orbs)
 * 4. Infinite Flowing Particle Waves (non-resetting harmonic streams attenuated behind center)
 * 5. Interactive Mouse-Reactive Constellation + chat/upload energy reactions
 */
export const LivingConstellationBackdrop: React.FC<LivingConstellationCanvasProps> = React.memo(
  ({ theme }) => {
    const containerRef = useRef<HTMLDivElement | null>(null);
    const canvasRef = useRef<HTMLCanvasElement | null>(null);
    const themeRef = useRef<'light' | 'dark'>(theme);
    const redrawStaticRef = useRef<(() => void) | null>(null);
    themeRef.current = theme;

    useEffect(() => {
      redrawStaticRef.current?.();
    }, [theme]);

    useEffect(() => {
      const container = containerRef.current;
      const canvas = canvasRef.current;
      if (!container || !canvas) return;
      const ctx = canvas.getContext('2d', { alpha: true });
      if (!ctx) return;

      let width = Math.max(320, container.clientWidth || window.innerWidth);
      let height = Math.max(320, container.clientHeight || window.innerHeight);
      let dpr = Math.min(window.devicePixelRatio || 1, 2);

      const motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
      let reducedMotion = motionQuery.matches;

      // Simulation state (zero React re-renders per frame)
      let runtimeState: ConstellationRuntimeState = getConstellationState();
      const agentIntensity: Record<ConstellationAgentId, number> = {
        security: 0,
        performance: 0,
        quality: 0,
        coordinator: 0,
      };

      let thinkingBoost = runtimeState.aiThinking ? 1 : 0;
      let typingEnergy = 0;
      let typingTargetX = width * 0.5;
      let typingTargetY = height * 0.56;

      // Smooth pointer state
      let pointerActive = false;
      let pointerTargetX = width * 0.5;
      let pointerTargetY = height * 0.45;
      let pointerX = width * 0.5;
      let pointerY = height * 0.45;
      let pointerStrength = 0;
      let lastPointerMoveAt = 0;

      // Particle pools
      let stars: StarParticle[] = [];
      let dust: DustParticle[] = [];
      let nodes: NeuralNode[] = [];
      let waves: WaveParticle[] = [];
      const pulses: EnergyPulse[] = [];
      const shockwaves: ShockwaveRing[] = [];
      const agentPulses: AgentTravelPulse[] = [];

      // Spatial grid scratch buffers (reused every frame to avoid GC churn)
      const gridBuckets = new Map<number, number[]>();
      const activeAdjacency = new Map<number, number[]>();

      const buildPools = (w: number, h: number) => {
        const scale = computePerfScale(w);
        const starCount = Math.round(210 * scale);
        const dustCount = Math.round(64 * scale);
        const nodeCount = Math.round(104 * scale);
        const waveCount = Math.round(230 * scale);

        const starTints: StarParticle['tint'][] = ['white', 'white', 'blue', 'cyan', 'violet'];
        stars = Array.from({ length: starCount }, (_, i) => {
          const depth = 0.16 + ((i * 37) % 100) / 130;
          return {
            x: Math.random(),
            y: Math.random(),
            vx: (0.0012 + Math.random() * 0.0024) * depth * (Math.random() > 0.25 ? 1 : -0.4),
            vy: (Math.random() - 0.5) * 0.0012 * depth,
            depth,
            size: (0.55 + Math.random() * 1.15) * (0.65 + depth * 0.45),
            alpha: 0.22 + Math.random() * 0.68,
            twinkleSpeed: 0.45 + Math.random() * 1.65,
            twinklePhase: Math.random() * Math.PI * 2,
            tint: starTints[i % starTints.length],
          };
        });

        const dustHues: DustParticle['hue'][] = ['cyan', 'blue', 'violet', 'slate'];
        dust = Array.from({ length: dustCount }, (_, i) => {
          const depth = 0.25 + Math.random() * 0.75;
          const mode = i % 3;
          const baseSpeed = (6 + Math.random() * 12) * depth;
          return {
            x: Math.random() * w,
            y: Math.random() * h,
            vx: mode === 0 ? baseSpeed : mode === 1 ? baseSpeed * 0.78 : (Math.random() - 0.5) * 5,
            vy:
              mode === 0
                ? (Math.random() - 0.5) * 4
                : mode === 1
                  ? -baseSpeed * 0.42
                  : -baseSpeed * 0.72,
            depth,
            size: 1.1 + Math.random() * 1.8 * depth,
            alpha: 0.12 + Math.random() * 0.24,
            hue: dustHues[i % dustHues.length],
          };
        });

        const nodeHues: NeuralNode['hue'][] = ['sky', 'indigo', 'violet', 'cyan'];
        nodes = Array.from({ length: nodeCount }, (_, i) => {
          const depth = 0.35 + Math.random() * 0.65;
          const angle = Math.random() * Math.PI * 2;
          const speed = (7 + Math.random() * 13) * (0.55 + depth * 0.55);
          return {
            x: Math.random() * w,
            y: Math.random() * h,
            vx: Math.cos(angle) * speed,
            vy: Math.sin(angle) * speed,
            depth,
            radius: 1.2 + Math.random() * 1.5 * depth,
            wanderPhase: Math.random() * Math.PI * 2,
            wanderFreq: 0.25 + Math.random() * 0.45,
            baseAlpha: 0.34 + Math.random() * 0.42,
            highlight: 0,
            hue: nodeHues[i % nodeHues.length],
          };
        });

        waves = Array.from({ length: waveCount }, (_, i) => {
          const stream = (i % 3) as 0 | 1 | 2;
          const depth = 0.35 + Math.random() * 0.65;
          return {
            stream,
            u: Math.random(),
            speed: (18 + Math.random() * 18) * (stream === 1 ? 0.88 : 1.04) * (0.7 + depth * 0.4),
            offsetY: (Math.random() - 0.5) * (stream === 0 ? 74 : stream === 1 ? 92 : 64),
            depth,
            size: 0.95 + Math.random() * 1.45,
            alpha: 0.24 + Math.random() * 0.48,
            transferPhase: Math.random() * Math.PI * 2,
            transferAmp: Math.random() > 0.78 ? 22 + Math.random() * 28 : 4 + Math.random() * 9,
            colorMix: Math.random(),
          };
        });

        pulses.length = 0;
        shockwaves.length = 0;
        agentPulses.length = 0;
      };

      const resizeCanvas = () => {
        const rect = container.getBoundingClientRect();
        const nextW = Math.max(320, Math.round(rect.width || window.innerWidth));
        const nextH = Math.max(320, Math.round(rect.height || window.innerHeight));
        const nextDpr = Math.min(window.devicePixelRatio || 1, 2);

        const sizeChanged = Math.abs(nextW - width) > 2 || Math.abs(nextH - height) > 2;
        width = nextW;
        height = nextH;
        dpr = nextDpr;

        canvas.width = Math.round(width * dpr);
        canvas.height = Math.round(height * dpr);
        canvas.style.width = `${width}px`;
        canvas.style.height = `${height}px`;

        if (sizeChanged || stars.length === 0) {
          if (stars.length === 0) {
            buildPools(width, height);
          } else {
            // Reposition softly on resize without hard reset
            for (const d of dust) {
              d.x = ((d.x % width) + width) % width;
              d.y = ((d.y % height) + height) % height;
            }
            for (const n of nodes) {
              n.x = clamp(n.x, 0, width);
              n.y = clamp(n.y, 0, height);
            }
          }
        }
      };

      resizeCanvas();

      const resizeObserver = new ResizeObserver(() => {
        resizeCanvas();
        if (reducedMotion) renderFrame(0, 0);
      });
      resizeObserver.observe(container);

      const toLocalCoords = (clientX?: number, clientY?: number) => {
        const rect = container.getBoundingClientRect();
        if (typeof clientX !== 'number' || typeof clientY !== 'number') {
          return { x: width * 0.5, y: height * 0.56 };
        }
        return {
          x: clamp(clientX - rect.left, 24, width - 24),
          y: clamp(clientY - rect.top, 24, height - 24),
        };
      };

      const onPointerMove = (e: PointerEvent) => {
        const rect = container.getBoundingClientRect();
        const lx = e.clientX - rect.left;
        const ly = e.clientY - rect.top;
        if (lx < -40 || ly < -40 || lx > rect.width + 40 || ly > rect.height + 40) return;
        pointerTargetX = lx;
        pointerTargetY = ly;
        pointerActive = true;
        lastPointerMoveAt = performance.now();
      };

      const onPointerDown = (e: PointerEvent) => {
        const rect = container.getBoundingClientRect();
        const lx = e.clientX - rect.left;
        const ly = e.clientY - rect.top;
        if (lx < 0 || ly < 0 || lx > rect.width || ly > rect.height) return;
        pointerTargetX = lx;
        pointerTargetY = ly;
        pointerActive = true;
        lastPointerMoveAt = performance.now();
        if (e.pointerType === 'touch') {
          shockwaves.push({
            x: lx,
            y: ly,
            radius: 6,
            maxRadius: 110,
            alpha: 0.28,
            color: themeRef.current === 'dark' ? '56, 189, 248' : '79, 70, 229',
            lineWidth: 1.2,
          });
        }
      };

      const onPointerLeave = () => {
        pointerActive = false;
      };

      window.addEventListener('pointermove', onPointerMove, { passive: true });
      window.addEventListener('pointerdown', onPointerDown, { passive: true });
      document.addEventListener('mouseleave', onPointerLeave);

      const unsubState = subscribeConstellationState((next) => {
        runtimeState = next;
      });

      const unsubEvents = subscribeConstellationEvents((ev) => {
        if (reducedMotion) return;
        if (ev.type === 'typing') {
          const pt = toLocalCoords(ev.x, ev.y);
          typingTargetX = pt.x;
          typingTargetY = pt.y;
          typingEnergy = Math.min(1, typingEnergy + 0.34);
          if (shockwaves.length < 7 && Math.random() > 0.45) {
            shockwaves.push({
              x: pt.x + (Math.random() - 0.5) * 90,
              y: pt.y + (Math.random() - 0.5) * 26,
              radius: 8,
              maxRadius: 120,
              alpha: 0.16,
              color: themeRef.current === 'dark' ? '99, 102, 241' : '79, 70, 229',
              lineWidth: 1,
            });
          }
        } else if (ev.type === 'send_message') {
          const pt = toLocalCoords(ev.x, ev.y);
          shockwaves.push({
            x: pt.x,
            y: pt.y,
            radius: 14,
            maxRadius: Math.max(width, height) * 0.62,
            alpha: 0.42,
            color: themeRef.current === 'dark' ? '56, 189, 248' : '59, 130, 246',
            lineWidth: 1.8,
          });
          shockwaves.push({
            x: pt.x,
            y: pt.y,
            radius: 6,
            maxRadius: Math.max(width, height) * 0.44,
            alpha: 0.28,
            color: themeRef.current === 'dark' ? '168, 85, 247' : '124, 58, 237',
            lineWidth: 1.2,
          });
          // Energize nearest neural nodes softly
          for (let i = 0; i < nodes.length; i += 1) {
            const dx = nodes[i].x - pt.x;
            const dy = nodes[i].y - pt.y;
            if (dx * dx + dy * dy < 240 * 240) {
              nodes[i].highlight = Math.min(1, nodes[i].highlight + 0.85);
            }
          }
        } else if (ev.type === 'upload_reaction') {
          const pt = toLocalCoords(ev.x, ev.y);
          shockwaves.push({
            x: pt.x,
            y: pt.y,
            radius: 10,
            maxRadius: 210,
            alpha: 0.36,
            color: themeRef.current === 'dark' ? '34, 211, 238' : '14, 165, 233',
            lineWidth: 1.5,
          });
          for (let i = 0; i < nodes.length; i += 1) {
            const dx = nodes[i].x - pt.x;
            const dy = nodes[i].y - pt.y;
            const d2 = dx * dx + dy * dy;
            if (d2 < 190 * 190 && d2 > 4) {
              const d = Math.sqrt(d2);
              nodes[i].vx += (dx / d) * 26;
              nodes[i].vy += (dy / d) * 26;
              nodes[i].highlight = Math.min(1, nodes[i].highlight + 0.75);
            }
          }
        } else if (ev.type === 'agent_pulse') {
          const cfg = AGENT_CONFIGS.find((a) => a.id === ev.agent);
          if (cfg) {
            const ax = cfg.anchorX * width;
            const ay = cfg.anchorY * height;
            const col = (themeRef.current === 'dark' ? cfg.darkColor : cfg.lightColor).join(', ');
            shockwaves.push({
              x: ax,
              y: ay,
              radius: 10,
              maxRadius: 150,
              alpha: ev.status === 'active' ? 0.44 : 0.26,
              color: col,
              lineWidth: 1.5,
            });
            if (ev.agent !== 'coordinator' && ev.status === 'active') {
              agentPulses.push({
                fromAgent: ev.agent,
                toAgent: 'coordinator',
                progress: 0,
                speed: 0.85,
                color: col,
              });
            }
          }
        }
      });

      const getWavePoint = (p: WaveParticle, t: number, w: number, h: number, parallaxX: number, parallaxY: number) => {
        const span = w + 180;
        const rawX = ((p.u * span + t * p.speed * (1 + thinkingBoost * 0.45)) % span) - 90;
        const nx = rawX / Math.max(1, w);

        // 3 flowing harmonic ribbons across the universe
        const baseCenters = [0.27, 0.56, 0.8];
        const baseY = baseCenters[p.stream] * h;
        const freq1 = p.stream === 0 ? 4.4 : p.stream === 1 ? 3.5 : 5.1;
        const freq2 = p.stream === 0 ? 2.1 : p.stream === 1 ? 2.7 : 1.9;
        const amp1 = (p.stream === 1 ? 48 : 38) * clamp(h / 760, 0.55, 1.25);
        const amp2 = 20 * clamp(h / 760, 0.55, 1.25);

        const waveY =
          Math.sin(nx * freq1 + t * (0.28 + p.stream * 0.06) + p.stream * 1.4) * amp1 +
          Math.cos(nx * freq2 - t * 0.19 + p.transferPhase) * amp2;

        // Occasional particles slowly glide/transfer vertically between adjacent waves
        const transfer = Math.sin(t * 0.24 + p.transferPhase) * p.transferAmp;
        const x = rawX + parallaxX * p.depth * 14;
        const y = baseY + waveY + p.offsetY + transfer + parallaxY * p.depth * 10;

        return { x, y, nx };
      };

      // Central text/composer corridor attenuation so typography stays crystal clear
      const centerCalmFactor = (x: number, y: number): number => {
        const cx = width * 0.5;
        const cy = height * 0.49;
        const rx = Math.max(220, Math.min(430, width * 0.34));
        const ry = Math.max(180, Math.min(280, height * 0.34));
        const dx = (x - cx) / rx;
        const dy = (y - cy) / ry;
        const d2 = dx * dx + dy * dy;
        if (d2 >= 1) return 1;
        // Smoothly dim to ~0.46 at core center
        return 0.46 + 0.54 * d2;
      };

      let lastPulseSpawnAt = 0;
      let lastAgentPulseSpawnAt = 0;

      const renderFrame = (dt: number, elapsedSec: number) => {
        const isDark = themeRef.current === 'dark';

        // Smooth thinking & typing transitions
        const targetThinking = runtimeState.aiThinking || runtimeState.analyzingCode ? 1 : 0;
        thinkingBoost = lerp(thinkingBoost, targetThinking, Math.min(1, dt * 2.4));
        typingEnergy = Math.max(0, typingEnergy - dt * 0.68);

        // Smooth pointer fade when cursor stops moving
        const nowMs = performance.now();
        const cursorRecentlyActive = pointerActive && nowMs - lastPointerMoveAt < 2100;
        pointerStrength = lerp(
          pointerStrength,
          cursorRecentlyActive ? 1 : 0,
          Math.min(1, dt * (cursorRecentlyActive ? 6.5 : 1.8)),
        );
        pointerX = lerp(pointerX, pointerTargetX, Math.min(1, dt * 9));
        pointerY = lerp(pointerY, pointerTargetY, Math.min(1, dt * 9));

        const normPX = pointerStrength * ((pointerX / Math.max(1, width)) * 2 - 1);
        const normPY = pointerStrength * ((pointerY / Math.max(1, height)) * 2 - 1);

        // Update CSS parallax custom properties without triggering React renders
        container.style.setProperty('--constellation-px', `${(normPX * 16).toFixed(2)}px`);
        container.style.setProperty('--constellation-py', `${(normPY * 12).toFixed(2)}px`);

        ctx.save();
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, width, height);

        // Soft pointer atmospheric light field (layer 5)
        if (pointerStrength > 0.02) {
          const glowR = Math.min(280, Math.max(180, width * 0.22));
          const grad = ctx.createRadialGradient(pointerX, pointerY, 0, pointerX, pointerY, glowR);
          if (isDark) {
            grad.addColorStop(0, `rgba(56, 189, 248, ${(0.11 * pointerStrength).toFixed(3)})`);
            grad.addColorStop(0.45, `rgba(99, 102, 241, ${(0.06 * pointerStrength).toFixed(3)})`);
            grad.addColorStop(1, 'rgba(99, 102, 241, 0)');
          } else {
            grad.addColorStop(0, `rgba(79, 70, 229, ${(0.08 * pointerStrength).toFixed(3)})`);
            grad.addColorStop(0.5, `rgba(56, 189, 248, ${(0.04 * pointerStrength).toFixed(3)})`);
            grad.addColorStop(1, 'rgba(56, 189, 248, 0)');
          }
          ctx.fillStyle = grad;
          ctx.beginPath();
          ctx.arc(pointerX, pointerY, glowR, 0, Math.PI * 2);
          ctx.fill();
        }

        // ======================================================
        // LAYER 1: DISTANT STARFIELD (deep space, slow continuous drift & twinkle)
        // ======================================================
        for (let i = 0; i < stars.length; i += 1) {
          const s = stars[i];
          if (dt > 0) {
            s.x = (s.x + s.vx * dt + 1) % 1;
            s.y = (s.y + s.vy * dt + 1) % 1;
          }
          const sx = s.x * width + normPX * s.depth * 7;
          const sy = s.y * height + normPY * s.depth * 5;
          const twinkle = 0.62 + 0.38 * Math.sin(elapsedSec * s.twinkleSpeed + s.twinklePhase);
          const alpha = s.alpha * twinkle * (isDark ? 0.92 : 0.32);

          if (s.tint === 'blue') {
            ctx.fillStyle = `rgba(147, 197, 253, ${alpha.toFixed(3)})`;
          } else if (s.tint === 'cyan') {
            ctx.fillStyle = `rgba(165, 243, 252, ${alpha.toFixed(3)})`;
          } else if (s.tint === 'violet') {
            ctx.fillStyle = `rgba(196, 181, 253, ${alpha.toFixed(3)})`;
          } else {
            ctx.fillStyle = isDark
              ? `rgba(241, 245, 249, ${alpha.toFixed(3)})`
              : `rgba(71, 85, 105, ${alpha.toFixed(3)})`;
          }

          ctx.beginPath();
          ctx.arc(sx, sy, s.size, 0, Math.PI * 2);
          ctx.fill();
        }

        // ======================================================
        // LAYER 2: COSMIC DUST (multi-directional particles with soft blur halo)
        // ======================================================
        for (let i = 0; i < dust.length; i += 1) {
          const d = dust[i];
          if (dt > 0) {
            d.x = ((d.x + d.vx * dt) % (width + 40) + (width + 40)) % (width + 40);
            d.y = ((d.y + d.vy * dt) % (height + 40) + (height + 40)) % (height + 40);
          }
          const dx = d.x - 20 + normPX * d.depth * 13;
          const dy = d.y - 20 + normPY * d.depth * 10;
          const calm = centerCalmFactor(dx, dy);
          const a = d.alpha * calm * (isDark ? 1 : 0.45);

          const dustRgb =
            d.hue === 'cyan'
              ? isDark
                ? '56, 189, 248'
                : '14, 165, 233'
              : d.hue === 'violet'
                ? isDark
                  ? '167, 139, 250'
                  : '124, 58, 237'
                : d.hue === 'blue'
                  ? isDark
                    ? '96, 165, 250'
                    : '59, 130, 246'
                  : isDark
                    ? '203, 213, 225'
                    : '100, 116, 139';

          ctx.fillStyle = `rgba(${dustRgb}, ${(a * 0.35).toFixed(3)})`;
          ctx.beginPath();
          ctx.arc(dx, dy, d.size * 2.1, 0, Math.PI * 2);
          ctx.fill();

          ctx.fillStyle = `rgba(${dustRgb}, ${a.toFixed(3)})`;
          ctx.beginPath();
          ctx.arc(dx, dy, d.size * 0.85, 0, Math.PI * 2);
          ctx.fill();
        }

        // ======================================================
        // PART 4: INFINITE FLOWING PARTICLE WAVES
        // ======================================================
        const wavePositions: Array<{ x: number; y: number; stream: number; alpha: number; color: string }> =
          new Array(waves.length);

        for (let i = 0; i < waves.length; i += 1) {
          const wp = waves[i];
          const pos = getWavePoint(wp, elapsedSec, width, height, normPX, normPY);
          const calm = centerCalmFactor(pos.x, pos.y);
          const waveAlpha = wp.alpha * calm * (1 + thinkingBoost * 0.28) * (isDark ? 0.82 : 0.34);

          let rgb: string;
          if (wp.stream === 0) {
            // Blue -> Cyan
            const r = Math.round(lerp(isDark ? 59 : 37, isDark ? 34 : 14, wp.colorMix));
            const g = Math.round(lerp(isDark ? 130 : 99, isDark ? 211 : 165, wp.colorMix));
            const b = Math.round(lerp(isDark ? 246 : 235, isDark ? 238 : 233, wp.colorMix));
            rgb = `${r}, ${g}, ${b}`;
          } else if (wp.stream === 1) {
            // Indigo -> Violet
            const r = Math.round(lerp(isDark ? 99 : 79, isDark ? 168 : 139, wp.colorMix));
            const g = Math.round(lerp(isDark ? 102 : 70, isDark ? 85 : 92, wp.colorMix));
            const b = Math.round(lerp(isDark ? 241 : 229, isDark ? 247 : 246, wp.colorMix));
            rgb = `${r}, ${g}, ${b}`;
          } else {
            // Cyan -> Indigo-Violet
            const r = Math.round(lerp(isDark ? 56 : 14, isDark ? 129 : 99, wp.colorMix));
            const g = Math.round(lerp(isDark ? 189 : 165, isDark ? 140 : 102, wp.colorMix));
            const b = Math.round(lerp(isDark ? 248 : 233, isDark ? 248 : 241, wp.colorMix));
            rgb = `${r}, ${g}, ${b}`;
          }

          wavePositions[i] = { x: pos.x, y: pos.y, stream: wp.stream, alpha: waveAlpha, color: rgb };

          if (pos.x >= -20 && pos.x <= width + 20 && pos.y >= -20 && pos.y <= height + 20) {
            ctx.fillStyle = `rgba(${rgb}, ${waveAlpha.toFixed(3)})`;
            ctx.beginPath();
            ctx.arc(pos.x, pos.y, wp.size, 0, Math.PI * 2);
            ctx.fill();
          }
        }

        // Subtle filament connections between nearby crest particles in selected streams
        ctx.lineWidth = 0.7;
        for (let i = 0; i < wavePositions.length; i += 2) {
          const a = wavePositions[i];
          if (a.x < -10 || a.x > width + 10) continue;
          let linked = 0;
          for (let j = i + 1; j < Math.min(wavePositions.length, i + 18); j += 1) {
            const b = wavePositions[j];
            if (a.stream !== b.stream) continue;
            const dx = b.x - a.x;
            const dy = b.y - a.y;
            const d2 = dx * dx + dy * dy;
            if (d2 < 52 * 52 && d2 > 9) {
              const dist = Math.sqrt(d2);
              const lineAlpha = (1 - dist / 52) * Math.min(a.alpha, b.alpha) * 0.42;
              if (lineAlpha > 0.02) {
                ctx.strokeStyle = `rgba(${a.color}, ${lineAlpha.toFixed(3)})`;
                ctx.beginPath();
                ctx.moveTo(a.x, a.y);
                ctx.lineTo(b.x, b.y);
                ctx.stroke();
                linked += 1;
                if (linked >= 2) break;
              }
            }
          }
        }

        // ======================================================
        // PART 2 & 5: NEURAL INTELLIGENCE NETWORK + MOUSE ATTRACTION
        // ======================================================
        const connectDist = width < 640 ? 96 : 130;
        const cellSize = connectDist;
        const cols = Math.max(1, Math.ceil((width + 80) / cellSize));
        gridBuckets.clear();
        activeAdjacency.clear();

        const interactRadius = width < 640 ? 130 : 175;
        const interactR2 = interactRadius * interactRadius;

        for (let i = 0; i < nodes.length; i += 1) {
          const n = nodes[i];
          if (dt > 0) {
            // Subtle organic directional wander
            const turn = Math.sin(elapsedSec * n.wanderFreq + n.wanderPhase) * 0.28 * dt;
            const cosT = Math.cos(turn);
            const sinT = Math.sin(turn);
            const nvx = n.vx * cosT - n.vy * sinT;
            const nvy = n.vx * sinT + n.vy * cosT;
            n.vx = nvx;
            n.vy = nvy;

            // Speed multiplier during thinking without jerky jumps
            const speedMul = 1 + thinkingBoost * 0.48;

            // Gentle pointer attraction (never aggressive chasing)
            if (pointerStrength > 0.05) {
              const dxp = pointerX - n.x;
              const dyp = pointerY - n.y;
              const d2p = dxp * dxp + dyp * dyp;
              if (d2p < interactR2 && d2p > 144) {
                const distP = Math.sqrt(d2p);
                const pull = (1 - distP / interactRadius) * 14 * pointerStrength * dt;
                n.x += (dxp / distP) * pull;
                n.y += (dyp / distP) * pull;
              }
            }

            // Gentle typing attraction near composer
            if (typingEnergy > 0.08) {
              const dxt = typingTargetX - n.x;
              const dyt = typingTargetY - n.y;
              const d2t = dxt * dxt + dyt * dyt;
              if (d2t < 240 * 240 && d2t > 400) {
                const distT = Math.sqrt(d2t);
                const pullT = (1 - distT / 240) * 11 * typingEnergy * dt;
                n.x += (dxt / distT) * pullT;
                n.y += (dyt / distT) * pullT;
              }
            }

            n.x += n.vx * speedMul * dt;
            n.y += n.vy * speedMul * dt;

            // Clamp velocity gently after burst reactions
            const curSpeed = Math.hypot(n.vx, n.vy);
            if (curSpeed > 30) {
              n.vx *= 0.96;
              n.vy *= 0.96;
            }

            // Seamless margin wrap-around
            if (n.x < -36) n.x = width + 35;
            else if (n.x > width + 36) n.x = -35;
            if (n.y < -36) n.y = height + 35;
            else if (n.y > height + 36) n.y = -35;

            n.highlight = Math.max(0, n.highlight - dt * 0.9);
          }

          const gx = Math.floor((n.x + 40) / cellSize);
          const gy = Math.floor((n.y + 40) / cellSize);
          const key = gy * cols + gx;
          let bucket = gridBuckets.get(key);
          if (!bucket) {
            bucket = [];
            gridBuckets.set(key, bucket);
          }
          bucket.push(i);
        }

        // Compute dynamic connections via spatial grid (max 4 per node to prevent clutter)
        const connCounts = new Uint8Array(nodes.length);
        const cursorNearbyNodes: Array<{ idx: number; dist: number; px: number; py: number }> = [];

        for (let i = 0; i < nodes.length; i += 1) {
          const a = nodes[i];
          const ax = a.x + normPX * a.depth * 18;
          const ay = a.y + normPY * a.depth * 14;

          if (pointerStrength > 0.05) {
            const dp = Math.hypot(pointerX - ax, pointerY - ay);
            if (dp < interactRadius * 0.92) {
              cursorNearbyNodes.push({ idx: i, dist: dp, px: ax, py: ay });
            }
          }

          if (connCounts[i] >= 4) continue;

          const gx = Math.floor((a.x + 40) / cellSize);
          const gy = Math.floor((a.y + 40) / cellSize);

          for (let ox = -1; ox <= 1; ox += 1) {
            for (let oy = -1; oy <= 1; oy += 1) {
              const bucket = gridBuckets.get((gy + oy) * cols + (gx + ox));
              if (!bucket) continue;

              for (let bIdx = 0; bIdx < bucket.length; bIdx += 1) {
                const j = bucket[bIdx];
                if (j <= i) continue;
                if (connCounts[i] >= 4 || connCounts[j] >= 4) continue;

                const b = nodes[j];
                const bx = b.x + normPX * b.depth * 18;
                const by = b.y + normPY * b.depth * 14;
                const dx = bx - ax;
                const dy = by - ay;
                const d2 = dx * dx + dy * dy;
                if (d2 >= connectDist * connectDist || d2 < 25) continue;

                const dist = Math.sqrt(d2);
                const fade = Math.pow(1 - dist / connectDist, 1.35);
                const calm = Math.min(centerCalmFactor(ax, ay), centerCalmFactor(bx, by));

                // Boost lines near cursor or typing composer
                let pointerLineBoost = 0;
                if (pointerStrength > 0.05) {
                  const mx = (ax + bx) * 0.5;
                  const my = (ay + by) * 0.5;
                  const mp = Math.hypot(pointerX - mx, pointerY - my);
                  if (mp < interactRadius) {
                    pointerLineBoost = (1 - mp / interactRadius) * pointerStrength * 0.22;
                  }
                }

                const lineAlpha =
                  (fade * (0.19 + thinkingBoost * 0.14 + typingEnergy * 0.08) + pointerLineBoost) *
                  calm *
                  (isDark ? 1 : 0.42);

                if (lineAlpha > 0.014) {
                  ctx.strokeStyle = isDark
                    ? `rgba(129, 140, 248, ${lineAlpha.toFixed(3)})`
                    : `rgba(79, 70, 229, ${lineAlpha.toFixed(3)})`;
                  ctx.lineWidth = pointerLineBoost > 0.06 ? 1.05 : 0.72;
                  ctx.beginPath();
                  ctx.moveTo(ax, ay);
                  ctx.lineTo(bx, by);
                  ctx.stroke();

                  connCounts[i] += 1;
                  connCounts[j] += 1;

                  let adjI = activeAdjacency.get(i);
                  if (!adjI) {
                    adjI = [];
                    activeAdjacency.set(i, adjI);
                  }
                  adjI.push(j);

                  let adjJ = activeAdjacency.get(j);
                  if (!adjJ) {
                    adjJ = [];
                    activeAdjacency.set(j, adjJ);
                  }
                  adjJ.push(i);
                }
              }
            }
          }
        }

        // Temporary luminous threads from cursor to closest 4 nodes
        if (pointerStrength > 0.05 && cursorNearbyNodes.length > 0) {
          cursorNearbyNodes.sort((a, b) => a.dist - b.dist);
          const maxCursorLinks = Math.min(4, cursorNearbyNodes.length);
          for (let k = 0; k < maxCursorLinks; k += 1) {
            const item = cursorNearbyNodes[k];
            const la =
              (1 - item.dist / (interactRadius * 0.92)) *
              pointerStrength *
              (isDark ? 0.26 : 0.16);
            if (la > 0.015) {
              ctx.strokeStyle = isDark
                ? `rgba(56, 189, 248, ${la.toFixed(3)})`
                : `rgba(79, 70, 229, ${la.toFixed(3)})`;
              ctx.lineWidth = 0.85;
              ctx.beginPath();
              ctx.moveTo(pointerX, pointerY);
              ctx.lineTo(item.px, item.py);
              ctx.stroke();
            }
          }
        }

        // Spawn occasional luminous neural energy pulses along active connections
        const pulseInterval = lerp(760, 250, Math.max(thinkingBoost, typingEnergy * 0.7));
        if (!reducedMotion && nowMs - lastPulseSpawnAt > pulseInterval && activeAdjacency.size > 0 && pulses.length < 18) {
          lastPulseSpawnAt = nowMs;
          const keys = Array.from(activeAdjacency.keys());
          const startIdx = keys[Math.floor(Math.random() * keys.length)];
          const neighbors = activeAdjacency.get(startIdx);
          if (neighbors && neighbors.length > 0) {
            const targetIdx = neighbors[Math.floor(Math.random() * neighbors.length)];
            const colors = isDark
              ? ['56, 189, 248', '167, 139, 250', '129, 140, 248']
              : ['37, 99, 235', '124, 58, 237', '14, 165, 233'];
            pulses.push({
              fromIdx: startIdx,
              toIdx: targetIdx,
              progress: 0,
              speed: 1.05 + Math.random() * 0.9 + thinkingBoost * 0.55,
              hopsLeft: Math.random() > 0.45 ? 1 : 0,
              color: colors[Math.floor(Math.random() * colors.length)],
            });
          }
        }

        // Update & draw traveling energy pulses + destination glow + neighbor spreading
        for (let i = pulses.length - 1; i >= 0; i -= 1) {
          const pulse = pulses[i];
          pulse.progress += pulse.speed * dt;
          const fromN = nodes[pulse.fromIdx];
          const toN = nodes[pulse.toIdx];
          if (!fromN || !toN) {
            pulses.splice(i, 1);
            continue;
          }

          const fx = fromN.x + normPX * fromN.depth * 18;
          const fy = fromN.y + normPY * fromN.depth * 14;
          const tx = toN.x + normPX * toN.depth * 18;
          const ty = toN.y + normPY * toN.depth * 14;
          const dist = Math.hypot(tx - fx, ty - fy);

          if (dist > connectDist * 1.45 || pulse.progress >= 1) {
            toN.highlight = Math.min(1, toN.highlight + 0.72);
            if (pulse.hopsLeft > 0 && pulses.length < 18) {
              const nextNeighbors = activeAdjacency.get(pulse.toIdx);
              if (nextNeighbors && nextNeighbors.length > 0) {
                const candidate = nextNeighbors.find((nIdx) => nIdx !== pulse.fromIdx);
                if (typeof candidate === 'number') {
                  pulses.push({
                    fromIdx: pulse.toIdx,
                    toIdx: candidate,
                    progress: 0,
                    speed: pulse.speed * 0.94,
                    hopsLeft: pulse.hopsLeft - 1,
                    color: pulse.color,
                  });
                }
              }
            }
            pulses.splice(i, 1);
            continue;
          }

          const px = lerp(fx, tx, pulse.progress);
          const py = lerp(fy, ty, pulse.progress);
          const calm = centerCalmFactor(px, py);
          const pAlpha = (isDark ? 0.9 : 0.65) * calm;

          // Subtle trailing streak along segment
          const trailT = Math.max(0, pulse.progress - 0.18);
          const trx = lerp(fx, tx, trailT);
          const tryY = lerp(fy, ty, trailT);
          const grad = ctx.createLinearGradient(trx, tryY, px, py);
          grad.addColorStop(0, `rgba(${pulse.color}, 0)`);
          grad.addColorStop(1, `rgba(${pulse.color}, ${(pAlpha * 0.65).toFixed(3)})`);
          ctx.strokeStyle = grad;
          ctx.lineWidth = 1.6;
          ctx.beginPath();
          ctx.moveTo(trx, tryY);
          ctx.lineTo(px, py);
          ctx.stroke();

          // Luminous core dot
          ctx.fillStyle = `rgba(${pulse.color}, ${(pAlpha * 0.35).toFixed(3)})`;
          ctx.beginPath();
          ctx.arc(px, py, 5.2, 0, Math.PI * 2);
          ctx.fill();

          ctx.fillStyle = `rgba(255, 255, 255, ${(pAlpha * 0.92).toFixed(3)})`;
          ctx.beginPath();
          ctx.arc(px, py, 1.85, 0, Math.PI * 2);
          ctx.fill();
        }

        // Draw Neural Nodes themselves
        for (let i = 0; i < nodes.length; i += 1) {
          const n = nodes[i];
          const nx = n.x + normPX * n.depth * 18;
          const ny = n.y + normPY * n.depth * 14;
          const calm = centerCalmFactor(nx, ny);

          let nearCursorBoost = 0;
          if (pointerStrength > 0.04) {
            const d = Math.hypot(pointerX - nx, pointerY - ny);
            if (d < interactRadius) {
              nearCursorBoost = (1 - d / interactRadius) * pointerStrength * 0.42;
            }
          }

          const alpha = clamp(
            (n.baseAlpha + n.highlight * 0.45 + nearCursorBoost) * calm * (isDark ? 1 : 0.48),
            0.05,
            0.95,
          );

          const rgb =
            n.hue === 'cyan'
              ? isDark
                ? '56, 189, 248'
                : '14, 165, 233'
              : n.hue === 'violet'
                ? isDark
                  ? '167, 139, 250'
                  : '124, 58, 237'
                : n.hue === 'indigo'
                  ? isDark
                    ? '129, 140, 248'
                    : '79, 70, 229'
                  : isDark
                    ? '147, 197, 253'
                    : '59, 130, 246';

          if (n.highlight > 0.08 || nearCursorBoost > 0.12) {
            ctx.fillStyle = `rgba(${rgb}, ${(alpha * 0.28).toFixed(3)})`;
            ctx.beginPath();
            ctx.arc(nx, ny, n.radius * 3.1, 0, Math.PI * 2);
            ctx.fill();
          }

          ctx.fillStyle = `rgba(${rgb}, ${alpha.toFixed(3)})`;
          ctx.beginPath();
          ctx.arc(nx, ny, n.radius, 0, Math.PI * 2);
          ctx.fill();
        }

        // ======================================================
        // PART 3: FOUR MULTI-AGENT CONSTELLATION NODES (Real Backend States)
        // ======================================================
        const agentCoords = {} as Record<
          ConstellationAgentId,
          { x: number; y: number; color: [number, number, number]; status: ConstellationAgentStatus; activeLevel: number }
        >;

        for (let i = 0; i < AGENT_CONFIGS.length; i += 1) {
          const cfg = AGENT_CONFIGS[i];
          const status = runtimeState.agentStates[cfg.id];
          const targetInt =
            status === 'active'
              ? 1
              : status === 'completed'
                ? 0.58
                : status === 'partial'
                  ? 0.45
                  : status === 'failed'
                    ? 0.6
                    : status === 'skipped'
                      ? 0.12
                      : 0.26;
          agentIntensity[cfg.id] = lerp(agentIntensity[cfg.id], targetInt, Math.min(1, dt * 3.2));

          // Gentle floating orbit around peripheral anchor
          const floatX = Math.sin(elapsedSec * 0.35 + cfg.orbitPhase) * 9;
          const floatY = Math.cos(elapsedSec * 0.28 + cfg.orbitPhase * 1.3) * 8;
          const ax = cfg.anchorX * width + floatX + normPX * 10;
          const ay = cfg.anchorY * height + floatY + normPY * 8;
          const color = isDark ? cfg.darkColor : cfg.lightColor;

          agentCoords[cfg.id] = {
            x: ax,
            y: ay,
            color,
            status,
            activeLevel: agentIntensity[cfg.id],
          };
        }

        // Delicate structural constellation threads connecting Specialists -> Coordinator
        const coord = agentCoords.coordinator;
        const specialistIds: ConstellationAgentId[] = ['security', 'performance', 'quality'];
        for (let i = 0; i < specialistIds.length; i += 1) {
          const sp = agentCoords[specialistIds[i]];
          const activeThread = sp.status === 'active' || coord.status === 'active';
          const completedThread =
            (sp.status === 'completed' || sp.status === 'partial') &&
            (coord.status === 'completed' || coord.status === 'active');

          const lineAlpha = activeThread
            ? isDark
              ? 0.34
              : 0.22
            : completedThread
              ? isDark
                ? 0.2
                : 0.13
              : isDark
                ? 0.085
                : 0.06;

          const grad = ctx.createLinearGradient(sp.x, sp.y, coord.x, coord.y);
          grad.addColorStop(0, rgbStr(sp.color, lineAlpha));
          grad.addColorStop(0.5, isDark ? `rgba(148, 163, 184, ${(lineAlpha * 0.55).toFixed(3)})` : `rgba(100, 116, 139, ${(lineAlpha * 0.5).toFixed(3)})`);
          grad.addColorStop(1, rgbStr(coord.color, lineAlpha));

          ctx.strokeStyle = grad;
          ctx.lineWidth = activeThread ? 1.15 : 0.7;
          ctx.beginPath();
          ctx.moveTo(sp.x, sp.y);
          ctx.lineTo(coord.x, coord.y);
          ctx.stroke();
        }

        // Spawn inter-agent pulses ONLY when agents are genuinely active in backend
        const anyAgentActive = AGENT_CONFIGS.some(
          (cfg) => runtimeState.agentStates[cfg.id] === 'active',
        );
        if (!reducedMotion && anyAgentActive && nowMs - lastAgentPulseSpawnAt > 560 && agentPulses.length < 8) {
          lastAgentPulseSpawnAt = nowMs;
          const activeSpecialists = specialistIds.filter(
            (id) => runtimeState.agentStates[id] === 'active',
          );
          if (activeSpecialists.length > 0) {
            const picked = activeSpecialists[Math.floor(Math.random() * activeSpecialists.length)];
            const cfg = AGENT_CONFIGS.find((a) => a.id === picked)!;
            agentPulses.push({
              fromAgent: picked,
              toAgent: 'coordinator',
              progress: 0,
              speed: 0.9,
              color: (isDark ? cfg.darkColor : cfg.lightColor).join(', '),
            });
          } else if (runtimeState.agentStates.coordinator === 'active') {
            const target = specialistIds[Math.floor(Math.random() * specialistIds.length)];
            agentPulses.push({
              fromAgent: 'coordinator',
              toAgent: target,
              progress: 0,
              speed: 0.85,
              color: (isDark ? AGENT_CONFIGS[3].darkColor : AGENT_CONFIGS[3].lightColor).join(', '),
            });
          }
        }

        // Update & draw inter-agent energy pulses
        for (let i = agentPulses.length - 1; i >= 0; i -= 1) {
          const ap = agentPulses[i];
          ap.progress += ap.speed * dt;
          if (ap.progress >= 1) {
            agentPulses.splice(i, 1);
            continue;
          }
          const src = agentCoords[ap.fromAgent];
          const dst = agentCoords[ap.toAgent];
          const px = lerp(src.x, dst.x, ap.progress);
          const py = lerp(src.y, dst.y, ap.progress);

          ctx.fillStyle = `rgba(${ap.color}, ${(isDark ? 0.36 : 0.24).toFixed(3)})`;
          ctx.beginPath();
          ctx.arc(px, py, 6.5, 0, Math.PI * 2);
          ctx.fill();

          ctx.fillStyle = `rgba(255, 255, 255, ${(isDark ? 0.92 : 0.85).toFixed(3)})`;
          ctx.beginPath();
          ctx.arc(px, py, 2.2, 0, Math.PI * 2);
          ctx.fill();
        }

        // Draw each Agent Constellation Node + link to nearest neural network nodes + orbitals
        for (let i = 0; i < AGENT_CONFIGS.length; i += 1) {
          const cfg = AGENT_CONFIGS[i];
          const ac = agentCoords[cfg.id];
          const breathe =
            0.84 +
            0.16 *
              Math.sin(
                elapsedSec * (ac.status === 'active' ? 3.2 : 1.15) + cfg.orbitPhase,
              );
          const intensity = ac.activeLevel * breathe;

          // Delicate threads to 3 nearest neural nodes
          let linkedNeural = 0;
          for (let nIdx = 0; nIdx < nodes.length && linkedNeural < 3; nIdx += 1) {
            const nn = nodes[nIdx];
            const nnx = nn.x + normPX * nn.depth * 18;
            const nny = nn.y + normPY * nn.depth * 14;
            const dist = Math.hypot(nnx - ac.x, nny - ac.y);
            if (dist < 145 && dist > 18) {
              const linkA = (1 - dist / 145) * (0.12 + intensity * 0.22) * (isDark ? 1 : 0.55);
              ctx.strokeStyle = rgbStr(ac.color, linkA);
              ctx.lineWidth = 0.65;
              ctx.beginPath();
              ctx.moveTo(ac.x, ac.y);
              ctx.lineTo(nnx, nny);
              ctx.stroke();
              linkedNeural += 1;
            }
          }

          // Outer ambient halo
          const haloRadius = (ac.status === 'active' ? 36 : 26) + intensity * 8;
          const haloGrad = ctx.createRadialGradient(ac.x, ac.y, 1, ac.x, ac.y, haloRadius);
          haloGrad.addColorStop(0, rgbStr(ac.color, (isDark ? 0.36 : 0.22) * (0.45 + intensity)));
          haloGrad.addColorStop(0.5, rgbStr(ac.color, (isDark ? 0.14 : 0.08) * (0.45 + intensity)));
          haloGrad.addColorStop(1, rgbStr(ac.color, 0));
          ctx.fillStyle = haloGrad;
          ctx.beginPath();
          ctx.arc(ac.x, ac.y, haloRadius, 0, Math.PI * 2);
          ctx.fill();

          // Active ripple ring only when truly running
          if (ac.status === 'active' && !reducedMotion) {
            const ringPhase = (elapsedSec * 0.75 + cfg.orbitPhase * 0.2) % 1;
            const ringR = 11 + ringPhase * 28;
            ctx.strokeStyle = rgbStr(ac.color, (1 - ringPhase) * (isDark ? 0.42 : 0.28));
            ctx.lineWidth = 1.1;
            ctx.beginPath();
            ctx.arc(ac.x, ac.y, ringR, 0, Math.PI * 2);
            ctx.stroke();
          }

          // Subtle orbital ring & 3 fine orbital micro-particles
          const orbitRadius = 15 + (ac.status === 'active' ? 3 : 0);
          ctx.strokeStyle = rgbStr(ac.color, (isDark ? 0.18 : 0.14) * (0.6 + intensity));
          ctx.lineWidth = 0.65;
          ctx.beginPath();
          ctx.arc(ac.x, ac.y, orbitRadius, 0, Math.PI * 2);
          ctx.stroke();

          const orbitSpeed = ac.status === 'active' ? 1.55 : 0.45;
          for (let o = 0; o < 3; o += 1) {
            const ang = elapsedSec * orbitSpeed + cfg.orbitPhase + (o * Math.PI * 2) / 3;
            const ox = ac.x + Math.cos(ang) * orbitRadius;
            const oy = ac.y + Math.sin(ang) * orbitRadius * 0.84;
            ctx.fillStyle = rgbStr(ac.color, (isDark ? 0.78 : 0.62) * (0.5 + intensity * 0.5));
            ctx.beginPath();
            ctx.arc(ox, oy, ac.status === 'active' ? 1.55 : 1.15, 0, Math.PI * 2);
            ctx.fill();
          }

          // Luminous central point
          const coreSize = ac.status === 'active' ? 4.4 : ac.status === 'completed' ? 3.8 : 3.2;
          ctx.fillStyle = rgbStr(ac.color, isDark ? 0.92 : 0.85);
          ctx.beginPath();
          ctx.arc(ac.x, ac.y, coreSize, 0, Math.PI * 2);
          ctx.fill();

          ctx.fillStyle = isDark
            ? `rgba(255, 255, 255, ${(0.55 + intensity * 0.4).toFixed(3)})`
            : `rgba(255, 255, 255, 0.9)`;
          ctx.beginPath();
          ctx.arc(ac.x, ac.y, coreSize * 0.45, 0, Math.PI * 2);
          ctx.fill();

          // Whisper-subtle micro label (hidden on narrow mobile to avoid edge crowding)
          if (width >= 768) {
            const labelAlpha =
              ac.status === 'active'
                ? isDark
                  ? 0.82
                  : 0.72
                : ac.status === 'completed'
                  ? isDark
                    ? 0.58
                    : 0.55
                  : ac.status === 'skipped'
                    ? 0.25
                    : isDark
                      ? 0.42
                      : 0.45;
            ctx.font = '500 9px ui-monospace, SFMono-Regular, Menlo, monospace';
            ctx.textAlign = 'center';
            ctx.fillStyle = isDark
              ? `rgba(226, 232, 240, ${labelAlpha.toFixed(3)})`
              : `rgba(51, 65, 85, ${labelAlpha.toFixed(3)})`;
            const statusSuffix =
              ac.status === 'active'
                ? ' · ACTIVE'
                : ac.status === 'failed'
                  ? ' · ISSUE'
                  : ac.status === 'skipped'
                    ? ' · SKIPPED'
                    : '';
            ctx.fillText(`${cfg.label}${statusSuffix}`, ac.x, ac.y + orbitRadius + 14);
          }
        }

        // ======================================================
        // PART 6: EXPANDING SHOCKWAVES (Send Message / Upload / Typing)
        // ======================================================
        for (let i = shockwaves.length - 1; i >= 0; i -= 1) {
          const sw = shockwaves[i];
          sw.radius += (sw.maxRadius * 0.95 + 80) * dt;
          const progress = sw.radius / sw.maxRadius;
          if (progress >= 1) {
            shockwaves.splice(i, 1);
            continue;
          }
          const alpha = sw.alpha * Math.pow(1 - progress, 1.6) * (isDark ? 1 : 0.7);
          ctx.strokeStyle = `rgba(${sw.color}, ${alpha.toFixed(3)})`;
          ctx.lineWidth = sw.lineWidth;
          ctx.beginPath();
          ctx.arc(sw.x, sw.y, sw.radius, 0, Math.PI * 2);
          ctx.stroke();
        }

        ctx.restore();
      };

      // Animation loop lifecycle
      let rafId = 0;
      let lastTime = performance.now();
      let elapsedSec = 0;
      let hidden = document.visibilityState === 'hidden';

      const tick = (now: number) => {
        if (hidden || reducedMotion) {
          rafId = 0;
          return;
        }
        const rawDt = (now - lastTime) / 1000;
        lastTime = now;
        const dt = Math.min(0.05, Math.max(0.001, rawDt));
        elapsedSec += dt;
        renderFrame(dt, elapsedSec);
        rafId = window.requestAnimationFrame(tick);
      };

      const onVisibilityChange = () => {
        hidden = document.visibilityState === 'hidden';
        if (hidden) {
          if (rafId) {
            window.cancelAnimationFrame(rafId);
            rafId = 0;
          }
        } else {
          lastTime = performance.now();
          if (reducedMotion) {
            renderFrame(0, elapsedSec);
          } else if (!rafId) {
            rafId = window.requestAnimationFrame(tick);
          }
        }
      };

      const onMotionChange = (e: MediaQueryListEvent) => {
        reducedMotion = e.matches;
        if (reducedMotion) {
          if (rafId) {
            window.cancelAnimationFrame(rafId);
            rafId = 0;
          }
          renderFrame(0, elapsedSec);
        } else if (!hidden && !rafId) {
          lastTime = performance.now();
          rafId = window.requestAnimationFrame(tick);
        }
      };

      document.addEventListener('visibilitychange', onVisibilityChange);
      motionQuery.addEventListener('change', onMotionChange);
      redrawStaticRef.current = () => {
        if (reducedMotion) {
          renderFrame(0, elapsedSec);
        }
      };

      if (reducedMotion) {
        renderFrame(0, 0);
      } else if (!hidden) {
        rafId = window.requestAnimationFrame(tick);
      }

      return () => {
        redrawStaticRef.current = null;
        if (rafId) window.cancelAnimationFrame(rafId);
        resizeObserver.disconnect();
        window.removeEventListener('pointermove', onPointerMove);
        window.removeEventListener('pointerdown', onPointerDown);
        document.removeEventListener('mouseleave', onPointerLeave);
        document.removeEventListener('visibilitychange', onVisibilityChange);
        motionQuery.removeEventListener('change', onMotionChange);
        unsubState();
        unsubEvents();
      };
    }, []);

    return (
      <div
        ref={containerRef}
        aria-hidden="true"
        data-testid="living-constellation-backdrop"
        className="pointer-events-none absolute inset-0 overflow-hidden select-none z-0"
      >
        {/* Part 1: Deep Space Base Depth & Subtle Atmospheric Gradient */}
        <div
          className="absolute inset-0 opacity-0 dark:opacity-100 transition-opacity duration-500"
          style={{
            background:
              'radial-gradient(ellipse 105% 85% at 50% 30%, #0b122b 0%, #060919 44%, #03050d 78%, #020308 100%)',
          }}
        />
        <div
          className="absolute inset-0 opacity-100 dark:opacity-0 transition-opacity duration-500"
          style={{
            background:
              'radial-gradient(ellipse 100% 80% at 50% 28%, #eef2ff 0%, #f5f7ff 48%, #f8fafc 100%)',
          }}
        />

        {/* Part 1 Layer 3: Nebula Atmosphere — Soft Morphing Blue & Violet Clouds with Depth Parallax */}
        <div
          className="absolute inset-0"
          style={{
            transform: 'translate3d(calc(var(--constellation-px, 0px) * 0.45), calc(var(--constellation-py, 0px) * 0.45), 0)',
          }}
        >
          <div
            className="prism-constellation-nebula-a absolute -top-[26%] -left-[14%] w-[84vw] max-w-[1040px] h-[72vh] rounded-full opacity-25 dark:opacity-85 blur-[88px] sm:blur-[132px]"
            style={{
              background:
                'radial-gradient(circle at 40% 44%, rgba(37, 99, 235, 0.34) 0%, rgba(79, 70, 229, 0.22) 45%, transparent 74%)',
            }}
          />
          <div
            className="prism-constellation-nebula-b absolute -top-[18%] -right-[16%] w-[78vw] max-w-[960px] h-[70vh] rounded-full opacity-22 dark:opacity-80 blur-[92px] sm:blur-[136px]"
            style={{
              background:
                'radial-gradient(circle at 58% 44%, rgba(109, 40, 217, 0.3) 0%, rgba(147, 51, 234, 0.18) 46%, transparent 76%)',
            }}
          />
          <div
            className="prism-constellation-nebula-c absolute -bottom-[28%] left-[12%] w-[80vw] max-w-[940px] h-[60vh] rounded-full opacity-18 dark:opacity-75 blur-[90px] sm:blur-[130px]"
            style={{
              background:
                'radial-gradient(circle at 50% 54%, rgba(14, 165, 233, 0.24) 0%, rgba(79, 70, 229, 0.18) 48%, transparent 78%)',
            }}
          />
        </div>

        {/* Part 1 Layer 4: Subtle Moving Atmospheric Illumination */}
        <div
          className="absolute inset-0"
          style={{
            transform: 'translate3d(calc(var(--constellation-px, 0px) * 0.72), calc(var(--constellation-py, 0px) * 0.72), 0)',
          }}
        >
          <div
            className="prism-constellation-light-wash absolute top-[8%] -left-[10%] w-[120%] h-[48vh] rounded-full opacity-15 dark:opacity-55 blur-[96px]"
            style={{
              background:
                'linear-gradient(108deg, transparent 10%, rgba(56, 189, 248, 0.14) 32%, rgba(129, 140, 248, 0.18) 52%, rgba(168, 85, 247, 0.14) 72%, transparent 90%)',
            }}
          />
        </div>

        {/* Unified Canvas 2D Engine (Stars, Dust, Neural Network, 4 Agents, Particle Waves, Mouse & Chat Reactivity) */}
        <canvas ref={canvasRef} className="absolute inset-0 block w-full h-full" />
      </div>
    );
  },
);

LivingConstellationBackdrop.displayName = 'LivingConstellationBackdrop';
