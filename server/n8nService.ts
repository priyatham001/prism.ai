import crypto from 'node:crypto';
import net from 'node:net';
import type {
  CodeFinding,
  CodeFindingAgent,
  CodeFindingConfidence,
  CodeFindingSeverity,
  N8nExecutionMetadata,
  N8nIntegrationPublicStatus,
} from '../src/types/contracts.ts';
import { redactSecretsInText } from './teamUtils.ts';

export interface N8nWebhookValidationResult {
  valid: boolean;
  url: string | null;
  reason?: string;
}

export interface N8nNormalizedFileInput {
  path: string;
  content: string;
  language: string;
  changed?: boolean;
}

export interface N8nWorkflowExecutionResult {
  executed: boolean;
  findings: CodeFinding[];
  aiSummary?: string;
  aiPriorities?: string[];
  agentHints?: Partial<Record<'security' | 'performance' | 'quality' | 'coordinator', { summary?: string; status?: 'completed' | 'failed' }>>;
  metadata: N8nExecutionMetadata;
  deduplicated?: boolean;
}

const DEFAULT_N8N_TIMEOUT_MS = 12_000;
const MIN_N8N_TIMEOUT_MS = 2_000;
const MAX_N8N_TIMEOUT_MS = 45_000;
const DEFAULT_N8N_MAX_RETRIES = 1;
const MAX_N8N_RETRIES = 3;

const activeExecutionRegistry = new Map<
  string,
  { executionId: string; userId: string; startedAt: number; promise: Promise<N8nWorkflowExecutionResult> }
>();

function parseBoundedInt(raw: string | undefined, fallback: number, min: number, max: number): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

function isBlockedPrivateOrMetadataHost(hostname: string, allowLoopback: boolean): string | null {
  const clean = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!clean) return 'Webhook hostname is empty.';

  if (
    clean === 'metadata.google.internal' ||
    clean === 'metadata' ||
    clean.endsWith('.internal') ||
    clean === '0.0.0.0' ||
    clean === '::'
  ) {
    return `Host "${clean}" is blocked by SSRF security policy.`;
  }

  const isLoopbackName = clean === 'localhost' || clean === '127.0.0.1' || clean === '::1';
  if (isLoopbackName) {
    return allowLoopback ? null : 'Loopback webhook hosts are disabled in production.';
  }

  const ipType = net.isIP(clean);
  if (ipType === 4) {
    const octets = clean.split('.').map(Number);
    const [a, b] = octets;
    // Block cloud metadata link-local (169.254.0.0/16), 127.0.0.0/8, 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16, 100.64.0.0/10
    if (a === 169 && b === 254) return 'Link-local / cloud metadata IP ranges are blocked.';
    if (a === 127) return allowLoopback ? null : 'Loopback IPv4 ranges are disabled in production.';
    if (a === 10 || a === 0) return 'Private RFC1918 / unspecified IPv4 ranges are blocked.';
    if (a === 192 && b === 168) return 'Private 192.168.0.0/16 IPv4 ranges are blocked.';
    if (a === 172 && b >= 16 && b <= 31) return 'Private 172.16.0.0/12 IPv4 ranges are blocked.';
    if (a === 100 && b >= 64 && b <= 127) return 'Carrier-grade NAT 100.64.0.0/10 range is blocked.';
  } else if (ipType === 6) {
    if (clean.startsWith('fe80:') || clean.startsWith('fc') || clean.startsWith('fd') || clean.startsWith('::ffff:169.254')) {
      return 'Private or link-local IPv6 ranges are blocked.';
    }
  }

  return null;
}

/**
 * Validates configured n8n webhook URL strictly against SSRF and unsafe protocols.
 */
export function validateN8nWebhookUrl(
  rawUrl: string | undefined,
  options?: { allowLoopbackHttp?: boolean },
): N8nWebhookValidationResult {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) {
    return { valid: false, url: null, reason: 'N8N_WEBHOOK_URL is not configured.' };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { valid: false, url: null, reason: 'N8N_WEBHOOK_URL is not a valid URL.' };
  }

  const isProd = process.env['NODE_ENV'] === 'production';
  const allowLoopback = options?.allowLoopbackHttp ?? !isProd;
  const isLoopbackHost =
    parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost' || parsed.hostname === '::1';

  if (parsed.protocol !== 'https:') {
    if (!(parsed.protocol === 'http:' && allowLoopback && isLoopbackHost)) {
      return {
        valid: false,
        url: null,
        reason: 'n8n webhook URL must use HTTPS (HTTP allowed only for local loopback tests).',
      };
    }
  }

  if (parsed.username || parsed.password) {
    return { valid: false, url: null, reason: 'n8n webhook URL must not contain embedded credentials.' };
  }

  const blockedReason = isBlockedPrivateOrMetadataHost(parsed.hostname, allowLoopback);
  if (blockedReason) {
    return { valid: false, url: null, reason: blockedReason };
  }

  return { valid: true, url: parsed.toString() };
}

