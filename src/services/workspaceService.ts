import { getInMemorySessionToken } from '../auth/sessionToken';
import { auth } from '../firebase/firebase';
import type {
  AiAttachment,
  AiConversation,
  AiEngineStatus,
  AiHealthReport,
  AiMessage,
  AiProcessStep,
  AiProviderDescriptor,
  AiSpeedMode,
  AiWorkspaceMode,
  AuthUser,
  CodeAnalyzeStreamEvent,
  CodeFinding,
  CodeFixSuggestion,
  CodeProjectFile,
  CodeReviewHistoryEntry,
  CodeReviewReport,
  DashboardSummary,
  GitHubBranchItem,
  GitHubCommitItem,
  GitHubConnectionStatus,
  GitHubImportMetadata,
  GitHubImportProgressEvent,
  GitHubPrPublishCommentInput,
  GitHubPrPublishResult,
  GitHubRepoDetails,
  GitHubRepoListResponse,
  GitHubSyncStatusResponse,
  GroqModelId,
  GroqSettingsPublic,
  GroqTestResult,
  IndependentVerificationReportUi,
  ManagedAiProviderId,
  ManagedProviderPublic,
  ManagedProviderTestResult,
  MultiProviderResponse,
  PrismProject,
  ProviderExecutionMode,
  RepairVerificationResult,
  SavedItem,
  TeamAdminOverview,
  TeamApprovalStatus,
  TeamAuditLogRecord,
  TeamDocOrigin,
  TeamDocType,
  TeamDocumentRecord,
  TeamDocumentVersionRecord,
  TeamFolderTreeSummary,
  TeamMemberBinding,
  TeamMemberIdentity,
  TeamMemberKey,
  TeamMemberMeta,
  TeamPromptArchiveRecord,
  TeamSubfolder,
  TeamTaskPriority,
  TeamTaskRecord,
  TeamTaskStatus,
  ThemeMode,
  UserPreferences,
} from '../types/contracts';

const API_BASE = ((import.meta.env.VITE_API_BASE_URL as string | undefined) || '')
  .trim()
  .replace(/\/+$/, '');

function apiUrl(path: string): string {
  return `${API_BASE}${path}`;
}

export class WorkspaceApiError extends Error {
  status: number;
  code?: string;
  requestId?: string;
  retryable?: boolean;
  partialText?: string;
  actionUrl?: string | null;
  callbackUrl?: string | null;

  constructor(
    message: string,
    status: number,
    code?: string,
    options?: {
      requestId?: string;
      retryable?: boolean;
      partialText?: string;
      actionUrl?: string | null;
      callbackUrl?: string | null;
    },
  ) {
    super(message);
    this.name = 'WorkspaceApiError';
    this.status = status;
    this.code = code;
    this.requestId = options?.requestId;
    this.retryable = options?.retryable;
    this.partialText = options?.partialText;
    this.actionUrl = options?.actionUrl ?? null;
    this.callbackUrl = options?.callbackUrl ?? null;
  }
}

async function resolveAuthHeader(): Promise<string | null> {
  const sessionToken = getInMemorySessionToken();
  if (sessionToken) {
    return `Bearer ${sessionToken}`;
  }
  if (auth.currentUser) {
    try {
      const idToken = await auth.currentUser.getIdToken();
      if (idToken) return `Bearer ${idToken}`;
    } catch {
      // Fall back to HTTP-only cookie
    }
  }
  return null;
}

const DEFAULT_API_TIMEOUT_MS = 25_000;
const AI_CHAT_TIMEOUT_MS = 95_000;
const STREAM_FIRST_EVENT_TIMEOUT_MS = 40_000;
const STREAM_IDLE_CHUNK_TIMEOUT_MS = 32_000;
const STREAM_TOTAL_TIMEOUT_MS = 95_000;

async function requestWorkspaceApi<T extends Record<string, unknown>>(
  path: string,
  init: RequestInit & { timeoutMs?: number } = {},
): Promise<T> {
  const { timeoutMs = DEFAULT_API_TIMEOUT_MS, signal: callerSignal, ...fetchInit } = init;
  const controller = new AbortController();
  let timedOut = false;

  const onCallerAbort = () => controller.abort(callerSignal?.reason);
  if (callerSignal) {
    if (callerSignal.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }
    callerSignal.addEventListener('abort', onCallerAbort, { once: true });
  }

  const timer = window.setTimeout(() => {
    timedOut = true;
    controller.abort(new Error('Request timed out'));
  }, timeoutMs);

  let resp: Response;
  try {
    const headers = new Headers(fetchInit.headers);
    if (!headers.has('Accept')) headers.set('Accept', 'application/json');
    if (!headers.has('Authorization')) {
      const authHeader = await resolveAuthHeader();
      if (authHeader) headers.set('Authorization', authHeader);
    }
    resp = await fetch(apiUrl(path), {
      ...fetchInit,
      credentials: 'include',
      signal: controller.signal,
      headers,
    });
  } catch (err) {
    window.clearTimeout(timer);
    callerSignal?.removeEventListener('abort', onCallerAbort);
    if (timedOut) {
      throw new WorkspaceApiError('Request timed out. Please retry.', 504, 'AI_TIMEOUT', {
        retryable: true,
      });
    }
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw err;
    }
    throw new WorkspaceApiError(
      'Unable to reach the server. Check your connection and try again.',
      0,
      'NETWORK_ERROR',
      { retryable: true },
    );
  }

  let raw = '';
  try {
    raw = await resp.text();
  } catch {
    window.clearTimeout(timer);
    callerSignal?.removeEventListener('abort', onCallerAbort);
    if (timedOut) {
      throw new WorkspaceApiError('Request timed out. Please retry.', 504, 'AI_TIMEOUT', {
        retryable: true,
      });
    }
    throw new WorkspaceApiError(`Failed to read server response (HTTP ${resp.status}).`, resp.status);
  } finally {
    window.clearTimeout(timer);
    callerSignal?.removeEventListener('abort', onCallerAbort);
  }

  let parsed: Record<string, unknown> | null = null;
  if (raw.trim()) {
    try {
      const val: unknown = JSON.parse(raw);
      if (typeof val === 'object' && val !== null && !Array.isArray(val)) {
        parsed = val as Record<string, unknown>;
      }
    } catch {
      parsed = null;
    }
  }

  if (!resp.ok) {
    const msg =
      (typeof parsed?.['error'] === 'string' && parsed['error'].trim()) ||
      (resp.status === 401
        ? 'Your session has expired. Please sign in again.'
        : resp.status === 503 || resp.status === 504
          ? 'AI service temporarily unavailable. Please retry.'
          : `Request failed (HTTP ${resp.status}).`);
    const code = typeof parsed?.['code'] === 'string' ? parsed['code'] : undefined;
    const requestId =
      typeof parsed?.['requestId'] === 'string'
        ? parsed['requestId']
        : resp.headers.get('X-Request-Id') || undefined;
    const retryable = typeof parsed?.['retryable'] === 'boolean' ? parsed['retryable'] : resp.status >= 500 || resp.status === 429;
    const actionUrl = typeof parsed?.['actionUrl'] === 'string' ? parsed['actionUrl'] : null;
    const callbackUrl = typeof parsed?.['callbackUrl'] === 'string' ? parsed['callbackUrl'] : null;
    throw new WorkspaceApiError(msg, resp.status, code, {
      requestId,
      retryable,
      actionUrl,
      callbackUrl,
    });
  }

  if (!parsed) {
    throw new WorkspaceApiError('Server returned an unexpected non-JSON response.', resp.status);
  }

  return parsed as T;
}

export async function fetchAiHealthStatus(forceRefresh = false): Promise<AiHealthReport> {
  const qs = forceRefresh ? '?refresh=1' : '';
  const data = await requestWorkspaceApi<{ ok: boolean; health: AiHealthReport }>(
    `/api/ai/health${qs}`,
    { timeoutMs: 10_000 },
  );
  return data.health;
}

export async function fetchAiProviders(forceRefresh = false): Promise<AiProviderDescriptor[]> {
  const qs = forceRefresh ? '?refresh=1' : '';
  const data = await requestWorkspaceApi<{ ok: boolean; providers: AiProviderDescriptor[] }>(
    `/api/ai/providers${qs}`,
    { timeoutMs: 12_000 },
  );
  return data.providers;
}

