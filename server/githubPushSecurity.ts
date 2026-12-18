import type {
  GitHubPushFileChange,
  GitHubPushScanResult,
  GitHubPushSecretFinding,
} from '../src/types/contracts';

function normalizeRepoPath(rawPath: string): string {
  return (rawPath || '').trim().replace(/\\/g, '/').replace(/^\/+/, '');
}

const SAFE_ENV_TEMPLATE_NAMES = new Set([
  '.env.example',
  '.env.sample',
  '.env.template',
  '.env.dist',
  'env.example',
]);

export function isSensitiveCommitFilePath(rawPath: string): {
  sensitive: boolean;
  reason?: string;
} {
  const normalized = normalizeRepoPath(rawPath);
  const lower = normalized.toLowerCase();
  const base = lower.split('/').pop() || '';

  if (SAFE_ENV_TEMPLATE_NAMES.has(base)) {
    return { sensitive: false };
  }

  if (base === '.env' || base.startsWith('.env.')) {
    return {
      sensitive: true,
      reason: 'Environment secrets file (.env*) cannot be pushed to GitHub.',
    };
  }

  if (
    base === '.npmrc' ||
    base === '.netrc' ||
    base === '.pypirc' ||
    base === 'id_rsa' ||
    base.startsWith('id_rsa.') ||
    base === 'id_ed25519' ||
    base.startsWith('id_ed25519.')
  ) {
    return {
      sensitive: true,
      reason: 'Sensitive credential or SSH key file blocked before push.',
    };
  }

  if (
    base.endsWith('.pem') ||
    base.endsWith('.key') ||
    base.endsWith('.p12') ||
    base.endsWith('.pfx') ||
    base.endsWith('.jks')
  ) {
    return {
      sensitive: true,
      reason: 'Private key or certificate bundle file blocked before push.',
    };
  }

  if (base.includes('service-account') && base.endsWith('.json')) {
    return {
      sensitive: true,
      reason: 'Service account credential JSON cannot be committed to GitHub.',
    };
  }

  return { sensitive: false };
}

export function redactSecretValue(secret: string): string {
  const trimmed = secret.trim();
  if (trimmed.length <= 8) return '***REDACTED***';
  const prefix = trimmed.slice(0, Math.min(6, Math.floor(trimmed.length / 4)));
  const suffix = trimmed.slice(-3);
  return `${prefix}***${suffix}`;
}

function isLikelyPlaceholderValue(val: string): boolean {
  const lower = val.toLowerCase();
  return (
    lower.includes('example') ||
    lower.includes('placeholder') ||
    lower.includes('your_') ||
    lower.includes('your-') ||
    lower.includes('changeme') ||
    lower.includes('replace_me') ||
    lower.includes('redacted') ||
    lower.includes('dummy') ||
    lower.includes('<') ||
    /^x{6,}$/i.test(lower) ||
    /^\*{4,}$/.test(lower)
  );
}

/**
 * Firebase Web SDK browser configs intentionally ship a public `apiKey` (AIza...) alongside
 * `authDomain`, `projectId`, `storageBucket`, `messagingSenderId`, or `appId`.
 * Avoid false positives on intentional public Firebase client configuration objects.
 */
