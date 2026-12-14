/**
 * Native Row-Level Security policy compilation shared by the CLI commands that run it, and the
 * teardown of the CodeGen data source those commands open.
 */
import {
    CheckDBLoginRLSExemption,
    ClosePGConnection,
    configInfo,
    DbPlatform,
    outputDir,
    ReconcileRLSEnforcement,
    type DataSourceResult,
    type RLSEnforcementReconciliationResult,
} from '@memberjunction/codegen-lib';

export type RLSEnforcementMode = 'off' | 'sensitive' | 'all';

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
