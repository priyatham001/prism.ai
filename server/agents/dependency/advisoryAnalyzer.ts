import { makeDependencyFindingId } from './dependencyGraphAnalyzer.ts';
import { normalizePypiPackageName } from './manifestParser.ts';
import { getDependencyRule } from './rules.ts';
import type {
  AdvisoryAffectedRange,
  AdvisoryLookupResult,
  AdvisoryProvider,
  AdvisoryQueryTarget,
  AdvisorySnapshotInput,
  DependencyFinding,
  DependencyInventoryItem,
  DependencySeverity,
  NormalizedAdvisory,
} from './types.ts';
import {
  assessUpgradeCompatibility,
  compareVersionsByEcosystem,
  isVersionWithinAdvisoryRanges,
} from './versionAnalyzer.ts';

const DEFAULT_MAX_ADVISORY_AGE_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const DEFAULT_ADVISORY_TIMEOUT_MS = 4500;

export function makeAdvisoryPackageKey(ecosystem: 'npm' | 'PyPI', packageName: string): string {
  const norm = ecosystem === 'PyPI' ? normalizePypiPackageName(packageName) : packageName.trim();
  return `${ecosystem}::${norm}`;
}

export function createSnapshotAdvisoryProvider(
  snapshot: AdvisorySnapshotInput,
  nowMs: number = Date.now(),
): AdvisoryProvider {
  const maxAgeMs = snapshot.maxAgeMs ?? DEFAULT_MAX_ADVISORY_AGE_MS;
  const parsedTs = Date.parse(snapshot.retrievedAt);
  const validTs = Number.isFinite(parsedTs);
  const isStale = !validTs || nowMs - parsedTs > maxAgeMs;

  const map = new Map<string, NormalizedAdvisory[]>();
  for (const adv of snapshot.advisories) {
    const k = makeAdvisoryPackageKey(adv.ecosystem, adv.packageName);
    const list = map.get(k) ?? [];
    list.push(adv);
    map.set(k, list);
  }

  return {
    name: snapshot.source || 'verified-local-advisory-snapshot',
    async lookupAdvisories(targets: AdvisoryQueryTarget[]): Promise<AdvisoryLookupResult> {
      const subset = new Map<string, NormalizedAdvisory[]>();
      for (const t of targets) {
        const k = makeAdvisoryPackageKey(t.ecosystem, t.packageName);
        const hits = map.get(k);
        if (hits && hits.length > 0) {
          subset.set(k, hits);
        }
      }
      return {
        status: isStale ? 'stale' : 'available',
        source: snapshot.source || 'verified-local-advisory-snapshot',
        retrievedAt: validTs ? new Date(parsedTs).toISOString() : snapshot.retrievedAt,
        isStale,
        advisoriesByPackageKey: subset,
        warnings: isStale
          ? [`Advisory snapshot (${snapshot.retrievedAt}) exceeds maximum freshness window (${Math.round(maxAgeMs / 3600000)}h).`]
          : [],
      };
    },
  };
}

function mapOsvSeverity(vuln: Record<string, unknown>): DependencySeverity {
  const dbSpec = vuln['database_specific'] as Record<string, unknown> | undefined;
  const rawSev = typeof dbSpec?.['severity'] === 'string' ? dbSpec['severity'].toUpperCase() : '';
  if (rawSev === 'CRITICAL') return 'critical';
  if (rawSev === 'HIGH') return 'high';
  if (rawSev === 'MODERATE' || rawSev === 'MEDIUM') return 'medium';
  if (rawSev === 'LOW') return 'low';
  return 'high';
}

