import { OAuthProviderId, RequestLike, getRedirectUri } from './authStore.ts';

export interface ProviderStatusInfo {
  id: OAuthProviderId;
  label: string;
  configured: boolean;
  requiredEnvVars: string[];
  callbackUrl: string;
  docsUrl: string;
}

export interface NormalizedOAuthProfile {
  provider: OAuthProviderId;
  providerUserId: string;
  email: string;
  emailVerified: boolean;
  name: string;
  avatarUrl: string | null;
}

interface ProviderMetadata {
  id: OAuthProviderId;
  label: string;
  clientIdEnv: string;
  clientSecretEnv: string;
  usePkce: boolean;
  docsUrl: string;
}

const PROVIDERS: Record<OAuthProviderId, ProviderMetadata> = {
  google: {
    id: 'google',
    label: 'Google',
    clientIdEnv: 'GOOGLE_CLIENT_ID',
    clientSecretEnv: 'GOOGLE_CLIENT_SECRET',
    usePkce: true,
    docsUrl: 'https://console.cloud.google.com/apis/credentials',
  },
  github: {
    id: 'github',
    label: 'GitHub',
    clientIdEnv: 'GITHUB_CLIENT_ID',
    clientSecretEnv: 'GITHUB_CLIENT_SECRET',
    usePkce: false,
    docsUrl: 'https://github.com/settings/developers',
  },
  apple: {
    id: 'apple',
    label: 'Apple',
    clientIdEnv: 'APPLE_CLIENT_ID',
    clientSecretEnv: 'APPLE_CLIENT_SECRET',
    usePkce: false,
    docsUrl: 'https://developer.apple.com/account/resources/identifiers/list/serviceId',
  },
  microsoft: {
    id: 'microsoft',
    label: 'Microsoft',
    clientIdEnv: 'MICROSOFT_CLIENT_ID',
    clientSecretEnv: 'MICROSOFT_CLIENT_SECRET',
    usePkce: true,
    docsUrl: 'https://portal.azure.com/#view/Microsoft_AAD_RegisteredApps',
  },
};

async function readUpstreamJson<T>(resp: Response, context: string): Promise<T> {
  const text = await resp.text();
  if (!text.trim()) {
    throw new Error(`${context} returned an empty response (HTTP ${resp.status}).`);
  }
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error(`${context} returned an unexpected non-JSON response (HTTP ${resp.status}).`);
  }
}

export function isOAuthProviderId(value: string): value is OAuthProviderId {
  return value === 'google' || value === 'github' || value === 'apple' || value === 'microsoft';
}

export function getProviderMeta(provider: OAuthProviderId): ProviderMetadata {
  return PROVIDERS[provider];
}

function getProviderCredentials(provider: OAuthProviderId): {
  clientId: string;
  clientSecret: string;
} {
  if (provider === 'github') {
    const clientId = (
      process.env['GITHUB_LOGIN_CLIENT_ID'] ||
      process.env['GITHUB_CLIENT_ID'] ||
      ''
    ).trim();
    const clientSecret = (
      process.env['GITHUB_LOGIN_CLIENT_SECRET'] ||
      process.env['GITHUB_CLIENT_SECRET'] ||
      ''
    ).trim();
    return { clientId, clientSecret };
  }

  const meta = PROVIDERS[provider];
  return {
    clientId: (process.env[meta.clientIdEnv] || '').trim(),
    clientSecret: (process.env[meta.clientSecretEnv] || '').trim(),
  };
}

export function isProviderConfigured(provider: OAuthProviderId): boolean {
  const { clientId, clientSecret } = getProviderCredentials(provider);
  return Boolean(clientId && clientSecret);
}

export function getAllProviderStatuses(
  req?: RequestLike,
): Record<OAuthProviderId, ProviderStatusInfo> {
  const result = {} as Record<OAuthProviderId, ProviderStatusInfo>;
  for (const id of Object.keys(PROVIDERS) as OAuthProviderId[]) {
    const meta = PROVIDERS[id];
    result[id] = {
      id,
      label: meta.label,
      configured: isProviderConfigured(id),
      requiredEnvVars: [meta.clientIdEnv, meta.clientSecretEnv],
      callbackUrl: getRedirectUri(id, req),
      docsUrl: meta.docsUrl,
    };
  }
  return result;
}

