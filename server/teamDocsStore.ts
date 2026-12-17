import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  TEAM_MEMBERS,
  TeamApprovalStatus,
  TeamAuditLogRecord,
  TeamDocOrigin,
  TeamDocType,
  TeamDocumentRecord,
  TeamDocumentVersionRecord,
  TeamMemberBinding,
  TeamMemberKey,
  TeamPromptArchiveRecord,
  TeamSubfolder,
  TeamTaskPriority,
  TeamTaskRecord,
  TeamTaskStatus,
  buildMemberFolderPath,
  ensureTeamDirectoryStructure,
  getTeamBlobDir,
  isValidTeamMemberKey,
  isValidTeamSubfolder,
  makeTeamId,
  mirrorDocumentToDisk,
  mirrorPromptArchiveToDisk,
  sanitizeFileName,
} from './teamUtils.ts';

export interface DocumentFilterQuery {
  memberKey?: TeamMemberKey;
  subfolder?: TeamSubfolder;
  docType?: TeamDocType;
  approvalStatus?: TeamApprovalStatus;
  origin?: TeamDocOrigin;
  projectId?: string;
  taskId?: string;
  q?: string;
  fromDate?: string;
  toDate?: string;
}

export interface PromptFilterQuery {
  memberKey?: TeamMemberKey;
  projectId?: string;
  taskId?: string;
  provider?: string;
  executionStatus?: string;
  origin?: TeamDocOrigin;
  fromDate?: string;
  toDate?: string;
  q?: string;
}

interface PersistedTeamStore {
  bindings: TeamMemberBinding[];
  documents: TeamDocumentRecord[];
  versions: TeamDocumentVersionRecord[];
  tasks: TeamTaskRecord[];
  prompts: TeamPromptArchiveRecord[];
  auditLogs: TeamAuditLogRecord[];
}

interface GlobalTeamStore {
  bindingsByKey: Map<TeamMemberKey, TeamMemberBinding>;
  documentsById: Map<string, TeamDocumentRecord>;
  versionsByDocId: Map<string, TeamDocumentVersionRecord[]>;
  tasksById: Map<string, TeamTaskRecord>;
  promptsById: Map<string, TeamPromptArchiveRecord>;
  auditLogs: TeamAuditLogRecord[];
  blobsByKey: Map<string, { mimeType: string; dataBase64: string; size: number }>;
  initialized: boolean;
  lastKvSyncAt: number;
}

const KV_TEAM_KEY = 'prism_ai:team_docs_db:v1';
const isVercel = process.env['VERCEL'] === '1' || Boolean(process.env['VERCEL_ENV']);
const DATA_DIR = isVercel ? '/tmp/prism-ai-data' : path.resolve(process.cwd(), '.data');
const DB_FILE = path.join(DATA_DIR, 'prism-team-db.json');

const globalRef = globalThis as typeof globalThis & {
  __prismTeamDocsStore?: GlobalTeamStore;
};