function normalizeOsvVulnRecord(
  pkg: AdvisoryQueryTarget,
  vuln: Record<string, unknown>,
): NormalizedAdvisory | null {
  const advisoryId = typeof vuln['id'] === 'string' ? vuln['id'] : '';
  if (!advisoryId) return null;

  const summary =
    (typeof vuln['summary'] === 'string' && vuln['summary']) ||
    (typeof vuln['details'] === 'string' ? vuln['details'].slice(0, 220) : `Security advisory ${advisoryId}`);

  const aliases = Array.isArray(vuln['aliases'])
    ? (vuln['aliases'] as unknown[]).filter((a): a is string => typeof a === 'string')
    : [];

  let referenceUrl: string | undefined;
  if (Array.isArray(vuln['references'])) {
    const advisoryRef = (vuln['references'] as Array<Record<string, unknown>>).find(
      (r) => typeof r?.['url'] === 'string' && (r['type'] === 'ADVISORY' || r['type'] === 'WEB'),
    );
    if (advisoryRef && typeof advisoryRef['url'] === 'string') {
      referenceUrl = advisoryRef['url'];
    }
  }
  if (!referenceUrl) referenceUrl = `https://osv.dev/vulnerability/${encodeURIComponent(advisoryId)}`;

  const affectedRanges: AdvisoryAffectedRange[] = [];
  const affectedVersions: string[] = [];
  const fixedVersions: string[] = [];

  const affectedArr = Array.isArray(vuln['affected']) ? (vuln['affected'] as Array<Record<string, unknown>>) : [];
  const targetNorm =
    pkg.ecosystem === 'PyPI' ? normalizePypiPackageName(pkg.packageName) : pkg.packageName;

  for (const aff of affectedArr) {
    const affPkg = aff['package'] as Record<string, unknown> | undefined;
    if (affPkg) {
      const affEco = typeof affPkg['ecosystem'] === 'string' ? affPkg['ecosystem'] : '';
      const affName = typeof affPkg['name'] === 'string' ? affPkg['name'] : '';
      const normAff = affEco === 'PyPI' ? normalizePypiPackageName(affName) : affName;
      if (affEco && affEco !== pkg.ecosystem) continue;
      if (affName && normAff !== targetNorm) continue;
    }

    if (Array.isArray(aff['versions'])) {
      for (const v of aff['versions']) {
        if (typeof v === 'string') affectedVersions.push(v);
      }
    }

    if (Array.isArray(aff['ranges'])) {
      for (const r of aff['ranges'] as Array<Record<string, unknown>>) {
        const rType = r['type'] === 'SEMVER' || r['type'] === 'ECOSYSTEM' ? r['type'] : 'GIT';
        const events = Array.isArray(r['events'])
          ? (r['events'] as Array<Record<string, unknown>>).map((ev) => ({
              ...(typeof ev['introduced'] === 'string' ? { introduced: ev['introduced'] } : {}),
              ...(typeof ev['fixed'] === 'string' ? { fixed: ev['fixed'] } : {}),
              ...(typeof ev['last_affected'] === 'string' ? { lastAffected: ev['last_affected'] } : {}),
            }))
          : [];
        for (const ev of events) {
          if (ev.fixed) fixedVersions.push(ev.fixed);
        }
        if (events.length > 0) {
          affectedRanges.push({ type: rType, events });
        }
      }
    }
  }

  return {
    advisoryId,
    aliases,
    packageName: pkg.packageName,
    ecosystem: pkg.ecosystem,
    severity: mapOsvSeverity(vuln),
    summary,
    referenceUrl,
    affectedRanges,
    affectedVersions,
    fixedVersions,
    publishedAt: typeof vuln['published'] === 'string' ? vuln['published'] : undefined,
  };
}

// Local in-memory cache (keyed only by public ecosystem::name, zero tokens/credentials stored)
const osvVulnDetailCache = new Map<string, { fetchedAt: number; data: Record<string, unknown> }>();

