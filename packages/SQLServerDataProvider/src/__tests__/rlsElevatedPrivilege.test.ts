import { describe, expect, it } from 'vitest';
import { SQLServerDataProvider } from '../SQLServerDataProvider.js';

describe('SQLServerDataProvider db_owner / sysadmin elevated privilege detection (#7528 §2)', () => {
    it('sets HasElevatedDDLPrivilege without conflating LoginExempt when db_owner or sysadmin is held', async () => {
        const makeRunner = (opts: { userName: string; isExempt: number; isDbOwner: number; isSysadmin: number }) => {
            return async <T extends Record<string, unknown>>(sqlText: string): Promise<T[]> => {
                if (sqlText.includes('current_user_name')) {
                    return [
                        {
                            current_user_name: opts.userName,
                            is_exempt: opts.isExempt,
                            is_db_owner: opts.isDbOwner,
                            is_sysadmin: opts.isSysadmin,
                            can_view_def: 1,
                            active_policy_count: 57,
                        },
                    ] as unknown as T[];
                }
                return [] as T[];
            };
        };

        const dbOwnerState = await SQLServerDataProvider.IntrospectLiveRLSEnforcementStateWithRunner(
            makeRunner({ userName: 'MJ_Connect', isExempt: 0, isDbOwner: 1, isSysadmin: 0 }),
            'mj_rls_bypass'
        );
        expect(dbOwnerState.HasElevatedDDLPrivilege).toBe(true);
        expect(dbOwnerState.ElevatedDDLPrivilegeReason).toContain('db_owner');
        // Never conflated with LoginExempt — CLI mj_rls_bypass guards must still refuse non-bypass logins
        expect(dbOwnerState.LoginExempt).toBe(false);

        const sysadminState = await SQLServerDataProvider.IntrospectLiveRLSEnforcementStateWithRunner(
            makeRunner({ userName: 'dbo', isExempt: 0, isDbOwner: 1, isSysadmin: 1 }),
            'mj_rls_bypass'
        );
        expect(sysadminState.HasElevatedDDLPrivilege).toBe(true);
        expect(sysadminState.ElevatedDDLPrivilegeReason).toContain('sysadmin');
        expect(sysadminState.LoginExempt).toBe(false);

        const leastPrivState = await SQLServerDataProvider.IntrospectLiveRLSEnforcementStateWithRunner(
            makeRunner({ userName: 'MJ_Connect', isExempt: 0, isDbOwner: 0, isSysadmin: 0 }),
            'mj_rls_bypass'
        );
        expect(leastPrivState.HasElevatedDDLPrivilege).toBe(false);
        expect(leastPrivState.ElevatedDDLPrivilegeReason).toBeUndefined();
        expect(leastPrivState.LoginExempt).toBe(false);
    });

    it('detects missing VIEW DEFINITION on core and non-core TargetSchemas even when core policies are visible', async () => {
        const makeRunnerWithSchemas = (opts: {
            coreCanViewDef: number;
            extraSchemaCanViewDef: Record<string, number>;
            visiblePolicyTables: Array<{ schema_name: string; table_name: string }>;
        }) => {
            return async <T extends Record<string, unknown>>(sqlText: string): Promise<T[]> => {
                if (sqlText.includes('current_user_name')) {
                    return [
                        {
                            current_user_name: 'MJ_Connect',
                            is_exempt: 0,
                            is_db_owner: 0,
                            is_sysadmin: 0,
                            can_view_def: opts.coreCanViewDef,
                            active_policy_count: opts.visiblePolicyTables.length,
                        },
                    ] as unknown as T[];
                }
                if (sqlText.includes('FROM (VALUES')) {
                    return Object.entries(opts.extraSchemaCanViewDef).map(([schema_name, can_view_def]) => ({
                        schema_name,
                        can_view_def,
                    })) as unknown as T[];
                }
                if (sqlText.includes('target_policies')) {
                    return opts.visiblePolicyTables.map((t) => ({
                        schema_name: t.schema_name,
                        table_name: t.table_name,
                        policy_name: `sp_rls_${t.table_name}`,
                        is_enabled: 1,
                        is_schema_bound: 1,
                        fn_definition: null,
                    })) as unknown as T[];
                }
                return [] as T[];
            };
        };

        const partialCustomSchema = await SQLServerDataProvider.IntrospectLiveRLSEnforcementStateWithRunner(
            makeRunnerWithSchemas({
                coreCanViewDef: 1,
                extraSchemaCanViewDef: { acme: 0 },
                visiblePolicyTables: [{ schema_name: '__mj', table_name: 'Conversation' }],
            }),
            'mj_rls_bypass',
            '__mj',
            { TargetSchemas: ['__mj', 'acme'] }
        );
        expect(partialCustomSchema.UnreadableSchemas).toEqual(['acme']);
        expect(partialCustomSchema.CatalogWarning).toContain('[acme]');
        expect(partialCustomSchema.CatalogWarning).toContain('GRANT VIEW DEFINITION ON SCHEMA::[acme] TO [MJ_Connect]');

        const unreadableCore = await SQLServerDataProvider.IntrospectLiveRLSEnforcementStateWithRunner(
            makeRunnerWithSchemas({
                coreCanViewDef: 0,
                extraSchemaCanViewDef: {},
                visiblePolicyTables: [],
            }),
            'mj_rls_bypass',
            '__mj'
        );
        expect(unreadableCore.UnreadableSchemas).toEqual(['__mj']);
        expect(unreadableCore.CatalogWarning).toContain('[__mj]');

        const allReadable = await SQLServerDataProvider.IntrospectLiveRLSEnforcementStateWithRunner(
            makeRunnerWithSchemas({
                coreCanViewDef: 1,
                extraSchemaCanViewDef: { acme: 1 },
                visiblePolicyTables: [{ schema_name: '__mj', table_name: 'Conversation' }],
            }),
            'mj_rls_bypass',
            '__mj',
            { TargetSchemas: ['__mj', 'acme'] }
        );
        expect(allReadable.UnreadableSchemas).toBeUndefined();
        expect(allReadable.CatalogWarning).toBeUndefined();
    });

    it('treats db_owner, sysadmin, and database-level VIEW DEFINITION logins as readable on cold DBs before __mj exists', async () => {
        const capturedSql: string[] = [];
        const coldDbOwnerRunner = async <T extends Record<string, unknown>>(sqlText: string): Promise<T[]> => {
            capturedSql.push(sqlText);
            if (sqlText.includes('current_user_name')) {
                return [
                    {
                        current_user_name: 'mj_rls_codegen',
                        is_exempt: 0,
                        is_db_owner: 1,
                        is_sysadmin: 0,
                        has_db_view_def: 1,
                        can_view_def: 0, // simulates HAS_PERMS_BY_NAME(N'__mj', ...) returning NULL before __mj schema is created
                        active_policy_count: 0,
                    },
                ] as unknown as T[];
            }
            return [] as T[];
        };

        const state = await SQLServerDataProvider.IntrospectLiveRLSEnforcementStateWithRunner(
            coldDbOwnerRunner,
            'mj_rls_bypass',
            '__mj',
            { TargetSchemas: ['__mj', 'acme'] }
        );
        expect(state.CatalogWarning).toBeUndefined();
        expect(state.UnreadableSchemas).toBeUndefined();
        expect(state.ActivePolicyCount).toBe(0);
        expect(capturedSql[0]).toContain("HAS_PERMS_BY_NAME(DB_NAME(), N'DATABASE', N'VIEW DEFINITION')");
        expect(capturedSql[0]).toContain("WHEN IS_MEMBER(N'db_owner') = 1");
    });
});
