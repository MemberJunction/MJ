/**
 * Committed-lockfile reading and override-pin derivation for `mj dev workspace`.
 *
 * WHY: a pnpm workspace has ONE lockfile, so joining N repos discards N committed
 * lockfiles — every `^`/`~` range re-floats to whatever is latest on generation
 * day. Measured in the field (#3795): 945 packages resolved differently from MJ's
 * committed lockfile, breaking real builds one float at a time. The cure that
 * worked was mechanical: pin the parent to what the members' lockfiles already
 * resolved. This module is that derivation — PURE file reading, NO network.
 *
 * SIDE EFFECTS: read-only filesystem access in {@link ReadMemberLockfile} only;
 * the parsers and {@link DeriveLockfilePins} are pure.
 *
 * What is read, per member with a committed lockfile:
 *  - the DIRECT dependencies of the member's importers and every `@types/*` at
 *    any depth — these define WHICH names get pinned;
 *  - EVERY resolved `name@version` at any depth — these define WHAT versions
 *    exist per name, so multi-major names are pinned per major.
 * Entries that cannot be pinned (workspace links, npm-alias resolutions,
 * git/url specifiers, non-semver versions) are returned as {@link LockfileSkip}s
 * — dropped loudly, never silently. A lockfile in a format this module cannot
 * read (npm lockfileVersion 1, pnpm < 9) is returned as an
 * {@link UnsupportedLockfile} so the command can warn — never a silent zero.
 *
 * Pin semantics (adversarial-review revision): values are EXACT versions —
 * `^resolved` let 6 of the 7 field-measured breaks straight through, including
 * a `@babel/*` PATCH bump that broke type compat. Keys are per-major when a
 * name resolves in more than one major anywhere in the members' committed
 * graphs (`"chalk@^5": "5.6.2"`, `"chalk@^4": "4.1.2"`), because one global
 * pin would force every transitive consumer cross-major; single-major names
 * get a plain `"name": "exact"` key.
 *
 * @module lib/dev-workspace/lockfile
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import type { DevDepConflict, LockfileSkip, MemberLockfile, ResolvedLockEntry, UnsupportedLockfile } from './types.js';

/** Largest lockfile we will parse (MJ's is ~4MB; anything past this is not plausibly a lockfile). */
const MAX_LOCKFILE_BYTES = 50_000_000;

/**
 * Strict SemVer 2.0.0 concrete resolution: `X.Y.Z` (no leading zeros on numeric components)
 * with optional prerelease (dot-separated identifiers; numeric identifiers reject leading zeros
 * per SemVer §9, e.g. `1.0.0-01` is invalid) and optional build metadata.
 */
const RESOLVED_VERSION_PATTERN =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;

/** Declared-specifier prefixes that resolve outside the registry — never pinnable. */
const GIT_OR_URL_SPECIFIER = /^(git\+|git:|github:|https?:|file:)/;

/** True when the string is a plain concrete semver version. */
export function IsResolvedVersion(version: string): boolean {
  return RESOLVED_VERSION_PATTERN.test(version);
}

/** Major-version number of a concrete resolution. Throws on non-semver input (precondition). */
export function MajorOf(version: string): number {
  const match = RESOLVED_VERSION_PATTERN.exec(version);
  if (match === null) {
    throw new Error(`MajorOf requires a concrete semver version, got: ${version}`);
  }
  return Number(match[1]);
}

/**
 * Semver compatibility group key for a concrete resolution:
 * - `>= 1.0.0`: major line (`"1"`, `"11"`, …) — selector `name@^11`
 * - `0.Y.Z` (`Y > 0`): minor line (`"0.8"`, `"0.9"`, …) — selector `name@^0.8`
 * - `0.0.Z`: exact patch line (`"0.0.3"`, …) — selector `name@0.0.3`
 *
 * Pre-1.0 minor releases are breaking under semver (`^0.8.11` does NOT allow `0.9.10`),
 * so grouping by compatibility line prevents lifting `0.8.x` consumers onto `0.9.x`.
 */
export function CompatKeyOf(version: string): string {
  const match = RESOLVED_VERSION_PATTERN.exec(version);
  if (match === null) {
    throw new Error(`CompatKeyOf requires a concrete semver version, got: ${version}`);
  }
  const major = BigInt(match[1]);
  const minor = BigInt(match[2]);
  const patch = BigInt(match[3]);
  if (major > 0n) return major.toString();
  if (minor > 0n) return `0.${minor.toString()}`;
  return `0.0.${patch.toString()}`;
}

/**
 * Extracts the semver compatibility key from a range or selector suffix (e.g. `^0.9.1` -> `0.9`,
 * `^0.8` -> `0.8`, `^21.0.0` -> `21`, `0.0.3` -> `0.0.3`). Returns null if no version triple/pair exists.
 */
export function CompatKeyOfRange(range: string): string | null {
  const m = /(\d+)(?:\.(\d+))?(?:\.(\d+))?/.exec(range);
  if (m === null) return null;
  const major = BigInt(m[1]);
  if (major > 0n) return major.toString();
  if (m[2] === undefined) return '0';
  const minor = BigInt(m[2]);
  if (minor > 0n) return `0.${minor.toString()}`;
  if (m[3] === undefined) return '0.0';
  return `0.0.${BigInt(m[3]).toString()}`;
}

/** Deterministic numeric sort order for compatibility keys (`0.0.1 < 0.8 < 0.9 < 1 < 2 < 10`). */
function compareCompatKeys(a: string, b: string): number {
  const pa = a.split('.').map((s) => BigInt(s));
  const pb = b.split('.').map((s) => BigInt(s));
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const da = pa[i] ?? 0n;
    const db = pb[i] ?? 0n;
    if (da !== db) return da < db ? -1 : 1;
  }
  return pa.length - pb.length;
}

/** Builds the pnpm override selector key for a compatibility group when multiple lines exist. */
export function SelectorForCompatKey(name: string, compatKey: string): string {
  return compatKey.startsWith('0.0.') ? `${name}@${compatKey}` : `${name}@^${compatKey}`;
}

/** Returns `[floor, ceiling)` semver versions for a compatibility line (`"1"` -> `["1.0.0", "2.0.0"]`, `"0.8"` -> `["0.8.0", "0.9.0"]`). */
function compatKeyBounds(compatKey: string): { Floor: string; Ceiling: string } {
  const parts = compatKey.split('.').map((s) => BigInt(s));
  if (parts.length === 1) {
    return { Floor: `${parts[0]}.0.0`, Ceiling: `${parts[0] + 1n}.0.0` };
  }
  if (parts.length === 2) {
    return { Floor: `0.${parts[1]}.0`, Ceiling: `0.${parts[1] + 1n}.0` };
  }
  return { Floor: `0.0.${parts[2]}`, Ceiling: `0.0.${parts[2] + 1n}` };
}

/** Parsed SemVer 2.0.0 version using arbitrary-precision BigInt components. */
interface ParsedSemver {
  readonly Major: bigint;
  readonly Minor: bigint;
  readonly Patch: bigint;
  readonly Prerelease: readonly string[];
}

type PrimitiveOp = '=' | '<' | '<=' | '>' | '>=';

/** One desugared primitive semver comparator inside an AND-joined comparator set. */
interface PrimitiveComparator {
  readonly Op: PrimitiveOp;
  readonly Target: ParsedSemver;
  /** True only when the comparator explicitly carried a prerelease tag (never for synthetic `-0` bounds). */
  readonly HasExplicitPrerelease: boolean;
}

/**
 * Strict comparator token grammar (no leading zeros on numeric version or numeric prerelease
 * identifiers), accepting optional operator, `v` prefix, partial/wildcard X-ranges, prerelease,
 * and build metadata.
 */
