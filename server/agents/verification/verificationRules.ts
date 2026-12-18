import type { VerificationRuleDefinition } from './types.ts';

export const VERIFICATION_ENGINE_VERSION = '2026.12-verify-v8';
export const VERIFICATION_VERDICT_RULE_VERSION = '8.0.0-strict-deterministic';

export const VERIFICATION_RULES: readonly VerificationRuleDefinition[] = [
  {
    ruleId: 'VER-SEC-SQLI',
    version: '8.0.0',
    domain: 'security',
    targetFindingRuleIds: ['SEC-SQLI-001', 'SEC-SQLI-002'],
    description: 'Verify SQL query parameterization replaces unsafe concatenation without custom wrapper ambiguity.',
    requiredChecks: ['Fresh Security scan SQLi absence', 'AST .query/.execute array binding proof'],
  },
  {
    ruleId: 'VER-SEC-SECRET',
    version: '8.0.0',
    domain: 'security',
    targetFindingRuleIds: ['SEC-SECRET-001', 'SEC-SECRET-002'],
    description: 'Confirm hardcoded credential removal and environment-variable usage without exposing secret text.',
    requiredChecks: ['Fresh Secret scan zero matches', 'Config lookup or redacted evidence absence'],
  },
  {
    ruleId: 'VER-SEC-TLS',
    version: '8.0.0',
    domain: 'security',
    targetFindingRuleIds: ['SEC-TLS-001'],
    description: 'Verify TLS certificate validation option is enforced safely.',
    requiredChecks: ['AST rejectUnauthorized: false removal', 'Fresh Security TLS rule clean'],
  },
  {
    ruleId: 'VER-SEC-CRYPTO',
    version: '8.0.0',
    domain: 'security',
    targetFindingRuleIds: ['SEC-CRYPTO-001'],
    description: 'Verify weak cryptographic primitive literal replaced by SHA-256+.',
    requiredChecks: ['AST createHash argument upgrade verification', 'Fresh Security crypto rule clean'],
  },
  {
    ruleId: 'VER-SEC-PATH',
    version: '8.0.0',
    domain: 'security',
    targetFindingRuleIds: ['SEC-PATH-001'],
    description: 'Verify canonical path resolution & containment boundary around filesystem sink.',
    requiredChecks: ['Canonical root check (realpath/resolve)', 'Fresh Security traversal rule clean'],
  },
  {
    ruleId: 'VER-PERF-GEN',
    version: '8.0.0',
    domain: 'performance',
    targetFindingRuleIds: ['PERF-STRING-001', 'PERF-ARRAY-001', 'PERF-ASYNC-001', 'PERF-COMPLEXITY-001'],
    description: 'Confirm inefficient performance pattern eliminated without raising estimated complexity.',
    requiredChecks: ['Fresh Performance re-scan resolved', 'Complexity profile non-degradation'],
  },
  {
    ruleId: 'VER-QUAL-GEN',
    version: '8.0.0',
    domain: 'quality',
    targetFindingRuleIds: ['QUAL-VAR-001', 'QUAL-DEAD-001', 'QUAL-DEBUG-001', 'QUAL-TYPE-001', 'QUAL-ERR-001'],
    description: 'Confirm quality repair preserves syntax, type safety, scope invariants, and introduces zero quality defects.',
    requiredChecks: ['Fresh Quality re-scan resolved', 'Type-safety / control-flow check'],
  },
  {
    ruleId: 'VER-DEP-GEN',
    version: '8.0.0',
    domain: 'dependency',
    targetFindingRuleIds: ['DEP-VULN-001', 'DEP-TRANSITIVE-001'],
    description: 'Verify both manifest AND lockfile versions clear verified vulnerability advisory ranges.',
    requiredChecks: ['Fresh Dependency scan resolution', 'Lockfile consistency check', 'Fresh advisory range exclusion'],
  },
  {
    ruleId: 'VER-INTEGRITY-001',
    version: '8.0.0',
    domain: 'integrity',
    targetFindingRuleIds: [],
    description: 'Verify workspace ownership, approval state, baseline/repaired hashes, and zero unauthorized edits.',
    requiredChecks: ['Workspace owner check', 'Fresh SHA-256 hash comparison', 'Unexpected diff detection'],
  },
  {
    ruleId: 'VER-REGRESSION-001',
    version: '8.0.0',
    domain: 'regression',
    targetFindingRuleIds: [],
    description: 'Detect newly introduced security, performance, quality, dependency, or parse regressions.',
    requiredChecks: ['Pre/post finding diff', 'Parse error delta', 'Unexpected file delta'],
  },
  {
    ruleId: 'VER-SYNTAX-001',
    version: '8.0.0',
    domain: 'syntax',
    targetFindingRuleIds: [],
    description: 'Independently re-parse repaired JS/TS/JSX/TSX/JSON/Python files.',
    requiredChecks: ['Fresh Babel/JSON parser verification'],
  },
  {
    ruleId: 'VER-TEST-001',
    version: '8.0.0',
    domain: 'tests',
    targetFindingRuleIds: [],
    description: 'Execute allowlisted tests in isolated temporary sandbox with sanitized env and compare against baseline.',
    requiredChecks: ['Isolated directory copy', 'Timeout & output cap enforcement', 'Baseline vs repaired comparison'],
  },
];

const RULE_BY_ID = new Map(VERIFICATION_RULES.map((r) => [r.ruleId, r]));

export function getVerificationRulesForTargetRule(targetRuleId: string): VerificationRuleDefinition[] {
  return VERIFICATION_RULES.filter((r) => r.targetFindingRuleIds.includes(targetRuleId));
}

export function getVerificationRuleById(ruleId: string): VerificationRuleDefinition | undefined {
  return RULE_BY_ID.get(ruleId);
}
