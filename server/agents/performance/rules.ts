import type { PerformanceRuleDefinition } from './types.ts';

export const PERFORMANCE_ENGINE_VERSION = '2026.12-perf-v3';

export const PERFORMANCE_RULES: readonly PerformanceRuleDefinition[] = [
  {
    ruleId: 'PERF-COMPLEXITY-001',
    version: '3.0.0',
    title: 'Unbounded nested loop with super-linear time complexity',
    category: 'complexity',
    description:
      'Nested loops over dynamic collections or non-fixed bounds exhibit quadratic O(n^2) or cubic O(n^3)+ structural scaling.',
    applicableLanguages: ['typescript', 'tsx', 'javascript', 'jsx', 'python'],
    severity: 'medium',
    detectionMethod: 'ast_complexity',
    requiredEvidence: 'AST nesting depth >= 2 excluding small constant bounds (<= 20 iterations).',
    baseConfidence: 0.87,
    explanation:
      'Each outer iteration executes an inner collection traversal, multiplying execution time quadratically or cubically with input size.',
    remediationGuidance:
      'Index the inner dataset into a Map or Set before iterating so lookups execute in O(1) amortized time.',
    repairEligible: true,
    repairRisk: 'medium',
    suggestedTransformation: 'Pre-index inner lookup keys into a Map/Set prior to the outer loop.',
  },
  {
    ruleId: 'PERF-COMPLEXITY-002',
    version: '3.0.0',
    title: 'Multiple sequential linear passes over identical collection',
    category: 'complexity',
    description:
      'Chained or consecutive array passes (e.g. .filter(...).map(...).filter(...) or repeated loops over the same identifier) allocate intermediate arrays and traverse elements multiple times.',
    applicableLanguages: ['typescript', 'tsx', 'javascript', 'jsx'],
    severity: 'low',
    detectionMethod: 'ast_complexity',
    requiredEvidence: 'Three or more chained array iterations or >= 3 sequential loops iterating the same target identifier.',
    baseConfidence: 0.78,
    explanation:
      'Multiple passes allocate transient intermediate arrays and increase GC pressure on large lists.',
    remediationGuidance:
      'Consolidate sequential transformations/aggregations into a single for...of or reduce pass when readability permits.',
    repairEligible: true,
    repairRisk: 'low',
    suggestedTransformation: 'Fuse consecutive loops/chained .filter/.map passes over the same array.',
  },
  {
    ruleId: 'PERF-RECURSION-001',
    version: '3.0.0',
    title: 'Exponential branching recursion or missing identifiable base case',
    category: 'recursion',
    description:
      'Function either invokes itself in two or more un-memoized recursive branches (potential O(2^n)) or lacks an identifiable early termination guard.',
    applicableLanguages: ['typescript', 'tsx', 'javascript', 'jsx', 'python'],
    severity: 'high',
    detectionMethod: 'ast_complexity',
    requiredEvidence: 'AST function body calling itself >= 2 times without memoization, or recursive call with no early conditional return/throw.',
    baseConfidence: 0.89,
    explanation:
      'Exponential recursion recalculates overlapping subproblems repeatedly, while missing base conditions risk stack overflow.',
    remediationGuidance:
      'Add explicit memoization (Map cache) or convert recursive traversal into an iterative dynamic programming loop with clear termination.',
    repairEligible: false,
    repairRisk: 'manual_only',
    suggestedTransformation: 'Convert multi-branch recursion to memoized DP or iterative state loop.',
  },
  {
    ruleId: 'PERF-LOOP-001',
    version: '3.0.0',
    title: 'Repeated linear collection search inside loop',
    category: 'loop_inefficiency',
    description:
      'Array linear scan (.find, .includes, .indexOf, .some, .filter) executes inside an enclosing loop, creating O(n * m) lookup overhead.',
    applicableLanguages: ['typescript', 'tsx', 'javascript', 'jsx'],
    severity: 'medium',
    detectionMethod: 'ast_pattern',
    requiredEvidence: 'AST call to linear search method inside a non-constant loop body.',
    baseConfidence: 0.9,
    explanation:
      'Linear scans inside loops scan the target array from index 0 on every iteration instead of O(1) hash lookup.',
    remediationGuidance:
      'Build a Set (for .includes/.some) or Map (for .find/.filter by key) once before entering the loop.',
    repairEligible: true,
    repairRisk: 'low',
    suggestedTransformation: 'Hoist target array into Set/Map outside the enclosing loop.',
  },
  {
    ruleId: 'PERF-LOOP-002',
    version: '3.0.0',
    title: 'Repeated sorting inside loop iteration',
    category: 'loop_inefficiency',
    description:
      'Invoking Array.prototype.sort() or Python sorted() inside an enclosing loop adds O(m log m) overhead per outer element.',
    applicableLanguages: ['typescript', 'tsx', 'javascript', 'jsx', 'python'],
    severity: 'high',
    detectionMethod: 'ast_pattern',
    requiredEvidence: 'Call to .sort() inside an enclosing loop without small constant bound.',
    baseConfidence: 0.92,
    explanation:
      'Sorting inside a loop repeatedly re-orders collections; invariant data should be sorted once before iterating.',
    remediationGuidance:
      'Hoist invariant sorting before the loop or maintain a pre-sorted/heap structure outside the iteration.',
    repairEligible: false,
    repairRisk: 'high',
    suggestedTransformation: 'Hoist invariant sort operation before the outer loop.',
  },
  {
    ruleId: 'PERF-DB-001',
    version: '3.0.0',
    title: 'Database query executed inside loop or repeated identically',
    category: 'n_plus_one',
    description:
      'A database query/ORM call is executed per loop iteration (potential N+1 query pattern) or an identical query repeats sequentially.',
    applicableLanguages: ['typescript', 'tsx', 'javascript', 'jsx', 'python'],
    severity: 'high',
    detectionMethod: 'ast_call_graph',
    requiredEvidence: 'Database method call inside loop AST (directly or via resolved cross-file helper) or duplicate query calls in one scope.',
    baseConfidence: 0.91,
    explanation:
      'Issuing N separate database round trips linearly inflates tail latency and connection-pool saturation.',
    remediationGuidance:
      'Batch IDs into a single WHERE id IN (...) / $1 = ANY(...) query or JOIN before processing results in memory.',
    repairEligible: false,
    repairRisk: 'manual_only',
    suggestedTransformation: 'Collect lookup keys and execute a single batched IN/$1=ANY query before iterating.',
  },
  {
    ruleId: 'PERF-IO-001',
    version: '3.0.0',
    title: 'Outbound HTTP/API request executed sequentially inside loop',
    category: 'repeated_io',
    description:
      'Repeated network requests (fetch, axios) run inside a loop body, compounding network round-trip latency linearly.',
    applicableLanguages: ['typescript', 'tsx', 'javascript', 'jsx', 'python'],
    severity: 'high',
    detectionMethod: 'ast_call_graph',
    requiredEvidence: 'fetch/axios/requests call enclosed in loop AST (directly or via resolved helper).',
    baseConfidence: 0.9,
    explanation:
      'Sequential per-item HTTP round trips stall request completion proportionally to collection size and risk upstream rate limits.',
    remediationGuidance:
      'Use a bulk endpoint if available or execute independent requests in bounded concurrent batches (e.g. concurrency limit 5).',
    repairEligible: true,
    repairRisk: 'medium',
    suggestedTransformation: 'Replace sequential awaited network calls inside loop with bounded concurrency pool or batch API.',
  },
  {
    ruleId: 'PERF-ASYNC-001',
    version: '3.0.0',
    title: 'Sequential independent await operations serializing latency',
    category: 'async_waterfall',
    description:
      'Consecutive awaited async calls in the same block have no data dependency between them and execute serially instead of concurrently.',
    applicableLanguages: ['typescript', 'tsx', 'javascript', 'jsx'],
    severity: 'medium',
    detectionMethod: 'ast_data_dependency',
    requiredEvidence: 'Two or more adjacent awaited statements whose RHS expressions do not reference bindings from prior awaited statements.',
    baseConfidence: 0.85,
    explanation:
      'Serializing independent async tasks sums their latencies instead of running them concurrently in the max duration.',
    remediationGuidance:
      'Run independent async operations concurrently with Promise.all([...]).',
    repairEligible: true,
    repairRisk: 'low',
    suggestedTransformation: 'Combine independent consecutive await declarations into const [a, b] = await Promise.all([...]).',
  },
  {
    ruleId: 'PERF-ARRAY-001',
    version: '3.0.0',
    title: 'Quadratic array accumulation via spread or concat inside loop',
    category: 'array_operation',
    description:
      'Reassigning an array via [...arr, item] or arr.concat(item) on each loop iteration copies the full prefix repeatedly (O(n^2) memory writes).',
    applicableLanguages: ['typescript', 'tsx', 'javascript', 'jsx'],
    severity: 'medium',
    detectionMethod: 'ast_pattern',
    requiredEvidence: 'Loop body reassigning arr = [...arr, ...] or arr = arr.concat(...).',
    baseConfidence: 0.92,
    explanation:
      'Copying the accumulated array on every iteration turns linear O(n) accumulation into O(n^2) allocations.',
    remediationGuidance:
      'Mutate a local accumulator via arr.push(...) (or flatMap) inside the loop and copy once if immutability is needed.',
    repairEligible: true,
    repairRisk: 'low',
    suggestedTransformation: 'Replace acc = [...acc, item] inside loop with acc.push(item).',
  },
  {
    ruleId: 'PERF-BLOCKING-001',
    version: '3.0.0',
    title: 'Synchronous filesystem or subprocess call in server request path',
    category: 'blocking_io',
    description:
      'Blocking *Sync I/O call executed inside server/route/API handler blocks the single-threaded Node.js event loop for all concurrent requests.',
    applicableLanguages: ['typescript', 'tsx', 'javascript', 'jsx'],
    severity: 'high',
    detectionMethod: 'ast_pattern',
    requiredEvidence: 'readFileSync/writeFileSync/execSync/statSync inside non-CLI server/handler context.',
    baseConfidence: 0.89,
    explanation:
      'Blocking the Node.js event loop stalls concurrent API handlers until the synchronous OS call completes.',
    remediationGuidance:
      'Switch to async fs/promises APIs (await readFile/writeFile/stat) or async child_process helpers inside server handlers.',
    repairEligible: true,
    repairRisk: 'low',
    suggestedTransformation: 'Replace blocking *Sync API with async fs/promises equivalent and await.',
  },
  {
    ruleId: 'PERF-MEMORY-001',
    version: '3.0.0',
    title: 'Potential unbounded memory growth, uncleaned timer/listener, or large buffered I/O',
    category: 'memory_resource',
    description:
      'Detected unbounded collection push at module scope, registerListener/setInterval without clear/remove call in module, or full file buffer loading inside server route.',
    applicableLanguages: ['typescript', 'tsx', 'javascript', 'jsx'],
    severity: 'low',
    detectionMethod: 'ast_pattern',
    requiredEvidence: 'Timer/listener registration without corresponding cleanup symbol or unbounded module-level collection accumulation.',
    baseConfidence: 0.72,
    explanation:
      'Retained event listeners, intervals, or uncapped caches can gradually increase heap footprint under sustained server traffic.',
    remediationGuidance:
      'Pair addEventListener/setInterval with cleanup hooks, bound caches with a max size, or stream large files instead of full buffering.',
    repairEligible: false,
    repairRisk: 'manual_only',
    suggestedTransformation: 'Add bounded capacity eviction, stream piping, or explicit cleanup lifecycle hook.',
  },
  {
    ruleId: 'PERF-STRING-001',
    version: '3.0.0',
    title: 'Repeated string concatenation, JSON round-trip cloning, or regex compilation in loop',
    category: 'string_object',
    description:
      'Detected JSON.parse(JSON.stringify(...)) serialization cloning, loop string += concatenation, or new RegExp() instantiation inside a loop.',
    applicableLanguages: ['typescript', 'tsx', 'javascript', 'jsx'],
    severity: 'medium',
    detectionMethod: 'ast_pattern',
    requiredEvidence: 'JSON.parse(JSON.stringify(...)) call, loop += string accumulator, or new RegExp() inside a loop.',
    baseConfidence: 0.88,
    explanation:
      'Repeated serialization/regex compilation or loop concatenation wastes CPU cycles and allocates transient heap objects.',
    remediationGuidance:
      'Use structuredClone(), push string parts to an array and .join(""), or hoist constant RegExp compilation outside the loop.',
    repairEligible: true,
    repairRisk: 'low',
    suggestedTransformation: 'Hoist RegExp out of loop, replace JSON clone with structuredClone(), or join string chunks.',
  },
];

export const PERFORMANCE_RULES_BY_ID: ReadonlyMap<string, PerformanceRuleDefinition> = new Map(
  PERFORMANCE_RULES.map((r) => [r.ruleId, r]),
);

export function getPerformanceRule(ruleId: string): PerformanceRuleDefinition {
  const r = PERFORMANCE_RULES_BY_ID.get(ruleId);
  if (!r) throw new Error(`Unknown performance rule ID: ${ruleId}`);
  return r;
}