const COMPARATOR_TOKEN_PATTERN =
  /^(>=|<=|>|<|=|\^|~>?)?v?(0|[1-9]\d*|x|X|\*)(?:\.(0|[1-9]\d*|x|X|\*))?(?:\.(0|[1-9]\d*|x|X|\*))?(?:-((?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

/** Parses a concrete SemVer 2.0.0 version string into BigInt components, or null if invalid. */
function parseResolvedVersion(version: string): ParsedSemver | null {
  const match = RESOLVED_VERSION_PATTERN.exec(version);
  if (match === null) return null;
  return {
    Major: BigInt(match[1]),
    Minor: BigInt(match[2]),
    Patch: BigInt(match[3]),
    Prerelease: match[4] !== undefined ? match[4].split('.') : [],
  };
}

/** Compares two parsed concrete SemVer 2.0.0 versions per SemVer §11 with BigInt numeric precision. */
function compareParsedSemver(a: ParsedSemver, b: ParsedSemver): number {
  if (a.Major !== b.Major) return a.Major < b.Major ? -1 : 1;
  if (a.Minor !== b.Minor) return a.Minor < b.Minor ? -1 : 1;
  if (a.Patch !== b.Patch) return a.Patch < b.Patch ? -1 : 1;
  if (a.Prerelease.length === 0 && b.Prerelease.length === 0) return 0;
  if (a.Prerelease.length === 0) return 1; // release > prerelease
  if (b.Prerelease.length === 0) return -1;
  const len = Math.min(a.Prerelease.length, b.Prerelease.length);
  for (let i = 0; i < len; i++) {
    const idA = a.Prerelease[i];
    const idB = b.Prerelease[i];
    if (idA === idB) continue;
    const numA = /^\d+$/.test(idA);
    const numB = /^\d+$/.test(idB);
    if (numA && numB) {
      const ba = BigInt(idA);
      const bb = BigInt(idB);
      return ba < bb ? -1 : ba > bb ? 1 : 0;
    }
    if (numA !== numB) return numA ? -1 : 1; // SemVer §11.4.3: numeric < non-numeric
    return idA < idB ? -1 : 1;
  }
  return a.Prerelease.length - b.Prerelease.length;
}

/** Builds a primitive comparator with explicit-prerelease provenance. */
function makeComparator(
  op: PrimitiveOp,
  major: bigint,
  minor: bigint,
  patch: bigint,
  prerelease: readonly string[] = [],
  hasExplicitPrerelease: boolean = prerelease.length > 0
): PrimitiveComparator {
  return {
    Op: op,
    Target: { Major: major, Minor: minor, Patch: patch, Prerelease: prerelease },
    HasExplicitPrerelease: hasExplicitPrerelease,
  };
}

/** Builds a synthetic exclusive `<M.m.p-0` upper bound (rejects all `M.m.p-*` prereleases, per npm semver). */
function makeSyntheticUpperBound(major: bigint, minor: bigint, patch: bigint): PrimitiveComparator {
  return makeComparator('<', major, minor, patch, ['0'], false);
}

/** Expands one comparator token (`^1.0.0-beta.1`, `~1.2`, `<2.0.0`, `1.x`, `*`) into primitive comparators. */
function expandComparatorToken(rawComp: string): PrimitiveComparator[] | null {
  const comp = rawComp.trim();
  if (comp === '' || comp === '*' || comp === 'x' || comp === 'X') {
    return [makeComparator('>=', 0n, 0n, 0n)];
  }
  const m = COMPARATOR_TOKEN_PATTERN.exec(comp);
  if (m === null) return null;
  const op = m[1] ?? '=';
  const isWild = (s: string | undefined): boolean => s === undefined || s === '*' || s === 'x' || s === 'X';
  const hasMaj = !isWild(m[2]);
  const hasMin = !isWild(m[3]);
  const hasPat = !isWild(m[4]);
  if ((!hasMaj && (hasMin || hasPat)) || (!hasMin && hasPat)) return null;
  if (m[5] !== undefined && (!hasMaj || !hasMin || !hasPat)) return null;

  if (!hasMaj) {
    return op === '>' || op === '<' ? [makeSyntheticUpperBound(0n, 0n, 0n)] : [makeComparator('>=', 0n, 0n, 0n)];
  }
  const maj = BigInt(m[2]);
  const min = hasMin ? BigInt(m[3]!) : 0n;
  const pat = hasPat ? BigInt(m[4]!) : 0n;
  const pre = m[5] !== undefined ? m[5].split('.') : [];
  return expandConcreteComparator(op, maj, min, pat, hasMin, hasPat, pre);
}

/** Expands a validated non-wildcard comparator token into npm-semver-equivalent primitive comparators. */
function expandConcreteComparator(
  op: string,
  maj: bigint,
  min: bigint,
  pat: bigint,
  hasMin: boolean,
  hasPat: boolean,
  pre: readonly string[]
): PrimitiveComparator[] | null {
  if (op === '=') {
    if (!hasMin) return [makeComparator('>=', maj, 0n, 0n), makeSyntheticUpperBound(maj + 1n, 0n, 0n)];
    if (!hasPat) return [makeComparator('>=', maj, min, 0n), makeSyntheticUpperBound(maj, min + 1n, 0n)];
    return [makeComparator('=', maj, min, pat, pre)];
  }
  if (op === '>=') {
    return [makeComparator('>=', maj, hasMin ? min : 0n, hasPat ? pat : 0n, pre)];
  }
  if (op === '<=') {
    if (!hasMin) return [makeSyntheticUpperBound(maj + 1n, 0n, 0n)];
    if (!hasPat) return [makeSyntheticUpperBound(maj, min + 1n, 0n)];
    return [makeComparator('<=', maj, min, pat, pre)];
  }
  if (op === '>') {
    if (!hasMin) return [makeComparator('>=', maj + 1n, 0n, 0n)];
    if (!hasPat) return [makeComparator('>=', maj, min + 1n, 0n)];
    return [makeComparator('>', maj, min, pat, pre)];
  }
  if (op === '<') {
    if (!hasMin) return [makeSyntheticUpperBound(maj, 0n, 0n)];
    if (!hasPat) return [makeSyntheticUpperBound(maj, min, 0n)];
    return [makeComparator('<', maj, min, pat, pre)];
  }
  if (op === '~' || op === '~>') {
    if (!hasMin) return [makeComparator('>=', maj, 0n, 0n), makeSyntheticUpperBound(maj + 1n, 0n, 0n)];
    return [makeComparator('>=', maj, min, hasPat ? pat : 0n, pre), makeSyntheticUpperBound(maj, min + 1n, 0n)];
  }
  if (op === '^') {
    if (!hasMin) return [makeComparator('>=', maj, 0n, 0n), makeSyntheticUpperBound(maj + 1n, 0n, 0n)];
    if (!hasPat) {
      const upperBound = maj > 0n ? makeSyntheticUpperBound(maj + 1n, 0n, 0n) : makeSyntheticUpperBound(0n, min + 1n, 0n);
      return [makeComparator('>=', maj, min, 0n), upperBound];
    }
    const upperBound =
      maj > 0n
        ? makeSyntheticUpperBound(maj + 1n, 0n, 0n)
        : min > 0n
          ? makeSyntheticUpperBound(0n, min + 1n, 0n)
          : makeSyntheticUpperBound(0n, 0n, pat + 1n);
    return [makeComparator('>=', maj, min, pat, pre), upperBound];
  }
  return null;
}

/** Parses one `||`-delimited comparator set (AND-joined comparators or hyphen range `A - B`). */
function parseComparatorSet(rawBranch: string): PrimitiveComparator[] | null {
  const branch = rawBranch.trim();
  if (branch === '') return [makeComparator('>=', 0n, 0n, 0n)];
  const hyphen = /^(\S+)\s+-\s+(\S+)$/.exec(branch);
  let tokens: string[];
  if (hyphen !== null) {
    if (/^[<>^~=]/.test(hyphen[1]) || /^[<>^~=]/.test(hyphen[2])) return null;
    tokens = [`>=${hyphen[1]}`, `<=${hyphen[2]}`];
  } else {
    tokens = branch.replace(/([<>]=?|\^|~|=)\s+/g, '$1').split(/\s+/);
  }
  const comparators: PrimitiveComparator[] = [];
  for (const tok of tokens) {
    const expanded = expandComparatorToken(tok);
    if (expanded === null) return null;
    comparators.push(...expanded);
  }
  return comparators;
}

/** Evaluates one comparator set against a parsed version, enforcing npm semver prerelease eligibility. */
function satisfiesComparatorSet(version: ParsedSemver, comparators: readonly PrimitiveComparator[]): boolean {
  for (const comp of comparators) {
    const cmp = compareParsedSemver(version, comp.Target);
    if (comp.Op === '=' && cmp !== 0) return false;
    if (comp.Op === '>=' && cmp < 0) return false;
    if (comp.Op === '<=' && cmp > 0) return false;
    if (comp.Op === '>' && cmp <= 0) return false;
    if (comp.Op === '<' && cmp >= 0) return false;
  }
  if (version.Prerelease.length > 0) {
    const hasMatchingPrereleaseTuple = comparators.some(
      (comp) =>
        comp.HasExplicitPrerelease &&
        comp.Target.Major === version.Major &&
        comp.Target.Minor === version.Minor &&
        comp.Target.Patch === version.Patch
    );
    if (!hasMatchingPrereleaseTuple) return false;
  }
  return true;
}

/**
 * Evaluates whether a concrete version satisfies a standard npm/pnpm semver range (`||` unions,
 * space-separated AND comparators, hyphen ranges `A - B`, `^`, `~`, `>=`, `<`, exact versions).
 * Enforces npm semver prerelease eligibility across each comparator set while retaining BigInt
 * precision for arbitrarily large numeric components.
 * Returns `false` (conservative / fail-closed) on unparseable or non-semver specifiers.
 */
export function SatisfiesSemverRange(version: string, rawRange: string): boolean {
  const parsedVersion = parseResolvedVersion(version);
  if (parsedVersion === null) return false;
  const trimmed = rawRange.trim();
  if (trimmed.startsWith('workspace:') || trimmed.startsWith('npm:') || GIT_OR_URL_SPECIFIER.test(trimmed)) {
    return false;
  }
  const branches = trimmed.split('||');
  const parsedSets: PrimitiveComparator[][] = [];
  for (const rawBranch of branches) {
    const parsed = parseComparatorSet(rawBranch);
    if (parsed === null) return false;
    parsedSets.push(parsed);
  }
  return parsedSets.some((comparators) => satisfiesComparatorSet(parsedVersion, comparators));
}

/**
 * Compares two CONCRETE versions per SemVer 2.0.0 §11: numeric triple first; on a triple tie
 * a release beats a prerelease, and two prereleases compare dot-separated identifiers (numeric
 * identifiers numerically so `1.0.0-beta.10 > 1.0.0-beta.2`, numeric < alphanumeric, shorter < longer).
 * Throws on non-semver input — callers filter through {@link IsResolvedVersion} first.
 */
export function CompareResolvedVersions(a: string, b: string): number {
  const pa = parseResolvedVersion(a);
  const pb = parseResolvedVersion(b);
  if (pa === null || pb === null) {
    throw new Error(`CompareResolvedVersions requires concrete versions, got: '${a}' vs '${b}'`);
  }
  return compareParsedSemver(pa, pb);
}

/** Strips the pnpm peer-suffix (`1.2.3(peer@x)(...)`) off a lockfile version. */
function stripPeerSuffix(version: string): string {
  const paren = version.indexOf('(');
  return paren >= 0 ? version.slice(0, paren) : version;
}

/** The importer path recorded on a direct entry: repo-relative, `.` for the repo root (npm writes `''`). */
function importerPath(key: string): string {
  return key === '' ? '.' : key;
}

/** Classifies one importer resolution: a usable entry, or a skip with the reason. */
function classifyResolution(name: string, rawVersion: string, importer: string): { Entry?: ResolvedLockEntry; Skip?: LockfileSkip } {
  const version = stripPeerSuffix(unquoteKey(rawVersion));
  if (version.startsWith('link:')) {
    return { Skip: { Name: name, Version: version, Reason: 'workspace-internal link' } };
  }
  if (GIT_OR_URL_SPECIFIER.test(version)) {
    return { Skip: { Name: name, Version: version, Reason: 'git/url resolution' } };
  }
  if (!IsResolvedVersion(version)) {
    return { Skip: { Name: name, Version: version, Reason: 'non-semver resolution (npm alias / catalog / file)' } };
  }
  return { Entry: { Name: name, Version: version, Importer: importer } };
}

/**
 * Normalizes a pnpm dependency reference (from `importers:` or `snapshots:`), handling quoted
 * values, peer suffixes, and aliased specifiers (`x-alias: x@1.2.0(peer@1.0.0)` → `{Name:'x',Version:'1.2.0',SnapshotKey:'x@1.2.0(peer@1.0.0)'}`).
 * Preserving the full peer-suffixed `SnapshotKey` prevents peer variants belonging to excluded
 * importers (e.g. `helper@1.0.0(x@1.9.0)`) from merging with included ones (`helper@1.0.0(x@1.0.0)`).
 */
function normalizePnpmDepRef(depKey: string, rawVal: string): { Name: string; Version: string; SnapshotKey: string } | null {
  const unquoted = unquoteKey(rawVal.trim());
  const cleaned = stripPeerSuffix(unquoted);
  if (!cleaned || cleaned.startsWith('link:') || GIT_OR_URL_SPECIFIER.test(cleaned)) {
    return null;
  }
  const peerSuffix = unquoted.slice(cleaned.length);
  if (IsResolvedVersion(cleaned)) {
    return { Name: depKey, Version: cleaned, SnapshotKey: `${depKey}@${cleaned}${peerSuffix}` };
  }
  const split = splitPackageKey(cleaned);
  if (split !== null && IsResolvedVersion(split.Version)) {
    return { Name: split.Name, Version: split.Version, SnapshotKey: `${split.Name}@${split.Version}${peerSuffix}` };
  }
  return null;
}

/** Strips surrounding single/double quotes off a YAML key. */
function unquoteKey(key: string): string {
  const match = /^'([^']*)'$|^"([^"]*)"$/.exec(key);
  return match === null ? key : (match[1] ?? match[2] ?? '');
}

/** Splits a pnpm packages-section key (`@types/node@24.10.11`) into name + version, or null. */
function splitPackageKey(key: string): { Name: string; Version: string } | null {
  const at = key.lastIndexOf('@');
  if (at <= 0) return null; // leading @ is a scope, not a separator
  return { Name: key.slice(0, at), Version: key.slice(at + 1) };
}

/** Matches `  name:` / `  'name':` section lines at a given indent, capturing the key. */
function keyAtIndent(line: string, indent: number): string | null {
  if (!line.startsWith(' '.repeat(indent)) || line.charAt(indent) === ' ') return null;
  const body = line.slice(indent);
  if (!body.endsWith(':')) return null;
  return unquoteKey(body.slice(0, -1));
}

/** Extracts the `lockfileVersion` value from a pnpm-lock.yaml, or null. */
function pnpmLockVersion(lines: readonly string[]): string | null {
  for (const line of lines) {
    const match = /^lockfileVersion:\s*'?([0-9.]+)'?\s*$/.exec(line.trimEnd());
    if (match !== null) return match[1];
  }
  return null;
}

/** Parses the `importers:` section of a pnpm-lock.yaml into direct-dep resolutions and reachability edges. */
function parsePnpmImporters(lines: readonly string[]): {
  Direct: ResolvedLockEntry[];
  Skipped: LockfileSkip[];
  ImporterEdges: Record<string, string[]>;
  DirectSpecifiers: Record<string, Record<string, string>>;
} {
  const direct: ResolvedLockEntry[] = [];
  const skipped: LockfileSkip[] = [];
  const importerEdgeSets = new Map<string, Set<string>>();
  const directSpecifiers: Record<string, Record<string, string>> = {};
  let inImporters = false;
  let currentImporter = '.';
  let currentDep: string | null = null;
  let currentSpecifier: string | null = null;
  for (const raw of lines) {
    const line = raw.trimEnd();
    if (line === 'importers:') {
      inImporters = true;
      continue;
    }
    if (!inImporters) continue;
    if (line.length > 0 && !line.startsWith(' ')) break; // next top-level key ends the section
    const importerKey = keyAtIndent(line, 2);
    if (importerKey !== null) {
      currentImporter = importerPath(importerKey);
      currentDep = null;
      currentSpecifier = null;
      if (!importerEdgeSets.has(currentImporter)) {
        importerEdgeSets.set(currentImporter, new Set<string>());
      }
    }
    const depName = keyAtIndent(line, 6);
    if (depName !== null) {
      currentDep = depName;
      currentSpecifier = null;
    }
    const specMatch = /^ {8}specifier: (.+)$/.exec(line);
    if (specMatch !== null && currentDep !== null) {
      currentSpecifier = unquoteKey(specMatch[1].trim());
      continue;
    }
    const versionMatch = /^ {8}version: (.+)$/.exec(line);
    if (versionMatch === null || currentDep === null) continue;
    const rawVer = versionMatch[1].trim();
    const classified = classifyResolution(currentDep, rawVer, currentImporter);
    if (classified.Entry) {
      direct.push(classified.Entry);
      if (currentSpecifier !== null) {
        const byDep = directSpecifiers[currentImporter] ?? {};
        byDep[classified.Entry.Name] = currentSpecifier;
        directSpecifiers[currentImporter] = byDep;
      }
    }
    if (classified.Skip) skipped.push(classified.Skip);
    const normalized = normalizePnpmDepRef(currentDep, rawVer);
    if (normalized !== null) {
      const set = importerEdgeSets.get(currentImporter) ?? new Set<string>();
      set.add(normalized.SnapshotKey);
      importerEdgeSets.set(currentImporter, set);
    }
    currentDep = null;
    currentSpecifier = null;
  }
  const importerEdges: Record<string, string[]> = {};
  for (const [imp, targets] of importerEdgeSets) {
    importerEdges[imp] = [...targets].sort();
  }
  return { Direct: direct, Skipped: skipped, ImporterEdges: importerEdges, DirectSpecifiers: directSpecifiers };
}

/** Parses the `packages:` section keys and `peerDependencies:` ranges of a pnpm-lock.yaml. */
function parsePnpmPackages(lines: readonly string[]): {
  Resolutions: ResolvedLockEntry[];
  PeerRanges: Record<string, Record<string, string>>;
} {
  const resolutions: ResolvedLockEntry[] = [];
  const peerRanges: Record<string, Record<string, string>> = {};
  let inPackages = false;
  let currentPkgKey: string | null = null;
  let inPeerDeps = false;
  for (const raw of lines) {
    const line = raw.trimEnd();
    if (line === 'packages:' || line === 'snapshots:') {
      inPackages = line === 'packages:';
      currentPkgKey = null;
      inPeerDeps = false;
      continue;
    }
    if (!inPackages) continue;
    if (line.length > 0 && !line.startsWith(' ')) {
      inPackages = false;
      currentPkgKey = null;
      inPeerDeps = false;
      continue;
    }
    const key = keyAtIndent(line, 2);
    if (key !== null) {
      inPeerDeps = false;
      const split = splitPackageKey(key);
      if (split !== null && IsResolvedVersion(split.Version)) {
        resolutions.push(split);
        currentPkgKey = `${split.Name}@${split.Version}`;
      } else {
        currentPkgKey = null;
      }
      continue;
    }
    const sectionKey = keyAtIndent(line, 4);
    if (sectionKey !== null) {
      inPeerDeps = sectionKey === 'peerDependencies';
      continue;
    }
    if (!inPeerDeps || currentPkgKey === null) continue;
    const peerMatch = /^ {6}(?:'([^']+)'|"([^"]+)"|([^\s:]+)): (.+)$/.exec(line);
    if (peerMatch === null) continue;
    const peerName = peerMatch[1] ?? peerMatch[2] ?? peerMatch[3];
    const peerRange = unquoteKey(peerMatch[4].trim());
    const bucket = peerRanges[currentPkgKey] ?? {};
    bucket[peerName] = peerRange;
    peerRanges[currentPkgKey] = bucket;
  }
  return { Resolutions: resolutions, PeerRanges: peerRanges };
}

