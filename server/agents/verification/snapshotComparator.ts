import fs from 'node:fs/promises';
import path from 'node:path';
import { detectLanguage, normalizePosixPath } from '../../intelligence/index.ts';
import { computeSha256 } from '../repair/astRepairEngine.ts';
import type { RepairPlanBatch, RepairResult, RepairWorkspaceFile } from '../repair/types.ts';
import type {
  NormalizedWorkspaceMap,
  SnapshotComparisonResult,
  SnapshotFileDiff,
} from './types.ts';

const MAX_FILE_BYTES = 4 * 1024 * 1024;
const MAX_WORKSPACE_FILES = 1500;

export function buildNormalizedWorkspaceMap(
  rawFiles: Array<{ path: string; content: string; language?: string }>,
  label: string,
): NormalizedWorkspaceMap {
  const filesByPath = new Map<string, RepairWorkspaceFile>();
  const hashesByPath = new Map<string, string>();
  const boundaryErrors: string[] = [];

  if (!Array.isArray(rawFiles)) {
    boundaryErrors.push(`${label} snapshot files payload is not an array.`);
    return { filesByPath, hashesByPath, boundaryErrors };
  }

  for (const raw of rawFiles.slice(0, MAX_WORKSPACE_FILES)) {
    if (!raw || typeof raw.path !== 'string' || typeof raw.content !== 'string') {
      boundaryErrors.push(`Malformed file entry encountered inside ${label} snapshot.`);
      continue;
    }
    const norm = normalizePosixPath(raw.path);
    if (!norm) {
      boundaryErrors.push(`Blocked unsafe traversal path "${raw.path}" inside ${label} snapshot.`);
      continue;
    }
    if (Buffer.byteLength(raw.content, 'utf8') > MAX_FILE_BYTES) {
      boundaryErrors.push(`File "${norm}" exceeds max verification size (${MAX_FILE_BYTES} bytes).`);
      continue;
    }
    const sha256 = computeSha256(raw.content);
    const language = raw.language || detectLanguage(norm, raw.content).language;
    filesByPath.set(norm, { path: norm, content: raw.content, sha256, language });
    hashesByPath.set(norm, sha256);
  }

  return { filesByPath, hashesByPath, boundaryErrors };
}

export async function verifyDirectorySymlinkSafety(
  rootDir: string,
  relPaths: string[],
): Promise<string[]> {
  const errors: string[] = [];
  let realRoot: string;
  try {
    realRoot = await fs.realpath(rootDir);
  } catch (err) {
    errors.push(
      `Unable to resolve workspace root "${rootDir}": ${err instanceof Error ? err.message : 'unknown error'}`,
    );
    return errors;
  }
  const prefix = realRoot.endsWith(path.sep) ? realRoot : `${realRoot}${path.sep}`;

  for (const rel of relPaths) {
    const abs = path.resolve(realRoot, rel);
    if (!abs.startsWith(prefix) && abs !== realRoot) {
      errors.push(`Path "${rel}" resolves outside workspace root.`);
      continue;
    }
    try {
      const st = await fs.lstat(abs);
      if (st.isSymbolicLink()) {
        const targetReal = await fs.realpath(abs);
        if (targetReal !== realRoot && !targetReal.startsWith(prefix)) {
          errors.push(`Symlink escape detected at "${rel}" pointing outside workspace root.`);
        }
      }
    } catch {
      // File may not exist on disk in virtual/deleted comparison case; ignore missing
    }
  }
  return errors;
}

