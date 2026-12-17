import crypto from 'node:crypto';
import type {
  GoogleGenAI as GoogleGenAIClient,
  Schema,
  ThinkingLevel as ThinkingLevelEnum,
} from '@google/genai';

export type AiWorkspaceMode = 'general' | 'code' | 'writing' | 'analyze';
export type AiSpeedMode = 'fast' | 'deep';
export type AiHealthState =
  | 'connected'
  | 'connecting'
  | 'temporarily_unavailable'
  | 'configuration_error';

export interface AiProcessStep {
  id: string;
  label: string;
  detail?: string;
  status: 'running' | 'done';
  durationMs?: number;
}

export interface AiEngineStatus {
  configured: boolean;
  provider: string;
  model: string;
  problemStatementLoaded: boolean;
  message: string;
}

export interface AiHealthReport {
  state: AiHealthState;
  configured: boolean;
  provider: string;
  model: string;
  message: string;
  checkedAt: string;
  latencyMs?: number;
  errorCode?: string;
}

export interface AiAttachmentInput {
  name: string;
  mimeType: string;
  size: number;
  content: string;
}

export interface AiHistoryTurn {
  role: 'user' | 'assistant';
  content: string;
}

export interface ProjectContextInput {
  name: string;
  description: string;
  notes: string;
}

export interface AiRequestDiagnostics {
  requestId: string;
  timestamp: string;
  endpoint: string;
  model: string;
  durationMs: number;
  httpStatus: number;
  retryAttempts: number;
  errorCategory: string | null;
  responseReceived: boolean;
}

export type AiStreamEvent =
  | { type: 'step'; step: AiProcessStep }
  | { type: 'thought'; text: string }
  | { type: 'delta'; text: string };

export class AiServiceError extends Error {
  status: number;
  code: string;
  category: string;
  retryable: boolean;
  retryAfterMs?: number;

  constructor(
    message: string,
    status: number,
    code: string,
    options?: {
      category?: string;
      retryable?: boolean;
      retryAfterMs?: number;
    },
  ) {
    super(message);
    this.name = 'AiServiceError';
    this.status = status;
    this.code = code;
    this.category = options?.category || code;
    this.retryable = Boolean(options?.retryable);
    this.retryAfterMs = options?.retryAfterMs;
  }
}

export const PRISM_AI_MODEL = 'gemini-3.5-flash-lite';
export const PRISM_GEMINI_REASONING_DEFAULT = 'gemini-3-flash-preview';

export interface AiTokenUsageSummary {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
}

export function getGeminiFlashModel(): string {
  const custom = (process.env['PRISM_GEMINI_FLASH_MODEL'] || '').trim();
  return custom || PRISM_AI_MODEL;
}

export function getGeminiReasoningModel(): string {
  const custom = (process.env['PRISM_GEMINI_REASONING_MODEL'] || '').trim();
  return custom || PRISM_GEMINI_REASONING_DEFAULT;
}

function extractGeminiUsage(meta: unknown): AiTokenUsageSummary {
  if (!meta || typeof meta !== 'object') {
    return { inputTokens: 0, outputTokens: 0, totalTokens: 0 };
  }
  const rec = meta as Record<string, unknown>;
  const inputTokens =
    typeof rec['promptTokenCount'] === 'number' && Number.isFinite(rec['promptTokenCount'])
      ? Math.max(0, Math.round(rec['promptTokenCount']))
      : 0;
  const candidatesTokens =
    typeof rec['candidatesTokenCount'] === 'number' && Number.isFinite(rec['candidatesTokenCount'])
      ? Math.max(0, Math.round(rec['candidatesTokenCount']))
      : 0;
  const thoughtsTokens =
    typeof rec['thoughtsTokenCount'] === 'number' && Number.isFinite(rec['thoughtsTokenCount'])
      ? Math.max(0, Math.round(rec['thoughtsTokenCount']))
      : 0;
  const outputTokens = candidatesTokens + thoughtsTokens;
  const totalTokens =
    typeof rec['totalTokenCount'] === 'number' && Number.isFinite(rec['totalTokenCount'])
      ? Math.max(0, Math.round(rec['totalTokenCount']))
      : inputTokens + outputTokens;
  return { inputTokens, outputTokens, totalTokens };
}

// Safe context & timeout limits bounded within 30s single-provider / 90s chain budget
const MAX_TOTAL_REQUEST_BUDGET_MS = 28_000;
const FAST_ATTEMPT_TIMEOUT_MS = 14_000;
const DEEP_ATTEMPT_TIMEOUT_MS = 20_000;
const STREAM_CHUNK_IDLE_TIMEOUT_MS = 14_000;
const HEALTH_CHECK_TIMEOUT_MS = 6_000;
const HEALTH_CACHE_TTL_MS = 60_000;
const HEALTH_UNAVAILABLE_TTL_MS = 20_000;
const HEALTH_FORCE_COOLDOWN_MS = 10_000;

const MAX_RETRIES = 1; // Fast fail-over within total 30s budget
const BASE_RETRY_DELAY_MS = 350;
const MAX_RETRY_DELAY_MS = 1_500;

const MAX_HISTORY_TURNS = 24;
const MAX_HISTORY_CHARS = 64_000;
const MAX_TOTAL_PAYLOAD_CHARS = 165_000;

const MODE_INSTRUCTIONS: Record<AiWorkspaceMode, string> = {
  general:
    'You are PRISM AI, a principal software architect, security engineer, and AI developer assistant. You understand general programming questions, repository architectures, Git commits, pull requests, unified diffs, security vulnerabilities, performance bottlenecks, code quality, and debugging. Give direct, evidence-based answers referencing exact file paths and lines when repository context is provided.',
  code:
    'You are PRISM AI in Code & Architecture mode. Provide production-ready fixes, security remediations, performance optimizations, and clear explanations referencing exact files, symbols, and line numbers from attached repositories, PRs, or diffs.',
  writing:
    'You are PRISM AI in Writing mode. Produce crisp, natural, audience-appropriate technical documentation, PR summaries, or edits with strong clarity and flow.',
  analyze:
    'You are PRISM AI in Deep Analysis mode. Audit codebases, pull requests, unified diffs, and logs thoroughly for bugs, security risks, performance bottlenecks, and architectural trade-offs with concrete evidence.',
};

const VOICE_ADDENDUM =
  '\n\nVoice conversation mode is active: reply naturally, warmly, and concisely in 2 to 4 crisp spoken sentences unless the user explicitly asks for a long explanation. Avoid markdown tables, raw URLs, or code fences unless requested.';

// Reuse a single SDK client per API key to avoid per-request instantiation overhead
let cachedClient: {
  apiKey: string;
  ai: GoogleGenAIClient;
  ThinkingLevel: typeof ThinkingLevelEnum;
} | null = null;

// Cached lightweight AI health check (prevents hammering Gemini on UI renders)
let cachedHealthReport: { report: AiHealthReport; expiresAt: number; checkedAtMs: number } | null =
  null;
let inFlightHealthCheck: Promise<AiHealthReport> | null = null;

