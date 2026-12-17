import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Request } from 'express';
import {
  decryptSensitiveValue,
  encryptSensitiveValue,
  getAppUrl,
  signEphemeralPayload,
  verifyEphemeralPayload,
} from './authStore.ts';
import {
  IMPORT_LIMITS,
  ImportValidationError,
  buildImportedEntry,
  checkFileExclusionReason,
  extractZipImport,
  sanitizeArchivePath,
} from './zipImportService.ts';
import type {
  GitHubBranchSummary,
  GitHubCommitSummary,
  GitHubConnectionStatus,
  GitHubPullRequestSummary,
  GitHubRepoSummary,
  ImportedFileEntry,
  ImportedWorkspaceDetail,
} from '../src/types/contracts.ts';

interface StoredGitHubAccountRecord {
  userId: string;
  username: string;
  avatarUrl: string | null;
  scopes: string[];
  encryptedToken: string;
  connectedAt: string;
}

interface GlobalGitHubTokenStore {
  byUserId: Map<string, StoredGitHubAccountRecord>;
  initialized: boolean;
  initPromise: Promise<void> | null;
}

declare global {
  var __prismGitHubTokenStore: GlobalGitHubTokenStore | undefined;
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

const GITHUB_KV_KEY = 'prism:github_tokens:v1';

function getLocalTokenFilePath(): string {
  const baseDir = process.env['VERCEL'] ? '/tmp/prism-ai-data' : path.resolve(process.cwd(), '.data');
  return path.join(baseDir, 'prism-github-tokens.json');
}

function getStore(): GlobalGitHubTokenStore {
  if (!globalThis.__prismGitHubTokenStore) {
    globalThis.__prismGitHubTokenStore = {
      byUserId: new Map(),
      initialized: false,
      initPromise: null,
    };
  }
  return globalThis.__prismGitHubTokenStore;
}

async function ensureTokenStore(): Promise<GlobalGitHubTokenStore> {
  const store = getStore();
  if (store.initialized) return store;
  if (store.initPromise) {
    await store.initPromise;
    return store;
  }

  store.initPromise = (async () => {
    let entries: StoredGitHubAccountRecord[] | null = null;
    const kv = getKvConfig();
    if (kv) {
      try {
        const res = await fetch(`${kv.url}/get/${encodeURIComponent(GITHUB_KV_KEY)}`, {
          headers: { Authorization: `Bearer ${kv.token}` },
          cache: 'no-store',
        });
        if (res.ok) {
          const data = (await res.json()) as { result?: string | null };
          if (data.result) entries = JSON.parse(data.result) as StoredGitHubAccountRecord[];
        }
      } catch {
        entries = null;
      }
    }

    if (!entries) {
      try {
        const p = getLocalTokenFilePath();
        if (fs.existsSync(p)) {
          entries = JSON.parse(fs.readFileSync(p, 'utf8')) as StoredGitHubAccountRecord[];
        }
      } catch {
        entries = null;
      }
    }

    for (const item of entries || []) {
      if (item?.userId && item?.encryptedToken) {
        store.byUserId.set(item.userId, item);
      }
    }
    store.initialized = true;
  })();

  await store.initPromise;
  return store;
}

async function persistTokenStore(store: GlobalGitHubTokenStore): Promise<void> {
  const list = Array.from(store.byUserId.values());
  const kv = getKvConfig();
  if (kv) {
    try {
      await fetch(`${kv.url}/set/${encodeURIComponent(GITHUB_KV_KEY)}`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${kv.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(JSON.stringify(list)),
      });
    } catch {
      // fallback silently
    }
  }

  try {
    const p = getLocalTokenFilePath();
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, JSON.stringify(list, null, 2), { encoding: 'utf8', mode: 0o600 });
  } catch {
    // ignore read-only FS
  }
}

export function getGitHubOAuthCredentials(): {
  configured: boolean;
  clientId: string;
  clientSecret: string;
} {
  const clientId = (
    process.env['GITHUB_CLIENT_ID'] ||
    process.env['GITHUB_OAUTH_CLIENT_ID'] ||
    ''
  ).trim();
  const clientSecret = (
    process.env['GITHUB_CLIENT_SECRET'] ||
    process.env['GITHUB_OAUTH_CLIENT_SECRET'] ||
    ''
  ).trim();
  return {
    configured: Boolean(clientId && clientSecret),
    clientId,
    clientSecret,
  };
}

export function getGitHubConnectCallbackUrl(req: Request): string {
  return `${getAppUrl(req)}/api/github/callback`;
}

export async function getGitHubConnectionStatus(
  userId: string,
  req: Request,
): Promise<GitHubConnectionStatus> {
  const store = await ensureTokenStore();
  const rec = store.byUserId.get(userId);
  const { configured } = getGitHubOAuthCredentials();
  const decrypted = rec ? decryptSensitiveValue(rec.encryptedToken) : null;
  const validConnected = Boolean(rec && decrypted);

  return {
    oauthConfigured: configured,
    connected: validConnected,
    username: validConnected ? rec!.username : null,
    avatarUrl: validConnected ? rec!.avatarUrl : null,
    scopes: validConnected ? rec!.scopes : [],
    callbackUrl: getGitHubConnectCallbackUrl(req),
  };
}

interface GitHubConnectStatePayload {
  v: 1;
  userId: string;
  nonce: string;
  exp: number;
}

