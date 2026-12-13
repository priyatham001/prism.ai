import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export type OAuthProviderId = 'google' | 'github' | 'apple' | 'microsoft';
export type AuthProviderId = OAuthProviderId | 'email';

export interface LinkedProvider {
  provider: OAuthProviderId;
  providerUserId: string;
  email: string;
  linkedAt: string;
}

export interface StoredUser {
  id: string;
  name: string;
  email: string; // normalized lowercase
  passwordHash: string | null; // scrypt$<salt>$<hex> or null for OAuth-only users
  emailVerified: boolean;
  avatarUrl: string | null;
  providers: LinkedProvider[];
  createdAt: string;
  updatedAt: string;
}

export interface PublicUser {
  id: string;
  name: string;
  email: string;
  emailVerified: boolean;
  avatarUrl: string | null;
  providers: AuthProviderId[];
  createdAt: string;
}

interface PendingOAuthState {
  provider: OAuthProviderId;
  nonceHash: string;
  codeVerifier: string | null;
  expiresAt: number;
}

interface SessionRecord {
  userId: string;
  expiresAt: number;
  createdAt: number;
}

interface ActionTokenRecord {
  userId: string;
  email: string;
  purpose: 'verify-email' | 'reset-password';
  expiresAt: number;
}

interface PersistedDb {
  users: StoredUser[];
  sessions: Array<{ tokenHash: string; record: SessionRecord }>;
  actionTokens: Array<{ tokenHash: string; record: ActionTokenRecord }>;
}

const STATE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const MAX_PENDING_STATES = 1000;
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const MAX_SESSIONS = 5000;
const VERIFY_TOKEN_TTL_MS = 60 * 60 * 1000; // 1 hour
const RESET_TOKEN_TTL_MS = 30 * 60 * 1000; // 30 minutes
const MAX_ACTION_TOKENS = 2000;

export const STATE_COOKIE_NAME = 'prism_oauth_state_nonce';
export const SESSION_COOKIE_NAME = 'prism_session';

const DATA_DIR = path.resolve(process.cwd(), '.data');
const DB_FILE = path.join(DATA_DIR, 'prism-auth-db.json');

interface GlobalAuthStore {
  usersById: Map<string, StoredUser>;
  userIdByEmail: Map<string, string>;
  userIdByProviderKey: Map<string, string>;
  sessionsByHash: Map<string, SessionRecord>;
  actionTokensByHash: Map<string, ActionTokenRecord>;
  pendingOAuthStates: Map<string, PendingOAuthState>;
  rateLimits: Map<string, { count: number; resetAt: number }>;
  initialized: boolean;
}

const globalRef = globalThis as typeof globalThis & {
  __prismAuthStore?: GlobalAuthStore;
};

function getStore(): GlobalAuthStore {
  if (!globalRef.__prismAuthStore) {
    globalRef.__prismAuthStore = {
      usersById: new Map(),
      userIdByEmail: new Map(),
      userIdByProviderKey: new Map(),
      sessionsByHash: new Map(),
      actionTokensByHash: new Map(),
      pendingOAuthStates: new Map(),
      rateLimits: new Map(),
      initialized: false,
    };
  }
  const store = globalRef.__prismAuthStore;
  if (!store.initialized) {
    store.initialized = true;
    loadFromDisk(store);
  }
  return store;
}

function loadFromDisk(store: GlobalAuthStore): void {
  try {
    if (!fs.existsSync(DB_FILE)) return;
    const raw = fs.readFileSync(DB_FILE, 'utf8');
    const parsed = JSON.parse(raw) as Partial<PersistedDb>;
    const now = Date.now();

    if (Array.isArray(parsed.users)) {
      for (const u of parsed.users) {
        if (!u?.id || !u?.email) continue;
        store.usersById.set(u.id, u);
        store.userIdByEmail.set(u.email.toLowerCase(), u.id);
        for (const p of u.providers || []) {
          store.userIdByProviderKey.set(`${p.provider}:${p.providerUserId}`, u.id);
        }
      }
    }

    if (Array.isArray(parsed.sessions)) {
      for (const s of parsed.sessions) {
        if (s?.tokenHash && s?.record && s.record.expiresAt > now) {
          store.sessionsByHash.set(s.tokenHash, s.record);
        }
      }
    }

    if (Array.isArray(parsed.actionTokens)) {
      for (const t of parsed.actionTokens) {
        if (t?.tokenHash && t?.record && t.record.expiresAt > now) {
          store.actionTokensByHash.set(t.tokenHash, t.record);
        }
      }
    }
  } catch {
    // Start cleanly if store file is unreadable or corrupt
  }
}

