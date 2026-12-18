import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { PRISM_AI_MODEL } from './aiService.ts';
import { resolveEffectiveGroqConfig, updateGroqAdminSettings } from './groqService.ts';
import { GROQ_DEFAULT_MODEL, isPlaceholderOrEmptyGroqKey } from './config/groq.ts';

export type ManagedProviderId =
  | 'gemini'
  | 'groq'
  | 'sambanova'
  | 'openrouter'
  | 'mistral'
  | 'cloudflare'
  | 'nvidia';

export interface ProviderStaticConfig {
  id: ManagedProviderId;
  name: string;
  shortLabel: string;
  roleLabel: string;
  model: string;
  badgeText: string;
  envVar: string;
  endpoint?: string;
}

export const MANAGED_PROVIDERS: ProviderStaticConfig[] = [
  {
    id: 'gemini',
    name: 'Google Gemini',
    shortLabel: 'Gemini',
    roleLabel: 'Primary',
    model: PRISM_AI_MODEL,
    badgeText: 'Answered by Gemini - 3.5 Flash Lite',
    envVar: 'GEMINI_API_KEY',
  },
  {
    id: 'groq',
    name: 'Groq',
    shortLabel: 'Groq',
    roleLabel: 'Backup 1',
    model: GROQ_DEFAULT_MODEL,
    badgeText: 'Answered by Groq - GPT-OSS 120B',
    envVar: 'GROQ_API_KEY',
    endpoint: 'https://api.groq.com/openai/v1/chat/completions',
  },
  {
    id: 'sambanova',
    name: 'SambaNova',
    shortLabel: 'SambaNova',
    roleLabel: 'Backup 2',
    model: 'Meta-Llama-3.1-70B-Instruct',
    badgeText: 'Answered by SambaNova - Llama 3.1 70B',
    envVar: 'SAMBANOVA_API_KEY',
    endpoint: 'https://api.sambanova.ai/v1/chat/completions',
  },
  {
    id: 'openrouter',
    name: 'OpenRouter',
    shortLabel: 'OpenRouter',
    roleLabel: 'Backup 3',
    model: 'meta-llama/llama-3.1-8b-instruct:free',
    badgeText: 'Answered by OpenRouter - Llama 3.1 Free',
    envVar: 'OPENROUTER_API_KEY',
    endpoint: 'https://openrouter.ai/api/v1/chat/completions',
  },
  {
    id: 'mistral',
    name: 'Mistral',
    shortLabel: 'Mistral',
    roleLabel: 'Backup 4',
    model: 'mistral-small-latest',
    badgeText: 'Answered by Mistral - Small',
    envVar: 'MISTRAL_API_KEY',
    endpoint: 'https://api.mistral.ai/v1/chat/completions',
  },
  {
    id: 'cloudflare',
    name: 'Cloudflare Workers AI',
    shortLabel: 'Cloudflare',
    roleLabel: 'Backup 5',
    model: '@cf/meta/llama-3.1-8b-instruct',
    badgeText: 'Answered by Cloudflare - Llama 3.1',
    envVar: 'CLOUDFLARE_API_KEY',
  },
  {
    id: 'nvidia',
    name: 'NVIDIA NIM',
    shortLabel: 'NVIDIA',
    roleLabel: 'Backup 6',
    model: 'meta/llama-3.1-70b-instruct',
    badgeText: 'Answered by NVIDIA - Llama 3.1 70B',
    envVar: 'NVIDIA_API_KEY',
    endpoint: 'https://integrate.api.nvidia.com/v1/chat/completions',
  },
];

interface StoredProviderEntry {
  enabled: boolean;
  model?: string;
  encryptedApiKey?: string | null;
  maskedKeyHint?: string | null;
  updatedAt?: string;
  updatedBy?: string | null;
  lastStatus?: 'connected' | 'ready' | 'failed' | 'not_configured' | 'disabled';
  lastError?: string | null;
  lastLatencyMs?: number | null;
}

type StoredProviderMap = Record<ManagedProviderId, StoredProviderEntry>;