/**
 * Parses the `snapshots:` section into:
 * - `Dependents`: `pkg@V` → set of immediate parent package names (backwards-compat parentage)
 * - `Edges`: `parent@V` → sorted array of normalized `child@V` targets (full reachability graph
 *   handling quoted versions, peer suffixes, and aliased deps like `x-alias: x@1.2.0`).
 */
function parsePnpmSnapshots(lines: readonly string[]): {
  HasSnapshots: boolean;
  Dependents: Map<string, Set<string>>;
  Edges: Record<string, string[]>;
} {
  const dependents = new Map<string, Set<string>>();
  const edgeSets = new Map<string, Set<string>>();
  let hasSnapshots = false;
  let inSnapshots = false;
  let currentSnapshotName: string | null = null;
  let currentSnapshotKey: string | null = null;
  let inDepList = false;
  for (const raw of lines) {
    const line = raw.trimEnd();
    if (line === 'snapshots:' || line === 'packages:') {
      inSnapshots = line === 'snapshots:';
      if (inSnapshots) hasSnapshots = true;
      inDepList = false;
      continue;
    }
    if (!inSnapshots) continue;
    if (line.length > 0 && !line.startsWith(' ')) break; // next top-level key ends the section
    const snapshotKey = keyAtIndent(line.replace(/: \{\}$/, ':'), 2);
    if (snapshotKey !== null) {
      const baseKey = stripPeerSuffix(snapshotKey);
      const split = splitPackageKey(baseKey);
      currentSnapshotName = split?.Name ?? null;
      currentSnapshotKey = split !== null && IsResolvedVersion(split.Version) ? snapshotKey : null;
      if (currentSnapshotKey !== null && !edgeSets.has(currentSnapshotKey)) {
        edgeSets.set(currentSnapshotKey, new Set<string>());
      }
      inDepList = false;
      continue;
    }
    const sectionKey = keyAtIndent(line, 4);
    if (sectionKey !== null) {
      inDepList = sectionKey === 'dependencies' || sectionKey === 'optionalDependencies';
      continue;
    }
    if (!inDepList) continue;
    const depMatch = /^ {6}(?:'([^']+)'|"([^"]+)"|([^\s:]+)): (.+)$/.exec(line);
    if (depMatch === null || currentSnapshotName === null) continue;
    const depKey = depMatch[1] ?? depMatch[2] ?? depMatch[3];
    const normalized = normalizePnpmDepRef(depKey, depMatch[4]);
    if (normalized === null) continue;
    const baseTargetKey = `${normalized.Name}@${normalized.Version}`;
    const set = dependents.get(baseTargetKey) ?? new Set<string>();
    set.add(currentSnapshotName);
    dependents.set(baseTargetKey, set);
    if (currentSnapshotKey !== null) {
      const edges = edgeSets.get(currentSnapshotKey) ?? new Set<string>();
      edges.add(normalized.SnapshotKey);
      edgeSets.set(currentSnapshotKey, edges);
    }
  }
  const edgesObj: Record<string, string[]> = {};
  for (const [parentKey, targets] of edgeSets) {
    edgesObj[parentKey] = [...targets].sort();
  }
  return { HasSnapshots: hasSnapshots, Dependents: dependents, Edges: edgesObj };
}