export const GITHUB_STATE_COOKIE = 'prism_gh_connect_state';

export function buildGitHubConnectUrl(req: Request, userId: string): {
  url: string;
  stateNonce: string;
  callbackUrl: string;
} {
  const creds = getGitHubOAuthCredentials();
  const callbackUrl = getGitHubConnectCallbackUrl(req);
  if (!creds.configured) {
    throw new ImportValidationError(
      `GitHub OAuth is not configured on this server. Set GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET with callback URL ${callbackUrl}. You can still import any public GitHub repository or PR URL directly.`,
      503,
    );
  }

  const nonce = crypto.randomBytes(20).toString('base64url');
  const state = signEphemeralPayload({
    v: 1,
    userId,
    nonce,
    exp: Date.now() + 10 * 60 * 1000,
  } satisfies GitHubConnectStatePayload);

  const authUrl = new URL('https://github.com/login/oauth/authorize');
  authUrl.searchParams.set('client_id', creds.clientId);
  authUrl.searchParams.set('redirect_uri', callbackUrl);
  authUrl.searchParams.set('scope', 'repo read:user');
  authUrl.searchParams.set('state', state);

  return { url: authUrl.toString(), stateNonce: nonce, callbackUrl };
}

export async function completeGitHubConnectCallback(params: {
  req: Request;
  code: string;
  stateToken: string;
  cookieNonce?: string;
}): Promise<{ userId: string; username: string }> {
  const parsed = verifyEphemeralPayload<GitHubConnectStatePayload>(params.stateToken);
  if (!parsed || parsed.v !== 1 || !parsed.userId || parsed.exp < Date.now()) {
    throw new ImportValidationError('GitHub OAuth state expired or invalid.', 400);
  }
  if (params.cookieNonce && parsed.nonce !== params.cookieNonce) {
    throw new ImportValidationError('GitHub OAuth CSRF state mismatch.', 403);
  }

  const creds = getGitHubOAuthCredentials();
  if (!creds.configured) {
    throw new ImportValidationError('GitHub OAuth credentials missing on server.', 503);
  }

  const callbackUrl = getGitHubConnectCallbackUrl(params.req);
  const tokenRes = await fetch('https://github.com/login/oauth/access_token', {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      client_id: creds.clientId,
      client_secret: creds.clientSecret,
      code: params.code,
      redirect_uri: callbackUrl,
    }),
  });

  const tokenData = (await tokenRes.json().catch(() => ({}))) as {
    access_token?: string;
    scope?: string;
    error_description?: string;
  };
  if (!tokenRes.ok || !tokenData.access_token) {
    throw new ImportValidationError(
      tokenData.error_description || 'Failed to exchange GitHub authorization code.',
      401,
    );
  }

  const userRes = await fetch('https://api.github.com/user', {
    headers: {
      Authorization: `Bearer ${tokenData.access_token}`,
      Accept: 'application/vnd.github+json',
      'User-Agent': 'PrismAI-Platform',
    },
  });
  if (!userRes.ok) {
    throw new ImportValidationError('Connected GitHub token could not read profile.', 401);
  }
  const ghUser = (await userRes.json()) as {
    login?: string;
    avatar_url?: string;
  };

  const store = await ensureTokenStore();
  store.byUserId.set(parsed.userId, {
    userId: parsed.userId,
    username: ghUser.login || 'github-user',
    avatarUrl: ghUser.avatar_url || null,
    scopes: (tokenData.scope || '').split(/[\s,]+/).filter(Boolean),
    encryptedToken: encryptSensitiveValue(tokenData.access_token),
    connectedAt: new Date().toISOString(),
  });
  await persistTokenStore(store);

  return {
    userId: parsed.userId,
    username: ghUser.login || 'github-user',
  };
}

export async function disconnectGitHubAccount(userId: string): Promise<void> {
  const store = await ensureTokenStore();
  store.byUserId.delete(userId);
  await persistTokenStore(store);
}

async function getUserGitHubToken(userId: string): Promise<string | null> {
  const store = await ensureTokenStore();
  const rec = store.byUserId.get(userId);
  if (!rec) return null;
  const token = decryptSensitiveValue(rec.encryptedToken);
  if (!token) {
    store.byUserId.delete(userId);
    return null;
  }
  return token;
}

export function parseGitHubTarget(rawInput: string): {
  owner: string;
  repo: string;
  fullName: string;
  prNumber?: number;
  commitSha?: string;
  branch?: string;
} {
  const trimmed = String(rawInput || '').trim();
  if (!trimmed) {
    throw new ImportValidationError('Enter a GitHub repository (owner/repo) or URL.');
  }

  let candidatePath = trimmed;
  if (/^https?:\/\//i.test(trimmed)) {
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      throw new ImportValidationError('Invalid GitHub URL format.');
    }
    if (!/^(?:www\.)?github\.com$/i.test(parsed.hostname)) {
      throw new ImportValidationError('Only github.com URLs or owner/repo names are supported.');
    }
    candidatePath = parsed.pathname.replace(/^\/+|\/+$/g, '');
  }

  const parts = candidatePath.split('/').filter(Boolean);
  if (parts.length < 2) {
    throw new ImportValidationError('Specify repository as "owner/repo" or a full GitHub URL.');
  }

  const owner = parts[0];
  const repo = parts[1].replace(/\.git$/i, '');
  if (!/^[a-zA-Z0-9._-]+$/.test(owner) || !/^[a-zA-Z0-9._-]+$/.test(repo)) {
    throw new ImportValidationError('Invalid GitHub owner or repository name.');
  }

  const result: ReturnType<typeof parseGitHubTarget> = {
    owner,
    repo,
    fullName: `${owner}/${repo}`,
  };

  if (parts[2] === 'pull' && parts[3] && /^\d+$/.test(parts[3])) {
    result.prNumber = Number(parts[3]);
  } else if (parts[2] === 'commit' && parts[3]) {
    result.commitSha = parts[3];
  } else if (parts[2] === 'tree' && parts[3]) {
    result.branch = parts.slice(3).join('/');
  }

  return result;
}

