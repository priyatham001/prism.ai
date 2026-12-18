import crypto from 'node:crypto';
import type {
  CodeProjectFile,
  GitHubAccountSummary,
  GitHubBranchItem,
  GitHubChangedFileDiff,
  GitHubCommitItem,
  GitHubConnectionStatus,
  GitHubCreatePullRequestInput,
  GitHubCreatePullRequestResult,
  GitHubErrorCode,
  GitHubImportMetadata,
  GitHubImportProgressEvent,
  GitHubInstallationSummary,
  GitHubPushCommitRequest,
  GitHubPushCommitResult,
  GitHubPushFileChange,
  GitHubPushPreflightRequest,
  GitHubPushPreflightResponse,
  GitHubRepoDetails,
  GitHubRepoItem,
  GitHubRepoListResponse,
  GitHubSkippedItem,
  GitHubSyncStatusResponse,
} from '../src/types/contracts';
import {
  deleteUserGitHubConnection,
  getGitHubAppPrivateKey,
  getGitHubConnectConfig,
  getUserGitHubConnection,
  setResolvedGitHubAppSlug,
  touchUserGitHubVerification,
} from './githubConnectionStore';
import { scanOutgoingChangesForSecrets } from './githubPushSecurity';

const GITHUB_API_BASE = 'https://api.github.com';
const MAX_SINGLE_FILE_BYTES = 512 * 1024;
const MAX_IMPORT_FILES = 250;
const MAX_IMPORT_TOTAL_BYTES = 5 * 1024 * 1024;
const MAX_TREE_SUBTREE_CALLS = 35;
const MAX_SYNC_DIFF_CONTENT_FILES = 30;
const BLOB_DOWNLOAD_CONCURRENCY = 6;

export class GitHubServiceError extends Error {
  readonly status: number;
  readonly code: GitHubErrorCode;
  readonly actionUrl: string | null;

  constructor(
    message: string,
    status: number,
    code: GitHubErrorCode,
    actionUrl: string | null = null,
  ) {
    super(message);
    this.name = 'GitHubServiceError';
    this.status = status;
    this.code = code;
    this.actionUrl = actionUrl;
  }
}

export function detectCodeLanguage(filePath: string): string {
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
  if (
    lower.endsWith('.cpp') ||
    lower.endsWith('.cc') ||
    lower.endsWith('.cxx') ||
    lower.endsWith('.hpp') ||
    lower.endsWith('.hh')
  ) {
    return 'cpp';
  }
  if (lower.endsWith('.c') || lower.endsWith('.h')) return 'c';
  if (lower.endsWith('.sql')) return 'sql';
  if (lower.endsWith('.json') || lower.endsWith('.jsonc')) return 'json';
  if (lower.endsWith('.html') || lower.endsWith('.htm') || lower.endsWith('.svg')) return 'html';
  if (lower.endsWith('.css') || lower.endsWith('.scss') || lower.endsWith('.less')) return 'css';
  if (lower.endsWith('.xml') || lower.endsWith('.gradle')) return 'xml';
  if (lower.endsWith('.yml') || lower.endsWith('.yaml')) return 'yaml';
  if (lower.endsWith('.sh') || lower.endsWith('.bash') || lower.endsWith('.zsh')) return 'bash';
  if (lower.endsWith('.md') || lower.endsWith('.mdx')) return 'markdown';
  if (lower.endsWith('.toml')) return 'toml';
  if (lower.endsWith('dockerfile')) return 'dockerfile';
  return 'text';
}

export function validateOwnerOrRepoSlug(raw: string, label: 'owner' | 'repo'): string {
  const trimmed = (raw || '').trim();
  if (
    !trimmed ||
    trimmed === '.' ||
    trimmed === '..' ||
    !/^[A-Za-z0-9_.-]{1,100}$/.test(trimmed)
  ) {
    throw new GitHubServiceError(
      `Invalid GitHub ${label} name.`,
      400,
      'GITHUB_VALIDATION_ERROR',
    );
  }
  return trimmed;
}

export function validateBranchRef(raw: string): string {
  const trimmed = (raw || '').trim();
  if (
    !trimmed ||
    trimmed.length > 200 ||
    trimmed.startsWith('/') ||
    trimmed.endsWith('/') ||
    trimmed.includes('..') ||
    trimmed.includes('\\') ||
    trimmed.includes('?') ||
    trimmed.includes('#') ||
    /[\x00-\x1f\x7f]/.test(trimmed)
  ) {
    throw new GitHubServiceError('Invalid GitHub branch name.', 400, 'GITHUB_VALIDATION_ERROR');
  }
  return trimmed;
}

export function validateCommitSha(raw: string): string {
  const trimmed = (raw || '').trim();
  if (!/^[a-fA-F0-9]{7,64}$/.test(trimmed)) {
    throw new GitHubServiceError('Invalid commit SHA.', 400, 'GITHUB_VALIDATION_ERROR');
  }
  return trimmed;
}

export function assertSafeGitHubApiUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new GitHubServiceError('Blocked malformed GitHub URL.', 400, 'GITHUB_VALIDATION_ERROR');
  }
  if (parsed.protocol !== 'https:' || parsed.hostname !== 'api.github.com') {
    throw new GitHubServiceError(
      'Blocked non-GitHub API request.',
      400,
      'GITHUB_VALIDATION_ERROR',
    );
  }
  return parsed;
}

const EXCLUDED_DIRS = new Set([
  '.git',
  'node_modules',
  '.next',
  '.nuxt',
  'dist',
  'build',
  'out',
  '.cache',
  '__pycache__',
  '__macosx',
  'vendor',
  '.venv',
  'venv',
  'target',
  'coverage',
  '.turbo',
  '.parcel-cache',
]);

const BINARY_EXTENSIONS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.bmp',
  '.ico',
  '.tiff',
  '.tif',
  '.avif',
  '.pdf',
  '.zip',
  '.tar',
  '.gz',
  '.tgz',
  '.bz2',
  '.xz',
  '.7z',
  '.rar',
  '.woff',
  '.woff2',
  '.ttf',
  '.otf',
  '.eot',
  '.mp4',
  '.webm',
  '.mov',
  '.avi',
  '.mp3',
  '.wav',
  '.ogg',
  '.flac',
  '.exe',
  '.dll',
  '.so',
  '.dylib',
  '.bin',
  '.wasm',
  '.class',
  '.jar',
  '.war',
  '.pyc',
  '.pyo',
  '.sqlite',
  '.db',
  '.lockb',
]);

const EXCLUDED_LOCK_OR_MIN_FILES = new Set([
  '.ds_store',
  'thumbs.db',
  'package-lock.json',
  'yarn.lock',
  'pnpm-lock.yaml',
  'bun.lock',
  'bun.lockb',
]);

export function sanitizeAndClassifyRepoPath(
  rawPath: string,
  sizeBytes?: number,
):
  | { allowed: true; normalizedPath: string }
  | { allowed: false; normalizedPath: string; item: GitHubSkippedItem } {
  const normalized = (rawPath || '').replace(/\\/g, '/').replace(/^\/+/, '');
  if (
    !normalized ||
    normalized.includes('\0') ||
    normalized.includes('\\') ||
    normalized.split('/').some((seg) => !seg || seg === '.' || seg === '..')
  ) {
    return {
      allowed: false,
      normalizedPath: rawPath,
      item: { path: rawPath, reason: 'Unsafe relative path rejected', category: 'sensitive' },
    };
  }

  const segments = normalized.split('/');
  const lowerSegments = segments.map((s) => s.toLowerCase());
  const base = lowerSegments[lowerSegments.length - 1] || '';

  for (let i = 0; i < lowerSegments.length - 1; i += 1) {
    if (EXCLUDED_DIRS.has(lowerSegments[i])) {
      return {
        allowed: false,
        normalizedPath: normalized,
        item: {
          path: normalized,
          reason: `Excluded directory (${segments[i]})`,
          category: 'excluded_dir',
        },
      };
    }
  }

  if (lowerSegments[0] === '.git') {
    return {
      allowed: false,
      normalizedPath: normalized,
      item: { path: normalized, reason: 'Git internal directory excluded', category: 'excluded_dir' },
    };
  }

  const isSafeEnvTemplate =
    base === '.env.example' ||
    base === '.env.sample' ||
    base === '.env.template' ||
    base === 'env.example';

  if (
    !isSafeEnvTemplate &&
    (base === '.env' ||
      base.startsWith('.env.') ||
      base === '.npmrc' ||
      base === '.netrc' ||
      base === '.pypirc' ||
      base.endsWith('.pem') ||
      base.endsWith('.key') ||
      base.endsWith('.p12') ||
      base.endsWith('.pfx') ||
      base.endsWith('.jks') ||
      base === 'id_rsa' ||
      base.startsWith('id_rsa.') ||
      base === 'id_ed25519' ||
      base.startsWith('id_ed25519.') ||
      base.includes('service-account') && base.endsWith('.json'))
  ) {
    return {
      allowed: false,
      normalizedPath: normalized,
      item: {
        path: normalized,
        reason: 'Sensitive credential/secret file excluded by security policy',
        category: 'sensitive',
      },
    };
  }

  if (
    EXCLUDED_LOCK_OR_MIN_FILES.has(base) ||
    base.endsWith('.min.js') ||
    base.endsWith('.min.css') ||
    base.endsWith('.map')
  ) {
    return {
      allowed: false,
      normalizedPath: normalized,
      item: {
        path: normalized,
        reason: 'Generated lockfile or minified artifact excluded',
        category: 'excluded_dir',
      },
    };
  }

  const dotIdx = base.lastIndexOf('.');
  const ext = dotIdx >= 0 ? base.slice(dotIdx) : '';
  if (ext && BINARY_EXTENSIONS.has(ext)) {
    return {
      allowed: false,
      normalizedPath: normalized,
      item: {
        path: normalized,
        reason: `Binary file (${ext}) excluded`,
        category: 'binary',
      },
    };
  }

  if (typeof sizeBytes === 'number' && sizeBytes > MAX_SINGLE_FILE_BYTES) {
    return {
      allowed: false,
      normalizedPath: normalized,
      item: {
        path: normalized,
        reason: `Exceeds ${Math.round(MAX_SINGLE_FILE_BYTES / 1024)} KB single-file limit`,
        category: 'oversized',
      },
    };
  }

  return { allowed: true, normalizedPath: normalized };
}

function fileImportPriority(filePath: string): number {
  const lower = filePath.toLowerCase();
  const base = lower.split('/').pop() || '';
  if (
    base === 'package.json' ||
    base === 'tsconfig.json' ||
    base === 'readme.md' ||
    base === 'requirements.txt' ||
    base === 'pyproject.toml' ||
    base === 'cargo.toml' ||
    base === 'go.mod' ||
    base === 'dockerfile' ||
    base === 'index.html'
  ) {
    return 0;
  }
  if (
    lower.startsWith('src/') ||
    lower.startsWith('app/') ||
    lower.startsWith('server/') ||
    lower.startsWith('lib/') ||
    lower.startsWith('api/') ||
    lower.startsWith('pages/')
  ) {
    return 1;
  }
  if (/\.(ts|tsx|js|jsx|py|go|rs|java|kt|cs|rb|php|sql|html|css|vue|svelte)$/.test(base)) {
    return 2;
  }
  if (/\.(json|yml|yaml|toml|xml|sh|env\.example|md|txt)$/.test(base)) {
    return 3;
  }
  return 4;
}