export async function orchestrateAiProviders(
  payload: {
    providerMode: ProviderExecutionMode;
    prompt: string;
    codeContext?: string;
    conversationId?: string | null;
    projectId?: string | null;
    taskId?: string | null;
    history?: Array<{ role: 'user' | 'assistant'; content: string }>;
  },
  signal?: AbortSignal,
): Promise<{
  result: MultiProviderResponse;
  conversation: AiConversation;
  userMessage: AiMessage;
  assistantMessage: AiMessage;
}> {
  const data = await requestWorkspaceApi<{
    ok: boolean;
    result: MultiProviderResponse;
    conversation: AiConversation;
    userMessage: AiMessage;
    assistantMessage: AiMessage;
  }>('/api/ai/providers/orchestrate', {
    method: 'POST',
    timeoutMs: 95_000,
    signal,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return {
    result: data.result,
    conversation: data.conversation,
    userMessage: data.userMessage,
    assistantMessage: data.assistantMessage,
  };
}

export async function fetchDemoCodeFiles(): Promise<{
  sourceLabel: string;
  files: CodeProjectFile[];
}> {
  const data = await requestWorkspaceApi<{
    ok: boolean;
    sourceLabel: string;
    files: CodeProjectFile[];
  }>('/api/code/demo', { timeoutMs: 15_000 });
  return { sourceLabel: data.sourceLabel, files: data.files };
}

export async function fetchAdminProviders(): Promise<ManagedProviderPublic[]> {
  const data = await requestWorkspaceApi<{ ok: boolean; providers: ManagedProviderPublic[] }>(
    '/api/admin/providers',
    { timeoutMs: 15_000 },
  );
  return data.providers;
}

export async function updateAdminProvider(
  providerId: ManagedAiProviderId,
  patch: { enabled?: boolean; apiKey?: string; clearStoredKey?: boolean },
): Promise<ManagedProviderPublic> {
  const data = await requestWorkspaceApi<{ ok: boolean; provider: ManagedProviderPublic }>(
    `/api/admin/providers/${encodeURIComponent(providerId)}`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    },
  );
  return data.provider;
}

export async function testAdminProvider(providerId: ManagedAiProviderId): Promise<{
  result: ManagedProviderTestResult;
  providers: ManagedProviderPublic[];
}> {
  const data = await requestWorkspaceApi<{
    ok: boolean;
    result: ManagedProviderTestResult;
    providers: ManagedProviderPublic[];
  }>(`/api/admin/providers/${encodeURIComponent(providerId)}/test`, {
    method: 'POST',
    timeoutMs: 35_000,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  });
  return { result: data.result, providers: data.providers };
}

export async function fetchTeamAuditLogs(limit = 50): Promise<TeamAuditLogRecord[]> {
  const data = await requestWorkspaceApi<{ ok: boolean; logs: TeamAuditLogRecord[] }>(
    `/api/team/audit-logs?limit=${encodeURIComponent(String(limit))}`,
  );
  return data.logs;
}

// PRISM Code Studio endpoints
export async function importGitHubRepository(payload: {
  repository: string;
  branch?: string;
  pullNumber?: number;
  token?: string;
}): Promise<{ files: CodeProjectFile[]; metadata: GitHubImportMetadata }> {
  const data = await requestWorkspaceApi<{
    ok: boolean;
    files: CodeProjectFile[];
    metadata: GitHubImportMetadata;
  }>('/api/code/github/import', {
    method: 'POST',
    timeoutMs: 25_000,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return { files: data.files, metadata: data.metadata };
}

export async function parseCodeDiff(diffText: string): Promise<CodeProjectFile[]> {
  const data = await requestWorkspaceApi<{ ok: boolean; files: CodeProjectFile[] }>(
    '/api/code/diff/parse',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ diffText }),
    },
  );
  return data.files;
}

export async function runCodeAnalysis(
  payload: {
    files: Array<{ path: string; content: string; changed?: boolean; changedLines?: number[] }>;
    sourceLabel?: string;
    includeAiSummary?: boolean;
    allowNetworkAdvisoryLookup?: boolean;
  },
  signal?: AbortSignal,
): Promise<CodeReviewReport> {
  const data = await requestWorkspaceApi<{ ok: boolean; report: CodeReviewReport }>(
    '/api/code/analyze',
    {
      method: 'POST',
      timeoutMs: 56_000,
      signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    },
  );
  return data.report;
}

export async function streamDeterministicCoordinatorAnalysis(
  payload: {
    files: Array<{ path: string; content: string; changed?: boolean; changedLines?: number[] }>;
    sourceLabel?: string;
    importSource?: 'github' | 'local' | 'workspace';
    allowNetworkAdvisoryLookup?: boolean;
  },
  options?: {
    signal?: AbortSignal;
    onEvent?: (event: CodeAnalyzeStreamEvent) => void;
  },
): Promise<CodeReviewReport> {
  return executeCodeAnalysisSse('/api/code/coordinator/analyze/stream', payload, options);
}

export async function streamCodeAnalysis(
  payload: {
    files: Array<{ path: string; content: string; changed?: boolean; changedLines?: number[] }>;
    sourceLabel?: string;
    includeAiSummary?: boolean;
    allowNetworkAdvisoryLookup?: boolean;
  },
  options?: {
    signal?: AbortSignal;
    onEvent?: (event: CodeAnalyzeStreamEvent) => void;
  },
): Promise<CodeReviewReport> {
  return executeCodeAnalysisSse('/api/code/analyze/stream', payload, options);
}

async function executeCodeAnalysisSse(
  endpoint: string,
  payload: {
    files: Array<{ path: string; content: string; changed?: boolean; changedLines?: number[] }>;
    sourceLabel?: string;
    includeAiSummary?: boolean;
    allowNetworkAdvisoryLookup?: boolean;
  },
  options?: {
    signal?: AbortSignal;
    onEvent?: (event: CodeAnalyzeStreamEvent) => void;
  },
): Promise<CodeReviewReport> {
  const callerSignal = options?.signal;
  const controller = new AbortController();
  let timedOut = false;
  const timer = window.setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, 65_000);

  const onCallerAbort = () => controller.abort();
  if (callerSignal) {
    if (callerSignal.aborted) controller.abort();
    else callerSignal.addEventListener('abort', onCallerAbort, { once: true });
  }

  try {
    const authHeader = await resolveAuthHeader();
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
    };
    if (authHeader) {
      headers['Authorization'] = authHeader;
    }

    const resp = await fetch(apiUrl(endpoint), {
      method: 'POST',
      credentials: 'include',
      signal: controller.signal,
      headers,
      body: JSON.stringify(payload),
    });

    if (!resp.ok) {
      let msg = `Code review stream failed (HTTP ${resp.status}).`;
      try {
        const json = (await resp.json()) as { error?: string };
        if (json?.error) msg = json.error;
      } catch {
        // ignore parse failure
      }
      throw new WorkspaceApiError(msg, resp.status);
    }

    const contentType = resp.headers.get('content-type') || '';
    if (!contentType.includes('text/event-stream') || !resp.body) {
      const json = (await resp.json()) as { ok?: boolean; report?: CodeReviewReport; error?: string };
      if (json.report) {
        options?.onEvent?.({ type: 'complete', report: json.report });
        return json.report;
      }
      throw new WorkspaceApiError(json.error || 'Analysis stream returned no report.', resp.status);
    }

    const reader = resp.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let finalReport: CodeReviewReport | null = null;

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const chunks = buffer.split(/\r?\n\r?\n/);
      buffer = chunks.pop() || '';

      for (const chunk of chunks) {
        const dataLines = chunk
          .split(/\r?\n/)
          .filter((l) => l.startsWith('data:'))
          .map((l) => l.slice(5).trim())
          .filter(Boolean);
        for (const rawJson of dataLines) {
          let parsed: CodeAnalyzeStreamEvent | null = null;
          try {
            parsed = JSON.parse(rawJson) as CodeAnalyzeStreamEvent;
          } catch {
            continue;
          }
          if (!parsed) continue;
          options?.onEvent?.(parsed);
          if (parsed.type === 'complete') {
            finalReport = parsed.report;
          } else if (parsed.type === 'error') {
            throw new WorkspaceApiError(parsed.error || 'Code review scan failed.', 500);
          }
        }
      }
    }

    if (finalReport) {
      return finalReport;
    }

    if (endpoint.includes('/coordinator/analyze')) {
      throw new WorkspaceApiError('Deterministic coordinator stream ended without a final report.', 502);
    }
    return await runCodeAnalysis(payload, callerSignal);
  } catch (err) {
    if (timedOut) {
      throw new WorkspaceApiError('Code analysis timed out. Please retry.', 504, 'AI_TIMEOUT', {
        retryable: true,
      });
    }
    throw err;
  } finally {
    window.clearTimeout(timer);
    callerSignal?.removeEventListener('abort', onCallerAbort);
  }
}

