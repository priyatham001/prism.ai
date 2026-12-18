import type { QualityRuleDefinition } from './types.ts';

export const QUALITY_ENGINE_VERSION = '2026.12-qual-v4';

export const QUALITY_RULES: readonly QualityRuleDefinition[] = [
  {
    ruleId: 'QUAL-ERR-001',
    version: '4.0.0',
    title: 'Empty or swallowed error-handling block',
    category: 'error_handling',
    description:
      'Try/catch handler either contains an empty catch block or catches an error binding without logging, wrapping, or rethrowing.',
    applicableLanguages: ['typescript', 'tsx', 'javascript', 'jsx', 'python'],
    severity: 'high',
    detectionMethod: 'ast_structural',
    requiredEvidence: 'CatchClause with zero executable statements or an unreferenced caught error parameter.',
    baseConfidence: 0.93,
    explanation:
      'Silently swallowing exceptions masks runtime failures, corrupts application state, and turns production bugs into silent misbehavior.',
    remediationGuidance:
      'Log structured failure context, return an explicit error result, or wrap and rethrow the caught error.',
    repairEligible: true,
    repairRisk: 'low',
    suggestedRefactoring: 'Handle, log, or rethrow the caught error explicitly inside the catch block.',
  },
  {
    ruleId: 'QUAL-CMPLX-001',
    version: '4.0.0',
    title: 'High cyclomatic complexity or excessive control-flow nesting',
    category: 'complexity_nesting',
    description:
      'Function contains excessive branching paths (cyclomatic complexity >= 11) or deeply nested blocks (nesting depth >= 4).',
    applicableLanguages: ['typescript', 'tsx', 'javascript', 'jsx', 'python'],
    severity: 'medium',
    detectionMethod: 'ast_complexity',
    requiredEvidence: 'Measured AST cyclomatic complexity >= 11 or nesting depth >= 4 (excluding flat else-if ladders).',
    baseConfidence: 0.91,
    explanation:
      'High branch density and deep indentation exponentially increase cognitive load and defect probability during edits.',
    remediationGuidance:
      'Apply guard clauses (early returns) to flatten nesting and extract cohesive helper functions for distinct branches.',
    repairEligible: false,
    repairRisk: 'manual_only',
    suggestedRefactoring: 'Invert conditions into early returns and extract sub-branches into single-purpose helpers.',
  },
  {
    ruleId: 'QUAL-MOD-001',
    version: '4.0.0',
    title: 'Oversized unit, excessive parameter list, or monolithic module',
    category: 'modularity_coupling',
    description:
      'Function exceeds 65 lines, accepts 6+ positional parameters, or module exceeds 450 source lines without decomposition.',
    applicableLanguages: ['typescript', 'tsx', 'javascript', 'jsx', 'python'],
    severity: 'medium',
    detectionMethod: 'ast_structural',
    requiredEvidence: 'Function line span >= 65, parameter count >= 6, or non-empty module lines >= 450.',
    baseConfidence: 0.88,
    explanation:
      'Monolithic functions and wide positional signatures mix unrelated responsibilities and are fragile to test or extend.',
    remediationGuidance:
      'Group positional parameters into a typed options interface and split cohesive responsibilities into focused functions/modules.',
    repairEligible: false,
    repairRisk: 'manual_only',
    suggestedRefactoring: 'Introduce a named options parameter object and decompose sub-tasks into smaller exports.',
  },
  {
    ruleId: 'QUAL-DUP-001',
    version: '4.0.0',
    title: 'Structurally duplicated logic across functions',
    category: 'duplication',
    description:
      'Two or more non-trivial function/method bodies share identical normalized AST structure after masking local identifiers and literals.',
    applicableLanguages: ['typescript', 'tsx', 'javascript', 'jsx'],
    severity: 'medium',
    detectionMethod: 'ast_duplication',
    requiredEvidence: 'Normalized AST structural hash collision across distinct functions (>= 6 statements and >= 45 AST nodes).',
    baseConfidence: 0.9,
    explanation:
      'Copy-pasted logic forces bug fixes and rule changes to be applied in multiple places, creating divergence bugs.',
    remediationGuidance:
      'Extract the shared algorithm into a single parameterized helper function imported by each call site.',
    repairEligible: true,
    repairRisk: 'medium',
    suggestedRefactoring: 'Extract shared function into a reusable helper and replace duplicate definitions with calls.',
  },
  {
    ruleId: 'QUAL-TYPE-001',
    version: '4.0.0',
    title: 'Weak TypeScript type safety (explicit any, double cast, or TS suppression)',
    category: 'type_safety',
    description:
      'TypeScript source uses explicit `any` type annotations/casts, unsafe `as unknown as` assertions, or `@ts-ignore` / `@ts-nocheck` directives.',
    applicableLanguages: ['typescript', 'tsx'],
    severity: 'medium',
    detectionMethod: 'ast_type_analysis',
    requiredEvidence: 'TSAnyKeyword, nested double TSAsExpression through unknown, or @ts-ignore/@ts-nocheck comment.',
    baseConfidence: 0.92,
    explanation:
      'Bypassing the TypeScript type checker hides API contract mismatches and nullability bugs until runtime.',
    remediationGuidance:
      'Replace `any` with `unknown` + runtime narrowing or explicit domain interfaces; use `@ts-expect-error` with rationale only if unavoidable.',
    repairEligible: true,
    repairRisk: 'low',
    suggestedRefactoring: 'Replace `any` with `unknown` and narrow with type guards or concrete interface definitions.',
  },
  {
    ruleId: 'QUAL-DEAD-001',
    version: '4.0.0',
    title: 'Unreachable statement or unused non-exported function',
    category: 'dead_code',
    description:
      'Executable statement follows an unconditional return/throw/break/continue in the same block, or an internal non-exported function has zero references in its file.',
    applicableLanguages: ['typescript', 'tsx', 'javascript', 'jsx'],
    severity: 'low',
    detectionMethod: 'ast_structural',
    requiredEvidence: 'Statement after terminating control-flow statement (non-hoisted) or internal function identifier appearing only at declaration.',
    baseConfidence: 0.94,
    explanation:
      'Dead branches and unreferenced helpers bloat bundles, mislead readers about control flow, and accumulate bitrot.',
    remediationGuidance:
      'Remove unreachable code after control-flow exits and delete or export unused internal helper functions.',
    repairEligible: true,
    repairRisk: 'low',
    suggestedRefactoring: 'Delete dead statements after early returns or remove unreferenced local helpers.',
  },
  {
    ruleId: 'QUAL-CYCLE-001',
    version: '4.0.0',
    title: 'Circular runtime import dependency cycle',
    category: 'modularity_coupling',
    description:
      'Two or more modules form a closed runtime dependency loop (`A -> B -> ... -> A`) across non-type imports.',
    applicableLanguages: ['typescript', 'tsx', 'javascript', 'jsx'],
    severity: 'high',
    detectionMethod: 'graph_coupling',
    requiredEvidence: 'Directed cycle across Phase 1 ImportGraph `resolved_internal` non-type edges.',
    baseConfidence: 0.96,
    explanation:
      'Runtime module cycles trigger partial module evaluation (`undefined` exports), fragile initialization ordering, and tight architectural coupling.',
    remediationGuidance:
      'Extract shared types/constants into a lower-level module or use `import type` / dependency inversion to break the runtime edge.',
    repairEligible: false,
    repairRisk: 'manual_only',
    suggestedRefactoring: 'Move shared contracts into a leaf module or convert type-only dependencies to `import type`.',
  },
  {
    ruleId: 'QUAL-VAR-001',
    version: '4.0.0',
    title: 'Legacy `var` binding or never-reassigned `let` declaration',
    category: 'maintainability',
    description:
      'Code uses function-scoped `var` (prone to hoisting bugs) or declares `let` for a variable that is initialized and never reassigned.',
    applicableLanguages: ['typescript', 'tsx', 'javascript', 'jsx'],
    severity: 'low',
    detectionMethod: 'ast_structural',
    requiredEvidence: 'VariableDeclaration with kind === "var", or initialized local `let` with zero AssignmentExpression/UpdateExpression targets.',
    baseConfidence: 0.89,
    explanation:
      'Function-scoped `var` leaks across blocks and loops, while unnecessary `let` obscures whether a binding is intended to mutate.',
    remediationGuidance:
      'Use `const` by default for non-reassigned bindings and `let` only when reassignment is required.',
    repairEligible: true,
    repairRisk: 'low',
    suggestedRefactoring: 'Convert `var` and invariant `let` bindings to `const`.',
  },
  {
    ruleId: 'QUAL-DEBUG-001',
    version: '4.0.0',
    title: 'Debug artifacts (`debugger`, production `console.log`, or TODO/FIXME debt)',
    category: 'debug_debt',
    description:
      'Source file contains `debugger` statements, unstructured `console.log`/`console.debug` in non-CLI modules, or unresolved `TODO`/`FIXME`/`HACK` comments.',
    applicableLanguages: ['typescript', 'tsx', 'javascript', 'jsx', 'python'],
    severity: 'low',
    detectionMethod: 'ast_structural',
    requiredEvidence: 'DebuggerStatement, console.log/debug in application code, or explicit TODO/FIXME/HACK marker comment.',
    baseConfidence: 0.86,
    explanation:
      'Leftover debug statements leak operational noise or halt execution, while deferred FIXME/HACK comments signal incomplete invariants.',
    remediationGuidance:
      'Remove `debugger` and temporary `console.log` statements or switch to a structured logger, and resolve or ticket TODO/FIXME items.',
    repairEligible: true,
    repairRisk: 'low',
    suggestedRefactoring: 'Remove stray debug statements and replace temporary console logs with structured logging.',
  },
  {
    ruleId: 'QUAL-NAMING-001',
    version: '4.0.0',
    title: 'Class naming violation or inner-scope variable shadowing',
    category: 'naming_conventions',
    description:
      'Class identifier fails PascalCase convention or an inner block/callback redeclares a variable name already bound in an enclosing scope.',
    applicableLanguages: ['typescript', 'tsx', 'javascript', 'jsx'],
    severity: 'low',
    detectionMethod: 'ast_structural',
    requiredEvidence: 'ClassDeclaration name not starting with A-Z, or nested binding shadowing an outer parameter/variable.',
    baseConfidence: 0.85,
    explanation:
      'Variable shadowing silently hides outer state inside nested callbacks, causing subtle wrong-variable bugs.',
    remediationGuidance:
      'Rename classes to PascalCase and give inner variables/parameters distinct descriptive names.',
    repairEligible: false,
    repairRisk: 'manual_only',
    suggestedRefactoring: 'Rename shadowed inner binding or rename class identifier to PascalCase.',
  },
];

export const QUALITY_RULES_BY_ID: ReadonlyMap<string, QualityRuleDefinition> = new Map(
  QUALITY_RULES.map((r) => [r.ruleId, r]),
);

export function getQualityRule(ruleId: string): QualityRuleDefinition {
  const r = QUALITY_RULES_BY_ID.get(ruleId);
  if (!r) throw new Error(`Unknown quality rule ID: ${ruleId}`);
  return r;
}
