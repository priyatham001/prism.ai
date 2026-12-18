import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { detectLanguage, hasBinarySignature } from './languageDetector.ts';
import type {
  MemoryCodeFileInput,
  RepositoryScanOptions,
  ScannedFileEntry,
} from './types.ts';

export const DEFAULT_IGNORED_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  '.next',
  '.nuxt',
  '.svelte-kit',
  '.output',
  '.vercel',
  'coverage',
  '__pycache__',
  '__macosx',
  'vendor',
  '.venv',
  'venv',
  'target',
  '.turbo',
  '.cache',
  'out',
]);

const LOCKFILE_FILENAMES = new Set([
  'package-lock.json',
  'npm-shrinkwrap.json',
  'yarn.lock',
  'pnpm-lock.yaml',
  'bun.lockb',
  'poetry.lock',
  'pipfile.lock',
]);

const IGNORED_FILENAMES = new Set([
  '.ds_store',
  'thumbs.db',
]);

const DEFAULT_MAX_FILES = Math.max(100, Number.parseInt(process.env.PRISM_MAX_UPLOAD_FILES || '2500', 10) || 2500);
const DEFAULT_MAX_FILE_BYTES = Math.max(64 * 1024, (Number.parseInt(process.env.PRISM_MAX_SINGLE_FILE_KB || '1024', 10) || 1024) * 1024);
const DEFAULT_MAX_TOTAL_BYTES = Math.max(
  16 * 1024 * 1024,
  (Number.parseInt(process.env.PRISM_MAX_UPLOAD_DECOMPRESSED_MB || '64', 10) || 64) * 1024 * 1024,
);

export interface RepositoryScanOutput {
  rootLabel: string;
  mode: 'directory' | 'in_memory';
  entries: ScannedFileEntry[];
  truncated: boolean;
  warnings: string[];
  ignoredFiles: number;
  binaryFilesSkipped: number;
  oversizedFilesSkipped: number;
  unreadableFiles: number;
}

export function normalizePosixPath(rawPath: string): string | null {
  if (!rawPath || rawPath.includes('\u0000')) return null;
  if (/^[a-zA-Z]:/.test(rawPath)) return null;
  const slashNorm = rawPath.trim().replace(/\\/g, '/').replace(/^\/+/, '');
  if (!slashNorm) return null;
  const parts = slashNorm.split('/').filter((seg) => seg.length > 0 && seg !== '.');
  if (parts.length === 0 || parts.some((seg) => seg === '..')) {
    return null;
  }
  return parts.join('/');
}

export function isIgnoredPath(
  relPosixPath: string,
  extraIgnoredDirs?: Set<string>,
  includeLockfiles = false,
): boolean {
  const parts = relPosixPath.split('/');
  for (let i = 0; i < parts.length - 1; i += 1) {
    const segLower = parts[i].toLowerCase();
    if (DEFAULT_IGNORED_DIRS.has(segLower) || extraIgnoredDirs?.has(segLower)) {
      return true;
    }
  }
  const baseLower = (parts[parts.length - 1] || '').toLowerCase();
  if (!baseLower) return true;
  if (IGNORED_FILENAMES.has(baseLower)) return true;
  if (!includeLockfiles && LOCKFILE_FILENAMES.has(baseLower)) return true;
  if (
    baseLower.endsWith('.min.js') ||
    baseLower.endsWith('.min.css') ||
    baseLower.endsWith('.map')
  ) {
    return true;
  }
  return false;
}

function sha256BufferOrString(input: Buffer | string): string {
  return crypto.createHash('sha256').update(input).digest('hex');
}

function countLines(text: string): number {
  if (!text) return 0;
  return text.split(/\r\n|\r|\n/).length;
}

