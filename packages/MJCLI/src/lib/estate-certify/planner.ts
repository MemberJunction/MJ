/**
 * @fileoverview Pure DAG topological sort, changed-vs-unchanged canary planner,
 * dialect/tier config derivation, and deterministic SHA-256 receipt hashing for
 * `mj test estate-certify`.
 */

import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { IsLocalAppLocator, NormalizeAppSource, ParseGitHubUrl } from '@memberjunction/open-app-engine';
import { COMPOSE_FILE } from '../regression/docker-helpers.js';
import type {
  EstateBenchConfig,
  EstateCertPlan,
  EstateCertReceipt,
  EstateDagConfig,
  EstateDialect,
  EstateLayerConfig,
  EstateLayerReceipt,
  EstatePlannedLayer,
  EstatePlannedStep,
  EstateStepKind,
  EstateTier,
} from './types.js';

/** Schema version literal for estate certification plans and receipts. */
export const ESTATE_CERT_SCHEMA_VERSION = 1; // Contract v1 schema literal
/** Benchmark repetition count for Edge tier (`k=2`). */
export const EDGE_BENCH_RUNS = 2; // Locked Edge tier bench sample count
/** Benchmark repetition count for LTS tier (`k=3`). */
export const LTS_BENCH_RUNS = 3; // Locked LTS tier bench sample count

/** Exact 40-character hexadecimal git commit SHA pattern. */
export const FULL_GIT_SHA_PATTERN = /^[0-9a-fA-F]{40}$/;

const VALID_DIALECTS: ReadonlySet<string> = new Set<EstateDialect>(['mssql', 'postgres']);
const VERIFICATION_STEP_KINDS: ReadonlySet<EstateStepKind> = new Set<EstateStepKind>([
  'integration-tests',
  'benchmark',
  'ui-regression',
]);
const SECRET_ENV_KEY_PATTERN = /PASSWORD|SECRET|TOKEN|KEY/i;
const CORE_MJ_APP_SLUG = 'core-mj';
const DEFAULT_METADATA_DIR = 'metadata';
const CODEGEN_PROVISION_ARGS: readonly string[] = ['codegen', '--skipfiles', '--skip-commands', '--no-ai'];

/** Derives a SQL-safe isolated database name for a layer when parallel DB isolation is enabled. */
export function DeriveLayerDbDatabase(appSlug: string, baseDatabase?: string): string {
  const sanitized = appSlug.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  const prefix = baseDatabase && baseDatabase.trim().length > 0
    ? baseDatabase.trim().toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/_+$/g, '')
    : 'mj_cert';
  return `${prefix}_${sanitized || 'layer'}`;
}

/** Default per-step timeout when neither layer nor DAG config specifies one (60 minutes). */
export const DEFAULT_STEP_TIMEOUT_MS = 60 * 60 * 1000; // 60m fallback prevents hung certification steps
/** Default kill/teardown grace period for compose-backed steps (`down -v`) before SIGKILL (90 seconds). */
export const DEFAULT_COMPOSE_KILL_GRACE_MS = 90_000; // 90s compose teardown grace for docker compose down -v before SIGKILL
/** Default max concurrent apps executed within a single topological DAG level. */
export const DEFAULT_ESTATE_CONCURRENCY = 4; // Balanced parallel fan-out default across independent BizApps

/**
 * Built-in baseline DAG containing ONLY suites shipped in core MJ metadata.
 * External OpenApp / BizApp layers (e.g. `bizapps-common`) MUST be supplied via `--dag-config`.
 */
export const DEFAULT_ESTATE_DAG: EstateDagConfig = {
  SchemaVersion: ESTATE_CERT_SCHEMA_VERSION,
  Layers: [
    {
      AppSlug: 'core-mj',
      Layer: 0,
      DependsOn: [],
      Repo: 'MemberJunction/MJ',
      TestMetadataDirs: ['metadata-optional/integration-test'],
      SuiteNames: ['Integration Tests — Deterministic'],
      RegressionSuiteName: 'MJ Explorer Regression Suite',
    },
  ],
};

/** Maps an {@link EstateDialect} CLI value onto MJ's canonical `DB_PLATFORM` env value. */
export function DialectToDbPlatform(dialect: EstateDialect): 'sqlserver' | 'postgresql' {
  return dialect === 'postgres' ? 'postgresql' : 'sqlserver';
}

/** Input parameters for {@link BuildEstateCertPlan}. */
export interface BuildEstateCertPlanInput {
  Ref: string;
  GitSha: string;
  Tier: EstateTier;
  Dialects: EstateDialect[];
  BenchEnabled: boolean;
  Dag: EstateDagConfig;
  /** Optional comma-selected subset of app slugs (upstream deps are always preserved). */
  SelectedApps?: readonly string[];
  /** Optional resolver indicating whether an app has commits since its prior edge tag. */
  HasNewCommitsResolver?: (layer: EstateLayerConfig) => boolean;
  /** Optional deterministic timestamp override (for repeatable tests/receipts). */
  GeneratedAt?: string;
  /** Optional default per-step timeout override in milliseconds. */
  StepTimeoutMs?: number;
  /** Optional max concurrent apps executed per topological level (defaults to 4). */
  Concurrency?: number;
  /** Optional host MJ monorepo/config root used as cwd for `ui-regression` and fallback for `integration-tests`/`benchmark`. */
  HostRoot?: string;
  /** When true, skips per-layer provisioning steps (`migrate`, `sync-push`, `codegen`, `app-install`, `rls-reconcile`). Defaults to `false`. */
  SkipProvision?: boolean;
  /** When true, derives distinct `DB_DATABASE`/`PG_DATABASE` names per layer when `DbDatabase` is unset. */
  IsolateLayerDatabases?: boolean;
  /** Records whether `--layer-overrides` was supplied as an escape hatch. */
  UsedLayerOverrides?: boolean;
  /** AppSlugs overridden via `--layer-overrides`. */
  OverriddenLayers?: readonly string[];
}