export async function publishGitHubPrReview(payload: {
  repository: string;
  pullNumber: number;
  summaryBody: string;
  comments: GitHubPrPublishCommentInput[];
  humanApproved: boolean;
  token?: string;
}): Promise<GitHubPrPublishResult> {
  return requestWorkspaceApi<GitHubPrPublishResult & Record<string, unknown>>(
    '/api/code/github/pr/publish',
    {
      method: 'POST',
      timeoutMs: 25_000,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    },
  );
}

export async function requestCodeFix(
  payload: {
    filePath: string;
    fileContent: string;
    finding: CodeFinding;
    regenerate?: boolean;
    previousFixedSnippet?: string;
    previousExplanation?: string;
    instruction?: string;
    attempt?: number;
  },
  signal?: AbortSignal,
): Promise<CodeFixSuggestion> {
  const data = await requestWorkspaceApi<{ ok: boolean; fix: CodeFixSuggestion }>(
    '/api/code/fix',
    {
      method: 'POST',
      timeoutMs: 45_000,
      signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    },
  );
  return data.fix;
}

export async function verifyCodeRepair(
  payload: {
    filePath: string;
    originalContent: string;
    repairedContent: string;
    finding: CodeFinding;
  },
  signal?: AbortSignal,
): Promise<RepairVerificationResult> {
  const data = await requestWorkspaceApi<{
    ok: boolean;
    verification: RepairVerificationResult;
  }>('/api/code/repair/verify', {
    method: 'POST',
    timeoutMs: 30_000,
    signal,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return data.verification;
}

export async function planDeterministicRepairs(
  payload: {
    files: Array<{ path: string; content: string; language?: string }>;
    workspaceId?: string;
    allowNetworkAdvisoryLookup?: boolean;
  },
  signal?: AbortSignal,
): Promise<{
  ok: boolean;
  externalLlmUsed: boolean;
  planBatch: {
    workspaceId: string;
    plans: Array<{ repairId: string; repairStrategyId?: string; sourceFindingIds: string[]; targetFile: string; status: string }>;
    candidates?: Array<{
      findingId: string;
      filePath: string | null;
      startLine: number | null;
      eligibility: string;
      eligibilityExplanation: string;
      strategyId: string | null;
    }>;
    conflicts: Array<{
      conflictId: string;
      filePath: string;
      conflictingFindingIds: string[];
      overlapStartLine: number;
      overlapEndLine: number;
    }>;
    summary: {
      totalFindings: number;
      eligibleCount: number;
      plannedCount: number;
      conflictCount: number;
      manualReviewCount: number;
      unsupportedCount: number;
    };
  };
  fixSuggestions: CodeFixSuggestion[];
}> {
  return requestWorkspaceApi('/api/code/repair/deterministic/plan', {
    method: 'POST',
    timeoutMs: 35_000,
    signal,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

export async function applyDeterministicRepairs(
  payload: {
    workspaceId: string;
    planBatch: unknown;
    approvedRepairIds: string[];
    explicitApproval: boolean;
    originalFiles: Array<{ path: string; content: string; language?: string }>;
  },
  signal?: AbortSignal,
): Promise<{
  ok: boolean;
  status: string;
  repairedFiles: Record<string, { path: string; content: string; sha256: string }>;
  results?: unknown[];
  executionLog: Array<{ timestamp: string; repairId: string; filePath: string; action: string; detail: string }>;
}> {
  return requestWorkspaceApi('/api/code/repair/deterministic/apply', {
    method: 'POST',
    timeoutMs: 30_000,
    signal,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

export async function revertDeterministicRepairApi(payload: {
  workspaceId: string;
  repairId: string;
  currentFileContent?: string;
}): Promise<{ ok: boolean; filePath: string; restoredContent: string; restoredHash: string }> {
  return requestWorkspaceApi('/api/code/repair/deterministic/revert', {
    method: 'POST',
    timeoutMs: 20_000,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

export async function fetchDeterministicRepairStatus(workspaceId: string): Promise<{
  ok: boolean;
  workspace: unknown;
}> {
  return requestWorkspaceApi(
    `/api/code/repair/deterministic/status?workspaceId=${encodeURIComponent(workspaceId)}`,
  );
}

export async function runDeterministicVerification(
  payload: {
    originalWorkspaceId: string;
    repairedWorkspaceId: string;
    repairPlanBatch: unknown;
    repairResults: unknown[];
    approvedRepairIds: string[];
    originalFiles: Array<{ path: string; content: string; language?: string }>;
    repairedFiles: Array<{ path: string; content: string; language?: string }>;
    executeTests?: boolean;
    isolatedTestFiles?: string[];
  },
  signal?: AbortSignal,
): Promise<{
  ok: boolean;
  externalLlmUsed: false;
  report: IndependentVerificationReportUi;
}> {
  return requestWorkspaceApi('/api/code/verification/deterministic/run', {
    method: 'POST',
    timeoutMs: 45_000,
    signal,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

export async function fetchDeterministicVerificationReport(verificationId: string): Promise<{
  ok: boolean;
  report: unknown;
}> {
  return requestWorkspaceApi(
    `/api/code/verification/deterministic/${encodeURIComponent(verificationId)}`,
  );
}

export async function fetchDeterministicVerificationStatus(verificationId: string): Promise<{
  ok: boolean;
  status: string;
  overallVerdict: string;
  readOnlyVerified: boolean;
}> {
  return requestWorkspaceApi(
    `/api/code/verification/deterministic/${encodeURIComponent(verificationId)}/status`,
  );
}

export async function fetchCodeReviews(): Promise<CodeReviewHistoryEntry[]> {
  const data = await requestWorkspaceApi<{ ok: boolean; reviews: CodeReviewHistoryEntry[] }>(
    '/api/code/reviews',
  );
  return data.reviews;
}

export async function deleteCodeReview(scanId: string): Promise<void> {
  await requestWorkspaceApi<{ ok: boolean }>(
    `/api/code/reviews/${encodeURIComponent(scanId)}`,
    { method: 'DELETE' },
  );
}

export async function fetchDashboardSummary(): Promise<DashboardSummary> {
  const data = await requestWorkspaceApi<{ ok: boolean; summary: DashboardSummary }>(
    '/api/workspace/summary',
  );
  return data.summary;
}

export async function sendAiChatMessage(payload: {
  prompt: string;
  mode: AiWorkspaceMode;
  speed?: AiSpeedMode;
  preferredProvider?: ProviderExecutionMode;
  conversationId?: string | null;
  conversationTitle?: string;
  replaceFromMessageId?: string | null;
  history?: Array<{ role: 'user' | 'assistant'; content: string }>;
  projectId?: string | null;
  taskId?: string | null;
  attachments?: AiAttachment[];
}, signal?: AbortSignal): Promise<{
  conversation: AiConversation;
  userMessage: AiMessage;
  assistantMessage: AiMessage;
}> {
  const data = await requestWorkspaceApi<{
    ok: boolean;
    conversation: AiConversation;
    userMessage: AiMessage;
    assistantMessage: AiMessage;
  }>('/api/ai/chat', {
    method: 'POST',
    timeoutMs: AI_CHAT_TIMEOUT_MS,
    signal,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return {
    conversation: data.conversation,
    userMessage: data.userMessage,
    assistantMessage: data.assistantMessage,
  };
}

export interface StreamAiChatCallbacks {
  signal?: AbortSignal;
  onStatus?: (event: { message: string; activeProvider?: string }) => void;
  onStep?: (step: AiProcessStep) => void;
  onThought?: (delta: string) => void;
  onDelta?: (delta: string) => void;
  onReplace?: (text: string) => void;
}

export interface StreamAiChatResult {
  conversation?: AiConversation;
  userMessage?: AiMessage;
  assistantMessage?: AiMessage;
  aborted: boolean;
  durationMs: number;
}

export async function streamAiChatMessage(
  payload: {
    prompt: string;
    mode: AiWorkspaceMode;
    speed?: AiSpeedMode;
    preferredProvider?: ProviderExecutionMode;
    voiceMode?: boolean;
    conversationId?: string | null;
    conversationTitle?: string;
    replaceFromMessageId?: string | null;
    history?: Array<{ role: 'user' | 'assistant'; content: string }>;
    projectId?: string | null;
    taskId?: string | null;
    attachments?: AiAttachment[];
  },
  callbacks: StreamAiChatCallbacks = {},
): Promise<StreamAiChatResult> {
  const linkedController = new AbortController();
  let timedOutReason: 'connect' | 'idle' | 'total' | null = null;
  let receivedFirstByte = false;

  const onUserAbort = () => linkedController.abort(callbacks.signal?.reason);
  if (callbacks.signal) {
    if (callbacks.signal.aborted) {
      return { aborted: true, durationMs: 0 };
    }
    callbacks.signal.addEventListener('abort', onUserAbort, { once: true });
  }

  let idleTimer = window.setTimeout(() => {
    timedOutReason = receivedFirstByte ? 'idle' : 'connect';
    linkedController.abort(new Error('Stream timed out'));
  }, STREAM_FIRST_EVENT_TIMEOUT_MS);

  const totalTimer = window.setTimeout(() => {
    timedOutReason = 'total';
    linkedController.abort(new Error('Total request timed out'));
  }, STREAM_TOTAL_TIMEOUT_MS);

  const resetIdleWatchdog = (ms: number) => {
    window.clearTimeout(idleTimer);
    idleTimer = window.setTimeout(() => {
      timedOutReason = 'idle';
      linkedController.abort(new Error('Stream stalled'));
    }, ms);
  };

  const cleanupWatchdogs = () => {
    window.clearTimeout(idleTimer);
    window.clearTimeout(totalTimer);
    callbacks.signal?.removeEventListener('abort', onUserAbort);
  };

  let resp: Response;
  try {
    const streamHeaders: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream, application/json',
    };
    const authHeader = await resolveAuthHeader();
    if (authHeader) {
      streamHeaders['Authorization'] = authHeader;
    }
    resp = await fetch(apiUrl('/api/ai/chat/stream'), {
      method: 'POST',
      credentials: 'include',
      signal: linkedController.signal,
      headers: streamHeaders,
      body: JSON.stringify(payload),
    });
  } catch (err) {
    cleanupWatchdogs();
    if (timedOutReason) {
      throw new WorkspaceApiError('Request timed out. Please retry.', 504, 'AI_TIMEOUT', {
        retryable: true,
      });
    }
    if (err instanceof DOMException && err.name === 'AbortError') {
      return { aborted: true, durationMs: 0 };
    }
    throw new WorkspaceApiError(
      'Unable to reach the PRISM AI server. Check your connection and try again.',
      0,
      'NETWORK_ERROR',
      { retryable: true },
    );
  }

  const contentType = resp.headers.get('content-type') || '';
  if (!resp.ok) {
    cleanupWatchdogs();
    let parsed: Record<string, unknown> | null = null;
    try {
      const txt = await resp.text();
      parsed = JSON.parse(txt) as Record<string, unknown>;
    } catch {
      parsed = null;
    }
    const msg =
      (typeof parsed?.['error'] === 'string' && parsed['error'].trim()) ||
      (resp.status === 401
        ? 'Your session has expired. Please sign in again.'
        : resp.status === 503 || resp.status === 504
          ? 'AI service temporarily unavailable. Please retry.'
          : `AI request failed (HTTP ${resp.status}).`);
    const code = typeof parsed?.['code'] === 'string' ? parsed['code'] : undefined;
    const requestId =
      typeof parsed?.['requestId'] === 'string'
        ? parsed['requestId']
        : resp.headers.get('X-Request-Id') || undefined;
    throw new WorkspaceApiError(msg, resp.status, code, {
      requestId,
      retryable: resp.status >= 500 || resp.status === 429,
    });
  }

  // Fallback to direct JSON /api/ai/chat ONLY when an intermediary stripped SSE on HTTP 200
  if (!contentType.includes('text/event-stream') || !resp.body) {
    cleanupWatchdogs();
    if (callbacks.signal?.aborted) {
      return { aborted: true, durationMs: 0 };
    }
    const direct = await sendAiChatMessage(payload, callbacks.signal);
    if (direct.assistantMessage?.content) {
      callbacks.onDelta?.(direct.assistantMessage.content);
    }
    return {
      conversation: direct.conversation,
      userMessage: direct.userMessage,
      assistantMessage: direct.assistantMessage,
      aborted: false,
      durationMs: direct.assistantMessage?.durationMs ?? 0,
    };
  }

  const reader = resp.body.getReader();
  const cancelReaderOnAbort = () => {
    void reader.cancel().catch(() => {});
  };
  linkedController.signal.addEventListener('abort', cancelReaderOnAbort, { once: true });
  const decoder = new TextDecoder();
  let buffer = '';
  let receivedDelta = false;
  let accumulatedDelta = '';
  let receivedDone = false;
  let finalResult: StreamAiChatResult = { aborted: false, durationMs: 0 };

  const processEventBlock = (block: string) => {
    const lines = block.split('\n');
    const dataLines: string[] = [];
    for (const line of lines) {
      if (line.startsWith(':')) {
        // SSE keepalive comment refreshes watchdog cleanly
        receivedFirstByte = true;
        resetIdleWatchdog(STREAM_IDLE_CHUNK_TIMEOUT_MS);
        continue;
      }
      if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).trimStart());
      }
    }
    if (!dataLines.length) return;
    const rawJson = dataLines.join('\n');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(rawJson) as Record<string, unknown>;
    } catch {
      return;
    }

    receivedFirstByte = true;
    resetIdleWatchdog(STREAM_IDLE_CHUNK_TIMEOUT_MS);

    const type = parsed['type'];
    if (type === 'status') {
      callbacks.onStatus?.({
        message: typeof parsed['message'] === 'string' ? parsed['message'] : '',
        activeProvider:
          typeof parsed['activeProvider'] === 'string' ? parsed['activeProvider'] : undefined,
      });
    } else if (type === 'step' && parsed['step'] && typeof parsed['step'] === 'object') {
      callbacks.onStep?.(parsed['step'] as AiProcessStep);
    } else if (type === 'thought' && typeof parsed['text'] === 'string') {
      callbacks.onThought?.(parsed['text']);
    } else if (type === 'delta' && typeof parsed['text'] === 'string') {
      if (parsed['text'].length > 0) {
        receivedDelta = true;
        accumulatedDelta += parsed['text'];
      }
      callbacks.onDelta?.(parsed['text']);
    } else if (type === 'replace' && typeof parsed['text'] === 'string') {
      if (parsed['text'].length > 0) {
        receivedDelta = true;
        accumulatedDelta = parsed['text'];
      }
      callbacks.onReplace?.(parsed['text']);
    } else if (type === 'done') {
      receivedDone = true;
      finalResult = {
        conversation: parsed['conversation'] as AiConversation | undefined,
        userMessage: parsed['userMessage'] as AiMessage | undefined,
        assistantMessage: parsed['assistantMessage'] as AiMessage | undefined,
        aborted: Boolean(parsed['aborted']),
        durationMs: typeof parsed['durationMs'] === 'number' ? parsed['durationMs'] : 0,
      };
    } else if (type === 'error') {
      const errMsg =
        typeof parsed['error'] === 'string' && parsed['error'].trim()
          ? parsed['error']
          : 'AI service temporarily unavailable. Please retry.';
      const status = typeof parsed['status'] === 'number' ? parsed['status'] : 503;
      const code = typeof parsed['code'] === 'string' ? parsed['code'] : undefined;
      const requestId = typeof parsed['requestId'] === 'string' ? parsed['requestId'] : undefined;
      const retryable = typeof parsed['retryable'] === 'boolean' ? parsed['retryable'] : status >= 500 || status === 429;
      throw new WorkspaceApiError(errMsg, status, code, {
        requestId,
        retryable,
        partialText: receivedDelta ? accumulatedDelta : undefined,
      });
    }
  };

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      receivedFirstByte = true;
      resetIdleWatchdog(STREAM_IDLE_CHUNK_TIMEOUT_MS);
      buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');

      let sepIndex: number;
      while ((sepIndex = buffer.indexOf('\n\n')) !== -1) {
        const block = buffer.slice(0, sepIndex).trim();
        buffer = buffer.slice(sepIndex + 2);
        if (block) processEventBlock(block);
      }
    }
    if (buffer.trim()) {
      processEventBlock(buffer.trim());
    }
  } catch (err) {
    if (err instanceof WorkspaceApiError) throw err;
    if (timedOutReason) {
      throw new WorkspaceApiError('Request timed out. Please retry.', 504, 'AI_TIMEOUT', {
        retryable: true,
        partialText: receivedDelta ? accumulatedDelta : undefined,
      });
    }
    if (callbacks.signal?.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
      return { ...finalResult, aborted: true };
    }
    throw new WorkspaceApiError(
      receivedDelta
        ? 'Connection interrupted while streaming response. Partial reply preserved below.'
        : 'Connection interrupted before receiving a reply. Please retry.',
      503,
      'STREAM_INTERRUPTED',
      {
        retryable: true,
        partialText: receivedDelta ? accumulatedDelta : undefined,
      },
    );
  } finally {
    linkedController.signal.removeEventListener('abort', cancelReaderOnAbort);
    cleanupWatchdogs();
    reader.releaseLock();
  }

  if (finalResult.aborted) {
    return finalResult;
  }

  if (!receivedDone || !finalResult.conversation || !finalResult.assistantMessage?.content) {
    throw new WorkspaceApiError(
      receivedDelta
        ? 'The AI response stream closed before completing. Partial reply preserved below.'
        : 'AI returned an incomplete response. Please retry.',
      502,
      'STREAM_INCOMPLETE',
      {
        retryable: true,
        partialText: receivedDelta ? accumulatedDelta : undefined,
      },
    );
  }

  return finalResult;
}

// Projects
export async function fetchProjects(): Promise<PrismProject[]> {
  const data = await requestWorkspaceApi<{ ok: boolean; projects: PrismProject[] }>('/api/projects');
  return data.projects;
}

export async function createProject(input: {
  name: string;
  description?: string;
  notes?: string;
}): Promise<PrismProject> {
  const data = await requestWorkspaceApi<{ ok: boolean; project: PrismProject }>('/api/projects', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  return data.project;
}

export async function updateProject(
  projectId: string,
  patch: { name?: string; description?: string; notes?: string },
): Promise<PrismProject> {
  const data = await requestWorkspaceApi<{ ok: boolean; project: PrismProject }>(
    `/api/projects/${encodeURIComponent(projectId)}`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    },
  );
  return data.project;
}

export async function deleteProject(projectId: string): Promise<void> {
  await requestWorkspaceApi<{ ok: boolean }>(`/api/projects/${encodeURIComponent(projectId)}`, {
    method: 'DELETE',
  });
}

// Conversations & History
export async function fetchConversations(query?: string): Promise<AiConversation[]> {
  const qs = query && query.trim() ? `?q=${encodeURIComponent(query.trim())}` : '';
  const data = await requestWorkspaceApi<{ ok: boolean; conversations: AiConversation[] }>(
    `/api/conversations${qs}`,
  );
  return data.conversations;
}

export async function fetchConversation(conversationId: string): Promise<AiConversation> {
  const data = await requestWorkspaceApi<{ ok: boolean; conversation: AiConversation }>(
    `/api/conversations/${encodeURIComponent(conversationId)}`,
  );
  return data.conversation;
}

export async function deleteConversation(conversationId: string): Promise<void> {
  await requestWorkspaceApi<{ ok: boolean }>(
    `/api/conversations/${encodeURIComponent(conversationId)}`,
    { method: 'DELETE' },
  );
}

export async function clearAllHistory(): Promise<number> {
  const data = await requestWorkspaceApi<{ ok: boolean; deletedCount: number }>('/api/history', {
    method: 'DELETE',
  });
  return data.deletedCount;
}

// Saved Items
export async function fetchSavedItems(): Promise<SavedItem[]> {
  const data = await requestWorkspaceApi<{ ok: boolean; items: SavedItem[] }>('/api/saved');
  return data.items;
}

export async function saveItem(input: {
  title: string;
  content: string;
  conversationId?: string | null;
  projectId?: string | null;
}): Promise<SavedItem> {
  const data = await requestWorkspaceApi<{ ok: boolean; item: SavedItem }>('/api/saved', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  return data.item;
}

export async function deleteSavedItem(itemId: string): Promise<void> {
  await requestWorkspaceApi<{ ok: boolean }>(`/api/saved/${encodeURIComponent(itemId)}`, {
    method: 'DELETE',
  });
}

// Settings
export async function fetchSettings(): Promise<{
  preferences: UserPreferences;
  aiStatus: AiEngineStatus;
}> {
  const data = await requestWorkspaceApi<{
    ok: boolean;
    preferences: UserPreferences;
    aiStatus: AiEngineStatus;
  }>('/api/settings');
  return { preferences: data.preferences, aiStatus: data.aiStatus };
}

export async function updateSettings(patch: {
  theme?: ThemeMode;
  defaultProjectId?: string | null;
  name?: string;
}): Promise<{ preferences: UserPreferences; user: AuthUser }> {
  const data = await requestWorkspaceApi<{
    ok: boolean;
    preferences: UserPreferences;
    user: AuthUser;
  }>('/api/settings', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  });
  return { preferences: data.preferences, user: data.user };
}

export function formatRelativeDate(iso: string): string {
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return 'Just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 7) return `${diffDay}d ago`;
  return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

// ---------------------------------------------------------------------------
// Groq High-Speed AI Endpoints & SSE Streaming
// ---------------------------------------------------------------------------

export interface StreamGroqCallbacks {
  signal?: AbortSignal;
  onStatus?: (event: {
    message: string;
    model: string;
    switchedFromModel?: string;
  }) => void;
  onDelta?: (delta: string) => void;
}

export interface StreamGroqResult {
  conversation?: AiConversation;
  userMessage?: AiMessage;
  assistantMessage?: AiMessage;
  modelUsed?: string;
  modelLabel?: string;
  tokensUsed?: number;
  switchedFromModel?: string | null;
  aborted: boolean;
  durationMs: number;
}

export async function fetchGroqSettings(): Promise<GroqSettingsPublic> {
  const data = await requestWorkspaceApi<{ ok: boolean; settings: GroqSettingsPublic }>(
    '/api/groq/settings',
  );
  return data.settings;
}

export async function updateGroqSettings(patch: {
  enabled?: boolean;
  defaultModel?: GroqModelId;
  temperature?: number;
  maxTokens?: number;
  apiKey?: string;
  clearApiKey?: boolean;
}): Promise<GroqSettingsPublic> {
  const data = await requestWorkspaceApi<{ ok: boolean; settings: GroqSettingsPublic }>(
    '/api/groq/settings',
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    },
  );
  return data.settings;
}

export async function testGroqConnection(apiKey?: string): Promise<GroqTestResult> {
  const data = await requestWorkspaceApi<{ ok: boolean; result: GroqTestResult }>(
    '/api/groq/test',
    {
      method: 'POST',
      timeoutMs: 25_000,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(apiKey ? { apiKey } : {}),
    },
  );
  return data.result;
}

export async function streamGroqChatMessage(
  payload: {
    prompt: string;
    model?: GroqModelId;
    conversationId?: string | null;
    conversationTitle?: string;
    replaceFromMessageId?: string | null;
    history?: Array<{ role: 'user' | 'assistant'; content: string }>;
    projectId?: string | null;
    taskId?: string | null;
    attachments?: AiAttachment[];
  },
  callbacks: StreamGroqCallbacks = {},
): Promise<StreamGroqResult> {
  const linkedController = new AbortController();
  let timedOutReason: 'connect' | 'idle' | 'total' | null = null;

  const onUserAbort = () => linkedController.abort(callbacks.signal?.reason);
  if (callbacks.signal) {
    if (callbacks.signal.aborted) {
      return { aborted: true, durationMs: 0 };
    }
    callbacks.signal.addEventListener('abort', onUserAbort, { once: true });
  }

  let idleTimer = window.setTimeout(() => {
    timedOutReason = 'connect';
    linkedController.abort(new Error('Groq stream timed out'));
  }, STREAM_FIRST_EVENT_TIMEOUT_MS);

  const totalTimer = window.setTimeout(() => {
    timedOutReason = 'total';
    linkedController.abort(new Error('Groq total timeout'));
  }, STREAM_TOTAL_TIMEOUT_MS);

  const resetIdle = (ms: number) => {
    window.clearTimeout(idleTimer);
    idleTimer = window.setTimeout(() => {
      timedOutReason = 'idle';
      linkedController.abort(new Error('Groq stream stalled'));
    }, ms);
  };

  const cleanup = () => {
    window.clearTimeout(idleTimer);
    window.clearTimeout(totalTimer);
    callbacks.signal?.removeEventListener('abort', onUserAbort);
  };

  let resp: Response;
  try {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream, application/json',
    };
    const authHeader = await resolveAuthHeader();
    if (authHeader) headers['Authorization'] = authHeader;

    resp = await fetch(apiUrl('/api/groq/chat'), {
      method: 'POST',
      credentials: 'include',
      signal: linkedController.signal,
      headers,
      body: JSON.stringify({ ...payload, stream: true }),
    });
  } catch (err) {
    cleanup();
    if (timedOutReason) {
      throw new WorkspaceApiError('Groq request timed out. Please retry.', 504, 'GROQ_TIMEOUT', {
        retryable: true,
      });
    }
    if (err instanceof DOMException && err.name === 'AbortError') {
      return { aborted: true, durationMs: 0 };
    }
    throw new WorkspaceApiError(
      'Unable to reach PRISM AI Groq endpoint. Check your connection and try again.',
      0,
      'NETWORK_ERROR',
      { retryable: true },
    );
  }

  if (!resp.ok) {
    cleanup();
    let parsed: Record<string, unknown> | null = null;
    try {
      parsed = JSON.parse(await resp.text()) as Record<string, unknown>;
    } catch {
      parsed = null;
    }
    const msg =
      (typeof parsed?.['error'] === 'string' && parsed['error'].trim()) ||
      `Groq request failed (HTTP ${resp.status}).`;
    const code = typeof parsed?.['code'] === 'string' ? parsed['code'] : undefined;
    throw new WorkspaceApiError(msg, resp.status, code, {
      retryable: resp.status >= 500 || resp.status === 429,
    });
  }

  const contentType = resp.headers.get('content-type') || '';
  if (!contentType.includes('text/event-stream') || !resp.body) {
    cleanup();
    const parsed = (await resp.json()) as {
      conversation?: AiConversation;
      userMessage?: AiMessage;
      assistantMessage?: AiMessage;
      modelUsed?: string;
      modelLabel?: string;
      tokensUsed?: number;
      switchedFromModel?: string | null;
      durationMs?: number;
    };
    if (parsed.assistantMessage?.content) {
      callbacks.onDelta?.(parsed.assistantMessage.content);
    }
    return {
      conversation: parsed.conversation,
      userMessage: parsed.userMessage,
      assistantMessage: parsed.assistantMessage,
      modelUsed: parsed.modelUsed,
      modelLabel: parsed.modelLabel,
      tokensUsed: parsed.tokensUsed,
      switchedFromModel: parsed.switchedFromModel,
      aborted: false,
      durationMs: parsed.durationMs ?? 0,
    };
  }

  const reader = resp.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let receivedDelta = false;
  let accumulatedDelta = '';
  let receivedDone = false;
  let finalResult: StreamGroqResult = { aborted: false, durationMs: 0 };

  const processBlock = (block: string) => {
    const dataLines: string[] = [];
    for (const line of block.split('\n')) {
      if (line.startsWith(':')) {
        resetIdle(STREAM_IDLE_CHUNK_TIMEOUT_MS);
        continue;
      }
      if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).trimStart());
      }
    }
    if (!dataLines.length) return;
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(dataLines.join('\n')) as Record<string, unknown>;
    } catch {
      return;
    }

    resetIdle(STREAM_IDLE_CHUNK_TIMEOUT_MS);
    const type = parsed['type'];
    if (type === 'status') {
      callbacks.onStatus?.({
        message: typeof parsed['message'] === 'string' ? parsed['message'] : '',
        model: typeof parsed['model'] === 'string' ? parsed['model'] : '',
        switchedFromModel:
          typeof parsed['switchedFromModel'] === 'string' ? parsed['switchedFromModel'] : undefined,
      });
    } else if (type === 'delta' && typeof parsed['text'] === 'string') {
      if (parsed['text'].length > 0) {
        receivedDelta = true;
        accumulatedDelta += parsed['text'];
      }
      callbacks.onDelta?.(parsed['text']);
    } else if (type === 'done') {
      receivedDone = true;
      finalResult = {
        conversation: parsed['conversation'] as AiConversation | undefined,
        userMessage: parsed['userMessage'] as AiMessage | undefined,
        assistantMessage: parsed['assistantMessage'] as AiMessage | undefined,
        modelUsed: typeof parsed['modelUsed'] === 'string' ? parsed['modelUsed'] : undefined,
        modelLabel: typeof parsed['modelLabel'] === 'string' ? parsed['modelLabel'] : undefined,
        tokensUsed: typeof parsed['tokensUsed'] === 'number' ? parsed['tokensUsed'] : undefined,
        switchedFromModel:
          typeof parsed['switchedFromModel'] === 'string' ? parsed['switchedFromModel'] : null,
        aborted: Boolean(parsed['aborted']),
        durationMs: typeof parsed['durationMs'] === 'number' ? parsed['durationMs'] : 0,
      };
    } else if (type === 'error') {
      const errMsg =
        typeof parsed['error'] === 'string' && parsed['error'].trim()
          ? parsed['error']
          : 'Groq AI service temporarily unavailable. Please retry.';
      const status = typeof parsed['status'] === 'number' ? parsed['status'] : 503;
      const code = typeof parsed['code'] === 'string' ? parsed['code'] : undefined;
      throw new WorkspaceApiError(errMsg, status, code, {
        retryable: typeof parsed['retryable'] === 'boolean' ? parsed['retryable'] : status >= 500 || status === 429,
        partialText: receivedDelta ? accumulatedDelta : undefined,
      });
    }
  };

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      resetIdle(STREAM_IDLE_CHUNK_TIMEOUT_MS);
      buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');
      let idx: number;
      while ((idx = buffer.indexOf('\n\n')) !== -1) {
        const block = buffer.slice(0, idx).trim();
        buffer = buffer.slice(idx + 2);
        if (block) processBlock(block);
      }
    }
    if (buffer.trim()) processBlock(buffer.trim());
  } catch (err) {
    if (err instanceof WorkspaceApiError) throw err;
    if (timedOutReason) {
      throw new WorkspaceApiError('Groq request timed out. Please retry.', 504, 'GROQ_TIMEOUT', {
        retryable: true,
        partialText: receivedDelta ? accumulatedDelta : undefined,
      });
    }
    if (callbacks.signal?.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
      return { ...finalResult, aborted: true };
    }
    throw new WorkspaceApiError(
      receivedDelta
        ? 'Groq connection interrupted mid-stream. Partial reply preserved.'
        : 'Groq connection interrupted before receiving a reply. Please retry.',
      503,
      'STREAM_INTERRUPTED',
      {
        retryable: true,
        partialText: receivedDelta ? accumulatedDelta : undefined,
      },
    );
  } finally {
    cleanup();
    reader.releaseLock();
  }

  if (finalResult.aborted) return finalResult;
  if (!receivedDone || !finalResult.conversation || !finalResult.assistantMessage?.content) {
    throw new WorkspaceApiError(
      'Groq stream closed before completing. Please retry.',
      502,
      'STREAM_INCOMPLETE',
      {
        retryable: true,
        partialText: receivedDelta ? accumulatedDelta : undefined,
      },
    );
  }
  return finalResult;
}

// ---------------------------------------------------------------------------
// PRISM AI Team Documentation & Prompt Archive Endpoints
// ---------------------------------------------------------------------------

async function authenticatedDownloadBlob(path: string, fallbackName: string): Promise<void> {
  const headers = new Headers();
  const authHeader = await resolveAuthHeader();
  if (authHeader) headers.set('Authorization', authHeader);
  const resp = await fetch(apiUrl(path), {
    credentials: 'include',
    headers,
  });
  if (!resp.ok) {
    let msg = `Download failed (HTTP ${resp.status}).`;
    try {
      const parsed = (await resp.json()) as { error?: string };
      if (parsed?.error) msg = parsed.error;
    } catch {
      // ignore
    }
    throw new WorkspaceApiError(msg, resp.status);
  }
  const blob = await resp.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fallbackName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export async function fetchTeamMe(): Promise<{
  identity: TeamMemberIdentity;
  membersPublic: TeamMemberMeta[];
  subfolders: TeamSubfolder[];
}> {
  const data = await requestWorkspaceApi<{
    ok: boolean;
    identity: TeamMemberIdentity;
    membersPublic: TeamMemberMeta[];
    subfolders: TeamSubfolder[];
  }>('/api/team/me');
  return {
    identity: data.identity,
    membersPublic: data.membersPublic,
    subfolders: data.subfolders,
  };
}

export async function fetchTeamMembers(): Promise<{
  members: TeamMemberBinding[];
  meta: TeamMemberMeta[];
}> {
  const data = await requestWorkspaceApi<{
    ok: boolean;
    members: TeamMemberBinding[];
    meta: TeamMemberMeta[];
  }>('/api/team/members');
  return { members: data.members, meta: data.meta };
}

export async function updateTeamMemberBinding(
  memberKey: TeamMemberKey,
  patch: { emails?: string[]; userIds?: string[] },
): Promise<TeamMemberBinding> {
  const data = await requestWorkspaceApi<{ ok: boolean; binding: TeamMemberBinding }>(
    `/api/team/members/${encodeURIComponent(memberKey)}`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    },
  );
  return data.binding;
}

export async function fetchTeamFolders(): Promise<TeamFolderTreeSummary> {
  const data = await requestWorkspaceApi<{ ok: boolean; tree: TeamFolderTreeSummary }>(
    '/api/team/folders',
  );
  return data.tree;
}

export async function fetchTeamDocs(filters?: {
  memberKey?: TeamMemberKey;
  subfolder?: TeamSubfolder;
  docType?: TeamDocType;
  approvalStatus?: TeamApprovalStatus;
  origin?: TeamDocOrigin;
  q?: string;
}): Promise<TeamDocumentRecord[]> {
  const params = new URLSearchParams();
  if (filters?.memberKey) params.set('memberKey', filters.memberKey);
  if (filters?.subfolder) params.set('subfolder', filters.subfolder);
  if (filters?.docType) params.set('docType', filters.docType);
  if (filters?.approvalStatus) params.set('approvalStatus', filters.approvalStatus);
  if (filters?.origin) params.set('origin', filters.origin);
  if (filters?.q?.trim()) params.set('q', filters.q.trim());
  const qs = params.toString() ? `?${params.toString()}` : '';
  const data = await requestWorkspaceApi<{ ok: boolean; documents: TeamDocumentRecord[] }>(
    `/api/team/docs${qs}`,
  );
  return data.documents;
}

export async function createTeamDoc(payload: {
  memberKey?: TeamMemberKey;
  subfolder: TeamSubfolder;
  title: string;
  content: string;
  docType?: 'markdown' | 'txt';
  sharedWithTeam?: boolean;
  linkedProjectId?: string | null;
  linkedTaskId?: string | null;
  linkedPrUrl?: string | null;
}): Promise<TeamDocumentRecord> {
  const data = await requestWorkspaceApi<{ ok: boolean; document: TeamDocumentRecord }>(
    '/api/team/docs',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    },
  );
  return data.document;
}

export async function uploadTeamDoc(payload: {
  memberKey?: TeamMemberKey;
  subfolder: TeamSubfolder;
  fileName: string;
  contentBase64: string;
  title?: string;
  sharedWithTeam?: boolean;
  linkedProjectId?: string | null;
  linkedTaskId?: string | null;
  linkedPrUrl?: string | null;
}): Promise<TeamDocumentRecord> {
  const data = await requestWorkspaceApi<{ ok: boolean; document: TeamDocumentRecord }>(
    '/api/team/docs/upload',
    {
      method: 'POST',
      timeoutMs: 45_000,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    },
  );
  return data.document;
}

export async function updateTeamDoc(
  docId: string,
  patch: {
    title?: string;
    content?: string;
    subfolder?: TeamSubfolder;
    sharedWithTeam?: boolean;
    linkedProjectId?: string | null;
    linkedTaskId?: string | null;
    linkedPrUrl?: string | null;
    changeSummary?: string;
  },
): Promise<TeamDocumentRecord> {
  const data = await requestWorkspaceApi<{ ok: boolean; document: TeamDocumentRecord }>(
    `/api/team/docs/${encodeURIComponent(docId)}`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    },
  );
  return data.document;
}