export async function scanDirectoryRepository(
  rootDir: string,
  options: RepositoryScanOptions = {},
): Promise<RepositoryScanOutput> {
  const maxFiles = Math.max(1, options.maxFiles ?? DEFAULT_MAX_FILES);
  const maxFileBytes = Math.max(1024, options.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES);
  const maxTotalBytes = Math.max(maxFileBytes, options.maxTotalBytes ?? DEFAULT_MAX_TOTAL_BYTES);
  const extraIgnoredDirs = new Set(
    (options.extraIgnoredDirs || []).map((d) => d.trim().toLowerCase()).filter(Boolean),
  );

  const warnings: string[] = [];
  const entries: ScannedFileEntry[] = [];
  let truncated = false;
  let ignoredFiles = 0;
  let binaryFilesSkipped = 0;
  let oversizedFilesSkipped = 0;
  let unreadableFiles = 0;
  let totalLoadedBytes = 0;

  let realRoot: string;
  try {
    realRoot = await fs.realpath(rootDir);
    const rootStat = await fs.stat(realRoot);
    if (!rootStat.isDirectory()) {
      return {
        rootLabel: options.rootLabel || path.basename(rootDir) || 'repository',
        mode: 'directory',
        entries: [],
        truncated: false,
        warnings: [`Target path "${rootDir}" is not a directory.`],
        ignoredFiles: 0,
        binaryFilesSkipped: 0,
        oversizedFilesSkipped: 0,
        unreadableFiles: 1,
      };
    }
  } catch (err) {
    return {
      rootLabel: options.rootLabel || path.basename(rootDir) || 'repository',
      mode: 'directory',
      entries: [],
      truncated: false,
      warnings: [
        `Unable to open repository root: ${err instanceof Error ? err.message : 'unknown error'}`,
      ],
      ignoredFiles: 0,
      binaryFilesSkipped: 0,
      oversizedFilesSkipped: 0,
      unreadableFiles: 1,
    };
  }

  const rootLabel = options.rootLabel || path.basename(realRoot) || 'repository';
  const isInsideRoot = (candidateRealPath: string): boolean => {
    const normRoot = realRoot.endsWith(path.sep) ? realRoot : `${realRoot}${path.sep}`;
    return candidateRealPath === realRoot || candidateRealPath.startsWith(normRoot);
  };

  async function walk(currentDir: string, relPrefix: string): Promise<void> {
    if (entries.length >= maxFiles) {
      truncated = true;
      return;
    }

    let dirents;
    try {
      dirents = await fs.readdir(currentDir, { withFileTypes: true });
    } catch (err) {
      unreadableFiles += 1;
      warnings.push(
        `Unreadable directory "${relPrefix || '.'}": ${err instanceof Error ? err.message : 'permission denied'}`,
      );
      return;
    }

    dirents.sort((a, b) => a.name.localeCompare(b.name));

    for (const dirent of dirents) {
      if (entries.length >= maxFiles) {
        truncated = true;
        break;
      }

      const relPath = relPrefix ? `${relPrefix}/${dirent.name}` : dirent.name;
      const absPath = path.join(currentDir, dirent.name);
      const nameLower = dirent.name.toLowerCase();

      if (dirent.isSymbolicLink()) {
        try {
          const resolvedLink = await fs.realpath(absPath);
          if (!isInsideRoot(resolvedLink)) {
            ignoredFiles += 1;
            warnings.push(`Skipped symlink escaping repository boundary: "${relPath}"`);
            continue;
          }
        } catch {
          unreadableFiles += 1;
          warnings.push(`Broken or unreadable symlink skipped: "${relPath}"`);
          continue;
        }
      }

      if (dirent.isDirectory()) {
        if (DEFAULT_IGNORED_DIRS.has(nameLower) || extraIgnoredDirs.has(nameLower)) {
          ignoredFiles += 1;
          continue;
        }
        await walk(absPath, relPath);
        continue;
      }

      if (!dirent.isFile() && !dirent.isSymbolicLink()) {
        continue;
      }

      if (isIgnoredPath(relPath, extraIgnoredDirs, Boolean(options.includeLockfiles))) {
        ignoredFiles += 1;
        continue;
      }

      const normRel = normalizePosixPath(relPath);
      if (!normRel) {
        ignoredFiles += 1;
        warnings.push(`Rejected unsafe path "${relPath}"`);
        continue;
      }

      let stat;
      try {
        stat = await fs.stat(absPath);
        const resolvedFile = await fs.realpath(absPath);
        if (!isInsideRoot(resolvedFile)) {
          ignoredFiles += 1;
          warnings.push(`Blocked path traversal outside root for "${normRel}"`);
          continue;
        }
      } catch (err) {
        unreadableFiles += 1;
        entries.push({
          path: normRel,
          name: path.posix.basename(normRel),
          extension: path.posix.extname(normRel).toLowerCase(),
          directory: path.posix.dirname(normRel) === '.' ? '' : path.posix.dirname(normRel),
          sizeBytes: 0,
          lineCount: 0,
          sha256: '',
          language: 'unknown',
          languageStatus: 'unsupported',
          detectionReason: 'unreadable',
          isBinary: false,
          skipped: true,
          skipReason: 'Unreadable file metadata',
          readError: err instanceof Error ? err.message : 'Unable to stat file',
        });
        continue;
      }

      const base = path.posix.basename(normRel);
      const dir = path.posix.dirname(normRel) === '.' ? '' : path.posix.dirname(normRel);
      const ext = path.posix.extname(normRel).toLowerCase();

      if (hasBinarySignature(normRel)) {
        binaryFilesSkipped += 1;
        entries.push({
          path: normRel,
          name: base,
          extension: ext,
          directory: dir,
          sizeBytes: stat.size,
          lineCount: 0,
          sha256: '',
          language: 'binary',
          languageStatus: 'unsupported',
          detectionReason: 'binary_signature',
          isBinary: true,
          skipped: true,
          skipReason: 'Binary file excluded by extension signature',
        });
        continue;
      }

      if (stat.size > maxFileBytes) {
        oversizedFilesSkipped += 1;
        const langProbe = detectLanguage(normRel);
        entries.push({
          path: normRel,
          name: base,
          extension: ext,
          directory: dir,
          sizeBytes: stat.size,
          lineCount: 0,
          sha256: '',
          language: langProbe.language,
          languageStatus: langProbe.supportStatus,
          detectionReason: 'oversized',
          isBinary: false,
          skipped: true,
          skipReason: `File size (${stat.size} bytes) exceeds limit (${maxFileBytes} bytes)`,
        });
        continue;
      }

      if (totalLoadedBytes + stat.size > maxTotalBytes) {
        truncated = true;
        warnings.push(`Reached maxTotalBytes (${maxTotalBytes}); remaining files truncated.`);
        break;
      }

      let rawBuffer: Buffer;
      try {
        rawBuffer = await fs.readFile(absPath);
      } catch (err) {
        unreadableFiles += 1;
        const langProbe = detectLanguage(normRel);
        entries.push({
          path: normRel,
          name: base,
          extension: ext,
          directory: dir,
          sizeBytes: stat.size,
          lineCount: 0,
          sha256: '',
          language: langProbe.language,
          languageStatus: langProbe.supportStatus,
          detectionReason: 'unreadable',
          isBinary: false,
          skipped: true,
          skipReason: 'Failed to read file contents',
          readError: err instanceof Error ? err.message : 'Read failed',
        });
        continue;
      }

      const detected = detectLanguage(normRel, rawBuffer);
      if (detected.isBinary) {
        binaryFilesSkipped += 1;
        entries.push({
          path: normRel,
          name: base,
          extension: ext,
          directory: dir,
          sizeBytes: rawBuffer.length,
          lineCount: 0,
          sha256: sha256BufferOrString(rawBuffer),
          language: 'binary',
          languageStatus: 'unsupported',
          detectionReason: 'binary_signature',
          isBinary: true,
          skipped: true,
          skipReason: 'Binary byte signature detected',
        });
        continue;
      }

      const textContent = rawBuffer.toString('utf8');
      totalLoadedBytes += rawBuffer.length;
      entries.push({
        path: normRel,
        name: base,
        extension: ext,
        directory: dir,
        sizeBytes: rawBuffer.length,
        lineCount: countLines(textContent),
        sha256: sha256BufferOrString(rawBuffer),
        language: detected.language,
        languageStatus: detected.supportStatus,
        detectionReason: detected.reason,
        isBinary: false,
        skipped: false,
        content: textContent,
      });
    }
  }

  await walk(realRoot, '');
  entries.sort((a, b) => a.path.localeCompare(b.path));

  return {
    rootLabel,
    mode: 'directory',
    entries,
    truncated,
    warnings,
    ignoredFiles,
    binaryFilesSkipped,
    oversizedFilesSkipped,
    unreadableFiles,
  };
}