function getEnvEmailsForMember(key: TeamMemberKey): string[] {
  const map: Record<TeamMemberKey, string[]> = {
    priyatham: ['nani68629@gmail.com'],
    sujith: [],
    avinash: [],
    vikas: [],
  };
  const envNameMap: Record<TeamMemberKey, string> = {
    priyatham: 'TEAM_PRIYATHAM_EMAILS',
    sujith: 'TEAM_SUJITH_EMAILS',
    avinash: 'TEAM_AVINASH_EMAILS',
    vikas: 'TEAM_VIKAS_EMAILS',
  };
  const raw = (process.env[envNameMap[key]] || '').trim();
  const extra = raw
    ? raw
        .split(',')
        .map((e) => e.trim().toLowerCase())
        .filter(Boolean)
    : [];
  const adminEnv =
    key === 'priyatham'
      ? (process.env['PRISM_ADMIN_EMAILS'] || '')
          .split(',')
          .map((e) => e.trim().toLowerCase())
          .filter(Boolean)
      : [];
  return Array.from(new Set([...map[key], ...extra, ...adminEnv]));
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

function seedBindingsIfMissing(store: GlobalTeamStore): void {
  const now = new Date().toISOString();
  for (const m of TEAM_MEMBERS) {
    const existing = store.bindingsByKey.get(m.key);
    const envEmails = getEnvEmailsForMember(m.key);
    if (!existing) {
      store.bindingsByKey.set(m.key, {
        memberKey: m.key,
        displayName: m.displayName,
        code: m.code,
        role: m.role,
        emails: envEmails,
        userIds: [],
        updatedBy: 'system',
        updatedAt: now,
      });
    } else if (envEmails.length > 0) {
      const merged = Array.from(new Set([...existing.emails, ...envEmails]));
      if (merged.length !== existing.emails.length) {
        existing.emails = merged;
      }
    }
  }
}

function getStore(): GlobalTeamStore {
  if (!globalRef.__prismTeamDocsStore) {
    globalRef.__prismTeamDocsStore = {
      bindingsByKey: new Map(),
      documentsById: new Map(),
      versionsByDocId: new Map(),
      tasksById: new Map(),
      promptsById: new Map(),
      auditLogs: [],
      blobsByKey: new Map(),
      initialized: false,
      lastKvSyncAt: 0,
    };
  }
  const store = globalRef.__prismTeamDocsStore;
  if (!store.initialized) {
    store.initialized = true;
    ensureTeamDirectoryStructure();
    loadFromDisk(store);
    seedBindingsIfMissing(store);
  }
  return store;
}

function serializeStore(store: GlobalTeamStore): PersistedTeamStore {
  const versions: TeamDocumentVersionRecord[] = [];
  for (const list of store.versionsByDocId.values()) {
    versions.push(...list);
  }
  return {
    bindings: Array.from(store.bindingsByKey.values()),
    documents: Array.from(store.documentsById.values()),
    versions,
    tasks: Array.from(store.tasksById.values()),
    prompts: Array.from(store.promptsById.values()),
    auditLogs: store.auditLogs.slice(0, 1500),
  };
}

function hydrateStore(store: GlobalTeamStore, parsed: Partial<PersistedTeamStore>): void {
  if (Array.isArray(parsed.bindings)) {
    for (const b of parsed.bindings) {
      if (b && isValidTeamMemberKey(b.memberKey)) {
        store.bindingsByKey.set(b.memberKey, {
          ...b,
          emails: Array.isArray(b.emails) ? b.emails.map((e) => e.toLowerCase()) : [],
          userIds: Array.isArray(b.userIds) ? b.userIds : [],
        });
      }
    }
  }
  if (Array.isArray(parsed.documents)) {
    for (const d of parsed.documents) {
      if (d?.id && isValidTeamMemberKey(d.memberKey) && isValidTeamSubfolder(d.subfolder)) {
        store.documentsById.set(d.id, d);
      }
    }
  }
  if (Array.isArray(parsed.versions)) {
    const grouped = new Map<string, TeamDocumentVersionRecord[]>();
    for (const v of parsed.versions) {
      if (v?.id && v?.documentId) {
        const list = grouped.get(v.documentId) || [];
        list.push(v);
        grouped.set(v.documentId, list);
      }
    }
    for (const [docId, list] of grouped.entries()) {
      list.sort((a, b) => a.versionNumber - b.versionNumber);
      store.versionsByDocId.set(docId, list);
    }
  }
  if (Array.isArray(parsed.tasks)) {
    for (const t of parsed.tasks) {
      if (t?.id && isValidTeamMemberKey(t.memberKey)) {
        store.tasksById.set(t.id, t);
      }
    }
  }
  if (Array.isArray(parsed.prompts)) {
    for (const p of parsed.prompts) {
      if (p?.id && isValidTeamMemberKey(p.memberKey)) {
        store.promptsById.set(p.id, p);
      }
    }
  }
  if (Array.isArray(parsed.auditLogs)) {
    store.auditLogs = parsed.auditLogs.slice(0, 1500);
  }
  seedBindingsIfMissing(store);
}

function loadFromDisk(store: GlobalTeamStore): void {
  try {
    if (!fs.existsSync(DB_FILE)) return;
    const raw = fs.readFileSync(DB_FILE, 'utf8');
    hydrateStore(store, JSON.parse(raw) as Partial<PersistedTeamStore>);
  } catch {
    // Ignore unreadable file
  }
}

function persistToDisk(store: GlobalTeamStore): void {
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

export async function syncTeamStoreFromRemote(force = false): Promise<void> {
  const kv = getKvConfig();
  if (!kv) return;
  const store = getStore();
  const now = Date.now();
  if (!force && now - store.lastKvSyncAt < 500) return;
  try {
    const resp = await fetch(`${kv.url}/get/${encodeURIComponent(KV_TEAM_KEY)}`, {
      headers: { Authorization: `Bearer ${kv.token}` },
    });
    if (!resp.ok) return;
    const data = (await resp.json()) as { result?: string | null };
    if (typeof data.result === 'string' && data.result.length > 0) {
      hydrateStore(store, JSON.parse(data.result) as Partial<PersistedTeamStore>);
    }
    store.lastKvSyncAt = Date.now();
  } catch {
    // Ignore transient KV error
  }
}

async function flushTeamStore(): Promise<void> {
  const store = getStore();
  persistToDisk(store);

  const kv = getKvConfig();
  if (!kv) return;

  try {
    const payload = JSON.stringify(serializeStore(store));
    await fetch(`${kv.url}/set/${encodeURIComponent(KV_TEAM_KEY)}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${kv.token}`,
        'Content-Type': 'application/json',
      },
      body: payload,
    });
    store.lastKvSyncAt = Date.now();
  } catch {
    // Ignore transient KV error
  }
}

