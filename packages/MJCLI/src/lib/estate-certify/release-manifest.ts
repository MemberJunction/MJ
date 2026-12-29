/**
 * @fileoverview Immutable release manifest (`release-manifest.json`), SHA-256 integrity
 * verification, independent completeness verification (OpenApp registry, `mj-app.json`
 * `DependsOn` closure, and prior-receipt coverage ratchet with explicit waivers), and
 * publish-time certification lock (`verify-publish`).
 */

import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { CanonicalizeJson, ComputeReceiptHash, FULL_GIT_SHA_PATTERN } from './planner.js';
import type {
  EstateCertPlan,
  EstateCertReceipt,
  EstateDialect,
  EstateLayerConfig,
  EstateTier,
} from './types.js';

/** Schema version literal for immutable release manifests. */
export const RELEASE_MANIFEST_SCHEMA_VERSION = 1; // Contract v1 schema literal
/** Schema version literal for authoritative OpenApp registries. */
export const OPEN_APP_REGISTRY_SCHEMA_VERSION = 1; // Contract v1 schema literal

const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/;
const VALID_WAIVER_SCOPES: ReadonlySet<string> = new Set<ReleaseCoverageWaiverScope>([
  'repo',
  'suite',
  'dialect',
  'ai-config',
]);
const VALID_DIALECTS: ReadonlySet<string> = new Set<EstateDialect>(['mssql', 'postgres']);

/** Scope of an explicit coverage waiver recorded on a {@link ReleaseManifest}. */
export type ReleaseCoverageWaiverScope = 'repo' | 'suite' | 'dialect' | 'ai-config';

/** Explicit, attributed waiver permitting removal of a previously certified or required coverage item. */
export interface ReleaseCoverageWaiver {
  Scope: ReleaseCoverageWaiverScope;
  Item: string;
  Reason: string;
  ApprovedBy: string;
}

/** Certified repository entry pinned inside {@link ReleaseManifest}. */
export interface ReleaseManifestRepoEntry {
  AppSlug: string;
  Repo: string;
  GitSha: string;
  PackageVersion: string;
  ChangedSincePriorEdge: boolean;
  SuiteNames: string[];
  BenchmarkSuiteName?: string;
  RegressionSuiteName?: string;
  AiConfigurations: string[];
}

/** Immutable SHA-bound release manifest consumed by certification and `verify-publish`. */
export interface ReleaseManifest {
  SchemaVersion: 1;
  GeneratedAt: string;
  Tier: EstateTier;
  Dialects: EstateDialect[];
  AiConfigurations: string[];
  Repos: ReleaseManifestRepoEntry[];
  CoverageWaivers: ReleaseCoverageWaiver[];
  ManifestHash: string;
}

/** Single active app entry inside an authoritative OpenApp registry JSON document. */
export interface OpenAppRegistryEntry {
  AppSlug: string;
  Required?: boolean;
}

/** Authoritative OpenApp registry JSON (`--registry-file`). */
export interface OpenAppRegistry {
  SchemaVersion: 1;
  Apps: OpenAppRegistryEntry[];
}

/** Artifact target passed to `mj test estate-certify verify-publish` (`--targets`). */
export interface PublishTarget {
  AppSlug: string;
  GitSha: string;
  Version: string;
}

/** Input to {@link BuildReleaseManifest}. */
export interface BuildReleaseManifestInput {
  GeneratedAt?: string;
  Tier: EstateTier;
  Dialects: readonly EstateDialect[];
  AiConfigurations?: readonly string[];
  Repos: readonly ReleaseManifestRepoEntry[];
  CoverageWaivers?: readonly ReleaseCoverageWaiver[];
}

/** Options controlling {@link BuildReleaseManifestFromPlan}. */
export interface BuildReleaseManifestFromPlanOptions {
  AiConfigurations?: readonly string[];
  CoverageWaivers?: readonly ReleaseCoverageWaiver[];
  PackageVersionBySlug?: Readonly<Record<string, string>>;
  /** Optional host repository directory used to resolve `core-mj` or `HostBacked` layers. */
  HostRepoDir?: string;
  DefaultPackageVersion?: string;
}