/** Walks up from `startDir` looking for the MJ monorepo root (directory containing `docker/regression/docker-compose.test.yml`). */
export function FindMonorepoRoot(startDir: string = process.cwd()): string | undefined {
  let dir = path.resolve(startDir);
  const root = path.parse(dir).root;
  while (dir !== root) {
    if (existsSync(path.join(dir, COMPOSE_FILE))) {
      return dir;
    }
    dir = path.dirname(dir);
  }
  return undefined;
}

function resolveHostRoot(explicitHostRoot?: string): string {
  if (explicitHostRoot) {
    return path.resolve(explicitHostRoot);
  }
  return FindMonorepoRoot(process.cwd()) ?? process.cwd();
}

/** Validates and normalizes `--concurrency` as a positive integer (>= 1). */
export function ParseConcurrency(raw?: string | number): number {
  if (raw === undefined) {
    return DEFAULT_ESTATE_CONCURRENCY;
  }
  const value = typeof raw === 'number' ? raw : Number(raw.trim());
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(`Invalid concurrency '${String(raw)}'. Expected a positive integer (>= 1).`);
  }
  return value;
}

/** Parses and validates `--dialects` (defaults to `['mssql', 'postgres']`). */
export function ParseDialects(raw?: string): EstateDialect[] {
  if (!raw || raw.trim().length === 0) {
    return ['mssql', 'postgres'];
  }
  const items = raw
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter((s) => s.length > 0);
  if (items.length === 0) {
    return ['mssql', 'postgres'];
  }
  const unique: EstateDialect[] = [];
  for (const item of items) {
    if (!VALID_DIALECTS.has(item)) {
      throw new Error(`Unsupported dialect '${item}'. Expected one of: mssql, postgres`);
    }
    const dialect = item as EstateDialect;
    if (!unique.includes(dialect)) {
      unique.push(dialect);
    }
  }
  return unique;
}

/** Derives benchmark configuration for a tier (`edge` => `k=2`, `lts` => `k=3`). */
export function BuildBenchConfig(tier: EstateTier, benchEnabled: boolean): EstateBenchConfig {
  return {
    Enabled: benchEnabled,
    RunsPerTier: tier === 'lts' ? LTS_BENCH_RUNS : EDGE_BENCH_RUNS,
  };
}

/**
 * Groups estate DAG layers into true topological execution levels using Kahn wave BFS,
 * sorting each level deterministically by `(Layer, AppSlug)`.
 *
 * - Level 0 contains root layers with no dependencies (e.g. `core-mj`).
 * - Level 1 contains layers depending only on Level 0 (e.g. `mj-bizapps-common`, `mj-bizapps-sonar`).
 * - Level k contains layers whose upstream dependencies are ALL satisfied in levels `0..k-1`.
 *
 * Rejects unknown dependencies, duplicate slugs, and dependency cycles.
 */
export function GroupEstateLayersIntoLevels(layers: readonly EstateLayerConfig[]): EstateLayerConfig[][] {
  const bySlug = new Map<string, EstateLayerConfig>();
  for (const layer of layers) {
    if (bySlug.has(layer.AppSlug)) {
      throw new Error(`Duplicate estate DAG app slug '${layer.AppSlug}'`);
    }
    bySlug.set(layer.AppSlug, layer);
  }

  const inDegree = new Map<string, number>();
  const dependents = new Map<string, string[]>();
  for (const layer of layers) {
    inDegree.set(layer.AppSlug, 0);
    dependents.set(layer.AppSlug, []);
  }

  for (const layer of layers) {
    for (const dep of layer.DependsOn) {
      if (!bySlug.has(dep)) {
        throw new Error(`Estate DAG layer '${layer.AppSlug}' depends on unknown app '${dep}'`);
      }
      dependents.get(dep)?.push(layer.AppSlug);
      inDegree.set(layer.AppSlug, (inDegree.get(layer.AppSlug) ?? 0) + 1);
    }
  }

  const compareReady = (a: string, b: string): number => {
    const la = bySlug.get(a) as EstateLayerConfig;
    const lb = bySlug.get(b) as EstateLayerConfig;
    return la.Layer - lb.Layer || la.AppSlug.localeCompare(lb.AppSlug);
  };

  let frontier = [...inDegree.entries()]
    .filter(([, deg]) => deg === 0)
    .map(([slug]) => slug)
    .sort(compareReady);
  const levels: EstateLayerConfig[][] = [];
  let processedCount = 0;

  while (frontier.length > 0) {
    const currentWave = frontier.map((slug) => bySlug.get(slug) as EstateLayerConfig);
    levels.push(currentWave);
    processedCount += currentWave.length;

    const nextFrontier: string[] = [];
    for (const slug of frontier) {
      for (const child of dependents.get(slug) ?? []) {
        const nextDeg = (inDegree.get(child) ?? 1) - 1;
        inDegree.set(child, nextDeg);
        if (nextDeg === 0) {
          nextFrontier.push(child);
        }
      }
    }
    frontier = nextFrontier.sort(compareReady);
  }

  if (processedCount !== layers.length) {
    const orderedSlugs = new Set(levels.flatMap((lvl) => lvl.map((l) => l.AppSlug)));
    const cycleNodes = layers
      .map((l) => l.AppSlug)
      .filter((slug) => !orderedSlugs.has(slug))
      .sort();
    throw new Error(`Cycle detected in estate dependency DAG involving: ${cycleNodes.join(', ')}`);
  }

  return levels;
}

/**
 * Topologically sorts estate DAG layers deterministically by `(Level, Layer, AppSlug)`,
 * rejecting unknown dependencies, duplicate slugs, and dependency cycles.
 */
