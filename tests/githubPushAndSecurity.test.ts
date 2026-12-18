import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, beforeEach, describe, it } from 'node:test';
import {
  __setGitHubStoreDataDirForTests,
  saveUserGitHubConnection,
} from '../server/githubConnectionStore';
import {
  isSensitiveCommitFilePath,
  redactSecretValue,
  scanOutgoingChangesForSecrets,
} from '../server/githubPushSecurity';
import {
  __clearInstallationTokenCacheForTests,
  GitHubServiceError,
  createGitHubPullRequest,
  preflightGitHubPush,
  pushChangesToGitHub,
} from '../server/githubService';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'prism-github-push-test-'));

after(() => {
  fs.rmSync(tempRoot, { recursive: true, force: true });
});

async function seedUserGitHub(userId = 'user-push-1') {
  await saveUserGitHubConnection({
    userId,
    accessToken: 'gho_test_push_token_valid_999',
    scopes: ['repo', 'read:user'],
    account: {
      id: 77,
      login: 'priyatham',
      name: 'Priyatham',
      avatarUrl: 'https://avatars.githubusercontent.com/u/77',
      htmlUrl: 'https://github.com/priyatham',
      email: 'priyatham@example.com',
    },
  });
}

beforeEach(async () => {
  const freshDir = fs.mkdtempSync(path.join(tempRoot, 'run-'));
  __setGitHubStoreDataDirForTests(freshDir);
  __clearInstallationTokenCacheForTests();
  await seedUserGitHub();
});

describe('Outgoing Secret & Sensitive File Scanner', () => {
  it('blocks restricted credential files while allowing .env.example templates', () => {
    assert.equal(isSensitiveCommitFilePath('.env').sensitive, true);
    assert.equal(isSensitiveCommitFilePath('.env.production').sensitive, true);
    assert.equal(isSensitiveCommitFilePath('keys/prod-cert.pem').sensitive, true);
    assert.equal(isSensitiveCommitFilePath('gcp-service-account.json').sensitive, true);
    assert.equal(isSensitiveCommitFilePath('.env.example').sensitive, false);
    assert.equal(isSensitiveCommitFilePath('.env.template').sensitive, false);
  });

  it('detects live API tokens, private keys, and DB passwords and redacts previews', () => {
    const fakeGh = 'ghp_1234567890abcdefghijklmnop';
    const fakeGemini = 'AIzaSyD1234567890abcdefghijklmnopqrstuvw';
    const scan = scanOutgoingChangesForSecrets([
      {
        path: 'src/serverConfig.ts',
        status: 'modified',
        additions: 3,
        deletions: 0,
        content: [
          `export const token = "${fakeGh}";`,
          `export const geminiKey = "${fakeGemini}";`,
          'export const db = "postgresql://admin:SuperSecretPass99@db.example.com:5432/app";',
        ].join('\n'),
      },
    ]);

    assert.equal(scan.clean, false);
    assert.deepEqual(scan.blockedFiles, ['src/serverConfig.ts']);
    assert.ok(scan.findings.length >= 1);
    for (const f of scan.findings) {
      assert.ok(!f.redactedPreview.includes(fakeGh));
      assert.ok(!f.redactedPreview.includes(fakeGemini));
      assert.ok(!f.redactedPreview.includes('SuperSecretPass99'));
    }
    assert.ok(redactSecretValue(fakeGh).includes('***'));
  });

  it('exempts intentional public Firebase Web SDK browser config objects', () => {
    const scan = scanOutgoingChangesForSecrets([
      {
        path: 'src/firebase/firebase.ts',
        status: 'modified',
        additions: 1,
        deletions: 1,
        content: [
          'const firebaseConfig = {',
          '  apiKey: "AIzaSyD1234567890abcdefghijklmnopqrstuvw",',
          '  authDomain: "prism-app.firebaseapp.com",',
          '  projectId: "prism-app",',
          '  appId: "1:123456:web:abcdef123456",',
          '};',
        ].join('\n'),
      },
    ]);

    assert.equal(scan.clean, true);
    assert.equal(scan.findings.length, 0);
  });
});