export function createAiRequestId(): string {
  return `req_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
}

/**
 * Logs structured operational diagnostics ONLY — never logs API keys, tokens,
 * passwords, prompts, attachments, or source code content.
 */
export function logAiDiagnostic(diag: AiRequestDiagnostics): void {
  const line = JSON.stringify({
    event: 'prism_ai_diagnostic',
    requestId: diag.requestId,
    timestamp: diag.timestamp,
    endpoint: diag.endpoint,
    model: diag.model,
    durationMs: Math.max(0, Math.round(diag.durationMs)),
    httpStatus: diag.httpStatus,
    retryAttempts: diag.retryAttempts,
    errorCategory: diag.errorCategory,
    responseReceived: diag.responseReceived,
  });
  if (diag.errorCategory) {
    console.warn(line);
  } else {
    console.info(line);
  }
}

export function getConfiguredApiKey(): string | null {
  const raw = process.env['GEMINI_API_KEY'];
  if (typeof raw !== 'string') return null;
  const key = raw.trim();
  if (
    !key ||
    key === 'MY_GEMINI_API_KEY' ||
    key.length < 12 ||
    /\s/.test(key)
  ) {
    return null;
  }
  return key;
}

export async function getGenAiClient(apiKeyOverride?: string): Promise<{
  ai: GoogleGenAIClient;
  ThinkingLevel: typeof ThinkingLevelEnum;
}> {
  const apiKey = (apiKeyOverride && apiKeyOverride.trim()) || getConfiguredApiKey();
  if (!apiKey) {
    throw new AiServiceError(
      'AI configuration is missing.',
      422,
      'MISSING_API_KEY',
      { category: 'CONFIGURATION_MISSING', retryable: false },
    );
  }
  if (!cachedClient || cachedClient.apiKey !== apiKey) {
    const { GoogleGenAI, ThinkingLevel } = await import('@google/genai');
    cachedClient = {
      apiKey,
      ai: new GoogleGenAI({
        apiKey,
        httpOptions: {
          headers: { 'User-Agent': 'aistudio-build' },
        },
      }),
      ThinkingLevel,
    };
  }
  return { ai: cachedClient.ai, ThinkingLevel: cachedClient.ThinkingLevel };
}

export function getAiEngineStatus(): AiEngineStatus {
  const configured = Boolean(getConfiguredApiKey());
  return {
    configured,
    provider: 'Google Gemini',
    model: PRISM_AI_MODEL,
    problemStatementLoaded: true,
    message: configured
      ? `Configured for ${PRISM_AI_MODEL}`
      : 'AI configuration is missing.',
  };
}

function recordRuntimeHealthHint(
  state: Exclude<AiHealthState, 'connecting'>,
  message: string,
  errorCode?: string,
  latencyMs?: number,
): void {
  const now = Date.now();
  const ttl = state === 'connected' ? HEALTH_CACHE_TTL_MS : HEALTH_UNAVAILABLE_TTL_MS;
  cachedHealthReport = {
    report: {
      state,
      configured: Boolean(getConfiguredApiKey()),
      provider: 'Google Gemini',
      model: PRISM_AI_MODEL,
      message,
      checkedAt: new Date(now).toISOString(),
      ...(typeof latencyMs === 'number' ? { latencyMs } : {}),
      ...(errorCode ? { errorCode } : {}),
    },
    expiresAt: now + ttl,
    checkedAtMs: now,
  };
}

/**
 * Real, cached Gemini model/key verification using lightweight metadata lookup (`ai.models.get`).
 * Does not generate tokens or spam Gemini repeatedly on page loads.
 */
export async function checkAiHealth(options?: { force?: boolean }): Promise<AiHealthReport> {
  const apiKey = getConfiguredApiKey();
  const now = Date.now();

  if (!apiKey) {
    const report: AiHealthReport = {
      state: 'configuration_error',
      configured: false,
      provider: 'Google Gemini',
      model: PRISM_AI_MODEL,
      message: 'AI configuration is missing.',
      checkedAt: new Date(now).toISOString(),
      errorCode: 'MISSING_API_KEY',
    };
    cachedHealthReport = { report, expiresAt: now + HEALTH_UNAVAILABLE_TTL_MS, checkedAtMs: now };
    return report;
  }

  if (cachedHealthReport) {
    const withinCache = now < cachedHealthReport.expiresAt;
    const withinForceCooldown = now - cachedHealthReport.checkedAtMs < HEALTH_FORCE_COOLDOWN_MS;
    if ((!options?.force && withinCache) || (options?.force && withinForceCooldown)) {
      return cachedHealthReport.report;
    }
  }

  if (inFlightHealthCheck) {
    return inFlightHealthCheck;
  }

  inFlightHealthCheck = (async (): Promise<AiHealthReport> => {
    const startedAt = Date.now();
    try {
      const { ai } = await getGenAiClient();
      const timeoutPromise = new Promise<never>((_, reject) => {
        const timer = setTimeout(() => {
          reject(
            new AiServiceError('Request timed out.', 504, 'AI_TIMEOUT', {
              category: 'TIMEOUT',
              retryable: true,
            }),
          );
        }, HEALTH_CHECK_TIMEOUT_MS);
        timer.unref?.();
      });

      const modelInfo = await Promise.race([
        ai.models.get({ model: PRISM_AI_MODEL }),
        timeoutPromise,
      ]);

      const latencyMs = Date.now() - startedAt;
      if (!modelInfo || !modelInfo.name) {
        recordRuntimeHealthHint(
          'temporarily_unavailable',
          'AI service temporarily unavailable.',
          'MODEL_CHECK_INCOMPLETE',
          latencyMs,
        );
        return cachedHealthReport!.report;
      }

      recordRuntimeHealthHint(
        'connected',
        `Connected to ${PRISM_AI_MODEL}`,
        undefined,
        latencyMs,
      );
      return cachedHealthReport!.report;
    } catch (err) {
      const mapped = mapProviderError(err);
      const latencyMs = Date.now() - startedAt;
      const isConfigErr =
        mapped.code === 'MISSING_API_KEY' ||
        mapped.code === 'API_KEY_INVALID' ||
        mapped.code === 'PERMISSION_DENIED' ||
        mapped.code === 'MODEL_UNAVAILABLE';

      recordRuntimeHealthHint(
        isConfigErr ? 'configuration_error' : 'temporarily_unavailable',
        mapped.message,
        mapped.code,
        latencyMs,
      );
      return cachedHealthReport!.report;
    } finally {
      inFlightHealthCheck = null;
    }
  })();

  return inFlightHealthCheck;
}

export function isValidWorkspaceMode(value: unknown): value is AiWorkspaceMode {
  return value === 'general' || value === 'code' || value === 'writing' || value === 'analyze';
}

export function isValidSpeedMode(value: unknown): value is AiSpeedMode {
  return value === 'fast' || value === 'deep';
}

function buildSystemInstruction(
  mode: AiWorkspaceMode,
  projectContext?: ProjectContextInput | null,
  voiceMode?: boolean,
  truncatedEarlierHistory?: boolean,
): string {
  const parts: string[] = [
    (MODE_INSTRUCTIONS[mode] || MODE_INSTRUCTIONS.general) + (voiceMode ? VOICE_ADDENDUM : ''),
  ];

  if (truncatedEarlierHistory) {
    parts.push(
      'Note: Earlier turns in this long conversation were omitted to stay within context window limits. Focus accurately on the recent turns provided.',
    );
  }

  if (projectContext) {
    const lines = ['Active user project context:', `Project Name: ${projectContext.name}`];
    if (projectContext.description.trim()) {
      lines.push(`Description: ${projectContext.description.trim().slice(0, 600)}`);
    }
    if (projectContext.notes.trim()) {
      lines.push(`Notes:\n${projectContext.notes.trim().slice(0, 3000)}`);
    }
    parts.push(lines.join('\n'));
  }

  return parts.join('\n\n');
}

function formatCurrentPromptWithAttachments(
  prompt: string,
  attachments: AiAttachmentInput[],
): string {
  if (!attachments.length) return prompt;
  const blocks = attachments.map((file, idx) => {
    const safeName = file.name.replace(/[\r\n`]/g, '').slice(0, 120) || `attachment-${idx + 1}.txt`;
    return `--- Attached File ${idx + 1}: ${safeName} ---\n${file.content}\n--- End of ${safeName} ---`;
  });
  return `${prompt}\n\n${blocks.join('\n\n')}`;
}

