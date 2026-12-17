import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  ChevronRight,
  Code2,
  FileArchive,
  FileCode2,
  FileDiff,
  FolderGit2,
  GitBranch,
  GitCommit,
  GitPullRequest,
  Link2,
  Loader2,
  Paperclip,
  Search,
  ShieldCheck,
  Trash2,
  Unlink,
  Upload,
  X,
} from 'lucide-react';
import type {
  GitHubBranchSummary,
  GitHubCommitSummary,
  GitHubConnectionStatus,
  GitHubPullRequestSummary,
  GitHubRepoSummary,
  ImportedFileEntry,
  ImportedWorkspaceDetail,
  ImportedWorkspaceSummary,
} from '../../types/contracts';
import {
  attachDiffImport,
  deleteImport,
  fetchGitHubBranches,
  fetchGitHubCommits,
  fetchGitHubPulls,
  fetchGitHubRepos,
  getGitHubConnectUrl,
  getGitHubStatus,
  getImportDetail,
  importGitHubSource,
  listImports,
  pasteCodeImport,
  uploadFilesImport,
  uploadZipImport,
  disconnectGitHub,
} from '../../services/reviewService';

export type PlusImportTab = 'github' | 'zip' | 'files' | 'diff' | 'paste' | 'existing';

interface PlusImportModalProps {
  open: boolean;
  initialTab: PlusImportTab;
  onClose: () => void;
  onAttachToChat: (importDetail: ImportedWorkspaceDetail, selectedPaths: string[]) => void;
  onRunCodeReview: (importDetail: ImportedWorkspaceDetail, selectedPaths: string[]) => void;
}

const TAB_ITEMS: Array<{ id: PlusImportTab; label: string; Icon: React.FC<{ className?: string }> }> = [
  { id: 'github', label: 'GitHub', Icon: FolderGit2 },
  { id: 'zip', label: 'Project ZIP', Icon: FileArchive },
  { id: 'files', label: 'Source Files', Icon: Upload },
  { id: 'diff', label: 'Code Diff', Icon: FileDiff },
  { id: 'paste', label: 'Paste Code', Icon: Code2 },
  { id: 'existing', label: 'Imported', Icon: FileCode2 },
];