export function SortEstateLayers(layers: readonly EstateLayerConfig[]): EstateLayerConfig[] {
  return GroupEstateLayersIntoLevels(layers).flat();
}

/** Selects the requested app slugs along with all transitive upstream dependencies. */
export function SelectEstateLayersWithUpstream(
  ordered: readonly EstateLayerConfig[],
  selectedApps: readonly string[] | undefined,
): EstateLayerConfig[] {
  if (!selectedApps || selectedApps.length === 0) {
    return [...ordered];
  }
  const bySlug = new Map(ordered.map((l) => [l.AppSlug, l]));
  const included = new Set<string>();

  const visit = (slug: string): void => {
    if (included.has(slug)) {
      return;
    }
    const layer = bySlug.get(slug);
    if (!layer) {
      throw new Error(`Requested app '${slug}' was not found in the estate DAG`);
    }
    for (const dep of layer.DependsOn) {
      visit(dep);
    }
    included.add(slug);
  };

  for (const rawSlug of selectedApps) {
    const slug = rawSlug.trim();
    if (slug.length > 0) {
      visit(slug);
    }
  }
  return ordered.filter((l) => included.has(l.AppSlug));
}

function formatCommandPreview(command: string, args: readonly string[]): string {
  const quote = (token: string): string => (/\s/.test(token) ? JSON.stringify(token) : token);
  return [command, ...args].map(quote).join(' ');
}

interface ProvisioningStepOptions {
  Layer: EstateLayerConfig;
  /** Layer slug recorded on emitted steps (defaults to `Layer.AppSlug`; set to the consuming layer during upstream bootstrap replay). */
  OwnerAppSlug?: string;
  /** StepId prefix (defaults to `${Layer.AppSlug}:${Dialect}`). */
  StepIdPrefix?: string;
  /** Whether to emit `rls-reconcile` at the end of provisioning (defaults to `true`). */
  IncludeRlsReconcile?: boolean;
  LayerSha: string;
  HostRoot: string;
  Dialect: EstateDialect;
  TimeoutMs: number;
  KillGraceField: { KillGraceMs?: number };
  CwdField: { Cwd: string };
  DialectEnv: Record<string, string>;
}

function resolvePathFromLayerRepo(rawPath: string, repoDir: string | undefined): string {
  if (repoDir && !path.isAbsolute(rawPath)) {
    return path.resolve(repoDir, rawPath);
  }
  return rawPath;
}

function trimTrailingSlashes(rawPath: string): string {
  return rawPath.replace(/[\\/]+$/, '');
}

/**
 * Resolves the migration directory for a specific dialect (`mssql` or `postgres`).
 *
 * - Explicit `MigrationsDirByDialect[dialect]` takes precedence and must exist on disk.
 * - Otherwise, for `postgres`, derives `<MigrationsDir>-pg` (matching `mj app install`
 *   and core `mj migrate` convention, avoiding double `-pg-pg`) and fails cleanly at
 *   plan time if that directory does not exist.
 */
function resolveMigrationsDirForDialect(
  layer: EstateLayerConfig,
  dialect: EstateDialect,
  hostRoot: string,
): string | undefined {
  const explicitDialectDir = layer.MigrationsDirByDialect?.[dialect];
  if (explicitDialectDir) {
    const resolved = resolvePathFromLayerRepo(explicitDialectDir, layer.RepoDir);
    const checkPath = path.isAbsolute(resolved) ? resolved : path.resolve(hostRoot, resolved);
    if (!existsSync(checkPath)) {
      throw new Error(
        `Estate DAG layer '${layer.AppSlug}' is missing configured ${dialect} migrations directory '${resolved}' ` +
        `(resolved to '${checkPath}').`,
      );
    }
    return resolved;
  }
  if (!layer.MigrationsDir) {
    return undefined;
  }
  const baseResolved = resolvePathFromLayerRepo(layer.MigrationsDir, layer.RepoDir);
  if (dialect !== 'postgres') {
    return baseResolved;
  }
  const trimmed = trimTrailingSlashes(baseResolved);
  const pgDir = path.basename(trimmed).endsWith('-pg') ? trimmed : `${trimmed}-pg`;
  const checkPath = path.isAbsolute(pgDir) ? pgDir : path.resolve(hostRoot, pgDir);
  if (!existsSync(checkPath)) {
    throw new Error(
      `Estate DAG layer '${layer.AppSlug}' is missing PostgreSQL migrations directory '${pgDir}' ` +
      `(derived from '${baseResolved}' for dialect 'postgres'). ` +
      `Create '${pgDir}' or set MigrationsDirByDialect.postgres explicitly.`,
    );
  }
  return pgDir;
}

function resolveAppInstallArgs(
  layer: EstateLayerConfig,
  layerSha: string,
  hostRoot: string,
): string[] {
  const withOptionalRef = (url: string): string[] =>
    layerSha.trim().length > 0
      ? ['app', 'install', url, '--ref', layerSha, '--non-interactive']
      : ['app', 'install', url, '--non-interactive'];

  if (layer.AppInstallSource !== undefined) {
    const normalized = NormalizeAppSource(layer.AppInstallSource, hostRoot);
    if ('ErrorMessage' in normalized) {
      throw new Error(
        `Invalid AppInstallSource '${layer.AppInstallSource}' for estate DAG layer '${layer.AppSlug}': ${normalized.ErrorMessage}`,
      );
    }
    if (IsLocalAppLocator(normalized.Source)) {
      return ['app', 'install', layer.AppInstallSource, '--non-interactive'];
    }
    if (ParseGitHubUrl(normalized.Source)) {
      return withOptionalRef(normalized.Source);
    }
    throw new Error(
      `Invalid AppInstallSource '${layer.AppInstallSource}' for estate DAG layer '${layer.AppSlug}'. ` +
      `Expected a GitHub repository URL or a local folder inside host root '${hostRoot}'.`,
    );
  }

  if (layer.RepoDir) {
    const normalized = NormalizeAppSource(layer.RepoDir, hostRoot);
    if (!('ErrorMessage' in normalized) && IsLocalAppLocator(normalized.Source)) {
      return ['app', 'install', normalized.Source, '--non-interactive'];
    }
  }

  if (layer.Repo && ParseGitHubUrl(layer.Repo)) {
    return withOptionalRef(layer.Repo);
  }

  throw new Error(
    `Estate DAG layer '${layer.AppSlug}' has no valid app-install source for host root '${hostRoot}'. ` +
    `Provide AppInstallSource (or mj-app.json certification.appInstallSource), a GitHub repository URL in Repo/repository, ` +
    `or place the app folder inside '${hostRoot}'.`,
  );
}

