import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { normalizePosixPath, parseRawAstProgram } from '../../intelligence/index.ts';
import type {
  IsolatedTestRunRecord,
  SyntaxCheckFileResult,
  TestExecutionSummary,
} from './types.ts';

const DEFAULT_TEST_TIMEOUT_MS = 8000;
const DEFAULT_MAX_OUTPUT_BYTES = 32 * 1024;

function buildSanitizedChildEnv(): Record<string, string> {
  const safeKeys = [
    'PATH',
    'Path',
    'PATHEXT',
    'SystemRoot',
    'SYSTEMROOT',
    'COMSPEC',
    'TEMP',
    'TMP',
    'HOME',
    'USERPROFILE',
  ];
  const env: Record<string, string> = { NODE_ENV: 'test' };
  for (const k of safeKeys) {
    const val = process.env[k];
    if (typeof val === 'string' && val.length > 0) {
      env[k] = val;
    }
  }
  return env;
}

function checkBalancedDelimiters(content: string): string | null {
  const stack: string[] = [];
  const pairs: Record<string, string> = { '(': ')', '[': ']', '{': '}' };
  const closeToOpen: Record<string, string> = { ')': '(', ']': '[', '}': '{' };
  let quote: string | null = null;
  let escaped = false;

  for (let i = 0; i < content.length; i += 1) {
    const ch = content[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (quote) {
      if (ch === '\\') escaped = true;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '#') {
      while (i < content.length && content[i] !== '\n') i += 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (pairs[ch]) stack.push(ch);
    else if (closeToOpen[ch]) {
      const expected = closeToOpen[ch];
      const top = stack.pop();
      if (top !== expected) {
        return `Unbalanced delimiter '${ch}' at character ${i + 1}.`;
      }
    }
  }
  if (stack.length > 0) {
    return `Unclosed delimiter '${stack[stack.length - 1]}' at end of file.`;
  }
  return null;
}

export function checkFilesSyntaxIndependently(
  files: Array<{ path: string; content: string; language: string }>,
): SyntaxCheckFileResult[] {
  const results: SyntaxCheckFileResult[] = [];
  for (const f of files) {
    const lang = f.language;
    if (
      lang === 'typescript' ||
      lang === 'tsx' ||
      lang === 'javascript' ||
      lang === 'jsx'
    ) {
      const { program, syntaxErrors } = parseRawAstProgram(lang, f.content, f.path);
      const valid = Boolean(program) && syntaxErrors.length === 0;
      results.push({
        filePath: f.path,
        language: lang,
        supported: true,
        valid,
        errors: syntaxErrors.map((e) => `Line ${e.line}:${e.column} ${e.message}`),
      });
    } else if (lang === 'json' || f.path.toLowerCase().endsWith('.json')) {
      try {
        JSON.parse(f.content);
        results.push({
          filePath: f.path,
          language: 'json',
          supported: true,
          valid: true,
          errors: [],
        });
      } catch (err) {
        results.push({
          filePath: f.path,
          language: 'json',
          supported: true,
          valid: false,
          errors: [err instanceof Error ? err.message : 'Invalid JSON syntax.'],
        });
      }
    } else if (lang === 'python') {
      const delimErr = checkBalancedDelimiters(f.content);
      results.push({
        filePath: f.path,
        language: 'python',
        supported: true,
        valid: delimErr === null,
        errors: delimErr ? [delimErr] : [],
      });
    } else {
      results.push({
        filePath: f.path,
        language: lang || 'unknown',
        supported: false,
        valid: true,
        errors: [],
      });
    }
  }
  return results;
}

async function runSingleIsolatedTestSnapshot(params: {
  files: Array<{ path: string; content: string }>;
  testFiles: string[];
  requestedCommand?: string;
  timeoutMs: number;
  maxOutputBytes: number;
  signal?: AbortSignal;
}): Promise<IsolatedTestRunRecord> {
  // Security policy: never execute arbitrary shell strings or package scripts
  if (params.requestedCommand && params.requestedCommand.trim()) {
    const trimmed = params.requestedCommand.trim();
    const isSafeNodeTest = /^node\s+--test(?:\s+[A-Za-z0-9_./-]+)*$/.test(trimmed);
    if (!isSafeNodeTest) {
      return {
        executed: false,
        executionStatus: 'blocked',
        command: trimmed,
        exitCode: null,
        durationMs: 0,
        outputTruncated: false,
        stdoutPreview: '',
        stderrPreview: '',
        blockedReason: `Disallowed test command blocked by sandbox policy ("${trimmed.slice(0, 80)}"). Only allowlisted node --test file executions are permitted.`,
      };
    }
  }

  const validTestPaths: string[] = [];
  for (const tf of params.testFiles) {
    const norm = normalizePosixPath(tf);
    if (!norm) {
      return {
        executed: false,
        executionStatus: 'blocked',
        command: `node --test ${tf}`,
        exitCode: null,
        durationMs: 0,
        outputTruncated: false,
        stdoutPreview: '',
        stderrPreview: '',
        blockedReason: `Rejected unsafe test path "${tf}".`,
      };
    }
    if (params.files.some((f) => normalizePosixPath(f.path) === norm)) {
      validTestPaths.push(norm);
    }
  }

  if (validTestPaths.length === 0) {
    return {
      executed: false,
      executionStatus: 'not_requested',
      command: 'node --test',
      exitCode: null,
      durationMs: 0,
      outputTruncated: false,
      stdoutPreview: '',
      stderrPreview: '',
      blockedReason: 'No isolated runnable test files supplied inside workspace snapshot.',
    };
  }

  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'prism-verify-sandbox-'));
  const t0 = Date.now();

  try {
    const realTmp = await fs.realpath(tmpRoot);
    const prefix = realTmp.endsWith(path.sep) ? realTmp : `${realTmp}${path.sep}`;

    for (const f of params.files) {
      const norm = normalizePosixPath(f.path);
      if (!norm) continue;
      const dest = path.resolve(realTmp, norm);
      if (!dest.startsWith(prefix)) continue;
      await fs.mkdir(path.dirname(dest), { recursive: true });
      await fs.writeFile(dest, f.content, 'utf8');
    }

    const args = ['--test', ...validTestPaths];
    const cmdLabel = `node ${args.join(' ')}`;

    return await new Promise<IsolatedTestRunRecord>((resolve) => {
      let stdoutBuf = '';
      let stderrBuf = '';
      let totalBytes = 0;
      let outputTruncated = false;
      let timedOut = false;
      let settled = false;

      const child = spawn(process.execPath, args, {
        cwd: realTmp,
        env: buildSanitizedChildEnv(),
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });

      const finish = (status: IsolatedTestRunRecord['executionStatus'], exitCode: number | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        params.signal?.removeEventListener('abort', onAbort);
        resolve({
          executed: true,
          executionStatus: status,
          command: cmdLabel,
          exitCode,
          durationMs: Math.max(1, Date.now() - t0),
          outputTruncated,
          stdoutPreview: stdoutBuf,
          stderrPreview: stderrBuf,
        });
      };

      const appendChunk = (chunk: Buffer, target: 'out' | 'err') => {
        if (totalBytes >= params.maxOutputBytes) {
          outputTruncated = true;
          return;
        }
        const remaining = params.maxOutputBytes - totalBytes;
        const slice = chunk.length > remaining ? chunk.subarray(0, remaining) : chunk;
        if (chunk.length > remaining) outputTruncated = true;
        totalBytes += slice.length;
        const str = slice.toString('utf8');
        if (target === 'out') stdoutBuf += str;
        else stderrBuf += str;
      };

      child.stdout?.on('data', (d: Buffer) => appendChunk(d, 'out'));
      child.stderr?.on('data', (d: Buffer) => appendChunk(d, 'err'));

      const timer = setTimeout(() => {
        timedOut = true;
        try {
          child.kill('SIGTERM');
        } catch {
          // ignore kill failures
        }
        finish('timed_out', null);
      }, params.timeoutMs);

      const onAbort = () => {
        try {
          child.kill('SIGTERM');
        } catch {
          // ignore kill failures
        }
        finish('execution_error', null);
      };
      params.signal?.addEventListener('abort', onAbort, { once: true });

      child.on('error', () => {
        finish('execution_error', null);
      });

      child.on('close', (code) => {
        if (timedOut) {
          finish('timed_out', code);
        } else {
          finish(code === 0 ? 'passed' : 'failed', code);
        }
      });
    });
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true }).catch(() => {});
  }
}

