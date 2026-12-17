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
import crypto2 from "node:crypto";
function createAiRequestId() {
  return `req_${Date.now().toString(36)}_${crypto2.randomBytes(4).toString("hex")}`;
}
function logAiDiagnostic(diag) {
  const line = JSON.stringify({
    event: "prism_ai_diagnostic",
    requestId: diag.requestId,
    timestamp: diag.timestamp,
    endpoint: diag.endpoint,
    model: diag.model,
    durationMs: Math.max(0, Math.round(diag.durationMs)),
    httpStatus: diag.httpStatus,
    retryAttempts: diag.retryAttempts,
    errorCategory: diag.errorCategory,
    responseReceived: diag.responseReceived
  });
  if (diag.errorCategory) {
    console.warn(line);
  } else {
    console.info(line);
  }
}
function getConfiguredApiKey() {
  const raw = process.env["GEMINI_API_KEY"];
  if (typeof raw !== "string") return null;
  const key = raw.trim();
  if (!key || key === "MY_GEMINI_API_KEY" || key.length < 12 || /\s/.test(key)) {
    return null;
  }
  return key;
}
async function getGenAiClient() {
  const apiKey = getConfiguredApiKey();
  if (!apiKey) {
    throw new AiServiceError(
      "AI configuration is missing.",
      422,
      "MISSING_API_KEY",
      { category: "CONFIGURATION_MISSING", retryable: false }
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
    message: configured ? `Configured for ${PRISM_AI_MODEL}` : "AI configuration is missing."
  };
}
function recordRuntimeHealthHint(state, message, errorCode, latencyMs) {
  const now = Date.now();
  const ttl = state === "connected" ? HEALTH_CACHE_TTL_MS : HEALTH_UNAVAILABLE_TTL_MS;
  cachedHealthReport = {
    report: {
      state,
      configured: Boolean(getConfiguredApiKey()),
      provider: "Google Gemini",
      model: PRISM_AI_MODEL,
      message,
      checkedAt: new Date(now).toISOString(),
      ...typeof latencyMs === "number" ? { latencyMs } : {},
      ...errorCode ? { errorCode } : {}
    },
    expiresAt: now + ttl,
    checkedAtMs: now
  };
}
async function checkAiHealth(options) {
  const apiKey = getConfiguredApiKey();
  const now = Date.now();
  if (!apiKey) {
    const report = {
      state: "configuration_error",
      configured: false,
      provider: "Google Gemini",
      model: PRISM_AI_MODEL,
      message: "AI configuration is missing.",
      checkedAt: new Date(now).toISOString(),
      errorCode: "MISSING_API_KEY"
    };
    cachedHealthReport = { report, expiresAt: now + HEALTH_UNAVAILABLE_TTL_MS, checkedAtMs: now };
    return report;
  }
  if (cachedHealthReport) {
    const withinCache = now < cachedHealthReport.expiresAt;
    const withinForceCooldown = now - cachedHealthReport.checkedAtMs < HEALTH_FORCE_COOLDOWN_MS;
    if (!options?.force && withinCache || options?.force && withinForceCooldown) {
      return cachedHealthReport.report;
    }
  }
  if (inFlightHealthCheck) {
    return inFlightHealthCheck;
  }
  inFlightHealthCheck = (async () => {
    const startedAt = Date.now();
    try {
      const { ai } = await getGenAiClient();
      const timeoutPromise = new Promise((_, reject) => {
        const timer = setTimeout(() => {
          reject(
            new AiServiceError("Request timed out.", 504, "AI_TIMEOUT", {
              category: "TIMEOUT",
              retryable: true
            })
          );
        }, HEALTH_CHECK_TIMEOUT_MS);
        timer.unref?.();
      });
      const modelInfo = await Promise.race([
        ai.models.get({ model: PRISM_AI_MODEL }),
        timeoutPromise
      ]);
      const latencyMs = Date.now() - startedAt;
      if (!modelInfo || !modelInfo.name) {
        recordRuntimeHealthHint(
          "temporarily_unavailable",
          "AI service temporarily unavailable.",
          "MODEL_CHECK_INCOMPLETE",
          latencyMs
        );
        return cachedHealthReport.report;
      }
      recordRuntimeHealthHint(
        "connected",
        `Connected to ${PRISM_AI_MODEL}`,
        void 0,
        latencyMs
      );
      return cachedHealthReport.report;
    } catch (err) {
      const mapped = mapProviderError(err);
      const latencyMs = Date.now() - startedAt;
      const isConfigErr = mapped.code === "MISSING_API_KEY" || mapped.code === "API_KEY_INVALID" || mapped.code === "PERMISSION_DENIED" || mapped.code === "MODEL_UNAVAILABLE";
      recordRuntimeHealthHint(
        isConfigErr ? "configuration_error" : "temporarily_unavailable",
        mapped.message,
        mapped.code,
        latencyMs
      );
      return cachedHealthReport.report;
    } finally {
      inFlightHealthCheck = null;
    }
  })();
  return inFlightHealthCheck;
}
function isValidWorkspaceMode(value) {
  return value === "general" || value === "code" || value === "writing" || value === "analyze";
}
function isValidSpeedMode(value) {
  return value === "fast" || value === "deep";
}
function buildSystemInstruction(mode, projectContext, voiceMode, truncatedEarlierHistory) {
  const parts = [
    (MODE_INSTRUCTIONS[mode] || MODE_INSTRUCTIONS.general) + (voiceMode ? VOICE_ADDENDUM : "")
  ];
  if (truncatedEarlierHistory) {
    parts.push(
      "Note: Earlier turns in this long conversation were omitted to stay within context window limits. Focus accurately on the recent turns provided."
    );
  }
  if (projectContext) {
    const lines = ["Active user project context:", `Project Name: ${projectContext.name}`];
    if (projectContext.description.trim()) {
      lines.push(`Description: ${projectContext.description.trim().slice(0, 600)}`);
    }
    if (projectContext.notes.trim()) {
      lines.push(`Notes:
${projectContext.notes.trim().slice(0, 3e3)}`);
    }
    parts.push(lines.join("\n"));
  }
  return parts.join("\n\n");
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
function prepareConversationContents(params) {
  const currentUserText = formatCurrentPromptWithAttachments(params.prompt, params.attachments);
  const baseSystemChars = buildSystemInstruction(
    params.mode,
    params.projectContext,
    params.voiceMode,
    false
  ).length;
  if (baseSystemChars + currentUserText.length > MAX_TOTAL_PAYLOAD_CHARS) {
    throw new AiServiceError(
      "Conversation is too large. Please shorten your prompt or remove large attachments.",
      413,
      "CONTEXT_TOO_LARGE",
      { category: "CONTEXT_TOO_LARGE", retryable: false }
    );
  }
  const cleanTurns = [];
  for (const raw of params.history || []) {
    if (!raw || typeof raw !== "object") continue;
    if (raw.role !== "user" && raw.role !== "assistant") continue;
    if (typeof raw.content !== "string") continue;
    const text2 = raw.content.trim();
    if (!text2) continue;
    const mappedRole = raw.role === "assistant" ? "model" : "user";
    const clippedText = text2.slice(0, 24e3);
    const prev = cleanTurns[cleanTurns.length - 1];
    if (prev && prev.role === mappedRole) {
      if (prev.text !== clippedText) {
        prev.text = `${prev.text}

${clippedText}`.slice(0, 28e3);
      }
    } else {
      cleanTurns.push({ role: mappedRole, text: clippedText });
    }
  }
  const normalizedPrompt = params.prompt.trim();
  if (cleanTurns.length > 0 && cleanTurns[cleanTurns.length - 1].role === "user" && cleanTurns[cleanTurns.length - 1].text === normalizedPrompt) {
    cleanTurns.pop();
  }
  let truncatedHistory = cleanTurns.length > MAX_HISTORY_TURNS;
  let boundedTurns = cleanTurns.slice(-MAX_HISTORY_TURNS);
  while (boundedTurns.length > 0 && boundedTurns[0].role !== "user") {
    boundedTurns.shift();
    truncatedHistory = true;
  }
  const remainingBudget = Math.min(
    MAX_HISTORY_CHARS,
    Math.max(0, MAX_TOTAL_PAYLOAD_CHARS - baseSystemChars - currentUserText.length - 400)
  );
  const selectedReversed = [];
  let accumulatedChars = 0;
  for (let i = boundedTurns.length - 1; i >= 0; i -= 1) {
    const turn = boundedTurns[i];
    if (accumulatedChars + turn.text.length > remainingBudget) {
      truncatedHistory = true;
      break;
    }
    selectedReversed.push(turn);
    accumulatedChars += turn.text.length;
  }
  const selectedHistory = selectedReversed.reverse();
  while (selectedHistory.length > 0 && selectedHistory[0].role !== "user") {
    selectedHistory.shift();
    truncatedHistory = true;
  }
  let mergedCurrentText = currentUserText;
  if (selectedHistory.length > 0 && selectedHistory[selectedHistory.length - 1].role === "user") {
    const trailingUser = selectedHistory.pop();
    if (trailingUser.text !== currentUserText.trim()) {
      mergedCurrentText = `${trailingUser.text}

${currentUserText}`;
    }
  }
  const contents = [
    ...selectedHistory.map((t) => ({
      role: t.role,
      parts: [{ text: t.text }]
    })),
    {
      role: "user",
      parts: [{ text: mergedCurrentText }]
    }
  ];
  const systemInstruction = buildSystemInstruction(
    params.mode,
    params.projectContext,
    params.voiceMode,
    truncatedHistory
  );
  return {
    contents,
    systemInstruction,
    includedHistoryCount: selectedHistory.length,
    truncatedHistory
  };
}
function parseRetryAfterHeader(raw) {
  if (!raw) return void 0;
  const trimmed = raw.trim();
  if (!trimmed) return void 0;
  const seconds = Number(trimmed);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.round(seconds * 1e3);
  }
  const dateMs = Date.parse(trimmed);
  if (!Number.isNaN(dateMs)) {
    const delta = dateMs - Date.now();
    return delta > 0 ? delta : 0;
  }
  return void 0;
}
function parseGoogleRetryDelay(text2) {
  const secMatch = text2.match(/retryDelay["']?\s*:\s*["']?(\d+(?:\.\d+)?)s["']?/i);
  if (secMatch) {
    return Math.round(Number(secMatch[1]) * 1e3);
  }
  const msMatch = text2.match(/retryDelay["']?\s*:\s*["']?(\d+(?:\.\d+)?)ms["']?/i);
  if (msMatch) {
    return Math.round(Number(msMatch[1]));
  }
  return void 0;
}
function readHeadersRetryAfter(err) {
  if (typeof err !== "object" || err === null) return void 0;
  const rec = err;
  const candidates = [rec["headers"], rec["response"]?.["headers"]];
  for (const h of candidates) {
    if (!h) continue;
    if (typeof h.get === "function") {
      const val = h.get("retry-after");
      const parsed = parseRetryAfterHeader(val);
      if (parsed !== void 0) return parsed;
    } else if (typeof h === "object") {
      const obj = h;
      const rawVal = obj["retry-after"] ?? obj["Retry-After"];
      if (typeof rawVal === "string") {
        const parsed = parseRetryAfterHeader(rawVal);
        if (parsed !== void 0) return parsed;
      }
    }
  }
  return void 0;
}
function extractUpstreamErrorInfo(err) {
  if (err instanceof DOMException && err.name === "AbortError") {
    return {
      status: null,
      grpcStatus: null,
      message: err.message,
      retryAfterMs: void 0,
      isAbort: true,
      isNetwork: false
    };
  }
  if (err instanceof Error && err.name === "AbortError") {
    return {
      status: null,
      grpcStatus: null,
      message: err.message,
      retryAfterMs: void 0,
      isAbort: true,
      isNetwork: false
    };
  }
  let status = null;
  let grpcStatus = null;
  const rawMessage = err instanceof Error ? err.message : typeof err === "object" && err !== null && typeof err.message === "string" ? err.message : String(err);
  let retryAfterMs = readHeadersRetryAfter(err);
  if (typeof err === "object" && err !== null) {
    const rec = err;
    if (typeof rec["status"] === "number" && Number.isFinite(rec["status"])) {
      status = rec["status"];
    } else if (typeof rec["statusCode"] === "number" && Number.isFinite(rec["statusCode"])) {
      status = rec["statusCode"];
    } else if (typeof rec["cause"] === "object" && rec["cause"] !== null) {
      const causeStatus = rec["cause"]["status"];
      if (typeof causeStatus === "number" && Number.isFinite(causeStatus)) {
        status = causeStatus;
      }
    }
  }
  const jsonStart = rawMessage.indexOf("{");
  if (jsonStart !== -1) {
    try {
      const parsed = JSON.parse(rawMessage.slice(jsonStart));
      if (parsed?.error) {
        if (status === null && typeof parsed.error.code === "number") {
          status = parsed.error.code;
        }
        if (typeof parsed.error.status === "string") {
          grpcStatus = parsed.error.status.toUpperCase();
        }
      }
    } catch {
    }
  }
  if (retryAfterMs === void 0) {
    retryAfterMs = parseGoogleRetryDelay(rawMessage);
  }
  const lower = rawMessage.toLowerCase();
  const networkCodes = [
    "econnrefused",
    "enotfound",
    "etimedout",
    "econnreset",
    "eai_again",
    "epipe",
    "socket hang up",
    "fetch failed",
    "und_err_connect_timeout",
    "und_err_headers_timeout",
    "network error",
    "networkerror"
  ];
  const causeCode = typeof err === "object" && err !== null && "cause" in err && typeof err.cause?.code === "string" ? err.cause.code.toLowerCase() : "";
  const directCode = typeof err === "object" && err !== null && "code" in err && typeof err.code === "string" ? err.code.toLowerCase() : "";
  const isNetwork = networkCodes.some(
    (token) => lower.includes(token) || causeCode.includes(token) || directCode.includes(token)
  );
  return {
    status,
    grpcStatus,
    message: rawMessage,
    retryAfterMs,
    isAbort: false,
    isNetwork
  };
}
function mapProviderError(err) {
  if (err instanceof AiServiceError) return err;
  const info = extractUpstreamErrorInfo(err);
  const lower = info.message.toLowerCase();
  const grpc = info.grpcStatus || "";
  if (info.status === 401 || grpc === "UNAUTHENTICATED" || lower.includes("api_key_invalid") || lower.includes("api key not valid") || lower.includes("invalid api key")) {
    return new AiServiceError(
      "AI configuration is missing or invalid.",
      422,
      "API_KEY_INVALID",
      { category: "API_KEY_INVALID", retryable: false }
    );
  }
  if (info.status === 403 || grpc === "PERMISSION_DENIED" || lower.includes("permission_denied") || lower.includes("caller does not have permission")) {
    return new AiServiceError(
      "AI configuration is missing or lacks permission for this Gemini model.",
      403,
      "PERMISSION_DENIED",
      { category: "PERMISSION_DENIED", retryable: false }
    );
  }
  if (info.status === 404 || grpc === "NOT_FOUND" || lower.includes("is not found for api version") || lower.includes("is not supported for generatecontent")) {
    return new AiServiceError(
      `Configured AI model (${PRISM_AI_MODEL}) is unavailable.`,
      404,
      "MODEL_UNAVAILABLE",
      { category: "MODEL_UNAVAILABLE", retryable: false }
    );
  }
  if (info.status === 400 && (lower.includes("token") || lower.includes("too large") || lower.includes("exceeds the maximum"))) {
    return new AiServiceError(
      "Conversation is too large. Please shorten your prompt or start a new chat.",
      413,
      "CONTEXT_TOO_LARGE",
      { category: "CONTEXT_TOO_LARGE", retryable: false }
    );
  }
  if (info.status === 400 || grpc === "INVALID_ARGUMENT") {
    return new AiServiceError(
      "The AI request could not be processed due to an invalid input format.",
      400,
      "INVALID_REQUEST",
      { category: "INVALID_REQUEST", retryable: false }
    );
  }
  if (info.status === 429 || grpc === "RESOURCE_EXHAUSTED" || lower.includes("resource_exhausted") || lower.includes("quota exceeded") || lower.includes("rate limit")) {
    return new AiServiceError(
      "Gemini API quota exceeded. Please wait a moment and retry.",
      429,
      "RATE_LIMITED",
      {
        category: "RATE_LIMITED",
        retryable: true,
        retryAfterMs: info.retryAfterMs
      }
    );
  }
  if (info.status === 408 || info.status === 504 || grpc === "DEADLINE_EXCEEDED" || lower.includes("deadline_exceeded") || lower.includes("timed out") || lower.includes("timeout")) {
    return new AiServiceError(
      "Request timed out. Please retry.",
      504,
      "AI_TIMEOUT",
      {
        category: "TIMEOUT",
        retryable: true,
        retryAfterMs: info.retryAfterMs
      }
    );
  }
  if (info.status === 500 || info.status === 502 || info.status === 503 || grpc === "UNAVAILABLE" || grpc === "INTERNAL" || info.isNetwork || lower.includes("high demand") || lower.includes("temporarily unavailable")) {
    return new AiServiceError(
      "AI service temporarily unavailable. Please retry.",
      503,
      "AI_UPSTREAM_UNAVAILABLE",
      {
        category: info.isNetwork ? "NETWORK_ERROR" : `UPSTREAM_${info.status ?? 503}`,
        retryable: true,
        retryAfterMs: info.retryAfterMs
      }
    );
  }
  return new AiServiceError(
    "AI service temporarily unavailable. Please retry.",
    503,
    "AI_UPSTREAM_ERROR",
    { category: "UNKNOWN_UPSTREAM_ERROR", retryable: false }
  );
}
function isSafetyOrPolicyFinishReason(reason) {
  if (typeof reason !== "string") return false;
  return reason === "SAFETY" || reason === "RECITATION" || reason === "PROHIBITED_CONTENT" || reason === "BLOCKLIST" || reason === "SPII" || reason === "IMAGE_SAFETY";
}
function computeRetryDelayMs(attemptIndex, retryAfterMs) {
  const exponential = BASE_RETRY_DELAY_MS * Math.pow(2, attemptIndex);
  const jitter = Math.floor(Math.random() * 350);
  const computed = Math.min(MAX_RETRY_DELAY_MS, exponential + jitter);
  if (typeof retryAfterMs === "number" && Number.isFinite(retryAfterMs) && retryAfterMs > 0) {
    return Math.min(8e3, Math.max(350, retryAfterMs));
  }
  return computed;
}
async function sleepWithAbort(ms, signal) {
  if (ms <= 0) return;
  if (signal?.aborted) {
    throw new DOMException("Aborted", "AbortError");
  }
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException("Aborted", "AbortError"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}
function createAttemptSignal(callerSignal, timeoutMs) {
  const controller = new AbortController();
  let timedOut = false;
  const onCallerAbort = () => {
    controller.abort(callerSignal?.reason);
  };
  if (callerSignal) {
    if (callerSignal.aborted) {
      controller.abort(callerSignal.reason);
    } else {
      callerSignal.addEventListener("abort", onCallerAbort, { once: true });
    }
  }
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new Error("Attempt timed out"));
  }, timeoutMs);
  timer.unref?.();
  return {
    signal: controller.signal,
    didTimeout: () => timedOut,
    cleanup: () => {
      clearTimeout(timer);
      callerSignal?.removeEventListener("abort", onCallerAbort);
    }
  };
}
async function generatePrismReply(params) {
  const requestId = params.requestId || createAiRequestId();
  const endpoint = params.endpoint || "/api/ai/chat";
  const startedAt = Date.now();
  const speed = params.speed ?? "fast";
  let retryAttempts = 0;
  try {
    const { ai, ThinkingLevel } = await getGenAiClient();
    const { contents, systemInstruction } = prepareConversationContents({
      history: params.history,
      prompt: params.prompt,
      attachments: params.attachments,
      mode: params.mode,
      projectContext: params.projectContext
    });
    const perAttemptBudget = speed === "deep" ? DEEP_ATTEMPT_TIMEOUT_MS : FAST_ATTEMPT_TIMEOUT_MS;
    for (let attempt = 0; attempt <= MAX_RETRIES; attempt += 1) {
      if (params.signal?.aborted) {
        throw new DOMException("Aborted", "AbortError");
      }
      const elapsed = Date.now() - startedAt;
      const remainingBudget = MAX_TOTAL_REQUEST_BUDGET_MS - elapsed;
      if (remainingBudget < 2500) {
        throw new AiServiceError("Request timed out. Please retry.", 504, "AI_TIMEOUT", {
          category: "TIMEOUT",
          retryable: false
        });
      }
      const attemptSignal = createAttemptSignal(
        params.signal,
        Math.min(perAttemptBudget, remainingBudget)
      );
      try {
        const useThinking = speed === "deep" && attempt < MAX_RETRIES;
        const response = await ai.models.generateContent({
          model: PRISM_AI_MODEL,
          contents,
          config: {
            systemInstruction,
            abortSignal: attemptSignal.signal,
            ...useThinking ? { thinkingConfig: { thinkingLevel: ThinkingLevel.MEDIUM } } : {}
          }
        });
        attemptSignal.cleanup();
        const finishReason = response.candidates?.[0]?.finishReason;
        const text2 = typeof response.text === "string" ? response.text.trim() : "";
        if (!text2) {
          if (isSafetyOrPolicyFinishReason(finishReason)) {
            throw new AiServiceError(
              "PRISM AI could not respond to that prompt because it triggered a safety or content policy filter.",
              422,
              "CONTENT_BLOCKED",
              { category: "CONTENT_BLOCKED", retryable: false }
            );
          }
          throw new AiServiceError(
            "AI returned an invalid response. Please retry.",
            502,
            "INVALID_AI_RESPONSE",
            { category: "EMPTY_RESPONSE", retryable: true }
          );
        }
        const durationMs = Date.now() - startedAt;
        recordRuntimeHealthHint("connected", `Connected to ${PRISM_AI_MODEL}`, void 0, durationMs);
        logAiDiagnostic({
          requestId,
          timestamp: (/* @__PURE__ */ new Date()).toISOString(),
          endpoint,
          model: PRISM_AI_MODEL,
          durationMs,
          httpStatus: 200,
          retryAttempts,
          errorCategory: null,
          responseReceived: true
        });
        return {
          text: text2,
          model: PRISM_AI_MODEL,
          durationMs,
          retryAttempts,
          requestId
        };
      } catch (err) {
        attemptSignal.cleanup();
        if (params.signal?.aborted) {
          throw new DOMException("Aborted", "AbortError");
        }
        const mapped = attemptSignal.didTimeout() ? new AiServiceError("Request timed out. Please retry.", 504, "AI_TIMEOUT", {
          category: "TIMEOUT",
          retryable: true
        }) : mapProviderError(err);
        const canRetry = mapped.retryable && attempt < MAX_RETRIES;
        if (canRetry) {
          const delayMs = computeRetryDelayMs(attempt, mapped.retryAfterMs);
          const budgetLeftAfterDelay = MAX_TOTAL_REQUEST_BUDGET_MS - (Date.now() - startedAt) - delayMs;
          if (budgetLeftAfterDelay >= 4e3) {
            retryAttempts += 1;
            await sleepWithAbort(delayMs, params.signal);
            continue;
          }
        }
        throw mapped;
      }
    }
    throw new AiServiceError(
      "AI service temporarily unavailable. Please retry.",
      503,
      "AI_UPSTREAM_UNAVAILABLE",
      { category: "RETRY_EXHAUSTED", retryable: false }
    );
  } catch (err) {
    const durationMs = Date.now() - startedAt;
    if (err instanceof DOMException && err.name === "AbortError") {
      logAiDiagnostic({
        requestId,
        timestamp: (/* @__PURE__ */ new Date()).toISOString(),
        endpoint,
        model: PRISM_AI_MODEL,
        durationMs,
        httpStatus: 499,
        retryAttempts,
        errorCategory: "CLIENT_ABORTED",
        responseReceived: false
      });
      throw err;
    }
    const mapped = mapProviderError(err);
    const isConfigErr = mapped.code === "MISSING_API_KEY" || mapped.code === "API_KEY_INVALID" || mapped.code === "PERMISSION_DENIED" || mapped.code === "MODEL_UNAVAILABLE";
    if (isConfigErr) {
      recordRuntimeHealthHint("configuration_error", mapped.message, mapped.code);
    } else if (mapped.retryable || mapped.status >= 500 || mapped.status === 429) {
      recordRuntimeHealthHint("temporarily_unavailable", mapped.message, mapped.code);
    }
    logAiDiagnostic({
      requestId,
      timestamp: (/* @__PURE__ */ new Date()).toISOString(),
      endpoint,
      model: PRISM_AI_MODEL,
      durationMs,
      httpStatus: mapped.status,
      retryAttempts,
      errorCategory: mapped.category,
      responseReceived: false
    });
    throw mapped;
  }
}
async function nextStreamChunkWithTimeout(iterator, timeoutMs, signal) {
  let timer;
  let onAbort;
  const guardPromise = new Promise((_, reject) => {
    timer = setTimeout(() => {
      reject(
        new AiServiceError("Request timed out. Please retry.", 504, "AI_TIMEOUT", {
          category: "STREAM_TIMEOUT",
          retryable: true
        })
      );
    }, timeoutMs);
    timer.unref?.();
    if (signal) {
      if (signal.aborted) {
        reject(new DOMException("Aborted", "AbortError"));
        return;
      }
      onAbort = () => reject(new DOMException("Aborted", "AbortError"));
      signal.addEventListener("abort", onAbort, { once: true });
    }
  });
  try {
    return await Promise.race([iterator.next(), guardPromise]);
  } finally {
    if (timer) clearTimeout(timer);
    if (signal && onAbort) signal.removeEventListener("abort", onAbort);
  }
}
async function streamPrismReply(params) {
  const requestId = params.requestId || createAiRequestId();
  const endpoint = params.endpoint || "/api/ai/chat/stream";
  const startedAt = Date.now();
  const speed = params.speed ?? "fast";
  const steps = [];
  let retryAttempts = 0;
  const emitStep = (step) => {
    const existingIdx = steps.findIndex((s) => s.id === step.id);
    if (existingIdx >= 0) {
      steps[existingIdx] = step;
    } else {
      steps.push(step);
    }
    params.onEvent({ type: "step", step });
  };
  try {
    const { ai, ThinkingLevel } = await getGenAiClient();
    const prepStart = Date.now();
    const { contents, systemInstruction, includedHistoryCount, truncatedHistory } = prepareConversationContents({
      history: params.history,
      prompt: params.prompt,
      attachments: params.attachments,
      mode: params.mode,
      projectContext: params.projectContext,
      voiceMode: params.voiceMode
    });
    const modeLabel = params.mode === "code" ? "Code mode" : params.mode === "writing" ? "Writing mode" : params.mode === "analyze" ? "Analyze mode" : params.voiceMode ? "Voice conversation" : "General assistant";
    const contextParts = [modeLabel];
    if (includedHistoryCount > 0) {
      contextParts.push(
        `${includedHistoryCount} prior ${includedHistoryCount === 1 ? "message" : "messages"}${truncatedHistory ? " (trimmed to fit)" : ""}`
      );
    }
    if (params.projectContext) {
      contextParts.push(`Project: ${params.projectContext.name}`);
    }
    if (params.attachments.length > 0) {
      contextParts.push(
        `${params.attachments.length} ${params.attachments.length === 1 ? "file" : "files"}`
      );
    }
    emitStep({
      id: "prepare",
      label: "Prepared prompt & context",
      detail: contextParts.join(" \xB7 "),
      status: "done",
      durationMs: Math.max(1, Date.now() - prepStart)
    });
    const isDeep = speed === "deep";
    const perAttemptBudget = isDeep ? DEEP_ATTEMPT_TIMEOUT_MS : FAST_ATTEMPT_TIMEOUT_MS;
    let fullText = "";
    let fullThoughts = "";
    let firstTextReceived = false;
    let emittedAnyOutput = false;
    let streamStart = 0;
    let aborted = false;
    for (let attempt = 0; attempt <= MAX_RETRIES; attempt += 1) {
      if (params.signal?.aborted) {
        aborted = true;
        break;
      }
      const elapsed = Date.now() - startedAt;
      const remainingBudget = MAX_TOTAL_REQUEST_BUDGET_MS - elapsed;
      if (remainingBudget < 2500) {
        throw new AiServiceError("Request timed out. Please retry.", 504, "AI_TIMEOUT", {
          category: "TIMEOUT",
          retryable: false
        });
      }
      const thinkStart = Date.now();
      emitStep({
        id: "reason",
        label: attempt === 0 ? isDeep ? "Reasoning deeply with Gemini" : "Analyzing with Gemini Fast" : `Retrying Gemini connection (attempt ${attempt + 1}/${MAX_RETRIES + 1})`,
        detail: isDeep ? "Balanced thinking depth" : "Low-latency instant path",
        status: "running"
      });
      const attemptSignal = createAttemptSignal(
        params.signal,
        Math.min(perAttemptBudget + STREAM_CHUNK_IDLE_TIMEOUT_MS, remainingBudget)
      );
      let lastFinishReason;
      try {
        const useThinking = isDeep && attempt < MAX_RETRIES;
        const stream = await ai.models.generateContentStream({
          model: PRISM_AI_MODEL,
          contents,
          config: {
            systemInstruction,
            abortSignal: attemptSignal.signal,
            ...useThinking ? {
              thinkingConfig: {
                thinkingLevel: ThinkingLevel.MEDIUM,
                includeThoughts: true
              }
            } : {}
          }
        });
        const iterator = stream[Symbol.asyncIterator]();
        while (true) {
          const totalRemaining = MAX_TOTAL_REQUEST_BUDGET_MS - (Date.now() - startedAt);
          if (totalRemaining <= 500) {
            throw new AiServiceError("Request timed out. Please retry.", 504, "AI_TIMEOUT", {
              category: "TIMEOUT",
              retryable: false
            });
          }
          const chunkTimeout = Math.min(
            firstTextReceived ? STREAM_CHUNK_IDLE_TIMEOUT_MS : perAttemptBudget,
            totalRemaining
          );
          const step = await nextStreamChunkWithTimeout(iterator, chunkTimeout, attemptSignal.signal);
          if (step.done) break;
          const chunk = step.value;
          const candidate = chunk.candidates?.[0];
          if (candidate?.finishReason) {
            lastFinishReason = candidate.finishReason;
          }
          const parts = candidate?.content?.parts;
          if (Array.isArray(parts) && parts.length > 0) {
            for (const part of parts) {
              const partText = typeof part.text === "string" ? part.text : "";
              if (!partText) continue;
              if (part.thought) {
                emittedAnyOutput = true;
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
                emittedAnyOutput = true;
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
            emittedAnyOutput = true;
            fullText += chunk.text;
            params.onEvent({ type: "delta", text: chunk.text });
          }
        }
        attemptSignal.cleanup();
        const trimmedText = fullText.trim();
        if (!trimmedText && !aborted) {
          if (isSafetyOrPolicyFinishReason(lastFinishReason)) {
            throw new AiServiceError(
              "PRISM AI could not respond to that prompt because it triggered a safety or content policy filter.",
              422,
              "CONTENT_BLOCKED",
              { category: "CONTENT_BLOCKED", retryable: false }
            );
          }
          if (!firstTextReceived && attempt < MAX_RETRIES) {
            retryAttempts += 1;
            const delayMs = computeRetryDelayMs(attempt);
            await sleepWithAbort(delayMs, params.signal);
            continue;
          }
          throw new AiServiceError(
            "AI returned an invalid response. Please retry.",
            502,
            "INVALID_AI_RESPONSE",
            { category: "EMPTY_RESPONSE", retryable: false }
          );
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
            detail: `${Math.max(1, trimmedText.split(/\s+/).length)} words`,
            status: "done",
            durationMs: Math.max(1, Date.now() - streamStart)
          });
        }
        recordRuntimeHealthHint("connected", `Connected to ${PRISM_AI_MODEL}`, void 0, totalMs);
        logAiDiagnostic({
          requestId,
          timestamp: (/* @__PURE__ */ new Date()).toISOString(),
          endpoint,
          model: PRISM_AI_MODEL,
          durationMs: totalMs,
          httpStatus: 200,
          retryAttempts,
          errorCategory: aborted ? "CLIENT_ABORTED" : null,
          responseReceived: trimmedText.length > 0
        });
        return {
          text: trimmedText,
          thoughts: fullThoughts.trim(),
          model: PRISM_AI_MODEL,
          processSteps: steps,
          durationMs: totalMs,
          aborted,
          retryAttempts,
          requestId
        };
      } catch (err) {
        attemptSignal.cleanup();
        if (params.signal?.aborted) {
          aborted = true;
          const totalMs = Date.now() - startedAt;
          if (firstTextReceived) {
            emitStep({
              id: "generate",
              label: "Response stopped",
              status: "done",
              durationMs: Math.max(1, Date.now() - streamStart)
            });
          }
          logAiDiagnostic({
            requestId,
            timestamp: (/* @__PURE__ */ new Date()).toISOString(),
            endpoint,
            model: PRISM_AI_MODEL,
            durationMs: totalMs,
            httpStatus: 499,
            retryAttempts,
            errorCategory: "CLIENT_ABORTED",
            responseReceived: fullText.trim().length > 0
          });
          return {
            text: fullText.trim(),
            thoughts: fullThoughts.trim(),
            model: PRISM_AI_MODEL,
            processSteps: steps,
            durationMs: totalMs,
            aborted: true,
            retryAttempts,
            requestId
          };
        }
        const mapped = attemptSignal.didTimeout() ? new AiServiceError("Request timed out. Please retry.", 504, "AI_TIMEOUT", {
          category: "TIMEOUT",
          retryable: true
        }) : mapProviderError(err);
        const canRetry = !emittedAnyOutput && mapped.retryable && attempt < MAX_RETRIES;
        if (canRetry) {
          const delayMs = computeRetryDelayMs(attempt, mapped.retryAfterMs);
          const budgetLeft = MAX_TOTAL_REQUEST_BUDGET_MS - (Date.now() - startedAt) - delayMs;
          if (budgetLeft >= 4e3) {
            retryAttempts += 1;
            await sleepWithAbort(delayMs, params.signal);
            continue;
          }
        }
        throw mapped;
      }
    }
    throw new AiServiceError(
      "AI service temporarily unavailable. Please retry.",
      503,
      "AI_UPSTREAM_UNAVAILABLE",
      { category: "RETRY_EXHAUSTED", retryable: false }
    );
  } catch (err) {
    const durationMs = Date.now() - startedAt;
    const mapped = mapProviderError(err);
    const isConfigErr = mapped.code === "MISSING_API_KEY" || mapped.code === "API_KEY_INVALID" || mapped.code === "PERMISSION_DENIED" || mapped.code === "MODEL_UNAVAILABLE";
    if (isConfigErr) {
      recordRuntimeHealthHint("configuration_error", mapped.message, mapped.code);
    } else if (mapped.retryable || mapped.status >= 500 || mapped.status === 429) {
      recordRuntimeHealthHint("temporarily_unavailable", mapped.message, mapped.code);
    }
    logAiDiagnostic({
      requestId,
      timestamp: (/* @__PURE__ */ new Date()).toISOString(),
      endpoint,
      model: PRISM_AI_MODEL,
      durationMs,
      httpStatus: mapped.status,
      retryAttempts,
      errorCategory: mapped.category,
      responseReceived: false
    });
    throw mapped;
  }
}
var AiServiceError, PRISM_AI_MODEL, MAX_TOTAL_REQUEST_BUDGET_MS, FAST_ATTEMPT_TIMEOUT_MS, DEEP_ATTEMPT_TIMEOUT_MS, STREAM_CHUNK_IDLE_TIMEOUT_MS, HEALTH_CHECK_TIMEOUT_MS, HEALTH_CACHE_TTL_MS, HEALTH_UNAVAILABLE_TTL_MS, HEALTH_FORCE_COOLDOWN_MS, MAX_RETRIES, BASE_RETRY_DELAY_MS, MAX_RETRY_DELAY_MS, MAX_HISTORY_TURNS, MAX_HISTORY_CHARS, MAX_TOTAL_PAYLOAD_CHARS, MODE_INSTRUCTIONS, VOICE_ADDENDUM, cachedClient, cachedHealthReport, inFlightHealthCheck;
var init_aiService = __esm({
  "server/aiService.ts"() {
    AiServiceError = class extends Error {
      constructor(message, status, code, options) {
        super(message);
        this.name = "AiServiceError";
        this.status = status;
        this.code = code;
        this.category = options?.category || code;
        this.retryable = Boolean(options?.retryable);
        this.retryAfterMs = options?.retryAfterMs;
      }
    };
    PRISM_AI_MODEL = "gemini-3.5-flash-lite";
    MAX_TOTAL_REQUEST_BUDGET_MS = 52e3;
    FAST_ATTEMPT_TIMEOUT_MS = 22e3;
    DEEP_ATTEMPT_TIMEOUT_MS = 32e3;
    STREAM_CHUNK_IDLE_TIMEOUT_MS = 24e3;
    HEALTH_CHECK_TIMEOUT_MS = 7e3;
    HEALTH_CACHE_TTL_MS = 6e4;
    HEALTH_UNAVAILABLE_TTL_MS = 2e4;
    HEALTH_FORCE_COOLDOWN_MS = 1e4;
    MAX_RETRIES = 4;
    BASE_RETRY_DELAY_MS = 550;
    MAX_RETRY_DELAY_MS = 4500;
    MAX_HISTORY_TURNS = 24;
    MAX_HISTORY_CHARS = 64e3;
    MAX_TOTAL_PAYLOAD_CHARS = 165e3;
    MODE_INSTRUCTIONS = {
      general: "You are PRISM AI, a clear, sharp, and fast assistant. Give direct, well-structured answers using clean Markdown formatting when helpful.",
      code: "You are PRISM AI in Code mode. Provide accurate, production-ready code with concise explanations, edge-case awareness, and properly labeled Markdown code fences.",
      writing: "You are PRISM AI in Writing mode. Produce crisp, natural, audience-appropriate prose, outlines, or edits with strong clarity and flow.",
      analyze: "You are PRISM AI in Analyze mode. Break down complex questions, documents, or data into clear insights, key trade-offs, and actionable next steps."
    };
    VOICE_ADDENDUM = "\n\nVoice conversation mode is active: reply naturally, warmly, and concisely in 2 to 4 crisp spoken sentences unless the user explicitly asks for a long explanation. Avoid markdown tables, raw URLs, or code fences unless requested.";
    cachedClient = null;
    cachedHealthReport = null;
    inFlightHealthCheck = null;
  }
});

