/**
 * Health checks for `mj dev workspace doctor`.
 *
 * SIDE EFFECTS: READ-ONLY filesystem access, and nothing else. Three reads happen
 * here — the workspace state collection delegated to `status.ts` (existence checks
 * plus small file reads), ONE `readdirSync` of the parent's pnpm virtual store
 * for the one-copy census, and the file-time walk of member `src/` and output
 * folders delegated to `build-output.ts`. Doctor never writes, never deletes,
 * never spawns a process (the active pnpm version is probed by the command and
 * passed in, the same contract `CollectWorkspaceStatus` uses) and never touches
 * the network.
 *
 * The census exists because the failure that actually bites a joined workspace is
 * not a missing file — it is TWO COPIES of a package the runtime requires exactly
 * one of. Two `@angular/core`s give `NG0203 inject() must be called from an
 * injection context`; two `@memberjunction/global`s give two Global Object Stores,
 * so every `BaseSingleton` silently becomes two singletons. Both look like
 * application bugs and neither names the real cause, so doctor names it.
 *
 * @module lib/dev-workspace/doctor
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import chalk from 'chalk';
import type { Dirent } from 'node:fs';
import { CollectOpenAppClientPackages, IndexWorkspacePackages, SENTINEL_MARKER } from './build.js';
import { CollectBuildOutputCensus } from './build-output.js';
import { LOCKFILE_NAME, NODE_MODULES_NAME } from './clean.js';
import { DetectCandidates, GlobToRegExp, LoadRepo, ParseWorkspacePackagesGlobs } from './detect.js';
import { DescribeDirSource } from './dir-flag.js';
import { DescribePrebundleRecords, FindPrebundleDrift, PrebundleRecordsOf } from './prebundle.js';
import { CollectWorkspaceStatus } from './status.js';
import { SENTINEL_FILE_NAME } from './write.js';
import type { BuildOutputEntry, CandidateRepo, ClientPackageCensus, DirSource, MemberPackageInfo, WorkspaceStatus } from './types.js';

/**
 * Packages that MUST resolve to exactly one copy across a joined workspace.
 * Angular's DI, RxJS's operator identity checks and MJ's Global Object Store all
 * key off module identity, so a second copy is not a duplicate — it is a second,
 * mutually invisible runtime.
 */
export const SINGLETON_PACKAGES: readonly string[] = [
  '@angular/core',
  '@angular/common',
  '@angular/compiler',
  'rxjs',
  'zone.js',
  '@memberjunction/core',
  '@memberjunction/global',
];

/** Hard cap on virtual-store entries the census will read; exceeding it throws rather than truncating. */
const MAX_STORE_ENTRIES = 100_000;
/** Most missing member packages/globs named per repo before summarizing the rest as a count. */
const MAX_LISTED_MISSING_GLOBS = 5;

/** The pnpm virtual store, relative to the workspace parent. */
const STORE_REL_PATH = path.join(NODE_MODULES_NAME, '.pnpm');

/**
 * Outcome of one health check. `skip` means the check did not apply — it is never a
 * claim of health, which is exactly why it is not folded into `pass`.
 */
export type DoctorSeverity = 'pass' | 'warn' | 'fail' | 'skip';

/** One health-check result: what was checked, how it went, and for warn/fail what to do. */
export interface DoctorCheck {
  Name: string;
  Severity: DoctorSeverity;
  Detail: string;
}

/** One decoded pnpm virtual-store directory name. */
export interface StoreEntry {
  /** Package name with the scope separator decoded (`@angular+core` -> `@angular/core`). */
  Name: string;
  /** Concrete version, peer suffix stripped. */
  Version: string;
}

/** Distinct versions of one singleton package found in the parent's store. */
export interface SingletonVersions {
  Package: string;
  /** Sorted distinct versions — always at least one entry. */
  Versions: string[];
}

/** What the one-copy census read out of `<parent>/node_modules/.pnpm`. */
export interface StoreCensus {
  /** False when the parent has no virtual store — nothing has been installed there. */
  StorePresent: boolean;
  /** Every singleton package present in the store. Packages absent from it are omitted, not zero-filled. */
  Packages: SingletonVersions[];
  /**
   * Store entries that are not `name@version` (the store's own `node_modules`,
   * `file:`/`link:` entries). Counted and reported rather than silently dropped.
   */
  UnparsedEntryCount: number;
}

/** Everything `dev workspace doctor` reports. */
export interface DoctorReport {
  ParentDir: string;
  DirSource: DirSource;
  Checks: DoctorCheck[];
  Census: StoreCensus;
}

/**
 * Index of the `@` that separates name from version in a store directory name:
 * the SECOND `@` for a scoped package (`@angular+core@21.1.3`), the first
 * otherwise (`rxjs@7.8.1`). Returns -1 when there is none.
 *
 * Deliberately not "the last `@`": a peer-suffixed entry carries `@` characters
 * INSIDE its suffix — `@angular+common@21.1.3(@angular+core@21.1.3)` — so the last
 * `@` sits in the parentheses and the naive split yields nonsense.
 */
function findVersionSeparator(entry: string): number {
  return entry.startsWith('@') ? entry.indexOf('@', 1) : entry.indexOf('@');
}

/** pnpm encodes the scope separator as `+`, and only that one: `@angular+core` -> `@angular/core`. */
function decodeStoreName(encodedName: string): string {
  return encodedName.startsWith('@') ? encodedName.replace('+', '/') : encodedName;
}

