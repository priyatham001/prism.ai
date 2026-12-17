import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowRight, RotateCcw } from 'lucide-react';
import {
  BeamScreenTrack,
  IntroQualityTier,
  NormalizedLetterPath,
  SPECTRAL_LETTERS,
  SceneHUDFrame,
  SpectralLetterSpec,
  TIMELINE,
  clamp01,
  detectIntroQualityProfile,
  easeInOutCubic,
  easeOutCubic,
  smootherstep,
  smoothstep,
} from '../prism/constants';
import type { PrismSceneEngine } from '../prism/PrismSceneEngine';

export interface PrismIntroPageProps {
  onGetStarted?: () => void;
  destinationHref?: string;
}

interface CachedSlotBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface ProjectedStroke {
  points: { x: number; y: number }[];
  cumDist: number[];
  totalLen: number;
}

interface ProjectedGlyphPath {
  strokes: ProjectedStroke[];
  totalLen: number;
}

function buildProjectedGlyphPath(
  normalized: NormalizedLetterPath,
  box: CachedSlotBox,
): ProjectedGlyphPath {
  const left = box.x - box.w * 0.46;
  const top = box.y - box.h * 0.46;
  const width = box.w * 0.92;
  const height = box.h * 0.92;

  const strokes: ProjectedStroke[] = [];
  let totalLen = 0;

  for (const poly of normalized) {
    const pts = poly.map((p) => ({
      x: left + p.x * width,
      y: top + p.y * height,
    }));
    const cumDist: number[] = [0];
    let strokeLen = 0;
    for (let i = 1; i < pts.length; i++) {
      strokeLen += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
      cumDist.push(strokeLen);
    }
    strokes.push({ points: pts, cumDist, totalLen: strokeLen });
    totalLen += strokeLen;
  }

  return { strokes, totalLen };
}

function sampleGlyphPathAtFraction(
  path: ProjectedGlyphPath,
  fraction: number,
): { x: number; y: number; tx: number; ty: number } {
  const target = clamp01(fraction) * path.totalLen;
  let acc = 0;

  for (const stroke of path.strokes) {
    if (acc + stroke.totalLen >= target || stroke === path.strokes[path.strokes.length - 1]) {
      const localTarget = Math.max(0, Math.min(stroke.totalLen, target - acc));
      for (let i = 1; i < stroke.points.length; i++) {
        const d0 = stroke.cumDist[i - 1];
        const d1 = stroke.cumDist[i];
        if (d1 >= localTarget || i === stroke.points.length - 1) {
          const segLen = Math.max(0.0001, d1 - d0);
          const u = clamp01((localTarget - d0) / segLen);
          const p0 = stroke.points[i - 1];
          const p1 = stroke.points[i];
          return {
            x: p0.x + (p1.x - p0.x) * u,
            y: p0.y + (p1.y - p0.y) * u,
            tx: (p1.x - p0.x) / segLen,
            ty: (p1.y - p0.y) / segLen,
          };
        }
      }
    }
    acc += stroke.totalLen;
  }

  const fallback = path.strokes[0]?.points[0] ?? { x: 0, y: 0 };
  return { x: fallback.x, y: fallback.y, tx: 1, ty: 0 };
}

function tracePartialGlyphPath(
  ctx: CanvasRenderingContext2D,
  path: ProjectedGlyphPath,
  progress: number,
): void {
  const target = clamp01(progress) * path.totalLen;
  let acc = 0;
  ctx.beginPath();

  for (const stroke of path.strokes) {
    if (acc >= target) break;
    const pts = stroke.points;
    if (pts.length === 0) continue;

    ctx.moveTo(pts[0].x, pts[0].y);
    const localLimit = target - acc;

    if (localLimit >= stroke.totalLen) {
      for (let i = 1; i < pts.length; i++) {
        ctx.lineTo(pts[i].x, pts[i].y);
      }
    } else {
      for (let i = 1; i < pts.length; i++) {
        const d0 = stroke.cumDist[i - 1];
        const d1 = stroke.cumDist[i];
        if (d1 <= localLimit) {
          ctx.lineTo(pts[i].x, pts[i].y);
        } else {
          const segLen = Math.max(0.0001, d1 - d0);
          const u = clamp01((localLimit - d0) / segLen);
          ctx.lineTo(
            pts[i - 1].x + (pts[i].x - pts[i - 1].x) * u,
            pts[i - 1].y + (pts[i].y - pts[i - 1].y) * u,
          );
          break;
        }
      }
    }
    acc += stroke.totalLen;
  }
}

function evalBeamPoint(track: BeamScreenTrack, u: number): { x: number; y: number } {
  if (u <= 0.5) {
    const k = u / 0.5;
    return {
      x: track.startX + (track.midX - track.startX) * k,
      y: track.startY + (track.midY - track.startY) * k,
    };
  }
  const k = (u - 0.5) / 0.5;
  return {
    x: track.midX + (track.farX - track.midX) * k,
    y: track.midY + (track.farY - track.midY) * k,
  };
}

function getLockupRestY(vh: number, isMobile: boolean): number {
  return vh * (isMobile ? 0.21 : 0.25);
}

