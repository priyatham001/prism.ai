import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { Unzip, UnzipInflate } from 'fflate';
import { getUploadImportConfig, type UploadImportConfig } from './uploadConfig.js';

export type ServerImportSkipReason =
  | 'ignored_folder'
  | 'unsupported'
  | 'oversized'
  | 'binary'
  | 'symlink'
  | 'traversal'
  | 'depth_exceeded'
  | 'duplicate'
  | 'limit_reached';

export interface IndexedSessionFileMeta {
  path: string;
  name: string;
  size: number;
  language: string;
  changed?: boolean;
  /** Preview or preloaded source slice if under eager inline budget; remaining loaded lazily from temp storage. */
  inlineContent?: string;
}

export interface ChunkedImportSession {
  sessionId: string;
  ownerUserId: string;
  archiveName: string;
  totalCompressedBytes: number;
  receivedBytes: number;
  chunksReceived: number;
  tempDir: string;
  archiveFilePath: string;
  extractedDir: string;
  status: 'uploading' | 'extracting' | 'ready' | 'error' | 'cancelled';
  errorMessage?: string;
  createdAt: number;
  updatedAt: number;
  extractedBytes: number;
  extractedFilesCount: number;
  indexedFiles: IndexedSessionFileMeta[];
  skipped: Array<{ path: string; reason: ServerImportSkipReason }>;
}

const ALLOWED_TEXT_CODE_RE =
  /\.(ts|tsx|js|jsx|mjs|cjs|py|go|rs|java|kt|kts|cs|swift|scala|dart|c|h|cpp|cc|cxx|hpp|hh|rb|php|sql|json|jsonc|yaml|yml|html|htm|vue|svelte|css|scss|less|xml|gradle|sh|bash|env\.example|toml|ini|txt|md)$/i;

const IGNORED_PATH_RE =
  /(^|\/)(node_modules|dist|build|\.git|\.next|__pycache__|__macosx|vendor|\.venv)(\/|$)/i;

const sessions = new Map<string, ChunkedImportSession>();

function inferLanguage(filePath: string): string {
  const lower = filePath.toLowerCase();
  if (lower.endsWith('.tsx')) return 'tsx';
  if (lower.endsWith('.ts') || lower.endsWith('.mts') || lower.endsWith('.cts')) return 'typescript';
  if (lower.endsWith('.jsx')) return 'jsx';
  if (lower.endsWith('.js') || lower.endsWith('.mjs') || lower.endsWith('.cjs')) return 'javascript';
  if (lower.endsWith('.py')) return 'python';
  if (lower.endsWith('.go')) return 'go';
  if (lower.endsWith('.rs')) return 'rust';
  if (lower.endsWith('.java')) return 'java';
  if (lower.endsWith('.json') || lower.endsWith('.jsonc')) return 'json';
  if (lower.endsWith('.md')) return 'markdown';
  if (lower.endsWith('.sql')) return 'sql';
  if (lower.endsWith('.yml') || lower.endsWith('.yaml')) return 'yaml';
  if (lower.endsWith('.css') || lower.endsWith('.scss')) return 'css';
  if (lower.endsWith('.html') || lower.endsWith('.htm')) return 'html';
  return 'text';
}

export function sanitizeArchiveEntryPath(rawPath: string, maxDepth: number): {
  ok: true;
  cleanPath: string;
} | {
  ok: false;
  reason: ServerImportSkipReason;
} {
  if (!rawPath || rawPath.includes('\u0000')) {
    return { ok: false, reason: 'traversal' };
  }
  const slashNorm = rawPath.replace(/\\/g, '/').trim();
  if (slashNorm.startsWith('/') || /^[A-Za-z]:/.test(slashNorm)) {
    return { ok: false, reason: 'traversal' };
  }
  const segments = slashNorm.split('/').filter((s) => s.length > 0 && s !== '.');
  if (segments.length === 0) {
    return { ok: false, reason: 'ignored_folder' };
  }
  if (segments.some((s) => s === '..')) {
    return { ok: false, reason: 'traversal' };
  }
  if (segments.length > maxDepth) {
    return { ok: false, reason: 'depth_exceeded' };
  }
  const cleanPath = segments.join('/');
  if (IGNORED_PATH_RE.test(cleanPath)) {
    return { ok: false, reason: 'ignored_folder' };
  }
  const base = segments[segments.length - 1].toLowerCase();
  if (!base || base === '.ds_store' || base.endsWith('.min.js') || base.endsWith('.min.css') || base.endsWith('.map')) {
    return { ok: false, reason: 'ignored_folder' };
  }
  if (
    ALLOWED_TEXT_CODE_RE.test(base) ||
    base === 'dockerfile' ||
    base === 'makefile' ||
    base === 'requirements.txt'
  ) {
    return { ok: true, cleanPath };
  }
  return { ok: false, reason: 'unsupported' };
}