export function createOsvLiveAdvisoryProvider(timeoutMs = DEFAULT_ADVISORY_TIMEOUT_MS): AdvisoryProvider {
  return {
    name: 'osv.dev/v1',
    async lookupAdvisories(
      targets: AdvisoryQueryTarget[],
      signal?: AbortSignal,
    ): Promise<AdvisoryLookupResult> {
      const retrievedAt = new Date().toISOString();
      const map = new Map<string, NormalizedAdvisory[]>();
      const warnings: string[] = [];

      const queryable = targets.filter((t) => Boolean(t.version)).slice(0, 120);
      if (queryable.length === 0) {
        return {
          status: 'available',
          source: 'osv.dev/v1',
          retrievedAt,
          isStale: false,
          advisoriesByPackageKey: map,
          warnings,
        };
      }

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      const onOuterAbort = () => controller.abort();
      signal?.addEventListener('abort', onOuterAbort, { once: true });

      try {
        const resp = await fetch('https://api.osv.dev/v1/querybatch', {
          method: 'POST',
          signal: controller.signal,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            queries: queryable.map((q) => ({
              package: { name: q.packageName, ecosystem: q.ecosystem },
              version: q.version,
            })),
          }),
        });

        if (!resp.ok) {
          return {
            status: 'unavailable',
            source: 'osv.dev/v1',
            retrievedAt,
            isStale: false,
            advisoriesByPackageKey: map,
            warnings: [`OSV advisory API returned HTTP ${resp.status}; vulnerability coverage degraded.`],
          };
        }

        const batchData = (await resp.json()) as {
          results?: Array<{ vulns?: Array<{ id: string; modified?: string }> }>;
        };
        const results = batchData.results ?? [];

        // Fetch full advisory payloads (OSV querybatch only returns id/modified) with bounded concurrency
        const detailTasks: Array<{ idx: number; id: string }> = [];
        for (let i = 0; i < results.length; i += 1) {
          for (const v of results[i]?.vulns ?? []) {
            if (v?.id) detailTasks.push({ idx: i, id: v.id });
          }
        }

        let partial = false;
        const vulnDetailsById = new Map<string, Record<string, unknown>>();
        const uniqueIds = Array.from(new Set(detailTasks.map((d) => d.id))).slice(0, 60);

        for (let start = 0; start < uniqueIds.length; start += 8) {
          if (controller.signal.aborted) break;
          const chunk = uniqueIds.slice(start, start + 8);
          await Promise.all(
            chunk.map(async (vulnId) => {
              const cached = osvVulnDetailCache.get(vulnId);
              if (cached && Date.now() - cached.fetchedAt < DEFAULT_MAX_ADVISORY_AGE_MS) {
                vulnDetailsById.set(vulnId, cached.data);
                return;
              }
              try {
                const vResp = await fetch(
                  `https://api.osv.dev/v1/vulns/${encodeURIComponent(vulnId)}`,
                  { signal: controller.signal },
                );
                if (vResp.ok) {
                  const full = (await vResp.json()) as Record<string, unknown>;
                  osvVulnDetailCache.set(vulnId, { fetchedAt: Date.now(), data: full });
                  vulnDetailsById.set(vulnId, full);
                } else {
                  partial = true;
                }
              } catch {
                partial = true;
              }
            }),
          );
        }

        for (const task of detailTasks) {
          const pkg = queryable[task.idx];
          const full = vulnDetailsById.get(task.id);
          if (!pkg || !full) continue;
          const norm = normalizeOsvVulnRecord(pkg, full);
          if (!norm) continue;
          const k = makeAdvisoryPackageKey(pkg.ecosystem, pkg.packageName);
          const list = map.get(k) ?? [];
          list.push(norm);
          map.set(k, list);
        }

        return {
          status: partial ? 'partial' : 'available',
          source: 'osv.dev/v1',
          retrievedAt,
          isStale: false,
          advisoriesByPackageKey: map,
          warnings: partial
            ? ['Some OSV advisory detail records could not be retrieved within timeout.']
            : [],
        };
      } catch (err) {
        return {
          status: 'unavailable',
          source: 'osv.dev/v1',
          retrievedAt,
          isStale: false,
          advisoriesByPackageKey: map,
          warnings: [
            `Advisory lookup unavailable (${err instanceof Error ? err.message : 'network/timeout error'}); continuing local manifest & lockfile analysis.`,
          ],
        };
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onOuterAbort);
      }
    },
  };
}