export const PrismIntroPage: React.FC<PrismIntroPageProps> = ({
  onGetStarted,
  destinationHref,
}) => {
  const canvasMountRef = useRef<HTMLDivElement | null>(null);
  const fxCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const engineRef = useRef<PrismSceneEngine | null>(null);

  // Unified single-element Brand Lockup & Wordmark refs
  const brandLockupRef = useRef<HTMLDivElement | null>(null);
  const brandWordmarkRef = useRef<HTMLHeadingElement | null>(null);
  const wordmarkInnerRef = useRef<HTMLSpanElement | null>(null);
  const targetSlotRefs = useRef<(HTMLSpanElement | null)[]>([]);
  const taglineRef = useRef<HTMLParagraphElement | null>(null);
  const subtitleRef = useRef<HTMLParagraphElement | null>(null);
  const ctaWrapRef = useRef<HTMLDivElement | null>(null);
  const scrimRef = useRef<HTMLDivElement | null>(null);

  // Cached layout measurements (zero synchronous DOM reflow inside animation frames)
  const cachedSlotBoxesRef = useRef<(CachedSlotBox | null)[]>([]);
  const cachedGlyphPathsRef = useRef<(ProjectedGlyphPath | null)[]>([]);
  const lastMeasureSizeRef = useRef<string>('');
  const sweepActiveRef = useRef<boolean>(false);

  const [initialProfile] = useState(() => detectIntroQualityProfile());
  const [qualityTier, setQualityTier] = useState<IntroQualityTier>(initialProfile.tier);

  const reducedMotion = qualityTier === 'reduced';
  const useWebGL = qualityTier === 'high' || qualityTier === 'optimized';
  const isLightweight = qualityTier === 'lightweight';

  const [isComplete, setIsComplete] = useState<boolean>(qualityTier === 'reduced');
  const [isEntering, setIsEntering] = useState<boolean>(false);
  const [liteStage, setLiteStage] = useState<'storm' | 'prism' | 'complete'>(
    qualityTier === 'reduced' ? 'complete' : 'storm',
  );

  // Measure target letter slots and pre-project normalized vector strokes cleanly outside RAF
  const refreshCachedLayoutCoords = useCallback(() => {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const isMobile = vw < 768;
    lastMeasureSizeRef.current = `${vw}x${vh}`;

    const fxCanvas = fxCanvasRef.current;
    if (fxCanvas) {
      const dpr = Math.min(window.devicePixelRatio || 1, isMobile ? 1.5 : 2);
      fxCanvas.width = Math.max(1, Math.round(vw * dpr));
      fxCanvas.height = Math.max(1, Math.round(vh * dpr));
      fxCanvas.style.width = `${vw}px`;
      fxCanvas.style.height = `${vh}px`;
      const ctx = fxCanvas.getContext('2d');
      if (ctx) {
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      }
    }

    const lockup = brandLockupRef.current;
    const inner = wordmarkInnerRef.current;
    if (lockup && inner) {
      const restY = getLockupRestY(vh, isMobile);
      const innerW = inner.offsetWidth;
      const innerH = inner.offsetHeight;
      const lockupH = lockup.offsetHeight;

      let innerTopInLockup = 0;
      let curEl: HTMLElement | null = inner;
      while (curEl && curEl !== lockup) {
        innerTopInLockup += curEl.offsetTop;
        curEl = curEl.offsetParent as HTMLElement | null;
      }

      const wordmarkCenterRelY = innerTopInLockup + innerH * 0.5 - lockupH * 0.5;
      const restCenterX = vw * 0.5;
      const restCenterY = vh * 0.5 + restY + wordmarkCenterRelY;

      for (let i = 0; i < SPECTRAL_LETTERS.length; i++) {
        const slot = targetSlotRefs.current[i];
        if (slot) {
          const offsetX = slot.offsetLeft + slot.offsetWidth * 0.5 - innerW * 0.5;
          const offsetY = slot.offsetTop + slot.offsetHeight * 0.5 - innerH * 0.5;
          const box: CachedSlotBox = {
            x: restCenterX + offsetX,
            y: restCenterY + offsetY,
            w: Math.max(8, slot.offsetWidth),
            h: Math.max(16, slot.offsetHeight),
          };
          cachedSlotBoxesRef.current[i] = box;
          cachedGlyphPathsRef.current[i] = buildProjectedGlyphPath(SPECTRAL_LETTERS[i].strokes, box);
        }
      }
    }
  }, []);

  useEffect(() => {
    refreshCachedLayoutCoords();
    let active = true;
    const ro =
      typeof ResizeObserver !== 'undefined' && wordmarkInnerRef.current
        ? new ResizeObserver(() => {
            if (active) refreshCachedLayoutCoords();
          })
        : null;
    if (ro && wordmarkInnerRef.current) {
      ro.observe(wordmarkInnerRef.current);
    }
    if (document.fonts?.ready) {
      void document.fonts.ready.then(() => {
        if (active) refreshCachedLayoutCoords();
      });
    }
    window.addEventListener('resize', refreshCachedLayoutCoords, { passive: true });
    return () => {
      active = false;
      ro?.disconnect();
      window.removeEventListener('resize', refreshCachedLayoutCoords);
    };
  }, [refreshCachedLayoutCoords]);

  const drawOpticalFxCanvas = useCallback((frame: SceneHUDFrame) => {
    const canvas = fxCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const vw = window.innerWidth;
    const vh = window.innerHeight;
    ctx.clearRect(0, 0, vw, vh);

    const t = frame.time;
    const liveT = frame.ambientTime;
    if (t < TIMELINE.PARTICLES_EMERGE_START - 0.1) return;

    ctx.save();
    ctx.globalCompositeOperation = 'lighter';

    const particleCount = frame.isMobile ? 7 : 10;

    // -------------------------------------------------------------------------
    // STAGE 2 -> STAGE 3: Luminous Light Particles Emerge Along Beams & Converge
    // -------------------------------------------------------------------------
    if (t >= TIMELINE.PARTICLES_EMERGE_START && t <= TIMELINE.LETTERS_FORM_END + 0.3) {
      for (let i = 0; i < SPECTRAL_LETTERS.length; i++) {
        const spec = SPECTRAL_LETTERS[i];
        const track = frame.beamTracks[i];
        const path = cachedGlyphPathsRef.current[i];
        if (!track || !path) continue;

        const [r, g, b] = spec.rgb255;

        for (let k = 0; k < particleCount; k++) {
          const frac = (k + 0.5) / particleCount;
          const emitDelay = k * 0.045;
          const emergeSpan = Math.max(0.35, spec.particleEnd - spec.particleStart);
          const emergeP = clamp01((t - (spec.particleStart + emitDelay)) / emergeSpan);
          if (emergeP <= 0.005) continue;

          const convergeSpan = Math.max(0.4, spec.formEnd - spec.formStart);
          const convergeP = clamp01((t - (spec.formStart + emitDelay * 0.65)) / convergeSpan);

          // Particle seamlessly dissolves as it seals into the forming glyph outline
          const lifeFade =
            smoothstep(0.0, 0.14, emergeP) * (1.0 - smoothstep(0.76, 1.0, convergeP));
          if (lifeFade <= 0.01) continue;

          // 1. Travel naturally along the matching rainbow beam from the prism exit face
          const beamTravelU = easeOutCubic(emergeP) * (0.42 + frac * 0.42);
          const beamPt = evalBeamPoint(track, beamTravelU);

          // Gentle organic fluid undulation tightly bound to the beam path
          const bx = track.farX - track.startX;
          const by = track.farY - track.startY;
          const blen = Math.hypot(bx, by) || 1;
          const nx = -by / blen;
          const ny = bx / blen;
          const waveOffset =
            Math.sin(emergeP * Math.PI * 2 + k * 1.4 + i) *
            (frame.isMobile ? 2.0 : 3.0) *
            (1.0 - convergeP);

          const srcX = beamPt.x + nx * waveOffset;
          const srcY = beamPt.y + ny * waveOffset;

          // 2. Converge smoothly onto exact target points on the letter's geometric contour
          const dst = sampleGlyphPathAtFraction(path, frac);
          const cEase = easeInOutCubic(convergeP);
          const arcLift = Math.sin(cEase * Math.PI) * (frame.isMobile ? 10 : 18) * (frac - 0.5);
          const curX = srcX + (dst.x - srcX) * cEase;
          const curY = srcY + (dst.y - srcY) * cEase - arcLift;

          // Trailing glowing tail along velocity vector
          const prevEm = Math.max(0, emergeP - 0.07);
          const prevConv = Math.max(0, convergeP - 0.07);
          const prevBeam = evalBeamPoint(track, easeOutCubic(prevEm) * (0.42 + frac * 0.42));
          const prevCEase = easeInOutCubic(prevConv);
          const prevX = prevBeam.x + (dst.x - prevBeam.x) * prevCEase;
          const prevY =
            prevBeam.y +
            (dst.y - prevBeam.y) * prevCEase -
            Math.sin(prevCEase * Math.PI) * (frame.isMobile ? 10 : 18) * (frac - 0.5);

          const tailGrad = ctx.createLinearGradient(prevX, prevY, curX, curY);
          tailGrad.addColorStop(0, `rgba(${r}, ${g}, ${b}, 0)`);
          tailGrad.addColorStop(1, `rgba(${r}, ${g}, ${b}, ${(lifeFade * 0.65).toFixed(3)})`);
          ctx.strokeStyle = tailGrad;
          ctx.lineWidth = frame.isMobile ? 1.8 : 2.3;
          ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.moveTo(prevX, prevY);
          ctx.lineTo(curX, curY);
          ctx.stroke();

          // Luminous photon core
          const rad = (frame.isMobile ? 4.2 : 5.4) * (0.7 + 0.3 * Math.sin(liveT * 5 + k));
          const glow = ctx.createRadialGradient(curX, curY, 0, curX, curY, rad);
          glow.addColorStop(0, `rgba(255, 255, 255, ${(lifeFade * 0.85).toFixed(3)})`);
          glow.addColorStop(0.38, `rgba(${r}, ${g}, ${b}, ${(lifeFade * 0.68).toFixed(3)})`);
          glow.addColorStop(1, `rgba(${r}, ${g}, ${b}, 0)`);
          ctx.fillStyle = glow;
          ctx.beginPath();
          ctx.arc(curX, curY, rad, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }

    // -------------------------------------------------------------------------
    // STAGE 3: Soft Light Convergence Bloom Around Forming Typography Outlines
    // -------------------------------------------------------------------------
    for (let i = 0; i < SPECTRAL_LETTERS.length; i++) {
      const spec = SPECTRAL_LETTERS[i];
      const box = cachedSlotBoxesRef.current[i];
      if (!box) continue;

      const [r, g, b] = spec.rgb255;
      const outlineIn = smoothstep(spec.formStart + 0.18, spec.formStart + 0.62, t);
      const outlineOut = smoothstep(spec.formEnd - 0.05, spec.writeEnd, t);
      const haloAlpha = clamp01(outlineIn * (1.0 - outlineOut * 0.72));

      if (haloAlpha > 0.015) {
        const bloomR = Math.max(box.w, box.h) * 0.72;
        const gBloom = ctx.createRadialGradient(box.x, box.y, 0, box.x, box.y, bloomR);
        gBloom.addColorStop(0, `rgba(${r}, ${g}, ${b}, ${(haloAlpha * 0.22).toFixed(3)})`);
        gBloom.addColorStop(0.55, `rgba(${r}, ${g}, ${b}, ${(haloAlpha * 0.08).toFixed(3)})`);
        gBloom.addColorStop(1, `rgba(${r}, ${g}, ${b}, 0)`);
        ctx.fillStyle = gBloom;
        ctx.beginPath();
        ctx.arc(box.x, box.y, bloomR, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // -------------------------------------------------------------------------
    // STAGE 4: Rainbow Beams Act as Precision Light Pens Writing PRISM AI
    // -------------------------------------------------------------------------
    for (let i = 0; i < SPECTRAL_LETTERS.length; i++) {
      const spec = SPECTRAL_LETTERS[i];
      const track = frame.beamTracks[i];
      const path = cachedGlyphPathsRef.current[i];
      if (!track || !path) continue;

      const writeRaw = clamp01((t - spec.writeStart) / (spec.writeEnd - spec.writeStart));
      if (writeRaw <= 0.004) continue;

      const trailFade = 1.0 - smoothstep(spec.writeEnd + 0.12, TIMELINE.LOGO_STABILIZE_END, t);
      if (trailFade <= 0.01) continue;

      const [r, g, b] = spec.rgb255;
      const writeP = easeInOutCubic(writeRaw);
      const pen = sampleGlyphPathAtFraction(path, writeP);

      // 1. Delicate rainbow light-pen filament linking the prism beam to the moving engraving tip
      const filamentAlpha =
        smoothstep(0.0, 0.14, writeRaw) * (1.0 - smoothstep(0.88, 1.0, writeRaw));
      if (filamentAlpha > 0.01) {
        const beamAnchor = evalBeamPoint(track, 0.48);
        const ctrlX = (beamAnchor.x + pen.x) * 0.5 + (track.farX - track.midX) * 0.06;
        const ctrlY = (beamAnchor.y + pen.y) * 0.5 - (frame.isMobile ? 12 : 18);

        const penGrad = ctx.createLinearGradient(beamAnchor.x, beamAnchor.y, pen.x, pen.y);
        penGrad.addColorStop(0, `rgba(${r}, ${g}, ${b}, 0.06)`);
        penGrad.addColorStop(0.65, `rgba(${r}, ${g}, ${b}, ${(filamentAlpha * 0.56).toFixed(3)})`);
        penGrad.addColorStop(1, `rgba(255, 255, 255, ${(filamentAlpha * 0.85).toFixed(3)})`);

        ctx.strokeStyle = penGrad;
        ctx.lineWidth = frame.isMobile ? 1.5 : 2.0;
        ctx.beginPath();
        ctx.moveTo(beamAnchor.x, beamAnchor.y);
        ctx.quadraticCurveTo(ctrlX, ctrlY, pen.x, pen.y);
        ctx.stroke();
      }

      // 2. Precision engraved rainbow-to-white trail along the traced glyph strokes
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      tracePartialGlyphPath(ctx, path, writeP);

      ctx.strokeStyle = `rgba(${r}, ${g}, ${b}, ${(trailFade * 0.62).toFixed(3)})`;
      ctx.lineWidth = frame.isMobile ? 4.4 : 5.8;
      ctx.stroke();

      ctx.strokeStyle = `rgba(255, 255, 255, ${(trailFade * 0.78).toFixed(3)})`;
      ctx.lineWidth = frame.isMobile ? 1.5 : 1.9;
      ctx.stroke();

      // 3. Active optical engraving pinpoint & luminous trail spark at pen tip
      if (writeRaw < 0.995) {
        const tipAlpha = Math.sin(writeRaw * Math.PI);
        const tipR = frame.isMobile ? 16 : 22;
        const tipGrad = ctx.createRadialGradient(pen.x, pen.y, 0, pen.x, pen.y, tipR);
        tipGrad.addColorStop(0, `rgba(255, 255, 255, ${(tipAlpha * 0.96).toFixed(3)})`);
        tipGrad.addColorStop(0.32, `rgba(${r}, ${g}, ${b}, ${(tipAlpha * 0.78).toFixed(3)})`);
        tipGrad.addColorStop(1, `rgba(${r}, ${g}, ${b}, 0)`);
        ctx.fillStyle = tipGrad;
        ctx.beginPath();
        ctx.arc(pen.x, pen.y, tipR, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Refined prism core pulse during Stage 3-4 light writing (subtle, never blown out)
    if (frame.prismPulse > 0.015) {
      const fx = frame.prismScreenX + (frame.isMobile ? 4 : 7);
      const fy = frame.prismScreenY;
      const haloR = frame.isMobile ? 54 : 78;
      const g = ctx.createRadialGradient(fx, fy, 0, fx, fy, haloR);
      g.addColorStop(0, `rgba(255, 255, 255, ${(frame.prismPulse * 0.34).toFixed(3)})`);
      g.addColorStop(0.4, `rgba(220, 236, 255, ${(frame.prismPulse * 0.12).toFixed(3)})`);
      g.addColorStop(1, 'rgba(255, 255, 255, 0)');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(fx, fy, haloR, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.restore();
  }, []);

  const syncOverlayToFrame = useCallback(
    (frame: SceneHUDFrame) => {
      const t = frame.time;
      const instant = qualityTier === 'reduced' || qualityTier === 'lightweight';
      const isOptimized = qualityTier === 'optimized';
      const vw = window.innerWidth;
      const vh = window.innerHeight;

      if (lastMeasureSizeRef.current !== `${vw}x${vh}`) {
        refreshCachedLayoutCoords();
      }

      const nowComplete = t >= TIMELINE.COMPLETE;
      setIsComplete((prev) => (prev !== nowComplete ? nowComplete : prev));

      if (scrimRef.current) {
        const scrimOpacity = instant
          ? 1
          : smoothstep(TIMELINE.LETTERS_FORM_START, TIMELINE.LETTERS_FORM_END, t);
        scrimRef.current.style.opacity = String(scrimOpacity);
      }

      // Lockup stays firmly anchored in its final balanced baseline slot (zero falling / jumping)
      const restY = getLockupRestY(vh, frame.isMobile);
      if (brandLockupRef.current) {
        brandLockupRef.current.style.transform = `translate3d(-50%, calc(-50% + ${restY.toFixed(1)}px), 0)`;
      }

      // Subtle glass-like light sweep across stabilized PRISM AI wordmark
      if (brandWordmarkRef.current) {
        const shouldSweep = !reducedMotion && (instant || t >= TIMELINE.LOGO_STABILIZE_END - 0.1);
        if (sweepActiveRef.current !== shouldSweep) {
          sweepActiveRef.current = shouldSweep;
          brandWordmarkRef.current.classList.toggle('prism-wordmark-sweep', shouldSweep);
        }
      }

      // -----------------------------------------------------------------------
      // SINGLE-ELEMENT TYPOGRAPHY CHOREOGRAPHY (Stages 3 -> 4 -> 5)
      // Strict locked horizontal baseline, consistent proportions, zero drift
      // -----------------------------------------------------------------------
      for (let i = 0; i < SPECTRAL_LETTERS.length; i++) {
        const slot = targetSlotRefs.current[i];
        if (!slot) continue;

        const spec: SpectralLetterSpec = SPECTRAL_LETTERS[i];
        const [r0, g0, b0] = spec.rgb255;

        if (instant) {
          slot.style.opacity = '1';
          slot.style.transform = 'translate3d(0px, 0px, 0) scale(1)';
          slot.style.color = 'rgb(248, 250, 252)';
          slot.style.webkitTextStroke = '0px transparent';
          slot.style.textShadow = `0 0 18px rgba(${r0}, ${g0}, ${b0}, 0.24), 0 0 10px rgba(255, 255, 255, 0.22), 0 2px 18px rgba(0, 0, 0, 0.85)`;
          continue;
        }

        if (t < spec.formStart + 0.18) {
          if (slot.style.opacity !== '0') slot.style.opacity = '0';
          continue;
        }

        // Concept B step 1: Outlines appear first around exact final logo slot
        const outlinePhase = smoothstep(spec.formStart + 0.2, spec.formStart + 0.65, t);
        // Concept B step 2: Outlines fill smoothly with spectral light into crisp typography
        const fillPhase = smootherstep(spec.formStart + 0.56, spec.formEnd + 0.12, t);
        // Concept C: Light-pen intensity sweep boost as the rainbow beam writes this letter
        const writeP = clamp01((t - spec.writeStart) / (spec.writeEnd - spec.writeStart));
        const writeBoost = Math.sin(writeP * Math.PI);
        // Stage 5: Spectral glow settles gradually into crisp glass-white + controlled spectral illumination
        const settleT = smootherstep(TIMELINE.LOGO_STABILIZE_START, TIMELINE.LOGO_STABILIZE_END, t);

        slot.style.opacity = outlinePhase.toFixed(3);
        // Subtle breath in scale purely from light focal bloom (0.985 -> 1.000, zero bounce/rotation)
        const gentleScale = 0.985 + 0.015 * fillPhase;
        slot.style.transform = `translate3d(0px, 0px, 0) scale(${gentleScale.toFixed(4)})`;

        // Color interpolates cleanly from VIBGYOR spectral hue -> crisp luminous glass-white [248, 250, 252]
        const curR = Math.round(r0 + (248 - r0) * settleT);
        const curG = Math.round(g0 + (250 - g0) * settleT);
        const curB = Math.round(b0 + (252 - b0) * settleT);
        slot.style.color = `rgba(${curR}, ${curG}, ${curB}, ${fillPhase.toFixed(3)})`;

        // Luminous outline fades gracefully as interior typography fills in
        const strokeAlpha = outlinePhase * (1.0 - fillPhase * 0.92);
        slot.style.webkitTextStroke =
          strokeAlpha > 0.03
            ? `1.25px rgba(${r0}, ${g0}, ${b0}, ${strokeAlpha.toFixed(3)})`
            : '0px transparent';

        if (!isOptimized) {
          const spectralRimAlpha = 0.44 * (1 - settleT) + 0.24 * settleT + writeBoost * 0.22;
          const whiteGlowAlpha = 0.12 + writeBoost * 0.34 + settleT * 0.12;
          slot.style.textShadow = `0 0 ${(14 + writeBoost * 10).toFixed(0)}px rgba(${r0}, ${g0}, ${b0}, ${spectralRimAlpha.toFixed(2)}), 0 0 12px rgba(255, 255, 255, ${whiteGlowAlpha.toFixed(2)}), 0 2px 18px rgba(0, 0, 0, 0.85)`;
        }
      }

      // Stage 5: ONE LIGHT. INFINITE POSSIBILITIES.
      if (taglineRef.current) {
        const p = instant ? 1 : easeOutCubic(clamp01((t - TIMELINE.TAGLINE_START) / 0.65));
        taglineRef.current.style.opacity = String(p);
        taglineRef.current.style.transform = `translate3d(0, ${((1 - p) * 8).toFixed(1)}px, 0)`;
      }

      // Editorial workspace subtitle
      if (subtitleRef.current) {
        const subP = instant ? 1 : easeOutCubic(clamp01((t - TIMELINE.SUBTITLE_START) / 0.65));
        subtitleRef.current.style.opacity = String(subP);
        subtitleRef.current.style.transform = `translate3d(0, ${((1 - subP) * 8).toFixed(1)}px, 0)`;
      }

      // Glass Get Started button
      if (ctaWrapRef.current) {
        const ctaP = instant ? 1 : easeOutCubic(clamp01((t - TIMELINE.CTA_REVEAL_START) / 0.65));
        ctaWrapRef.current.style.opacity = String(ctaP);
        ctaWrapRef.current.style.transform = `translate3d(0, ${((1 - ctaP) * 12).toFixed(1)}px, 0)`;
        ctaWrapRef.current.style.pointerEvents = ctaP > 0.45 ? 'auto' : 'none';
      }

      if (!instant) {
        drawOpticalFxCanvas(frame);
      }
    },
    [drawOpticalFxCanvas, qualityTier, reducedMotion, refreshCachedLayoutCoords],
  );

  // Lazily load Three.js WebGL engine ONLY for high / optimized tiers
  useEffect(() => {
    if (!useWebGL) return;
    const mountEl = canvasMountRef.current;
    if (!mountEl) return;

    let cancelled = false;
    let engine: PrismSceneEngine | null = null;

    void import('../prism/PrismSceneEngine')
      .then(({ PrismSceneEngine: EngineCtor }) => {
        if (cancelled || !canvasMountRef.current) return;
        engine = new EngineCtor({
          container: canvasMountRef.current,
          reducedMotion: false,
          quality: qualityTier === 'optimized' ? 'optimized' : 'high',
          onFrame: syncOverlayToFrame,
          onContextLost: () => {
            setQualityTier('lightweight');
          },
          onPerformanceDegrade: () => {
            setQualityTier('lightweight');
          },
        });
        engineRef.current = engine;
      })
      .catch(() => {
        if (!cancelled) {
          setQualityTier('lightweight');
        }
      });

    return () => {
      cancelled = true;
      engine?.dispose();
      engineRef.current = null;
    };
  }, [qualityTier, syncOverlayToFrame, useWebGL]);

  // Lightweight timeline progression (no WebGL / no Three.js / auto-stops cleanly)
  useEffect(() => {
    if (!isLightweight) return;
    setLiteStage('storm');
    setIsComplete(false);

    const t1 = window.setTimeout(() => setLiteStage('prism'), 650);
    const t2 = window.setTimeout(() => {
      setLiteStage('complete');
      setIsComplete(true);
    }, 2200);

    return () => {
      window.clearTimeout(t1);
      window.clearTimeout(t2);
    };
  }, [isLightweight]);

  const handleSkip = useCallback(() => {
    if (engineRef.current) {
      engineRef.current.skipToEnd();
    }
    if (isLightweight) {
      setLiteStage('complete');
    }
    setIsComplete(true);
  }, [isLightweight]);

  const handleReplay = useCallback(() => {
    setIsEntering(false);
    setIsComplete(false);
    if (engineRef.current) {
      engineRef.current.replay();
    } else if (isLightweight) {
      setLiteStage('storm');
      window.setTimeout(() => setLiteStage('prism'), 650);
      window.setTimeout(() => {
        setLiteStage('complete');
        setIsComplete(true);
      }, 2200);
    }
  }, [isLightweight]);

  const handleGetStartedClick = useCallback(() => {
    if (isEntering) return;
    setIsEntering(true);
    window.dispatchEvent(new CustomEvent('prism:get-started'));
    window.setTimeout(() => {
      if (onGetStarted) {
        onGetStarted();
      } else if (destinationHref) {
        window.location.assign(destinationHref);
      }
    }, 260);
  }, [destinationHref, isEntering, onGetStarted]);

  const showStaticFinal = reducedMotion || (isLightweight && liteStage === 'complete');

  return (
    <main
      className="relative w-full h-[100dvh] min-h-[600px] overflow-hidden bg-[#060708] select-none"
      aria-label="PRISM AI Introduction"
      data-quality-tier={qualityTier}
    >
      {/* Adaptive Visual Stage: WebGL Engine OR Lightweight 2D Compositor Fallback */}
      {useWebGL ? (
        <div
          ref={canvasMountRef}
          className="absolute inset-0 w-full h-full"
          aria-hidden="true"
        />
      ) : isLightweight ? (
        <LightweightPrismIntro stage={liteStage} />
      ) : (
        <StaticPrismFallback />
      )}

      {/* Always-accessible quick Get Started action so visitors never have to wait */}
      {!isComplete && (
        <div className="fixed top-4 right-4 sm:top-6 sm:right-6 z-40">
          <button
            type="button"
            onClick={handleGetStartedClick}
            className="inline-flex items-center gap-1.5 px-4 py-2.5 min-h-[44px] rounded-full bg-zinc-950/80 border border-white/15 text-xs font-medium text-zinc-100 hover:text-white hover:border-white/30 transition-colors cursor-pointer whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-300"
          >
            <span>Get Started</span>
            <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
        </div>
      )}

      {/* Measured Charcoal Contrast Scrim Behind Lower Brand Lockup */}
      <div
        ref={scrimRef}
        className="pointer-events-none absolute inset-x-0 bottom-0 h-[52%] z-10"
        style={{
          opacity: showStaticFinal ? 1 : 0,
          background:
            'linear-gradient(180deg, rgba(6, 7, 8, 0) 0%, rgba(6, 7, 8, 0.72) 52%, rgba(6, 7, 8, 0.94) 100%)',
        }}
        aria-hidden="true"
      />

      {/* Synchronized 2D Optical FX Canvas: Emerging Particles, Vector Outlines, Rainbow Light-Pen Engraving */}
      {useWebGL && (
        <canvas
          ref={fxCanvasRef}
          className="pointer-events-none fixed inset-0 z-20"
          aria-hidden="true"
        />
      )}

      {/* Unified Single-Element PRISM AI Brand Lockup */}
      <section
        className="pointer-events-none fixed inset-0 z-30"
        aria-label="PRISM AI Brand Identity"
      >
        <div
          ref={brandLockupRef}
          className="pointer-events-none fixed left-1/2 top-1/2 w-[min(92vw,760px)] flex flex-col items-center text-center px-4"
          style={{
            transform: `translate3d(-50%, calc(-50% + ${showStaticFinal ? '22vh' : '25vh'}), 0)`,
          }}
        >
          <h1
            ref={brandWordmarkRef}
            className={`font-display font-semibold tracking-[0.18em] leading-none prism-brand-wordmark px-2 py-1 ${
              showStaticFinal && !reducedMotion ? 'prism-wordmark-sweep' : ''
            }`}
            style={{
              fontSize: 'clamp(2.45rem, 5vw, 4.55rem)',
            }}
          >
            <span
              ref={wordmarkInnerRef}
              className="inline-flex items-baseline justify-center relative"
            >
              {SPECTRAL_LETTERS.slice(0, 5).map((spec, idx) => (
                <span
                  key={`slot-${idx}`}
                  ref={(node) => {
                    targetSlotRefs.current[idx] = node;
                  }}
                  className="prism-glyph inline-block will-change-transform"
                  style={
                    {
                      opacity: showStaticFinal ? 1 : 0,
                      color: showStaticFinal ? '#f8fafc' : spec.textHex,
                      textShadow: showStaticFinal
                        ? `0 0 18px rgba(${spec.rgb255[0]}, ${spec.rgb255[1]}, ${spec.rgb255[2]}, 0.24), 0 0 10px rgba(255, 255, 255, 0.22), 0 2px 18px rgba(0, 0, 0, 0.85)`
                        : undefined,
                      '--glyph-idx': idx,
                    } as React.CSSProperties
                  }
                >
                  {spec.char}
                </span>
              ))}
              <span className="inline-block w-[0.34em]" aria-hidden="true">
                &nbsp;
              </span>
              {SPECTRAL_LETTERS.slice(5).map((spec, offset) => {
                const idx = 5 + offset;
                return (
                  <span
                    key={`slot-${idx}`}
                    ref={(node) => {
                      targetSlotRefs.current[idx] = node;
                    }}
                    className="prism-glyph inline-block will-change-transform"
                    style={
                      {
                        opacity: showStaticFinal ? 1 : 0,
                        color: showStaticFinal ? '#f8fafc' : spec.textHex,
                        textShadow: showStaticFinal
                          ? `0 0 18px rgba(${spec.rgb255[0]}, ${spec.rgb255[1]}, ${spec.rgb255[2]}, 0.24), 0 0 10px rgba(255, 255, 255, 0.22), 0 2px 18px rgba(0, 0, 0, 0.85)`
                          : undefined,
                        '--glyph-idx': idx,
                      } as React.CSSProperties
                    }
                  >
                    {spec.char}
                  </span>
                );
              })}
            </span>
          </h1>

          <p
            ref={taglineRef}
            className="font-display mt-3.5 sm:mt-4 text-xs sm:text-sm md:text-[15px] font-medium tracking-[0.24em] text-zinc-100/90 [text-wrap:balance]"
            style={{
              opacity: showStaticFinal ? 1 : 0,
            }}
          >
            ONE LIGHT. INFINITE POSSIBILITIES.
          </p>

          <p
            ref={subtitleRef}
            className="font-body mt-2.5 sm:mt-3 text-sm sm:text-base text-zinc-300/85 max-w-md [text-wrap:balance]"
            style={{
              opacity: showStaticFinal ? 1 : 0,
            }}
          >
            Your intelligent AI-powered development workspace.
          </p>

          <div
            ref={ctaWrapRef}
            className="mt-6 sm:mt-7 w-full sm:w-auto flex justify-center"
            style={{
              opacity: showStaticFinal ? 1 : 0,
              pointerEvents: showStaticFinal ? 'auto' : 'none',
            }}
          >
            <button
              type="button"
              onClick={handleGetStartedClick}
              disabled={isEntering}
              className="prism-cta-frame group w-full max-w-[260px] sm:w-auto cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-200 focus-visible:ring-offset-2 focus-visible:ring-offset-[#060708]"
            >
              <span className="prism-cta-inner flex items-center justify-center gap-2.5 rounded-full px-8 py-3.5 min-h-[48px] text-[0.95rem] font-medium tracking-[0.04em] text-white whitespace-nowrap shrink-0">
                <span>GET STARTED</span>
                <ArrowRight
                  className="w-4 h-4 text-zinc-200 transition-transform duration-200 ease-out group-hover:translate-x-1"
                  aria-hidden="true"
                />
              </span>
            </button>
          </div>
        </div>
      </section>

      {/* Discreet Playback Utility: Skip intro / Replay */}
      {!reducedMotion && (
        <div className="fixed bottom-4 right-4 sm:bottom-6 sm:right-6 z-40">
          {!isComplete ? (
            <button
              type="button"
              onClick={handleSkip}
              className="px-3.5 py-2.5 min-h-[44px] text-xs font-medium tracking-wide text-zinc-400 hover:text-white transition-colors duration-150 cursor-pointer whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-300 rounded-md"
            >
              Skip intro
            </button>
          ) : (
            <button
              type="button"
              onClick={handleReplay}
              className="inline-flex items-center gap-1.5 px-3.5 py-2.5 min-h-[44px] text-xs font-medium tracking-wide text-zinc-400 hover:text-white transition-colors duration-150 cursor-pointer whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-300 rounded-md"
              aria-label="Replay introduction animation"
            >
              <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Replay</span>
            </button>
          )}
        </div>
      )}

      {/* Subtle Optical Transition Veil When Navigating via Get Started */}
      <div
        className="pointer-events-none fixed inset-0 z-50 transition-opacity duration-300 ease-out"
        style={{
          opacity: isEntering ? 1 : 0,
          background:
            'radial-gradient(circle at 50% 45%, rgba(255, 255, 255, 0.14) 0%, rgba(6, 7, 8, 0.98) 72%)',
        }}
        aria-hidden="true"
      />
    </main>
  );
};

/**
 * Pure GPU-composited 2D intro fallback for low-end mobile devices,
 * Save-Data users, or WebGL-constrained browsers. Zero heavy WebGL shaders,
 * zero synchronous reflows, and animations automatically stop once complete.
 */
const LightweightPrismIntro: React.FC<{ stage: 'storm' | 'prism' | 'complete' }> = ({
  stage,
}) => {
  const showPrism = stage === 'prism' || stage === 'complete';
  const showBeams = stage === 'complete';

  return (
    <div
      className="absolute inset-0 w-full h-full overflow-hidden"
      style={{
        background:
          'radial-gradient(ellipse at 50% 20%, #1c222d 0%, #0b0d11 52%, #050607 100%)',
      }}
      aria-hidden="true"
    >
      {stage === 'storm' && (
        <div className="absolute inset-0 opacity-35 pointer-events-none">
          {[14, 28, 44, 62, 78, 88].map((leftPct, i) => (
            <div
              key={leftPct}
              className="absolute top-0 w-px h-16 bg-gradient-to-b from-transparent via-zinc-300/60 to-transparent"
              style={{
                left: `${leftPct}%`,
                top: `${10 + (i % 3) * 18}%`,
                transform: 'translate3d(0, 0, 0)',
              }}
            />
          ))}
        </div>
      )}

      <svg
        viewBox="0 0 1440 900"
        preserveAspectRatio="xMidYMid slice"
        className="w-full h-full"
      >
        <defs>
          <linearGradient id="liteWhiteBeam" x1="0%" y1="50%" x2="100%" y2="50%">
            <stop offset="0%" stopColor="#ffffff" stopOpacity="0.1" />
            <stop offset="100%" stopColor="#ffffff" stopOpacity="0.95" />
          </linearGradient>
          <linearGradient id="litePrismFill" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="#f4f4f5" stopOpacity="0.25" />
            <stop offset="55%" stopColor="#09090b" stopOpacity="0.32" />
            <stop offset="100%" stopColor="#d4d4d8" stopOpacity="0.24" />
          </linearGradient>
        </defs>

        {showPrism && (
          <g className="prism-lite-prism">
            <polygon
              points="490,205 374,432 606,432"
              fill="url(#litePrismFill)"
              stroke="rgba(244, 244, 245, 0.86)"
              strokeWidth="2.2"
            />
          </g>
        )}

        {showBeams && (
          <g className="prism-lite-beam">
            <line
              x1="0"
              y1="445"
              x2="425"
              y2="345"
              stroke="url(#liteWhiteBeam)"
              strokeWidth="7"
            />
            {[...SPECTRAL_LETTERS].reverse().map((spec, idx) => {
              const startY = 312 + idx * 11;
              const endY = 175 + idx * 52;
              return (
                <line
                  key={spec.colorName}
                  x1="548"
                  y1={startY}
                  x2="1120"
                  y2={endY}
                  stroke={spec.hex}
                  strokeOpacity="0.72"
                  strokeWidth="11"
                />
              );
            })}
            <line
              x1="425"
              y1="345"
              x2="548"
              y2="342"
              stroke="#ffffff"
              strokeOpacity="0.75"
              strokeWidth="4"
            />
          </g>
        )}
      </svg>
    </div>
  );
};

/**
 * Clean monochrome + optical glass SVG fallback when reduced-motion is preferred.
 */
const StaticPrismFallback: React.FC = () => {
  return (
    <div
      className="absolute inset-0 w-full h-full overflow-hidden"
      style={{
        background: 'linear-gradient(180deg, #101215 0%, #07080a 55%, #050607 100%)',
      }}
      aria-hidden="true"
    >
      <svg
        viewBox="0 0 1440 900"
        preserveAspectRatio="xMidYMid slice"
        className="w-full h-full"
      >
        <defs>
          <linearGradient id="fbWhiteBeam" x1="0%" y1="50%" x2="100%" y2="50%">
            <stop offset="0%" stopColor="#ffffff" stopOpacity="0.12" />
            <stop offset="100%" stopColor="#ffffff" stopOpacity="0.95" />
          </linearGradient>
          <linearGradient id="fbPrismFill" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="#e4e4e7" stopOpacity="0.22" />
            <stop offset="55%" stopColor="#09090b" stopOpacity="0.28" />
            <stop offset="100%" stopColor="#d4d4d8" stopOpacity="0.22" />
          </linearGradient>
        </defs>

        <line
          x1="0"
          y1="445"
          x2="425"
          y2="345"
          stroke="url(#fbWhiteBeam)"
          strokeWidth="8"
        />

        {[...SPECTRAL_LETTERS].reverse().map((spec, idx) => {
          const startY = 312 + idx * 11;
          const endY = 175 + idx * 52;
          return (
            <line
              key={spec.colorName}
              x1="548"
              y1={startY}
              x2="1120"
              y2={endY}
              stroke={spec.hex}
              strokeOpacity="0.65"
              strokeWidth="12"
            />
          );
        })}

        <polygon
          points="490,205 374,432 606,432"
          fill="url(#fbPrismFill)"
          stroke="rgba(244, 244, 245, 0.85)"
          strokeWidth="2"
        />
        <line
          x1="425"
          y1="345"
          x2="548"
          y2="342"
          stroke="#ffffff"
          strokeOpacity="0.72"
          strokeWidth="4.5"
        />
      </svg>
    </div>
  );
};
