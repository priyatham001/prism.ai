import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { AiEngineStatus, AiProcessStep, AiWorkspaceMode } from './aiService.ts';
import type {
  CodeReviewReport,
  LanguageIntelligenceReport,
  ScanExecutionStatus,
} from '../src/types/contracts.ts';

export type ThemeMode = 'dark' | 'light';

export interface PrismProject {
  id: string;
  userId: string;
  name: string;
  description: string;
  notes: string;
  createdAt: string;
  updatedAt: string;
}

export interface AiMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: string;
  model?: string;
  providerId?: string;
  providerBadge?: string;
  switchedFromProvider?: string | null;
  attachmentNames?: string[];
  processSteps?: AiProcessStep[];
  thoughts?: string;
  durationMs?: number;
  tokensUsed?: number;
}

export interface AiConversation {
  id: string;
  userId: string;
  title: string;
  projectId: string | null;
  mode: AiWorkspaceMode;
  messages: AiMessage[];
  createdAt: string;
  updatedAt: string;
}

export interface SavedItem {
  id: string;
  userId: string;
  title: string;
  content: string;
  conversationId: string | null;
  projectId: string | null;
  createdAt: string;
}

export interface UserPreferences {
  theme: ThemeMode;
  defaultProjectId: string | null;
}

export interface ActivityEntry {
  id: string;
  type: 'prompt' | 'project_created' | 'saved_item';
  label: string;
  targetId: string;
  timestamp: string;
}

export interface DashboardSummary {
  counts: {
    projects: number;
    conversations: number;
    messages: number;
    savedItems: number;
  };
  recentProjects: PrismProject[];
  recentConversations: AiConversation[];
  recentSaved: SavedItem[];
  recentActivity: ActivityEntry[];
  aiStatus: AiEngineStatus;
}

export interface CodeReviewRecord {
  scanId: string;
  userId: string;
  sourceLabel: string;
  analyzedAt: string;
  durationMs: number;
  filesScanned: number;
  summaryCounts: {
    critical: number;
    high: number;
    medium: number;
    low: number;
  };
  aiSummary?: string;
  scanStatus?: ScanExecutionStatus;
  executionSource?: 'n8n' | 'local-fallback' | 'prism-local';
  languageReport?: LanguageIntelligenceReport;
  filePaths?: string[];
  snapshotReport?: CodeReviewReport;
}

interface PersistedWorkspaceDb {
  projects: PrismProject[];
  conversations: AiConversation[];
  savedItems: SavedItem[];
  preferences: Array<{ userId: string; prefs: UserPreferences }>;
  codeReviews?: CodeReviewRecord[];
}

interface GlobalWorkspaceStore {
  projectsById: Map<string, PrismProject>;
  conversationsById: Map<string, AiConversation>;
  savedById: Map<string, SavedItem>;
  prefsByUserId: Map<string, UserPreferences>;
  codeReviewsById: Map<string, CodeReviewRecord>;
  initialized: boolean;
  lastKvSyncAt: number;
}

const KV_WORKSPACE_KEY = 'prism_ai:workspace_db:v1';
const isVercel = process.env['VERCEL'] === '1' || Boolean(process.env['VERCEL_ENV']);
const DATA_DIR = isVercel ? '/tmp/prism-ai-data' : path.resolve(process.cwd(), '.data');
const DB_FILE = path.join(DATA_DIR, 'prism-workspace-db.json');

const MAX_PROJECTS_PER_USER = 60;
const MAX_CONVERSATIONS_PER_USER = 100;
const MAX_MESSAGES_PER_CONVERSATION = 100;
const MAX_SAVED_PER_USER = 120;
const MAX_REVIEWS_PER_USER = 25;

const globalRef = globalThis as typeof globalThis & {
  __prismWorkspaceStore?: GlobalWorkspaceStore;
};