/** Input to {@link VerifyReleaseManifestCompleteness}. */
export interface ReleaseManifestCompletenessInput {
  Manifest: ReleaseManifest;
  Registry?: OpenAppRegistry;
  DagLayers?: readonly Pick<EstateLayerConfig, 'AppSlug' | 'DependsOn'>[];
  PreviousReceipt?: EstateCertReceipt;
}

/** Result of completeness verification against registry, DAG dependencies, and prior receipt. */
export interface ReleaseManifestCompletenessResult {
  Valid: boolean;
  Errors: string[];
}

/** Input to {@link VerifyPublishAgainstCertification}. */
export interface VerifyPublishInput {
  Manifest: ReleaseManifest;
  Receipt: EstateCertReceipt;
  Targets: readonly PublishTarget[];
}

/** Result of publish-time certification lock verification. */
export interface VerifyPublishResult {
  Valid: boolean;
  Errors: string[];
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function normalizeSortedUnique(values: readonly string[]): string[] {
  return [...new Set(values.map((v) => v.trim()).filter((v) => v.length > 0))].sort();
}

function assertNonEmptyString(value: string, label: string): string {
  const trimmed = value.trim();
  if (!trimmed) {
    throw new Error(`${label} must be a non-empty string.`);
  }
  return trimmed;
}

function normalizeWaiver(waiver: ReleaseCoverageWaiver): ReleaseCoverageWaiver {
  if (!VALID_WAIVER_SCOPES.has(waiver.Scope)) {
    throw new Error(
      `Invalid coverage waiver scope '${String(waiver.Scope)}' (expected 'repo', 'suite', 'dialect', or 'ai-config').`,
    );
  }
  return {
    Scope: waiver.Scope,
    Item: assertNonEmptyString(waiver.Item, 'CoverageWaiver.Item'),
    Reason: assertNonEmptyString(waiver.Reason, 'CoverageWaiver.Reason'),
    ApprovedBy: assertNonEmptyString(waiver.ApprovedBy, 'CoverageWaiver.ApprovedBy'),
  };
}

function isValidWaiver(waiver: ReleaseCoverageWaiver): boolean {
  return (
    VALID_WAIVER_SCOPES.has(waiver.Scope) &&
    typeof waiver.Item === 'string' &&
    waiver.Item.trim().length > 0 &&
    typeof waiver.Reason === 'string' &&
    waiver.Reason.trim().length > 0 &&
    typeof waiver.ApprovedBy === 'string' &&
    waiver.ApprovedBy.trim().length > 0
  );
}

function normalizeRepoEntry(entry: ReleaseManifestRepoEntry): ReleaseManifestRepoEntry {
  const appSlug = assertNonEmptyString(entry.AppSlug, 'ReleaseManifestRepoEntry.AppSlug');
  const repo = assertNonEmptyString(entry.Repo, `Repo for '${appSlug}'`);
  const gitSha = entry.GitSha.trim();
  if (!FULL_GIT_SHA_PATTERN.test(gitSha)) {
    throw new Error(
      `Invalid GitSha '${entry.GitSha}' for '${appSlug}': expected an exact 40-hex commit SHA.`,
    );
  }
  const packageVersion = assertNonEmptyString(
    entry.PackageVersion,
    `PackageVersion for '${appSlug}'`,
  );
  const benchmarkSuite = entry.BenchmarkSuiteName?.trim();
  const regressionSuite = entry.RegressionSuiteName?.trim();
  return {
    AppSlug: appSlug,
    Repo: repo,
    GitSha: gitSha.toLowerCase(),
    PackageVersion: packageVersion,
    ChangedSincePriorEdge: Boolean(entry.ChangedSincePriorEdge),
    SuiteNames: normalizeSortedUnique(entry.SuiteNames),
    ...(benchmarkSuite ? { BenchmarkSuiteName: benchmarkSuite } : {}),
    ...(regressionSuite ? { RegressionSuiteName: regressionSuite } : {}),
    AiConfigurations: normalizeSortedUnique(entry.AiConfigurations),
  };
}

/** Computes a deterministic SHA-256 hex digest over a {@link ReleaseManifest} excluding `ManifestHash`. */
export function ComputeReleaseManifestHash(
  manifestWithoutHash: Omit<ReleaseManifest, 'ManifestHash'>,
): string {
  const payload = JSON.stringify(CanonicalizeJson(manifestWithoutHash));
  return createHash('sha256').update(payload).digest('hex');
}

/** Returns `true` iff `manifest.ManifestHash` matches its canonical SHA-256 digest. */
export function VerifyReleaseManifestHash(manifest: ReleaseManifest): boolean {
  if (!isPlainObject(manifest) || typeof manifest.ManifestHash !== 'string') {
    return false;
  }
  if (!SHA256_HEX_PATTERN.test(manifest.ManifestHash)) {
    return false;
  }
  const { ManifestHash: recorded, ...withoutHash } = manifest;
  return ComputeReleaseManifestHash(withoutHash) === recorded;
}

/** Returns `true` iff `receipt.ReceiptHash` matches its canonical SHA-256 digest. */
export function VerifyEstateReceiptHash(receipt: EstateCertReceipt): boolean {
  if (!isPlainObject(receipt) || typeof receipt.ReceiptHash !== 'string') {
    return false;
  }
  if (!SHA256_HEX_PATTERN.test(receipt.ReceiptHash)) {
    return false;
  }
  const { ReceiptHash: recorded, ...withoutHash } = receipt;
  return ComputeReceiptHash(withoutHash) === recorded;
}

/** Builds and hashes an immutable {@link ReleaseManifest}. */
export function BuildReleaseManifest(input: BuildReleaseManifestInput): ReleaseManifest {
  const repos = input.Repos.map(normalizeRepoEntry).sort((a, b) => a.AppSlug.localeCompare(b.AppSlug));
  const seenSlugs = new Set<string>();
  for (const repo of repos) {
    if (seenSlugs.has(repo.AppSlug)) {
      throw new Error(`Duplicate AppSlug '${repo.AppSlug}' in ReleaseManifest.Repos.`);
    }
    seenSlugs.add(repo.AppSlug);
  }
  const dialects = [...new Set(input.Dialects)].sort() as EstateDialect[];
  for (const dialect of dialects) {
    if (!VALID_DIALECTS.has(dialect)) {
      throw new Error(`Invalid dialect '${String(dialect)}' in ReleaseManifest.Dialects.`);
    }
  }
  const waivers = (input.CoverageWaivers ?? [])
    .map(normalizeWaiver)
    .sort((a, b) => a.Scope.localeCompare(b.Scope) || a.Item.localeCompare(b.Item));
  const aiConfigs = normalizeSortedUnique([
    ...(input.AiConfigurations ?? []),
    ...repos.flatMap((r) => r.AiConfigurations),
  ]);

  const withoutHash: Omit<ReleaseManifest, 'ManifestHash'> = {
    SchemaVersion: RELEASE_MANIFEST_SCHEMA_VERSION,
    GeneratedAt: input.GeneratedAt ?? new Date().toISOString(),
    Tier: input.Tier,
    Dialects: dialects,
    AiConfigurations: aiConfigs,
    Repos: repos,
    CoverageWaivers: waivers,
  };
  return {
    ...withoutHash,
    ManifestHash: ComputeReleaseManifestHash(withoutHash),
  };
}

function readJsonVersionField(filePath: string): string | undefined {
  if (!existsSync(filePath)) {
    return undefined;
  }
  const raw = readFileSync(filePath, 'utf8');
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`Invalid JSON while resolving PackageVersion from '${filePath}': ${detail}`);
  }
  if (!isPlainObject(parsed) || typeof parsed.version !== 'string') {
    return undefined;
  }
  const trimmed = parsed.version.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function resolvePackageVersionFromRepoDir(appSlug: string, repoDir: string): string | undefined {
  const candidates: string[] = [join(repoDir, 'mj-app.json')];
  if (appSlug === 'core-mj') {
    // In the MJ monorepo, root package.json is the private workspace version, while published
    // packages (e.g. packages/MJCore/package.json) carry the real MJ release version.
    candidates.push(join(repoDir, 'packages', 'MJCore', 'package.json'));
  }
  candidates.push(join(repoDir, 'package.json'));

  for (const candidatePath of candidates) {
    const version = readJsonVersionField(candidatePath);
    if (version) {
      return version;
    }
  }
  return undefined;
}

