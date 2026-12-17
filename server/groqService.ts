import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import { isCloudSqlConfigured, getDb } from '../src/db/index.ts';
import { groqSettings } from '../src/db/schema.ts';
import {
  GROQ_DEFAULT_MAX_TOKENS,
  GROQ_DEFAULT_MODEL,
  GROQ_DEFAULT_TEMPERATURE,
  GROQ_MODELS,
  GROQ_RATE_LIMIT_PER_MIN,
  GroqModelId,
  buildGroqFallbackOrder,
  createGroqClient,
  formatGroqModelLabel,
  isPlaceholderOrEmptyGroqKey,
  isValidGroqModel,
  maskGroqKeyHint,
} from './config/groq.ts';

export class GroqServiceError extends Error {
  status: number;
  code: string;
  retryable: boolean;

  constructor(message: string, status: number, code: string, retryable = false) {
    super(message);
    this.name = 'GroqServiceError';
    this.status = status;
    this.code = code;
    this.retryable = retryable;
  }
}

export interface GroqSettingsPublic {
  enabled: boolean;
  defaultModel: GroqModelId;
  temperature: number;
  maxTokens: number;
  hasStoredKey: boolean;
  hasEnvKey: boolean;
  configured: boolean;
  keySource: 'admin_settings' | 'env' | 'none';
  maskedKey: string | null;
  rateLimitPerMin: number;
  updatedBy: string | null;
  updatedAt: string;
  availableModels: typeof GROQ_MODELS;
  canEdit: boolean;
}

interface StoredGroqSettings {
  enabled: boolean;
  defaultModel: GroqModelId;
  temperatureMilli: number;
  maxTokens: number;
  encryptedApiKey: string | null;
  maskedKeyHint: string | null;
  updatedBy: string | null;
  updatedAt: string;
}

export interface AskGroqOptions {
  model?: string | null;
  fallbackOrder?: GroqModelId[];
  responseFormatJson?: boolean;
  temperature?: number;
  maxTokens?: number;
  memberId?: string | null;
  taskId?: string | null;
  history?: Array<{ role: 'user' | 'assistant'; content: string }>;
  systemPrompt?: string;
  signal?: AbortSignal;
  apiKeyOverride?: string;
  onFallback?: (info: { fromModel: GroqModelId; toModel: GroqModelId; reason: string }) => void;
}

export interface AskGroqResult {
  text: string;
  modelUsed: GroqModelId;
  modelLabel: string;
  tokensUsed: number;
  inputTokens: number;
  outputTokens: number;
  durationMs: number;
  status: 'completed';
  switchedFromModel: GroqModelId | null;
  fallbackEvents: string[];
}

export type GroqStreamEvent =
  | { type: 'status'; message: string; model?: GroqModelId }
  | { type: 'delta'; text: string };

export interface StreamGroqResult {
  text: string;
  modelUsed: GroqModelId;
  modelLabel: string;
  tokensUsed: number;
  durationMs: number;
  switchedFromModel: GroqModelId | null;
  fallbackEvents: string[];
  aborted: boolean;
}

const isVercel = process.env['VERCEL'] === '1' || Boolean(process.env['VERCEL_ENV']);
const DATA_DIR = isVercel ? '/tmp/prism-ai-data' : path.resolve(process.cwd(), '.data');
const SETTINGS_FILE = path.join(DATA_DIR, 'prism-groq-settings.json');
const CIPHER_SEED_FILE = path.join(DATA_DIR, 'prism-groq-cipher.key');
const KV_GROQ_KEY = 'prism_ai:groq_settings:v1';

const globalRef = globalThis as typeof globalThis & {
  __prismGroqSettingsCache?: StoredGroqSettings;
};