export async function createChunkedImportSession(params: {
  ownerUserId: string;
  archiveName: string;
  totalCompressedBytes: number;
  config?: UploadImportConfig;
}): Promise<ChunkedImportSession> {
  const cfg = params.config || getUploadImportConfig();
  if (params.totalCompressedBytes > cfg.maxCompressedZipBytes) {
    const limitMb = Math.round(cfg.maxCompressedZipBytes / (1024 * 1024));
    throw new Error(
      `Compressed archive "${params.archiveName}" (${(params.totalCompressedBytes / (1024 * 1024)).toFixed(1)} MB) exceeds configured server compressed limit (${limitMb} MB).`,
    );
  }

  const sessionId = `imp_${Date.now().toString(36)}_${randomUUID().slice(0, 8)}`;
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), `prism-${sessionId}-`));
  const archiveFilePath = path.join(tempDir, 'upload.zip');
  const extractedDir = path.join(tempDir, 'extracted');
  await fs.mkdir(extractedDir, { recursive: true });
  await fs.writeFile(archiveFilePath, Buffer.alloc(0));

  const session: ChunkedImportSession = {
    sessionId,
    ownerUserId: params.ownerUserId,
    archiveName: path.basename(params.archiveName || 'repository.zip'),
    totalCompressedBytes: Math.max(0, Math.round(params.totalCompressedBytes)),
    receivedBytes: 0,
    chunksReceived: 0,
    tempDir,
    archiveFilePath,
    extractedDir,
    status: 'uploading',
    createdAt: Date.now(),
    updatedAt: Date.now(),
    extractedBytes: 0,
    extractedFilesCount: 0,
    indexedFiles: [],
    skipped: [],
  };
  sessions.set(sessionId, session);
  return session;
}

export function getChunkedImportSession(sessionId: string, ownerUserId: string): ChunkedImportSession | null {
  const s = sessions.get(sessionId);
  if (!s || s.ownerUserId !== ownerUserId) return null;
  return s;
}

export async function appendImportSessionChunk(params: {
  sessionId: string;
  ownerUserId: string;
  chunk: Buffer;
  config?: UploadImportConfig;
}): Promise<ChunkedImportSession> {
  const session = getChunkedImportSession(params.sessionId, params.ownerUserId);
  if (!session) throw new Error('Upload session not found or unauthorized.');
  if (session.status === 'cancelled') throw new Error('Upload session was cancelled.');
  const cfg = params.config || getUploadImportConfig();

  if (session.receivedBytes + params.chunk.byteLength > cfg.maxCompressedZipBytes) {
    const limitMb = Math.round(cfg.maxCompressedZipBytes / (1024 * 1024));
    await cleanupImportSession(session.sessionId, session.ownerUserId);
    throw new Error(`Upload exceeded maximum compressed archive limit (${limitMb} MB).`);
  }

  await fs.appendFile(session.archiveFilePath, params.chunk);
  session.receivedBytes += params.chunk.byteLength;
  session.chunksReceived += 1;
  session.updatedAt = Date.now();
  return session;
}

