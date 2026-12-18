import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  Building2,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  FileCode2,
  FolderTree,
  GitBranch,
  GitCommitHorizontal,
  GitPullRequest,
  Github,
  Globe,
  Loader2,
  Lock,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  Unlink,
  User,
  X,
} from 'lucide-react';
import type {
  CodeProjectFile,
  GitHubCommitItem,
  GitHubConnectionStatus,
  GitHubImportMetadata,
  GitHubImportProgressEvent,
  GitHubImportStageId,
  GitHubRepoDetails,
  GitHubRepoItem,
} from '../../types/contracts';
import { openPendingOAuthPopup } from '../../auth/authClient';
import {
  WorkspaceApiError,
  disconnectGitHub,
  fetchGitHubCommits,
  fetchGitHubConnection,
  fetchGitHubRepoDetails,
  fetchGitHubRepos,
  getGitHubConnectUrl,
  importGitHubRepository,
  streamGitHubImport,
} from '../../services/workspaceService';

interface GitHubImportModalProps {
  open: boolean;
  defaultTab?: 'browser' | 'pull_request';
  initialConnectError?: string | null;
  initialConnectErrorCode?: string | null;
  onClearInitialConnectError?: () => void;
  onClose: () => void;
  onImported: (result: {
    files: CodeProjectFile[];
    metadata: GitHubImportMetadata;
    runAnalysisAfter?: boolean;
  }) => void;
}

const IMPORT_STAGES: Array<{ id: GitHubImportStageId; label: string }> = [
  { id: 'connecting', label: 'Connecting to GitHub' },
  { id: 'fetching_repo', label: 'Fetching repository information' },
  { id: 'loading_branches', label: 'Loading branches' },
  { id: 'reading_tree', label: 'Reading repository tree' },
  { id: 'downloading_files', label: 'Downloading files' },
  { id: 'building_workspace', label: 'Building workspace structure' },
  { id: 'preparing_studio', label: 'Preparing PRISM AI' },
];

function formatRelativeDate(iso: string | null | undefined): string {
  if (!iso) return 'Unknown';
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return iso;
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return 'just now';
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  if (days < 30) return `${days}d ago`;
  return new Date(ts).toLocaleDateString();
}