export type FetchLike = typeof fetch;

interface GitHubResponseMeta {
  scopes: string[];
  rateLimitRemaining: number | null;
  rateLimitResetAt: string | null;
  hasNextPage: boolean;
}

function parseLinkHasNext(linkHeader: string | null): boolean {
  if (!linkHeader) return false;
  return /<[^>]+>;\s*rel="next"/i.test(linkHeader);
}

function parseMetaFromHeaders(headers: Headers): GitHubResponseMeta {
  const scopeHeader = headers.get('x-oauth-scopes') || '';
  const scopes = scopeHeader
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  const remRaw = headers.get('x-ratelimit-remaining');
  const rem = remRaw !== null && remRaw !== '' ? Number(remRaw) : null;
  const resetRaw = headers.get('x-ratelimit-reset');
  const resetEpoch = resetRaw ? Number(resetRaw) : NaN;
  const rateLimitResetAt = Number.isFinite(resetEpoch)
    ? new Date(resetEpoch * 1000).toISOString()
    : null;

  return {
    scopes,
    rateLimitRemaining: rem !== null && Number.isFinite(rem) ? rem : null,
    rateLimitResetAt,
    hasNextPage: parseLinkHasNext(headers.get('link')),
  };
}

function buildActionUrlForError(grantAccessUrl: string | null): string | null {
  return grantAccessUrl || 'https://github.com/settings/applications';
}

async function githubRequest<T>(
  token: string,
  apiPath: string,
  options?: {
    method?: 'GET' | 'POST' | 'PATCH' | 'PUT';
    body?: unknown;
    signal?: AbortSignal;
    fetchImpl?: FetchLike;
    grantAccessUrl?: string | null;
    context?: 'repo' | 'branch' | 'user' | 'tree' | 'compare' | 'git' | 'pull';
  },
): Promise<{ data: T; meta: GitHubResponseMeta }> {
  const url = apiPath.startsWith('https://') ? apiPath : `${GITHUB_API_BASE}${apiPath}`;
  const safeUrl = assertSafeGitHubApiUrl(url);
  const fetcher = options?.fetchImpl || fetch;
  const timeoutSignal = AbortSignal.timeout(15000);
  const signal = options?.signal
    ? AbortSignal.any([options.signal, timeoutSignal])
    : timeoutSignal;

  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'PRISM-AI/2.0',
  };
  let serializedBody: string | undefined;
  if (options?.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    serializedBody = JSON.stringify(options.body);
  }

  let resp: Response;
  try {
    resp = await fetcher(safeUrl.toString(), {
      method: options?.method || 'GET',
      headers,
      body: serializedBody,
      signal,
    });
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new GitHubServiceError(
        'Request to GitHub timed out or was cancelled.',
        504,
        'GITHUB_NETWORK_ERROR',
      );
    }
    throw new GitHubServiceError(
      'Unable to reach GitHub API. Please check your network connection and retry.',
      502,
      'GITHUB_NETWORK_ERROR',
    );
  }

  const meta = parseMetaFromHeaders(resp.headers);

  if (!resp.ok) {
    let rawMsg = '';
    try {
      const errJson = (await resp.json()) as { message?: string; documentation_url?: string };
      rawMsg = (errJson?.message || '').trim();
    } catch {
      rawMsg = resp.statusText || '';
    }
    const lowerMsg = rawMsg.toLowerCase();

    if (resp.status === 401) {
      throw new GitHubServiceError(
        'GitHub authorization expired or was revoked. Reconnect your GitHub account to continue.',
        401,
        'GITHUB_TOKEN_EXPIRED',
      );
    }

    if (
      resp.status === 429 ||
      (resp.status === 403 &&
        (meta.rateLimitRemaining === 0 ||
          lowerMsg.includes('rate limit') ||
          lowerMsg.includes('abuse detection')))
    ) {
      const resetNote = meta.rateLimitResetAt
        ? ` Resets at ${new Date(meta.rateLimitResetAt).toLocaleTimeString()}.`
        : '';
      throw new GitHubServiceError(
        `GitHub API rate limit exceeded.${resetNote}`,
        429,
        'GITHUB_RATE_LIMIT',
      );
    }

    if (
      resp.status === 403 &&
      (lowerMsg.includes('organization') ||
        lowerMsg.includes('saml') ||
        lowerMsg.includes('oauth app access restrictions') ||
        lowerMsg.includes('third-party'))
    ) {
      throw new GitHubServiceError(
        'Organization approval or SAML authorization is required for PRISM AI to access this repository.',
        403,
        'GITHUB_ORG_APPROVAL_REQUIRED',
        buildActionUrlForError(options?.grantAccessUrl || null),
      );
    }

    if (resp.status === 403 && lowerMsg.includes('suspended')) {
      throw new GitHubServiceError(
        'GitHub App installation for this account or organization is suspended.',
        403,
        'GITHUB_INSTALL_SUSPENDED',
        buildActionUrlForError(options?.grantAccessUrl || null),
      );
    }

    if (resp.status === 403 && (options?.context === 'git' || options?.context === 'pull')) {
      throw new GitHubServiceError(
        rawMsg ||
          'GitHub write permission is required to push commits or create pull requests on this repository.',
        403,
        'GITHUB_WRITE_PERMISSION_REQUIRED',
        buildActionUrlForError(options?.grantAccessUrl || null),
      );
    }

    if (resp.status === 403) {
      throw new GitHubServiceError(
        rawMsg ||
          'PRISM AI does not have permission to access this repository. Grant repository access on GitHub and retry.',
        403,
        'GITHUB_REPO_ACCESS_REQUIRED',
        buildActionUrlForError(options?.grantAccessUrl || null),
      );
    }

    if (resp.status === 409 && lowerMsg.includes('empty')) {
      throw new GitHubServiceError(
        'This repository is empty and has no commits or files yet.',
        409,
        'GITHUB_EMPTY_REPO',
      );
    }

    if (
      (resp.status === 409 || resp.status === 422) &&
      options?.context === 'git' &&
      (lowerMsg.includes('fast forward') ||
        lowerMsg.includes('already exists') ||
        lowerMsg.includes('conflict') ||
        lowerMsg.includes('reference update failed'))
    ) {
      throw new GitHubServiceError(
        rawMsg || 'Remote branch changed on GitHub. Sync changes before pushing.',
        409,
        'GITHUB_PUSH_CONFLICT',
      );
    }

    if (resp.status === 404) {
      if (options?.context === 'branch') {
        throw new GitHubServiceError(
          'The selected branch was not found in this repository.',
          404,
          'GITHUB_BRANCH_NOT_FOUND',
        );
      }
      throw new GitHubServiceError(
        'Repository not found or access has not been granted to your GitHub authorization.',
        404,
        'GITHUB_NOT_FOUND',
        buildActionUrlForError(options?.grantAccessUrl || null),
      );
    }

    throw new GitHubServiceError(
      rawMsg || `GitHub API returned HTTP ${resp.status}.`,
      resp.status >= 400 && resp.status < 500 ? resp.status : 502,
      'GITHUB_NETWORK_ERROR',
    );
  }

  if (resp.status === 204) {
    return { data: undefined as T, meta };
  }

  const data = (await resp.json()) as T;
  return { data, meta };
}

interface GitHubUserApi {
  id: number;
  login: string;
  name?: string | null;
  avatar_url?: string;
  html_url?: string;
  email?: string | null;
}

interface GitHubRepoApi {
  id: number;
  name: string;
  full_name: string;
  owner: {
    login: string;
    avatar_url?: string;
    type?: string;
  };
  description: string | null;
  private: boolean;
  visibility?: 'public' | 'private' | 'internal';
  language: string | null;
  default_branch: string;
  updated_at: string;
  pushed_at: string | null;
  stargazers_count?: number;
  size?: number;
  archived?: boolean;
  fork?: boolean;
  html_url: string;
  permissions?: {
    admin?: boolean;
    maintain?: boolean;
    push?: boolean;
    triage?: boolean;
    pull?: boolean;
  };
}

interface GitHubBranchApi {
  name: string;
  protected?: boolean;
  commit: {
    sha: string;
    commit?: {
      message?: string;
      author?: { name?: string; date?: string };
    };
    author?: { login?: string; avatar_url?: string } | null;
    html_url?: string;
  };
}

interface GitHubCommitApi {
  sha: string;
  html_url: string;
  commit: {
    message: string;
    author?: {
      name?: string;
      date?: string;
    };
  };
  author?: {
    login?: string;
    avatar_url?: string;
  } | null;
}

interface GitHubTreeApi {
  sha: string;
  truncated?: boolean;
  tree: Array<{
    path: string;
    mode?: string;
    type: 'blob' | 'tree' | 'commit';
    sha: string;
    size?: number;
  }>;
}

interface GitHubBlobApi {
  sha: string;
  size: number;
  encoding?: string;
  content?: string;
}

interface GitHubCompareApi {
  html_url?: string;
  ahead_by?: number;
  behind_by?: number;
  files?: Array<{
    filename: string;
    previous_filename?: string;
    status: 'added' | 'modified' | 'removed' | 'renamed' | 'copied' | 'changed' | 'unchanged';
    additions?: number;
    deletions?: number;
    patch?: string;
    sha?: string;
    raw_url?: string;
  }>;
}

function mapRepoItem(raw: GitHubRepoApi): GitHubRepoItem {
  const visibility =
    raw.visibility === 'private' || raw.visibility === 'internal' || raw.visibility === 'public'
      ? raw.visibility
      : raw.private
        ? 'private'
        : 'public';
  return {
    id: raw.id,
    name: raw.name,
    fullName: raw.full_name,
    ownerLogin: raw.owner?.login || '',
    ownerAvatarUrl: raw.owner?.avatar_url || '',
    ownerType: raw.owner?.type === 'Organization' ? 'Organization' : 'User',
    description: raw.description || null,
    private: Boolean(raw.private),
    visibility,
    language: raw.language || null,
    defaultBranch: raw.default_branch || 'main',
    updatedAt: raw.updated_at,
    pushedAt: raw.pushed_at || null,
    stargazersCount: raw.stargazers_count || 0,
    sizeKb: raw.size || 0,
    archived: Boolean(raw.archived),
    fork: Boolean(raw.fork),
    htmlUrl: raw.html_url,
    permissions: {
      admin: Boolean(raw.permissions?.admin),
      maintain: Boolean(raw.permissions?.maintain),
      push: Boolean(raw.permissions?.push),
      triage: Boolean(raw.permissions?.triage),
      pull: raw.permissions?.pull ?? true,
    },
    accessStatus: 'authorized',
  };
}