function buildMjPlannedStep(
  stepId: string,
  kind: EstatePlannedStep['Kind'],
  args: string[],
  opts: ProvisioningStepOptions,
  envOverrides?: Record<string, string>,
): EstatePlannedStep {
  return {
    StepId: stepId,
    Kind: kind,
    AppSlug: opts.OwnerAppSlug ?? opts.Layer.AppSlug,
    Dialect: opts.Dialect,
    NoTeardown: true,
    Command: 'mj',
    Args: args,
    TimeoutMs: opts.TimeoutMs,
    ...opts.KillGraceField,
    ...opts.CwdField,
    CommandPreview: formatCommandPreview('mj', args),
    Env: envOverrides ? { ...opts.DialectEnv, ...envOverrides } : opts.DialectEnv,
  };
}

function buildSyncPushSteps(
  opts: ProvisioningStepOptions,
  stepIdPrefix: string,
  isCore: boolean,
): EstatePlannedStep[] {
  const { Layer: layer } = opts;
  const steps: EstatePlannedStep[] = [];
  const shouldPushPrimaryMetadata = isCore
    || layer.MetadataDir !== undefined
    || (layer.RepoDir !== undefined && existsSync(path.join(layer.RepoDir, DEFAULT_METADATA_DIR)));
  if (shouldPushPrimaryMetadata) {
    const rawMetadataDir = layer.MetadataDir ?? DEFAULT_METADATA_DIR;
    const metadataDir = resolvePathFromLayerRepo(rawMetadataDir, layer.RepoDir);
    steps.push(
      buildMjPlannedStep(
        `${stepIdPrefix}:sync-push`,
        'sync-push',
        ['sync', 'push', '--dir', metadataDir, '--ci'],
        opts,
      ),
    );
  }
  const testMetadataDirs = layer.TestMetadataDirs ?? [];
  for (let i = 0; i < testMetadataDirs.length; i += 1) {
    const resolvedTestDir = resolvePathFromLayerRepo(testMetadataDirs[i], layer.RepoDir);
    steps.push(
      buildMjPlannedStep(
        `${stepIdPrefix}:sync-push-test-${i + 1}`,
        'sync-push',
        ['sync', 'push', '--dir', resolvedTestDir, '--ci'],
        opts,
      ),
    );
  }
  return steps;
}

function buildProvisioningSteps(opts: ProvisioningStepOptions): EstatePlannedStep[] {
  const { Layer: layer, Dialect: dialect, HostRoot: hostRoot, LayerSha: layerSha } = opts;
  const isCore = layer.AppSlug === CORE_MJ_APP_SLUG;
  const stepIdPrefix = opts.StepIdPrefix ?? `${layer.AppSlug}:${dialect}`;
  const includeRlsReconcile = opts.IncludeRlsReconcile ?? true;
  // All provisioning steps ALWAYS run from hostRoot (never layer.RepoDir)
  const provisionOpts: ProvisioningStepOptions = {
    ...opts,
    CwdField: { Cwd: hostRoot },
  };
  const resolvedMigrationsDir = resolveMigrationsDirForDialect(layer, dialect, hostRoot);
  const hasMigrateStep = isCore || resolvedMigrationsDir !== undefined;
  const steps: EstatePlannedStep[] = [];

  if (hasMigrateStep) {
    // 1. migrate (per-dialect; core-mj without explicit dir lets mj migrate swap migrations -> migrations-pg)
    const migrateArgs: string[] = ['migrate'];
    if (!isCore && layer.SchemaName) {
      migrateArgs.push('--schema', layer.SchemaName);
    }
    if (resolvedMigrationsDir) {
      migrateArgs.push('--dir', resolvedMigrationsDir);
    }
    steps.push(buildMjPlannedStep(`${stepIdPrefix}:migrate`, 'migrate', migrateArgs, provisionOpts));

    // 2. sync-push (primary metadata dir + optional test metadata dirs)
    steps.push(...buildSyncPushSteps(provisionOpts, stepIdPrefix, isCore));

    // 3. codegen (DB-only --skipfiles on fresh bootstrap; skip AFTER commands and AI gen)
    steps.push(buildMjPlannedStep(`${stepIdPrefix}:codegen`, 'codegen', [...CODEGEN_PROVISION_ARGS], provisionOpts));

    // 4. app-install (OpenApp / BizApp layers only)
    if (!isCore) {
      const installArgs = resolveAppInstallArgs(layer, layerSha, hostRoot);
      steps.push(buildMjPlannedStep(`${stepIdPrefix}:app-install`, 'app-install', installArgs, provisionOpts));
    }
  } else {
    // No migrate step: app-install MUST run BEFORE sync-push so the app schema and tables exist first
    const installArgs = resolveAppInstallArgs(layer, layerSha, hostRoot);
    steps.push(buildMjPlannedStep(`${stepIdPrefix}:app-install`, 'app-install', installArgs, provisionOpts));
    steps.push(...buildSyncPushSteps(provisionOpts, stepIdPrefix, false));
    steps.push(buildMjPlannedStep(`${stepIdPrefix}:codegen`, 'codegen', [...CODEGEN_PROVISION_ARGS], provisionOpts));
  }

  // 5. rls-reconcile (explicitly AFTER sync-push and app-install so new RLS roles compile into native SQL policies)
  if (includeRlsReconcile) {
    steps.push(buildMjPlannedStep(`${stepIdPrefix}:rls-reconcile`, 'rls-reconcile', ['rls', 'reconcile'], provisionOpts));
  }

  return steps;
}

