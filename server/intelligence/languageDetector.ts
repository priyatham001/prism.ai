import path from 'node:path';
import type { DetectionReason, LanguageSupportStatus } from './types.ts';

const BINARY_EXTENSIONS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.ico',
  '.bmp',
  '.tiff',
  '.svgz',
  '.woff',
  '.woff2',
  '.ttf',
  '.otf',
  '.eot',
  '.mp3',
  '.mp4',
  '.wav',
  '.avi',
  '.mov',
  '.webm',
  '.pdf',
  '.zip',
  '.gz',
  '.tar',
  '.tgz',
  '.rar',
  '.7z',
  '.jar',
  '.war',
  '.exe',
  '.dll',
  '.so',
  '.dylib',
  '.bin',
  '.dat',
  '.wasm',
  '.pyc',
  '.class',
  '.o',
  '.a',
  '.sqlite',
  '.db',
  '.DS_Store',
]);

const EXTENSION_LANGUAGE_MAP: Record<string, string> = {
  '.ts': 'typescript',
  '.mts': 'typescript',
  '.cts': 'typescript',
  '.tsx': 'tsx',
  '.js': 'javascript',
  '.mjs': 'javascript',
  '.cjs': 'javascript',
  '.jsx': 'jsx',
  '.json': 'json',
  '.jsonc': 'json',
  '.py': 'python',
  '.pyw': 'python',
  '.sql': 'sql',
  '.html': 'html',
  '.htm': 'html',
  '.vue': 'html',
  '.svelte': 'html',
  '.css': 'css',
  '.scss': 'css',
  '.less': 'css',
  '.yml': 'yaml',
  '.yaml': 'yaml',
  '.md': 'markdown',
  '.mdx': 'markdown',
  '.sh': 'bash',
  '.bash': 'bash',
  '.zsh': 'bash',
  '.xml': 'xml',
  '.toml': 'toml',
  '.go': 'go',
  '.rs': 'rust',
  '.java': 'java',
  '.kt': 'kotlin',
  '.kts': 'kotlin',
  '.cs': 'csharp',
  '.swift': 'swift',
  '.scala': 'scala',
  '.dart': 'dart',
  '.rb': 'ruby',
  '.php': 'php',
  '.c': 'c',
  '.h': 'c',
  '.cpp': 'cpp',
  '.cc': 'cpp',
  '.cxx': 'cpp',
  '.hpp': 'cpp',
  '.hh': 'cpp',
  '.txt': 'text',
  '.env': 'text',
};

const FULL_AST_SUPPORTED_LANGUAGES = new Set([
  'typescript',
  'tsx',
  'javascript',
  'jsx',
  'json',
]);

const PARTIAL_SUPPORTED_LANGUAGES = new Set([
  'python',
  'sql',
  'html',
  'css',
  'yaml',
  'markdown',
  'bash',
  'dockerfile',
  'xml',
  'text',
  'toml',
]);

export function hasBinarySignature(filePath: string, sample?: Buffer | string): boolean {
  const ext = path.posix.extname(filePath.toLowerCase());
  if (BINARY_EXTENSIONS.has(ext)) {
    return true;
  }
  if (!sample) return false;

  if (Buffer.isBuffer(sample)) {
    const inspectLen = Math.min(sample.length, 8192);
    if (inspectLen === 0) return false;
    let suspiciousControl = 0;
    for (let i = 0; i < inspectLen; i += 1) {
      const byte = sample[i];
      if (byte === 0) return true;
      if (byte < 7 || (byte > 13 && byte < 32 && byte !== 27)) {
        suspiciousControl += 1;
      }
    }
    return suspiciousControl / inspectLen > 0.12;
  }

  const slice = sample.slice(0, 8192);
  if (slice.includes('\u0000')) return true;
  let ctrl = 0;
  for (let i = 0; i < slice.length; i += 1) {
    const code = slice.charCodeAt(i);
    if (code < 7 || (code > 13 && code < 32 && code !== 27)) {
      ctrl += 1;
    }
  }
  return slice.length > 0 && ctrl / slice.length > 0.12;
}