export function compareWorkspaceSnapshots(params: {
  originalMap: NormalizedWorkspaceMap;
  repairedMap: NormalizedWorkspaceMap;
  approvedRepairIds: string[];
  planBatch: RepairPlanBatch;
  repairResults: RepairResult[];
  extraBoundaryErrors?: string[];
}): SnapshotComparisonResult {
  const boundaryErrors = [
    ...params.originalMap.boundaryErrors,
    ...params.repairedMap.boundaryErrors,
    ...(params.extraBoundaryErrors ?? []),
  ];

  const approvedSet = new Set(params.approvedRepairIds);
  const expectedRepairIdsByFile = new Map<string, Set<string>>();

  for (const plan of params.planBatch.plans) {
    if (!approvedSet.has(plan.repairId)) continue;
    if (plan.status === 'conflict') continue;
    const norm = normalizePosixPath(plan.targetFile);
    if (!norm) continue;
    const set = expectedRepairIdsByFile.get(norm) ?? new Set<string>();
    set.add(plan.repairId);
    expectedRepairIdsByFile.set(norm, set);
  }

  for (const res of params.repairResults) {
    if (!approvedSet.has(res.repairId)) continue;
    if (res.status !== 'applied_to_repair_workspace') continue;
    const norm = normalizePosixPath(res.filePath);
    if (!norm) continue;
    const set = expectedRepairIdsByFile.get(norm) ?? new Set<string>();
    set.add(res.repairId);
    expectedRepairIdsByFile.set(norm, set);
  }

  const allPaths = Array.from(
    new Set([
      ...params.originalMap.filesByPath.keys(),
      ...params.repairedMap.filesByPath.keys(),
    ]),
  ).sort();

  const modifiedFiles: string[] = [];
  const addedFiles: string[] = [];
  const deletedFiles: string[] = [];
  const unexpectedModifiedFiles: string[] = [];
  const unexpectedAddedFiles: string[] = [];
  const unexpectedDeletedFiles: string[] = [];
  const diffs: SnapshotFileDiff[] = [];

  for (const filePath of allPaths) {
    const orig = params.originalMap.filesByPath.get(filePath) ?? null;
    const rep = params.repairedMap.filesByPath.get(filePath) ?? null;
    const associated = Array.from(expectedRepairIdsByFile.get(filePath) ?? []);
    const expectedByApprovedRepair = associated.length > 0;

    if (orig && rep) {
      if (orig.sha256 === rep.sha256) {
        diffs.push({
          filePath,
          status: 'unchanged',
          originalHash: orig.sha256,
          repairedHash: rep.sha256,
          expectedByApprovedRepair,
          associatedRepairIds: associated,
          unexpectedChange: false,
          note: expectedByApprovedRepair
            ? 'Expected modification from approved repair was not reflected in repaired content.'
            : 'Unchanged across original and repaired snapshots.',
        });
      } else {
        modifiedFiles.push(filePath);
        const unexpected = !expectedByApprovedRepair;
        if (unexpected) unexpectedModifiedFiles.push(filePath);
        diffs.push({
          filePath,
          status: 'modified',
          originalHash: orig.sha256,
          repairedHash: rep.sha256,
          expectedByApprovedRepair,
          associatedRepairIds: associated,
          unexpectedChange: unexpected,
          note: unexpected
            ? 'File was modified without an associated approved repair operation.'
            : `Modified cleanly under approved repair(s): ${associated.join(', ')}.`,
        });
      }
    } else if (!orig && rep) {
      addedFiles.push(filePath);
      const unexpected = !expectedByApprovedRepair;
      if (unexpected) unexpectedAddedFiles.push(filePath);
      diffs.push({
        filePath,
        status: 'added',
        originalHash: null,
        repairedHash: rep.sha256,
        expectedByApprovedRepair,
        associatedRepairIds: associated,
        unexpectedChange: unexpected,
        note: 'Unexpected new file introduced in repaired workspace.',
      });
    } else if (orig && !rep) {
      deletedFiles.push(filePath);
      unexpectedDeletedFiles.push(filePath);
      diffs.push({
        filePath,
        status: 'deleted',
        originalHash: orig.sha256,
        repairedHash: null,
        expectedByApprovedRepair: false,
        associatedRepairIds: associated,
        unexpectedChange: true,
        note: 'Original repository file missing from repaired workspace.',
      });
    }
  }

  const approvedRepairsWithoutFileChange: string[] = [];
  for (const plan of params.planBatch.plans) {
    if (!approvedSet.has(plan.repairId) || plan.status === 'conflict') continue;
    const norm = normalizePosixPath(plan.targetFile);
    if (!norm) continue;
    const orig = params.originalMap.hashesByPath.get(norm);
    const rep = params.repairedMap.hashesByPath.get(norm);
    if (!orig || !rep || orig === rep) {
      approvedRepairsWithoutFileChange.push(plan.repairId);
    }
  }

  const valid =
    boundaryErrors.length === 0 &&
    unexpectedModifiedFiles.length === 0 &&
    unexpectedAddedFiles.length === 0 &&
    unexpectedDeletedFiles.length === 0;

  return {
    valid,
    boundaryErrors,
    filesExamined: allPaths.length,
    modifiedFiles,
    addedFiles,
    deletedFiles,
    unexpectedModifiedFiles,
    unexpectedAddedFiles,
    unexpectedDeletedFiles,
    approvedRepairsWithoutFileChange,
    diffs,
  };
}