export async function deleteTeamDoc(docId: string): Promise<void> {
  await requestWorkspaceApi<{ ok: boolean }>(
    `/api/team/docs/${encodeURIComponent(docId)}`,
    { method: 'DELETE' },
  );
}

export async function downloadTeamDocument(docId: string, fileName: string): Promise<void> {
  await authenticatedDownloadBlob(
    `/api/team/docs/${encodeURIComponent(docId)}/download`,
    fileName,
  );
}

export async function fetchTeamDocVersions(
  docId: string,
): Promise<TeamDocumentVersionRecord[]> {
  const data = await requestWorkspaceApi<{ ok: boolean; versions: TeamDocumentVersionRecord[] }>(
    `/api/team/docs/${encodeURIComponent(docId)}/versions`,
  );
  return data.versions;
}

export async function revertTeamDocVersion(
  docId: string,
  versionId: string,
): Promise<TeamDocumentRecord> {
  const data = await requestWorkspaceApi<{ ok: boolean; document: TeamDocumentRecord }>(
    `/api/team/docs/${encodeURIComponent(docId)}/revert/${encodeURIComponent(versionId)}`,
    { method: 'POST' },
  );
  return data.document;
}

export async function submitTeamDocForReview(docId: string): Promise<TeamDocumentRecord> {
  const data = await requestWorkspaceApi<{ ok: boolean; document: TeamDocumentRecord }>(
    `/api/team/docs/${encodeURIComponent(docId)}/submit`,
    { method: 'POST' },
  );
  return data.document;
}