async function githubApiJson<T>(
  url: string,
  token: string | null,
  init?: RequestInit,
): Promise<{ data: T; headers: Headers }> {
  const effectiveToken = token || (process.env['GITHUB_PUBLIC_TOKEN'] || '').trim() || null;
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'PrismAI-Platform',
    'X-GitHub-Api-Version': '2022-11-28',
    ...(init?.headers as Record<string, string> | undefined),
  };
  if (effectiveToken) {
    headers['Authorization'] = `Bearer ${effectiveToken}`;
  }

  const res = await fetch(url, { ...init, headers });
  if (!res.ok) {
    const errBody = (await res.json().catch(() => ({}))) as { message?: string };
    const ghMsg = errBody.message || res.statusText || 'GitHub API error';
    if (res.status === 401) {
      throw new ImportValidationError(
        'GitHub authorization token expired or rejected. Reconnect your GitHub account.',
        401,
      );
    }
    if (res.status === 403 && /rate limit/i.test(ghMsg)) {
      throw new ImportValidationError(
        'GitHub unauthenticated rate limit reached. Connect your GitHub account via OAuth for higher limits.',
        429,
      );
    }
    if (res.status === 404) {
      throw new ImportValidationError(
        effectiveToken
          ? `GitHub resource not found or access not granted: ${ghMsg}`
          : 'Repository or PR not found (if this is a private repository, connect GitHub OAuth first).',
        404,
      );
    }
    throw new ImportValidationError(`GitHub API error (${res.status}): ${ghMsg}`, res.status);
  }

  const data = (await res.json()) as T;
  return { data, headers: res.headers };
}

export async function listRepositoriesForUser(params: {
  userId: string;
  query?: string;
  page?: number;
  perPage?: number;
}): Promise<{
  connected: boolean;
  repos: GitHubRepoSummary[];
  hasMore: boolean;
}> {
  const token = await getUserGitHubToken(params.userId);
  const page = Math.max(1, params.page || 1);
  const perPage = Math.min(30, Math.max(5, params.perPage || 20));
  const query = (params.query || '').trim();

  if (token) {
    // If query looks like owner/repo or user wants global search when connected, search or filter
    const url = `https://api.github.com/user/repos?sort=updated&affiliation=owner,collaborator,organization_member&per_page=100&page=${page}`;
    const { data } = await githubApiJson<
      Array<{
        id: number;
        full_name: string;
        name: string;
        owner: { login: string };
        private: boolean;
        default_branch: string;
        description: string | null;
        language: string | null;
        updated_at: string;
        html_url: string;
      }>
    >(url, token);

    const filtered = query
      ? data.filter(
          (r) =>
            r.full_name.toLowerCase().includes(query.toLowerCase()) ||
            (r.description || '').toLowerCase().includes(query.toLowerCase()),
        )
      : data;

    return {
      connected: true,
      hasMore: data.length === 100,
      repos: filtered.slice(0, perPage).map((r) => ({
        id: r.id,
        fullName: r.full_name,
        name: r.name,
        owner: r.owner.login,
        private: Boolean(r.private),
        defaultBranch: r.default_branch,
        description: r.description,
        language: r.language,
        updatedAt: r.updated_at,
        htmlUrl: r.html_url,
      })),
    };
  }

  // Unauthenticated public repository search when query is provided
  if (query && !query.includes('/')) {
    const url = `https://api.github.com/search/repositories?q=${encodeURIComponent(query)}&sort=stars&per_page=${perPage}&page=${page}`;
    const { data } = await githubApiJson<{
      total_count: number;
      items: Array<{
        id: number;
        full_name: string;
        name: string;
        owner: { login: string };
        private: boolean;
        default_branch: string;
        description: string | null;
        language: string | null;
        updated_at: string;
        html_url: string;
      }>;
    }>(url, null);

    return {
      connected: false,
      hasMore: data.total_count > page * perPage,
      repos: (data.items || []).map((r) => ({
        id: r.id,
        fullName: r.full_name,
        name: r.name,
        owner: r.owner.login,
        private: Boolean(r.private),
        defaultBranch: r.default_branch,
        description: r.description,
        language: r.language,
        updatedAt: r.updated_at,
        htmlUrl: r.html_url,
      })),
    };
  }

  if (query && query.includes('/')) {
    const parsed = parseGitHubTarget(query);
    try {
      const { data } = await githubApiJson<{
        id: number;
        full_name: string;
        name: string;
        owner: { login: string };
        private: boolean;
        default_branch: string;
        description: string | null;
        language: string | null;
        updated_at: string;
        html_url: string;
      }>(`https://api.github.com/repos/${parsed.owner}/${parsed.repo}`, null);

      return {
        connected: false,
        hasMore: false,
        repos: [
          {
            id: data.id,
            fullName: data.full_name,
            name: data.name,
            owner: data.owner.login,
            private: Boolean(data.private),
            defaultBranch: data.default_branch,
            description: data.description,
            language: data.language,
            updatedAt: data.updated_at,
            htmlUrl: data.html_url,
          },
        ],
      };
    } catch (err) {
      if (err instanceof ImportValidationError && err.statusCode === 429) {
        return {
          connected: false,
          hasMore: false,
          repos: [
            {
              id: 0,
              fullName: parsed.fullName,
              name: parsed.repo,
              owner: parsed.owner,
              private: false,
              defaultBranch: 'main',
              description: 'Direct archive import available (GitHub REST metadata rate-limited)',
              language: null,
              updatedAt: new Date().toISOString(),
              htmlUrl: `https://github.com/${parsed.fullName}`,
            },
          ],
        };
      }
      throw err;
    }
  }

  return { connected: false, repos: [], hasMore: false };
}

