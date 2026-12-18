import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {
  getRedirectUri,
  renderOAuthCallbackHtml,
} from '../server/authStore.ts';
import { createAuthApp } from '../server/createAuthApp.ts';
import {
  buildProviderAuthorizeUrl,
  getAllProviderStatuses,
  isOAuthProviderId,
} from '../server/oauthProviders.ts';
import {
  __setGitHubStoreDataDirForTests,
  getGitHubConnectConfig,
  renderGitHubConnectCallbackHtml,
  resolveGitHubAppCallbackUrl,
  saveUserGitHubConnection,
} from '../server/githubConnectionStore.ts';
import {
  __clearInstallationTokenCacheForTests,
  getGitHubConnectionStatus,
  getRepositoryDetails,
} from '../server/githubService.ts';

function withEnv<T>(vars: Record<string, string | undefined>, fn: () => T): T {
  const prev = new Map<string, string | undefined>();
  for (const [k, v] of Object.entries(vars)) {
    prev.set(k, process.env[k]);
    if (v === undefined) {
      delete process.env[k];
    } else {
      process.env[k] = v;
    }
  }
  const restore = () => {
    for (const [k, v] of prev.entries()) {
      if (v === undefined) {
        delete process.env[k];
      } else {
        process.env[k] = v;
      }
    }
  };
  try {
    const out = fn();
    if (out instanceof Promise) {
      return out.finally(restore) as T;
    }
    restore();
    return out;
  } catch (err) {
    restore();
    throw err;
  }
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

async function startTempServer(): Promise<{ baseUrl: string; close: () => Promise<void> }> {
  const app = createAuthApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address();
  if (!addr || typeof addr === 'string') {
    throw new Error('Failed to bind ephemeral port');
  }
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

describe('GitHub Login Removal & GitHub App Repository Connect Preservation', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'prism-gh-sep-'));
    __setGitHubStoreDataDirForTests(tmpDir);
    __clearInstallationTokenCacheForTests();
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('removes GitHub from account OAuth providers while retaining Google, Apple, Microsoft and GitHub App callback', () => {
    assert.equal(isOAuthProviderId('github'), false);
    assert.equal(isOAuthProviderId('google'), true);
    assert.equal(isOAuthProviderId('apple'), true);
    assert.equal(isOAuthProviderId('microsoft'), true);

    const previewReq = {
      headers: {
        'x-forwarded-host': 'prism-ai-git-feature-branch.vercel.app',
        host: 'prism-ai-git-feature-branch.vercel.app',
      },
    };

    withEnv(
      {
        VERCEL: '1',
        VERCEL_ENV: 'production',
        VERCEL_PROJECT_PRODUCTION_URL: 'prismai001.vercel.app',
        VERCEL_URL: 'prism-ai-git-feature-branch.vercel.app',
        APP_URL: undefined,
        GITHUB_APP_REDIRECT_URI: undefined,
        GITHUB_REDIRECT_URI: undefined,
        GITHUB_CALLBACK_URL: undefined,
      },
      () => {
        const statuses = getAllProviderStatuses(previewReq);
        assert.equal('github' in statuses, false);
        assert.equal(
          getRedirectUri('google', previewReq),
          'https://prismai001.vercel.app/auth/callback/google',
        );
        assert.equal(
          resolveGitHubAppCallbackUrl(previewReq),
          'https://prismai001.vercel.app/api/integrations/github/callback',
        );
      },
    );
  });

  it('retains GITHUB_CLIENT_ID fallback for GitHub App connection and blocks legacy login callback hijacking', () => {
    withEnv(
      {
        VERCEL: '1',
        VERCEL_ENV: 'production',
        VERCEL_PROJECT_PRODUCTION_URL: 'prismai001.vercel.app',
        APP_URL: undefined,
        GOOGLE_CLIENT_ID: 'google_client_id_test',
        GOOGLE_CLIENT_SECRET: 'google_client_secret_test',
        GITHUB_APP_CLIENT_ID: undefined,
        GITHUB_APP_CLIENT_SECRET: undefined,
        GITHUB_CLIENT_ID: 'Iv23li_shared_github_app_client',
        GITHUB_CLIENT_SECRET: 'shared_github_app_secret',
        GITHUB_CALLBACK_URL: 'https://prismai001.vercel.app/auth/callback/github',
        GITHUB_REDIRECT_URI: undefined,
        GITHUB_APP_REDIRECT_URI: undefined,
      },
      () => {
        const statuses = getAllProviderStatuses();
        assert.equal(statuses.google.configured, true);
        assert.equal(
          statuses.google.callbackUrl,
          'https://prismai001.vercel.app/auth/callback/google',
        );

        const googleAuthUrl = new URL(
          buildProviderAuthorizeUrl({
            provider: 'google',
            state: 'test_google_state',
            codeChallenge: 'challenge_123',
          }),
        );
        assert.equal(googleAuthUrl.origin, 'https://accounts.google.com');
        assert.equal(
          googleAuthUrl.searchParams.get('redirect_uri'),
          'https://prismai001.vercel.app/auth/callback/google',
        );

        const connectConfig = getGitHubConnectConfig();
        assert.equal(connectConfig.oauthConfigured, true);
        assert.equal(connectConfig.clientId, 'Iv23li_shared_github_app_client');
        assert.equal(
          connectConfig.callbackUrl,
          'https://prismai001.vercel.app/api/integrations/github/callback',
        );
      },
    );
  });

  it('disables GitHub account login endpoints while keeping Email login and GitHub App connect URL active', async () => {
    await withEnv(
      {
        NODE_ENV: 'test',
        VERCEL: undefined,
        VERCEL_ENV: undefined,
        APP_URL: 'http://127.0.0.1:3000',
        GITHUB_APP_CLIENT_ID: 'Iv23li_app_client',
        GITHUB_APP_CLIENT_SECRET: 'app_secret_val',
        GITHUB_APP_ID: '6267284',
      },
      async () => {
        const srv = await startTempServer();
        try {
          const providersRes = await fetch(`${srv.baseUrl}/api/auth/providers`);
          assert.equal(providersRes.status, 200);
          const providersJson = (await providersRes.json()) as {
            providers: Record<string, unknown>;
          };
          assert.equal('github' in providersJson.providers, false);
          assert.equal('google' in providersJson.providers, true);

          const ghLoginUrlRes = await fetch(`${srv.baseUrl}/api/auth/oauth/github/url`);
          assert.equal(ghLoginUrlRes.status, 410);

          const ghLoginCbRes = await fetch(`${srv.baseUrl}/auth/callback/github?code=abc`);
          assert.equal(ghLoginCbRes.status, 410);

          // Email signup + verify + login still works
          const uniqueEmail = `test-${Date.now()}@example.com`;
          const signupRes = await fetch(`${srv.baseUrl}/api/auth/signup`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Origin: 'http://127.0.0.1:3000',
            },
            body: JSON.stringify({
              name: 'Test Developer',
              email: uniqueEmail,
              password: 'StrongPassword123!',
              confirmPassword: 'StrongPassword123!',
            }),
          });
          assert.equal(signupRes.status, 201);
          const signupData = (await signupRes.json()) as { previewVerifyUrl?: string };
          assert.ok(signupData.previewVerifyUrl);
          const verifyToken = new URL(signupData.previewVerifyUrl).searchParams.get('verify');
          assert.ok(verifyToken);

          const verifyRes = await fetch(`${srv.baseUrl}/api/auth/verify-email`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Origin: 'http://127.0.0.1:3000',
            },
            body: JSON.stringify({ token: verifyToken }),
          });
          assert.equal(verifyRes.status, 200);

          const loginRes = await fetch(`${srv.baseUrl}/api/auth/login`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Origin: 'http://127.0.0.1:3000',
            },
            body: JSON.stringify({
              email: uniqueEmail,
              password: 'StrongPassword123!',
            }),
          });
          assert.equal(loginRes.status, 200);
          const loginData = (await loginRes.json()) as { ok: boolean; sessionToken?: string };
          assert.equal(loginData.ok, true);
          assert.ok(loginData.sessionToken);

          // Authenticated user can start GitHub App repository connection
          const connectRes = await fetch(`${srv.baseUrl}/api/github/connect/url`, {
            headers: {
              Authorization: `Bearer ${loginData.sessionToken}`,
            },
          });
          assert.equal(connectRes.status, 200);
          const connectJson = (await connectRes.json()) as { url: string; callbackUrl: string };
          const parsedAuth = new URL(connectJson.url);
          assert.equal(parsedAuth.origin, 'https://github.com');
          assert.equal(parsedAuth.pathname, '/login/oauth/authorize');
          assert.equal(parsedAuth.searchParams.get('client_id'), 'Iv23li_app_client');
          assert.equal(
            parsedAuth.searchParams.get('redirect_uri'),
            'http://127.0.0.1:3000/api/integrations/github/callback',
          );
        } finally {
          await srv.close();
        }
      },
    );
  });

  it('embeds query params in same-tab callback HTML when popup opener is absent', () => {
    const loginErrHtml = renderOAuthCallbackHtml(false, 'google', 'Google authorization cancelled');
    assert.match(loginErrHtml, /oauth_error=/);
    assert.match(loginErrHtml, /#\/auth/);

    const connectErrHtml = renderGitHubConnectCallbackHtml(false, 'Authorization denied');
    assert.match(connectErrHtml, /github_connect=error/);
    assert.match(connectErrHtml, /#\/app/);
  });

  it('invalidates stale cached installation token on HTTP 401 and re-mints once for private repo access', async () => {
    const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    const privatePem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();

    await saveUserGitHubConnection({
      userId: 'user-remint',
      accessToken: 'ghu_user_no_direct_private_access',
      scopes: [],
      account: {
        id: 101,
        login: 'priyatham001',
        name: 'Priyatham',
        avatarUrl: '',
        htmlUrl: 'https://github.com/priyatham001',
        email: null,
      },
    });

    let mintCounter = 0;
    const mockFetch = async (input: URL | RequestInfo, init?: RequestInit): Promise<Response> => {
      const url = String(input);
      const auth = (init?.headers as Record<string, string> | undefined)?.Authorization || '';

      if (url === 'https://api.github.com/user') {
        return jsonResponse({ id: 101, login: 'priyatham001' });
      }
      if (url.startsWith('https://api.github.com/user/installations')) {
        return jsonResponse({
          installations: [
            {
              id: 7777,
              app_id: 6267284,
              app_slug: 'prismai001',
              repository_selection: 'selected',
              suspended_at: null,
              account: { login: 'acme-org', type: 'Organization' },
            },
          ],
        });
      }
      if (url === 'https://api.github.com/app/installations/7777/access_tokens') {
        mintCounter += 1;
        return jsonResponse({
          token: mintCounter === 1 ? 'ghs_stale_token_1' : 'ghs_fresh_token_2',
          expires_at: new Date(Date.now() + 45 * 60 * 1000).toISOString(),
        });
      }
      if (url === 'https://api.github.com/repos/acme-org/secret-repo') {
        if (auth === 'Bearer ghu_user_no_direct_private_access') {
          return jsonResponse({ message: 'Not Found' }, 404);
        }
        if (auth === 'Bearer ghs_stale_token_1') {
          return jsonResponse({ message: 'Bad credentials' }, 401);
        }
        if (auth === 'Bearer ghs_fresh_token_2') {
          return jsonResponse({
            id: 55,
            name: 'secret-repo',
            full_name: 'acme-org/secret-repo',
            owner: { login: 'acme-org', avatar_url: '', type: 'Organization' },
            description: 'Private org repo',
            private: true,
            visibility: 'private',
            language: 'TypeScript',
            default_branch: 'main',
            updated_at: '2026-12-17T00:00:00Z',
            pushed_at: '2026-12-17T00:00:00Z',
            stargazers_count: 1,
            size: 100,
            archived: false,
            fork: false,
            html_url: 'https://github.com/acme-org/secret-repo',
            permissions: { admin: false, push: false, pull: true },
          });
        }
      }
      if (url.includes('/branches')) {
        return jsonResponse([{ name: 'main', protected: true, commit: { sha: '1111111222222233333334444444555555566666' } }]);
      }
      if (url.includes('/commits')) {
        return jsonResponse([]);
      }
      return jsonResponse({ message: `Unexpected ${url}` }, 404);
    };

    await withEnv(
      {
        GITHUB_APP_ID: '6267284',
        GITHUB_APP_SLUG: 'prismai001',
        GITHUB_APP_CLIENT_ID: 'Iv_test',
        GITHUB_APP_CLIENT_SECRET: 'secret',
        GITHUB_PRIVATE_KEY: privatePem,
      },
      async () => {
        const status = await getGitHubConnectionStatus('user-remint', undefined, mockFetch as typeof fetch);
        assert.equal(status.statusState, 'connected');

        const details = await getRepositoryDetails(
          'user-remint',
          'acme-org',
          'secret-repo',
          undefined,
          undefined,
          mockFetch as typeof fetch,
        );
        assert.equal(details.repo.fullName, 'acme-org/secret-repo');
        assert.equal(mintCounter, 2, 'Should re-mint installation token once after 401');
      },
    );
  });
});

