import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export type OAuthProviderId = 'google' | 'github' | 'apple' | 'microsoft';
export type AuthProviderId = OAuthProviderId | 'email' | 'guest';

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
  passwordHash: string | null; // scrypt$<salt>$<hex> or null for OAuth/guest users
  emailVerified: boolean;
  isGuest?: boolean;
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
  isGuest?: boolean;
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
  revokedSessions?: Array<{ sid: string; expiresAt: number }>;
  consumedOAuthJtis?: Array<{ jti: string; expiresAt: number }>;
}

interface SignedSessionPayload {
  v: 1;
  sid: string;
  user: PublicUser;
  exp: number;
}

interface EncryptedOAuthStatePayload {
  v: 1;
  jti: string;
  provider: OAuthProviderId;
  nonceHash: string;
  codeVerifier: string | null;
  redirectUri?: string;
  exp: number;
}

export interface RequestLike {
  headers: Record<string, string | string[] | undefined>;
  secure?: boolean;
}

const STATE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const MAX_PENDING_STATES = 1000;
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const MAX_SESSIONS = 5000;
const VERIFY_TOKEN_TTL_MS = 60 * 60 * 1000; // 1 hour
const RESET_TOKEN_TTL_MS = 30 * 60 * 1000; // 30 minutes
const MAX_ACTION_TOKENS = 2000;
const MAX_REVOKED_SESSIONS = 5000;
const KV_STATE_KEY = 'prism_ai:auth_db:v1';

export const STATE_COOKIE_NAME = 'prism_oauth_state_nonce';
export const SESSION_COOKIE_NAME = 'prism_session';

const isVercel = process.env['VERCEL'] === '1' || Boolean(process.env['VERCEL_ENV']);
const DATA_DIR = isVercel ? '/tmp/prism-ai-data' : path.resolve(process.cwd(), '.data');
const DB_FILE = path.join(DATA_DIR, 'prism-auth-db.json');

interface GlobalAuthStore {
  usersById: Map<string, StoredUser>;
  userIdByEmail: Map<string, string>;
  userIdByProviderKey: Map<string, string>;
  sessionsByHash: Map<string, SessionRecord>;
  revokedSessions: Map<string, number>;
  actionTokensByHash: Map<string, ActionTokenRecord>;
  pendingOAuthStates: Map<string, PendingOAuthState>;
  consumedOAuthJtis: Map<string, number>;
  rateLimits: Map<string, { count: number; resetAt: number }>;
  fallbackSecret: Buffer;
  initialized: boolean;
  lastKvSyncAt: number;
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
      revokedSessions: new Map(),
      actionTokensByHash: new Map(),
      pendingOAuthStates: new Map(),
      consumedOAuthJtis: new Map(),
      rateLimits: new Map(),
      fallbackSecret: crypto.randomBytes(32),
      initialized: false,
      lastKvSyncAt: 0,
    };
  }
  const store = globalRef.__prismAuthStore;
  if (!store.initialized) {
    store.initialized = true;
    loadFromDisk(store);
  }
  return store;
}

// ---------------------------------------------------------------------------
// Signing & Encryption Key Derivation (process.env.AUTH_SECRET or random fallback)
// ---------------------------------------------------------------------------

export function isAuthSecretConfigured(): boolean {
  const secret = (process.env['AUTH_SECRET'] || '').trim();
  return secret.length >= 16;
}

function getSigningKey(): Buffer {
  const configured = (process.env['AUTH_SECRET'] || '').trim();
  if (configured.length >= 16) {
    return crypto.createHash('sha256').update(`prism-sign:${configured}`, 'utf8').digest();
  }
  const store = getStore();
  return crypto.createHash('sha256').update(store.fallbackSecret).update('sign').digest();
}

function getEncryptionKey(): Buffer {
  const configured = (process.env['AUTH_SECRET'] || '').trim();
  if (configured.length >= 16) {
    return crypto.createHash('sha256').update(`prism-enc:${configured}`, 'utf8').digest();
  }
  const store = getStore();
  return crypto.createHash('sha256').update(store.fallbackSecret).update('enc').digest();
}

