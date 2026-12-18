import { redactSecretsInText } from './teamUtils.ts';
import type {
  AgentCollaborationEvent,
  AgentLifecycleState,
  ManagedAiProviderId,
} from '../src/types/contracts.ts';

export interface InternalAiRequestMetric {
  id: string;
  timestamp: string;
  endpoint: string;
  providerId: string;
  model: string;
  agentRole?: string;
  latencyMs: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  httpStatus: number;
  ok: boolean;
  rateLimited: boolean;
  fallbackFrom?: string;
  errorSummary?: string;
}

export interface InternalFallbackRecord {
  id: string;
  timestamp: string;
  agentRole?: string;
  endpoint: string;
  fromProvider: string;
  toProvider: string;
  reason: string;
}

export interface InternalAgentExecutionLog {
  scanId: string;
  timestamp: string;
  sourceLabel: string;
  filesScanned: number;
  durationMs: number;
  overallRisk: string;
  totalFindings: number;
  totalTokens: number;
  collaborationsCount: number;
  agents: Array<{
    agent: string;
    status: string;
    lifecycleState: AgentLifecycleState | string;
    provider: string;
    model: string;
    durationMs: number;
    findingsCount: number;
    filesInspectedCount: number;
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
    fallbackUsed: boolean;
    error?: string;
  }>;
  collaborations: AgentCollaborationEvent[];
}

export interface AdminDiagnosticsSnapshot {
  generatedAt: string;
  externalProcessingNotice: string;
  totals: {
    requestsCount: number;
    failedRequestsCount: number;
    rateLimitEventsCount: number;
    fallbackEventsCount: number;
    totalTokens: number;
    totalInputTokens: number;
    totalOutputTokens: number;
    avgLatencyMs: number;
    scansLoggedCount: number;
  };
  byProvider: Record<
    string,
    {
      requestsCount: number;
      failuresCount: number;
      rateLimitsCount: number;
      totalTokens: number;
      avgLatencyMs: number;
      lastModel: string | null;
      lastError: string | null;
      lastUsedAt: string | null;
    }
  >;
  recentRequests: InternalAiRequestMetric[];
  fallbackHistory: InternalFallbackRecord[];
  agentExecutionLogs: InternalAgentExecutionLog[];
}

const MAX_REQUEST_LOGS = 200;
const MAX_FALLBACK_LOGS = 100;
const MAX_AGENT_LOGS = 60;

const requestLogs: InternalAiRequestMetric[] = [];
const fallbackHistory: InternalFallbackRecord[] = [];
const agentExecutionLogs: InternalAgentExecutionLog[] = [];

function sanitizeSummary(raw: string | undefined, maxLen = 220): string | undefined {
  if (!raw || !raw.trim()) return undefined;
  return redactSecretsInText(raw.trim()).text.slice(0, maxLen);
}

export function recordInternalAiRequest(input: {
  endpoint: string;
  providerId: string;
  model: string;
  agentRole?: string;
  latencyMs: number;
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  httpStatus?: number;
  ok: boolean;
  rateLimited?: boolean;
  fallbackFrom?: string;
  errorSummary?: string;
}): void {
  const inTok = Math.max(0, Math.round(input.inputTokens ?? 0));
  const outTok = Math.max(0, Math.round(input.outputTokens ?? 0));
  const totTok = Math.max(inTok + outTok, Math.round(input.totalTokens ?? 0));
  const entry: InternalAiRequestMetric = {
    id: `req_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
    timestamp: new Date().toISOString(),
    endpoint: input.endpoint.slice(0, 120),
    providerId: input.providerId.slice(0, 40),
    model: input.model.slice(0, 80),
    ...(input.agentRole ? { agentRole: input.agentRole.slice(0, 40) } : {}),
    latencyMs: Math.max(0, Math.round(input.latencyMs)),
    inputTokens: inTok,
    outputTokens: outTok,
    totalTokens: totTok,
    httpStatus: input.httpStatus ?? (input.ok ? 200 : 503),
    ok: input.ok,
    rateLimited: Boolean(input.rateLimited || input.httpStatus === 429),
    ...(input.fallbackFrom ? { fallbackFrom: input.fallbackFrom.slice(0, 40) } : {}),
    ...(input.errorSummary ? { errorSummary: sanitizeSummary(input.errorSummary) } : {}),
  };
  requestLogs.unshift(entry);
  if (requestLogs.length > MAX_REQUEST_LOGS) {
    requestLogs.length = MAX_REQUEST_LOGS;
  }
}

export function recordInternalFallbackEvent(input: {
  endpoint: string;
  agentRole?: string;
  fromProvider: string;
  toProvider: string;
  reason: string;
}): void {
  fallbackHistory.unshift({
    id: `fb_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
    timestamp: new Date().toISOString(),
    endpoint: input.endpoint.slice(0, 120),
    ...(input.agentRole ? { agentRole: input.agentRole.slice(0, 40) } : {}),
    fromProvider: input.fromProvider.slice(0, 40),
    toProvider: input.toProvider.slice(0, 40),
    reason: sanitizeSummary(input.reason, 200) || 'Provider failover',
  });
  if (fallbackHistory.length > MAX_FALLBACK_LOGS) {
    fallbackHistory.length = MAX_FALLBACK_LOGS;
  }
}

