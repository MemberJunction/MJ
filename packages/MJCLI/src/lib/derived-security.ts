/**
 * Rebuilds the security artifacts MJ DERIVES from entity permissions, after something wrote those
 * permissions without going through the entity layer.
 *
 * Two artifacts are derived, and each is maintained only by the entity layer or by CodeGen:
 *
 * - **Field-level security rows.** On an entity with `EnableFieldLevelSecurity`, a role that holds
 *   entity access but has no `EntityFieldPermission` rows is DENIED every field.
 *   `MJEntityPermissionEntityServer` reconciles those rows when a permission is saved through
 *   `BaseEntity`, and CodeGen reconciles them on every run.
 * - **Native Row-Level Security policies.** The compiled `fn_rls_*` / `pol_rls_*` predicates list
 *   the roles allowed each operation. Only `ReconcileRLSEnforcement` (CodeGen, `mj rls reconcile`)
 *   compiles them.
 *
 * Open App migrations grant their roles in plain SQL, and `mj app install` / `mj app upgrade` run no
 * CodeGen. So on a fresh host an app's new grant reached neither artifact: the role passed the
 * entity check and was then refused every field, or blocked by the database's RLS predicate. MJ
 * Forms' on-submit automations failed exactly this way on MJ 6.3. The core migrations have the same
 * gap: an entity that only a migration makes sensitive has no policy until something compiles it, and
 * MJAPI refuses to start. The app commands and `mj migrate` call {@link ReconcileDerivedSecurity}
 * after a successful run to close it.
 *
 * Both passes are idempotent: rows and policies that already match are left alone.
 */
import {
    CheckDBLoginRLSExemption,
    ClosePGConnection,
    configInfo,
    DbPlatform,
    InitializeConfig,
    outputDir,
    ReconcileRLSEnforcement,
    RunCodeGenBase,
    type DataSourceResult,
    type RLSEnforcementReconciliationResult,
} from '@memberjunction/codegen-lib';
import type { IMetadataProvider, RLSEnforcementMode } from '@memberjunction/core';
import {
    MJEntityFieldPermissionSchema,
    MJEntityFieldSchema,
    MJEntityPermissionSchema,
    MJEntitySchema,
    MJRowLevelSecurityFilterSchema,
} from '@memberjunction/core-entities';
import { ReconcileFieldPermissions } from '@memberjunction/core-entities-server';

/** What one field-security pass changed, and which entities it could not reconcile. */
export interface FieldSecurityReconcileReport {
    readonly EntitiesReconciled: number;
    readonly RowsInserted: number;
    readonly RowsDeleted: number;
    /** `'<entity name>: <error>'`, one per entity whose reconciliation threw. */
    readonly Failures: readonly string[];
}

export interface RLSPolicyReconcileOptions {
    readonly Mode: RLSEnforcementMode;
    readonly BypassRoleName: string;
    /** Re-classify `MJ: Row Level Security Filters` before compiling. Default true. */
    readonly ClassifyFilters?: boolean;
    /** Allow dropping live policies for entities no longer enforced. */
    readonly AllowDropPolicies: boolean;
}

/** The outcome of compiling native RLS policies: a result, or the reason it was refused. */
export type RLSPolicyReconcileOutcome =
    | { readonly Status: 'compiled'; readonly Result: RLSEnforcementReconciliationResult }
    | { readonly Status: 'refused'; readonly Reason: string };

export interface DerivedSecurityReport {
    readonly FieldSecurity: FieldSecurityReconcileReport;
    readonly RLSMode: RLSEnforcementMode;
    /** `null` when `RLSMode` is `'off'`: nothing is compiled, and nothing is dropped either. */
    readonly RLS: RLSPolicyReconcileOutcome | null;
    /** True when both passes completed with no failure and no refusal. */
    readonly Ok: boolean;
}

/**
 * Reconciles field-security rows for every entity that has field-level security enabled. A failure
 * on one entity is recorded and the pass continues, so one bad entity cannot leave every other
 * entity's new grants unapplied.
 */
