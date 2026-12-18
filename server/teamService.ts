import fs from 'node:fs';
import path from 'node:path';
import type { PublicUser } from './authStore.ts';
import { generatePrismReply, getAiEngineStatus } from './aiService.ts';
import { isCloudSqlConfigured } from '../src/db/index.ts';
import {
  TEAM_DOCS_ROOT_NAME,
  TEAM_MEMBERS,
  TEAM_SUBFOLDERS,
  TeamApprovalStatus,
  TeamAuditLogRecord,
  TeamDocumentRecord,
  TeamDocumentVersionRecord,
  TeamMemberBinding,
  TeamMemberIdentity,
  TeamMemberKey,
  TeamPromptArchiveRecord,
  TeamSubfolder,
  TeamTaskPriority,
  TeamTaskRecord,
  TeamTaskStatus,
  buildMemberFolderPath,
  ensureTeamDirectoryStructure,
  getMemberMeta,
  isValidTeamMemberKey,
  isValidTeamSubfolder,
  makeTeamId,
  redactSecretsInText,
} from './teamUtils.ts';
import {
  DocumentFilterQuery,
  PromptFilterQuery,
  fileAppendAuditLog,
  fileCreateDocument,
  fileCreatePromptArchive,
  fileCreateTask,
  fileDeleteDocument,
  fileDeleteTask,
  fileGetDocument,
  fileGetDocumentBlob,
  fileGetTask,
  fileListAuditLogs,
  fileListDocumentVersions,
  fileListDocuments,
  fileListMemberBindings,
  fileListPromptArchives,
  fileListTasks,
  fileSaveDocumentBlob,
  fileUpdateDocument,
  fileUpdateMemberBinding,
  fileUpdatePromptArchive,
  fileUpdateTask,
  syncTeamStoreFromRemote,
} from './teamDocsStore.ts';
import type * as TeamRepoModule from '../src/db/teamRepository.ts';

let teamRepoPromise: Promise<typeof TeamRepoModule> | null = null;
function getTeamRepo(): Promise<typeof TeamRepoModule> {
  if (!teamRepoPromise) {
    teamRepoPromise = import('../src/db/teamRepository.ts');
  }
  return teamRepoPromise;
}

let repoDocsSyncedOnce = false;

export async function listTeamMemberBindings(): Promise<TeamMemberBinding[]> {
  if (isCloudSqlConfigured()) {
    return (await getTeamRepo()).sqlListMemberBindings();
  }
  await syncTeamStoreFromRemote();
  return fileListMemberBindings();
}

export async function updateTeamMemberBinding(
  memberKey: TeamMemberKey,
  patch: { emails?: string[]; userIds?: string[]; updatedBy: string },
): Promise<TeamMemberBinding> {
  if (isCloudSqlConfigured()) {
    return (await getTeamRepo()).sqlUpdateMemberBinding(memberKey, patch);
  }
  await syncTeamStoreFromRemote();
  return fileUpdateMemberBinding(memberKey, patch);
}

export async function resolveTeamMemberIdentity(user: PublicUser | null): Promise<TeamMemberIdentity> {
  if (!user || user.isGuest) {
    return {
      isTeamMember: false,
      isSuperAdmin: false,
      memberKey: null,
      folderName: null,
      displayName: null,
      code: null,
      role: 'guest',
    };
  }

  const bindings = await listTeamMemberBindings();
  const normalizedEmail = (user.email || '').trim().toLowerCase();

  // Check exact UID binding first, then verified email binding
  for (const b of bindings) {
    const uidMatched = b.userIds.includes(user.id);
    const verifiedEmailMatched = Boolean(user.emailVerified && normalizedEmail && b.emails.includes(normalizedEmail));
    if (uidMatched || verifiedEmailMatched) {
      const meta = getMemberMeta(b.memberKey);
      return {
        isTeamMember: true,
        isSuperAdmin: meta.role === 'super_admin',
        memberKey: meta.key,
        folderName: meta.folderName,
        displayName: meta.displayName,
        code: meta.code,
        role: meta.role,
      };
    }
  }

  return {
    isTeamMember: false,
    isSuperAdmin: false,
    memberKey: null,
    folderName: null,
    displayName: null,
    code: null,
    role: 'unassigned',
  };
}

