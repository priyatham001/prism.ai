import type {
  AdvisoryAffectedRange,
  DependencyEcosystem,
  DependencyRepairRisk,
} from './types.ts';

export interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
  prerelease: string[];
  raw: string;
}

const SEMVER_EXACT_RE =
  /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+([0-9A-Za-z.-]+))?$/;

export function parseSemver(raw: string): ParsedSemver | null {
  const cleaned = raw.trim();
  const match = cleaned.match(SEMVER_EXACT_RE);
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ? match[4].split('.') : [],
    raw: cleaned.replace(/^v/, ''),
  };
}

function comparePrerelease(a: string[], b: string[]): number {
  if (a.length === 0 && b.length === 0) return 0;
  if (a.length === 0) return 1; // Release > pre-release
  if (b.length === 0) return -1;

  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i += 1) {
    if (i >= a.length) return -1;
    if (i >= b.length) return 1;
    const pa = a[i];
    const pb = b[i];
    if (pa === pb) continue;
    const aNum = /^\d+$/.test(pa);
    const bNum = /^\d+$/.test(pb);
    if (aNum && bNum) return Number(pa) < Number(pb) ? -1 : 1;
    if (aNum) return -1; // Numeric identifiers have lower precedence than non-numeric
    if (bNum) return 1;
    return pa < pb ? -1 : 1;
  }
  return 0;
}

export function compareSemver(aStr: string, bStr: string): number {
  const a = parseSemver(aStr);
  const b = parseSemver(bStr);
  if (!a || !b) {
    return aStr.localeCompare(bStr);
  }
  if (a.major !== b.major) return a.major < b.major ? -1 : 1;
  if (a.minor !== b.minor) return a.minor < b.minor ? -1 : 1;
  if (a.patch !== b.patch) return a.patch < b.patch ? -1 : 1;
  return comparePrerelease(a.prerelease, b.prerelease);
}

interface PartialVersion {
  major: number;
  minor: number | null;
  patch: number | null;
  prerelease: string[];
}

function parsePartialSemver(raw: string): PartialVersion | null {
  const trimmed = raw.trim().replace(/^v/, '');
  if (!trimmed || trimmed === '*' || trimmed.toLowerCase() === 'x') return null;

  const preSplit = trimmed.split('-');
  const core = preSplit[0].split('+')[0];
  const pre = preSplit.length > 1 ? preSplit.slice(1).join('-').split('+')[0].split('.') : [];
  const parts = core.split('.');
  if (parts.length > 3) return null;

  const parseSeg = (s: string | undefined): number | null => {
    if (s === undefined || s === '*' || s.toLowerCase() === 'x') return null;
    if (!/^\d+$/.test(s)) return Number.NaN;
    return Number(s);
  };

  const major = parseSeg(parts[0]);
  const minor = parts.length >= 2 ? parseSeg(parts[1]) : null;
  const patch = parts.length >= 3 ? parseSeg(parts[2]) : null;
  if (
    major === null ||
    Number.isNaN(major) ||
    Number.isNaN(minor) ||
    Number.isNaN(patch)
  ) {
    return null;
  }
  return { major, minor, patch, prerelease: pre };
}

interface PrimitiveComparator {
  op: '=' | '<' | '<=' | '>' | '>=';
  ver: ParsedSemver;
}

function makeSemver(major: number, minor: number, patch: number, prerelease: string[] = []): ParsedSemver {
  const base = `${major}.${minor}.${patch}`;
  return {
    major,
    minor,
    patch,
    prerelease,
    raw: prerelease.length > 0 ? `${base}-${prerelease.join('.')}` : base,
  };
}

