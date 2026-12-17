export interface NormalizedStrokePoint {
  readonly x: number;
  readonly y: number;
}

export type NormalizedLetterPath = readonly (readonly NormalizedStrokePoint[])[];

export interface SpectralLetterSpec {
  readonly index: number;
  readonly char: string;
  readonly colorName: string;
  /** Physical optical spectrum beam color */
  readonly hex: string;
  /** High-legibility WCAG AA color on dark obsidian background */
  readonly textHex: string;
  readonly rgb: readonly [number, number, number];
  /** 0-255 RGB tuple for smooth spectral -> stabilized logo transitions */
  readonly rgb255: readonly [number, number, number];
  /** Angle in degrees for desktop rainbow fan (top = red, bottom = violet) */
  readonly desktopAngleDeg: number;
  /** Angle in degrees for mobile fan */
  readonly mobileAngleDeg: number;
  /** Offset along the crystal right exit face (-1 = lower, +1 = upper) */
  readonly exitOffset: number;
  /** Stage 2: particle emergence window (seconds) */
  readonly particleStart: number;
  readonly particleEnd: number;
  /** Stage 3: particle convergence & letter materialization window (seconds) */
  readonly formStart: number;
  readonly formEnd: number;
  /** Stage 4: precision rainbow light-pen writing window (seconds) */
  readonly writeStart: number;
  readonly writeEnd: number;
  /** Normalized [0..1] geometric vector strokes matching sans-serif typography */
  readonly strokes: NormalizedLetterPath;
}

export interface GitCommandSpec {
  readonly index: number;
  readonly command: string;
  readonly accentHex: string;
  readonly rowStart: number;
  readonly typeStart: number;
  readonly typeEnd: number;
}

/**
 * Continuous ~11.35-second cinematic sequence:
 * - Stage 1 (0.0 - 6.75s): Preserved storm, raindrop tracking, macro entry, water->prism morph & white beam dispersion.
 * - Stage 2 (6.55 - 7.45s): Luminous particles emerge from the prism and travel organically along the 7 beams (~0.9s).
 * - Stage 3 (7.35 - 8.70s): Particles converge around exact final logo slots; luminous outlines appear then fill with spectral light (~1.35s).
 * - Stage 4 (8.55 - 9.95s): Rainbow beams act as precision light pens sweeping and engraving each letter of PRISM AI (~1.4s).
 * - Stage 5 (9.85 - 11.35s): Rainbow glow settles into crisp glass-white PRISM AI typography with controlled spectral rim + CTA (~0.8s settle).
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

  // Concept A: Light Particles Emerge (0.6 - 1.0s)
  PARTICLES_EMERGE_START: 6.55,
  PARTICLES_EMERGE_END: 7.45,

  // Concept B: Letters Grow From Light (1.0 - 1.5s)
  LETTERS_FORM_START: 7.35,
  LETTERS_OUTLINE_START: 7.62,
  LETTERS_FILL_START: 8.02,
  LETTERS_FORM_END: 8.7,

  // Concept C: Rainbow Light Writes the Logo (1.0 - 1.5s)
  LIGHT_WRITE_START: 8.55,
  LIGHT_WRITE_END: 9.95,

  // Stage 5: Final Logo Stabilization (0.5 - 0.8s)
  LOGO_STABILIZE_START: 9.85,
  LOGO_STABILIZE_END: 10.65,
  TAGLINE_START: 10.15,
  SUBTITLE_START: 10.45,
  CTA_REVEAL_START: 10.65,
  COMPLETE: 11.35,
} as const;

const STROKE_P: NormalizedLetterPath = [
  [
    { x: 0.2, y: 0.88 },
    { x: 0.2, y: 0.14 },
  ],
  [
    { x: 0.2, y: 0.14 },
    { x: 0.58, y: 0.14 },
    { x: 0.78, y: 0.22 },
    { x: 0.8, y: 0.35 },
    { x: 0.74, y: 0.46 },
    { x: 0.56, y: 0.52 },
    { x: 0.2, y: 0.52 },
  ],
];

const STROKE_R: NormalizedLetterPath = [
  [
    { x: 0.2, y: 0.88 },
    { x: 0.2, y: 0.14 },
  ],
  [
    { x: 0.2, y: 0.14 },
    { x: 0.58, y: 0.14 },
    { x: 0.77, y: 0.22 },
    { x: 0.79, y: 0.34 },
    { x: 0.72, y: 0.45 },
    { x: 0.55, y: 0.51 },
    { x: 0.2, y: 0.51 },
  ],
  [
    { x: 0.5, y: 0.51 },
    { x: 0.82, y: 0.88 },
  ],
];

const STROKE_I: NormalizedLetterPath = [
  [
    { x: 0.5, y: 0.14 },
    { x: 0.5, y: 0.88 },
  ],
];

const STROKE_S: NormalizedLetterPath = [
  [
    { x: 0.79, y: 0.23 },
    { x: 0.65, y: 0.14 },
    { x: 0.42, y: 0.13 },
    { x: 0.24, y: 0.21 },
    { x: 0.22, y: 0.35 },
    { x: 0.36, y: 0.46 },
    { x: 0.64, y: 0.54 },
    { x: 0.8, y: 0.66 },
    { x: 0.78, y: 0.8 },
    { x: 0.58, y: 0.88 },
    { x: 0.34, y: 0.87 },
    { x: 0.19, y: 0.78 },
  ],
];

const STROKE_M: NormalizedLetterPath = [
  [
    { x: 0.14, y: 0.88 },
    { x: 0.17, y: 0.14 },
    { x: 0.5, y: 0.66 },
    { x: 0.83, y: 0.14 },
    { x: 0.86, y: 0.88 },
  ],
];

const STROKE_A: NormalizedLetterPath = [
  [
    { x: 0.14, y: 0.88 },
    { x: 0.5, y: 0.14 },
    { x: 0.86, y: 0.88 },
  ],
  [
    { x: 0.27, y: 0.62 },
    { x: 0.73, y: 0.62 },
  ],
];

/**
 * Exact VIBGYOR letter-to-colour mapping in PRISM AI order:
 * P — Violet, R — Indigo, I — Blue, S — Green, M — Yellow, A — Orange, I — Red
 */