/** Parses a committed pnpm-lock.yaml. Only v9+ is readable; older formats return an unsupported marker. */
export function ParsePnpmLockfile(lockText: string): MemberLockfile | UnsupportedLockfile {
  const lines = lockText.split('\n');
  const version = pnpmLockVersion(lines);
  if (version === null || Number(version.split('.')[0]) < 9) {
    return { Kind: 'unsupported', File: 'pnpm-lock.yaml', Version: version ?? 'unknown' };
  }
  const importers = parsePnpmImporters(lines);
  const parsedPackages = parsePnpmPackages(lines);
  const rawResolutions = parsedPackages.Resolutions;
  const snapshots = parsePnpmSnapshots(lines);
  const resolutionsWithDependents = rawResolutions.map((entry) => {
    const deps = snapshots.Dependents.get(`${entry.Name}@${entry.Version}`);
    return deps !== undefined && deps.size > 0 ? { ...entry, Dependents: [...deps].sort() } : entry;
  });
  const lockfile: MemberLockfile = {
    Kind: 'pnpm',
    Direct: importers.Direct,
    Types: rawResolutions
      .filter((entry) => entry.Name.startsWith('@types/'))
      .map((entry) => ({ ...entry, Dependents: [...(snapshots.Dependents.get(`${entry.Name}@${entry.Version}`) ?? [])].sort() })),
    Resolutions: resolutionsWithDependents,
    Skipped: importers.Skipped,
  };
  if (snapshots.HasSnapshots) {
    lockfile.SnapshotEdges = snapshots.Edges;
    lockfile.ImporterEdges = importers.ImporterEdges;
  }
  if (Object.keys(parsedPackages.PeerRanges).length > 0) {
    lockfile.PeerRanges = parsedPackages.PeerRanges;
  }
  if (Object.keys(importers.DirectSpecifiers).length > 0) {
    lockfile.DirectSpecifiers = importers.DirectSpecifiers;
  }
  return lockfile;
}

/** The npm package-lock.json fields this derivation reads. */
interface NpmLockPackageEntry {
  version?: string;
  link?: boolean;
  resolved?: string;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
}

/** Resolves one declared name from an importer via npm's nearest-node_modules walk, returning key + entry. */
function resolveNpmDepKey(
  packages: Record<string, NpmLockPackageEntry>,
  importerKey: string,
  name: string
): { Key: string; Entry: NpmLockPackageEntry } | null {
  const segments = importerKey === '' ? [] : importerKey.split('/');
  for (let depth = segments.length; depth >= 0; depth--) {
    const prefix = segments.slice(0, depth).join('/');
    const candidateKey = `${prefix === '' ? '' : `${prefix}/`}node_modules/${name}`;
    const entry = packages[candidateKey];
    if (entry !== undefined) return { Key: candidateKey, Entry: entry };
  }
  return null;
}

/** Resolves one declared name from an importer via npm's nearest-node_modules walk. */
function resolveNpmDep(packages: Record<string, NpmLockPackageEntry>, importerKey: string, name: string): NpmLockPackageEntry | null {
  return resolveNpmDepKey(packages, importerKey, name)?.Entry ?? null;
}

/** Classifies one npm importer dependency: entry, or skip with a stated reason. */
function classifyNpmDep(
  name: string,
  declaredSpec: string,
  entry: NpmLockPackageEntry | null,
  importer: string
): { Entry?: ResolvedLockEntry; Skip?: LockfileSkip } {
  if (GIT_OR_URL_SPECIFIER.test(declaredSpec)) {
    return { Skip: { Name: name, Version: declaredSpec, Reason: 'git/url specifier' } };
  }
  if (entry === null) {
    return { Skip: { Name: name, Version: declaredSpec, Reason: 'not present in lockfile' } };
  }
  if (entry.link === true) {
    return { Skip: { Name: name, Version: entry.version ?? 'link', Reason: 'workspace-internal link' } };
  }
  if (entry.resolved !== undefined && /^git/.test(entry.resolved)) {
    return { Skip: { Name: name, Version: entry.version ?? entry.resolved, Reason: 'git/url resolution' } };
  }
  const version = entry.version ?? '';
  if (!IsResolvedVersion(version)) {
    return { Skip: { Name: name, Version: version, Reason: 'non-semver resolution' } };
  }
  return { Entry: { Name: name, Version: version, Importer: importer } };
}

/** Collects direct-dep resolutions for one npm importer entry. */
function collectNpmImporterDeps(
  packages: Record<string, NpmLockPackageEntry>,
  importerKey: string,
  importer: NpmLockPackageEntry,
  direct: ResolvedLockEntry[],
  skipped: LockfileSkip[],
  directSpecifiers: Record<string, Record<string, string>>
): void {
  const declared = { ...importer.dependencies, ...importer.devDependencies, ...importer.optionalDependencies };
  const imp = importerPath(importerKey);
  for (const [name, spec] of Object.entries(declared)) {
    const classified = classifyNpmDep(name, spec, resolveNpmDep(packages, importerKey, name), imp);
    if (classified.Entry) {
      direct.push(classified.Entry);
      const byDep = directSpecifiers[imp] ?? {};
      byDep[name] = spec;
      directSpecifiers[imp] = byDep;
    }
    if (classified.Skip) skipped.push(classified.Skip);
  }
}

/** Builds a unique reachability node key for an npm `packages` table entry, preserving path isolation. */
function npmNodeKey(pkgKey: string, entry: NpmLockPackageEntry): string | null {
  const gitResolved = entry.resolved !== undefined && /^git/.test(entry.resolved);
  if (entry.version === undefined || gitResolved || entry.link === true || !IsResolvedVersion(entry.version)) {
    return null;
  }
  const name = pkgKey.slice(pkgKey.lastIndexOf('node_modules/') + 'node_modules/'.length);
  return `${name}@${entry.version}(npm:${pkgKey})`;
}