// ---------------------------------------------------------------------------
// Storage Backend Detection (Vercel KV / Upstash Redis REST -> Local File)
// ---------------------------------------------------------------------------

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

export function getStorageStatus(): {
  mode: 'kv-redis' | 'local-file' | 'ephemeral-serverless';
  persistent: boolean;
} {
  if (getKvConfig()) {
    return { mode: 'kv-redis', persistent: true };
  }
  if (isVercel) {
    return { mode: 'ephemeral-serverless', persistent: false };
  }
  return { mode: 'local-file', persistent: true };
}

function serializeStore(store: GlobalAuthStore): PersistedDb {
  const now = Date.now();
  return {
    users: Array.from(store.usersById.values()),
    sessions: Array.from(store.sessionsByHash.entries())
      .filter(([, r]) => r.expiresAt > now)
      .map(([tokenHash, record]) => ({ tokenHash, record })),
    actionTokens: Array.from(store.actionTokensByHash.entries())
      .filter(([, r]) => r.expiresAt > now)
      .map(([tokenHash, record]) => ({ tokenHash, record })),
    revokedSessions: Array.from(store.revokedSessions.entries())
      .filter(([, expiresAt]) => expiresAt > now)
      .map(([sid, expiresAt]) => ({ sid, expiresAt })),
    consumedOAuthJtis: Array.from(store.consumedOAuthJtis.entries())
      .filter(([, expiresAt]) => expiresAt > now)
      .map(([jti, expiresAt]) => ({ jti, expiresAt })),
  };
}

function hydrateStore(store: GlobalAuthStore, parsed: Partial<PersistedDb>): void {
  const now = Date.now();
  if (Array.isArray(parsed.users)) {
    for (const u of parsed.users) {
      if (!u?.id || !u?.email) continue;
      store.usersById.set(u.id, u);
      if (!u.isGuest) {
        store.userIdByEmail.set(u.email.toLowerCase(), u.id);
      }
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
  if (Array.isArray(parsed.revokedSessions)) {
    for (const r of parsed.revokedSessions) {
      if (r?.sid && r.expiresAt > now) {
        store.revokedSessions.set(r.sid, r.expiresAt);
      }
    }
  }
  if (Array.isArray(parsed.consumedOAuthJtis)) {
    for (const c of parsed.consumedOAuthJtis) {
      if (c?.jti && c.expiresAt > now) {
        store.consumedOAuthJtis.set(c.jti, c.expiresAt);
      }
    }
  }
}

function loadFromDisk(store: GlobalAuthStore): void {
  try {
    if (!fs.existsSync(DB_FILE)) return;
    const raw = fs.readFileSync(DB_FILE, 'utf8');
    const parsed = JSON.parse(raw) as Partial<PersistedDb>;
    hydrateStore(store, parsed);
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
    const payload = serializeStore(store);
    const tmpFile = `${resolvedDb}.${crypto.randomBytes(6).toString('hex')}.tmp`;
    fs.writeFileSync(tmpFile, JSON.stringify(payload, null, 2), { mode: 0o600 });
    fs.renameSync(tmpFile, resolvedDb);
  } catch {
    // In-memory store remains authoritative even if filesystem is read-only
  }
}

/**
 * Loads latest state from Vercel KV / Upstash Redis REST if configured.
 * Safe no-op when running locally or without KV configured.
 */
export async function syncStoreFromRemote(force = false): Promise<void> {
  const kv = getKvConfig();
  if (!kv) return;

  const store = getStore();
  const now = Date.now();
  // Avoid hammering KV on rapid back-to-back reads within 500ms unless forced
  if (!force && now - store.lastKvSyncAt < 500) return;

  try {
    const resp = await fetch(`${kv.url}/get/${encodeURIComponent(KV_STATE_KEY)}`, {
      headers: { Authorization: `Bearer ${kv.token}` },
    });
    if (!resp.ok) return;
    const data = (await resp.json()) as { result?: string | null };
    if (typeof data.result === 'string' && data.result.length > 0) {
      const parsed = JSON.parse(data.result) as Partial<PersistedDb>;
      hydrateStore(store, parsed);
    }
    store.lastKvSyncAt = Date.now();
  } catch {
    // Do not crash auth routes if KV experiences a transient network blip
  }
}

/**
 * Persists state to disk and (when configured) awaits Vercel KV / Upstash Redis REST write.
 */
export async function flushStore(): Promise<void> {
  const store = getStore();
  persistToDisk(store);

  const kv = getKvConfig();
  if (!kv) return;

  try {
    const payload = JSON.stringify(serializeStore(store));
    await fetch(`${kv.url}/set/${encodeURIComponent(KV_STATE_KEY)}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${kv.token}`,
        'Content-Type': 'application/json',
      },
      body: payload,
    });
    store.lastKvSyncAt = Date.now();
  } catch {
    // Keep serving from memory if remote KV write fails transiently
  }
}

