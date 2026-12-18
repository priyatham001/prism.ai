import React, { useState } from 'react';
import { Unzip, UnzipInflate, strToU8, zipSync } from 'fflate';
import {
  FileCode2,
  FolderKanban,
  GitBranch,
  GitPullRequest,
  Loader2,
  X,
} from 'lucide-react';
import type { CodeProjectFile, PrismProject } from '../../types/contracts';
import {
  DEFAULT_CLIENT_UPLOAD_LIMITS,
  formatByteCount,
  registerLazyFileLoader,
  type ClientUploadLimits,
} from './uploadConfig';

export const ALLOWED_TEXT_CODE_RE =
  /\.(ts|tsx|js|jsx|mjs|cjs|py|go|rs|java|kt|kts|cs|swift|scala|dart|c|h|cpp|cc|cxx|hpp|hh|rb|php|sql|json|jsonc|yaml|yml|html|htm|vue|svelte|css|scss|less|xml|gradle|sh|bash|env\.example|toml|ini|txt|md)$/i;
const IGNORED_PATH_RE =
  /(^|\/)(node_modules|dist|build|\.git|\.next|__pycache__|__macosx|vendor|\.venv)(\/|$)/i;

// Configurable limits replacing old hard-coded 15 MB / 60-file restriction
export const MAX_IMPORT_FILES = DEFAULT_CLIENT_UPLOAD_LIMITS.maxImportFiles;
export const MAX_SINGLE_FILE_BYTES = DEFAULT_CLIENT_UPLOAD_LIMITS.maxSingleFileBytes;
export const MAX_TOTAL_IMPORT_BYTES = DEFAULT_CLIENT_UPLOAD_LIMITS.maxDecompressedBytes;
export const MAX_ZIP_ARCHIVE_BYTES = DEFAULT_CLIENT_UPLOAD_LIMITS.maxZipArchiveBytes;

export interface UploadProgressState {
  active: boolean;
  phase:
    | 'preparing'
    | 'uploading'
    | 'validating'
    | 'extracting'
    | 'indexing'
    | 'detecting'
    | 'building'
    | 'ready'
    | 'importing'
    | 'analyzing';
  label: string;
  processed: number;
  total: number;
  percent: number;
  uploadedBytes?: number;
  totalBytes?: number;
  extractedBytes?: number;
  currentOperation?: string;
}

export interface UploadNoticeState {
  tone: 'success' | 'warning' | 'error';
  title: string;
  detail?: string;
}

export type UploadSkipReason =
  | 'ignored_folder'
  | 'unsupported'
  | 'oversized'
  | 'binary'
  | 'symlink'
  | 'traversal'
  | 'depth_exceeded'
  | 'duplicate'
  | 'unreadable'
  | 'limit_reached';

export interface UploadExtractionReport {
  files: CodeProjectFile[];
  skipped: Array<{ path: string; reason: UploadSkipReason }>;
  totalInputCount: number;
  totalExtractedBytes?: number;
  totalSourceBytes?: number;
  detectedLanguages?: Record<string, number>;
}

export interface UploadedFileEntry {
  file: File;
  relativePath?: string;
}

export interface ZipExtractionProgressInfo {
  processed: number;
  total: number;
  currentPath?: string;
  uploadedBytes: number;
  totalArchiveBytes: number;
  extractedBytes: number;
}

export interface ZipExtractionOptions {
  signal?: AbortSignal;
  limits?: Partial<ClientUploadLimits>;
  onProgress?: (info: ZipExtractionProgressInfo) => void;
}

export function inferClientLanguage(filePath: string): string {
  const lower = filePath.toLowerCase();
  if (lower.endsWith('.tsx')) return 'tsx';
  if (lower.endsWith('.ts') || lower.endsWith('.mts') || lower.endsWith('.cts')) return 'typescript';
  if (lower.endsWith('.jsx')) return 'jsx';
  if (lower.endsWith('.js') || lower.endsWith('.mjs') || lower.endsWith('.cjs')) return 'javascript';
  if (lower.endsWith('.py')) return 'python';
  if (lower.endsWith('.go')) return 'go';
  if (lower.endsWith('.rs')) return 'rust';
  if (lower.endsWith('.java')) return 'java';
  if (lower.endsWith('.kt') || lower.endsWith('.kts')) return 'kotlin';
  if (lower.endsWith('.cs')) return 'csharp';
  if (lower.endsWith('.swift')) return 'swift';
  if (lower.endsWith('.scala')) return 'scala';
  if (lower.endsWith('.dart')) return 'dart';
  if (lower.endsWith('.rb')) return 'ruby';
  if (lower.endsWith('.php')) return 'php';
  if (lower.endsWith('.vue') || lower.endsWith('.svelte')) return 'html';
  if (lower.endsWith('.cpp') || lower.endsWith('.cc') || lower.endsWith('.cxx') || lower.endsWith('.hpp') || lower.endsWith('.hh')) return 'cpp';
  if (lower.endsWith('.c') || lower.endsWith('.h')) return 'c';
  if (lower.endsWith('.sql')) return 'sql';
  if (lower.endsWith('.json') || lower.endsWith('.jsonc')) return 'json';
  if (lower.endsWith('.html') || lower.endsWith('.htm')) return 'html';
  if (lower.endsWith('.css') || lower.endsWith('.scss') || lower.endsWith('.less')) return 'css';
  if (lower.endsWith('.xml') || lower.endsWith('.gradle')) return 'xml';
  if (lower.endsWith('.yml') || lower.endsWith('.yaml')) return 'yaml';
  if (lower.endsWith('.sh') || lower.endsWith('.bash')) return 'bash';
  if (lower.endsWith('.md')) return 'markdown';
  if (lower.endsWith('dockerfile')) return 'dockerfile';
  return 'text';
}

