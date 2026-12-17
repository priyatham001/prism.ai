import { isWebGLAvailable } from './PrismSceneEngine';

export type IntroCapabilityTier =
  | 'desktop-high'
  | 'mobile-optimized'
  | 'mobile-lightweight'
  | 'reduced-motion';

let cachedSoftwareGl: boolean | null = null;

export function detectSoftwareWebGLCached(): boolean {
  if (cachedSoftwareGl !== null) return cachedSoftwareGl;
  if (typeof document === 'undefined') return false;
  try {
    const probeCanvas = document.createElement('canvas');
    const gl = probeCanvas.getContext('webgl2') || probeCanvas.getContext('webgl');
    if (!gl) {
      cachedSoftwareGl = true;
      return true;
    }
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param) || '');
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    cachedSoftwareGl = /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
    return cachedSoftwareGl;
  } catch {
    cachedSoftwareGl = true;
    return true;
  }
}

export interface DeviceCapabilitySnapshot {
  tier: IntroCapabilityTier;
  isMobileViewport: boolean;
  isCoarsePointer: boolean;
  prefersReducedMotion: boolean;
  hardwareConcurrency: number;
  deviceMemoryGb: number | null;
  saveData: boolean;
  webglAvailable: boolean;
  softwareWebGL: boolean;
}

/**
 * Inspects motion preference, viewport geometry, pointer coarseness,
 * CPU/memory hints, Data Saver mode, and WebGL renderer capability to select
 * an adaptive animation tier without degrading capable desktop hardware.
 */
export function detectIntroCapabilities(): DeviceCapabilitySnapshot {
  if (typeof window === 'undefined') {
    return {
      tier: 'desktop-high',
      isMobileViewport: false,
      isCoarsePointer: false,
      prefersReducedMotion: false,
      hardwareConcurrency: 8,
      deviceMemoryGb: null,
      saveData: false,
      webglAvailable: true,
      softwareWebGL: false,
    };
  }

  const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const isCoarsePointer = window.matchMedia('(pointer: coarse)').matches;
  const isMobileViewport = window.innerWidth < 768 || isCoarsePointer;
  const hardwareConcurrency =
    typeof navigator !== 'undefined' && typeof navigator.hardwareConcurrency === 'number'
      ? navigator.hardwareConcurrency
      : 4;
  const navAny = navigator as Navigator & {
    deviceMemory?: number;
    connection?: { saveData?: boolean; effectiveType?: string };
  };
  const deviceMemoryGb = typeof navAny.deviceMemory === 'number' ? navAny.deviceMemory : null;
  const saveData = Boolean(navAny.connection?.saveData);
  const slowNetwork =
    navAny.connection?.effectiveType === '2g' || navAny.connection?.effectiveType === 'slow-2g';

  const webglAvailable = isWebGLAvailable();
  const softwareWebGL = webglAvailable ? detectSoftwareWebGLCached() : true;

  let tier: IntroCapabilityTier = 'desktop-high';
  if (prefersReducedMotion) {
    tier = 'reduced-motion';
  } else if (!webglAvailable) {
    tier = 'mobile-lightweight';
  } else if (isMobileViewport) {
    const lowSpecDevice =
      softwareWebGL ||
      saveData ||
      slowNetwork ||
      hardwareConcurrency <= 2 ||
      (deviceMemoryGb !== null && deviceMemoryGb <= 2);
    tier = lowSpecDevice ? 'mobile-lightweight' : 'mobile-optimized';
  }

  return {
    tier,
    isMobileViewport,
    isCoarsePointer,
    prefersReducedMotion,
    hardwareConcurrency,
    deviceMemoryGb,
    saveData,
    webglAvailable,
    softwareWebGL,
  };
}
