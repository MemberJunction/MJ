/**
 * F-13 regression tests: User Impersonation (both ViewAs and ActAs) MUST deny
 * `MJ: User Connected Account Bindings` and all `MJ: User Connected Account*` entities
 * across exact denylist, pattern fallback, PreRunView, PreSave, and PreDelete guards.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { BaseEntity, UserInfo } from '@memberjunction/core';
import {
    IMPERSONATION_FORBIDDEN_ENTITY_NAMES,
    ImpersonationPreDeleteHook,
    ImpersonationPreRunViewHook,
    ImpersonationPreSaveHook,
    IsEntityForbiddenDuringImpersonation,
    StampImpersonationSession,
} from '../impersonationGuard.js';
import { RegisterServerUserImpersonationConfig } from '../../userImpersonationConfigUnits.js';

const ACTOR_USER_ID = '11111111-1111-4111-8111-111111111111';
const TARGET_USER_ID = '22222222-2222-4222-8222-222222222222';
const MINTED_KEY_ID = '66666666-6666-4666-8666-666666666666';

function createImpersonatedTarget(mode: 'ViewAs' | 'ActAs'): UserInfo {
    const target = new UserInfo(null, {
        ID: TARGET_USER_ID,
        Name: 'Victim User',
        Email: 'victim@contoso.com',
    });
    StampImpersonationSession(target, {
        apiKeyId: MINTED_KEY_ID,
        mode,
        readOnly: mode === 'ViewAs',
        actorUserId: ACTOR_USER_ID,
        targetUserId: TARGET_USER_ID,
    });
    return target;
}

describe('impersonationGuard F-13 — User Connected Account Bindings & User Connected Account* isolation', () => {
    afterEach(() => {
        RegisterServerUserImpersonationConfig(null);
    });

    it('explicitly lists MJ: User Connected Account Bindings alongside Accounts and Tokens in IMPERSONATION_FORBIDDEN_ENTITY_NAMES', () => {
        expect(IMPERSONATION_FORBIDDEN_ENTITY_NAMES).toContain('MJ: User Connected Accounts');
        expect(IMPERSONATION_FORBIDDEN_ENTITY_NAMES).toContain('MJ: User Connected Account Tokens');
        expect(IMPERSONATION_FORBIDDEN_ENTITY_NAMES).toContain('MJ: User Connected Account Bindings');
    });

    it.each(['ViewAs', 'ActAs'] as const)(
        'denies MJ: User Connected Account Bindings and all MJ: User Connected Account* entities during %s impersonation',
        async (mode) => {
            RegisterServerUserImpersonationConfig({ enabled: true, allowWrites: mode === 'ActAs' });
            const target = createImpersonatedTarget(mode);

            const sensitiveEntities = [
                'MJ: User Connected Account Bindings',
                'MJ: User Connected Accounts',
                'MJ: User Connected Account Tokens',
                'MJ: User Connected Account Types',
                'CustomApp: User Connected Account Bindings',
                'CustomApp: User Connected Account Sync States',
            ];

            for (const entityName of sensitiveEntities) {
                expect(
                    IsEntityForbiddenDuringImpersonation(entityName, target),
                    `Expected ${entityName} to be forbidden during ${mode}`
                ).toBe(true);
                expect(() => ImpersonationPreRunViewHook({ EntityName: entityName }, target)).toThrow();

                const entityObj = { EntityInfo: { Name: entityName }, IsSaved: true } as unknown as BaseEntity;
                expect(typeof (await ImpersonationPreSaveHook(entityObj, target))).toBe('string');
                expect(typeof (await ImpersonationPreDeleteHook(entityObj, target))).toBe('string');
            }

            // Sanity check: ordinary non-sensitive entities remain permitted by the forbidden-entity check
            expect(IsEntityForbiddenDuringImpersonation('MJ: Actions', target)).toBe(false);
        }
    );
});