// ---------------------------------------------------------------------------
// Crypto & Validation Helpers
// ---------------------------------------------------------------------------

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
  if (user.isGuest) providerSet.add('guest');
  if (user.passwordHash) providerSet.add('email');
  for (const p of user.providers) providerSet.add(p.provider);
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    emailVerified: user.emailVerified,
    isGuest: Boolean(user.isGuest),
    avatarUrl: user.avatarUrl,
    providers: Array.from(providerSet),
    createdAt: user.createdAt,
  };
}

export async function createGuestUser(): Promise<StoredUser> {
  const store = getStore();
  const now = new Date().toISOString();
  const token = crypto.randomBytes(8).toString('hex');
  const user: StoredUser = {
    id: `gst_${crypto.randomBytes(12).toString('hex')}`,
    name: 'Guest',
    email: `guest-${token.slice(0, 8)}@guest.prismai.local`,
    passwordHash: null,
    emailVerified: false,
    isGuest: true,
    avatarUrl: null,
    providers: [],
    createdAt: now,
    updatedAt: now,
  };
  store.usersById.set(user.id, user);
  await flushStore();
  return user;
}

export async function updateUserProfileName(
  userId: string,
  name: string,
): Promise<StoredUser | null> {
  const store = getStore();
  const user = store.usersById.get(userId);
  if (!user) return null;
  const trimmed = name.trim();
  if (trimmed.length < 2 || trimmed.length > 80) return null;
  user.name = trimmed;
  user.updatedAt = new Date().toISOString();
  await flushStore();
  return user;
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
  await flushStore();
  return user;
}

/**
 * Finds or creates a user from a verified OAuth profile while strictly preventing
 * duplicate accounts across providers and email/password accounts.
 */
export async function upsertOAuthUser(profile: {
  provider: OAuthProviderId;
  providerUserId: string;
  preferredId?: string;
  email: string;
  emailVerified: boolean;
  name: string;
  avatarUrl: string | null;
}): Promise<StoredUser> {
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
      await flushStore();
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
      await flushStore();
      return existing;
    }
  }

  // 3. Brand-new user via OAuth
  const user: StoredUser = {
    id:
      profile.preferredId && !store.usersById.has(profile.preferredId)
        ? profile.preferredId
        : `usr_${crypto.randomBytes(12).toString('hex')}`,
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
  await flushStore();
  return user;
}

export async function markUserEmailVerified(userId: string): Promise<StoredUser | null> {
  const store = getStore();
  const user = store.usersById.get(userId);
  if (!user) return null;
  user.emailVerified = true;
  user.updatedAt = new Date().toISOString();
  await flushStore();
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
  await flushStore();
  return true;
}

// ---------------------------------------------------------------------------
// Single-Use Action Tokens (Email Verification & Password Recovery)
// ---------------------------------------------------------------------------

