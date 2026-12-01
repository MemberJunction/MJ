import { describe, expect, it, vi } from 'vitest';
import { BaseEntity, LocalCacheManager } from '@memberjunction/core';
import type { IMetadataProvider, PermissionAction, UserInfo } from '@memberjunction/core';
import {
    EvaluateGraphLinkWriteAccess,
    GRAPH_LINK_ACCESS_DENIED_MESSAGE,
    IsGraphLinkAdminUser,
    MAX_GRAPH_LINK_RECORD_ID_LENGTH,
    ValidateGraphLinkInvariants,
} from '../custom/MJGraphLinkEntityServer.server';
import {
    GRAPH_PERMISSION_DEPENDENT_ENTITIES,
    MJGraphPermissionEntityServer,
} from '../custom/MJGraphPermissionEntityServer.server';

const GRAPH_A = '11111111-1111-4000-8000-000000000001';
const GRAPH_B = '11111111-1111-4000-8000-000000000002';
const ENTITY_ID = '22222222-2222-4000-8000-000000000001';

function makeUser(opts: { id?: string; type?: string; isActive?: boolean; roles?: string[] } = {}): UserInfo {
    return {
        ID: opts.id ?? '33333333-3333-4000-8000-000000000001',
        Name: 'Test User',
        Email: 'test@example.com',
        Type: opts.type ?? 'User',
        IsActive: opts.isActive ?? true,
        UserRoles: (opts.roles ?? ['UI']).map((r, i) => ({ RoleID: `R${i}`, Role: r })),
    } as unknown as UserInfo;
}