function normalizeRelativePath(raw: string): string {
  return raw.replace(/\\/g, '/').replace(/^(\.?\/)+/, '').trim();
}

function classifyPathRejection(
  rawPath: string,
  maxFolderDepth = DEFAULT_CLIENT_UPLOAD_LIMITS.maxFolderDepth,
): { cleanPath: string; reason: UploadSkipReason | null } {
  if (!rawPath || rawPath.includes('\u0000')) {
    return { cleanPath: rawPath || '(empty)', reason: 'traversal' };
  }
  const slashNorm = rawPath.replace(/\\/g, '/').trim();
  if (slashNorm.startsWith('/') || /^[A-Za-z]:/.test(slashNorm)) {
    return { cleanPath: slashNorm, reason: 'traversal' };
  }
  const segments = slashNorm.split('/').filter((s) => s.length > 0 && s !== '.');
  if (segments.length === 0) {
    return { cleanPath: '', reason: 'ignored_folder' };
  }
  if (segments.some((s) => s === '..')) {
    return { cleanPath: segments.join('/'), reason: 'traversal' };
  }
  const cleanPath = segments.join('/');
  if (segments.length > maxFolderDepth) {
    return { cleanPath, reason: 'depth_exceeded' };
  }
  if (IGNORED_PATH_RE.test(cleanPath)) {
    return { cleanPath, reason: 'ignored_folder' };
  }
  const base = segments[segments.length - 1]?.toLowerCase() || '';
  if (!base || base === '.ds_store') return { cleanPath, reason: 'ignored_folder' };
  if (
    base === 'package-lock.json' ||
    base === 'yarn.lock' ||
    base === 'pnpm-lock.yaml' ||
    base.endsWith('.min.js') ||
    base.endsWith('.min.css') ||
    base.endsWith('.map')
  ) {
    return { cleanPath, reason: 'ignored_folder' };
  }
  if (
    ALLOWED_TEXT_CODE_RE.test(base) ||
    base === 'dockerfile' ||
    base === 'makefile' ||
    base === 'requirements.txt'
  ) {
    return { cleanPath, reason: null };
  }
  return { cleanPath, reason: 'unsupported' };
}

function createAbortError(message = 'Upload cancelled by user.'): DOMException {
  return new DOMException(message, 'AbortError');
}

function concatUint8Chunks(chunks: Uint8Array[], totalLen: number): Uint8Array {
  if (chunks.length === 1) return chunks[0];
  const out = new Uint8Array(totalLen);
  let offset = 0;
  for (const ch of chunks) {
    out.set(ch, offset);
    offset += ch.byteLength;
  }
  return out;
}