function mapCommitItem(raw: GitHubCommitApi): GitHubCommitItem {
  return {
    sha: raw.sha,
    shortSha: raw.sha.slice(0, 7),
    message: (raw.commit?.message || '').split('\n')[0] || '(no commit message)',
    authorName: raw.commit?.author?.name || raw.author?.login || 'Unknown author',
    authorLogin: raw.author?.login || null,
    authorAvatarUrl: raw.author?.avatar_url || null,
    date: raw.commit?.author?.date || '',
    htmlUrl: raw.html_url,
  };
}

interface GitHubInstallationApi {
  id: number;
  app_id?: number;
  app_slug?: string;
  repository_selection?: 'all' | 'selected';
  suspended_at?: string | null;
  account?: {
    login?: string;
    type?: string;
  } | null;
}

interface CachedInstallationToken {
  token: string;
  expiresAtMs: number;
}

const installationTokenCache = new Map<number, CachedInstallationToken>();

export function createGitHubAppJwt(appId: string, privateKeyPem: string, nowSec?: number): string {
  const now = typeof nowSec === 'number' ? Math.floor(nowSec) : Math.floor(Date.now() / 1000);
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' }), 'utf8').toString(
    'base64url',
  );
  const payload = Buffer.from(
    JSON.stringify({
      iat: now - 60,
      exp: now + 9 * 60,
      iss: appId,
    }),
    'utf8',
  ).toString('base64url');
  const signingInput = `${header}.${payload}`;
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(signingInput);
  signer.end();
  const signature = signer.sign(privateKeyPem).toString('base64url');
  return `${signingInput}.${signature}`;
}

async function resolveAppSlugIfNeeded(fetchImpl?: FetchLike): Promise<void> {
  const config = getGitHubConnectConfig();
  if (config.appSlug || !config.appId) return;
  const privateKey = getGitHubAppPrivateKey();
  if (!privateKey) return;

  try {
    const jwt = createGitHubAppJwt(config.appId, privateKey);
    const { data } = await githubRequest<{ slug?: string }>(jwt, '/app', {
      fetchImpl,
      context: 'user',
    });
    if (data?.slug) {
      setResolvedGitHubAppSlug(data.slug);
    }
  } catch {
    // Non-fatal: installUrl falls back to https://github.com/settings/installations
  }
}

export async function listUserGitHubInstallations(
  userToken: string,
  fetchImpl?: FetchLike,
): Promise<GitHubInstallationSummary[] | null> {
  try {
    const { data } = await githubRequest<{ installations?: GitHubInstallationApi[] }>(
      userToken,
      '/user/installations?per_page=100',
      { fetchImpl, context: 'user' },
    );
    const raw = Array.isArray(data?.installations) ? data.installations : [];
    const config = getGitHubConnectConfig();
    const expectedAppId = config.appId ? Number(config.appId) : null;

    const matching =
      expectedAppId && Number.isFinite(expectedAppId)
        ? raw.filter((inst) => !inst.app_id || inst.app_id === expectedAppId)
        : raw;

    for (const inst of matching) {
      if (inst.app_slug) {
        setResolvedGitHubAppSlug(inst.app_slug);
        break;
      }
    }

    return matching.map((inst) => ({
      id: inst.id,
      login: inst.account?.login || 'account',
      type: inst.account?.type || 'User',
      repositorySelection: inst.repository_selection === 'all' ? 'all' : 'selected',
      suspended: Boolean(inst.suspended_at),
    }));
  } catch {
    // Token may be a classic OAuth App token or lack installation visibility
    return null;
  }
}

export async function mintInstallationAccessToken(
  installationId: number,
  fetchImpl?: FetchLike,
  forceRefresh = false,
): Promise<string | null> {
  if (!forceRefresh) {
    const cached = installationTokenCache.get(installationId);
    if (cached && cached.expiresAtMs - Date.now() > 5 * 60 * 1000) {
      return cached.token;
    }
  } else {
    installationTokenCache.delete(installationId);
  }

  const config = getGitHubConnectConfig();
  const privateKey = getGitHubAppPrivateKey();
  if (!config.appId || !privateKey) {
    return null;
  }

  const jwt = createGitHubAppJwt(config.appId, privateKey);
  const fetcher = fetchImpl || fetch;
  const safeUrl = assertSafeGitHubApiUrl(
    `${GITHUB_API_BASE}/app/installations/${encodeURIComponent(String(installationId))}/access_tokens`,
  );

  const resp = await fetcher(safeUrl.toString(), {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${jwt}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'PRISM-AI/2.0',
    },
    signal: AbortSignal.timeout(12000),
  });

  if (!resp.ok) {
    return null;
  }

  const json = (await resp.json().catch(() => null)) as {
    token?: string;
    expires_at?: string;
  } | null;
  if (!json?.token) {
    return null;
  }

  const parsedExpiry = json.expires_at ? Date.parse(json.expires_at) : NaN;
  const expiresAtMs = Number.isFinite(parsedExpiry) ? parsedExpiry : Date.now() + 45 * 60 * 1000;
  installationTokenCache.set(installationId, { token: json.token, expiresAtMs });
  return json.token;
}

export async function resolveVerifiedInstallationTokenForOwner(
  userToken: string,
  owner: string,
  fetchImpl?: FetchLike,
): Promise<{ token: string | null; installationId: number | null; suspended: boolean }> {
  const installations = await listUserGitHubInstallations(userToken, fetchImpl);
  if (!installations || installations.length === 0) {
    return { token: null, installationId: null, suspended: false };
  }

  const lowerOwner = owner.trim().toLowerCase();
  if (!lowerOwner) {
    return { token: null, installationId: null, suspended: false };
  }

  // Strictly match the target account/organization login — never fall back to another account's installation.
  const match = installations.find((inst) => inst.login.toLowerCase() === lowerOwner);
  if (!match) return { token: null, installationId: null, suspended: false };
  if (match.suspended) {
    return { token: null, installationId: match.id, suspended: true };
  }

  const instToken = await mintInstallationAccessToken(match.id, fetchImpl);
  return { token: instToken, installationId: match.id, suspended: false };
}

export function __clearInstallationTokenCacheForTests(): void {
  installationTokenCache.clear();
}

async function githubRequestWithInstallationFallback<T>(params: {
  userToken: string;
  owner: string;
  apiPath: string;
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT';
  body?: unknown;
  signal?: AbortSignal;
  fetchImpl?: FetchLike;
  grantAccessUrl?: string | null;
  context?: 'repo' | 'branch' | 'user' | 'tree' | 'compare' | 'git' | 'pull';
}): Promise<{ data: T; meta: GitHubResponseMeta; activeToken: string }> {
  const { userToken, owner, apiPath, method, body, signal, fetchImpl, grantAccessUrl, context } =
    params;
  try {
    const resp = await githubRequest<T>(userToken, apiPath, {
      method,
      body,
      signal,
      fetchImpl,
      grantAccessUrl,
      context,
    });
    return { ...resp, activeToken: userToken };
  } catch (err) {
    if (
      err instanceof GitHubServiceError &&
      (err.code === 'GITHUB_REPO_ACCESS_REQUIRED' ||
        err.code === 'GITHUB_WRITE_PERMISSION_REQUIRED' ||
        err.code === 'GITHUB_NOT_FOUND' ||
        err.code === 'GITHUB_BRANCH_NOT_FOUND')
    ) {
      const inst = await resolveVerifiedInstallationTokenForOwner(userToken, owner, fetchImpl);
      if (inst.suspended) {
        throw new GitHubServiceError(
          `GitHub App installation for ${owner} is suspended.`,
          403,
          'GITHUB_INSTALL_SUSPENDED',
          grantAccessUrl ?? null,
        );
      }
      if (inst.token) {
        try {
          const retry = await githubRequest<T>(inst.token, apiPath, {
            method,
            body,
            signal,
            fetchImpl,
            grantAccessUrl,
            context,
          });
          return { ...retry, activeToken: inst.token };
        } catch (instErr) {
          // If cached installation token expired early or was invalidated on GitHub, clear cache & re-mint once
          if (
            instErr instanceof GitHubServiceError &&
            instErr.code === 'GITHUB_TOKEN_EXPIRED' &&
            inst.installationId !== null
          ) {
            const refreshedToken = await mintInstallationAccessToken(
              inst.installationId,
              fetchImpl,
              true,
            );
            if (refreshedToken) {
              const retryFresh = await githubRequest<T>(refreshedToken, apiPath, {
                method,
                body,
                signal,
                fetchImpl,
                grantAccessUrl,
                context,
              });
              return { ...retryFresh, activeToken: refreshedToken };
            }
          }
          throw instErr;
        }
      }
    }
    throw err;
  }
}

export async function verifyGitHubAccountWithToken(
  token: string,
  fetchImpl?: FetchLike,
): Promise<{ account: GitHubAccountSummary; scopes: string[] }> {
  const { data, meta } = await githubRequest<GitHubUserApi>(token, '/user', {
    fetchImpl,
    context: 'user',
  });
  return {
    account: {
      id: data.id,
      login: data.login,
      name: data.name || null,
      avatarUrl: data.avatar_url || '',
      htmlUrl: data.html_url || `https://github.com/${data.login}`,
      email: data.email || null,
    },
    scopes: meta.scopes,
  };
}

