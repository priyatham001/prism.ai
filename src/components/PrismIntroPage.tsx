import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowRight, RotateCcw } from 'lucide-react';
import {
  SPECTRAL_LETTERS,
  SceneHUDFrame,
  TIMELINE,
  clamp01,
  easeInOutQuart,
  easeOutCubic,
  smoothstep,
} from '../prism/constants';
import { PrismSceneEngine, isWebGLAvailable } from '../prism/PrismSceneEngine';

export interface PrismIntroPageProps {
  /**
   * Called when the user clicks "Get Started →".
   * Host applications wire this to their existing starting route.
   */
  onGetStarted?: () => void;
  /**
   * Optional href if integrating with standard anchor/router navigation.
   */
  destinationHref?: string;
}

export const PrismIntroPage: React.FC<PrismIntroPageProps> = ({
  onGetStarted,
  destinationHref,
}) => {
  const canvasMountRef = useRef<HTMLDivElement | null>(null);
  const engineRef = useRef<PrismSceneEngine | null>(null);

  // Direct DOM refs for 60fps compositor-only animation (zero React re-renders per frame)
  const flyingLetterRefs = useRef<(HTMLSpanElement | null)[]>([]);
  const targetSlotRefs = useRef<(HTMLSpanElement | null)[]>([]);
  const brandWordmarkRef = useRef<HTMLHeadingElement | null>(null);
  const taglineRef = useRef<HTMLParagraphElement | null>(null);
  const descRef = useRef<HTMLParagraphElement | null>(null);
  const ctaWrapRef = useRef<HTMLDivElement | null>(null);
  const scrimRef = useRef<HTMLDivElement | null>(null);

  const [reducedMotion] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  });
  const [webglFailed, setWebglFailed] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    return !isWebGLAvailable();
  });
  const [isComplete, setIsComplete] = useState<boolean>(reducedMotion || webglFailed);
  const [isEntering, setIsEntering] = useState<boolean>(false);

  // Sync flying spectral letters and Scene 6 brand elements smoothly on each engine frame
  const syncOverlayToFrame = useCallback(
    (frame: SceneHUDFrame) => {
      const t = frame.time;

      // Update completion milestone state only when it changes
      const nowComplete = t >= TIMELINE.COMPLETE;
      setIsComplete((prev) => (prev !== nowComplete ? nowComplete : prev));

      // Measured contrast scrim behind lower brand typography fades in during Scene 5 -> 6
      if (scrimRef.current) {
        const scrimOpacity = smoothstep(11.8, 13.8, t);
        scrimRef.current.style.opacity = String(scrimOpacity);
      }

      // Cross-fade progress from 7 individual spectral letters -> unified PRISM AI wordmark
      const unifyProgress = smoothstep(12.95, 13.65, t);

      // Update each of the 7 flying spectral letters along its exact projected 3D rainbow beam
      for (let i = 0; i < SPECTRAL_LETTERS.length; i++) {
        const el = flyingLetterRefs.current[i];
        const slot = targetSlotRefs.current[i];
        if (!el || !slot) continue;

        const spec = SPECTRAL_LETTERS[i];
        const track = frame.beamTracks[i];

        if (reducedMotion || t < spec.emergeStart || unifyProgress >= 0.995) {
          el.style.opacity = '0';
          continue;
        }

        const totalDur = spec.settleEnd - spec.emergeStart;
        const p = clamp01((t - spec.emergeStart) / totalDur);

        // Compute target slot center in viewport coordinates
        const rect = slot.getBoundingClientRect();
        const targetX = rect.left + rect.width * 0.5;
        const targetY = rect.top + rect.height * 0.5;

        let curX: number;
        let curY: number;
        let curScale: number;

        if (p < 0.48) {
          // Phase A: Letter emerges from its crystal exit face and rides directly along its colored light beam
          const rideT = easeOutCubic(p / 0.48);
          curX = track.startX + (track.midX - track.startX) * rideT;
          curY = track.startY + (track.midY - track.startY) * rideT;
          curScale = 0.52 + rideT * 0.62;
        } else {
          // Phase B: Letter arcs gracefully from its beam path into its exact PRISMAI letter position
          const glideT = easeInOutQuart((p - 0.48) / 0.52);
          const ctrlX = (track.midX + track.farX) * 0.5;
          const ctrlY = (track.midY + targetY) * 0.5 - (frame.isMobile ? 12 : 24);
          const inv = 1 - glideT;
          curX = inv * inv * track.midX + 2 * inv * glideT * ctrlX + glideT * glideT * targetX;
          curY = inv * inv * track.midY + 2 * inv * glideT * ctrlY + glideT * glideT * targetY;
          curScale = 1.14 - glideT * 0.14;
        }

        const fadeIn = smoothstep(0.0, 0.14, p);
        const fadeOutToBrand = 1.0 - unifyProgress;
        const opacity = fadeIn * fadeOutToBrand;

        // Subtle glass-to-brand luminous glow transition as the letter settles
        const settledRatio = smoothstep(0.65, 1.0, p);
        el.style.opacity = String(opacity);
        el.style.transform = `translate3d(${curX}px, ${curY}px, 0) translate(-50%, -50%) scale(${curScale})`;
        el.style.textShadow =
          settledRatio > 0.85
            ? `0 0 18px ${spec.glowHex}, 0 0 36px rgba(255,255,255,0.28)`
            : `0 0 12px ${spec.hex}, 0 0 28px ${spec.glowHex}, 0 0 44px ${spec.glowHex}`;
      }

      // Unified PRISM AI wordmark reveals seamlessly as the 7 letters arrive
      if (brandWordmarkRef.current) {
        const wordmarkOpacity = reducedMotion ? 1 : unifyProgress;
        brandWordmarkRef.current.style.opacity = String(wordmarkOpacity);
      }

      // Scene 6: Tagline, short description, and Get Started CTA reveal cleanly (13.2s - 14.9s)
      if (taglineRef.current) {
        const p = reducedMotion ? 1 : easeOutCubic(clamp01((t - 13.35) / 0.85));
        taglineRef.current.style.opacity = String(p);
        taglineRef.current.style.transform = `translate3d(0, ${(1 - p) * 14}px, 0)`;
      }

      if (descRef.current) {
        const p = reducedMotion ? 1 : easeOutCubic(clamp01((t - 13.75) / 0.85));
        descRef.current.style.opacity = String(p);
        descRef.current.style.transform = `translate3d(0, ${(1 - p) * 14}px, 0)`;
      }

      if (ctaWrapRef.current) {
        const p = reducedMotion ? 1 : easeOutCubic(clamp01((t - 14.15) / 0.8));
        ctaWrapRef.current.style.opacity = String(p);
        ctaWrapRef.current.style.transform = `translate3d(0, ${(1 - p) * 16}px, 0)`;
        ctaWrapRef.current.style.pointerEvents = p > 0.45 ? 'auto' : 'none';
      }
    },
    [reducedMotion],
  );

  // Initialize Three.js WebGL scene once on mount
  useEffect(() => {
    if (webglFailed) return;
    const mountEl = canvasMountRef.current;
    if (!mountEl) return;

    let engine: PrismSceneEngine | null = null;
    try {
      engine = new PrismSceneEngine({
        container: mountEl,
        reducedMotion,
        onFrame: syncOverlayToFrame,
        onContextLost: () => setWebglFailed(true),
      });
      engineRef.current = engine;
    } catch {
      setWebglFailed(true);
      setIsComplete(true);
    }

    return () => {
      engine?.dispose();
      engineRef.current = null;
    };
  }, [reducedMotion, syncOverlayToFrame, webglFailed]);

  const handleSkip = useCallback(() => {
    engineRef.current?.skipToEnd();
    setIsComplete(true);
  }, []);

  const handleReplay = useCallback(() => {
    setIsEntering(false);
    setIsComplete(false);
    engineRef.current?.replay();
  }, []);

  const handleGetStartedClick = useCallback(() => {
    if (isEntering) return;
    setIsEntering(true);

    // Emit a standard browser event for host integration
    window.dispatchEvent(new CustomEvent('prism:get-started'));

    window.setTimeout(() => {
      if (onGetStarted) {
        onGetStarted();
      } else if (destinationHref) {
        window.location.assign(destinationHref);
      }
    }, 340);
  }, [destinationHref, isEntering, onGetStarted]);

  return (
    <main
      className="relative w-full h-[100dvh] min-h-[580px] overflow-hidden bg-[#040712] select-none"
      aria-label="PRISM AI Introduction"
    >
      {/* Dedicated Isolated WebGL Canvas Container */}
      {!webglFailed ? (
        <div
          ref={canvasMountRef}
          className="absolute inset-0 w-full h-full"
          aria-hidden="true"
        />
      ) : (
        <StaticPrismFallback />
      )}

      {/* Measured Dark Gradient Scrim for Guaranteed WCAG AA Contrast on Brand Copy */}
      <div
        ref={scrimRef}
        className="pointer-events-none absolute inset-x-0 bottom-0 h-[52%] z-10"
        style={{
          opacity: reducedMotion || webglFailed ? 1 : 0,
          background:
            'linear-gradient(180deg, rgba(4, 7, 18, 0) 0%, rgba(4, 7, 18, 0.58) 46%, rgba(4, 7, 18, 0.88) 100%)',
        }}
        aria-hidden="true"
      />

      {/* Scene 5: Seven Spectral Letters Emerging From Their Exact Rainbow Beams */}
      {!webglFailed && !reducedMotion && (
        <div
          className="pointer-events-none fixed inset-0 z-20 overflow-hidden"
          aria-hidden="true"
        >
          {SPECTRAL_LETTERS.map((spec, idx) => (
            <span
              key={`${spec.char}-${idx}`}
              ref={(node) => {
                flyingLetterRefs.current[idx] = node;
              }}
              className="font-display fixed left-0 top-0 font-semibold leading-none tracking-[0.14em] will-change-transform"
              style={{
                opacity: 0,
                fontSize: 'clamp(2.65rem, 5.4vw, 4.75rem)',
                color: '#ffffff',
                WebkitTextStroke: `1px ${spec.hex}`,
              }}
            >
              {spec.char}
            </span>
          ))}
        </div>
      )}

      {/* Scene 6: Semantic PRISM AI Brand Reveal & Primary Call To Action */}
      <section
        className="relative z-30 flex flex-col items-center justify-end w-full h-full px-6 pb-10 sm:pb-12 md:pb-14 pointer-events-none"
        aria-label="PRISM AI Brand Identity"
      >
        <div className="flex flex-col items-center text-center max-w-2xl w-full">
          {/* Semantic H1 Wordmark — serves both as accessible heading and exact spatial anchor slots for the 7 letters */}
          <h1
            ref={brandWordmarkRef}
            className="font-display font-semibold tracking-[0.16em] leading-none prism-brand-wordmark"
            style={{
              opacity: reducedMotion || webglFailed ? 1 : 0,
              fontSize: 'clamp(2.65rem, 5.4vw, 4.75rem)',
            }}
          >
            <span className="inline-flex items-baseline justify-center">
              {SPECTRAL_LETTERS.slice(0, 5).map((spec, idx) => (
                <span
                  key={`slot-${idx}`}
                  ref={(node) => {
                    targetSlotRefs.current[idx] = node;
                  }}
                  className="inline-block"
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
                    className="inline-block"
                  >
                    {spec.char}
                  </span>
                );
              })}
            </span>
          </h1>

          {/* Tagline */}
          <p
            ref={taglineRef}
            className="font-display mt-3.5 sm:mt-4 text-lg sm:text-xl md:text-[1.42rem] font-medium tracking-[0.02em] text-slate-100/95 [text-wrap:balance]"
            style={{
              opacity: reducedMotion || webglFailed ? 1 : 0,
            }}
          >
            One Light. Infinite Possibilities.
          </p>

          {/* Short Description */}
          <p
            ref={descRef}
            className="font-body mt-2 text-sm sm:text-base text-slate-300/90 max-w-md leading-relaxed [text-wrap:balance]"
            style={{
              opacity: reducedMotion || webglFailed ? 1 : 0,
            }}
          >
            Meet Prism AI – Where intelligence meets imagination.
          </p>

          {/* Primary Action: Get Started Button with Subtle Rainbow Border */}
          <div
            ref={ctaWrapRef}
            className="mt-7 sm:mt-8 w-full sm:w-auto flex justify-center"
            style={{
              opacity: reducedMotion || webglFailed ? 1 : 0,
              pointerEvents: reducedMotion || webglFailed ? 'auto' : 'none',
            }}
          >
            <button
              type="button"
              onClick={handleGetStartedClick}
              disabled={isEntering}
              className="prism-cta-frame group w-full max-w-[260px] sm:w-auto cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-300 focus-visible:ring-offset-2 focus-visible:ring-offset-[#040712]"
            >
              <span className="prism-cta-inner flex items-center justify-center gap-2.5 rounded-full px-8 py-3.5 min-h-[48px] text-[0.95rem] font-medium tracking-[0.02em] text-white whitespace-nowrap shrink-0">
                <span>Get Started</span>
                <ArrowRight
                  className="w-4 h-4 text-slate-200 transition-transform duration-200 ease-out group-hover:translate-x-1"
                  aria-hidden="true"
                />
              </span>
            </button>
          </div>
        </div>
      </section>

      {/* Discreet Playback Utility: Skip Intro (during sequence) / Replay (after completion) */}
      {!webglFailed && !reducedMotion && (
        <div className="fixed bottom-4 right-4 sm:bottom-6 sm:right-6 z-40">
          {!isComplete ? (
            <button
              type="button"
              onClick={handleSkip}
              className="px-3 py-2 min-h-[40px] text-xs font-medium tracking-wide text-slate-400 hover:text-white transition-colors duration-150 cursor-pointer whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 rounded-md"
            >
              Skip intro
            </button>
          ) : (
            <button
              type="button"
              onClick={handleReplay}
              className="inline-flex items-center gap-1.5 px-3 py-2 min-h-[40px] text-xs font-medium tracking-wide text-slate-400 hover:text-white transition-colors duration-150 cursor-pointer whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 rounded-md"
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
            'radial-gradient(circle at 50% 45%, rgba(255, 255, 255, 0.22) 0%, rgba(12, 18, 42, 0.96) 72%)',
        }}
        aria-hidden="true"
      />
    </main>
  );
};