describe('Popup Gesture & Compact Login Redesign Verification', () => {
  it('opens OAuth popup synchronously before await with same-tab fallback and preserves GitHub connect modal flow', () => {
    const authPageSource = fs.readFileSync(
      path.resolve(process.cwd(), 'src/components/auth/AuthPage.tsx'),
      'utf8',
    );
    const robotSource = fs.readFileSync(
      path.resolve(process.cwd(), 'src/components/auth/HeroRobot3D.tsx'),
      'utf8',
    );
    const modalSource = fs.readFileSync(
      path.resolve(process.cwd(), 'src/modules/studio/GitHubImportModal.tsx'),
      'utf8',
    );

    const popupIdx = authPageSource.indexOf('openPendingOAuthPopup(');
    const awaitUrlIdx = authPageSource.indexOf('await requestOAuthUrl(provider)');
    assert.ok(popupIdx > -1 && awaitUrlIdx > popupIdx);
    assert.match(authPageSource, /window\.location\.assign\(result\.url\)/);

    const modalPopupIdx = modalSource.indexOf('openPendingOAuthPopup(');
    const modalAwaitIdx = modalSource.indexOf('await getGitHubConnectUrl()');
    assert.ok(modalPopupIdx > -1 && modalAwaitIdx > modalPopupIdx);
    assert.match(modalSource, /window\.location\.assign\(url\)/);

    assert.match(authPageSource, /Welcome to Prism AI/);
    assert.match(authPageSource, /Sign in to continue your journey/);
    assert.match(authPageSource, /ONE LIGHT\./);
    assert.match(authPageSource, /INFINITE POSSIBILITIES\./);
    assert.match(authPageSource, /Replay introduction/);
    assert.match(authPageSource, /w-\[164px\] h-\[174px\]/);
    assert.match(authPageSource, /w-\[72px\] h-\[78px\]/);
    assert.match(robotSource, /Math\.max\(64/);
  });
});
