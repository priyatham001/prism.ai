/**
 * Prompt ID: PRISM-PROMPT-ANTIGRAVITY-001
 * Standalone Public GitHub Contents Importer (Priyatham - Team CodeCatalysts)
 * Uses https://api.github.com/repos/{owner}/{repo}/contents with zero API keys or login.
 * Rejects private or unreachable repositories clearly without modifying existing GitHub UI.
 */

export interface PublicGitHubFile {
  name: string;
  path: string;
  size: number;
  code: string;
}

export interface PublicGitHubImportResult {
  owner: string;
  repo: string;
  repoUrl: string;
  files: PublicGitHubFile[];
  skippedFiles: string[];
}

interface GitHubContentItem {
  name: string;
  path: string;
  type: 'file' | 'dir' | 'symlink' | 'submodule';
  size?: number;
  download_url?: string | null;
  content?: string;
  encoding?: string;
}

const SKIPPED_EXTENSIONS = new Set([
  'png',
  'jpg',
  'jpeg',
  'gif',
  'webp',
  'ico',
  'pdf',
  'zip',
  'tar',
  'gz',
  'woff',
  'woff2',
  'ttf',
  'exe',
  'dll',
  'lock',
]);

function isExcludedPath(path: string): boolean {
  const lower = path.toLowerCase();
  const base = lower.split('/').pop() || lower;
  if (
    lower.includes('node_modules/') ||
    lower.includes('.git/') ||
    lower.includes('dist/') ||
    lower.includes('build/')
  ) {
    return true;
  }
  if (
    base === '.env' ||
    (base.startsWith('.env.') && !base.endsWith('.example')) ||
    base.endsWith('.pem') ||
    base.endsWith('.key')
  ) {
    return true;
  }
  const ext = base.includes('.') ? base.split('.').pop() || '' : '';
  return Boolean(ext && SKIPPED_EXTENSIONS.has(ext));
}

export function parsePublicGitHubRepoUrl(inputUrl: string): { owner: string; repo: string } {
  const trimmed = String(inputUrl || '').trim();
  if (!trimmed) {
    throw new Error('Please provide a public GitHub repository URL or owner/repo.');
  }

  let pathPart = trimmed;
  if (/^https?:\/\//i.test(trimmed)) {
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      throw new Error('Invalid GitHub repository URL.');
    }
    if (!/^(?:www\.)?github\.com$/i.test(parsed.hostname)) {
      throw new Error('Only github.com repository URLs are supported.');
    }
    pathPart = parsed.pathname.replace(/^\/+|\/+$/g, '');
  }

  const segments = pathPart.split('/').filter(Boolean);
  if (segments.length < 2) {
    throw new Error('Expected GitHub repository format: https://github.com/{owner}/{repo}');
  }

  const owner = segments[0];
  const repo = segments[1].replace(/\.git$/i, '');
  if (!/^[a-zA-Z0-9._-]+$/.test(owner) || !/^[a-zA-Z0-9._-]+$/.test(repo)) {
    throw new Error('Repository owner or name contains invalid characters.');
  }

  return { owner, repo };
}

function decodeBase64Utf8(rawBase64: string): string {
  const cleaned = rawBase64.replace(/\s+/g, '');
  const binary = atob(cleaned);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder('utf-8').decode(bytes);
}

/**
 * Fetches public repository file names & source code from GitHub REST /contents API.
 * No OAuth or credentials needed; rejects private/non-existent repositories explicitly.
 */
export async function importPublicGitHubRepo(
  repoUrl: string,
  options?: { maxFiles?: number; maxDepth?: number },
): Promise<PublicGitHubImportResult> {
  const { owner, repo } = parsePublicGitHubRepoUrl(repoUrl);
  const maxFiles = Math.min(40, Math.max(1, options?.maxFiles ?? 20));
  const maxDepth = Math.min(4, Math.max(0, options?.maxDepth ?? 2));

  // Verify repository is public before listing contents
  const repoMetaRes = await fetch(`https://api.github.com/repos/${owner}/${repo}`, {
    headers: { Accept: 'application/vnd.github+json' },
  });

  if (repoMetaRes.status === 401 || repoMetaRes.status === 403 || repoMetaRes.status === 404) {
    if (repoMetaRes.status === 403) {
      const body = (await repoMetaRes.json().catch(() => ({}))) as { message?: string };
      if (/rate limit/i.test(body.message || '')) {
        throw new Error('GitHub public API rate limit reached. Try again shortly.');
      }
    }
    throw new Error(
      `Repository "${owner}/${repo}" is private or unavailable without authentication. Public repositories only are supported.`,
    );
  }

  if (!repoMetaRes.ok) {
    throw new Error(`Failed to reach GitHub API (HTTP ${repoMetaRes.status}).`);
  }

  const repoMeta = (await repoMetaRes.json()) as { private?: boolean };
  if (repoMeta.private) {
    throw new Error(`Repository "${owner}/${repo}" is private. Public repositories only are supported.`);
  }

  const files: PublicGitHubFile[] = [];
  const skippedFiles: string[] = [];

  async function walkContents(dirPath: string, depth: number): Promise<void> {
    if (files.length >= maxFiles) return;
    const encoded = dirPath
      ? `/${dirPath.split('/').map((s) => encodeURIComponent(s)).join('/')}`
      : '';
    const res = await fetch(`https://api.github.com/repos/${owner}/${repo}/contents${encoded}`, {
      headers: { Accept: 'application/vnd.github+json' },
    });
    if (!res.ok) {
      throw new Error(`Unable to list repository contents (HTTP ${res.status}).`);
    }

    const payload = (await res.json()) as GitHubContentItem | GitHubContentItem[];
    const items = Array.isArray(payload) ? payload : [payload];

    for (const item of items) {
      if (files.length >= maxFiles) break;
      if (isExcludedPath(item.path)) {
        skippedFiles.push(item.path);
        continue;
      }

      if (item.type === 'dir') {
        if (depth < maxDepth) {
          await walkContents(item.path, depth + 1);
        }
        continue;
      }

      if (item.type !== 'file') continue;
      if ((item.size || 0) > 180_000) {
        skippedFiles.push(`${item.path} (exceeds 180 KB limit)`);
        continue;
      }

      let code = '';
      if (item.download_url) {
        const rawRes = await fetch(item.download_url);
        if (rawRes.ok) {
          code = await rawRes.text();
        }
      } else if (item.content && item.encoding === 'base64') {
        code = decodeBase64Utf8(item.content);
      }

      files.push({
        name: item.name,
        path: item.path,
        size: code.length || item.size || 0,
        code,
      });
    }
  }

  await walkContents('', 0);

  return {
    owner,
    repo,
    repoUrl: `https://github.com/${owner}/${repo}`,
    files,
    skippedFiles,
  };
}
