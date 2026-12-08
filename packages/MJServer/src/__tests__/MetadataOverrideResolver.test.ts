import 'reflect-metadata';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { AuthorizationInfo, AuthorizationRoleInfo, type DatabaseProviderBase, type IMetadataProvider, UserInfo } from '@memberjunction/core';
import { MANAGE_METADATA_OVERRIDES_AUTHORIZATION } from '@memberjunction/core-entities';
import { MetadataOverrideApplierService } from '@memberjunction/core-entities-server';
import { MetadataOverrideResolver } from '../resolvers/MetadataOverrideResolver.js';
import type { AppContext } from '../types.js';

const ADMIN_ROLE = 'R0000000-0000-0000-0000-000000000001';
const UI_ROLE = 'R0000000-0000-0000-0000-000000000002';

function makeProvider(): DatabaseProviderBase {
    const prov = {
        Authorizations: [] as AuthorizationInfo[],
        AuthorizationRoles: [new AuthorizationRoleInfo({ ID: 'AR1', AuthorizationID: 'AUTH-1', RoleID: ADMIN_ROLE, Type: 'Allow' })],
    } as Partial<IMetadataProvider> as DatabaseProviderBase;
    const auth = new AuthorizationInfo(
        { ID: 'AUTH-1', Name: MANAGE_METADATA_OVERRIDES_AUTHORIZATION, IsActive: true, ParentID: null },
        prov,
    );
    prov.Authorizations.push(auth);
    return prov;
}

function makeUser(roleId: string): UserInfo {
    return new UserInfo(undefined, {
        ID: 'U0000000-0000-0000-0000-000000000010',
        Name: 'User',
        Email: 'user@example.com',
        Type: 'User',
        UserRoles: [{ RoleID: roleId, UserID: 'U0000000-0000-0000-0000-000000000010', Role: roleId }],
    });
}

describe('MetadataOverrideResolver (Apply Now)', () => {
    beforeEach(() => {
        vi.restoreAllMocks();
    });

    it('rejects callers lacking Manage Metadata Overrides authorization without running the applier', async () => {
        const provider = makeProvider();
        const resolver = new MetadataOverrideResolver();
        vi.spyOn(resolver, 'GetUserFromPayload').mockReturnValue(makeUser(UI_ROLE));
        const applySpy = vi.spyOn(MetadataOverrideApplierService.Instance, 'ApplyPendingOverrides');

        const res = await resolver.ApplyMetadataOverrides({
            userPayload: { email: 'user@example.com', userRecord: null, sessionId: 's1' },
            providers: [{ provider, type: 'Read-Write' }],
        } as unknown as AppContext);

        expect(res.Success).toBe(false);
        expect(res.ErrorMessage).toMatch(/Manage Metadata Overrides/);
        expect(applySpy).not.toHaveBeenCalled();
    });

    it('runs MetadataOverrideApplierService for authorized callers and returns structured summary counts', async () => {
        const provider = makeProvider();
        const resolver = new MetadataOverrideResolver();
        vi.spyOn(resolver, 'GetUserFromPayload').mockReturnValue(makeUser(ADMIN_ROLE));
        const applySpy = vi.spyOn(MetadataOverrideApplierService.Instance, 'ApplyPendingOverrides').mockResolvedValue({
            Success: true,
            AppliedCount: 3,
            ActiveCount: 5,
            CoreChangedCount: 1,
            ConflictCount: 2,
            InvalidCount: 0,
            OrphanedCount: 1,
            DisabledCount: 1,
            NotifiedCount: 4,
            MutatedEntityNames: ['MJ: AI Agents', 'MJ: AI Prompts'],
            LogSummary: '[MetadataOverrides] Applied 3 active; 1 CoreChanged, 2 Conflict, 0 Invalid, 1 Orphaned require admin review',
            Errors: [],
        });

        const res = await resolver.ApplyMetadataOverrides({
            userPayload: { email: 'admin@example.com', userRecord: null, sessionId: 's2' },
            providers: [{ provider, type: 'Read-Write' }],
        } as unknown as AppContext);

        expect(res.Success).toBe(true);
        expect(res.AppliedCount).toBe(3);
        expect(res.ConflictCount).toBe(2);
        expect(res.MutatedEntityNames).toEqual(['MJ: AI Agents', 'MJ: AI Prompts']);
        expect(applySpy).toHaveBeenCalledTimes(1);
    });
});