function byNewest(a: { updatedAt?: string; createdAt: string }, b: { updatedAt?: string; createdAt: string }): number {
  return (Date.parse(b.updatedAt || b.createdAt) || 0) - (Date.parse(a.updatedAt || a.createdAt) || 0);
}

// ---------------------------------------------------------------------------
// Bindings
// ---------------------------------------------------------------------------

export function fileListMemberBindings(): TeamMemberBinding[] {
  const store = getStore();
  return TEAM_MEMBERS.map((m) => store.bindingsByKey.get(m.key)!);
}

export async function fileUpdateMemberBinding(
  memberKey: TeamMemberKey,
  patch: { emails?: string[]; userIds?: string[]; updatedBy: string },
): Promise<TeamMemberBinding> {
  const store = getStore();
  const current = store.bindingsByKey.get(memberKey)!;
  const next: TeamMemberBinding = {
    ...current,
    emails: patch.emails
      ? Array.from(new Set(patch.emails.map((e) => e.trim().toLowerCase()).filter(Boolean)))
      : current.emails,
    userIds: patch.userIds
      ? Array.from(new Set(patch.userIds.map((u) => u.trim()).filter(Boolean)))
      : current.userIds,
    updatedBy: patch.updatedBy,
    updatedAt: new Date().toISOString(),
  };
  store.bindingsByKey.set(memberKey, next);
  await flushTeamStore();
  return next;
}

// ---------------------------------------------------------------------------
// Blobs
// ---------------------------------------------------------------------------

export async function fileSaveDocumentBlob(
  storageKey: string,
  mimeType: string,
  buffer: Buffer,
): Promise<void> {
  const store = getStore();
  const dataBase64 = buffer.toString('base64');
  store.blobsByKey.set(storageKey, { mimeType, dataBase64, size: buffer.length });
  try {
    const dir = getTeamBlobDir();
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const safeKey = sanitizeFileName(storageKey, 'blob.bin');
    const target = path.resolve(dir, safeKey);
    if (target.startsWith(dir + path.sep)) {
      fs.writeFileSync(target, buffer, { mode: 0o600 });
    }
  } catch {
    // Ignore disk error in read-only env
  }
}

