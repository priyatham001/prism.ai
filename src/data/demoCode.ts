/**
 * Prompt ID: PRISM-PROMPT-ANTIGRAVITY-001
 * Demo Code Sample & Expected Multi-Agent Findings (Priyatham - Team CodeCatalysts)
 * Vulnerable Python snippet intentionally demonstrating Security (3), Performance (2),
 * and Code Quality (3) issues for Hackoverflow 2K26 (PS-004).
 */

export type DemoAgentCategory = 'security' | 'performance' | 'quality';
export type DemoSeverity = 'critical' | 'high' | 'medium' | 'low';

export interface DemoReviewFinding {
  id: string;
  agent: DemoAgentCategory;
  severity: DemoSeverity;
  confidence: number;
  title: string;
  file: string;
  line: number;
  lineEnd: number;
  evidence: string;
  explanation: string;
  fix: string;
}

export const DEMO_FILE_NAME = 'backend/orders_service.py';

export const DEMO_PYTHON_CODE = [
  'import sqlite3',
  '',
  '# WARNING: Intentionally vulnerable demo file for PRISM AI review',
  'ADMIN_PASSWORD = "prism-super-secret-password-2026"',
  'DB_API_TOKEN = "sk-live-demo-token-should-not-be-hardcoded"',
  '',
  'def get_user_orders(user_id, target_ids):',
  '    conn = sqlite3.connect("orders.db")',
  '    cursor = conn.cursor()',
  '    # SQL Injection via f-string query interpolation',
  '    query = f"SELECT * FROM orders WHERE user_id = \'{user_id}\'"',
  '    cursor.execute(query)',
  '    rows = cursor.fetchall()',
  '',
  '    # Nested O(n * m) loop checking matching order IDs',
  '    matched = []',
  '    for row in rows:',
  '        for tid in target_ids:',
  '            if row[0] == tid:',
  '                matched.append(row)',
  '',
  '    # Second nested calculation loop',
  '    report = []',
  '    for item in matched:',
  '        tax_total = item[2] * 0.18 + 4.50',
  '        fee_total = tax_total * 1.02',
  '        report.append({"id": item[0], "total": fee_total})',
  '',
  '    # Duplicate calculation block mirroring lines 23-27',
  '    audit_report = []',
  '    for entry in matched:',
  '        tax_total = entry[2] * 0.18 + 4.50',
  '        fee_total = tax_total * 1.02',
  '        audit_report.append({"id": entry[0], "total": fee_total})',
  '',
  '    try:',
  '        conn.close()',
  '    except Exception:',
  '        pass',
  '',
  '    return {"orders": report, "audit": audit_report}',
].join('\n');