function persistToDisk(store: GlobalAuthStore): void {
  try {
    const resolvedDb = path.resolve(DB_FILE);
    if (!resolvedDb.startsWith(DATA_DIR + path.sep)) return;
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
    }
    const now = Date.now();
    const payload: PersistedDb = {
      users: Array.from(store.usersById.values()),
      sessions: Array.from(store.sessionsByHash.entries())
        .filter(([, r]) => r.expiresAt > now)
        .map(([tokenHash, record]) => ({ tokenHash, record })),
      actionTokens: Array.from(store.actionTokensByHash.entries())
        .filter(([, r]) => r.expiresAt > now)
        .map(([tokenHash, record]) => ({ tokenHash, record })),
    };

    const tmpFile = `${resolvedDb}.${crypto.randomBytes(6).toString('hex')}.tmp`;
    fs.writeFileSync(tmpFile, JSON.stringify(payload, null, 2), { mode: 0o600 });
    fs.renameSync(tmpFile, resolvedDb);
  } catch {
    // In-memory store remains authoritative even if filesystem is read-only
  }
}

export function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

export function constantTimeEqualHex(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  return bufA.length === bufB.length && crypto.timingSafeEqual(bufA, bufB);
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function isValidEmail(email: string): boolean {
  if (email.length > 254) return false;
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email);
}

export function validatePasswordStrength(password: string): {
  valid: boolean;
  reason?: string;
} {
  if (typeof password !== 'string' || password.length < 8) {
    return { valid: false, reason: 'Password must be at least 8 characters long.' };
  }
  if (password.length > 128) {
    return { valid: false, reason: 'Password must be 128 characters or fewer.' };
  }
  const hasLetter = /[A-Za-z]/.test(password);
  const hasNumberOrSymbol = /[0-9!@#$%^&*()_+\-=[\]{};':"\\|,.<>/?`~]/.test(password);
  if (!hasLetter || !hasNumberOrSymbol) {
    return {
      valid: false,
      reason: 'Password must include at least one letter and one number or symbol.',
    };
  }
  return { valid: true };
}

export function hashPassword(password: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const salt = crypto.randomBytes(16).toString('hex');
    crypto.scrypt(password, salt, 64, { N: 16384, r: 8, p: 1 }, (err, derivedKey) => {
      if (err) return reject(err);
      resolve(`scrypt$${salt}$${derivedKey.toString('hex')}`);
    });
  });
}

export function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  return new Promise((resolve) => {
    const parts = storedHash.split('$');
    if (parts.length !== 3 || parts[0] !== 'scrypt') {
      return resolve(false);
    }
    const [, salt, hashHex] = parts;
    crypto.scrypt(password, salt, 64, { N: 16384, r: 8, p: 1 }, (err, derivedKey) => {
      if (err) return resolve(false);
      const expected = Buffer.from(hashHex, 'hex');
      if (expected.length !== derivedKey.length) return resolve(false);
      resolve(crypto.timingSafeEqual(expected, derivedKey));
    });
  });
}

export function toPublicUser(user: StoredUser): PublicUser {
  const providerSet = new Set<AuthProviderId>();
  if (user.passwordHash) providerSet.add('email');
  for (const p of user.providers) providerSet.add(p.provider);
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    emailVerified: user.emailVerified,
    avatarUrl: user.avatarUrl,
    providers: Array.from(providerSet),
    createdAt: user.createdAt,
  };
}

export function findUserByEmail(email: string): StoredUser | null {
  const store = getStore();
  const id = store.userIdByEmail.get(normalizeEmail(email));
  return id ? store.usersById.get(id) ?? null : null;
}

export function findUserById(id: string): StoredUser | null {
  const store = getStore();
  return store.usersById.get(id) ?? null;
}