/**
 * Decodes one `<parent>/node_modules/.pnpm` directory name into package name and
 * version, or null when the entry is not a resolved package (the store's own
 * `node_modules`, `file+..+repo@file+..+repo` link entries, and anything else whose
 * version segment does not start with a digit).
 *
 * Peer suffixes come in BOTH shapes and both are handled — pnpm 10.33 writes the
 * underscore form (verified against a real store: `@angular+core@21.1.3_@angular+
 * compiler@21.1.3_rxjs@7.8.2_zone.js@0.16.0`), other versions write the parenthesised
 * form (`@angular+common@21.1.3(@angular+core@21.1.3)`). Both carry `@` characters
 * INSIDE the suffix, which is why the version is taken from the name/version
 * separator forwards and then truncated, never from the LAST `@` backwards — on the
 * entry above, the last `@` yields `0.16.0`, a version of a different package.
 * Splitting the VERSION segment (not the whole entry) at `_` is safe: semver forbids
 * `_` in a version, and a package name containing one is never reached. Pure.
 */
export function ParseStoreEntry(entryName: string): StoreEntry | null {
  const withoutPeers = entryName.split('(')[0];
  const separator = findVersionSeparator(withoutPeers);
  if (separator <= 0) return null;
  const encodedName = withoutPeers.slice(0, separator);
  const version = withoutPeers.slice(separator + 1).split('_')[0];
  if (!/^\d/.test(version)) return null;
  return { Name: decodeStoreName(encodedName), Version: version };
}

/**
 * Directory names in the virtual store. Reads the directory exactly once and is
 * bounded by {@link MAX_STORE_ENTRIES} — hitting the cap throws rather than
 * silently censusing a prefix of the store, which would be a false PASS.
 */
