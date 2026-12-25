/**
 * @fileoverview Automatic `mj-app.json` dependency DAG discovery for cloned OpenApp / BizApp repos.
 * Reads `mj-app.json` where `dependencies` is an object map (`Record<string, { version?, repository? }>`),
 * tolerating omitted `dependencies` for Level 1 apps (such as `mj-bizapps-common` and `mj-bizapps-sonar`),
 * and computes exact topological levels (Level 0 = `core-mj`, Level 1 = zero-BizApp-dep apps, Level 2..N = downstream).
 */

import { existsSync } from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { DEFAULT_ESTATE_DAG, ESTATE_CERT_SCHEMA_VERSION, GroupEstateLayersIntoLevels } from './planner.js';
import type { EstateDagConfig, EstateDialect, EstateLayerConfig } from './types.js';

/** Raw subset of an OpenApp repository's committed `mj-app.json` manifest. */
export interface OpenAppDependencyEntry {
  version?: string; // case-violation-ok-legacy-back-compat: mirrors mj-app.json key on disk
  repository?: string; // case-violation-ok-legacy-back-compat: mirrors mj-app.json key on disk
}

/** Optional `certification` block parsed from an OpenApp's `mj-app.json`. */
export interface OpenAppCertificationConfig {
  /** Integration test suites executed for this OpenApp layer. */
  SuiteNames?: string[];
  /** Explicit non-empty justification allowing empty or omitted `suiteNames`. */
  SuiteWaiverReason?: string;
  /** Optional world-seeding script path (resolved relative to repo root). */
  WorldSeedScript?: string;
  /** Optional `world-manifest.json` path (resolved relative to repo root). */
  WorldManifestPath?: string;
  /** Optional benchmark suite name executed via `mj test benchmark --suite`. */
  BenchmarkSuiteName?: string;
  /** Optional UI regression suite name executed via `mj test regression up --suite`. */
  RegressionSuiteName?: string;
  /** Optional prior edge release tag for per-repo change detection. */
  LastEdgeTag?: string;
  /** Optional isolated database name (`DB_DATABASE`) enabling concurrent same-level DB execution. */
  DbDatabase?: string;
  /** Optional relative or absolute primary metadata directory (resolved against repo root). */
  MetadataDir?: string;
  /** Optional additional test metadata directories (resolved against repo root). */
  TestMetadataDirs?: string[];
  /** Optional migration directory (resolved against repo root). */
  MigrationsDir?: string;
  /** Optional per-dialect migration directory overrides (resolved against repo root). */
  MigrationsDirByDialect?: Partial<Record<EstateDialect, string>>;
  /** Optional OpenApp install source passed to `mj app install`. */
  AppInstallSource?: string;
  /** Optional per-step timeout override in milliseconds. */
  StepTimeoutMs?: number;
  /** Optional per-step kill grace override in milliseconds. */
  KillGraceMs?: number;
  /** Optional AI configuration identifiers certified for this OpenApp layer. */
  AiConfigurations?: string[];
}

/** Raw subset of `mj-app.json` parsed by {@link DiscoverOpenAppDagFromRepos}. */
export interface DiscoveredOpenAppManifest {
  /** Unique OpenApp slug declared in `mj-app.json` (`name`). */
  AppSlug: string;
  /** Optional package version declared in `mj-app.json` (`version`). */
  PackageVersion?: string;
  /** Repository URL or slug (optional). */
  Repo?: string;
  /** Target database schema declared in `mj-app.json` (`schema.name`). */
  SchemaName?: string;
  /** Upstream OpenApp slugs parsed from `Object.keys(manifest.dependencies ?? {})`. */
  Dependencies: string[];
  /** Standard `mj-app.json` migration directory (`migrations.directory`), used when `certification.migrationsDir` is omitted. */
  MigrationsDir?: string;
  /** Absolute directory path of the cloned repository. */
  RepoDir?: string;
  /** Optional certification configuration declared inside `mj-app.json`. */
  Certification?: OpenAppCertificationConfig;
}

/** Options controlling {@link DiscoverOpenAppDagFromRepos}. */
export interface DiscoverOpenAppDagOptions {
  /** Parent directory containing cloned BizApp repositories (each child with `mj-app.json` is discovered). */
  ReposDir?: string;
  /** Explicit cloned BizApp repository directories (overrides scanning `ReposDir`). */
  RepoPaths?: readonly string[];
  /** Optional override for the Level 0 `core-mj` layer configuration. */
  CoreMjLayer?: EstateLayerConfig;
  /** Optional per-app overrides merged into discovered {@link EstateLayerConfig} entries. */
  LayerOverrides?: Readonly<Record<string, Partial<EstateLayerConfig>>>;
  /** Optional default per-step timeout forwarded onto the emitted DAG config. */
  DefaultStepTimeoutMs?: number;
  /** Optional default kill/teardown grace period forwarded onto the emitted DAG config. */
  DefaultKillGraceMs?: number;
  /** Optional warning callback invoked when scanning skips a broken symlink or invalid entry. */
  OnWarning?: (message: string) => void;
}