export async function ReconcileFieldSecurity(dataSource: DataSourceResult): Promise<FieldSecurityReconcileReport> {
    const enabled = (dataSource.provider.Entities ?? []).filter((entity) => entity.EnableFieldLevelSecurity);
    let inserted = 0;
    let deleted = 0;
    const failures: string[] = [];
    for (const entity of enabled) {
        try {
            const result = await ReconcileFieldPermissions(entity, dataSource.provider, dataSource.currentUser);
            inserted += result.Inserted;
            deleted += result.Deleted;
        } catch (error) {
            failures.push(`${entity.Name}: ${error instanceof Error ? error.message : String(error)}`);
        }
    }
    return { EntitiesReconciled: enabled.length, RowsInserted: inserted, RowsDeleted: deleted, Failures: failures };
}

/**
 * Compiles native RLS policies for the configured mode. Refuses, without touching the database,
 * when the mode enforces policies and the connected login is not exempt from them: compiling
 * policies the login itself is subject to can lock the tool out of the rows it maintains.
 */
export async function ReconcileRLSPolicies(
    dataSource: DataSourceResult,
    options: RLSPolicyReconcileOptions,
): Promise<RLSPolicyReconcileOutcome> {
    const platform: 'sqlserver' | 'postgresql' = DbPlatform() === 'postgresql' ? 'postgresql' : 'sqlserver';
    if (options.Mode !== 'off') {
        const check = await CheckDBLoginRLSExemption(dataSource.connection, platform, options.BypassRoleName, {
            RequireExemptionEvenWithoutPolicies: true,
        });
        if (!check.IsLoginExempt) {
            return { Status: 'refused', Reason: check.ErrorMessage ?? 'Database login is not exempt from Row-Level Security policies.' };
        }
    }
    const result = await ReconcileRLSEnforcement(
        dataSource.provider,
        dataSource.currentUser,
        {
            ...configInfo.rlsEnforcement,
            mode: options.Mode,
            bypassRoleName: options.BypassRoleName,
            classifyFilters: options.ClassifyFilters ?? true,
        },
        outputDir('SQL', false) ?? null,
        dataSource.connection,
        { AllowDropPolicies: options.AllowDropPolicies },
    );
    return { Status: 'compiled', Result: result };
}

/** Releases what `RunCodeGenBase.SetupDataSource` opened, on either platform. */
export async function CloseCodeGenDataSource(dataSource: DataSourceResult): Promise<void> {
    const disposable = dataSource.provider as { Dispose?: () => Promise<void> };
    if (typeof disposable.Dispose === 'function') {
        await disposable.Dispose();
    }
    if (DbPlatform() === 'postgresql') {
        await ClosePGConnection();
        return;
    }
    const connection = dataSource.connection as { Pool?: { close?: () => Promise<void> } } | undefined;
    if (typeof connection?.Pool?.close === 'function') {
        await connection.Pool.close();
    }
}

/** The configured `rlsEnforcement` mode and bypass role, with CodeGen's defaults. */
export function ConfiguredRLSEnforcement(): { Mode: RLSEnforcementMode; BypassRoleName: string } {
    return {
        Mode: configInfo.rlsEnforcement?.mode ?? 'sensitive',
        BypassRoleName: configInfo.rlsEnforcement?.bypassRoleName ?? 'mj_rls_bypass',
    };
}

/** The core entities that both passes read or write, with the fields this CLI was generated for. */
export const DERIVED_SECURITY_SCHEMAS = {
    'MJ: Entities': MJEntitySchema,
    'MJ: Entity Fields': MJEntityFieldSchema,
    'MJ: Entity Permissions': MJEntityPermissionSchema,
    'MJ: Entity Field Permissions': MJEntityFieldPermissionSchema,
    'MJ: Row Level Security Filters': MJRowLevelSecurityFilterSchema,
};

/** Thrown before any write when the core schema lacks fields that this CLI expects. */
export class DatabaseOlderThanCLIError extends Error {
    constructor(public readonly MissingFields: readonly string[]) {
        super(`the database is older than this version of the CLI: it does not have ${MissingFields.join(', ')}`);
        this.name = 'DatabaseOlderThanCLIError';
    }
}

/** `'<entity>.<field>'` for each field of {@link DERIVED_SECURITY_SCHEMAS} that the database lacks. */
function findMissingCoreFields(provider: IMetadataProvider): string[] {
    return Object.entries(DERIVED_SECURITY_SCHEMAS).flatMap(([entityName, schema]) => {
        const present = new Set(provider.EntityByName(entityName)?.Fields.map((field) => field.Name));
        return Object.keys(schema.shape)
            .filter((field) => !present.has(field))
            .map((field) => `${entityName}.${field}`);
    });
}

