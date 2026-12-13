export interface SpectralLetterSpec {
  readonly index: number;
  readonly char: string;
  readonly colorName: string;
  readonly hex: string;
  readonly glowHex: string;
  readonly rgb: readonly [number, number, number];
  /** Angle in degrees for desktop rainbow fan (top = red, bottom = violet) */
  readonly desktopAngleDeg: number;
  /** Angle in degrees for mobile vertical/diagonal fan (kept within portrait bounds) */
  readonly mobileAngleDeg: number;
  /** Offset along the crystal right exit face (-1 = lower, +1 = upper) */
  readonly exitOffset: number;
  /** Start time (seconds) when this letter emerges from its spectral beam */
  readonly emergeStart: number;
  /** End time (seconds) when this letter settles into its PRISMAI brand slot */
  readonly settleEnd: number;
}

/**
 * Exact 18-second continuous one-take cinematic sequence timeline (zero cuts):
 * Scene 1 (0.0 - 3.0s): Wide establishing shot — navy/purple clouds, rain, special drop catches white reflection.
 * Scene 2 (3.0 - 6.2s): Cinematic camera tracking + dramatic macro dolly-in until droplet fills the entire screen.
 * Scene 3 (6.2 - 7.8s): Camera penetrates the curved liquid surface with optical distortion & magnification (now inside droplet).
 * Scene 4 (7.8 - 12.0s): Inside-droplet water-to-prism transformation (glowing white-blue particles, rotation, geometric lines,
 *                         facets, colorful reflections) + continuous camera pull-out & orbital circle around the crystal.
 * Scene 5 (12.0 - 14.4s): Brilliant pure white beam enters crystal, refracts internally, splits into 7 distinct rainbow beams.
 * Scene 6 (14.2 - 18.0s): 7 beams extend and generate P-R-I-S-M-A-I assembling into PRISM AI + tagline + Get Started CTA.
 */
export const TIMELINE = {
  SCENE1_START: 0.0,
  SCENE1_END: 3.0,
  SCENE2_START: 3.0,
  FILL_SCREEN_TIME: 5.75,
  SCENE2_END: 6.2,
  SCENE3_START: 6.2,
  ENTRY_PEAK: 6.55,
  SCENE3_END: 7.8,
  SCENE4_START: 7.8,
  ORBIT_START: 9.4,
  SCENE4_END: 12.0,
  SCENE5_START: 12.0,
  WHITE_BEAM_HIT: 12.85,
  RAINBOW_START: 13.25,
  SCENE5_END: 14.4,
  SCENE6_START: 14.2,
  UNIFY_START: 16.0,
  COMPLETE: 18.0,
} as const;

/**
 * Exactly seven spectral letters in strict PRISMAI order:
 * RED – P, ORANGE – R, YELLOW – I, GREEN – S, BLUE – M, INDIGO – A, VIOLET – I
 */
export const SPECTRAL_LETTERS: readonly SpectralLetterSpec[] = [
  {
    index: 0,
    char: 'P',
    colorName: 'Red',
    hex: '#FF3355',
    glowHex: 'rgba(255, 51, 85, 0.76)',
    rgb: [1.0, 0.16, 0.28],
    desktopAngleDeg: 18.5,
    mobileAngleDeg: -14.0,
    exitOffset: 0.34,
    emergeStart: 13.85,
    settleEnd: 15.25,
  },
  {
    index: 1,
    char: 'R',
    colorName: 'Orange',
    hex: '#FF8424',
    glowHex: 'rgba(255, 132, 36, 0.76)',
    rgb: [1.0, 0.49, 0.1],
    desktopAngleDeg: 12.4,
    mobileAngleDeg: -22.5,
    exitOffset: 0.22,
    emergeStart: 14.05,
    settleEnd: 15.45,
  },
  {
    index: 2,
    char: 'I',
    colorName: 'Yellow',
    hex: '#FFD93B',
    glowHex: 'rgba(255, 217, 59, 0.76)',
    rgb: [1.0, 0.85, 0.18],
    desktopAngleDeg: 6.3,
    mobileAngleDeg: -31.0,
    exitOffset: 0.11,
    emergeStart: 14.25,
    settleEnd: 15.65,
  },
  {
    index: 3,
    char: 'S',
    colorName: 'Green',
    hex: '#28E07E',
    glowHex: 'rgba(40, 224, 126, 0.76)',
    rgb: [0.14, 0.9, 0.48],
    desktopAngleDeg: 0.2,
    mobileAngleDeg: -39.5,
    exitOffset: 0.0,
    emergeStart: 14.45,
    settleEnd: 15.85,
  },
  {
    index: 4,
    char: 'M',
    colorName: 'Blue',
    hex: '#2EA8FF',
    glowHex: 'rgba(46, 168, 255, 0.76)',
    rgb: [0.16, 0.65, 1.0],
    desktopAngleDeg: -5.9,
    mobileAngleDeg: -48.0,
    exitOffset: -0.11,
    emergeStart: 14.65,
    settleEnd: 16.05,
  },
  {
    index: 5,
    char: 'A',
    colorName: 'Indigo',
    hex: '#6366F1',
    glowHex: 'rgba(99, 102, 241, 0.78)',
    rgb: [0.38, 0.39, 0.98],
    desktopAngleDeg: -12.0,
    mobileAngleDeg: -56.5,
    exitOffset: -0.22,
    emergeStart: 14.85,
    settleEnd: 16.25,
  },
  {
    index: 6,
    char: 'I',
    colorName: 'Violet',
    hex: '#BC5BFF',
    glowHex: 'rgba(188, 91, 255, 0.78)',
    rgb: [0.74, 0.33, 1.0],
    desktopAngleDeg: -18.1,
    mobileAngleDeg: -65.0,
    exitOffset: -0.34,
    emergeStart: 15.05,
    settleEnd: 16.45,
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

export function easeInCubic(t: number): number {
  const c = clamp01(t);
  return c * c * c;
}
