import React from 'react';
import {
  Activity,
  BookOpen,
  Code2,
  ExternalLink,
  FileCode2,
  GitBranch,
  GitPullRequest,
  HelpCircle,
  Keyboard,
  Mic,
  Play,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import type {
  CodeProjectFile,
  CodeReviewHistoryEntry,
  GitHubImportMetadata,
} from '../../types/contracts';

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
  return (
    <div className="h-full overflow-y-auto px-4 sm:px-6 lg:px-8 py-6 bg-[#fafafa] dark:bg-[#0B0D10]">
      <div className="max-w-5xl mx-auto space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="font-display text-lg font-semibold text-zinc-950 dark:text-[#F4F6F8]">
              Analysis History
            </h1>
            <p className="text-xs text-zinc-500 dark:text-[#9BA4B0] mt-0.5">
              Saved multi-agent scan snapshots with Coordinator triage, severity counts, and provider telemetry.
            </p>
          </div>
          <button
            type="button"
            onClick={onRunNewScan}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-zinc-950 dark:bg-[#F4F6F8] text-white dark:text-[#0B0D10] text-xs font-medium hover:opacity-90 cursor-pointer"
          >
            <Play className="w-3.5 h-3.5" />
            <span>Go to Code Workspace</span>
          </button>
        </div>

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
            {reviews.map((entry) => (
              <div
                key={entry.scanId}
                className="rounded-2xl border border-zinc-200 dark:border-[#272D36] bg-white dark:bg-[#111419] p-4 flex flex-wrap items-center justify-between gap-3 hover:border-zinc-300 dark:hover:border-zinc-600 transition-colors"
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <ShieldAlert className="w-4 h-4 text-amber-500 shrink-0" />
                    <span className="text-sm font-semibold text-zinc-950 dark:text-[#F4F6F8] truncate">
                      {entry.sourceLabel}
                    </span>
                  </div>
                  {entry.aiSummary && (
                    <p className="text-xs text-zinc-600 dark:text-[#9BA4B0] line-clamp-1">
                      {entry.aiSummary}
                    </p>
                  )}
                  <p className="text-[11px] text-zinc-500 dark:text-[#9BA4B0]">
                    {new Date(entry.analyzedAt).toLocaleString()} · {entry.filesScanned} files · {(entry.durationMs / 1000).toFixed(2)}s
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
                    Open Report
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
            ))}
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
  onImportGitHub: (prMode?: boolean) => void;
  onOpenGitHubSync?: () => void;
  onImportDiff: () => void;
  onOpenWorkspace: () => void;
}

export const RepositoryHubView: React.FC<RepositoryHubViewProps> = ({
  mode,
  githubMeta,
  files,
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

  return (
    <div className="h-full overflow-y-auto px-4 sm:px-6 lg:px-8 py-6 bg-[#fafafa] dark:bg-[#0B0D10]">
      <div className="max-w-4xl mx-auto space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="font-display text-lg font-semibold text-zinc-950 dark:text-[#F4F6F8]">
              {title}
            </h1>
            <p className="text-xs text-zinc-500 dark:text-[#9BA4B0] mt-0.5">
              Connect GitHub to browse public & private repositories, choose branches, sync commits, and review code with human approval.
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
              <span>Voice Dictation &amp; Hands-Free Mode</span>
            </p>
            <p>
              Use the microphone button in any composer for live transcription with real Web Audio level metering, or launch Voice Mode for spoken Q&amp;A with Pause/Resume and configurable speed and voice selection in Settings.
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
              Built by students, for students (SRKR Coding Club, Bhimavaram). 7-provider fallback chain across Gemini, Groq, SambaNova, OpenRouter, Mistral, Cloudflare Workers AI, and NVIDIA NIM.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
};