export function buildProviderAuthorizeUrl(params: {
  provider: OAuthProviderId;
  state: string;
  codeChallenge: string | null;
  req?: RequestLike;
}): string {
  const { provider, state, codeChallenge, req } = params;
  const { clientId } = getProviderCredentials(provider);
  const redirectUri = getRedirectUri(provider, req);

  if (provider === 'google') {
    const query = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: 'openid email profile',
      state,
      access_type: 'online',
      prompt: 'select_account',
    });
    if (codeChallenge) {
      query.set('code_challenge', codeChallenge);
      query.set('code_challenge_method', 'S256');
    }
    return `https://accounts.google.com/o/oauth2/v2/auth?${query.toString()}`;
  }

  if (provider === 'github') {
    const query = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      scope: 'read:user user:email',
      state,
    });
    return `https://github.com/login/oauth/authorize?${query.toString()}`;
  }

  if (provider === 'apple') {
    const query = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: 'name email',
      response_mode: 'form_post',
      state,
    });
    return `https://appleid.apple.com/auth/authorize?${query.toString()}`;
  }

  // Microsoft Entra ID / Personal + Work accounts
  const tenant = (process.env['MICROSOFT_TENANT_ID'] || 'common').trim() || 'common';
  const query = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    response_mode: 'query',
    scope: 'openid profile email User.Read',
    state,
    prompt: 'select_account',
  });
  if (codeChallenge) {
    query.set('code_challenge', codeChallenge);
    query.set('code_challenge_method', 'S256');
  }
  return `https://login.microsoftonline.com/${encodeURIComponent(tenant)}/oauth2/v2.0/authorize?${query.toString()}`;
}

function decodeJwtPayload(jwt: string): Record<string, unknown> {
  const segments = jwt.split('.');
  if (segments.length < 2) {
    throw new Error('Malformed identity token from provider');
  }
  const jsonStr = Buffer.from(segments[1], 'base64url').toString('utf8');
  return JSON.parse(jsonStr) as Record<string, unknown>;
}

/**
 * Performs server-side OAuth authorization code exchange and fetches the
 * verified user profile from the provider's official API.
 */