export async function extractFilesFromZipDetailed(
  file: File,
  onProgressOrOptions?:
    | ((processed: number, total: number, currentPath?: string) => void)
    | ZipExtractionOptions,
): Promise<UploadExtractionReport> {
  const opts: ZipExtractionOptions =
    typeof onProgressOrOptions === 'function'
      ? {
          onProgress: (info) =>
            onProgressOrOptions(info.processed, info.total, info.currentPath),
        }
      : onProgressOrOptions || {};

  const limits: ClientUploadLimits = {
    ...DEFAULT_CLIENT_UPLOAD_LIMITS,
    ...(opts.limits || {}),
  };

  if (opts.signal?.aborted) {
    throw createAbortError();
  }

  if (file.size === 0) {
    throw new Error(`ZIP archive "${file.name}" is empty (0 bytes).`);
  }

  if (file.size > limits.maxZipArchiveBytes) {
    throw new Error(
      `ZIP archive "${file.name}" (${formatByteCount(file.size)}) exceeds the configured compressed limit of ${formatByteCount(limits.maxZipArchiveBytes)}. Configure PRISM_MAX_UPLOAD_COMPRESSED_MB or exclude node_modules/build folders.`,
    );
  }

  const startedAt = Date.now();
  const decoder = new TextDecoder('utf-8', { fatal: false });
  const extracted: CodeProjectFile[] = [];
  const skipped: Array<{ path: string; reason: UploadSkipReason }> = [];
  const seenPaths = new Set<string>();
  const detectedLanguages: Record<string, number> = {};

  let totalEntriesSeen = 0;
  let totalDecompressedBytes = 0;
  let totalUploadedCompressedBytes = 0;
  let inlineMemoryBytes = 0;
  let fatalExtractionError: Error | null = null;
  let currentPathName = file.name;

  opts.onProgress?.({
    processed: 0,
    total: 1,
    currentPath: file.name,
    uploadedBytes: 0,
    totalArchiveBytes: file.size,
    extractedBytes: 0,
  });

  const unzip = new Unzip((fileStream) => {
    if (fatalExtractionError) return;
    if (opts.signal?.aborted) {
      fatalExtractionError = createAbortError();
      return;
    }
    if (Date.now() - startedAt > limits.extractionTimeoutMs) {
      fatalExtractionError = new Error(
        `ZIP extraction timed out after ${Math.round(limits.extractionTimeoutMs / 1000)}s.`,
      );
      return;
    }

    const rawPath = fileStream.name || '';
    if (rawPath.endsWith('/')) return;

    totalEntriesSeen += 1;
    currentPathName = rawPath;

    const extAttr = (fileStream as unknown as { externalFileAttributes?: number })
      .externalFileAttributes;
    if (typeof extAttr === 'number') {
      const unixMode = (extAttr >>> 16) & 0o170000;
      if (unixMode === 0o120000) {
        skipped.push({ path: rawPath, reason: 'symlink' });
        return;
      }
    }

    const { cleanPath, reason } = classifyPathRejection(rawPath, limits.maxFolderDepth);
    if (!cleanPath && reason === 'ignored_folder') return;
    if (reason) {
      skipped.push({ path: cleanPath || rawPath, reason });
      return;
    }

    const collisionKey = cleanPath.toLowerCase();
    if (seenPaths.has(collisionKey)) {
      skipped.push({ path: cleanPath, reason: 'duplicate' });
      return;
    }
    if (extracted.length >= limits.maxImportFiles) {
      skipped.push({ path: cleanPath, reason: 'limit_reached' });
      return;
    }

    seenPaths.add(collisionKey);
    const chunks: Uint8Array[] = [];
    let fileBytes = 0;
    let entrySkip: UploadSkipReason | null = null;

    fileStream.ondata = (err, chunk, final) => {
      if (fatalExtractionError) return;
      if (opts.signal?.aborted) {
        fatalExtractionError = createAbortError();
        return;
      }
      if (Date.now() - startedAt > limits.extractionTimeoutMs) {
        fatalExtractionError = new Error(
          `ZIP extraction timed out after ${Math.round(limits.extractionTimeoutMs / 1000)}s.`,
        );
        return;
      }
      if (err) {
        fatalExtractionError = new Error(
          `"${file.name}" appears corrupted at "${cleanPath}": ${err.message}`,
        );
        return;
      }

      if (!entrySkip && chunk && chunk.byteLength > 0) {
        fileBytes += chunk.byteLength;
        totalDecompressedBytes += chunk.byteLength;

        if (totalDecompressedBytes > limits.maxDecompressedBytes) {
          fatalExtractionError = new Error(
            `ZIP archive decompressed payload exceeded the ${Math.round(limits.maxDecompressedBytes / (1024 * 1024))} MB safety limit.`,
          );
          return;
        }
        const ratioDenominator = Math.max(65_536, totalUploadedCompressedBytes || file.size);
        if (
          totalDecompressedBytes > 25 * 1024 * 1024 &&
          totalDecompressedBytes / ratioDenominator > limits.maxCompressionRatio
        ) {
          fatalExtractionError = new Error(
            `ZIP bomb protection triggered on "${file.name}": compression ratio exceeded ${limits.maxCompressionRatio}:1 limit.`,
          );
          return;
        }

        if (fileBytes > limits.maxSingleFileBytes) {
          entrySkip = 'oversized';
          chunks.length = 0;
        } else {
          chunks.push(chunk);
        }
      }

      if (final) {
        if (entrySkip) {
          skipped.push({ path: cleanPath, reason: entrySkip });
          return;
        }

        const merged = concatUint8Chunks(chunks, fileBytes);
        const checkLen = Math.min(merged.byteLength, 512);
        let hasNull = false;
        for (let j = 0; j < checkLen; j += 1) {
          if (merged[j] === 0) {
            hasNull = true;
            break;
          }
        }
        if (hasNull) {
          skipped.push({ path: cleanPath, reason: 'binary' });
          return;
        }

        const lang = inferClientLanguage(cleanPath);
        detectedLanguages[lang] = (detectedLanguages[lang] || 0) + 1;

        const text = decoder.decode(merged);
        let storedContent = text;
        if (inlineMemoryBytes + text.length > limits.eagerInlineBytes) {
          const previewSnippet = text.slice(0, 8192);
          registerLazyFileLoader(cleanPath, async () => text);
          storedContent = previewSnippet;
        } else {
          inlineMemoryBytes += text.length;
        }

        extracted.push({
          path: cleanPath,
          name: cleanPath.split('/').pop() || cleanPath,
          content: storedContent,
          language: lang,
          size: text.length,
          changed: true,
        });
      }
    };

    fileStream.start();
  });

  unzip.register(UnzipInflate);

  const SLICE_BYTES = 256 * 1024;
  let offset = 0;
  let sliceIdx = 0;

  while (offset < file.size) {
    if (opts.signal?.aborted) {
      throw createAbortError();
    }
    if (fatalExtractionError) {
      throw fatalExtractionError;
    }
    const end = Math.min(file.size, offset + SLICE_BYTES);
    const ab = await file.slice(offset, end).arrayBuffer();
    const u8 = new Uint8Array(ab);
    if (offset === 0 && (u8.byteLength < 4 || u8[0] !== 0x50 || u8[1] !== 0x4b)) {
      throw new Error(`"${file.name}" is not a valid or readable ZIP archive (missing ZIP PK signature).`);
    }
    offset = end;
    totalUploadedCompressedBytes = offset;
    const isFinalChunk = offset >= file.size;

    try {
      unzip.push(u8, isFinalChunk);
    } catch (err) {
      throw new Error(
        `"${file.name}" is not a valid or readable ZIP archive (${err instanceof Error ? err.message : 'corrupted header'}).`,
      );
    }

    if (fatalExtractionError) {
      throw fatalExtractionError;
    }

    sliceIdx += 1;
    opts.onProgress?.({
      processed: extracted.length + skipped.length,
      total: Math.max(totalEntriesSeen, extracted.length + skipped.length, 1),
      currentPath: currentPathName,
      uploadedBytes: totalUploadedCompressedBytes,
      totalArchiveBytes: file.size,
      extractedBytes: totalDecompressedBytes,
    });

    if (sliceIdx % 4 === 0 && !isFinalChunk) {
      await new Promise((r) => setTimeout(r, 0));
    }
  }

  if (fatalExtractionError) {
    throw fatalExtractionError;
  }

  if (totalEntriesSeen === 0) {
    throw new Error(`ZIP archive "${file.name}" contains no files (empty archive).`);
  }

  if (extracted.length === 0) {
    if (skipped.some((s) => s.reason === 'traversal')) {
      throw new Error(
        `Security block: "${file.name}" contained path traversal entries and no valid source files.`,
      );
    }
    const hasOversized = skipped.some((s) => s.reason === 'oversized');
    const detail = hasOversized
      ? `All candidate source files exceeded the ${formatByteCount(limits.maxSingleFileBytes)} single-file limit.`
      : `No supported non-binary source files found in "${file.name}". Supported: Java, Python, JS/TS, C/C++, Go, Rust, HTML, CSS, JSON, SQL, etc.`;
    throw new Error(detail);
  }

  opts.onProgress?.({
    processed: totalEntriesSeen,
    total: totalEntriesSeen,
    currentPath: extracted[extracted.length - 1]?.path,
    uploadedBytes: file.size,
    totalArchiveBytes: file.size,
    extractedBytes: totalDecompressedBytes,
  });

  return {
    files: extracted,
    skipped,
    totalInputCount: totalEntriesSeen,
    totalExtractedBytes: totalDecompressedBytes,
    totalSourceBytes: inlineMemoryBytes,
    detectedLanguages,
  };
}

