/**
 * Centralized error taxonomy & secret redaction utilities for PRISM AI backend routes.
 */

export type StandardPrismErrorCode =
  | 'AUTHENTICATION_FAILED'
  | 'OAUTH_CANCELLED'
  | 'OAUTH_CALLBACK_FAILED'
  | 'INVALID_OAUTH_STATE'
  | 'PROVIDER_NOT_CONFIGURED'
  | 'GITHUB_PERMISSION_DENIED'
  | 'REPOSITORY_NOT_ACCESSIBLE'
  | 'GITHUB_RATE_LIMITED'
  | 'AI_PROVIDER_UNAVAILABLE'
  | 'AI_REQUEST_TIMEOUT'
  | 'N8N_WORKFLOW_FAILED'
  | 'SESSION_EXPIRED'
  | 'SERVER_ERROR';

export interface StructuredPrismErrorBody {
  ok: false;
  code: StandardPrismErrorCode | string;
  error: string;
  cause?: string;
  nextStep?: string;
  retryable: boolean;
}

const SECRET_PATTERNS: RegExp[] = [
  /\b(gh[pousr]_[A-Za-z0-9_]{16,})\b/g,
  /\b(github_pat_[A-Za-z0-9_]{20,})\b/g,
  /\b(AIza[0-9A-Za-z\-_]{20,})\b/g,
  /\b(sk-[A-Za-z0-9\-_]{16,})\b/g,
  /\b(gsk_[A-Za-z0-9\-_]{16,})\b/g,
  /\b(Bearer\s+)[A-Za-z0-9\-._~+/]+=*/gi,
  /(client_secret|access_token|refresh_token|id_token|api_key|password|authorization)=([^&\s]+)/gi,
];

/**
 * Redacts tokens, API keys, passwords, and sensitive query parameters before logging or returning messages.
 */
export function redactSensitiveText(raw: string): string {
  if (!raw || typeof raw !== 'string') return '';
  let out = raw;
  out = out.replace(SECRET_PATTERNS[0], '[REDACTED_GITHUB_TOKEN]');
  out = out.replace(SECRET_PATTERNS[1], '[REDACTED_GITHUB_PAT]');
  out = out.replace(SECRET_PATTERNS[2], '[REDACTED_API_KEY]');
  out = out.replace(SECRET_PATTERNS[3], '[REDACTED_API_KEY]');
  out = out.replace(SECRET_PATTERNS[4], '[REDACTED_API_KEY]');
  out = out.replace(SECRET_PATTERNS[5], '$1[REDACTED]');
  out = out.replace(SECRET_PATTERNS[6], '$1=[REDACTED]');
  return out;
}

export function buildStructuredErrorResponse(
  code: StandardPrismErrorCode | string,
  error: string,
  options?: {
    cause?: string;
    nextStep?: string;
    retryable?: boolean;
  },
): StructuredPrismErrorBody {
  const safeError = redactSensitiveText(error) || 'An unexpected error occurred.';
  const body: StructuredPrismErrorBody = {
    ok: false,
    code,
    error: safeError,
    retryable: options?.retryable ?? false,
  };
  if (options?.cause) {
    body.cause = redactSensitiveText(options.cause);
  }
  if (options?.nextStep) {
    body.nextStep = redactSensitiveText(options.nextStep);
  }
  return body;
}

export function mapGitHubErrorToStandardCode(code: string | undefined): StandardPrismErrorCode {
  switch (code) {
    case 'GITHUB_NOT_CONFIGURED':
    case 'PROVIDER_NOT_CONFIGURED':
      return 'PROVIDER_NOT_CONFIGURED';
    case 'GITHUB_TOKEN_EXPIRED':
    case 'GITHUB_NOT_CONNECTED':
      return 'SESSION_EXPIRED';
    case 'GITHUB_RATE_LIMIT':
    case 'GITHUB_RATE_LIMITED':
      return 'GITHUB_RATE_LIMITED';
    case 'GITHUB_REPO_ACCESS_REQUIRED':
    case 'GITHUB_WRITE_PERMISSION_REQUIRED':
    case 'GITHUB_ORG_APPROVAL_REQUIRED':
    case 'GITHUB_INSTALL_SUSPENDED':
    case 'GITHUB_PERMISSION_DENIED':
      return 'GITHUB_PERMISSION_DENIED';
    case 'GITHUB_NOT_FOUND':
    case 'GITHUB_BRANCH_NOT_FOUND':
    case 'REPOSITORY_NOT_ACCESSIBLE':
      return 'REPOSITORY_NOT_ACCESSIBLE';
    case 'OAUTH_CANCELLED':
      return 'OAUTH_CANCELLED';
    case 'INVALID_OAUTH_STATE':
      return 'INVALID_OAUTH_STATE';
    case 'OAUTH_CALLBACK_FAILED':
      return 'OAUTH_CALLBACK_FAILED';
    default:
      return 'SERVER_ERROR';
  }
}

export type OAuthStateFailureReason =
  | 'missing_state'
  | 'missing_nonce_cookie'
  | 'decrypt_failed'
  | 'malformed_state'
  | 'replayed_state'
  | 'expired_state'
  | 'nonce_mismatch';

export function describeOAuthStateFailure(reason: OAuthStateFailureReason): {
  code: StandardPrismErrorCode;
  message: string;
} {
  switch (reason) {
    case 'missing_state':
      return {
        code: 'OAUTH_CALLBACK_FAILED',
        message:
          'GitHub did not return an OAuth state parameter. Verify that your GitHub App Callback URL matches PRISM AI and try again.',
      };
    case 'missing_nonce_cookie':
      return {
        code: 'INVALID_OAUTH_STATE',
        message:
          'Your browser did not send the OAuth verification cookie back to PRISM AI. Allow cookies for this site (or open outside strict cookie blocking) and try connecting again.',
      };
    case 'decrypt_failed':
      return {
        code: 'INVALID_OAUTH_STATE',
        message:
          'The OAuth state token could not be verified on this server instance. Set a consistent AUTH_SECRET in your server environment variables and reconnect.',
      };
    case 'replayed_state':
      return {
        code: 'INVALID_OAUTH_STATE',
        message:
          'This GitHub authorization link was already used. Start a fresh connection from PRISM AI.',
      };
    case 'expired_state':
      return {
        code: 'INVALID_OAUTH_STATE',
        message:
          'The GitHub authorization request expired after 10 minutes. Start a fresh connection and complete authorization promptly.',
      };
    case 'nonce_mismatch':
      return {
        code: 'INVALID_OAUTH_STATE',
        message:
          'The OAuth verification cookie did not match this authorization request. Close any extra GitHub auth tabs and try connecting again.',
      };
    case 'malformed_state':
    default:
      return {
        code: 'INVALID_OAUTH_STATE',
        message:
          'The OAuth state returned by GitHub was invalid. Start a fresh connection from PRISM AI.',
      };
  }
}