function isPublicFirebaseClientConfigContext(lines: string[], lineIdx: number, lineText: string): boolean {
  if (!/apiKey/i.test(lineText) && !/firebaseConfig/i.test(lineText)) {
    // Could still be multi-line firebaseConfig
  }
  const windowStart = Math.max(0, lineIdx - 8);
  const windowEnd = Math.min(lines.length - 1, lineIdx + 8);
  const windowBlock = lines.slice(windowStart, windowEnd + 1).join('\n');

  const hasFirebaseConfigMarkers =
    /firebaseConfig|initializeApp\s*\(|VITE_FIREBASE_API_KEY|NEXT_PUBLIC_FIREBASE_API_KEY/i.test(
      windowBlock,
    ) ||
    (/authDomain\s*:/i.test(windowBlock) &&
      /projectId\s*:/i.test(windowBlock) &&
      /appId\s*:/i.test(windowBlock));

  const isServerSecretName =
    /GEMINI_API_KEY|GOOGLE_API_KEY|GOOGLE_APPLICATION_CREDENTIALS|FIREBASE_ADMIN|PRIVATE_KEY|SERVICE_ACCOUNT/i.test(
      lineText,
    );

  return hasFirebaseConfigMarkers && !isServerSecretName;
}

interface SecretRule {
  name: string;
  regex: RegExp;
  reason: string;
  captureGroup?: number;
  allowFirebaseWebConfig?: boolean;
}

const SECRET_RULES: SecretRule[] = [
  {
    name: 'Private Key Material',
    regex: /-----BEGIN\s+(?:RSA\s+|EC\s+|DSA\s+|OPENSSH\s+|PGP\s+)?PRIVATE\s+KEY-----/,
    reason: 'Private cryptographic key block detected.',
  },
  {
    name: 'GitHub Personal / OAuth Token',
    regex: /\b(gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{22,})\b/,
    reason: 'GitHub access token literal detected.',
    captureGroup: 1,
  },
  {
    name: 'AWS Access Key ID',
    regex: /\b((?:AKIA|ASIA)[0-9A-Z]{16})\b/,
    reason: 'AWS IAM access key literal detected.',
    captureGroup: 1,
  },
  {
    name: 'AI / Payment API Secret Key',
    regex:
      /\b(sk-(?:proj-|ant-|live-|test-)?[A-Za-z0-9_-]{20,}|gsk_[A-Za-z0-9]{20,}|rk_live_[A-Za-z0-9]{16,}|xox[baprs]-[A-Za-z0-9-]{16,}|SG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,})\b/,
    reason: 'Live service API secret key detected.',
    captureGroup: 1,
  },
  {
    name: 'Google / Gemini API Key',
    regex: /\b(AIza[0-9A-Za-z_-]{35})\b/,
    reason: 'Google/Gemini API key literal detected outside public Firebase web config.',
    captureGroup: 1,
    allowFirebaseWebConfig: true,
  },
  {
    name: 'Database URI With Embedded Credentials',
    regex: /\b((?:postgres|postgresql|mysql|mongodb(?:\+srv)?|redis):\/\/[^:\s'"`]+:([^@\s'"`]{6,})@[^\s'"`]+)/i,
    reason: 'Connection string contains an embedded database password.',
    captureGroup: 1,
  },
  {
    name: 'Hardcoded Secret Assignment',
    regex:
      /\b(?:client_secret|oauth_secret|private_key|api_secret|access_token|auth_token|db_password|database_password|jwt_secret|session_secret)\b\s*[:=]\s*['"]([^'"\n]{12,})['"]/i,
    reason: 'Hardcoded credential or secret value detected in code.',
    captureGroup: 1,
  },
];

export function scanOutgoingChangesForSecrets(
  files: GitHubPushFileChange[],
): GitHubPushScanResult {
  const blockedFiles: string[] = [];
  const findings: GitHubPushSecretFinding[] = [];

  for (const file of files) {
    const path = normalizeRepoPath(file.path);
    if (file.status === 'deleted') {
      continue;
    }

    const fileCheck = isSensitiveCommitFilePath(path);
    if (fileCheck.sensitive) {
      blockedFiles.push(path);
      findings.push({
        path,
        ruleName: 'Sensitive File',
        line: 1,
        redactedPreview: path.split('/').pop() || path,
        reason: fileCheck.reason || 'Sensitive file excluded from push.',
      });
      continue;
    }

    const content = file.content || '';
    if (!content) continue;

    const lines = content.split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      const lineText = lines[i];
      if (!lineText || lineText.length > 8000) continue;

      for (const rule of SECRET_RULES) {
        const match = lineText.match(rule.regex);
        if (!match) continue;

        const rawMatched =
          rule.captureGroup && match[rule.captureGroup] ? match[rule.captureGroup] : match[0];

        if (isLikelyPlaceholderValue(rawMatched)) continue;
        if (rule.allowFirebaseWebConfig && isPublicFirebaseClientConfigContext(lines, i, lineText)) {
          continue;
        }

        findings.push({
          path,
          ruleName: rule.name,
          line: i + 1,
          redactedPreview: redactSecretValue(rawMatched),
          reason: rule.reason,
        });
        if (!blockedFiles.includes(path)) {
          blockedFiles.push(path);
        }
        break;
      }
    }
  }

  const clean = findings.length === 0 && blockedFiles.length === 0;
  const summary = clean
    ? `Scanned ${files.length} changed file(s): no secrets or restricted credential files detected.`
    : `Blocked push: detected ${findings.length} potential secret or sensitive file issue(s) across ${blockedFiles.length} file(s).`;

  return {
    clean,
    blockedFiles,
    findings: findings.slice(0, 40),
    summary,
  };
}
