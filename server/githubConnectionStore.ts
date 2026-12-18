import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { GitHubAccountSummary } from '../src/types/contracts';
import { getAppUrl } from './authStore';
import type { OAuthStateFailureReason } from './errorTypes';

const isVercel = process.env['VERCEL'] === '1' || Boolean(process.env['VERCEL_ENV']);
const DEFAULT_DATA_DIR = isVercel ? '/tmp/prism-ai-data' : path.resolve(process.cwd(), '.data');
const STATE_TTL_MS = 10 * 60 * 1000;
const MAX_PENDING_STATES = 500;
const MAX_CONSUMED_JTIS = 2000;
const KV_KEY = 'prism:github:connections:v1';

export interface StoredGitHubConnectionRecord {
  userId: string;
  encryptedAccessToken: string;
  encryptedRefreshToken?: string | null;
  tokenExpiresAt?: string | null;
  scopes: string[];
  account: GitHubAccountSummary;
  connectedAt: string;
  lastVerifiedAt: string;
}

export interface DecryptedGitHubConnection {
  userId: string;
  accessToken: string;
  refreshToken: string | null;
  tokenExpiresAt: string | null;
  scopes: string[];
  account: GitHubAccountSummary;
  connectedAt: string;
  lastVerifiedAt: string;
}

interface EncryptedGitHubStatePayload {
  v: 1;
  purpose: 'github-connect';
  jti: string;
  prismUserId: string;
  nonceHash: string;
  redirectUri: string;
  exp: number;
}

interface PersistedConnectionsFile {
  connections: StoredGitHubConnectionRecord[];
  consumedJtis: Array<{ jti: string; expiresAt: number }>;
}

interface GlobalGitHubStore {
  connectionsByUserId: Map<string, StoredGitHubConnectionRecord>;
  consumedJtis: Map<string, number>;
  fallbackKey: Buffer | null;
  dataDir: string;
  initialized: boolean;
  lastKvSyncAt: number;
}

const globalRef = globalThis as typeof globalThis & {
  __prismGitHubConnStore?: GlobalGitHubStore;
};

function getStore(): GlobalGitHubStore {
  if (!globalRef.__prismGitHubConnStore) {
    globalRef.__prismGitHubConnStore = {
      connectionsByUserId: new Map(),
      consumedJtis: new Map(),
      fallbackKey: null,
      dataDir: DEFAULT_DATA_DIR,
      initialized: false,
      lastKvSyncAt: 0,
    };
  }
  const store = globalRef.__prismGitHubConnStore;
  if (!store.initialized) {
    store.initialized = true;
    loadFromDisk(store);
  }
  return store;
}

function getDbFilePath(store: GlobalGitHubStore): string {
  return path.join(store.dataDir, 'prism-github-connections.json');
}

function getLocalKeyFilePath(store: GlobalGitHubStore): string {
  return path.join(store.dataDir, '.prism-github-enc.key');
}

function ensureDataDir(dir: string): void {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
}

function getTokenEncryptionKey(): Buffer {
  const configured = (process.env['AUTH_SECRET'] || '').trim();
  if (configured.length >= 16) {
    return crypto
      .createHash('sha256')
      .update(`prism-github-token-enc-v1:${configured}`, 'utf8')
      .digest();
  }

  const store = getStore();
  if (store.fallbackKey) {
    return store.fallbackKey;
  }

  if (!isVercel) {
    try {
      ensureDataDir(store.dataDir);
      const keyFile = getLocalKeyFilePath(store);
      if (fs.existsSync(keyFile)) {
        const hex = fs.readFileSync(keyFile, 'utf8').trim();
        if (/^[a-f0-9]{64}$/i.test(hex)) {
          store.fallbackKey = Buffer.from(hex, 'hex');
          return store.fallbackKey;
        }
      }
      const generated = crypto.randomBytes(32);
      fs.writeFileSync(keyFile, generated.toString('hex'), { encoding: 'utf8', mode: 0o600 });
      store.fallbackKey = generated;
      return generated;
    } catch {
      // Fallback to memory key if local FS is read-only
    }
  }

  store.fallbackKey = crypto.randomBytes(32);
  return store.fallbackKey;
}

export function encryptSecretToken(plaintext: string): string {
  const key = getTokenEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `ght1.${iv.toString('base64url')}.${authTag.toString('base64url')}.${ciphertext.toString('base64url')}`;
}