export async function listRepoBranches(
  userId: string,
  repoInput: string,
  page = 1,
): Promise<GitHubBranchSummary[]> {
  const token = await getUserGitHubToken(userId);
  const target = parseGitHubTarget(repoInput);
  const { data } = await githubApiJson<
    Array<{ name: string; commit: { sha: string }; protected: boolean }>
  >(
    `https://api.github.com/repos/${target.owner}/${target.repo}/branches?per_page=30&page=${Math.max(1, page)}`,
    token,
  );
  return data.map((b) => ({
    name: b.name,
    sha: b.commit.sha,
    protected: Boolean(b.protected),
  }));
}

export async function listRepoCommits(
  userId: string,
  repoInput: string,
  branch?: string,
  page = 1,
): Promise<GitHubCommitSummary[]> {
  const token = await getUserGitHubToken(userId);
  const target = parseGitHubTarget(repoInput);
  const shaParam = branch ? `&sha=${encodeURIComponent(branch)}` : '';
  const { data } = await githubApiJson<
    Array<{
      sha: string;
      commit: { message: string; author?: { name?: string; date?: string } };
      author?: { login?: string } | null;
    }>
  >(
    `https://api.github.com/repos/${target.owner}/${target.repo}/commits?per_page=20&page=${Math.max(1, page)}${shaParam}`,
    token,
  );
  return data.map((c) => ({
    sha: c.sha,
    shortSha: c.sha.slice(0, 7),
    message: (c.commit.message || '').split('\n')[0],
    author: c.author?.login || c.commit.author?.name || 'unknown',
    date: c.commit.author?.date || '',
  }));
}

export async function listRepoPullRequests(
  userId: string,
  repoInput: string,
  state: 'open' | 'closed' | 'all' = 'open',
  page = 1,
): Promise<GitHubPullRequestSummary[]> {
  const token = await getUserGitHubToken(userId);
  const target = parseGitHubTarget(repoInput);
  const { data } = await githubApiJson<
    Array<{
      number: number;
      title: string;
      state: string;
      head: { ref: string };
      base: { ref: string };
      user?: { login?: string } | null;
      updated_at: string;
      html_url: string;
    }>
  >(
    `https://api.github.com/repos/${target.owner}/${target.repo}/pulls?state=${state}&per_page=20&page=${Math.max(1, page)}`,
    token,
  );

  return data.map((pr) => ({
    number: pr.number,
    title: pr.title,
    state: pr.state,
    headRef: pr.head?.ref || '',
    baseRef: pr.base?.ref || '',
    author: pr.user?.login || 'unknown',
    updatedAt: pr.updated_at,
    htmlUrl: pr.html_url,
  }));
}

async function fetchRawGitHubFileText(
  owner: string,
  repo: string,
  ref: string,
  filePath: string,
  token: string | null,
): Promise<string | null> {
  const encodedPath = filePath
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/');
  const effectiveToken = token || (process.env['GITHUB_PUBLIC_TOKEN'] || '').trim() || null;
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github.raw+json',
    'User-Agent': 'PrismAI-Platform',
  };
  if (effectiveToken) {
    headers['Authorization'] = `Bearer ${effectiveToken}`;
  }
  const url = `https://api.github.com/repos/${owner}/${repo}/contents/${encodedPath}?ref=${encodeURIComponent(ref)}`;
  const res = await fetch(url, { headers });
  if (!res.ok) return null;
  const text = await res.text();
  if (text.includes('\0')) return null;
  return text;
}

