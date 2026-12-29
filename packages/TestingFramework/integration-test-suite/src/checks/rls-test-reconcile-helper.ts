/**
 * Shared production-path RLS reconciliation helper for IT218, IT219, and IT220
 * (Wave 3 follow-up Item 6).
 *
 * Routes live test setup and teardown through the production `ReconcileRLSEnforcement`
 * orchestrator in `@memberjunction/codegen-lib` (exercising real hash-skip, transactional
 * apply, view-body extraction, integrity-digest verification, and `AllowDropPolicies: false`
 * drop refusal against both SQL Server and PostgreSQL), snapshots the exact `Set<string>` of
 * pre-existing enforced tables/views before setup so teardown NEVER drops policies that
 * existed prior to the test, and aggregates/rethrows teardown errors instead of swallowing them.
 */
import { UserInfo } from '@memberjunction/core';
import {
    LoadLiveRLSEnforcementState,
    PostgreSQLCodeGenConnection,
    ReconcileRLSEnforcement,
    SQLServerCodeGenConnection,
    type CodeGenConnection,
    type RLSEnforcementReconciliationResult,
} from '@memberjunction/codegen-lib';
import { GenericDatabaseProvider, SENSITIVE_RLS_ENTITY_NAMES } from '@memberjunction/generic-database-provider';
import { PostgreSQLDataProvider } from '@memberjunction/postgresql-dataprovider';
import { SQLServerDataProvider } from '@memberjunction/sqlserver-dataprovider';
import { Assert } from '@memberjunction/testing-integration';

export interface ProductionRLSReconcileSession {
    /** Exact lowercased `schema.table` keys that already had native RLS policies before setup. */
    readonly PreExistingPolicyTables: ReadonlySet<string>;
    /** Exact lowercased `schema.view` keys that already had view-wrapper RLS before setup. */
    readonly PreExistingViewWrappers: ReadonlySet<string>;
    /** Result of the initial production `ReconcileRLSEnforcement` apply pass. */
    readonly ApplyResult: RLSEnforcementReconciliationResult;
    /** Re-applies sensitive policies for specific entities (e.g. after mutating a temporary Deny role). */
    ReapplyAll(): Promise<RLSEnforcementReconciliationResult>;
    /** Restores live database RLS state to the exact pre-existing set; throws on any error. */
    Restore(): Promise<void>;
}

export function CreateCodeGenConnectionForProvider(
    adminProvider: GenericDatabaseProvider
): { conn: CodeGenConnection; platform: 'sqlserver' | 'postgresql' } {
    if (adminProvider instanceof PostgreSQLDataProvider) {
        return {
            conn: new PostgreSQLCodeGenConnection(adminProvider.DatabaseConnection),
            platform: 'postgresql',
        };
    }
    if (adminProvider instanceof SQLServerDataProvider) {
        return {
            conn: new SQLServerCodeGenConnection(adminProvider.ConfigData.ConnectionPool),
            platform: 'sqlserver',
        };
    }
    throw new Error('Production RLS reconciliation requires SQLServerDataProvider or PostgreSQLDataProvider.');
}

/**
 * Snapshots exact pre-existing RLS state, runs production `ReconcileRLSEnforcement` in `'sensitive'`
 * mode (optionally verifying warm hash-skip and `AllowDropPolicies: false` drop refusal live), and
 * returns a session whose `Restore()` restores ONLY what the test added without dropping any
 * pre-existing policies.
 */