export const GitHubImportModal: React.FC<GitHubImportModalProps> = ({
  open,
  defaultTab = 'browser',
  initialConnectError = null,
  initialConnectErrorCode = null,
  onClearInitialConnectError,
  onClose,
  onImported,
}) => {
  const [activeTab, setActiveTab] = useState<'browser' | 'pull_request'>(defaultTab);

  // Connection state
  const [connection, setConnection] = useState<GitHubConnectionStatus | null>(null);
  const [connLoading, setConnLoading] = useState(false);
  const [connectingOAuth, setConnectingOAuth] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [connError, setConnError] = useState<{
    message: string;
    code?: string;
    callbackUrl?: string | null;
  } | null>(null);

  // Repo list filters & pagination
  const [searchInput, setSearchInput] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [visibilityFilter, setVisibilityFilter] = useState<'all' | 'public' | 'private'>('all');
  const [ownerFilter, setOwnerFilter] = useState<'all' | 'personal' | 'organization'>('all');
  const [page, setPage] = useState(1);

  const [repos, setRepos] = useState<GitHubRepoItem[]>([]);
  const [hasNextPage, setHasNextPage] = useState(false);
  const [reposLoading, setReposLoading] = useState(false);
  const [reposError, setReposError] = useState<{
    message: string;
    code?: string;
    actionUrl?: string | null;
  } | null>(null);

  // Selected repository & branch details
  const [selectedRepo, setSelectedRepo] = useState<GitHubRepoItem | null>(null);
  const [repoDetails, setRepoDetails] = useState<GitHubRepoDetails | null>(null);
  const [detailsLoading, setDetailsLoading] = useState(false);
  const [detailsError, setDetailsError] = useState<{
    message: string;
    code?: string;
    actionUrl?: string | null;
  } | null>(null);
  const [selectedBranch, setSelectedBranch] = useState('');
  const [branchCommits, setBranchCommits] = useState<GitHubCommitItem[]>([]);
  const [commitsLoading, setCommitsLoading] = useState(false);
  const [runAnalysisAfter, setRunAnalysisAfter] = useState(true);

  // 7-stage real import stream state
  const [importing, setImporting] = useState(false);
  const [importProgress, setImportProgress] = useState<GitHubImportProgressEvent | null>(null);
  const [importError, setImportError] = useState<{
    message: string;
    code?: string;
    actionUrl?: string | null;
  } | null>(null);
  const importAbortRef = useRef<AbortController | null>(null);

  // Legacy PR URL / Manual PR import tab state
  const [prRepoUrl, setPrRepoUrl] = useState('');
  const [prBranch, setPrBranch] = useState('');
  const [prNumber, setPrNumber] = useState('');
  const [prToken, setPrToken] = useState('');
  const [prBusy, setPrBusy] = useState(false);
  const [prError, setPrError] = useState<string | null>(null);

  const popupRef = useRef<Window | null>(null);
  const pollTimerRef = useRef<number | null>(null);
  const connectInFlightRef = useRef<boolean>(false);
  const oauthMessageReceivedRef = useRef<boolean>(false);

  useEffect(() => {
    if (open) {
      setActiveTab(defaultTab);
      if (initialConnectError) {
        setConnError({
          message: initialConnectError,
          ...(initialConnectErrorCode ? { code: initialConnectErrorCode } : {}),
        });
        onClearInitialConnectError?.();
      }
    }
  }, [open, defaultTab, initialConnectError, initialConnectErrorCode, onClearInitialConnectError]);

  useEffect(() => {
    const t = window.setTimeout(() => {
      setDebouncedSearch(searchInput.trim());
      setPage(1);
    }, 250);
    return () => window.clearTimeout(t);
  }, [searchInput]);

  const loadConnection = useCallback(async () => {
    setConnLoading(true);
    setConnError(null);
    try {
      const status = await fetchGitHubConnection();
      setConnection(status);
      if (status.errorCode && status.errorMessage) {
        setConnError({
          message: status.errorMessage,
          code: status.errorCode,
          callbackUrl: status.callbackUrl,
        });
      }
      return status;
    } catch (err) {
      const apiErr = err instanceof WorkspaceApiError ? err : null;
      setConnError({
        message: err instanceof Error ? err.message : 'Unable to check GitHub connection status.',
        code: apiErr?.code,
        callbackUrl: apiErr?.callbackUrl,
      });
      return null;
    } finally {
      setConnLoading(false);
    }
  }, []);

  const loadRepos = useCallback(async () => {
    if (!connection?.connected || !connection.tokenValid) return;
    setReposLoading(true);
    setReposError(null);
    try {
      const data = await fetchGitHubRepos({
        page,
        perPage: 15,
        q: debouncedSearch,
        visibility: visibilityFilter,
        ownerFilter,
      });
      setRepos(data.repos);
      setHasNextPage(data.hasNextPage);
    } catch (err) {
      const apiErr = err instanceof WorkspaceApiError ? err : null;
      setReposError({
        message: err instanceof Error ? err.message : 'Failed to fetch GitHub repositories.',
        code: apiErr?.code,
        actionUrl: apiErr?.actionUrl,
      });
      if (apiErr?.code === 'GITHUB_TOKEN_EXPIRED' || apiErr?.code === 'GITHUB_NOT_CONNECTED') {
        void loadConnection();
      }
    } finally {
      setReposLoading(false);
    }
  }, [
    connection?.connected,
    connection?.tokenValid,
    page,
    debouncedSearch,
    visibilityFilter,
    ownerFilter,
    loadConnection,
  ]);

  useEffect(() => {
    if (!open) return;
    void loadConnection();
    return () => {
      if (pollTimerRef.current) {
        window.clearInterval(pollTimerRef.current);
        pollTimerRef.current = null;
      }
    };
  }, [open, loadConnection]);

  useEffect(() => {
    if (!open || !connection?.connected || !connection.tokenValid) return;
    void loadRepos();
  }, [open, connection?.connected, connection?.tokenValid, loadRepos]);

  // Listen for OAuth popup completion
  useEffect(() => {
    if (!open) return;
    const handleMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      if (popupRef.current && event.source !== popupRef.current) return;
      const data = event.data as { type?: string; login?: string; error?: string; code?: string } | null;
      if (!data || typeof data.type !== 'string') return;

      if (data.type === 'GITHUB_CONNECT_SUCCESS' || data.type === 'GITHUB_APP_INSTALL_UPDATED') {
        oauthMessageReceivedRef.current = true;
        if (pollTimerRef.current) {
          window.clearInterval(pollTimerRef.current);
          pollTimerRef.current = null;
        }
        popupRef.current = null;
        connectInFlightRef.current = false;
        setConnectingOAuth(false);
        setConnError(null);
        setReposError(null);
        void loadConnection();
      } else if (data.type === 'GITHUB_CONNECT_ERROR') {
        oauthMessageReceivedRef.current = true;
        if (pollTimerRef.current) {
          window.clearInterval(pollTimerRef.current);
          pollTimerRef.current = null;
        }
        popupRef.current = null;
        connectInFlightRef.current = false;
        setConnectingOAuth(false);
        setConnError({
          message: data.error || 'GitHub authorization could not be completed.',
          code: data.code || 'OAUTH_CALLBACK_FAILED',
          callbackUrl: connection?.callbackUrl,
        });
      }
    };
    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
  }, [open, loadConnection, connection?.callbackUrl]);

  const handleConnectGitHub = async () => {
    if (connectInFlightRef.current || connectingOAuth) return;
    connectInFlightRef.current = true;
    oauthMessageReceivedRef.current = false;
    setConnError(null);
    setConnectingOAuth(true);

    const isEmbedded = (() => {
      try {
        return typeof window !== 'undefined' && window.self !== window.top;
      } catch {
        return true;
      }
    })();

    // Open blank popup synchronously on the user's click gesture BEFORE awaiting /api/github/connect/url
    const popup = openPendingOAuthPopup(
      'prism-github-connect',
      'Connect GitHub to PRISM AI',
      'Preparing GitHub repository authorization...',
    );

    try {
      const { url } = await getGitHubConnectUrl();

      // If browser blocked the popup, never navigate an iframe directly to GitHub (blocked by X-Frame-Options)
      if (!popup || popup.closed || typeof popup.closed === 'undefined') {
        if (isEmbedded) {
          connectInFlightRef.current = false;
          setConnectingOAuth(false);
          setConnError({
            code: 'OAUTH_CALLBACK_FAILED',
            message:
              'Popup window was blocked by your browser. Allow pop-ups for this site or open PRISM AI in a new tab, then click Connect GitHub again.',
            callbackUrl: connection?.callbackUrl,
          });
          return;
        }
        try {
          window.sessionStorage.setItem('prism_github_connect_return', 'modal');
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
          connectInFlightRef.current = false;
          setConnectingOAuth(false);
          setConnError({
            code: 'OAUTH_CALLBACK_FAILED',
            message:
              'Unable to redirect the GitHub authorization popup. Allow pop-ups for this site and retry.',
            callbackUrl: connection?.callbackUrl,
          });
          return;
        }
        try {
          window.sessionStorage.setItem('prism_github_connect_return', 'modal');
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
        // Brief grace window so a final postMessage error/success arrives before fallback check
        window.setTimeout(async () => {
          connectInFlightRef.current = false;
          setConnectingOAuth(false);
          if (oauthMessageReceivedRef.current) return;
          const updated = await loadConnection();
          if (!updated?.connected || !updated.tokenValid) {
            setConnError((prev) =>
              prev ?? {
                code: 'OAUTH_CALLBACK_FAILED',
                message:
                  'GitHub authorization did not finish before the window closed. If you did not cancel, verify that pop-ups and cookies are allowed and that the GitHub Callback URL matches below.',
                callbackUrl: updated?.callbackUrl || connection?.callbackUrl,
              },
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
      connectInFlightRef.current = false;
      setConnectingOAuth(false);
      const apiErr = err instanceof WorkspaceApiError ? err : null;
      setConnError({
        message: err instanceof Error ? err.message : 'Unable to start GitHub authorization.',
        code: apiErr?.code,
        callbackUrl: apiErr?.callbackUrl || connection?.callbackUrl,
      });
    }
  };

  const handleDisconnectGitHub = async () => {
    setDisconnecting(true);
    try {
      await disconnectGitHub();
      setSelectedRepo(null);
      setRepoDetails(null);
      setRepos([]);
      setSelectedBranch('');
      setBranchCommits([]);
      await loadConnection();
    } catch (err) {
      setConnError({
        message: err instanceof Error ? err.message : 'Unable to disconnect GitHub.',
      });
    } finally {
      setDisconnecting(false);
    }
  };

  const loadRepoDetails = useCallback(async (repo: GitHubRepoItem, branchOverride?: string) => {
    setSelectedRepo(repo);
    setRepoDetails(null);
    setDetailsLoading(true);
    setDetailsError(null);
    setImportError(null);
    try {
      const details = await fetchGitHubRepoDetails(
        repo.ownerLogin,
        repo.name,
        branchOverride || repo.defaultBranch,
      );
      setRepoDetails(details);
      const initialBranch =
        branchOverride && details.branches.some((b) => b.name === branchOverride)
          ? branchOverride
          : details.branches.some((b) => b.name === details.repo.defaultBranch)
            ? details.repo.defaultBranch
            : details.branches[0]?.name || '';
      setSelectedBranch(initialBranch);
      setBranchCommits(details.commits || []);
    } catch (err) {
      const apiErr = err instanceof WorkspaceApiError ? err : null;
      setDetailsError({
        message: err instanceof Error ? err.message : 'Unable to load repository details.',
        code: apiErr?.code,
        actionUrl: apiErr?.actionUrl,
      });
    } finally {
      setDetailsLoading(false);
    }
  }, []);

  const handleBranchChange = async (newBranch: string) => {
    setSelectedBranch(newBranch);
    if (!selectedRepo || !newBranch) return;
    setCommitsLoading(true);
    try {
      const commits = await fetchGitHubCommits(selectedRepo.ownerLogin, selectedRepo.name, newBranch, 8);
      setBranchCommits(commits);
    } catch {
      setBranchCommits([]);
    } finally {
      setCommitsLoading(false);
    }
  };

  const handleStartImport = async () => {
    if (!selectedRepo || !selectedBranch || importing) return;
    const abortController = new AbortController();
    importAbortRef.current = abortController;
    setImporting(true);
    setImportError(null);
    setImportProgress({
      type: 'progress',
      stage: 'connecting',
      stageIndex: 1,
      totalStages: 7,
      label: 'Connecting to GitHub',
      detail: 'Preparing repository import...',
      filesDiscovered: 0,
      filesDownloaded: 0,
      foldersCreated: 0,
      skippedCount: 0,
      fileErrors: [],
    });

    try {
      const result = await streamGitHubImport({
        owner: selectedRepo.ownerLogin,
        repo: selectedRepo.name,
        branch: selectedBranch,
        signal: abortController.signal,
        onProgress: (evt) => {
          setImportProgress(evt);
        },
      });
      setImporting(false);
      onImported({
        files: result.files,
        metadata: result.metadata,
        runAnalysisAfter,
      });
    } catch (err) {
      setImporting(false);
      if (err instanceof Error && err.name === 'AbortError') {
        setImportError({ message: 'Repository import was cancelled.' });
        return;
      }
      const apiErr = err instanceof WorkspaceApiError ? err : null;
      setImportError({
        message: err instanceof Error ? err.message : 'GitHub repository import failed.',
        code: apiErr?.code,
        actionUrl: apiErr?.actionUrl,
      });
    } finally {
      importAbortRef.current = null;
    }
  };

  const handleCancelImport = () => {
    importAbortRef.current?.abort();
    importAbortRef.current = null;
    setImporting(false);
  };

  const handlePrSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!prRepoUrl.trim() || prBusy) return;
    setPrError(null);
    setPrBusy(true);
    try {
      const res = await importGitHubRepository({
        repository: prRepoUrl.trim(),
        branch: prBranch.trim() || undefined,
        pullNumber: prNumber.trim() ? Number(prNumber.trim()) : undefined,
        token: prToken.trim() || undefined,
      });
      onImported({
        files: res.files,
        metadata: res.metadata,
        runAnalysisAfter: true,
      });
    } catch (err) {
      setPrError(err instanceof Error ? err.message : 'Unable to import pull request from GitHub.');
    } finally {
      setPrBusy(false);
    }
  };

  if (!open) return null;

  const isConnectedAndValid = Boolean(connection?.connected && connection.tokenValid);
  const effectiveStageIdx = importProgress?.stageIndex || 0;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/65 backdrop-blur-sm flex items-center justify-center p-3 sm:p-5"
      onClick={() => {
        if (!importing) onClose();
      }}
    >
      <div
        className="w-full max-w-5xl max-h-[90vh] flex flex-col rounded-2xl border border-zinc-200 dark:border-[#272D36] bg-white dark:bg-[#111419] shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Modal Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5 border-b border-zinc-200 dark:border-[#272D36] bg-zinc-50/70 dark:bg-[#0D1014]">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-zinc-900 dark:bg-white text-white dark:text-zinc-950 flex items-center justify-center shrink-0">
              <Github className="w-4.5 h-4.5" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-zinc-950 dark:text-white">
                Import Repository from GitHub
              </h2>
              <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                Browse personal & organization repositories, choose a branch, and open the full project in PRISM AI.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            {/* GitHub Account Connection Badge */}
            {connectingOAuth ? (
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-sky-500/30 bg-sky-500/10 text-[11px] text-sky-600 dark:text-sky-300">
                <Loader2 className="w-3 h-3 animate-spin" />
                <span>Connecting...</span>
              </span>
            ) : connLoading && !connection ? (
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-zinc-200 dark:border-[#272D36] text-[11px] text-zinc-500">
                <Loader2 className="w-3 h-3 animate-spin" />
                <span>Checking GitHub...</span>
              </span>
            ) : isConnectedAndValid && connection?.account ? (
              <div className="inline-flex items-center gap-2 px-2.5 py-1 rounded-xl border border-emerald-500/25 bg-emerald-500/10 text-[11px]">
                {connection.account.avatarUrl && (
                  <img
                    src={connection.account.avatarUrl}
                    alt={connection.account.login}
                    className="w-4 h-4 rounded-full"
                  />
                )}
                <span className="font-medium text-emerald-700 dark:text-emerald-300">
                  Connected · @{connection.account.login}
                </span>
                {connection.grantAccessUrl && (
                  <a
                    href={connection.grantAccessUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-0.5 text-[10px] text-zinc-600 dark:text-zinc-300 hover:underline"
                    title="Manage repository access on GitHub"
                  >
                    <span>Manage repository access</span>
                    <ExternalLink className="w-2.5 h-2.5" />
                  </a>
                )}
                <button
                  type="button"
                  disabled={connectingOAuth || importing}
                  onClick={() => void handleConnectGitHub()}
                  className="text-[10px] text-zinc-600 dark:text-zinc-300 hover:underline cursor-pointer disabled:opacity-40"
                  title="Reconnect GitHub account"
                >
                  Reconnect
                </button>
                <button
                  type="button"
                  disabled={disconnecting || importing}
                  onClick={() => void handleDisconnectGitHub()}
                  className="inline-flex items-center gap-1 text-zinc-500 hover:text-rose-600 dark:hover:text-rose-400 cursor-pointer disabled:opacity-40"
                  title="Disconnect GitHub account"
                  aria-label="Disconnect GitHub"
                >
                  <Unlink className="w-3 h-3" />
                </button>
              </div>
            ) : (
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-zinc-200 dark:border-[#272D36] text-[11px] text-zinc-500">
                <span>
                  {connection?.statusState === 'expired'
                    ? 'Connection expired'
                    : 'Not connected'}
                </span>
              </span>
            )}

            {/* Mode Switcher */}
            <div className="hidden sm:flex items-center rounded-xl border border-zinc-200 dark:border-[#272D36] p-0.5 bg-white dark:bg-[#111419]">
              <button
                type="button"
                disabled={importing}
                onClick={() => setActiveTab('browser')}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-medium transition-colors cursor-pointer ${
                  activeTab === 'browser'
                    ? 'bg-zinc-900 dark:bg-white text-white dark:text-zinc-950'
                    : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-white'
                }`}
              >
                Repositories
              </button>
              <button
                type="button"
                disabled={importing}
                onClick={() => setActiveTab('pull_request')}
                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium transition-colors cursor-pointer ${
                  activeTab === 'pull_request'
                    ? 'bg-zinc-900 dark:bg-white text-white dark:text-zinc-950'
                    : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-white'
                }`}
              >
                <GitPullRequest className="w-3 h-3" />
                <span>PR / URL</span>
              </button>
            </div>

            <button
              type="button"
              disabled={importing}
              onClick={onClose}
              aria-label="Close modal"
              className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-900 dark:hover:text-white cursor-pointer disabled:opacity-40"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Mobile Tab Switcher */}
        <div className="flex sm:hidden items-center gap-1 px-4 py-2 border-b border-zinc-200 dark:border-[#272D36] bg-zinc-50/40 dark:bg-[#0B0D10]">
          <button
            type="button"
            disabled={importing}
            onClick={() => setActiveTab('browser')}
            className={`flex-1 py-1.5 rounded-lg text-xs font-medium ${
              activeTab === 'browser'
                ? 'bg-zinc-900 dark:bg-white text-white dark:text-zinc-950'
                : 'text-zinc-500'
            }`}
          >
            Repositories
          </button>
          <button
            type="button"
            disabled={importing}
            onClick={() => setActiveTab('pull_request')}
            className={`flex-1 py-1.5 rounded-lg text-xs font-medium ${
              activeTab === 'pull_request'
                ? 'bg-zinc-900 dark:bg-white text-white dark:text-zinc-950'
                : 'text-zinc-500'
            }`}
          >
            Pull Request / URL
          </button>
        </div>

        {/* Main Modal Body */}
        <div className="flex-1 min-h-0 overflow-y-auto">
          {activeTab === 'pull_request' ? (
            <form onSubmit={handlePrSubmit} className="max-w-lg mx-auto p-6 space-y-4">
              <div>
                <h3 className="text-sm font-semibold text-zinc-900 dark:text-white">
                  Import Pull Request or Public Repository URL
                </h3>
                <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
                  Import changed files from a specific Pull Request for focused AI review, or use the Repositories tab for full project import.
                </p>
              </div>
              {prError && (
                <div className="flex items-start gap-2 rounded-xl border border-rose-500/25 bg-rose-500/10 px-3 py-2.5 text-xs text-rose-700 dark:text-rose-200">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{prError}</span>
                </div>
              )}
              <div>
                <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300 mb-1">
                  Repository URL or owner/repo
                </label>
                <input
                  type="text"
                  required
                  value={prRepoUrl}
                  onChange={(e) => setPrRepoUrl(e.target.value)}
                  placeholder="https://github.com/owner/repo"
                  className="w-full h-10 px-3 rounded-xl border border-zinc-200 dark:border-[#272D36] bg-zinc-50 dark:bg-[#0B0D10] text-sm text-zinc-900 dark:text-zinc-100 focus:outline-none focus:border-zinc-400"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300 mb-1">
                    Branch (optional)
                  </label>
                  <input
                    type="text"
                    value={prBranch}
                    onChange={(e) => setPrBranch(e.target.value)}
                    placeholder="main"
                    className="w-full h-10 px-3 rounded-xl border border-zinc-200 dark:border-[#272D36] bg-zinc-50 dark:bg-[#0B0D10] text-sm text-zinc-900 dark:text-zinc-100 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300 mb-1">
                    PR # (optional)
                  </label>
                  <input
                    type="number"
                    min={1}
                    value={prNumber}
                    onChange={(e) => setPrNumber(e.target.value)}
                    placeholder="42"
                    className="w-full h-10 px-3 rounded-xl border border-zinc-200 dark:border-[#272D36] bg-zinc-50 dark:bg-[#0B0D10] text-sm text-zinc-900 dark:text-zinc-100 focus:outline-none"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300 mb-1">
                  Optional Personal Token (only if not connected via GitHub OAuth)
                </label>
                <input
                  type="password"
                  autoComplete="off"
                  value={prToken}
                  onChange={(e) => setPrToken(e.target.value)}
                  placeholder="ghp_... (kept in memory for this request only)"
                  className="w-full h-10 px-3 rounded-xl border border-zinc-200 dark:border-[#272D36] bg-zinc-50 dark:bg-[#0B0D10] text-sm font-mono-dev text-zinc-900 dark:text-zinc-100 focus:outline-none"
                />
              </div>
              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={onClose}
                  className="px-4 h-10 rounded-xl border border-zinc-200 dark:border-[#272D36] text-xs font-medium text-zinc-700 dark:text-zinc-300 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={prBusy || !prRepoUrl.trim()}
                  className="inline-flex items-center gap-2 px-4 h-10 rounded-xl bg-zinc-900 dark:bg-white text-white dark:text-zinc-950 text-xs font-medium disabled:opacity-50 cursor-pointer"
                >
                  {prBusy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>{prBusy ? 'Importing PR...' : 'Import Pull Request'}</span>
                </button>
              </div>
            </form>
          ) : importing || (importProgress && importError) ? (
            /* 7-Stage Real SSE Progress Panel */
            <div className="max-w-2xl mx-auto p-6 space-y-5">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <h3 className="text-base font-semibold text-zinc-950 dark:text-white">
                    {importError
                      ? 'Import Interrupted'
                      : `Importing ${selectedRepo?.fullName} (${selectedBranch})`}
                  </h3>
                  <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
                    {importProgress?.detail || 'Executing GitHub repository tree transfer...'}
                  </p>
                </div>
                {importing && (
                  <button
                    type="button"
                    onClick={handleCancelImport}
                    className="px-3 py-1.5 rounded-xl border border-zinc-200 dark:border-[#272D36] text-xs font-medium text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-white/[0.06] cursor-pointer"
                  >
                    Cancel
                  </button>
                )}
              </div>

              {/* Real Operation Counters */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                <div className="rounded-xl border border-zinc-200 dark:border-[#272D36] bg-zinc-50 dark:bg-[#0D1014] px-3 py-2.5">
                  <p className="text-[11px] text-zinc-500 dark:text-zinc-400">Files Discovered</p>
                  <p className="mt-0.5 text-lg font-semibold text-zinc-950 dark:text-white tabular-nums">
                    {importProgress?.filesDiscovered ?? 0}
                  </p>
                </div>
                <div className="rounded-xl border border-zinc-200 dark:border-[#272D36] bg-zinc-50 dark:bg-[#0D1014] px-3 py-2.5">
                  <p className="text-[11px] text-zinc-500 dark:text-zinc-400">Files Downloaded</p>
                  <p className="mt-0.5 text-lg font-semibold text-zinc-950 dark:text-white tabular-nums">
                    {importProgress?.filesDownloaded ?? 0}
                  </p>
                </div>
                <div className="rounded-xl border border-zinc-200 dark:border-[#272D36] bg-zinc-50 dark:bg-[#0D1014] px-3 py-2.5">
                  <p className="text-[11px] text-zinc-500 dark:text-zinc-400">Folders Created</p>
                  <p className="mt-0.5 text-lg font-semibold text-zinc-950 dark:text-white tabular-nums">
                    {importProgress?.foldersCreated ?? 0}
                  </p>
                </div>
                <div className="rounded-xl border border-zinc-200 dark:border-[#272D36] bg-zinc-50 dark:bg-[#0D1014] px-3 py-2.5">
                  <p className="text-[11px] text-zinc-500 dark:text-zinc-400">Skipped / Errors</p>
                  <p className="mt-0.5 text-lg font-semibold text-zinc-950 dark:text-white tabular-nums">
                    {importProgress?.skippedCount ?? 0} / {importProgress?.fileErrors.length ?? 0}
                  </p>
                </div>
              </div>

              {/* 7 Stages */}
              <div className="rounded-2xl border border-zinc-200 dark:border-[#272D36] bg-zinc-50/60 dark:bg-[#0D1014] divide-y divide-zinc-200/70 dark:divide-[#272D36]">
                {IMPORT_STAGES.map((st, idx) => {
                  const stageNum = idx + 1;
                  const isDone =
                    !importError &&
                    (effectiveStageIdx > stageNum || importProgress?.type === 'done');
                  const isActive =
                    !importError &&
                    effectiveStageIdx === stageNum &&
                    importProgress?.type !== 'done';
                  const isFailed = Boolean(importError && effectiveStageIdx === stageNum);

                  return (
                    <div key={st.id} className="flex items-center justify-between gap-3 px-4 py-2.5">
                      <div className="flex items-center gap-3">
                        <span className="w-5 h-5 flex items-center justify-center shrink-0">
                          {isDone ? (
                            <CheckCircle2 className="w-4 h-4 text-emerald-500" />
                          ) : isFailed ? (
                            <AlertCircle className="w-4 h-4 text-rose-500" />
                          ) : isActive ? (
                            <Loader2 className="w-4 h-4 animate-spin text-sky-500" />
                          ) : (
                            <span className="w-2 h-2 rounded-full bg-zinc-300 dark:bg-zinc-700" />
                          )}
                        </span>
                        <span
                          className={`text-xs font-medium ${
                            isDone || isActive
                              ? 'text-zinc-950 dark:text-white'
                              : 'text-zinc-400 dark:text-zinc-500'
                          }`}
                        >
                          {stageNum}. {st.label}
                        </span>
                      </div>
                      <span className="text-[11px] text-zinc-400">
                        {isDone ? 'Completed' : isFailed ? 'Failed' : isActive ? 'In progress' : 'Pending'}
                      </span>
                    </div>
                  );
                })}
              </div>

              {(importProgress?.fileErrors.length ?? 0) > 0 && (
                <div className="rounded-xl border border-amber-500/25 bg-amber-500/10 p-3 space-y-1.5">
                  <p className="text-xs font-medium text-amber-800 dark:text-amber-200">
                    Some files could not be downloaded:
                  </p>
                  <ul className="space-y-1 max-h-28 overflow-y-auto text-[11px] text-amber-700 dark:text-amber-300 font-mono-dev">
                    {importProgress?.fileErrors.map((fe) => (
                      <li key={fe.path}>
                        {fe.path}: {fe.reason}
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {importError && (
                <div className="rounded-xl border border-rose-500/25 bg-rose-500/10 p-4 space-y-3">
                  <div className="flex items-start gap-2 text-xs text-rose-700 dark:text-rose-200">
                    <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                    <div>
                      <p className="font-semibold">Import failed</p>
                      <p className="mt-0.5">{importError.message}</p>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setImportError(null);
                        setImportProgress(null);
                      }}
                      className="px-3 py-1.5 rounded-lg border border-zinc-300 dark:border-[#272D36] bg-white dark:bg-[#111419] text-xs font-medium text-zinc-800 dark:text-zinc-200 cursor-pointer"
                    >
                      Back to Repository
                    </button>
                    {importError.actionUrl && (
                      <a
                        href={importError.actionUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-900 dark:bg-white text-white dark:text-zinc-950 text-xs font-medium"
                      >
                        <span>Install / Grant Access</span>
                        <ExternalLink className="w-3 h-3" />
                      </a>
                    )}
                    <button
                      type="button"
                      onClick={() => void handleStartImport()}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-900 dark:bg-white text-white dark:text-zinc-950 text-xs font-medium cursor-pointer"
                    >
                      <RefreshCw className="w-3 h-3" />
                      <span>Retry Import</span>
                    </button>
                  </div>
                </div>
              )}
            </div>
          ) : !isConnectedAndValid ? (
            /* State A: Disconnected / Connect GitHub */
            <div className="max-w-lg mx-auto px-6 py-12 text-center space-y-5">
              <div className="w-14 h-14 mx-auto rounded-2xl border border-zinc-200 dark:border-[#272D36] bg-zinc-50 dark:bg-[#0D1014] flex items-center justify-center">
                <Github className="w-7 h-7 text-zinc-900 dark:text-white" />
              </div>

              <div className="space-y-1.5">
                <span
                  className={`inline-flex items-center px-2.5 py-0.5 rounded-md border text-[11px] font-medium ${
                    connectingOAuth
                      ? 'border-sky-500/30 bg-sky-500/10 text-sky-700 dark:text-sky-300'
                      : connection?.statusState === 'expired' ||
                          connError?.code === 'GITHUB_TOKEN_EXPIRED' ||
                          connError?.code === 'SESSION_EXPIRED'
                        ? 'border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300'
                        : connError
                          ? 'border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300'
                          : 'border-zinc-200 dark:border-[#272D36] bg-zinc-50 dark:bg-[#111419] text-zinc-600 dark:text-zinc-300'
                  }`}
                >
                  {connectingOAuth
                    ? 'Connecting'
                    : connection?.statusState === 'expired' ||
                        connError?.code === 'GITHUB_TOKEN_EXPIRED' ||
                        connError?.code === 'SESSION_EXPIRED'
                      ? 'Reconnect required'
                      : connError
                        ? 'Authorization failed'
                        : 'Not connected'}
                </span>
                <h3 className="text-base font-semibold text-zinc-950 dark:text-white">
                  {connection?.statusState === 'expired' ||
                  connError?.code === 'GITHUB_TOKEN_EXPIRED' ||
                  connError?.code === 'SESSION_EXPIRED'
                    ? 'Your GitHub authorization expired. Reconnect to continue.'
                    : connError
                      ? 'GitHub authorization could not be completed.'
                      : 'Connect your GitHub account to import repositories.'}
                </h3>
                <p className="text-xs text-zinc-500 dark:text-zinc-400 leading-relaxed">
                  Authorize PRISM AI separately from your PRISM AI login session. You will return directly to this dialog to browse public & private repositories, choose branches, and import full source trees.
                </p>
              </div>

              {connError && (
                <div className="text-left rounded-xl border border-rose-500/25 bg-rose-500/10 p-3.5 space-y-2 text-xs text-rose-700 dark:text-rose-200">
                  <div className="flex items-start gap-2">
                    <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                    <span>{connError.message}</span>
                  </div>
                  {(connError.callbackUrl || connection?.callbackUrl) && (
                    <div className="rounded-lg bg-black/5 dark:bg-black/30 px-2.5 py-2 text-[11px] font-mono-dev break-all">
                      Callback URL: {connError.callbackUrl || connection?.callbackUrl}
                    </div>
                  )}
                </div>
              )}

              <div className="flex flex-wrap items-center justify-center gap-2.5">
                <button
                  type="button"
                  disabled={connectingOAuth || connLoading}
                  onClick={() => void handleConnectGitHub()}
                  className="inline-flex items-center gap-2 px-5 h-11 rounded-xl bg-zinc-900 hover:bg-zinc-800 dark:bg-white dark:hover:bg-zinc-100 text-white dark:text-zinc-950 text-xs font-semibold transition-colors cursor-pointer disabled:opacity-50"
                >
                  {connectingOAuth ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Github className="w-4 h-4" />
                  )}
                  <span>
                    {connectingOAuth
                      ? 'Connecting...'
                      : connection?.statusState === 'expired'
                        ? 'Reconnect GitHub'
                        : 'Connect GitHub'}
                  </span>
                </button>

                {connection?.installUrl && (
                  <a
                    href={connection.installUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1.5 px-4 h-11 rounded-xl border border-zinc-200 dark:border-[#272D36] text-xs font-medium text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-white/[0.06]"
                  >
                    <span>Install GitHub App</span>
                    <ExternalLink className="w-3.5 h-3.5" />
                  </a>
                )}

                {connection && !connection.tokenValid && connection.connected && (
                  <button
                    type="button"
                    onClick={() => void loadConnection()}
                    className="inline-flex items-center gap-1.5 px-4 h-11 rounded-xl border border-zinc-200 dark:border-[#272D36] text-xs font-medium text-zinc-700 dark:text-zinc-200 cursor-pointer"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>Retry</span>
                  </button>
                )}
              </div>

              <p className="text-[11px] text-zinc-400">
                Supports Google, Microsoft, Apple, Email, and GitHub PRISM AI sessions without logging out.
              </p>
            </div>
          ) : (
            /* State B: Connected Repository Browser + Detail & Branch Selection */
            <div className="flex flex-col">
              {connection?.githubAppConfigured && connection.hasInstallation === false && (
                <div className="px-4 py-3 border-b border-amber-500/25 bg-amber-500/10 flex flex-wrap items-center justify-between gap-2.5 text-xs text-amber-800 dark:text-amber-200">
                  <div className="flex items-start gap-2 min-w-0">
                    <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-500" />
                    <div>
                      <p className="font-semibold">
                        GitHub App installation required for repository access
                      </p>
                      <p className="text-[11px] opacity-90">
                        Install {connection.appSlug ? `@${connection.appSlug}` : 'PRISMAI001'} on your GitHub account or organization to authorize private & selected repositories, then click Refresh.
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    {connection.installUrl && (
                      <a
                        href={connection.installUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-900 dark:bg-white text-white dark:text-zinc-950 font-medium hover:opacity-90"
                      >
                        <span>Install GitHub App</span>
                        <ExternalLink className="w-3 h-3" />
                      </a>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        void loadConnection().then(() => void loadRepos());
                      }}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-amber-500/35 hover:bg-amber-500/15 font-medium cursor-pointer"
                    >
                      <RefreshCw className="w-3 h-3" />
                      <span>Refresh</span>
                    </button>
                  </div>
                </div>
              )}

              {connection?.installationAccounts &&
                connection.installationAccounts.length > 0 &&
                connection.installationAccounts.every((inst) => inst.suspended) && (
                  <div className="px-4 py-3 border-b border-rose-500/25 bg-rose-500/10 flex flex-wrap items-center justify-between gap-2.5 text-xs text-rose-700 dark:text-rose-200">
                    <div className="flex items-start gap-2 min-w-0">
                      <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-500" />
                      <div>
                        <p className="font-semibold">GitHub App installation is suspended</p>
                        <p className="text-[11px] opacity-90">
                          Unsuspend the GitHub App installation in your GitHub settings to restore repository access.
                        </p>
                      </div>
                    </div>
                    {connection.installUrl && (
                      <a
                        href={connection.installUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-zinc-900 dark:bg-white text-white dark:text-zinc-950 font-medium"
                      >
                        <span>Manage Installation</span>
                        <ExternalLink className="w-3 h-3" />
                      </a>
                    )}
                  </div>
                )}

              <div className="grid grid-cols-1 lg:grid-cols-[1.15fr_1fr] min-h-[460px]">
              {/* Left: Repository Picker */}
              <div
                className={`flex flex-col border-b lg:border-b-0 lg:border-r border-zinc-200 dark:border-[#272D36] ${
                  selectedRepo ? 'hidden lg:flex' : 'flex'
                }`}
              >
                {/* Filters Bar */}
                <div className="p-3.5 border-b border-zinc-200 dark:border-[#272D36] space-y-2.5 bg-zinc-50/40 dark:bg-[#0D1014]/60">
                  <div className="flex items-center gap-2">
                    <div className="relative flex-1">
                      <Search className="w-3.5 h-3.5 text-zinc-400 absolute left-3 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        value={searchInput}
                        onChange={(e) => setSearchInput(e.target.value)}
                        placeholder="Search repositories by name..."
                        className="w-full h-9 pl-8 pr-3 rounded-xl border border-zinc-200 dark:border-[#272D36] bg-white dark:bg-[#111419] text-xs text-zinc-900 dark:text-zinc-100 focus:outline-none focus:border-zinc-400"
                      />
                    </div>
                    <button
                      type="button"
                      onClick={() => void loadRepos()}
                      disabled={reposLoading}
                      aria-label="Refresh repositories"
                      className="h-9 px-2.5 rounded-xl border border-zinc-200 dark:border-[#272D36] bg-white dark:bg-[#111419] text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-white/[0.06] cursor-pointer disabled:opacity-50"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${reposLoading ? 'animate-spin' : ''}`} />
                    </button>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                    <div className="flex items-center gap-1">
                      {(['all', 'public', 'private'] as const).map((vis) => (
                        <button
                          key={vis}
                          type="button"
                          onClick={() => {
                            setVisibilityFilter(vis);
                            setPage(1);
                          }}
                          className={`px-2 py-1 rounded-lg capitalize font-medium cursor-pointer ${
                            visibilityFilter === vis
                              ? 'bg-zinc-900 dark:bg-white text-white dark:text-zinc-950'
                              : 'text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-200'
                          }`}
                        >
                          {vis}
                        </button>
                      ))}
                    </div>

                    <div className="flex items-center gap-1">
                      {(
                        [
                          { id: 'all', label: 'All Owners' },
                          { id: 'personal', label: 'Personal' },
                          { id: 'organization', label: 'Organizations' },
                        ] as const
                      ).map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => {
                            setOwnerFilter(opt.id);
                            setPage(1);
                          }}
                          className={`px-2 py-1 rounded-lg font-medium cursor-pointer ${
                            ownerFilter === opt.id
                              ? 'bg-zinc-200 dark:bg-white/15 text-zinc-900 dark:text-white'
                              : 'text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-200'
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                {/* Repository List */}
                <div className="flex-1 overflow-y-auto divide-y divide-zinc-100 dark:divide-[#1F242C]">
                  {reposLoading && repos.length === 0 ? (
                    <div className="p-4 space-y-2.5">
                      {Array.from({ length: 5 }).map((_, i) => (
                        <div
                          key={i}
                          className="h-16 rounded-xl bg-zinc-100 dark:bg-white/[0.04] animate-pulse"
                        />
                      ))}
                    </div>
                  ) : reposError ? (
                    <div className="p-5 space-y-3">
                      <div className="rounded-xl border border-rose-500/25 bg-rose-500/10 p-3.5 text-xs text-rose-700 dark:text-rose-200 space-y-2">
                        <div className="flex items-start gap-2">
                          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                          <span>{reposError.message}</span>
                        </div>
                        <div className="flex flex-wrap gap-2">
                          <button
                            type="button"
                            onClick={() => void loadRepos()}
                            className="px-2.5 py-1 rounded-lg bg-white dark:bg-[#111419] border border-zinc-200 dark:border-[#272D36] text-zinc-800 dark:text-zinc-200 font-medium cursor-pointer"
                          >
                            Retry
                          </button>
                          {(reposError.code === 'GITHUB_TOKEN_EXPIRED' ||
                            reposError.code === 'GITHUB_NOT_CONNECTED') && (
                            <button
                              type="button"
                              onClick={() => void handleConnectGitHub()}
                              className="px-2.5 py-1 rounded-lg bg-zinc-900 dark:bg-white text-white dark:text-zinc-950 font-medium cursor-pointer"
                            >
                              Reconnect GitHub
                            </button>
                          )}
                          {reposError.actionUrl && (
                            <a
                              href={reposError.actionUrl}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-zinc-900 dark:bg-white text-white dark:text-zinc-950 font-medium"
                            >
                              <span>Grant Access</span>
                              <ExternalLink className="w-3 h-3" />
                            </a>
                          )}
                        </div>
                      </div>
                    </div>
                  ) : repos.length === 0 ? (
                    <div className="p-8 text-center space-y-3">
                      <FolderTree className="w-7 h-7 mx-auto text-zinc-400" />
                      <div>
                        <p className="text-xs font-medium text-zinc-800 dark:text-zinc-200">
                          No repositories match your current filter.
                        </p>
                        <p className="mt-1 text-[11px] text-zinc-500">
                          Try clearing your search or granting organization/private repository access on GitHub.
                        </p>
                      </div>
                      <div className="flex flex-wrap justify-center gap-2">
                        {(debouncedSearch || visibilityFilter !== 'all' || ownerFilter !== 'all') && (
                          <button
                            type="button"
                            onClick={() => {
                              setSearchInput('');
                              setVisibilityFilter('all');
                              setOwnerFilter('all');
                              setPage(1);
                            }}
                            className="px-3 py-1.5 rounded-lg border border-zinc-200 dark:border-[#272D36] text-[11px] font-medium text-zinc-700 dark:text-zinc-200 cursor-pointer"
                          >
                            Clear Filters
                          </button>
                        )}
                        {connection?.grantAccessUrl && (
                          <a
                            href={connection.grantAccessUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-zinc-900 dark:bg-white text-white dark:text-zinc-950 text-[11px] font-medium"
                          >
                            <span>Install / Grant Access</span>
                            <ExternalLink className="w-3 h-3" />
                          </a>
                        )}
                      </div>
                    </div>
                  ) : (
                    repos.map((repo) => {
                      const active = selectedRepo?.id === repo.id;
                      return (
                        <button
                          key={repo.id}
                          type="button"
                          onClick={() => void loadRepoDetails(repo)}
                          className={`w-full text-left px-4 py-3 transition-colors cursor-pointer ${
                            active
                              ? 'bg-sky-500/10 dark:bg-sky-500/15'
                              : 'hover:bg-zinc-50 dark:hover:bg-white/[0.03]'
                          }`}
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5 flex-wrap">
                                {repo.ownerType === 'Organization' ? (
                                  <Building2 className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                                ) : (
                                  <User className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                                )}
                                <span className="text-xs font-semibold text-zinc-950 dark:text-white truncate">
                                  {repo.fullName}
                                </span>
                                <span
                                  className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-medium ${
                                    repo.private
                                      ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                                      : 'bg-zinc-100 dark:bg-white/10 text-zinc-600 dark:text-zinc-300'
                                  }`}
                                >
                                  {repo.private ? (
                                    <Lock className="w-2.5 h-2.5" />
                                  ) : (
                                    <Globe className="w-2.5 h-2.5" />
                                  )}
                                  <span className="capitalize">{repo.visibility}</span>
                                </span>
                              </div>
                              {repo.description && (
                                <p className="mt-1 text-[11px] text-zinc-500 dark:text-zinc-400 line-clamp-2">
                                  {repo.description}
                                </p>
                              )}
                              <div className="mt-1.5 flex flex-wrap items-center gap-3 text-[11px] text-zinc-400">
                                {repo.language && <span>{repo.language}</span>}
                                <span className="inline-flex items-center gap-1">
                                  <GitBranch className="w-3 h-3" />
                                  <span>{repo.defaultBranch}</span>
                                </span>
                                <span>Updated {formatRelativeDate(repo.updatedAt)}</span>
                              </div>
                            </div>
                          </div>
                        </button>
                      );
                    })
                  )}
                </div>

                {/* Pagination */}
                <div className="flex items-center justify-between px-4 py-2.5 border-t border-zinc-200 dark:border-[#272D36] bg-zinc-50/50 dark:bg-[#0D1014]/60 text-[11px]">
                  <span className="text-zinc-500">Page {page}</span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={page <= 1 || reposLoading}
                      onClick={() => setPage((p) => Math.max(1, p - 1))}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-zinc-200 dark:border-[#272D36] text-zinc-700 dark:text-zinc-300 disabled:opacity-40 cursor-pointer"
                    >
                      <ChevronLeft className="w-3.5 h-3.5" />
                      <span>Prev</span>
                    </button>
                    <button
                      type="button"
                      disabled={!hasNextPage || reposLoading}
                      onClick={() => setPage((p) => p + 1)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-zinc-200 dark:border-[#272D36] text-zinc-700 dark:text-zinc-300 disabled:opacity-40 cursor-pointer"
                    >
                      <span>Next</span>
                      <ChevronRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              </div>

              {/* Right: Repository Detail & Branch Selector */}
              <div className={`flex flex-col p-5 ${selectedRepo ? 'flex' : 'hidden lg:flex'}`}>
                {!selectedRepo ? (
                  <div className="flex-1 flex flex-col items-center justify-center text-center px-4 space-y-2.5">
                    <div className="w-11 h-11 rounded-2xl border border-zinc-200 dark:border-[#272D36] flex items-center justify-center text-zinc-400">
                      <FileCode2 className="w-5 h-5" />
                    </div>
                    <p className="text-xs font-medium text-zinc-800 dark:text-zinc-200">
                      Select a repository to inspect details
                    </p>
                    <p className="text-[11px] text-zinc-500 max-w-xs">
                      Choose any personal or organization repository on the left to load its branches, latest commit, and import into PRISM AI.
                    </p>
                  </div>
                ) : (
                  <div className="flex-1 flex flex-col space-y-4">
                    <button
                      type="button"
                      onClick={() => setSelectedRepo(null)}
                      className="lg:hidden inline-flex items-center gap-1 text-xs font-medium text-zinc-500 hover:text-zinc-900 dark:hover:text-white self-start cursor-pointer"
                    >
                      <ArrowLeft className="w-3.5 h-3.5" />
                      <span>All Repositories</span>
                    </button>

                    <div className="space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <h3 className="text-sm font-semibold text-zinc-950 dark:text-white truncate">
                          {selectedRepo.fullName}
                        </h3>
                        <a
                          href={selectedRepo.htmlUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 text-[11px] text-zinc-500 hover:text-zinc-900 dark:hover:text-white shrink-0"
                        >
                          <span>GitHub</span>
                          <ExternalLink className="w-3 h-3" />
                        </a>
                      </div>
                      <div className="flex flex-wrap items-center gap-2 text-[11px] text-zinc-500 dark:text-zinc-400">
                        <span>Owner: {selectedRepo.ownerLogin}</span>
                        <span>·</span>
                        <span className="capitalize">Visibility: {selectedRepo.visibility}</span>
                        <span>·</span>
                        <span>Default branch: {selectedRepo.defaultBranch}</span>
                        <span>·</span>
                        <span>Updated {formatRelativeDate(selectedRepo.updatedAt)}</span>
                      </div>
                    </div>

                    {detailsLoading ? (
                      <div className="flex-1 flex items-center justify-center py-8 text-xs text-zinc-500 gap-2">
                        <Loader2 className="w-4 h-4 animate-spin" />
                        <span>Loading branches & latest commits...</span>
                      </div>
                    ) : detailsError ? (
                      <div className="rounded-xl border border-rose-500/25 bg-rose-500/10 p-4 space-y-2.5 text-xs text-rose-700 dark:text-rose-200">
                        <div className="flex items-start gap-2">
                          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                          <span>{detailsError.message}</span>
                        </div>
                        <div className="flex flex-wrap gap-2">
                          {detailsError.actionUrl && (
                            <a
                              href={detailsError.actionUrl}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-zinc-900 dark:bg-white text-white dark:text-zinc-950 font-medium"
                            >
                              <span>Install / Grant Access</span>
                              <ExternalLink className="w-3 h-3" />
                            </a>
                          )}
                          <button
                            type="button"
                            onClick={() => void loadRepoDetails(selectedRepo)}
                            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-zinc-300 dark:border-[#272D36] bg-white dark:bg-[#111419] font-medium cursor-pointer"
                          >
                            <RefreshCw className="w-3 h-3" />
                            <span>Re-check Access</span>
                          </button>
                        </div>
                      </div>
                    ) : repoDetails ? (
                      <>
                        {/* Private Repo Access Badge / Warning */}
                        {repoDetails.accessIssue ? (
                          <div className="rounded-xl border border-amber-500/25 bg-amber-500/10 p-3 text-xs text-amber-800 dark:text-amber-200 space-y-2">
                            <div className="flex items-start gap-2">
                              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                              <span>{repoDetails.accessIssue.message}</span>
                            </div>
                            {repoDetails.accessIssue.actionUrl && (
                              <a
                                href={repoDetails.accessIssue.actionUrl}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-zinc-900 dark:bg-white text-white dark:text-zinc-950 text-[11px] font-medium"
                              >
                                <span>Install / Grant Access</span>
                                <ExternalLink className="w-3 h-3" />
                              </a>
                            )}
                          </div>
                        ) : selectedRepo.private ? (
                          <div className="flex items-center gap-2 px-3 py-2 rounded-xl border border-emerald-500/25 bg-emerald-500/10 text-[11px] text-emerald-700 dark:text-emerald-300">
                            <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
                            <span>Private repository access verified via your GitHub authorization.</span>
                          </div>
                        ) : null}

                        {/* Branch Selector */}
                        <div className="space-y-1.5">
                          <label
                            htmlFor="gh-import-branch-select"
                            className="flex items-center justify-between text-xs font-medium text-zinc-700 dark:text-zinc-300"
                          >
                            <span className="inline-flex items-center gap-1.5">
                              <GitBranch className="w-3.5 h-3.5" />
                              <span>Branch to Import ({repoDetails.branches.length} available)</span>
                            </span>
                          </label>
                          <select
                            id="gh-import-branch-select"
                            value={selectedBranch}
                            onChange={(e) => void handleBranchChange(e.target.value)}
                            disabled={repoDetails.branches.length === 0}
                            className="w-full h-10 px-3 rounded-xl border border-zinc-200 dark:border-[#272D36] bg-zinc-50 dark:bg-[#0D1014] text-xs font-medium text-zinc-900 dark:text-zinc-100 focus:outline-none cursor-pointer"
                          >
                            {repoDetails.branches.length === 0 ? (
                              <option value="">No branches available (empty repo)</option>
                            ) : (
                              repoDetails.branches.map((br) => (
                                <option key={br.name} value={br.name}>
                                  {br.name}
                                  {br.name === repoDetails.repo.defaultBranch ? ' (default)' : ''}
                                  {br.protected ? ' · protected' : ''}
                                </option>
                              ))
                            )}
                          </select>
                        </div>

                        {/* Latest Commit Card */}
                        <div className="rounded-xl border border-zinc-200 dark:border-[#272D36] bg-zinc-50/70 dark:bg-[#0D1014] p-3 space-y-2">
                          <div className="flex items-center justify-between text-[11px] font-medium text-zinc-500">
                            <span className="inline-flex items-center gap-1">
                              <GitCommitHorizontal className="w-3.5 h-3.5" />
                              <span>Latest Commit on {selectedBranch || 'branch'}</span>
                            </span>
                            {commitsLoading && <Loader2 className="w-3 h-3 animate-spin" />}
                          </div>
                          {branchCommits[0] ? (
                            <div className="space-y-1">
                              <p className="text-xs font-medium text-zinc-900 dark:text-zinc-100 line-clamp-2">
                                {branchCommits[0].message}
                              </p>
                              <div className="flex items-center gap-2 text-[11px] text-zinc-500">
                                <span className="font-mono-dev px-1.5 py-0.5 rounded bg-zinc-200/70 dark:bg-white/10 text-zinc-700 dark:text-zinc-300">
                                  {branchCommits[0].shortSha}
                                </span>
                                <span>{branchCommits[0].authorName}</span>
                                <span>·</span>
                                <span>{formatRelativeDate(branchCommits[0].date)}</span>
                              </div>
                            </div>
                          ) : (
                            <p className="text-[11px] text-zinc-400">No commits loaded for this branch.</p>
                          )}
                        </div>

                        {/* Post-import analysis option */}
                        <label className="flex items-start gap-2.5 px-3 py-2.5 rounded-xl border border-zinc-200 dark:border-[#272D36] cursor-pointer hover:bg-zinc-50 dark:hover:bg-white/[0.02]">
                          <input
                            type="checkbox"
                            checked={runAnalysisAfter}
                            onChange={(e) => setRunAnalysisAfter(e.target.checked)}
                            className="mt-0.5 rounded accent-zinc-900 dark:accent-white"
                          />
                          <div className="text-[11px]">
                            <p className="font-medium text-zinc-800 dark:text-zinc-200 flex items-center gap-1">
                              <Sparkles className="w-3 h-3 text-sky-500" />
                              <span>Run Multi-Agent Code Review automatically after import</span>
                            </p>
                            <p className="text-zinc-500">
                              You can also run “Analyze Imported Project” anytime from PRISM AI.
                            </p>
                          </div>
                        </label>

                        <div className="mt-auto pt-2 flex items-center justify-end gap-2">
                          <button
                            type="button"
                            onClick={onClose}
                            className="px-3.5 h-10 rounded-xl border border-zinc-200 dark:border-[#272D36] text-xs font-medium text-zinc-700 dark:text-zinc-300 cursor-pointer"
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            disabled={
                              !selectedBranch ||
                              repoDetails.branches.length === 0 ||
                              repoDetails.accessIssue?.code === 'GITHUB_EMPTY_REPO'
                            }
                            onClick={() => void handleStartImport()}
                            className="inline-flex items-center gap-2 px-4 h-10 rounded-xl bg-zinc-900 hover:bg-zinc-800 dark:bg-white dark:hover:bg-zinc-100 text-white dark:text-zinc-950 text-xs font-semibold cursor-pointer disabled:opacity-45"
                          >
                            <Check className="w-3.5 h-3.5" />
                            <span>Import Repository</span>
                          </button>
                        </div>
                      </>
                    ) : null}
                  </div>
                )}
              </div>
            </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