async function fetchGitHubArchiveImport(params: {
  userId: string;
  owner: string;
  repo: string;
  fullName: string;
  branch?: string;
  token: string | null;
  selectedPaths?: string[];
}): Promise<ImportedWorkspaceDetail | null> {
  const effectiveToken =
    params.token || (process.env['GITHUB_PUBLIC_TOKEN'] || '').trim() || null;
  const candidateRefs = params.branch ? [params.branch] : ['main', 'master'];

  let archiveBytes: Buffer | null = null;
  let resolvedBranch = params.branch || 'main';

  for (const ref of candidateRefs) {
    const archiveUrl = effectiveToken
      ? `https://api.github.com/repos/${params.owner}/${params.repo}/zipball/${encodeURIComponent(ref)}`
      : `https://codeload.github.com/${params.owner}/${params.repo}/zip/refs/heads/${encodeURIComponent(ref)}`;
    const headers: Record<string, string> = {
      'User-Agent': 'PrismAI-Platform',
    };
    if (effectiveToken) {
      headers['Authorization'] = `Bearer ${effectiveToken}`;
      headers['Accept'] = 'application/vnd.github+json';
    }
    const res = await fetch(archiveUrl, { headers, redirect: 'follow' });
    if (res.ok) {
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length > 0 && buf.length <= IMPORT_LIMITS.MAX_ZIP_BYTES) {
        archiveBytes = buf;
        resolvedBranch = ref;
        break;
      }
    } else if (res.status === 401 || res.status === 403) {
      break;
    }
  }

  if (!archiveBytes) return null;

  const extracted = extractZipImport({
    userId: params.userId,
    archiveName: `${params.fullName}.zip`,
    base64Zip: archiveBytes.toString('base64'),
  });

  const filteredFiles = params.selectedPaths?.length
    ? extracted.files.filter((f) => params.selectedPaths!.includes(f.path))
    : extracted.files;

  const finalFiles = filteredFiles.length > 0 ? filteredFiles : extracted.files;
  let commitSha: string | undefined;
  try {
    const refUrl = `https://api.github.com/repos/${params.owner}/${params.repo}/git/ref/heads/${encodeURIComponent(resolvedBranch)}`;
    const refRes = await githubApiJson<{ object?: { sha?: string } }>(refUrl, params.token);
    if (refRes.data?.object?.sha) {
      commitSha = refRes.data.object.sha;
    }
  } catch {
    // Best-effort commit SHA lookup; non-fatal if rate-limited
  }

  return {
    ...extracted,
    sourceType: 'github_repo',
    label: `${params.fullName} (${resolvedBranch})`,
    repoFullName: params.fullName,
    branch: resolvedBranch,
    ...(commitSha ? { commitSha } : {}),
    includedFiles: finalFiles.length,
    totalBytes: finalFiles.reduce((sum, f) => sum + f.size, 0),
    files: finalFiles,
  };
}

/**
 * Imports files from a GitHub repository branch, commit, or Pull Request
 * with automatic sensitive-file exclusion and size/file-count safety limits.
 */