export async function SetupProductionSensitiveRLSForTest(
    adminProvider: GenericDatabaseProvider,
    sysUser: UserInfo,
    options?: {
        readonly SuiteTag: string;
        readonly VerifyWarmSkipAndDropRefusal?: boolean;
        readonly BypassRoleName?: string;
    }
): Promise<ProductionRLSReconcileSession> {
    const suiteTag = options?.SuiteTag ?? 'RLS-TEST';
    const bypassRoleName = options?.BypassRoleName ?? 'mj_rls_bypass';
    const coreSchema = adminProvider.ConfigData.MJCoreSchemaName || '__mj';
    const { conn, platform } = CreateCodeGenConnectionForProvider(adminProvider);

    const beforeState = await LoadLiveRLSEnforcementState(conn, platform, bypassRoleName, coreSchema);
    const preExistingPolicyTables = new Set<string>(beforeState.PolicyHashesByTable.keys());
    const preExistingViewWrappers = new Set<string>(beforeState.ViewWrapperHashesByView.keys());
    const skipExemptionCheck = !beforeState.LoginExempt;

    const applyResult = await ReconcileRLSEnforcement(
        adminProvider,
        sysUser,
        {
            mode: 'sensitive',
            allowBootstrapEntities: false,
            bypassRoleName,
            classifyFilters: false,
        },
        null,
        conn,
        {
            AllowDropPolicies: false,
            SkipExemptionCheck: skipExemptionCheck,
        }
    );

    const restore = async (): Promise<void> => {
        // Compute exact per-entity overrides so any entity that ALREADY had live policies before
        // this test stays 'on' (and is reconciled cleanly back to production metadata), while ONLY
        // entities that had no pre-existing policies are dropped back to 'off'.
        const entities = adminProvider.Entities ?? [];
        const entityOverrides: Record<string, 'on' | 'off'> = {};
        let anyPreExisting = false;

        for (const entity of entities) {
            const tblKey = `${entity.SchemaName.toLowerCase()}.${entity.BaseTable.toLowerCase()}`;
            const vwKey = `${entity.SchemaName.toLowerCase()}.${entity.BaseView.toLowerCase()}`;
            if (preExistingPolicyTables.has(tblKey) || preExistingViewWrappers.has(vwKey)) {
                entityOverrides[entity.Name] = 'on';
                anyPreExisting = true;
            }
        }

        const restoreRes = await ReconcileRLSEnforcement(
            adminProvider,
            sysUser,
            {
                mode: 'off',
                ...(anyPreExisting ? { entityOverrides } : {}),
                allowBootstrapEntities: false,
                bypassRoleName,
                classifyFilters: false,
            },
            null,
            conn,
            {
                AllowDropPolicies: true,
                SkipExemptionCheck: skipExemptionCheck,
            }
        );
        if (!restoreRes.Success || restoreRes.FailedApplyEntities.length > 0) {
            throw new Error(
                `${suiteTag}: production RLS teardown restore failed: ` +
                `failed=[${restoreRes.FailedApplyEntities.join(', ')}], warnings=[${restoreRes.Warnings.join('; ')}]`
            );
        }
    };

    try {
        Assert(
            applyResult.Success && applyResult.FailedApplyEntities.length === 0,
            `${suiteTag}: production ReconcileRLSEnforcement(mode='sensitive') failed: ` +
            `failed=[${applyResult.FailedApplyEntities.join(', ')}], warnings=[${applyResult.Warnings.join('; ')}]`
        );

        if (options?.VerifyWarmSkipAndDropRefusal) {
            // 1. Warm second pass MUST skip every unchanged sensitive entity (hash match + zero integrity violations)
            const warmResult = await ReconcileRLSEnforcement(
                adminProvider,
                sysUser,
                {
                    mode: 'sensitive',
                    allowBootstrapEntities: false,
                    bypassRoleName,
                    classifyFilters: false,
                },
                null,
                conn,
                {
                    AllowDropPolicies: false,
                    SkipExemptionCheck: skipExemptionCheck,
                }
            );
            Assert(
                warmResult.Success &&
                warmResult.FailedApplyEntities.length === 0 &&
                warmResult.PoliciesApplied.length === 0 &&
                warmResult.PoliciesSkippedUnchanged.length >= SENSITIVE_RLS_ENTITY_NAMES.size,
                `${suiteTag}: warm ReconcileRLSEnforcement did not cleanly hash-skip unchanged policies ` +
                `(applied=${warmResult.PoliciesApplied.length}, skipped=${warmResult.PoliciesSkippedUnchanged.length}, failed=${warmResult.FailedApplyEntities.length})`
            );

            // 2. Drop-refusal check: mode='off' with AllowDropPolicies=false MUST refuse and drop 0 policies
            const refusedDrop = await ReconcileRLSEnforcement(
                adminProvider,
                sysUser,
                {
                    mode: 'off',
                    allowBootstrapEntities: false,
                    bypassRoleName,
                    classifyFilters: false,
                },
                null,
                conn,
                {
                    AllowDropPolicies: false,
                    SkipExemptionCheck: skipExemptionCheck,
                }
            );
            Assert(
                !refusedDrop.Success && refusedDrop.PoliciesDropped.length === 0,
                `${suiteTag}: ReconcileRLSEnforcement(mode='off', AllowDropPolicies=false) failed to refuse drop ` +
                `(success=${refusedDrop.Success}, dropped=${refusedDrop.PoliciesDropped.length})`
            );
        }
    } catch (err) {
        // Restore pre-existing RLS state so a verification assertion failure never leaves live policies behind.
        await restore().catch(() => undefined);
        throw err;
    }

    const reapplyAll = async (): Promise<RLSEnforcementReconciliationResult> => {
        const res = await ReconcileRLSEnforcement(
            adminProvider,
            sysUser,
            {
                mode: 'sensitive',
                allowBootstrapEntities: false,
                bypassRoleName,
                classifyFilters: false,
            },
            null,
            conn,
            {
                AllowDropPolicies: false,
                SkipExemptionCheck: skipExemptionCheck,
            }
        );
        Assert(
            res.Success && res.FailedApplyEntities.length === 0,
            `${suiteTag}: ReconcileRLSEnforcement reapply failed: failed=[${res.FailedApplyEntities.join(', ')}]`
        );
        return res;
    };

    return {
        PreExistingPolicyTables: preExistingPolicyTables,
        PreExistingViewWrappers: preExistingViewWrappers,
        ApplyResult: applyResult,
        ReapplyAll: reapplyAll,
        Restore: restore,
    };
}

/**
 * Runs a sequence of cleanup steps, always executing every step even if an earlier one fails, and
 * throws a combined error at the end instead of silently swallowing teardown failures.
 */
export async function RunTeardownStepsOrThrow(
    suiteTag: string,
    steps: ReadonlyArray<{ readonly Label: string; readonly Run: () => Promise<void> }>
): Promise<void> {
    const failures: string[] = [];
    for (const step of steps) {
        try {
            await step.Run();
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            failures.push(`${step.Label}: ${msg}`);
        }
    }
    if (failures.length > 0) {
        throw new Error(`${suiteTag} teardown encountered ${failures.length} failure(s):\n- ${failures.join('\n- ')}`);
    }
}
