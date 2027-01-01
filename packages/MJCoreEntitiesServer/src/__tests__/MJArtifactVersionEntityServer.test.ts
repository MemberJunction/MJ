import { createHash } from 'crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    BaseEntity,
    ClearAllDataHooks,
    CompositeKey,
    DatabaseProviderBase,
    EntityInfo,
    ExecuteSQLOptions,
    GetServerSecurityPredicates,
    IMetadataProvider,
    InMemoryLocalStorageProvider,
    IRunViewProvider,
    LocalCacheManager,
    Metadata,
    ProviderBase,
    ProviderConfigDataBase,
    RoleInfo,
    RunViewParams,
    RunViewResult,
    TransactionGroupBase,
    TransactionItem,
    type TransactionResult,
    UserInfo,
    WellKnownUserSource
} from '@memberjunction/core';
import { ArtifactPermissionEngine, SpreadsheetEngine } from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';
import { GetGlobalObjectStore, MJEventType, MJGlobal, UUIDsEqual } from '@memberjunction/global';
import {
    ARTIFACT_VERSION_SAVED_EVENT_CODE,
    ArtifactVersionPostRunViewHook,
    ArtifactVersionPreRunViewHook,
    ArtifactVersionSavedEventPayload,
    CalculateContentSizeBytes,
    EnsureArtifactVersionReadHookRegistered,
    MarkTrustedCompactionVersionSave,
    MarkTrustedServerRestoreSave,
    MJArtifactVersionEntityServer
} from '../custom/MJArtifactVersionEntityServer.server';
import { RegisterWorkingStateContentDeserializer } from '../custom/ArtifactSecurityHookHelpers';

function makeUser(id: string, email: string): UserInfo {
    return new UserInfo(null, {
        ID: id,
        Name: email,
        Email: email,
        IsActive: true,
        Type: 'User',
        UserRoles: []
    });
}

describe('CalculateContentSizeBytes', () => {
    it('returns 0 for empty string', () => {
        expect(CalculateContentSizeBytes('')).toBe(0);
    });

    it('returns character count for ASCII-only content', () => {
        expect(CalculateContentSizeBytes('hello')).toBe(5);
        expect(CalculateContentSizeBytes('{"a":1}')).toBe(7);
    });

    it('returns UTF-8 byte count (not character count) for multi-byte content', () => {
        expect(CalculateContentSizeBytes('héllo')).toBe(6);
        expect('héllo'.length).toBe(5);
    });

    it('handles 4-byte UTF-8 sequences (emoji)', () => {
        expect(CalculateContentSizeBytes('🎉')).toBe(4);
    });

    it('matches byte length of a stringified JSON payload', () => {
        const snapshot = { title: 'Q1 Revenue', rows: [{ id: 1, value: 100 }] };
        const json = JSON.stringify(snapshot);
        expect(CalculateContentSizeBytes(json)).toBe(Buffer.byteLength(json, 'utf8'));
    });
});

describe('MJArtifactVersionEntityServer permission enforcement (Blocker 2)', () => {
    const systemUser = makeUser('00000000-0000-4000-8000-000000000001', 'sys.user@yourdomain.com');
    const readerUser = makeUser('11111111-1111-4111-8111-111111111111', 'reader@example.com');
    const editorUser = makeUser('22222222-2222-4222-8222-222222222222', 'editor@example.com');
    const ownerUser = makeUser('33333333-3333-4333-8333-333333333333', 'owner@example.com');
    const artifactId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const fakeProvider = { Entities: [] } as unknown as IMetadataProvider;

    beforeEach(() => {
        vi.restoreAllMocks();
        vi.spyOn(UserCache.Instance, 'GetSystemUser').mockReturnValue(systemUser);
        Object.defineProperty(readerUser, 'OwningProvider', { value: fakeProvider, configurable: true });
        Object.defineProperty(editorUser, 'OwningProvider', { value: fakeProvider, configurable: true });
        Object.defineProperty(ownerUser, 'OwningProvider', { value: fakeProvider, configurable: true });

        vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolvePermissions').mockImplementation(
            async (_p, targetArtifactId, user) => {
                const isOwner = user.ID === ownerUser.ID;
                const isEditor = isOwner || user.ID === editorUser.ID;
                const isReader = isEditor || user.ID === readerUser.ID;
                return {
                    ArtifactID: targetArtifactId,
                    CanRead: isReader,
                    CanEdit: isEditor,
                    CanDelete: isOwner,
                    CanShare: isOwner,
                    Source: isReader ? 'ArtifactPermission' : 'Denied',
                    Reason: isReader ? 'Allowed' : 'Denied'
                };
            }
        );
    });

    it('rejects Save() for read-only users and allows Save() for editors and systemUser', async () => {
        const superSaveSpy = vi
            .spyOn(Object.getPrototypeOf(MJArtifactVersionEntityServer.prototype), 'Save')
            .mockResolvedValue(true);

        const entity = Object.create(MJArtifactVersionEntityServer.prototype) as MJArtifactVersionEntityServer;
        const history = [] as MJArtifactVersionEntityServer['ResultHistory'];
        Object.defineProperty(entity, 'ResultHistory', { value: history, writable: true });
        Object.defineProperty(entity, 'IsSaved', { value: false, writable: true });
        Object.defineProperty(entity, 'ArtifactID', { value: artifactId, writable: true });
        Object.defineProperty(entity, 'Content', { value: '', writable: true });
        Object.defineProperty(entity, 'ProviderToUse', { value: fakeProvider, configurable: true });
        Object.defineProperty(entity, 'GetFieldByName', {
            value: () => ({ Dirty: false }),
            configurable: true
        });

        Object.defineProperty(entity, 'ContextCurrentUser', { value: readerUser, writable: true });
        expect(await entity.Save()).toBe(false);
        expect(history[0]?.Message).toContain('does not hold Edit permission');
        expect(superSaveSpy).not.toHaveBeenCalled();

        Object.defineProperty(entity, 'ContextCurrentUser', { value: editorUser, writable: true });
        expect(await entity.Save()).toBe(true);
        expect(superSaveSpy).toHaveBeenCalledTimes(1);

        Object.defineProperty(entity, 'ContextCurrentUser', { value: systemUser, writable: true });
        expect(await entity.Save()).toBe(true);
        expect(superSaveSpy).toHaveBeenCalledTimes(2);
    });

    it('rejects Delete() for editors without CanDelete and allows Delete() for owner', async () => {
        const superDeleteSpy = vi
            .spyOn(Object.getPrototypeOf(MJArtifactVersionEntityServer.prototype), 'Delete')
            .mockResolvedValue(true);

        const entity = Object.create(MJArtifactVersionEntityServer.prototype) as MJArtifactVersionEntityServer;
        const history = [] as MJArtifactVersionEntityServer['ResultHistory'];
        Object.defineProperty(entity, 'ResultHistory', { value: history, writable: true });
        Object.defineProperty(entity, 'ArtifactID', { value: artifactId, writable: true });
        Object.defineProperty(entity, 'ProviderToUse', { value: fakeProvider, configurable: true });

        Object.defineProperty(entity, 'ContextCurrentUser', { value: editorUser, writable: true });
        expect(await entity.Delete()).toBe(false);
        expect(history[0]?.Message).toContain('does not hold Delete permission');
        expect(superDeleteSpy).not.toHaveBeenCalled();

        Object.defineProperty(entity, 'ContextCurrentUser', { value: ownerUser, writable: true });
        expect(await entity.Delete()).toBe(true);
        expect(superDeleteSpy).toHaveBeenCalledTimes(1);
    });

    it('rejects InnerLoad() when caller lacks CanRead on ArtifactID and resets record via NewRecord()', async () => {
        vi.spyOn(Object.getPrototypeOf(MJArtifactVersionEntityServer.prototype), 'InnerLoad').mockResolvedValue(true);

        const outsider = makeUser('99999999-9999-4999-8999-999999999999', 'outsider@example.com');
        Object.defineProperty(outsider, 'OwningProvider', { value: fakeProvider, configurable: true });

        const entity = Object.create(MJArtifactVersionEntityServer.prototype) as MJArtifactVersionEntityServer;
        const newRecordSpy = vi.fn();
        Object.defineProperty(entity, 'NewRecord', { value: newRecordSpy, configurable: true });
        Object.defineProperty(entity, 'ArtifactID', { value: artifactId, writable: true });
        Object.defineProperty(entity, 'ProviderToUse', { value: fakeProvider, configurable: true });
        Object.defineProperty(entity, 'ContextCurrentUser', { value: outsider, writable: true });

        const key = new CompositeKey([{ FieldName: 'ID', Value: 'ver-1' }]);
        expect(await entity.InnerLoad(key)).toBe(false);
        expect(newRecordSpy).toHaveBeenCalledTimes(1);

        // Generated MJArtifactVersionEntity.Load(ID) must also route through InnerLoad and deny!
        expect(await entity.Load('ver-1')).toBe(false);
        expect(newRecordSpy).toHaveBeenCalledTimes(2);
    });
});

describe('ArtifactVersionPreRunViewHook & ArtifactVersionPostRunViewHook narrow Fields & collection sharing (B3)', () => {
    const systemUser = makeUser('00000000-0000-4000-8000-000000000001', 'sys.user@yourdomain.com');
    const readerUser = makeUser('11111111-1111-4111-8111-111111111111', 'reader@example.com');
    const outsiderUser = makeUser('99999999-9999-4999-8999-999999999999', 'outsider@example.com');
    const allowedArtifactId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const deniedArtifactId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const allowedVersionId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
    const deniedVersionId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

    beforeEach(() => {
        vi.restoreAllMocks();
        vi.spyOn(UserCache.Instance, 'GetSystemUser').mockReturnValue(systemUser);
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(systemUser);
    });

    it('augments narrow Fields in PreRunView, filters unauthorized rows in PostRunView, and strips synthetic ArtifactID', async () => {
        const fakeDbProvider = { ProviderType: 'Database', Entities: [] } as unknown as IMetadataProvider;
        Object.defineProperty(readerUser, 'OwningProvider', { value: fakeDbProvider, configurable: true });

        vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolvePermissionsBatch').mockImplementation(
            async (_p, targetArtifactIds) =>
                new Map(
                    targetArtifactIds.map((targetArtifactId) => [
                        targetArtifactId,
                        {
                            ArtifactID: targetArtifactId,
                            CanRead: targetArtifactId === allowedArtifactId,
                            CanEdit: false,
                            CanDelete: false,
                            CanShare: false,
                            Source: targetArtifactId === allowedArtifactId ? 'ArtifactPermission' : 'Denied',
                            Reason: targetArtifactId === allowedArtifactId ? 'Allowed' : 'Denied'
                        }
                    ])
                )
        );

        const origFields = ['ID', 'VersionNumber'];
        const callerParams: RunViewParams = {
            EntityName: 'MJ: Artifact Versions',
            Fields: origFields,
            ResultType: 'simple'
        };
        const hookedParams = await ArtifactVersionPreRunViewHook(callerParams, readerUser);
        expect(hookedParams).not.toBe(callerParams);
        expect(callerParams.Fields).toEqual(['ID', 'VersionNumber']);
        expect(hookedParams.Fields).toEqual(['ID', 'VersionNumber', 'ArtifactID']);
        expect(origFields).toEqual(['ID', 'VersionNumber']);

        const projectedResults: RunViewResult = {
            Success: true,
            Results: [
                { ID: allowedVersionId, VersionNumber: 3, ArtifactID: allowedArtifactId },
                { ID: deniedVersionId, VersionNumber: 1, ArtifactID: deniedArtifactId }
            ],
            RowCount: 2,
            TotalRowCount: 2,
            ExecutionTime: 1,
            ErrorMessage: ''
        };

        const filtered = await ArtifactVersionPostRunViewHook(hookedParams, projectedResults, readerUser);
        expect(filtered.Results).toEqual([{ ID: allowedVersionId, VersionNumber: 3 }]);
        expect(Object.prototype.hasOwnProperty.call(filtered.Results[0], 'ArtifactID')).toBe(false);
        expect(filtered.RowCount).toBe(1);
        expect(filtered.TotalRowCount).toBe(1);
    });

    it('classifies narrow VersionNumber-only projections from single-artifact ExtraFilter without dropping readable rows', async () => {
        const fakeDbProvider = { ProviderType: 'Database', Entities: [] } as unknown as IMetadataProvider;
        Object.defineProperty(readerUser, 'OwningProvider', { value: fakeDbProvider, configurable: true });
        Object.defineProperty(outsiderUser, 'OwningProvider', { value: fakeDbProvider, configurable: true });

        vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolvePermissionsBatch').mockImplementation(
            async (_p, targetArtifactIds, user) =>
                new Map(
                    targetArtifactIds.map((targetArtifactId) => [
                        targetArtifactId,
                        {
                            ArtifactID: targetArtifactId,
                            CanRead: targetArtifactId === allowedArtifactId && user?.ID === readerUser.ID,
                            CanEdit: false,
                            CanDelete: false,
                            CanShare: false,
                            Source: user?.ID === readerUser.ID ? 'ArtifactPermission' : 'Denied',
                            Reason: user?.ID === readerUser.ID ? 'Allowed' : 'Denied'
                        }
                    ])
                )
        );

        const maxVerParams: RunViewParams = {
            EntityName: 'MJ: Artifact Versions',
            ExtraFilter: `ArtifactID='${allowedArtifactId}'`,
            Fields: ['VersionNumber'],
            ResultType: 'simple'
        };
        const rawResults: RunViewResult = {
            Success: true,
            Results: [{ VersionNumber: 1 }, { VersionNumber: 2 }],
            RowCount: 2,
            TotalRowCount: 2,
            ExecutionTime: 1,
            ErrorMessage: ''
        };

        const allowed = await ArtifactVersionPostRunViewHook(maxVerParams, rawResults, readerUser);
        expect(allowed.Results).toEqual([{ VersionNumber: 1 }, { VersionNumber: 2 }]);

        const denied = await ArtifactVersionPostRunViewHook(maxVerParams, rawResults, outsiderUser);
        expect(denied.Results).toEqual([]);
        expect(denied.RowCount).toBe(0);
    });

    it('hydrates ArtifactID by version ID when PostRunView receives narrow ID-only rows without PreRunView', async () => {
        const runViewFn = vi.fn(async (params: RunViewParams, user?: UserInfo): Promise<RunViewResult> => {
            expect(user?.ID).toBe(systemUser.ID);
            expect(params.EntityName).toBe('MJ: Artifact Versions');
            return {
                Success: true,
                Results: [
                    { ID: allowedVersionId, ArtifactID: allowedArtifactId },
                    { ID: deniedVersionId, ArtifactID: deniedArtifactId }
                ],
                RowCount: 2,
                TotalRowCount: 2,
                ExecutionTime: 1,
                ErrorMessage: ''
            };
        });

        const fakeDbProvider = {
            ProviderType: 'Database',
            Entities: [],
            RunView: runViewFn
        } as unknown as IMetadataProvider & IRunViewProvider;
        Object.defineProperty(readerUser, 'OwningProvider', { value: fakeDbProvider, configurable: true });

        vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolvePermissionsBatch').mockImplementation(
            async (_p, targetArtifactIds) =>
                new Map(
                    targetArtifactIds.map((targetArtifactId) => [
                        targetArtifactId,
                        {
                            ArtifactID: targetArtifactId,
                            CanRead: targetArtifactId === allowedArtifactId,
                            CanEdit: false,
                            CanDelete: false,
                            CanShare: false,
                            Source: targetArtifactId === allowedArtifactId ? 'ArtifactPermission' : 'Denied',
                            Reason: targetArtifactId === allowedArtifactId ? 'Allowed' : 'Denied'
                        }
                    ])
                )
        );

        const narrowParams: RunViewParams = {
            EntityName: 'MJ: Artifact Versions',
            ExtraFilter: 'VersionNumber >= 1',
            Fields: ['ID'],
            ResultType: 'simple'
        };
        const narrowResults: RunViewResult = {
            Success: true,
            Results: [{ ID: allowedVersionId }, { ID: deniedVersionId }],
            RowCount: 2,
            TotalRowCount: 2,
            ExecutionTime: 1,
            ErrorMessage: ''
        };

        const filtered = await ArtifactVersionPostRunViewHook(narrowParams, narrowResults, readerUser);
        expect(runViewFn).toHaveBeenCalledTimes(1);
        expect(filtered.Results).toEqual([{ ID: allowedVersionId }]);
    });

    it('resolves collection-shared CanRead & CanEdit without recursing through ArtifactVersionPostRunViewHook', async () => {
        const collectionGrantee = makeUser('44444444-4444-4444-8444-444444444444', 'col@example.com');
        const ownerId = '33333333-3333-4333-8333-333333333333';
        const collectionId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';

        const mockProvider = {
            ProviderType: 'Database',
            Entities: [],
            RunView: vi.fn(async (rawParams: RunViewParams, actor?: UserInfo): Promise<RunViewResult> => {
                const hooked = await ArtifactVersionPreRunViewHook(rawParams, actor);
                let res: RunViewResult;
                if (hooked.EntityName === 'MJ: Artifacts') {
                    res = {
                        Success: true,
                        Results: [
                            {
                                ID: allowedArtifactId,
                                UserID: ownerId,
                                DelegateEntityID: null,
                                DelegateRecordID: null
                            }
                        ],
                        RowCount: 1,
                        TotalRowCount: 1,
                        ExecutionTime: 1,
                        ErrorMessage: ''
                    };
                } else if (hooked.EntityName === 'MJ: Artifact Permissions') {
                    res = {
                        Success: true,
                        Results: [],
                        RowCount: 0,
                        TotalRowCount: 0,
                        ExecutionTime: 1,
                        ErrorMessage: ''
                    };
                } else if (hooked.EntityName === 'MJ: Artifact Versions') {
                    const row: Record<string, unknown> = { ID: allowedVersionId };
                    if (hooked.Fields?.includes('ArtifactID')) {
                        row['ArtifactID'] = allowedArtifactId;
                    }
                    res = {
                        Success: true,
                        Results: [row],
                        RowCount: 1,
                        TotalRowCount: 1,
                        ExecutionTime: 1,
                        ErrorMessage: ''
                    };
                } else if (hooked.EntityName === 'MJ: Collection Artifacts') {
                    res = {
                        Success: true,
                        Results: [{ CollectionID: collectionId }],
                        RowCount: 1,
                        TotalRowCount: 1,
                        ExecutionTime: 1,
                        ErrorMessage: ''
                    };
                } else if (hooked.EntityName === 'MJ: Collection Permissions') {
                    res = {
                        Success: true,
                        Results: [{ CanRead: true, CanEdit: true, CanDelete: false, CanShare: false }],
                        RowCount: 1,
                        TotalRowCount: 1,
                        ExecutionTime: 1,
                        ErrorMessage: ''
                    };
                } else {
                    res = {
                        Success: true,
                        Results: [],
                        RowCount: 0,
                        TotalRowCount: 0,
                        ExecutionTime: 1,
                        ErrorMessage: ''
                    };
                }
                return ArtifactVersionPostRunViewHook(hooked, res, actor);
            })
        } as unknown as IMetadataProvider & IRunViewProvider;

        Object.defineProperty(collectionGrantee, 'OwningProvider', {
            value: mockProvider,
            configurable: true
        });

        const perms = await ArtifactPermissionEngine.Instance.ResolvePermissions(
            mockProvider,
            allowedArtifactId,
            collectionGrantee
        );
        expect(perms.CanRead).toBe(true);
        expect(perms.CanEdit).toBe(true);
        expect(perms.Source).toBe('CollectionPermission');

        // Also verify collectionGrantee can run a narrow `Fields: ['ID']` query on MJ: Artifact Versions directly
        const narrowRes = await mockProvider.RunView(
            {
                EntityName: 'MJ: Artifact Versions',
                ExtraFilter: `ArtifactID='${allowedArtifactId}'`,
                Fields: ['ID'],
                ResultType: 'simple'
            },
            collectionGrantee
        );
        expect(narrowRes.Results).toEqual([{ ID: allowedVersionId }]);
    });
});

