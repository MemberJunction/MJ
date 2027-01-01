/**
 * Shared types for the MJ Open App Engine.
 *
 * These types are used throughout the engine for tracking app state,
 * installation actions, error phases, and progress reporting.
 */
import type { MJOpenAppEntity } from '@memberjunction/core-entities';

/**
 * Possible statuses for an installed Open App.
 * Matches the CHECK constraint on the OpenApp.Status column.
 */
export type AppStatus = 'Active' | 'Disabled' | 'Error' | 'Installing' | 'Upgrading' | 'Removing' | 'Removed';

/**
 * Actions recorded in the Open App Install History table.
 * Matches the CHECK constraint on OpenAppInstallHistory.Action.
 */
export type InstallAction = 'Install' | 'Upgrade' | 'Remove';

/**
 * Phases in the install/upgrade/remove lifecycle.
 * Recorded in OpenAppInstallHistory.ErrorPhase when an operation fails.
 */
export type ErrorPhase = 'Schema' | 'Migration' | 'Packages' | 'Config' | 'Hooks' | 'Record';

/**
 * Status of an inter-app dependency.
 * Matches the CHECK constraint on OpenAppDependency.Status.
 */
export type DependencyStatus = 'Satisfied' | 'Missing' | 'Incompatible';

/**
 * Checkpoint values written to OpenApp.LastCompletedStep during `InstallApp`.
 * Read back on re-entry (Status still 'Installing') to resume from the right
 * point instead of restarting the whole install.
 *
 * There is no checkpoint value for schema creation / migrations: those steps run
 * BEFORE the OpenApp row exists (nothing to attach a checkpoint to yet), and both
 * are already safely re-runnable on their own — schema creation reuses an existing
 * schema instead of erroring, and Skyway's own per-schema migration-history table
 * only applies migrations it hasn't already applied. So the earliest checkpoint is
 * 'RecordCreated'; a crash before that point just restarts from the top, which is
 * cheap and correct.
 */
export type InstallStep =
    | 'RecordCreated'
    | 'PackagesInstalled'
    | 'ConfigUpdated'
    | 'AngularExcludesUpdated'
    | 'Finalized'
    | 'HooksRun';

/**
 * Checkpoint values written to OpenApp.LastCompletedStep during `UpgradeApp`.
 * Read back on re-entry (Status 'Upgrading' or a caught-failure 'Error') to resume from the
 * right point instead of restarting the whole upgrade.
 *
 * Always paired with `OpenApp.LastCompletedStepTargetVersion`. `Version` on the row stays at
 * the PRE-upgrade value until this attempt's `RecordUpdated` step, so the checkpoint alone can't
 * tell "resume THIS upgrade" apart from "a fresh upgrade request to a DIFFERENT target arrived
 * while one was mid-flight." A checkpoint is only trusted when the target-version column matches
 * the version currently being requested — a mismatch means a full (safe) restart instead.
 *
 * `HooksRun` is checkpointed for audit/observability, but is NOT reliably resumable: both Install
 * and Upgrade flip Status to a settled value (Active/Disabled) BEFORE running hooks, so a hard
 * process kill during hook execution (not a caught JS exception — that DOES flip to 'Error' and
 * IS retried) leaves the row settled with a stale 'Finalized'/'RecordUpdated' checkpoint that
 * nothing ever revisits. Known limitation; fixing it means either moving the terminal status
 * write after hooks or building real hook-level resumability — deferred as a follow-up.
 */
export type UpgradeStep =
    | 'MigrationsApplied'
    | 'PackagesInstalled'
    | 'ConfigUpdated'
    | 'AngularExcludesUpdated'
    | 'RecordUpdated'
    | 'HooksRun'
    | 'DependenciesReplaced';

/**
 * Checkpoint values written to OpenApp.LastCompletedStep during `RemoveApp`.
 * Read back on re-entry (Status still 'Removing') to resume from the right
 * point instead of restarting the whole removal.
 *
 * Mirrors the two phases `RemoveApp` already enforces strictly in order (DB cleanup —
 * metadata + teardown + schema drop — must fully succeed before any filesystem mutation
 * begins, so a DB failure never leaves a half-removed app with files stripped but schema
 * intact). 'DbCleanupDone' means metadata/teardown/schema-drop all completed; 'FilesRemoved'
 * means config/bootstrap/package files were removed too — only the final status write and
 * audit history entry remain.
 */