export async function getGitHubConnectionStatus(
  userId: string,
  reqForConfig?: Parameters<typeof getGitHubConnectConfig>[0],
  fetchImpl?: FetchLike,
): Promise<GitHubConnectionStatus> {
  await resolveAppSlugIfNeeded(fetchImpl);
  const config = getGitHubConnectConfig(reqForConfig);
  const conn = await getUserGitHubConnection(userId);
  if (!conn) {
    return {
      connected: false,
      tokenValid: false,
      statusState: 'not_connected',
      githubOAuthConfigured: config.oauthConfigured,
      githubAppConfigured: config.appConfigured,
      appId: config.appId || null,
      appSlug: config.appSlug || null,
      hasInstallation: null,
      installationCount: 0,
      installationAccounts: [],
      account: null,
      scopes: [],
      connectedAt: null,
      lastVerifiedAt: null,
      callbackUrl: config.callbackUrl,
      installUrl: config.installUrl,
      grantAccessUrl: config.grantAccessUrl,
    };
  }

  try {
    const verified = await verifyGitHubAccountWithToken(conn.accessToken, fetchImpl);
    await touchUserGitHubVerification(userId, verified);
    const installations = await listUserGitHubInstallations(conn.accessToken, fetchImpl);
    const refreshedConfig = getGitHubConnectConfig(reqForConfig);
    const resolvedScopes = verified.scopes.length > 0 ? verified.scopes : conn.scopes;
    const hasInstallation = installations !== null ? installations.length > 0 : null;
    const allSuspended =
      installations !== null && installations.length > 0 && installations.every((i) => i.suspended);
    const missingClassicRepoScope =
      !refreshedConfig.appId &&
      resolvedScopes.length > 0 &&
      !resolvedScopes.includes('repo') &&
      !resolvedScopes.includes('public_repo');

    const statusState: GitHubConnectionStatus['statusState'] = allSuspended
      ? 'suspended'
      : refreshedConfig.appConfigured && hasInstallation === false
        ? 'app_not_installed'
        : missingClassicRepoScope
          ? 'permissions_missing'
          : 'connected';

    return {
      connected: true,
      tokenValid: true,
      statusState,
      githubOAuthConfigured: refreshedConfig.oauthConfigured,
      githubAppConfigured: refreshedConfig.appConfigured,
      appId: refreshedConfig.appId || null,
      appSlug: refreshedConfig.appSlug || null,
      hasInstallation,
      installationCount: installations?.length ?? 0,
      installationAccounts: installations ?? [],
      account: verified.account,
      scopes: resolvedScopes,
      connectedAt: conn.connectedAt,
      lastVerifiedAt: new Date().toISOString(),
      callbackUrl: refreshedConfig.callbackUrl,
      installUrl: refreshedConfig.installUrl,
      grantAccessUrl: refreshedConfig.grantAccessUrl,
    };
  } catch (err) {
    if (err instanceof GitHubServiceError && err.code === 'GITHUB_TOKEN_EXPIRED') {
      await deleteUserGitHubConnection(userId);
      return {
        connected: false,
        tokenValid: false,
        statusState: 'expired',
        githubOAuthConfigured: config.oauthConfigured,
        githubAppConfigured: config.appConfigured,
        appId: config.appId || null,
        appSlug: config.appSlug || null,
        hasInstallation: null,
        installationCount: 0,
        installationAccounts: [],
        account: null,
        scopes: [],
        connectedAt: null,
        lastVerifiedAt: null,
        callbackUrl: config.callbackUrl,
        installUrl: config.installUrl,
        grantAccessUrl: config.grantAccessUrl,
        errorCode: 'GITHUB_TOKEN_EXPIRED',
        errorMessage: err.message,
      };
    }
    return {
      connected: true,
      tokenValid: false,
      statusState:
        err instanceof GitHubServiceError && err.code === 'GITHUB_ORG_APPROVAL_REQUIRED'
          ? 'awaiting_org_approval'
          : err instanceof GitHubServiceError && err.code === 'GITHUB_REPO_ACCESS_REQUIRED'
            ? 'permissions_missing'
            : 'expired',
      githubOAuthConfigured: config.oauthConfigured,
      githubAppConfigured: config.appConfigured,
      appId: config.appId || null,
      appSlug: config.appSlug || null,
      hasInstallation: null,
      installationCount: 0,
      installationAccounts: [],
      account: conn.account,
      scopes: conn.scopes,
      connectedAt: conn.connectedAt,
      lastVerifiedAt: conn.lastVerifiedAt,
      callbackUrl: config.callbackUrl,
      installUrl: config.installUrl,
      grantAccessUrl: config.grantAccessUrl,
      errorCode: err instanceof GitHubServiceError ? err.code : 'GITHUB_NETWORK_ERROR',
      errorMessage: err instanceof Error ? err.message : 'Unable to verify GitHub token.',
    };
  }
}

async function requireUserGitHubToken(
  userId: string,
  reqForConfig?: Parameters<typeof getGitHubConnectConfig>[0],
): Promise<{
  token: string;
  grantAccessUrl: string | null;
  installUrl: string | null;
  login: string;
}> {
  const config = getGitHubConnectConfig(reqForConfig);
  const conn = await getUserGitHubConnection(userId);
  if (!conn) {
    throw new GitHubServiceError(
      'Connect your GitHub account to import repositories.',
      401,
      'GITHUB_NOT_CONNECTED',
    );
  }
  return {
    token: conn.accessToken,
    grantAccessUrl: config.grantAccessUrl,
    installUrl: config.installUrl,
    login: conn.account.login,
  };
}

export interface ListReposFilterParams {
  page?: number;
  perPage?: number;
  q?: string;
  visibility?: 'all' | 'public' | 'private';
  ownerFilter?: 'all' | 'personal' | 'organization';
}

export async function listAccessibleRepositories(
  userId: string,
  filters: ListReposFilterParams,
  reqForConfig?: Parameters<typeof getGitHubConnectConfig>[0],
  fetchImpl?: FetchLike,
): Promise<GitHubRepoListResponse> {
  const { token, grantAccessUrl, installUrl, login } = await requireUserGitHubToken(
    userId,
    reqForConfig,
  );
  const page = Math.max(1, Math.min(50, Math.floor(filters.page || 1)));
  const perPage = Math.max(5, Math.min(50, Math.floor(filters.perPage || 20)));
  const q = (filters.q || '').trim().toLowerCase();
  const visibility = filters.visibility || 'all';
  const ownerFilter = filters.ownerFilter || 'all';

  const affiliation =
    ownerFilter === 'personal'
      ? 'owner,collaborator'
      : ownerFilter === 'organization'
        ? 'organization_member'
        : 'owner,collaborator,organization_member';

  const needsClientSearch = Boolean(q) || ownerFilter !== 'all';
  const apiPerPage = needsClientSearch ? 100 : perPage;
  const apiPage = needsClientSearch ? 1 : page;

  const qs = new URLSearchParams({
    sort: 'updated',
    direction: 'desc',
    visibility,
    affiliation,
    per_page: String(apiPerPage),
    page: String(apiPage),
  });

  const { data: rawRepos, meta } = await githubRequest<GitHubRepoApi[]>(
    token,
    `/user/repos?${qs.toString()}`,
    { fetchImpl, grantAccessUrl, context: 'repo' },
  );

  const repoById = new Map<number, GitHubRepoItem>();
  for (const r of rawRepos) {
    repoById.set(r.id, mapRepoItem(r));
  }

  let accessWarning: GitHubRepoListResponse['accessWarning'] = null;

  if (needsClientSearch && meta.hasNextPage) {
    let nextPageNum = 2;
    let keepPaging = true;
    const maxSearchPages = 5; // Up to 500 repositories without hitting rate limits
    while (keepPaging && nextPageNum <= maxSearchPages) {
      const qsNext = new URLSearchParams(qs);
      qsNext.set('page', String(nextPageNum));
      try {
        const pageResp = await githubRequest<GitHubRepoApi[]>(
          token,
          `/user/repos?${qsNext.toString()}`,
          {
            fetchImpl,
            grantAccessUrl,
            context: 'repo',
          },
        );
        for (const r of pageResp.data) {
          repoById.set(r.id, mapRepoItem(r));
        }
        keepPaging = pageResp.meta.hasNextPage && pageResp.data.length > 0;
        nextPageNum += 1;
      } catch (err) {
        if (err instanceof GitHubServiceError && err.code === 'GITHUB_RATE_LIMIT') {
          accessWarning = {
            code: 'GITHUB_RATE_LIMIT',
            message: 'GitHub rate limit reached while loading additional repository pages. Showing partial results.',
            actionUrl: null,
          };
        }
        break;
      }
    }
  }

  // Merge repositories authorized via the user's active GitHub App installations
  const installations = await listUserGitHubInstallations(token, fetchImpl);
  if (installations && installations.length > 0 && page === 1) {
    const suspendedInstalls = installations.filter((inst) => inst.suspended);
    const activeInstalls = installations.filter((inst) => !inst.suspended);
    for (const inst of activeInstalls.slice(0, 8)) {
      try {
        const instResp = await githubRequest<{ repositories?: GitHubRepoApi[] }>(
          token,
          `/user/installations/${encodeURIComponent(String(inst.id))}/repositories?per_page=100`,
          { fetchImpl, grantAccessUrl, context: 'repo' },
        );
        for (const r of instResp.data?.repositories || []) {
          if (!repoById.has(r.id)) {
            repoById.set(r.id, mapRepoItem(r));
          }
        }
      } catch (err) {
        if (err instanceof GitHubServiceError && err.code === 'GITHUB_RATE_LIMIT') {
          accessWarning = {
            code: 'GITHUB_RATE_LIMIT',
            message:
              'GitHub API rate limit reached while loading GitHub App installation repositories. Wait briefly and refresh.',
            actionUrl: null,
          };
          break;
        }
        if (
          !accessWarning &&
          err instanceof GitHubServiceError &&
          (err.code === 'GITHUB_ORG_APPROVAL_REQUIRED' ||
            err.code === 'GITHUB_REPO_ACCESS_REQUIRED')
        ) {
          accessWarning = {
            code: err.code,
            message: err.message,
            actionUrl: err.actionUrl || installUrl || grantAccessUrl,
          };
        }
      }
    }
    if (!accessWarning && suspendedInstalls.length > 0 && activeInstalls.length === 0) {
      accessWarning = {
        code: 'GITHUB_INSTALL_SUSPENDED',
        message: `GitHub App installation for ${suspendedInstalls.map((s) => s.login).join(', ')} is suspended.`,
        actionUrl: installUrl || grantAccessUrl,
      };
    }
  } else if (!accessWarning && installations && installations.length === 0 && repoById.size === 0) {
    accessWarning = {
      code: 'GITHUB_REPO_ACCESS_REQUIRED',
      message:
        'No GitHub App repository installation was found for this account yet. Install PRISMAI001 on your account or repositories to access private projects.',
      actionUrl: installUrl || grantAccessUrl,
    };
  }

  let mapped = Array.from(repoById.values()).sort(
    (a, b) => Date.parse(b.updatedAt || '') - Date.parse(a.updatedAt || ''),
  );

  if (ownerFilter === 'personal') {
    const lowerLogin = login.toLowerCase();
    mapped = mapped.filter(
      (r) => r.ownerType === 'User' && (r.ownerLogin.toLowerCase() === lowerLogin || !r.fork),
    );
  } else if (ownerFilter === 'organization') {
    mapped = mapped.filter((r) => r.ownerType === 'Organization');
  }

  if (visibility === 'public') {
    mapped = mapped.filter((r) => !r.private);
  } else if (visibility === 'private') {
    mapped = mapped.filter((r) => r.private);
  }

  if (q) {
    mapped = mapped.filter(
      (r) =>
        r.fullName.toLowerCase().includes(q) ||
        r.name.toLowerCase().includes(q) ||
        (r.description || '').toLowerCase().includes(q) ||
        (r.language || '').toLowerCase().includes(q),
    );
  }

  let pagedRepos: GitHubRepoItem[];
  let hasNextPage: boolean;
  if (needsClientSearch) {
    const start = (page - 1) * perPage;
    pagedRepos = mapped.slice(start, start + perPage);
    hasNextPage = start + perPage < mapped.length;
  } else {
    pagedRepos = mapped.slice(0, perPage);
    hasNextPage = meta.hasNextPage || mapped.length > perPage;
  }

  return {
    repos: pagedRepos,
    page,
    perPage,
    hasNextPage,
    hasPrevPage: page > 1,
    totalReturned: needsClientSearch ? mapped.length : pagedRepos.length,
    rateLimitRemaining: meta.rateLimitRemaining,
    rateLimitResetAt: meta.rateLimitResetAt,
    accessWarning,
  };
}

