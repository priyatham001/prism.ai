import path from 'node:path';
import type { DependencyKind, ManifestDependencyEntry, ParsedManifestResult } from './types.ts';
import { isNonRegistrySpec } from './versionAnalyzer.ts';

function findJsonKeyLine(lines: string[], keyName: string, startSearch = 0): number {
  const escaped = keyName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`"${escaped}"\\s*:`);
  for (let i = startSearch; i < lines.length; i += 1) {
    if (re.test(lines[i])) return i + 1;
  }
  return 1;
}

function checkConstraintSecurityRisk(constraint: string): string | null {
  const lower = constraint.trim().toLowerCase();
  if (lower.startsWith('http://')) {
    return 'Unencrypted http:// package source URL allows man-in-the-middle tampering.';
  }
  if (lower.startsWith('git://')) {
    return 'Unencrypted git:// transport lacks cryptographic integrity and authenticity.';
  }
  if (lower.startsWith('file:../')) {
    return 'Relative file: dependency escapes local project directory.';
  }
  if (lower === '*' || lower === 'latest') {
    return `Unbounded floating version specifier "${constraint.trim()}" disables reproducibility.`;
  }
  return null;
}

export function normalizePypiPackageName(name: string): string {
  return name.trim().toLowerCase().replace(/[-_.]+/g, '-');
}

export function parsePackageJsonManifest(filePath: string, content: string): ParsedManifestResult {
  const lines = content.split(/\r?\n/);
  const result: ParsedManifestResult = {
    filePath,
    ecosystem: 'npm',
    packageManagerHint: 'npm',
    packageName: null,
    valid: true,
    dependencies: [],
    insecureConfigs: [],
    engines: {},
    overrides: {},
  };

  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch (err) {
    result.valid = false;
    result.parseError = err instanceof Error ? err.message : 'Invalid JSON in package.json';
    return result;
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    result.valid = false;
    result.parseError = 'Root value of package.json must be a JSON object.';
    return result;
  }

  const obj = parsed as Record<string, unknown>;
  result.packageName = typeof obj['name'] === 'string' ? obj['name'] : null;

  if (typeof obj['packageManager'] === 'string') {
    const pm = obj['packageManager'].toLowerCase();
    if (pm.startsWith('yarn')) result.packageManagerHint = 'yarn';
    else if (pm.startsWith('pnpm')) result.packageManagerHint = 'pnpm';
    else if (pm.startsWith('bun')) result.packageManagerHint = 'bun';
  }

  if (obj['engines'] && typeof obj['engines'] === 'object' && !Array.isArray(obj['engines'])) {
    for (const [k, v] of Object.entries(obj['engines'] as Record<string, unknown>)) {
      if (typeof v === 'string') result.engines[k] = v;
    }
  }

  for (const field of ['overrides', 'resolutions']) {
    const block = obj[field];
    if (block && typeof block === 'object' && !Array.isArray(block)) {
      for (const [k, v] of Object.entries(block as Record<string, unknown>)) {
        if (typeof v === 'string') result.overrides[k] = v;
      }
    }
  }

  const sections: Array<Exclude<DependencyKind, 'transitive' | 'requirements'>> = [
    'dependencies',
    'devDependencies',
    'peerDependencies',
    'optionalDependencies',
  ];

  for (const section of sections) {
    const sectionHeaderLine = Math.max(0, findJsonKeyLine(lines, section) - 1);
    const block = obj[section];
    if (block === undefined) continue;
    if (!block || typeof block !== 'object' || Array.isArray(block)) {
      result.insecureConfigs.push({
        packageName: section,
        declaredConstraint: String(block),
        reason: `Section "${section}" in package.json is not a valid package-to-version map.`,
        line: sectionHeaderLine + 1,
      });
      continue;
    }

    for (const [pkgName, rawVer] of Object.entries(block as Record<string, unknown>)) {
      const line = findJsonKeyLine(lines, pkgName, sectionHeaderLine);
      if (typeof rawVer !== 'string') {
        result.insecureConfigs.push({
          packageName: pkgName,
          declaredConstraint: String(rawVer),
          reason: `Non-string version specification for "${pkgName}" in ${section}.`,
          line,
        });
        continue;
      }

      const trimmedVer = rawVer.trim();
      const entry: ManifestDependencyEntry = {
        packageName: pkgName,
        ecosystem: 'npm',
        declaredConstraint: trimmedVer,
        dependencyType: section,
        isDev: section === 'devDependencies',
        isOptional: section === 'optionalDependencies' || section === 'peerDependencies',
        manifestPath: filePath,
        line,
      };
      result.dependencies.push(entry);

      const risk = checkConstraintSecurityRisk(trimmedVer);
      if (risk) {
        result.insecureConfigs.push({
          packageName: pkgName,
          declaredConstraint: trimmedVer,
          reason: risk,
          line,
        });
      }
    }
  }

  return result;
}