/**
 * Opens a fresh CodeGen data source — so the metadata includes what the migrations just wrote —
 * and runs both reconciliation passes against it, in the configured RLS mode.
 *
 * @throws DatabaseOlderThanCLIError when the core schema is older than this CLI. The policy compiler
 *   matches the current schema only, so on an older one it writes wrong or incomplete policies.
 */
export async function ReconcileDerivedSecurity(cwd: string = process.cwd()): Promise<DerivedSecurityReport> {
    InitializeConfig(cwd);
    const { Mode, BypassRoleName } = ConfiguredRLSEnforcement();
    const dataSource = await new RunCodeGenBase().SetupDataSource();
    try {
        const missingFields = findMissingCoreFields(dataSource.provider);
        if (missingFields.length > 0) {
            throw new DatabaseOlderThanCLIError(missingFields);
        }
        const fieldSecurity = await ReconcileFieldSecurity(dataSource);
        // Mode 'off' compiles nothing. Dropping a live policy is never this pass's job: with
        // AllowDropPolicies the reconciler also drops the policy of any entity the config no longer
        // enables (an override set to 'off', a lowered mode), in every mode. Like `mj codegen`, the
        // pass refuses, warns and reports not-Ok; `mj rls reconcile` is the explicit step that drops.
        const rls = Mode === 'off'
            ? null
            : await ReconcileRLSPolicies(dataSource, { Mode, BypassRoleName, AllowDropPolicies: false });
        const rlsOk = rls === null || (rls.Status === 'compiled' && rls.Result.Success && rls.Result.FailedApplyEntities.length === 0);
        return { FieldSecurity: fieldSecurity, RLSMode: Mode, RLS: rls, Ok: fieldSecurity.Failures.length === 0 && rlsOk };
    } finally {
        await CloseCodeGenDataSource(dataSource);
    }
}

/**
 * One line per fact an operator needs from a {@link DerivedSecurityReport}. `Warnings` are what the
 * RLS compiler reported (printed whether or not the pass succeeded, as `mj rls reconcile` does);
 * `Problems` are what left the pass incomplete, and only they call for the recovery commands.
 */
export function FormatDerivedSecurityReport(report: DerivedSecurityReport): { Info: string[]; Warnings: string[]; Problems: string[] } {
    const fls = report.FieldSecurity;
    const info = [
        `Field-level security: ${fls.EntitiesReconciled} entity(ies) checked, ${fls.RowsInserted} permission row(s) added, ${fls.RowsDeleted} removed.`,
    ];
    const problems = fls.Failures.map((failure) => `Field-level security was not reconciled for ${failure}`);
    const warnings: string[] = [];
    if (report.RLS === null) {
        info.push(`Native RLS: rlsEnforcement.mode is 'off'; no policies compiled.`);
    } else if (report.RLS.Status === 'refused') {
        problems.push(`Native RLS policies were not compiled: ${report.RLS.Reason}`);
    } else {
        const r = report.RLS.Result;
        warnings.push(...r.Warnings);
        info.push(
            `Native RLS [mode=${report.RLSMode}]: ${r.PoliciesApplied.length} policy set(s) applied, ` +
                `${r.PoliciesSkippedUnchanged.length} unchanged, ${r.PoliciesDropped.length} dropped.`,
        );
        if (r.FailedApplyEntities.length > 0) {
            problems.push(`Native RLS policies failed to apply for: ${r.FailedApplyEntities.join(', ')}`);
        } else if (!r.Success) {
            problems.push('Native RLS reconciliation reported a failure; its warnings are listed above.');
        }
    }
    return { Info: info, Warnings: warnings, Problems: problems };
}

/** The part of an oclif command the post-install report writes to. */
export interface DerivedSecurityOutput {
    Log(message: string): void;
    Warn(message: string): void;
}

/** The entities whose rows {@link ReconcileDerivedSecurity} writes. */
export const DERIVED_SECURITY_ENTITY_NAMES: readonly string[] = ['MJ: Entity Field Permissions', 'MJ: Row Level Security Filters'];

/** What an operator runs to finish the job by hand when the automatic pass did not. */
export const DERIVED_SECURITY_RECOVERY =
    'Run `mj rls reconcile` (native RLS policies) and `mj codegen` (field-level security rows) to finish it; ' +
    'until then, roles the app granted may be refused fields or rows.';

