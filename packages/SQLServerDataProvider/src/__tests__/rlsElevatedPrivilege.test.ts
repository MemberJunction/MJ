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
});
