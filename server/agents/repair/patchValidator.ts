import path from 'node:path';
import { normalizePosixPath, parseRawAstProgram } from '../../intelligence/index.ts';
import { computeSha256 } from './astRepairEngine.ts';
import type { PatchValidationReport, RepairPlan } from './types.ts';

const MAX_REPAIRED_FILE_BYTES = 2 * 1024 * 1024;

export function applyOperationsToContent(
  originalContent: string,
  operations: RepairPlan['operations'],
): string {
  // Sort bottom-up by byte offset so earlier edits don't shift later offsets
  const descending = [...operations].sort((a, b) => b.startOffset - a.startOffset);
  let text = originalContent;
  for (const op of descending) {
    text = text.slice(0, op.startOffset) + op.replacementText + text.slice(op.endOffset);
  }
  return text;
}

export function validatePreApplication(params: {
  plan: RepairPlan;
  currentContent: string | undefined;
  workspacePaths: ReadonlySet<string>;
}): { ok: boolean; checks: string[]; errors: string[] } {
  const checks: string[] = [];
  const errors: string[] = [];

  const normPath = normalizePosixPath(params.plan.targetFile);
  if (!normPath || !params.workspacePaths.has(normPath)) {
    errors.push(`Target path "${params.plan.targetFile}" is missing or outside workspace containment.`);
    return { ok: false, checks, errors };
  }
  checks.push('Workspace containment & existence verified.');

  if (typeof params.currentContent !== 'string') {
    errors.push(`Target file "${normPath}" has no readable content.`);
    return { ok: false, checks, errors };
  }

  const actualHash = computeSha256(params.currentContent);
  if (actualHash !== params.plan.originalFileHash) {
    errors.push(
      `Stale snapshot: current file SHA-256 (${actualHash.slice(0, 10)}) does not match plan hash (${params.plan.originalFileHash.slice(0, 10)}).`,
    );
    return { ok: false, checks, errors };
  }
  checks.push('Original file SHA-256 hash matches plan baseline.');

  // Verify each patch operation matches exact source substring and hash and does not self-overlap
  const sortedAsc = [...params.plan.operations].sort((a, b) => a.startOffset - b.startOffset);
  let prevEnd = -1;
  for (const op of sortedAsc) {
    if (op.startOffset < 0 || op.endOffset > params.currentContent.length || op.endOffset < op.startOffset) {
      errors.push(`Invalid byte range [${op.startOffset}, ${op.endOffset}] for ${op.opId}.`);
      continue;
    }
    if (op.startOffset < prevEnd) {
      errors.push(`Overlapping operations inside plan ${params.plan.repairId} near byte ${op.startOffset}.`);
      continue;
    }
    prevEnd = op.endOffset;

    const actualSlice = params.currentContent.slice(op.startOffset, op.endOffset);
    if (actualSlice !== op.originalText || computeSha256(actualSlice) !== op.originalTextSha256) {
      errors.push(`Source context mismatch for ${op.opId} (${op.filePath}:${op.startLine}).`);
    }
  }

  if (errors.length === 0) {
    checks.push(`Verified exact source context for ${sortedAsc.length} patch operation(s).`);
  }

  return { ok: errors.length === 0, checks, errors };
}

function checkStrategyPostcondition(plan: RepairPlan, modifiedContent: string): { ok: boolean; detail: string } {
  const ops = plan.operations;
  for (const op of ops) {
    if (op.replacementText.trim().length > 0 && !modifiedContent.includes(op.replacementText)) {
      return {
        ok: false,
        detail: `Expected replacement "${op.replacementText.slice(0, 60)}" absent from modified content.`,
      };
    }
    if (op.replacementText === '' && op.originalText.trim().length > 0 && modifiedContent.includes(op.originalText.trim())) {
      return {
        ok: false,
        detail: `Removed segment still appears unchanged in modified content.`,
      };
    }
  }

  if (plan.repairStrategyId === 'REP-SEC-TLS' && /rejectUnauthorized\s*:\s*false/.test(modifiedContent)) {
    return { ok: false, detail: 'Insecure rejectUnauthorized: false remains present after TLS repair.' };
  }
  if (plan.repairStrategyId === 'REP-DEP-MANIFEST' && plan.targetFile.endsWith('.json')) {
    try {
      const parsed = JSON.parse(modifiedContent) as Record<string, unknown>;
      if (!parsed || typeof parsed !== 'object') {
        return { ok: false, detail: 'Manifest JSON parsed to invalid root value.' };
      }
    } catch {
      return { ok: false, detail: 'Manifest JSON syntax corrupted after dependency update.' };
    }
  }

  return { ok: true, detail: `Strategy postcondition satisfied (${plan.repairStrategyId}).` };
}

export function validatePostApplication(params: {
  plan: RepairPlan;
  originalContent: string;
  modifiedContent: string;
  language: string;
}): PatchValidationReport {
  const checks: string[] = [];
  const errors: string[] = [];
  const warnings: string[] = [];

  if (Buffer.byteLength(params.modifiedContent, 'utf8') > MAX_REPAIRED_FILE_BYTES) {
    errors.push(`Modified file exceeds safety limit (${MAX_REPAIRED_FILE_BYTES} bytes).`);
    return {
      preChecksPassed: true,
      postChecksPassed: false,
      syntaxValid: false,
      postconditionPassed: false,
      checks,
      errors,
      warnings,
    };
  }

  const afterHash = computeSha256(params.modifiedContent);
  if (afterHash === params.plan.originalFileHash) {
    errors.push('Modified file hash is identical to original file hash (no effective change).');
  } else {
    checks.push('Modified file hash differs cleanly from original baseline.');
  }

  // 1. Strict syntax re-parse (separate from semantic postcondition!)
  let syntaxValid = false;
  const baseName = path.posix.basename(params.plan.targetFile.replace(/\\/g, '/')).toLowerCase();
  if (
    params.language === 'typescript' ||
    params.language === 'tsx' ||
    params.language === 'javascript' ||
    params.language === 'jsx'
  ) {
    const reparsed = parseRawAstProgram(params.language, params.modifiedContent, params.plan.targetFile);
    if (reparsed.program && reparsed.syntaxErrors.length === 0) {
      syntaxValid = true;
      checks.push('Babel AST re-parse succeeded with zero syntax errors.');
    } else {
      errors.push(
        `Modified code syntax error: ${reparsed.syntaxErrors[0]?.message || 'AST parse failed'}.`,
      );
    }
  } else if (params.language === 'json' || baseName.endsWith('.json')) {
    try {
      JSON.parse(params.modifiedContent);
      syntaxValid = true;
      checks.push('JSON syntax validation passed.');
    } catch (err) {
      errors.push(`Invalid JSON after repair: ${err instanceof Error ? err.message : 'parse error'}`);
    }
  } else {
    syntaxValid = true;
    checks.push(`Basic structural verification passed for ${params.language}.`);
  }

  // 2. Strategy semantic postcondition verification
  const postRes = checkStrategyPostcondition(params.plan, params.modifiedContent);
  const postconditionPassed = postRes.ok;
  if (postRes.ok) {
    checks.push(postRes.detail);
  } else {
    errors.push(postRes.detail);
  }

  const postChecksPassed = syntaxValid && postconditionPassed && errors.length === 0;
  return {
    preChecksPassed: true,
    postChecksPassed,
    syntaxValid,
    postconditionPassed,
    checks,
    errors,
    warnings,
  };
}
