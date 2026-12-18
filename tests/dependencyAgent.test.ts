import assert from 'node:assert/strict';
import http from 'node:http';
import { describe, it } from 'node:test';
import {
  analyzeDependencies,
  compareSemver,
  satisfiesNpmRange,
  satisfiesPep440Spec,
  type AdvisoryProvider,
  type NormalizedAdvisory,
} from '../server/agents/dependency/index.ts';
import { createAuthApp } from '../server/createAuthApp.ts';

const FRESH_NOW = Date.parse('2026-12-18T12:00:00Z');
const FRESH_TS = '2026-12-18T10:00:00Z';

const SAMPLE_ADVISORIES: NormalizedAdvisory[] = [
  {
    advisoryId: 'GHSA-demo-lodash-001',
    aliases: ['CVE-2021-23337'],
    packageName: 'lodash',
    ecosystem: 'npm',
    severity: 'high',
    summary: 'Command injection in lodash template function.',
    referenceUrl: 'https://osv.dev/vulnerability/GHSA-demo-lodash-001',
    affectedRanges: [
      {
        type: 'SEMVER',
        events: [{ introduced: '0' }, { fixed: '4.17.21' }],
      },
    ],
    affectedVersions: [],
    fixedVersions: ['4.17.21'],
  },
  {
    advisoryId: 'GHSA-demo-multi-range-002',
    aliases: ['CVE-2024-0002'],
    packageName: 'minimist',
    ecosystem: 'npm',
    severity: 'critical',
    summary: 'Prototype pollution across two distinct legacy branches.',
    referenceUrl: 'https://osv.dev/vulnerability/GHSA-demo-multi-range-002',
    affectedRanges: [
      {
        type: 'SEMVER',
        events: [
          { introduced: '0' },
          { fixed: '0.2.4' },
          { introduced: '1.0.0' },
          { fixed: '1.2.6' },
        ],
      },
    ],
    affectedVersions: [],
    fixedVersions: ['0.2.4', '1.2.6'],
  },
  {
    advisoryId: 'PYSEC-demo-requests-003',
    aliases: ['CVE-2023-32681'],
    packageName: 'requests',
    ecosystem: 'PyPI',
    severity: 'medium',
    summary: 'Proxy-Authorization header leak across redirects.',
    referenceUrl: 'https://osv.dev/vulnerability/PYSEC-demo-requests-003',
    affectedRanges: [
      {
        type: 'ECOSYSTEM',
        events: [{ introduced: '2.3.0' }, { fixed: '2.31.0' }],
      },
    ],
    affectedVersions: [],
    fixedVersions: ['2.31.0'],
  },
];