export async function extractFilesFromZip(file: File): Promise<CodeProjectFile[]> {
  const report = await extractFilesFromZipDetailed(file);
  return report.files;
}

export async function readUploadedSourceFilesDetailed(
  entries: Array<File | UploadedFileEntry>,
  onProgress?: (
    processed: number,
    total: number,
    currentPath?: string,
    byteStats?: { uploadedBytes: number; totalBytes: number },
  ) => void,
  options?: { signal?: AbortSignal; limits?: Partial<ClientUploadLimits> },
): Promise<UploadExtractionReport> {
  const limits: ClientUploadLimits = {
    ...DEFAULT_CLIENT_UPLOAD_LIMITS,
    ...(options?.limits || {}),
  };
  const result: CodeProjectFile[] = [];
  const skipped: Array<{ path: string; reason: UploadSkipReason }> = [];
  const seenPaths = new Set<string>();
  const detectedLanguages: Record<string, number> = {};
  let totalBytes = 0;
  let inlineMemoryBytes = 0;
  const totalInputBytes = entries.reduce(
    (sum, item) => sum + (item instanceof File ? item.size : item.file.size),
    0,
  );
  let processedInputBytes = 0;
  const totalCount = Math.max(1, entries.length);

  for (let i = 0; i < entries.length; i += 1) {
    if (options?.signal?.aborted) {
      throw createAbortError();
    }
    const item = entries[i];
    const file = item instanceof File ? item : item.file;
    const rawRel =
      (item instanceof File ? undefined : item.relativePath) ||
      (file as File & { webkitRelativePath?: string }).webkitRelativePath ||
      file.name;
    processedInputBytes += file.size;
    onProgress?.(i + 1, totalCount, normalizeRelativePath(rawRel), {
      uploadedBytes: processedInputBytes,
      totalBytes: totalInputBytes,
    });

    const { cleanPath, reason } = classifyPathRejection(rawRel, limits.maxFolderDepth);
    if (!cleanPath && reason === 'ignored_folder') continue;
    if (reason) {
      skipped.push({ path: cleanPath || rawRel, reason });
      continue;
    }

    const collisionKey = cleanPath.toLowerCase();
    if (seenPaths.has(collisionKey)) {
      skipped.push({ path: cleanPath, reason: 'duplicate' });
      continue;
    }
    seenPaths.add(collisionKey);

    if (file.size > limits.maxSingleFileBytes) {
      skipped.push({ path: cleanPath, reason: 'oversized' });
      continue;
    }
    if (result.length >= limits.maxImportFiles || totalBytes + file.size > limits.maxDecompressedBytes) {
      skipped.push({ path: cleanPath, reason: 'limit_reached' });
      continue;
    }

    let text: string;
    try {
      text = await file.text();
    } catch {
      skipped.push({ path: cleanPath, reason: 'unreadable' });
      continue;
    }

    if (text.slice(0, 512).includes('\u0000')) {
      skipped.push({ path: cleanPath, reason: 'binary' });
      continue;
    }

    totalBytes += text.length;
    const lang = inferClientLanguage(cleanPath);
    detectedLanguages[lang] = (detectedLanguages[lang] || 0) + 1;

    let storedContent = text;
    if (inlineMemoryBytes + text.length > limits.eagerInlineBytes) {
      registerLazyFileLoader(cleanPath, () => file.text());
      storedContent = text.slice(0, 8192);
    } else {
      inlineMemoryBytes += text.length;
    }

    result.push({
      path: cleanPath,
      name: cleanPath.split('/').pop() || cleanPath,
      content: storedContent,
      language: lang,
      size: text.length,
      changed: true,
    });

    if ((i + 1) % 35 === 0) {
      await new Promise((r) => setTimeout(r, 0));
    }
  }

  if (result.length === 0) {
    const oversized = skipped.filter((s) => s.reason === 'oversized').map((s) => s.path);
    if (oversized.length > 0 && skipped.length === oversized.length) {
      throw new Error(
        `File${oversized.length > 1 ? 's' : ''} exceeded the ${formatByteCount(limits.maxSingleFileBytes)} single-file limit: ${oversized.slice(0, 3).join(', ')}.`,
      );
    }
    throw new Error(
      'No supported non-binary source code files were found (supports Java, Python, JS/TS, C/C++, Go, Rust, HTML, CSS, JSON, SQL, and .zip archives).',
    );
  }
  return {
    files: result,
    skipped,
    totalInputCount: entries.length,
    totalExtractedBytes: totalBytes,
    totalSourceBytes: inlineMemoryBytes,
    detectedLanguages,
  };
}