export async function importFromGitHub(params: {
  userId: string;
  repo: string;
  branch?: string;
  commitSha?: string;
  prNumber?: number;
  selectedPaths?: string[];
}): Promise<ImportedWorkspaceDetail> {
  const token = await getUserGitHubToken(params.userId);
  const target = parseGitHubTarget(params.repo);
  const prNumber = params.prNumber ?? target.prNumber;
  const requestedCommit = params.commitSha ?? target.commitSha;

  // Fast 1-request archive path for branch snapshots (avoids burning 40+ GitHub REST quota calls)
  if (typeof prNumber !== 'number' && !requestedCommit) {
    const archiveImport = await fetchGitHubArchiveImport({
      userId: params.userId,
      owner: target.owner,
      repo: target.repo,
      fullName: target.fullName,
      branch: params.branch || target.branch,
      token,
      selectedPaths: params.selectedPaths,
    }).catch(() => null);
    if (archiveImport) {
      return archiveImport;
    }
  }

  const { data: repoMeta } = await githubApiJson<{
    full_name: string;
    default_branch: string;
    private: boolean;
  }>(`https://api.github.com/repos/${target.owner}/${target.repo}`, token);

  const branch = params.branch || target.branch || repoMeta.default_branch;
  const skippedReasons: string[] = [];
  const files: ImportedFileEntry[] = [];
  const seen = new Set<string>();
  let totalFilesCount = 0;

  if (typeof prNumber === 'number' && Number.isFinite(prNumber)) {
    const { data: prMeta } = await githubApiJson<{
      number: number;
      title: string;
      head: { sha: string; ref: string };
      base: { ref: string };
    }>(`https://api.github.com/repos/${target.owner}/${target.repo}/pulls/${prNumber}`, token);

    const { data: changed } = await githubApiJson<
      Array<{
        filename: string;
        status: 'added' | 'modified' | 'removed' | 'renamed';
        patch?: string;
        changes?: number;
      }>
    >(
      `https://api.github.com/repos/${target.owner}/${target.repo}/pulls/${prNumber}/files?per_page=100`,
      token,
    );

    totalFilesCount = changed.length;
    const headSha = prMeta.head.sha;
    let totalBytes = 0;

    for (const item of changed) {
      const pathCheck = sanitizeArchivePath(item.filename);
      if (!pathCheck.ok) {
        skippedReasons.push(pathCheck.reason);
        continue;
      }
      if (params.selectedPaths?.length && !params.selectedPaths.includes(pathCheck.path)) {
        continue;
      }
      const exclusion = checkFileExclusionReason(pathCheck.path);
      if (exclusion) {
        skippedReasons.push(`${pathCheck.path}: ${exclusion}`);
        continue;
      }
      if (files.length >= IMPORT_LIMITS.MAX_FILES_PER_IMPORT) {
        skippedReasons.push('Reached 120-file cap for PR analysis.');
        break;
      }

      let content = '';
      if (item.status !== 'removed') {
        const fetched = await fetchRawGitHubFileText(
          target.owner,
          target.repo,
          headSha,
          pathCheck.path,
          token,
        );
        content = fetched ?? item.patch ?? '';
      } else {
        content = item.patch || `// File removed in PR #${prNumber}`;
      }

      const entry = buildImportedEntry(pathCheck.path, content, seen, {
        status: item.status === 'renamed' ? 'modified' : item.status,
        patch: item.patch,
      });
      totalBytes += entry.size;
      if (totalBytes > IMPORT_LIMITS.MAX_UNCOMPRESSED_BYTES) {
        skippedReasons.push('Reached 6 MB total PR content cap.');
        break;
      }
      files.push(entry);
    }

    if (files.length === 0) {
      throw new ImportValidationError(
        skippedReasons[0] || `No reviewable source files found in PR #${prNumber}.`,
      );
    }

    const now = new Date().toISOString();
    return {
      id: `imp_${crypto.randomUUID()}`,
      userId: params.userId,
      sourceType: 'github_pr',
      label: `${repoMeta.full_name} PR #${prNumber}`,
      repoFullName: repoMeta.full_name,
      branch: prMeta.head.ref,
      commitSha: headSha,
      prNumber,
      prTitle: prMeta.title,
      totalFiles: totalFilesCount,
      includedFiles: files.length,
      skippedFiles: Math.max(0, totalFilesCount - files.length),
      skippedReasons: skippedReasons.slice(0, 20),
      totalBytes: files.reduce((s, f) => s + f.size, 0),
      files,
      rawDiff: files
        .filter((f) => f.patch)
        .map((f) => `--- ${f.path}\n${f.patch}`)
        .join('\n\n')
        .slice(0, 60000),
      createdAt: now,
      updatedAt: now,
    };
  }

  // Commit diff import when commitSha is explicitly specified
  if (requestedCommit) {
    const { data: commitData } = await githubApiJson<{
      sha: string;
      commit: { message: string };
      files?: Array<{
        filename: string;
        status: 'added' | 'modified' | 'removed' | 'renamed';
        patch?: string;
      }>;
    }>(
      `https://api.github.com/repos/${target.owner}/${target.repo}/commits/${encodeURIComponent(requestedCommit)}`,
      token,
    );

    const changed = commitData.files || [];
    totalFilesCount = changed.length;
    let totalBytes = 0;

    for (const item of changed) {
      const pathCheck = sanitizeArchivePath(item.filename);
      if (!pathCheck.ok) {
        skippedReasons.push(pathCheck.reason);
        continue;
      }
      const exclusion = checkFileExclusionReason(pathCheck.path);
      if (exclusion) {
        skippedReasons.push(`${pathCheck.path}: ${exclusion}`);
        continue;
      }
      if (files.length >= IMPORT_LIMITS.MAX_FILES_PER_IMPORT) break;

      const content =
        item.status !== 'removed'
          ? (await fetchRawGitHubFileText(
              target.owner,
              target.repo,
              commitData.sha,
              pathCheck.path,
              token,
            )) ??
            item.patch ??
            ''
          : item.patch || '// File removed in commit';

      const entry = buildImportedEntry(pathCheck.path, content, seen, {
        status: item.status === 'renamed' ? 'modified' : item.status,
        patch: item.patch,
      });
      totalBytes += entry.size;
      if (totalBytes > IMPORT_LIMITS.MAX_UNCOMPRESSED_BYTES) break;
      files.push(entry);
    }

    if (files.length === 0) {
      throw new ImportValidationError('No reviewable files found in commit.');
    }

    const now = new Date().toISOString();
    return {
      id: `imp_${crypto.randomUUID()}`,
      userId: params.userId,
      sourceType: 'github_commit',
      label: `${repoMeta.full_name} @ ${commitData.sha.slice(0, 7)}`,
      repoFullName: repoMeta.full_name,
      branch,
      commitSha: commitData.sha,
      totalFiles: totalFilesCount,
      includedFiles: files.length,
      skippedFiles: Math.max(0, totalFilesCount - files.length),
      skippedReasons: skippedReasons.slice(0, 20),
      totalBytes: files.reduce((s, f) => s + f.size, 0),
      files,
      createdAt: now,
      updatedAt: now,
    };
  }

  // Repository tree import (respecting selectedPaths or prioritizing key source files up to 45 files per snapshot)
  const { data: treeData } = await githubApiJson<{
    sha: string;
    truncated?: boolean;
    tree: Array<{ path: string; type: string; size?: number }>;
  }>(
    `https://api.github.com/repos/${target.owner}/${target.repo}/git/trees/${encodeURIComponent(branch)}?recursive=1`,
    token,
  );

  const blobs = (treeData.tree || []).filter((node) => node.type === 'blob');
  totalFilesCount = blobs.length;
  const candidateFiles: Array<{ path: string; size: number }> = [];

  for (const blob of blobs) {
    const pathCheck = sanitizeArchivePath(blob.path);
    if (!pathCheck.ok) {
      skippedReasons.push(pathCheck.reason);
      continue;
    }
    if (params.selectedPaths?.length && !params.selectedPaths.includes(pathCheck.path)) {
      continue;
    }
    const exclusion = checkFileExclusionReason(pathCheck.path);
    if (exclusion) {
      if (skippedReasons.length < 25) skippedReasons.push(`${pathCheck.path}: ${exclusion}`);
      continue;
    }
    if ((blob.size || 0) > IMPORT_LIMITS.MAX_FILE_BYTES) {
      if (skippedReasons.length < 25) skippedReasons.push(`${pathCheck.path}: Exceeds size limit`);
      continue;
    }
    candidateFiles.push({ path: pathCheck.path, size: blob.size || 0 });
  }

  // Fetch up to 40 files cleanly in small concurrent batches so serverless timeout stays low
  const MAX_REPO_FILES_FETCH = params.selectedPaths?.length ? IMPORT_LIMITS.MAX_FILES_PER_IMPORT : 40;
  const toFetch = candidateFiles.slice(0, MAX_REPO_FILES_FETCH);
  if (candidateFiles.length > MAX_REPO_FILES_FETCH) {
    skippedReasons.push(
      `Imported first ${MAX_REPO_FILES_FETCH} of ${candidateFiles.length} eligible source files.`,
    );
  }

  let totalBytes = 0;
  const batchSize = 6;
  for (let i = 0; i < toFetch.length; i += batchSize) {
    const batch = toFetch.slice(i, i + batchSize);
    const fetchedBatch = await Promise.all(
      batch.map(async (item) => {
        const text = await fetchRawGitHubFileText(
          target.owner,
          target.repo,
          branch,
          item.path,
          token,
        );
        return { path: item.path, text };
      }),
    );
    for (const res of fetchedBatch) {
      if (res.text === null) continue;
      const entry = buildImportedEntry(res.path, res.text, seen);
      totalBytes += entry.size;
      if (totalBytes > IMPORT_LIMITS.MAX_UNCOMPRESSED_BYTES) {
        skippedReasons.push('Reached 6 MB total repository source limit.');
        break;
      }
      files.push(entry);
    }
    if (totalBytes > IMPORT_LIMITS.MAX_UNCOMPRESSED_BYTES) break;
  }

  if (files.length === 0) {
    throw new ImportValidationError(
      skippedReasons[0] || `No readable source files found in ${repoMeta.full_name} (${branch}).`,
    );
  }

  const now = new Date().toISOString();
  return {
    id: `imp_${crypto.randomUUID()}`,
    userId: params.userId,
    sourceType: 'github_repo',
    label: `${repoMeta.full_name} (${branch})`,
    repoFullName: repoMeta.full_name,
    branch,
    commitSha: treeData.sha,
    totalFiles: totalFilesCount,
    includedFiles: files.length,
    skippedFiles: Math.max(0, totalFilesCount - files.length),
    skippedReasons: skippedReasons.slice(0, 20),
    totalBytes,
    files,
    createdAt: now,
    updatedAt: now,
  };
}

