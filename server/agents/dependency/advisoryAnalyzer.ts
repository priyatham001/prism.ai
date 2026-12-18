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

export function computeCvssV3BaseScore(vector: string): { version: string; score: number } | null {
  const match = vector.trim().match(/^CVSS:(3\.[01])\/(.+)$/i);
  if (!match) return null;
  const version = match[1];
  const metrics: Record<string, string> = {};
  for (const part of match[2].split('/')) {
    const [k, v] = part.split(':');
    if (k && v) metrics[k.toUpperCase()] = v.toUpperCase();
  }

  const avMap: Record<string, number> = { N: 0.85, A: 0.62, L: 0.55, P: 0.2 };
  const acMap: Record<string, number> = { L: 0.77, H: 0.44 };
  const uiMap: Record<string, number> = { N: 0.85, R: 0.62 };
  const ciaMap: Record<string, number> = { H: 0.56, L: 0.22, N: 0 };
  const scopeChanged = metrics['S'] === 'C';
  const prMap: Record<string, number> = scopeChanged
    ? { N: 0.85, L: 0.68, H: 0.5 }
    : { N: 0.85, L: 0.62, H: 0.27 };

  const av = avMap[metrics['AV']];
  const ac = acMap[metrics['AC']];
  const pr = prMap[metrics['PR']];
  const ui = uiMap[metrics['UI']];
  const c = ciaMap[metrics['C']];
  const i = ciaMap[metrics['I']];
  const a = ciaMap[metrics['A']];
  if (
    av === undefined ||
    ac === undefined ||
    pr === undefined ||
    ui === undefined ||
    !metrics['S'] ||
    c === undefined ||
    i === undefined ||
    a === undefined
  ) {
    return null;
  }

  const iss = 1 - (1 - c) * (1 - i) * (1 - a);
  if (iss <= 0) return { version, score: 0 };
  const impact = scopeChanged
    ? 7.52 * (iss - 0.029) - 3.25 * Math.pow(iss - 0.02, 15)
    : 6.42 * iss;
  const exploitability = 8.22 * av * ac * pr * ui;
  if (impact <= 0) return { version, score: 0 };
  const raw = scopeChanged
    ? Math.min(1.08 * (impact + exploitability), 10)
    : Math.min(impact + exploitability, 10);
  // FIRST CVSS v3.x roundup to 1 decimal place
  const rounded = Math.ceil(raw * 10 - 1e-9) / 10;
  return { version, score: Math.max(0, Math.min(10, rounded)) };
}

export function severityFromCvssScore(score: number): DependencySeverity {
  if (score >= 9.0) return 'critical';
  if (score >= 7.0) return 'high';
  if (score >= 4.0) return 'medium';
  if (score > 0) return 'low';
  return 'informational';
}

function mapOsvSeverity(
  vuln: Record<string, unknown>,
  cvssScore?: number,
): DependencySeverity {
  const dbSpec = vuln['database_specific'] as Record<string, unknown> | undefined;
  const rawSev = typeof dbSpec?.['severity'] === 'string' ? dbSpec['severity'].trim().toUpperCase() : '';
  if (rawSev === 'CRITICAL') return 'critical';
  if (rawSev === 'HIGH') return 'high';
  if (rawSev === 'MODERATE' || rawSev === 'MEDIUM') return 'medium';
  if (rawSev === 'LOW') return 'low';
  if (typeof cvssScore === 'number' && Number.isFinite(cvssScore)) {
    return severityFromCvssScore(cvssScore);
  }
  return 'medium';
}