export async function readUploadedSourceFiles(files: File[]): Promise<CodeProjectFile[]> {
  const report = await readUploadedSourceFilesDetailed(files);
  return report.files;
}

interface WebkitEntryLike {
  isFile: boolean;
  isDirectory: boolean;
  name: string;
  fullPath?: string;
  file?: (cb: (file: File) => void, errCb?: (err: unknown) => void) => void;
  createReader?: () => {
    readEntries: (cb: (entries: WebkitEntryLike[]) => void, errCb?: (err: unknown) => void) => void;
  };
}

export async function collectDroppedFilesFromDataTransfer(
  dataTransfer: DataTransfer,
): Promise<UploadedFileEntry[]> {
  const items = Array.from(dataTransfer.items || []);
  const hasEntries = items.some(
    (it) => typeof (it as DataTransferItem & { webkitGetAsEntry?: () => unknown }).webkitGetAsEntry === 'function',
  );
  if (!hasEntries) {
    return Array.from(dataTransfer.files || []).map((file) => ({ file }));
  }

  const collected: UploadedFileEntry[] = [];
  const readAllDirectoryEntries = async (entry: WebkitEntryLike): Promise<WebkitEntryLike[]> => {
    if (!entry.createReader) return [];
    const reader = entry.createReader();
    const out: WebkitEntryLike[] = [];
    while (true) {
      const batch = await new Promise<WebkitEntryLike[]>((resolve) => {
        reader.readEntries(resolve, () => resolve([]));
      });
      if (!batch || batch.length === 0) break;
      out.push(...batch);
    }
    return out;
  };

  const walkEntry = async (entry: WebkitEntryLike, prefix: string): Promise<void> => {
    if (entry.isFile && entry.file) {
      const file = await new Promise<File | null>((resolve) => {
        entry.file?.(resolve, () => resolve(null));
      });
      if (file) {
        const rel = normalizeRelativePath(prefix ? `${prefix}/${file.name}` : file.name);
        collected.push({ file, relativePath: rel });
      }
      return;
    }
    if (entry.isDirectory) {
      const dirName = entry.name;
      if (/^(node_modules|\.git|dist|build|\.next|__pycache__|__macosx|\.venv)$/i.test(dirName)) {
        return;
      }
      const children = await readAllDirectoryEntries(entry);
      const nextPrefix = prefix ? `${prefix}/${dirName}` : dirName;
      for (const child of children) {
        await walkEntry(child, nextPrefix);
      }
    }
  };

  for (const item of items) {
    const getter = (item as DataTransferItem & { webkitGetAsEntry?: () => WebkitEntryLike | null }).webkitGetAsEntry;
    const entry = getter ? getter.call(item) : null;
    if (entry) {
      await walkEntry(entry, '');
    } else if (item.kind === 'file') {
      const fallbackFile = item.getAsFile();
      if (fallbackFile) collected.push({ file: fallbackFile });
    }
  }

  if (collected.length === 0 && dataTransfer.files?.length) {
    return Array.from(dataTransfer.files).map((file) => ({ file }));
  }
  return collected;
}