function getStore(): GlobalWorkspaceStore {
  if (!globalRef.__prismWorkspaceStore) {
    globalRef.__prismWorkspaceStore = {
      projectsById: new Map(),
      conversationsById: new Map(),
      savedById: new Map(),
      prefsByUserId: new Map(),
      codeReviewsById: new Map(),
      initialized: false,
      lastKvSyncAt: 0,
    };
  }
  const store = globalRef.__prismWorkspaceStore;
  if (!store.codeReviewsById) {
    store.codeReviewsById = new Map();
  }
  if (!store.initialized) {
    store.initialized = true;
    loadFromDisk(store);
  }
  return store;
}

function getKvConfig(): { url: string; token: string } | null {
  const url = (
    process.env['KV_REST_API_URL'] ||
    process.env['UPSTASH_REDIS_REST_URL'] ||
    ''
  )
    .trim()
    .replace(/\/+$/, '');
  const token = (
    process.env['KV_REST_API_TOKEN'] ||
    process.env['UPSTASH_REDIS_REST_TOKEN'] ||
    ''
  ).trim();
  if (!url || !token) return null;
  return { url, token };
}

function serializeStore(store: GlobalWorkspaceStore): PersistedWorkspaceDb {
  return {
    projects: Array.from(store.projectsById.values()),
    conversations: Array.from(store.conversationsById.values()),
    savedItems: Array.from(store.savedById.values()),
    preferences: Array.from(store.prefsByUserId.entries()).map(([userId, prefs]) => ({
      userId,
      prefs,
    })),
    codeReviews: Array.from(store.codeReviewsById.values()),
  };
}

function hydrateStore(store: GlobalWorkspaceStore, parsed: Partial<PersistedWorkspaceDb>): void {
  if (Array.isArray(parsed.projects)) {
    for (const p of parsed.projects) {
      if (p?.id && p?.userId) store.projectsById.set(p.id, p);
    }
  }
  if (Array.isArray(parsed.conversations)) {
    for (const c of parsed.conversations) {
      if (c?.id && c?.userId) {
        store.conversationsById.set(c.id, {
          ...c,
          mode: c.mode || 'general',
          messages: Array.isArray(c.messages) ? c.messages : [],
        });
      }
    }
  }
  if (Array.isArray(parsed.savedItems)) {
    for (const s of parsed.savedItems) {
      if (s?.id && s?.userId) store.savedById.set(s.id, s);
    }
  }
  if (Array.isArray(parsed.preferences)) {
    for (const entry of parsed.preferences) {
      if (entry?.userId && entry?.prefs) {
        store.prefsByUserId.set(entry.userId, entry.prefs);
      }
    }
  }
  if (Array.isArray(parsed.codeReviews)) {
    for (const rev of parsed.codeReviews) {
      if (rev?.scanId && rev?.userId) {
        store.codeReviewsById.set(rev.scanId, rev);
      }
    }
  }
}

function loadFromDisk(store: GlobalWorkspaceStore): void {
  try {
    if (!fs.existsSync(DB_FILE)) return;
    const raw = fs.readFileSync(DB_FILE, 'utf8');
    const parsed = JSON.parse(raw) as Partial<PersistedWorkspaceDb>;
    hydrateStore(store, parsed);
  } catch {
    // Start cleanly if file is unreadable
  }
}

function persistToDisk(store: GlobalWorkspaceStore): void {
  try {
    const resolvedDb = path.resolve(DB_FILE);
    if (!resolvedDb.startsWith(DATA_DIR + path.sep)) return;
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
    }
    const payload = serializeStore(store);
    const tmpFile = `${resolvedDb}.${crypto.randomBytes(6).toString('hex')}.tmp`;
    fs.writeFileSync(tmpFile, JSON.stringify(payload, null, 2), { mode: 0o600 });
    fs.renameSync(tmpFile, resolvedDb);
  } catch {
    // Keep serving from memory if disk is read-only
  }
}

export async function syncWorkspaceFromRemote(force = false): Promise<void> {
  const kv = getKvConfig();
  if (!kv) return;

  const store = getStore();
  const now = Date.now();
  if (!force && now - store.lastKvSyncAt < 500) return;

  try {
    const resp = await fetch(`${kv.url}/get/${encodeURIComponent(KV_WORKSPACE_KEY)}`, {
      headers: { Authorization: `Bearer ${kv.token}` },
    });
    if (!resp.ok) return;
    const data = (await resp.json()) as { result?: string | null };
    if (typeof data.result === 'string' && data.result.length > 0) {
      const parsed = JSON.parse(data.result) as Partial<PersistedWorkspaceDb>;
      hydrateStore(store, parsed);
    }
    store.lastKvSyncAt = Date.now();
  } catch {
    // Ignore transient KV sync issues
  }
}

