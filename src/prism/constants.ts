export interface SpectralLetterSpec {
  readonly index: number;
  readonly char: string;
  readonly colorName: string;
  /** Physical optical spectrum beam color */
  readonly hex: string;
  /** High-legibility WCAG AA monospace color on black/charcoal background */
  readonly textHex: string;
  readonly rgb: readonly [number, number, number];
  /** Angle in degrees for desktop rainbow fan (top = red, bottom = violet) */
  readonly desktopAngleDeg: number;
  /** Angle in degrees for mobile fan */
  readonly mobileAngleDeg: number;
  /** Offset along the crystal right exit face (-1 = lower, +1 = upper) */
  readonly exitOffset: number;
  /** Start time (seconds) when this letter emerges from its spectral beam (Scene 6) */
  readonly emergeStart: number;
  /** End time (seconds) when this letter settles into PRISM AI */
  readonly settleEnd: number;
  /** Exact Scene 7 Git developer command mapped 1:1 to this spectral beam */
  readonly gitCommand: string;
  /** Start time (seconds) when the beam detaches toward this Git command line */
  readonly cmdBeamStart: number;
  /** Start time (seconds) when sequential typing begins for this command */
  readonly cmdTypeStart: number;
  /** End time (seconds) when sequential typing finishes for this command */
  readonly cmdTypeEnd: number;
}

/**
 * Tight, crisp 15.8-second cinematic sequence:
 * - Short, snappy starting scenes (0.0 - 6.4s):
 *   Scene 1 (0.0 - 1.3s): Storm clouds + identical falling water droplets.
 *   Scene 2 (1.3 - 2.5s): Camera tracks one raindrop from the identical field.
 *   Scene 3 (2.5 - 3.7s): Smooth macro zoom through the transparent water surface.
 *   Scene 4 (3.7 - 5.6s): Continuous single-mesh water-to-glass prism morph.
 *   Scene 5 (5.6 - 6.5s): Pure white beam enters left face & splits into 7 colours.
 * - Slow, graceful PRISM AI letter reveal (6.45 - 11.7s):
 *   Scene 6: Each of the 7 spectral letters glides slowly & smoothly along its beam
 *            (0.38s stagger, 2.05s travel) before unifying into PRISM AI.
 * - Clean Git command reveal & CTA (11.8 - 15.8s):
 *   Scene 7 & 8: 7 Git commands type out cleanly -> GET STARTED -> button.
 */
export const TIMELINE = {
  SCENE1_START: 0.0,
  SCENE1_END: 1.3,
  SCENE2_START: 1.3,
  SCENE2_END: 2.5,
  SCENE3_START: 2.5,
  ENTRY_PEAK: 3.25,
  SCENE3_END: 3.75,
  SCENE4_START: 3.75,
  SCENE4_END: 5.6,
  SCENE5_START: 5.6,
  WHITE_BEAM_HIT: 6.05,
  RAINBOW_START: 6.18,
  SCENE5_END: 6.8,
  SCENE6_START: 6.45,
  UNIFY_START: 10.65,
  BRAND_READY: 11.65,
  SCENE7_START: 11.8,
  COMPLETE: 15.8,
} as const;

/**
 * Exactly seven spectral letters and seven Git commands in strict PRISMAI order:
 * P – Red     -> $ git init
 * R – Orange  -> $ git add .
 * I – Yellow  -> $ git commit -m "Initial commit"
 * S – Green   -> $ git branch
 * M – Blue    -> $ git checkout main
 * A – Indigo  -> $ git pull origin main
 * I – Violet  -> $ git push origin main
 */
export const SPECTRAL_LETTERS: readonly SpectralLetterSpec[] = [
  {
    index: 0,
    char: 'P',
    colorName: 'Red',
    hex: '#EF4444',
    textHex: '#F87171',
    rgb: [0.96, 0.17, 0.17],
    desktopAngleDeg: 14.5,
    mobileAngleDeg: -14.0,
    exitOffset: 0.3,
    emergeStart: 6.45,
    settleEnd: 8.5,
    gitCommand: '$ git init',
    cmdBeamStart: 11.85,
    cmdTypeStart: 12.0,
    cmdTypeEnd: 12.35,
  },
  {
    index: 1,
    char: 'R',
    colorName: 'Orange',
    hex: '#F97316',
    textHex: '#FB923C',
    rgb: [0.98, 0.45, 0.09],
    desktopAngleDeg: 9.7,
    mobileAngleDeg: -22.0,
    exitOffset: 0.2,
    emergeStart: 6.83,
    settleEnd: 8.88,
    gitCommand: '$ git add .',
    cmdBeamStart: 12.36,
    cmdTypeStart: 12.48,
    cmdTypeEnd: 12.82,
  },
  {
    index: 2,
    char: 'I',
    colorName: 'Yellow',
    hex: '#EAB308',
    textHex: '#FACC15',
    rgb: [0.98, 0.78, 0.1],
    desktopAngleDeg: 4.9,
    mobileAngleDeg: -30.0,
    exitOffset: 0.1,
    emergeStart: 7.21,
    settleEnd: 9.26,
    gitCommand: '$ git commit -m "Initial commit"',
    cmdBeamStart: 12.84,
    cmdTypeStart: 12.96,
    cmdTypeEnd: 13.52,
  },
  {
    index: 3,
    char: 'S',
    colorName: 'Green',
    hex: '#22C55E',
    textHex: '#4ADE80',
    rgb: [0.14, 0.82, 0.38],
    desktopAngleDeg: 0.1,
    mobileAngleDeg: -38.0,
    exitOffset: 0.0,
    emergeStart: 7.59,
    settleEnd: 9.64,
    gitCommand: '$ git branch',
    cmdBeamStart: 13.54,
    cmdTypeStart: 13.66,
    cmdTypeEnd: 13.98,
  },
  {
    index: 4,
    char: 'M',
    colorName: 'Blue',
    hex: '#3B82F6',
    textHex: '#60A5FA',
    rgb: [0.18, 0.56, 0.98],
    desktopAngleDeg: -4.7,
    mobileAngleDeg: -46.0,
    exitOffset: -0.1,
    emergeStart: 7.97,
    settleEnd: 10.02,
    gitCommand: '$ git checkout main',
    cmdBeamStart: 14.0,
    cmdTypeStart: 14.12,
    cmdTypeEnd: 14.48,
  },
  {
    index: 5,
    char: 'A',
    colorName: 'Indigo',
    hex: '#6366F1',
    textHex: '#818CF8',
    rgb: [0.39, 0.37, 0.96],
    desktopAngleDeg: -9.5,
    mobileAngleDeg: -54.0,
    exitOffset: -0.2,
    emergeStart: 8.35,
    settleEnd: 10.4,
    gitCommand: '$ git pull origin main',
    cmdBeamStart: 14.5,
    cmdTypeStart: 14.62,
    cmdTypeEnd: 14.98,
  },
  {
    index: 6,
    char: 'I',
    colorName: 'Violet',
    hex: '#A855F7',
    textHex: '#C084FC',
    rgb: [0.66, 0.31, 0.97],
    desktopAngleDeg: -14.3,
    mobileAngleDeg: -62.0,
    exitOffset: -0.3,
    emergeStart: 8.73,
    settleEnd: 10.78,
    gitCommand: '$ git push origin main',
    cmdBeamStart: 15.0,
    cmdTypeStart: 15.12,
    cmdTypeEnd: 15.5,
  },
] as const;

