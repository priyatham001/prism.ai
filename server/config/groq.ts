import Groq from 'groq-sdk';

export type GroqModelId =
  | 'llama-3.3-70b-versatile'
  | 'llama-3.1-8b-instant'
  | 'mixtral-8x7b-32768'
  | 'gemma2-9b-it';

export interface GroqModelDefinition {
  id: GroqModelId;
  label: string;
  tier: 'primary' | 'fallback';
  note: string;
}

export const GROQ_MODELS: readonly GroqModelDefinition[] = [
  {
    id: 'llama-3.3-70b-versatile',
    label: 'Llama 3.3 70B',
    tier: 'primary',
    note: 'Primary · Balanced intelligence & speed',
  },
  {
    id: 'llama-3.1-8b-instant',
    label: 'Llama 3.1 8B Instant',
    tier: 'fallback',
    note: 'Fallback 1 · Fastest ultra-low latency',
  },
  {
    id: 'mixtral-8x7b-32768',
    label: 'Mixtral 8x7B',
    tier: 'fallback',
    note: 'Fallback 2 · 32K context mixture-of-experts',
  },
  {
    id: 'gemma2-9b-it',
    label: 'Gemma 2 9B',
    tier: 'fallback',
    note: 'Fallback 3 · Compact reasoning fallback',
  },
] as const;

export const GROQ_DEFAULT_MODEL: GroqModelId = 'llama-3.3-70b-versatile';
export const GROQ_DEFAULT_TEMPERATURE = 0.3;
export const GROQ_DEFAULT_MAX_TOKENS = 2048;
export const GROQ_RATE_LIMIT_PER_MIN = 30;
export const GROQ_TIMEOUT_MS = 32_000;

export const GROQ_MODEL_LABELS: Record<GroqModelId, string> = {
  'llama-3.3-70b-versatile': 'Llama 3.3 70B',
  'llama-3.1-8b-instant': 'Llama 3.1 8B Instant',
  'mixtral-8x7b-32768': 'Mixtral 8x7B',
  'gemma2-9b-it': 'Gemma 2 9B',
};

export function isValidGroqModel(value: unknown): value is GroqModelId {
  return (
    value === 'llama-3.3-70b-versatile' ||
    value === 'llama-3.1-8b-instant' ||
    value === 'mixtral-8x7b-32768' ||
    value === 'gemma2-9b-it'
  );
}

export function formatGroqModelLabel(model: string): string {
  return isValidGroqModel(model) ? GROQ_MODEL_LABELS[model] : model;
}

export function buildGroqFallbackOrder(preferredModel?: string | null): GroqModelId[] {
  const orderedIds = GROQ_MODELS.map((m) => m.id);
  if (isValidGroqModel(preferredModel)) {
    return [preferredModel, ...orderedIds.filter((id) => id !== preferredModel)];
  }
  return orderedIds;
}

export function isPlaceholderOrEmptyGroqKey(raw: string | null | undefined): boolean {
  if (typeof raw !== 'string') return true;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length < 12) return true;
  const lower = trimmed.toLowerCase();
  return (
    lower === 'your_groq_api_key_here' ||
    lower === 'my_groq_api_key' ||
    lower.startsWith('your_') ||
    lower.includes('placeholder')
  );
}

export function maskGroqKeyHint(key: string | null | undefined): string | null {
  if (!key || isPlaceholderOrEmptyGroqKey(key)) return null;
  const trimmed = key.trim();
  if (trimmed.length <= 10) return '••••••••';
  return `${trimmed.slice(0, 4)}...${trimmed.slice(-4)}`;
}

export function createGroqClient(apiKey: string): Groq {
  return new Groq({
    apiKey,
    timeout: GROQ_TIMEOUT_MS,
    // Retries disabled here so the PRISM fallback chain immediately switches models on 429/error
    maxRetries: 0,
  });
}