// server/workspaceStore.ts
import crypto3 from "node:crypto";
import fs2 from "node:fs";
import path2 from "node:path";
function getStore2() {
  if (!globalRef2.__prismWorkspaceStore) {
    globalRef2.__prismWorkspaceStore = {
      projectsById: /* @__PURE__ */ new Map(),
      conversationsById: /* @__PURE__ */ new Map(),
      savedById: /* @__PURE__ */ new Map(),
      prefsByUserId: /* @__PURE__ */ new Map(),
      codeReviewsById: /* @__PURE__ */ new Map(),
      initialized: false,
      lastKvSyncAt: 0
    };
  }
  const store = globalRef2.__prismWorkspaceStore;
  if (!store.codeReviewsById) {
    store.codeReviewsById = /* @__PURE__ */ new Map();
  }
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
    })),
    codeReviews: Array.from(store.codeReviewsById.values())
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
  if (Array.isArray(parsed.codeReviews)) {
    for (const rev of parsed.codeReviews) {
      if (rev?.scanId && rev?.userId) {
        store.codeReviewsById.set(rev.scanId, rev);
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
    const tmpFile = `${resolvedDb}.${crypto3.randomBytes(6).toString("hex")}.tmp`;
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
    id: `prj_${crypto3.randomBytes(8).toString("hex")}`,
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
    const safeConversationId = params.conversationId && /^cnv_[a-f0-9]{12,32}$/i.test(params.conversationId) ? params.conversationId : `cnv_${crypto3.randomBytes(8).toString("hex")}`;
    const rehydratedMessages = Array.isArray(params.priorMessages) ? params.priorMessages.slice(-24).map((turn, idx) => ({
      id: `msg_prev_${idx}_${crypto3.randomBytes(3).toString("hex")}`,
      role: turn.role,
      content: turn.content,
      createdAt: now
    })) : [];
    conversation = {
      id: safeConversationId,
      userId: params.userId,
      title: params.conversationTitle && params.conversationTitle.trim().slice(0, 80) || buildConversationTitle(rehydratedMessages[0]?.content || params.userPrompt),
      projectId: params.projectId ?? null,
      mode: params.mode,
      messages: rehydratedMessages,
      createdAt: now,
      updatedAt: now
    };
    store.conversationsById.set(conversation.id, conversation);
  } else {
    conversation.mode = params.mode;
    if (params.projectId !== void 0) {
      conversation.projectId = params.projectId;
    }
    if (params.replaceFromMessageId) {
      const cutIdx = conversation.messages.findIndex((m) => m.id === params.replaceFromMessageId);
      if (cutIdx >= 0) {
        conversation.messages = conversation.messages.slice(0, cutIdx);
      }
    }
  }
  const userMessage = {
    id: `msg_${crypto3.randomBytes(6).toString("hex")}`,
    role: "user",
    content: params.userPrompt,
    createdAt: now,
    ...params.attachmentNames && params.attachmentNames.length > 0 ? { attachmentNames: params.attachmentNames } : {}
  };
  const assistantMessage = {
    id: `msg_${crypto3.randomBytes(6).toString("hex")}`,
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
    id: `sav_${crypto3.randomBytes(8).toString("hex")}`,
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
function listUserCodeReviews(userId) {
  const store = getStore2();
  return Array.from(store.codeReviewsById.values()).filter((r) => r.userId === userId).sort((a, b) => (Date.parse(b.analyzedAt) || 0) - (Date.parse(a.analyzedAt) || 0));
}
async function saveUserCodeReview(userId, review) {
  const store = getStore2();
  const existing = listUserCodeReviews(userId);
  if (existing.length >= MAX_REVIEWS_PER_USER) {
    const oldest = existing[existing.length - 1];
    if (oldest) store.codeReviewsById.delete(oldest.scanId);
  }
  const record = {
    ...review,
    userId,
    sourceLabel: review.sourceLabel.slice(0, 120),
    ...review.aiSummary ? { aiSummary: review.aiSummary.slice(0, 1200) } : {}
  };
  store.codeReviewsById.set(record.scanId, record);
  await flushWorkspaceStore();
  return record;
}
async function deleteUserCodeReview(userId, scanId) {
  const store = getStore2();
  const record = store.codeReviewsById.get(scanId);
  if (!record || record.userId !== userId) return false;
  store.codeReviewsById.delete(scanId);
  await flushWorkspaceStore();
  return true;
}
var KV_WORKSPACE_KEY, isVercel2, DATA_DIR2, DB_FILE2, MAX_PROJECTS_PER_USER, MAX_CONVERSATIONS_PER_USER, MAX_MESSAGES_PER_CONVERSATION, MAX_SAVED_PER_USER, MAX_REVIEWS_PER_USER, globalRef2;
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
    MAX_REVIEWS_PER_USER = 25;
    globalRef2 = globalThis;
  }
});

