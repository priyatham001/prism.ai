var __defProp = Object.defineProperty;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __esm = (fn, res) => function __init() {
  return fn && (res = (0, fn[__getOwnPropNames(fn)[0]])(fn = 0)), res;
};
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};

// server/authStore.ts
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
function getStore() {
  if (!globalRef.__prismAuthStore) {
    globalRef.__prismAuthStore = {
      usersById: /* @__PURE__ */ new Map(),
      userIdByEmail: /* @__PURE__ */ new Map(),
      userIdByProviderKey: /* @__PURE__ */ new Map(),
      sessionsByHash: /* @__PURE__ */ new Map(),
      revokedSessions: /* @__PURE__ */ new Map(),
      actionTokensByHash: /* @__PURE__ */ new Map(),
      pendingOAuthStates: /* @__PURE__ */ new Map(),
      consumedOAuthJtis: /* @__PURE__ */ new Map(),
      rateLimits: /* @__PURE__ */ new Map(),
      fallbackSecret: crypto.randomBytes(32),
      initialized: false,
      lastKvSyncAt: 0
    };
  }
  const store = globalRef.__prismAuthStore;
  if (!store.initialized) {
    store.initialized = true;
    loadFromDisk(store);
  }
  return store;
}
function isAuthSecretConfigured() {
  const secret = (process.env["AUTH_SECRET"] || "").trim();
  return secret.length >= 16;
}
function getSigningKey() {
  const configured = (process.env["AUTH_SECRET"] || "").trim();
  if (configured.length >= 16) {
    return crypto.createHash("sha256").update(`prism-sign:${configured}`, "utf8").digest();
  }
  const store = getStore();
  return crypto.createHash("sha256").update(store.fallbackSecret).update("sign").digest();
}
function getEncryptionKey() {
  const configured = (process.env["AUTH_SECRET"] || "").trim();
  if (configured.length >= 16) {
    return crypto.createHash("sha256").update(`prism-enc:${configured}`, "utf8").digest();
  }
  const store = getStore();
  return crypto.createHash("sha256").update(store.fallbackSecret).update("enc").digest();
}
function getKvConfig() {
  const url = (process.env["KV_REST_API_URL"] || process.env["UPSTASH_REDIS_REST_URL"] || "").trim().replace(/\/+$/, "");
  const token = (process.env["KV_REST_API_TOKEN"] || process.env["UPSTASH_REDIS_REST_TOKEN"] || "").trim();
  if (!url || !token) return null;
  return { url, token };
}
function getStorageStatus() {
  if (getKvConfig()) {
    return { mode: "kv-redis", persistent: true };
  }
  if (isVercel) {
    return { mode: "ephemeral-serverless", persistent: false };
  }
  return { mode: "local-file", persistent: true };
}
function serializeStore(store) {
  const now = Date.now();
  return {
    users: Array.from(store.usersById.values()),
    sessions: Array.from(store.sessionsByHash.entries()).filter(([, r]) => r.expiresAt > now).map(([tokenHash, record]) => ({ tokenHash, record })),
    actionTokens: Array.from(store.actionTokensByHash.entries()).filter(([, r]) => r.expiresAt > now).map(([tokenHash, record]) => ({ tokenHash, record })),
    revokedSessions: Array.from(store.revokedSessions.entries()).filter(([, expiresAt]) => expiresAt > now).map(([sid, expiresAt]) => ({ sid, expiresAt })),
    consumedOAuthJtis: Array.from(store.consumedOAuthJtis.entries()).filter(([, expiresAt]) => expiresAt > now).map(([jti, expiresAt]) => ({ jti, expiresAt }))
  };
}
function hydrateStore(store, parsed) {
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
function loadFromDisk(store) {
  try {
    if (!fs.existsSync(DB_FILE)) return;
    const raw = fs.readFileSync(DB_FILE, "utf8");
    const parsed = JSON.parse(raw);
    hydrateStore(store, parsed);
  } catch {
  }
}
function persistToDisk(store) {
  try {
    const resolvedDb = path.resolve(DB_FILE);
    if (!resolvedDb.startsWith(DATA_DIR + path.sep)) return;
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true, mode: 448 });
    }
    const payload = serializeStore(store);
    const tmpFile = `${resolvedDb}.${crypto.randomBytes(6).toString("hex")}.tmp`;
    fs.writeFileSync(tmpFile, JSON.stringify(payload, null, 2), { mode: 384 });
    fs.renameSync(tmpFile, resolvedDb);
  } catch {
  }
}
async function syncStoreFromRemote(force = false) {
  const kv = getKvConfig();
  if (!kv) return;
  const store = getStore();
  const now = Date.now();
  if (!force && now - store.lastKvSyncAt < 500) return;
  try {
    const resp = await fetch(`${kv.url}/get/${encodeURIComponent(KV_STATE_KEY)}`, {
      headers: { Authorization: `Bearer ${kv.token}` }
    });
    if (!resp.ok) return;
    const data = await resp.json();
    if (typeof data.result === "string" && data.result.length > 0) {
      const parsed = JSON.parse(data.result);
      hydrateStore(store, parsed);
    }
    store.lastKvSyncAt = Date.now();
  } catch {
  }
}
async function flushStore() {
  const store = getStore();
  persistToDisk(store);
  const kv = getKvConfig();
  if (!kv) return;
  try {
    const payload = JSON.stringify(serializeStore(store));
    await fetch(`${kv.url}/set/${encodeURIComponent(KV_STATE_KEY)}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${kv.token}`,
        "Content-Type": "application/json"
      },
      body: payload
    });
    store.lastKvSyncAt = Date.now();
  } catch {
  }
}
function sha256Hex(value) {
  return crypto.createHash("sha256").update(value, "utf8").digest("hex");
}
function constantTimeEqualHex(a, b) {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  return bufA.length === bufB.length && crypto.timingSafeEqual(bufA, bufB);
}
function normalizeEmail(email) {
  return email.trim().toLowerCase();
}
function isValidEmail(email) {
  if (email.length > 254) return false;
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email);
}
function validatePasswordStrength(password) {
  if (typeof password !== "string" || password.length < 8) {
    return { valid: false, reason: "Password must be at least 8 characters long." };
  }
  if (password.length > 128) {
    return { valid: false, reason: "Password must be 128 characters or fewer." };
  }
  const hasLetter = /[A-Za-z]/.test(password);
  const hasNumberOrSymbol = /[0-9!@#$%^&*()_+\-=[\]{};':"\\|,.<>/?`~]/.test(password);
  if (!hasLetter || !hasNumberOrSymbol) {
    return {
      valid: false,
      reason: "Password must include at least one letter and one number or symbol."
    };
  }
  return { valid: true };
}
function hashPassword(password) {
  return new Promise((resolve, reject) => {
    const salt = crypto.randomBytes(16).toString("hex");
    crypto.scrypt(password, salt, 64, { N: 16384, r: 8, p: 1 }, (err, derivedKey) => {
      if (err) return reject(err);
      resolve(`scrypt$${salt}$${derivedKey.toString("hex")}`);
    });
  });
}
function verifyPassword(password, storedHash) {
  return new Promise((resolve) => {
    const parts = storedHash.split("$");
    if (parts.length !== 3 || parts[0] !== "scrypt") {
      return resolve(false);
    }
    const [, salt, hashHex] = parts;
    crypto.scrypt(password, salt, 64, { N: 16384, r: 8, p: 1 }, (err, derivedKey) => {
      if (err) return resolve(false);
      const expected = Buffer.from(hashHex, "hex");
      if (expected.length !== derivedKey.length) return resolve(false);
      resolve(crypto.timingSafeEqual(expected, derivedKey));
    });
  });
}
function toPublicUser(user) {
  const providerSet = /* @__PURE__ */ new Set();
  if (user.isGuest) providerSet.add("guest");
  if (user.passwordHash) providerSet.add("email");
  for (const p of user.providers) providerSet.add(p.provider);
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    emailVerified: user.emailVerified,
    isGuest: Boolean(user.isGuest),
    avatarUrl: user.avatarUrl,
    providers: Array.from(providerSet),
    createdAt: user.createdAt
  };
}
async function createGuestUser() {
  const store = getStore();
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const token = crypto.randomBytes(8).toString("hex");
  const user = {
    id: `gst_${crypto.randomBytes(12).toString("hex")}`,
    name: "Guest",
    email: `guest-${token.slice(0, 8)}@guest.prismai.local`,
    passwordHash: null,
    emailVerified: false,
    isGuest: true,
    avatarUrl: null,
    providers: [],
    createdAt: now,
    updatedAt: now
  };
  store.usersById.set(user.id, user);
  await flushStore();
  return user;
}
async function updateUserProfileName(userId, name) {
  const store = getStore();
  const user = store.usersById.get(userId);
  if (!user) return null;
  const trimmed = name.trim();
  if (trimmed.length < 2 || trimmed.length > 80) return null;
  user.name = trimmed;
  user.updatedAt = (/* @__PURE__ */ new Date()).toISOString();
  await flushStore();
  return user;
}
function findUserByEmail(email) {
  const store = getStore();
  const id = store.userIdByEmail.get(normalizeEmail(email));
  return id ? store.usersById.get(id) ?? null : null;
}
function findUserById(id) {
  const store = getStore();
  return store.usersById.get(id) ?? null;
}
async function createEmailUser(params) {
  const store = getStore();
  const normalized = normalizeEmail(params.email);
  if (store.userIdByEmail.has(normalized)) {
    throw new Error("ACCOUNT_EXISTS");
  }
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const passwordHash = await hashPassword(params.password);
  const user = {
    id: `usr_${crypto.randomBytes(12).toString("hex")}`,
    name: params.name.trim(),
    email: normalized,
    passwordHash,
    emailVerified: false,
    avatarUrl: null,
    providers: [],
    createdAt: now,
    updatedAt: now
  };
  store.usersById.set(user.id, user);
  store.userIdByEmail.set(normalized, user.id);
  await flushStore();
  return user;
}
async function upsertOAuthUser(profile) {
  const store = getStore();
  const providerKey = `${profile.provider}:${profile.providerUserId}`;
  const normalizedEmail = normalizeEmail(profile.email);
  const now = (/* @__PURE__ */ new Date()).toISOString();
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
  const existingIdByEmail = store.userIdByEmail.get(normalizedEmail);
  if (existingIdByEmail) {
    const existing = store.usersById.get(existingIdByEmail);
    if (existing) {
      const alreadyLinked = existing.providers.some(
        (p) => p.provider === profile.provider && p.providerUserId === profile.providerUserId
      );
      if (!alreadyLinked) {
        existing.providers.push({
          provider: profile.provider,
          providerUserId: profile.providerUserId,
          email: normalizedEmail,
          linkedAt: now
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
  const user = {
    id: profile.preferredId && !store.usersById.has(profile.preferredId) ? profile.preferredId : `usr_${crypto.randomBytes(12).toString("hex")}`,
    name: profile.name.trim() || normalizedEmail.split("@")[0],
    email: normalizedEmail,
    passwordHash: null,
    emailVerified: profile.emailVerified,
    avatarUrl: profile.avatarUrl,
    providers: [
      {
        provider: profile.provider,
        providerUserId: profile.providerUserId,
        email: normalizedEmail,
        linkedAt: now
      }
    ],
    createdAt: now,
    updatedAt: now
  };
  store.usersById.set(user.id, user);
  store.userIdByEmail.set(normalizedEmail, user.id);
  store.userIdByProviderKey.set(providerKey, user.id);
  await flushStore();
  return user;
}
async function markUserEmailVerified(userId) {
  const store = getStore();
  const user = store.usersById.get(userId);
  if (!user) return null;
  user.emailVerified = true;
  user.updatedAt = (/* @__PURE__ */ new Date()).toISOString();
  await flushStore();
  return user;
}
async function updateUserPassword(userId, newPassword) {
  const store = getStore();
  const user = store.usersById.get(userId);
  if (!user) return false;
  user.passwordHash = await hashPassword(newPassword);
  user.emailVerified = true;
  user.updatedAt = (/* @__PURE__ */ new Date()).toISOString();
  for (const [hash, rec] of store.sessionsByHash.entries()) {
    if (rec.userId === userId) {
      store.sessionsByHash.delete(hash);
    }
  }
  await flushStore();
  return true;
}
async function createActionToken(user, purpose) {
  const store = getStore();
  const now = Date.now();
  for (const [k, v] of store.actionTokensByHash.entries()) {
    if (v.expiresAt <= now || v.userId === user.id && v.purpose === purpose) {
      store.actionTokensByHash.delete(k);
    }
  }
  while (store.actionTokensByHash.size >= MAX_ACTION_TOKENS) {
    const oldest = store.actionTokensByHash.keys().next().value;
    if (!oldest) break;
    store.actionTokensByHash.delete(oldest);
  }
  const rawToken = crypto.randomBytes(32).toString("base64url");
  const tokenHash = sha256Hex(rawToken);
  const ttl = purpose === "verify-email" ? VERIFY_TOKEN_TTL_MS : RESET_TOKEN_TTL_MS;
  store.actionTokensByHash.set(tokenHash, {
    userId: user.id,
    email: user.email,
    purpose,
    expiresAt: now + ttl
  });
  await flushStore();
  return rawToken;
}
async function consumeActionToken(rawToken, expectedPurpose) {
  if (!rawToken || typeof rawToken !== "string") return null;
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
function signSessionToken(payload) {
  const body = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = crypto.createHmac("sha256", getSigningKey()).update(body, "utf8").digest("base64url");
  return `v1.${body}.${sig}`;
}
function verifySignedSessionToken(rawCookie) {
  if (!rawCookie.startsWith("v1.")) return null;
  const parts = rawCookie.split(".");
  if (parts.length !== 3) return null;
  const [, body, sig] = parts;
  if (!body || !sig) return null;
  const expectedSig = crypto.createHmac("sha256", getSigningKey()).update(body, "utf8").digest("base64url");
  if (!constantTimeEqualHex(sig, expectedSig)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    if (parsed.v !== 1 || !parsed.sid || !parsed.user?.id || typeof parsed.exp !== "number") {
      return null;
    }
    if (parsed.exp <= Date.now()) return null;
    return parsed;
  } catch {
    return null;
  }
}
async function createSession(userId) {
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
  const sid = crypto.randomBytes(32).toString("base64url");
  const expiresAt = now + SESSION_TTL_MS;
  const tokenHash = sha256Hex(sid);
  store.sessionsByHash.set(tokenHash, {
    userId,
    createdAt: now,
    expiresAt
  });
  await flushStore();
  const user = store.usersById.get(userId);
  if (user) {
    return signSessionToken({
      v: 1,
      sid,
      user: toPublicUser(user),
      exp: expiresAt
    });
  }
  return sid;
}
function getSessionPublicUser(rawSessionCookie) {
  if (!rawSessionCookie || typeof rawSessionCookie !== "string") return null;
  const store = getStore();
  const now = Date.now();
  if (rawSessionCookie.startsWith("v1.")) {
    const parsed = verifySignedSessionToken(rawSessionCookie);
    if (!parsed) return null;
    const revokedExp = store.revokedSessions.get(parsed.sid);
    if (revokedExp && revokedExp > now) return null;
    const tokenHash2 = sha256Hex(parsed.sid);
    const serverRec = store.sessionsByHash.get(tokenHash2);
    if (serverRec) {
      if (serverRec.expiresAt <= now) {
        store.sessionsByHash.delete(tokenHash2);
        persistToDisk(store);
        return null;
      }
      const freshUser = store.usersById.get(serverRec.userId);
      if (freshUser) return toPublicUser(freshUser);
    }
    if (isVercel && isAuthSecretConfigured()) {
      return parsed.user;
    }
    return null;
  }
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
async function destroySession(rawSessionCookie) {
  if (!rawSessionCookie || typeof rawSessionCookie !== "string") return;
  const store = getStore();
  const now = Date.now();
  let changed = false;
  if (rawSessionCookie.startsWith("v1.")) {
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
  for (const [sid, exp] of store.revokedSessions.entries()) {
    if (exp <= now) store.revokedSessions.delete(sid);
  }
  if (changed) {
    await flushStore();
  }
}
function encryptOAuthState(payload) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", getEncryptionKey(), iv);
  const plaintext = Buffer.from(JSON.stringify(payload), "utf8");
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `st1.${iv.toString("base64url")}.${authTag.toString("base64url")}.${ciphertext.toString("base64url")}`;
}
function decryptOAuthState(rawState) {
  if (!rawState.startsWith("st1.")) return null;
  const parts = rawState.split(".");
  if (parts.length !== 4) return null;
  try {
    const iv = Buffer.from(parts[1], "base64url");
    const authTag = Buffer.from(parts[2], "base64url");
    const ciphertext = Buffer.from(parts[3], "base64url");
    const decipher = crypto.createDecipheriv("aes-256-gcm", getEncryptionKey(), iv);
    decipher.setAuthTag(authTag);
    const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
    const parsed = JSON.parse(plaintext);
    if (parsed.v !== 1 || !parsed.jti || !parsed.provider || !parsed.nonceHash || typeof parsed.exp !== "number") {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}
function createOAuthState(provider, usePkce, redirectUri) {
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
  const jti = crypto.randomBytes(16).toString("hex");
  const nonce = crypto.randomBytes(32).toString("hex");
  const nonceHash = sha256Hex(nonce);
  const expiresAt = now + STATE_TTL_MS;
  let codeVerifier = null;
  let codeChallenge = null;
  if (usePkce) {
    codeVerifier = crypto.randomBytes(32).toString("base64url");
    codeChallenge = crypto.createHash("sha256").update(codeVerifier).digest("base64url");
  }
  const state = encryptOAuthState({
    v: 1,
    jti,
    provider,
    nonceHash,
    codeVerifier,
    ...redirectUri ? { redirectUri } : {},
    exp: expiresAt
  });
  store.pendingOAuthStates.set(jti, {
    provider,
    nonceHash,
    codeVerifier,
    expiresAt
  });
  return { state, nonce, codeChallenge };
}
async function consumeOAuthState(expectedProvider, incomingState, cookieNonce) {
  if (!incomingState || !cookieNonce) {
    return { valid: false, codeVerifier: null, redirectUri: null };
  }
  const store = getStore();
  const now = Date.now();
  for (const [k, exp] of store.consumedOAuthJtis.entries()) {
    if (exp <= now) store.consumedOAuthJtis.delete(k);
  }
  const decrypted = decryptOAuthState(incomingState);
  if (!decrypted) {
    return { valid: false, codeVerifier: null, redirectUri: null };
  }
  if (store.consumedOAuthJtis.has(decrypted.jti)) {
    return { valid: false, codeVerifier: null, redirectUri: null };
  }
  store.pendingOAuthStates.delete(decrypted.jti);
  store.consumedOAuthJtis.set(decrypted.jti, decrypted.exp);
  if (decrypted.provider !== expectedProvider || decrypted.exp <= now) {
    return { valid: false, codeVerifier: null, redirectUri: null };
  }
  const actualNonceHash = sha256Hex(cookieNonce);
  if (!constantTimeEqualHex(decrypted.nonceHash, actualNonceHash)) {
    return { valid: false, codeVerifier: null, redirectUri: null };
  }
  if (getKvConfig()) {
    await flushStore();
  }
  return {
    valid: true,
    codeVerifier: decrypted.codeVerifier,
    redirectUri: typeof decrypted.redirectUri === "string" ? decrypted.redirectUri : null
  };
}
function checkRateLimit(key, maxRequests, windowMs) {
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
function normalizeHostHeader(value) {
  const raw = Array.isArray(value) ? value[0] : value;
  if (!raw) return "";
  return raw.split(",")[0].trim().toLowerCase();
}
function getConfiguredAppUrl() {
  const raw = (process.env["APP_URL"] || "").trim();
  if (!raw || raw === "MY_APP_URL") return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return parsed.origin;
  } catch {
    return null;
  }
}
function getVercelKnownOrigins() {
  const origins = /* @__PURE__ */ new Set();
  const envHosts = [
    process.env["VERCEL_PROJECT_PRODUCTION_URL"],
    process.env["VERCEL_URL"],
    process.env["VERCEL_BRANCH_URL"]
  ];
  for (const host of envHosts) {
    const cleaned = (host || "").trim().replace(/^https?:\/\//i, "").replace(/\/+$/, "");
    if (cleaned) {
      origins.add(`https://${cleaned}`);
    }
  }
  return Array.from(origins);
}
function getExtraAllowedOrigins() {
  const raw = (process.env["ALLOWED_ORIGINS"] || "").trim();
  if (!raw) return [];
  const origins = [];
  for (const part of raw.split(",")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    try {
      origins.push(new URL(trimmed).origin);
    } catch {
    }
  }
  return origins;
}
function getAppUrl(req) {
  const configuredAppUrl = getConfiguredAppUrl();
  if (!isVercel && configuredAppUrl) {
    return configuredAppUrl;
  }
  if (isVercel) {
    const forwardedHost = normalizeHostHeader(req?.headers?.["x-forwarded-host"] || req?.headers?.["host"]);
    if (forwardedHost && /^[a-z0-9.-]+(?::\d+)?$/.test(forwardedHost)) {
      return `https://${forwardedHost}`;
    }
    if (configuredAppUrl) {
      return configuredAppUrl;
    }
    const vercelOrigins = getVercelKnownOrigins();
    if (vercelOrigins.length > 0) {
      return vercelOrigins[0];
    }
  }
  return configuredAppUrl || "http://localhost:3000";
}
function getPairedAiStudioOrigin(origin) {
  try {
    const parsed = new URL(origin);
    if (parsed.hostname.startsWith("ais-dev-")) {
      return `${parsed.protocol}//${parsed.hostname.replace(/^ais-dev-/, "ais-pre-")}${parsed.port ? `:${parsed.port}` : ""}`;
    }
    if (parsed.hostname.startsWith("ais-pre-")) {
      return `${parsed.protocol}//${parsed.hostname.replace(/^ais-pre-/, "ais-dev-")}${parsed.port ? `:${parsed.port}` : ""}`;
    }
  } catch {
  }
  return null;
}
function getConfiguredSharedAppUrl() {
  const raw = (process.env["SHARED_APP_URL"] || "").trim();
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return parsed.origin;
  } catch {
    return null;
  }
}
function isAllowedRequestOrigin(originHeader, req) {
  const allowed = /* @__PURE__ */ new Set();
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
  const requestHosts = [
    normalizeHostHeader(req?.headers?.["x-forwarded-host"]),
    normalizeHostHeader(req?.headers?.["host"])
  ];
  for (const host of requestHosts) {
    if (!host || !/^[a-z0-9.-]+(?::\d+)?$/.test(host)) continue;
    allowed.add(`https://${host}`);
    if (host.startsWith("localhost") || host.startsWith("127.0.0.1")) {
      allowed.add(`http://${host}`);
    }
  }
  if (isVercel) {
    for (const vo of getVercelKnownOrigins()) {
      allowed.add(vo);
    }
  } else if (!configuredAppUrl) {
    allowed.add("http://localhost:3000");
  }
  if (originHeader) {
    try {
      return allowed.has(new URL(originHeader).origin);
    } catch {
      return false;
    }
  }
  const refererHeader = req?.headers?.["referer"];
  const referer = Array.isArray(refererHeader) ? refererHeader[0] : refererHeader;
  if (referer) {
    try {
      return allowed.has(new URL(referer).origin);
    } catch {
      return false;
    }
  }
  const fetchSiteHeader = req?.headers?.["sec-fetch-site"];
  const fetchSite = (Array.isArray(fetchSiteHeader) ? fetchSiteHeader[0] : fetchSiteHeader || "").toLowerCase();
  return fetchSite === "same-origin";
}
function getRedirectUri(provider, req) {
  return `${getAppUrl(req)}/auth/callback/${provider}`;
}
function renderOAuthCallbackHtml(success, provider, errorMessage) {
  const payload = success ? { type: "OAUTH_AUTH_SUCCESS", provider } : {
    type: "OAUTH_AUTH_ERROR",
    provider,
    error: errorMessage || "Authentication failed"
  };
  const safeJson = JSON.stringify(payload).replace(/</g, "\\u003c");
  const statusText = success ? "Authentication successful. Closing window..." : "Authentication could not be completed. You may close this window.";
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
var STATE_TTL_MS, MAX_PENDING_STATES, SESSION_TTL_MS, MAX_SESSIONS, VERIFY_TOKEN_TTL_MS, RESET_TOKEN_TTL_MS, MAX_ACTION_TOKENS, MAX_REVOKED_SESSIONS, KV_STATE_KEY, STATE_COOKIE_NAME, SESSION_COOKIE_NAME, isVercel, DATA_DIR, DB_FILE, globalRef;
var init_authStore = __esm({
  "server/authStore.ts"() {
    STATE_TTL_MS = 10 * 60 * 1e3;
    MAX_PENDING_STATES = 1e3;
    SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1e3;
    MAX_SESSIONS = 5e3;
    VERIFY_TOKEN_TTL_MS = 60 * 60 * 1e3;
    RESET_TOKEN_TTL_MS = 30 * 60 * 1e3;
    MAX_ACTION_TOKENS = 2e3;
    MAX_REVOKED_SESSIONS = 5e3;
    KV_STATE_KEY = "prism_ai:auth_db:v1";
    STATE_COOKIE_NAME = "prism_oauth_state_nonce";
    SESSION_COOKIE_NAME = "prism_session";
    isVercel = process.env["VERCEL"] === "1" || Boolean(process.env["VERCEL_ENV"]);
    DATA_DIR = isVercel ? "/tmp/prism-ai-data" : path.resolve(process.cwd(), ".data");
    DB_FILE = path.join(DATA_DIR, "prism-auth-db.json");
    globalRef = globalThis;
  }
});

// server/oauthProviders.ts
async function readUpstreamJson(resp, context) {
  const text2 = await resp.text();
  if (!text2.trim()) {
    throw new Error(`${context} returned an empty response (HTTP ${resp.status}).`);
  }
  try {
    return JSON.parse(text2);
  } catch {
    throw new Error(`${context} returned an unexpected non-JSON response (HTTP ${resp.status}).`);
  }
}
function isOAuthProviderId(value) {
  return value === "google" || value === "github" || value === "apple" || value === "microsoft";
}
function getProviderMeta(provider) {
  return PROVIDERS[provider];
}
function getProviderCredentials(provider) {
  const meta = PROVIDERS[provider];
  return {
    clientId: (process.env[meta.clientIdEnv] || "").trim(),
    clientSecret: (process.env[meta.clientSecretEnv] || "").trim()
  };
}
function isProviderConfigured(provider) {
  const { clientId, clientSecret } = getProviderCredentials(provider);
  return Boolean(clientId && clientSecret);
}
function getAllProviderStatuses(req) {
  const result = {};
  for (const id of Object.keys(PROVIDERS)) {
    const meta = PROVIDERS[id];
    result[id] = {
      id,
      label: meta.label,
      configured: isProviderConfigured(id),
      requiredEnvVars: [meta.clientIdEnv, meta.clientSecretEnv],
      callbackUrl: getRedirectUri(id, req),
      docsUrl: meta.docsUrl
    };
  }
  return result;
}
function buildProviderAuthorizeUrl(params) {
  const { provider, state, codeChallenge, req } = params;
  const { clientId } = getProviderCredentials(provider);
  const redirectUri = getRedirectUri(provider, req);
  if (provider === "google") {
    const query2 = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: "code",
      scope: "openid email profile",
      state,
      access_type: "online",
      prompt: "select_account"
    });
    if (codeChallenge) {
      query2.set("code_challenge", codeChallenge);
      query2.set("code_challenge_method", "S256");
    }
    return `https://accounts.google.com/o/oauth2/v2/auth?${query2.toString()}`;
  }
  if (provider === "github") {
    const query2 = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      scope: "read:user user:email",
      state
    });
    return `https://github.com/login/oauth/authorize?${query2.toString()}`;
  }
  if (provider === "apple") {
    const query2 = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: "code",
      scope: "name email",
      response_mode: "form_post",
      state
    });
    return `https://appleid.apple.com/auth/authorize?${query2.toString()}`;
  }
  const tenant = (process.env["MICROSOFT_TENANT_ID"] || "common").trim() || "common";
  const query = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    response_mode: "query",
    scope: "openid profile email User.Read",
    state,
    prompt: "select_account"
  });
  if (codeChallenge) {
    query.set("code_challenge", codeChallenge);
    query.set("code_challenge_method", "S256");
  }
  return `https://login.microsoftonline.com/${encodeURIComponent(tenant)}/oauth2/v2.0/authorize?${query.toString()}`;
}
function decodeJwtPayload(jwt) {
  const segments = jwt.split(".");
  if (segments.length < 2) {
    throw new Error("Malformed identity token from provider");
  }
  const jsonStr = Buffer.from(segments[1], "base64url").toString("utf8");
  return JSON.parse(jsonStr);
}
async function exchangeCodeForProfile(params) {
  const { provider, code, codeVerifier, redirectUriOverride, appleUserJson, req } = params;
  const { clientId, clientSecret } = getProviderCredentials(provider);
  const redirectUri = redirectUriOverride || getRedirectUri(provider, req);
  if (!clientId || !clientSecret) {
    throw new Error(`${PROVIDERS[provider].label} OAuth credentials are not configured.`);
  }
  if (provider === "google") {
    const body2 = new URLSearchParams({
      grant_type: "authorization_code",
      client_id: clientId,
      client_secret: clientSecret,
      code,
      redirect_uri: redirectUri
    });
    if (codeVerifier) body2.set("code_verifier", codeVerifier);
    const tokenResp2 = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: body2
    });
    const tokenData2 = await readUpstreamJson(tokenResp2, "Google token endpoint");
    if (!tokenResp2.ok || !tokenData2.access_token) {
      throw new Error(tokenData2.error_description || tokenData2.error || "Google token exchange failed");
    }
    const userResp = await fetch("https://openidconnect.googleapis.com/v1/userinfo", {
      headers: { Authorization: `Bearer ${tokenData2.access_token}` }
    });
    const userData = await readUpstreamJson(userResp, "Google profile endpoint");
    if (!userResp.ok || !userData.sub || !userData.email) {
      throw new Error("Could not retrieve Google user profile");
    }
    return {
      provider: "google",
      providerUserId: String(userData.sub),
      email: userData.email,
      emailVerified: Boolean(userData.email_verified),
      name: userData.name || userData.email.split("@")[0],
      avatarUrl: userData.picture || null
    };
  }
  if (provider === "github") {
    const tokenResp2 = await fetch("https://github.com/login/oauth/access_token", {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/x-www-form-urlencoded"
      },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        code,
        redirect_uri: redirectUri
      })
    });
    const tokenData2 = await readUpstreamJson(tokenResp2, "GitHub token endpoint");
    if (!tokenResp2.ok || !tokenData2.access_token) {
      throw new Error(tokenData2.error_description || tokenData2.error || "GitHub token exchange failed");
    }
    const ghHeaders = {
      Authorization: `Bearer ${tokenData2.access_token}`,
      Accept: "application/vnd.github+json",
      "User-Agent": "PRISM-AI-Auth"
    };
    const userResp = await fetch("https://api.github.com/user", { headers: ghHeaders });
    const userData = await readUpstreamJson(userResp, "GitHub profile endpoint");
    if (!userResp.ok || !userData.id) {
      throw new Error("Could not retrieve GitHub user profile");
    }
    let email2 = userData.email || "";
    let emailVerified = false;
    const emailsResp = await fetch("https://api.github.com/user/emails", { headers: ghHeaders });
    if (emailsResp.ok) {
      const emails = await readUpstreamJson(emailsResp, "GitHub emails endpoint");
      const primaryVerified = emails.find((e) => e.primary && e.verified) || emails.find((e) => e.verified);
      if (primaryVerified) {
        email2 = primaryVerified.email;
        emailVerified = primaryVerified.verified;
      }
    }
    if (!email2) {
      throw new Error("GitHub account has no accessible email address. Ensure user:email scope is granted.");
    }
    return {
      provider: "github",
      providerUserId: String(userData.id),
      email: email2,
      emailVerified,
      name: userData.name || userData.login || email2.split("@")[0],
      avatarUrl: userData.avatar_url || null
    };
  }
  if (provider === "apple") {
    const tokenResp2 = await fetch("https://appleid.apple.com/auth/token", {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json"
      },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        client_id: clientId,
        client_secret: clientSecret,
        code,
        redirect_uri: redirectUri
      })
    });
    const tokenData2 = await readUpstreamJson(tokenResp2, "Apple token endpoint");
    if (!tokenResp2.ok || !tokenData2.id_token) {
      throw new Error(tokenData2.error_description || tokenData2.error || "Apple token exchange failed");
    }
    const claims = decodeJwtPayload(tokenData2.id_token);
    if (claims["iss"] !== "https://appleid.apple.com" || claims["aud"] !== clientId) {
      throw new Error("Invalid Apple identity token claims");
    }
    const sub = typeof claims["sub"] === "string" ? claims["sub"] : "";
    const email2 = typeof claims["email"] === "string" ? claims["email"] : "";
    const emailVerified = claims["email_verified"] === true || claims["email_verified"] === "true";
    if (!sub || !email2) {
      throw new Error("Apple identity token did not include user email");
    }
    let name = email2.split("@")[0];
    if (appleUserJson) {
      try {
        const parsed = JSON.parse(appleUserJson);
        const composed = [parsed.name?.firstName, parsed.name?.lastName].filter(Boolean).join(" ").trim();
        if (composed) name = composed;
      } catch {
      }
    }
    return {
      provider: "apple",
      providerUserId: sub,
      email: email2,
      emailVerified,
      name,
      avatarUrl: null
    };
  }
  const tenant = (process.env["MICROSOFT_TENANT_ID"] || "common").trim() || "common";
  const body = new URLSearchParams({
    grant_type: "authorization_code",
    client_id: clientId,
    client_secret: clientSecret,
    code,
    redirect_uri: redirectUri,
    scope: "openid profile email User.Read"
  });
  if (codeVerifier) body.set("code_verifier", codeVerifier);
  const tokenResp = await fetch(
    `https://login.microsoftonline.com/${encodeURIComponent(tenant)}/oauth2/v2.0/token`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json"
      },
      body
    }
  );
  const tokenData = await readUpstreamJson(tokenResp, "Microsoft token endpoint");
  if (!tokenResp.ok || !tokenData.access_token) {
    throw new Error(tokenData.error_description || tokenData.error || "Microsoft token exchange failed");
  }
  const graphResp = await fetch("https://graph.microsoft.com/v1.0/me", {
    headers: { Authorization: `Bearer ${tokenData.access_token}` }
  });
  const graphData = await readUpstreamJson(graphResp, "Microsoft Graph profile endpoint");
  const email = graphData.mail || graphData.userPrincipalName || "";
  if (!graphResp.ok || !graphData.id || !email) {
    throw new Error("Could not retrieve Microsoft user profile");
  }
  return {
    provider: "microsoft",
    providerUserId: String(graphData.id),
    email,
    emailVerified: true,
    name: graphData.displayName || email.split("@")[0],
    avatarUrl: null
  };
}
var PROVIDERS;
var init_oauthProviders = __esm({
  "server/oauthProviders.ts"() {
    init_authStore();
    PROVIDERS = {
      google: {
        id: "google",
        label: "Google",
        clientIdEnv: "GOOGLE_CLIENT_ID",
        clientSecretEnv: "GOOGLE_CLIENT_SECRET",
        usePkce: true,
        docsUrl: "https://console.cloud.google.com/apis/credentials"
      },
      github: {
        id: "github",
        label: "GitHub",
        clientIdEnv: "GITHUB_CLIENT_ID",
        clientSecretEnv: "GITHUB_CLIENT_SECRET",
        usePkce: false,
        docsUrl: "https://github.com/settings/developers"
      },
      apple: {
        id: "apple",
        label: "Apple",
        clientIdEnv: "APPLE_CLIENT_ID",
        clientSecretEnv: "APPLE_CLIENT_SECRET",
        usePkce: false,
        docsUrl: "https://developer.apple.com/account/resources/identifiers/list/serviceId"
      },
      microsoft: {
        id: "microsoft",
        label: "Microsoft",
        clientIdEnv: "MICROSOFT_CLIENT_ID",
        clientSecretEnv: "MICROSOFT_CLIENT_SECRET",
        usePkce: true,
        docsUrl: "https://portal.azure.com/#view/Microsoft_AAD_RegisteredApps"
      }
    };
  }
});