interface MockVersionRow {
    ID: string;
    ArtifactID: string;
    VersionNumber: number;
    Content: string;
    __mj_UpdatedAt: string;
}

const CACHE_ROLE_ID = '77777777-7777-4777-8777-777777777777';
const VERSION_ENTITY_ID = '55555555-5555-4555-8555-555555555555';
const ARTIFACT_ENTITY_ID = '55555555-5555-4555-8555-555555555556';
const ARTIFACT_PERM_ENTITY_ID = '55555555-5555-4555-8555-555555555557';
const COLLECTION_ART_ENTITY_ID = '55555555-5555-4555-8555-555555555558';
const COLLECTION_PERM_ENTITY_ID = '55555555-5555-4555-8555-555555555559';

function buildSupportEntityInfo(
    id: string,
    name: string,
    baseTable: string,
    baseView: string,
    extraFieldNames: string[]
): EntityInfo {
    return new EntityInfo({
        ID: id,
        Name: name,
        SchemaName: '__mj',
        BaseTable: baseTable,
        BaseView: baseView,
        AllowCaching: false,
        IncludeInAPI: true,
        Status: 'Active',
        EntityFields: [
            {
                ID: `${id}-f-id`,
                EntityID: id,
                Name: 'ID',
                CodeName: 'ID',
                Type: 'uniqueidentifier',
                IsPrimaryKey: true,
                Sequence: 1,
                Status: 'Active'
            },
            ...extraFieldNames.map((fieldName, idx) => ({
                ID: `${id}-f-${idx + 2}`,
                EntityID: id,
                Name: fieldName,
                CodeName: fieldName,
                Type: 'nvarchar',
                Sequence: idx + 2,
                Status: 'Active'
            }))
        ],
        EntityPermissions: [
            {
                ID: `${id}-p-dev`,
                EntityID: id,
                RoleID: CACHE_ROLE_ID,
                CanRead: true,
                CanCreate: true,
                CanUpdate: true,
                CanDelete: true
            }
        ]
    });
}

class TestServerVersionProvider extends DatabaseProviderBase {
    public internalRunViewCalls: Array<{
        EntityName?: string;
        Fields?: string[];
        ExtraFilter?: RunViewParams['ExtraFilter'];
        ServerSecurityPredicates?: string[];
    }> = [];
    private readonly _entities: EntityInfo[];
    private readonly _roles: RoleInfo[];
    private readonly _handler: (params: RunViewParams, contextUser?: UserInfo) => Promise<RunViewResult>;

    public constructor(
        handler: (params: RunViewParams, contextUser?: UserInfo) => Promise<RunViewResult>
    ) {
        super();
        this._handler = handler;
        this._roles = [new RoleInfo({ ID: CACHE_ROLE_ID, Name: 'Developer' })];
        this._entities = [
            new EntityInfo({
                ID: VERSION_ENTITY_ID,
                Name: 'MJ: Artifact Versions',
                SchemaName: '__mj',
                BaseTable: 'ArtifactVersion',
                BaseView: 'vwArtifactVersions',
                AllowCaching: true,
                TrustServerCacheCompletely: true,
                IncludeInAPI: true,
                Status: 'Active',
                EntityFields: [
                    {
                        ID: 'f-id',
                        EntityID: VERSION_ENTITY_ID,
                        Name: 'ID',
                        CodeName: 'ID',
                        Type: 'uniqueidentifier',
                        IsPrimaryKey: true,
                        Sequence: 1,
                        Status: 'Active'
                    },
                    {
                        ID: 'f-art',
                        EntityID: VERSION_ENTITY_ID,
                        Name: 'ArtifactID',
                        CodeName: 'ArtifactID',
                        Type: 'uniqueidentifier',
                        Sequence: 2,
                        Status: 'Active'
                    },
                    {
                        ID: 'f-ver',
                        EntityID: VERSION_ENTITY_ID,
                        Name: 'VersionNumber',
                        CodeName: 'VersionNumber',
                        Type: 'int',
                        Sequence: 3,
                        Status: 'Active'
                    },
                    {
                        ID: 'f-content',
                        EntityID: VERSION_ENTITY_ID,
                        Name: 'Content',
                        CodeName: 'Content',
                        Type: 'nvarchar',
                        Sequence: 4,
                        Status: 'Active'
                    },
                    {
                        ID: 'f-upd',
                        EntityID: VERSION_ENTITY_ID,
                        Name: '__mj_UpdatedAt',
                        CodeName: '__mj_UpdatedAt',
                        Type: 'datetimeoffset',
                        Sequence: 5,
                        Status: 'Active'
                    }
                ],
                EntityPermissions: [
                    {
                        ID: 'p-dev',
                        EntityID: VERSION_ENTITY_ID,
                        RoleID: CACHE_ROLE_ID,
                        CanRead: true,
                        CanCreate: true,
                        CanUpdate: true,
                        CanDelete: true
                    }
                ]
            }),
            buildSupportEntityInfo(ARTIFACT_ENTITY_ID, 'MJ: Artifacts', 'Artifact', 'vwArtifacts', [
                'UserID',
                'DelegateEntityID',
                'DelegateRecordID'
            ]),
            buildSupportEntityInfo(
                ARTIFACT_PERM_ENTITY_ID,
                'MJ: Artifact Permissions',
                'ArtifactPermission',
                'vwArtifactPermissions',
                ['ArtifactID', 'UserID', 'CanRead', 'CanEdit', 'CanDelete', 'CanShare']
            ),
            buildSupportEntityInfo(
                COLLECTION_ART_ENTITY_ID,
                'MJ: Collection Artifacts',
                'CollectionArtifact',
                'vwCollectionArtifacts',
                ['CollectionID', 'ArtifactVersionID']
            ),
            buildSupportEntityInfo(
                COLLECTION_PERM_ENTITY_ID,
                'MJ: Collection Permissions',
                'CollectionPermission',
                'vwCollectionPermissions',
                ['CollectionID', 'UserID', 'CanRead', 'CanEdit', 'CanDelete', 'CanShare']
            ),
            buildSupportEntityInfo(
                '77777777-7777-4777-8777-777777777777',
                'MJ: Collections',
                'Collection',
                'vwCollections',
                ['OwnerID', 'ParentID']
            ),
            buildSupportEntityInfo(
                '9798ecc2-6361-409a-9ec2-ab49aa9dcf6a',
                'MJ: Record Artifacts',
                'RecordArtifact',
                'vwRecordArtifacts',
                ['Role', 'PinnedArtifactVersionID']
            ),
            buildSupportEntityInfo(
                '88888888-8888-4888-8888-888888888888',
                'MJ: Artifact Guest Share Links',
                'ArtifactGuestShareLink',
                'vwArtifactGuestShareLinks',
                ['ArtifactID', 'ArtifactVersionID', 'MagicLinkInviteID']
            ),
            buildSupportEntityInfo(
                '99999999-9999-4999-8999-999999999999',
                'MJ: Artifact Working States',
                'ArtifactWorkingState',
                'vwArtifactWorkingStates',
                ['ArtifactID', 'Content', 'UserID']
            ),
            buildSupportEntityInfo(
                'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
                'MJ: Artifact Version Attributes',
                'ArtifactVersionAttribute',
                'vwArtifactVersionAttributes',
                ['ArtifactVersionID', 'Name', 'Value']
            )
        ];
    }

    public override get ProviderType(): 'Database' {
        return 'Database';
    }

    public override get Entities(): EntityInfo[] {
        return this._entities;
    }

    public override get Roles(): RoleInfo[] {
        return this._roles;
    }

    public override get ConfigData(): ProviderConfigDataBase {
        return new ProviderConfigDataBase({}, '__mj', [], [], true);
    }

    protected override get UUIDFunctionPattern(): RegExp {
        return /^newsequentialid\(\)$/i;
    }

    protected override get DBDefaultFunctionPattern(): RegExp {
        return /^getutcdate\(\)$/i;
    }

    public override async BeginTransaction(): Promise<void> {}
    public override async CommitTransaction(): Promise<void> {}
    public override async RollbackTransaction(): Promise<void> {}

    public override async ExecuteSQL<T>(
        _sql: string,
        _params?: unknown[],
        _options?: ExecuteSQLOptions
    ): Promise<Array<T>> {
        return [];
    }

    protected override async InternalRunView<T>(
        params: RunViewParams,
        contextUser?: UserInfo
    ): Promise<RunViewResult<T>> {
        this.internalRunViewCalls.push({
            EntityName: params.EntityName,
            Fields: Array.isArray(params.Fields) ? [...params.Fields] : undefined,
            ExtraFilter: params.ExtraFilter,
            ServerSecurityPredicates: [...GetServerSecurityPredicates(params)]
        });
        const res = await this._handler(params, contextUser);
        return res as RunViewResult<T>;
    }

    protected override async InternalRunViews<T>(
        paramsArray: RunViewParams[],
        contextUser?: UserInfo
    ): Promise<RunViewResult<T>[]> {
        return Promise.all(paramsArray.map((p) => this.InternalRunView<T>(p, contextUser)));
    }
}

function makeRoleUser(id: string, email: string, provider: IMetadataProvider): UserInfo {
    return new UserInfo(provider, {
        ID: id,
        Name: email,
        Email: email,
        IsActive: true,
        Type: 'User',
        UserRoles: [{ UserID: id, RoleID: CACHE_ROLE_ID, Role: 'Developer' }]
    });
}

function resetLocalCacheSingleton(): void {
    const store = GetGlobalObjectStore();
    if (store) {
        delete store['___SINGLETON__LocalCacheManager'];
    }
}

