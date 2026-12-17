import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { unzipSync } from 'fflate';

export type TeamMemberKey = 'priyatham' | 'sujith' | 'avinash' | 'vikas';
export type TeamMemberRole = 'super_admin' | 'member';
export type TeamSubfolder =
  | 'Documentation'
  | 'Prompts'
  | 'Tasks'
  | 'Progress_Reports'
  | 'Implementation_Reports'
  | 'Submissions'
  | 'Meeting_Notes';

export type TeamDocType = 'markdown' | 'txt' | 'pdf' | 'docx';
export type TeamDocOrigin = 'new' | 'imported';
export type TeamApprovalStatus = 'draft' | 'pending_review' | 'approved' | 'changes_requested';
export type TeamTaskStatus = 'todo' | 'in_progress' | 'completed';
export type TeamTaskPriority = 'low' | 'medium' | 'high';
export type PromptExecutionStatus =
  | 'Submitted'
  | 'Processing'
  | 'Completed'
  | 'Failed'
  | 'Cancelled';

export interface TeamMemberMeta {
  key: TeamMemberKey;
  folderName: 'Priyatham' | 'Sujith' | 'Avinash' | 'Vikas';
  displayName: string;
  code: 'P4' | 'P1' | 'P2' | 'P3';
  role: TeamMemberRole;
  scopeSummary: string;
}

export const TEAM_MEMBERS: readonly TeamMemberMeta[] = [
  {
    key: 'priyatham',
    folderName: 'Priyatham',
    displayName: 'Priyatham',
    code: 'P4',
    role: 'super_admin',
    scopeSummary: 'Super Admin · Architecture, Backend, Database, Security & Final Approvals',
  },
  {
    key: 'sujith',
    folderName: 'Sujith',
    displayName: 'Sujith',
    code: 'P1',
    role: 'member',
    scopeSummary: 'Person 1 (P1) · Intro Experience & Authentication Frontend',
  },
  {
    key: 'avinash',
    folderName: 'Avinash',
    displayName: 'Avinash',
    code: 'P2',
    role: 'member',
    scopeSummary: 'Person 2 (P2) · Main Frontend & Application Interface',
  },
  {
    key: 'vikas',
    folderName: 'Vikas',
    displayName: 'Vikas',
    code: 'P3',
    role: 'member',
    scopeSummary: 'Person 3 (P3) · AI Engine, Code Tools & Backend Processing',
  },
] as const;

export const TEAM_SUBFOLDERS: readonly TeamSubfolder[] = [
  'Documentation',
  'Prompts',
  'Tasks',
  'Progress_Reports',
  'Implementation_Reports',
  'Submissions',
  'Meeting_Notes',
] as const;

export const TEAM_DOCS_ROOT_NAME = 'PRISM_AI_TEAM_DOCUMENTATION';
export const MAX_UPLOAD_BYTES = 4 * 1024 * 1024; // 4 MB limit for PDF/DOCX/MD/TXT uploads

export interface TeamMemberBinding {
  memberKey: TeamMemberKey;
  displayName: string;
  code: string;
  role: TeamMemberRole;
  emails: string[];
  userIds: string[];
  updatedBy: string | null;
  updatedAt: string;
}

