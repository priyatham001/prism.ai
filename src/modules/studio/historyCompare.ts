import type {
  CodeFinding,
  CodeFindingSeverity,
  CodeReviewHistoryEntry,
} from '../../types/contracts';

export interface ScanSeverityChange {
  findingKey: string;
  title: string;
  filePath: string;
  startLine: number;
  fromSeverity: CodeFindingSeverity;
  toSeverity: CodeFindingSeverity;
}

export interface ScanComparisonResult {
  baselineScanId: string;
  targetScanId: string;
  resolutionReliable: boolean;
  reliabilityWarning: string | null;
  newFindings: CodeFinding[];
  resolvedFindings: CodeFinding[];
  unconfirmedMissing: CodeFinding[];
  recurringFindings: CodeFinding[];
  severityChanges: ScanSeverityChange[];
  changedFiles: string[];
}

function findingIdentityKey(finding: CodeFinding): string {
  const normPath = finding.filePath.replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase();
  const rule = (finding.ruleId || finding.title || 'rule').trim().toLowerCase();
  return `${normPath}::${rule}::${finding.startLine || 1}`;
}

export function compareScanSnapshots(
  baseline: CodeReviewHistoryEntry,
  target: CodeReviewHistoryEntry,
): ScanComparisonResult {
  const baseStatus = baseline.scanStatus ?? 'completed';
  const targetStatus = target.scanStatus ?? 'completed';

  const baseFindings = baseline.snapshotReport?.findings || [];
  const targetFindings = target.snapshotReport?.findings || [];

  const hasBothSnapshots = Boolean(baseline.snapshotReport) && Boolean(target.snapshotReport);
  const bothCompleted = baseStatus === 'completed' && targetStatus === 'completed';
  const resolutionReliable = hasBothSnapshots && bothCompleted;

  let reliabilityWarning: string | null = null;
  if (!hasBothSnapshots) {
    reliabilityWarning =
      'One or both selected scans do not include a full findings snapshot; resolution claims cannot be verified.';
  } else if (!bothCompleted) {
    reliabilityWarning = `Cannot mark missing findings as resolved because scan status is ${baseStatus} vs ${targetStatus}. Only completed scans confirm resolution.`;
  }

  const baseMap = new Map<string, CodeFinding>();
  for (const f of baseFindings) {
    baseMap.set(findingIdentityKey(f), f);
  }

  const targetMap = new Map<string, CodeFinding>();
  for (const f of targetFindings) {
    targetMap.set(findingIdentityKey(f), f);
  }

  const newFindings: CodeFinding[] = [];
  const recurringFindings: CodeFinding[] = [];
  const severityChanges: ScanSeverityChange[] = [];

  for (const [key, tf] of targetMap.entries()) {
    const bf = baseMap.get(key);
    if (!bf) {
      newFindings.push(tf);
    } else {
      recurringFindings.push(tf);
      if (bf.severity !== tf.severity) {
        severityChanges.push({
          findingKey: key,
          title: tf.title,
          filePath: tf.filePath,
          startLine: tf.startLine,
          fromSeverity: bf.severity,
          toSeverity: tf.severity,
        });
      }
    }
  }

  const resolvedFindings: CodeFinding[] = [];
  const unconfirmedMissing: CodeFinding[] = [];
  for (const [key, bf] of baseMap.entries()) {
    if (!targetMap.has(key)) {
      if (resolutionReliable) {
        resolvedFindings.push(bf);
      } else {
        unconfirmedMissing.push(bf);
      }
    }
  }

  const changedFileSet = new Set<string>();
  const baseFiles = new Set(
    (baseline.filePaths || []).concat(baseFindings.map((f) => f.filePath)),
  );
  const targetFiles = new Set(
    (target.filePaths || []).concat(targetFindings.map((f) => f.filePath)),
  );

  for (const fp of baseFiles) {
    if (!targetFiles.has(fp)) changedFileSet.add(fp);
  }
  for (const fp of targetFiles) {
    if (!baseFiles.has(fp)) changedFileSet.add(fp);
  }
  for (const f of newFindings) changedFileSet.add(f.filePath);
  for (const f of resolvedFindings) changedFileSet.add(f.filePath);
  for (const f of unconfirmedMissing) changedFileSet.add(f.filePath);
  for (const sc of severityChanges) changedFileSet.add(sc.filePath);

  return {
    baselineScanId: baseline.scanId,
    targetScanId: target.scanId,
    resolutionReliable,
    reliabilityWarning,
    newFindings,
    resolvedFindings,
    unconfirmedMissing,
    recurringFindings,
    severityChanges,
    changedFiles: Array.from(changedFileSet).sort(),
  };
}