export function recordAgentExecutionDiagnostics(entry: InternalAgentExecutionLog): void {
  const safeEntry: InternalAgentExecutionLog = {
    ...entry,
    agents: entry.agents.map((a) => ({
      ...a,
      ...(a.error ? { error: sanitizeSummary(a.error, 220) } : {}),
    })),
  };
  agentExecutionLogs.unshift(safeEntry);
  if (agentExecutionLogs.length > MAX_AGENT_LOGS) {
    agentExecutionLogs.length = MAX_AGENT_LOGS;
  }
}

export function getAdminDiagnosticsSnapshot(): AdminDiagnosticsSnapshot {
  const byProvider: AdminDiagnosticsSnapshot['byProvider'] = {};
  const latencyAccum: Record<string, { sum: number; count: number }> = {};

  let failedRequestsCount = 0;
  let rateLimitEventsCount = 0;
  let totalTokens = 0;
  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  let latencySum = 0;

  for (const r of requestLogs) {
    if (!r.ok) failedRequestsCount += 1;
    if (r.rateLimited) rateLimitEventsCount += 1;
    totalTokens += r.totalTokens;
    totalInputTokens += r.inputTokens;
    totalOutputTokens += r.outputTokens;
    latencySum += r.latencyMs;

    if (!byProvider[r.providerId]) {
      byProvider[r.providerId] = {
        requestsCount: 0,
        failuresCount: 0,
        rateLimitsCount: 0,
        totalTokens: 0,
        avgLatencyMs: 0,
        lastModel: null,
        lastError: null,
        lastUsedAt: null,
      };
      latencyAccum[r.providerId] = { sum: 0, count: 0 };
    }
    const bucket = byProvider[r.providerId]!;
    bucket.requestsCount += 1;
    if (!r.ok) bucket.failuresCount += 1;
    if (r.rateLimited) bucket.rateLimitsCount += 1;
    bucket.totalTokens += r.totalTokens;
    if (!bucket.lastModel && r.model) bucket.lastModel = r.model;
    if (!bucket.lastError && r.errorSummary) bucket.lastError = r.errorSummary;
    if (!bucket.lastUsedAt) bucket.lastUsedAt = r.timestamp;

    latencyAccum[r.providerId]!.sum += r.latencyMs;
    latencyAccum[r.providerId]!.count += 1;
  }

  for (const [pid, acc] of Object.entries(latencyAccum)) {
    if (byProvider[pid] && acc.count > 0) {
      byProvider[pid]!.avgLatencyMs = Math.round(acc.sum / acc.count);
    }
  }

  return {
    generatedAt: new Date().toISOString(),
    externalProcessingNotice:
      'External Inference Boundary: PRISM AI routes bounded, secret-redacted code slices and workspace queries exclusively on the server using configured inference providers (Gemini, Groq, SambaNova, OpenRouter, Mistral, Cloudflare Workers AI, NVIDIA) and queries OSV.dev for public dependency advisories. Plaintext API keys and full repository dumps are never sent to the browser or exposed to normal users.',
    totals: {
      requestsCount: requestLogs.length,
      failedRequestsCount,
      rateLimitEventsCount,
      fallbackEventsCount: fallbackHistory.length,
      totalTokens,
      totalInputTokens,
      totalOutputTokens,
      avgLatencyMs: requestLogs.length > 0 ? Math.round(latencySum / requestLogs.length) : 0,
      scansLoggedCount: agentExecutionLogs.length,
    },
    byProvider,
    recentRequests: requestLogs.slice(0, 60),
    fallbackHistory: fallbackHistory.slice(0, 40),
    agentExecutionLogs: agentExecutionLogs.slice(0, 25),
  };
}

export function resetAdminDiagnosticsForTest(): void {
  requestLogs.length = 0;
  fallbackHistory.length = 0;
  agentExecutionLogs.length = 0;
}

export function sanitizeProviderErrorForUser(raw: string | undefined): string {
  const clean = (raw || '').trim();
  if (!clean) return 'PRISM AI is temporarily busy. Please try again.';
  if (/rate.?limit|429|quota/i.test(clean)) {
    return 'PRISM AI is experiencing high demand. Please retry shortly.';
  }
  if (/timeout|timed out|abort/i.test(clean)) {
    return 'PRISM AI analysis timed out. Please retry with a smaller selection.';
  }
  // Never surface provider/model names in normal user messages
  const providersRegex = /\b(gemini|groq|sambanova|openrouter|mistral|cloudflare|nvidia|llama|gpt-oss|mixtral|gemma|qwen)\b/i;
  if (providersRegex.test(clean)) {
    return 'PRISM AI could not complete this step automatically. Deterministic verification remains active.';
  }
  return redactSecretsInText(clean).text.slice(0, 220);
}

export const KNOWN_INTERNAL_PROVIDER_IDS: ManagedAiProviderId[] = [
  'gemini',
  'groq',
  'sambanova',
  'openrouter',
  'mistral',
  'cloudflare',
  'nvidia',
];