export function canReadDocument(identity: TeamMemberIdentity, doc: TeamDocumentRecord): boolean {
  if (!identity.isTeamMember) return false;
  if (identity.isSuperAdmin) return true;
  if (doc.memberKey === identity.memberKey) return true;
  return doc.sharedWithTeam === true;
}

export function canModifyDocument(identity: TeamMemberIdentity, doc: TeamDocumentRecord): boolean {
  if (!identity.isTeamMember) return false;
  if (identity.isSuperAdmin) return true;
  return doc.memberKey === identity.memberKey;
}

export function canAccessTask(identity: TeamMemberIdentity, task: TeamTaskRecord): boolean {
  if (!identity.isTeamMember) return false;
  if (identity.isSuperAdmin) return true;
  return task.memberKey === identity.memberKey;
}

export async function saveTeamBlob(
  storageKey: string,
  mimeType: string,
  buffer: Buffer,
): Promise<void> {
  if (isCloudSqlConfigured()) {
    await (await getTeamRepo()).sqlSaveDocumentBlob(storageKey, mimeType, buffer);
    return;
  }
  await syncTeamStoreFromRemote();
  await fileSaveDocumentBlob(storageKey, mimeType, buffer);
}

export async function getTeamBlob(
  storageKey: string,
): Promise<{ mimeType: string; buffer: Buffer } | null> {
  if (isCloudSqlConfigured()) {
    return (await getTeamRepo()).sqlGetDocumentBlob(storageKey);
  }
  await syncTeamStoreFromRemote();
  return fileGetDocumentBlob(storageKey);
}

export async function listTeamDocuments(
  filter: DocumentFilterQuery = {},
): Promise<TeamDocumentRecord[]> {
  if (isCloudSqlConfigured()) {
    return (await getTeamRepo()).sqlListDocuments(filter);
  }
  await syncTeamStoreFromRemote();
  return fileListDocuments(filter);
}

export async function getTeamDocument(docId: string): Promise<TeamDocumentRecord | null> {
  if (isCloudSqlConfigured()) {
    return (await getTeamRepo()).sqlGetDocument(docId);
  }
  await syncTeamStoreFromRemote();
  return fileGetDocument(docId);
}