export async function reviewTeamDoc(
  docId: string,
  decision: 'approved' | 'changes_requested',
  comment?: string,
): Promise<TeamDocumentRecord> {
  const data = await requestWorkspaceApi<{ ok: boolean; document: TeamDocumentRecord }>(
    `/api/team/docs/${encodeURIComponent(docId)}/review`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ decision, comment }),
    },
  );
  return data.document;
}

export async function fetchTeamTasks(memberKey?: TeamMemberKey): Promise<TeamTaskRecord[]> {
  const qs = memberKey ? `?memberKey=${encodeURIComponent(memberKey)}` : '';
  const data = await requestWorkspaceApi<{ ok: boolean; tasks: TeamTaskRecord[] }>(
    `/api/team/tasks${qs}`,
  );
  return data.tasks;
}

export async function createTeamTask(payload: {
  memberKey?: TeamMemberKey;
  title: string;
  description?: string;
  priority?: TeamTaskPriority;
  projectId?: string | null;
  linkedDocIds?: string[];
  linkedPrUrl?: string | null;
}): Promise<TeamTaskRecord> {
  const data = await requestWorkspaceApi<{ ok: boolean; task: TeamTaskRecord }>(
    '/api/team/tasks',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    },
  );
  return data.task;
}

export async function updateTeamTask(
  taskId: string,
  patch: {
    title?: string;
    description?: string;
    status?: TeamTaskStatus;
    priority?: TeamTaskPriority;
    projectId?: string | null;
    linkedDocIds?: string[];
    linkedPrUrl?: string | null;
  },
): Promise<{ task: TeamTaskRecord; implementationReport: TeamDocumentRecord | null }> {
  const data = await requestWorkspaceApi<{
    ok: boolean;
    task: TeamTaskRecord;
    implementationReport: TeamDocumentRecord | null;
  }>(`/api/team/tasks/${encodeURIComponent(taskId)}`, {
    method: 'PATCH',
    timeoutMs: 45_000,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  });
  return { task: data.task, implementationReport: data.implementationReport };
}

