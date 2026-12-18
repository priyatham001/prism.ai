import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import {
  buildStructuredErrorResponse,
  describeOAuthStateFailure,
  mapGitHubErrorToStandardCode,
  redactSensitiveText,
} from '../server/errorTypes.ts';
import {
  __setGitHubStoreDataDirForTests,
  consumeGitHubConnectState,
  createGitHubConnectState,
  encryptSecretToken,
  renderGitHubConnectCallbackHtml,
  renderGitHubSetupCallbackHtml,
} from '../server/githubConnectionStore.ts';
import { resolveVerifiedInstallationTokenForOwner } from '../server/githubService.ts';
import { createAuthApp } from '../server/createAuthApp.ts';

test('redactSensitiveText removes tokens, API keys, bearer headers, and secret params', () => {
  const sample =
    'Failed calling https://api.example.com?client_secret=supersecret123&access_token=tok_abc Bearer eyJhbGciOiJIUzI1NiJ9.abc.def ghp_1234567890abcdefghijklmnop AIzaSyDummyKey1234567890123456';
  const redacted = redactSensitiveText(sample);
  assert.doesNotMatch(redacted, /supersecret123/);
  assert.doesNotMatch(redacted, /tok_abc/);
  assert.doesNotMatch(redacted, /eyJhbGciOiJIUzI1NiJ9/);
  assert.doesNotMatch(redacted, /ghp_1234567890abcdefghijklmnop/);
  assert.doesNotMatch(redacted, /AIzaSyDummyKey1234567890123456/);
  assert.match(redacted, /\[REDACTED/);
});

test('buildStructuredErrorResponse and mapGitHubErrorToStandardCode produce consistent taxonomy', () => {
  const err = buildStructuredErrorResponse('INVALID_OAUTH_STATE', 'Bad state with ghp_1234567890abcdefghijklmnop', {
    cause: 'Cookie missing',
    nextStep: 'Reconnect',
    retryable: true,
  });
  assert.equal(err.ok, false);
  assert.equal(err.code, 'INVALID_OAUTH_STATE');
  assert.equal(err.retryable, true);
  assert.doesNotMatch(err.error, /ghp_/);

  assert.equal(mapGitHubErrorToStandardCode('GITHUB_RATE_LIMIT'), 'GITHUB_RATE_LIMITED');
  assert.equal(mapGitHubErrorToStandardCode('GITHUB_TOKEN_EXPIRED'), 'SESSION_EXPIRED');
  assert.equal(mapGitHubErrorToStandardCode('GITHUB_REPO_ACCESS_REQUIRED'), 'GITHUB_PERMISSION_DENIED');
  assert.equal(mapGitHubErrorToStandardCode('GITHUB_NOT_FOUND'), 'REPOSITORY_NOT_ACCESSIBLE');
  assert.equal(mapGitHubErrorToStandardCode('GITHUB_NOT_CONFIGURED'), 'PROVIDER_NOT_CONFIGURED');
});

test('consumeGitHubConnectState differentiates every OAuth state failure mode', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'prism-gh-state-test-'));
  try {
    __setGitHubStoreDataDirForTests(tmpDir);

    const missingState = await consumeGitHubConnectState(undefined, 'nonce');
    assert.equal(missingState.valid, false);
    assert.equal(missingState.reason, 'missing_state');
    assert.equal(describeOAuthStateFailure('missing_state').code, 'OAUTH_CALLBACK_FAILED');

    const missingCookie = await consumeGitHubConnectState('some-state', undefined);
    assert.equal(missingCookie.valid, false);
    assert.equal(missingCookie.reason, 'missing_nonce_cookie');

    const decryptFailed = await consumeGitHubConnectState('invalid.token', 'nonce');
    assert.equal(decryptFailed.valid, false);
    assert.equal(decryptFailed.reason, 'decrypt_failed');

    const malformed = await consumeGitHubConnectState(encryptSecretToken('{"v":99}'), 'nonce');
    assert.equal(malformed.valid, false);
    assert.equal(malformed.reason, 'malformed_state');

    const { state, nonce } = createGitHubConnectState('usr_1', 'http://localhost:3000/api/integrations/github/callback');
    const wrongNonce = await consumeGitHubConnectState(state, 'wrong-nonce');
    assert.equal(wrongNonce.valid, false);
    assert.equal(wrongNonce.reason, 'nonce_mismatch');

    // Reusing the same state triggers replay protection
    const replayed = await consumeGitHubConnectState(state, nonce);
    assert.equal(replayed.valid, false);
    assert.equal(replayed.reason, 'replayed_state');

    // Fresh state succeeds once and matches user + redirectUri
    const fresh = createGitHubConnectState('usr_2', 'https://prismai001.vercel.app/api/integrations/github/callback');
    const ok = await consumeGitHubConnectState(fresh.state, fresh.nonce);
    assert.equal(ok.valid, true);
    assert.equal(ok.prismUserId, 'usr_2');
    assert.equal(ok.redirectUri, 'https://prismai001.vercel.app/api/integrations/github/callback');

    // Expired state returns expired_state
    const expiredPayload = encryptSecretToken(
      JSON.stringify({
        v: 1,
        purpose: 'github-connect',
        jti: 'expired-jti-test-1',
        prismUserId: 'usr_3',
        nonceHash: 'abc',
        redirectUri: 'http://localhost:3000/api/integrations/github/callback',
        exp: Date.now() - 10_000,
      }),
    );
    const expired = await consumeGitHubConnectState(expiredPayload, 'any');
    assert.equal(expired.valid, false);
    assert.equal(expired.reason, 'expired_state');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('renderGitHubConnectCallbackHtml includes errorCode and escapes script tags', () => {
  const html = renderGitHubConnectCallbackHtml(false, '</script><script>alert(1)</script>', 'INVALID_OAUTH_STATE');
  assert.match(html, /INVALID_OAUTH_STATE/);
  assert.doesNotMatch(html, /<\/script><script>alert\(1\)<\/script>/);
  assert.match(html, /\\u003c\/script>/);

  const setupHtml = renderGitHubSetupCallbackHtml(true, 'Installed', '123456');
  assert.match(setupHtml, /GITHUB_APP_INSTALL_UPDATED/);
  assert.match(setupHtml, /123456/);
});

test('resolveVerifiedInstallationTokenForOwner strictly enforces owner login match', async () => {
  const mockFetch = async () =>
    new Response(
      JSON.stringify({
        installations: [
          {
            id: 42,
            account: { login: 'other-org', type: 'Organization' },
            repository_selection: 'selected',
            suspended_at: null,
          },
        ],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );

  const result = await resolveVerifiedInstallationTokenForOwner(
    'ghu_dummy_token',
    'target-owner',
    mockFetch as typeof fetch,
  );
  assert.equal(result.token, null);
  assert.equal(result.installationId, null);
  assert.equal(result.suspended, false);
});

test('Express auth app exposes setup callback, localhost non-secure cookies, and session error codes', async () => {
  const prevAppUrl = process.env['APP_URL'];
  process.env['APP_URL'] = 'https://ais-dev-example.run.app';
  const app = createAuthApp();
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const port = (server.address() as AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // 1. Setup callback validates installation_id cleanly
    const badSetup = await fetch(`${baseUrl}/api/integrations/github/setup?installation_id=abc`);
    assert.equal(badSetup.status, 400);
    const badHtml = await badSetup.text();
    assert.match(badHtml, /OAUTH_CALLBACK_FAILED/);

    const goodSetup = await fetch(`${baseUrl}/api/integrations/github/setup?installation_id=987654&setup_action=install`);
    assert.equal(goodSetup.status, 200);
    const goodHtml = await goodSetup.text();
    assert.match(goodHtml, /GITHUB_APP_INSTALL_UPDATED/);
    assert.match(goodHtml, /987654/);

    // 2. Unauthenticated vs expired session error codes
    const unauth = await fetch(`${baseUrl}/api/github/connection`);
    assert.equal(unauth.status, 401);
    const unauthJson = (await unauth.json()) as { code?: string };
    assert.equal(unauthJson.code, 'AUTHENTICATION_FAILED');

    const expired = await fetch(`${baseUrl}/api/github/connection`, {
      headers: { Authorization: 'Bearer invalid.expired.token' },
    });
    assert.equal(expired.status, 401);
    const expiredJson = (await expired.json()) as { code?: string };
    assert.equal(expiredJson.code, 'SESSION_EXPIRED');

    // 3. GitHub OAuth callback on HTTP localhost clears cookie WITHOUT Secure attribute
    const cbResp = await fetch(`${baseUrl}/api/integrations/github/callback?error=access_denied`);
    assert.equal(cbResp.status, 400);
    const setCookie = cbResp.headers.get('set-cookie') || '';
    assert.doesNotMatch(setCookie, /;\s*Secure\b/i);
    const cbHtml = await cbResp.text();
    assert.match(cbHtml, /OAUTH_CANCELLED/);
  } finally {
    server.close();
    if (prevAppUrl === undefined) {
      delete process.env['APP_URL'];
    } else {
      process.env['APP_URL'] = prevAppUrl;
    }
  }
});
