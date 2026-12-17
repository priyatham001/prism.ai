var __defProp = Object.defineProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};

// server/createAuthApp.ts
import "dotenv/config";
import express from "express";
import cookieParser from "cookie-parser";

// server/authStore.ts
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
var STATE_TTL_MS = 10 * 60 * 1e3;
var MAX_PENDING_STATES = 1e3;
var SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1e3;
var MAX_SESSIONS = 5e3;
var VERIFY_TOKEN_TTL_MS = 60 * 60 * 1e3;
var RESET_TOKEN_TTL_MS = 30 * 60 * 1e3;
var MAX_ACTION_TOKENS = 2e3;
var MAX_REVOKED_SESSIONS = 5e3;
var KV_STATE_KEY = "prism_ai:auth_db:v1";
var STATE_COOKIE_NAME = "prism_oauth_state_nonce";
var SESSION_COOKIE_NAME = "prism_session";
var isVercel = process.env["VERCEL"] === "1" || Boolean(process.env["VERCEL_ENV"]);
var DATA_DIR = isVercel ? "/tmp/prism-ai-data" : path.resolve(process.cwd(), ".data");
var DB_FILE = path.join(DATA_DIR, "prism-auth-db.json");
var LOCAL_SECRET_FILE = path.join(DATA_DIR, ".auth-secret");
function loadOrCreateLocalFallbackSecret() {
  if (isVercel) {
    return crypto.randomBytes(32);
  }
  try {
    if (fs.existsSync(LOCAL_SECRET_FILE)) {
      const hex = fs.readFileSync(LOCAL_SECRET_FILE, "utf8").trim();
      if (/^[0-9a-f]{64}$/i.test(hex)) {
        return Buffer.from(hex, "hex");
      }
    }
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const secret = crypto.randomBytes(32);
    fs.writeFileSync(LOCAL_SECRET_FILE, secret.toString("hex"), { mode: 384 });
    return secret;
  } catch {
    return crypto.randomBytes(32);
  }
}
var globalRef = globalThis;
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
      fallbackSecret: loadOrCreateLocalFallbackSecret(),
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
function encryptSensitiveValue(plaintext) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", getEncryptionKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `ev1.${iv.toString("base64url")}.${authTag.toString("base64url")}.${ciphertext.toString("base64url")}`;
}
function decryptSensitiveValue(sealed) {
  if (!sealed || !sealed.startsWith("ev1.")) return null;
  const parts = sealed.split(".");
  if (parts.length !== 4) return null;
  try {
    const iv = Buffer.from(parts[1], "base64url");
    const authTag = Buffer.from(parts[2], "base64url");
    const ciphertext = Buffer.from(parts[3], "base64url");
    const decipher = crypto.createDecipheriv("aes-256-gcm", getEncryptionKey(), iv);
    decipher.setAuthTag(authTag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}
function signEphemeralPayload(payload) {
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = crypto.createHmac("sha256", getSigningKey()).update(encoded).digest("base64url");
  return `${encoded}.${sig}`;
}
function verifyEphemeralPayload(token) {
  const dot = token.indexOf(".");
  if (dot <= 0) return null;
  const encoded = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  const expected = crypto.createHmac("sha256", getSigningKey()).update(encoded).digest("base64url");
  const sigBuf = Buffer.from(sig, "utf8");
  const expBuf = Buffer.from(expected, "utf8");
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  try {
    return JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
  } catch {
    return null;
  }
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
function createOAuthState(provider, usePkce) {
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
    return { valid: false, codeVerifier: null };
  }
  const store = getStore();
  const now = Date.now();
  for (const [k, exp] of store.consumedOAuthJtis.entries()) {
    if (exp <= now) store.consumedOAuthJtis.delete(k);
  }
  const decrypted = decryptOAuthState(incomingState);
  if (!decrypted) {
    return { valid: false, codeVerifier: null };
  }
  if (store.consumedOAuthJtis.has(decrypted.jti)) {
    return { valid: false, codeVerifier: null };
  }
  store.pendingOAuthStates.delete(decrypted.jti);
  store.consumedOAuthJtis.set(decrypted.jti, decrypted.exp);
  if (decrypted.provider !== expectedProvider || decrypted.exp <= now) {
    return { valid: false, codeVerifier: null };
  }
  const actualNonceHash = sha256Hex(cookieNonce);
  if (!constantTimeEqualHex(decrypted.nonceHash, actualNonceHash)) {
    return { valid: false, codeVerifier: null };
  }
  if (getKvConfig()) {
    await flushStore();
  }
  return { valid: true, codeVerifier: decrypted.codeVerifier };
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
  if (!originHeader) return false;
  let normalizedOrigin;
  try {
    normalizedOrigin = new URL(originHeader).origin;
  } catch {
    return false;
  }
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
  return allowed.has(normalizedOrigin);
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

// server/oauthProviders.ts
var PROVIDERS = {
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
  const { provider, code, codeVerifier, appleUserJson, req } = params;
  const { clientId, clientSecret } = getProviderCredentials(provider);
  const redirectUri = getRedirectUri(provider, req);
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

// server/aiService.ts
import { GoogleGenAI, ThinkingLevel } from "@google/genai";
var AiServiceError = class extends Error {
  constructor(message, status, code) {
    super(message);
    this.name = "AiServiceError";
    this.status = status;
    this.code = code;
  }
};
var PRISM_AI_MODEL = "gemini-3.5-flash-lite";
var MODE_INSTRUCTIONS = {
  general: "You are PRISM AI, a principal software architect, security engineer, and AI developer assistant. You understand general programming questions, repository architectures, Git commits, pull requests, unified diffs, security vulnerabilities, performance bottlenecks, code quality, and debugging. Give direct, evidence-based answers referencing exact file paths and lines when repository context is provided.",
  code: "You are PRISM AI in Code & Architecture mode. Provide production-ready fixes, security remediations, performance optimizations, and clear explanations referencing exact files, symbols, and line numbers from attached repositories, PRs, or diffs.",
  writing: "You are PRISM AI in Writing mode. Produce crisp, natural, audience-appropriate technical documentation, PR summaries, or edits with strong clarity and flow.",
  analyze: "You are PRISM AI in Deep Analysis mode. Audit codebases, pull requests, unified diffs, and logs thoroughly for bugs, security risks, performance bottlenecks, and architectural trade-offs with concrete evidence."
};
var VOICE_ADDENDUM = "\n\nVoice conversation mode is active: reply naturally, warmly, and concisely in 2 to 4 crisp spoken sentences unless the user explicitly asks for a long explanation. Avoid markdown tables, raw URLs, or code fences unless requested.";
var cachedClient = null;
function getConfiguredApiKey() {
  const key = (process.env["GEMINI_API_KEY"] || "").trim();
  if (!key || key === "MY_GEMINI_API_KEY") return null;
  return key;
}
function getGenAiClient() {
  const apiKey = getConfiguredApiKey();
  if (!apiKey) {
    throw new AiServiceError(
      "AI responses require GEMINI_API_KEY in your server environment variables.",
      422,
      "MISSING_API_KEY"
    );
  }
  if (!cachedClient || cachedClient.apiKey !== apiKey) {
    cachedClient = {
      apiKey,
      ai: new GoogleGenAI({
        apiKey,
        httpOptions: {
          headers: { "User-Agent": "aistudio-build" }
        }
      })
    };
  }
  return cachedClient.ai;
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
  const ai = getGenAiClient();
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
  const ai = getGenAiClient();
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
async function generateStructuredAiJson(params) {
  const ai = getGenAiClient();
  try {
    const response = await ai.models.generateContent({
      model: PRISM_AI_MODEL,
      contents: params.prompt,
      config: {
        systemInstruction: params.systemInstruction,
        responseMimeType: "application/json",
        responseSchema: params.responseSchema,
        temperature: 0.15,
        thinkingConfig: {
          thinkingLevel: ThinkingLevel.LOW
        }
      }
    });
    const raw = (response.text || "").trim();
    if (!raw) {
      throw new AiServiceError("Empty structured AI output.", 500, "EMPTY_RESPONSE");
    }
    return JSON.parse(raw);
  } catch (err) {
    throw mapProviderError(err);
  }
}
async function explainReviewFindingWithAi(params) {
  const ai = getGenAiClient();
  const prompt = [
    `Finding: ${params.title}`,
    `Location: ${params.filePath} lines ${params.lineStart}-${params.lineEnd}`,
    `Current summary: ${params.explanation}`,
    `Current fix hint: ${params.suggestedFix}`,
    params.reviewerQuestion ? `Reviewer question: ${params.reviewerQuestion}` : "",
    "",
    "Relevant code context:",
    "```",
    params.fileSnippet.slice(0, 6e3),
    "```",
    "",
    "Provide a concise engineering explanation of why this issue matters, edge cases, and a concrete corrected code snippet."
  ].filter(Boolean).join("\n");
  try {
    const response = await ai.models.generateContent({
      model: PRISM_AI_MODEL,
      contents: prompt,
      config: {
        systemInstruction: "You are PRISM AI Principal Reviewer. Explain code findings clearly using verified context only, and provide an actionable minimal fix.",
        temperature: 0.25
      }
    });
    const text2 = (response.text || "").trim();
    if (!text2) {
      throw new AiServiceError("AI did not generate an explanation.", 500, "EMPTY_RESPONSE");
    }
    return text2;
  } catch (err) {
    throw mapProviderError(err);
  }
}

// server/githubService.ts
import crypto3 from "node:crypto";
import fs2 from "node:fs";
import path2 from "node:path";

// server/zipImportService.ts
import crypto2 from "node:crypto";
import { unzipSync } from "fflate";
var IMPORT_LIMITS = {
  MAX_ZIP_BYTES: 15 * 1024 * 1024,
  // 15 MB encoded archive
  MAX_UNCOMPRESSED_BYTES: 6 * 1024 * 1024,
  // 6 MB extracted source total
  MAX_ZIP_ENTRIES: 2e3,
  MAX_FILES_PER_IMPORT: 120,
  MAX_FILE_BYTES: 220 * 1024,
  // 220 KB per source file
  MAX_DIFF_BYTES: 1500 * 1024
  // 1.5 MB unified diff
};
var IGNORED_DIRECTORIES = /* @__PURE__ */ new Set([
  "node_modules",
  ".git",
  ".next",
  ".nuxt",
  ".svelte-kit",
  "dist",
  "build",
  "coverage",
  ".turbo",
  ".cache",
  ".venv",
  "venv",
  "__pycache__",
  "target",
  "vendor"
]);
var BINARY_EXTENSIONS = /* @__PURE__ */ new Set([
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "ico",
  "bmp",
  "tiff",
  "avif",
  "woff",
  "woff2",
  "ttf",
  "eot",
  "otf",
  "mp3",
  "wav",
  "ogg",
  "mp4",
  "webm",
  "mov",
  "pdf",
  "zip",
  "tar",
  "gz",
  "bz2",
  "xz",
  "7z",
  "rar",
  "exe",
  "dll",
  "so",
  "dylib",
  "bin",
  "class",
  "jar",
  "war",
  "wasm",
  "pyc",
  "sqlite",
  "db"
]);
var LOCKFILE_NAMES = /* @__PURE__ */ new Set([
  "package-lock.json",
  "yarn.lock",
  "pnpm-lock.yaml",
  "bun.lockb",
  "composer.lock",
  "poetry.lock",
  "cargo.lock",
  "gemfile.lock"
]);
function sanitizeArchivePath(rawPath) {
  const trimmed = String(rawPath || "").trim();
  if (!trimmed) {
    return { ok: false, reason: "Empty file path rejected." };
  }
  if (trimmed.includes("\0") || /[\u0001-\u001f]/.test(trimmed)) {
    return { ok: false, reason: `Unsafe control character in path: ${trimmed}` };
  }
  if (/^[a-zA-Z]:/.test(trimmed) || trimmed.startsWith("/") || trimmed.startsWith("\\")) {
    return { ok: false, reason: `Absolute path rejected (zip-slip protection): ${trimmed}` };
  }
  const normalized = trimmed.replace(/\\+/g, "/").replace(/\/+/g, "/").replace(/^\.\//, "");
  const segments = normalized.split("/").filter((s) => s.length > 0 && s !== ".");
  if (segments.length === 0) {
    return { ok: false, reason: "Empty path segments." };
  }
  for (const seg of segments) {
    if (seg === "..") {
      return { ok: false, reason: `Path traversal segment '..' rejected: ${trimmed}` };
    }
  }
  return { ok: true, path: segments.join("/") };
}
function checkFileExclusionReason(normalizedPath) {
  const parts = normalizedPath.toLowerCase().split("/");
  for (let i = 0; i < parts.length - 1; i++) {
    if (IGNORED_DIRECTORIES.has(parts[i])) {
      return `Excluded generated/vendor directory (${parts[i]})`;
    }
  }
  const baseName = parts[parts.length - 1];
  if (!baseName) return "Empty filename";
  if (baseName === ".env" || baseName.startsWith(".env.") && !baseName.endsWith(".example") && !baseName.endsWith(".sample") && !baseName.endsWith(".template")) {
    return `Sensitive environment file excluded (${baseName})`;
  }
  if (baseName === ".npmrc" || baseName === ".netrc" || baseName === ".pypirc" || baseName.startsWith("id_rsa") || baseName.startsWith("id_ed25519") || baseName.startsWith("id_dsa") || baseName.endsWith(".pem") || baseName.endsWith(".key") || baseName.endsWith(".p12") || baseName.endsWith(".pfx") || baseName.endsWith(".jks") || baseName.endsWith(".keystore") || baseName.endsWith(".kdbx") || baseName.endsWith(".json") && (baseName.includes("service-account") || baseName.includes("serviceaccount") || baseName.includes("credentials") || baseName.includes("firebase-adminsdk")) || baseName === ".auth-secret") {
    return `Sensitive credential/key file excluded (${baseName})`;
  }
  if (LOCKFILE_NAMES.has(baseName)) {
    return `Lockfile excluded (${baseName})`;
  }
  const dotIdx = baseName.lastIndexOf(".");
  const ext = dotIdx >= 0 ? baseName.slice(dotIdx + 1) : "";
  if (ext && BINARY_EXTENSIONS.has(ext)) {
    return `Unsupported binary/media file (.${ext})`;
  }
  if (baseName.endsWith(".min.js") || baseName.endsWith(".min.css")) {
    return `Minified bundle excluded (${baseName})`;
  }
  return null;
}
function detectLanguageFromPath(filePath) {
  const lower = filePath.toLowerCase();
  const base = lower.split("/").pop() || lower;
  if (base === "dockerfile") return "dockerfile";
  if (base === "makefile") return "makefile";
  const ext = base.includes(".") ? base.split(".").pop() || "" : "";
  switch (ext) {
    case "ts":
    case "tsx":
      return "typescript";
    case "js":
    case "jsx":
    case "mjs":
    case "cjs":
      return "javascript";
    case "py":
      return "python";
    case "go":
      return "go";
    case "rs":
      return "rust";
    case "java":
      return "java";
    case "kt":
    case "kts":
      return "kotlin";
    case "rb":
      return "ruby";
    case "php":
      return "php";
    case "cs":
      return "csharp";
    case "cpp":
    case "cc":
    case "c":
    case "h":
    case "hpp":
      return "cpp";
    case "sql":
      return "sql";
    case "json":
      return "json";
    case "yaml":
    case "yml":
      return "yaml";
    case "html":
    case "htm":
      return "html";
    case "css":
    case "scss":
    case "sass":
      return "css";
    case "md":
    case "mdx":
      return "markdown";
    case "sh":
    case "bash":
    case "zsh":
    case "ps1":
      return "shell";
    case "diff":
    case "patch":
      return "diff";
    default:
      return "text";
  }
}
function isProbablyBinaryBuffer(bytes) {
  const sampleLen = Math.min(bytes.length, 4096);
  let suspicious = 0;
  for (let i = 0; i < sampleLen; i++) {
    const b = bytes[i];
    if (b === 0) return true;
    if (b < 7 || b > 14 && b < 32 && b !== 27) {
      suspicious += 1;
    }
  }
  return sampleLen > 0 && suspicious / sampleLen > 0.08;
}
function deduplicatePath(candidate, seen) {
  if (!seen.has(candidate)) {
    seen.add(candidate);
    return candidate;
  }
  const slashIdx = candidate.lastIndexOf("/");
  const dir = slashIdx >= 0 ? candidate.slice(0, slashIdx + 1) : "";
  const name = slashIdx >= 0 ? candidate.slice(slashIdx + 1) : candidate;
  const dotIdx = name.lastIndexOf(".");
  const stem = dotIdx > 0 ? name.slice(0, dotIdx) : name;
  const ext = dotIdx > 0 ? name.slice(dotIdx) : "";
  let counter = 2;
  while (true) {
    const next = `${dir}${stem} (${counter})${ext}`;
    if (!seen.has(next)) {
      seen.add(next);
      return next;
    }
    counter += 1;
  }
}
function stripCommonZipRootFolder(paths) {
  if (paths.length < 2) return "";
  const firstSegments = paths.map((p) => {
    const idx = p.indexOf("/");
    return idx > 0 ? p.slice(0, idx) : "";
  });
  const candidate = firstSegments[0];
  if (!candidate) return "";
  if (firstSegments.every((seg) => seg === candidate)) {
    return `${candidate}/`;
  }
  return "";
}
function buildImportedEntry(rawPath, text2, seen, options) {
  const uniquePath = deduplicatePath(rawPath, seen);
  const normalizedText = text2.replace(/\r\n/g, "\n");
  const maxChars = IMPORT_LIMITS.MAX_FILE_BYTES;
  const truncated = normalizedText.length > maxChars;
  const content = truncated ? `${normalizedText.slice(0, maxChars)}
// [Truncated at ${maxChars} chars by PRISM AI import guard]` : normalizedText;
  const lines = content ? content.split("\n").length : 0;
  return {
    path: uniquePath,
    language: detectLanguageFromPath(uniquePath),
    size: Buffer.byteLength(content, "utf8"),
    lines,
    status: options?.status ?? "unchanged",
    content,
    ...options?.patch ? { patch: options.patch } : {},
    ...truncated ? { truncated: true } : {}
  };
}
var ImportValidationError = class extends Error {
  constructor(message, statusCode = 400) {
    super(message);
    this.statusCode = statusCode;
  }
};
function extractZipImport(params) {
  const rawBase64 = String(params.base64Zip || "").replace(/^data:[^;]+;base64,/, "").trim();
  if (!rawBase64) {
    throw new ImportValidationError("No ZIP archive payload provided.");
  }
  const zipBytes = Buffer.from(rawBase64, "base64");
  if (zipBytes.length === 0) {
    throw new ImportValidationError("Uploaded ZIP archive is empty.");
  }
  if (zipBytes.length > IMPORT_LIMITS.MAX_ZIP_BYTES) {
    throw new ImportValidationError(
      `ZIP archive exceeds the 15 MB limit (${(zipBytes.length / (1024 * 1024)).toFixed(1)} MB).`,
      413
    );
  }
  if (!(zipBytes[0] === 80 && zipBytes[1] === 75)) {
    throw new ImportValidationError("Invalid ZIP file signature.");
  }
  let totalDecodedBytes = 0;
  let inspectedCount = 0;
  let entries;
  try {
    entries = unzipSync(new Uint8Array(zipBytes), {
      filter(file) {
        inspectedCount += 1;
        if (inspectedCount > IMPORT_LIMITS.MAX_ZIP_ENTRIES) {
          throw new ImportValidationError(
            `ZIP archive has too many entries (max ${IMPORT_LIMITS.MAX_ZIP_ENTRIES}).`,
            413
          );
        }
        if (file.originalSize > IMPORT_LIMITS.MAX_FILE_BYTES * 4) {
          return false;
        }
        return !file.name.endsWith("/");
      }
    });
  } catch (err) {
    if (err instanceof ImportValidationError) throw err;
    throw new ImportValidationError(
      err instanceof Error ? `Failed to read ZIP archive: ${err.message}` : "Corrupt or unsupported ZIP archive."
    );
  }
  const rawNames = Object.keys(entries);
  const safePairs = [];
  const skippedReasons = [];
  let totalFilesSeen = 0;
  for (const name of rawNames) {
    if (name.endsWith("/")) continue;
    totalFilesSeen += 1;
    const pathCheck = sanitizeArchivePath(name);
    if (!pathCheck.ok) {
      skippedReasons.push(pathCheck.reason);
      continue;
    }
    safePairs.push({ safePath: pathCheck.path, bytes: entries[name] });
  }
  const commonPrefix = stripCommonZipRootFolder(safePairs.map((p) => p.safePath));
  const files = [];
  const seenPaths = /* @__PURE__ */ new Set();
  const decoder = new TextDecoder("utf-8", { fatal: false });
  for (const pair of safePairs) {
    const relativePath = commonPrefix && pair.safePath.startsWith(commonPrefix) ? pair.safePath.slice(commonPrefix.length) : pair.safePath;
    if (!relativePath) continue;
    const exclusion = checkFileExclusionReason(relativePath);
    if (exclusion) {
      if (skippedReasons.length < 30) skippedReasons.push(`${relativePath}: ${exclusion}`);
      continue;
    }
    if (pair.bytes.length > IMPORT_LIMITS.MAX_FILE_BYTES) {
      if (skippedReasons.length < 30) {
        skippedReasons.push(`${relativePath}: File exceeds ${Math.round(IMPORT_LIMITS.MAX_FILE_BYTES / 1024)} KB limit`);
      }
      continue;
    }
    if (isProbablyBinaryBuffer(pair.bytes)) {
      if (skippedReasons.length < 30) {
        skippedReasons.push(`${relativePath}: Binary content detected`);
      }
      continue;
    }
    totalDecodedBytes += pair.bytes.length;
    if (totalDecodedBytes > IMPORT_LIMITS.MAX_UNCOMPRESSED_BYTES) {
      skippedReasons.push("Reached 6 MB extracted source safety cap; remaining files skipped.");
      break;
    }
    if (files.length >= IMPORT_LIMITS.MAX_FILES_PER_IMPORT) {
      skippedReasons.push(`Reached ${IMPORT_LIMITS.MAX_FILES_PER_IMPORT}-file safety cap; remaining files skipped.`);
      break;
    }
    const decoded = decoder.decode(pair.bytes);
    files.push(buildImportedEntry(relativePath, decoded, seenPaths));
  }
  if (files.length === 0) {
    throw new ImportValidationError(
      skippedReasons[0] || "No readable source files were found inside the ZIP archive."
    );
  }
  const now = (/* @__PURE__ */ new Date()).toISOString();
  return {
    id: `imp_${crypto2.randomUUID()}`,
    userId: params.userId,
    sourceType: "zip",
    label: (params.archiveName || "archive.zip").replace(/\.zip$/i, ""),
    totalFiles: totalFilesSeen,
    includedFiles: files.length,
    skippedFiles: Math.max(0, totalFilesSeen - files.length),
    skippedReasons: skippedReasons.slice(0, 20),
    totalBytes: files.reduce((acc, f) => acc + f.size, 0),
    files,
    createdAt: now,
    updatedAt: now
  };
}
function buildIndividualFilesImport(params) {
  if (!Array.isArray(params.files) || params.files.length === 0) {
    throw new ImportValidationError("At least one source file is required.");
  }
  const files = [];
  const skippedReasons = [];
  const seen = /* @__PURE__ */ new Set();
  let totalBytes = 0;
  for (const item of params.files.slice(0, IMPORT_LIMITS.MAX_FILES_PER_IMPORT)) {
    const pathCheck = sanitizeArchivePath(item.name || "untitled.ts");
    if (!pathCheck.ok) {
      skippedReasons.push(pathCheck.reason);
      continue;
    }
    const exclusion = checkFileExclusionReason(pathCheck.path);
    if (exclusion) {
      skippedReasons.push(`${pathCheck.path}: ${exclusion}`);
      continue;
    }
    const rawContent = typeof item.content === "string" ? item.content : "";
    if (Buffer.byteLength(rawContent, "utf8") > IMPORT_LIMITS.MAX_FILE_BYTES * 2) {
      skippedReasons.push(`${pathCheck.path}: Exceeds single-file size limit`);
      continue;
    }
    const entry = buildImportedEntry(pathCheck.path, rawContent, seen);
    totalBytes += entry.size;
    if (totalBytes > IMPORT_LIMITS.MAX_UNCOMPRESSED_BYTES) {
      skippedReasons.push("Total import size exceeded 6 MB limit.");
      break;
    }
    files.push(entry);
  }
  if (files.length === 0) {
    throw new ImportValidationError(
      skippedReasons[0] || "No valid source files remained after security and format filtering."
    );
  }
  const now = (/* @__PURE__ */ new Date()).toISOString();
  return {
    id: `imp_${crypto2.randomUUID()}`,
    userId: params.userId,
    sourceType: params.sourceType ?? "files",
    label: params.label?.trim() || (files.length === 1 ? files[0].path : `${files.length} uploaded source files`),
    totalFiles: params.files.length,
    includedFiles: files.length,
    skippedFiles: Math.max(0, params.files.length - files.length),
    skippedReasons: skippedReasons.slice(0, 20),
    totalBytes,
    files,
    createdAt: now,
    updatedAt: now
  };
}
function parseUnifiedDiffImport(params) {
  const raw = String(params.rawDiff || "").replace(/\r\n/g, "\n").trim();
  if (!raw) {
    throw new ImportValidationError("Diff content cannot be empty.");
  }
  if (Buffer.byteLength(raw, "utf8") > IMPORT_LIMITS.MAX_DIFF_BYTES) {
    throw new ImportValidationError("Diff exceeds 1.5 MB limit.", 413);
  }
  const lines = raw.split("\n");
  const sections = [];
  let current = null;
  for (const line of lines) {
    const gitMatch = /^diff --git a\/(.+?) b\/(.+)$/.exec(line);
    if (gitMatch) {
      if (current) sections.push(current);
      current = {
        filePath: gitMatch[2] || gitMatch[1],
        patchLines: [line],
        status: "modified"
      };
      continue;
    }
    const plusMatch = /^\+\+\+\s+(?:b\/)?(.+)$/.exec(line);
    if (plusMatch && !current) {
      const candidate = plusMatch[1].trim();
      if (candidate !== "/dev/null") {
        current = {
          filePath: candidate,
          patchLines: [line],
          status: "modified"
        };
        continue;
      }
    }
    if (current) {
      if (/^new file mode/.test(line)) current.status = "added";
      else if (/^deleted file mode/.test(line)) current.status = "removed";
      else if (/^rename to\s+(.+)$/.test(line)) {
        const rm = /^rename to\s+(.+)$/.exec(line);
        if (rm) {
          current.filePath = rm[1].trim();
          current.status = "renamed";
        }
      }
      current.patchLines.push(line);
    }
  }
  if (current) sections.push(current);
  const files = [];
  const skippedReasons = [];
  const seen = /* @__PURE__ */ new Set();
  if (sections.length === 0) {
    files.push(
      buildImportedEntry("changes.diff", raw, seen, {
        status: "modified",
        patch: raw
      })
    );
  } else {
    for (const sec of sections.slice(0, IMPORT_LIMITS.MAX_FILES_PER_IMPORT)) {
      const pathCheck = sanitizeArchivePath(sec.filePath);
      if (!pathCheck.ok) {
        skippedReasons.push(pathCheck.reason);
        continue;
      }
      const exclusion = checkFileExclusionReason(pathCheck.path);
      if (exclusion) {
        skippedReasons.push(`${pathCheck.path}: ${exclusion}`);
        continue;
      }
      const patchText = sec.patchLines.join("\n");
      const reconstructedLines = [];
      for (const pl of sec.patchLines) {
        if (pl.startsWith("diff --git") || pl.startsWith("index ") || pl.startsWith("--- ") || pl.startsWith("+++ ") || pl.startsWith("new file") || pl.startsWith("deleted file")) {
          continue;
        }
        if (pl.startsWith("@@")) {
          reconstructedLines.push(`// ${pl}`);
        } else if (pl.startsWith("+")) {
          reconstructedLines.push(pl.slice(1));
        } else if (pl.startsWith(" ")) {
          reconstructedLines.push(pl.slice(1));
        }
      }
      const cleanCode = reconstructedLines.length > 0 ? reconstructedLines.join("\n") : patchText;
      files.push(
        buildImportedEntry(pathCheck.path, cleanCode, seen, {
          status: sec.status,
          patch: patchText
        })
      );
    }
  }
  if (files.length === 0) {
    throw new ImportValidationError(skippedReasons[0] || "No valid changed files in diff.");
  }
  const now = (/* @__PURE__ */ new Date()).toISOString();
  return {
    id: `imp_${crypto2.randomUUID()}`,
    userId: params.userId,
    sourceType: "diff",
    label: params.label?.trim() || `Diff (${files.length} file${files.length === 1 ? "" : "s"})`,
    totalFiles: sections.length || 1,
    includedFiles: files.length,
    skippedFiles: skippedReasons.length,
    skippedReasons: skippedReasons.slice(0, 20),
    totalBytes: files.reduce((sum, f) => sum + f.size, 0),
    files,
    rawDiff: raw.slice(0, 6e4),
    createdAt: now,
    updatedAt: now
  };
}

// server/githubService.ts
function getKvConfig2() {
  const url = (process.env["KV_REST_API_URL"] || process.env["UPSTASH_REDIS_REST_URL"] || "").trim().replace(/\/+$/, "");
  const token = (process.env["KV_REST_API_TOKEN"] || process.env["UPSTASH_REDIS_REST_TOKEN"] || "").trim();
  if (!url || !token) return null;
  return { url, token };
}
var GITHUB_KV_KEY = "prism:github_tokens:v1";
function getLocalTokenFilePath() {
  const baseDir = process.env["VERCEL"] ? "/tmp/prism-ai-data" : path2.resolve(process.cwd(), ".data");
  return path2.join(baseDir, "prism-github-tokens.json");
}
function getStore2() {
  if (!globalThis.__prismGitHubTokenStore) {
    globalThis.__prismGitHubTokenStore = {
      byUserId: /* @__PURE__ */ new Map(),
      initialized: false,
      initPromise: null
    };
  }
  return globalThis.__prismGitHubTokenStore;
}
async function ensureTokenStore() {
  const store = getStore2();
  if (store.initialized) return store;
  if (store.initPromise) {
    await store.initPromise;
    return store;
  }
  store.initPromise = (async () => {
    let entries = null;
    const kv = getKvConfig2();
    if (kv) {
      try {
        const res = await fetch(`${kv.url}/get/${encodeURIComponent(GITHUB_KV_KEY)}`, {
          headers: { Authorization: `Bearer ${kv.token}` },
          cache: "no-store"
        });
        if (res.ok) {
          const data = await res.json();
          if (data.result) entries = JSON.parse(data.result);
        }
      } catch {
        entries = null;
      }
    }
    if (!entries) {
      try {
        const p = getLocalTokenFilePath();
        if (fs2.existsSync(p)) {
          entries = JSON.parse(fs2.readFileSync(p, "utf8"));
        }
      } catch {
        entries = null;
      }
    }
    for (const item of entries || []) {
      if (item?.userId && item?.encryptedToken) {
        store.byUserId.set(item.userId, item);
      }
    }
    store.initialized = true;
  })();
  await store.initPromise;
  return store;
}
async function persistTokenStore(store) {
  const list = Array.from(store.byUserId.values());
  const kv = getKvConfig2();
  if (kv) {
    try {
      await fetch(`${kv.url}/set/${encodeURIComponent(GITHUB_KV_KEY)}`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${kv.token}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify(JSON.stringify(list))
      });
    } catch {
    }
  }
  try {
    const p = getLocalTokenFilePath();
    fs2.mkdirSync(path2.dirname(p), { recursive: true });
    fs2.writeFileSync(p, JSON.stringify(list, null, 2), { encoding: "utf8", mode: 384 });
  } catch {
  }
}
function getGitHubOAuthCredentials() {
  const clientId = (process.env["GITHUB_CLIENT_ID"] || process.env["GITHUB_OAUTH_CLIENT_ID"] || "").trim();
  const clientSecret = (process.env["GITHUB_CLIENT_SECRET"] || process.env["GITHUB_OAUTH_CLIENT_SECRET"] || "").trim();
  return {
    configured: Boolean(clientId && clientSecret),
    clientId,
    clientSecret
  };
}
function getGitHubConnectCallbackUrl(req) {
  return `${getAppUrl(req)}/api/github/callback`;
}
async function getGitHubConnectionStatus(userId, req) {
  const store = await ensureTokenStore();
  const rec = store.byUserId.get(userId);
  const { configured } = getGitHubOAuthCredentials();
  const decrypted = rec ? decryptSensitiveValue(rec.encryptedToken) : null;
  const validConnected = Boolean(rec && decrypted);
  return {
    oauthConfigured: configured,
    connected: validConnected,
    username: validConnected ? rec.username : null,
    avatarUrl: validConnected ? rec.avatarUrl : null,
    scopes: validConnected ? rec.scopes : [],
    callbackUrl: getGitHubConnectCallbackUrl(req)
  };
}
var GITHUB_STATE_COOKIE = "prism_gh_connect_state";
function buildGitHubConnectUrl(req, userId) {
  const creds = getGitHubOAuthCredentials();
  const callbackUrl = getGitHubConnectCallbackUrl(req);
  if (!creds.configured) {
    throw new ImportValidationError(
      `GitHub OAuth is not configured on this server. Set GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET with callback URL ${callbackUrl}. You can still import any public GitHub repository or PR URL directly.`,
      503
    );
  }
  const nonce = crypto3.randomBytes(20).toString("base64url");
  const state = signEphemeralPayload({
    v: 1,
    userId,
    nonce,
    exp: Date.now() + 10 * 60 * 1e3
  });
  const authUrl = new URL("https://github.com/login/oauth/authorize");
  authUrl.searchParams.set("client_id", creds.clientId);
  authUrl.searchParams.set("redirect_uri", callbackUrl);
  authUrl.searchParams.set("scope", "repo read:user");
  authUrl.searchParams.set("state", state);
  return { url: authUrl.toString(), stateNonce: nonce, callbackUrl };
}
async function completeGitHubConnectCallback(params) {
  const parsed = verifyEphemeralPayload(params.stateToken);
  if (!parsed || parsed.v !== 1 || !parsed.userId || parsed.exp < Date.now()) {
    throw new ImportValidationError("GitHub OAuth state expired or invalid.", 400);
  }
  if (params.cookieNonce && parsed.nonce !== params.cookieNonce) {
    throw new ImportValidationError("GitHub OAuth CSRF state mismatch.", 403);
  }
  const creds = getGitHubOAuthCredentials();
  if (!creds.configured) {
    throw new ImportValidationError("GitHub OAuth credentials missing on server.", 503);
  }
  const callbackUrl = getGitHubConnectCallbackUrl(params.req);
  const tokenRes = await fetch("https://github.com/login/oauth/access_token", {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      client_id: creds.clientId,
      client_secret: creds.clientSecret,
      code: params.code,
      redirect_uri: callbackUrl
    })
  });
  const tokenData = await tokenRes.json().catch(() => ({}));
  if (!tokenRes.ok || !tokenData.access_token) {
    throw new ImportValidationError(
      tokenData.error_description || "Failed to exchange GitHub authorization code.",
      401
    );
  }
  const userRes = await fetch("https://api.github.com/user", {
    headers: {
      Authorization: `Bearer ${tokenData.access_token}`,
      Accept: "application/vnd.github+json",
      "User-Agent": "PrismAI-Platform"
    }
  });
  if (!userRes.ok) {
    throw new ImportValidationError("Connected GitHub token could not read profile.", 401);
  }
  const ghUser = await userRes.json();
  const store = await ensureTokenStore();
  store.byUserId.set(parsed.userId, {
    userId: parsed.userId,
    username: ghUser.login || "github-user",
    avatarUrl: ghUser.avatar_url || null,
    scopes: (tokenData.scope || "").split(/[\s,]+/).filter(Boolean),
    encryptedToken: encryptSensitiveValue(tokenData.access_token),
    connectedAt: (/* @__PURE__ */ new Date()).toISOString()
  });
  await persistTokenStore(store);
  return {
    userId: parsed.userId,
    username: ghUser.login || "github-user"
  };
}
async function disconnectGitHubAccount(userId) {
  const store = await ensureTokenStore();
  store.byUserId.delete(userId);
  await persistTokenStore(store);
}
async function getUserGitHubToken(userId) {
  const store = await ensureTokenStore();
  const rec = store.byUserId.get(userId);
  if (!rec) return null;
  const token = decryptSensitiveValue(rec.encryptedToken);
  if (!token) {
    store.byUserId.delete(userId);
    return null;
  }
  return token;
}
function parseGitHubTarget(rawInput) {
  const trimmed = String(rawInput || "").trim();
  if (!trimmed) {
    throw new ImportValidationError("Enter a GitHub repository (owner/repo) or URL.");
  }
  let candidatePath = trimmed;
  if (/^https?:\/\//i.test(trimmed)) {
    let parsed;
    try {
      parsed = new URL(trimmed);
    } catch {
      throw new ImportValidationError("Invalid GitHub URL format.");
    }
    if (!/^(?:www\.)?github\.com$/i.test(parsed.hostname)) {
      throw new ImportValidationError("Only github.com URLs or owner/repo names are supported.");
    }
    candidatePath = parsed.pathname.replace(/^\/+|\/+$/g, "");
  }
  const parts = candidatePath.split("/").filter(Boolean);
  if (parts.length < 2) {
    throw new ImportValidationError('Specify repository as "owner/repo" or a full GitHub URL.');
  }
  const owner = parts[0];
  const repo = parts[1].replace(/\.git$/i, "");
  if (!/^[a-zA-Z0-9._-]+$/.test(owner) || !/^[a-zA-Z0-9._-]+$/.test(repo)) {
    throw new ImportValidationError("Invalid GitHub owner or repository name.");
  }
  const result = {
    owner,
    repo,
    fullName: `${owner}/${repo}`
  };
  if (parts[2] === "pull" && parts[3] && /^\d+$/.test(parts[3])) {
    result.prNumber = Number(parts[3]);
  } else if (parts[2] === "commit" && parts[3]) {
    result.commitSha = parts[3];
  } else if (parts[2] === "tree" && parts[3]) {
    result.branch = parts.slice(3).join("/");
  }
  return result;
}
async function githubApiJson(url, token, init) {
  const effectiveToken = token || (process.env["GITHUB_PUBLIC_TOKEN"] || "").trim() || null;
  const headers = {
    Accept: "application/vnd.github+json",
    "User-Agent": "PrismAI-Platform",
    "X-GitHub-Api-Version": "2022-11-28",
    ...init?.headers
  };
  if (effectiveToken) {
    headers["Authorization"] = `Bearer ${effectiveToken}`;
  }
  const res = await fetch(url, { ...init, headers });
  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    const ghMsg = errBody.message || res.statusText || "GitHub API error";
    if (res.status === 401) {
      throw new ImportValidationError(
        "GitHub authorization token expired or rejected. Reconnect your GitHub account.",
        401
      );
    }
    if (res.status === 403 && /rate limit/i.test(ghMsg)) {
      throw new ImportValidationError(
        "GitHub unauthenticated rate limit reached. Connect your GitHub account via OAuth for higher limits.",
        429
      );
    }
    if (res.status === 404) {
      throw new ImportValidationError(
        effectiveToken ? `GitHub resource not found or access not granted: ${ghMsg}` : "Repository or PR not found (if this is a private repository, connect GitHub OAuth first).",
        404
      );
    }
    throw new ImportValidationError(`GitHub API error (${res.status}): ${ghMsg}`, res.status);
  }
  const data = await res.json();
  return { data, headers: res.headers };
}
async function listRepositoriesForUser(params) {
  const token = await getUserGitHubToken(params.userId);
  const page = Math.max(1, params.page || 1);
  const perPage = Math.min(30, Math.max(5, params.perPage || 20));
  const query = (params.query || "").trim();
  if (token) {
    const url = `https://api.github.com/user/repos?sort=updated&affiliation=owner,collaborator,organization_member&per_page=100&page=${page}`;
    const { data } = await githubApiJson(url, token);
    const filtered = query ? data.filter(
      (r) => r.full_name.toLowerCase().includes(query.toLowerCase()) || (r.description || "").toLowerCase().includes(query.toLowerCase())
    ) : data;
    return {
      connected: true,
      hasMore: data.length === 100,
      repos: filtered.slice(0, perPage).map((r) => ({
        id: r.id,
        fullName: r.full_name,
        name: r.name,
        owner: r.owner.login,
        private: Boolean(r.private),
        defaultBranch: r.default_branch,
        description: r.description,
        language: r.language,
        updatedAt: r.updated_at,
        htmlUrl: r.html_url
      }))
    };
  }
  if (query && !query.includes("/")) {
    const url = `https://api.github.com/search/repositories?q=${encodeURIComponent(query)}&sort=stars&per_page=${perPage}&page=${page}`;
    const { data } = await githubApiJson(url, null);
    return {
      connected: false,
      hasMore: data.total_count > page * perPage,
      repos: (data.items || []).map((r) => ({
        id: r.id,
        fullName: r.full_name,
        name: r.name,
        owner: r.owner.login,
        private: Boolean(r.private),
        defaultBranch: r.default_branch,
        description: r.description,
        language: r.language,
        updatedAt: r.updated_at,
        htmlUrl: r.html_url
      }))
    };
  }
  if (query && query.includes("/")) {
    const parsed = parseGitHubTarget(query);
    const { data } = await githubApiJson(`https://api.github.com/repos/${parsed.owner}/${parsed.repo}`, null);
    return {
      connected: false,
      hasMore: false,
      repos: [
        {
          id: data.id,
          fullName: data.full_name,
          name: data.name,
          owner: data.owner.login,
          private: Boolean(data.private),
          defaultBranch: data.default_branch,
          description: data.description,
          language: data.language,
          updatedAt: data.updated_at,
          htmlUrl: data.html_url
        }
      ]
    };
  }
  return { connected: false, repos: [], hasMore: false };
}
async function listRepoBranches(userId, repoInput, page = 1) {
  const token = await getUserGitHubToken(userId);
  const target = parseGitHubTarget(repoInput);
  const { data } = await githubApiJson(
    `https://api.github.com/repos/${target.owner}/${target.repo}/branches?per_page=30&page=${Math.max(1, page)}`,
    token
  );
  return data.map((b) => ({
    name: b.name,
    sha: b.commit.sha,
    protected: Boolean(b.protected)
  }));
}
async function listRepoCommits(userId, repoInput, branch, page = 1) {
  const token = await getUserGitHubToken(userId);
  const target = parseGitHubTarget(repoInput);
  const shaParam = branch ? `&sha=${encodeURIComponent(branch)}` : "";
  const { data } = await githubApiJson(
    `https://api.github.com/repos/${target.owner}/${target.repo}/commits?per_page=20&page=${Math.max(1, page)}${shaParam}`,
    token
  );
  return data.map((c) => ({
    sha: c.sha,
    shortSha: c.sha.slice(0, 7),
    message: (c.commit.message || "").split("\n")[0],
    author: c.author?.login || c.commit.author?.name || "unknown",
    date: c.commit.author?.date || ""
  }));
}
async function listRepoPullRequests(userId, repoInput, state = "open", page = 1) {
  const token = await getUserGitHubToken(userId);
  const target = parseGitHubTarget(repoInput);
  const { data } = await githubApiJson(
    `https://api.github.com/repos/${target.owner}/${target.repo}/pulls?state=${state}&per_page=20&page=${Math.max(1, page)}`,
    token
  );
  return data.map((pr) => ({
    number: pr.number,
    title: pr.title,
    state: pr.state,
    headRef: pr.head?.ref || "",
    baseRef: pr.base?.ref || "",
    author: pr.user?.login || "unknown",
    updatedAt: pr.updated_at,
    htmlUrl: pr.html_url
  }));
}
async function fetchRawGitHubFileText(owner, repo, ref, filePath, token) {
  const encodedPath = filePath.split("/").map((seg) => encodeURIComponent(seg)).join("/");
  const effectiveToken = token || (process.env["GITHUB_PUBLIC_TOKEN"] || "").trim() || null;
  const headers = {
    Accept: "application/vnd.github.raw+json",
    "User-Agent": "PrismAI-Platform"
  };
  if (effectiveToken) {
    headers["Authorization"] = `Bearer ${effectiveToken}`;
  }
  const url = `https://api.github.com/repos/${owner}/${repo}/contents/${encodedPath}?ref=${encodeURIComponent(ref)}`;
  const res = await fetch(url, { headers });
  if (!res.ok) return null;
  const text2 = await res.text();
  if (text2.includes("\0")) return null;
  return text2;
}
async function importFromGitHub(params) {
  const token = await getUserGitHubToken(params.userId);
  const target = parseGitHubTarget(params.repo);
  const prNumber = params.prNumber ?? target.prNumber;
  const requestedCommit = params.commitSha ?? target.commitSha;
  const { data: repoMeta } = await githubApiJson(`https://api.github.com/repos/${target.owner}/${target.repo}`, token);
  const branch = params.branch || target.branch || repoMeta.default_branch;
  const skippedReasons = [];
  const files = [];
  const seen = /* @__PURE__ */ new Set();
  let totalFilesCount = 0;
  if (typeof prNumber === "number" && Number.isFinite(prNumber)) {
    const { data: prMeta } = await githubApiJson(`https://api.github.com/repos/${target.owner}/${target.repo}/pulls/${prNumber}`, token);
    const { data: changed } = await githubApiJson(
      `https://api.github.com/repos/${target.owner}/${target.repo}/pulls/${prNumber}/files?per_page=100`,
      token
    );
    totalFilesCount = changed.length;
    const headSha = prMeta.head.sha;
    let totalBytes2 = 0;
    for (const item of changed) {
      const pathCheck = sanitizeArchivePath(item.filename);
      if (!pathCheck.ok) {
        skippedReasons.push(pathCheck.reason);
        continue;
      }
      if (params.selectedPaths?.length && !params.selectedPaths.includes(pathCheck.path)) {
        continue;
      }
      const exclusion = checkFileExclusionReason(pathCheck.path);
      if (exclusion) {
        skippedReasons.push(`${pathCheck.path}: ${exclusion}`);
        continue;
      }
      if (files.length >= IMPORT_LIMITS.MAX_FILES_PER_IMPORT) {
        skippedReasons.push("Reached 120-file cap for PR analysis.");
        break;
      }
      let content = "";
      if (item.status !== "removed") {
        const fetched = await fetchRawGitHubFileText(
          target.owner,
          target.repo,
          headSha,
          pathCheck.path,
          token
        );
        content = fetched ?? item.patch ?? "";
      } else {
        content = item.patch || `// File removed in PR #${prNumber}`;
      }
      const entry = buildImportedEntry(pathCheck.path, content, seen, {
        status: item.status === "renamed" ? "modified" : item.status,
        patch: item.patch
      });
      totalBytes2 += entry.size;
      if (totalBytes2 > IMPORT_LIMITS.MAX_UNCOMPRESSED_BYTES) {
        skippedReasons.push("Reached 6 MB total PR content cap.");
        break;
      }
      files.push(entry);
    }
    if (files.length === 0) {
      throw new ImportValidationError(
        skippedReasons[0] || `No reviewable source files found in PR #${prNumber}.`
      );
    }
    const now2 = (/* @__PURE__ */ new Date()).toISOString();
    return {
      id: `imp_${crypto3.randomUUID()}`,
      userId: params.userId,
      sourceType: "github_pr",
      label: `${repoMeta.full_name} PR #${prNumber}`,
      repoFullName: repoMeta.full_name,
      branch: prMeta.head.ref,
      commitSha: headSha,
      prNumber,
      prTitle: prMeta.title,
      totalFiles: totalFilesCount,
      includedFiles: files.length,
      skippedFiles: Math.max(0, totalFilesCount - files.length),
      skippedReasons: skippedReasons.slice(0, 20),
      totalBytes: files.reduce((s, f) => s + f.size, 0),
      files,
      rawDiff: files.filter((f) => f.patch).map((f) => `--- ${f.path}
${f.patch}`).join("\n\n").slice(0, 6e4),
      createdAt: now2,
      updatedAt: now2
    };
  }
  if (requestedCommit) {
    const { data: commitData } = await githubApiJson(
      `https://api.github.com/repos/${target.owner}/${target.repo}/commits/${encodeURIComponent(requestedCommit)}`,
      token
    );
    const changed = commitData.files || [];
    totalFilesCount = changed.length;
    let totalBytes2 = 0;
    for (const item of changed) {
      const pathCheck = sanitizeArchivePath(item.filename);
      if (!pathCheck.ok) {
        skippedReasons.push(pathCheck.reason);
        continue;
      }
      const exclusion = checkFileExclusionReason(pathCheck.path);
      if (exclusion) {
        skippedReasons.push(`${pathCheck.path}: ${exclusion}`);
        continue;
      }
      if (files.length >= IMPORT_LIMITS.MAX_FILES_PER_IMPORT) break;
      const content = item.status !== "removed" ? await fetchRawGitHubFileText(
        target.owner,
        target.repo,
        commitData.sha,
        pathCheck.path,
        token
      ) ?? item.patch ?? "" : item.patch || "// File removed in commit";
      const entry = buildImportedEntry(pathCheck.path, content, seen, {
        status: item.status === "renamed" ? "modified" : item.status,
        patch: item.patch
      });
      totalBytes2 += entry.size;
      if (totalBytes2 > IMPORT_LIMITS.MAX_UNCOMPRESSED_BYTES) break;
      files.push(entry);
    }
    if (files.length === 0) {
      throw new ImportValidationError("No reviewable files found in commit.");
    }
    const now2 = (/* @__PURE__ */ new Date()).toISOString();
    return {
      id: `imp_${crypto3.randomUUID()}`,
      userId: params.userId,
      sourceType: "github_commit",
      label: `${repoMeta.full_name} @ ${commitData.sha.slice(0, 7)}`,
      repoFullName: repoMeta.full_name,
      branch,
      commitSha: commitData.sha,
      totalFiles: totalFilesCount,
      includedFiles: files.length,
      skippedFiles: Math.max(0, totalFilesCount - files.length),
      skippedReasons: skippedReasons.slice(0, 20),
      totalBytes: files.reduce((s, f) => s + f.size, 0),
      files,
      createdAt: now2,
      updatedAt: now2
    };
  }
  const { data: treeData } = await githubApiJson(
    `https://api.github.com/repos/${target.owner}/${target.repo}/git/trees/${encodeURIComponent(branch)}?recursive=1`,
    token
  );
  const blobs = (treeData.tree || []).filter((node) => node.type === "blob");
  totalFilesCount = blobs.length;
  const candidateFiles = [];
  for (const blob of blobs) {
    const pathCheck = sanitizeArchivePath(blob.path);
    if (!pathCheck.ok) {
      skippedReasons.push(pathCheck.reason);
      continue;
    }
    if (params.selectedPaths?.length && !params.selectedPaths.includes(pathCheck.path)) {
      continue;
    }
    const exclusion = checkFileExclusionReason(pathCheck.path);
    if (exclusion) {
      if (skippedReasons.length < 25) skippedReasons.push(`${pathCheck.path}: ${exclusion}`);
      continue;
    }
    if ((blob.size || 0) > IMPORT_LIMITS.MAX_FILE_BYTES) {
      if (skippedReasons.length < 25) skippedReasons.push(`${pathCheck.path}: Exceeds size limit`);
      continue;
    }
    candidateFiles.push({ path: pathCheck.path, size: blob.size || 0 });
  }
  const MAX_REPO_FILES_FETCH = params.selectedPaths?.length ? IMPORT_LIMITS.MAX_FILES_PER_IMPORT : 40;
  const toFetch = candidateFiles.slice(0, MAX_REPO_FILES_FETCH);
  if (candidateFiles.length > MAX_REPO_FILES_FETCH) {
    skippedReasons.push(
      `Imported first ${MAX_REPO_FILES_FETCH} of ${candidateFiles.length} eligible source files.`
    );
  }
  let totalBytes = 0;
  const batchSize = 6;
  for (let i = 0; i < toFetch.length; i += batchSize) {
    const batch = toFetch.slice(i, i + batchSize);
    const fetchedBatch = await Promise.all(
      batch.map(async (item) => {
        const text2 = await fetchRawGitHubFileText(
          target.owner,
          target.repo,
          branch,
          item.path,
          token
        );
        return { path: item.path, text: text2 };
      })
    );
    for (const res of fetchedBatch) {
      if (res.text === null) continue;
      const entry = buildImportedEntry(res.path, res.text, seen);
      totalBytes += entry.size;
      if (totalBytes > IMPORT_LIMITS.MAX_UNCOMPRESSED_BYTES) {
        skippedReasons.push("Reached 6 MB total repository source limit.");
        break;
      }
      files.push(entry);
    }
    if (totalBytes > IMPORT_LIMITS.MAX_UNCOMPRESSED_BYTES) break;
  }
  if (files.length === 0) {
    throw new ImportValidationError(
      skippedReasons[0] || `No readable source files found in ${repoMeta.full_name} (${branch}).`
    );
  }
  const now = (/* @__PURE__ */ new Date()).toISOString();
  return {
    id: `imp_${crypto3.randomUUID()}`,
    userId: params.userId,
    sourceType: "github_repo",
    label: `${repoMeta.full_name} (${branch})`,
    repoFullName: repoMeta.full_name,
    branch,
    commitSha: treeData.sha,
    totalFiles: totalFilesCount,
    includedFiles: files.length,
    skippedFiles: Math.max(0, totalFilesCount - files.length),
    skippedReasons: skippedReasons.slice(0, 20),
    totalBytes,
    files,
    createdAt: now,
    updatedAt: now
  };
}
async function publishPullRequestComment(params) {
  if (!params.confirmed) {
    throw new ImportValidationError(
      "Explicit confirmation is required before posting comments to GitHub.",
      400
    );
  }
  const token = await getUserGitHubToken(params.userId);
  if (!token) {
    throw new ImportValidationError(
      "Connect your GitHub account via OAuth before publishing Pull Request comments.",
      401
    );
  }
  const target = parseGitHubTarget(params.repoFullName);
  const trimmedBody = params.body.trim();
  if (!trimmedBody) {
    throw new ImportValidationError("Comment body cannot be empty.");
  }
  const { data } = await githubApiJson(
    `https://api.github.com/repos/${target.owner}/${target.repo}/issues/${params.prNumber}/comments`,
    token,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ body: trimmedBody })
    }
  );
  return {
    id: String(data.id),
    htmlUrl: data.html_url
  };
}

