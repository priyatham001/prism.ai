import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, beforeEach, describe, it } from 'node:test';
import type { GitHubImportProgressEvent } from '../src/types/contracts';
import {
  __setGitHubStoreDataDirForTests,
  consumeGitHubConnectState,
  createGitHubConnectState,
  decryptSecretToken,
  deleteUserGitHubConnection,
  encryptSecretToken,
  getGitHubConnectConfig,
  getUserGitHubConnection,
  resolveGitHubAppCallbackUrl,
  saveUserGitHubConnection,
} from '../server/githubConnectionStore';
import {
  __clearInstallationTokenCacheForTests,
  GitHubServiceError,
  assertSafeGitHubApiUrl,
  checkGitHubSyncStatus,
  createGitHubAppJwt,
  getGitHubConnectionStatus,
  getRepositoryDetails,
  listAccessibleRepositories,
  sanitizeAndClassifyRepoPath,
  streamImportGitHubRepository,
  validateBranchRef,
  validateOwnerOrRepoSlug,
} from '../server/githubService';
import { analyzeWithDeterministicCoordinator, toLegacyCodeFindings } from '../server/agents/coordinator/index';
import { analyzeCodeQuality } from '../server/agents/quality/index';

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      ...headers,
    },
  });
}

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'prism-github-test-'));

after(() => {
  fs.rmSync(tempRoot, { recursive: true, force: true });
});

beforeEach(() => {
  const freshDir = fs.mkdtempSync(path.join(tempRoot, 'run-'));
  __setGitHubStoreDataDirForTests(freshDir);
  __clearInstallationTokenCacheForTests();
});

describe('GitHub Connection Store Security & Per-User Isolation', () => {
  it('encrypts tokens with AES-256-GCM and persists across store reload', async () => {
    const subDir = fs.mkdtempSync(path.join(tempRoot, 'persist-'));
    __setGitHubStoreDataDirForTests(subDir);

    const sampleToken = 'gho_testTokenSecret998877';
    const ciphertext = encryptSecretToken(sampleToken);
    assert.ok(ciphertext.startsWith('ght1.'));
    assert.ok(!ciphertext.includes(sampleToken));
    assert.equal(decryptSecretToken(ciphertext), sampleToken);

    await saveUserGitHubConnection({
      userId: 'user-google-1',
      accessToken: sampleToken,
      scopes: ['repo', 'read:user'],
      account: {
        id: 101,
        login: 'priyatham',
        name: 'Priyatham',
        avatarUrl: 'https://avatars.githubusercontent.com/u/101',
        htmlUrl: 'https://github.com/priyatham',
        email: 'dev@example.com',
      },
    });

    const rawDisk = fs.readFileSync(path.join(subDir, 'prism-github-connections.json'), 'utf8');
    assert.ok(!rawDisk.includes(sampleToken), 'Plaintext token must never be written to disk');

    // Reload from disk into memory
    __setGitHubStoreDataDirForTests(subDir);
    const loaded = await getUserGitHubConnection('user-google-1');
    assert.ok(loaded);
    assert.equal(loaded.accessToken, sampleToken);
    assert.equal(loaded.account.login, 'priyatham');
  });

  it('strictly isolates GitHub connections by PRISM userId', async () => {
    await saveUserGitHubConnection({
      userId: 'user-a',
      accessToken: 'gho_token_user_a',
      scopes: ['repo'],
      account: {
        id: 1,
        login: 'alice-gh',
        name: 'Alice',
        avatarUrl: 'https://avatars.githubusercontent.com/u/1',
        htmlUrl: 'https://github.com/alice-gh',
        email: null,
      },
    });

    await saveUserGitHubConnection({
      userId: 'user-b',
      accessToken: 'gho_token_user_b',
      scopes: ['repo'],
      account: {
        id: 2,
        login: 'bob-gh',
        name: 'Bob',
        avatarUrl: 'https://avatars.githubusercontent.com/u/2',
        htmlUrl: 'https://github.com/bob-gh',
        email: null,
      },
    });

    assert.equal((await getUserGitHubConnection('user-a'))?.account.login, 'alice-gh');
    assert.equal((await getUserGitHubConnection('user-b'))?.account.login, 'bob-gh');
    assert.equal(await getUserGitHubConnection('user-c'), null);

    await deleteUserGitHubConnection('user-a');
    assert.equal(await getUserGitHubConnection('user-a'), null);
    assert.equal((await getUserGitHubConnection('user-b'))?.accessToken, 'gho_token_user_b');
  });

  it('enforces single-use browser-bound OAuth CSRF state', async () => {
    const { state, nonce } = createGitHubConnectState(
      'user-microsoft-42',
      'https://example.com/auth/callback/github-connect',
    );

    const wrongNonce = await consumeGitHubConnectState(state, 'wrong-nonce-value');
    assert.equal(wrongNonce.valid, false);

    // Once consumed (even with wrong nonce, jti is marked consumed), replay must fail
    const replayAfterFail = await consumeGitHubConnectState(state, nonce);
    assert.equal(replayAfterFail.valid, false);

    const fresh = createGitHubConnectState(
      'user-apple-9',
      'https://example.com/auth/callback/github-connect',
    );
    const validFirst = await consumeGitHubConnectState(fresh.state, fresh.nonce);
    assert.equal(validFirst.valid, true);
    assert.equal(validFirst.prismUserId, 'user-apple-9');

    const replaySecond = await consumeGitHubConnectState(fresh.state, fresh.nonce);
    assert.equal(replaySecond.valid, false);
  });
});