function formatAdvisoryRange(adv: NormalizedAdvisory): string {
  const parts: string[] = [];
  for (const r of adv.affectedRanges) {
    let curIntro = '';
    for (const ev of r.events) {
      if (ev.introduced !== undefined) curIntro = ev.introduced;
      else if (ev.fixed !== undefined) {
        parts.push(`${curIntro ? `>=${curIntro} ` : ''}<${ev.fixed}`);
        curIntro = '';
      } else if (ev.lastAffected !== undefined) {
        parts.push(`${curIntro ? `>=${curIntro} ` : ''}<=${ev.lastAffected}`);
        curIntro = '';
      }
    }
    if (curIntro) parts.push(`>=${curIntro}`);
  }
  if (parts.length === 0 && adv.affectedVersions.length > 0) {
    return adv.affectedVersions.slice(0, 6).join(', ');
  }
  return parts.join(' || ') || 'affected range';
}

function selectSmallestFixedVersion(
  resolvedVersion: string,
  fixedVersions: string[],
  ecosystem: 'npm' | 'pypi',
): string | undefined {
  const higher = fixedVersions
    .filter((fv) => compareVersionsByEcosystem(fv, resolvedVersion, ecosystem) > 0)
    .sort((a, b) => compareVersionsByEcosystem(a, b, ecosystem));
  return higher[0] ?? fixedVersions[0];
}

