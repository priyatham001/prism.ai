import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  FileDiff,
  FolderGit2,
  GitBranch,
  GitCommitHorizontal,
  GitPullRequest,
  Github,
  Loader2,
  Lock,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  UploadCloud,
  X,
} from 'lucide-react';
import type {
  CodeProjectFile,
  CodeReviewReport,
  GitHubCreatePullRequestResult,
  GitHubImportMetadata,
  GitHubPushCommitResult,
  GitHubPushFileChange,
  GitHubPushPreflightResponse,
} from '../../types/contracts';
import {
  createGitHubPullRequest,
  fetchGitHubBranches,
  preflightGitHubPush,
  pushChangesToGitHub,
} from '../../services/workspaceService';
import { LineDiffViewer } from './codeSyntax';

interface DiffPairItem {
  change: GitHubPushFileChange;
  originalContent: string;
  repairedContent: string;
}

function computeLineStats(beforeText: string, afterText: string): { additions: number; deletions: number } {
  const beforeLines = beforeText ? beforeText.replace(/\r\n/g, '\n').split('\n') : [];
  const afterLines = afterText ? afterText.replace(/\r\n/g, '\n').split('\n') : [];
  const beforeCounts = new Map<string, number>();
  for (const ln of beforeLines) {
    beforeCounts.set(ln, (beforeCounts.get(ln) || 0) + 1);
  }
  let shared = 0;
  for (const ln of afterLines) {
    const rem = beforeCounts.get(ln) || 0;
    if (rem > 0) {
      beforeCounts.set(ln, rem - 1);
      shared += 1;
    }
  }
  return {
    additions: Math.max(0, afterLines.length - shared),
    deletions: Math.max(0, beforeLines.length - shared),
  };
}

export function buildOutgoingPushDiffs(
  files: CodeProjectFile[],
  originalFiles: CodeProjectFile[],
): DiffPairItem[] {
  const origByPath = new Map(originalFiles.map((f) => [f.path, f.content]));
  const items: DiffPairItem[] = [];

  for (const f of files) {
    const orig = origByPath.get(f.path);
    if (orig === undefined) {
      if (f.changed) {
        const stats = computeLineStats('', f.content);
        items.push({
          change: {
            path: f.path,
            status: 'added',
            content: f.content,
            additions: stats.additions,
            deletions: 0,
          },
          originalContent: '',
          repairedContent: f.content,
        });
      }
      continue;
    }
    if (orig !== f.content) {
      const stats = computeLineStats(orig, f.content);
      items.push({
        change: {
          path: f.path,
          status: 'modified',
          content: f.content,
          additions: stats.additions,
          deletions: stats.deletions,
        },
        originalContent: orig,
        repairedContent: f.content,
      });
    }
  }

  return items.sort((a, b) => a.change.path.localeCompare(b.change.path));
}

function defaultRepairBranchName(): string {
  const d = new Date();
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `prism-ai/repair-${yyyy}-${mm}-${dd}`;
}

interface GitHubPushModalProps {
  open: boolean;
  metadata: GitHubImportMetadata | null;
  files: CodeProjectFile[];
  originalFiles: CodeProjectFile[];
  report: CodeReviewReport | null;
  onClose: () => void;
  onOpenGitHubImport?: () => void;
  onPushCompleted: (result: GitHubPushCommitResult, pushedPaths: string[]) => void;
}