async function flushWorkspaceStore(): Promise<void> {
  const store = getStore();
  persistToDisk(store);

  const kv = getKvConfig();
  if (!kv) return;

  try {
    const payload = JSON.stringify(serializeStore(store));
    await fetch(`${kv.url}/set/${encodeURIComponent(KV_WORKSPACE_KEY)}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${kv.token}`,
        'Content-Type': 'application/json',
      },
      body: payload,
    });
    store.lastKvSyncAt = Date.now();
  } catch {
    // Keep serving from memory if remote KV write fails
  }
}

function byNewest(a: { updatedAt?: string; createdAt: string }, b: { updatedAt?: string; createdAt: string }): number {
  const tsA = Date.parse(a.updatedAt || a.createdAt) || 0;
  const tsB = Date.parse(b.updatedAt || b.createdAt) || 0;
  return tsB - tsA;
}

function buildConversationTitle(prompt: string): string {
  const singleLine = prompt.replace(/\s+/g, ' ').trim();
  if (singleLine.length <= 58) return singleLine || 'New conversation';
  return `${singleLine.slice(0, 55).trimEnd()}...`;
}

// ---------------------------------------------------------------------------
// Projects CRUD (strictly user-scoped)
// ---------------------------------------------------------------------------

export function listUserProjects(userId: string): PrismProject[] {
  const store = getStore();
  return Array.from(store.projectsById.values())
    .filter((p) => p.userId === userId)
    .sort(byNewest);
}

export function getUserProject(userId: string, projectId: string): PrismProject | null {
  const store = getStore();
  const project = store.projectsById.get(projectId);
  if (!project || project.userId !== userId) return null;
  return project;
}

export async function createUserProject(
  userId: string,
  input: { name: string; description?: string; notes?: string },
): Promise<PrismProject> {
  const store = getStore();
  const existing = listUserProjects(userId);
  if (existing.length >= MAX_PROJECTS_PER_USER) {
    throw new Error('PROJECT_LIMIT_REACHED');
  }

  const now = new Date().toISOString();
  const project: PrismProject = {
    id: `prj_${crypto.randomBytes(8).toString('hex')}`,
    userId,
    name: input.name.trim().slice(0, 80),
    description: (input.description || '').trim().slice(0, 400),
    notes: (input.notes || '').trim().slice(0, 8000),
    createdAt: now,
    updatedAt: now,
  };
  store.projectsById.set(project.id, project);
  await flushWorkspaceStore();
  return project;
}

export async function updateUserProject(
  userId: string,
  projectId: string,
  patch: { name?: string; description?: string; notes?: string },
): Promise<PrismProject | null> {
  const store = getStore();
  const project = store.projectsById.get(projectId);
  if (!project || project.userId !== userId) return null;

  if (typeof patch.name === 'string') {
    const trimmed = patch.name.trim();
    if (trimmed.length >= 1) project.name = trimmed.slice(0, 80);
  }
  if (typeof patch.description === 'string') {
    project.description = patch.description.trim().slice(0, 400);
  }
  if (typeof patch.notes === 'string') {
    project.notes = patch.notes.slice(0, 8000);
  }
  project.updatedAt = new Date().toISOString();
  await flushWorkspaceStore();
  return project;
}

export async function deleteUserProject(userId: string, projectId: string): Promise<boolean> {
  const store = getStore();
  const project = store.projectsById.get(projectId);
  if (!project || project.userId !== userId) return false;

  store.projectsById.delete(projectId);
  for (const conv of store.conversationsById.values()) {
    if (conv.userId === userId && conv.projectId === projectId) {
      conv.projectId = null;
    }
  }
  for (const item of store.savedById.values()) {
    if (item.userId === userId && item.projectId === projectId) {
      item.projectId = null;
    }
  }
  const prefs = store.prefsByUserId.get(userId);
  if (prefs && prefs.defaultProjectId === projectId) {
    prefs.defaultProjectId = null;
  }

  await flushWorkspaceStore();
  return true;
}

