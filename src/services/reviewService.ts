import type {
  AdminDiagnosticsSnapshot,
  AgentExecutionRunSnapshot,
  DocumentAnalysisResult,
  FrameworkAnalysisResult,
  GeminiLiveTokenResponse,
  GitCommitResult,
  GitHubBranchSummary,
  GitHubCommitSummary,
  GitHubConnectionStatus,
  GitHubPullRequestSummary,
  GitHubRepoSummary,
  GitPullRequestResult,
  HumanDecisionStatus,
  ImportedWorkspaceDetail,
  ImportedWorkspaceSummary,
  MultiFilePatchPlan,
  ReviewAgentId,
  ReviewReport,
  WorkspaceDiffSummary,
  WorkspaceFileMutationOp,
} from '../types/contracts';
import { apiUrl, resolveAuthHeader } from './workspaceService';

async function apiRequest<T>(
  path: string,
  options: RequestInit = {},
): Promise<T> {
  const authHeader = await resolveAuthHeader();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(authHeader ? { Authorization: authHeader } : {}),
    ...(options.headers as Record<string, string> | undefined),
  };

  const res = await fetch(apiUrl(path), {
    credentials: 'include',
    ...options,
    headers,
  });

  const data = (await res.json().catch(() => ({}))) as { error?: string; code?: string };
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data as T;
}

/* -------------------------------------------------------------------------- */
/* GitHub OAuth & Repository Operations                                       */
/* -------------------------------------------------------------------------- */

export function getGitHubStatus(): Promise<GitHubConnectionStatus> {
  return apiRequest<GitHubConnectionStatus>('/api/github/status');
}

export function getGitHubConnectUrl(): Promise<{ url: string; callbackUrl: string }> {
  return apiRequest<{ url: string; callbackUrl: string }>('/api/github/oauth/url');
}

export function disconnectGitHub(): Promise<{ ok: boolean; status: GitHubConnectionStatus }> {
  return apiRequest('/api/github/disconnect', { method: 'POST', body: '{}' });
}

export function fetchGitHubRepos(
  query: string,
  page = 1,
  signal?: AbortSignal,
): Promise<{ connected: boolean; repos: GitHubRepoSummary[]; hasMore: boolean }> {
  const params = new URLSearchParams();
  if (query.trim()) params.set('q', query.trim());
  params.set('page', String(page));
  return apiRequest(`/api/github/repos?${params.toString()}`, { signal });
}

export function fetchGitHubBranches(
  repo: string,
  signal?: AbortSignal,
): Promise<{ branches: GitHubBranchSummary[] }> {
  return apiRequest(`/api/github/branches?repo=${encodeURIComponent(repo)}`, { signal });
}

export function fetchGitHubCommits(
  repo: string,
  branch?: string,
  signal?: AbortSignal,
): Promise<{ commits: GitHubCommitSummary[] }> {
  const params = new URLSearchParams({ repo });
  if (branch) params.set('branch', branch);
  return apiRequest(`/api/github/commits?${params.toString()}`, { signal });
}

export function fetchGitHubPulls(
  repo: string,
  state: 'open' | 'closed' | 'all' = 'open',
  signal?: AbortSignal,
): Promise<{ pulls: GitHubPullRequestSummary[] }> {
  const params = new URLSearchParams({ repo, state });
  return apiRequest(`/api/github/pulls?${params.toString()}`, { signal });
}

