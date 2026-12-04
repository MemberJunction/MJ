import { describe, expect, it, vi } from 'vitest';
import { BaseEntity, EntityInfo, UserInfo, WellKnownUserSource } from '@memberjunction/core';
import {
    MJNotetakerSessionEntityServer,
    SERVER_MANAGED_NOTETAKER_SESSION_FIELDS,
    ValidateNotetakerSessionClientMutation,
} from '../custom/MJNotetakerSessionEntityServer.server';

function makeFieldStates(overrides?: Record<string, { value?: unknown; dirty?: boolean }>) {
    return SERVER_MANAGED_NOTETAKER_SESSION_FIELDS.map(name => ({
        Name: name,
        Value: overrides?.[name]?.value ?? null,
        Dirty: overrides?.[name]?.dirty ?? false,
    }));
}

describe('MJNotetakerSessionEntityServer disclosure & status forgery protection (B3)', () => {
    it('rejects client create attempting to forge DisclosureMethod or DisclosurePostedAt', () => {
        const methodRefusal = ValidateNotetakerSessionClientMutation({
            isSaved: false,
            isSystemUser: false,
            status: 'Preparing',
            statusDirty: true,
            serverManagedFieldStates: makeFieldStates({
                DisclosureMethod: { value: 'Posted To Meeting', dirty: true },
            }),
        });
        expect(methodRefusal).toContain('DisclosureMethod');

        const tsRefusal = ValidateNotetakerSessionClientMutation({
            isSaved: false,
            isSystemUser: false,
            status: 'Preparing',
            statusDirty: true,
            serverManagedFieldStates: makeFieldStates({
                DisclosurePostedAt: { value: new Date(), dirty: true },
            }),
        });
        expect(tsRefusal).toContain('DisclosurePostedAt');
    });

    it('rejects client create attempting to start a session directly in Recording status', () => {
        const refusal = ValidateNotetakerSessionClientMutation({
            isSaved: false,
            isSystemUser: false,
            status: 'Recording',
            statusDirty: true,
            serverManagedFieldStates: makeFieldStates(),
        });
        expect(refusal).toContain('Preparing');
    });

    it('rejects client update attempting to modify disclosure evidence or transition Status to Recording/Completed', () => {
        const disclosureRefusal = ValidateNotetakerSessionClientMutation({
            isSaved: true,
            isSystemUser: false,
            status: 'Preparing',
            statusDirty: false,
            serverManagedFieldStates: makeFieldStates({
                DisclosurePostedAt: { value: new Date(), dirty: true },
            }),
        });
        expect(disclosureRefusal).toContain('DisclosurePostedAt');

        const statusRefusal = ValidateNotetakerSessionClientMutation({
            isSaved: true,
            isSystemUser: false,
            status: 'Recording',
            statusDirty: true,
            serverManagedFieldStates: makeFieldStates(),
        });
        expect(statusRefusal).toContain('server-managed');
    });

    it('allows client create in Preparing with clean fields, client update to Cancelled or Scratchpad, and full System transitions', () => {
        expect(
            ValidateNotetakerSessionClientMutation({
                isSaved: false,
                isSystemUser: false,
                status: 'Preparing',
                statusDirty: true,
                serverManagedFieldStates: makeFieldStates(),
            })
        ).toBeNull();

        expect(
            ValidateNotetakerSessionClientMutation({
                isSaved: true,
                isSystemUser: false,
                status: 'Cancelled',
                statusDirty: true,
                serverManagedFieldStates: makeFieldStates(),
            })
        ).toBeNull();

        expect(
            ValidateNotetakerSessionClientMutation({
                isSaved: true,
                isSystemUser: true,
                status: 'Recording',
                statusDirty: true,
                serverManagedFieldStates: makeFieldStates({
                    DisclosureMethod: { value: 'Posted To Meeting', dirty: true },
                    DisclosurePostedAt: { value: new Date(), dirty: true },
                    StartedAt: { value: new Date(), dirty: true },
                }),
            })
        ).toBeNull();
    });

    it('returns the exact same ownership refusal whether TranscriptID is missing or owned by another user (no existence oracle)', async () => {
        const callerId = '11111111-1111-4111-8111-111111111111';
        const otherId = '22222222-2222-4222-8222-222222222222';
        const systemId = 'ECAFCCEC-6A37-EF11-86D4-000D3A4E707E';
        const caller = new UserInfo(undefined, { ID: callerId, Name: 'Caller', Email: 'c@test', Type: 'User', IsActive: true });
        const sys = new UserInfo(undefined, { ID: systemId, Name: 'System', Email: 's@test', Type: 'Owner', IsActive: true });

        vi.spyOn(BaseEntity.prototype, 'Save').mockResolvedValue(true);
        vi.spyOn(WellKnownUserSource.Instance, 'IsSystemUser').mockImplementation(u => u?.ID === systemId);
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(sys);

        const entityInfo = new EntityInfo({
            ID: 'e0000000-0000-0000-0000-000000000088',
            Name: 'MJ: Notetaker Sessions',
            BaseTable: 'NotetakerSession',
            BaseView: 'vwNotetakerSessions',
            SchemaName: '__mj',
            Fields: [
                { Name: 'ID', IsPrimaryKey: true, Type: 'uniqueidentifier', AllowUpdateAPI: false },
                { Name: 'Status', Type: 'nvarchar', AllowUpdateAPI: true },
                { Name: 'TranscriptID', Type: 'uniqueidentifier', AllowUpdateAPI: true },
                ...SERVER_MANAGED_NOTETAKER_SESSION_FIELDS.map(Name => ({ Name, Type: 'nvarchar', AllowUpdateAPI: false })),
            ],
        });

        const runSave = async (transcriptLoaded: boolean, ownerUserId: string | null) => {
            const fakeProvider = {
                ProviderType: 'Database',
                Entities: [entityInfo],
                Roles: [],
                GetEntityObject: vi.fn().mockResolvedValue({
                    OwnerUserID: ownerUserId,
                    Load: vi.fn().mockResolvedValue(transcriptLoaded),
                }),
            };
            const sess = new MJNotetakerSessionEntityServer(entityInfo);
            Object.defineProperty(sess, 'ProviderToUse', { get: () => fakeProvider, configurable: true });
            sess.ContextCurrentUser = caller;
            sess.Status = 'Preparing';
            sess.TranscriptID = '33333333-3333-4333-8333-333333333333';
            const ok = await sess.Save();
            return { ok, msg: sess.LatestResult?.Message };
        };

        try {
            const missing = await runSave(false, null);
            const foreign = await runSave(true, otherId);
            expect(missing.ok).toBe(false);
            expect(foreign.ok).toBe(false);
            expect(missing.msg).toBe(foreign.msg);
            expect(missing.msg).toContain('owned by the session owner');
        } finally {
            vi.restoreAllMocks();
        }
    });
});