const APP_MANIFEST_FILENAME = 'mj-app.json';
const CORE_MJ_SLUG = 'core-mj';

const ALLOWED_LAYER_OVERRIDE_KEYS: ReadonlySet<string> = new Set([
  'Repo',
  'RepoDir',
  'DbDatabase',
  'MetadataDir',
  'TestMetadataDirs',
  'AppInstallSource',
  'SchemaName',
  'MigrationsDir',
  'MigrationsDirByDialect',
  'HostBacked',
  'LastEdgeTag',
  'CurrentSha',
  'HasNewCommitsSincePriorEdge',
  'SuiteNames',
  'SuiteWaiverReason',
  'WorldSeedScript',
  'WorldManifestPath',
  'BenchmarkSuiteName',
  'RegressionSuiteName',
  'StepTimeoutMs',
  'KillGraceMs',
  'PackageVersion',
  'AiConfigurations',
]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseOptionalNonEmptyString(
  obj: Record<string, unknown>,
  key: string,
  sourcePath: string,
  sectionLabel = 'OpenApp manifest',
  fieldPrefix = 'certification.',
): string | undefined {
  const value = obj[key];
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`Invalid ${sectionLabel} '${sourcePath}': '${fieldPrefix}${key}' must be a non-empty string`);
  }
  return value.trim();
}

function parseOptionalPositiveNumber(
  obj: Record<string, unknown>,
  key: string,
  sourcePath: string,
  sectionLabel = 'OpenApp manifest',
  fieldPrefix = 'certification.',
): number | undefined {
  const value = obj[key];
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new Error(`Invalid ${sectionLabel} '${sourcePath}': '${fieldPrefix}${key}' must be a positive number`);
  }
  return value;
}

function parseOptionalBoolean(
  obj: Record<string, unknown>,
  key: string,
  sourcePath: string,
  sectionLabel: string,
  fieldPrefix = '',
): boolean | undefined {
  const value = obj[key];
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== 'boolean') {
    throw new Error(`Invalid ${sectionLabel} '${sourcePath}': '${fieldPrefix}${key}' must be a boolean`);
  }
  return value;
}

function parseOptionalStringArray(
  obj: Record<string, unknown>,
  key: string,
  sourcePath: string,
  sectionLabel = 'OpenApp manifest',
  fieldPrefix = 'certification.',
): string[] | undefined {
  const value = obj[key];
  if (value === undefined || value === null) {
    return undefined;
  }
  if (
    !Array.isArray(value) ||
    !value.every((entry): entry is string => typeof entry === 'string' && entry.trim().length > 0)
  ) {
    throw new Error(
      `Invalid ${sectionLabel} '${sourcePath}': '${fieldPrefix}${key}' must be an array of non-empty strings`,
    );
  }
  return value.map((entry) => entry.trim());
}

function parseOptionalMigrationsDirByDialect(
  obj: Record<string, unknown>,
  key: string,
  sourcePath: string,
  sectionLabel = 'OpenApp manifest',
  fieldPrefix = 'certification.',
): Partial<Record<EstateDialect, string>> | undefined {
  const value = obj[key];
  if (value === undefined || value === null) {
    return undefined;
  }
  if (!isPlainObject(value)) {
    throw new Error(
      `Invalid ${sectionLabel} '${sourcePath}': '${fieldPrefix}${key}' must be a JSON object mapping dialect to directory`,
    );
  }
  const result: Partial<Record<EstateDialect, string>> = {};
  for (const [dialectKey, dirValue] of Object.entries(value)) {
    if (dialectKey !== 'mssql' && dialectKey !== 'postgres') {
      throw new Error(
        `Invalid ${sectionLabel} '${sourcePath}': unknown dialect '${dialectKey}' in '${fieldPrefix}${key}' (expected mssql or postgres)`,
      );
    }
    if (typeof dirValue !== 'string' || dirValue.trim().length === 0) {
      throw new Error(
        `Invalid ${sectionLabel} '${sourcePath}': '${fieldPrefix}${key}.${dialectKey}' must be a non-empty string`,
      );
    }
    result[dialectKey] = dirValue.trim();
  }
  return Object.keys(result).length > 0 ? result : undefined;
}