describe('R5-1 & R5-2: Concurrency security, fail-closed lookups, and TrustLocalCacheCompletely cache preservation', () => {
    const systemUserId = '00000000-0000-4000-8000-000000000001';
    const ownerUserId = '33333333-3333-4333-8333-333333333333';
    const unauthorizedUserId = '99999999-9999-4999-8999-999999999999';
    const targetArtifactId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const targetVersionId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
    let savedDedupLingerMs = 0;

    beforeEach(() => {
        vi.restoreAllMocks();
        savedDedupLingerMs = ProviderBase.DedupLingerMs;
        ProviderBase.DedupLingerMs = 0;
        ClearAllDataHooks();
        EnsureArtifactVersionReadHookRegistered();
        resetLocalCacheSingleton();
    });

    afterEach(() => {
        ProviderBase.DedupLingerMs = savedDedupLingerMs;
        resetLocalCacheSingleton();
        ClearAllDataHooks();
        EnsureArtifactVersionReadHookRegistered();
        vi.restoreAllMocks();
    });

    it('denies BOTH simultaneous RunView calls for the same unauthorized user + artifact with zero in-flight race bypass (R5-1)', async () => {
        const storedRow: MockVersionRow = {
            ID: targetVersionId,
            ArtifactID: targetArtifactId,
            VersionNumber: 1,
            Content: 'TOP SECRET CONFIDENTIAL CONTENT',
            __mj_UpdatedAt: '2026-11-10T12:00:00.000Z'
        };
        const provider = new TestServerVersionProvider(async () => ({
            Success: true,
            Results: [{ ...storedRow }],
            RowCount: 1,
            TotalRowCount: 1,
            ExecutionTime: 1,
            ErrorMessage: ''
        }));
        const systemUser = makeRoleUser(systemUserId, 'sys@example.com', provider);
        const unauthorizedUser = makeRoleUser(unauthorizedUserId, 'intruder@example.com', provider);
        vi.spyOn(UserCache.Instance, 'GetSystemUser').mockReturnValue(systemUser);
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(systemUser);

        let resolveCalls = 0;
        vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolvePermissions').mockImplementation(
            async (_p, artId) => {
                resolveCalls++;
                await new Promise<void>((r) => setTimeout(r, 25));
                return {
                    ArtifactID: artId,
                    CanRead: false,
                    CanEdit: false,
                    CanDelete: false,
                    CanShare: false,
                    Source: 'Denied',
                    Reason: 'Unauthorized'
                };
            }
        );

        const [res1, res2] = await Promise.all([
            provider.RunView<MockVersionRow>(
                {
                    EntityName: 'MJ: Artifact Versions',
                    ExtraFilter: `ArtifactID='${targetArtifactId}'`,
                    MaxRows: 5,
                    BypassCache: true,
                    ResultType: 'simple'
                },
                unauthorizedUser
            ),
            new Promise<void>((r) => setTimeout(r, 5)).then(() =>
                provider.RunView<MockVersionRow>(
                    {
                        EntityName: 'MJ: Artifact Versions',
                        ExtraFilter: `ArtifactID='${targetArtifactId}'`,
                        MaxRows: 10,
                        BypassCache: true,
                        ResultType: 'simple'
                    },
                    unauthorizedUser
                )
            )
        ]);

        expect(resolveCalls).toBe(2);
        expect(res1.Results).toEqual([]);
        expect(res2.Results).toEqual([]);
        expect(res1.RowCount).toBe(0);
        expect(res2.RowCount).toBe(0);
    });

    it('fails CLOSED when a row lacks ArtifactID/ID or when the system ID -> ArtifactID lookup fails or throws (R5-1)', async () => {
        let lookupMode: 'fail-status' | 'throw' = 'fail-status';
        const provider = new TestServerVersionProvider(async () => {
            if (lookupMode === 'throw') {
                throw new Error('Simulated DB error during system ArtifactID hydration');
            }
            return {
                Success: false,
                Results: [],
                RowCount: 0,
                TotalRowCount: 0,
                ExecutionTime: 1,
                ErrorMessage: 'Simulated system lookup failure'
            };
        });
        const systemUser = makeRoleUser(systemUserId, 'sys@example.com', provider);
        const unauthorizedUser = makeRoleUser(unauthorizedUserId, 'intruder@example.com', provider);
        vi.spyOn(UserCache.Instance, 'GetSystemUser').mockReturnValue(systemUser);
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(systemUser);

        // 1. Unclassifiable row (neither ArtifactID, single-artifact ExtraFilter, nor ID) -> dropped
        const unclassifiable = await ArtifactVersionPostRunViewHook(
            {
                EntityName: 'MJ: Artifact Versions',
                ExtraFilter: 'VersionNumber >= 1',
                Fields: ['VersionNumber'],
                ResultType: 'simple'
            },
            {
                Success: true,
                Results: [{ VersionNumber: 1 }],
                RowCount: 1,
                TotalRowCount: 1,
                ExecutionTime: 1,
                ErrorMessage: ''
            },
            unauthorizedUser
        );
        expect(unclassifiable.Results).toEqual([]);
        expect(unclassifiable.RowCount).toBe(0);

        // 2. System lookup returns Success: false -> dropped (fail closed)
        const failedLookup = await ArtifactVersionPostRunViewHook(
            {
                EntityName: 'MJ: Artifact Versions',
                ExtraFilter: 'VersionNumber >= 1',
                Fields: ['ID'],
                ResultType: 'simple'
            },
            {
                Success: true,
                Results: [{ ID: targetVersionId }],
                RowCount: 1,
                TotalRowCount: 1,
                ExecutionTime: 1,
                ErrorMessage: ''
            },
            unauthorizedUser
        );
        expect(failedLookup.Results).toEqual([]);
        expect(failedLookup.RowCount).toBe(0);

        // 3. System lookup throws -> dropped (fail closed)
        lookupMode = 'throw';
        const thrownLookup = await ArtifactVersionPostRunViewHook(
            {
                EntityName: 'MJ: Artifact Versions',
                ExtraFilter: 'VersionNumber >= 1',
                Fields: ['ID'],
                ResultType: 'simple'
            },
            {
                Success: true,
                Results: [{ ID: targetVersionId }],
                RowCount: 1,
                TotalRowCount: 1,
                ExecutionTime: 1,
                ErrorMessage: ''
            },
            unauthorizedUser
        );
        expect(thrownLookup.Results).toEqual([]);
        expect(thrownLookup.RowCount).toBe(0);
    });

    it('preserves full Content in LocalCacheManager after a narrow RunView when TrustLocalCacheCompletely is true (R5-2)', async () => {
        await LocalCacheManager.Instance.Initialize(new InMemoryLocalStorageProvider(), {
            enabled: true,
            maxSizeBytes: 10 * 1024 * 1024,
            defaultTTLMs: 60_000,
            evictionPolicy: 'lru'
        });

        const fullDbRow: MockVersionRow = {
            ID: targetVersionId,
            ArtifactID: targetArtifactId,
            VersionNumber: 4,
            Content: '# Full Cached Markdown Body\n\nNever poisoned by narrow Fields.',
            __mj_UpdatedAt: '2026-11-10T12:00:00.000Z'
        };

        const provider = new TestServerVersionProvider(async (params) => {
            // Simulate SQL projection: return ONLY the columns present in `params.Fields` (or all columns when omitted).
            const requested = Array.isArray(params.Fields) && params.Fields.length > 0 ? params.Fields : null;
            const projected: Record<string, string | number> = {};
            const entries: Array<[keyof MockVersionRow, string | number]> = [
                ['ID', fullDbRow.ID],
                ['ArtifactID', fullDbRow.ArtifactID],
                ['VersionNumber', fullDbRow.VersionNumber],
                ['Content', fullDbRow.Content],
                ['__mj_UpdatedAt', fullDbRow.__mj_UpdatedAt]
            ];
            for (const [col, val] of entries) {
                if (!requested || requested.some((f) => f.toLowerCase() === col.toLowerCase())) {
                    projected[col] = val;
                }
            }
            return {
                Success: true,
                Results: [projected],
                RowCount: 1,
                TotalRowCount: 1,
                ExecutionTime: 1,
                ErrorMessage: ''
            };
        });

        const systemUser = makeRoleUser(systemUserId, 'sys@example.com', provider);
        const ownerUser = makeRoleUser(ownerUserId, 'owner@example.com', provider);
        const intruderUser = makeRoleUser(unauthorizedUserId, 'intruder@example.com', provider);
        vi.spyOn(UserCache.Instance, 'GetSystemUser').mockReturnValue(systemUser);
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(systemUser);
        vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolvePermissions').mockImplementation(
            async (_p, artId, user) => ({
                ArtifactID: artId,
                CanRead: UUIDsEqual(user.ID, ownerUser.ID),
                CanEdit: UUIDsEqual(user.ID, ownerUser.ID),
                CanDelete: UUIDsEqual(user.ID, ownerUser.ID),
                CanShare: UUIDsEqual(user.ID, ownerUser.ID),
                Source: UUIDsEqual(user.ID, ownerUser.ID) ? 'Owner' : 'Denied',
                Reason: UUIDsEqual(user.ID, ownerUser.ID) ? 'Owner' : 'Denied'
            })
        );

        // 1. Narrow read warms LocalCacheManager while returning ONLY { ID, VersionNumber } to caller
        const narrowCallerFields = ['ID', 'VersionNumber'];
        const narrowRes = await provider.RunView<{ ID: string; VersionNumber: number; Content?: string }>(
            {
                EntityName: 'MJ: Artifact Versions',
                ExtraFilter: `ArtifactID='${targetArtifactId}'`,
                Fields: narrowCallerFields,
                ResultType: 'simple'
            },
            ownerUser
        );
        expect(narrowCallerFields).toEqual(['ID', 'VersionNumber']);
        expect(narrowRes.Success).toBe(true);
        expect(narrowRes.Results).toEqual([{ ID: targetVersionId, VersionNumber: 4 }]);
        expect(Object.prototype.hasOwnProperty.call(narrowRes.Results[0], 'ArtifactID')).toBe(false);
        expect(provider.internalRunViewCalls).toHaveLength(1);

        // 2. Subsequent full read hits LocalCacheManager (no second InternalRunView!) and STILL returns full Content!
        const fullRes = await provider.RunView<MockVersionRow>(
            {
                EntityName: 'MJ: Artifact Versions',
                ExtraFilter: `ArtifactID='${targetArtifactId}'`,
                ResultType: 'simple'
            },
            ownerUser
        );
        expect(provider.internalRunViewCalls).toHaveLength(1);
        expect(fullRes.Success).toBe(true);
        expect(fullRes.Results).toHaveLength(1);
        expect(fullRes.Results[0]?.Content).toBe(fullDbRow.Content);

        // 3. Unauthorized user with the SAME role hitting the warm cache is denied at SQL PreRunView (1 = 0) AND PostRunView (0 rows)!
        const deniedCacheHit = await provider.RunView<MockVersionRow>(
            {
                EntityName: 'MJ: Artifact Versions',
                ExtraFilter: `ArtifactID='${targetArtifactId}'`,
                ResultType: 'simple'
            },
            intruderUser
        );
        expect(provider.internalRunViewCalls).toHaveLength(2);
        expect((provider.internalRunViewCalls[1]?.ServerSecurityPredicates ?? []).join(' AND ')).toContain('1 = 0');
        expect(deniedCacheHit.Results).toEqual([]);
        expect(deniedCacheHit.RowCount).toBe(0);

        // 4. R6-3: Server RunView with missing `contextUser` (`undefined`) hitting the warm cache
        //    (where ProviderBase.RunView skips CheckUserReadPermissions on cache hit!) MUST also
        //    fail closed and scrub all cached Content rows!
        const missingUserCacheHit = await provider.RunView<MockVersionRow>(
            {
                EntityName: 'MJ: Artifact Versions',
                ExtraFilter: `ArtifactID='${targetArtifactId}'`,
                ResultType: 'simple'
            },
            undefined
        );
        expect(missingUserCacheHit.Results).toEqual([]);
        expect(missingUserCacheHit.RowCount).toBe(0);
        expect(missingUserCacheHit.TotalRowCount).toBe(0);
    });

    it('preserves server-vetted Results on Network providers (DSLC2) and fails closed on Database or null providers when contextUser === undefined (R6-3)', async () => {
        const serverVettedResults: RunViewResult<MockVersionRow> = {
            Success: true,
            Results: [
                {
                    ID: targetVersionId,
                    ArtifactID: targetArtifactId,
                    VersionNumber: 2,
                    Content: 'Shared Read-Only child content',
                    __mj_UpdatedAt: '2026-11-10T12:00:00.000Z'
                }
            ],
            RowCount: 1,
            TotalRowCount: 1,
            ExecutionTime: 1,
            ErrorMessage: ''
        };

        const networkProviderPartial: Partial<IMetadataProvider> = {
            ProviderType: 'Network',
            Entities: []
        };
        const providerGetterSpy = vi
            .spyOn(Metadata, 'Provider', 'get')
            .mockReturnValue(networkProviderPartial as IMetadataProvider);

        const clientParams: RunViewParams = {
            EntityName: 'MJ: Artifact Versions',
            ExtraFilter: `ArtifactID='${targetArtifactId}'`,
            ResultType: 'simple'
        };
        const preParams = await ArtifactVersionPreRunViewHook(clientParams, undefined);
        expect(preParams).toBe(clientParams);

        const clientPostRes = await ArtifactVersionPostRunViewHook(
            clientParams,
            serverVettedResults,
            undefined
        );
        expect(clientPostRes.Results).toHaveLength(1);
        expect((clientPostRes.Results[0] as MockVersionRow).Content).toBe('Shared Read-Only child content');

        // R6-3a: Database provider with contextUser === undefined fails closed (scrubs all rows)
        const dbProviderPartial: Partial<IMetadataProvider> = {
            ProviderType: 'Database',
            Entities: []
        };
        providerGetterSpy.mockReturnValue(dbProviderPartial as IMetadataProvider);
        const serverMissingUserRes = await ArtifactVersionPostRunViewHook(
            clientParams,
            serverVettedResults,
            undefined
        );
        expect(serverMissingUserRes.Results).toEqual([]);
        expect(serverMissingUserRes.RowCount).toBe(0);
        expect(serverMissingUserRes.TotalRowCount).toBe(0);

        // R6-3b: Null provider with contextUser === undefined also fails closed
        providerGetterSpy.mockRestore();
        const origProviderDesc = Object.getOwnPropertyDescriptor(Metadata, 'Provider');
        Object.defineProperty(Metadata, 'Provider', {
            get: () => null,
            configurable: true
        });
        try {
            const nullProviderRes = await ArtifactVersionPostRunViewHook(
                clientParams,
                serverVettedResults,
                undefined
            );
            expect(nullProviderRes.Results).toEqual([]);
            expect(nullProviderRes.RowCount).toBe(0);
            expect(nullProviderRes.TotalRowCount).toBe(0);
        } finally {
            if (origProviderDesc) {
                Object.defineProperty(Metadata, 'Provider', origProviderDesc);
            }
        }

        // By contrast, a server call WITH contextUser on an unclassifiable row still fails closed
        const provider = new TestServerVersionProvider(async () => ({
            Success: true,
            Results: [],
            RowCount: 0,
            TotalRowCount: 0,
            ExecutionTime: 1,
            ErrorMessage: ''
        }));
        const serverUser = makeRoleUser(unauthorizedUserId, 'intruder@example.com', provider);
        const serverUnclassifiableRes = await ArtifactVersionPostRunViewHook(
            { EntityName: 'MJ: Artifact Versions', ResultType: 'simple' },
            {
                Success: true,
                Results: [{ Content: 'Unclassifiable server row' }],
                RowCount: 1,
                TotalRowCount: 1,
                ExecutionTime: 1,
                ErrorMessage: ''
            },
            serverUser
        );
        expect(serverUnclassifiableRes.Results).toEqual([]);
        expect(serverUnclassifiableRes.RowCount).toBe(0);
    });

    it('returns [1, 1, 1] rows across 3 concurrent Promise.all calls through ArtifactVersionPostRunViewHook and RunView for artifact owner and collection-shared reader (R7-2)', async () => {
        const sharedReaderId = '44444444-4444-4444-8444-444444444444';
        const collectionId = '66666666-6666-4666-8666-666666666666';

        const provider = new TestServerVersionProvider(async (params) => {
            await new Promise((resolve) => setTimeout(resolve, 10));
            if (params.EntityName === 'MJ: Artifacts') {
                return {
                    Success: true,
                    Results: [
                        {
                            ID: targetArtifactId,
                            UserID: ownerUserId,
                            DelegateEntityID: null,
                            DelegateRecordID: null
                        }
                    ],
                    RowCount: 1,
                    TotalRowCount: 1,
                    ExecutionTime: 1,
                    ErrorMessage: ''
                };
            }
            if (params.EntityName === 'MJ: Artifact Permissions') {
                return {
                    Success: true,
                    Results: [],
                    RowCount: 0,
                    TotalRowCount: 0,
                    ExecutionTime: 1,
                    ErrorMessage: ''
                };
            }
            if (params.EntityName === 'MJ: Collection Artifacts') {
                return {
                    Success: true,
                    Results: [{ CollectionID: collectionId }],
                    RowCount: 1,
                    TotalRowCount: 1,
                    ExecutionTime: 1,
                    ErrorMessage: ''
                };
            }
            if (params.EntityName === 'MJ: Collection Permissions') {
                return {
                    Success: true,
                    Results: [
                        {
                            CanRead: true,
                            CanEdit: false,
                            CanDelete: false,
                            CanShare: false
                        }
                    ],
                    RowCount: 1,
                    TotalRowCount: 1,
                    ExecutionTime: 1,
                    ErrorMessage: ''
                };
            }
            return {
                Success: true,
                Results: [
                    {
                        ID: targetVersionId,
                        ArtifactID: targetArtifactId,
                        VersionNumber: 1,
                        Content: 'Concurrent read content',
                        __mj_UpdatedAt: '2026-11-10T12:00:00.000Z'
                    }
                ],
                RowCount: 1,
                TotalRowCount: 1,
                ExecutionTime: 1,
                ErrorMessage: ''
            };
        });

        const systemUser = makeRoleUser(systemUserId, 'sys@example.com', provider);
        const ownerUser = makeRoleUser(ownerUserId, 'owner@example.com', provider);
        const sharedReader = makeRoleUser(sharedReaderId, 'shared@example.com', provider);
        vi.spyOn(UserCache.Instance, 'GetSystemUser').mockReturnValue(systemUser);
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(systemUser);

        // 1. Direct concurrent ArtifactVersionPostRunViewHook calls by artifact owner
        const makeHookInput = (): RunViewResult<MockVersionRow> => ({
            Success: true,
            Results: [
                {
                    ID: targetVersionId,
                    ArtifactID: targetArtifactId,
                    VersionNumber: 1,
                    Content: 'Concurrent read content',
                    __mj_UpdatedAt: '2026-11-10T12:00:00.000Z'
                }
            ],
            RowCount: 1,
            TotalRowCount: 1,
            ExecutionTime: 1,
            ErrorMessage: ''
        });
        const hookParams: RunViewParams = {
            EntityName: 'MJ: Artifact Versions',
            ExtraFilter: `ArtifactID='${targetArtifactId}'`,
            ResultType: 'simple'
        };
        const concurrentHookResults = await Promise.all([
            ArtifactVersionPostRunViewHook(hookParams, makeHookInput(), ownerUser, provider),
            ArtifactVersionPostRunViewHook(hookParams, makeHookInput(), ownerUser, provider),
            ArtifactVersionPostRunViewHook(hookParams, makeHookInput(), ownerUser, provider)
        ]);
        expect(concurrentHookResults.map((r) => r.Results.length)).toEqual([1, 1, 1]);

        // 2. Concurrent provider.RunView calls by artifact owner (distinct filters avoid ProviderBase dedup)
        const concurrentOwnerRunViews = await Promise.all([
            provider.RunView<MockVersionRow>(
                {
                    EntityName: 'MJ: Artifact Versions',
                    ExtraFilter: `ArtifactID='${targetArtifactId}' AND VersionNumber >= 1`,
                    ResultType: 'simple'
                },
                ownerUser
            ),
            provider.RunView<MockVersionRow>(
                {
                    EntityName: 'MJ: Artifact Versions',
                    ExtraFilter: `ArtifactID='${targetArtifactId}' AND VersionNumber >= 2`,
                    ResultType: 'simple'
                },
                ownerUser
            ),
            provider.RunView<MockVersionRow>(
                {
                    EntityName: 'MJ: Artifact Versions',
                    ExtraFilter: `ArtifactID='${targetArtifactId}' AND VersionNumber >= 3`,
                    ResultType: 'simple'
                },
                ownerUser
            )
        ]);
        expect(concurrentOwnerRunViews.map((r) => r.Results.length)).toEqual([1, 1, 1]);

        // 3. Concurrent provider.RunView calls by collection-shared reader (exercises inner system-user version lookup)
        const concurrentSharedRunViews = await Promise.all([
            provider.RunView<MockVersionRow>(
                {
                    EntityName: 'MJ: Artifact Versions',
                    ExtraFilter: `ArtifactID='${targetArtifactId}' AND VersionNumber = 1`,
                    ResultType: 'simple'
                },
                sharedReader
            ),
            provider.RunView<MockVersionRow>(
                {
                    EntityName: 'MJ: Artifact Versions',
                    ExtraFilter: `ArtifactID='${targetArtifactId}' AND VersionNumber = 2`,
                    ResultType: 'simple'
                },
                sharedReader
            ),
            provider.RunView<MockVersionRow>(
                {
                    EntityName: 'MJ: Artifact Versions',
                    ExtraFilter: `ArtifactID='${targetArtifactId}' AND VersionNumber = 3`,
                    ResultType: 'simple'
                },
                sharedReader
            )
        ]);
        expect(concurrentSharedRunViews.map((r) => r.Results.length)).toEqual([1, 1, 1]);
    });

    it('uses hookProvider ahead of global Metadata.Provider in hybrid processes when contextUser is undefined (R6-3 provider inference)', async () => {
        const sampleResults: RunViewResult<MockVersionRow> = {
            Success: true,
            Results: [
                {
                    ID: targetVersionId,
                    ArtifactID: targetArtifactId,
                    VersionNumber: 1,
                    Content: 'Hybrid process content',
                    __mj_UpdatedAt: '2026-11-10T12:00:00.000Z'
                }
            ],
            RowCount: 1,
            TotalRowCount: 1,
            ExecutionTime: 1,
            ErrorMessage: ''
        };

        const networkProviderPartial: Partial<IMetadataProvider> = {
            ProviderType: 'Network',
            Entities: []
        };
        const databaseProviderPartial: Partial<IMetadataProvider> = {
            ProviderType: 'Database',
            Entities: []
        };

        // Case A: Global Metadata.Provider is Network, but explicit hookProvider is Database -> fail closed (0 rows)
        const providerGetterSpy = vi
            .spyOn(Metadata, 'Provider', 'get')
            .mockReturnValue(networkProviderPartial as IMetadataProvider);

        const dbParams: RunViewParams = {
            EntityName: 'MJ: Artifact Versions',
            Fields: ['ID'],
            ResultType: 'simple'
        };
        const hookedDbParams = await ArtifactVersionPreRunViewHook(
            dbParams,
            undefined,
            databaseProviderPartial as IMetadataProvider
        );
        expect(hookedDbParams.Fields).toEqual(['ID', 'ArtifactID']);

        const dbHookResult = await ArtifactVersionPostRunViewHook(
            hookedDbParams,
            sampleResults,
            undefined,
            databaseProviderPartial as IMetadataProvider
        );
        expect(dbHookResult.Results).toEqual([]);
        expect(dbHookResult.RowCount).toBe(0);
        expect(dbHookResult.TotalRowCount).toBe(0);

        // Case B: Global Metadata.Provider is Database, but explicit hookProvider is Network -> pass rows through
        providerGetterSpy.mockReturnValue(databaseProviderPartial as IMetadataProvider);

        const netParams: RunViewParams = {
            EntityName: 'MJ: Artifact Versions',
            Fields: ['ID'],
            ResultType: 'simple'
        };
        const hookedNetParams = await ArtifactVersionPreRunViewHook(
            netParams,
            undefined,
            networkProviderPartial as IMetadataProvider
        );
        expect(hookedNetParams.Fields).toEqual(['ID']);

        const netHookResult = await ArtifactVersionPostRunViewHook(
            hookedNetParams,
            sampleResults,
            undefined,
            networkProviderPartial as IMetadataProvider
        );
        expect(netHookResult.Results).toHaveLength(1);
        expect((netHookResult.Results[0] as MockVersionRow).Content).toBe('Hybrid process content');

        providerGetterSpy.mockRestore();
    });

    it('never recurses infinitely when custom WellKnownUserSource GetSystemUser is NOT matched by isServerSystemUser (Round 8 recursion guard)', async () => {
        const sharedReaderId = '44444444-4444-4444-8444-444444444444';
        const collectionId = '66666666-6666-4666-8666-666666666666';
        const customServiceActorId = '77777777-7777-4777-8777-777777777777';
        let versionQueryCount = 0;

        const provider = new TestServerVersionProvider(async (params) => {
            if (params.EntityName === 'MJ: Artifact Versions') {
                versionQueryCount++;
                if (versionQueryCount > 10) {
                    throw new Error('Infinite recursion detected on MJ: Artifact Versions RunView');
                }
                return {
                    Success: true,
                    Results: [
                        {
                            ID: targetVersionId,
                            ArtifactID: targetArtifactId,
                            VersionNumber: 1,
                            Content: 'Collection-shared content',
                            __mj_UpdatedAt: '2026-11-10T12:00:00.000Z'
                        }
                    ],
                    RowCount: 1,
                    TotalRowCount: 1,
                    ExecutionTime: 1,
                    ErrorMessage: ''
                };
            }
            if (params.EntityName === 'MJ: Artifacts') {
                return {
                    Success: true,
                    Results: [
                        {
                            ID: targetArtifactId,
                            UserID: ownerUserId,
                            DelegateEntityID: null,
                            DelegateRecordID: null
                        }
                    ],
                    RowCount: 1,
                    TotalRowCount: 1,
                    ExecutionTime: 1,
                    ErrorMessage: ''
                };
            }
            if (params.EntityName === 'MJ: Artifact Permissions') {
                return {
                    Success: true,
                    Results: [],
                    RowCount: 0,
                    TotalRowCount: 0,
                    ExecutionTime: 1,
                    ErrorMessage: ''
                };
            }
            if (params.EntityName === 'MJ: Collection Artifacts') {
                return {
                    Success: true,
                    Results: [{ CollectionID: collectionId }],
                    RowCount: 1,
                    TotalRowCount: 1,
                    ExecutionTime: 1,
                    ErrorMessage: ''
                };
            }
            if (params.EntityName === 'MJ: Collection Permissions') {
                return {
                    Success: true,
                    Results: [{ CanRead: true, CanEdit: false, CanDelete: false, CanShare: false }],
                    RowCount: 1,
                    TotalRowCount: 1,
                    ExecutionTime: 1,
                    ErrorMessage: ''
                };
            }
            return {
                Success: true,
                Results: [],
                RowCount: 0,
                TotalRowCount: 0,
                ExecutionTime: 1,
                ErrorMessage: ''
            };
        });

        const cachedSysUser = makeRoleUser(systemUserId, 'sys@example.com', provider);
        const customServiceActor = makeRoleUser(customServiceActorId, 'custom-wellknown@example.com', provider);
        const sharedReader = makeRoleUser(sharedReaderId, 'shared@example.com', provider);

        // UserCache knows cachedSysUser, while WellKnownUserSource returns customServiceActor AND IsSystemUser returns false!
        vi.spyOn(UserCache.Instance, 'GetSystemUser').mockReturnValue(cachedSysUser);
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(customServiceActor);
        vi.spyOn(WellKnownUserSource.Instance, 'IsSystemUser').mockReturnValue(false);

        const result = await provider.RunView<MockVersionRow>(
            {
                EntityName: 'MJ: Artifact Versions',
                ExtraFilter: `ArtifactID='${targetArtifactId}'`,
                Fields: ['ID', 'Content'],
                ResultType: 'simple'
            },
            sharedReader
        );

        expect(result.Success).toBe(true);
        expect(result.Results).toHaveLength(1);
        expect(result.Results[0]?.Content).toBe('Collection-shared content');
        // 1 outer caller RunView + 1 inner loadCollectionPermissionRows RunView (which skips recursive hook!)
        expect(versionQueryCount).toBe(2);
    });

    it('includes Description, Comments, and IsRestore on ARTIFACT_VERSION_SAVED_EVENT_CODE payload when saving a restored version (R8-2e, R9-2)', async () => {
        const provider = new TestServerVersionProvider(async () => ({
            Success: true,
            Results: [],
            RowCount: 0,
            TotalRowCount: 0,
            ExecutionTime: 1,
            ErrorMessage: ''
        }));
        const sysUser = makeRoleUser(systemUserId, 'sys@example.com', provider);
        vi.spyOn(UserCache.Instance, 'GetSystemUser').mockReturnValue(sysUser);
        vi.spyOn(MJArtifactVersionEntityServer.prototype, 'ExtractAndSaveAttributes').mockResolvedValue(undefined);
        const superSaveSpy = vi
            .spyOn(Object.getPrototypeOf(MJArtifactVersionEntityServer.prototype), 'Save')
            .mockResolvedValue(true);

        const capturedEvents: ArtifactVersionSavedEventPayload[] = [];
        const sub = MJGlobal.Instance.GetEventListener(false).subscribe((evt) => {
            if (evt.event === MJEventType.ComponentEvent && evt.eventCode === ARTIFACT_VERSION_SAVED_EVENT_CODE) {
                capturedEvents.push(evt.args as ArtifactVersionSavedEventPayload);
            }
        });

        try {
            const entity = Object.create(MJArtifactVersionEntityServer.prototype) as MJArtifactVersionEntityServer;
            Object.defineProperty(entity, 'IsSaved', { value: false, writable: true });
            Object.defineProperty(entity, 'ID', { value: targetVersionId, writable: true });
            Object.defineProperty(entity, 'ArtifactID', { value: targetArtifactId, writable: true });
            Object.defineProperty(entity, 'VersionNumber', { value: 4, writable: true });
            Object.defineProperty(entity, 'Content', { value: '# Restored Doc\n', writable: true });
            Object.defineProperty(entity, 'ContentHash', { value: '', writable: true });
            Object.defineProperty(entity, 'ContentSizeBytes', { value: 0, writable: true });
            Object.defineProperty(entity, 'Description', { value: 'Restored from v2', writable: true });
            Object.defineProperty(entity, 'Comments', { value: 'Restored from v2', writable: true });
            Object.defineProperty(entity, 'UserID', { value: sysUser.ID, writable: true });
            Object.defineProperty(entity, 'ContextCurrentUser', { value: sysUser, writable: true });
            Object.defineProperty(entity, 'ProviderToUse', { value: provider, configurable: true });
            Object.defineProperty(entity, 'GetFieldByName', {
                value: () => ({ Dirty: true, OldValue: '# Old\n' }),
                configurable: true
            });

            // 1. Without MarkTrustedServerRestoreSave, saving with restore text emits IsRestore: false
            const saved1 = await entity.Save();
            expect(saved1).toBe(true);
            expect(capturedEvents).toHaveLength(1);
            expect(capturedEvents[0]?.Description).toBe('Restored from v2');
            expect(capturedEvents[0]?.Comments).toBe('Restored from v2');
            expect(capturedEvents[0]?.PreviousContent).toBe('# Old\n');
            expect(capturedEvents[0]?.IsRestore).toBe(false);

            // 2. Marking entity with MarkTrustedServerRestoreSave emits IsRestore: true once
            MarkTrustedServerRestoreSave(entity);
            const saved2 = await entity.Save();
            expect(saved2).toBe(true);
            expect(capturedEvents).toHaveLength(2);
            expect(capturedEvents[1]?.IsRestore).toBe(true);

            // 3. Subsequent Save() without re-marking emits IsRestore: false (one-shot cleanup)
            const saved3 = await entity.Save();
            expect(saved3).toBe(true);
            expect(capturedEvents).toHaveLength(3);
            expect(capturedEvents[2]?.IsRestore).toBe(false);

            // A rolled-back save discards the queued task. Only the surviving commit runs it.
            const token = { Epoch: 1, FrameIds: [1] };
            vi.spyOn(provider, 'CapturePostCommitToken').mockReturnValue(token);
            const pending: Array<() => Promise<void>> = [];
            const schedule = vi.spyOn(provider, 'ScheduleAfterCommit').mockImplementation((_key, task) => { pending.push(task); });
            expect(await entity.Save()).toBe(true);
            expect(schedule).toHaveBeenCalledWith(expect.stringContaining(ARTIFACT_VERSION_SAVED_EVENT_CODE),
                expect.any(Function), ARTIFACT_VERSION_SAVED_EVENT_CODE, token);
            expect(capturedEvents).toHaveLength(3);
            pending.length = 0;
            entity.Content = 'Committed version';
            expect(await entity.Save()).toBe(true);
            expect(capturedEvents).toHaveLength(3);
            await pending[0]();
            expect(capturedEvents).toHaveLength(4);
            expect(capturedEvents[3].Content).toBe('Committed version');
        } finally {
            sub.unsubscribe();
            superSaveSpy.mockRestore();
        }
    });

    it('closes count_only and paged TotalRowCount leaks, blocks saved ArtifactID reassignment, and preserves hash/bytes when ExtractAndSaveAttributes throws (P0-3 / P1-12)', async () => {
        const outsider = makeRoleUser('99999999-9999-4999-8999-999999999999', 'outsider@example.com');
        const provider = new TestServerVersionProvider(async () => ({
            Success: true,
            Results: [],
            RowCount: 0,
            TotalRowCount: 0,
            ExecutionTime: 1,
            ErrorMessage: ''
        }));
        vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolvePermissions').mockResolvedValue({
            ArtifactID: targetArtifactId,
            CanRead: false,
            CanEdit: false,
            CanDelete: false,
            CanShare: false,
            Source: 'Denied',
            Reason: 'Denied'
        });

        const countOnlyLeak = await ArtifactVersionPostRunViewHook(
            {
                EntityName: 'MJ: Artifact Versions',
                ExtraFilter: `ArtifactID='${targetArtifactId}'`,
                ResultType: 'count_only'
            },
            {
                Success: true,
                Results: [],
                RowCount: 0,
                TotalRowCount: 17,
                ExecutionTime: 1,
                ErrorMessage: ''
            },
            outsider,
            provider
        );
        expect(countOnlyLeak.TotalRowCount).toBe(0);
        expect(countOnlyLeak.RowCount).toBe(0);

        const pagedLeak = await ArtifactVersionPostRunViewHook(
            {
                EntityName: 'MJ: Artifact Versions',
                ExtraFilter: 'VersionNumber >= 1',
                MaxRows: 1,
                ResultType: 'simple'
            },
            {
                Success: true,
                Results: [{ ID: targetVersionId, ArtifactID: targetArtifactId }],
                RowCount: 1,
                TotalRowCount: 55,
                ExecutionTime: 1,
                ErrorMessage: ''
            },
            outsider,
            provider
        );
        expect(pagedLeak.Results).toEqual([]);
        expect(pagedLeak.RowCount).toBe(0);
        expect(pagedLeak.TotalRowCount).toBe(0);

        // Saved ArtifactID reassignment blocked on both Save() and Delete()
        const superSaveSpy = vi
            .spyOn(Object.getPrototypeOf(MJArtifactVersionEntityServer.prototype), 'Save')
            .mockResolvedValue(true);
        const superDeleteSpy = vi
            .spyOn(Object.getPrototypeOf(MJArtifactVersionEntityServer.prototype), 'Delete')
            .mockResolvedValue(true);
        try {
            const attacker = makeRoleUser('11111111-1111-4111-8111-111111111111', 'attacker@example.com');
            const entity = Object.create(MJArtifactVersionEntityServer.prototype) as MJArtifactVersionEntityServer;
            const history: MJArtifactVersionEntityServer['ResultHistory'] = [];
            Object.defineProperty(entity, 'ResultHistory', { value: history, writable: true });
            Object.defineProperty(entity, 'IsSaved', { value: true, writable: true });
            Object.defineProperty(entity, 'ArtifactID', { value: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', writable: true });
            Object.defineProperty(entity, 'ContextCurrentUser', { value: attacker, writable: true });
            Object.defineProperty(entity, 'ProviderToUse', { value: provider, configurable: true });
            Object.defineProperty(entity, 'GetFieldByName', {
                value: (name: string) =>
                    name === 'ArtifactID'
                        ? { OldValue: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', Dirty: true }
                        : { Dirty: false, OldValue: null },
                configurable: true
            });

            expect(await entity.Save()).toBe(false);
            expect(history[0]?.Message).toContain('cannot be reassigned');
            expect(await entity.Delete()).toBe(false);
            expect(superSaveSpy).not.toHaveBeenCalled();
            expect(superDeleteSpy).not.toHaveBeenCalled();

            // ExtractAndSaveAttributes failure still keeps ContentHash & ContentSizeBytes and saves cleanly
            const sysUser = makeRoleUser('00000000-0000-4000-8000-000000000001', 'sys@example.com');
            vi.spyOn(UserCache.Instance, 'GetSystemUser').mockReturnValue(sysUser);
            const okEntity = Object.create(MJArtifactVersionEntityServer.prototype) as MJArtifactVersionEntityServer;
            Object.defineProperty(okEntity, 'ResultHistory', { value: [], writable: true });
            Object.defineProperty(okEntity, 'IsSaved', { value: false, writable: true });
            Object.defineProperty(okEntity, 'ArtifactID', { value: targetArtifactId, writable: true });
            Object.defineProperty(okEntity, 'Content', { value: '# Valid Content', writable: true });
            Object.defineProperty(okEntity, 'ContentHash', { value: '', writable: true });
            Object.defineProperty(okEntity, 'ContentSizeBytes', { value: 0, writable: true });
            Object.defineProperty(okEntity, 'ContextCurrentUser', { value: sysUser, writable: true });
            Object.defineProperty(okEntity, 'ProviderToUse', { value: provider, configurable: true });
            Object.defineProperty(okEntity, 'GetFieldByName', {
                value: () => ({ Dirty: true, OldValue: null }),
                configurable: true
            });
            vi.spyOn(okEntity as never, 'ExtractAndSaveAttributes').mockRejectedValue(new Error('attribute parse failed'));
            expect(await okEntity.Save()).toBe(true);
            expect(okEntity.ContentHash.length).toBe(64);
            expect(okEntity.ContentSizeBytes).toBe(CalculateContentSizeBytes('# Valid Content'));
        } finally {
            superSaveSpy.mockRestore();
            superDeleteSpy.mockRestore();
        }
    });

    it('B1 / B2: matches mixed-case EntityName, rejects EntityName vs ViewEntity mismatch, and preserves paged TotalRowCount & count_only when SQL-scoped', async () => {
        const provider = new TestServerVersionProvider(async (params) => {
            if (params.EntityName === 'MJ: Artifacts') {
                return {
                    Success: true,
                    Results: [{ ID: targetArtifactId, UserID: ownerUserId }],
                    RowCount: 1,
                    TotalRowCount: 1,
                    ExecutionTime: 1,
                    ErrorMessage: ''
                };
            }
            return {
                Success: true,
                Results: [],
                RowCount: 0,
                TotalRowCount: 0,
                ExecutionTime: 1,
                ErrorMessage: ''
            };
        });
        const sysUser = makeRoleUser(systemUserId, 'sys@example.com', provider);
        const reader = makeRoleUser(ownerUserId, 'owner@example.com', provider);
        vi.spyOn(UserCache.Instance, 'GetSystemUser').mockReturnValue(sysUser);
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(sysUser);
        vi.spyOn(ArtifactPermissionEngine.Instance, 'BuildReadableArtifactIdSet').mockResolvedValue(
            new Set([targetArtifactId])
        );
        vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolvePermissions').mockResolvedValue({
            ArtifactID: targetArtifactId,
            CanRead: true,
            CanEdit: true,
            CanDelete: true,
            CanShare: true,
            Source: 'Owner',
            Reason: 'Owner'
        });

        // 1. Mixed-case EntityName still gets SQL-scoped in PreRunView
        const mixedParams: RunViewParams = {
            EntityName: '  mj: artifact versions  ',
            Fields: ['ID'],
            MaxRows: 1,
            ResultType: 'simple'
        };
        const hooked = await ArtifactVersionPreRunViewHook(mixedParams, reader, provider);
        const hookedPred = GetServerSecurityPredicates(hooked).join(' AND ');
        expect(hookedPred).toContain('EXISTS (');
        expect(hookedPred).toContain('vwArtifacts');
        expect(hookedPred).toContain('ArtifactID');
        expect(hookedPred).toContain(reader.ID);

        // When SQL-scoped and removedCount === 0 under MaxRows: 1, TotalRowCount (42) is preserved!
        const pagedRes = await ArtifactVersionPostRunViewHook(
            hooked,
            {
                Success: true,
                Results: [{ ID: targetVersionId, ArtifactID: targetArtifactId }],
                RowCount: 1,
                TotalRowCount: 42,
                ExecutionTime: 1,
                ErrorMessage: ''
            },
            reader,
            provider
        );
        expect(pagedRes.Results).toHaveLength(1);
        expect(pagedRes.TotalRowCount).toBe(42);

        // SQL-scoped count_only also preserves DB COUNT(*)
        const countPre = await ArtifactVersionPreRunViewHook(
            { EntityName: 'mj: artifact versions', ResultType: 'count_only' },
            reader,
            provider
        );
        const countRes = await ArtifactVersionPostRunViewHook(
            countPre,
            { Success: true, Results: [], RowCount: 0, TotalRowCount: 19, ExecutionTime: 1, ErrorMessage: '' },
            reader,
            provider
        );
        expect(countRes.TotalRowCount).toBe(19);

        // EntityName vs ViewEntity mismatch rejects fail-closed
        await expect(
            ArtifactVersionPreRunViewHook(
                {
                    EntityName: 'Users',
                    ViewEntity: { Entity: 'MJ: Artifact Versions' } as RunViewParams['ViewEntity'],
                    ResultType: 'simple'
                },
                reader,
                provider
            )
        ).rejects.toThrow(/does not match/);
    });

    it.each(['{"Kind":', '{"Kind":"Flow","SchemaVersion":1}'])('refuses malformed Workflow content even for system compaction (%s)', async content => {
        const provider = new TestServerVersionProvider(async params => {
            expect(params.EntityName).toBe('MJ: Artifacts');
            expect(params.Parameters).toMatchObject({ id: targetArtifactId });
            return { Success: true, Results: [{ Type: 'Workflow' }], RowCount: 1, TotalRowCount: 1, ExecutionTime: 1, ErrorMessage: '' };
        });
        const actor = makeRoleUser(systemUserId, 'sys@example.com', provider);
        vi.spyOn(UserCache.Instance, 'GetSystemUser').mockReturnValue(actor);
        const persist = vi.spyOn(BaseEntity.prototype, 'Save').mockResolvedValue(true);
        const version: MJArtifactVersionEntityServer = Object.create(MJArtifactVersionEntityServer.prototype, {
            ResultHistory: { value: [] }, IsSaved: { value: false }, ArtifactID: { value: targetArtifactId },
            Content: { value: content }, ContextCurrentUser: { value: actor }, ProviderToUse: { value: provider },
            GetFieldByName: { value: (name: string) => ({ Dirty: name === 'Content' }) }
        });
        MarkTrustedCompactionVersionSave(version);
        expect(await version.Save()).toBe(false);
        expect(version.ResultHistory[0]?.Message).toContain('Invalid Workflow draft content');
        expect(persist).not.toHaveBeenCalled();
    });

    it.each(['Content','ContentHash'])('refuses direct %s edits and deletion of a pinned workflow receipt', async field => {
        const provider = new TestServerVersionProvider(async params => {
            expect(params.EntityName).toBe('MJ: Record Artifacts');
            expect(params.Parameters).toMatchObject({id:targetVersionId});
            return { Success:true, Results:[{ID:targetArtifactId}], RowCount:1, TotalRowCount:1, ExecutionTime:1, ErrorMessage:'' };
        });
        const actor = makeRoleUser(ownerUserId, 'claire.dubois@icf.example', provider);
        const receipt: MJArtifactVersionEntityServer = Object.create(MJArtifactVersionEntityServer.prototype,{
            ResultHistory:{value:[]}, IsSaved:{value:true}, ID:{value:targetVersionId}, ArtifactID:{value:targetArtifactId},
            ContextCurrentUser:{value:actor}, ProviderToUse:{value:provider},
            GetFieldByName:{value:(name:string)=>({Dirty:name===field,OldValue:'ICF'})}
        });
        expect(await receipt.Save()).toBe(false);
        expect(receipt.ResultHistory[0]?.Message).toContain('workflow receipts are immutable');
        expect(await receipt.Delete()).toBe(false);
        expect(receipt.ResultHistory[1]?.Message).toContain('workflow receipts cannot be deleted');
    });

    it('B3 / S8: enforces locks & UserID/hash/version immutability on Save() and cascades guest share links on Delete()', async () => {
        const provider = new TestServerVersionProvider(async (params) => {
            if (params.EntityName === 'MJ: Artifacts') {
                return { Success: true, Results: [{ ID: targetArtifactId, UserID: ownerUserId }], RowCount: 1, TotalRowCount: 1, ExecutionTime: 1, ErrorMessage: '' };
            }
            if (params.EntityName === 'MJ: Artifact Versions') {
                return {
                    Success: true,
                    Results: [
                        {
                            ID: targetVersionId,
                            ArtifactID: targetArtifactId,
                            VersionNumber: 3,
                            Content: `<!-- mj-lock: owner-only user=${ownerUserId} -->\n## Locked Header\nImmutable owner copy.\n`
                        }
                    ],
                    RowCount: 1,
                    TotalRowCount: 1,
                    ExecutionTime: 1,
                    ErrorMessage: ''
                };
            }
            if (params.EntityName === 'MJ: Artifact Guest Share Links') {
                return {
                    Success: true,
                    Results: [{ ID: '11111111-1111-4111-8111-111111111199', MagicLinkInviteID: '22222222-2222-4222-8222-222222222299' }],
                    RowCount: 1,
                    TotalRowCount: 1,
                    ExecutionTime: 1,
                    ErrorMessage: ''
                };
            }
            if (params.EntityName === 'MJ: Artifact Version Attributes') {
                return {
                    Success: true,
                    Results: [{ ID: '33333333-3333-4333-8333-333333333399' }],
                    RowCount: 1,
                    TotalRowCount: 1,
                    ExecutionTime: 1,
                    ErrorMessage: ''
                };
            }
            return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 1, ErrorMessage: '' };
        });

        const sysUser = makeRoleUser(systemUserId, 'sys@example.com', provider);
        const editor = makeRoleUser('33333333-3333-4333-8333-333333333388', 'editor@example.com', provider);
        vi.spyOn(UserCache.Instance, 'GetSystemUser').mockReturnValue(sysUser);
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(sysUser);
        vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolvePermissions').mockResolvedValue({
            ArtifactID: targetArtifactId,
            CanRead: true,
            CanEdit: true,
            CanDelete: true,
            CanShare: false,
            Source: 'ArtifactPermission',
            Reason: 'Editor'
        });

        const superSaveSpy = vi.spyOn(Object.getPrototypeOf(MJArtifactVersionEntityServer.prototype), 'Save').mockResolvedValue(true);
        const superDeleteSpy = vi.spyOn(Object.getPrototypeOf(MJArtifactVersionEntityServer.prototype), 'Delete').mockResolvedValue(true);
        try {
            // 1. Non-owner creating new version that edits locked section is denied
            const lockViolator = Object.create(MJArtifactVersionEntityServer.prototype) as MJArtifactVersionEntityServer;
            const hist1: MJArtifactVersionEntityServer['ResultHistory'] = [];
            Object.defineProperty(lockViolator, 'ResultHistory', { value: hist1, writable: true });
            Object.defineProperty(lockViolator, 'IsSaved', { value: false, writable: true });
            Object.defineProperty(lockViolator, 'ArtifactID', { value: targetArtifactId, writable: true });
            Object.defineProperty(lockViolator, 'Content', {
                value: `<!-- mj-lock: owner-only user=${ownerUserId} -->\n## Locked Header\nTampered by editor.\n`,
                writable: true
            });
            Object.defineProperty(lockViolator, 'ContextCurrentUser', { value: editor, writable: true });
            Object.defineProperty(lockViolator, 'ProviderToUse', { value: provider, configurable: true });
            Object.defineProperty(lockViolator, 'GetFieldByName', {
                value: () => ({ Dirty: true, OldValue: null }),
                configurable: true
            });
            expect(await lockViolator.Save()).toBe(false);
            expect(hist1[0]?.Message).toMatch(/lock/i);
            expect(superSaveSpy).not.toHaveBeenCalled();

            // 2. Non-system caller attempting to mutate Content on an already-saved version is denied (B3 immutability)
            const savedMutator = Object.create(MJArtifactVersionEntityServer.prototype) as MJArtifactVersionEntityServer;
            const hist2: MJArtifactVersionEntityServer['ResultHistory'] = [];
            Object.defineProperty(savedMutator, 'ResultHistory', { value: hist2, writable: true });
            Object.defineProperty(savedMutator, 'IsSaved', { value: true, writable: true });
            Object.defineProperty(savedMutator, 'ID', { value: targetVersionId, writable: true });
            Object.defineProperty(savedMutator, 'ArtifactID', { value: targetArtifactId, writable: true });
            Object.defineProperty(savedMutator, 'Content', { value: 'Overwritten snapshot!', writable: true });
            Object.defineProperty(savedMutator, 'ContextCurrentUser', { value: editor, writable: true });
            Object.defineProperty(savedMutator, 'ProviderToUse', { value: provider, configurable: true });
            Object.defineProperty(savedMutator, 'GetFieldByName', {
                value: (n: string) =>
                    n === 'Content'
                        ? { Dirty: true, OldValue: 'Original snapshot!' }
                        : { Dirty: false, OldValue: targetArtifactId },
                configurable: true
            });
            expect(await savedMutator.Save()).toBe(false);
            expect(hist2[0]?.Message).toContain('immutable');
            expect(superSaveSpy).not.toHaveBeenCalled();

            // 3. Deleting a version as owner cascades guest share link and version attribute deletion prior to super.Delete() (S8 + FK_ArtifactVersionAttribute_ArtifactVersion)
            const ownerActor = makeRoleUser(ownerUserId, 'owner@example.com', provider);
            const linkDeleted = vi.fn().mockResolvedValue(true);
            const attrDeleted = vi.fn().mockResolvedValue(true);
            const getEntitySpy = vi.spyOn(provider, 'GetEntityObject').mockImplementation(async (name: string) => {
                if (name === 'MJ: Artifact Guest Share Links') {
                    return {
                        Load: vi.fn().mockResolvedValue(true),
                        Delete: linkDeleted,
                        LatestResult: { Message: '' }
                    } as never;
                }
                if (name === 'MJ: Artifact Version Attributes') {
                    return {
                        Load: vi.fn().mockResolvedValue(true),
                        Delete: attrDeleted,
                        LatestResult: { Message: '', CompleteMessage: '' }
                    } as never;
                }
                return null as never;
            });
            const verToDelete = Object.create(MJArtifactVersionEntityServer.prototype) as MJArtifactVersionEntityServer;
            Object.defineProperty(verToDelete, 'ResultHistory', { value: [], writable: true });
            Object.defineProperty(verToDelete, 'IsSaved', { value: true, writable: true });
            Object.defineProperty(verToDelete, 'ID', { value: targetVersionId, writable: true });
            Object.defineProperty(verToDelete, 'ArtifactID', { value: targetArtifactId, writable: true });
            Object.defineProperty(verToDelete, 'ContextCurrentUser', { value: ownerActor, writable: true });
            Object.defineProperty(verToDelete, 'ProviderToUse', { value: provider, configurable: true });
            Object.defineProperty(verToDelete, 'GetFieldByName', {
                value: () => ({ Dirty: false, OldValue: targetArtifactId }),
                configurable: true
            });
            expect(await verToDelete.Delete()).toBe(true);
            expect(linkDeleted).toHaveBeenCalledTimes(1);
            expect(attrDeleted).toHaveBeenCalledTimes(1);
            expect(superDeleteSpy).toHaveBeenCalledTimes(1);
            getEntitySpy.mockRestore();

            // 4. B3: non-owner creating new version that clears protected Configuration (Slides/Worksheets) is denied
            const configViolator = Object.create(MJArtifactVersionEntityServer.prototype) as MJArtifactVersionEntityServer;
            const histConfig: MJArtifactVersionEntityServer['ResultHistory'] = [];
            Object.defineProperty(configViolator, 'ResultHistory', { value: histConfig, writable: true });
            Object.defineProperty(configViolator, 'IsSaved', { value: false, writable: true });
            Object.defineProperty(configViolator, 'ArtifactID', { value: targetArtifactId, writable: true });
            Object.defineProperty(configViolator, 'Content', {
                value: `<!-- mj-lock: owner-only user=${ownerUserId} -->\n## Locked Header\nImmutable owner copy.\n`,
                writable: true
            });
            Object.defineProperty(configViolator, 'Configuration', {
                value: JSON.stringify({ ProtectedRanges: [{ Range: 'A1', OwnerUserID: ownerUserId }] }),
                writable: true
            });
            Object.defineProperty(configViolator, 'ContextCurrentUser', { value: editor, writable: true });
            Object.defineProperty(configViolator, 'ProviderToUse', { value: provider, configurable: true });
            Object.defineProperty(configViolator, 'GetFieldByName', {
                value: () => ({ Dirty: true, OldValue: null }),
                configurable: true
            });
            // Mock prior version with locked Slide inside Configuration while Content is identical
            const origRunView = provider.RunView.bind(provider);
            const runViewConfigSpy = vi.spyOn(provider, 'RunView').mockImplementation(async (params, cu) => {
                if (params.EntityName === 'MJ: Artifact Versions') {
                    return {
                        Success: true,
                        Results: [
                            {
                                ID: targetVersionId,
                                ArtifactID: targetArtifactId,
                                VersionNumber: 3,
                                Content: `<!-- mj-lock: owner-only user=${ownerUserId} -->\n## Locked Header\nImmutable owner copy.\n`,
                                Configuration: JSON.stringify({
                                    SchemaVersion: 1,
                                    Slides: [
                                        {
                                            SlideID: 's1',
                                            Title: 'Owner Slide',
                                            Locked: true,
                                            LockedByUserID: ownerUserId,
                                            Regions: [
                                                {
                                                    RegionID: 'r1',
                                                    Role: 'body',
                                                    MarkdownContent: 'Owner locked slide'
                                                }
                                            ]
                                        }
                                    ]
                                })
                            }
                        ],
                        RowCount: 1,
                        TotalRowCount: 1,
                        ExecutionTime: 1,
                        ErrorMessage: ''
                    };
                }
                return origRunView(params, cu);
            });
            Object.defineProperty(configViolator, 'Configuration', {
                value: JSON.stringify({
                    SchemaVersion: 1,
                    Slides: [
                        {
                            SlideID: 's1',
                            Title: 'Owner Slide',
                            Locked: true,
                            LockedByUserID: ownerUserId,
                            Regions: [
                                {
                                    RegionID: 'r1',
                                    Role: 'body',
                                    MarkdownContent: 'Tampered slide body by non-owner'
                                }
                            ]
                        }
                    ]
                }),
                writable: true
            });
            expect(await configViolator.Save()).toBe(false);
            expect(histConfig[0]?.Message).toMatch(/lock|slide/i);

            // 5. N3: trusted compaction bypasses non-owner lock error even when prior version is owner-locked
            const compactionSave = Object.create(MJArtifactVersionEntityServer.prototype) as MJArtifactVersionEntityServer;
            Object.defineProperty(compactionSave, 'ResultHistory', { value: [], writable: true });
            Object.defineProperty(compactionSave, 'IsSaved', { value: false, writable: true });
            Object.defineProperty(compactionSave, 'ArtifactID', { value: targetArtifactId, writable: true });
            Object.defineProperty(compactionSave, 'Content', { value: 'Compacted doc', writable: true });
            Object.defineProperty(compactionSave, 'Configuration', { value: '{}', writable: true });
            Object.defineProperty(compactionSave, 'ContextCurrentUser', { value: editor, writable: true });
            Object.defineProperty(compactionSave, 'ProviderToUse', { value: provider, configurable: true });
            Object.defineProperty(compactionSave, 'GetFieldByName', {
                value: () => ({ Dirty: true, OldValue: null }),
                configurable: true
            });
            MarkTrustedCompactionVersionSave(compactionSave);
            expect(await compactionSave.Save()).toBe(true);

            // 6. B3 Delete(): non-owner deleting latest locked version is denied
            const lockedDeleteAttempt = Object.create(MJArtifactVersionEntityServer.prototype) as MJArtifactVersionEntityServer;
            const histDelete: MJArtifactVersionEntityServer['ResultHistory'] = [];
            Object.defineProperty(lockedDeleteAttempt, 'ResultHistory', { value: histDelete, writable: true });
            Object.defineProperty(lockedDeleteAttempt, 'IsSaved', { value: true, writable: true });
            Object.defineProperty(lockedDeleteAttempt, 'ID', { value: targetVersionId, writable: true });
            Object.defineProperty(lockedDeleteAttempt, 'ArtifactID', { value: targetArtifactId, writable: true });
            Object.defineProperty(lockedDeleteAttempt, 'ContextCurrentUser', { value: editor, writable: true });
            Object.defineProperty(lockedDeleteAttempt, 'ProviderToUse', { value: provider, configurable: true });
            Object.defineProperty(lockedDeleteAttempt, 'GetFieldByName', {
                value: () => ({ Dirty: false, OldValue: targetArtifactId }),
                configurable: true
            });
            expect(await lockedDeleteAttempt.Delete()).toBe(false);
            expect(histDelete[0]?.Message).toMatch(/lock|slide/i);
            runViewConfigSpy.mockRestore();
        } finally {
            superSaveSpy.mockRestore();
            superDeleteSpy.mockRestore();
        }
    });

    it('R5-1: Save() decodes MJ: Artifact Working States.YjsState via registered deserializer and fails closed when undecodable', async () => {
        const ownerId = '77777777-0000-4000-8000-000000000001';
        const editorId = '77777777-0000-4000-8000-000000000002';
        const artId = '77777777-0000-4000-8000-000000000003';
        const sysUserId = '00000000-0000-4000-8000-000000000001';
        const editor = new UserInfo(undefined, { ID: editorId, Email: 'editor@test.com', Name: 'Editor' });
        const sysUser = new UserInfo(undefined, { ID: sysUserId, Email: 'sys@test.com', Name: 'System' });
        vi.spyOn(UserCache.Instance, 'GetSystemUser').mockReturnValue(sysUser);
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(sysUser);
        vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolvePermissions').mockResolvedValue({
            ArtifactID: artId,
            CanRead: true,
            CanEdit: true,
            CanDelete: false,
            CanShare: false,
            Source: 'ArtifactPermission',
            Reason: 'Editor'
        });

        const superSaveSpy = vi
            .spyOn(BaseEntity.prototype, 'Save')
            .mockResolvedValue(true);

        try {
            const lockedWsText = [
                `<!-- mj-lock: owner-only user=${ownerId} -->`,
                '## Locked Working State Section',
                'Uncompacted confidential terms.'
            ].join('\n');
            const wsBytesB64 = Buffer.from('mock-yjs-update', 'utf8').toString('base64');

            const provider = {
                ProviderType: 'Database',
                Entities: [],
                RunView: vi.fn(async (params: RunViewParams, runUser?: UserInfo) => {
                    if (params.EntityName === 'MJ: Artifacts') {
                        return {
                            Success: true,
                            Results: [{ ID: artId, TypeID: 't-md', UserID: ownerId }],
                            RowCount: 1,
                            TotalRowCount: 1,
                            ExecutionTime: 1,
                            ErrorMessage: ''
                        };
                    }
                    if (params.EntityName === 'MJ: Artifact Versions') {
                        return {
                            Success: true,
                            Results: [{ ID: 'v-prev', VersionNumber: 1, Content: 'Old unlocked baseline', Configuration: null }],
                            RowCount: 1,
                            TotalRowCount: 1,
                            ExecutionTime: 1,
                            ErrorMessage: ''
                        };
                    }
                    if (params.EntityName === 'MJ: Artifact Working States') {
                        expect(runUser?.ID).toBe(sysUserId);
                        expect(params.Fields).toEqual(['ID', 'ArtifactID', 'YjsState']);
                        expect(params.IncludeBinaryFields).toBe(true);
                        return {
                            Success: true,
                            Results: [{ ID: 'ws-r51', ArtifactID: artId, YjsState: wsBytesB64 }],
                            RowCount: 1,
                            TotalRowCount: 1,
                            ExecutionTime: 1,
                            ErrorMessage: ''
                        };
                    }
                    return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 1, ErrorMessage: '' };
                })
            } as unknown as IMetadataProvider;

            const makeSave = () => {
                const ent = Object.create(MJArtifactVersionEntityServer.prototype) as MJArtifactVersionEntityServer;
                const hist: MJArtifactVersionEntityServer['ResultHistory'] = [];
                Object.defineProperty(ent, 'ResultHistory', { value: hist, writable: true });
                Object.defineProperty(ent, 'IsSaved', { value: false, writable: true });
                Object.defineProperty(ent, 'ArtifactID', { value: artId, writable: true });
                Object.defineProperty(ent, 'Content', { value: 'Old unlocked baseline overwritten', writable: true });
                Object.defineProperty(ent, 'Configuration', { value: null, writable: true });
                Object.defineProperty(ent, 'ContextCurrentUser', { value: editor, writable: true });
                Object.defineProperty(ent, 'ProviderToUse', { value: provider, configurable: true });
                Object.defineProperty(ent, 'GetFieldByName', {
                    value: () => ({ Dirty: true, OldValue: null }),
                    configurable: true
                });
                return { ent, hist };
            };

            // 1. Fails closed if YjsState exists and no deserializer is registered
            RegisterWorkingStateContentDeserializer(null);
            const noDeser = makeSave();
            expect(await noDeser.ent.Save()).toBe(false);
            expect(noDeser.hist[0]?.Message).toMatch(/unable to decode/i);

            // 2. With registered deserializer returning locked text, blocks non-owner overwrite
            RegisterWorkingStateContentDeserializer(() => lockedWsText);
            const lockedAttempt = makeSave();
            expect(await lockedAttempt.ent.Save()).toBe(false);
            expect(lockedAttempt.hist[0]?.Message).toMatch(/lock/i);

            // 3. S6-2: Corrupt YjsState throwing inside deserializer denies non-owner fail-closed,
            //    while owner skips working-state query & deserializer completely and succeeds.
            const corruptDeser = vi.fn(() => {
                throw new Error('corrupt Yjs binary frame');
            });
            RegisterWorkingStateContentDeserializer(corruptDeser);
            const nonOwnerCorrupt = makeSave();
            expect(await nonOwnerCorrupt.ent.Save()).toBe(false);
            expect(corruptDeser).toHaveBeenCalledTimes(1);
            expect(nonOwnerCorrupt.hist[0]?.Message).toMatch(/unable to decode/i);

            corruptDeser.mockClear();
            const ownerUser = { ID: ownerId, Email: 'owner@mj.local' } as UserInfo;
            const ownerSave = makeSave();
            Object.defineProperty(ownerSave.ent, 'ContextCurrentUser', { value: ownerUser, writable: true });
            superSaveSpy.mockResolvedValueOnce(true);
            expect(await ownerSave.ent.Save()).toBe(true);
            expect(corruptDeser).not.toHaveBeenCalled();

            // 4. R7-1: Oversized JSON workbook (> 128 sheets) is rejected cleanly on Save even for the artifact owner
            const oversizedWorkbookSave = makeSave();
            Object.defineProperty(oversizedWorkbookSave.ent, 'ContextCurrentUser', { value: ownerUser, writable: true });
            const oversizedJson = JSON.stringify({
                WorkbookID: 'save-bomb',
                Title: 'Too Many Sheets',
                Worksheets: Array.from({ length: 129 }, (_, idx) => ({
                    SheetID: `s-${idx + 1}`,
                    Name: `Sheet ${idx + 1}`,
                    Rows: [],
                    Columns: [],
                    Cells: {}
                }))
            });
            Object.defineProperty(oversizedWorkbookSave.ent, 'Content', { value: oversizedJson, writable: true });
            expect(await oversizedWorkbookSave.ent.Save()).toBe(false);
            expect(oversizedWorkbookSave.hist[0]?.Message).toMatch(/maximum sheet limit/i);

            // 5. R8-2: Saving a base64 .xlsx payload does NOT run EvaluateWorkbook synchronously on the main thread
            const xlsxSourceWb = SpreadsheetEngine.Instance.CreateEmptyWorkbook('SaveXlsxNoMainEval', ['Sheet1'], 3, 3);
            SpreadsheetEngine.Instance.SetCell(xlsxSourceWb, xlsxSourceWb.Worksheets[0].SheetID, 'A1', { Value: 5 }, false);
            SpreadsheetEngine.Instance.SetCell(xlsxSourceWb, xlsxSourceWb.Worksheets[0].SheetID, 'A2', { Formula: '=A1*4' }, false);
            const xlsxBytes = SpreadsheetEngine.Instance.ExportToXlsxBytes(xlsxSourceWb, false, {
                SkipEvaluate: true
            });
            const xlsxDataUrl = `data:application/vnd.openxmlformats-officedocument.spreadsheetml.sheet;base64,${Buffer.from(xlsxBytes).toString('base64')}`;

            const mainEvalSpy = vi.spyOn(SpreadsheetEngine.Instance, 'EvaluateWorkbook');
            const parseIsoSpy = vi.spyOn(SpreadsheetEngine.Instance, 'ParseWorkbookIsolated');
            try {
                const xlsxOwnerSave = makeSave();
                Object.defineProperty(xlsxOwnerSave.ent, 'ContextCurrentUser', { value: ownerUser, writable: true });
                Object.defineProperty(xlsxOwnerSave.ent, 'Content', { value: xlsxDataUrl, writable: true });
                superSaveSpy.mockResolvedValueOnce(true);
                expect(await xlsxOwnerSave.ent.Save()).toBe(true);
                expect(mainEvalSpy).not.toHaveBeenCalled();

                // R9-2: Non-owner Save() with .xlsx working state + prior version parses each distinct .xlsx payload
                // via ParseWorkbookIsolated cleanly once (zero redundant re-imports inside ValidateArtifactContentMutationAgainstLocks).
                parseIsoSpy.mockClear();
                RegisterWorkingStateContentDeserializer(() => xlsxDataUrl);
                const nonOwnerXlsxSave = makeSave();
                Object.defineProperty(nonOwnerXlsxSave.ent, 'ContextCurrentUser', { value: editor, writable: true });
                Object.defineProperty(nonOwnerXlsxSave.ent, 'Content', { value: xlsxDataUrl, writable: true });
                superSaveSpy.mockResolvedValueOnce(true);
                expect(await nonOwnerXlsxSave.ent.Save()).toBe(true);
                expect(mainEvalSpy).not.toHaveBeenCalled();
                expect(parseIsoSpy).toHaveBeenCalledTimes(1);

                // R10-1: Non-owner saving edited `.xlsx` with stripped `Configuration: null` when prior version
                // held owner `ProtectedRanges` inside `Configuration`, AND File-mode replacement (`FileID` swap)
                // when `Configuration` holds protected ranges must BOTH be refused despite preParsedXlsxCache.
                const cfgLockWb = SpreadsheetEngine.Instance.CreateEmptyWorkbook('CfgLockSave', ['Sheet1'], 3, 3);
                cfgLockWb.Worksheets[0].SheetID = xlsxSourceWb.Worksheets[0].SheetID;
                cfgLockWb.Worksheets[0].ProtectedRanges = [
                    { RangeID: 'r10-cfg-lock', Range: 'A1:B2', LockedByUserID: ownerId }
                ];
                const cfgLockJson = JSON.stringify(cfgLockWb);

                const editedXlsxWb = SpreadsheetEngine.Instance.CreateEmptyWorkbook('SaveXlsxEdited', ['Sheet1'], 3, 3);
                editedXlsxWb.Worksheets[0].SheetID = xlsxSourceWb.Worksheets[0].SheetID;
                SpreadsheetEngine.Instance.SetCell(editedXlsxWb, editedXlsxWb.Worksheets[0].SheetID, 'A1', { Value: 999 }, false);
                const editedXlsxDataUrl = `data:application/vnd.openxmlformats-officedocument.spreadsheetml.sheet;base64,${Buffer.from(
                    SpreadsheetEngine.Instance.ExportToXlsxBytes(editedXlsxWb, false, { SkipEvaluate: true })
                ).toString('base64')}`;

                const cfgLockProvider: Pick<IMetadataProvider, 'Entities' | 'RunView'> = {
                    Entities: [],
                    RunView: vi.fn(async (params: RunViewParams) => {
                        if (params.EntityName === 'MJ: Artifacts') {
                            return {
                                Success: true,
                                Results: [{ ID: artId, TypeID: 't-xlsx', UserID: ownerId }],
                                RowCount: 1,
                                TotalRowCount: 1,
                                ExecutionTime: 1,
                                ErrorMessage: ''
                            };
                        }
                        if (params.EntityName === 'MJ: Artifact Permissions') {
                            return {
                                Success: true,
                                Results: [{ CanEdit: true }],
                                RowCount: 1,
                                TotalRowCount: 1,
                                ExecutionTime: 1,
                                ErrorMessage: ''
                            };
                        }
                        if (params.EntityName === 'MJ: Artifact Versions') {
                            return {
                                Success: true,
                                Results: [
                                    {
                                        ID: 'ver-cfg-lock-1',
                                        VersionNumber: 1,
                                        Content: xlsxDataUrl,
                                        Configuration: cfgLockJson,
                                        ContentMode: 'File',
                                        FileID: 'file-orig-1'
                                    }
                                ],
                                RowCount: 1,
                                TotalRowCount: 1,
                                ExecutionTime: 1,
                                ErrorMessage: ''
                            };
                        }
                        return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 1, ErrorMessage: '' };
                    }) as IMetadataProvider['RunView']
                };

                const buildCfgSave = () => {
                    const ent = Object.create(MJArtifactVersionEntityServer.prototype) as MJArtifactVersionEntityServer;
                    const hist: MJArtifactVersionEntityServer['ResultHistory'] = [];
                    Object.defineProperty(ent, 'ResultHistory', { value: hist, writable: true });
                    Object.defineProperty(ent, 'IsSaved', { value: false, writable: true });
                    Object.defineProperty(ent, 'ArtifactID', { value: artId, writable: true });
                    Object.defineProperty(ent, 'VersionNumber', { value: 2, writable: true });
                    Object.defineProperty(ent, 'ContextCurrentUser', { value: editor, writable: true });
                    Object.defineProperty(ent, 'ProviderToUse', { value: cfgLockProvider, configurable: true });
                    Object.defineProperty(ent, 'GetFieldByName', {
                        value: () => ({ Dirty: true, OldValue: null }),
                        configurable: true
                    });
                    return { ent, hist };
                };

                RegisterWorkingStateContentDeserializer(null);
                const stripConfigSave = buildCfgSave();
                Object.defineProperty(stripConfigSave.ent, 'Content', { value: editedXlsxDataUrl, writable: true });
                Object.defineProperty(stripConfigSave.ent, 'Configuration', { value: null, writable: true });
                expect(await stripConfigSave.ent.Save()).toBe(false);
                expect(stripConfigSave.hist[0]?.Message).toMatch(/protected range/i);

                const wipeFileSave = buildCfgSave();
                Object.defineProperty(wipeFileSave.ent, 'ContentMode', { value: 'File', writable: true });
                Object.defineProperty(wipeFileSave.ent, 'FileID', { value: 'file-swapped-2', writable: true });
                Object.defineProperty(wipeFileSave.ent, 'Content', { value: '', writable: true });
                Object.defineProperty(wipeFileSave.ent, 'Configuration', { value: null, writable: true });
                expect(await wipeFileSave.ent.Save()).toBe(false);
                expect(wipeFileSave.hist[0]?.Message).toMatch(/File-mode|protected range/i);
            } finally {
                mainEvalSpy.mockRestore();
                parseIsoSpy.mockRestore();
            }
        } finally {
            RegisterWorkingStateContentDeserializer(null);
            superSaveSpy.mockRestore();
        }
    });
});

