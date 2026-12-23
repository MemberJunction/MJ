/**
 * @fileoverview Pure TypeScript types for `mj test estate-certify` DAG planning,
 * unchanged-app canary enforcement, and SHA-bound release certification receipts.
 */

/** Release tier being certified (`edge` uses k=2 bench runs, `lts` uses k=3). */
export type EstateTier = 'edge' | 'lts';

/** Database dialect exercised by estate certification. */
export type EstateDialect = 'mssql' | 'postgres';

/** Release decision for a layer (unchanged apps skip release, NEVER skip testing). */
export type EstateReleaseAction = 'release' | 'skip-release';

/** Test decision for a layer (locked rule: every app runs full tests). */
export type EstateTestAction = 'run-full-tests';

/** Input configuration describing one layer in the OpenApp dependency DAG. */
export interface EstateLayerConfig {
  /** Unique app slug (e.g. 'core-mj', 'bizapps-common'). */
  AppSlug: string;
  /** Numeric DAG tier (0 = core-mj, 1 = bizapps-common, 2..N = downstream BizApps). */
  Layer: number;
  /** Upstream layer AppSlugs that must run and seed before this layer. */
  DependsOn: string[];
  /** Optional git repository identifier. */
  Repo?: string;
  /** Optional package version recorded in the immutable release manifest. */
  PackageVersion?: string;
  /** Optional AI configuration identifiers certified for this layer. */
  AiConfigurations?: string[];
  /** Optional absolute path to the cloned repository directory (used as step cwd and per-repo git SHA/diff). */
  RepoDir?: string;
  /** Optional isolated database name (`DB_DATABASE` / `PG_DATABASE`) enabling parallel DB-mutating steps across same-level layers. */
  DbDatabase?: string;
  /** Optional relative or absolute metadata directory pushed via `mj sync push --dir <dir> --ci` (defaults to `'metadata'`). */
  MetadataDir?: string;
  /** Optional additional test metadata directories pushed via `mj sync push --dir <dir> --ci` before `codegen` and `rls-reconcile`. */
  TestMetadataDirs?: string[];
  /** Optional OpenApp install source passed to `mj app install <source> --non-interactive` for layers with `AppSlug !== 'core-mj'`. */
  AppInstallSource?: string;
  /** Optional target database schema passed to `mj migrate --schema <schema>` for OpenApp layers. */
  SchemaName?: string;
  /** Optional migration directory passed to `mj migrate --dir <dir>`. */
  MigrationsDir?: string;
  /** Optional per-dialect migration directory overrides passed to `mj migrate --dir <dir>` (takes precedence over `MigrationsDir`). */
  MigrationsDirByDialect?: Partial<Record<EstateDialect, string>>;
  /** Explicit marker indicating a non-core layer lives inside the host MJ repository (verified against host HEAD and working tree). */
  HostBacked?: boolean;
  /** Optional git tag of the prior edge release for change detection. */
  LastEdgeTag?: string;
  /** Optional resolved commit SHA for this layer. */
  CurrentSha?: string;
  /** Whether this layer's git working tree was verified clean (including untracked files). */
  CleanTree?: boolean;
  /** Explicit flag indicating new commits since prior edge tag (overrides git diff). */
  HasNewCommitsSincePriorEdge?: boolean;
  /** Integration test suites executed for this layer. */
  SuiteNames?: string[];
  /** Explicit non-empty justification allowing empty or omitted `SuiteNames`. */
  SuiteWaiverReason?: string;
  /** Optional world-seeding script executed via Node (`process.execPath`). */
  WorldSeedScript?: string;
  /** Optional per-layer `world-manifest.json` path composed into the output manifest. */
  WorldManifestPath?: string;
  /** Optional benchmark suite name executed via `mj test benchmark --suite`. */
  BenchmarkSuiteName?: string;
  /** Optional UI regression suite name executed via `mj test regression up --suite`. */
  RegressionSuiteName?: string;
  /** Optional per-step execution timeout override in milliseconds. */
  StepTimeoutMs?: number;
  /** Optional per-step kill/teardown grace override in milliseconds between SIGTERM and SIGKILL. */
  KillGraceMs?: number;
}