function parseCertificationBlock(
  raw: unknown,
  sourcePath: string,
): OpenAppCertificationConfig | undefined {
  if (raw === undefined || raw === null) {
    return undefined;
  }
  if (!isPlainObject(raw)) {
    throw new Error(`Invalid OpenApp manifest '${sourcePath}': 'certification' must be a JSON object`);
  }
  const suiteNames = parseOptionalStringArray(raw, 'suiteNames', sourcePath);
  const suiteWaiverReason = parseOptionalNonEmptyString(raw, 'suiteWaiverReason', sourcePath);
  if (suiteNames !== undefined && suiteNames.length === 0 && !suiteWaiverReason) {
    throw new Error(
      `Invalid OpenApp manifest '${sourcePath}': 'certification.suiteNames' is empty without a non-empty 'certification.suiteWaiverReason'`,
    );
  }
  const worldSeedScript = parseOptionalNonEmptyString(raw, 'worldSeedScript', sourcePath);
  const worldManifestPath = parseOptionalNonEmptyString(raw, 'worldManifestPath', sourcePath);
  const benchmarkSuiteName = parseOptionalNonEmptyString(raw, 'benchmarkSuiteName', sourcePath);
  const regressionSuiteName = parseOptionalNonEmptyString(raw, 'regressionSuiteName', sourcePath);
  const lastEdgeTag = parseOptionalNonEmptyString(raw, 'lastEdgeTag', sourcePath);
  const dbDatabase = parseOptionalNonEmptyString(raw, 'dbDatabase', sourcePath);
  const metadataDir = parseOptionalNonEmptyString(raw, 'metadataDir', sourcePath);
  const testMetadataDirs = parseOptionalStringArray(raw, 'testMetadataDirs', sourcePath);
  const migrationsDir = parseOptionalNonEmptyString(raw, 'migrationsDir', sourcePath);
  const migrationsDirByDialect = parseOptionalMigrationsDirByDialect(raw, 'migrationsDirByDialect', sourcePath);
  const appInstallSource = parseOptionalNonEmptyString(raw, 'appInstallSource', sourcePath);
  const stepTimeoutMs = parseOptionalPositiveNumber(raw, 'stepTimeoutMs', sourcePath);
  const killGraceMs = parseOptionalPositiveNumber(raw, 'killGraceMs', sourcePath);
  const aiConfigurations = parseOptionalStringArray(raw, 'aiConfigurations', sourcePath);
  return {
    ...(suiteNames ? { SuiteNames: suiteNames } : {}),
    ...(suiteWaiverReason ? { SuiteWaiverReason: suiteWaiverReason } : {}),
    ...(worldSeedScript ? { WorldSeedScript: worldSeedScript } : {}),
    ...(worldManifestPath ? { WorldManifestPath: worldManifestPath } : {}),
    ...(benchmarkSuiteName ? { BenchmarkSuiteName: benchmarkSuiteName } : {}),
    ...(regressionSuiteName ? { RegressionSuiteName: regressionSuiteName } : {}),
    ...(lastEdgeTag ? { LastEdgeTag: lastEdgeTag } : {}),
    ...(dbDatabase ? { DbDatabase: dbDatabase } : {}),
    ...(metadataDir ? { MetadataDir: metadataDir } : {}),
    ...(testMetadataDirs ? { TestMetadataDirs: testMetadataDirs } : {}),
    ...(migrationsDir ? { MigrationsDir: migrationsDir } : {}),
    ...(migrationsDirByDialect ? { MigrationsDirByDialect: migrationsDirByDialect } : {}),
    ...(appInstallSource ? { AppInstallSource: appInstallSource } : {}),
    ...(stepTimeoutMs !== undefined ? { StepTimeoutMs: stepTimeoutMs } : {}),
    ...(killGraceMs !== undefined ? { KillGraceMs: killGraceMs } : {}),
    ...(aiConfigurations ? { AiConfigurations: aiConfigurations } : {}),
  };
}

