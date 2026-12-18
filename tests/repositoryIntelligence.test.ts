import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import {
  analyzeRepositoryDirectory,
  analyzeWorkspaceFiles,
  detectLanguage,
  normalizePosixPath,
} from '../server/intelligence/index.ts';
import { createAuthApp } from '../server/createAuthApp.ts';

const tempRoots: string[] = [];

async function makeTempRepo(structure: Record<string, string | Buffer>): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'prism-intel-test-'));
  tempRoots.push(dir);
  for (const [relPath, body] of Object.entries(structure)) {
    const abs = path.join(dir, relPath);
    await fs.mkdir(path.dirname(abs), { recursive: true });
    await fs.writeFile(abs, body);
  }
  return dir;
}

after(async () => {
  await Promise.all(
    tempRoots.map((d) => fs.rm(d, { recursive: true, force: true }).catch(() => {})),
  );
});

describe('Phase 1 — Self-Developed Repository Intelligence Engine', () => {
  it('1-6. Recursively scans nested directories, excludes ignored dirs, binary files, and oversized files', async () => {
    const root = await makeTempRepo({
      'package.json': JSON.stringify(
        {
          name: 'fixture-repo',
          dependencies: { express: '^4.21.2' },
          devDependencies: { typescript: '^5.7.0' },
        },
        null,
        2,
      ),
      'src/core/math.ts': 'export function add(a: number, b: number): number { return a + b; }\n',
      'src/ui/Button.tsx': 'export const Button = ({ label }: { label: string }) => <button>{label}</button>;\n',
      'src/legacy/helper.js': 'const fs = require("node:fs");\nmodule.exports = { read: (p) => fs.existsSync(p) };\n',
      'scripts/worker.py': 'def run_job(x):\n    return x * 2\n',
      'scripts/cli': '#!/usr/bin/env python3\nprint("hello")\n',
      'native/engine.rs': 'fn main() { println!("hi"); }\n',
      'assets/logo.png': Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]),
      'assets/data.bin': Buffer.from([0x41, 0x00, 0x42, 0x00, 0x43]),
      'src/huge.ts': 'export const x = "' + 'a'.repeat(4096) + '";\n',
      'node_modules/pkg/index.js': 'export const ignored = true;\n',
      '.git/config': '[core]\nrepositoryformatversion = 0\n',
      'dist/bundle.min.js': 'console.log(1);\n',
    });

    const result = await analyzeRepositoryDirectory(root, {
      rootLabel: 'fixture-repo',
      maxFileBytes: 2048,
    });

    assert.equal(result.schemaVersion, '1.0.0');
    assert.equal(result.repository.mode, 'directory');

    const activePaths = result.files.filter((f) => !f.skipped).map((f) => f.path);
    assert.ok(activePaths.includes('package.json'));
    assert.ok(activePaths.includes('src/core/math.ts'));
    assert.ok(activePaths.includes('src/ui/Button.tsx'));
    assert.ok(activePaths.includes('src/legacy/helper.js'));
    assert.ok(activePaths.includes('scripts/cli'));
    assert.equal(
      result.files.some((f) => f.path.includes('node_modules') || f.path.includes('.git') || f.path.includes('dist/')),
      false,
      'Ignored directories/bundles must be excluded',
    );

    assert.ok(result.metrics.ignoredFiles >= 3);
    assert.equal(result.metrics.binaryFilesSkipped, 2);
    assert.equal(result.metrics.oversizedFilesSkipped, 1);

    const shebangEntry = result.files.find((f) => f.path === 'scripts/cli');
    assert.equal(shebangEntry?.language, 'python');
    assert.equal(shebangEntry?.detectionReason, 'content_indicator');
    assert.equal(shebangEntry?.languageStatus, 'partially_supported');

    const rustEntry = result.files.find((f) => f.path === 'native/engine.rs');
    assert.equal(rustEntry?.language, 'rust');
    assert.equal(rustEntry?.languageStatus, 'unsupported');
    assert.ok(result.unsupportedFiles.some((u) => u.path === 'native/engine.rs' && u.status === 'unsupported'));
  });

  it('7-13. Parses TS/JS ASTs, classes, methods, functions, imports, symbol index, and cross-file dependency graph', () => {
    const res = analyzeWorkspaceFiles([
      {
        path: 'package.json',
        content: JSON.stringify({
          name: 'app',
          dependencies: { express: '^4.21.2', '@acme/sdk': '1.2.0' },
        }),
      },
      {
        path: 'requirements.txt',
        content: 'flask==3.0.0\n# comment\nrequests>=2.32.0\n',
      },
      {
        path: 'src/utils/format.ts',
        content: [
          'export const PREFIX: string = "PRISM";',
          'export function formatTitle(raw: string, upper = false): string {',
          '  return upper ? raw.toUpperCase() : raw.trim();',
          '}',
          'export class AuditLogger extends Error {',
          '  private level: string;',
          '  constructor(msg: string) {',
          '    super(msg);',
          '    this.level = "info";',
          '  }',
          '  async emitEvent(code: number): Promise<void> {',
          '    formatTitle(String(code), true);',
          '  }',
          '}',
        ].join('\n'),
      },
      {
        path: 'src/routes/handler.ts',
        content: [
          'import express from "express";',
          'import { formatTitle, AuditLogger } from "../utils/format";',
          'import { missingFn } from "../does_not_exist";',
          'export const handleRequest = async (name: string): Promise<string> => {',
          '  const logger = new AuditLogger("ok");',
          '  void logger;',
          '  void express;',
          '  void missingFn;',
          '  return formatTitle(name);',
          '};',
        ].join('\n'),
      },
      {
        path: 'src/index.js',
        content: [
          'const handlerMod = require("./routes/handler");',
          'export function bootApp() { return handlerMod; }',
        ].join('\n'),
      },
    ]);

    assert.equal(res.metrics.failedFiles, 0);
    // package.json (json-parser), requirements.txt (manifest-parser), format.ts, handler.ts, index.js => 5 parsed!
    assert.equal(res.metrics.parsedFiles, 5);
    assert.equal(res.metrics.totalExternalDependencies, 4); // express, @acme/sdk, flask, requests

    const formatParsed = res.parsedFiles.find((p) => p.filePath === 'src/utils/format.ts')!;
    assert.equal(formatParsed.status, 'supported');
    assert.equal(formatParsed.functions[0].name, 'formatTitle');
    assert.equal(formatParsed.functions[0].returnType, 'string');
    assert.equal(formatParsed.functions[0].parameters.length, 2);
    assert.equal(formatParsed.functions[0].parameters[0].typeAnnotation, 'string');
    assert.equal(formatParsed.classes[0].name, 'AuditLogger');
    assert.equal(formatParsed.classes[0].superClass, 'Error');
    assert.equal(formatParsed.methods.length, 2);
    assert.equal(formatParsed.methods[1].isAsync, true);
    assert.equal(formatParsed.methods[1].returnType, 'Promise<void>');

    // Graph resolution: internal vs external vs unresolved (never guesses)
    const internalEdge = res.importGraph.edges.find(
      (e) => e.sourceFile === 'src/routes/handler.ts' && e.importedModule === '../utils/format',
    );
    assert.equal(internalEdge?.resolutionStatus, 'resolved_internal');
    assert.equal(internalEdge?.resolvedInternalFile, 'src/utils/format.ts');

    const cjsEdge = res.importGraph.edges.find(
      (e) => e.sourceFile === 'src/index.js' && e.importedModule === './routes/handler',
    );
    assert.equal(cjsEdge?.relationship, 'commonjs_require');
    assert.equal(cjsEdge?.resolvedInternalFile, 'src/routes/handler.ts');

    const extEdge = res.importGraph.edges.find(
      (e) => e.sourceFile === 'src/routes/handler.ts' && e.importedModule === 'express',
    );
    assert.equal(extEdge?.resolutionStatus, 'external_package');
    assert.equal(extEdge?.externalPackage, 'express');

    const missingEdge = res.importGraph.edges.find(
      (e) => e.sourceFile === 'src/routes/handler.ts' && e.importedModule === '../does_not_exist',
    );
    assert.equal(missingEdge?.resolutionStatus, 'unresolved');
    assert.equal(missingEdge?.resolvedInternalFile, null);

    // Cross-file symbol reference tracking
    const formatTitleId = res.symbolIndex.byName['formatTitle'][0];
    const formatTitleSym = res.symbolIndex.byId[formatTitleId];
    assert.equal(formatTitleSym.exportStatus, 'named_export');
    assert.ok(
      formatTitleSym.references.some(
        (r) => r.filePath === 'src/routes/handler.ts' && r.kind === 'import',
      ),
    );
    assert.ok(
      formatTitleSym.references.some(
        (r) =>
          r.filePath === 'src/routes/handler.ts' &&
          r.kind === 'call' &&
          r.callerSymbol === 'handleRequest',
      ),
    );
    assert.ok(res.metrics.totalCrossFileReferences >= 2);
  });

  it('14-18. Handles invalid syntax, unsupported languages, empty repos, and malformed/unreadable inputs safely', async () => {
    // Empty repository
    const emptyDir = await makeTempRepo({});
    const emptyRes = await analyzeRepositoryDirectory(emptyDir);
    assert.equal(emptyRes.metrics.totalFilesScanned, 0);
    assert.equal(emptyRes.metrics.totalSymbols, 0);
    assert.equal(emptyRes.parsingErrors.length, 0);

    // Unreadable / non-existent root
    const missingRes = await analyzeRepositoryDirectory(path.join(emptyDir, 'missing_subdir'));
    assert.equal(missingRes.metrics.unreadableFiles, 1);
    assert.ok(missingRes.repository.warnings.length > 0);

    // Invalid TS/JSON syntax + unsupported language + malformed payload
    const badRes = analyzeWorkspaceFiles([
      { path: 'src/broken.ts', content: 'export function broken( { return ;;; }\n' },
      { path: 'package.json', content: '{ "name": "bad", ' },
      { path: 'main.go', content: 'package main\nfunc main() {}\n' },
      { path: 'src/malformed.ts', content: null as unknown as string },
    ]);

    assert.equal(badRes.metrics.failedFiles, 2);
    assert.equal(badRes.parsingErrors.length >= 2, true);
    const brokenEntry = badRes.files.find((f) => f.path === 'src/broken.ts');
    assert.equal(brokenEntry?.languageStatus, 'parse_failed');
    const badPkgEntry = badRes.files.find((f) => f.path === 'package.json');
    assert.equal(badPkgEntry?.languageStatus, 'parse_failed');
    assert.equal(badRes.metrics.unsupportedFiles, 1);
    assert.equal(badRes.metrics.unreadableFiles, 1);
  });

  it('19-20. Blocks path traversal & produces 100% deterministic output across repeated scans', async () => {
    assert.equal(normalizePosixPath('../etc/passwd'), null);
    assert.equal(normalizePosixPath('C:\\Windows\\system32\\cmd.exe'), null);
    assert.equal(normalizePosixPath('src/../../secret.ts'), null);
    assert.equal(normalizePosixPath('./src/app.ts'), 'src/app.ts');

    const root = await makeTempRepo({
      'src/a.ts': 'import { b } from "./b";\nexport function a() { return b(); }\n',
      'src/b.ts': 'export const b = (): number => 42;\n',
    });

    // External traversal target outside root
    const outsideDir = await makeTempRepo({ 'secret.ts': 'export const SECRET = "leak";\n' });
    const symlinkTarget = path.join(root, 'src/escape_link.ts');
    try {
      await fs.symlink(path.join(outsideDir, 'secret.ts'), symlinkTarget);
    } catch {
      // Windows non-elevated accounts may disallow file symlinks; path normalization checks still cover traversal
    }

    const memoryTraversal = analyzeWorkspaceFiles([
      { path: '../../outside.ts', content: 'export const hack = 1;' },
      { path: 'src/a.ts', content: 'import { b } from "./b";\nexport function a() { return b(); }\n' },
      { path: 'src/b.ts', content: 'export const b = (): number => 42;\n' },
    ]);
    assert.equal(
      memoryTraversal.files.some((f) => f.path.includes('outside.ts')),
      false,
    );

    const run1 = await analyzeRepositoryDirectory(root, { rootLabel: 'det-check' });
    const run2 = await analyzeRepositoryDirectory(root, { rootLabel: 'det-check' });
    const stripTiming = (r: typeof run1) => ({
      ...r,
      metrics: { ...r.metrics, scanDurationMs: 0 },
    });
    assert.deepEqual(stripTiming(run1), stripTiming(run2));
    assert.equal(
      run1.files.some((f) => f.path.includes('escape_link.ts')),
      false,
      'Symlink escaping repository root must not be included',
    );
  });

  it('21. Exposes authenticated POST /api/code/intelligence backend endpoint cleanly', async () => {
    const app = createAuthApp();
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      // Rejects unauthenticated callers
      const unauth = await fetch(`${baseUrl}/api/code/intelligence`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: baseUrl },
        body: JSON.stringify({ files: [{ path: 'src/a.ts', content: 'export const a = 1;' }] }),
      });
      assert.equal(unauth.status, 401);

      // Issue guest cookie
      const guestRes = await fetch(`${baseUrl}/api/auth/guest`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: baseUrl },
        body: JSON.stringify({}),
      });
      assert.equal(guestRes.ok, true);
      const cookie = (guestRes.headers.get('set-cookie') || '').split(';')[0];

      const intelRes = await fetch(`${baseUrl}/api/code/intelligence`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: baseUrl,
          Cookie: cookie,
        },
        body: JSON.stringify({
          rootLabel: 'api-test-repo',
          files: [
            { path: 'src/mod.ts', content: 'export function greet(name: string): string { return name; }' },
            { path: 'src/app.ts', content: 'import { greet } from "./mod";\nexport const out = greet("hi");' },
          ],
        }),
      });
      assert.equal(intelRes.status, 200);
      const payload = (await intelRes.json()) as {
        ok: boolean;
        intelligence: {
          metrics: { parsedFiles: number; totalSymbols: number; totalInternalEdges: number };
        };
      };
      assert.equal(payload.ok, true);
      assert.equal(payload.intelligence.metrics.parsedFiles, 2);
      assert.ok(payload.intelligence.metrics.totalSymbols >= 2);
      assert.equal(payload.intelligence.metrics.totalInternalEdges, 1);

      // Language detection direct helper sanity check
      const tsInfo = detectLanguage('a/b/c.tsx');
      assert.equal(tsInfo.language, 'tsx');
      assert.equal(tsInfo.supportStatus, 'supported');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