interface NormalizedTurn {
  role: 'user' | 'model';
  text: string;
}

/**
 * Validates, normalizes role ordering/alternation, deduplicates trailing user message,
 * and enforces explicit context size budgets.
 */
function prepareConversationContents(params: {
  history: AiHistoryTurn[];
  prompt: string;
  attachments: AiAttachmentInput[];
  mode: AiWorkspaceMode;
  projectContext?: ProjectContextInput | null;
  voiceMode?: boolean;
}): {
  contents: Array<{ role: 'user' | 'model'; parts: Array<{ text: string }> }>;
  systemInstruction: string;
  includedHistoryCount: number;
  truncatedHistory: boolean;
} {
  const currentUserText = formatCurrentPromptWithAttachments(params.prompt, params.attachments);
  const baseSystemChars = buildSystemInstruction(
    params.mode,
    params.projectContext,
    params.voiceMode,
    false,
  ).length;

  if (baseSystemChars + currentUserText.length > MAX_TOTAL_PAYLOAD_CHARS) {
    throw new AiServiceError(
      'Conversation is too large. Please shorten your prompt or remove large attachments.',
      413,
      'CONTEXT_TOO_LARGE',
      { category: 'CONTEXT_TOO_LARGE', retryable: false },
    );
  }

  // 1. Validate entries & collapse consecutive identical roles so Gemini never receives malformed turns
  const cleanTurns: NormalizedTurn[] = [];
  for (const raw of params.history || []) {
    if (!raw || typeof raw !== 'object') continue;
    if (raw.role !== 'user' && raw.role !== 'assistant') continue;
    if (typeof raw.content !== 'string') continue;
    const text = raw.content.trim();
    if (!text) continue;

    const mappedRole: 'user' | 'model' = raw.role === 'assistant' ? 'model' : 'user';
    const clippedText = text.slice(0, 24_000);
    const prev = cleanTurns[cleanTurns.length - 1];
    if (prev && prev.role === mappedRole) {
      if (prev.text !== clippedText) {
        prev.text = `${prev.text}\n\n${clippedText}`.slice(0, 28_000);
      }
    } else {
      cleanTurns.push({ role: mappedRole, text: clippedText });
    }
  }

  // 2. Prevent duplicate submission if trailing history entry matches the exact current user prompt
  const normalizedPrompt = params.prompt.trim();
  if (
    cleanTurns.length > 0 &&
    cleanTurns[cleanTurns.length - 1].role === 'user' &&
    cleanTurns[cleanTurns.length - 1].text === normalizedPrompt
  ) {
    cleanTurns.pop();
  }

  // 3. Bound turn count first, then enforce leading 'user' role
  let truncatedHistory = cleanTurns.length > MAX_HISTORY_TURNS;
  let boundedTurns = cleanTurns.slice(-MAX_HISTORY_TURNS);
  while (boundedTurns.length > 0 && boundedTurns[0].role !== 'user') {
    boundedTurns.shift();
    truncatedHistory = true;
  }

  // 4. Enforce safe character budget across retained history
  const remainingBudget = Math.min(
    MAX_HISTORY_CHARS,
    Math.max(0, MAX_TOTAL_PAYLOAD_CHARS - baseSystemChars - currentUserText.length - 400),
  );

  const selectedReversed: NormalizedTurn[] = [];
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
  while (selectedHistory.length > 0 && selectedHistory[0].role !== 'user') {
    selectedHistory.shift();
    truncatedHistory = true;
  }

  // Note: If history ends with 'user', Gemini allows two 'user' parts only poorly; merge cleanly with current prompt
  let mergedCurrentText = currentUserText;
  if (selectedHistory.length > 0 && selectedHistory[selectedHistory.length - 1].role === 'user') {
    const trailingUser = selectedHistory.pop()!;
    if (trailingUser.text !== currentUserText.trim()) {
      mergedCurrentText = `${trailingUser.text}\n\n${currentUserText}`;
    }
  }

  const contents = [
    ...selectedHistory.map((t) => ({
      role: t.role,
      parts: [{ text: t.text }],
    })),
    {
      role: 'user' as const,
      parts: [{ text: mergedCurrentText }],
    },
  ];

  const systemInstruction = buildSystemInstruction(
    params.mode,
    params.projectContext,
    params.voiceMode,
    truncatedHistory,
  );

  return {
    contents,
    systemInstruction,
    includedHistoryCount: selectedHistory.length,
    truncatedHistory,
  };
}

interface ParsedUpstreamError {
  status: number | null;
  grpcStatus: string | null;
  message: string;
  retryAfterMs: number | undefined;
  isAbort: boolean;
  isNetwork: boolean;
}

function parseRetryAfterHeader(raw: string | null | undefined): number | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const seconds = Number(trimmed);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.round(seconds * 1000);
  }
  const dateMs = Date.parse(trimmed);
  if (!Number.isNaN(dateMs)) {
    const delta = dateMs - Date.now();
    return delta > 0 ? delta : 0;
  }
  return undefined;
}

function parseGoogleRetryDelay(text: string): number | undefined {
  const secMatch = text.match(/retryDelay["']?\s*:\s*["']?(\d+(?:\.\d+)?)s["']?/i);
  if (secMatch) {
    return Math.round(Number(secMatch[1]) * 1000);
  }
  const msMatch = text.match(/retryDelay["']?\s*:\s*["']?(\d+(?:\.\d+)?)ms["']?/i);
  if (msMatch) {
    return Math.round(Number(msMatch[1]));
  }
  return undefined;
}

function readHeadersRetryAfter(err: unknown): number | undefined {
  if (typeof err !== 'object' || err === null) return undefined;
  const rec = err as Record<string, unknown>;
  const candidates = [rec['headers'], (rec['response'] as Record<string, unknown> | undefined)?.['headers']];
  for (const h of candidates) {
    if (!h) continue;
    if (typeof (h as Headers).get === 'function') {
      const val = (h as Headers).get('retry-after');
      const parsed = parseRetryAfterHeader(val);
      if (parsed !== undefined) return parsed;
    } else if (typeof h === 'object') {
      const obj = h as Record<string, unknown>;
      const rawVal = obj['retry-after'] ?? obj['Retry-After'];
      if (typeof rawVal === 'string') {
        const parsed = parseRetryAfterHeader(rawVal);
        if (parsed !== undefined) return parsed;
      }
    }
  }
  return undefined;
}