/**
 * High-craft SVG/CSS visual fallback when WebGL is unavailable on a device.
 */
const StaticPrismFallback: React.FC = () => {
  return (
    <div
      className="absolute inset-0 w-full h-full overflow-hidden"
      style={{
        background:
          'radial-gradient(circle at 30% 22%, rgba(37, 99, 235, 0.28), transparent 48%), radial-gradient(circle at 75% 24%, rgba(168, 85, 247, 0.3), transparent 46%), linear-gradient(180deg, #060b1d 0%, #040712 100%)',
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
            <stop offset="0%" stopColor="#ffffff" stopOpacity="0.1" />
            <stop offset="100%" stopColor="#ffffff" stopOpacity="0.95" />
          </linearGradient>
          <linearGradient id="fbPrismFill" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="#dbeafe" stopOpacity="0.32" />
            <stop offset="55%" stopColor="#0f172a" stopOpacity="0.22" />
            <stop offset="100%" stopColor="#c4b5fd" stopOpacity="0.36" />
          </linearGradient>
          <filter id="fbSoftGlow" x="-20%" y="-20%" width="140%" height="140%">
            <feGaussianBlur stdDeviation="5" result="blur" />
            <feMerge>
              <feMergeNode in="blur" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
        </defs>

        {/* White incoming beam */}
        <line
          x1="0"
          y1="445"
          x2="515"
          y2="345"
          stroke="url(#fbWhiteBeam)"
          strokeWidth="12"
          filter="url(#fbSoftGlow)"
        />

        {/* Seven distinct spectral rainbow beams */}
        {SPECTRAL_LETTERS.map((spec, idx) => {
          const startY = 308 + idx * 13;
          const endY = 140 + idx * 72;
          return (
            <line
              key={spec.colorName}
              x1="642"
              y1={startY}
              x2="1440"
              y2={endY}
              stroke={spec.hex}
              strokeOpacity="0.72"
              strokeWidth="18"
              filter="url(#fbSoftGlow)"
            />
          );
        })}

        {/* Faceted optical crystal prism */}
        <polygon
          points="580,190 456,435 704,435"
          fill="url(#fbPrismFill)"
          stroke="rgba(226, 232, 240, 0.85)"
          strokeWidth="2.5"
        />
        <line
          x1="515"
          y1="345"
          x2="642"
          y2="342"
          stroke="#ffffff"
          strokeOpacity="0.75"
          strokeWidth="6"
          filter="url(#fbSoftGlow)"
        />
      </svg>
    </div>
  );
};
