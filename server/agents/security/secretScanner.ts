import crypto from 'node:crypto';
import type { ScannedFileEntry } from '../../intelligence/index.ts';
import { redactSecretsInText } from '../../teamUtils.ts';
import { getSecurityRule } from './rules.ts';
import type { SecurityFinding } from './types.ts';

const DOC_OR_TEST_PATH_RE =
  /(^|\/)(docs?|documentation|examples?|samples?|fixtures?|__mocks__|__tests__)(\/|$)|\.md$|\.mdx$|\.example$/i;

const PLACEHOLDER_VALUE_RE =
  /^(your[-_ ]?.*|example[-_ ]?.*|placeholder.*|changeme|change[-_ ]?me.*|dummy.*|sample.*|replace[-_ ]?with.*|insert[-_ ]?.*|enter[-_ ]?.*|todo.*|fixme.*|test[-_ ]?only.*|mock[-_ ]?.*|fake[-_ ]?.*|<[^>]+>|\$\{[^}]+\}|\*+|[xX]{4,}|redacted.*)$/i;

const SECRET_TOKEN_PATTERNS: ReadonlyArray<{
  name: string;
  regex: RegExp;
  minLength: number;
}> = [
  { name: 'PEM Private Key Block', regex: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----/, minLength: 20 },
  { name: 'AWS Access Key ID', regex: /\bAKIA[0-9A-Z]{16}\b/, minLength: 20 },
  { name: 'Google API Key', regex: /\bAIza[0-9A-Za-z_-]{35}\b/, minLength: 39 },
  { name: 'GitHub Token', regex: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/, minLength: 24 },
  { name: 'GitHub Fine-Grained Token', regex: /\bgithub_pat_[A-Za-z0-9_]{24,}\b/, minLength: 35 },
  { name: 'Groq API Key', regex: /\bgsk_[A-Za-z0-9_-]{20,}\b/, minLength: 24 },
  { name: 'OpenAI / Provider Secret Key', regex: /\bsk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{20,}\b/, minLength: 23 },
  { name: 'Slack Token', regex: /\bxox[baprs]-[0-9A-Za-z-]{16,}\b/, minLength: 20 },
];