function defaultStoredSettings(): StoredGroqSettings {
  return {
    enabled: true,
    defaultModel: GROQ_DEFAULT_MODEL,
    temperatureMilli: Math.round(GROQ_DEFAULT_TEMPERATURE * 1000),
    maxTokens: GROQ_DEFAULT_MAX_TOKENS,
    encryptedApiKey: null,
    maskedKeyHint: null,
    updatedBy: null,
    updatedAt: new Date().toISOString(),
  };
}

export function isGroqEncryptionSecretConfigured(): boolean {
  const envSecret = (process.env['AUTH_SECRET'] || process.env['GROQ_SETTINGS_SECRET'] || '').trim();
  return envSecret.length >= 16;
}

function getCipherSecretKey(requireForWrite = false): Buffer | null {
  const envSecret = (process.env['AUTH_SECRET'] || process.env['GROQ_SETTINGS_SECRET'] || '').trim();
  if (envSecret.length >= 16) {
    return crypto.createHash('sha256').update(`prism-groq:${envSecret}`).digest();
  }

  const isProductionRuntime = isVercel || process.env['NODE_ENV'] === 'production';
  if (isProductionRuntime) {
    if (requireForWrite) {
      throw new GroqServiceError(
        'AUTH_SECRET or GROQ_SETTINGS_SECRET (16+ chars) must be configured in production before storing encrypted Groq keys.',
        500,
        'GROQ_CIPHER_SECRET_MISSING',
      );
    }
    return null;
  }

  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
    }
    if (fs.existsSync(CIPHER_SEED_FILE)) {
      const existing = fs.readFileSync(CIPHER_SEED_FILE, 'utf8').trim();
      if (existing.length >= 32) {
        return crypto.createHash('sha256').update(existing).digest();
      }
    }
    if (!requireForWrite) return null;
    const seed = crypto.randomBytes(32).toString('hex');
    fs.writeFileSync(CIPHER_SEED_FILE, seed, { mode: 0o600 });
    return crypto.createHash('sha256').update(seed).digest();
  } catch {
    if (requireForWrite) {
      throw new GroqServiceError(
        'Unable to initialize secure local key storage. Set AUTH_SECRET or GROQ_SETTINGS_SECRET.',
        500,
        'GROQ_CIPHER_SECRET_MISSING',
      );
    }
    return null;
  }
}

function encryptApiKey(plaintext: string): string {
  const key = getCipherSecretKey(true);
  if (!key) {
    throw new GroqServiceError(
      'AUTH_SECRET or GROQ_SETTINGS_SECRET is required to encrypt Groq API keys.',
      500,
      'GROQ_CIPHER_SECRET_MISSING',
    );
  }
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('base64url')}.${tag.toString('base64url')}.${encrypted.toString('base64url')}`;
}

function decryptApiKey(payload: string | null | undefined): string | null {
  if (!payload || typeof payload !== 'string') return null;
  const parts = payload.split('.');
  if (parts.length !== 3) return null;
  try {
    const key = getCipherSecretKey(false);
    if (!key) return null;
    const iv = Buffer.from(parts[0], 'base64url');
    const tag = Buffer.from(parts[1], 'base64url');
    const ciphertext = Buffer.from(parts[2], 'base64url');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
    return isPlaceholderOrEmptyGroqKey(decrypted) ? null : decrypted.trim();
  } catch {
    return null;
  }
}

function getKvConfig(): { url: string; token: string } | null {
  const url = (process.env['KV_REST_API_URL'] || process.env['UPSTASH_REDIS_REST_URL'] || '')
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

function loadSettingsFromDisk(): StoredGroqSettings {
  if (globalRef.__prismGroqSettingsCache) return globalRef.__prismGroqSettingsCache;
  try {
    if (fs.existsSync(SETTINGS_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8')) as Partial<StoredGroqSettings>;
      const merged: StoredGroqSettings = {
        ...defaultStoredSettings(),
        ...parsed,
        defaultModel: isValidGroqModel(parsed.defaultModel)
          ? parsed.defaultModel
          : GROQ_DEFAULT_MODEL,
        temperatureMilli:
          typeof parsed.temperatureMilli === 'number'
            ? Math.min(1000, Math.max(0, Math.round(parsed.temperatureMilli)))
            : Math.round(GROQ_DEFAULT_TEMPERATURE * 1000),
        maxTokens:
          typeof parsed.maxTokens === 'number'
            ? Math.min(8192, Math.max(64, Math.round(parsed.maxTokens)))
            : GROQ_DEFAULT_MAX_TOKENS,
      };
      globalRef.__prismGroqSettingsCache = merged;
      return merged;
    }
  } catch {
    // Ignore corrupt file
  }
  const fresh = defaultStoredSettings();
  globalRef.__prismGroqSettingsCache = fresh;
  return fresh;
}

function persistSettingsToDisk(next: StoredGroqSettings): void {
  globalRef.__prismGroqSettingsCache = next;
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
    }
    const tmp = `${SETTINGS_FILE}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, SETTINGS_FILE);
  } catch {
    // Ignore read-only fs
  }
}

