import type { SecurityRuleDefinition } from './types.ts';

export const SECURITY_ENGINE_VERSION = '2026.12-sec-v2';

export const SECURITY_RULES: readonly SecurityRuleDefinition[] = [
  {
    ruleId: 'SEC-SECRET-001',
    version: '2.0.0',
    title: 'Hardcoded private key or provider API token',
    category: 'secrets',
    description:
      'High-entropy credential prefix or PEM private key literal detected directly in source code.',
    applicableLanguages: ['typescript', 'tsx', 'javascript', 'jsx', 'python', 'json', 'yaml', 'env'],
    severity: 'critical',
    detectionMethod: 'context_secret_scan',
    requiredEvidence: 'Redacted credential assignment or PEM header literal outside placeholder examples.',
    baseConfidence: 0.96,
    remediationGuidance:
      'Revoke the exposed credential immediately and load secrets exclusively from server environment variables or a secret manager.',
    autoFixSupported: true,
  },
  {
    ruleId: 'SEC-SECRET-002',
    version: '2.0.0',
    title: 'Hardcoded password or cryptographic signing secret',
    category: 'secrets',
    description:
      'Non-placeholder password, JWT secret, or signing key literal assigned directly in source code.',
    applicableLanguages: ['typescript', 'tsx', 'javascript', 'jsx', 'python', 'json', 'yaml'],
    severity: 'high',
    detectionMethod: 'context_secret_scan',
    requiredEvidence: 'Sensitive identifier assignment with non-placeholder string literal.',
    baseConfidence: 0.88,
    remediationGuidance:
      'Move credentials and signing keys to runtime environment configuration and fail closed when missing.',
    autoFixSupported: true,
  },
  {
    ruleId: 'SEC-SQLI-001',
    version: '2.0.0',
    title: 'SQL injection via tainted input flowing into query execution',
    category: 'sql_injection',
    description:
      'Untrusted request/external data propagates through string concatenation or template interpolation into a database query execution sink.',
    applicableLanguages: ['typescript', 'tsx', 'javascript', 'jsx', 'python'],
    severity: 'critical',
    detectionMethod: 'ast_taint_flow',
    requiredEvidence: 'AST source-to-sink trace connecting untrusted input to non-parameterized SQL sink.',
    baseConfidence: 0.95,
    remediationGuidance:
      'Use parameterized prepared statements ($1, ?, %s placeholders) with bound parameter arrays instead of interpolating strings.',
    autoFixSupported: true,
  },
  {
    ruleId: 'SEC-SQLI-002',
    version: '2.0.0',
    title: 'Dynamic SQL query constructed via string interpolation or concatenation',
    category: 'sql_injection',
    description:
      'A SQL statement is dynamically constructed with interpolated variables before execution without an observable sanitizer or parameterized bind.',
    applicableLanguages: ['typescript', 'tsx', 'javascript', 'jsx', 'python'],
    severity: 'high',
    detectionMethod: 'ast_pattern',
    requiredEvidence: 'Dynamic SQL template/concatenation expression inside a query sink or variable.',
    baseConfidence: 0.84,
    remediationGuidance:
      'Replace string interpolation with parameterized queries and strict allowlists for dynamic identifiers.',
    autoFixSupported: true,
  },
  {
    ruleId: 'SEC-XSS-001',
    version: '2.0.0',
    title: 'Cross-site scripting (XSS) via unsafe HTML/DOM rendering sink',
    category: 'xss',
    description:
      'Unsanitized dynamic HTML or untrusted data flows into innerHTML, outerHTML, document.write, dangerouslySetInnerHTML, or raw HTML response output.',
    applicableLanguages: ['typescript', 'tsx', 'javascript', 'jsx'],
    severity: 'high',
    detectionMethod: 'ast_taint_flow',
    requiredEvidence: 'DOM/HTML sink receiving non-literal expression without recognized sanitizer (DOMPurify/escapeHtml).',
    baseConfidence: 0.91,
    remediationGuidance:
      'Render plain text with textContent or JSX text nodes, or sanitize HTML strictly with DOMPurify before rendering.',
    autoFixSupported: true,
  },
  {
    ruleId: 'SEC-CMD-001',
    version: '2.0.0',
    title: 'Command injection via shell execution sink',
    category: 'command_injection',
    description:
      'Dynamic or untrusted data reaches child_process shell execution (exec/execSync/shell:true) or Python shell=True/os.system.',
    applicableLanguages: ['typescript', 'tsx', 'javascript', 'jsx', 'python'],
    severity: 'critical',
    detectionMethod: 'ast_taint_flow',
    requiredEvidence: 'Command execution sink invoked with interpolated string or shell invocation.',
    baseConfidence: 0.94,
    remediationGuidance:
      'Use execFile/spawn or subprocess.run with an argument array and shell: false, validating arguments against strict allowlists.',
    autoFixSupported: true,
  },
  {
    ruleId: 'SEC-PATH-001',
    version: '2.0.0',
    title: 'Path traversal via unvalidated filesystem path construction',
    category: 'path_traversal',
    description:
      'User-controlled or dynamic path segments reach filesystem read/write APIs without path normalization and root containment verification.',
    applicableLanguages: ['typescript', 'tsx', 'javascript', 'jsx', 'python'],
    severity: 'high',
    detectionMethod: 'ast_taint_flow',
    requiredEvidence: 'Path flow into fs.*/sendFile/open without path.basename or base-directory prefix verification.',
    baseConfidence: 0.89,
    remediationGuidance:
      'Resolve canonical paths with path.resolve/realpath and verify the target starts with the permitted root directory plus separator.',
    autoFixSupported: true,
  },
  {
    ruleId: 'SEC-DESER-001',
    version: '2.0.0',
    title: 'Unsafe deserialization of untrusted payloads',
    category: 'unsafe_deserialization',
    description:
      'Dangerous object deserialization API (pickle.loads, yaml.load without SafeLoader, node-serialize) can trigger arbitrary code execution.',
    applicableLanguages: ['typescript', 'tsx', 'javascript', 'jsx', 'python'],
    severity: 'critical',
    detectionMethod: 'ast_pattern',
    requiredEvidence: 'Call to known unsafe deserialization API without safe loader option.',
    baseConfidence: 0.92,
    remediationGuidance:
      'Use JSON.parse for structured data or yaml.safe_load / SafeLoader in Python instead of arbitrary object deserializers.',
    autoFixSupported: true,
  },
  {
    ruleId: 'SEC-CRYPTO-001',
    version: '2.0.0',
    title: 'Weak cryptographic primitive or non-cryptographic randomness',
    category: 'weak_cryptography',
    description:
      'Use of broken hash algorithms (MD5/SHA-1), weak ECB cipher modes, hardcoded IVs, or Math.random() in security/token contexts.',
    applicableLanguages: ['typescript', 'tsx', 'javascript', 'jsx', 'python'],
    severity: 'medium',
    detectionMethod: 'ast_pattern',
    requiredEvidence: 'AST call to createHash/hashlib with md5/sha1, createCipheriv with static IV/ECB, or Math.random() in token helper.',
    baseConfidence: 0.87,
    remediationGuidance:
      'Use SHA-256+, AES-256-GCM with fresh crypto.randomBytes IVs, scrypt/Argon2 for passwords, and crypto.randomBytes for tokens.',
    autoFixSupported: true,
  },
  {
    ruleId: 'SEC-TLS-001',
    version: '2.0.0',
    title: 'TLS certificate validation disabled',
    category: 'insecure_tls',
    description:
      'Disabling TLS certificate verification (rejectUnauthorized: false, verify=False, NODE_TLS_REJECT_UNAUTHORIZED=0) exposes connections to MitM attacks.',
    applicableLanguages: ['typescript', 'tsx', 'javascript', 'jsx', 'python'],
    severity: 'high',
    detectionMethod: 'ast_pattern',
    requiredEvidence: 'Explicit TLS verification bypass property or environment flag assignment.',
    baseConfidence: 0.96,
    remediationGuidance:
      'Remove TLS verification bypass flags and configure trusted CA certificates properly.',
    autoFixSupported: true,
  },
  {
    ruleId: 'SEC-EXEC-001',
    version: '2.0.0',
    title: 'Dangerous dynamic code execution (eval / new Function)',
    category: 'code_execution',
    description:
      'Dynamic evaluation of strings via eval(), new Function(), or string-based timers enables code injection when any input influences the string.',
    applicableLanguages: ['typescript', 'tsx', 'javascript', 'jsx', 'python'],
    severity: 'high',
    detectionMethod: 'ast_pattern',
    requiredEvidence: 'Direct call to eval(), new Function(...), or exec(...) on non-constant input.',
    baseConfidence: 0.93,
    remediationGuidance:
      'Replace dynamic evaluation with JSON.parse, explicit lookup tables, or structured expression evaluators.',
    autoFixSupported: true,
  },
  {
    ruleId: 'SEC-UPLOAD-001',
    version: '2.0.0',
    title: 'Unrestricted file upload configuration or unsafe original filename path',
    category: 'insecure_upload',
    description:
      'File upload handler configures multer without file size/type limits or constructs target paths from user-controlled file.originalname.',
    applicableLanguages: ['typescript', 'tsx', 'javascript', 'jsx'],
    severity: 'high',
    detectionMethod: 'ast_pattern',
    requiredEvidence: 'Upload call missing limits/fileFilter or filesystem write referencing originalname.',
    baseConfidence: 0.85,
    remediationGuidance:
      'Enforce strict fileFilter MIME/extension allowlists, explicit size limits, and generated UUID filenames rather than originalname.',
    autoFixSupported: false,
  },
  {
    ruleId: 'SEC-AUTH-001',
    version: '2.0.0',
    title: 'Sensitive/mutating Express route handler missing authentication middleware',
    category: 'missing_authentication',
    description:
      'Express state-changing or privileged route registers handler without an identifiable authentication middleware or token/session verification check.',
    applicableLanguages: ['typescript', 'tsx', 'javascript', 'jsx'],
    severity: 'high',
    detectionMethod: 'ast_pattern',
    requiredEvidence: 'app/router.post|put|patch|delete on privileged/mutating route lacking auth middleware argument and req.user/session check.',
    baseConfidence: 0.78,
    remediationGuidance:
      'Attach authentication/authorization middleware (e.g., requireAuth, verifySession) before privileged route handlers.',
    autoFixSupported: false,
  },
];

export const SECURITY_RULES_BY_ID: ReadonlyMap<string, SecurityRuleDefinition> = new Map(
  SECURITY_RULES.map((rule) => [rule.ruleId, rule]),
);

export function getSecurityRule(ruleId: string): SecurityRuleDefinition {
  const rule = SECURITY_RULES_BY_ID.get(ruleId);
  if (!rule) {
    throw new Error(`Unknown security rule ID: ${ruleId}`);
  }
  return rule;
}