interface ImportGitHubModalProps {
  open: boolean;
  defaultPullMode?: boolean;
  loading: boolean;
  error: string | null;
  onClose: () => void;
  onSubmit: (payload: {
    repository: string;
    branch?: string;
    pullNumber?: number;
    token?: string;
  }) => void;
}

export const ImportGitHubModal: React.FC<ImportGitHubModalProps> = ({
  open,
  defaultPullMode = false,
  loading,
  error,
  onClose,
  onSubmit,
}) => {
  const [repository, setRepository] = useState('');
  const [branch, setBranch] = useState('');
  const [pullNumber, setPullNumber] = useState('');
  const [token, setToken] = useState('');

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-[2px]">
      <div className="w-full max-w-md rounded-2xl border border-zinc-200 dark:border-[#272D36] bg-white dark:bg-[#171B22] shadow-2xl p-5 space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            {defaultPullMode ? (
              <GitPullRequest className="w-4 h-4 text-sky-500" />
            ) : (
              <GitBranch className="w-4 h-4 text-sky-500" />
            )}
            <h2 className="text-sm font-semibold text-zinc-950 dark:text-white">
              {defaultPullMode ? 'Import GitHub Pull Request' : 'Import from GitHub'}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-900 dark:hover:text-white cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            const prNum = pullNumber.trim() ? Number(pullNumber.trim()) : undefined;
            onSubmit({
              repository: repository.trim(),
              branch: branch.trim() || undefined,
              pullNumber: prNum && Number.isInteger(prNum) ? prNum : undefined,
              token: token.trim() || undefined,
            });
          }}
          className="space-y-3"
        >
          <div>
            <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300 mb-1">
              Repository URL or owner/repo
            </label>
            <input
              type="text"
              required
              value={repository}
              onChange={(e) => setRepository(e.target.value)}
              placeholder="https://github.com/owner/repo, PR URL, or owner/repo"
              className="w-full rounded-xl border border-zinc-200 dark:border-[#272D36] bg-zinc-50 dark:bg-[#111419] px-3 py-2 text-xs text-zinc-900 dark:text-white focus:outline-none focus:border-zinc-400"
            />
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300 mb-1">
                Branch (optional)
              </label>
              <input
                type="text"
                value={branch}
                onChange={(e) => setBranch(e.target.value)}
                placeholder="main"
                className="w-full rounded-xl border border-zinc-200 dark:border-[#272D36] bg-zinc-50 dark:bg-[#111419] px-3 py-2 text-xs text-zinc-900 dark:text-white focus:outline-none focus:border-zinc-400"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300 mb-1">
                PR # (optional)
              </label>
              <input
                type="number"
                min={1}
                value={pullNumber}
                onChange={(e) => setPullNumber(e.target.value)}
                placeholder="e.g. 42"
                className="w-full rounded-xl border border-zinc-200 dark:border-[#272D36] bg-zinc-50 dark:bg-[#111419] px-3 py-2 text-xs text-zinc-900 dark:text-white focus:outline-none focus:border-zinc-400"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300 mb-1">
              Read-only token (optional, for private repos)
            </label>
            <input
              type="password"
              value={token}
              onChange={(e) => setToken(e.target.value)}
              placeholder="ghp_... (never stored)"
              className="w-full rounded-xl border border-zinc-200 dark:border-[#272D36] bg-zinc-50 dark:bg-[#111419] px-3 py-2 text-xs text-zinc-900 dark:text-white focus:outline-none focus:border-zinc-400"
            />
          </div>

          {error && (
            <p className="text-xs text-rose-600 dark:text-rose-400 bg-rose-500/10 border border-rose-500/20 rounded-xl px-3 py-2">
              {error}
            </p>
          )}

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-2 rounded-xl text-xs font-medium text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-white/[0.06] cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={loading || !repository.trim()}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-zinc-950 dark:bg-white text-white dark:text-zinc-950 text-xs font-medium hover:opacity-90 disabled:opacity-50 cursor-pointer"
            >
              {loading && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              <span>{loading ? 'Importing...' : 'Import & Inspect'}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

interface PasteCodeModalProps {
  open: boolean;
  onClose: () => void;
  onSubmit: (file: CodeProjectFile) => void;
}

export const PasteCodeModal: React.FC<PasteCodeModalProps> = ({ open, onClose, onSubmit }) => {
  const [filePath, setFilePath] = useState('src/snippet.ts');
  const [content, setContent] = useState('');

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-[2px]">
      <div className="w-full max-w-xl rounded-2xl border border-zinc-200 dark:border-[#272D36] bg-white dark:bg-[#171B22] shadow-2xl p-5 space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <FileCode2 className="w-4 h-4 text-sky-500" />
            <h2 className="text-sm font-semibold text-zinc-950 dark:text-white">Paste Code</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-900 dark:hover:text-white cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!content.trim()) return;
            const clean = filePath.trim().replace(/^\/+/, '') || 'snippet.ts';
            onSubmit({
              path: clean,
              name: clean.split('/').pop() || clean,
              content,
              language: inferClientLanguage(clean),
              size: content.length,
              changed: true,
            });
            setContent('');
          }}
          className="space-y-3"
        >
          <div>
            <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300 mb-1">
              File path / name
            </label>
            <input
              type="text"
              value={filePath}
              onChange={(e) => setFilePath(e.target.value)}
              placeholder="src/authHandler.ts"
              className="w-full rounded-xl border border-zinc-200 dark:border-[#272D36] bg-zinc-50 dark:bg-[#111419] px-3 py-2 font-mono-dev text-xs text-zinc-900 dark:text-white focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300 mb-1">
              Source code
            </label>
            <textarea
              rows={10}
              required
              value={content}
              onChange={(e) => setContent(e.target.value)}
              placeholder="Paste TypeScript, JavaScript, Python, SQL, or configuration code..."
              className="w-full rounded-xl border border-zinc-200 dark:border-[#272D36] bg-zinc-50 dark:bg-[#111419] p-3 font-mono-dev text-xs text-zinc-900 dark:text-white focus:outline-none resize-y"
            />
          </div>

          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-2 rounded-xl text-xs font-medium text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-white/[0.06] cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={!content.trim()}
              className="px-4 py-2 rounded-xl bg-zinc-950 dark:bg-white text-white dark:text-zinc-950 text-xs font-medium hover:opacity-90 disabled:opacity-50 cursor-pointer"
            >
              Add to Workspace
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