export async function loadStoredGroqSettings(): Promise<StoredGroqSettings> {
  if (isCloudSqlConfigured()) {
    try {
      const db = await getDb();
      const rows = await db.select().from(groqSettings).where(eq(groqSettings.id, 'default')).limit(1);
      if (rows[0]) {
        const r = rows[0];
        return {
          enabled: Boolean(r.enabled),
          defaultModel: isValidGroqModel(r.defaultModel) ? r.defaultModel : GROQ_DEFAULT_MODEL,
          temperatureMilli: Math.min(1000, Math.max(0, r.temperatureMilli)),
          maxTokens: Math.min(8192, Math.max(64, r.maxTokens)),
          encryptedApiKey: r.encryptedApiKey ?? null,
          maskedKeyHint: r.maskedKeyHint ?? null,
          updatedBy: r.updatedBy ?? null,
          updatedAt: r.updatedAt instanceof Date ? r.updatedAt.toISOString() : new Date().toISOString(),
        };
      }
      const seeded = defaultStoredSettings();
      await db
        .insert(groqSettings)
        .values({
          id: 'default',
          enabled: seeded.enabled,
          defaultModel: seeded.defaultModel,
          temperatureMilli: seeded.temperatureMilli,
          maxTokens: seeded.maxTokens,
          updatedBy: 'system',
          updatedAt: new Date(),
        })
        .onConflictDoNothing();
      return seeded;
    } catch {
      // Fallback to local file cache cleanly if DB temporarily unavailable
    }
  }

  const kv = getKvConfig();
  if (kv) {
    try {
      const resp = await fetch(`${kv.url}/get/${encodeURIComponent(KV_GROQ_KEY)}`, {
        headers: { Authorization: `Bearer ${kv.token}` },
      });
      if (resp.ok) {
        const data = (await resp.json()) as { result?: string | null };
        if (typeof data.result === 'string' && data.result.length > 0) {
          const parsed = JSON.parse(data.result) as StoredGroqSettings;
          globalRef.__prismGroqSettingsCache = parsed;
          return parsed;
        }
      }
    } catch {
      // Fall back to disk
    }
  }

  return loadSettingsFromDisk();
}

export async function saveStoredGroqSettings(next: StoredGroqSettings): Promise<StoredGroqSettings> {
  persistSettingsToDisk(next);

  if (isCloudSqlConfigured()) {
    const db = await getDb();
    await db
      .insert(groqSettings)
      .values({
        id: 'default',
        enabled: next.enabled,
        defaultModel: next.defaultModel,
        temperatureMilli: next.temperatureMilli,
        maxTokens: next.maxTokens,
        encryptedApiKey: next.encryptedApiKey,
        maskedKeyHint: next.maskedKeyHint,
        updatedBy: next.updatedBy,
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: groqSettings.id,
        set: {
          enabled: next.enabled,
          defaultModel: next.defaultModel,
          temperatureMilli: next.temperatureMilli,
          maxTokens: next.maxTokens,
          encryptedApiKey: next.encryptedApiKey,
          maskedKeyHint: next.maskedKeyHint,
          updatedBy: next.updatedBy,
          updatedAt: new Date(),
        },
      });
  }

  const kv = getKvConfig();
  if (kv) {
    try {
      await fetch(`${kv.url}/set/${encodeURIComponent(KV_GROQ_KEY)}`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${kv.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(next),
      });
    } catch {
      // Ignore transient KV error
    }
  }

  return next;
}