// server/emailDelivery.ts
function isEmailDeliveryConfigured() {
  return Boolean(process.env["RESEND_API_KEY"]?.trim() && process.env["EMAIL_FROM"]?.trim());
}
async function sendAuthEmail(params) {
  const apiKey = process.env["RESEND_API_KEY"]?.trim();
  const from = process.env["EMAIL_FROM"]?.trim();
  if (!apiKey || !from) {
    return {
      delivered: false,
      providerConfigured: false
    };
  }
  try {
    const resp = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        from,
        to: [params.to],
        subject: params.subject,
        html: params.html,
        text: params.text
      })
    });
    if (!resp.ok) {
      const errText = await resp.text().catch(() => "Email delivery error");
      return {
        delivered: false,
        providerConfigured: true,
        error: errText
      };
    }
    return { delivered: true, providerConfigured: true };
  } catch (err) {
    return {
      delivered: false,
      providerConfigured: true,
      error: err instanceof Error ? err.message : "Network error sending email"
    };
  }
}
function escapeHtml(str) {
  return str.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}
var init_emailDelivery = __esm({
  "server/emailDelivery.ts"() {
  }
});

// server/aiService.ts
function getConfiguredApiKey() {
  const key = (process.env["GEMINI_API_KEY"] || "").trim();
  if (!key || key === "MY_GEMINI_API_KEY") return null;
  return key;
}
async function getGenAiClient() {
  const apiKey = getConfiguredApiKey();
  if (!apiKey) {
    throw new AiServiceError(
      "AI responses require GEMINI_API_KEY in your server environment variables.",
      422,
      "MISSING_API_KEY"
    );
  }
  if (!cachedClient || cachedClient.apiKey !== apiKey) {
    const { GoogleGenAI, ThinkingLevel } = await import("@google/genai");
    cachedClient = {
      apiKey,
      ai: new GoogleGenAI({
        apiKey,
        httpOptions: {
          headers: { "User-Agent": "aistudio-build" }
        }
      }),
      ThinkingLevel
    };
  }
  return { ai: cachedClient.ai, ThinkingLevel: cachedClient.ThinkingLevel };
}
function getAiEngineStatus() {
  const configured = Boolean(getConfiguredApiKey());
  return {
    configured,
    provider: "Google Gemini",
    model: PRISM_AI_MODEL,
    problemStatementLoaded: true,
    message: configured ? `Connected to ${PRISM_AI_MODEL}` : "GEMINI_API_KEY is not configured on the server yet."
  };
}
function isValidWorkspaceMode(value) {
  return value === "general" || value === "code" || value === "writing" || value === "analyze";
}
function isValidSpeedMode(value) {
  return value === "fast" || value === "deep";
}
function buildSystemInstruction(mode, projectContext, voiceMode) {
  const base = (MODE_INSTRUCTIONS[mode] || MODE_INSTRUCTIONS.general) + (voiceMode ? VOICE_ADDENDUM : "");
  if (!projectContext) return base;
  const lines = [
    base,
    "",
    "Active user project context:",
    `Project Name: ${projectContext.name}`
  ];
  if (projectContext.description.trim()) {
    lines.push(`Description: ${projectContext.description.trim().slice(0, 600)}`);
  }
  if (projectContext.notes.trim()) {
    lines.push(`Notes:
${projectContext.notes.trim().slice(0, 3e3)}`);
  }
  return lines.join("\n");
}
function formatCurrentPromptWithAttachments(prompt, attachments) {
  if (!attachments.length) return prompt;
  const blocks = attachments.map((file, idx) => {
    const safeName = file.name.replace(/[\r\n`]/g, "").slice(0, 120) || `attachment-${idx + 1}.txt`;
    return `--- Attached File ${idx + 1}: ${safeName} ---
${file.content}
--- End of ${safeName} ---`;
  });
  return `${prompt}

${blocks.join("\n\n")}`;
}
function buildContents(history, prompt, attachments) {
  const recentHistory = history.slice(-14).map((turn) => ({
    role: turn.role === "assistant" ? "model" : "user",
    parts: [{ text: turn.content }]
  }));
  const currentUserText = formatCurrentPromptWithAttachments(prompt, attachments);
  return [
    ...recentHistory,
    {
      role: "user",
      parts: [{ text: currentUserText }]
    }
  ];
}
function mapProviderError(err) {
  if (err instanceof AiServiceError) return err;
  const rawMessage = err instanceof Error ? err.message : String(err);
  const lower = rawMessage.toLowerCase();
  if (lower.includes("api key") || lower.includes("permission denied") || lower.includes("401") || lower.includes("403")) {
    return new AiServiceError(
      "The configured GEMINI_API_KEY was rejected by the AI provider. Verify the key in your environment settings.",
      422,
      "API_KEY_INVALID"
    );
  }
  if (lower.includes("429") || lower.includes("quota") || lower.includes("rate limit") || lower.includes("resource_exhausted")) {
    return new AiServiceError(
      "AI request limit reached briefly. Please wait a moment and try again.",
      429,
      "RATE_LIMITED"
    );
  }
  console.error("PRISM AI generation error:", err);
  return new AiServiceError(
    "PRISM AI could not complete that request right now. Please try again shortly.",
    500,
    "AI_UPSTREAM_ERROR"
  );
}
async function generatePrismReply(params) {
  const { ai, ThinkingLevel } = await getGenAiClient();
  const startedAt = Date.now();
  const speed = params.speed ?? "fast";
  const contents = buildContents(params.history, params.prompt, params.attachments);
  try {
    const response = await ai.models.generateContent({
      model: PRISM_AI_MODEL,
      contents,
      config: {
        systemInstruction: buildSystemInstruction(params.mode, params.projectContext),
        ...speed === "deep" ? { thinkingConfig: { thinkingLevel: ThinkingLevel.MEDIUM } } : {}
      }
    });
    const text2 = (response.text || "").trim();
    if (!text2) {
      throw new AiServiceError(
        "PRISM AI did not return a text response for that prompt. Please rephrase and try again.",
        500,
        "EMPTY_RESPONSE"
      );
    }
    return {
      text: text2,
      model: PRISM_AI_MODEL,
      durationMs: Date.now() - startedAt
    };
  } catch (err) {
    throw mapProviderError(err);
  }
}
async function streamPrismReply(params) {
  const { ai, ThinkingLevel } = await getGenAiClient();
  const startedAt = Date.now();
  const speed = params.speed ?? "fast";
  const steps = [];
  const emitStep = (step) => {
    const existingIdx = steps.findIndex((s) => s.id === step.id);
    if (existingIdx >= 0) {
      steps[existingIdx] = step;
    } else {
      steps.push(step);
    }
    params.onEvent({ type: "step", step });
  };
  const prepStart = Date.now();
  const modeLabel = params.mode === "code" ? "Code mode" : params.mode === "writing" ? "Writing mode" : params.mode === "analyze" ? "Analyze mode" : params.voiceMode ? "Voice conversation" : "General assistant";
  const contextParts = [modeLabel];
  if (params.history.length > 0) {
    const turns = Math.min(params.history.length, 14);
    contextParts.push(`${turns} prior ${turns === 1 ? "message" : "messages"}`);
  }
  if (params.projectContext) {
    contextParts.push(`Project: ${params.projectContext.name}`);
  }
  if (params.attachments.length > 0) {
    contextParts.push(
      `${params.attachments.length} ${params.attachments.length === 1 ? "file" : "files"}`
    );
  }
  const contents = buildContents(params.history, params.prompt, params.attachments);
  const systemInstruction = buildSystemInstruction(
    params.mode,
    params.projectContext,
    params.voiceMode
  );
  emitStep({
    id: "prepare",
    label: "Prepared prompt & context",
    detail: contextParts.join(" \xB7 "),
    status: "done",
    durationMs: Math.max(1, Date.now() - prepStart)
  });
  const thinkStart = Date.now();
  const isDeep = speed === "deep";
  emitStep({
    id: "reason",
    label: isDeep ? "Reasoning deeply with Gemini" : "Analyzing with Gemini Fast",
    detail: isDeep ? "Balanced thinking depth" : "Low-latency instant path",
    status: "running"
  });
  let fullText = "";
  let fullThoughts = "";
  let firstTextReceived = false;
  let streamStart = 0;
  let aborted = false;
  try {
    const stream = await ai.models.generateContentStream({
      model: PRISM_AI_MODEL,
      contents,
      config: {
        systemInstruction,
        ...isDeep ? {
          thinkingConfig: {
            thinkingLevel: ThinkingLevel.MEDIUM,
            includeThoughts: true
          }
        } : {},
        ...params.signal ? { abortSignal: params.signal } : {}
      }
    });
    for await (const chunk of stream) {
      if (params.signal?.aborted) {
        aborted = true;
        break;
      }
      const parts = chunk.candidates?.[0]?.content?.parts;
      if (Array.isArray(parts) && parts.length > 0) {
        for (const part of parts) {
          const partText = typeof part.text === "string" ? part.text : "";
          if (!partText) continue;
          if (part.thought) {
            fullThoughts += partText;
            params.onEvent({ type: "thought", text: partText });
          } else {
            if (!firstTextReceived) {
              firstTextReceived = true;
              streamStart = Date.now();
              emitStep({
                id: "reason",
                label: isDeep ? "Reasoned through prompt" : "Analyzed prompt",
                detail: isDeep ? "Deep reasoning ready" : "Fast path ready",
                status: "done",
                durationMs: Date.now() - thinkStart
              });
              emitStep({
                id: "generate",
                label: "Streaming response",
                status: "running"
              });
            }
            fullText += partText;
            params.onEvent({ type: "delta", text: partText });
          }
        }
      } else if (typeof chunk.text === "string" && chunk.text.length > 0) {
        if (!firstTextReceived) {
          firstTextReceived = true;
          streamStart = Date.now();
          emitStep({
            id: "reason",
            label: isDeep ? "Reasoned through prompt" : "Analyzed prompt",
            detail: isDeep ? "Deep reasoning ready" : "Fast path ready",
            status: "done",
            durationMs: Date.now() - thinkStart
          });
          emitStep({
            id: "generate",
            label: "Streaming response",
            status: "running"
          });
        }
        fullText += chunk.text;
        params.onEvent({ type: "delta", text: chunk.text });
      }
    }
    const totalMs = Date.now() - startedAt;
    if (!firstTextReceived) {
      emitStep({
        id: "reason",
        label: isDeep ? "Reasoned through prompt" : "Analyzed prompt",
        status: "done",
        durationMs: Date.now() - thinkStart
      });
    } else {
      emitStep({
        id: "generate",
        label: aborted ? "Response stopped early" : "Generated response",
        detail: `${Math.max(1, fullText.trim().split(/\s+/).length)} words`,
        status: "done",
        durationMs: Math.max(1, Date.now() - streamStart)
      });
    }
    const trimmedText = fullText.trim();
    if (!trimmedText && !aborted) {
      throw new AiServiceError(
        "PRISM AI did not return a text response for that prompt. Please rephrase and try again.",
        500,
        "EMPTY_RESPONSE"
      );
    }
    return {
      text: trimmedText,
      thoughts: fullThoughts.trim(),
      model: PRISM_AI_MODEL,
      processSteps: steps,
      durationMs: totalMs,
      aborted
    };
  } catch (err) {
    if (params.signal?.aborted) {
      const totalMs = Date.now() - startedAt;
      if (firstTextReceived) {
        emitStep({
          id: "generate",
          label: "Response stopped",
          status: "done",
          durationMs: Math.max(1, Date.now() - streamStart)
        });
      }
      return {
        text: fullText.trim(),
        thoughts: fullThoughts.trim(),
        model: PRISM_AI_MODEL,
        processSteps: steps,
        durationMs: totalMs,
        aborted: true
      };
    }
    throw mapProviderError(err);
  }
}
var AiServiceError, PRISM_AI_MODEL, MODE_INSTRUCTIONS, VOICE_ADDENDUM, cachedClient;
var init_aiService = __esm({
  "server/aiService.ts"() {
    AiServiceError = class extends Error {
      constructor(message, status, code) {
        super(message);
        this.name = "AiServiceError";
        this.status = status;
        this.code = code;
      }
    };
    PRISM_AI_MODEL = "gemini-3.5-flash-lite";
    MODE_INSTRUCTIONS = {
      general: "You are PRISM AI, a clear, sharp, and fast assistant. Give direct, well-structured answers using clean Markdown formatting when helpful.",
      code: "You are PRISM AI in Code mode. Provide accurate, production-ready code with concise explanations, edge-case awareness, and properly labeled Markdown code fences.",
      writing: "You are PRISM AI in Writing mode. Produce crisp, natural, audience-appropriate prose, outlines, or edits with strong clarity and flow.",
      analyze: "You are PRISM AI in Analyze mode. Break down complex questions, documents, or data into clear insights, key trade-offs, and actionable next steps."
    };
    VOICE_ADDENDUM = "\n\nVoice conversation mode is active: reply naturally, warmly, and concisely in 2 to 4 crisp spoken sentences unless the user explicitly asks for a long explanation. Avoid markdown tables, raw URLs, or code fences unless requested.";
    cachedClient = null;
  }
});

// server/workspaceStore.ts
import crypto2 from "node:crypto";
import fs2 from "node:fs";
import path2 from "node:path";
function getStore2() {
  if (!globalRef2.__prismWorkspaceStore) {
    globalRef2.__prismWorkspaceStore = {
      projectsById: /* @__PURE__ */ new Map(),
      conversationsById: /* @__PURE__ */ new Map(),
      savedById: /* @__PURE__ */ new Map(),
      prefsByUserId: /* @__PURE__ */ new Map(),
      initialized: false,
      lastKvSyncAt: 0
    };
  }
  const store = globalRef2.__prismWorkspaceStore;
  if (!store.initialized) {
    store.initialized = true;
    loadFromDisk2(store);
  }
  return store;
}
function getKvConfig2() {
  const url = (process.env["KV_REST_API_URL"] || process.env["UPSTASH_REDIS_REST_URL"] || "").trim().replace(/\/+$/, "");
  const token = (process.env["KV_REST_API_TOKEN"] || process.env["UPSTASH_REDIS_REST_TOKEN"] || "").trim();
  if (!url || !token) return null;
  return { url, token };
}
function serializeStore2(store) {
  return {
    projects: Array.from(store.projectsById.values()),
    conversations: Array.from(store.conversationsById.values()),
    savedItems: Array.from(store.savedById.values()),
    preferences: Array.from(store.prefsByUserId.entries()).map(([userId, prefs]) => ({
      userId,
      prefs
    }))
  };
}
function hydrateStore2(store, parsed) {
  if (Array.isArray(parsed.projects)) {
    for (const p of parsed.projects) {
      if (p?.id && p?.userId) store.projectsById.set(p.id, p);
    }
  }
  if (Array.isArray(parsed.conversations)) {
    for (const c of parsed.conversations) {
      if (c?.id && c?.userId) {
        store.conversationsById.set(c.id, {
          ...c,
          mode: c.mode || "general",
          messages: Array.isArray(c.messages) ? c.messages : []
        });
      }
    }
  }
  if (Array.isArray(parsed.savedItems)) {
    for (const s of parsed.savedItems) {
      if (s?.id && s?.userId) store.savedById.set(s.id, s);
    }
  }
  if (Array.isArray(parsed.preferences)) {
    for (const entry of parsed.preferences) {
      if (entry?.userId && entry?.prefs) {
        store.prefsByUserId.set(entry.userId, entry.prefs);
      }
    }
  }
}
function loadFromDisk2(store) {
  try {
    if (!fs2.existsSync(DB_FILE2)) return;
    const raw = fs2.readFileSync(DB_FILE2, "utf8");
    const parsed = JSON.parse(raw);
    hydrateStore2(store, parsed);
  } catch {
  }
}
function persistToDisk2(store) {
  try {
    const resolvedDb = path2.resolve(DB_FILE2);
    if (!resolvedDb.startsWith(DATA_DIR2 + path2.sep)) return;
    if (!fs2.existsSync(DATA_DIR2)) {
      fs2.mkdirSync(DATA_DIR2, { recursive: true, mode: 448 });
    }
    const payload = serializeStore2(store);
    const tmpFile = `${resolvedDb}.${crypto2.randomBytes(6).toString("hex")}.tmp`;
    fs2.writeFileSync(tmpFile, JSON.stringify(payload, null, 2), { mode: 384 });
    fs2.renameSync(tmpFile, resolvedDb);
  } catch {
  }
}
async function syncWorkspaceFromRemote(force = false) {
  const kv = getKvConfig2();
  if (!kv) return;
  const store = getStore2();
  const now = Date.now();
  if (!force && now - store.lastKvSyncAt < 500) return;
  try {
    const resp = await fetch(`${kv.url}/get/${encodeURIComponent(KV_WORKSPACE_KEY)}`, {
      headers: { Authorization: `Bearer ${kv.token}` }
    });
    if (!resp.ok) return;
    const data = await resp.json();
    if (typeof data.result === "string" && data.result.length > 0) {
      const parsed = JSON.parse(data.result);
      hydrateStore2(store, parsed);
    }
    store.lastKvSyncAt = Date.now();
  } catch {
  }
}
async function flushWorkspaceStore() {
  const store = getStore2();
  persistToDisk2(store);
  const kv = getKvConfig2();
  if (!kv) return;
  try {
    const payload = JSON.stringify(serializeStore2(store));
    await fetch(`${kv.url}/set/${encodeURIComponent(KV_WORKSPACE_KEY)}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${kv.token}`,
        "Content-Type": "application/json"
      },
      body: payload
    });
    store.lastKvSyncAt = Date.now();
  } catch {
  }
}
function byNewest(a, b) {
  const tsA = Date.parse(a.updatedAt || a.createdAt) || 0;
  const tsB = Date.parse(b.updatedAt || b.createdAt) || 0;
  return tsB - tsA;
}
function buildConversationTitle(prompt) {
  const singleLine = prompt.replace(/\s+/g, " ").trim();
  if (singleLine.length <= 58) return singleLine || "New conversation";
  return `${singleLine.slice(0, 55).trimEnd()}...`;
}
function listUserProjects(userId) {
  const store = getStore2();
  return Array.from(store.projectsById.values()).filter((p) => p.userId === userId).sort(byNewest);
}
function getUserProject(userId, projectId) {
  const store = getStore2();
  const project = store.projectsById.get(projectId);
  if (!project || project.userId !== userId) return null;
  return project;
}
async function createUserProject(userId, input) {
  const store = getStore2();
  const existing = listUserProjects(userId);
  if (existing.length >= MAX_PROJECTS_PER_USER) {
    throw new Error("PROJECT_LIMIT_REACHED");
  }
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const project = {
    id: `prj_${crypto2.randomBytes(8).toString("hex")}`,
    userId,
    name: input.name.trim().slice(0, 80),
    description: (input.description || "").trim().slice(0, 400),
    notes: (input.notes || "").trim().slice(0, 8e3),
    createdAt: now,
    updatedAt: now
  };
  store.projectsById.set(project.id, project);
  await flushWorkspaceStore();
  return project;
}
async function updateUserProject(userId, projectId, patch) {
  const store = getStore2();
  const project = store.projectsById.get(projectId);
  if (!project || project.userId !== userId) return null;
  if (typeof patch.name === "string") {
    const trimmed = patch.name.trim();
    if (trimmed.length >= 1) project.name = trimmed.slice(0, 80);
  }
  if (typeof patch.description === "string") {
    project.description = patch.description.trim().slice(0, 400);
  }
  if (typeof patch.notes === "string") {
    project.notes = patch.notes.slice(0, 8e3);
  }
  project.updatedAt = (/* @__PURE__ */ new Date()).toISOString();
  await flushWorkspaceStore();
  return project;
}
async function deleteUserProject(userId, projectId) {
  const store = getStore2();
  const project = store.projectsById.get(projectId);
  if (!project || project.userId !== userId) return false;
  store.projectsById.delete(projectId);
  for (const conv of store.conversationsById.values()) {
    if (conv.userId === userId && conv.projectId === projectId) {
      conv.projectId = null;
    }
  }
  for (const item of store.savedById.values()) {
    if (item.userId === userId && item.projectId === projectId) {
      item.projectId = null;
    }
  }
  const prefs = store.prefsByUserId.get(userId);
  if (prefs && prefs.defaultProjectId === projectId) {
    prefs.defaultProjectId = null;
  }
  await flushWorkspaceStore();
  return true;
}
function listUserConversations(userId, query) {
  const store = getStore2();
  const q = (query || "").trim().toLowerCase();
  const list = Array.from(store.conversationsById.values()).filter((c) => c.userId === userId).sort(byNewest);
  if (!q) return list;
  return list.filter(
    (c) => c.title.toLowerCase().includes(q) || c.messages.some((m) => m.content.toLowerCase().includes(q))
  );
}
function getUserConversation(userId, conversationId) {
  const store = getStore2();
  const conv = store.conversationsById.get(conversationId);
  if (!conv || conv.userId !== userId) return null;
  return conv;
}
async function appendConversationExchange(params) {
  const store = getStore2();
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const replyNow = new Date(Date.now() + 1).toISOString();
  let conversation = null;
  if (params.conversationId) {
    const existing = store.conversationsById.get(params.conversationId);
    if (existing && existing.userId === params.userId) {
      conversation = existing;
    }
  }
  if (!conversation) {
    const existingList = listUserConversations(params.userId);
    if (existingList.length >= MAX_CONVERSATIONS_PER_USER) {
      const oldest = existingList[existingList.length - 1];
      if (oldest) store.conversationsById.delete(oldest.id);
    }
    conversation = {
      id: `cnv_${crypto2.randomBytes(8).toString("hex")}`,
      userId: params.userId,
      title: buildConversationTitle(params.userPrompt),
      projectId: params.projectId ?? null,
      mode: params.mode,
      messages: [],
      createdAt: now,
      updatedAt: now
    };
    store.conversationsById.set(conversation.id, conversation);
  } else {
    conversation.mode = params.mode;
    if (params.projectId !== void 0) {
      conversation.projectId = params.projectId;
    }
  }
  const userMessage = {
    id: `msg_${crypto2.randomBytes(6).toString("hex")}`,
    role: "user",
    content: params.userPrompt,
    createdAt: now,
    ...params.attachmentNames && params.attachmentNames.length > 0 ? { attachmentNames: params.attachmentNames } : {}
  };
  const assistantMessage = {
    id: `msg_${crypto2.randomBytes(6).toString("hex")}`,
    role: "assistant",
    content: params.assistantReply,
    createdAt: replyNow,
    model: params.model,
    ...params.processSteps && params.processSteps.length > 0 ? { processSteps: params.processSteps } : {},
    ...params.thoughts ? { thoughts: params.thoughts } : {},
    ...typeof params.durationMs === "number" ? { durationMs: params.durationMs } : {}
  };
  conversation.messages.push(userMessage, assistantMessage);
  if (conversation.messages.length > MAX_MESSAGES_PER_CONVERSATION) {
    conversation.messages = conversation.messages.slice(-MAX_MESSAGES_PER_CONVERSATION);
  }
  conversation.updatedAt = replyNow;
  await flushWorkspaceStore();
  return { conversation, userMessage, assistantMessage };
}
async function deleteUserConversation(userId, conversationId) {
  const store = getStore2();
  const conv = store.conversationsById.get(conversationId);
  if (!conv || conv.userId !== userId) return false;
  store.conversationsById.delete(conversationId);
  await flushWorkspaceStore();
  return true;
}
async function clearUserConversations(userId) {
  const store = getStore2();
  let deleted = 0;
  for (const [id, conv] of store.conversationsById.entries()) {
    if (conv.userId === userId) {
      store.conversationsById.delete(id);
      deleted += 1;
    }
  }
  if (deleted > 0) {
    await flushWorkspaceStore();
  }
  return deleted;
}
function listUserSavedItems(userId) {
  const store = getStore2();
  return Array.from(store.savedById.values()).filter((s) => s.userId === userId).sort(byNewest);
}
async function createUserSavedItem(userId, input) {
  const store = getStore2();
  const existing = listUserSavedItems(userId);
  if (existing.length >= MAX_SAVED_PER_USER) {
    const oldest = existing[existing.length - 1];
    if (oldest) store.savedById.delete(oldest.id);
  }
  const item = {
    id: `sav_${crypto2.randomBytes(8).toString("hex")}`,
    userId,
    title: input.title.trim().slice(0, 120) || "Saved response",
    content: input.content.trim().slice(0, 32e3),
    conversationId: input.conversationId ?? null,
    projectId: input.projectId ?? null,
    createdAt: (/* @__PURE__ */ new Date()).toISOString()
  };
  store.savedById.set(item.id, item);
  await flushWorkspaceStore();
  return item;
}
async function deleteUserSavedItem(userId, itemId) {
  const store = getStore2();
  const item = store.savedById.get(itemId);
  if (!item || item.userId !== userId) return false;
  store.savedById.delete(itemId);
  await flushWorkspaceStore();
  return true;
}
function getUserPreferences(userId) {
  const store = getStore2();
  return store.prefsByUserId.get(userId) || {
    theme: "dark",
    defaultProjectId: null
  };
}
async function updateUserPreferences(userId, patch) {
  const store = getStore2();
  const current = getUserPreferences(userId);
  const next = {
    theme: patch.theme === "light" || patch.theme === "dark" ? patch.theme : current.theme,
    defaultProjectId: patch.defaultProjectId !== void 0 ? patch.defaultProjectId : current.defaultProjectId
  };
  store.prefsByUserId.set(userId, next);
  await flushWorkspaceStore();
  return next;
}
function getDashboardSummary(userId, aiStatus) {
  const projects2 = listUserProjects(userId);
  const conversations2 = listUserConversations(userId);
  const savedItems2 = listUserSavedItems(userId);
  const messageCount = conversations2.reduce((acc, c) => acc + c.messages.length, 0);
  const activity = [];
  for (const c of conversations2.slice(0, 5)) {
    activity.push({
      id: `act_c_${c.id}`,
      type: "prompt",
      label: c.title,
      targetId: c.id,
      timestamp: c.updatedAt
    });
  }
  for (const p of projects2.slice(0, 4)) {
    activity.push({
      id: `act_p_${p.id}`,
      type: "project_created",
      label: p.name,
      targetId: p.id,
      timestamp: p.updatedAt
    });
  }
  for (const s of savedItems2.slice(0, 4)) {
    activity.push({
      id: `act_s_${s.id}`,
      type: "saved_item",
      label: s.title,
      targetId: s.id,
      timestamp: s.createdAt
    });
  }
  activity.sort((a, b) => (Date.parse(b.timestamp) || 0) - (Date.parse(a.timestamp) || 0));
  return {
    counts: {
      projects: projects2.length,
      conversations: conversations2.length,
      messages: messageCount,
      savedItems: savedItems2.length
    },
    recentProjects: projects2.slice(0, 4),
    recentConversations: conversations2.slice(0, 5),
    recentSaved: savedItems2.slice(0, 4),
    recentActivity: activity.slice(0, 8),
    aiStatus
  };
}
var KV_WORKSPACE_KEY, isVercel2, DATA_DIR2, DB_FILE2, MAX_PROJECTS_PER_USER, MAX_CONVERSATIONS_PER_USER, MAX_MESSAGES_PER_CONVERSATION, MAX_SAVED_PER_USER, globalRef2;
var init_workspaceStore = __esm({
  "server/workspaceStore.ts"() {
    KV_WORKSPACE_KEY = "prism_ai:workspace_db:v1";
    isVercel2 = process.env["VERCEL"] === "1" || Boolean(process.env["VERCEL_ENV"]);
    DATA_DIR2 = isVercel2 ? "/tmp/prism-ai-data" : path2.resolve(process.cwd(), ".data");
    DB_FILE2 = path2.join(DATA_DIR2, "prism-workspace-db.json");
    MAX_PROJECTS_PER_USER = 60;
    MAX_CONVERSATIONS_PER_USER = 100;
    MAX_MESSAGES_PER_CONVERSATION = 100;
    MAX_SAVED_PER_USER = 120;
    globalRef2 = globalThis;
  }
});

// firebase-applet-config.json
var firebase_applet_config_default;
var init_firebase_applet_config = __esm({
  "firebase-applet-config.json"() {
    firebase_applet_config_default = {
      projectId: "modular-hangout-3t3g1",
      appId: "1:134358556055:web:d7771b366d48d7be1838d2",
      apiKey: "AIzaSyBsbaG-hk97JQ0Uwd1Ekan2Kw5vJPTduvo",
      authDomain: "modular-hangout-3t3g1.firebaseapp.com",
      firestoreDatabaseId: "ai-studio-prismaiintro-7cdf8229-b721-44cc-b2f3-77b4047120b8",
      storageBucket: "modular-hangout-3t3g1.firebasestorage.app",
      messagingSenderId: "134358556055",
      measurementId: "",
      oAuthClientId: "134358556055-ccsip2qblq7lecn0ih3292u51lpst6cl.apps.googleusercontent.com",
      recaptchaSiteKey: ""
    };
  }
});

// src/lib/firebase-admin.ts
import crypto3 from "node:crypto";
function isFirebaseAdminConfigured() {
  return Boolean(
    firebase_applet_config_default && typeof firebase_applet_config_default.projectId === "string" && firebase_applet_config_default.projectId.trim().length > 0 && firebase_applet_config_default.projectId !== "remixed-project-id"
  );
}
async function getLazyAdminAuth() {
  if (!adminAuthPromise) {
    adminAuthPromise = (async () => {
      try {
        const [{ getApp: getApp2, getApps, initializeApp }, { getAuth }] = await Promise.all([
          import("firebase-admin/app"),
          import("firebase-admin/auth")
        ]);
        const adminApp = getApps().length ? getApp2() : initializeApp({
          projectId: firebase_applet_config_default.projectId
        });
        return getAuth(adminApp);
      } catch (err) {
        console.warn("firebase-admin unavailable at runtime, using public cert verifier:", err);
        return null;
      }
    })();
  }
  return adminAuthPromise;
}
function parseCacheMaxAge(cacheControl) {
  if (!cacheControl) return 3600;
  const match = /max-age=(\d+)/i.exec(cacheControl);
  if (!match) return 3600;
  const parsed = Number.parseInt(match[1], 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 3600;
}
async function fetchGooglePublicCerts(forceRefresh = false) {
  if (!forceRefresh && cachedCerts && cachedCerts.expiresAt > Date.now()) {
    return cachedCerts.certs;
  }
  const resp = await fetch(GOOGLE_SECURETOKEN_CERTS_URL);
  if (!resp.ok) {
    throw new Error(`Failed to fetch Firebase public certificates (HTTP ${resp.status}).`);
  }
  const certs = await resp.json();
  const maxAgeSec = parseCacheMaxAge(resp.headers.get("cache-control"));
  cachedCerts = {
    certs,
    expiresAt: Date.now() + maxAgeSec * 1e3
  };
  return certs;
}
async function verifyFirebaseIdTokenWithPublicCerts(idToken) {
  const parts = idToken.split(".");
  if (parts.length !== 3) {
    throw new Error("Malformed Firebase ID token.");
  }
  const [headerB64, payloadB64, sigB64] = parts;
  const header = JSON.parse(Buffer.from(headerB64, "base64url").toString("utf8"));
  if (header.alg !== "RS256" || !header.kid) {
    throw new Error("Invalid Firebase ID token header.");
  }
  let certs = await fetchGooglePublicCerts(false);
  let pem = certs[header.kid];
  if (!pem) {
    certs = await fetchGooglePublicCerts(true);
    pem = certs[header.kid];
  }
  if (!pem) {
    throw new Error("Unknown Firebase signing key.");
  }
  const verifier = crypto3.createVerify("RSA-SHA256");
  verifier.update(`${headerB64}.${payloadB64}`);
  verifier.end();
  const validSig = verifier.verify(pem, Buffer.from(sigB64, "base64url"));
  if (!validSig) {
    throw new Error("Invalid Firebase ID token signature.");
  }
  const payload = JSON.parse(
    Buffer.from(payloadB64, "base64url").toString("utf8")
  );
  const projectId = firebase_applet_config_default.projectId;
  const nowSec = Math.floor(Date.now() / 1e3);
  if (payload.aud !== projectId) {
    throw new Error("Firebase ID token audience mismatch.");
  }
  if (payload.iss !== `https://securetoken.google.com/${projectId}`) {
    throw new Error("Firebase ID token issuer mismatch.");
  }
  if (typeof payload.exp !== "number" || payload.exp <= nowSec) {
    throw new Error("Firebase ID token has expired.");
  }
  if (typeof payload.iat !== "number" || payload.iat > nowSec + 300) {
    throw new Error("Firebase ID token issued-at timestamp is invalid.");
  }
  if (typeof payload.auth_time === "number" && payload.auth_time > nowSec + 300) {
    throw new Error("Firebase ID token auth_time is invalid.");
  }
  if (typeof payload.sub !== "string" || !payload.sub.trim() || payload.sub.length > 128) {
    throw new Error("Firebase ID token subject is invalid.");
  }
  return {
    ...payload,
    uid: payload.sub
  };
}
async function verifyFirebaseIdToken(idToken) {
  const adminAuth = await getLazyAdminAuth();
  if (adminAuth) {
    return adminAuth.verifyIdToken(idToken);
  }
  return verifyFirebaseIdTokenWithPublicCerts(idToken);
}
var GOOGLE_SECURETOKEN_CERTS_URL, adminAuthPromise, cachedCerts;
var init_firebase_admin = __esm({
  "src/lib/firebase-admin.ts"() {
    init_firebase_applet_config();
    GOOGLE_SECURETOKEN_CERTS_URL = "https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com";
    adminAuthPromise = null;
    cachedCerts = null;
  }
});

// src/middleware/auth.ts
async function verifyFirebaseBearerToken(token) {
  const trimmed = token.trim();
  if (!trimmed || trimmed.split(".").length !== 3) {
    return null;
  }
  try {
    return await verifyFirebaseIdToken(trimmed);
  } catch {
    return null;
  }
}
var init_auth = __esm({
  "src/middleware/auth.ts"() {
    init_firebase_admin();
  }
});

// src/db/schema.ts
var schema_exports = {};
__export(schema_exports, {
  conversations: () => conversations,
  conversationsRelations: () => conversationsRelations,
  messages: () => messages,
  messagesRelations: () => messagesRelations,
  projects: () => projects,
  projectsRelations: () => projectsRelations,
  savedItems: () => savedItems,
  savedItemsRelations: () => savedItemsRelations,
  users: () => users,
  usersRelations: () => usersRelations
});
import { relations } from "drizzle-orm";
import { integer, pgTable, serial, text, timestamp } from "drizzle-orm/pg-core";
var users, projects, conversations, messages, savedItems, usersRelations, projectsRelations, conversationsRelations, messagesRelations, savedItemsRelations;
var init_schema = __esm({
  "src/db/schema.ts"() {
    users = pgTable("users", {
      id: serial("id").primaryKey(),
      uid: text("uid").notNull().unique(),
      email: text("email").notNull(),
      name: text("name").notNull(),
      theme: text("theme").notNull().default("dark"),
      defaultProjectId: text("default_project_id"),
      createdAt: timestamp("created_at").defaultNow().notNull(),
      updatedAt: timestamp("updated_at").defaultNow().notNull()
    });
    projects = pgTable("projects", {
      id: text("id").primaryKey(),
      userId: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
      name: text("name").notNull(),
      description: text("description").notNull().default(""),
      notes: text("notes").notNull().default(""),
      createdAt: timestamp("created_at").defaultNow().notNull(),
      updatedAt: timestamp("updated_at").defaultNow().notNull()
    });
    conversations = pgTable("conversations", {
      id: text("id").primaryKey(),
      userId: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
      projectId: text("project_id").references(() => projects.id, { onDelete: "set null" }),
      title: text("title").notNull(),
      mode: text("mode").notNull().default("general"),
      createdAt: timestamp("created_at").defaultNow().notNull(),
      updatedAt: timestamp("updated_at").defaultNow().notNull()
    });
    messages = pgTable("messages", {
      id: text("id").primaryKey(),
      conversationId: text("conversation_id").notNull().references(() => conversations.id, { onDelete: "cascade" }),
      userId: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
      role: text("role").notNull(),
      content: text("content").notNull(),
      model: text("model"),
      thoughts: text("thoughts"),
      durationMs: integer("duration_ms"),
      attachmentNamesJson: text("attachment_names_json"),
      processStepsJson: text("process_steps_json"),
      createdAt: timestamp("created_at").defaultNow().notNull()
    });
    savedItems = pgTable("saved_items", {
      id: text("id").primaryKey(),
      userId: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
      conversationId: text("conversation_id").references(() => conversations.id, {
        onDelete: "set null"
      }),
      projectId: text("project_id").references(() => projects.id, { onDelete: "set null" }),
      title: text("title").notNull(),
      content: text("content").notNull(),
      createdAt: timestamp("created_at").defaultNow().notNull()
    });
    usersRelations = relations(users, ({ many }) => ({
      projects: many(projects),
      conversations: many(conversations),
      messages: many(messages),
      savedItems: many(savedItems)
    }));
    projectsRelations = relations(projects, ({ one, many }) => ({
      owner: one(users, {
        fields: [projects.userId],
        references: [users.id]
      }),
      conversations: many(conversations),
      savedItems: many(savedItems)
    }));
    conversationsRelations = relations(conversations, ({ one, many }) => ({
      owner: one(users, {
        fields: [conversations.userId],
        references: [users.id]
      }),
      project: one(projects, {
        fields: [conversations.projectId],
        references: [projects.id]
      }),
      messages: many(messages),
      savedItems: many(savedItems)
    }));
    messagesRelations = relations(messages, ({ one }) => ({
      conversation: one(conversations, {
        fields: [messages.conversationId],
        references: [conversations.id]
      }),
      owner: one(users, {
        fields: [messages.userId],
        references: [users.id]
      })
    }));
    savedItemsRelations = relations(savedItems, ({ one }) => ({
      owner: one(users, {
        fields: [savedItems.userId],
        references: [users.id]
      }),
      conversation: one(conversations, {
        fields: [savedItems.conversationId],
        references: [conversations.id]
      }),
      project: one(projects, {
        fields: [savedItems.projectId],
        references: [projects.id]
      })
    }));
  }
});

// src/db/index.ts
function isCloudSqlConfigured() {
  return Boolean(
    process.env["SQL_HOST"] && process.env["SQL_USER"] && process.env["SQL_PASSWORD"] && process.env["SQL_DB_NAME"]
  );
}
async function createPool() {
  if (!global._postgresPool) {
    const pgModule = await import("pg");
    const PoolCtor = pgModule.Pool ?? pgModule.default?.Pool;
    if (!PoolCtor) {
      throw new Error("PostgreSQL Pool constructor is unavailable.");
    }
    global._postgresPool = new PoolCtor({
      host: process.env["SQL_HOST"],
      user: process.env["SQL_USER"],
      password: process.env["SQL_PASSWORD"],
      database: process.env["SQL_DB_NAME"],
      max: 10,
      connectionTimeoutMillis: 15e3
    });
    global._postgresPool.on("error", (err) => {
      console.error("Unexpected error on idle SQL pool client:", err);
    });
  }
  return global._postgresPool;
}
async function getDb() {
  if (!global._postgresDb) {
    const [{ drizzle }, pool] = await Promise.all([
      import("drizzle-orm/node-postgres"),
      createPool()
    ]);
    global._postgresDb = drizzle(pool, { schema: schema_exports });
  }
  return global._postgresDb;
}
var init_db = __esm({
  "src/db/index.ts"() {
    init_schema();
  }
});

// src/db/workspaceRepository.ts
var workspaceRepository_exports = {};
__export(workspaceRepository_exports, {
  sqlAppendConversationExchange: () => sqlAppendConversationExchange,
  sqlClearUserConversations: () => sqlClearUserConversations,
  sqlCreateProject: () => sqlCreateProject,
  sqlCreateSavedItem: () => sqlCreateSavedItem,
  sqlDeleteConversation: () => sqlDeleteConversation,
  sqlDeleteProject: () => sqlDeleteProject,
  sqlDeleteSavedItem: () => sqlDeleteSavedItem,
  sqlGetConversation: () => sqlGetConversation,
  sqlGetDashboardSummary: () => sqlGetDashboardSummary,
  sqlGetProject: () => sqlGetProject,
  sqlGetUserPreferences: () => sqlGetUserPreferences,
  sqlListConversations: () => sqlListConversations,
  sqlListProjects: () => sqlListProjects,
  sqlListSavedItems: () => sqlListSavedItems,
  sqlUpdateProject: () => sqlUpdateProject,
  sqlUpdateUserPreferences: () => sqlUpdateUserPreferences,
  syncSqlUser: () => syncSqlUser
});
import crypto4 from "node:crypto";
import { and, asc, desc, eq, inArray } from "drizzle-orm";
function makeId(prefix) {
  return `${prefix}_${crypto4.randomBytes(8).toString("hex")}`;
}
function toIso(date) {
  if (date instanceof Date) return date.toISOString();
  if (typeof date === "string" && date.trim()) return date;
  return (/* @__PURE__ */ new Date()).toISOString();
}
function normalizeMode(raw) {
  return raw === "code" || raw === "writing" || raw === "analyze" ? raw : "general";
}
function deriveTitle(prompt) {
  const cleaned = prompt.replace(/\s+/g, " ").trim();
  if (!cleaned) return "New conversation";
  return cleaned.length > 64 ? `${cleaned.slice(0, 61)}...` : cleaned;
}
function parseJsonArray(raw) {
  if (!raw) return void 0;
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : void 0;
  } catch {
    return void 0;
  }
}
function mapMessageRow(row) {
  const attachmentNames = parseJsonArray(row.attachmentNamesJson);
  const processSteps = parseJsonArray(row.processStepsJson);
  return {
    id: row.id,
    role: row.role === "assistant" ? "assistant" : "user",
    content: row.content,
    createdAt: toIso(row.createdAt),
    ...row.model ? { model: row.model } : {},
    ...row.thoughts ? { thoughts: row.thoughts } : {},
    ...typeof row.durationMs === "number" ? { durationMs: row.durationMs } : {},
    ...attachmentNames && attachmentNames.length > 0 ? { attachmentNames } : {},
    ...processSteps && processSteps.length > 0 ? { processSteps } : {}
  };
}
async function syncSqlUser(input) {
  try {
    const safeName = (input.name || input.email.split("@")[0] || "Prism User").trim().slice(0, 80);
    const safeEmail = (input.email || `${input.uid}@local.invalid`).trim().slice(0, 254);
    const now = /* @__PURE__ */ new Date();
    const db = await getDb();
    const result = await db.insert(users).values({
      uid: input.uid,
      email: safeEmail,
      name: safeName,
      updatedAt: now
    }).onConflictDoUpdate({
      target: users.uid,
      set: {
        email: safeEmail,
        updatedAt: now
      }
    }).returning();
    return result[0];
  } catch (error) {
    console.error("Database user upsert failed:", error);
    throw new Error("Database query failed. Please try again later.", { cause: error });
  }
}
async function resolveSqlUser(uid) {
  try {
    const db = await getDb();
    const rows = await db.select().from(users).where(eq(users.uid, uid)).limit(1);
    return rows[0] ?? null;
  } catch (error) {
    console.error("Database user lookup failed:", error);
    throw new Error("Database query failed. Please try again later.", { cause: error });
  }
}
async function sqlListProjects(uid) {
  try {
    const db = await getDb();
    const rows = await db.select({
      id: projects.id,
      name: projects.name,
      description: projects.description,
      notes: projects.notes,
      createdAt: projects.createdAt,
      updatedAt: projects.updatedAt
    }).from(projects).innerJoin(users, eq(projects.userId, users.id)).where(eq(users.uid, uid)).orderBy(desc(projects.updatedAt));
    return rows.map((r) => ({
      id: r.id,
      userId: uid,
      name: r.name,
      description: r.description,
      notes: r.notes,
      createdAt: toIso(r.createdAt),
      updatedAt: toIso(r.updatedAt)
    }));
  } catch (error) {
    console.error("Database list projects failed:", error);
    throw new Error("Database query failed. Please try again later.", { cause: error });
  }
}
async function sqlGetProject(uid, projectId) {
  try {
    const db = await getDb();
    const rows = await db.select({
      id: projects.id,
      name: projects.name,
      description: projects.description,
      notes: projects.notes,
      createdAt: projects.createdAt,
      updatedAt: projects.updatedAt
    }).from(projects).innerJoin(users, eq(projects.userId, users.id)).where(and(eq(users.uid, uid), eq(projects.id, projectId))).limit(1);
    const row = rows[0];
    if (!row) return null;
    return {
      id: row.id,
      userId: uid,
      name: row.name,
      description: row.description,
      notes: row.notes,
      createdAt: toIso(row.createdAt),
      updatedAt: toIso(row.updatedAt)
    };
  } catch (error) {
    console.error("Database get project failed:", error);
    throw new Error("Database query failed. Please try again later.", { cause: error });
  }
}
async function sqlCreateProject(uid, input) {
  const userRow = await resolveSqlUser(uid);
  if (!userRow) {
    throw new Error("User record not initialized.");
  }
  const existing = await sqlListProjects(uid);
  if (existing.length >= MAX_PROJECTS_PER_USER2) {
    throw new Error("PROJECT_LIMIT_REACHED");
  }
  try {
    const id = makeId("prj");
    const now = /* @__PURE__ */ new Date();
    const db = await getDb();
    const [inserted] = await db.insert(projects).values({
      id,
      userId: userRow.id,
      name: input.name.trim().slice(0, 80),
      description: (input.description || "").trim().slice(0, 400),
      notes: (input.notes || "").trim().slice(0, 8e3),
      createdAt: now,
      updatedAt: now
    }).returning();
    return {
      id: inserted.id,
      userId: uid,
      name: inserted.name,
      description: inserted.description,
      notes: inserted.notes,
      createdAt: toIso(inserted.createdAt),
      updatedAt: toIso(inserted.updatedAt)
    };
  } catch (error) {
    console.error("Database create project failed:", error);
    throw new Error("Database query failed. Please try again later.", { cause: error });
  }
}
async function sqlUpdateProject(uid, projectId, patch) {
  const userRow = await resolveSqlUser(uid);
  if (!userRow) return null;
  try {
    const db = await getDb();
    const existing = await db.select().from(projects).where(and(eq(projects.id, projectId), eq(projects.userId, userRow.id))).limit(1);
    if (!existing[0]) return null;
    const [updated] = await db.update(projects).set({
      name: patch.name !== void 0 ? patch.name.trim().slice(0, 80) : existing[0].name,
      description: patch.description !== void 0 ? patch.description.trim().slice(0, 400) : existing[0].description,
      notes: patch.notes !== void 0 ? patch.notes.trim().slice(0, 8e3) : existing[0].notes,
      updatedAt: /* @__PURE__ */ new Date()
    }).where(and(eq(projects.id, projectId), eq(projects.userId, userRow.id))).returning();
    if (!updated) return null;
    return {
      id: updated.id,
      userId: uid,
      name: updated.name,
      description: updated.description,
      notes: updated.notes,
      createdAt: toIso(updated.createdAt),
      updatedAt: toIso(updated.updatedAt)
    };
  } catch (error) {
    console.error("Database update project failed:", error);
    throw new Error("Database query failed. Please try again later.", { cause: error });
  }
}
async function sqlDeleteProject(uid, projectId) {
  const userRow = await resolveSqlUser(uid);
  if (!userRow) return false;
  try {
    const db = await getDb();
    const deleted = await db.delete(projects).where(and(eq(projects.id, projectId), eq(projects.userId, userRow.id))).returning({ id: projects.id });
    if (deleted.length === 0) return false;
    if (userRow.defaultProjectId === projectId) {
      await db.update(users).set({ defaultProjectId: null, updatedAt: /* @__PURE__ */ new Date() }).where(eq(users.id, userRow.id));
    }
    return true;
  } catch (error) {
    console.error("Database delete project failed:", error);
    throw new Error("Database query failed. Please try again later.", { cause: error });
  }
}
async function sqlListConversations(uid, searchQuery) {
  try {
    const db = await getDb();
    const convRows = await db.select({
      id: conversations.id,
      title: conversations.title,
      projectId: conversations.projectId,
      mode: conversations.mode,
      createdAt: conversations.createdAt,
      updatedAt: conversations.updatedAt
    }).from(conversations).innerJoin(users, eq(conversations.userId, users.id)).where(eq(users.uid, uid)).orderBy(desc(conversations.updatedAt));
    if (convRows.length === 0) return [];
    const convIds = convRows.map((c) => c.id);
    const msgRows = await db.select().from(messages).where(inArray(messages.conversationId, convIds)).orderBy(asc(messages.createdAt), asc(messages.id));
    const msgsByConv = /* @__PURE__ */ new Map();
    for (const m of msgRows) {
      const list2 = msgsByConv.get(m.conversationId) || [];
      list2.push(mapMessageRow(m));
      msgsByConv.set(m.conversationId, list2);
    }
    let list = convRows.map((c) => ({
      id: c.id,
      userId: uid,
      title: c.title,
      projectId: c.projectId,
      mode: normalizeMode(c.mode),
      messages: msgsByConv.get(c.id) || [],
      createdAt: toIso(c.createdAt),
      updatedAt: toIso(c.updatedAt)
    }));
    const needle = (searchQuery || "").trim().toLowerCase();
    if (needle) {
      list = list.filter(
        (c) => c.title.toLowerCase().includes(needle) || c.messages.some((m) => m.content.toLowerCase().includes(needle))
      );
    }
    return list;
  } catch (error) {
    console.error("Database list conversations failed:", error);
    throw new Error("Database query failed. Please try again later.", { cause: error });
  }
}
async function sqlGetConversation(uid, conversationId) {
  try {
    const db = await getDb();
    const rows = await db.select({
      id: conversations.id,
      title: conversations.title,
      projectId: conversations.projectId,
      mode: conversations.mode,
      createdAt: conversations.createdAt,
      updatedAt: conversations.updatedAt
    }).from(conversations).innerJoin(users, eq(conversations.userId, users.id)).where(and(eq(users.uid, uid), eq(conversations.id, conversationId))).limit(1);
    const conv = rows[0];
    if (!conv) return null;
    const msgRows = await db.select().from(messages).where(eq(messages.conversationId, conv.id)).orderBy(asc(messages.createdAt), asc(messages.id));
    return {
      id: conv.id,
      userId: uid,
      title: conv.title,
      projectId: conv.projectId,
      mode: normalizeMode(conv.mode),
      messages: msgRows.map(mapMessageRow),
      createdAt: toIso(conv.createdAt),
      updatedAt: toIso(conv.updatedAt)
    };
  } catch (error) {
    console.error("Database get conversation failed:", error);
    throw new Error("Database query failed. Please try again later.", { cause: error });
  }
}
async function sqlAppendConversationExchange(input) {
  const userRow = await resolveSqlUser(input.uid);
  if (!userRow) {
    throw new Error("User record not initialized.");
  }
  try {
    const db = await getDb();
    const now = /* @__PURE__ */ new Date();
    const replyTime = new Date(now.getTime() + 1);
    let convId = input.conversationId || "";
    let existingConv = null;
    if (convId) {
      const found = await db.select().from(conversations).where(and(eq(conversations.id, convId), eq(conversations.userId, userRow.id))).limit(1);
      existingConv = found[0] ?? null;
    }
    if (existingConv) {
      convId = existingConv.id;
      await db.update(conversations).set({
        projectId: input.projectId ?? existingConv.projectId,
        mode: input.mode,
        updatedAt: replyTime
      }).where(eq(conversations.id, convId));
    } else {
      convId = makeId("cnv");
      await db.insert(conversations).values({
        id: convId,
        userId: userRow.id,
        projectId: input.projectId ?? null,
        title: deriveTitle(input.userPrompt),
        mode: input.mode,
        createdAt: now,
        updatedAt: replyTime
      });
    }
    const tsPrefix = Date.now().toString(36);
    const userMsgId = `msg_${tsPrefix}_1_${crypto4.randomBytes(4).toString("hex")}`;
    const assistantMsgId = `msg_${tsPrefix}_2_${crypto4.randomBytes(4).toString("hex")}`;
    const [insertedUser, insertedAssistant] = await db.insert(messages).values([
      {
        id: userMsgId,
        conversationId: convId,
        userId: userRow.id,
        role: "user",
        content: input.userPrompt,
        attachmentNamesJson: input.attachmentNames && input.attachmentNames.length > 0 ? JSON.stringify(input.attachmentNames) : null,
        createdAt: now
      },
      {
        id: assistantMsgId,
        conversationId: convId,
        userId: userRow.id,
        role: "assistant",
        content: input.assistantReply,
        model: input.model,
        thoughts: input.thoughts || null,
        durationMs: typeof input.durationMs === "number" && Number.isFinite(input.durationMs) ? Math.max(0, Math.round(input.durationMs)) : null,
        processStepsJson: input.processSteps && input.processSteps.length > 0 ? JSON.stringify(input.processSteps) : null,
        createdAt: replyTime
      }
    ]).returning();
    const fullConversation = await sqlGetConversation(input.uid, convId);
    if (!fullConversation) {
      throw new Error("Failed to load saved conversation.");
    }
    return {
      conversation: fullConversation,
      userMessage: mapMessageRow(insertedUser),
      assistantMessage: mapMessageRow(insertedAssistant)
    };
  } catch (error) {
    console.error("Database append conversation exchange failed:", error);
    throw new Error("Database query failed. Please try again later.", { cause: error });
  }
}
async function sqlDeleteConversation(uid, conversationId) {
  const userRow = await resolveSqlUser(uid);
  if (!userRow) return false;
  try {
    const db = await getDb();
    const deleted = await db.delete(conversations).where(and(eq(conversations.id, conversationId), eq(conversations.userId, userRow.id))).returning({ id: conversations.id });
    return deleted.length > 0;
  } catch (error) {
    console.error("Database delete conversation failed:", error);
    throw new Error("Database query failed. Please try again later.", { cause: error });
  }
}
async function sqlClearUserConversations(uid) {
  const userRow = await resolveSqlUser(uid);
  if (!userRow) return 0;
  try {
    const db = await getDb();
    const deleted = await db.delete(conversations).where(eq(conversations.userId, userRow.id)).returning({ id: conversations.id });
    return deleted.length;
  } catch (error) {
    console.error("Database clear conversations failed:", error);
    throw new Error("Database query failed. Please try again later.", { cause: error });
  }
}
async function sqlListSavedItems(uid) {
  try {
    const db = await getDb();
    const rows = await db.select({
      id: savedItems.id,
      title: savedItems.title,
      content: savedItems.content,
      conversationId: savedItems.conversationId,
      projectId: savedItems.projectId,
      createdAt: savedItems.createdAt
    }).from(savedItems).innerJoin(users, eq(savedItems.userId, users.id)).where(eq(users.uid, uid)).orderBy(desc(savedItems.createdAt));
    return rows.map((r) => ({
      id: r.id,
      userId: uid,
      title: r.title,
      content: r.content,
      conversationId: r.conversationId,
      projectId: r.projectId,
      createdAt: toIso(r.createdAt)
    }));
  } catch (error) {
    console.error("Database list saved items failed:", error);
    throw new Error("Database query failed. Please try again later.", { cause: error });
  }
}
async function sqlCreateSavedItem(uid, input) {
  const userRow = await resolveSqlUser(uid);
  if (!userRow) {
    throw new Error("User record not initialized.");
  }
  try {
    const id = makeId("sav");
    const db = await getDb();
    const [inserted] = await db.insert(savedItems).values({
      id,
      userId: userRow.id,
      title: input.title.trim().slice(0, 120) || "Saved response",
      content: input.content.trim().slice(0, 32e3),
      conversationId: input.conversationId ?? null,
      projectId: input.projectId ?? null,
      createdAt: /* @__PURE__ */ new Date()
    }).returning();
    return {
      id: inserted.id,
      userId: uid,
      title: inserted.title,
      content: inserted.content,
      conversationId: inserted.conversationId,
      projectId: inserted.projectId,
      createdAt: toIso(inserted.createdAt)
    };
  } catch (error) {
    console.error("Database create saved item failed:", error);
    throw new Error("Database query failed. Please try again later.", { cause: error });
  }
}
async function sqlDeleteSavedItem(uid, itemId) {
  const userRow = await resolveSqlUser(uid);
  if (!userRow) return false;
  try {
    const db = await getDb();
    const deleted = await db.delete(savedItems).where(and(eq(savedItems.id, itemId), eq(savedItems.userId, userRow.id))).returning({ id: savedItems.id });
    return deleted.length > 0;
  } catch (error) {
    console.error("Database delete saved item failed:", error);
    throw new Error("Database query failed. Please try again later.", { cause: error });
  }
}
async function sqlGetUserPreferences(uid) {
  const userRow = await resolveSqlUser(uid);
  if (!userRow) {
    return { theme: "dark", defaultProjectId: null };
  }
  const theme = userRow.theme === "light" ? "light" : "dark";
  return {
    theme,
    defaultProjectId: userRow.defaultProjectId ?? null
  };
}
async function sqlUpdateUserPreferences(uid, patch) {
  const userRow = await resolveSqlUser(uid);
  if (!userRow) {
    return {
      theme: patch.theme === "light" ? "light" : "dark",
      defaultProjectId: patch.defaultProjectId ?? null
    };
  }
  try {
    const nextTheme = patch.theme === "light" || patch.theme === "dark" ? patch.theme : userRow.theme === "light" ? "light" : "dark";
    const nextDefaultProjectId = patch.defaultProjectId !== void 0 ? patch.defaultProjectId : userRow.defaultProjectId;
    const nextName = typeof patch.name === "string" && patch.name.trim().length >= 2 ? patch.name.trim().slice(0, 80) : userRow.name;
    const db = await getDb();
    await db.update(users).set({
      theme: nextTheme,
      defaultProjectId: nextDefaultProjectId,
      name: nextName,
      updatedAt: /* @__PURE__ */ new Date()
    }).where(eq(users.id, userRow.id));
    return {
      theme: nextTheme,
      defaultProjectId: nextDefaultProjectId ?? null
    };
  } catch (error) {
    console.error("Database update preferences failed:", error);
    throw new Error("Database query failed. Please try again later.", { cause: error });
  }
}
async function sqlGetDashboardSummary(uid, aiStatus) {
  const [userProjects, userConversations, userSaved] = await Promise.all([
    sqlListProjects(uid),
    sqlListConversations(uid),
    sqlListSavedItems(uid)
  ]);
  const totalMessages = userConversations.reduce((acc, conv) => acc + conv.messages.length, 0);
  const recentActivity = [
    ...userConversations.slice(0, 6).map((c) => ({
      id: `act_conv_${c.id}`,
      type: "prompt",
      label: c.title,
      targetId: c.id,
      timestamp: c.updatedAt
    })),
    ...userProjects.slice(0, 4).map((p) => ({
      id: `act_proj_${p.id}`,
      type: "project_created",
      label: p.name,
      targetId: p.id,
      timestamp: p.updatedAt
    })),
    ...userSaved.slice(0, 4).map((s) => ({
      id: `act_save_${s.id}`,
      type: "saved_item",
      label: s.title,
      targetId: s.id,
      timestamp: s.createdAt
    }))
  ].sort((a, b) => b.timestamp.localeCompare(a.timestamp)).slice(0, 8);
  return {
    counts: {
      projects: userProjects.length,
      conversations: userConversations.length,
      messages: totalMessages,
      savedItems: userSaved.length
    },
    recentProjects: userProjects.slice(0, 4),
    recentConversations: userConversations.slice(0, 5),
    recentSaved: userSaved.slice(0, 4),
    recentActivity,
    aiStatus
  };
}
var MAX_PROJECTS_PER_USER2;
var init_workspaceRepository = __esm({
  "src/db/workspaceRepository.ts"() {
    init_db();
    init_schema();
    MAX_PROJECTS_PER_USER2 = 60;
  }
});

// server/createAuthApp.ts
var createAuthApp_exports = {};
__export(createAuthApp_exports, {
  createAuthApp: () => createAuthApp
});
import express from "express";
import cookieParser from "cookie-parser";
function getSqlRepo() {
  if (!sqlRepoPromise) {
    sqlRepoPromise = Promise.resolve().then(() => (init_workspaceRepository(), workspaceRepository_exports));
  }
  return sqlRepoPromise;
}
function isHttpsRequest(req) {
  const protoHeader = req.headers["x-forwarded-proto"];
  const proto = Array.isArray(protoHeader) ? protoHeader[0] : protoHeader;
  if (req.secure || proto === "https") return true;
  if (process.env["VERCEL"] === "1" || Boolean(process.env["VERCEL_ENV"])) return true;
  if ((process.env["APP_URL"] || "").startsWith("https://")) return true;
  return false;
}
function getCookieOptions(req, cookiePath) {
  const https = isHttpsRequest(req);
  return {
    httpOnly: true,
    secure: https,
    // SameSite=None + Secure is required inside cross-origin HTTPS iframes (AI Studio preview)
    // and works cleanly on HTTPS production domains (e.g. https://prismai001.vercel.app).
    sameSite: https ? "none" : "lax",
    path: cookiePath
  };
}
function getClientIp(req) {
  return (req.ip || req.socket?.remoteAddress || "unknown").slice(0, 64);
}
function extractSessionToken(req) {
  const cookieToken = req.cookies?.[SESSION_COOKIE_NAME];
  if (cookieToken && cookieToken.trim()) return cookieToken.trim();
  const authHeader = req.headers.authorization;
  if (typeof authHeader === "string" && authHeader.startsWith("Bearer ")) {
    const bearer = authHeader.slice(7).trim();
    if (bearer) return bearer;
  }
  return void 0;
}
function createAuthApp() {
  const app = express();
  app.set("trust proxy", 1);
  app.disable("x-powered-by");
  const smallJsonParser = express.json({ limit: "16kb" });
  const workspaceJsonParser = express.json({ limit: "512kb" });
  app.use((req, res, next) => {
    if (req.path === "/api/ai/chat" || req.path === "/api/ai/chat/stream" || req.path === "/api/saved" || req.path.startsWith("/api/projects")) {
      workspaceJsonParser(req, res, next);
    } else {
      smallJsonParser(req, res, next);
    }
  });
  app.use(express.urlencoded({ extended: false, limit: "16kb" }));
  app.use(cookieParser());
  app.use(["/api", "/auth/callback"], (req, res, next) => {
    const requestOrigin = req.headers.origin;
    if (requestOrigin && isAllowedRequestOrigin(requestOrigin, req)) {
      res.setHeader("Access-Control-Allow-Origin", requestOrigin);
      res.setHeader("Access-Control-Allow-Credentials", "true");
      res.setHeader("Access-Control-Allow-Methods", "GET,POST,PATCH,DELETE,OPTIONS");
      res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, Accept");
      res.setHeader("Vary", "Origin");
    }
    if (req.method === "OPTIONS") {
      res.status(204).end();
      return;
    }
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, private");
    next();
  });
  const isProduction = process.env["NODE_ENV"] === "production" || process.env["VERCEL_ENV"] === "production";
  function requireSameOrigin(req, res, next) {
    if (!isAllowedRequestOrigin(req.headers.origin, req)) {
      res.status(403).json({
        error: "Request origin is not permitted by server security policy."
      });
      return;
    }
    next();
  }
  async function requireAuth(req, res, next) {
    await syncStoreFromRemote();
    const sid = extractSessionToken(req);
    let user = getSessionPublicUser(sid);
    if (!user) {
      const authHeader = req.headers.authorization;
      if (typeof authHeader === "string" && authHeader.startsWith("Bearer ")) {
        const bearerToken = authHeader.slice(7).trim();
        const decoded = await verifyFirebaseBearerToken(bearerToken);
        if (decoded && decoded.uid && decoded.email && decoded.email_verified) {
          const synced = await upsertOAuthUser({
            provider: "google",
            providerUserId: decoded.uid,
            preferredId: decoded.uid,
            email: decoded.email,
            emailVerified: true,
            name: typeof decoded.name === "string" && decoded.name.trim() || decoded.email.split("@")[0] || "Prism User",
            avatarUrl: typeof decoded.picture === "string" && decoded.picture.startsWith("https://") ? decoded.picture : null
          });
          user = toPublicUser(synced);
        }
      }
    }
    if (!user) {
      res.status(401).json({ error: "Authentication required." });
      return;
    }
    if (isCloudSqlConfigured()) {
      try {
        const sqlRepo = await getSqlRepo();
        await sqlRepo.syncSqlUser({
          uid: user.id,
          email: user.email,
          name: user.name
        });
      } catch (err) {
        console.error("Failed to sync authenticated user to Cloud SQL:", err);
        res.status(500).json({ error: "Unable to initialize user account storage." });
        return;
      }
    }
    res.locals["user"] = user;
    next();
  }
  app.get(["/api", "/api/health"], (req, res) => {
    const storage = getStorageStatus();
    res.json({
      ok: true,
      service: "prism-ai-auth",
      runtime: process.env["VERCEL"] === "1" ? "vercel-serverless" : "node-express",
      origin: getAppUrl(req),
      storage,
      authSecretConfigured: isAuthSecretConfigured(),
      emailDeliveryConfigured: isEmailDeliveryConfigured()
    });
  });
  app.get("/api/auth/providers", (req, res) => {
    const providers = getAllProviderStatuses(req);
    if (isFirebaseAdminConfigured() && providers.google) {
      providers.google = { ...providers.google, configured: true };
    }
    res.json({
      providers,
      emailDeliveryConfigured: isEmailDeliveryConfigured(),
      storage: getStorageStatus()
    });
  });
  app.get("/api/auth/me", async (req, res) => {
    await syncStoreFromRemote();
    const sid = extractSessionToken(req);
    const user = getSessionPublicUser(sid);
    if (!user) {
      res.json({ authenticated: false, user: null });
      return;
    }
    res.json({ authenticated: true, user });
  });
  app.get("/api/app/session", requireAuth, (_req, res) => {
    const user = res.locals["user"];
    res.json({
      authenticated: true,
      user
    });
  });
  app.get("/api/auth/oauth/:provider/url", (req, res) => {
    const rawProvider = String(req.params["provider"] || "").toLowerCase();
    if (!isOAuthProviderId(rawProvider)) {
      res.status(400).json({ error: "Unsupported authentication provider." });
      return;
    }
    const statuses = getAllProviderStatuses(req);
    const status = statuses[rawProvider];
    if (!isProviderConfigured(rawProvider)) {
      res.status(422).json({
        code: "PROVIDER_NOT_CONFIGURED",
        provider: rawProvider,
        error: `${status.label} OAuth is not configured yet. Add ${status.requiredEnvVars.join(" and ")} to your server environment variables and register the callback URL below.`,
        requiredEnvVars: status.requiredEnvVars,
        callbackUrl: status.callbackUrl,
        docsUrl: status.docsUrl
      });
      return;
    }
    const meta = getProviderMeta(rawProvider);
    const redirectUri = getRedirectUri(rawProvider, req);
    const { state, nonce, codeChallenge } = createOAuthState(
      rawProvider,
      meta.usePkce,
      redirectUri
    );
    res.cookie(STATE_COOKIE_NAME, nonce, {
      ...getCookieOptions(req, "/auth/callback"),
      maxAge: 10 * 60 * 1e3
    });
    const url = buildProviderAuthorizeUrl({
      provider: rawProvider,
      state,
      codeChallenge,
      req
    });
    res.json({ url });
  });
  async function handleOAuthCallback(req, res) {
    await syncStoreFromRemote();
    const rawProvider = String(req.params["provider"] || "").toLowerCase();
    if (!isOAuthProviderId(rawProvider)) {
      res.status(400).type("html").send("Invalid OAuth provider.");
      return;
    }
    const source = req.method === "POST" ? req.body : req.query;
    const error = typeof source["error"] === "string" ? source["error"] : void 0;
    const errorDesc = typeof source["error_description"] === "string" ? source["error_description"] : void 0;
    const code = typeof source["code"] === "string" ? source["code"] : void 0;
    const state = typeof source["state"] === "string" ? source["state"] : void 0;
    const appleUserJson = typeof source["user"] === "string" ? source["user"] : void 0;
    const stateNonce = req.cookies?.[STATE_COOKIE_NAME];
    res.clearCookie(STATE_COOKIE_NAME, getCookieOptions(req, "/auth/callback"));
    if (error) {
      const friendly = error === "access_denied" || error === "user_cancelled_authorize" ? "Sign-in was cancelled." : errorDesc || `Provider returned error: ${error}`;
      res.status(400).type("html").send(renderOAuthCallbackHtml(false, rawProvider, friendly));
      return;
    }
    const stateCheck = await consumeOAuthState(rawProvider, state, stateNonce);
    if (!code || !stateCheck.valid) {
      res.status(400).type("html").send(
        renderOAuthCallbackHtml(
          false,
          rawProvider,
          "Security verification failed (invalid or expired OAuth state). Please try again."
        )
      );
      return;
    }
    try {
      const profile = await exchangeCodeForProfile({
        provider: rawProvider,
        code,
        codeVerifier: stateCheck.codeVerifier,
        redirectUriOverride: stateCheck.redirectUri,
        appleUserJson,
        req
      });
      const user = await upsertOAuthUser(profile);
      const sessionToken = await createSession(user.id);
      res.cookie(SESSION_COOKIE_NAME, sessionToken, {
        ...getCookieOptions(req, "/"),
        maxAge: 7 * 24 * 60 * 60 * 1e3
      });
      res.status(200).type("html").send(renderOAuthCallbackHtml(true, rawProvider));
    } catch (err) {
      const safeErrMsg = err instanceof Error ? err.message : "Unable to complete authentication with provider.";
      console.error(`OAuth callback error (${rawProvider}):`, safeErrMsg);
      res.status(500).type("html").send(renderOAuthCallbackHtml(false, rawProvider, safeErrMsg));
    }
  }
  app.get(["/auth/callback/:provider", "/auth/callback/:provider/"], handleOAuthCallback);
  app.post(["/auth/callback/:provider", "/auth/callback/:provider/"], handleOAuthCallback);
  app.post("/api/auth/signup", requireSameOrigin, async (req, res) => {
    await syncStoreFromRemote(true);
    const ip = getClientIp(req);
    if (!checkRateLimit(`signup:${ip}`, 15, 15 * 60 * 1e3)) {
      res.status(429).json({ error: "Too many sign-up attempts. Please wait a few minutes." });
      return;
    }
    const name = typeof req.body?.name === "string" ? req.body.name.trim() : "";
    const email = typeof req.body?.email === "string" ? normalizeEmail(req.body.email) : "";
    const password = typeof req.body?.password === "string" ? req.body.password : "";
    const confirmPassword = typeof req.body?.confirmPassword === "string" ? req.body.confirmPassword : "";
    if (name.length < 2 || name.length > 80) {
      res.status(400).json({ error: "Please enter your full name (2 to 80 characters)." });
      return;
    }
    if (!isValidEmail(email)) {
      res.status(400).json({ error: "Please enter a valid email address." });
      return;
    }
    const strength = validatePasswordStrength(password);
    if (!strength.valid) {
      res.status(400).json({ error: strength.reason });
      return;
    }
    if (password !== confirmPassword) {
      res.status(400).json({ error: "Passwords do not match." });
      return;
    }
    const existing = findUserByEmail(email);
    if (existing) {
      res.status(409).json({
        code: "ACCOUNT_EXISTS",
        error: "An account with this email already exists. Please sign in instead."
      });
      return;
    }
    try {
      const user = await createEmailUser({ name, email, password });
      const emailConfigured = isEmailDeliveryConfigured();
      if (isProduction && !emailConfigured) {
        const sessionToken = await createSession(user.id);
        res.cookie(SESSION_COOKIE_NAME, sessionToken, {
          ...getCookieOptions(req, "/"),
          maxAge: 7 * 24 * 60 * 60 * 1e3
        });
        res.status(201).json({
          ok: true,
          requiresVerification: false,
          user: toPublicUser(user),
          sessionToken,
          email: user.email,
          emailDelivered: false,
          emailProviderConfigured: false
        });
        return;
      }
      const verifyToken = await createActionToken(user, "verify-email");
      const verifyUrl = `${getAppUrl(req)}/?verify=${encodeURIComponent(verifyToken)}#/auth`;
      const mailResult = await sendAuthEmail({
        to: user.email,
        subject: "Verify your Prism AI account",
        text: `Welcome to Prism AI, ${user.name}.

Verify your email address by visiting:
${verifyUrl}

This link expires in 1 hour.`,
        html: `<div style="font-family:sans-serif;max-width:520px;margin:0 auto;padding:24px;background:#0e1013;color:#f8fafc;border-radius:12px;">
          <h2 style="margin:0 0 12px;">Welcome to Prism AI</h2>
          <p style="color:#cbd5e1;line-height:1.6;">Hi ${escapeHtml(user.name)}, confirm your email address to activate your Prism AI account.</p>
          <p style="margin:24px 0;"><a href="${escapeHtml(verifyUrl)}" style="display:inline-block;padding:12px 24px;border-radius:999px;background:#18181b;border:1px solid #52525b;color:#ffffff;text-decoration:none;font-weight:600;">Verify Email Address</a></p>
          <p style="color:#94a3b8;font-size:12px;">This verification link expires in 1 hour.</p>
        </div>`
      });
      res.status(201).json({
        ok: true,
        requiresVerification: true,
        email: user.email,
        emailDelivered: mailResult.delivered,
        emailProviderConfigured: mailResult.providerConfigured,
        ...!isProduction && !mailResult.providerConfigured ? { previewVerifyUrl: verifyUrl } : {}
      });
    } catch (err) {
      if (err instanceof Error && err.message === "ACCOUNT_EXISTS") {
        res.status(409).json({
          code: "ACCOUNT_EXISTS",
          error: "An account with this email already exists. Please sign in instead."
        });
        return;
      }
      console.error("Signup error:", err);
      res.status(500).json({ error: "Unable to create account right now. Please try again." });
    }
  });
  app.post("/api/auth/verify-email", requireSameOrigin, async (req, res) => {
    await syncStoreFromRemote(true);
    const token = typeof req.body?.token === "string" ? req.body.token.trim() : "";
    if (!token) {
      res.status(400).json({ error: "Verification token is required." });
      return;
    }
    const record = await consumeActionToken(token, "verify-email");
    if (!record) {
      res.status(400).json({ error: "This verification link is invalid or has expired." });
      return;
    }
    const user = await markUserEmailVerified(record.userId);
    if (!user) {
      res.status(404).json({ error: "Account not found." });
      return;
    }
    const sessionToken = await createSession(user.id);
    res.cookie(SESSION_COOKIE_NAME, sessionToken, {
      ...getCookieOptions(req, "/"),
      maxAge: 7 * 24 * 60 * 60 * 1e3
    });
    res.json({ ok: true, user: toPublicUser(user), sessionToken });
  });
  app.post("/api/auth/resend-verification", requireSameOrigin, async (req, res) => {
    await syncStoreFromRemote(true);
    const ip = getClientIp(req);
    if (!checkRateLimit(`resend:${ip}`, 6, 15 * 60 * 1e3)) {
      res.status(429).json({ error: "Too many verification requests. Please wait a few minutes." });
      return;
    }
    const email = typeof req.body?.email === "string" ? normalizeEmail(req.body.email) : "";
    if (!isValidEmail(email)) {
      res.status(400).json({ error: "Please provide a valid email address." });
      return;
    }
    const emailConfigured = isEmailDeliveryConfigured();
    if (isProduction && !emailConfigured) {
      res.status(422).json({
        code: "EMAIL_SERVICE_NOT_CONFIGURED",
        error: "Email delivery is not configured yet. Add RESEND_API_KEY and EMAIL_FROM in your deployment environment variables."
      });
      return;
    }
    const user = findUserByEmail(email);
    if (!user || user.emailVerified) {
      res.json({
        ok: true,
        emailDelivered: emailConfigured,
        emailProviderConfigured: emailConfigured,
        message: "If an unverified account exists for that email, a fresh verification link has been sent."
      });
      return;
    }
    const verifyToken = await createActionToken(user, "verify-email");
    const verifyUrl = `${getAppUrl(req)}/?verify=${encodeURIComponent(verifyToken)}#/auth`;
    const mailResult = await sendAuthEmail({
      to: user.email,
      subject: "Verify your Prism AI account",
      text: `Verify your Prism AI email address:
${verifyUrl}

This link expires in 1 hour.`,
      html: `<div style="font-family:sans-serif;max-width:520px;margin:0 auto;padding:24px;background:#0e1013;color:#f8fafc;border-radius:12px;">
        <h2 style="margin:0 0 12px;">Verify your email</h2>
        <p style="color:#cbd5e1;line-height:1.6;">Click below to verify your Prism AI account.</p>
        <p style="margin:24px 0;"><a href="${escapeHtml(verifyUrl)}" style="display:inline-block;padding:12px 24px;border-radius:999px;background:#18181b;border:1px solid #52525b;color:#ffffff;text-decoration:none;font-weight:600;">Verify Email Address</a></p>
      </div>`
    });
    res.json({
      ok: true,
      emailDelivered: mailResult.delivered,
      emailProviderConfigured: mailResult.providerConfigured,
      message: "A new verification link has been generated.",
      ...!isProduction && !mailResult.providerConfigured ? { previewVerifyUrl: verifyUrl } : {}
    });
  });
  app.post("/api/auth/login", requireSameOrigin, async (req, res) => {
    await syncStoreFromRemote(true);
    const ip = getClientIp(req);
    const email = typeof req.body?.email === "string" ? normalizeEmail(req.body.email) : "";
    const password = typeof req.body?.password === "string" ? req.body.password : "";
    if (!checkRateLimit(`login:${ip}:${email}`, 12, 15 * 60 * 1e3)) {
      res.status(429).json({ error: "Too many sign-in attempts. Please wait a few minutes." });
      return;
    }
    if (!isValidEmail(email) || !password) {
      res.status(400).json({ error: "Please enter a valid email address and password." });
      return;
    }
    const user = findUserByEmail(email);
    if (!user) {
      res.status(401).json({ error: "Invalid email address or password." });
      return;
    }
    if (!user.passwordHash) {
      const providerLabels = user.providers.map((p) => getProviderMeta(p.provider).label).join(" or ");
      res.status(400).json({
        error: providerLabels ? `This account uses ${providerLabels} sign-in. Please continue with ${providerLabels}, or use Forgot password to set an email password.` : "Please sign in using your connected provider."
      });
      return;
    }
    const valid = await verifyPassword(password, user.passwordHash);
    if (!valid) {
      res.status(401).json({ error: "Invalid email address or password." });
      return;
    }
    const requireVerificationOnLogin = isEmailDeliveryConfigured() || !isProduction;
    if (requireVerificationOnLogin && !user.emailVerified) {
      res.status(403).json({
        code: "EMAIL_NOT_VERIFIED",
        email: user.email,
        error: "Please verify your email address before signing in."
      });
      return;
    }
    const sessionToken = await createSession(user.id);
    res.cookie(SESSION_COOKIE_NAME, sessionToken, {
      ...getCookieOptions(req, "/"),
      maxAge: 7 * 24 * 60 * 60 * 1e3
    });
    res.json({ ok: true, user: toPublicUser(user), sessionToken });
  });
  app.post("/api/auth/forgot-password", requireSameOrigin, async (req, res) => {
    await syncStoreFromRemote(true);
    const ip = getClientIp(req);
    if (!checkRateLimit(`forgot:${ip}`, 8, 15 * 60 * 1e3)) {
      res.status(429).json({ error: "Too many password recovery requests. Please wait a few minutes." });
      return;
    }
    const email = typeof req.body?.email === "string" ? normalizeEmail(req.body.email) : "";
    if (!isValidEmail(email)) {
      res.status(400).json({ error: "Please enter a valid email address." });
      return;
    }
    const emailProviderConfigured = isEmailDeliveryConfigured();
    if (isProduction && !emailProviderConfigured) {
      res.status(422).json({
        code: "EMAIL_SERVICE_NOT_CONFIGURED",
        error: "Password recovery email delivery is not configured yet. Add RESEND_API_KEY and EMAIL_FROM in your deployment environment variables."
      });
      return;
    }
    const user = findUserByEmail(email);
    let emailDelivered = false;
    let previewResetUrl;
    if (user) {
      const resetToken = await createActionToken(user, "reset-password");
      const resetUrl = `${getAppUrl(req)}/?reset=${encodeURIComponent(resetToken)}#/auth`;
      const mailResult = await sendAuthEmail({
        to: user.email,
        subject: "Reset your Prism AI password",
        text: `You requested a password reset for your Prism AI account.

Reset your password here:
${resetUrl}

This link expires in 30 minutes.`,
        html: `<div style="font-family:sans-serif;max-width:520px;margin:0 auto;padding:24px;background:#0e1013;color:#f8fafc;border-radius:12px;">
          <h2 style="margin:0 0 12px;">Reset your Prism AI password</h2>
          <p style="color:#cbd5e1;line-height:1.6;">Click the button below to choose a new password. This link expires in 30 minutes.</p>
          <p style="margin:24px 0;"><a href="${escapeHtml(resetUrl)}" style="display:inline-block;padding:12px 24px;border-radius:999px;background:#18181b;border:1px solid #52525b;color:#ffffff;text-decoration:none;font-weight:600;">Reset Password</a></p>
          <p style="color:#94a3b8;font-size:12px;">If you did not request this, you can safely ignore this message.</p>
        </div>`
      });
      emailDelivered = mailResult.delivered;
      if (!isProduction && !emailProviderConfigured) {
        previewResetUrl = resetUrl;
      }
    }
    res.json({
      ok: true,
      emailDelivered,
      emailProviderConfigured,
      message: "If an account exists for that email address, we have sent a password recovery link.",
      ...previewResetUrl ? { previewResetUrl } : {}
    });
  });
  app.post("/api/auth/reset-password", requireSameOrigin, async (req, res) => {
    await syncStoreFromRemote(true);
    const token = typeof req.body?.token === "string" ? req.body.token.trim() : "";
    const password = typeof req.body?.password === "string" ? req.body.password : "";
    const confirmPassword = typeof req.body?.confirmPassword === "string" ? req.body.confirmPassword : "";
    if (!token) {
      res.status(400).json({ error: "Password reset token is required." });
      return;
    }
    const strength = validatePasswordStrength(password);
    if (!strength.valid) {
      res.status(400).json({ error: strength.reason });
      return;
    }
    if (password !== confirmPassword) {
      res.status(400).json({ error: "Passwords do not match." });
      return;
    }
    const record = await consumeActionToken(token, "reset-password");
    if (!record) {
      res.status(400).json({ error: "This password reset link is invalid or has expired." });
      return;
    }
    const user = findUserById(record.userId);
    if (!user) {
      res.status(404).json({ error: "Account not found." });
      return;
    }
    await updateUserPassword(user.id, password);
    res.clearCookie(SESSION_COOKIE_NAME, getCookieOptions(req, "/"));
    res.json({
      ok: true,
      message: "Your password has been updated. You can now sign in with your new password."
    });
  });
  app.post("/api/auth/guest", requireSameOrigin, async (req, res) => {
    await syncStoreFromRemote();
    const ip = getClientIp(req);
    if (!checkRateLimit(`guest:${ip}`, 30, 15 * 60 * 1e3)) {
      res.status(429).json({ error: "Too many guest sign-in requests. Please wait a few minutes." });
      return;
    }
    try {
      const guestUser = await createGuestUser();
      const sessionToken = await createSession(guestUser.id);
      res.cookie(SESSION_COOKIE_NAME, sessionToken, {
        ...getCookieOptions(req, "/"),
        maxAge: 7 * 24 * 60 * 60 * 1e3
      });
      res.status(201).json({ ok: true, user: toPublicUser(guestUser), sessionToken });
    } catch (err) {
      console.error("Guest sign-in error:", err);
      res.status(500).json({ error: "Unable to create guest session right now. Please try again." });
    }
  });
  app.post("/api/auth/firebase", requireSameOrigin, async (req, res) => {
    await syncStoreFromRemote();
    const ip = getClientIp(req);
    if (!checkRateLimit(`firebase_auth:${ip}`, 30, 15 * 60 * 1e3)) {
      res.status(429).json({ error: "Too many sign-in attempts. Please wait a few minutes." });
      return;
    }
    const idToken = typeof req.body?.idToken === "string" ? req.body.idToken.trim() : "";
    if (!idToken || idToken.length > 8192) {
      res.status(400).json({ error: "A valid Firebase ID token is required." });
      return;
    }
    let decoded;
    try {
      decoded = await verifyFirebaseIdToken(idToken);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error("Firebase token verification error:", msg);
      res.status(401).json({ error: "Unable to verify Firebase credentials." });
      return;
    }
    if (!decoded.uid || !decoded.email || decoded.email_verified !== true) {
      res.status(401).json({ error: "Please sign in with a verified Google account." });
      return;
    }
    try {
      const displayName = typeof decoded.name === "string" && decoded.name.trim().slice(0, 80) || decoded.email.split("@")[0] || "Prism User";
      const avatarUrl = typeof decoded.picture === "string" && decoded.picture.startsWith("https://") ? decoded.picture : null;
      const user = await upsertOAuthUser({
        provider: "google",
        providerUserId: decoded.uid,
        preferredId: decoded.uid,
        email: decoded.email,
        emailVerified: true,
        name: displayName,
        avatarUrl
      });
      if (isCloudSqlConfigured()) {
        const sqlRepo = await getSqlRepo();
        await sqlRepo.syncSqlUser({
          uid: user.id,
          email: user.email,
          name: user.name
        });
      }
      const sessionToken = await createSession(user.id);
      res.cookie(SESSION_COOKIE_NAME, sessionToken, {
        ...getCookieOptions(req, "/"),
        maxAge: 7 * 24 * 60 * 60 * 1e3
      });
      res.status(200).json({ ok: true, user: toPublicUser(user), sessionToken });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error("Firebase session initialization error:", msg);
      res.status(500).json({ error: "Unable to establish authenticated session. Please try again." });
    }
  });
  app.post("/api/auth/logout", requireSameOrigin, async (req, res) => {
    await syncStoreFromRemote();
    const sid = extractSessionToken(req);
    await destroySession(sid);
    res.clearCookie(SESSION_COOKIE_NAME, getCookieOptions(req, "/"));
    res.json({ ok: true });
  });
  app.get("/api/workspace/summary", requireAuth, async (_req, res) => {
    const user = res.locals["user"];
    try {
      if (isCloudSqlConfigured()) {
        const sqlRepo = await getSqlRepo();
        const summary2 = await sqlRepo.sqlGetDashboardSummary(user.id, getAiEngineStatus());
        res.json({ ok: true, summary: summary2 });
        return;
      }
      await syncWorkspaceFromRemote();
      const summary = getDashboardSummary(user.id, getAiEngineStatus());
      res.json({ ok: true, summary });
    } catch (err) {
      console.error("Summary fetch error:", err);
      res.status(500).json({ error: "Unable to load workspace summary." });
    }
  });
  app.post("/api/ai/chat", requireSameOrigin, requireAuth, async (req, res) => {
    const useSql = isCloudSqlConfigured();
    if (!useSql) await syncWorkspaceFromRemote();
    const user = res.locals["user"];
    if (!checkRateLimit(`ai_chat:${user.id}`, 30, 5 * 60 * 1e3)) {
      res.status(429).json({ error: "Too many AI requests in a short window. Please pause a moment." });
      return;
    }
    const prompt = typeof req.body?.prompt === "string" ? req.body.prompt.trim() : "";
    if (!prompt) {
      res.status(400).json({ error: "Please enter a message before sending." });
      return;
    }
    if (prompt.length > 16e3) {
      res.status(400).json({ error: "Prompt is too long (maximum 16,000 characters)." });
      return;
    }
    const mode = isValidWorkspaceMode(req.body?.mode) ? req.body.mode : "general";
    const speed = isValidSpeedMode(req.body?.speed) ? req.body.speed : "fast";
    const conversationId = typeof req.body?.conversationId === "string" && req.body.conversationId.trim() ? req.body.conversationId.trim() : null;
    const projectId = typeof req.body?.projectId === "string" && req.body.projectId.trim() ? req.body.projectId.trim() : null;
    let existingConv = null;
    try {
      if (conversationId) {
        existingConv = useSql ? await (await getSqlRepo()).sqlGetConversation(user.id, conversationId) : getUserConversation(user.id, conversationId);
        if (!existingConv) {
          res.status(404).json({ error: "Conversation not found." });
          return;
        }
      }
    } catch (err) {
      console.error("Conversation lookup error:", err);
      res.status(500).json({ error: "Unable to load conversation." });
      return;
    }
    let projectContext = null;
    const resolvedProjectId = projectId ?? existingConv?.projectId ?? null;
    try {
      if (resolvedProjectId) {
        const proj = useSql ? await (await getSqlRepo()).sqlGetProject(user.id, resolvedProjectId) : getUserProject(user.id, resolvedProjectId);
        if (!proj) {
          res.status(404).json({ error: "Selected project not found." });
          return;
        }
        projectContext = {
          name: proj.name,
          description: proj.description,
          notes: proj.notes
        };
      }
    } catch (err) {
      console.error("Project lookup error:", err);
      res.status(500).json({ error: "Unable to load selected project." });
      return;
    }
    const rawAttachments = Array.isArray(req.body?.attachments) ? req.body.attachments : [];
    const attachments = [];
    for (const raw of rawAttachments.slice(0, 4)) {
      if (typeof raw !== "object" || raw === null) continue;
      const rec = raw;
      const name = typeof rec["name"] === "string" ? rec["name"].trim().slice(0, 120) : "";
      const content = typeof rec["content"] === "string" ? rec["content"] : "";
      const mimeType = typeof rec["mimeType"] === "string" ? rec["mimeType"].slice(0, 80) : "text/plain";
      if (!name || !content) continue;
      if (content.length > 1e5) {
        res.status(400).json({ error: `Attachment "${name}" exceeds the 100KB text limit.` });
        return;
      }
      attachments.push({ name, mimeType, size: content.length, content });
    }
    const history = existingConv ? existingConv.messages.map((m) => ({ role: m.role, content: m.content })) : [];
    try {
      const reply = await generatePrismReply({
        prompt,
        mode,
        speed,
        history,
        attachments,
        projectContext
      });
      const saved = useSql ? await (await getSqlRepo()).sqlAppendConversationExchange({
        uid: user.id,
        conversationId: existingConv?.id ?? null,
        projectId: resolvedProjectId,
        mode,
        userPrompt: prompt,
        attachmentNames: attachments.map((a) => a.name),
        assistantReply: reply.text,
        model: reply.model,
        durationMs: reply.durationMs
      }) : await appendConversationExchange({
        userId: user.id,
        conversationId: existingConv?.id ?? null,
        projectId: resolvedProjectId,
        mode,
        userPrompt: prompt,
        attachmentNames: attachments.map((a) => a.name),
        assistantReply: reply.text,
        model: reply.model,
        durationMs: reply.durationMs
      });
      res.json({
        ok: true,
        conversation: saved.conversation,
        userMessage: saved.userMessage,
        assistantMessage: saved.assistantMessage
      });
    } catch (err) {
      if (err instanceof AiServiceError) {
        res.status(err.status).json({ error: err.message, code: err.code });
        return;
      }
      console.error("Unexpected AI route error:", err);
      res.status(500).json({ error: "PRISM AI could not process your request right now." });
    }
  });
  app.post("/api/ai/chat/stream", requireSameOrigin, requireAuth, async (req, res) => {
    const useSql = isCloudSqlConfigured();
    if (!useSql) await syncWorkspaceFromRemote();
    const user = res.locals["user"];
    if (!checkRateLimit(`ai_chat:${user.id}`, 45, 5 * 60 * 1e3)) {
      res.status(429).json({ error: "Too many AI requests in a short window. Please pause a moment." });
      return;
    }
    const prompt = typeof req.body?.prompt === "string" ? req.body.prompt.trim() : "";
    if (!prompt) {
      res.status(400).json({ error: "Please enter a message before sending." });
      return;
    }
    if (prompt.length > 16e3) {
      res.status(400).json({ error: "Prompt is too long (maximum 16,000 characters)." });
      return;
    }
    const mode = isValidWorkspaceMode(req.body?.mode) ? req.body.mode : "general";
    const speed = isValidSpeedMode(req.body?.speed) ? req.body.speed : "fast";
    const voiceMode = req.body?.voiceMode === true;
    const conversationId = typeof req.body?.conversationId === "string" && req.body.conversationId.trim() ? req.body.conversationId.trim() : null;
    const projectId = typeof req.body?.projectId === "string" && req.body.projectId.trim() ? req.body.projectId.trim() : null;
    let existingConv = null;
    try {
      if (conversationId) {
        existingConv = useSql ? await (await getSqlRepo()).sqlGetConversation(user.id, conversationId) : getUserConversation(user.id, conversationId);
        if (!existingConv) {
          res.status(404).json({ error: "Conversation not found." });
          return;
        }
      }
    } catch (err) {
      console.error("Stream conversation lookup error:", err);
      res.status(500).json({ error: "Unable to load conversation." });
      return;
    }
    let projectContext = null;
    const resolvedProjectId = projectId ?? existingConv?.projectId ?? null;
    try {
      if (resolvedProjectId) {
        const proj = useSql ? await (await getSqlRepo()).sqlGetProject(user.id, resolvedProjectId) : getUserProject(user.id, resolvedProjectId);
        if (!proj) {
          res.status(404).json({ error: "Selected project not found." });
          return;
        }
        projectContext = {
          name: proj.name,
          description: proj.description,
          notes: proj.notes
        };
      }
    } catch (err) {
      console.error("Stream project lookup error:", err);
      res.status(500).json({ error: "Unable to load selected project." });
      return;
    }
    const rawAttachments = Array.isArray(req.body?.attachments) ? req.body.attachments : [];
    const attachments = [];
    for (const raw of rawAttachments.slice(0, 4)) {
      if (typeof raw !== "object" || raw === null) continue;
      const rec = raw;
      const name = typeof rec["name"] === "string" ? rec["name"].trim().slice(0, 120) : "";
      const content = typeof rec["content"] === "string" ? rec["content"] : "";
      const mimeType = typeof rec["mimeType"] === "string" ? rec["mimeType"].slice(0, 80) : "text/plain";
      if (!name || !content) continue;
      if (content.length > 1e5) {
        res.status(400).json({ error: `Attachment "${name}" exceeds the 100KB text limit.` });
        return;
      }
      attachments.push({ name, mimeType, size: content.length, content });
    }
    const history = existingConv ? existingConv.messages.map((m) => ({ role: m.role, content: m.content })) : [];
    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders?.();
    const abortController = new AbortController();
    let streamClosed = false;
    const sendSse = (payload) => {
      if (streamClosed || res.writableEnded) return;
      res.write(`data: ${JSON.stringify(payload)}

`);
    };
    req.on("close", () => {
      if (!res.writableEnded) {
        streamClosed = true;
        abortController.abort();
      }
    });
    try {
      const result = await streamPrismReply({
        prompt,
        mode,
        speed,
        voiceMode,
        history,
        attachments,
        projectContext,
        signal: abortController.signal,
        onEvent: (ev) => sendSse(ev)
      });
      if (result.text) {
        const saved = useSql ? await (await getSqlRepo()).sqlAppendConversationExchange({
          uid: user.id,
          conversationId: existingConv?.id ?? null,
          projectId: resolvedProjectId,
          mode,
          userPrompt: prompt,
          attachmentNames: attachments.map((a) => a.name),
          assistantReply: result.text,
          model: result.model,
          processSteps: result.processSteps,
          thoughts: result.thoughts || void 0,
          durationMs: result.durationMs
        }) : await appendConversationExchange({
          userId: user.id,
          conversationId: existingConv?.id ?? null,
          projectId: resolvedProjectId,
          mode,
          userPrompt: prompt,
          attachmentNames: attachments.map((a) => a.name),
          assistantReply: result.text,
          model: result.model,
          processSteps: result.processSteps,
          thoughts: result.thoughts || void 0,
          durationMs: result.durationMs
        });
        sendSse({
          type: "done",
          aborted: result.aborted,
          durationMs: result.durationMs,
          conversation: saved.conversation,
          userMessage: saved.userMessage,
          assistantMessage: saved.assistantMessage
        });
      } else {
        sendSse({
          type: "done",
          aborted: result.aborted,
          durationMs: result.durationMs
        });
      }
    } catch (err) {
      if (err instanceof AiServiceError) {
        sendSse({ type: "error", error: err.message, code: err.code, status: err.status });
      } else {
        console.error("Unexpected AI stream route error:", err);
        sendSse({
          type: "error",
          error: "PRISM AI could not complete that request right now.",
          status: 500
        });
      }
    } finally {
      if (!res.writableEnded) {
        res.end();
      }
    }
  });
  app.get("/api/projects", requireAuth, async (_req, res) => {
    const user = res.locals["user"];
    try {
      if (isCloudSqlConfigured()) {
        res.json({ ok: true, projects: await (await getSqlRepo()).sqlListProjects(user.id) });
        return;
      }
      await syncWorkspaceFromRemote();
      res.json({ ok: true, projects: listUserProjects(user.id) });
    } catch (err) {
      console.error("List projects error:", err);
      res.status(500).json({ error: "Unable to load projects." });
    }
  });
  app.post("/api/projects", requireSameOrigin, requireAuth, async (req, res) => {
    const user = res.locals["user"];
    const name = typeof req.body?.name === "string" ? req.body.name.trim() : "";
    const description = typeof req.body?.description === "string" ? req.body.description : "";
    const notes = typeof req.body?.notes === "string" ? req.body.notes : "";
    if (name.length < 1 || name.length > 80) {
      res.status(400).json({ error: "Project name must be between 1 and 80 characters." });
      return;
    }
    try {
      if (isCloudSqlConfigured()) {
        const project2 = await (await getSqlRepo()).sqlCreateProject(user.id, { name, description, notes });
        res.status(201).json({ ok: true, project: project2 });
        return;
      }
      await syncWorkspaceFromRemote();
      const project = await createUserProject(user.id, { name, description, notes });
      res.status(201).json({ ok: true, project });
    } catch (err) {
      if (err instanceof Error && err.message === "PROJECT_LIMIT_REACHED") {
        res.status(400).json({ error: "Maximum number of projects reached." });
        return;
      }
      console.error("Create project error:", err);
      res.status(500).json({ error: "Unable to create project." });
    }
  });
  app.patch("/api/projects/:id", requireSameOrigin, requireAuth, async (req, res) => {
    const user = res.locals["user"];
    const projectId = String(req.params["id"] || "");
    const name = typeof req.body?.name === "string" ? req.body.name : void 0;
    const description = typeof req.body?.description === "string" ? req.body.description : void 0;
    const notes = typeof req.body?.notes === "string" ? req.body.notes : void 0;
    if (name !== void 0 && (name.trim().length < 1 || name.trim().length > 80)) {
      res.status(400).json({ error: "Project name must be between 1 and 80 characters." });
      return;
    }
    try {
      const updated = isCloudSqlConfigured() ? await (await getSqlRepo()).sqlUpdateProject(user.id, projectId, { name, description, notes }) : (await syncWorkspaceFromRemote(), await updateUserProject(user.id, projectId, { name, description, notes }));
      if (!updated) {
        res.status(404).json({ error: "Project not found." });
        return;
      }
      res.json({ ok: true, project: updated });
    } catch (err) {
      console.error("Update project error:", err);
      res.status(500).json({ error: "Unable to update project." });
    }
  });
  app.delete("/api/projects/:id", requireSameOrigin, requireAuth, async (req, res) => {
    const user = res.locals["user"];
    const projectId = String(req.params["id"] || "");
    try {
      const deleted = isCloudSqlConfigured() ? await (await getSqlRepo()).sqlDeleteProject(user.id, projectId) : (await syncWorkspaceFromRemote(), await deleteUserProject(user.id, projectId));
      if (!deleted) {
        res.status(404).json({ error: "Project not found." });
        return;
      }
      res.json({ ok: true });
    } catch (err) {
      console.error("Delete project error:", err);
      res.status(500).json({ error: "Unable to delete project." });
    }
  });
  app.get("/api/conversations", requireAuth, async (req, res) => {
    const user = res.locals["user"];
    const q = typeof req.query["q"] === "string" ? req.query["q"] : void 0;
    try {
      if (isCloudSqlConfigured()) {
        res.json({ ok: true, conversations: await (await getSqlRepo()).sqlListConversations(user.id, q) });
        return;
      }
      await syncWorkspaceFromRemote();
      res.json({ ok: true, conversations: listUserConversations(user.id, q) });
    } catch (err) {
      console.error("List conversations error:", err);
      res.status(500).json({ error: "Unable to load conversations." });
    }
  });
  app.get("/api/conversations/:id", requireAuth, async (req, res) => {
    const user = res.locals["user"];
    const convId = String(req.params["id"] || "");
    try {
      const conv = isCloudSqlConfigured() ? await (await getSqlRepo()).sqlGetConversation(user.id, convId) : (await syncWorkspaceFromRemote(), getUserConversation(user.id, convId));
      if (!conv) {
        res.status(404).json({ error: "Conversation not found." });
        return;
      }
      res.json({ ok: true, conversation: conv });
    } catch (err) {
      console.error("Get conversation error:", err);
      res.status(500).json({ error: "Unable to load conversation." });
    }
  });
  app.delete("/api/conversations/:id", requireSameOrigin, requireAuth, async (req, res) => {
    const user = res.locals["user"];
    const convId = String(req.params["id"] || "");
    try {
      const deleted = isCloudSqlConfigured() ? await (await getSqlRepo()).sqlDeleteConversation(user.id, convId) : (await syncWorkspaceFromRemote(), await deleteUserConversation(user.id, convId));
      if (!deleted) {
        res.status(404).json({ error: "Conversation not found." });
        return;
      }
      res.json({ ok: true });
    } catch (err) {
      console.error("Delete conversation error:", err);
      res.status(500).json({ error: "Unable to delete conversation." });
    }
  });
  app.delete("/api/history", requireSameOrigin, requireAuth, async (_req, res) => {
    const user = res.locals["user"];
    try {
      const deletedCount = isCloudSqlConfigured() ? await (await getSqlRepo()).sqlClearUserConversations(user.id) : (await syncWorkspaceFromRemote(), await clearUserConversations(user.id));
      res.json({ ok: true, deletedCount });
    } catch (err) {
      console.error("Clear history error:", err);
      res.status(500).json({ error: "Unable to clear conversation history." });
    }
  });
  app.get("/api/saved", requireAuth, async (_req, res) => {
    const user = res.locals["user"];
    try {
      if (isCloudSqlConfigured()) {
        res.json({ ok: true, items: await (await getSqlRepo()).sqlListSavedItems(user.id) });
        return;
      }
      await syncWorkspaceFromRemote();
      res.json({ ok: true, items: listUserSavedItems(user.id) });
    } catch (err) {
      console.error("List saved items error:", err);
      res.status(500).json({ error: "Unable to load saved items." });
    }
  });
  app.post("/api/saved", requireSameOrigin, requireAuth, async (req, res) => {
    const useSql = isCloudSqlConfigured();
    if (!useSql) await syncWorkspaceFromRemote();
    const user = res.locals["user"];
    const title = typeof req.body?.title === "string" ? req.body.title.trim() : "";
    const content = typeof req.body?.content === "string" ? req.body.content.trim() : "";
    const conversationId = typeof req.body?.conversationId === "string" && req.body.conversationId.trim() ? req.body.conversationId.trim() : null;
    const projectId = typeof req.body?.projectId === "string" && req.body.projectId.trim() ? req.body.projectId.trim() : null;
    if (!content) {
      res.status(400).json({ error: "Content is required to save an item." });
      return;
    }
    try {
      if (projectId) {
        const proj = useSql ? await (await getSqlRepo()).sqlGetProject(user.id, projectId) : getUserProject(user.id, projectId);
        if (!proj) {
          res.status(404).json({ error: "Referenced project not found." });
          return;
        }
      }
      if (conversationId) {
        const conv = useSql ? await (await getSqlRepo()).sqlGetConversation(user.id, conversationId) : getUserConversation(user.id, conversationId);
        if (!conv) {
          res.status(404).json({ error: "Referenced conversation not found." });
          return;
        }
      }
      const item = useSql ? await (await getSqlRepo()).sqlCreateSavedItem(user.id, {
        title: title || content.slice(0, 60),
        content,
        conversationId,
        projectId
      }) : await createUserSavedItem(user.id, {
        title: title || content.slice(0, 60),
        content,
        conversationId,
        projectId
      });
      res.status(201).json({ ok: true, item });
    } catch (err) {
      console.error("Create saved item error:", err);
      res.status(500).json({ error: "Unable to save item." });
    }
  });
  app.delete("/api/saved/:id", requireSameOrigin, requireAuth, async (req, res) => {
    const user = res.locals["user"];
    const itemId = String(req.params["id"] || "");
    try {
      const deleted = isCloudSqlConfigured() ? await (await getSqlRepo()).sqlDeleteSavedItem(user.id, itemId) : (await syncWorkspaceFromRemote(), await deleteUserSavedItem(user.id, itemId));
      if (!deleted) {
        res.status(404).json({ error: "Saved item not found." });
        return;
      }
      res.json({ ok: true });
    } catch (err) {
      console.error("Delete saved item error:", err);
      res.status(500).json({ error: "Unable to delete saved item." });
    }
  });
  app.get("/api/settings", requireAuth, async (_req, res) => {
    const user = res.locals["user"];
    try {
      const preferences = isCloudSqlConfigured() ? await (await getSqlRepo()).sqlGetUserPreferences(user.id) : (await syncWorkspaceFromRemote(), getUserPreferences(user.id));
      res.json({
        ok: true,
        preferences,
        aiStatus: getAiEngineStatus()
      });
    } catch (err) {
      console.error("Fetch settings error:", err);
      res.status(500).json({ error: "Unable to load settings." });
    }
  });
  app.patch("/api/settings", requireSameOrigin, requireAuth, async (req, res) => {
    const useSql = isCloudSqlConfigured();
    if (!useSql) await syncWorkspaceFromRemote();
    const user = res.locals["user"];
    const theme = req.body?.theme === "light" || req.body?.theme === "dark" ? req.body.theme : void 0;
    const defaultProjectId = req.body?.defaultProjectId === null ? null : typeof req.body?.defaultProjectId === "string" ? req.body.defaultProjectId.trim() || null : void 0;
    try {
      if (defaultProjectId) {
        const proj = useSql ? await (await getSqlRepo()).sqlGetProject(user.id, defaultProjectId) : getUserProject(user.id, defaultProjectId);
        if (!proj) {
          res.status(404).json({ error: "Selected default project not found." });
          return;
        }
      }
      let nextName;
      if (typeof req.body?.name === "string") {
        const trimmed = req.body.name.trim();
        if (trimmed.length < 2 || trimmed.length > 80) {
          res.status(400).json({ error: "Display name must be between 2 and 80 characters." });
          return;
        }
        nextName = trimmed;
      }
      const preferences = useSql ? await (await getSqlRepo()).sqlUpdateUserPreferences(user.id, {
        ...theme ? { theme } : {},
        ...defaultProjectId !== void 0 ? { defaultProjectId } : {},
        ...nextName ? { name: nextName } : {}
      }) : await updateUserPreferences(user.id, {
        ...theme ? { theme } : {},
        ...defaultProjectId !== void 0 ? { defaultProjectId } : {}
      });
      let updatedUser = user;
      if (nextName) {
        const stored = await updateUserProfileName(user.id, nextName);
        if (stored) {
          updatedUser = toPublicUser(stored);
          const freshToken = await createSession(stored.id);
          res.cookie(SESSION_COOKIE_NAME, freshToken, {
            ...getCookieOptions(req, "/"),
            maxAge: 7 * 24 * 60 * 60 * 1e3
          });
        } else {
          updatedUser = { ...user, name: nextName };
        }
      }
      res.json({ ok: true, preferences, user: updatedUser });
    } catch (err) {
      console.error("Update settings error:", err);
      res.status(500).json({ error: "Unable to update settings." });
    }
  });
  app.use("/api", (_req, res) => {
    res.status(404).json({ error: "API endpoint not found." });
  });
  app.use((err, req, res, _next) => {
    if (typeof err === "object" && err !== null && "type" in err) {
      const errType = err.type;
      if (errType === "entity.parse.failed") {
        res.status(400).json({ error: "Invalid JSON request body." });
        return;
      }
      if (errType === "entity.too.large") {
        res.status(413).json({ error: "Request payload is too large." });
        return;
      }
    }
    console.error("Unhandled server error:", err);
    if (req.path.startsWith("/api")) {
      res.status(500).json({ error: "Internal server error." });
      return;
    }
    res.status(500).type("text/plain").send("Internal Server Error");
  });
  return app;
}
var sqlRepoPromise;
var init_createAuthApp = __esm({
  "server/createAuthApp.ts"() {
    init_authStore();
    init_oauthProviders();
    init_emailDelivery();
    init_aiService();
    init_workspaceStore();
    init_firebase_admin();
    init_auth();
    init_db();
    sqlRepoPromise = null;
  }
});

// server/vercelEntry.ts
var cachedAppPromise = null;
async function getApp() {
  if (!cachedAppPromise) {
    cachedAppPromise = Promise.resolve().then(() => (init_createAuthApp(), createAuthApp_exports)).then((mod) => mod.createAuthApp()).catch((err) => {
      cachedAppPromise = null;
      throw err;
    });
  }
  return cachedAppPromise;
}
async function handler(req, res) {
  try {
    const app = await getApp();
    app(req, res);
  } catch (err) {
    console.error("Vercel serverless initialization error:", err);
    if (!res.headersSent) {
      res.statusCode = 500;
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.end(
        JSON.stringify({
          ok: false,
          error: "Authentication server failed to initialize."
        })
      );
    }
  }
}
export {
  handler as default
};
