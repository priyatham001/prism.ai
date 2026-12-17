import assert from 'node:assert/strict';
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
  getUserGitHubConnection,
  saveUserGitHubConnection,
} from '../server/githubConnectionStore';
import {
  GitHubServiceError,
  assertSafeGitHubApiUrl,
  checkGitHubSyncStatus,
  getRepositoryDetails,
  listAccessibleRepositories,
  sanitizeAndClassifyRepoPath,
  streamImportGitHubRepository,
  validateBranchRef,
  validateOwnerOrRepoSlug,
} from '../server/githubService';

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
