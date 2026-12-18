import assert from 'node:assert/strict';
import http from 'node:http';
import { describe, it } from 'node:test';
import {
  getAdminDiagnosticsSnapshot,
  recordInternalAiRequest,
  recordInternalFallbackEvent,
  resetAdminDiagnosticsForTest,
  sanitizeProviderErrorForUser,
} from '../server/agentDiagnosticsStore.ts';
import { createSession, upsertOAuthUser } from '../server/authStore.ts';
import { analyzeCodeProject } from '../server/codeAnalysisEngine.ts';
import { createAuthApp } from '../server/createAuthApp.ts';
import { buildProjectIntelligenceIndex } from '../server/review/contextBuilder.ts';
import type { ReviewAgentHooks } from '../server/review/specialistAgents.ts';
import type { CodeAnalyzeStreamEvent } from '../src/types/contracts.ts';

const LEAK_CHECK_RE =
  /\b(gemini|groq|sambanova|openrouter|mistral|cloudflare|nvidia|gpt-oss|llama-3|mixtral|qwen|osv\.dev)\b/i;

describe('PRISM AI Agent-First Intelligence Architecture', () => {
  it('1. builds accurate repository context index with languages, dependency edges, symbols, and linked tests', () => {
    const index = buildProjectIntelligenceIndex([
      {
        path: 'src/db/userRepo.ts',
        language: 'typescript',
        sha256: 'hash_repo',
        changed: true,
        content: [
          'export async function findUserById(db: any, id: string) {',
          '  return db.query(`SELECT * FROM users WHERE id = ${id}`);',
          '}',
        ].join('\n'),
      },
      {
        path: 'src/routes/authRoute.ts',
        language: 'typescript',
        sha256: 'hash_route',
        changed: true,
        content: [
          "import { findUserById } from '../db/userRepo';",
          'export async function handleLogin(req: any, db: any) {',
          '  return findUserById(db, req.body.id);',
          '}',
        ].join('\n'),
      },
      {
        path: 'tests/authRoute.test.ts',
        language: 'typescript',
        sha256: 'hash_test',
        changed: false,
        content: [
          "import { handleLogin } from '../src/routes/authRoute';",
          'export function runTest() { return Boolean(handleLogin); }',
        ].join('\n'),
      },
    ]);

    assert.equal(index.summary.languages.typescript, 3);
    assert.ok(index.summary.dependencyEdgesCount >= 2, 'Expected relative import edges');
    assert.ok(index.summary.symbolsIndexedCount >= 3, 'Expected extracted function symbols');
    assert.ok(index.summary.linkedTestsCount >= 1, 'Expected linked test file discovery');

    const repoProfile = index.profilesByPath.get('src/db/userRepo.ts');
    assert.ok(repoProfile);
    assert.ok(repoProfile.roles.includes('db'));
    assert.ok(repoProfile.importedBy.includes('src/routes/authRoute.ts'));

    const routeProfile = index.profilesByPath.get('src/routes/authRoute.ts');
    assert.ok(routeProfile);
    assert.ok(routeProfile.roles.includes('auth'));
    assert.ok(routeProfile.linkedTests.includes('tests/authRoute.test.ts'));
  });

  it('2. executes 4 agents + bounded cross-agent collaboration, streams clean lifecycle events, and sanitizes public outputs', async () => {
    resetAdminDiagnosticsForTest();
    const events: CodeAnalyzeStreamEvent[] = [];

    const hooks: ReviewAgentHooks = {
      hasGeminiKey: () => true,
      hasGroqReady: async () => true,
      callGeminiJson: async (params) => {
        if (params.endpoint?.endsWith('#security')) {
          return {
            model: 'gemini-3.8-flash',
            durationMs: 45,
            retryAttempts: 0,
            fallbackUsed: false,
            usage: { inputTokens: 400, outputTokens: 120, totalTokens: 520 },
            text: JSON.stringify({
              findings: [
                {
                  title: 'SQL injection in findUser',
                  category: 'injection',
                  severity: 'critical',
                  confidence: 0.94,
                  file: 'src/api/users.ts',
                  startLine: 2,
                  endLine: 3,
                  evidence: 'db.query(`SELECT * FROM users WHERE id = ${id}`)',
                  explanation: 'User-controlled identifier is interpolated into SQL.',
                  impact: 'Unauthorized data read.',
                  recommendation: 'Use parameterized SQL placeholders.',
                  verificationStatus: 'confirmed',
                },
              ],
            }),
          };
        }
        if (params.endpoint?.endsWith('#performance')) {
          return {
            model: 'gemini-3.5-flash-lite',
            durationMs: 40,
            retryAttempts: 0,
            fallbackUsed: false,
            usage: { inputTokens: 350, outputTokens: 90, totalTokens: 440 },
            text: JSON.stringify({ findings: [] }),
          };
        }
        // Coordinator consolidated verdict + optional cross-agent check
        return {
          model: 'gemini-3.8-flash',
          durationMs: 55,
          retryAttempts: 0,
          fallbackUsed: false,
          usage: { inputTokens: 500, outputTokens: 150, totalTokens: 650 },
          text: JSON.stringify({
            summary: 'Critical SQL injection identified with full Coordinator evidence validation.',
            priorities: ['src/api/users.ts:2 — Replace interpolated SQL with parameterized queries.'],
            strengths: ['Minimal module footprint keeps remediation localized.'],
            verdicts: [],
          }),
        };
      },
      callGroq: async () => ({
        modelUsed: 'openai/gpt-oss-120b',
        modelLabel: 'GPT-OSS 120B',
        tokensUsed: 360,
        inputTokens: 280,
        outputTokens: 80,
        durationMs: 35,
        status: 'completed',
        switchedFromModel: null,
        fallbackEvents: [],
        text: JSON.stringify({
          findings: [
            {
              title: 'Swallowed exception in user lookup',
              category: 'error_handling',
              severity: 'medium',
              confidence: 0.84,
              file: 'src/api/users.ts',
              startLine: 5,
              endLine: 6,
              evidence: '} catch (e) {}',
              explanation: 'Empty catch block hides query errors.',
              impact: 'Silent failures hamper incident triage.',
              recommendation: 'Log or rethrow contextual error.',
              verificationStatus: 'confirmed',
            },
          ],
        }),
      }),
    };

    const report = await analyzeCodeProject({
      files: [
        {
          path: 'src/api/users.ts',
          content: [
            'export async function findUser(db: any, id: string) {',
            '  try {',
            '    return await db.query(`SELECT * FROM users WHERE id = ${id}`);',
            '  } catch (e) {}',
            '}',
          ].join('\n'),
        },
        {
          path: 'src/routes/profile.ts',
          content: [
            "import { findUser } from '../api/users';",
            'export function loadProfile(db: any, req: any) { return findUser(db, req.query.id); }',
          ].join('\n'),
        },
      ],
      sourceLabel: 'agent-first-scan',
      includeAiSummary: true,
      hooks,
      onEvent: (ev) => events.push(ev),
    });

    // Public report checks
    assert.equal(report.providerId, 'prism');
    assert.equal(report.providerBadge, 'PRISM Multi-Agent Intelligence');
    assert.ok(report.contextSummary);
    assert.ok(report.contextSummary.dependencyEdgesCount >= 1);
    assert.ok(report.coordinatorAssessment);
    assert.ok(report.coordinatorAssessment.summary.length > 0);
    assert.ok(report.collaborations && report.collaborations.length <= 2);

    // Public JSON serialization must never leak provider or model IDs
    const publicJson = JSON.stringify(report);
    assert.equal(LEAK_CHECK_RE.test(publicJson), false, `Public report leaked internal provider/model: ${publicJson}`);

    // Stream events must include started + contextSummary + agent_stage lifecycle states + complete
    const startedEv = events.find((e) => e.type === 'started');
    assert.ok(startedEv && startedEv.type === 'started' && startedEv.contextSummary);
    const agentStages = events.filter((e) => e.type === 'agent_stage');
    assert.ok(agentStages.some((e) => e.type === 'agent_stage' && e.agent === 'security'));
    assert.ok(agentStages.some((e) => e.type === 'agent_stage' && e.agent === 'performance'));
    assert.ok(agentStages.some((e) => e.type === 'agent_stage' && e.agent === 'quality'));
    assert.ok(agentStages.some((e) => e.type === 'agent_stage' && e.agent === 'coordinator'));
    for (const ev of events) {
      if (ev.type === 'complete') continue;
      assert.equal(LEAK_CHECK_RE.test(JSON.stringify(ev)), false, 'Stream event leaked provider/model string');
    }

    // Internal Super Admin diagnostics MUST retain the true underlying provider/model records
    const diag = getAdminDiagnosticsSnapshot();
    assert.equal(diag.agentExecutionLogs.length, 1);
    const scanAgents = diag.agentExecutionLogs[0].agents;
    assert.equal(scanAgents.find((a) => a.agent === 'security')?.provider, 'gemini');
    assert.equal(scanAgents.find((a) => a.agent === 'quality')?.provider, 'groq');
    assert.equal(scanAgents.find((a) => a.agent === 'quality')?.model, 'openai/gpt-oss-120b');
  });

  it('3. respects AbortSignal cancellation mid-scan without fabricating completion', async () => {
    const controller = new AbortController();
    controller.abort();

    await assert.rejects(
      () =>
        analyzeCodeProject({
          files: [{ path: 'src/index.ts', content: 'export const x = 1;' }],
          includeAiSummary: true,
          signal: controller.signal,
        }),
      (err: unknown) => err instanceof Error && err.name === 'AbortError',
    );
  });

  it('4. sanitizes user-facing errors while recording internal telemetry & fallback history for Admin Diagnostics', () => {
    resetAdminDiagnosticsForTest();

    assert.equal(
      sanitizeProviderErrorForUser('Groq 429 rate limit exceeded for llama-3.3-70b-versatile').includes('Groq'),
      false,
    );
    assert.equal(
      sanitizeProviderErrorForUser('Gemini API returned 503 for gemini-3.8-flash').includes('Gemini'),
      false,
    );

    recordInternalAiRequest({
      endpoint: '/api/ai/chat',
      providerId: 'gemini',
      model: 'gemini-3.5-flash-lite',
      latencyMs: 220,
      httpStatus: 429,
      ok: false,
      rateLimited: true,
      errorSummary: '429 Too Many Requests',
    });
    recordInternalFallbackEvent({
      endpoint: '/api/ai/chat',
      fromProvider: 'gemini',
      toProvider: 'groq',
      reason: '429 Too Many Requests',
    });
    recordInternalAiRequest({
      endpoint: '/api/ai/chat',
      providerId: 'groq',
      model: 'openai/gpt-oss-120b',
      latencyMs: 145,
      inputTokens: 300,
      outputTokens: 100,
      totalTokens: 400,
      httpStatus: 200,
      ok: true,
      fallbackFrom: 'gemini',
    });

    const snap = getAdminDiagnosticsSnapshot();
    assert.equal(snap.totals.requestsCount, 2);
    assert.equal(snap.totals.failedRequestsCount, 1);
    assert.equal(snap.totals.rateLimitEventsCount, 1);
    assert.equal(snap.totals.fallbackEventsCount, 1);
    assert.equal(snap.totals.totalTokens, 400);
    assert.equal(snap.fallbackHistory[0].fromProvider, 'gemini');
    assert.equal(snap.fallbackHistory[0].toProvider, 'groq');
  });

  it('5. enforces strict RBAC on Admin Diagnostics while keeping /api/ai/health and /api/code/analyze/stream provider-clean', async () => {
    const app = createAuthApp();
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address() as { port: number };
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    try {
      // Guest user session
      const guestRes = await fetch(`${baseUrl}/api/auth/guest`, {
        method: 'POST',
        headers: { Origin: baseUrl },
      });
      assert.equal(guestRes.status, 201);
      const guestData = (await guestRes.json()) as { sessionToken: string };
      const guestHeaders = {
        'Content-Type': 'application/json',
        Origin: baseUrl,
        Authorization: `Bearer ${guestData.sessionToken}`,
      };

      // Regular non-admin signed-in user session
      const normalUser = await upsertOAuthUser({
        provider: 'google',
        providerUserId: `test-regular-${Date.now()}`,
        email: `regular-user-${Date.now()}@example.com`,
        emailVerified: true,
        name: 'Regular Developer',
        avatarUrl: null,
      });
      const normalToken = await createSession(normalUser.id);
      const normalHeaders = {
        'Content-Type': 'application/json',
        Origin: baseUrl,
        Authorization: `Bearer ${normalToken}`,
      };

      // Super Admin (Priyatham verified email binding)
      const adminUser = await upsertOAuthUser({
        provider: 'google',
        providerUserId: 'test-super-admin-priyatham',
        email: 'nani68629@gmail.com',
        emailVerified: true,
        name: 'Priyatham',
        avatarUrl: null,
      });
      const adminToken = await createSession(adminUser.id);
      const adminHeaders = {
        'Content-Type': 'application/json',
        Origin: baseUrl,
        Authorization: `Bearer ${adminToken}`,
      };

      // A. Normal & guest users MUST be denied HTTP 403 on all diagnostic/provider endpoints
      for (const headers of [guestHeaders, normalHeaders]) {
        const diagDeny = await fetch(`${baseUrl}/api/admin/diagnostics`, { headers });
        assert.equal(diagDeny.status, 403);

        const providersDeny = await fetch(`${baseUrl}/api/ai/providers`, { headers });
        assert.equal(providersDeny.status, 403);

        const groqDeny = await fetch(`${baseUrl}/api/groq/settings`, { headers });
        assert.equal(groqDeny.status, 403);

        const adminProvDeny = await fetch(`${baseUrl}/api/admin/providers`, { headers });
        assert.equal(adminProvDeny.status, 403);
      }

      // B. /api/ai/health for normal user returns sanitized PRISM Intelligence status
      const healthRes = await fetch(`${baseUrl}/api/ai/health`, { headers: normalHeaders });
      assert.equal(healthRes.status, 200);
      const healthBody = (await healthRes.json()) as {
        ok: boolean;
        health: { provider: string; model: string; message: string };
      };
      assert.equal(healthBody.health.provider, 'PRISM Intelligence');
      assert.equal(healthBody.health.model, 'Multi-Agent Engine');
      assert.equal(LEAK_CHECK_RE.test(JSON.stringify(healthBody)), false);

      // C. /api/code/analyze/stream emits sanitized SSE events for normal users
      const streamRes = await fetch(`${baseUrl}/api/code/analyze/stream`, {
        method: 'POST',
        headers: normalHeaders,
        body: JSON.stringify({
          sourceLabel: 'SSE Leak Check',
          includeAiSummary: false,
          files: [
            {
              path: 'src/vuln.ts',
              content: 'export function run(x: string) { return eval(x); }\n',
            },
          ],
        }),
      });
      assert.equal(streamRes.status, 200);
      const rawSse = await streamRes.text();
      assert.ok(rawSse.includes('"type":"started"'));
      assert.ok(rawSse.includes('"type":"agent_stage"'));
      assert.ok(rawSse.includes('"type":"complete"'));
      assert.equal(LEAK_CHECK_RE.test(rawSse), false, `SSE stream leaked provider/model text: ${rawSse}`);

      // D. Super Admin receives full HTTP 200 Admin Diagnostics snapshot
      const adminDiagRes = await fetch(`${baseUrl}/api/admin/diagnostics`, { headers: adminHeaders });
      assert.equal(adminDiagRes.status, 200);
      const adminDiag = (await adminDiagRes.json()) as {
        ok: boolean;
        diagnostics: {
          externalProcessingNotice: string;
          providers: unknown[];
          totals: { requestsCount: number; scansLoggedCount: number };
        };
      };
      assert.equal(adminDiag.ok, true);
      assert.ok(adminDiag.diagnostics.externalProcessingNotice.includes('External Inference Boundary'));
      assert.ok(Array.isArray(adminDiag.diagnostics.providers) && adminDiag.diagnostics.providers.length >= 7);
      assert.ok(adminDiag.diagnostics.totals.scansLoggedCount >= 1);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