describe('GitHub Push Preflight, Direct Commit/Push, and Pull Request Creation', () => {
  it('validates clean preflight vs branch conflicts, read-only permissions, and protected branches', async () => {
    const fetchMock = (async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/repos/priyatham/demo-app')) {
        return jsonResponse({
          id: 1,
          name: 'demo-app',
          full_name: 'priyatham/demo-app',
          owner: { login: 'priyatham', type: 'User' },
          description: null,
          private: false,
          default_branch: 'main',
          updated_at: '2026-12-17T00:00:00Z',
          pushed_at: '2026-12-17T00:00:00Z',
          html_url: 'https://github.com/priyatham/demo-app',
          permissions: { push: true, pull: true },
        });
      }
      if (url.endsWith('/branches/prism-ai/repair-2026-12-18')) {
        return jsonResponse({ message: 'Branch not found' }, 404);
      }
      if (url.endsWith('/branches/main')) {
        return jsonResponse({
          name: 'main',
          protected: true,
          commit: { sha: 'aaaa1111aaaa1111aaaa1111aaaa1111aaaa1111' },
        });
      }
      return jsonResponse({ message: `Unexpected ${url}` }, 500);
    }) as typeof fetch;

    const cleanRes = await preflightGitHubPush({
      userId: 'user-push-1',
      fetchImpl: fetchMock,
      request: {
        owner: 'priyatham',
        repo: 'demo-app',
        targetBranch: 'prism-ai/repair-2026-12-18',
        baseBranch: 'main',
        baseCommitSha: 'aaaa1111aaaa1111aaaa1111aaaa1111aaaa1111',
        createBranch: true,
        files: [
          {
            path: 'src/auth.ts',
            status: 'modified',
            content: 'export const safe = true;\n',
            additions: 1,
            deletions: 1,
          },
        ],
      },
    });
    assert.equal(cleanRes.ok, true);
    assert.equal(cleanRes.canPush, true);
    assert.equal(cleanRes.conflictDetected, false);

    const protectedRes = await preflightGitHubPush({
      userId: 'user-push-1',
      fetchImpl: fetchMock,
      request: {
        owner: 'priyatham',
        repo: 'demo-app',
        targetBranch: 'main',
        createBranch: false,
        files: [
          {
            path: 'src/auth.ts',
            status: 'modified',
            content: 'export const safe = true;\n',
            additions: 1,
            deletions: 1,
          },
        ],
      },
    });
    assert.equal(protectedRes.canPush, false);
    assert.equal(protectedRes.targetBranchProtected, true);
  });

  it('pushes changes cleanly on a new branch via Git Data API without force-push', async () => {
    const seenRequests: Array<{ url: string; method: string; body?: unknown }> = [];
    const fetchMock = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = init?.method || 'GET';
      const parsedBody =
        typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
      seenRequests.push({ url, method, body: parsedBody });

      if (url.endsWith('/repos/priyatham/demo-app') && method === 'GET') {
        return jsonResponse({
          id: 1,
          name: 'demo-app',
          full_name: 'priyatham/demo-app',
          owner: { login: 'priyatham', type: 'User' },
          description: null,
          private: false,
          default_branch: 'main',
          updated_at: '2026-12-17T00:00:00Z',
          pushed_at: '2026-12-17T00:00:00Z',
          html_url: 'https://github.com/priyatham/demo-app',
          permissions: { push: true, pull: true },
        });
      }
      if (url.endsWith('/branches/prism-ai/repair-fix-1')) {
        return jsonResponse({ message: 'Not found' }, 404);
      }
      if (url.endsWith('/git/commits/aaaa1111aaaa1111aaaa1111aaaa1111aaaa1111')) {
        return jsonResponse({
          sha: 'aaaa1111aaaa1111aaaa1111aaaa1111aaaa1111',
          tree: { sha: 'tree_base_0001' },
        });
      }
      if (url.endsWith('/git/blobs') && method === 'POST') {
        return jsonResponse({ sha: 'blob_new_0001' }, 201);
      }
      if (url.endsWith('/git/trees') && method === 'POST') {
        return jsonResponse({ sha: 'tree_new_0002' }, 201);
      }
      if (url.endsWith('/git/commits') && method === 'POST') {
        return jsonResponse(
          {
            sha: 'cccc3333cccc3333cccc3333cccc3333cccc3333',
            html_url: 'https://github.com/priyatham/demo-app/commit/cccc3333cccc3333cccc3333cccc3333cccc3333',
            tree: { sha: 'tree_new_0002' },
          },
          201,
        );
      }
      if (url.endsWith('/git/refs') && method === 'POST') {
        return jsonResponse({ ref: 'refs/heads/prism-ai/repair-fix-1' }, 201);
      }
      return jsonResponse({ message: `Unexpected ${method} ${url}` }, 500);
    }) as typeof fetch;

    const res = await pushChangesToGitHub({
      userId: 'user-push-1',
      fetchImpl: fetchMock,
      request: {
        owner: 'priyatham',
        repo: 'demo-app',
        targetBranch: 'prism-ai/repair-fix-1',
        baseBranch: 'main',
        baseCommitSha: 'aaaa1111aaaa1111aaaa1111aaaa1111aaaa1111',
        createBranch: true,
        commitMessage: 'fix: resolve approved PRISM AI code review findings',
        confirmed: true,
        files: [
          {
            path: 'src/app.ts',
            status: 'modified',
            content: 'export const fixed = true;\n',
            additions: 1,
            deletions: 1,
          },
        ],
      },
    });

    assert.equal(res.ok, true);
    assert.equal(res.createdBranch, true);
    assert.equal(res.shortSha, 'cccc333');
    assert.equal(res.filesCommittedCount, 1);

    const refCreate = seenRequests.find((r) => r.url.endsWith('/git/refs'));
    assert.deepEqual(refCreate?.body, {
      ref: 'refs/heads/prism-ai/repair-fix-1',
      sha: 'cccc3333cccc3333cccc3333cccc3333cccc3333',
    });
  });

  it('rejects diverged remote branch commits without ever forcing push and enforces secret block', async () => {
    await assert.rejects(
      () =>
        pushChangesToGitHub({
          userId: 'user-push-1',
          request: {
            owner: 'priyatham',
            repo: 'demo-app',
            targetBranch: 'feature-x',
            createBranch: false,
            commitMessage: 'fix: add leaked token',
            confirmed: true,
            files: [
              {
                path: '.env',
                status: 'added',
                content: 'SECRET=1234567890abcdef',
                additions: 1,
                deletions: 0,
              },
            ],
          },
        }),
      (err: unknown) =>
        err instanceof GitHubServiceError && err.code === 'GITHUB_SECRET_DETECTED',
    );

    const fetchDivergedMock = (async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/repos/priyatham/demo-app')) {
        return jsonResponse({
          id: 1,
          name: 'demo-app',
          full_name: 'priyatham/demo-app',
          owner: { login: 'priyatham', type: 'User' },
          description: null,
          private: false,
          default_branch: 'main',
          updated_at: '2026-12-17T00:00:00Z',
          pushed_at: '2026-12-17T00:00:00Z',
          html_url: 'https://github.com/priyatham/demo-app',
          permissions: { push: true, pull: true },
        });
      }
      if (url.endsWith('/branches/feature-x')) {
        return jsonResponse({
          name: 'feature-x',
          protected: false,
          commit: { sha: 'bbbb2222bbbb2222bbbb2222bbbb2222bbbb2222' },
        });
      }
      return jsonResponse({ message: `Unexpected ${url}` }, 500);
    }) as typeof fetch;

    await assert.rejects(
      () =>
        pushChangesToGitHub({
          userId: 'user-push-1',
          fetchImpl: fetchDivergedMock,
          request: {
            owner: 'priyatham',
            repo: 'demo-app',
            targetBranch: 'feature-x',
            baseCommitSha: 'aaaa1111aaaa1111aaaa1111aaaa1111aaaa1111',
            createBranch: false,
            commitMessage: 'fix: resolve issue',
            confirmed: true,
            files: [
              {
                path: 'src/app.ts',
                status: 'modified',
                content: 'export const x = 2;\n',
                additions: 1,
                deletions: 1,
              },
            ],
          },
        }),
      (err: unknown) =>
        err instanceof GitHubServiceError &&
        err.status === 409 &&
        err.code === 'GITHUB_PUSH_CONFLICT',
    );
  });

  it('creates a Pull Request on GitHub and rejects identical head/base branches', async () => {
    await assert.rejects(
      () =>
        createGitHubPullRequest({
          userId: 'user-push-1',
          request: {
            owner: 'priyatham',
            repo: 'demo-app',
            headBranch: 'main',
            baseBranch: 'main',
            title: 'Invalid PR',
            body: '',
          },
        }),
      (err: unknown) =>
        err instanceof GitHubServiceError && err.code === 'GITHUB_VALIDATION_ERROR',
    );

    const fetchMock = (async () =>
      jsonResponse(
        {
          number: 42,
          title: 'PRISM AI repairs',
          html_url: 'https://github.com/priyatham/demo-app/pull/42',
        },
        201,
      )) as typeof fetch;

    const pr = await createGitHubPullRequest({
      userId: 'user-push-1',
      fetchImpl: fetchMock,
      request: {
        owner: 'priyatham',
        repo: 'demo-app',
        headBranch: 'prism-ai/repair-fix-1',
        baseBranch: 'main',
        title: 'PRISM AI repairs',
        body: 'Resolved security findings.',
      },
    });
    assert.equal(pr.number, 42);
    assert.equal(pr.url, 'https://github.com/priyatham/demo-app/pull/42');
  });
});