function extractUpstreamErrorInfo(err: unknown): ParsedUpstreamError {
  if (err instanceof DOMException && err.name === 'AbortError') {
    return {
      status: null,
      grpcStatus: null,
      message: err.message,
      retryAfterMs: undefined,
      isAbort: true,
      isNetwork: false,
    };
  }
  if (err instanceof Error && err.name === 'AbortError') {
    return {
      status: null,
      grpcStatus: null,
      message: err.message,
      retryAfterMs: undefined,
      isAbort: true,
      isNetwork: false,
    };
  }

  let status: number | null = null;
  let grpcStatus: string | null = null;
  const rawMessage =
    err instanceof Error
      ? err.message
      : typeof err === 'object' && err !== null && typeof (err as { message?: unknown }).message === 'string'
        ? (err as { message: string }).message
        : String(err);
  let retryAfterMs = readHeadersRetryAfter(err);

  if (typeof err === 'object' && err !== null) {
    const rec = err as Record<string, unknown>;
    if (typeof rec['status'] === 'number' && Number.isFinite(rec['status'])) {
      status = rec['status'];
    } else if (typeof rec['statusCode'] === 'number' && Number.isFinite(rec['statusCode'])) {
      status = rec['statusCode'];
    } else if (typeof rec['cause'] === 'object' && rec['cause'] !== null) {
      const causeStatus = (rec['cause'] as Record<string, unknown>)['status'];
      if (typeof causeStatus === 'number' && Number.isFinite(causeStatus)) {
        status = causeStatus;
      }
    }
  }

  // Parse structured JSON sometimes embedded inside @google/genai Error.message
  const jsonStart = rawMessage.indexOf('{');
  if (jsonStart !== -1) {
    try {
      const parsed = JSON.parse(rawMessage.slice(jsonStart)) as {
        error?: { code?: number; status?: string; message?: string };
      };
      if (parsed?.error) {
        if (status === null && typeof parsed.error.code === 'number') {
          status = parsed.error.code;
        }
        if (typeof parsed.error.status === 'string') {
          grpcStatus = parsed.error.status.toUpperCase();
        }
      }
    } catch {
      // Ignore non-JSON trailing text
    }
  }

  if (retryAfterMs === undefined) {
    retryAfterMs = parseGoogleRetryDelay(rawMessage);
  }

  const lower = rawMessage.toLowerCase();
  const networkCodes = [
    'econnrefused',
    'enotfound',
    'etimedout',
    'econnreset',
    'eai_again',
    'epipe',
    'socket hang up',
    'fetch failed',
    'und_err_connect_timeout',
    'und_err_headers_timeout',
    'network error',
    'networkerror',
  ];
  const causeCode =
    typeof err === 'object' &&
    err !== null &&
    'cause' in err &&
    typeof (err as { cause?: { code?: unknown } }).cause?.code === 'string'
      ? (err as { cause: { code: string } }).cause.code.toLowerCase()
      : '';
  const directCode =
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    typeof (err as { code?: unknown }).code === 'string'
      ? (err as { code: string }).code.toLowerCase()
      : '';

  const isNetwork = networkCodes.some(
    (token) => lower.includes(token) || causeCode.includes(token) || directCode.includes(token),
  );

  return {
    status,
    grpcStatus,
    message: rawMessage,
    retryAfterMs,
    isAbort: false,
    isNetwork,
  };
}

export function mapProviderError(err: unknown, modelName = PRISM_AI_MODEL): AiServiceError {
  if (err instanceof AiServiceError) return err;

  const info = extractUpstreamErrorInfo(err);
  const lower = info.message.toLowerCase();
  const grpc = info.grpcStatus || '';

  if (
    info.status === 401 ||
    grpc === 'UNAUTHENTICATED' ||
    lower.includes('api_key_invalid') ||
    lower.includes('api key not valid') ||
    lower.includes('invalid api key')
  ) {
    return new AiServiceError(
      'AI configuration is missing or invalid.',
      422,
      'API_KEY_INVALID',
      { category: 'API_KEY_INVALID', retryable: false },
    );
  }

  if (
    info.status === 403 ||
    grpc === 'PERMISSION_DENIED' ||
    lower.includes('permission_denied') ||
    lower.includes('caller does not have permission')
  ) {
    return new AiServiceError(
      'AI configuration is missing or lacks permission for this Gemini model.',
      403,
      'PERMISSION_DENIED',
      { category: 'PERMISSION_DENIED', retryable: false },
    );
  }

  if (
    info.status === 404 ||
    grpc === 'NOT_FOUND' ||
    lower.includes('is not found for api version') ||
    lower.includes('is not supported for generatecontent')
  ) {
    return new AiServiceError(
      `Configured AI model (${modelName}) is unavailable.`,
      404,
      'MODEL_UNAVAILABLE',
      { category: 'MODEL_UNAVAILABLE', retryable: false },
    );
  }

  if (
    info.status === 400 &&
    (lower.includes('token') || lower.includes('too large') || lower.includes('exceeds the maximum'))
  ) {
    return new AiServiceError(
      'Conversation is too large. Please shorten your prompt or start a new chat.',
      413,
      'CONTEXT_TOO_LARGE',
      { category: 'CONTEXT_TOO_LARGE', retryable: false },
    );
  }

  if (info.status === 400 || grpc === 'INVALID_ARGUMENT') {
    return new AiServiceError(
      'The AI request could not be processed due to an invalid input format.',
      400,
      'INVALID_REQUEST',
      { category: 'INVALID_REQUEST', retryable: false },
    );
  }

  if (
    info.status === 429 ||
    grpc === 'RESOURCE_EXHAUSTED' ||
    lower.includes('resource_exhausted') ||
    lower.includes('quota exceeded') ||
    lower.includes('rate limit')
  ) {
    return new AiServiceError(
      'Gemini API quota exceeded. Please wait a moment and retry.',
      429,
      'RATE_LIMITED',
      {
        category: 'RATE_LIMITED',
        retryable: true,
        retryAfterMs: info.retryAfterMs,
      },
    );
  }

  if (
    info.status === 408 ||
    info.status === 504 ||
    grpc === 'DEADLINE_EXCEEDED' ||
    lower.includes('deadline_exceeded') ||
    lower.includes('timed out') ||
    lower.includes('timeout')
  ) {
    return new AiServiceError(
      'Request timed out. Please retry.',
      504,
      'AI_TIMEOUT',
      {
        category: 'TIMEOUT',
        retryable: true,
        retryAfterMs: info.retryAfterMs,
      },
    );
  }

  if (
    info.status === 500 ||
    info.status === 502 ||
    info.status === 503 ||
    grpc === 'UNAVAILABLE' ||
    grpc === 'INTERNAL' ||
    info.isNetwork ||
    lower.includes('high demand') ||
    lower.includes('temporarily unavailable')
  ) {
    return new AiServiceError(
      'AI service temporarily unavailable. Please retry.',
      503,
      'AI_UPSTREAM_UNAVAILABLE',
      {
        category: info.isNetwork ? 'NETWORK_ERROR' : `UPSTREAM_${info.status ?? 503}`,
        retryable: true,
        retryAfterMs: info.retryAfterMs,
      },
    );
  }

  return new AiServiceError(
    'AI service temporarily unavailable. Please retry.',
    503,
    'AI_UPSTREAM_ERROR',
    { category: 'UNKNOWN_UPSTREAM_ERROR', retryable: false },
  );
}

function isSafetyOrPolicyFinishReason(reason: unknown): boolean {
  if (typeof reason !== 'string') return false;
  return (
    reason === 'SAFETY' ||
    reason === 'RECITATION' ||
    reason === 'PROHIBITED_CONTENT' ||
    reason === 'BLOCKLIST' ||
    reason === 'SPII' ||
    reason === 'IMAGE_SAFETY'
  );
}

function computeRetryDelayMs(attemptIndex: number, retryAfterMs?: number): number {
  const exponential = BASE_RETRY_DELAY_MS * Math.pow(2, attemptIndex);
  const jitter = Math.floor(Math.random() * 350);
  const computed = Math.min(MAX_RETRY_DELAY_MS, exponential + jitter);
  if (typeof retryAfterMs === 'number' && Number.isFinite(retryAfterMs) && retryAfterMs > 0) {
    return Math.min(8_000, Math.max(350, retryAfterMs));
  }
  return computed;
}

