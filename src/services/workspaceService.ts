import { getInMemorySessionToken } from '../auth/sessionToken';
import { auth } from '../firebase/firebase';
import type {
  AiAttachment,
  AiConversation,
  AiEngineStatus,
  AiMessage,
  AiProcessStep,
  AiSpeedMode,
  AiWorkspaceMode,
  AuthUser,
  DashboardSummary,
  PrismProject,
  SavedItem,
  ThemeMode,
  UserPreferences,
} from '../types/contracts';

const API_BASE = ((import.meta.env.VITE_API_BASE_URL as string | undefined) || '')
  .trim()
  .replace(/\/+$/, '');

export function apiUrl(path: string): string {
  return `${API_BASE}${path}`;
}

export class WorkspaceApiError extends Error {
  status: number;
  code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = 'WorkspaceApiError';
    this.status = status;
    this.code = code;
  }
}

export async function resolveAuthHeader(): Promise<string | null> {
  if (auth.currentUser) {
    try {
      const idToken = await auth.currentUser.getIdToken();
      if (idToken) return `Bearer ${idToken}`;
    } catch {
      // Fall back to in-memory session token or HTTP-only cookie
    }
  }
  const fallbackToken = getInMemorySessionToken();
  return fallbackToken ? `Bearer ${fallbackToken}` : null;
}

async function requestWorkspaceApi<T extends Record<string, unknown>>(
  path: string,
  init: RequestInit = {},
): Promise<T> {
  let resp: Response;
  try {
    const headers = new Headers(init.headers);
    if (!headers.has('Accept')) headers.set('Accept', 'application/json');
    if (!headers.has('Authorization')) {
      const authHeader = await resolveAuthHeader();
      if (authHeader) headers.set('Authorization', authHeader);
    }
    resp = await fetch(apiUrl(path), {
      ...init,
      credentials: 'include',
      headers,
    });
  } catch {
    throw new WorkspaceApiError(
      'Unable to reach the server. Check your connection and try again.',
      0,
    );
  }

  let raw = '';
  try {
    raw = await resp.text();
  } catch {
    throw new WorkspaceApiError(`Failed to read server response (HTTP ${resp.status}).`, resp.status);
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
        : `Request failed (HTTP ${resp.status}).`);
    const code = typeof parsed?.['code'] === 'string' ? parsed['code'] : undefined;
    throw new WorkspaceApiError(msg, resp.status, code);
  }

  if (!parsed) {
    throw new WorkspaceApiError('Server returned an unexpected non-JSON response.', resp.status);
  }

  return parsed as T;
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
  projectId?: string | null;
  attachments?: AiAttachment[];
}): Promise<{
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
    projectId?: string | null;
    attachments?: AiAttachment[];
    importId?: string | null;
    selectedPaths?: string[];
  },
  callbacks: StreamAiChatCallbacks = {},
): Promise<StreamAiChatResult> {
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
      signal: callbacks.signal,
      headers: streamHeaders,
      body: JSON.stringify(payload),
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      return { aborted: true, durationMs: 0 };
    }
    throw new WorkspaceApiError(
      'Unable to reach the server. Check your connection and try again.',
      0,
    );
  }

  const contentType = resp.headers.get('content-type') || '';
  if (!resp.ok || !contentType.includes('text/event-stream') || !resp.body) {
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
        : `Request failed (HTTP ${resp.status}).`);
    const code = typeof parsed?.['code'] === 'string' ? parsed['code'] : undefined;
    throw new WorkspaceApiError(msg, resp.status, code);
  }

  const reader = resp.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let finalResult: StreamAiChatResult = { aborted: false, durationMs: 0 };

  const processEventBlock = (block: string) => {
    const lines = block.split('\n');
    const dataLines: string[] = [];
    for (const line of lines) {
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

    const type = parsed['type'];
    if (type === 'step' && parsed['step'] && typeof parsed['step'] === 'object') {
      callbacks.onStep?.(parsed['step'] as AiProcessStep);
    } else if (type === 'thought' && typeof parsed['text'] === 'string') {
      callbacks.onThought?.(parsed['text']);
    } else if (type === 'delta' && typeof parsed['text'] === 'string') {
      callbacks.onDelta?.(parsed['text']);
    } else if (type === 'done') {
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
          : 'PRISM AI could not complete that request right now.';
      const status = typeof parsed['status'] === 'number' ? parsed['status'] : 500;
      const code = typeof parsed['code'] === 'string' ? parsed['code'] : undefined;
      throw new WorkspaceApiError(errMsg, status, code);
    }
  };

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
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
    if (err instanceof DOMException && err.name === 'AbortError') {
      return { ...finalResult, aborted: true };
    }
    throw new WorkspaceApiError('Connection interrupted while streaming response.', 0);
  } finally {
    reader.releaseLock();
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
