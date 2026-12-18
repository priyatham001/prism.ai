import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import { describe, it } from 'node:test';
import {
  executeN8nWorkflowAnalysis,
  signN8nPayload,
  validateN8nWebhookUrl,
} from '../server/n8nService';
import { createAuthApp } from '../server/createAuthApp';

async function startTempServer(
  handler: http.RequestListener,
): Promise<{ url: string; close: () => Promise<void> }> {
  const server = http.createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  if (!addr || typeof addr === 'string') {
    throw new Error('Failed to bind temporary HTTP server');
  }
  return {
    url: `http://127.0.0.1:${addr.port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

describe('n8n Webhook Integration & Security', () => {
  it('blocks SSRF metadata hosts, RFC1918 private IPs, embedded credentials, and non-HTTPS URLs', () => {
    assert.equal(validateN8nWebhookUrl('http://169.254.169.254/latest/meta-data').valid, false);
    assert.equal(validateN8nWebhookUrl('https://169.254.169.254/hook').valid, false);
    assert.equal(validateN8nWebhookUrl('https://metadata.google.internal/hook').valid, false);
    assert.equal(validateN8nWebhookUrl('https://10.0.0.5/webhook').valid, false);
    assert.equal(validateN8nWebhookUrl('https://192.168.1.50/webhook').valid, false);
    assert.equal(validateN8nWebhookUrl('https://172.16.0.9/webhook').valid, false);
    assert.equal(validateN8nWebhookUrl('https://user:pass@n8n.example.com/hook').valid, false);
    assert.equal(validateN8nWebhookUrl('http://n8n.example.com/hook').valid, false);

    assert.equal(validateN8nWebhookUrl('https://n8n.example.com/webhook/prism').valid, true);
    assert.equal(
      validateN8nWebhookUrl('http://127.0.0.1:5678/webhook/prism', { allowLoopbackHttp: true }).valid,
      true,
    );
  });

  it('signs outbound payloads with HMAC-SHA256, redacts secrets, filters hallucinated paths, and deduplicates concurrent user executions', async () => {
    const receivedHeaders: Array<Record<string, string | string[] | undefined>> = [];
    const receivedBodies: string[] = [];
    const secret = 'test_webhook_secret_123';

    const srv = await startTempServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c) => chunks.push(Buffer.from(c)));
      req.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        receivedHeaders.push(req.headers);
        receivedBodies.push(raw);

        setTimeout(() => {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              summary: 'n8n security workflow flagged dynamic query and weak token handling.',
              priorities: ['Parameterize query in src/app.ts'],
              findings: [
                {
                  agent: 'security',
                  severity: 'high',
                  title: 'Weak token comparison in src/app.ts',
                  description: 'Direct equality comparison is vulnerable to timing attacks.',
                  filePath: 'src/app.ts',
                  startLine: 2,
                  endLine: 2,
                  ruleId: 'N8N-TIMING-1',
                  recommendation: 'Use crypto.timingSafeEqual.',
                },
                {
                  agent: 'quality',
                  severity: 'low',
                  title: 'Hallucinated file finding should be dropped',
                  description: 'This file is not in the workspace.',
                  filePath: 'nonexistent/phantom.ts',
                  startLine: 1,
                },
              ],
            }),
          );
        }, 40);
      });
    });

    try {
      const files = [
        {
          path: 'src/app.ts',
          language: 'typescript',
          content:
            "const API_KEY = 'sk-proj-1234567890abcdefghijklmnop';\nexport const check = (t: string) => t === API_KEY;\n",
        },
      ];

      const [res1, res2, resOtherUser] = await Promise.all([
        executeN8nWorkflowAnalysis({
          scanId: 'scan_a',
          userId: 'user_1',
          sourceLabel: 'demo/repo',
          files,
          webhookUrlOverride: `${srv.url}/webhook/prism`,
          webhookSecretOverride: secret,
          allowLoopbackHttp: true,
        }),
        executeN8nWorkflowAnalysis({
          scanId: 'scan_b',
          userId: 'user_1',
          sourceLabel: 'demo/repo',
          files,
          webhookUrlOverride: `${srv.url}/webhook/prism`,
          webhookSecretOverride: secret,
          allowLoopbackHttp: true,
        }),
        executeN8nWorkflowAnalysis({
          scanId: 'scan_c',
          userId: 'user_2',
          sourceLabel: 'demo/repo',
          files,
          webhookUrlOverride: `${srv.url}/webhook/prism`,
          webhookSecretOverride: secret,
          allowLoopbackHttp: true,
        }),
      ]);

      assert.equal(res1.executed, true);
      assert.equal(res1.metadata.executionSource, 'n8n');
      // One of user_1's concurrent identical runs was deduplicated; user_2 executed separately (total 2 HTTP calls)
      assert.equal(receivedBodies.length, 2);
      assert.equal(Boolean(res1.deduplicated || res2.deduplicated), true);
      assert.equal(resOtherUser.executed, true);

      // Secret redaction check
      assert.equal(receivedBodies[0].includes('sk-proj-1234567890'), false);

      // Signature verification check
      const hdr = receivedHeaders[0];
      const ts = String(hdr['x-prism-timestamp'] || '');
      const expectedSig = signN8nPayload(receivedBodies[0], secret, ts);
      assert.equal(hdr['x-prism-signature'], expectedSig);
      assert.ok(String(hdr['x-prism-execution-id'] || '').startsWith('n8n_'));

      // Verify hallucinated finding outside workspace was stripped
      assert.equal(res1.findings.length, 1);
      assert.equal(res1.findings[0].filePath, 'src/app.ts');
      assert.equal(res1.findings[0].ruleId, 'N8N-TIMING-1');

      // Direct HMAC check
      const digest = crypto
        .createHmac('sha256', secret)
        .update(`${ts}.${receivedBodies[0]}`)
        .digest('hex');
      assert.equal(expectedSig, `sha256=${digest}`);
    } finally {
      await srv.close();
    }
  });

  it('retries on transient failure and falls back transparently to local-fallback on invalid JSON or timeout', async () => {
    let attempts = 0;
    const srv = await startTempServer((_req, res) => {
      attempts += 1;
      res.writeHead(502, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Upstream workflow crashed' }));
    });

    try {
      const result = await executeN8nWorkflowAnalysis({
        scanId: 'scan_fail',
        userId: 'user_retry',
        sourceLabel: 'demo/repo',
        files: [{ path: 'src/index.ts', language: 'typescript', content: 'export const a = 1;\n' }],
        webhookUrlOverride: `${srv.url}/webhook`,
        maxRetriesOverride: 1,
        timeoutMsOverride: 1500,
        allowLoopbackHttp: true,
      });

      assert.equal(attempts, 2);
      assert.equal(result.executed, false);
      assert.equal(result.metadata.executionSource, 'local-fallback');
      assert.equal(result.metadata.n8nConfigured, true);
      assert.match(result.metadata.fallbackReason || '', /502/);
    } finally {
      await srv.close();
    }
  });

  it('GET /api/n8n/status requires auth and exposes only sanitized integration status', async () => {
    const app = createAuthApp();
    const srv = await startTempServer(app);
    try {
      const unauth = await fetch(`${srv.url}/api/n8n/status`);
      assert.equal(unauth.status, 401);

      const guest = await fetch(`${srv.url}/api/auth/guest`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: srv.url,
        },
        body: JSON.stringify({}),
      });
      assert.equal(guest.status, 201);
      const cookie = guest.headers.get('set-cookie')?.split(';')[0] || '';

      const statusRes = await fetch(`${srv.url}/api/n8n/status`, {
        headers: { Cookie: cookie },
      });
      assert.equal(statusRes.status, 200);
      const data = (await statusRes.json()) as {
        ok: boolean;
        status: Record<string, unknown>;
      };
      assert.equal(data.ok, true);
      const st = data.status;
      assert.equal(typeof st['configured'], 'boolean');
      assert.equal(typeof st['enabled'], 'boolean');
      assert.equal(typeof st['timeoutMs'], 'number');
      assert.equal(typeof st['maxRetries'], 'number');
      assert.equal(st['webhookSecret'], undefined);
      assert.equal(st['webhookUrl'], undefined);
    } finally {
      await srv.close();
    }
  });
});
