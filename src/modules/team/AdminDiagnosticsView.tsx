import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertCircle,
  Check,
  KeyRound,
  Layers,
  Loader2,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Zap,
} from 'lucide-react';
import type {
  AdminDiagnosticsSnapshot,
  GroqModelId,
  GroqSettingsPublic,
  GroqTestResult,
  ManagedAiProviderId,
  ManagedProviderPublic,
  TeamMemberIdentity,
} from '../../types/contracts';
import {
  fetchAdminDiagnostics,
  fetchAdminProviders,
  fetchGroqSettings,
  testAdminProvider,
  testGroqConnection,
  updateAdminProvider,
  updateGroqSettings,
} from '../../services/workspaceService';

interface AdminDiagnosticsViewProps {
  identity: TeamMemberIdentity;
}

export const AdminDiagnosticsView: React.FC<AdminDiagnosticsViewProps> = ({ identity }) => {
  const [diagnostics, setDiagnostics] = useState<AdminDiagnosticsSnapshot | null>(null);
  const [managedProviders, setManagedProviders] = useState<ManagedProviderPublic[]>([]);
  const [groqSettings, setGroqSettings] = useState<GroqSettingsPublic | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [providerKeyInputs, setProviderKeyInputs] = useState<Record<string, string>>({});
  const [providerBusyId, setProviderBusyId] = useState<string | null>(null);
  const [providerNotice, setProviderNotice] = useState<string | null>(null);
  const [providerError, setProviderError] = useState<string | null>(null);

  const [groqEnabled, setGroqEnabled] = useState(true);
  const [groqModel, setGroqModel] = useState<GroqModelId>('llama-3.3-70b-versatile');
  const [groqTemp, setGroqTemp] = useState(0.5);
  const [groqMaxTokens, setGroqMaxTokens] = useState(2048);
  const [groqApiKeyInput, setGroqApiKeyInput] = useState('');
  const [groqSaving, setGroqSaving] = useState(false);
  const [groqTesting, setGroqTesting] = useState(false);
  const [groqTestResult, setGroqTestResult] = useState<GroqTestResult | null>(null);
  const [groqNotice, setGroqNotice] = useState<string | null>(null);
  const [groqError, setGroqError] = useState<string | null>(null);

  const [requestFilter, setRequestFilter] = useState<'all' | 'errors'>('all');

  const loadDiagnostics = useCallback(
    async (isRefresh = false) => {
      if (!identity.isSuperAdmin) return;
      if (isRefresh) setRefreshing(true);
      else setLoading(true);
      setError(null);

      try {
        const [diagSnap, providersList, groqRes] = await Promise.all([
          fetchAdminDiagnostics(isRefresh),
          fetchAdminProviders(),
          fetchGroqSettings().catch(() => null),
        ]);
        setDiagnostics(diagSnap);
        setManagedProviders(providersList);
        if (groqRes) {
          setGroqSettings(groqRes);
          setGroqEnabled(groqRes.enabled);
          setGroqModel(groqRes.defaultModel);
          setGroqTemp(groqRes.temperature);
          setGroqMaxTokens(groqRes.maxTokens);
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Unable to load technical diagnostics.');
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [identity.isSuperAdmin],
  );

  useEffect(() => {
    void loadDiagnostics(false);
  }, [loadDiagnostics]);

  const handleToggleManagedProvider = async (prov: ManagedProviderPublic) => {
    if (!identity.isSuperAdmin || providerBusyId) return;
    setProviderBusyId(prov.id);
    setProviderError(null);
    setProviderNotice(null);
    try {
      const updated = await updateAdminProvider(prov.id, { enabled: !prov.enabled });
      setManagedProviders((prev) => prev.map((p) => (p.id === prov.id ? updated : p)));
      setProviderNotice(`${updated.name} ${updated.enabled ? 'enabled' : 'disabled'}.`);
    } catch (err) {
      setProviderError(err instanceof Error ? err.message : 'Unable to update provider.');
    } finally {
      setProviderBusyId(null);
    }
  };

  const handleSaveManagedKey = async (provId: ManagedAiProviderId) => {
    const key = (providerKeyInputs[provId] || '').trim();
    if (!identity.isSuperAdmin || !key || providerBusyId) return;
    setProviderBusyId(provId);
    setProviderError(null);
    setProviderNotice(null);
    try {
      const updated = await updateAdminProvider(provId, { apiKey: key });
      setManagedProviders((prev) => prev.map((p) => (p.id === provId ? updated : p)));
      setProviderKeyInputs((prev) => ({ ...prev, [provId]: '' }));
      setProviderNotice(`${updated.name} key stored encrypted on server.`);
    } catch (err) {
      setProviderError(err instanceof Error ? err.message : 'Unable to save provider key.');
    } finally {
      setProviderBusyId(null);
    }
  };

  const handleTestManaged = async (provId: ManagedAiProviderId) => {
    if (!identity.isSuperAdmin || providerBusyId) return;
    setProviderBusyId(provId);
    setProviderError(null);
    setProviderNotice(null);
    try {
      const res = await testAdminProvider(provId);
      setManagedProviders(res.providers);
      if (res.result.ok) {
        setProviderNotice(
          `${res.result.name} (${res.result.model}) responded in ${res.result.latencyMs}ms.`,
        );
      } else {
        setProviderError(`${res.result.name} test failed: ${res.result.error || 'Unavailable'}`);
      }
      void loadDiagnostics(true);
    } catch (err) {
      setProviderError(err instanceof Error ? err.message : 'Provider connection test failed.');
    } finally {
      setProviderBusyId(null);
    }
  };

  const handleSaveGroq = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!identity.isSuperAdmin || groqSaving) return;
    setGroqSaving(true);
    setGroqError(null);
    setGroqNotice(null);
    try {
      const updated = await updateGroqSettings({
        enabled: groqEnabled,
        defaultModel: groqModel,
        temperature: groqTemp,
        maxTokens: groqMaxTokens,
        ...(groqApiKeyInput.trim() ? { apiKey: groqApiKeyInput.trim() } : {}),
      });
      setGroqSettings(updated);
      setGroqApiKeyInput('');
      setGroqNotice('Inference configuration saved securely.');
    } catch (err) {
      setGroqError(err instanceof Error ? err.message : 'Unable to save inference settings.');
    } finally {
      setGroqSaving(false);
    }
  };

  const handleClearGroqKey = async () => {
    if (!identity.isSuperAdmin || groqSaving) return;
    setGroqSaving(true);
    setGroqError(null);
    setGroqNotice(null);
    try {
      const updated = await updateGroqSettings({ clearApiKey: true });
      setGroqSettings(updated);
      setGroqApiKeyInput('');
      setGroqNotice('Stored inference key cleared.');
    } catch (err) {
      setGroqError(err instanceof Error ? err.message : 'Unable to clear stored key.');
    } finally {
      setGroqSaving(false);
    }
  };

  const handleTestGroq = async () => {
    if (!identity.isSuperAdmin || groqTesting) return;
    setGroqTesting(true);
    setGroqError(null);
    setGroqNotice(null);
    setGroqTestResult(null);
    try {
      const res = await testGroqConnection(groqApiKeyInput.trim() || undefined);
      setGroqTestResult(res);
    } catch (err) {
      setGroqError(err instanceof Error ? err.message : 'Connection test failed.');
    } finally {
      setGroqTesting(false);
    }
  };

  const filteredRequests = useMemo(() => {
    const items = diagnostics?.recentRequests || [];
    if (requestFilter === 'errors') {
      return items.filter((r) => !r.ok || r.rateLimited);
    }
    return items;
  }, [diagnostics?.recentRequests, requestFilter]);

  if (!identity.isSuperAdmin) {
    return (
      <div className="max-w-3xl mx-auto px-4 sm:px-6 py-10">
        <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-6 flex items-start gap-3 text-sm text-rose-700 dark:text-rose-200">
          <ShieldAlert className="w-5 h-5 shrink-0 mt-0.5" />
          <div>
            <p className="font-semibold">Access Restricted</p>
            <p className="mt-1 text-xs opacity-90">
              Technical Diagnostics are restricted strictly to the PRISM AI Super Admin account.
            </p>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-8 space-y-6">
      {/* Top Bar */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 text-xs font-medium text-sky-600 dark:text-[#35CFFF]">
            <ShieldCheck className="w-4 h-4" />
            <span>Super Admin Technical Diagnostics</span>
          </div>
          <h1 className="mt-1 font-display text-2xl font-semibold tracking-tight text-zinc-950 dark:text-[#F4F6F8]">
            Internal AI Infrastructure &amp; Telemetry
          </h1>
          <p className="mt-1 text-xs text-zinc-600 dark:text-[#9BA4B0]">
            Provider health, model availability, latency, token usage, fallback history, and multi-agent execution traces. Hidden from standard workspace users.
          </p>
        </div>

        <button
          type="button"
          onClick={() => void loadDiagnostics(true)}
          disabled={refreshing}
          className="inline-flex items-center gap-2 px-4 py-2 min-h-[40px] rounded-xl border border-zinc-200 dark:border-[#272D36] bg-white dark:bg-[#111419] hover:bg-zinc-100 dark:hover:bg-[#171B22] text-xs font-medium text-zinc-800 dark:text-zinc-100 transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap shrink-0"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
          <span>{refreshing ? 'Refreshing...' : 'Refresh Diagnostics'}</span>
        </button>
      </div>

      {error && (
        <div
          role="alert"
          className="flex items-center gap-2 px-4 py-3 rounded-xl bg-rose-500/10 border border-rose-500/25 text-xs text-rose-700 dark:text-rose-200"
        >
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* External Processing Disclosure */}
      <section className="rounded-xl border border-zinc-200/90 dark:border-[#272D36] bg-zinc-50/80 dark:bg-[#111419] px-5 py-4 text-xs text-zinc-700 dark:text-zinc-300">
        <p className="font-semibold text-zinc-900 dark:text-[#F4F6F8]">
          External Processing Notice
        </p>
        <p className="mt-1 leading-relaxed text-zinc-600 dark:text-[#9BA4B0]">
          {diagnostics?.externalProcessingNotice ||
            'PRISM AI performs local static analysis and dependency manifest parsing, and transmits bounded source snippets with secrets redacted to configured external AI providers only when remote agent inference is invoked.'}
        </p>
      </section>

      {/* Metrics Strip */}
      {loading ? (
        <div className="flex items-center gap-2 py-8 text-xs text-zinc-500">
          <Loader2 className="w-4 h-4 animate-spin" />
          <span>Loading internal infrastructure metrics...</span>
        </div>
      ) : (
        <>
          <section className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
            {[
              { label: 'Total Requests', value: String(diagnostics?.totals.requestsCount ?? 0) },
              { label: 'Failures', value: String(diagnostics?.totals.failedRequestsCount ?? 0) },
              { label: 'Rate Limits', value: String(diagnostics?.totals.rateLimitEventsCount ?? 0) },
              { label: 'Fallback Switches', value: String(diagnostics?.totals.fallbackEventsCount ?? 0) },
              {
                label: 'Total Tokens',
                value: (diagnostics?.totals.totalTokens ?? 0).toLocaleString(),
              },
              {
                label: 'Avg Latency',
                value: `${diagnostics?.totals.avgLatencyMs ?? 0}ms`,
              },
            ].map((stat) => (
              <div
                key={stat.label}
                className="rounded-xl border border-zinc-200/90 dark:border-[#272D36] bg-white dark:bg-[#111419] px-4 py-3.5"
              >
                <p className="text-[11px] font-medium text-zinc-500 dark:text-[#9BA4B0]">
                  {stat.label}
                </p>
                <p className="mt-1 font-mono-dev text-lg font-semibold text-zinc-950 dark:text-[#F4F6F8] tabular-nums">
                  {stat.value}
                </p>
              </div>
            ))}
          </section>

          {/* 7-Provider Health & Key Overrides */}
          <section className="rounded-2xl border border-zinc-200/90 dark:border-[#272D36] bg-white dark:bg-[#111419] p-5 sm:p-6 space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <Layers className="w-4 h-4 text-sky-500" />
                  <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                    7-Provider Inference Pipeline
                  </h2>
                </div>
                <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
                  Internal failover chain: Gemini · Groq · SambaNova · OpenRouter · Mistral · Cloudflare · NVIDIA.
                </p>
              </div>
            </div>

            {providerError && (
              <div className="flex items-center gap-2 px-3 py-2 rounded-xl bg-rose-500/10 border border-rose-500/25 text-xs text-rose-700 dark:text-rose-200">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{providerError}</span>
              </div>
            )}
            {providerNotice && (
              <div className="flex items-center gap-2 px-3 py-2 rounded-xl bg-emerald-500/10 border border-emerald-500/25 text-xs text-emerald-700 dark:text-emerald-300">
                <Check className="w-4 h-4 shrink-0" />
                <span>{providerNotice}</span>
              </div>
            )}

            <div className="overflow-x-auto border border-zinc-200/80 dark:border-[#272D36] rounded-xl">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-zinc-200/80 dark:border-[#272D36] bg-zinc-50/80 dark:bg-[#141820] text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
                    <th className="py-2.5 px-3">Provider</th>
                    <th className="py-2.5 px-3">Model</th>
                    <th className="py-2.5 px-3">Status</th>
                    <th className="py-2.5 px-3">Key Override</th>
                    <th className="py-2.5 px-3 text-right">Enabled / Test</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-200/70 dark:divide-[#272D36]">
                  {managedProviders.map((prov) => {
                    const busy = providerBusyId === prov.id;
                    return (
                      <tr
                        key={prov.id}
                        className="hover:bg-zinc-50/60 dark:hover:bg-white/[0.02]"
                      >
                        <td className="py-3 px-3 align-middle">
                          <div className="font-medium text-zinc-900 dark:text-zinc-100">
                            {prov.name}
                          </div>
                          <div className="text-[11px] text-zinc-500 dark:text-zinc-400">
                            {prov.roleLabel}
                            {prov.maskedKey ? ` · ${prov.maskedKey}` : ''}
                          </div>
                        </td>
                        <td className="py-3 px-3 align-middle font-mono-dev text-[11px] text-zinc-700 dark:text-zinc-300">
                          {prov.model}
                        </td>
                        <td className="py-3 px-3 align-middle">
                          <span
                            className={`font-medium ${
                              prov.status === 'connected' || prov.status === 'ready'
                                ? 'text-emerald-600 dark:text-emerald-400'
                                : prov.status === 'failed'
                                  ? 'text-rose-600 dark:text-rose-400'
                                  : 'text-zinc-500 dark:text-zinc-400'
                            }`}
                          >
                            {prov.status === 'connected'
                              ? `Connected${prov.lastLatencyMs ? ` (${prov.lastLatencyMs}ms)` : ''}`
                              : prov.status === 'ready'
                                ? 'Configured & Ready'
                                : prov.status === 'disabled'
                                  ? 'Disabled'
                                  : prov.status === 'failed'
                                    ? `Failed: ${prov.lastError || 'Check key'}`
                                    : 'Not Configured'}
                          </span>
                        </td>
                        <td className="py-3 px-3 align-middle">
                          <div className="flex items-center gap-1.5 min-w-[200px]">
                            <input
                              type="password"
                              autoComplete="off"
                              value={providerKeyInputs[prov.id] || ''}
                              onChange={(e) =>
                                setProviderKeyInputs((prev) => ({
                                  ...prev,
                                  [prov.id]: e.target.value,
                                }))
                              }
                              placeholder={`${prov.envVar} override`}
                              className="flex-1 min-w-0 px-2.5 py-1.5 rounded-lg border border-zinc-200 dark:border-[#2A2E37] bg-zinc-50 dark:bg-[#0B0D10] text-[11px] font-mono-dev text-zinc-900 dark:text-zinc-100 focus:outline-none"
                            />
                            {(providerKeyInputs[prov.id] || '').trim() && (
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => void handleSaveManagedKey(prov.id)}
                                className="px-2.5 py-1.5 rounded-lg bg-zinc-900 dark:bg-white text-white dark:text-zinc-950 text-[11px] font-medium cursor-pointer disabled:opacity-50"
                              >
                                Save
                              </button>
                            )}
                          </div>
                        </td>
                        <td className="py-3 px-3 align-middle text-right">
                          <div className="inline-flex items-center gap-2">
                            <button
                              type="button"
                              role="switch"
                              aria-checked={prov.enabled}
                              aria-label={`Toggle ${prov.name}`}
                              disabled={busy}
                              onClick={() => void handleToggleManagedProvider(prov)}
                              className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors cursor-pointer disabled:opacity-50 ${
                                prov.enabled ? 'bg-emerald-500' : 'bg-zinc-300 dark:bg-zinc-700'
                              }`}
                            >
                              <span
                                className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white transition-transform ${
                                  prov.enabled ? 'translate-x-4.5' : 'translate-x-1'
                                }`}
                              />
                            </button>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void handleTestManaged(prov.id)}
                              className="px-3 py-1.5 rounded-lg border border-zinc-200 dark:border-[#2A2E37] text-[11px] font-medium text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-[#171B22] cursor-pointer disabled:opacity-50 whitespace-nowrap"
                            >
                              {busy ? 'Testing...' : 'Test'}
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>

          {/* Groq Inference Configuration */}
          {groqSettings && (
            <section className="rounded-2xl border border-zinc-200/90 dark:border-[#272D36] bg-white dark:bg-[#111419] p-5 sm:p-6 space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2">
                    <Zap className="w-4 h-4 text-amber-500" />
                    <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                      Groq Inference Configuration
                    </h2>
                  </div>
                  <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
                    Internal high-speed model parameters and key rotation ({groqSettings.configured ? 'Ready' : 'Key Required'}).
                  </p>
                </div>
                <span className="text-xs font-medium text-zinc-600 dark:text-zinc-300 tabular-nums">
                  {groqSettings.enabled ? 'Enabled' : 'Disabled'} · {groqSettings.rateLimitPerMin} req/min
                </span>
              </div>

              {groqError && (
                <div className="flex items-center gap-2 px-3 py-2 rounded-xl bg-rose-500/10 border border-rose-500/25 text-xs text-rose-700 dark:text-rose-200">
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>{groqError}</span>
                </div>
              )}

              {groqNotice && (
                <div className="flex items-center gap-2 px-3 py-2 rounded-xl bg-emerald-500/10 border border-emerald-500/25 text-xs text-emerald-700 dark:text-emerald-300">
                  <Check className="w-4 h-4 shrink-0" />
                  <span>{groqNotice}</span>
                </div>
              )}

              <form onSubmit={handleSaveGroq} className="space-y-4">
                <div className="flex items-center justify-between gap-3 rounded-xl border border-zinc-200/80 dark:border-white/[0.07] bg-zinc-50/70 dark:bg-white/[0.02] px-3.5 py-2.5">
                  <div>
                    <p className="text-xs font-medium text-zinc-900 dark:text-zinc-100">
                      Enable Groq Inference Backend
                    </p>
                    <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                      Participates in automatic agent failover routing.
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={groqEnabled}
                    onClick={() => setGroqEnabled((v) => !v)}
                    className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors cursor-pointer ${
                      groqEnabled ? 'bg-emerald-500' : 'bg-zinc-300 dark:bg-zinc-700'
                    }`}
                  >
                    <span
                      className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                        groqEnabled ? 'translate-x-6' : 'translate-x-1'
                      }`}
                    />
                  </button>
                </div>

                <div className="space-y-1.5">
                  <label
                    htmlFor="diag-groq-api-key"
                    className="flex items-center justify-between text-xs font-medium text-zinc-700 dark:text-zinc-300"
                  >
                    <span className="inline-flex items-center gap-1.5">
                      <KeyRound className="w-3.5 h-3.5" />
                      <span>GROQ_API_KEY (Encrypted Server-Side)</span>
                    </span>
                    {groqSettings.maskedKey && (
                      <span className="font-mono-dev text-[11px] text-zinc-500">
                        Active ({groqSettings.keySource}): {groqSettings.maskedKey}
                      </span>
                    )}
                  </label>
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      id="diag-groq-api-key"
                      type="password"
                      autoComplete="off"
                      value={groqApiKeyInput}
                      onChange={(e) => setGroqApiKeyInput(e.target.value)}
                      placeholder={
                        groqSettings.hasStoredKey
                          ? 'Enter new gsk_... key to replace stored key'
                          : 'gsk_...'
                      }
                      className="flex-1 min-w-[220px] min-h-[40px] px-3 py-2 rounded-xl border border-zinc-200 dark:border-white/[0.12] bg-zinc-50 dark:bg-[#0B0D10] text-sm font-mono-dev text-zinc-900 dark:text-zinc-100 focus:outline-none"
                    />
                    {groqSettings.hasStoredKey && (
                      <button
                        type="button"
                        onClick={() => void handleClearGroqKey()}
                        disabled={groqSaving}
                        className="px-3 min-h-[40px] rounded-xl border border-zinc-200 dark:border-white/[0.12] text-xs font-medium text-zinc-600 dark:text-zinc-300 hover:text-rose-600 cursor-pointer"
                      >
                        Clear Key
                      </button>
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label
                      htmlFor="diag-groq-model"
                      className="block text-xs font-medium text-zinc-700 dark:text-zinc-300 mb-1"
                    >
                      Default Model
                    </label>
                    <select
                      id="diag-groq-model"
                      value={groqModel}
                      onChange={(e) => setGroqModel(e.target.value as GroqModelId)}
                      className="w-full min-h-[40px] px-3 rounded-xl border border-zinc-200 dark:border-white/[0.12] bg-zinc-50 dark:bg-[#0B0D10] text-xs text-zinc-900 dark:text-zinc-100 focus:outline-none cursor-pointer"
                    >
                      {(groqSettings.availableModels || []).map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.label} ({m.id})
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label
                      htmlFor="diag-groq-temp"
                      className="flex items-center justify-between text-xs font-medium text-zinc-700 dark:text-zinc-300 mb-1"
                    >
                      <span>Temperature</span>
                      <span className="font-mono-dev text-[11px] tabular-nums">
                        {groqTemp.toFixed(2)}
                      </span>
                    </label>
                    <input
                      id="diag-groq-temp"
                      type="range"
                      min={0}
                      max={1}
                      step={0.05}
                      value={groqTemp}
                      onChange={(e) => setGroqTemp(Number(e.target.value))}
                      className="w-full mt-2 accent-zinc-900 dark:accent-white cursor-pointer"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="diag-groq-max-tokens"
                      className="block text-xs font-medium text-zinc-700 dark:text-zinc-300 mb-1"
                    >
                      Max Tokens
                    </label>
                    <input
                      id="diag-groq-max-tokens"
                      type="number"
                      min={64}
                      max={8192}
                      step={64}
                      value={groqMaxTokens}
                      onChange={(e) => setGroqMaxTokens(Number(e.target.value) || 2048)}
                      className="w-full min-h-[40px] px-3 rounded-xl border border-zinc-200 dark:border-white/[0.12] bg-zinc-50 dark:bg-[#0B0D10] text-xs font-mono-dev tabular-nums text-zinc-900 dark:text-zinc-100 focus:outline-none"
                    />
                  </div>
                </div>

                {groqTestResult && (
                  <div className="rounded-xl border border-emerald-500/25 bg-emerald-500/10 p-3 text-xs text-emerald-800 dark:text-emerald-200 space-y-1">
                    <p className="font-medium tabular-nums">
                      Test Passed · {groqTestResult.modelLabel} ({groqTestResult.model}) ·{' '}
                      {groqTestResult.latencyMs}ms · {groqTestResult.tokensUsed} tokens
                    </p>
                    <p className="text-[11px] opacity-90">Response: {groqTestResult.reply}</p>
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-2.5">
                  <button
                    type="submit"
                    disabled={groqSaving}
                    className="inline-flex items-center gap-1.5 px-4 min-h-[40px] rounded-xl bg-zinc-900 hover:bg-zinc-800 dark:bg-zinc-100 dark:hover:bg-white text-white dark:text-zinc-950 text-xs font-medium transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap"
                  >
                    {groqSaving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                    <span>{groqSaving ? 'Saving...' : 'Save Settings'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => void handleTestGroq()}
                    disabled={groqTesting}
                    className="inline-flex items-center gap-1.5 px-4 min-h-[40px] rounded-xl border border-zinc-200 dark:border-white/[0.12] hover:bg-zinc-100 dark:hover:bg-white/[0.06] text-xs font-medium text-zinc-800 dark:text-zinc-100 transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap"
                  >
                    {groqTesting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                    <span>{groqTesting ? 'Testing...' : 'Test Connection'}</span>
                  </button>
                </div>
              </form>
            </section>
          )}

          {/* Fallback History */}
          <section className="rounded-2xl border border-zinc-200/90 dark:border-[#272D36] bg-white dark:bg-[#111419] p-5 sm:p-6 space-y-3">
            <div className="flex items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                  Fallback &amp; Routing History
                </h2>
                <p className="text-xs text-zinc-500 dark:text-zinc-400">
                  Recent automatic failover transitions recorded by the server chain.
                </p>
              </div>
              <span className="text-xs font-mono-dev text-zinc-500 tabular-nums">
                {diagnostics?.fallbackHistory.length ?? 0} event(s)
              </span>
            </div>

            {!diagnostics || diagnostics.fallbackHistory.length === 0 ? (
              <p className="text-xs text-zinc-500 dark:text-zinc-400 py-4">
                No automatic fallback switches have occurred in the current telemetry window.
              </p>
            ) : (
              <div className="overflow-x-auto border border-zinc-200/80 dark:border-[#272D36] rounded-xl">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-zinc-200/80 dark:border-[#272D36] bg-zinc-50/80 dark:bg-[#141820] text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
                      <th className="py-2 px-3">Timestamp</th>
                      <th className="py-2 px-3">Context</th>
                      <th className="py-2 px-3">Transition</th>
                      <th className="py-2 px-3">Reason</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-200/70 dark:divide-[#272D36]">
                    {diagnostics.fallbackHistory.slice(0, 20).map((ev) => (
                      <tr key={ev.id}>
                        <td className="py-2.5 px-3 font-mono-dev text-[11px] text-zinc-500 tabular-nums whitespace-nowrap">
                          {new Date(ev.timestamp).toLocaleTimeString()}
                        </td>
                        <td className="py-2.5 px-3 text-zinc-700 dark:text-zinc-300">
                          {ev.agentRole ? `${ev.agentRole} (${ev.endpoint})` : ev.endpoint}
                        </td>
                        <td className="py-2.5 px-3 font-mono-dev text-[11px] text-zinc-900 dark:text-zinc-100">
                          {ev.fromProvider} → {ev.toProvider}
                        </td>
                        <td className="py-2.5 px-3 text-amber-700 dark:text-amber-300">
                          {ev.reason}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {/* Request & Error Log */}
          <section className="rounded-2xl border border-zinc-200/90 dark:border-[#272D36] bg-white dark:bg-[#111419] p-5 sm:p-6 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                  Recent Provider Requests &amp; Sanitized Errors
                </h2>
                <p className="text-xs text-zinc-500 dark:text-zinc-400">
                  Per-call latency, token usage, rate-limit events, and sanitized upstream errors.
                </p>
              </div>
              <div className="flex items-center gap-1 p-1 rounded-lg bg-zinc-100 dark:bg-[#171B22] text-xs">
                <button
                  type="button"
                  onClick={() => setRequestFilter('all')}
                  className={`px-3 py-1 rounded-md font-medium transition-colors cursor-pointer whitespace-nowrap ${
                    requestFilter === 'all'
                      ? 'bg-white dark:bg-[#0B0D10] text-zinc-950 dark:text-white shadow-xs'
                      : 'text-zinc-600 dark:text-zinc-400'
                  }`}
                >
                  All Requests
                </button>
                <button
                  type="button"
                  onClick={() => setRequestFilter('errors')}
                  className={`px-3 py-1 rounded-md font-medium transition-colors cursor-pointer whitespace-nowrap ${
                    requestFilter === 'errors'
                      ? 'bg-white dark:bg-[#0B0D10] text-zinc-950 dark:text-white shadow-xs'
                      : 'text-zinc-600 dark:text-zinc-400'
                  }`}
                >
                  Errors &amp; Rate Limits
                </button>
              </div>
            </div>

            {filteredRequests.length === 0 ? (
              <p className="text-xs text-zinc-500 dark:text-zinc-400 py-4">
                No provider requests recorded matching this filter yet.
              </p>
            ) : (
              <div className="overflow-x-auto border border-zinc-200/80 dark:border-[#272D36] rounded-xl">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-zinc-200/80 dark:border-[#272D36] bg-zinc-50/80 dark:bg-[#141820] text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
                      <th className="py-2 px-3">Time</th>
                      <th className="py-2 px-3">Provider / Model</th>
                      <th className="py-2 px-3">Context</th>
                      <th className="py-2 px-3 text-right">Latency</th>
                      <th className="py-2 px-3 text-right">Tokens</th>
                      <th className="py-2 px-3">Outcome</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-200/70 dark:divide-[#272D36]">
                    {filteredRequests.slice(0, 30).map((req) => (
                      <tr key={req.id}>
                        <td className="py-2.5 px-3 font-mono-dev text-[11px] text-zinc-500 tabular-nums whitespace-nowrap">
                          {new Date(req.timestamp).toLocaleTimeString()}
                        </td>
                        <td className="py-2.5 px-3">
                          <span className="font-medium text-zinc-900 dark:text-zinc-100">
                            {req.providerId}
                          </span>{' '}
                          <span className="font-mono-dev text-[11px] text-zinc-500">
                            · {req.model}
                          </span>
                        </td>
                        <td className="py-2.5 px-3 text-zinc-600 dark:text-zinc-300">
                          {req.agentRole ? `${req.agentRole} · ${req.endpoint}` : req.endpoint}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono-dev tabular-nums text-zinc-700 dark:text-zinc-300">
                          {req.latencyMs}ms
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono-dev tabular-nums text-zinc-700 dark:text-zinc-300">
                          {req.totalTokens ?? '—'}
                        </td>
                        <td className="py-2.5 px-3">
                          {req.ok ? (
                            <span className="text-emerald-600 dark:text-emerald-400 font-medium">
                              OK
                            </span>
                          ) : (
                            <span className="text-rose-600 dark:text-rose-400 font-medium">
                              {req.rateLimited ? 'Rate Limited · ' : ''}
                              {req.errorSummary || 'Failed'}
                            </span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {/* Multi-Agent Execution Logs */}
          <section className="rounded-2xl border border-zinc-200/90 dark:border-[#272D36] bg-white dark:bg-[#111419] p-5 sm:p-6 space-y-3">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <Activity className="w-4 h-4 text-sky-500" />
                <div>
                  <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                    Multi-Agent Scan Execution Logs
                  </h2>
                  <p className="text-xs text-zinc-500 dark:text-zinc-400">
                    Internal per-agent routing, model execution, and collaboration records.
                  </p>
                </div>
              </div>
              <span className="text-xs font-mono-dev text-zinc-500 tabular-nums">
                {diagnostics?.agentExecutionLogs.length ?? 0} scan(s)
              </span>
            </div>

            {!diagnostics || diagnostics.agentExecutionLogs.length === 0 ? (
              <p className="text-xs text-zinc-500 dark:text-zinc-400 py-4">
                No multi-agent code analysis scans have been logged yet in this session.
              </p>
            ) : (
              <div className="space-y-2.5">
                {diagnostics.agentExecutionLogs.slice(0, 15).map((log) => (
                  <div
                    key={log.scanId}
                    className="rounded-xl border border-zinc-200/80 dark:border-[#272D36] bg-zinc-50/60 dark:bg-[#141820] p-3.5 text-xs space-y-2"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="font-semibold text-zinc-900 dark:text-zinc-100 truncate">
                          {log.sourceLabel}
                        </span>
                        <span className="text-zinc-400" aria-hidden="true">
                          ·
                        </span>
                        <span className="font-mono-dev text-[11px] text-zinc-500 tabular-nums">
                          {log.filesScanned} files · {log.totalFindings} findings · {log.durationMs}ms
                        </span>
                      </div>
                      <span className="font-mono-dev text-[11px] text-zinc-500 tabular-nums">
                        {new Date(log.timestamp).toLocaleTimeString()} · Risk: {log.overallRisk}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-zinc-600 dark:text-zinc-300">
                      {log.agents.map((a) => (
                        <span key={a.agent} className="font-mono-dev">
                          {a.agent}: {a.status} ({a.provider}/{a.model}, {a.durationMs}ms,{' '}
                          {a.findingsCount} findings)
                        </span>
                      ))}
                      <span>
                        Cross-checks: {log.collaborationsCount} · Tokens: {log.totalTokens}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
};
