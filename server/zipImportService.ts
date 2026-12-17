import crypto from 'node:crypto';
import { unzipSync } from 'fflate';
import type {
  ImportSourceType,
  ImportedFileEntry,
  ImportedWorkspaceDetail,
} from '../src/types/contracts.ts';

export const IMPORT_LIMITS = {
  MAX_ZIP_BYTES: 15 * 1024 * 1024, // 15 MB encoded archive
  MAX_UNCOMPRESSED_BYTES: 6 * 1024 * 1024, // 6 MB extracted source total
  MAX_ZIP_ENTRIES: 2000,
  MAX_FILES_PER_IMPORT: 250,
  MAX_FILE_BYTES: 220 * 1024, // 220 KB per source file
  MAX_DIFF_BYTES: 1500 * 1024, // 1.5 MB unified diff
};

const IGNORED_DIRECTORIES = new Set([
  'node_modules',
  '.git',
  '.next',
  '.nuxt',
  '.svelte-kit',
  'dist',
  'build',
  'coverage',
  '.turbo',
  '.cache',
  '.venv',
  'venv',
  '__pycache__',
  'target',
  'vendor',
]);

const BINARY_EXTENSIONS = new Set([
  'png',
  'jpg',
  'jpeg',
  'gif',
  'webp',
  'ico',
  'bmp',
  'tiff',
  'avif',
  'woff',
  'woff2',
  'ttf',
  'eot',
  'otf',
  'mp3',
  'wav',
  'ogg',
  'mp4',
  'webm',
  'mov',
  'pdf',
  'zip',
  'tar',
  'gz',
  'bz2',
  'xz',
  '7z',
  'rar',
  'exe',
  'dll',
  'so',
  'dylib',
  'bin',
  'class',
  'jar',
  'war',
  'wasm',
  'pyc',
  'sqlite',
  'db',
]);

const LOCKFILE_NAMES = new Set([
  'package-lock.json',
  'yarn.lock',
  'pnpm-lock.yaml',
  'bun.lockb',
  'composer.lock',
  'poetry.lock',
  'cargo.lock',
  'gemfile.lock',
]);

/**
 * Validates and normalizes archive or uploaded relative paths, rejecting any
 * zip-slip traversal (`..`), drive prefixes, leading slashes, or control characters.
 */