function resolveEffectiveDbName(
  layer: EstateLayerConfig,
  dialect: EstateDialect,
  dialectOverrides: Record<string, string>,
  isolateLayerDatabases: boolean,
): string | undefined {
  const baseDb = dialect === 'postgres'
    ? (dialectOverrides.PG_DATABASE ?? dialectOverrides.DB_DATABASE)
    : dialectOverrides.DB_DATABASE;
  return layer.DbDatabase
    ?? (isolateLayerDatabases ? DeriveLayerDbDatabase(layer.AppSlug, baseDb) : baseDb);
}

function buildDialectDbEnv(
  layer: EstateLayerConfig,
  dialect: EstateDialect,
  dialectOverrides: Record<string, string>,
  isolateLayerDatabases: boolean,
): Record<string, string> {
  const baseDb = dialect === 'postgres'
    ? (dialectOverrides.PG_DATABASE ?? dialectOverrides.DB_DATABASE)
    : dialectOverrides.DB_DATABASE;
  const resolvedDb = layer.DbDatabase
    ?? (isolateLayerDatabases ? DeriveLayerDbDatabase(layer.AppSlug, baseDb) : undefined);
  if (!resolvedDb) {
    return {};
  }
  return dialect === 'postgres'
    ? { DB_DATABASE: resolvedDb, PG_DATABASE: resolvedDb }
    : { DB_DATABASE: resolvedDb };
}

function buildIsolatedUpstreamBootstrapSteps(
  layer: EstateLayerConfig,
  dialect: EstateDialect,
  orderedLayers: readonly EstateLayerConfig[],
  coreLayer: EstateLayerConfig | undefined,
  perDialectOverrides: Record<string, string>,
  isolateLayerDatabases: boolean,
  defaultGitSha: string,
  baseProvisionOpts: ProvisioningStepOptions,
): EstatePlannedStep[] {
  if (layer.AppSlug === CORE_MJ_APP_SLUG || !coreLayer) {
    return [];
  }
  const layerDb = resolveEffectiveDbName(layer, dialect, perDialectOverrides, isolateLayerDatabases);
  const coreDb = resolveEffectiveDbName(coreLayer, dialect, perDialectOverrides, isolateLayerDatabases);
  if (!layerDb || layerDb.toLowerCase() === (coreDb ?? '').toLowerCase()) {
    return [];
  }
  const upstreamChain = SelectEstateLayersWithUpstream(orderedLayers, layer.DependsOn)
    .filter((upstream) => upstream.AppSlug !== layer.AppSlug);
  const hasCore = upstreamChain.some((upstream) => upstream.AppSlug === CORE_MJ_APP_SLUG);
  const fullChain = hasCore ? upstreamChain : [coreLayer, ...upstreamChain];
  const steps: EstatePlannedStep[] = [];
  for (const upstream of fullChain) {
    const isCoreUpstream = upstream.AppSlug === CORE_MJ_APP_SLUG;
    const upstreamOpts: ProvisioningStepOptions = {
      ...baseProvisionOpts,
      Layer: upstream,
      OwnerAppSlug: layer.AppSlug,
      StepIdPrefix: `${layer.AppSlug}:bootstrap-${upstream.AppSlug}:${dialect}`,
      IncludeRlsReconcile: !isCoreUpstream,
      LayerSha: upstream.CurrentSha ?? defaultGitSha,
    };
    steps.push(...buildProvisioningSteps(upstreamOpts));
  }
  return steps;
}

