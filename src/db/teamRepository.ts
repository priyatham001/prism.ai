import { and, desc, eq, gte, lte, or } from 'drizzle-orm';
import { getDb } from './index.ts';
import {
  teamAuditLogs,
  teamDocumentBlobs,
  teamDocumentVersions,
  teamDocuments,
  teamMemberBindings,
  teamPromptArchives,
  teamTasks,
} from './schema.ts';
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
  TeamMemberRole,
  TeamPromptArchiveRecord,
  TeamSubfolder,
  TeamTaskPriority,
  TeamTaskRecord,
  TeamTaskStatus,
  PromptExecutionStatus,
  buildMemberFolderPath,
  isValidTeamMemberKey,
  isValidTeamSubfolder,
  makeTeamId,
  mirrorDocumentToDisk,
  mirrorPromptArchiveToDisk,
  sanitizeFileName,
} from '../../server/teamUtils.ts';
import type { DocumentFilterQuery, PromptFilterQuery } from '../../server/teamDocsStore.ts';

function toIso(date: Date | string | null | undefined): string {
  if (date instanceof Date) return date.toISOString();
  if (typeof date === 'string' && date.trim()) return date;
  return new Date().toISOString();
}

function parseJsonStringArray(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((x): x is string => typeof x === 'string')
      : [];
  } catch {
    return [];
  }
}

