import { describe, expect, it } from 'vitest';
import { PostgreSQLDataProvider } from '../PostgreSQLDataProvider.js';

describe('PostgreSQLDataProvider superuser and table-owner elevated privilege detection (#7528)', () => {
    it('flags non-superuser table owners and inherited owner role members without conflating LoginExempt', async () => {
        const capturedSql: string[] = [];
        const makeRunner = (row: {
            userName: string;
            isExempt: boolean;
            isSuperuser: boolean;
            ownsTables: boolean;
            ownedSchemas: string | null;
            activePolicyCount: number;
        }) => {
            return async <T extends Record<string, unknown>>(sqlText: string): Promise<T[]> => {
                capturedSql.push(sqlText);
                if (sqlText.includes('current_user_name')) {
                    return [
                        {
                            current_user_name: row.userName,
                            is_exempt: row.isExempt,
                            is_superuser: row.isSuperuser,
                            owns_tables: row.ownsTables,
                            owned_schemas: row.ownedSchemas,
                            active_policy_count: String(row.activePolicyCount),
                        },
                    ] as unknown as T[];
                }
                return [] as T[];
            };
        };

        const tableOwnerState = await PostgreSQLDataProvider.IntrospectLiveRLSEnforcementStateWithRunner(
            makeRunner({
                userName: 'mj_connect',
                isExempt: false,
                isSuperuser: false,
                ownsTables: true,
                ownedSchemas: '__mj, app',
                activePolicyCount: 40,
            }),
            'mj_rls_bypass'
        );
        expect(tableOwnerState.HasElevatedDDLPrivilege).toBe(true);
        expect(tableOwnerState.ElevatedDDLPrivilegeReason).toContain('table ownership');
        expect(tableOwnerState.ElevatedDDLPrivilegeReason).toContain('__mj, app');
        // Table owners are distinct from mj_rls_bypass / BYPASSRLS (CLI guards still check LoginExempt).
        expect(tableOwnerState.LoginExempt).toBe(false);
        expect(capturedSql[0]).toContain("c.relkind IN ('r', 'p')");
        expect(capturedSql[0]).toContain("pg_has_role(current_user, r.rolname, 'MEMBER')");
        // Only tables row security protects count: owning an unrelated table cannot weaken a policy.
        expect(capturedSql[0]).toContain('c.relrowsecurity');
        expect(capturedSql[0]).toContain("p.polrelid = c.oid AND p.polname LIKE 'pol_rls_%'");
        // MJ view-layer RLS wrappers count too: their owner can replace the view without the filter.
        expect(capturedSql[0]).toContain("c.relkind = 'v'");
        expect(capturedSql[0]).toContain("u.relname = c.relname || '_Unfiltered'");

        const superuserState = await PostgreSQLDataProvider.IntrospectLiveRLSEnforcementStateWithRunner(
            makeRunner({
                userName: 'postgres',
                isExempt: true,
                isSuperuser: true,
                ownsTables: true,
                ownedSchemas: '__mj',
                activePolicyCount: 40,
            }),
            'mj_rls_bypass'
        );
        expect(superuserState.HasElevatedDDLPrivilege).toBe(true);
        expect(superuserState.ElevatedDDLPrivilegeReason).toContain('SUPERUSER');
        expect(superuserState.LoginExempt).toBe(true);

        const leastPrivState = await PostgreSQLDataProvider.IntrospectLiveRLSEnforcementStateWithRunner(
            makeRunner({
                userName: 'mj_connect',
                isExempt: false,
                isSuperuser: false,
                ownsTables: false,
                ownedSchemas: null,
                activePolicyCount: 40,
            }),
            'mj_rls_bypass'
        );
        expect(leastPrivState.HasElevatedDDLPrivilege).toBe(false);
        expect(leastPrivState.ElevatedDDLPrivilegeReason).toBeUndefined();
        expect(leastPrivState.LoginExempt).toBe(false);
    });
});