function buildLayerSteps(
  layer: EstateLayerConfig,
  layerSha: string,
  defaultGitSha: string,
  orderedLayers: readonly EstateLayerConfig[],
  coreLayer: EstateLayerConfig | undefined,
  dialects: readonly EstateDialect[],
  benchConfig: EstateBenchConfig,
  tier: EstateTier,
  hostRoot: string,
  skipProvision: boolean,
  isolateLayerDatabases: boolean,
  dialectEnvOverrides?: EstateDagConfig['DialectEnv'],
  defaultStepTimeoutMs?: number,
  defaultKillGraceMs?: number,
): EstatePlannedStep[] {
  const timeoutMs = layer.StepTimeoutMs ?? defaultStepTimeoutMs ?? DEFAULT_STEP_TIMEOUT_MS;
  const configuredKillGraceMs = layer.KillGraceMs ?? defaultKillGraceMs;
  const killGraceField = configuredKillGraceMs !== undefined ? { KillGraceMs: configuredKillGraceMs } : {};
  const seedCwdField = layer.RepoDir ? { Cwd: layer.RepoDir } : {};
  const hasOwnMjConfig = layer.RepoDir ? existsSync(path.join(layer.RepoDir, 'mj.config.cjs')) : false;
  const testCwdField = { Cwd: layer.RepoDir && hasOwnMjConfig ? layer.RepoDir : hostRoot };
  const uiCwdField = { Cwd: hostRoot };
  const manifestEnv: Record<string, string> = layer.WorldManifestPath
    ? {
        WORLD_MANIFEST_PATH: layer.WorldManifestPath,
        MJ_WORLD_MANIFEST_PATH: layer.WorldManifestPath,
      }
    : {};
  const derivedLayerDb = layer.DbDatabase
    ?? (isolateLayerDatabases ? DeriveLayerDbDatabase(layer.AppSlug) : undefined);
  const baseEnv: Record<string, string> = {
    MJ_ESTATE_CERTIFICATION: '1',
    MJ_IT_NO_TEARDOWN: '1',
    MJ_ESTATE_LAYER: layer.AppSlug,
    MJ_ESTATE_TIER: tier,
    ...(derivedLayerDb ? { DB_DATABASE: derivedLayerDb } : {}),
    ...manifestEnv,
  };
  const steps: EstatePlannedStep[] = [];
  const suiteNames = (layer.SuiteNames ?? []).map((name) => name.trim()).filter((name) => name.length > 0);
  const benchSuite = layer.BenchmarkSuiteName;
  const regressionSuite = layer.RegressionSuiteName;

  for (const dialect of dialects) {
    const dbPlatform = DialectToDbPlatform(dialect);
    const perDialectOverrides = dialectEnvOverrides?.[dialect] ?? {};
    const dialectDbEnv = buildDialectDbEnv(layer, dialect, perDialectOverrides, isolateLayerDatabases);
    const dialectEnv: Record<string, string> = {
      ...baseEnv,
      DB_PLATFORM: dbPlatform,
      ...perDialectOverrides,
      ...dialectDbEnv,
    };
    const stepOpts: ProvisioningStepOptions = {
      Layer: layer,
      LayerSha: layerSha,
      HostRoot: hostRoot,
      Dialect: dialect,
      TimeoutMs: timeoutMs,
      KillGraceField: killGraceField,
      CwdField: testCwdField,
      DialectEnv: dialectEnv,
    };

    const provisionStepOpts: ProvisioningStepOptions = {
      ...stepOpts,
      CwdField: { Cwd: hostRoot },
    };

    // 1..5: Canonical clean-room provisioning stages (unless explicitly bypassed via --skip-provision)
    if (!skipProvision) {
      steps.push(
        ...buildIsolatedUpstreamBootstrapSteps(
          layer,
          dialect,
          orderedLayers,
          coreLayer,
          perDialectOverrides,
          isolateLayerDatabases,
          defaultGitSha,
          provisionStepOpts,
        ),
      );
      steps.push(...buildProvisioningSteps(provisionStepOpts));
    }

    // 6. world-seed
    if (layer.WorldSeedScript) {
      const seedArgs = [layer.WorldSeedScript];
      steps.push({
        StepId: `${layer.AppSlug}:${dialect}:world-seed`,
        Kind: 'world-seed',
        AppSlug: layer.AppSlug,
        Dialect: dialect,
        NoTeardown: true,
        Command: process.execPath,
        Args: seedArgs,
        TimeoutMs: timeoutMs,
        ...killGraceField,
        ...seedCwdField,
        CommandPreview: formatCommandPreview('node', seedArgs),
        Env: dialectEnv,
      });
    }

    // 7. integration-tests
    for (let i = 0; i < suiteNames.length; i += 1) {
      const suiteName = suiteNames[i];
      const suiteArgs = ['test', 'suite', '--name', suiteName, '--format', 'json'];
      steps.push(
        buildMjPlannedStep(
          i === 0
            ? `${layer.AppSlug}:${dialect}:integration-tests`
            : `${layer.AppSlug}:${dialect}:integration-tests-${i + 1}`,
          'integration-tests',
          suiteArgs,
          stepOpts,
          { MJ_INTEGRATION_TEST: '1' },
        ),
      );
    }

    // 8. benchmark (when --bench)
    if (benchConfig.Enabled && benchSuite) {
      const benchArgs = ['test', 'benchmark', '--suite', benchSuite, '--db-engine', dbPlatform, '--format', 'json'];
      steps.push({
        ...buildMjPlannedStep(
          `${layer.AppSlug}:${dialect}:benchmark`,
          'benchmark',
          benchArgs,
          stepOpts,
          {
            MJ_INTEGRATION_TEST: '1',
            MJ_BENCH_RUNS: String(benchConfig.RunsPerTier),
          },
        ),
        Repetitions: benchConfig.RunsPerTier,
      });
    }
  }

  // 9. ui-regression (when enabled)
  if (regressionSuite) {
    const regressionArgs = [
      'test',
      'regression',
      'up',
      '--suite',
      regressionSuite,
      '--wait-for',
      'test-runner',
    ];
    const regressionEnv: Record<string, string> = { ...baseEnv };
    if (layer.WorldManifestPath) {
      const resolvedManifest = path.resolve(layer.WorldManifestPath);
      regressionEnv.MJ_WORLD_MANIFEST_PATH = resolvedManifest;
      // WORLD_MANIFEST_DIR is staged into an isolated per-layer temp dir at execution time (never the repo checkout).
      regressionEnv.WORLD_MANIFEST_PATH = path.posix.join('/app/world-manifest', path.basename(resolvedManifest));
    }
    steps.push({
      StepId: `${layer.AppSlug}:ui-regression`,
      Kind: 'ui-regression',
      AppSlug: layer.AppSlug,
      NoTeardown: true,
      Command: 'mj',
      Args: regressionArgs,
      TimeoutMs: timeoutMs,
      KillGraceMs:
        layer.KillGraceMs ?? Math.max(defaultKillGraceMs ?? 0, DEFAULT_COMPOSE_KILL_GRACE_MS),
      ...uiCwdField,
      CommandPreview: formatCommandPreview('mj', regressionArgs),
      Env: regressionEnv,
    });
  }
  return steps;
}

