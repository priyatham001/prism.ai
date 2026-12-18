import React, { useState } from 'react';
import {
  AlertCircle,
  Check,
  KeyRound,
  Layers,
  Loader2,
  LogOut,
  Moon,
  Play,
  ShieldCheck,
  Sun,
  Trash2,
  UserPlus,
  Zap,
} from 'lucide-react';
import { VoiceSettingsSection } from './VoiceSettingsSection';
import { AdminDiagnosticsView } from '../admin/AdminDiagnosticsView';
import type {
  AuthUser,
  GroqModelId,
  GroqSettingsPublic,
  GroqTestResult,
  ManagedAiProviderId,
  ManagedProviderPublic,
  ThemeMode,
} from '../../types/contracts';
import { useTheme } from '../../contexts/ThemeContext';
import {
  clearAllHistory,
  fetchAdminProviders,
  fetchGroqSettings,
  testAdminProvider,
  testGroqConnection,
  updateAdminProvider,
  updateGroqSettings,
  updateSettings,
} from '../../services/workspaceService';

interface SettingsViewProps {
  user: AuthUser;
  isSuperAdmin?: boolean;
  signingOut: boolean;
  onUserUpdated: (user: AuthUser) => void;
  onHistoryCleared: () => void;
  onSignOut: () => void;
  onSwitchToAccountAuth: () => void;
  onReplayIntro?: () => void;
  onGroqSettingsChanged?: () => void;
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  user,
  isSuperAdmin = false,
  signingOut,
  onUserUpdated,
  onHistoryCleared,
  onSignOut,
  onSwitchToAccountAuth,
  onReplayIntro,
  onGroqSettingsChanged,
}) => {
  const { theme, setTheme } = useTheme();
  const [name, setName] = useState(user.name);
  const [savingName, setSavingName] = useState(false);
  const [nameSaved, setNameSaved] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [clearedMsg, setClearedMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // 7-Provider Pipeline State (Super Admin)
  const [managedProviders, setManagedProviders] = useState<ManagedProviderPublic[]>([]);
  const [providersLoading, setProvidersLoading] = useState(false);
  const [providerKeyInputs, setProviderKeyInputs] = useState<Record<string, string>>({});
  const [providerBusyId, setProviderBusyId] = useState<string | null>(null);
  const [providerNotice, setProviderNotice] = useState<string | null>(null);
  const [providerError, setProviderError] = useState<string | null>(null);

  // Groq Settings State
  const [groqSettings, setGroqSettings] = useState<GroqSettingsPublic | null>(null);
  const [groqLoading, setGroqLoading] = useState(true);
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

  React.useEffect(() => {
    let active = true;
    setGroqLoading(true);
    fetchGroqSettings()
      .then((s) => {
        if (!active) return;
        setGroqSettings(s);
        setGroqEnabled(s.enabled);
        setGroqModel(s.defaultModel);
        setGroqTemp(s.temperature);
        setGroqMaxTokens(s.maxTokens);
      })
      .catch(() => {
        // Non-fatal if Groq settings cannot be read
      })
      .finally(() => {
        if (active) setGroqLoading(false);
      });

    if (isSuperAdmin) {
      setProvidersLoading(true);
      fetchAdminProviders()
        .then((list) => {
          if (active) setManagedProviders(list);
        })
        .catch(() => {})
        .finally(() => {
          if (active) setProvidersLoading(false);
        });
    }
    return () => {
      active = false;
    };
  }, [isSuperAdmin, user.id]);

  const handleToggleManagedProvider = async (prov: ManagedProviderPublic) => {
    if (!isSuperAdmin || providerBusyId) return;
    setProviderBusyId(prov.id);
    setProviderError(null);
    setProviderNotice(null);
    try {
      const updated = await updateAdminProvider(prov.id, { enabled: !prov.enabled });
      setManagedProviders((prev) => prev.map((p) => (p.id === prov.id ? updated : p)));
      setProviderNotice(`${updated.name} ${updated.enabled ? 'enabled' : 'disabled'}.`);
      onGroqSettingsChanged?.();
    } catch (err) {
      setProviderError(err instanceof Error ? err.message : 'Unable to update provider.');
    } finally {
      setProviderBusyId(null);
    }
  };

  const handleSaveManagedKey = async (provId: ManagedAiProviderId) => {
    const key = (providerKeyInputs[provId] || '').trim();
    if (!isSuperAdmin || !key || providerBusyId) return;
    setProviderBusyId(provId);
    setProviderError(null);
    setProviderNotice(null);
    try {
      const updated = await updateAdminProvider(provId, { apiKey: key });
      setManagedProviders((prev) => prev.map((p) => (p.id === provId ? updated : p)));
      setProviderKeyInputs((prev) => ({ ...prev, [provId]: '' }));
      setProviderNotice(`${updated.name} API key saved securely.`);
      onGroqSettingsChanged?.();
    } catch (err) {
      setProviderError(err instanceof Error ? err.message : 'Unable to save provider key.');
    } finally {
      setProviderBusyId(null);
    }
  };

  const handleTestManaged = async (provId: ManagedAiProviderId) => {
    if (!isSuperAdmin || providerBusyId) return;
    setProviderBusyId(provId);
    setProviderError(null);
    setProviderNotice(null);
    try {
      const res = await testAdminProvider(provId);
      setManagedProviders(res.providers);
      if (res.result.ok) {
        setProviderNotice(
          `${res.result.name} (${res.result.model}) connected in ${res.result.latencyMs}ms.`,
        );
      } else {
        setProviderError(`${res.result.name} test failed: ${res.result.error || 'Error'}`);
      }
      onGroqSettingsChanged?.();
    } catch (err) {
      setProviderError(err instanceof Error ? err.message : 'Connection test failed.');
    } finally {
      setProviderBusyId(null);
    }
  };

  const handleSaveGroq = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isSuperAdmin || groqSaving) return;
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
      setGroqNotice('Groq AI settings saved securely.');
      onGroqSettingsChanged?.();
    } catch (err) {
      setGroqError(err instanceof Error ? err.message : 'Unable to save Groq AI settings.');
    } finally {
      setGroqSaving(false);
    }
  };

  const handleClearGroqKey = async () => {
    if (!isSuperAdmin || groqSaving) return;
    setGroqSaving(true);
    setGroqError(null);
    setGroqNotice(null);
    try {
      const updated = await updateGroqSettings({ clearApiKey: true });
      setGroqSettings(updated);
      setGroqApiKeyInput('');
      setGroqNotice('Stored Groq API key cleared.');
      onGroqSettingsChanged?.();
    } catch (err) {
      setGroqError(err instanceof Error ? err.message : 'Unable to clear stored key.');
    } finally {
      setGroqSaving(false);
    }
  };

  const handleTestGroq = async () => {
    if (!isSuperAdmin || groqTesting) return;
    setGroqTesting(true);
    setGroqError(null);
    setGroqNotice(null);
    setGroqTestResult(null);
    try {
      const res = await testGroqConnection(groqApiKeyInput.trim() || undefined);
      setGroqTestResult(res);
    } catch (err) {
      setGroqError(err instanceof Error ? err.message : 'Groq connection test failed.');
    } finally {
      setGroqTesting(false);
    }
  };

  const handleThemeSelect = async (next: ThemeMode) => {
    setTheme(next);
    setError(null);
    try {
      await updateSettings({ theme: next });
    } catch {
      // Theme still applies immediately locally
    }
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = name.trim();
    if (trimmed.length < 2 || savingName) return;
    setError(null);
    setSavingName(true);
    setNameSaved(false);
    try {
      const res = await updateSettings({ name: trimmed });
      onUserUpdated(res.user);
      setNameSaved(true);
      window.setTimeout(() => setNameSaved(false), 2000);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update display name.');
    } finally {
      setSavingName(false);
    }
  };

  const handleClearHistory = async () => {
    if (clearing) return;
    setClearing(true);
    setError(null);
    try {
      const count = await clearAllHistory();
      setConfirmClear(false);
      setClearedMsg(
        count > 0
          ? `Removed ${count} ${count === 1 ? 'conversation' : 'conversations'}.`
          : 'Your conversation history is already empty.',
      );
      onHistoryCleared();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to clear conversation history.');
    } finally {
      setClearing(false);
    }
  };

  return (
    <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-8 space-y-6">
      <div>
        <h1 className="font-display text-2xl font-semibold tracking-tight text-zinc-950 dark:text-white">
          Settings
        </h1>
        <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
          Manage your appearance, profile, and workspace history.
        </p>
      </div>

      {error && (
        <div
          role="alert"
          className="flex items-center gap-2 px-3.5 py-2.5 rounded-xl bg-rose-500/10 border border-rose-500/25 text-xs text-rose-700 dark:text-rose-200"
        >
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* Appearance & Intro Replay */}
      <section className="rounded-2xl border border-zinc-200/90 dark:border-[#272D36] bg-white dark:bg-[#111419] p-5 sm:p-6 space-y-4">
        <div>
          <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">Appearance</h2>
          <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
            Switch between Light and Dark themes for your PRISM AI workspace.
          </p>

          <div className="mt-4 grid grid-cols-2 gap-3 max-w-sm">
            <button
              type="button"
              onClick={() => handleThemeSelect('light')}
              className={`flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl border text-xs font-medium transition-colors cursor-pointer ${
                theme === 'light'
                  ? 'border-zinc-900 bg-zinc-900 text-white'
                  : 'border-zinc-200 dark:border-[#272D36] text-zinc-700 dark:text-zinc-300 hover:bg-zinc-50 dark:hover:bg-white/[0.05]'
              }`}
            >
              <Sun className="w-4 h-4" />
              <span>Light</span>
            </button>

            <button
              type="button"
              onClick={() => handleThemeSelect('dark')}
              className={`flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl border text-xs font-medium transition-colors cursor-pointer ${
                theme === 'dark'
                  ? 'border-zinc-100 bg-zinc-100 text-zinc-950'
                  : 'border-zinc-200 dark:border-[#272D36] text-zinc-700 dark:text-zinc-300 hover:bg-zinc-50 dark:hover:bg-white/[0.05]'
              }`}
            >
              <Moon className="w-4 h-4" />
              <span>Dark</span>
            </button>
          </div>
        </div>

        {onReplayIntro && (
          <div className="mt-4 pt-4 border-t border-zinc-100 dark:border-[#272D36] flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                PRISM AI Opening Showcase
              </h3>
              <p className="text-xs text-zinc-500 dark:text-zinc-400">
                Replay the opening prismatic intro sequence anytime.
              </p>
            </div>
            <button
              type="button"
              onClick={onReplayIntro}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-zinc-200 dark:border-[#272D36] hover:bg-zinc-100 dark:hover:bg-[#171B22] text-xs font-medium text-zinc-800 dark:text-zinc-100 transition-colors cursor-pointer"
            >
              <Play className="w-3.5 h-3.5" />
              <span>Experience the intro again</span>
            </button>
          </div>
        )}
      </section>

      {/* Voice Capabilities & Speech Settings */}
      <VoiceSettingsSection />

      {isSuperAdmin && <AdminDiagnosticsView />}

      {/* 7-Provider Silent Fallback Chain Management (Super Admin Only) */}
      {isSuperAdmin && (
      <>
      <section className="rounded-2xl border border-zinc-200/90 dark:border-[#272D36] bg-white dark:bg-[#111419] p-5 sm:p-6 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <Layers className="w-4 h-4 text-sky-500" />
              <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                7-Provider AI Pipeline (Gemini Primary + 6 Backups)
              </h2>
            </div>
            <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
              Silent failover order: Gemini → Groq → SambaNova → OpenRouter → Mistral → Cloudflare → NVIDIA (30s/provider, 90s cap).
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

        {!isSuperAdmin ? (
          <div className="rounded-xl border border-zinc-200/80 dark:border-[#2A2E37] bg-zinc-50 dark:bg-[#1A1D23] p-4 space-y-1 text-xs">
            <div className="flex items-center gap-1.5 font-medium text-zinc-800 dark:text-zinc-200">
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-500" />
              <span>Managed by Super Admin (Priyatham)</span>
            </div>
            <p className="text-zinc-500 dark:text-zinc-400">
              All API keys remain encrypted on the server and are never exposed in frontend code.
            </p>
          </div>
        ) : providersLoading ? (
          <div className="flex items-center gap-2 text-xs text-zinc-500">
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
            <span>Loading 7 AI providers...</span>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {managedProviders.map((prov) => {
              const busy = providerBusyId === prov.id;
              return (
                <div
                  key={prov.id}
                  className="rounded-xl border border-zinc-200 dark:border-[#2A2E37] bg-zinc-50/70 dark:bg-[#1A1D23] p-3.5 space-y-2.5 text-xs"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="font-semibold text-zinc-900 dark:text-white truncate">
                          {prov.name}
                        </span>
                        <span className="px-1.5 py-0.5 rounded bg-white dark:bg-[#0B0D10] border border-zinc-200 dark:border-[#2A2E37] text-[10px] font-medium text-zinc-600 dark:text-zinc-300">
                          {prov.roleLabel}
                        </span>
                      </div>
                      <p className="text-[11px] font-mono-dev text-zinc-500 dark:text-zinc-400 truncate mt-0.5">
                        {prov.model}
                      </p>
                    </div>

                    <button
                      type="button"
                      role="switch"
                      aria-checked={prov.enabled}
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
                  </div>

                  <div className="flex items-center justify-between text-[11px]">
                    <span
                      className={`font-medium ${
                        prov.status === 'connected' || prov.status === 'ready'
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : prov.status === 'failed'
                            ? 'text-rose-500'
                            : 'text-zinc-400'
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
                              : 'Key Not Configured'}
                    </span>
                    {prov.maskedKey && (
                      <span className="font-mono-dev text-zinc-400">{prov.maskedKey}</span>
                    )}
                  </div>

                  <div className="flex items-center gap-1.5">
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
                      placeholder={`${prov.envVar} override...`}
                      className="flex-1 min-w-0 px-2.5 py-1.5 rounded-lg border border-zinc-200 dark:border-[#2A2E37] bg-white dark:bg-[#0B0D10] text-[11px] font-mono-dev text-zinc-900 dark:text-zinc-100 focus:outline-none"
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
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleTestManaged(prov.id)}
                      className="px-2.5 py-1.5 rounded-lg border border-zinc-200 dark:border-[#2A2E37] bg-white dark:bg-[#0B0D10] text-[11px] font-medium text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-[#22262E] cursor-pointer disabled:opacity-50 shrink-0"
                    >
                      {busy ? 'Testing...' : 'Test'}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Groq High-Speed AI Configuration */}
      <section className="rounded-2xl border border-zinc-200/90 dark:border-[#272D36] bg-white dark:bg-[#111419] p-5 sm:p-6 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <Zap className="w-4 h-4 text-amber-500" />
              <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                Groq AI Configuration (Free Fast Tier)
              </h2>
            </div>
            <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
              High-speed Llama 3.3, Llama 3.1, Mixtral & Gemma2 inference with automatic rate-limit fallback.
            </p>
          </div>
          {groqSettings && (
            <span
              className={`px-2.5 py-1 rounded-lg text-[11px] font-medium ${
                groqSettings.enabled && groqSettings.configured
                  ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                  : 'bg-zinc-100 dark:bg-white/[0.07] text-zinc-600 dark:text-zinc-300'
              }`}
            >
              {!groqSettings.enabled
                ? 'Disabled'
                : groqSettings.configured
                  ? 'Configured & Ready'
                  : 'Key Not Configured'}
            </span>
          )}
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

        {groqLoading ? (
          <div className="flex items-center gap-2 text-xs text-zinc-500">
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
            <span>Loading Groq settings...</span>
          </div>
        ) : !isSuperAdmin ? (
          <div className="rounded-xl border border-zinc-200/80 dark:border-white/[0.07] bg-zinc-50 dark:bg-white/[0.03] p-4 space-y-1.5 text-xs">
            <div className="flex items-center gap-1.5 font-medium text-zinc-800 dark:text-zinc-200">
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-500" />
              <span>Managed by Super Admin (Priyatham)</span>
            </div>
            <p className="text-zinc-600 dark:text-zinc-400">
              Status:{' '}
              {groqSettings?.enabled
                ? groqSettings.configured
                  ? `Enabled · Default model ${groqSettings.defaultModel} · Limit ${groqSettings.rateLimitPerMin} req/min`
                  : 'Groq API Key not configured. Ask Priyatham to configure Groq AI.'
                : 'Disabled by Super Admin. Ask Priyatham to enable Groq AI.'}
            </p>
          </div>
        ) : (
          <form onSubmit={handleSaveGroq} className="space-y-4">
            <div className="flex items-center justify-between gap-3 rounded-xl border border-zinc-200/80 dark:border-white/[0.07] bg-zinc-50/70 dark:bg-white/[0.02] px-3.5 py-2.5">
              <div>
                <p className="text-xs font-medium text-zinc-900 dark:text-zinc-100">
                  Enable Groq AI Provider
                </p>
                <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                  Allow team members to select Groq in the AI Studio chat panel (30 req/min per member).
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
                htmlFor="groq-api-key-input"
                className="flex items-center justify-between text-xs font-medium text-zinc-700 dark:text-zinc-300"
              >
                <span className="inline-flex items-center gap-1.5">
                  <KeyRound className="w-3.5 h-3.5" />
                  <span>GROQ_API_KEY (Encrypted Server-Side)</span>
                </span>
                {groqSettings?.maskedKey && (
                  <span className="font-mono-dev text-[11px] text-zinc-500">
                    Active ({groqSettings.keySource}): {groqSettings.maskedKey}
                  </span>
                )}
              </label>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  id="groq-api-key-input"
                  type="password"
                  autoComplete="off"
                  value={groqApiKeyInput}
                  onChange={(e) => setGroqApiKeyInput(e.target.value)}
                  placeholder={
                    groqSettings?.hasStoredKey
                      ? 'Enter a new gsk_... key to replace stored key'
                      : 'gsk_...'
                  }
                  className="flex-1 min-w-[220px] min-h-[40px] px-3 py-2 rounded-xl border border-zinc-200 dark:border-white/[0.12] bg-zinc-50 dark:bg-[#0B0D10] text-sm font-mono-dev text-zinc-900 dark:text-zinc-100 focus:outline-none focus:border-zinc-400"
                />
                {groqSettings?.hasStoredKey && (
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
                  htmlFor="groq-model-select"
                  className="block text-xs font-medium text-zinc-700 dark:text-zinc-300 mb-1"
                >
                  Default Model
                </label>
                <select
                  id="groq-model-select"
                  value={groqModel}
                  onChange={(e) => setGroqModel(e.target.value as GroqModelId)}
                  className="w-full min-h-[40px] px-3 rounded-xl border border-zinc-200 dark:border-white/[0.12] bg-zinc-50 dark:bg-[#0B0D10] text-xs text-zinc-900 dark:text-zinc-100 focus:outline-none cursor-pointer"
                >
                  {(groqSettings?.availableModels || []).map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.label} ({m.id})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label
                  htmlFor="groq-temp-slider"
                  className="flex items-center justify-between text-xs font-medium text-zinc-700 dark:text-zinc-300 mb-1"
                >
                  <span>Temperature</span>
                  <span className="font-mono-dev text-[11px]">{groqTemp.toFixed(2)}</span>
                </label>
                <input
                  id="groq-temp-slider"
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
                  htmlFor="groq-max-tokens"
                  className="block text-xs font-medium text-zinc-700 dark:text-zinc-300 mb-1"
                >
                  Max Tokens
                </label>
                <input
                  id="groq-max-tokens"
                  type="number"
                  min={64}
                  max={8192}
                  step={64}
                  value={groqMaxTokens}
                  onChange={(e) => setGroqMaxTokens(Number(e.target.value) || 2048)}
                  className="w-full min-h-[40px] px-3 rounded-xl border border-zinc-200 dark:border-white/[0.12] bg-zinc-50 dark:bg-[#0B0D10] text-xs text-zinc-900 dark:text-zinc-100 focus:outline-none"
                />
              </div>
            </div>

            {groqTestResult && (
              <div className="rounded-xl border border-emerald-500/25 bg-emerald-500/10 p-3 text-xs text-emerald-800 dark:text-emerald-200 space-y-1">
                <p className="font-medium">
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
                className="inline-flex items-center gap-1.5 px-4 min-h-[40px] rounded-xl bg-zinc-900 hover:bg-zinc-800 dark:bg-zinc-100 dark:hover:bg-white text-white dark:text-zinc-950 text-xs font-medium transition-colors cursor-pointer disabled:opacity-50"
              >
                {groqSaving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>{groqSaving ? 'Saving...' : 'Save Groq Settings'}</span>
              </button>

              <button
                type="button"
                onClick={() => void handleTestGroq()}
                disabled={groqTesting}
                className="inline-flex items-center gap-1.5 px-4 min-h-[40px] rounded-xl border border-zinc-200 dark:border-white/[0.12] hover:bg-zinc-100 dark:hover:bg-white/[0.06] text-xs font-medium text-zinc-800 dark:text-zinc-100 transition-colors cursor-pointer disabled:opacity-50"
              >
                {groqTesting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>{groqTesting ? 'Testing...' : 'Test Connection'}</span>
              </button>
            </div>
          </form>
        )}
      </section>
      </>
      )}

      {/* Account / Guest Profile */}

      {/* Account / Guest Profile */}
      <section className="rounded-2xl border border-zinc-200/90 dark:border-[#272D36] bg-white dark:bg-[#111419] p-5 sm:p-6 space-y-4">
        <div>
          <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">Account</h2>
          <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
            {user.isGuest
              ? 'You are currently exploring PRISM AI in a Guest session.'
              : `Signed in via ${user.providers.join(', ')} · ${user.email}`}
          </p>
        </div>

        {user.isGuest ? (
          <div className="pt-1 flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={onSwitchToAccountAuth}
              className="inline-flex items-center gap-2 px-4 py-2 min-h-[40px] rounded-xl bg-zinc-900 hover:bg-zinc-800 dark:bg-zinc-100 dark:hover:bg-white text-white dark:text-zinc-950 text-xs font-medium transition-colors cursor-pointer"
            >
              <UserPlus className="w-4 h-4" />
              <span>Sign In or Create Account</span>
            </button>
          </div>
        ) : (
          <form onSubmit={handleSaveProfile} className="space-y-3 max-w-md">
            <div>
              <label
                htmlFor="settings-display-name"
                className="block text-xs font-medium text-zinc-700 dark:text-zinc-300 mb-1.5"
              >
                Display name
              </label>
              <div className="flex items-center gap-2">
                <input
                  id="settings-display-name"
                  type="text"
                  minLength={2}
                  maxLength={80}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="flex-1 min-h-[40px] px-3 py-2 rounded-xl border border-zinc-200 dark:border-white/[0.12] bg-zinc-50 dark:bg-[#0B0D10] text-sm text-zinc-900 dark:text-zinc-100 focus:outline-none focus:border-zinc-400 dark:focus:border-white/30"
                />
                <button
                  type="submit"
                  disabled={savingName || name.trim().length < 2 || name.trim() === user.name}
                  className="inline-flex items-center gap-1.5 px-4 min-h-[40px] rounded-xl bg-zinc-900 hover:bg-zinc-800 dark:bg-zinc-100 dark:hover:bg-white text-white dark:text-zinc-950 text-xs font-medium transition-colors cursor-pointer disabled:opacity-45"
                >
                  {savingName ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : nameSaved ? (
                    <Check className="w-3.5 h-3.5 text-emerald-500" />
                  ) : null}
                  <span>{nameSaved ? 'Saved' : 'Update'}</span>
                </button>
              </div>
            </div>
          </form>
        )}
      </section>

      {/* History & Session Controls */}
      <section className="rounded-2xl border border-zinc-200/90 dark:border-[#272D36] bg-white dark:bg-[#111419] p-5 sm:p-6 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              Clear Conversation History
            </h2>
            <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
              Permanently remove all past chats from your workspace. Saved items remain intact.
            </p>
            {clearedMsg && (
              <p className="mt-1.5 text-xs text-emerald-600 dark:text-emerald-400">{clearedMsg}</p>
            )}
          </div>

          {confirmClear ? (
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={handleClearHistory}
                disabled={clearing}
                className="px-3 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-medium cursor-pointer disabled:opacity-50"
              >
                {clearing ? 'Clearing...' : 'Yes, clear all'}
              </button>
              <button
                type="button"
                onClick={() => setConfirmClear(false)}
                className="px-3 py-2 rounded-xl border border-zinc-200 dark:border-white/[0.1] text-xs font-medium text-zinc-700 dark:text-zinc-300 cursor-pointer"
              >
                Cancel
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => {
                setClearedMsg(null);
                setConfirmClear(true);
              }}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-zinc-200 dark:border-white/[0.1] hover:border-rose-500/40 hover:text-rose-600 dark:hover:text-rose-400 text-xs font-medium text-zinc-700 dark:text-zinc-200 transition-colors cursor-pointer self-start sm:self-auto"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>Clear History</span>
            </button>
          )}
        </div>

        <div className="pt-4 border-t border-zinc-100 dark:border-white/[0.06] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">Session</h2>
            <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
              End your current {user.isGuest ? 'guest' : 'signed-in'} session on this browser.
            </p>
          </div>
          <button
            type="button"
            onClick={onSignOut}
            disabled={signingOut}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl border border-zinc-200 dark:border-white/[0.12] hover:bg-zinc-100 dark:hover:bg-white/[0.06] text-xs font-medium text-zinc-800 dark:text-zinc-100 transition-colors cursor-pointer disabled:opacity-50 self-start sm:self-auto"
          >
            {signingOut ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <LogOut className="w-3.5 h-3.5" />
            )}
            <span>{signingOut ? 'Signing out...' : 'Sign Out'}</span>
          </button>
        </div>
      </section>
    </div>
  );
};