async function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return;
  if (signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function createAttemptSignal(
  callerSignal: AbortSignal | undefined,
  timeoutMs: number,
): { signal: AbortSignal; didTimeout: () => boolean; cleanup: () => void } {
  const controller = new AbortController();
  let timedOut = false;

  const onCallerAbort = () => {
    controller.abort(callerSignal?.reason);
  };
  if (callerSignal) {
    if (callerSignal.aborted) {
      controller.abort(callerSignal.reason);
    } else {
      callerSignal.addEventListener('abort', onCallerAbort, { once: true });
    }
  }

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new Error('Attempt timed out'));
  }, timeoutMs);
  timer.unref?.();

  return {
    signal: controller.signal,
    didTimeout: () => timedOut,
    cleanup: () => {
      clearTimeout(timer);
      callerSignal?.removeEventListener('abort', onCallerAbort);
    },
  };
}

/**
 * Low-latency non-streaming reply with controlled retries, deadlines, and strict validation.
 */
export async function generatePrismReply(params: {
  prompt: string;
  mode: AiWorkspaceMode;
  speed?: AiSpeedMode;
  history: AiHistoryTurn[];
  attachments: AiAttachmentInput[];
  projectContext?: ProjectContextInput | null;
  signal?: AbortSignal;
  requestId?: string;
  endpoint?: string;
}): Promise<{
  text: string;
  model: string;
  durationMs: number;
  retryAttempts: number;
  requestId: string;
  usage: AiTokenUsageSummary;
}> {
  const requestId = params.requestId || createAiRequestId();
  const endpoint = params.endpoint || '/api/ai/chat';
  const startedAt = Date.now();
  const speed = params.speed ?? 'fast';
  let retryAttempts = 0;

  try {
    const { ai, ThinkingLevel } = await getGenAiClient();
    const { contents, systemInstruction } = prepareConversationContents({
      history: params.history,
      prompt: params.prompt,
      attachments: params.attachments,
      mode: params.mode,
      projectContext: params.projectContext,
    });

    const perAttemptBudget = speed === 'deep' ? DEEP_ATTEMPT_TIMEOUT_MS : FAST_ATTEMPT_TIMEOUT_MS;

    for (let attempt = 0; attempt <= MAX_RETRIES; attempt += 1) {
      if (params.signal?.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }

      const elapsed = Date.now() - startedAt;
      const remainingBudget = MAX_TOTAL_REQUEST_BUDGET_MS - elapsed;
      if (remainingBudget < 2_500) {
        throw new AiServiceError('Request timed out. Please retry.', 504, 'AI_TIMEOUT', {
          category: 'TIMEOUT',
          retryable: false,
        });
      }

      const attemptSignal = createAttemptSignal(
        params.signal,
        Math.min(perAttemptBudget, remainingBudget),
      );

      try {
        const useThinking = speed === 'deep' && attempt < MAX_RETRIES;
        const response = await ai.models.generateContent({
          model: PRISM_AI_MODEL,
          contents,
          config: {
            systemInstruction,
            abortSignal: attemptSignal.signal,
            ...(useThinking ? { thinkingConfig: { thinkingLevel: ThinkingLevel.MEDIUM } } : {}),
          },
        });

        attemptSignal.cleanup();

        const finishReason = response.candidates?.[0]?.finishReason;
        const text = typeof response.text === 'string' ? response.text.trim() : '';

        if (!text) {
          if (isSafetyOrPolicyFinishReason(finishReason)) {
            throw new AiServiceError(
              'PRISM AI could not respond to that prompt because it triggered a safety or content policy filter.',
              422,
              'CONTENT_BLOCKED',
              { category: 'CONTENT_BLOCKED', retryable: false },
            );
          }
          throw new AiServiceError(
            'AI returned an invalid response. Please retry.',
            502,
            'INVALID_AI_RESPONSE',
            { category: 'EMPTY_RESPONSE', retryable: true },
          );
        }

        const durationMs = Date.now() - startedAt;
        const usage = extractGeminiUsage(response.usageMetadata);
        recordRuntimeHealthHint('connected', `Connected to ${PRISM_AI_MODEL}`, undefined, durationMs);
        logAiDiagnostic({
          requestId,
          timestamp: new Date().toISOString(),
          endpoint,
          model: PRISM_AI_MODEL,
          durationMs,
          httpStatus: 200,
          retryAttempts,
          errorCategory: null,
          responseReceived: true,
        });

        return {
          text,
          model: PRISM_AI_MODEL,
          durationMs,
          retryAttempts,
          requestId,
          usage,
        };
      } catch (err) {
        attemptSignal.cleanup();

        if (params.signal?.aborted) {
          throw new DOMException('Aborted', 'AbortError');
        }

        const mapped = attemptSignal.didTimeout()
          ? new AiServiceError('Request timed out. Please retry.', 504, 'AI_TIMEOUT', {
              category: 'TIMEOUT',
              retryable: true,
            })
          : mapProviderError(err);

        const canRetry = mapped.retryable && attempt < MAX_RETRIES;
        if (canRetry) {
          const delayMs = computeRetryDelayMs(attempt, mapped.retryAfterMs);
          const budgetLeftAfterDelay = MAX_TOTAL_REQUEST_BUDGET_MS - (Date.now() - startedAt) - delayMs;
          if (budgetLeftAfterDelay >= 4_000) {
            retryAttempts += 1;
            await sleepWithAbort(delayMs, params.signal);
            continue;
          }
        }

        throw mapped;
      }
    }

    throw new AiServiceError(
      'AI service temporarily unavailable. Please retry.',
      503,
      'AI_UPSTREAM_UNAVAILABLE',
      { category: 'RETRY_EXHAUSTED', retryable: false },
    );
  } catch (err) {
    const durationMs = Date.now() - startedAt;
    if (err instanceof DOMException && err.name === 'AbortError') {
      logAiDiagnostic({
        requestId,
        timestamp: new Date().toISOString(),
        endpoint,
        model: PRISM_AI_MODEL,
        durationMs,
        httpStatus: 499,
        retryAttempts,
        errorCategory: 'CLIENT_ABORTED',
        responseReceived: false,
      });
      throw err;
    }

    const mapped = mapProviderError(err);
    const isConfigErr =
      mapped.code === 'MISSING_API_KEY' ||
      mapped.code === 'API_KEY_INVALID' ||
      mapped.code === 'PERMISSION_DENIED' ||
      mapped.code === 'MODEL_UNAVAILABLE';
    if (isConfigErr) {
      recordRuntimeHealthHint('configuration_error', mapped.message, mapped.code);
    } else if (mapped.retryable || mapped.status >= 500 || mapped.status === 429) {
      recordRuntimeHealthHint('temporarily_unavailable', mapped.message, mapped.code);
    }

    logAiDiagnostic({
      requestId,
      timestamp: new Date().toISOString(),
      endpoint,
      model: PRISM_AI_MODEL,
      durationMs,
      httpStatus: mapped.status,
      retryAttempts,
      errorCategory: mapped.category,
      responseReceived: false,
    });
    throw mapped;
  }
}

/**
 * Executes a structured JSON Gemini call with model fallback (e.g. reasoning model -> flash-lite),
 * bounded retries, schema enforcement, and real token usage extraction for multi-agent review.
 */
