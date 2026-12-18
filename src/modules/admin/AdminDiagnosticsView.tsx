import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Cpu,
  History,
  Loader2,
  RefreshCw,
  ShieldAlert,
  Timer,
} from 'lucide-react';
import type { AdminDiagnosticsSnapshot } from '../../types/contracts';
import { fetchAdminDiagnostics } from '../../services/reviewService';

export const AdminDiagnosticsView: React.FC = () => {
  const [data, setData] = useState<AdminDiagnosticsSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetchAdminDiagnostics();
      setData(res.diagnostics);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load technical diagnostics.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <section className="rounded-2xl border border-zinc-200/90 dark:border-[#272D36] bg-white dark:bg-[#111419] p-5 sm:p-6 space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <Activity className="w-4 h-4 text-sky-500" />
            <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              Admin Technical Diagnostics
            </h2>
          </div>
          <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
            Authorized administrator view of internal AI provider health, model availability, latency, rate limits, fallbacks, and agent execution logs. Credentials are never exposed.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void load()}
          disabled={loading}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-zinc-200 dark:border-white/[0.12] text-xs font-medium text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-white/[0.06] cursor-pointer disabled:opacity-50"
        >
          {loading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
          <span>Refresh</span>
        </button>
      </div>

      {error && (
        <div className="flex items-center gap-2 px-3 py-2 rounded-xl bg-rose-500/10 border border-rose-500/25 text-xs text-rose-700 dark:text-rose-200">
          <ShieldAlert className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {loading && !data ? (
        <div className="flex items-center gap-2 text-xs text-zinc-500 py-4">
          <Loader2 className="w-4 h-4 animate-spin" />
          <span>Loading administrator diagnostics...</span>
        </div>
      ) : data ? (
        <>
          {/* Summary KPIs */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="rounded-xl border border-zinc-200/80 dark:border-[#2A2E37] bg-zinc-50 dark:bg-[#1A1D23] p-3">
              <p className="text-[11px] text-zinc-500 dark:text-zinc-400">Healthy Providers</p>
              <p className="mt-1 text-lg font-semibold text-zinc-900 dark:text-white tabular-nums">
                {data.summary.healthyProviders} / {data.providers.length}
              </p>
            </div>
            <div className="rounded-xl border border-zinc-200/80 dark:border-[#2A2E37] bg-zinc-50 dark:bg-[#1A1D23] p-3">
              <p className="text-[11px] text-zinc-500 dark:text-zinc-400">Requests / Failures</p>
              <p className="mt-1 text-lg font-semibold text-zinc-900 dark:text-white tabular-nums">
                {data.summary.totalRequests} / {data.summary.totalFailures}
              </p>
            </div>
            <div className="rounded-xl border border-zinc-200/80 dark:border-[#2A2E37] bg-zinc-50 dark:bg-[#1A1D23] p-3">
              <p className="text-[11px] text-zinc-500 dark:text-zinc-400">Fallbacks / Rate Limits</p>
              <p className="mt-1 text-lg font-semibold text-zinc-900 dark:text-white tabular-nums">
                {data.summary.totalFallbacks} / {data.summary.totalRateLimits}
              </p>
            </div>
            <div className="rounded-xl border border-zinc-200/80 dark:border-[#2A2E37] bg-zinc-50 dark:bg-[#1A1D23] p-3">
              <p className="text-[11px] text-zinc-500 dark:text-zinc-400">Tokens Consumed</p>
              <p className="mt-1 text-lg font-semibold text-zinc-900 dark:text-white tabular-nums">
                {data.summary.totalTokens.toLocaleString()}
              </p>
            </div>
          </div>

          {/* Provider Health Table */}
          <div className="space-y-2">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-800 dark:text-zinc-200">
              <Cpu className="w-3.5 h-3.5 text-sky-500" />
              <span>Provider Health &amp; Model Configuration</span>
            </div>
            <div className="overflow-x-auto rounded-xl border border-zinc-200/80 dark:border-[#2A2E37]">
              <table className="w-full text-left text-xs">
                <thead className="bg-zinc-50 dark:bg-[#1A1D23] text-zinc-500 dark:text-zinc-400">
                  <tr>
                    <th className="px-3 py-2 font-medium">Provider</th>
                    <th className="px-3 py-2 font-medium">Model</th>
                    <th className="px-3 py-2 font-medium">Status</th>
                    <th className="px-3 py-2 font-medium">Requests</th>
                    <th className="px-3 py-2 font-medium">Errors</th>
                    <th className="px-3 py-2 font-medium">Avg Latency</th>
                    <th className="px-3 py-2 font-medium">Tokens</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-200/70 dark:divide-[#272D36]">
                  {data.providers.map((p) => (
                    <tr key={p.id} className="bg-white dark:bg-[#111419]">
                      <td className="px-3 py-2 font-medium text-zinc-900 dark:text-zinc-100">
                        {p.name}
                        <span className="ml-1.5 text-[10px] text-zinc-400">({p.roleLabel})</span>
                      </td>
                      <td className="px-3 py-2 font-mono-dev text-[11px] text-zinc-600 dark:text-zinc-300">
                        {p.model}
                      </td>
                      <td className="px-3 py-2">
                        <span
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-medium ${
                            p.status === 'connected' || p.status === 'ready'
                              ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                              : p.status === 'failed'
                                ? 'bg-rose-500/12 text-rose-700 dark:text-rose-300'
                                : 'bg-zinc-200/70 dark:bg-white/[0.08] text-zinc-500'
                          }`}
                        >
                          {p.status === 'connected' || p.status === 'ready' ? (
                            <CheckCircle2 className="w-3 h-3" />
                          ) : (
                            <AlertTriangle className="w-3 h-3" />
                          )}
                          <span>{p.status}</span>
                        </span>
                      </td>
                      <td className="px-3 py-2 tabular-nums text-zinc-700 dark:text-zinc-300">{p.requestCount}</td>
                      <td className="px-3 py-2 tabular-nums text-zinc-700 dark:text-zinc-300">
                        {p.failureCount}
                        {p.rateLimitCount > 0 ? ` (${p.rateLimitCount} 429)` : ''}
                      </td>
                      <td className="px-3 py-2 tabular-nums text-zinc-700 dark:text-zinc-300">
                        {p.avgLatencyMs !== null ? `${p.avgLatencyMs}ms` : '—'}
                      </td>
                      <td className="px-3 py-2 tabular-nums text-zinc-700 dark:text-zinc-300">
                        {p.tokensUsed.toLocaleString()}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* Fallback History & Agent Execution Logs */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="rounded-xl border border-zinc-200/80 dark:border-[#2A2E37] bg-zinc-50 dark:bg-[#1A1D23] p-3.5 space-y-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-800 dark:text-zinc-200">
                <History className="w-3.5 h-3.5 text-amber-500" />
                <span>Fallback History ({data.fallbackHistory.length})</span>
              </div>
              {data.fallbackHistory.length === 0 ? (
                <p className="text-[11px] text-zinc-500">No fallback events recorded in this session.</p>
              ) : (
                <div className="max-h-48 overflow-y-auto space-y-1.5">
                  {data.fallbackHistory.slice(0, 15).map((fb) => (
                    <div key={fb.id} className="rounded-lg bg-white dark:bg-[#111419] px-2.5 py-1.5 text-[11px] border border-zinc-200/60 dark:border-[#272D36]">
                      <div className="flex items-center justify-between gap-2 font-medium text-zinc-800 dark:text-zinc-200">
                        <span>{fb.fromProvider} → {fb.toProvider}</span>
                        <span className="text-[10px] text-zinc-400">{new Date(fb.timestamp).toLocaleTimeString()}</span>
                      </div>
                      <p className="text-zinc-500 dark:text-zinc-400 truncate">{fb.reason}</p>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="rounded-xl border border-zinc-200/80 dark:border-[#2A2E37] bg-zinc-50 dark:bg-[#1A1D23] p-3.5 space-y-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-800 dark:text-zinc-200">
                <Timer className="w-3.5 h-3.5 text-sky-500" />
                <span>Agent Execution Logs ({data.agentExecutionLogs.length})</span>
              </div>
              {data.agentExecutionLogs.length === 0 ? (
                <p className="text-[11px] text-zinc-500">No agent execution logs recorded yet.</p>
              ) : (
                <div className="max-h-48 overflow-y-auto space-y-1.5">
                  {data.agentExecutionLogs.slice(0, 15).map((log) => (
                    <div key={log.id} className="rounded-lg bg-white dark:bg-[#111419] px-2.5 py-1.5 text-[11px] border border-zinc-200/60 dark:border-[#272D36]">
                      <div className="flex items-center justify-between gap-2 font-medium text-zinc-800 dark:text-zinc-200">
                        <span className="capitalize">{log.agent} · {log.status}</span>
                        <span className="text-[10px] font-mono-dev text-zinc-400">{log.providerUsed}/{log.modelUsed} · {log.durationMs}ms</span>
                      </div>
                      <p className="text-zinc-500 dark:text-zinc-400 truncate">{log.note}</p>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </>
      ) : null}
    </section>
  );
};