export async function createEmailUser(params: {
  name: string;
  email: string;
  password: string;
}): Promise<StoredUser> {
  const store = getStore();
  const normalized = normalizeEmail(params.email);
  if (store.userIdByEmail.has(normalized)) {
    throw new Error('ACCOUNT_EXISTS');
  }

  const now = new Date().toISOString();
  const passwordHash = await hashPassword(params.password);
  const user: StoredUser = {
    id: `usr_${crypto.randomBytes(12).toString('hex')}`,
    name: params.name.trim(),
    email: normalized,
    passwordHash,
    emailVerified: false,
    avatarUrl: null,
    providers: [],
    createdAt: now,
    updatedAt: now,
  };

  store.usersById.set(user.id, user);
  store.userIdByEmail.set(normalized, user.id);
  persistToDisk(store);
  return user;
}

/**
 * Finds or creates a user from a verified OAuth profile while strictly preventing
 * duplicate accounts across providers and email/password accounts.
 */
export function upsertOAuthUser(profile: {
  provider: OAuthProviderId;
  providerUserId: string;
  email: string;
  emailVerified: boolean;
  name: string;
  avatarUrl: string | null;
}): StoredUser {
  const store = getStore();
  const providerKey = `${profile.provider}:${profile.providerUserId}`;
  const normalizedEmail = normalizeEmail(profile.email);
  const now = new Date().toISOString();

  // 1. Existing user already linked with this exact provider identity
  const existingIdByProvider = store.userIdByProviderKey.get(providerKey);
  if (existingIdByProvider) {
    const existing = store.usersById.get(existingIdByProvider);
    if (existing) {
      if (profile.avatarUrl && !existing.avatarUrl) existing.avatarUrl = profile.avatarUrl;
      if (profile.emailVerified && !existing.emailVerified) existing.emailVerified = true;
      existing.updatedAt = now;
      persistToDisk(store);
      return existing;
    }
  }

  // 2. Existing user with matching email -> link provider cleanly (prevents duplicate accounts!)
  const existingIdByEmail = store.userIdByEmail.get(normalizedEmail);
  if (existingIdByEmail) {
    const existing = store.usersById.get(existingIdByEmail);
    if (existing) {
      const alreadyLinked = existing.providers.some(
        (p) => p.provider === profile.provider && p.providerUserId === profile.providerUserId,
      );
      if (!alreadyLinked) {
        existing.providers.push({
          provider: profile.provider,
          providerUserId: profile.providerUserId,
          email: normalizedEmail,
          linkedAt: now,
        });
      }
      store.userIdByProviderKey.set(providerKey, existing.id);
      if (profile.emailVerified) existing.emailVerified = true;
      if (profile.avatarUrl && !existing.avatarUrl) existing.avatarUrl = profile.avatarUrl;
      existing.updatedAt = now;
      persistToDisk(store);
      return existing;
    }
  }

  // 3. Brand-new user via OAuth
  const user: StoredUser = {
    id: `usr_${crypto.randomBytes(12).toString('hex')}`,
    name: profile.name.trim() || normalizedEmail.split('@')[0],
    email: normalizedEmail,
    passwordHash: null,
    emailVerified: profile.emailVerified,
    avatarUrl: profile.avatarUrl,
    providers: [
      {
        provider: profile.provider,
        providerUserId: profile.providerUserId,
        email: normalizedEmail,
        linkedAt: now,
      },
    ],
    createdAt: now,
    updatedAt: now,
  };

  store.usersById.set(user.id, user);
  store.userIdByEmail.set(normalizedEmail, user.id);
  store.userIdByProviderKey.set(providerKey, user.id);
  persistToDisk(store);
  return user;
}

export function markUserEmailVerified(userId: string): StoredUser | null {
  const store = getStore();
  const user = store.usersById.get(userId);
  if (!user) return null;
  user.emailVerified = true;
  user.updatedAt = new Date().toISOString();
  persistToDisk(store);
  return user;
}

export async function updateUserPassword(userId: string, newPassword: string): Promise<boolean> {
  const store = getStore();
  const user = store.usersById.get(userId);
  if (!user) return false;
  user.passwordHash = await hashPassword(newPassword);
  user.emailVerified = true;
  user.updatedAt = new Date().toISOString();

  // Revoke all existing sessions for security upon password change
  for (const [hash, rec] of store.sessionsByHash.entries()) {
    if (rec.userId === userId) {
      store.sessionsByHash.delete(hash);
    }
  }
  persistToDisk(store);
  return true;
}

// ---------------------------------------------------------------------------
// Single-Use Action Tokens (Email Verification & Password Recovery)
// ---------------------------------------------------------------------------