export function decryptSecretToken(encrypted: string): string | null {
  if (!encrypted || !encrypted.startsWith('ght1.')) return null;
  const parts = encrypted.split('.');
  if (parts.length !== 4) return null;
  try {
    const key = getTokenEncryptionKey();
    const iv = Buffer.from(parts[1], 'base64url');
    const authTag = Buffer.from(parts[2], 'base64url');
    const ciphertext = Buffer.from(parts[3], 'base64url');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(authTag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  } catch {
    return null;
  }
}

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

function constantTimeEqualHex(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
  } catch {
    return false;
  }
}

function getKvConfig(): { url: string; token: string } | null {
  const url = (
    process.env['KV_REST_API_URL'] ||
    process.env['UPSTASH_REDIS_REST_URL'] ||
    ''
  )
    .trim()
    .replace(/\/+$/, '');
  const token = (
    process.env['KV_REST_API_TOKEN'] ||
    process.env['UPSTASH_REDIS_REST_TOKEN'] ||
    ''
  ).trim();
  if (!url || !token) return null;
  return { url, token };
}

function serializeStore(store: GlobalGitHubStore): PersistedConnectionsFile {
  const now = Date.now();
  return {
    connections: Array.from(store.connectionsByUserId.values()),
    consumedJtis: Array.from(store.consumedJtis.entries())
      .filter(([, exp]) => exp > now)
      .map(([jti, expiresAt]) => ({ jti, expiresAt })),
  };
}

function hydrateStore(store: GlobalGitHubStore, parsed: Partial<PersistedConnectionsFile>): void {
  const now = Date.now();
  if (Array.isArray(parsed.connections)) {
    for (const conn of parsed.connections) {
      if (!conn?.userId || !conn?.encryptedAccessToken || !conn?.account?.login) continue;
      store.connectionsByUserId.set(conn.userId, conn);
    }
  }
  if (Array.isArray(parsed.consumedJtis)) {
    for (const item of parsed.consumedJtis) {
      if (item?.jti && typeof item.expiresAt === 'number' && item.expiresAt > now) {
        store.consumedJtis.set(item.jti, item.expiresAt);
      }
    }
  }
}

function loadFromDisk(store: GlobalGitHubStore): void {
  try {
    const dbFile = getDbFilePath(store);
    if (!fs.existsSync(dbFile)) return;
    const raw = fs.readFileSync(dbFile, 'utf8');
    if (!raw.trim()) return;
    const parsed = JSON.parse(raw) as Partial<PersistedConnectionsFile>;
    hydrateStore(store, parsed);
  } catch {
    // Non-fatal
  }
}

function persistToDisk(store: GlobalGitHubStore): void {
  try {
    ensureDataDir(store.dataDir);
    fs.writeFileSync(getDbFilePath(store), JSON.stringify(serializeStore(store), null, 2), {
      encoding: 'utf8',
      mode: 0o600,
    });
  } catch {
    // Ignore read-only FS failures
  }
}

async function kvSyncFromRemote(store: GlobalGitHubStore, force = false): Promise<void> {
  const kv = getKvConfig();
  if (!kv) return;
  const now = Date.now();
  if (!force && now - store.lastKvSyncAt < 3000) return;
  store.lastKvSyncAt = now;
  try {
    const resp = await fetch(`${kv.url}/get/${encodeURIComponent(KV_KEY)}`, {
      headers: { Authorization: `Bearer ${kv.token}` },
      signal: AbortSignal.timeout(5000),
    });
    if (!resp.ok) return;
    const body = (await resp.json()) as { result?: string | null };
    if (!body?.result) return;
    const parsed = JSON.parse(body.result) as Partial<PersistedConnectionsFile>;
    hydrateStore(store, parsed);
  } catch {
    // Non-fatal
  }
}

async function flushStore(store: GlobalGitHubStore): Promise<void> {
  persistToDisk(store);
  const kv = getKvConfig();
  if (!kv) return;
  try {
    const payload = JSON.stringify(serializeStore(store));
    await fetch(`${kv.url}/set/${encodeURIComponent(KV_KEY)}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${kv.token}`,
        'Content-Type': 'application/json',
      },
      body: payload,
      signal: AbortSignal.timeout(5000),
    });
  } catch {
    // Non-fatal
  }
}