export function getN8nIntegrationStatus(): N8nIntegrationPublicStatus {
  const rawUrl = (process.env['N8N_WEBHOOK_URL'] || '').trim();
  const validation = validateN8nWebhookUrl(rawUrl);
  const timeoutMs = parseBoundedInt(
    process.env['N8N_TIMEOUT_MS'],
    DEFAULT_N8N_TIMEOUT_MS,
    MIN_N8N_TIMEOUT_MS,
    MAX_N8N_TIMEOUT_MS,
  );
  const maxRetries = parseBoundedInt(
    process.env['N8N_MAX_RETRIES'],
    DEFAULT_N8N_MAX_RETRIES,
    0,
    MAX_N8N_RETRIES,
  );

  return {
    configured: Boolean(rawUrl),
    enabled: validation.valid,
    timeoutMs,
    maxRetries,
    activeExecutionsCount: activeExecutionRegistry.size,
  };
}

export function signN8nPayload(rawBody: string, secret: string, timestamp: string): string {
  return `sha256=${crypto
    .createHmac('sha256', secret)
    .update(`${timestamp}.${rawBody}`)
    .digest('hex')}`;
}

function normalizeAgent(raw: unknown): CodeFindingAgent {
  const s = typeof raw === 'string' ? raw.toLowerCase().trim() : '';
  if (s === 'security' || s === 'performance' || s === 'quality' || s === 'dependencies') {
    return s;
  }
  if (s.includes('sec') || s.includes('vuln')) return 'security';
  if (s.includes('perf')) return 'performance';
  if (s.includes('dep')) return 'dependencies';
  return 'quality';
}

function normalizeSeverity(raw: unknown): CodeFindingSeverity {
  const s = typeof raw === 'string' ? raw.toLowerCase().trim() : '';
  if (s === 'critical' || s === 'high' || s === 'medium' || s === 'low') {
    return s;
  }
  return 'medium';
}

function normalizeConfidence(raw: unknown): CodeFindingConfidence {
  if (typeof raw === 'number') {
    return raw >= 0.85 ? 'high' : raw >= 0.6 ? 'medium' : 'low';
  }
  const s = typeof raw === 'string' ? raw.toLowerCase().trim() : '';
  if (s === 'high' || s === 'medium' || s === 'low') return s;
  return 'medium';
}