export async function extractChunkedImportSession(params: {
  sessionId: string;
  ownerUserId: string;
  config?: UploadImportConfig;
  signal?: AbortSignal;
}): Promise<ChunkedImportSession> {
  const session = getChunkedImportSession(params.sessionId, params.ownerUserId);
  if (!session) throw new Error('Upload session not found or unauthorized.');
  if (session.status === 'cancelled') throw new Error('Upload session was cancelled.');
  const cfg = params.config || getUploadImportConfig();
  session.status = 'extracting';
  session.updatedAt = Date.now();

  const startedAt = Date.now();
  const seenPaths = new Set<string>();
  const indexedFiles: IndexedSessionFileMeta[] = [];
  const skipped: Array<{ path: string; reason: ServerImportSkipReason }> = [];
  let totalDecompressedBytes = 0;
  let totalCompressedInputSeen = 0;
  let abortedReason: string | null = null;
  let eagerInlineBudget = Math.min(4_000_000, cfg.analysisPayloadMaxChars);
  const writePromises: Promise<void>[] = [];

  const fh = await fs.open(session.archiveFilePath, 'r');
  try {
    const stat = await fh.stat();
    if (stat.size === 0) {
      throw new Error(`"${session.archiveName}" is empty (0 bytes).`);
    }

    await new Promise<void>((resolve, reject) => {
      const unzip = new Unzip((fileStream) => {
        if (abortedReason) return;
        const rawName = fileStream.name || '';
        if (rawName.endsWith('/')) return;

        if (params.signal?.aborted) {
          abortedReason = 'Archive extraction cancelled by user.';
          return;
        }
        if (Date.now() - startedAt > cfg.extractionTimeoutMs) {
          abortedReason = `ZIP extraction timed out after ${Math.round(cfg.extractionTimeoutMs / 1000)}s.`;
          return;
        }

        // Check UNIX symlink external attribute if exposed (bits 0o120000 in upper 16 bits of externalFileAttributes)
        const extAttr = (fileStream as unknown as { externalFileAttributes?: number }).externalFileAttributes;
        if (typeof extAttr === 'number') {
          const unixMode = (extAttr >>> 16) & 0o170000;
          if (unixMode === 0o120000) {
            skipped.push({ path: rawName, reason: 'symlink' });
            return;
          }
        }

        const sanitized = sanitizeArchiveEntryPath(rawName, cfg.maxFolderDepth);
        if (!sanitized.ok) {
          skipped.push({ path: rawName, reason: sanitized.reason });
          return;
        }
        const cleanPath = sanitized.cleanPath;

        if (seenPaths.has(cleanPath)) {
          skipped.push({ path: cleanPath, reason: 'duplicate' });
          return;
        }
        if (indexedFiles.length >= cfg.maxUploadFiles) {
          skipped.push({ path: cleanPath, reason: 'limit_reached' });
          return;
        }

        seenPaths.add(cleanPath);
        const chunks: Uint8Array[] = [];
        let fileBytes = 0;
        let skipEntry: ServerImportSkipReason | null = null;

        fileStream.ondata = (err, chunk, final) => {
          if (abortedReason) return;
          if (err) {
            abortedReason = `Corrupted ZIP entry "${cleanPath}": ${err.message}`;
            reject(new Error(abortedReason));
            return;
          }
          if (params.signal?.aborted) {
            abortedReason = 'Archive extraction cancelled by user.';
            reject(new Error(abortedReason));
            return;
          }
          if (Date.now() - startedAt > cfg.extractionTimeoutMs) {
            abortedReason = `ZIP extraction timed out after ${Math.round(cfg.extractionTimeoutMs / 1000)}s.`;
            reject(new Error(abortedReason));
            return;
          }

          if (!skipEntry && chunk && chunk.byteLength > 0) {
            fileBytes += chunk.byteLength;
            totalDecompressedBytes += chunk.byteLength;

            if (totalDecompressedBytes > cfg.maxDecompressedBytes) {
              abortedReason = `ZIP archive decompressed payload exceeded the ${Math.round(cfg.maxDecompressedBytes / (1024 * 1024))} MB limit.`;
              reject(new Error(abortedReason));
              return;
            }
            const compressedBase = Math.max(65_536, totalCompressedInputSeen || stat.size);
            if (
              totalDecompressedBytes > 25 * 1024 * 1024 &&
              totalDecompressedBytes / compressedBase > cfg.maxCompressionRatio
            ) {
              abortedReason = `ZIP bomb protection triggered: decompression ratio exceeded ${cfg.maxCompressionRatio}:1 safety limit.`;
              reject(new Error(abortedReason));
              return;
            }
            if (fileBytes > cfg.maxSingleFileBytes) {
              skipEntry = 'oversized';
              chunks.length = 0;
            } else {
              chunks.push(chunk);
            }
          }

          if (final) {
            if (skipEntry) {
              skipped.push({ path: cleanPath, reason: skipEntry });
              return;
            }
            const merged = Buffer.concat(chunks.map((c) => Buffer.from(c.buffer, c.byteOffset, c.byteLength)));
            const probe = merged.subarray(0, 512);
            if (probe.includes(0)) {
              skipped.push({ path: cleanPath, reason: 'binary' });
              return;
            }

            const targetFsPath = path.resolve(session.extractedDir, ...cleanPath.split('/'));
            const rootWithSep = session.extractedDir.endsWith(path.sep)
              ? session.extractedDir
              : session.extractedDir + path.sep;
            if (!targetFsPath.startsWith(rootWithSep)) {
              skipped.push({ path: cleanPath, reason: 'traversal' });
              return;
            }

            const text = merged.toString('utf8');
            let inlineContent: string | undefined;
            if (eagerInlineBudget - text.length >= 0) {
              inlineContent = text;
              eagerInlineBudget -= text.length;
            }

            writePromises.push(
              fs
                .mkdir(path.dirname(targetFsPath), { recursive: true })
                .then(() => fs.writeFile(targetFsPath, merged))
                .catch(() => {}),
            );

            indexedFiles.push({
              path: cleanPath,
              name: path.posix.basename(cleanPath),
              size: text.length,
              language: inferLanguage(cleanPath),
              changed: true,
              ...(inlineContent !== undefined ? { inlineContent } : {}),
            });
          }
        };

        fileStream.start();
      });

      unzip.register(UnzipInflate);

      const SLICE_SIZE = 256 * 1024;
      const buf = Buffer.allocUnsafe(SLICE_SIZE);
      (async () => {
        try {
          let pos = 0;
          while (pos < stat.size) {
            if (abortedReason) break;
            if (params.signal?.aborted) {
              abortedReason = 'Archive extraction cancelled by user.';
              break;
            }
            const { bytesRead } = await fh.read(buf, 0, Math.min(SLICE_SIZE, stat.size - pos), pos);
            if (bytesRead <= 0) break;
            if (pos === 0 && (bytesRead < 4 || buf[0] !== 0x50 || buf[1] !== 0x4b)) {
              abortedReason = `"${session.archiveName}" is not a valid or readable ZIP archive (missing ZIP PK signature).`;
              break;
            }
            pos += bytesRead;
            totalCompressedInputSeen = pos;
            const isLast = pos >= stat.size;
            unzip.push(new Uint8Array(buf.buffer, buf.byteOffset, bytesRead), isLast);
          }
          if (abortedReason) reject(new Error(abortedReason));
          else resolve();
        } catch (err) {
          reject(err);
        }
      })();
    });
  } catch (err) {
    session.status = 'error';
    session.errorMessage = err instanceof Error ? err.message : 'ZIP extraction failed.';
    session.updatedAt = Date.now();
    throw err;
  } finally {
    await fh.close().catch(() => {});
  }

  await Promise.all(writePromises);

  if (indexedFiles.length === 0) {
    session.status = 'error';
    session.errorMessage =
      skipped.some((s) => s.reason === 'traversal')
        ? 'ZIP extraction blocked unsafe path traversal entries and contained no valid source files.'
        : `No supported non-binary source files found in "${session.archiveName}".`;
    throw new Error(session.errorMessage);
  }

  session.status = 'ready';
  session.extractedBytes = totalDecompressedBytes;
  session.extractedFilesCount = indexedFiles.length;
  session.indexedFiles = indexedFiles;
  session.skipped = skipped;
  session.updatedAt = Date.now();
  return session;
}

export async function readSessionExtractedFile(params: {
  sessionId: string;
  ownerUserId: string;
  relativePath: string;
}): Promise<string> {
  const session = getChunkedImportSession(params.sessionId, params.ownerUserId);
  if (!session) throw new Error('Import session not found or unauthorized.');
  const cleanRel = params.relativePath.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!cleanRel || cleanRel.includes('..') || cleanRel.includes('\u0000')) {
    throw new Error('Invalid file path outside workspace.');
  }
  const target = path.resolve(session.extractedDir, ...cleanRel.split('/'));
  const rootWithSep = session.extractedDir.endsWith(path.sep)
    ? session.extractedDir
    : session.extractedDir + path.sep;
  if (!target.startsWith(rootWithSep)) {
    throw new Error('Path traversal blocked.');
  }
  return fs.readFile(target, 'utf8');
}

export async function cleanupImportSession(sessionId: string, ownerUserId: string): Promise<void> {
  const s = getChunkedImportSession(sessionId, ownerUserId);
  if (!s) return;
  s.status = 'cancelled';
  sessions.delete(sessionId);
  await fs.rm(s.tempDir, { recursive: true, force: true }).catch(() => {});
}