export type RemoveStep = 'DbCleanupDone' | 'FilesRemoved';

/**
 * Compile-time guard: the three checkpoint step unions above, combined, must exactly match the
 * CHECK-constraint-derived union CodeGen generates for `MJOpenAppEntity.LastCompletedStep`. If a
 * future migration adds/removes a CHECK value without updating `InstallStep`/`UpgradeStep`/
 * `RemoveStep` (or vice versa), this fails to compile instead of silently falling through
 * `IsStepDone`'s "unrecognized checkpoint → not done" fail-safe, which would just make the new
 * value's step get redone forever rather than flagging the drift.
 */
type AssertExactUnion<A, B> = [A] extends [B] ? ([B] extends [A] ? true : never) : never;
// eslint-disable-next-line @typescript-eslint/no-unused-vars
type _StepUnionMatchesEntityCheckConstraint = AssertExactUnion<InstallStep | UpgradeStep | RemoveStep, NonNullable<MJOpenAppEntity['LastCompletedStep']>>;

/**
 * Progress callbacks for installation operations.
 * Follows the same callback pattern as mj-sync's PushCallbacks.
 */
export interface AppInstallCallbacks {
    /** Called when an operation phase progresses (e.g. "Fetching manifest...") */
    OnProgress?: (phase: string, message: string) => void;
    /** Called when an operation phase completes successfully */
    OnSuccess?: (phase: string, message: string) => void;
    /** Called when an operation phase encounters an error */
    OnError?: (phase: string, message: string) => void;
    /** Called for non-fatal warnings during an operation */
    OnWarn?: (phase: string, message: string) => void;
    /** Called for general log messages */
    OnLog?: (message: string) => void;
    /** Called when the engine needs user confirmation (e.g. destructive actions) */
    OnConfirm?: (message: string) => Promise<boolean>;

    // ── Interactive prompt callbacks ──────────────────────────────────────────
    // Wired by the CLI to @inquirer/prompts; absent for headless/non-interactive
    // callers (in which case in-process hook modules should fall back to defaults).
    /** Prompt for free-text input. */
    OnPromptInput?: (message: string, opts?: { default?: string }) => Promise<string>;
    /** Prompt for a yes/no confirmation with an optional default. */
    OnPromptConfirm?: (message: string, opts?: { default?: boolean }) => Promise<boolean>;
    /** Prompt to choose one option from a list. */
    OnPromptSelect?: (message: string, choices: Array<{ name: string; value: string }>) => Promise<string>;
    /** Prompt for a masked secret (e.g. an API key). */
    OnPromptPassword?: (message: string) => Promise<string>;
}

/**
 * Payload passed to an in-process lifecycle hook module's default export
 * (referenced by manifest `hooks.postInstallModule` / `preRemoveModule` /
 * `postUpgradeModule`). The engine resolves the module from the consumer's
 * node_modules, imports it, and awaits `default(payload)`.
 *
 * Hook authors (e.g. the Skip Client app) import this type from
 * `@memberjunction/open-app-engine` and type their default export against it.
 * `Provider`/`ContextUser` are intentionally loosely typed here to avoid a hard
 * dependency on `@memberjunction/core` from this types module; cast them to
 * `IMetadataProvider` / `UserInfo` in the hook.
 */
export interface AppHookPayload {
    /** The installed/affected app record. */
    App: InstalledAppInfo;
    /** Consumer monorepo root (process.cwd() at install time). */
    RepoRoot: string;
    /** Live MJ metadata/data provider (cast to IMetadataProvider). */
    Provider: unknown;
    /** Context user the engine runs entity operations as (cast to UserInfo). */
    ContextUser: unknown;
    /** Interactive + progress callbacks (prompt callbacks present only in interactive installs). */
    Callbacks?: AppInstallCallbacks;
    /** The validated manifest as a plain object (typed as MJAppManifest by consumers). */
    Manifest: unknown;
}

/** Names of installed apps, or 'all' of them. See {@link InstallOptions.DependenciesFromHead}. */
export type DependenciesFromHead = 'all' | string[];

/**
 * Options for the install command.
 */
