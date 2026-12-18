import {
  getRedirectResult,
  signInWithPopup,
  signInWithRedirect,
  signOut,
} from 'firebase/auth';
import { auth, githubProvider, googleProvider } from '../firebase/firebase';
import { ensureFirestoreUserProfile } from '../firebase/firestoreWorkspace';
import {
  clearInMemorySessionToken,
  getInMemorySessionToken,
  setInMemorySessionToken,
} from './sessionToken';

export type OAuthProviderId = 'google' | 'github' | 'apple' | 'microsoft';
export type AuthProviderId = OAuthProviderId | 'email' | 'guest';

export interface AuthUser {
  id: string;
  name: string;
  email: string;
  emailVerified: boolean;
  isGuest?: boolean;
  avatarUrl: string | null;
  providers: AuthProviderId[];
  createdAt: string;
}

export interface ProviderStatusInfo {
  id: OAuthProviderId;
  label: string;
  configured: boolean;
  requiredEnvVars: string[];
  callbackUrl: string;
  docsUrl: string;
}

export interface ProvidersResponse {
  providers: Record<OAuthProviderId, ProviderStatusInfo>;
  emailDeliveryConfigured: boolean;
  storage?: {
    mode: 'kv-redis' | 'local-file' | 'ephemeral-serverless';
    persistent: boolean;
  };
}

export interface ProviderConfigNotice {
  provider: OAuthProviderId;
  label: string;
  message: string;
  requiredEnvVars: string[];
  callbackUrl: string;
  docsUrl: string;
}

export interface PasswordStrengthResult {
  score: 0 | 1 | 2 | 3 | 4;
  label: 'Too weak' | 'Weak' | 'Fair' | 'Good' | 'Strong';
  checks: {
    length: boolean;
    hasLetter: boolean;
    hasNumberOrSymbol: boolean;
    hasMixedCase: boolean;
  };
}

const API_BASE = ((import.meta.env.VITE_API_BASE_URL as string | undefined) || '')
  .trim()
  .replace(/\/+$/, '');

function apiUrl(path: string): string {
  return `${API_BASE}${path}`;
}

export function isTrustedOAuthOrigin(origin: string): boolean {
  return origin === window.location.origin;
}

const PENDING_OAUTH_STORAGE_KEY = 'prism_pending_oauth_provider';

export function setPendingOAuthProvider(provider: OAuthProviderId | null): void {
  try {
    if (provider) {
      window.sessionStorage.setItem(PENDING_OAUTH_STORAGE_KEY, provider);
    } else {
      window.sessionStorage.removeItem(PENDING_OAUTH_STORAGE_KEY);
    }
  } catch {
    // Ignore storage unavailability
  }
}

export function consumePendingOAuthProvider(): OAuthProviderId | null {
  try {
    const val = window.sessionStorage.getItem(PENDING_OAUTH_STORAGE_KEY);
    window.sessionStorage.removeItem(PENDING_OAUTH_STORAGE_KEY);
    if (val === 'google' || val === 'github' || val === 'apple' || val === 'microsoft') {
      return val;
    }
  } catch {
    // Ignore storage unavailability
  }
  return null;
}

/**
 * Opens an OAuth popup window synchronously inside a click handler before async work
 * so browsers do not classify window.open() as an unrequested popup.
 */
export function openPendingOAuthPopup(
  windowName: string,
  title: string,
  subtitle: string,
): Window | null {
  try {
    const width = 560;
    const height = 700;
    const left = Math.max(0, Math.round(window.screenX + (window.outerWidth - width) / 2));
    const top = Math.max(0, Math.round(window.screenY + (window.outerHeight - height) / 2));
    const popup = window.open(
      'about:blank',
      windowName,
      `width=${width},height=${height},left=${left},top=${top},menubar=no,toolbar=no,location=yes,status=no,resizable=yes,scrollbars=yes`,
    );
    if (!popup || popup.closed || typeof popup.closed === 'undefined') {
      return null;
    }
    try {
      const esc = (s: string) =>
        s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      popup.document.open();
      popup.document.write(
        `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(
          title,
        )}</title><style>body{margin:0;min-height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;background:#07080d;color:#e2e8f0;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;text-align:center;padding:24px;}h1{font-size:15px;font-weight:600;margin:0 0 8px;}p{font-size:13px;color:#94a3b8;margin:0;max-width:300px;line-height:1.5;}</style></head><body><h1>${esc(
          title,
        )}</h1><p>${esc(subtitle)}</p></body></html>`,
      );
      popup.document.close();
    } catch {
      // Cross-origin or sandbox restrictions on about:blank write are non-fatal
    }
    return popup;
  } catch {
    return null;
  }
}