export interface BeamScreenTrack {
  startX: number;
  startY: number;
  midX: number;
  midY: number;
  farX: number;
  farY: number;
}

export interface SceneHUDFrame {
  time: number;
  isComplete: boolean;
  isMobile: boolean;
  beamTracks: BeamScreenTrack[];
  prismScreenX: number;
  prismScreenY: number;
}

export function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

export function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

export function smootherstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * t * (t * (t * 6 - 15) + 10);
}

export function easeOutCubic(t: number): number {
  const c = clamp01(t);
  return 1 - Math.pow(1 - c, 3);
}

export function easeInOutCubic(t: number): number {
  const c = clamp01(t);
  return c < 0.5 ? 4 * c * c * c : 1 - Math.pow(-2 * c + 2, 3) / 2;
}

export function easeInOutQuart(t: number): number {
  const c = clamp01(t);
  return c < 0.5 ? 8 * c * c * c * c : 1 - Math.pow(-2 * c + 2, 4) / 2;
}

export type IntroQualityTier = 'high' | 'optimized' | 'lightweight' | 'reduced';

export interface IntroQualityProfile {
  tier: IntroQualityTier;
  isMobile: boolean;
  reducedMotion: boolean;
  webglSupported: boolean;
  reason: string;
}

export function isWebGLSupportedFast(): boolean {
  if (typeof document === 'undefined') return false;
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
    if (!gl) return false;
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return true;
  } catch {
    return false;
  }
}

export function detectIntroQualityProfile(): IntroQualityProfile {
  if (typeof window === 'undefined') {
    return {
      tier: 'reduced',
      isMobile: false,
      reducedMotion: true,
      webglSupported: false,
      reason: 'ssr',
    };
  }

  const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
  const coarsePointer = window.matchMedia?.('(pointer: coarse)').matches ?? false;
  const isMobile = coarsePointer || window.innerWidth < 768;

  if (reducedMotion) {
    return {
      tier: 'reduced',
      isMobile,
      reducedMotion: true,
      webglSupported: false,
      reason: 'prefers-reduced-motion',
    };
  }

  const webglSupported = isWebGLSupportedFast();
  if (!webglSupported) {
    return {
      tier: 'lightweight',
      isMobile,
      reducedMotion: false,
      webglSupported: false,
      reason: 'webgl-unavailable',
    };
  }

  const nav = navigator as Navigator & {
    deviceMemory?: number;
    connection?: { saveData?: boolean; effectiveType?: string };
  };

  if (nav.connection?.saveData) {
    return {
      tier: 'lightweight',
      isMobile,
      reducedMotion: false,
      webglSupported: true,
      reason: 'save-data',
    };
  }

  const mem = typeof nav.deviceMemory === 'number' ? nav.deviceMemory : undefined;
  const cores = typeof nav.hardwareConcurrency === 'number' ? nav.hardwareConcurrency : undefined;

  if (isMobile) {
    if ((mem !== undefined && mem <= 2) || (cores !== undefined && cores <= 2)) {
      return {
        tier: 'lightweight',
        isMobile: true,
        reducedMotion: false,
        webglSupported: true,
        reason: 'low-end-mobile-hardware',
      };
    }
    return {
      tier: 'optimized',
      isMobile: true,
      reducedMotion: false,
      webglSupported: true,
      reason: 'mobile-optimized-webgl',
    };
  }

  if (mem !== undefined && mem <= 2) {
    return {
      tier: 'optimized',
      isMobile: false,
      reducedMotion: false,
      webglSupported: true,
      reason: 'low-memory-desktop',
    };
  }

  return {
    tier: 'high',
    isMobile: false,
    reducedMotion: false,
    webglSupported: true,
    reason: 'desktop-high',
  };
}