export async function resolveEffectiveGroqConfig(): Promise<{
  stored: StoredGroqSettings;
  apiKey: string | null;
  keySource: 'admin_settings' | 'env' | 'none';
  maskedKeyHint: string | null;
  hasStoredKey: boolean;
  hasEnvKey: boolean;
}> {
  const stored = await loadStoredGroqSettings();
  const decryptedSavedKey = decryptApiKey(stored.encryptedApiKey);
  const envKeyRaw = (process.env['GROQ_API_KEY'] || '').trim();
  const hasStoredKey = Boolean(decryptedSavedKey);
  const hasEnvKey = !isPlaceholderOrEmptyGroqKey(envKeyRaw);

  if (decryptedSavedKey) {
    return {
      stored,
      apiKey: decryptedSavedKey,
      keySource: 'admin_settings',
      maskedKeyHint: stored.maskedKeyHint || maskGroqKeyHint(decryptedSavedKey),
      hasStoredKey,
      hasEnvKey,
    };
  }

  if (hasEnvKey) {
    return {
      stored,
      apiKey: envKeyRaw,
      keySource: 'env',
      maskedKeyHint: maskGroqKeyHint(envKeyRaw),
      hasStoredKey,
      hasEnvKey,
    };
  }

  return {
    stored,
    apiKey: null,
    keySource: 'none',
    maskedKeyHint: null,
    hasStoredKey,
    hasEnvKey,
  };
}

export async function getSanitizedGroqSettings(canEdit: boolean): Promise<GroqSettingsPublic> {
  const { stored, apiKey, keySource, maskedKeyHint, hasStoredKey, hasEnvKey } =
    await resolveEffectiveGroqConfig();
  return {
    enabled: stored.enabled,
    defaultModel: stored.defaultModel,
    temperature: Number((stored.temperatureMilli / 1000).toFixed(2)),
    maxTokens: stored.maxTokens,
    hasStoredKey,
    hasEnvKey,
    configured: Boolean(apiKey),
    keySource,
    maskedKey: maskedKeyHint,
    rateLimitPerMin: GROQ_RATE_LIMIT_PER_MIN,
    updatedBy: stored.updatedBy,
    updatedAt: stored.updatedAt,
    availableModels: GROQ_MODELS,
    canEdit,
  };
}