export function fileGetDocumentBlob(
  storageKey: string,
): { mimeType: string; buffer: Buffer } | null {
  const store = getStore();
  const inMem = store.blobsByKey.get(storageKey);
  if (inMem) {
    return { mimeType: inMem.mimeType, buffer: Buffer.from(inMem.dataBase64, 'base64') };
  }
  try {
    const dir = getTeamBlobDir();
    const safeKey = sanitizeFileName(storageKey, 'blob.bin');
    const target = path.resolve(dir, safeKey);
    if (target.startsWith(dir + path.sep) && fs.existsSync(target)) {
      return { mimeType: 'application/octet-stream', buffer: fs.readFileSync(target) };
    }
  } catch {
    // ignore
  }
  return null;
}

// ---------------------------------------------------------------------------
// Documents & Versions
// ---------------------------------------------------------------------------

export function fileListDocuments(filter: DocumentFilterQuery = {}): TeamDocumentRecord[] {
  const store = getStore();
  const needle = (filter.q || '').trim().toLowerCase();
  const fromTs = filter.fromDate ? Date.parse(filter.fromDate) : NaN;
  const toTs = filter.toDate ? Date.parse(filter.toDate) : NaN;

  return Array.from(store.documentsById.values())
    .filter((doc) => {
      if (filter.memberKey && doc.memberKey !== filter.memberKey) return false;
      if (filter.subfolder && doc.subfolder !== filter.subfolder) return false;
      if (filter.docType && doc.docType !== filter.docType) return false;
      if (filter.approvalStatus && doc.approvalStatus !== filter.approvalStatus) return false;
      if (filter.origin && doc.origin !== filter.origin) return false;
      if (filter.projectId && doc.linkedProjectId !== filter.projectId) return false;
      if (filter.taskId && doc.linkedTaskId !== filter.taskId) return false;
      if (Number.isFinite(fromTs) && Date.parse(doc.updatedAt) < fromTs) return false;
      if (Number.isFinite(toTs) && Date.parse(doc.updatedAt) > toTs) return false;
      if (needle) {
        const hay = `${doc.title}\n${doc.fileName}\n${doc.content}\n${doc.createdByName}`.toLowerCase();
        if (!hay.includes(needle)) return false;
      }
      return true;
    })
    .sort(byNewest);
}

export function fileGetDocument(docId: string): TeamDocumentRecord | null {
  return getStore().documentsById.get(docId) ?? null;
}

export async function fileCreateDocument(input: {
  id?: string;
  memberKey: TeamMemberKey;
  subfolder: TeamSubfolder;
  title: string;
  fileName?: string;
  docType?: TeamDocType;
  mimeType?: string;
  content: string;
  fileSize?: number;
  storageKey?: string | null;
  origin?: TeamDocOrigin;
  sharedWithTeam?: boolean;
  approvalStatus?: TeamApprovalStatus;
  linkedProjectId?: string | null;
  linkedTaskId?: string | null;
  linkedPrUrl?: string | null;
  aiGeneratedLabel?: string | null;
  actorUserId: string;
  actorName: string;
  changeSummary?: string;
}): Promise<TeamDocumentRecord> {
  const store = getStore();
  const now = new Date().toISOString();
  const id = input.id || makeTeamId('doc');
  const docType: TeamDocType = input.docType || 'markdown';
  const defaultExt = docType === 'txt' ? '.txt' : '.md';
  const fileName = sanitizeFileName(
    input.fileName || `${input.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 60) || 'doc'}${defaultExt}`,
  );
  const record: TeamDocumentRecord = {
    id,
    memberKey: input.memberKey,
    folderPath: buildMemberFolderPath(input.memberKey, input.subfolder),
    subfolder: input.subfolder,
    title: input.title.trim().slice(0, 160),
    fileName,
    docType,
    mimeType: input.mimeType || (docType === 'txt' ? 'text/plain; charset=utf-8' : 'text/markdown; charset=utf-8'),
    content: input.content.slice(0, 200_000),
    fileSize: typeof input.fileSize === 'number' ? input.fileSize : Buffer.byteLength(input.content, 'utf8'),
    storageKey: input.storageKey ?? null,
    origin: input.origin || 'new',
    sharedWithTeam: Boolean(input.sharedWithTeam),
    approvalStatus: input.approvalStatus || 'draft',
    linkedProjectId: input.linkedProjectId ?? null,
    linkedTaskId: input.linkedTaskId ?? null,
    linkedPrUrl: input.linkedPrUrl ?? null,
    aiGeneratedLabel: input.aiGeneratedLabel ?? null,
    createdByUserId: input.actorUserId,
    createdByName: input.actorName,
    updatedByUserId: input.actorUserId,
    updatedByName: input.actorName,
    reviewedByName: null,
    reviewComment: null,
    reviewedAt: null,
    versionCount: 1,
    createdAt: now,
    updatedAt: now,
  };

  store.documentsById.set(record.id, record);
  const v1: TeamDocumentVersionRecord = {
    id: makeTeamId('ver'),
    documentId: record.id,
    versionNumber: 1,
    title: record.title,
    content: record.content,
    editedByUserId: input.actorUserId,
    editedByName: input.actorName,
    changeSummary: input.changeSummary || 'Initial document created',
    createdAt: now,
  };
  store.versionsByDocId.set(record.id, [v1]);

  if (docType === 'markdown' || docType === 'txt') {
    mirrorDocumentToDisk(record.memberKey, record.subfolder, record.fileName, record.content);
  }
  await flushTeamStore();
  return record;
}