export async function generateStructuredGeminiCall(params: {
  systemInstruction: string;
  prompt: string;
  responseJsonSchema?: Record<string, unknown>;
  models?: string[];
  temperature?: number;
  maxOutputTokens?: number;
  thinkingLevel?: 'low' | 'medium';
  timeoutMs?: number;
  apiKeyOverride?: string;
  signal?: AbortSignal;
  requestId?: string;
  endpoint?: string;
}): Promise<{
  text: string;
  model: string;
  durationMs: number;
  retryAttempts: number;
  fallbackUsed: boolean;
  usage: AiTokenUsageSummary;
}> {
  const requestId = params.requestId || createAiRequestId();
  const endpoint = params.endpoint || '/api/code/analyze';
  const startedAt = Date.now();
  const { ai, ThinkingLevel } = await getGenAiClient(params.apiKeyOverride);

  const candidateModels = Array.from(
    new Set(
      (params.models && params.models.length > 0
        ? params.models
        : [getGeminiFlashModel(), PRISM_AI_MODEL]
      ).filter((m) => typeof m === 'string' && m.trim().length > 0),
    ),
  );
  const primaryModel = candidateModels[0] || PRISM_AI_MODEL;
  const perAttemptBudget = Math.min(26_000, Math.max(4_000, params.timeoutMs ?? 18_000));
  let retryAttempts = 0;
  let lastErr: AiServiceError | null = null;

  for (let mIdx = 0; mIdx < candidateModels.length; mIdx += 1) {
    const candidateModel = candidateModels[mIdx];
    const maxModelRetries = mIdx === candidateModels.length - 1 ? 2 : 1;

    for (let attempt = 0; attempt <= maxModelRetries; attempt += 1) {
      if (params.signal?.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }
      const elapsed = Date.now() - startedAt;
      const modelBudget =
        mIdx + 1 < candidateModels.length ? Math.min(perAttemptBudget, 12_000) : perAttemptBudget;
      const remaining = Math.min(modelBudget, MAX_TOTAL_REQUEST_BUDGET_MS - elapsed);
      if (remaining < 2_000) {
        throw lastErr || new AiServiceError('AI review step timed out.', 504, 'AI_TIMEOUT', {
          category: 'TIMEOUT',
          retryable: true,
        });
      }

      const attemptSignal = createAttemptSignal(params.signal, remaining);
      try {
        const config: Record<string, unknown> = {
          systemInstruction: params.systemInstruction,
          abortSignal: attemptSignal.signal,
          responseMimeType: 'application/json',
          ...(params.responseJsonSchema ? { responseJsonSchema: params.responseJsonSchema } : {}),
          ...(typeof params.temperature === 'number' ? { temperature: params.temperature } : {}),
          ...(typeof params.maxOutputTokens === 'number'
            ? { maxOutputTokens: params.maxOutputTokens }
            : {}),
          ...(params.thinkingLevel
            ? {
                thinkingConfig: {
                  thinkingLevel:
                    params.thinkingLevel === 'medium' ? ThinkingLevel.MEDIUM : ThinkingLevel.LOW,
                },
              }
            : {}),
        };

        const response = await ai.models.generateContent({
          model: candidateModel,
          contents: [{ role: 'user', parts: [{ text: params.prompt }] }],
          config: config as never,
        });
        attemptSignal.cleanup();

        const text = typeof response.text === 'string' ? response.text.trim() : '';
        if (!text) {
          const finishReason = response.candidates?.[0]?.finishReason;
          if (isSafetyOrPolicyFinishReason(finishReason)) {
            throw new AiServiceError(
              'AI review response was blocked by safety policy.',
              422,
              'CONTENT_BLOCKED',
              { category: 'CONTENT_BLOCKED', retryable: false },
            );
          }
          throw new AiServiceError('AI returned an empty JSON response.', 502, 'INVALID_AI_RESPONSE', {
            category: 'EMPTY_RESPONSE',
            retryable: true,
          });
        }

        const durationMs = Date.now() - startedAt;
        const usage = extractGeminiUsage(response.usageMetadata);
        logAiDiagnostic({
          requestId,
          timestamp: new Date().toISOString(),
          endpoint,
          model: candidateModel,
          durationMs,
          httpStatus: 200,
          retryAttempts,
          errorCategory: null,
          responseReceived: true,
        });

        return {
          text,
          model: candidateModel,
          durationMs,
          retryAttempts,
          fallbackUsed: candidateModel !== primaryModel,
          usage,
        };
      } catch (err) {
        attemptSignal.cleanup();
        if (params.signal?.aborted) {
          throw new DOMException('Aborted', 'AbortError');
        }
        const mapped = attemptSignal.didTimeout()
          ? new AiServiceError('Request timed out. Please retry.', 504, 'AI_TIMEOUT', {
              category: 'TIMEOUT',
              retryable: true,
            })
          : mapProviderError(err, candidateModel);
        lastErr = mapped;

        if (
          mapped.code === 'MISSING_API_KEY' ||
          mapped.code === 'API_KEY_INVALID' ||
          mapped.code === 'CONTEXT_TOO_LARGE'
        ) {
          throw mapped;
        }

        const hasNextModel = mIdx + 1 < candidateModels.length;
        if (
          hasNextModel &&
          (mapped.code === 'MODEL_UNAVAILABLE' ||
            mapped.code === 'PERMISSION_DENIED' ||
            mapped.code === 'RATE_LIMITED' ||
            mapped.status === 404 ||
            mapped.status === 503 ||
            mapped.category === 'TIMEOUT')
        ) {
          retryAttempts += 1;
          break;
        }

        if (mapped.retryable && attempt < maxModelRetries) {
          const delayMs = computeRetryDelayMs(attempt, mapped.retryAfterMs);
          if (MAX_TOTAL_REQUEST_BUDGET_MS - (Date.now() - startedAt) - delayMs >= 3_000) {
            retryAttempts += 1;
            await sleepWithAbort(delayMs, params.signal);
            continue;
          }
        }

        if (hasNextModel) {
          retryAttempts += 1;
          break;
        }
        throw mapped;
      }
    }
  }

  throw (
    lastErr ||
    new AiServiceError('AI service temporarily unavailable.', 503, 'AI_UPSTREAM_UNAVAILABLE', {
      category: 'RETRY_EXHAUSTED',
      retryable: true,
    })
  );
}

async function nextStreamChunkWithTimeout<T>(
  iterator: AsyncIterator<T>,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<IteratorResult<T>> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;

  const guardPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(
        new AiServiceError('Request timed out. Please retry.', 504, 'AI_TIMEOUT', {
          category: 'STREAM_TIMEOUT',
          retryable: true,
        }),
      );
    }, timeoutMs);
    timer.unref?.();

    if (signal) {
      if (signal.aborted) {
        reject(new DOMException('Aborted', 'AbortError'));
        return;
      }
      onAbort = () => reject(new DOMException('Aborted', 'AbortError'));
      signal.addEventListener('abort', onAbort, { once: true });
    }
  });

  try {
    return await Promise.race([iterator.next(), guardPromise]);
  } finally {
    if (timer) clearTimeout(timer);
    if (signal && onAbort) signal.removeEventListener('abort', onAbort);
  }
}

/**
 * Streaming reply with pre-output retry handling, chunk inactivity watchdogs,
 * history normalization, and structured server diagnostics.
 */