// server/importStore.ts
import fs3 from "node:fs";
import path3 from "node:path";
function getKvConfig3() {
  const url = (process.env["KV_REST_API_URL"] || process.env["UPSTASH_REDIS_REST_URL"] || "").trim().replace(/\/+$/, "");
  const token = (process.env["KV_REST_API_TOKEN"] || process.env["UPSTASH_REDIS_REST_TOKEN"] || "").trim();
  if (!url || !token) return null;
  return { url, token };
}
function getLocalDbPath() {
  const baseDir = process.env["VERCEL"] ? "/tmp/prism-ai-data" : path3.resolve(process.cwd(), ".data");
  return path3.join(baseDir, "prism-imports-db.json");
}
var KV_KEY = "prism:imports:v1";
async function kvGet() {
  const kv = getKvConfig3();
  if (!kv) return null;
  try {
    const res = await fetch(`${kv.url}/get/${encodeURIComponent(KV_KEY)}`, {
      headers: { Authorization: `Bearer ${kv.token}` },
      cache: "no-store"
    });
    if (!res.ok) return null;
    const data = await res.json();
    if (!data.result) return null;
    return JSON.parse(data.result);
  } catch {
    return null;
  }
}
async function kvSet(value) {
  const kv = getKvConfig3();
  if (!kv) return;
  try {
    await fetch(`${kv.url}/set/${encodeURIComponent(KV_KEY)}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${kv.token}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify(JSON.stringify(value))
    });
  } catch {
  }
}
function getStore3() {
  if (!globalThis.__prismImportStore) {
    globalThis.__prismImportStore = {
      importsById: /* @__PURE__ */ new Map(),
      reviewsById: /* @__PURE__ */ new Map(),
      initialized: false,
      initPromise: null
    };
  }
  return globalThis.__prismImportStore;
}
async function ensureInitialized() {
  const store = getStore3();
  if (store.initialized) return store;
  if (store.initPromise) {
    await store.initPromise;
    return store;
  }
  store.initPromise = (async () => {
    let loaded = await kvGet();
    if (!loaded) {
      try {
        const dbPath = getLocalDbPath();
        if (fs3.existsSync(dbPath)) {
          loaded = JSON.parse(fs3.readFileSync(dbPath, "utf8"));
        }
      } catch {
        loaded = null;
      }
    }
    if (loaded) {
      for (const imp of loaded.imports || []) {
        store.importsById.set(imp.id, imp);
      }
      for (const rev of loaded.reviews || []) {
        store.reviewsById.set(rev.id, rev);
      }
    }
    store.initialized = true;
  })();
  await store.initPromise;
  return store;
}
async function persistStore(store) {
  const imports = Array.from(store.importsById.values()).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 40);
  const reviews = Array.from(store.reviewsById.values()).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 60);
  const payload = { imports, reviews };
  await kvSet(payload);
  try {
    const dbPath = getLocalDbPath();
    fs3.mkdirSync(path3.dirname(dbPath), { recursive: true });
    fs3.writeFileSync(dbPath, JSON.stringify(payload, null, 2), "utf8");
  } catch {
  }
}
function toImportSummary(detail) {
  const { files: _files, rawDiff: _rawDiff, ...summary } = detail;
  return summary;
}
async function saveImportedWorkspace(detail) {
  const store = await ensureInitialized();
  store.importsById.set(detail.id, detail);
  await persistStore(store);
  return detail;
}
async function listUserImports(userId) {
  const store = await ensureInitialized();
  return Array.from(store.importsById.values()).filter((i) => i.userId === userId).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}
async function getUserImport(userId, importId) {
  const store = await ensureInitialized();
  const item = store.importsById.get(importId);
  if (!item || item.userId !== userId) return null;
  return item;
}
async function deleteUserImport(userId, importId) {
  const store = await ensureInitialized();
  const item = store.importsById.get(importId);
  if (!item || item.userId !== userId) return false;
  store.importsById.delete(importId);
  await persistStore(store);
  return true;
}
function recalculateReviewSummary(findings) {
  const summary = {
    total: findings.length,
    critical: 0,
    high: 0,
    medium: 0,
    low: 0,
    byAgent: {
      security: 0,
      performance: 0,
      quality: 0
    },
    accepted: 0,
    rejected: 0,
    reviewed: 0,
    falsePositive: 0
  };
  for (const f of findings) {
    summary[f.severity] += 1;
    summary.byAgent[f.agent] = (summary.byAgent[f.agent] || 0) + 1;
    if (f.humanDecision === "accepted") summary.accepted += 1;
    else if (f.humanDecision === "rejected") summary.rejected += 1;
    else if (f.humanDecision === "reviewed") summary.reviewed += 1;
    else if (f.humanDecision === "false_positive") summary.falsePositive += 1;
  }
  return summary;
}
async function saveReviewReport(report) {
  const store = await ensureInitialized();
  report.summary = recalculateReviewSummary(report.findings);
  store.reviewsById.set(report.id, report);
  await persistStore(store);
  return report;
}
async function listUserReviews(userId) {
  const store = await ensureInitialized();
  return Array.from(store.reviewsById.values()).filter((r) => r.userId === userId).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}
async function getUserReview(userId, reviewId) {
  const store = await ensureInitialized();
  const report = store.reviewsById.get(reviewId);
  if (!report || report.userId !== userId) return null;
  return report;
}
async function updateReviewFindingDecision(params) {
  const store = await ensureInitialized();
  const report = store.reviewsById.get(params.reviewId);
  if (!report || report.userId !== params.userId) return null;
  const target = report.findings.find((f) => f.id === params.findingId);
  if (!target) return null;
  const now = (/* @__PURE__ */ new Date()).toISOString();
  if (params.decision) target.humanDecision = params.decision;
  if (typeof params.reviewerNotes === "string") target.reviewerNotes = params.reviewerNotes.trim().slice(0, 2e3);
  if (typeof params.aiExplanation === "string") target.aiExplanation = params.aiExplanation;
  target.updatedAt = now;
  report.summary = recalculateReviewSummary(report.findings);
  report.updatedAt = now;
  await persistStore(store);
  return report;
}
async function recordPublishedPrComment(userId, reviewId, record) {
  const store = await ensureInitialized();
  const report = store.reviewsById.get(reviewId);
  if (!report || report.userId !== userId) return null;
  report.publishedComments = [record, ...report.publishedComments || []];
  report.updatedAt = (/* @__PURE__ */ new Date()).toISOString();
  await persistStore(store);
  return report;
}

// server/reviewCoordinator.ts
import crypto4 from "node:crypto";
import { Type } from "@google/genai";

// server/staticAnalyzers.ts
var REGEX_RULES = [
  // ---------------------------- SECURITY AGENT ----------------------------
  {
    agent: "security",
    ruleId: "SEC-001",
    category: "Exposed Credentials",
    title: "Potential hardcoded API key, token, or private key literal",
    severity: "critical",
    confidence: 0.94,
    pattern: /(?:AIza[0-9A-Za-z_-]{20,}|ghp_[0-9A-Za-z]{20,}|github_pat_[0-9A-Za-z_]{20,}|sk-[A-Za-z0-9]{20,}|-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----)/,
    redactMatch: true,
    explanation: "A secret token or private key pattern appears verbatim in source code, which risks credential leakage across repositories and client bundles.",
    suggestedFix: "Move secrets to server-side environment variables and revoke/rotate the exposed credential immediately."
  },
  {
    agent: "security",
    ruleId: "SEC-002",
    category: "Credential Handling",
    title: "Hardcoded password or secret assignment detected",
    severity: "high",
    confidence: 0.82,
    pattern: /\b(?:password|passwd|apiSecret|clientSecret|jwtSecret|dbPassword)\s*[:=]\s*['"`][^'"`\s]{6,}['"`]/i,
    excludeFiles: /(?:\.test\.|\.spec\.|mock|fixture|example)/i,
    redactMatch: true,
    explanation: "Hardcoding non-empty passwords or signing secrets in source files violates secret management best practices.",
    suggestedFix: "Read secrets from process.env at runtime on the server and keep only placeholder names in config templates."
  },
  {
    agent: "security",
    ruleId: "SEC-003",
    category: "Command Injection",
    title: "Dynamic command or shell execution pattern",
    severity: "critical",
    confidence: 0.89,
    pattern: /\b(?:execSync|exec|os\.system|subprocess\.(?:run|Popen|call))\s*\([^)]*(?:\$\{|\+|f['"]|shell\s*[:=]\s*true)/i,
    explanation: "Constructing shell commands with interpolated input or `shell: true` allows attackers to inject arbitrary OS commands.",
    suggestedFix: "Use parameterized argument arrays with `execFile`/`spawn` (`shell: false`) or strict allowlists instead of shell strings."
  },
  {
    agent: "security",
    ruleId: "SEC-004",
    category: "SQL Injection",
    title: "String-interpolated SQL query construction",
    severity: "critical",
    confidence: 0.87,
    pattern: /(?:\.(?:query|execute|raw)\s*\(\s*(?:`[^`]*\$\{|['"][^'"]*['"]\s*\+)|(?:`[^`]*(?:SELECT\b[^;\n]+\bFROM|INSERT\s+INTO|UPDATE\s+[A-Za-z_][A-Za-z0-9_]*\s+SET|DELETE\s+FROM)[^`]*\$\{))/i,
    explanation: "Interpolating variables directly into SQL query strings enables SQL injection attacks and unauthorized data access.",
    suggestedFix: "Use parameterized placeholders ($1, ?) or a query builder / ORM bound parameters."
  },
  {
    agent: "security",
    ruleId: "SEC-005",
    category: "XSS Vulnerability",
    title: "Unsafe raw HTML injection sink",
    severity: "high",
    confidence: 0.86,
    pattern: /(?:dangerouslySetInnerHTML\s*=|\.innerHTML\s*=|\bdocument\.write\s*\()/,
    explanation: "Writing unescaped HTML directly into the DOM opens Cross-Site Scripting (XSS) execution vectors if any user data reaches the sink.",
    suggestedFix: "Render structured JSX/textContent or sanitize untrusted HTML strictly (e.g. DOMPurify) before mounting."
  },
  {
    agent: "security",
    ruleId: "SEC-006",
    category: "Code Injection",
    title: "Dynamic code evaluation (`eval` / `new Function`)",
    severity: "high",
    confidence: 0.9,
    pattern: /\b(?:eval\s*\(|new\s+Function\s*\()/,
    explanation: "Evaluating dynamic strings as executable JavaScript bypasses CSP protections and creates remote code execution risk.",
    suggestedFix: "Replace `eval`/`new Function` with safe JSON parsing, explicit lookup maps, or a sandboxed expression evaluator."
  },
  {
    agent: "security",
    ruleId: "SEC-007",
    category: "Path Traversal",
    title: "Filesystem read/path construction directly from request input",
    severity: "high",
    confidence: 0.82,
    pattern: /(?:readFile|readFileSync|createReadStream|sendFile|path\.(?:join|resolve))\s*\([^)]*(?:req\.(?:params|query|body)|request\.|url\.searchParams)/,
    explanation: "Passing unvalidated request values directly into filesystem paths allows `../` traversal outside the intended directory.",
    suggestedFix: "Resolve the path and assert `resolved.startsWith(allowedBaseDir + path.sep)` after rejecting `..` and null bytes."
  },
  {
    agent: "security",
    ruleId: "SEC-008",
    category: "Weak Cryptography",
    title: "Insecure legacy hash or non-cryptographic randomness for security",
    severity: "medium",
    confidence: 0.78,
    pattern: /(?:createHash\s*\(\s*['"](?:md5|sha1)['"]\s*\)|hashlib\.(?:md5|sha1)\()/,
    explanation: "MD5 and SHA-1 are collision-vulnerable and unsuitable for password hashing, signatures, or security tokens.",
    suggestedFix: "Use SHA-256/SHA-512 for integrity digests and scrypt/argon2/bcrypt for password derivation."
  },
  // -------------------------- PERFORMANCE AGENT ---------------------------
  {
    agent: "performance",
    ruleId: "PERF-001",
    category: "Blocking I/O",
    title: "Synchronous filesystem or crypto call may block event loop",
    severity: "high",
    confidence: 0.85,
    pattern: /\b(?:fs\.)?(?:readFileSync|writeFileSync|readdirSync|statSync|pbkdf2Sync|scryptSync)\s*\(/,
    explanation: "Synchronous I/O or key derivation halts the Node.js event loop and stalls concurrent requests under load.",
    suggestedFix: "Prefer async `fs/promises` or async crypto variants outside one-time startup paths."
  },
  {
    agent: "performance",
    ruleId: "PERF-002",
    category: "Expensive Serialization",
    title: "Deep clone via `JSON.parse(JSON.stringify(...))`",
    severity: "medium",
    confidence: 0.82,
    pattern: /JSON\.parse\s*\(\s*JSON\.stringify\s*\(/,
    explanation: "Repeated full serialize+parse cloning blocks the main thread and allocates unnecessary intermediate strings/objects.",
    suggestedFix: "Use `structuredClone(...)` or targeted immutable shallow updates."
  },
  {
    agent: "performance",
    ruleId: "PERF-003",
    category: "Query Efficiency",
    title: "Unbounded SQL `SELECT *` query detected",
    severity: "medium",
    confidence: 0.77,
    pattern: /\bSELECT\s+\*\s+FROM\b(?![^;\n]*\bLIMIT\b)/i,
    explanation: "Fetching all columns without explicit projection or `LIMIT` increases database I/O, network payload, and memory pressure.",
    suggestedFix: "Select only required columns explicitly and apply `LIMIT` / cursor pagination."
  },
  {
    agent: "performance",
    ruleId: "PERF-004",
    category: "Rendering / Layout",
    title: "DOM layout measurement inside UI/animation code (`getBoundingClientRect` / `offsetWidth`)",
    severity: "medium",
    confidence: 0.74,
    pattern: /\b(?:getBoundingClientRect|getComputedStyle|offsetWidth|offsetHeight|scrollHeight)\b/,
    explanation: "Interleaving layout reads with style writes in render/animation callbacks causes forced synchronous reflows and frame drops.",
    suggestedFix: "Cache element geometry on mount and update only in debounced `resize` observers or ResizeObserver."
  },
  // -------------------------- CODE QUALITY AGENT --------------------------
  {
    agent: "quality",
    ruleId: "QUAL-001",
    category: "Error Handling",
    title: "Silent empty `catch` block swallows runtime exceptions",
    severity: "medium",
    confidence: 0.88,
    pattern: /\bcatch\s*(?:\([^)]*\))?\s*\{\s*(?:\/\/[^\n]*)?\s*\}/,
    explanation: "Swallowing exceptions silently hides bugs and makes failures impossible to diagnose in production.",
    suggestedFix: "Log actionable context, handle the expected error explicitly, or rethrow if recovery is unsafe."
  },
  {
    agent: "quality",
    ruleId: "QUAL-002",
    category: "Type Safety",
    title: "Explicit `any` type weakens compile-time safety",
    severity: "medium",
    confidence: 0.76,
    languages: ["typescript"],
    pattern: /(?:[:<]\s*any\b|\bas\s+any\b)/,
    explanation: "Using `any` disables TypeScript checks around the expression and lets shape mismatches pass silently into runtime.",
    suggestedFix: "Replace `any` with `unknown` + type narrowing or a concrete shared interface."
  },
  {
    agent: "quality",
    ruleId: "QUAL-003",
    category: "Code Hygiene",
    title: "Leftover `console.log` debug call or `var` declaration",
    severity: "low",
    confidence: 0.75,
    pattern: /(?:\bconsole\.log\s*\(|\bvar\s+[A-Za-z_$])/,
    explanation: "Debug logging and function-scoped `var` clutter production output or risk subtle hoisting bugs.",
    suggestedFix: "Use `const`/`let` cleanly and remove leftover `console.log` debugging or replace with structured logging."
  },
  {
    agent: "quality",
    ruleId: "QUAL-004",
    category: "Maintainability",
    title: "Loose equality (`==` / `!=`) instead of strict equality",
    severity: "low",
    confidence: 0.78,
    languages: ["typescript", "javascript"],
    pattern: /[^=!><](?:==|!=)[^=]/,
    explanation: "Abstract equality performs implicit type coercion, which often causes surprising truthy/string comparisons.",
    suggestedFix: "Use strict `===` or `!==` comparisons (except explicit `== null` when intentionally checking both null and undefined)."
  }
];
function redactSecretSnippet(line) {
  return line.replace(
    /(AIza|ghp_|github_pat_|sk-)([A-Za-z0-9_-]{6})[A-Za-z0-9_-]+/g,
    "$1$2***REDACTED***"
  );
}
function runStaticAnalyzers(files, agentFilter) {
  const results = [];
  for (const file of files) {
    const lines = file.content.split("\n");
    const isCodeLang = ["typescript", "javascript", "python", "go", "java", "php", "ruby", "csharp", "cpp", "sql"].includes(
      file.language
    );
    for (let idx = 0; idx < lines.length; idx++) {
      const rawLine = lines[idx];
      const trimmed = rawLine.trim();
      if (!trimmed || trimmed.startsWith("//") || trimmed.startsWith("*") || trimmed.startsWith("#")) {
        continue;
      }
      for (const rule of REGEX_RULES) {
        if (agentFilter && rule.agent !== agentFilter) continue;
        if (rule.languages && !rule.languages.includes(file.language)) continue;
        if (rule.excludeFiles && rule.excludeFiles.test(file.path)) continue;
        if (rule.pattern.test(rawLine)) {
          if (rule.ruleId === "QUAL-004" && /(?:==|!=)\s*null\b/.test(rawLine)) continue;
          if (rule.ruleId === "QUAL-003" && /^\s*(?:declare\s+)?var\s+__[A-Za-z0-9_]+\s*:/.test(rawLine)) continue;
          const evidenceLine = rule.redactMatch ? redactSecretSnippet(trimmed) : trimmed;
          results.push({
            agent: rule.agent,
            ruleId: rule.ruleId,
            category: rule.category,
            title: rule.title,
            file: file.path,
            lineStart: idx + 1,
            lineEnd: idx + 1,
            evidence: evidenceLine.slice(0, 220),
            explanation: rule.explanation,
            severity: rule.severity,
            confidence: rule.confidence,
            suggestedFix: rule.suggestedFix
          });
        }
      }
    }
    if (!isCodeLang) continue;
    if (!agentFilter || agentFilter === "performance") {
      const loopHeaderRe = /^\s*(?:for\s*\(|while\s*\(|[A-Za-z0-9_$.]+\.(?:forEach|map|filter)\s*\()/;
      let braceDepth = 0;
      const loopDepthStack = [];
      for (let idx = 0; idx < lines.length; idx++) {
        const line = lines[idx];
        const opens = (line.match(/\{/g) || []).length;
        const closes = (line.match(/\}/g) || []).length;
        if (loopHeaderRe.test(line)) {
          if (loopDepthStack.length >= 1) {
            results.push({
              agent: "performance",
              ruleId: "PERF-005",
              category: "Algorithmic Complexity",
              title: "Nested iteration loop may degrade to quadratic time",
              file: file.path,
              lineStart: idx + 1,
              lineEnd: Math.min(lines.length, idx + 4),
              evidence: line.trim().slice(0, 220),
              explanation: "An inner loop or `.forEach`/`.map` inside an outer loop scales quadratically O(n*m) as input collections grow.",
              severity: "medium",
              confidence: 0.78,
              suggestedFix: "Pre-index the inner lookup array into a `Map` or `Set` to reduce lookup complexity to O(n + m)."
            });
          }
          loopDepthStack.push(braceDepth + Math.max(1, opens));
        } else if (loopDepthStack.length > 0 && /\bawait\s+[^;]*(?:fetch|axios|query|find|select|get|post)\b/i.test(line)) {
          results.push({
            agent: "performance",
            ruleId: "PERF-006",
            category: "Sequential Network / DB I/O",
            title: "Awaited I/O call inside loop causes N+1 latency",
            file: file.path,
            lineStart: idx + 1,
            lineEnd: idx + 1,
            evidence: line.trim().slice(0, 220),
            explanation: "Awaiting network or database calls sequentially inside a loop multiplies total response time by item count.",
            severity: "high",
            confidence: 0.84,
            suggestedFix: "Batch items into a single query or execute bounded concurrent batches with `Promise.all`."
          });
        }
        braceDepth += opens - closes;
        while (loopDepthStack.length > 0 && braceDepth < loopDepthStack[loopDepthStack.length - 1]) {
          loopDepthStack.pop();
        }
      }
    }
    if (!agentFilter || agentFilter === "quality") {
      const fnStartRe = /^\s*(?:export\s+)?(?:async\s+)?function\s+([A-Za-z0-9_$]+)|(?:const|let)\s+([A-Za-z0-9_$]+)\s*=\s*(?:async\s*)?\([^)]*\)\s*(?::[^=]+)?=>\s*\{/;
      let activeFn = null;
      let depth = 0;
      for (let idx = 0; idx < lines.length; idx++) {
        const line = lines[idx];
        const opens = (line.match(/\{/g) || []).length;
        const closes = (line.match(/\}/g) || []).length;
        const m = fnStartRe.exec(line);
        if (m && !activeFn && opens > 0) {
          activeFn = {
            name: m[1] || m[2] || "anonymous",
            startLine: idx + 1,
            braceFloor: depth
          };
        }
        depth += opens - closes;
        if (activeFn && depth <= activeFn.braceFloor) {
          const span = idx + 1 - activeFn.startLine;
          if (span > 85) {
            results.push({
              agent: "quality",
              ruleId: "QUAL-005",
              category: "Function Complexity",
              title: `Oversized function \`${activeFn.name}\` (${span} lines)`,
              file: file.path,
              lineStart: activeFn.startLine,
              lineEnd: Math.min(lines.length, activeFn.startLine + 6),
              evidence: lines[activeFn.startLine - 1]?.trim().slice(0, 220) || activeFn.name,
              explanation: `Function \`${activeFn.name}\` spans ${span} lines, making control flow harder to test, review, and maintain.`,
              severity: span > 150 ? "high" : "medium",
              confidence: 0.81,
              suggestedFix: "Decompose into cohesive single-purpose helpers with early returns."
            });
          }
          activeFn = null;
        }
      }
      const windowHashes = /* @__PURE__ */ new Map();
      const normLines = lines.map((l) => l.trim().replace(/\s+/g, " "));
      for (let idx = 0; idx <= normLines.length - 4; idx++) {
        const chunk = normLines.slice(idx, idx + 4);
        if (chunk.some((c) => c.length < 14 || c.startsWith("import ") || c === "{" || c === "}")) {
          continue;
        }
        const key = chunk.join("\n");
        const firstLine = windowHashes.get(key);
        if (firstLine !== void 0 && idx + 1 - firstLine >= 5) {
          results.push({
            agent: "quality",
            ruleId: "QUAL-006",
            category: "Duplicate Logic",
            title: "Repeated 4-line code block detected in file",
            file: file.path,
            lineStart: idx + 1,
            lineEnd: idx + 4,
            evidence: `${lines[idx].trim()} ... (mirrors lines ${firstLine}-${firstLine + 3})`.slice(0, 220),
            explanation: `Lines ${idx + 1}-${idx + 4} duplicate the exact logic starting at line ${firstLine}, increasing drift risk when fixing bugs.`,
            severity: "medium",
            confidence: 0.83,
            suggestedFix: "Extract a shared helper function or parameterize a shared loop."
          });
          idx += 3;
        } else if (firstLine === void 0) {
          windowHashes.set(key, idx + 1);
        }
      }
    }
  }
  return results;
}

// server/reviewCoordinator.ts
var AI_AGENT_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    findings: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          title: { type: Type.STRING },
          category: { type: Type.STRING },
          file: { type: Type.STRING },
          lineStart: { type: Type.INTEGER },
          lineEnd: { type: Type.INTEGER },
          evidence: { type: Type.STRING },
          explanation: { type: Type.STRING },
          severity: { type: Type.STRING },
          confidence: { type: Type.NUMBER },
          suggestedFix: { type: Type.STRING }
        },
        required: [
          "title",
          "category",
          "file",
          "lineStart",
          "lineEnd",
          "evidence",
          "explanation",
          "severity",
          "confidence",
          "suggestedFix"
        ]
      }
    }
  },
  required: ["findings"]
};
var AGENT_PROMPTS = {
  security: {
    roleName: "Security Agent",
    focus: "Focus strictly on real security defects: injection (SQL/command/XSS), authentication or session bypasses, missing authorization checks, exposed secrets, unsafe file operations/path traversal, SSRF, and insecure cryptography. Do not invent speculative warnings without exact code evidence."
  },
  performance: {
    roleName: "Performance Agent",
    focus: "Focus strictly on real performance bottlenecks: O(n^2) nested loops, N+1 awaited DB/API queries in loops, blocking synchronous I/O in handlers, unbounded memory growth, layout thrashing in rAF/scroll handlers, missing AbortController/pagination. Cite exact lines."
  },
  quality: {
    roleName: "Code Quality Agent",
    focus: "Focus strictly on real maintainability and reliability defects: duplicate logic, silent catch blocks, unhandled edge cases/nulls, overly complex functions, weak input validation, misleading error propagation, and race conditions. Cite exact lines."
  }
};
var SEVERITY_RANK = {
  critical: 4,
  high: 3,
  medium: 2,
  low: 1
};
function normalizeSeverity(raw) {
  const s = (raw || "").trim().toLowerCase();
  if (s === "critical" || s === "high" || s === "medium" || s === "low") return s;
  if (s === "severe" || s === "blocker") return "critical";
  if (s === "warning" || s === "moderate") return "medium";
  if (s === "info" || s === "minor" || s === "nit") return "low";
  return "medium";
}
function normalizeConfidence(raw) {
  const n = typeof raw === "number" && Number.isFinite(raw) ? raw : 0.72;
  const scaled = n > 1 && n <= 100 ? n / 100 : n;
  return Number(Math.max(0.15, Math.min(0.99, scaled)).toFixed(2));
}
function prepareAnalysisFiles(imp, selectedPaths) {
  const pool2 = selectedPaths?.length ? imp.files.filter((f) => selectedPaths.includes(f.path)) : imp.files;
  const statusWeight = (status) => status === "added" || status === "modified" ? 0 : 1;
  return [...pool2].sort((a, b) => statusWeight(a.status) - statusWeight(b.status)).slice(0, 24);
}
function buildCompactContextForAgents(files) {
  const chunks = [];
  let charBudget = 44e3;
  for (const file of files) {
    if (charBudget <= 600) break;
    const numberedLines = file.content.split("\n").slice(0, 320).map((line, i) => `${i + 1}: ${line}`).join("\n");
    const header = `=== FILE: ${file.path} (${file.language}, ${file.lines} lines, status=${file.status || "unchanged"}) ===`;
    const patchNote = file.patch ? `--- Diff Patch ---
${file.patch.slice(0, 3e3)}
--- Source ---` : "";
    const block = [header, patchNote, numberedLines].filter(Boolean).join("\n");
    const clipped = block.slice(0, Math.min(block.length, charBudget));
    chunks.push(clipped);
    charBudget -= clipped.length + 4;
  }
  return chunks.join("\n\n");
}
async function runSingleSpecializedAgent(params) {
  const startedAt = Date.now();
  const staticHits = runStaticAnalyzers(params.files, params.agent).map((item) => ({
    ...item,
    source: "static"
  }));
  if (!params.geminiConfigured) {
    return {
      candidates: staticHits,
      status: {
        agent: params.agent,
        status: "partial",
        staticFindingsCount: staticHits.length,
        aiFindingsCount: 0,
        durationMs: Math.max(1, Date.now() - startedAt),
        message: "Static rules completed; Gemini deep reasoning skipped (GEMINI_API_KEY not configured)."
      }
    };
  }
  const promptSpec = AGENT_PROMPTS[params.agent];
  const existingHints = staticHits.slice(0, 12).map((h) => `- ${h.file}:${h.lineStart} [${h.ruleId}] ${h.title}`).join("\n");
  const prompt = [
    `Inspect the following imported repository/diff files as the ${promptSpec.roleName}.`,
    "Return ONLY verified findings supported directly by the numbered lines shown below. Never fabricate file names or findings if the code looks clean (return an empty array).",
    existingHints ? `
Static analyzer pre-hits already flagged (avoid duplicates unless adding deeper insight):
${existingHints}` : "",
    "\nCodebase context:\n",
    params.numberedContext
  ].filter(Boolean).join("\n");
  try {
    const aiResp = await generateStructuredAiJson({
      systemInstruction: `You are PRISM AI ${promptSpec.roleName}. ${promptSpec.focus}`,
      prompt,
      responseSchema: AI_AGENT_SCHEMA
    });
    const validatedAiHits = [];
    for (const raw of aiResp.findings || []) {
      const targetFile = params.fileMap.get(raw.file);
      if (!targetFile) continue;
      const maxLine = Math.max(1, targetFile.lines);
      const lineStart = Math.max(1, Math.min(maxLine, Math.floor(raw.lineStart || 1)));
      const lineEnd = Math.max(lineStart, Math.min(maxLine, Math.floor(raw.lineEnd || lineStart)));
      if (!raw.title?.trim() || !raw.explanation?.trim()) continue;
      validatedAiHits.push({
        agent: params.agent,
        ruleId: `AI-${params.agent.toUpperCase()}`,
        category: raw.category?.trim() || promptSpec.roleName,
        title: raw.title.trim().slice(0, 160),
        file: targetFile.path,
        lineStart,
        lineEnd,
        evidence: (raw.evidence || "").trim().slice(0, 260) || targetFile.content.split("\n")[lineStart - 1]?.trim().slice(0, 220) || targetFile.path,
        explanation: raw.explanation.trim().slice(0, 1200),
        severity: normalizeSeverity(raw.severity),
        confidence: normalizeConfidence(raw.confidence),
        suggestedFix: (raw.suggestedFix || "Review and refactor this block cleanly.").trim().slice(0, 900),
        source: "ai"
      });
    }
    return {
      candidates: [...staticHits, ...validatedAiHits],
      status: {
        agent: params.agent,
        status: "completed",
        staticFindingsCount: staticHits.length,
        aiFindingsCount: validatedAiHits.length,
        durationMs: Math.max(1, Date.now() - startedAt),
        message: `Analyzed ${params.files.length} files (${staticHits.length} static + ${validatedAiHits.length} AI findings).`
      }
    };
  } catch (err) {
    const errMsg = err instanceof AiServiceError ? `${err.message} (${err.code})` : err instanceof Error ? err.message : "AI agent execution failed.";
    return {
      candidates: staticHits,
      status: {
        agent: params.agent,
        status: staticHits.length > 0 ? "partial" : "failed",
        staticFindingsCount: staticHits.length,
        aiFindingsCount: 0,
        durationMs: Math.max(1, Date.now() - startedAt),
        message: `AI pass failed: ${errMsg}`
      }
    };
  }
}
async function runMultiAgentCoordinator(params) {
  const analysisFiles = prepareAnalysisFiles(params.importDetail, params.selectedPaths);
  const fileMap = new Map(analysisFiles.map((f) => [f.path, f]));
  const numberedContext = buildCompactContextForAgents(analysisFiles);
  const geminiConfigured = Boolean(getConfiguredApiKey());
  const activeAgents = params.requestedAgents && params.requestedAgents.length > 0 ? params.requestedAgents : ["security", "performance", "quality"];
  const settled = await Promise.all(
    activeAgents.map(
      (agent) => runSingleSpecializedAgent({
        agent,
        files: analysisFiles,
        numberedContext,
        fileMap,
        geminiConfigured
      })
    )
  );
  const agentStatuses = [];
  const allCandidates = [];
  for (const outcome of settled) {
    agentStatuses.push(outcome.status);
    allCandidates.push(...outcome.candidates);
  }
  const deduped = [];
  const now = (/* @__PURE__ */ new Date()).toISOString();
  for (const cand of allCandidates) {
    const match = deduped.find((existing) => {
      if (existing.file !== cand.file) return false;
      const linesClose = Math.abs(existing.lineStart - cand.lineStart) <= 3 || cand.lineStart >= existing.lineStart && cand.lineStart <= existing.lineEnd;
      if (!linesClose) return false;
      const sameRuleOrCat = existing.ruleId && cand.ruleId && existing.ruleId === cand.ruleId || existing.category.toLowerCase() === cand.category.toLowerCase() || existing.title.toLowerCase() === cand.title.toLowerCase();
      return sameRuleOrCat;
    });
    if (match) {
      if (!match.contributingAgents.includes(cand.agent)) {
        match.contributingAgents.push(cand.agent);
      }
      if (match.source !== cand.source) {
        match.source = "hybrid";
      }
      if (SEVERITY_RANK[cand.severity] > SEVERITY_RANK[match.severity]) {
        match.severity = cand.severity;
        match.agent = cand.agent;
      }
      match.confidence = Number(Math.min(0.99, Math.max(match.confidence, cand.confidence) + 0.04).toFixed(2));
      if (cand.explanation.length > match.explanation.length) {
        match.explanation = cand.explanation;
      }
      if (cand.suggestedFix.length > match.suggestedFix.length) {
        match.suggestedFix = cand.suggestedFix;
      }
      continue;
    }
    deduped.push({
      id: `fnd_${crypto4.randomUUID().slice(0, 12)}`,
      agent: cand.agent,
      contributingAgents: [cand.agent],
      title: cand.title,
      category: cand.category,
      file: cand.file,
      lineStart: cand.lineStart,
      lineEnd: cand.lineEnd,
      evidence: cand.evidence,
      explanation: cand.explanation,
      severity: cand.severity,
      confidence: normalizeConfidence(cand.confidence),
      suggestedFix: cand.suggestedFix,
      ruleId: cand.ruleId,
      source: cand.source,
      humanDecision: "pending",
      reviewerNotes: "",
      updatedAt: now
    });
  }
  deduped.sort((a, b) => {
    const sevDiff = SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity];
    if (sevDiff !== 0) return sevDiff;
    if (b.confidence !== a.confidence) return b.confidence - a.confidence;
    return a.file.localeCompare(b.file) || a.lineStart - b.lineStart;
  });
  return {
    id: `rev_${crypto4.randomUUID()}`,
    userId: params.userId,
    importId: params.importDetail.id,
    sourceLabel: params.importDetail.label,
    sourceType: params.importDetail.sourceType,
    repoFullName: params.importDetail.repoFullName,
    branch: params.importDetail.branch,
    commitSha: params.importDetail.commitSha,
    prNumber: params.importDetail.prNumber,
    analyzedFilesCount: analysisFiles.length,
    analyzedFilePaths: analysisFiles.map((f) => f.path),
    engineMode: geminiConfigured ? "static+gemini" : "static-only",
    diagnosticNote: geminiConfigured ? void 0 : "GEMINI_API_KEY is not configured; report contains deterministic static-analysis findings only (no simulated AI results).",
    agentStatuses,
    summary: recalculateReviewSummary(deduped),
    findings: deduped,
    publishedComments: [],
    createdAt: now,
    updatedAt: now
  };
}