function parseLayerOverrideEntry(
  raw: Record<string, unknown>,
  slug: string,
  sourcePath: string,
): Partial<EstateLayerConfig> {
  const sectionLabel = 'layer overrides file';
  const fieldPrefix = `${slug}.`;
  for (const key of Object.keys(raw)) {
    if (!ALLOWED_LAYER_OVERRIDE_KEYS.has(key)) {
      throw new Error(
        `Invalid ${sectionLabel} '${sourcePath}': unknown key '${key}' in entry for '${slug}'`,
      );
    }
  }
  const repo = parseOptionalNonEmptyString(raw, 'Repo', sourcePath, sectionLabel, fieldPrefix);
  const repoDir = parseOptionalNonEmptyString(raw, 'RepoDir', sourcePath, sectionLabel, fieldPrefix);
  const dbDatabase = parseOptionalNonEmptyString(raw, 'DbDatabase', sourcePath, sectionLabel, fieldPrefix);
  const metadataDir = parseOptionalNonEmptyString(raw, 'MetadataDir', sourcePath, sectionLabel, fieldPrefix);
  const testMetadataDirs = parseOptionalStringArray(raw, 'TestMetadataDirs', sourcePath, sectionLabel, fieldPrefix);
  const appInstallSource = parseOptionalNonEmptyString(raw, 'AppInstallSource', sourcePath, sectionLabel, fieldPrefix);
  const schemaName = parseOptionalNonEmptyString(raw, 'SchemaName', sourcePath, sectionLabel, fieldPrefix);
  const migrationsDir = parseOptionalNonEmptyString(raw, 'MigrationsDir', sourcePath, sectionLabel, fieldPrefix);
  const migrationsDirByDialect = parseOptionalMigrationsDirByDialect(
    raw,
    'MigrationsDirByDialect',
    sourcePath,
    sectionLabel,
    fieldPrefix,
  );
  const hostBacked = parseOptionalBoolean(raw, 'HostBacked', sourcePath, sectionLabel, fieldPrefix);
  const lastEdgeTag = parseOptionalNonEmptyString(raw, 'LastEdgeTag', sourcePath, sectionLabel, fieldPrefix);
  const currentSha = parseOptionalNonEmptyString(raw, 'CurrentSha', sourcePath, sectionLabel, fieldPrefix);
  const hasNewCommits = parseOptionalBoolean(raw, 'HasNewCommitsSincePriorEdge', sourcePath, sectionLabel, fieldPrefix);
  const suiteNames = parseOptionalStringArray(raw, 'SuiteNames', sourcePath, sectionLabel, fieldPrefix);
  const suiteWaiverReason = parseOptionalNonEmptyString(raw, 'SuiteWaiverReason', sourcePath, sectionLabel, fieldPrefix);
  const worldSeedScript = parseOptionalNonEmptyString(raw, 'WorldSeedScript', sourcePath, sectionLabel, fieldPrefix);
  const worldManifestPath = parseOptionalNonEmptyString(raw, 'WorldManifestPath', sourcePath, sectionLabel, fieldPrefix);
  const benchmarkSuiteName = parseOptionalNonEmptyString(raw, 'BenchmarkSuiteName', sourcePath, sectionLabel, fieldPrefix);
  const regressionSuiteName = parseOptionalNonEmptyString(raw, 'RegressionSuiteName', sourcePath, sectionLabel, fieldPrefix);
  const stepTimeoutMs = parseOptionalPositiveNumber(raw, 'StepTimeoutMs', sourcePath, sectionLabel, fieldPrefix);
  const killGraceMs = parseOptionalPositiveNumber(raw, 'KillGraceMs', sourcePath, sectionLabel, fieldPrefix);
  const packageVersion = parseOptionalNonEmptyString(raw, 'PackageVersion', sourcePath, sectionLabel, fieldPrefix);
  const aiConfigurations = parseOptionalStringArray(raw, 'AiConfigurations', sourcePath, sectionLabel, fieldPrefix);
  return {
    ...(repo !== undefined ? { Repo: repo } : {}),
    ...(repoDir !== undefined ? { RepoDir: repoDir } : {}),
    ...(dbDatabase !== undefined ? { DbDatabase: dbDatabase } : {}),
    ...(metadataDir !== undefined ? { MetadataDir: metadataDir } : {}),
    ...(testMetadataDirs !== undefined ? { TestMetadataDirs: testMetadataDirs } : {}),
    ...(appInstallSource !== undefined ? { AppInstallSource: appInstallSource } : {}),
    ...(schemaName !== undefined ? { SchemaName: schemaName } : {}),
    ...(migrationsDir !== undefined ? { MigrationsDir: migrationsDir } : {}),
    ...(migrationsDirByDialect !== undefined ? { MigrationsDirByDialect: migrationsDirByDialect } : {}),
    ...(hostBacked !== undefined ? { HostBacked: hostBacked } : {}),
    ...(lastEdgeTag !== undefined ? { LastEdgeTag: lastEdgeTag } : {}),
    ...(currentSha !== undefined ? { CurrentSha: currentSha } : {}),
    ...(hasNewCommits !== undefined ? { HasNewCommitsSincePriorEdge: hasNewCommits } : {}),
    ...(suiteNames !== undefined ? { SuiteNames: suiteNames } : {}),
    ...(suiteWaiverReason !== undefined ? { SuiteWaiverReason: suiteWaiverReason } : {}),
    ...(worldSeedScript !== undefined ? { WorldSeedScript: worldSeedScript } : {}),
    ...(worldManifestPath !== undefined ? { WorldManifestPath: worldManifestPath } : {}),
    ...(benchmarkSuiteName !== undefined ? { BenchmarkSuiteName: benchmarkSuiteName } : {}),
    ...(regressionSuiteName !== undefined ? { RegressionSuiteName: regressionSuiteName } : {}),
    ...(stepTimeoutMs !== undefined ? { StepTimeoutMs: stepTimeoutMs } : {}),
    ...(killGraceMs !== undefined ? { KillGraceMs: killGraceMs } : {}),
    ...(packageVersion !== undefined ? { PackageVersion: packageVersion } : {}),
    ...(aiConfigurations !== undefined ? { AiConfigurations: aiConfigurations } : {}),
  };
}

function resolveMigrationsDirByDialectFromRepo(
  rawMap: Partial<Record<EstateDialect, string>> | undefined,
  repoDir: string | undefined,
): Partial<Record<EstateDialect, string>> | undefined {
  if (!rawMap) {
    return undefined;
  }
  const resolved: Partial<Record<EstateDialect, string>> = {};
  if (rawMap.mssql !== undefined) {
    resolved.mssql = resolvePathFromRepo(rawMap.mssql, repoDir) ?? rawMap.mssql;
  }
  if (rawMap.postgres !== undefined) {
    resolved.postgres = resolvePathFromRepo(rawMap.postgres, repoDir) ?? rawMap.postgres;
  }
  return Object.keys(resolved).length > 0 ? resolved : undefined;
}