export async function getRepositoryDetails(
  userId: string,
  ownerRaw: string,
  repoRaw: string,
  selectedBranchRaw?: string,
  reqForConfig?: Parameters<typeof getGitHubConnectConfig>[0],
  fetchImpl?: FetchLike,
): Promise<GitHubRepoDetails> {
  const { token: userToken, grantAccessUrl } = await requireUserGitHubToken(userId, reqForConfig);
  const owner = validateOwnerOrRepoSlug(ownerRaw, 'owner');
  const repo = validateOwnerOrRepoSlug(repoRaw, 'repo');

  const { data: rawRepo, activeToken } = await githubRequestWithInstallationFallback<GitHubRepoApi>({
    userToken,
    owner,
    apiPath: `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`,
    fetchImpl,
    grantAccessUrl,
    context: 'repo',
  });

  const repoItem = mapRepoItem(rawRepo);
  const branchesResp = await githubRequest<GitHubBranchApi[]>(
    activeToken,
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/branches?per_page=100`,
    { fetchImpl, grantAccessUrl, context: 'branch' },
  );

  const branches: GitHubBranchItem[] = branchesResp.data.map((b) => ({
    name: b.name,
    protected: Boolean(b.protected),
    commitSha: b.commit?.sha || '',
  }));

  if (branches.length === 0) {
    return {
      repo: repoItem,
      branches: [],
      commits: [],
      latestCommit: null,
      privateAccessVerified: true,
      accessIssue: {
        code: 'GITHUB_EMPTY_REPO',
        message: 'This repository is empty and has no branches or commits yet.',
      },
    };
  }

  const requestedBranch = selectedBranchRaw ? validateBranchRef(selectedBranchRaw) : null;
  const targetBranch =
    requestedBranch && branches.some((b) => b.name === requestedBranch)
      ? requestedBranch
      : branches.some((b) => b.name === repoItem.defaultBranch)
        ? repoItem.defaultBranch
        : branches[0].name;

  let commits: GitHubCommitItem[] = [];
  let accessIssue: GitHubRepoDetails['accessIssue'] = null;
  try {
    const commitsResp = await githubRequest<GitHubCommitApi[]>(
      activeToken,
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/commits?sha=${encodeURIComponent(targetBranch)}&per_page=10`,
      { fetchImpl, grantAccessUrl, context: 'repo' },
    );
    commits = commitsResp.data.map(mapCommitItem);
  } catch (err) {
    if (err instanceof GitHubServiceError && err.code === 'GITHUB_EMPTY_REPO') {
      accessIssue = { code: 'GITHUB_EMPTY_REPO', message: err.message };
    } else if (err instanceof GitHubServiceError) {
      accessIssue = { code: err.code, message: err.message, actionUrl: err.actionUrl };
    }
  }

  return {
    repo: repoItem,
    branches,
    commits,
    latestCommit: commits[0] || null,
    privateAccessVerified: repoItem.permissions.pull !== false,
    accessIssue,
  };
}

export async function listRepositoryBranches(
  userId: string,
  ownerRaw: string,
  repoRaw: string,
  page = 1,
  reqForConfig?: Parameters<typeof getGitHubConnectConfig>[0],
  fetchImpl?: FetchLike,
): Promise<{ branches: GitHubBranchItem[]; hasNextPage: boolean }> {
  const { token, grantAccessUrl } = await requireUserGitHubToken(userId, reqForConfig);
  const owner = validateOwnerOrRepoSlug(ownerRaw, 'owner');
  const repo = validateOwnerOrRepoSlug(repoRaw, 'repo');

  const safePage = Math.max(1, Math.min(20, Math.floor(page)));
  const resp = await githubRequestWithInstallationFallback<GitHubBranchApi[]>({
    userToken: token,
    owner,
    apiPath: `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/branches?per_page=100&page=${safePage}`,
    fetchImpl,
    grantAccessUrl,
    context: 'branch',
  });

  return {
    branches: resp.data.map((b) => ({
      name: b.name,
      protected: Boolean(b.protected),
      commitSha: b.commit?.sha || '',
    })),
    hasNextPage: resp.meta.hasNextPage,
  };
}

export async function listRepositoryCommits(
  userId: string,
  ownerRaw: string,
  repoRaw: string,
  branchRaw: string,
  perPage = 15,
  reqForConfig?: Parameters<typeof getGitHubConnectConfig>[0],
  fetchImpl?: FetchLike,
): Promise<GitHubCommitItem[]> {
  const { token, grantAccessUrl } = await requireUserGitHubToken(userId, reqForConfig);
  const owner = validateOwnerOrRepoSlug(ownerRaw, 'owner');
  const repo = validateOwnerOrRepoSlug(repoRaw, 'repo');
  const branch = validateBranchRef(branchRaw);

  const resp = await githubRequestWithInstallationFallback<GitHubCommitApi[]>({
    userToken: token,
    owner,
    apiPath: `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/commits?sha=${encodeURIComponent(branch)}&per_page=${Math.max(1, Math.min(30, perPage))}`,
    fetchImpl,
    grantAccessUrl,
    context: 'repo',
  });
  return resp.data.map(mapCommitItem);
}

interface TreeBlobCandidate {
  path: string;
  sha: string;
  size: number;
}

async function fetchCompleteTreeWithTruncationFallback(params: {
  token: string;
  owner: string;
  repo: string;
  commitSha: string;
  grantAccessUrl: string | null;
  signal?: AbortSignal;
  fetchImpl?: FetchLike;
}): Promise<{ entries: GitHubTreeApi['tree']; treeTruncated: boolean }> {
  const { token, owner, repo, commitSha, grantAccessUrl, signal, fetchImpl } = params;
  const rootUrl = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/trees/${encodeURIComponent(commitSha)}?recursive=1`;
  const rootResp = await githubRequest<GitHubTreeApi>(token, rootUrl, {
    signal,
    fetchImpl,
    grantAccessUrl,
    context: 'tree',
  });

  if (!rootResp.data.truncated) {
    return { entries: rootResp.data.tree || [], treeTruncated: false };
  }

  // Recursive Git Trees response truncated by GitHub (>100k entries or >7MB):
  // Walk root non-recursive tree breadth-first, skipping excluded directories early.
  const collected: GitHubTreeApi['tree'] = [];
  const queue: Array<{ prefix: string; sha: string }> = [{ prefix: '', sha: commitSha }];
  let subtreeCalls = 0;
  let partialTruncation = true;

  while (queue.length > 0 && subtreeCalls < MAX_TREE_SUBTREE_CALLS) {
    const next = queue.shift()!;
    subtreeCalls += 1;
    const subResp = await githubRequest<GitHubTreeApi>(
      token,
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/trees/${encodeURIComponent(next.sha)}`,
      { signal, fetchImpl, grantAccessUrl, context: 'tree' },
    );

    for (const item of subResp.data.tree || []) {
      const fullPath = next.prefix ? `${next.prefix}/${item.path}` : item.path;
      const topSeg = item.path.toLowerCase();
      if (item.type === 'tree') {
        if (!EXCLUDED_DIRS.has(topSeg) && topSeg !== '.git') {
          queue.push({ prefix: fullPath, sha: item.sha });
        }
      } else if (item.type === 'blob') {
        collected.push({ ...item, path: fullPath });
      }
    }
  }

  if (queue.length === 0) {
    partialTruncation = false;
  }

  // Merge any files discovered from initial truncated listing too (deduped by path)
  const seenPaths = new Set(collected.map((e) => e.path));
  for (const item of rootResp.data.tree || []) {
    if (item.type === 'blob' && !seenPaths.has(item.path)) {
      seenPaths.add(item.path);
      collected.push(item);
    }
  }

  return { entries: collected, treeTruncated: partialTruncation };
}

function countUniqueFolders(paths: string[]): number {
  const dirs = new Set<string>();
  for (const p of paths) {
    const parts = p.split('/');
    for (let i = 1; i < parts.length; i += 1) {
      dirs.add(parts.slice(0, i).join('/'));
    }
  }
  return dirs.size;
}

function decodeGitHubBlobContent(blob: GitHubBlobApi): { content: string; isBinary: boolean } {
  const rawContent = blob.content || '';
  if (blob.encoding === 'base64') {
    const buf = Buffer.from(rawContent.replace(/\s+/g, ''), 'base64');
    // Check first 8KB for NUL bytes indicating binary content
    const inspectLen = Math.min(buf.length, 8192);
    for (let i = 0; i < inspectLen; i += 1) {
      if (buf[i] === 0) {
        return { content: '', isBinary: true };
      }
    }
    return { content: buf.toString('utf8'), isBinary: false };
  }
  if (rawContent.includes('\0')) {
    return { content: '', isBinary: true };
  }
  return { content: rawContent, isBinary: false };
}

