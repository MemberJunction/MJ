/**
 * MJ Open App Engine
 *
 * Packaging, distribution, and installation system for MJ Open Apps.
 * This package provides the core engine used by the `mj app` CLI commands
 * to install, upgrade, remove, and manage Open Apps.
 */

// Manifest schema and validation
export { MjAppManifestSchema, mjAppManifestSchema, IsManifestPublicErrorPage, PUBLIC_PAGE_SLUG_PATTERN, RESERVED_PUBLIC_PAGE_SLUGS } from './manifest/manifest-schema.js';
export type { MJAppManifest, ManifestPackageEntry, ManifestPublicErrorPage, ManifestPublicPage, ManifestPublicPageEntry, PackageRole } from './manifest/manifest-schema.js';
export { LoadManifestFromFile, ParseAndValidateManifest, ValidateManifestObject } from './manifest/manifest-loader.js';
export type { ManifestLoadResult } from './manifest/manifest-loader.js';
export { ResolvePackagePlatform, PackageRunsOnTier } from './manifest/package-platform.js';
export type { PackagePlatform, PlatformRoutable } from './manifest/package-platform.js';

// Types
export type {
    AppStatus,
    InstallAction,
    ErrorPhase,
    DependencyStatus,
    AppInstallCallbacks,
    InstallOptions,
    UpgradeOptions,
    RemoveOptions,
    AppOperationResult,
    InstalledAppInfo,
    ResolvedDependency,
    PassthroughInstallOptions,
    DependenciesFromHead
} from './types/open-app-types.js';

// Dependency resolution
export { ResolveDependencies } from './dependency/dependency-resolver.js';
export type {
    DependencyNode,
    DependencyValue,
    DependencyResolutionResult,
    InstalledAppMap
} from './dependency/dependency-resolver.js';
export { ResolveDependencyGraph } from './dependency/dependency-graph-builder.js';
export type {
    ManifestFetcher,
    DependencyVersionResolver,
    FetchedManifest,
    RootApp,
    GraphResolutionResult
} from './dependency/dependency-graph-builder.js';
export {
    CheckMJVersionCompatibility,
    CheckDependencyVersionCompatibility,
    CoerceToBaseVersion,
    IsOnCompatibleMajorLine,
    IsValidUpgrade
} from './dependency/version-checker.js';
export type { VersionCheckResult } from './dependency/version-checker.js';

// GitHub client
export {
    FetchManifestFromGitHub,
    FetchManifestAtRef,
    ListGitHubReleases,
    ListGitHubTags,
    ValidateGitHubTag,
    ValidateGitHubRef,
    DownloadMigrations,
    DownloadMigrationsAtRef,
    ExtractSqlFilesFromTarGz,
    ExtractSqlFilesFromTarGzStreaming,
    GetLatestVersion,
    DescribeUnresolvedVersion,
    ParseGitHubUrl,
    GitHubAccessError,
    IsPrereleaseVersion,
    ClearGitHubTagCache
} from './github/github-client.js';
export type {
    GitHubClientOptions,
    GitHubTokenSource,
    GitHubRelease,
    GitRefValidationResult,
    ManifestFetchResult,
    MigrationDownloadResult
} from './github/github-client.js';

// App sources: where an app's manifest, versions and SQL files come from
export { ResolveAppSource, SubpathFromLocator } from './source/open-app-source.js';
export type { OpenAppSource, SourceContext, VersionValidationResult } from './source/open-app-source.js';
export { GitHubAppSource } from './source/github-app-source.js';
export { LocalAppSource, NormalizeAppSource, IsLocalAppLocator, LOCAL_LOCATOR_PREFIX } from './source/local-app-source.js';
export type { NormalizedAppSource } from './source/local-app-source.js';
export { CheckWorkspacePackages, DiscoverWorkspacePackages, DetectDevWorkspaceParent } from './install/workspace-packages.js';
export type { WorkspacePackageCheck, WorkspacePackageDiscovery } from './install/workspace-packages.js';