function mergeLayerWithOverride(
  baseLayer: EstateLayerConfig,
  override: Partial<EstateLayerConfig> | undefined,
): EstateLayerConfig {
  if (!override) {
    return baseLayer;
  }
  const effectiveRepoDir = override.RepoDir !== undefined
    ? (path.isAbsolute(override.RepoDir)
        ? override.RepoDir
        : path.resolve(baseLayer.RepoDir ?? process.cwd(), override.RepoDir))
    : baseLayer.RepoDir;
  const resolvedOverrideSeed = override.WorldSeedScript !== undefined
    ? resolvePathFromRepo(override.WorldSeedScript, effectiveRepoDir)
    : undefined;
  const resolvedOverrideManifest = override.WorldManifestPath !== undefined
    ? resolvePathFromRepo(override.WorldManifestPath, effectiveRepoDir)
    : undefined;
  const resolvedOverrideMetadataDir = override.MetadataDir !== undefined
    ? resolvePathFromRepo(override.MetadataDir, effectiveRepoDir)
    : undefined;
  const resolvedOverrideTestMetadataDirs = override.TestMetadataDirs !== undefined
    ? resolvePathsFromRepo(override.TestMetadataDirs, effectiveRepoDir)
    : undefined;
  const resolvedOverrideMigrationsDir = override.MigrationsDir !== undefined
    ? resolvePathFromRepo(override.MigrationsDir, effectiveRepoDir)
    : undefined;
  const resolvedOverrideMigrationsDirByDialect = override.MigrationsDirByDialect !== undefined
    ? resolveMigrationsDirByDialectFromRepo(override.MigrationsDirByDialect, effectiveRepoDir)
    : undefined;
  return {
    ...baseLayer,
    ...override,
    AppSlug: baseLayer.AppSlug,
    ...(effectiveRepoDir !== undefined ? { RepoDir: effectiveRepoDir } : {}),
    ...(resolvedOverrideSeed !== undefined ? { WorldSeedScript: resolvedOverrideSeed } : {}),
    ...(resolvedOverrideManifest !== undefined ? { WorldManifestPath: resolvedOverrideManifest } : {}),
    ...(resolvedOverrideMetadataDir !== undefined ? { MetadataDir: resolvedOverrideMetadataDir } : {}),
    ...(resolvedOverrideTestMetadataDirs !== undefined ? { TestMetadataDirs: resolvedOverrideTestMetadataDirs } : {}),
    ...(resolvedOverrideMigrationsDir !== undefined ? { MigrationsDir: resolvedOverrideMigrationsDir } : {}),
    ...(resolvedOverrideMigrationsDirByDialect !== undefined
      ? {
          MigrationsDirByDialect: {
            ...baseLayer.MigrationsDirByDialect,
            ...resolvedOverrideMigrationsDirByDialect,
          },
        }
      : {}),
  };
}

function assertOverrideSlugsExist(
  knownSlugs: ReadonlySet<string>,
  overrides: Readonly<Record<string, Partial<EstateLayerConfig>>> | undefined,
): void {
  if (!overrides) {
    return;
  }
  for (const slug of Object.keys(overrides)) {
    if (!knownSlugs.has(slug)) {
      throw new Error(`Unknown AppSlug '${slug}' in layer overrides (not present in estate DAG)`);
    }
  }
}

/**
 * Applies validated per-app overrides to an {@link EstateDagConfig}, rejecting any
 * override targeting an `AppSlug` not present in the DAG and resolving relative
 * `RepoDir`, `WorldSeedScript`, and `WorldManifestPath` against each layer's `RepoDir`.
 */
export function ApplyEstateLayerOverrides(
  dag: EstateDagConfig,
  overrides: Readonly<Record<string, Partial<EstateLayerConfig>>>,
): EstateDagConfig {
  const knownSlugs = new Set(dag.Layers.map((layer) => layer.AppSlug));
  assertOverrideSlugsExist(knownSlugs, overrides);
  return {
    ...dag,
    Layers: dag.Layers.map((layer) => mergeLayerWithOverride(layer, overrides[layer.AppSlug])),
  };
}

function resolvePathFromRepo(rawPath: string | undefined, repoDir: string | undefined): string | undefined {
  if (!rawPath) {
    return undefined;
  }
  if (repoDir && !path.isAbsolute(rawPath)) {
    return path.resolve(repoDir, rawPath);
  }
  return rawPath;
}

function resolvePathsFromRepo(
  rawPaths: readonly string[] | undefined,
  repoDir: string | undefined,
): string[] | undefined {
  if (!rawPaths) {
    return undefined;
  }
  return rawPaths.map((rawPath) => resolvePathFromRepo(rawPath, repoDir) ?? rawPath);
}

/**
 * Parses raw `mj-app.json` JSON text into a {@link DiscoveredOpenAppManifest}.
 * Strictly expects `dependencies` (when present) to be an object map — never an array —
 * matching MemberJunction's live `mj-app.json` contract.
 */
