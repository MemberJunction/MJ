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

    it('F24: protects OwnerUserID, AudioRetentionPolicy, and VisibilityScope in SERVER_MANAGED_NOTETAKER_SESSION_FIELDS', () => {
        expect(SERVER_MANAGED_NOTETAKER_SESSION_FIELDS).toContain('OwnerUserID');
        expect(SERVER_MANAGED_NOTETAKER_SESSION_FIELDS).toContain('AudioRetentionPolicy');
        expect(SERVER_MANAGED_NOTETAKER_SESSION_FIELDS).toContain('VisibilityScope');

        for (const fieldName of ['OwnerUserID', 'AudioRetentionPolicy', 'VisibilityScope'] as const) {
            const updateRefusal = ValidateNotetakerSessionClientMutation({
                isSaved: true,
                isSystemUser: false,
                status: 'Preparing',
                statusDirty: false,
                serverManagedFieldStates: makeFieldStates({
                    [fieldName]: { value: 'changed', dirty: true },
                }),
            });
            expect(updateRefusal).toContain(fieldName);
        }
    });

    it('F24: enforces session guards regardless of provider ProviderType (not limited to Database)', async () => {
        const caller = new UserInfo(undefined, {
            ID: '11111111-1111-4111-8111-111111111111',
            Name: 'Caller',
            Email: 'c@test',
            Type: 'User',
            IsActive: true,
        });
        vi.spyOn(BaseEntity.prototype, 'Save').mockResolvedValue(true);
        vi.spyOn(WellKnownUserSource.Instance, 'IsSystemUser').mockReturnValue(false);

        const entityInfo = new EntityInfo({
            ID: 'e0000000-0000-0000-0000-000000000088',
            Name: 'MJ: Notetaker Sessions',
            BaseTable: 'NotetakerSession',
            BaseView: 'vwNotetakerSessions',
            SchemaName: '__mj',
            Fields: [
                { Name: 'ID', IsPrimaryKey: true, Type: 'uniqueidentifier', AllowUpdateAPI: false },
                { Name: 'Status', Type: 'nvarchar', AllowUpdateAPI: true },
                ...SERVER_MANAGED_NOTETAKER_SESSION_FIELDS.map(Name => ({ Name, Type: 'nvarchar', AllowUpdateAPI: true })),
            ],
        });

        try {
            const sess = new MJNotetakerSessionEntityServer(entityInfo);
            Object.defineProperty(sess, 'ProviderToUse', {
                get: () => ({ ProviderType: 'Network', Entities: [entityInfo], Roles: [] }),
                configurable: true,
            });
            sess.ContextCurrentUser = caller;
            sess.Status = 'Recording';
            const ok = await sess.Save();
            expect(ok).toBe(false);
            expect(sess.LatestResult?.Message).toContain('Preparing');
        } finally {
            vi.restoreAllMocks();
        }
    });

    it('F23: blocks direct client CRUD transition past Preparing even as System unless inside an authorized Notetaker Remote Operation', async () => {
        const { ServerOperationScopeManager } = await import('@memberjunction/core');
        const systemId = 'ECAFCCEC-6A37-EF11-86D4-000D3A4E707E';
        const sys = new UserInfo(undefined, { ID: systemId, Name: 'System', Email: 's@test', Type: 'Owner', IsActive: true });

        vi.spyOn(BaseEntity.prototype, 'Save').mockResolvedValue(true);
        vi.spyOn(WellKnownUserSource.Instance, 'IsSystemUser').mockImplementation(u => u?.ID === systemId);

        const entityInfo = new EntityInfo({
            ID: 'e0000000-0000-0000-0000-000000000088',
            Name: 'MJ: Notetaker Sessions',
            BaseTable: 'NotetakerSession',
            BaseView: 'vwNotetakerSessions',
            SchemaName: '__mj',
            Fields: [
                { Name: 'ID', IsPrimaryKey: true, Type: 'uniqueidentifier', AllowUpdateAPI: false },
                { Name: 'Status', Type: 'nvarchar', AllowUpdateAPI: true },
                ...SERVER_MANAGED_NOTETAKER_SESSION_FIELDS.map(Name => ({ Name, Type: 'nvarchar', AllowUpdateAPI: true })),
            ],
        });

        try {
            const makeSysSession = () => {
                const sess = new MJNotetakerSessionEntityServer(entityInfo);
                Object.defineProperty(sess, 'ProviderToUse', {
                    get: () => ({ ProviderType: 'Database', Entities: [entityInfo], Roles: [] }),
                    configurable: true,
                });
                sess.ContextCurrentUser = sys;
                sess.Status = 'Recording';
                return sess;
            };

            // Inside direct client CRUD boundary (e.g., raw GraphQL Create/Update mutation): REFUSED!
            const blockedInCrud = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(async () => {
                const sess = makeSysSession();
                const ok = await sess.Save();
                return { ok, msg: sess.LatestResult?.Message };
            });
            expect(blockedInCrud.ok).toBe(false);
            expect(blockedInCrud.msg).toContain('Remote Operations');

            // Inside Notetaker.StartSession Remote Operation authority frame: ALLOWED!
            const allowedInRemoteOp = await ServerOperationScopeManager.Instance.RunWithAuthority(
                {
                    operationKey: 'Notetaker.StartSession',
                    source: 'RemotableOperation',
                    allowedEntities: ['MJ: Notetaker Sessions'],
                    userId: '11111111-1111-4111-8111-111111111111',
                },
                async () => {
                    const sess = makeSysSession();
                    return await sess.Save();
                }
            );
            expect(allowedInRemoteOp).toBe(true);
        } finally {
            vi.restoreAllMocks();
        }
    });

    it('F24/F23: Validate() and TransactionGroupBase.SetEntityValuesFromVariables() block server-managed mutations without calling Save()', async () => {
        const { TransactionGroupBase, TransactionVariable } = await import('@memberjunction/core');
        const caller = new UserInfo(undefined, {
            ID: '11111111-1111-4111-8111-111111111111',
            Name: 'Caller',
            Email: 'c@test',
            Type: 'User',
            IsActive: true,
        });
        vi.spyOn(WellKnownUserSource.Instance, 'IsSystemUser').mockReturnValue(false);

        const entityInfo = new EntityInfo({
            ID: 'e0000000-0000-0000-0000-000000000088',
            Name: 'MJ: Notetaker Sessions',
            BaseTable: 'NotetakerSession',
            BaseView: 'vwNotetakerSessions',
            SchemaName: '__mj',
            Fields: [
                { Name: 'ID', IsPrimaryKey: true, Type: 'uniqueidentifier', AllowUpdateAPI: false, AllowsNull: false },
                { Name: 'Status', Type: 'nvarchar', AllowUpdateAPI: true, AllowsNull: false },
                ...SERVER_MANAGED_NOTETAKER_SESSION_FIELDS.map(Name => ({ Name, Type: 'nvarchar', AllowUpdateAPI: true, AllowsNull: true })),
            ],
        });

        class TestTransactionGroup extends TransactionGroupBase {
            protected override async HandleSubmit() {
                return [];
            }
            public ApplyVariables(entity: BaseEntity): number {
                return this.SetEntityValuesFromVariables(entity);
            }
        }

        try {
            const sess = new MJNotetakerSessionEntityServer(entityInfo);
            sess.ContextCurrentUser = caller;
            await sess.LoadFromData({
                ID: '55555555-5555-4555-8555-555555555555',
                Status: 'Preparing',
                OwnerUserID: caller.ID,
                AudioRetentionPolicy: 'Delete After Transcription',
                VisibilityScope: 'Private',
            });

            // Direct Validate() rejects protected field mutation
            sess.VisibilityScope = 'Workspace';
            const valResult = sess.Validate();
            expect(valResult.Success).toBe(false);
            expect(valResult.Errors.map(e => e.Message).join('; ')).toContain('VisibilityScope');

            // TransactionGroup Use variable trying to overwrite Status to 'Recording' MUST throw!
            const sessForTx = new MJNotetakerSessionEntityServer(entityInfo);
            sessForTx.ContextCurrentUser = caller;
            await sessForTx.LoadFromData({
                ID: '55555555-5555-4555-8555-555555555555',
                Status: 'Preparing',
                OwnerUserID: caller.ID,
                AudioRetentionPolicy: 'Delete After Transcription',
                VisibilityScope: 'Private',
            });
            const tg = new TestTransactionGroup();
            const defVar = new TransactionVariable('TargetStatus', sessForTx, 'Status', 'Define');
            defVar.ProcessedValue = 'Recording';
            const useVar = new TransactionVariable('TargetStatus', sessForTx, 'Status', 'Use');
            tg.AddVariable(defVar);
            tg.AddVariable(useVar);

            expect(() => tg.ApplyVariables(sessForTx)).toThrow(/server-managed/i);
        } finally {
            vi.restoreAllMocks();
        }
    });

    it('Phase 4: protects LiveAgentSessionID as a server-managed field against non-System client create and update', () => {
        expect(SERVER_MANAGED_NOTETAKER_SESSION_FIELDS).toContain('LiveAgentSessionID');

        const createRefusal = ValidateNotetakerSessionClientMutation({
            isSaved: false,
            isSystemUser: false,
            status: 'Preparing',
            statusDirty: true,
            serverManagedFieldStates: makeFieldStates({
                LiveAgentSessionID: { value: '44444444-4444-4444-8444-444444444444', dirty: true },
            }),
        });
        expect(createRefusal).toContain('LiveAgentSessionID');

        const updateRefusal = ValidateNotetakerSessionClientMutation({
            isSaved: true,
            isSystemUser: false,
            status: 'Preparing',
            statusDirty: false,
            serverManagedFieldStates: makeFieldStates({
                LiveAgentSessionID: { value: '44444444-4444-4444-8444-444444444444', dirty: true },
            }),
        });
        expect(updateRefusal).toContain('LiveAgentSessionID');

        const systemAllowed = ValidateNotetakerSessionClientMutation({
            isSaved: true,
            isSystemUser: true,
            status: 'Recording',
            statusDirty: false,
            serverManagedFieldStates: makeFieldStates({
                LiveAgentSessionID: { value: '44444444-4444-4444-8444-444444444444', dirty: true },
            }),
        });
        expect(systemAllowed).toBeNull();
    });
});