export function createActionToken(
  user: StoredUser,
  purpose: 'verify-email' | 'reset-password',
): string {
  const store = getStore();
  const now = Date.now();

  for (const [k, v] of store.actionTokensByHash.entries()) {
    if (v.expiresAt <= now || (v.userId === user.id && v.purpose === purpose)) {
      store.actionTokensByHash.delete(k);
    }
  }
  while (store.actionTokensByHash.size >= MAX_ACTION_TOKENS) {
    const oldest = store.actionTokensByHash.keys().next().value;
    if (!oldest) break;
    store.actionTokensByHash.delete(oldest);
  }

  const rawToken = crypto.randomBytes(32).toString('base64url');
  const tokenHash = sha256Hex(rawToken);
  const ttl = purpose === 'verify-email' ? VERIFY_TOKEN_TTL_MS : RESET_TOKEN_TTL_MS;

  store.actionTokensByHash.set(tokenHash, {
    userId: user.id,
    email: user.email,
    purpose,
    expiresAt: now + ttl,
  });
  persistToDisk(store);
  return rawToken;
}

export function consumeActionToken(
  rawToken: string,
  expectedPurpose: 'verify-email' | 'reset-password',
): ActionTokenRecord | null {
  if (!rawToken || typeof rawToken !== 'string') return null;
  const store = getStore();
  const tokenHash = sha256Hex(rawToken);
  const rec = store.actionTokensByHash.get(tokenHash);
  if (!rec) return null;
  if (rec.purpose !== expectedPurpose) return null;

  store.actionTokensByHash.delete(tokenHash);
  persistToDisk(store);

  if (rec.expiresAt <= Date.now()) return null;
  return rec;
}

// ---------------------------------------------------------------------------
// Secure Server-Side Sessions (stored by SHA-256 hash)
// ---------------------------------------------------------------------------

export function createSession(userId: string): string {
  const store = getStore();
  const now = Date.now();

  for (const [k, v] of store.sessionsByHash.entries()) {
    if (v.expiresAt <= now) store.sessionsByHash.delete(k);
  }
  while (store.sessionsByHash.size >= MAX_SESSIONS) {
    const oldest = store.sessionsByHash.keys().next().value;
    if (!oldest) break;
    store.sessionsByHash.delete(oldest);
  }

  const rawSessionId = crypto.randomBytes(32).toString('base64url');
  const tokenHash = sha256Hex(rawSessionId);
  store.sessionsByHash.set(tokenHash, {
    userId,
    createdAt: now,
    expiresAt: now + SESSION_TTL_MS,
  });
  persistToDisk(store);
  return rawSessionId;
}

export function getSessionUser(rawSessionId: string | undefined): StoredUser | null {
  if (!rawSessionId || typeof rawSessionId !== 'string') return null;
  const store = getStore();
  const tokenHash = sha256Hex(rawSessionId);
  const rec = store.sessionsByHash.get(tokenHash);
  if (!rec) return null;

  if (rec.expiresAt <= Date.now()) {
    store.sessionsByHash.delete(tokenHash);
    persistToDisk(store);
    return null;
  }

  return store.usersById.get(rec.userId) ?? null;
}

export function destroySession(rawSessionId: string | undefined): void {
  if (!rawSessionId || typeof rawSessionId !== 'string') return;
  const store = getStore();
  const tokenHash = sha256Hex(rawSessionId);
  if (store.sessionsByHash.delete(tokenHash)) {
    persistToDisk(store);
  }
}

// ---------------------------------------------------------------------------
// Browser-Bound Single-Use OAuth CSRF State + PKCE Verifier
// ---------------------------------------------------------------------------

export function createOAuthState(
  provider: OAuthProviderId,
  usePkce: boolean,
): { state: string; nonce: string; codeChallenge: string | null } {
  const store = getStore();
  const now = Date.now();

  for (const [key, entry] of store.pendingOAuthStates.entries()) {
    if (entry.expiresAt <= now) store.pendingOAuthStates.delete(key);
  }
  while (store.pendingOAuthStates.size >= MAX_PENDING_STATES) {
    const oldest = store.pendingOAuthStates.keys().next().value;
    if (!oldest) break;
    store.pendingOAuthStates.delete(oldest);
  }

  const state = crypto.randomBytes(32).toString('hex');
  const nonce = crypto.randomBytes(32).toString('hex');

  let codeVerifier: string | null = null;
  let codeChallenge: string | null = null;
  if (usePkce) {
    codeVerifier = crypto.randomBytes(32).toString('base64url');
    codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');
  }

  store.pendingOAuthStates.set(state, {
    provider,
    nonceHash: sha256Hex(nonce),
    codeVerifier,
    expiresAt: now + STATE_TTL_MS,
  });

  return { state, nonce, codeChallenge };
}