export async function createActionToken(
  user: StoredUser,
  purpose: 'verify-email' | 'reset-password',
): Promise<string> {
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
  await flushStore();
  return rawToken;
}

export async function consumeActionToken(
  rawToken: string,
  expectedPurpose: 'verify-email' | 'reset-password',
): Promise<ActionTokenRecord | null> {
  if (!rawToken || typeof rawToken !== 'string') return null;
  const store = getStore();
  const tokenHash = sha256Hex(rawToken);
  const rec = store.actionTokensByHash.get(tokenHash);
  if (!rec) return null;
  if (rec.purpose !== expectedPurpose) return null;

  store.actionTokensByHash.delete(tokenHash);
  await flushStore();

  if (rec.expiresAt <= Date.now()) return null;
  return rec;
}

// ---------------------------------------------------------------------------
// Secure Server-Side + HMAC-Signed Sessions (Vercel Serverless + Node safe)
// ---------------------------------------------------------------------------

function signSessionToken(payload: SignedSessionPayload): string {
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', getSigningKey()).update(body, 'utf8').digest('base64url');
  return `v1.${body}.${sig}`;
}

function verifySignedSessionToken(rawCookie: string): SignedSessionPayload | null {
  if (!rawCookie.startsWith('v1.')) return null;
  const parts = rawCookie.split('.');
  if (parts.length !== 3) return null;
  const [, body, sig] = parts;
  if (!body || !sig) return null;

  const expectedSig = crypto
    .createHmac('sha256', getSigningKey())
    .update(body, 'utf8')
    .digest('base64url');

  if (!constantTimeEqualHex(sig, expectedSig)) return null;

  try {
    const parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as SignedSessionPayload;
    if (parsed.v !== 1 || !parsed.sid || !parsed.user?.id || typeof parsed.exp !== 'number') {
      return null;
    }
    if (parsed.exp <= Date.now()) return null;
    return parsed;
  } catch {
    return null;
  }
}

export async function createSession(userId: string): Promise<string> {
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

  const sid = crypto.randomBytes(32).toString('base64url');
  const expiresAt = now + SESSION_TTL_MS;
  const tokenHash = sha256Hex(sid);
  store.sessionsByHash.set(tokenHash, {
    userId,
    createdAt: now,
    expiresAt,
  });
  await flushStore();

  const user = store.usersById.get(userId);
  if (user) {
    return signSessionToken({
      v: 1,
      sid,
      user: toPublicUser(user),
      exp: expiresAt,
    });
  }
  return sid;
}

export function getSessionPublicUser(rawSessionCookie: string | undefined): PublicUser | null {
  if (!rawSessionCookie || typeof rawSessionCookie !== 'string') return null;
  const store = getStore();
  const now = Date.now();

  // 1. Signed v1 cookie (works seamlessly across both persistent Node and serverless instances)
  if (rawSessionCookie.startsWith('v1.')) {
    const parsed = verifySignedSessionToken(rawSessionCookie);
    if (!parsed) return null;

    // Check revocation list first
    const revokedExp = store.revokedSessions.get(parsed.sid);
    if (revokedExp && revokedExp > now) return null;

    // Prefer fresh user record from server-side store when present
    const tokenHash = sha256Hex(parsed.sid);
    const serverRec = store.sessionsByHash.get(tokenHash);
    if (serverRec) {
      if (serverRec.expiresAt <= now) {
        store.sessionsByHash.delete(tokenHash);
        persistToDisk(store);
        return null;
      }
      const freshUser = store.usersById.get(serverRec.userId);
      if (freshUser) return toPublicUser(freshUser);
    }

    // If running in stateless serverless mode with AUTH_SECRET set (and no local record yet),
    // trust the cryptographically verified HMAC-signed session payload.
    if (isVercel && isAuthSecretConfigured()) {
      return parsed.user;
    }

    return null;
  }

  // 2. Legacy opaque session token lookup
  const tokenHash = sha256Hex(rawSessionCookie);
  const rec = store.sessionsByHash.get(tokenHash);
  if (!rec) return null;

  if (rec.expiresAt <= now) {
    store.sessionsByHash.delete(tokenHash);
    persistToDisk(store);
    return null;
  }

  const user = store.usersById.get(rec.userId);
  return user ? toPublicUser(user) : null;
}