export async function deleteTeamTask(taskId: string): Promise<void> {
  await requestWorkspaceApi<{ ok: boolean }>(
    `/api/team/tasks/${encodeURIComponent(taskId)}`,
    { method: 'DELETE' },
  );
}

export async function fetchTeamPrompts(filters?: {
  memberKey?: TeamMemberKey;
  provider?: string;
  executionStatus?: string;
  origin?: TeamDocOrigin;
  fromDate?: string;
  toDate?: string;
  q?: string;
}): Promise<TeamPromptArchiveRecord[]> {
  const params = new URLSearchParams();
  if (filters?.memberKey) params.set('memberKey', filters.memberKey);
  if (filters?.provider) params.set('provider', filters.provider);
  if (filters?.executionStatus) params.set('executionStatus', filters.executionStatus);
  if (filters?.origin) params.set('origin', filters.origin);
  if (filters?.fromDate) params.set('fromDate', filters.fromDate);
  if (filters?.toDate) params.set('toDate', filters.toDate);
  if (filters?.q?.trim()) params.set('q', filters.q.trim());
  const qs = params.toString() ? `?${params.toString()}` : '';
  const data = await requestWorkspaceApi<{ ok: boolean; prompts: TeamPromptArchiveRecord[] }>(
    `/api/team/prompts${qs}`,
  );
  return data.prompts;
}