function resolveLayerPackageVersion(
  layer: EstateCertPlan['Layers'][number],
  options: BuildReleaseManifestFromPlanOptions,
): string {
  const explicit = options.PackageVersionBySlug?.[layer.AppSlug]?.trim();
  if (explicit) {
    return explicit;
  }
  const fromLayer = layer.PackageVersion?.trim();
  if (fromLayer) {
    return fromLayer;
  }
  const isHostBacked = layer.AppSlug === 'core-mj' || layer.HostBacked === true;
  const repoDir = layer.RepoDir?.trim() || (isHostBacked ? options.HostRepoDir?.trim() : undefined);
  if (repoDir) {
    const fromRepo = resolvePackageVersionFromRepoDir(layer.AppSlug, repoDir);
    if (fromRepo) {
      return fromRepo;
    }
  }
  const defaultVersion = options.DefaultPackageVersion?.trim();
  if (defaultVersion) {
    return defaultVersion;
  }
  throw new Error(
    `Unable to resolve PackageVersion for layer '${layer.AppSlug}'. ` +
      `Provide PackageVersion in mj-app.json, package.json, --dag-config, or PackageVersionBySlug` +
      (repoDir ? ` (checked '${repoDir}').` : ' (no RepoDir available).'),
  );
}

/** Derives an immutable {@link ReleaseManifest} from a planned {@link EstateCertPlan}. */
export function BuildReleaseManifestFromPlan(
  plan: EstateCertPlan,
  options: BuildReleaseManifestFromPlanOptions = {},
): ReleaseManifest {
  const repos: ReleaseManifestRepoEntry[] = plan.Layers.map((layer) => ({
    AppSlug: layer.AppSlug,
    Repo: layer.Repo ?? layer.AppSlug,
    GitSha: layer.GitSha,
    PackageVersion: resolveLayerPackageVersion(layer, options),
    ChangedSincePriorEdge: layer.HasNewCommitsSincePriorEdge,
    SuiteNames: layer.SuiteNames ?? [],
    ...(plan.BenchEnabled && layer.BenchmarkSuiteName ? { BenchmarkSuiteName: layer.BenchmarkSuiteName } : {}),
    ...(layer.RegressionSuiteName ? { RegressionSuiteName: layer.RegressionSuiteName } : {}),
    AiConfigurations: layer.AiConfigurations ?? [],
  }));
  return BuildReleaseManifest({
    GeneratedAt: plan.GeneratedAt,
    Tier: plan.Tier,
    Dialects: plan.Dialects,
    AiConfigurations: options.AiConfigurations,
    Repos: repos,
    CoverageWaivers: options.CoverageWaivers,
  });
}