export function ParseOpenAppManifestJson(
  rawJson: string,
  sourcePath: string,
  repoDir?: string,
): DiscoveredOpenAppManifest {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`Failed to parse OpenApp manifest '${sourcePath}': ${detail}`);
  }
  if (!isPlainObject(parsed)) {
    throw new Error(`Invalid OpenApp manifest '${sourcePath}': expected a JSON object`);
  }
  if (typeof parsed.name !== 'string' || parsed.name.trim().length === 0) {
    throw new Error(`Invalid OpenApp manifest '${sourcePath}': 'name' must be a non-empty string`);
  }
  const depsRaw = parsed.dependencies;
  let dependencies: string[] = [];
  if (depsRaw !== undefined && depsRaw !== null) {
    if (!isPlainObject(depsRaw)) {
      throw new Error(
        `Invalid OpenApp manifest '${sourcePath}': 'dependencies' must be an object map (not an array or primitive)`,
      );
    }
    dependencies = Object.keys(depsRaw)
      .map((dep) => dep.trim())
      .filter((dep) => dep.length > 0 && dep !== CORE_MJ_SLUG)
      .sort();
  }
  const packageVersion =
    typeof parsed.version === 'string' && parsed.version.trim().length > 0
      ? parsed.version.trim()
      : undefined;
  const repo = typeof parsed.repository === 'string' && parsed.repository.trim().length > 0
    ? parsed.repository.trim()
    : undefined;
  const schemaName = isPlainObject(parsed.schema) && typeof parsed.schema.name === 'string' && parsed.schema.name.trim().length > 0
    ? parsed.schema.name.trim()
    : undefined;
  const resolvedRepoDir = repoDir ? path.resolve(repoDir) : undefined;
  let manifestMigrationsDir: string | undefined;
  if (isPlainObject(parsed.migrations)) {
    const explicitDir = parseOptionalNonEmptyString(
      parsed.migrations,
      'directory',
      sourcePath,
      'OpenApp manifest',
      'migrations.',
    );
    if (explicitDir) {
      manifestMigrationsDir = explicitDir;
    } else if (resolvedRepoDir && existsSync(path.join(resolvedRepoDir, 'migrations'))) {
      manifestMigrationsDir = 'migrations';
    }
  }
  const certification = parseCertificationBlock(parsed.certification, sourcePath);

  return {
    AppSlug: parsed.name.trim(),
    ...(packageVersion ? { PackageVersion: packageVersion } : {}),
    Repo: repo,
    ...(schemaName ? { SchemaName: schemaName } : {}),
    ...(manifestMigrationsDir ? { MigrationsDir: manifestMigrationsDir } : {}),
    Dependencies: dependencies,
    RepoDir: resolvedRepoDir,
    ...(certification ? { Certification: certification } : {}),
  };
}

/** Loads and validates a per-app {@link EstateLayerConfig} overrides JSON file (`AppSlug -> Partial<EstateLayerConfig>`). */
export async function LoadEstateLayerOverrides(
  filePath: string,
): Promise<Record<string, Partial<EstateLayerConfig>>> {
  const raw = await readFile(filePath, 'utf8');
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`Failed to parse layer overrides file '${filePath}': ${detail}`);
  }
  if (!isPlainObject(parsed)) {
    throw new Error(`Invalid layer overrides file '${filePath}': expected a JSON object mapping AppSlug to layer overrides`);
  }
  const overrides: Record<string, Partial<EstateLayerConfig>> = {};
  for (const [slug, entry] of Object.entries(parsed)) {
    if (slug.trim().length === 0) {
      throw new Error(`Invalid layer overrides file '${filePath}': AppSlug key must be a non-empty string`);
    }
    if (!isPlainObject(entry)) {
      throw new Error(`Invalid layer overrides file '${filePath}': entry for '${slug}' must be a JSON object`);
    }
    overrides[slug] = parseLayerOverrideEntry(entry, slug, filePath);
  }
  return overrides;
}

/**
 * Builds a level-annotated {@link EstateDagConfig} from parsed OpenApp manifests,
 * anchoring `core-mj` at Level 0 and assigning every zero-BizApp-dep app to Level 1.
 * Rejects duplicate app slugs, unknown override slugs, unknown dependencies, and cycles.
 */