// Install handlers
export {
    AcquirePostgreSQLRlsBypassSchemaCreate,
    CheckCanMigrateAppSchema,
    CreateAppSchema,
    DropAppSchema,
    EnsurePostgreSQLAppSchemaPrivileges,
    ReleasePostgreSQLRlsBypassSchemaCreate,
    RunWithTemporaryGrantSignalCleanup,
    SchemaExists,
    ValidateSchemaName,
    WithPostgreSQLAppSchemaRlsBypassCreate,
    EscapeSqlString,
} from './install/schema-manager.js';
export type {
    AcquireRlsBypassSchemaCreateResult,
    PostgreSQLSchemaQueryExecutor,
    ProcessSignalHooks,
    ReleaseRlsBypassSchemaCreateResult,
    SchemaOperationResult,
    SchemaNameValidation,
    SchemaNameRule,
    CreateAppSchemaOptions,
    TemporaryRlsBypassSchemaCreateOptions,
    WithPostgreSQLAppSchemaRlsBypassCreateOptions,
} from './install/schema-manager.js';

export { RunAppMigrations } from './install/migration-runner.js';
export {
    BuildFieldProcExcludedSchemaNames, buildFieldProcExcludedSchemaNames,
    BuildOpenAppRefreshMetadataSQL, buildOpenAppRefreshMetadataSQL,
    BuildOtherEntitySchemasQuery, buildOtherEntitySchemasQuery,
    ExecuteOpenAppMetadataRefresh, executeOpenAppMetadataRefresh,
    IsOpenAppSchema, isOpenAppSchema,
    NormalizeSchema, normalizeSchema,
} from './install/open-app-metadata-refresh.js';
export type { RefreshDatabaseConfig } from './install/open-app-metadata-refresh.js';
export type { MigrationRunOptions, MigrationRunResult, FlywayDatabaseConfig, SkywayDatabaseConfig } from './install/migration-runner.js';

export { AddAppPackages, RemoveAppPackages, RunNpmInstall, RunPackageInstall, RunPackageInstallAsync, EnsurePnpmHoistNpmrc, DetectHostMjVersion, EnsureHostMjOverrides, ResolvePackageInstallTimeoutMs, IsDefaultNpmRegistry, DEFAULT_PACKAGE_INSTALL_TIMEOUT_MS, PACKAGE_INSTALL_TIMEOUT_ENV_VAR, BumpPrefixedDependencies, DetectPackageManager, detectPackageManager, HasPnpmCatalog, hasPnpmCatalog } from './install/package-manager.js';
export type { PackageManagerOptions, AppPackageGroups, PackageOperationResult, PackageManagerType, VersionStrategy, WorkspaceTarget, HostMjOverridesOptions, HostMjOverridesResult } from './install/package-manager.js';

export {
    AddServerDynamicPackages,
    AddClientDynamicPackages,
    AddPublicPages,
    CheckPublicPageSlugConflicts,
    RemoveServerDynamicPackages,
    PruneDynamicPackagesNotInManifest,
    ToggleServerDynamicPackages, SetNewUserTemplate } from './install/config-manager.js';
export type { DynamicPackageEntry, PublicPageConfigEntry, ConfigOperationResult } from './install/config-manager.js';
export { OfferTemplateUser, NamesFromEmail, TEMPLATE_USER_ENV, type TemplateUserContext } from './install/template-user.js';

export { AngularConfigManager, DerivePrebundleExcludePatterns } from './install/angular-config-manager.js';
export type { AngularConfigResult } from './install/angular-config-manager.js';

export {
    RecordAppInstallation,
    UpdateAppRecord,
    SetAppStatus,
    RecordInstallHistoryEntry,
    RecordAppDependencies,
    DeleteAppDependencies,
    FindInstalledApp,
    ListInstalledApps,
    FindDependentApps,
    FindDependentAppRanges
} from './install/history-recorder.js';
export type { DependentAppInfo } from './install/history-recorder.js';