function buildWaiverLookup(waivers: readonly ReleaseCoverageWaiver[]): Set<string> {
  const keys = new Set<string>();
  for (const waiver of waivers) {
    if (isValidWaiver(waiver)) {
      keys.add(`${waiver.Scope}:${waiver.Item.trim()}`);
    }
  }
  return keys;
}

function checkRegistryCompleteness(
  manifest: ReleaseManifest,
  registry: OpenAppRegistry,
  manifestSlugs: ReadonlySet<string>,
  waivedKeys: ReadonlySet<string>,
  errors: string[],
): void {
  for (const app of registry.Apps) {
    if (app.Required === false) {
      continue;
    }
    if (!manifestSlugs.has(app.AppSlug) && !waivedKeys.has(`repo:${app.AppSlug}`)) {
      errors.push(
        `Registry app '${app.AppSlug}' is missing from release manifest without a matching 'repo' coverage waiver.`,
      );
    }
  }
}

function checkDependencyGraphCompleteness(
  dagLayers: readonly Pick<EstateLayerConfig, 'AppSlug' | 'DependsOn'>[],
  manifestSlugs: ReadonlySet<string>,
  errors: string[],
): void {
  for (const layer of dagLayers) {
    if (!manifestSlugs.has(layer.AppSlug)) {
      continue;
    }
    for (const dep of layer.DependsOn) {
      if (!manifestSlugs.has(dep)) {
        errors.push(
          `Dependency '${dep}' required by '${layer.AppSlug}' (DependsOn) is missing from release manifest.`,
        );
      }
    }
  }
}