export function BuildOpenAppDagFromManifests(
  manifests: readonly DiscoveredOpenAppManifest[],
  options: Omit<DiscoverOpenAppDagOptions, 'ReposDir' | 'RepoPaths'> = {},
): EstateDagConfig {
  const coreOverride = options.LayerOverrides?.[CORE_MJ_SLUG];
  const baseCore = options.CoreMjLayer ?? DEFAULT_ESTATE_DAG.Layers[0];
  const coreLayer: EstateLayerConfig = {
    ...mergeLayerWithOverride(baseCore, coreOverride),
    AppSlug: CORE_MJ_SLUG,
    Layer: 0,
    DependsOn: [],
  };

  const seen = new Set<string>([CORE_MJ_SLUG]);
  const preliminary: EstateLayerConfig[] = [coreLayer];

  for (const manifest of manifests) {
    if (seen.has(manifest.AppSlug)) {
      throw new Error(`Duplicate OpenApp slug '${manifest.AppSlug}' encountered during DAG discovery`);
    }
    seen.add(manifest.AppSlug);
    const override = options.LayerOverrides?.[manifest.AppSlug];
    const deps = manifest.Dependencies.length > 0
      ? [...new Set(manifest.Dependencies.filter((d) => d !== CORE_MJ_SLUG))].sort()
      : [CORE_MJ_SLUG];
    const worldManifestCandidate = manifest.RepoDir
      ? path.join(manifest.RepoDir, 'world-manifest.json')
      : undefined;
    const defaultWorldManifestPath =
      worldManifestCandidate && existsSync(worldManifestCandidate) ? worldManifestCandidate : undefined;
    const cert = manifest.Certification;
    const resolvedWorldManifest =
      resolvePathFromRepo(cert?.WorldManifestPath, manifest.RepoDir) ?? defaultWorldManifestPath;
    const resolvedSeedScript = resolvePathFromRepo(cert?.WorldSeedScript, manifest.RepoDir);
    const resolvedMetadataDir = resolvePathFromRepo(cert?.MetadataDir, manifest.RepoDir);
    const resolvedTestMetadataDirs = resolvePathsFromRepo(cert?.TestMetadataDirs, manifest.RepoDir);
    const resolvedMigrationsDir = resolvePathFromRepo(
      cert?.MigrationsDir ?? manifest.MigrationsDir,
      manifest.RepoDir,
    );
    const resolvedMigrationsDirByDialect = resolveMigrationsDirByDialectFromRepo(
      cert?.MigrationsDirByDialect,
      manifest.RepoDir,
    );
    const baseLayer: EstateLayerConfig = {
      AppSlug: manifest.AppSlug,
      Layer: 1,
      DependsOn: deps,
      ...(manifest.Repo ? { Repo: manifest.Repo } : {}),
      ...(manifest.PackageVersion ? { PackageVersion: manifest.PackageVersion } : {}),
      ...(manifest.SchemaName ? { SchemaName: manifest.SchemaName } : {}),
      ...(cert?.AiConfigurations ? { AiConfigurations: [...cert.AiConfigurations] } : {}),
      ...(manifest.RepoDir ? { RepoDir: path.resolve(manifest.RepoDir) } : {}),
      ...(cert?.SuiteNames ? { SuiteNames: [...cert.SuiteNames] } : {}),
      ...(cert?.SuiteWaiverReason ? { SuiteWaiverReason: cert.SuiteWaiverReason } : {}),
      ...(resolvedSeedScript ? { WorldSeedScript: resolvedSeedScript } : {}),
      ...(resolvedMetadataDir ? { MetadataDir: resolvedMetadataDir } : {}),
      ...(resolvedTestMetadataDirs ? { TestMetadataDirs: resolvedTestMetadataDirs } : {}),
      ...(resolvedMigrationsDir ? { MigrationsDir: resolvedMigrationsDir } : {}),
      ...(resolvedMigrationsDirByDialect ? { MigrationsDirByDialect: resolvedMigrationsDirByDialect } : {}),
      ...(cert?.AppInstallSource ? { AppInstallSource: cert.AppInstallSource } : {}),
      ...(cert?.BenchmarkSuiteName ? { BenchmarkSuiteName: cert.BenchmarkSuiteName } : {}),
      ...(cert?.RegressionSuiteName ? { RegressionSuiteName: cert.RegressionSuiteName } : {}),
      ...(cert?.LastEdgeTag ? { LastEdgeTag: cert.LastEdgeTag } : {}),
      ...(cert?.DbDatabase ? { DbDatabase: cert.DbDatabase } : {}),
      ...(cert?.StepTimeoutMs !== undefined ? { StepTimeoutMs: cert.StepTimeoutMs } : {}),
      ...(cert?.KillGraceMs !== undefined ? { KillGraceMs: cert.KillGraceMs } : {}),
      ...(resolvedWorldManifest ? { WorldManifestPath: resolvedWorldManifest } : {}),
    };

    const merged = mergeLayerWithOverride(baseLayer, override);
    if (merged.SuiteWaiverReason !== undefined && merged.SuiteWaiverReason.trim().length === 0) {
      throw new Error(
        `Invalid OpenApp layer '${merged.AppSlug}': 'SuiteWaiverReason' must be a non-empty string`,
      );
    }
    if (
      merged.SuiteNames !== undefined &&
      merged.SuiteNames.length === 0 &&
      !merged.SuiteWaiverReason?.trim()
    ) {
      throw new Error(
        `Invalid OpenApp layer '${merged.AppSlug}': 'SuiteNames' is empty without a non-empty 'SuiteWaiverReason'`,
      );
    }
    preliminary.push(merged);
  }

  assertOverrideSlugsExist(seen, options.LayerOverrides);

  // Validate dependencies & compute true topological levels via Kahn wave BFS
  const levels = GroupEstateLayersIntoLevels(preliminary);
  const leveledLayers: EstateLayerConfig[] = [];
  for (let levelIndex = 0; levelIndex < levels.length; levelIndex += 1) {
    for (const layer of levels[levelIndex]) {
      leveledLayers.push({
        ...layer,
        Layer: levelIndex,
        DependsOn: [...layer.DependsOn],
      });
    }
  }

  return {
    SchemaVersion: ESTATE_CERT_SCHEMA_VERSION,
    Layers: leveledLayers,
    ...(options.DefaultStepTimeoutMs !== undefined ? { DefaultStepTimeoutMs: options.DefaultStepTimeoutMs } : {}),
    ...(options.DefaultKillGraceMs !== undefined ? { DefaultKillGraceMs: options.DefaultKillGraceMs } : {}),
  };
}