export interface TeamDocumentRecord {
  id: string;
  memberKey: TeamMemberKey;
  folderPath: string;
  subfolder: TeamSubfolder;
  title: string;
  fileName: string;
  docType: TeamDocType;
  mimeType: string;
  content: string;
  fileSize: number;
  storageKey: string | null;
  origin: TeamDocOrigin;
  sharedWithTeam: boolean;
  approvalStatus: TeamApprovalStatus;
  linkedProjectId: string | null;
  linkedTaskId: string | null;
  linkedPrUrl: string | null;
  aiGeneratedLabel: string | null;
  createdByUserId: string;
  createdByName: string;
  updatedByUserId: string;
  updatedByName: string;
  reviewedByName: string | null;
  reviewComment: string | null;
  reviewedAt: string | null;
  versionCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface TeamDocumentVersionRecord {
  id: string;
  documentId: string;
  versionNumber: number;
  title: string;
  content: string;
  editedByUserId: string;
  editedByName: string;
  changeSummary: string;
  createdAt: string;
}

export interface TeamTaskRecord {
  id: string;
  memberKey: TeamMemberKey;
  title: string;
  description: string;
  status: TeamTaskStatus;
  priority: TeamTaskPriority;
  projectId: string | null;
  linkedDocIds: string[];
  linkedPrUrl: string | null;
  implementationReportDocId: string | null;
  createdByUserId: string;
  createdByName: string;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

export interface TeamPromptArchiveRecord {
  id: string;
  memberKey: TeamMemberKey;
  userId: string;
  userName: string;
  folderPath: string;
  promptText: string;
  secretsRedactedCount: number;
  projectId: string | null;
  taskId: string | null;
  provider: string;
  model: string;
  executionStatus: PromptExecutionStatus;
  origin: TeamDocOrigin;
  conversationId: string | null;
  assistantMessageId: string | null;
  responseExcerpt: string | null;
  errorMessage: string | null;
  durationMs: number | null;
  tokensUsed: number | null;
  switchedFromModel: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface TeamAuditLogRecord {
  id: string;
  actorUserId: string;
  actorName: string;
  actorMemberKey: TeamMemberKey | null;
  action: string;
  targetType:
    | 'document'
    | 'prompt'
    | 'task'
    | 'member_binding'
    | 'folder'
    | 'groq_settings'
    | 'provider'
    | 'prompt_audit';
  targetId: string;
  targetMemberKey: TeamMemberKey | null;
  summary: string;
  metadata?: Record<string, unknown>;
  createdAt: string;
}

export interface TeamMemberIdentity {
  isTeamMember: boolean;
  isSuperAdmin: boolean;
  memberKey: TeamMemberKey | null;
  folderName: string | null;
  displayName: string | null;
  code: string | null;
  role: TeamMemberRole | 'guest' | 'unassigned';
}

export function isValidTeamMemberKey(value: unknown): value is TeamMemberKey {
  return value === 'priyatham' || value === 'sujith' || value === 'avinash' || value === 'vikas';
}

export function isValidTeamSubfolder(value: unknown): value is TeamSubfolder {
  return typeof value === 'string' && (TEAM_SUBFOLDERS as readonly string[]).includes(value);
}

export function getMemberMeta(key: TeamMemberKey): TeamMemberMeta {
  return TEAM_MEMBERS.find((m) => m.key === key) || TEAM_MEMBERS[0];
}

export function buildMemberFolderPath(memberKey: TeamMemberKey, subfolder: TeamSubfolder): string {
  const meta = getMemberMeta(memberKey);
  return `${TEAM_DOCS_ROOT_NAME}/${meta.folderName}/${subfolder}`;
}

export function makeTeamId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${crypto.randomBytes(6).toString('hex')}`;
}

export function sanitizeFileName(rawName: string, fallback = 'document.md'): string {
  const base = path.basename(rawName || fallback).replace(/[^a-zA-Z0-9._-]+/g, '_');
  const trimmed = base.replace(/^_+|_+$/g, '').slice(0, 120);
  return trimmed || fallback;
}

export function sanitizePrUrl(rawUrl: unknown): string | null {
  if (typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    if (!parsed.hostname.includes('.')) return null;
    return parsed.toString().slice(0, 400);
  } catch {
    return null;
  }
}

/**
 * Redacts API keys, tokens, passwords, and private credentials from prompts
 * while preserving exact non-secret user prompt wording verbatim.
 */
export function redactSecretsInText(input: string): { text: string; redactedCount: number } {
  let redactedCount = 0;
  let text = input;

  const applyReplace = (regex: RegExp, replacement: string | ((...args: string[]) => string)) => {
    text = text.replace(regex, (...args) => {
      redactedCount += 1;
      if (typeof replacement === 'function') {
        return replacement(...(args as string[]));
      }
      return replacement;
    });
  };

  // Private key PEM blocks
  applyReplace(
    /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
    '[REDACTED_PRIVATE_KEY]',
  );

  // Google / Gemini API keys (AIza...)
  applyReplace(/\bAIza[0-9A-Za-z\-_]{20,}\b/g, '[REDACTED_GOOGLE_API_KEY]');

  // AWS Access Key IDs
  applyReplace(/\bAKIA[0-9A-Z]{16}\b/g, '[REDACTED_AWS_KEY]');

  // GitHub tokens
  applyReplace(/\b(?:ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]{16,}\b/g, '[REDACTED_GITHUB_TOKEN]');

  // Groq / OpenAI / OpenRouter / Slack API keys
  applyReplace(
    /\b(?:sk-(?:proj-|live-|test-|or-v1-)?[A-Za-z0-9\-_]{16,}|gsk_[A-Za-z0-9]{16,}|xox[baprs]-[A-Za-z0-9-]{12,})\b/g,
    '[REDACTED_API_KEY]',
  );

  // Bearer tokens
  applyReplace(/\bBearer\s+[A-Za-z0-9\-._~+/]{12,}=*/gi, 'Bearer [REDACTED_TOKEN]');

  // Connection strings with embedded passwords
  applyReplace(
    /\b(postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|rediss):\/\/([^:\s/]+):([^@\s]+)@/gi,
    (_m, proto) => `${proto}://[REDACTED_CREDENTIALS]@`,
  );

