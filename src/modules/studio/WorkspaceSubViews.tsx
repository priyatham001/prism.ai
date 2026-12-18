import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertCircle,
  AlertTriangle,
  Ban,
  BookOpen,
  CheckCircle2,
  Code2,
  ExternalLink,
  FileCode2,
  GitBranch,
  GitCompare,
  GitPullRequest,
  Github,
  HelpCircle,
  Keyboard,
  Loader2,
  Mic,
  Play,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
  Unlink,
  X,
} from 'lucide-react';
import type {
  CodeProjectFile,
  CodeReviewHistoryEntry,
  GitHubConnectionStatus,
  GitHubImportMetadata,
} from '../../types/contracts';
import { openPendingOAuthPopup } from '../../auth/authClient';
import {
  WorkspaceApiError,
  disconnectGitHub,
  fetchGitHubConnection,
  getGitHubConnectUrl,
} from '../../services/workspaceService';
import { compareScanSnapshots } from './historyCompare';

interface AnalysisHistoryViewProps {
  reviews: CodeReviewHistoryEntry[];
  onLoadReview: (entry: CodeReviewHistoryEntry) => void;
  onDeleteReview: (scanId: string) => void;
  onRunNewScan: () => void;
}

export const AnalysisHistoryView: React.FC<AnalysisHistoryViewProps> = ({
  reviews,
  onLoadReview,
  onDeleteReview,
  onRunNewScan,
}) => {
  const [compareOpen, setCompareOpen] = useState(false);
  const [baselineScanId, setBaselineScanId] = useState<string>(reviews[1]?.scanId || reviews[0]?.scanId || '');
  const [targetScanId, setTargetScanId] = useState<string>(reviews[0]?.scanId || '');

  useEffect(() => {
    if (reviews.length >= 2) {
      setBaselineScanId((prev) =>
        reviews.some((r) => r.scanId === prev) ? prev : reviews[1].scanId,
      );
      setTargetScanId((prev) =>
        reviews.some((r) => r.scanId === prev) ? prev : reviews[0].scanId,
      );
    } else if (reviews.length === 1) {
      setBaselineScanId(reviews[0].scanId);
      setTargetScanId(reviews[0].scanId);
    }
  }, [reviews]);

  const comparison = useMemo(() => {
    if (!compareOpen || reviews.length < 2) return null;
    const base = reviews.find((r) => r.scanId === baselineScanId);
    const target = reviews.find((r) => r.scanId === targetScanId);
    if (!base || !target) return null;
    return compareScanSnapshots(base, target);
  }, [baselineScanId, compareOpen, reviews, targetScanId]);

  const statusTone = (status?: CodeReviewHistoryEntry['scanStatus']) => {
    if (status === 'cancelled') {
      return {
        label: 'Cancelled',
        className: 'border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300',
        Icon: Ban,
      };
    }
    if (status === 'failed') {
      return {
        label: 'Failed',
        className: 'border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300',
        Icon: AlertCircle,
      };
    }
    return {
      label: 'Completed',
      className: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
      Icon: CheckCircle2,
    };
  };

  return (
    <div className="h-full overflow-y-auto px-4 sm:px-6 lg:px-8 py-6 bg-transparent">
      <div className="max-w-5xl mx-auto space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="font-display text-lg font-semibold text-zinc-950 dark:text-[#F4F6F8]">
              Analysis History
            </h1>
            <p className="text-xs text-zinc-500 dark:text-[#9BA4B0] mt-0.5">
              Saved multi-agent scan snapshots with Coordinator triage, execution telemetry, and cross-scan comparison.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {reviews.length >= 2 && (
              <button
                type="button"
                data-testid="toggle-scan-compare-btn"
                onClick={() => setCompareOpen((v) => !v)}
                className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border text-xs font-medium cursor-pointer transition-colors ${
                  compareOpen
                    ? 'border-cyan-500/45 bg-cyan-500/12 text-cyan-700 dark:text-cyan-300'
                    : 'border-zinc-200 dark:border-[#272D36] bg-white dark:bg-[#111419] text-zinc-800 dark:text-[#F4F6F8] hover:bg-zinc-100 dark:hover:bg-[#1B212E]'
                }`}
              >
                <GitCompare className="w-3.5 h-3.5" />
                <span>{compareOpen ? 'Hide Comparison' : 'Compare Scans'}</span>
              </button>
            )}
            <button
              type="button"
              onClick={onRunNewScan}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-zinc-950 dark:bg-[#F4F6F8] text-white dark:text-[#0B0D10] text-xs font-medium hover:opacity-90 cursor-pointer"
            >
              <Play className="w-3.5 h-3.5" />
              <span>Go to Code Workspace</span>
            </button>
          </div>
        </div>

        {/* Scan Comparison Panel */}
        {compareOpen && reviews.length >= 2 && (
          <div
            data-testid="scan-comparison-panel"
            className="rounded-2xl border border-zinc-200 dark:border-[#272D36] bg-white dark:bg-[#111419] p-4 space-y-4"
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <GitCompare className="w-4 h-4 text-cyan-500" />
                <h2 className="text-sm font-semibold text-zinc-950 dark:text-[#F4F6F8]">
                  Compare Two Scans
                </h2>
              </div>
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <label className="flex items-center gap-1.5 text-zinc-600 dark:text-[#9BA4B0]">
                  <span>Baseline:</span>
                  <select
                    value={baselineScanId}
                    onChange={(e) => setBaselineScanId(e.target.value)}
                    aria-label="Baseline scan"
                    className="px-2.5 py-1 rounded-lg border border-zinc-200 dark:border-[#272D36] bg-zinc-50 dark:bg-[#0B0D10] text-zinc-900 dark:text-[#F4F6F8]"
                  >
                    {reviews.map((r) => (
                      <option key={r.scanId} value={r.scanId}>
                        {r.sourceLabel} ({new Date(r.analyzedAt).toLocaleString()} · {r.scanStatus ?? 'completed'})
                      </option>
                    ))}
                  </select>
                </label>
                <label className="flex items-center gap-1.5 text-zinc-600 dark:text-[#9BA4B0]">
                  <span>Target:</span>
                  <select
                    value={targetScanId}
                    onChange={(e) => setTargetScanId(e.target.value)}
                    aria-label="Target scan"
                    className="px-2.5 py-1 rounded-lg border border-zinc-200 dark:border-[#272D36] bg-zinc-50 dark:bg-[#0B0D10] text-zinc-900 dark:text-[#F4F6F8]"
                  >
                    {reviews.map((r) => (
                      <option key={r.scanId} value={r.scanId}>
                        {r.sourceLabel} ({new Date(r.analyzedAt).toLocaleString()} · {r.scanStatus ?? 'completed'})
                      </option>
                    ))}
                  </select>
                </label>
              </div>
            </div>

            {comparison && (
              <>
                {comparison.reliabilityWarning && (
                  <div
                    role="alert"
                    data-testid="scan-compare-incomplete-warning"
                    className="rounded-xl border border-amber-500/35 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-800 dark:text-amber-200 flex items-start gap-2"
                  >
                    <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                    <span>{comparison.reliabilityWarning}</span>
                  </div>
                )}

                <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-center text-xs">
                  <div className="rounded-xl border border-rose-500/25 bg-rose-500/[0.06] p-2.5">
                    <span className="text-[10.5px] text-rose-700 dark:text-rose-300">New Issues</span>
                    <p className="text-base font-semibold text-rose-800 dark:text-rose-200 tabular-nums mt-0.5">
                      {comparison.newFindings.length}
                    </p>
                  </div>
                  <div className="rounded-xl border border-emerald-500/25 bg-emerald-500/[0.06] p-2.5">
                    <span className="text-[10.5px] text-emerald-700 dark:text-emerald-300">
                      {comparison.resolutionReliable ? 'Resolved' : 'Resolved (Unconfirmed)'}
                    </span>
                    <p className="text-base font-semibold text-emerald-800 dark:text-emerald-200 tabular-nums mt-0.5">
                      {comparison.resolutionReliable ? comparison.resolvedFindings.length : 0}
                    </p>
                  </div>
                  <div className="rounded-xl border border-zinc-200 dark:border-[#272D36] bg-zinc-50 dark:bg-[#171C25] p-2.5">
                    <span className="text-[10.5px] text-zinc-500 dark:text-[#9BA4B0]">Recurring</span>
                    <p className="text-base font-semibold text-zinc-900 dark:text-[#F4F6F8] tabular-nums mt-0.5">
                      {comparison.recurringFindings.length}
                    </p>
                  </div>
                  <div className="rounded-xl border border-amber-500/25 bg-amber-500/[0.06] p-2.5">
                    <span className="text-[10.5px] text-amber-700 dark:text-amber-300">Severity Changes</span>
                    <p className="text-base font-semibold text-amber-800 dark:text-amber-200 tabular-nums mt-0.5">
                      {comparison.severityChanges.length}
                    </p>
                  </div>
                  <div className="rounded-xl border border-cyan-500/25 bg-cyan-500/[0.06] p-2.5">
                    <span className="text-[10.5px] text-cyan-700 dark:text-cyan-300">Changed Files</span>
                    <p className="text-base font-semibold text-cyan-800 dark:text-cyan-200 tabular-nums mt-0.5">
                      {comparison.changedFiles.length}
                    </p>
                  </div>
                </div>

                {(comparison.newFindings.length > 0 ||
                  comparison.resolvedFindings.length > 0 ||
                  comparison.severityChanges.length > 0 ||
                  comparison.changedFiles.length > 0) && (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                    {comparison.newFindings.length > 0 && (
                      <div className="rounded-xl border border-zinc-200 dark:border-[#272D36] p-3 space-y-1.5">
                        <p className="font-semibold text-rose-600 dark:text-rose-400">
                          New Findings ({comparison.newFindings.length})
                        </p>
                        <ul className="space-y-1 max-h-36 overflow-y-auto text-[11px]">
                          {comparison.newFindings.slice(0, 12).map((f) => (
                            <li key={f.id} className="truncate font-mono-dev text-zinc-700 dark:text-[#D5DCE6]">
                              [{f.severity.toUpperCase()}] {f.filePath}:{f.startLine} — {f.title}
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                    {comparison.resolvedFindings.length > 0 && (
                      <div className="rounded-xl border border-zinc-200 dark:border-[#272D36] p-3 space-y-1.5">
                        <p className="font-semibold text-emerald-600 dark:text-emerald-400">
                          Resolved Findings ({comparison.resolvedFindings.length})
                        </p>
                        <ul className="space-y-1 max-h-36 overflow-y-auto text-[11px]">
                          {comparison.resolvedFindings.slice(0, 12).map((f) => (
                            <li key={f.id} className="truncate font-mono-dev text-zinc-700 dark:text-[#D5DCE6]">
                              [{f.severity.toUpperCase()}] {f.filePath}:{f.startLine} — {f.title}
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                    {comparison.severityChanges.length > 0 && (
                      <div className="rounded-xl border border-zinc-200 dark:border-[#272D36] p-3 space-y-1.5">
                        <p className="font-semibold text-amber-700 dark:text-amber-300">
                          Severity Changes ({comparison.severityChanges.length})
                        </p>
                        <ul className="space-y-1 max-h-36 overflow-y-auto text-[11px]">
                          {comparison.severityChanges.map((sc) => (
                            <li key={sc.findingKey} className="truncate font-mono-dev text-zinc-700 dark:text-[#D5DCE6]">
                              {sc.filePath}:{sc.startLine} ({sc.fromSeverity} → {sc.toSeverity}) — {sc.title}
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                    {comparison.changedFiles.length > 0 && (
                      <div className="rounded-xl border border-zinc-200 dark:border-[#272D36] p-3 space-y-1.5">
                        <p className="font-semibold text-cyan-700 dark:text-cyan-300">
                          Changed Files ({comparison.changedFiles.length})
                        </p>
                        <ul className="space-y-1 max-h-36 overflow-y-auto text-[11px]">
                          {comparison.changedFiles.slice(0, 15).map((fp) => (
                            <li key={fp} className="truncate font-mono-dev text-zinc-700 dark:text-[#D5DCE6]">
                              {fp}
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </div>
                )}
              </>
            )}
          </div>
        )}

        {reviews.length === 0 ? (
          <div className="rounded-2xl border border-zinc-200 dark:border-[#272D36] bg-white dark:bg-[#111419] p-8 text-center space-y-3">
            <Activity className="w-7 h-7 text-zinc-400 dark:text-[#9BA4B0] mx-auto" />
            <p className="text-sm font-medium text-zinc-900 dark:text-[#F4F6F8]">
              No analysis scans saved yet
            </p>
            <p className="text-xs text-zinc-500 dark:text-[#9BA4B0] max-w-md mx-auto">
              Import a repository, upload files, or run the interactive demo review in the Code Workspace to record scan history here.
            </p>
          </div>
        ) : (
          <div className="space-y-2.5">
            {reviews.map((entry) => {
              const st = statusTone(entry.scanStatus);
              const StatusIcon = st.Icon;
              return (
                <div
                  key={entry.scanId}
                  data-testid={`history-entry-${entry.scanId}`}
                  className="rounded-2xl border border-zinc-200 dark:border-[#272D36] bg-white dark:bg-[#111419] p-4 flex flex-wrap items-center justify-between gap-3 hover:border-zinc-300 dark:hover:border-zinc-600 transition-colors"
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <ShieldAlert className="w-4 h-4 text-amber-500 shrink-0" />
                      <span className="text-sm font-semibold text-zinc-950 dark:text-[#F4F6F8] truncate">
                        {entry.sourceLabel}
                      </span>
                      <span
                        className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[10px] font-semibold uppercase tracking-wide ${st.className}`}
                      >
                        <StatusIcon className="w-3 h-3" />
                        <span>{st.label}</span>
                      </span>
                      {entry.executionSource && (
                        <span className="px-1.5 py-0.5 rounded border border-zinc-200 dark:border-[#272D36] bg-zinc-50 dark:bg-[#171B22] text-[10px] font-mono-dev text-zinc-600 dark:text-[#9BA4B0]">
                          {entry.executionSource}
                        </span>
                      )}
                    </div>
                    {entry.aiSummary && (
                      <p className="text-xs text-zinc-600 dark:text-[#9BA4B0] line-clamp-1">
                        {entry.aiSummary}
                      </p>
                    )}
                    <p className="text-[11px] text-zinc-500 dark:text-[#9BA4B0]">
                      {new Date(entry.analyzedAt).toLocaleString()} · {entry.filesScanned} files · {(entry.durationMs / 1000).toFixed(2)}s
                      {entry.languageReport?.detectedLanguages?.length
                        ? ` · ${entry.languageReport.detectedLanguages.slice(0, 3).join(', ')}`
                        : ''}
                    </p>
                    <div className="flex flex-wrap items-center gap-2 pt-0.5 text-[11px]">
                      <span className="text-rose-500 font-medium">
                        Critical: {entry.summaryCounts.critical}
                      </span>
                      <span className="text-orange-500 font-medium">
                        High: {entry.summaryCounts.high}
                      </span>
                      <span className="text-amber-500 font-medium">
                        Medium: {entry.summaryCounts.medium}
                      </span>
                      <span className="text-sky-500 font-medium">
                        Low: {entry.summaryCounts.low}
                      </span>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => onLoadReview(entry)}
                      className="px-3 py-1.5 rounded-xl bg-zinc-950 dark:bg-[#F4F6F8] text-white dark:text-[#0B0D10] text-xs font-medium hover:opacity-90 cursor-pointer"
                    >
                      {entry.snapshotReport ? 'Open Report' : 'Open Workspace'}
                    </button>
                    <button
                      type="button"
                      onClick={() => onDeleteReview(entry.scanId)}
                      title="Delete scan snapshot"
                      aria-label={`Delete scan ${entry.sourceLabel}`}
                      className="p-2 rounded-xl border border-zinc-200 dark:border-[#272D36] text-zinc-500 dark:text-[#9BA4B0] hover:text-rose-500 hover:border-rose-500/40 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};

interface RepositoryHubViewProps {
  mode: 'repository' | 'pull_requests' | 'github_integration';
  githubMeta: GitHubImportMetadata | null;
  files: CodeProjectFile[];
  connectNotice?: { status: 'success' | 'error'; message: string } | null;
  onClearConnectNotice?: () => void;
  onImportGitHub: (prMode?: boolean) => void;
  onOpenGitHubSync?: () => void;
  onImportDiff: () => void;
  onOpenWorkspace: () => void;
}

export const RepositoryHubView: React.FC<RepositoryHubViewProps> = ({
  mode,
  githubMeta,
  files,
  connectNotice = null,
  onClearConnectNotice,
  onImportGitHub,
  onOpenGitHubSync,
  onImportDiff,
  onOpenWorkspace,
}) => {
  const title =
    mode === 'pull_requests'
      ? 'Pull Requests & Diff Review'
      : mode === 'github_integration'
        ? 'GitHub Integration'
        : 'Repository Overview';

  const [connection, setConnection] = useState<GitHubConnectionStatus | null>(null);
  const [connLoading, setConnLoading] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [connError, setConnError] = useState<string | null>(null);
  const popupRef = useRef<Window | null>(null);
  const pollTimerRef = useRef<number | null>(null);
  const connectLockRef = useRef(false);

  const loadGitHubStatus = useCallback(async () => {
    setConnLoading(true);
    try {
      const status = await fetchGitHubConnection();
      setConnection(status);
      if (status.errorCode && status.errorMessage) {
        setConnError(status.errorMessage);
      } else {
        setConnError(null);
      }
      return status;
    } catch (err) {
      setConnError(err instanceof Error ? err.message : 'Unable to load GitHub status.');
      return null;
    } finally {
      setConnLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadGitHubStatus();
    return () => {
      if (pollTimerRef.current) {
        window.clearInterval(pollTimerRef.current);
        pollTimerRef.current = null;
      }
    };
  }, [loadGitHubStatus]);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      if (popupRef.current && event.source !== popupRef.current) return;
      const data = event.data as { type?: string; error?: string } | null;
      if (data?.type === 'GITHUB_CONNECT_SUCCESS' || data?.type === 'GITHUB_APP_INSTALL_UPDATED') {
        if (pollTimerRef.current) {
          window.clearInterval(pollTimerRef.current);
          pollTimerRef.current = null;
        }
        popupRef.current = null;
        connectLockRef.current = false;
        setConnecting(false);
        setConnError(null);
        void loadGitHubStatus();
      } else if (data?.type === 'GITHUB_CONNECT_ERROR') {
        if (pollTimerRef.current) {
          window.clearInterval(pollTimerRef.current);
          pollTimerRef.current = null;
        }
        popupRef.current = null;
        connectLockRef.current = false;
        setConnecting(false);
        setConnError(data.error || 'GitHub authorization could not be completed.');
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [loadGitHubStatus]);

  const handleConnect = async () => {
    if (connectLockRef.current || connecting) return;
    connectLockRef.current = true;
    setConnecting(true);
    setConnError(null);
    onClearConnectNotice?.();

    const isEmbedded = (() => {
      try {
        return typeof window !== 'undefined' && window.self !== window.top;
      } catch {
        return true;
      }
    })();

    const popup = openPendingOAuthPopup(
      'prism-github-connect',
      'Connect GitHub to PRISM AI',
      'Preparing GitHub repository authorization...',
    );

    try {
      const { url } = await getGitHubConnectUrl();
      if (!popup || popup.closed || typeof popup.closed === 'undefined') {
        if (isEmbedded) {
          connectLockRef.current = false;
          setConnecting(false);
          setConnError(
            'Popup window was blocked by your browser. Allow pop-ups for this site or open PRISM AI in a new tab, then retry.',
          );
          return;
        }
        try {
          window.sessionStorage.setItem('prism_github_connect_return', 'integration');
        } catch {
          // Non-fatal
        }
        window.location.assign(url);
        return;
      }

      popupRef.current = popup;
      try {
        popup.location.replace(url);
        popup.focus?.();
      } catch {
        if (isEmbedded) {
          connectLockRef.current = false;
          setConnecting(false);
          setConnError(
            'Unable to redirect the GitHub authorization popup. Allow pop-ups for this site and retry.',
          );
          return;
        }
        try {
          window.sessionStorage.setItem('prism_github_connect_return', 'integration');
        } catch {
          // Non-fatal
        }
        window.location.assign(url);
        return;
      }

      if (pollTimerRef.current) window.clearInterval(pollTimerRef.current);
      pollTimerRef.current = window.setInterval(() => {
        if (!popup.closed) return;
        if (pollTimerRef.current) {
          window.clearInterval(pollTimerRef.current);
          pollTimerRef.current = null;
        }
        popupRef.current = null;
        window.setTimeout(async () => {
          connectLockRef.current = false;
          setConnecting(false);
          const status = await loadGitHubStatus();
          if (!status?.connected || !status.tokenValid) {
            setConnError((prev) =>
              prev ??
              'GitHub authorization did not finish before the window closed. Verify that pop-ups and cookies are allowed and that the GitHub Callback URL matches.',
            );
          }
        }, 250);
      }, 450);
    } catch (err) {
      if (popup && !popup.closed) {
        try {
          popup.close();
        } catch {
          // Ignore close error
        }
      }
      connectLockRef.current = false;
      setConnecting(false);
      const apiErr = err instanceof WorkspaceApiError ? err : null;
      setConnError(apiErr?.message || (err instanceof Error ? err.message : 'Unable to start GitHub connection.'));
    }
  };

  const handleDisconnect = async () => {
    setDisconnecting(true);
    setConnError(null);
    onClearConnectNotice?.();
    try {
      await disconnectGitHub();
      await loadGitHubStatus();
    } catch (err) {
      setConnError(err instanceof Error ? err.message : 'Unable to disconnect GitHub.');
    } finally {
      setDisconnecting(false);
    }
  };

  const statusMeta = (() => {
    if (connecting) {
      return {
        label: 'Connecting',
        tone: 'border-sky-500/30 bg-sky-500/10 text-sky-500 dark:text-sky-300',
      };
    }
    if (!connection || !connection.connected) {
      if (connection?.statusState === 'expired') {
        return {
          label: 'Connection expired',
          tone: 'border-rose-500/30 bg-rose-500/10 text-rose-600 dark:text-rose-300',
        };
      }
      return {
        label: 'Not connected',
        tone: 'border-zinc-300 dark:border-[#272D36] bg-zinc-100 dark:bg-white/[0.04] text-zinc-600 dark:text-zinc-300',
      };
    }
    if (connection.statusState === 'awaiting_org_approval') {
      return {
        label: 'Awaiting organization approval',
        tone: 'border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300',
      };
    }
    if (connection.statusState === 'app_not_installed') {
      return {
        label: 'GitHub App not installed',
        tone: 'border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300',
      };
    }
    if (connection.statusState === 'permissions_missing') {
      return {
        label: 'Repository permissions missing',
        tone: 'border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300',
      };
    }
    if (connection.statusState === 'suspended' || !connection.tokenValid || connection.statusState === 'expired') {
      return {
        label: connection.statusState === 'suspended' ? 'Installation suspended' : 'Connection expired',
        tone: 'border-rose-500/30 bg-rose-500/10 text-rose-600 dark:text-rose-300',
      };
    }
    return {
      label: 'Connected',
      tone: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
    };
  })();

  return (
    <div className="h-full overflow-y-auto px-4 sm:px-6 lg:px-8 py-6 bg-transparent">
      <div className="max-w-4xl mx-auto space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="font-display text-lg font-semibold text-zinc-950 dark:text-[#F4F6F8]">
              {title}
            </h1>
            <p className="text-xs text-zinc-500 dark:text-[#9BA4B0] mt-0.5">
              Connect GitHub independently of your PRISM AI login to browse public &amp; private repositories, choose branches, sync commits, and review code.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => onImportGitHub(mode === 'pull_requests')}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-zinc-950 dark:bg-[#F4F6F8] text-white dark:text-[#0B0D10] text-xs font-medium hover:opacity-90 cursor-pointer"
            >
              {mode === 'pull_requests' ? (
                <GitPullRequest className="w-3.5 h-3.5" />
              ) : (
                <GitBranch className="w-3.5 h-3.5" />
              )}
              <span>{mode === 'pull_requests' ? 'Import GitHub PR' : 'Import Repository'}</span>
            </button>
            <button
              type="button"
              onClick={onImportDiff}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-zinc-200 dark:border-[#272D36] bg-white dark:bg-[#171B22] text-xs font-medium text-zinc-800 dark:text-[#F4F6F8] hover:bg-zinc-100 dark:hover:bg-[#1f252e] cursor-pointer"
            >
              <Code2 className="w-3.5 h-3.5" />
              <span>Paste Unified Diff</span>
            </button>
          </div>
        </div>

        {/* Independent GitHub Account & App Connection Card */}
        <div className="rounded-2xl border border-zinc-200 dark:border-[#272D36] bg-white dark:bg-[#111419] p-5 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-10 h-10 rounded-xl border border-zinc-200 dark:border-[#272D36] bg-zinc-50 dark:bg-[#171B22] flex items-center justify-center shrink-0">
                {connection?.account?.avatarUrl ? (
                  <img
                    src={connection.account.avatarUrl}
                    alt={connection.account.login}
                    className="w-10 h-10 rounded-xl object-cover"
                  />
                ) : (
                  <Github className="w-5 h-5 text-zinc-900 dark:text-white" />
                )}
              </div>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-sm font-semibold text-zinc-950 dark:text-[#F4F6F8]">
                    {connection?.connected && connection.account
                      ? `@${connection.account.login}`
                      : 'GitHub Repository Connection'}
                  </h2>
                  <span
                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[11px] font-medium ${statusMeta.tone}`}
                  >
                    {connecting && <Loader2 className="w-3 h-3 animate-spin" />}
                    <span>{statusMeta.label}</span>
                  </span>
                </div>
                <p className="text-xs text-zinc-500 dark:text-[#9BA4B0] mt-0.5">
                  {connection?.connected && connection.tokenValid
                    ? `${connection.installationCount ? `${connection.installationCount} GitHub App installation(s) active` : 'OAuth repository access active'} — works regardless of whether you signed into PRISM AI with Google, Email, Apple, Microsoft, or GitHub.`
                    : 'Authorize GitHub repository access separately from your PRISM AI sign-in session.'}
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {(!connection?.connected || !connection.tokenValid) ? (
                <button
                  type="button"
                  disabled={connecting || connLoading}
                  onClick={() => void handleConnect()}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-zinc-950 dark:bg-[#F4F6F8] text-white dark:text-[#0B0D10] text-xs font-semibold hover:opacity-90 cursor-pointer disabled:opacity-50"
                >
                  {connecting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Github className="w-3.5 h-3.5" />}
                  <span>
                    {connection?.statusState === 'expired' ? 'Reconnect GitHub' : 'Connect GitHub'}
                  </span>
                </button>
              ) : (
                <>
                  {connection.installUrl && connection.hasInstallation === false && (
                    <a
                      href={connection.installUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-zinc-950 text-xs font-semibold"
                    >
                      <span>Install GitHub App</span>
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  )}
                  {connection.grantAccessUrl && (
                    <a
                      href={connection.grantAccessUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-zinc-200 dark:border-[#272D36] text-xs font-medium text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-[#171B22]"
                    >
                      <span>Manage repository access</span>
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  )}
                  <button
                    type="button"
                    disabled={connecting}
                    onClick={() => void handleConnect()}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-zinc-200 dark:border-[#272D36] text-xs font-medium text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-[#171B22] cursor-pointer disabled:opacity-50"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${connecting ? 'animate-spin' : ''}`} />
                    <span>Reconnect GitHub</span>
                  </button>
                  <button
                    type="button"
                    disabled={disconnecting}
                    onClick={() => void handleDisconnect()}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-rose-500/25 text-xs font-medium text-rose-600 dark:text-rose-300 hover:bg-rose-500/10 cursor-pointer disabled:opacity-50"
                  >
                    <Unlink className="w-3.5 h-3.5" />
                    <span>{disconnecting ? 'Disconnecting...' : 'Disconnect GitHub'}</span>
                  </button>
                </>
              )}

              <button
                type="button"
                disabled={connLoading}
                onClick={() => void loadGitHubStatus()}
                aria-label="Refresh GitHub connection status"
                className="p-2 rounded-xl border border-zinc-200 dark:border-[#272D36] text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-[#171B22] cursor-pointer disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${connLoading ? 'animate-spin' : ''}`} />
              </button>
            </div>
          </div>

          {connectNotice && (
            <div
              className={`rounded-xl border px-3.5 py-2.5 text-xs flex items-start justify-between gap-2 ${
                connectNotice.status === 'success'
                  ? 'border-emerald-500/25 bg-emerald-500/10 text-emerald-700 dark:text-emerald-200'
                  : 'border-rose-500/25 bg-rose-500/10 text-rose-700 dark:text-rose-200'
              }`}
            >
              <div className="flex items-start gap-2">
                {connectNotice.status === 'success' ? (
                  <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                ) : (
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                )}
                <span>{connectNotice.message}</span>
              </div>
              {onClearConnectNotice && (
                <button
                  type="button"
                  onClick={onClearConnectNotice}
                  className="text-current opacity-70 hover:opacity-100 cursor-pointer"
                  aria-label="Dismiss notice"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          )}

          {connError && (
            <div className="rounded-xl border border-rose-500/25 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-700 dark:text-rose-200 flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{connError}</span>
            </div>
          )}

          {connection?.connected && connection.statusState === 'app_not_installed' && connection.installUrl && (
            <div className="rounded-xl border border-amber-500/25 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-800 dark:text-amber-200 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-500" />
                <span>
                  GitHub App is not installed yet on your personal account or organization. Install {connection.appSlug ? `@${connection.appSlug}` : 'PRISMAI001'} to authorize private repositories, then click Refresh.
                </span>
              </div>
              <a
                href={connection.installUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-zinc-900 dark:bg-white text-white dark:text-zinc-950 font-medium"
              >
                <span>Install GitHub App</span>
                <ExternalLink className="w-3 h-3" />
              </a>
            </div>
          )}
        </div>

        {githubMeta ? (
          <div className="rounded-2xl border border-zinc-200 dark:border-[#272D36] bg-white dark:bg-[#111419] p-5 space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <GitBranch className="w-4 h-4 text-sky-500" />
                  <span className="text-sm font-semibold text-zinc-950 dark:text-[#F4F6F8]">
                    {githubMeta.owner}/{githubMeta.repo}
                  </span>
                  <span className="px-2 py-0.5 rounded-md border border-zinc-200 dark:border-[#272D36] bg-zinc-50 dark:bg-[#171B22] text-[11px] font-mono-dev text-zinc-700 dark:text-[#9BA4B0]">
                    {githubMeta.branch}
                  </span>
                  {githubMeta.visibility && (
                    <span className="px-2 py-0.5 rounded-md bg-zinc-100 dark:bg-white/10 text-zinc-600 dark:text-zinc-300 text-[10px] capitalize">
                      {githubMeta.visibility}
                    </span>
                  )}
                  {(githubMeta.lastSyncedCommitSha || githubMeta.importedCommitSha) && (
                    <span className="px-2 py-0.5 rounded-md bg-zinc-100 dark:bg-white/10 text-zinc-600 dark:text-zinc-300 text-[11px] font-mono-dev">
                      {(githubMeta.lastSyncedCommitSha || githubMeta.importedCommitSha || '').slice(0, 7)}
                    </span>
                  )}
                  {githubMeta.pullNumber && (
                    <span className="px-2 py-0.5 rounded-md bg-sky-500/15 text-sky-400 text-[11px] font-medium">
                      PR #{githubMeta.pullNumber}
                    </span>
                  )}
                </div>
                {githubMeta.changedFilesCount > 0 && (
                  <p className="text-xs text-zinc-600 dark:text-[#9BA4B0]">
                    {githubMeta.changedFilesCount} changed files tracked
                    {githubMeta.truncated ? ' (truncated to workspace limit)' : ''}
                  </p>
                )}
              </div>

              <div className="flex items-center gap-2">
                {onOpenGitHubSync && (
                  <button
                    type="button"
                    onClick={onOpenGitHubSync}
                    className="px-3 py-1.5 rounded-xl border border-zinc-200 dark:border-[#272D36] text-xs font-medium text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-[#171B22] cursor-pointer"
                  >
                    Sync & Switch Branch
                  </button>
                )}
                {githubMeta.sourceUrl && (
                  <a
                    href={githubMeta.sourceUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl border border-zinc-200 dark:border-[#272D36] text-xs text-zinc-600 dark:text-[#9BA4B0] hover:text-zinc-950 dark:hover:text-[#F4F6F8]"
                  >
                    <span>Open on GitHub</span>
                    <ExternalLink className="w-3 h-3" />
                  </a>
                )}
                <button
                  type="button"
                  onClick={onOpenWorkspace}
                  className="px-3 py-1.5 rounded-xl bg-sky-600 hover:bg-sky-500 text-white text-xs font-medium cursor-pointer"
                >
                  Inspect in IDE
                </button>
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 text-xs">
              <div className="rounded-xl border border-zinc-200 dark:border-[#272D36] bg-zinc-50 dark:bg-[#171B22] p-3">
                <p className="text-[11px] text-zinc-500 dark:text-[#9BA4B0]">Imported Files</p>
                <p className="text-base font-semibold text-zinc-950 dark:text-[#F4F6F8] tabular-nums mt-0.5">
                  {files.length}
                </p>
              </div>
              <div className="rounded-xl border border-zinc-200 dark:border-[#272D36] bg-zinc-50 dark:bg-[#171B22] p-3">
                <p className="text-[11px] text-zinc-500 dark:text-[#9BA4B0]">Branch / Ref</p>
                <p className="text-sm font-semibold font-mono-dev text-zinc-950 dark:text-[#F4F6F8] truncate mt-0.5">
                  {githubMeta.branch}
                </p>
              </div>
              <div className="rounded-xl border border-zinc-200 dark:border-[#272D36] bg-zinc-50 dark:bg-[#171B22] p-3">
                <p className="text-[11px] text-zinc-500 dark:text-[#9BA4B0]">Merge Guard</p>
                <p className="text-xs font-medium text-emerald-500 mt-1 flex items-center gap-1">
                  <ShieldCheck className="w-3.5 h-3.5" />
                  <span>Human approval required</span>
                </p>
              </div>
            </div>

            {files.length > 0 && (
              <div className="space-y-1.5">
                <p className="text-xs font-medium text-zinc-700 dark:text-[#F4F6F8]">
                  Imported Source Files
                </p>
                <div className="max-h-60 overflow-y-auto divide-y divide-zinc-200/70 dark:divide-[#272D36] rounded-xl border border-zinc-200 dark:border-[#272D36]">
                  {files.map((f) => (
                    <div
                      key={f.path}
                      className="px-3 py-2 flex items-center justify-between text-xs bg-zinc-50/50 dark:bg-[#0B0D10]"
                    >
                      <span className="flex items-center gap-2 font-mono-dev text-zinc-800 dark:text-[#F4F6F8] truncate">
                        <FileCode2 className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                        {f.path}
                      </span>
                      <span className="text-[11px] text-zinc-500 dark:text-[#9BA4B0] uppercase shrink-0">
                        {f.language}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        ) : (
          <div className="rounded-2xl border border-zinc-200 dark:border-[#272D36] bg-white dark:bg-[#111419] p-8 text-center space-y-3">
            <GitBranch className="w-7 h-7 text-sky-500 mx-auto" />
            <p className="text-sm font-medium text-zinc-900 dark:text-[#F4F6F8]">
              No GitHub repository or Pull Request currently active
            </p>
            <p className="text-xs text-zinc-500 dark:text-[#9BA4B0] max-w-md mx-auto">
              Import any repository URL or Pull Request number to fetch files securely without storing your personal access token.
            </p>
          </div>
        )}
      </div>
    </div>
  );
};

interface HelpModalProps {
  open: boolean;
  onClose: () => void;
}

export const HelpModal: React.FC<HelpModalProps> = ({ open, onClose }) => {
  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/65 backdrop-blur-xs">
      <div className="w-full max-w-lg rounded-2xl border border-zinc-200 dark:border-[#272D36] bg-white dark:bg-[#171B22] shadow-2xl p-5 space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <HelpCircle className="w-4 h-4 text-sky-500" />
            <h2 className="text-sm font-semibold text-zinc-950 dark:text-[#F4F6F8]">
              PRISM AI Workspace Guide
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close help guide"
            className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-900 dark:hover:text-[#F4F6F8] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="space-y-3 text-xs text-zinc-600 dark:text-[#9BA4B0]">
          <div className="rounded-xl border border-zinc-200 dark:border-[#272D36] bg-zinc-50 dark:bg-[#111419] p-3 space-y-1">
            <p className="font-semibold text-zinc-900 dark:text-[#F4F6F8] flex items-center gap-1.5">
              <Sparkles className="w-3.5 h-3.5 text-sky-400" />
              <span>Multi-Agent Review Pipeline</span>
            </p>
            <p>
              Coordinator runs Security, Secret, Performance, Code Quality, and OSV.dev advisory checks in parallel, merges duplicate detections, and waits for your Accept/Reject and Fix confirmation.
            </p>
          </div>

          <div className="rounded-xl border border-zinc-200 dark:border-[#272D36] bg-zinc-50 dark:bg-[#111419] p-3 space-y-1">
            <p className="font-semibold text-zinc-900 dark:text-[#F4F6F8] flex items-center gap-1.5">
              <Mic className="w-3.5 h-3.5 text-emerald-400" />
              <span>Voice Chat &amp; Hands-Free Mode</span>
            </p>
            <p>
              Launch Voice Chat from the Overview header for spoken Q&amp;A with live audio metering, Pause/Resume, and configurable speech speed and voice selection in Settings.
            </p>
          </div>

          <div className="rounded-xl border border-zinc-200 dark:border-[#272D36] bg-zinc-50 dark:bg-[#111419] p-3 space-y-1">
            <p className="font-semibold text-zinc-900 dark:text-[#F4F6F8] flex items-center gap-1.5">
              <Keyboard className="w-3.5 h-3.5 text-amber-400" />
              <span>Editor Shortcuts</span>
            </p>
            <ul className="space-y-0.5 font-mono-dev text-[11px]">
              <li>Ctrl/Cmd + F — Search inside active code file</li>
              <li>Enter — Send AI prompt (Shift + Enter for newline)</li>
              <li>Drag &amp; Drop — Load files or .zip archives directly</li>
            </ul>
          </div>

          <div className="rounded-xl border border-zinc-200 dark:border-[#272D36] bg-zinc-50 dark:bg-[#111419] p-3 space-y-1">
            <p className="font-semibold text-zinc-900 dark:text-[#F4F6F8] flex items-center gap-1.5">
              <BookOpen className="w-3.5 h-3.5 text-indigo-400" />
              <span>Team CodeCatalysts · PS-004</span>
            </p>
            <p>
              Built by students, for students (SRKR Coding Club, Bhimavaram). Multi-agent review powered by Security Agent, Performance Agent, Code Quality Agent, and Coordinator.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
};