export async function createTeamDocument(input: {
  id?: string;
  memberKey: TeamMemberKey;
  subfolder: TeamSubfolder;
  title: string;
  fileName?: string;
  docType?: 'markdown' | 'txt' | 'pdf' | 'docx';
  mimeType?: string;
  content: string;
  fileSize?: number;
  storageKey?: string | null;
  origin?: 'new' | 'imported';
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
  if (isCloudSqlConfigured()) {
    return (await getTeamRepo()).sqlCreateDocument(input);
  }
  await syncTeamStoreFromRemote();
  return fileCreateDocument(input);
}

export async function updateTeamDocument(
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
  if (isCloudSqlConfigured()) {
    return (await getTeamRepo()).sqlUpdateDocument(docId, patch);
  }
  await syncTeamStoreFromRemote();
  return fileUpdateDocument(docId, patch);
}

export async function deleteTeamDocument(docId: string): Promise<boolean> {
  if (isCloudSqlConfigured()) {
    return (await getTeamRepo()).sqlDeleteDocument(docId);
  }
  await syncTeamStoreFromRemote();
  return fileDeleteDocument(docId);
}

export async function listTeamDocumentVersions(
  docId: string,
): Promise<TeamDocumentVersionRecord[]> {
  if (isCloudSqlConfigured()) {
    return (await getTeamRepo()).sqlListDocumentVersions(docId);
  }
  await syncTeamStoreFromRemote();
  return fileListDocumentVersions(docId);
}

export async function listTeamTasks(memberKey?: TeamMemberKey): Promise<TeamTaskRecord[]> {
  if (isCloudSqlConfigured()) {
    return (await getTeamRepo()).sqlListTasks(memberKey);
  }
  await syncTeamStoreFromRemote();
  return fileListTasks(memberKey);
}

export async function getTeamTask(taskId: string): Promise<TeamTaskRecord | null> {
  if (isCloudSqlConfigured()) {
    return (await getTeamRepo()).sqlGetTask(taskId);
  }
  await syncTeamStoreFromRemote();
  return fileGetTask(taskId);
}

export async function createTeamTask(input: {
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
  if (isCloudSqlConfigured()) {
    return (await getTeamRepo()).sqlCreateTask(input);
  }
  await syncTeamStoreFromRemote();
  return fileCreateTask(input);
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
    implementationReportDocId?: string | null;
    completedAt?: string | null;
  },
): Promise<TeamTaskRecord | null> {
  if (isCloudSqlConfigured()) {
    return (await getTeamRepo()).sqlUpdateTask(taskId, patch);
  }
  await syncTeamStoreFromRemote();
  return fileUpdateTask(taskId, patch);
}

export async function deleteTeamTask(taskId: string): Promise<boolean> {
  if (isCloudSqlConfigured()) {
    return (await getTeamRepo()).sqlDeleteTask(taskId);
  }
  await syncTeamStoreFromRemote();
  return fileDeleteTask(taskId);
}

export async function listTeamPromptArchives(
  filter: PromptFilterQuery = {},
): Promise<TeamPromptArchiveRecord[]> {
  if (isCloudSqlConfigured()) {
    return (await getTeamRepo()).sqlListPromptArchives(filter);
  }
  await syncTeamStoreFromRemote();
  return fileListPromptArchives(filter);
}

export async function createTeamPromptArchive(
  input: Omit<TeamPromptArchiveRecord, 'id' | 'folderPath' | 'createdAt' | 'updatedAt'>,
): Promise<TeamPromptArchiveRecord> {
  if (isCloudSqlConfigured()) {
    return (await getTeamRepo()).sqlCreatePromptArchive(input);
  }
  await syncTeamStoreFromRemote();
  return fileCreatePromptArchive(input);
}

export async function updateTeamPromptArchive(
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
  if (isCloudSqlConfigured()) {
    return (await getTeamRepo()).sqlUpdatePromptArchive(promptId, patch);
  }
  await syncTeamStoreFromRemote();
  return fileUpdatePromptArchive(promptId, patch);
}

export async function appendTeamAuditLog(
  input: Omit<TeamAuditLogRecord, 'id' | 'createdAt'>,
): Promise<TeamAuditLogRecord> {
  if (isCloudSqlConfigured()) {
    return (await getTeamRepo()).sqlAppendAuditLog(input);
  }
  await syncTeamStoreFromRemote();
  return fileAppendAuditLog(input);
}

export async function listTeamAuditLogs(
  memberKey?: TeamMemberKey,
  limitCount = 200,
): Promise<TeamAuditLogRecord[]> {
  if (isCloudSqlConfigured()) {
    return (await getTeamRepo()).sqlListAuditLogs(memberKey, limitCount);
  }
  await syncTeamStoreFromRemote();
  return fileListAuditLogs(memberKey, limitCount);
}

/**
 * Automatically archives every prompt submitted through PRISM AI into the
 * authenticated team member's Prompts/ folder with secrets redacted and verbatim text intact.
 */
export async function archiveSubmittedAiPrompt(params: {
  user: PublicUser;
  rawPrompt: string;
  provider: string;
  model: string;
  projectId?: string | null;
  taskId?: string | null;
}): Promise<string | null> {
  try {
    const identity = await resolveTeamMemberIdentity(params.user);
    if (!identity.isTeamMember || !identity.memberKey) {
      return null;
    }
    const { text, redactedCount } = redactSecretsInText(params.rawPrompt);
    const archived = await createTeamPromptArchive({
      memberKey: identity.memberKey,
      userId: params.user.id,
      userName: `${identity.displayName || params.user.name} (${params.user.email})`,
      promptText: text,
      secretsRedactedCount: redactedCount,
      projectId: params.projectId ?? null,
      taskId: params.taskId ?? null,
      provider: params.provider,
      model: params.model,
      executionStatus: 'Processing',
      origin: 'new',
      conversationId: null,
      assistantMessageId: null,
      responseExcerpt: null,
      errorMessage: null,
      durationMs: null,
      tokensUsed: null,
      switchedFromModel: null,
    });
    return archived.id;
  } catch (err) {
    console.warn('Prompt archive creation skipped due to storage error:', err);
    return null;
  }
}

export async function finalizeArchivedAiPrompt(
  promptArchiveId: string | null,
  patch: {
    executionStatus: 'Completed' | 'Failed' | 'Cancelled';
    provider?: string;
    model?: string;
    conversationId?: string | null;
    assistantMessageId?: string | null;
    responseText?: string | null;
    errorMessage?: string | null;
    durationMs?: number | null;
    tokensUsed?: number | null;
    switchedFromModel?: string | null;
  },
): Promise<void> {
  if (!promptArchiveId) return;
  try {
    const cleanExcerpt = patch.responseText
      ? redactSecretsInText(patch.responseText).text.slice(0, 800)
      : null;
    await updateTeamPromptArchive(promptArchiveId, {
      executionStatus: patch.executionStatus,
      ...(patch.provider ? { provider: patch.provider } : {}),
      ...(patch.model ? { model: patch.model } : {}),
      conversationId: patch.conversationId ?? null,
      assistantMessageId: patch.assistantMessageId ?? null,
      responseExcerpt: cleanExcerpt,
      errorMessage: patch.errorMessage ? patch.errorMessage.slice(0, 400) : null,
      durationMs: typeof patch.durationMs === 'number' ? Math.round(patch.durationMs) : null,
      tokensUsed: typeof patch.tokensUsed === 'number' ? Math.max(0, Math.round(patch.tokensUsed)) : null,
      ...(patch.switchedFromModel !== undefined ? { switchedFromModel: patch.switchedFromModel } : {}),
    });
  } catch (err) {
    console.warn('Prompt archive status update failed:', err);
  }
}

/**
 * Generates an Implementation Report clearly labeled "AI-Generated - Awaiting Verification"
 * inside the task owner's Implementation_Reports/ folder when a task is marked Completed.
 */
export async function generateTaskImplementationReport(params: {
  task: TeamTaskRecord;
  actorUserId: string;
  actorName: string;
}): Promise<TeamDocumentRecord> {
  const { task } = params;
  const memberMeta = getMemberMeta(task.memberKey);
  const [linkedPrompts, allDocs] = await Promise.all([
    listTeamPromptArchives({ memberKey: task.memberKey, taskId: task.id }),
    listTeamDocuments({ memberKey: task.memberKey }),
  ]);
  const linkedDocs = allDocs.filter(
    (d) => task.linkedDocIds.includes(d.id) || d.linkedTaskId === task.id,
  );

  const label = 'AI-Generated - Awaiting Verification';
  const contextLines = [
    `Member: ${memberMeta.displayName} (${memberMeta.code})`,
    `Task ID: ${task.id}`,
    `Task Title: ${task.title}`,
    `Task Description: ${task.description || 'No extra description provided.'}`,
    `Priority: ${task.priority}`,
    `Linked PR URL: ${task.linkedPrUrl || 'None linked'}`,
    `Linked Documents (${linkedDocs.length}): ${linkedDocs.map((d) => `${d.title} (${d.folderPath})`).join(', ') || 'None'}`,
    `Archived Prompts Linked to Task (${linkedPrompts.length}):`,
    ...linkedPrompts
      .slice(0, 10)
      .map(
        (p, idx) =>
          `${idx + 1}. [${p.executionStatus} · ${p.model}] ${p.promptText.slice(0, 260).replace(/\s+/g, ' ')}`,
      ),
  ].join('\n');

  let reportBody = '';
  const aiStatus = getAiEngineStatus();
  if (aiStatus.configured) {
    try {
      const reply = await generatePrismReply({
        prompt: `Draft a concise, factual Markdown Implementation Report for a completed engineering task based STRICTLY on the verified task record below. Never invent files, tests, commits, or metrics not present in the context. Include sections: Summary, Linked Work & Prompts, Verification Checklist (for Super Admin Priyatham review), and Pending Items.\n\n${contextLines}`,
        mode: 'analyze',
        speed: 'fast',
        history: [],
        attachments: [],
        projectContext: null,
        requestId: makeTeamId('rpt'),
        endpoint: '/api/team/tasks',
      });
      reportBody = reply.text;
    } catch {
      reportBody = '';
    }
  }

  if (!reportBody) {
    reportBody = [
      `## Implementation Summary`,
      `Task **${task.title}** was marked completed by ${params.actorName} on ${new Date().toISOString()}.`,
      '',
      `## Task Details`,
      `- **Assignee:** ${memberMeta.displayName} (${memberMeta.code})`,
      `- **Priority:** ${task.priority}`,
      `- **Pull Request:** ${task.linkedPrUrl || 'None attached'}`,
      `- **Description:** ${task.description || 'No additional description recorded.'}`,
      '',
      `## Linked Documentation (${linkedDocs.length})`,
      linkedDocs.length > 0
        ? linkedDocs.map((d) => `- ${d.title} (\`${d.folderPath}/${d.fileName}\`)`).join('\n')
        : '- No linked documents attached.',
      '',
      `## Linked Prompt Activity (${linkedPrompts.length})`,
      linkedPrompts.length > 0
        ? linkedPrompts
            .slice(0, 10)
            .map(
              (p) =>
                `- [${p.executionStatus} · ${p.model}] ${p.promptText.slice(0, 200).replace(/\s+/g, ' ')}`,
            )
            .join('\n')
        : '- No prompts linked directly to this task ID.',
      '',
      `## Verification Checklist (Priyatham Review)`,
      `- [ ] Confirm implementation matches linked Pull Request / code changes`,
      `- [ ] Verify automated build/tests pass`,
      `- [ ] Approve Implementation Report`,
    ].join('\n');
  }

  const fullMarkdown = `> **Status Label:** \`${label}\`\n\n# Implementation Report: ${task.title}\n\n${reportBody}`;

  const doc = await createTeamDocument({
    memberKey: task.memberKey,
    subfolder: 'Implementation_Reports',
    title: `Implementation Report — ${task.title}`.slice(0, 160),
    fileName: `impl-${task.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40) || task.id}.md`,
    docType: 'markdown',
    mimeType: 'text/markdown; charset=utf-8',
    content: fullMarkdown,
    origin: 'new',
    sharedWithTeam: false,
    approvalStatus: 'pending_review',
    linkedProjectId: task.projectId,
    linkedTaskId: task.id,
    linkedPrUrl: task.linkedPrUrl,
    aiGeneratedLabel: label,
    actorUserId: params.actorUserId,
    actorName: params.actorName,
    changeSummary: `Auto-generated upon task completion (${label})`,
  });

  await updateTeamTask(task.id, { implementationReportDocId: doc.id });
  await appendTeamAuditLog({
    actorUserId: params.actorUserId,
    actorName: params.actorName,
    actorMemberKey: task.memberKey,
    action: 'implementation_report_generated',
    targetType: 'document',
    targetId: doc.id,
    targetMemberKey: task.memberKey,
    summary: `Generated "${label}" report for completed task "${task.title}"`,
    metadata: { taskId: task.id },
  });

  return doc;
}

/**
 * Indexes ONLY real existing markdown documentation files from this repository
 * (clearly tagged origin: 'imported') into their matching member folders.
 * Never fabricates prompt history or progress reports.
 */
export async function syncVerifiedRepoDocsIfNeeded(): Promise<void> {
  if (repoDocsSyncedOnce) return;
  repoDocsSyncedOnce = true;

  ensureTeamDirectoryStructure();

  const repoRoot = path.resolve(process.cwd());
  const candidates: Array<{
    id: string;
    relPath: string;
    memberKey: TeamMemberKey;
    subfolder: TeamSubfolder;
    title: string;
  }> = [
    {
      id: 'imp_repo_team_partition',
      relPath: 'docs/TEAM_PARTITION.md',
      memberKey: 'priyatham',
      subfolder: 'Documentation',
      title: 'Team Partition & Module Ownership (Imported)',
    },
    {
      id: 'imp_repo_project_arch',
      relPath: 'docs/PROJECT_ARCHITECTURE.md',
      memberKey: 'priyatham',
      subfolder: 'Documentation',
      title: 'Project Architecture (Imported)',
    },
    {
      id: 'imp_repo_db_plan',
      relPath: 'docs/DATABASE_PLAN.md',
      memberKey: 'priyatham',
      subfolder: 'Documentation',
      title: 'Database Plan (Imported)',
    },
    {
      id: 'imp_repo_api_contracts',
      relPath: 'docs/API_CONTRACTS.md',
      memberKey: 'priyatham',
      subfolder: 'Documentation',
      title: 'API Contracts (Imported)',
    },
    {
      id: 'imp_repo_deployment',
      relPath: 'docs/DEPLOYMENT_PLAN.md',
      memberKey: 'priyatham',
      subfolder: 'Documentation',
      title: 'Deployment Plan (Imported)',
    },
    {
      id: 'imp_repo_auth_integration',
      relPath: 'docs/AUTH_INTEGRATION.md',
      memberKey: 'sujith',
      subfolder: 'Documentation',
      title: 'Auth Integration Architecture (Imported)',
    },
    {
      id: 'imp_repo_testing_plan',
      relPath: 'docs/TESTING_PLAN.md',
      memberKey: 'vikas',
      subfolder: 'Documentation',
      title: 'Testing Plan (Imported)',
    },
    {
      id: 'imp_repo_ai_reliability_report',
      relPath: 'PRISM_AI_AI_RELIABILITY_REPORT.md',
      memberKey: 'priyatham',
      subfolder: 'Implementation_Reports',
      title: 'PRISM AI Reliability & Code Analysis Report (Imported)',
    },
    {
      id: 'imp_repo_auth_fix_report',
      relPath: 'PRODUCTION_AUTH_FIX_REPORT.md',
      memberKey: 'priyatham',
      subfolder: 'Implementation_Reports',
      title: 'Production Auth Fix Report (Imported)',
    },
  ];

  try {
    const existingDocs = await listTeamDocuments({ origin: 'imported' });
    const existingIds = new Set(existingDocs.map((d) => d.id));

    for (const item of candidates) {
      if (existingIds.has(item.id)) continue;
      const absPath = path.resolve(repoRoot, item.relPath);
      if (!absPath.startsWith(repoRoot + path.sep) || !fs.existsSync(absPath)) continue;
      const rawContent = fs.readFileSync(absPath, 'utf8');
      if (!rawContent.trim()) continue;
      await createTeamDocument({
        id: item.id,
        memberKey: item.memberKey,
        subfolder: item.subfolder,
        title: item.title,
        fileName: path.basename(item.relPath),
        docType: 'markdown',
        mimeType: 'text/markdown; charset=utf-8',
        content: rawContent,
        origin: 'imported',
        sharedWithTeam: true,
        approvalStatus: 'approved',
        actorUserId: 'system_repo_import',
        actorName: 'Verified Repo Sync (Imported)',
        changeSummary: `Imported existing repository document ${item.relPath}`,
      });
    }
  } catch (err) {
    console.warn('Verified repo doc import skipped:', err);
  }
}

export function getCanonicalFolderTreeSummary(
  identity: TeamMemberIdentity,
  docs: TeamDocumentRecord[],
  prompts: TeamPromptArchiveRecord[],
) {
  const membersToInclude = identity.isSuperAdmin
    ? TEAM_MEMBERS
    : TEAM_MEMBERS.filter((m) => m.key === identity.memberKey);

  return {
    rootFolder: TEAM_DOCS_ROOT_NAME,
    members: membersToInclude.map((meta) => {
      const memberDocs = docs.filter((d) => d.memberKey === meta.key);
      const memberPrompts = prompts.filter((p) => p.memberKey === meta.key);
      return {
        memberKey: meta.key,
        folderName: meta.folderName,
        displayName: meta.displayName,
        code: meta.code,
        role: meta.role,
        scopeSummary: meta.scopeSummary,
        subfolders: TEAM_SUBFOLDERS.map((sub) => {
          const count =
            sub === 'Prompts'
              ? memberPrompts.length + memberDocs.filter((d) => d.subfolder === 'Prompts').length
              : memberDocs.filter((d) => d.subfolder === sub).length;
          return {
            name: sub,
            path: buildMemberFolderPath(meta.key, sub),
            itemCount: count,
          };
        }),
      };
    }),
  };
}