export async function saveUserGitHubConnection(params: {
  userId: string;
  accessToken: string;
  refreshToken?: string | null;
  tokenExpiresAt?: string | null;
  scopes: string[];
  account: GitHubAccountSummary;
}): Promise<DecryptedGitHubConnection> {
  const store = getStore();
  await kvSyncFromRemote(store);

  const nowIso = new Date().toISOString();
  const existing = store.connectionsByUserId.get(params.userId);
  const record: StoredGitHubConnectionRecord = {
    userId: params.userId,
    encryptedAccessToken: encryptSecretToken(params.accessToken),
    encryptedRefreshToken: params.refreshToken ? encryptSecretToken(params.refreshToken) : null,
    tokenExpiresAt: params.tokenExpiresAt || null,
    scopes: Array.from(new Set(params.scopes.map((s) => s.trim()).filter(Boolean))),
    account: params.account,
    connectedAt: existing?.connectedAt || nowIso,
    lastVerifiedAt: nowIso,
  };

  store.connectionsByUserId.set(params.userId, record);
  await flushStore(store);

  return {
    userId: record.userId,
    accessToken: params.accessToken,
    refreshToken: params.refreshToken || null,
    tokenExpiresAt: record.tokenExpiresAt || null,
    scopes: record.scopes,
    account: record.account,
    connectedAt: record.connectedAt,
    lastVerifiedAt: record.lastVerifiedAt,
  };
}

export async function getUserGitHubConnection(
  userId: string,
): Promise<DecryptedGitHubConnection | null> {
  if (!userId) return null;
  const store = getStore();
  await kvSyncFromRemote(store);

  const record = store.connectionsByUserId.get(userId);
  if (!record) return null;

  const accessToken = decryptSecretToken(record.encryptedAccessToken);
  if (!accessToken) {
    return null;
  }

  const refreshToken = record.encryptedRefreshToken
    ? decryptSecretToken(record.encryptedRefreshToken)
    : null;

  return {
    userId: record.userId,
    accessToken,
    refreshToken,
    tokenExpiresAt: record.tokenExpiresAt || null,
    scopes: record.scopes || [],
    account: record.account,
    connectedAt: record.connectedAt,
    lastVerifiedAt: record.lastVerifiedAt,
  };
}

export async function touchUserGitHubVerification(
  userId: string,
  updates?: { account?: GitHubAccountSummary; scopes?: string[] },
): Promise<void> {
  const store = getStore();
  const record = store.connectionsByUserId.get(userId);
  if (!record) return;

  record.lastVerifiedAt = new Date().toISOString();
  if (updates?.account) {
    record.account = updates.account;
  }
  if (updates?.scopes && updates.scopes.length > 0) {
    record.scopes = Array.from(new Set(updates.scopes.map((s) => s.trim()).filter(Boolean)));
  }
  store.connectionsByUserId.set(userId, record);
  await flushStore(store);
}

export async function deleteUserGitHubConnection(userId: string): Promise<boolean> {
  if (!userId) return false;
  const store = getStore();
  await kvSyncFromRemote(store);
  const removed = store.connectionsByUserId.delete(userId);
  if (removed) {
    await flushStore(store);
  }
  return removed;
}

// ---------------------------------------------------------------------------
// GitHub Connection OAuth State (strictly bound to PRISM User + Browser Nonce)
// ---------------------------------------------------------------------------

export function createGitHubConnectState(
  prismUserId: string,
  redirectUri: string,
): { state: string; nonce: string } {
  const store = getStore();
  const now = Date.now();

  for (const [jti, exp] of store.consumedJtis.entries()) {
    if (exp <= now) store.consumedJtis.delete(jti);
  }
  while (store.consumedJtis.size > MAX_CONSUMED_JTIS) {
    const oldest = store.consumedJtis.keys().next().value;
    if (!oldest) break;
    store.consumedJtis.delete(oldest);
  }

  const jti = crypto.randomBytes(16).toString('hex');
  const nonce = crypto.randomBytes(32).toString('hex');
  const nonceHash = sha256Hex(nonce);

  const payload: EncryptedGitHubStatePayload = {
    v: 1,
    purpose: 'github-connect',
    jti,
    prismUserId,
    nonceHash,
    redirectUri,
    exp: now + STATE_TTL_MS,
  };

  const state = encryptSecretToken(JSON.stringify(payload));
  if (store.consumedJtis.size > MAX_PENDING_STATES * 4) {
    // Housekeeping bounded above
  }

  return { state, nonce };
}