describe('MJGraphLinkEntityServer invariants & access gate (D70, Finding 265)', () => {
    it('validates RecordID non-empty & <= 700 chars, valid EntityID, and JSON Metadata', () => {
        const provider = {
            EntityByID: (id: string) => (id === ENTITY_ID ? { ID: ENTITY_ID, Name: 'Users' } : undefined),
        } as unknown as IMetadataProvider;

        expect(
            ValidateGraphLinkInvariants(
                { GraphID: GRAPH_A, EntityID: ENTITY_ID, RecordID: 'R1', Metadata: '{"source":"test"}' },
                provider,
            ),
        ).toEqual([]);

        const blankErr = ValidateGraphLinkInvariants(
            { GraphID: GRAPH_A, EntityID: ENTITY_ID, RecordID: '   ', Metadata: null },
            provider,
        );
        expect(blankErr).toHaveLength(1);
        expect(blankErr[0].Source).toBe('RecordID');

        const longErr = ValidateGraphLinkInvariants(
            {
                GraphID: GRAPH_A,
                EntityID: ENTITY_ID,
                RecordID: 'x'.repeat(MAX_GRAPH_LINK_RECORD_ID_LENGTH + 1),
                Metadata: null,
            },
            provider,
        );
        expect(longErr).toHaveLength(1);
        expect(longErr[0].Source).toBe('RecordID');

        const exact700 = ValidateGraphLinkInvariants(
            {
                GraphID: GRAPH_A,
                EntityID: ENTITY_ID,
                RecordID: 'x'.repeat(MAX_GRAPH_LINK_RECORD_ID_LENGTH),
                Metadata: null,
            },
            provider,
        );
        expect(exact700).toEqual([]);

        const badEntity = ValidateGraphLinkInvariants(
            { GraphID: GRAPH_A, EntityID: '99999999-9999-4000-8000-000000000009', RecordID: 'R1', Metadata: null },
            provider,
        );
        expect(badEntity.some((e) => e.Source === 'EntityID')).toBe(true);

        const badJson = ValidateGraphLinkInvariants(
            { GraphID: GRAPH_A, EntityID: ENTITY_ID, RecordID: 'R1', Metadata: '{not-json' },
            provider,
        );
        expect(badJson.some((e) => e.Source === 'Metadata')).toBe(true);
    });

    it('allows Owner and Administrator users without consulting GraphPermissionProvider', async () => {
        const checker = vi.fn(async () => false);
        expect(IsGraphLinkAdminUser(makeUser({ type: 'Owner' }))).toBe(true);
        expect(IsGraphLinkAdminUser(makeUser({ roles: ['UI', 'Administrator'] }))).toBe(true);
        expect(IsGraphLinkAdminUser(makeUser({ roles: ['UI'] }))).toBe(false);

        const ownerRes = await EvaluateGraphLinkWriteAccess(makeUser({ type: 'Owner' }), [GRAPH_A], undefined, checker);
        expect(ownerRes.Allowed).toBe(true);
        expect(checker).not.toHaveBeenCalled();

        const adminRes = await EvaluateGraphLinkWriteAccess(
            makeUser({ roles: ['System Administrator'] }),
            [GRAPH_A],
            undefined,
            checker,
        );
        expect(adminRes.Allowed).toBe(true);
        expect(checker).not.toHaveBeenCalled();
    });

    it('refuses inactive users, missing users, and users lacking Execute (Use/Approve) rights with neutral message', async () => {
        const checker = vi.fn(async (_u: UserInfo, _g: string, _a: PermissionAction) => false);

        const noUser = await EvaluateGraphLinkWriteAccess(null, [GRAPH_A], undefined, checker);
        expect(noUser).toEqual({ Allowed: false, Reason: GRAPH_LINK_ACCESS_DENIED_MESSAGE });

        const inactive = await EvaluateGraphLinkWriteAccess(makeUser({ isActive: false }), [GRAPH_A], undefined, checker);
        expect(inactive).toEqual({ Allowed: false, Reason: GRAPH_LINK_ACCESS_DENIED_MESSAGE });

        const denied = await EvaluateGraphLinkWriteAccess(makeUser({ roles: ['UI'] }), [GRAPH_A], undefined, checker);
        expect(denied).toEqual({ Allowed: false, Reason: GRAPH_LINK_ACCESS_DENIED_MESSAGE });
        expect(checker).toHaveBeenCalledWith(expect.anything(), GRAPH_A, 'Execute', undefined);
    });

    it('checks BOTH old and new GraphID when reparenting a link, denying if caller lacks rights on either', async () => {
        const checker = vi.fn(async (_u: UserInfo, graphId: string) => graphId === GRAPH_A);

        const allowedSame = await EvaluateGraphLinkWriteAccess(
            makeUser({ roles: ['UI'] }),
            [GRAPH_A, GRAPH_A.toUpperCase()],
            undefined,
            checker,
        );
        expect(allowedSame.Allowed).toBe(true);
        expect(checker).toHaveBeenCalledTimes(1);

        checker.mockClear();
        const deniedReparent = await EvaluateGraphLinkWriteAccess(
            makeUser({ roles: ['UI'] }),
            [GRAPH_A, GRAPH_B],
            undefined,
            checker,
        );
        expect(deniedReparent).toEqual({ Allowed: false, Reason: GRAPH_LINK_ACCESS_DENIED_MESSAGE });
        expect(checker).toHaveBeenCalledTimes(2);
    });
});

describe('MJGraphPermissionEntityServer cache invalidation (D4 / D70)', () => {
    it('invalidates dependent graph RLS entity caches after Save and Delete', async () => {
        const saveSpy = vi.spyOn(BaseEntity.prototype, 'Save').mockResolvedValue(true);
        const delSpy = vi.spyOn(BaseEntity.prototype, 'Delete').mockResolvedValue(true);
        const invSpy = vi.spyOn(LocalCacheManager.Instance, 'InvalidateEntityCaches').mockResolvedValue(undefined);
        try {
            const inst = Object.create(MJGraphPermissionEntityServer.prototype) as MJGraphPermissionEntityServer;
            expect(await inst.Save()).toBe(true);
            for (const name of GRAPH_PERMISSION_DEPENDENT_ENTITIES) {
                expect(invSpy).toHaveBeenCalledWith(name, undefined);
            }
            invSpy.mockClear();
            expect(await inst.Delete()).toBe(true);
            for (const name of GRAPH_PERMISSION_DEPENDENT_ENTITIES) {
                expect(invSpy).toHaveBeenCalledWith(name, undefined);
            }
        } finally {
            saveSpy.mockRestore();
            delSpy.mockRestore();
            invSpy.mockRestore();
        }
    });
});