/** Returns a deep-cloned plan with secret-looking `Env` values replaced by `'[REDACTED]'`. */
export function RedactPlanSecrets(plan: EstateCertPlan): EstateCertPlan {
  const redactEnv = (env: Record<string, string>): Record<string, string> => {
    const redacted: Record<string, string> = {};
    for (const [key, value] of Object.entries(env)) {
      redacted[key] = SECRET_ENV_KEY_PATTERN.test(key) ? '[REDACTED]' : value;
    }
    return redacted;
  };
  const redactedLayers = plan.Layers.map((layer) => ({
    ...layer,
    Steps: layer.Steps.map((step) => ({
      ...step,
      Env: redactEnv(step.Env),
    })),
  }));
  const bySlug = new Map(redactedLayers.map((layer) => [layer.AppSlug, layer]));
  const redactedLevels = (plan.Levels ?? []).map((level) =>
    level.map((layer) => bySlug.get(layer.AppSlug) ?? {
      ...layer,
      Steps: layer.Steps.map((step) => ({
        ...step,
        Env: redactEnv(step.Env),
      })),
    }),
  );
  return {
    ...plan,
    Layers: redactedLayers,
    Levels: redactedLevels,
  };
}

/**
 * Builds the complete deterministic estate certification plan.
 *
 * Enforces the locked unchanged-app canary rule:
 * - Changed apps (`HasNewCommitsSincePriorEdge === true`) => `ReleaseAction: 'release'`, `TestAction: 'run-full-tests'`
 * - Unchanged apps (`HasNewCommitsSincePriorEdge === false`) => `ReleaseAction: 'skip-release'`, `TestAction: 'run-full-tests'`
 */
export function BuildEstateCertPlan(input: BuildEstateCertPlanInput): EstateCertPlan {
  const ordered = SortEstateLayers(input.Dag.Layers);
  const selected = SelectEstateLayersWithUpstream(ordered, input.SelectedApps);
  if (input.BenchEnabled && !selected.some((layer) => Boolean(layer.BenchmarkSuiteName?.trim()))) {
    throw new Error(
      '--bench was requested, but none of the selected estate DAG layers define a BenchmarkSuiteName',
    );
  }
  const benchConfig = BuildBenchConfig(input.Tier, input.BenchEnabled);
  const concurrency = ParseConcurrency(input.Concurrency);
  const generatedAt = input.GeneratedAt ?? new Date().toISOString();
  const hostRoot = resolveHostRoot(input.HostRoot);
  const skipProvision = Boolean(input.SkipProvision);
  const isolateLayerDatabases = Boolean(input.IsolateLayerDatabases ?? input.Dag.IsolateLayerDatabases);
  const usedLayerOverrides = Boolean(input.UsedLayerOverrides);
  const overriddenLayers = [...new Set(input.OverriddenLayers ?? [])].sort();
  const selectedLevels = GroupEstateLayersIntoLevels(selected);
  const coreLayer = selected.find((layer) => layer.AppSlug === CORE_MJ_APP_SLUG)
    ?? ordered.find((layer) => layer.AppSlug === CORE_MJ_APP_SLUG);

  const planOneLayer = (layer: EstateLayerConfig, levelIndex: number): EstatePlannedLayer => {
    const hasChanges = input.HasNewCommitsResolver
      ? input.HasNewCommitsResolver(layer)
      : (layer.HasNewCommitsSincePriorEdge ?? true);
    const layerSha = layer.CurrentSha ?? input.GitSha;
    const steps = buildLayerSteps(
      layer,
      layerSha,
      input.GitSha,
      ordered,
      coreLayer,
      input.Dialects,
      benchConfig,
      input.Tier,
      hostRoot,
      skipProvision,
      isolateLayerDatabases,
      input.Dag.DialectEnv,
      input.StepTimeoutMs ?? input.Dag.DefaultStepTimeoutMs,
      input.Dag.DefaultKillGraceMs,
    );
    const validSuiteNames = (layer.SuiteNames ?? []).map((name) => name.trim()).filter((name) => name.length > 0);
    if (layer.SuiteWaiverReason !== undefined && layer.SuiteWaiverReason.trim().length === 0) {
      throw new Error(
        `Estate DAG layer '${layer.AppSlug}' has an empty or whitespace-only SuiteWaiverReason. ` +
        `Provide a non-empty justification or remove SuiteWaiverReason and declare SuiteNames.`,
      );
    }
    const suiteWaiverReason = layer.SuiteWaiverReason?.trim();
    const hasVerificationStep = steps.some((step) => VERIFICATION_STEP_KINDS.has(step.Kind));
    if (validSuiteNames.length === 0 && !suiteWaiverReason) {
      if (!hasVerificationStep) {
        throw new Error(
          `Estate DAG layer '${layer.AppSlug}' has empty or omitted SuiteNames without SuiteWaiverReason and planned zero verification steps ` +
          `(expected at least one of: integration-tests, benchmark with --bench, or ui-regression). ` +
          `Provisioning and world-seed steps do not satisfy certification. ` +
          `Declare SuiteNames (or explicit SuiteWaiverReason), BenchmarkSuiteName (with --bench), or RegressionSuiteName ` +
          `(via mj-app.json certification, --dag-config, or --layer-overrides).`,
        );
      }
      throw new Error(
        `Estate DAG layer '${layer.AppSlug}' has empty or omitted SuiteNames without an explicit non-empty SuiteWaiverReason. ` +
        `Declare non-empty SuiteNames or set SuiteWaiverReason (via mj-app.json certification.suiteWaiverReason, --dag-config, or --layer-overrides).`,
      );
    }
    if (!hasVerificationStep && steps.length === 0) {
      throw new Error(
        `Estate DAG layer '${layer.AppSlug}' planned zero steps even with SuiteWaiverReason '${suiteWaiverReason}'. ` +
        `Enable provisioning or declare BenchmarkSuiteName (with --bench) or RegressionSuiteName.`,
      );
    }
    const appliedSuiteWaiverReason = validSuiteNames.length === 0 ? suiteWaiverReason : undefined;
    return {
      AppSlug: layer.AppSlug,
      Layer: levelIndex,
      DependsOn: [...layer.DependsOn],
      GitSha: layerSha,
      ...(layer.CleanTree !== undefined ? { CleanTree: layer.CleanTree } : {}),
      HasNewCommitsSincePriorEdge: hasChanges,
      ReleaseAction: hasChanges ? 'release' : 'skip-release',
      TestAction: 'run-full-tests',
      Dialects: [...input.Dialects],
      NoTeardown: true,
      BenchConfig: { ...benchConfig },
      UiRegressionEnabled: Boolean(layer.RegressionSuiteName),
      WorldManifestPath: layer.WorldManifestPath,
      ...(layer.RepoDir ? { RepoDir: layer.RepoDir } : {}),
      ...(layer.HostBacked ? { HostBacked: true } : {}),
      ...(layer.Repo ? { Repo: layer.Repo } : {}),
      ...(layer.PackageVersion ? { PackageVersion: layer.PackageVersion } : {}),
      ...(validSuiteNames.length > 0 ? { SuiteNames: validSuiteNames } : {}),
      ...(input.BenchEnabled && layer.BenchmarkSuiteName ? { BenchmarkSuiteName: layer.BenchmarkSuiteName } : {}),
      ...(layer.RegressionSuiteName ? { RegressionSuiteName: layer.RegressionSuiteName } : {}),
      ...(layer.AiConfigurations && layer.AiConfigurations.length > 0
        ? { AiConfigurations: [...new Set(layer.AiConfigurations.map((c) => c.trim()).filter(Boolean))].sort() }
        : {}),
      ...(appliedSuiteWaiverReason ? { SuiteWaiverReason: appliedSuiteWaiverReason } : {}),
      Steps: steps,
    };
  };

  const plannedLevels: EstatePlannedLayer[][] = selectedLevels.map((wave, levelIndex) =>
    wave.map((layer) => planOneLayer(layer, levelIndex)),
  );
  const plannedLayers: EstatePlannedLayer[] = plannedLevels.flat();

  return {
    SchemaVersion: ESTATE_CERT_SCHEMA_VERSION,
    Ref: input.Ref,
    GitSha: input.GitSha,
    Tier: input.Tier,
    Dialects: [...input.Dialects],
    BenchEnabled: input.BenchEnabled,
    BenchRunsPerTier: benchConfig.RunsPerTier,
    Concurrency: concurrency,
    SkipProvision: skipProvision,
    UsedLayerOverrides: usedLayerOverrides,
    OverriddenLayers: overriddenLayers,
    GeneratedAt: generatedAt,
    Layers: plannedLayers,
    Levels: plannedLevels,
  };
}