export const PlusImportModal: React.FC<PlusImportModalProps> = ({
  open,
  initialTab,
  onClose,
  onAttachToChat,
  onRunCodeReview,
}) => {
  const [activeTab, setActiveTab] = useState<PlusImportTab>(initialTab);
  const [error, setError] = useState<string | null>(null);
  const [busyMessage, setBusyMessage] = useState<string | null>(null);

  // GitHub state
  const [ghStatus, setGhStatus] = useState<GitHubConnectionStatus | null>(null);
  const [repoQuery, setRepoQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [repos, setRepos] = useState<GitHubRepoSummary[]>([]);
  const [repoPage, setRepoPage] = useState(1);
  const [hasMoreRepos, setHasMoreRepos] = useState(false);
  const [reposLoading, setReposLoading] = useState(false);

  const [selectedRepo, setSelectedRepo] = useState<string>('');
  const [directRepoInput, setDirectRepoInput] = useState<string>('');
  const [branches, setBranches] = useState<GitHubBranchSummary[]>([]);
  const [selectedBranch, setSelectedBranch] = useState<string>('');
  const [commits, setCommits] = useState<GitHubCommitSummary[]>([]);
  const [selectedCommit, setSelectedCommit] = useState<string>('');
  const [pulls, setPulls] = useState<GitHubPullRequestSummary[]>([]);
  const [selectedPr, setSelectedPr] = useState<number | ''>('');
  const [metaLoading, setMetaLoading] = useState(false);

  // Diff & paste state
  const [diffLabel, setDiffLabel] = useState('');
  const [diffText, setDiffText] = useState('');
  const [pasteFilename, setPasteFilename] = useState('snippet.ts');
  const [pasteText, setPasteText] = useState('');

  // Existing imports list + active file tree inspector
  const [savedImports, setSavedImports] = useState<ImportedWorkspaceSummary[]>([]);
  const [loadingImports, setLoadingImports] = useState(false);
  const [activeImport, setActiveImport] = useState<ImportedWorkspaceDetail | null>(null);
  const [selectedPaths, setSelectedPaths] = useState<Set<string>>(new Set());
  const [fileSearch, setFileSearch] = useState('');
  const [previewFile, setPreviewFile] = useState<ImportedFileEntry | null>(null);

  const zipInputRef = useRef<HTMLInputElement | null>(null);
  const filesInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (open) {
      setActiveTab(initialTab);
      setError(null);
    }
  }, [open, initialTab]);

  // Debounce repository search
  useEffect(() => {
    const id = window.setTimeout(() => {
      setDebouncedQuery(repoQuery.trim());
      setRepoPage(1);
    }, 320);
    return () => window.clearTimeout(id);
  }, [repoQuery]);

  const refreshGitHubStatus = useCallback(async () => {
    try {
      const status = await getGitHubStatus();
      setGhStatus(status);
    } catch {
      // Non-fatal
    }
  }, []);

  const refreshImportsList = useCallback(async () => {
    setLoadingImports(true);
    try {
      const res = await listImports();
      setSavedImports(res.imports || []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load imported projects.');
    } finally {
      setLoadingImports(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    void refreshGitHubStatus();
    void refreshImportsList();
  }, [open, refreshGitHubStatus, refreshImportsList]);

  // Fetch GitHub repos when GitHub tab is active
  useEffect(() => {
    if (!open || activeTab !== 'github') return;
    const controller = new AbortController();
    setReposLoading(true);
    fetchGitHubRepos(debouncedQuery, repoPage, controller.signal)
      .then((res) => {
        if (repoPage === 1) {
          setRepos(res.repos);
        } else {
          setRepos((prev) => [...prev, ...res.repos]);
        }
        setHasMoreRepos(res.hasMore);
      })
      .catch((err) => {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        setError(err instanceof Error ? err.message : 'Unable to search repositories.');
      })
      .finally(() => setReposLoading(false));

    return () => controller.abort();
  }, [open, activeTab, debouncedQuery, repoPage]);

  const loadRepoMetadata = useCallback(async (repoTarget: string) => {
    if (!repoTarget.trim()) return;
    setSelectedRepo(repoTarget.trim());
    setSelectedBranch('');
    setSelectedCommit('');
    setSelectedPr('');
    setMetaLoading(true);
    setError(null);
    try {
      const [brRes, prRes] = await Promise.all([
        fetchGitHubBranches(repoTarget),
        fetchGitHubPulls(repoTarget, 'open'),
      ]);
      setBranches(brRes.branches);
      setPulls(prRes.pulls);
      const defaultBr = brRes.branches[0]?.name || '';
      setSelectedBranch(defaultBr);
      if (defaultBr) {
        const cmRes = await fetchGitHubCommits(repoTarget, defaultBr);
        setCommits(cmRes.commits);
      } else {
        setCommits([]);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load repository metadata.');
    } finally {
      setMetaLoading(false);
    }
  }, []);

  const handleBranchChange = async (branchName: string) => {
    setSelectedBranch(branchName);
    setSelectedCommit('');
    if (!selectedRepo || !branchName) return;
    try {
      const cmRes = await fetchGitHubCommits(selectedRepo, branchName);
      setCommits(cmRes.commits);
    } catch {
      setCommits([]);
    }
  };

  const handleConnectGitHub = async () => {
    setError(null);
    try {
      const { url } = await getGitHubConnectUrl();
      const popup = window.open(url, 'prism-github-oauth', 'width=640,height=720');
      if (!popup) {
        window.location.assign(url);
        return;
      }
      const onMessage = (ev: MessageEvent) => {
        if (ev.origin !== window.location.origin) return;
        const data = ev.data as { type?: string; error?: string } | null;
        if (data?.type === 'OAUTH_AUTH_SUCCESS') {
          window.removeEventListener('message', onMessage);
          void refreshGitHubStatus();
          setRepoPage(1);
          setDebouncedQuery((prev) => prev);
        } else if (data?.type === 'OAUTH_AUTH_ERROR') {
          window.removeEventListener('message', onMessage);
          if (data.error) setError(data.error);
        }
      };
      window.addEventListener('message', onMessage);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to start GitHub connection.');
    }
  };

  const handleDisconnectGitHub = async () => {
    setError(null);
    try {
      const res = await disconnectGitHub();
      setGhStatus(res.status);
      setRepos([]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to disconnect GitHub.');
    }
  };

  const activateImportedWorkspace = (detail: ImportedWorkspaceDetail) => {
    setActiveImport(detail);
    setSelectedPaths(new Set(detail.files.map((f) => f.path)));
    setPreviewFile(detail.files[0] || null);
    setFileSearch('');
    void refreshImportsList();
  };

  const handleImportGitHub = async () => {
    const repoTarget = (directRepoInput.trim() || selectedRepo.trim());
    if (!repoTarget) {
      setError('Select a repository or enter a GitHub URL / owner/repo.');
      return;
    }
    setError(null);
    setBusyMessage('Fetching repository/PR files securely from GitHub...');
    try {
      const res = await importGitHubSource({
        repo: repoTarget,
        branch: selectedBranch || undefined,
        commitSha: selectedCommit || undefined,
        prNumber: typeof selectedPr === 'number' ? selectedPr : undefined,
      });
      activateImportedWorkspace(res.importDetail);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'GitHub import failed.');
    } finally {
      setBusyMessage(null);
    }
  };

  const handleZipSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (file.size > 15 * 1024 * 1024) {
      setError('ZIP archive exceeds the 15 MB upload limit.');
      return;
    }
    setError(null);
    setBusyMessage(`Safely extracting ${file.name}...`);
    try {
      const buffer = await file.arrayBuffer();
      const bytes = new Uint8Array(buffer);
      let binary = '';
      const chunk = 0x8000;
      for (let i = 0; i < bytes.length; i += chunk) {
        binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
      }
      const base64Zip = btoa(binary);
      const res = await uploadZipImport({ archiveName: file.name, base64Zip });
      activateImportedWorkspace(res.importDetail);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to upload ZIP archive.');
    } finally {
      setBusyMessage(null);
    }
  };

  const handleSourceFilesSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;
    setError(null);
    setBusyMessage(`Importing ${files.length} source file(s)...`);
    try {
      const payload: Array<{ name: string; content: string }> = [];
      for (const f of Array.from(files).slice(0, 40)) {
        if (f.size > 400_000) continue;
        payload.push({ name: f.webkitRelativePath || f.name, content: await f.text() });
      }
      const res = await uploadFilesImport({ files: payload });
      activateImportedWorkspace(res.importDetail);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to upload source files.');
    } finally {
      setBusyMessage(null);
      e.target.value = '';
    }
  };

  const handleAttachDiffSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!diffText.trim()) {
      setError('Paste a unified git diff or patch first.');
      return;
    }
    setError(null);
    setBusyMessage('Parsing diff hunks & changed files...');
    try {
      const res = await attachDiffImport({
        label: diffLabel.trim() || undefined,
        rawDiff: diffText,
      });
      activateImportedWorkspace(res.importDetail);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to parse diff.');
    } finally {
      setBusyMessage(null);
    }
  };

  const handlePasteCodeSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pasteText.trim()) {
      setError('Paste source code to import.');
      return;
    }
    setError(null);
    setBusyMessage('Saving snippet for analysis...');
    try {
      const res = await pasteCodeImport({
        filename: pasteFilename.trim() || 'snippet.ts',
        content: pasteText,
      });
      activateImportedWorkspace(res.importDetail);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save snippet.');
    } finally {
      setBusyMessage(null);
    }
  };

  const handleOpenSavedImport = async (id: string) => {
    setError(null);
    setBusyMessage('Loading imported workspace files...');
    try {
      const res = await getImportDetail(id);
      activateImportedWorkspace(res.importDetail);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load workspace.');
    } finally {
      setBusyMessage(null);
    }
  };

  const handleDeleteSavedImport = async (id: string) => {
    try {
      await deleteImport(id);
      setSavedImports((prev) => prev.filter((item) => item.id !== id));
      if (activeImport?.id === id) {
        setActiveImport(null);
        setPreviewFile(null);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to delete workspace.');
    }
  };

  const filteredTreeFiles = useMemo(() => {
    if (!activeImport) return [];
    const q = fileSearch.trim().toLowerCase();
    if (!q) return activeImport.files;
    return activeImport.files.filter((f) => f.path.toLowerCase().includes(q));
  }, [activeImport, fileSearch]);

  const togglePath = (filePath: string) => {
    setSelectedPaths((prev) => {
      const next = new Set(prev);
      if (next.has(filePath)) next.delete(filePath);
      else next.add(filePath);
      return next;
    });
  };

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-2 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Import Code & Context"
    >
      <div className="w-full max-w-5xl max-h-[92dvh] flex flex-col rounded-2xl border border-zinc-200 dark:border-white/[0.12] bg-white dark:bg-[#191a1d] text-zinc-900 dark:text-zinc-100 shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between gap-3 px-4 py-3 border-b border-zinc-200 dark:border-white/[0.08] shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <Paperclip className="w-4 h-4 text-sky-500 shrink-0" />
            <h2 className="text-sm font-semibold truncate">
              {activeImport ? `Inspect & Select: ${activeImport.label}` : 'Import Codebase, PR, or Files'}
            </h2>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {activeImport && (
              <button
                type="button"
                onClick={() => setActiveImport(null)}
                className="px-2.5 py-1.5 rounded-lg border border-zinc-200 dark:border-white/[0.12] text-xs font-medium hover:bg-zinc-100 dark:hover:bg-white/[0.08] cursor-pointer"
              >
                Import another
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close modal"
              className="p-1.5 rounded-lg text-zinc-500 hover:text-zinc-900 dark:hover:text-white hover:bg-zinc-100 dark:hover:bg-white/[0.08] cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Source Tab Strip (when importing) */}
        {!activeImport && (
          <div className="flex items-center gap-1 px-3 py-2 border-b border-zinc-200 dark:border-white/[0.08] overflow-x-auto shrink-0">
            {TAB_ITEMS.map(({ id, label, Icon }) => (
              <button
                key={id}
                type="button"
                onClick={() => {
                  setActiveTab(id);
                  setError(null);
                }}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium whitespace-nowrap transition-colors cursor-pointer ${
                  activeTab === id
                    ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950'
                    : 'text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-white/[0.08]'
                }`}
              >
                <Icon className="w-3.5 h-3.5 shrink-0" />
                <span>{label}</span>
              </button>
            ))}
          </div>
        )}

        {/* Error & Busy Banners */}
        {error && (
          <div className="mx-4 mt-3 px-3 py-2 rounded-xl border border-rose-500/30 bg-rose-500/10 text-xs text-rose-700 dark:text-rose-200 flex items-start justify-between gap-2 shrink-0">
            <div className="flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
            <button
              type="button"
              onClick={() => setError(null)}
              className="text-rose-500 hover:text-rose-700 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {busyMessage && (
          <div className="mx-4 mt-3 px-3 py-2.5 rounded-xl border border-sky-500/30 bg-sky-500/10 text-xs text-sky-700 dark:text-sky-200 flex items-center gap-2 shrink-0">
            <Loader2 className="w-4 h-4 animate-spin shrink-0" />
            <span>{busyMessage}</span>
          </div>
        )}

        {/* Body */}
        <div className="flex-1 min-h-0 overflow-y-auto p-4">
          {activeImport ? (
            /* ------------ Active Import File Tree & Source Preview ------------ */
            <div className="flex flex-col gap-3 h-full min-h-[360px]">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="px-2.5 py-1 rounded-full bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 font-medium">
                    {activeImport.includedFiles} files imported
                  </span>
                  {activeImport.skippedFiles > 0 && (
                    <span
                      title={activeImport.skippedReasons.join('\n')}
                      className="px-2.5 py-1 rounded-full bg-amber-500/12 text-amber-700 dark:text-amber-300 font-medium"
                    >
                      {activeImport.skippedFiles} excluded (secrets/binary/vendor)
                    </span>
                  )}
                  <span className="text-zinc-500 dark:text-zinc-400">
                    {selectedPaths.size} selected
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setSelectedPaths(new Set(activeImport.files.map((f) => f.path)))}
                    className="text-xs text-sky-600 dark:text-sky-400 hover:underline cursor-pointer"
                  >
                    Select all
                  </button>
                  <button
                    type="button"
                    onClick={() => setSelectedPaths(new Set())}
                    className="text-xs text-zinc-500 hover:underline cursor-pointer"
                  >
                    Clear
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-12 gap-3 flex-1 min-h-[300px]">
                {/* File list + search */}
                <div className="md:col-span-5 flex flex-col rounded-xl border border-zinc-200 dark:border-white/[0.1] bg-zinc-50/70 dark:bg-black/25 overflow-hidden">
                  <div className="p-2 border-b border-zinc-200 dark:border-white/[0.08]">
                    <div className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-white dark:bg-[#232429] border border-zinc-200 dark:border-white/[0.1]">
                      <Search className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                      <input
                        type="text"
                        value={fileSearch}
                        onChange={(e) => setFileSearch(e.target.value)}
                        placeholder="Filter files..."
                        className="w-full bg-transparent text-xs focus:outline-none"
                      />
                    </div>
                  </div>
                  <div className="flex-1 overflow-y-auto max-h-[340px] divide-y divide-zinc-200/60 dark:divide-white/[0.05]">
                    {filteredTreeFiles.map((file) => {
                      const checked = selectedPaths.has(file.path);
                      const isActive = previewFile?.path === file.path;
                      return (
                        <div
                          key={file.path}
                          className={`flex items-center gap-2 px-2.5 py-2 text-xs transition-colors ${
                            isActive
                              ? 'bg-sky-500/12 text-zinc-950 dark:text-white'
                              : 'hover:bg-zinc-100 dark:hover:bg-white/[0.05]'
                          }`}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => togglePath(file.path)}
                            aria-label={`Select ${file.path}`}
                            className="rounded border-zinc-300 dark:border-zinc-600 cursor-pointer shrink-0"
                          />
                          <button
                            type="button"
                            onClick={() => setPreviewFile(file)}
                            className="flex-1 min-w-0 flex items-center justify-between gap-2 text-left cursor-pointer"
                          >
                            <span className="truncate font-mono text-[11px]">{file.path}</span>
                            <span className="text-[10px] text-zinc-400 shrink-0">
                              {file.lines}L
                            </span>
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* Source preview */}
                <div className="md:col-span-7 flex flex-col rounded-xl border border-zinc-200 dark:border-white/[0.1] bg-zinc-950 text-zinc-100 overflow-hidden">
                  <div className="px-3 py-2 border-b border-white/[0.08] flex items-center justify-between text-[11px] text-zinc-400">
                    <span className="font-mono truncate">{previewFile?.path || 'No file selected'}</span>
                    <span>{previewFile ? `${previewFile.language} · ${previewFile.lines} lines` : ''}</span>
                  </div>
                  <pre className="flex-1 p-3 overflow-auto max-h-[340px] text-[11px] leading-relaxed font-mono whitespace-pre">
                    {previewFile ? previewFile.content : 'Select a file to preview its source code.'}
                  </pre>
                </div>
              </div>
            </div>
          ) : activeTab === 'github' ? (
            /* ------------ GitHub OAuth & Repo / Branch / Commit / PR Selector ------------ */
            <div className="space-y-4">
              {/* Connection Bar */}
              <div className="rounded-xl border border-zinc-200 dark:border-white/[0.1] bg-zinc-50 dark:bg-white/[0.03] p-3 flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2.5 min-w-0">
                  <FolderGit2 className="w-5 h-5 text-zinc-700 dark:text-zinc-200 shrink-0" />
                  <div className="min-w-0">
                    <p className="text-xs font-semibold">
                      {ghStatus?.connected
                        ? `Connected as @${ghStatus.username}`
                        : 'GitHub Account Connection'}
                    </p>
                    <p className="text-[11px] text-zinc-500 dark:text-zinc-400 truncate">
                      {ghStatus?.connected
                        ? 'Private & public repositories unlocked securely server-side.'
                        : ghStatus?.oauthConfigured
                          ? 'Connect via OAuth to browse private repos or publish PR review comments.'
                          : `OAuth credentials unset (callback: ${ghStatus?.callbackUrl || '/api/github/callback'}). Public repos & PR URLs work directly below.`}
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {ghStatus?.connected ? (
                    <button
                      type="button"
                      onClick={handleDisconnectGitHub}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-rose-500/30 text-rose-600 dark:text-rose-300 text-xs font-medium hover:bg-rose-500/10 cursor-pointer"
                    >
                      <Unlink className="w-3.5 h-3.5" />
                      <span>Disconnect</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={handleConnectGitHub}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950 text-xs font-medium hover:opacity-90 cursor-pointer"
                    >
                      <Link2 className="w-3.5 h-3.5" />
                      <span>Connect GitHub</span>
                    </button>
                  )}
                </div>
              </div>

              {/* Direct URL / owner/repo input */}
              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  type="text"
                  value={directRepoInput}
                  onChange={(e) => setDirectRepoInput(e.target.value)}
                  placeholder="Enter owner/repo, GitHub URL, or PR URL (e.g. priyatham001/prism.ai)"
                  className="flex-1 min-w-0 rounded-xl border border-zinc-200 dark:border-white/[0.12] bg-white dark:bg-[#232429] px-3 py-2 text-xs focus:outline-none focus:border-sky-500"
                />
                <button
                  type="button"
                  onClick={() => loadRepoMetadata(directRepoInput)}
                  disabled={!directRepoInput.trim() || metaLoading}
                  className="px-3.5 py-2 rounded-xl border border-zinc-200 dark:border-white/[0.12] text-xs font-medium hover:bg-zinc-100 dark:hover:bg-white/[0.08] disabled:opacity-45 cursor-pointer shrink-0"
                >
                  {metaLoading ? 'Loading...' : 'Inspect Repo / PR'}
                </button>
              </div>

              {/* Repo search + list */}
              <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
                <div className="md:col-span-6 space-y-2">
                  <div className="flex items-center gap-2 px-3 py-2 rounded-xl border border-zinc-200 dark:border-white/[0.12] bg-white dark:bg-[#232429]">
                    <Search className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                    <input
                      type="text"
                      value={repoQuery}
                      onChange={(e) => setRepoQuery(e.target.value)}
                      placeholder={ghStatus?.connected ? 'Search your repositories...' : 'Search public GitHub repos...'}
                      className="w-full bg-transparent text-xs focus:outline-none"
                    />
                    {reposLoading && <Loader2 className="w-3.5 h-3.5 animate-spin text-zinc-400" />}
                  </div>

                  <div className="rounded-xl border border-zinc-200 dark:border-white/[0.1] max-h-[220px] overflow-y-auto divide-y divide-zinc-200/70 dark:divide-white/[0.06]">
                    {repos.length === 0 ? (
                      <p className="p-3 text-xs text-zinc-500 dark:text-zinc-400">
                        {reposLoading
                          ? 'Searching GitHub...'
                          : ghStatus?.connected
                            ? 'No repositories matched that search.'
                            : 'Type a keyword above or paste any public owner/repo URL.'}
                      </p>
                    ) : (
                      repos.map((r) => (
                        <button
                          key={r.id}
                          type="button"
                          onClick={() => {
                            setDirectRepoInput(r.fullName);
                            void loadRepoMetadata(r.fullName);
                          }}
                          className={`w-full px-3 py-2 text-left flex items-center justify-between gap-2 text-xs hover:bg-zinc-100 dark:hover:bg-white/[0.05] cursor-pointer ${
                            selectedRepo === r.fullName ? 'bg-sky-500/10' : ''
                          }`}
                        >
                          <div className="min-w-0">
                            <p className="font-medium truncate">
                              {r.fullName} {r.private ? '· Private' : ''}
                            </p>
                            {r.description && (
                              <p className="text-[11px] text-zinc-500 dark:text-zinc-400 truncate">
                                {r.description}
                              </p>
                            )}
                          </div>
                          <ChevronRight className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                        </button>
                      ))
                    )}
                    {hasMoreRepos && (
                      <button
                        type="button"
                        onClick={() => setRepoPage((p) => p + 1)}
                        className="w-full py-2 text-xs font-medium text-sky-600 dark:text-sky-400 hover:bg-zinc-100 dark:hover:bg-white/[0.05] cursor-pointer"
                      >
                        Load more repositories
                      </button>
                    )}
                  </div>
                </div>

                {/* Branch / Commit / PR target options */}
                <div className="md:col-span-6 rounded-xl border border-zinc-200 dark:border-white/[0.1] p-3 space-y-3 bg-zinc-50/50 dark:bg-black/20">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold">Target Selection</span>
                    {selectedRepo && (
                      <span className="text-[11px] font-mono text-sky-600 dark:text-sky-400 truncate max-w-[200px]">
                        {selectedRepo}
                      </span>
                    )}
                  </div>

                  <div className="space-y-2">
                    <label className="block text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
                      <span className="inline-flex items-center gap-1">
                        <GitBranch className="w-3 h-3" /> Branch
                      </span>
                      <select
                        value={selectedBranch}
                        onChange={(e) => void handleBranchChange(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-zinc-200 dark:border-white/[0.12] bg-white dark:bg-[#232429] px-2.5 py-1.5 text-xs"
                      >
                        <option value="">Default branch</option>
                        {branches.map((b) => (
                          <option key={b.name} value={b.name}>
                            {b.name}
                          </option>
                        ))}
                      </select>
                    </label>

                    <label className="block text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
                      <span className="inline-flex items-center gap-1">
                        <GitPullRequest className="w-3 h-3" /> Pull Request (optional — overrides branch)
                      </span>
                      <select
                        value={selectedPr}
                        onChange={(e) =>
                          setSelectedPr(e.target.value ? Number(e.target.value) : '')
                        }
                        className="mt-1 w-full rounded-lg border border-zinc-200 dark:border-white/[0.12] bg-white dark:bg-[#232429] px-2.5 py-1.5 text-xs"
                      >
                        <option value="">Full repository snapshot (no PR filter)</option>
                        {pulls.map((pr) => (
                          <option key={pr.number} value={pr.number}>
                            #{pr.number} · {pr.title} ({pr.headRef} → {pr.baseRef})
                          </option>
                        ))}
                      </select>
                    </label>

                    <label className="block text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
                      <span className="inline-flex items-center gap-1">
                        <GitCommit className="w-3 h-3" /> Specific Commit Diff (optional)
                      </span>
                      <select
                        value={selectedCommit}
                        onChange={(e) => setSelectedCommit(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-zinc-200 dark:border-white/[0.12] bg-white dark:bg-[#232429] px-2.5 py-1.5 text-xs"
                      >
                        <option value="">Latest head</option>
                        {commits.map((c) => (
                          <option key={c.sha} value={c.sha}>
                            {c.shortSha} · {c.message.slice(0, 52)}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>

                  <button
                    type="button"
                    onClick={handleImportGitHub}
                    disabled={Boolean(busyMessage) || (!directRepoInput.trim() && !selectedRepo)}
                    className="w-full py-2 rounded-xl bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950 text-xs font-semibold hover:opacity-90 disabled:opacity-45 cursor-pointer"
                  >
                    Import Repository / PR Files
                  </button>
                </div>
              </div>
            </div>
          ) : activeTab === 'zip' ? (
            /* ------------ Safe ZIP Upload ------------ */
            <div className="rounded-xl border border-dashed border-zinc-300 dark:border-white/[0.18] p-6 sm:p-10 text-center space-y-3">
              <input
                ref={zipInputRef}
                type="file"
                accept=".zip,application/zip"
                onChange={handleZipSelected}
                className="hidden"
              />
              <FileArchive className="w-10 h-10 mx-auto text-sky-500" />
              <div className="space-y-1">
                <p className="text-sm font-semibold">Upload Project ZIP Archive</p>
                <p className="text-xs text-zinc-500 dark:text-zinc-400 max-w-md mx-auto">
                  Safely extracts up to 15 MB (.env, private keys, .git, node_modules, and path-traversal entries are automatically rejected).
                </p>
              </div>
              <button
                type="button"
                onClick={() => zipInputRef.current?.click()}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950 text-xs font-semibold hover:opacity-90 cursor-pointer"
              >
                <Upload className="w-4 h-4" />
                <span>Choose .zip File</span>
              </button>
            </div>
          ) : activeTab === 'files' ? (
            /* ------------ Individual Source Files ------------ */
            <div className="rounded-xl border border-dashed border-zinc-300 dark:border-white/[0.18] p-6 sm:p-10 text-center space-y-3">
              <input
                ref={filesInputRef}
                type="file"
                multiple
                accept=".ts,.tsx,.js,.jsx,.py,.go,.rs,.java,.rb,.php,.cs,.cpp,.c,.h,.sql,.json,.yaml,.yml,.md,.txt,.css,.html,.diff,.patch"
                onChange={handleSourceFilesSelected}
                className="hidden"
              />
              <Upload className="w-10 h-10 mx-auto text-emerald-500" />
              <div className="space-y-1">
                <p className="text-sm font-semibold">Upload Source Files</p>
                <p className="text-xs text-zinc-500 dark:text-zinc-400 max-w-md mx-auto">
                  Select multiple source files from your machine to inspect, ask AI questions, or run the 3-agent review suite.
                </p>
              </div>
              <button
                type="button"
                onClick={() => filesInputRef.current?.click()}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950 text-xs font-semibold hover:opacity-90 cursor-pointer"
              >
                <FileCode2 className="w-4 h-4" />
                <span>Select Source Files</span>
              </button>
            </div>
          ) : activeTab === 'diff' ? (
            /* ------------ Attach Unified Code Diff ------------ */
            <form onSubmit={handleAttachDiffSubmit} className="space-y-3">
              <input
                type="text"
                value={diffLabel}
                onChange={(e) => setDiffLabel(e.target.value)}
                placeholder="Optional diff label (e.g. auth-session-fix.diff)"
                className="w-full rounded-xl border border-zinc-200 dark:border-white/[0.12] bg-white dark:bg-[#232429] px-3 py-2 text-xs focus:outline-none"
              />
              <textarea
                rows={10}
                value={diffText}
                onChange={(e) => setDiffText(e.target.value)}
                placeholder="Paste output of `git diff` or unified patch..."
                className="w-full rounded-xl border border-zinc-200 dark:border-white/[0.12] bg-zinc-950 text-zinc-100 p-3 font-mono text-xs focus:outline-none"
              />
              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={Boolean(busyMessage)}
                  className="px-4 py-2 rounded-xl bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950 text-xs font-semibold hover:opacity-90 cursor-pointer"
                >
                  Parse & Import Diff
                </button>
              </div>
            </form>
          ) : activeTab === 'paste' ? (
            /* ------------ Paste Code ------------ */
            <form onSubmit={handlePasteCodeSubmit} className="space-y-3">
              <input
                type="text"
                value={pasteFilename}
                onChange={(e) => setPasteFilename(e.target.value)}
                placeholder="Filename (e.g. server/auth.ts)"
                className="w-full rounded-xl border border-zinc-200 dark:border-white/[0.12] bg-white dark:bg-[#232429] px-3 py-2 text-xs font-mono focus:outline-none"
              />
              <textarea
                rows={10}
                value={pasteText}
                onChange={(e) => setPasteText(e.target.value)}
                placeholder="Paste source code here..."
                className="w-full rounded-xl border border-zinc-200 dark:border-white/[0.12] bg-zinc-950 text-zinc-100 p-3 font-mono text-xs focus:outline-none"
              />
              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={Boolean(busyMessage)}
                  className="px-4 py-2 rounded-xl bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950 text-xs font-semibold hover:opacity-90 cursor-pointer"
                >
                  Save & Inspect Code
                </button>
              </div>
            </form>
          ) : (
            /* ------------ Existing Imported Projects ------------ */
            <div className="space-y-2">
              {loadingImports ? (
                <div className="flex items-center gap-2 py-8 justify-center text-xs text-zinc-500">
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Loading imported workspaces...</span>
                </div>
              ) : savedImports.length === 0 ? (
                <p className="py-10 text-center text-xs text-zinc-500 dark:text-zinc-400">
                  No imported repositories or archives yet. Use the GitHub, ZIP, Files, Diff, or Paste tabs above.
                </p>
              ) : (
                savedImports.map((imp) => (
                  <div
                    key={imp.id}
                    className="rounded-xl border border-zinc-200 dark:border-white/[0.1] p-3 flex flex-wrap items-center justify-between gap-2 hover:bg-zinc-50 dark:hover:bg-white/[0.03]"
                  >
                    <div className="min-w-0">
                      <p className="text-xs font-semibold truncate">{imp.label}</p>
                      <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                        {imp.sourceType} · {imp.includedFiles} files · {(imp.totalBytes / 1024).toFixed(1)} KB
                      </p>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => void handleOpenSavedImport(imp.id)}
                        className="px-3 py-1.5 rounded-lg bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950 text-xs font-medium hover:opacity-90 cursor-pointer"
                      >
                        Open Files
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDeleteSavedImport(imp.id)}
                        aria-label={`Delete ${imp.label}`}
                        className="p-1.5 rounded-lg text-zinc-400 hover:text-rose-500 cursor-pointer"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          )}
        </div>

        {/* Footer Actions when an import is inspected */}
        {activeImport && (
          <div className="px-4 py-3 border-t border-zinc-200 dark:border-white/[0.08] flex flex-wrap items-center justify-between gap-2 bg-zinc-50/70 dark:bg-black/20 shrink-0">
            <span className="text-[11px] text-zinc-500 dark:text-zinc-400">
              Secrets and binaries excluded automatically before AI or agent analysis.
            </span>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  onAttachToChat(activeImport, Array.from(selectedPaths));
                  onClose();
                }}
                disabled={selectedPaths.size === 0}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-zinc-300 dark:border-white/[0.16] text-xs font-semibold hover:bg-zinc-100 dark:hover:bg-white/[0.08] disabled:opacity-45 cursor-pointer"
              >
                <Check className="w-3.5 h-3.5" />
                <span>Attach to AI Chat ({selectedPaths.size})</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  onRunCodeReview(activeImport, Array.from(selectedPaths));
                  onClose();
                }}
                disabled={selectedPaths.size === 0}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950 text-xs font-semibold hover:opacity-90 disabled:opacity-45 cursor-pointer"
              >
                <ShieldCheck className="w-3.5 h-3.5" />
                <span>Run Multi-Agent Code Review</span>
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