// Orchestrator (main entry point for CLI)
export {
    InstallApp,
    InstallAppPackages,
    UpgradeApp,
    UpgradeAppPackages,
    RemoveApp,
    DisableApp,
    EnableApp,
    RemoveAppEntityMetadata,
    SelectCompatiblePublishedVersion,
} from './install/install-orchestrator.js';
export type { OrchestratorContext, PackageStepContext, SelectCompatibleVersionOptions, SelectCompatibleVersionResult } from './install/install-orchestrator.js';

// FK-graph teardown (Solution 1) + migration-declared Application extraction (Solution 2)
export {
    BuildEntityTeardownPlan, buildEntityTeardownPlan,
    EnumerateMjEntityFkGraph,
    ReportTeardownPlan,
    ExecTeardownBatch,
    RunFkGraphTeardown
} from './install/entity-teardown.js';
export type { FkEdge, TeardownPlanItem, TeardownPlan } from './install/entity-teardown.js';
export { ExtractApplicationIds, extractApplicationIds } from './install/migration-application-ids.js';

// OpenApp scaffolder & Schema Consistency CI template (MC1-MC4 + FK index coverage)
export {
    ScaffoldOpenApp,
    scaffoldOpenApp,
    GenerateSchemaConsistencyWorkflow,
    GenerateSchemaConsistencyScript,
    ExpectedForeignKeyIndexName,
    StripSqlCommentsAndStrings,
    ScanMigrationForeignKeyIndexes,
    SCHEMA_CONSISTENCY_WORKFLOW_PATH,
    SCHEMA_CONSISTENCY_SCRIPT_PATH,
} from './scaffold/app-scaffolder.js';
export type {
    SchemaConsistencyTemplateOptions,
    AppScaffoldOptions,
    ScaffoldedFile,
    AppScaffoldResult,
    MigrationSqlInput,
    DeclaredForeignKeyColumn,
    MissingForeignKeyIndex,
    ForeignKeyIndexScanResult,
} from './scaffold/app-scaffolder.js';

// Canonical per-repository release contract (mj-release.json / mj-app.json "release" block)
export {
    RELEASE_CONTRACT_FILE_NAME,
    RELEASE_CONTRACT_SCHEMA_VERSION,
    MIN_SPLIT_MAX_LINES,
    MAX_SQL_SCHEMA_LENGTH,
    RELEASE_REPO_SLUG_REGEX,
    RELEASE_SQL_SCHEMA_REGEX,
    RELEASE_GIT_TAG_PATTERN_REGEX,
    RELEASE_REPO_TYPES,
    RELEASE_PUBLISH_STRATEGIES,
    RELEASE_EDGE_HITL_MODES,
    RELEASE_BACKPORT_CATEGORIES,
    IsSafeRelativeContractPath,
    MjReleaseMetadataSyncSchema,
    MjReleaseTestSuitesSchema,
    MjReleaseCertificationSchema,
    MjReleaseHitlPolicySchema,
    MjReleasePublishSchema,
    MjReleaseBackportSchema,
    MjReleaseContractSchema,
    MjReleaseContractEmbeddedSchema,
    ValidateReleaseContractObject,
    ParseAndValidateReleaseContract,
    LoadReleaseContractFromFile,
    ResolveRepoReleaseContract,
} from './release/release-contract.js';
export type {
    MjReleaseContract,
    MjReleaseContractEmbedded,
    MjReleaseRepoType,
    MjReleasePublishStrategy,
    MjReleaseMetadataSyncConfig,
    MjReleaseCertificationConfig,
    MjReleasePublishConfig,
    MjReleaseBackportConfig,
    ReleaseContractSourceKind,
    ReleaseContractValidationResult,
} from './release/release-contract.js';
