import { describe, expect, it } from 'vitest';
import { RequireAdministrativeAccess, ResolveVectorBatchSize } from '../auth/AdministrativeAccess.js';
import type { UserPayload } from '../types.js';

const owner: UserPayload = { email: 'owner@example.org', sessionId: 'session', userRecord: { ID: 'owner', Type: ' OWNER ' } };

describe('administrative access', () => {
    it('accepts an Owner or a server-verified system principal', () => {
        expect(RequireAdministrativeAccess(owner)).toBe(owner.userRecord);
        const system = { ID: 'system', Type: 'User' };
        expect(RequireAdministrativeAccess({ ...owner, userRecord: system, isSystemUser: true })).toBe(system);
    });

    it.each([
        undefined, { ...owner, userRecord: null, isSystemUser: true },
        { ...owner, userRecord: { ID: ' ', Type: 'Owner' } },
        { ...owner, userRecord: { ID: 'system', Type: 'User' } },
        { ...owner, apiKeyId: 'restricted', isSystemUser: true },
        { ...owner, apiKeyHash: 'restricted' }, { ...owner, ElevatedFrom: { ID: 'guest', Type: 'User' } as never },
        { ...owner, userRecord: { ...owner.userRecord, MagicLinkScope: { ResourceID: 'limited' } } },
        { ...owner, userRecord: { ...owner.userRecord, APIKeyRowFilters: [{}] } },
    ])('refuses missing or restricted principals (%#)', payload => {
        expect(() => RequireAdministrativeAccess(payload)).toThrow('Administrative access required');
    });

    it('defaults only absent values and accepts both bounds', () => {
        expect(ResolveVectorBatchSize(null)).toBe(50);
        expect(ResolveVectorBatchSize(undefined)).toBe(50);
        expect(ResolveVectorBatchSize(1)).toBe(1);
        expect(ResolveVectorBatchSize(500)).toBe(500);
        expect(() => ResolveVectorBatchSize(11, 10)).toThrow();
    });
});