export async function streamPrismReply(params: {
  prompt: string;
  mode: AiWorkspaceMode;
  speed?: AiSpeedMode;
  voiceMode?: boolean;
  history: AiHistoryTurn[];
  attachments: AiAttachmentInput[];
  projectContext?: ProjectContextInput | null;
  signal?: AbortSignal;
  requestId?: string;
  endpoint?: string;
  apiKeyOverride?: string;
  onEvent: (event: AiStreamEvent) => void;
}): Promise<{
  text: string;
  thoughts: string;
  model: string;
  processSteps: AiProcessStep[];
  durationMs: number;
  aborted: boolean;
  retryAttempts: number;
  requestId: string;
  usage: AiTokenUsageSummary;
}> {
  const requestId = params.requestId || createAiRequestId();
  const endpoint = params.endpoint || '/api/ai/chat/stream';
  const startedAt = Date.now();
  const speed = params.speed ?? 'fast';
  const steps: AiProcessStep[] = [];
  let retryAttempts = 0;

  const emitStep = (step: AiProcessStep) => {
    const existingIdx = steps.findIndex((s) => s.id === step.id);
    if (existingIdx >= 0) {
      steps[existingIdx] = step;
    } else {
      steps.push(step);
    }
    params.onEvent({ type: 'step', step });
  };

  try {
    const { ai, ThinkingLevel } = await getGenAiClient(params.apiKeyOverride);

    // Step 1: Context validation, role normalization & size budgeting
    const prepStart = Date.now();
    const { contents, systemInstruction, includedHistoryCount, truncatedHistory } =
      prepareConversationContents({
        history: params.history,
        prompt: params.prompt,
        attachments: params.attachments,
        mode: params.mode,
        projectContext: params.projectContext,
        voiceMode: params.voiceMode,
      });

    const modeLabel =
      params.mode === 'code'
        ? 'Code mode'
        : params.mode === 'writing'
          ? 'Writing mode'
          : params.mode === 'analyze'
            ? 'Analyze mode'
            : params.voiceMode
              ? 'Voice conversation'
              : 'General assistant';

    const contextParts: string[] = [modeLabel];
    if (includedHistoryCount > 0) {
      contextParts.push(
        `${includedHistoryCount} prior ${includedHistoryCount === 1 ? 'message' : 'messages'}${
          truncatedHistory ? ' (trimmed to fit)' : ''
        }`,
      );
    }
    if (params.projectContext) {
      contextParts.push(`Project: ${params.projectContext.name}`);
    }
    if (params.attachments.length > 0) {
      contextParts.push(
        `${params.attachments.length} ${params.attachments.length === 1 ? 'file' : 'files'}`,
      );
    }

    emitStep({
      id: 'prepare',
      label: 'Prepared prompt & context',
      detail: contextParts.join(' · '),
      status: 'done',
      durationMs: Math.max(1, Date.now() - prepStart),
    });

    const isDeep = speed === 'deep';
    const perAttemptBudget = isDeep ? DEEP_ATTEMPT_TIMEOUT_MS : FAST_ATTEMPT_TIMEOUT_MS;

    let fullText = '';
    let fullThoughts = '';
    let lastUsage: AiTokenUsageSummary = { inputTokens: 0, outputTokens: 0, totalTokens: 0 };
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
      if (remainingBudget < 2_500) {
        throw new AiServiceError('Request timed out. Please retry.', 504, 'AI_TIMEOUT', {
          category: 'TIMEOUT',
          retryable: false,
        });
      }

      const thinkStart = Date.now();
      emitStep({
        id: 'reason',
        label:
          attempt === 0
            ? isDeep
              ? 'Reasoning deeply with Gemini'
              : 'Analyzing with Gemini Fast'
            : `Retrying Gemini connection (attempt ${attempt + 1}/${MAX_RETRIES + 1})`,
        detail: isDeep ? 'Balanced thinking depth' : 'Low-latency instant path',
        status: 'running',
      });

      const attemptSignal = createAttemptSignal(
        params.signal,
        Math.min(perAttemptBudget + STREAM_CHUNK_IDLE_TIMEOUT_MS, remainingBudget),
      );
      let lastFinishReason: string | undefined;

      try {
        const useThinking = isDeep && attempt < MAX_RETRIES;
        const stream = await ai.models.generateContentStream({
          model: PRISM_AI_MODEL,
          contents,
          config: {
            systemInstruction,
            abortSignal: attemptSignal.signal,
            ...(useThinking
              ? {
                  thinkingConfig: {
                    thinkingLevel: ThinkingLevel.MEDIUM,
                    includeThoughts: true,
                  },
                }
              : {}),
          },
        });

        const iterator = stream[Symbol.asyncIterator]();

        while (true) {
          const totalRemaining = MAX_TOTAL_REQUEST_BUDGET_MS - (Date.now() - startedAt);
          if (totalRemaining <= 500) {
            throw new AiServiceError('Request timed out. Please retry.', 504, 'AI_TIMEOUT', {
              category: 'TIMEOUT',
              retryable: false,
            });
          }
          const chunkTimeout = Math.min(
            firstTextReceived ? STREAM_CHUNK_IDLE_TIMEOUT_MS : perAttemptBudget,
            totalRemaining,
          );

          const step = await nextStreamChunkWithTimeout(iterator, chunkTimeout, attemptSignal.signal);
          if (step.done) break;
          const chunk = step.value;

          if (chunk.usageMetadata) {
            lastUsage = extractGeminiUsage(chunk.usageMetadata);
          }
          const candidate = chunk.candidates?.[0];
          if (candidate?.finishReason) {
            lastFinishReason = candidate.finishReason;
          }

          const parts = candidate?.content?.parts;
          if (Array.isArray(parts) && parts.length > 0) {
            for (const part of parts) {
              const partText = typeof part.text === 'string' ? part.text : '';
              if (!partText) continue;

              if (part.thought) {
                emittedAnyOutput = true;
                fullThoughts += partText;
                params.onEvent({ type: 'thought', text: partText });
              } else {
                if (!firstTextReceived) {
                  firstTextReceived = true;
                  streamStart = Date.now();
                  emitStep({
                    id: 'reason',
                    label: isDeep ? 'Reasoned through prompt' : 'Analyzed prompt',
                    detail: isDeep ? 'Deep reasoning ready' : 'Fast path ready',
                    status: 'done',
                    durationMs: Date.now() - thinkStart,
                  });
                  emitStep({
                    id: 'generate',
                    label: 'Streaming response',
                    status: 'running',
                  });
                }
                emittedAnyOutput = true;
                fullText += partText;
                params.onEvent({ type: 'delta', text: partText });
              }
            }
          } else if (typeof chunk.text === 'string' && chunk.text.length > 0) {
            if (!firstTextReceived) {
              firstTextReceived = true;
              streamStart = Date.now();
              emitStep({
                id: 'reason',
                label: isDeep ? 'Reasoned through prompt' : 'Analyzed prompt',
                detail: isDeep ? 'Deep reasoning ready' : 'Fast path ready',
                status: 'done',
                durationMs: Date.now() - thinkStart,
              });
              emitStep({
                id: 'generate',
                label: 'Streaming response',
                status: 'running',
              });
            }
            emittedAnyOutput = true;
            fullText += chunk.text;
            params.onEvent({ type: 'delta', text: chunk.text });
          }
        }

        attemptSignal.cleanup();

        const trimmedText = fullText.trim();
        if (!trimmedText && !aborted) {
          if (isSafetyOrPolicyFinishReason(lastFinishReason)) {
            throw new AiServiceError(
              'PRISM AI could not respond to that prompt because it triggered a safety or content policy filter.',
              422,
              'CONTENT_BLOCKED',
              { category: 'CONTENT_BLOCKED', retryable: false },
            );
          }
          // Only retry empty stream if no visible text was emitted yet
          if (!firstTextReceived && attempt < MAX_RETRIES) {
            retryAttempts += 1;
            const delayMs = computeRetryDelayMs(attempt);
            await sleepWithAbort(delayMs, params.signal);
            continue;
          }
          throw new AiServiceError(
            'AI returned an invalid response. Please retry.',
            502,
            'INVALID_AI_RESPONSE',
            { category: 'EMPTY_RESPONSE', retryable: false },
          );
        }

        // Complete steps cleanly
        const totalMs = Date.now() - startedAt;
        if (!firstTextReceived) {
          emitStep({
            id: 'reason',
            label: isDeep ? 'Reasoned through prompt' : 'Analyzed prompt',
            status: 'done',
            durationMs: Date.now() - thinkStart,
          });
        } else {
          emitStep({
            id: 'generate',
            label: aborted ? 'Response stopped early' : 'Generated response',
            detail: `${Math.max(1, trimmedText.split(/\s+/).length)} words`,
            status: 'done',
            durationMs: Math.max(1, Date.now() - streamStart),
          });
        }

        recordRuntimeHealthHint('connected', `Connected to ${PRISM_AI_MODEL}`, undefined, totalMs);
        logAiDiagnostic({
          requestId,
          timestamp: new Date().toISOString(),
          endpoint,
          model: PRISM_AI_MODEL,
          durationMs: totalMs,
          httpStatus: 200,
          retryAttempts,
          errorCategory: aborted ? 'CLIENT_ABORTED' : null,
          responseReceived: trimmedText.length > 0,
        });

        return {
          text: trimmedText,
          thoughts: fullThoughts.trim(),
          model: PRISM_AI_MODEL,
          processSteps: steps,
          durationMs: totalMs,
          aborted,
          retryAttempts,
          requestId,
          usage: lastUsage,
        };
      } catch (err) {
        attemptSignal.cleanup();

        if (params.signal?.aborted) {
          aborted = true;
          const totalMs = Date.now() - startedAt;
          if (firstTextReceived) {
            emitStep({
              id: 'generate',
              label: 'Response stopped',
              status: 'done',
              durationMs: Math.max(1, Date.now() - streamStart),
            });
          }
          logAiDiagnostic({
            requestId,
            timestamp: new Date().toISOString(),
            endpoint,
            model: PRISM_AI_MODEL,
            durationMs: totalMs,
            httpStatus: 499,
            retryAttempts,
            errorCategory: 'CLIENT_ABORTED',
            responseReceived: fullText.trim().length > 0,
          });
          return {
            text: fullText.trim(),
            thoughts: fullThoughts.trim(),
            model: PRISM_AI_MODEL,
            processSteps: steps,
            durationMs: totalMs,
            aborted: true,
            retryAttempts,
            requestId,
            usage: lastUsage,
          };
        }

        const mapped = attemptSignal.didTimeout()
          ? new AiServiceError('Request timed out. Please retry.', 504, 'AI_TIMEOUT', {
              category: 'TIMEOUT',
              retryable: true,
            })
          : mapProviderError(err);

        // Retry ONLY when no output tokens/thoughts have been emitted to client yet
        const canRetry = !emittedAnyOutput && mapped.retryable && attempt < MAX_RETRIES;
        if (canRetry) {
          const delayMs = computeRetryDelayMs(attempt, mapped.retryAfterMs);
          const budgetLeft = MAX_TOTAL_REQUEST_BUDGET_MS - (Date.now() - startedAt) - delayMs;
          if (budgetLeft >= 4_000) {
            retryAttempts += 1;
            await sleepWithAbort(delayMs, params.signal);
            continue;
          }
        }

        throw mapped;
      }
    }

    throw new AiServiceError(
      'AI service temporarily unavailable. Please retry.',
      503,
      'AI_UPSTREAM_UNAVAILABLE',
      { category: 'RETRY_EXHAUSTED', retryable: false },
    );
  } catch (err) {
    const durationMs = Date.now() - startedAt;
    const mapped = mapProviderError(err);
    const isConfigErr =
      mapped.code === 'MISSING_API_KEY' ||
      mapped.code === 'API_KEY_INVALID' ||
      mapped.code === 'PERMISSION_DENIED' ||
      mapped.code === 'MODEL_UNAVAILABLE';
    if (isConfigErr) {
      recordRuntimeHealthHint('configuration_error', mapped.message, mapped.code);
    } else if (mapped.retryable || mapped.status >= 500 || mapped.status === 429) {
      recordRuntimeHealthHint('temporarily_unavailable', mapped.message, mapped.code);
    }

    logAiDiagnostic({
      requestId,
      timestamp: new Date().toISOString(),
      endpoint,
      model: PRISM_AI_MODEL,
      durationMs,
      httpStatus: mapped.status,
      retryAttempts,
      errorCategory: mapped.category,
      responseReceived: false,
    });
    throw mapped;
  }
}

