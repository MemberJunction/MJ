/**
 * Install orchestrator for MJ Open Apps.
 *
 * Sequences the install flow, upgrade flow, and remove flow.
 * Each step is delegated to a specialized handler.
 */
import { join, relative } from 'node:path';
import { readdirSync, readFileSync, rmSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import type { AppInstallCallbacks, InstallOptions, UpgradeOptions, RemoveOptions, AppOperationResult, ErrorPhase, PassthroughInstallOptions, AppHookPayload, AppStatus, InstallAction, DependenciesFromHead } from '../types/open-app-types.js';
import type { MJAppManifest } from '../manifest/manifest-schema.js';
import { ParseAndValidateManifest, ParseManifestDependencies } from '../manifest/manifest-loader.js';
import { CheckDependencyVersionCompatibility, CheckMJVersionCompatibility, IsOnCompatibleMajorLine, IsValidUpgrade } from '../dependency/version-checker.js';
import { ResolveDependencyGraph } from '../dependency/dependency-graph-builder.js';
import type { ManifestFetcher, RootApp } from '../dependency/dependency-graph-builder.js';
import type { InstalledAppMap, DependencyValue } from '../dependency/dependency-resolver.js';
import type { GitHubClientOptions, ManifestFetchResult, MigrationDownloadResult } from '../github/github-client.js';
import { ResolveAppSource, SubpathFromLocator, type OpenAppSource, type SourceContext } from '../source/open-app-source.js';
import { IsLocalAppLocator, NormalizeAppSource } from '../source/local-app-source.js';
import semver from 'semver';
import { CheckCanMigrateAppSchema, CreateAppSchema, DropAppSchema, EnsurePostgreSQLAppSchemaPrivileges, SchemaExists, ValidateSchemaName, WithPostgreSQLAppSchemaRlsBypassCreate, MJ_APP_SCHEMA_PREFIX, type SchemaNameValidation, type SchemaOperationResult, type ValidateSchemaNameOptions } from './schema-manager.js';
import { RunFkGraphTeardown, BuildRootDoomedPredicate } from './entity-teardown.js';
import { OfferTemplateUser } from './template-user.js';
import { ExtractApplicationIds } from './migration-application-ids.js';
import { CleanupAppMetadataOverrides, HasAnyAppMetadataOverrides } from './metadata-override-cleanup.js';
import { CreateAppTempDir } from './temp-dir.js';
import { RunAppMigrations, type SkywayDatabaseConfig } from './migration-runner.js';
import {
  CatalogSnapshotTakenAfterPriorAttemptNote,
  TryBackfillNewlyAddedCatalogAgentAndSkillPermissions,
  TrySnapshotExistingCatalogAgentsAndSkills,
} from './catalog-permission-backfill.js';
import { AddAppPackages, RemoveAppPackages, RunPackageInstallAsync, BumpPrefixedDependencies, PreflightAppPackages, ListPackageStepFiles, type AppPackageGroups, type PackageManagerOptions, type PackageManagerType, type VersionStrategy, type WorkspaceTarget } from './package-manager.js';
import { RestoreFileSnapshot, SnapshotFiles } from './file-snapshot.js';
import { ResolveClientPackagePath } from './workspace-paths.js';
import { DiscoverHostInstalledApps } from './host-installed-apps.js';
import { CheckWorkspacePackages, DetectDevWorkspaceParent, DiscoverWorkspacePackages } from './workspace-packages.js';
import { BuildHookResolutionBases, ResolveHookModule } from './hook-module-resolver.js';
import { AddServerDynamicPackages, AddClientDynamicPackages, AddPublicPages, CheckPublicPageSlugConflicts, RemoveServerDynamicPackages, PruneDynamicPackagesNotInManifest, ToggleServerDynamicPackages, AddEntityPackageMapping, RemoveEntityPackageMapping, AddExcludeSchema, RemoveExcludeSchema } from './config-manager.js';
import { AngularConfigManager } from './angular-config-manager.js';
import { BaseEntity, DatabaseProviderBase, Metadata, RunPostMigrationTasks, RunView } from '@memberjunction/core';
import type { PostMigrationTrigger, UserInfo, IMetadataProvider, TransactionGroupBase } from '@memberjunction/core';
import { NormalizeUUID, EscapeSQLString } from '@memberjunction/global';
import type { MJEntityEntity, MJEntityFieldEntity, MJApplicationEntity } from '@memberjunction/core-entities';
import {
  RecordAppInstallation,
  RecordInstallHistoryEntry,
  RecordAppDependencies,
  DeleteAppDependencies,
  ReplaceAppDependenciesAtomically,
  SetAppStatus,
  FindInstalledApp,
  CheckSchemaSharedByOtherApps,
  type SchemaShareCheck,
  FindDependentApps,
  FindDependentAppRanges,
  ListInstalledApps,
  UpdateAppRecord,
  SetAppStep,
} from './history-recorder.js';
import { BuildManifestAppFields } from './manifest-app-fields.js';
import type { InstallStep, UpgradeStep, RemoveStep, InstalledAppInfo } from '../types/open-app-types.js';

/**
 * Ordered checkpoint sequences for the resumable phase of each action. `IsStepDone` tells the
 * caller whether a given step (or a later one) already completed on a prior, interrupted
 * attempt — read from `OpenApp.LastCompletedStep` — so the orchestrator can skip re-running it.
 */
const INSTALL_STEP_ORDER: InstallStep[] = ['RecordCreated', 'PackagesInstalled', 'ConfigUpdated', 'AngularExcludesUpdated', 'Finalized', 'HooksRun'];
const UPGRADE_STEP_ORDER: UpgradeStep[] = ['MigrationsApplied', 'PackagesInstalled', 'ConfigUpdated', 'AngularExcludesUpdated', 'RecordUpdated', 'HooksRun', 'DependenciesReplaced'];
const REMOVE_STEP_ORDER: RemoveStep[] = ['DbCleanupDone', 'FilesRemoved'];

/** Per-schema async lock tails serializing DB teardown decisions across RemoveApp calls in this process. */
const schemaTeardownLocks = new Map<string, Promise<void>>();

/**
 * Runs `work` exclusively for `schemaName` (case-insensitive) within this process. It does not
 * cover two `mj` processes: if both check before either writes its checkpoint, both keep the
 * schema, and removing either app again drops it.
 */
async function WithSchemaTeardownLock<T>(schemaName: string, work: () => Promise<T>): Promise<T> {
  const key = schemaName.toLowerCase();
  const previous = schemaTeardownLocks.get(key) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  const tail = previous.then(() => current);
  schemaTeardownLocks.set(key, tail);
  await previous;
  try {
    return await work();
  } finally {
    release();
    if (schemaTeardownLocks.get(key) === tail) {
      schemaTeardownLocks.delete(key);
    }
  }
}

function IsStepDone<T extends string>(order: readonly T[], checkpoint: string | null | undefined, step: T): boolean {
  if (!checkpoint) {
    return false;
  }
  const checkpointIndex = order.indexOf(checkpoint as T);
  const stepIndex = order.indexOf(step);
  // An unrecognized checkpoint value (e.g. from a future version) is treated as "not done" —
  // safer to redo a step than to wrongly skip one this build doesn't know about.
  return checkpointIndex >= 0 && checkpointIndex >= stepIndex;
}

/**
 * True when `checkpoint` is one of THIS operation's own step values. `LastCompletedStep`'s
 * vocabulary is shared across Install/Upgrade/Remove (e.g. 'PackagesInstalled' is a valid
 * checkpoint for both Install and Upgrade), so a checkpoint left behind by a different or
 * abandoned operation can pass `IsStepDone`'s "unrecognized → not done" check for THIS
 * operation's own steps while still being wrongly trusted later by some OTHER operation that
 * happens to recognize the same string. Callers use this to detect a foreign/stale checkpoint
 * and clear it before starting their own work, instead of just tolerating it silently — see the
 * cross-operation checkpoint contamination fix everywhere this is called.
 */
function IsOwnCheckpoint<T extends string>(order: readonly T[], checkpoint: string | null | undefined): checkpoint is T {
  return !!checkpoint && (order as readonly string[]).includes(checkpoint);
}

/**
 * Mutex guard: statuses in which an app is genuinely settled — no install/upgrade/remove is
 * mid-flight on this row. Every other status ('Installing', 'Upgrading', 'Removing', 'Error')
 * means SOME operation left the row in a non-final state, so a DIFFERENT operation must not be
 * allowed to start concurrently — it would race the in-flight one, corrupting Status/
 * LastCompletedStep or operating on half-written schema/config/package state.
 *
 * The gate deliberately does not apply to the operation that OWNS the in-flight status (e.g.
 * `RemoveApp` re-entering on `Status==='Removing'`, or `UpgradeApp` re-entering on
 * `Status==='Upgrading'`) — those are the resume paths implemented above, not a conflict.
 */
const SETTLED_STATUSES: ReadonlySet<AppStatus> = new Set(['Active', 'Disabled']);

/**
 * Builds the standard mutex-conflict error for Enable/Disable/Upgrade/Remove being invoked
 * while a DIFFERENT operation already has the app mid-flight.
 *
 * `action` drives the returned `AppOperationResult.Action` (constrained to the `InstallAction`
 * union recorded in history) and is also the default message verb. `displayVerb` overrides just
 * the message text — needed because Enable/Disable have no `InstallAction` value of their own
 * (there's no 'Enable'/'Disable' entry in that CHECK-constrained union) and pass `'Install'` for
 * `action`, which would otherwise read as "Cannot install 'foo'" for a disable/enable conflict.
 */
function BuildMutexConflictResult(action: InstallAction, appName: string, version: string, startTime: number, currentStatus: AppStatus, displayVerb?: string): AppOperationResult {
  const verb = displayVerb ?? action.toLowerCase();
  const guidance: Record<string, string> = {
    Installing: `finish it with 'mj app install <source>' (it will resume automatically)`,
    Upgrading: `finish it with 'mj app upgrade ${appName}' (it will resume automatically)`,
    Removing: `finish it with 'mj app remove ${appName}' (it will resume automatically)`,
    Error: `resolve it — 'mj app install <source>' to retry a failed install, 'mj app upgrade ${appName}' to retry a failed upgrade, or 'mj app remove ${appName}' to remove it`,
  };
  return BuildFailureResult(
    action,
    appName,
    version,
    'Schema',
    startTime,
    `Cannot ${verb} '${appName}' while it is '${currentStatus}' — another operation is still in progress or failed partway. ${guidance[currentStatus] ?? 'Resolve the in-progress operation first.'}`,
  );
}

/**
 * Error carrying the lifecycle {@link ErrorPhase} in which it occurred, so the top-level
 * install/upgrade/remove catch blocks can attribute the failure to the correct phase
 * (e.g. 'Hooks') instead of defaulting to 'Schema'.
 */
class OpenAppPhaseError extends Error {
  constructor(public readonly Phase: ErrorPhase, message: string) {
    super(message);
    this.name = 'OpenAppPhaseError';
  }
}

/**
 * Runtime context provided by the CLI to the orchestrator.
 * Contains all the external dependencies needed for the install flow.
 */
export interface OrchestratorContext extends PackageStepContext {
  /** MJ context user for entity operations (Metadata / RunView) */
  ContextUser: UserInfo;
  /** MJ database provider for schema DDL operations */
  DatabaseProvider: DatabaseProviderBase;
  /** Database config for Skyway */
  DatabaseConfig: SkywayDatabaseConfig;
}

/**
 * The part of {@link OrchestratorContext} the package step needs. Has no database members, so
 * {@link InstallAppPackages} and {@link UpgradeAppPackages} can run where no database exists
 * (for example a Docker build).
 */
export interface PackageStepContext {
  /** GitHub client options (auth token) */
  GitHubOptions: GitHubClientOptions;
  /** Absolute path to the monorepo root */
  RepoRoot: string;
  /** The current MJ version string */
  MJVersion: string;
  /** Progress callbacks */
  Callbacks?: AppInstallCallbacks;
  /** Path to server workspace relative to RepoRoot (default: 'packages/MJAPI') */
  ServerPackagePath?: string;
  /** Path to client workspace relative to RepoRoot (default: 'packages/MJExplorer') */
  ClientPackagePath?: string;
  /** Package manager to use (default: auto-detected from lockfile) */
  PackageManager?: PackageManagerType;
  /** Version strategy for deps: 'semver' | 'catalog' | 'workspace' | 'auto' (default: 'auto') */
  VersionStrategy?: VersionStrategy;
  /** Additional workspace targets beyond the default server/client pair */
  AdditionalTargets?: WorkspaceTarget[];
  /** MJ core schema name. Used to resolve `${mjSchema}` placeholder in app migrations. Defaults to '__mj'. */
  MJCoreSchema?: string;
  /** Extra user placeholders merged into the Skyway Placeholders map for migration SQL substitution. */
  MigrationPlaceholders?: Record<string, string>;
}

// ─────────────────────────────────────────────────────────────────────────────
// INSTALL FLOW
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Executes the full install flow for an Open App.
 *
 * Every capability block is optional and additive: an app may extend MJ via a schema,
 * metadata, packages, any combination, or be manifest-only. Each step below is gated on
 * its block being present, so a manifest-only app simply records itself and finishes. The
 * persisted `MJ: Open Apps.ManifestJSON` is the source of truth re-read by upgrade/remove.
 *
 * Steps (each no-ops when its block is absent):
 * 1.  Fetch manifest from the app's source (see {@link ResolveAppSource})
 * 2.  Validate manifest (Zod)
 * 3.  Validate MJ version compatibility
 * 4.  Resolve the FULL transitive dependency graph (fetch every dependency's
 *     manifest, detect cross-repo cycles, topologically sort) — skipped when
 *     this call is itself a pre-resolved member of a parent's graph
 * 5.  Install dependencies in leaf-first order (each via _skipDependencyResolution)
 * 6.  Check schema (no collision)
 * 7.  Create schema
 * 8.  Run migrations (Skyway - DDL + metadata DML)
 * 9.  Record installation with 'Installing' status
 * 10. Update package.json files
 * 11. Run npm install
 * 12. Update server + client config (dynamicPackages.server/.client in mj.config.cjs;
 *     client imports are materialized into MJExplorer's manifest at its next prebuild)
 * 13. Update angular.json prebundle excludes (prevents Vite singleton duplication)
 * 14. Execute hooks (postInstall)
 * 15. Finalize status to 'Active'
 *
 * `PackagesOnly` runs steps 1-5 and 10-13 through {@link InstallAppPackages}, with no database.
 * `DatabaseOnly` skips the package checks and steps 10-13. The two cannot be combined.
 */
export async function InstallApp(options: InstallOptions, context: OrchestratorContext): Promise<AppOperationResult> {
  const startTime = Date.now();
  const modeError = ValidateInstallModes(options);
  if (modeError) {
    return BuildFailureResult('Install', options.Source, '', 'Schema', startTime, modeError);
  }
  if (options.PackagesOnly) {
    return InstallAppPackages(options, context);
  }

  const { Callbacks } = context;
  const installMutatedEntities = new Set<string>();
  const preCatalogSnapshot = await TrySnapshotExistingCatalogAgentsAndSkills(
    context.DatabaseProvider,
    context.ContextUser,
    (msg) => Callbacks?.OnWarn?.('Permissions', msg),
  );
  let createdAppId: string | undefined;
  let manifest: MJAppManifest | undefined;
  // Downloaded before migrations run so a rollback needs no network (#3506); removed in `finally`.
  let teardownScripts: TeardownScripts | undefined;

  try {
    // Steps 1-3: Fetch and validate the manifest, then check MJ compatibility
    const prepared = await PrepareInstall(options, context, startTime);
    if ('Failure' in prepared) {
      return prepared.Failure;
    }
    manifest = prepared.Manifest;
    const { AppSource: appSource, PackageVersion: effectivePackageVersion, VersionStrategy: effectiveVersionStrategy, ExplicitRef: explicitRef, ResolvedCommitSha: resolvedCommitSha } = prepared;

    // The database step installs no packages, so it skips the package checks.
    let workspacePackageNames: ReadonlySet<string> | undefined;
    if (!options.DatabaseOnly) {
      const packageCheck = await CheckInstallPackages(options, prepared, context, startTime);
      if ('Failure' in packageCheck) {
        return packageCheck.Failure;
      }
      workspacePackageNames = packageCheck.WorkspacePackageNames;
    }

    // Before any database or file change: another installed app may own one of this app's public page slugs.
    const slugCheck = CheckPublicPageSlugConflicts(context.RepoRoot, manifest, context.ServerPackagePath);
    if (!slugCheck.Success) {
      return BuildFailureResult('Install', manifest.name, manifest.version, 'Config', startTime, slugCheck.ErrorMessage ?? 'Public page slug conflict');
    }

    // Steps 4-5: Resolve the full transitive dependency graph and install members
    // in leaf-first order. Skipped when this call is itself a pre-resolved member
    // of a parent's graph (the parent already resolved and installed our deps).
    if (!options._skipDependencyResolution) {
      const depsError = await ResolveAndInstallDependencies(manifest, context, appSource, options, {
        DepRef: options.DepRef?.trim() || explicitRef,
        WorkspacePackageNames: workspacePackageNames,
        ListInstalledApps: () => ListInstalledApps(context.ContextUser),
        Install: (depOptions) => InstallApp(depOptions, context),
      });
      if (depsError) {
        return BuildFailureResult('Install', manifest.name, manifest.version, 'Schema', startTime, depsError);
      }
    }

    // Check for prior installation (e.g. previously removed app, or a crashed/failed
    // install of the SAME version still in flight)
    const existingApp = await FindInstalledApp(context.ContextUser, manifest.name);
    // Reinstallable = a previously 'Removed' app, OR a half-installed 'Error' app (a
    // failed prior install left it Error; `mj app upgrade` won't recover it, so a
    // reinstall must be allowed instead of dead-ending the user) — B17.
    const isReinstall = existingApp != null && (existingApp.Status === 'Removed' || existingApp.Status === 'Error');
    // Resumable = a prior install of the SAME version is still 'Installing' (the process
    // crashed or was killed mid-install). A version mismatch means the caller is trying to
    // install a DIFFERENT version while one is still mid-flight — that's a real conflict
    // (finish or clean up the in-flight one first), not a resume, so it falls through to
    // the "already installed" error below like any other in-flight status.
    const isResume = existingApp != null && existingApp.Status === 'Installing' && existingApp.Version === manifest.version;
    if (existingApp && !isReinstall && !isResume) {
      // Actionable per status: 'Active'/'Disabled' → upgrade is the right tool; 'Upgrading'/
      // 'Removing' → a DIFFERENT operation currently owns the row (this can legitimately happen
      // now that ResolveDependencyChain re-queues a dependency stuck at any non-Active/Disabled
      // status, including 'Upgrading' — loud beats the old silent skip, but the message should
      // say what to do, not just that it's blocked) — mirrors BuildMutexConflictResult's guidance.
      const guidance: Record<string, string> = {
        Active: `Use 'mj app upgrade ${manifest.name}' to update it.`,
        Disabled: `Use 'mj app upgrade ${manifest.name}' to update it.`,
        Upgrading: `An upgrade is already in progress — finish it with 'mj app upgrade ${manifest.name}' (it will resume automatically), then re-run this install if still needed.`,
        Removing: `A removal is already in progress — finish it with 'mj app remove ${manifest.name}' (it will resume automatically), then re-run this install once it's fully removed.`,
      };
      return BuildFailureResult(
        'Install',
        manifest.name,
        manifest.version,
        'Schema',
        startTime,
        `App '${manifest.name}' is already installed with status '${existingApp.Status}'. ${guidance[existingApp.Status] ?? `Resolve the '${existingApp.Status}' state first.`}`,
      );
    }

    // The earliest checkpoint written is 'RecordCreated' (nothing to attach a checkpoint to
    // before the OpenApp row exists — see the InstallStep doc comment). So any non-null
    // checkpoint means the DB phase (schema + migrations + RecordInstallationAtomically)
    // already completed successfully; re-running it would duplicate the dependency rows
    // RecordAppDependencies inserts. A null checkpoint on a resumable row means the crash
    // happened before RecordCreated, so a full restart of the DB phase is correct — it's
    // cheap (schema creation reuses an existing schema; Skyway only applies new migrations).
    const resumeCheckpoint = isResume ? (existingApp!.LastCompletedStep ?? null) : null;
    const phase1Complete = isResume && resumeCheckpoint != null;
    if (isResume) {
      Callbacks?.OnProgress?.(
        'Resume',
        `Resuming install of ${manifest.name} v${manifest.version}${resumeCheckpoint ? ` from step '${resumeCheckpoint}'` : ''}...`,
      );
    }

    // ── PHASE 1: Database operations (rollbackable) ──────────────
    let schemaCreated = false;

    if (phase1Complete) {
      createdAppId = existingApp!.ID;
    } else {
      Callbacks?.OnProgress?.('Install', `Installing ${manifest.name} v${manifest.version}...`);

      // Not resuming our own in-flight install (a fresh install, or a reinstall of a Removed/
      // Error app) — any leftover checkpoint on this row belongs to a different operation
      // (Upgrade/Remove) or an abandoned prior attempt, and must not survive into this fresh
      // attempt: a LATER operation could otherwise wrongly trust it, since checkpoint step
      // names are shared across Install/Upgrade (e.g. 'PackagesInstalled') — cross-operation
      // checkpoint contamination.
      if (existingApp?.LastCompletedStep) {
        await SetAppStep(context.ContextUser, existingApp.ID, null);
      }

      // Steps 6-7: Schema
      if (manifest.schema) {
        const schemaResult = await HandleSchemaCreation(manifest, context, {
          IsReinstall: isReinstall || isResume,
          AllowDoubleUnderscore: options.AllowDoubleUnderscoreSchema === true,
          ThisAppId: existingApp?.ID ?? '',
        });
        if (!schemaResult.Success) {
          return BuildFailureResult('Install', manifest.name, manifest.version, 'Schema', startTime, schemaResult.ErrorMessage ?? 'Schema creation failed');
        }
        // Roll back only a schema WE actually created this run (not a reused/adopted one).
        // Pre-fix this used `!isReinstall`, leaking a freshly-created schema when a removed
        // app's schema had been dropped and was recreated on reinstall (B18).
        schemaCreated = schemaResult.Created === true;

        // Persist the case-stable canonical schema name so entity ClassName/CodeName and
        // GraphQL type names keep their PascalCase prefix on PostgreSQL (where the physical
        // schema is folded to lowercase). Idempotent UPDATE keyed on the physical name —
        // a no-op until the SchemaInfo row exists (created out-of-band by CodeGen's
        // spUpdateSchemaInfoFromDatabase), which then backfills the value catalog-only.
        // Best-effort: a failure here must not fail the install (the canonical name is a
        // codegen-time naming concern, recoverable on the next codegen pass).
        await PersistCanonicalSchemaName(manifest, context);
      }

      // Step 8: Run migrations
      if (manifest.migrations && manifest.schema) {
        if (schemaCreated) {
          teardownScripts = await PrefetchTeardownScripts(manifest, context, appSource);
        }
        const migrationResult = await HandleMigrations(manifest, context, appSource);
        if (!migrationResult.Success) {
          await CompensateSchemaOnFailure(manifest, context, schemaCreated, options.AllowDoubleUnderscoreSchema === true, Callbacks, appSource, teardownScripts);
          return BuildFailureResult('Install', manifest.name, manifest.version, 'Migration', startTime, migrationResult.ErrorMessage ?? 'Migration failed');
        }
        await ExecutePostMigrationTasksSafe(context, 'open-app-install', manifest.name, manifest.schema.name, options.Verbose, installMutatedEntities);
      }

      // Step 9: Record installation with 'Installing' status
      Callbacks?.OnProgress?.('Record', 'Recording app installation...');
      const recordResult = await RecordInstallationAtomically(context.ContextUser, manifest, Callbacks, undefined, appSource);
      if (!recordResult.Success) {
        await CompensateSchemaOnFailure(manifest, context, schemaCreated, options.AllowDoubleUnderscoreSchema === true, Callbacks, appSource, teardownScripts);
        return BuildFailureResult('Install', manifest.name, manifest.version, 'Record', startTime, recordResult.ErrorMessage ?? 'Failed to record installation');
      }
      createdAppId = recordResult.AppId;
      await SetAppStep(context.ContextUser, createdAppId!, 'RecordCreated');
    }

    // ── PHASE 2: File operations (after all DB work succeeds) ────
    // The database step changes no files and writes none of their checkpoints, so a later
    // resume or full install still runs them.
    let npmInstallWarning: string | undefined;
    if (!options.DatabaseOnly) {
      Callbacks?.OnProgress?.('Config', 'Updating configuration files...');

      // Steps 10-11: Packages
      if (!IsStepDone(INSTALL_STEP_ORDER, resumeCheckpoint, 'PackagesInstalled')) {
        const pkgResult = await HandlePackageInstallation(manifest, context, effectivePackageVersion, effectiveVersionStrategy, options.Verbose, undefined, workspacePackageNames);
        if (!pkgResult.Success) {
          if (pkgResult.PackageJsonUpdated) {
            // package.json was updated successfully but `npm install` failed (e.g., missing npm auth).
            // Continue with the rest of the install — the user can run `npm install` manually once
            // they fix their npm credentials. Deliberately NOT checkpointed: this is a soft-success
            // for THIS attempt, but a resumed retry should re-attempt npm install (the user may have
            // fixed their npm auth by then) rather than skip straight past it — skipping here was the
            // bug that let a resume finalize 'Active' with dependencies never actually resolved.
            npmInstallWarning = pkgResult.ErrorMessage;
            Callbacks?.OnWarn?.('Packages', DescribeUnresolvedPackages(manifest.name, 'added', pkgResult.ErrorMessage));
          } else {
            await SetAppStatus(context.ContextUser, createdAppId!, 'Error');
            await RecordFailureHistory(context.ContextUser, createdAppId!, 'Install', manifest, 'Packages', pkgResult.ErrorMessage ?? 'Package installation failed', startTime);
            return BuildFailureResult('Install', manifest.name, manifest.version, 'Packages', startTime, pkgResult.ErrorMessage ?? 'Package installation failed');
          }
        } else {
          await SetAppStep(context.ContextUser, createdAppId!, 'PackagesInstalled');
        }
      }

      // Step 12: Update server config
      if (!IsStepDone(INSTALL_STEP_ORDER, resumeCheckpoint, 'ConfigUpdated')) {
        const configResult = HandleServerConfig(manifest, context, { ExcludeSchema: true });
        if (!configResult.Success) {
          await SetAppStatus(context.ContextUser, createdAppId!, 'Error');
          await RecordFailureHistory(context.ContextUser, createdAppId!, 'Install', manifest, 'Config', configResult.ErrorMessage ?? 'Config update failed', startTime);
          return BuildFailureResult('Install', manifest.name, manifest.version, 'Config', startTime, configResult.ErrorMessage ?? 'Config update failed');
        }
        if (!npmInstallWarning) {
          await SetAppStep(context.ContextUser, createdAppId!, 'ConfigUpdated');
        }
      }

      // Step 13: Update angular.json prebundle excludes
      if (!IsStepDone(INSTALL_STEP_ORDER, resumeCheckpoint, 'AngularExcludesUpdated')) {
        HandleAngularPrebundleExcludes(manifest, context);
        if (!npmInstallWarning) {
          await SetAppStep(context.ContextUser, createdAppId!, 'AngularExcludesUpdated');
        }
      }
    }

    // Step 14: Finalize status. If `npm install` failed (deps unresolved), finalize as
    // 'Disabled' rather than 'Active' — otherwise the app is advertised as healthy while
    // its packages can't be imported. When Disabled, also flip the app's dynamicPackages
    // entries to Enabled:false so `mj codegen manifest --open-app-client-bootstrap` emits
    // commented-out client imports (a static import of an uninstalled package would break
    // the MJExplorer build) and the server loader skips it until `mj app enable` (B15).
    //
    // A resumed run that skipped the Packages step (because it was already checkpointed on
    // a prior attempt) has no way to know whether THAT attempt hit the npm-install warning
    // path — so `npmInstallWarning` stays undefined here and finalStatus falls back to
    // 'Active'. This matches the intent: a resumable checkpoint is only written on outright
    // step *success*, and the npm-warning path is a deliberate soft-success (continue
    // installing), not a checkpointed failure — so by the time a resume reaches this point,
    // treating the app as ready to finalize Active is correct.
    Callbacks?.OnProgress?.('Record', 'Finalizing installation...');
    const finalStatus = npmInstallWarning ? 'Disabled' : 'Active';
    await SetAppStatus(context.ContextUser, createdAppId!, finalStatus);
    if (finalStatus !== 'Active') {
      // Array-agnostic by AppName — sweeps the server, client and publicPages arrays.
      ToggleServerDynamicPackages(context.RepoRoot, manifest.name, false, context.ServerPackagePath);
    }
    await SetAppStep(context.ContextUser, createdAppId!, 'Finalized');

    // Step 16: Execute hooks
    if (!IsStepDone(INSTALL_STEP_ORDER, resumeCheckpoint, 'HooksRun')) {
      if (manifest.hooks?.postInstall) {
        Callbacks?.OnProgress?.('Hooks', 'Running postInstall hook...');
        await ExecuteHook(manifest.hooks.postInstall, context.RepoRoot);
      }
      // Step 16b: Execute in-process postInstall module hook (interactive, DB-aware setup wizard)
      if (manifest.hooks?.postInstallModule) {
        Callbacks?.OnProgress?.('Hooks', `Running postInstall module '${manifest.hooks.postInstallModule}'...`);
        const appInfo = await FindInstalledApp(context.ContextUser, manifest.name);
        await ExecuteHookModule(manifest.hooks.postInstallModule, {
          App: appInfo!,
          RepoRoot: context.RepoRoot,
          Provider: context.DatabaseProvider,
          ContextUser: context.ContextUser,
          Callbacks: context.Callbacks,
          Manifest: manifest,
        }, context, manifest);
      }
      // Step 16c: Offer the app's template user to the installer (never fatal).
      if (manifest.templateUser) {
        Callbacks?.OnProgress?.('Template User', `Setting up ${manifest.displayName}'s template user...`);
        await OfferTemplateUser(manifest, context);
      }
      if (manifest.hooks?.postInstall || manifest.hooks?.postInstallModule) {
        await ExecutePostMigrationTasksSafe(context, 'open-app-install', manifest.name, manifest.schema?.name, options.Verbose, installMutatedEntities);
      }
      await SetAppStep(context.ContextUser, createdAppId!, 'HooksRun');
    }

    // Never fails the install: problems come back as warnings for the result.
    const permissionWarnings = await TryBackfillNewlyAddedCatalogAgentAndSkillPermissions(
      context.DatabaseProvider,
      preCatalogSnapshot,
      context.ContextUser,
      (msg) => Callbacks?.OnWarn?.('Permissions', msg),
      CatalogSnapshotTakenAfterPriorAttemptNote(isResume || existingApp?.Status === 'Error', manifest.name),
    );

    // The install is complete (status is already 'Active'/'Disabled'). Clear the resume
    // checkpoint now that there's nothing left to resume, then write the audit history
    // entry. The history entry is an audit record — a failure to write it must NOT throw
    // into the outer catch and downgrade a fully-successful install to 'Error' (B31).
    // Best-effort only.
    await SetAppStep(context.ContextUser, createdAppId!, null);
    const refNote = explicitRef
      ? ` (from ref '${explicitRef}'${resolvedCommitSha ? ` @ ${resolvedCommitSha.slice(0, 7)}` : ''})`
      : '';
    try {
      await RecordInstallHistoryEntry(context.ContextUser, createdAppId!, 'Install', manifest, {
        Success: true,
        DurationSeconds: GetDurationSeconds(startTime),
        StartedAt: new Date(startTime),
        EndedAt: new Date(),
        Summary: isResume
          ? `Initial installation${refNote} (resumed after a prior interrupted attempt)`
          : `Initial installation${refNote}`,
      });
    } catch (histErr: unknown) {
      Callbacks?.OnWarn?.('Record', `App installed, but the history audit entry could not be written: ${histErr instanceof Error ? histErr.message : String(histErr)}`);
    }

    if (npmInstallWarning) {
      // The app is recorded but left Disabled — saying "Successfully installed" here hid the
      // one thing the user still has to do before the app works.
      Callbacks?.OnWarn?.('Install', `Installed ${manifest.name} v${manifest.version}${refNote}, but it is Disabled until its packages install — see the Packages warning above.`);
    } else {
      Callbacks?.OnSuccess?.('Install', `Successfully installed ${manifest.name} v${manifest.version}${refNote}`);
    }

    // The summary must reflect what's actually left to do, or 'Active' overstates readiness.
    // A schema-bearing app ships its entity metadata in its migrations and its entity classes in
    // its npm packages, and HandleServerConfig has just excluded its schema from the host's
    // CodeGen — so no CodeGen step is left; telling the operator to run one was wrong (#4238).
    let summary: string;
    if (npmInstallWarning) {
      summary = `App installed but left DISABLED — npm install failed, so its packages are not resolved. package.json and config were updated; log in to npm ('npm login') or fix your .npmrc, run 'npm install', then 'mj app enable ${manifest.name}'.`;
    } else if (manifest.schema) {
      summary = `App installed. Its schema, tables and entity metadata ship in its migrations, and its entity classes in its npm packages — the host's CodeGen deliberately skips this schema. Restart MJAPI and rebuild MJExplorer to activate.`;
    } else {
      summary = 'App installed successfully. Restart MJAPI and rebuild MJExplorer to activate.';
    }

    return {
      Success: true,
      Action: 'Install',
      AppName: manifest.name,
      Version: manifest.version,
      DurationSeconds: GetDurationSeconds(startTime),
      Summary: summary,
      MutatedEntityNames: Array.from(installMutatedEntities),
      Status: finalStatus,
      ...(npmInstallWarning ? { PackageInstallFailed: true } : {}),
      ...(permissionWarnings.length > 0 ? { Warnings: permissionWarnings } : {}),
    };
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    const phase: ErrorPhase = error instanceof OpenAppPhaseError ? error.Phase : 'Schema';
    if (createdAppId && manifest) {
      try {
        await RecordFailureHistory(context.ContextUser, createdAppId, 'Install', manifest, phase, message, startTime);
        await SetAppStatus(context.ContextUser, createdAppId, 'Error');
      } catch {
        /* best effort */
      }
    }
    Callbacks?.OnError?.('Install', message);
    return BuildFailureResult('Install', options.Source, '', phase, startTime, message);
  } finally {
    ReleaseTeardownScripts(teardownScripts, context);
  }
}

/**
 * Runs only the package step of an install, for the app and every dependency app: add the npm
 * packages to the workspaces, run the package install, write `mj.config.cjs` (dynamic packages,
 * entity package mapping, excluded schema, public pages) and update `angular.json`.
 *
 * Opens no database connection: there is no "already installed" check, no schema, no migrations,
 * no Open App records, no hooks and no template-user step. Every app is treated as a fresh install
 * of its packages, and dependencies are read from their manifests only (no installed apps).
 * Finish the install later with {@link InstallApp} and `DatabaseOnly`.
 */
export async function InstallAppPackages(options: InstallOptions, context: PackageStepContext): Promise<AppOperationResult> {
  const startTime = Date.now();
  if (options.DatabaseOnly) {
    return BuildFailureResult('Install', options.Source, '', 'Packages', startTime, 'The package step cannot run with DatabaseOnly. Use InstallApp with DatabaseOnly for the database step.');
  }
  try {
    const prepared = await PrepareInstall(options, context, startTime);
    if ('Failure' in prepared) {
      return prepared.Failure;
    }
    const manifest = prepared.Manifest;
    const packageCheck = await CheckInstallPackages(options, prepared, context, startTime);
    if ('Failure' in packageCheck) {
      return packageCheck.Failure;
    }
    const slugCheck = CheckPublicPageSlugConflicts(context.RepoRoot, manifest, context.ServerPackagePath);
    if (!slugCheck.Success) {
      return BuildFailureResult('Install', manifest.name, manifest.version, 'Config', startTime, slugCheck.ErrorMessage ?? 'Public page slug conflict');
    }
    if (!options._skipDependencyResolution) {
      const depsError = await ResolveAndInstallDependencies(manifest, context, prepared.AppSource, options, {
        DepRef: options.DepRef?.trim() || prepared.ExplicitRef,
        WorkspacePackageNames: packageCheck.WorkspacePackageNames,
        ListInstalledApps: async () => [],
        Install: (depOptions) => InstallAppPackages(depOptions, context),
      });
      if (depsError) {
        return BuildFailureResult('Install', manifest.name, manifest.version, 'Packages', startTime, depsError);
      }
    }
    return await RunPackageStepOnly(manifest, context, prepared, packageCheck.WorkspacePackageNames, options.Verbose, startTime);
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    context.Callbacks?.OnError?.('Install', message);
    return BuildFailureResult('Install', options.Source, '', 'Packages', startTime, message);
  }
}

/** Returns an error message when the install options ask for both the package and the database step only. */
function ValidateInstallModes(options: InstallOptions): string | undefined {
  if (options.PackagesOnly && options.DatabaseOnly) {
    return 'PackagesOnly and DatabaseOnly cannot be used together. Omit both to run the full install.';
  }
  return undefined;
}

/** A failed install step, carrying the result to return. */
interface InstallStepFailure {
  Success: false;
  Failure: AppOperationResult;
}

/** Wraps a failure result for the install step helpers. */
function Fail(failure: AppOperationResult): InstallStepFailure {
  return { Success: false, Failure: failure };
}

/** A manifest that passed install steps 1-3, with the source and the package version and strategy the install writes. */
interface PreparedInstall {
  Success: true;
  Manifest: MJAppManifest;
  AppSource: OpenAppSource;
  PackageVersion: string;
  VersionStrategy: VersionStrategy | undefined;
  /** The trimmed `Ref` option, when set. */
  ExplicitRef: string | undefined;
  /** The commit the explicit ref points to, when the source reports it. */
  ResolvedCommitSha: string | undefined;
}

/**
 * Install steps 1-3: resolves the app's source, validates an explicit ref or version (or selects
 * the latest compatible published version), fetches and validates the manifest, and checks MJ
 * version compatibility.
 */
async function PrepareInstall(options: InstallOptions, context: PackageStepContext, startTime: number): Promise<PreparedInstall | InstallStepFailure> {
  const { Callbacks } = context;
  // In-repo subpath for multi-app repos. Explicit option wins; otherwise derive it
  // from the Source URL (e.g. `.../Integrations/CRM/HubSpot`). undefined = repo root.
  const subpath = options.Subpath ?? SubpathFromLocator(options.Source);
  const explicitRef = options.Ref?.trim() || undefined;

  const isLocalSource = IsLocalAppLocator(options.Source);
  if (explicitRef && options.Version) {
    return Fail(BuildFailureResult(
      'Install',
      options.Source,
      '',
      'Schema',
      startTime,
      '--ref and --version cannot be used together. Pass --ref <branch|tag|sha> to install from a git ref, or --version <semver> to install a published release.',
    ));
  }
  if (explicitRef && isLocalSource) {
    return Fail(BuildFailureResult(
      'Install',
      options.Source,
      '',
      'Schema',
      startTime,
      '--ref cannot be used with a local folder source. Local folders always install from the files on disk.',
    ));
  }

  const source = ResolveAppSource(options.Source, {
    GitHubOptions: context.GitHubOptions,
    Subpath: subpath,
    RepoRoot: context.RepoRoot,
    ...(explicitRef ? { Ref: explicitRef } : {}),
  });

  const isExplicitHead = !isLocalSource && !explicitRef && options.Version?.toUpperCase() === 'HEAD';
  const explicitVersion = isExplicitHead ? undefined : options.Version;
  const manifestCache = new Map<string, ManifestFetchResult>();

  let resolvedVersion: string | undefined;
  let resolvedCommitSha: string | undefined;
  let fetchResult: ManifestFetchResult;

  if (explicitRef) {
    // Step 1a: Validate that the requested git ref (branch, tag, or commit SHA) exists
    Callbacks?.OnProgress?.('Fetch', `Validating git ref '${explicitRef}'...`);
    if (source.ValidateRef) {
      const refResult = await source.ValidateRef(explicitRef);
      if (!refResult.Exists) {
        return Fail(BuildFailureResult('Install', options.Source, '', 'Schema', startTime, refResult.ErrorMessage ?? `Git ref '${explicitRef}' not found`));
      }
      resolvedCommitSha = refResult.CommitSha;
    }
    // Step 1b: Fetch manifest directly from the requested git ref
    Callbacks?.OnProgress?.('Fetch', `Fetching manifest from ${options.Source} at ref '${explicitRef}'...`);
    fetchResult = await FetchManifestCached(source, undefined, manifestCache);
  } else if (explicitVersion) {
    // Step 1a: If an explicit version was requested, validate that the source publishes it
    Callbacks?.OnProgress?.('Fetch', `Validating version tag v${explicitVersion.replace(/^v/, '')} exists...`);
    const tagResult = await source.ValidateVersion(explicitVersion);
    if (!tagResult.Exists) {
      return Fail(BuildFailureResult('Install', options.Source, '', 'Schema', startTime, tagResult.ErrorMessage ?? `Version ${explicitVersion} not found`));
    }
    // Step 1b: Fetch manifest (from the app's subpath when this is a multi-app repo)
    Callbacks?.OnProgress?.('Fetch', `Fetching manifest from ${options.Source}...`);
    fetchResult = await FetchManifestCached(source, explicitVersion, manifestCache);
  } else if (isLocalSource || isExplicitHead) {
    // Local folder or explicit `--version HEAD`: read default branch / local folder directly
    Callbacks?.OnProgress?.('Fetch', `Fetching manifest from ${options.Source}...`);
    fetchResult = await source.FetchManifest(undefined);
  } else {
    // Step 1: Remote source with no `--version` — never default to HEAD; resolve the latest MJ-compatible published release/tag
    Callbacks?.OnProgress?.('Fetch', `Resolving latest compatible version from ${options.Source}...`);
    const selection = await SelectCompatiblePublishedVersion({
      Source: source,
      MJVersion: context.MJVersion,
      ManifestCache: manifestCache,
    });
    if (!selection.Version || !selection.ManifestJSON) {
      return Fail(BuildFailureResult('Install', options.Source, '', 'Schema', startTime, selection.ErrorMessage ?? 'Failed to resolve a compatible published version'));
    }
    resolvedVersion = selection.Version;
    fetchResult = { Success: true, ManifestJSON: selection.ManifestJSON };
  }

  if (!fetchResult.Success || !fetchResult.ManifestJSON) {
    return Fail(BuildFailureResult('Install', options.Source, '', 'Schema', startTime, fetchResult.ErrorMessage ?? 'Failed to fetch manifest'));
  }

  // Step 2: Validate manifest
  Callbacks?.OnProgress?.('Validate', 'Validating manifest...');
  const parseResult = ParseAndValidateManifest(fetchResult.ManifestJSON);
  if (!parseResult.Success || !parseResult.Manifest) {
    return Fail(BuildFailureResult('Install', options.Source, '', 'Schema', startTime, `Invalid manifest: ${parseResult.Errors?.join(', ')}`));
  }
  const manifest = parseResult.Manifest;
  const rawAppSource = source.ForManifest(manifest);

  // When a published version was requested or resolved, use that version for package pins
  // (not the manifest's version field, which may be a base version like "1.0.0").
  // Switch to 'exact' version strategy when an explicit version was requested so packages
  // are pinned without ^ prefix. A source that requires a strategy (a local folder: 'workspace')
  // overrides both.
  const targetVersion = explicitVersion ?? resolvedVersion;
  const effectivePackageVersion = targetVersion ? targetVersion.replace(/^v/, '') : manifest.version;
  const effectiveSqlVersion = isExplicitHead || Boolean(explicitRef) ? undefined : effectivePackageVersion;
  const appSource = PinSqlSourceVersion(rawAppSource, effectiveSqlVersion);
  const effectiveVersionStrategy: VersionStrategy | undefined = appSource.PackageVersionStrategy ?? (explicitVersion ? 'exact' : context.VersionStrategy);

  // Step 3: Validate MJ compatibility
  Callbacks?.OnProgress?.('Validate', 'Checking MJ version compatibility...');
  const compatResult = CheckMJVersionCompatibility(context.MJVersion, manifest.mjVersionRange);
  if (!compatResult.Compatible) {
    if (explicitRef && IsOnCompatibleMajorLine(context.MJVersion, manifest.mjVersionRange)) {
      Callbacks?.OnWarn?.(
        'Validate',
        `App '${manifest.name}' at ref '${explicitRef}' (v${manifest.version}) declares mjVersionRange '${manifest.mjVersionRange}', ` +
        `which does not strictly match MJ ${context.MJVersion} (${compatResult.Message ?? 'Incompatible MJ version'}), ` +
        `but matches the major release line — continuing because --ref was specified.`,
      );
    } else {
      return Fail(BuildFailureResult(
        'Install',
        manifest.name,
        manifest.version,
        'Schema',
        startTime,
        `App '${manifest.name}' (v${effectivePackageVersion}) is not compatible with MJ ${context.MJVersion}: ${compatResult.Message ?? 'Incompatible MJ version'}`,
      ));
    }
  }

  return {
    Success: true,
    Manifest: manifest,
    AppSource: appSource,
    PackageVersion: effectivePackageVersion,
    VersionStrategy: effectiveVersionStrategy,
    ExplicitRef: explicitRef,
    ResolvedCommitSha: resolvedCommitSha,
  };
}

/** The result of {@link CheckInstallPackages}: the local workspace package names to install as `workspace:*`. */
interface CheckedInstallPackages {
  Success: true;
  WorkspacePackageNames: ReadonlySet<string> | undefined;
}

/**
 * Package checks that run before any database or file change: local workspace package discovery,
 * the workspace check for a local folder source, and the npm registry preflight.
 */
async function CheckInstallPackages(
  options: InstallOptions,
  prepared: PreparedInstall,
  context: PackageStepContext,
  startTime: number,
): Promise<CheckedInstallPackages | InstallStepFailure> {
  const { Manifest: manifest, AppSource: appSource, PackageVersion: effectivePackageVersion, VersionStrategy: effectiveVersionStrategy } = prepared;

  // Discover locally-present workspace packages when `--local-workspace` is enabled or when
  // running inside a joined `mj dev workspace`. Matching packages install as `workspace:*`
  // and skip the npm registry preflight, while external packages still undergo preflight.
  const localWorkspaceResult = await ResolveLocalWorkspacePackageSet(options, manifest, effectiveVersionStrategy, context);
  if (!localWorkspaceResult.Success) {
    return Fail(BuildFailureResult('Install', manifest.name, manifest.version, 'Packages', startTime, localWorkspaceResult.ErrorMessage ?? 'Workspace package discovery failed'));
  }
  const workspacePackageNames = localWorkspaceResult.Names;

  // Before any database or file change: an npm auth failure or an unpublished package stops here (#3796).
  const workspaceCheck = await CheckSourceWorkspacePackages(manifest, context, appSource);
  if (!workspaceCheck.Success) {
    return Fail(BuildFailureResult('Install', manifest.name, manifest.version, 'Packages', startTime, workspaceCheck.ErrorMessage ?? 'Workspace package check failed'));
  }
  const preflight = await PreflightManifestPackages(manifest, context, effectivePackageVersion, effectiveVersionStrategy, workspacePackageNames);
  if (!preflight.Success) {
    return Fail(BuildFailureResult('Install', manifest.name, manifest.version, 'Packages', startTime, preflight.ErrorMessage ?? 'Package preflight failed'));
  }

  return { Success: true, WorkspacePackageNames: workspacePackageNames };
}

/** Inputs to {@link ResolveAndInstallDependencies}. */
interface DependencyInstallInput {
  /** Git ref tried first for each dependency (`--dep-ref`, else `--ref`). */
  DepRef: string | undefined;
  /** Local workspace package names passed on to each dependency install. */
  WorkspacePackageNames: ReadonlySet<string> | undefined;
  /** Reads the installed apps that may satisfy a dependency. */
  ListInstalledApps: () => Promise<InstalledAppInfo[]>;
  /** Installs one dependency. */
  Install: (options: InstallOptions) => Promise<AppOperationResult>;
}

/**
 * Install steps 4-5: resolves the full transitive dependency graph and installs each missing
 * dependency in leaf-first order. Returns an error message on failure, otherwise undefined.
 */
async function ResolveAndInstallDependencies(
  manifest: MJAppManifest,
  context: PackageStepContext,
  appSource: OpenAppSource,
  options: InstallOptions,
  input: DependencyInstallInput,
): Promise<string | undefined> {
  const depResult = await ResolveDependencyChain(manifest, context, appSource, input.ListInstalledApps, options.DependenciesFromHead, input.DepRef);
  if (!depResult.Success) {
    return depResult.ErrorMessage ?? 'Dependency resolution failed';
  }
  if (!depResult.DepsToInstall || depResult.DepsToInstall.length === 0) {
    return undefined;
  }
  const depsResult = await InstallDependencies(depResult.DepsToInstall, context, BuildPassthroughOptions(options, input.WorkspacePackageNames), input.Install);
  return depsResult.Success ? undefined : depsResult.ErrorMessage ?? 'Dependency installation failed';
}

/** The options a top-level install forwards to its dependency installs. */
function BuildPassthroughOptions(options: InstallOptions, workspacePackageNames: ReadonlySet<string> | undefined): PassthroughInstallOptions {
  return {
    AllowDoubleUnderscoreSchema: options.AllowDoubleUnderscoreSchema,
    Verbose: options.Verbose,
    LocalWorkspace: options.LocalWorkspace,
    _workspacePackageNames: workspacePackageNames,
    PackagesOnly: options.PackagesOnly,
    DatabaseOnly: options.DatabaseOnly,
  };
}

/**
 * The package step with no database: packages, config and angular.json. Any failure fails the
 * install, including a package install that fails after package.json was updated.
 */
async function RunPackageStepOnly(
  manifest: MJAppManifest,
  context: PackageStepContext,
  prepared: PreparedInstall,
  workspacePackageNames: ReadonlySet<string> | undefined,
  verbose: boolean | undefined,
  startTime: number,
): Promise<AppOperationResult> {
  const fail = (phase: ErrorPhase, message: string): AppOperationResult =>
    BuildFailureResult('Install', manifest.name, manifest.version, phase, startTime, message);
  context.Callbacks?.OnProgress?.('Config', 'Updating configuration files...');
  const pkgResult = await HandlePackageInstallation(manifest, context, prepared.PackageVersion, prepared.VersionStrategy, verbose, undefined, workspacePackageNames);
  if (!pkgResult.Success) {
    return fail('Packages', pkgResult.ErrorMessage ?? 'Package installation failed');
  }
  const configResult = HandleServerConfig(manifest, context, { ExcludeSchema: true });
  if (!configResult.Success) {
    return fail('Config', configResult.ErrorMessage ?? 'Config update failed');
  }
  HandleAngularPrebundleExcludes(manifest, context);
  context.Callbacks?.OnSuccess?.('Install', `Installed the packages of ${manifest.name} v${manifest.version}`);
  return {
    Success: true,
    Action: 'Install',
    AppName: manifest.name,
    Version: manifest.version,
    DurationSeconds: GetDurationSeconds(startTime),
    Summary: `Packages installed. The database step has not run: run 'mj app install <source> --database-only' when the database is available to finish the install.`,
  };
}

/**
 * Records app installation and dependencies atomically using a TransactionGroup.
 * The app record is created with 'Installing' status. The caller is responsible for
 * finalizing to 'Active' after all file operations complete. The record stores the app
 * source's locator and subpath, so upgrade and remove resolve the same source.
 */
async function RecordInstallationAtomically(
  contextUser: UserInfo,
  manifest: MJAppManifest,
  callbacks: AppInstallCallbacks | undefined,
  provider: IMetadataProvider | undefined,
  appSource: OpenAppSource,
): Promise<InternalResult> {
  const md = (provider ?? new Metadata()) as unknown as IMetadataProvider;
  const tg = await md.CreateTransactionGroup();

  try {
    // Queue OpenApp save with 'Installing' status
    const appId = await RecordAppInstallation(contextUser, manifest, callbacks, tg, 'Installing', provider, appSource.Subpath, appSource.Locator);

    if (manifest.dependencies) {
      // Reinstall idempotency: `mj app remove` soft-removes (OpenApp.Status='Removed') and keeps the
      // OpenApp row + its dependency rows, so a reinstall reuses that same appId. A blind insert would
      // then collide on UQ_OpenAppDep. Clear any pre-existing dependency rows for this appId in the SAME
      // transaction group before re-recording (delete-then-insert, atomic on Submit — mirrors the
      // upgrade path's ReplaceAppDependenciesAtomically). No-op on a first install (nothing to delete).
      // 
      // Delete-then-insert (queued into the SAME transaction group, so both commit together
      // on tg.Submit() below) makes this call idempotent under a full restart: a crash between
      // this transaction committing and the 'RecordCreated' checkpoint being written leaves a
      // null checkpoint, which the caller correctly treats as "redo the whole DB phase" — WITHOUT
      // the delete, that redo would call this function again and duplicate every dependency row
      // (RecordAppDependencies only ever inserts). The delete matches nothing on a genuinely
      // fresh install (new pre-generated appId) and is a no-op there; it only does real work on
      // a reinstall/resume-restart where prior dependency rows exist.
      await DeleteAppDependencies(contextUser, appId, tg);
      await RecordAppDependencies(contextUser, appId, manifest.dependencies, tg);
    }

    // Submit all atomically
    callbacks?.OnProgress?.('Record', 'Committing installation records...');
    const success = await tg.Submit();
    if (!success) {
      return { Success: false, ErrorMessage: 'Transaction failed: one or more records could not be saved' };
    }

    return { Success: true, AppId: appId };
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    return { Success: false, ErrorMessage: `Transaction failed: ${message}` };
  }
}

/**
 * Compensating action for a failed install: undoes everything the install wrote to the
 * database, in the same order {@link RemoveApp} does it.
 *
 * **Why this is a compensation and not a transaction.** Migrations apply per-migration
 * (see `MigrationRunOptions.TransactionMode`), so a set that fails partway leaves earlier
 * files committed — the database will not undo them for us, and it cannot: one transaction
 * spanning a whole app's migrations is not something SQL Server can always host. The
 * install's all-or-nothing guarantee therefore lives here, at the operation level.
 *
 * Three steps, mirroring `RemoveApp`'s database cleanup:
 *   1. entity metadata + the app's own Application rows in the core schema,
 *   2. the app's declared teardown scripts — the rows its seed migrations wrote into the
 *      SHARED core schema, which dropping its own schema cannot reach,
 *   3. the app's schema, which takes its `flyway_schema_history` with it so a retry starts
 *      from a clean slate rather than resuming a half-applied set.
 *
 * Steps 2 and 3 have no order that always works: with the schema in place, a core row pinned by
 * an FK from the app's own schema blocks teardown; with the schema gone, a teardown script that
 * reads an app table fails. So teardown runs with the schema intact and, if it fails, runs once
 * more after the drop. That is safe because teardown is idempotent (inverse DELETEs) and all its
 * files share one transaction, so a failed attempt leaves nothing half-done (#3506). The scripts
 * come from `teardownScripts`, downloaded before the migrations ran, so a rollback after a
 * network failure still has them; without them they are downloaded here.
 *
 * Gated on `schemaWasCreated`: we only tear down a schema this run actually created, never
 * a reused or adopted one (which may hold data we did not put there). Because we created it,
 * no other installed app can legitimately share it, so no co-tenant check is needed here —
 * unlike `RemoveApp`, which can be asked to remove an app from a shared schema.
 *
 * Every step is best-effort and reported: one failing step does not skip the others (a
 * teardown failure must not leave the schema behind), and nothing here converts a failed
 * install into a successful one — the caller still returns the original failure.
 */
async function CompensateSchemaOnFailure(
  manifest: MJAppManifest,
  context: OrchestratorContext,
  schemaWasCreated: boolean,
  allowDoubleUnderscore: boolean,
  callbacks: AppInstallCallbacks | undefined,
  source: OpenAppSource,
  teardownScripts?: TeardownScripts,
): Promise<void> {
  if (!schemaWasCreated || !manifest.schema) {
    return;
  }
  const schemaName = manifest.schema.name;
  callbacks?.OnProgress?.('Rollback', `Rolling back failed install of '${manifest.name}'...`);

  // 1. Entity metadata + Application rows this app's migrations declared, in the core schema.
  try {
    const declaredApplicationIds = await ExtractDeclaredApplicationIds(manifest, context, source).catch(() => []);
    const metadataResult = await RemoveAppEntityMetadata(schemaName, context.ContextUser, callbacks, context.DatabaseProvider, {
      DatabaseProvider: context.DatabaseProvider,
      MJCoreSchema: context.MJCoreSchema,
      DeclaredApplicationIds: declaredApplicationIds,
    });
    if (!metadataResult.Success) {
      callbacks?.OnError?.('Rollback', `Failed to remove entity metadata for '${schemaName}' during rollback: ${metadataResult.ErrorMessage ?? 'unknown error'}`);
    }
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : String(error);
    callbacks?.OnError?.('Rollback', `Failed to remove entity metadata for '${schemaName}' during rollback: ${msg}`);
  }

  // 2. Rows the app's seed migrations wrote into the SHARED core schema. Dropping the app's
  //    own schema cannot reach these, so without teardown they orphan on a failed install.
  // 3. The app's own schema (and with it, its migration history table).
  const dropOptions: ValidateSchemaNameOptions = { allowDoubleUnderscore, CoreSchema: context.MJCoreSchema };
  if (!manifest.migrations?.teardownDirectory) {
    if (manifest.migrations) {
      // Be explicit rather than silently claiming a clean rollback: an app with migrations but no
      // teardown directory has no way to retire whatever those migrations seeded into the shared
      // core schema. State the operational consequence, not just the fact — apps seed those rows
      // with fixed GUIDs via the generated `spCreate*` procedures, which are unconditional INSERTs
      // (no existence guard), so re-running the same seed migration against surviving rows raises a
      // primary-key violation and the reinstall fails there.
      callbacks?.OnWarn?.(
        'Rollback',
        `'${manifest.name}' declares migrations but no teardownDirectory — rows its migrations wrote to the shared core schema WILL remain after this rollback. ` +
          `If those rows were seeded with fixed IDs, reinstalling this app may fail with a primary-key violation until they are removed manually.`,
      );
    }
    await DropSchemaAndReport(schemaName, manifest.name, 'Rollback', dropOptions, context);
    return;
  }

  const firstAttempt = await RunRollbackTeardown(manifest, context, teardownScripts, source);
  const dropResult = await DropSchemaAndReport(schemaName, manifest.name, 'Rollback', dropOptions, context);
  if (firstAttempt.Success) {
    return;
  }
  if (!dropResult.Success) {
    // The schema is still there, so a second attempt would meet the same state as the first.
    callbacks?.OnError?.('Rollback', `Teardown failed during rollback: ${firstAttempt.ErrorMessage ?? 'unknown error'}`);
    return;
  }
  callbacks?.OnProgress?.('Rollback', `Teardown failed with schema '${schemaName}' in place; running it again now that the schema is dropped...`);
  const secondAttempt = await RunRollbackTeardown(manifest, context, teardownScripts, source);
  if (!secondAttempt.Success) {
    callbacks?.OnError?.(
      'Rollback',
      `Teardown failed during rollback, before and after dropping schema '${schemaName}'. ` +
        `With the schema: ${firstAttempt.ErrorMessage ?? 'unknown error'}. Without it: ${secondAttempt.ErrorMessage ?? 'unknown error'}`,
    );
  }
}

/**
 * One rollback teardown attempt: runs the pre-downloaded scripts when there are any, otherwise
 * downloads and runs them. Never throws — a thrown error becomes a failed result.
 */
async function RunRollbackTeardown(
  manifest: MJAppManifest,
  context: OrchestratorContext,
  teardownScripts: TeardownScripts | undefined,
  source: OpenAppSource,
): Promise<InternalResult> {
  try {
    return teardownScripts
      ? await RunTeardownScripts(manifest, context, teardownScripts)
      : await HandleTeardown(manifest, context, source);
  } catch (error: unknown) {
    return { Success: false, ErrorMessage: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * Drops an app's schema and reports the outcome through `context.Callbacks` under `phase` — the
 * one copy shared by install rollback and remove, so neither can report a failed drop as success.
 *
 * Validates the name first so a refusal is told through {@link BuildSchemaDropRefusalMessage},
 * which names the remedy that matches why it was refused. `DropAppSchema` reports failure by
 * returning `Success: false`, not by throwing, so its result is inspected; a throw is caught and
 * reported the same way.
 *
 * @returns `Success: false` with the refusal message or the drop's error when the schema was not dropped
 */
export async function DropSchemaAndReport(
  schemaName: string,
  appName: string,
  phase: string,
  options: ValidateSchemaNameOptions,
  context: OrchestratorContext,
): Promise<SchemaOperationResult> {
  const callbacks = context.Callbacks;
  const nameCheck = ValidateSchemaName(schemaName, options);
  if (!nameCheck.Success) {
    const refusal = BuildSchemaDropRefusalMessage(nameCheck, appName, schemaName);
    callbacks?.OnError?.(phase, refusal);
    return { Success: false, ErrorMessage: refusal };
  }

  callbacks?.OnProgress?.(phase, `Dropping schema '${schemaName}'...`);
  let result: SchemaOperationResult;
  try {
    result = await DropAppSchema(schemaName, context.DatabaseProvider, options);
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    result = { Success: false, ErrorMessage: `Failed to drop schema '${schemaName}': ${message}` };
  }
  if (!result.Success) {
    callbacks?.OnError?.(phase, `Schema '${schemaName}' was not dropped: ${result.ErrorMessage ?? 'unknown error'}`);
    return result;
  }
  callbacks?.OnProgress?.(phase, `Schema '${schemaName}' dropped successfully`);
  return result;
}

// ─────────────────────────────────────────────────────────────────────────────
// UPGRADE FLOW
// ─────────────────────────────────────────────────────────────────────────────

/** True when a declared dependency version range places no constraint on the version. */
function IsUnconstrainedVersionRange(range: string | null | undefined): boolean {
  const trimmed = (range ?? '').trim();
  return trimmed === '' || trimmed === '*' || trimmed.toLowerCase() === 'latest';
}

/**
 * Checks whether already-installed dependent apps still accept the target upgrade version.
 * Returns a failure message when any dependent's recorded version range would be violated
 * and `force` is false; emits a warning via `OnWarn` and returns undefined when `force` is true.
 */
async function CheckDependentAppCompatibility(
  appName: string,
  targetVersion: string,
  force: boolean | undefined,
  context: OrchestratorContext,
): Promise<string | undefined> {
  const dependents = (await FindDependentAppRanges(context.ContextUser, appName)) ?? [];
  const incompatible: Array<{ AppName: string; VersionRange: string }> = [];

  for (const dep of dependents) {
    if (dep.AppName === appName || IsUnconstrainedVersionRange(dep.VersionRange)) {
      continue;
    }
    const compat = CheckDependencyVersionCompatibility(targetVersion, dep.VersionRange);
    if (!compat.Compatible) {
      incompatible.push(dep);
    }
  }

  if (incompatible.length === 0) {
    return undefined;
  }

  const details = incompatible.map((d) => `${d.AppName} (requires '${d.VersionRange}')`).join(', ');
  const message =
    `Upgrading '${appName}' to v${targetVersion} violates version requirements of dependent app(s): ${details}.`;

  if (force) {
    context.Callbacks?.OnWarn?.('Validate', `${message} Continuing because --force was specified.`);
    return undefined;
  }
  return `${message} Use --force to override.`;
}

/** Returns an error message when the upgrade options ask for both the package and the database step only. */
function ValidateUpgradeModes(options: UpgradeOptions): string | undefined {
  if (options.PackagesOnly && options.DatabaseOnly) {
    return 'PackagesOnly and DatabaseOnly cannot be used together. Omit both to run the full upgrade.';
  }
  return undefined;
}

/** Result of resolving the source locator for {@link UpgradeAppPackages}. */
type ResolvedUpgradeSource =
  | { Locator: string; ExpectedAppName?: string }
  | { ErrorMessage: string };

/**
 * Resolves the source locator for a database-free `--packages-only` upgrade. Accepts either an
 * explicit `Source` (with optional `AppName` verification) or a repository URL / local folder
 * passed directly in `AppName`.
 */
function ResolveUpgradePackageSource(options: UpgradeOptions, repoRoot: string): ResolvedUpgradeSource {
  const rawExplicitSource = options.Source?.trim();
  if (rawExplicitSource) {
    const normalized = NormalizeAppSource(rawExplicitSource, repoRoot);
    if ('ErrorMessage' in normalized) {
      return { ErrorMessage: normalized.ErrorMessage };
    }
    const trimmedName = options.AppName?.trim();
    const expectedAppName =
      trimmedName &&
      trimmedName !== rawExplicitSource &&
      trimmedName !== normalized.Source &&
      !IsUpgradeSourceLocator(trimmedName, repoRoot)
        ? trimmedName
        : undefined;
    return { Locator: normalized.Source, ExpectedAppName: expectedAppName };
  }

  const rawTarget = options.AppName?.trim();
  if (!rawTarget) {
    return {
      ErrorMessage:
        "Cannot upgrade packages without a source. Pass the app's GitHub repository URL or local folder path, or pass --source <url|folder>.",
    };
  }

  const normalized = NormalizeAppSource(rawTarget, repoRoot);
  if ('ErrorMessage' in normalized) {
    return { ErrorMessage: normalized.ErrorMessage };
  }
  if (IsLocalAppLocator(normalized.Source) || /^https?:\/\//i.test(normalized.Source)) {
    return { Locator: normalized.Source };
  }

  return {
    ErrorMessage:
      `Cannot resolve the repository source for '${rawTarget}' without a database connection. ` +
      `Pass the app's GitHub repository URL or local folder path (for example 'mj app upgrade https://github.com/org/repo --packages-only' ` +
      `or 'mj app upgrade ${rawTarget} --source https://github.com/org/repo --packages-only').`,
  };
}

/** True when `value` represents a URL or a local folder locator rather than a bare app name. */
function IsUpgradeSourceLocator(value: string, repoRoot: string): boolean {
  if (IsLocalAppLocator(value) || /^https?:\/\//i.test(value)) {
    return true;
  }
  const normalized = NormalizeAppSource(value, repoRoot);
  return 'Source' in normalized && IsLocalAppLocator(normalized.Source);
}

/**
 * Executes the upgrade flow for an installed Open App.
 *
 * `PackagesOnly` routes to {@link UpgradeAppPackages} with no database access.
 * `DatabaseOnly` skips package preflight and all file/config/angular updates, running only
 * migrations, DB record/dependency updates, hooks, and upgrade history. The two cannot be combined.
 */
export async function UpgradeApp(options: UpgradeOptions, context: OrchestratorContext): Promise<AppOperationResult> {
  const startTime = Date.now();
  const modeError = ValidateUpgradeModes(options);
  if (modeError) {
    return BuildFailureResult('Upgrade', options.AppName, '', 'Schema', startTime, modeError);
  }
  if (options.PackagesOnly) {
    return UpgradeAppPackages(options, context);
  }

  const { Callbacks } = context;
  const upgradeMutatedEntities = new Set<string>();
  const preUpgradeCatalogSnapshot = await TrySnapshotExistingCatalogAgentsAndSkills(
    context.DatabaseProvider,
    context.ContextUser,
    (msg) => Callbacks?.OnWarn?.('Permissions', msg),
  );
  let upgradeAppId: string | undefined;
  let manifest: MJAppManifest | undefined;
  let previousVersion = '';

  try {
    // Look up existing app
    const existingApp = await FindInstalledApp(context.ContextUser, options.AppName);
    if (!existingApp) {
      return BuildFailureResult('Upgrade', options.AppName, '', 'Schema', startTime, `App '${options.AppName}' is not installed`);
    }

    if (existingApp.Status === 'Removed') {
      return BuildFailureResult(
        'Upgrade',
        options.AppName,
        existingApp.Version,
        'Schema',
        startTime,
        `App '${options.AppName}' has been removed (status 'Removed') and cannot be upgraded. Reinstall it with 'mj app install <source>'.`,
      );
    }

    // Mutex: 'Upgrading' is allowed through as the resume path below; 'Error' is allowed
    // because a failed upgrade's documented recovery IS re-running 'mj app upgrade' (B21).
    // 'Installing'/'Removing' mean a DIFFERENT operation owns this row right now — upgrading
    // on top of it would race a still-forming schema/record or a still-being-torn-down one.
    if (existingApp.Status === 'Installing' || existingApp.Status === 'Removing') {
      return BuildMutexConflictResult('Upgrade', options.AppName, existingApp.Version, startTime, existingApp.Status);
    }

    previousVersion = existingApp.Version;

    // Step 1: Fetch new manifest from the source the app was installed from, in the same
    // in-repo subpath (null/undefined for root-manifest apps).
    const source = ResolveAppSource(existingApp.RepositoryURL, {
      GitHubOptions: context.GitHubOptions,
      Subpath: existingApp.Subpath ?? undefined,
      AppName: existingApp.Name,
      RepoRoot: context.RepoRoot,
    });
    const explicitUpgradeVersion = options.Version;
    const targetVersion = explicitUpgradeVersion ?? (await source.GetLatestVersion());
    if (!targetVersion) {
      // An empty listing may be a repo this credential cannot see (GitHub 404s it) — say which.
      const reason = await source.DescribeUnresolvedVersion();
      return BuildFailureResult('Upgrade', options.AppName, '', 'Schema', startTime, reason);
    }

    // If an explicit version was requested, validate that the source publishes it
    if (explicitUpgradeVersion) {
      const tagResult = await source.ValidateVersion(targetVersion);
      if (!tagResult.Exists) {
        return BuildFailureResult('Upgrade', options.AppName, targetVersion, 'Schema', startTime, tagResult.ErrorMessage ?? `Version ${targetVersion} not found`);
      }
    }

    // Verify target is actually newer than installed version
    const upgradeCheck = IsValidUpgrade(previousVersion, targetVersion);
    if (!upgradeCheck.Compatible) {
      return BuildFailureResult('Upgrade', options.AppName, targetVersion, 'Schema', startTime, upgradeCheck.Message ?? 'Invalid upgrade version');
    }
    const normalizedTargetVersion = targetVersion.replace(/^v/, '');
    const isIncompleteUpgrade =
      existingApp.Status === 'Upgrading' ||
      existingApp.Status === 'Error' ||
      (!!existingApp.LastCompletedStep && existingApp.LastCompletedStepTargetVersion === normalizedTargetVersion);
    if (upgradeCheck.AlreadyAtTarget && !options.Reapply && !isIncompleteUpgrade) {
      return {
        Success: true,
        Action: 'Upgrade',
        AppName: options.AppName,
        Version: targetVersion,
        DurationSeconds: GetDurationSeconds(startTime),
        Summary: upgradeCheck.Message ?? `Already at version ${targetVersion}`,
      };
    }

    Callbacks?.OnProgress?.('Fetch', `Fetching manifest for ${options.AppName} v${targetVersion}...`);
    const fetchResult = await source.FetchManifest(targetVersion);
    if (!fetchResult.Success || !fetchResult.ManifestJSON) {
      return BuildFailureResult('Upgrade', options.AppName, targetVersion, 'Schema', startTime, fetchResult.ErrorMessage ?? 'Failed to fetch manifest');
    }

    // Step 2: Validate manifest and compatibility
    const parseResult = ParseAndValidateManifest(fetchResult.ManifestJSON);
    if (!parseResult.Success || !parseResult.Manifest) {
      return BuildFailureResult('Upgrade', options.AppName, targetVersion, 'Schema', startTime, `Invalid manifest: ${parseResult.Errors?.join(', ')}`);
    }
    manifest = parseResult.Manifest;
    const appSource = source.ForManifest(manifest);

    const compatResult = CheckMJVersionCompatibility(context.MJVersion, manifest.mjVersionRange);
    if (!compatResult.Compatible) {
      return BuildFailureResult('Upgrade', options.AppName, targetVersion, 'Schema', startTime, compatResult.Message ?? 'Incompatible MJ version');
    }

    // Upgrade never reaches HandleSchemaCreation (that is install-only), so this is the ONLY
    // place the new version's schema name is checked. A v2 manifest can name a different schema
    // than v1 — the rename is even detected further down, to clean up config references — and
    // without this the new name goes straight to HandleMigrations, running that version's DDL
    // inside whatever it asked for. Before any mutation, so a rejected upgrade changes nothing.
    if (manifest.schema) {
      const schemaValidation = ValidateSchemaName(manifest.schema.name, {
        allowDoubleUnderscore: options.AllowDoubleUnderscoreSchema === true,
        CoreSchema: context.MJCoreSchema,
      });
      if (!schemaValidation.Success) {
        return BuildFailureResult('Upgrade', options.AppName, targetVersion, 'Schema', startTime, schemaValidation.ErrorMessage ?? 'Invalid schema name');
      }
    }

    // Also before any mutation: a schema whose owner changed since install (the README's
    // ownership retrofit hands it to dbo) can leave this login unable to run the migrations at
    // all, which would otherwise surface as a half-applied upgrade (MJ#4756).
    if (manifest.schema && manifest.migrations) {
      const migratable = await CheckCanMigrateAppSchema(manifest.schema.name, context.DatabaseProvider);
      if (!migratable.Success) {
        return BuildFailureResult('Upgrade', options.AppName, targetVersion, 'Schema', startTime, migratable.ErrorMessage ?? 'Cannot run migrations in the app schema');
      }
    }

    // When upgrading to an explicit version, pin packages exactly; otherwise use default strategy.
    // A source that requires a strategy (a local folder: 'workspace') overrides both.
    const effectiveUpgradeVersion = explicitUpgradeVersion ? targetVersion.replace(/^v/, '') : manifest.version;
    const effectiveUpgradeStrategy: VersionStrategy | undefined = appSource.PackageVersionStrategy ?? (explicitUpgradeVersion ? 'exact' : context.VersionStrategy);

    // Reverse dependency check: verify already-installed dependent apps still accept the target version
    // before touching npm, dependencies, the database, or host files (#6329).
    const dependentError = await CheckDependentAppCompatibility(options.AppName, effectiveUpgradeVersion, options.Force, context);
    if (dependentError) {
      return BuildFailureResult('Upgrade', options.AppName, targetVersion, 'Schema', startTime, dependentError);
    }

    // The database step installs no packages, so it skips the package checks.
    if (!options.DatabaseOnly) {
      // Before migrations, dependency installs or any file change: an expired npm token found here
      // leaves the host untouched instead of half-upgraded (#5517).
      const workspaceCheck = await CheckSourceWorkspacePackages(manifest, context, appSource);
      if (!workspaceCheck.Success) {
        return BuildFailureResult('Upgrade', options.AppName, targetVersion, 'Packages', startTime, workspaceCheck.ErrorMessage ?? 'Workspace package check failed');
      }
      const preflight = await PreflightManifestPackages(manifest, context, effectiveUpgradeVersion, effectiveUpgradeStrategy);
      if (!preflight.Success) {
        return BuildFailureResult('Upgrade', options.AppName, targetVersion, 'Packages', startTime, preflight.ErrorMessage ?? 'Package preflight failed');
      }
    }

    const slugCheck = CheckPublicPageSlugConflicts(context.RepoRoot, manifest, context.ServerPackagePath);
    if (!slugCheck.Success) {
      return BuildFailureResult('Upgrade', options.AppName, targetVersion, 'Config', startTime, slugCheck.ErrorMessage ?? 'Public page slug conflict');
    }

    // Step 3: Check dependency compatibility
    const depResult = await ResolveDependencyChain(manifest, context, appSource, () => ListInstalledApps(context.ContextUser), options.DependenciesFromHead);
    if (!depResult.Success) {
      return BuildFailureResult(
        'Upgrade',
        options.AppName,
        targetVersion,
        'Schema',
        startTime,
        depResult.ErrorMessage ?? 'Dependency check failed for upgrade',
      );
    }
    // Install any new dependencies required by the upgraded version
    if (depResult.DepsToInstall && depResult.DepsToInstall.length > 0) {
      const installResult = await InstallDependencies(
        depResult.DepsToInstall,
        context,
        {
          AllowDoubleUnderscoreSchema: options.AllowDoubleUnderscoreSchema,
          Verbose: options.Verbose,
          ...(options.DatabaseOnly ? { DatabaseOnly: true } : {}),
        },
        (depOptions) => InstallApp(depOptions, context),
      );
      if (!installResult.Success) {
        return BuildFailureResult(
          'Upgrade',
          options.AppName,
          targetVersion,
          'Schema',
          startTime,
          installResult.ErrorMessage ?? 'Failed to install new dependencies for upgrade',
        );
      }
    }

    // Resumable = a prior upgrade attempt is still 'Upgrading' (crashed/killed mid-upgrade) OR
    // was caught and left 'Error' (B21's documented recovery IS re-running the upgrade — the
    // mutex guard above already allows both statuses through). Read the checkpoint on either,
    // so a caught mid-upgrade failure (the common case — most failures set Error, not a raw
    // crash) still benefits from skipping already-completed steps, not just a hard process kill.
    //
    // Version-scoped: `Version` on the row stays at the PRE-upgrade value until this attempt's
    // RecordUpdated step, so it can't by itself tell "resume THIS upgrade" apart from "a fresh
    // upgrade request to a DIFFERENT target arrived while one was mid-flight." A checkpoint is
    // only trusted when `LastCompletedStepTargetVersion` matches the version we're about to
    // upgrade to — otherwise it belongs to an abandoned attempt at some other version, and
    // trusting it would skip THIS version's migrations/packages while still stamping this
    // version as the result. A mismatch just means a full (safe, idempotent) restart.
    const checkpointTargetsThisVersion = existingApp.LastCompletedStepTargetVersion === manifest.version;
    const resumeCheckpoint =
      (existingApp.Status === 'Upgrading' || existingApp.Status === 'Error') && checkpointTargetsThisVersion ? (existingApp.LastCompletedStep ?? null) : null;
    if (resumeCheckpoint) {
      Callbacks?.OnProgress?.('Resume', `Resuming upgrade of ${options.AppName} to v${manifest.version} from step '${resumeCheckpoint}'...`);
    } else if ((existingApp.Status === 'Upgrading' || existingApp.Status === 'Error') && existingApp.LastCompletedStep && !checkpointTargetsThisVersion) {
      Callbacks?.OnProgress?.(
        'Resume',
        `A previous upgrade attempt targeting a different version (${existingApp.LastCompletedStepTargetVersion ?? 'unknown'}) was left in progress — starting the upgrade to v${manifest.version} from the top instead of resuming it.`,
      );
    }

    // Not trusting any existing checkpoint as OUR resume point (wrong status, or it targets a
    // different/abandoned version) — clear it now, before any destructive work. Left in place,
    // it could later be wrongly trusted by a DIFFERENT operation sharing step-name vocabulary
    // (e.g. 'PackagesInstalled' is a valid checkpoint for both Install and Upgrade) — an
    // intervening Remove that fails without writing its own checkpoint would otherwise leave
    // this stale value sitting there for a LATER upgrade to this same version to wrongly resume
    // from, skipping work on a row that other operation already partially tore down
    // (cross-operation checkpoint contamination).
    upgradeAppId = existingApp.ID;
    if (!resumeCheckpoint && existingApp.LastCompletedStep) {
      await SetAppStep(context.ContextUser, existingApp.ID, null);
    }

    // Set status to Upgrading (idempotent no-op if already Upgrading from a resumed attempt)
    await SetAppStatus(context.ContextUser, existingApp.ID, 'Upgrading');

    // Step 4: Run migrations (Skyway applies only new ones — always safe to re-run)
    if (!IsStepDone(UPGRADE_STEP_ORDER, resumeCheckpoint, 'MigrationsApplied') && manifest.migrations && manifest.schema) {
      // The app already runs without these grants, so a failure is reported and does not block the upgrade.
      const grantResult = await EnsurePostgreSQLAppSchemaPrivileges(manifest.schema.name, context.DatabaseProvider);
      const grantIssue = grantResult.Success ? grantResult.Warning : grantResult.ErrorMessage;
      if (grantIssue) {
        context.Callbacks?.OnWarn?.('Schema', grantIssue);
      }
      const migrationResult = await HandleMigrations(manifest, context, appSource);
      if (!migrationResult.Success) {
        // OpenApp migrations are forward-only — there is no automatic down/rollback, so the
        // schema may be partially upgraded. Skyway records each applied migration in the app
        // schema's history table, so the upgrade IS recoverable: fix the cause and re-run
        // `mj app upgrade`, which resumes from the last successful migration (the app's Version
        // is not advanced on failure, so the upgrade still validates). State this honestly
        // instead of leaving a bare "Migration failed" that reads as unrecoverable (B21).
        const detail = migrationResult.ErrorMessage ?? 'Migration failed';
        const recoverable =
          `${detail}\n\nThe schema may be partially upgraded (migrations are forward-only; there is no ` +
          `automatic rollback). Skyway tracks applied migrations, so once the cause is fixed, re-run ` +
          `'mj app upgrade ${options.AppName}' to resume from the last successful migration. If the schema ` +
          `is left inconsistent, restore it from a backup taken before the upgrade.`;
        await RecordFailureHistory(context.ContextUser, existingApp.ID, 'Upgrade', manifest, 'Migration', recoverable, startTime, previousVersion);
        await SetAppStatus(context.ContextUser, existingApp.ID, 'Error');
        return BuildFailureResult('Upgrade', options.AppName, targetVersion, 'Migration', startTime, recoverable);
      }
      // Only checkpoint when this attempt actually ran (or skipped, above) the migration step —
      // writing it unconditionally on every call would REGRESS a checkpoint that's already past
      // this point (e.g. a resume that already skipped straight to PackagesInstalled), causing a
      // second crash to redo packages/config for no reason.
      await SetAppStep(context.ContextUser, existingApp.ID, 'MigrationsApplied', undefined, manifest.version);
      await ExecutePostMigrationTasksSafe(context, 'open-app-upgrade', manifest.name, manifest.schema.name, options.Verbose, upgradeMutatedEntities);
    }

    // ── PHASE 2: File operations (after migrations succeed) ────
    // DatabaseOnly skips file mutations and post-file checkpoints so a later resume or full
    // upgrade still runs the file steps.
    let npmInstallWarning: string | undefined;
    if (!options.DatabaseOnly) {
      // Steps 5-6: Update packages
      if (!IsStepDone(UPGRADE_STEP_ORDER, resumeCheckpoint, 'PackagesInstalled')) {
        // The previous version is still installed and runnable, so when the package install fails
        // the true state is the one before this step: put the files it changed back (#5517).
        const clientDir = join(context.RepoRoot, ResolveClientPackagePath(context.RepoRoot, context.ClientPackagePath));
        const packageFiles = SnapshotFiles([
          ...ListPackageStepFiles({
            RepoRoot: context.RepoRoot,
            ServerPackagePath: context.ServerPackagePath,
            ClientPackagePath: context.ClientPackagePath,
            AdditionalTargets: context.AdditionalTargets,
            PackageManager: context.PackageManager,
          }),
          join(clientDir, 'src', 'app', 'generated', 'class-registrations-manifest.ts'),
          join(clientDir, 'src', 'app', 'generated', 'public-pages.generated.ts'),
        ]);
        // The record still holds the previous version's manifest here (it is rewritten in Step 9),
        // also on a resumed attempt, so its pins can be told apart from the host's own deps.
        const replaced = await ResolveReplacedPackages(existingApp, context);
        const pkgResult = await HandlePackageInstallation(manifest, context, effectiveUpgradeVersion, effectiveUpgradeStrategy, options.Verbose, replaced);
        if (!pkgResult.Success) {
          const restore = pkgResult.PackageJsonUpdated ? RestoreFileSnapshot(packageFiles) : null;
          if (restore !== null && restore.Failed.length === 0) {
            const message = DescribeRestoredUpgrade({
              AppName: options.AppName,
              PreviousVersion: previousVersion,
              TargetVersion: manifest.version,
              ExplicitVersion: explicitUpgradeVersion,
              SchemaName: manifest.migrations && manifest.schema ? manifest.schema.name : undefined,
              Detail: pkgResult.ErrorMessage ?? 'Package install failed',
            });
            await RecordFailureHistory(context.ContextUser, existingApp.ID, 'Upgrade', manifest, 'Packages', message, startTime, previousVersion);
            // Back to the status it had before this attempt; a row that was mid-upgrade or in Error
            // stays Error, with its checkpoint, so a re-run resumes at the package step.
            await SetAppStatus(context.ContextUser, existingApp.ID, SETTLED_STATUSES.has(existingApp.Status) ? existingApp.Status : 'Error');
            return BuildFailureResult('Upgrade', options.AppName, targetVersion, 'Packages', startTime, message);
          }
          if (restore !== null) {
            // Some files could not be put back, so the host may point at the new version: fall back
            // to finalizing Disabled, which keeps the app's packages out of the build until fixed.
            // Deliberately NOT checkpointed — see the matching comment in InstallApp. A resume
            // should retry npm install, not skip past it and finalize Active with unresolved deps.
            const failed = restore.Failed.map((f) => `${f.Path} (${f.Message})`).join(', ');
            Callbacks?.OnWarn?.('Packages', `Could not restore ${failed} after the package install failed.`);
            npmInstallWarning = pkgResult.ErrorMessage;
            Callbacks?.OnWarn?.('Packages', DescribeUnresolvedPackages(options.AppName, 'updated', pkgResult.ErrorMessage));
          } else {
            await RecordFailureHistory(context.ContextUser, existingApp.ID, 'Upgrade', manifest, 'Packages', pkgResult.ErrorMessage ?? 'Package update failed', startTime, previousVersion);
            await SetAppStatus(context.ContextUser, existingApp.ID, 'Error');
            return BuildFailureResult('Upgrade', options.AppName, targetVersion, 'Packages', startTime, pkgResult.ErrorMessage ?? 'Package update failed');
          }
        } else {
          await SetAppStep(context.ContextUser, existingApp.ID, 'PackagesInstalled', undefined, manifest.version);
        }
      }

      // Step 7: Update server config if changed
      if (!IsStepDone(UPGRADE_STEP_ORDER, resumeCheckpoint, 'ConfigUpdated')) {
        // ADD first, then prune. HandleServerConfig is add-only and idempotent — correct for
        // install, but on upgrade it leaves the config converging on the union of every version ever
        // installed. A package the new version dropped keeps its dynamicPackages.server entry, and
        // the server loader then tries to import a package that may no longer be built or present.
        // The prune is what makes the config match THIS manifest exactly.
        //
        // The two steps converge on the same config in either order — the keep-set IS the new
        // manifest, so a prune running after the adds keeps precisely what was just written, and a
        // renamed startupExport is retargeted either way (prune-first rewrites the value and the add
        // is then a no-op; add-first is the no-op and the prune rewrites it).
        //
        // The order is chosen for the FAILURE case, which is NOT symmetric. These are two separate
        // writes to the same files with no rollback between them, so a failure in the second one is
        // observable. Adding first leaves that window at (old ∪ new): every entry the running server
        // needs is still present and it keeps booting — exactly the pre-prune behavior. Pruning
        // first would leave a SUBSET of both versions, with the old version's dropped entries
        // already gone and the new version's never written, so a server that restarts before the
        // operator retries loses the app's registrations entirely.
        //
        // The schema exclusion is written only when the schema was renamed: re-adding it on every
        // upgrade undid an operator's deliberate removal (#5859).
        const configResult = HandleServerConfig(manifest, context, { ExcludeSchema: IsSchemaNewOrRenamed(existingApp, manifest) });
        if (!configResult.Success) {
          await RecordFailureHistory(context.ContextUser, existingApp.ID, 'Upgrade', manifest, 'Config', configResult.ErrorMessage ?? 'Config update failed', startTime, previousVersion);
          await SetAppStatus(context.ContextUser, existingApp.ID, 'Error');
          return BuildFailureResult('Upgrade', options.AppName, targetVersion, 'Config', startTime, configResult.ErrorMessage ?? 'Config update failed');
        }

        const pruneResult = PruneStaleServerConfig(existingApp, manifest, context);
        if (!pruneResult.Success) {
          await RecordFailureHistory(context.ContextUser, existingApp.ID, 'Upgrade', manifest, 'Config', pruneResult.ErrorMessage ?? 'Config prune failed', startTime, previousVersion);
          await SetAppStatus(context.ContextUser, existingApp.ID, 'Error');
          return BuildFailureResult('Upgrade', options.AppName, targetVersion, 'Config', startTime, pruneResult.ErrorMessage ?? 'Config prune failed');
        }
        if (!npmInstallWarning) {
          await SetAppStep(context.ContextUser, existingApp.ID, 'ConfigUpdated', undefined, manifest.version);
        }
      }

      // Step 8: Update angular.json prebundle excludes (handles new scopes in upgraded manifest)
      if (!IsStepDone(UPGRADE_STEP_ORDER, resumeCheckpoint, 'AngularExcludesUpdated')) {
        HandleAngularPrebundleExcludes(manifest, context);
        if (!npmInstallWarning) {
          await SetAppStep(context.ContextUser, existingApp.ID, 'AngularExcludesUpdated', undefined, manifest.version);
        }
      }
    }

    // Step 9: Persist updated manifest and schema metadata while keeping Status='Upgrading' until hooks and dependency updates finish.
    const upgradeFinalStatus = npmInstallWarning ? 'Disabled' : 'Active';
    if (!IsStepDone(UPGRADE_STEP_ORDER, resumeCheckpoint, 'RecordUpdated')) {
      // Refresh all manifest-derived columns (`MJVersionRange`, `DisplayName`, `Description`,
      // `Publisher*`, `License`, `Icon`, `Color`, `ConfigurationSchemaJSON`, `Version`,
      // `ManifestJSON`) via `BuildManifestAppFields` so upgraded rows match fresh installs of the
      // same version instead of retaining first-install metadata (#7693). Install-provenance columns
      // (`Name`, `RepositoryURL`, `Subpath`, `InstalledByUserID`) are preserved, and `Status` stays
      // `'Upgrading'` until hooks and dependency updates finish. `SchemaName` is written only when
      // the manifest declares a schema.
      await UpdateAppRecord(context.ContextUser, existingApp.ID, {
        ...BuildManifestAppFields(manifest),
        Status: 'Upgrading',
        ...(manifest.schema ? { SchemaName: manifest.schema.name } : {}),
      });
      if (upgradeFinalStatus !== 'Active') {
        // Array-agnostic by AppName — sweeps the server, client and publicPages arrays.
        ToggleServerDynamicPackages(context.RepoRoot, manifest.name, false, context.ServerPackagePath);
      }

      if (manifest.schema) {
        await PersistCanonicalSchemaName(manifest, context);
      }

      if (!npmInstallWarning && !options.DatabaseOnly) {
        await SetAppStep(context.ContextUser, existingApp.ID, 'RecordUpdated', undefined, manifest.version);
      }
    }

    // Step 11: Execute hooks
    if (!IsStepDone(UPGRADE_STEP_ORDER, resumeCheckpoint, 'HooksRun')) {
      if (manifest.hooks?.postUpgrade) {
        Callbacks?.OnProgress?.('Hooks', 'Running postUpgrade hook...');
        await ExecuteHook(manifest.hooks.postUpgrade, context.RepoRoot);
      }
      if (manifest.hooks?.postUpgradeModule) {
        Callbacks?.OnProgress?.('Hooks', `Running postUpgrade module '${manifest.hooks.postUpgradeModule}'...`);
        await ExecuteHookModule(manifest.hooks.postUpgradeModule, {
          App: existingApp,
          RepoRoot: context.RepoRoot,
          Provider: context.DatabaseProvider,
          ContextUser: context.ContextUser,
          Callbacks: context.Callbacks,
          Manifest: manifest,
        }, context, manifest);
      }
      if (manifest.hooks?.postUpgrade || manifest.hooks?.postUpgradeModule) {
        await ExecutePostMigrationTasksSafe(context, 'open-app-upgrade', manifest.name, manifest.schema?.name, options.Verbose, upgradeMutatedEntities);
      }
      if (!npmInstallWarning && !options.DatabaseOnly) {
        await SetAppStep(context.ContextUser, existingApp.ID, 'HooksRun', undefined, manifest.version);
      }
    }

    // Update dependency records to reflect new manifest atomically.
    if (!IsStepDone(UPGRADE_STEP_ORDER, resumeCheckpoint, 'DependenciesReplaced') && manifest.dependencies) {
      const depsReplaced = await ReplaceAppDependenciesAtomically(context.ContextUser, existingApp.ID, manifest.dependencies);
      if (!depsReplaced) {
        Callbacks?.OnWarn?.('Record', 'App upgraded, but its dependency records could not be updated. Run ' +
          `'mj app upgrade ${options.AppName}${explicitUpgradeVersion ? ` --version ${explicitUpgradeVersion}` : ''} --reapply' to write them.`);
      } else if (!npmInstallWarning && !options.DatabaseOnly) {
        await SetAppStep(context.ContextUser, existingApp.ID, 'DependenciesReplaced', undefined, manifest.version);
      }
    }

    // Never fails the upgrade: problems come back as warnings for the result.
    const upgradePermissionWarnings = await TryBackfillNewlyAddedCatalogAgentAndSkillPermissions(
      context.DatabaseProvider,
      preUpgradeCatalogSnapshot,
      context.ContextUser,
      (msg) => Callbacks?.OnWarn?.('Permissions', msg),
      CatalogSnapshotTakenAfterPriorAttemptNote(isIncompleteUpgrade, manifest.name),
    );
    // Finalize settled status and clear the resume checkpoint in one write.
    await UpdateAppRecord(context.ContextUser, existingApp.ID, {
      Version: manifest.version,
      Status: upgradeFinalStatus,
      LastCompletedStep: null,
      LastCompletedStepTargetVersion: null,
    });

    // Best-effort audit write — the upgrade is already complete (status Active); a failure to
    // write the history entry must NOT throw into the outer catch and downgrade a successful
    // upgrade to 'Error' (B31, parity with the Install path).
    try {
      await RecordInstallHistoryEntry(context.ContextUser, existingApp.ID, 'Upgrade', manifest, {
        PreviousVersion: previousVersion,
        Success: true,
        DurationSeconds: GetDurationSeconds(startTime),
        StartedAt: new Date(startTime),
        EndedAt: new Date(),
        Summary: `Upgraded from ${previousVersion} to ${manifest.version}`,
      });
    } catch (histErr: unknown) {
      Callbacks?.OnWarn?.('Record', `App upgraded, but the history audit entry could not be written: ${histErr instanceof Error ? histErr.message : String(histErr)}`);
    }

    Callbacks?.OnSuccess?.('Upgrade', `Successfully upgraded ${options.AppName} to v${manifest.version}${npmInstallWarning ? ' (status: Disabled — dependencies unresolved)' : ''}`);

    const baseSummary = `Upgraded from ${previousVersion} to ${manifest.version}. Restart MJAPI and rebuild MJExplorer.`;
    const summary = npmInstallWarning
      ? `${baseSummary}\n\n⚠ npm install failed — package.json and config files were updated but dependencies were not installed. The app was finalized as Disabled. Log in to npm ('npm login') or configure your .npmrc, then run 'npm install' and 'mj app enable ${options.AppName}' to complete the setup.`
      : baseSummary;

    return {
      Success: true,
      Action: 'Upgrade',
      AppName: options.AppName,
      Version: manifest.version,
      DurationSeconds: GetDurationSeconds(startTime),
      Summary: summary,
      MutatedEntityNames: Array.from(upgradeMutatedEntities),
      Status: upgradeFinalStatus,
      ...(npmInstallWarning ? { PackageInstallFailed: true } : {}),
      ...(upgradePermissionWarnings.length > 0 ? { Warnings: upgradePermissionWarnings } : {}),
    };
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    const phase: ErrorPhase = error instanceof OpenAppPhaseError ? error.Phase : 'Schema';
    if (upgradeAppId) {
      try {
        if (manifest) {
          await RecordFailureHistory(context.ContextUser, upgradeAppId, 'Upgrade', manifest, phase, message, startTime, previousVersion);
        }
        await SetAppStatus(context.ContextUser, upgradeAppId, 'Error');
      } catch {
        /* best effort */
      }
    }
    Callbacks?.OnError?.('Upgrade', message);
    return BuildFailureResult('Upgrade', options.AppName, '', phase, startTime, message);
  }
}

/**
 * Runs only the package step of an upgrade, for the app and any new dependencies declared by
 * the target manifest: update workspace `package.json` files, run the package install, update
 * and prune `mj.config.cjs`, and update `angular.json`.
 *
 * Opens no database connection: already-installed dependencies are discovered from host files
 * (`mj.config.cjs` and workspace `package.json` pins) so in-range dependencies stay untouched,
 * out-of-range dependencies fail fast, and only missing dependencies are installed. Requires
 * `options.Source` (or a repository URL / local folder in `options.AppName`). Finish the
 * upgrade later with {@link UpgradeApp} and `DatabaseOnly`.
 */
export async function UpgradeAppPackages(options: UpgradeOptions, context: PackageStepContext): Promise<AppOperationResult> {
  const startTime = Date.now();
  const { Callbacks } = context;

  if (options.DatabaseOnly) {
    return BuildFailureResult(
      'Upgrade',
      options.AppName,
      '',
      'Packages',
      startTime,
      'The package step cannot run with DatabaseOnly. Use UpgradeApp with DatabaseOnly for the database step.',
    );
  }

  try {
    const resolved = ResolveUpgradePackageSource(options, context.RepoRoot);
    if ('ErrorMessage' in resolved) {
      return BuildFailureResult('Upgrade', options.AppName, '', 'Packages', startTime, resolved.ErrorMessage);
    }

    const { Locator: locator, ExpectedAppName: expectedAppName } = resolved;
    const displayTarget = expectedAppName ?? options.AppName ?? locator;
    const subpath = options.Subpath ?? SubpathFromLocator(locator);
    const source = ResolveAppSource(locator, {
      GitHubOptions: context.GitHubOptions,
      Subpath: subpath,
      AppName: expectedAppName,
      RepoRoot: context.RepoRoot,
    });

    const explicitUpgradeVersion = options.Version;
    const targetVersion = explicitUpgradeVersion ?? (await source.GetLatestVersion());
    if (!targetVersion) {
      const reason = await source.DescribeUnresolvedVersion();
      return BuildFailureResult('Upgrade', displayTarget, '', 'Packages', startTime, reason);
    }

    if (explicitUpgradeVersion) {
      const tagResult = await source.ValidateVersion(targetVersion);
      if (!tagResult.Exists) {
        return BuildFailureResult('Upgrade', displayTarget, targetVersion, 'Packages', startTime, tagResult.ErrorMessage ?? `Version ${targetVersion} not found`);
      }
    }

    Callbacks?.OnProgress?.('Fetch', `Fetching manifest for ${displayTarget} v${targetVersion}...`);
    const fetchResult = await source.FetchManifest(targetVersion);
    if (!fetchResult.Success || !fetchResult.ManifestJSON) {
      return BuildFailureResult('Upgrade', displayTarget, targetVersion, 'Packages', startTime, fetchResult.ErrorMessage ?? 'Failed to fetch manifest');
    }

    const parseResult = ParseAndValidateManifest(fetchResult.ManifestJSON);
    if (!parseResult.Success || !parseResult.Manifest) {
      return BuildFailureResult('Upgrade', displayTarget, targetVersion, 'Packages', startTime, `Invalid manifest: ${parseResult.Errors?.join(', ')}`);
    }
    const manifest = parseResult.Manifest;

    if (expectedAppName && manifest.name !== expectedAppName) {
      return BuildFailureResult(
        'Upgrade',
        expectedAppName,
        targetVersion,
        'Packages',
        startTime,
        `Source '${locator}' contains app '${manifest.name}', not '${expectedAppName}'.`,
      );
    }

    const appSource = source.ForManifest(manifest);
    const compatResult = CheckMJVersionCompatibility(context.MJVersion, manifest.mjVersionRange);
    if (!compatResult.Compatible) {
      return BuildFailureResult('Upgrade', manifest.name, targetVersion, 'Packages', startTime, compatResult.Message ?? 'Incompatible MJ version');
    }

    if (manifest.schema) {
      const schemaValidation = ValidateSchemaName(manifest.schema.name, {
        allowDoubleUnderscore: options.AllowDoubleUnderscoreSchema === true,
        CoreSchema: context.MJCoreSchema,
      });
      if (!schemaValidation.Success) {
        return BuildFailureResult('Upgrade', manifest.name, targetVersion, 'Schema', startTime, schemaValidation.ErrorMessage ?? 'Invalid schema name');
      }
    }

    const effectiveUpgradeVersion = explicitUpgradeVersion ? targetVersion.replace(/^v/, '') : manifest.version;
    const effectiveUpgradeStrategy: VersionStrategy | undefined = appSource.PackageVersionStrategy ?? (explicitUpgradeVersion ? 'exact' : context.VersionStrategy);

    const workspaceCheck = await CheckSourceWorkspacePackages(manifest, context, appSource);
    if (!workspaceCheck.Success) {
      return BuildFailureResult('Upgrade', manifest.name, targetVersion, 'Packages', startTime, workspaceCheck.ErrorMessage ?? 'Workspace package check failed');
    }
    const preflight = await PreflightManifestPackages(manifest, context, effectiveUpgradeVersion, effectiveUpgradeStrategy);
    if (!preflight.Success) {
      return BuildFailureResult('Upgrade', manifest.name, targetVersion, 'Packages', startTime, preflight.ErrorMessage ?? 'Package preflight failed');
    }

    const slugCheck = CheckPublicPageSlugConflicts(context.RepoRoot, manifest, context.ServerPackagePath);
    if (!slugCheck.Success) {
      return BuildFailureResult('Upgrade', manifest.name, targetVersion, 'Config', startTime, slugCheck.ErrorMessage ?? 'Public page slug conflict');
    }

    const depResult = await ResolveDependencyChain(
      manifest,
      context,
      appSource,
      async () => DiscoverHostInstalledApps({
        RepoRoot: context.RepoRoot,
        ServerPackagePath: context.ServerPackagePath,
        ClientPackagePath: context.ClientPackagePath,
        AdditionalTargets: context.AdditionalTargets,
      }).map((app) => {
        if (!app.Version && app.Name !== manifest.name && manifest.dependencies?.[app.Name]) {
          Callbacks?.OnWarn?.(
            'Dependencies',
            `Installed dependency '${app.Name}' is listed in mj.config.cjs, but its version could not be read from host package.json files; leaving it untouched.`,
          );
        }
        return {
          Name: app.Name,
          Version: app.Version,
          Status: app.Status,
          RepositoryURL: '',
        };
      }),
      options.DependenciesFromHead,
    );
    if (!depResult.Success) {
      return BuildFailureResult('Upgrade', manifest.name, targetVersion, 'Packages', startTime, depResult.ErrorMessage ?? 'Dependency check failed for upgrade');
    }
    if (depResult.DepsToInstall && depResult.DepsToInstall.length > 0) {
      const installResult = await InstallDependencies(
        depResult.DepsToInstall,
        context,
        { AllowDoubleUnderscoreSchema: options.AllowDoubleUnderscoreSchema, Verbose: options.Verbose, PackagesOnly: true },
        (depOptions) => InstallAppPackages(depOptions, context),
      );
      if (!installResult.Success) {
        return BuildFailureResult('Upgrade', manifest.name, targetVersion, 'Packages', startTime, installResult.ErrorMessage ?? 'Failed to install dependency packages for upgrade');
      }
    }

    const clientDir = join(context.RepoRoot, ResolveClientPackagePath(context.RepoRoot, context.ClientPackagePath));
    const packageFiles = SnapshotFiles([
      ...ListPackageStepFiles({
        RepoRoot: context.RepoRoot,
        ServerPackagePath: context.ServerPackagePath,
        ClientPackagePath: context.ClientPackagePath,
        AdditionalTargets: context.AdditionalTargets,
        PackageManager: context.PackageManager,
      }),
      join(clientDir, 'src', 'app', 'generated', 'class-registrations-manifest.ts'),
      join(clientDir, 'src', 'app', 'generated', 'public-pages.generated.ts'),
    ]);

    const pkgResult = await HandlePackageInstallation(manifest, context, effectiveUpgradeVersion, effectiveUpgradeStrategy, options.Verbose);
    if (!pkgResult.Success) {
      if (pkgResult.PackageJsonUpdated) {
        const restore = RestoreFileSnapshot(packageFiles);
        if (restore.Failed.length > 0) {
          const failed = restore.Failed.map((f) => `${f.Path} (${f.Message})`).join(', ');
          Callbacks?.OnWarn?.('Packages', `Could not restore ${failed} after the package install failed.`);
        }
      }
      return BuildFailureResult('Upgrade', manifest.name, targetVersion, 'Packages', startTime, pkgResult.ErrorMessage ?? 'Package update failed');
    }

    const configResult = HandleServerConfig(manifest, context, { ExcludeSchema: false });
    if (!configResult.Success) {
      return BuildFailureResult('Upgrade', manifest.name, targetVersion, 'Config', startTime, configResult.ErrorMessage ?? 'Config update failed');
    }

    const pruneResult = PruneDynamicPackagesNotInManifest(context.RepoRoot, manifest, context.ServerPackagePath);
    if (!pruneResult.Success) {
      return BuildFailureResult('Upgrade', manifest.name, targetVersion, 'Config', startTime, pruneResult.ErrorMessage ?? 'Config prune failed');
    }
    for (const w of pruneResult.Warnings ?? []) {
      Callbacks?.OnWarn?.('Config', `Skipped a config file while pruning: ${w}`);
    }

    HandleAngularPrebundleExcludes(manifest, context);

    Callbacks?.OnSuccess?.('Upgrade', `Upgraded the packages of ${manifest.name} to v${manifest.version}`);
    return {
      Success: true,
      Action: 'Upgrade',
      AppName: manifest.name,
      Version: manifest.version,
      DurationSeconds: GetDurationSeconds(startTime),
      Summary: `Packages upgraded to v${manifest.version}. The database step has not run: run 'mj app upgrade ${manifest.name} --version ${manifest.version} --database-only' when the database is available to finish the upgrade.`,
    };
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    Callbacks?.OnError?.('Upgrade', message);
    return BuildFailureResult('Upgrade', options.AppName, '', 'Packages', startTime, message);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// REMOVE FLOW
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Composes what `RemoveApp` tells an operator when it refuses to drop an app's schema — including
 * the one remedy that actually applies. `ValidateSchemaName` classifies WHY it refused, and the
 * classes need different things said:
 *   - `OverriddenBy` set (the `__`-namespace rule): the SAME override the install used lifts the
 *     rule again here, so the schema is NOT un-droppable — point back at that flag instead of
 *     parking the operator on `--keep-data`. The validator's own message is written for install
 *     and upgrade ("is not available", "choose a name that does not start with `__`"), which
 *     addresses a reader who is not here: this name is fixed and this app is being deleted. So say
 *     it in remove's terms rather than quoting the validator.
 *   - `Malformed`: the stored name is unusable, so there is no schema to claim ownership of —
 *     asserting MJ "must never drop" it would be false. `--keep-data` is still the way out.
 *   - `ReservedByPlatform` / `ReservedByMJ`: MJ or the platform owns the name outright and no flag
 *     unblocks it. This is the one reserved-name rejection an operator can hit WITHOUT having done
 *     anything wrong, and refusing leaves the app in status `Error`, still installed, with the
 *     reinstall path failing on the same name. Refusing is right — these are schemas MJ must never
 *     drop — so name `--keep-data`, the real exit.
 * None of the branches claims to know the app's install history; the runtime never checks it.
 */
function BuildSchemaDropRefusalMessage(check: SchemaNameValidation, appName: string, schemaName: string): string {
  if (check.OverriddenBy) {
    return (
      `Schema '${schemaName}' is outside the '${MJ_APP_SCHEMA_PREFIX}<AppName>' app namespace, so '${appName}' remove ` +
      `will not drop it by default. Re-run with --dangerously-ignore-dbl-underscore-schema-rule to drop it.`
    );
  }
  // Malformed, ReservedByPlatform and ReservedByMJ are the classes that reach this line, and
  // their templates quote the validator verbatim as the lead-in with no trailing sentence
  // terminator today; they're shared with the install and upgrade paths (which emit them as-is),
  // so normalize the join here rather than editing them. MJNamespace's template DOES end in a
  // period, but it always carries OverriddenBy and returns via the branch above before reaching
  // this normalization — so the conditional's already-terminated branch is currently unreachable,
  // not merely untested.
  const validatorMessage = check.ErrorMessage ?? '';
  const leadIn = /[.!?]$/.test(validatorMessage) ? validatorMessage : `${validatorMessage}.`;
  if (check.Rule === 'Malformed') {
    return (
      `${leadIn} '${appName}' has an unusable stored schema name, so no schema can be addressed for it. ` +
      `Re-run with --keep-data to remove '${appName}' and leave any schema in place.`
    );
  }
  return (
    `${leadIn} MemberJunction must never drop schema '${schemaName}'. ` +
    `Re-run with --keep-data to remove '${appName}' and leave the schema in place.`
  );
}

/** Whether the app's schema is still in the database, for example after a remove that kept its data. */
async function AppSchemaExists(app: InstalledAppInfo, context: OrchestratorContext): Promise<boolean> {
  if (!app.SchemaName) {
    return false;
  }
  return SchemaExists(context.DatabaseProvider.Dialect.CanonicalSchemaName(app.SchemaName), context.DatabaseProvider);
}

/**
 * Executes the remove flow for an installed Open App, inverting whatever the install added.
 *
 * Symmetric teardown by form: a schema-backed app's schema is dropped; package/config/bootstrap
 * references are removed in every case. The persisted `ManifestJSON` (the source of truth)
 * decides which teardown steps apply.
 */
export async function RemoveApp(options: RemoveOptions, context: OrchestratorContext): Promise<AppOperationResult> {
  const startTime = Date.now();
  const { Callbacks } = context;
  const removeMutatedEntities = new Set<string>();
  let removeAppId: string | undefined;
  let removeManifest: MJAppManifest | undefined;

  try {
    const existingApp = await FindInstalledApp(context.ContextUser, options.AppName);
    if (!existingApp) {
      return BuildFailureResult('Remove', options.AppName, '', 'Schema', startTime, `App '${options.AppName}' is not installed`);
    }

    if (existingApp.Status === 'Removed' && (options.KeepData || !(await AppSchemaExists(existingApp, context)))) {
      return BuildFailureResult('Remove', options.AppName, existingApp.Version, 'Schema', startTime, `App '${options.AppName}' is already removed (status 'Removed').`);
    }

    // Mutex: 'Removing' is allowed through as the resume path below; 'Error' is allowed
    // because a failed remove's documented recovery IS re-running 'mj app remove' (the
    // abort-before-touching-files design means an Error-status remove is always safe to
    // retry). 'Installing'/'Upgrading' mean a DIFFERENT operation owns this row right now —
    // removing out from under a still-forming install or a mid-migration upgrade would tear
    // down schema/metadata the other operation is actively depending on.
    if (existingApp.Status === 'Installing' || existingApp.Status === 'Upgrading') {
      return BuildMutexConflictResult('Remove', options.AppName, existingApp.Version, startTime, existingApp.Status);
    }

    // Step 1: Check dependents
    if (!options.Force) {
      const dependents = await FindDependentApps(context.ContextUser, options.AppName);
      if (dependents.length > 0) {
        return BuildFailureResult(
          'Remove',
          options.AppName,
          existingApp.Version,
          'Schema',
          startTime,
          `Cannot remove: the following apps depend on ${options.AppName}: ${dependents.join(', ')}. Use --force to override.`,
        );
      }
    }

    // Resumable = a prior remove attempt is still 'Removing' (crashed/killed mid-remove) or
    // left 'Error' by a DB-cleanup failure (the existing, deliberate "retry the remove" design
    // — B14/B20's abort-before-touching-files guarantee means an Error-status remove has its
    // files intact and is always safe to retry from the top). Read the checkpoint on EITHER
    // status: an Error can be either a caught DB-cleanup failure (no checkpoint yet — the DB
    // phase correctly restarts and is idempotent against a partially-removed target) or an
    // uncaught throw AFTER DbCleanupDone was written (e.g. mid file-removal) — that case
    // should skip re-running the already-successful DB-cleanup phase, same as a raw crash
    // leaves 'Removing' with the same checkpoint.
    const rawCheckpoint = existingApp.Status === 'Removing' || existingApp.Status === 'Error' ? (existingApp.LastCompletedStep ?? null) : null;
    // A checkpoint value that isn't one of Remove's own steps belongs to a different (and now
    // abandoned) operation — e.g. an Upgrade interrupted before this remove was invoked, whose
    // checkpoint happens to share a step name with Install/Upgrade ('PackagesInstalled' etc.).
    // Clear it now, before any destructive DB work, so a LATER operation of that other type
    // can't wrongly resume from a promise this remove attempt is about to invalidate
    // (cross-operation checkpoint contamination).
    const resumeCheckpoint = IsOwnCheckpoint(REMOVE_STEP_ORDER, rawCheckpoint) ? rawCheckpoint : null;

    const manifest: MJAppManifest = JSON.parse(existingApp.ManifestJSON);
    removeManifest = manifest;
    const appSource = ResolveAppSource(existingApp.RepositoryURL, {
      GitHubOptions: context.GitHubOptions,
      Subpath: existingApp.Subpath ?? undefined,
      AppName: existingApp.Name,
      RepoRoot: context.RepoRoot,
    }).ForManifest(manifest);
    // The database cleanup reads the installed version's SQL files, so a local folder at another
    // version stops the remove here, before any change.
    if (!IsStepDone(REMOVE_STEP_ORDER, resumeCheckpoint, 'DbCleanupDone')) {
      const folderError = await DescribeLocalFolderMismatch(manifest, appSource, existingApp.Version);
      if (folderError) {
        return BuildFailureResult('Remove', options.AppName, existingApp.Version, 'Schema', startTime, folderError);
      }
    }

    removeAppId = existingApp.ID;
    if (existingApp.LastCompletedStep && !resumeCheckpoint) {
      await SetAppStep(context.ContextUser, existingApp.ID, null);
    }
    if (resumeCheckpoint) {
      Callbacks?.OnProgress?.('Resume', `Resuming removal of ${options.AppName} from step '${resumeCheckpoint}'...`);
    }

    await SetAppStatus(context.ContextUser, existingApp.ID, 'Removing');

    // Step 2: Execute preRemove hook
    if (manifest.hooks?.preRemove) {
      Callbacks?.OnProgress?.('Hooks', 'Running preRemove hook...');
      await ExecuteHook(manifest.hooks.preRemove, context.RepoRoot);
    }
    // In-process preRemove module hook (DB-aware teardown, e.g. removing seeded __mj records)
    if (manifest.hooks?.preRemoveModule) {
      Callbacks?.OnProgress?.('Hooks', `Running preRemove module '${manifest.hooks.preRemoveModule}'...`);
      await ExecuteHookModule(manifest.hooks.preRemoveModule, {
        App: existingApp,
        RepoRoot: context.RepoRoot,
        Provider: context.DatabaseProvider,
        ContextUser: context.ContextUser,
        Callbacks: context.Callbacks,
        Manifest: manifest,
      }, context, manifest);
    }

    // Step 3: Database cleanup FIRST — metadata + schema (the hard-to-undo, failure-prone
    // part). Doing it BEFORE any filesystem mutation means a DB failure aborts with the
    // config / package.json / client bootstrap still intact, instead of leaving a
    // half-removed app whose files are stripped but whose schema/metadata remain (B20).
    // Skipped entirely when another app shares the schema (B14). Skipped on resume once
    // checkpointed — metadata/teardown/schema-drop are all no-ops against an already-removed
    // target anyway, but skipping avoids redundant work and (for teardown) re-running
    // seed-migration DELETE scripts that assume the rows are still present.
    if (!IsStepDone(REMOVE_STEP_ORDER, resumeCheckpoint, 'DbCleanupDone')) {
      const runDbCleanup = async (): Promise<AppOperationResult | null> => {
        const shareCheck: SchemaShareCheck = existingApp.SchemaName
          ? await CheckSchemaSharedByOtherApps(context.ContextUser, existingApp.SchemaName, existingApp.ID)
          : { Shared: false, CheckFailed: false };
        const schemaShared = shareCheck.Shared;
        const shareCheckError = shareCheck.CheckFailed
          ? `Could not determine whether schema '${existingApp.SchemaName}' is shared by other Open Apps (share-check query failed): ${shareCheck.ErrorMessage ?? 'unknown error'}`
          : undefined;
        if (schemaShared && !shareCheck.CheckFailed) {
          Callbacks?.OnWarn?.('Schema', `Schema '${existingApp.SchemaName}' is still used by another installed Open App — skipping metadata + schema removal to protect co-tenant data.`);
        }

        let metadataResult: { Success: boolean; ErrorMessage?: string; MutatedEntityNames?: string[] } = { Success: true };
        if (existingApp.SchemaName && !schemaShared) {
          Callbacks?.OnProgress?.('Metadata', `Removing entity metadata for schema '${existingApp.SchemaName}'...`);
          const declaredApplicationIds = await ExtractDeclaredApplicationIds(manifest, context, appSource);
          metadataResult = await RemoveAppEntityMetadata(existingApp.SchemaName, context.ContextUser, Callbacks, context.DatabaseProvider, {
            DatabaseProvider: context.DatabaseProvider,
            MJCoreSchema: context.MJCoreSchema,
            DeclaredApplicationIds: declaredApplicationIds,
          });
          for (const name of metadataResult.MutatedEntityNames ?? []) {
            removeMutatedEntities.add(name);
          }
        } else if (context.DatabaseProvider && (await HasAnyAppMetadataOverrides(context.DatabaseProvider, context.ContextUser))) {
          const declaredApplicationIds = await ExtractDeclaredApplicationIds(manifest, context, appSource);
          if (declaredApplicationIds.length > 0) {
            const overrideCleanup = await CleanupAppMetadataOverrides(
              context.DatabaseProvider,
              declaredApplicationIds,
              context.ContextUser,
              Callbacks,
            );
            for (const name of overrideCleanup.MutatedEntityNames) {
              removeMutatedEntities.add(name);
            }
          }
        }

        let teardownResult: InternalResult = { Success: true };
        if (!options.KeepData && metadataResult.Success && !shareCheckError) {
          teardownResult = await HandleTeardown(manifest, context, appSource);
          if (!teardownResult.Success) {
            Callbacks?.OnError?.('Metadata', `Teardown failed: ${teardownResult.ErrorMessage}`);
          }
        }

        let schemaDropError: string | undefined;
        if (!options.KeepData && existingApp.SchemaName && !schemaShared && metadataResult.Success && teardownResult.Success) {
          const dropResult = await DropSchemaAndReport(existingApp.SchemaName, existingApp.Name, 'Schema', {
            allowDoubleUnderscore: options.AllowDoubleUnderscoreSchema === true,
            CoreSchema: context.MJCoreSchema,
          }, context);
          schemaDropError = dropResult.Success ? undefined : dropResult.ErrorMessage;
        }

        const removalErrors = [
          shareCheckError,
          teardownResult.Success ? undefined : teardownResult.ErrorMessage,
          metadataResult.Success ? undefined : metadataResult.ErrorMessage,
          schemaDropError,
        ].filter((e): e is string => !!e);
        if (removalErrors.length > 0) {
          const combined = removalErrors.join('; ');
          await RecordInstallHistoryEntry(context.ContextUser, existingApp.ID, 'Remove', manifest, {
            Success: false,
            DurationSeconds: GetDurationSeconds(startTime),
            StartedAt: new Date(startTime),
            EndedAt: new Date(),
            Summary: `Remove failed: ${combined}`,
          });
          await SetAppStatus(context.ContextUser, existingApp.ID, 'Error');
          return BuildFailureResult('Remove', options.AppName, existingApp.Version, 'Schema', startTime, combined);
        }
        await DeleteAppDependencies(context.ContextUser, existingApp.ID);
        await ExecutePostMigrationTasksSafe(context, 'open-app-remove', options.AppName, existingApp.SchemaName ?? undefined, options.Verbose, removeMutatedEntities);
        // The checkpoint tells co-tenants that this app no longer needs the schema, so an app that
        // keeps its data does not write it and repeats the cleanup on a resume.
        if (!options.KeepData) {
          await SetAppStep(context.ContextUser, existingApp.ID, 'DbCleanupDone');
        }
        return null;
      };

      const dbFailure = existingApp.SchemaName
        ? await WithSchemaTeardownLock(existingApp.SchemaName, runDbCleanup)
        : await runDbCleanup();
      if (dbFailure) {
        return dbFailure;
      }
    }

    // Steps 4-7: Remove config, client bootstrap, angular.json excludes, and package refs
    // (parallel where they write to different files) — only AFTER DB cleanup succeeded.
    // Skipped entirely on resume once checkpointed — these are file overwrites/removals that
    // are safe to redo, but skipping avoids a redundant (slow) package install below.
    if (!IsStepDone(REMOVE_STEP_ORDER, resumeCheckpoint, 'FilesRemoved')) {
      Callbacks?.OnProgress?.('Config', 'Removing config, client bootstrap, and package references...');

      // Collect other installed apps' manifests so we don't remove shared prebundle excludes
      const otherManifests = await ListOtherAppManifests(options.AppName, context);

      // Same shared-survival rule for npm deps: any package another installed app still
      // declares (server/client/shared) must survive this app's removal, or the survivor's
      // next boot fails on a missing dependency.
      const retainPackages = ListDeclaredPackageNames(otherManifests);

      await Promise.all([
        Promise.resolve(RemoveServerDynamicPackages(context.RepoRoot, options.AppName, context.ServerPackagePath)),
        Promise.resolve(manifest.schema ? RemoveEntityPackageMapping(context.RepoRoot, manifest.schema.name, context.ServerPackagePath) : undefined),
        Promise.resolve(manifest.schema ? RemoveExcludeSchema(context.RepoRoot, manifest.schema.name, context.ServerPackagePath) : undefined),
        Promise.resolve(HandleAngularPrebundleExcludeRemoval(manifest, otherManifests, context)),
        Promise.resolve(
          RemoveAppPackages({
            RepoRoot: context.RepoRoot,
            ServerPackages: manifest.packages?.server ?? [],
            ClientPackages: manifest.packages?.client ?? [],
            SharedPackages: manifest.packages?.shared ?? [],
            Version: existingApp.Version,
            ServerPackagePath: context.ServerPackagePath,
            ClientPackagePath: context.ClientPackagePath,
            PackageManager: context.PackageManager,
            AdditionalTargets: context.AdditionalTargets,
            RetainPackages: retainPackages,
          }),
        ),
      ]);

      // Package install must run after package.json changes are written
      Callbacks?.OnProgress?.('Packages', 'Running package install...');
      const installResult = await RunPackageInstallAsync(context.RepoRoot, options.Verbose, undefined, context.PackageManager);
      if (!installResult.Success) {
        Callbacks?.OnWarn?.('Packages', `Package install warning during removal: ${installResult.ErrorMessage}`);
      }
      if (!options.KeepData) {
        await SetAppStep(context.ContextUser, existingApp.ID, 'FilesRemoved');
      }
    }

    // Step 8: Update records. Clear the checkpoint and flip Status='Removed' in ONE write —
    // previously these were two separate calls with the audit-history write sandwiched in
    // between, leaving a window where a crash left the row at 'Removing' with a history entry
    // that already said success. Writing the terminal state first (checkpoint cleared, status
    // Removed) means a crash after this point has nothing left to resume — the remove is
    // already done from the row's point of view — and the history write below is purely
    // best-effort audit, matching the Install/Upgrade paths (B31).
    await UpdateAppRecord(context.ContextUser, existingApp.ID, {
      Status: 'Removed',
      LastCompletedStep: null,
      // Cleared alongside LastCompletedStep by convention (see SetAppStep) — this write bypasses
      // SetAppStep for the single-call Status+checkpoint atomicity above, so it must clear this
      // column explicitly to keep the pairing invariant local rather than relying on it holding
      // transitively via every other code path.
      LastCompletedStepTargetVersion: null,
    });
    try {
      await RecordInstallHistoryEntry(context.ContextUser, existingApp.ID, 'Remove', manifest, {
        Success: true,
        DurationSeconds: GetDurationSeconds(startTime),
        StartedAt: new Date(startTime),
        EndedAt: new Date(),
        Summary: options.KeepData ? 'Removed (data kept)' : 'Removed (data dropped)',
      });
    } catch (histErr: unknown) {
      Callbacks?.OnWarn?.('Record', `App removed, but the history audit entry could not be written: ${histErr instanceof Error ? histErr.message : String(histErr)}`);
    }

    Callbacks?.OnSuccess?.('Remove', `Successfully removed ${options.AppName}`);

    return {
      Success: true,
      Action: 'Remove',
      AppName: options.AppName,
      Version: existingApp.Version,
      DurationSeconds: GetDurationSeconds(startTime),
      Summary: options.KeepData ? 'App removed (database schema preserved)' : 'App removed',
      MutatedEntityNames: Array.from(removeMutatedEntities),
    };
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    const phase: ErrorPhase = error instanceof OpenAppPhaseError ? error.Phase : 'Schema';
    if (removeAppId) {
      try {
        if (removeManifest) {
          await RecordFailureHistory(context.ContextUser, removeAppId, 'Remove', removeManifest, phase, message, startTime);
        }
        await SetAppStatus(context.ContextUser, removeAppId, 'Error');
      } catch {
        /* best effort */
      }
    }
    Callbacks?.OnError?.('Remove', message);
    return BuildFailureResult('Remove', options.AppName, '', phase, startTime, message);
  }
}

/**
 * The parsed manifests of every installed app other than `appName` (status `Removed` excluded).
 * A corrupt OTHER-app manifest is skipped with a warning: it must not break an operation on THIS
 * app (B24).
 */
async function ListOtherAppManifests(appName: string, context: OrchestratorContext): Promise<MJAppManifest[]> {
  const otherApps = (await ListInstalledApps(context.ContextUser)).filter((a) => a.Name !== appName && a.Status !== 'Removed');
  return otherApps.flatMap((a) => {
    try {
      return [JSON.parse(a.ManifestJSON) as MJAppManifest];
    } catch {
      context.Callbacks?.OnWarn?.('Config', `Ignoring app '${a.Name}' when computing shared excludes — its ManifestJSON could not be parsed.`);
      return [];
    }
  });
}

/** Every npm package name the manifests declare, across server, client and shared, deduplicated. */
function ListDeclaredPackageNames(manifests: MJAppManifest[]): string[] {
  const names = manifests.flatMap((m) => [...(m.packages?.server ?? []), ...(m.packages?.client ?? []), ...(m.packages?.shared ?? [])].map((p) => p.name));
  return [...new Set(names)];
}

// ─────────────────────────────────────────────────────────────────────────────
// DISABLE / ENABLE
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Disables an installed app without removing it.
 */
export async function DisableApp(appName: string, context: OrchestratorContext): Promise<AppOperationResult> {
  const startTime = Date.now();
  const app = await FindInstalledApp(context.ContextUser, appName);
  if (!app) {
    return BuildFailureResult('Install', appName, '', 'Config', startTime, `App '${appName}' is not installed`);
  }
  // Mutex: disabling mid-install/upgrade/remove would flip Status away from what that
  // operation's resume logic expects to see, corrupting its checkpoint read.
  if (!SETTLED_STATUSES.has(app.Status)) {
    return BuildMutexConflictResult('Install', appName, app.Version, startTime, app.Status, 'disable');
  }

  const toggle = ToggleServerDynamicPackages(context.RepoRoot, appName, false, context.ServerPackagePath);
  if (!toggle.Success) {
    // Don't flip the DB status when the config edit failed — that desyncs the DB
    // from mj.config.cjs and would report success on a half-applied disable (B25).
    return BuildFailureResult('Install', appName, app.Version, 'Config', startTime, toggle.ErrorMessage ?? 'Failed to update dynamicPackages.server in mj.config.cjs');
  }
  await SetAppStatus(context.ContextUser, app.ID, 'Disabled');

  return {
    Success: true,
    Action: 'Install', // No 'Disable' action type
    AppName: appName,
    Version: app.Version,
    DurationSeconds: GetDurationSeconds(startTime),
    Summary: 'App disabled. Restart MJAPI and rebuild MJExplorer.',
  };
}

/**
 * Re-enables a disabled app.
 */
export async function EnableApp(appName: string, context: OrchestratorContext): Promise<AppOperationResult> {
  const startTime = Date.now();
  const app = await FindInstalledApp(context.ContextUser, appName);
  if (!app) {
    return BuildFailureResult('Install', appName, '', 'Config', startTime, `App '${appName}' is not installed`);
  }
  // Mutex: see DisableApp — enabling mid-install/upgrade/remove would corrupt that operation's
  // in-progress state the same way.
  if (!SETTLED_STATUSES.has(app.Status)) {
    return BuildMutexConflictResult('Install', appName, app.Version, startTime, app.Status, 'enable');
  }

  const toggle = ToggleServerDynamicPackages(context.RepoRoot, appName, true, context.ServerPackagePath);
  if (!toggle.Success) {
    return BuildFailureResult('Install', appName, app.Version, 'Config', startTime, toggle.ErrorMessage ?? 'Failed to update dynamicPackages.server in mj.config.cjs');
  }
  await SetAppStatus(context.ContextUser, app.ID, 'Active');

  return {
    Success: true,
    Action: 'Install',
    AppName: appName,
    Version: app.Version,
    DurationSeconds: GetDurationSeconds(startTime),
    Summary: 'App enabled. Restart MJAPI and rebuild MJExplorer.',
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// INTERNAL HELPERS
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Internal result type used by orchestrator helper functions.
 */
interface InternalResult {
  Success: boolean;
  ErrorMessage?: string;
  AppId?: string;
  DepsToInstall?: Array<{ AppName: string; Repository: string; VersionRange: string; Subpath?: string; Version?: string; Ref?: string }>;
  /** True when package.json was updated but npm install failed (e.g., auth issue) */
  PackageJsonUpdated?: boolean;
  /** True when a NEW schema was actually created (vs an existing one reused) — for rollback (B18). */
  Created?: boolean;
}

/** Minimal installed-app record read by {@link ResolveDependencyChain}. */
interface DependencyInstalledApp {
  Name: string;
  Version: string;
  Status: AppStatus;
  RepositoryURL: string;
  Subpath?: string | null;
  /** Recorded manifest JSON from the database; omitted when discovered from host files. */
  ManifestJSON?: string;
}

/**
 * Resolves the FULL transitive dependency graph for a manifest, returning any
 * uninstalled dependencies that need to be installed first, in leaf-first order.
 *
 * Unlike a single-level resolve, this reads what every reachable dependency itself
 * depends on (an installed app's recorded manifest, otherwise the manifest in its
 * repository) so the complete graph is known up front — which is what makes genuine
 * cross-repo cycle detection (A -> B -> A) possible before any install work begins. The installed
 * apps come from `listInstalledApps` (database records for DB-backed flows, host files for
 * `--packages-only` upgrades, or none for `--packages-only` installs). A `file:` dependency is
 * refused unless the app itself comes from a local folder. The packages of every local dependency
 * to install are checked against the workspace here, before the first dependency installs. The
 * installed apps in `fromHead` are read from their default branches (a local app: its folder)
 * first.
 */
async function ResolveDependencyChain(
  manifest: MJAppManifest,
  context: PackageStepContext,
  appSource: OpenAppSource,
  listInstalledApps: () => Promise<DependencyInstalledApp[]>,
  fromHead: DependenciesFromHead = [],
  depRef?: string,
): Promise<InternalResult> {
  // The names in `fromHead` are checked below, also for an app that has no dependencies to resolve.
  const namesToCheck = fromHead === 'all' ? [] : fromHead;
  if (Object.keys(manifest.dependencies ?? {}).length === 0 && namesToCheck.length === 0) {
    return { Success: true };
  }
  const localDependencyError = DescribeUntrustedLocalDependency(manifest.name, appSource.Locator, manifest.dependencies);
  if (localDependencyError) {
    return { Success: false, ErrorMessage: localDependencyError };
  }

  context.Callbacks?.OnProgress?.('Dependencies', 'Resolving dependency graph...');

  const installedApps = await listInstalledApps();
  const installedMap: InstalledAppMap = {};
  for (const app of installedApps) {
    // Only a genuinely completed install/upgrade satisfies a dependency. An app stuck at
    // 'Installing'/'Upgrading'/'Error' (e.g. from a prior crashed run) is NOT satisfied —
    // treating it as AlreadyInstalled would silently skip it forever, leaving a broken
    // dependency invisible on every future retry. Excluding it here re-queues it into
    // depsToInstall, so InstallDependencies calls InstallApp on it again and resumes it
    // from its checkpoint instead of restarting or skipping it.
    if (app.Status !== 'Active' && app.Status !== 'Disabled') {
      continue;
    }
    // The app being upgraded: its new manifest is the graph's root, and its record is about to be replaced.
    if (app.Name === manifest.name) {
      continue;
    }
    const appFromHead = fromHead === 'all' || fromHead.includes(app.Name);
    installedMap[app.Name] = {
      Version: app.Version,
      Repository: app.RepositoryURL,
      Subpath: app.Subpath,
      Dependencies: app.ManifestJSON !== undefined ? ReadInstalledDependencies(app as InstalledAppInfo, context, appFromHead) : undefined,
      FromHead: appFromHead,
    };
  }

  const unknown = namesToCheck.filter((name) => !installedMap[name]);
  if (unknown.length > 0) {
    return { Success: false, ErrorMessage: `Cannot read dependencies from the default branch of ${unknown.map((name) => `'${name}'`).join(', ')}: not another app that is installed (Active or Disabled)` };
  }

  // Zod infers object variant fields as optional; DependencyValue requires them.
  // The runtime schema validates they're present, so this narrowing is safe.
  const dependencies = (manifest.dependencies ?? {}) as Record<string, DependencyValue>;
  const root: RootApp = {
    AppName: manifest.name,
    Repository: manifest.repository,
    Dependencies: dependencies,
  };

  const localManifests = new Map<string, MJAppManifest>();
  const manifestCache = new Map<string, ManifestFetchResult>();
  const result = await ResolveDependencyGraph(
    root,
    installedMap,
    BuildManifestFetcher(context, localManifests, manifestCache),
    (repoUrl, versionRange, depSubpath, depAppName) =>
      ResolveDependencyVersionForGraph(repoUrl, versionRange, context, manifestCache, depSubpath, depAppName, depRef),
  );
  for (const warning of result.Warnings ?? []) {
    context.Callbacks?.OnWarn?.('Dependencies', warning);
  }
  if (!result.Success) {
    return { Success: false, ErrorMessage: result.ErrorMessage };
  }

  const depsToInstall = (result.InstallOrder ?? [])
    .filter((d) => !d.AlreadyInstalled)
    .map((d) => ({
      AppName: d.AppName,
      Repository: d.Repository,
      VersionRange: d.VersionRange,
      Subpath: d.Subpath,
      Version: d.ResolvedVersion,
      Ref: d.ResolvedRef,
    }));

  const depManifests = depsToInstall.flatMap((dep) => localManifests.get(dep.Repository) ?? []);
  const workspaceCheck = await CheckWorkspacePackagesOf(depManifests, 'dependency packages', context);
  if (!workspaceCheck.Success) {
    return workspaceCheck;
  }
  return { Success: true, DepsToInstall: depsToInstall };
}

/**
 * What an installed app depends on, read from its persisted `ManifestJSON` (the documented source
 * of truth, saved in the same write as `Version`). Returns undefined, after a warning, when that
 * cannot be read: the graph then reads the manifest from the app's source, at the installed
 * version or, with `fromHead`, on the default branch. A `file:` dependency the app may not declare
 * is left out, after a warning.
 */
function ReadInstalledDependencies(app: InstalledAppInfo, context: PackageStepContext, fromHead: boolean): Record<string, DependencyValue> | undefined {
  const recorded = ParseManifestDependencies(app.ManifestJSON);
  if (!recorded.Success || !recorded.Dependencies) {
    context.Callbacks?.OnWarn?.(
      'Dependencies',
      `Could not read the recorded dependencies of installed app '${app.Name}' (${recorded.Errors?.join(', ')}). If this operation needs them, they are read from ${app.RepositoryURL} ${fromHead ? 'on its default branch' : `at version ${app.Version}`}.`,
    );
    return undefined;
  }
  const dependencies = recorded.Dependencies as Record<string, DependencyValue>;
  const untrusted = FindUntrustedLocalDependencies(app.RepositoryURL, dependencies);
  if (untrusted.length === 0) {
    return dependencies;
  }
  context.Callbacks?.OnWarn?.(
    'Dependencies',
    `${DescribeUntrustedLocalDependency(app.Name, app.RepositoryURL, dependencies)} They are ignored.`,
  );
  return Object.fromEntries(Object.entries(dependencies).filter(([name]) => !untrusted.includes(name)));
}

/**
 * Builds a {@link ManifestFetcher} that retrieves and validates a dependency's
 * manifest from its source (at the resolved version when given). Used by the graph
 * builder to walk transitive deps. Each manifest read from a local folder is kept in
 * `localManifests`, keyed by its locator.
 */
function BuildManifestFetcher(
  context: PackageStepContext,
  localManifests: Map<string, MJAppManifest>,
  manifestCache?: Map<string, ManifestFetchResult>,
): ManifestFetcher {
  return async (repoUrl: string, subpath?: string, version?: string, appName?: string, ref?: string) => {
    const fetched = await FetchDependencyManifest(
      repoUrl,
      {
        GitHubOptions: context.GitHubOptions,
        Subpath: subpath,
        AppName: appName,
        RepoRoot: context.RepoRoot,
        ...(ref ? { Ref: ref } : {}),
      },
      ref ? undefined : version,
      manifestCache,
    );
    if (!fetched.Success || !fetched.ManifestJSON) {
      return { Success: false, ErrorMessage: fetched.ErrorMessage ?? 'Failed to fetch manifest' };
    }
    const parsed = ParseAndValidateManifest(fetched.ManifestJSON);
    if (!parsed.Success || !parsed.Manifest) {
      return { Success: false, ErrorMessage: `Invalid manifest: ${parsed.Errors?.join(', ')}` };
    }
    const localDependencyError = DescribeUntrustedLocalDependency(parsed.Manifest.name, repoUrl, parsed.Manifest.dependencies);
    if (localDependencyError) {
      return { Success: false, ErrorMessage: localDependencyError };
    }
    if (IsLocalAppLocator(repoUrl)) {
      localManifests.set(repoUrl, parsed.Manifest);
    }
    return {
      Success: true,
      Manifest: {
        name: parsed.Manifest.name,
        repository: parsed.Manifest.repository,
        version: parsed.Manifest.version,
        dependencies: (parsed.Manifest.dependencies ?? {}) as Record<string, DependencyValue>,
      },
    };
  };
}

function PinSqlSourceVersion(inner: OpenAppSource, sqlVersion: string | undefined): OpenAppSource {
  return {
    get Locator() {
      return inner.Locator;
    },
    get Subpath() {
      return inner.Subpath;
    },
    get Ref() {
      return inner.Ref;
    },
    get PackageVersionStrategy() {
      return inner.PackageVersionStrategy;
    },
    FetchManifest: (v?: string) => inner.FetchManifest(v),
    CopySqlDirectory: (directory: string, _version: string | undefined, targetDir: string) =>
      inner.CopySqlDirectory(directory, sqlVersion, targetDir),
    ValidateVersion: (v: string) => inner.ValidateVersion(v),
    ...(inner.ValidateRef ? { ValidateRef: (r: string) => inner.ValidateRef!(r) } : {}),
    GetLatestVersion: () => inner.GetLatestVersion(),
    DescribeUnresolvedVersion: () => inner.DescribeUnresolvedVersion(),
    ListVersions: () => inner.ListVersions(),
    ForManifest: (m) => inner.ForManifest(m),
  };
}

/**
 * Fetches a manifest through `source`, memoizing the result in `cache` when provided
 * so version selection and install/graph construction never fetch the same tag twice.
 */
async function FetchManifestCached(
  source: OpenAppSource,
  version: string | undefined,
  cache?: Map<string, ManifestFetchResult>,
): Promise<ManifestFetchResult> {
  const key = `${source.Locator}\u0000${source.Subpath ?? ''}\u0000${version ?? source.Ref ?? ''}`;
  if (cache) {
    const hit = cache.get(key);
    if (hit) {
      return hit;
    }
  }
  const result = await source.FetchManifest(version);
  if (cache && result.Success) {
    cache.set(key, result);
  }
  return result;
}

/**
 * Fetches a dependency's manifest. A source that throws (a rate limit while it looks for a version
 * tag) is a failed fetch: thrown out of {@link UpgradeApp} it would mark the app being upgraded as
 * `Error`, although nothing has changed yet.
 */
async function FetchDependencyManifest(
  repoUrl: string,
  sourceContext: SourceContext,
  version?: string,
  manifestCache?: Map<string, ManifestFetchResult>,
): Promise<ManifestFetchResult> {
  try {
    const source = ResolveAppSource(repoUrl, sourceContext);
    return await FetchManifestCached(source, version, manifestCache);
  } catch (error: unknown) {
    return { Success: false, ErrorMessage: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * Returns why an app may not declare its `file:` dependencies, or undefined when it may. Only an
 * app read from a local folder may name another folder of the consumer repository; an app from
 * GitHub may not reach into the repository it is installed into.
 */
function DescribeUntrustedLocalDependency(
  appName: string,
  appLocator: string,
  dependencies: MJAppManifest['dependencies'],
): string | undefined {
  const local = FindUntrustedLocalDependencies(appLocator, dependencies).map((name) => {
    const value = dependencies?.[name];
    return `${name} (${typeof value === 'string' ? value : value?.repository})`;
  });
  if (local.length === 0) {
    return undefined;
  }
  return `App '${appName}' from ${appLocator} declares local dependencies: ${local.join(', ')}. `
    + `Only an app installed from a local folder may depend on a file: locator.`;
}

/** The names of the `file:` dependencies that an app read from `appLocator` may not declare. */
function FindUntrustedLocalDependencies(appLocator: string, dependencies: MJAppManifest['dependencies']): string[] {
  if (IsLocalAppLocator(appLocator)) {
    return [];
  }
  return Object.entries(dependencies ?? {})
    .filter(([, value]) => typeof value !== 'string' && IsLocalAppLocator(value.repository ?? ''))
    .map(([name]) => name);
}

/**
 * Returns why a local app folder cannot give the migrations and teardown scripts of the installed
 * version, or undefined when it can. Returns undefined for a GitHub source and for an app without
 * migrations, because remove reads no SQL files from the folder then.
 */
async function DescribeLocalFolderMismatch(
  manifest: MJAppManifest,
  source: OpenAppSource,
  installedVersion: string,
): Promise<string | undefined> {
  if (!IsLocalAppLocator(source.Locator) || !manifest.migrations) {
    return undefined;
  }
  const check = await source.ValidateVersion(installedVersion);
  if (check.Exists) {
    return undefined;
  }
  return `${check.ErrorMessage} Remove reads the migrations and teardown scripts of version ${installedVersion} from the folder. `
    + `Put the folder back to version ${installedVersion}, or upgrade the app first. Nothing has been changed.`;
}

/**
 * Installs the resolved dependencies sequentially in the leaf-first order
 * produced by the graph resolution. Each dependency is installed via
 * `install` ({@link InstallApp}, or {@link InstallAppPackages} for the package
 * step) with `_skipDependencyResolution` set — its own transitive
 * dependencies appear earlier in the order and are therefore already installed,
 * so re-resolving here would be redundant (and, for any cycle that slipped the
 * up-front check, unbounded).
 *
 * Inherited options that affect install BEHAVIOR (verbosity, the schema-name
 * override, the package-only and database-only modes) are forwarded from the parent so a flag set on the top-level call
 * also governs the dependency installs. App-identity options (Source, Version)
 * are NOT forwarded — each dependency has its own source and installs at the
 * version the graph resolution chose for it, rather than inheriting the parent's
 * pin. The forwarded set is explicit so new flags require a deliberate decision
 * about whether they apply to dependencies.
 */
async function InstallDependencies(
  deps: Array<{ AppName: string; Repository: string; VersionRange: string; Subpath?: string; Version?: string; Ref?: string }>,
  context: PackageStepContext,
  inherited: PassthroughInstallOptions,
  install: (options: InstallOptions) => Promise<AppOperationResult>,
): Promise<InternalResult> {
  for (const dep of deps) {
    if (!dep.Repository) {
      return {
        Success: false,
        ErrorMessage: `Dependency '${dep.AppName}' is not installed and no repository URL was provided in the manifest. Use the object form: { "version": "${dep.VersionRange}", "repository": "https://github.com/..." }`,
      };
    }
    const targetDesc = dep.Ref ? ` at ref '${dep.Ref}'` : dep.Version ? ` v${dep.Version}` : '';
    context.Callbacks?.OnProgress?.('Dependencies', `Installing dependency from ${dep.Repository}${targetDesc}...`);
    // The graph resolution already resolved either an explicit git ref (when --ref/--dep-ref was
    // passed and exists on this repo) or the highest published version satisfying the declared
    // range, fetched that manifest and checked it against every other parent's range.
    const result = await install({
      Source: dep.Repository,
      Subpath: dep.Subpath,
      // Mutually exclusive: install by explicit git ref when resolved, else by semver version.
      Version: dep.Ref ? undefined : dep.Version,
      ...(dep.Ref ? { Ref: dep.Ref } : {}),
      _skipDependencyResolution: true,
      AllowDoubleUnderscoreSchema: inherited.AllowDoubleUnderscoreSchema,
      Verbose: inherited.Verbose,
      ...(inherited.LocalWorkspace ? { LocalWorkspace: inherited.LocalWorkspace } : {}),
      ...(inherited._workspacePackageNames !== undefined ? { _workspacePackageNames: inherited._workspacePackageNames } : {}),
      ...(inherited.PackagesOnly ? { PackagesOnly: true } : {}),
      ...(inherited.DatabaseOnly ? { DatabaseOnly: true } : {}),
    });
    if (!result.Success) {
      return { Success: false, ErrorMessage: `Failed to install dependency: ${result.ErrorMessage}` };
    }
  }
  return { Success: true };
}

/**
 * Resolves a dependency for graph construction. When `depRef` is set (from `--dep-ref` or
 * propagated from `--ref`) and the dependency is a GitHub repo, tries `depRef` first:
 * - If the ref exists, validates the manifest and checks version/MJ compatibility (warning
 *   rather than failing when an unreleased branch version matches the major release line).
 * - If the repository is readable and simply does not have `depRef` (e.g. a third-party app
 *   with no `next` branch), logs a clear warning and falls back to normal published version
 *   resolution via {@link ResolveDependencyVersion}.
 * - If the repository is unreadable or rate-limited, surfaces that error immediately rather
 *   than masking it behind a fallback.
 */
async function ResolveDependencyVersionForGraph(
  repoUrl: string,
  versionRange: string,
  context: PackageStepContext,
  manifestCache: Map<string, ManifestFetchResult>,
  subpath?: string,
  appName?: string,
  depRef?: string,
): Promise<{ Version?: string; Ref?: string; ErrorMessage?: string }> {
  if (!depRef || IsLocalAppLocator(repoUrl)) {
    return ResolveDependencyVersion(
      repoUrl,
      versionRange,
      context.GitHubOptions,
      context.RepoRoot,
      context.MJVersion,
      manifestCache,
      subpath,
      appName,
    );
  }

  const depSource = ResolveAppSource(repoUrl, {
    GitHubOptions: context.GitHubOptions,
    Subpath: subpath,
    AppName: appName,
    RepoRoot: context.RepoRoot,
    Ref: depRef,
  });

  if (!depSource.ValidateRef) {
    return ResolveDependencyVersion(
      repoUrl,
      versionRange,
      context.GitHubOptions,
      context.RepoRoot,
      context.MJVersion,
      manifestCache,
      subpath,
      appName,
    );
  }

  const refCheck = await depSource.ValidateRef(depRef);
  if (!refCheck.Exists) {
    if (refCheck.RepoReadable === false) {
      return { ErrorMessage: refCheck.ErrorMessage ?? `Cannot read dependency repository ${repoUrl}` };
    }
    context.Callbacks?.OnWarn?.(
      'Dependencies',
      `Git ref '${depRef}' not found in ${repoUrl} for dependency '${appName ?? repoUrl}'; falling back to published version resolution.`,
    );
    return ResolveDependencyVersion(
      repoUrl,
      versionRange,
      context.GitHubOptions,
      context.RepoRoot,
      context.MJVersion,
      manifestCache,
      subpath,
      appName,
    );
  }

  const fetched = await FetchManifestCached(depSource, undefined, manifestCache);
  if (!fetched.Success || !fetched.ManifestJSON) {
    return { ErrorMessage: fetched.ErrorMessage ?? `Failed to fetch manifest from ${repoUrl} at ref '${depRef}'` };
  }
  const parsed = ParseAndValidateManifest(fetched.ManifestJSON);
  if (!parsed.Success || !parsed.Manifest) {
    return { ErrorMessage: `Invalid manifest at ref '${depRef}': ${parsed.Errors?.join(', ')}` };
  }

  const depManifest = parsed.Manifest;
  const trimmedRange = (versionRange ?? '').trim();
  const isConstrained = trimmedRange !== '' && trimmedRange !== '*' && trimmedRange.toLowerCase() !== 'latest';
  if (isConstrained) {
    const depCompat = CheckDependencyVersionCompatibility(depManifest.version, trimmedRange);
    if (!depCompat.Compatible) {
      if (IsOnCompatibleMajorLine(depManifest.version, trimmedRange)) {
        context.Callbacks?.OnWarn?.(
          'Dependencies',
          `Dependency '${appName ?? depManifest.name}' at ref '${depRef}' has version ${depManifest.version}, ` +
          `which does not strictly satisfy '${trimmedRange}', but matches the major release line — continuing.`,
        );
      } else {
        return {
          ErrorMessage: `Dependency '${appName ?? depManifest.name}' at ref '${depRef}' has version ${depManifest.version}, ` +
            `which is incompatible with required range '${trimmedRange}': ${depCompat.Message ?? 'version mismatch'}`,
        };
      }
    }
  }

  const mjCompat = CheckMJVersionCompatibility(context.MJVersion, depManifest.mjVersionRange);
  if (!mjCompat.Compatible) {
    if (IsOnCompatibleMajorLine(context.MJVersion, depManifest.mjVersionRange)) {
      context.Callbacks?.OnWarn?.(
        'Dependencies',
        `Dependency '${appName ?? depManifest.name}' at ref '${depRef}' (v${depManifest.version}) declares ` +
        `mjVersionRange '${depManifest.mjVersionRange}', which does not strictly match MJ ${context.MJVersion}, ` +
        `but matches the major release line — continuing.`,
      );
    } else {
      return {
        ErrorMessage: `Dependency '${appName ?? depManifest.name}' at ref '${depRef}' (v${depManifest.version}) ` +
          `is not compatible with MJ ${context.MJVersion} (requires '${depManifest.mjVersionRange}')`,
      };
    }
  }

  return { Ref: depRef };
}

/** Options for {@link SelectCompatiblePublishedVersion}. */
export interface SelectCompatibleVersionOptions {
  /** Source to list published versions and fetch candidate manifests from */
  Source: OpenAppSource;
  /** Current host MemberJunction version (e.g., '6.3.0-edge.3' or '6.2.0') */
  MJVersion: string;
  /** Optional dependency range constraint; omit or pass '*', '', 'latest' for unconstrained */
  VersionRange?: string;
  /** Optional manifest cache keyed by source+version to avoid duplicate GitHub fetches */
  ManifestCache?: Map<string, ManifestFetchResult>;
}

/** Result of {@link SelectCompatiblePublishedVersion}. */
export interface SelectCompatibleVersionResult {
  /** Selected version string without leading 'v' */
  Version?: string;
  /** Manifest JSON fetched for the selected version */
  ManifestJSON?: string;
  /** Actionable failure message when no compatible published version could be selected */
  ErrorMessage?: string;
}

/**
 * Selects the highest published version from `Source` that satisfies `VersionRange`
 * (when constrained, using prerelease-aware {@link CheckDependencyVersionCompatibility})
 * AND whose `mj-app.json` `mjVersionRange` is compatible with `MJVersion`.
 *
 * When `MJVersion` is stable (`semver.prerelease(MJVersion) === null`), stable releases
 * are tried highest-first before falling back to prereleases; when `MJVersion` is itself
 * a prerelease (e.g. `6.3.0-edge.3`), all matching candidates are ordered highest-first
 * by `semver.rcompare`.
 */
export async function SelectCompatiblePublishedVersion(
  options: SelectCompatibleVersionOptions,
): Promise<SelectCompatibleVersionResult> {
  const rawRange = (options.VersionRange ?? '').trim();
  const isConstrained = rawRange !== '' && rawRange !== '*' && rawRange.toLowerCase() !== 'latest';
  if (isConstrained && !semver.valid(rawRange) && !semver.validRange(rawRange)) {
    return { ErrorMessage: `version '${options.VersionRange}' is not a valid semver version or range` };
  }

  const rawVersions = await options.Source.ListVersions();
  const candidates = [...new Set(
    rawVersions
      .map((v) => semver.valid(v) ?? semver.valid(v.replace(/^v/, '')))
      .filter((v): v is string => v !== null),
  )].sort(semver.rcompare);

  if (candidates.length === 0) {
    if (isConstrained) {
      return { ErrorMessage: `no published versions found at ${options.Source.Locator} to satisfy '${options.VersionRange}'` };
    }
    const unresolvedReason = await options.Source.DescribeUnresolvedVersion();
    // Only suggest `--version HEAD` when the repo is readable and simply has no tags/releases.
    if (unresolvedReason.includes('no version tags or releases found') || unresolvedReason.includes('no versions in ')) {
      return {
        ErrorMessage: `${unresolvedReason}. No published versions were found — pass --version HEAD if you want to install from the default branch.`,
      };
    }
    return { ErrorMessage: unresolvedReason };
  }

  const matching = isConstrained
    ? candidates.filter((v) => CheckDependencyVersionCompatibility(v, rawRange).Compatible)
    : candidates;
  if (matching.length === 0) {
    return {
      ErrorMessage: `no published version at ${options.Source.Locator} satisfies '${options.VersionRange}' (latest available: ${candidates[0]})`,
    };
  }

  const mjIsPrerelease = semver.valid(options.MJVersion) != null && semver.prerelease(options.MJVersion) !== null;
  const ordered = mjIsPrerelease
    ? matching
    : [
        ...matching.filter((v) => semver.prerelease(v) === null),
        ...matching.filter((v) => semver.prerelease(v) !== null),
      ];

  let highestChecked: { Version: string; MJVersionRange: string } | undefined;
  let lastFetchError: string | undefined;

  for (const candidate of ordered) {
    const fetchResult = await FetchManifestCached(options.Source, candidate, options.ManifestCache);
    if (!fetchResult.Success || !fetchResult.ManifestJSON) {
      lastFetchError = fetchResult.ErrorMessage ?? lastFetchError;
      continue;
    }
    const parsed = ParseAndValidateManifest(fetchResult.ManifestJSON);
    if (!parsed.Success || !parsed.Manifest) {
      lastFetchError = `Invalid manifest at v${candidate}: ${parsed.Errors?.join(', ')}`;
      continue;
    }
    const compat = CheckMJVersionCompatibility(options.MJVersion, parsed.Manifest.mjVersionRange);
    if (compat.Compatible) {
      return { Version: candidate, ManifestJSON: fetchResult.ManifestJSON };
    }
    if (!highestChecked) {
      highestChecked = { Version: candidate, MJVersionRange: parsed.Manifest.mjVersionRange };
    }
  }

  if (highestChecked) {
    const scope = isConstrained ? ` satisfying '${options.VersionRange}'` : '';
    return {
      ErrorMessage:
        `No published version of ${options.Source.Locator}${scope} is compatible with MJ version ${options.MJVersion} ` +
        `(latest checked: v${highestChecked.Version}, requires '${highestChecked.MJVersionRange}')`,
    };
  }

  return {
    ErrorMessage: lastFetchError ?? `Could not fetch a valid manifest for any published version of ${options.Source.Locator}`,
  };
}

/**
 * Resolves the version a dependency should install at, given the declared range. Returns the
 * highest published version (from the repo's releases + semver tags) that satisfies the range
 * and, when `mjVersion` is supplied, whose manifest `mjVersionRange` is compatible with the
 * running MJ version.
 *
 * Exported for unit testing of the range-resolution logic.
 */
export async function ResolveDependencyVersion(
  repoUrl: string,
  versionRange: string,
  options: GitHubClientOptions,
  repoRoot?: string,
  mjVersion?: string,
  manifestCache?: Map<string, ManifestFetchResult>,
  subpath?: string,
  appName?: string,
): Promise<{ Version?: string; ErrorMessage?: string }> {
  const range = (versionRange ?? '').trim();
  const isUnconstrained = range === '' || range === '*' || range.toLowerCase() === 'latest';
  // Legacy callers without mjVersion treat empty / '*' / 'latest' as unconstrained.
  if (isUnconstrained && !mjVersion) {
    return { Version: undefined };
  }
  // An exact version is a 1-element "range" — pin it directly.
  if (!isUnconstrained && semver.valid(range)) {
    return { Version: range.replace(/^v/, '') };
  }
  if (!isUnconstrained && !semver.validRange(range)) {
    return { ErrorMessage: `version '${versionRange}' is not a valid semver version or range` };
  }

  const source = ResolveAppSource(repoUrl, {
    GitHubOptions: options,
    Subpath: subpath,
    AppName: appName,
    RepoRoot: repoRoot,
  });

  if (mjVersion) {
    const selected = await SelectCompatiblePublishedVersion({
      Source: source,
      MJVersion: mjVersion,
      VersionRange: isUnconstrained ? undefined : range,
      ManifestCache: manifestCache,
    });
    return selected.Version ? { Version: selected.Version } : { ErrorMessage: selected.ErrorMessage };
  }

  const candidates = [...new Set(
    (await source.ListVersions())
      .map((v) => semver.valid(v) ?? semver.valid(v.replace(/^v/, '')))
      .filter((v): v is string => v !== null),
  )].sort(semver.rcompare);
  if (candidates.length === 0) {
    return { ErrorMessage: `no published versions found at ${repoUrl} to satisfy '${versionRange}'` };
  }
  const best = candidates.find((v) => CheckDependencyVersionCompatibility(v, range).Compatible);
  if (!best) {
    return { ErrorMessage: `no published version at ${repoUrl} satisfies '${versionRange}' (latest available: ${candidates[0]})` };
  }
  return { Version: best };
}

/**
 * Warns when the schema an install is about to ADOPT is already owned by another installed app.
 *
 * Adoption stays allowed — apps legitimately share a schema via `createIfNotExists`, and refusing
 * would break that. But it must not be silent: once this app's row exists,
 * `CheckSchemaSharedByOtherApps` reports the schema as shared, which makes the ORIGINAL owner's
 * `mj app remove` skip its schema drop and metadata cleanup to protect the co-tenant. So a
 * careless adopt quietly disarms someone else's uninstall.
 *
 * Best-effort and never fatal: an indeterminate check (`CheckFailed`) is reported as a warning of
 * its own rather than blocking an install that is otherwise fine. `thisAppId` excludes this app's
 * own row so a reinstall does not warn about itself.
 */
async function WarnIfSchemaOwnedByAnotherApp(schemaName: string, thisAppId: string, context: OrchestratorContext): Promise<void> {
  const share = await CheckSchemaSharedByOtherApps(context.ContextUser, schemaName, thisAppId, context.DatabaseProvider);
  if (share.CheckFailed) {
    context.Callbacks?.OnWarn?.(
      'Schema',
      `Could not determine whether another installed app already owns schema '${schemaName}': ${share.ErrorMessage ?? 'unknown error'}. ` +
      `Proceeding with the install.`
    );
    return;
  }
  if (share.Shared) {
    context.Callbacks?.OnWarn?.(
      'Schema',
      `Schema '${schemaName}' is already owned by another installed app. This app will share it, which is supported — ` +
      `but be aware that 'mj app remove' will now SKIP dropping this schema and its entity metadata for BOTH apps, ` +
      `to avoid destroying the co-tenant's data. Remove the other app first if you intended to take the schema over.`
    );
  }
}

/** Inputs to {@link HandleSchemaCreation}. Named rather than positional — three of these in a row
 * as bare arguments (two of them booleans) reads as `(manifest, context, true, false, '')`. */
interface HandleSchemaCreationOptions {
  /** Reinstall or resume — an existing schema is expected, so adopt it rather than failing. */
  IsReinstall: boolean;
  /** Permit `__`-prefixed names outside the `__mj_<AppName>` namespace. Never unblocks a reserved name. */
  AllowDoubleUnderscore: boolean;
  /** This app's own row ID, excluded from the co-tenant check so a reinstall never warns about itself. */
  ThisAppId: string;
}

/**
 * Handles schema creation for an app, including collision checks and reinstall reuse.
 */
async function HandleSchemaCreation(manifest: MJAppManifest, context: OrchestratorContext, options: HandleSchemaCreationOptions): Promise<InternalResult> {
  if (!manifest.schema) {
    return { Success: true };
  }

  // Validate BEFORE probing for existence. The "schema already exists → adopt it" branch below
  // never reaches CreateAppSchema, so this is the only place the name is checked on that path —
  // and it is the path that matters most, because the schemas worth protecting (`__mj`,
  // `__mj_UDT`) exist in every MJ database. Adopting one would hand it to `mj app remove`,
  // which DROPs the app's schema. CreateAppSchema validates again on the create path; that
  // duplication is deliberate — it is an exported function and must guard its own contract.
  const validation = ValidateSchemaName(manifest.schema.name, {
    allowDoubleUnderscore: options.AllowDoubleUnderscore,
    CoreSchema: context.MJCoreSchema,
  });
  if (!validation.Success) {
    return { Success: false, ErrorMessage: validation.ErrorMessage };
  }

  context.Callbacks?.OnProgress?.('Schema', `Checking schema '${manifest.schema.name}'...`);
  // Check for the CANONICAL name — the form CreateAppSchema actually creates (PostgreSQL folds
  // unquoted DDL identifiers to lowercase). Checking the raw manifest casing on PG returns false
  // for a schema that exists as its lowercase twin, sending a reinstall down the create path and
  // into an "already exists" dead end.
  const canonicalSchemaName = context.DatabaseProvider.Dialect.CanonicalSchemaName(manifest.schema.name);
  const exists = await SchemaExists(canonicalSchemaName, context.DatabaseProvider);

  if (exists) {
    if (options.IsReinstall || manifest.schema.createIfNotExists !== false) {
      // Schema already exists — either a reinstall (previously removed app),
      // or createIfNotExists is set (the app expects to adopt an existing schema).
      // Reuse it and let Skyway apply only new migrations.
      context.Callbacks?.OnProgress?.('Schema', `Reusing existing schema '${manifest.schema.name}'`);
      await WarnIfSchemaOwnedByAnotherApp(manifest.schema.name, options.ThisAppId, context);
      // A reused schema may not be owned by this login (a --keep-data reinstall after the
      // README's ownership retrofit, or adopting a shared schema), so check before migrating
      // into it (MJ#4756). A schema created below needs no check: CreateAppSchema guarantees it.
      if (manifest.migrations) {
        const migratable = await CheckCanMigrateAppSchema(canonicalSchemaName, context.DatabaseProvider);
        if (!migratable.Success) {
          return { Success: false, ErrorMessage: migratable.ErrorMessage, Created: false };
        }
      }
      const grantResult = await EnsurePostgreSQLAppSchemaPrivileges(canonicalSchemaName, context.DatabaseProvider);
      if (!grantResult.Success) {
        return { Success: false, ErrorMessage: grantResult.ErrorMessage, Created: false };
      }
      if (grantResult.Warning) {
        context.Callbacks?.OnWarn?.('Schema', grantResult.Warning);
      }
      return { Success: true, Created: false };
    }
    return { Success: false, ErrorMessage: `Schema '${manifest.schema.name}' already exists` };
  }

  if (manifest.schema.createIfNotExists !== false) {
    context.Callbacks?.OnProgress?.('Schema', `Creating schema '${manifest.schema.name}'...`);
    // CoreSchema: on SQL Server the app schema is created owned by the core schema's owner so
    // ownership chaining lets app views read core tables (MJ#4756).
    const result = await CreateAppSchema(manifest.schema.name, context.DatabaseProvider, {
      allowDoubleUnderscore: options.AllowDoubleUnderscore,
      CoreSchema: context.MJCoreSchema ?? '__mj'
    });
    if (result.Warning) {
      // Created, but owned by the installer: core-table reads through app views will need
      // explicit grants. Not fatal to the install, but never silent.
      context.Callbacks?.OnWarn?.('Schema', result.Warning);
    }
    return { Success: result.Success, ErrorMessage: result.ErrorMessage, Created: result.Success };
  }

  return { Success: false, ErrorMessage: `Schema '${manifest.schema.name}' does not exist and createIfNotExists is false` };
}

/**
 * Persists the app's canonical (case-preserved) schema name onto its SchemaInfo row.
 *
 * The physical schema is created under its platform-canonical form (lowercased on PostgreSQL),
 * which is what `SchemaInfo.SchemaName` ends up holding (CodeGen reads it from the DB catalog).
 * The original casing survives only in the manifest (`manifest.schema.name`), so we record it in
 * `SchemaInfo.CanonicalSchemaName`. `vwEntities` and the runtime GraphQL type-name path then prefer
 * it (with a COALESCE/?? fallback to SchemaName), keeping PostgreSQL class names PascalCase and in
 * lockstep with the published entity packages.
 *
 * Keyed on the PHYSICAL schema name (matching how the row is created). Idempotent UPDATE — a no-op
 * when the SchemaInfo row doesn't exist yet (it is materialized out-of-band by CodeGen's
 * `spUpdateSchemaInfoFromDatabase`, which leaves CanonicalSchemaName NULL and then backfills it
 * from the installed-app record). Best-effort: failures are warned, never fatal to the install.
 */
async function PersistCanonicalSchemaName(manifest: MJAppManifest, context: OrchestratorContext): Promise<void> {
  if (!manifest.schema) {
    return;
  }
  const canonicalName = manifest.schema.name;

  // Entirely best-effort: building the statement touches the provider's Dialect, so the WHOLE body
  // (not just ExecuteSQL) is guarded — a provider without a usable Dialect must never fail the install.
  try {
    const dialect = context.DatabaseProvider.Dialect;
    const mjSchema = context.MJCoreSchema ?? '__mj';
    const physicalName = dialect.CanonicalSchemaName(canonicalName);

    // Portable, parameter-free single statement (the install path runs raw SQL, not parameterized);
    // values are string-literal-escaped via the dialect. SchemaName comparison is case-folded so it
    // matches whether the catalog stored it lowercased (PG) or as-authored (SQL Server).
    const table = dialect.QuoteSchema(mjSchema, 'SchemaInfo');
    const canonicalLiteral = dialect.QuoteStringLiteral(canonicalName);
    const physicalLiteral = dialect.QuoteStringLiteral(physicalName);
    const sql =
      `UPDATE ${table} SET ${dialect.QuoteIdentifier('CanonicalSchemaName')} = ${canonicalLiteral} ` +
      `WHERE LOWER(${dialect.QuoteIdentifier('SchemaName')}) = LOWER(${physicalLiteral})`;

    await context.DatabaseProvider.ExecuteSQL(
      sql,
      undefined,
      { isMutation: true, description: `OpenApp persist CanonicalSchemaName ${canonicalName}` },
      context.ContextUser ?? context.DatabaseProvider.CurrentUser,
    );
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    context.Callbacks?.OnWarn?.(
      'Schema',
      `Could not persist canonical schema name for '${canonicalName}' (will be backfilled at codegen time): ${message}`,
    );
  }
}

/**
 * The warning for an app whose package.json entries were written but whose package install did
 * not complete. Names the actual remedy — the app is left Disabled, so it needs both the install
 * and an enable — instead of guessing at a cause (it is far more often a slow first install or a
 * registry hiccup than credentials).
 */
export function DescribeUnresolvedPackages(appName: string, verb: 'added' | 'updated', detail: string | undefined): string {
  return (
    `Package install did not complete — package.json entries were ${verb} but dependencies were not resolved, ` +
    `so '${appName}' is left Disabled. Fix the cause below, run your package manager's install, then 'mj app enable ${appName}'.` +
    (detail ? `\n  Detail: ${detail}` : '')
  );
}

/**
 * Downloads and runs Skyway migrations for an app's schema.
 */
async function HandleMigrations(manifest: MJAppManifest, context: OrchestratorContext, source: OpenAppSource): Promise<InternalResult> {
  if (!manifest.schema || !manifest.migrations) {
    return { Success: true };
  }

  context.Callbacks?.OnProgress?.('Migration', 'Downloading migration files...');
  const tempDir = CreateAppTempDir(manifest.name);

  try {
    // Live DB platform — selects the Skyway provider for RunAppMigrations below.
    const platform = context.DatabaseProvider.Dialect.PlatformKey;

    // Platform-aware copy with PG fallback (uses `<directory>-pg/` on Postgres when present,
    // else the declared directory) from the app's source.
    const downloadResult = await DownloadAppMigrations(manifest, context, tempDir, source);

    if (!downloadResult.Success) {
      return { Success: false, ErrorMessage: downloadResult.ErrorMessage };
    }

    context.Callbacks?.OnProgress?.('Migration', `Running ${downloadResult.Files?.length ?? 0} migration(s)...`);

    const migrationResult = await WithPostgreSQLAppSchemaRlsBypassCreate(
      manifest.schema.name,
      context.DatabaseProvider,
      () => RunAppMigrations({
        MigrationsDir: tempDir,
        SchemaName: manifest.schema!.name,
        DatabaseConfig: context.DatabaseConfig,
        MJCoreSchema: context.MJCoreSchema,
        ExtraPlaceholders: context.MigrationPlaceholders,
        // Select the Skyway provider matching the live DB platform.
        Platform: platform,
      }),
      (warning) => context.Callbacks?.OnWarn?.('Migration', warning)
    );

    return { Success: migrationResult.Success, ErrorMessage: migrationResult.ErrorMessage };
  } finally {
    // Downloaded .sql files are consumed by the run above; leaving them behind accumulates a
    // copy of every app's migrations in the OS temp dir on every install/upgrade.
    CleanupTempDir(tempDir, 'Migration', context);
  }
}

/**
 * Removes a temp directory the engine created for a download. Best-effort by design: a cleanup
 * failure must never fail — or mask the result of — the operation that created the directory.
 */
function CleanupTempDir(tempDir: string, phase: string, context: OrchestratorContext): void {
  try {
    rmSync(tempDir, { recursive: true, force: true });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    context.Callbacks?.OnWarn?.(phase, `Could not remove temp directory '${tempDir}': ${message}`);
  }
}

/**
 * Remove-time teardown: runs the app's `migrations.teardownDirectory` scripts to retire the rows its
 * seed migrations wrote into the SHARED core schema (Integration/IO/IOF/Action rows in __mj). Dropping
 * the app's OWN schema cannot reach those, so without this they would orphan on `mj app remove`.
 *
 * Symmetric with {@link HandleMigrations}: platform-aware directory (`<teardownDirectory>-pg/` on
 * Postgres), read from the app's source. Scripts are one-shot inverse DELETEs (generated from the same
 * metadata as the seed migration by the publisher's build) executed in filename order via the live
 * provider — NOT through Skyway (they are not versioned migrations). `${mjSchema}` resolves to the
 * core schema. No-op when the manifest declares no teardownDirectory.
 */
async function HandleTeardown(manifest: MJAppManifest, context: OrchestratorContext, source: OpenAppSource): Promise<InternalResult> {
  const download = await DownloadTeardownScripts(manifest, context, source);
  if (!download.Success || !download.Scripts) {
    return download;
  }
  try {
    return await RunTeardownScripts(manifest, context, download.Scripts);
  } finally {
    // The downloaded teardown scripts have been executed above; don't leave them in the OS temp dir.
    ReleaseTeardownScripts(download.Scripts, context);
  }
}

/** An app's teardown scripts, downloaded into an engine-created temp directory. */
interface TeardownScripts {
  /** The temp directory holding the scripts; removed by {@link ReleaseTeardownScripts}. */
  TempDir: string;
  /** The repository folder they came from (platform-aware), for messages. */
  SourceDir: string;
  /** The `.sql` file names, sorted so a numbered teardown runs in order. */
  Files: string[];
}

/** Result of {@link DownloadTeardownScripts}. `Scripts` is absent when the manifest declares no teardownDirectory. */
interface TeardownDownloadResult extends InternalResult {
  Scripts?: TeardownScripts;
}

/**
 * Downloads the app's `migrations.teardownDirectory` (`<teardownDirectory>-pg/` on PostgreSQL)
 * from the app's source. The caller owns the returned directory and releases it with
 * {@link ReleaseTeardownScripts}; on a failed download it is already removed.
 */
async function DownloadTeardownScripts(manifest: MJAppManifest, context: OrchestratorContext, source: OpenAppSource): Promise<TeardownDownloadResult> {
  const teardownDir = manifest.migrations?.teardownDirectory;
  if (!teardownDir) {
    return { Success: true };
  }

  const platform = context.DatabaseProvider.Dialect.PlatformKey;
  const dir = platform === 'postgresql' ? `${TrimTrailingSlashes(teardownDir)}-pg` : teardownDir;
  const tempDir = CreateAppTempDir(manifest.name, 'teardown');

  try {
    context.Callbacks?.OnProgress?.('Metadata', 'Downloading teardown scripts...');
    const download = await source.CopySqlDirectory(dir, manifest.version, tempDir);
    if (!download.Success) {
      CleanupTempDir(tempDir, 'Metadata', context);
      return { Success: false, ErrorMessage: `Failed to download teardown scripts: ${download.ErrorMessage}` };
    }
    // The source copies only .sql files; sort by filename so a numbered teardown runs in order.
    const files = (download.Files ?? []).filter((f) => f.endsWith('.sql')).sort();
    return { Success: true, Scripts: { TempDir: tempDir, SourceDir: dir, Files: files } };
  } catch (error: unknown) {
    CleanupTempDir(tempDir, 'Metadata', context);
    throw error;
  }
}

/**
 * For a source whose packages are written as `workspace:*` (a local folder), checks that every
 * package the manifest declares is a project in the consumer workspace. Runs before any change,
 * so a missing package stops the operation with nothing to undo. No-op for other sources.
 */
async function CheckSourceWorkspacePackages(manifest: MJAppManifest, context: PackageStepContext, appSource: OpenAppSource): Promise<InternalResult> {
  if (appSource.PackageVersionStrategy !== 'workspace') {
    return { Success: true };
  }
  return CheckWorkspacePackagesOf([manifest], 'app packages', context);
}

/** Checks with one package-manager listing that every package of the given apps is a workspace project. */
async function CheckWorkspacePackagesOf(manifests: MJAppManifest[], label: string, context: PackageStepContext): Promise<InternalResult> {
  const names = [...new Set(manifests.flatMap((manifest) => {
    const { server = [], client = [], shared = [] } = manifest.packages ?? {};
    return [...server, ...client, ...shared].map((p) => p.name);
  }))];
  if (names.length === 0) {
    return { Success: true };
  }
  context.Callbacks?.OnProgress?.('Packages', `Checking that the ${label} are workspace projects...`);
  const result = await CheckWorkspacePackages(names, context.RepoRoot, context.PackageManager);
  return result.Success ? { Success: true } : { Success: false, ErrorMessage: result.ErrorMessage };
}

/**
 * Install-time download of the teardown scripts, before the migrations run, so a rollback can
 * run them without the network (#3506). A failed download does not fail the install: it is
 * warned, and a rollback falls back to downloading them itself.
 */
async function PrefetchTeardownScripts(manifest: MJAppManifest, context: OrchestratorContext, source: OpenAppSource): Promise<TeardownScripts | undefined> {
  try {
    const download = await DownloadTeardownScripts(manifest, context, source);
    if (!download.Success) {
      context.Callbacks?.OnWarn?.('Migration', `${download.ErrorMessage ?? 'Failed to download teardown scripts'}. A rollback will try to download them again.`);
    }
    return download.Scripts;
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    context.Callbacks?.OnWarn?.('Migration', `Failed to download teardown scripts: ${message}. A rollback will try to download them again.`);
    return undefined;
  }
}

/** Removes the temp directory of downloaded teardown scripts. No-op for `undefined`. */
function ReleaseTeardownScripts(scripts: TeardownScripts | undefined, context: OrchestratorContext): void {
  if (scripts) {
    CleanupTempDir(scripts.TempDir, 'Metadata', context);
  }
}

/**
 * Runs downloaded teardown scripts in filename order via the live provider, all in one
 * transaction, with `${mjSchema}` resolved to the core schema. Leaves the files in place, so the
 * same scripts can run again.
 */
async function RunTeardownScripts(manifest: MJAppManifest, context: OrchestratorContext, scripts: TeardownScripts): Promise<InternalResult> {
  const files = scripts.Files;
  if (files.length === 0) {
    context.Callbacks?.OnWarn?.('Metadata', `No teardown scripts in '${scripts.SourceDir}' — this app's rows in the shared core schema will NOT be retired on remove.`);
    return { Success: true };
  }

  const mjSchema = context.MJCoreSchema ?? '__mj';
  context.Callbacks?.OnProgress?.('Metadata', `Running ${files.length} teardown script(s) against '${mjSchema}'...`);
  // Atomic: the inverse-DELETEs across all teardown files run in ONE transaction so a mid-list
  // failure rolls back the whole teardown rather than leaving the app's rows half-retired (some
  // files committed, some not) — which would orphan rows AND block a clean reinstall.
  await context.DatabaseProvider.BeginTransaction();
  try {
    for (const file of files) {
      const sql = readFileSync(join(scripts.TempDir, file), 'utf-8').split('${mjSchema}').join(mjSchema);
      if (sql.trim()) {
        await context.DatabaseProvider.ExecuteSQL(
          sql,
          undefined,
          { isMutation: true, description: `OpenApp teardown script ${file}` },
          context.ContextUser ?? context.DatabaseProvider.CurrentUser,
        );
      }
    }
    await context.DatabaseProvider.CommitTransaction();
  } catch (error: unknown) {
    await context.DatabaseProvider.RollbackTransaction();
    const message = error instanceof Error ? error.message : String(error);
    return { Success: false, ErrorMessage: `Teardown failed for '${manifest.name}' (rolled back): ${message}` };
  }

  context.Callbacks?.OnSuccess?.('Metadata', `Retired this app's rows from '${mjSchema}' (${files.length} teardown script(s)).`);
  return { Success: true };
}

/** Removes trailing `/` characters from a repository directory path. */
function TrimTrailingSlashes(value: string): string {
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === 47) {
    end--;
  }
  return value.slice(0, end);
}

/** Removes all existing entries inside a temp directory without deleting the directory itself. */
function ClearDirectoryContents(dirPath: string): void {
  try {
    for (const entry of readdirSync(dirPath)) {
      rmSync(join(dirPath, entry), { recursive: true, force: true });
    }
  } catch {
    // Best-effort cleanup before fallback download
  }
}

/**
 * Downloads an app's migration files for the LIVE database platform.
 *
 * On PostgreSQL, prefer a sibling `<directory>-pg` folder (the `.pg.sql` set) —
 * mirroring core `mj migrate`'s `migrations` → `migrations-pg` swap — and fall
 * back to the declared directory only when no PG variant exists (NotFound or empty).
 * Any other failure (corrupt archive, size limit, auth, network) is returned directly.
 * On SQL Server, always use the declared directory.
 */
async function DownloadAppMigrations(
  manifest: MJAppManifest,
  context: OrchestratorContext,
  tempDir: string,
  source: OpenAppSource,
): Promise<MigrationDownloadResult> {
  const baseDir = manifest.migrations!.directory;
  const isPG = context.DatabaseProvider.Dialect.PlatformKey === 'postgresql';

  if (isPG) {
    const pgDir = `${TrimTrailingSlashes(baseDir)}-pg`;
    const pgResult = await source.CopySqlDirectory(pgDir, manifest.version, tempDir);
    if (pgResult.Success && (pgResult.Files?.length ?? 0) > 0) {
      return pgResult;
    }
    if (!pgResult.Success && !pgResult.NotFound) {
      return pgResult;
    }
    ClearDirectoryContents(tempDir);
  }

  return source.CopySqlDirectory(baseDir, manifest.version, tempDir);
}

/**
 * Discovers workspace package names when `--local-workspace` is enabled or when running inside a
 * joined `mj dev workspace`. Reuses `_workspacePackageNames` when already discovered by a parent
 * `InstallApp` call so workspace listing runs at most once per install chain.
 */
async function ResolveLocalWorkspacePackageSet(
  options: InstallOptions,
  manifest: MJAppManifest,
  effectiveVersionStrategy: VersionStrategy | undefined,
  context: PackageStepContext,
): Promise<{ Success: boolean; Names?: ReadonlySet<string>; ErrorMessage?: string }> {
  // All packages already use workspace:* (e.g. a local `file:` app folder) — CheckSourceWorkspacePackages handles it.
  if (effectiveVersionStrategy === 'workspace') {
    return { Success: true };
  }

  let discoveredNames: ReadonlySet<string> | undefined = options._workspacePackageNames;
  if (discoveredNames === undefined) {
    const devWorkspaceParent = DetectDevWorkspaceParent(context.RepoRoot, context.PackageManager);
    if (!options.LocalWorkspace && !devWorkspaceParent) {
      return { Success: true };
    }
    context.Callbacks?.OnProgress?.('Packages', 'Discovering local workspace packages...');
    const discovery = await DiscoverWorkspacePackages(context.RepoRoot, context.PackageManager);
    if ('ErrorMessage' in discovery) {
      if (options.LocalWorkspace) {
        return { Success: false, ErrorMessage: discovery.ErrorMessage };
      }
      context.Callbacks?.OnWarn?.(
        'Packages',
        `Could not inspect workspace packages in ${devWorkspaceParent} (${discovery.ErrorMessage}); continuing with standard package resolution.`,
      );
      return { Success: true };
    }
    discoveredNames = discovery.Names;
  }

  const declaredNames = manifest.packages
    ? [...new Set([...(manifest.packages.server ?? []), ...(manifest.packages.client ?? []), ...(manifest.packages.shared ?? [])].map((p) => p.name))]
    : [];
  const matchedLocal = declaredNames.filter((name) => discoveredNames!.has(name));
  if (matchedLocal.length > 0) {
    context.Callbacks?.OnProgress?.(
      'Packages',
      `Using workspace:* for ${matchedLocal.length} locally-present workspace package(s): ${matchedLocal.join(', ')}`,
    );
  }
  return { Success: true, Names: discoveredNames };
}

/**
 * Checks every package the manifest declares against the registry before anything changes
 * (see {@link PreflightAppPackages}). Checks that could not complete are reported as warnings.
 */
async function PreflightManifestPackages(
  manifest: MJAppManifest,
  context: PackageStepContext,
  packageVersion: string,
  versionStrategy: VersionStrategy | undefined,
  workspacePackageNames?: ReadonlySet<string>,
): Promise<InternalResult> {
  if (!manifest.packages) {
    return { Success: true };
  }
  context.Callbacks?.OnProgress?.('Packages', 'Checking app packages against the npm registry...');
  const result = await PreflightAppPackages({
    RepoRoot: context.RepoRoot,
    ServerPackages: manifest.packages.server ?? [],
    ClientPackages: manifest.packages.client ?? [],
    SharedPackages: manifest.packages.shared ?? [],
    Version: packageVersion,
    PackageManager: context.PackageManager,
    VersionStrategy: versionStrategy,
    RegistryUrl: manifest.packages.registry,
    ...(workspacePackageNames !== undefined ? { WorkspacePackageNames: workspacePackageNames } : {}),
  });
  if (result.SkippedReason) {
    context.Callbacks?.OnProgress?.('Packages', `Skipped the registry check: ${result.SkippedReason}.`);
  }
  for (const warning of result.Warnings) {
    context.Callbacks?.OnWarn?.('Packages', warning);
  }
  return result.Success ? { Success: true } : { Success: false, ErrorMessage: result.ErrorMessage };
}

/** Inputs to {@link DescribeRestoredUpgrade}. */
interface RestoredUpgradeInfo {
  AppName: string;
  PreviousVersion: string;
  TargetVersion: string;
  /** The `--version` the operator asked for, if any, so the retry command repeats it. */
  ExplicitVersion?: string;
  /** Set when this upgrade ran the app's migrations, which stay applied. */
  SchemaName?: string;
  /** Why the package install failed. */
  Detail: string;
}

/**
 * The failure message for an upgrade whose package install failed and whose package files were
 * restored (#5517): what was kept, what was not rolled back, and the command to retry.
 */
export function DescribeRestoredUpgrade(info: RestoredUpgradeInfo): string {
  const retry = `mj app upgrade ${info.AppName}${info.ExplicitVersion ? ` --version ${info.ExplicitVersion}` : ''}`;
  const schema = info.SchemaName
    ? ` Migrations already applied stay applied (they are forward-only): the ${info.SchemaName} schema is at ` +
      `v${info.TargetVersion} while the app's packages are at v${info.PreviousVersion}.`
    : '';
  return (
    `${info.Detail}\n\nThe package files this upgrade changed were restored, so ${info.AppName} stays at ` +
    `v${info.PreviousVersion} with its previous status.${schema} If the failed install left node_modules ` +
    `partly changed, run your package manager's install once. Fix the cause, then run '${retry}'.`
  );
}

/** What an upgrade's package step needs to remove the replaced version's stale pins (#6789). */
type ReplacedPackages = Required<Pick<PackageManagerOptions, 'PreviousPackages' | 'RetainPackages'>>;

/** A manifest's package groups, empty when it declares none (`packages` is optional). */
function ToPackageGroups(packages: MJAppManifest['packages']): AppPackageGroups {
  return { Server: packages?.server ?? [], Client: packages?.client ?? [], Shared: packages?.shared ?? [] };
}

/**
 * The installed version's packages, read from the persisted `ManifestJSON` (the documented source
 * of truth), plus every package another installed app declares, which must keep its pin. Returns
 * undefined, after a warning, when that manifest cannot be parsed: the upgrade then only adds, as
 * it did before, and never fails over an unreadable historical record. Also undefined when the
 * installed version declared no packages: there is nothing to remove.
 */
async function ResolveReplacedPackages(existingApp: InstalledAppInfo, context: OrchestratorContext): Promise<ReplacedPackages | undefined> {
  let previous: MJAppManifest;
  try {
    previous = JSON.parse(existingApp.ManifestJSON) as MJAppManifest;
  } catch {
    context.Callbacks?.OnWarn?.(
      'Packages',
      `Could not parse the previously-installed manifest for '${existingApp.Name}', so package pins the new version no longer ` +
        `lists were not removed. Check the server and client package.json files for old ${existingApp.Name} packages.`,
    );
    return undefined;
  }
  const previousGroups = ToPackageGroups(previous.packages);
  if (previousGroups.Server.length + previousGroups.Client.length + previousGroups.Shared.length === 0) return undefined;
  return {
    PreviousPackages: previousGroups,
    RetainPackages: ListDeclaredPackageNames(await ListOtherAppManifests(existingApp.Name, context)),
  };
}

/**
 * Adds app npm packages to the appropriate workspace package.json files and runs npm install.
 *
 * @param packageVersion - The version string to write (may differ from manifest.version when an explicit version is requested)
 * @param versionStrategy - Override for version strategy (e.g., 'exact' when explicit version is requested)
 * @param replaced - Upgrade only: the replaced version's packages, whose pins the new manifest no longer places are removed.
 *   With it, the step runs even when the new manifest declares no packages, so a version that drops them all
 *   still loses its old pins (#6789).
 */
async function HandlePackageInstallation(
  manifest: MJAppManifest,
  context: PackageStepContext,
  packageVersion?: string,
  versionStrategy?: VersionStrategy,
  verbose?: boolean,
  replaced?: ReplacedPackages,
  workspacePackageNames?: ReadonlySet<string>,
): Promise<InternalResult> {
  if (!manifest.packages && !replaced) {
    return { Success: true };
  }

  const wanted = ToPackageGroups(manifest.packages);
  context.Callbacks?.OnProgress?.('Packages', 'Adding packages...');
  const addResult = AddAppPackages({
    RepoRoot: context.RepoRoot,
    ServerPackages: wanted.Server,
    ClientPackages: wanted.Client,
    SharedPackages: wanted.Shared,
    Version: packageVersion ?? manifest.version,
    ServerPackagePath: context.ServerPackagePath,
    ClientPackagePath: context.ClientPackagePath,
    PackageManager: context.PackageManager,
    VersionStrategy: versionStrategy ?? context.VersionStrategy,
    AdditionalTargets: context.AdditionalTargets,
    PreviousPackages: replaced?.PreviousPackages,
    RetainPackages: replaced?.RetainPackages,
    ...(workspacePackageNames !== undefined ? { WorkspacePackageNames: workspacePackageNames } : {}),
  });

  if (!addResult.Success) {
    return { Success: false, ErrorMessage: addResult.ErrorMessage };
  }
  if (addResult.Removed.length > 0) {
    context.Callbacks?.OnProgress?.('Packages', `Removed pins the new version no longer places in that workspace: ${addResult.Removed.join(', ')}`);
  }
  if (addResult.HostOverrides?.Changed && addResult.HostOverrides.TargetFile && addResult.HostOverrides.HostVersion) {
    const relTarget = relative(context.RepoRoot, addResult.HostOverrides.TargetFile) || addResult.HostOverrides.TargetFile;
    const isNpm = addResult.HostOverrides.PackageManager === 'npm';
    const upgradeHint = isNpm
      ? `When upgrading MemberJunction later on npm, run 'mj bump -r' (or update these overrides alongside package.json) followed by 'npm update ${addResult.HostOverrides.PinnedPackages.join(' ')}' instead of 'npm install' (npm does not re-resolve lockfile entries when only overrides change).`
      : `When upgrading MemberJunction later, run 'mj bump -r' or update these overrides alongside package.json.`;
    context.Callbacks?.OnLog?.(
      `Pinned ${addResult.HostOverrides.PinnedPackages.length} host @memberjunction/* package(s) to ${addResult.HostOverrides.HostVersion} in ${relTarget}. ${upgradeHint}`,
    );
  }
  for (const warning of addResult.HostOverrides?.Warnings ?? []) {
    context.Callbacks?.OnWarn?.('Packages', warning);
  }

  // If the manifest declares a package prefix, bump ALL matching dependencies
  // across the workspace (not just the manifest-declared ones). This handles
  // consumer-added packages like bcsaas-settings, bcsaas-credentials, etc.
  const prefix = manifest.packages?.prefix;
  if (prefix) {
    const bareVersion = packageVersion ?? manifest.version;
    try {
      const updatedCount = BumpPrefixedDependencies(context.RepoRoot, prefix, bareVersion);
      if (updatedCount > 0) {
        context.Callbacks?.OnProgress?.('Packages', `Bumped ${updatedCount} workspace package.json file(s) with prefix '${prefix}' to ${bareVersion}`);
      }
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      return {
        Success: false,
        PackageJsonUpdated: true,
        ErrorMessage: `Failed to update workspace dependencies with prefix '${prefix}': ${message}`,
      };
    }
  }

  context.Callbacks?.OnProgress?.('Packages', 'Running package install...');
  const installResult = await RunPackageInstallAsync(context.RepoRoot, verbose, manifest.packages?.registry, context.PackageManager);
  if (installResult.DevWorkspaceParent) {
    context.Callbacks?.OnProgress?.(
      'Packages',
      `Ran the install at the mj dev workspace parent ${installResult.DevWorkspaceParent} — this repo is a member there, ` +
        `and an in-place install would have created a second, standalone store beside the workspace links.`
    );
  }
  if (!installResult.Success) {
    return { Success: false, PackageJsonUpdated: true, ErrorMessage: installResult.ErrorMessage };
  }
  return { Success: true };
}

/**
 * Removes the config references a NEW version of an app no longer declares, so the upgrade path
 * converges on the target manifest instead of on the union of every version ever installed.
 *
 * Two independent kinds of staleness:
 * 1. **Dropped packages** — an entry in `dynamicPackages.server` / `.client` whose package is gone
 *    from the manifest. The server loader / client bootstrap would still try to import it.
 * 2. **A renamed schema** — `entityPackageName` and `excludeSchemas` are keyed by schema name, and
 *    the Add* functions key off the NEW name, so the OLD name's mapping and exclusion survive
 *    forever. CodeGen then keeps skipping discovery for a schema the app no longer owns.
 *
 * The previous manifest is read from the persisted `ManifestJSON` (the documented source of truth).
 * If it cannot be parsed we prune what we can from the new manifest and warn — never fail the
 * upgrade over an unreadable historical record.
 */
function PruneStaleServerConfig(
  existingApp: InstalledAppInfo,
  manifest: MJAppManifest,
  context: OrchestratorContext
): InternalResult {
  const pruneResult = PruneDynamicPackagesNotInManifest(context.RepoRoot, manifest, context.ServerPackagePath);
  if (!pruneResult.Success) {
    return { Success: false, ErrorMessage: pruneResult.ErrorMessage };
  }
  for (const w of pruneResult.Warnings ?? []) {
    context.Callbacks?.OnWarn?.('Config', `Skipped a config file while pruning: ${w}`);
  }

  let previousSchemaName: string | undefined;
  try {
    previousSchemaName = (JSON.parse(existingApp.ManifestJSON) as MJAppManifest).schema?.name;
  } catch {
    context.Callbacks?.OnWarn?.(
      'Config',
      `Could not parse the previously-installed manifest for '${existingApp.Name}', so a schema rename could not be detected. ` +
      `If the app's schema name changed, remove the old entityPackageName mapping and excludeSchemas entry by hand.`
    );
    return { Success: true };
  }

  const newSchemaName = manifest.schema?.name;
  if (!previousSchemaName || previousSchemaName === newSchemaName) {
    return { Success: true };
  }

  const mappingResult = RemoveEntityPackageMapping(context.RepoRoot, previousSchemaName, context.ServerPackagePath);
  if (!mappingResult.Success) {
    return { Success: false, ErrorMessage: mappingResult.ErrorMessage };
  }
  const excludeResult = RemoveExcludeSchema(context.RepoRoot, previousSchemaName, context.ServerPackagePath);
  if (!excludeResult.Success) {
    return { Success: false, ErrorMessage: excludeResult.ErrorMessage };
  }
  context.Callbacks?.OnProgress?.(
    'Config',
    `Schema renamed ${previousSchemaName} -> ${newSchemaName ?? '(none)'}; removed the old schema's config references.`
  );
  return { Success: true };
}

/**
 * True when the new manifest declares a schema that the previously installed version did not
 * have: either a rename, or the app's first schema (treated like a first install). False when the
 * new manifest declares none, when the schema is unchanged, or when the stored manifest cannot be
 * parsed ({@link PruneStaleServerConfig} warns about that case).
 */
function IsSchemaNewOrRenamed(existingApp: InstalledAppInfo, manifest: MJAppManifest): boolean {
  let previousSchemaName: string | undefined;
  try {
    previousSchemaName = (JSON.parse(existingApp.ManifestJSON) as MJAppManifest).schema?.name;
  } catch {
    return false;
  }
  const newSchemaName = manifest.schema?.name;
  return !!newSchemaName && previousSchemaName !== newSchemaName;
}

/** Options for {@link HandleServerConfig}. */
interface ServerConfigOptions {
  /**
   * Add the app's schema to the host's excludeSchemas. True on install; on upgrade only when the
   * schema is new or renamed, so an operator's deliberate removal is not undone (#5859).
   */
  ExcludeSchema: boolean;
}

/**
 * Adds server dynamic package entries and entity package mapping to mj.config.cjs for the app.
 */
function HandleServerConfig(manifest: MJAppManifest, context: PackageStepContext, options: ServerConfigOptions): InternalResult {
  context.Callbacks?.OnProgress?.('Config', 'Updating server config...');

  // Each config write targets EVERY mj.config.cjs a consumer may load (the server workspace's
  // own config and the repo root) — see resolveConfigPaths. A file that cannot be edited (e.g.
  // a `module.exports = require(...)` re-export) is reported as a warning rather than failing
  // the install, so surface those instead of letting them pass silently.
  const warnSkipped = (result: { Warnings?: string[] }): void => {
    for (const w of result.Warnings ?? []) {
      context.Callbacks?.OnWarn?.('Config', `Skipped a config file: ${w}`);
    }
  };

  const dynamicResult = AddServerDynamicPackages(context.RepoRoot, manifest, context.ServerPackagePath);
  if (!dynamicResult.Success) {
    return { Success: false, ErrorMessage: dynamicResult.ErrorMessage };
  }
  warnSkipped(dynamicResult);

  // Record the app's client packages in dynamicPackages.client. `mj codegen manifest
  // --open-app-client-bootstrap` (run by MJExplorer's prebuild) turns each into a
  // side-effect import in the class-registrations manifest MJExplorer already imports —
  // so the client load path lives in distributed packages, not a bespoke MJExplorer file.
  // Runs on both install and upgrade (both call HandleServerConfig); idempotent per entry.
  const clientResult = AddClientDynamicPackages(context.RepoRoot, manifest, context.ServerPackagePath);
  if (!clientResult.Success) {
    return { Success: false, ErrorMessage: clientResult.ErrorMessage };
  }
  warnSkipped(clientResult);

  // Record the app's public pages in publicPages. `mj codegen manifest --open-app-client-bootstrap`
  // (run by MJExplorer's prebuild) writes them to the host's page list.
  const publicPagesResult = AddPublicPages(context.RepoRoot, manifest, context.ServerPackagePath);
  if (!publicPagesResult.Success) {
    return { Success: false, ErrorMessage: publicPagesResult.ErrorMessage };
  }
  warnSkipped(publicPagesResult);

  // Add entityPackageName mapping so CodeGen resolves per-schema imports correctly
  const entityResult = AddEntityPackageMapping(context.RepoRoot, manifest, context.ServerPackagePath);
  if (!entityResult.Success) {
    return { Success: false, ErrorMessage: entityResult.ErrorMessage };
  }
  warnSkipped(entityResult);

  // Add app schema to excludeSchemas so CodeGen skips entity discovery,
  // view generation, and Angular component generation for app-owned tables
  if (options.ExcludeSchema && manifest.schema?.name) {
    const excludeResult = AddExcludeSchema(context.RepoRoot, manifest.schema.name, context.ServerPackagePath);
    if (!excludeResult.Success) {
      return { Success: false, ErrorMessage: excludeResult.ErrorMessage };
    }
    warnSkipped(excludeResult);
  }

  return { Success: true };
}

/**
 * Adds the app's npm scope(s) to angular.json's prebundle.exclude so Vite
 * serves them as raw ES modules instead of inlining them into prebundled chunks.
 * This prevents duplicate Angular DI singletons caused by module duplication.
 *
 * Non-fatal: if angular.json doesn't exist or the update fails, a warning is
 * emitted but the install/upgrade continues — the app will still work in
 * production builds, just the dev server may have the singleton bug.
 */
function HandleAngularPrebundleExcludes(manifest: MJAppManifest, context: PackageStepContext): void {
  const manager = new AngularConfigManager(context.RepoRoot, context.ClientPackagePath);
  if (!manager.Load()) {
    return; // angular.json not found — not an error, skip silently
  }

  manager.AddPrebundleExcludes(manifest);

  const result = manager.Save();
  if (!result.Success) {
    context.Callbacks?.OnWarn?.(
      'Config',
      `Failed to update angular.json prebundle excludes: ${result.ErrorMessage}. ` +
      `You may need to manually add the app's npm scope to prebundle.exclude in angular.json.`
    );
  } else if (result.Changes && result.Changes.length > 0) {
    context.Callbacks?.OnProgress?.('Config', `Updated angular.json: ${result.Changes.join('; ')}`);
  }
}

/**
 * Removes an app's prebundle exclude patterns from angular.json during app removal.
 * Only removes patterns not still needed by other installed apps.
 */
function HandleAngularPrebundleExcludeRemoval(
  manifest: MJAppManifest,
  otherManifests: MJAppManifest[],
  context: OrchestratorContext,
): void {
  const manager = new AngularConfigManager(context.RepoRoot, context.ClientPackagePath);
  if (!manager.Load()) return;

  manager.RemovePrebundleExcludes(manifest, otherManifests);
  manager.Save();
}

/**
 * Executes a shell hook command with a 2-minute timeout.
 */
async function ExecuteHook(command: string, cwd: string): Promise<void> {
  const { execSync } = await import('node:child_process');
  try {
    execSync(command, { cwd, encoding: 'utf-8', timeout: 120000, stdio: 'inherit' });
  } catch (err: unknown) {
    throw new OpenAppPhaseError('Hooks', `Hook command failed: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/**
 * Executes an in-process lifecycle hook MODULE. The specifier is resolved from where the
 * app's npm packages were installed (package install runs earlier in the flow) — each
 * installed app package first, then the server / client workspaces, then the repo root; see
 * {@link BuildHookResolutionBases} for why the repo root alone stopped working under pnpm —
 * then its default export is awaited with the live {@link AppHookPayload}: DB provider,
 * context user, interactive prompt callbacks, and the manifest. Unlike {@link ExecuteHook}
 * this runs IN-PROCESS: no child process, no execSync timeout, and no need for the hook to
 * self-bootstrap a DB connection. This is what powers DB-aware, interactive setup/teardown
 * (e.g. a guided config wizard). A repo-relative path will NOT work here — only the manifest
 * + migration .sql files are downloaded to the consumer, never the app's source — so the
 * specifier must resolve to an installed package or one of its dependencies (e.g.
 * '@scope/app-server/setup', or '@scope/app-core/setup' beneath '@scope/app-server').
 */
async function ExecuteHookModule(
  specifier: string,
  payload: AppHookPayload,
  layout: Pick<OrchestratorContext, 'RepoRoot' | 'ServerPackagePath' | 'ClientPackagePath'>,
  manifest: MJAppManifest
): Promise<void> {
  try {
    const shared = (manifest.packages?.shared ?? []).map((p) => p.name);
    const bases = BuildHookResolutionBases({
      RepoRoot: layout.RepoRoot,
      ServerPackagePath: layout.ServerPackagePath,
      ClientPackagePath: layout.ClientPackagePath,
      ServerPackageNames: [...(manifest.packages?.server ?? []).map((p) => p.name), ...shared],
      ClientPackageNames: [...(manifest.packages?.client ?? []).map((p) => p.name), ...shared],
    });
    const resolution = ResolveHookModule(specifier, bases);
    if ('Error' in resolution) {
      throw new Error(resolution.Error);
    }
    const mod = await import(pathToFileURL(resolution.Resolved).href);
    const fn = (mod.default ?? mod) as unknown;
    if (typeof fn !== 'function') {
      throw new Error(`Hook module '${specifier}' must export a default async function`);
    }
    await (fn as (p: AppHookPayload) => Promise<void>)(payload);
  } catch (err: unknown) {
    // Attribute any hook-module failure (resolution, import, missing export, or the
    // module's own throw) to the 'Hooks' phase rather than the catch's default 'Schema'.
    if (err instanceof OpenAppPhaseError) throw err;
    throw new OpenAppPhaseError('Hooks', err instanceof Error ? err.message : String(err));
  }
}

/**
 * Options for {@link RemoveAppEntityMetadata}. When {@link RemoveAppEntityMetadataOptions.DatabaseProvider}
 * is supplied, the dialect-driven FK-graph cascade teardown is used — on BOTH SQL Server and PostgreSQL
 * (identifier quoting + the FK-graph catalog query come from the provider's `SQLDialect`). Only a caller
 * that passes NO provider falls back to the legacy entity-layer TransactionGroup path (which under-deletes).
 */
interface RemoveAppEntityMetadataOptions {
  /** The live DB provider. Its presence selects the dialect-driven FK-graph path (SQL Server or PostgreSQL). */
  DatabaseProvider?: DatabaseProviderBase;
  /** MJ core schema name (defaults to `__mj`) — used to root the FK-graph teardown. */
  MJCoreSchema?: string;
  /** Application IDs the app's migrations declare (link-less nav Applications the link finder misses). */
  DeclaredApplicationIds?: string[];
}

/**
 * Removes all MJ entity metadata associated with an app's schema.
 *
 * Two teardown strategies, chosen by `options`:
 * - **FK-graph cascade (any provider dialect)** — when `options.DatabaseProvider` is set:
 *   enumerates the live FK graph and clears every one of `Entity`'s dependents set-based,
 *   deepest-first, in one atomic transaction ({@link RunFkGraphTeardown}), on BOTH SQL Server and
 *   PostgreSQL (quoting + the FK-graph catalog query come from the provider's `SQLDialect`). This
 *   covers dependents the entity-layer path under-deletes (base-view joins hide FK-enforced rows).
 * - **Entity-layer (no-provider fallback only)** — the legacy hardcoded-list + per-entity
 *   `Delete()` inside ONE TransactionGroup, committed once (all-or-nothing, PG3). Under-deletes
 *   (misses dependents like `RecordChange`), so it exists only for 2-arg callers that pass no
 *   provider; pass a `DatabaseProvider` to get the complete cascade.
 *
 * NOTE: the FK-graph path executes raw set-based SQL — it does NOT go through the `BaseEntity`
 * pipeline, so it emits no RecordChange audit rows, fires no `*EntityServer` delete hooks, and
 * (most importantly) fires no BaseEntity events, so provider/engine metadata caches are NOT
 * invalidated. Fine for `mj app remove` (the CLI process exits), but a caller invoking this inside
 * a long-running process should refresh metadata afterward. See {@link RunFkGraphTeardown}.
 *
 * In BOTH paths the app-owned Application rows — the link-detected set unioned with the
 * migration-declared set — are dropped after teardown (so a re-install's fixed-UUID
 * `spCreateApplication` doesn't PK-collide). Exported for unit testing of the atomic-transaction
 * semantics (PG3).
 */
export async function RemoveAppEntityMetadata(
  schemaName: string,
  contextUser: UserInfo,
  callbacks?: AppInstallCallbacks,
  provider?: IMetadataProvider,
  options?: RemoveAppEntityMetadataOptions,
): Promise<{ Success: boolean; ErrorMessage?: string; MutatedEntityNames?: string[] }> {
  try {
    const rv = new RunView();
    const escaped = EscapeSQLString(schemaName);

    // Migration-declared Application IDs (normalized). A link-less nav Application can exist even
    // with zero entities, so these are honored on both the no-entities early-out and after teardown.
    const declaredAppIds = (options?.DeclaredApplicationIds ?? [])
      .map((id) => NormalizeUUID(id))
      .filter((id): id is string => !!id);

    // The dialect-driven FK-graph teardown is used whenever a DatabaseProvider is supplied — it
    // runs on BOTH SQL Server and PostgreSQL (identifier quoting + the FK-graph catalog query come
    // from the provider's SQLDialect). Only a caller that passes NO provider falls back to the
    // legacy entity-layer path below (which under-deletes; see the comment on that branch).
    const useFkGraph = !!options?.DatabaseProvider?.Dialect;

    const md = (provider ?? new Metadata()) as unknown as IMetadataProvider;

    // First, find all entity IDs in this schema so we can clean FK-dependent records.
    const entityResult = await rv.RunView<MJEntityEntity>(
      {
        EntityName: 'MJ: Entities',
        // Case-insensitive: PostgreSQL lowercases the schema identifier at create time, so the Entity
        // rows carry `__mj_bizappstasks` while `schemaName` (from the OpenApp record) is the manifest's
        // `__mj_BizAppsTasks`. A case-sensitive `=` finds 0 entities on PG and the teardown no-ops.
        ExtraFilter: `LOWER(SchemaName) = LOWER('${escaped}')`,
        ResultType: 'entity_object',
      },
      contextUser,
    );
    if (!entityResult.Success) {
      throw new Error(`Failed to query entities for schema '${schemaName}': ${entityResult.ErrorMessage}`);
    }

    if (entityResult.Results.length === 0) {
      // No entities found — clear SchemaInfo (entity-layer TransactionGroup, still atomic via the
      // group) AND drop any app-declared Application rows (they can exist independently of entities).
      const tg = await md.CreateTransactionGroup();
      const r = await QueueDeleteEntitiesByFilter(rv, contextUser, 'MJ: Schema Info', `LOWER(SchemaName) = LOWER('${escaped}')`, tg);
      if (!r.Success) {
        throw new Error(r.ErrorMessage ?? 'Failed to queue delete of MJ: Schema Info records');
      }
      if (!(await tg.Submit())) {
        throw new Error('Transaction failed: schema-info cleanup could not be committed');
      }
      const zeroEntityMutated: string[] = [];
      const cleanupProvider = options?.DatabaseProvider ?? md;
      if (declaredAppIds.length > 0) {
        const overrideCleanup = await CleanupAppMetadataOverrides(cleanupProvider, declaredAppIds, contextUser, callbacks);
        zeroEntityMutated.push(...overrideCleanup.MutatedEntityNames);
      }
      await DeleteAppOwnedApplications(rv, declaredAppIds, contextUser, callbacks);
      callbacks?.OnSuccess?.('Metadata', `Entity metadata for schema '${schemaName}' removed`);
      return { Success: true, MutatedEntityNames: zeroEntityMutated };
    }

    const entityIds = entityResult.Results.map((e) => e.ID);
    const idList = entityIds.map((id) => `'${EscapeSQLString(id)}'`).join(',');

    // Capture the app's OWN Application row(s) NOW — before the ApplicationEntity links below
    // are torn down — so they can be cleaned up post-teardown (see DeleteAppOwnedApplications). An
    // app's metadata-sync migration registers an Application (fixed UUID) grouping its entities;
    // historically the link rows were removed but the Application itself was orphaned, so a
    // reinstall's migration re-INSERTed the same fixed UUID and failed with a PK collision.
    const ownedAppIds = await FindAppOwnedApplications(rv, contextUser, entityIds, idList);

    if (useFkGraph) {
      // Dynamic, set-based, atomic FK-graph teardown on the base tables — runs on BOTH SQL Server
      // and PostgreSQL via the provider's SQLDialect (covers ALL of Entity's dependents, incl.
      // those the entity-layer path under-deletes via base-view joins). Replaces the hardcoded
      // QueueDeleteEntitiesByFilter list + per-entity Delete + SchemaInfo delete.
      const dbProvider = options!.DatabaseProvider!;
      const mjSchema = options?.MJCoreSchema ?? '__mj';
      const rootPredicate = BuildRootDoomedPredicate(dbProvider.Dialect, schemaName);
      await RunFkGraphTeardown(dbProvider, mjSchema, rootPredicate, callbacks);
    } else {
      // LEGACY FALLBACK (no DatabaseProvider passed): entity-layer path — all deletes queued into
      // ONE TransactionGroup and committed once (all-or-nothing; each un-grouped delete would
      // otherwise autocommit on PostgreSQL, leaving partial orphan state on an FK violation — PG3).
      // NOTE: this UNDER-deletes — it clears only the hardcoded dependent list below and misses the
      // rest of Entity's FK-dependents (e.g. RecordChange). Pass a DatabaseProvider (both SS and PG)
      // to get the complete, dialect-driven FK-graph cascade above instead.
      const tg = await md.CreateTransactionGroup();
      const queueDeleteByFilterOrThrow = async (entityName: string, filter: string): Promise<void> => {
        const r = await QueueDeleteEntitiesByFilter(rv, contextUser, entityName, filter, tg);
        if (!r.Success) {
          throw new Error(r.ErrorMessage ?? `Failed to queue delete of ${entityName} records`);
        }
      };

      // Entity Field Values (FK on EntityFieldID) must go before the Entity Fields they
      // reference — collect this schema's field IDs first.
      const fieldResult = await rv.RunView<MJEntityFieldEntity>(
        {
          EntityName: 'MJ: Entity Fields',
          ExtraFilter: `EntityID IN (${idList})`,
          ResultType: 'entity_object',
        },
        contextUser,
      );
      if (!fieldResult.Success) {
        throw new Error(`Failed to query entity fields for schema '${schemaName}': ${fieldResult.ErrorMessage}`);
      }
      const fieldIdList = fieldResult.Results.map((f) => `'${EscapeSQLString(f.ID)}'`).join(',');

      // Queue FK-dependent deletes in dependency order (children before parents).
      if (fieldIdList.length > 0) {
        await queueDeleteByFilterOrThrow('MJ: Entity Field Values', `EntityFieldID IN (${fieldIdList})`);
      }
      await queueDeleteByFilterOrThrow('MJ: Entity Permissions', `EntityID IN (${idList})`);
      await queueDeleteByFilterOrThrow('MJ: Application Entities', `EntityID IN (${idList})`);
      await queueDeleteByFilterOrThrow('MJ: Entity Settings', `EntityID IN (${idList})`);
      // Entity Relationships reference EntityID on both sides
      await queueDeleteByFilterOrThrow('MJ: Entity Relationships', `EntityID IN (${idList}) OR RelatedEntityID IN (${idList})`);
      // Record-access policy metadata (Developer + System roles have Delete allowed).
      // Internal substrate tables (RecordAccessGrant, RecordHierarchyClosure, PrincipalGroupMember)
      // disable CRUD APIs and UI/Developer read access; they require RunFkGraphTeardown via
      // DatabaseProvider above (just like RecordChange), so the legacy entity-layer fallback cannot
      // read/delete/unlink them safely via BaseEntity.
      await queueDeleteByFilterOrThrow('MJ: Entity Access Policies', `EntityID IN (${idList}) OR SourceEntityID IN (${idList})`);
      // Entity Fields (FK on EntityID)
      await queueDeleteByFilterOrThrow('MJ: Entity Fields', `EntityID IN (${idList})`);

      // Queue the Entities themselves.
      for (const entity of entityResult.Results) {
        entity.TransactionGroup = tg;
        await entity.Delete();
      }

      // Queue SchemaInfo last. Case-insensitive for the same reason as the Entity query above —
      // on PG the stored SchemaName may be the lowercase-folded twin of the manifest casing.
      await queueDeleteByFilterOrThrow('MJ: Schema Info', `LOWER(SchemaName) = LOWER('${escaped}')`);

      // Commit everything atomically — all-or-nothing (PG3).
      if (!(await tg.Submit())) {
        throw new Error('Transaction failed: entity metadata cleanup could not be committed atomically');
      }
    }

    // Best-effort (both paths): drop the app's now-childless Application row(s) so a reinstall's
    // migration doesn't collide on the app's fixed Application PK. Union the link-detected set with
    // the migration-declared set (catches link-less nav Applications the link finder misses), deduped.
    const allAppIds: string[] = [];
    const appSeen = new Set<string>();
    for (const id of ownedAppIds.map((x) => NormalizeUUID(x)).concat(declaredAppIds)) {
      if (id && !appSeen.has(id)) {
        appSeen.add(id);
        allAppIds.push(id);
      }
    }
    const mutatedEntityNames: string[] = [];
    const cleanupProvider = options?.DatabaseProvider ?? md;
    if (allAppIds.length > 0) {
      const overrideCleanup = await CleanupAppMetadataOverrides(cleanupProvider, allAppIds, contextUser, callbacks);
      mutatedEntityNames.push(...overrideCleanup.MutatedEntityNames);
    }
    await DeleteAppOwnedApplications(rv, allAppIds, contextUser, callbacks);

    callbacks?.OnSuccess?.('Metadata', `Entity metadata for schema '${schemaName}' removed`);
    return { Success: true, MutatedEntityNames: mutatedEntityNames };
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    callbacks?.OnError?.('Metadata', `Failed to remove entity metadata: ${message}`);
    return { Success: false, ErrorMessage: `Failed to remove entity metadata for schema '${schemaName}': ${message}` };
  }
}

/**
 * Best-effort: extract the Application IDs an app's OWN migrations declare (fixed-GUID
 * `spCreateApplication`). Downloads the app's migrations to a temp dir via the existing
 * platform-aware {@link DownloadAppMigrations}, then scans them with {@link extractApplicationIds}.
 * Returns `[]` on ANY error (or when the manifest declares no migrations/schema) — never throws,
 * since a missed declared Application only means a link-less nav Application may survive removal.
 */
async function ExtractDeclaredApplicationIds(
  manifest: MJAppManifest,
  context: OrchestratorContext,
  source: OpenAppSource,
): Promise<string[]> {
  if (!manifest.migrations) {
    return [];
  }
  let tempDir: string | undefined;
  try {
    tempDir = CreateAppTempDir(manifest.name, 'appids');
    const download = await DownloadAppMigrations(manifest, context, tempDir, source);
    if (!download.Success) {
      return [];
    }
    return await ExtractApplicationIds(tempDir);
  } catch {
    return [];
  } finally {
    // Same shared helper as the migration and teardown sites, rather than a third hand-rolled
    // `try { rmSync } catch {}`. The inline version swallowed a cleanup failure silently; the helper
    // reports it through OnWarn, so "temp dir could not be removed" is visible in one place instead
    // of being invisible in one of three lookalike blocks.
    if (tempDir) {
      CleanupTempDir(tempDir, 'Metadata', context);
    }
  }
}

/**
 * Finds the Application row(s) an Open App OWNS — i.e. an Application all of whose
 * `ApplicationEntity` links point at the schema's entities (`entityIds`). An Application
 * that also groups OTHER apps' entities is excluded (not wholly owned), so a shared
 * Application is never selected for removal. Returns the owned Application IDs.
 *
 * `idList` is the pre-quoted, comma-joined SQL list of the schema's entity IDs (reused so we
 * don't re-quote). Read-only — actual deletion is deferred to {@link DeleteAppOwnedApplications}.
 */
async function FindAppOwnedApplications(rv: RunView, contextUser: UserInfo, entityIds: string[], idList: string): Promise<string[]> {
  const ours = new Set(entityIds.map((id) => NormalizeUUID(id)));
  // Candidate Applications: those linked to ANY of this schema's entities.
  const linked = await rv.RunView<{ ApplicationID: string }>(
    { EntityName: 'MJ: Application Entities', ExtraFilter: `EntityID IN (${idList})`, Fields: ['ApplicationID'], ResultType: 'simple' },
    contextUser,
  );
  if (!linked.Success) {
    return [];
  }
  const candidateIds = [...new Set(linked.Results.map((r) => r.ApplicationID))];
  if (candidateIds.length === 0) {
    return [];
  }
  // Re-read ALL links for the candidates: an Application is "owned" only if EVERY one of its
  // links is to an entity we're removing (otherwise it groups another app's entities too).
  const candList = candidateIds.map((id) => `'${EscapeSQLString(id)}'`).join(',');
  const allLinks = await rv.RunView<{ ApplicationID: string; EntityID: string }>(
    { EntityName: 'MJ: Application Entities', ExtraFilter: `ApplicationID IN (${candList})`, Fields: ['ApplicationID', 'EntityID'], ResultType: 'simple' },
    contextUser,
  );
  if (!allLinks.Success) {
    return [];
  }
  const allOursByApp = new Map<string, boolean>();
  for (const link of allLinks.Results) {
    const wasAllOurs = allOursByApp.get(link.ApplicationID) ?? true;
    allOursByApp.set(link.ApplicationID, wasAllOurs && ours.has(NormalizeUUID(link.EntityID)));
  }
  return [...allOursByApp.entries()].filter(([, allOurs]) => allOurs).map(([appId]) => appId);
}

/**
 * Deletes the app-owned Application row(s) from {@link FindAppOwnedApplications}, BEST-EFFORT.
 * Called after the metadata-removal transaction commits (so the rows are already link-less).
 * `BaseEntity.Delete()` returns `false` on a logical failure — e.g. a remaining FK dependent
 * (a user-created Dashboard, role/user assignment, conversation) — in which case the Application
 * is left intact (a reinstall reuses it) and a warning is surfaced. A leftover Application is the
 * prior behavior, so this can never regress or fail the remove.
 */
async function DeleteAppOwnedApplications(rv: RunView, applicationIds: string[], contextUser: UserInfo, callbacks?: AppInstallCallbacks): Promise<void> {
  if (applicationIds.length === 0) {
    return;
  }
  const idList = applicationIds.map((id) => `'${EscapeSQLString(id)}'`).join(',');
  const appsResult = await rv.RunView<MJApplicationEntity>(
    { EntityName: 'MJ: Applications', ExtraFilter: `ID IN (${idList})`, ResultType: 'entity_object' },
    contextUser,
  );
  if (!appsResult.Success) {
    return;
  }
  for (const app of appsResult.Results) {
    try {
      if (!(await app.Delete())) {
        callbacks?.OnWarn?.('Metadata', `Left Application '${app.Name}' — it still has dependents; a reinstall will reuse it (${app.LatestResult?.CompleteMessage ?? 'has FK references'}).`);
      }
    } catch (error: unknown) {
      callbacks?.OnWarn?.('Metadata', `Could not remove app-owned Application '${app.Name}': ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

/**
 * Helper: loads entities by filter and queues them all for delete into the shared
 * TransactionGroup (committed by the caller's Submit). Queuing — rather than committing each
 * delete individually — is what makes the whole metadata cleanup atomic on PostgreSQL (PG3).
 */
async function QueueDeleteEntitiesByFilter(rv: RunView, contextUser: UserInfo, entityName: string, filter: string, transactionGroup: TransactionGroupBase): Promise<{ Success: boolean; ErrorMessage?: string }> {
  const result = await rv.RunView<BaseEntity>(
    {
      EntityName: entityName,
      ExtraFilter: filter,
      ResultType: 'entity_object',
    },
    contextUser,
  );
  if (!result.Success) {
    return { Success: false, ErrorMessage: `Failed to query ${entityName}: ${result.ErrorMessage}` };
  }
  for (const record of result.Results) {
    record.TransactionGroup = transactionGroup;
    await record.Delete();
  }
  return { Success: true };
}

/** Calculates elapsed seconds from a `Date.now()` start timestamp. */
function GetDurationSeconds(startTime: number): number {
  return Math.round((Date.now() - startTime) / 1000);
}

/**
 * Executes all registered {@link BasePostMigrationTask} plugins (e.g. core
 * `MetadataOverridePostMigrationTask` at order 100 plus Open App tasks at order 200+)
 * after an Open App install, upgrade, or remove migration/hook boundary, collecting
 * any mutated entity names for downstream shared-cache peer fan-out.
 */
async function ExecutePostMigrationTasksSafe(
  context: OrchestratorContext,
  trigger: PostMigrationTrigger,
  appName: string,
  targetSchema: string | undefined,
  verbose: boolean | undefined,
  mutatedEntities: Set<string>,
): Promise<void> {
  if (!context.DatabaseProvider) {
    return;
  }
  try {
    const result = await RunPostMigrationTasks({
      Provider: context.DatabaseProvider,
      ContextUser: context.ContextUser,
      Trigger: trigger,
      TargetSchema: targetSchema,
      AppName: appName,
      Verbose: verbose,
      Log: (msg) => context.Callbacks?.OnProgress?.('Post-Migration', msg),
      Warn: (msg) => context.Callbacks?.OnWarn?.('Post-Migration', msg),
    });
    for (const entityName of result.MutatedEntityNames) {
      mutatedEntities.add(entityName);
    }
  } catch (err: unknown) {
    context.Callbacks?.OnWarn?.(
      'Post-Migration',
      `Post-migration tasks reported an error: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

/** Constructs a standardized failure {@link AppOperationResult}. */
function BuildFailureResult(
  action: 'Install' | 'Upgrade' | 'Remove',
  appName: string,
  version: string,
  errorPhase: ErrorPhase,
  startTime: number,
  errorMessage: string,
): AppOperationResult {
  return {
    Success: false,
    Action: action,
    AppName: appName,
    Version: version,
    ErrorMessage: errorMessage,
    ErrorPhase: errorPhase,
    DurationSeconds: GetDurationSeconds(startTime),
  };
}

/**
 * Best-effort helper to record a failure history entry.
 * Catches errors internally so that history recording failures
 * never mask the original operation error.
 */
async function RecordFailureHistory(
  contextUser: UserInfo,
  appId: string,
  action: 'Install' | 'Upgrade' | 'Remove',
  manifest: MJAppManifest,
  errorPhase: ErrorPhase,
  errorMessage: string,
  startTime: number,
  previousVersion?: string,
): Promise<void> {
  try {
    await RecordInstallHistoryEntry(contextUser, appId, action, manifest, {
      PreviousVersion: previousVersion,
      Success: false,
      ErrorPhase: errorPhase,
      ErrorMessage: errorMessage,
      DurationSeconds: GetDurationSeconds(startTime),
      StartedAt: new Date(startTime),
      EndedAt: new Date(),
      Summary: `Failed during ${errorPhase} phase: ${errorMessage}`,
    });
  } catch {
    /* best effort — don't let history recording failure mask the original error */
  }
}