// ---------------------------------------------------------------------------
// Conversations & History CRUD (strictly user-scoped)
// ---------------------------------------------------------------------------

export function listUserConversations(userId: string, query?: string): AiConversation[] {
  const store = getStore();
  const q = (query || '').trim().toLowerCase();
  const list = Array.from(store.conversationsById.values())
    .filter((c) => c.userId === userId)
    .sort(byNewest);

  if (!q) return list;
  return list.filter(
    (c) =>
      c.title.toLowerCase().includes(q) ||
      c.messages.some((m) => m.content.toLowerCase().includes(q)),
  );
}

export function getUserConversation(userId: string, conversationId: string): AiConversation | null {
  const store = getStore();
  const conv = store.conversationsById.get(conversationId);
  if (!conv || conv.userId !== userId) return null;
  return conv;
}

export async function appendConversationExchange(params: {
  userId: string;
  conversationId?: string | null;
  conversationTitle?: string;
  priorMessages?: Array<{ role: 'user' | 'assistant'; content: string }>;
  replaceFromMessageId?: string | null;
  projectId?: string | null;
  mode: AiWorkspaceMode;
  userPrompt: string;
  attachmentNames?: string[];
  assistantReply: string;
  model: string;
  providerId?: string;
  providerBadge?: string;
  switchedFromProvider?: string | null;
  processSteps?: AiProcessStep[];
  thoughts?: string;
  durationMs?: number;
  tokensUsed?: number;
}): Promise<{
  conversation: AiConversation;
  userMessage: AiMessage;
  assistantMessage: AiMessage;
}> {
  const store = getStore();
  const now = new Date().toISOString();
  const replyNow = new Date(Date.now() + 1).toISOString();

  let conversation: AiConversation | null = null;
  if (params.conversationId) {
    const existing = store.conversationsById.get(params.conversationId);
    if (existing && existing.userId === params.userId) {
      conversation = existing;
    }
  }

  if (!conversation) {
    // Enforce per-user cap by pruning oldest conversation if needed
    const existingList = listUserConversations(params.userId);
    if (existingList.length >= MAX_CONVERSATIONS_PER_USER) {
      const oldest = existingList[existingList.length - 1];
      if (oldest) store.conversationsById.delete(oldest.id);
    }

    const safeConversationId =
      params.conversationId && /^cnv_[a-f0-9]{12,32}$/i.test(params.conversationId)
        ? params.conversationId
        : `cnv_${crypto.randomBytes(8).toString('hex')}`;

    const rehydratedMessages: AiMessage[] = Array.isArray(params.priorMessages)
      ? params.priorMessages.slice(-24).map((turn, idx) => ({
          id: `msg_prev_${idx}_${crypto.randomBytes(3).toString('hex')}`,
          role: turn.role,
          content: turn.content,
          createdAt: now,
        }))
      : [];

    conversation = {
      id: safeConversationId,
      userId: params.userId,
      title:
        (params.conversationTitle && params.conversationTitle.trim().slice(0, 80)) ||
        buildConversationTitle(rehydratedMessages[0]?.content || params.userPrompt),
      projectId: params.projectId ?? null,
      mode: params.mode,
      messages: rehydratedMessages,
      createdAt: now,
      updatedAt: now,
    };
    store.conversationsById.set(conversation.id, conversation);
  } else {
    conversation.mode = params.mode;
    if (params.projectId !== undefined) {
      conversation.projectId = params.projectId;
    }
    if (params.replaceFromMessageId) {
      const cutIdx = conversation.messages.findIndex((m) => m.id === params.replaceFromMessageId);
      if (cutIdx >= 0) {
        conversation.messages = conversation.messages.slice(0, cutIdx);
      }
    }
  }

  const userMessage: AiMessage = {
    id: `msg_${crypto.randomBytes(6).toString('hex')}`,
    role: 'user',
    content: params.userPrompt,
    createdAt: now,
    ...(params.attachmentNames && params.attachmentNames.length > 0
      ? { attachmentNames: params.attachmentNames }
      : {}),
  };

  const assistantMessage: AiMessage = {
    id: `msg_${crypto.randomBytes(6).toString('hex')}`,
    role: 'assistant',
    content: params.assistantReply,
    createdAt: replyNow,
    model: params.model,
    ...(params.providerId ? { providerId: params.providerId } : {}),
    ...(params.providerBadge ? { providerBadge: params.providerBadge } : {}),
    ...(params.switchedFromProvider !== undefined
      ? { switchedFromProvider: params.switchedFromProvider }
      : {}),
    ...(params.processSteps && params.processSteps.length > 0
      ? { processSteps: params.processSteps }
      : {}),
    ...(params.thoughts ? { thoughts: params.thoughts } : {}),
    ...(typeof params.durationMs === 'number' ? { durationMs: params.durationMs } : {}),
    ...(typeof params.tokensUsed === 'number' ? { tokensUsed: params.tokensUsed } : {}),
  };

  conversation.messages.push(userMessage, assistantMessage);
  if (conversation.messages.length > MAX_MESSAGES_PER_CONVERSATION) {
    conversation.messages = conversation.messages.slice(-MAX_MESSAGES_PER_CONVERSATION);
  }
  conversation.updatedAt = replyNow;

  await flushWorkspaceStore();
  return { conversation, userMessage, assistantMessage };
}