const ASSIGNMENT_SECRET_RE =
  /\b([A-Za-z0-9_]*(?:password|passwd|pwd|secret|api_key|apikey|signing_key|private_key|jwt_secret|auth_token|access_token|client_secret|db_pass)[A-Za-z0-9_]*)\b\s*(?:=|:)\s*(['"`])([^\n'"`]{8,160})\2/gi;

function isPlaceholderSecretValue(rawVal: string): boolean {
  const val = rawVal.trim();
  if (!val || val.length < 6) return true;
  if (PLACEHOLDER_VALUE_RE.test(val)) return true;
  if (val.includes('[REDACTED')) return true;
  // Natural language phrases (e.g. error prompt "Password must be 8 characters")
  if (/\s+/.test(val) && val.split(/\s+/).length >= 3 && !val.startsWith('-----BEGIN')) {
    return true;
  }
  // Single repeated character (e.g. "00000000", "aaaaaaaa")
  if (/^(.)\1+$/.test(val)) return true;
  // Environment variable lookup name lookalike
  if (/^[A-Z0-9_]+$/.test(val) && (val.endsWith('_KEY') || val.endsWith('_SECRET') || val.endsWith('_TOKEN'))) {
    return true;
  }
  return false;
}

export function maskSecretForEvidence(line: string, matchedSecret?: string): string {
  let masked = line;
  if (matchedSecret && matchedSecret.length >= 6 && !matchedSecret.startsWith('-----BEGIN')) {
    const prefix = matchedSecret.slice(0, Math.min(4, matchedSecret.length));
    masked = masked.split(matchedSecret).join(`${prefix}***[REDACTED]`);
  }
  masked = redactSecretsInText(masked).text;
  return masked.trim().slice(0, 220);
}

function makeSecretFindingId(ruleId: string, filePath: string, line: number): string {
  const hash = crypto
    .createHash('sha1')
    .update(`${ruleId}::${filePath}::${line}`)
    .digest('hex')
    .slice(0, 12);
  return `sec_${hash}`;
}

export function scanEntryForSecrets(
  entry: ScannedFileEntry,
  options: { includeDocumentationAndFixtures?: boolean } = {},
): SecurityFinding[] {
  if (entry.skipped || typeof entry.content !== 'string' || !entry.content) {
    return [];
  }

  const isDocOrMockPath = DOC_OR_TEST_PATH_RE.test(entry.path);
  if (!options.includeDocumentationAndFixtures && isDocOrMockPath) {
    return [];
  }

  const tokenRule = getSecurityRule('SEC-SECRET-001');
  const assignRule = getSecurityRule('SEC-SECRET-002');
  const findings: SecurityFinding[] = [];
  const seenLines = new Set<string>();
  const lines = entry.content.split(/\r?\n/);

  for (let idx = 0; idx < lines.length; idx += 1) {
    const lineNum = idx + 1;
    const rawLine = lines[idx];
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    // 1. High-confidence provider tokens & PEM blocks (even inside comments)
    let matchedToken = false;
    for (const pat of SECRET_TOKEN_PATTERNS) {
      const m = pat.regex.exec(rawLine);
      if (!m) continue;
      const val = m[0];
      if (val.length < pat.minLength || isPlaceholderSecretValue(val)) continue;
      // Ignore synthetic pattern examples explicitly referencing REDACTED or regexes
      if (trimmed.startsWith('/') && trimmed.includes('\\b')) continue;

      const dedupKey = `SEC-SECRET-001:${lineNum}`;
      if (!seenLines.has(dedupKey)) {
        seenLines.add(dedupKey);
        findings.push({
          findingId: makeSecretFindingId('SEC-SECRET-001', entry.path, lineNum),
          ruleId: tokenRule.ruleId,
          ruleVersion: tokenRule.version,
          agentId: 'security',
          title: `${tokenRule.title} (${pat.name})`,
          category: tokenRule.category,
          severity: tokenRule.severity,
          confidence: tokenRule.baseConfidence,
          filePath: entry.path,
          startLine: lineNum,
          endLine: lineNum,
          startColumn: Math.max(1, m.index + 1),
          evidence: maskSecretForEvidence(rawLine, val),
          explanation: `Detected ${pat.name} literal directly in source line ${lineNum}. Exposed credentials allow unauthorized access if committed or shared.`,
          remediationGuidance: tokenRule.remediationGuidance,
          repairEligible: tokenRule.autoFixSupported,
          detectionMethod: tokenRule.detectionMethod,
        });
        matchedToken = true;
      }
      break;
    }

    if (matchedToken) continue;

    // Skip single-line comments for generic password assignments to reduce doc noise
    if (trimmed.startsWith('//') || trimmed.startsWith('#') || trimmed.startsWith('*')) {
      continue;
    }

    // 2. Hardcoded sensitive variable / property assignment
    ASSIGNMENT_SECRET_RE.lastIndex = 0;
    let assignMatch: RegExpExecArray | null;
    while ((assignMatch = ASSIGNMENT_SECRET_RE.exec(rawLine)) !== null) {
      const identName = assignMatch[1];
      const secretVal = assignMatch[3];
      if (isPlaceholderSecretValue(secretVal)) continue;
      // Skip JSX label/placeholder props or HTTP form field identifiers
      if (/^(placeholder|label|ariaLabel|errorMessage|helperText)$/i.test(identName)) continue;

      const dedupKey = `SEC-SECRET-002:${lineNum}`;
      if (seenLines.has(dedupKey)) continue;
      seenLines.add(dedupKey);

      findings.push({
        findingId: makeSecretFindingId('SEC-SECRET-002', entry.path, lineNum),
        ruleId: assignRule.ruleId,
        ruleVersion: assignRule.version,
        agentId: 'security',
        title: `${assignRule.title} ("${identName}")`,
        category: assignRule.category,
        severity: assignRule.severity,
        confidence: assignRule.baseConfidence,
        filePath: entry.path,
        startLine: lineNum,
        endLine: lineNum,
        startColumn: Math.max(1, assignMatch.index + 1),
        evidence: maskSecretForEvidence(rawLine, secretVal),
        explanation: `Sensitive identifier "${identName}" is assigned a non-placeholder literal value at line ${lineNum}.`,
        remediationGuidance: assignRule.remediationGuidance,
        repairEligible: assignRule.autoFixSupported,
        detectionMethod: assignRule.detectionMethod,
      });
    }
  }

  return findings;
}