export function parseRequirementsTxtManifest(filePath: string, content: string): ParsedManifestResult {
  const lines = content.split(/\r?\n/);
  const result: ParsedManifestResult = {
    filePath,
    ecosystem: 'pypi',
    packageManagerHint: 'pip',
    packageName: null,
    valid: true,
    dependencies: [],
    insecureConfigs: [],
    engines: {},
    overrides: {},
  };

  for (let i = 0; i < lines.length; i += 1) {
    const lineNo = i + 1;
    const noComment = lines[i].split('#')[0].trim();
    if (!noComment) continue;

    if (/^--?(?:extra-index-url|index-url|find-links)\s+http:\/\//i.test(noComment)) {
      result.insecureConfigs.push({
        packageName: 'pip-index',
        declaredConstraint: noComment,
        reason: 'Unencrypted http:// PyPI index URL exposes package downloads to interception.',
        line: lineNo,
      });
      continue;
    }

    if (noComment.startsWith('-r ') || noComment.startsWith('--requirement') || noComment.startsWith('-')) {
      continue;
    }

    // Handle direct VCS / URL requirement e.g. pkg @ http://... or git+git://...
    const atUrlMatch = noComment.match(/^([A-Za-z0-9_.-]+)(?:\[[^\]]+\])?\s*@\s*(\S+)/);
    if (atUrlMatch) {
      const pkg = normalizePypiPackageName(atUrlMatch[1]);
      const urlSpec = atUrlMatch[2].trim();
      result.dependencies.push({
        packageName: pkg,
        ecosystem: 'pypi',
        declaredConstraint: urlSpec,
        dependencyType: 'requirements',
        isDev: /dev/i.test(path.posix.basename(filePath)),
        isOptional: false,
        manifestPath: filePath,
        line: lineNo,
      });
      const risk = checkConstraintSecurityRisk(urlSpec);
      if (risk) {
        result.insecureConfigs.push({ packageName: pkg, declaredConstraint: urlSpec, reason: risk, line: lineNo });
      }
      continue;
    }

    const noMarker = noComment.split(';')[0].trim();
    const pkgMatch = noMarker.match(/^([A-Za-z0-9_.-]+)(?:\[[^\]]+\])?\s*(.*)$/);
    if (!pkgMatch) {
      result.insecureConfigs.push({
        packageName: noMarker.slice(0, 40),
        declaredConstraint: noMarker,
        reason: 'Unrecognized dependency entry format in requirements file.',
        line: lineNo,
      });
      continue;
    }

    const pkg = normalizePypiPackageName(pkgMatch[1]);
    const spec = pkgMatch[2].trim() || '*';
    result.dependencies.push({
      packageName: pkg,
      ecosystem: 'pypi',
      declaredConstraint: spec,
      dependencyType: 'requirements',
      isDev: /dev|test/i.test(path.posix.basename(filePath)),
      isOptional: false,
      manifestPath: filePath,
      line: lineNo,
    });

    if (spec === '*') {
      result.insecureConfigs.push({
        packageName: pkg,
        declaredConstraint: '*',
        reason: 'Unpinned Python requirement without version constraint resolves arbitrarily.',
        line: lineNo,
      });
    }
  }

  return result;
}

function parsePep508StringSpec(rawSpec: string): { packageName: string; constraint: string } | null {
  const noMarker = rawSpec.split(';')[0].trim();
  if (!noMarker) return null;
  const atMatch = noMarker.match(/^([A-Za-z0-9_.-]+)(?:\[[^\]]+\])?\s*@\s*(\S+)/);
  if (atMatch) {
    return { packageName: normalizePypiPackageName(atMatch[1]), constraint: atMatch[2].trim() };
  }
  const m = noMarker.match(/^([A-Za-z0-9_.-]+)(?:\[[^\]]+\])?\s*(.*)$/);
  if (!m) return null;
  return { packageName: normalizePypiPackageName(m[1]), constraint: m[2].trim() || '*' };
}