// server/aiProviders.ts
function hasValidEnvToken(name) {
  const val = process.env[name];
  if (typeof val !== "string") return null;
  const trimmed = val.trim();
  if (!trimmed || trimmed.length < 10) return null;
  return trimmed;
}
async function getAllAiProviderStatuses(forceGeminiCheck = false) {
  const geminiHealth = await checkAiHealth({ force: forceGeminiCheck });
  const groqKey = hasValidEnvToken("GROQ_API_KEY");
  const openRouterKey = hasValidEnvToken("OPENROUTER_API_KEY");
  const cfToken = hasValidEnvToken("CLOUDFLARE_API_TOKEN");
  const cfAccount = hasValidEnvToken("CLOUDFLARE_ACCOUNT_ID");
  return [
    {
      id: "gemini",
      label: "Google Gemini",
      model: PRISM_AI_MODEL,
      configured: geminiHealth.configured,
      status: geminiHealth.state === "connecting" ? "ready" : geminiHealth.state,
      message: geminiHealth.message,
      ...typeof geminiHealth.latencyMs === "number" ? { latencyMs: geminiHealth.latencyMs } : {}
    },
    {
      id: "groq",
      label: "Groq",
      model: GROQ_MODEL,
      configured: Boolean(groqKey),
      status: groqKey ? "ready" : "not_configured",
      message: groqKey ? `Ready (${GROQ_MODEL})` : "Add GROQ_API_KEY on server to enable Groq."
    },
    {
      id: "openrouter",
      label: "OpenRouter",
      model: OPENROUTER_MODEL,
      configured: Boolean(openRouterKey),
      status: openRouterKey ? "ready" : "not_configured",
      message: openRouterKey ? `Ready (${OPENROUTER_MODEL})` : "Add OPENROUTER_API_KEY on server to enable OpenRouter."
    },
    {
      id: "cloudflare",
      label: "Cloudflare Workers AI",
      model: CLOUDFLARE_MODEL,
      configured: Boolean(cfToken && cfAccount),
      status: cfToken && cfAccount ? "ready" : "not_configured",
      message: cfToken && cfAccount ? `Ready (${CLOUDFLARE_MODEL})` : "Add CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID on server to enable Cloudflare AI."
    }
  ];
}
async function callOpenAiCompatibleProvider(params) {
  const startedAt = Date.now();
  const controller = new AbortController();
  const onCallerAbort = () => controller.abort();
  params.signal?.addEventListener("abort", onCallerAbort, { once: true });
  const timer = setTimeout(() => controller.abort(new Error("Provider timeout")), PROVIDER_TIMEOUT_MS);
  timer.unref?.();
  try {
    const messages2 = [
      { role: "system", content: params.systemPrompt },
      ...params.history.slice(-10).map((m) => ({
        role: m.role,
        content: m.content.slice(0, 6e3)
      })),
      { role: "user", content: params.userPrompt }
    ];
    const resp = await fetch(params.endpoint, {
      method: "POST",
      signal: controller.signal,
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${params.apiKey}`,
        ...params.extraHeaders || {}
      },
      body: JSON.stringify({
        model: params.model,
        messages: messages2,
        temperature: 0.25,
        max_tokens: 1400
      })
    });
    const durationMs = Date.now() - startedAt;
    if (!resp.ok) {
      const errText = await resp.text().catch(() => "");
      const cleanErr = resp.status === 401 || resp.status === 403 ? `${params.label} API key is invalid or unauthorized.` : resp.status === 429 ? `${params.label} rate limit exceeded. Please wait and retry.` : `${params.label} returned HTTP ${resp.status}${errText ? "." : "."}`;
      return {
        providerId: params.providerId,
        label: params.label,
        model: params.model,
        configured: true,
        status: "failed",
        error: cleanErr,
        durationMs
      };
    }
    const data = await resp.json();
    const text2 = data.choices?.[0]?.message?.content?.trim() || "";
    if (!text2) {
      return {
        providerId: params.providerId,
        label: params.label,
        model: params.model,
        configured: true,
        status: "failed",
        error: `${params.label} returned an empty response.`,
        durationMs
      };
    }
    return {
      providerId: params.providerId,
      label: params.label,
      model: params.model,
      configured: true,
      status: "completed",
      text: text2,
      durationMs
    };
  } catch (err) {
    return {
      providerId: params.providerId,
      label: params.label,
      model: params.model,
      configured: true,
      status: "failed",
      error: err instanceof Error && err.name === "AbortError" ? `${params.label} request timed out.` : `${params.label} service temporarily unavailable.`,
      durationMs: Date.now() - startedAt
    };
  } finally {
    clearTimeout(timer);
    params.signal?.removeEventListener("abort", onCallerAbort);
  }
}
async function callCloudflareProvider(params) {
  const startedAt = Date.now();
  const controller = new AbortController();
  const onCallerAbort = () => controller.abort();
  params.signal?.addEventListener("abort", onCallerAbort, { once: true });
  const timer = setTimeout(() => controller.abort(new Error("Cloudflare timeout")), PROVIDER_TIMEOUT_MS);
  timer.unref?.();
  try {
    const messages2 = [
      { role: "system", content: params.systemPrompt },
      ...params.history.slice(-8).map((m) => ({
        role: m.role,
        content: m.content.slice(0, 4e3)
      })),
      { role: "user", content: params.userPrompt }
    ];
    const resp = await fetch(
      `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(params.accountId)}/ai/run/${CLOUDFLARE_MODEL}`,
      {
        method: "POST",
        signal: controller.signal,
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${params.apiToken}`
        },
        body: JSON.stringify({ messages: messages2 })
      }
    );
    const durationMs = Date.now() - startedAt;
    if (!resp.ok) {
      return {
        providerId: "cloudflare",
        label: "Cloudflare Workers AI",
        model: CLOUDFLARE_MODEL,
        configured: true,
        status: "failed",
        error: resp.status === 401 || resp.status === 403 ? "Cloudflare API token is invalid or lacks Workers AI permission." : `Cloudflare Workers AI returned HTTP ${resp.status}.`,
        durationMs
      };
    }
    const data = await resp.json();
    const text2 = data.result?.response?.trim() || "";
    if (!text2) {
      return {
        providerId: "cloudflare",
        label: "Cloudflare Workers AI",
        model: CLOUDFLARE_MODEL,
        configured: true,
        status: "failed",
        error: "Cloudflare Workers AI returned an empty response.",
        durationMs
      };
    }
    return {
      providerId: "cloudflare",
      label: "Cloudflare Workers AI",
      model: CLOUDFLARE_MODEL,
      configured: true,
      status: "completed",
      text: text2,
      durationMs
    };
  } catch (err) {
    return {
      providerId: "cloudflare",
      label: "Cloudflare Workers AI",
      model: CLOUDFLARE_MODEL,
      configured: true,
      status: "failed",
      error: err instanceof Error && err.name === "AbortError" ? "Cloudflare Workers AI request timed out." : "Cloudflare Workers AI temporarily unavailable.",
      durationMs: Date.now() - startedAt
    };
  } finally {
    clearTimeout(timer);
    params.signal?.removeEventListener("abort", onCallerAbort);
  }
}
async function orchestrateAiProviders(params) {
  const startedAt = Date.now();
  const requestId = createAiRequestId();
  const geminiKey = getConfiguredApiKey();
  const groqKey = hasValidEnvToken("GROQ_API_KEY");
  const openRouterKey = hasValidEnvToken("OPENROUTER_API_KEY");
  const cfToken = hasValidEnvToken("CLOUDFLARE_API_TOKEN");
  const cfAccount = hasValidEnvToken("CLOUDFLARE_ACCOUNT_ID");
  const runGemini = async () => {
    const pStart = Date.now();
    if (!geminiKey) {
      return {
        providerId: "gemini",
        label: "Google Gemini",
        model: PRISM_AI_MODEL,
        configured: false,
        status: "not_configured",
        error: "GEMINI_API_KEY is not configured.",
        durationMs: 0
      };
    }
    try {
      const reply = await generatePrismReply({
        prompt: `${params.systemPrompt}

User request:
${params.prompt}`,
        mode: "code",
        speed: "fast",
        history: params.history,
        attachments: [],
        signal: params.signal,
        requestId: `${requestId}_gem`,
        endpoint: "/api/ai/providers/orchestrate"
      });
      return {
        providerId: "gemini",
        label: "Google Gemini",
        model: PRISM_AI_MODEL,
        configured: true,
        status: "completed",
        text: reply.text,
        durationMs: reply.durationMs
      };
    } catch (err) {
      return {
        providerId: "gemini",
        label: "Google Gemini",
        model: PRISM_AI_MODEL,
        configured: true,
        status: "failed",
        error: err instanceof Error ? err.message : "Google Gemini request failed.",
        durationMs: Date.now() - pStart
      };
    }
  };
  const runGroq = async () => {
    if (!groqKey) {
      return {
        providerId: "groq",
        label: "Groq",
        model: GROQ_MODEL,
        configured: false,
        status: "not_configured",
        error: "Add GROQ_API_KEY on server to enable Groq.",
        durationMs: 0
      };
    }
    return callOpenAiCompatibleProvider({
      providerId: "groq",
      label: "Groq",
      endpoint: "https://api.groq.com/openai/v1/chat/completions",
      apiKey: groqKey,
      model: GROQ_MODEL,
      systemPrompt: params.systemPrompt,
      userPrompt: params.prompt,
      history: params.history,
      signal: params.signal
    });
  };
  const runOpenRouter = async () => {
    if (!openRouterKey) {
      return {
        providerId: "openrouter",
        label: "OpenRouter",
        model: OPENROUTER_MODEL,
        configured: false,
        status: "not_configured",
        error: "Add OPENROUTER_API_KEY on server to enable OpenRouter.",
        durationMs: 0
      };
    }
    return callOpenAiCompatibleProvider({
      providerId: "openrouter",
      label: "OpenRouter",
      endpoint: "https://openrouter.ai/api/v1/chat/completions",
      apiKey: openRouterKey,
      model: OPENROUTER_MODEL,
      systemPrompt: params.systemPrompt,
      userPrompt: params.prompt,
      history: params.history,
      extraHeaders: {
        "X-Title": "PRISM AI Workspace"
      },
      signal: params.signal
    });
  };
  const runCloudflare = async () => {
    if (!cfToken || !cfAccount) {
      return {
        providerId: "cloudflare",
        label: "Cloudflare Workers AI",
        model: CLOUDFLARE_MODEL,
        configured: false,
        status: "not_configured",
        error: "Add CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID on server to enable Cloudflare AI.",
        durationMs: 0
      };
    }
    return callCloudflareProvider({
      accountId: cfAccount,
      apiToken: cfToken,
      systemPrompt: params.systemPrompt,
      userPrompt: params.prompt,
      history: params.history,
      signal: params.signal
    });
  };
  let results = [];
  if (params.mode === "all") {
    results = await Promise.all([runGemini(), runGroq(), runOpenRouter(), runCloudflare()]);
  } else if (params.mode === "gemini") {
    results = [await runGemini()];
  } else if (params.mode === "groq") {
    results = [await runGroq()];
  } else if (params.mode === "openrouter") {
    results = [await runOpenRouter()];
  } else {
    results = [await runCloudflare()];
  }
  const completed = results.filter((r) => r.status === "completed" && r.text);
  if (completed.length === 0) {
    const firstErr = results.find((r) => r.status === "failed")?.error || results[0]?.error;
    const anyConfigured = results.some((r) => r.configured);
    throw new AiServiceError(
      firstErr || "No configured AI provider could complete this request.",
      anyConfigured ? 503 : 422,
      anyConfigured ? "AI_UPSTREAM_UNAVAILABLE" : "MISSING_API_KEY",
      { retryable: anyConfigured }
    );
  }
  let consolidatedText = completed[0].text;
  if (params.mode === "all" && completed.length > 1 && geminiKey) {
    try {
      const synthesisPrompt = `Consolidate the insights from ${completed.length} AI models answering the same engineering prompt into one clear, accurate, non-redundant answer.

Original request:
${params.prompt.slice(0, 3e3)}

${completed.map((c) => `### ${c.label} (${c.model}):
${c.text.slice(0, 3500)}`).join("\n\n")}`;
      const synth = await generatePrismReply({
        prompt: synthesisPrompt,
        mode: "analyze",
        speed: "fast",
        history: [],
        attachments: [],
        signal: params.signal,
        requestId: `${requestId}_synth`,
        endpoint: "/api/ai/providers/orchestrate"
      });
      if (synth.text.trim()) {
        consolidatedText = synth.text.trim();
      }
    } catch {
    }
  }
  const durationMs = Date.now() - startedAt;
  logAiDiagnostic({
    requestId,
    timestamp: (/* @__PURE__ */ new Date()).toISOString(),
    endpoint: "/api/ai/providers/orchestrate",
    model: params.mode === "all" ? `all(${completed.map((c) => c.providerId).join(",")})` : completed[0].model,
    durationMs,
    httpStatus: 200,
    retryAttempts: 0,
    errorCategory: null,
    responseReceived: true
  });
  return {
    mode: params.mode,
    consolidatedText,
    providers: results,
    durationMs,
    requestId
  };
}
var PROVIDER_TIMEOUT_MS, GROQ_MODEL, OPENROUTER_MODEL, CLOUDFLARE_MODEL;
var init_aiProviders = __esm({
  "server/aiProviders.ts"() {
    init_aiService();
    PROVIDER_TIMEOUT_MS = 22e3;
    GROQ_MODEL = "llama-3.3-70b-versatile";
    OPENROUTER_MODEL = "meta-llama/llama-3.3-70b-instruct:free";
    CLOUDFLARE_MODEL = "@cf/meta/llama-3.1-8b-instruct";
  }
});

