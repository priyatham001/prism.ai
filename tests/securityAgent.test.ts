import assert from 'node:assert/strict';
import http from 'node:http';
import { describe, it } from 'node:test';
import { analyzeSecurity } from '../server/agents/security/index.ts';
import { createAuthApp } from '../server/createAuthApp.ts';

describe('Phase 2 — Self-Developed Deterministic Security Agent', () => {
  it('1-2 & 21. Detects real hardcoded secrets, ignores placeholders, and redacts matched secrets in output', async () => {
    const fakeToken = ['sk-', 'live_9876543210abcdefghijklmnop'].join('');
    const fakePass = ['Pr0d', 'DatabasePass!2026'].join('_');

    const { security } = await analyzeSecurity({
      rootLabel: 'secrets-fixture',
      files: [
        {
          path: 'src/config.ts',
          content: [
            `export const STRIPE_KEY = "${fakeToken}";`,
            `export const DB_PASSWORD = "${fakePass}";`,
            'export const EXAMPLE_KEY = "your_api_key_here";',
            'export const PLACEHOLDER_PWD = "changeme";',
            'export const UI_LABEL = "Please enter your password";',
          ].join('\n'),
        },
        {
          path: 'docs/README.md',
          content: `Example key in docs: \`${fakeToken}\`\n`,
        },
      ],
    });

    assert.equal(security.externalLlmUsed, false);
    const tokenFinding = security.findings.find((f) => f.ruleId === 'SEC-SECRET-001');
    const passFinding = security.findings.find((f) => f.ruleId === 'SEC-SECRET-002');
    assert.ok(tokenFinding, 'Expected SEC-SECRET-001 for real provider key');
    assert.ok(passFinding, 'Expected SEC-SECRET-002 for hardcoded DB_PASSWORD');

    // Placeholders & docs excluded
    assert.equal(
      security.findings.some((f) => f.startLine === 3 || f.startLine === 4 || f.startLine === 5),
      false,
      'Placeholders and UI labels must not be flagged as secrets',
    );
    assert.equal(
      security.findings.some((f) => f.filePath === 'docs/README.md'),
      false,
      'Documentation files excluded by default',
    );

    // Raw secrets MUST NOT appear anywhere in serialized output
    const serialized = JSON.stringify(security);
    assert.equal(serialized.includes(fakeToken), false, 'Raw provider token must be redacted');
    assert.equal(serialized.includes(fakePass), false, 'Raw password literal must be redacted');
    assert.ok(tokenFinding.evidence.includes('REDACTED'));
  });

  it('3-4 & 14. Detects SQL injection via AST taint flow while allowing parameterized queries and sanitized integers', async () => {
    const { security } = await analyzeSecurity({
      rootLabel: 'sqli-fixture',
      files: [
        {
          path: 'src/usersRepo.ts',
          content: [
            'export async function vulnerableConcat(db: any, req: any) {',
            '  const name = req.query.name;',
            '  const q = "SELECT * FROM users WHERE name = \'" + name + "\'";',
            '  return db.execute(q);',
            '}',
            'export async function safeParameterized(db: any, req: any) {',
            '  const id = req.query.id;',
            '  return db.execute("SELECT * FROM users WHERE id = ?", [id]);',
            '}',
            'export async function safeSanitizedNumeric(db: any, req: any) {',
            '  const numericId = Number(req.query.id);',
            '  return db.execute(`SELECT * FROM users WHERE id = ${numericId}`);',
            '}',
          ].join('\n'),
        },
      ],
    });

    const sqliFindings = security.findings.filter((f) => f.category === 'sql_injection');
    assert.equal(sqliFindings.length, 1, `Expected only vulnerableConcat flagged, got ${sqliFindings.length}`);
    assert.equal(sqliFindings[0].ruleId, 'SEC-SQLI-001');
    assert.equal(sqliFindings[0].startLine, 4);
    assert.equal(sqliFindings[0].sourceSinkTrace?.status, 'confirmed_flow');
    assert.equal(sqliFindings[0].sourceSinkTrace?.source.expression, 'req.query.name');
  });

  it('5-6. Detects XSS via innerHTML and dangerouslySetInnerHTML while allowing safe JSX text and DOMPurify', async () => {
    const { security } = await analyzeSecurity({
      rootLabel: 'xss-fixture',
      files: [
        {
          path: 'src/View.tsx',
          content: [
            'export function renderUnsafeDom(el: HTMLElement, req: any) {',
            '  const bio = req.body.bio;',
            '  el.innerHTML = bio;',
            '}',
            'export function UnsafeReact({ html }: { html: string }) {',
            '  return <div dangerouslySetInnerHTML={{ __html: html }} />;',
            '}',
            'export function SafeReact({ name, html }: { name: string; html: string }) {',
            '  const clean = DOMPurify.sanitize(html);',
            '  return <div><span>{name}</span><div dangerouslySetInnerHTML={{ __html: clean }} /></div>;',
            '}',
          ].join('\n'),
        },
      ],
    });

    const xssFindings = security.findings.filter((f) => f.category === 'xss');
    assert.equal(xssFindings.length, 2);
    assert.ok(xssFindings.some((f) => f.startLine === 3 && f.sourceSinkTrace?.status === 'confirmed_flow'));
    assert.ok(xssFindings.some((f) => f.startLine === 6));
  });

  it('7-8. Detects command injection while ignoring safe argument-array execFile/spawn', async () => {
    const { security } = await analyzeSecurity({
      rootLabel: 'cmd-fixture',
      files: [
        {
          path: 'src/runner.ts',
          content: [
            'import { exec, execFile, spawn } from "node:child_process";',
            'export function unsafePing(req: any) {',
            '  const host = req.query.host;',
            '  return exec(`ping -c 1 ${host}`);',
            '}',
            'export function unsafeSpawnShell(req: any) {',
            '  return spawn(req.query.cmd, [], { shell: true });',
            '}',
            'export function safeExecFile(req: any) {',
            '  const host = req.query.host;',
            '  return execFile("ping", ["-c", "1", host]);',
            '}',
          ].join('\n'),
        },
      ],
    });

    const cmdFindings = security.findings.filter((f) => f.category === 'command_injection');
    assert.equal(cmdFindings.length, 2);
    assert.ok(cmdFindings.some((f) => f.startLine === 4));
    assert.ok(cmdFindings.some((f) => f.startLine === 7));
  });

  it('9-10. Detects unvalidated path traversal while allowing containment-checked or basename paths', async () => {
    const { security } = await analyzeSecurity({
      rootLabel: 'path-fixture',
      files: [
        {
          path: 'src/files.ts',
          content: [
            'import fs from "node:fs";',
            'import path from "node:path";',
            'const ROOT = "/srv/uploads";',
            'export function unsafeDownload(req: any) {',
            '  const target = path.join(ROOT, req.query.file);',
            '  return fs.readFileSync(target, "utf8");',
            '}',
            'export function safeContainmentDownload(req: any) {',
            '  const candidate = path.resolve(ROOT, String(req.query.file || ""));',
            '  if (!candidate.startsWith(ROOT + path.sep)) throw new Error("Forbidden");',
            '  return fs.readFileSync(candidate, "utf8");',
            '}',
            'export function safeBasenameDownload(req: any) {',
            '  const file = path.basename(req.query.file);',
            '  return fs.readFileSync(path.join(ROOT, file), "utf8");',
            '}',
          ].join('\n'),
        },
      ],
    });

    const pathFindings = security.findings.filter((f) => f.category === 'path_traversal');
    assert.equal(pathFindings.length, 1);
    assert.equal(pathFindings[0].startLine, 6);
    assert.equal(pathFindings[0].sourceSinkTrace?.status, 'confirmed_flow');
  });

  it('11-12. Detects unsafe deserialization, weak crypto, insecure TLS, eval, insecure upload, and missing auth', async () => {
    const { security } = await analyzeSecurity({
      rootLabel: 'extra-rules-fixture',
      files: [
        {
          path: 'src/misc.ts',
          content: [
            'import crypto from "node:crypto";',
            'import multer from "multer";',
            'export function weakCrypto(password: string) {',
            '  const md5 = crypto.createHash("md5").update(password).digest("hex");',
            '  const cipher = crypto.createCipheriv("aes-128-ecb", Buffer.alloc(16), "static_iv_123456");',
            '  const csrfToken = Math.random().toString(36);',
            '  return { md5, cipher, csrfToken };',
            '}',
            'export const insecureTlsAgent = { rejectUnauthorized: false };',
            'export function dynamicEval(expr: string) { return eval(expr); }',
            'export function parseYaml(raw: string, yaml: any) { return yaml.load(raw); }',
            'export const openUpload = multer({ dest: "/tmp/uploads" });',
            'export function registerAdminRoute(app: any, db: any) {',
            '  app.post("/api/admin/delete-user", async (req: any, res: any) => {',
            '    await db.execute("DELETE FROM users WHERE id = ?", [req.body.id]);',
            '    res.json({ ok: true });',
            '  });',
            '}',
          ].join('\n'),
        },
        {
          path: 'app/worker.py',
          content: [
            'import pickle',
            'def load_blob(data):',
            '    return pickle.loads(data)',
          ].join('\n'),
        },
      ],
    });

    const ruleSet = new Set(security.findings.map((f) => f.ruleId));
    assert.ok(ruleSet.has('SEC-CRYPTO-001'));
    assert.ok(ruleSet.has('SEC-TLS-001'));
    assert.ok(ruleSet.has('SEC-EXEC-001'));
    assert.ok(ruleSet.has('SEC-DESER-001'));
    assert.ok(ruleSet.has('SEC-UPLOAD-001'));
    assert.ok(ruleSet.has('SEC-AUTH-001'));
  });

  it('13 & 15. Traces cross-file taint flow through Phase 1 ImportGraph and reports unresolved calls honestly', async () => {
    const { security } = await analyzeSecurity({
      rootLabel: 'cross-file-fixture',
      files: [
        {
          path: 'src/db/queries.ts',
          content: [
            'export function findUserById(db: any, userId: string) {',
            '  return db.execute(`SELECT * FROM users WHERE id = ${userId}`);',
            '}',
          ].join('\n'),
        },
        {
          path: 'src/routes/userRoute.ts',
          content: [
            'import { findUserById } from "../db/queries";',
            'import { unknownHelper } from "external-unparsed-pkg";',
            'export function getUserHandler(req: any, db: any) {',
            '  const id = req.query.id;',
            '  unknownHelper(id);',
            '  return findUserById(db, id);',
            '}',
          ].join('\n'),
        },
      ],
    });

    const crossFileFinding = security.findings.find(
      (f) =>
        f.ruleId === 'SEC-SQLI-001' &&
        f.filePath === 'src/db/queries.ts' &&
        f.sourceSinkTrace?.crossFile === true,
    );
    assert.ok(crossFileFinding, 'Expected confirmed cross-file SQLi taint flow');
    assert.equal(crossFileFinding.sourceSinkTrace?.status, 'confirmed_flow');
    assert.equal(crossFileFinding.sourceSinkTrace?.source.filePath, 'src/routes/userRoute.ts');
    assert.equal(crossFileFinding.sourceSinkTrace?.sink.filePath, 'src/db/queries.ts');
    assert.ok(
      security.unresolvedFlows.some(
        (u) => u.status === 'unresolved_flow' && u.sink.symbol === 'unknownHelper',
      ),
      'Unresolved external calls carrying tainted args must be reported transparently',
    );
  });

  it('16-20. Handles malformed files, empty repos, multiple findings, deduplication, cancellation, and deterministic runs', async () => {
    // Empty repository
    const { security: emptySec } = await analyzeSecurity({ files: [] });
    assert.equal(emptySec.status, 'completed');
    assert.equal(emptySec.findings.length, 0);

    // Malformed syntax handled gracefully alongside multi-finding file
    const fixtureFiles = [
      { path: 'src/broken.ts', content: 'export function broken( { eval(x); ' },
      {
        path: 'src/multi.ts',
        content: [
          'export function multi(db: any, req: any, expr: string) {',
          '  const id = req.query.id;',
          '  eval(expr);',
          '  return db.execute(`SELECT * FROM items WHERE id = ${id}`);',
          '}',
        ].join('\n'),
      },
    ];

    const run1 = await analyzeSecurity({ files: fixtureFiles, rootLabel: 'multi-check' });
    const run2 = await analyzeSecurity({ files: fixtureFiles, rootLabel: 'multi-check' });

    assert.equal(run1.security.status, 'partial');
    assert.ok(run1.security.findings.length >= 2);
    // Duplicate suppression: line 4 must not appear twice for SEC-SQLI-001 + SEC-SQLI-002
    const line4Sqli = run1.security.findings.filter(
      (f) => f.filePath === 'src/multi.ts' && f.startLine === 4 && f.category === 'sql_injection',
    );
    assert.equal(line4Sqli.length, 1);

    // Deterministic output across repeated executions (excluding durationMs)
    assert.deepEqual(
      { ...run1.security, metrics: { ...run1.security.metrics, durationMs: 0 } },
      { ...run2.security, metrics: { ...run2.security.metrics, durationMs: 0 } },
    );

    // Cooperative cancellation
    const controller = new AbortController();
    controller.abort();
    const cancelled = await analyzeSecurity({ files: fixtureFiles, signal: controller.signal });
    assert.equal(cancelled.security.status, 'cancelled');
    assert.equal(cancelled.security.findings.length, 0);
  });

  it('22. Exposes authenticated POST /api/code/security/analyze Express endpoint', async () => {
    const app = createAuthApp();
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      const unauth = await fetch(`${baseUrl}/api/code/security/analyze`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: baseUrl },
        body: JSON.stringify({ files: [{ path: 'src/a.ts', content: 'eval(x);' }] }),
      });
      assert.equal(unauth.status, 401);

      const guestRes = await fetch(`${baseUrl}/api/auth/guest`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: baseUrl },
        body: JSON.stringify({}),
      });
      assert.equal(guestRes.ok, true);
      const cookie = (guestRes.headers.get('set-cookie') || '').split(';')[0];

      const secRes = await fetch(`${baseUrl}/api/code/security/analyze`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: baseUrl,
          Cookie: cookie,
        },
        body: JSON.stringify({
          rootLabel: 'api-sec-test',
          files: [
            {
              path: 'src/api.ts',
              content: 'export function run(req: any, db: any) { return db.execute(`SELECT * FROM t WHERE id = ${req.query.id}`); }',
            },
          ],
        }),
      });
      assert.equal(secRes.status, 200);
      const body = (await secRes.json()) as {
        ok: boolean;
        security: {
          externalLlmUsed: boolean;
          agentId: string;
          findings: Array<{ ruleId: string; category: string }>;
        };
      };
      assert.equal(body.ok, true);
      assert.equal(body.security.agentId, 'security');
      assert.equal(body.security.externalLlmUsed, false);
      assert.ok(body.security.findings.some((f) => f.ruleId === 'SEC-SQLI-001'));
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
