import assert from 'node:assert/strict';
import test from 'node:test';
import type { ImportedWorkspaceDetail } from '../../src/types/contracts.ts';
import { buildBoundedAgentContext, buildWorkspaceAnalysisContext } from './contextEngine.ts';
import {
  cancelReviewRun,
  getReviewRunSnapshot,
  runMultiAgentCoordinator,
  subscribeToReviewRun,
} from '../reviewCoordinator.ts';
import { getAdminDiagnosticsSnapshot } from '../adminDiagnostics.ts';
import { createAuthApp } from '../createAuthApp.ts';

function makeSampleWorkspace(): ImportedWorkspaceDetail {
  return {
    id: 'imp_test_agent_first',
    userId: 'usr_test',
    sourceType: 'paste',
    label: 'ts-api-sample',
    totalFiles: 4,
    includedFiles: 4,
    skippedFiles: 0,
    skippedReasons: [],
    totalBytes: 1800,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    files: [
      {
        path: 'src/auth/loginHandler.ts',
        language: 'typescript',
        size: 420,
        lines: 16,
        status: 'modified',
        content: [
          "import { validateInput } from './validator';",
          'export async function handleLogin(db: any, username: string, password: string) {',
          '  const clean = validateInput(username);',
          '  const sql = `SELECT * FROM users WHERE username = \'${clean}\'`;',
          '  return db.query(sql);',
          '}',
        ].join('\n'),
      },
      {
        path: 'src/auth/validator.ts',
        language: 'typescript',
        size: 200,
        lines: 8,
        status: 'unchanged',
        content: [
          'export function validateInput(raw: string): string {',
          '  try {',
          '    return raw.trim();',
          '  } catch (e) {}',
          '  return "";',
          '}',
        ].join('\n'),
      },
      {
        path: 'src/workers/reportWorker.ts',
        language: 'typescript',
        size: 320,
        lines: 12,
        status: 'modified',
        content: [
          'export async function buildReport(users: any[], db: any) {',
          '  const out = [];',
          '  for (const u of users) {',
          '    const orders = await db.query("SELECT * FROM orders WHERE user_id = $1", [u.id]);',
          '    out.push({ u, orders });',
          '  }',
          '  return out;',
          '}',
        ].join('\n'),
      },
      {
        path: 'src/auth/loginHandler.test.ts',
        language: 'typescript',
        size: 120,
        lines: 4,
        status: 'unchanged',
        content: "import { handleLogin } from './loginHandler';\n// test placeholder\n",
      },
    ],
  };
}

test('Context Engine detects languages, dependency graph, test files, and builds bounded per-agent context', () => {
  const ws = makeSampleWorkspace();
  const ctx = buildWorkspaceAnalysisContext(ws.files);

  assert.ok(ctx.summary.detectedLanguages.includes('typescript'));
  assert.equal(ctx.summary.testFilesCount, 1);
  assert.ok(ctx.dependencyGraph.some((e) => e.from === 'src/auth/loginHandler.ts' && e.to === 'src/auth/validator.ts'));

  const secCtx = buildBoundedAgentContext({ workspace: ctx, agent: 'security', staticHits: [], maxFiles: 2 });
  assert.equal(secCtx.files.length, 2);
  assert.ok(secCtx.assignedTask.toLowerCase().includes('authentication'));
  assert.ok(secCtx.testFiles.includes('src/auth/loginHandler.test.ts'));
});

test('All four agents execute real tasks, emit 8-state transitions, collaborate, and hide provider branding', async () => {
  const ws = makeSampleWorkspace();
  const runId = 'run_test_states';
  const seenStates = new Set<string>();

  const report = await runMultiAgentCoordinator({
    userId: 'usr_test',
    importDetail: ws,
    runId,
    hooks: {
      hasAiProvider: async () => true,
      requestAi: async (req) => {
        if (req.agent === 'security') {
          return {
            ok: true,
            data: {
              findings: [
                {
                  title: 'SQL injection via interpolated username',
                  category: 'SQL Injection',
                  file: 'src/auth/loginHandler.ts',
                  lineStart: 4,
                  lineEnd: 5,
                  evidence: 'const sql = `SELECT * FROM users WHERE username = \'${clean}\'`;',
                  explanation: 'Interpolating user input into SQL allows arbitrary query manipulation.',
                  severity: 'critical',
                  confidence: 0.95,
                  suggestedFix: 'Use parameterized query placeholders.',
                },
                {
                  title: 'Hallucinated issue on non-existent file',
                  category: 'Security',
                  file: 'src/does/not/exist.ts',
                  lineStart: 1,
                  lineEnd: 1,
                  evidence: 'fake()',
                  explanation: 'Should be rejected by Coordinator.',
                  severity: 'high',
                  confidence: 0.9,
                  suggestedFix: 'None',
                },
              ],
            } as never,
            providerUsed: 'gemini',
            modelUsed: 'gemini-3.5-flash-lite',
            tokensUsed: 120,
            durationMs: 12,
            fallbackUsed: false,
            internalNote: 'ok',
          };
        }
        if (req.agent === 'performance') {
          return {
            ok: true,
            data: {
              findings: [
                {
                  title: 'N+1 awaited database query inside loop',
                  category: 'Database I/O',
                  file: 'src/workers/reportWorker.ts',
                  lineStart: 3,
                  lineEnd: 5,
                  evidence: 'const orders = await db.query("SELECT * FROM orders WHERE user_id = $1", [u.id]);',
                  explanation: 'Awaiting a DB query per user scales linearly with user count.',
                  severity: 'high',
                  confidence: 0.91,
                  suggestedFix: 'Batch with WHERE user_id = ANY($1).',
                },
              ],
            } as never,
            providerUsed: 'groq',
            modelUsed: 'llama-3.3-70b-versatile',
            tokensUsed: 95,
            durationMs: 10,
            fallbackUsed: true,
            internalNote: 'ok',
          };
        }
        return {
          ok: true,
          data: {
            findings: [
              {
                title: 'Swallowed exception in validateInput',
                category: 'Error Handling',
                file: 'src/auth/validator.ts',
                lineStart: 4,
                lineEnd: 4,
                evidence: '} catch (e) {}',
                explanation: 'Empty catch block hides validation failures.',
                severity: 'medium',
                confidence: 0.85,
                suggestedFix: 'Log or rethrow validation errors.',
              },
            ],
          } as never,
          providerUsed: 'gemini',
          modelUsed: 'gemini-3.5-flash-lite',
          tokensUsed: 80,
          durationMs: 8,
          fallbackUsed: false,
          internalNote: 'ok',
        };
      },
    },
  });

  const snap = getReviewRunSnapshot(runId);
  assert.ok(snap);
  for (const ev of snap.snapshot.events) {
    seenStates.add(ev.state);
  }
  assert.ok(seenStates.has('initializing'));
  assert.ok(seenStates.has('analyzing'));
  assert.ok(seenStates.has('investigating_context'));
  assert.ok(seenStates.has('validating_findings'));
  assert.ok(seenStates.has('completed'));

  // Hallucinated file must be rejected
  assert.ok(!report.findings.some((f) => f.file === 'src/does/not/exist.ts'));
  assert.ok(report.findings.some((f) => f.file === 'src/auth/loginHandler.ts'));
  assert.ok(report.findings.some((f) => f.file === 'src/workers/reportWorker.ts'));
  assert.ok(report.overallAssessment && report.overallAssessment.length > 10);
  assert.ok((report.collaborationEvents?.length || 0) >= 1);

  // Verify no provider branding leaks in user-facing report fields
  const serialized = JSON.stringify({
    diagnosticNote: report.diagnosticNote,
    overallAssessment: report.overallAssessment,
    agentDetails: report.agentDetails,
    agentStatuses: report.agentStatuses,
  });
  assert.equal(/\b(gemini|groq|openrouter|nvidia|mistral|cloudflare|sambanova|GEMINI_API_KEY)\b/i.test(serialized), false);
});