export async function updateGroqAdminSettings(params: {
  enabled?: boolean;
  defaultModel?: string;
  temperature?: number;
  maxTokens?: number;
  apiKey?: string | null;
  clearApiKey?: boolean;
  actorName: string;
}): Promise<GroqSettingsPublic> {
  const current = await loadStoredGroqSettings();

  const nextEnabled = typeof params.enabled === 'boolean' ? params.enabled : current.enabled;
  const nextModel: GroqModelId = isValidGroqModel(params.defaultModel)
    ? params.defaultModel
    : current.defaultModel;
  const nextTempMilli =
    typeof params.temperature === 'number' && Number.isFinite(params.temperature)
      ? Math.min(1000, Math.max(0, Math.round(params.temperature * 1000)))
      : current.temperatureMilli;
  const nextMaxTokens =
    typeof params.maxTokens === 'number' && Number.isFinite(params.maxTokens)
      ? Math.min(8192, Math.max(64, Math.round(params.maxTokens)))
      : current.maxTokens;

  let nextEncryptedKey = current.encryptedApiKey;
  let nextMask = current.maskedKeyHint;

  if (params.clearApiKey) {
    nextEncryptedKey = null;
    nextMask = null;
  } else if (typeof params.apiKey === 'string' && params.apiKey.trim()) {
    const cleaned = params.apiKey.trim();
    if (isPlaceholderOrEmptyGroqKey(cleaned)) {
      throw new GroqServiceError(
        'Please enter a valid Groq API key (not a placeholder).',
        400,
        'INVALID_GROQ_KEY_FORMAT',
      );
    }
    nextEncryptedKey = encryptApiKey(cleaned);
    nextMask = maskGroqKeyHint(cleaned);
  }

  await saveStoredGroqSettings({
    enabled: nextEnabled,
    defaultModel: nextModel,
    temperatureMilli: nextTempMilli,
    maxTokens: nextMaxTokens,
    encryptedApiKey: nextEncryptedKey,
    maskedKeyHint: nextMask,
    updatedBy: params.actorName,
    updatedAt: new Date().toISOString(),
  });

  return getSanitizedGroqSettings(true);
}

function classifyGroqError(err: unknown): {
  isAuthError: boolean;
  isRateLimit: boolean;
  safeReason: string;
} {
  const status =
    typeof err === 'object' && err !== null && 'status' in err
      ? Number((err as { status?: number }).status)
      : undefined;
  const rawMsg = err instanceof Error ? err.message : String(err || '');

  if (status === 401 || status === 403 || /invalid api key|unauthorized/i.test(rawMsg)) {
    return {
      isAuthError: true,
      isRateLimit: false,
      safeReason: 'Groq API key is invalid or unauthorized. Ask Priyatham to update it in Settings.',
    };
  }
  if (status === 429 || /rate[_\s-]*limit|too many requests|429/i.test(rawMsg)) {
    return {
      isAuthError: false,
      isRateLimit: true,
      safeReason: 'Groq rate limit reached',
    };
  }
  if (/timeout|timed out|abort/i.test(rawMsg)) {
    return {
      isAuthError: false,
      isRateLimit: false,
      safeReason: 'Model timed out',
    };
  }
  return {
    isAuthError: false,
    isRateLimit: false,
    safeReason: status ? `Model error (HTTP ${status})` : 'Temporary Groq model error',
  };
}

function buildGroqMessages(
  prompt: string,
  options: Pick<AskGroqOptions, 'systemPrompt' | 'history'>,
): Array<{ role: 'system' | 'user' | 'assistant'; content: string }> {
  const msgs: Array<{ role: 'system' | 'user' | 'assistant'; content: string }> = [
    {
      role: 'system',
      content:
        options.systemPrompt?.trim() ||
        'You are PRISM AI running on Groq high-speed inference. Provide clear, accurate, grounded answers in clean Markdown.',
    },
  ];
  if (Array.isArray(options.history)) {
    for (const h of options.history.slice(-14)) {
      if ((h.role === 'user' || h.role === 'assistant') && h.content.trim()) {
        msgs.push({ role: h.role, content: h.content.slice(0, 10_000) });
      }
    }
  }
  msgs.push({ role: 'user', content: prompt });
  return msgs;
}

/**
 * Reusable non-streaming Groq completion with automatic 4-model fallback chain.
 */
