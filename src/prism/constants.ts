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
 * Exact 15-second cinematic sequence timeline.
 * Scene 1 (0-3s): Clouds, rain, lightning, special droplet gathers under cloud.
 * Scene 2 (3-5s): Droplet separates and falls in slow motion, camera follows.
 * Scene 3 (5-8s): Droplet stops at center and continuously transforms water -> crystal prism.
 * Scene 4 (8-10s): Pure white light enters from left, strikes crystal, refracts internally.
 * Scene 5 (10-13s): 7 distinct rainbow beams emerge; 7 letters travel out to form PRISMAI.
 * Scene 6 (13-15s): PRISM AI brand reveal, tagline, description, and Get Started CTA.
 */
export const TIMELINE = {
  SCENE1_START: 0.0,
  SCENE1_END: 3.0,
  DROPLET_GATHER_START: 0.85,
  SCENE2_START: 3.0,
  SCENE2_END: 5.0,
  SCENE3_START: 5.0,
  SCENE3_END: 8.0,
  SCENE4_START: 8.0,
  WHITE_BEAM_HIT: 8.88,
  SCENE4_END: 10.0,
  SCENE5_START: 10.0,
  SCENE5_END: 13.0,
  SCENE6_START: 13.0,
  COMPLETE: 15.0,
} as const;

/**
 * Exactly seven spectral letters in strict PRISMAI order:
 * P – Red, R – Orange, I – Yellow, S – Green, M – Blue, A – Indigo, I – Violet
 */
export const SPECTRAL_LETTERS: readonly SpectralLetterSpec[] = [
  {
    index: 0,
    char: 'P',
    colorName: 'Red',
    hex: '#FF3355',
    glowHex: 'rgba(255, 51, 85, 0.72)',
    rgb: [1.0, 0.16, 0.28],
    desktopAngleDeg: 18.5,
    mobileAngleDeg: -14.0,
    exitOffset: 0.34,
    emergeStart: 10.22,
    settleEnd: 11.72,
  },
  {
    index: 1,
    char: 'R',
    colorName: 'Orange',
    hex: '#FF8424',
    glowHex: 'rgba(255, 132, 36, 0.72)',
    rgb: [1.0, 0.49, 0.1],
    desktopAngleDeg: 12.4,
    mobileAngleDeg: -22.5,
    exitOffset: 0.22,
    emergeStart: 10.42,
    settleEnd: 11.92,
  },
  {
    index: 2,
    char: 'I',
    colorName: 'Yellow',
    hex: '#FFD93B',
    glowHex: 'rgba(255, 217, 59, 0.72)',
    rgb: [1.0, 0.85, 0.18],
    desktopAngleDeg: 6.3,
    mobileAngleDeg: -31.0,
    exitOffset: 0.11,
    emergeStart: 10.62,
    settleEnd: 12.12,
  },
  {
    index: 3,
    char: 'S',
    colorName: 'Green',
    hex: '#28E07E',
    glowHex: 'rgba(40, 224, 126, 0.72)',
    rgb: [0.14, 0.9, 0.48],
    desktopAngleDeg: 0.2,
    mobileAngleDeg: -39.5,
    exitOffset: 0.0,
    emergeStart: 10.82,
    settleEnd: 12.32,
  },
  {
    index: 4,
    char: 'M',
    colorName: 'Blue',
    hex: '#2EA8FF',
    glowHex: 'rgba(46, 168, 255, 0.72)',
    rgb: [0.16, 0.65, 1.0],
    desktopAngleDeg: -5.9,
    mobileAngleDeg: -48.0,
    exitOffset: -0.11,
    emergeStart: 11.02,
    settleEnd: 12.52,
  },
  {
    index: 5,
    char: 'A',
    colorName: 'Indigo',
    hex: '#6366F1',
    glowHex: 'rgba(99, 102, 241, 0.76)',
    rgb: [0.38, 0.39, 0.98],
    desktopAngleDeg: -12.0,
    mobileAngleDeg: -56.5,
    exitOffset: -0.22,
    emergeStart: 11.22,
    settleEnd: 12.72,
  },
  {
    index: 6,
    char: 'I',
    colorName: 'Violet',
    hex: '#BC5BFF',
    glowHex: 'rgba(188, 91, 255, 0.76)',
    rgb: [0.74, 0.33, 1.0],
    desktopAngleDeg: -18.1,
    mobileAngleDeg: -65.0,
    exitOffset: -0.34,
    emergeStart: 11.42,
    settleEnd: 12.92,
  },
] as const;

export interface BeamScreenTrack {
  /** Screen X (px) where the beam exits the crystal */
  startX: number;
  /** Screen Y (px) where the beam exits the crystal */
  startY: number;
  /** Screen X (px) partway down the beam where the letter rides before settling */
  midX: number;
  /** Screen Y (px) partway down the beam */
  midY: number;
  /** Screen X (px) further down the beam */
  farX: number;
  /** Screen Y (px) further down the beam */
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

export function easeInOutQuart(t: number): number {
  const c = clamp01(t);
  return c < 0.5 ? 8 * c * c * c * c : 1 - Math.pow(-2 * c + 2, 4) / 2;
}