export async function fileUpdateDocument(
  docId: string,
  patch: {
    title?: string;
    content?: string;
    subfolder?: TeamSubfolder;
    sharedWithTeam?: boolean;
    linkedProjectId?: string | null;
    linkedTaskId?: string | null;
    linkedPrUrl?: string | null;
    approvalStatus?: TeamApprovalStatus;
    reviewedByName?: string | null;
    reviewComment?: string | null;
    reviewedAt?: string | null;
    actorUserId: string;
    actorName: string;
    changeSummary?: string;
    createVersion?: boolean;
  },
): Promise<TeamDocumentRecord | null> {
  const store = getStore();
  const doc = store.documentsById.get(docId);
  if (!doc) return null;

  const now = new Date().toISOString();
  const titleChanged = typeof patch.title === 'string' && patch.title.trim() !== doc.title;
  const contentChanged = typeof patch.content === 'string' && patch.content !== doc.content;

  if (typeof patch.title === 'string' && patch.title.trim()) {
    doc.title = patch.title.trim().slice(0, 160);
  }
  if (typeof patch.content === 'string') {
    doc.content = patch.content.slice(0, 200_000);
    if (!doc.storageKey) {
      doc.fileSize = Buffer.byteLength(doc.content, 'utf8');
    }
  }
  if (patch.subfolder && isValidTeamSubfolder(patch.subfolder)) {
    doc.subfolder = patch.subfolder;
    doc.folderPath = buildMemberFolderPath(doc.memberKey, patch.subfolder);
  }
  if (typeof patch.sharedWithTeam === 'boolean') {
    doc.sharedWithTeam = patch.sharedWithTeam;
  }
  if (patch.linkedProjectId !== undefined) doc.linkedProjectId = patch.linkedProjectId;
  if (patch.linkedTaskId !== undefined) doc.linkedTaskId = patch.linkedTaskId;
  if (patch.linkedPrUrl !== undefined) doc.linkedPrUrl = patch.linkedPrUrl;
  if (patch.approvalStatus !== undefined) doc.approvalStatus = patch.approvalStatus;
  if (patch.reviewedByName !== undefined) doc.reviewedByName = patch.reviewedByName;
  if (patch.reviewComment !== undefined) doc.reviewComment = patch.reviewComment;
  if (patch.reviewedAt !== undefined) doc.reviewedAt = patch.reviewedAt;

  doc.updatedByUserId = patch.actorUserId;
  doc.updatedByName = patch.actorName;
  doc.updatedAt = now;

  if (patch.createVersion !== false && (titleChanged || contentChanged)) {
    const existingVersions = store.versionsByDocId.get(doc.id) || [];
    const nextVersionNumber = (existingVersions[existingVersions.length - 1]?.versionNumber || 0) + 1;
    const version: TeamDocumentVersionRecord = {
      id: makeTeamId('ver'),
      documentId: doc.id,
      versionNumber: nextVersionNumber,
      title: doc.title,
      content: doc.content,
      editedByUserId: patch.actorUserId,
      editedByName: patch.actorName,
      changeSummary: patch.changeSummary || `Edited v${nextVersionNumber}`,
      createdAt: now,
    };
    existingVersions.push(version);
    store.versionsByDocId.set(doc.id, existingVersions);
    doc.versionCount = existingVersions.length;
  }

  if (doc.docType === 'markdown' || doc.docType === 'txt') {
    mirrorDocumentToDisk(doc.memberKey, doc.subfolder, doc.fileName, doc.content);
  }
  await flushTeamStore();
  return doc;
}

