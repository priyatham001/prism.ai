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
import { PrismSceneEngine } from '../prism/PrismSceneEngine';
import {
  IntroCapabilityTier,
  detectIntroCapabilities,
} from '../prism/deviceCapabilities';

export interface PrismIntroPageProps {
  onGetStarted?: () => void;
  destinationHref?: string;
}

export const PrismIntroPage: React.FC<PrismIntroPageProps> = ({
  onGetStarted,
  destinationHref,
}) => {
  const canvasMountRef = useRef<HTMLDivElement | null>(null);
  const engineRef = useRef<PrismSceneEngine | null>(null);

  // Direct DOM refs for zero-overhead 60fps compositor updates
  const flyingLetterRefs = useRef<(HTMLSpanElement | null)[]>([]);
  const targetSlotRefs = useRef<(HTMLSpanElement | null)[]>([]);
  const brandWordmarkRef = useRef<HTMLHeadingElement | null>(null);
  const taglineRef = useRef<HTMLParagraphElement | null>(null);
  const ctaWrapRef = useRef<HTMLDivElement | null>(null);
  const scrimRef = useRef<HTMLDivElement | null>(null);

  // Scene 7: Git Command Reveal DOM refs (sequential typing + SVG separating beams)
  const terminalWrapRef = useRef<HTMLDivElement | null>(null);
  const cmdRowRefs = useRef<(HTMLDivElement | null)[]>([]);
  const cmdTextRefs = useRef<(HTMLSpanElement | null)[]>([]);
  const cmdCursorRefs = useRef<(HTMLSpanElement | null)[]>([]);
  const beamPathRefs = useRef<(SVGPathElement | null)[]>([]);

  // Cached overlay geometry anchors (eliminates per-frame getBoundingClientRect layout thrashing)
  const cachedLetterCentersRef = useRef<Array<{ x: number; y: number } | null>>(
    SPECTRAL_LETTERS.map(() => null),
  );
  const cachedRowStartsRef = useRef<Array<{ x: number; y: number } | null>>(
    SPECTRAL_LETTERS.map(() => null),
  );

  const [capabilities] = useState(() => detectIntroCapabilities());
  const [reducedMotion] = useState<boolean>(() => capabilities.prefersReducedMotion);
  const [autoDowngraded, setAutoDowngraded] = useState<boolean>(false);
  const [webglFailed, setWebglFailed] = useState<boolean>(
    () => !capabilities.webglAvailable,
  );

  const effectiveTier: IntroCapabilityTier = reducedMotion
    ? 'reduced-motion'
    : autoDowngraded || webglFailed
      ? 'mobile-lightweight'
      : capabilities.tier;
  const useLightweightScene = effectiveTier === 'mobile-lightweight';
  const useWebGLScene = !useLightweightScene && !webglFailed;

  const [isComplete, setIsComplete] = useState<boolean>(reducedMotion);
  const [isEntering, setIsEntering] = useState<boolean>(false);

  const measureOverlayAnchors = useCallback(() => {
    for (let i = 0; i < SPECTRAL_LETTERS.length; i++) {
      const slot = targetSlotRefs.current[i];
      if (slot) {
        const rect = slot.getBoundingClientRect();
        cachedLetterCentersRef.current[i] = {
          x: rect.left + rect.width * 0.5,
          y: rect.top + rect.height * 0.25,
        };
      }
      const row = cmdRowRefs.current[i];
      if (row) {
        const rect = row.getBoundingClientRect();
        cachedRowStartsRef.current[i] = {
          x: rect.left - 8,
          y: rect.top + rect.height * 0.5,
        };
      }
    }
  }, []);

  useEffect(() => {
    measureOverlayAnchors();
    let timerId = 0;
    const onResize = () => {
      window.clearTimeout(timerId);
      timerId = window.setTimeout(measureOverlayAnchors, 90);
    };
    window.addEventListener('resize', onResize, { passive: true });
    return () => {
      window.clearTimeout(timerId);
      window.removeEventListener('resize', onResize);
    };
  }, [measureOverlayAnchors, effectiveTier]);

  const syncOverlayToFrame = useCallback(
    (frame: SceneHUDFrame) => {
      const t = frame.time;
      const instant = reducedMotion || useLightweightScene || webglFailed;
      const skipExpensiveFilters = frame.isMobile || effectiveTier !== 'desktop-high';

      const nowComplete = t >= TIMELINE.COMPLETE;
      setIsComplete((prev) => (prev !== nowComplete ? nowComplete : prev));

      // Measured dark charcoal contrast scrim behind brand lockup
      if (scrimRef.current) {
        const scrimOpacity = instant ? 1 : smoothstep(7.2, 9.6, t);
        scrimRef.current.style.opacity = String(scrimOpacity);
      }

      // Smooth, unhurried cross-fade from 7 emerging spectral letters -> crisp PRISM AI HTML wordmark
      const unifyProgress = instant
        ? 1
        : smoothstep(TIMELINE.UNIFY_START, TIMELINE.BRAND_READY, t);

      for (let i = 0; i < SPECTRAL_LETTERS.length; i++) {
        const el = flyingLetterRefs.current[i];
        const cachedSlot = cachedLetterCentersRef.current[i];
        if (!el || !cachedSlot) continue;

        const spec = SPECTRAL_LETTERS[i];
        const track = frame.beamTracks[i];

        if (instant || t < spec.emergeStart || unifyProgress >= 0.995) {
          el.style.opacity = '0';
          continue;
        }

        const totalDur = spec.settleEnd - spec.emergeStart;
        const p = clamp01((t - spec.emergeStart) / totalDur);

        const targetX = cachedSlot.x;
        const targetY = cachedSlot.y;

        let curX: number;
        let curY: number;
        let curScale: number;

        // Graceful two-stage optical arrival: ride gently along beam -> silky curved glide to wordmark slot
        if (p < 0.44) {
          const rideT = easeOutCubic(p / 0.44);
          curX = track.startX + (track.midX - track.startX) * rideT;
          curY = track.startY + (track.midY - track.startY) * rideT;
          curScale = 0.58 + rideT * 0.48;
        } else {
          const glideT = easeInOutQuart((p - 0.44) / 0.56);
          const ctrlX = (track.midX + track.farX) * 0.5;
          const ctrlY = (track.midY + targetY) * 0.5 - (frame.isMobile ? 12 : 24);
          const inv = 1 - glideT;
          curX = inv * inv * track.midX + 2 * inv * glideT * ctrlX + glideT * glideT * targetX;
          curY = inv * inv * track.midY + 2 * inv * glideT * ctrlY + glideT * glideT * targetY;
          curScale = 1.06 - glideT * 0.06;
        }

        const fadeIn = smoothstep(0.0, 0.24, p);
        const opacity = fadeIn * (1.0 - unifyProgress);
        el.style.opacity = String(opacity);
        if (!skipExpensiveFilters) {
          const focusBlur = (1.0 - smoothstep(0.0, 0.42, p)) * 6.5;
          const glowStrength = (1.0 - smoothstep(0.62, 1.0, p)) * 18 + 6;
          el.style.filter = focusBlur > 0.15 ? `blur(${focusBlur.toFixed(1)}px)` : 'none';
          el.style.textShadow = `0 0 ${glowStrength.toFixed(0)}px ${spec.hex}, 0 2px 18px rgba(0, 0, 0, 0.75)`;
        } else if (el.style.filter !== 'none') {
          el.style.filter = 'none';
        }
        el.style.transform = `translate3d(${curX}px, ${curY}px, 0) translate(-50%, -50%) scale(${curScale})`;
      }

      if (brandWordmarkRef.current) {
        brandWordmarkRef.current.style.opacity = String(unifyProgress);
        const wordScale = 0.965 + unifyProgress * 0.035;
        brandWordmarkRef.current.style.transform = `scale(${wordScale.toFixed(4)})`;
      }

      if (taglineRef.current) {
        const p = instant ? 1 : easeOutCubic(clamp01((t - 11.15) / 0.95));
        taglineRef.current.style.opacity = String(p);
        taglineRef.current.style.transform = `translate3d(0, ${(1 - p) * 10}px, 0)`;
      }

      // Scene 7: Seven coloured beams separate from PRISM AI letters -> sequential Git commands
      const terminalReveal = instant ? 1 : smoothstep(TIMELINE.SCENE7_START - 0.15, TIMELINE.SCENE7_START + 0.4, t);
      if (terminalWrapRef.current) {
        terminalWrapRef.current.style.opacity = String(terminalReveal);
        terminalWrapRef.current.style.transform = `translate3d(0, ${(1 - terminalReveal) * 10}px, 0)`;
      }

      // Determine which Git command line currently owns the active blinking terminal cursor
      let activeCursorIndex = -1;
      if (instant || t >= SPECTRAL_LETTERS[SPECTRAL_LETTERS.length - 1].cmdTypeEnd) {
        activeCursorIndex = SPECTRAL_LETTERS.length - 1;
      } else {
        for (let i = 0; i < SPECTRAL_LETTERS.length; i++) {
          if (t >= SPECTRAL_LETTERS[i].cmdTypeStart) {
            activeCursorIndex = i;
          }
        }
      }

      for (let i = 0; i < SPECTRAL_LETTERS.length; i++) {
        const spec = SPECTRAL_LETTERS[i];
        const rowEl = cmdRowRefs.current[i];
        const txtEl = cmdTextRefs.current[i];
        const cursorEl = cmdCursorRefs.current[i];
        const pathEl = beamPathRefs.current[i];
        const cachedSlot = cachedLetterCentersRef.current[i];
        const cachedRow = cachedRowStartsRef.current[i];

        // 1. Sequential typing effect for each exact Git command
        const typeP = instant
          ? 1
          : clamp01((t - spec.cmdTypeStart) / (spec.cmdTypeEnd - spec.cmdTypeStart));
        const charCount = Math.floor(typeP * spec.gitCommand.length + 0.001);

        if (rowEl) {
          const rowVis = instant ? 1 : smoothstep(spec.cmdBeamStart, spec.cmdTypeStart + 0.08, t);
          rowEl.style.opacity = String(rowVis);
        }

        if (txtEl) {
          const nextText = spec.gitCommand.slice(0, charCount);
          if (txtEl.textContent !== nextText) {
            txtEl.textContent = nextText;
          }
        }

        if (cursorEl) {
          cursorEl.style.display = activeCursorIndex === i ? 'inline-block' : 'none';
        }

        // 2. Separating optical light ribbon traveling from PRISM AI letter slot i -> command line i (desktop only)
        if (pathEl && cachedSlot && cachedRow) {
          if (instant || skipExpensiveFilters || t < spec.cmdBeamStart) {
            pathEl.style.opacity = '0';
          } else {
            const beamTravel = easeOutCubic(
              clamp01((t - spec.cmdBeamStart) / (spec.cmdTypeStart - spec.cmdBeamStart + 0.2)),
            );
            const beamSettleFade = 1.0 - smoothstep(spec.cmdTypeEnd + 0.1, spec.cmdTypeEnd + 0.8, t) * 0.78;

            const x1 = cachedSlot.x;
            const y1 = cachedSlot.y;
            const x2 = cachedRow.x;
            const y2 = cachedRow.y;
            const cx = (x1 + x2) * 0.5;
            const cy = Math.min(y1, y2) - 26;

            const curX =
              (1 - beamTravel) * (1 - beamTravel) * x1 +
              2 * (1 - beamTravel) * beamTravel * cx +
              beamTravel * beamTravel * x2;
            const curY =
              (1 - beamTravel) * (1 - beamTravel) * y1 +
              2 * (1 - beamTravel) * beamTravel * cy +
              beamTravel * beamTravel * y2;

            pathEl.setAttribute('d', `M ${x1.toFixed(1)} ${y1.toFixed(1)} Q ${cx.toFixed(1)} ${cy.toFixed(1)} ${curX.toFixed(1)} ${curY.toFixed(1)}`);
            pathEl.style.opacity = String(0.68 * beamSettleFade);
          }
        }
      }

      // Scene 8: Final CTA button appears cleanly once brand + Git commands finish
      if (ctaWrapRef.current) {
        const p = instant ? 1 : easeOutCubic(clamp01((t - 15.1) / 0.65));
        ctaWrapRef.current.style.opacity = String(p);
        ctaWrapRef.current.style.transform = `translate3d(0, ${(1 - p) * 14}px, 0)`;
        ctaWrapRef.current.style.pointerEvents = p > 0.45 ? 'auto' : 'none';
      }
    },
    [effectiveTier, reducedMotion, useLightweightScene, webglFailed],
  );

  // WebGL engine lifecycle (desktop-high and mobile-optimized)
  useEffect(() => {
    if (!useWebGLScene) return;
    const mountEl = canvasMountRef.current;
    if (!mountEl) return;

    let engine: PrismSceneEngine | null = null;
    try {
      engine = new PrismSceneEngine({
        container: mountEl,
        reducedMotion,
        tier: effectiveTier,
        onFrame: syncOverlayToFrame,
        onContextLost: () => setWebglFailed(true),
        onPerformanceDegrade: () => {
          setAutoDowngraded(true);
        },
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
  }, [effectiveTier, reducedMotion, syncOverlayToFrame, useWebGLScene]);

  // Lightweight compositor-only timeline driver when mobile-lightweight or WebGL fallback is active
  const [liteStage, setLiteStage] = useState<'clouds' | 'prism' | 'complete'>(() =>
    reducedMotion ? 'complete' : 'clouds',
  );
  const liteReplayTokenRef = useRef(0);

  useEffect(() => {
    if (!useLightweightScene) return;
    if (reducedMotion) {
      setLiteStage('complete');
      setIsComplete(true);
      return;
    }

    const token = ++liteReplayTokenRef.current;
    setLiteStage('clouds');
    setIsComplete(false);

    const tPrism = window.setTimeout(() => {
      if (liteReplayTokenRef.current === token) setLiteStage('prism');
    }, 650);

    const tComplete = window.setTimeout(() => {
      if (liteReplayTokenRef.current === token) {
        setLiteStage('complete');
        setIsComplete(true);
      }
    }, 2400);

    return () => {
      window.clearTimeout(tPrism);
      window.clearTimeout(tComplete);
    };
  }, [reducedMotion, useLightweightScene]);

  const handleSkip = useCallback(() => {
    if (useLightweightScene) {
      liteReplayTokenRef.current += 1;
      setLiteStage('complete');
      setIsComplete(true);
      return;
    }
    engineRef.current?.skipToEnd();
    setIsComplete(true);
  }, [useLightweightScene]);

  const handleReplay = useCallback(() => {
    setIsEntering(false);
    setIsComplete(false);
    if (useLightweightScene) {
      const token = ++liteReplayTokenRef.current;
      setLiteStage('clouds');
      window.setTimeout(() => {
        if (liteReplayTokenRef.current === token) setLiteStage('prism');
      }, 650);
      window.setTimeout(() => {
        if (liteReplayTokenRef.current === token) {
          setLiteStage('complete');
          setIsComplete(true);
        }
      }, 2400);
      return;
    }
    engineRef.current?.replay();
  }, [useLightweightScene]);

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
    }, 280);
  }, [destinationHref, isEntering, onGetStarted]);

  const showFinalOverlayImmediately =
    reducedMotion || (useLightweightScene && liteStage === 'complete') || webglFailed;
  const showLightweightRain = useLightweightScene && !reducedMotion && !isComplete;

  return (
    <main
      className="relative w-full h-[100dvh] min-h-[600px] overflow-hidden bg-[#060708] select-none"
      data-intro-mode={effectiveTier}
      aria-label="PRISM AI Introduction"
    >
      {/* WebGL Canvas (Desktop & Capable Mobile) OR Zero-Jank Lightweight SVG/CSS Scene */}
      {useWebGLScene ? (
        <div
          ref={canvasMountRef}
          className="absolute inset-0 w-full h-full"
          aria-hidden="true"
        />
      ) : (
        <LightweightMobileIntro
          stage={liteStage}
          animateRain={showLightweightRain}
          reducedMotion={reducedMotion}
        />
      )}

      {/* Always-accessible quick Get Started action so visitors never have to wait */}
      {!isComplete && (
        <div className="fixed top-4 right-4 sm:top-6 sm:right-6 z-40">
          <button
            type="button"
            onClick={handleGetStartedClick}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 min-h-[40px] rounded-full bg-zinc-950/75 border border-white/12 text-xs font-medium text-zinc-200 hover:text-white hover:border-white/25 transition-colors cursor-pointer whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-300"
          >
            <span>Get Started</span>
            <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
        </div>
      )}

      {/* Measured Charcoal Contrast Scrim Behind Lower Brand Lockup */}
      <div
        ref={scrimRef}
        className="pointer-events-none absolute inset-x-0 bottom-0 h-[48%] z-10"
        style={{
          opacity: showFinalOverlayImmediately ? 1 : 0,
          background:
            'linear-gradient(180deg, rgba(6, 7, 8, 0) 0%, rgba(6, 7, 8, 0.72) 50%, rgba(6, 7, 8, 0.94) 100%)',
        }}
        aria-hidden="true"
      />

      {/* Scene 7: Optical Light Beams Separating From PRISM AI Letters Into Git Commands (Desktop WebGL only) */}
      {useWebGLScene && effectiveTier === 'desktop-high' && (
        <svg
          className="pointer-events-none fixed inset-0 w-full h-full z-20"
          aria-hidden="true"
        >
          {SPECTRAL_LETTERS.map((spec, idx) => (
            <path
              key={`cmd-beam-${idx}`}
              ref={(node) => {
                beamPathRefs.current[idx] = node;
              }}
              fill="none"
              stroke={spec.hex}
              strokeWidth="1.35"
              strokeLinecap="round"
              style={{ opacity: 0 }}
            />
          ))}
        </svg>
      )}

      {/* Scene 6: Seven Spectral Letters Emerging From Their Exact Optical Rainbow Beams */}
      {useWebGLScene && !reducedMotion && (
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
              className="font-display fixed left-0 top-0 font-semibold leading-none tracking-[0.16em] will-change-transform"
              style={{
                opacity: 0,
                fontSize: 'clamp(2.35rem, 4.8vw, 4.35rem)',
                color: spec.textHex,
              }}
            >
              {spec.char}
            </span>
          ))}
        </div>
      )}

      {/* Scene 7: Developer Git Command Reveal (Right-aligned on Desktop, Centered Mid-band on Mobile) */}
      <aside
        ref={terminalWrapRef}
        className="pointer-events-none fixed z-30 left-1/2 -translate-x-1/2 top-[35%] w-[min(92vw,370px)] md:left-auto md:translate-x-0 md:right-[6%] lg:right-[8%] md:top-[18%] md:w-[410px] transition-opacity duration-500"
        style={{
          opacity: showFinalOverlayImmediately ? 1 : 0,
        }}
        aria-label="PRISM AI Developer Git Sequence"
      >
        <div className="rounded-xl bg-[#0c0d10]/86 border border-white/[0.09] px-4 py-3.5 sm:px-5 sm:py-4 shadow-[0_24px_60px_-20px_rgba(0,0,0,0.9)]">
          <div className="prism-spectrum-line h-[1.5px] w-full mb-3 opacity-80 rounded-full" aria-hidden="true" />
          <div className="font-mono-dev space-y-1.5 text-[11.5px] sm:text-[13px] leading-relaxed tracking-tight">
            {SPECTRAL_LETTERS.map((spec, idx) => (
              <div
                key={`git-cmd-${idx}`}
                ref={(node) => {
                  cmdRowRefs.current[idx] = node;
                }}
                className="flex items-center whitespace-nowrap overflow-hidden transition-opacity duration-300"
                style={{
                  opacity: showFinalOverlayImmediately ? 1 : 0,
                  color: spec.textHex,
                }}
              >
                <span
                  ref={(node) => {
                    cmdTextRefs.current[idx] = node;
                  }}
                >
                  {showFinalOverlayImmediately ? spec.gitCommand : ''}
                </span>
                <span
                  ref={(node) => {
                    cmdCursorRefs.current[idx] = node;
                  }}
                  className="prism-terminal-cursor"
                  style={{
                    display:
                      showFinalOverlayImmediately && idx === SPECTRAL_LETTERS.length - 1
                        ? 'inline-block'
                        : 'none',
                    backgroundColor: spec.textHex,
                  }}
                  aria-hidden="true"
                />
              </div>
            ))}
          </div>
        </div>
      </aside>

      {/* Scene 6 & 8: Semantic PRISM AI Brand Reveal & Primary CTA */}
      <section
        className="relative z-30 flex flex-col items-center justify-end w-full h-full px-6 pb-8 sm:pb-11 md:pb-12 pointer-events-none"
        aria-label="PRISM AI Brand Identity"
      >
        <div className="flex flex-col items-center text-center max-w-2xl w-full">
          <h1
            ref={brandWordmarkRef}
            className="font-display font-semibold tracking-[0.18em] leading-none prism-brand-wordmark transition-opacity duration-500"
            style={{
              opacity: showFinalOverlayImmediately ? 1 : 0,
              fontSize: 'clamp(2.35rem, 4.8vw, 4.35rem)',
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

          <p
            ref={taglineRef}
            className="font-display mt-3.5 sm:mt-4 text-xs sm:text-sm md:text-base font-medium tracking-[0.24em] text-zinc-200/90 [text-wrap:balance] transition-opacity duration-500"
            style={{
              opacity: showFinalOverlayImmediately ? 1 : 0,
            }}
          >
            ONE LIGHT. INFINITE POSSIBILITIES.
          </p>

          <div
            ref={ctaWrapRef}
            className="mt-6 sm:mt-7 w-full sm:w-auto flex justify-center transition-opacity duration-300"
            style={{
              opacity: showFinalOverlayImmediately ? 1 : 0,
              pointerEvents: showFinalOverlayImmediately ? 'auto' : 'none',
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
              className="px-3 py-2 min-h-[40px] text-xs font-medium tracking-wide text-zinc-400 hover:text-white transition-colors duration-150 cursor-pointer whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-300 rounded-md"
            >
              Skip intro
            </button>
          ) : (
            <button
              type="button"
              onClick={handleReplay}
              className="inline-flex items-center gap-1.5 px-3 py-2 min-h-[40px] text-xs font-medium tracking-wide text-zinc-400 hover:text-white transition-colors duration-150 cursor-pointer whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-300 rounded-md"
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

const LIGHTWEIGHT_DROPS = [
  { left: '14%', dur: '1.75s', delay: '0s' },
  { left: '31%', dur: '2.05s', delay: '0.35s' },
  { left: '52%', dur: '1.65s', delay: '0.18s' },
  { left: '68%', dur: '2.15s', delay: '0.52s' },
  { left: '84%', dur: '1.85s', delay: '0.25s' },
];

/**
 * Lightweight GPU-composited fallback intro for low-end mobile devices,
 * Save-Data/reduced-motion users, software WebGL environments, or runtime FPS downgrades.
 */
const LightweightMobileIntro: React.FC<{
  stage: 'clouds' | 'prism' | 'complete';
  animateRain: boolean;
  reducedMotion: boolean;
}> = ({ stage, animateRain, reducedMotion }) => {
  const showPrism = stage === 'prism' || stage === 'complete';
  const showSpectrum = stage === 'complete';

  return (
    <div
      className="absolute inset-0 w-full h-full overflow-hidden"
      style={{
        background:
          'radial-gradient(ellipse 110% 55% at 50% 8%, rgba(56, 62, 72, 0.42) 0%, rgba(15, 17, 21, 0.86) 45%, #060708 100%)',
      }}
      aria-hidden="true"
    >
      {/* Subtle monochrome overcast cloud bands (pure CSS gradients, no expensive blur filter) */}
      <div
        className="pointer-events-none absolute inset-x-0 top-0 h-[44%]"
        style={{
          background:
            'radial-gradient(circle at 24% 28%, rgba(82, 88, 98, 0.24), transparent 60%), radial-gradient(circle at 76% 24%, rgba(68, 74, 84, 0.22), transparent 58%)',
        }}
      />

      {/* Minimal compositor-only falling raindrops while intro plays */}
      {animateRain && !reducedMotion && (
        <div className="pointer-events-none absolute inset-0 overflow-hidden">
          {LIGHTWEIGHT_DROPS.map((drop, i) => (
            <span
              key={i}
              className="prism-mobile-drop absolute top-0 w-[1.5px] h-9 rounded-full bg-gradient-to-b from-transparent via-zinc-300/60 to-zinc-100/80"
              style={
                {
                  left: drop.left,
                  '--drop-dur': drop.dur,
                  '--drop-delay': drop.delay,
                } as React.CSSProperties
              }
            />
          ))}
        </div>
      )}

      {/* Droplet -> Triangular Optical Prism -> Seven-Colour Dispersion */}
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
            <stop offset="0%" stopColor="#e4e4e7" stopOpacity="0.24" />
            <stop offset="55%" stopColor="#09090b" stopOpacity="0.32" />
            <stop offset="100%" stopColor="#d4d4d8" stopOpacity="0.22" />
          </linearGradient>
        </defs>

        {/* Central water droplet prior to prism crystallization */}
        <path
          d="M720,175 C746,216 762,244 762,268 A42,42 0 1 1 678,268 C678,244 694,216 720,175 Z"
          fill="rgba(228, 228, 231, 0.22)"
          stroke="rgba(244, 244, 245, 0.72)"
          strokeWidth="2"
          style={{
            opacity: showPrism ? 0 : 1,
            transition: reducedMotion ? 'none' : 'opacity 420ms ease-out',
          }}
        />

        {/* White beam entering prism */}
        <line
          x1="0"
          y1="380"
          x2="430"
          y2="292"
          stroke="url(#fbWhiteBeam)"
          strokeWidth="8"
          style={{
            opacity: showSpectrum ? 1 : 0,
            transition: reducedMotion ? 'none' : 'opacity 450ms ease-out',
          }}
        />

        {/* Seven spectral dispersion beams */}
        {SPECTRAL_LETTERS.map((spec, idx) => {
          const startY = 266 + idx * 10;
          const endY = 148 + idx * 46;
          return (
            <line
              key={spec.colorName}
              x1="548"
              y1={startY}
              x2="1180"
              y2={endY}
              stroke={spec.hex}
              strokeOpacity={showSpectrum ? 0.68 : 0}
              strokeWidth="12"
              style={{
                transition: reducedMotion
                  ? 'none'
                  : `stroke-opacity 420ms ease-out ${idx * 45}ms`,
              }}
            />
          );
        })}

        {/* Optical triangular glass prism */}
        <g
          style={{
            opacity: showPrism ? 1 : 0,
            transformOrigin: '490px 300px',
            transform: showPrism ? 'scale(1)' : 'scale(0.84)',
            transition: reducedMotion
              ? 'none'
              : 'opacity 480ms ease-out, transform 520ms cubic-bezier(0.16, 1, 0.3, 1)',
          }}
        >
          <polygon
            points="490,170 374,376 606,376"
            fill="url(#fbPrismFill)"
            stroke="rgba(244, 244, 245, 0.85)"
            strokeWidth="2"
          />
          <line
            x1="425"
            y1="292"
            x2="548"
            y2="290"
            stroke="#ffffff"
            strokeOpacity={showSpectrum ? 0.72 : 0}
            strokeWidth="4.5"
          />
        </g>
      </svg>
    </div>
  );
};