// server/workspaceStore.ts
import crypto5 from "node:crypto";
import fs4 from "node:fs";
import path4 from "node:path";
var KV_WORKSPACE_KEY = "prism_ai:workspace_db:v1";
var isVercel2 = process.env["VERCEL"] === "1" || Boolean(process.env["VERCEL_ENV"]);
var DATA_DIR2 = isVercel2 ? "/tmp/prism-ai-data" : path4.resolve(process.cwd(), ".data");
var DB_FILE2 = path4.join(DATA_DIR2, "prism-workspace-db.json");
var MAX_PROJECTS_PER_USER = 60;
var MAX_CONVERSATIONS_PER_USER = 100;
var MAX_MESSAGES_PER_CONVERSATION = 100;
var MAX_SAVED_PER_USER = 120;
var globalRef2 = globalThis;
function getStore4() {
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
function getKvConfig4() {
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
    if (!fs4.existsSync(DB_FILE2)) return;
    const raw = fs4.readFileSync(DB_FILE2, "utf8");
    const parsed = JSON.parse(raw);
    hydrateStore2(store, parsed);
  } catch {
  }
}
function persistToDisk2(store) {
  try {
    const resolvedDb = path4.resolve(DB_FILE2);
    if (!resolvedDb.startsWith(DATA_DIR2 + path4.sep)) return;
    if (!fs4.existsSync(DATA_DIR2)) {
      fs4.mkdirSync(DATA_DIR2, { recursive: true, mode: 448 });
    }
    const payload = serializeStore2(store);
    const tmpFile = `${resolvedDb}.${crypto5.randomBytes(6).toString("hex")}.tmp`;
    fs4.writeFileSync(tmpFile, JSON.stringify(payload, null, 2), { mode: 384 });
    fs4.renameSync(tmpFile, resolvedDb);
  } catch {
  }
}
async function syncWorkspaceFromRemote(force = false) {
  const kv = getKvConfig4();
  if (!kv) return;
  const store = getStore4();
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
  const store = getStore4();
  persistToDisk2(store);
  const kv = getKvConfig4();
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
  const store = getStore4();
  return Array.from(store.projectsById.values()).filter((p) => p.userId === userId).sort(byNewest);
}
function getUserProject(userId, projectId) {
  const store = getStore4();
  const project = store.projectsById.get(projectId);
  if (!project || project.userId !== userId) return null;
  return project;
}
async function createUserProject(userId, input) {
  const store = getStore4();
  const existing = listUserProjects(userId);
  if (existing.length >= MAX_PROJECTS_PER_USER) {
    throw new Error("PROJECT_LIMIT_REACHED");
  }
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const project = {
    id: `prj_${crypto5.randomBytes(8).toString("hex")}`,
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
  const store = getStore4();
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
  const store = getStore4();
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
  const store = getStore4();
  const q = (query || "").trim().toLowerCase();
  const list = Array.from(store.conversationsById.values()).filter((c) => c.userId === userId).sort(byNewest);
  if (!q) return list;
  return list.filter(
    (c) => c.title.toLowerCase().includes(q) || c.messages.some((m) => m.content.toLowerCase().includes(q))
  );
}
function getUserConversation(userId, conversationId) {
  const store = getStore4();
  const conv = store.conversationsById.get(conversationId);
  if (!conv || conv.userId !== userId) return null;
  return conv;
}
async function appendConversationExchange(params) {
  const store = getStore4();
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
      id: `cnv_${crypto5.randomBytes(8).toString("hex")}`,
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
    id: `msg_${crypto5.randomBytes(6).toString("hex")}`,
    role: "user",
    content: params.userPrompt,
    createdAt: now,
    ...params.attachmentNames && params.attachmentNames.length > 0 ? { attachmentNames: params.attachmentNames } : {}
  };
  const assistantMessage = {
    id: `msg_${crypto5.randomBytes(6).toString("hex")}`,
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
  const store = getStore4();
  const conv = store.conversationsById.get(conversationId);
  if (!conv || conv.userId !== userId) return false;
  store.conversationsById.delete(conversationId);
  await flushWorkspaceStore();
  return true;
}
async function clearUserConversations(userId) {
  const store = getStore4();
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
  const store = getStore4();
  return Array.from(store.savedById.values()).filter((s) => s.userId === userId).sort(byNewest);
}
async function createUserSavedItem(userId, input) {
  const store = getStore4();
  const existing = listUserSavedItems(userId);
  if (existing.length >= MAX_SAVED_PER_USER) {
    const oldest = existing[existing.length - 1];
    if (oldest) store.savedById.delete(oldest.id);
  }
  const item = {
    id: `sav_${crypto5.randomBytes(8).toString("hex")}`,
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
  const store = getStore4();
  const item = store.savedById.get(itemId);
  if (!item || item.userId !== userId) return false;
  store.savedById.delete(itemId);
  await flushWorkspaceStore();
  return true;
}
function getUserPreferences(userId) {
  const store = getStore4();
  return store.prefsByUserId.get(userId) || {
    theme: "dark",
    defaultProjectId: null
  };
}
async function updateUserPreferences(userId, patch) {
  const store = getStore4();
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

// src/lib/firebase-admin.ts
import { getApp, getApps, initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";

// firebase-applet-config.json
var firebase_applet_config_default = {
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

// src/lib/firebase-admin.ts
var adminApp = getApps().length ? getApp() : initializeApp({
  projectId: firebase_applet_config_default.projectId
});
var adminAuth = getAuth(adminApp);
function isFirebaseAdminConfigured() {
  return Boolean(
    firebase_applet_config_default && typeof firebase_applet_config_default.projectId === "string" && firebase_applet_config_default.projectId.trim().length > 0 && firebase_applet_config_default.projectId !== "remixed-project-id"
  );
}

// src/middleware/auth.ts
async function verifyFirebaseBearerToken(token) {
  const trimmed = token.trim();
  if (!trimmed || trimmed.split(".").length !== 3) {
    return null;
  }
  try {
    return await adminAuth.verifyIdToken(trimmed);
  } catch {
    return null;
  }
}

// src/db/index.ts
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";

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
var users = pgTable("users", {
  id: serial("id").primaryKey(),
  uid: text("uid").notNull().unique(),
  email: text("email").notNull(),
  name: text("name").notNull(),
  theme: text("theme").notNull().default("dark"),
  defaultProjectId: text("default_project_id"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull()
});
var projects = pgTable("projects", {
  id: text("id").primaryKey(),
  userId: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  description: text("description").notNull().default(""),
  notes: text("notes").notNull().default(""),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull()
});
var conversations = pgTable("conversations", {
  id: text("id").primaryKey(),
  userId: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  projectId: text("project_id").references(() => projects.id, { onDelete: "set null" }),
  title: text("title").notNull(),
  mode: text("mode").notNull().default("general"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull()
});
var messages = pgTable("messages", {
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
var savedItems = pgTable("saved_items", {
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
var usersRelations = relations(users, ({ many }) => ({
  projects: many(projects),
  conversations: many(conversations),
  messages: many(messages),
  savedItems: many(savedItems)
}));
var projectsRelations = relations(projects, ({ one, many }) => ({
  owner: one(users, {
    fields: [projects.userId],
    references: [users.id]
  }),
  conversations: many(conversations),
  savedItems: many(savedItems)
}));
var conversationsRelations = relations(conversations, ({ one, many }) => ({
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
var messagesRelations = relations(messages, ({ one }) => ({
  conversation: one(conversations, {
    fields: [messages.conversationId],
    references: [conversations.id]
  }),
  owner: one(users, {
    fields: [messages.userId],
    references: [users.id]
  })
}));
var savedItemsRelations = relations(savedItems, ({ one }) => ({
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

// src/db/index.ts
function isCloudSqlConfigured() {
  return Boolean(
    process.env["SQL_HOST"] && process.env["SQL_USER"] && process.env["SQL_PASSWORD"] && process.env["SQL_DB_NAME"]
  );
}
var createPool = () => {
  if (!global._postgresPool) {
    global._postgresPool = new Pool({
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
};
var pool = createPool();
var db = drizzle(pool, { schema: schema_exports });

// src/db/workspaceRepository.ts
import crypto6 from "node:crypto";
import { and, asc, desc, eq, inArray } from "drizzle-orm";
var MAX_PROJECTS_PER_USER2 = 60;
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
    const rows = await db.select().from(users).where(eq(users.uid, uid)).limit(1);
    return rows[0] ?? null;
  } catch (error) {
    console.error("Database user lookup failed:", error);
    throw new Error("Database query failed. Please try again later.", { cause: error });
  }
}
async function sqlListProjects(uid) {
  try {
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
    const deleted = await db.delete(conversations).where(eq(conversations.userId, userRow.id)).returning({ id: conversations.id });
    return deleted.length;
  } catch (error) {
    console.error("Database clear conversations failed:", error);
    throw new Error("Database query failed. Please try again later.", { cause: error });
  }
}
async function sqlListSavedItems(uid) {
  try {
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

// server/createAuthApp.ts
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
  const app2 = express();
  app2.set("trust proxy", 1);
  app2.disable("x-powered-by");
  const smallJsonParser = express.json({ limit: "16kb" });
  const workspaceJsonParser = express.json({ limit: "1mb" });
  const largeImportJsonParser = express.json({ limit: "24mb" });
  app2.use((req, res, next) => {
    if (req.path.startsWith("/api/imports")) {
      largeImportJsonParser(req, res, next);
    } else if (req.path === "/api/ai/chat" || req.path === "/api/ai/chat/stream" || req.path === "/api/saved" || req.path.startsWith("/api/projects") || req.path.startsWith("/api/github") || req.path.startsWith("/api/reviews")) {
      workspaceJsonParser(req, res, next);
    } else {
      smallJsonParser(req, res, next);
    }
  });
  app2.use(express.urlencoded({ extended: false, limit: "16kb" }));
  app2.use(cookieParser());
  app2.use(["/api", "/auth/callback"], (_req, res, next) => {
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
        await syncSqlUser({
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
  app2.get(["/api", "/api/health"], (req, res) => {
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
  app2.get("/api/auth/providers", (req, res) => {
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
  app2.get("/api/auth/me", async (req, res) => {
    await syncStoreFromRemote();
    const sid = extractSessionToken(req);
    const user = getSessionPublicUser(sid);
    if (!user) {
      res.json({ authenticated: false, user: null });
      return;
    }
    res.json({ authenticated: true, user });
  });
  app2.get("/api/app/session", requireAuth, (_req, res) => {
    const user = res.locals["user"];
    res.json({
      authenticated: true,
      user
    });
  });
  app2.get("/api/auth/oauth/:provider/url", (req, res) => {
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
    const { state, nonce, codeChallenge } = createOAuthState(rawProvider, meta.usePkce);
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
      console.error(`OAuth callback error (${rawProvider}):`, err);
      const msg = err instanceof Error ? err.message : "Unable to complete authentication with provider.";
      res.status(500).type("html").send(renderOAuthCallbackHtml(false, rawProvider, msg));
    }
  }
  app2.get(["/auth/callback/:provider", "/auth/callback/:provider/"], handleOAuthCallback);
  app2.post(["/auth/callback/:provider", "/auth/callback/:provider/"], handleOAuthCallback);
  app2.post("/api/auth/signup", requireSameOrigin, async (req, res) => {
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
  app2.post("/api/auth/verify-email", requireSameOrigin, async (req, res) => {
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
  app2.post("/api/auth/resend-verification", requireSameOrigin, async (req, res) => {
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
  app2.post("/api/auth/login", requireSameOrigin, async (req, res) => {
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
  app2.post("/api/auth/forgot-password", requireSameOrigin, async (req, res) => {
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
  app2.post("/api/auth/reset-password", requireSameOrigin, async (req, res) => {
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
  app2.post("/api/auth/guest", requireSameOrigin, async (req, res) => {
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
  app2.post("/api/auth/firebase", requireSameOrigin, async (req, res) => {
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
    try {
      const decoded = await adminAuth.verifyIdToken(idToken);
      if (!decoded.uid || !decoded.email || decoded.email_verified !== true) {
        res.status(401).json({ error: "Please sign in with a verified Google account." });
        return;
      }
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
        await syncSqlUser({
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
      console.error("Firebase token verification error:", err);
      res.status(401).json({ error: "Unable to verify Firebase credentials." });
    }
  });
  app2.post("/api/auth/logout", requireSameOrigin, async (req, res) => {
    await syncStoreFromRemote();
    const sid = extractSessionToken(req);
    await destroySession(sid);
    res.clearCookie(SESSION_COOKIE_NAME, getCookieOptions(req, "/"));
    res.json({ ok: true });
  });
  app2.get("/api/workspace/summary", requireAuth, async (_req, res) => {
    const user = res.locals["user"];
    try {
      if (isCloudSqlConfigured()) {
        const summary2 = await sqlGetDashboardSummary(user.id, getAiEngineStatus());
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
  app2.post("/api/ai/chat", requireSameOrigin, requireAuth, async (req, res) => {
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
        existingConv = useSql ? await sqlGetConversation(user.id, conversationId) : getUserConversation(user.id, conversationId);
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
        const proj = useSql ? await sqlGetProject(user.id, resolvedProjectId) : getUserProject(user.id, resolvedProjectId);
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
    const attachments = await resolveChatAttachmentsWithImport(user.id, req.body, res);
    if (!attachments) return;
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
      const saved = useSql ? await sqlAppendConversationExchange({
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
  app2.post("/api/ai/chat/stream", requireSameOrigin, requireAuth, async (req, res) => {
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
        existingConv = useSql ? await sqlGetConversation(user.id, conversationId) : getUserConversation(user.id, conversationId);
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
        const proj = useSql ? await sqlGetProject(user.id, resolvedProjectId) : getUserProject(user.id, resolvedProjectId);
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
    const attachments = await resolveChatAttachmentsWithImport(user.id, req.body, res);
    if (!attachments) return;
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
        const saved = useSql ? await sqlAppendConversationExchange({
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
  app2.get("/api/projects", requireAuth, async (_req, res) => {
    const user = res.locals["user"];
    try {
      if (isCloudSqlConfigured()) {
        res.json({ ok: true, projects: await sqlListProjects(user.id) });
        return;
      }
      await syncWorkspaceFromRemote();
      res.json({ ok: true, projects: listUserProjects(user.id) });
    } catch (err) {
      console.error("List projects error:", err);
      res.status(500).json({ error: "Unable to load projects." });
    }
  });
  app2.post("/api/projects", requireSameOrigin, requireAuth, async (req, res) => {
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
        const project2 = await sqlCreateProject(user.id, { name, description, notes });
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
  app2.patch("/api/projects/:id", requireSameOrigin, requireAuth, async (req, res) => {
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
      const updated = isCloudSqlConfigured() ? await sqlUpdateProject(user.id, projectId, { name, description, notes }) : (await syncWorkspaceFromRemote(), await updateUserProject(user.id, projectId, { name, description, notes }));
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
  app2.delete("/api/projects/:id", requireSameOrigin, requireAuth, async (req, res) => {
    const user = res.locals["user"];
    const projectId = String(req.params["id"] || "");
    try {
      const deleted = isCloudSqlConfigured() ? await sqlDeleteProject(user.id, projectId) : (await syncWorkspaceFromRemote(), await deleteUserProject(user.id, projectId));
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
  app2.get("/api/conversations", requireAuth, async (req, res) => {
    const user = res.locals["user"];
    const q = typeof req.query["q"] === "string" ? req.query["q"] : void 0;
    try {
      if (isCloudSqlConfigured()) {
        res.json({ ok: true, conversations: await sqlListConversations(user.id, q) });
        return;
      }
      await syncWorkspaceFromRemote();
      res.json({ ok: true, conversations: listUserConversations(user.id, q) });
    } catch (err) {
      console.error("List conversations error:", err);
      res.status(500).json({ error: "Unable to load conversations." });
    }
  });
  app2.get("/api/conversations/:id", requireAuth, async (req, res) => {
    const user = res.locals["user"];
    const convId = String(req.params["id"] || "");
    try {
      const conv = isCloudSqlConfigured() ? await sqlGetConversation(user.id, convId) : (await syncWorkspaceFromRemote(), getUserConversation(user.id, convId));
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
  app2.delete("/api/conversations/:id", requireSameOrigin, requireAuth, async (req, res) => {
    const user = res.locals["user"];
    const convId = String(req.params["id"] || "");
    try {
      const deleted = isCloudSqlConfigured() ? await sqlDeleteConversation(user.id, convId) : (await syncWorkspaceFromRemote(), await deleteUserConversation(user.id, convId));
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
  app2.delete("/api/history", requireSameOrigin, requireAuth, async (_req, res) => {
    const user = res.locals["user"];
    try {
      const deletedCount = isCloudSqlConfigured() ? await sqlClearUserConversations(user.id) : (await syncWorkspaceFromRemote(), await clearUserConversations(user.id));
      res.json({ ok: true, deletedCount });
    } catch (err) {
      console.error("Clear history error:", err);
      res.status(500).json({ error: "Unable to clear conversation history." });
    }
  });
  app2.get("/api/saved", requireAuth, async (_req, res) => {
    const user = res.locals["user"];
    try {
      if (isCloudSqlConfigured()) {
        res.json({ ok: true, items: await sqlListSavedItems(user.id) });
        return;
      }
      await syncWorkspaceFromRemote();
      res.json({ ok: true, items: listUserSavedItems(user.id) });
    } catch (err) {
      console.error("List saved items error:", err);
      res.status(500).json({ error: "Unable to load saved items." });
    }
  });
  app2.post("/api/saved", requireSameOrigin, requireAuth, async (req, res) => {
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
        const proj = useSql ? await sqlGetProject(user.id, projectId) : getUserProject(user.id, projectId);
        if (!proj) {
          res.status(404).json({ error: "Referenced project not found." });
          return;
        }
      }
      if (conversationId) {
        const conv = useSql ? await sqlGetConversation(user.id, conversationId) : getUserConversation(user.id, conversationId);
        if (!conv) {
          res.status(404).json({ error: "Referenced conversation not found." });
          return;
        }
      }
      const item = useSql ? await sqlCreateSavedItem(user.id, {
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
  app2.delete("/api/saved/:id", requireSameOrigin, requireAuth, async (req, res) => {
    const user = res.locals["user"];
    const itemId = String(req.params["id"] || "");
    try {
      const deleted = isCloudSqlConfigured() ? await sqlDeleteSavedItem(user.id, itemId) : (await syncWorkspaceFromRemote(), await deleteUserSavedItem(user.id, itemId));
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
  app2.get("/api/settings", requireAuth, async (_req, res) => {
    const user = res.locals["user"];
    try {
      const preferences = isCloudSqlConfigured() ? await sqlGetUserPreferences(user.id) : (await syncWorkspaceFromRemote(), getUserPreferences(user.id));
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
  app2.patch("/api/settings", requireSameOrigin, requireAuth, async (req, res) => {
    const useSql = isCloudSqlConfigured();
    if (!useSql) await syncWorkspaceFromRemote();
    const user = res.locals["user"];
    const theme = req.body?.theme === "light" || req.body?.theme === "dark" ? req.body.theme : void 0;
    const defaultProjectId = req.body?.defaultProjectId === null ? null : typeof req.body?.defaultProjectId === "string" ? req.body.defaultProjectId.trim() || null : void 0;
    try {
      if (defaultProjectId) {
        const proj = useSql ? await sqlGetProject(user.id, defaultProjectId) : getUserProject(user.id, defaultProjectId);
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
      const preferences = useSql ? await sqlUpdateUserPreferences(user.id, {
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
  app2.get("/api/github/status", requireAuth, async (req, res) => {
    const user = res.locals["user"];
    try {
      const status = await getGitHubConnectionStatus(user.id, req);
      res.json(status);
    } catch (err) {
      console.error("GitHub status error:", err);
      res.status(500).json({ error: "Failed to inspect GitHub connection status." });
    }
  });
  app2.get("/api/github/oauth/url", requireAuth, (req, res) => {
    const user = res.locals["user"];
    try {
      const { url, stateNonce, callbackUrl } = buildGitHubConnectUrl(req, user.id);
      res.cookie(GITHUB_STATE_COOKIE, stateNonce, {
        ...getCookieOptions(req, "/api/github"),
        maxAge: 10 * 60 * 1e3
      });
      res.json({ url, callbackUrl });
    } catch (err) {
      if (err instanceof ImportValidationError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      res.status(500).json({ error: "Unable to initialize GitHub connection." });
    }
  });
  app2.get("/api/github/callback", async (req, res) => {
    const code = typeof req.query["code"] === "string" ? req.query["code"].trim() : "";
    const stateToken = typeof req.query["state"] === "string" ? req.query["state"].trim() : "";
    const oauthErr = typeof req.query["error"] === "string" ? req.query["error"] : "";
    const cookieNonce = req.cookies?.[GITHUB_STATE_COOKIE];
    res.clearCookie(GITHUB_STATE_COOKIE, getCookieOptions(req, "/api/github"));
    if (oauthErr || !code || !stateToken) {
      res.status(400).send(
        renderOAuthCallbackHtml(
          false,
          "github",
          oauthErr || "GitHub authorization was cancelled or incomplete."
        )
      );
      return;
    }
    try {
      await completeGitHubConnectCallback({
        req,
        code,
        stateToken,
        cookieNonce
      });
      res.status(200).send(renderOAuthCallbackHtml(true, "github"));
    } catch (err) {
      const msg = err instanceof ImportValidationError ? err.message : "GitHub connection failed.";
      res.status(400).send(renderOAuthCallbackHtml(false, "github", msg));
    }
  });
  app2.post("/api/github/disconnect", requireSameOrigin, requireAuth, async (req, res) => {
    const user = res.locals["user"];
    try {
      await disconnectGitHubAccount(user.id);
      const status = await getGitHubConnectionStatus(user.id, req);
      res.json({ ok: true, status });
    } catch (err) {
      console.error("GitHub disconnect error:", err);
      res.status(500).json({ error: "Unable to disconnect GitHub account." });
    }
  });
  app2.get("/api/github/repos", requireAuth, async (req, res) => {
    const user = res.locals["user"];
    try {
      const query = typeof req.query["q"] === "string" ? req.query["q"] : "";
      const page = Number(req.query["page"] || 1);
      const perPage = Number(req.query["perPage"] || 20);
      const data = await listRepositoriesForUser({
        userId: user.id,
        query,
        page: Number.isFinite(page) ? page : 1,
        perPage: Number.isFinite(perPage) ? perPage : 20
      });
      res.json(data);
    } catch (err) {
      if (err instanceof ImportValidationError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      console.error("GitHub repo list error:", err);
      res.status(500).json({ error: "Failed to load GitHub repositories." });
    }
  });
  app2.get("/api/github/branches", requireAuth, async (req, res) => {
    const user = res.locals["user"];
    const repo = typeof req.query["repo"] === "string" ? req.query["repo"] : "";
    const page = Number(req.query["page"] || 1);
    try {
      const branches = await listRepoBranches(user.id, repo, Number.isFinite(page) ? page : 1);
      res.json({ branches });
    } catch (err) {
      if (err instanceof ImportValidationError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      res.status(500).json({ error: "Failed to fetch repository branches." });
    }
  });
  app2.get("/api/github/commits", requireAuth, async (req, res) => {
    const user = res.locals["user"];
    const repo = typeof req.query["repo"] === "string" ? req.query["repo"] : "";
    const branch = typeof req.query["branch"] === "string" ? req.query["branch"] : void 0;
    const page = Number(req.query["page"] || 1);
    try {
      const commits = await listRepoCommits(user.id, repo, branch, Number.isFinite(page) ? page : 1);
      res.json({ commits });
    } catch (err) {
      if (err instanceof ImportValidationError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      res.status(500).json({ error: "Failed to fetch repository commits." });
    }
  });
  app2.get("/api/github/pulls", requireAuth, async (req, res) => {
    const user = res.locals["user"];
    const repo = typeof req.query["repo"] === "string" ? req.query["repo"] : "";
    const rawState = typeof req.query["state"] === "string" ? req.query["state"] : "open";
    const state = rawState === "closed" || rawState === "all" ? rawState : "open";
    const page = Number(req.query["page"] || 1);
    try {
      const pulls = await listRepoPullRequests(user.id, repo, state, Number.isFinite(page) ? page : 1);
      res.json({ pulls });
    } catch (err) {
      if (err instanceof ImportValidationError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      res.status(500).json({ error: "Failed to fetch pull requests." });
    }
  });
  app2.post("/api/github/import", requireSameOrigin, requireAuth, async (req, res) => {
    const user = res.locals["user"];
    if (!checkRateLimit(`github_import:${user.id}`, 30, 5 * 60 * 1e3)) {
      res.status(429).json({ error: "Too many repository imports. Please wait a moment." });
      return;
    }
    const repo = typeof req.body?.repo === "string" ? req.body.repo.trim() : "";
    const branch = typeof req.body?.branch === "string" ? req.body.branch.trim() || void 0 : void 0;
    const commitSha = typeof req.body?.commitSha === "string" ? req.body.commitSha.trim() || void 0 : void 0;
    const prNumber = typeof req.body?.prNumber === "number" ? req.body.prNumber : void 0;
    const selectedPaths = Array.isArray(req.body?.selectedPaths) ? req.body.selectedPaths.filter((p) => typeof p === "string") : void 0;
    try {
      const imported = await importFromGitHub({
        userId: user.id,
        repo,
        branch,
        commitSha,
        prNumber,
        selectedPaths
      });
      await saveImportedWorkspace(imported);
      res.status(201).json({ ok: true, importDetail: imported });
    } catch (err) {
      if (err instanceof ImportValidationError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      console.error("GitHub import error:", err);
      res.status(500).json({ error: "Unable to import from GitHub right now." });
    }
  });
  app2.post("/api/github/pulls/:number/comment", requireSameOrigin, requireAuth, async (req, res) => {
    const user = res.locals["user"];
    const prNumber = Number(req.params["number"]);
    const repoFullName = typeof req.body?.repoFullName === "string" ? req.body.repoFullName : "";
    const reviewId = typeof req.body?.reviewId === "string" ? req.body.reviewId : "";
    const commentBody = typeof req.body?.body === "string" ? req.body.body : "";
    const confirmed = req.body?.confirmed === true;
    if (!Number.isFinite(prNumber) || prNumber <= 0) {
      res.status(400).json({ error: "Valid Pull Request number required." });
      return;
    }
    try {
      const posted = await publishPullRequestComment({
        userId: user.id,
        repoFullName,
        prNumber,
        body: commentBody,
        confirmed
      });
      let updatedReport = null;
      if (reviewId) {
        updatedReport = await recordPublishedPrComment(user.id, reviewId, {
          id: posted.id,
          repoFullName,
          prNumber,
          commentUrl: posted.htmlUrl,
          bodyPreview: commentBody.slice(0, 220),
          createdAt: (/* @__PURE__ */ new Date()).toISOString()
        });
      }
      res.status(201).json({
        ok: true,
        commentId: posted.id,
        commentUrl: posted.htmlUrl,
        report: updatedReport
      });
    } catch (err) {
      if (err instanceof ImportValidationError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      console.error("GitHub PR comment publish error:", err);
      res.status(500).json({ error: "Failed to publish PR comment." });
    }
  });
  app2.get("/api/imports", requireAuth, async (req, res) => {
    const user = res.locals["user"];
    try {
      const list = await listUserImports(user.id);
      res.json({ imports: list.map(toImportSummary) });
    } catch (err) {
      console.error("List imports error:", err);
      res.status(500).json({ error: "Failed to load imported workspaces." });
    }
  });
  app2.get("/api/imports/:id", requireAuth, async (req, res) => {
    const user = res.locals["user"];
    const importId = String(req.params["id"] || "");
    const found = await getUserImport(user.id, importId);
    if (!found) {
      res.status(404).json({ error: "Imported workspace not found." });
      return;
    }
    res.json({ importDetail: found });
  });
  app2.post("/api/imports/zip", requireSameOrigin, requireAuth, async (req, res) => {
    const user = res.locals["user"];
    if (!checkRateLimit(`zip_import:${user.id}`, 20, 5 * 60 * 1e3)) {
      res.status(429).json({ error: "Too many ZIP uploads in a short period." });
      return;
    }
    try {
      const archiveName = typeof req.body?.archiveName === "string" ? req.body.archiveName : "project.zip";
      const base64Zip = typeof req.body?.base64Zip === "string" ? req.body.base64Zip : "";
      const imported = extractZipImport({ userId: user.id, archiveName, base64Zip });
      await saveImportedWorkspace(imported);
      res.status(201).json({ ok: true, importDetail: imported });
    } catch (err) {
      if (err instanceof ImportValidationError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      console.error("ZIP import error:", err);
      res.status(500).json({ error: "Failed to extract ZIP archive." });
    }
  });
  app2.post("/api/imports/files", requireSameOrigin, requireAuth, async (req, res) => {
    const user = res.locals["user"];
    try {
      const label = typeof req.body?.label === "string" ? req.body.label : void 0;
      const rawFiles = Array.isArray(req.body?.files) ? req.body.files : [];
      const files = rawFiles.map((f) => ({
        name: typeof f["name"] === "string" ? f["name"] : "file.txt",
        content: typeof f["content"] === "string" ? f["content"] : ""
      }));
      const imported = buildIndividualFilesImport({
        userId: user.id,
        label,
        sourceType: "files",
        files
      });
      await saveImportedWorkspace(imported);
      res.status(201).json({ ok: true, importDetail: imported });
    } catch (err) {
      if (err instanceof ImportValidationError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      res.status(500).json({ error: "Failed to import uploaded files." });
    }
  });
  app2.post("/api/imports/diff", requireSameOrigin, requireAuth, async (req, res) => {
    const user = res.locals["user"];
    try {
      const label = typeof req.body?.label === "string" ? req.body.label : void 0;
      const rawDiff = typeof req.body?.rawDiff === "string" ? req.body.rawDiff : "";
      const imported = parseUnifiedDiffImport({
        userId: user.id,
        label,
        rawDiff
      });
      await saveImportedWorkspace(imported);
      res.status(201).json({ ok: true, importDetail: imported });
    } catch (err) {
      if (err instanceof ImportValidationError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      res.status(500).json({ error: "Failed to parse attached diff." });
    }
  });
  app2.post("/api/imports/paste", requireSameOrigin, requireAuth, async (req, res) => {
    const user = res.locals["user"];
    try {
      const filename = typeof req.body?.filename === "string" ? req.body.filename.trim() || "snippet.ts" : "snippet.ts";
      const content = typeof req.body?.content === "string" ? req.body.content : "";
      const label = typeof req.body?.label === "string" ? req.body.label : filename;
      if (!content.trim()) {
        res.status(400).json({ error: "Pasted code cannot be empty." });
        return;
      }
      const imported = buildIndividualFilesImport({
        userId: user.id,
        label,
        sourceType: "paste",
        files: [{ name: filename, content }]
      });
      await saveImportedWorkspace(imported);
      res.status(201).json({ ok: true, importDetail: imported });
    } catch (err) {
      if (err instanceof ImportValidationError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      res.status(500).json({ error: "Failed to save pasted code." });
    }
  });
  app2.delete("/api/imports/:id", requireSameOrigin, requireAuth, async (req, res) => {
    const user = res.locals["user"];
    const deleted = await deleteUserImport(user.id, String(req.params["id"] || ""));
    if (!deleted) {
      res.status(404).json({ error: "Imported workspace not found." });
      return;
    }
    res.json({ ok: true });
  });
  app2.post("/api/reviews/run", requireSameOrigin, requireAuth, async (req, res) => {
    const user = res.locals["user"];
    if (!checkRateLimit(`code_review:${user.id}`, 25, 5 * 60 * 1e3)) {
      res.status(429).json({ error: "Too many review runs in a short window. Please wait a moment." });
      return;
    }
    const importId = typeof req.body?.importId === "string" ? req.body.importId.trim() : "";
    if (!importId) {
      res.status(400).json({ error: "importId is required to run multi-agent code review." });
      return;
    }
    const importDetail = await getUserImport(user.id, importId);
    if (!importDetail) {
      res.status(404).json({ error: "Imported codebase not found." });
      return;
    }
    const selectedPaths = Array.isArray(req.body?.selectedPaths) ? req.body.selectedPaths.filter((p) => typeof p === "string") : void 0;
    const requestedAgents = Array.isArray(req.body?.agents) ? req.body.agents.filter(
      (a) => a === "security" || a === "performance" || a === "quality"
    ) : void 0;
    try {
      const report = await runMultiAgentCoordinator({
        userId: user.id,
        importDetail,
        selectedPaths,
        requestedAgents
      });
      await saveReviewReport(report);
      res.status(201).json({ ok: true, report });
    } catch (err) {
      console.error("Multi-agent review run error:", err);
      res.status(500).json({ error: "Multi-agent review coordinator failed." });
    }
  });
  app2.get("/api/reviews", requireAuth, async (req, res) => {
    const user = res.locals["user"];
    const reviews = await listUserReviews(user.id);
    res.json({ reviews });
  });
  app2.get("/api/reviews/:id", requireAuth, async (req, res) => {
    const user = res.locals["user"];
    const report = await getUserReview(user.id, String(req.params["id"] || ""));
    if (!report) {
      res.status(404).json({ error: "Review report not found." });
      return;
    }
    res.json({ report });
  });
  app2.patch("/api/reviews/:id/findings/:findingId", requireSameOrigin, requireAuth, async (req, res) => {
    const user = res.locals["user"];
    const reviewId = String(req.params["id"] || "");
    const findingId = String(req.params["findingId"] || "");
    const rawDecision = req.body?.humanDecision;
    const validDecision = rawDecision === "pending" || rawDecision === "accepted" || rawDecision === "rejected" || rawDecision === "reviewed" || rawDecision === "false_positive" ? rawDecision : void 0;
    const reviewerNotes = typeof req.body?.reviewerNotes === "string" ? req.body.reviewerNotes : void 0;
    const updated = await updateReviewFindingDecision({
      userId: user.id,
      reviewId,
      findingId,
      decision: validDecision,
      reviewerNotes
    });
    if (!updated) {
      res.status(404).json({ error: "Review report or finding not found." });
      return;
    }
    res.json({ ok: true, report: updated });
  });
  app2.post("/api/reviews/:id/findings/:findingId/explain", requireSameOrigin, requireAuth, async (req, res) => {
    const user = res.locals["user"];
    const reviewId = String(req.params["id"] || "");
    const findingId = String(req.params["findingId"] || "");
    const reviewerQuestion = typeof req.body?.question === "string" ? req.body.question.trim().slice(0, 500) : void 0;
    const report = await getUserReview(user.id, reviewId);
    if (!report) {
      res.status(404).json({ error: "Review report not found." });
      return;
    }
    const finding = report.findings.find((f) => f.id === findingId);
    if (!finding) {
      res.status(404).json({ error: "Finding not found." });
      return;
    }
    const importDetail = await getUserImport(user.id, report.importId);
    const fileEntry = importDetail?.files.find((f) => f.path === finding.file);
    let snippet = finding.evidence;
    if (fileEntry) {
      const lines = fileEntry.content.split("\n");
      const startIdx = Math.max(0, finding.lineStart - 10);
      const endIdx = Math.min(lines.length, finding.lineEnd + 10);
      snippet = lines.slice(startIdx, endIdx).map((line, i) => `${startIdx + i + 1}: ${line}`).join("\n");
    }
    try {
      const aiExplanation = await explainReviewFindingWithAi({
        filePath: finding.file,
        lineStart: finding.lineStart,
        lineEnd: finding.lineEnd,
        title: finding.title,
        evidence: finding.evidence,
        explanation: finding.explanation,
        suggestedFix: finding.suggestedFix,
        fileSnippet: snippet,
        reviewerQuestion
      });
      const updated = await updateReviewFindingDecision({
        userId: user.id,
        reviewId,
        findingId,
        aiExplanation
      });
      res.json({ ok: true, explanation: aiExplanation, report: updated });
    } catch (err) {
      if (err instanceof AiServiceError) {
        res.status(err.status).json({ error: err.message, code: err.code });
        return;
      }
      console.error("Finding explanation error:", err);
      res.status(500).json({ error: "Unable to generate AI finding explanation." });
    }
  });
  app2.use("/api", (_req, res) => {
    res.status(404).json({ error: "API endpoint not found." });
  });
  app2.use((err, req, res, _next) => {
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
  return app2;
}
async function resolveChatAttachmentsWithImport(userId, body, res) {
  const rawAttachments = Array.isArray(body?.["attachments"]) ? body["attachments"] : [];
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
      return null;
    }
    attachments.push({ name, mimeType, size: content.length, content });
  }
  const importId = typeof body?.["importId"] === "string" ? body["importId"].trim() : "";
  if (importId) {
    const imp = await getUserImport(userId, importId);
    if (imp) {
      const selectedPaths = Array.isArray(body?.["selectedPaths"]) ? body["selectedPaths"].filter((p) => typeof p === "string") : null;
      const chosenFiles = selectedPaths?.length ? imp.files.filter((f) => selectedPaths.includes(f.path)) : imp.files;
      const summaryBundle = chosenFiles.slice(0, 10).map((f) => {
        const numbered = f.content.split("\n").slice(0, 180).map((line, i) => `${i + 1}: ${line}`).join("\n");
        return `=== ${f.path} (${f.language}, status=${f.status || "unchanged"}) ===
${f.patch ? `--- Patch ---
${f.patch.slice(0, 2e3)}
--- Source ---
` : ""}${numbered}`;
      }).join("\n\n").slice(0, 9e4);
      if (summaryBundle) {
        attachments.push({
          name: `Imported Context: ${imp.label}`,
          mimeType: "text/plain",
          size: summaryBundle.length,
          content: summaryBundle
        });
      }
    }
  }
  return attachments;
}

// server/vercelEntry.ts
var app = createAuthApp();
var vercelEntry_default = app;
export {
  vercelEntry_default as default
};