function isRepoScopedItemWaived(
  waivedKeys: ReadonlySet<string>,
  scope: ReleaseCoverageWaiverScope,
  appSlug: string,
  item: string,
): boolean {
  return waivedKeys.has(`${scope}:${appSlug}/${item}`) || waivedKeys.has(`${scope}:${item}`);
}

function checkPreviousReceiptLayerCoverage(
  prevLayer: EstateCertReceipt['Layers'][number],
  manifestRepo: ReleaseManifestRepoEntry | undefined,
  waivedKeys: ReadonlySet<string>,
  errors: string[],
): void {
  const appSlug = prevLayer.AppSlug;
  if (!manifestRepo && !waivedKeys.has(`repo:${appSlug}`)) {
    errors.push(
      `Coverage ratchet violation: repo '${appSlug}' from previous receipt was removed without a 'repo' waiver.`,
    );
  }

  const repoSuites = new Set<string>(manifestRepo?.SuiteNames ?? []);
  for (const suite of prevLayer.SuiteNames ?? []) {
    if (!repoSuites.has(suite) && !isRepoScopedItemWaived(waivedKeys, 'suite', appSlug, suite)) {
      errors.push(
        `Coverage ratchet violation: suite '${suite}' for repo '${appSlug}' from previous receipt was removed without a 'suite' waiver (use '${appSlug}/${suite}' or '${suite}').`,
      );
    }
  }

  const prevRegressionSuite = prevLayer.RegressionSuiteName?.trim();
  if (
    prevRegressionSuite &&
    manifestRepo?.RegressionSuiteName?.trim() !== prevRegressionSuite &&
    !isRepoScopedItemWaived(waivedKeys, 'suite', appSlug, prevRegressionSuite)
  ) {
    errors.push(
      `Coverage ratchet violation: regression suite '${prevRegressionSuite}' for repo '${appSlug}' from previous receipt was removed without a 'suite' waiver (use '${appSlug}/${prevRegressionSuite}' or '${prevRegressionSuite}').`,
    );
  }

  const prevBenchmarkSuite = prevLayer.BenchmarkSuiteName?.trim();
  if (
    prevBenchmarkSuite &&
    manifestRepo?.BenchmarkSuiteName?.trim() !== prevBenchmarkSuite &&
    !isRepoScopedItemWaived(waivedKeys, 'suite', appSlug, prevBenchmarkSuite)
  ) {
    errors.push(
      `Coverage ratchet violation: benchmark suite '${prevBenchmarkSuite}' for repo '${appSlug}' from previous receipt was removed without a 'suite' waiver (use '${appSlug}/${prevBenchmarkSuite}' or '${prevBenchmarkSuite}').`,
    );
  }

  const repoAiConfigs = new Set<string>(manifestRepo?.AiConfigurations ?? []);
  for (const aiConfig of prevLayer.AiConfigurations ?? []) {
    if (!repoAiConfigs.has(aiConfig) && !isRepoScopedItemWaived(waivedKeys, 'ai-config', appSlug, aiConfig)) {
      errors.push(
        `Coverage ratchet violation: AI configuration '${aiConfig}' for repo '${appSlug}' from previous receipt was removed without an 'ai-config' waiver (use '${appSlug}/${aiConfig}' or '${aiConfig}').`,
      );
    }
  }
}

function checkPreviousReceiptRatchet(
  manifest: ReleaseManifest,
  previousReceipt: EstateCertReceipt,
  waivedKeys: ReadonlySet<string>,
  errors: string[],
): void {
  if (!VerifyEstateReceiptHash(previousReceipt)) {
    errors.push('Previous receipt hash verification failed (receipt may be tampered).');
    return;
  }
  if (previousReceipt.OverallStatus !== 'passed') {
    errors.push(
      `Previous receipt cannot be used as coverage ratchet baseline because OverallStatus is '${previousReceipt.OverallStatus}' (expected 'passed').`,
    );
    return;
  }

  const manifestDialects = new Set<string>(manifest.Dialects);
  for (const dialect of previousReceipt.Dialects) {
    if (!manifestDialects.has(dialect) && !waivedKeys.has(`dialect:${dialect}`)) {
      errors.push(
        `Coverage ratchet violation: dialect '${dialect}' from previous receipt was removed without a 'dialect' waiver.`,
      );
    }
  }

  const manifestRepoBySlug = new Map(manifest.Repos.map((repo) => [repo.AppSlug, repo]));
  const layerAiConfigs = new Set<string>();
  for (const prevLayer of previousReceipt.Layers) {
    for (const aiConfig of prevLayer.AiConfigurations ?? []) {
      layerAiConfigs.add(aiConfig);
    }
    checkPreviousReceiptLayerCoverage(
      prevLayer,
      manifestRepoBySlug.get(prevLayer.AppSlug),
      waivedKeys,
      errors,
    );
  }

  const manifestAllAiConfigs = new Set<string>([
    ...manifest.AiConfigurations,
    ...manifest.Repos.flatMap((r) => r.AiConfigurations),
  ]);
  for (const aiConfig of previousReceipt.AiConfigurations ?? []) {
    if (layerAiConfigs.has(aiConfig)) {
      continue;
    }
    if (!manifestAllAiConfigs.has(aiConfig) && !waivedKeys.has(`ai-config:${aiConfig}`)) {
      errors.push(
        `Coverage ratchet violation: AI configuration '${aiConfig}' from previous receipt was removed without an 'ai-config' waiver.`,
      );
    }
  }
}