export async function streamImportGitHubRepository(params: {
  userId: string;
  owner: string;
  repo: string;
  branch: string;
  reqForConfig?: Parameters<typeof getGitHubConnectConfig>[0];
  signal?: AbortSignal;
  fetchImpl?: FetchLike;
  onProgress: (event: GitHubImportProgressEvent) => void;
}): Promise<{ files: CodeProjectFile[]; metadata: GitHubImportMetadata }> {
  const { userId, onProgress, signal, fetchImpl, reqForConfig } = params;
  const owner = validateOwnerOrRepoSlug(params.owner, 'owner');
  const repo = validateOwnerOrRepoSlug(params.repo, 'repo');
  const branch = validateBranchRef(params.branch);

  const skippedFiles: GitHubSkippedItem[] = [];
  const fileErrors: Array<{ path: string; reason: string }> = [];
  let filesDiscovered = 0;
  let filesDownloaded = 0;
  let foldersCreated = 0;

  const emitProgress = (
    stage: GitHubImportProgressEvent['stage'],
    stageIndex: number,
    label: string,
    detail?: string,
  ) => {
    onProgress({
      type: 'progress',
      stage,
      stageIndex,
      totalStages: 7,
      label,
      detail,
      filesDiscovered,
      filesDownloaded,
      foldersCreated,
      skippedCount: skippedFiles.length,
      fileErrors: fileErrors.slice(-10),
    });
  };

  // Stage 1: Connecting to GitHub
  emitProgress('connecting', 1, 'Connecting to GitHub', 'Verifying your GitHub authorization...');
  const { token: userToken, grantAccessUrl } = await requireUserGitHubToken(userId, reqForConfig);
  await verifyGitHubAccountWithToken(userToken, fetchImpl);

  // Stage 2: Fetching repository information
  emitProgress(
    'fetching_repo',
    2,
    'Fetching repository information',
    `Loading metadata for ${owner}/${repo}...`,
  );
  const { data: rawRepo, activeToken: token } = await githubRequestWithInstallationFallback<GitHubRepoApi>({
    userToken,
    owner,
    apiPath: `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`,
    signal,
    fetchImpl,
    grantAccessUrl,
    context: 'repo',
  });
  const repoItem = mapRepoItem(rawRepo);

  // Stage 3: Loading branches
  emitProgress(
    'loading_branches',
    3,
    'Loading branches',
    `Resolving branch "${branch}" and latest commit SHA...`,
  );
  const { data: branchData } = await githubRequest<GitHubBranchApi>(
    token,
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/branches/${encodeURIComponent(branch)}`,
    { signal, fetchImpl, grantAccessUrl, context: 'branch' },
  );
  const commitSha = branchData.commit?.sha;
  if (!commitSha) {
    throw new GitHubServiceError(
      `Branch "${branch}" has no commits.`,
      409,
      'GITHUB_EMPTY_REPO',
    );
  }

  // Stage 4: Reading repository tree
  emitProgress(
    'reading_tree',
    4,
    'Reading repository tree',
    `Reading Git tree at ${commitSha.slice(0, 7)}...`,
  );
  const { entries: rawTree, treeTruncated } = await fetchCompleteTreeWithTruncationFallback({
    token,
    owner,
    repo,
    commitSha,
    grantAccessUrl,
    signal,
    fetchImpl,
  });

  const allBlobs = rawTree.filter((entry) => entry.type === 'blob');
  if (allBlobs.length === 0) {
    throw new GitHubServiceError(
      'This branch contains no importable files.',
      409,
      'GITHUB_EMPTY_REPO',
    );
  }

  const candidates: TreeBlobCandidate[] = [];
  for (const entry of allBlobs) {
    const check = sanitizeAndClassifyRepoPath(entry.path, entry.size);
    if (!check.allowed) {
      skippedFiles.push(check.item);
      continue;
    }
    candidates.push({
      path: check.normalizedPath,
      sha: entry.sha,
      size: entry.size || 0,
    });
  }

  // Sort by import priority so manifests, source folders, and docs always survive caps
  candidates.sort((a, b) => {
    const pa = fileImportPriority(a.path);
    const pb = fileImportPriority(b.path);
    if (pa !== pb) return pa - pb;
    return a.path.localeCompare(b.path);
  });

  const selectedCandidates: TreeBlobCandidate[] = [];
  let estimatedBytes = 0;
  let capped = false;
  for (const cand of candidates) {
    if (selectedCandidates.length >= MAX_IMPORT_FILES) {
      capped = true;
      skippedFiles.push({
        path: cand.path,
        reason: `Skipped because workspace import cap (${MAX_IMPORT_FILES} files) was reached`,
        category: 'limit',
      });
      continue;
    }
    if (estimatedBytes + cand.size > MAX_IMPORT_TOTAL_BYTES && selectedCandidates.length > 0) {
      capped = true;
      skippedFiles.push({
        path: cand.path,
        reason: `Skipped because ${Math.round(MAX_IMPORT_TOTAL_BYTES / (1024 * 1024))} MB workspace import limit was reached`,
        category: 'limit',
      });
      continue;
    }
    estimatedBytes += cand.size;
    selectedCandidates.push(cand);
  }

  filesDiscovered = selectedCandidates.length;
  foldersCreated = countUniqueFolders(selectedCandidates.map((c) => c.path));

  if (selectedCandidates.length === 0) {
    throw new GitHubServiceError(
      'No supported text/source files were found in this repository after applying size and security filters.',
      422,
      'GITHUB_VALIDATION_ERROR',
    );
  }

  // Stage 5: Downloading files
  emitProgress(
    'downloading_files',
    5,
    'Downloading files',
    `0 of ${filesDiscovered} files downloaded...`,
  );

  const importedFiles: CodeProjectFile[] = [];
  let totalImportedBytes = 0;

  for (let i = 0; i < selectedCandidates.length; i += BLOB_DOWNLOAD_CONCURRENCY) {
    if (signal?.aborted) {
      throw new GitHubServiceError('Import cancelled.', 499, 'GITHUB_NETWORK_ERROR');
    }
    const batch = selectedCandidates.slice(i, i + BLOB_DOWNLOAD_CONCURRENCY);
    const batchResults = await Promise.allSettled(
      batch.map(async (item) => {
        const { data: blob } = await githubRequest<GitHubBlobApi>(
          token,
          `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/blobs/${encodeURIComponent(item.sha)}`,
          { signal, fetchImpl, grantAccessUrl, context: 'repo' },
        );
        const decoded = decodeGitHubBlobContent(blob);
        return { item, decoded, byteSize: blob.size || Buffer.byteLength(decoded.content, 'utf8') };
      }),
    );

    for (let j = 0; j < batch.length; j += 1) {
      const target = batch[j];
      const settled = batchResults[j];
      if (settled.status === 'rejected') {
        const err = settled.reason;
        const msg =
          err instanceof Error ? err.message : 'Failed to download blob from GitHub.';
        fileErrors.push({ path: target.path, reason: msg });
        skippedFiles.push({ path: target.path, reason: msg, category: 'error' });
        continue;
      }

      const { decoded, byteSize } = settled.value;
      if (decoded.isBinary) {
        skippedFiles.push({
          path: target.path,
          reason: 'Binary content detected (NUL bytes)',
          category: 'binary',
        });
        continue;
      }

      const contentBytes = Buffer.byteLength(decoded.content, 'utf8');
      if (contentBytes > MAX_SINGLE_FILE_BYTES) {
        skippedFiles.push({
          path: target.path,
          reason: `File size (${Math.round(contentBytes / 1024)} KB) exceeded limit`,
          category: 'oversized',
        });
        continue;
      }

      if (totalImportedBytes + contentBytes > MAX_IMPORT_TOTAL_BYTES && importedFiles.length > 0) {
        capped = true;
        skippedFiles.push({
          path: target.path,
          reason: 'Workspace total size limit reached',
          category: 'limit',
        });
        continue;
      }

      totalImportedBytes += contentBytes;
      const sha256 = crypto.createHash('sha256').update(decoded.content, 'utf8').digest('hex');
      const fileName = target.path.split('/').pop() || target.path;

      importedFiles.push({
        path: target.path,
        name: fileName,
        content: decoded.content,
        language: detectCodeLanguage(target.path),
        size: Math.max(byteSize, contentBytes),
        sha256,
        changed: false,
      });
      filesDownloaded += 1;
    }

    emitProgress(
      'downloading_files',
      5,
      'Downloading files',
      `${filesDownloaded} of ${filesDiscovered} files downloaded...`,
    );
  }

  if (importedFiles.length === 0) {
    throw new GitHubServiceError(
      fileErrors[0]?.reason || 'Could not download any importable source files from this repository.',
      422,
      'GITHUB_NETWORK_ERROR',
    );
  }

  // Stage 6: Building workspace structure
  foldersCreated = countUniqueFolders(importedFiles.map((f) => f.path));
  emitProgress(
    'building_workspace',
    6,
    'Building workspace structure',
    `Organized ${importedFiles.length} files across ${foldersCreated} folders...`,
  );

  importedFiles.sort((a, b) => a.path.localeCompare(b.path));

  const importWarnings: string[] = [];
  if (treeTruncated) {
    importWarnings.push(
      'GitHub marked the repository Git tree as very large; subtrees were traversed up to workspace safety limits.',
    );
  }
  if (capped) {
    importWarnings.push(
      `Imported the highest-priority ${importedFiles.length} files within the ${MAX_IMPORT_FILES}-file / ${Math.round(MAX_IMPORT_TOTAL_BYTES / (1024 * 1024))} MB workspace limit.`,
    );
  }
  if (fileErrors.length > 0) {
    importWarnings.push(`${fileErrors.length} file(s) failed to download.`);
  }

  const nowIso = new Date().toISOString();
  const metadata: GitHubImportMetadata = {
    owner: repoItem.ownerLogin || owner,
    repo: repoItem.name || repo,
    repositoryId: repoItem.id,
    branch,
    defaultBranch: repoItem.defaultBranch,
    importedCommitSha: commitSha,
    lastSyncedCommitSha: commitSha,
    importedAt: nowIso,
    visibility: repoItem.visibility,
    privateRepo: repoItem.private,
    sourceUrl: `${repoItem.htmlUrl}/tree/${encodeURIComponent(branch)}`,
    totalFilesFound: allBlobs.length,
    importedFilesCount: importedFiles.length,
    changedFilesCount: 0,
    foldersCreated,
    truncated: treeTruncated || capped,
    treeTruncated,
    skippedFiles: skippedFiles.slice(0, 150),
    fileErrors,
    importWarnings,
  };

  // Stage 7: Preparing PRISM AI
  emitProgress(
    'preparing_studio',
    7,
    'Preparing PRISM AI',
    `Ready with ${importedFiles.length} files from ${metadata.owner}/${metadata.repo}@${branch}.`,
  );

  onProgress({
    type: 'done',
    stage: 'preparing_studio',
    stageIndex: 7,
    totalStages: 7,
    label: 'Preparing PRISM AI',
    detail: `Imported ${importedFiles.length} files across ${foldersCreated} folders.`,
    filesDiscovered,
    filesDownloaded,
    foldersCreated,
    skippedCount: skippedFiles.length,
    fileErrors,
    result: {
      files: importedFiles,
      metadata,
    },
  });

  return { files: importedFiles, metadata };
}

export async function checkGitHubSyncStatus(params: {
  userId: string;
  owner: string;
  repo: string;
  branch: string;
  importedCommitSha?: string;
  reqForConfig?: Parameters<typeof getGitHubConnectConfig>[0];
  fetchImpl?: FetchLike;
}): Promise<GitHubSyncStatusResponse> {
  const { userId, reqForConfig, fetchImpl } = params;
  const owner = validateOwnerOrRepoSlug(params.owner, 'owner');
  const repo = validateOwnerOrRepoSlug(params.repo, 'repo');
  const branch = validateBranchRef(params.branch);
  const importedSha = params.importedCommitSha ? validateCommitSha(params.importedCommitSha) : null;

  const { token: userToken, grantAccessUrl } = await requireUserGitHubToken(userId, reqForConfig);

  const branchesResp = await githubRequestWithInstallationFallback<GitHubBranchApi[]>({
    userToken,
    owner,
    apiPath: `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/branches?per_page=100`,
    fetchImpl,
    grantAccessUrl,
    context: 'branch',
  });
  const token = branchesResp.activeToken;

  const [branchResp, commitsResp] = await Promise.all([
    githubRequest<GitHubBranchApi>(
      token,
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/branches/${encodeURIComponent(branch)}`,
      { fetchImpl, grantAccessUrl, context: 'branch' },
    ),
    githubRequest<GitHubCommitApi[]>(
      token,
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/commits?sha=${encodeURIComponent(branch)}&per_page=15`,
      { fetchImpl, grantAccessUrl, context: 'repo' },
    ),
  ]);

  const availableBranches: GitHubBranchItem[] = branchesResp.data.map((b) => ({
    name: b.name,
    protected: Boolean(b.protected),
    commitSha: b.commit?.sha || '',
  }));

  const latestCommitSha = branchResp.data.commit?.sha || commitsResp.data[0]?.sha || '';
  const recentCommits = commitsResp.data.map(mapCommitItem);
  const latestCommit = recentCommits[0] || null;

  if (!importedSha || importedSha === latestCommitSha) {
    return {
      owner,
      repo,
      branch,
      availableBranches,
      importedCommitSha: importedSha,
      latestCommitSha,
      latestCommit,
      recentCommits,
      aheadByRemote: 0,
      upToDate: Boolean(importedSha && importedSha === latestCommitSha),
      compareUrl: null,
      changedFiles: [],
      truncatedCompare: false,
    };
  }

  const compareResp = await githubRequest<GitHubCompareApi>(
    token,
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/compare/${encodeURIComponent(importedSha)}...${encodeURIComponent(latestCommitSha)}`,
    { fetchImpl, grantAccessUrl, context: 'compare' },
  );

  const rawChanged = compareResp.data.files || [];
  const truncatedCompare = rawChanged.length > MAX_SYNC_DIFF_CONTENT_FILES;
  const subset = rawChanged.slice(0, MAX_SYNC_DIFF_CONTENT_FILES);

  const changedFiles: GitHubChangedFileDiff[] = await Promise.all(
    subset.map(async (f) => {
      const status: GitHubChangedFileDiff['status'] =
        f.status === 'added'
          ? 'added'
          : f.status === 'removed'
            ? 'removed'
            : f.status === 'renamed'
              ? 'renamed'
              : 'modified';

      const pathCheck = sanitizeAndClassifyRepoPath(f.filename);
      if (status === 'removed' || !pathCheck.allowed || !f.sha) {
        return {
          path: f.filename,
          status,
          previousPath: f.previous_filename,
          additions: f.additions || 0,
          deletions: f.deletions || 0,
          patch: f.patch,
          remoteContent: null,
          binaryOrTooLarge: !pathCheck.allowed,
        };
      }

      try {
        const { data: blob } = await githubRequest<GitHubBlobApi>(
          token,
          `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/blobs/${encodeURIComponent(f.sha)}`,
          { fetchImpl, grantAccessUrl, context: 'repo' },
        );
        const decoded = decodeGitHubBlobContent(blob);
        if (decoded.isBinary || Buffer.byteLength(decoded.content, 'utf8') > MAX_SINGLE_FILE_BYTES) {
          return {
            path: f.filename,
            status,
            previousPath: f.previous_filename,
            additions: f.additions || 0,
            deletions: f.deletions || 0,
            patch: f.patch,
            remoteContent: null,
            binaryOrTooLarge: true,
          };
        }
        return {
          path: f.filename,
          status,
          previousPath: f.previous_filename,
          additions: f.additions || 0,
          deletions: f.deletions || 0,
          patch: f.patch,
          remoteContent: decoded.content,
          binaryOrTooLarge: false,
        };
      } catch {
        return {
          path: f.filename,
          status,
          previousPath: f.previous_filename,
          additions: f.additions || 0,
          deletions: f.deletions || 0,
          patch: f.patch,
          remoteContent: null,
          binaryOrTooLarge: false,
        };
      }
    }),
  );

  return {
    owner,
    repo,
    branch,
    availableBranches,
    importedCommitSha: importedSha,
    latestCommitSha,
    latestCommit,
    recentCommits,
    aheadByRemote: compareResp.data.ahead_by || recentCommits.length,
    upToDate: false,
    compareUrl: compareResp.data.html_url || null,
    changedFiles,
    truncatedCompare,
  };
}