export async function deleteUserConversation(
  userId: string,
  conversationId: string,
): Promise<boolean> {
  const store = getStore();
  const conv = store.conversationsById.get(conversationId);
  if (!conv || conv.userId !== userId) return false;
  store.conversationsById.delete(conversationId);
  await flushWorkspaceStore();
  return true;
}

export async function clearUserConversations(userId: string): Promise<number> {
  const store = getStore();
  let deleted = 0;
  for (const [id, conv] of store.conversationsById.entries()) {
    if (conv.userId === userId) {
      store.conversationsById.delete(id);
      deleted += 1;
    }
  }
  if (deleted > 0) {
    await flushWorkspaceStore();
  }
  return deleted;
}

// ---------------------------------------------------------------------------
// Saved Items CRUD (strictly user-scoped)
// ---------------------------------------------------------------------------

export function listUserSavedItems(userId: string): SavedItem[] {
  const store = getStore();
  return Array.from(store.savedById.values())
    .filter((s) => s.userId === userId)
    .sort(byNewest);
}

export async function createUserSavedItem(
  userId: string,
  input: {
    title: string;
    content: string;
    conversationId?: string | null;
    projectId?: string | null;
  },
): Promise<SavedItem> {
  const store = getStore();
  const existing = listUserSavedItems(userId);
  if (existing.length >= MAX_SAVED_PER_USER) {
    const oldest = existing[existing.length - 1];
    if (oldest) store.savedById.delete(oldest.id);
  }

  const item: SavedItem = {
    id: `sav_${crypto.randomBytes(8).toString('hex')}`,
    userId,
    title: input.title.trim().slice(0, 120) || 'Saved response',
    content: input.content.trim().slice(0, 32000),
    conversationId: input.conversationId ?? null,
    projectId: input.projectId ?? null,
    createdAt: new Date().toISOString(),
  };
  store.savedById.set(item.id, item);
  await flushWorkspaceStore();
  return item;
}

export async function deleteUserSavedItem(userId: string, itemId: string): Promise<boolean> {
  const store = getStore();
  const item = store.savedById.get(itemId);
  if (!item || item.userId !== userId) return false;
  store.savedById.delete(itemId);
  await flushWorkspaceStore();
  return true;
}

// ---------------------------------------------------------------------------
// User Preferences (strictly user-scoped)
// ---------------------------------------------------------------------------

export function getUserPreferences(userId: string): UserPreferences {
  const store = getStore();
  return (
    store.prefsByUserId.get(userId) || {
      theme: 'dark',
      defaultProjectId: null,
    }
  );
}

