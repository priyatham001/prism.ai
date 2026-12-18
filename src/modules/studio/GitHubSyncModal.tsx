import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Check,
  CheckCircle2,
  ExternalLink,
  FileDiff,
  GitBranch,
  GitCommitHorizontal,
  Github,
  History,
  Loader2,
  RefreshCw,
  X,
} from 'lucide-react';
import type {
  CodeProjectFile,
  GitHubChangedFileDiff,
  GitHubImportMetadata,
  GitHubSyncStatusResponse,
} from '../../types/contracts';
import { checkGitHubSyncStatus, streamGitHubImport } from '../../services/workspaceService';

interface GitHubSyncModalProps {
  open: boolean;
  metadata: GitHubImportMetadata | null;
  localFiles: CodeProjectFile[];
  dirtyPaths: string[];
  onClose: () => void;
  onApplySyncUpdates: (params: {
    latestCommitSha: string;
    changedFiles: GitHubChangedFileDiff[];
    decisions: Record<string, 'keep_local' | 'accept_github'>;
  }) => void;
  onBranchSwitched: (files: CodeProjectFile[], metadata: GitHubImportMetadata) => void;
}

function formatDateTime(iso?: string): string {
  if (!iso) return 'Unknown';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString();
}

export const GitHubSyncModal: React.FC<GitHubSyncModalProps> = ({
  open,
  metadata,
  localFiles,
  dirtyPaths,
  onClose,
  onApplySyncUpdates,
  onBranchSwitched,
}) => {
  const [loading, setLoading] = useState(false);
  const [switchingBranch, setSwitchingBranch] = useState(false);
  const [switchProgressLabel, setSwitchProgressLabel] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [syncData, setSyncData] = useState<GitHubSyncStatusResponse | null>(null);
  const [targetBranch, setTargetBranch] = useState(metadata?.branch || '');
  const [decisions, setDecisions] = useState<Record<string, 'keep_local' | 'accept_github'>>({});
  const [expandedDiffPath, setExpandedDiffPath] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<'sync' | 'commits' | 'excluded'>('sync');
  const [confirmDiscardSwitch, setConfirmDiscardSwitch] = useState(false);

  const dirtySet = new Set(dirtyPaths);

  const loadSync = useCallback(async () => {
    if (!metadata) return;
    setLoading(true);
    setError(null);
    try {
      const res = await checkGitHubSyncStatus({
        owner: metadata.owner,
        repo: metadata.repo,
        branch: metadata.branch,
        importedCommitSha: metadata.lastSyncedCommitSha || metadata.importedCommitSha,
      });
      setSyncData(res);
      setTargetBranch(res.branch);

      const initialDecisions: Record<string, 'keep_local' | 'accept_github'> = {};
      for (const cf of res.changedFiles) {
        initialDecisions[cf.path] = dirtySet.has(cf.path) ? 'keep_local' : 'accept_github';
      }
      setDecisions(initialDecisions);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to check GitHub sync status.');
    } finally {
      setLoading(false);
    }
  }, [metadata]);

  useEffect(() => {
    if (!open || !metadata) return;
    setTargetBranch(metadata.branch);
    setConfirmDiscardSwitch(false);
    setActiveTab('sync');
    void loadSync();
  }, [open, metadata?.owner, metadata?.repo, metadata?.branch, loadSync]);

  const handleSwitchOrReimportBranch = async (branchName: string) => {
    if (!metadata || switchingBranch) return;
    if (dirtyPaths.length > 0 && !confirmDiscardSwitch) {
      setConfirmDiscardSwitch(true);
      return;
    }

    setConfirmDiscardSwitch(false);
    setSwitchingBranch(true);
    setError(null);
    setSwitchProgressLabel(`Switching to ${branchName}...`);
    try {
      const res = await streamGitHubImport({
        owner: metadata.owner,
        repo: metadata.repo,
        branch: branchName,
        onProgress: (evt) => {
          setSwitchProgressLabel(`${evt.label}${evt.detail ? ` — ${evt.detail}` : ''}`);
        },
      });
      onBranchSwitched(res.files, res.metadata);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to switch branch from GitHub.');
    } finally {
      setSwitchingBranch(false);
      setSwitchProgressLabel('');
    }
  };

  if (!open || !metadata) return null;

  const conflictsCount =
    syncData?.changedFiles.filter((f) => dirtySet.has(f.path)).length ?? 0;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/65 backdrop-blur-sm flex items-center justify-center p-3 sm:p-5"
      onClick={() => {
        if (!switchingBranch) onClose();
      }}
    >
      <div
        className="w-full max-w-4xl max-h-[88vh] flex flex-col rounded-2xl border border-zinc-200 dark:border-[#272D36] bg-white dark:bg-[#111419] shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5 border-b border-zinc-200 dark:border-[#272D36] bg-zinc-50/70 dark:bg-[#0D1014]">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-zinc-900 dark:bg-white text-white dark:text-zinc-950 flex items-center justify-center shrink-0">
              <Github className="w-4.5 h-4.5" />
            </div>
            <div className="min-w-0">
              <h2 className="text-sm font-semibold text-zinc-950 dark:text-white truncate">
                {metadata.owner}/{metadata.repo} · Git Sync & Branch Control
              </h2>
              <p className="text-[11px] text-zinc-500 dark:text-zinc-400 truncate">
                Branch: <span className="font-mono-dev">{metadata.branch}</span>
                {metadata.lastSyncedCommitSha || metadata.importedCommitSha
                  ? ` · Commit ${(metadata.lastSyncedCommitSha || metadata.importedCommitSha || '').slice(0, 7)}`
                  : ''}
                {metadata.importedAt ? ` · Imported ${formatDateTime(metadata.importedAt)}` : ''}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={loading || switchingBranch}
              onClick={() => void loadSync()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-zinc-200 dark:border-[#272D36] text-xs font-medium text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-white/[0.06] cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>Fetch Latest</span>
            </button>
            <button
              type="button"
              disabled={switchingBranch}
              onClick={onClose}
              aria-label="Close sync modal"
              className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-900 dark:hover:text-white cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Sub-tabs */}
        <div className="flex items-center justify-between gap-2 px-5 py-2 border-b border-zinc-200 dark:border-[#272D36] bg-zinc-50/40 dark:bg-[#0B0D10]">
          <div className="flex items-center gap-1 text-xs">
            <button
              type="button"
              onClick={() => setActiveTab('sync')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-medium cursor-pointer ${
                activeTab === 'sync'
                  ? 'bg-zinc-900 dark:bg-white text-white dark:text-zinc-950'
                  : 'text-zinc-500 hover:text-zinc-900 dark:hover:text-white'
              }`}
            >
              <FileDiff className="w-3.5 h-3.5" />
              <span>Sync & Compare</span>
              {syncData && !syncData.upToDate && (
                <span className="px-1.5 py-0.2 rounded bg-amber-500/20 text-amber-600 dark:text-amber-300 text-[10px]">
                  {syncData.changedFiles.length}
                </span>
              )}
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('commits')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-medium cursor-pointer ${
                activeTab === 'commits'
                  ? 'bg-zinc-900 dark:bg-white text-white dark:text-zinc-950'
                  : 'text-zinc-500 hover:text-zinc-900 dark:hover:text-white'
              }`}
            >
              <History className="w-3.5 h-3.5" />
              <span>Commit History</span>
            </button>
            {(metadata.skippedFiles?.length || metadata.fileErrors?.length) ? (
              <button
                type="button"
                onClick={() => setActiveTab('excluded')}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-medium cursor-pointer ${
                  activeTab === 'excluded'
                    ? 'bg-zinc-900 dark:bg-white text-white dark:text-zinc-950'
                    : 'text-zinc-500 hover:text-zinc-900 dark:hover:text-white'
                }`}
              >
                <AlertTriangle className="w-3.5 h-3.5" />
                <span>Excluded ({metadata.skippedFiles?.length || 0})</span>
              </button>
            ) : null}
          </div>

          {metadata.sourceUrl && (
            <a
              href={metadata.sourceUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 text-[11px] text-zinc-500 hover:text-zinc-900 dark:hover:text-white"
            >
              <span>Open on GitHub</span>
              <ExternalLink className="w-3 h-3" />
            </a>
          )}
        </div>

        {/* Body */}
        <div className="flex-1 min-h-0 overflow-y-auto p-5 space-y-4">
          {error && (
            <div className="flex items-start gap-2 rounded-xl border border-rose-500/25 bg-rose-500/10 p-3 text-xs text-rose-700 dark:text-rose-200">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          {switchingBranch && (
            <div className="flex items-center gap-2.5 rounded-xl border border-sky-500/25 bg-sky-500/10 p-3 text-xs text-sky-700 dark:text-sky-200">
              <Loader2 className="w-4 h-4 animate-spin shrink-0" />
              <span>{switchProgressLabel || 'Refreshing repository from GitHub...'}</span>
            </div>
          )}

          {activeTab === 'sync' ? (
            <>
              {/* Branch Switcher Bar */}
              <div className="rounded-xl border border-zinc-200 dark:border-[#272D36] bg-zinc-50/70 dark:bg-[#0D1014] p-3.5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2 text-xs">
                    <GitBranch className="w-4 h-4 text-zinc-500" />
                    <span className="font-medium text-zinc-900 dark:text-white">Active Branch:</span>
                    <select
                      value={targetBranch}
                      onChange={(e) => {
                        setTargetBranch(e.target.value);
                        setConfirmDiscardSwitch(false);
                      }}
                      disabled={switchingBranch || loading}
                      className="h-8 px-2.5 rounded-lg border border-zinc-200 dark:border-[#272D36] bg-white dark:bg-[#111419] text-xs font-medium text-zinc-900 dark:text-zinc-100 cursor-pointer"
                    >
                      {(syncData?.availableBranches.length
                        ? syncData.availableBranches
                        : [{ name: metadata.branch, protected: false, commitSha: '' }]
                      ).map((b) => (
                        <option key={b.name} value={b.name}>
                          {b.name}
                          {b.name === metadata.defaultBranch ? ' (default)' : ''}
                        </option>
                      ))}
                    </select>
                  </div>

                  <button
                    type="button"
                    disabled={switchingBranch || loading || !targetBranch}
                    onClick={() => void handleSwitchOrReimportBranch(targetBranch)}
                    className="px-3 h-8 rounded-lg border border-zinc-200 dark:border-[#272D36] bg-white dark:bg-[#111419] hover:bg-zinc-100 dark:hover:bg-white/[0.06] text-xs font-medium text-zinc-800 dark:text-zinc-100 cursor-pointer disabled:opacity-45"
                  >
                    {targetBranch !== metadata.branch
                      ? `Switch to ${targetBranch}`
                      : 'Re-import Clean Copy'}
                  </button>
                </div>

                {confirmDiscardSwitch && (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-200">
                    <span>
                      You have {dirtyPaths.length} unsaved local edit(s). Switching or re-importing will replace them.
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setConfirmDiscardSwitch(false)}
                        className="px-2.5 py-1 rounded border border-zinc-300 dark:border-[#272D36] bg-white dark:bg-[#111419] text-[11px] font-medium cursor-pointer"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleSwitchOrReimportBranch(targetBranch)}
                        className="px-2.5 py-1 rounded bg-amber-600 text-white text-[11px] font-medium cursor-pointer"
                      >
                        Proceed Anyway
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {/* Remote Sync Status */}
              {loading && !syncData ? (
                <div className="flex items-center justify-center py-10 gap-2 text-xs text-zinc-500">
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Comparing local workspace with GitHub...</span>
                </div>
              ) : syncData ? (
                syncData.upToDate ? (
                  <div className="rounded-xl border border-emerald-500/25 bg-emerald-500/10 p-4 flex items-start justify-between gap-3">
                    <div className="flex items-start gap-2.5">
                      <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0 mt-0.5" />
                      <div className="text-xs">
                        <p className="font-semibold text-emerald-800 dark:text-emerald-200">
                          Workspace matches GitHub ({syncData.latestCommit?.shortSha})
                        </p>
                        <p className="mt-0.5 text-emerald-700/80 dark:text-emerald-300/80">
                          {dirtyPaths.length > 0
                            ? `No new remote commits. You have ${dirtyPaths.length} unsaved local file edit(s) preserved in PRISM AI.`
                            : 'No remote changes since your last import/sync.'}
                        </p>
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="space-y-3">
                    <div className="rounded-xl border border-amber-500/25 bg-amber-500/10 p-3.5 flex flex-wrap items-center justify-between gap-2">
                      <div className="text-xs text-amber-800 dark:text-amber-200">
                        <p className="font-semibold">
                          {syncData.aheadByRemote} new commit(s) available on {syncData.branch} (
                          {syncData.latestCommitSha.slice(0, 7)})
                        </p>
                        <p className="mt-0.5 opacity-90">
                          {conflictsCount > 0
                            ? `${conflictsCount} changed file(s) also have local edits. Choose Keep Local or Accept GitHub below.`
                            : `${syncData.changedFiles.length} changed file(s) ready to sync cleanly.`}
                        </p>
                      </div>
                      {syncData.compareUrl && (
                        <a
                          href={syncData.compareUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-800 dark:text-amber-200 hover:underline"
                        >
                          <span>View Compare on GitHub</span>
                          <ExternalLink className="w-3 h-3" />
                        </a>
                      )}
                    </div>

                    {/* Changed Files & Conflict Resolution */}
                    <div className="rounded-xl border border-zinc-200 dark:border-[#272D36] divide-y divide-zinc-200/80 dark:divide-[#272D36]">
                      {syncData.changedFiles.map((cf) => {
                        const isConflict = dirtySet.has(cf.path);
                        const choice = decisions[cf.path] || (isConflict ? 'keep_local' : 'accept_github');
                        const localFile = localFiles.find((f) => f.path === cf.path);
                        const isExpanded = expandedDiffPath === cf.path;

                        return (
                          <div key={cf.path} className="p-3 space-y-2.5 text-xs">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex items-center gap-2 min-w-0">
                                <span
                                  className={`px-1.5 py-0.5 rounded text-[10px] font-semibold uppercase ${
                                    cf.status === 'added'
                                      ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-300'
                                      : cf.status === 'removed'
                                        ? 'bg-rose-500/15 text-rose-600 dark:text-rose-300'
                                        : 'bg-sky-500/15 text-sky-600 dark:text-sky-300'
                                  }`}
                                >
                                  {cf.status}
                                </span>
                                <span className="font-mono-dev text-zinc-900 dark:text-zinc-100 truncate">
                                  {cf.path}
                                </span>
                                {isConflict && (
                                  <span className="px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-700 dark:text-amber-300 text-[10px] font-semibold">
                                    Local Edit Conflict
                                  </span>
                                )}
                                <span className="text-[11px] text-zinc-400">
                                  +{cf.additions} / -{cf.deletions}
                                </span>
                              </div>

                              <div className="flex items-center gap-1.5">
                                {cf.patch && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setExpandedDiffPath(isExpanded ? null : cf.path)
                                    }
                                    className="px-2 py-1 rounded-lg border border-zinc-200 dark:border-[#272D36] text-[11px] text-zinc-600 dark:text-zinc-300 cursor-pointer"
                                  >
                                    {isExpanded ? 'Hide Diff' : 'Compare Diff'}
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() =>
                                    setDecisions((prev) => ({
                                      ...prev,
                                      [cf.path]: 'keep_local',
                                    }))
                                  }
                                  className={`px-2 py-1 rounded-lg text-[11px] font-medium cursor-pointer ${
                                    choice === 'keep_local'
                                      ? 'bg-zinc-900 dark:bg-white text-white dark:text-zinc-950'
                                      : 'border border-zinc-200 dark:border-[#272D36] text-zinc-500'
                                  }`}
                                >
                                  Keep Local
                                </button>
                                <button
                                  type="button"
                                  disabled={cf.binaryOrTooLarge}
                                  onClick={() =>
                                    setDecisions((prev) => ({
                                      ...prev,
                                      [cf.path]: 'accept_github',
                                    }))
                                  }
                                  className={`px-2 py-1 rounded-lg text-[11px] font-medium cursor-pointer disabled:opacity-40 ${
                                    choice === 'accept_github'
                                      ? 'bg-sky-600 text-white'
                                      : 'border border-zinc-200 dark:border-[#272D36] text-zinc-500'
                                  }`}
                                >
                                  Accept GitHub
                                </button>
                              </div>
                            </div>

                            {isExpanded && (
                              <div className="rounded-lg border border-zinc-200 dark:border-[#272D36] bg-zinc-50 dark:bg-[#0B0D10] p-2.5 space-y-2">
                                {localFile && isConflict && (
                                  <p className="text-[11px] text-amber-600 dark:text-amber-300">
                                    Local file has {localFile.content.split('\n').length} lines (edited in PRISM AI).
                                  </p>
                                )}
                                <pre className="text-[11px] font-mono-dev overflow-x-auto max-h-56 text-zinc-700 dark:text-zinc-300 whitespace-pre">
                                  {cf.patch || 'No textual patch available.'}
                                </pre>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>

                    <div className="flex items-center justify-end gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => {
                          onApplySyncUpdates({
                            latestCommitSha: syncData.latestCommitSha,
                            changedFiles: syncData.changedFiles,
                            decisions,
                          });
                          onClose();
                        }}
                        className="inline-flex items-center gap-1.5 px-4 h-10 rounded-xl bg-zinc-900 dark:bg-white text-white dark:text-zinc-950 text-xs font-semibold cursor-pointer"
                      >
                        <Check className="w-3.5 h-3.5" />
                        <span>Apply GitHub Updates</span>
                      </button>
                    </div>
                  </div>
                )
              ) : null}
            </>
          ) : activeTab === 'commits' ? (
            <div className="space-y-2">
              {loading && !syncData ? (
                <div className="flex items-center justify-center py-8 gap-2 text-xs text-zinc-500">
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Loading commit history...</span>
                </div>
              ) : syncData?.recentCommits.length ? (
                syncData.recentCommits.map((commit) => (
                  <div
                    key={commit.sha}
                    className="flex items-start justify-between gap-3 rounded-xl border border-zinc-200 dark:border-[#272D36] bg-zinc-50/60 dark:bg-[#0D1014] px-3.5 py-2.5 text-xs"
                  >
                    <div className="min-w-0 space-y-1">
                      <p className="font-medium text-zinc-900 dark:text-zinc-100">
                        {commit.message}
                      </p>
                      <div className="flex flex-wrap items-center gap-2 text-[11px] text-zinc-500">
                        <span className="inline-flex items-center gap-1 font-mono-dev px-1.5 py-0.5 rounded bg-zinc-200/70 dark:bg-white/10 text-zinc-700 dark:text-zinc-300">
                          <GitCommitHorizontal className="w-3 h-3" />
                          <span>{commit.shortSha}</span>
                        </span>
                        <span>{commit.authorName}</span>
                        <span>·</span>
                        <span>{formatDateTime(commit.date)}</span>
                      </div>
                    </div>
                    <a
                      href={commit.htmlUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="text-zinc-400 hover:text-zinc-900 dark:hover:text-white shrink-0"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                    </a>
                  </div>
                ))
              ) : (
                <p className="text-xs text-zinc-500 text-center py-8">No commits available.</p>
              )}
            </div>
          ) : (
            <div className="space-y-3 text-xs">
              <p className="text-zinc-500 dark:text-zinc-400">
                Files listed below were excluded during repository import due to binary format, dependency cache directories, security rules, or workspace size caps.
              </p>
              <div className="rounded-xl border border-zinc-200 dark:border-[#272D36] divide-y divide-zinc-200/70 dark:divide-[#272D36] max-h-80 overflow-y-auto">
                {(metadata.skippedFiles || []).map((item) => (
                  <div key={item.path} className="flex items-center justify-between gap-3 px-3 py-2">
                    <span className="font-mono-dev text-zinc-800 dark:text-zinc-200 truncate">
                      {item.path}
                    </span>
                    <span className="text-[11px] text-zinc-500 shrink-0">{item.reason}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