export async function consumeGitHubConnectState(
  incomingState: string | undefined,
  cookieNonce: string | undefined,
): Promise<{
  valid: boolean;
  prismUserId: string | null;
  redirectUri: string | null;
  reason?: OAuthStateFailureReason;
}> {
  if (!incomingState) {
    return { valid: false, prismUserId: null, redirectUri: null, reason: 'missing_state' };
  }
  if (!cookieNonce) {
    return { valid: false, prismUserId: null, redirectUri: null, reason: 'missing_nonce_cookie' };
  }

  const store = getStore();
  await kvSyncFromRemote(store);
  const now = Date.now();

  for (const [k, exp] of store.consumedJtis.entries()) {
    if (exp <= now) store.consumedJtis.delete(k);
  }

  const decryptedJson = decryptSecretToken(incomingState);
  if (!decryptedJson) {
    return { valid: false, prismUserId: null, redirectUri: null, reason: 'decrypt_failed' };
  }

  let parsed: EncryptedGitHubStatePayload;
  try {
    parsed = JSON.parse(decryptedJson) as EncryptedGitHubStatePayload;
  } catch {
    return { valid: false, prismUserId: null, redirectUri: null, reason: 'malformed_state' };
  }

  if (
    parsed.v !== 1 ||
    parsed.purpose !== 'github-connect' ||
    !parsed.jti ||
    !parsed.prismUserId ||
    !parsed.nonceHash ||
    !parsed.redirectUri ||
    typeof parsed.exp !== 'number'
  ) {
    return { valid: false, prismUserId: null, redirectUri: null, reason: 'malformed_state' };
  }

  if (store.consumedJtis.has(parsed.jti)) {
    return { valid: false, prismUserId: null, redirectUri: null, reason: 'replayed_state' };
  }

  store.consumedJtis.set(parsed.jti, parsed.exp);

  if (parsed.exp <= now) {
    await flushStore(store);
    return { valid: false, prismUserId: null, redirectUri: null, reason: 'expired_state' };
  }

  const actualNonceHash = sha256Hex(cookieNonce);
  if (!constantTimeEqualHex(parsed.nonceHash, actualNonceHash)) {
    await flushStore(store);
    return { valid: false, prismUserId: null, redirectUri: null, reason: 'nonce_mismatch' };
  }

  await flushStore(store);
  return {
    valid: true,
    prismUserId: parsed.prismUserId,
    redirectUri: parsed.redirectUri,
  };
}

// ---------------------------------------------------------------------------
// GitHub OAuth & App Config Helpers
// ---------------------------------------------------------------------------

let cachedResolvedAppSlug = '';

export function setResolvedGitHubAppSlug(slug: string): void {
  const cleaned = slug.trim();
  if (cleaned) {
    cachedResolvedAppSlug = cleaned;
  }
}

function normalizeOriginUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (/^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(trimmed)) return `http://${trimmed}`;
  return `https://${trimmed}`;
}

function isLocalhostUrl(urlStr: string): boolean {
  try {
    const parsed = new URL(urlStr);
    return (
      parsed.hostname === 'localhost' ||
      parsed.hostname === '127.0.0.1' ||
      parsed.hostname === '::1'
    );
  } catch {
    return true;
  }
}

function isVercelPreviewUrl(urlStr: string): boolean {
  try {
    const parsed = new URL(urlStr);
    const currentPreviewHost = (process.env['VERCEL_URL'] || '').trim().toLowerCase();
    const prodHost = (process.env['VERCEL_PROJECT_PRODUCTION_URL'] || '').trim().toLowerCase();
    const host = parsed.hostname.toLowerCase();
    if (prodHost && host === prodHost) return false;
    if (currentPreviewHost && host === currentPreviewHost && currentPreviewHost !== prodHost) {
      return true;
    }
    return /-git-[a-z0-9-]+\.vercel\.app$/i.test(host);
  } catch {
    return false;
  }
}