function getEnvEmailsForMember(key: TeamMemberKey): string[] {
  const base: Record<TeamMemberKey, string[]> = {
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
  const extra = (process.env[envNameMap[key]] || '')
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
  const adminEnv =
    key === 'priyatham'
      ? (process.env['PRISM_ADMIN_EMAILS'] || '')
          .split(',')
          .map((e) => e.trim().toLowerCase())
          .filter(Boolean)
      : [];
  return Array.from(new Set([...base[key], ...extra, ...adminEnv]));
}

function mapDocRow(row: typeof teamDocuments.$inferSelect): TeamDocumentRecord {
  const memberKey: TeamMemberKey = isValidTeamMemberKey(row.memberKey) ? row.memberKey : 'priyatham';
  const subfolder: TeamSubfolder = isValidTeamSubfolder(row.subfolder)
    ? row.subfolder
    : 'Documentation';
  return {
    id: row.id,
    memberKey,
    folderPath: buildMemberFolderPath(memberKey, subfolder),
    subfolder,
    title: row.title,
    fileName: row.fileName,
    docType: (row.docType as TeamDocType) || 'markdown',
    mimeType: row.mimeType,
    content: row.content,
    fileSize: row.fileSize,
    storageKey: row.storageKey ?? null,
    origin: row.origin === 'imported' ? 'imported' : 'new',
    sharedWithTeam: Boolean(row.sharedWithTeam),
    approvalStatus: (row.approvalStatus as TeamApprovalStatus) || 'draft',
    linkedProjectId: row.linkedProjectId ?? null,
    linkedTaskId: row.linkedTaskId ?? null,
    linkedPrUrl: row.linkedPrUrl ?? null,
    aiGeneratedLabel: row.aiGeneratedLabel ?? null,
    createdByUserId: row.createdByUserId,
    createdByName: row.createdByName,
    updatedByUserId: row.updatedByUserId,
    updatedByName: row.updatedByName,
    reviewedByName: row.reviewedByName ?? null,
    reviewComment: row.reviewComment ?? null,
    reviewedAt: row.reviewedAt ? toIso(row.reviewedAt) : null,
    versionCount: row.versionCount,
    createdAt: toIso(row.createdAt),
    updatedAt: toIso(row.updatedAt),
  };
}

function mapVersionRow(row: typeof teamDocumentVersions.$inferSelect): TeamDocumentVersionRecord {
  return {
    id: row.id,
    documentId: row.documentId,
    versionNumber: row.versionNumber,
    title: row.title,
    content: row.content,
    editedByUserId: row.editedByUserId,
    editedByName: row.editedByName,
    changeSummary: row.changeSummary,
    createdAt: toIso(row.createdAt),
  };
}

function mapTaskRow(row: typeof teamTasks.$inferSelect): TeamTaskRecord {
  const memberKey: TeamMemberKey = isValidTeamMemberKey(row.memberKey) ? row.memberKey : 'priyatham';
  return {
    id: row.id,
    memberKey,
    title: row.title,
    description: row.description,
    status: (row.status as TeamTaskStatus) || 'todo',
    priority: (row.priority as TeamTaskPriority) || 'medium',
    projectId: row.projectId ?? null,
    linkedDocIds: parseJsonStringArray(row.linkedDocIdsJson),
    linkedPrUrl: row.linkedPrUrl ?? null,
    implementationReportDocId: row.implementationReportDocId ?? null,
    createdByUserId: row.createdByUserId,
    createdByName: row.createdByName,
    createdAt: toIso(row.createdAt),
    updatedAt: toIso(row.updatedAt),
    completedAt: row.completedAt ? toIso(row.completedAt) : null,
  };
}

function mapPromptRow(row: typeof teamPromptArchives.$inferSelect): TeamPromptArchiveRecord {
  const memberKey: TeamMemberKey = isValidTeamMemberKey(row.memberKey) ? row.memberKey : 'priyatham';
  return {
    id: row.id,
    memberKey,
    userId: row.userId,
    userName: row.userName,
    folderPath: row.folderPath,
    promptText: row.promptText,
    secretsRedactedCount: row.secretsRedactedCount,
    projectId: row.projectId ?? null,
    taskId: row.taskId ?? null,
    provider: row.provider,
    model: row.model,
    executionStatus: (row.executionStatus as PromptExecutionStatus) || 'Submitted',
    origin: row.origin === 'imported' ? 'imported' : 'new',
    conversationId: row.conversationId ?? null,
    assistantMessageId: row.assistantMessageId ?? null,
    responseExcerpt: row.responseExcerpt ?? null,
    errorMessage: row.errorMessage ?? null,
    durationMs: row.durationMs ?? null,
    tokensUsed: row.tokensUsed ?? null,
    switchedFromModel: row.switchedFromModel ?? null,
    createdAt: toIso(row.createdAt),
    updatedAt: toIso(row.updatedAt),
  };
}

function mapAuditRow(row: typeof teamAuditLogs.$inferSelect): TeamAuditLogRecord {
  let metadata: Record<string, unknown> | undefined;
  if (row.metadataJson) {
    try {
      const parsed: unknown = JSON.parse(row.metadataJson);
      if (typeof parsed === 'object' && parsed !== null) {
        metadata = parsed as Record<string, unknown>;
      }
    } catch {
      metadata = undefined;
    }
  }
  return {
    id: row.id,
    actorUserId: row.actorUserId,
    actorName: row.actorName,
    actorMemberKey: isValidTeamMemberKey(row.actorMemberKey) ? row.actorMemberKey : null,
    action: row.action,
    targetType: (row.targetType as TeamAuditLogRecord['targetType']) || 'document',
    targetId: row.targetId,
    targetMemberKey: isValidTeamMemberKey(row.targetMemberKey) ? row.targetMemberKey : null,
    summary: row.summary,
    ...(metadata ? { metadata } : {}),
    createdAt: toIso(row.createdAt),
  };
}

// ---------------------------------------------------------------------------
// Member Bindings
// ---------------------------------------------------------------------------

export async function sqlListMemberBindings(): Promise<TeamMemberBinding[]> {
  const db = await getDb();
  const rows = await db.select().from(teamMemberBindings);
  const byKey = new Map(rows.map((r) => [r.memberKey, r]));
  const result: TeamMemberBinding[] = [];

  for (const meta of TEAM_MEMBERS) {
    const envEmails = getEnvEmailsForMember(meta.key);
    const existing = byKey.get(meta.key);
    if (!existing) {
      const now = new Date();
      await db
        .insert(teamMemberBindings)
        .values({
          memberKey: meta.key,
          displayName: meta.displayName,
          code: meta.code,
          role: meta.role,
          emailsJson: JSON.stringify(envEmails),
          userIdsJson: '[]',
          updatedBy: 'system',
          updatedAt: now,
        })
        .onConflictDoNothing();
      result.push({
        memberKey: meta.key,
        displayName: meta.displayName,
        code: meta.code,
        role: meta.role,
        emails: envEmails,
        userIds: [],
        updatedBy: 'system',
        updatedAt: now.toISOString(),
      });
    } else {
      const emails = Array.from(
        new Set([...parseJsonStringArray(existing.emailsJson).map((e) => e.toLowerCase()), ...envEmails]),
      );
      result.push({
        memberKey: meta.key,
        displayName: existing.displayName,
        code: existing.code,
        role: (existing.role as TeamMemberRole) || meta.role,
        emails,
        userIds: parseJsonStringArray(existing.userIdsJson),
        updatedBy: existing.updatedBy ?? null,
        updatedAt: toIso(existing.updatedAt),
      });
    }
  }
  return result;
}

export async function sqlUpdateMemberBinding(
  memberKey: TeamMemberKey,
  patch: { emails?: string[]; userIds?: string[]; updatedBy: string },
): Promise<TeamMemberBinding> {
  await sqlListMemberBindings();
  const db = await getDb();
  const [current] = await db
    .select()
    .from(teamMemberBindings)
    .where(eq(teamMemberBindings.memberKey, memberKey))
    .limit(1);

  const currentEmails = parseJsonStringArray(current?.emailsJson);
  const currentUserIds = parseJsonStringArray(current?.userIdsJson);
  const nextEmails = patch.emails
    ? Array.from(new Set(patch.emails.map((e) => e.trim().toLowerCase()).filter(Boolean)))
    : currentEmails;
  const nextUserIds = patch.userIds
    ? Array.from(new Set(patch.userIds.map((u) => u.trim()).filter(Boolean)))
    : currentUserIds;

  const now = new Date();
  const [updated] = await db
    .update(teamMemberBindings)
    .set({
      emailsJson: JSON.stringify(nextEmails),
      userIdsJson: JSON.stringify(nextUserIds),
      updatedBy: patch.updatedBy,
      updatedAt: now,
    })
    .where(eq(teamMemberBindings.memberKey, memberKey))
    .returning();

  return {
    memberKey,
    displayName: updated.displayName,
    code: updated.code,
    role: (updated.role as TeamMemberRole) || 'member',
    emails: nextEmails,
    userIds: nextUserIds,
    updatedBy: updated.updatedBy ?? null,
    updatedAt: toIso(updated.updatedAt),
  };
}

// ---------------------------------------------------------------------------
// Blobs
// ---------------------------------------------------------------------------

export async function sqlSaveDocumentBlob(
  storageKey: string,
  mimeType: string,
  buffer: Buffer,
): Promise<void> {
  const db = await getDb();
  await db
    .insert(teamDocumentBlobs)
    .values({
      storageKey,
      mimeType,
      dataBase64: buffer.toString('base64'),
      size: buffer.length,
      createdAt: new Date(),
    })
    .onConflictDoUpdate({
      target: teamDocumentBlobs.storageKey,
      set: {
        mimeType,
        dataBase64: buffer.toString('base64'),
        size: buffer.length,
      },
    });
}

export async function sqlGetDocumentBlob(
  storageKey: string,
): Promise<{ mimeType: string; buffer: Buffer } | null> {
  const db = await getDb();
  const rows = await db
    .select()
    .from(teamDocumentBlobs)
    .where(eq(teamDocumentBlobs.storageKey, storageKey))
    .limit(1);
  if (!rows[0]) return null;
  return {
    mimeType: rows[0].mimeType,
    buffer: Buffer.from(rows[0].dataBase64, 'base64'),
  };
}

// ---------------------------------------------------------------------------
// Documents & Versions
// ---------------------------------------------------------------------------

export async function sqlListDocuments(
  filter: DocumentFilterQuery = {},
): Promise<TeamDocumentRecord[]> {
  const db = await getDb();
  const conds = [];
  if (filter.memberKey) conds.push(eq(teamDocuments.memberKey, filter.memberKey));
  if (filter.subfolder) conds.push(eq(teamDocuments.subfolder, filter.subfolder));
  if (filter.docType) conds.push(eq(teamDocuments.docType, filter.docType));
  if (filter.approvalStatus) conds.push(eq(teamDocuments.approvalStatus, filter.approvalStatus));
  if (filter.origin) conds.push(eq(teamDocuments.origin, filter.origin));
  if (filter.projectId) conds.push(eq(teamDocuments.linkedProjectId, filter.projectId));
  if (filter.taskId) conds.push(eq(teamDocuments.linkedTaskId, filter.taskId));
  if (filter.fromDate && Number.isFinite(Date.parse(filter.fromDate))) {
    conds.push(gte(teamDocuments.updatedAt, new Date(filter.fromDate)));
  }
  if (filter.toDate && Number.isFinite(Date.parse(filter.toDate))) {
    conds.push(lte(teamDocuments.updatedAt, new Date(filter.toDate)));
  }

  const rows =
    conds.length > 0
      ? await db
          .select()
          .from(teamDocuments)
          .where(and(...conds))
          .orderBy(desc(teamDocuments.updatedAt))
      : await db.select().from(teamDocuments).orderBy(desc(teamDocuments.updatedAt));

  let mapped = rows.map(mapDocRow);
  const needle = (filter.q || '').trim().toLowerCase();
  if (needle) {
    mapped = mapped.filter((doc) => {
      const hay = `${doc.title}\n${doc.fileName}\n${doc.content}\n${doc.createdByName}`.toLowerCase();
      return hay.includes(needle);
    });
  }
  return mapped;
}

export async function sqlGetDocument(docId: string): Promise<TeamDocumentRecord | null> {
  const db = await getDb();
  const rows = await db.select().from(teamDocuments).where(eq(teamDocuments.id, docId)).limit(1);
  return rows[0] ? mapDocRow(rows[0]) : null;
}

export async function sqlCreateDocument(input: {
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
  const db = await getDb();
  const now = new Date();
  const id = input.id || makeTeamId('doc');
  const docType: TeamDocType = input.docType || 'markdown';
  const defaultExt = docType === 'txt' ? '.txt' : '.md';
  const fileName = sanitizeFileName(
    input.fileName ||
      `${input.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 60) || 'doc'}${defaultExt}`,
  );
  const trimmedTitle = input.title.trim().slice(0, 160);
  const clampedContent = input.content.slice(0, 200_000);
  const fileSize =
    typeof input.fileSize === 'number' ? input.fileSize : Buffer.byteLength(clampedContent, 'utf8');

  const [inserted] = await db
    .insert(teamDocuments)
    .values({
      id,
      memberKey: input.memberKey,
      subfolder: input.subfolder,
      title: trimmedTitle,
      fileName,
      docType,
      mimeType:
        input.mimeType ||
        (docType === 'txt' ? 'text/plain; charset=utf-8' : 'text/markdown; charset=utf-8'),
      content: clampedContent,
      fileSize,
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
      versionCount: 1,
      createdAt: now,
      updatedAt: now,
    })
    .returning();

  await db.insert(teamDocumentVersions).values({
    id: makeTeamId('ver'),
    documentId: id,
    versionNumber: 1,
    title: trimmedTitle,
    content: clampedContent,
    editedByUserId: input.actorUserId,
    editedByName: input.actorName,
    changeSummary: input.changeSummary || 'Initial document created',
    createdAt: now,
  });

  if (docType === 'markdown' || docType === 'txt') {
    mirrorDocumentToDisk(input.memberKey, input.subfolder, fileName, clampedContent);
  }
  return mapDocRow(inserted);
}

export async function sqlUpdateDocument(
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
  const db = await getDb();
  const existingRows = await db
    .select()
    .from(teamDocuments)
    .where(eq(teamDocuments.id, docId))
    .limit(1);
  const existing = existingRows[0];
  if (!existing) return null;

  const now = new Date();
  const nextTitle =
    typeof patch.title === 'string' && patch.title.trim()
      ? patch.title.trim().slice(0, 160)
      : existing.title;
  const nextContent =
    typeof patch.content === 'string' ? patch.content.slice(0, 200_000) : existing.content;
  const titleChanged = nextTitle !== existing.title;
  const contentChanged = nextContent !== existing.content;
  const nextSubfolder =
    patch.subfolder && isValidTeamSubfolder(patch.subfolder)
      ? patch.subfolder
      : (existing.subfolder as TeamSubfolder);

  let nextVersionCount = existing.versionCount;
  if (patch.createVersion !== false && (titleChanged || contentChanged)) {
    const existingVers = await db
      .select({ versionNumber: teamDocumentVersions.versionNumber })
      .from(teamDocumentVersions)
      .where(eq(teamDocumentVersions.documentId, docId))
      .orderBy(desc(teamDocumentVersions.versionNumber))
      .limit(1);
    const nextNum = (existingVers[0]?.versionNumber || existing.versionCount || 0) + 1;
    await db.insert(teamDocumentVersions).values({
      id: makeTeamId('ver'),
      documentId: docId,
      versionNumber: nextNum,
      title: nextTitle,
      content: nextContent,
      editedByUserId: patch.actorUserId,
      editedByName: patch.actorName,
      changeSummary: patch.changeSummary || `Edited v${nextNum}`,
      createdAt: now,
    });
    nextVersionCount = existing.versionCount + 1;
  }

  const nextFileSize =
    !existing.storageKey && typeof patch.content === 'string'
      ? Buffer.byteLength(nextContent, 'utf8')
      : existing.fileSize;

  const [updated] = await db
    .update(teamDocuments)
    .set({
      title: nextTitle,
      content: nextContent,
      fileSize: nextFileSize,
      subfolder: nextSubfolder,
      sharedWithTeam:
        typeof patch.sharedWithTeam === 'boolean' ? patch.sharedWithTeam : existing.sharedWithTeam,
      linkedProjectId:
        patch.linkedProjectId !== undefined ? patch.linkedProjectId : existing.linkedProjectId,
      linkedTaskId: patch.linkedTaskId !== undefined ? patch.linkedTaskId : existing.linkedTaskId,
      linkedPrUrl: patch.linkedPrUrl !== undefined ? patch.linkedPrUrl : existing.linkedPrUrl,
      approvalStatus:
        patch.approvalStatus !== undefined ? patch.approvalStatus : existing.approvalStatus,
      reviewedByName:
        patch.reviewedByName !== undefined ? patch.reviewedByName : existing.reviewedByName,
      reviewComment:
        patch.reviewComment !== undefined ? patch.reviewComment : existing.reviewComment,
      reviewedAt:
        patch.reviewedAt !== undefined
          ? patch.reviewedAt
            ? new Date(patch.reviewedAt)
            : null
          : existing.reviewedAt,
      updatedByUserId: patch.actorUserId,
      updatedByName: patch.actorName,
      versionCount: nextVersionCount,
      updatedAt: now,
    })
    .where(eq(teamDocuments.id, docId))
    .returning();

  if (existing.docType === 'markdown' || existing.docType === 'txt') {
    const memberKey = isValidTeamMemberKey(updated.memberKey) ? updated.memberKey : 'priyatham';
    mirrorDocumentToDisk(memberKey, nextSubfolder, updated.fileName, nextContent);
  }
  return mapDocRow(updated);
}

export async function sqlDeleteDocument(docId: string): Promise<boolean> {
  const db = await getDb();
  const deleted = await db
    .delete(teamDocuments)
    .where(eq(teamDocuments.id, docId))
    .returning({ id: teamDocuments.id });
  return deleted.length > 0;
}

export async function sqlListDocumentVersions(
  docId: string,
): Promise<TeamDocumentVersionRecord[]> {
  const db = await getDb();
  const rows = await db
    .select()
    .from(teamDocumentVersions)
    .where(eq(teamDocumentVersions.documentId, docId))
    .orderBy(desc(teamDocumentVersions.versionNumber));
  return rows.map(mapVersionRow);
}

// ---------------------------------------------------------------------------
// Tasks
// ---------------------------------------------------------------------------

export async function sqlListTasks(memberKey?: TeamMemberKey): Promise<TeamTaskRecord[]> {
  const db = await getDb();
  const rows = memberKey
    ? await db
        .select()
        .from(teamTasks)
        .where(eq(teamTasks.memberKey, memberKey))
        .orderBy(desc(teamTasks.updatedAt))
    : await db.select().from(teamTasks).orderBy(desc(teamTasks.updatedAt));
  return rows.map(mapTaskRow);
}

export async function sqlGetTask(taskId: string): Promise<TeamTaskRecord | null> {
  const db = await getDb();
  const rows = await db.select().from(teamTasks).where(eq(teamTasks.id, taskId)).limit(1);
  return rows[0] ? mapTaskRow(rows[0]) : null;
}

export async function sqlCreateTask(input: {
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
  const db = await getDb();
  const now = new Date();
  const [inserted] = await db
    .insert(teamTasks)
    .values({
      id: makeTeamId('tsk'),
      memberKey: input.memberKey,
      title: input.title.trim().slice(0, 160),
      description: (input.description || '').trim().slice(0, 8000),
      status: 'todo',
      priority: input.priority || 'medium',
      projectId: input.projectId ?? null,
      linkedDocIdsJson: JSON.stringify(
        Array.isArray(input.linkedDocIds) ? input.linkedDocIds.slice(0, 20) : [],
      ),
      linkedPrUrl: input.linkedPrUrl ?? null,
      createdByUserId: input.actorUserId,
      createdByName: input.actorName,
      createdAt: now,
      updatedAt: now,
    })
    .returning();
  return mapTaskRow(inserted);
}

export async function sqlUpdateTask(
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
  const db = await getDb();
  const existingRows = await db.select().from(teamTasks).where(eq(teamTasks.id, taskId)).limit(1);
  const existing = existingRows[0];
  if (!existing) return null;

  const [updated] = await db
    .update(teamTasks)
    .set({
      title:
        typeof patch.title === 'string' && patch.title.trim()
          ? patch.title.trim().slice(0, 160)
          : existing.title,
      description:
        typeof patch.description === 'string'
          ? patch.description.trim().slice(0, 8000)
          : existing.description,
      status: patch.status ?? existing.status,
      priority: patch.priority ?? existing.priority,
      projectId: patch.projectId !== undefined ? patch.projectId : existing.projectId,
      linkedDocIdsJson: Array.isArray(patch.linkedDocIds)
        ? JSON.stringify(patch.linkedDocIds.slice(0, 20))
        : existing.linkedDocIdsJson,
      linkedPrUrl: patch.linkedPrUrl !== undefined ? patch.linkedPrUrl : existing.linkedPrUrl,
      implementationReportDocId:
        patch.implementationReportDocId !== undefined
          ? patch.implementationReportDocId
          : existing.implementationReportDocId,
      completedAt:
        patch.completedAt !== undefined
          ? patch.completedAt
            ? new Date(patch.completedAt)
            : null
          : existing.completedAt,
      updatedAt: new Date(),
    })
    .where(eq(teamTasks.id, taskId))
    .returning();
  return mapTaskRow(updated);
}

export async function sqlDeleteTask(taskId: string): Promise<boolean> {
  const db = await getDb();
  const deleted = await db
    .delete(teamTasks)
    .where(eq(teamTasks.id, taskId))
    .returning({ id: teamTasks.id });
  return deleted.length > 0;
}

// ---------------------------------------------------------------------------
// Prompt Archives
// ---------------------------------------------------------------------------

export async function sqlListPromptArchives(
  filter: PromptFilterQuery = {},
): Promise<TeamPromptArchiveRecord[]> {
  const db = await getDb();
  const conds = [];
  if (filter.memberKey) conds.push(eq(teamPromptArchives.memberKey, filter.memberKey));
  if (filter.projectId) conds.push(eq(teamPromptArchives.projectId, filter.projectId));
  if (filter.taskId) conds.push(eq(teamPromptArchives.taskId, filter.taskId));
  if (filter.provider) conds.push(eq(teamPromptArchives.provider, filter.provider));
  if (filter.executionStatus) {
    conds.push(eq(teamPromptArchives.executionStatus, filter.executionStatus));
  }
  if (filter.origin) conds.push(eq(teamPromptArchives.origin, filter.origin));
  if (filter.fromDate && Number.isFinite(Date.parse(filter.fromDate))) {
    conds.push(gte(teamPromptArchives.createdAt, new Date(filter.fromDate)));
  }
  if (filter.toDate && Number.isFinite(Date.parse(filter.toDate))) {
    conds.push(lte(teamPromptArchives.createdAt, new Date(filter.toDate)));
  }

  const rows =
    conds.length > 0
      ? await db
          .select()
          .from(teamPromptArchives)
          .where(and(...conds))
          .orderBy(desc(teamPromptArchives.createdAt))
      : await db.select().from(teamPromptArchives).orderBy(desc(teamPromptArchives.createdAt));

  let mapped = rows.map(mapPromptRow);
  const needle = (filter.q || '').trim().toLowerCase();
  if (needle) {
    mapped = mapped.filter((p) => {
      const hay = `${p.promptText}\n${p.userName}\n${p.model}\n${p.responseExcerpt || ''}`.toLowerCase();
      return hay.includes(needle);
    });
  }
  return mapped;
}

export async function sqlCreatePromptArchive(
  input: Omit<TeamPromptArchiveRecord, 'id' | 'folderPath' | 'createdAt' | 'updatedAt'>,
): Promise<TeamPromptArchiveRecord> {
  const db = await getDb();
  const now = new Date();
  const folderPath = buildMemberFolderPath(input.memberKey, 'Prompts');
  const [inserted] = await db
    .insert(teamPromptArchives)
    .values({
      id: makeTeamId('prm'),
      memberKey: input.memberKey,
      userId: input.userId,
      userName: input.userName,
      folderPath,
      promptText: input.promptText,
      secretsRedactedCount: input.secretsRedactedCount,
      projectId: input.projectId ?? null,
      taskId: input.taskId ?? null,
      provider: input.provider,
      model: input.model,
      executionStatus: input.executionStatus,
      origin: input.origin,
      conversationId: input.conversationId ?? null,
      assistantMessageId: input.assistantMessageId ?? null,
      responseExcerpt: input.responseExcerpt ?? null,
      errorMessage: input.errorMessage ?? null,
      durationMs: input.durationMs ?? null,
      tokensUsed: input.tokensUsed ?? null,
      switchedFromModel: input.switchedFromModel ?? null,
      createdAt: now,
      updatedAt: now,
    })
    .returning();
  const mapped = mapPromptRow(inserted);
  mirrorPromptArchiveToDisk(mapped);
  return mapped;
}

export async function sqlUpdatePromptArchive(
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
  const db = await getDb();
  const [updated] = await db
    .update(teamPromptArchives)
    .set({
      ...(patch.executionStatus !== undefined ? { executionStatus: patch.executionStatus } : {}),
      ...(patch.provider !== undefined ? { provider: patch.provider } : {}),
      ...(patch.model !== undefined ? { model: patch.model } : {}),
      ...(patch.conversationId !== undefined ? { conversationId: patch.conversationId } : {}),
      ...(patch.assistantMessageId !== undefined
        ? { assistantMessageId: patch.assistantMessageId }
        : {}),
      ...(patch.responseExcerpt !== undefined ? { responseExcerpt: patch.responseExcerpt } : {}),
      ...(patch.errorMessage !== undefined ? { errorMessage: patch.errorMessage } : {}),
      ...(patch.durationMs !== undefined ? { durationMs: patch.durationMs } : {}),
      ...(patch.tokensUsed !== undefined ? { tokensUsed: patch.tokensUsed } : {}),
      ...(patch.switchedFromModel !== undefined
        ? { switchedFromModel: patch.switchedFromModel }
        : {}),
      updatedAt: new Date(),
    })
    .where(eq(teamPromptArchives.id, promptId))
    .returning();
  if (!updated) return null;
  const mapped = mapPromptRow(updated);
  mirrorPromptArchiveToDisk(mapped);
  return mapped;
}

// ---------------------------------------------------------------------------
// Audit Logs
// ---------------------------------------------------------------------------

export async function sqlAppendAuditLog(
  input: Omit<TeamAuditLogRecord, 'id' | 'createdAt'>,
): Promise<TeamAuditLogRecord> {
  const db = await getDb();
  const now = new Date();
  const [inserted] = await db
    .insert(teamAuditLogs)
    .values({
      id: makeTeamId('aud'),
      actorUserId: input.actorUserId,
      actorName: input.actorName,
      actorMemberKey: input.actorMemberKey ?? null,
      action: input.action,
      targetType: input.targetType,
      targetId: input.targetId,
      targetMemberKey: input.targetMemberKey ?? null,
      summary: input.summary,
      metadataJson: input.metadata ? JSON.stringify(input.metadata) : null,
      createdAt: now,
    })
    .returning();
  return mapAuditRow(inserted);
}

export async function sqlListAuditLogs(
  memberKey?: TeamMemberKey,
  limitCount = 200,
): Promise<TeamAuditLogRecord[]> {
  const db = await getDb();
  const rows = memberKey
    ? await db
        .select()
        .from(teamAuditLogs)
        .where(
          or(
            eq(teamAuditLogs.targetMemberKey, memberKey),
            eq(teamAuditLogs.actorMemberKey, memberKey),
          ),
        )
        .orderBy(desc(teamAuditLogs.createdAt))
        .limit(limitCount)
    : await db
        .select()
        .from(teamAuditLogs)
        .orderBy(desc(teamAuditLogs.createdAt))
        .limit(limitCount);
  return rows.map(mapAuditRow);
}