export function validateEmailFormat(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email.trim());
}

export function evaluatePasswordStrength(password: string): PasswordStrengthResult {
  const checks = {
    length: password.length >= 8,
    hasLetter: /[A-Za-z]/.test(password),
    hasNumberOrSymbol: /[0-9!@#$%^&*()_+\-=[\]{};':"\\|,.<>/?`~]/.test(password),
    hasMixedCase: /[a-z]/.test(password) && /[A-Z]/.test(password),
  };

  if (!password) {
    return { score: 0, label: 'Too weak', checks };
  }

  let score = 0;
  if (checks.length) score += 1;
  if (checks.hasLetter && checks.hasNumberOrSymbol) score += 1;
  if (checks.hasMixedCase) score += 1;
  if (password.length >= 12 && /[!@#$%^&*()_+\-=[\]{};':"\\|,.<>/?`~]/.test(password)) {
    score += 1;
  }

  const clamped = Math.min(4, Math.max(1, score)) as 1 | 2 | 3 | 4;
  const labels: Record<1 | 2 | 3 | 4, PasswordStrengthResult['label']> = {
    1: 'Weak',
    2: 'Fair',
    3: 'Good',
    4: 'Strong',
  };
  return { score: clamped, label: labels[clamped], checks };
}

interface ParsedApiResult<T> {
  ok: boolean;
  status: number;
  data: T | null;
  error: string | null;
}

function extractJsonError(data: unknown): string | null {
  if (typeof data !== 'object' || data === null) return null;
  const rec = data as Record<string, unknown>;
  if (typeof rec['error'] === 'string' && rec['error'].trim()) {
    return rec['error'].trim();
  }
  if (typeof rec['message'] === 'string' && rec['message'].trim()) {
    return rec['message'].trim();
  }
  return null;
}

function looksLikeHtml(contentType: string, body: string): boolean {
  if (contentType.includes('text/html')) return true;
  const trimmed = body.trimStart().toLowerCase();
  return trimmed.startsWith('<!doctype html') || trimmed.startsWith('<html');
}

function buildFallbackHttpError(status: number, contentType: string, rawText: string): string {
  const trimmed = rawText.trim();
  const html = looksLikeHtml(contentType, trimmed);

  if (status === 404) {
    return 'Authentication API endpoint was not found (HTTP 404). Verify that the backend API routes are deployed.';
  }
  if (status === 403) {
    return 'Request rejected by server security policy (HTTP 403). Verify the application origin configuration.';
  }
  if (status === 405) {
    return 'Authentication endpoint rejected this request method (HTTP 405).';
  }
  if (status === 429) {
    return 'Too many attempts. Please wait a few minutes and try again.';
  }
  if (status >= 500) {
    return `Authentication server encountered an error (HTTP ${status}). Please try again shortly.`;
  }
  if (!trimmed) {
    return `Authentication server returned an empty response (HTTP ${status}).`;
  }
  if (html) {
    return `Authentication endpoint returned an HTML error page (HTTP ${status}) instead of JSON.`;
  }
  // Safe, short plain-text backend message (strip control chars / limit length)
  const cleanSnippet = trimmed.replace(/\s+/g, ' ').slice(0, 160);
  return `Authentication request failed (HTTP ${status}): ${cleanSnippet}`;
}

/**
 * Safely executes an authentication fetch request:
 * - Inspects HTTP status and Content-Type before treating any response as valid JSON.
 * - Handles empty, plain-text, HTML, and malformed responses without throwing opaque errors.
 * - Never treats a non-2xx or non-JSON response as a successful authentication.
 */
async function requestAuthApi<T extends Record<string, unknown>>(
  path: string,
  init: RequestInit = {},
): Promise<ParsedApiResult<T>> {
  let resp: Response;
  try {
    const headers = new Headers(init.headers);
    if (!headers.has('Accept')) {
      headers.set('Accept', 'application/json');
    }
    const fallbackToken = getInMemorySessionToken();
    if (fallbackToken && !headers.has('Authorization')) {
      headers.set('Authorization', `Bearer ${fallbackToken}`);
    }
    resp = await fetch(apiUrl(path), {
      ...init,
      credentials: 'include',
      headers,
    });
  } catch {
    return {
      ok: false,
      status: 0,
      data: null,
      error: 'Unable to reach the authentication server. Check your internet connection and try again.',
    };
  }

  const contentType = (resp.headers.get('content-type') || '').toLowerCase();
  let rawText = '';
  try {
    rawText = await resp.text();
  } catch {
    return {
      ok: false,
      status: resp.status,
      data: null,
      error: `Failed to read response from authentication server (HTTP ${resp.status}).`,
    };
  }

  const trimmed = rawText.trim();
  const isJsonContentType =
    contentType.includes('application/json') || contentType.includes('+json');
  const looksLikeJson =
    trimmed.length > 0 && (trimmed.startsWith('{') || trimmed.startsWith('['));

  let parsed: T | null = null;
  if (trimmed.length > 0 && (isJsonContentType || looksLikeJson)) {
    try {
      const jsonVal: unknown = JSON.parse(trimmed);
      if (typeof jsonVal === 'object' && jsonVal !== null && !Array.isArray(jsonVal)) {
        parsed = jsonVal as T;
      }
    } catch {
      parsed = null;
    }
  }

  if (!resp.ok) {
    const backendError = extractJsonError(parsed);
    return {
      ok: false,
      status: resp.status,
      data: parsed,
      error: backendError || buildFallbackHttpError(resp.status, contentType, rawText),
    };
  }

  // HTTP 2xx must still contain a valid JSON object — never accept an SPA HTML fallback or empty body!
  if (!parsed) {
    const html = looksLikeHtml(contentType, trimmed);
    return {
      ok: false,
      status: resp.status,
      data: null,
      error: html
        ? 'Authentication endpoint returned an HTML page instead of JSON. Check that /api/* routes are routed to the backend.'
        : trimmed.length === 0
          ? 'Authentication server returned an empty response.'
          : 'Authentication server returned a non-JSON response.',
    };
  }

  return {
    ok: true,
    status: resp.status,
    data: parsed,
    error: null,
  };
}

function isValidAuthUser(value: unknown): value is AuthUser {
  if (typeof value !== 'object' || value === null) return false;
  const u = value as Record<string, unknown>;
  return (
    typeof u['id'] === 'string' &&
    u['id'].length > 0 &&
    typeof u['email'] === 'string' &&
    u['email'].length > 0 &&
    typeof u['name'] === 'string'
  );
}

export async function fetchCurrentUser(): Promise<{
  authenticated: boolean;
  user: AuthUser | null;
  status: number;
  error?: string | null;
}> {
  const result = await requestAuthApi<{ authenticated?: boolean; user?: unknown }>('/api/auth/me');
  if (!result.ok || !result.data) {
    return { authenticated: false, user: null, status: result.status, error: result.error };
  }
  if (result.data.authenticated === true && isValidAuthUser(result.data.user)) {
    return { authenticated: true, user: result.data.user, status: result.status, error: null };
  }
  return { authenticated: false, user: null, status: result.status, error: null };
}

export async function fetchProtectedSession(): Promise<{
  authenticated: boolean;
  user: AuthUser | null;
  status: number;
  error?: string | null;
}> {
  const result = await requestAuthApi<{ authenticated?: boolean; user?: unknown }>(
    '/api/app/session',
  );
  if (!result.ok || !result.data) {
    return { authenticated: false, user: null, status: result.status, error: result.error };
  }
  if (result.data.authenticated === true && isValidAuthUser(result.data.user)) {
    return { authenticated: true, user: result.data.user, status: result.status, error: null };
  }
  return { authenticated: false, user: null, status: result.status, error: null };
}

export async function fetchAuthProviders(): Promise<ProvidersResponse> {
  const result = await requestAuthApi<{
    providers?: Record<OAuthProviderId, ProviderStatusInfo>;
    emailDeliveryConfigured?: boolean;
    storage?: ProvidersResponse['storage'];
  }>('/api/auth/providers');

  if (!result.ok || !result.data?.providers) {
    throw new Error(result.error || 'Unable to load authentication providers.');
  }
  return {
    providers: result.data.providers,
    emailDeliveryConfigured: Boolean(result.data.emailDeliveryConfigured),
    storage: result.data.storage,
  };
}

export async function requestOAuthUrl(provider: OAuthProviderId): Promise<
  | { ok: true; url: string }
  | { ok: false; error: string; configNotice?: ProviderConfigNotice }
> {
  const result = await requestAuthApi<{
    url?: string;
    code?: string;
    error?: string;
    requiredEnvVars?: string[];
    callbackUrl?: string;
    docsUrl?: string;
  }>(`/api/auth/oauth/${provider}/url`);

  if (result.ok && result.data?.url) {
    return { ok: true, url: result.data.url };
  }

  const data = result.data;
  if (data?.code === 'PROVIDER_NOT_CONFIGURED' && data.requiredEnvVars && data.callbackUrl) {
    const labelMap: Record<OAuthProviderId, string> = {
      google: 'Google',
      github: 'GitHub',
      apple: 'Apple',
      microsoft: 'Microsoft',
    };
    return {
      ok: false,
      error: data.error || `${labelMap[provider]} OAuth is not configured yet.`,
      configNotice: {
        provider,
        label: labelMap[provider],
        message:
          data.error ||
          `${labelMap[provider]} OAuth requires client credentials in your deployment environment variables.`,
        requiredEnvVars: data.requiredEnvVars,
        callbackUrl: data.callbackUrl,
        docsUrl: data.docsUrl || '',
      },
    };
  }

  return { ok: false, error: result.error || 'Unable to start OAuth sign-in.' };
}

export async function loginWithEmail(payload: {
  email: string;
  password: string;
}): Promise<{
  ok: boolean;
  user?: AuthUser;
  error?: string;
  code?: string;
  email?: string;
}> {
  const result = await requestAuthApi<{
    ok?: boolean;
    user?: unknown;
    sessionToken?: string;
    error?: string;
    code?: string;
    email?: string;
  }>('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });

  if (!result.ok || !result.data || result.data.ok !== true || !isValidAuthUser(result.data.user)) {
    return {
      ok: false,
      error: result.error || 'Sign-in failed.',
      code: result.data?.code,
      email: result.data?.email,
    };
  }

  if (typeof result.data.sessionToken === 'string') {
    setInMemorySessionToken(result.data.sessionToken);
  }
  return { ok: true, user: result.data.user };
}

export async function signupWithEmail(payload: {
  name: string;
  email: string;
  password: string;
  confirmPassword: string;
}): Promise<{
  ok: boolean;
  requiresVerification?: boolean;
  user?: AuthUser;
  email?: string;
  emailDelivered?: boolean;
  emailProviderConfigured?: boolean;
  previewVerifyUrl?: string;
  error?: string;
  code?: string;
}> {
  const result = await requestAuthApi<{
    ok?: boolean;
    requiresVerification?: boolean;
    user?: unknown;
    sessionToken?: string;
    email?: string;
    emailDelivered?: boolean;
    emailProviderConfigured?: boolean;
    previewVerifyUrl?: string;
    error?: string;
    code?: string;
  }>('/api/auth/signup', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });

  if (!result.ok || !result.data || result.data.ok !== true) {
    return {
      ok: false,
      error: result.error || 'Account creation failed.',
      code: result.data?.code,
    };
  }

  if (typeof result.data.sessionToken === 'string') {
    setInMemorySessionToken(result.data.sessionToken);
  }

  return {
    ok: true,
    requiresVerification: result.data.requiresVerification !== false,
    user: isValidAuthUser(result.data.user) ? result.data.user : undefined,
    email: result.data.email,
    emailDelivered: result.data.emailDelivered,
    emailProviderConfigured: result.data.emailProviderConfigured,
    previewVerifyUrl: result.data.previewVerifyUrl,
  };
}

export async function verifyEmailToken(token: string): Promise<{
  ok: boolean;
  user?: AuthUser;
  error?: string;
}> {
  const result = await requestAuthApi<{
    ok?: boolean;
    user?: unknown;
    sessionToken?: string;
    error?: string;
  }>('/api/auth/verify-email', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token }),
  });

  if (!result.ok || !result.data || result.data.ok !== true || !isValidAuthUser(result.data.user)) {
    return { ok: false, error: result.error || 'Verification failed.' };
  }
  if (typeof result.data.sessionToken === 'string') {
    setInMemorySessionToken(result.data.sessionToken);
  }
  return { ok: true, user: result.data.user };
}