/**
 * Posts a consolidated review comment onto a GitHub Pull Request ONLY after
 * explicit confirmation and with an authenticated user GitHub token.
 */
export async function publishPullRequestComment(params: {
  userId: string;
  repoFullName: string;
  prNumber: number;
  body: string;
  confirmed: boolean;
}): Promise<{ id: string; htmlUrl: string }> {
  if (!params.confirmed) {
    throw new ImportValidationError(
      'Explicit confirmation is required before posting comments to GitHub.',
      400,
    );
  }
  const token = await getUserGitHubToken(params.userId);
  if (!token) {
    throw new ImportValidationError(
      'Connect your GitHub account via OAuth before publishing Pull Request comments.',
      401,
    );
  }
  const target = parseGitHubTarget(params.repoFullName);
  const trimmedBody = params.body.trim();
  if (!trimmedBody) {
    throw new ImportValidationError('Comment body cannot be empty.');
  }

  const { data } = await githubApiJson<{ id: number; html_url: string }>(
    `https://api.github.com/repos/${target.owner}/${target.repo}/issues/${params.prNumber}/comments`,
    token,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ body: trimmedBody }),
    },
  );

  return {
    id: String(data.id),
    htmlUrl: data.html_url,
  };
}

function assertSafeGitBranchName(branch: string): string {
  const clean = branch.trim();
  if (!clean || clean.length > 120 || !/^[A-Za-z0-9._/-]+$/.test(clean) || clean.includes('..')) {
    throw new ImportValidationError('Invalid Git branch name.');
  }
  return clean;
}

export async function createGitHubBranch(params: {
  userId: string;
  repoFullName: string;
  branchName: string;
  fromBranch?: string;
}): Promise<{ branch: string; sha: string }> {
  const token = await getUserGitHubToken(params.userId);
  if (!token) {
    throw new ImportValidationError(
      'Connect your GitHub account via OAuth before creating branches.',
      401,
    );
  }
  const target = parseGitHubTarget(params.repoFullName);
  const branchName = assertSafeGitBranchName(params.branchName);
  if (branchName === 'main' || branchName === 'master') {
    throw new ImportValidationError('Create a non-main feature branch name (e.g. feat/prism-fix).');
  }

  const baseBranch = params.fromBranch ? assertSafeGitBranchName(params.fromBranch) : 'main';
  const { data: baseRef } = await githubApiJson<{ object: { sha: string } }>(
    `https://api.github.com/repos/${target.owner}/${target.repo}/git/ref/heads/${encodeURIComponent(baseBranch)}`,
    token,
  );

  await githubApiJson<{ ref: string }>(
    `https://api.github.com/repos/${target.owner}/${target.repo}/git/refs`,
    token,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ref: `refs/heads/${branchName}`,
        sha: baseRef.object.sha,
      }),
    },
  );

  return { branch: branchName, sha: baseRef.object.sha };
}