// ---------------------------------------------------------------------------
// Direct GitHub Commit, Push, Preflight, and Pull Request Creation
// ---------------------------------------------------------------------------

const MAX_PUSH_FILES_PER_COMMIT = 120;

function encodeGitHubBranchPath(branch: string): string {
  return branch
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/');
}

function normalizeAndValidatePushFiles(rawFiles: GitHubPushFileChange[]): GitHubPushFileChange[] {
  if (!Array.isArray(rawFiles) || rawFiles.length === 0) {
    throw new GitHubServiceError(
      'Select or modify at least one file before pushing to GitHub.',
      400,
      'GITHUB_VALIDATION_ERROR',
    );
  }
  if (rawFiles.length > MAX_PUSH_FILES_PER_COMMIT) {
    throw new GitHubServiceError(
      `Too many changed files in a single commit (maximum ${MAX_PUSH_FILES_PER_COMMIT}).`,
      400,
      'GITHUB_VALIDATION_ERROR',
    );
  }

  const byPath = new Map<string, GitHubPushFileChange>();
  for (const raw of rawFiles) {
    if (!raw || typeof raw.path !== 'string') {
      throw new GitHubServiceError('Invalid file change entry.', 400, 'GITHUB_VALIDATION_ERROR');
    }
    const normalizedPath = raw.path.trim().replace(/\\/g, '/').replace(/^\/+/, '');
    if (
      !normalizedPath ||
      normalizedPath.includes('\0') ||
      normalizedPath.split('/').some((seg) => !seg || seg === '.' || seg === '..' || seg.toLowerCase() === '.git')
    ) {
      throw new GitHubServiceError(
        `Unsafe repository file path "${raw.path}" rejected.`,
        400,
        'GITHUB_VALIDATION_ERROR',
      );
    }

    const status: GitHubPushFileChange['status'] =
      raw.status === 'added' || raw.status === 'deleted' ? raw.status : 'modified';
    const content = status === 'deleted' ? undefined : typeof raw.content === 'string' ? raw.content : '';
    if (typeof content === 'string' && Buffer.byteLength(content, 'utf8') > MAX_SINGLE_FILE_BYTES) {
      throw new GitHubServiceError(
        `File "${normalizedPath}" exceeds the ${Math.round(MAX_SINGLE_FILE_BYTES / 1024)} KB single-file limit.`,
        400,
        'GITHUB_VALIDATION_ERROR',
      );
    }

    byPath.set(normalizedPath, {
      path: normalizedPath,
      status,
      content,
      additions: Number.isFinite(raw.additions) ? Math.max(0, Math.floor(raw.additions)) : 0,
      deletions: Number.isFinite(raw.deletions) ? Math.max(0, Math.floor(raw.deletions)) : 0,
    });
  }

  return Array.from(byPath.values());
}

interface GitHubGitCommitApi {
  sha: string;
  html_url?: string;
  tree: { sha: string };
}

interface GitHubGitBlobCreateApi {
  sha: string;
}

interface GitHubGitTreeCreateApi {
  sha: string;
}

interface GitHubPullRequestApi {
  number: number;
  title: string;
  html_url: string;
}

async function resolveBranchInfoSafe(params: {
  token: string;
  owner: string;
  repo: string;
  branch: string;
  grantAccessUrl: string | null;
  fetchImpl?: FetchLike;
}): Promise<{ exists: boolean; protected: boolean; headSha: string | null }> {
  try {
    const resp = await githubRequest<GitHubBranchApi>(
      params.token,
      `/repos/${encodeURIComponent(params.owner)}/${encodeURIComponent(params.repo)}/branches/${encodeGitHubBranchPath(params.branch)}`,
      { fetchImpl: params.fetchImpl, grantAccessUrl: params.grantAccessUrl, context: 'branch' },
    );
    return {
      exists: true,
      protected: Boolean(resp.data.protected),
      headSha: resp.data.commit?.sha || null,
    };
  } catch (err) {
    if (err instanceof GitHubServiceError && err.code === 'GITHUB_BRANCH_NOT_FOUND') {
      return { exists: false, protected: false, headSha: null };
    }
    throw err;
  }
}

export async function preflightGitHubPush(params: {
  userId: string;
  request: GitHubPushPreflightRequest;
  reqForConfig?: Parameters<typeof getGitHubConnectConfig>[0];
  fetchImpl?: FetchLike;
}): Promise<GitHubPushPreflightResponse> {
  const { userId, request, reqForConfig, fetchImpl } = params;
  const owner = validateOwnerOrRepoSlug(request.owner, 'owner');
  const repo = validateOwnerOrRepoSlug(request.repo, 'repo');
  const targetBranch = validateBranchRef(request.targetBranch);
  const createBranch = Boolean(request.createBranch);
  const requestedBaseSha = request.baseCommitSha ? validateCommitSha(request.baseCommitSha) : null;
  const validatedFiles = normalizeAndValidatePushFiles(request.files);

  const secretScan = scanOutgoingChangesForSecrets(validatedFiles);
  const { token: userToken, grantAccessUrl } = await requireUserGitHubToken(userId, reqForConfig);

  const { data: rawRepo, activeToken } = await githubRequestWithInstallationFallback<GitHubRepoApi>({
    userToken,
    owner,
    apiPath: `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`,
    fetchImpl,
    grantAccessUrl,
    context: 'repo',
  });

  const repoItem = mapRepoItem(rawRepo);
  const defaultBranch = repoItem.defaultBranch || 'main';
  const baseBranch = request.baseBranch ? validateBranchRef(request.baseBranch) : defaultBranch;

  let canPush = true;
  let pushPermissionReason: string | undefined;
  if (rawRepo.archived) {
    canPush = false;
    pushPermissionReason = 'This GitHub repository is archived and read-only.';
  } else if (
    rawRepo.permissions &&
    !rawRepo.permissions.push &&
    !rawRepo.permissions.admin &&
    !rawRepo.permissions.maintain
  ) {
    canPush = false;
    pushPermissionReason =
      'Your GitHub connection has read-only access to this repository. Push access is required.';
  }

  const targetInfo = await resolveBranchInfoSafe({
    token: activeToken,
    owner,
    repo,
    branch: targetBranch,
    grantAccessUrl,
    fetchImpl,
  });

  let resolvedBaseSha = requestedBaseSha;
  let baseBranchHeadSha: string | null = null;
  if (createBranch) {
    if (baseBranch === targetBranch && targetInfo.exists) {
      baseBranchHeadSha = targetInfo.headSha;
    } else {
      const baseInfo = await resolveBranchInfoSafe({
        token: activeToken,
        owner,
        repo,
        branch: baseBranch,
        grantAccessUrl,
        fetchImpl,
      });
      baseBranchHeadSha = baseInfo.headSha;
    }
    if (!resolvedBaseSha) {
      resolvedBaseSha = baseBranchHeadSha;
    }
  } else if (!resolvedBaseSha) {
    resolvedBaseSha = targetInfo.headSha;
  }

  let conflictDetected = false;
  let conflictMessage: string | undefined;

  if (createBranch) {
    if (targetInfo.exists) {
      conflictDetected = true;
      conflictMessage = `Branch "${targetBranch}" already exists on GitHub. Choose a unique branch name or switch to "Push to existing branch".`;
    } else if (!resolvedBaseSha) {
      conflictDetected = true;
      conflictMessage = `Base branch "${baseBranch}" was not found or has no commits yet.`;
    }
  } else {
    if (!targetInfo.exists) {
      conflictDetected = true;
      conflictMessage = `Branch "${targetBranch}" does not exist on GitHub. Choose "Create new branch" instead.`;
    } else if (targetInfo.protected) {
      canPush = false;
      pushPermissionReason = `Branch "${targetBranch}" is protected on GitHub. Create a new branch and open a Pull Request instead.`;
    } else if (requestedBaseSha && targetInfo.headSha && requestedBaseSha !== targetInfo.headSha) {
      conflictDetected = true;
      conflictMessage = `Remote branch "${targetBranch}" moved to ${targetInfo.headSha.slice(0, 7)} after your import (${requestedBaseSha.slice(0, 7)}). Sync remote changes or push to a new branch.`;
    }
  }

  return {
    ok: canPush && !conflictDetected && secretScan.clean,
    repoFullName: repoItem.fullName,
    defaultBranch,
    canPush,
    pushPermissionReason,
    targetBranchExists: targetInfo.exists,
    targetBranchProtected: targetInfo.protected,
    remoteHeadSha: targetInfo.headSha ?? baseBranchHeadSha,
    baseCommitSha: resolvedBaseSha,
    conflictDetected,
    conflictMessage,
    secretScan,
  };
}