  // Key=value / JSON-like secret assignments
  applyReplace(
    /\b(password|passwd|pwd|secret|api[_-]?key|access[_-]?token|auth[_-]?secret|client[_-]?secret|private[_-]?key)\b(\s*[:=]\s*)(['"]?)([^\s'",;}{)\]]{6,})\3/gi,
    (_m, keyName, sep, quote) => `${keyName}${sep}${quote}[REDACTED]${quote}`,
  );

  return { text, redactedCount };
}

export function getTeamFilesystemBaseDir(): string {
  const isVercel = process.env['VERCEL'] === '1' || Boolean(process.env['VERCEL_ENV']);
  return isVercel
    ? path.join('/tmp/prism-ai-data', TEAM_DOCS_ROOT_NAME)
    : path.resolve(process.cwd(), TEAM_DOCS_ROOT_NAME);
}

export function getTeamBlobDir(): string {
  const isVercel = process.env['VERCEL'] === '1' || Boolean(process.env['VERCEL_ENV']);
  return isVercel
    ? '/tmp/prism-ai-data/team-blobs'
    : path.resolve(process.cwd(), '.data', 'prism-team-blobs');
}

/**
 * Ensures the canonical PRISM_AI_TEAM_DOCUMENTATION/ folder hierarchy
 * (4 member folders × 7 subfolders = 28 folders) exists on disk when writable.
 */
export function ensureTeamDirectoryStructure(): string {
  const rootDir = getTeamFilesystemBaseDir();
  try {
    if (!fs.existsSync(rootDir)) {
      fs.mkdirSync(rootDir, { recursive: true, mode: 0o750 });
    }
    for (const member of TEAM_MEMBERS) {
      const memberDir = path.resolve(rootDir, member.folderName);
      if (!memberDir.startsWith(rootDir + path.sep)) continue;
      if (!fs.existsSync(memberDir)) {
        fs.mkdirSync(memberDir, { recursive: true, mode: 0o750 });
      }
      for (const sub of TEAM_SUBFOLDERS) {
        const subDir = path.resolve(memberDir, sub);
        if (!subDir.startsWith(memberDir + path.sep)) continue;
        if (!fs.existsSync(subDir)) {
          fs.mkdirSync(subDir, { recursive: true, mode: 0o750 });
        }
      }
    }
  } catch {
    // Non-fatal in read-only environments
  }
  return rootDir;
}

export function mirrorDocumentToDisk(
  memberKey: TeamMemberKey,
  subfolder: TeamSubfolder,
  fileName: string,
  data: Buffer | string,
): void {
  try {
    const rootDir = ensureTeamDirectoryStructure();
    const meta = getMemberMeta(memberKey);
    const targetDir = path.resolve(rootDir, meta.folderName, subfolder);
    if (!targetDir.startsWith(rootDir + path.sep)) return;
    const safeFile = sanitizeFileName(fileName);
    const targetPath = path.resolve(targetDir, safeFile);
    if (!targetPath.startsWith(targetDir + path.sep)) return;
    fs.writeFileSync(targetPath, data, { mode: 0o640 });
  } catch {
    // Keep serving cleanly when disk is ephemeral/read-only
  }
}

export function mirrorPromptArchiveToDisk(record: TeamPromptArchiveRecord): void {
  const safeExcerpt = record.responseExcerpt ? redactSecretsInText(record.responseExcerpt).text : '';
  const md = [
    `# Prompt Archive: ${record.id}`,
    '',
    `- **Member:** ${record.userName}`,
    `- **Folder:** \`${record.folderPath}\``,
    `- **Timestamp:** ${record.createdAt}`,
    `- **Provider / Model:** ${record.provider} · \`${record.model}\``,
    ...(record.switchedFromModel
      ? [`- **Fallback Switched From:** \`${record.switchedFromModel}\``]
      : []),
    `- **Status:** ${record.executionStatus}`,
    `- **Project ID:** ${record.projectId || 'None'}`,
    `- **Task ID:** ${record.taskId || 'None'}`,
    `- **Duration:** ${record.durationMs != null ? `${record.durationMs}ms` : 'N/A'}`,
    `- **Tokens Used:** ${record.tokensUsed != null ? record.tokensUsed : 'N/A'}`,
    `- **Origin:** ${record.origin}`,
    '',
    '## Submitted Prompt',
    '',
    record.promptText,
    '',
    ...(safeExcerpt ? ['## Response Reference', '', safeExcerpt, ''] : []),
    ...(record.errorMessage ? ['## Error', '', record.errorMessage, ''] : []),
  ].join('\n');

  mirrorDocumentToDisk(record.memberKey, 'Prompts', `${record.id}.md`, md);
}

export function detectAllowedDocType(
  fileName: string,
  buffer: Buffer,
): { docType: TeamDocType; mimeType: string } | null {
  const ext = path.extname(fileName).toLowerCase();
  if (ext === '.pdf') {
    // Verify %PDF header magic bytes
    if (buffer.subarray(0, 4).toString('ascii') !== '%PDF') {
      return null;
    }
    return { docType: 'pdf', mimeType: 'application/pdf' };
  }
  if (ext === '.docx') {
    // Verify PK zip magic bytes
    if (buffer.length < 4 || buffer[0] !== 0x50 || buffer[1] !== 0x4b) {
      return null;
    }
    return {
      docType: 'docx',
      mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    };
  }
  if (ext === '.md' || ext === '.markdown') {
    return { docType: 'markdown', mimeType: 'text/markdown; charset=utf-8' };
  }
  if (ext === '.txt') {
    return { docType: 'txt', mimeType: 'text/plain; charset=utf-8' };
  }
  return null;
}

export function extractPreviewTextFromUpload(docType: TeamDocType, buffer: Buffer): string {
  if (docType === 'markdown' || docType === 'txt') {
    return buffer.toString('utf8').slice(0, 100_000);
  }
  if (docType === 'docx') {
    try {
      const files = unzipSync(new Uint8Array(buffer));
      const docXml = files['word/document.xml'];
      if (docXml) {
        const xml = Buffer.from(docXml).toString('utf8');
        const extracted = xml
          .replace(/<\/w:p>/g, '\n')
          .replace(/<[^>]+>/g, '')
          .replace(/&amp;/g, '&')
          .replace(/&lt;/g, '<')
          .replace(/&gt;/g, '>')
          .replace(/&quot;/g, '"')
          .replace(/\n{3,}/g, '\n\n')
          .trim();
        if (extracted) return extracted.slice(0, 100_000);
      }
    } catch {
      // Fall back to summary note if DOCX XML extraction fails
    }
    return 'Binary DOCX document uploaded. Use Download to inspect formatted document.';
  }
  return 'PDF document uploaded. Use Download to inspect original PDF.';
}
