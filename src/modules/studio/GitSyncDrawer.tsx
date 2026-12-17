import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ExternalLink,
  GitBranch,
  GitCommit,
  GitPullRequest,
  Loader2,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  X,
} from 'lucide-react';
import type {
  GitCommitResult,
  GitPullRequestResult,
  ImportedWorkspaceDetail,
  WorkspaceDiffSummary,
} from '../../types/contracts';
import {
  createGitBranch,
  commitWorkspaceToGit,
  createGitPullRequest,
  fetchWorkspaceDiff,
  saveWorkspaceFiles,
} from '../../services/reviewService';

interface GitSyncDrawerProps {
  open: boolean;
  importDetail: ImportedWorkspaceDetail | null;
  githubConnected: boolean;
  githubUsername: string | null;
  onClose: () => void;
  onWorkspaceUpdated: (updated: ImportedWorkspaceDetail) => void;
}

export const GitSyncDrawer: React.FC<GitSyncDrawerProps> = ({
  open,
  importDetail,
  githubConnected,
  githubUsername,
  onClose,
  onWorkspaceUpdated,
}) => {
  const [diff, setDiff] = useState<WorkspaceDiffSummary | null>(null);
  const [loadingDiff, setLoadingDiff] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [newBranchName, setNewBranchName] = useState('');
  const [targetBranch, setTargetBranch] = useState(importDetail?.branch || 'main');
  const [commitMessage, setCommitMessage] = useState('');
  const [prTitle, setPrTitle] = useState('');
  const [prBody, setPrBody] = useState('');
  const [lastCommit, setLastCommit] = useState<GitCommitResult | null>(null);
  const [lastPr, setLastPr] = useState<GitPullRequestResult | null>(null);

  const loadDiff = useCallback(async () => {
    if (!importDetail?.id) return;
    setLoadingDiff(true);
    setError(null);
    try {
      const res = await fetchWorkspaceDiff(importDetail.id);
      setDiff(res.diff);
      if (res.diff.branch) setTargetBranch(res.diff.branch);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to compute workspace diff.');
    } finally {
      setLoadingDiff(false);
    }
  }, [importDetail?.id]);

  useEffect(() => {
    if (!open) return;
    void loadDiff();
  }, [open, loadDiff]);

  if (!open) return null;

  const isMainBranch =
    targetBranch.trim() === 'main' || targetBranch.trim() === 'master';

  const handleRevertFile = async (filePath: string) => {
    if (!importDetail?.id || busyAction) return;
    setBusyAction(`revert:${filePath}`);
    setError(null);
    try {
      const res = await saveWorkspaceFiles(importDetail.id, [
        { action: 'reset', path: filePath },
      ]);
      onWorkspaceUpdated(res.importDetail);
      setDiff(res.diff);
      setNotice(`Reverted ${filePath} to imported baseline.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to revert file.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleCreateBranch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!importDetail?.repoFullName || !newBranchName.trim() || busyAction) return;
    setBusyAction('branch');
    setError(null);
    setNotice(null);
    try {
      const res = await createGitBranch({
        repoFullName: importDetail.repoFullName,
        branchName: newBranchName.trim(),
        fromBranch: importDetail.branch || 'main',
        importId: importDetail.id,
      });
      setTargetBranch(res.branch);
      setNewBranchName('');
      setNotice(`Created feature branch "${res.branch}" from ${importDetail.branch || 'main'}.`);
      await loadDiff();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create branch.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleCommit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!importDetail?.id || !importDetail.repoFullName || busyAction) return;
    if (isMainBranch) {
      setError(
        'Direct commits to main/master are blocked by PRISM AI governance. Create a feature branch and submit a Pull Request for Priyatham (P4 Super Admin) review.',
      );
      return;
    }
    setBusyAction('commit');
    setError(null);
    setNotice(null);
    try {
      const res = await commitWorkspaceToGit({
        importId: importDetail.id,
        repoFullName: importDetail.repoFullName,
        branchName: targetBranch.trim(),
        commitMessage: commitMessage.trim(),
        confirmed: true,
      });
      setLastCommit(res);
      setCommitMessage('');
      setNotice(`Committed ${res.filesCommitted} file(s) to ${res.branch} (${res.commitSha.slice(0, 7)}).`);
      await loadDiff();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to commit changes.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleCreatePr = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!importDetail?.repoFullName || !prTitle.trim() || busyAction) return;
    setBusyAction('pr');
    setError(null);
    setNotice(null);
    try {
      const res = await createGitPullRequest({
        repoFullName: importDetail.repoFullName,
        title: prTitle.trim(),
        body: prBody.trim(),
        headBranch: targetBranch.trim(),
        baseBranch: 'main',
        confirmed: true,
      });
      setLastPr(res);
      setNotice(`Opened Pull Request #${res.number} targeting main for Priyatham approval.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create Pull Request.');
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Git Synchronization and Pull Requests"
      className="fixed inset-0 z-50 flex justify-end bg-black/60 backdrop-blur-xs"
    >
      <div className="w-full max-w-xl h-full bg-white dark:bg-[#14161a] border-l border-zinc-200 dark:border-white/[0.1] flex flex-col shadow-2xl">
        {/* Header */}
        <div className="px-5 py-3.5 border-b border-zinc-200 dark:border-white/[0.08] flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <GitBranch className="w-4 h-4 text-sky-500 shrink-0" />
            <div className="min-w-0">
              <h2 className="text-sm font-semibold text-zinc-950 dark:text-white truncate">
                Git Diff, Commit &amp; Pull Request Sync
              </h2>
              <p className="text-[11px] text-zinc-500 dark:text-zinc-400 truncate">
                {importDetail?.repoFullName || importDetail?.label || 'No persisted workspace'}
                {importDetail?.commitSha ? ` @ ${importDetail.commitSha.slice(0, 7)}` : ''}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => void loadDiff()}
              className="p-1.5 rounded-lg border border-zinc-200 dark:border-white/[0.1] text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-white/[0.08] cursor-pointer"
              aria-label="Refresh workspace diff"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingDiff ? 'animate-spin' : ''}`} />
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-lg text-zinc-500 hover:bg-zinc-100 dark:hover:bg-white/[0.08] cursor-pointer"
              aria-label="Close Git Sync drawer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-5 text-xs">
          {/* Governance Banner */}
          <div className="rounded-xl border border-sky-500/25 bg-sky-500/10 px-3.5 py-2.5 flex items-start gap-2 text-sky-900 dark:text-sky-200">
            <ShieldCheck className="w-4 h-4 shrink-0 mt-0.5 text-sky-500" />
            <div>
              <p className="font-semibold">Main Branch Protection Active</p>
              <p className="opacity-85 mt-0.5">
                Direct commits to <code>main</code> are blocked. Push to a feature branch and open
                a Pull Request for Priyatham (P4 Super Admin) final approval.
              </p>
            </div>
          </div>

          {error && (
            <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 flex items-start gap-2 text-rose-700 dark:text-rose-200">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          {notice && (
            <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2.5 flex items-start gap-2 text-emerald-700 dark:text-emerald-200">
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{notice}</span>
            </div>
          )}

          {!importDetail ? (
            <p className="text-zinc-500 dark:text-zinc-400">
              Import a repository via GitHub, ZIP, or files to track changed files, inspect unified
              diffs, and sync commits.
            </p>
          ) : (
            <>
              {/* Working Tree Changes */}
              <section className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <h3 className="font-semibold text-zinc-900 dark:text-white">
                    Working Tree Changes ({diff?.changedFiles.length ?? 0})
                  </h3>
                  {diff && (
                    <span className="font-mono-dev text-[11px] text-zinc-500">
                      +{diff.totalAdditions} / -{diff.totalDeletions}
                    </span>
                  )}
                </div>

                {!diff || diff.changedFiles.length === 0 ? (
                  <div className="rounded-xl border border-zinc-200 dark:border-white/[0.08] bg-zinc-50 dark:bg-white/[0.03] px-3.5 py-4 text-zinc-500 dark:text-zinc-400">
                    No uncommitted edits compared to baseline
                    {importDetail.commitSha ? ` (${importDetail.commitSha.slice(0, 7)})` : ''}.
                  </div>
                ) : (
                  <div className="space-y-3">
                    {diff.changedFiles.map((fileDiff) => (
                      <div
                        key={fileDiff.path}
                        className="rounded-xl border border-zinc-200 dark:border-white/[0.1] overflow-hidden"
                      >
                        <div className="px-3 py-2 bg-zinc-50 dark:bg-white/[0.04] flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2 min-w-0">
                            <span
                              className={`px-1.5 py-0.5 rounded text-[10px] font-mono-dev uppercase ${
                                fileDiff.status === 'added'
                                  ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-300'
                                  : fileDiff.status === 'deleted'
                                    ? 'bg-rose-500/15 text-rose-600 dark:text-rose-300'
                                    : 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                              }`}
                            >
                              {fileDiff.status}
                            </span>
                            <span className="font-mono-dev text-zinc-900 dark:text-zinc-100 truncate">
                              {fileDiff.path}
                            </span>
                          </div>
                          <button
                            type="button"
                            onClick={() => void handleRevertFile(fileDiff.path)}
                            disabled={Boolean(busyAction)}
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-zinc-200 dark:border-white/[0.1] text-[10.5px] text-zinc-600 dark:text-zinc-300 hover:bg-zinc-200/50 dark:hover:bg-white/[0.08] cursor-pointer"
                          >
                            <RotateCcw className="w-3 h-3" />
                            <span>Revert</span>
                          </button>
                        </div>
                        <pre className="p-3 overflow-x-auto bg-white dark:bg-[#0d0e11] font-mono-dev text-[11px] leading-5 text-zinc-800 dark:text-zinc-200">
                          {fileDiff.patch}
                        </pre>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              {/* GitHub Write Operations (Only for GitHub Repos) */}
              {importDetail.repoFullName && (
                <section className="space-y-4 pt-3 border-t border-zinc-200 dark:border-white/[0.08]">
                  <div className="flex items-center justify-between">
                    <h3 className="font-semibold text-zinc-900 dark:text-white">
                      GitHub Synchronization
                    </h3>
                    <span className="text-[11px] text-zinc-500 dark:text-zinc-400">
                      {githubConnected
                        ? `Connected as @${githubUsername}`
                        : 'Connect GitHub OAuth via + modal to push commits/PRs'}
                    </span>
                  </div>

                  {/* Create Feature Branch */}
                  <form onSubmit={handleCreateBranch} className="space-y-2">
                    <label className="block font-medium text-zinc-700 dark:text-zinc-300">
                      1. Create Feature Branch (from {importDetail.branch || 'main'})
                    </label>
                    <div className="flex gap-2">
                      <input
                        type="text"
                        value={newBranchName}
                        onChange={(e) => setNewBranchName(e.target.value)}
                        placeholder="feat/prism-security-fix"
                        className="flex-1 rounded-xl border border-zinc-200 dark:border-white/[0.12] bg-zinc-50 dark:bg-white/[0.04] px-3 py-2 font-mono-dev text-zinc-900 dark:text-white focus:outline-none"
                      />
                      <button
                        type="submit"
                        disabled={!githubConnected || !newBranchName.trim() || Boolean(busyAction)}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-zinc-200 dark:border-white/[0.15] font-medium text-zinc-800 dark:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-white/[0.08] disabled:opacity-45 cursor-pointer"
                      >
                        {busyAction === 'branch' && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                        <span>Create Branch</span>
                      </button>
                    </div>
                  </form>

                  {/* Commit Changes */}
                  <form onSubmit={handleCommit} className="space-y-2">
                    <label className="block font-medium text-zinc-700 dark:text-zinc-300">
                      2. Commit Edited Files to Branch
                    </label>
                    <input
                      type="text"
                      value={targetBranch}
                      onChange={(e) => setTargetBranch(e.target.value)}
                      placeholder="Target feature branch"
                      className="w-full rounded-xl border border-zinc-200 dark:border-white/[0.12] bg-zinc-50 dark:bg-white/[0.04] px-3 py-2 font-mono-dev text-zinc-900 dark:text-white focus:outline-none"
                    />
                    <div className="flex gap-2">
                      <input
                        type="text"
                        value={commitMessage}
                        onChange={(e) => setCommitMessage(e.target.value)}
                        placeholder="fix: remediate input validation & cleanup"
                        className="flex-1 rounded-xl border border-zinc-200 dark:border-white/[0.12] bg-zinc-50 dark:bg-white/[0.04] px-3 py-2 text-zinc-900 dark:text-white focus:outline-none"
                      />
                      <button
                        type="submit"
                        disabled={
                          !githubConnected ||
                          !commitMessage.trim() ||
                          !diff?.changedFiles.length ||
                          isMainBranch ||
                          Boolean(busyAction)
                        }
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-zinc-950 dark:bg-white text-white dark:text-zinc-950 font-medium hover:opacity-90 disabled:opacity-45 cursor-pointer"
                      >
                        {busyAction === 'commit' ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <GitCommit className="w-3.5 h-3.5" />
                        )}
                        <span>Commit &amp; Push</span>
                      </button>
                    </div>
                  </form>

                  {lastCommit && (
                    <a
                      href={lastCommit.commitUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1.5 text-sky-600 dark:text-sky-400 hover:underline"
                    >
                      <span>View Commit {lastCommit.commitSha.slice(0, 7)} on GitHub</span>
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  )}

                  {/* Create Pull Request */}
                  <form onSubmit={handleCreatePr} className="space-y-2 pt-2">
                    <label className="block font-medium text-zinc-700 dark:text-zinc-300">
                      3. Open Pull Request ({targetBranch} → main)
                    </label>
                    <input
                      type="text"
                      value={prTitle}
                      onChange={(e) => setPrTitle(e.target.value)}
                      placeholder="PR Title (e.g., fix: PRISM AI security & code quality updates)"
                      className="w-full rounded-xl border border-zinc-200 dark:border-white/[0.12] bg-zinc-50 dark:bg-white/[0.04] px-3 py-2 text-zinc-900 dark:text-white focus:outline-none"
                    />
                    <textarea
                      rows={2}
                      value={prBody}
                      onChange={(e) => setPrBody(e.target.value)}
                      placeholder="Summary of changes for Priyatham (P4 Super Admin) review..."
                      className="w-full rounded-xl border border-zinc-200 dark:border-white/[0.12] bg-zinc-50 dark:bg-white/[0.04] px-3 py-2 text-zinc-900 dark:text-white focus:outline-none resize-none"
                    />
                    <button
                      type="submit"
                      disabled={
                        !githubConnected ||
                        !prTitle.trim() ||
                        isMainBranch ||
                        Boolean(busyAction)
                      }
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl border border-zinc-200 dark:border-white/[0.15] font-medium text-zinc-900 dark:text-white hover:bg-zinc-100 dark:hover:bg-white/[0.08] disabled:opacity-45 cursor-pointer"
                    >
                      {busyAction === 'pr' ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <GitPullRequest className="w-3.5 h-3.5" />
                      )}
                      <span>Create Pull Request</span>
                    </button>
                  </form>

                  {lastPr && (
                    <a
                      href={lastPr.htmlUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1.5 text-emerald-600 dark:text-emerald-400 hover:underline"
                    >
                      <span>
                        PR #{lastPr.number}: {lastPr.title}
                      </span>
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  )}
                </section>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
};