export interface InstallOptions {
    /**
     * GitHub repository URL, or a `file:` locator for a folder in the consumer repository
     * (relative to `OrchestratorContext.RepoRoot`, e.g. `file:openapps/analytics`).
     * `NormalizeAppSource` turns a folder path into this locator.
     */
    Source: string;
    /** Specific version to install (default: latest) */
    Version?: string;
    /**
     * Arbitrary git ref (branch name such as `next`, tag name, or commit SHA) to install
     * from instead of resolving a published semver release/tag. Mutually exclusive with
     * `Version` and only valid for GitHub sources. Also tried for uninstalled dependencies
     * unless `DepRef` is explicitly provided (falling back gracefully to published semver
     * resolution if a dependency repository does not have that ref).
     */
    Ref?: string;
    /**
     * Optional git ref (branch name, tag name, or commit SHA) to try when resolving
     * uninstalled transitive dependencies. Overrides `Ref` for dependencies; falls back
     * gracefully to published semver resolution if a dependency repository does not have
     * that ref.
     */
    DepRef?: string;
    /**
     * When true, inspect the active pnpm/yarn workspace and install any manifest package
     * already present as a local workspace member using `workspace:*` (skipping npm
     * registry preflight for those locally-present packages while still preflighting
     * external packages). Also auto-enabled when running inside a joined `mj dev workspace`.
     */
    LocalWorkspace?: boolean;
    /**
     * Path within the repository to the app's `mj-app.json` (and its `migrations`/`metadata`
     * directories). Defaults to the repo root. Enables multiple apps per repository
     * (e.g. `CRM/HubSpot`). When omitted, falls back to any subpath embedded in `Source`.
     * Per-app identity (like `Source`/`Version`) — NOT a passthrough option.
     */
    Subpath?: string;
    /** Enable verbose output */
    Verbose?: boolean;
    /**
     * Allow a `__`-prefixed schema name outside the `__mj_<AppName>` app namespace, which
     * needs no override. This flag never unblocks a RESERVED schema, on either platform:
     * whatever the database owns (`dbo`/`sys`/`guest`, `public`, every `pg_*` name, SQL
     * Server's nine `db_*` fixed-role schemas, `information_schema`) and whatever MJ owns
     * (`__mj`, `__mj_UDT`) stays blocked. `ReservedOwnerOf` in schema-manager.ts is the rule
     * itself — treat that as the source of truth, not this summary. Dangerous;
     * MJ-internal apps only.
     */
    AllowDoubleUnderscoreSchema?: boolean;
    /**
     * The installed apps (by name, or 'all') whose dependencies are read from their repository's
     * default branch, instead of those recorded for their installed version. For a developer whose
     * apps follow their default branches; on a deployment it checks requirements of code that is
     * not installed (#6877).
     */
    DependenciesFromHead?: DependenciesFromHead;
    /**
     * Run only the package step for the app and its dependencies: add the npm packages to the
     * workspaces, run the package install, and write `mj.config.cjs` and `angular.json`. Opens no
     * database connection and writes no Open App records, so it can run in a Docker build. Run the
     * install again with {@link DatabaseOnly} once a database is available. Cannot be combined
     * with {@link DatabaseOnly}.
     */
    PackagesOnly?: boolean;
    /**
     * Run only the database step for the app and its dependencies: create the schema, run the
     * migrations, record the app, and run the post-install hooks and template-user step. Changes
     * no package.json, lockfile, `mj.config.cjs` or `angular.json` and runs no package install.
     * Expects the packages to be in place already (see {@link PackagesOnly}). Cannot be combined
     * with {@link PackagesOnly}.
     */
    DatabaseOnly?: boolean;
    /**
     * @internal Set by the orchestrator when installing the pre-resolved members
     * of a dependency graph in topological order — never set this directly. When
     * true, the engine skips dependency resolution and installs ONLY this app,
     * because each member's transitive dependencies were already resolved and
     * installed ahead of it by the top-level call; re-resolving here would be
     * redundant and (for cycles) could recurse without bound. Not exposed via the
     * CLI. The leading underscore follows the same internal-use-only naming
     * convention as `RunViewParams._fromEngine`.
     */
    _skipDependencyResolution?: boolean;
    /**
     * @internal Pre-discovered set of local workspace package names passed from a top-level
     * `InstallApp` call to its dependency installs so `pnpm ls` / `yarn workspaces list`
     * only runs once per install chain.
     */
    _workspacePackageNames?: ReadonlySet<string>;
}

