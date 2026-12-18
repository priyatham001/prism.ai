import path from 'node:path';
import type { LockfilePackageEntry, ParsedLockfileResult } from './types.ts';

function extractPackageNameFromNodeModulesKey(pkgKey: string): string | null {
  if (!pkgKey) return null;
  const idx = pkgKey.lastIndexOf('node_modules/');
  if (idx === -1) return null;
  const sub = pkgKey.slice(idx + 'node_modules/'.length).trim();
  return sub || null;
}

export function isLockfileFilename(filePath: string): boolean {
  const base = path.posix.basename(filePath.replace(/\\/g, '/')).toLowerCase();
  return (
    base === 'package-lock.json' ||
    base === 'npm-shrinkwrap.json' ||
    base === 'yarn.lock' ||
    base === 'pnpm-lock.yaml' ||
    base === 'bun.lockb' ||
    base === 'poetry.lock' ||
    base === 'pipfile.lock'
  );
}

export function parseNpmJsonLockfile(filePath: string, content: string): ParsedLockfileResult {
  const base = path.posix.basename(filePath.replace(/\\/g, '/')).toLowerCase();
  const dir = path.posix.dirname(filePath.replace(/\\/g, '/'));
  const normDir = dir === '.' ? '' : dir;
  const packagesByName = new Map<string, LockfilePackageEntry[]>();
  const directEdges: Record<string, string> = {};

  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch (err) {
    return {
      filePath,
      directory: normDir,
      ecosystem: 'npm',
      format: base === 'npm-shrinkwrap.json' ? 'npm-shrinkwrap' : 'npm-lock-v3',
      supported: true,
      valid: false,
      parseError: err instanceof Error ? err.message : `Invalid JSON in ${base}`,
      packagesByName,
      directEdges,
    };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {
      filePath,
      directory: normDir,
      ecosystem: 'npm',
      format: 'unsupported',
      supported: false,
      valid: false,
      parseError: `Root value of ${base} must be a JSON object.`,
      packagesByName,
      directEdges,
    };
  }

  const root = parsed as Record<string, unknown>;
  const lockVer = Number(root['lockfileVersion']);
  if (!Number.isFinite(lockVer) || lockVer < 1 || lockVer > 3) {
    return {
      filePath,
      directory: normDir,
      ecosystem: 'npm',
      format: 'unsupported',
      supported: false,
      valid: true,
      unsupportedReason: `Unsupported lockfileVersion (${String(root['lockfileVersion'] ?? 'missing')}); only npm lockfileVersion 1–3 are supported.`,
      packagesByName,
      directEdges,
    };
  }

  const addEntry = (entry: LockfilePackageEntry) => {
    const list = packagesByName.get(entry.packageName) ?? [];
    list.push(entry);
    packagesByName.set(entry.packageName, list);
  };

  const format: ParsedLockfileResult['format'] =
    base === 'npm-shrinkwrap.json'
      ? 'npm-shrinkwrap'
      : lockVer === 1
        ? 'npm-lock-v1'
        : lockVer === 2
          ? 'npm-lock-v2'
          : 'npm-lock-v3';

  // Prefer modern `packages` map in lockfileVersion 2 & 3
  const packagesObj = root['packages'];
  if (lockVer >= 2 && packagesObj && typeof packagesObj === 'object' && !Array.isArray(packagesObj)) {
    const pkgMap = packagesObj as Record<string, unknown>;
    const rootPkg = pkgMap[''] as Record<string, unknown> | undefined;
    if (rootPkg && typeof rootPkg === 'object') {
      for (const sec of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) {
        const blk = rootPkg[sec];
        if (blk && typeof blk === 'object' && !Array.isArray(blk)) {
          for (const [k, v] of Object.entries(blk as Record<string, unknown>)) {
            if (typeof v === 'string' && !directEdges[k]) directEdges[k] = v;
          }
        }
      }
    }

    for (const [key, rawMeta] of Object.entries(pkgMap)) {
      if (!key || !rawMeta || typeof rawMeta !== 'object') continue;
      const pkgName = extractPackageNameFromNodeModulesKey(key);
      if (!pkgName) continue;
      const meta = rawMeta as Record<string, unknown>;
      const resolvedVersion = typeof meta['version'] === 'string' ? meta['version'] : '';
      if (!resolvedVersion) continue;

      const toStrMap = (v: unknown): Record<string, string> => {
        const out: Record<string, string> = {};
        if (v && typeof v === 'object' && !Array.isArray(v)) {
          for (const [dk, dv] of Object.entries(v as Record<string, unknown>)) {
            if (typeof dv === 'string') out[dk] = dv;
          }
        }
        return out;
      };

      addEntry({
        packageName: pkgName,
        ecosystem: 'npm',
        resolvedVersion,
        isDev: Boolean(meta['dev'] || meta['devOptional']),
        isOptional: Boolean(meta['optional']),
        integrityPresent: typeof meta['integrity'] === 'string' && meta['integrity'].length > 0,
        resolvedUrl: typeof meta['resolved'] === 'string' ? meta['resolved'] : undefined,
        dependencies: toStrMap(meta['dependencies']),
        optionalDependencies: toStrMap(meta['optionalDependencies']),
        peerDependencies: toStrMap(meta['peerDependencies']),
      });
    }

    return {
      filePath,
      directory: normDir,
      ecosystem: 'npm',
      format,
      supported: true,
      valid: true,
      packagesByName,
      directEdges,
    };
  }

  // Fallback / lockfileVersion 1 `dependencies` tree
  const depsObj = root['dependencies'];
  if (!depsObj || typeof depsObj !== 'object' || Array.isArray(depsObj)) {
    return {
      filePath,
      directory: normDir,
      ecosystem: 'npm',
      format: 'unsupported',
      supported: false,
      valid: false,
      parseError: `${base} contains neither a valid "packages" map nor a "dependencies" tree.`,
      packagesByName,
      directEdges,
    };
  }

  let visitedNodes = 0;
  const MAX_V1_NODES = 15000;

  const walkV1Deps = (tree: Record<string, unknown>, isTopLevel: boolean, depth: number) => {
    if (depth > 32 || visitedNodes >= MAX_V1_NODES) return;
    for (const [pkgName, rawNode] of Object.entries(tree)) {
      if (visitedNodes >= MAX_V1_NODES) break;
      visitedNodes += 1;
      if (!rawNode || typeof rawNode !== 'object' || Array.isArray(rawNode)) continue;
      const node = rawNode as Record<string, unknown>;
      const resolvedVersion = typeof node['version'] === 'string' ? node['version'] : '';
      if (!resolvedVersion) continue;

      if (isTopLevel) directEdges[pkgName] = resolvedVersion;

      const reqs: Record<string, string> = {};
      if (node['requires'] && typeof node['requires'] === 'object' && !Array.isArray(node['requires'])) {
        for (const [rk, rv] of Object.entries(node['requires'] as Record<string, unknown>)) {
          if (typeof rv === 'string') reqs[rk] = rv;
        }
      }

      addEntry({
        packageName: pkgName,
        ecosystem: 'npm',
        resolvedVersion,
        isDev: Boolean(node['dev']),
        isOptional: Boolean(node['optional']),
        integrityPresent: typeof node['integrity'] === 'string' && node['integrity'].length > 0,
        resolvedUrl: typeof node['resolved'] === 'string' ? node['resolved'] : undefined,
        dependencies: reqs,
        optionalDependencies: {},
        peerDependencies: {},
      });

      if (
        node['dependencies'] &&
        typeof node['dependencies'] === 'object' &&
        !Array.isArray(node['dependencies'])
      ) {
        walkV1Deps(node['dependencies'] as Record<string, unknown>, false, depth + 1);
      }
    }
  };

  walkV1Deps(depsObj as Record<string, unknown>, true, 0);

  return {
    filePath,
    directory: normDir,
    ecosystem: 'npm',
    format,
    supported: true,
    valid: true,
    packagesByName,
    directEdges,
  };
}

