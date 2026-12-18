import type { DependencyRuleDefinition } from './types.ts';

export const DEPENDENCY_ENGINE_VERSION = '2026.12-dep-v5';

export const DEPENDENCY_RULES: readonly DependencyRuleDefinition[] = [
  {
    ruleId: 'DEP-VULN-001',
    version: '5.0.0',
    title: 'Direct dependency resolved to version affected by security advisory',
    category: 'vulnerability',
    description:
      'A direct package resolved version satisfies an affected semver/ecosystem range from verified security advisory data.',
    applicableEcosystems: ['npm', 'pypi'],
    severity: 'high',
    detectionMethod: 'advisory_range_match',
    requiredEvidence: 'Verified advisory identifier and exact version range match against resolved direct dependency version.',
    baseConfidence: 0.95,
    explanation:
      'Resolved dependency version falls inside a documented vulnerable range with a known security advisory.',
    remediationGuidance:
      'Upgrade the direct dependency to the lowest compatible non-major fixed version after reviewing changelog compatibility.',
    repairEligible: true,
    repairRisk: 'medium',
    suggestedTransformation: 'Update manifest constraint and regenerate lockfile to a non-vulnerable fixed release.',
  },
  {
    ruleId: 'DEP-TRANSITIVE-001',
    version: '5.0.0',
    title: 'Transitive dependency affected by security advisory',
    category: 'vulnerability',
    description:
      'A transitive lockfile dependency matches a verified security advisory range; includes resolved parent dependency chain.',
    applicableEcosystems: ['npm', 'pypi'],
    severity: 'high',
    detectionMethod: 'advisory_range_match',
    requiredEvidence: 'Verified advisory match and verified lockfile dependency path from a direct dependency.',
    baseConfidence: 0.91,
    explanation:
      'An indirect dependency pulled into the lockfile tree is vulnerable; updating often requires upgrading its parent or applying overrides.',
    remediationGuidance:
      'Upgrade the direct parent dependency or add an audited `overrides`/`resolutions` pin and validate tests.',
    repairEligible: false,
    repairRisk: 'manual_only',
    suggestedTransformation: 'Upgrade parent package or declare compatibility-checked override to fixed version.',
  },
  {
    ruleId: 'DEP-VERSION-001',
    version: '5.0.0',
    title: 'Manifest constraint contradicts resolved lockfile version',
    category: 'version_mismatch',
    description:
      'Resolved version recorded in the lockfile does not satisfy the semver range declared in the project manifest.',
    applicableEcosystems: ['npm', 'pypi'],
    severity: 'medium',
    detectionMethod: 'semver_range_check',
    requiredEvidence: 'Parsed manifest constraint and resolved lockfile version failing range satisfaction check.',
    baseConfidence: 0.96,
    explanation:
      'Out-of-sync manifest and lockfile entries cause non-deterministic installs across CI and developer machines.',
    remediationGuidance:
      'Regenerate the lockfile from the manifest (`npm install` / `yarn install`) so resolved versions satisfy declared bounds.',
    repairEligible: false,
    repairRisk: 'manual_only',
    suggestedTransformation: 'Reconcile lockfile resolution with declared manifest version range.',
  },
  {
    ruleId: 'DEP-LOCK-001',
    version: '5.0.0',
    title: 'Missing lockfile for reproducible dependency resolution',
    category: 'missing_lockfile',
    description:
      'Manifest declares dependencies without a companion lockfile, preventing exact transitive version auditing and deterministic builds.',
    applicableEcosystems: ['npm', 'pypi'],
    severity: 'medium',
    detectionMethod: 'manifest_parser',
    requiredEvidence: 'Valid manifest with dependencies and zero matching lockfiles in workspace directory.',
    baseConfidence: 0.9,
    explanation:
      'Without a lockfile, floating version ranges resolve dynamically at install time and obscure transitive trees.',
    remediationGuidance:
      'Commit a generated lockfile (`package-lock.json`, `yarn.lock`, or pinned requirements) alongside application manifests.',
    repairEligible: false,
    repairRisk: 'manual_only',
    suggestedTransformation: 'Generate and commit lockfile (`npm install --package-lock-only`).',
  },
  {
    ruleId: 'DEP-CONFLICT-001',
    version: '5.0.0',
    title: 'Invalid or conflicting declared dependency constraints',
    category: 'version_conflict',
    description:
      'Manifest declares an invalid version constraint, conflicting duplicate range across dependency sections/manifests, or corrupt syntax.',
    applicableEcosystems: ['npm', 'pypi'],
    severity: 'medium',
    detectionMethod: 'semver_range_check',
    requiredEvidence: 'Unparseable semver/PEP440 constraint or disjoint declared constraints for the same package.',
    baseConfidence: 0.94,
    explanation:
      'Invalid or contradictory dependency ranges cause package manager installation failures or unpredictable hoisting.',
    remediationGuidance:
      'Align package constraints to valid, mutually compatible semver or PEP 440 ranges.',
    repairEligible: false,
    repairRisk: 'manual_only',
    suggestedTransformation: 'Replace invalid or conflicting version specifiers with aligned constraints.',
  },
  {
    ruleId: 'DEP-UNRESOLVED-001',
    version: '5.0.0',
    title: 'Unresolved dependency missing from lockfile or undeclared external import',
    category: 'unresolved_dependency',
    description:
      'A package declared in manifest is missing from the lockfile, or source code imports an external package omitted from manifest dependencies.',
    applicableEcosystems: ['npm', 'pypi'],
    severity: 'medium',
    detectionMethod: 'import_cross_reference',
    requiredEvidence: 'Declared manifest entry missing from present lockfile or resolved ImportGraph external package absent from manifest.',
    baseConfidence: 0.88,
    explanation:
      'Undeclared imports rely accidentally on hoisted transitive dependencies, while missing lockfile entries indicate partial lockfiles.',
    remediationGuidance:
      'Declare directly imported packages explicitly in `package.json` or re-sync the lockfile.',
    repairEligible: false,
    repairRisk: 'manual_only',
    suggestedTransformation: 'Add missing direct dependency or refresh lockfile.',
  },
  {
    ruleId: 'DEP-DUPLICATE-001',
    version: '5.0.0',
    title: 'Multiple incompatible resolved versions of package in dependency tree',
    category: 'duplicate_version',
    description:
      'Lockfile resolves multiple distinct versions (especially differing major versions) of the same dependency.',
    applicableEcosystems: ['npm'],
    severity: 'low',
    detectionMethod: 'dependency_graph',
    requiredEvidence: 'Two or more distinct resolved versions recorded for the same package in lockfile.',
    baseConfidence: 0.89,
    explanation:
      'Duplicate resolved versions inflate bundle size and can break singleton state or `instanceof` checks.',
    remediationGuidance:
      'Harmonize parent dependency constraints to consolidate onto a single compatible version.',
    repairEligible: false,
    repairRisk: 'manual_only',
    suggestedTransformation: 'Deduplicate dependency constraints (`npm dedupe`) or align parent versions.',
  },
  {
    ruleId: 'DEP-CONFIG-001',
    version: '5.0.0',
    title: 'Insecure or unpinned dependency source / wildcard configuration',
    category: 'configuration_risk',
    description:
      'Manifest specifies unencrypted `http://`/`git://` package URLs, unpinned wildcard (`*`/`latest`) constraints, or suspicious path traversal sources.',
    applicableEcosystems: ['npm', 'pypi'],
    severity: 'medium',
    detectionMethod: 'manifest_parser',
    requiredEvidence: 'Manifest dependency constraint using http://, git://, *, latest, or escaping file: path.',
    baseConfidence: 0.92,
    explanation:
      'Unencrypted package URLs risk MITM tampering while unbounded wildcards (`*`, `latest`) bypass version control entirely.',
    remediationGuidance:
      'Pin explicit caret/exact versions over HTTPS/official registry coordinates instead of unencrypted URLs or wildcards.',
    repairEligible: false,
    repairRisk: 'manual_only',
    suggestedTransformation: 'Replace insecure URL or wildcard constraint with HTTPS coordinate / bounded semver range.',
  },
  {
    ruleId: 'DEP-ADVISORY-001',
    version: '5.0.0',
    title: 'Advisory coverage incomplete or lockfile/manifest format unsupported',
    category: 'advisory_coverage',
    description:
      'Advisory feed is unavailable/stale or a repository contains a malformed or unsupported manifest/lockfile format.',
    applicableEcosystems: ['npm', 'pypi', 'unsupported'],
    severity: 'informational',
    detectionMethod: 'lockfile_parser',
    requiredEvidence: 'Advisory status stale/unavailable, invalid JSON/TOML, or unsupported lockfile version/format.',
    baseConfidence: 0.95,
    explanation:
      'Vulnerability checks must explicitly report missing, stale, or unsupported coverage rather than silently claiming dependencies are safe.',
    remediationGuidance:
      'Refresh advisory feeds or provide a supported manifest/lockfile version for full deterministic auditing.',
    repairEligible: false,
    repairRisk: 'manual_only',
    suggestedTransformation: 'Restore fresh advisory feed or convert unsupported lockfile.',
  },
];

export const DEPENDENCY_RULES_BY_ID: ReadonlyMap<string, DependencyRuleDefinition> = new Map(
  DEPENDENCY_RULES.map((r) => [r.ruleId, r]),
);

export function getDependencyRule(ruleId: string): DependencyRuleDefinition {
  const r = DEPENDENCY_RULES_BY_ID.get(ruleId);
  if (!r) throw new Error(`Unknown dependency rule ID: ${ruleId}`);
  return r;
}