export async function resendVerificationEmail(email: string): Promise<{
  ok: boolean;
  message?: string;
  emailDelivered?: boolean;
  emailProviderConfigured?: boolean;
  previewVerifyUrl?: string;
  error?: string;
}> {
  const result = await requestAuthApi<{
    ok?: boolean;
    message?: string;
    emailDelivered?: boolean;
    emailProviderConfigured?: boolean;
    previewVerifyUrl?: string;
    error?: string;
  }>('/api/auth/resend-verification', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email }),
  });

  if (!result.ok || !result.data || result.data.ok !== true) {
    return { ok: false, error: result.error || 'Could not resend verification.' };
  }
  return {
    ok: true,
    message: result.data.message,
    emailDelivered: result.data.emailDelivered,
    emailProviderConfigured: result.data.emailProviderConfigured,
    previewVerifyUrl: result.data.previewVerifyUrl,
  };
}

export async function requestPasswordReset(email: string): Promise<{
  ok: boolean;
  message?: string;
  emailDelivered?: boolean;
  emailProviderConfigured?: boolean;
  previewResetUrl?: string;
  error?: string;
}> {
  const result = await requestAuthApi<{
    ok?: boolean;
    message?: string;
    emailDelivered?: boolean;
    emailProviderConfigured?: boolean;
    previewResetUrl?: string;
    error?: string;
  }>('/api/auth/forgot-password', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email }),
  });

  if (!result.ok || !result.data || result.data.ok !== true) {
    return { ok: false, error: result.error || 'Unable to send recovery link.' };
  }
  return {
    ok: true,
    message: result.data.message,
    emailDelivered: result.data.emailDelivered,
    emailProviderConfigured: result.data.emailProviderConfigured,
    previewResetUrl: result.data.previewResetUrl,
  };
}

