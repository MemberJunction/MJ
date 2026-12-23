import { afterEach, describe, expect, it } from 'vitest';
import { EntityInfo, ImpersonationEntityPolicy, UserInfo } from '@memberjunction/core';
import { EnsureImpersonationDataHooksRegistered } from '../auth/impersonationGuard.js';

/** Record-name templates ask core's policy which entities an impersonation session may not read. */
describe('the impersonation rule registered for record-name templates', () => {
    afterEach(() => ImpersonationEntityPolicy.Instance.Clear());

    it('forbids sensitive entities to an impersonating user only', () => {
        ImpersonationEntityPolicy.Instance.Clear();
        EnsureImpersonationDataHooksRegistered();
        const user = new UserInfo();
        user.ID = 'target';
        const keys = new EntityInfo({ ID: 'e1', Name: 'MJ: API Keys' });
        const users = new EntityInfo({ ID: 'e2', Name: 'MJ: Users' });
        const actions = new EntityInfo({ ID: 'e3', Name: 'MJ: Actions' });

        expect(ImpersonationEntityPolicy.Instance.IsForbidden(keys, user)).toBe(false);
        user.ImpersonationContext = { ActorUserID: 'actor', TargetUserID: user.ID, APIKeyID: 'key', Mode: 'ViewAs' };
        expect(ImpersonationEntityPolicy.Instance.IsForbidden(keys, user)).toBe(true);
        expect(ImpersonationEntityPolicy.Instance.IsForbidden(users, user)).toBe(true);
        expect(ImpersonationEntityPolicy.Instance.IsForbidden(actions, user)).toBe(false);
    });
});