export const DEMO_EXPECTED_FINDINGS: DemoReviewFinding[] = [
  // Security Agent (3 findings)
  {
    id: 'demo-sec-1',
    agent: 'security',
    severity: 'critical',
    confidence: 0.96,
    title: 'Hardcoded administrator password literal',
    file: DEMO_FILE_NAME,
    line: 4,
    lineEnd: 4,
    evidence: 'ADMIN_PASSWORD = "prism-super-secret-password-2026"',
    explanation:
      'Storing plaintext credentials directly inside Python source files exposes admin access to anyone reading the repository.',
    fix: 'Load ADMIN_PASSWORD from os.environ.get("ADMIN_PASSWORD") and store secrets strictly in server environment variables.',
  },
  {
    id: 'demo-sec-2',
    agent: 'security',
    severity: 'critical',
    confidence: 0.95,
    title: 'Hardcoded secret API token in source',
    file: DEMO_FILE_NAME,
    line: 5,
    lineEnd: 5,
    evidence: 'DB_API_TOKEN = "sk-live-demo-token-should-not-be-hardcoded"',
    explanation:
      'Embedding API tokens inside code commits secrets into Git history and risks unauthorized downstream usage.',
    fix: 'Rotate the leaked credential and read DB_API_TOKEN via environment secrets at runtime.',
  },
  {
    id: 'demo-sec-3',
    agent: 'security',
    severity: 'critical',
    confidence: 0.94,
    title: 'SQL Injection via interpolated query string',
    file: DEMO_FILE_NAME,
    line: 11,
    lineEnd: 12,
    evidence: 'query = f"SELECT * FROM orders WHERE user_id = \'{user_id}\'"',
    explanation:
      'Unsanitized user_id interpolated directly into SQL allows an attacker to inject arbitrary WHERE clauses or dump tables.',
    fix: 'Use parameterized SQL binding: cursor.execute("SELECT id, user_id, amount FROM orders WHERE user_id = ?", (user_id,)).',
  },

  // Performance Agent (2 findings)
  {
    id: 'demo-perf-1',
    agent: 'performance',
    severity: 'medium',
    confidence: 0.85,
    title: 'Unbounded SELECT * query without projection or LIMIT',
    file: DEMO_FILE_NAME,
    line: 11,
    lineEnd: 13,
    evidence: 'query = f"SELECT * FROM orders WHERE user_id = \'{user_id}\'"',
    explanation:
      'Fetching all columns with fetchall() wastes database I/O and memory when only order ID and amount columns are used.',
    fix: 'Select only required columns (id, amount) and apply pagination or LIMIT.',
  },
  {
    id: 'demo-perf-2',
    agent: 'performance',
    severity: 'high',
    confidence: 0.91,
    title: 'Nested O(n * m) loop for order ID matching',
    file: DEMO_FILE_NAME,
    line: 17,
    lineEnd: 20,
    evidence: 'for row in rows:\n    for tid in target_ids:',
    explanation:
      'Linear scanning target_ids inside an outer loop scales quadratically as orders and target_ids grow.',
    fix: 'Precompute target_set = set(target_ids) once so membership lookup inside `for row in rows` runs in O(1) time.',
  },

  // Code Quality Agent (3 findings)
  {
    id: 'demo-qual-1',
    agent: 'quality',
    severity: 'medium',
    confidence: 0.89,
    title: 'Duplicate tax and fee calculation loop',
    file: DEMO_FILE_NAME,
    line: 30,
    lineEnd: 34,
    evidence: 'tax_total = entry[2] * 0.18 + 4.50 (mirrors lines 24-27)',
    explanation:
      'Duplicating the fee calculation formula across `report` and `audit_report` causes silent divergence if tax rates change.',
    fix: 'Extract a reusable `compute_order_total(amount: float) -> float` helper function.',
  },
  {
    id: 'demo-qual-2',
    agent: 'quality',
    severity: 'medium',
    confidence: 0.88,
    title: 'Silent `except Exception: pass` swallows cleanup errors',
    file: DEMO_FILE_NAME,
    line: 38,
    lineEnd: 39,
    evidence: 'except Exception:\n    pass',
    explanation:
      'Suppressing all exceptions silently hides locked database connections and hampers debugging.',
    fix: 'Use a `with sqlite3.connect("orders.db") as conn:` context manager and log unexpected exceptions.',
  },
  {
    id: 'demo-qual-3',
    agent: 'quality',
    severity: 'low',
    confidence: 0.82,
    title: 'Missing type hints and input validation on public handler',
    file: DEMO_FILE_NAME,
    line: 7,
    lineEnd: 7,
    evidence: 'def get_user_orders(user_id, target_ids):',
    explanation:
      'Lack of parameter type annotations and empty-input validation reduces readability and allows invalid caller types.',
    fix: 'Annotate `def get_user_orders(user_id: str, target_ids: list[int]) -> dict[str, list[dict[str, float]]]:` and validate inputs early.',
  },
];

export const DEMO_SUMMARY = {
  file: DEMO_FILE_NAME,
  totalFindings: DEMO_EXPECTED_FINDINGS.length,
  byAgent: {
    security: 3,
    performance: 2,
    quality: 3,
  },
};