export async function pushChangesToGitHub(params: {
  userId: string;
  request: GitHubPushCommitRequest;
  reqForConfig?: Parameters<typeof getGitHubConnectConfig>[0];
  fetchImpl?: FetchLike;
}): Promise<GitHubPushCommitResult> {
  const { userId, request, reqForConfig, fetchImpl } = params;
  if (request.confirmed !== true) {
    throw new GitHubServiceError(
      'Explicit confirmation is required before pushing commits to GitHub.',
      400,
      'GITHUB_VALIDATION_ERROR',
    );
  }

  const commitMessage = (request.commitMessage || '').trim();
  if (!commitMessage) {
    throw new GitHubServiceError(
      'A commit message is required.',
      400,
      'GITHUB_VALIDATION_ERROR',
    );
  }
  if (commitMessage.length > 500) {
    throw new GitHubServiceError(
      'Commit message cannot exceed 500 characters.',
      400,
      'GITHUB_VALIDATION_ERROR',
    );
  }

  const owner = validateOwnerOrRepoSlug(request.owner, 'owner');
  const repo = validateOwnerOrRepoSlug(request.repo, 'repo');
  const targetBranch = validateBranchRef(request.targetBranch);
  const createBranch = Boolean(request.createBranch);
  const requestedBaseSha = request.baseCommitSha ? validateCommitSha(request.baseCommitSha) : null;
  const validatedFiles = normalizeAndValidatePushFiles(request.files);

  // Mandatory outgoing secret & credential file block gate
  const secretScan = scanOutgoingChangesForSecrets(validatedFiles);
  if (!secretScan.clean) {
    throw new GitHubServiceError(
      `${secretScan.summary} Remove or redact sensitive values before pushing.`,
      422,
      'GITHUB_SECRET_DETECTED',
    );
  }

  const { token: userToken, grantAccessUrl } = await requireUserGitHubToken(userId, reqForConfig);

  const { data: rawRepo, activeToken } = await githubRequestWithInstallationFallback<GitHubRepoApi>({
    userToken,
    owner,
    apiPath: `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`,
    fetchImpl,
    grantAccessUrl,
    context: 'repo',
  });

  const repoItem = mapRepoItem(rawRepo);
  const defaultBranch = repoItem.defaultBranch || 'main';
  const baseBranch = request.baseBranch ? validateBranchRef(request.baseBranch) : defaultBranch;

  if (rawRepo.archived) {
    throw new GitHubServiceError(
      'Cannot push commits to an archived GitHub repository.',
      403,
      'GITHUB_WRITE_PERMISSION_REQUIRED',
      grantAccessUrl,
    );
  }

  if (
    rawRepo.permissions &&
    !rawRepo.permissions.push &&
    !rawRepo.permissions.admin &&
    !rawRepo.permissions.maintain
  ) {
    throw new GitHubServiceError(
      'You do not have write/push permissions for this repository on GitHub.',
      403,
      'GITHUB_WRITE_PERMISSION_REQUIRED',
      grantAccessUrl,
    );
  }

  const targetInfo = await resolveBranchInfoSafe({
    token: activeToken,
    owner,
    repo,
    branch: targetBranch,
    grantAccessUrl,
    fetchImpl,
  });

  let parentCommitSha: string;
  if (createBranch) {
    if (targetInfo.exists) {
      throw new GitHubServiceError(
        `Branch "${targetBranch}" already exists on GitHub. Choose a unique branch name.`,
        409,
        'GITHUB_PUSH_CONFLICT',
      );
    }
    if (requestedBaseSha) {
      parentCommitSha = requestedBaseSha;
    } else {
      const baseInfo = await resolveBranchInfoSafe({
        token: activeToken,
        owner,
        repo,
        branch: baseBranch,
        grantAccessUrl,
        fetchImpl,
      });
      if (!baseInfo.headSha) {
        throw new GitHubServiceError(
          `Base branch "${baseBranch}" was not found or has no commits.`,
          404,
          'GITHUB_BRANCH_NOT_FOUND',
        );
      }
      parentCommitSha = baseInfo.headSha;
    }
  } else {
    if (!targetInfo.exists || !targetInfo.headSha) {
      throw new GitHubServiceError(
        `Branch "${targetBranch}" does not exist on GitHub. Select "Create new branch" instead.`,
        404,
        'GITHUB_BRANCH_NOT_FOUND',
      );
    }
    if (targetInfo.protected) {
      throw new GitHubServiceError(
        `Branch "${targetBranch}" is protected on GitHub. Push to a new branch and open a Pull Request instead.`,
        403,
        'GITHUB_WRITE_PERMISSION_REQUIRED',
        grantAccessUrl,
      );
    }
    if (requestedBaseSha && targetInfo.headSha !== requestedBaseSha) {
      throw new GitHubServiceError(
        `Remote branch "${targetBranch}" changed on GitHub (${targetInfo.headSha.slice(0, 7)} vs imported ${requestedBaseSha.slice(0, 7)}). Sync first or push to a new branch.`,
        409,
        'GITHUB_PUSH_CONFLICT',
      );
    }
    parentCommitSha = targetInfo.headSha;
  }

  // Step 1: Read parent commit to obtain its base tree SHA
  const parentCommitResp = await githubRequest<GitHubGitCommitApi>(
    activeToken,
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/commits/${encodeURIComponent(parentCommitSha)}`,
    { fetchImpl, grantAccessUrl, context: 'git' },
  );
  const baseTreeSha = parentCommitResp.data.tree?.sha;
  if (!baseTreeSha) {
    throw new GitHubServiceError(
      'Unable to resolve base Git tree for parent commit.',
      502,
      'GITHUB_NETWORK_ERROR',
    );
  }

  // Step 2: Create blobs for added / modified files
  const treeEntries: Array<{
    path: string;
    mode: '100644';
    type: 'blob';
    sha: string | null;
  }> = [];

  const nonDeleted = validatedFiles.filter((f) => f.status !== 'deleted');
  const deleted = validatedFiles.filter((f) => f.status === 'deleted');
  for (const d of deleted) {
    treeEntries.push({
      path: d.path,
      mode: '100644',
      type: 'blob',
      sha: null,
    });
  }

  const BLOB_WRITE_CONCURRENCY = 5;
  for (let i = 0; i < nonDeleted.length; i += BLOB_WRITE_CONCURRENCY) {
    const batch = nonDeleted.slice(i, i + BLOB_WRITE_CONCURRENCY);
    const created = await Promise.all(
      batch.map(async (file) => {
        const blobResp = await githubRequest<GitHubGitBlobCreateApi>(
          activeToken,
          `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/blobs`,
          {
            method: 'POST',
            body: {
              content: file.content ?? '',
              encoding: 'utf-8',
            },
            fetchImpl,
            grantAccessUrl,
            context: 'git',
          },
        );
        return { path: file.path, sha: blobResp.data.sha };
      }),
    );
    for (const item of created) {
      treeEntries.push({
        path: item.path,
        mode: '100644',
        type: 'blob',
        sha: item.sha,
      });
    }
  }

  // Step 3: Create tree
  const treeResp = await githubRequest<GitHubGitTreeCreateApi>(
    activeToken,
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/trees`,
    {
      method: 'POST',
      body: {
        base_tree: baseTreeSha,
        tree: treeEntries,
      },
      fetchImpl,
      grantAccessUrl,
      context: 'git',
    },
  );

  // Step 4: Create commit
  const commitResp = await githubRequest<GitHubGitCommitApi>(
    activeToken,
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/commits`,
    {
      method: 'POST',
      body: {
        message: commitMessage,
        tree: treeResp.data.sha,
        parents: [parentCommitSha],
      },
      fetchImpl,
      grantAccessUrl,
      context: 'git',
    },
  );

  const newCommitSha = commitResp.data.sha;

  // Step 5: Create branch ref or fast-forward existing ref (NEVER force push)
  if (createBranch) {
    await githubRequest(
      activeToken,
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/refs`,
      {
        method: 'POST',
        body: {
          ref: `refs/heads/${targetBranch}`,
          sha: newCommitSha,
        },
        fetchImpl,
        grantAccessUrl,
        context: 'git',
      },
    );
  } else {
    await githubRequest(
      activeToken,
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/refs/heads/${encodeGitHubBranchPath(targetBranch)}`,
      {
        method: 'PATCH',
        body: {
          sha: newCommitSha,
          force: false,
        },
        fetchImpl,
        grantAccessUrl,
        context: 'git',
      },
    );
  }

  const commitUrl =
    commitResp.data.html_url ||
    `${repoItem.htmlUrl}/commit/${encodeURIComponent(newCommitSha)}`;
  const compareUrl = `${repoItem.htmlUrl}/compare/${encodeURIComponent(baseBranch)}...${encodeURIComponent(targetBranch)}`;

  return {
    ok: true,
    owner: repoItem.ownerLogin || owner,
    repo: repoItem.name || repo,
    branch: targetBranch,
    createdBranch: createBranch,
    commitSha: newCommitSha,
    shortSha: newCommitSha.slice(0, 7),
    commitUrl,
    compareUrl,
    filesCommittedCount: validatedFiles.length,
    defaultBranch,
  };
}

export async function createGitHubPullRequest(params: {
  userId: string;
  request: GitHubCreatePullRequestInput;
  reqForConfig?: Parameters<typeof getGitHubConnectConfig>[0];
  fetchImpl?: FetchLike;
}): Promise<GitHubCreatePullRequestResult> {
  const { userId, request, reqForConfig, fetchImpl } = params;
  const owner = validateOwnerOrRepoSlug(request.owner, 'owner');
  const repo = validateOwnerOrRepoSlug(request.repo, 'repo');
  const headBranch = validateBranchRef(request.headBranch);
  const baseBranch = validateBranchRef(request.baseBranch);
  const title = (request.title || '').trim();
  const body = (request.body || '').trim();

  if (!title || title.length > 200) {
    throw new GitHubServiceError(
      'Pull Request title is required (up to 200 characters).',
      400,
      'GITHUB_VALIDATION_ERROR',
    );
  }
  if (headBranch === baseBranch) {
    throw new GitHubServiceError(
      'Head branch and base branch must be different to open a Pull Request.',
      400,
      'GITHUB_VALIDATION_ERROR',
    );
  }

  const { token: userToken, grantAccessUrl } = await requireUserGitHubToken(userId, reqForConfig);

  const resp = await githubRequestWithInstallationFallback<GitHubPullRequestApi>({
    userToken,
    owner,
    apiPath: `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls`,
    method: 'POST',
    body: {
      title,
      body: body.slice(0, 10000),
      head: headBranch,
      base: baseBranch,
    },
    fetchImpl,
    grantAccessUrl,
    context: 'pull',
  });

  return {
    ok: true,
    number: resp.data.number,
    title: resp.data.title,
    url: resp.data.html_url,
    headBranch,
    baseBranch,
  };
}