export function parsePyprojectTomlManifest(filePath: string, content: string): ParsedManifestResult {
  const lines = content.split(/\r?\n/);
  const result: ParsedManifestResult = {
    filePath,
    ecosystem: 'pypi',
    packageManagerHint: 'pip',
    packageName: null,
    valid: true,
    dependencies: [],
    insecureConfigs: [],
    engines: {},
    overrides: {},
  };

  let currentSection = '';
  let inArrayKey: string | null = null;
  let arrayLineStart = 1;
  let arrayBuffer = '';

  const flushPep508Array = (itemsRaw: string, lineNo: number, isDev: boolean, isOptional: boolean) => {
    const strRe = /["']([^"']+)["']/g;
    let match: RegExpExecArray | null;
    while ((match = strRe.exec(itemsRaw)) !== null) {
      const spec = parsePep508StringSpec(match[1]);
      if (!spec) continue;
      result.dependencies.push({
        packageName: spec.packageName,
        ecosystem: 'pypi',
        declaredConstraint: spec.constraint,
        dependencyType: isDev ? 'devDependencies' : isOptional ? 'optionalDependencies' : 'dependencies',
        isDev,
        isOptional,
        manifestPath: filePath,
        line: lineNo,
      });
      if (isNonRegistrySpec(spec.constraint)) {
        const risk = checkConstraintSecurityRisk(spec.constraint);
        if (risk) {
          result.insecureConfigs.push({
            packageName: spec.packageName,
            declaredConstraint: spec.constraint,
            reason: risk,
            line: lineNo,
          });
        }
      }
    }
  };

  for (let i = 0; i < lines.length; i += 1) {
    const lineNo = i + 1;
    const rawLine = lines[i];
    // Strip hash comments only outside quotes (basic state check)
    let stripped = '';
    let inQuote: string | null = null;
    for (let c = 0; c < rawLine.length; c += 1) {
      const ch = rawLine[c];
      if (!inQuote && (ch === '"' || ch === "'")) inQuote = ch;
      else if (inQuote === ch) inQuote = null;
      else if (!inQuote && ch === '#') break;
      stripped += ch;
    }
    const line = stripped.trim();
    if (!line) continue;

    if (inArrayKey) {
      arrayBuffer += ' ' + line;
      if (line.includes(']')) {
        const isDev = /dev|test/i.test(inArrayKey) || currentSection.includes('optional-dependencies');
        const isOpt = currentSection.includes('optional-dependencies');
        flushPep508Array(arrayBuffer, arrayLineStart, isDev, isOpt);
        inArrayKey = null;
        arrayBuffer = '';
      }
      continue;
    }

    const secMatch = line.match(/^\[+([^\]]+)\]+$/);
    if (secMatch) {
      currentSection = secMatch[1].trim().toLowerCase();
      if (currentSection.startsWith('tool.poetry')) result.packageManagerHint = 'poetry';
      continue;
    }

    const kvMatch = line.match(/^([A-Za-z0-9_."'-]+)\s*=\s*(.+)$/);
    if (!kvMatch) continue;
    const rawKey = kvMatch[1].replace(/^["']|["']$/g, '').trim();
    const rawVal = kvMatch[2].trim();

    if (currentSection === 'project' && rawKey === 'name') {
      result.packageName = rawVal.replace(/^["']|["']$/g, '');
      continue;
    }

    if (currentSection === 'project' && rawKey === 'requires-python') {
      result.engines['python'] = rawVal.replace(/^["']|["']$/g, '');
      continue;
    }

    if (
      (currentSection === 'project' && rawKey === 'dependencies') ||
      currentSection === 'project.optional-dependencies'
    ) {
      if (rawVal.startsWith('[')) {
        if (rawVal.includes(']')) {
          flushPep508Array(
            rawVal,
            lineNo,
            /dev|test/i.test(rawKey),
            currentSection === 'project.optional-dependencies',
          );
        } else {
          inArrayKey = rawKey;
          arrayLineStart = lineNo;
          arrayBuffer = rawVal;
        }
      }
      continue;
    }

    if (
      currentSection === 'tool.poetry.dependencies' ||
      currentSection.startsWith('tool.poetry.group.') ||
      currentSection === 'tool.poetry.dev-dependencies'
    ) {
      if (rawKey.toLowerCase() === 'python') {
        result.engines['python'] = rawVal.replace(/^["']|["']$/g, '');
        continue;
      }
      const pkg = normalizePypiPackageName(rawKey);
      let verSpec = rawVal.replace(/^["']|["']$/g, '');
      if (rawVal.startsWith('{')) {
        const vm = rawVal.match(/version\s*=\s*["']([^"']+)["']/);
        verSpec = vm ? vm[1] : '*';
      }
      const isDev = currentSection.includes('dev');
      result.dependencies.push({
        packageName: pkg,
        ecosystem: 'pypi',
        declaredConstraint: verSpec,
        dependencyType: isDev ? 'devDependencies' : 'dependencies',
        isDev,
        isOptional: false,
        manifestPath: filePath,
        line: lineNo,
      });
    }
  }

  if (inArrayKey) {
    result.valid = false;
    result.parseError = `Unclosed TOML dependency array "${inArrayKey}" starting on line ${arrayLineStart}.`;
  }

  return result;
}

export function isManifestFilename(filePath: string): boolean {
  const base = path.posix.basename(filePath.replace(/\\/g, '/')).toLowerCase();
  return (
    base === 'package.json' ||
    base === 'requirements.txt' ||
    /^requirements[-_.].+\.txt$/i.test(base) ||
    base === 'pyproject.toml'
  );
}

export function parseDependencyManifest(filePath: string, content: string): ParsedManifestResult | null {
  const base = path.posix.basename(filePath.replace(/\\/g, '/')).toLowerCase();
  if (base === 'package.json') return parsePackageJsonManifest(filePath, content);
  if (base === 'requirements.txt' || /^requirements[-_.].+\.txt$/i.test(base)) {
    return parseRequirementsTxtManifest(filePath, content);
  }
  if (base === 'pyproject.toml') return parsePyprojectTomlManifest(filePath, content);
  return null;
}