export async function commitChangesToGitHubBranch(params: {
  userId: string;
  repoFullName: string;
  branchName: string;
  commitMessage: string;
  changes: Array<{ path: string; status: 'added' | 'modified' | 'deleted'; content?: string }>;
  confirmed: boolean;
}): Promise<{ commitSha: string; commitUrl: string; filesCommitted: number }> {
  if (!params.confirmed) {
    throw new ImportValidationError(
      'Explicit user confirmation is required before committing changes to GitHub.',
      400,
    );
  }
  const branchName = assertSafeGitBranchName(params.branchName);
  if (branchName === 'main' || branchName === 'master') {
    throw new ImportValidationError(
      'Direct commits to main/master are blocked. Commit to a feature branch and request Priyatham (P4 Super Admin) Pull Request approval.',
      403,
    );
  }

  const token = await getUserGitHubToken(params.userId);
  if (!token) {
    throw new ImportValidationError(
      'Connect your GitHub account via OAuth before pushing commits.',
      401,
    );
  }
  const target = parseGitHubTarget(params.repoFullName);
  const message = params.commitMessage.trim();
  if (!message || message.length > 500) {
    throw new ImportValidationError('A concise commit message (1-500 characters) is required.');
  }
  if (!params.changes.length) {
    throw new ImportValidationError('No modified, added, or deleted files to commit.');
  }

  // 1. Resolve current branch HEAD commit & tree
  const { data: refData } = await githubApiJson<{ object: { sha: string } }>(
    `https://api.github.com/repos/${target.owner}/${target.repo}/git/ref/heads/${encodeURIComponent(branchName)}`,
    token,
  );
  const parentCommitSha = refData.object.sha;

  const { data: parentCommit } = await githubApiJson<{ tree: { sha: string } }>(
    `https://api.github.com/repos/${target.owner}/${target.repo}/git/commits/${parentCommitSha}`,
    token,
  );

  // 2. Build atomic Git tree entries safely (never accepting .env/secrets or traversal paths)
  const treeEntries: Array<{
    path: string;
    mode: '100644';
    type: 'blob';
    sha: string | null;
  }> = [];

  for (const ch of params.changes) {
    const clean = sanitizeArchivePath(ch.path);
    if (!clean.ok) throw new ImportValidationError(clean.reason);
    const exclusion = checkFileExclusionReason(clean.path);
    if (exclusion && ch.status !== 'deleted') {
      throw new ImportValidationError(exclusion);
    }

    if (ch.status === 'deleted') {
      treeEntries.push({ path: clean.path, mode: '100644', type: 'blob', sha: null });
      continue;
    }

    const { data: blob } = await githubApiJson<{ sha: string }>(
      `https://api.github.com/repos/${target.owner}/${target.repo}/git/blobs`,
      token,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          content: ch.content ?? '',
          encoding: 'utf-8',
        }),
      },
    );
    treeEntries.push({ path: clean.path, mode: '100644', type: 'blob', sha: blob.sha });
  }

  const { data: newTree } = await githubApiJson<{ sha: string }>(
    `https://api.github.com/repos/${target.owner}/${target.repo}/git/trees`,
    token,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        base_tree: parentCommit.tree.sha,
        tree: treeEntries,
      }),
    },
  );

  const { data: newCommit } = await githubApiJson<{ sha: string; html_url: string }>(
    `https://api.github.com/repos/${target.owner}/${target.repo}/git/commits`,
    token,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message,
        tree: newTree.sha,
        parents: [parentCommitSha],
      }),
    },
  );

  await githubApiJson<{ ref: string }>(
    `https://api.github.com/repos/${target.owner}/${target.repo}/git/refs/heads/${encodeURIComponent(branchName)}`,
    token,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sha: newCommit.sha, force: false }),
    },
  );

  return {
    commitSha: newCommit.sha,
    commitUrl: newCommit.html_url,
    filesCommitted: treeEntries.length,
  };
}

export async function createGitHubPullRequest(params: {
  userId: string;
  repoFullName: string;
  title: string;
  body: string;
  headBranch: string;
  baseBranch: string;
  confirmed: boolean;
}): Promise<{ number: number; title: string; htmlUrl: string }> {
  if (!params.confirmed) {
    throw new ImportValidationError(
      'Explicit user confirmation is required before opening a Pull Request.',
      400,
    );
  }
  const token = await getUserGitHubToken(params.userId);
  if (!token) {
    throw new ImportValidationError(
      'Connect your GitHub account via OAuth before opening Pull Requests.',
      401,
    );
  }
  const target = parseGitHubTarget(params.repoFullName);
  const headBranch = assertSafeGitBranchName(params.headBranch);
  const baseBranch = assertSafeGitBranchName(params.baseBranch);
  if (headBranch === baseBranch) {
    throw new ImportValidationError('Head branch and base branch must differ.');
  }
  const title = params.title.trim();
  if (!title) {
    throw new ImportValidationError('Pull Request title is required.');
  }

  const { data } = await githubApiJson<{ number: number; title: string; html_url: string }>(
    `https://api.github.com/repos/${target.owner}/${target.repo}/pulls`,
    token,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title,
        body: params.body.trim(),
        head: headBranch,
        base: baseBranch,
      }),
    },
  );

  return {
    number: data.number,
    title: data.title,
    htmlUrl: data.html_url,
  };
}