describe('Phase 5 — Self-Developed Deterministic Dependency Intelligence Agent', () => {
  it('1-7 & 29. Builds accurate npm inventory (direct, transitive, dev, optional, duplicate versions) and clears clean packages', async () => {
    const cleanPkgJson = JSON.stringify(
      {
        name: 'clean-app',
        dependencies: { express: '^4.21.0' },
        devDependencies: { typescript: '^5.7.0' },
        optionalDependencies: { fsevents: '^2.3.3' },
      },
      null,
      2,
    );
    const lockV3 = JSON.stringify(
      {
        name: 'clean-app',
        lockfileVersion: 3,
        packages: {
          '': {
            dependencies: { express: '^4.21.0' },
            devDependencies: { typescript: '^5.7.0' },
            optionalDependencies: { fsevents: '^2.3.3' },
          },
          'node_modules/express': {
            version: '4.21.2',
            dependencies: { cookie: '^0.7.1' },
          },
          'node_modules/cookie': {
            version: '0.7.2',
          },
          'node_modules/old-helper': {
            version: '0.1.0',
          },
          'node_modules/old-helper/node_modules/cookie': {
            version: '0.5.0',
          },
          'node_modules/typescript': {
            version: '5.7.3',
            dev: true,
          },
          'node_modules/fsevents': {
            version: '2.3.3',
            optional: true,
          },
        },
      },
      null,
      2,
    );

    const { dependency } = await analyzeDependencies({
      rootLabel: 'clean-lock-fixture',
      nowMs: FRESH_NOW,
      advisorySnapshot: {
        source: 'test-snapshot',
        retrievedAt: FRESH_TS,
        advisories: SAMPLE_ADVISORIES,
      },
      files: [
        { path: 'package.json', content: cleanPkgJson },
        { path: 'package-lock.json', content: lockV3 },
        { path: 'src/server.ts', content: 'import express from "express";\nexport const app = express();\n' },
      ],
    });

    assert.equal(dependency.externalLlmUsed, false);
    assert.equal(dependency.status, 'completed');
    assert.equal(dependency.advisoryStatus, 'available');

    const expressItem = dependency.inventory.find((i) => i.packageName === 'express');
    const tsItem = dependency.inventory.find((i) => i.packageName === 'typescript');
    const fseventsItem = dependency.inventory.find((i) => i.packageName === 'fsevents');
    const cookieItem = dependency.inventory.find((i) => i.packageName === 'cookie' && i.resolvedVersion === '0.7.2');

    assert.ok(expressItem && expressItem.isDirect && expressItem.resolvedVersion === '4.21.2');
    assert.ok(expressItem.importReferences.includes('src/server.ts:1'));
    assert.ok(tsItem && tsItem.isDev && tsItem.resolvedVersion === '5.7.3');
    assert.ok(fseventsItem && fseventsItem.isOptional && fseventsItem.resolvedVersion === '2.3.3');
    assert.ok(cookieItem && !cookieItem.isDirect && cookieItem.parentDependency === 'express');
    assert.deepEqual(cookieItem.dependencyPath, ['express', 'cookie']);

    // Duplicate versions of cookie (0.5.0 and 0.7.2) reported as configuration/graph finding, NOT fake CVE
    assert.ok(dependency.dependencyGraph.duplicatePackages.some((d) => d.packageName === 'cookie'));
    assert.ok(dependency.findings.some((f) => f.ruleId === 'DEP-DUPLICATE-001' && f.packageName === 'cookie'));

    // Zero vulnerability findings on clean packages (including old-helper@0.1.0 with no advisory!)
    assert.equal(
      dependency.findings.some((f) => f.category === 'vulnerability'),
      false,
      'Old or clean packages with no advisory match must NEVER produce fabricated vulnerability findings',
    );
  });

  it('8-9 & 25. Flags manifest/lockfile mismatch, invalid version constraint, conflicting declarations, and unresolved packages', async () => {
    const pkgJson = JSON.stringify(
      {
        name: 'mismatch-repo',
        dependencies: {
          axios: '^1.7.0',
          badver: 'not-a-semver',
          missingPkg: '^2.0.0',
          splitPkg: '^1.0.0',
          unsafeTarball: 'http://insecure.example.com/pkg.tgz',
        },
        devDependencies: {
          splitPkg: '^2.0.0',
        },
      },
      null,
      2,
    );
    const lockV3 = JSON.stringify(
      {
        name: 'mismatch-repo',
        lockfileVersion: 3,
        packages: {
          'node_modules/axios': { version: '0.21.4' },
          'node_modules/splitPkg': { version: '1.2.0' },
          'node_modules/unsafeTarball': { version: '1.0.0' },
        },
      },
      null,
      2,
    );

    const { dependency } = await analyzeDependencies({
      rootLabel: 'mismatch-fixture',
      nowMs: FRESH_NOW,
      advisorySnapshot: { source: 'test-snapshot', retrievedAt: FRESH_TS, advisories: [] },
      files: [
        { path: 'package.json', content: pkgJson },
        { path: 'package-lock.json', content: lockV3 },
        { path: 'src/index.ts', content: 'import chalk from "chalk";\nconsole.log(chalk);\n' },
      ],
    });

    assert.ok(dependency.findings.some((f) => f.ruleId === 'DEP-VERSION-001' && f.packageName === 'axios'));
    assert.ok(
      dependency.findings.some(
        (f) => f.ruleId === 'DEP-CONFLICT-001' && f.packageName === 'badver' && f.category === 'invalid_constraint',
      ),
    );
    assert.ok(
      dependency.findings.some(
        (f) => f.ruleId === 'DEP-CONFLICT-001' && f.packageName === 'splitPkg' && f.category === 'version_conflict',
      ),
    );
    assert.ok(
      dependency.findings.some(
        (f) => f.ruleId === 'DEP-UNRESOLVED-001' && f.packageName === 'missingPkg',
      ),
      'Declared package missing from lockfile must be unresolved',
    );
    assert.ok(
      dependency.findings.some(
        (f) => f.ruleId === 'DEP-UNRESOLVED-001' && f.packageName === 'chalk',
      ),
      'Undeclared import of chalk must be flagged',
    );
    assert.ok(
      dependency.findings.some(
        (f) => f.ruleId === 'DEP-CONFIG-001' && f.packageName === 'unsafeTarball',
      ),
    );
    // Unresolved missingPkg must NOT produce any vulnerability finding
    assert.equal(
      dependency.findings.some((f) => f.packageName === 'missingPkg' && f.category === 'vulnerability'),
      false,
    );
  });

  it('10-14. Matches direct, transitive, and multi-range advisories accurately while sparing fixed versions', async () => {
    const pkgJson = JSON.stringify(
      {
        name: 'vuln-tree',
        dependencies: {
          lodash: '^4.17.15',
          minimist: '^1.2.0',
          'safe-wrapper': '^1.0.0',
        },
        devDependencies: {
          'fixed-cli-tool': '^1.2.0',
        },
      },
      null,
      2,
    );
    const lockV3 = JSON.stringify(
      {
        name: 'vuln-tree',
        lockfileVersion: 3,
        packages: {
          'node_modules/lodash': { version: '4.17.20' }, // Vulnerable (<4.17.21)
          'node_modules/minimist': { version: '1.2.5' }, // Matches second affected range [1.0.0, 1.2.6)
          'node_modules/safe-wrapper': {
            version: '1.0.0',
            dependencies: { 'mid-layer': '^2.0.0' },
          },
          'node_modules/mid-layer': {
            version: '2.0.1',
            dependencies: { 'fixed-ok': '^0.2.4' },
          },
          'node_modules/fixed-ok': { version: '0.2.4' },
          'node_modules/fixed-cli-tool': { version: '1.2.6' }, // Fixed (>= 1.2.6)
        },
      },
      null,
      2,
    );

    // Transitive vulnerable package inside safe-wrapper -> mid-layer -> minimist@0.2.3
    const transitiveVulnAdv: NormalizedAdvisory[] = [
      ...SAMPLE_ADVISORIES,
      {
        advisoryId: 'GHSA-demo-leaf-004',
        aliases: ['CVE-2024-9999'],
        packageName: 'deep-leaf',
        ecosystem: 'npm',
        severity: 'high',
        summary: 'Regex DoS in deep-leaf parser.',
        referenceUrl: 'https://osv.dev/vulnerability/GHSA-demo-leaf-004',
        affectedRanges: [{ type: 'SEMVER', events: [{ introduced: '1.0.0' }, { fixed: '1.0.5' }] }],
        affectedVersions: [],
        fixedVersions: ['1.0.5'],
      },
    ];

    const parsedLock = JSON.parse(lockV3);
    parsedLock.packages['node_modules/mid-layer'].dependencies['deep-leaf'] = '^1.0.2';
    parsedLock.packages['node_modules/deep-leaf'] = { version: '1.0.2' };

    const { dependency } = await analyzeDependencies({
      rootLabel: 'vuln-ranges-fixture',
      nowMs: FRESH_NOW,
      advisorySnapshot: {
        source: 'verified-snapshot',
        retrievedAt: FRESH_TS,
        advisories: transitiveVulnAdv,
      },
      files: [
        { path: 'package.json', content: pkgJson },
        { path: 'package-lock.json', content: JSON.stringify(parsedLock) },
      ],
    });

    const lodashVuln = dependency.findings.find(
      (f) => f.ruleId === 'DEP-VULN-001' && f.packageName === 'lodash',
    );
    assert.ok(lodashVuln);
    assert.equal(lodashVuln.advisoryId, 'GHSA-demo-lodash-001');
    assert.equal(lodashVuln.fixedVersion, '4.17.21');
    assert.equal(lodashVuln.repairEligible, true);

    const multiRangeVuln = dependency.findings.find(
      (f) => f.ruleId === 'DEP-VULN-001' && f.packageName === 'minimist',
    );
    assert.ok(multiRangeVuln, 'Version 1.2.5 must match second affected range [1.0.0, 1.2.6)');
    assert.equal(multiRangeVuln.fixedVersion, '1.2.6');

    const transitiveVuln = dependency.findings.find(
      (f) => f.ruleId === 'DEP-TRANSITIVE-001' && f.packageName === 'deep-leaf',
    );
    assert.ok(transitiveVuln, 'Expected transitive advisory finding for deep-leaf');
    assert.deepEqual(transitiveVuln.dependencyPath, ['safe-wrapper', 'mid-layer', 'deep-leaf']);
    assert.equal(transitiveVuln.repairEligible, false, 'Transitive dependency must not be directly auto-repaired');

    assert.equal(
      dependency.findings.some((f) => f.packageName === 'fixed-ok' && f.category === 'vulnerability'),
      false,
    );
    assert.equal(
      dependency.findings.some((f) => f.packageName === 'fixed-cli-tool' && f.category === 'vulnerability'),
      false,
    );
  });

  it('15-16. Reports missing/offline and stale advisory coverage honestly without claiming packages are safe', async () => {
    const offlineProvider: AdvisoryProvider = {
      name: 'offline-test-provider',
      async lookupAdvisories() {
        return {
          status: 'unavailable',
          source: 'offline-test-provider',
          retrievedAt: FRESH_TS,
          isStale: false,
          advisoriesByPackageKey: new Map(),
          warnings: ['Network unreachable during offline scan.'],
        };
      },
    };

    const offlineOut = await analyzeDependencies({
      rootLabel: 'offline-fixture',
      advisoryProvider: offlineProvider,
      files: [
        { path: 'package.json', content: '{"name":"x","dependencies":{"express":"^4.21.0"}}' },
        {
          path: 'package-lock.json',
          content: '{"name":"x","lockfileVersion":3,"packages":{"node_modules/express":{"version":"4.21.2"}}}',
        },
      ],
    });
    assert.equal(offlineOut.dependency.advisoryStatus, 'unavailable');
    assert.ok(
      offlineOut.dependency.findings.some((f) => f.ruleId === 'DEP-ADVISORY-001' && f.category === 'advisory_coverage'),
    );

    // Stale snapshot (15 days old vs 7-day max age)
    const staleOut = await analyzeDependencies({
      rootLabel: 'stale-fixture',
      nowMs: FRESH_NOW,
      advisorySnapshot: {
        source: 'old-snapshot',
        retrievedAt: '2026-12-01T00:00:00Z',
        maxAgeMs: 7 * 24 * 60 * 60 * 1000,
        advisories: SAMPLE_ADVISORIES,
      },
      files: [
        { path: 'package.json', content: '{"name":"x","dependencies":{"lodash":"^4.17.15"}}' },
        {
          path: 'package-lock.json',
          content: '{"name":"x","lockfileVersion":3,"packages":{"node_modules/lodash":{"version":"4.17.20"}}}',
        },
      ],
    });
    assert.equal(staleOut.dependency.advisoryStatus, 'stale');
    assert.ok(staleOut.dependency.findings.some((f) => f.ruleId === 'DEP-ADVISORY-001'));
    const staleMatch = staleOut.dependency.findings.find((f) => f.ruleId === 'DEP-VULN-001');
    assert.ok(staleMatch && staleMatch.confidence < 0.9, 'Stale advisory matches must reduce confidence conservatively');
  });

  it('17-22. Handles malformed manifests/lockfiles, unsupported lockfile versions, Python requirements & pyproject.toml, empty repo, and missing lockfile', async () => {
    const emptyOut = await analyzeDependencies({ rootLabel: 'empty-repo', files: [] });
    assert.equal(emptyOut.dependency.inventory.length, 0);
    assert.equal(emptyOut.dependency.findings.length, 0);

    const malformedOut = await analyzeDependencies({
      rootLabel: 'malformed-unsupported',
      allowNetworkAdvisoryLookup: false,
      files: [
        { path: 'apps/web/package.json', content: '{ "name": "broken", ' },
        { path: 'apps/api/package.json', content: '{"name":"no-lock","dependencies":{"express":"^4.21.0"}}' },
        { path: 'apps/v9/package-lock.json', content: '{"name":"future","lockfileVersion":99,"packages":{}}' },
        { path: 'apps/badlock/package-lock.json', content: '{ corrupt' },
        { path: 'apps/yaml/pnpm-lock.yaml', content: 'lockfileVersion: 9.0\n' },
      ],
    });
    assert.equal(malformedOut.dependency.status, 'partial');
    assert.ok(malformedOut.dependency.findings.some((f) => f.manifestPath === 'apps/web/package.json' && f.category === 'invalid_constraint'));
    assert.ok(malformedOut.dependency.findings.some((f) => f.manifestPath === 'apps/api/package.json' && f.ruleId === 'DEP-LOCK-001'));
    assert.ok(malformedOut.dependency.findings.some((f) => f.lockfilePath === 'apps/badlock/package-lock.json' && f.category === 'invalid_constraint'));
    assert.ok(malformedOut.dependency.unsupportedFiles.some((u) => u.path === 'apps/v9/package-lock.json'));
    assert.ok(malformedOut.dependency.unsupportedFiles.some((u) => u.path === 'apps/yaml/pnpm-lock.yaml'));

    // Python requirements.txt + pyproject.toml + PyPI advisory match
    const pyOut = await analyzeDependencies({
      rootLabel: 'python-deps',
      nowMs: FRESH_NOW,
      advisorySnapshot: { source: 'test-snapshot', retrievedAt: FRESH_TS, advisories: SAMPLE_ADVISORIES },
      files: [
        { path: 'requirements.txt', content: 'requests==2.28.1\nflask>=3.0.0\n' },
        {
          path: 'pyproject.toml',
          content: '[project]\nname = "py-svc"\ndependencies = [\n  "urllib3>=2.2.0",\n]\n',
        },
      ],
    });
    assert.ok(pyOut.dependency.supportedEcosystems.includes('pypi'));
    assert.ok(pyOut.dependency.findings.some((f) => f.ruleId === 'DEP-VULN-001' && f.packageName === 'requests' && f.fixedVersion === '2.31.0'));
  });

  it('23-28. Verifies semver/PEP440 helpers, classic yarn.lock, large circular graphs, deduplication, determinism, and cancellation', async () => {
    assert.equal(compareSemver('1.2.3-alpha.1', '1.2.3'), -1);
    assert.equal(satisfiesNpmRange('0.2.5', '^0.2.3'), true);
    assert.equal(satisfiesNpmRange('0.3.0', '^0.2.3'), false);
    assert.equal(satisfiesPep440Spec('2.30.0', '>=2.3.0,<2.31.0'), true);
    assert.equal(satisfiesPep440Spec('2.31.0', '>=2.3.0,<2.31.0'), false);

    // Classic yarn.lock + circular transitive dependency safety + large graph scaling
    const packages: Record<string, { version: string; dependencies?: Record<string, string> }> = {
      'node_modules/root-pkg': { version: '1.0.0', dependencies: { 'cycle-a': '^1.0.0', 'pkg-0': '^1.0.0' } },
      'node_modules/cycle-a': { version: '1.0.0', dependencies: { 'cycle-b': '^1.0.0' } },
      'node_modules/cycle-b': { version: '1.0.0', dependencies: { 'cycle-a': '^1.0.0' } },
    };
    for (let i = 0; i < 200; i += 1) {
      packages[`node_modules/pkg-${i}`] = {
        version: '1.0.0',
        ...(i < 199 ? { dependencies: { [`pkg-${i + 1}`]: '^1.0.0' } } : {}),
      };
    }

    const files = [
      { path: 'package.json', content: '{"name":"large","dependencies":{"root-pkg":"^1.0.0"}}' },
      { path: 'package-lock.json', content: JSON.stringify({ name: 'large', lockfileVersion: 3, packages }) },
    ];

    const run1 = await analyzeDependencies({
      rootLabel: 'large-cycle-repo',
      nowMs: FRESH_NOW,
      advisorySnapshot: { source: 'snap', retrievedAt: FRESH_TS, advisories: [] },
      files,
    });
    const run2 = await analyzeDependencies({
      rootLabel: 'large-cycle-repo',
      nowMs: FRESH_NOW,
      advisorySnapshot: { source: 'snap', retrievedAt: FRESH_TS, advisories: [] },
      files,
    });

    assert.ok(run1.dependency.dependencyGraph.circularChains.length >= 1, 'Must detect lockfile cycles without hanging');
    assert.ok(run1.dependency.inventory.length >= 200);
    assert.deepEqual(
      run1.dependency.findings.map((f) => f.findingId),
      run2.dependency.findings.map((f) => f.findingId),
      'Repeated deterministic runs must return identical finding IDs',
    );

    const yarnOut = await analyzeDependencies({
      rootLabel: 'yarn-fixture',
      nowMs: FRESH_NOW,
      advisorySnapshot: { source: 'snap', retrievedAt: FRESH_TS, advisories: SAMPLE_ADVISORIES },
      files: [
        { path: 'package.json', content: '{"name":"yarn-app","dependencies":{"lodash":"^4.17.15"}}' },
        {
          path: 'yarn.lock',
          content: [
            '# yarn lockfile v1',
            '',
            'lodash@^4.17.15:',
            '  version "4.17.20"',
            '  resolved "https://registry.yarnpkg.com/lodash/-/lodash-4.17.20.tgz"',
            '  integrity sha512-demo==',
          ].join('\n'),
        },
      ],
    });
    assert.ok(yarnOut.dependency.findings.some((f) => f.ruleId === 'DEP-VULN-001' && f.packageName === 'lodash'));

    const ac = new AbortController();
    ac.abort();
    const cancelled = await analyzeDependencies({
      rootLabel: 'cancelled',
      files,
      signal: ac.signal,
      allowNetworkAdvisoryLookup: false,
    });
    assert.equal(cancelled.dependency.status, 'cancelled');
    assert.equal(cancelled.dependency.findings.length, 0);
  });

  it('30. Exposes authenticated POST /api/code/dependency/analyze Express endpoint', async () => {
    const app = createAuthApp();
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

    try {
      const addr = server.address();
      assert.ok(addr && typeof addr !== 'string');
      const base = `http://127.0.0.1:${addr.port}`;

      const unauth = await fetch(`${base}/api/code/dependency/analyze`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: base },
        body: JSON.stringify({ files: [{ path: 'package.json', content: '{}' }] }),
      });
      assert.equal(unauth.status, 401);

      const guest = await fetch(`${base}/api/auth/guest`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: base },
        body: JSON.stringify({}),
      });
      assert.equal(guest.ok, true);
      const cookie = (guest.headers.get('set-cookie') ?? '').split(';')[0];

      const res = await fetch(`${base}/api/code/dependency/analyze`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: base,
          Cookie: cookie,
        },
        body: JSON.stringify({
          rootLabel: 'api-dep-test',
          allowNetworkAdvisoryLookup: false,
          files: [
            {
              path: 'package.json',
              content: '{"name":"api-dep","dependencies":{"express":"^4.21.0"}}',
            },
            {
              path: 'package-lock.json',
              content:
                '{"name":"api-dep","lockfileVersion":3,"packages":{"node_modules/express":{"version":"4.21.2"}}}',
            },
          ],
        }),
      });
      assert.equal(res.status, 200);
      const payload = (await res.json()) as {
        ok: boolean;
        dependency: {
          agentId: string;
          externalLlmUsed: boolean;
          advisoryStatus: string;
          inventory: Array<{ packageName: string; resolvedVersion: string | null }>;
          findings: Array<{ ruleId: string }>;
        };
      };
      assert.equal(payload.ok, true);
      assert.equal(payload.dependency.agentId, 'dependency');
      assert.equal(payload.dependency.externalLlmUsed, false);
      assert.equal(payload.dependency.advisoryStatus, 'unavailable');
      assert.equal(payload.dependency.inventory[0]?.resolvedVersion, '4.21.2');
      assert.ok(payload.dependency.findings.some((f) => f.ruleId === 'DEP-ADVISORY-001'));
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('31. Accurately normalizes multer@2.3.0 GHSA-3pph-fpjx-jg34 (Moderate / CVSS 3.1 5.3 / CWE-400 & CWE-459 / CVE-2026-88932)', async () => {
    const multerAdvisories: NormalizedAdvisory[] = [
      {
        advisoryId: 'GHSA-3pph-fpjx-jg34',
        aliases: ['CVE-2026-88932'],
        cveIds: ['CVE-2026-88932'],
        cweIds: ['CWE-400', 'CWE-459'],
        cvssScore: 5.3,
        cvssVersion: '3.1',
        cvssVector: 'CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:N/I:N/A:L',
        packageName: 'multer',
        ecosystem: 'npm',
        severity: 'medium',
        summary: 'Incomplete cleanup of disk-storage files after aborted multipart uploads in multer.',
        details: 'Repeated aborted multipart uploads can leave orphaned temporary files on disk and exhaust available disk space, causing Denial of Service.',
        referenceUrl: 'https://github.com/advisories/GHSA-3pph-fpjx-jg34',
        affectedRanges: [
          {
            type: 'SEMVER',
            events: [{ introduced: '2.2.0' }, { fixed: '2.4.0' }],
          },
        ],
        affectedVersions: [],
        fixedVersions: ['2.4.0'],
      },
      {
        advisoryId: 'GHSA-9999-high-mltr',
        aliases: ['CVE-2025-99999'],
        cveIds: ['CVE-2025-99999'],
        cweIds: ['CWE-20'],
        cvssScore: 7.5,
        cvssVersion: '3.1',
        packageName: 'multer',
        ecosystem: 'npm',
        severity: 'high',
        summary: 'Separate high-severity Multer legacy branch advisory (only affects 1.x).',
        referenceUrl: 'https://github.com/advisories/GHSA-9999-high-mltr',
        affectedRanges: [
          {
            type: 'SEMVER',
            events: [{ introduced: '1.0.0' }, { fixed: '2.0.0' }],
          },
        ],
        affectedVersions: [],
        fixedVersions: ['2.0.0'],
      },
    ];

    const pkgJson = JSON.stringify(
      {
        name: 'upload-service',
        dependencies: {
          multer: '^2.3.0',
        },
      },
      null,
      2,
    );
    const lockV3 = JSON.stringify(
      {
        name: 'upload-service',
        lockfileVersion: 3,
        packages: {
          'node_modules/multer': { version: '2.3.0' },
        },
      },
      null,
      2,
    );

    const { dependency } = await analyzeDependencies({
      rootLabel: 'multer-regression-repo',
      nowMs: FRESH_NOW,
      advisorySnapshot: {
        source: 'verified-snapshot',
        retrievedAt: FRESH_TS,
        advisories: multerAdvisories,
      },
      files: [
        { path: 'package.json', content: pkgJson },
        { path: 'package-lock.json', content: lockV3 },
      ],
    });

    const multerFindings = dependency.findings.filter((f) => f.packageName === 'multer');
    assert.equal(multerFindings.length, 1, 'Only the matching 2.2.0-<2.4.0 advisory should match multer@2.3.0');
    const finding = multerFindings[0];
    assert.equal(finding.advisoryId, 'GHSA-3pph-fpjx-jg34');
    assert.equal(finding.severity, 'medium', 'Moderate advisory must map to medium (Moderate), NOT high');
    assert.deepEqual(finding.cveIds, ['CVE-2026-88932']);
    assert.deepEqual(finding.cweIds, ['CWE-400', 'CWE-459']);
    assert.equal(finding.cvssScore, 5.3);
    assert.equal(finding.cvssVersion, '3.1');
    assert.equal(finding.fixedVersion, '2.4.0');
    assert.equal(finding.advisoryUrl, 'https://github.com/advisories/GHSA-3pph-fpjx-jg34');

    const safeLock = JSON.stringify(
      {
        name: 'upload-service',
        lockfileVersion: 3,
        packages: {
          'node_modules/multer': { version: '2.4.0' },
        },
      },
      null,
      2,
    );
    const fixedScan = await analyzeDependencies({
      rootLabel: 'multer-fixed-repo',
      nowMs: FRESH_NOW,
      advisorySnapshot: {
        source: 'verified-snapshot',
        retrievedAt: FRESH_TS,
        advisories: multerAdvisories,
      },
      files: [
        { path: 'package.json', content: JSON.stringify({ name: 'upload-service', dependencies: { multer: '^2.4.0' } }) },
        { path: 'package-lock.json', content: safeLock },
      ],
    });
    assert.equal(
      fixedScan.dependency.findings.some((f) => f.advisoryId === 'GHSA-3pph-fpjx-jg34'),
      false,
      'Fixed multer@2.4.0 must not trigger GHSA-3pph-fpjx-jg34',
    );
  });
});