/** Recursively sorts object keys so JSON serialization is deterministic for SHA-256 hashing. */
export function CanonicalizeJson(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(CanonicalizeJson);
  }
  if (value !== null && typeof value === 'object') {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      sorted[key] = CanonicalizeJson((value as Record<string, unknown>)[key]);
    }
    return sorted;
  }
  return value;
}

/** Computes a deterministic SHA-256 hex digest over a receipt payload excluding `ReceiptHash`. */
export function ComputeReceiptHash(receiptWithoutHash: Omit<EstateCertReceipt, 'ReceiptHash'>): string {
  const payload = JSON.stringify(CanonicalizeJson(receiptWithoutHash));
  return createHash('sha256').update(payload).digest('hex');
}

/** Wraps layer receipts into a SHA-bound {@link EstateCertReceipt}. */
export function BuildEstateCertReceipt(
  plan: EstateCertPlan,
  layerReceipts: EstateLayerReceipt[],
  uiRegressionStatus: EstateCertReceipt['UiRegressionStatus'],
  overallStatus: EstateCertReceipt['OverallStatus'],
  manifestError?: string,
  verificationError?: string,
  dryRun?: boolean,
  releaseManifestHash?: string,
): EstateCertReceipt {
  const receiptBySlug = new Map(layerReceipts.map((r) => [r.AppSlug, r]));
  const levelReceipts: EstateLayerReceipt[][] = (plan.Levels ?? [])
    .map((wave) => wave.map((layer) => receiptBySlug.get(layer.AppSlug)).filter((r): r is EstateLayerReceipt => r !== undefined))
    .filter((wave) => wave.length > 0);
  const aiConfigs = [
    ...new Set(layerReceipts.flatMap((r) => r.AiConfigurations ?? [])),
  ].sort();

  const withoutHash: Omit<EstateCertReceipt, 'ReceiptHash'> = {
    SchemaVersion: ESTATE_CERT_SCHEMA_VERSION,
    Ref: plan.Ref,
    GitSha: plan.GitSha,
    Tier: plan.Tier,
    Dialects: [...plan.Dialects],
    OverallStatus: overallStatus,
    DryRun: Boolean(dryRun),
    Concurrency: plan.Concurrency ?? DEFAULT_ESTATE_CONCURRENCY,
    ProvisioningSkipped: Boolean(plan.SkipProvision),
    UsedLayerOverrides: Boolean(plan.UsedLayerOverrides),
    OverriddenLayers: [...new Set(plan.OverriddenLayers ?? [])].sort(),
    Layers: layerReceipts,
    Levels: levelReceipts,
    BenchEnabled: plan.BenchEnabled,
    BenchRunsPerTier: plan.BenchRunsPerTier,
    UiRegressionStatus: uiRegressionStatus,
    ...(aiConfigs.length > 0 ? { AiConfigurations: aiConfigs } : {}),
    ...(releaseManifestHash ? { ReleaseManifestHash: releaseManifestHash } : {}),
    ...(manifestError ? { ManifestError: manifestError } : {}),
    ...(verificationError ? { VerificationError: verificationError } : {}),
    GeneratedAt: plan.GeneratedAt,
  };
  return {
    ...withoutHash,
    ReceiptHash: ComputeReceiptHash(withoutHash),
  };
}