export async function askGroq(prompt: string, options: AskGroqOptions = {}): Promise<AskGroqResult> {
  const startedAt = Date.now();
  const { stored, apiKey } = await resolveEffectiveGroqConfig();

  if (!stored.enabled && !options.apiKeyOverride) {
    throw new GroqServiceError(
      'Groq AI is currently disabled. Ask Priyatham to enable Groq in Settings.',
      403,
      'GROQ_DISABLED',
    );
  }

  const effectiveKey =
    options.apiKeyOverride && !isPlaceholderOrEmptyGroqKey(options.apiKeyOverride)
      ? options.apiKeyOverride.trim()
      : apiKey;

  if (!effectiveKey) {
    throw new GroqServiceError(
      'Groq API Key not configured. Ask Priyatham to add key in Settings.',
      422,
      'GROQ_NOT_CONFIGURED',
    );
  }

  const temperature =
    typeof options.temperature === 'number' && Number.isFinite(options.temperature)
      ? Math.min(1, Math.max(0, options.temperature))
      : stored.temperatureMilli / 1000;
  const maxTokens =
    typeof options.maxTokens === 'number' && Number.isFinite(options.maxTokens)
      ? Math.min(8192, Math.max(64, Math.round(options.maxTokens)))
      : stored.maxTokens;

  const fallbackOrder =
    options.fallbackOrder && options.fallbackOrder.length > 0
      ? options.fallbackOrder
      : buildGroqFallbackOrder(options.model || stored.defaultModel);
  const initialModel = fallbackOrder[0];
  const client = createGroqClient(effectiveKey);
  const messages = buildGroqMessages(prompt, options);
  const fallbackEvents: string[] = [];

  for (let i = 0; i < fallbackOrder.length; i += 1) {
    const candidateModel = fallbackOrder[i];
    if (options.signal?.aborted) {
      throw new GroqServiceError('Request cancelled.', 499, 'ABORTED');
    }

    try {
      let completion;
      try {
        completion = await client.chat.completions.create(
          {
            model: candidateModel,
            messages,
            temperature,
            max_tokens: maxTokens,
            ...(options.responseFormatJson ? { response_format: { type: 'json_object' } } : {}),
          },
          options.signal ? { signal: options.signal } : undefined,
        );
      } catch (jsonModeErr) {
        const jsonErrStatus =
          typeof jsonModeErr === 'object' && jsonModeErr !== null && 'status' in jsonModeErr
            ? Number((jsonModeErr as { status?: unknown }).status)
            : 0;
        const errMsg = jsonModeErr instanceof Error ? jsonModeErr.message.toLowerCase() : '';
        if (
          options.responseFormatJson &&
          (jsonErrStatus === 400 ||
            errMsg.includes('response_format') ||
            errMsg.includes('json_object') ||
            errMsg.includes('json_validate_failed'))
        ) {
          completion = await client.chat.completions.create(
            {
              model: candidateModel,
              messages,
              temperature,
              max_tokens: Math.max(maxTokens, 512),
            },
            options.signal ? { signal: options.signal } : undefined,
          );
        } else {
          throw jsonModeErr;
        }
      }

      const text = completion.choices?.[0]?.message?.content?.trim() || '';
      if (!text) {
        throw new Error('Empty response returned by Groq model');
      }

      const inputTokens =
        typeof completion.usage?.prompt_tokens === 'number' ? completion.usage.prompt_tokens : 0;
      const outputTokens =
        typeof completion.usage?.completion_tokens === 'number' ? completion.usage.completion_tokens : 0;
      const tokensUsed =
        typeof completion.usage?.total_tokens === 'number'
          ? completion.usage.total_tokens
          : inputTokens + outputTokens > 0
            ? inputTokens + outputTokens
            : Math.max(1, Math.round((prompt.length + text.length) / 4));

      return {
        text,
        modelUsed: candidateModel,
        modelLabel: formatGroqModelLabel(candidateModel),
        tokensUsed,
        inputTokens,
        outputTokens,
        durationMs: Date.now() - startedAt,
        status: 'completed',
        switchedFromModel: candidateModel !== initialModel ? initialModel : null,
        fallbackEvents,
      };
    } catch (err) {
      if (options.signal?.aborted) {
        throw new GroqServiceError('Request cancelled.', 499, 'ABORTED');
      }

      const classified = classifyGroqError(err);
      if (classified.isAuthError) {
        throw new GroqServiceError(classified.safeReason, 401, 'GROQ_AUTH_ERROR');
      }

      const nextModel = fallbackOrder[i + 1];
      if (nextModel) {
        const notice = classified.isRateLimit
          ? 'Groq rate limit reached, switching to fallback model...'
          : `Groq fallback (${classified.safeReason}), switching model...`;
        console.warn(`${notice} (${candidateModel} -> ${nextModel})`);
        fallbackEvents.push(`${notice} (${candidateModel} -> ${nextModel})`);
        options.onFallback?.({
          fromModel: candidateModel,
          toModel: nextModel,
          reason: classified.safeReason,
        });
        continue;
      }

      throw new GroqServiceError(
        classified.isRateLimit
          ? 'All Groq fallback models are currently rate limited. Please try again in a moment.'
          : 'Groq AI service is temporarily unavailable. Please retry or switch provider.',
        503,
        classified.isRateLimit ? 'GROQ_RATE_LIMITED' : 'GROQ_UNAVAILABLE',
        true,
      );
    }
  }

  throw new GroqServiceError('Groq AI could not complete the request.', 503, 'GROQ_UNAVAILABLE', true);
}