export function sanitizeArchivePath(rawPath: string): { ok: true; path: string } | { ok: false; reason: string } {
  const trimmed = String(rawPath || '').trim();
  if (!trimmed) {
    return { ok: false, reason: 'Empty file path rejected.' };
  }
  if (trimmed.includes('\0') || /[\u0001-\u001f]/.test(trimmed)) {
    return { ok: false, reason: `Unsafe control character in path: ${trimmed}` };
  }
  if (/^[a-zA-Z]:/.test(trimmed) || trimmed.startsWith('/') || trimmed.startsWith('\\')) {
    return { ok: false, reason: `Absolute path rejected (zip-slip protection): ${trimmed}` };
  }

  const normalized = trimmed.replace(/\\+/g, '/').replace(/\/+/g, '/').replace(/^\.\//, '');
  const segments = normalized.split('/').filter((s) => s.length > 0 && s !== '.');
  if (segments.length === 0) {
    return { ok: false, reason: 'Empty path segments.' };
  }
  for (const seg of segments) {
    if (seg === '..') {
      return { ok: false, reason: `Path traversal segment '..' rejected: ${trimmed}` };
    }
  }
  return { ok: true, path: segments.join('/') };
}

/**
 * Returns a human-readable skip reason if a file should be excluded for security
 * (secrets, keys, .env) or build/binary bloat, or null if safe to include.
 */
export function checkFileExclusionReason(normalizedPath: string): string | null {
  const parts = normalizedPath.toLowerCase().split('/');
  for (let i = 0; i < parts.length - 1; i++) {
    if (IGNORED_DIRECTORIES.has(parts[i])) {
      return `Excluded generated/vendor directory (${parts[i]})`;
    }
  }

  const baseName = parts[parts.length - 1];
  if (!baseName) return 'Empty filename';

  // Protect secrets, private keys, and credentials from AI/prompt exposure
  if (
    baseName === '.env' ||
    (baseName.startsWith('.env.') &&
      !baseName.endsWith('.example') &&
      !baseName.endsWith('.sample') &&
      !baseName.endsWith('.template'))
  ) {
    return `Sensitive environment file excluded (${baseName})`;
  }

  if (
    baseName === '.npmrc' ||
    baseName === '.netrc' ||
    baseName === '.pypirc' ||
    baseName.startsWith('id_rsa') ||
    baseName.startsWith('id_ed25519') ||
    baseName.startsWith('id_dsa') ||
    baseName.endsWith('.pem') ||
    baseName.endsWith('.key') ||
    baseName.endsWith('.p12') ||
    baseName.endsWith('.pfx') ||
    baseName.endsWith('.jks') ||
    baseName.endsWith('.keystore') ||
    baseName.endsWith('.kdbx') ||
    (baseName.endsWith('.json') &&
      (baseName.includes('service-account') ||
        baseName.includes('serviceaccount') ||
        baseName.includes('credentials') ||
        baseName.includes('firebase-adminsdk'))) ||
    baseName === '.auth-secret'
  ) {
    return `Sensitive credential/key file excluded (${baseName})`;
  }

  if (LOCKFILE_NAMES.has(baseName)) {
    return `Lockfile excluded (${baseName})`;
  }

  const dotIdx = baseName.lastIndexOf('.');
  const ext = dotIdx >= 0 ? baseName.slice(dotIdx + 1) : '';
  if (ext && BINARY_EXTENSIONS.has(ext)) {
    return `Unsupported binary/media file (.${ext})`;
  }

  if (baseName.endsWith('.min.js') || baseName.endsWith('.min.css')) {
    return `Minified bundle excluded (${baseName})`;
  }

  return null;
}

export function detectLanguageFromPath(filePath: string): string {
  const lower = filePath.toLowerCase();
  const base = lower.split('/').pop() || lower;
  if (base === 'dockerfile') return 'dockerfile';
  if (base === 'makefile') return 'makefile';
  const ext = base.includes('.') ? base.split('.').pop() || '' : '';
  switch (ext) {
    case 'ts':
    case 'tsx':
      return 'typescript';
    case 'js':
    case 'jsx':
    case 'mjs':
    case 'cjs':
      return 'javascript';
    case 'py':
      return 'python';
    case 'go':
      return 'go';
    case 'rs':
      return 'rust';
    case 'java':
      return 'java';
    case 'kt':
    case 'kts':
      return 'kotlin';
    case 'rb':
      return 'ruby';
    case 'php':
      return 'php';
    case 'cs':
      return 'csharp';
    case 'cpp':
    case 'cc':
    case 'c':
    case 'h':
    case 'hpp':
      return 'cpp';
    case 'sql':
      return 'sql';
    case 'json':
      return 'json';
    case 'yaml':
    case 'yml':
      return 'yaml';
    case 'html':
    case 'htm':
      return 'html';
    case 'css':
    case 'scss':
    case 'sass':
      return 'css';
    case 'md':
    case 'mdx':
      return 'markdown';
    case 'sh':
    case 'bash':
    case 'zsh':
    case 'ps1':
      return 'shell';
    case 'diff':
    case 'patch':
      return 'diff';
    default:
      return 'text';
  }
}

function isProbablyBinaryBuffer(bytes: Uint8Array): boolean {
  const sampleLen = Math.min(bytes.length, 4096);
  let suspicious = 0;
  for (let i = 0; i < sampleLen; i++) {
    const b = bytes[i];
    if (b === 0) return true;
    if (b < 7 || (b > 14 && b < 32 && b !== 27)) {
      suspicious += 1;
    }
  }
  return sampleLen > 0 && suspicious / sampleLen > 0.08;
}

function deduplicatePath(candidate: string, seen: Set<string>): string {
  if (!seen.has(candidate)) {
    seen.add(candidate);
    return candidate;
  }
  const slashIdx = candidate.lastIndexOf('/');
  const dir = slashIdx >= 0 ? candidate.slice(0, slashIdx + 1) : '';
  const name = slashIdx >= 0 ? candidate.slice(slashIdx + 1) : candidate;
  const dotIdx = name.lastIndexOf('.');
  const stem = dotIdx > 0 ? name.slice(0, dotIdx) : name;
  const ext = dotIdx > 0 ? name.slice(dotIdx) : '';
  let counter = 2;
  while (true) {
    const next = `${dir}${stem} (${counter})${ext}`;
    if (!seen.has(next)) {
      seen.add(next);
      return next;
    }
    counter += 1;
  }
}

function stripCommonZipRootFolder(paths: string[]): string {
  if (paths.length < 2) return '';
  const firstSegments = paths.map((p) => {
    const idx = p.indexOf('/');
    return idx > 0 ? p.slice(0, idx) : '';
  });
  const candidate = firstSegments[0];
  if (!candidate) return '';
  if (firstSegments.every((seg) => seg === candidate)) {
    return `${candidate}/`;
  }
  return '';
}

export function buildImportedEntry(
  rawPath: string,
  text: string,
  seen: Set<string>,
  options?: {
    status?: ImportedFileEntry['status'];
    patch?: string;
  },
): ImportedFileEntry {
  const uniquePath = deduplicatePath(rawPath, seen);
  const normalizedText = text.replace(/\r\n/g, '\n');
  const maxChars = IMPORT_LIMITS.MAX_FILE_BYTES;
  const truncated = normalizedText.length > maxChars;
  const content = truncated
    ? `${normalizedText.slice(0, maxChars)}\n// [Truncated at ${maxChars} chars by PRISM AI import guard]`
    : normalizedText;
  const lines = content ? content.split('\n').length : 0;

  return {
    path: uniquePath,
    language: detectLanguageFromPath(uniquePath),
    size: Buffer.byteLength(content, 'utf8'),
    lines,
    status: options?.status ?? 'unchanged',
    content,
    ...(options?.patch ? { patch: options.patch } : {}),
    ...(truncated ? { truncated: true } : {}),
  };
}

export class ImportValidationError extends Error {
  readonly statusCode: number;
  constructor(message: string, statusCode = 400) {
    super(message);
    this.statusCode = statusCode;
  }
}

/**
 * Safely decodes base64 ZIP bytes with strict zip-slip, decompression size,
 * entry count, binary, and secret exclusion protections.
 */
export function extractZipImport(params: {
  userId: string;
  archiveName: string;
  base64Zip: string;
}): ImportedWorkspaceDetail {
  const rawBase64 = String(params.base64Zip || '').replace(/^data:[^;]+;base64,/, '').trim();
  if (!rawBase64) {
    throw new ImportValidationError('No ZIP archive payload provided.');
  }

  const zipBytes = Buffer.from(rawBase64, 'base64');
  if (zipBytes.length === 0) {
    throw new ImportValidationError('Uploaded ZIP archive is empty.');
  }
  if (zipBytes.length > IMPORT_LIMITS.MAX_ZIP_BYTES) {
    throw new ImportValidationError(
      `ZIP archive exceeds the 15 MB limit (${(zipBytes.length / (1024 * 1024)).toFixed(1)} MB).`,
      413,
    );
  }

  // Verify ZIP magic bytes (PK\x03\x04 or empty archive PK\x05\x06)
  if (!(zipBytes[0] === 0x50 && zipBytes[1] === 0x4b)) {
    throw new ImportValidationError('Invalid ZIP file signature.');
  }

  let totalDecodedBytes = 0;
  let inspectedCount = 0;
  let entries: Record<string, Uint8Array>;
  try {
    entries = unzipSync(new Uint8Array(zipBytes), {
      filter(file) {
        inspectedCount += 1;
        if (inspectedCount > IMPORT_LIMITS.MAX_ZIP_ENTRIES) {
          throw new ImportValidationError(
            `ZIP archive has too many entries (max ${IMPORT_LIMITS.MAX_ZIP_ENTRIES}).`,
            413,
          );
        }
        if (file.originalSize > IMPORT_LIMITS.MAX_FILE_BYTES * 4) {
          return false;
        }
        return !file.name.endsWith('/');
      },
    });
  } catch (err) {
    if (err instanceof ImportValidationError) throw err;
    throw new ImportValidationError(
      err instanceof Error ? `Failed to read ZIP archive: ${err.message}` : 'Corrupt or unsupported ZIP archive.',
    );
  }

  const rawNames = Object.keys(entries);
  const safePairs: Array<{ safePath: string; bytes: Uint8Array }> = [];
  const skippedReasons: string[] = [];
  let totalFilesSeen = 0;

  for (const name of rawNames) {
    if (name.endsWith('/')) continue;
    totalFilesSeen += 1;
    const pathCheck = sanitizeArchivePath(name);
    if (!pathCheck.ok) {
      skippedReasons.push(pathCheck.reason);
      continue;
    }
    safePairs.push({ safePath: pathCheck.path, bytes: entries[name] });
  }

  const commonPrefix = stripCommonZipRootFolder(safePairs.map((p) => p.safePath));
  const files: ImportedFileEntry[] = [];
  const seenPaths = new Set<string>();
  const decoder = new TextDecoder('utf-8', { fatal: false });

  for (const pair of safePairs) {
    const relativePath = commonPrefix && pair.safePath.startsWith(commonPrefix)
      ? pair.safePath.slice(commonPrefix.length)
      : pair.safePath;
    if (!relativePath) continue;

    const exclusion = checkFileExclusionReason(relativePath);
    if (exclusion) {
      if (skippedReasons.length < 30) skippedReasons.push(`${relativePath}: ${exclusion}`);
      continue;
    }

    if (pair.bytes.length > IMPORT_LIMITS.MAX_FILE_BYTES) {
      if (skippedReasons.length < 30) {
        skippedReasons.push(`${relativePath}: File exceeds ${Math.round(IMPORT_LIMITS.MAX_FILE_BYTES / 1024)} KB limit`);
      }
      continue;
    }

    if (isProbablyBinaryBuffer(pair.bytes)) {
      if (skippedReasons.length < 30) {
        skippedReasons.push(`${relativePath}: Binary content detected`);
      }
      continue;
    }

    totalDecodedBytes += pair.bytes.length;
    if (totalDecodedBytes > IMPORT_LIMITS.MAX_UNCOMPRESSED_BYTES) {
      skippedReasons.push('Reached 6 MB extracted source safety cap; remaining files skipped.');
      break;
    }

    if (files.length >= IMPORT_LIMITS.MAX_FILES_PER_IMPORT) {
      skippedReasons.push(`Reached ${IMPORT_LIMITS.MAX_FILES_PER_IMPORT}-file safety cap; remaining files skipped.`);
      break;
    }

    const decoded = decoder.decode(pair.bytes);
    files.push(buildImportedEntry(relativePath, decoded, seenPaths));
  }

  if (files.length === 0) {
    throw new ImportValidationError(
      skippedReasons[0] || 'No readable source files were found inside the ZIP archive.',
    );
  }

  const now = new Date().toISOString();
  return {
    id: `imp_${crypto.randomUUID()}`,
    userId: params.userId,
    sourceType: 'zip',
    label: (params.archiveName || 'archive.zip').replace(/\.zip$/i, ''),
    totalFiles: totalFilesSeen,
    includedFiles: files.length,
    skippedFiles: Math.max(0, totalFilesSeen - files.length),
    skippedReasons: skippedReasons.slice(0, 20),
    totalBytes: files.reduce((acc, f) => acc + f.size, 0),
    files,
    createdAt: now,
    updatedAt: now,
  };
}

/**
 * Validates and ingests individual uploaded source files cleanly.
 */
export function buildIndividualFilesImport(params: {
  userId: string;
  label?: string;
  sourceType?: ImportSourceType;
  files: Array<{ name: string; content: string }>;
}): ImportedWorkspaceDetail {
  if (!Array.isArray(params.files) || params.files.length === 0) {
    throw new ImportValidationError('At least one source file is required.');
  }

  const files: ImportedFileEntry[] = [];
  const skippedReasons: string[] = [];
  const seen = new Set<string>();
  let totalBytes = 0;

  for (const item of params.files.slice(0, IMPORT_LIMITS.MAX_FILES_PER_IMPORT)) {
    const pathCheck = sanitizeArchivePath(item.name || 'untitled.ts');
    if (!pathCheck.ok) {
      skippedReasons.push(pathCheck.reason);
      continue;
    }
    const exclusion = checkFileExclusionReason(pathCheck.path);
    if (exclusion) {
      skippedReasons.push(`${pathCheck.path}: ${exclusion}`);
      continue;
    }
    const rawContent = typeof item.content === 'string' ? item.content : '';
    if (Buffer.byteLength(rawContent, 'utf8') > IMPORT_LIMITS.MAX_FILE_BYTES * 2) {
      skippedReasons.push(`${pathCheck.path}: Exceeds single-file size limit`);
      continue;
    }
    const entry = buildImportedEntry(pathCheck.path, rawContent, seen);
    totalBytes += entry.size;
    if (totalBytes > IMPORT_LIMITS.MAX_UNCOMPRESSED_BYTES) {
      skippedReasons.push('Total import size exceeded 6 MB limit.');
      break;
    }
    files.push(entry);
  }

  if (files.length === 0) {
    throw new ImportValidationError(
      skippedReasons[0] || 'No valid source files remained after security and format filtering.',
    );
  }

  const now = new Date().toISOString();
  return {
    id: `imp_${crypto.randomUUID()}`,
    userId: params.userId,
    sourceType: params.sourceType ?? 'files',
    label:
      params.label?.trim() ||
      (files.length === 1 ? files[0].path : `${files.length} uploaded source files`),
    totalFiles: params.files.length,
    includedFiles: files.length,
    skippedFiles: Math.max(0, params.files.length - files.length),
    skippedReasons: skippedReasons.slice(0, 20),
    totalBytes,
    files,
    createdAt: now,
    updatedAt: now,
  };
}

/**
 * Parses a git unified diff (`diff --git a/... b/...` or `--- / +++` patches) into
 * structured file entries so agents and the UI highlight exact lines.
 */
export function parseUnifiedDiffImport(params: {
  userId: string;
  label?: string;
  rawDiff: string;
}): ImportedWorkspaceDetail {
  const raw = String(params.rawDiff || '').replace(/\r\n/g, '\n').trim();
  if (!raw) {
    throw new ImportValidationError('Diff content cannot be empty.');
  }
  if (Buffer.byteLength(raw, 'utf8') > IMPORT_LIMITS.MAX_DIFF_BYTES) {
    throw new ImportValidationError('Diff exceeds 1.5 MB limit.', 413);
  }

  const lines = raw.split('\n');
  const sections: Array<{ filePath: string; patchLines: string[]; status: ImportedFileEntry['status'] }> = [];
  let current: { filePath: string; patchLines: string[]; status: ImportedFileEntry['status'] } | null = null;

  for (const line of lines) {
    const gitMatch = /^diff --git a\/(.+?) b\/(.+)$/.exec(line);
    if (gitMatch) {
      if (current) sections.push(current);
      current = {
        filePath: gitMatch[2] || gitMatch[1],
        patchLines: [line],
        status: 'modified',
      };
      continue;
    }

    const plusMatch = /^\+\+\+\s+(?:b\/)?(.+)$/.exec(line);
    if (plusMatch && !current) {
      const candidate = plusMatch[1].trim();
      if (candidate !== '/dev/null') {
        current = {
          filePath: candidate,
          patchLines: [line],
          status: 'modified',
        };
        continue;
      }
    }

    if (current) {
      if (/^new file mode/.test(line)) current.status = 'added';
      else if (/^deleted file mode/.test(line)) current.status = 'removed';
      else if (/^rename to\s+(.+)$/.test(line)) {
        const rm = /^rename to\s+(.+)$/.exec(line);
        if (rm) {
          current.filePath = rm[1].trim();
          current.status = 'renamed';
        }
      }
      current.patchLines.push(line);
    }
  }
  if (current) sections.push(current);

  const files: ImportedFileEntry[] = [];
  const skippedReasons: string[] = [];
  const seen = new Set<string>();

  if (sections.length === 0) {
    // Fallback: single-patch diff without standard git headers
    files.push(
      buildImportedEntry('changes.diff', raw, seen, {
        status: 'modified',
        patch: raw,
      }),
    );
  } else {
    for (const sec of sections.slice(0, IMPORT_LIMITS.MAX_FILES_PER_IMPORT)) {
      const pathCheck = sanitizeArchivePath(sec.filePath);
      if (!pathCheck.ok) {
        skippedReasons.push(pathCheck.reason);
        continue;
      }
      const exclusion = checkFileExclusionReason(pathCheck.path);
      if (exclusion) {
        skippedReasons.push(`${pathCheck.path}: ${exclusion}`);
        continue;
      }
      const patchText = sec.patchLines.join('\n');
      // Reconstruct added/context lines cleanly so line inspection and static analyzers have clean code
      const reconstructedLines: string[] = [];
      for (const pl of sec.patchLines) {
        if (
          pl.startsWith('diff --git') ||
          pl.startsWith('index ') ||
          pl.startsWith('--- ') ||
          pl.startsWith('+++ ') ||
          pl.startsWith('new file') ||
          pl.startsWith('deleted file')
        ) {
          continue;
        }
        if (pl.startsWith('@@')) {
          reconstructedLines.push(`// ${pl}`);
        } else if (pl.startsWith('+')) {
          reconstructedLines.push(pl.slice(1));
        } else if (pl.startsWith(' ')) {
          reconstructedLines.push(pl.slice(1));
        }
      }
      const cleanCode = reconstructedLines.length > 0 ? reconstructedLines.join('\n') : patchText;
      files.push(
        buildImportedEntry(pathCheck.path, cleanCode, seen, {
          status: sec.status,
          patch: patchText,
        }),
      );
    }
  }

  if (files.length === 0) {
    throw new ImportValidationError(skippedReasons[0] || 'No valid changed files in diff.');
  }

  const now = new Date().toISOString();
  return {
    id: `imp_${crypto.randomUUID()}`,
    userId: params.userId,
    sourceType: 'diff',
    label: params.label?.trim() || `Diff (${files.length} file${files.length === 1 ? '' : 's'})`,
    totalFiles: sections.length || 1,
    includedFiles: files.length,
    skippedFiles: skippedReasons.length,
    skippedReasons: skippedReasons.slice(0, 20),
    totalBytes: files.reduce((sum, f) => sum + f.size, 0),
    files,
    rawDiff: raw.slice(0, 60000),
    createdAt: now,
    updatedAt: now,
  };
}