function validateAndSanitizeN8nResponse(
  rawJson: unknown,
  files: N8nNormalizedFileInput[],
): {
  valid: boolean;
  findings: CodeFinding[];
  aiSummary?: string;
  aiPriorities?: string[];
  agentHints?: N8nWorkflowExecutionResult['agentHints'];
  error?: string;
} {
  if (!rawJson || typeof rawJson !== 'object' || Array.isArray(rawJson)) {
    return { valid: false, findings: [], error: 'n8n response root must be a JSON object.' };
  }
  const obj = rawJson as Record<string, unknown>;
  if (!Array.isArray(obj['findings'])) {
    return { valid: false, findings: [], error: 'n8n response missing required "findings" array.' };
  }

  const fileLineMap = new Map<string, string[]>();
  for (const f of files) {
    fileLineMap.set(f.path, f.content.split(/\r?\n/));
  }

  const findings: CodeFinding[] = [];
  for (const item of obj['findings'].slice(0, 120)) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const raw = item as Record<string, unknown>;
    const rawPath = typeof raw['filePath'] === 'string'
      ? raw['filePath'].replace(/^\/+/, '').replace(/\\/g, '/')
      : typeof raw['file'] === 'string'
        ? raw['file'].replace(/^\/+/, '').replace(/\\/g, '/')
        : '';
    const fileLines = fileLineMap.get(rawPath);
    if (!fileLines) continue; // Reject hallucinated paths outside submitted workspace

    const title = typeof raw['title'] === 'string' ? raw['title'].trim().slice(0, 180) : '';
    const description =
      typeof raw['description'] === 'string'
        ? raw['description'].trim().slice(0, 800)
        : typeof raw['explanation'] === 'string'
          ? raw['explanation'].trim().slice(0, 800)
          : '';
    if (!title || !description) continue;

    const parsedStart = Number(raw['startLine']);
    const startLine =
      Number.isFinite(parsedStart) && parsedStart >= 1
        ? Math.min(fileLines.length, Math.round(parsedStart))
        : 1;
    const parsedEnd = Number(raw['endLine']);
    const endLine =
      Number.isFinite(parsedEnd) && parsedEnd >= startLine
        ? Math.min(fileLines.length, Math.round(parsedEnd))
        : startLine;

    const actualLineSnippet = fileLines.slice(startLine - 1, endLine).join('\n').trim().slice(0, 400);
    const snippet =
      typeof raw['snippet'] === 'string' && raw['snippet'].trim()
        ? raw['snippet'].trim().slice(0, 400)
        : actualLineSnippet;

    const agent = normalizeAgent(raw['agent']);
    const severity = normalizeSeverity(raw['severity']);
    const confidence = normalizeConfidence(raw['confidence']);
    const ruleId =
      typeof raw['ruleId'] === 'string' && raw['ruleId'].trim()
        ? raw['ruleId'].trim().slice(0, 48)
        : `N8N-${agent.slice(0, 4).toUpperCase()}-001`;
    const recommendation =
      typeof raw['recommendation'] === 'string' && raw['recommendation'].trim()
        ? raw['recommendation'].trim().slice(0, 600)
        : 'Review and remediate the reported issue.';

    const idHash = crypto
      .createHash('sha1')
      .update(`n8n:${rawPath}:${startLine}:${ruleId}:${title}`)
      .digest('hex')
      .slice(0, 10);

    findings.push({
      id: `fnd_n8n_${idHash}`,
      agent,
      tool: 'PRISM n8n Workflow',
      ruleId,
      title,
      description,
      severity,
      confidence,
      confidenceScore: confidence === 'high' ? 86 : confidence === 'medium' ? 74 : 58,
      filePath: rawPath,
      startLine,
      endLine,
      snippet,
      evidence: snippet,
      explanation: description,
      recommendation,
      source: 'n8n workflow',
      verificationStatus: 'needs_human_verification',
      contributingAgents: [agent],
    });
  }

  const aiSummary =
    typeof obj['summary'] === 'string' && obj['summary'].trim()
      ? obj['summary'].trim().slice(0, 1200)
      : undefined;
  const aiPriorities = Array.isArray(obj['priorities'])
    ? obj['priorities']
        .filter((p): p is string => typeof p === 'string' && p.trim().length > 0)
        .slice(0, 4)
    : undefined;

  return {
    valid: true,
    findings,
    ...(aiSummary ? { aiSummary } : {}),
    ...(aiPriorities && aiPriorities.length > 0 ? { aiPriorities } : {}),
  };
}

/**
 * Executes an optional server-side n8n multi-agent analysis webhook with:
 * - SSRF guard
 * - Secret redaction before outbound payload
 * - Per-user execution deduplication
 * - HMAC-SHA256 request signing & Execution-ID tracking
 * - Bounded timeouts & retries
 * - Automatic, transparent fallback to PRISM local analyzers
 */