export function importGitHubSource(payload: {
  repo: string;
  branch?: string;
  commitSha?: string;
  prNumber?: number;
  selectedPaths?: string[];
}): Promise<{ ok: boolean; importDetail: ImportedWorkspaceDetail }> {
  return apiRequest('/api/github/import', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function publishGitHubPrComment(payload: {
  repoFullName: string;
  prNumber: number;
  reviewId: string;
  body: string;
  confirmed: boolean;
}): Promise<{ ok: boolean; commentId: string; commentUrl: string; report: ReviewReport | null }> {
  return apiRequest(`/api/github/pulls/${payload.prNumber}/comment`, {
    method: 'POST',
    body: JSON.stringify({
      repoFullName: payload.repoFullName,
      reviewId: payload.reviewId,
      body: payload.body,
      confirmed: payload.confirmed,
    }),
  });
}

/* -------------------------------------------------------------------------- */
/* Safe ZIP, Individual Files, Diff & Paste Imports                           */
/* -------------------------------------------------------------------------- */

export function listImports(): Promise<{ imports: ImportedWorkspaceSummary[] }> {
  return apiRequest('/api/imports');
}

export function getImportDetail(id: string): Promise<{ importDetail: ImportedWorkspaceDetail }> {
  return apiRequest(`/api/imports/${encodeURIComponent(id)}`);
}

export function uploadZipImport(payload: {
  archiveName: string;
  base64Zip: string;
}): Promise<{ ok: boolean; importDetail: ImportedWorkspaceDetail }> {
  return apiRequest('/api/imports/zip', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function uploadFilesImport(payload: {
  label?: string;
  files: Array<{ name: string; content: string }>;
}): Promise<{ ok: boolean; importDetail: ImportedWorkspaceDetail }> {
  return apiRequest('/api/imports/files', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function attachDiffImport(payload: {
  label?: string;
  rawDiff: string;
}): Promise<{ ok: boolean; importDetail: ImportedWorkspaceDetail }> {
  return apiRequest('/api/imports/diff', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function pasteCodeImport(payload: {
  filename: string;
  label?: string;
  content: string;
}): Promise<{ ok: boolean; importDetail: ImportedWorkspaceDetail }> {
  return apiRequest('/api/imports/paste', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function deleteImport(id: string): Promise<{ ok: boolean }> {
  return apiRequest(`/api/imports/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}

/* -------------------------------------------------------------------------- */
/* Multi-Agent Code Review & Human Controls                                   */
/* -------------------------------------------------------------------------- */

export function runMultiAgentReview(payload: {
  importId: string;
  selectedPaths?: string[];
  agents?: ReviewAgentId[];
}): Promise<{ ok: boolean; report: ReviewReport }> {
  return apiRequest('/api/reviews/run', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function startAsyncMultiAgentReview(payload: {
  importId: string;
  selectedPaths?: string[];
  agents?: ReviewAgentId[];
}): Promise<{ ok: boolean; runId: string; snapshot: AgentExecutionRunSnapshot }> {
  return apiRequest('/api/reviews/run-async', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function getReviewRunSnapshot(runId: string): Promise<{
  ok: boolean;
  snapshot: AgentExecutionRunSnapshot;
  report: ReviewReport | null;
}> {
  return apiRequest(`/api/reviews/runs/${encodeURIComponent(runId)}`);
}

export function cancelReviewRun(runId: string): Promise<{
  ok: boolean;
  snapshot: AgentExecutionRunSnapshot | null;
}> {
  return apiRequest(`/api/reviews/runs/${encodeURIComponent(runId)}/cancel`, {
    method: 'POST',
  });
}

export function subscribeToReviewRunEvents(
  runId: string,
  onUpdate: (snapshot: AgentExecutionRunSnapshot, report: ReviewReport | null) => void,
  onError?: () => void,
): () => void {
  const controller = new AbortController();
  void (async () => {
    try {
      const authHeader = await resolveAuthHeader();
      const res = await fetch(apiUrl(`/api/reviews/runs/${encodeURIComponent(runId)}/events`), {
        credentials: 'include',
        headers: authHeader ? { Authorization: authHeader } : {},
        signal: controller.signal,
      });
      if (!res.ok || !res.body) {
        onError?.();
        return;
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const parts = buffer.split('\n\n');
        buffer = parts.pop() || '';
        for (const chunk of parts) {
          const line = chunk.split('\n').find((l) => l.startsWith('data: '));
          if (!line) continue;
          try {
            const payload = JSON.parse(line.slice(6)) as {
              snapshot: AgentExecutionRunSnapshot;
              report: ReviewReport | null;
            };
            onUpdate(payload.snapshot, payload.report);
          } catch {
            // ignore malformed frame
          }
        }
      }
    } catch {
      if (!controller.signal.aborted) onError?.();
    }
  })();
  return () => controller.abort();
}

export function fetchAdminDiagnostics(): Promise<{
  ok: boolean;
  diagnostics: AdminDiagnosticsSnapshot;
}> {
  return apiRequest('/api/admin/diagnostics');
}

export function listReviews(): Promise<{ reviews: ReviewReport[] }> {
  return apiRequest('/api/reviews');
}

export function getReviewReport(id: string): Promise<{ report: ReviewReport }> {
  return apiRequest(`/api/reviews/${encodeURIComponent(id)}`);
}

export function updateFindingDecision(payload: {
  reviewId: string;
  findingId: string;
  humanDecision?: HumanDecisionStatus;
  reviewerNotes?: string;
}): Promise<{ ok: boolean; report: ReviewReport }> {
  return apiRequest(
    `/api/reviews/${encodeURIComponent(payload.reviewId)}/findings/${encodeURIComponent(payload.findingId)}`,
    {
      method: 'PATCH',
      body: JSON.stringify({
        ...(payload.humanDecision ? { humanDecision: payload.humanDecision } : {}),
        ...(typeof payload.reviewerNotes === 'string' ? { reviewerNotes: payload.reviewerNotes } : {}),
      }),
    },
  );
}

export function requestFindingExplanation(payload: {
  reviewId: string;
  findingId: string;
  question?: string;
}): Promise<{ ok: boolean; explanation: string; report: ReviewReport | null }> {
  return apiRequest(
    `/api/reviews/${encodeURIComponent(payload.reviewId)}/findings/${encodeURIComponent(payload.findingId)}/explain`,
    {
      method: 'POST',
      body: JSON.stringify({ question: payload.question || '' }),
    },
  );
}

/* -------------------------------------------------------------------------- */
/* Persisted Workspace Edits, Diff, Git Sync & Multi-File AI Patches          */
/* -------------------------------------------------------------------------- */

export function saveWorkspaceFiles(
  importId: string,
  ops: WorkspaceFileMutationOp[],
): Promise<{
  ok: boolean;
  importDetail: ImportedWorkspaceDetail;
  diff: WorkspaceDiffSummary;
  framework: FrameworkAnalysisResult;
}> {
  return apiRequest(`/api/imports/${encodeURIComponent(importId)}/files`, {
    method: 'PATCH',
    body: JSON.stringify({ ops }),
  });
}

export function fetchWorkspaceDiff(importId: string): Promise<{
  ok: boolean;
  diff: WorkspaceDiffSummary;
  framework: FrameworkAnalysisResult;
}> {
  return apiRequest(`/api/imports/${encodeURIComponent(importId)}/diff`);
}

export function createGitBranch(payload: {
  repoFullName: string;
  branchName: string;
  fromBranch?: string;
  importId?: string;
}): Promise<{ ok: boolean; branch: string; sha: string }> {
  return apiRequest('/api/github/git/branch', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function commitWorkspaceToGit(payload: {
  importId?: string;
  repoFullName: string;
  branchName: string;
  commitMessage: string;
  changes?: Array<{ path: string; status: 'added' | 'modified' | 'deleted'; content?: string }>;
  confirmed: boolean;
}): Promise<GitCommitResult> {
  return apiRequest('/api/github/git/commit', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function createGitPullRequest(payload: {
  repoFullName: string;
  title: string;
  body: string;
  headBranch: string;
  baseBranch?: string;
  confirmed: boolean;
}): Promise<GitPullRequestResult> {
  return apiRequest('/api/github/git/pull-request', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function generateAiPatchPlan(payload: {
  instruction: string;
  activeFilePath?: string | null;
  files: Array<{ path: string; content: string; language: string }>;
}): Promise<{ ok: boolean; plan: MultiFilePatchPlan }> {
  return apiRequest('/api/code/patch-plan', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function analyzeDocumentFile(payload: {
  fileName: string;
  base64Data: string;
  prompt?: string;
}): Promise<DocumentAnalysisResult> {
  return apiRequest('/api/docs/analyze', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function requestGeminiLiveToken(
  studioContextSummary?: string,
): Promise<GeminiLiveTokenResponse> {
  return apiRequest('/api/ai/live/token', {
    method: 'POST',
    body: JSON.stringify({ studioContextSummary: studioContextSummary || '' }),
  });
}
