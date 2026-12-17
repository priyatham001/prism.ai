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
  CodeFinding,
  CodeFixSuggestion,
  CodeProjectFile,
  CodeReviewHistoryEntry,
  CodeReviewReport,
  DashboardSummary,
  GitHubImportMetadata,
  MultiProviderResponse,
  PrismProject,
  ProviderExecutionMode,
  SavedItem,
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

  constructor(
    message: string,
    status: number,
    code?: string,
    options?: { requestId?: string; retryable?: boolean; partialText?: string },
  ) {
    super(message);
    this.name = 'WorkspaceApiError';
    this.status = status;
    this.code = code;
    this.requestId = options?.requestId;
    this.retryable = options?.retryable;
    this.partialText = options?.partialText;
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
const AI_CHAT_TIMEOUT_MS = 58_000;
const STREAM_FIRST_EVENT_TIMEOUT_MS = 32_000;
const STREAM_IDLE_CHUNK_TIMEOUT_MS = 25_000;
const STREAM_TOTAL_TIMEOUT_MS = 60_000;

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
    throw new WorkspaceApiError(msg, resp.status, code, { requestId, retryable });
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
    timeoutMs: 60_000,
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
    files: Array<{ path: string; content: string; changed?: boolean }>;
    sourceLabel?: string;
    includeAiSummary?: boolean;
  },
  signal?: AbortSignal,
): Promise<CodeReviewReport> {
  const data = await requestWorkspaceApi<{ ok: boolean; report: CodeReviewReport }>(
    '/api/code/analyze',
    {
      method: 'POST',
      timeoutMs: 45_000,
      signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    },
  );
  return data.report;
}

export async function requestCodeFix(
  payload: {
    filePath: string;
    fileContent: string;
    finding: CodeFinding;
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
  conversationId?: string | null;
  conversationTitle?: string;
  replaceFromMessageId?: string | null;
  history?: Array<{ role: 'user' | 'assistant'; content: string }>;
  projectId?: string | null;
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
  onStep?: (step: AiProcessStep) => void;
  onThought?: (delta: string) => void;
  onDelta?: (delta: string) => void;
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
    voiceMode?: boolean;
    conversationId?: string | null;
    conversationTitle?: string;
    replaceFromMessageId?: string | null;
    history?: Array<{ role: 'user' | 'assistant'; content: string }>;
    projectId?: string | null;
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
    if (type === 'step' && parsed['step'] && typeof parsed['step'] === 'object') {
      callbacks.onStep?.(parsed['step'] as AiProcessStep);
    } else if (type === 'thought' && typeof parsed['text'] === 'string') {
      callbacks.onThought?.(parsed['text']);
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