export function resolveGitHubAppBaseUrl(req?: Parameters<typeof getAppUrl>[0]): string {
  const isVercelProd = process.env['VERCEL_ENV'] === 'production';

  if (isVercelProd) {
    const vercelProd = normalizeOriginUrl(process.env['VERCEL_PROJECT_PRODUCTION_URL'] || '');
    if (vercelProd && !isLocalhostUrl(vercelProd)) {
      return vercelProd;
    }

    const configuredAppUrl = normalizeOriginUrl(process.env['APP_URL'] || '');
    if (
      configuredAppUrl &&
      !isLocalhostUrl(configuredAppUrl) &&
      !isVercelPreviewUrl(configuredAppUrl)
    ) {
      return configuredAppUrl;
    }
  }

  const resolved = normalizeOriginUrl(getAppUrl(req));
  if (isVercelProd && (isLocalhostUrl(resolved) || isVercelPreviewUrl(resolved))) {
    const fallbackShared = normalizeOriginUrl(process.env['SHARED_APP_URL'] || '');
    if (fallbackShared && !isLocalhostUrl(fallbackShared) && !isVercelPreviewUrl(fallbackShared)) {
      return fallbackShared;
    }
  }
  return resolved;
}

export function resolveGitHubAppCallbackUrl(req?: Parameters<typeof getAppUrl>[0]): string {
  const candidates = [
    process.env['GITHUB_APP_REDIRECT_URI'],
    process.env['GITHUB_REDIRECT_URI'],
    process.env['GITHUB_CALLBACK_URL'],
  ];

  for (const rawCandidate of candidates) {
    const explicit = (rawCandidate || '').trim().replace(/\/+$/, '');
    if (!explicit) continue;
    try {
      const parsed = new URL(explicit);
      // Never allow the PRISM AI account login callback (/auth/callback/github) to hijack GitHub App repo authorization
      if (/\/auth\/callback\/github$/i.test(parsed.pathname.replace(/\/+$/, ''))) {
        continue;
      }
      const isProd =
        process.env['VERCEL_ENV'] === 'production' || process.env['NODE_ENV'] === 'production';
      if (
        !isProd ||
        (parsed.protocol === 'https:' && !isLocalhostUrl(explicit) && !isVercelPreviewUrl(explicit))
      ) {
        return parsed.toString().replace(/\/+$/, '');
      }
    } catch {
      // Try next candidate or fall through to canonical resolver
    }
  }

  const baseUrl = resolveGitHubAppBaseUrl(req).replace(/\/+$/, '');
  return `${baseUrl}/api/integrations/github/callback`;
}

export function getGitHubAppPrivateKey(): string | null {
  let raw = (process.env['GITHUB_PRIVATE_KEY'] || '').trim();
  if (!raw) return null;
  if (
    (raw.startsWith('"') && raw.endsWith('"')) ||
    (raw.startsWith("'") && raw.endsWith("'"))
  ) {
    raw = raw.slice(1, -1);
  }
  const normalized = raw.replace(/\\r\\n/g, '\n').replace(/\\n/g, '\n').trim();
  if (!normalized.includes('BEGIN') || !normalized.includes('PRIVATE KEY')) {
    return null;
  }
  return normalized;
}

export function getGitHubConnectConfig(req?: Parameters<typeof getAppUrl>[0]): {
  clientId: string;
  clientSecret: string;
  oauthConfigured: boolean;
  appId: string;
  appSlug: string;
  privateKeyConfigured: boolean;
  appConfigured: boolean;
  callbackUrl: string;
  installUrl: string | null;
  grantAccessUrl: string | null;
} {
  const clientId = (
    process.env['GITHUB_APP_CLIENT_ID'] ||
    process.env['GITHUB_CLIENT_ID'] ||
    ''
  ).trim();
  const clientSecret = (
    process.env['GITHUB_APP_CLIENT_SECRET'] ||
    process.env['GITHUB_CLIENT_SECRET'] ||
    ''
  ).trim();
  const appId = (process.env['GITHUB_APP_ID'] || '').trim();
  const appSlug = (process.env['GITHUB_APP_SLUG'] || cachedResolvedAppSlug || '').trim();
  const privateKeyConfigured = Boolean(getGitHubAppPrivateKey());
  const oauthConfigured = Boolean(clientId && clientSecret);
  const appConfigured = Boolean(appSlug || appId);

  const callbackUrl = resolveGitHubAppCallbackUrl(req);
  const installUrl = appSlug
    ? `https://github.com/apps/${encodeURIComponent(appSlug)}/installations/new`
    : appId
      ? 'https://github.com/settings/installations'
      : null;

  const grantAccessUrl = installUrl
    ? installUrl
    : clientId
      ? `https://github.com/settings/connections/applications/${encodeURIComponent(clientId)}`
      : null;

  return {
    clientId,
    clientSecret,
    oauthConfigured,
    appId,
    appSlug,
    privateKeyConfigured,
    appConfigured,
    callbackUrl,
    installUrl,
    grantAccessUrl,
  };
}