export async function exchangeCodeForProfile(params: {
  provider: OAuthProviderId;
  code: string;
  codeVerifier: string | null;
  redirectUriOverride?: string | null;
  appleUserJson?: string;
  req?: RequestLike;
}): Promise<NormalizedOAuthProfile> {
  const { provider, code, codeVerifier, redirectUriOverride, appleUserJson, req } = params;
  const { clientId, clientSecret } = getProviderCredentials(provider);
  const redirectUri = redirectUriOverride || getRedirectUri(provider, req);

  if (!clientId || !clientSecret) {
    throw new Error(`${PROVIDERS[provider].label} OAuth credentials are not configured.`);
  }

  // 1. GOOGLE
  if (provider === 'google') {
    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: clientId,
      client_secret: clientSecret,
      code,
      redirect_uri: redirectUri,
    });
    if (codeVerifier) body.set('code_verifier', codeVerifier);

    const tokenResp = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body,
    });
    const tokenData = await readUpstreamJson<{
      access_token?: string;
      error?: string;
      error_description?: string;
    }>(tokenResp, 'Google token endpoint');
    if (!tokenResp.ok || !tokenData.access_token) {
      throw new Error(tokenData.error_description || tokenData.error || 'Google token exchange failed');
    }

    const userResp = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
      headers: { Authorization: `Bearer ${tokenData.access_token}` },
    });
    const userData = await readUpstreamJson<{
      sub?: string;
      email?: string;
      email_verified?: boolean;
      name?: string;
      picture?: string;
    }>(userResp, 'Google profile endpoint');
    if (!userResp.ok || !userData.sub || !userData.email) {
      throw new Error('Could not retrieve Google user profile');
    }

    return {
      provider: 'google',
      providerUserId: String(userData.sub),
      email: userData.email,
      emailVerified: Boolean(userData.email_verified),
      name: (typeof userData.name === 'string' && userData.name.trim()) || 'Prism User',
      avatarUrl: userData.picture || null,
    };
  }

  // 2. GITHUB
  if (provider === 'github') {
    const tokenResp = await fetch('https://github.com/login/oauth/access_token', {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        code,
        redirect_uri: redirectUri,
      }),
    });
    const tokenData = await readUpstreamJson<{
      access_token?: string;
      error?: string;
      error_description?: string;
    }>(tokenResp, 'GitHub token endpoint');
    if (!tokenResp.ok || !tokenData.access_token) {
      throw new Error(tokenData.error_description || tokenData.error || 'GitHub token exchange failed');
    }

    const ghHeaders = {
      Authorization: `Bearer ${tokenData.access_token}`,
      Accept: 'application/vnd.github+json',
      'User-Agent': 'PRISM-AI-Auth',
    };

    const userResp = await fetch('https://api.github.com/user', { headers: ghHeaders });
    const userData = await readUpstreamJson<{
      id?: number;
      login?: string;
      name?: string;
      email?: string | null;
      avatar_url?: string;
    }>(userResp, 'GitHub profile endpoint');
    if (!userResp.ok || !userData.id) {
      throw new Error('Could not retrieve GitHub user profile');
    }

    let email = userData.email || '';
    let emailVerified = false;
    const emailsResp = await fetch('https://api.github.com/user/emails', { headers: ghHeaders });
    if (emailsResp.ok) {
      const emails = await readUpstreamJson<
        Array<{ email: string; primary: boolean; verified: boolean }>
      >(emailsResp, 'GitHub emails endpoint');
      const primaryVerified =
        emails.find((e) => e.primary && e.verified) || emails.find((e) => e.verified);
      if (primaryVerified) {
        email = primaryVerified.email;
        emailVerified = primaryVerified.verified;
      }
    }
    if (!email) {
      throw new Error('GitHub account has no accessible email address. Ensure user:email scope is granted.');
    }

    return {
      provider: 'github',
      providerUserId: String(userData.id),
      email,
      emailVerified,
      name: userData.name || userData.login || email.split('@')[0],
      avatarUrl: userData.avatar_url || null,
    };
  }

  // 3. APPLE
  if (provider === 'apple') {
    const tokenResp = await fetch('https://appleid.apple.com/auth/token', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: clientId,
        client_secret: clientSecret,
        code,
        redirect_uri: redirectUri,
      }),
    });
    const tokenData = await readUpstreamJson<{
      id_token?: string;
      error?: string;
      error_description?: string;
    }>(tokenResp, 'Apple token endpoint');
    if (!tokenResp.ok || !tokenData.id_token) {
      throw new Error(tokenData.error_description || tokenData.error || 'Apple token exchange failed');
    }

    // Token came directly over TLS from Apple's official token endpoint; verify aud/iss claims
    const claims = decodeJwtPayload(tokenData.id_token);
    if (claims['iss'] !== 'https://appleid.apple.com' || claims['aud'] !== clientId) {
      throw new Error('Invalid Apple identity token claims');
    }
    const sub = typeof claims['sub'] === 'string' ? claims['sub'] : '';
    const email = typeof claims['email'] === 'string' ? claims['email'] : '';
    const emailVerified =
      claims['email_verified'] === true || claims['email_verified'] === 'true';
    if (!sub || !email) {
      throw new Error('Apple identity token did not include user email');
    }

    let name = email.split('@')[0];
    if (appleUserJson) {
      try {
        const parsed = JSON.parse(appleUserJson) as {
          name?: { firstName?: string; lastName?: string };
        };
        const composed = [parsed.name?.firstName, parsed.name?.lastName]
          .filter(Boolean)
          .join(' ')
          .trim();
        if (composed) name = composed;
      } catch {
        // Ignore malformed optional user payload
      }
    }

    return {
      provider: 'apple',
      providerUserId: sub,
      email,
      emailVerified,
      name,
      avatarUrl: null,
    };
  }

  // 4. MICROSOFT
  const tenant = (process.env['MICROSOFT_TENANT_ID'] || 'common').trim() || 'common';
  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    client_id: clientId,
    client_secret: clientSecret,
    code,
    redirect_uri: redirectUri,
    scope: 'openid profile email User.Read',
  });
  if (codeVerifier) body.set('code_verifier', codeVerifier);

  const tokenResp = await fetch(
    `https://login.microsoftonline.com/${encodeURIComponent(tenant)}/oauth2/v2.0/token`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body,
    },
  );
  const tokenData = await readUpstreamJson<{
    access_token?: string;
    error?: string;
    error_description?: string;
  }>(tokenResp, 'Microsoft token endpoint');
  if (!tokenResp.ok || !tokenData.access_token) {
    throw new Error(tokenData.error_description || tokenData.error || 'Microsoft token exchange failed');
  }

  const graphResp = await fetch('https://graph.microsoft.com/v1.0/me', {
    headers: { Authorization: `Bearer ${tokenData.access_token}` },
  });
  const graphData = await readUpstreamJson<{
    id?: string;
    displayName?: string;
    mail?: string | null;
    userPrincipalName?: string;
  }>(graphResp, 'Microsoft Graph profile endpoint');
  const email = graphData.mail || graphData.userPrincipalName || '';
  if (!graphResp.ok || !graphData.id || !email) {
    throw new Error('Could not retrieve Microsoft user profile');
  }

  return {
    provider: 'microsoft',
    providerUserId: String(graphData.id),
    email,
    emailVerified: true,
    name: graphData.displayName || email.split('@')[0],
    avatarUrl: null,
  };
}