export const SPECTRAL_LETTERS: readonly SpectralLetterSpec[] = [
  {
    index: 0,
    char: 'P',
    colorName: 'Violet',
    hex: '#A855F7',
    textHex: '#C084FC',
    rgb: [0.66, 0.31, 0.97],
    rgb255: [192, 132, 252],
    desktopAngleDeg: -14.3,
    mobileAngleDeg: -62.0,
    exitOffset: -0.3,
    particleStart: 6.55,
    particleEnd: 7.25,
    formStart: 7.35,
    formEnd: 8.32,
    writeStart: 8.55,
    writeEnd: 9.15,
    strokes: STROKE_P,
  },
  {
    index: 1,
    char: 'R',
    colorName: 'Indigo',
    hex: '#6366F1',
    textHex: '#818CF8',
    rgb: [0.39, 0.37, 0.96],
    rgb255: [129, 140, 248],
    desktopAngleDeg: -9.5,
    mobileAngleDeg: -54.0,
    exitOffset: -0.2,
    particleStart: 6.59,
    particleEnd: 7.29,
    formStart: 7.41,
    formEnd: 8.38,
    writeStart: 8.68,
    writeEnd: 9.28,
    strokes: STROKE_R,
  },
  {
    index: 2,
    char: 'I',
    colorName: 'Blue',
    hex: '#3B82F6',
    textHex: '#60A5FA',
    rgb: [0.18, 0.56, 0.98],
    rgb255: [96, 165, 250],
    desktopAngleDeg: -4.7,
    mobileAngleDeg: -46.0,
    exitOffset: -0.1,
    particleStart: 6.63,
    particleEnd: 7.33,
    formStart: 7.47,
    formEnd: 8.44,
    writeStart: 8.81,
    writeEnd: 9.38,
    strokes: STROKE_I,
  },
  {
    index: 3,
    char: 'S',
    colorName: 'Green',
    hex: '#22C55E',
    textHex: '#4ADE80',
    rgb: [0.14, 0.82, 0.38],
    rgb255: [74, 222, 128],
    desktopAngleDeg: 0.1,
    mobileAngleDeg: -38.0,
    exitOffset: 0.0,
    particleStart: 6.67,
    particleEnd: 7.37,
    formStart: 7.53,
    formEnd: 8.5,
    writeStart: 8.94,
    writeEnd: 9.54,
    strokes: STROKE_S,
  },
  {
    index: 4,
    char: 'M',
    colorName: 'Yellow',
    hex: '#EAB308',
    textHex: '#FACC15',
    rgb: [0.98, 0.78, 0.1],
    rgb255: [250, 204, 21],
    desktopAngleDeg: 4.9,
    mobileAngleDeg: -30.0,
    exitOffset: 0.1,
    particleStart: 6.71,
    particleEnd: 7.41,
    formStart: 7.59,
    formEnd: 8.56,
    writeStart: 9.07,
    writeEnd: 9.69,
    strokes: STROKE_M,
  },
  {
    index: 5,
    char: 'A',
    colorName: 'Orange',
    hex: '#F97316',
    textHex: '#FB923C',
    rgb: [0.98, 0.45, 0.09],
    rgb255: [251, 146, 60],
    desktopAngleDeg: 9.7,
    mobileAngleDeg: -22.0,
    exitOffset: 0.2,
    particleStart: 6.75,
    particleEnd: 7.45,
    formStart: 7.65,
    formEnd: 8.62,
    writeStart: 9.21,
    writeEnd: 9.82,
    strokes: STROKE_A,
  },
  {
    index: 6,
    char: 'I',
    colorName: 'Red',
    hex: '#EF4444',
    textHex: '#F87171',
    rgb: [0.96, 0.17, 0.17],
    rgb255: [248, 113, 113],
    desktopAngleDeg: 14.5,
    mobileAngleDeg: -14.0,
    exitOffset: 0.3,
    particleStart: 6.79,
    particleEnd: 7.49,
    formStart: 7.71,
    formEnd: 8.68,
    writeStart: 9.35,
    writeEnd: 9.95,
    strokes: STROKE_I,
  },
] as const;

export const GIT_COMMANDS: readonly GitCommandSpec[] = [
  {
    index: 0,
    command: 'git init',
    accentHex: '#C084FC',
    rowStart: 14.12,
    typeStart: 14.22,
    typeEnd: 14.65,
  },
  {
    index: 1,
    command: 'git add .',
    accentHex: '#60A5FA',
    rowStart: 14.82,
    typeStart: 14.9,
    typeEnd: 15.35,
  },
  {
    index: 2,
    command: 'git commit -m "Initial commit"',
    accentHex: '#4ADE80',
    rowStart: 15.52,
    typeStart: 15.6,
    typeEnd: 16.42,
  },
  {
    index: 3,
    command: 'git push origin main',
    accentHex: '#FB923C',
    rowStart: 16.58,
    typeStart: 16.66,
    typeEnd: 17.28,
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
  ambientTime: number;
  isComplete: boolean;
  isMobile: boolean;
  beamTracks: BeamScreenTrack[];
  prismScreenX: number;
  prismScreenY: number;
  whiteWaveProgress: number;
  prismPulse: number;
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