export async function exportTeamPrompts(
  format: 'json' | 'csv',
  filters?: {
    memberKey?: TeamMemberKey;
    provider?: string;
    executionStatus?: string;
    q?: string;
  },
): Promise<void> {
  const params = new URLSearchParams();
  params.set('format', format);
  if (filters?.memberKey) params.set('memberKey', filters.memberKey);
  if (filters?.provider) params.set('provider', filters.provider);
  if (filters?.executionStatus) params.set('executionStatus', filters.executionStatus);
  if (filters?.q?.trim()) params.set('q', filters.q.trim());
  await authenticatedDownloadBlob(
    `/api/team/prompts/export?${params.toString()}`,
    `prism-prompt-archive.${format}`,
  );
}

export async function fetchTeamOverview(): Promise<TeamAdminOverview> {
  const data = await requestWorkspaceApi<{ ok: boolean; overview: TeamAdminOverview }>(
    '/api/team/overview',
  );
  return data.overview;
}

// ---------------------------------------------------------------------------
// Google AI Studio-Style GitHub Repository Connection, Browser, Import & Sync
// ---------------------------------------------------------------------------

export async function fetchGitHubConnection(): Promise<GitHubConnectionStatus> {
  const data = await requestWorkspaceApi<{ ok: boolean; connection: GitHubConnectionStatus }>(
    '/api/github/connection',
    { timeoutMs: 15_000 },
  );
  return data.connection;
}

