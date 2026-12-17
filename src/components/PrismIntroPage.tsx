// FROZEN BY ADMIN PRIYATHAM - DO NOT EDIT WITHOUT ADMIN PROMPT
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowRight, RotateCcw } from 'lucide-react';
import {
  IntroQualityTier,
  SPECTRAL_LETTERS,
  SceneHUDFrame,
  TIMELINE,
  clamp01,
  detectIntroQualityProfile,
  easeInOutQuart,
  easeOutCubic,
  smoothstep,
} from '../prism/constants';
import type { PrismSceneEngine } from '../prism/PrismSceneEngine';

export interface PrismIntroPageProps {
  onGetStarted?: () => void;
  destinationHref?: string;
}

interface CachedPoint {
  x: number;
  y: number;
}

export const PrismIntroPage: React.FC<PrismIntroPageProps> = ({
  onGetStarted,
  destinationHref,
}) => {
  const canvasMountRef = useRef<HTMLDivElement | null>(null);
  const engineRef = useRef<PrismSceneEngine | null>(null);

  // Direct DOM refs for zero-overhead compositor updates
  const flyingLetterRefs = useRef<(HTMLSpanElement | null)[]>([]);
  const targetSlotRefs = useRef<(HTMLSpanElement | null)[]>([]);
  const brandWordmarkRef = useRef<HTMLHeadingElement | null>(null);
  const taglineRef = useRef<HTMLParagraphElement | null>(null);
  const ctaWrapRef = useRef<HTMLDivElement | null>(null);
  const scrimRef = useRef<HTMLDivElement | null>(null);

  // Cached bounding coordinates (prevents 14x/frame synchronous layout reflow!)
  const cachedSlotCentersRef = useRef<(CachedPoint | null)[]>([]);
  const cachedRowAnchorsRef = useRef<(CachedPoint | null)[]>([]);
  const lastMeasureSizeRef = useRef<string>('');

  // Scene 7: Git Command Reveal DOM refs
  const terminalWrapRef = useRef<HTMLDivElement | null>(null);
  const cmdRowRefs = useRef<(HTMLDivElement | null)[]>([]);
  const cmdTextRefs = useRef<(HTMLSpanElement | null)[]>([]);
  const cmdCursorRefs = useRef<(HTMLSpanElement | null)[]>([]);
  const beamPathRefs = useRef<(SVGPathElement | null)[]>([]);
  const lastBeamPathsRef = useRef<string[]>([]);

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

  // Measure target letter slots & git row positions ONCE per viewport size instead of every frame
  const refreshCachedLayoutCoords = useCallback(() => {
    const key = `${window.innerWidth}x${window.innerHeight}`;
    lastMeasureSizeRef.current = key;

    for (let i = 0; i < SPECTRAL_LETTERS.length; i++) {
      const slot = targetSlotRefs.current[i];
      if (slot) {
        const r = slot.getBoundingClientRect();
        cachedSlotCentersRef.current[i] = {
          x: r.left + r.width * 0.5,
          y: r.top + r.height * 0.5,
        };
      }
      const row = cmdRowRefs.current[i];
      if (row) {
        const r = row.getBoundingClientRect();
        cachedRowAnchorsRef.current[i] = {
          x: r.left - 8,
          y: r.top + r.height * 0.5,
        };
      }
    }
  }, []);

  useEffect(() => {
    refreshCachedLayoutCoords();
    window.addEventListener('resize', refreshCachedLayoutCoords, { passive: true });
    return () => window.removeEventListener('resize', refreshCachedLayoutCoords);
  }, [refreshCachedLayoutCoords]);

  const syncOverlayToFrame = useCallback(
    (frame: SceneHUDFrame) => {
      const t = frame.time;
      const instant = qualityTier === 'reduced' || qualityTier === 'lightweight';
      const isOptimized = qualityTier === 'optimized';

      const curKey = `${window.innerWidth}x${window.innerHeight}`;
      if (lastMeasureSizeRef.current !== curKey) {
        refreshCachedLayoutCoords();
      }

      const nowComplete = t >= TIMELINE.COMPLETE;
      setIsComplete((prev) => (prev !== nowComplete ? nowComplete : prev));

      if (scrimRef.current) {
        const scrimOpacity = instant ? 1 : smoothstep(7.2, 9.6, t);
        scrimRef.current.style.opacity = String(scrimOpacity);
      }

      const unifyProgress = instant
        ? 1
        : smoothstep(TIMELINE.UNIFY_START, TIMELINE.BRAND_READY, t);

      for (let i = 0; i < SPECTRAL_LETTERS.length; i++) {
        const el = flyingLetterRefs.current[i];
        if (!el) continue;

        const spec = SPECTRAL_LETTERS[i];
        const track = frame.beamTracks[i];

        if (instant || t < spec.emergeStart || unifyProgress >= 0.995) {
          if (el.style.opacity !== '0') el.style.opacity = '0';
          continue;
        }

        const cachedSlot = cachedSlotCentersRef.current[i];
        if (!cachedSlot) continue;

        const totalDur = spec.settleEnd - spec.emergeStart;
        const p = clamp01((t - spec.emergeStart) / totalDur);

        const targetX = cachedSlot.x;
        const targetY = cachedSlot.y;

        let curX: number;
        let curY: number;
        let curScale: number;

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
        el.style.opacity = opacity.toFixed(3);
        el.style.transform = `translate3d(${curX.toFixed(1)}px, ${curY.toFixed(1)}px, 0) translate(-50%, -50%) scale(${curScale.toFixed(3)})`;

        // Skip expensive per-frame CSS blur/shadow repaints on mobile optimized mode
        if (!isOptimized) {
          const focusBlur = (1.0 - smoothstep(0.0, 0.42, p)) * 6.5;
          const glowStrength = (1.0 - smoothstep(0.62, 1.0, p)) * 18 + 6;
          el.style.filter = focusBlur > 0.15 ? `blur(${focusBlur.toFixed(1)}px)` : 'none';
          el.style.textShadow = `0 0 ${glowStrength.toFixed(0)}px ${spec.hex}, 0 2px 18px rgba(0, 0, 0, 0.75)`;
        }
      }

      if (brandWordmarkRef.current) {
        brandWordmarkRef.current.style.opacity = String(unifyProgress);
        const wordScale = 0.965 + unifyProgress * 0.035;
        brandWordmarkRef.current.style.transform = `scale(${wordScale.toFixed(4)})`;
      }

      if (taglineRef.current) {
        const p = instant ? 1 : easeOutCubic(clamp01((t - 11.15) / 0.95));
        taglineRef.current.style.opacity = String(p);
        taglineRef.current.style.transform = `translate3d(0, ${((1 - p) * 10).toFixed(1)}px, 0)`;
      }

      const terminalReveal = instant
        ? 1
        : smoothstep(TIMELINE.SCENE7_START - 0.15, TIMELINE.SCENE7_START + 0.4, t);
      if (terminalWrapRef.current) {
        terminalWrapRef.current.style.opacity = String(terminalReveal);
        terminalWrapRef.current.style.transform = `translate3d(0, ${((1 - terminalReveal) * 10).toFixed(1)}px, 0)`;
      }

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
          const nextDisplay = activeCursorIndex === i ? 'inline-block' : 'none';
          if (cursorEl.style.display !== nextDisplay) {
            cursorEl.style.display = nextDisplay;
          }
        }

        if (pathEl && rowEl) {
          if (instant || t < spec.cmdBeamStart) {
            if (pathEl.style.opacity !== '0') pathEl.style.opacity = '0';
          } else {
            const slotCoord = cachedSlotCentersRef.current[i];
            const rowCoord = cachedRowAnchorsRef.current[i];
            if (!slotCoord || !rowCoord) continue;

            const beamTravel = easeOutCubic(
              clamp01((t - spec.cmdBeamStart) / (spec.cmdTypeStart - spec.cmdBeamStart + 0.2)),
            );
            const beamSettleFade =
              1.0 - smoothstep(spec.cmdTypeEnd + 0.1, spec.cmdTypeEnd + 0.8, t) * 0.78;

            const x1 = slotCoord.x;
            const y1 = slotCoord.y - 12;
            const x2 = rowCoord.x;
            const y2 = rowCoord.y;
            const cx = (x1 + x2) * 0.5;
            const cy = Math.min(y1, y2) - (frame.isMobile ? 16 : 26);

            const curX =
              (1 - beamTravel) * (1 - beamTravel) * x1 +
              2 * (1 - beamTravel) * beamTravel * cx +
              beamTravel * beamTravel * x2;
            const curY =
              (1 - beamTravel) * (1 - beamTravel) * y1 +
              2 * (1 - beamTravel) * beamTravel * cy +
              beamTravel * beamTravel * y2;

            const dStr = `M ${x1.toFixed(1)} ${y1.toFixed(1)} Q ${cx.toFixed(1)} ${cy.toFixed(1)} ${curX.toFixed(1)} ${curY.toFixed(1)}`;
            if (lastBeamPathsRef.current[i] !== dStr) {
              lastBeamPathsRef.current[i] = dStr;
              pathEl.setAttribute('d', dStr);
            }
            pathEl.style.opacity = (0.68 * beamSettleFade).toFixed(3);
          }
        }
      }

      if (ctaWrapRef.current) {
        const p = instant ? 1 : easeOutCubic(clamp01((t - 15.1) / 0.65));
        ctaWrapRef.current.style.opacity = String(p);
        ctaWrapRef.current.style.transform = `translate3d(0, ${((1 - p) * 14).toFixed(1)}px, 0)`;
        ctaWrapRef.current.style.pointerEvents = p > 0.45 ? 'auto' : 'none';
      }
    },
    [qualityTier, refreshCachedLayoutCoords],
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

  const showStaticOverlay = reducedMotion || isLightweight;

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
        className="pointer-events-none absolute inset-x-0 bottom-0 h-[48%] z-10"
        style={{
          opacity: showStaticOverlay ? 1 : 0,
          background:
            'linear-gradient(180deg, rgba(6, 7, 8, 0) 0%, rgba(6, 7, 8, 0.72) 50%, rgba(6, 7, 8, 0.94) 100%)',
        }}
        aria-hidden="true"
      />

      {/* Scene 7: Optical Light Beams Separating From PRISM AI Letters Into Git Commands */}
      {useWebGL && (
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
      {useWebGL && (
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

      {/* Scene 7: Developer Git Command Reveal */}
      <aside
        ref={terminalWrapRef}
        className="pointer-events-none fixed z-30 left-1/2 -translate-x-1/2 top-[34%] w-[min(92vw,370px)] md:left-auto md:translate-x-0 md:right-[6%] lg:right-[8%] md:top-[18%] md:w-[410px] transition-opacity duration-500"
        style={{
          opacity: reducedMotion || (isLightweight && liteStage === 'complete') ? 1 : showStaticOverlay ? 0 : 0,
        }}
        aria-label="PRISM AI Developer Git Sequence"
      >
        <div className="rounded-xl bg-[#0c0d10]/88 border border-white/[0.09] px-4 py-3.5 sm:px-5 sm:py-4 shadow-[0_24px_60px_-20px_rgba(0,0,0,0.9)]">
          <div className="prism-spectrum-line h-[1.5px] w-full mb-3 opacity-80 rounded-full" aria-hidden="true" />
          <div className="font-mono-dev space-y-1.5 text-[11.5px] sm:text-[13px] leading-relaxed tracking-tight">
            {SPECTRAL_LETTERS.map((spec, idx) => (
              <div
                key={`git-cmd-${idx}`}
                ref={(node) => {
                  cmdRowRefs.current[idx] = node;
                }}
                className="flex items-center whitespace-nowrap overflow-hidden"
                style={{
                  opacity: showStaticOverlay ? 1 : 0,
                  color: spec.textHex,
                }}
              >
                <span
                  ref={(node) => {
                    cmdTextRefs.current[idx] = node;
                  }}
                >
                  {showStaticOverlay ? spec.gitCommand : ''}
                </span>
                <span
                  ref={(node) => {
                    cmdCursorRefs.current[idx] = node;
                  }}
                  className="prism-terminal-cursor"
                  style={{
                    display:
                      showStaticOverlay && idx === SPECTRAL_LETTERS.length - 1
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
              opacity:
                reducedMotion || (isLightweight && liteStage !== 'storm') ? 1 : 0,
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
              opacity:
                reducedMotion || (isLightweight && liteStage === 'complete') ? 1 : 0,
            }}
          >
            ONE LIGHT. INFINITE POSSIBILITIES.
          </p>

          <div
            ref={ctaWrapRef}
            className="mt-6 sm:mt-7 w-full sm:w-auto flex justify-center transition-opacity duration-500"
            style={{
              opacity:
                reducedMotion || (isLightweight && liteStage === 'complete') ? 1 : 0,
              pointerEvents:
                reducedMotion || (isLightweight && liteStage === 'complete') ? 'auto' : 'none',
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
      {/* Subtle rain streaks ONLY during initial storm beat; unmounted after completion */}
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
            {SPECTRAL_LETTERS.map((spec, idx) => {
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

        {SPECTRAL_LETTERS.map((spec, idx) => {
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