interface ImportDiffModalProps {
  open: boolean;
  loading: boolean;
  error: string | null;
  onClose: () => void;
  onParseDiff: (diffText: string) => void;
  onSwitchToGitHubPr: () => void;
}

export const ImportDiffModal: React.FC<ImportDiffModalProps> = ({
  open,
  loading,
  error,
  onClose,
  onParseDiff,
  onSwitchToGitHubPr,
}) => {
  const [diffText, setDiffText] = useState('');

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-[2px]">
      <div className="w-full max-w-xl rounded-2xl border border-zinc-200 dark:border-[#272D36] bg-white dark:bg-[#171B22] shadow-2xl p-5 space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <GitPullRequest className="w-4 h-4 text-sky-500" />
            <h2 className="text-sm font-semibold text-zinc-950 dark:text-white">
              Import Pull Request or Code Diff
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-900 dark:hover:text-white cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex items-center justify-between rounded-xl border border-zinc-200/80 dark:border-white/[0.08] bg-zinc-50 dark:bg-[#141416] px-3 py-2.5 text-xs">
          <span className="text-zinc-600 dark:text-zinc-300">
            Have a GitHub Pull Request URL or number?
          </span>
          <button
            type="button"
            onClick={() => {
              onClose();
              onSwitchToGitHubPr();
            }}
            className="font-medium text-sky-600 dark:text-sky-400 hover:underline cursor-pointer"
          >
            Import GitHub PR
          </button>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            onParseDiff(diffText);
          }}
          className="space-y-3"
        >
          <div>
            <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300 mb-1">
              Paste unified git diff / patch
            </label>
            <textarea
              rows={9}
              required
              value={diffText}
              onChange={(e) => setDiffText(e.target.value)}
              placeholder={'diff --git a/src/api.ts b/src/api.ts\n--- a/src/api.ts\n+++ b/src/api.ts\n@@ -10,2 +10,3 @@\n+ const query = `SELECT * FROM users WHERE id = ${req.query.id}`;'}
              className="w-full rounded-xl border border-zinc-200 dark:border-[#272D36] bg-zinc-50 dark:bg-[#111419] p-3 font-mono-dev text-xs text-zinc-900 dark:text-white focus:outline-none resize-y"
            />
          </div>

          {error && (
            <p className="text-xs text-rose-600 dark:text-rose-400 bg-rose-500/10 border border-rose-500/20 rounded-xl px-3 py-2">
              {error}
            </p>
          )}

          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-2 rounded-xl text-xs font-medium text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-white/[0.06] cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={loading || !diffText.trim()}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-zinc-950 dark:bg-white text-white dark:text-zinc-950 text-xs font-medium hover:opacity-90 disabled:opacity-50 cursor-pointer"
            >
              {loading && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              <span>Load Changed Files</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

interface OpenProjectModalProps {
  open: boolean;
  projects: PrismProject[];
  onClose: () => void;
  onSelectProject: (project: PrismProject) => void;
}

export const OpenProjectModal: React.FC<OpenProjectModalProps> = ({
  open,
  projects,
  onClose,
  onSelectProject,
}) => {
  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-[2px]">
      <div className="w-full max-w-md rounded-2xl border border-zinc-200 dark:border-[#272D36] bg-white dark:bg-[#171B22] shadow-2xl p-5 space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <FolderKanban className="w-4 h-4 text-sky-500" />
            <h2 className="text-sm font-semibold text-zinc-950 dark:text-white">
              Open Existing Project
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-900 dark:hover:text-white cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {projects.length === 0 ? (
          <p className="text-xs text-zinc-500 dark:text-zinc-400 py-4 text-center">
            No saved projects yet. Create one in Projects or import a repository first.
          </p>
        ) : (
          <div className="max-h-72 overflow-y-auto space-y-1.5">
            {projects.map((proj) => (
              <button
                key={proj.id}
                type="button"
                onClick={() => {
                  onSelectProject(proj);
                  onClose();
                }}
                className="w-full text-left px-3.5 py-2.5 rounded-xl border border-zinc-200/80 dark:border-white/[0.08] hover:bg-zinc-100 dark:hover:bg-white/[0.06] transition-colors cursor-pointer"
              >
                <p className="text-xs font-semibold text-zinc-900 dark:text-white truncate">
                  {proj.name}
                </p>
                {proj.description && (
                  <p className="text-[11px] text-zinc-500 dark:text-zinc-400 truncate mt-0.5">
                    {proj.description}
                  </p>
                )}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};


function triggerBrowserDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function downloadSingleCodeFile(
  file: Pick<CodeProjectFile, 'path' | 'name' | 'content'>,
): void {
  const downloadName = (file.name || file.path.split('/').pop() || 'repaired-file.txt').trim();
  const blob = new Blob([file.content], { type: 'text/plain;charset=utf-8' });
  triggerBrowserDownload(blob, downloadName);
}

export function buildRepairedProjectZipBytes(files: CodeProjectFile[]): Uint8Array {
  const entries: Record<string, Uint8Array> = {};
  for (const file of files) {
    const cleanRelPath = file.path
      .replace(/\\/g, '/')
      .replace(/^\/+/, '')
      .replace(/\.\.\//g, '')
      .trim();
    if (!cleanRelPath) continue;
    entries[cleanRelPath] = strToU8(file.content);
  }
  return zipSync(entries, { level: 6 });
}

export function downloadProjectArchiveZip(
  files: CodeProjectFile[],
  archiveName = 'prism-repaired-project',
): string {
  const zipBytes = buildRepairedProjectZipBytes(files);
  const safeBase =
    archiveName
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'prism-repaired-project';
  const finalName = safeBase.endsWith('.zip') ? safeBase : `${safeBase}.zip`;
  const zipArrayBuffer = new Uint8Array(zipBytes).buffer;
  const blob = new Blob([zipArrayBuffer], { type: 'application/zip' });
  triggerBrowserDownload(blob, finalName);
  return finalName;
}
