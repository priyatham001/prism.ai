export interface ClientUploadLimits {
  deploymentMode: 'vercel_serverless' | 'local_node';
  maxZipArchiveBytes: number;
  maxDecompressedBytes: number;
  maxImportFiles: number;
  maxSingleFileBytes: number;
  maxFolderDepth: number;
  extractionTimeoutMs: number;
  maxCompressionRatio: number;
  eagerInlineBytes: number;
  maxRequestChunkBytes: number;
  directObjectStorageConfigured: boolean;
  directObjectStorageNote: string;
}

export const DEFAULT_CLIENT_UPLOAD_LIMITS: ClientUploadLimits = {
  deploymentMode: 'local_node',
  maxZipArchiveBytes: 200 * 1024 * 1024, // 200 MB compressed ZIP
  maxDecompressedBytes: 250 * 1024 * 1024, // 250 MB decompressed payload (removes 15 MB limit)
  maxImportFiles: 2500,
  maxSingleFileBytes: 1024 * 1024, // 1 MB per source file
  maxFolderDepth: 24,
  extractionTimeoutMs: 90_000,
  maxCompressionRatio: 500,
  eagerInlineBytes: 24 * 1024 * 1024, // 24 MB inline before lazy content loading
  maxRequestChunkBytes: 2_500_000,
  directObjectStorageConfigured: false,
  directObjectStorageNote:
    'Browser streaming extraction active. Large archives extract incrementally with security & memory bounds.',
};

export function formatByteCount(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

// Registry for lazy file-content hydration when large repositories exceed eager inline memory budget
const lazyContentLoaders = new Map<string, () => Promise<string>>();

export function registerLazyFileLoader(filePath: string, loader: () => Promise<string>): void {
  lazyContentLoaders.set(filePath, loader);
}

export function clearLazyFileLoaders(): void {
  lazyContentLoaders.clear();
}

export async function hydrateLazyFileContent(filePath: string): Promise<string | null> {
  const loader = lazyContentLoaders.get(filePath);
  if (!loader) return null;
  return loader();
}

/**
 * Selects a memory-bounded, prioritized subset of workspace files for multi-agent
 * analysis so large repositories (>15 MB / hundreds of files) never overload HTTP body
 * limits or freeze server AST analysis while every file stays indexed in Project Explorer.
 */
export function prepareAnalysisPayloadFiles<
  T extends { path: string; content: string; size?: number; changed?: boolean; changedLines?: number[] },
>(
  files: T[],
  options?: { maxTotalChars?: number; maxFiles?: number; maxSingleFileChars?: number },
): Array<{ path: string; content: string; changed?: boolean; changedLines?: number[] }> {
  const maxTotalChars = options?.maxTotalChars ?? 2_000_000;
  const maxFiles = options?.maxFiles ?? 120;
  const maxSingleFileChars = options?.maxSingleFileChars ?? 120_000;

  const scored = [...files].sort((a, b) => {
    const score = (f: T) => {
      const p = f.path.toLowerCase();
      let s = 0;
      if (f.changed) s += 50;
      if (/(package\.json|requirements\.txt|pyproject\.toml|dockerfile)$/i.test(p)) s += 40;
      if (/(auth|security|sql|db|query|api|server|index|app|main)\b/i.test(p)) s += 25;
      if ((f.content?.length || 0) <= 60_000) s += 15;
      return s;
    };
    const diff = score(b) - score(a);
    if (diff !== 0) return diff;
    return (a.content?.length || 0) - (b.content?.length || 0);
  });

  const out: Array<{ path: string; content: string; changed?: boolean; changedLines?: number[] }> = [];
  let totalChars = 0;

  for (const f of scored) {
    if (out.length >= maxFiles || totalChars >= maxTotalChars) break;
    const raw = f.content || '';
    const remaining = maxTotalChars - totalChars;
    const clipped = raw.slice(0, Math.min(raw.length, maxSingleFileChars, remaining));
    if (!clipped) continue;
    totalChars += clipped.length;
    out.push({
      path: f.path,
      content: clipped,
      changed: f.changed,
      ...(f.changedLines ? { changedLines: f.changedLines } : {}),
    });
  }

  return out;
}