function expandNpmToken(token: string): PrimitiveComparator[] | null {
  const t = token.trim();
  if (!t || t === '*' || t.toLowerCase() === 'x' || t.toLowerCase() === 'latest') {
    return [{ op: '>=', ver: makeSemver(0, 0, 0) }];
  }

  if (t.startsWith('^')) {
    const p = parsePartialSemver(t.slice(1));
    if (!p) return null;
    const min = makeSemver(p.major, p.minor ?? 0, p.patch ?? 0, p.prerelease);
    let upper: ParsedSemver;
    if (p.major > 0) {
      upper = makeSemver(p.major + 1, 0, 0, ['0']);
    } else if (p.minor !== null && p.minor > 0) {
      upper = makeSemver(0, p.minor + 1, 0, ['0']);
    } else if (p.minor === 0 && p.patch !== null) {
      upper = makeSemver(0, 0, p.patch + 1, ['0']);
    } else if (p.minor === 0) {
      upper = makeSemver(0, 1, 0, ['0']);
    } else {
      upper = makeSemver(1, 0, 0, ['0']);
    }
    return [
      { op: '>=', ver: min },
      { op: '<', ver: upper },
    ];
  }

  if (t.startsWith('~')) {
    const p = parsePartialSemver(t.slice(1));
    if (!p) return null;
    const min = makeSemver(p.major, p.minor ?? 0, p.patch ?? 0, p.prerelease);
    const upper =
      p.minor === null
        ? makeSemver(p.major + 1, 0, 0, ['0'])
        : makeSemver(p.major, p.minor + 1, 0, ['0']);
    return [
      { op: '>=', ver: min },
      { op: '<', ver: upper },
    ];
  }

  const opMatch = t.match(/^(>=|<=|>|<|=)(.+)$/);
  if (opMatch) {
    const op = opMatch[1] as PrimitiveComparator['op'];
    const p = parsePartialSemver(opMatch[2]);
    if (!p) {
      if (opMatch[2].trim() === '*' || opMatch[2].trim().toLowerCase() === 'x') {
        return [{ op: '>=', ver: makeSemver(0, 0, 0) }];
      }
      return null;
    }
    if (p.minor === null || p.patch === null) {
      const low = makeSemver(p.major, p.minor ?? 0, p.patch ?? 0);
      const high =
        p.minor === null
          ? makeSemver(p.major + 1, 0, 0, ['0'])
          : makeSemver(p.major, p.minor + 1, 0, ['0']);
      if (op === '>') return [{ op: '>=', ver: high }];
      if (op === '>=') return [{ op: '>=', ver: low }];
      if (op === '<') return [{ op: '<', ver: low }];
      if (op === '<=') return [{ op: '<', ver: high }];
      return [
        { op: '>=', ver: low },
        { op: '<', ver: high },
      ];
    }
    return [{ op, ver: makeSemver(p.major, p.minor, p.patch, p.prerelease) }];
  }

  const plain = parsePartialSemver(t);
  if (!plain) return null;
  if (plain.minor === null) {
    return [
      { op: '>=', ver: makeSemver(plain.major, 0, 0) },
      { op: '<', ver: makeSemver(plain.major + 1, 0, 0, ['0']) },
    ];
  }
  if (plain.patch === null) {
    return [
      { op: '>=', ver: makeSemver(plain.major, plain.minor, 0) },
      { op: '<', ver: makeSemver(plain.major, plain.minor + 1, 0, ['0']) },
    ];
  }
  return [
    { op: '=', ver: makeSemver(plain.major, plain.minor, plain.patch, plain.prerelease) },
  ];
}

function parseNpmOrClause(clause: string): PrimitiveComparator[] | null {
  const trimmed = clause.trim();
  if (!trimmed) return null;

  // Hyphen range: `A - B`
  const hyphenParts = trimmed.split(/\s+-\s+/);
  if (hyphenParts.length === 2) {
    const left = parsePartialSemver(hyphenParts[0]);
    const right = parsePartialSemver(hyphenParts[1]);
    if (!left || !right) return null;
    const low = makeSemver(left.major, left.minor ?? 0, left.patch ?? 0, left.prerelease);
    const comps: PrimitiveComparator[] = [{ op: '>=', ver: low }];
    if (right.minor === null) {
      comps.push({ op: '<', ver: makeSemver(right.major + 1, 0, 0, ['0']) });
    } else if (right.patch === null) {
      comps.push({ op: '<', ver: makeSemver(right.major, right.minor + 1, 0, ['0']) });
    } else {
      comps.push({
        op: '<=',
        ver: makeSemver(right.major, right.minor, right.patch, right.prerelease),
      });
    }
    return comps;
  }

  // Coalesce space after comparator operators like `>= 1.2.3` -> `>=1.2.3`
  const normalized = trimmed.replace(/(>=|<=|>|<|=|\^|~)\s+/g, '$1');
  const tokens = normalized.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return null;

  const out: PrimitiveComparator[] = [];
  for (const tok of tokens) {
    const expanded = expandNpmToken(tok);
    if (!expanded) return null;
    out.push(...expanded);
  }
  return out;
}