export interface ManagedProviderPublic {
  id: ManagedProviderId;
  name: string;
  shortLabel: string;
  roleLabel: string;
  model: string;
  badgeText: string;
  envVar: string;
  enabled: boolean;
  configured: boolean;
  hasEnvKey: boolean;
  hasStoredKey: boolean;
  keySource: 'admin_settings' | 'env' | 'none';
  maskedKey: string | null;
  status: 'connected' | 'ready' | 'failed' | 'not_configured' | 'disabled';
  lastError: string | null;
  lastLatencyMs: number | null;
  updatedAt: string | null;
  updatedBy: string | null;
}

const isVercel = process.env['VERCEL'] === '1' || Boolean(process.env['VERCEL_ENV']);
const DATA_DIR = isVercel ? '/tmp/prism-ai-data' : path.resolve(process.cwd(), '.data');
const PROVIDERS_FILE = path.join(DATA_DIR, 'prism-provider-settings.json');
const CIPHER_SEED_FILE = path.join(DATA_DIR, 'prism-provider-cipher.key');

const globalRef = globalThis as typeof globalThis & {
  __prismManagedProviderMap?: StoredProviderMap;
};

function defaultProviderMap(): StoredProviderMap {
  return {
    gemini: { enabled: true, model: PRISM_AI_MODEL },
    groq: { enabled: true, model: GROQ_DEFAULT_MODEL },
    sambanova: { enabled: true, model: 'Meta-Llama-3.1-70B-Instruct' },
    openrouter: { enabled: true, model: 'meta-llama/llama-3.1-8b-instruct:free' },
    mistral: { enabled: true, model: 'mistral-small-latest' },
    cloudflare: { enabled: true, model: '@cf/meta/llama-3.1-8b-instruct' },
    nvidia: { enabled: true, model: 'meta/llama-3.1-70b-instruct' },
  };
}

function getCipherKey(): Buffer {
  const envSecret = (process.env['AUTH_SECRET'] || process.env['GROQ_SETTINGS_SECRET'] || '').trim();
  if (envSecret.length >= 16) {
    return crypto.createHash('sha256').update(`prism-prov:${envSecret}`).digest();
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
    const seed = crypto.randomBytes(32).toString('hex');
    fs.writeFileSync(CIPHER_SEED_FILE, seed, { mode: 0o600 });
    return crypto.createHash('sha256').update(seed).digest();
  } catch {
    const g = globalThis as typeof globalThis & { __prismProvFallbackKey?: Buffer };
    if (!g.__prismProvFallbackKey) {
      g.__prismProvFallbackKey = crypto.randomBytes(32);
    }
    return g.__prismProvFallbackKey;
  }
}

