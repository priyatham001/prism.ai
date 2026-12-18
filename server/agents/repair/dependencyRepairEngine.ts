import path from 'node:path';
import type { UnifiedCoordinatorFinding } from '../coordinator/types.ts';
import { assessUpgradeCompatibility } from '../dependency/index.ts';
import { computeSha256 } from './astRepairEngine.ts';
import type { RepairPatchOperation } from './types.ts';

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export type DependencyRepairBuildResult =
  | {
      strategyId: 'REP-DEP-MANIFEST';
      operations: RepairPatchOperation[];
      explanation: string;
    }
  | {
      strategyId: null;
      reason: string;
    };

export function tryBuildDependencyRepair(params: {
  finding: UnifiedCoordinatorFinding;
  filePath: string;
  content: string;
}): DependencyRepairBuildResult {
  const { finding, filePath, content } = params;
  const baseName = path.posix.basename(filePath.replace(/\\/g, '/')).toLowerCase();
  const isPkgJson = baseName === 'package.json';
  const isReqTxt = baseName === 'requirements.txt' || /^requirements[-_.].+\.txt$/i.test(baseName);

  if (finding.ruleId === 'DEP-TRANSITIVE-001') {
    return {
      strategyId: null,
      reason:
        'Manual review required: transitive vulnerabilities cannot be safely patched via direct manifest editing without updating parent constraints or overrides.',
    };
  }

  if (finding.ruleId !== 'DEP-VULN-001') {
    return {
      strategyId: null,
      reason: `Dependency rule "${finding.ruleId}" requires manual lockfile or configuration reconciliation.`,
    };
  }

  if (!isPkgJson && !isReqTxt) {
    return {
      strategyId: null,
      reason: `Unsupported manifest/lockfile target "${filePath}" for automatic dependency rewrite.`,
    };
  }

  const pkgName = finding.packageName;
  const fixedVersion = finding.fixedVersion;
  if (!pkgName || !fixedVersion || fixedVersion.toLowerCase() === 'latest') {
    return {
      strategyId: null,
      reason: 'Insufficient advisory evidence: no verified safe target version is available.',
    };
  }

  const ecosystem = isReqTxt ? 'pypi' : 'npm';
  let declaredConstraint: string | null = null;
  let currentResolved: string | null = null;

  // Inspect actual current manifest file rather than stale finding text
  if (isPkgJson) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(content);
    } catch {
      return { strategyId: null, reason: 'Manifest JSON is malformed and cannot be automatically upgraded.' };
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { strategyId: null, reason: 'Invalid package.json root object.' };
    }
    const obj = parsed as Record<string, unknown>;
    for (const sec of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) {
      const blk = obj[sec];
      if (blk && typeof blk === 'object' && !Array.isArray(blk)) {
        const val = (blk as Record<string, unknown>)[pkgName];
        if (typeof val === 'string') {
          declaredConstraint = val;
          break;
        }
      }
    }
    if (!declaredConstraint) {
      return {
        strategyId: null,
        reason: `Package "${pkgName}" is not directly declared in ${filePath}.`,
      };
    }

    const verMatch = finding.title.match(/@([^\s(]+)/);
    currentResolved = verMatch?.[1] ?? declaredConstraint.replace(/^[\^~>=<\s]+/, '');

    const compat = assessUpgradeCompatibility({
      ecosystem: 'npm',
      isDirect: true,
      declaredConstraint,
      resolvedVersion: currentResolved,
      fixedVersion,
    });

    if (!compat.repairEligible) {
      return {
        strategyId: null,
        reason: `Manual review required: ${compat.rationale}`,
      };
    }

    const prefix = declaredConstraint.trim().startsWith('~') ? '~' : '^';
    const nextSpec = `${prefix}${fixedVersion}`;
    const propRe = new RegExp(`("${escapeRegExp(pkgName)}"\\s*:\\s*")([^"]+)(")`, 'm');
    const match = propRe.exec(content);
    if (!match || match.index === undefined) {
      return { strategyId: null, reason: `Could not locate exact JSON property entry for "${pkgName}".` };
    }

    const valueStart = match.index + match[1].length;
    const valueEnd = valueStart + match[2].length;
    const lineNum = content.slice(0, valueStart).split(/\r?\n/).length;
    const op: RepairPatchOperation = {
      opId: `op-${computeSha256(`REP-DEP-MANIFEST::${filePath}::${valueStart}:${valueEnd}`).slice(0, 12)}`,
      filePath,
      startOffset: valueStart,
      endOffset: valueEnd,
      startLine: lineNum,
      endLine: lineNum,
      originalText: match[2],
      originalTextSha256: computeSha256(match[2]),
      replacementText: nextSpec,
      astNodeType: 'JsonDependencySpec',
    };

    return {
      strategyId: 'REP-DEP-MANIFEST',
      operations: [op],
      explanation: `Upgrade ${pkgName} in ${filePath} from ${match[2]} to advisory-fixed version ${nextSpec}.`,
    };
  }

  // requirements*.txt exact line byte match
  const lines = content.split(/\r?\n/);
  let runningOffset = 0;
  const reqRe = new RegExp(`^(\\s*${escapeRegExp(pkgName)}(?:\\[[^\\]]+\\])?\\s*(?:==|>=|<=|~=|!=|>|<)\\s*)([^\\s#;]+)`, 'i');
  for (let idx = 0; idx < lines.length; idx += 1) {
    const ln = lines[idx];
    const m = reqRe.exec(ln);
    if (m) {
      declaredConstraint = m[2];
      const compat = assessUpgradeCompatibility({
        ecosystem: 'pypi',
        isDirect: true,
        declaredConstraint: `==${declaredConstraint}`,
        resolvedVersion: declaredConstraint,
        fixedVersion,
      });
      if (!compat.repairEligible) {
        return { strategyId: null, reason: `Manual review required: ${compat.rationale}` };
      }
      const startOffset = runningOffset + m[1].length;
      const endOffset = startOffset + m[2].length;
      const op: RepairPatchOperation = {
        opId: `op-${computeSha256(`REP-DEP-MANIFEST::${filePath}::${startOffset}:${endOffset}`).slice(0, 12)}`,
        filePath,
        startOffset,
        endOffset,
        startLine: idx + 1,
        endLine: idx + 1,
        originalText: m[2],
        originalTextSha256: computeSha256(m[2]),
        replacementText: fixedVersion,
        astNodeType: 'RequirementsPin',
      };
      return {
        strategyId: 'REP-DEP-MANIFEST',
        operations: [op],
        explanation: `Update Python requirement ${pkgName} from ${m[2]} to ${fixedVersion} in ${filePath}.`,
      };
    }
    runningOffset += ln.length + (content[runningOffset + ln.length] === '\r' ? 2 : 1);
  }

  return {
    strategyId: null,
    reason: `Could not match pinned "${pkgName}" line in ${filePath} for safe upgrade.`,
  };
}