export async function fileDeleteDocument(docId: string): Promise<boolean> {
  const store = getStore();
  const existed = store.documentsById.delete(docId);
  if (!existed) return false;
  store.versionsByDocId.delete(docId);
  await flushTeamStore();
  return true;
}

export function fileListDocumentVersions(docId: string): TeamDocumentVersionRecord[] {
  const list = getStore().versionsByDocId.get(docId) || [];
  return [...list].sort((a, b) => b.versionNumber - a.versionNumber);
}

// ---------------------------------------------------------------------------
// Tasks
// ---------------------------------------------------------------------------

export function fileListTasks(memberKey?: TeamMemberKey): TeamTaskRecord[] {
  const store = getStore();
  return Array.from(store.tasksById.values())
    .filter((t) => (!memberKey ? true : t.memberKey === memberKey))
    .sort(byNewest);
}

export function fileGetTask(taskId: string): TeamTaskRecord | null {
  return getStore().tasksById.get(taskId) ?? null;
}

export async function fileCreateTask(input: {
  memberKey: TeamMemberKey;
  title: string;
  description?: string;
  priority?: TeamTaskPriority;
  projectId?: string | null;
  linkedDocIds?: string[];
  linkedPrUrl?: string | null;
  actorUserId: string;
  actorName: string;
}): Promise<TeamTaskRecord> {
  const store = getStore();
  const now = new Date().toISOString();
  const task: TeamTaskRecord = {
    id: makeTeamId('tsk'),
    memberKey: input.memberKey,
    title: input.title.trim().slice(0, 160),
    description: (input.description || '').trim().slice(0, 8000),
    status: 'todo',
    priority: input.priority || 'medium',
    projectId: input.projectId ?? null,
    linkedDocIds: Array.isArray(input.linkedDocIds) ? input.linkedDocIds.slice(0, 20) : [],
    linkedPrUrl: input.linkedPrUrl ?? null,
    implementationReportDocId: null,
    createdByUserId: input.actorUserId,
    createdByName: input.actorName,
    createdAt: now,
    updatedAt: now,
    completedAt: null,
  };
  store.tasksById.set(task.id, task);
  await flushTeamStore();
  return task;
}

export async function fileUpdateTask(
  taskId: string,
  patch: {
    title?: string;
    description?: string;
    status?: TeamTaskStatus;
    priority?: TeamTaskPriority;
    projectId?: string | null;
    linkedDocIds?: string[];
    linkedPrUrl?: string | null;
    implementationReportDocId?: string | null;
    completedAt?: string | null;
  },
): Promise<TeamTaskRecord | null> {
  const store = getStore();
  const task = store.tasksById.get(taskId);
  if (!task) return null;

  if (typeof patch.title === 'string' && patch.title.trim()) {
    task.title = patch.title.trim().slice(0, 160);
  }
  if (typeof patch.description === 'string') {
    task.description = patch.description.trim().slice(0, 8000);
  }
  if (patch.status) task.status = patch.status;
  if (patch.priority) task.priority = patch.priority;
  if (patch.projectId !== undefined) task.projectId = patch.projectId;
  if (Array.isArray(patch.linkedDocIds)) task.linkedDocIds = patch.linkedDocIds.slice(0, 20);
  if (patch.linkedPrUrl !== undefined) task.linkedPrUrl = patch.linkedPrUrl;
  if (patch.implementationReportDocId !== undefined) {
    task.implementationReportDocId = patch.implementationReportDocId;
  }
  if (patch.completedAt !== undefined) task.completedAt = patch.completedAt;
  task.updatedAt = new Date().toISOString();

  await flushTeamStore();
  return task;
}

