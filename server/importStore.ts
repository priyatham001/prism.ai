import fs from 'node:fs';
import path from 'node:path';
import type {
  HumanDecisionStatus,
  ImportedWorkspaceDetail,
  ImportedWorkspaceSummary,
  PublishedPrCommentRecord,
  ReviewFinding,
  ReviewReport,
} from '../src/types/contracts.ts';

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
  const { files: _files, rawDiff: _rawDiff, ...summary } = detail;
  return summary;
}

export async function saveImportedWorkspace(
  detail: ImportedWorkspaceDetail,
): Promise<ImportedWorkspaceDetail> {
  const store = await ensureInitialized();
  store.importsById.set(detail.id, detail);
  await persistStore(store);
  return detail;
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