/**
 * Verifies Invariant 1 completeness against an authoritative OpenApp registry,
 * `mj-app.json` `DependsOn` graph, and prior successful certification receipt ratchet.
 */
export function VerifyReleaseManifestCompleteness(
  input: ReleaseManifestCompletenessInput,
): ReleaseManifestCompletenessResult {
  const errors: string[] = [];
  const { Manifest: manifest } = input;

  if (!VerifyReleaseManifestHash(manifest)) {
    errors.push('Release manifest hash verification failed (manifest may be tampered).');
    return { Valid: false, Errors: errors };
  }

  for (const waiver of manifest.CoverageWaivers) {
    if (!isValidWaiver(waiver)) {
      errors.push(
        `Invalid coverage waiver entry for '${String(waiver.Scope)}:${String(waiver.Item)}': Scope, Item, Reason, and ApprovedBy are all required.`,
      );
    }
  }

  const manifestSlugs = new Set(manifest.Repos.map((r) => r.AppSlug));
  const waivedKeys = buildWaiverLookup(manifest.CoverageWaivers);

  if (input.Registry) {
    checkRegistryCompleteness(manifest, input.Registry, manifestSlugs, waivedKeys, errors);
  }
  if (input.DagLayers) {
    checkDependencyGraphCompleteness(input.DagLayers, manifestSlugs, errors);
  }
  if (input.PreviousReceipt) {
    checkPreviousReceiptRatchet(manifest, input.PreviousReceipt, waivedKeys, errors);
  }

  return { Valid: errors.length === 0, Errors: errors };
}

function verifyReceiptEligibility(
  manifest: ReleaseManifest,
  receipt: EstateCertReceipt,
  errors: string[],
): void {
  if (!VerifyEstateReceiptHash(receipt)) {
    errors.push('Receipt hash verification failed (receipt may be tampered).');
    return;
  }
  if (receipt.OverallStatus !== 'passed') {
    errors.push(`Receipt OverallStatus is '${receipt.OverallStatus}' (expected 'passed').`);
  }
  if (receipt.DryRun !== false) {
    errors.push(`Receipt DryRun is '${String(receipt.DryRun)}' (expected strictly false).`);
  }
  if (receipt.ProvisioningSkipped !== false) {
    errors.push(
      `Receipt ProvisioningSkipped is '${String(receipt.ProvisioningSkipped)}' (expected strictly false).`,
    );
  }
  if (receipt.ReleaseManifestHash !== manifest.ManifestHash) {
    errors.push(
      `Receipt ReleaseManifestHash '${String(receipt.ReleaseManifestHash)}' does not match manifest hash '${manifest.ManifestHash}'.`,
    );
  }
}