export async function destroySession(rawSessionCookie: string | undefined): Promise<void> {
  if (!rawSessionCookie || typeof rawSessionCookie !== 'string') return;
  const store = getStore();
  const now = Date.now();
  let changed = false;

  if (rawSessionCookie.startsWith('v1.')) {
    const parsed = verifySignedSessionToken(rawSessionCookie);
    if (parsed) {
      if (store.sessionsByHash.delete(sha256Hex(parsed.sid))) {
        changed = true;
      }
      store.revokedSessions.set(parsed.sid, parsed.exp);
      while (store.revokedSessions.size > MAX_REVOKED_SESSIONS) {
        const oldest = store.revokedSessions.keys().next().value;
        if (!oldest) break;
        store.revokedSessions.delete(oldest);
      }
      changed = true;
    }
  } else {
    const tokenHash = sha256Hex(rawSessionCookie);
    if (store.sessionsByHash.delete(tokenHash)) {
      changed = true;
    }
  }

  // Prune expired revocations
  for (const [sid, exp] of store.revokedSessions.entries()) {
    if (exp <= now) store.revokedSessions.delete(sid);
  }

  if (changed) {
    await flushStore();
  }
}

// ---------------------------------------------------------------------------
// Browser-Bound Single-Use OAuth CSRF State + PKCE Verifier
// (In-memory map + AES-256-GCM authenticated token for serverless multi-instance safety)
// ---------------------------------------------------------------------------

function encryptOAuthState(payload: EncryptedOAuthStatePayload): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', getEncryptionKey(), iv);
  const plaintext = Buffer.from(JSON.stringify(payload), 'utf8');
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `st1.${iv.toString('base64url')}.${authTag.toString('base64url')}.${ciphertext.toString('base64url')}`;
}