/** On-disk DAG config JSON consumed via `--dag-config`. */
export interface EstateDagConfig {
  SchemaVersion: 1;
  Layers: EstateLayerConfig[];
  /** Optional per-dialect database connection environment overrides. */
  DialectEnv?: Partial<Record<EstateDialect, Record<string, string>>>;
  /** Optional default per-step execution timeout in milliseconds. */
  DefaultStepTimeoutMs?: number;
  /** Optional default kill/teardown grace period in milliseconds between SIGTERM and SIGKILL. */
  DefaultKillGraceMs?: number;
  /** When true, derive distinct `DB_DATABASE`/`PG_DATABASE` names per layer when `DbDatabase` is unset. */
  IsolateLayerDatabases?: boolean;
  /** Subdirectories skipped during `--repos-dir` discovery (e.g. missing `mj-app.json` or broken symlinks). */
  SkippedDirectories?: string[];
}

/** Benchmark execution configuration derived from `--bench` and `--tier`. */
export interface EstateBenchConfig {
  Enabled: boolean;
  /** Number of benchmark repetitions (`k=2` for edge, `k=3` for lts). */
  RunsPerTier: number;
}

/** Kind of step executed within a planned estate layer (canonical provisioning + verification order). */
export type EstateStepKind =
  | 'migrate'
  | 'sync-push'
  | 'codegen'
  | 'app-install'
  | 'rls-reconcile'
  | 'world-seed'
  | 'integration-tests'
  | 'benchmark'
  | 'ui-regression';

/** Single deterministic step in an estate certification layer plan. */
export interface EstatePlannedStep {
  StepId: string;
  Kind: EstateStepKind;
  AppSlug: string;
  Dialect?: EstateDialect;
  NoTeardown: boolean;
  /** Executable binary or token (`'mj'` resolves to the workspace CLI via `node`). */
  Command: string;
  /** Argument vector passed directly to `spawn` (zero shell interpolation, process-group termination). */
  Args: string[];
  /** Optional repetition count (e.g., `k=2`/`k=3` for tiered benchmarks). */
  Repetitions?: number;
  /** Optional execution timeout in milliseconds enforced via `spawn` process-group termination. */
  TimeoutMs?: number;
  /** Optional grace period in milliseconds between SIGTERM and SIGKILL on timeout or parent signal. */
  KillGraceMs?: number;
  /** Optional per-step working directory (derived from the layer's `RepoDir` when present). */
  Cwd?: string;
  CommandPreview: string;
  Env: Record<string, string>;
}

/** Fully resolved execution plan for a single DAG layer. */
export interface EstatePlannedLayer {
  AppSlug: string;
  Layer: number;
  DependsOn: string[];
  GitSha: string;
  /** Whether this layer's git working tree was verified clean (including untracked files). */
  CleanTree?: boolean;
  /** Explicit non-empty justification recorded when this layer waived integration `SuiteNames`. */
  SuiteWaiverReason?: string;
  HasNewCommitsSincePriorEdge: boolean;
  ReleaseAction: EstateReleaseAction;
  TestAction: EstateTestAction;
  Dialects: EstateDialect[];
  NoTeardown: true;
  BenchConfig: EstateBenchConfig;
  UiRegressionEnabled: boolean;
  /** Optional per-layer `world-manifest.json` path to compose into the emitted manifest. */
  WorldManifestPath?: string;
  /** Optional cloned repository directory for this layer. */
  RepoDir?: string;
  /** True when a layer lives inside the host MJ repository. */
  HostBacked?: boolean;
  /** Optional git repository identifier for release manifest emission. */
  Repo?: string;
  /** Optional package version for release manifest emission. */
  PackageVersion?: string;
  /** Optional integration suite names certified for this layer. */
  SuiteNames?: string[];
  /** Optional benchmark suite name certified for this layer (when `--bench` is enabled). */
  BenchmarkSuiteName?: string;
  /** Optional UI regression suite name certified for this layer. */
  RegressionSuiteName?: string;
  /** Optional AI configuration identifiers certified for this layer. */
  AiConfigurations?: string[];
  Steps: EstatePlannedStep[];
}