export const GitHubPushModal: React.FC<GitHubPushModalProps> = ({
  open,
  metadata,
  files,
  originalFiles,
  report,
  onClose,
  onOpenGitHubImport,
  onPushCompleted,
}) => {
  const diffItems = useMemo(
    () => buildOutgoingPushDiffs(files, originalFiles),
    [files, originalFiles],
  );

  const [selectedPaths, setSelectedPaths] = useState<Set<string>>(new Set());
  const [expandedDiffPath, setExpandedDiffPath] = useState<string | null>(null);
  const [branchMode, setBranchMode] = useState<'new' | 'existing'>('new');
  const [newBranchName, setNewBranchName] = useState(defaultRepairBranchName);
  const [existingBranch, setExistingBranch] = useState(metadata?.branch || 'main');
  const [availableBranches, setAvailableBranches] = useState<string[]>([]);
  const [commitMessage, setCommitMessage] = useState(
    'fix: resolve approved PRISM AI code review findings',
  );
  const [explicitConfirm, setExplicitConfirm] = useState(false);

  const [preflightLoading, setPreflightLoading] = useState(false);
  const [preflightError, setPreflightError] = useState<string | null>(null);
  const [preflight, setPreflight] = useState<GitHubPushPreflightResponse | null>(null);

  const [pushing, setPushing] = useState(false);
  const [pushStageLabel, setPushStageLabel] = useState<string | null>(null);
  const [pushError, setPushError] = useState<string | null>(null);
  const [pushResult, setPushResult] = useState<GitHubPushCommitResult | null>(null);

  const [prOpen, setPrOpen] = useState(false);
  const [prTitle, setPrTitle] = useState('');
  const [prBody, setPrBody] = useState('');
  const [creatingPr, setCreatingPr] = useState(false);
  const [prError, setPrError] = useState<string | null>(null);
  const [prResult, setPrResult] = useState<GitHubCreatePullRequestResult | null>(null);

  // Reset modal session cleanly each time it opens
  useEffect(() => {
    if (!open) return;
    setSelectedPaths(new Set(diffItems.map((d) => d.change.path)));
    setExpandedDiffPath(diffItems[0]?.change.path ?? null);
    setBranchMode('new');
    setNewBranchName(defaultRepairBranchName());
    setExistingBranch(metadata?.branch || metadata?.defaultBranch || 'main');
    setCommitMessage('fix: resolve approved PRISM AI code review findings');
    setExplicitConfirm(false);
    setPreflight(null);
    setPreflightError(null);
    setPushError(null);
    setPushResult(null);
    setPushStageLabel(null);
    setPrOpen(false);
    setPrError(null);
    setPrResult(null);
  }, [open, metadata?.owner, metadata?.repo, metadata?.branch]);

  // Load repository branch list when connected
  useEffect(() => {
    if (!open || !metadata) return;
    let cancelled = false;
    void fetchGitHubBranches(metadata.owner, metadata.repo, 1)
      .then((res) => {
        if (cancelled) return;
        const names = res.branches.map((b) => b.name);
        if (names.length > 0) setAvailableBranches(names);
      })
      .catch(() => {
        if (!cancelled && metadata.branch) {
          setAvailableBranches([metadata.branch]);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [open, metadata]);

  const selectedChanges = useMemo(
    () => diffItems.filter((d) => selectedPaths.has(d.change.path)).map((d) => d.change),
    [diffItems, selectedPaths],
  );

  const activeTargetBranch =
    branchMode === 'new' ? newBranchName.trim() : existingBranch.trim();

  const runPreflight = useCallback(async () => {
    if (!metadata || selectedChanges.length === 0 || !activeTargetBranch) return;
    setPreflightLoading(true);
    setPreflightError(null);
    try {
      const res = await preflightGitHubPush({
        owner: metadata.owner,
        repo: metadata.repo,
        targetBranch: activeTargetBranch,
        baseBranch: metadata.branch || metadata.defaultBranch,
        baseCommitSha: metadata.lastSyncedCommitSha || metadata.importedCommitSha,
        createBranch: branchMode === 'new',
        files: selectedChanges,
      });
      setPreflight(res);
    } catch (err) {
      setPreflight(null);
      setPreflightError(
        err instanceof Error ? err.message : 'Unable to validate GitHub push status.',
      );
    } finally {
      setPreflightLoading(false);
    }
  }, [activeTargetBranch, branchMode, metadata, selectedChanges]);

  useEffect(() => {
    if (!open || !metadata || selectedChanges.length === 0 || !activeTargetBranch || pushResult) {
      return;
    }
    const timer = window.setTimeout(() => {
      void runPreflight();
    }, 320);
    return () => window.clearTimeout(timer);
  }, [open, metadata, selectedChanges, activeTargetBranch, branchMode, pushResult, runPreflight]);

  const handleToggleFile = (path: string) => {
    setSelectedPaths((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  const handleConfirmPush = async () => {
    if (!metadata || selectedChanges.length === 0 || !activeTargetBranch || !explicitConfirm) return;
    setPushing(true);
    setPushError(null);
    setPushStageLabel('Scanning changes & verifying branch state...');
    try {
      const latestPreflight = await preflightGitHubPush({
        owner: metadata.owner,
        repo: metadata.repo,
        targetBranch: activeTargetBranch,
        baseBranch: metadata.branch || metadata.defaultBranch,
        baseCommitSha: metadata.lastSyncedCommitSha || metadata.importedCommitSha,
        createBranch: branchMode === 'new',
        files: selectedChanges,
      });
      setPreflight(latestPreflight);

      if (!latestPreflight.secretScan.clean) {
        setPushError(latestPreflight.secretScan.summary);
        return;
      }
      if (!latestPreflight.canPush) {
        setPushError(
          latestPreflight.pushPermissionReason ||
            'You do not have write permission for this target branch.',
        );
        return;
      }
      if (latestPreflight.conflictDetected) {
        setPushError(
          latestPreflight.conflictMessage ||
            'Push stopped due to branch conflict. Resolve or pick a new branch.',
        );
        return;
      }

      setPushStageLabel(
        `Creating commit on ${activeTargetBranch} (${selectedChanges.length} file(s))...`,
      );
      const res = await pushChangesToGitHub({
        owner: metadata.owner,
        repo: metadata.repo,
        targetBranch: activeTargetBranch,
        baseBranch: metadata.branch || metadata.defaultBranch,
        baseCommitSha: metadata.lastSyncedCommitSha || metadata.importedCommitSha,
        createBranch: branchMode === 'new',
        commitMessage: commitMessage.trim(),
        files: selectedChanges,
        confirmed: true,
      });

      setPushResult(res);
      setPrTitle(`PRISM AI: Code review repairs (${res.filesCommittedCount} file${res.filesCommittedCount === 1 ? '' : 's'})`);
      setPrBody(
        [
          '## Summary',
          `- Committed ${res.filesCommittedCount} repaired/modified file(s) from **PRISM AI Code Studio** (\`${res.shortSha}\`).`,
          report
            ? `- Source review: \`${report.sourceLabel}\` (${report.findings.length} detected issue(s)).`
            : '',
          '',
          '### Files Updated',
          ...selectedChanges.map((c) => `- \`${c.path}\` (+${c.additions} / -${c.deletions})`),
        ]
          .filter(Boolean)
          .join('\n'),
      );
      onPushCompleted(
        res,
        selectedChanges.map((c) => c.path),
      );
    } catch (err) {
      setPushError(
        err instanceof Error ? err.message : 'Unable to commit and push changes to GitHub.',
      );
    } finally {
      setPushing(false);
      setPushStageLabel(null);
    }
  };

  const handleCreatePullRequest = async () => {
    if (!pushResult || creatingPr) return;
    setCreatingPr(true);
    setPrError(null);
    try {
      const pr = await createGitHubPullRequest({
        owner: pushResult.owner,
        repo: pushResult.repo,
        headBranch: pushResult.branch,
        baseBranch: pushResult.defaultBranch,
        title: prTitle.trim() || `PRISM AI repairs (${pushResult.shortSha})`,
        body: prBody.trim(),
      });
      setPrResult(pr);
    } catch (err) {
      setPrError(err instanceof Error ? err.message : 'Unable to create Pull Request.');
    } finally {
      setCreatingPr(false);
    }
  };

  if (!open) return null;

  const canPushNow =
    Boolean(metadata) &&
    selectedChanges.length > 0 &&
    Boolean(activeTargetBranch) &&
    Boolean(commitMessage.trim()) &&
    explicitConfirm &&
    !preflightLoading &&
    !pushing &&
    (preflight ? preflight.canPush && !preflight.conflictDetected && preflight.secretScan.clean : true);

  return (
    <div
      data-testid="github-push-modal"
      className="fixed inset-0 z-50 bg-black/65 backdrop-blur-sm flex items-center justify-center p-3 sm:p-5"
      onClick={() => {
        if (!pushing && !creatingPr) onClose();
      }}
    >
      <div
        className="w-full max-w-4xl max-h-[90vh] flex flex-col rounded-2xl border border-zinc-200 dark:border-[#242A34] bg-white dark:bg-[#11151C] shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Modal Header */}
        <div className="px-5 py-3.5 border-b border-zinc-200 dark:border-[#242A34] bg-zinc-50/90 dark:bg-[#0D1016] flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-zinc-950 dark:bg-white text-white dark:text-zinc-950 flex items-center justify-center shrink-0">
              <Github className="w-4.5 h-4.5" />
            </div>
            <div className="min-w-0">
              <h2 className="text-sm font-semibold text-zinc-950 dark:text-[#F4F6F8] truncate">
                {metadata
                  ? `Push Changes to ${metadata.owner}/${metadata.repo}`
                  : 'Push Changes to GitHub'}
              </h2>
              <p className="text-[11px] text-zinc-500 dark:text-[#8E98A8] truncate">
                {metadata
                  ? `Imported branch: ${metadata.branch} · ${diffItems.length} changed file(s) detected`
                  : 'Connect and import a GitHub repository to commit repairs directly.'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              if (!pushing && !creatingPr) onClose();
            }}
            aria-label="Close GitHub push dialog"
            className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-900 dark:hover:text-white cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 min-h-0 overflow-y-auto p-5 space-y-4">
          {!metadata ? (
            <div className="rounded-xl border border-zinc-200 dark:border-[#242A34] bg-zinc-50 dark:bg-[#0B0E14] p-6 text-center space-y-3">
              <FolderGit2 className="w-8 h-8 mx-auto text-sky-500" />
              <div className="space-y-1">
                <p className="text-sm font-semibold text-zinc-950 dark:text-[#F4F6F8]">
                  No GitHub repository linked to this workspace
                </p>
                <p className="text-xs text-zinc-500 dark:text-[#8E98A8] max-w-md mx-auto">
                  Connect your GitHub account and import a repository first so PRISM AI knows which remote repository and base commit to push to.
                </p>
              </div>
              {onOpenGitHubImport && (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenGitHubImport();
                  }}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-zinc-950 dark:bg-[#F4F6F8] text-white dark:text-[#0B0D10] text-xs font-semibold hover:opacity-90 cursor-pointer"
                >
                  <Github className="w-3.5 h-3.5" />
                  <span>Connect &amp; Import GitHub Repo</span>
                </button>
              )}
            </div>
          ) : pushResult ? (
            /* PUSH COMPLETED VIEW + OPTIONAL PULL REQUEST FLOW */
            <div className="space-y-4">
              <div className="rounded-xl border border-emerald-500/35 bg-emerald-500/[0.08] p-4 space-y-2.5">
                <div className="flex items-start gap-2.5">
                  <CheckCircle2 className="w-5 h-5 text-emerald-500 shrink-0 mt-0.5" />
                  <div className="min-w-0 flex-1 space-y-1">
                    <p className="text-sm font-semibold text-emerald-800 dark:text-emerald-200">
                      Committed &amp; pushed to {pushResult.owner}/{pushResult.repo}
                    </p>
                    <p className="text-xs text-emerald-700/90 dark:text-emerald-300/90">
                      Branch <span className="font-mono-dev font-semibold">{pushResult.branch}</span>
                      {pushResult.createdBranch ? ' (newly created)' : ''} · Commit{' '}
                      <span className="font-mono-dev font-semibold">{pushResult.shortSha}</span> ·{' '}
                      {pushResult.filesCommittedCount} file(s) committed.
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <a
                    href={pushResult.commitUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold"
                  >
                    <GitCommitHorizontal className="w-3.5 h-3.5" />
                    <span>View Commit on GitHub</span>
                    <ExternalLink className="w-3 h-3" />
                  </a>
                  {pushResult.compareUrl && pushResult.branch !== pushResult.defaultBranch && (
                    <a
                      href={pushResult.compareUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-zinc-200 dark:border-[#242A34] bg-white dark:bg-[#141923] text-xs font-medium text-zinc-800 dark:text-[#F4F6F8] hover:bg-zinc-100 dark:hover:bg-[#1B212E]"
                    >
                      <span>View Branch Diff</span>
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  )}
                  {pushResult.branch !== pushResult.defaultBranch && !prResult && (
                    <button
                      type="button"
                      onClick={() => setPrOpen((v) => !v)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-sky-500/35 bg-sky-500/10 text-sky-700 dark:text-sky-300 text-xs font-semibold hover:bg-sky-500/20 cursor-pointer"
                    >
                      <GitPullRequest className="w-3.5 h-3.5" />
                      <span>{prOpen ? 'Hide Pull Request Form' : 'Create Pull Request'}</span>
                    </button>
                  )}
                </div>
              </div>

              {prResult && (
                <div className="rounded-xl border border-sky-500/35 bg-sky-500/[0.08] p-4 flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <p className="text-xs font-semibold text-sky-800 dark:text-sky-200">
                      Pull Request #{prResult.number} opened: {prResult.title}
                    </p>
                    <p className="text-[11px] text-sky-700/85 dark:text-sky-300/85 mt-0.5">
                      {prResult.headBranch} → {prResult.baseBranch}
                    </p>
                  </div>
                  <a
                    href={prResult.url}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-500 text-white text-xs font-semibold"
                  >
                    <span>Open PR on GitHub</span>
                    <ExternalLink className="w-3 h-3" />
                  </a>
                </div>
              )}

              {prOpen && !prResult && (
                <div className="rounded-xl border border-zinc-200 dark:border-[#242A34] bg-zinc-50 dark:bg-[#0B0E14] p-4 space-y-3">
                  <div className="flex items-center justify-between">
                    <h3 className="text-xs font-semibold text-zinc-900 dark:text-[#F4F6F8]">
                      Open Pull Request ({pushResult.branch} → {pushResult.defaultBranch})
                    </h3>
                  </div>
                  <div className="space-y-2">
                    <label className="block text-[11px] font-medium text-zinc-600 dark:text-[#9BA4B0]">
                      Pull Request Title
                      <input
                        type="text"
                        value={prTitle}
                        onChange={(e) => setPrTitle(e.target.value)}
                        maxLength={200}
                        className="mt-1 w-full rounded-lg border border-zinc-200 dark:border-[#242A34] bg-white dark:bg-[#141923] px-3 py-1.5 text-xs text-zinc-900 dark:text-[#F4F6F8] focus:outline-none focus:border-sky-500"
                      />
                    </label>
                    <label className="block text-[11px] font-medium text-zinc-600 dark:text-[#9BA4B0]">
                      Description
                      <textarea
                        rows={5}
                        value={prBody}
                        onChange={(e) => setPrBody(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-zinc-200 dark:border-[#242A34] bg-white dark:bg-[#141923] px-3 py-2 text-xs font-mono-dev text-zinc-900 dark:text-[#F4F6F8] focus:outline-none focus:border-sky-500"
                      />
                    </label>
                  </div>
                  {prError && (
                    <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-700 dark:text-rose-200">
                      {prError}
                    </div>
                  )}
                  <div className="flex justify-end">
                    <button
                      type="button"
                      disabled={creatingPr || !prTitle.trim()}
                      onClick={() => void handleCreatePullRequest()}
                      className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-500 text-white text-xs font-semibold disabled:opacity-45 cursor-pointer"
                    >
                      {creatingPr ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <GitPullRequest className="w-3.5 h-3.5" />
                      )}
                      <span>{creatingPr ? 'Creating PR...' : 'Create Pull Request'}</span>
                    </button>
                  </div>
                </div>
              )}
            </div>
          ) : diffItems.length === 0 ? (
            <div className="rounded-xl border border-zinc-200 dark:border-[#242A34] bg-zinc-50 dark:bg-[#0B0E14] p-6 text-center space-y-2">
              <CheckCircle2 className="w-7 h-7 mx-auto text-emerald-500" />
              <p className="text-sm font-semibold text-zinc-900 dark:text-[#F4F6F8]">
                No outgoing code changes to push
              </p>
              <p className="text-xs text-zinc-500 dark:text-[#8E98A8]">
                Apply approved repair patches or edit workspace files first. Only modified or added files differ from your imported commit.
              </p>
            </div>
          ) : (
            /* REVIEW DIFF + SECURITY SCAN + BRANCH + CONFIRMATION */
            <>
              {/* 1. Branch Target & Commit Message */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="rounded-xl border border-zinc-200 dark:border-[#242A34] bg-zinc-50/70 dark:bg-[#0B0E14] p-3.5 space-y-2.5">
                  <p className="text-xs font-semibold text-zinc-900 dark:text-[#F4F6F8] flex items-center gap-1.5">
                    <GitBranch className="w-3.5 h-3.5 text-sky-500" />
                    <span>Target Branch</span>
                  </p>

                  <div className="space-y-2 text-xs">
                    <label className="flex items-start gap-2 cursor-pointer">
                      <input
                        type="radio"
                        name="gh-branch-mode"
                        checked={branchMode === 'new'}
                        onChange={() => setBranchMode('new')}
                        className="mt-0.5 accent-sky-500"
                      />
                      <div className="flex-1 min-w-0">
                        <span className="font-medium text-zinc-900 dark:text-[#F4F6F8]">
                          Create new branch <span className="text-emerald-600 dark:text-emerald-400 text-[10.5px]">(Recommended)</span>
                        </span>
                        <input
                          type="text"
                          value={newBranchName}
                          onChange={(e) => {
                            setBranchMode('new');
                            setNewBranchName(e.target.value);
                          }}
                          placeholder="prism-ai/repair-2026-12-18"
                          className="mt-1 w-full rounded-lg border border-zinc-200 dark:border-[#242A34] bg-white dark:bg-[#141923] px-2.5 py-1.5 font-mono-dev text-[11px] text-zinc-900 dark:text-[#F4F6F8] focus:outline-none focus:border-sky-500"
                        />
                      </div>
                    </label>

                    <label className="flex items-start gap-2 cursor-pointer">
                      <input
                        type="radio"
                        name="gh-branch-mode"
                        checked={branchMode === 'existing'}
                        onChange={() => setBranchMode('existing')}
                        className="mt-0.5 accent-sky-500"
                      />
                      <div className="flex-1 min-w-0">
                        <span className="font-medium text-zinc-900 dark:text-[#F4F6F8]">
                          Push to existing branch
                        </span>
                        <select
                          value={existingBranch}
                          onChange={(e) => {
                            setBranchMode('existing');
                            setExistingBranch(e.target.value);
                          }}
                          className="mt-1 w-full rounded-lg border border-zinc-200 dark:border-[#242A34] bg-white dark:bg-[#141923] px-2.5 py-1.5 font-mono-dev text-[11px] text-zinc-900 dark:text-[#F4F6F8] focus:outline-none focus:border-sky-500"
                        >
                          {(availableBranches.length > 0
                            ? availableBranches
                            : [metadata.branch || 'main']
                          ).map((b) => (
                            <option key={b} value={b}>
                              {b}
                              {b === metadata.defaultBranch ? ' (default)' : ''}
                            </option>
                          ))}
                        </select>
                        {branchMode === 'existing' && existingBranch === metadata.defaultBranch && (
                          <p className="mt-1 text-[10.5px] text-amber-700 dark:text-amber-300 flex items-center gap-1">
                            <AlertTriangle className="w-3 h-3 shrink-0" />
                            <span>
                              Pushing directly to default branch ({metadata.defaultBranch}). Consider creating a branch instead.
                            </span>
                          </p>
                        )}
                      </div>
                    </label>
                  </div>
                </div>

                <div className="rounded-xl border border-zinc-200 dark:border-[#242A34] bg-zinc-50/70 dark:bg-[#0B0E14] p-3.5 space-y-2.5">
                  <p className="text-xs font-semibold text-zinc-900 dark:text-[#F4F6F8] flex items-center gap-1.5">
                    <GitCommitHorizontal className="w-3.5 h-3.5 text-sky-500" />
                    <span>Commit Message</span>
                  </p>
                  <textarea
                    rows={3}
                    maxLength={500}
                    value={commitMessage}
                    onChange={(e) => setCommitMessage(e.target.value)}
                    placeholder="fix: resolve approved PRISM AI code review findings"
                    className="w-full rounded-lg border border-zinc-200 dark:border-[#242A34] bg-white dark:bg-[#141923] px-2.5 py-2 text-xs text-zinc-900 dark:text-[#F4F6F8] focus:outline-none focus:border-sky-500"
                  />
                  <p className="text-[10.5px] text-zinc-500 dark:text-[#8E98A8]">
                    {selectedChanges.length} of {diffItems.length} file(s) selected · Non-destructive Git Data commit (force push disabled).
                  </p>
                </div>
              </div>

              {/* 2. Outgoing Secret & Preflight Verification Gate */}
              <div className="rounded-xl border border-zinc-200 dark:border-[#242A34] bg-zinc-50/70 dark:bg-[#0B0E14] p-3.5 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-zinc-900 dark:text-[#F4F6F8] flex items-center gap-1.5">
                    {preflightLoading ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-sky-500" />
                    ) : preflight?.secretScan.clean && preflight.canPush && !preflight.conflictDetected ? (
                      <ShieldCheck className="w-3.5 h-3.5 text-emerald-500" />
                    ) : (
                      <ShieldAlert className="w-3.5 h-3.5 text-amber-500" />
                    )}
                    <span>Pre-Push Safety, Permissions &amp; Secret Scan</span>
                  </span>
                  <button
                    type="button"
                    disabled={preflightLoading || selectedChanges.length === 0}
                    onClick={() => void runPreflight()}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-zinc-200 dark:border-[#242A34] bg-white dark:bg-[#141923] text-[11px] font-medium text-zinc-700 dark:text-[#C8D0DC] hover:bg-zinc-100 dark:hover:bg-[#1B212E] cursor-pointer disabled:opacity-45"
                  >
                    <RefreshCw className={`w-3 h-3 ${preflightLoading ? 'animate-spin' : ''}`} />
                    <span>Re-check</span>
                  </button>
                </div>

                {preflightError && (
                  <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-700 dark:text-rose-200 flex items-start gap-2">
                    <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                    <span>{preflightError}</span>
                  </div>
                )}

                {preflight && (
                  <div className="space-y-2 text-xs">
                    {/* Secret Scan Banner */}
                    <div
                      className={`rounded-lg border px-3 py-2 ${
                        preflight.secretScan.clean
                          ? 'border-emerald-500/25 bg-emerald-500/10 text-emerald-800 dark:text-emerald-200'
                          : 'border-rose-500/35 bg-rose-500/10 text-rose-800 dark:text-rose-200'
                      }`}
                    >
                      <p className="font-medium">{preflight.secretScan.summary}</p>
                      {!preflight.secretScan.clean && preflight.secretScan.findings.length > 0 && (
                        <ul className="mt-1.5 space-y-1 text-[11px]">
                          {preflight.secretScan.findings.map((item, idx) => (
                            <li key={`${item.path}-${item.line}-${idx}`} className="font-mono-dev">
                              <span className="font-semibold">{item.path}:{item.line}</span> — {item.ruleName} ({item.redactedPreview})
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>

                    {/* Permission or Branch Protection Warning */}
                    {!preflight.canPush && (
                      <div className="rounded-lg border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-rose-800 dark:text-rose-200 flex items-start gap-2">
                        <Lock className="w-4 h-4 shrink-0 mt-0.5" />
                        <span>{preflight.pushPermissionReason}</span>
                      </div>
                    )}

                    {/* Conflict Warning */}
                    {preflight.conflictDetected && (
                      <div className="rounded-lg border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-amber-800 dark:text-amber-200 flex items-start gap-2">
                        <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                        <span>{preflight.conflictMessage}</span>
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* 3. Changed Files & Line-by-Line Diff Preview */}
              <div className="space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold text-zinc-900 dark:text-[#F4F6F8] flex items-center gap-1.5">
                    <FileDiff className="w-3.5 h-3.5 text-sky-500" />
                    <span>Changed Files to Commit ({selectedChanges.length}/{diffItems.length})</span>
                  </span>
                </div>

                <div className="space-y-2">
                  {diffItems.map(({ change, originalContent, repairedContent }) => {
                    const checked = selectedPaths.has(change.path);
                    const expanded = expandedDiffPath === change.path;
                    return (
                      <div
                        key={change.path}
                        className="rounded-xl border border-zinc-200 dark:border-[#242A34] bg-white dark:bg-[#0B0E14] overflow-hidden"
                      >
                        <div className="px-3 py-2 flex items-center justify-between gap-2 bg-zinc-50/70 dark:bg-[#11151C]">
                          <div className="flex items-center gap-2.5 min-w-0">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => handleToggleFile(change.path)}
                              aria-label={`Include ${change.path}`}
                              className="accent-sky-500"
                            />
                            <button
                              type="button"
                              onClick={() => setExpandedDiffPath(expanded ? null : change.path)}
                              className="flex items-center gap-1.5 text-left min-w-0 cursor-pointer"
                            >
                              {expanded ? (
                                <ChevronDown className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                              ) : (
                                <ChevronRight className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                              )}
                              <span className="font-mono-dev text-xs text-zinc-900 dark:text-[#F4F6F8] truncate">
                                {change.path}
                              </span>
                            </button>
                          </div>
                          <div className="flex items-center gap-2 shrink-0 text-[11px] font-mono-dev tabular-nums">
                            <span className="px-1.5 py-0.5 rounded bg-zinc-200/70 dark:bg-[#1B212E] text-[10px] font-sans uppercase text-zinc-700 dark:text-[#C8D0DC]">
                              {change.status}
                            </span>
                            <span className="text-emerald-600 dark:text-emerald-400">
                              +{change.additions}
                            </span>
                            <span className="text-rose-600 dark:text-rose-400">
                              -{change.deletions}
                            </span>
                          </div>
                        </div>

                        {expanded && (
                          <div className="p-2.5 border-t border-zinc-200/80 dark:border-[#242A34] max-h-64 overflow-y-auto">
                            <LineDiffViewer
                              originalSnippet={originalContent}
                              fixedSnippet={repairedContent}
                              startLine={1}
                              endLine={Math.max(1, originalContent.split(/\r?\n/).length)}
                              mode="unified"
                            />
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>

              {pushError && (
                <div className="rounded-xl border border-rose-500/35 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-700 dark:text-rose-200 flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{pushError}</span>
                </div>
              )}

              {pushStageLabel && (
                <div className="rounded-xl border border-sky-500/30 bg-sky-500/10 px-3.5 py-2.5 text-xs text-sky-700 dark:text-sky-200 flex items-center gap-2">
                  <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                  <span>{pushStageLabel}</span>
                </div>
              )}
            </>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3 border-t border-zinc-200 dark:border-[#242A34] bg-zinc-50/90 dark:bg-[#0D1016] flex flex-wrap items-center justify-between gap-3 shrink-0">
          {!metadata || pushResult || diffItems.length === 0 ? (
            <div className="w-full flex justify-end">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-1.5 rounded-lg border border-zinc-200 dark:border-[#242A34] bg-white dark:bg-[#141923] text-xs font-medium text-zinc-800 dark:text-[#F4F6F8] hover:bg-zinc-100 dark:hover:bg-[#1B212E] cursor-pointer"
              >
                Close
              </button>
            </div>
          ) : (
            <>
              <label className="flex items-center gap-2 text-xs text-zinc-700 dark:text-[#D5DCE6] cursor-pointer">
                <input
                  type="checkbox"
                  checked={explicitConfirm}
                  onChange={(e) => setExplicitConfirm(e.target.checked)}
                  className="accent-sky-500"
                />
                <span>
                  I reviewed the diffs and confirm pushing {selectedChanges.length} file(s) to{' '}
                  <span className="font-mono-dev font-semibold">{activeTargetBranch || '...'}</span>
                </span>
              </label>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={pushing}
                  onClick={onClose}
                  className="px-3.5 py-1.5 rounded-lg border border-zinc-200 dark:border-[#242A34] bg-white dark:bg-[#141923] text-xs font-medium text-zinc-800 dark:text-[#F4F6F8] hover:bg-zinc-100 dark:hover:bg-[#1B212E] cursor-pointer disabled:opacity-45"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={!canPushNow}
                  onClick={() => void handleConfirmPush()}
                  className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-zinc-950 dark:bg-[#F4F6F8] text-white dark:text-[#0B0D10] text-xs font-semibold hover:opacity-90 disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
                >
                  {pushing ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <UploadCloud className="w-3.5 h-3.5" />
                  )}
                  <span>{pushing ? 'Pushing...' : 'Confirm & Push to GitHub'}</span>
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