function normalizeOsvVulnRecord(
  pkg: AdvisoryQueryTarget,
  vuln: Record<string, unknown>,
): NormalizedAdvisory | null {
  const advisoryId = typeof vuln['id'] === 'string' ? vuln['id'] : '';
  if (!advisoryId) return null;

  const detailsStr =
    typeof vuln['details'] === 'string' ? vuln['details'].replace(/\s+/g, ' ').trim().slice(0, 600) : undefined;
  const summary =
    (typeof vuln['summary'] === 'string' && vuln['summary']) ||
    (detailsStr ? detailsStr.slice(0, 240) : `Security advisory ${advisoryId}`);

  const aliases = Array.isArray(vuln['aliases'])
    ? (vuln['aliases'] as unknown[]).filter((a): a is string => typeof a === 'string')
    : [];
  const cveIds = Array.from(
    new Set([advisoryId, ...aliases].filter((id) => /^CVE-\d{4}-\d+/i.test(id)).map((id) => id.toUpperCase())),
  );

  const dbSpec = vuln['database_specific'] as Record<string, unknown> | undefined;
  const cweIds = Array.isArray(dbSpec?.['cwe_ids'])
    ? Array.from(
        new Set(
          (dbSpec['cwe_ids'] as unknown[])
            .filter((c): c is string => typeof c === 'string' && /^CWE-\d+$/i.test(c.trim()))
            .map((c) => c.trim().toUpperCase()),
        ),
      )
    : undefined;

  let cvssScore: number | undefined;
  let cvssVersion: string | undefined;
  let cvssVector: string | undefined;
  if (Array.isArray(vuln['severity'])) {
    for (const sEntry of vuln['severity'] as Array<Record<string, unknown>>) {
      const scoreRaw = typeof sEntry?.['score'] === 'string' ? sEntry['score'].trim() : '';
      if (!scoreRaw) continue;
      if (/^CVSS:3\.[01]\//i.test(scoreRaw)) {
        cvssVector = scoreRaw;
        const parsedCvss = computeCvssV3BaseScore(scoreRaw);
        if (parsedCvss) {
          cvssVersion = parsedCvss.version;
          cvssScore = parsedCvss.score;
          break;
        }
      }
    }
  }
  const dbCvss = dbSpec?.['cvss'] as Record<string, unknown> | undefined;
  if (cvssScore === undefined && typeof dbCvss?.['score'] === 'number' && Number.isFinite(dbCvss['score'])) {
    cvssScore = dbCvss['score'];
    cvssVersion = typeof dbCvss['version'] === 'string' ? dbCvss['version'] : '3.1';
  }

  const allRefs: string[] = [];
  let referenceUrl: string | undefined;
  if (Array.isArray(vuln['references'])) {
    const refs = (vuln['references'] as Array<Record<string, unknown>>).filter(
      (r) => typeof r?.['url'] === 'string' && /^https?:\/\//i.test(String(r['url'])),
    );
    for (const r of refs) allRefs.push(String(r['url']));
    const ghsaRef = refs.find((r) => String(r['url']).includes('github.com/advisories/'));
    const advisoryRef = refs.find((r) => r['type'] === 'ADVISORY');
    const webRef = refs.find((r) => r['type'] === 'WEB');
    referenceUrl = String((ghsaRef || advisoryRef || webRef || refs[0])?.['url'] || '');
    if (!referenceUrl) referenceUrl = undefined;
  }
  if (!referenceUrl) {
    referenceUrl = /^GHSA-/i.test(advisoryId)
      ? `https://github.com/advisories/${encodeURIComponent(advisoryId)}`
      : `https://osv.dev/vulnerability/${encodeURIComponent(advisoryId)}`;
  }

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
    ...(cveIds.length > 0 ? { cveIds } : {}),
    ...(cweIds && cweIds.length > 0 ? { cweIds } : {}),
    ...(typeof cvssScore === 'number' ? { cvssScore } : {}),
    ...(cvssVersion ? { cvssVersion } : {}),
    ...(cvssVector ? { cvssVector } : {}),
    packageName: pkg.packageName,
    ecosystem: pkg.ecosystem,
    severity: mapOsvSeverity(vuln, cvssScore),
    summary,
    ...(detailsStr ? { details: detailsStr } : {}),
    referenceUrl,
    ...(allRefs.length > 0 ? { referenceUrls: Array.from(new Set([referenceUrl, ...allRefs])) } : {}),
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

      const advCves = adv.cveIds?.length
        ? adv.cveIds
        : Array.from(
            new Set([adv.advisoryId, ...adv.aliases].filter((id) => /^CVE-\d{4}-\d+/i.test(id))),
          );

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
        ...(adv.referenceUrls ? { advisoryUrls: adv.referenceUrls } : {}),
        ...(advCves.length > 0 ? { cveIds: advCves } : {}),
        ...(adv.cweIds && adv.cweIds.length > 0 ? { cweIds: adv.cweIds } : {}),
        ...(typeof adv.cvssScore === 'number' ? { cvssScore: adv.cvssScore } : {}),
        ...(adv.cvssVersion ? { cvssVersion: adv.cvssVersion } : {}),
        ...(adv.cvssVector ? { cvssVector: adv.cvssVector } : {}),
        affectedRange: rangeStr,
        fixedVersion,
        evidence: `Resolved ${item.packageName}@${item.resolvedVersion} matches ${adv.advisoryId} affected range (${rangeStr})${item.dependencyPath.length > 1 ? ` via path ${item.dependencyPath.join(' -> ')}` : ''}.`,
        explanation: `${adv.details || adv.summary}${item.isDev ? ' (Note: classified as devDependency — evaluate whether shipped in runtime bundles or CI only.)' : ''} ${repairCompat.rationale}`,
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
