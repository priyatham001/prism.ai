import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  Clock,
  Download,
  History,
  Loader2,
  Search,
  ShieldAlert,
  Zap,
} from 'lucide-react';
import type {
  TeamDocOrigin,
  TeamMemberIdentity,
  TeamMemberKey,
  TeamPromptArchiveRecord,
} from '../../types/contracts';
import {
  exportTeamPrompts,
  fetchTeamPrompts,
  formatRelativeDate,
} from '../../services/workspaceService';

interface PromptArchiveViewProps {
  mode: 'my_prompts' | 'complete_archive';
  identity: TeamMemberIdentity;
}

const STATUS_STYLE: Record<string, string> = {
  Completed: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300',
  Processing: 'bg-sky-500/15 text-sky-700 dark:text-sky-300',
  Submitted: 'bg-zinc-100 dark:bg-white/[0.08] text-zinc-600 dark:text-zinc-300',
  Failed: 'bg-rose-500/15 text-rose-700 dark:text-rose-300',
  Cancelled: 'bg-amber-500/15 text-amber-700 dark:text-amber-300',
};

export const PromptArchiveView: React.FC<PromptArchiveViewProps> = ({ mode, identity }) => {
  const [prompts, setPrompts] = useState<TeamPromptArchiveRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [exporting, setExporting] = useState<'json' | 'csv' | null>(null);

  const [memberFilter, setMemberFilter] = useState<TeamMemberKey | 'all'>(
    mode === 'complete_archive' ? 'all' : identity.memberKey || 'priyatham',
  );
  const [providerFilter, setProviderFilter] = useState<string>('');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [originFilter, setOriginFilter] = useState<TeamDocOrigin | 'all'>('all');
  const [searchQuery, setSearchQuery] = useState('');

  useEffect(() => {
    setMemberFilter(mode === 'complete_archive' ? 'all' : identity.memberKey || 'priyatham');
  }, [mode, identity.memberKey]);

  const loadPrompts = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const list = await fetchTeamPrompts({
        memberKey:
          mode === 'complete_archive'
            ? memberFilter === 'all'
              ? undefined
              : memberFilter
            : identity.memberKey || undefined,
        provider: providerFilter || undefined,
        executionStatus: statusFilter !== 'all' ? statusFilter : undefined,
        origin: originFilter !== 'all' ? originFilter : undefined,
        q: searchQuery.trim() || undefined,
      });
      setPrompts(list);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load prompt archive.');
    } finally {
      setLoading(false);
    }
  }, [
    identity.memberKey,
    memberFilter,
    mode,
    originFilter,
    providerFilter,
    searchQuery,
    statusFilter,
  ]);

  useEffect(() => {
    void loadPrompts();
  }, [loadPrompts]);

  const handleExport = async (format: 'json' | 'csv') => {
    setExporting(format);
    setError(null);
    try {
      await exportTeamPrompts(format, {
        memberKey:
          mode === 'complete_archive'
            ? memberFilter === 'all'
              ? undefined
              : memberFilter
            : identity.memberKey || undefined,
        provider: providerFilter || undefined,
        executionStatus: statusFilter !== 'all' ? statusFilter : undefined,
        q: searchQuery.trim() || undefined,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to export prompt archive.');
    } finally {
      setExporting(null);
    }
  };

  return (
    <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-8 space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight text-zinc-950 dark:text-white">
            {mode === 'complete_archive'
              ? 'Complete Team Prompt Archive'
              : `${identity.displayName || 'My'} Prompt Archive`}
          </h1>
          <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
            Real submitted prompts archived verbatim (secrets automatically redacted) into each member&apos;s{' '}
            <span className="font-mono-dev">Prompts/</span> folder.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={exporting !== null}
            onClick={() => void handleExport('json')}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-zinc-200 dark:border-white/[0.12] hover:bg-zinc-100 dark:hover:bg-white/[0.06] text-xs font-medium cursor-pointer disabled:opacity-50"
          >
            {exporting === 'json' ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Download className="w-3.5 h-3.5" />
            )}
            <span>Export JSON</span>
          </button>
          <button
            type="button"
            disabled={exporting !== null}
            onClick={() => void handleExport('csv')}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-zinc-200 dark:border-white/[0.12] hover:bg-zinc-100 dark:hover:bg-white/[0.06] text-xs font-medium cursor-pointer disabled:opacity-50"
          >
            {exporting === 'csv' ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Download className="w-3.5 h-3.5" />
            )}
            <span>Export CSV</span>
          </button>
        </div>
      </div>

      {error && (
        <div className="flex items-center gap-2 px-3.5 py-2.5 rounded-xl bg-rose-500/10 border border-rose-500/25 text-xs text-rose-700 dark:text-rose-200">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* Filter Bar */}
      <div className="flex flex-wrap items-center gap-2.5 rounded-2xl border border-zinc-200/90 dark:border-white/[0.08] bg-white dark:bg-[#111216] p-3 text-xs">
        <div className="flex-1 min-w-[200px] flex items-center gap-2 px-2.5 py-1.5 rounded-xl bg-zinc-50 dark:bg-[#09090b] border border-zinc-200 dark:border-white/[0.08]">
          <Search className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search prompts, responses, models..."
            className="w-full bg-transparent text-xs focus:outline-none"
          />
        </div>

        {mode === 'complete_archive' && identity.isSuperAdmin && (
          <select
            value={memberFilter}
            onChange={(e) => setMemberFilter(e.target.value as TeamMemberKey | 'all')}
            className="px-2.5 py-1.5 rounded-xl border border-zinc-200 dark:border-white/[0.1] bg-zinc-50 dark:bg-[#09090b] cursor-pointer"
          >
            <option value="all">All 4 Members</option>
            <option value="priyatham">Priyatham (P4)</option>
            <option value="sujith">Sujith (P1)</option>
            <option value="avinash">Avinash (P2)</option>
            <option value="vikas">Vikas (P3)</option>
          </select>
        )}

        {identity.isSuperAdmin && (
          <select
            value={providerFilter}
            onChange={(e) => setProviderFilter(e.target.value)}
            className="px-2.5 py-1.5 rounded-xl border border-zinc-200 dark:border-white/[0.1] bg-zinc-50 dark:bg-[#09090b] cursor-pointer"
          >
            <option value="">All providers</option>
            <option value="gemini">Gemini</option>
            <option value="groq">Groq</option>
            <option value="openrouter">OpenRouter</option>
            <option value="cloudflare">Cloudflare</option>
            <option value="all">All Providers Mode</option>
          </select>
        )}

        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="px-2.5 py-1.5 rounded-xl border border-zinc-200 dark:border-white/[0.1] bg-zinc-50 dark:bg-[#09090b] cursor-pointer"
        >
          <option value="all">All statuses</option>
          <option value="Completed">Completed</option>
          <option value="Processing">Processing</option>
          <option value="Failed">Failed</option>
          <option value="Cancelled">Cancelled</option>
        </select>

        <select
          value={originFilter}
          onChange={(e) => setOriginFilter(e.target.value as TeamDocOrigin | 'all')}
          className="px-2.5 py-1.5 rounded-xl border border-zinc-200 dark:border-white/[0.1] bg-zinc-50 dark:bg-[#09090b] cursor-pointer"
        >
          <option value="all">All origins</option>
          <option value="new">New</option>
          <option value="imported">Imported</option>
        </select>
      </div>

      {/* Prompt Entries */}
      {loading ? (
        <div className="flex items-center gap-2 text-xs text-zinc-500 py-8">
          <Loader2 className="w-4 h-4 animate-spin" />
          <span>Loading archived prompts...</span>
        </div>
      ) : prompts.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-zinc-200 dark:border-white/[0.12] p-8 text-center space-y-2">
          <History className="w-6 h-6 mx-auto text-zinc-400" />
          <p className="text-sm font-medium text-zinc-800 dark:text-zinc-200">
            No prompts archived yet
          </p>
          <p className="text-xs text-zinc-500">
            Submit any message in the PRISM AI workspace and it will automatically archive here.
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {prompts.map((p) => (
            <div
              key={p.id}
              className="rounded-2xl border border-zinc-200/90 dark:border-white/[0.08] bg-white dark:bg-[#111216] p-4 space-y-2.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span
                    className={`px-2 py-0.5 rounded font-medium ${
                      STATUS_STYLE[p.executionStatus] || STATUS_STYLE.Submitted
                    }`}
                  >
                    {p.executionStatus}
                  </span>
                  <span className="px-2 py-0.5 rounded bg-zinc-100 dark:bg-white/[0.08] font-medium text-zinc-700 dark:text-zinc-200">
                    {identity.isSuperAdmin
                      ? `${p.provider} · ${p.model}`
                      : 'PRISM Intelligence'}
                  </span>
                  {identity.isSuperAdmin && p.switchedFromModel && (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-amber-500/12 text-amber-700 dark:text-amber-300">
                      <Zap className="w-3 h-3" />
                      <span>Fallback from {p.switchedFromModel}</span>
                    </span>
                  )}
                  <span className="px-1.5 py-0.5 rounded bg-zinc-900 dark:bg-white text-white dark:text-zinc-950 font-medium">
                    {p.origin === 'imported' ? 'Imported' : 'New'}
                  </span>
                  {p.secretsRedactedCount > 0 && (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-rose-500/12 text-rose-700 dark:text-rose-300">
                      <ShieldAlert className="w-3 h-3" />
                      <span>{p.secretsRedactedCount} secret redacted</span>
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-2 text-zinc-500 tabular-nums">
                  {typeof p.durationMs === 'number' && <span>{(p.durationMs / 1000).toFixed(1)}s</span>}
                  {typeof p.tokensUsed === 'number' && p.tokensUsed > 0 && (
                    <span>{p.tokensUsed} tok</span>
                  )}
                  <span className="inline-flex items-center gap-1">
                    <Clock className="w-3 h-3" />
                    {formatRelativeDate(p.createdAt)}
                  </span>
                </div>
              </div>

              <p className="text-[11px] font-mono-dev text-zinc-500">
                {p.folderPath} · {p.userName}
                {p.taskId ? ` · Task: ${p.taskId}` : ''}
                {p.projectId ? ` · Project: ${p.projectId}` : ''}
              </p>

              <div className="rounded-xl bg-zinc-50 dark:bg-[#09090b] border border-zinc-200/70 dark:border-white/[0.06] p-3 text-xs text-zinc-900 dark:text-zinc-100 whitespace-pre-wrap">
                {p.promptText}
              </div>

              {p.responseExcerpt && (
                <p className="text-[11.5px] text-zinc-600 dark:text-zinc-400 line-clamp-3">
                  Reply excerpt: {p.responseExcerpt}
                </p>
              )}

              {p.errorMessage && (
                <p className="text-[11.5px] text-rose-600 dark:text-rose-400">
                  Error: {p.errorMessage}
                </p>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