export async function submitPasswordReset(payload: {
  token: string;
  password: string;
  confirmPassword: string;
}): Promise<{ ok: boolean; message?: string; error?: string }> {
  const result = await requestAuthApi<{ ok?: boolean; message?: string; error?: string }>(
    '/api/auth/reset-password',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    },
  );

  if (!result.ok || !result.data || result.data.ok !== true) {
    return { ok: false, error: result.error || 'Unable to reset password.' };
  }
  return { ok: true, message: result.data.message };
}

export async function continueAsGuest(): Promise<{
  ok: boolean;
  user?: AuthUser;
  error?: string;
}> {
  const result = await requestAuthApi<{
    ok?: boolean;
    user?: unknown;
    sessionToken?: unknown;
    error?: string;
  }>('/api/auth/guest', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{}',
  });

  if (!result.ok) {
    return {
      ok: false,
      error: result.error || 'Unable to start a guest session right now.',
    };
  }

  if (!result.data || result.data.ok !== true || !isValidAuthUser(result.data.user)) {
    return {
      ok: false,
      error: 'Received an invalid guest session response from the server. Please try again.',
    };
  }

  const returnedUser = result.data.user;
  const isGuestAccount =
    returnedUser.isGuest === true ||
    (Array.isArray(returnedUser.providers) && returnedUser.providers.includes('guest'));
  const sessionToken =
    typeof result.data.sessionToken === 'string' ? result.data.sessionToken.trim() : '';

  if (!isGuestAccount || !sessionToken) {
    return {
      ok: false,
      error: 'Guest session response was incomplete or invalid. Please try again.',
    };
  }

  setInMemorySessionToken(sessionToken);
  return { ok: true, user: { ...returnedUser, isGuest: true } };
}