export function getLanguageSupportStatus(
  language: string,
  hasParseError = false,
): LanguageSupportStatus {
  if (hasParseError) {
    return 'parse_failed';
  }
  if (FULL_AST_SUPPORTED_LANGUAGES.has(language)) {
    return 'supported';
  }
  if (PARTIAL_SUPPORTED_LANGUAGES.has(language)) {
    return 'partially_supported';
  }
  return 'unsupported';
}

export function detectLanguage(
  filePath: string,
  contentSample?: Buffer | string,
): {
  language: string;
  extension: string;
  isBinary: boolean;
  reason: DetectionReason;
  supportStatus: LanguageSupportStatus;
} {
  const normalized = filePath.replace(/\\/g, '/');
  const baseName = path.posix.basename(normalized).toLowerCase();
  const ext = path.posix.extname(baseName);

  if (hasBinarySignature(normalized, contentSample)) {
    return {
      language: 'binary',
      extension: ext,
      isBinary: true,
      reason: 'binary_signature',
      supportStatus: 'unsupported',
    };
  }

  if (baseName === 'dockerfile' || baseName.startsWith('dockerfile.')) {
    return {
      language: 'dockerfile',
      extension: ext,
      isBinary: false,
      reason: 'filename',
      supportStatus: getLanguageSupportStatus('dockerfile'),
    };
  }

  if (baseName === 'package.json' || baseName === 'tsconfig.json' || baseName === '.eslintrc.json') {
    return {
      language: 'json',
      extension: ext || '.json',
      isBinary: false,
      reason: 'filename',
      supportStatus: getLanguageSupportStatus('json'),
    };
  }

  if (baseName === 'requirements.txt' || /^requirements[-_.].+\.txt$/i.test(baseName)) {
    return {
      language: 'python',
      extension: ext || '.txt',
      isBinary: false,
      reason: 'filename',
      supportStatus: 'partially_supported',
    };
  }

  if (ext && EXTENSION_LANGUAGE_MAP[ext]) {
    const language = EXTENSION_LANGUAGE_MAP[ext];
    return {
      language,
      extension: ext,
      isBinary: false,
      reason: 'extension',
      supportStatus: getLanguageSupportStatus(language),
    };
  }

  // Deterministic content indicator checks for extensionless executables / scripts
  const textSample =
    typeof contentSample === 'string'
      ? contentSample.slice(0, 512)
      : Buffer.isBuffer(contentSample)
        ? contentSample.subarray(0, 512).toString('utf8')
        : '';

  if (textSample.startsWith('#!')) {
    const firstLine = textSample.split(/\r?\n/)[0].toLowerCase();
    if (firstLine.includes('node') || firstLine.includes('deno') || firstLine.includes('bun')) {
      return {
        language: 'javascript',
        extension: ext,
        isBinary: false,
        reason: 'content_indicator',
        supportStatus: getLanguageSupportStatus('javascript'),
      };
    }
    if (firstLine.includes('tsx') || firstLine.includes('ts-node')) {
      return {
        language: 'typescript',
        extension: ext,
        isBinary: false,
        reason: 'content_indicator',
        supportStatus: getLanguageSupportStatus('typescript'),
      };
    }
    if (firstLine.includes('python')) {
      return {
        language: 'python',
        extension: ext,
        isBinary: false,
        reason: 'content_indicator',
        supportStatus: getLanguageSupportStatus('python'),
      };
    }
    if (firstLine.includes('sh') || firstLine.includes('bash') || firstLine.includes('zsh')) {
      return {
        language: 'bash',
        extension: ext,
        isBinary: false,
        reason: 'content_indicator',
        supportStatus: getLanguageSupportStatus('bash'),
      };
    }
  }

  return {
    language: 'unknown',
    extension: ext,
    isBinary: false,
    reason: 'extension',
    supportStatus: 'unsupported',
  };
}