export async function executeN8nWorkflowAnalysis(params: {
  scanId: string;
  userId?: string;
  sourceLabel: string;
  files: N8nNormalizedFileInput[];
  signal?: AbortSignal;
  webhookUrlOverride?: string;
  webhookSecretOverride?: string;
  timeoutMsOverride?: number;
  maxRetriesOverride?: number;
  allowLoopbackHttp?: boolean;
  fetchImpl?: typeof fetch;
}): Promise<N8nWorkflowExecutionResult> {
  const configuredUrl = (params.webhookUrlOverride ?? process.env['N8N_WEBHOOK_URL'] ?? '').trim();
  if (!configuredUrl) {
    return {
      executed: false,
      findings: [],
      metadata: {
        executionSource: 'prism-local',
        n8nConfigured: false,
      },
    };
  }

  const validation = validateN8nWebhookUrl(configuredUrl, {
    allowLoopbackHttp: params.allowLoopbackHttp,
  });
  if (!validation.valid || !validation.url) {
    return {
      executed: false,
      findings: [],
      metadata: {
        executionSource: 'local-fallback',
        n8nConfigured: true,
        fallbackReason: validation.reason || 'Webhook URL rejected by security policy.',
      },
    };
  }

  const targetUrl = validation.url;
  const userScope = (params.userId || 'system').trim() || 'system';
  const payloadFingerprint = crypto
    .createHash('sha256')
    .update(params.files.map((f) => `${f.path}:${f.content.length}:${f.content.slice(0, 64)}`).join('|'))
    .digest('hex')
    .slice(0, 16);
  const dedupeKey = `${userScope}:${payloadFingerprint}`;

  const existing = activeExecutionRegistry.get(dedupeKey);
  if (existing && existing.userId === userScope && Date.now() - existing.startedAt < 45_000) {
    try {
      const reused = await existing.promise;
      return {
        ...reused,
        deduplicated: true,
      };
    } catch {
      // Fall through to execute cleanly
    }
  }

  const executionId = `n8n_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
  const timeoutMs =
    typeof params.timeoutMsOverride === 'number'
      ? Math.max(200, Math.min(MAX_N8N_TIMEOUT_MS, Math.round(params.timeoutMsOverride)))
      : parseBoundedInt(process.env['N8N_TIMEOUT_MS'], DEFAULT_N8N_TIMEOUT_MS, MIN_N8N_TIMEOUT_MS, MAX_N8N_TIMEOUT_MS);
  const maxRetries =
    typeof params.maxRetriesOverride === 'number'
      ? Math.max(0, Math.min(MAX_N8N_RETRIES, Math.round(params.maxRetriesOverride)))
      : parseBoundedInt(process.env['N8N_MAX_RETRIES'], DEFAULT_N8N_MAX_RETRIES, 0, MAX_N8N_RETRIES);
  const secret = (params.webhookSecretOverride ?? process.env['N8N_WEBHOOK_SECRET'] ?? '').trim();
  const fetchFn = params.fetchImpl ?? fetch;

  const redactedFiles = params.files.slice(0, 50).map((f) => ({
    path: f.path,
    language: f.language,
    changed: Boolean(f.changed),
    content: redactSecretsInText(f.content.slice(0, 20_000)).text,
  }));

  const payloadObj = {
    executionId,
    scanId: params.scanId,
    sourceLabel: params.sourceLabel,
    userScopeHash: crypto.createHash('sha256').update(userScope).digest('hex').slice(0, 12),
    requestedAt: new Date().toISOString(),
    files: redactedFiles,
  };
  const rawBody = JSON.stringify(payloadObj);

  const runPromise = (async (): Promise<N8nWorkflowExecutionResult> => {
    const startedAt = Date.now();
    let lastReason = 'n8n workflow unavailable';

    for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
      if (params.signal?.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }

      const attemptController = new AbortController();
      const timer = setTimeout(() => attemptController.abort(new Error('n8n timeout')), timeoutMs);
      timer.unref?.();

      const onCallerAbort = () => attemptController.abort(params.signal?.reason);
      params.signal?.addEventListener('abort', onCallerAbort, { once: true });

      try {
        const timestamp = new Date().toISOString();
        const headers: Record<string, string> = {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'User-Agent': 'PRISM-AI-Orchestrator/1.0',
          'X-Prism-Execution-Id': executionId,
          'X-Prism-Scan-Id': params.scanId,
          'X-Prism-Timestamp': timestamp,
        };
        if (secret) {
          headers['X-Prism-Signature'] = signN8nPayload(rawBody, secret, timestamp);
        }

        const resp = await fetchFn(targetUrl, {
          method: 'POST',
          headers,
          body: rawBody,
          signal: attemptController.signal,
        });

        if (!resp.ok) {
          lastReason = `n8n webhook returned HTTP ${resp.status}`;
          if (resp.status >= 400 && resp.status < 500 && resp.status !== 429) {
            break; // Non-retryable client rejection
          }
          if (attempt < maxRetries) {
            await new Promise((r) => setTimeout(r, 150 * (attempt + 1)));
            continue;
          }
          break;
        }

        const json = (await resp.json().catch(() => null)) as unknown;
        const validated = validateAndSanitizeN8nResponse(json, params.files);
        if (!validated.valid) {
          lastReason = validated.error || 'n8n response failed schema validation';
          break;
        }

        return {
          executed: true,
          findings: validated.findings,
          ...(validated.aiSummary ? { aiSummary: validated.aiSummary } : {}),
          ...(validated.aiPriorities ? { aiPriorities: validated.aiPriorities } : {}),
          metadata: {
            executionSource: 'n8n',
            n8nConfigured: true,
            executionId,
            latencyMs: Date.now() - startedAt,
          },
        };
      } catch (err) {
        if (params.signal?.aborted) {
          throw err;
        }
        lastReason = err instanceof Error && err.message ? err.message : 'n8n request failed';
        if (attempt < maxRetries) {
          await new Promise((r) => setTimeout(r, 150 * (attempt + 1)));
          continue;
        }
      } finally {
        clearTimeout(timer);
        params.signal?.removeEventListener('abort', onCallerAbort);
      }
    }

    return {
      executed: false,
      findings: [],
      metadata: {
        executionSource: 'local-fallback',
        n8nConfigured: true,
        executionId,
        fallbackReason: lastReason,
        latencyMs: Date.now() - startedAt,
      },
    };
  })();

  activeExecutionRegistry.set(dedupeKey, {
    executionId,
    userId: userScope,
    startedAt: Date.now(),
    promise: runPromise,
  });

  try {
    return await runPromise;
  } finally {
    const cur = activeExecutionRegistry.get(dedupeKey);
    if (cur?.executionId === executionId) {
      activeExecutionRegistry.delete(dedupeKey);
    }
  }
}