/** Full estate certification plan emitted by `--dry-run` and executed by the runner. */
export interface EstateCertPlan {
  SchemaVersion: 1;
  Ref: string;
  GitSha: string;
  Tier: EstateTier;
  Dialects: EstateDialect[];
  BenchEnabled: boolean;
  BenchRunsPerTier: number;
  /** Maximum number of independent apps executed concurrently within a topological level. */
  Concurrency: number;
  /** True when `--skip-provision` bypassed per-layer DB provisioning steps. */
  SkipProvision?: boolean;
  /** True when `--layer-overrides` was supplied as an escape hatch. */
  UsedLayerOverrides?: boolean;
  /** Sorted AppSlugs modified via `--layer-overrides`. */
  OverriddenLayers?: string[];
  GeneratedAt: string;
  /** Flattened layers in deterministic topological order (backward-compatible view of `Levels`). */
  Layers: EstatePlannedLayer[];
  /** True topological execution levels (`Levels[0]` = Level 0 roots, `Levels[k]` runs concurrently after `0..k-1` complete). */
  Levels: EstatePlannedLayer[][];
}

/** Result of executing one planned step. */
export interface EstateStepResult {
  StepId: string;
  Kind: EstateStepKind;
  Dialect?: EstateDialect;
  Status: 'passed' | 'failed' | 'skipped' | 'planned';
  DurationMs: number;
  /** Canonical error message recorded when the step fails or is skipped with a reason. */
  Error?: string;
  ErrorMessage?: string;
}

/** Receipt summary recorded for one DAG layer. */
export interface EstateLayerReceipt {
  AppSlug: string;
  Layer: number;
  GitSha: string;
  /** Whether this layer's git working tree was verified clean (including untracked files). */
  CleanTree?: boolean;
  /** Explicit non-empty justification recorded when this layer waived integration `SuiteNames`. */
  SuiteWaiverReason?: string;
  /** Integration suite names certified for this layer (used by coverage ratchet). */
  SuiteNames?: string[];
  /** Benchmark suite name certified for this layer (used by coverage ratchet when `--bench` was enabled). */
  BenchmarkSuiteName?: string;
  /** UI regression suite name certified for this layer (used by coverage ratchet). */
  RegressionSuiteName?: string;
  /** AI configuration identifiers certified for this layer (used by coverage ratchet). */
  AiConfigurations?: string[];
  HasNewCommitsSincePriorEdge: boolean;
  ReleaseAction: EstateReleaseAction;
  TestAction: EstateTestAction;
  Status: 'passed' | 'failed' | 'skipped' | 'planned';
  StepResults: EstateStepResult[];
}

/** SHA-bound certification receipt written to `release-cert-receipt.json`. */
export interface EstateCertReceipt {
  SchemaVersion: 1;
  Ref: string;
  GitSha: string;
  Tier: EstateTier;
  Dialects: EstateDialect[];
  OverallStatus: 'passed' | 'failed' | 'planned';
  /** True when produced by a `--dry-run` invocation (always emitted by `BuildEstateCertReceipt`). */
  DryRun?: boolean;
  /** Maximum number of independent apps permitted concurrently within a topological level. */
  Concurrency: number;
  /** Explicit flag indicating `--skip-provision` was used (false for clean-room certification). */
  ProvisioningSkipped: boolean;
  /** Explicit escape-hatch flag indicating `--layer-overrides` was supplied. */
  UsedLayerOverrides: boolean;
  /** Sorted list of AppSlugs overridden via `--layer-overrides`. */
  OverriddenLayers: string[];
  /** Flattened layer receipts in deterministic topological order. */
  Layers: EstateLayerReceipt[];
  /** Layer receipts grouped by true topological execution level. */
  Levels: EstateLayerReceipt[][];
  BenchEnabled: boolean;
  BenchRunsPerTier: number;
  UiRegressionStatus: 'passed' | 'failed' | 'skipped' | 'planned';
  /** Optional sorted AI configuration identifiers certified across this run (used by coverage ratchet). */
  AiConfigurations?: string[];
  /** Optional SHA-256 hash of the immutable `release-manifest.json` bound to this receipt (covered by `ReceiptHash`). */
  ReleaseManifestHash?: string;
  /** Present when loading, composing, or writing `world-manifest.json` failed. */
  ManifestError?: string;
  /** Present when `--ref` or working-tree verification failed before execution. */
  VerificationError?: string;
  GeneratedAt: string;
  ReceiptHash: string;
}