describe('MJArtifactVersionEntityServer — Video Production transaction rollback & atomic delete cascades (Round 3 H1 + H2 + M1)', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('restores IsSaved=false and Dirty=true when standalone Video Production Save() rolls back after link reconciliation failure so retry performs a real write (Round 3 H1)', async () => {
        const owner = new UserInfo(null, {
            ID: '11111111-1111-4111-8111-111111111111',
            Name: 'owner@example.com',
            Email: 'owner@example.com',
            IsActive: true,
            Type: 'User',
            UserRoles: [{ RoleID: CACHE_ROLE_ID, Role: 'Developer' }],
        });
        const systemUser = makeUser('22222222-2222-4222-8222-222222222222', 'system@example.com');
        const artifactId = '33333333-3333-4333-8333-333333333333';
        const mp4FileId = '44444444-4444-4444-8444-444444444444';
        const versionId = '55555555-5555-4555-8555-555555555555';
        const specJson = JSON.stringify({ Output: { Videos: { '16:9': { FileID: mp4FileId } } } });

        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(systemUser);
        vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolvePermissions').mockResolvedValue({
            ArtifactID: artifactId,
            CanRead: true,
            CanEdit: true,
            CanShare: true,
            CanDelete: true,
            Source: 'Owner',
            Reason: 'Artifact owner',
        });

        let providerSaveCount = 0;
        let linkSaveAttempts = 0;
        let rollbackCount = 0;
        let commitCount = 0;

        const provider = new TestServerVersionProvider(async (params) => {
            if (params.EntityName === 'MJ: Artifacts') {
                return {
                    Success: true,
                    Results: [{ ID: artifactId, Type: 'Video Production', UserID: owner.ID }],
                    RowCount: 1,
                    TotalRowCount: 1,
                    ExecutionTime: 1,
                    ErrorMessage: '',
                };
            }
            if (params.EntityName === 'MJ: Files') {
                return {
                    Success: true,
                    Results: [{ ID: mp4FileId }],
                    RowCount: 1,
                    TotalRowCount: 1,
                    ExecutionTime: 1,
                    ErrorMessage: '',
                };
            }
            return {
                Success: true,
                Results: [],
                RowCount: 0,
                TotalRowCount: 0,
                ExecutionTime: 1,
                ErrorMessage: '',
            };
        });

        // Add MJ: Artifacts, MJ: Files, and MJ: File Entity Record Links metadata to test provider
        const extraEntities = new Map<string, EntityInfo>([
            [
                'mj: artifacts',
                new EntityInfo({
                    ID: '66666666-6666-4666-8666-666666666666',
                    Name: 'MJ: Artifacts',
                    Status: 'Active',
                    IncludeInAPI: true,
                }),
            ],
            [
                'mj: files',
                new EntityInfo({
                    ID: '77777777-7777-4777-8777-777777777777',
                    Name: 'MJ: Files',
                    Status: 'Active',
                    IncludeInAPI: true,
                }),
            ],
            [
                'mj: file entity record links',
                new EntityInfo({
                    ID: '88888888-8888-4888-8888-888888888888',
                    Name: 'MJ: File Entity Record Links',
                    Status: 'Active',
                    IncludeInAPI: true,
                }),
            ],
        ]);
        const origEntityByName = provider.EntityByName.bind(provider);
        vi.spyOn(provider, 'EntityByName').mockImplementation(
            (name: string) => extraEntities.get(name.trim().toLowerCase()) ?? origEntityByName(name),
        );

        vi.spyOn(provider, 'BeginEntityTransaction').mockImplementation(async () => ({
            IsNested: false,
            Commit: async () => {
                commitCount += 1;
            },
            Rollback: async () => {
                rollbackCount += 1;
            },
        }));

        const savedPayloads: Array<{ Content: string | null; Configuration: string | null; ContentSizeBytes: number | null; ContentHash: string | null }> = [];
        vi.spyOn(provider, 'Save').mockImplementation(async (entity) => {
            providerSaveCount += 1;
            const ver = entity as MJArtifactVersionEntityServer;
            const snap = {
                Content: ver.Content ?? null,
                Configuration: ver.Configuration ?? null,
                ContentSizeBytes: ver.ContentSizeBytes ?? null,
                ContentHash: ver.ContentHash ?? null,
            };
            savedPayloads.push(snap);
            if (entity.TransactionGroup) {
                entity.TransactionGroup.AddTransaction(
                    new TransactionItem(entity, 'Update', 'EXEC spUpdateArtifactVersion', snap, {}, () => undefined),
                );
            }
            return {
                ID: (entity as Partial<MJArtifactVersionEntity>).ID || versionId,
                ArtifactID: artifactId,
                VersionNumber: 1,
                Content: snap.Content ?? specJson,
                Configuration: snap.Configuration,
                ContentHash: snap.ContentHash,
                ContentSizeBytes: snap.ContentSizeBytes,
            };
        });

        vi.spyOn(provider, 'GetEntityObject').mockImplementation((async (entityName: string) => {
            if (entityName === 'MJ: File Entity Record Links') {
                return {
                    FileID: '',
                    EntityID: '',
                    RecordID: '',
                    TransactionGroup: null,
                    NewRecord: vi.fn(),
                    LatestResult: { CompleteMessage: 'Simulated transient link DB error' },
                    Save: vi.fn(async () => {
                        linkSaveAttempts += 1;
                        return linkSaveAttempts >= 2;
                    }),
                    Delete: vi.fn().mockResolvedValue(true),
                };
            }
            throw new Error(`Unexpected GetEntityObject: ${entityName}`);
        }) as IMetadataProvider['GetEntityObject']);

        const versionMeta = new EntityInfo({
            ID: VERSION_ENTITY_ID,
            Name: 'MJ: Artifact Versions',
            SchemaName: '__mj',
            BaseTable: 'ArtifactVersion',
            BaseView: 'vwArtifactVersions',
            AllowCreateAPI: true,
            AllowUpdateAPI: true,
            AllowDeleteAPI: true,
            IncludeInAPI: true,
            Status: 'Active',
            EntityFields: [
                { ID: 'f-id', EntityID: VERSION_ENTITY_ID, Name: 'ID', CodeName: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, Sequence: 1, Status: 'Active' },
                { ID: 'f-art', EntityID: VERSION_ENTITY_ID, Name: 'ArtifactID', CodeName: 'ArtifactID', Type: 'uniqueidentifier', Sequence: 2, Status: 'Active' },
                { ID: 'f-ver', EntityID: VERSION_ENTITY_ID, Name: 'VersionNumber', CodeName: 'VersionNumber', Type: 'int', Sequence: 3, Status: 'Active' },
                { ID: 'f-content', EntityID: VERSION_ENTITY_ID, Name: 'Content', CodeName: 'Content', Type: 'nvarchar', Sequence: 4, Status: 'Active' },
                { ID: 'f-config', EntityID: VERSION_ENTITY_ID, Name: 'Configuration', CodeName: 'Configuration', Type: 'nvarchar', Sequence: 5, Status: 'Active' },
                { ID: 'f-mime', EntityID: VERSION_ENTITY_ID, Name: 'MimeType', CodeName: 'MimeType', Type: 'nvarchar', Sequence: 6, Status: 'Active' },
                { ID: 'f-mode', EntityID: VERSION_ENTITY_ID, Name: 'ContentMode', CodeName: 'ContentMode', Type: 'nvarchar', Sequence: 7, Status: 'Active' },
                { ID: 'f-file', EntityID: VERSION_ENTITY_ID, Name: 'FileID', CodeName: 'FileID', Type: 'uniqueidentifier', Sequence: 8, Status: 'Active' },
                { ID: 'f-user', EntityID: VERSION_ENTITY_ID, Name: 'UserID', CodeName: 'UserID', Type: 'uniqueidentifier', Sequence: 9, Status: 'Active' },
                { ID: 'f-hash', EntityID: VERSION_ENTITY_ID, Name: 'ContentHash', CodeName: 'ContentHash', Type: 'nvarchar', Sequence: 10, Status: 'Active', AllowUpdateAPI: true },
                { ID: 'f-bytes', EntityID: VERSION_ENTITY_ID, Name: 'ContentSizeBytes', CodeName: 'ContentSizeBytes', Type: 'int', Sequence: 11, Status: 'Active', AllowUpdateAPI: true },
            ],
            EntityPermissions: [
                { ID: 'p-dev', EntityID: VERSION_ENTITY_ID, RoleID: CACHE_ROLE_ID, CanRead: true, CanCreate: true, CanUpdate: true, CanDelete: true },
            ],
        });
        const ent = new MJArtifactVersionEntityServer(versionMeta);
        Object.defineProperty(ent, 'ProviderToUse', { value: provider, configurable: true });
        ent.ContextCurrentUser = owner;
        ent.NewRecord();
        ent.ID = versionId;
        ent.ArtifactID = artifactId;
        ent.VersionNumber = 1;
        ent.Content = specJson;
        vi.spyOn(ent, 'Validate').mockReturnValue({ Success: true, Errors: [] });

        // First save fails during link reconciliation -> transaction rolls back AND entity state reverts!
        expect(await ent.Save()).toBe(false);
        expect(rollbackCount).toBe(1);
        expect(commitCount).toBe(0);
        expect(ent.IsSaved).toBe(false);
        expect(ent.Dirty).toBe(true);
        expect(providerSaveCount).toBe(1);

        // Retry on the SAME entity instance (like SaveEntityWithTransientRetry) MUST perform a fresh DB write!
        expect(await ent.Save()).toBe(true);
        expect(providerSaveCount).toBe(2);
        expect(commitCount).toBe(1);
        expect(ent.IsSaved).toBe(true);

        // Round 6 H1: Load persisted '{}', queue an update with video spec in a TransactionGroup, then
        // restore Content back to '{}' (Dirty === false!) and save again with IgnoreDirtyState: true ->
        // Save() MUST still reconcile and call group.CancelPendingTransaction()!
        for (const field of versionMeta.Fields) {
            if (field.Name === 'Content' || field.Name === 'Configuration') {
                field.AllowUpdateAPI = true;
            }
        }
        await ent.LoadFromData(
            { ID: versionId, ArtifactID: artifactId, VersionNumber: 1, Content: '{}', Configuration: null },
            true,
        );
        const group = new (class extends TransactionGroupBase {
            protected async HandleSubmit(): Promise<TransactionResult[]> {
                return [];
            }
        })();
        ent.TransactionGroup = group;
        const cancelSpy = vi.spyOn(group, 'CancelPendingTransaction');

        for (const content of [specJson, '{}']) {
            ent.Content = content;
            MarkTrustedCompactionVersionSave(ent);
            expect(await ent.Save({ IgnoreDirtyState: true })).toBe(true);
        }
        expect(cancelSpy).toHaveBeenCalledOnce();

        // Round 7 H1 + Round 8 H1: System-user grouped ordinary Save() (without IgnoreDirtyState)
        // restoring persisted '{}' on a null-MIME Text-mode version MUST coalesce superseded queued
        // version update(s), recompute ContentHash/ContentSizeBytes (2 bytes for '{}'), invoke
        // provider.Save twice, and cancel the queued link creation so submitted content matches links!
        vi.spyOn(UserCache.Instance, 'GetSystemUser').mockReturnValue(owner);
        vi.mocked(WellKnownUserSource.Instance.GetSystemUser).mockResolvedValue(owner);
        await ent.LoadFromData(
            { ID: versionId, ArtifactID: artifactId, VersionNumber: 1, Content: '{}', Configuration: null, MimeType: null },
            true,
        );
        const sysGroup = new (class extends TransactionGroupBase {
            protected async HandleSubmit(): Promise<TransactionResult[]> {
                return [];
            }
        })();
        ent.TransactionGroup = sysGroup;
        const sysCancelSpy = vi.spyOn(sysGroup, 'CancelPendingTransaction');
        const sysCancelItemsSpy = vi.spyOn(sysGroup, 'CancelPendingItems');
        vi.mocked(provider.Save).mockClear();
        savedPayloads.length = 0;

        for (const content of [specJson, '{}']) {
            ent.Content = content;
            MarkTrustedCompactionVersionSave(ent);
            expect(await ent.Save()).toBe(true);
        }
        expect(sysCancelSpy).toHaveBeenCalledOnce();
        expect(sysCancelItemsSpy).toHaveBeenCalledOnce();
        expect(provider.Save).toHaveBeenCalledTimes(2);
        expect(sysGroup.GetPendingItemsForEntity(ent)).toHaveLength(1);
        expect(savedPayloads[1]?.Content).toBe('{}');
        expect(savedPayloads[1]?.Configuration).toBeNull();
        expect(savedPayloads[1]?.ContentSizeBytes).toBe(2);
        expect(savedPayloads[1]?.ContentHash).toBe(
            createHash('sha256').update('{}', 'utf8').digest('hex'),
        );

        // Round 9 H1: Coalescing a grouped replacement MUST preserve ConcurrencyCheck: 'enforce'
        // (never forcing IgnoreDirtyState: true!).
        ent.Content = '{"Status":"Final"}';
        MarkTrustedCompactionVersionSave(ent);
        expect(await ent.Save({ ConcurrencyCheck: 'enforce' })).toBe(true);
        const lastSaveOptions = vi.mocked(provider.Save).mock.calls.at(-1)?.[2];
        expect(lastSaveOptions?.IgnoreDirtyState).not.toBe(true);
        expect(lastSaveOptions?.ConcurrencyCheck).toBe('enforce');

        // Round 9 H3: A failed grouped Save() MUST leave zero executable pending statements in the group!
        linkSaveAttempts = 0;
        const failedGroup = new (class extends TransactionGroupBase {
            protected async HandleSubmit(): Promise<TransactionResult[]> {
                return [];
            }
        })();
        ent.TransactionGroup = failedGroup;
        ent.Content = specJson;
        MarkTrustedCompactionVersionSave(ent);
        expect(await ent.Save()).toBe(false);
        expect(failedGroup.GetPendingItemsForEntity(ent)).toHaveLength(0);

        // Round 10 H3, H4, H6: Failed replacement save preserves concurrent sibling AND previously
        // accepted link insert; external CancelPendingTransaction(ent) cancels dependent link inserts!
        for (const cancel of [true, false]) {
            const g = new (class extends TransactionGroupBase {
                protected async HandleSubmit(): Promise<TransactionResult[]> {
                    return [];
                }
            })();

            const b = '19999999-9999-4999-8999-999999999999';
            const before = JSON.stringify({
                Output: { PosterFileID: mp4FileId, CaptionsFileID: b },
            });
            const oldLink = { FileID: b, Delete: async () => false };

            vi.spyOn(provider, 'RunView').mockImplementation(async (p) => ({
                Success: true,
                Results:
                    p.EntityName === 'MJ: File Entity Record Links'
                        ? [oldLink]
                        : p.EntityName === 'MJ: Files'
                          ? [{ ID: mp4FileId }, { ID: b }]
                          : p.EntityName === 'MJ: Artifacts'
                            ? [{ Type: 'Video Production' }]
                            : [],
                RowCount: 0,
                TotalRowCount: 0,
                ExecutionTime: 1,
                ErrorMessage: '',
            }));

            await ent.LoadFromData(
                {
                    ID: versionId,
                    ArtifactID: artifactId,
                    VersionNumber: 1,
                    Content: before,
                    Configuration: JSON.stringify({ managedVideoFileIds: [b] }),
                },
                true,
            );

            ent.TransactionGroup = g;
            const linkRow = new MJArtifactVersionEntityServer(versionMeta);
            vi.spyOn(linkRow, 'NewRecord').mockReturnValue(true);
            vi.spyOn(linkRow, 'Save').mockImplementation(async () => {
                g.AddTransaction(
                    new TransactionItem(linkRow, 'Create', 'LINK', {}, {}, () => {}),
                );
                return true;
            });
            vi.mocked(provider.GetEntityObject).mockResolvedValue(linkRow);

            const save = (content: string) => {
                ent.Content = content;
                MarkTrustedCompactionVersionSave(ent);
                return ent.Save();
            };

            expect(await save(before + ' ')).toBe(true);
            const sibling = new MJArtifactVersionEntityServer(versionMeta);

            oldLink.Delete = async () => {
                g.AddTransaction(
                    new TransactionItem(sibling, 'Update', 'SIBLING', {}, {}, () => {}),
                );
                return false;
            };

            if (cancel) {
                // R11-H4: Re-saving the same content (coalescing) and THEN cancelling the replacement
                // MUST still cancel the carried-forward dependent link insert!
                expect(await save(before + '  ')).toBe(true);
                expect(g.CancelPendingTransaction(ent)).toBe(true);
                expect(g.GetPendingItemsForEntity(linkRow)).toHaveLength(0);
                g.Abort();
                continue;
            }

            expect(await save('{}')).toBe(false);
            expect(g.GetPendingItemsForEntity(sibling)).toHaveLength(1);
            expect(g.GetPendingItemsForEntity(linkRow)).toHaveLength(1);
            g.Abort();
        }

        // R11-H5 + R11-H7 + R11-H8:
        // (1) Throwing GetEntityObject on 2nd link rolls back 1st queued link insert (zero leak).
        // (2) Saving a second clean entity instance of the same version cancels instance A's queued update & link.
        // (3) Mutating Content while super.Save() awaits does not diverge reconciliation from persisted Content.
        const gExtra = new (class extends TransactionGroupBase {
            protected async HandleSubmit(): Promise<TransactionResult[]> {
                return [];
            }
        })();
        const f1 = '18888888-8888-4888-8888-888888888881';
        const f2 = '18888888-8888-4888-8888-888888888882';
        vi.spyOn(provider, 'RunView').mockImplementation(async (p) => ({
            Success: true,
            Results:
                p.EntityName === 'MJ: Files'
                    ? [{ ID: f1 }, { ID: f2 }]
                    : p.EntityName === 'MJ: Artifacts'
                      ? [{ Type: 'Video Production' }]
                      : [],
            RowCount: 0,
            TotalRowCount: 0,
            ExecutionTime: 1,
            ErrorMessage: '',
        }));
        await ent.LoadFromData(
            { ID: versionId, ArtifactID: artifactId, VersionNumber: 1, Content: '{}', Configuration: null },
            true,
        );
        ent.TransactionGroup = gExtra;
        let getLinkCalls = 0;
        const firstLinkRow = new MJArtifactVersionEntityServer(versionMeta);
        vi.spyOn(firstLinkRow, 'NewRecord').mockReturnValue(true);
        vi.spyOn(firstLinkRow, 'Save').mockImplementation(async () => {
            gExtra.AddTransaction(new TransactionItem(firstLinkRow, 'Create', 'LINK1', {}, {}, () => {}));
            return true;
        });
        vi.mocked(provider.GetEntityObject).mockImplementation((async () => {
            getLinkCalls++;
            if (getLinkCalls === 1) {
                return firstLinkRow;
            }
            throw new Error('Simulated GetEntityObject throw on 2nd link');
        }) as IMetadataProvider['GetEntityObject']);
        ent.Content = JSON.stringify({ Output: { PosterFileID: f1, CaptionsFileID: f2 } });
        MarkTrustedCompactionVersionSave(ent);
        await expect(ent.Save()).rejects.toThrow(/Simulated GetEntityObject throw/);
        // R11-H5: Both the version item AND the 1st queued link insert MUST be rolled back!
        expect(gExtra.GetAllPendingItemsSnapshot()).toHaveLength(0);

        // R11-H7: Instance A queues an update adding f1; clean Instance B for the SAME versionId reverts it!
        vi.mocked(provider.GetEntityObject).mockResolvedValue(firstLinkRow);
        ent.Content = JSON.stringify({ Output: { PosterFileID: f1 } });
        MarkTrustedCompactionVersionSave(ent);
        expect(await ent.Save()).toBe(true);
        expect(gExtra.GetPendingItemsForEntity(ent)).toHaveLength(1);
        expect(gExtra.GetPendingItemsForEntity(firstLinkRow)).toHaveLength(1);

        const entB = new MJArtifactVersionEntityServer(versionMeta);
        Object.defineProperty(entB, 'ProviderToUse', { value: provider, configurable: true });
        entB.ContextCurrentUser = owner;
        await entB.LoadFromData(
            {
                ID: versionId,
                ArtifactID: artifactId,
                VersionNumber: 1,
                Content: '{}',
                Configuration: null,
                ContentHash: createHash('sha256').update('{}', 'utf8').digest('hex'),
                ContentSizeBytes: 2,
            },
            true,
        );
        vi.spyOn(entB, 'Validate').mockReturnValue({ Success: true, Errors: [] });
        entB.TransactionGroup = gExtra;
        MarkTrustedCompactionVersionSave(entB);
        expect(await entB.Save()).toBe(true);
        // Instance A's queued update AND f1's link insert MUST BOTH be cancelled!
        expect(gExtra.GetPendingItemsForEntity(ent)).toHaveLength(0);
        expect(gExtra.GetPendingItemsForEntity(firstLinkRow)).toHaveLength(0);
        expect(gExtra.GetAllPendingItemsSnapshot()).toHaveLength(0);
        gExtra.Abort();

        // R12-H2 (Astra reproducer): Version A creates a pending link, Version B reuses it,
        // cancelling A retains the link for B, and THEN cancelling B MUST cancel the shared link!
        const gShared = new (class extends TransactionGroupBase {
            protected async HandleSubmit(): Promise<TransactionResult[]> {
                return [];
            }
        })();
        const sharedLinkRow = new MJArtifactVersionEntityServer(versionMeta);
        vi.spyOn(sharedLinkRow, 'NewRecord').mockReturnValue(true);
        vi.spyOn(sharedLinkRow, 'Save').mockImplementation(async () => {
            gShared.AddTransaction(new TransactionItem(sharedLinkRow, 'Create', 'SHARED_LINK', {}, {}, () => {}));
            return true;
        });
        vi.mocked(provider.GetEntityObject).mockResolvedValue(sharedLinkRow);
        await ent.LoadFromData(
            { ID: versionId, ArtifactID: artifactId, VersionNumber: 1, Content: '{}', Configuration: null },
            true,
        );
        ent.TransactionGroup = gShared;
        ent.Content = JSON.stringify({ Output: { PosterFileID: f1 } });
        MarkTrustedCompactionVersionSave(ent);
        expect(await ent.Save()).toBe(true);
        expect(gShared.GetPendingItemsForEntity(sharedLinkRow)).toHaveLength(1);

        const otherVersion = new MJArtifactVersionEntityServer(versionMeta);
        Object.defineProperty(otherVersion, 'ProviderToUse', { value: provider, configurable: true });
        otherVersion.ContextCurrentUser = owner;
        await otherVersion.LoadFromData(
            { ID: '28888888-8888-4888-8888-888888888882', ArtifactID: artifactId, VersionNumber: 2, Content: '{}', Configuration: null },
            true,
        );
        vi.spyOn(otherVersion, 'Validate').mockReturnValue({ Success: true, Errors: [] });
        otherVersion.TransactionGroup = gShared;
        otherVersion.Content = JSON.stringify({ Output: { PosterFileID: f1 } });
        MarkTrustedCompactionVersionSave(otherVersion);
        expect(await otherVersion.Save()).toBe(true);

        expect(gShared.CancelPendingTransaction(ent)).toBe(true);
        expect(gShared.GetPendingItemsForEntity(sharedLinkRow)).toHaveLength(1);
        expect(gShared.CancelPendingTransaction(otherVersion)).toBe(true);
        expect(gShared.GetPendingItemsForEntity(sharedLinkRow)).toHaveLength(0);
        gShared.Abort();

        // R12-H3 (Astra reproducer): Mutating Content during BeginEntityTransaction() MUST reject
        // Save() and roll back instead of persisting '{}' while creating links for prior Content!
        ent.TransactionGroup = null;
        await ent.LoadFromData(
            { ID: versionId, ArtifactID: artifactId, VersionNumber: 1, Content: '{}', Configuration: null },
            true,
        );
        ent.Content = JSON.stringify({ Output: { PosterFileID: f1 } });
        MarkTrustedCompactionVersionSave(ent);
        let h3RolledBack = false;
        let h3LinkSaves = 0;
        const h3LinkRow = new MJArtifactVersionEntityServer(versionMeta);
        vi.spyOn(h3LinkRow, 'NewRecord').mockReturnValue(true);
        vi.spyOn(h3LinkRow, 'Save').mockImplementation(async () => {
            h3LinkSaves++;
            return true;
        });
        vi.mocked(provider.GetEntityObject).mockResolvedValue(h3LinkRow);
        vi.mocked(provider.BeginEntityTransaction).mockImplementationOnce(async () => {
            ent.Content = '{}';
            return {
                IsNested: false,
                Commit: async () => {},
                Rollback: async () => {
                    h3RolledBack = true;
                },
            };
        });
        expect(await ent.Save()).toBe(false);
        expect(h3RolledBack).toBe(true);
        expect(h3LinkSaves).toBe(0);

        // R13-H1: Lowercase caller ArtifactID/FileID with UPPERCASE database return row (SQL Server
        // casing) + DB-default ContentMode='Text' MUST NOT trigger a false concurrent-mutation rollback!
        const lowerArtifactId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
        const upperArtifactId = lowerArtifactId.toUpperCase();
        const lowerFileId = '11111111-aaaa-4bbb-8ccc-222222222222';
        const upperFileId = lowerFileId.toUpperCase();
        vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolvePermissions').mockResolvedValue({
            ArtifactID: lowerArtifactId,
            CanRead: true,
            CanEdit: true,
            CanShare: true,
            CanDelete: true,
            Source: 'Owner',
            Reason: 'Artifact owner',
        });
        vi.spyOn(provider, 'RunView').mockImplementation(async (p) => ({
            Success: true,
            Results:
                p.EntityName === 'MJ: Files'
                    ? [{ ID: upperFileId }]
                    : p.EntityName === 'MJ: Artifacts'
                      ? [{ Type: 'Video Production' }]
                      : [],
            RowCount: 0,
            TotalRowCount: 0,
            ExecutionTime: 1,
            ErrorMessage: '',
        }));
        vi.mocked(provider.Save).mockImplementationOnce(async (e: BaseEntity) => {
            const v = e as MJArtifactVersionEntityServer;
            return {
                ID: v.ID,
                ArtifactID: upperArtifactId,
                VersionNumber: v.VersionNumber,
                Content: v.Content,
                Configuration: v.Configuration,
                ContentMode: 'Text',
                FileID: upperFileId,
                ContentHash: v.ContentHash,
                ContentSizeBytes: v.ContentSizeBytes,
            };
        });
        const casingEnt = new MJArtifactVersionEntityServer(versionMeta);
        Object.defineProperty(casingEnt, 'ProviderToUse', { value: provider, configurable: true });
        casingEnt.ContextCurrentUser = owner;
        casingEnt.NewRecord();
        casingEnt.ID = '99999999-aaaa-4bbb-8ccc-888888888888';
        casingEnt.ArtifactID = lowerArtifactId;
        casingEnt.VersionNumber = 1;
        casingEnt.FileID = lowerFileId;
        casingEnt.Content = JSON.stringify({ Output: { PosterFileID: lowerFileId } });
        vi.spyOn(casingEnt, 'Validate').mockReturnValue({ Success: true, Errors: [] });
        expect(await casingEnt.Save()).toBe(true);
        expect(casingEnt.ArtifactID).toBe(upperArtifactId);
    });

    it('validates persisted before-image and parent artifact BEFORE cascading deletes on version Delete() (Round 3 H2 + M1)', async () => {
        const owner = makeUser('11111111-1111-4111-8111-111111111111', 'owner@example.com');
        const systemUser = makeUser('22222222-2222-4222-8222-222222222222', 'system@example.com');
        const artifactId = '33333333-3333-4333-8333-333333333333';
        const versionId = '55555555-5555-4555-8555-555555555555';
        const attrDeleteSpy = vi.fn().mockResolvedValue(true);
        const guestLinkDeleteSpy = vi.fn().mockResolvedValue(true);

        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(systemUser);
        vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolvePermissions').mockResolvedValue({
            ArtifactID: artifactId,
            CanRead: true,
            CanEdit: true,
            CanShare: true,
            CanDelete: true,
            Source: 'Owner',
            Reason: 'Artifact owner',
        });

        let parentRows: Array<{ ID: string; Type: string }> = [];
        let versionRows: Array<{ ID: string; ArtifactID: string | null; Content: string; Configuration: null; MimeType: string | null }> = [];

        const provider = new TestServerVersionProvider(async (params) => {
            if (params.EntityName === 'MJ: Artifact Versions') {
                return {
                    Success: true,
                    Results: versionRows,
                    RowCount: versionRows.length,
                    TotalRowCount: versionRows.length,
                    ExecutionTime: 1,
                    ErrorMessage: '',
                };
            }
            if (params.EntityName === 'MJ: Artifacts') {
                return {
                    Success: true,
                    Results: parentRows,
                    RowCount: parentRows.length,
                    TotalRowCount: parentRows.length,
                    ExecutionTime: 1,
                    ErrorMessage: '',
                };
            }
            if (params.EntityName === 'MJ: Artifact Version Attributes') {
                return {
                    Success: true,
                    Results: [{ ID: '77777777-7777-4777-8777-777777777777' }],
                    RowCount: 1,
                    TotalRowCount: 1,
                    ExecutionTime: 1,
                    ErrorMessage: '',
                };
            }
            if (params.EntityName === 'MJ: Artifact Guest Share Links') {
                return {
                    Success: true,
                    Results: [{ ID: '88888888-8888-4888-8888-888888888888', MagicLinkInviteID: null }],
                    RowCount: 1,
                    TotalRowCount: 1,
                    ExecutionTime: 1,
                    ErrorMessage: '',
                };
            }
            return {
                Success: true,
                Results: [],
                RowCount: 0,
                TotalRowCount: 0,
                ExecutionTime: 1,
                ErrorMessage: '',
            };
        });

        vi.spyOn(provider, 'GetEntityObject').mockImplementation((async (entityName: string) => {
            if (entityName === 'MJ: Artifact Version Attributes') {
                return { Load: vi.fn().mockResolvedValue(true), Delete: attrDeleteSpy, LatestResult: { Message: '' } };
            }
            if (entityName === 'MJ: Artifact Guest Share Links') {
                return { Load: vi.fn().mockResolvedValue(true), Delete: guestLinkDeleteSpy, LatestResult: { Message: '' } };
            }
            throw new Error(`Unexpected GetEntityObject: ${entityName}`);
        }) as IMetadataProvider['GetEntityObject']);

        const superDeleteSpy = vi.spyOn(BaseEntity.prototype, 'Delete').mockResolvedValue(true);

        const buildDeleteTarget = () => {
            const ent = Object.create(MJArtifactVersionEntityServer.prototype) as MJArtifactVersionEntityServer;
            const hist: Array<{ Message?: string }> = [];
            Object.defineProperty(ent, 'ID', { value: versionId, writable: true });
            Object.defineProperty(ent, 'ArtifactID', { value: artifactId, writable: true });
            Object.defineProperty(ent, 'ContextCurrentUser', { value: owner, writable: true });
            Object.defineProperty(ent, 'ProviderToUse', { value: provider, configurable: true });
            Object.defineProperty(ent, 'ResultHistory', { value: hist, writable: true });
            return ent;
        };

        // Case 1 (H2): Missing persisted version before-image -> Delete returns false AND ZERO dependent records deleted!
        versionRows = [];
        parentRows = [{ ID: artifactId, Type: 'Video Production' }];
        expect(await buildDeleteTarget().Delete()).toBe(false);
        expect(attrDeleteSpy).not.toHaveBeenCalled();
        expect(guestLinkDeleteSpy).not.toHaveBeenCalled();
        expect(superDeleteSpy).not.toHaveBeenCalled();

        // Case 2 (M1): Persisted version exists, but parent MJ: Artifacts lookup returns 0 rows -> Delete returns false AND ZERO dependent records deleted!
        versionRows = [{ ID: versionId, ArtifactID: artifactId, Content: '{}', Configuration: null, MimeType: null }];
        parentRows = [];
        expect(await buildDeleteTarget().Delete()).toBe(false);
        expect(attrDeleteSpy).not.toHaveBeenCalled();
        expect(guestLinkDeleteSpy).not.toHaveBeenCalled();
        expect(superDeleteSpy).not.toHaveBeenCalled();

        // Case 3 (R4-H1): Empty parent lookup with Video Production MIME type MUST still fail closed!
        versionRows = [{ ID: versionId, ArtifactID: artifactId, Content: '{}', Configuration: null, MimeType: 'application/vnd.mj.video-production+json' }];
        parentRows = [];
        expect(await buildDeleteTarget().Delete()).toBe(false);
        expect(attrDeleteSpy).not.toHaveBeenCalled();
        expect(guestLinkDeleteSpy).not.toHaveBeenCalled();
        expect(superDeleteSpy).not.toHaveBeenCalled();

        // Case 4 (R4-H1): Persisted version missing ArtifactID MUST fail closed without falling back to in-memory ArtifactID!
        versionRows = [{ ID: versionId, ArtifactID: null, Content: '{}', Configuration: null, MimeType: null }];
        parentRows = [{ ID: artifactId, Type: 'Video Production' }];
        expect(await buildDeleteTarget().Delete()).toBe(false);
        expect(attrDeleteSpy).not.toHaveBeenCalled();
        expect(guestLinkDeleteSpy).not.toHaveBeenCalled();
        expect(superDeleteSpy).not.toHaveBeenCalled();

        // Case 5 (R4-H1): Persisted ArtifactID differing from authorized artifact MUST fail closed!
        parentRows = [{ ID: artifactId, Type: 'Video Production' }];
        versionRows = [{ ID: versionId, ArtifactID: systemUser.ID, Content: '{}', Configuration: null, MimeType: null }];
        expect(await buildDeleteTarget().Delete()).toBe(false);
        expect(attrDeleteSpy).not.toHaveBeenCalled();
        expect(guestLinkDeleteSpy).not.toHaveBeenCalled();
        expect(superDeleteSpy).not.toHaveBeenCalled();

        // Case 6 (R5-H1): Mutating this.ArtifactID during async permission resolution MUST NOT bypass
        // persisted-vs-authorized ArtifactID validation!
        const mutatedTarget = buildDeleteTarget();
        const otherArtifactId = '99999999-9999-4999-8999-999999999999';
        parentRows = [{ ID: otherArtifactId, Type: 'Video Production' }];
        versionRows = [{ ID: versionId, ArtifactID: otherArtifactId, Content: '{}', Configuration: null, MimeType: null }];
        vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolvePermissions').mockImplementationOnce(async () => {
            mutatedTarget.ArtifactID = otherArtifactId;
            return {
                ArtifactID: artifactId,
                CanRead: true,
                CanEdit: true,
                CanShare: true,
                CanDelete: true,
                Source: 'Owner',
                Reason: 'Artifact owner',
            };
        });
        expect(await mutatedTarget.Delete()).toBe(false);
        expect(attrDeleteSpy).not.toHaveBeenCalled();
        expect(guestLinkDeleteSpy).not.toHaveBeenCalled();
        expect(superDeleteSpy).not.toHaveBeenCalled();
    });
});