/** Parses a committed npm package-lock.json. Only lockfileVersion 2/3 is readable. */
export function ParseNpmLockfile(lockText: string): MemberLockfile | UnsupportedLockfile {
  const parsed: unknown = JSON.parse(lockText);
  if (typeof parsed !== 'object' || parsed === null) {
    throw new Error('package-lock.json did not parse to an object');
  }
  const shape = parsed as { lockfileVersion?: number; packages?: Record<string, NpmLockPackageEntry> };
  if (shape.lockfileVersion === undefined || shape.lockfileVersion < 2 || shape.packages === undefined) {
    return { Kind: 'unsupported', File: 'package-lock.json', Version: String(shape.lockfileVersion ?? 'unknown') };
  }
  const packages = shape.packages;
  const direct: ResolvedLockEntry[] = [];
  const skipped: LockfileSkip[] = [];
  const resolutions: ResolvedLockEntry[] = [];
  const types: ResolvedLockEntry[] = [];
  const importerEdgeSets = new Map<string, Set<string>>();
  const snapshotEdgeSets = new Map<string, Set<string>>();
  const peerRanges: Record<string, Record<string, string>> = {};
  const dependencyRanges: Record<string, Record<string, string>> = {};
  const directSpecifiers: Record<string, Record<string, string>> = {};

  const addNpmEdgesFrom = (ownerKey: string, entry: NpmLockPackageEntry, targetSet: Set<string>): void => {
    const declared = {
      ...entry.dependencies,
      ...entry.devDependencies,
      ...entry.optionalDependencies,
      ...entry.peerDependencies,
    };
    for (const depName of Object.keys(declared)) {
      const resolved = resolveNpmDepKey(packages, ownerKey, depName);
      if (resolved === null) continue;
      const targetNode = npmNodeKey(resolved.Key, resolved.Entry);
      if (targetNode !== null) targetSet.add(targetNode);
    }
  };

  for (const [key, entry] of Object.entries(packages)) {
    if (!key.includes('node_modules')) {
      collectNpmImporterDeps(packages, key, entry, direct, skipped, directSpecifiers);
      const imp = importerPath(key);
      const edgeSet = importerEdgeSets.get(imp) ?? new Set<string>();
      addNpmEdgesFrom(key, entry, edgeSet);
      importerEdgeSets.set(imp, edgeSet);
      continue;
    }
    const name = key.slice(key.lastIndexOf('node_modules/') + 'node_modules/'.length);
    const nodeKey = npmNodeKey(key, entry);
    if (nodeKey === null) continue;
    const edgeSet = snapshotEdgeSets.get(nodeKey) ?? new Set<string>();
    const pkgDeps = {
      ...entry.dependencies,
      ...entry.optionalDependencies,
      ...entry.peerDependencies,
    };
    for (const depName of Object.keys(pkgDeps)) {
      const resolved = resolveNpmDepKey(packages, key, depName);
      if (resolved === null) continue;
      const childNode = npmNodeKey(resolved.Key, resolved.Entry);
      if (childNode !== null) edgeSet.add(childNode);
    }
    snapshotEdgeSets.set(nodeKey, edgeSet);

    const { Dependents: dependents, Ancestors: ancestors, Importer: nestedImporter } = npmNestingMetadata(key);
    const resEntry: ResolvedLockEntry = { Name: name, Version: entry.version! };
    if (dependents.length > 0) resEntry.Dependents = dependents;
    if (ancestors.length > 1) resEntry.Ancestors = ancestors;
    if (nestedImporter !== undefined) resEntry.Importer = nestedImporter;
    resolutions.push(resEntry);
    if (entry.peerDependencies && Object.keys(entry.peerDependencies).length > 0) {
      peerRanges[`${name}@${entry.version!}`] = { ...entry.peerDependencies };
    }
    const runtimeDeps = { ...entry.optionalDependencies, ...entry.dependencies };
    if (Object.keys(runtimeDeps).length > 0) {
      dependencyRanges[`${name}@${entry.version!}`] = runtimeDeps;
    }
    if (name.startsWith('@types/')) {
      const typeEntry: ResolvedLockEntry = { Name: name, Version: entry.version!, Dependents: dependents };
      if (ancestors.length > 1) typeEntry.Ancestors = ancestors;
      if (nestedImporter !== undefined) typeEntry.Importer = nestedImporter;
      types.push(typeEntry);
    }
  }

  const importerEdges: Record<string, string[]> = {};
  for (const [imp, targets] of importerEdgeSets) {
    importerEdges[imp] = [...targets].sort();
  }
  const snapshotEdges: Record<string, string[]> = {};
  for (const [node, targets] of snapshotEdgeSets) {
    snapshotEdges[node] = [...targets].sort();
  }
  return {
    Kind: 'npm',
    Direct: direct,
    Types: types,
    Resolutions: resolutions,
    Skipped: skipped,
    ...(Object.keys(importerEdges).length > 0 ? { ImporterEdges: importerEdges } : {}),
    ...(Object.keys(snapshotEdges).length > 0 ? { SnapshotEdges: snapshotEdges } : {}),
    ...(Object.keys(peerRanges).length > 0 ? { PeerRanges: peerRanges } : {}),
    ...(Object.keys(dependencyRanges).length > 0 ? { DependencyRanges: dependencyRanges } : {}),
    ...(Object.keys(directSpecifiers).length > 0 ? { DirectSpecifiers: directSpecifiers } : {}),
  };
}

/**
 * Extracts npm nesting metadata from a `packages` key path such as
 * `node_modules/@memberjunction/server/node_modules/helper/node_modules/x`:
 * - `Dependents`: immediate nesting parent package (`['helper']`), or `[]` when hoisted / importer-level
 * - `Ancestors`: all ancestor package segments (`['@memberjunction/server', 'helper']`) so deeply nested
 *   copies under a shadowed family package are excluded
 * - `Importer`: leading workspace importer path if nested inside one (e.g. `'apps/demo'`), else undefined
 */