export async function getGitHubConnectUrl(): Promise<{ url: string; callbackUrl: string }> {
  return requestWorkspaceApi<{ url: string; callbackUrl: string }>('/api/github/connect/url', {
    timeoutMs: 12_000,
  });
}

export async function disconnectGitHub(): Promise<void> {
  await requestWorkspaceApi<{ ok: boolean }>('/api/github/disconnect', {
    method: 'POST',
  });
}

export async function fetchGitHubRepos(params: {
  page?: number;
  perPage?: number;
  q?: string;
  visibility?: 'all' | 'public' | 'private';
  ownerFilter?: 'all' | 'personal' | 'organization';
}): Promise<GitHubRepoListResponse> {
  const qs = new URLSearchParams();
  if (params.page) qs.set('page', String(params.page));
  if (params.perPage) qs.set('perPage', String(params.perPage));
  if (params.q?.trim()) qs.set('q', params.q.trim());
  if (params.visibility && params.visibility !== 'all') qs.set('visibility', params.visibility);
  if (params.ownerFilter && params.ownerFilter !== 'all') qs.set('ownerFilter', params.ownerFilter);
  const query = qs.toString() ? `?${qs.toString()}` : '';
  return requestWorkspaceApi<
    { ok: boolean } & GitHubRepoListResponse & Record<string, unknown>
  >(`/api/github/repos${query}`, { timeoutMs: 25_000 });
}

export async function fetchGitHubRepoDetails(
  owner: string,
  repo: string,
  branch?: string,
): Promise<GitHubRepoDetails> {
  const qs = branch ? `?branch=${encodeURIComponent(branch)}` : '';
  const data = await requestWorkspaceApi<{ ok: boolean; details: GitHubRepoDetails }>(
    `/api/github/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}${qs}`,
    { timeoutMs: 25_000 },
  );
  return data.details;
}

export async function fetchGitHubBranches(
  owner: string,
  repo: string,
  page = 1,
): Promise<{ branches: GitHubBranchItem[]; hasNextPage: boolean }> {
  return requestWorkspaceApi<{
    ok: boolean;
    branches: GitHubBranchItem[];
    hasNextPage: boolean;
  }>(
    `/api/github/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/branches?page=${page}`,
    { timeoutMs: 20_000 },
  );
}

export async function fetchGitHubCommits(
  owner: string,
  repo: string,
  branch: string,
  perPage = 15,
): Promise<GitHubCommitItem[]> {
  const data = await requestWorkspaceApi<{ ok: boolean; commits: GitHubCommitItem[] }>(
    `/api/github/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/commits?branch=${encodeURIComponent(branch)}&perPage=${perPage}`,
    { timeoutMs: 20_000 },
  );
  return data.commits;
}

export async function streamGitHubImport(params: {
  owner: string;
  repo: string;
  branch: string;
  signal?: AbortSignal;
  onProgress: (event: GitHubImportProgressEvent) => void;
}): Promise<{ files: CodeProjectFile[]; metadata: GitHubImportMetadata }> {
  const authHeader = await resolveAuthHeader();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'text/event-stream',
  };
  if (authHeader) {
    headers['Authorization'] = authHeader;
  }

  const resp = await fetch(apiUrl('/api/github/import/stream'), {
    method: 'POST',
    credentials: 'include',
    headers,
    body: JSON.stringify({
      owner: params.owner,
      repo: params.repo,
      branch: params.branch,
    }),
    signal: params.signal,
  });

  if (!resp.ok) {
    const raw = await resp.text().catch(() => '');
    let parsed: Record<string, unknown> | null = null;
    try {
      parsed = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      parsed = null;
    }
    const msg =
      (typeof parsed?.['error'] === 'string' && parsed['error']) ||
      `Unable to start repository import (HTTP ${resp.status}).`;
    const code = typeof parsed?.['code'] === 'string' ? parsed['code'] : undefined;
    const actionUrl = typeof parsed?.['actionUrl'] === 'string' ? parsed['actionUrl'] : null;
    throw new WorkspaceApiError(msg, resp.status, code, { actionUrl });
  }

  if (!resp.body) {
    throw new WorkspaceApiError('Streaming response body unavailable.', 502);
  }

  const reader = resp.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let finalResult: { files: CodeProjectFile[]; metadata: GitHubImportMetadata } | null = null;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    let boundary = buffer.indexOf('\n\n');
    while (boundary !== -1) {
      const chunk = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      boundary = buffer.indexOf('\n\n');

      for (const line of chunk.split('\n')) {
        if (!line.startsWith('data: ')) continue;
        const jsonStr = line.slice(6).trim();
        if (!jsonStr) continue;
        let evt: GitHubImportProgressEvent;
        try {
          evt = JSON.parse(jsonStr) as GitHubImportProgressEvent;
        } catch {
          continue;
        }
        params.onProgress(evt);
        if (evt.type === 'error') {
          throw new WorkspaceApiError(
            evt.detail || evt.label || 'Repository import failed.',
            400,
            evt.errorCode,
            { actionUrl: evt.actionUrl || null },
          );
        }
        if (evt.type === 'done' && evt.result) {
          finalResult = evt.result;
        }
      }
    }
  }

  if (!finalResult) {
    throw new WorkspaceApiError(
      'GitHub import stream ended before finishing workspace preparation.',
      502,
      'GITHUB_NETWORK_ERROR',
    );
  }
  return finalResult;
}

export async function checkGitHubSyncStatus(params: {
  owner: string;
  repo: string;
  branch: string;
  importedCommitSha?: string;
}): Promise<GitHubSyncStatusResponse> {
  const data = await requestWorkspaceApi<{ ok: boolean; sync: GitHubSyncStatusResponse }>(
    '/api/github/sync/status',
    {
      method: 'POST',
      timeoutMs: 30_000,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    },
  );
  return data.sync;
}

export interface ServerUploadImportConfigDto {
  deploymentMode: 'vercel_serverless' | 'local_node';
  maxCompressedZipBytes: number;
  maxDecompressedBytes: number;
  maxUploadFiles: number;
  maxSingleFileBytes: number;
  maxFolderDepth: number;
  extractionTimeoutMs: number;
  maxCompressionRatio: number;
  maxRequestChunkBytes: number;
  requestJsonBodyLimit: string;
  analysisPayloadMaxChars: number;
  directObjectStorageConfigured: boolean;
  directObjectStorageNote: string;
}

export async function fetchUploadImportConfig(): Promise<ServerUploadImportConfigDto | null> {
  try {
    const data = await requestWorkspaceApi<{ ok: boolean; config: ServerUploadImportConfigDto }>(
      '/api/code/import/config',
      { timeoutMs: 8_000 },
    );
    return data.ok ? data.config : null;
  } catch {
    return null;
  }
}