// server/codeAnalysisEngine.ts
import crypto4 from "node:crypto";
function setCacheEntry(cacheKey, findings) {
  if (fileAnalysisCache.size >= MAX_CACHE_ENTRIES) {
    const firstKey = fileAnalysisCache.keys().next().value;
    if (firstKey) fileAnalysisCache.delete(firstKey);
  }
  fileAnalysisCache.set(cacheKey, { findings, cachedAt: Date.now() });
}
function sha256Text(text2) {
  return crypto4.createHash("sha256").update(text2).digest("hex");
}
function inferLanguageFromPath(filePath) {
  const lower = filePath.toLowerCase();
  if (lower.endsWith(".tsx")) return "tsx";
  if (lower.endsWith(".ts") || lower.endsWith(".mts") || lower.endsWith(".cts")) return "typescript";
  if (lower.endsWith(".jsx")) return "jsx";
  if (lower.endsWith(".js") || lower.endsWith(".mjs") || lower.endsWith(".cjs")) return "javascript";
  if (lower.endsWith(".py")) return "python";
  if (lower.endsWith(".go")) return "go";
  if (lower.endsWith(".rs")) return "rust";
  if (lower.endsWith(".java")) return "java";
  if (lower.endsWith(".sql")) return "sql";
  if (lower.endsWith(".json")) return "json";
  if (lower.endsWith(".html") || lower.endsWith(".htm")) return "html";
  if (lower.endsWith(".css") || lower.endsWith(".scss")) return "css";
  if (lower.endsWith(".yml") || lower.endsWith(".yaml")) return "yaml";
  if (lower.endsWith(".sh") || lower.endsWith(".bash")) return "bash";
  if (lower.endsWith(".md")) return "markdown";
  if (lower.endsWith("dockerfile")) return "dockerfile";
  return "text";
}
function isSupportedCodePath(filePath) {
  const normalized = filePath.replace(/\\/g, "/").toLowerCase();
  if (normalized.includes("node_modules/") || normalized.includes("/dist/") || normalized.startsWith("dist/") || normalized.includes("/build/") || normalized.startsWith("build/") || normalized.includes("/.git/") || normalized.startsWith(".git/") || normalized.includes("/.next/") || normalized.includes("__pycache__/") || normalized.includes("/vendor/")) {
    return false;
  }
  const base = normalized.split("/").pop() || "";
  if (base === "package-lock.json" || base === "yarn.lock" || base === "pnpm-lock.yaml" || normalized.endsWith(".min.js") || normalized.endsWith(".min.css") || normalized.endsWith(".map")) {
    return false;
  }
  return /\.(ts|tsx|js|jsx|mjs|cjs|py|go|rs|java|rb|php|sql|json|yaml|yml|html|htm|css|scss|sh|env\.example|toml|txt|md)$/i.test(
    base
  ) || base === "dockerfile" || base === "requirements.txt";
}
function shannonEntropy(str) {
  if (!str) return 0;
  const counts = /* @__PURE__ */ new Map();
  for (let i = 0; i < str.length; i += 1) {
    const ch = str[i];
    counts.set(ch, (counts.get(ch) || 0) + 1);
  }
  let entropy = 0;
  for (const count of counts.values()) {
    const p = count / str.length;
    entropy -= p * Math.log2(p);
  }
  return entropy;
}
function maskSecretLine(line) {
  return line.replace(
    /(['"`])([A-Za-z0-9_/+=-]{12,})\1/g,
    (_m, quote, val) => `${quote}${val.slice(0, 4)}${"\u2022".repeat(Math.min(10, Math.max(4, val.length - 8)))}${val.slice(-4)}${quote}`
  );
}
function isLikelyCommentLine(trimmed, lang) {
  if (!trimmed) return true;
  if (lang === "python" || lang === "bash" || lang === "yaml") {
    return trimmed.startsWith("#");
  }
  return trimmed.startsWith("//") || trimmed.startsWith("/*") || trimmed.startsWith("* ") || trimmed === "*" || trimmed === "*/";
}
function makeFinding(params) {
  const hash = crypto4.createHash("sha1").update(`${params.filePath}:${params.startLine}:${params.ruleId}:${params.title}`).digest("hex").slice(0, 10);
  return {
    id: `fnd_${hash}`,
    ...params
  };
}
function isPlaceholderSecret(val) {
  const lower = val.toLowerCase();
  return lower.includes("example") || lower.includes("placeholder") || lower.includes("changeme") || lower.includes("your_") || lower.includes("dummy") || lower.includes("test_only") || /^[x*•.-]+$/i.test(val);
}
function scanSingleFileAgents(file) {
  const lines = file.content.split(/\r?\n/);
  const security = [];
  const performance = [];
  const quality = [];
  const isDocOrExample = file.language === "markdown" || file.path.toLowerCase().endsWith(".env.example");
  let anyTypeCount = 0;
  let todoCount = 0;
  const lineBlockCounts = /* @__PURE__ */ new Map();
  for (let i = 0; i < lines.length; i += 1) {
    const lineNum = i + 1;
    const rawLine = lines[i];
    const trimmed = rawLine.trim();
    const isComment = isLikelyCommentLine(trimmed, file.language);
    if (!isDocOrExample) {
      for (const sp of SECRET_PATTERNS) {
        const match = rawLine.match(sp.pattern);
        if (!match) continue;
        if (sp.needsEntropyCheck) {
          const captured = match[1] || "";
          if (!captured || isPlaceholderSecret(captured) || shannonEntropy(captured) < 3.25) {
            continue;
          }
        }
        security.push(
          makeFinding({
            agent: "security",
            tool: "PRISM Secret Scanner (Gitleaks Rules)",
            ruleId: sp.ruleId,
            title: sp.title,
            description: "Credential or secret pattern detected directly inside repository source code. Exposed keys in git history or client bundles can be abused immediately.",
            severity: sp.severity,
            confidence: sp.confidence,
            filePath: file.path,
            startLine: lineNum,
            endLine: lineNum,
            snippet: maskSecretLine(trimmed.slice(0, 220)),
            recommendation: "Revoke/rotate this credential immediately and load it exclusively from server-side environment variables (process.env)."
          })
        );
      }
    }
    if (isDocOrExample) continue;
    for (const rule of SECURITY_SAST_RULES) {
      if (rule.skipComments && isComment) continue;
      if (rule.languages && !rule.languages.includes(file.language)) continue;
      if (rule.excludePattern && rule.excludePattern.test(rawLine)) continue;
      if (rule.pattern.test(rawLine)) {
        security.push(
          makeFinding({
            agent: "security",
            tool: rule.tool,
            ruleId: rule.ruleId,
            title: rule.title,
            description: rule.description,
            severity: rule.severity,
            confidence: rule.confidence,
            filePath: file.path,
            startLine: lineNum,
            endLine: lineNum,
            snippet: trimmed.slice(0, 220),
            recommendation: rule.recommendation
          })
        );
      }
    }
    for (const rule of PERFORMANCE_RULES) {
      if (rule.skipComments && isComment) continue;
      if (rule.languages && !rule.languages.includes(file.language)) continue;
      if (rule.excludePattern && rule.excludePattern.test(rawLine)) continue;
      if (rule.pattern.test(rawLine)) {
        performance.push(
          makeFinding({
            agent: "performance",
            tool: rule.tool,
            ruleId: rule.ruleId,
            title: rule.title,
            description: rule.description,
            severity: rule.severity,
            confidence: rule.confidence,
            filePath: file.path,
            startLine: lineNum,
            endLine: lineNum,
            snippet: trimmed.slice(0, 220),
            recommendation: rule.recommendation
          })
        );
      }
    }
    if (!isComment && /\b(for|while)\s*\(/.test(trimmed) && !/\bfor\s+await\b/.test(trimmed)) {
      const lookaheadEnd = Math.min(lines.length, i + 14);
      let braceDepth = (rawLine.match(/\{/g) || []).length - (rawLine.match(/\}/g) || []).length;
      for (let j = i + 1; j < lookaheadEnd; j += 1) {
        const inner = lines[j];
        braceDepth += (inner.match(/\{/g) || []).length - (inner.match(/\}/g) || []).length;
        if (/\bawait\b/.test(inner) && !isLikelyCommentLine(inner.trim(), file.language)) {
          performance.push(
            makeFinding({
              agent: "performance",
              tool: "PRISM Performance Analyzer",
              ruleId: "PERF-AWAIT-LOOP-002",
              title: "Sequential await inside loop body",
              description: "Awaiting async I/O operations sequentially inside a loop multiplies total latency linearly.",
              severity: "medium",
              confidence: "medium",
              filePath: file.path,
              startLine: j + 1,
              endLine: j + 1,
              snippet: inner.trim().slice(0, 220),
              recommendation: "Batch independent async calls with Promise.all() or bounded concurrency instead of serializing every iteration."
            })
          );
          break;
        }
        if (braceDepth <= 0 && j > i + 1) break;
      }
    }
    for (const rule of QUALITY_RULES) {
      if (rule.skipComments && isComment) continue;
      if (rule.languages && !rule.languages.includes(file.language)) continue;
      if (rule.pattern.test(rawLine)) {
        if (rule.ruleId === "QUAL-TS-ANY-003") {
          anyTypeCount += 1;
          if (anyTypeCount > 2) continue;
        }
        quality.push(
          makeFinding({
            agent: "quality",
            tool: rule.tool,
            ruleId: rule.ruleId,
            title: rule.title,
            description: rule.description,
            severity: rule.severity,
            confidence: rule.confidence,
            filePath: file.path,
            startLine: lineNum,
            endLine: lineNum,
            snippet: trimmed.slice(0, 220),
            recommendation: rule.recommendation
          })
        );
      }
    }
    if (/\b(TODO|FIXME|HACK)\b/.test(trimmed) && todoCount < 2) {
      todoCount += 1;
      quality.push(
        makeFinding({
          agent: "quality",
          tool: "PRISM Quality Analyzer",
          ruleId: "QUAL-DEBT-004",
          title: "Unresolved technical debt marker (TODO/FIXME/HACK)",
          description: "Pending engineering marker indicates incomplete edge-case handling or workaround.",
          severity: "low",
          confidence: "high",
          filePath: file.path,
          startLine: lineNum,
          endLine: lineNum,
          snippet: trimmed.slice(0, 220),
          recommendation: "Resolve the tracked note or convert it into an explicit issue before release."
        })
      );
    }
    if (i + 3 < lines.length && trimmed.length >= 18) {
      const normalizedWindow = [lines[i], lines[i + 1], lines[i + 2], lines[i + 3]].map((l) => l.trim()).filter((l) => l.length > 0 && l !== "{" && l !== "}");
      if (normalizedWindow.length === 4) {
        const sig = normalizedWindow.join("\n");
        if (sig.length >= 64) {
          const hits = lineBlockCounts.get(sig) || [];
          hits.push(lineNum);
          lineBlockCounts.set(sig, hits);
        }
      }
    }
  }
  for (const [sig, hitLines] of lineBlockCounts.entries()) {
    if (hitLines.length >= 2 && hitLines[hitLines.length - 1] - hitLines[0] >= 5) {
      quality.push(
        makeFinding({
          agent: "quality",
          tool: "PRISM Quality Analyzer",
          ruleId: "QUAL-DUP-005",
          title: `Duplicated multi-line code block (lines ${hitLines[0]} and ${hitLines[1]})`,
          description: "Repeated multi-line logic increases maintenance cost and risks inconsistent bug fixes.",
          severity: "medium",
          confidence: "medium",
          filePath: file.path,
          startLine: hitLines[1],
          endLine: hitLines[1] + 3,
          snippet: sig.split("\n")[0].slice(0, 220),
          recommendation: "Extract the repeated logic into a shared helper function."
        })
      );
      break;
    }
  }
  if (!isDocOrExample && lines.length > 550) {
    quality.push(
      makeFinding({
        agent: "quality",
        tool: "PRISM Quality Analyzer",
        ruleId: "QUAL-SIZE-006",
        title: `Large module (${lines.length} lines)`,
        description: "Very large source files are harder to review, test, and maintain cleanly.",
        severity: "low",
        confidence: "high",
        filePath: file.path,
        startLine: 1,
        endLine: Math.min(10, lines.length),
        snippet: `${file.path} (${lines.length} lines)`,
        recommendation: "Split cohesive responsibilities into smaller focused modules."
      })
    );
  }
  return { security, performance, quality };
}
function cleanDependencyVersion(raw) {
  const cleaned = raw.trim().replace(/^[\^~>=<=\s]+/, "").split(/\s+/)[0];
  if (!cleaned || cleaned === "*" || cleaned === "latest" || cleaned.startsWith("workspace:")) {
    return null;
  }
  if (/^\d+\.\d+(\.\d+)?/.test(cleaned)) {
    return cleaned;
  }
  return null;
}
function findLineForString(content, needle) {
  const lines = content.split(/\r?\n/);
  const idx = lines.findIndex((l) => l.includes(needle));
  return idx >= 0 ? idx + 1 : 1;
}
function mapCvssOrTextSeverity(vuln) {
  const dbSev = (vuln.database_specific?.severity || "").toUpperCase();
  if (dbSev === "CRITICAL") return "critical";
  if (dbSev === "HIGH") return "high";
  if (dbSev === "MODERATE" || dbSev === "MEDIUM") return "medium";
  if (dbSev === "LOW") return "low";
  return "high";
}
async function scanDependenciesWithOsv(files) {
  const specs = [];
  for (const file of files) {
    const base = file.path.split("/").pop()?.toLowerCase() || "";
    if (base === "package.json") {
      try {
        const parsed = JSON.parse(file.content);
        const groups = [parsed.dependencies, parsed.devDependencies];
        for (const group of groups) {
          if (!group || typeof group !== "object") continue;
          for (const [pkg, ver] of Object.entries(group)) {
            if (typeof ver !== "string") continue;
            const cleaned = cleanDependencyVersion(ver);
            if (!cleaned) continue;
            specs.push({
              name: pkg,
              version: cleaned,
              ecosystem: "npm",
              filePath: file.path,
              line: findLineForString(file.content, `"${pkg}"`)
            });
          }
        }
      } catch {
      }
    } else if (base === "requirements.txt") {
      const lines = file.content.split(/\r?\n/);
      lines.forEach((line, idx) => {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith("#")) return;
        const m = trimmed.match(/^([A-Za-z0-9_.-]+)==([A-Za-z0-9_.-]+)/);
        if (m) {
          specs.push({
            name: m[1],
            version: m[2],
            ecosystem: "PyPI",
            filePath: file.path,
            line: idx + 1
          });
        }
      });
    }
  }
  if (specs.length === 0) {
    return { status: "skipped", findings: [], advisories: [] };
  }
  const boundedSpecs = specs.slice(0, 60);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5500);
  timer.unref?.();
  try {
    const resp = await fetch("https://api.osv.dev/v1/querybatch", {
      method: "POST",
      signal: controller.signal,
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json"
      },
      body: JSON.stringify({
        queries: boundedSpecs.map((s) => ({
          package: { name: s.name, ecosystem: s.ecosystem },
          version: s.version
        }))
      })
    });
    if (!resp.ok) {
      return { status: "unavailable", findings: [], advisories: [] };
    }
    const data = await resp.json();
    const findings = [];
    const advisories = [];
    (data.results || []).forEach((resItem, idx) => {
      const spec = boundedSpecs[idx];
      if (!spec || !Array.isArray(resItem?.vulns) || resItem.vulns.length === 0) return;
      for (const vuln of resItem.vulns.slice(0, 3)) {
        const severity = mapCvssOrTextSeverity(vuln);
        let fixedVersion;
        for (const aff of vuln.affected || []) {
          for (const rng of aff.ranges || []) {
            for (const ev of rng.events || []) {
              if (ev.fixed) {
                fixedVersion = ev.fixed;
                break;
              }
            }
            if (fixedVersion) break;
          }
          if (fixedVersion) break;
        }
        const summary = (vuln.summary || vuln.details || "Known security vulnerability advisory.").replace(/\s+/g, " ").trim().slice(0, 200);
        advisories.push({
          packageName: spec.name,
          version: spec.version,
          ecosystem: spec.ecosystem,
          severity,
          advisoryId: vuln.id,
          summary,
          ...fixedVersion ? { fixedVersion } : {}
        });
        findings.push(
          makeFinding({
            agent: "dependencies",
            tool: "OSV.dev Dependency Check",
            ruleId: vuln.id,
            title: `Vulnerable dependency: ${spec.name}@${spec.version} (${vuln.id})`,
            description: summary,
            severity,
            confidence: "high",
            filePath: spec.filePath,
            startLine: spec.line,
            endLine: spec.line,
            snippet: `"${spec.name}": "${spec.version}"`,
            recommendation: fixedVersion ? `Upgrade ${spec.name} to version ${fixedVersion} or newer to remediate ${vuln.id}.` : `Review advisory ${vuln.id} on osv.dev and upgrade ${spec.name} to a patched release.`
          })
        );
      }
    });
    return { status: "checked", findings, advisories };
  } catch {
    return { status: "unavailable", findings: [], advisories: [] };
  } finally {
    clearTimeout(timer);
  }
}
async function analyzeCodeProject(params) {
  const startedAt = Date.now();
  const scanId = `scan_${Date.now().toString(36)}_${crypto4.randomBytes(3).toString("hex")}`;
  const normalizedFiles = [];
  let totalChars = 0;
  const sortedInputs = [...params.files].sort((a, b) => Number(Boolean(b.changed)) - Number(Boolean(a.changed)));
  for (const f of sortedInputs) {
    if (!f || typeof f.path !== "string" || typeof f.content !== "string") continue;
    const cleanPath = f.path.replace(/^\/+/, "").replace(/\\/g, "/").slice(0, 260);
    if (!cleanPath || cleanPath.includes("..") || !isSupportedCodePath(cleanPath)) continue;
    const clippedContent = f.content.slice(0, MAX_FILE_CHARS);
    if (totalChars + clippedContent.length > MAX_TOTAL_CHARS) continue;
    totalChars += clippedContent.length;
    normalizedFiles.push({
      path: cleanPath,
      content: clippedContent,
      language: inferLanguageFromPath(cleanPath),
      sha256: sha256Text(clippedContent),
      changed: Boolean(f.changed)
    });
    if (normalizedFiles.length >= MAX_ANALYZE_FILES) break;
  }
  let cacheHits = 0;
  const changedCount = normalizedFiles.filter((f) => f.changed).length;
  const [perFileResults, depResult] = await Promise.all([
    Promise.all(
      normalizedFiles.map(async (file) => {
        const cacheKey = `${RULE_ENGINE_VERSION}:${file.path}:${file.sha256}`;
        const cached = fileAnalysisCache.get(cacheKey);
        if (cached && !file.changed) {
          cacheHits += 1;
          return cached.findings;
        }
        const results = await Promise.resolve().then(() => scanSingleFileAgents(file));
        const combined = [...results.security, ...results.performance, ...results.quality];
        setCacheEntry(cacheKey, combined);
        return combined;
      })
    ),
    scanDependenciesWithOsv(normalizedFiles)
  ]);
  const seenKeys = /* @__PURE__ */ new Set();
  const allFindings = [];
  for (const list of [...perFileResults, depResult.findings]) {
    for (const item of list) {
      const dedupeKey = `${item.filePath}:${item.startLine}:${item.ruleId}`;
      if (seenKeys.has(dedupeKey)) continue;
      seenKeys.add(dedupeKey);
      allFindings.push(item);
    }
  }
  const changedSet = new Set(normalizedFiles.filter((f) => f.changed).map((f) => f.path));
  allFindings.sort((a, b) => {
    const sevDiff = SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity];
    if (sevDiff !== 0) return sevDiff;
    const changedDiff = Number(changedSet.has(b.filePath)) - Number(changedSet.has(a.filePath));
    if (changedDiff !== 0) return changedDiff;
    if (a.filePath !== b.filePath) return a.filePath.localeCompare(b.filePath);
    return a.startLine - b.startLine;
  });
  const summaryCounts = {
    critical: 0,
    high: 0,
    medium: 0,
    low: 0
  };
  const byAgent = {
    security: 0,
    performance: 0,
    quality: 0,
    dependencies: 0
  };
  for (const f of allFindings) {
    summaryCounts[f.severity] += 1;
    byAgent[f.agent] += 1;
  }
  let aiSummary;
  let aiPriorities;
  if (params.includeAiSummary !== false && getConfiguredApiKey() && normalizedFiles.length > 0) {
    try {
      const topDigest = allFindings.slice(0, 18).map((f) => ({
        severity: f.severity,
        agent: f.agent,
        tool: f.tool,
        file: `${f.filePath}:${f.startLine}`,
        title: f.title
      }));
      const summaryPrompt = `You are consolidating static-analysis scan results for a ${normalizedFiles.length}-file codebase (${params.sourceLabel || "Uploaded workspace"}).
Severity totals: Critical=${summaryCounts.critical}, High=${summaryCounts.high}, Medium=${summaryCounts.medium}, Low=${summaryCounts.low}.
Dependency scanner status: ${depResult.status}.
Top findings from real static scanners:
${topDigest.length > 0 ? JSON.stringify(topDigest, null, 2) : "No static issues flagged."}

Return a JSON object (no markdown fences) with exact keys:
- "summary": 2 concise, grounded sentences summarizing the overall security/performance/quality posture based strictly on these findings.
- "priorities": array of up to 4 short actionable remediation strings citing exact file:line locations.`;
      const aiRes = await generatePrismReply({
        prompt: summaryPrompt,
        mode: "analyze",
        speed: "fast",
        history: [],
        attachments: [],
        signal: params.signal,
        endpoint: "/api/code/analyze"
      });
      const jsonMatch = aiRes.text.match(/\{[\s\S]*\}/);
      if (jsonMatch) {
        const parsed = JSON.parse(jsonMatch[0]);
        if (typeof parsed.summary === "string" && parsed.summary.trim()) {
          aiSummary = parsed.summary.trim();
        }
        if (Array.isArray(parsed.priorities)) {
          aiPriorities = parsed.priorities.filter((p) => typeof p === "string" && p.trim().length > 0).slice(0, 4);
        }
      }
    } catch {
    }
  }
  const durationMs = Date.now() - startedAt;
  logAiDiagnostic({
    requestId: scanId,
    timestamp: (/* @__PURE__ */ new Date()).toISOString(),
    endpoint: "/api/code/analyze",
    model: PRISM_AI_MODEL,
    durationMs,
    httpStatus: 200,
    retryAttempts: 0,
    errorCategory: null,
    responseReceived: true
  });
  return {
    scanId,
    analyzedAt: (/* @__PURE__ */ new Date()).toISOString(),
    durationMs,
    sourceLabel: params.sourceLabel || "Workspace",
    filesScanned: normalizedFiles.length,
    changedFilesPrioritized: changedCount,
    cacheHits,
    summaryCounts,
    byAgent,
    findings: allFindings.slice(0, 200),
    dependencyAdvisories: depResult.advisories,
    ...aiSummary ? { aiSummary } : {},
    ...aiPriorities ? { aiPriorities } : {},
    dependencyCheckStatus: depResult.status
  };
}
async function generateCodeFixSuggestion(params) {
  const requestId = createAiRequestId();
  const lines = params.fileContent.split(/\r?\n/);
  const windowStart = Math.max(1, params.finding.startLine - 12);
  const windowEnd = Math.min(lines.length, params.finding.endLine + 12);
  const contextLines = lines.slice(windowStart - 1, windowEnd).map((text2, idx) => `${windowStart + idx}: ${text2}`).join("\n");
  const prompt = `Fix the following verified code issue precisely with minimal, idiomatic changes.
File: ${params.filePath}
Issue (${params.finding.ruleId}, severity ${params.finding.severity}): ${params.finding.title}
Details: ${params.finding.description}
Recommendation: ${params.finding.recommendation}
Lines ${windowStart}-${windowEnd} (numbered):
\`\`\`
${contextLines}
\`\`\`

Return STRICT JSON only (no markdown code fences around the JSON) with these exact keys:
{
  "explanation": "1-2 sentences explaining why this change fixes the root cause at line ${params.finding.startLine}.",
  "startLine": <1-indexed integer >= ${windowStart} and <= ${windowEnd}>,
  "endLine": <1-indexed integer >= startLine and <= ${windowEnd}>,
  "fixedSnippet": "exact replacement source lines (NO line number prefixes, preserve original indentation)"
}`;
  const reply = await generatePrismReply({
    prompt,
    mode: "code",
    speed: "fast",
    history: [],
    attachments: [],
    signal: params.signal,
    requestId,
    endpoint: "/api/code/fix"
  });
  const jsonMatch = reply.text.match(/\{[\s\S]*\}/);
  if (!jsonMatch) {
    throw new AiServiceError(
      "AI returned an unparseable fix diff. Please retry.",
      502,
      "INVALID_AI_RESPONSE",
      { category: "INVALID_DIFF", retryable: true }
    );
  }
  let parsed;
  try {
    parsed = JSON.parse(jsonMatch[0]);
  } catch {
    throw new AiServiceError(
      "AI returned malformed JSON for the fix suggestion. Please retry.",
      502,
      "INVALID_AI_RESPONSE",
      { category: "INVALID_DIFF", retryable: true }
    );
  }
  const startLine = Math.max(
    1,
    Math.min(lines.length, Math.round(Number(parsed.startLine) || params.finding.startLine))
  );
  const endLine = Math.max(
    startLine,
    Math.min(lines.length, Math.round(Number(parsed.endLine) || params.finding.endLine))
  );
  const fixedSnippet = typeof parsed.fixedSnippet === "string" ? parsed.fixedSnippet.replace(/\r\n/g, "\n") : "";
  if (!fixedSnippet.trim()) {
    throw new AiServiceError(
      "AI returned an empty code fix. Please retry.",
      502,
      "INVALID_AI_RESPONSE",
      { category: "EMPTY_DIFF", retryable: true }
    );
  }
  const originalSnippet = lines.slice(startLine - 1, endLine).join("\n");
  const nextLines = [
    ...lines.slice(0, startLine - 1),
    ...fixedSnippet.split("\n"),
    ...lines.slice(endLine)
  ];
  return {
    findingId: params.finding.id,
    filePath: params.filePath,
    startLine,
    endLine,
    explanation: typeof parsed.explanation === "string" && parsed.explanation.trim() || params.finding.recommendation,
    originalSnippet,
    fixedSnippet,
    fixedFileContent: nextLines.join("\n"),
    model: reply.model,
    durationMs: reply.durationMs
  };
}
function parseGitHubTarget(input, explicitBranch, explicitPull) {
  const trimmed = input.trim();
  let owner = "";
  let repo = "";
  let branch = explicitBranch?.trim() || void 0;
  let pullNumber = typeof explicitPull === "number" && Number.isInteger(explicitPull) && explicitPull > 0 ? explicitPull : void 0;
  if (/^https?:\/\//i.test(trimmed)) {
    let parsedUrl;
    try {
      parsedUrl = new URL(trimmed);
    } catch {
      throw new AiServiceError("Please enter a valid GitHub repository URL or owner/repo.", 400, "INVALID_GITHUB_REPO");
    }
    if (parsedUrl.hostname !== "github.com" && parsedUrl.hostname !== "www.github.com") {
      throw new AiServiceError("Only github.com repositories are permitted.", 400, "INVALID_GITHUB_HOST");
    }
    const parts = parsedUrl.pathname.replace(/^\/+|\/+$/g, "").split("/");
    if (parts.length < 2) {
      throw new AiServiceError("GitHub URL must include owner and repository name.", 400, "INVALID_GITHUB_REPO");
    }
    owner = parts[0];
    repo = parts[1].replace(/\.git$/i, "");
    if (!pullNumber && parts[2] === "pull" && /^\d+$/.test(parts[3] || "")) {
      pullNumber = Number(parts[3]);
    } else if (!branch && parts[2] === "tree" && parts[3]) {
      branch = parts.slice(3).join("/");
    }
  } else {
    const clean = trimmed.replace(/\.git$/i, "").replace(/^\/+|\/+$/g, "");
    const parts = clean.split("/");
    if (parts.length !== 2) {
      throw new AiServiceError('Use "owner/repo" or a full https://github.com/owner/repo URL.', 400, "INVALID_GITHUB_REPO");
    }
    [owner, repo] = parts;
  }
  const validSegment = /^[A-Za-z0-9_.-]{1,100}$/;
  if (!validSegment.test(owner) || !validSegment.test(repo)) {
    throw new AiServiceError("Repository owner or name contains unsupported characters.", 400, "INVALID_GITHUB_REPO");
  }
  return { owner, repo, branch, pullNumber };
}
async function importGitHubRepository(params) {
  const target = parseGitHubTarget(params.repository, params.branch, params.pullNumber);
  const authToken = params.token?.trim() || process.env["GITHUB_IMPORT_TOKEN"]?.trim() || "";
  const ghHeaders = {
    Accept: "application/vnd.github+json",
    "User-Agent": "PRISM-AI-Code-Studio",
    "X-GitHub-Api-Version": "2022-11-28"
  };
  if (authToken) {
    ghHeaders["Authorization"] = `Bearer ${authToken}`;
  }
  const controller = new AbortController();
  const timeoutTimer = setTimeout(() => controller.abort(), 18e3);
  timeoutTimer.unref?.();
  try {
    const repoResp = await fetch(
      `https://api.github.com/repos/${encodeURIComponent(target.owner)}/${encodeURIComponent(target.repo)}`,
      { headers: ghHeaders, signal: controller.signal }
    );
    if (repoResp.status === 404) {
      throw new AiServiceError(
        `GitHub repository "${target.owner}/${target.repo}" was not found or is private (provide a read-only GitHub token for private repos).`,
        404,
        "GITHUB_NOT_FOUND"
      );
    }
    if (repoResp.status === 403 || repoResp.status === 429) {
      throw new AiServiceError(
        "GitHub API rate limit reached. Provide a GitHub personal access token or upload a project ZIP archive.",
        429,
        "GITHUB_RATE_LIMIT"
      );
    }
    if (!repoResp.ok) {
      throw new AiServiceError(
        `GitHub API returned HTTP ${repoResp.status}. Please check repository details and retry.`,
        502,
        "GITHUB_UPSTREAM_ERROR"
      );
    }
    const repoData = await repoResp.json();
    let resolvedBranch = target.branch || repoData.default_branch || "main";
    const changedFilesSet = /* @__PURE__ */ new Set();
    if (target.pullNumber) {
      const [prResp, prFilesResp] = await Promise.all([
        fetch(
          `https://api.github.com/repos/${encodeURIComponent(target.owner)}/${encodeURIComponent(target.repo)}/pulls/${target.pullNumber}`,
          { headers: ghHeaders, signal: controller.signal }
        ),
        fetch(
          `https://api.github.com/repos/${encodeURIComponent(target.owner)}/${encodeURIComponent(target.repo)}/pulls/${target.pullNumber}/files?per_page=100`,
          { headers: ghHeaders, signal: controller.signal }
        )
      ]);
      if (!prResp.ok) {
        throw new AiServiceError(
          `Pull request #${target.pullNumber} was not found in ${target.owner}/${target.repo}.`,
          prResp.status === 404 ? 404 : 502,
          "GITHUB_PR_ERROR"
        );
      }
      const prInfo = await prResp.json();
      if (!target.branch && prInfo.head?.sha) {
        resolvedBranch = prInfo.head.sha;
      } else if (!target.branch && prInfo.head?.ref) {
        resolvedBranch = prInfo.head.ref;
      }
      if (prFilesResp.ok) {
        const prFiles = await prFilesResp.json();
        for (const pf of prFiles) {
          if (pf.filename && pf.status !== "removed") {
            changedFilesSet.add(pf.filename);
          }
        }
      }
    }
    const treeResp = await fetch(
      `https://api.github.com/repos/${encodeURIComponent(target.owner)}/${encodeURIComponent(target.repo)}/git/trees/${encodeURIComponent(resolvedBranch)}?recursive=1`,
      { headers: ghHeaders, signal: controller.signal }
    );
    if (!treeResp.ok) {
      throw new AiServiceError(
        `Could not read file tree for ref "${resolvedBranch}". Verify the branch or PR exists.`,
        treeResp.status === 404 ? 404 : 502,
        "GITHUB_TREE_ERROR"
      );
    }
    const treeData = await treeResp.json();
    const candidates = (treeData.tree || []).filter(
      (item) => item.type === "blob" && typeof item.path === "string" && isSupportedCodePath(item.path) && (typeof item.size !== "number" || item.size <= MAX_FILE_CHARS)
    ).sort((a, b) => {
      const aChanged = Number(changedFilesSet.has(a.path));
      const bChanged = Number(changedFilesSet.has(b.path));
      if (aChanged !== bChanged) return bChanged - aChanged;
      const aScore = a.path.includes("package.json") ? 3 : a.path.startsWith("src/") || a.path.startsWith("server/") ? 2 : 1;
      const bScore = b.path.includes("package.json") ? 3 : b.path.startsWith("src/") || b.path.startsWith("server/") ? 2 : 1;
      return bScore - aScore || a.path.localeCompare(b.path);
    });
    const selected = candidates.slice(0, MAX_GITHUB_FILES);
    const importedFiles = [];
    let totalBytes = 0;
    const CONCURRENCY = 6;
    for (let i = 0; i < selected.length; i += CONCURRENCY) {
      const batch = selected.slice(i, i + CONCURRENCY);
      const batchResults = await Promise.all(
        batch.map(async (item) => {
          const encodedPath = item.path.split("/").map((seg) => encodeURIComponent(seg)).join("/");
          const rawUrl = `https://raw.githubusercontent.com/${encodeURIComponent(target.owner)}/${encodeURIComponent(target.repo)}/${encodeURIComponent(resolvedBranch)}/${encodedPath}`;
          const fResp = await fetch(rawUrl, {
            headers: authToken ? { Authorization: `Bearer ${authToken}` } : void 0,
            signal: controller.signal
          });
          if (!fResp.ok) return null;
          const text2 = await fResp.text();
          if (text2.includes("\0")) return null;
          const clipped = text2.slice(0, MAX_FILE_CHARS);
          return {
            path: item.path,
            name: item.path.split("/").pop() || item.path,
            content: clipped,
            language: inferLanguageFromPath(item.path),
            size: clipped.length,
            sha256: sha256Text(clipped),
            changed: changedFilesSet.has(item.path)
          };
        })
      );
      for (const f of batchResults) {
        if (!f) continue;
        if (totalBytes + f.size > MAX_GITHUB_TOTAL_BYTES) break;
        totalBytes += f.size;
        importedFiles.push(f);
      }
      if (totalBytes >= MAX_GITHUB_TOTAL_BYTES) break;
    }
    return {
      files: importedFiles,
      metadata: {
        owner: target.owner,
        repo: target.repo,
        branch: resolvedBranch,
        ...target.pullNumber ? { pullNumber: target.pullNumber } : {},
        sourceUrl: target.pullNumber ? `https://github.com/${target.owner}/${target.repo}/pull/${target.pullNumber}` : `https://github.com/${target.owner}/${target.repo}/tree/${resolvedBranch}`,
        totalFilesFound: candidates.length,
        importedFilesCount: importedFiles.length,
        changedFilesCount: importedFiles.filter((f) => f.changed).length,
        truncated: candidates.length > importedFiles.length
      }
    };
  } catch (err) {
    if (err instanceof AiServiceError) throw err;
    if (err instanceof DOMException && err.name === "AbortError") {
      throw new AiServiceError("GitHub repository import timed out. Please retry.", 504, "GITHUB_TIMEOUT");
    }
    throw new AiServiceError("Unable to fetch repository from GitHub right now.", 502, "GITHUB_UPSTREAM_ERROR");
  } finally {
    clearTimeout(timeoutTimer);
  }
}
function parseUnifiedDiffToFiles(diffText) {
  const normalized = diffText.replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  const filesMap = /* @__PURE__ */ new Map();
  let currentPath = null;
  let inHunk = false;
  for (const line of lines) {
    if (line.startsWith("diff --git ")) {
      inHunk = false;
      const m = line.match(/^diff --git a\/.+ b\/(.+)$/);
      if (m?.[1]) {
        const clean = m[1].replace(/^\/+/, "").replace(/\\/g, "/");
        if (clean && !clean.includes("..") && clean !== "/dev/null") {
          currentPath = clean;
          if (!filesMap.has(currentPath)) filesMap.set(currentPath, []);
        }
      }
      continue;
    }
    if (line.startsWith("+++ ")) {
      const rawTarget = line.slice(4).trim().replace(/^b\//, "");
      if (rawTarget && rawTarget !== "/dev/null" && !rawTarget.includes("..")) {
        currentPath = rawTarget.replace(/^\/+/, "").replace(/\\/g, "/");
        if (!filesMap.has(currentPath)) filesMap.set(currentPath, []);
      }
      continue;
    }
    if (line.startsWith("--- ")) continue;
    if (line.startsWith("@@ ")) {
      inHunk = true;
      continue;
    }
    if (!currentPath || !inHunk) continue;
    if (line.startsWith("+")) {
      filesMap.get(currentPath)?.push(line.slice(1));
    } else if (line.startsWith(" ")) {
      filesMap.get(currentPath)?.push(line.slice(1));
    }
  }
  if (filesMap.size === 0 && normalized.trim().length > 0) {
    const trimmed = normalized.slice(0, MAX_FILE_CHARS);
    return [
      {
        path: "pasted-diff.ts",
        name: "pasted-diff.ts",
        content: trimmed,
        language: "typescript",
        size: trimmed.length,
        sha256: sha256Text(trimmed),
        changed: true
      }
    ];
  }
  const results = [];
  for (const [filePath, contentLines] of filesMap.entries()) {
    const content = contentLines.join("\n").slice(0, MAX_FILE_CHARS);
    if (!content.trim()) continue;
    results.push({
      path: filePath,
      name: filePath.split("/").pop() || filePath,
      content,
      language: inferLanguageFromPath(filePath),
      size: content.length,
      sha256: sha256Text(content),
      changed: true
    });
    if (results.length >= MAX_ANALYZE_FILES) break;
  }
  return results;
}
var RULE_ENGINE_VERSION, MAX_ANALYZE_FILES, MAX_FILE_CHARS, MAX_TOTAL_CHARS, MAX_CACHE_ENTRIES, MAX_GITHUB_FILES, MAX_GITHUB_TOTAL_BYTES, fileAnalysisCache, SECURITY_SAST_RULES, PERFORMANCE_RULES, QUALITY_RULES, SECRET_PATTERNS, SEVERITY_RANK;
var init_codeAnalysisEngine = __esm({
  "server/codeAnalysisEngine.ts"() {
    init_aiService();
    RULE_ENGINE_VERSION = "2026-12-v1";
    MAX_ANALYZE_FILES = 75;
    MAX_FILE_CHARS = 9e4;
    MAX_TOTAL_CHARS = 18e5;
    MAX_CACHE_ENTRIES = 600;
    MAX_GITHUB_FILES = 60;
    MAX_GITHUB_TOTAL_BYTES = 15e5;
    fileAnalysisCache = /* @__PURE__ */ new Map();
    SECURITY_SAST_RULES = [
      {
        ruleId: "SEC-SQLI-001",
        agent: "security",
        tool: "PRISM SAST (Semgrep Rules)",
        title: "Potential SQL injection via dynamic string interpolation",
        description: "Constructing SQL queries with template interpolation or string concatenation allows attackers to alter query logic.",
        severity: "critical",
        confidence: "high",
        pattern: /\b(SELECT|INSERT\s+INTO|UPDATE\s+\w+\s+SET|DELETE\s+FROM)\b.*(\$\{[^}]+\}|\+\s*(req\.|params\.|query\.|body\.|input|user))/i,
        recommendation: "Use parameterized queries or prepared statements (e.g. $1 placeholders or ORM query builders) instead of interpolating variables.",
        skipComments: true
      },
      {
        ruleId: "SEC-CMD-002",
        agent: "security",
        tool: "PRISM SAST (Semgrep Rules)",
        title: "Command execution with dynamic input or shell enabled",
        description: "Passing unsanitized input to shell-enabled process execution enables arbitrary OS command execution.",
        severity: "critical",
        confidence: "high",
        pattern: /\b(execSync|exec|execFile)\s*\(.*(\$\{|req\.|params\.|query\.|body\.|\+)|(\bspawnSync|\bspawn|subprocess\.\w+)\s*\([^)]*shell\s*[:=]\s*(true|True)|\bos\.system\s*\(/,
        recommendation: "Pass static argument arrays with shell: false, validate inputs against strict allowlists, or avoid shelling out altogether.",
        skipComments: true
      },
      {
        ruleId: "SEC-EVAL-003",
        agent: "security",
        tool: "PRISM SAST (Semgrep Rules)",
        title: "Unsafe dynamic code evaluation or deserialization",
        description: "Evaluating strings as executable code or loading untrusted serialized objects can lead to remote code execution.",
        severity: "critical",
        confidence: "high",
        pattern: /\b(eval|new\s+Function|pickle\.loads|marshal\.loads)\s*\(/,
        excludePattern: /\/\/\s*safe|test/i,
        recommendation: "Replace eval/new Function with structured JSON parsing or explicit dispatch maps; use yaml.safe_load / JSON instead of pickle.",
        skipComments: true
      },
      {
        ruleId: "SEC-XSS-004",
        agent: "security",
        tool: "PRISM SAST (Semgrep Rules)",
        title: "Potential Cross-Site Scripting (XSS) HTML sink",
        description: "Writing unescaped HTML directly into DOM sinks exposes users to script injection.",
        severity: "high",
        confidence: "high",
        pattern: /(dangerouslySetInnerHTML\s*=|\.innerHTML\s*=|\.outerHTML\s*=|document\.write\s*\(|v-html\s*=)/,
        recommendation: "Render plain text via framework bindings or sanitize untrusted markup with a strict HTML sanitizer (e.g. DOMPurify) first.",
        skipComments: true
      },
      {
        ruleId: "SEC-PATH-005",
        agent: "security",
        tool: "PRISM SAST (Semgrep Rules)",
        title: "Potential path traversal via unvalidated file path input",
        description: "Joining or reading file paths from request inputs without canonical root verification can leak sensitive server files.",
        severity: "high",
        confidence: "medium",
        pattern: /\b(readFile|readFileSync|writeFile|writeFileSync|createReadStream|sendFile|path\.join|path\.resolve)\s*\([^)]*(req\.(query|params|body)|filePath|userPath|filename)/,
        recommendation: "Resolve paths with path.resolve(baseDir, untrustedName) and verify resolved.startsWith(path.resolve(baseDir) + path.sep).",
        skipComments: true
      },
      {
        ruleId: "SEC-SSRF-006",
        agent: "security",
        tool: "PRISM SAST (Semgrep Rules)",
        title: "Potential Server-Side Request Forgery (SSRF)",
        description: "Issuing outbound HTTP requests using a URL controlled by request parameters can expose internal metadata or private endpoints.",
        severity: "high",
        confidence: "medium",
        pattern: /\b(fetch|axios\.(get|post|request)|http\.get|https\.get)\s*\(\s*(req\.(query|body|params)|url\b)/,
        recommendation: "Validate target URLs against an explicit host/protocol allowlist and block loopback/private IP ranges.",
        skipComments: true
      },
      {
        ruleId: "SEC-TLS-007",
        agent: "security",
        tool: "PRISM SAST (Semgrep Rules)",
        title: "TLS certificate validation disabled",
        description: "Disabling TLS verification allows man-in-the-middle attackers to intercept or tamper with encrypted traffic.",
        severity: "high",
        confidence: "high",
        pattern: /(rejectUnauthorized\s*:\s*false|NODE_TLS_REJECT_UNAUTHORIZED\s*=\s*['"]0['"]|verify\s*=\s*False\b)/,
        recommendation: "Keep TLS verification enabled and configure valid CA certificates instead of bypassing verification.",
        skipComments: true
      },
      {
        ruleId: "SEC-CORS-008",
        agent: "security",
        tool: "PRISM SAST (Semgrep Rules)",
        title: "Overly permissive wildcard CORS configuration",
        description: "Allowing wildcard origins alongside credentials or authentication headers weakens cross-origin isolation.",
        severity: "medium",
        confidence: "high",
        pattern: /(Access-Control-Allow-Origin['"]?\s*[:,]\s*['"]\*['"]|origin\s*:\s*['"]\*['"]\s*,\s*credentials\s*:\s*true)/,
        recommendation: "Restrict Access-Control-Allow-Origin to an explicit allowlist of trusted origins.",
        skipComments: true
      },
      {
        ruleId: "SEC-CRYPTO-009",
        agent: "security",
        tool: "PRISM SAST (Semgrep Rules)",
        title: "Weak cryptographic hash algorithm (MD5/SHA-1)",
        description: "MD5 and SHA-1 are vulnerable to collision attacks and unsuitable for integrity or credential hashing.",
        severity: "medium",
        confidence: "high",
        pattern: /(createHash\s*\(\s*['"](md5|sha1)['"]\s*\)|hashlib\.(md5|sha1)\s*\()/i,
        recommendation: "Use SHA-256/SHA-512 for digests or scrypt/Argon2/bcrypt for password hashing.",
        skipComments: true
      },
      {
        ruleId: "SEC-RAND-010",
        agent: "security",
        tool: "PRISM SAST (Semgrep Rules)",
        title: "Non-cryptographic Math.random() used in security-sensitive context",
        description: "Math.random() is predictable and should not generate tokens, session IDs, API keys, or verification codes.",
        severity: "medium",
        confidence: "medium",
        pattern: /(token|secret|session|otp|nonce|apiKey|password|reset).*Math\.random\s*\(|Math\.random\s*\(.*(token|secret|session|otp|nonce|apiKey)/i,
        recommendation: "Use crypto.randomBytes(), crypto.randomUUID(), or Web Crypto crypto.getRandomValues().",
        skipComments: true
      },
      {
        ruleId: "SEC-PROTO-011",
        agent: "security",
        tool: "PRISM SAST (Semgrep Rules)",
        title: "Potential prototype pollution vector",
        description: "Assigning properties using untrusted keys like __proto__ or constructor can mutate built-in object prototypes.",
        severity: "high",
        confidence: "medium",
        pattern: /(__proto__|\[['"]?constructor['"]?\]\s*\[)/,
        recommendation: 'Guard dynamic object keys against "__proto__", "constructor", and "prototype", or use Map instead of plain objects.',
        skipComments: true
      }
    ];
    PERFORMANCE_RULES = [
      {
        ruleId: "PERF-SYNC-IO-001",
        agent: "performance",
        tool: "PRISM Performance Analyzer",
        title: "Synchronous blocking I/O call on runtime execution path",
        description: "Synchronous filesystem or subprocess calls block the Node.js event loop and stall concurrent user requests.",
        severity: "high",
        confidence: "high",
        pattern: /\b(readFileSync|writeFileSync|readdirSync|statSync|existsSync|appendFileSync|execSync)\s*\(/,
        excludePattern: /flush|persistToDisk|loadFromDisk|vite\.config|cli/i,
        recommendation: "Prefer async non-blocking fs/promises APIs (readFile, writeFile, stat) inside request handlers.",
        skipComments: true
      },
      {
        ruleId: "PERF-SQL-STAR-002",
        agent: "performance",
        tool: "PRISM Performance Analyzer",
        title: "Unbounded SELECT * query without explicit column selection or LIMIT",
        description: "Fetching all columns without row bounds can cause excessive memory consumption and slow database queries.",
        severity: "medium",
        confidence: "medium",
        pattern: /SELECT\s+\*\s+FROM\s+[a-zA-Z0-9_."`]+(?![\s\S]{0,60}\bLIMIT\b)/i,
        recommendation: "Select only needed columns and add an explicit LIMIT / pagination clause.",
        skipComments: true
      },
      {
        ruleId: "PERF-CLONE-003",
        agent: "performance",
        tool: "PRISM Performance Analyzer",
        title: "Expensive JSON.parse(JSON.stringify(...)) deep clone",
        description: "Serializing and reparsing entire objects via JSON is slow and blocks rendering on large state objects.",
        severity: "medium",
        confidence: "high",
        pattern: /JSON\.parse\s*\(\s*JSON\.stringify\s*\(/,
        recommendation: "Use structuredClone() or shallow immutable updates instead of JSON round-trip cloning.",
        skipComments: true
      },
      {
        ruleId: "PERF-NESTED-SCAN-004",
        agent: "performance",
        tool: "PRISM Performance Analyzer",
        title: "Potential O(n\xB2) nested array scan (.find/.includes inside .map/.forEach)",
        description: "Linear array lookups inside collection loops degrade quadratically as dataset sizes grow.",
        severity: "medium",
        confidence: "medium",
        pattern: /\.(map|forEach|filter)\s*\([^)]*=>[^;]*\.(find|includes|some|indexOf)\s*\(/,
        recommendation: "Pre-index the lookup collection in a Set or Map once before iterating for O(1) lookups.",
        skipComments: true
      },
      {
        ruleId: "PERF-REDOS-005",
        agent: "performance",
        tool: "PRISM Performance Analyzer",
        title: "Potentially catastrophic nested regex quantifier (ReDoS risk)",
        description: "Nested quantifiers like (.+)+ or (a+)* can trigger exponential backtracking on crafted input strings.",
        severity: "high",
        confidence: "medium",
        pattern: /\([^)]*[+*][^)]*\)[+*]/,
        excludePattern: /https?:\/\//,
        recommendation: "Simplify repeated group quantifiers or bound input length prior to regex evaluation.",
        skipComments: true
      }
    ];
    QUALITY_RULES = [
      {
        ruleId: "QUAL-CATCH-001",
        agent: "quality",
        tool: "PRISM Quality Analyzer",
        title: "Empty catch block silently swallows errors",
        description: "Swallowing exceptions without logging or recovery hides failures and complicates debugging intermittent bugs.",
        severity: "medium",
        confidence: "high",
        pattern: /\bcatch\s*(\([^)]*\))?\s*\{\s*\}/,
        recommendation: "Handle, recover, or log the failure context explicitly (without logging sensitive secrets).",
        skipComments: true
      },
      {
        ruleId: "QUAL-DEBUG-002",
        agent: "quality",
        tool: "PRISM Quality Analyzer",
        title: "Leftover debugger statement in source code",
        description: "Active debugger statements pause execution when developer tools are open.",
        severity: "low",
        confidence: "high",
        pattern: /^\s*debugger\s*;?\s*$/,
        recommendation: "Remove debugger statements before shipping to production.",
        skipComments: true
      },
      {
        ruleId: "QUAL-TS-ANY-003",
        agent: "quality",
        tool: "PRISM Quality Analyzer",
        title: 'Explicit "any" type escape bypasses TypeScript safety',
        description: "Using any disables static type checking and can hide runtime property mismatches.",
        severity: "low",
        confidence: "medium",
        pattern: /(:\s*any\b|\bas\s+any\b)/,
        languages: ["typescript", "tsx"],
        recommendation: "Replace any with unknown and explicit runtime narrowing or specific interfaces.",
        skipComments: true
      }
    ];
    SECRET_PATTERNS = [
      {
        ruleId: "SEC-GITLEAKS-001",
        title: "Exposed Google / Gemini API key",
        severity: "critical",
        confidence: "high",
        pattern: /AIza[0-9A-Za-z\-_]{35}/
      },
      {
        ruleId: "SEC-GITLEAKS-002",
        title: "Exposed AWS Access Key ID",
        severity: "critical",
        confidence: "high",
        pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/
      },
      {
        ruleId: "SEC-GITLEAKS-003",
        title: "Exposed GitHub Personal Access Token",
        severity: "critical",
        confidence: "high",
        pattern: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}\b|\bgithub_pat_[A-Za-z0-9_]{22,}\b/
      },
      {
        ruleId: "SEC-GITLEAKS-004",
        title: "Exposed Stripe secret or restricted key",
        severity: "critical",
        confidence: "high",
        pattern: /\b(?:sk|rk)_(?:live|test)_[0-9a-zA-Z]{20,}\b/
      },
      {
        ruleId: "SEC-GITLEAKS-005",
        title: "Exposed Slack token",
        severity: "critical",
        confidence: "high",
        pattern: /\bxox[baprs]-[0-9A-Za-z-]{10,}\b/
      },
      {
        ruleId: "SEC-GITLEAKS-006",
        title: "Private cryptographic key embedded in source file",
        severity: "critical",
        confidence: "high",
        pattern: /-----BEGIN (?:RSA |EC |OPENSSH |DSA |PGP )?PRIVATE KEY-----/
      },
      {
        ruleId: "SEC-GITLEAKS-007",
        title: "Database connection string with embedded password",
        severity: "critical",
        confidence: "high",
        pattern: /(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis):\/\/[^:\s'"`]+:[^@\s'"`]{4,}@[^/\s'"`]+/i
      },
      {
        ruleId: "SEC-GITLEAKS-008",
        title: "Hardcoded secret, password, or token literal",
        severity: "high",
        confidence: "medium",
        pattern: /\b(?:api_?key|secret_?key|jwt_?secret|private_?key|access_?token|auth_?token|db_?password|password)\b\s*[:=]\s*['"`]([A-Za-z0-9_/+=-]{14,})['"`]/i,
        needsEntropyCheck: true
      }
    ];
    SEVERITY_RANK = {
      critical: 0,
      high: 1,
      medium: 2,
      low: 3
    };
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
import crypto5 from "node:crypto";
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
  const verifier = crypto5.createVerify("RSA-SHA256");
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
import crypto6 from "node:crypto";
import { and, asc, desc, eq, gte, inArray } from "drizzle-orm";
function makeId(prefix) {
  return `${prefix}_${crypto6.randomBytes(8).toString("hex")}`;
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
      if (input.replaceFromMessageId) {
        const anchor = await db.select({ createdAt: messages.createdAt }).from(messages).where(
          and(
            eq(messages.id, input.replaceFromMessageId),
            eq(messages.conversationId, convId),
            eq(messages.userId, userRow.id)
          )
        ).limit(1);
        if (anchor[0]) {
          await db.delete(messages).where(
            and(
              eq(messages.conversationId, convId),
              eq(messages.userId, userRow.id),
              gte(messages.createdAt, anchor[0].createdAt)
            )
          );
        }
      }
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
    const userMsgId = `msg_${tsPrefix}_1_${crypto6.randomBytes(4).toString("hex")}`;
    const assistantMsgId = `msg_${tsPrefix}_2_${crypto6.randomBytes(4).toString("hex")}`;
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
  const codeStudioJsonParser = express.json({ limit: "2mb" });
  app.use((req, res, next) => {
    if (req.path.startsWith("/api/code/") || req.path === "/api/ai/providers/orchestrate") {
      codeStudioJsonParser(req, res, next);
    } else if (req.path === "/api/ai/chat" || req.path === "/api/ai/chat/stream" || req.path === "/api/saved" || req.path.startsWith("/api/projects")) {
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
    const aiStatus = getAiEngineStatus();
    res.json({
      ok: true,
      service: "prism-ai-auth",
      runtime: process.env["VERCEL"] === "1" ? "vercel-serverless" : "node-express",
      origin: getAppUrl(req),
      storage,
      authSecretConfigured: isAuthSecretConfigured(),
      emailDeliveryConfigured: isEmailDeliveryConfigured(),
      ai: {
        configured: aiStatus.configured,
        model: aiStatus.model
      }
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
  app.get("/api/ai/health", requireAuth, async (req, res) => {
    const force = req.query["refresh"] === "1" || req.query["refresh"] === "true";
    try {
      const health = await checkAiHealth({ force });
      res.json({ ok: true, health });
    } catch {
      res.status(503).json({
        ok: false,
        error: "Unable to check AI service status right now."
      });
    }
  });
  app.get("/api/ai/providers", requireAuth, async (req, res) => {
    const force = req.query["refresh"] === "1" || req.query["refresh"] === "true";
    try {
      const providers = await getAllAiProviderStatuses(force);
      res.json({ ok: true, providers });
    } catch {
      res.status(503).json({ ok: false, error: "Unable to verify AI provider readiness." });
    }
  });
  app.post("/api/ai/providers/orchestrate", requireSameOrigin, requireAuth, async (req, res) => {
    const user = res.locals["user"];
    const useSql = isCloudSqlConfigured();
    if (!useSql) await syncWorkspaceFromRemote();
    if (!checkRateLimit(`ai_orch:${user.id}`, 25, 5 * 60 * 1e3)) {
      res.status(429).json({
        error: "Too many multi-provider requests in a short window. Please wait a moment.",
        code: "RATE_LIMITED",
        retryable: true
      });
      return;
    }
    const rawMode = typeof req.body?.providerMode === "string" ? req.body.providerMode : "gemini";
    const validModes = ["all", "gemini", "groq", "openrouter", "cloudflare"];
    const providerMode = validModes.includes(rawMode) ? rawMode : "gemini";
    const prompt = typeof req.body?.prompt === "string" ? req.body.prompt.trim() : "";
    if (!prompt) {
      res.status(400).json({ error: "Please enter a message before sending.", code: "EMPTY_PROMPT" });
      return;
    }
    if (prompt.length > 16e3) {
      res.status(400).json({ error: "Prompt is too long (maximum 16,000 characters)." });
      return;
    }
    const rawHistory = Array.isArray(req.body?.history) ? req.body.history : [];
    const history = [];
    for (const item of rawHistory.slice(-14)) {
      if (typeof item !== "object" || item === null) continue;
      const rec = item;
      const role = rec["role"] === "user" || rec["role"] === "assistant" ? rec["role"] : null;
      const content = typeof rec["content"] === "string" ? rec["content"].trim() : "";
      if (role && content) history.push({ role, content: content.slice(0, 12e3) });
    }
    const codeContext = typeof req.body?.codeContext === "string" ? req.body.codeContext.trim().slice(0, 48e3) : "";
    const systemPrompt = codeContext ? `You are PRISM AI inside an integrated code review and software engineering studio.

Active Workspace Code Context:
${codeContext}` : "You are PRISM AI inside an integrated software engineering studio. Provide accurate, grounded engineering answers.";
    const conversationId = typeof req.body?.conversationId === "string" && req.body.conversationId.trim() ? req.body.conversationId.trim() : null;
    const projectId = typeof req.body?.projectId === "string" && req.body.projectId.trim() ? req.body.projectId.trim() : null;
    const abortController = new AbortController();
    res.on("close", () => {
      if (!res.writableEnded) abortController.abort();
    });
    try {
      const result = await orchestrateAiProviders({
        mode: providerMode,
        prompt,
        systemPrompt,
        history,
        signal: abortController.signal
      });
      const modelLabel = providerMode === "all" ? `All Providers (${result.providers.filter((p) => p.status === "completed").map((p) => p.label).join(" + ")})` : result.providers[0]?.model || providerMode;
      const saved = useSql ? await (await getSqlRepo()).sqlAppendConversationExchange({
        uid: user.id,
        conversationId,
        projectId,
        mode: "code",
        userPrompt: prompt,
        assistantReply: result.consolidatedText,
        model: modelLabel,
        durationMs: result.durationMs
      }) : await appendConversationExchange({
        userId: user.id,
        conversationId,
        priorMessages: history,
        projectId,
        mode: "code",
        userPrompt: prompt,
        assistantReply: result.consolidatedText,
        model: modelLabel,
        durationMs: result.durationMs
      });
      res.json({
        ok: true,
        result,
        conversation: saved.conversation,
        userMessage: saved.userMessage,
        assistantMessage: saved.assistantMessage
      });
    } catch (err) {
      if (abortController.signal.aborted) {
        if (!res.writableEnded) res.end();
        return;
      }
      if (err instanceof AiServiceError) {
        res.status(err.status).json({
          error: err.message,
          code: err.code,
          retryable: err.retryable
        });
        return;
      }
      console.error("Multi-provider orchestration error:", err);
      res.status(500).json({ error: "Unable to execute AI provider request right now." });
    }
  });
  app.post("/api/code/github/import", requireSameOrigin, requireAuth, async (req, res) => {
    const user = res.locals["user"];
    if (!checkRateLimit(`gh_import:${user.id}`, 15, 5 * 60 * 1e3)) {
      res.status(429).json({ error: "Too many GitHub imports. Please pause a moment." });
      return;
    }
    const repository = typeof req.body?.repository === "string" ? req.body.repository.trim() : "";
    const branch = typeof req.body?.branch === "string" ? req.body.branch.trim() : void 0;
    const rawPull = req.body?.pullNumber;
    const pullNumber = typeof rawPull === "number" && Number.isInteger(rawPull) && rawPull > 0 ? rawPull : typeof rawPull === "string" && /^\d+$/.test(rawPull.trim()) ? Number(rawPull.trim()) : void 0;
    const token = typeof req.body?.token === "string" ? req.body.token.trim() : void 0;
    if (!repository) {
      res.status(400).json({ error: "Enter a GitHub URL or owner/repo." });
      return;
    }
    try {
      const imported = await importGitHubRepository({ repository, branch, pullNumber, token });
      res.json({ ok: true, ...imported });
    } catch (err) {
      if (err instanceof AiServiceError) {
        res.status(err.status).json({ error: err.message, code: err.code });
        return;
      }
      console.error("GitHub import error:", err);
      res.status(502).json({ error: "Unable to import repository from GitHub." });
    }
  });
  app.post("/api/code/diff/parse", requireSameOrigin, requireAuth, async (req, res) => {
    const diffText = typeof req.body?.diffText === "string" ? req.body.diffText : "";
    if (!diffText.trim()) {
      res.status(400).json({ error: "Paste a unified git diff or code patch first." });
      return;
    }
    const files = parseUnifiedDiffToFiles(diffText);
    res.json({ ok: true, files });
  });
  app.post("/api/code/analyze", requireSameOrigin, requireAuth, async (req, res) => {
    const user = res.locals["user"];
    await syncWorkspaceFromRemote();
    if (!checkRateLimit(`code_scan:${user.id}`, 30, 5 * 60 * 1e3)) {
      res.status(429).json({ error: "Too many code review scans. Please pause a moment." });
      return;
    }
    const rawFiles = Array.isArray(req.body?.files) ? req.body.files : [];
    const files = rawFiles.filter(
      (f) => typeof f === "object" && f !== null && typeof f["path"] === "string" && typeof f["content"] === "string"
    ).slice(0, 80);
    if (files.length === 0) {
      res.status(400).json({ error: "Import or open at least one code file before running review." });
      return;
    }
    const sourceLabel = typeof req.body?.sourceLabel === "string" && req.body.sourceLabel.trim() ? req.body.sourceLabel.trim().slice(0, 120) : "Active Workspace";
    const includeAiSummary = req.body?.includeAiSummary !== false;
    const abortController = new AbortController();
    res.on("close", () => {
      if (!res.writableEnded) abortController.abort();
    });
    try {
      const report = await analyzeCodeProject({
        files,
        sourceLabel,
        includeAiSummary,
        signal: abortController.signal
      });
      await saveUserCodeReview(user.id, {
        scanId: report.scanId,
        sourceLabel: report.sourceLabel,
        analyzedAt: report.analyzedAt,
        durationMs: report.durationMs,
        filesScanned: report.filesScanned,
        summaryCounts: report.summaryCounts,
        ...report.aiSummary ? { aiSummary: report.aiSummary } : {}
      });
      res.json({ ok: true, report });
    } catch (err) {
      if (abortController.signal.aborted) {
        if (!res.writableEnded) res.end();
        return;
      }
      console.error("Code analysis error:", err);
      res.status(500).json({ error: "Unable to complete code review scan." });
    }
  });
  app.post("/api/code/fix", requireSameOrigin, requireAuth, async (req, res) => {
    const user = res.locals["user"];
    if (!checkRateLimit(`code_fix:${user.id}`, 30, 5 * 60 * 1e3)) {
      res.status(429).json({ error: "Too many fix generation requests. Please pause a moment." });
      return;
    }
    const filePath = typeof req.body?.filePath === "string" ? req.body.filePath.trim() : "";
    const fileContent = typeof req.body?.fileContent === "string" ? req.body.fileContent : "";
    const finding = req.body?.finding;
    if (!filePath || !fileContent || !finding || typeof finding["title"] !== "string") {
      res.status(400).json({ error: "File content and finding details are required to generate a fix." });
      return;
    }
    const validSeverities = ["critical", "high", "medium", "low"];
    const severity = validSeverities.includes(finding["severity"]) ? finding["severity"] : "medium";
    const abortController = new AbortController();
    res.on("close", () => {
      if (!res.writableEnded) abortController.abort();
    });
    try {
      const fix = await generateCodeFixSuggestion({
        filePath,
        fileContent: fileContent.slice(0, 9e4),
        finding: {
          id: typeof finding["id"] === "string" ? finding["id"] : "fnd",
          ruleId: typeof finding["ruleId"] === "string" ? finding["ruleId"] : "RULE",
          title: finding["title"],
          description: typeof finding["description"] === "string" ? finding["description"] : "",
          severity,
          startLine: Math.max(1, Number(finding["startLine"]) || 1),
          endLine: Math.max(1, Number(finding["endLine"]) || Number(finding["startLine"]) || 1),
          recommendation: typeof finding["recommendation"] === "string" ? finding["recommendation"] : ""
        },
        signal: abortController.signal
      });
      res.json({ ok: true, fix });
    } catch (err) {
      if (abortController.signal.aborted) {
        if (!res.writableEnded) res.end();
        return;
      }
      if (err instanceof AiServiceError) {
        res.status(err.status).json({ error: err.message, code: err.code, retryable: err.retryable });
        return;
      }
      console.error("Code fix generation error:", err);
      res.status(500).json({ error: "Unable to generate a code fix right now." });
    }
  });
  app.get("/api/code/reviews", requireAuth, async (_req, res) => {
    const user = res.locals["user"];
    try {
      await syncWorkspaceFromRemote();
      res.json({ ok: true, reviews: listUserCodeReviews(user.id) });
    } catch (err) {
      console.error("List code reviews error:", err);
      res.status(500).json({ error: "Unable to load review history." });
    }
  });
  app.delete("/api/code/reviews/:id", requireSameOrigin, requireAuth, async (req, res) => {
    const user = res.locals["user"];
    const scanId = String(req.params["id"] || "");
    try {
      await syncWorkspaceFromRemote();
      const deleted = await deleteUserCodeReview(user.id, scanId);
      if (!deleted) {
        res.status(404).json({ error: "Review record not found." });
        return;
      }
      res.json({ ok: true });
    } catch (err) {
      console.error("Delete code review error:", err);
      res.status(500).json({ error: "Unable to delete review record." });
    }
  });
  app.post("/api/ai/chat", requireSameOrigin, requireAuth, async (req, res) => {
    const useSql = isCloudSqlConfigured();
    if (!useSql) await syncWorkspaceFromRemote();
    const user = res.locals["user"];
    const requestId = createAiRequestId();
    res.setHeader("X-Request-Id", requestId);
    if (!checkRateLimit(`ai_chat:${user.id}`, 30, 5 * 60 * 1e3)) {
      res.status(429).json({
        error: "Too many AI requests in a short window. Please pause a moment.",
        code: "RATE_LIMITED",
        retryable: true,
        requestId
      });
      return;
    }
    const prompt = typeof req.body?.prompt === "string" ? req.body.prompt.trim() : "";
    if (!prompt) {
      res.status(400).json({ error: "Please enter a message before sending.", code: "EMPTY_PROMPT", requestId });
      return;
    }
    if (prompt.length > 16e3) {
      res.status(400).json({ error: "Prompt is too long (maximum 16,000 characters).", code: "PROMPT_TOO_LONG", requestId });
      return;
    }
    const mode = isValidWorkspaceMode(req.body?.mode) ? req.body.mode : "general";
    const speed = isValidSpeedMode(req.body?.speed) ? req.body.speed : "fast";
    const conversationId = typeof req.body?.conversationId === "string" && req.body.conversationId.trim() ? req.body.conversationId.trim() : null;
    const replaceFromMessageId = typeof req.body?.replaceFromMessageId === "string" && req.body.replaceFromMessageId.trim() ? req.body.replaceFromMessageId.trim() : null;
    const projectId = typeof req.body?.projectId === "string" && req.body.projectId.trim() ? req.body.projectId.trim() : null;
    const rawClientHistory = Array.isArray(req.body?.history) ? req.body.history : [];
    const clientHistory = [];
    for (const item of rawClientHistory.slice(-24)) {
      if (typeof item !== "object" || item === null) continue;
      const rec = item;
      const role = rec["role"] === "user" || rec["role"] === "assistant" ? rec["role"] : null;
      const content = typeof rec["content"] === "string" ? rec["content"].trim() : "";
      if (!role || !content) continue;
      clientHistory.push({ role, content: content.slice(0, 24e3) });
    }
    const conversationTitle = typeof req.body?.conversationTitle === "string" ? req.body.conversationTitle.trim() : void 0;
    let existingConv = null;
    try {
      if (conversationId) {
        existingConv = useSql ? await (await getSqlRepo()).sqlGetConversation(user.id, conversationId) : getUserConversation(user.id, conversationId);
        if (!existingConv && useSql) {
          res.status(404).json({ error: "Conversation not found.", code: "CONVERSATION_NOT_FOUND", requestId });
          return;
        }
      }
    } catch (err) {
      console.error("Conversation lookup error:", err);
      res.status(500).json({ error: "Unable to load conversation.", requestId });
      return;
    }
    let projectContext = null;
    const resolvedProjectId = projectId ?? existingConv?.projectId ?? null;
    try {
      if (resolvedProjectId) {
        const proj = useSql ? await (await getSqlRepo()).sqlGetProject(user.id, resolvedProjectId) : getUserProject(user.id, resolvedProjectId);
        if (!proj && useSql) {
          res.status(404).json({ error: "Selected project not found.", code: "PROJECT_NOT_FOUND", requestId });
          return;
        }
        if (proj) {
          projectContext = {
            name: proj.name,
            description: proj.description,
            notes: proj.notes
          };
        }
      }
    } catch (err) {
      console.error("Project lookup error:", err);
      res.status(500).json({ error: "Unable to load selected project.", requestId });
      return;
    }
    const rawAttachments = Array.isArray(req.body?.attachments) ? req.body.attachments : [];
    const attachments = [];
    let totalAttachmentChars = 0;
    for (const raw of rawAttachments.slice(0, 4)) {
      if (typeof raw !== "object" || raw === null) continue;
      const rec = raw;
      const name = typeof rec["name"] === "string" ? rec["name"].trim().slice(0, 120) : "";
      const content = typeof rec["content"] === "string" ? rec["content"] : "";
      const mimeType = typeof rec["mimeType"] === "string" ? rec["mimeType"].slice(0, 80) : "text/plain";
      if (!name || !content) continue;
      if (content.length > 1e5) {
        res.status(400).json({ error: `Attachment "${name}" exceeds the 100KB text limit.`, requestId });
        return;
      }
      totalAttachmentChars += content.length;
      if (totalAttachmentChars > 13e4) {
        res.status(413).json({
          error: "Combined attachments are too large. Keep total attached text under 130KB.",
          code: "CONTEXT_TOO_LARGE",
          requestId
        });
        return;
      }
      attachments.push({ name, mimeType, size: content.length, content });
    }
    let history = existingConv ? existingConv.messages.map((m) => ({ role: m.role, content: m.content })) : clientHistory;
    if (existingConv && replaceFromMessageId) {
      const cutIdx = existingConv.messages.findIndex((m) => m.id === replaceFromMessageId);
      if (cutIdx >= 0) {
        history = existingConv.messages.slice(0, cutIdx).map((m) => ({ role: m.role, content: m.content }));
      }
    }
    const abortController = new AbortController();
    res.on("close", () => {
      if (!res.writableEnded) {
        abortController.abort();
      }
    });
    try {
      const reply = await generatePrismReply({
        prompt,
        mode,
        speed,
        history,
        attachments,
        projectContext,
        signal: abortController.signal,
        requestId,
        endpoint: "/api/ai/chat"
      });
      const saved = useSql ? await (await getSqlRepo()).sqlAppendConversationExchange({
        uid: user.id,
        conversationId: existingConv?.id ?? null,
        replaceFromMessageId,
        projectId: resolvedProjectId,
        mode,
        userPrompt: prompt,
        attachmentNames: attachments.map((a) => a.name),
        assistantReply: reply.text,
        model: reply.model,
        durationMs: reply.durationMs
      }) : await appendConversationExchange({
        userId: user.id,
        conversationId: existingConv?.id ?? conversationId ?? null,
        conversationTitle,
        priorMessages: existingConv ? void 0 : clientHistory,
        replaceFromMessageId,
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
        requestId: reply.requestId,
        conversation: saved.conversation,
        userMessage: saved.userMessage,
        assistantMessage: saved.assistantMessage
      });
    } catch (err) {
      if (abortController.signal.aborted) {
        if (!res.writableEnded) res.end();
        return;
      }
      if (err instanceof AiServiceError) {
        res.status(err.status).json({
          error: err.message,
          code: err.code,
          retryable: err.retryable,
          requestId
        });
        return;
      }
      console.error("Unexpected AI route error:", err);
      res.status(500).json({ error: "PRISM AI could not process your request right now.", requestId });
    }
  });
  app.post("/api/ai/chat/stream", requireSameOrigin, requireAuth, async (req, res) => {
    const useSql = isCloudSqlConfigured();
    if (!useSql) await syncWorkspaceFromRemote();
    const user = res.locals["user"];
    const requestId = createAiRequestId();
    res.setHeader("X-Request-Id", requestId);
    if (!checkRateLimit(`ai_chat:${user.id}`, 45, 5 * 60 * 1e3)) {
      res.status(429).json({
        error: "Too many AI requests in a short window. Please pause a moment.",
        code: "RATE_LIMITED",
        retryable: true,
        requestId
      });
      return;
    }
    const prompt = typeof req.body?.prompt === "string" ? req.body.prompt.trim() : "";
    if (!prompt) {
      res.status(400).json({ error: "Please enter a message before sending.", code: "EMPTY_PROMPT", requestId });
      return;
    }
    if (prompt.length > 16e3) {
      res.status(400).json({ error: "Prompt is too long (maximum 16,000 characters).", code: "PROMPT_TOO_LONG", requestId });
      return;
    }
    const mode = isValidWorkspaceMode(req.body?.mode) ? req.body.mode : "general";
    const speed = isValidSpeedMode(req.body?.speed) ? req.body.speed : "fast";
    const voiceMode = req.body?.voiceMode === true;
    const conversationId = typeof req.body?.conversationId === "string" && req.body.conversationId.trim() ? req.body.conversationId.trim() : null;
    const replaceFromMessageId = typeof req.body?.replaceFromMessageId === "string" && req.body.replaceFromMessageId.trim() ? req.body.replaceFromMessageId.trim() : null;
    const projectId = typeof req.body?.projectId === "string" && req.body.projectId.trim() ? req.body.projectId.trim() : null;
    if (!getAiEngineStatus().configured) {
      res.status(422).json({
        error: "AI configuration is missing.",
        code: "MISSING_API_KEY",
        retryable: false,
        requestId
      });
      return;
    }
    const rawClientHistory = Array.isArray(req.body?.history) ? req.body.history : [];
    const clientHistory = [];
    for (const item of rawClientHistory.slice(-24)) {
      if (typeof item !== "object" || item === null) continue;
      const rec = item;
      const role = rec["role"] === "user" || rec["role"] === "assistant" ? rec["role"] : null;
      const content = typeof rec["content"] === "string" ? rec["content"].trim() : "";
      if (!role || !content) continue;
      clientHistory.push({ role, content: content.slice(0, 24e3) });
    }
    const conversationTitle = typeof req.body?.conversationTitle === "string" ? req.body.conversationTitle.trim() : void 0;
    let existingConv = null;
    try {
      if (conversationId) {
        existingConv = useSql ? await (await getSqlRepo()).sqlGetConversation(user.id, conversationId) : getUserConversation(user.id, conversationId);
        if (!existingConv && useSql) {
          res.status(404).json({ error: "Conversation not found.", code: "CONVERSATION_NOT_FOUND", requestId });
          return;
        }
      }
    } catch (err) {
      console.error("Stream conversation lookup error:", err);
      res.status(500).json({ error: "Unable to load conversation.", requestId });
      return;
    }
    let projectContext = null;
    const resolvedProjectId = projectId ?? existingConv?.projectId ?? null;
    try {
      if (resolvedProjectId) {
        const proj = useSql ? await (await getSqlRepo()).sqlGetProject(user.id, resolvedProjectId) : getUserProject(user.id, resolvedProjectId);
        if (!proj && useSql) {
          res.status(404).json({ error: "Selected project not found.", code: "PROJECT_NOT_FOUND", requestId });
          return;
        }
        if (proj) {
          projectContext = {
            name: proj.name,
            description: proj.description,
            notes: proj.notes
          };
        }
      }
    } catch (err) {
      console.error("Stream project lookup error:", err);
      res.status(500).json({ error: "Unable to load selected project.", requestId });
      return;
    }
    const rawAttachments = Array.isArray(req.body?.attachments) ? req.body.attachments : [];
    const attachments = [];
    let totalAttachmentChars = 0;
    for (const raw of rawAttachments.slice(0, 4)) {
      if (typeof raw !== "object" || raw === null) continue;
      const rec = raw;
      const name = typeof rec["name"] === "string" ? rec["name"].trim().slice(0, 120) : "";
      const content = typeof rec["content"] === "string" ? rec["content"] : "";
      const mimeType = typeof rec["mimeType"] === "string" ? rec["mimeType"].slice(0, 80) : "text/plain";
      if (!name || !content) continue;
      if (content.length > 1e5) {
        res.status(400).json({ error: `Attachment "${name}" exceeds the 100KB text limit.`, requestId });
        return;
      }
      totalAttachmentChars += content.length;
      if (totalAttachmentChars > 13e4) {
        res.status(413).json({
          error: "Combined attachments are too large. Keep total attached text under 130KB.",
          code: "CONTEXT_TOO_LARGE",
          requestId
        });
        return;
      }
      attachments.push({ name, mimeType, size: content.length, content });
    }
    let history = existingConv ? existingConv.messages.map((m) => ({ role: m.role, content: m.content })) : clientHistory;
    if (existingConv && replaceFromMessageId) {
      const cutIdx = existingConv.messages.findIndex((m) => m.id === replaceFromMessageId);
      if (cutIdx >= 0) {
        history = existingConv.messages.slice(0, cutIdx).map((m) => ({ role: m.role, content: m.content }));
      }
    }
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
    const heartbeatTimer = setInterval(() => {
      if (streamClosed || res.writableEnded) {
        clearInterval(heartbeatTimer);
        return;
      }
      try {
        res.write(": keepalive\n\n");
      } catch {
        clearInterval(heartbeatTimer);
      }
    }, 8e3);
    heartbeatTimer.unref?.();
    res.on("close", () => {
      clearInterval(heartbeatTimer);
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
        requestId,
        endpoint: "/api/ai/chat/stream",
        onEvent: (ev) => sendSse(ev)
      });
      if (result.text) {
        const saved = useSql ? await (await getSqlRepo()).sqlAppendConversationExchange({
          uid: user.id,
          conversationId: existingConv?.id ?? null,
          replaceFromMessageId,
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
          conversationId: existingConv?.id ?? conversationId ?? null,
          conversationTitle,
          priorMessages: existingConv ? void 0 : clientHistory,
          replaceFromMessageId,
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
          requestId: result.requestId,
          aborted: result.aborted,
          durationMs: result.durationMs,
          conversation: saved.conversation,
          userMessage: saved.userMessage,
          assistantMessage: saved.assistantMessage
        });
      } else if (!result.aborted) {
        sendSse({
          type: "error",
          error: "AI returned an invalid response. Please retry.",
          code: "INVALID_AI_RESPONSE",
          retryable: true,
          status: 502,
          requestId
        });
      } else {
        sendSse({
          type: "done",
          requestId: result.requestId,
          aborted: true,
          durationMs: result.durationMs
        });
      }
    } catch (err) {
      if (err instanceof AiServiceError) {
        sendSse({
          type: "error",
          error: err.message,
          code: err.code,
          retryable: err.retryable,
          status: err.status,
          requestId
        });
      } else {
        console.error("Unexpected AI stream route error:", err);
        sendSse({
          type: "error",
          error: "AI service temporarily unavailable. Please retry.",
          code: "AI_UPSTREAM_UNAVAILABLE",
          retryable: true,
          status: 503,
          requestId
        });
      }
    } finally {
      clearInterval(heartbeatTimer);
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
    init_aiProviders();
    init_codeAnalysisEngine();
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