export function parseClassicYarnLockfile(filePath: string, content: string): ParsedLockfileResult {
  const dir = path.posix.dirname(filePath.replace(/\\/g, '/'));
  const normDir = dir === '.' ? '' : dir;
  const packagesByName = new Map<string, LockfilePackageEntry[]>();

  if (content.includes('__metadata:')) {
    return {
      filePath,
      directory: normDir,
      ecosystem: 'npm',
      format: 'unsupported',
      supported: false,
      valid: true,
      unsupportedReason: 'Yarn Berry (v2+) YAML lockfiles are not currently supported; use yarn v1 classic or package-lock.json.',
      packagesByName,
      directEdges: {},
    };
  }

  const lines = content.split(/\r?\n/);
  let currentSpecs: string[] = [];
  let currentVersion = '';
  let currentResolved = '';
  let currentIntegrity = '';
  let currentDeps: Record<string, string> = {};
  let inDeps = false;

  const splitSpecPackage = (specRaw: string): string | null => {
    const clean = specRaw.trim().replace(/^["']|["']$/g, '');
    if (!clean) return null;
    const atIdx = clean.startsWith('@') ? clean.indexOf('@', 1) : clean.indexOf('@');
    if (atIdx <= 0) return null;
    return clean.slice(0, atIdx);
  };

  const flushBlock = () => {
    if (currentSpecs.length === 0 || !currentVersion) return;
    const seenPkgInBlock = new Set<string>();
    for (const sp of currentSpecs) {
      const pkgName = splitSpecPackage(sp);
      if (!pkgName || seenPkgInBlock.has(pkgName)) continue;
      seenPkgInBlock.add(pkgName);
      const list = packagesByName.get(pkgName) ?? [];
      list.push({
        packageName: pkgName,
        ecosystem: 'npm',
        resolvedVersion: currentVersion,
        isDev: false,
        isOptional: false,
        integrityPresent: Boolean(currentIntegrity),
        resolvedUrl: currentResolved || undefined,
        dependencies: { ...currentDeps },
        optionalDependencies: {},
        peerDependencies: {},
      });
      packagesByName.set(pkgName, list);
    }
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) {
      if (!trimmed && currentSpecs.length > 0) {
        flushBlock();
        currentSpecs = [];
        currentVersion = '';
        currentResolved = '';
        currentIntegrity = '';
        currentDeps = {};
        inDeps = false;
      }
      continue;
    }

    if (!rawLine.startsWith(' ') && !rawLine.startsWith('\t') && trimmed.endsWith(':')) {
      flushBlock();
      const header = trimmed.slice(0, -1);
      currentSpecs = header.split(',').map((s) => s.trim());
      currentVersion = '';
      currentResolved = '';
      currentIntegrity = '';
      currentDeps = {};
      inDeps = false;
      continue;
    }

    if (currentSpecs.length === 0) continue;

    if (trimmed === 'dependencies:' || trimmed === 'optionalDependencies:') {
      inDeps = trimmed === 'dependencies:';
      continue;
    }

    if (inDeps && /^\s{4,}/.test(rawLine)) {
      const m = trimmed.match(/^"?([^"\s]+)"?\s+"?([^"]+)"?$/);
      if (m) currentDeps[m[1]] = m[2];
      continue;
    } else if (!/^\s{4,}/.test(rawLine)) {
      inDeps = false;
    }

    const verMatch = trimmed.match(/^version\s+"?([^"]+)"?$/);
    if (verMatch) {
      currentVersion = verMatch[1];
      continue;
    }
    const resMatch = trimmed.match(/^resolved\s+"?([^"]+)"?$/);
    if (resMatch) {
      currentResolved = resMatch[1];
      continue;
    }
    const intMatch = trimmed.match(/^integrity\s+(.+)$/);
    if (intMatch) {
      currentIntegrity = intMatch[1].trim();
    }
  }
  flushBlock();

  if (packagesByName.size === 0 && lines.some((l) => l.trim() && !l.trim().startsWith('#'))) {
    return {
      filePath,
      directory: normDir,
      ecosystem: 'npm',
      format: 'yarn-lock-v1',
      supported: true,
      valid: false,
      parseError: 'Malformed yarn.lock: no resolvable package version entries parsed.',
      packagesByName,
      directEdges: {},
    };
  }

  return {
    filePath,
    directory: normDir,
    ecosystem: 'npm',
    format: 'yarn-lock-v1',
    supported: true,
    valid: true,
    packagesByName,
    directEdges: {},
  };
}

export function parseDependencyLockfile(filePath: string, content: string): ParsedLockfileResult | null {
  const normPath = filePath.replace(/\\/g, '/');
  const base = path.posix.basename(normPath).toLowerCase();
  const dir = path.posix.dirname(normPath);
  const normDir = dir === '.' ? '' : dir;

  if (base === 'package-lock.json' || base === 'npm-shrinkwrap.json') {
    return parseNpmJsonLockfile(filePath, content);
  }
  if (base === 'yarn.lock') {
    return parseClassicYarnLockfile(filePath, content);
  }
  if (base === 'pnpm-lock.yaml' || base === 'bun.lockb' || base === 'poetry.lock' || base === 'pipfile.lock') {
    return {
      filePath,
      directory: normDir,
      ecosystem: base === 'poetry.lock' || base === 'pipfile.lock' ? 'pypi' : 'npm',
      format: 'unsupported',
      supported: false,
      valid: true,
      unsupportedReason: `Lockfile format "${base}" is not currently supported for deterministic transitive graph extraction.`,
      packagesByName: new Map(),
      directEdges: {},
    };
  }
  return null;
}