export async function exchangeFirebaseIdToken(idToken: string): Promise<{
  ok: boolean;
  user?: AuthUser;
  error?: string;
}> {
  const result = await requestAuthApi<{
    ok?: boolean;
    user?: unknown;
    sessionToken?: string;
    error?: string;
  }>('/api/auth/firebase', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ idToken }),
  });

  if (!result.ok || !result.data || result.data.ok !== true || !isValidAuthUser(result.data.user)) {
    return {
      ok: false,
      error: result.error || 'Unable to verify your Google sign-in right now.',
    };
  }

  if (typeof result.data.sessionToken === 'string') {
    setInMemorySessionToken(result.data.sessionToken);
  }
  return { ok: true, user: result.data.user };
}

export async function consumeFirebaseRedirectResult(): Promise<{
  ok: boolean;
  user?: AuthUser;
  error?: string;
}> {
  try {
    const result = await getRedirectResult(auth);
    if (!result?.user) return { ok: false };
    const idToken = await result.user.getIdToken();
    const exchanged = await exchangeFirebaseIdToken(idToken);
    if (!exchanged.ok || !exchanged.user) {
      return { ok: false, error: exchanged.error };
    }
    try {
      await ensureFirestoreUserProfile(result.user);
    } catch {
      // Non-fatal profile sync warning
    }
    return { ok: true, user: exchanged.user };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : undefined,
    };
  }
}