function verifyManifestRepoCoverage(
  manifest: ReleaseManifest,
  receipt: EstateCertReceipt,
  waivedKeys: ReadonlySet<string>,
  errors: string[],
): void {
  const receiptBySlug = new Map(receipt.Layers.map((layer) => [layer.AppSlug, layer]));
  for (const repo of manifest.Repos) {
    if (waivedKeys.has(`repo:${repo.AppSlug}`)) {
      continue;
    }
    const receiptLayer = receiptBySlug.get(repo.AppSlug);
    if (!receiptLayer) {
      errors.push(`Manifest repo '${repo.AppSlug}' has no corresponding layer entry in receipt.`);
      continue;
    }
    if (receiptLayer.Status !== 'passed') {
      errors.push(
        `Manifest repo '${repo.AppSlug}' has receipt status '${receiptLayer.Status}' (expected 'passed' or explicit 'repo' waiver).`,
      );
    }
    if (
      !FULL_GIT_SHA_PATTERN.test(receiptLayer.GitSha) ||
      receiptLayer.GitSha.toLowerCase() !== repo.GitSha.toLowerCase()
    ) {
      errors.push(
        `Manifest repo '${repo.AppSlug}' SHA '${repo.GitSha}' does not match certified receipt SHA '${receiptLayer.GitSha}'.`,
      );
    }
  }
}

function verifyPublishTargets(
  manifest: ReleaseManifest,
  targets: readonly PublishTarget[],
  errors: string[],
): void {
  if (targets.length === 0) {
    errors.push('No publish targets supplied; at least one target is required.');
    return;
  }
  const repoBySlug = new Map(manifest.Repos.map((repo) => [repo.AppSlug, repo]));
  for (const target of targets) {
    const slug = target.AppSlug.trim();
    if (!slug) {
      errors.push('Publish target has empty AppSlug.');
      continue;
    }
    const certified = repoBySlug.get(slug);
    if (!certified) {
      errors.push(`Publish target '${slug}' is not present in the certified release manifest.`);
      continue;
    }
    if (!FULL_GIT_SHA_PATTERN.test(target.GitSha)) {
      errors.push(
        `Publish target '${slug}' has invalid GitSha '${target.GitSha}' (expected exact 40-hex commit SHA).`,
      );
    } else if (target.GitSha.toLowerCase() !== certified.GitSha.toLowerCase()) {
      errors.push(
        `Publish target '${slug}' GitSha '${target.GitSha}' does not match certified SHA '${certified.GitSha}'.`,
      );
    }
    if (target.Version !== certified.PackageVersion) {
      errors.push(
        `Publish target '${slug}' Version '${target.Version}' does not match certified PackageVersion '${certified.PackageVersion}'.`,
      );
    }
  }
}

/**
 * Verifies at publish time that every target matches an untampered, passed, live-provisioned
 * certification receipt bound to an untampered {@link ReleaseManifest}.
 */
export function VerifyPublishAgainstCertification(
  input: VerifyPublishInput,
): VerifyPublishResult {
  const errors: string[] = [];
  if (!VerifyReleaseManifestHash(input.Manifest)) {
    errors.push('Release manifest hash verification failed (manifest may be tampered).');
    return { Valid: false, Errors: errors };
  }
  verifyReceiptEligibility(input.Manifest, input.Receipt, errors);
  const waivedKeys = buildWaiverLookup(input.Manifest.CoverageWaivers);
  verifyManifestRepoCoverage(input.Manifest, input.Receipt, waivedKeys, errors);
  verifyPublishTargets(input.Manifest, input.Targets, errors);
  return { Valid: errors.length === 0, Errors: errors };
}

async function readJsonFile(filePath: string, label: string): Promise<unknown> {
  const raw = await readFile(filePath, 'utf8');
  try {
    return JSON.parse(raw) as unknown;
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`Invalid JSON in ${label} '${filePath}': ${detail}`);
  }
}

/** Writes a {@link ReleaseManifest} to disk as formatted JSON. */
export async function WriteReleaseManifestFile(
  filePath: string,
  manifest: ReleaseManifest,
): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true });
  await writeFile(filePath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
}

/** Loads a {@link ReleaseManifest} JSON file from disk. */
export async function LoadReleaseManifestFile(filePath: string): Promise<ReleaseManifest> {
  const parsed = await readJsonFile(filePath, 'release manifest');
  if (!isPlainObject(parsed) || parsed.SchemaVersion !== RELEASE_MANIFEST_SCHEMA_VERSION) {
    throw new Error(
      `Invalid release manifest '${filePath}': expected JSON object with SchemaVersion: ${RELEASE_MANIFEST_SCHEMA_VERSION}.`,
    );
  }
  return parsed as unknown as ReleaseManifest;
}