export async function updateUserPreferences(
  userId: string,
  patch: Partial<UserPreferences>,
): Promise<UserPreferences> {
  const store = getStore();
  const current = getUserPreferences(userId);
  const next: UserPreferences = {
    theme: patch.theme === 'light' || patch.theme === 'dark' ? patch.theme : current.theme,
    defaultProjectId:
      patch.defaultProjectId !== undefined ? patch.defaultProjectId : current.defaultProjectId,
  };
  store.prefsByUserId.set(userId, next);
  await flushWorkspaceStore();
  return next;
}

// ---------------------------------------------------------------------------
// Dashboard Summary
// ---------------------------------------------------------------------------

export function getDashboardSummary(userId: string, aiStatus: AiEngineStatus): DashboardSummary {
  const projects = listUserProjects(userId);
  const conversations = listUserConversations(userId);
  const savedItems = listUserSavedItems(userId);
  const messageCount = conversations.reduce((acc, c) => acc + c.messages.length, 0);

  const activity: ActivityEntry[] = [];
  for (const c of conversations.slice(0, 5)) {
    activity.push({
      id: `act_c_${c.id}`,
      type: 'prompt',
      label: c.title,
      targetId: c.id,
      timestamp: c.updatedAt,
    });
  }
  for (const p of projects.slice(0, 4)) {
    activity.push({
      id: `act_p_${p.id}`,
      type: 'project_created',
      label: p.name,
      targetId: p.id,
      timestamp: p.updatedAt,
    });
  }
  for (const s of savedItems.slice(0, 4)) {
    activity.push({
      id: `act_s_${s.id}`,
      type: 'saved_item',
      label: s.title,
      targetId: s.id,
      timestamp: s.createdAt,
    });
  }
  activity.sort((a, b) => (Date.parse(b.timestamp) || 0) - (Date.parse(a.timestamp) || 0));

  return {
    counts: {
      projects: projects.length,
      conversations: conversations.length,
      messages: messageCount,
      savedItems: savedItems.length,
    },
    recentProjects: projects.slice(0, 4),
    recentConversations: conversations.slice(0, 5),
    recentSaved: savedItems.slice(0, 4),
    recentActivity: activity.slice(0, 8),
    aiStatus,
  };
}

// ---------------------------------------------------------------------------
// Code Review Scan History (strictly user-scoped)
// ---------------------------------------------------------------------------

export function listUserCodeReviews(userId: string): CodeReviewRecord[] {
  const store = getStore();
  return Array.from(store.codeReviewsById.values())
    .filter((r) => r.userId === userId)
    .sort((a, b) => (Date.parse(b.analyzedAt) || 0) - (Date.parse(a.analyzedAt) || 0));
}

export async function saveUserCodeReview(
  userId: string,
  review: Omit<CodeReviewRecord, 'userId'>,
): Promise<CodeReviewRecord> {
  const store = getStore();
  const existing = listUserCodeReviews(userId);
  if (existing.length >= MAX_REVIEWS_PER_USER) {
    const oldest = existing[existing.length - 1];
    if (oldest) store.codeReviewsById.delete(oldest.scanId);
  }
  const boundedSnapshot = review.snapshotReport
    ? {
        ...review.snapshotReport,
        findings: review.snapshotReport.findings.slice(0, 150),
        collaborations: review.snapshotReport.collaborations?.slice(0, 16),
      }
    : undefined;
  const record: CodeReviewRecord = {
    ...review,
    userId,
    sourceLabel: review.sourceLabel.slice(0, 120),
    ...(review.aiSummary ? { aiSummary: review.aiSummary.slice(0, 1200) } : {}),
    ...(review.filePaths ? { filePaths: review.filePaths.slice(0, 120) } : {}),
    ...(boundedSnapshot ? { snapshotReport: boundedSnapshot } : {}),
  };
  store.codeReviewsById.set(record.scanId, record);
  await flushWorkspaceStore();
  return record;
}

export async function deleteUserCodeReview(userId: string, scanId: string): Promise<boolean> {
  const store = getStore();
  const record = store.codeReviewsById.get(scanId);
  if (!record || record.userId !== userId) return false;
  store.codeReviewsById.delete(scanId);
  await flushWorkspaceStore();
  return true;
}

