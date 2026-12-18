import crypto from 'node:crypto';
import type {
  AdminAgentExecutionLogRecord,
  AdminDiagnosticsSnapshot,
  AdminFallbackEventRecord,
  AdminProviderDiagnosticItem,
  AgentExecutionPhaseState,
  ManagedAiProviderId,
  ReviewNodeId,
} from '../src/types/contracts.ts';
import {
  MANAGED_PROVIDERS,
  listManagedProvidersPublic,
  type ManagedProviderId,
} from './aiProviderRegistry.ts';

interface ProviderCounters {
  requestCount: number;
  failureCount: number;
  rateLimitCount: number;
  tokensUsed: number;
  totalLatencyMs: number;
  latencySamples: number;
}

const globalDiag = globalThis as typeof globalThis & {
  __prismAdminCounters?: Record<ManagedProviderId, ProviderCounters>;
  __prismFallbackHistory?: AdminFallbackEventRecord[];
  __prismAgentExecutionLogs?: AdminAgentExecutionLogRecord[];
};

function getCounters(): Record<ManagedProviderId, ProviderCounters> {
  if (!globalDiag.__prismAdminCounters) {
    const map = {} as Record<ManagedProviderId, ProviderCounters>;
    for (const p of MANAGED_PROVIDERS) {
      map[p.id] = {
        requestCount: 0,
        failureCount: 0,
        rateLimitCount: 0,
        tokensUsed: 0,
        totalLatencyMs: 0,
        latencySamples: 0,
      };
    }
    globalDiag.__prismAdminCounters = map;
  }
  return globalDiag.__prismAdminCounters;
}

function getFallbackHistory(): AdminFallbackEventRecord[] {
  if (!globalDiag.__prismFallbackHistory) {
    globalDiag.__prismFallbackHistory = [];
  }
  return globalDiag.__prismFallbackHistory;
}

function getAgentExecutionLogs(): AdminAgentExecutionLogRecord[] {
  if (!globalDiag.__prismAgentExecutionLogs) {
    globalDiag.__prismAgentExecutionLogs = [];
  }
  return globalDiag.__prismAgentExecutionLogs;
}

export function recordProviderDiagnosticAttempt(params: {
  providerId: ManagedProviderId;
  ok: boolean;
  latencyMs: number;
  tokensUsed?: number;
  rateLimited?: boolean;
}): void {
  const counters = getCounters()[params.providerId];
  if (!counters) return;
  counters.requestCount += 1;
  if (!params.ok) counters.failureCount += 1;
  if (params.rateLimited) counters.rateLimitCount += 1;
  if (typeof params.tokensUsed === 'number' && params.tokensUsed > 0) {
    counters.tokensUsed += params.tokensUsed;
  }
  if (typeof params.latencyMs === 'number' && params.latencyMs >= 0) {
    counters.totalLatencyMs += params.latencyMs;
    counters.latencySamples += 1;
  }
}

export function recordFallbackDiagnosticEvent(params: {
  fromProvider: string;
  toProvider: string;
  reason: string;
  purpose: string;
}): void {
  const list = getFallbackHistory();
  list.unshift({
    id: `fb_${crypto.randomUUID().slice(0, 10)}`,
    timestamp: new Date().toISOString(),
    fromProvider: params.fromProvider,
    toProvider: params.toProvider,
    reason: params.reason.slice(0, 180),
    purpose: params.purpose.slice(0, 80),
  });
  if (list.length > 100) list.length = 100;
}

export function recordAgentExecutionDiagnosticLog(params: {
  runId: string;
  agent: ReviewNodeId;
  status: AgentExecutionPhaseState;
  durationMs: number;
  providerUsed: string;
  modelUsed: string;
  tokensUsed: number;
  findingsCount: number;
  fallbackUsed: boolean;
  note: string;
}): void {
  const list = getAgentExecutionLogs();
  list.unshift({
    id: `alog_${crypto.randomUUID().slice(0, 10)}`,
    runId: params.runId,
    timestamp: new Date().toISOString(),
    agent: params.agent,
    status: params.status,
    durationMs: params.durationMs,
    providerUsed: params.providerUsed,
    modelUsed: params.modelUsed,
    tokensUsed: params.tokensUsed,
    findingsCount: params.findingsCount,
    fallbackUsed: params.fallbackUsed,
    note: params.note.slice(0, 220),
  });
  if (list.length > 120) list.length = 120;
}

export async function getAdminDiagnosticsSnapshot(): Promise<AdminDiagnosticsSnapshot> {
  const publicProviders = await listManagedProvidersPublic();
  const counters = getCounters();

  const providers: AdminProviderDiagnosticItem[] = publicProviders.map((p) => {
    const c = counters[p.id as ManagedProviderId] || {
      requestCount: 0,
      failureCount: 0,
      rateLimitCount: 0,
      tokensUsed: 0,
      totalLatencyMs: 0,
      latencySamples: 0,
    };
    return {
      id: p.id as ManagedAiProviderId,
      name: p.name,
      roleLabel: p.roleLabel,
      model: p.model,
      enabled: p.enabled,
      configured: p.configured,
      status: p.status,
      requestCount: c.requestCount,
      failureCount: c.failureCount,
      rateLimitCount: c.rateLimitCount,
      tokensUsed: c.tokensUsed,
      lastLatencyMs: p.lastLatencyMs,
      avgLatencyMs:
        c.latencySamples > 0 ? Math.round(c.totalLatencyMs / c.latencySamples) : p.lastLatencyMs,
      lastError: p.lastError,
      updatedAt: p.updatedAt,
    };
  });

  const fallbackHistory = [...getFallbackHistory()];
  const agentExecutionLogs = [...getAgentExecutionLogs()];

  const totalRequests = providers.reduce((sum, p) => sum + p.requestCount, 0);
  const totalFailures = providers.reduce((sum, p) => sum + p.failureCount, 0);
  const totalRateLimits = providers.reduce((sum, p) => sum + p.rateLimitCount, 0);
  const totalTokens = providers.reduce((sum, p) => sum + p.tokensUsed, 0);
  const configuredProviders = providers.filter((p) => p.configured && p.enabled).length;
  const healthyProviders = providers.filter(
    (p) => p.configured && p.enabled && (p.status === 'connected' || p.status === 'ready'),
  ).length;

  return {
    generatedAt: new Date().toISOString(),
    summary: {
      totalRequests,
      totalFailures,
      totalRateLimits,
      totalFallbacks: fallbackHistory.length,
      totalTokens,
      configuredProviders,
      healthyProviders,
    },
    providers,
    fallbackHistory,
    agentExecutionLogs,
  };
}