describe('Path Traversal, Sensitive Exclusion & SSRF Guards', () => {
  it('blocks unsafe paths, .git internals, node_modules, secrets, and binaries while keeping source & .env.example', () => {
    assert.equal(sanitizeAndClassifyRepoPath('../etc/passwd').allowed, false);
    assert.equal(sanitizeAndClassifyRepoPath('.git/config').allowed, false);
    assert.equal(sanitizeAndClassifyRepoPath('node_modules/pkg/index.js').allowed, false);
    assert.equal(sanitizeAndClassifyRepoPath('.env').allowed, false);
    assert.equal(sanitizeAndClassifyRepoPath('.env.production').allowed, false);
    assert.equal(sanitizeAndClassifyRepoPath('keys/prod-server.key').allowed, false);
    assert.equal(sanitizeAndClassifyRepoPath('assets/logo.png').allowed, false);

    assert.deepEqual(sanitizeAndClassifyRepoPath('.env.example'), {
      allowed: true,
      normalizedPath: '.env.example',
    });
    assert.deepEqual(sanitizeAndClassifyRepoPath('src/auth/login.ts'), {
      allowed: true,
      normalizedPath: 'src/auth/login.ts',
    });
    assert.deepEqual(sanitizeAndClassifyRepoPath('package.json'), {
      allowed: true,
      normalizedPath: 'package.json',
    });
  });

  it('rejects malformed slugs, branches, and non-GitHub SSRF targets', () => {
    assert.throws(() => validateOwnerOrRepoSlug('../evil', 'owner'), GitHubServiceError);
    assert.throws(() => validateBranchRef('main..HEAD'), GitHubServiceError);
    assert.throws(() => assertSafeGitHubApiUrl('http://169.254.169.254/latest/meta-data'));
    assert.throws(() => assertSafeGitHubApiUrl('https://evil.example.com/user/repos'));
    assert.equal(
      assertSafeGitHubApiUrl('https://api.github.com/user/repos').hostname,
      'api.github.com',
    );
  });
});