function readStoreEntries(storeDir: string): string[] {
  let dirents: Dirent[];
  try {
    dirents = readdirSync(storeDir, { withFileTypes: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Cannot read the package store at ${storeDir}: ${message}`);
  }
  if (dirents.length > MAX_STORE_ENTRIES) {
    throw new Error(
      `${storeDir} holds ${dirents.length} entries, over the ${MAX_STORE_ENTRIES} cap — refusing to census it`
    );
  }
  return dirents.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
}

/** Groups parsed store entries into the distinct versions of each singleton package. Pure. */
function tallySingletons(entryNames: readonly string[]): StoreCensus {
  const wanted = new Set(SINGLETON_PACKAGES);
  const found = new Map<string, Set<string>>();
  let unparsed = 0;
  for (const entryName of entryNames) {
    const entry = ParseStoreEntry(entryName);
    if (entry === null) {
      unparsed++;
      continue;
    }
    if (!wanted.has(entry.Name)) continue;
    const versions = found.get(entry.Name) ?? new Set<string>();
    versions.add(entry.Version);
    found.set(entry.Name, versions);
  }
  const packages: SingletonVersions[] = [];
  for (const name of SINGLETON_PACKAGES) {
    const versions = found.get(name);
    if (versions === undefined) continue;
    packages.push({ Package: name, Versions: [...versions].sort() });
  }
  return { StorePresent: true, Packages: packages, UnparsedEntryCount: unparsed };
}

/**
 * Counts the distinct versions of each singleton package in the parent's pnpm
 * virtual store, reading DIRECTORY NAMES ONLY — a store entry name already carries
 * `name@version`, so no package.json is opened and the whole census is one
 * `readdirSync`. An absent store is reported as `StorePresent: false`, never as a
 * clean bill of health.
 *
 * KNOWN LIMIT, stated so the PASS is not read as more than it is: pnpm gives
 * workspace-linked packages no virtual-store entry at all (verified — an MJ
 * checkout's own store holds zero `@memberjunction+core@…` entries), so this counts
 * copies IN THE PARENT STORE. A registry copy sitting alongside a workspace link is
 * one store entry and reads as one copy. Catching that is the job of the family
 * `workspace:*` overrides the generator emits, not of this census.
 *
 * SIDE EFFECT: one read-only directory listing.
 */
export function CollectSingletonCensus(parentDir: string): StoreCensus {
  if (!path.isAbsolute(parentDir)) {
    throw new Error(`CollectSingletonCensus requires an absolute path, got: ${parentDir}`);
  }
  const storeDir = path.join(parentDir, STORE_REL_PATH);
  if (!existsSync(storeDir)) return { StorePresent: false, Packages: [], UnparsedEntryCount: 0 };
  return tallySingletons(readStoreEntries(storeDir));
}

/** The parent must be a plain directory holding sibling clones — never a git repo root itself. */
function checkParentShape(status: WorkspaceStatus): DoctorCheck {
  if (!status.ParentIsGitRepo) {
    return { Name: 'parent directory', Severity: 'pass', Detail: 'a plain directory, not a git repo root' };
  }
  return {
    Name: 'parent directory',
    Severity: 'fail',
    Detail:
      'this directory is a git repo root (.git present) — a workspace parent must be the plain directory that ' +
      'HOLDS the sibling clones; re-run with --dir pointing at their common parent',
  };
}

/** All generated files must be present; a missing one means the workspace was never (fully) generated. */
function checkGeneratedFiles(status: WorkspaceStatus): DoctorCheck {
  const missing = status.Files.filter((file) => !file.Exists).map((file) => file.Name);
  if (missing.length === 0) {
    return { Name: 'workspace files', Severity: 'pass', Detail: `all ${status.Files.length} generated files present` };
  }
  return {
    Name: 'workspace files',
    Severity: 'fail',
    Detail: `missing: ${missing.join(', ')} — run \`mj dev workspace --dir ${status.ParentDir}\` to generate them`,
  };
}

/** The lockfile and node_modules come from `pnpm install`, not the generator — absence is incomplete, not broken. */
function checkInstallArtifacts(status: WorkspaceStatus): DoctorCheck {
  const missing: string[] = [];
  if (!status.LockfileExists) missing.push(LOCKFILE_NAME);
  if (!status.NodeModulesExists) missing.push(NODE_MODULES_NAME);
  if (missing.length === 0) {
    return { Name: 'install', Severity: 'pass', Detail: `${LOCKFILE_NAME} and ${NODE_MODULES_NAME} present` };
  }
  return {
    Name: 'install',
    Severity: 'warn',
    Detail: `missing ${missing.join(' and ')} — run \`pnpm install\` at ${status.ParentDir}`,
  };
}

/** The sentinel is what proves this workspace came from the generator, and what `clean` requires. */
function checkSentinel(status: WorkspaceStatus): DoctorCheck {
  const sentinel = status.Sentinel;
  if (sentinel.Kind === 'valid') {
    const members = sentinel.Sentinel.members.join(', ') || '(none recorded)';
    return { Name: 'sentinel', Severity: 'pass', Detail: `${SENTINEL_FILE_NAME} written by ${SENTINEL_MARKER} (members: ${members})` };
  }
  if (sentinel.Kind === 'invalid') {
    return {
      Name: 'sentinel',
      Severity: 'warn',
      Detail: `${SENTINEL_FILE_NAME} is present but not ours (${sentinel.Reason}) — clean needs --force`,
    };
  }
  return {
    Name: 'sentinel',
    Severity: 'warn',
    Detail: `no ${SENTINEL_FILE_NAME} — hand-made or pre-sentinel workspace; clean needs --force`,
  };
}

/**
 * The `angular.json` prebundle-exclude entries the join added (#3875) must still be there: without
 * them the dev server serves rebuilt linked packages from its prebundle cache. A missing entry means
 * the file was reset (often by git) after the join.
 */
function checkPrebundleExcludes(parentDir: string, status: WorkspaceStatus): DoctorCheck {
  const name = 'prebundle exclude';
  const records = PrebundleRecordsOf(status.Sentinel);
  if (records.length === 0) {
    return { Name: name, Severity: 'skip', Detail: 'the sentinel records no angular.json prebundle entries' };
  }
  const drift = FindPrebundleDrift(parentDir, records);
  if (drift.length === 0) {
    return { Name: name, Severity: 'pass', Detail: `present: ${DescribePrebundleRecords(records).join('; ')}` };
  }
  const missing = drift.map((d) => `${d.Missing.join(', ')} from ${d.File} (project ${d.Project})`).join('; ');
  return {
    Name: name,
    Severity: 'warn',
    Detail: `missing ${missing} — rebuilt linked packages may be served stale. Re-run \`dev workspace --force\` to add them back`,
  };
}

/** The generated pin and the pnpm actually running at the parent must be the same version. */
function checkPnpmVersion(status: WorkspaceStatus): DoctorCheck {
  const pinned = status.PinnedPnpm === null ? null : status.PinnedPnpm.slice('pnpm@'.length);
  if (pinned === null) {
    return { Name: 'pnpm version', Severity: 'skip', Detail: 'no pnpm pin at the parent (no generated package.json)' };
  }
  if (status.ActivePnpmVersion === null) {
    return { Name: 'pnpm version', Severity: 'warn', Detail: `pinned ${pinned}, but pnpm is not runnable at the parent` };
  }
  if (status.ActivePnpmVersion === pinned) {
    return { Name: 'pnpm version', Severity: 'pass', Detail: `pinned ${pinned}, active ${status.ActivePnpmVersion} — match` };
  }
  return {
    Name: 'pnpm version',
    Severity: 'warn',
    Detail: `pinned ${pinned}, active ${status.ActivePnpmVersion} — MISMATCH; run \`corepack enable\` so the pin is honored`,
  };
}

/** Member input needed to check effective workspace selection against the parent `pnpm-workspace.yaml`. */
export interface MemberGlobTarget {
  Name: string;
  WorkspaceGlobs: readonly string[];
  /** Concrete packages enumerated by the member's own workspace globs (optional for glob-only callers). */
  Packages?: ReadonlyArray<Pick<MemberPackageInfo, 'RelPath'>>;
}

/** One member whose expected workspace packages, globs, or negations diverge from the parent `pnpm-workspace.yaml`. */
export interface WorkspaceGlobDrift {
  Member: string;
  /** Expected member packages or positive globs not effectively selected by the parent. */
  Missing: string[];
  /** Member negations not covered by any parent negation. */
  MissingNegations: string[];
  /** Stale parent negations that exclude one or more of this member's expected packages or positive globs. */
  BlockingNegations: string[];
}

interface CompiledGlob {
  Raw: string;
  Pattern: string;
  Regex: RegExp;
}

/** Strips leading `!`, leading `./`, and trailing `/` from a workspace glob entry. */
function normalizeGlobPattern(raw: string): { Negated: boolean; Pattern: string } {
  const negated = raw.startsWith('!');
  const body = (negated ? raw.slice(1) : raw).replace(/^\.\//, '').replace(/\/+$/, '');
  return { Negated: negated, Pattern: body };
}

/** Splits workspace globs into compiled positive and negation matchers. */
function partitionGlobs(globs: readonly string[]): { Positives: CompiledGlob[]; Negations: CompiledGlob[] } {
  const positives: CompiledGlob[] = [];
  const negations: CompiledGlob[] = [];
  for (const raw of globs) {
    const { Negated, Pattern } = normalizeGlobPattern(raw);
    if (Pattern.length === 0) continue;
    const compiled: CompiledGlob = { Raw: raw, Pattern, Regex: GlobToRegExp(Pattern) };
    if (Negated) negations.push(compiled);
    else positives.push(compiled);
  }
  return { Positives: positives, Negations: negations };
}

/** Builds zero-segment and multi-segment probe paths for checking glob subsumption. */
function globProbes(pattern: string): string[] {
  const multi = pattern
    .replace(/\/\*\*/g, '/__a__/__b__/__c__')
    .replace(/\*\*\//g, '__a__/__b__/__c__/')
    .replace(/\*\*/g, '__a__/__b__/__c__')
    .replace(/\*/g, '__seg__');
  const zero = pattern
    .replace(/\/\*\*/g, '')
    .replace(/\*\*\//g, '')
    .replace(/\*\*/g, '')
    .replace(/\*/g, '__seg__');
  return zero === multi ? [multi] : [zero, multi];
}

/** True when `candidate` matches every path shape represented by `expectedPattern`. */
function isGlobCoveredBy(expectedPattern: string, candidate: CompiledGlob): boolean {
  if (expectedPattern === candidate.Pattern) return true;
  return globProbes(expectedPattern).every((probe) => candidate.Regex.test(probe));
}

/** Prefixes a member's relative workspace globs with its directory name (negations keep `!` outside). */
function expectedMemberGlobs(member: Pick<MemberGlobTarget, 'Name' | 'WorkspaceGlobs'>): string[] {
  return member.WorkspaceGlobs.map((glob) => {
    const { Negated, Pattern } = normalizeGlobPattern(glob);
    return Negated ? `!${member.Name}/${Pattern}` : `${member.Name}/${Pattern}`;
  });
}

interface PartitionedGlobs {
  Positives: readonly CompiledGlob[];
  Negations: readonly CompiledGlob[];
}

/** Checks concrete member packages against parent effective selection, returning covered member positive globs. */
function collectPackageSelectionDrift(
  parent: PartitionedGlobs,
  member: MemberGlobTarget,
  memberPositives: readonly CompiledGlob[],
  missing: string[],
  blockingNegations: Set<string>
): Set<string> {
  const coveredPositiveGlobs = new Set<string>();
  for (const pkg of member.Packages ?? []) {
    const rel = `${member.Name}/${pkg.RelPath.replace(/^\.\//, '').replace(/\/+$/, '')}`;
    for (const positive of memberPositives) {
      if (positive.Regex.test(rel)) coveredPositiveGlobs.add(positive.Pattern);
    }
    if (!parent.Positives.some((p) => p.Regex.test(rel))) {
      missing.push(rel);
      continue;
    }
    const blocker = parent.Negations.find((n) => n.Regex.test(rel));
    if (blocker !== undefined) {
      missing.push(rel);
      blockingNegations.add(blocker.Raw);
    }
  }
  return coveredPositiveGlobs;
}

/** Checks member positive globs that had no concrete packages on disk against parent positive and negation globs. */
function collectEmptyGlobDrift(
  parent: PartitionedGlobs,
  memberPartition: PartitionedGlobs,
  coveredPositiveGlobs: ReadonlySet<string>,
  missing: string[],
  blockingNegations: Set<string>
): void {
  for (const positive of memberPartition.Positives) {
    if (coveredPositiveGlobs.has(positive.Pattern)) continue;
    if (memberPartition.Negations.some((n) => isGlobCoveredBy(positive.Pattern, n))) continue;
    if (!parent.Positives.some((p) => isGlobCoveredBy(positive.Pattern, p))) {
      missing.push(positive.Pattern);
      continue;
    }
    const blocker = parent.Negations.find((n) => isGlobCoveredBy(positive.Pattern, n));
    if (blocker !== undefined) {
      missing.push(positive.Pattern);
      blockingNegations.add(blocker.Raw);
    }
  }
}

/** Evaluates effective package selection, uncovered positive globs, and missing negations for one member. */
function evaluateMemberDrift(parent: PartitionedGlobs, member: MemberGlobTarget): WorkspaceGlobDrift | null {
  const memberPartition = partitionGlobs(expectedMemberGlobs(member));
  const missing: string[] = [];
  const blockingNegations = new Set<string>();
  const coveredPositiveGlobs = collectPackageSelectionDrift(
    parent,
    member,
    memberPartition.Positives,
    missing,
    blockingNegations
  );
  collectEmptyGlobDrift(parent, memberPartition, coveredPositiveGlobs, missing, blockingNegations);

  const missingNegations = memberPartition.Negations
    .filter((neg) => !parent.Negations.some((parentNeg) => isGlobCoveredBy(neg.Pattern, parentNeg)))
    .map((neg) => `!${neg.Pattern}`);

  if (missing.length === 0 && missingNegations.length === 0) return null;
  return {
    Member: member.Name,
    Missing: missing,
    MissingNegations: missingNegations,
    BlockingNegations: [...blockingNegations],
  };
}

/**
 * Compares the parent `pnpm-workspace.yaml` effective package selection against each included
 * member's expected packages, positive globs, and negations. Detects stale parents missing nested
 * globs (pre-#3795 or newly added subsystems), stale parent exclusions that drop required member
 * packages, and missing member negations — while allowing equivalent positive globs (e.g.
 * `MJ/packages/**`, `./` prefixes, trailing `/`). Pure.
 */
export function FindWorkspaceGlobDrift(
  parentGlobs: readonly string[],
  members: ReadonlyArray<MemberGlobTarget>
): WorkspaceGlobDrift[] {
  const parent = partitionGlobs(parentGlobs);
  const drift: WorkspaceGlobDrift[] = [];
  for (const member of members) {
    const entry = evaluateMemberDrift(parent, member);
    if (entry !== null) drift.push(entry);
  }
  return drift;
}

/** Formats a list of drifted entries, capping the listed sample at {@link MAX_LISTED_MISSING_GLOBS}. */
function formatDriftSample(items: readonly string[]): string {
  const sample = items.slice(0, MAX_LISTED_MISSING_GLOBS).join(', ');
  const extra = items.length - MAX_LISTED_MISSING_GLOBS;
  return extra > 0 ? `${sample}, and ${extra} more` : sample;
}

/** Formats one member's glob/selection drift for doctor output. */
function formatGlobDrift(entry: WorkspaceGlobDrift): string {
  const parts: string[] = [];
  if (entry.Missing.length > 0) {
    const label = entry.BlockingNegations.length > 0 ? 'unselected' : 'missing';
    const sample = formatDriftSample(entry.Missing);
    const blockerNote = entry.BlockingNegations.length > 0 ? `; excluded by ${entry.BlockingNegations.join(', ')}` : '';
    parts.push(`${label} ${entry.Missing.length}: ${sample}${blockerNote}`);
  }
  if (entry.MissingNegations.length > 0) {
    parts.push(`missing negation ${entry.MissingNegations.length}: ${formatDriftSample(entry.MissingNegations)}`);
  }
  return `${entry.Member} (${parts.join('; ')})`;
}

/** Reads the parent `pnpm-workspace.yaml` in a single syscall; returns null when absent (avoids TOCTOU race). */
function readParentWorkspaceYaml(yamlPath: string): string | null {
  try {
    return readFileSync(yamlPath, 'utf8');
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return null;
    }
    throw error;
  }
}

/** Builds an accurate consequence summary based on whether selection, negations, or both drifted. */
function describeGlobDriftImpact(drift: readonly WorkspaceGlobDrift[]): string {
  const hasMissingSelection = drift.some((d) => d.Missing.length > 0);
  const hasMissingNegations = drift.some((d) => d.MissingNegations.length > 0);
  if (hasMissingSelection && hasMissingNegations) {
    return (
      'unselected packages fall back to registry installs instead of linking local source, and missing negations ' +
      'can admit excluded directories (such as build outputs) into the workspace.'
    );
  }
  if (hasMissingNegations) {
    return 'missing negations can admit excluded directories (such as build outputs) into the workspace.';
  }
  return 'unselected packages fall back to registry installs instead of linking local source.';
}

/**
 * Every included member's expected packages, workspace globs, and negations must be honored by
 * the parent `pnpm-workspace.yaml`. Missing nested globs or stale parent exclusions cause packages
 * to silently fall back to registry copies instead of workspace-linking local source; missing
 * member negations can accidentally admit excluded directories.
 */
function checkWorkspaceGlobs(parentDir: string, status: WorkspaceStatus): DoctorCheck {
  const name = 'workspace globs';
  if (status.Members.length === 0) {
    return { Name: name, Severity: 'skip', Detail: 'no pnpm-workspace.yaml — no member globs to check' };
  }
  // CollectWorkspaceStatus already enforced the size limit when reading this file.
  const yamlText = readParentWorkspaceYaml(path.join(parentDir, 'pnpm-workspace.yaml'));
  if (yamlText === null) {
    return { Name: name, Severity: 'skip', Detail: 'no pnpm-workspace.yaml — no member globs to check' };
  }
  const parentGlobs = ParseWorkspacePackagesGlobs(yamlText);
  const loadedMembers: CandidateRepo[] = [];
  for (const memberName of status.Members) {
    if (!existsSync(path.join(parentDir, memberName))) continue;
    const loaded = LoadRepo(parentDir, memberName);
    if (loaded !== null) loadedMembers.push(loaded);
  }
  if (loadedMembers.length === 0) {
    return { Name: name, Severity: 'skip', Detail: 'no loadable member directories on disk to compare globs against' };
  }
  const drift = FindWorkspaceGlobDrift(parentGlobs, loadedMembers);
  if (drift.length === 0) {
    return { Name: name, Severity: 'pass', Detail: `all ${loadedMembers.length} member(s) workspace globs and packages selected by parent pnpm-workspace.yaml` };
  }
  return {
    Name: name,
    Severity: 'fail',
    Detail:
      `parent pnpm-workspace.yaml drifts from ${drift.map(formatGlobDrift).join('; ')} — ` +
      `${describeGlobDriftImpact(drift)} Fix: re-run \`mj dev workspace --force\`, then \`pnpm install\` at the parent.`,
  };
}

/**
 * Every member named in pnpm-workspace.yaml must exist on disk. This is a FAIL, not
 * a warning: the generated parent manifest carries a `workspace:*` override for each
 * member-provided package name, so a member whose checkout is gone makes the next
 * `pnpm install` fail outright rather than degrade.
 */
function checkMemberDirs(status: WorkspaceStatus): DoctorCheck {
  if (status.Members.length === 0) {
    return { Name: 'member dirs', Severity: 'skip', Detail: 'no pnpm-workspace.yaml — no members to check' };
  }
  if (status.MissingMemberDirs.length === 0) {
    return { Name: 'member dirs', Severity: 'pass', Detail: `all ${status.Members.length} member directories present` };
  }
  return {
    Name: 'member dirs',
    Severity: 'fail',
    Detail:
      `in pnpm-workspace.yaml but missing on disk: ${status.MissingMemberDirs.join(', ')} — the parent manifest ` +
      `overrides each member-provided package to workspace:*, so pnpm install will fail; re-clone them or ` +
      `re-run \`mj dev workspace --force\` to regenerate without them`,
  };
}

/** Repos on disk that qualify as members but are not in the workspace resolve against their own installs. */
function checkCandidates(status: WorkspaceStatus): DoctorCheck {
  if (status.DetectedCandidates.length === 0) {
    return { Name: 'candidates', Severity: 'skip', Detail: 'no member-candidate repos detected at the parent' };
  }
  if (status.CandidatesNotInWorkspace.length === 0) {
    return {
      Name: 'candidates',
      Severity: 'pass',
      Detail: `all ${status.DetectedCandidates.length} detected repos are workspace members`,
    };
  }
  return {
    Name: 'candidates',
    Severity: 'warn',
    Detail:
      `detected on disk but not in the workspace: ${status.CandidatesNotInWorkspace.join(', ')} — they resolve ` +
      `against their own installs, not this workspace; re-run \`mj dev workspace --force\` to include them`,
  };
}

/**
 * A member carrying its OWN package store has forked resolution away from the
 * workspace. Note what does NOT count: a plain `node_modules` inside a member is
 * what a healthy parent install creates (symlinks into the parent store) — only a
 * member-root `.pnpm` store or npm's `.package-lock.json` marker proves a
 * standalone install, which is the distinction `status.ts` already encodes.
 *
 * Scope, stated in the PASS text rather than implied: this reads the member ROOT
 * only. A repo whose root tree was deleted but whose nested per-package trees
 * survive (the half-finished cleanup #3795 describes) passes here — enumerating
 * those is `--clean-members`' depth-independent walk, not a health check's job.
 */
function checkStandaloneInstalls(status: WorkspaceStatus): DoctorCheck {
  if (status.MembersWithStandaloneInstalls.length === 0) {
    return {
      Name: 'standalone installs',
      Severity: 'pass',
      Detail:
        'no member root carries its own package store (a member node_modules from the parent install is normal; ' +
        'nested per-package trees are not scanned — `dev workspace --clean-members` removes those)',
    };
  }
  return {
    Name: 'standalone installs',
    Severity: 'fail',
    Detail:
      `${status.MembersWithStandaloneInstalls.join(', ')} — each has its own package store, so its code resolves ` +
      `against that store instead of this workspace (split singletons, stale deps). ` +
      `Fix: re-run \`mj dev workspace --clean-members\`.`,
  };
}

/** Appends the unparsed-entry tally to a census detail, so dropped store entries are never silent. */
function withUnparsedNote(detail: string, census: StoreCensus): string {
  const count = census.UnparsedEntryCount;
  if (count === 0) return detail;
  const noun = count === 1 ? 'entry is' : 'entries are';
  return `${detail} (${count} store ${noun} not name@version — links and the store's own node_modules)`;
}

/** Exactly one version of each singleton package may exist in the parent's store. */
function checkOneCopyCensus(census: StoreCensus): DoctorCheck {
  const name = 'one-copy census';
  if (!census.StorePresent) {
    return { Name: name, Severity: 'skip', Detail: `no ${STORE_REL_PATH} at the parent — no pnpm package store to census` };
  }
  if (census.Packages.length === 0) {
    return { Name: name, Severity: 'skip', Detail: withUnparsedNote('none of the single-copy packages are installed here', census) };
  }
  const duplicated = census.Packages.filter((entry) => entry.Versions.length > 1);
  if (duplicated.length === 0) {
    const listed = census.Packages.map((entry) => `${entry.Package}@${entry.Versions[0]}`).join(', ');
    return { Name: name, Severity: 'pass', Detail: withUnparsedNote(`one copy each in the parent store: ${listed}`, census) };
  }
  const broken = duplicated.map((entry) => `${entry.Package} (${entry.Versions.join(', ')})`).join('; ');
  return {
    Name: name,
    Severity: 'fail',
    Detail:
      `more than one version in the parent store: ${broken} — these must be single-copy (Angular DI and MJ's ` +
      `Global Object Store key off module identity, so a second copy is a second, invisible runtime). ` +
      `Fix: re-run \`mj dev workspace --force\` to re-derive the pins, then \`pnpm install\` at the parent.`,
  };
}

/**
 * Reads which declared client-side packages are linked at the parent root.
 *
 * Parent-root linkage is exactly the question that matters: an app shell imports these through its
 * GENERATED class-registrations manifest without declaring them, so the parent root is the only
 * place its resolution can find them. Filesystem-reading, like the singleton census beside it.
 *
 * `memberNames` is passed in rather than re-derived, and that is the whole correctness argument:
 * `DetectCandidates` answers "what Open App repo is on disk?", which is NOT "what is in this
 * workspace" — `mj-app.json` existence is itself a detection reason (`detect.ts`), so every
 * excluded sibling is a candidate. Judging an excluded repo is a guaranteed false failure: it can
 * never be linked at the parent, because that is what excluding it means. The generate path has
 * always drawn this line (`selectMembers` runs before `BuildRootPackageJson`), and so does every
 * other member-scoped check here, via `status.Members`.
 */
export function CollectClientPackageCensus(parentDir: string, memberNames: readonly string[]): ClientPackageCensus {
  const inWorkspace = new Set(memberNames);
  const members = DetectCandidates(parentDir).filter((candidate) => inWorkspace.has(candidate.Name));
  // Partitioned rather than caught: the collector throws on the FIRST unreadable member, so catching
  // around it would discard every readable member's declarations too. A member whose mj-app.json is
  // unreadable still PROVIDES its packages, so the provision index is built from all of them.
  const unreadable = members.filter((m) => m.MjAppJsonError);
  const readable = members.filter((m) => !m.MjAppJsonError);
  const clients = CollectOpenAppClientPackages(readable, IndexWorkspacePackages(members)).Packages;
  return {
    Unreadable: unreadable.map((m) => ({ Repo: m.Name, Message: m.MjAppJsonError ?? 'unknown error' })),
    Entries: clients.map((client) => ({
      Package: client.Package,
      Repo: client.Repo,
      Provided: client.Provided,
      Linked: existsSync(path.join(parentDir, NODE_MODULES_NAME, ...client.Package.split('/'))),
    })),
  };
}

/**
 * Every client-side package a member declares must resolve from the parent root — the v1
 * requirement in `guides/OPEN_APP_WORKSPACE_LINKING_SPEC.md` (§185): "every package named in a
 * host's dynamicPackages.client[] MUST resolve to an importable package".
 */
function checkClientPackages(census: ClientPackageCensus, installed: boolean): DoctorCheck {
  const name = 'open app client packages';
  // Checked before everything else: an unreadable declaration is a real defect whether or not the
  // parent has been installed, and it means this check cannot answer fully for that member.
  if (census.Unreadable.length > 0) {
    const linked = census.Entries.filter((e) => e.Linked).map((e) => e.Package);
    const readableNote =
      census.Entries.length === 0
        ? 'no other member declares one'
        : `the readable members' packages were still checked: ${linked.length}/${census.Entries.length} linked` +
          (linked.length > 0 ? ` (${linked.join(', ')})` : '');
    return {
      Name: name,
      Severity: 'fail',
      Detail:
        `could not read ${census.Unreadable.map((u) => `${u.Repo}/mj-app.json`).join(', ')} — ` +
        `${census.Unreadable.map((u) => u.Message).join('; ')}. Fix that file, then re-run doctor; ` +
        `${readableNote}.`,
    };
  }
  if (census.Entries.length === 0) {
    return { Name: name, Severity: 'skip', Detail: 'no member declares a client or shared package in its mj-app.json' };
  }
  // Linkage is `pnpm install`'s output, not the generator's, so "not installed yet" is unanswerable
  // rather than broken — the state `--no-install` leaves behind on purpose. The two sibling checks
  // reading this same precondition de-escalate it for that reason (checkInstallArtifacts warns,
  // "absence is incomplete, not broken"; checkOneCopyCensus skips), and escalating it here reported
  // an ordinary `--no-install` run as a broken manifest, exit 1.
  if (!installed) {
    return {
      Name: name,
      Severity: 'skip',
      Detail: `${census.Entries.length} declared package(s), but the parent has no node_modules — run \`pnpm install\` at the parent, then re-run doctor`,
    };
  }
  const broken = census.Entries.filter((entry) => !entry.Linked);
  if (broken.length === 0) {
    return {
      Name: name,
      Severity: 'pass',
      Detail: `all ${census.Entries.length} declared client package(s) linked at the parent: ${census.Entries.map((e) => e.Package).join(', ')}`,
    };
  }
  const detail = broken.map((e) => `${e.Package} (${e.Repo}${e.Provided ? '' : ' — no member provides it'})`).join(', ');
  return {
    Name: name,
    Severity: 'fail',
    Detail:
      `not linked at the parent: ${detail} — an app shell imports these through its generated ` +
      `class-registrations manifest without declaring them, so an unlinked one fails at PAGE LOAD with a green ` +
      `build. Fix: re-run \`mj dev workspace --force\`, then \`pnpm install\` at the parent.`,
  };
}

/** Most packages a build-output detail names before summarising the rest as a count. */
const MAX_LISTED_PACKAGES = 10;

/** `pkg (repo/relPath)` for each entry, capped at {@link MAX_LISTED_PACKAGES}. Pure. */
function listPackages(entries: readonly BuildOutputEntry[]): string {
  const listed = entries.slice(0, MAX_LISTED_PACKAGES).map((e) => `${e.Package} (${e.Repo}/${e.RelPath})`);
  const more = entries.length - listed.length;
  return listed.join(', ') + (more > 0 ? `, and ${more} more` : '');
}

/** The rebuild command for the first listed package, as an example the developer can run. */
function rebuildHint(entries: readonly BuildOutputEntry[]): string {
  const rest = entries.length > 1 ? ', and the same for each one listed' : '';
  return `\`pnpm --filter ${entries[0].Package} run build\` at the parent${rest}`;
}

/**
 * Every member package with a `build` script and a `src/` folder must have build output that is
 * not older than its source (#5494). Linking a package links its source folder, so an unbuilt or
 * stale one installs cleanly and fails only when a host loads it — a missing export, or "No form is
 * registered for …" in Explorer. Missing output FAILS: that load always breaks. Stale output WARNS: a branch
 * switch rewrites file times without changing anything, so a newer source file is a strong hint,
 * not proof.
 */
function checkBuildOutput(entries: readonly BuildOutputEntry[], installed: boolean): DoctorCheck {
  const name = 'build output';
  if (entries.length === 0) {
    return { Name: name, Severity: 'skip', Detail: 'no member package has both a build script and a src/ folder' };
  }
  // Nothing can be built before `pnpm install`, so "not built" here is the expected state, not a defect.
  if (!installed) {
    return {
      Name: name,
      Severity: 'skip',
      Detail: `${entries.length} buildable package(s), but the parent has no node_modules — run \`pnpm install\` at the parent, then build`,
    };
  }
  const missing = entries.filter((e) => e.State === 'missing');
  const stale = entries.filter((e) => e.State === 'stale');
  if (missing.length > 0) {
    const staleNote = stale.length > 0 ? ` Also older than their source (${stale.length}): ${listPackages(stale)}.` : '';
    return {
      Name: name,
      Severity: 'fail',
      Detail:
        `not built: ${listPackages(missing)} — imports resolve to a package's build output, so these fail when ` +
        `Explorer or MJAPI loads them, after a clean install.${staleNote} Fix: ${rebuildHint(missing)}.`,
    };
  }
  if (stale.length > 0) {
    return {
      Name: name,
      Severity: 'warn',
      Detail: `older than their source: ${listPackages(stale)} — a source file changed after the last build. Fix: ${rebuildHint(stale)}.`,
    };
  }
  return { Name: name, Severity: 'pass', Detail: `all ${entries.length} buildable package(s) built and not older than their source` };
}

/**
 * Runs every health check at a parent directory. `activePnpmVersion` comes from the
 * caller (a spawn — see `pnpm.ts`) and `dirSource` likewise, so this module reads
 * neither processes nor the environment. Read-only.
 */
export function CollectDoctorReport(
  parentDir: string,
  activePnpmVersion: string | null,
  dirSource: DirSource
): DoctorReport {
  if (!path.isAbsolute(parentDir)) {
    throw new Error(`CollectDoctorReport requires an absolute path, got: ${parentDir}`);
  }
  const status = CollectWorkspaceStatus(parentDir, activePnpmVersion, dirSource);
  const census = CollectSingletonCensus(parentDir);
  return {
    ParentDir: parentDir,
    DirSource: dirSource,
    Census: census,
    Checks: [
      checkParentShape(status),
      checkGeneratedFiles(status),
      checkInstallArtifacts(status),
      checkSentinel(status),
      checkPrebundleExcludes(parentDir, status),
      checkPnpmVersion(status),
      checkMemberDirs(status),
      checkWorkspaceGlobs(parentDir, status),
      checkCandidates(status),
      checkStandaloneInstalls(status),
      checkOneCopyCensus(census),
      checkClientPackages(CollectClientPackageCensus(parentDir, status.Members), status.NodeModulesExists),
      checkBuildOutput(CollectBuildOutputCensus(parentDir, status.Members), status.NodeModulesExists),
    ],
  };
}

/** Severity tag printed at the head of each line. */
const SEVERITY_TAGS: Record<DoctorSeverity, string> = {
  pass: chalk.green('[PASS]'),
  warn: chalk.yellow('[WARN]'),
  fail: chalk.red('[FAIL]'),
  skip: chalk.dim('[SKIP]'),
};

/** True when any check failed — the command's exit-code decision. Pure. */
export function DoctorHasFailures(report: DoctorReport): boolean {
  return report.Checks.some((check) => check.Severity === 'fail');
}

/** Counts each severity and states the exit-code consequence plainly. Pure. */
function renderSummary(report: DoctorReport): string {
  const countOf = (severity: DoctorSeverity): number => report.Checks.filter((check) => check.Severity === severity).length;
  const failed = countOf('fail');
  const summary = `${countOf('pass')} passed, ${countOf('warn')} warned, ${failed} failed, ${countOf('skip')} skipped`;
  if (failed === 0) return chalk.green(`${summary} — no failures.`);
  return chalk.red(`${summary} — doctor exits non-zero.`);
}

/** Renders a DoctorReport as the terminal report. Pure. */
export function RenderDoctor(report: DoctorReport): string {
  const lines: string[] = [
    chalk.bold(`Workspace doctor: ${report.ParentDir}`),
    chalk.dim(`  resolved from: ${DescribeDirSource(report.DirSource)}`),
    '',
  ];
  for (const check of report.Checks) {
    lines.push(`${SEVERITY_TAGS[check.Severity]} ${check.Name}: ${check.Detail}`);
  }
  lines.push('');
  lines.push(renderSummary(report));
  return lines.join('\n');
}