function decryptOAuthState(rawState: string): EncryptedOAuthStatePayload | null {
  if (!rawState.startsWith('st1.')) return null;
  const parts = rawState.split('.');
  if (parts.length !== 4) return null;
  try {
    const iv = Buffer.from(parts[1], 'base64url');
    const authTag = Buffer.from(parts[2], 'base64url');
    const ciphertext = Buffer.from(parts[3], 'base64url');
    const decipher = crypto.createDecipheriv('aes-256-gcm', getEncryptionKey(), iv);
    decipher.setAuthTag(authTag);
    const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
    const parsed = JSON.parse(plaintext) as EncryptedOAuthStatePayload;
    if (parsed.v !== 1 || !parsed.jti || !parsed.provider || !parsed.nonceHash || typeof parsed.exp !== 'number') {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function createOAuthState(
  provider: OAuthProviderId,
  usePkce: boolean,
  redirectUri?: string,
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

  const jti = crypto.randomBytes(16).toString('hex');
  const nonce = crypto.randomBytes(32).toString('hex');
  const nonceHash = sha256Hex(nonce);
  const expiresAt = now + STATE_TTL_MS;

  let codeVerifier: string | null = null;
  let codeChallenge: string | null = null;
  if (usePkce) {
    codeVerifier = crypto.randomBytes(32).toString('base64url');
    codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');
  }

  // Encrypt state payload with AES-256-GCM so OAuth works even across cold Vercel serverless instances
  // while STILL binding strictly to the HttpOnly browser cookie nonce (Login CSRF protection).
  const state = encryptOAuthState({
    v: 1,
    jti,
    provider,
    nonceHash,
    codeVerifier,
    ...(redirectUri ? { redirectUri } : {}),
    exp: expiresAt,
  });

  store.pendingOAuthStates.set(jti, {
    provider,
    nonceHash,
    codeVerifier,
    expiresAt,
  });

  return { state, nonce, codeChallenge };
}

export async function consumeOAuthState(
  expectedProvider: OAuthProviderId,
  incomingState: string | undefined,
  cookieNonce: string | undefined,
): Promise<{ valid: boolean; codeVerifier: string | null; redirectUri: string | null }> {
  if (!incomingState || !cookieNonce) {
    return { valid: false, codeVerifier: null, redirectUri: null };
  }
  const store = getStore();
  const now = Date.now();

  // Prune expired consumed JTIs
  for (const [k, exp] of store.consumedOAuthJtis.entries()) {
    if (exp <= now) store.consumedOAuthJtis.delete(k);
  }

  const decrypted = decryptOAuthState(incomingState);
  if (!decrypted) {
    return { valid: false, codeVerifier: null, redirectUri: null };
  }

  // Single-use check: reject if this state JTI was already consumed
  if (store.consumedOAuthJtis.has(decrypted.jti)) {
    return { valid: false, codeVerifier: null, redirectUri: null };
  }

  // Remove from local pending map and mark consumed immediately
  store.pendingOAuthStates.delete(decrypted.jti);
  store.consumedOAuthJtis.set(decrypted.jti, decrypted.exp);

  if (decrypted.provider !== expectedProvider || decrypted.exp <= now) {
    return { valid: false, codeVerifier: null, redirectUri: null };
  }

  const actualNonceHash = sha256Hex(cookieNonce);
  if (!constantTimeEqualHex(decrypted.nonceHash, actualNonceHash)) {
    return { valid: false, codeVerifier: null, redirectUri: null };
  }

  // Persist consumed JTI if remote KV is enabled
  if (getKvConfig()) {
    await flushStore();
  }

  return {
    valid: true,
    codeVerifier: decrypted.codeVerifier,
    redirectUri: typeof decrypted.redirectUri === 'string' ? decrypted.redirectUri : null,
  };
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
// APP_URL & Strict Origin Validation (AI Studio Cloud Run + Vercel Prod/Preview)
// ---------------------------------------------------------------------------

function normalizeHostHeader(value: string | string[] | undefined): string {
  const raw = Array.isArray(value) ? value[0] : value;
  if (!raw) return '';
  return raw.split(',')[0].trim().toLowerCase();
}

function getConfiguredAppUrl(): string | null {
  const raw = (process.env['APP_URL'] || '').trim();
  if (!raw || raw === 'MY_APP_URL') return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

function getVercelKnownOrigins(): string[] {
  const origins = new Set<string>();
  const envHosts = [
    process.env['VERCEL_PROJECT_PRODUCTION_URL'],
    process.env['VERCEL_URL'],
    process.env['VERCEL_BRANCH_URL'],
  ];
  for (const host of envHosts) {
    const cleaned = (host || '').trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '');
    if (cleaned) {
      origins.add(`https://${cleaned}`);
    }
  }
  return Array.from(origins);
}

function getExtraAllowedOrigins(): string[] {
  const raw = (process.env['ALLOWED_ORIGINS'] || '').trim();
  if (!raw) return [];
  const origins: string[] = [];
  for (const part of raw.split(',')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    try {
      origins.push(new URL(trimmed).origin);
    } catch {
      // Ignore malformed entry
    }
  }
  return origins;
}

function isLocalhostHost(hostOrUrl: string): boolean {
  try {
    const parsed = hostOrUrl.includes('://')
      ? new URL(hostOrUrl)
      : new URL(`https://${hostOrUrl}`);
    return (
      parsed.hostname === 'localhost' ||
      parsed.hostname === '127.0.0.1' ||
      parsed.hostname === '::1'
    );
  } catch {
    return true;
  }
}

function isVercelPreviewOrigin(urlStr: string): boolean {
  try {
    const parsed = new URL(urlStr);
    const host = parsed.hostname.toLowerCase();
    const prodHost = (process.env['VERCEL_PROJECT_PRODUCTION_URL'] || '')
      .trim()
      .replace(/^https?:\/\//i, '')
      .replace(/\/+$/, '')
      .toLowerCase();
    const currentPreviewHost = (process.env['VERCEL_URL'] || '')
      .trim()
      .replace(/^https?:\/\//i, '')
      .replace(/\/+$/, '')
      .toLowerCase();
    if (prodHost && host === prodHost) return false;
    if (currentPreviewHost && host === currentPreviewHost && currentPreviewHost !== prodHost) {
      return true;
    }
    return /-git-[a-z0-9-]+\.vercel\.app$/i.test(host);
  } catch {
    return false;
  }
}

/**
 * Resolves the canonical public base URL for OAuth redirect_uri and email links.
 * - In AI Studio / Cloud Run: ALWAYS uses process.env.APP_URL (never unreliable Nginx Host header).
 * - On Vercel Production: prefers canonical APP_URL or VERCEL_PROJECT_PRODUCTION_URL and never leaks preview or localhost URLs.
 * - On Vercel Preview: uses verified x-forwarded-host or VERCEL_URL.
 * - Locally: http://localhost:3000.
 */
export function getAppUrl(req?: RequestLike): string {
  const configuredAppUrl = getConfiguredAppUrl();
  const isVercelProd = process.env['VERCEL_ENV'] === 'production';

  if (isVercelProd) {
    if (
      configuredAppUrl &&
      !isLocalhostHost(configuredAppUrl) &&
      !isVercelPreviewOrigin(configuredAppUrl)
    ) {
      return configuredAppUrl.replace(/^http:\/\//i, 'https://').replace(/\/+$/, '');
    }
    const prodHost = (process.env['VERCEL_PROJECT_PRODUCTION_URL'] || '')
      .trim()
      .replace(/^https?:\/\//i, '')
      .replace(/\/+$/, '');
    if (prodHost && !isLocalhostHost(prodHost)) {
      return `https://${prodHost}`;
    }
  }

  if (!isVercel && configuredAppUrl) {
    return configuredAppUrl.replace(/\/+$/, '');
  }

  if (isVercel) {
    const forwardedHost = normalizeHostHeader(
      req?.headers?.['x-forwarded-host'] || req?.headers?.['host'],
    );
    if (
      forwardedHost &&
      /^[a-z0-9.-]+(?::\d+)?$/.test(forwardedHost) &&
      (!isVercelProd || (!isLocalhostHost(forwardedHost) && !isVercelPreviewOrigin(`https://${forwardedHost}`)))
    ) {
      return `https://${forwardedHost}`.replace(/\/+$/, '');
    }
    if (configuredAppUrl) {
      return configuredAppUrl.replace(/\/+$/, '');
    }
    const vercelOrigins = getVercelKnownOrigins();
    if (vercelOrigins.length > 0) {
      return vercelOrigins[0].replace(/\/+$/, '');
    }
  }

  return (configuredAppUrl || 'http://localhost:3000').replace(/\/+$/, '');
}

export function getExpectedOrigin(req?: RequestLike): string {
  return new URL(getAppUrl(req)).origin;
}

function getPairedAiStudioOrigin(origin: string): string | null {
  try {
    const parsed = new URL(origin);
    if (parsed.hostname.startsWith('ais-dev-')) {
      return `${parsed.protocol}//${parsed.hostname.replace(/^ais-dev-/, 'ais-pre-')}${parsed.port ? `:${parsed.port}` : ''}`;
    }
    if (parsed.hostname.startsWith('ais-pre-')) {
      return `${parsed.protocol}//${parsed.hostname.replace(/^ais-pre-/, 'ais-dev-')}${parsed.port ? `:${parsed.port}` : ''}`;
    }
  } catch {
    // Ignore malformed origin
  }
  return null;
}

function getConfiguredSharedAppUrl(): string | null {
  const raw = (process.env['SHARED_APP_URL'] || '').trim();
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

export function isAllowedRequestOrigin(
  originHeader: string | undefined,
  req?: RequestLike,
): boolean {
  const allowed = new Set<string>();
  const configuredAppUrl = getConfiguredAppUrl();
  if (configuredAppUrl) {
    allowed.add(configuredAppUrl);
    const paired = getPairedAiStudioOrigin(configuredAppUrl);
    if (paired) allowed.add(paired);
  }

  const sharedAppUrl = getConfiguredSharedAppUrl();
  if (sharedAppUrl) {
    allowed.add(sharedAppUrl);
  }

  for (const extra of getExtraAllowedOrigins()) {
    allowed.add(extra);
  }

  // Standard reverse-proxy same-origin CSRF check:
  // Browsers send the true requesting Origin; proxies set X-Forwarded-Host / Host to the target server host.
  const requestHosts = [
    normalizeHostHeader(req?.headers?.['x-forwarded-host']),
    normalizeHostHeader(req?.headers?.['host']),
  ];
  for (const host of requestHosts) {
    if (!host || !/^[a-z0-9.-]+(?::\d+)?$/.test(host)) continue;
    allowed.add(`https://${host}`);
    if (host.startsWith('localhost') || host.startsWith('127.0.0.1')) {
      allowed.add(`http://${host}`);
    }
  }

  if (isVercel) {
    for (const vo of getVercelKnownOrigins()) {
      allowed.add(vo);
    }
  } else if (!configuredAppUrl) {
    allowed.add('http://localhost:3000');
  }

  if (originHeader) {
    try {
      return allowed.has(new URL(originHeader).origin);
    } catch {
      return false;
    }
  }

  const refererHeader = req?.headers?.['referer'];
  const referer = Array.isArray(refererHeader) ? refererHeader[0] : refererHeader;
  if (referer) {
    try {
      return allowed.has(new URL(referer).origin);
    } catch {
      return false;
    }
  }

  const fetchSiteHeader = req?.headers?.['sec-fetch-site'];
  const fetchSite = (Array.isArray(fetchSiteHeader) ? fetchSiteHeader[0] : fetchSiteHeader || '').toLowerCase();
  return fetchSite === 'same-origin';
}

export function getRedirectUri(provider: OAuthProviderId, req?: RequestLike): string {
  if (provider === 'github') {
    const explicit = (process.env['GITHUB_LOGIN_REDIRECT_URI'] || '').trim().replace(/\/+$/, '');
    if (explicit) {
      try {
        const parsed = new URL(explicit);
        const isProd =
          process.env['VERCEL_ENV'] === 'production' || process.env['NODE_ENV'] === 'production';
        const validProd =
          !isProd ||
          (parsed.protocol === 'https:' && !isLocalhostHost(explicit) && !isVercelPreviewOrigin(explicit));
        if (validProd && !parsed.pathname.includes('/api/integrations/github/callback')) {
          return parsed.toString().replace(/\/+$/, '');
        }
      } catch {
        // Ignore malformed explicit override and use canonical URL
      }
    }
  }

  const baseUrl = getAppUrl(req).replace(/\/+$/, '');
  return `${baseUrl}/auth/callback/${provider}`;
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
        background: #060708;
        color: #e4e4e7;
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
        try {
          if (window.opener) {
            window.opener.postMessage(msg, window.location.origin);
            window.close();
            return;
          }
        } catch (e) {}
        if (msg.type === 'OAUTH_AUTH_SUCCESS') {
          window.location.href = '/#/app';
        } else {
          var q = '?oauth_error=' + encodeURIComponent(msg.error || 'Authentication failed') +
            '&oauth_provider=' + encodeURIComponent(msg.provider || '');
          window.location.href = '/' + q + '#/auth';
        }
      })();
    </script>
    <p>${statusText}</p>
  </body>
</html>`;
}