export async function signInWithFirebaseGoogle(): Promise<{
  ok: boolean;
  user?: AuthUser;
  cancelled?: boolean;
  redirecting?: boolean;
  error?: string;
}> {
  try {
    const credential = await signInWithPopup(auth, googleProvider);
    const idToken = await credential.user.getIdToken();
    const exchanged = await exchangeFirebaseIdToken(idToken);
    if (!exchanged.ok || !exchanged.user) {
      return { ok: false, error: exchanged.error || 'Unable to complete Google sign-in.' };
    }

    try {
      await ensureFirestoreUserProfile(credential.user);
    } catch (profileErr) {
      console.error('Firestore profile initialization warning:', profileErr);
    }

    return { ok: true, user: exchanged.user };
  } catch (err) {
    const code =
      typeof err === 'object' && err !== null && 'code' in err
        ? String((err as { code?: unknown }).code)
        : '';
    if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
      return { ok: false, cancelled: true };
    }
    if (code === 'auth/popup-blocked') {
      try {
        await signInWithRedirect(auth, googleProvider);
        return { ok: false, redirecting: true };
      } catch {
        return {
          ok: false,
          error:
            'Pop-up window was blocked by your browser. Please allow pop-ups for this site and try again.',
        };
      }
    }
    if (code === 'auth/unauthorized-domain') {
      const currentHost =
        typeof window !== 'undefined' && window.location.hostname
          ? window.location.hostname
          : 'this domain';
      return {
        ok: false,
        error: `Domain "${currentHost}" is not authorized in Firebase Auth (project modular-hangout-3t3g1). Add "${currentHost}" under Firebase Console → Authentication → Settings → Authorized domains.`,
      };
    }
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Unable to sign in with Google right now.',
    };
  }
}

export async function signInWithFirebaseGitHub(): Promise<{
  ok: boolean;
  user?: AuthUser;
  cancelled?: boolean;
  redirecting?: boolean;
  fallbackToServerOAuth?: boolean;
  error?: string;
}> {
  try {
    const credential = await signInWithPopup(auth, githubProvider);
    const idToken = await credential.user.getIdToken();
    const exchanged = await exchangeFirebaseIdToken(idToken);
    if (!exchanged.ok || !exchanged.user) {
      return { ok: false, error: exchanged.error || 'Unable to complete GitHub sign-in.' };
    }

    try {
      await ensureFirestoreUserProfile(credential.user);
    } catch (profileErr) {
      console.error('Firestore profile initialization warning:', profileErr);
    }

    return { ok: true, user: exchanged.user };
  } catch (err) {
    const code =
      typeof err === 'object' && err !== null && 'code' in err
        ? String((err as { code?: unknown }).code)
        : '';
    if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
      return { ok: false, cancelled: true };
    }
    if (code === 'auth/popup-blocked') {
      try {
        await signInWithRedirect(auth, githubProvider);
        return { ok: false, redirecting: true };
      } catch {
        return {
          ok: false,
          error:
            'Pop-up window was blocked by your browser. Please allow pop-ups for this site and try again.',
        };
      }
    }
    if (code === 'auth/operation-not-allowed') {
      return { ok: false, fallbackToServerOAuth: true };
    }
    if (code === 'auth/account-exists-with-different-credential') {
      return {
        ok: false,
        error:
          'An account already exists with this email using another sign-in provider (such as Google or Email). Sign in with that method first.',
      };
    }
    if (code === 'auth/unauthorized-domain') {
      const currentHost =
        typeof window !== 'undefined' && window.location.hostname
          ? window.location.hostname
          : 'this domain';
      return {
        ok: false,
        error: `Domain "${currentHost}" is not authorized in Firebase Auth (project modular-hangout-3t3g1). Add "${currentHost}" under Firebase Console → Authentication → Settings → Authorized domains.`,
      };
    }
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Unable to sign in with GitHub right now.',
    };
  }
}

export async function logoutSession(): Promise<{ ok: boolean; error?: string }> {
  const result = await requestAuthApi<{ ok?: boolean; error?: string }>('/api/auth/logout', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{}',
  });
  clearInMemorySessionToken();
  if (auth.currentUser) {
    try {
      await signOut(auth);
    } catch {
      // Non-fatal Firebase client sign-out error
    }
  }
  if (!result.ok) {
    return { ok: false, error: result.error || 'Unable to sign out cleanly.' };
  }
  return { ok: true };
}
