import assert from 'node:assert/strict';
import http from 'node:http';
import { describe, it } from 'node:test';
import { strToU8, zipSync } from 'fflate';
import {
  extractFilesFromZipDetailed,
  readUploadedSourceFilesDetailed,
  type UploadedFileEntry,
} from '../src/modules/studio/ImportModals';
import { createAuthApp } from '../server/createAuthApp';
import { analyzeWorkspaceFiles } from '../server/intelligence/index';
import { analyzeWithDeterministicCoordinator } from '../server/agents/coordinator/index';

function makeZipFile(entries: Record<string, string | Uint8Array>, fileName = 'project.zip'): File {
  const mapped: Record<string, Uint8Array> = {};
  for (const [k, v] of Object.entries(entries)) {
    mapped[k] = typeof v === 'string' ? strToU8(v) : v;
  }
  const zipped = zipSync(mapped, { level: 6 });
  return new File([new Uint8Array(zipped)], fileName, { type: 'application/zip' });
}

describe('Large ZIP & Folder Import System (Removes 15 MB Restriction + Security Guards)', () => {
  it('1 & 2. Extracts small ZIP and nested folder structure preserving relative paths', async () => {
    const zipFile = makeZipFile({
      'app/src/index.ts': 'export const ok = 1;\n',
      'app/src/services/auth/login.ts': 'export function login() { return true; }\n',
      'app/package.json': '{"name":"nested-app"}',
    });

    const report = await extractFilesFromZipDetailed(zipFile);
    assert.equal(report.files.length, 3);
    assert.ok(report.files.some((f) => f.path === 'app/src/services/auth/login.ts'));
    assert.equal(report.detectedLanguages?.typescript, 2);
  });

  it('3. Extracts >15 MB decompressed ZIP payload cleanly without triggering old 15 MB restriction', async () => {
    // Construct ~18 MB of clean compressible TypeScript modules (> old 15 MB decompressed cap)
    const bigModuleBody =
      '// Repeated module block for 18 MB decompression test\n' +
      'export const itemValue = "sample_payload_chunk_0123456789abcdef";\n'.repeat(8500);
    const entries: Record<string, string> = {};
    for (let i = 0; i < 36; i += 1) {
      entries[`large-repo/src/module_${i}.ts`] = bigModuleBody;
    }
    const zipFile = makeZipFile(entries, 'prism-18mb-decompressed.zip');
    assert.ok(zipFile.size < 2_000_000, 'Fixture compressed ZIP should stay compact');

    let lastProgress = 0;
    const report = await extractFilesFromZipDetailed(zipFile, {
      onProgress: (info) => {
        lastProgress = info.extractedBytes;
      },
    });
    assert.equal(report.files.length, 36);
    assert.ok(
      (report.totalExtractedBytes || 0) > 15 * 1024 * 1024,
      `Expected >15 MB decompressed, got ${report.totalExtractedBytes}`,
    );
    assert.ok(lastProgress > 15 * 1024 * 1024);
  });

  it('4 & 5. Supports folder upload preserving nested paths and >60 (220+) files', async () => {
    const entries: UploadedFileEntry[] = [];
    for (let i = 0; i < 220; i += 1) {
      const rel = `my-repo/packages/pkg-${i % 10}/src/file_${i}.ts`;
      const f = new File([`export const id_${i} = ${i};\n`], `file_${i}.ts`, { type: 'text/plain' });
      entries.push({ file: f, relativePath: rel });
    }
    const report = await readUploadedSourceFilesDetailed(entries);
    assert.equal(report.files.length, 220, 'Must exceed legacy 60-file cap and preserve all 220 files');
    assert.ok(report.files.some((f) => f.path === 'my-repo/packages/pkg-3/src/file_13.ts'));
  });

  it('6 & 7. Rejects empty ZIP and corrupted ZIP archives with descriptive errors', async () => {
    const emptyZip = new File([new Uint8Array(0)], 'empty.zip', { type: 'application/zip' });
    await assert.rejects(() => extractFilesFromZipDetailed(emptyZip), /empty/i);

    const centralEmpty = makeZipFile({}, 'no-files.zip');
    await assert.rejects(() => extractFilesFromZipDetailed(centralEmpty), /no files|empty/i);

    const corrupt = new File([strToU8('NOT_A_VALID_ZIP_HEADER_CORRUPTED')], 'broken.zip', {
      type: 'application/zip',
    });
    await assert.rejects(() => extractFilesFromZipDetailed(corrupt), /not a valid|corrupted|invalid/i);
  });

  it('8, 9 & 10. Blocks path traversal entries, enforces max nesting depth, and skips duplicate paths', async () => {
    const mixedZip = makeZipFile({
      '../../etc/passwd': 'root:x:0:0',
      '/abs/path/secret.ts': 'export const bad = 1;',
      'C:\\windows\\system32\\bad.ts': 'export const badWin = 1;',
      'a/b/c/d/e/f/g/h/i/j/deep.ts': 'export const tooDeep = 1;',
      'src/valid.ts': 'export const clean = 1;',
      'src/VALID.ts': 'export const duplicateCase = 2;',
    });

    const report = await extractFilesFromZipDetailed(mixedZip, {
      limits: { maxFolderDepth: 6 },
    });
    assert.equal(report.files.length, 1);
    assert.equal(report.files[0].path, 'src/valid.ts');
    assert.ok(report.skipped.some((s) => s.reason === 'traversal'));
    assert.ok(report.skipped.some((s) => s.reason === 'depth_exceeded'));
    assert.ok(report.skipped.some((s) => s.reason === 'duplicate'));
  });

  it('11 & 12. Supports cancellation via AbortSignal and enforces configurable decompressed / ratio bomb guard', async () => {
    const ctrl = new AbortController();
    ctrl.abort();
    const z = makeZipFile({ 'src/a.ts': 'export const a = 1;' });
    await assert.rejects(() => extractFilesFromZipDetailed(z, { signal: ctrl.signal }), (err: Error) => err.name === 'AbortError');

    const overLimitZip = makeZipFile({
      'src/big1.ts': 'export const a = "' + 'x'.repeat(250_000) + '";\n',
      'src/big2.ts': 'export const b = "' + 'y'.repeat(250_000) + '";\n',
    });
    await assert.rejects(
      () => extractFilesFromZipDetailed(overLimitZip, { limits: { maxDecompressedBytes: 300_000 } }),
      /decompressed payload exceeded/i,
    );
  });

  it('13, 14 & 15. Exposes chunked session import API, temp-disk extraction, lazy file reading, and runs full coordinator analysis post-upload', async () => {
    const vulnCode = [
      'export const tls = { rejectUnauthorized: false };',
      'export function run() { var legacy = 1; return legacy; }',
    ].join('\n');
    const zipFile = makeZipFile({
      'repo/src/server.ts': vulnCode,
      'repo/src/util.ts': 'export function add(a: number, b: number) { return a + b; }\n',
    }, 'demo-repo.zip');

    // Step A: Client extraction + Coordinator analysis post-upload (Scenario 15)
    const extracted = await extractFilesFromZipDetailed(zipFile);
    const intel = analyzeWorkspaceFiles(
      extracted.files.map((f) => ({ path: f.path, content: f.content })),
      { rootLabel: 'demo-repo' },
    );
    assert.equal(intel.metrics.parsedFiles, 2);

    const coordOut = await analyzeWithDeterministicCoordinator({
      rootLabel: 'demo-repo',
      files: extracted.files.map((f) => ({ path: f.path, content: f.content })),
      dependencyOptions: { allowNetworkAdvisoryLookup: false },
    });
    assert.ok(coordOut.coordinator.findings.some((f) => f.ruleId === 'SEC-TLS-001'));
    assert.ok(coordOut.coordinator.findings.some((f) => f.ruleId === 'QUAL-VAR-001'));

    // Step B: Server chunked session endpoints & config endpoint
    const app = createAuthApp();
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

    try {
      const addr = server.address();
      assert.ok(addr && typeof addr !== 'string');
      const base = `http://127.0.0.1:${addr.port}`;

      const guest = await fetch(`${base}/api/auth/guest`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: base },
        body: JSON.stringify({}),
      });
      assert.equal(guest.ok, true);
      const cookie = (guest.headers.get('set-cookie') ?? '').split(';')[0];

      const cfgRes = await fetch(`${base}/api/code/import/config`, {
        headers: { Cookie: cookie },
      });
      assert.equal(cfgRes.status, 200);
      const cfgJson = (await cfgRes.json()) as { ok: boolean; config: { maxDecompressedBytes: number } };
      assert.equal(cfgJson.ok, true);
      assert.ok(cfgJson.config.maxDecompressedBytes > 15 * 1024 * 1024);

      const rawZipBytes = new Uint8Array(await zipFile.arrayBuffer());
      const startRes = await fetch(`${base}/api/code/import/session`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: base, Cookie: cookie },
        body: JSON.stringify({ archiveName: 'demo-repo.zip', totalCompressedBytes: rawZipBytes.byteLength }),
      });
      assert.equal(startRes.status, 200);
      const { sessionId } = (await startRes.json()) as { ok: boolean; sessionId: string };
      assert.ok(sessionId);

      // Upload in two chunks to prove streaming assembly
      const mid = Math.max(1, Math.floor(rawZipBytes.byteLength / 2));
      for (const slice of [rawZipBytes.subarray(0, mid), rawZipBytes.subarray(mid)]) {
        const chunkRes = await fetch(`${base}/api/code/import/session/${sessionId}/chunk`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/octet-stream',
            Origin: base,
            Cookie: cookie,
          },
          body: slice,
        });
        assert.equal(chunkRes.status, 200);
      }

      const extractRes = await fetch(`${base}/api/code/import/session/${sessionId}/extract`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: base, Cookie: cookie },
        body: JSON.stringify({}),
      });
      assert.equal(extractRes.status, 200);
      const extractJson = (await extractRes.json()) as {
        ok: boolean;
        extractedFilesCount: number;
        files: Array<{ path: string }>;
      };
      assert.equal(extractJson.ok, true);
      assert.equal(extractJson.extractedFilesCount, 2);

      // Lazy file read & traversal protection
      const fileRes = await fetch(
        `${base}/api/code/import/session/${sessionId}/file?path=${encodeURIComponent('repo/src/server.ts')}`,
        { headers: { Cookie: cookie } },
      );
      assert.equal(fileRes.status, 200);
      const fileJson = (await fileRes.json()) as { ok: boolean; content: string };
      assert.ok(fileJson.content.includes('rejectUnauthorized: false'));

      const badRes = await fetch(
        `${base}/api/code/import/session/${sessionId}/file?path=${encodeURIComponent('../escape.txt')}`,
        { headers: { Cookie: cookie } },
      );
      assert.equal(badRes.status, 404);

      const delRes = await fetch(`${base}/api/code/import/session/${sessionId}`, {
        method: 'DELETE',
        headers: { Origin: base, Cookie: cookie },
      });
      assert.equal(delRes.status, 200);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