function npmNestingMetadata(key: string): { Dependents: string[]; Ancestors: string[]; Importer?: string } {
  const rawParts = key.split(/node_modules\//);
  const leading = rawParts[0].replace(/\/$/, '');
  const pkgSegments = rawParts.slice(1).map((s) => s.replace(/\/$/, '')).filter((s) => s.length > 0);
  const ancestors = pkgSegments.length >= 2 ? pkgSegments.slice(0, -1) : [];
  const dependents = ancestors.length > 0 ? [ancestors[ancestors.length - 1]] : [];
  const importer = leading.length > 0 ? leading : undefined;
  return { Dependents: dependents, Ancestors: ancestors, Importer: importer };
}

/** Reads a size-checked lockfile off disk; throws over the cap (not plausibly a lockfile). */
function readBoundedLockfile(filePath: string): string {
  const size = statSync(filePath).size;
  if (size > MAX_LOCKFILE_BYTES) {
    throw new Error(`${filePath} is ${size} bytes — over the ${MAX_LOCKFILE_BYTES} cap; not a plausible lockfile`);
  }
  return readFileSync(filePath, 'utf8');
}

/**
 * Reads a member's committed lockfile: `pnpm-lock.yaml` first, `package-lock.json`
 * otherwise, null when the repo commits neither. An unsupported format comes back
 * as a marker (the command warns); unparseable content throws — a corrupt
 * lockfile must never silently become "no pins for this member".
 */
export function ReadMemberLockfile(repoPath: string): MemberLockfile | UnsupportedLockfile | null {
  const pnpmPath = path.join(repoPath, 'pnpm-lock.yaml');
  if (existsSync(pnpmPath)) {
    return ParsePnpmLockfile(readBoundedLockfile(pnpmPath));
  }
  const npmPath = path.join(repoPath, 'package-lock.json');
  if (!existsSync(npmPath)) return null;
  try {
    return ParseNpmLockfile(readBoundedLockfile(npmPath));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Unparseable package-lock.json at ${npmPath}: ${message}`);
  }
}

/** The pure result of the cross-member pin derivation. */
export interface LockfilePinsResult {
  /**
   * Override entries, sorted by key. Values are EXACT versions. Keys are plain
   * names for single-major names, per-major selectors (`name@^N`) otherwise.
   */
  Pins: Record<string, string>;
  /** Same-major disagreements the highest committed exact resolution won (key names the emitted selector). */
  Conflicts: DevDepConflict[];
  /** Names excluded because a workspace member provides them (workspace:* covers those). */
  ExcludedFamilyNames: string[];
}

/** One member's candidate resolutions, tagged with the repo for conflict reporting. */
export interface MemberLockfileCandidates {
  Repo: string;
  Lockfile: MemberLockfile;
  /**
   * Importer paths (repo-relative, `.` for the root) the generated workspace actually includes for
   * this member. When given, a direct declaration from any other importer does not vote (#4129): an
   * app shell the workspace drops by design (`apps/*`) must not decide the workspace's pins.
   * Undefined = every importer votes.
   */
  IncludedImporters?: ReadonlySet<string>;
}

/**
 * True when an at-depth resolution is legitimate pin authority without a snapshot
 * reachability graph: no ancestor in its nesting path is a family package, and either
 * its parentage is unknown (hoisted / importer-level) or at least one immediate dependent
 * is NOT a family package.
 */
function isLegitimateTypesAuthority(
  entry: ResolvedLockEntry,
  familyNames: ReadonlySet<string>,
  includedImporters?: ReadonlySet<string>,
): boolean {
  if (includedImporters !== undefined && entry.Importer !== undefined && !includedImporters.has(entry.Importer)) {
    return false;
  }
  if (entry.Ancestors !== undefined && entry.Ancestors.some((ancestor) => familyNames.has(ancestor))) {
    return false;
  }
  if (entry.Dependents === undefined || entry.Dependents.length === 0) return true;
  return entry.Dependents.some((dependent) => !familyNames.has(dependent));
}

/** Recorded declared constraints on one resolved `name@version` across all reachable consumer edges. */
interface ResolvedConsumerConstraints {
  readonly Ranges: Set<string>;
  HasUnknownConsumer: boolean;
}

/** Reachability graph result: reachable `name@version` keys plus per-resolution consumer constraints. */
interface ReachabilityGraphResult {
  readonly ReachableBaseKeys: Set<string>;
  readonly ConsumerConstraints: Map<string, ResolvedConsumerConstraints>;
}

/** Records one reachable consumer edge's declared constraint(s) onto a target `name@version`. */
function recordConsumerConstraint(
  map: Map<string, ResolvedConsumerConstraints>,
  targetBaseKey: string,
  ranges: readonly string[],
  unknown: boolean
): void {
  const bucket = map.get(targetBaseKey) ?? { Ranges: new Set<string>(), HasUnknownConsumer: false };
  if (unknown) bucket.HasUnknownConsumer = true;
  for (const r of ranges) bucket.Ranges.add(r);
  map.set(targetBaseKey, bucket);
}

/**
 * Computes the set of `name@version` snapshot nodes reachable from a member's INCLUDED
 * importers while pruning any edge that enters a shadowed `familyNames` package (so excluded
 * importers AND arbitrary-depth `family -> helper -> target` chains never grant pin authority),
 * and records every reachable consumer's declared dependency/peer range per resolved target.
 * Returns `null` when the lockfile lacks snapshot/importer graph data (synthetic fixtures).
 */
function computeReachableWithoutFamily(
  lockfile: MemberLockfile,
  familyNames: ReadonlySet<string>,
  includedImporters?: ReadonlySet<string>
): ReachabilityGraphResult | null {
  const snapshotEdges = lockfile.SnapshotEdges;
  if (snapshotEdges === undefined) return null;

  const pkgNameOfNode = (nodeKey: string): string | null => splitPackageKey(stripPeerSuffix(nodeKey))?.Name ?? null;
  const consumerConstraints = new Map<string, ResolvedConsumerConstraints>();

  const traverseFromRoots = (roots: readonly { Node: string; Ranges: readonly string[]; Unknown: boolean }[]): ReachabilityGraphResult => {
    const visitedNodes = new Set<string>();
    const reachableBaseKeys = new Set<string>();
    const queue: string[] = [];
    for (const root of roots) {
      const name = pkgNameOfNode(root.Node);
      if (name !== null && familyNames.has(name)) continue;
      const baseKey = stripPeerSuffix(root.Node);
      recordConsumerConstraint(consumerConstraints, baseKey, root.Ranges, root.Unknown);
      if (!visitedNodes.has(root.Node)) {
        visitedNodes.add(root.Node);
        reachableBaseKeys.add(baseKey);
        queue.push(root.Node);
      }
    }
    let head = 0;
    while (head < queue.length) {
      const current = queue[head++];
      const parentBaseKey = stripPeerSuffix(current);
      // Lookup children by exact peer-suffixed/path-qualified snapshot key first; fall back to
      // base `name@version` only when the lockfile omitted peer suffixes on the snapshot key.
      const children = snapshotEdges[current] ?? (current.includes('(') ? snapshotEdges[parentBaseKey] : undefined) ?? [];
      for (const child of children) {
        const childName = pkgNameOfNode(child);
        if (childName !== null && familyNames.has(childName)) continue;
        const childBaseKey = stripPeerSuffix(child);
        const edgeRanges: string[] = [];
        const depRange = childName !== null ? lockfile.DependencyRanges?.[parentBaseKey]?.[childName] : undefined;
        const peerRange = childName !== null ? lockfile.PeerRanges?.[parentBaseKey]?.[childName] : undefined;
        if (depRange !== undefined && depRange.trim().length > 0) edgeRanges.push(depRange.trim());
        if (peerRange !== undefined && peerRange.trim().length > 0) edgeRanges.push(peerRange.trim());
        // pnpm v9 lockfiles do not carry transitive `dependencies` specifiers; only `DependencyRanges`
        // (or npm peer-only edges where DependencyRanges is complete) give complete constraint knowledge.
        const unknown = lockfile.Kind === 'pnpm' ? depRange === undefined : edgeRanges.length === 0;
        recordConsumerConstraint(consumerConstraints, childBaseKey, edgeRanges, unknown);
        if (!visitedNodes.has(child)) {
          visitedNodes.add(child);
          reachableBaseKeys.add(childBaseKey);
          queue.push(child);
        }
      }
    }
    return { ReachableBaseKeys: reachableBaseKeys, ConsumerConstraints: consumerConstraints };
  };

  const importerEdges = lockfile.ImporterEdges;
  const importerKeys = importerEdges ? Object.keys(importerEdges) : [];
  if (importerKeys.length > 0 && importerEdges !== undefined) {
    const roots: Array<{ Node: string; Ranges: readonly string[]; Unknown: boolean }> = [];
    for (const imp of importerKeys) {
      if (includedImporters !== undefined && !includedImporters.has(imp)) continue;
      for (const target of importerEdges[imp] ?? []) {
        const targetName = pkgNameOfNode(target);
        const spec = targetName !== null ? lockfile.DirectSpecifiers?.[imp]?.[targetName] : undefined;
        const hasSpec = spec !== undefined && spec.trim().length > 0;
        roots.push({ Node: target, Ranges: hasSpec ? [spec.trim()] : [], Unknown: !hasSpec });
      }
    }
    return traverseFromRoots(roots);
  }

  // Fallback for synthetic pnpm fixtures that carry `snapshots:` without `importers:`:
  // compute all nodes reachable from non-family root snapshots (pruning family subgraphs).
  const allTargets = new Set<string>();
  for (const targets of Object.values(snapshotEdges)) {
    for (const t of targets) allTargets.add(t);
  }
  const roots = Object.keys(snapshotEdges)
    .filter((parentKey) => !allTargets.has(parentKey))
    .map((node) => ({ Node: node, Ranges: [] as readonly string[], Unknown: true }));
  return traverseFromRoots(roots);
}

/** Merges one member's reachable consumer constraints into the cross-member constraint table. */
function mergeConsumerConstraints(
  into: Map<string, ResolvedConsumerConstraints>,
  from: ReadonlyMap<string, ResolvedConsumerConstraints>
): void {
  for (const [pkgKey, info] of from) {
    recordConsumerConstraint(into, pkgKey, [...info.Ranges], info.HasUnknownConsumer);
  }
}

/**
 * Checks whether a single candidate version `candidate` is compatible with every active range
 * in `ranges` that `baseline` already satisfies.
 */
function preservesSatisfiedRanges(baseline: string, candidate: string, ranges: ReadonlySet<string> | undefined): boolean {
  if (ranges === undefined) return true;
  for (const range of ranges) {
    if (SatisfiesSemverRange(baseline, range) && !SatisfiesSemverRange(candidate, range)) {
      return false;
    }
  }
  return true;
}

/**
 * Returns true ONLY when every blocked resolution in `sortedBlocked` has complete known consumer
 * constraints AND `highWinner` provably satisfies every single one of them (plus every reachable
 * peer/dependency range satisfied by any blocked version). Otherwise returns false so incompatible
 * ranges (e.g. an exact `1.1.0` consumer alongside `1.2.0`) are left to the solver.
 */
function canCollapseBlockedToSinglePin(
  name: string,
  sortedBlocked: readonly string[],
  highWinner: string,
  consumerConstraintsByPkgKey: ReadonlyMap<string, ResolvedConsumerConstraints>,
  peerRanges: ReadonlySet<string> | undefined,
  depRanges: ReadonlySet<string> | undefined
): boolean {
  if (sortedBlocked.length <= 1) return true;
  for (const version of sortedBlocked) {
    const info = consumerConstraintsByPkgKey.get(`${name}@${version}`);
    if (info === undefined || info.HasUnknownConsumer || info.Ranges.size === 0) {
      return false;
    }
    for (const range of info.Ranges) {
      if (!SatisfiesSemverRange(highWinner, range)) return false;
    }
    if (!preservesSatisfiedRanges(version, highWinner, peerRanges)) return false;
    if (!preservesSatisfiedRanges(version, highWinner, depRanges)) return false;
  }
  return true;
}

/**
 * Chooses the lower floor for a split range selector `>=lowerFloor <=lowerWinner` so prerelease
 * direct candidates (e.g. `1.0.0-beta.1` or `1.3.0-beta.1`) actually satisfy their own selector.
 */
function chooseLowerSplitFloor(compatFloor: string, lowerWinner: string, candidates: ReadonlyArray<{ Version: string }>): string {
  let minVer = candidates[0].Version;
  let maxVer = candidates[0].Version;
  for (const c of candidates.slice(1)) {
    if (CompareResolvedVersions(c.Version, minVer) < 0) minVer = c.Version;
    if (CompareResolvedVersions(c.Version, maxVer) > 0) maxVer = c.Version;
  }
  if (CompareResolvedVersions(minVer, compatFloor) < 0) return minVer;
  if (!SatisfiesSemverRange(maxVer, `>=${compatFloor} <=${lowerWinner}`)) return minVer;
  return compatFloor;
}

/** One distinct reachable concrete version within a `(name, compat)` group, tagged with voting authority. */
interface CompatVersionEntry {
  readonly Version: string;
  readonly DirectCandidates: Array<{ Repo: string; Version: string }>;
  /** Voting repos that also resolve this concrete version transitively (eligible to lift same-member pins). */
  readonly SameMemberRepos: Set<string>;
}

/** One contiguous upper-bound-compatible version band inside a `(name, compat)` group. */
interface CompatBand {
  readonly Versions: string[];
  /** All reachable versions in this band (including non-voting witnesses) whose satisfied ranges must be preserved. */
  readonly WitnessVersions: string[];
  readonly Candidates: Array<{ Repo: string; Version: string }>;
  HasDirectVoter: boolean;
}

/** Appends `{ Repo, Version }` to `candidates` unless an identical entry already exists. */
function pushUniqueCandidate(candidates: Array<{ Repo: string; Version: string }>, repo: string, version: string): void {
  if (!candidates.some((c) => c.Repo === repo && c.Version === version)) {
    candidates.push({ Repo: repo, Version: version });
  }
}

/** Returns the highest concrete version in a non-empty candidate list. */
function maxCandidateVersion(candidates: ReadonlyArray<{ Version: string }>): string {
  let best = candidates[0].Version;
  for (const c of candidates.slice(1)) {
    if (CompareResolvedVersions(c.Version, best) > 0) best = c.Version;
  }
  return best;
}

/** Collects the union of direct, peer, and transitive dependency ranges active for `(name, compat)`. */
function collectActiveCompatRanges(
  name: string,
  compat: string,
  directSpecifiersByNameCompat: ReadonlyMap<string, ReadonlyMap<string, ReadonlySet<string>>>,
  reachablePeerRangesByName: ReadonlyMap<string, ReadonlySet<string>>,
  reachableDepRangesByName: ReadonlyMap<string, ReadonlySet<string>>
): Set<string> {
  const active = new Set<string>();
  const directSpecs = directSpecifiersByNameCompat.get(name)?.get(compat);
  if (directSpecs !== undefined) for (const r of directSpecs) active.add(r);
  const peerRanges = reachablePeerRangesByName.get(name);
  if (peerRanges !== undefined) for (const r of peerRanges) active.add(r);
  const depRanges = reachableDepRangesByName.get(name);
  if (depRanges !== undefined) for (const r of depRanges) active.add(r);
  return active;
}

/**
 * Gathers all distinct concrete versions in `(name, compat)` sorted ascending:
 * - Pass-1 direct/`@types/*` voting candidates,
 * - reachable resolutions from repos that voted in this `(name, compat)` (eligible to lift or split),
 * - lower reachable resolutions from non-voting repos only as upper-bound witnesses (never voting/lifting).
 */
function collectCompatVersionEntries(
  name: string,
  compat: string,
  directCandidates: ReadonlyArray<{ Repo: string; Version: string }>,
  sortedMembers: readonly MemberLockfileCandidates[],
  memberReachable: ReadonlyMap<string, Set<string> | null>,
  familyNames: ReadonlySet<string>
): CompatVersionEntry[] {
  const votingRepos = new Set(directCandidates.map((c) => c.Repo));
  const byVersion = new Map<string, CompatVersionEntry>();
  const ensure = (version: string): CompatVersionEntry => {
    let entry = byVersion.get(version);
    if (entry === undefined) {
      entry = { Version: version, DirectCandidates: [], SameMemberRepos: new Set<string>() };
      byVersion.set(version, entry);
    }
    return entry;
  };

  for (const c of directCandidates) {
    pushUniqueCandidate(ensure(c.Version).DirectCandidates, c.Repo, c.Version);
  }

  for (const member of sortedMembers) {
    const included = member.IncludedImporters;
    const reachable = memberReachable.get(member.Repo) ?? null;
    const isVotingRepo = votingRepos.has(member.Repo);
    for (const res of member.Lockfile.Resolutions) {
      if (res.Name !== name || CompatKeyOf(res.Version) !== compat) continue;
      const isReachable =
        reachable !== null ? reachable.has(`${res.Name}@${res.Version}`) : isLegitimateTypesAuthority(res, familyNames, included);
      if (!isReachable) continue;
      const bucket = ensure(res.Version);
      if (isVotingRepo) {
        bucket.SameMemberRepos.add(member.Repo);
      }
      // Non-voting member resolutions stay with empty DirectCandidates & SameMemberRepos:
      // they cannot vote, lift, or create higher splits, but witness upper-bound constraints.
    }
  }

  return [...byVersion.values()].sort((a, b) => CompareResolvedVersions(a.Version, b.Version));
}

/**
 * Partitions sorted versions of one `(name, compat)` group while ALWAYS keeping every directly
 * declared repo version in a single unified voting band (so multi-repo workspaces never install
 * two runtimes of directly declared packages like `@angular/core` or `type-graphql` side-by-side,
 * and cross-repo conflicts are still reported to the user).
 *
 * Splits are emitted ONLY for transitive-only versions:
 * - A leading non-voting band when a transitive-only version strictly below the lowest direct
 *   version has an upper bound incompatible with the unified direct winner (Low #19).
 * - A trailing blocked band when a higher same-member transitive version would violate a range
 *   satisfied by the unified direct band or a compatible witness (Med #13 / Low #19).
 */
function partitionCompatBands(entries: readonly CompatVersionEntry[], activeRanges: ReadonlySet<string>): CompatBand[] {
  let firstDirectIdx = -1;
  let lastDirectIdx = -1;
  for (let i = 0; i < entries.length; i++) {
    if (entries[i].DirectCandidates.length > 0) {
      if (firstDirectIdx === -1) firstDirectIdx = i;
      lastDirectIdx = i;
    }
  }
  if (firstDirectIdx === -1) return [];

  const directBaseWinner = entries[lastDirectIdx].Version;
  const leadingEntries = entries.slice(0, firstDirectIdx);
  const hasLeadingIncompatible = leadingEntries.some(
    (e) => !preservesSatisfiedRanges(e.Version, directBaseWinner, activeRanges)
  );

  const bands: CompatBand[] = [];
  if (hasLeadingIncompatible) {
    bands.push({
      Versions: leadingEntries.filter((e) => e.SameMemberRepos.size > 0).map((e) => e.Version),
      WitnessVersions: leadingEntries.map((e) => e.Version),
      Candidates: [],
      HasDirectVoter: false,
    });
  }

  const directVersions: string[] = [];
  const directCandidates: Array<{ Repo: string; Version: string }> = [];
  const directWitnesses: string[] = [];
  if (!hasLeadingIncompatible) {
    for (const e of leadingEntries) directWitnesses.push(e.Version);
  }
  for (let i = firstDirectIdx; i <= lastDirectIdx; i++) {
    const entry = entries[i];
    if (entry.DirectCandidates.length > 0) {
      directVersions.push(entry.Version);
      for (const c of entry.DirectCandidates) pushUniqueCandidate(directCandidates, c.Repo, c.Version);
    }
    // Keep only witnesses whose ranges are still satisfied by `directBaseWinner` (always includes
    // `directBaseWinner` itself) so an already-overridden exact peer on a lower direct candidate
    // (e.g. `@angular/common@21.1.3` -> `@angular/core: 21.1.3`) does not falsely block lifts.
    if (i === lastDirectIdx || preservesSatisfiedRanges(entry.Version, directBaseWinner, activeRanges)) {
      directWitnesses.push(entry.Version);
    }
  }

  const directBand: CompatBand = {
    Versions: directVersions,
    WitnessVersions: directWitnesses,
    Candidates: directCandidates,
    HasDirectVoter: true,
  };

  const trailingVersions: string[] = [];
  let sealedDirectBand = false;
  for (let i = lastDirectIdx + 1; i < entries.length; i++) {
    const entry = entries[i];
    const isSameMemberTransitive = entry.SameMemberRepos.size > 0;
    if (!sealedDirectBand) {
      const compatible = directBand.WitnessVersions.every((v) =>
        preservesSatisfiedRanges(v, entry.Version, activeRanges)
      );
      if (compatible) {
        directBand.WitnessVersions.push(entry.Version);
        if (isSameMemberTransitive) {
          directBand.Versions.push(entry.Version);
          for (const repo of entry.SameMemberRepos) pushUniqueCandidate(directBand.Candidates, repo, entry.Version);
        }
        continue;
      }
      sealedDirectBand = true;
    }
    if (isSameMemberTransitive) {
      trailingVersions.push(entry.Version);
    }
  }

  bands.push(directBand);
  if (trailingVersions.length > 0) {
    bands.push({
      Versions: trailingVersions,
      WitnessVersions: [...trailingVersions],
      Candidates: [],
      HasDirectVoter: false,
    });
  }
  return bands;
}

/** Emits override pin selector(s) for one `(name, compat)` group's partitioned bands. */
function emitCompatBandPins(
  name: string,
  compat: string,
  bands: readonly CompatBand[],
  singleGroupEverywhere: boolean,
  consumerConstraintsByPkgKey: ReadonlyMap<string, ResolvedConsumerConstraints>,
  peerRanges: ReadonlySet<string> | undefined,
  depRanges: ReadonlySet<string> | undefined,
  result: LockfilePinsResult
): void {
  if (bands.length === 1) {
    decideMajorPin(singleGroupEverywhere ? name : SelectorForCompatKey(name, compat), bands[0].Candidates, result);
    return;
  }

  const { Floor, Ceiling } = compatKeyBounds(compat);
  let lastVotingIdx = -1;
  for (let i = 0; i < bands.length; i++) {
    if (bands[i].HasDirectVoter) lastVotingIdx = i;
  }

  for (let i = 0; i <= lastVotingIdx; i++) {
    const band = bands[i];
    if (!band.HasDirectVoter) continue;
    const bandWinner = maxCandidateVersion(band.Candidates);
    const hasHigherBands = i < bands.length - 1;
    const rawFloor = i === 0 ? chooseLowerSplitFloor(Floor, bandWinner, band.Candidates) : band.Versions[0];
    const upperBound = hasHigherBands ? `<=${bandWinner}` : `<${Ceiling}`;
    const candidateRange = `>=${rawFloor} ${upperBound}`;
    const bandFloor = SatisfiesSemverRange(bandWinner, candidateRange) ? rawFloor : bandWinner;
    decideMajorPin(`${name}@>=${bandFloor} ${upperBound}`, band.Candidates, result);
  }

  if (lastVotingIdx >= 0 && lastVotingIdx < bands.length - 1) {
    const trailingBlocked = bands.slice(lastVotingIdx + 1).flatMap((b) => b.Versions);
    const splitAt = trailingBlocked[0];
    const highWinner = trailingBlocked[trailingBlocked.length - 1];
    const highSelectorRange = `>=${splitAt} <${Ceiling}`;
    if (
      SatisfiesSemverRange(highWinner, highSelectorRange) &&
      canCollapseBlockedToSinglePin(name, trailingBlocked, highWinner, consumerConstraintsByPkgKey, peerRanges, depRanges)
    ) {
      result.Pins[`${name}@${highSelectorRange}`] = highWinner;
    }
  }
}

/** Collects reachable package-level declared ranges (`PeerRanges` or `DependencyRanges`) by target package name. */
function collectReachablePackageRanges(
  rangeTable: Readonly<Record<string, Record<string, string>>> | undefined,
  familyNames: ReadonlySet<string>,
  reachableKeys: ReadonlySet<string> | null,
  into: Map<string, Set<string>>
): void {
  if (rangeTable === undefined) return;
  for (const [pkgKey, deps] of Object.entries(rangeTable)) {
    const ownerName = splitPackageKey(pkgKey)?.Name;
    if (ownerName !== undefined && familyNames.has(ownerName)) continue;
    if (reachableKeys !== null && !reachableKeys.has(pkgKey)) continue;
    for (const [depName, depRange] of Object.entries(deps)) {
      if (familyNames.has(depName)) continue;
      const trimmed = depRange.trim();
      if (trimmed.length === 0) continue;
      const set = into.get(depName) ?? new Set<string>();
      set.add(trimmed);
      into.set(depName, set);
    }
  }
}

/** Decides one (name, compatGroup) group's exact pin; records a conflict when sources disagreed. */
function decideMajorPin(key: string, candidates: Array<{ Repo: string; Version: string }>, result: LockfilePinsResult): void {
  let winner = candidates[0];
  for (const candidate of candidates.slice(1)) {
    if (CompareResolvedVersions(candidate.Version, winner.Version) > 0) winner = candidate;
  }
  result.Pins[key] = winner.Version;
  const losers = candidates.filter((c) => c.Version !== winner.Version);
  if (losers.length > 0) {
    result.Conflicts.push({ Package: key, Winner: winner, Losers: losers });
  }
}

/**
 * Derives the parent `pnpm.overrides` pins from the members' committed lockfiles.
 * Pure.
 *
 * AUTHORITY RULE (adversarial-review round 3): a version may vote only where a
 * member DIRECTLY declares the name in an importer the workspace INCLUDES
 * ({@link MemberLockfileCandidates.IncludedImporters}, #4129), plus `@types/*`
 * at any depth reachable without passing through excluded importers or registry
 * copies of family packages. At-depth resolutions of ordinary packages are NOT
 * cross-member candidates — a bizapps lockfile resolved with registry `@memberjunction/*`
 * describes a graph that cannot exist in the generated workspace, and letting it vote
 * handed the field's floated versions (`@cerebras` 1.91.0, `@foblex` 18.6.1) a win over
 * MJ's committed 1.64.1/18.0.0.
 *
 * KEY SCOPING: at-depth compatibility lines (major for >=1.0, `0.minor` for 0.x,
 * `0.0.patch` for 0.0.x) decide the KEY SHAPE — when any member's graph holds another
 * compatibility line of a pinned name anywhere, the pin is emitted as a scoped selector
 * (`name@^N` or `name@^0.M`) so consumers of incompatible lines are never forced across
 * breaking boundaries. Values are EXACT.
 */
export function DeriveLockfilePins(members: readonly MemberLockfileCandidates[], familyNames: ReadonlySet<string>): LockfilePinsResult {
  const excludedFamily = new Set<string>();
  const sorted = [...members].sort((a, b) => (a.Repo < b.Repo ? -1 : a.Repo > b.Repo ? 1 : 0));
  const byNameCompat = new Map<string, Map<string, Array<{ Repo: string; Version: string }>>>();
  const directSpecifiersByNameCompat = new Map<string, Map<string, Set<string>>>();
  const reachablePeerRangesByName = new Map<string, Set<string>>();
  const reachableDepRangesByName = new Map<string, Set<string>>();
  const consumerConstraintsByPkgKey = new Map<string, ResolvedConsumerConstraints>();
  const memberReachable = new Map<string, Set<string> | null>();

  for (const member of sorted) {
    const included = member.IncludedImporters;
    const graph = computeReachableWithoutFamily(member.Lockfile, familyNames, included);
    const reachable = graph?.ReachableBaseKeys ?? null;
    memberReachable.set(member.Repo, reachable);
    if (graph !== null) {
      mergeConsumerConstraints(consumerConstraintsByPkgKey, graph.ConsumerConstraints);
    }
    const isReachableAuthority = (entry: ResolvedLockEntry): boolean => {
      if (reachable !== null) {
        return reachable.has(`${entry.Name}@${entry.Version}`);
      }
      return isLegitimateTypesAuthority(entry, familyNames, included);
    };

    const legitimateTypes = member.Lockfile.Types.filter((t) => isReachableAuthority(t));
    const direct = included === undefined ? member.Lockfile.Direct : member.Lockfile.Direct.filter((d) => d.Importer !== undefined && included.has(d.Importer));
    for (const entry of [...direct, ...legitimateTypes]) {
      if (familyNames.has(entry.Name)) {
        excludedFamily.add(entry.Name);
        continue;
      }
      const compat = CompatKeyOf(entry.Version);
      addPinCandidate(byNameCompat, entry.Name, compat, member.Repo, entry.Version);
      const spec = entry.Importer !== undefined ? member.Lockfile.DirectSpecifiers?.[entry.Importer]?.[entry.Name] : undefined;
      if (spec !== undefined && spec.trim().length > 0) {
        const byCompat = directSpecifiersByNameCompat.get(entry.Name) ?? new Map<string, Set<string>>();
        const specs = byCompat.get(compat) ?? new Set<string>();
        specs.add(spec.trim());
        byCompat.set(compat, specs);
        directSpecifiersByNameCompat.set(entry.Name, byCompat);
      }
    }

    collectReachablePackageRanges(member.Lockfile.PeerRanges, familyNames, reachable, reachablePeerRangesByName);
    collectReachablePackageRanges(member.Lockfile.DependencyRanges, familyNames, reachable, reachableDepRangesByName);
  }

  // Partition each `(name, compat)` group into contiguous upper-bound-compatible bands so
  // same-member lifting (PG-BUG-05) never forces a lower consumer past its declared upper bound
  // (Low #19) and split lower selectors end at `<=${winner}` (Med #13).
  const bandsByNameCompat = new Map<string, Map<string, CompatBand[]>>();
  for (const [name, groups] of byNameCompat) {
    const byCompat = new Map<string, CompatBand[]>();
    for (const [compat, directCandidates] of groups) {
      const entries = collectCompatVersionEntries(name, compat, directCandidates, sorted, memberReachable, familyNames);
      const activeRanges = collectActiveCompatRanges(
        name,
        compat,
        directSpecifiersByNameCompat,
        reachablePeerRangesByName,
        reachableDepRangesByName
      );
      byCompat.set(compat, partitionCompatBands(entries, activeRanges));
    }
    bandsByNameCompat.set(name, byCompat);
  }

  const compatAnywhere = collectCompatGroupsAnywhere(sorted, byNameCompat);
  const result: LockfilePinsResult = { Pins: {}, Conflicts: [], ExcludedFamilyNames: [...excludedFamily].sort() };
  for (const name of [...byNameCompat.keys()].sort()) {
    const groups = byNameCompat.get(name)!;
    const nameBands = bandsByNameCompat.get(name)!;
    const hasBandSplit = [...nameBands.values()].some((bands) => bands.length > 1);
    const singleGroupEverywhere = !hasBandSplit && (compatAnywhere.get(name)?.size ?? groups.size) === 1;
    for (const compat of [...groups.keys()].sort(compareCompatKeys)) {
      emitCompatBandPins(
        name,
        compat,
        nameBands.get(compat)!,
        singleGroupEverywhere,
        consumerConstraintsByPkgKey,
        reachablePeerRangesByName.get(name),
        reachableDepRangesByName.get(name),
        result
      );
    }
  }
  return result;
}

/** Adds one `(Repo, Version)` candidate to the `(name, compatKey)` bucket, deduplicated. */
function addPinCandidate(
  byNameCompat: Map<string, Map<string, Array<{ Repo: string; Version: string }>>>,
  name: string,
  compatKey: string,
  repo: string,
  version: string,
): void {
  const groups = byNameCompat.get(name) ?? new Map<string, Array<{ Repo: string; Version: string }>>();
  const candidates = groups.get(compatKey) ?? [];
  if (!candidates.some((c) => c.Repo === repo && c.Version === version)) {
    candidates.push({ Repo: repo, Version: version });
  }
  groups.set(compatKey, candidates);
  byNameCompat.set(name, groups);
}

/**
 * Compatibility lines present ANYWHERE (any depth, any member) for each pinned name — used
 * only to decide key shape: a plain `name` key is safe only when no other compatibility line
 * exists anywhere in any member's graph; otherwise every pin must be a scoped selector so
 * at-depth consumers of incompatible lines (cross-major or cross-0.x-minor) are never forced.
 */
function collectCompatGroupsAnywhere(
  members: readonly MemberLockfileCandidates[],
  byNameCompat: ReadonlyMap<string, unknown>
): Map<string, Set<string>> {
  const compatAnywhere = new Map<string, Set<string>>();
  for (const member of members) {
    for (const entry of [...member.Lockfile.Resolutions, ...member.Lockfile.Direct, ...member.Lockfile.Types]) {
      if (!byNameCompat.has(entry.Name)) continue;
      const groups = compatAnywhere.get(entry.Name) ?? new Set<string>();
      groups.add(CompatKeyOf(entry.Version));
      compatAnywhere.set(entry.Name, groups);
    }
  }
  return compatAnywhere;
}