export function renderGitHubConnectCallbackHtml(
  success: boolean,
  loginOrError: string,
  errorCode?: string,
): string {
  const payload = success
    ? { type: 'GITHUB_CONNECT_SUCCESS', login: loginOrError }
    : {
        type: 'GITHUB_CONNECT_ERROR',
        error: loginOrError || 'GitHub authorization failed.',
        ...(errorCode ? { code: errorCode } : {}),
      };

  const safeJson = JSON.stringify(payload).replace(/</g, '\\u003c');
  const statusText = success
    ? 'GitHub account connected to PRISM AI. Returning to your workspace...'
    : 'Could not connect GitHub. You may close this window and try again.';

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>PRISM AI — GitHub Connection</title>
    <style>
      body {
        margin: 0;
        min-height: 100vh;
        display: flex;
        align-items: center;
        justify-content: center;
        background: #060708;
        color: #e4e4e7;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
        text-align: center;
        padding: 24px;
      }
      p { font-size: 14px; opacity: 0.85; max-width: 360px; line-height: 1.5; }
    </style>
  </head>
  <body>
    <script>
      (function () {
        var msg = ${safeJson};
        try {
          if (window.opener) {
            window.opener.postMessage(msg, window.location.origin);
            window.close();
            return;
          }
        } catch (e) {}
        if (msg.type === 'GITHUB_CONNECT_SUCCESS') {
          window.location.href = '/?github_connect=success&github_login=' + encodeURIComponent(msg.login || '') + '#/app';
        } else {
          var codeParam = msg.code ? '&github_error_code=' + encodeURIComponent(msg.code) : '';
          window.location.href = '/?github_connect=error&github_error=' + encodeURIComponent(msg.error || 'GitHub authorization failed.') + codeParam + '#/app';
        }
      })();
    </script>
    <p>${statusText}</p>
  </body>
</html>`;
}

export function renderGitHubSetupCallbackHtml(
  success: boolean,
  message: string,
  installationId?: string,
): string {
  const payload = {
    type: success ? 'GITHUB_APP_INSTALL_UPDATED' : 'GITHUB_CONNECT_ERROR',
    ...(success
      ? { installationId: installationId || null, message }
      : { error: message, code: 'OAUTH_CALLBACK_FAILED' }),
  };
  const safeJson = JSON.stringify(payload).replace(/</g, '\\u003c');
  const safeHeading = success
    ? 'GitHub App installation updated. Returning to PRISM AI...'
    : 'Unable to verify GitHub App installation. You may close this window.';

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>PRISM AI — GitHub App Setup</title>
    <style>
      body {
        margin: 0;
        min-height: 100vh;
        display: flex;
        align-items: center;
        justify-content: center;
        background: #060708;
        color: #e4e4e7;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
        text-align: center;
        padding: 24px;
      }
      p { font-size: 14px; opacity: 0.85; max-width: 380px; line-height: 1.5; }
    </style>
  </head>
  <body>
    <script>
      (function () {
        var msg = ${safeJson};
        try {
          if (window.opener) {
            window.opener.postMessage(msg, window.location.origin);
            window.close();
            return;
          }
        } catch (e) {}
        if (msg.type === 'GITHUB_APP_INSTALL_UPDATED') {
          window.location.href = '/?github_connect=installed&installation_id=' + encodeURIComponent(msg.installationId || '') + '#/app';
        } else {
          window.location.href = '/?github_connect=error&github_error=' + encodeURIComponent(msg.error || 'GitHub App setup failed.') + '&github_error_code=OAUTH_CALLBACK_FAILED#/app';
        }
      })();
    </script>
    <p>${safeHeading}</p>
  </body>
</html>`;
}

export function __setGitHubStoreDataDirForTests(customDir: string): void {
  const store = getStore();
  store.dataDir = customDir;
  store.connectionsByUserId.clear();
  store.consumedJtis.clear();
  store.fallbackKey = null;
  store.initialized = true;
  loadFromDisk(store);
}
