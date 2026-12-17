import fs from 'node:fs';
import path from 'node:path';
import type {
  HumanDecisionStatus,
  ImportedFileEntry,
  ImportedWorkspaceDetail,
  ImportedWorkspaceSummary,
  PublishedPrCommentRecord,
  ReviewFinding,
  ReviewReport,
  WorkspaceDiffSummary,
  WorkspaceFileDiffEntry,
  WorkspaceFileMutationOp,
} from '../src/types/contracts.ts';
import {
  IMPORT_LIMITS,
  ImportValidationError,
  checkFileExclusionReason,
  detectLanguageFromPath,
  sanitizeArchivePath,
} from './zipImportService.ts';

interface PersistedImportsDb {
  imports: ImportedWorkspaceDetail[];
  reviews: ReviewReport[];
}

interface GlobalImportStore {
  importsById: Map<string, ImportedWorkspaceDetail>;
  reviewsById: Map<string, ReviewReport>;
  initialized: boolean;
  initPromise: Promise<void> | null;
}

declare global {
  var __prismImportStore: GlobalImportStore | undefined;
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

function getLocalDbPath(): string {
  const baseDir = process.env['VERCEL'] ? '/tmp/prism-ai-data' : path.resolve(process.cwd(), '.data');
  return path.join(baseDir, 'prism-imports-db.json');
}

const KV_KEY = 'prism:imports:v1';

async function kvGet<T>(): Promise<T | null> {
  const kv = getKvConfig();
  if (!kv) return null;
  try {
    const res = await fetch(`${kv.url}/get/${encodeURIComponent(KV_KEY)}`, {
      headers: { Authorization: `Bearer ${kv.token}` },
      cache: 'no-store',
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { result?: string | null };
    if (!data.result) return null;
    return JSON.parse(data.result) as T;
  } catch {
    return null;
  }
}

async function kvSet(value: unknown): Promise<void> {
  const kv = getKvConfig();
  if (!kv) return;
  try {
    await fetch(`${kv.url}/set/${encodeURIComponent(KV_KEY)}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${kv.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(JSON.stringify(value)),
    });
  } catch {
    // Non-fatal persistence fallback
  }
}

function getStore(): GlobalImportStore {
  if (!globalThis.__prismImportStore) {
    globalThis.__prismImportStore = {
      importsById: new Map(),
      reviewsById: new Map(),
      initialized: false,
      initPromise: null,
    };
  }
  return globalThis.__prismImportStore;
}

async function ensureInitialized(): Promise<GlobalImportStore> {
  const store = getStore();
  if (store.initialized) return store;
  if (store.initPromise) {
    await store.initPromise;
    return store;
  }

  store.initPromise = (async () => {
    let loaded = await kvGet<PersistedImportsDb>();
    if (!loaded) {
      try {
        const dbPath = getLocalDbPath();
        if (fs.existsSync(dbPath)) {
          loaded = JSON.parse(fs.readFileSync(dbPath, 'utf8')) as PersistedImportsDb;
        }
      } catch {
        loaded = null;
      }
    }

    if (loaded) {
      for (const imp of loaded.imports || []) {
        store.importsById.set(imp.id, imp);
      }
      for (const rev of loaded.reviews || []) {
        store.reviewsById.set(rev.id, rev);
      }
    }
    store.initialized = true;
  })();

  await store.initPromise;
  return store;
}

async function persistStore(store: GlobalImportStore): Promise<void> {
  // Keep latest 40 imports & 60 reviews to preserve compact serverless payloads
  const imports = Array.from(store.importsById.values())
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, 40);
  const reviews = Array.from(store.reviewsById.values())
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, 60);

  const payload: PersistedImportsDb = { imports, reviews };
  await kvSet(payload);

  try {
    const dbPath = getLocalDbPath();
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    fs.writeFileSync(dbPath, JSON.stringify(payload, null, 2), 'utf8');
  } catch {
    // Ignore read-only FS errors in serverless environments
  }
}

export function toImportSummary(detail: ImportedWorkspaceDetail): ImportedWorkspaceSummary {
  const { files: _files, rawDiff: _rawDiff, baselineFiles: _baseline, ...summary } = detail;
  return summary;
}

function buildBaselineSnapshot(files: ImportedFileEntry[]): Record<string, string> {
  const baseline: Record<string, string> = {};
  for (const f of files) {
    baseline[f.path] = f.content;
  }
  return baseline;
}

export async function saveImportedWorkspace(
  detail: ImportedWorkspaceDetail,
): Promise<ImportedWorkspaceDetail> {
  const store = await ensureInitialized();
  const normalized: ImportedWorkspaceDetail = {
    ...detail,
    baselineFiles: detail.baselineFiles ?? buildBaselineSnapshot(detail.files),
  };
  store.importsById.set(normalized.id, normalized);
  await persistStore(store);
  return normalized;
}

export function createSimpleUnifiedDiff(
  filePath: string,
  oldText: string,
  newText: string,
): { additions: number; deletions: number; patch: string } {
  const oldLines = oldText.length === 0 ? [] : oldText.split(/\r?\n/);
  const newLines = newText.length === 0 ? [] : newText.split(/\r?\n/);

  let prefix = 0;
  while (
    prefix < oldLines.length &&
    prefix < newLines.length &&
    oldLines[prefix] === newLines[prefix]
  ) {
    prefix += 1;
  }

  let suffix = 0;
  while (
    oldLines.length - 1 - suffix >= prefix &&
    newLines.length - 1 - suffix >= prefix &&
    oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  const removedSlice = oldLines.slice(prefix, oldLines.length - suffix);
  const addedSlice = newLines.slice(prefix, newLines.length - suffix);
  const contextBefore = oldLines.slice(Math.max(0, prefix - 2), prefix);
  const contextAfter = oldLines.slice(
    oldLines.length - suffix,
    Math.min(oldLines.length, oldLines.length - suffix + 2),
  );

  const oldStart = Math.max(1, prefix - contextBefore.length + 1);
  const newStart = oldStart;
  const oldCount = contextBefore.length + removedSlice.length + contextAfter.length;
  const newCount = contextBefore.length + addedSlice.length + contextAfter.length;

  const hunkLines = [
    `--- a/${filePath}`,
    `+++ b/${filePath}`,
    `@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`,
    ...contextBefore.map((l) => ` ${l}`),
    ...removedSlice.map((l) => `-${l}`),
    ...addedSlice.map((l) => `+${l}`),
    ...contextAfter.map((l) => ` ${l}`),
  ];

  return {
    additions: addedSlice.length,
    deletions: removedSlice.length,
    patch: hunkLines.slice(0, 120).join('\n'),
  };
}

export function computeWorkspaceDiff(detail: ImportedWorkspaceDetail): WorkspaceDiffSummary {
  const baseline = detail.baselineFiles ?? {};
  const currentByPath = new Map(detail.files.map((f) => [f.path, f]));
  const allPaths = Array.from(
    new Set([...Object.keys(baseline), ...detail.files.map((f) => f.path)]),
  ).sort();

  const changedFiles: WorkspaceFileDiffEntry[] = [];
  let totalAdditions = 0;
  let totalDeletions = 0;

  for (const p of allPaths) {
    const oldContent = baseline[p];
    const current = currentByPath.get(p);

    if (oldContent === undefined && current) {
      const diff = createSimpleUnifiedDiff(p, '', current.content);
      totalAdditions += diff.additions;
      changedFiles.push({
        path: p,
        status: 'added',
        additions: diff.additions,
        deletions: 0,
        patch: diff.patch,
      });
    } else if (oldContent !== undefined && !current) {
      const diff = createSimpleUnifiedDiff(p, oldContent, '');
      totalDeletions += diff.deletions;
      changedFiles.push({
        path: p,
        status: 'deleted',
        additions: 0,
        deletions: diff.deletions,
        patch: diff.patch,
      });
    } else if (oldContent !== undefined && current && oldContent !== current.content) {
      const diff = createSimpleUnifiedDiff(p, oldContent, current.content);
      totalAdditions += diff.additions;
      totalDeletions += diff.deletions;
      changedFiles.push({
        path: p,
        status: 'modified',
        additions: diff.additions,
        deletions: diff.deletions,
        patch: diff.patch,
      });
    }
  }

  return {
    importId: detail.id,
    label: detail.label,
    repoFullName: detail.repoFullName,
    branch: detail.branch,
    commitSha: detail.commitSha,
    changedFiles,
    totalAdditions,
    totalDeletions,
  };
}

export async function updateImportedWorkspaceFiles(params: {
  userId: string;
  importId: string;
  ops: WorkspaceFileMutationOp[];
  nextBranch?: string;
  nextCommitSha?: string;
  rebaseBaseline?: boolean;
}): Promise<ImportedWorkspaceDetail | null> {
  const store = await ensureInitialized();
  const existing = store.importsById.get(params.importId);
  if (!existing || existing.userId !== params.userId) return null;

  const baseline = existing.baselineFiles ?? buildBaselineSnapshot(existing.files);
  const fileMap = new Map(existing.files.map((f) => [f.path, { ...f }]));

  for (const op of params.ops) {
    const clean = sanitizeArchivePath(op.path);
    if (!clean.ok) {
      throw new ImportValidationError(clean.reason);
    }
    const exclusion = checkFileExclusionReason(clean.path);
    if (exclusion && op.action !== 'delete') {
      throw new ImportValidationError(exclusion);
    }

    if (op.action === 'delete') {
      fileMap.delete(clean.path);
      continue;
    }

    if (op.action === 'reset') {
      const orig = baseline[clean.path];
      if (orig === undefined) {
        fileMap.delete(clean.path);
      } else {
        fileMap.set(clean.path, {
          path: clean.path,
          language: detectLanguageFromPath(clean.path),
          size: Buffer.byteLength(orig, 'utf8'),
          lines: orig.split(/\r?\n/).length,
          status: 'unchanged',
          content: orig,
        });
      }
      continue;
    }

    const content = typeof op.content === 'string' ? op.content : '';
    const size = Buffer.byteLength(content, 'utf8');
    if (size > IMPORT_LIMITS.MAX_FILE_BYTES) {
      throw new ImportValidationError(
        `${clean.path} exceeds max file size (${IMPORT_LIMITS.MAX_FILE_BYTES} bytes).`,
      );
    }

    const existedInBaseline = baseline[clean.path] !== undefined;
    const status = !existedInBaseline
      ? 'added'
      : baseline[clean.path] === content
        ? 'unchanged'
        : 'modified';

    fileMap.set(clean.path, {
      path: clean.path,
      language: detectLanguageFromPath(clean.path),
      size,
      lines: content.split(/\r?\n/).length,
      status,
      content,
    });
  }

  const nextFiles = Array.from(fileMap.values());
  if (nextFiles.length > IMPORT_LIMITS.MAX_FILES_PER_IMPORT) {
    throw new ImportValidationError(
      `Workspace cannot exceed ${IMPORT_LIMITS.MAX_FILES_PER_IMPORT} files.`,
    );
  }
  const totalBytes = nextFiles.reduce((s, f) => s + f.size, 0);
  if (totalBytes > IMPORT_LIMITS.MAX_UNCOMPRESSED_BYTES) {
    throw new ImportValidationError('Workspace exceeds total size limit (6 MB).');
  }

  const nextBaseline = params.rebaseBaseline ? buildBaselineSnapshot(nextFiles) : baseline;
  const normalizedFiles = params.rebaseBaseline
    ? nextFiles.map((f) => ({ ...f, status: 'unchanged' as const }))
    : nextFiles;

  const updated: ImportedWorkspaceDetail = {
    ...existing,
    branch: params.nextBranch ?? existing.branch,
    commitSha: params.nextCommitSha ?? existing.commitSha,
    files: normalizedFiles,
    baselineFiles: nextBaseline,
    includedFiles: normalizedFiles.length,
    totalFiles: Math.max(existing.totalFiles, normalizedFiles.length),
    totalBytes,
    updatedAt: new Date().toISOString(),
  };

  store.importsById.set(updated.id, updated);
  await persistStore(store);
  return updated;
}

export async function listUserImports(userId: string): Promise<ImportedWorkspaceDetail[]> {
  const store = await ensureInitialized();
  return Array.from(store.importsById.values())
    .filter((i) => i.userId === userId)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export async function getUserImport(
  userId: string,
  importId: string,
): Promise<ImportedWorkspaceDetail | null> {
  const store = await ensureInitialized();
  const item = store.importsById.get(importId);
  if (!item || item.userId !== userId) return null;
  return item;
}

export async function deleteUserImport(userId: string, importId: string): Promise<boolean> {
  const store = await ensureInitialized();
  const item = store.importsById.get(importId);
  if (!item || item.userId !== userId) return false;
  store.importsById.delete(importId);
  await persistStore(store);
  return true;
}

export function recalculateReviewSummary(findings: ReviewFinding[]): ReviewReport['summary'] {
  const summary: ReviewReport['summary'] = {
    total: findings.length,
    critical: 0,
    high: 0,
    medium: 0,
    low: 0,
    byAgent: {
      security: 0,
      performance: 0,
      quality: 0,
    },
    accepted: 0,
    rejected: 0,
    reviewed: 0,
    falsePositive: 0,
  };

  for (const f of findings) {
    summary[f.severity] += 1;
    summary.byAgent[f.agent] = (summary.byAgent[f.agent] || 0) + 1;
    if (f.humanDecision === 'accepted') summary.accepted += 1;
    else if (f.humanDecision === 'rejected') summary.rejected += 1;
    else if (f.humanDecision === 'reviewed') summary.reviewed += 1;
    else if (f.humanDecision === 'false_positive') summary.falsePositive += 1;
  }
  return summary;
}

export async function saveReviewReport(report: ReviewReport): Promise<ReviewReport> {
  const store = await ensureInitialized();
  report.summary = recalculateReviewSummary(report.findings);
  store.reviewsById.set(report.id, report);
  await persistStore(store);
  return report;
}

export async function listUserReviews(userId: string): Promise<ReviewReport[]> {
  const store = await ensureInitialized();
  return Array.from(store.reviewsById.values())
    .filter((r) => r.userId === userId)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export async function getUserReview(
  userId: string,
  reviewId: string,
): Promise<ReviewReport | null> {
  const store = await ensureInitialized();
  const report = store.reviewsById.get(reviewId);
  if (!report || report.userId !== userId) return null;
  return report;
}

export async function updateReviewFindingDecision(params: {
  userId: string;
  reviewId: string;
  findingId: string;
  decision?: HumanDecisionStatus;
  reviewerNotes?: string;
  aiExplanation?: string;
}): Promise<ReviewReport | null> {
  const store = await ensureInitialized();
  const report = store.reviewsById.get(params.reviewId);
  if (!report || report.userId !== params.userId) return null;

  const target = report.findings.find((f) => f.id === params.findingId);
  if (!target) return null;

  const now = new Date().toISOString();
  if (params.decision) target.humanDecision = params.decision;
  if (typeof params.reviewerNotes === 'string') target.reviewerNotes = params.reviewerNotes.trim().slice(0, 2000);
  if (typeof params.aiExplanation === 'string') target.aiExplanation = params.aiExplanation;
  target.updatedAt = now;

  report.summary = recalculateReviewSummary(report.findings);
  report.updatedAt = now;
  await persistStore(store);
  return report;
}

export async function recordPublishedPrComment(
  userId: string,
  reviewId: string,
  record: PublishedPrCommentRecord,
): Promise<ReviewReport | null> {
  const store = await ensureInitialized();
  const report = store.reviewsById.get(reviewId);
  if (!report || report.userId !== userId) return null;
  report.publishedComments = [record, ...(report.publishedComments || [])];
  report.updatedAt = new Date().toISOString();
  await persistStore(store);
  return report;
}