export function isNonRegistrySpec(spec: string): boolean {
  const lower = spec.trim().toLowerCase();
  return (
    lower.startsWith('http://') ||
    lower.startsWith('https://') ||
    lower.startsWith('git://') ||
    lower.startsWith('git+') ||
    lower.startsWith('file:') ||
    lower.startsWith('workspace:') ||
    lower.startsWith('link:') ||
    lower.startsWith('npm:') ||
    /^[a-z0-9_.-]+\/[a-z0-9_.-]+(?:#.*)?$/i.test(lower)
  );
}

export function isValidNpmRange(rangeSpec: string): boolean {
  const trimmed = rangeSpec.trim();
  if (!trimmed) return false;
  if (isNonRegistrySpec(trimmed)) return true; // URL/file/workspace specs evaluated separately
  const clauses = trimmed.split('||');
  if (clauses.some((c) => !c.trim())) return false;
  return clauses.every((c) => parseNpmOrClause(c) !== null);
}

function testComparator(ver: ParsedSemver, comp: PrimitiveComparator): boolean {
  const cmp = compareSemver(ver.raw, comp.ver.raw);
  switch (comp.op) {
    case '=':
      return cmp === 0;
    case '>':
      return cmp > 0;
    case '>=':
      return cmp >= 0;
    case '<':
      return cmp < 0;
    case '<=':
      return cmp <= 0;
  }
}

export function satisfiesNpmRange(versionStr: string, rangeSpec: string): boolean {
  const ver = parseSemver(versionStr);
  if (!ver) return false;
  const trimmed = rangeSpec.trim();
  if (!trimmed || trimmed === '*' || trimmed === 'latest') return true;
  if (isNonRegistrySpec(trimmed)) return true;

  const clauses = trimmed.split('||');
  for (const clause of clauses) {
    const comps = parseNpmOrClause(clause);
    if (!comps) continue;
    if (!comps.every((c) => testComparator(ver, c))) continue;

    // Standard npm prerelease guard: prerelease matches only if same [major, minor, patch] tuple exists cleanly
    if (ver.prerelease.length > 0) {
      const sameTuplePre = comps.some(
        (c) =>
          c.ver.prerelease.length > 0 &&
          c.ver.major === ver.major &&
          c.ver.minor === ver.minor &&
          c.ver.patch === ver.patch,
      );
      if (!sameTuplePre) continue;
    }
    return true;
  }
  return false;
}

export function doNpmRangesOverlap(rangeA: string, rangeB: string): boolean {
  if (!isValidNpmRange(rangeA) || !isValidNpmRange(rangeB)) return true;
  if (isNonRegistrySpec(rangeA) || isNonRegistrySpec(rangeB)) return true;

  const clausesA = rangeA.split('||').map(parseNpmOrClause).filter((x): x is PrimitiveComparator[] => Boolean(x));
  const clausesB = rangeB.split('||').map(parseNpmOrClause).filter((x): x is PrimitiveComparator[] => Boolean(x));
  const candidates = new Set<string>(['0.0.0', '0.0.1', '0.1.0', '1.0.0', '999.0.0']);

  for (const cl of [...clausesA, ...clausesB]) {
    for (const cmp of cl) {
      const v = cmp.ver;
      candidates.add(v.raw);
      candidates.add(`${v.major}.${v.minor}.${v.patch + 1}`);
      candidates.add(`${v.major}.${v.minor + 1}.0`);
      candidates.add(`${v.major + 1}.0.0`);
      if (v.patch > 0) candidates.add(`${v.major}.${v.minor}.${v.patch - 1}`);
      if (v.minor > 0) candidates.add(`${v.major}.${v.minor - 1}.999`);
    }
  }

  for (const c of candidates) {
    if (satisfiesNpmRange(c, rangeA) && satisfiesNpmRange(c, rangeB)) {
      return true;
    }
  }
  return false;
}

// =========================================================================
// PEP 440 Version Parsing & Specifier Evaluation (PyPI)
// =========================================================================

export interface ParsedPep440 {
  epoch: number;
  release: number[];
  preType: 'a' | 'b' | 'rc' | null;
  preNum: number;
  postNum: number | null;
  devNum: number | null;
  raw: string;
}

const PEP440_RE =
  /^(?:(\d+)!)?(\d+(?:\.\d+)*)(?:[-_.]?(a|alpha|b|beta|c|rc)[-_.]?(\d*))?(?:\.post(\d+))?(?:\.dev(\d+))?(?:\+[A-Za-z0-9.]+)?$/i;

export function parsePep440Version(raw: string): ParsedPep440 | null {
  const cleaned = raw.trim();
  const m = cleaned.match(PEP440_RE);
  if (!m) return null;
  const release = m[2].split('.').map(Number);
  if (release.some(Number.isNaN)) return null;

  let preType: 'a' | 'b' | 'rc' | null = null;
  if (m[3]) {
    const t = m[3].toLowerCase();
    if (t === 'a' || t === 'alpha') preType = 'a';
    else if (t === 'b' || t === 'beta') preType = 'b';
    else preType = 'rc';
  }

  return {
    epoch: m[1] ? Number(m[1]) : 0,
    release,
    preType,
    preNum: m[4] ? Number(m[4]) : 0,
    postNum: m[5] ? Number(m[5]) : null,
    devNum: m[6] ? Number(m[6]) : null,
    raw: cleaned,
  };
}

function preTagOrder(p: ParsedPep440): number {
  if (p.devNum !== null && p.preType === null && p.postNum === null) return -2; // pure .dev precedes everything
  if (p.preType === 'a') return -1;
  if (p.preType === 'b') return 0;
  if (p.preType === 'rc') return 1;
  if (p.postNum !== null) return 3;
  return 2; // final release
}

export function comparePep440(aStr: string, bStr: string): number {
  const a = parsePep440Version(aStr);
  const b = parsePep440Version(bStr);
  if (!a || !b) return aStr.localeCompare(bStr);

  if (a.epoch !== b.epoch) return a.epoch < b.epoch ? -1 : 1;
  const len = Math.max(a.release.length, b.release.length);
  for (let i = 0; i < len; i += 1) {
    const av = a.release[i] ?? 0;
    const bv = b.release[i] ?? 0;
    if (av !== bv) return av < bv ? -1 : 1;
  }

  const ao = preTagOrder(a);
  const bo = preTagOrder(b);
  if (ao !== bo) return ao < bo ? -1 : 1;

  if (a.preNum !== b.preNum) return a.preNum < b.preNum ? -1 : 1;
  if ((a.postNum ?? -1) !== (b.postNum ?? -1)) return (a.postNum ?? -1) < (b.postNum ?? -1) ? -1 : 1;
  if ((a.devNum ?? 999999) !== (b.devNum ?? 999999)) return (a.devNum ?? 999999) < (b.devNum ?? 999999) ? -1 : 1;
  return 0;
}

export function isValidPep440Spec(spec: string): boolean {
  const cleaned = spec.trim();
  if (!cleaned || cleaned === '*') return true;
  if (isNonRegistrySpec(cleaned)) return true;
  const parts = cleaned.split(',').map((s) => s.trim()).filter(Boolean);
  if (parts.length === 0) return false;
  return parts.every((part) => {
    const m = part.match(/^(===|==|~=|!=|>=|<=|>|<)\s*(.+)$/);
    if (!m) return parsePep440Version(part) !== null;
    const vRaw = m[2].replace(/\.\*$/, '');
    return parsePep440Version(vRaw) !== null;
  });
}

export function satisfiesPep440Spec(versionStr: string, spec: string): boolean {
  const cleaned = spec.trim();
  if (!cleaned || cleaned === '*') return true;
  const parsed = parsePep440Version(versionStr);
  if (!parsed) return false;

  const clauses = cleaned.split(',').map((s) => s.trim()).filter(Boolean);
  for (const cl of clauses) {
    const m = cl.match(/^(===|==|~=|!=|>=|<=|>|<)\s*(.+)$/);
    if (!m) {
      if (comparePep440(versionStr, cl) !== 0) return false;
      continue;
    }
    const op = m[1];
    const target = m[2].trim();
    if (op === '===' || op === '==') {
      if (target.endsWith('.*')) {
        const prefix = target.slice(0, -2);
        if (versionStr !== prefix && !versionStr.startsWith(`${prefix}.`)) return false;
      } else if (comparePep440(versionStr, target) !== 0) {
        return false;
      }
    } else if (op === '!=') {
      if (comparePep440(versionStr, target.replace(/\.\*$/, '')) === 0) return false;
    } else if (op === '>=') {
      if (comparePep440(versionStr, target) < 0) return false;
    } else if (op === '>') {
      if (comparePep440(versionStr, target) <= 0) return false;
    } else if (op === '<=') {
      if (comparePep440(versionStr, target) > 0) return false;
    } else if (op === '<') {
      if (comparePep440(versionStr, target) >= 0) return false;
    } else if (op === '~=') {
      if (comparePep440(versionStr, target) < 0) return false;
      const tParsed = parsePep440Version(target);
      if (!tParsed || tParsed.release.length < 2) return false;
      const upperParts = [...tParsed.release.slice(0, -1)];
      upperParts[upperParts.length - 1] += 1;
      const upperStr = upperParts.join('.');
      if (comparePep440(versionStr, upperStr) >= 0) return false;
    }
  }
  return true;
}

// =========================================================================
// Unified Ecosystem Comparisons & Advisory / Upgrade Evaluation
// =========================================================================

export function compareVersionsByEcosystem(
  a: string,
  b: string,
  ecosystem: DependencyEcosystem,
): number {
  return ecosystem === 'pypi' ? comparePep440(a, b) : compareSemver(a, b);
}

export function isVersionWithinAdvisoryRanges(
  versionStr: string,
  ranges: AdvisoryAffectedRange[],
  affectedVersions: string[],
  ecosystem: DependencyEcosystem,
): boolean {
  if (affectedVersions.includes(versionStr)) {
    return true;
  }

  const cmp = (x: string, y: string) => compareVersionsByEcosystem(x, y, ecosystem);

  for (const range of ranges) {
    if (range.type === 'GIT') continue;
    // Track sequential OSV range events carefully: introduced -> fixed/lastAffected
    let activeFloor: string | null = null;
    for (const ev of range.events) {
      if (ev.introduced !== undefined) {
        activeFloor = ev.introduced;
      } else if (ev.fixed !== undefined) {
        if (activeFloor !== null) {
          const geFloor = activeFloor === '0' || cmp(versionStr, activeFloor) >= 0;
          const ltFixed = cmp(versionStr, ev.fixed) < 0;
          if (geFloor && ltFixed) return true;
        } else if (cmp(versionStr, ev.fixed) < 0) {
          return true;
        }
        activeFloor = null;
      } else if (ev.lastAffected !== undefined) {
        if (activeFloor !== null) {
          const geFloor = activeFloor === '0' || cmp(versionStr, activeFloor) >= 0;
          const leLast = cmp(versionStr, ev.lastAffected) <= 0;
          if (geFloor && leLast) return true;
        } else if (cmp(versionStr, ev.lastAffected) <= 0) {
          return true;
        }
        activeFloor = null;
      }
    }
    // Unclosed range (`introduced` with no upper fix/lastAffected yet)
    if (activeFloor !== null) {
      if (activeFloor === '0' || cmp(versionStr, activeFloor) >= 0) {
        return true;
      }
    }
  }

  return false;
}

export function assessUpgradeCompatibility(params: {
  ecosystem: DependencyEcosystem;
  isDirect: boolean;
  declaredConstraint: string | null;
  resolvedVersion: string | null;
  fixedVersion?: string;
}): {
  repairEligible: boolean;
  repairRisk: DependencyRepairRisk;
  manualReviewRequired: boolean;
  rationale: string;
} {
  if (!params.fixedVersion) {
    return {
      repairEligible: false,
      repairRisk: 'manual_only',
      manualReviewRequired: true,
      rationale: 'No verified upstream fixed version is available in advisory data.',
    };
  }

  if (!params.isDirect) {
    return {
      repairEligible: false,
      repairRisk: 'manual_only',
      manualReviewRequired: true,
      rationale: 'Transitive dependency cannot be updated directly without adjusting parent constraints or lockfile overrides.',
    };
  }

  if (params.ecosystem === 'npm') {
    const cur = params.resolvedVersion ? parseSemver(params.resolvedVersion) : null;
    const fix = parseSemver(params.fixedVersion);
    if (!cur || !fix) {
      return {
        repairEligible: false,
        repairRisk: 'high',
        manualReviewRequired: true,
        rationale: 'Cannot verify semver major-version safety boundaries for the proposed fix.',
      };
    }

    const crossesMajor =
      fix.major !== cur.major || (cur.major === 0 && fix.minor !== cur.minor);
    const fitsDeclared =
      params.declaredConstraint && isValidNpmRange(params.declaredConstraint)
        ? satisfiesNpmRange(params.fixedVersion, params.declaredConstraint)
        : false;

    if (crossesMajor) {
      return {
        repairEligible: false,
        repairRisk: 'high',
        manualReviewRequired: true,
        rationale: `Upgrading ${cur.raw} -> ${fix.raw} crosses a breaking semver boundary (requires compatibility testing).`,
      };
    }

    if (fitsDeclared) {
      return {
        repairEligible: true,
        repairRisk: 'low',
        manualReviewRequired: false,
        rationale: `Patch/minor fix ${fix.raw} stays within the declared manifest range ${params.declaredConstraint}.`,
      };
    }

    return {
      repairEligible: true,
      repairRisk: 'medium',
      manualReviewRequired: true,
      rationale: `Minor fix ${fix.raw} requires updating declared manifest constraint ${params.declaredConstraint || ''} and verifying API behavior.`,
    };
  }

  // PyPI conservative assessment
  const curPy = params.resolvedVersion ? parsePep440Version(params.resolvedVersion) : null;
  const fixPy = parsePep440Version(params.fixedVersion);
  if (!curPy || !fixPy) {
    return {
      repairEligible: false,
      repairRisk: 'manual_only',
      manualReviewRequired: true,
      rationale: 'Unable to verify PEP 440 compatibility for automatic repair.',
    };
  }
  const sameMajor = (curPy.release[0] ?? 0) === (fixPy.release[0] ?? 0);
  if (!sameMajor || (curPy.release[0] === 0 && (curPy.release[1] ?? 0) !== (fixPy.release[1] ?? 0))) {
    return {
      repairEligible: false,
      repairRisk: 'high',
      manualReviewRequired: true,
      rationale: `Upgrading ${curPy.raw} -> ${fixPy.raw} crosses major/0.x compatibility boundaries.`,
    };
  }
  return {
    repairEligible: true,
    repairRisk: 'medium',
    manualReviewRequired: true,
    rationale: `Non-major PyPI upgrade to ${fixPy.raw} available; verify pinned requirements and transitive compatibility.`,
  };
}