export function matchAdvisoriesAgainstInventory(params: {
  inventory: DependencyInventoryItem[];
  advisoryResult: AdvisoryLookupResult;
}): { findings: DependencyFinding[]; vulnerablePackageCount: number } {
  const findings: DependencyFinding[] = [];
  const vulnerablePackages = new Set<string>();

  if (params.advisoryResult.status === 'unavailable' || params.advisoryResult.status === 'stale') {
    const covRule = getDependencyRule('DEP-ADVISORY-001');
    const isStale = params.advisoryResult.status === 'stale';
    findings.push({
      findingId: makeDependencyFindingId(covRule.ruleId, params.advisoryResult.source, params.advisoryResult.status, 'cov'),
      ruleId: covRule.ruleId,
      ruleVersion: covRule.version,
      agentId: 'dependency',
      title: isStale
        ? `Vulnerability advisory data is stale (${params.advisoryResult.source})`
        : `Vulnerability advisory data unavailable (${params.advisoryResult.source})`,
      category: 'advisory_coverage',
      severity: isStale ? 'low' : 'informational',
      confidence: 0.99,
      packageName: 'advisory-feed',
      ecosystem: 'npm',
      declaredVersion: null,
      resolvedVersion: null,
      dependencyType: 'dependencies',
      isDirect: false,
      parentDependency: null,
      dependencyPath: [],
      manifestPath: null,
      lockfilePath: null,
      advisorySource: params.advisoryResult.source,
      evidence:
        params.advisoryResult.warnings[0] ||
        `Advisory source "${params.advisoryResult.source}" status is ${params.advisoryResult.status} (retrievedAt: ${params.advisoryResult.retrievedAt}).`,
      explanation: isStale
        ? 'Advisories matched against a stale snapshot may miss recently disclosed vulnerabilities.'
        : 'External advisory lookup was unavailable or disabled; absence of vulnerability findings does NOT certify packages as safe.',
      remediationGuidance: 'Refresh the vulnerability advisory snapshot or enable live OSV connectivity.',
      repairEligible: false,
      repairRisk: 'manual_only',
      suggestedTransformation: covRule.suggestedTransformation,
      manualReviewRequired: true,
      analysisLimitations: 'Offline or stale advisory coverage cannot guarantee zero-CVE status.',
      detectionMethod: 'advisory_range_match',
    });
  }

  for (const item of params.inventory) {
    // Do NOT report vulnerabilities on unresolved packages without a verified resolved version
    if (item.ecosystem === 'unsupported' || !item.resolvedVersion) continue;
    if (item.resolutionStatus === 'unresolved' || item.resolutionStatus === 'invalid_constraint') continue;

    const ecoKey: 'npm' | 'PyPI' = item.ecosystem === 'pypi' ? 'PyPI' : 'npm';
    const key = makeAdvisoryPackageKey(ecoKey, item.packageName);
    const candidates = params.advisoryResult.advisoriesByPackageKey.get(key) ?? [];
    if (candidates.length === 0) continue;

    for (const adv of candidates) {
      const matched = isVersionWithinAdvisoryRanges(
        item.resolvedVersion,
        adv.affectedRanges,
        adv.affectedVersions,
        item.ecosystem,
      );
      if (!matched) continue;

      vulnerablePackages.add(`${item.ecosystem}::${item.packageName}@${item.resolvedVersion}`);

      const ruleId = item.isDirect ? 'DEP-VULN-001' : 'DEP-TRANSITIVE-001';
      const rule = getDependencyRule(ruleId);
      const fixedVersion = selectSmallestFixedVersion(
        item.resolvedVersion,
        adv.fixedVersions,
        item.ecosystem,
      );
      const rangeStr = formatAdvisoryRange(adv);
      const repairCompat = assessUpgradeCompatibility({
        ecosystem: item.ecosystem,
        isDirect: item.isDirect,
        declaredConstraint: item.declaredConstraint,
        resolvedVersion: item.resolvedVersion,
        fixedVersion,
      });

      // Dev / optional context adjusts operational urgency without hiding real advisory data
      const contextPrefix = item.isDev
        ? '[devDependency] '
        : item.isOptional
          ? '[optionalDependency] '
          : '';
      const adjustedSeverity: DependencySeverity =
        item.isDev && adv.severity === 'critical' ? 'high' : adv.severity;

      findings.push({
        findingId: makeDependencyFindingId(
          ruleId,
          item.packageName,
          item.manifestPath || item.lockfilePath || '',
          `${adv.advisoryId}::${item.resolvedVersion}`,
        ),
        ruleId,
        ruleVersion: rule.version,
        agentId: 'dependency',
        title: `${contextPrefix}${item.isDirect ? 'Vulnerable direct' : 'Vulnerable transitive'} dependency: ${item.packageName}@${item.resolvedVersion} (${adv.advisoryId})`,
        category: 'vulnerability',
        severity: adjustedSeverity,
        confidence: params.advisoryResult.isStale ? 0.85 : 0.96,
        packageName: item.packageName,
        ecosystem: item.ecosystem,
        declaredVersion: item.declaredConstraint,
        resolvedVersion: item.resolvedVersion,
        dependencyType: item.dependencyType,
        isDirect: item.isDirect,
        parentDependency: item.parentDependency,
        dependencyPath: item.dependencyPath,
        manifestPath: item.manifestPath,
        lockfilePath: item.lockfilePath,
        ...(item.manifestLine ? { startLine: item.manifestLine, endLine: item.manifestLine } : {}),
        advisoryId: adv.advisoryId,
        advisorySource: params.advisoryResult.source,
        advisoryUrl: adv.referenceUrl,
        affectedRange: rangeStr,
        fixedVersion,
        evidence: `Resolved ${item.packageName}@${item.resolvedVersion} matches ${adv.advisoryId} affected range (${rangeStr})${item.dependencyPath.length > 1 ? ` via path ${item.dependencyPath.join(' -> ')}` : ''}.`,
        explanation: `${adv.summary}${item.isDev ? ' (Note: classified as devDependency — evaluate whether shipped in runtime bundles or CI only.)' : ''} ${repairCompat.rationale}`,
        remediationGuidance: fixedVersion
          ? `Upgrade ${item.packageName} to ${fixedVersion} or newer (${repairCompat.rationale}).`
          : rule.remediationGuidance,
        repairEligible: repairCompat.repairEligible,
        repairRisk: repairCompat.repairRisk,
        suggestedTransformation: fixedVersion
          ? `Upgrade ${item.packageName} from ${item.resolvedVersion} -> ${fixedVersion}`
          : rule.suggestedTransformation,
        manualReviewRequired: repairCompat.manualReviewRequired,
        analysisLimitations: params.advisoryResult.isStale
          ? 'Matched against stale advisory data; verify latest upstream advisory status before deployment.'
          : 'Static version range match does not prove reachable runtime execution of the vulnerable code path.',
        detectionMethod: 'advisory_range_match',
      });
    }
  }

  return {
    findings,
    vulnerablePackageCount: vulnerablePackages.size,
  };
}