/**
 * Runs {@link ReconcileDerivedSecurity} after an app command succeeded and reports the result. It
 * never throws: the app is already installed, and failing the command would suggest a retry that
 * has nothing left to install. Every problem is surfaced as a warning that names the recovery
 * commands. Returns whether the pass was clean.
 */
export async function ReconcileDerivedSecurityAfterAppChange(
    commandName: string,
    output: DerivedSecurityOutput,
    reconcile: () => Promise<DerivedSecurityReport> = () => ReconcileDerivedSecurity(),
): Promise<boolean> {
    let report: DerivedSecurityReport;
    try {
        report = await reconcile();
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        output.Warn(`${commandName}: could not rebuild field-level security and native RLS policies (${message}). ${DERIVED_SECURITY_RECOVERY}`);
        return false;
    }
    if (printDerivedSecurityReport(commandName, report, output) > 0) {
        output.Warn(DERIVED_SECURITY_RECOVERY);
    }
    return report.Ok;
}

/** Writes a report to the command's output and returns how many problems it has. */
function printDerivedSecurityReport(commandName: string, report: DerivedSecurityReport, output: DerivedSecurityOutput): number {
    const { Info, Warnings, Problems } = FormatDerivedSecurityReport(report);
    for (const line of Info) {
        output.Log(line);
    }
    for (const line of [...Warnings, ...Problems]) {
        output.Warn(`${commandName}: ${line}`);
    }
    return Problems.length;
}

export interface DerivedSecurityMigrateResult {
    /**
     * - `complete`: both passes finished.
     * - `login-not-exempt`: the only problem is that the migration login has no RLS bypass, so no
     *   policy was compiled. This is normal for the first migration of a SQL Server database, which
     *   creates the bypass role but adds no login to it.
     * - `database-older`: the migrations stopped at an older version than this CLI, so nothing was
     *   rebuilt. This is normal for `mj migrate --tag <older version>`.
     * - `failed`: a pass threw, or left an entity without its rows or its policies.
     */
    readonly Outcome: 'complete' | 'login-not-exempt' | 'database-older' | 'failed';
    /** True when rows of {@link DERIVED_SECURITY_ENTITY_NAMES} changed. */
    readonly RowsChanged: boolean;
}

/**
 * Runs {@link ReconcileDerivedSecurity} after `mj migrate` succeeded and reports the result. It never
 * throws: the caller clears the shared cache first, and then decides the exit code from the outcome.
 */
export async function ReconcileDerivedSecurityAfterMigrate(
    output: DerivedSecurityOutput,
    reconcile: () => Promise<DerivedSecurityReport> = () => ReconcileDerivedSecurity(),
): Promise<DerivedSecurityMigrateResult> {
    let report: DerivedSecurityReport;
    try {
        report = await reconcile();
    } catch (error) {
        if (error instanceof DatabaseOlderThanCLIError) {
            output.Warn(
                `mj migrate: field-level security and native RLS policies were not rebuilt, because ${error.message}. ` +
                    'Migrate to the version of the CLI, or use the CLI of the database version to rebuild them.',
            );
            return { Outcome: 'database-older', RowsChanged: false };
        }
        const message = error instanceof Error ? error.message : String(error);
        output.Warn(`mj migrate: could not rebuild field-level security and native RLS policies: ${message}`);
        // The pass can stop after it wrote some rows.
        return { Outcome: 'failed', RowsChanged: true };
    }
    printDerivedSecurityReport('mj migrate', report, output);

    const { FieldSecurity, RLS } = report;
    const filtersUpdated = RLS?.Status === 'compiled' ? RLS.Result.FiltersUpdated : 0;
    const rowsChanged = FieldSecurity.RowsInserted + FieldSecurity.RowsDeleted + filtersUpdated > 0;
    if (report.Ok) {
        return { Outcome: 'complete', RowsChanged: rowsChanged };
    }
    if (RLS?.Status === 'refused' && FieldSecurity.Failures.length === 0) {
        output.Warn('MJAPI can refuse to start until the policies are compiled. Give the login the bypass role, then run `mj rls reconcile`.');
        return { Outcome: 'login-not-exempt', RowsChanged: rowsChanged };
    }
    return { Outcome: 'failed', RowsChanged: rowsChanged };
}