export function scanMemoryFiles(
  files: MemoryCodeFileInput[],
  options: RepositoryScanOptions = {},
): RepositoryScanOutput {
  const maxFiles = Math.max(1, options.maxFiles ?? DEFAULT_MAX_FILES);
  const maxFileBytes = Math.max(1024, options.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES);
  const maxTotalBytes = Math.max(maxFileBytes, options.maxTotalBytes ?? DEFAULT_MAX_TOTAL_BYTES);
  const extraIgnoredDirs = new Set(
    (options.extraIgnoredDirs || []).map((d) => d.trim().toLowerCase()).filter(Boolean),
  );

  const warnings: string[] = [];
  const entries: ScannedFileEntry[] = [];
  const seenPaths = new Set<string>();
  let truncated = false;
  let ignoredFiles = 0;
  let binaryFilesSkipped = 0;
  let oversizedFilesSkipped = 0;
  let unreadableFiles = 0;
  let totalLoadedBytes = 0;

  const sortedInputs = [...files].sort((a, b) =>
    String(a?.path || '').localeCompare(String(b?.path || '')),
  );

  for (const raw of sortedInputs) {
    if (!raw || typeof raw.path !== 'string') {
      unreadableFiles += 1;
      warnings.push('Skipped malformed file input missing path.');
      continue;
    }

    const normRel = normalizePosixPath(raw.path);
    if (!normRel) {
      ignoredFiles += 1;
      warnings.push(`Rejected unsafe path "${raw.path}"`);
      continue;
    }

    if (seenPaths.has(normRel)) {
      continue;
    }
    seenPaths.add(normRel);

    if (isIgnoredPath(normRel, extraIgnoredDirs, Boolean(options.includeLockfiles))) {
      ignoredFiles += 1;
      continue;
    }

    if (entries.length >= maxFiles) {
      truncated = true;
      break;
    }

    const base = path.posix.basename(normRel);
    const dir = path.posix.dirname(normRel) === '.' ? '' : path.posix.dirname(normRel);
    const ext = path.posix.extname(normRel).toLowerCase();

    if (typeof raw.content !== 'string' && !Buffer.isBuffer(raw.content)) {
      unreadableFiles += 1;
      entries.push({
        path: normRel,
        name: base,
        extension: ext,
        directory: dir,
        sizeBytes: 0,
        lineCount: 0,
        sha256: '',
        language: 'unknown',
        languageStatus: 'unsupported',
        detectionReason: 'unreadable',
        isBinary: false,
        skipped: true,
        skipReason: 'Unsupported non-text file payload',
        readError: 'File content is neither string nor Buffer',
      });
      continue;
    }

    const rawBuf = Buffer.isBuffer(raw.content)
      ? raw.content
      : Buffer.from(raw.content, 'utf8');
    const sizeBytes = rawBuf.length;

    const detected = detectLanguage(normRel, raw.content);
    if (detected.isBinary) {
      binaryFilesSkipped += 1;
      entries.push({
        path: normRel,
        name: base,
        extension: ext,
        directory: dir,
        sizeBytes,
        lineCount: 0,
        sha256: sha256BufferOrString(rawBuf),
        language: 'binary',
        languageStatus: 'unsupported',
        detectionReason: 'binary_signature',
        isBinary: true,
        skipped: true,
        skipReason: 'Binary file excluded from source parsing',
      });
      continue;
    }

    if (sizeBytes > maxFileBytes) {
      oversizedFilesSkipped += 1;
      entries.push({
        path: normRel,
        name: base,
        extension: ext,
        directory: dir,
        sizeBytes,
        lineCount: 0,
        sha256: '',
        language: detected.language,
        languageStatus: detected.supportStatus,
        detectionReason: 'oversized',
        isBinary: false,
        skipped: true,
        skipReason: `File size (${sizeBytes} bytes) exceeds limit (${maxFileBytes} bytes)`,
      });
      continue;
    }

    if (totalLoadedBytes + sizeBytes > maxTotalBytes) {
      truncated = true;
      warnings.push(`Reached maxTotalBytes (${maxTotalBytes}); remaining files truncated.`);
      break;
    }

    const textContent = Buffer.isBuffer(raw.content) ? rawBuf.toString('utf8') : raw.content;
    totalLoadedBytes += sizeBytes;

    entries.push({
      path: normRel,
      name: base,
      extension: ext,
      directory: dir,
      sizeBytes,
      lineCount: countLines(textContent),
      sha256: sha256BufferOrString(rawBuf),
      language: detected.language,
      languageStatus: detected.supportStatus,
      detectionReason: detected.reason,
      isBinary: false,
      skipped: false,
      content: textContent,
      ...(typeof raw.changed === 'boolean' ? { changed: raw.changed } : {}),
      ...(Array.isArray(raw.changedLines) ? { changedLines: raw.changedLines } : {}),
    });
  }

  return {
    rootLabel: options.rootLabel || 'workspace',
    mode: 'in_memory',
    entries,
    truncated,
    warnings,
    ignoredFiles,
    binaryFilesSkipped,
    oversizedFilesSkipped,
    unreadableFiles,
  };
}