/**
 * Subset of {@link InstallOptions} forwarded from a top-level `mj app install`
 * to its recursive dependency installs. Behavior/environment flags that should
 * govern the entire install run (the parent app and every dependency it pulls
 * in) belong here. App-identity options (`Source`, `Version`) stay per-app and
 * are NOT passthrough — each dependency has its own source and resolves its
 * own latest release.
 *
 * Expand by adding fields to the `Pick` list when a new behavior flag is added
 * to {@link InstallOptions} and should also apply to dependency installs.
 * Adding a field here is the single place to wire passthrough semantics; the
 * orchestrator and any caller pick it up automatically.
 */
export type PassthroughInstallOptions = Pick<
    InstallOptions,
    'AllowDoubleUnderscoreSchema' | 'Verbose' | 'LocalWorkspace' | '_workspacePackageNames' | 'PackagesOnly' | 'DatabaseOnly'
>;

/**
 * Options for the upgrade command.
 */
export interface UpgradeOptions {
    /** Name of the installed app to upgrade (or with `PackagesOnly`, a source locator) */
    AppName: string;
    /**
     * Source locator (GitHub repository URL or `file:` locator) for upgrading packages without a
     * database connection (see {@link PackagesOnly}). Optional when running with a database
     * (the source is read from the installed app record), or when `AppName` itself is a source
     * locator.
     */
    Source?: string;
    /**
     * Path within the repository to the app's `mj-app.json` when upgrading with {@link PackagesOnly}.
     * Defaults to any subpath embedded in `Source`, or the repo root.
     */
    Subpath?: string;
    /** Specific version to upgrade to (default: latest) */
    Version?: string;
    /**
     * Run the upgrade even when the app is already at the target version: new migrations, package
     * entries, config and hooks are applied again. A lower target version is still refused. Used
     * to apply changes made in a local app folder without a version bump.
     */
    Reapply?: boolean;
    /** Force upgrade even if other installed apps declare incompatible version ranges */
    Force?: boolean;
    /** Enable verbose output */
    Verbose?: boolean;
    /**
     * Allow a `__`-prefixed schema name outside the `__mj_<AppName>` app namespace, which
     * needs no override. This flag never unblocks a RESERVED schema, on either platform:
     * whatever the database owns (`dbo`/`sys`/`guest`, `public`, every `pg_*` name, SQL
     * Server's nine `db_*` fixed-role schemas, `information_schema`) and whatever MJ owns
     * (`__mj`, `__mj_UDT`) stays blocked. `ReservedOwnerOf` in schema-manager.ts is the rule
     * itself — treat that as the source of truth, not this summary. Dangerous;
     * MJ-internal apps only.
     */
    AllowDoubleUnderscoreSchema?: boolean;
    /**
     * The installed apps (by name, or 'all') whose dependencies are read from their repository's
     * default branch, instead of those recorded for their installed version. For a developer whose
     * apps follow their default branches; on a deployment it checks requirements of code that is
     * not installed (#6877).
     */
    DependenciesFromHead?: DependenciesFromHead;
    /**
     * Run only the package step for the app and any new dependencies: update workspace
     * `package.json` files, run the package install, update and prune `mj.config.cjs`, and update
     * `angular.json`. Opens no database connection and writes no Open App records, so it can run
     * in a Docker build. Requires `Source` (or a source locator in `AppName`). Run the upgrade
     * again with {@link DatabaseOnly} once a database is available. Cannot be combined with
     * {@link DatabaseOnly}.
     */
    PackagesOnly?: boolean;
    /**
     * Run only the database step for the app and any new dependencies: run new migrations, update
     * the Open App record and dependency records, run post-upgrade hooks, and record upgrade
     * history. Changes no `package.json`, lockfile, `mj.config.cjs`, or `angular.json` and runs
     * no package install. Expects the packages to be in place already (see {@link PackagesOnly}).
     * Cannot be combined with {@link PackagesOnly}.
     */
    DatabaseOnly?: boolean;
}

/**
 * Options for the remove command.
 */