export function consumeOAuthState(
  expectedProvider: OAuthProviderId,
  incomingState: string | undefined,
  cookieNonce: string | undefined,
): { valid: boolean; codeVerifier: string | null } {
  if (!incomingState || !cookieNonce) {
    return { valid: false, codeVerifier: null };
  }
  const store = getStore();
  const entry = store.pendingOAuthStates.get(incomingState);
  if (!entry) return { valid: false, codeVerifier: null };

  // Single-use: consume immediately regardless of outcome
  store.pendingOAuthStates.delete(incomingState);

  if (entry.provider !== expectedProvider || entry.expiresAt <= Date.now()) {
    return { valid: false, codeVerifier: null };
  }

  const actualNonceHash = sha256Hex(cookieNonce);
  if (!constantTimeEqualHex(entry.nonceHash, actualNonceHash)) {
    return { valid: false, codeVerifier: null };
  }

  return { valid: true, codeVerifier: entry.codeVerifier };
}

// ---------------------------------------------------------------------------
// Basic In-Memory Rate Limiter (brute-force defense on auth endpoints)
// ---------------------------------------------------------------------------

export function checkRateLimit(key: string, maxRequests: number, windowMs: number): boolean {
  const store = getStore();
  const now = Date.now();
  const existing = store.rateLimits.get(key);
  if (!existing || existing.resetAt <= now) {
    store.rateLimits.set(key, { count: 1, resetAt: now + windowMs });
    return true;
  }
  if (existing.count >= maxRequests) {
    return false;
  }
  existing.count += 1;
  return true;
}

// ---------------------------------------------------------------------------
// APP_URL & Strict Origin Validation (AI Studio Preview / Cloud Run)
// ---------------------------------------------------------------------------

export function getAppUrl(): string {
  const raw = process.env['APP_URL'] || 'http://localhost:3000';
  return raw.replace(/\/+$/, '');
}

export function getExpectedOrigin(): string {
  return new URL(getAppUrl()).origin;
}

export function isAllowedRequestOrigin(originHeader: string | undefined): boolean {
  if (!originHeader) return false;
  if (originHeader === getExpectedOrigin()) return true;
  // Allow localhost:3000 when running locally without APP_URL configured
  if (!process.env['APP_URL'] && originHeader === 'http://localhost:3000') {
    return true;
  }
  return false;
}

export function getRedirectUri(provider: OAuthProviderId): string {
  return `${getAppUrl()}/auth/callback/${provider}`;
}

export function renderOAuthCallbackHtml(
  success: boolean,
  provider: OAuthProviderId,
  errorMessage?: string,
): string {
  const payload = success
    ? { type: 'OAUTH_AUTH_SUCCESS', provider }
    : {
        type: 'OAUTH_AUTH_ERROR',
        provider,
        error: errorMessage || 'Authentication failed',
      };
  const safeJson = JSON.stringify(payload).replace(/</g, '\\u003c');
  const statusText = success
    ? 'Authentication successful. Closing window...'
    : 'Authentication could not be completed. You may close this window.';

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>PRISM AI Authentication</title>
    <style>
      body {
        margin: 0;
        min-height: 100vh;
        display: flex;
        align-items: center;
        justify-content: center;
        background: #040712;
        color: #e2e8f0;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
        text-align: center;
        padding: 24px;
      }
      p { font-size: 14px; opacity: 0.85; }
    </style>
  </head>
  <body>
    <script>
      (function () {
        var msg = ${safeJson};
        if (window.opener) {
          window.opener.postMessage(msg, window.location.origin);
          window.close();
        } else {
          window.location.href = msg.type === 'OAUTH_AUTH_SUCCESS' ? '/#/app' : '/#/auth';
        }
      })();
    </script>
    <p>${statusText}</p>
  </body>
</html>`;
}
