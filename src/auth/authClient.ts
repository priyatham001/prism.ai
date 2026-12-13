export type OAuthProviderId = 'google' | 'github' | 'apple' | 'microsoft';
export type AuthProviderId = OAuthProviderId | 'email';

export interface AuthUser {
  id: string;
  name: string;
  email: string;
  emailVerified: boolean;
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

export function isTrustedOAuthOrigin(origin: string): boolean {
  return origin === window.location.origin;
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

async function parseJsonSafe<T>(resp: Response): Promise<T> {
  const text = await resp.text();
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error('Unexpected response from authentication server.');
  }
}

export async function fetchCurrentUser(): Promise<{ authenticated: boolean; user: AuthUser | null }> {
  const resp = await fetch('/api/auth/me', { credentials: 'include' });
  if (!resp.ok) return { authenticated: false, user: null };
  return parseJsonSafe(resp);
}

export async function fetchProtectedSession(): Promise<{
  authenticated: boolean;
  user: AuthUser | null;
}> {
  const resp = await fetch('/api/app/session', { credentials: 'include' });
  if (!resp.ok) return { authenticated: false, user: null };
  return parseJsonSafe(resp);
}

export async function fetchAuthProviders(): Promise<ProvidersResponse> {
  const resp = await fetch('/api/auth/providers', { credentials: 'include' });
  if (!resp.ok) {
    throw new Error('Unable to load authentication providers.');
  }
  return parseJsonSafe(resp);
}

export async function requestOAuthUrl(provider: OAuthProviderId): Promise<
  | { ok: true; url: string }
  | { ok: false; error: string; configNotice?: ProviderConfigNotice }
> {
  const resp = await fetch(`/api/auth/oauth/${provider}/url`, {
    credentials: 'include',
  });
  const data = await parseJsonSafe<{
    url?: string;
    code?: string;
    error?: string;
    requiredEnvVars?: string[];
    callbackUrl?: string;
    docsUrl?: string;
  }>(resp);

  if (resp.ok && data.url) {
    return { ok: true, url: data.url };
  }

  if (data.code === 'PROVIDER_NOT_CONFIGURED' && data.requiredEnvVars && data.callbackUrl) {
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
        message: data.error || `${labelMap[provider]} OAuth requires credentials in Settings > Secrets.`,
        requiredEnvVars: data.requiredEnvVars,
        callbackUrl: data.callbackUrl,
        docsUrl: data.docsUrl || '',
      },
    };
  }

  return { ok: false, error: data.error || 'Unable to start OAuth sign-in.' };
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
  const resp = await fetch('/api/auth/login', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = await parseJsonSafe<{
    ok?: boolean;
    user?: AuthUser;
    error?: string;
    code?: string;
    email?: string;
  }>(resp);
  if (!resp.ok) {
    return { ok: false, error: data.error || 'Sign-in failed.', code: data.code, email: data.email };
  }
  return { ok: true, user: data.user };
}

export async function signupWithEmail(payload: {
  name: string;
  email: string;
  password: string;
  confirmPassword: string;
}): Promise<{
  ok: boolean;
  email?: string;
  emailDelivered?: boolean;
  emailProviderConfigured?: boolean;
  previewVerifyUrl?: string;
  error?: string;
  code?: string;
}> {
  const resp = await fetch('/api/auth/signup', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = await parseJsonSafe<{
    ok?: boolean;
    email?: string;
    emailDelivered?: boolean;
    emailProviderConfigured?: boolean;
    previewVerifyUrl?: string;
    error?: string;
    code?: string;
  }>(resp);
  if (!resp.ok) {
    return { ok: false, error: data.error || 'Account creation failed.', code: data.code };
  }
  return {
    ok: true,
    email: data.email,
    emailDelivered: data.emailDelivered,
    emailProviderConfigured: data.emailProviderConfigured,
    previewVerifyUrl: data.previewVerifyUrl,
  };
}

export async function verifyEmailToken(token: string): Promise<{
  ok: boolean;
  user?: AuthUser;
  error?: string;
}> {
  const resp = await fetch('/api/auth/verify-email', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token }),
  });
  const data = await parseJsonSafe<{ ok?: boolean; user?: AuthUser; error?: string }>(resp);
  if (!resp.ok) return { ok: false, error: data.error || 'Verification failed.' };
  return { ok: true, user: data.user };
}

export async function resendVerificationEmail(email: string): Promise<{
  ok: boolean;
  message?: string;
  emailDelivered?: boolean;
  emailProviderConfigured?: boolean;
  previewVerifyUrl?: string;
  error?: string;
}> {
  const resp = await fetch('/api/auth/resend-verification', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email }),
  });
  const data = await parseJsonSafe<{
    ok?: boolean;
    message?: string;
    emailDelivered?: boolean;
    emailProviderConfigured?: boolean;
    previewVerifyUrl?: string;
    error?: string;
  }>(resp);
  if (!resp.ok) return { ok: false, error: data.error || 'Could not resend verification.' };
  return {
    ok: true,
    message: data.message,
    emailDelivered: data.emailDelivered,
    emailProviderConfigured: data.emailProviderConfigured,
    previewVerifyUrl: data.previewVerifyUrl,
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
  const resp = await fetch('/api/auth/forgot-password', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email }),
  });
  const data = await parseJsonSafe<{
    ok?: boolean;
    message?: string;
    emailDelivered?: boolean;
    emailProviderConfigured?: boolean;
    previewResetUrl?: string;
    error?: string;
  }>(resp);
  if (!resp.ok) return { ok: false, error: data.error || 'Unable to send recovery link.' };
  return {
    ok: true,
    message: data.message,
    emailDelivered: data.emailDelivered,
    emailProviderConfigured: data.emailProviderConfigured,
    previewResetUrl: data.previewResetUrl,
  };
}

export async function submitPasswordReset(payload: {
  token: string;
  password: string;
  confirmPassword: string;
}): Promise<{ ok: boolean; message?: string; error?: string }> {
  const resp = await fetch('/api/auth/reset-password', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = await parseJsonSafe<{ ok?: boolean; message?: string; error?: string }>(resp);
  if (!resp.ok) return { ok: false, error: data.error || 'Unable to reset password.' };
  return { ok: true, message: data.message };
}

export async function logoutSession(): Promise<void> {
  await fetch('/api/auth/logout', {
    method: 'POST',
    credentials: 'include',
  });
}