/**
 * Streaming Groq completion with automatic 4-model fallback chain and SSE token delivery.
 */
export async function streamGroq(
  prompt: string,
  options: AskGroqOptions = {},
  onEvent?: (ev: GroqStreamEvent) => void,
): Promise<StreamGroqResult> {
  const startedAt = Date.now();
  const { stored, apiKey } = await resolveEffectiveGroqConfig();

  if (!stored.enabled && !options.apiKeyOverride) {
    throw new GroqServiceError(
      'Groq AI is currently disabled. Ask Priyatham to enable Groq in Settings.',
      403,
      'GROQ_DISABLED',
    );
  }

  const effectiveKey =
    options.apiKeyOverride && !isPlaceholderOrEmptyGroqKey(options.apiKeyOverride)
      ? options.apiKeyOverride.trim()
      : apiKey;

  if (!effectiveKey) {
    throw new GroqServiceError(
      'Groq API Key not configured. Ask Priyatham to add key in Settings.',
      422,
      'GROQ_NOT_CONFIGURED',
    );
  }

  const temperature =
    typeof options.temperature === 'number' && Number.isFinite(options.temperature)
      ? Math.min(1, Math.max(0, options.temperature))
      : stored.temperatureMilli / 1000;
  const maxTokens =
    typeof options.maxTokens === 'number' && Number.isFinite(options.maxTokens)
      ? Math.min(8192, Math.max(64, Math.round(options.maxTokens)))
      : stored.maxTokens;

  const fallbackOrder = buildGroqFallbackOrder(options.model || stored.defaultModel);
  const initialModel = fallbackOrder[0];
  const client = createGroqClient(effectiveKey);
  const messages = buildGroqMessages(prompt, options);
  const fallbackEvents: string[] = [];

  for (let i = 0; i < fallbackOrder.length; i += 1) {
    const candidateModel = fallbackOrder[i];
    if (options.signal?.aborted) {
      return {
        text: '',
        modelUsed: candidateModel,
        modelLabel: formatGroqModelLabel(candidateModel),
        tokensUsed: 0,
        durationMs: Date.now() - startedAt,
        switchedFromModel: null,
        fallbackEvents,
        aborted: true,
      };
    }

    let fullText = '';
    let exactTokens = 0;

    try {
      const stream = await client.chat.completions.create(
        {
          model: candidateModel,
          messages,
          temperature,
          max_tokens: maxTokens,
          stream: true,
        },
        options.signal ? { signal: options.signal } : undefined,
      );

      for await (const chunk of stream) {
        if (options.signal?.aborted) {
          return {
            text: fullText,
            modelUsed: candidateModel,
            modelLabel: formatGroqModelLabel(candidateModel),
            tokensUsed: exactTokens || Math.round((prompt.length + fullText.length) / 4),
            durationMs: Date.now() - startedAt,
            switchedFromModel: candidateModel !== initialModel ? initialModel : null,
            fallbackEvents,
            aborted: true,
          };
        }

        const delta = chunk.choices?.[0]?.delta?.content || '';
        if (delta) {
          fullText += delta;
          onEvent?.({ type: 'delta', text: delta });
        }

        const usageCarrier = chunk as unknown as {
          usage?: { total_tokens?: number };
          x_groq?: { usage?: { total_tokens?: number } };
        };
        const chunkTokens =
          usageCarrier.x_groq?.usage?.total_tokens ?? usageCarrier.usage?.total_tokens;
        if (typeof chunkTokens === 'number' && chunkTokens > 0) {
          exactTokens = chunkTokens;
        }
      }

      if (!fullText.trim()) {
        throw new Error('Empty stream returned by Groq model');
      }

      const tokensUsed =
        exactTokens > 0
          ? exactTokens
          : Math.max(1, Math.round((prompt.length + fullText.length) / 4));

      return {
        text: fullText,
        modelUsed: candidateModel,
        modelLabel: formatGroqModelLabel(candidateModel),
        tokensUsed,
        durationMs: Date.now() - startedAt,
        switchedFromModel: candidateModel !== initialModel ? initialModel : null,
        fallbackEvents,
        aborted: false,
      };
    } catch (err) {
      if (options.signal?.aborted) {
        return {
          text: fullText,
          modelUsed: candidateModel,
          modelLabel: formatGroqModelLabel(candidateModel),
          tokensUsed: exactTokens || Math.round((prompt.length + fullText.length) / 4),
          durationMs: Date.now() - startedAt,
          switchedFromModel: candidateModel !== initialModel ? initialModel : null,
          fallbackEvents,
          aborted: true,
        };
      }

      // If partial tokens were already streamed to client, do not mix two responses in one stream
      if (fullText.length > 0) {
        throw new GroqServiceError(
          'Groq stream was interrupted mid-response. Please retry.',
          503,
          'GROQ_STREAM_INTERRUPTED',
          true,
        );
      }

      const classified = classifyGroqError(err);
      if (classified.isAuthError) {
        throw new GroqServiceError(classified.safeReason, 401, 'GROQ_AUTH_ERROR');
      }

      const nextModel = fallbackOrder[i + 1];
      if (nextModel) {
        const notice = 'Groq rate limit reached, switching to fallback model...';
        console.warn(`${notice} (${candidateModel} -> ${nextModel}: ${classified.safeReason})`);
        fallbackEvents.push(`${notice} (${candidateModel} -> ${nextModel})`);
        onEvent?.({ type: 'status', message: notice, model: nextModel });
        continue;
      }

      throw new GroqServiceError(
        classified.isRateLimit
          ? 'All Groq fallback models are currently rate limited. Please try again in a moment.'
          : 'Groq AI service is temporarily unavailable. Please retry.',
        503,
        classified.isRateLimit ? 'GROQ_RATE_LIMITED' : 'GROQ_UNAVAILABLE',
        true,
      );
    }
  }

  throw new GroqServiceError('Groq AI could not complete the request.', 503, 'GROQ_UNAVAILABLE', true);
}

export async function testGroqConnection(apiKeyOverride?: string): Promise<{
  ok: boolean;
  model: GroqModelId;
  modelLabel: string;
  reply: string;
  latencyMs: number;
  tokensUsed: number;
}> {
  const res = await askGroq('Hello', {
    maxTokens: 32,
    temperature: 0.1,
    apiKeyOverride,
  });
  return {
    ok: true,
    model: res.modelUsed,
    modelLabel: res.modelLabel,
    reply: res.text.slice(0, 120),
    latencyMs: res.durationMs,
    tokensUsed: res.tokensUsed,
  };
}
