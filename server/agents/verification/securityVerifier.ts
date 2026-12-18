import { parseRawAstProgram, type AstNode } from '../../intelligence/index.ts';
import type { SecurityScanReport } from '../security/types.ts';
import type { DomainCheckResult, FindingComparisonItem, VerificationFinding } from './types.ts';

function walkAst(root: AstNode, visitor: (node: AstNode) => void): void {
  const skip = new Set(['loc', 'start', 'end', 'extra', 'leadingComments', 'trailingComments']);
  function step(n: unknown): void {
    if (!n || typeof n !== 'object') return;
    if (Array.isArray(n)) {
      for (const ch of n) step(ch);
      return;
    }
    const ast = n as AstNode;
    visitor(ast);
    for (const [k, v] of Object.entries(ast)) {
      if (skip.has(k) || !v || typeof v !== 'object') continue;
      step(v);
    }
  }
  step(root);
}

export function verifySecurityForRepair(params: {
  filePath: string;
  repairedContent: string;
  language: string;
  strategyId: string;
  repairedSecurityReport: SecurityScanReport | null;
  comparisonsForFile: FindingComparisonItem[];
  regressionsForFile: VerificationFinding[];
}): DomainCheckResult {
  const evidence: string[] = [];
  const warnings: string[] = [];
  const errors: string[] = [];

  if (!params.repairedSecurityReport) {
    return {
      checked: false,
      passed: false,
      inconclusive: true,
      evidence,
      warnings: ['Independent Security Agent report was unavailable during verification.'],
      errors: [],
    };
  }

  const secComparisons = params.comparisonsForFile.filter((c) => c.agent === 'security');
  const unresolvedSec = secComparisons.filter(
    (c) => c.resolution === 'still_present' || c.resolution === 'partially_resolved',
  );
  if (unresolvedSec.length > 0) {
    errors.push(
      `Security rule(s) still active after repair: ${unresolvedSec.map((u) => u.ruleId).join(', ')}.`,
    );
  }

  const secRegressions = params.regressionsForFile.filter((r) => r.agentName === 'security');
  if (secRegressions.length > 0) {
    errors.push(
      `Repair introduced ${secRegressions.length} new security regression(s): ${secRegressions.map((r) => r.ruleId).join(', ')}.`,
    );
  }

  const { program } = parseRawAstProgram(params.language, params.repairedContent, params.filePath);
  let inconclusive = secComparisons.some((c) => c.resolution === 'inconclusive');

  // Deep rule-specific structural proof (never trust Phase 7 flags)
  for (const comp of secComparisons) {
    if (comp.ruleId === 'SEC-SQLI-001' || comp.ruleId === 'SEC-SQLI-002') {
      if (!program) {
        inconclusive = true;
        warnings.push('Cannot independently verify SQL parameterization because repaired AST failed to parse.');
        continue;
      }
      let hasParameterizedBinding = false;
      let hasCustomOrUnverifiedSanitizer = false;
      walkAst(program, (node) => {
        if (node.type === 'CallExpression') {
          const callee = node['callee'] as AstNode | undefined;
          const prop = callee?.['property'] as AstNode | undefined;
          const mName = prop?.type === 'Identifier' ? String(prop['name']) : '';
          const args = Array.isArray(node['arguments']) ? (node['arguments'] as AstNode[]) : [];
          if ((mName === 'query' || mName === 'execute') && args.length >= 2) {
            const firstSql = args[0];
            const secondParams = args[1];
            if (firstSql?.type === 'StringLiteral' && secondParams?.type === 'ArrayExpression') {
              hasParameterizedBinding = true;
            }
          }
          const cName =
            callee?.type === 'Identifier' ? String(callee['name']).toLowerCase() : '';
          if (cName.includes('clean') || cName.includes('sanitize') || cName.includes('custom')) {
            hasCustomOrUnverifiedSanitizer = true;
          }
        }
      });

      if (hasParameterizedBinding && unresolvedSec.length === 0) {
        evidence.push('Verified parameterized SQL query call with string literal SQL and explicit bound parameter array.');
      } else if (hasCustomOrUnverifiedSanitizer && unresolvedSec.length === 0) {
        inconclusive = true;
        warnings.push('Custom sanitization helper cannot be independently proved safe against SQL injection.');
      } else if (unresolvedSec.length === 0) {
        inconclusive = true;
        warnings.push('Original SQLi rule cleared, but recognizable `.query(sql, [params])` binding pattern was not observed in AST.');
      }
    } else if (comp.ruleId === 'SEC-SECRET-001' || comp.ruleId === 'SEC-SECRET-002') {
      const remainingSecretHits = (params.repairedSecurityReport.findings ?? []).filter(
        (f) => f.filePath === params.filePath && f.category === 'secrets',
      );
      if (remainingSecretHits.length === 0) {
        const usesEnv = /\bprocess\.env\.[A-Z0-9_]+\b/.test(params.repairedContent);
        evidence.push(
          usesEnv
            ? 'Hardcoded credential eliminated and replaced with environment variable lookup (secret redacted).'
            : 'Hardcoded credential no longer present in fresh Security scan (secret redacted).',
        );
      } else {
        errors.push('Hardcoded secret pattern still triggers in fresh Security scan.');
      }
    } else if (comp.ruleId === 'SEC-TLS-001') {
      if (/rejectUnauthorized\s*:\s*false/.test(params.repairedContent)) {
        errors.push('Insecure `rejectUnauthorized: false` remains in repaired source.');
      } else if (/rejectUnauthorized\s*:\s*true/.test(params.repairedContent)) {
        evidence.push('Verified TLS strict verification option (`rejectUnauthorized: true`).');
      } else {
        evidence.push('Verified `rejectUnauthorized: false` flag removal in repaired source.');
      }
    } else if (comp.ruleId === 'SEC-CRYPTO-001') {
      if (/createHash\s*\(\s*['"](?:md5|sha1)['"]\s*\)/.test(params.repairedContent)) {
        errors.push('Weak hash literal (`md5`/`sha1`) remains present.');
      } else {
        evidence.push('Verified weak hash primitive replacement via fresh Security AST re-scan.');
      }
    } else if (comp.ruleId === 'SEC-PATH-001') {
      const hasCanonicalResolve = /\b(?:path\.resolve|fs\.realpath|realpathSync)\b/.test(params.repairedContent);
      const hasBasename = /\bpath\.basename\b/.test(params.repairedContent);
      const hasRawStartsWithOnly = /\.startsWith\s*\(/.test(params.repairedContent) && !hasCanonicalResolve;
      if (hasRawStartsWithOnly) {
        inconclusive = true;
        warnings.push('Raw `.startsWith()` without canonical `path.resolve`/`realpath` is insufficient proof of path containment.');
      } else if ((hasCanonicalResolve || hasBasename) && unresolvedSec.length === 0) {
        evidence.push('Verified canonical path containment / basename normalization around filesystem operation.');
      }
    }
  }

  return {
    checked: true,
    passed: errors.length === 0 && !inconclusive,
    inconclusive,
    evidence,
    warnings,
    errors,
  };
}