test('Static analysis works without AI provider and provider failures degrade gracefully', async () => {
  const ws = makeSampleWorkspace();
  const report = await runMultiAgentCoordinator({
    userId: 'usr_test',
    importDetail: ws,
    hooks: {
      hasAiProvider: async () => false,
    },
  });

  assert.equal(report.engineMode, 'static-only');
  assert.ok(report.findings.length >= 1, 'Deterministic static rules should still detect SQLi');
  assert.equal(/\b(gemini|groq|GEMINI_API_KEY)\b/i.test(report.diagnosticNote || ''), false);
});

test('Unrequested agent is marked skipped honestly and cancellation works', async () => {
  const ws = makeSampleWorkspace();
  const runId = 'run_test_skip';
  const report = await runMultiAgentCoordinator({
    userId: 'usr_test',
    importDetail: ws,
    requestedAgents: ['security'],
    runId,
    hooks: { hasAiProvider: async () => false },
  });

  assert.equal(report.agentDetails?.performance.status, 'skipped');
  assert.equal(report.agentDetails?.quality.status, 'skipped');
  assert.equal(report.agentDetails?.security.status, 'completed');

  // Test subscription + cancellation on a slow run
  const slowRunId = 'run_test_cancel';
  let sawCancel = false;
  const promise = runMultiAgentCoordinator({
    userId: 'usr_test',
    importDetail: ws,
    runId: slowRunId,
    hooks: {
      hasAiProvider: async () => true,
      requestAi: async ({ signal }) => {
        await new Promise((resolve) => setTimeout(resolve, 150));
        if (signal?.aborted) {
          return {
            ok: false,
            data: null,
            unavailableReason: 'aborted',
            providerUsed: 'none',
            modelUsed: 'none',
            tokensUsed: 0,
            durationMs: 0,
            fallbackUsed: false,
            internalNote: 'aborted',
          };
        }
        return {
          ok: true,
          data: { findings: [] } as never,
          providerUsed: 'gemini',
          modelUsed: 'test',
          tokensUsed: 0,
          durationMs: 10,
          fallbackUsed: false,
          internalNote: 'ok',
        };
      },
    },
  }).catch(() => {
    sawCancel = true;
    return null;
  });

  const unsub = subscribeToReviewRun(slowRunId, () => {});
  const cancelled = cancelReviewRun(slowRunId);
  assert.equal(cancelled, true);
  unsub?.();
  await promise;
  assert.equal(sawCancel, true);
});

test('Admin diagnostics snapshot & route enforce super_admin authorization and hide secrets', async () => {
  const diag = await getAdminDiagnosticsSnapshot();
  assert.ok(Array.isArray(diag.providers));
  assert.ok(diag.providers.length >= 7);
  const serialized = JSON.stringify(diag);
  assert.equal(/AIza|gsk_|sk-[A-Za-z0-9]{15,}/.test(serialized), false);

  const app = createAuthApp();
  const server = app.listen(0);
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // Guest user -> 403 on /api/admin/diagnostics
    const guestRes = await fetch(`${baseUrl}/api/auth/guest`, {
      method: 'POST',
      headers: { Origin: baseUrl, 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.ok(guestRes.status === 200 || guestRes.status === 201);
    const cookie = guestRes.headers.get('set-cookie')?.split(';')[0] || '';

    const diagRes = await fetch(`${baseUrl}/api/admin/diagnostics`, {
      headers: { Cookie: cookie },
    });
    assert.equal(diagRes.status, 403);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