interface ResolvedRepoCandidates {
  Candidates: { Dir: string; Name: string; Explicit: boolean }[];
  SkippedDirectories: string[];
}

async function resolveRepoDirectories(options: DiscoverOpenAppDagOptions): Promise<ResolvedRepoCandidates> {
  if (options.RepoPaths) {
    return {
      Candidates: options.RepoPaths.map((dir) => {
        const resolved = path.resolve(dir);
        return { Dir: resolved, Name: path.basename(resolved), Explicit: true };
      }),
      SkippedDirectories: [],
    };
  }
  if (!options.ReposDir) {
    throw new Error('DiscoverOpenAppDagFromRepos requires either ReposDir or RepoPaths');
  }
  const root = path.resolve(options.ReposDir);
  const entries = (await readdir(root, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name));
  const candidates: { Dir: string; Name: string; Explicit: boolean }[] = [];
  const skippedDirectories: string[] = [];

  for (const entry of entries) {
    const fullPath = path.join(root, entry.name);
    if (entry.isDirectory()) {
      candidates.push({ Dir: fullPath, Name: entry.name, Explicit: false });
      continue;
    }
    if (entry.isSymbolicLink()) {
      try {
        const targetStat = await stat(fullPath);
        if (targetStat.isDirectory()) {
          candidates.push({ Dir: fullPath, Name: entry.name, Explicit: false });
        } else {
          skippedDirectories.push(`${entry.name} (symlink target is not a directory)`);
        }
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        const reason = code ?? (error instanceof Error ? error.message : String(error));
        const msg = `Skipping broken symlink '${fullPath}' during DAG discovery: ${reason}`;
        if (options.OnWarning) {
          options.OnWarning(msg);
        } else {
          console.warn(msg);
        }
        skippedDirectories.push(`${entry.name} (broken symlink: ${reason})`);
      }
    }
  }

  return { Candidates: candidates, SkippedDirectories: skippedDirectories };
}

/**
 * Discovers cloned OpenApp / BizApp repositories on disk, parses each repo's `mj-app.json`
 * (`Object.keys(manifest.dependencies ?? {})`), and returns a validated, topologically leveled
 * {@link EstateDagConfig} with `core-mj` at Level 0.
 */
export async function DiscoverOpenAppDagFromRepos(
  options: DiscoverOpenAppDagOptions,
): Promise<EstateDagConfig> {
  const { Candidates: candidates, SkippedDirectories: skippedDirectories } = await resolveRepoDirectories(options);
  const manifests: DiscoveredOpenAppManifest[] = [];

  for (const candidate of candidates) {
    const manifestPath = path.join(candidate.Dir, APP_MANIFEST_FILENAME);
    if (!existsSync(manifestPath)) {
      if (candidate.Explicit) {
        throw new Error(`Explicit repo directory '${candidate.Dir}' is missing '${APP_MANIFEST_FILENAME}'`);
      }
      skippedDirectories.push(`${candidate.Name} (missing ${APP_MANIFEST_FILENAME})`);
      continue;
    }
    const rawJson = await readFile(manifestPath, 'utf8');
    const parsed = ParseOpenAppManifestJson(rawJson, manifestPath, candidate.Dir);
    if (parsed.AppSlug === CORE_MJ_SLUG) {
      skippedDirectories.push(`${candidate.Name} (reserved ${CORE_MJ_SLUG} slug)`);
      continue;
    }
    manifests.push(parsed);
  }

  if (options.ReposDir && manifests.length === 0) {
    const skippedSummary = skippedDirectories.length > 0 ? skippedDirectories.join(', ') : '(none)';
    throw new Error(
      `No '${APP_MANIFEST_FILENAME}' manifests discovered in '${path.resolve(options.ReposDir)}'. ` +
      `Skipped subdirectories: ${skippedSummary}. Refusing to emit a ${CORE_MJ_SLUG}-only DAG.`,
    );
  }

  const dag = BuildOpenAppDagFromManifests(manifests, options);
  return {
    ...dag,
    SkippedDirectories: skippedDirectories,
  };
}