describe('Real GitHub API Workflows (A–G)', () => {
  beforeEach(async () => {
    await saveUserGitHubConnection({
      userId: 'studio-user-1',
      accessToken: 'gho_valid_user_token',
      scopes: ['repo', 'read:user'],
      account: {
        id: 77,
        login: 'priyatham001',
        name: 'Priyatham',
        avatarUrl: 'https://avatars.githubusercontent.com/u/77',
        htmlUrl: 'https://github.com/priyatham001',
        email: 'priyatham@example.com',
      },
    });
  });

  it('Workflows B & C: fetches real repositories with private/org filters and branch selection', async () => {
    const sampleRepos = [
      {
        id: 11,
        name: 'prism.ai',
        full_name: 'priyatham001/prism.ai',
        private: false,
        visibility: 'public',
        description: 'PRISM AI Studio',
        language: 'TypeScript',
        default_branch: 'main',
        updated_at: '2026-12-10T10:00:00Z',
        pushed_at: '2026-12-10T10:00:00Z',
        stargazers_count: 15,
        size: 1200,
        archived: false,
        fork: false,
        html_url: 'https://github.com/priyatham001/prism.ai',
        owner: { login: 'priyatham001', avatar_url: 'https://avatars.githubusercontent.com/u/77', type: 'User' },
        permissions: { admin: true, push: true, pull: true },
      },
      {
        id: 22,
        name: 'vault-core',
        full_name: 'acme-org/vault-core',
        private: true,
        visibility: 'private',
        description: 'Private org service',
        language: 'Go',
        default_branch: 'main',
        updated_at: '2026-12-11T10:00:00Z',
        pushed_at: '2026-12-11T10:00:00Z',
        stargazers_count: 4,
        size: 800,
        archived: false,
        fork: false,
        html_url: 'https://github.com/acme-org/vault-core',
        owner: { login: 'acme-org', avatar_url: 'https://avatars.githubusercontent.com/u/88', type: 'Organization' },
        permissions: { admin: false, push: true, pull: true },
      },
    ];

    const mockFetch = async (input: URL | RequestInfo): Promise<Response> => {
      const url = String(input);
      if (url.includes('/user/repos')) {
        return jsonResponse(sampleRepos, 200, { 'x-ratelimit-remaining': '4999' });
      }
      if (url.endsWith('/repos/acme-org/vault-core')) {
        return jsonResponse(sampleRepos[1]);
      }
      if (url.includes('/repos/acme-org/vault-core/branches')) {
        return jsonResponse([
          { name: 'main', protected: true, commit: { sha: 'aaaa1111bbbb2222cccc3333dddd4444eeee5555' } },
          { name: 'feature/oauth', protected: false, commit: { sha: '1111222233334444555566667777888899990000' } },
        ]);
      }
      if (url.includes('/repos/acme-org/vault-core/commits')) {
        return jsonResponse([
          {
            sha: '1111222233334444555566667777888899990000',
            html_url: 'https://github.com/acme-org/vault-core/commit/1111222',
            commit: {
              message: 'Add OAuth pkce check',
              author: { name: 'Priyatham', date: '2026-12-11T09:00:00Z' },
            },
            author: { login: 'priyatham001', avatar_url: 'https://avatars.githubusercontent.com/u/77' },
          },
        ]);
      }
      return jsonResponse({ message: `Unexpected ${url}` }, 404);
    };

    const orgPrivate = await listAccessibleRepositories(
      'studio-user-1',
      { visibility: 'private', ownerFilter: 'organization', q: 'vault' },
      undefined,
      mockFetch as typeof fetch,
    );
    assert.equal(orgPrivate.repos.length, 1);
    assert.equal(orgPrivate.repos[0].fullName, 'acme-org/vault-core');
    assert.equal(orgPrivate.repos[0].private, true);

    const details = await getRepositoryDetails(
      'studio-user-1',
      'acme-org',
      'vault-core',
      'feature/oauth',
      undefined,
      mockFetch as typeof fetch,
    );
    assert.equal(details.branches.length, 2);
    assert.equal(details.branches[1].name, 'feature/oauth');
    assert.equal(details.latestCommit?.shortSha, '1111222');
    assert.equal(details.privateAccessVerified, true);
  });

  it('Workflows D & E: streams all 7 real stages, handles truncated trees, preserves folders, and reports per-file blob failures', async () => {
    const events: GitHubImportProgressEvent[] = [];
    const blobContent = (text: string) => ({
      sha: 'blobsha',
      size: Buffer.byteLength(text, 'utf8'),
      encoding: 'base64',
      content: Buffer.from(text, 'utf8').toString('base64'),
    });

    const mockFetch = async (input: URL | RequestInfo): Promise<Response> => {
      const url = String(input);
      if (url === 'https://api.github.com/user') {
        return jsonResponse({
          id: 77,
          login: 'priyatham001',
          name: 'Priyatham',
          avatar_url: 'https://avatars.githubusercontent.com/u/77',
          html_url: 'https://github.com/priyatham001',
          email: null,
        });
      }
      if (url === 'https://api.github.com/repos/priyatham001/prism.ai') {
        return jsonResponse({
          id: 11,
          name: 'prism.ai',
          full_name: 'priyatham001/prism.ai',
          private: true,
          visibility: 'private',
          description: 'App',
          language: 'TypeScript',
          default_branch: 'main',
          updated_at: '2026-12-12T10:00:00Z',
          pushed_at: '2026-12-12T10:00:00Z',
          stargazers_count: 1,
          size: 200,
          archived: false,
          fork: false,
          html_url: 'https://github.com/priyatham001/prism.ai',
          owner: { login: 'priyatham001', avatar_url: 'https://avatars.githubusercontent.com/u/77', type: 'User' },
          permissions: { admin: true, push: true, pull: true },
        });
      }
      if (url.endsWith('/branches/develop')) {
        return jsonResponse({
          name: 'develop',
          protected: false,
          commit: { sha: 'commitsha_dev_1234567' },
        });
      }
      if (url.endsWith('/git/trees/commitsha_dev_1234567?recursive=1')) {
        // Simulate truncated=true so breadth-first subtree walker triggers
        return jsonResponse({
          sha: 'commitsha_dev_1234567',
          truncated: true,
          tree: [{ path: 'README.md', type: 'blob', sha: 'sha_readme', size: 25 }],
        });
      }
      if (url.endsWith('/git/trees/commitsha_dev_1234567')) {
        return jsonResponse({
          sha: 'commitsha_dev_1234567',
          truncated: false,
          tree: [
            { path: 'package.json', type: 'blob', sha: 'sha_pkg', size: 40 },
            { path: '.env', type: 'blob', sha: 'sha_env', size: 20 },
            { path: '.git', type: 'tree', sha: 'sha_git_dir' },
            { path: 'node_modules', type: 'tree', sha: 'sha_nm_dir' },
            { path: 'src', type: 'tree', sha: 'sha_src_dir' },
          ],
        });
      }
      if (url.endsWith('/git/trees/sha_src_dir')) {
        return jsonResponse({
          sha: 'sha_src_dir',
          truncated: false,
          tree: [
            { path: 'index.ts', type: 'blob', sha: 'sha_src_index', size: 32 },
            { path: 'broken.ts', type: 'blob', sha: 'sha_src_broken', size: 12 },
          ],
        });
      }
      if (url.endsWith('/git/blobs/sha_readme')) {
        return jsonResponse(blobContent('# PRISM AI\n'));
      }
      if (url.endsWith('/git/blobs/sha_pkg')) {
        return jsonResponse(blobContent('{"name":"prism-app","version":"1.0.0"}'));
      }
      if (url.endsWith('/git/blobs/sha_src_index')) {
        return jsonResponse(blobContent('export const ready = true;\n'));
      }
      if (url.endsWith('/git/blobs/sha_src_broken')) {
        return jsonResponse({ message: 'Blob temporarily unavailable' }, 500);
      }
      return jsonResponse({ message: `Unexpected ${url}` }, 404);
    };

    const result = await streamImportGitHubRepository({
      userId: 'studio-user-1',
      owner: 'priyatham001',
      repo: 'prism.ai',
      branch: 'develop',
      fetchImpl: mockFetch as typeof fetch,
      onProgress: (ev) => events.push(ev),
    });

    const stageIds = events.filter((e) => e.type === 'progress').map((e) => e.stage);
    assert.ok(stageIds.includes('connecting'));
    assert.ok(stageIds.includes('fetching_repo'));
    assert.ok(stageIds.includes('loading_branches'));
    assert.ok(stageIds.includes('reading_tree'));
    assert.ok(stageIds.includes('downloading_files'));
    assert.ok(stageIds.includes('building_workspace'));
    assert.ok(stageIds.includes('preparing_studio'));
    assert.equal(events[events.length - 1]?.type, 'done');

    const paths = result.files.map((f) => f.path);
    assert.deepEqual(paths, ['package.json', 'README.md', 'src/index.ts']);
    assert.equal(result.metadata.branch, 'develop');
    assert.equal(result.metadata.importedCommitSha, 'commitsha_dev_1234567');
    assert.equal(result.metadata.foldersCreated, 1);
    assert.equal(result.metadata.fileErrors?.length, 1);
    assert.equal(result.metadata.fileErrors?.[0].path, 'src/broken.ts');
    assert.ok(result.metadata.skippedFiles?.some((s) => s.path === '.env' && s.category === 'sensitive'));
  });

  it('Workflow F: detects remote commits and returns diff content without clobbering local files', async () => {
    const mockFetch = async (input: URL | RequestInfo): Promise<Response> => {
      const url = String(input);
      if (url.includes('/branches?')) {
        return jsonResponse([{ name: 'main', protected: true, commit: { sha: '2222222222222222222222222222222222222222' } }]);
      }
      if (url.endsWith('/branches/main')) {
        return jsonResponse({ name: 'main', protected: true, commit: { sha: '2222222222222222222222222222222222222222' } });
      }
      if (url.includes('/commits?')) {
        return jsonResponse([
          {
            sha: '2222222222222222222222222222222222222222',
            html_url: 'https://github.com/priyatham001/prism.ai/commit/2222222',
            commit: { message: 'Update config', author: { name: 'Priyatham', date: '2026-12-12T12:00:00Z' } },
            author: { login: 'priyatham001', avatar_url: '' },
          },
        ]);
      }
      if (url.includes('/compare/')) {
        return jsonResponse({
          ahead_by: 1,
          html_url: 'https://github.com/priyatham001/prism.ai/compare/1111111...2222222',
          files: [
            {
              filename: 'src/app.ts',
              status: 'modified',
              additions: 2,
              deletions: 1,
              sha: 'newblobsha',
              patch: '@@ -1 +1 @@\n-old\n+new',
            },
          ],
        });
      }
      if (url.endsWith('/git/blobs/newblobsha')) {
        return jsonResponse({
          sha: 'newblobsha',
          size: 16,
          encoding: 'base64',
          content: Buffer.from('export const v=2;', 'utf8').toString('base64'),
        });
      }
      return jsonResponse({ message: 'Not found' }, 404);
    };

    const sync = await checkGitHubSyncStatus({
      userId: 'studio-user-1',
      owner: 'priyatham001',
      repo: 'prism.ai',
      branch: 'main',
      importedCommitSha: '1111111111111111111111111111111111111111',
      fetchImpl: mockFetch as typeof fetch,
    });

    assert.equal(sync.upToDate, false);
    assert.equal(sync.aheadByRemote, 1);
    assert.equal(sync.changedFiles.length, 1);
    assert.equal(sync.changedFiles[0].path, 'src/app.ts');
    assert.equal(sync.changedFiles[0].remoteContent, 'export const v=2;');
  });

  it('Workflow G: maps expired tokens, org approval, rate limit, and empty repositories cleanly', async () => {
    await assert.rejects(
      () =>
        listAccessibleRepositories(
          'studio-user-1',
          {},
          undefined,
          (async () => jsonResponse({ message: 'Bad credentials' }, 401)) as typeof fetch,
        ),
      (err: unknown) =>
        err instanceof GitHubServiceError && err.code === 'GITHUB_TOKEN_EXPIRED',
    );

    // Re-seed user after 401 cleanup
    await saveUserGitHubConnection({
      userId: 'studio-user-1',
      accessToken: 'gho_valid_again',
      scopes: ['repo'],
      account: {
        id: 77,
        login: 'priyatham001',
        name: 'Priyatham',
        avatarUrl: '',
        htmlUrl: 'https://github.com/priyatham001',
        email: null,
      },
    });

    await assert.rejects(
      () =>
        listAccessibleRepositories(
          'studio-user-1',
          {},
          undefined,
          (async () =>
            jsonResponse(
              { message: 'OAuth App access restrictions enabled by organization' },
              403,
            )) as typeof fetch,
        ),
      (err: unknown) =>
        err instanceof GitHubServiceError && err.code === 'GITHUB_ORG_APPROVAL_REQUIRED',
    );

    await assert.rejects(
      () =>
        listAccessibleRepositories(
          'studio-user-1',
          {},
          undefined,
          (async () =>
            jsonResponse(
              { message: 'API rate limit exceeded' },
              403,
              { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1900000000' },
            )) as typeof fetch,
        ),
      (err: unknown) =>
        err instanceof GitHubServiceError && err.code === 'GITHUB_RATE_LIMIT',
    );

    await assert.rejects(
      () =>
        streamImportGitHubRepository({
          userId: 'studio-user-1',
          owner: 'priyatham001',
          repo: 'empty-repo',
          branch: 'main',
          fetchImpl: (async (input: URL | RequestInfo) => {
            const url = String(input);
            if (url.endsWith('/user')) return jsonResponse({ id: 77, login: 'priyatham001', avatar_url: '', html_url: '' });
            if (url.endsWith('/repos/priyatham001/empty-repo')) {
              return jsonResponse({
                id: 99,
                name: 'empty-repo',
                full_name: 'priyatham001/empty-repo',
                private: false,
                visibility: 'public',
                default_branch: 'main',
                updated_at: '2026-12-12T12:00:00Z',
                html_url: 'https://github.com/priyatham001/empty-repo',
                owner: { login: 'priyatham001', avatar_url: '', type: 'User' },
                permissions: { admin: true, push: true, pull: true },
              });
            }
            return jsonResponse({ message: 'Git Repository is empty.' }, 409);
          }) as typeof fetch,
          onProgress: () => {},
        }),
      (err: unknown) =>
        err instanceof GitHubServiceError && err.code === 'GITHUB_EMPTY_REPO',
    );
  });
});

function withEnv<T>(overrides: Record<string, string | undefined>, fn: () => Promise<T> | T): Promise<T> {
  const previous = new Map<string, string | undefined>();
  for (const [k, v] of Object.entries(overrides)) {
    previous.set(k, process.env[k]);
    if (v === undefined) {
      delete process.env[k];
    } else {
      process.env[k] = v;
    }
  }
  return Promise.resolve()
    .then(() => fn())
    .finally(() => {
      for (const [k, v] of previous.entries()) {
        if (v === undefined) {
          delete process.env[k];
        } else {
          process.env[k] = v;
        }
      }
    });
}

describe('GitHub App Callback URL Resolution & Installation Auth', () => {
  it('enforces exact production callback URL and ignores preview/localhost/trailing slashes', async () => {
    await withEnv(
      {
        VERCEL_ENV: 'production',
        NODE_ENV: 'production',
        VERCEL_PROJECT_PRODUCTION_URL: 'prismai001.vercel.app',
        VERCEL_URL: 'prism-ai-git-feature-preview.vercel.app',
        APP_URL: 'https://prism-ai-git-feature-preview.vercel.app/',
        GITHUB_REDIRECT_URI: undefined,
        GITHUB_CALLBACK_URL: undefined,
      },
      () => {
        const fakePreviewReq = {
          protocol: 'http',
          headers: { host: 'localhost:3000', 'x-forwarded-host': 'prism-ai-git-feature-preview.vercel.app' },
          get: (name: string) =>
            name.toLowerCase() === 'host' ? 'localhost:3000' : undefined,
        } as unknown as Parameters<typeof resolveGitHubAppCallbackUrl>[0];

        const callback = resolveGitHubAppCallbackUrl(fakePreviewReq);
        assert.equal(callback, 'https://prismai001.vercel.app/api/integrations/github/callback');
        assert.equal(callback.endsWith('/'), false);
      },
    );

    await withEnv(
      {
        VERCEL_ENV: 'production',
        NODE_ENV: 'production',
        GITHUB_REDIRECT_URI: 'https://prismai001.vercel.app/api/integrations/github/callback///',
      },
      () => {
        assert.equal(
          resolveGitHubAppCallbackUrl(),
          'https://prismai001.vercel.app/api/integrations/github/callback',
        );
      },
    );

    await withEnv(
      {
        VERCEL_ENV: undefined,
        NODE_ENV: 'development',
        VERCEL_PROJECT_PRODUCTION_URL: undefined,
        APP_URL: 'http://localhost:3000/',
        GITHUB_REDIRECT_URI: undefined,
        GITHUB_CALLBACK_URL: undefined,
      },
      () => {
        assert.equal(
          resolveGitHubAppCallbackUrl(),
          'http://localhost:3000/api/integrations/github/callback',
        );
      },
    );
  });

  it('signs valid RS256 GitHub App JWTs and exposes app install configuration safely', async () => {
    const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    const privatePem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    const publicPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();

    const fixedNow = 1765000000;
    const token = createGitHubAppJwt('6267284', privatePem, fixedNow);
    const parts = token.split('.');
    assert.equal(parts.length, 3);

    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as {
      iss: string;
      iat: number;
      exp: number;
    };
    assert.equal(payload.iss, '6267284');
    assert.equal(payload.iat, fixedNow - 60);
    assert.equal(payload.exp, fixedNow + 9 * 60);

    const verifier = crypto.createVerify('RSA-SHA256');
    verifier.update(`${parts[0]}.${parts[1]}`);
    verifier.end();
    assert.equal(verifier.verify(publicPem, Buffer.from(parts[2], 'base64url')), true);

    await withEnv(
      {
        GITHUB_APP_ID: '6267284',
        GITHUB_APP_SLUG: 'prismai001',
        GITHUB_CLIENT_ID: 'Iv_test_client',
        GITHUB_CLIENT_SECRET: 'secret_value',
        GITHUB_PRIVATE_KEY: privatePem.replace(/\n/g, '\\n'),
      },
      () => {
        const cfg = getGitHubConnectConfig();
        assert.equal(cfg.appId, '6267284');
        assert.equal(cfg.appSlug, 'prismai001');
        assert.equal(cfg.appConfigured, true);
        assert.equal(cfg.privateKeyConfigured, true);
        assert.equal(cfg.installUrl, 'https://github.com/apps/prismai001/installations/new');
      },
    );
  });

  it('discovers installations, merges installation repos, and uses verified installation token fallback for private repos', async () => {
    const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    const privatePem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();

    await saveUserGitHubConnection({
      userId: 'google-user-install',
      accessToken: 'ghu_user_token_no_direct_org_repo',
      scopes: [],
      account: {
        id: 505,
        login: 'priyatham001',
        name: 'Priyatham',
        avatarUrl: 'https://avatars.githubusercontent.com/u/505',
        htmlUrl: 'https://github.com/priyatham001',
        email: null,
      },
    });

    const installPrivateRepo = {
      id: 901,
      name: 'private-app-repo',
      full_name: 'acme-org/private-app-repo',
      private: true,
      visibility: 'private',
      description: 'Installation-scoped private repository',
      language: 'TypeScript',
      default_branch: 'main',
      updated_at: '2026-12-16T10:00:00Z',
      pushed_at: '2026-12-16T10:00:00Z',
      stargazers_count: 2,
      size: 120,
      archived: false,
      fork: false,
      html_url: 'https://github.com/acme-org/private-app-repo',
      owner: { login: 'acme-org', avatar_url: '', type: 'Organization' },
      permissions: { admin: false, push: false, pull: true },
    };

    let mintedCount = 0;
    const mockFetch = async (input: URL | RequestInfo, init?: RequestInit): Promise<Response> => {
      const url = String(input);
      const auth = (init?.headers as Record<string, string> | undefined)?.Authorization || '';

      if (url === 'https://api.github.com/user') {
        return jsonResponse({ id: 505, login: 'priyatham001', avatar_url: '', html_url: 'https://github.com/priyatham001' });
      }
      if (url.startsWith('https://api.github.com/user/repos')) {
        return jsonResponse([]);
      }
      if (url.startsWith('https://api.github.com/user/installations/8888/repositories')) {
        return jsonResponse({ repositories: [installPrivateRepo] });
      }
      if (url.startsWith('https://api.github.com/user/installations')) {
        return jsonResponse({
          installations: [
            {
              id: 8888,
              app_id: 6267284,
              app_slug: 'prismai001',
              repository_selection: 'selected',
              suspended_at: null,
              account: { login: 'acme-org', type: 'Organization' },
            },
          ],
        });
      }
      if (url === 'https://api.github.com/app/installations/8888/access_tokens') {
        assert.ok(auth.startsWith('Bearer '), 'Minting installation token must authenticate with App JWT');
        mintedCount += 1;
        return jsonResponse({
          token: 'ghs_installation_verified_token',
          expires_at: new Date(Date.now() + 45 * 60 * 1000).toISOString(),
        });
      }
      if (url === 'https://api.github.com/repos/acme-org/private-app-repo') {
        if (auth === 'Bearer ghu_user_token_no_direct_org_repo') {
          return jsonResponse({ message: 'Not Found' }, 404);
        }
        if (auth === 'Bearer ghs_installation_verified_token') {
          return jsonResponse(installPrivateRepo);
        }
      }
      if (url.includes('/repos/acme-org/private-app-repo/branches')) {
        if (auth === 'Bearer ghu_user_token_no_direct_org_repo') {
          return jsonResponse({ message: 'Not Found' }, 404);
        }
        assert.equal(auth, 'Bearer ghs_installation_verified_token');
        return jsonResponse([
          { name: 'main', protected: true, commit: { sha: 'abcdef1234567890abcdef1234567890abcdef12' } },
        ]);
      }
      if (url.includes('/repos/acme-org/private-app-repo/commits')) {
        if (auth === 'Bearer ghu_user_token_no_direct_org_repo') {
          return jsonResponse({ message: 'Not Found' }, 404);
        }
        assert.equal(auth, 'Bearer ghs_installation_verified_token');
        return jsonResponse([
          {
            sha: 'abcdef1234567890abcdef1234567890abcdef12',
            html_url: 'https://github.com/acme-org/private-app-repo/commit/abcdef1',
            commit: { message: 'Init private service', author: { name: 'Dev', date: '2026-12-16T10:00:00Z' } },
            author: { login: 'priyatham001', avatar_url: '' },
          },
        ]);
      }
      return jsonResponse({ message: `Unexpected ${url}` }, 404);
    };

    await withEnv(
      {
        GITHUB_APP_ID: '6267284',
        GITHUB_APP_SLUG: 'prismai001',
        GITHUB_CLIENT_ID: 'Iv_test_client',
        GITHUB_CLIENT_SECRET: 'secret_value',
        GITHUB_PRIVATE_KEY: privatePem,
      },
      async () => {
        const status = await getGitHubConnectionStatus(
          'google-user-install',
          undefined,
          mockFetch as typeof fetch,
        );
        assert.equal(status.connected, true);
        assert.equal(status.hasInstallation, true);
        assert.equal(status.installationCount, 1);
        assert.equal(status.installationAccounts?.[0]?.login, 'acme-org');

        const listed = await listAccessibleRepositories(
          'google-user-install',
          {},
          undefined,
          mockFetch as typeof fetch,
        );
        assert.equal(listed.repos.length, 1);
        assert.equal(listed.repos[0].fullName, 'acme-org/private-app-repo');

        const details = await getRepositoryDetails(
          'google-user-install',
          'acme-org',
          'private-app-repo',
          undefined,
          undefined,
          mockFetch as typeof fetch,
        );
        assert.equal(details.repo.private, true);
        assert.equal(details.latestCommit?.shortSha, 'abcdef1');
        assert.equal(mintedCount, 1, 'Cached verified installation token should be reused');

        const syncStatus = await checkGitHubSyncStatus({
          userId: 'google-user-install',
          owner: 'acme-org',
          repo: 'private-app-repo',
          branch: 'main',
          importedCommitSha: 'abcdef1234567890abcdef1234567890abcdef12',
          fetchImpl: mockFetch as typeof fetch,
        });
        assert.equal(syncStatus.upToDate, true);
      },
    );
  });

  it('surfaces missing and suspended GitHub App installations clearly', async () => {
    await saveUserGitHubConnection({
      userId: 'email-user-no-install',
      accessToken: 'ghu_no_installs',
      scopes: [],
      account: {
        id: 606,
        login: 'email-dev',
        name: 'Email Dev',
        avatarUrl: '',
        htmlUrl: 'https://github.com/email-dev',
        email: null,
      },
    });

    const missingInstallFetch = async (input: URL | RequestInfo): Promise<Response> => {
      const url = String(input);
      if (url === 'https://api.github.com/user') {
        return jsonResponse({ id: 606, login: 'email-dev', avatar_url: '', html_url: 'https://github.com/email-dev' });
      }
      if (url.startsWith('https://api.github.com/user/repos')) {
        return jsonResponse([]);
      }
      if (url.startsWith('https://api.github.com/user/installations')) {
        return jsonResponse({ installations: [] });
      }
      return jsonResponse({ message: 'Not Found' }, 404);
    };

    const statusMissing = await getGitHubConnectionStatus(
      'email-user-no-install',
      undefined,
      missingInstallFetch as typeof fetch,
    );
    assert.equal(statusMissing.hasInstallation, false);
    assert.equal(statusMissing.installationCount, 0);

    const listMissing = await listAccessibleRepositories(
      'email-user-no-install',
      {},
      undefined,
      missingInstallFetch as typeof fetch,
    );
    assert.equal(listMissing.accessWarning?.code, 'GITHUB_REPO_ACCESS_REQUIRED');

    const suspendedInstallFetch = async (input: URL | RequestInfo): Promise<Response> => {
      const url = String(input);
      if (url.startsWith('https://api.github.com/user/repos')) {
        return jsonResponse([]);
      }
      if (url.startsWith('https://api.github.com/user/installations')) {
        return jsonResponse({
          installations: [
            {
              id: 7777,
              repository_selection: 'selected',
              suspended_at: '2026-12-15T00:00:00Z',
              account: { login: 'locked-org', type: 'Organization' },
            },
          ],
        });
      }
      return jsonResponse({ message: 'Not Found' }, 404);
    };

    await assert.rejects(
      () =>
        getRepositoryDetails(
          'email-user-no-install',
          'locked-org',
          'secret-repo',
          undefined,
          undefined,
          suspendedInstallFetch as typeof fetch,
        ),
      (err: unknown) =>
        err instanceof GitHubServiceError && err.code === 'GITHUB_INSTALL_SUSPENDED',
    );
  });
});

describe('GitHub-Imported Repositories ? Code Quality Agent End-to-End Regression Suite', () => {
  function makeMockRepoFetch(blobs: Record<string, { content: string; failStatus?: number }>) {
    const paths = Object.keys(blobs);
    const blobBySha = new Map<string, { path: string; content: string; failStatus?: number }>();
    const tree = paths.map((p, idx) => {
      const sha = `sha_${idx}`;
      blobBySha.set(sha, { path: p, content: blobs[p].content, failStatus: blobs[p].failStatus });
      return { path: p, type: 'blob' as const, sha, size: blobs[p].content.length };
    });
    return (async (input: URL | RequestInfo): Promise<Response> => {
      const url = String(input);
      if (url.endsWith('/user')) {
        return jsonResponse({ id: 91, login: 'gh-qa-user', avatar_url: '', html_url: 'https://github.com/gh-qa-user' });
      }
      if (url.endsWith('/repos/gh-qa-user/sample-repo')) {
        return jsonResponse({
          id: 901,
          name: 'sample-repo',
          full_name: 'gh-qa-user/sample-repo',
          private: false,
          visibility: 'public',
          default_branch: 'main',
          updated_at: '2026-12-18T00:00:00Z',
          html_url: 'https://github.com/gh-qa-user/sample-repo',
          owner: { login: 'gh-qa-user', avatar_url: '', type: 'User' },
          permissions: { admin: false, push: false, pull: true },
        });
      }
      if (url.endsWith('/repos/gh-qa-user/sample-repo/branches/main')) {
        return jsonResponse({ name: 'main', commit: { sha: 'commit_abc1234567' } });
      }
      if (url.includes('/git/trees/commit_abc1234567')) {
        return jsonResponse({ sha: 'commit_abc1234567', truncated: false, tree });
      }
      const blobMatch = url.match(/\/git\/blobs\/(sha_\d+)$/);
      if (blobMatch) {
        const b = blobBySha.get(blobMatch[1]);
        if (!b) return jsonResponse({ message: 'Missing blob' }, 404);
        if (b.failStatus) return jsonResponse({ message: 'GitHub blob unavailable' }, b.failStatus);
        return jsonResponse({
          sha: blobMatch[1],
          size: b.content.length,
          encoding: 'base64',
          content: Buffer.from(b.content, 'utf8').toString('base64'),
        });
      }
      return jsonResponse({ message: `Unmocked ${url}` }, 404);
    }) as typeof fetch;
  }

  it('runs Code Quality Agent reliably across GitHub-imported JS, TS, TSX, nested, mixed, empty, malformed, binary, unsupported, large, and partial-failure repos', async () => {
    await saveUserGitHubConnection({
      userId: 'gh-qa-user',
      accessToken: 'gho_quality_regression_token',
      scopes: ['repo'],
      account: { id: 91, login: 'gh-qa-user', name: 'QA User', avatarUrl: '', htmlUrl: '', email: null },
    });

    const mixedBlobs: Record<string, { content: string; failStatus?: number }> = {
      'src/legacy.js': { content: 'export function run(x) { var a = x; try { console.log(a); } catch (e) {} }\n' },
      'src/modern.ts': { content: 'function dec(t: any, k?: any) {}\n@dec\nexport class Svc { accessor val = 1; }\nexport function fn(v: any) { try { return v; } catch {} }\n' },
      'src/components/Card.tsx': { content: 'import React from "react";\nexport function Card({ item }: { item: any }) { try { return <div>{item}</div>; } catch (e) {} }\n' },
      'nested/deep/module.py': { content: 'def load(v):\n    try:\n        return int(v)\n    except:\n        pass\n' },
      'src/empty.ts': { content: '   \n' },
      'src/malformed.ts': { content: 'export function broken( {\n  var bad = 1;\n  try { return 1; } catch (e) {}\n' },
      'assets/logo.png': { content: 'PNG\u0000\u0001\u0002' },
      'docs/spec.customext': { content: 'custom text artifact' },
      'src/partialFail.ts': { content: 'export const unreachable = true;', failStatus: 500 },
    };

    // 1-9 & 11-12: Mixed GitHub import with partial blob failure -> Coordinator -> Code Quality
    const ghImport = await streamImportGitHubRepository({
      userId: 'gh-qa-user',
      owner: 'gh-qa-user',
      repo: 'sample-repo',
      branch: 'main',
      fetchImpl: makeMockRepoFetch(mixedBlobs),
      onProgress: () => {},
    });
    assert.ok(ghImport.metadata.fileErrors?.some((e) => e.path === 'src/partialFail.ts'));

    const coordGh = await analyzeWithDeterministicCoordinator({
      files: ghImport.files.map((f) => ({ path: f.path, content: f.content })),
      rootLabel: 'gh-qa-user/sample-repo',
      importSource: 'github',
      dependencyOptions: { allowNetworkAdvisoryLookup: false },
    });

    const qStatus = coordGh.coordinator.agentStatuses.find((s) => s.agentId === 'quality');
    assert.ok(qStatus && qStatus.status !== 'failed', 'Code Quality Agent must not fail on GitHub-imported mixed repo');
    assert.ok((coordGh.quality?.findings.length ?? 0) >= 6, 'Expected real Code Quality findings across JS, TS, TSX, Python, and malformed fallback');
    assert.ok(coordGh.coordinator.qualityDiagnostics);
    assert.equal(coordGh.coordinator.qualityDiagnostics?.importSource, 'github');
    assert.ok((coordGh.coordinator.qualityDiagnostics?.filesParsedAst ?? 0) >= 3);
    assert.ok((coordGh.coordinator.qualityDiagnostics?.filesFallbackAnalyzed ?? 0) >= 2);
    assert.ok(!JSON.stringify(coordGh.coordinator).includes('gho_quality_regression_token'));

    const legacyFindings = toLegacyCodeFindings(coordGh.coordinator.findings);
    const legacyQuality = legacyFindings.filter((f) => f.agent === 'quality');
    assert.ok(legacyQuality.some((f) => f.filePath === 'src/legacy.js'));
    assert.ok(legacyQuality.some((f) => f.filePath === 'src/modern.ts'));
    assert.ok(legacyQuality.some((f) => f.filePath === 'src/components/Card.tsx'));
    assert.ok(legacyQuality.some((f) => f.filePath === 'nested/deep/module.py'));

    // 13: Local upload vs GitHub import equivalence on identical clean files
    const cleanLocal = [
      { path: 'src/a.ts', content: 'export function dupA(v: any) { var x = 1; try { return v + x; } catch {} }\n' },
      { path: 'src/b.tsx', content: 'export function Btn({ onClick }: { onClick: any }) { return <button onClick={onClick}>Ok</button>; }\n' },
    ];
    const ghClean = await streamImportGitHubRepository({
      userId: 'gh-qa-user',
      owner: 'gh-qa-user',
      repo: 'sample-repo',
      branch: 'main',
      fetchImpl: makeMockRepoFetch({
        'src/a.ts': { content: cleanLocal[0].content },
        'src/b.tsx': { content: cleanLocal[1].content },
      }),
      onProgress: () => {},
    });
    const [resLocal, resGh] = await Promise.all([
      analyzeWithDeterministicCoordinator({ files: cleanLocal, importSource: 'local', dependencyOptions: { allowNetworkAdvisoryLookup: false } }),
      analyzeWithDeterministicCoordinator({ files: ghClean.files.map((x) => ({ path: x.path, content: x.content })), importSource: 'github', dependencyOptions: { allowNetworkAdvisoryLookup: false } }),
    ]);
    const sig = (list: typeof resLocal.coordinator.findings) =>
      list.filter((x) => x.primaryAgent === 'quality').map((x) => `${x.ruleId}@${x.filePath}:${x.startLine}`);
    assert.deepEqual(sig(resGh.coordinator.findings), sig(resLocal.coordinator.findings));

    // 10: Large GitHub repo (>250 files) cleanly enforces import priority caps without crashing Quality Agent
    const largeBlobs: Record<string, { content: string }> = {};
    for (let i = 0; i < 270; i += 1) {
      largeBlobs[`src/mod_${i}.ts`] = { content: `export function fn_${i}(v: any) { return v; }\n` };
    }
    const largeImport = await streamImportGitHubRepository({
      userId: 'gh-qa-user',
      owner: 'gh-qa-user',
      repo: 'sample-repo',
      branch: 'main',
      fetchImpl: makeMockRepoFetch(largeBlobs),
      onProgress: () => {},
    });
    assert.equal(largeImport.files.length, 250);
    assert.equal(largeImport.metadata.truncated, true);
    const largeQual = await analyzeCodeQuality({
      files: largeImport.files.map((x) => ({ path: x.path, content: x.content })),
      importSource: 'github',
    });
    assert.equal(largeQual.quality.filesAnalyzed, 250);
    assert.ok(largeQual.quality.findings.length >= 250);
  });
});