export async function runIsolatedVerificationTests(params: {
  executeTests: boolean;
  originalFiles: Array<{ path: string; content: string }>;
  repairedFiles: Array<{ path: string; content: string }>;
  testFiles: string[];
  requestedCommand?: string;
  timeoutMs?: number;
  maxOutputBytes?: number;
  signal?: AbortSignal;
}): Promise<TestExecutionSummary> {
  if (!params.executeTests) {
    return {
      requested: false,
      newlyPassing: false,
      stillFailing: false,
      newlyFailing: false,
      summary: 'Isolated test execution was not requested for this verification run.',
    };
  }

  const timeoutMs = Math.max(150, Math.min(15_000, params.timeoutMs ?? DEFAULT_TEST_TIMEOUT_MS));
  const maxOutputBytes = Math.max(512, Math.min(256 * 1024, params.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES));

  const repairedRun = await runSingleIsolatedTestSnapshot({
    files: params.repairedFiles,
    testFiles: params.testFiles,
    requestedCommand: params.requestedCommand,
    timeoutMs,
    maxOutputBytes,
    signal: params.signal,
  });

  if (
    !repairedRun.executed ||
    repairedRun.executionStatus === 'blocked' ||
    repairedRun.executionStatus === 'not_requested'
  ) {
    return {
      requested: true,
      repairedRun,
      newlyPassing: false,
      stillFailing: false,
      newlyFailing: false,
      summary: repairedRun.blockedReason || 'Test execution did not run.',
    };
  }

  const baselineRun = await runSingleIsolatedTestSnapshot({
    files: params.originalFiles,
    testFiles: params.testFiles,
    requestedCommand: params.requestedCommand,
    timeoutMs,
    maxOutputBytes,
    signal: params.signal,
  });

  const origPassed = baselineRun.executionStatus === 'passed';
  const repPassed = repairedRun.executionStatus === 'passed';

  const newlyPassing = !origPassed && repPassed;
  const stillFailing = !origPassed && !repPassed;
  const newlyFailing = origPassed && !repPassed;

  return {
    requested: true,
    baselineRun,
    repairedRun,
    newlyPassing,
    stillFailing,
    newlyFailing,
    summary: newlyFailing
      ? `Regression in tests: baseline passed (${baselineRun.command}) while repaired workspace failed (${repairedRun.executionStatus}).`
      : newlyPassing
        ? `Repaired workspace tests now pass cleanly (${repairedRun.command}, exit 0).`
        : repPassed
          ? `Isolated tests passed cleanly on both original and repaired snapshots (${repairedRun.command}).`
          : `Tests finished with status "${repairedRun.executionStatus}" (exit ${repairedRun.exitCode ?? 'null'}).`,
  };
}