export async function fileDeleteTask(taskId: string): Promise<boolean> {
  const store = getStore();
  const deleted = store.tasksById.delete(taskId);
  if (!deleted) return false;
  await flushTeamStore();
  return true;
}

// ---------------------------------------------------------------------------
// Prompt Archives
// ---------------------------------------------------------------------------

export function fileListPromptArchives(filter: PromptFilterQuery = {}): TeamPromptArchiveRecord[] {
  const store = getStore();
  const needle = (filter.q || '').trim().toLowerCase();
  const fromTs = filter.fromDate ? Date.parse(filter.fromDate) : NaN;
  const toTs = filter.toDate ? Date.parse(filter.toDate) : NaN;

  return Array.from(store.promptsById.values())
    .filter((p) => {
      if (filter.memberKey && p.memberKey !== filter.memberKey) return false;
      if (filter.projectId && p.projectId !== filter.projectId) return false;
      if (filter.taskId && p.taskId !== filter.taskId) return false;
      if (filter.provider && p.provider !== filter.provider) return false;
      if (filter.executionStatus && p.executionStatus !== filter.executionStatus) return false;
      if (filter.origin && p.origin !== filter.origin) return false;
      if (Number.isFinite(fromTs) && Date.parse(p.createdAt) < fromTs) return false;
      if (Number.isFinite(toTs) && Date.parse(p.createdAt) > toTs) return false;
      if (needle) {
        const hay = `${p.promptText}\n${p.userName}\n${p.model}\n${p.responseExcerpt || ''}`.toLowerCase();
        if (!hay.includes(needle)) return false;
      }
      return true;
    })
    .sort((a, b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0));
}

export async function fileCreatePromptArchive(
  input: Omit<TeamPromptArchiveRecord, 'id' | 'folderPath' | 'createdAt' | 'updatedAt'>,
): Promise<TeamPromptArchiveRecord> {
  const store = getStore();
  const now = new Date().toISOString();
  const record: TeamPromptArchiveRecord = {
    ...input,
    id: makeTeamId('prm'),
    folderPath: buildMemberFolderPath(input.memberKey, 'Prompts'),
    createdAt: now,
    updatedAt: now,
  };
  store.promptsById.set(record.id, record);
  mirrorPromptArchiveToDisk(record);
  await flushTeamStore();
  return record;
}

export async function fileUpdatePromptArchive(
  promptId: string,
  patch: Partial<
    Pick<
      TeamPromptArchiveRecord,
      | 'executionStatus'
      | 'provider'
      | 'model'
      | 'conversationId'
      | 'assistantMessageId'
      | 'responseExcerpt'
      | 'errorMessage'
      | 'durationMs'
      | 'tokensUsed'
      | 'switchedFromModel'
    >
  >,
): Promise<TeamPromptArchiveRecord | null> {
  const store = getStore();
  const rec = store.promptsById.get(promptId);
  if (!rec) return null;
  Object.assign(rec, patch);
  rec.updatedAt = new Date().toISOString();
  mirrorPromptArchiveToDisk(rec);
  await flushTeamStore();
  return rec;
}

// ---------------------------------------------------------------------------
// Audit Logs
// ---------------------------------------------------------------------------

export async function fileAppendAuditLog(
  input: Omit<TeamAuditLogRecord, 'id' | 'createdAt'>,
): Promise<TeamAuditLogRecord> {
  const store = getStore();
  const entry: TeamAuditLogRecord = {
    ...input,
    id: makeTeamId('aud'),
    createdAt: new Date().toISOString(),
  };
  store.auditLogs.unshift(entry);
  if (store.auditLogs.length > 1500) {
    store.auditLogs.length = 1500;
  }
  await flushTeamStore();
  return entry;
}

export function fileListAuditLogs(memberKey?: TeamMemberKey, limitCount = 200): TeamAuditLogRecord[] {
  const store = getStore();
  return store.auditLogs
    .filter((l) => (!memberKey ? true : l.targetMemberKey === memberKey || l.actorMemberKey === memberKey))
    .slice(0, limitCount);
}