/**
 * Runs a structured JSON Gemini call for specialized code-review agents.
 */
export async function generateStructuredAiJson<T>(params: {
  systemInstruction: string;
  prompt: string;
  responseSchema: Schema;
}): Promise<T> {
  const { ai, ThinkingLevel } = await getGenAiClient();
  try {
    const response = await ai.models.generateContent({
      model: PRISM_AI_MODEL,
      contents: params.prompt,
      config: {
        systemInstruction: params.systemInstruction,
        responseMimeType: 'application/json',
        responseSchema: params.responseSchema,
        temperature: 0.15,
        thinkingConfig: {
          thinkingLevel: ThinkingLevel.LOW,
        },
      },
    });
    const raw = (response.text || '').trim();
    if (!raw) {
      throw new AiServiceError('Empty structured AI output.', 500, 'EMPTY_RESPONSE');
    }
    return JSON.parse(raw) as T;
  } catch (err) {
    throw mapProviderError(err);
  }
}

/**
 * Explains a single validated finding and proposes a clean patch using Gemini.
 */
export async function explainReviewFindingWithAi(params: {
  filePath: string;
  lineStart: number;
  lineEnd: number;
  title: string;
  evidence: string;
  explanation: string;
  suggestedFix: string;
  fileSnippet: string;
  reviewerQuestion?: string;
}): Promise<string> {
  const { ai } = await getGenAiClient();
  const prompt = [
    `Finding: ${params.title}`,
    `Location: ${params.filePath} lines ${params.lineStart}-${params.lineEnd}`,
    `Current summary: ${params.explanation}`,
    `Current fix hint: ${params.suggestedFix}`,
    params.reviewerQuestion ? `Reviewer question: ${params.reviewerQuestion}` : '',
    '',
    'Relevant code context:',
    '```',
    params.fileSnippet.slice(0, 6000),
    '```',
    '',
    'Provide a concise engineering explanation of why this issue matters, edge cases, and a concrete corrected code snippet.',
  ]
    .filter(Boolean)
    .join('\n');

  try {
    const response = await ai.models.generateContent({
      model: PRISM_AI_MODEL,
      contents: prompt,
      config: {
        systemInstruction:
          'You are PRISM AI Principal Reviewer. Explain code findings clearly using verified context only, and provide an actionable minimal fix.',
        temperature: 0.25,
      },
    });
    const text = (response.text || '').trim();
    if (!text) {
      throw new AiServiceError('AI did not generate an explanation.', 500, 'EMPTY_RESPONSE');
    }
    return text;
  } catch (err) {
    throw mapProviderError(err);
  }
}