function encryptSecret(plaintext: string): string {
  const key = getCipherKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('base64url')}.${tag.toString('base64url')}.${encrypted.toString('base64url')}`;
}

function decryptSecret(payload: string | null | undefined): string | null {
  if (!payload || typeof payload !== 'string') return null;
  const parts = payload.split('.');
  if (parts.length !== 3) return null;
  try {
    const key = getCipherKey();
    const iv = Buffer.from(parts[0], 'base64url');
    const tag = Buffer.from(parts[1], 'base64url');
    const ct = Buffer.from(parts[2], 'base64url');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    const out = Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8').trim();
    return out.length >= 8 ? out : null;
  } catch {
    return null;
  }
}

function isPlaceholderKey(raw: string | undefined | null): boolean {
  if (!raw || typeof raw !== 'string') return true;
  const trimmed = raw.trim();
  if (trimmed.length < 10 || /\s/.test(trimmed)) return true;
  const lower = trimmed.toLowerCase();
  return (
    lower.includes('your_') ||
    lower.includes('placeholder') ||
    lower.includes('changeme') ||
    lower === 'my_gemini_api_key' ||
    isPlaceholderOrEmptyGroqKey(trimmed)
  );
}

export function maskSecretHint(key: string): string {
  const trimmed = key.trim();
  if (trimmed.length <= 8) return '••••••••';
  return `${trimmed.slice(0, 4)}••••${trimmed.slice(-4)}`;
}

function loadProviderMap(): StoredProviderMap {
  if (globalRef.__prismManagedProviderMap) return globalRef.__prismManagedProviderMap;
  const base = defaultProviderMap();
  try {
    if (fs.existsSync(PROVIDERS_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(PROVIDERS_FILE, 'utf8')) as Partial<StoredProviderMap>;
      for (const cfg of MANAGED_PROVIDERS) {
        const entry = parsed[cfg.id];
        if (entry) {
          const normalizedModel =
            cfg.id === 'gemini' && entry.model === 'gemini-2.0-flash'
              ? PRISM_AI_MODEL
              : cfg.id === 'groq' && entry.model === 'llama-3.3-70b-versatile'
                ? GROQ_DEFAULT_MODEL
                : entry.model;
          base[cfg.id] = { ...base[cfg.id], ...entry, ...(normalizedModel ? { model: normalizedModel } : {}) };
        }
      }
    }
  } catch {
    // Ignore corrupt cache file
  }
  globalRef.__prismManagedProviderMap = base;
  return base;
}

function persistProviderMap(map: StoredProviderMap): void {
  globalRef.__prismManagedProviderMap = map;
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
    }
    fs.writeFileSync(PROVIDERS_FILE, JSON.stringify(map, null, 2), { mode: 0o600 });
  } catch {
    // Best-effort serverless fallback keeps in-memory global cache
  }
}

export function isValidManagedProviderId(val: unknown): val is ManagedProviderId {
  return (
    val === 'gemini' ||
    val === 'groq' ||
    val === 'sambanova' ||
    val === 'openrouter' ||
    val === 'mistral' ||
    val === 'cloudflare' ||
    val === 'nvidia'
  );
}

export async function resolveProviderRuntimeConfig(id: ManagedProviderId): Promise<{
  config: ProviderStaticConfig;
  enabled: boolean;
  apiKey: string | null;
  accountId?: string | null;
  keySource: 'admin_settings' | 'env' | 'none';
  model: string;
}> {
  const cfg = MANAGED_PROVIDERS.find((p) => p.id === id)!;
  const map = loadProviderMap();
  const entry = map[id] || { enabled: true };

  if (id === 'groq') {
    const groqRec = await resolveEffectiveGroqConfig().catch(() => null);
    const groqKey =
      groqRec?.apiKey || (!isPlaceholderKey(process.env['GROQ_API_KEY']) ? process.env['GROQ_API_KEY']!.trim() : null);
    const groqSource: 'admin_settings' | 'env' | 'none' = groqRec?.hasStoredKey
      ? 'admin_settings'
      : groqKey
        ? 'env'
        : 'none';
    const enabled = entry.enabled !== false && (groqRec ? groqRec.stored.enabled : true);
    return {
      config: cfg,
      enabled,
      apiKey: groqKey,
      keySource: groqSource,
      model: entry.model || groqRec?.stored.defaultModel || cfg.model,
    };
  }

  const storedKey = decryptSecret(entry.encryptedApiKey);
  const rawEnv =
    id === 'cloudflare'
      ? process.env['CLOUDFLARE_API_KEY'] || process.env['CLOUDFLARE_API_TOKEN']
      : process.env[cfg.envVar];
  const envKey = !isPlaceholderKey(rawEnv) ? rawEnv!.trim() : null;
  const accountId =
    id === 'cloudflare' && !isPlaceholderKey(process.env['CLOUDFLARE_ACCOUNT_ID'])
      ? process.env['CLOUDFLARE_ACCOUNT_ID']!.trim()
      : null;

  const apiKey = id === 'cloudflare' ? (accountId ? storedKey || envKey : null) : storedKey || envKey;
  const keySource: 'admin_settings' | 'env' | 'none' = storedKey
    ? 'admin_settings'
    : envKey
      ? 'env'
      : 'none';

  return {
    config: cfg,
    enabled: entry.enabled !== false,
    apiKey,
    accountId,
    keySource,
    model: entry.model || cfg.model,
  };
}

export async function listManagedProvidersPublic(): Promise<ManagedProviderPublic[]> {
  const map = loadProviderMap();
  const out: ManagedProviderPublic[] = [];

  for (const cfg of MANAGED_PROVIDERS) {
    const runtime = await resolveProviderRuntimeConfig(cfg.id);
    const entry = map[cfg.id] || { enabled: true };
    const rawEnv =
      cfg.id === 'cloudflare'
        ? process.env['CLOUDFLARE_API_KEY'] || process.env['CLOUDFLARE_API_TOKEN']
        : process.env[cfg.envVar];
    const hasEnvKey = !isPlaceholderKey(rawEnv);
    const hasStoredKey = runtime.keySource === 'admin_settings';
    const configured = Boolean(runtime.apiKey);

    let status: ManagedProviderPublic['status'] = 'not_configured';
    if (!runtime.enabled) {
      status = 'disabled';
    } else if (!configured) {
      status = 'not_configured';
    } else if (entry.lastStatus === 'connected' || entry.lastStatus === 'failed') {
      status = entry.lastStatus;
    } else {
      status = 'ready';
    }

    out.push({
      id: cfg.id,
      name: cfg.name,
      shortLabel: cfg.shortLabel,
      roleLabel: cfg.roleLabel,
      model: runtime.model,
      badgeText: cfg.badgeText,
      envVar: cfg.envVar,
      enabled: runtime.enabled,
      configured,
      hasEnvKey,
      hasStoredKey,
      keySource: runtime.keySource,
      maskedKey: runtime.apiKey ? entry.maskedKeyHint || maskSecretHint(runtime.apiKey) : null,
      status,
      lastError: entry.lastError || null,
      lastLatencyMs: typeof entry.lastLatencyMs === 'number' ? entry.lastLatencyMs : null,
      updatedAt: entry.updatedAt || null,
      updatedBy: entry.updatedBy || null,
    });
  }

  return out;
}

export function recordProviderRuntimeOutcome(
  id: ManagedProviderId,
  outcome: { ok: boolean; latencyMs?: number; error?: string },
): void {
  const map = loadProviderMap();
  const cur = map[id] || { enabled: true };
  map[id] = {
    ...cur,
    lastStatus: outcome.ok ? 'connected' : 'failed',
    lastError: outcome.ok ? null : outcome.error || 'Provider request failed',
    ...(typeof outcome.latencyMs === 'number' ? { lastLatencyMs: outcome.latencyMs } : {}),
  };
  persistProviderMap(map);
}

export async function updateManagedProviderSettings(
  id: ManagedProviderId,
  patch: {
    enabled?: boolean;
    apiKey?: string;
    clearApiKey?: boolean;
    model?: string;
    updatedBy?: string | null;
  },
): Promise<ManagedProviderPublic> {
  const map = loadProviderMap();
  const cfg = MANAGED_PROVIDERS.find((p) => p.id === id)!;
  const cur = map[id] || { enabled: true, model: cfg.model };

  if (id === 'groq') {
    await updateGroqAdminSettings({
      ...(typeof patch.enabled === 'boolean' ? { enabled: patch.enabled } : {}),
      ...(patch.apiKey ? { apiKey: patch.apiKey } : {}),
      ...(patch.clearApiKey ? { clearApiKey: true } : {}),
      actorName: patch.updatedBy || 'Priyatham',
    }).catch(() => {});
  }

  const nextEntry: StoredProviderEntry = {
    ...cur,
    enabled: typeof patch.enabled === 'boolean' ? patch.enabled : cur.enabled,
    model:
      typeof patch.model === 'string' && patch.model.trim().length > 1
        ? patch.model.trim().slice(0, 120)
        : cur.model || cfg.model,
    updatedAt: new Date().toISOString(),
    updatedBy: patch.updatedBy || cur.updatedBy || 'Priyatham',
  };

  if (patch.clearApiKey) {
    nextEntry.encryptedApiKey = null;
    nextEntry.maskedKeyHint = null;
    nextEntry.lastError = null;
    nextEntry.lastStatus = undefined;
  } else if (typeof patch.apiKey === 'string' && patch.apiKey.trim().length > 0) {
    const cleanKey = patch.apiKey.trim();
    if (cleanKey.length < 10 || /\s/.test(cleanKey)) {
      throw new Error(`Invalid API key format for ${cfg.name}.`);
    }
    nextEntry.encryptedApiKey = encryptSecret(cleanKey);
    nextEntry.maskedKeyHint = maskSecretHint(cleanKey);
    nextEntry.lastError = null;
    nextEntry.lastStatus = 'ready';
  }

  map[id] = nextEntry;
  persistProviderMap(map);

  const list = await listManagedProvidersPublic();
  return list.find((p) => p.id === id)!;
}

export async function testManagedProviderConnection(
  id: ManagedProviderId,
  apiKeyOverride?: string,
): Promise<{
  ok: boolean;
  providerId: ManagedProviderId;
  name: string;
  model: string;
  latencyMs: number;
  reply?: string;
  error?: string;
}> {
  const runtime = await resolveProviderRuntimeConfig(id);
  const apiKey = apiKeyOverride?.trim() || runtime.apiKey;
  const startedAt = Date.now();

  if (!apiKey) {
    return {
      ok: false,
      providerId: id,
      name: runtime.config.name,
      model: runtime.model,
      latencyMs: 0,
      error: `${runtime.config.envVar} is not configured.`,
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12_000);
  timer.unref?.();

  try {
    if (id === 'gemini') {
      const { GoogleGenAI } = await import('@google/genai');
      const ai = new GoogleGenAI({
        apiKey,
        httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
      });
      const resp = await ai.models.generateContent({
        model: runtime.model,
        contents: 'Reply with "PRISM Gemini Ready" in 3 words.',
        config: { abortSignal: controller.signal },
      });
      const reply = (resp.text || '').trim();
      const latencyMs = Date.now() - startedAt;
      recordProviderRuntimeOutcome(id, { ok: Boolean(reply), latencyMs });
      return {
        ok: Boolean(reply),
        providerId: id,
        name: runtime.config.name,
        model: runtime.model,
        latencyMs,
        reply: reply || 'No text returned.',
      };
    }

    if (id === 'cloudflare') {
      const accountId = runtime.accountId;
      if (!accountId) {
        return {
          ok: false,
          providerId: id,
          name: runtime.config.name,
          model: runtime.model,
          latencyMs: Date.now() - startedAt,
          error: 'CLOUDFLARE_ACCOUNT_ID is not configured.',
        };
      }
      const cfResp = await fetch(
        `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/ai/run/${runtime.model}`,
        {
          method: 'POST',
          signal: controller.signal,
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify({
            messages: [{ role: 'user', content: 'Reply with OK in one word.' }],
          }),
        },
      );
      const latencyMs = Date.now() - startedAt;
      if (!cfResp.ok) {
        const errBody = await cfResp.text().catch(() => '');
        const errMsg = `HTTP ${cfResp.status}${errBody ? `: ${errBody.slice(0, 140)}` : ''}`;
        recordProviderRuntimeOutcome(id, { ok: false, latencyMs, error: errMsg });
        return { ok: false, providerId: id, name: runtime.config.name, model: runtime.model, latencyMs, error: errMsg };
      }
      const cfJson = (await cfResp.json()) as { result?: { response?: string } };
      const reply = (cfJson.result?.response || '').trim();
      recordProviderRuntimeOutcome(id, { ok: true, latencyMs });
      return { ok: true, providerId: id, name: runtime.config.name, model: runtime.model, latencyMs, reply: reply || 'OK' };
    }

    const endpoint = runtime.config.endpoint!;
    const resp = await fetch(endpoint, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
        ...(id === 'openrouter' ? { 'X-Title': 'PRISM AI' } : {}),
      },
      body: JSON.stringify({
        model: runtime.model,
        messages: [{ role: 'user', content: 'Reply with OK in one word.' }],
        max_tokens: 24,
        temperature: 0.1,
      }),
    });

    const latencyMs = Date.now() - startedAt;
    if (!resp.ok) {
      const errBody = await resp.text().catch(() => '');
      const errMsg = `HTTP ${resp.status}${errBody ? `: ${errBody.slice(0, 140)}` : ''}`;
      recordProviderRuntimeOutcome(id, { ok: false, latencyMs, error: errMsg });
      return {
        ok: false,
        providerId: id,
        name: runtime.config.name,
        model: runtime.model,
        latencyMs,
        error: errMsg,
      };
    }

    const json = (await resp.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const reply = (json.choices?.[0]?.message?.content || '').trim();
    recordProviderRuntimeOutcome(id, { ok: true, latencyMs });
    return {
      ok: true,
      providerId: id,
      name: runtime.config.name,
      model: runtime.model,
      latencyMs,
      reply: reply || 'OK',
    };
  } catch (err) {
    const latencyMs = Date.now() - startedAt;
    const msg = err instanceof Error ? err.message : 'Connection test failed.';
    recordProviderRuntimeOutcome(id, { ok: false, latencyMs, error: msg });
    return {
      ok: false,
      providerId: id,
      name: runtime.config.name,
      model: runtime.model,
      latencyMs,
      error: msg,
    };
  } finally {
    clearTimeout(timer);
  }
}
