import { getInMemorySessionToken } from '../auth/sessionToken';
import { auth, isFirebaseUserSignedIn } from '../firebase/firebase';
import {
  fsClearAllConversations,
  fsCreateProject,
  fsCreateSavedItem,
  fsDeleteConversation,
  fsDeleteProject,
  fsDeleteSavedItem,
  fsFetchConversation,
  fsFetchConversations,
  fsFetchDashboardSummary,
  fsFetchProjects,
  fsFetchSavedItems,
  fsFetchSettings,
  fsGetProjectById,
  fsSaveConversationExchange,
  fsUpdateProject,
  fsUpdateSettings,
} from '../firebase/firestoreWorkspace';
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

function apiUrl(path: string): string {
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

async function requestWorkspaceApi<T extends Record<string, unknown>>(
  path: string,
  init: RequestInit = {},
): Promise<T> {
  let resp: Response;
  try {
    const headers = new Headers(init.headers);
    if (!headers.has('Accept')) headers.set('Accept', 'application/json');
    const fallbackToken = getInMemorySessionToken();
    if (fallbackToken && !headers.has('Authorization')) {
      headers.set('Authorization', `Bearer ${fallbackToken}`);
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

const DEFAULT_AI_STATUS: AiEngineStatus = {
  configured: true,
  provider: 'Google Gemini',
  model: 'gemini-3.5-flash-lite',
  problemStatementLoaded: false,
  message: 'PRISM AI is ready.',
};

async function fetchServerAiStatus(): Promise<AiEngineStatus> {
  try {
    const data = await requestWorkspaceApi<{
      ok: boolean;
      aiStatus?: AiEngineStatus;
    }>('/api/settings');
    return data.aiStatus || DEFAULT_AI_STATUS;
  } catch {
    return DEFAULT_AI_STATUS;
  }
}

export async function fetchDashboardSummary(): Promise<DashboardSummary> {
  if (isFirebaseUserSignedIn()) {
    const aiStatus = await fetchServerAiStatus();
    return fsFetchDashboardSummary(aiStatus);
  }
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
  if (isFirebaseUserSignedIn()) {
    let history: Array<{ role: 'user' | 'assistant'; content: string }> = [];
    let resolvedProjectId = payload.projectId ?? null;
    if (payload.conversationId) {
      try {
        const existingConv = await fsFetchConversation(payload.conversationId);
        history = existingConv.messages
          .slice(-16)
          .map((m) => ({ role: m.role, content: m.content }));
        if (!resolvedProjectId && existingConv.projectId) {
          resolvedProjectId = existingConv.projectId;
        }
      } catch {
        history = [];
      }
    }

    let projectContext: { name: string; description: string; notes: string } | null = null;
    if (resolvedProjectId) {
      try {
        const proj = await fsGetProjectById(resolvedProjectId);
        if (proj) {
          projectContext = {
            name: proj.name,
            description: proj.description,
            notes: proj.notes,
          };
        }
      } catch {
        projectContext = null;
      }
    }

    const data = await requestWorkspaceApi<{
      ok: boolean;
      reply?: { text: string; model: string; durationMs: number };
    }>('/api/ai/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...payload,
        cloudSync: true,
        history,
        projectContext,
      }),
    });

    const replyText = data.reply?.text || '';
    return fsSaveConversationExchange({
      conversationId: payload.conversationId ?? null,
      projectId: resolvedProjectId,
      mode: payload.mode,
      userPrompt: payload.prompt,
      attachmentNames: (payload.attachments || []).map((a) => a.name),
      assistantReply: replyText,
      model: data.reply?.model,
      durationMs: data.reply?.durationMs,
    });
  }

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
  },
  callbacks: StreamAiChatCallbacks = {},
): Promise<StreamAiChatResult> {
  const useCloudSync = isFirebaseUserSignedIn();
  let cloudHistory: Array<{ role: 'user' | 'assistant'; content: string }> = [];
  let resolvedProjectId = payload.projectId ?? null;
  let cloudProjectContext: { name: string; description: string; notes: string } | null = null;

  if (useCloudSync) {
    if (payload.conversationId) {
      try {
        const existingConv = await fsFetchConversation(payload.conversationId);
        cloudHistory = existingConv.messages
          .slice(-16)
          .map((m) => ({ role: m.role, content: m.content }));
        if (!resolvedProjectId && existingConv.projectId) {
          resolvedProjectId = existingConv.projectId;
        }
      } catch {
        cloudHistory = [];
      }
    }
    if (resolvedProjectId) {
      try {
        const proj = await fsGetProjectById(resolvedProjectId);
        if (proj) {
          cloudProjectContext = {
            name: proj.name,
            description: proj.description,
            notes: proj.notes,
          };
        }
      } catch {
        cloudProjectContext = null;
      }
    }
  }

  let resp: Response;
  try {
    const streamHeaders: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream, application/json',
    };
    const fallbackToken = getInMemorySessionToken();
    if (fallbackToken) {
      streamHeaders['Authorization'] = `Bearer ${fallbackToken}`;
    }
    resp = await fetch(apiUrl('/api/ai/chat/stream'), {
      method: 'POST',
      credentials: 'include',
      signal: callbacks.signal,
      headers: streamHeaders,
      body: JSON.stringify(
        useCloudSync
          ? {
              ...payload,
              cloudSync: true,
              history: cloudHistory,
              projectContext: cloudProjectContext,
            }
          : payload,
      ),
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

  // Handle non-SSE JSON error responses cleanly (400/401/403/404/429)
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
  let cloudDonePayload: {
    replyText: string;
    model?: string;
    processSteps?: AiProcessStep[];
    thoughts?: string;
    durationMs: number;
    aborted: boolean;
  } | null = null;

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
      if (useCloudSync && typeof parsed['replyText'] === 'string' && parsed['replyText']) {
        cloudDonePayload = {
          replyText: parsed['replyText'],
          model: typeof parsed['model'] === 'string' ? parsed['model'] : undefined,
          processSteps: Array.isArray(parsed['processSteps'])
            ? (parsed['processSteps'] as AiProcessStep[])
            : undefined,
          thoughts: typeof parsed['thoughts'] === 'string' ? parsed['thoughts'] : undefined,
          durationMs: typeof parsed['durationMs'] === 'number' ? parsed['durationMs'] : 0,
          aborted: Boolean(parsed['aborted']),
        };
      } else {
        finalResult = {
          conversation: parsed['conversation'] as AiConversation | undefined,
          userMessage: parsed['userMessage'] as AiMessage | undefined,
          assistantMessage: parsed['assistantMessage'] as AiMessage | undefined,
          aborted: Boolean(parsed['aborted']),
          durationMs: typeof parsed['durationMs'] === 'number' ? parsed['durationMs'] : 0,
        };
      }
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

  if (useCloudSync && cloudDonePayload) {
    const doneData = cloudDonePayload as {
      replyText: string;
      model?: string;
      processSteps?: AiProcessStep[];
      thoughts?: string;
      durationMs: number;
      aborted: boolean;
    };
    const saved = await fsSaveConversationExchange({
      conversationId: payload.conversationId ?? null,
      projectId: resolvedProjectId,
      mode: payload.mode,
      userPrompt: payload.prompt,
      attachmentNames: (payload.attachments || []).map((a) => a.name),
      assistantReply: doneData.replyText,
      model: doneData.model,
      processSteps: doneData.processSteps,
      thoughts: doneData.thoughts,
      durationMs: doneData.durationMs,
    });
    return {
      conversation: saved.conversation,
      userMessage: saved.userMessage,
      assistantMessage: saved.assistantMessage,
      aborted: doneData.aborted,
      durationMs: doneData.durationMs,
    };
  }

  return finalResult;
}

// Projects
export async function fetchProjects(): Promise<PrismProject[]> {
  if (isFirebaseUserSignedIn()) {
    return fsFetchProjects();
  }
  const data = await requestWorkspaceApi<{ ok: boolean; projects: PrismProject[] }>('/api/projects');
  return data.projects;
}

export async function createProject(input: {
  name: string;
  description?: string;
  notes?: string;
}): Promise<PrismProject> {
  if (isFirebaseUserSignedIn()) {
    return fsCreateProject(input);
  }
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
  if (isFirebaseUserSignedIn()) {
    return fsUpdateProject(projectId, patch);
  }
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
  if (isFirebaseUserSignedIn()) {
    await fsDeleteProject(projectId);
    return;
  }
  await requestWorkspaceApi<{ ok: boolean }>(`/api/projects/${encodeURIComponent(projectId)}`, {
    method: 'DELETE',
  });
}

// Conversations & History
export async function fetchConversations(query?: string): Promise<AiConversation[]> {
  if (isFirebaseUserSignedIn()) {
    return fsFetchConversations(query);
  }
  const qs = query && query.trim() ? `?q=${encodeURIComponent(query.trim())}` : '';
  const data = await requestWorkspaceApi<{ ok: boolean; conversations: AiConversation[] }>(
    `/api/conversations${qs}`,
  );
  return data.conversations;
}

export async function fetchConversation(conversationId: string): Promise<AiConversation> {
  if (isFirebaseUserSignedIn()) {
    return fsFetchConversation(conversationId);
  }
  const data = await requestWorkspaceApi<{ ok: boolean; conversation: AiConversation }>(
    `/api/conversations/${encodeURIComponent(conversationId)}`,
  );
  return data.conversation;
}

export async function deleteConversation(conversationId: string): Promise<void> {
  if (isFirebaseUserSignedIn()) {
    await fsDeleteConversation(conversationId);
    return;
  }
  await requestWorkspaceApi<{ ok: boolean }>(
    `/api/conversations/${encodeURIComponent(conversationId)}`,
    { method: 'DELETE' },
  );
}

export async function clearAllHistory(): Promise<number> {
  if (isFirebaseUserSignedIn()) {
    return fsClearAllConversations();
  }
  const data = await requestWorkspaceApi<{ ok: boolean; deletedCount: number }>('/api/history', {
    method: 'DELETE',
  });
  return data.deletedCount;
}

// Saved Items
export async function fetchSavedItems(): Promise<SavedItem[]> {
  if (isFirebaseUserSignedIn()) {
    return fsFetchSavedItems();
  }
  const data = await requestWorkspaceApi<{ ok: boolean; items: SavedItem[] }>('/api/saved');
  return data.items;
}

export async function saveItem(input: {
  title: string;
  content: string;
  conversationId?: string | null;
  projectId?: string | null;
}): Promise<SavedItem> {
  if (isFirebaseUserSignedIn()) {
    return fsCreateSavedItem(input);
  }
  const data = await requestWorkspaceApi<{ ok: boolean; item: SavedItem }>('/api/saved', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  return data.item;
}

export async function deleteSavedItem(itemId: string): Promise<void> {
  if (isFirebaseUserSignedIn()) {
    await fsDeleteSavedItem(itemId);
    return;
  }
  await requestWorkspaceApi<{ ok: boolean }>(`/api/saved/${encodeURIComponent(itemId)}`, {
    method: 'DELETE',
  });
}

// Settings
export async function fetchSettings(): Promise<{
  preferences: UserPreferences;
  aiStatus: AiEngineStatus;
}> {
  if (isFirebaseUserSignedIn()) {
    const [preferences, aiStatus] = await Promise.all([
      fsFetchSettings(),
      fetchServerAiStatus(),
    ]);
    return { preferences, aiStatus };
  }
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
  if (isFirebaseUserSignedIn()) {
    const preferences = await fsUpdateSettings(patch);
    const fbUser = auth.currentUser;
    let user: AuthUser = {
      id: fbUser?.uid || 'firebase-user',
      name: patch.name?.trim() || fbUser?.displayName || 'Prism User',
      email: fbUser?.email || '',
      emailVerified: Boolean(fbUser?.emailVerified),
      avatarUrl: fbUser?.photoURL || null,
      providers: ['google'],
      createdAt: new Date().toISOString(),
    };
    if (typeof patch.name === 'string' && patch.name.trim()) {
      try {
        const res = await requestWorkspaceApi<{ ok: boolean; user: AuthUser }>('/api/settings', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: patch.name.trim() }),
        });
        if (res.user) user = res.user;
      } catch {
        // Non-fatal session display name sync
      }
    }
    return { preferences, user };
  }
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
