export type IntroGateRoute = 'intro' | 'auth' | 'app';

export const STORAGE_INTRO_COMPLETED = 'prism_intro_completed';

function resolveStorage(explicit?: Storage | null): Storage | null {
  if (explicit !== undefined) return explicit;
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function hasCompletedIntro(storage?: Storage | null): boolean {
  const store = resolveStorage(storage);
  if (!store) return false;
  try {
    return store.getItem(STORAGE_INTRO_COMPLETED) === 'true';
  } catch {
    return false;
  }
}

export function markIntroCompleted(storage?: Storage | null): void {
  const store = resolveStorage(storage);
  if (!store) return;
  try {
    store.setItem(STORAGE_INTRO_COMPLETED, 'true');
  } catch {
    // Non-fatal in private browsing / restricted storage
  }
}

export function clearIntroCompleted(storage?: Storage | null): void {
  const store = resolveStorage(storage);
  if (!store) return;
  try {
    store.removeItem(STORAGE_INTRO_COMPLETED);
  } catch {
    // Non-fatal
  }
}

export interface RouteResolutionInput {
  hash: string;
  verifyToken?: string | null;
  resetToken?: string | null;
  introCompleted: boolean;
}

/**
 * Resolves the initial SPA route while enforcing the mandatory first-time
 * PRISM AI optical intro animation before login.
 *
 * - Email verification (`?verify=`) and password reset (`?reset=`) links route directly to `'auth'`.
 * - First-time visitors (`!introCompleted`) ALWAYS start on `'intro'`, even if navigating
 *   directly to `#/auth` or `#/app` or refreshing mid-intro.
 * - Returning visitors (`introCompleted`) skip the intro and land directly on `'auth'`
 *   (or `'app'` when targeting `#/app`).
 */
export function resolveInitialRoute({
  hash,
  verifyToken,
  resetToken,
  introCompleted,
}: RouteResolutionInput): IntroGateRoute {
  if (verifyToken || resetToken) return 'auth';
  if (!introCompleted) return 'intro';
  if (hash === '#/app') return 'app';
  if (hash === '#/auth') return 'auth';
  return 'auth';
}

/**
 * Resolves hashchange / popstate navigation with the same mandatory first-time intro guard.
 */
export function resolveHashNavigationRoute({
  hash,
  verifyToken,
  resetToken,
  introCompleted,
}: RouteResolutionInput): IntroGateRoute {
  if (verifyToken || resetToken) return 'auth';
  if (!introCompleted) return 'intro';
  if (hash === '#/intro') return 'intro';
  if (hash === '#/app') return 'app';
  if (hash === '#/auth') return 'auth';
  return 'auth';
}