export interface RemoveOptions {
    /** Name of the installed app to remove */
    AppName: string;
    /** Keep the database schema and data (don't DROP SCHEMA) */
    KeepData?: boolean;
    /** Force removal even if other apps depend on this one */
    Force?: boolean;
    /** Enable verbose output */
    Verbose?: boolean;
    /**
     * Allow dropping a `__`-prefixed schema outside the `__mj_<AppName>` app namespace, which
     * needs no override. Reserved schemas remain blocked: whatever the database owns
     * (`dbo`/`sys`/`guest`, `public`, every `pg_*` name, SQL Server's nine `db_*` fixed-role
     * schemas, `information_schema`) and whatever MJ owns (`__mj`, `__mj_UDT`). See
     * `ReservedOwnerOf` in schema-manager.ts for the rule itself. A name the database platform
     * or MJ owns cannot be dropped at all, with or without this flag — remove it with
     * `--keep-data`, the only exit for that case. Dangerous; MJ-internal apps only.
     */
    AllowDoubleUnderscoreSchema?: boolean;
}

/**
 * Result of an install, upgrade, or remove operation.
 */
export interface AppOperationResult {
    /** Whether the operation succeeded */
    Success: boolean;
    /** The action that was performed */
    Action: InstallAction;
    /** The app name */
    AppName: string;
    /** The version installed/upgraded to (or removed from) */
    Version: string;
    /** Error message if the operation failed */
    ErrorMessage?: string;
    /** Which phase failed */
    ErrorPhase?: ErrorPhase;
    /** How long the operation took in seconds */
    DurationSeconds: number;
    /** Summary of what changed */
    Summary?: string;
    /** Entity names mutated by post-migration tasks or uninstall override restoration (for peer cache fan-out). */
    MutatedEntityNames?: string[];
    /** Final persisted app status when the operation settled (e.g. 'Active' or 'Disabled'). */
    Status?: AppStatus;
    /** True when package installation failed after package.json was updated, leaving the app Disabled. */
    PackageInstallFailed?: boolean;
    /**
     * Problems that did not fail the operation but need the operator's attention — for example a
     * catalog permission backfill that was skipped or could not save a grant.
     */
    Warnings?: string[];
}

/**
 * Information about an installed app, as stored in the MJ: Open Apps table.
 */
export interface InstalledAppInfo {
    /** Primary key (UNIQUEIDENTIFIER) */
    ID: string;
    /** Unique app name from the manifest (e.g. "acme-crm") */
    Name: string;
    /** Human-readable display name */
    DisplayName: string;
    /** Short description of the app */
    Description: string | null;
    /** Current installed semver version */
    Version: string;
    /** Publisher name from the manifest */
    Publisher: string;
    /** Publisher contact email */
    PublisherEmail: string | null;
    /** Publisher website URL */
    PublisherURL: string | null;
    /** Where the app is installed from: a GitHub repository URL, or a `file:` locator for a local folder */
    RepositoryURL: string;
    /** In-repo subpath to the app (for multi-app repos); null/undefined = repo root */
    Subpath?: string | null;
    /** Database schema name (if the app uses one) */
    SchemaName: string | null;
    /** Semver range of compatible MJ versions */
    MJVersionRange: string;
    /** SPDX license identifier */
    License: string | null;
    /** Font Awesome icon class or emoji */
    Icon: string | null;
    /** Hex color for UI theming (#RRGGBB) */
    Color: string | null;
    /** Full mj-app.json manifest as a JSON string */
    ManifestJSON: string;
    /** JSON Schema for user-configurable settings */
    ConfigurationSchemaJSON: string | null;
    /** ID of the user who installed this app */
    InstalledByUserID: string;
    /** Current app status */
    Status: AppStatus;
    /** Last install/upgrade/remove step that completed successfully, for resuming a retry */
    LastCompletedStep?: InstallStep | UpgradeStep | RemoveStep | null;
    /** For Upgrade only: the version LastCompletedStep was recorded against — see UpgradeStep doc. */
    LastCompletedStepTargetVersion?: string | null;
}

/**
 * Resolved dependency in the install order.
 */
export interface ResolvedDependency {
    /** App name */
    AppName: string;
    /** Required version range */
    VersionRange: string;
    /** GitHub repository URL */
    Repository: string;
    /** In-repo subpath to the dependency app (for multi-app repos); undefined = repo root */
    Subpath?: string;
    /** Whether this dependency is already installed */
    AlreadyInstalled: boolean;
    /** Currently installed version (if installed) */
    InstalledVersion?: string;
    /** Version resolved from the declared range for a not-yet-installed dependency; undefined = no constraint (default branch) */
    ResolvedVersion?: string;
    /** Git ref (branch, tag, or commit SHA) resolved for a not-yet-installed dependency when `--ref` / `--dep-ref` is used */
    ResolvedRef?: string;
}