/** Loads an {@link EstateCertReceipt} JSON file from disk. */
export async function LoadEstateCertReceiptFile(filePath: string): Promise<EstateCertReceipt> {
  const parsed = await readJsonFile(filePath, 'certification receipt');
  if (!isPlainObject(parsed) || parsed.SchemaVersion !== 1) {
    throw new Error(`Invalid certification receipt '${filePath}': expected JSON object with SchemaVersion: 1.`);
  }
  return parsed as unknown as EstateCertReceipt;
}

/** Loads and validates an authoritative {@link OpenAppRegistry} JSON file from disk. */
export async function LoadOpenAppRegistryFile(filePath: string): Promise<OpenAppRegistry> {
  const parsed = await readJsonFile(filePath, 'OpenApp registry');
  if (
    !isPlainObject(parsed) ||
    parsed.SchemaVersion !== OPEN_APP_REGISTRY_SCHEMA_VERSION ||
    !Array.isArray(parsed.Apps)
  ) {
    throw new Error(
      `Invalid OpenApp registry '${filePath}': expected { SchemaVersion: ${OPEN_APP_REGISTRY_SCHEMA_VERSION}, Apps: [...] }.`,
    );
  }
  const apps: OpenAppRegistryEntry[] = parsed.Apps.map((entry, idx) => {
    if (!isPlainObject(entry) || typeof entry.AppSlug !== 'string' || !entry.AppSlug.trim()) {
      throw new Error(`Invalid OpenApp registry '${filePath}': Apps[${idx}].AppSlug must be a non-empty string.`);
    }
    return {
      AppSlug: entry.AppSlug.trim(),
      ...(typeof entry.Required === 'boolean' ? { Required: entry.Required } : {}),
    };
  });
  return { SchemaVersion: OPEN_APP_REGISTRY_SCHEMA_VERSION, Apps: apps };
}

/** Loads coverage waivers from a JSON array or `{ CoverageWaivers: [...] }` file. */
export async function LoadReleaseWaiversFile(filePath: string): Promise<ReleaseCoverageWaiver[]> {
  const parsed = await readJsonFile(filePath, 'coverage waivers file');
  const rawList = Array.isArray(parsed)
    ? parsed
    : isPlainObject(parsed) && Array.isArray(parsed.CoverageWaivers)
      ? parsed.CoverageWaivers
      : undefined;
  if (!rawList) {
    throw new Error(
      `Invalid coverage waivers file '${filePath}': expected a JSON array or { CoverageWaivers: [...] }.`,
    );
  }
  return rawList.map((entry, idx) => {
    if (!isPlainObject(entry)) {
      throw new Error(`Invalid coverage waivers file '${filePath}': entry [${idx}] must be an object.`);
    }
    return normalizeWaiver({
      Scope: entry.Scope as ReleaseCoverageWaiverScope,
      Item: typeof entry.Item === 'string' ? entry.Item : '',
      Reason: typeof entry.Reason === 'string' ? entry.Reason : '',
      ApprovedBy: typeof entry.ApprovedBy === 'string' ? entry.ApprovedBy : '',
    });
  });
}

/** Loads publish targets from a JSON array or `{ Targets: [...] }` file. */
export async function LoadPublishTargetsFile(filePath: string): Promise<PublishTarget[]> {
  const parsed = await readJsonFile(filePath, 'publish targets file');
  const rawList = Array.isArray(parsed)
    ? parsed
    : isPlainObject(parsed) && Array.isArray(parsed.Targets)
      ? parsed.Targets
      : undefined;
  if (!rawList) {
    throw new Error(
      `Invalid publish targets file '${filePath}': expected a JSON array or { Targets: [...] }.`,
    );
  }
  return rawList.map((entry, idx) => {
    if (
      !isPlainObject(entry) ||
      typeof entry.AppSlug !== 'string' ||
      typeof entry.GitSha !== 'string' ||
      typeof entry.Version !== 'string'
    ) {
      throw new Error(
        `Invalid publish targets file '${filePath}': entry [${idx}] must have string AppSlug, GitSha, and Version.`,
      );
    }
    return {
      AppSlug: entry.AppSlug.trim(),
      GitSha: entry.GitSha.trim(),
      Version: entry.Version.trim(),
    };
  });
}
