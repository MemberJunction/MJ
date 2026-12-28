import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    BaseEntity,
    EntityInfo,
    IMetadataProvider,
    IRunViewProvider,
    RunViewParams,
    RunViewResult,
    UserInfo,
    WellKnownUserSource
} from '@memberjunction/core';
import {
    ArtifactPermissionEngine,
    MJArtifactEntity,
    MJArtifactRenditionEntity,
    MJCollectionArtifactEntity,
    MJCollectionEntity,
    MJCollectionPermissionEntityExtended
} from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';
import { UUIDsEqual } from '@memberjunction/global';
import { MJArtifactEntityServer } from '../custom/MJArtifactEntityServer.server';
import { MJArtifactRenditionEntityServer } from '../custom/MJArtifactRenditionEntityServer.server';
import { MJCollectionArtifactEntityServer } from '../custom/MJCollectionArtifactEntityServer.server';
import { MJCollectionEntityServer } from '../custom/MJCollectionEntityServer.server';
import { MJCollectionPermissionEntityServer } from '../custom/MJCollectionPermissionEntityServer.server';

const SYSTEM_USER_ID = '00000000-0000-4000-8000-000000000001';
const CLAIRE_HR_ID = '11111111-1111-4111-8111-111111111111';
const DIANE_HR_ID = '11111111-1111-4111-8111-111111111112';
const ANALYST_ID = '22222222-2222-4222-8222-222222222222';
const BOB_READER_ID = '33333333-3333-4333-8333-333333333333';

const ROLE_HR_ID = '44444444-4444-4444-8444-444444444441';
const ROLE_PUBLISHER_ID = '44444444-4444-4444-8444-444444444442';
const ROLE_UI_ID = '44444444-4444-4444-8444-444444444443';

const ARTIFACT_SOURCE_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
const ARTIFACT_PUBLISHED_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2';
const VERSION_SOURCE_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1';
const VERSION_PUBLISHED_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2';
const RENDITION_ID = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc1';
const COLLECTION_PARENT_ID = 'dddddddd-dddd-4ddd-8ddd-ddddddddddd1';
const COLLECTION_CHILD_ID = 'dddddddd-dddd-4ddd-8ddd-ddddddddddd2';
const FILE_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1';
const PROJECT_ENTITY_ID = 'f1111111-1111-4111-8111-111111111111';
const ARTIFACTS_ENTITY_ID = 'f48d2341-8667-40bb-bca8-87d7f80e16cd';
const COLLECTIONS_ENTITY_ID = 'fa0d11d1-4e8d-44d6-8c2b-55eeb3208e3e';
const RECORD_GRANTS_ENTITY_ID = 'f2222222-2222-4222-8222-222222222222';
const GUEST_LINKS_ENTITY_ID = 'f3333333-3333-4333-8333-333333333333';
const MAGIC_INVITES_ENTITY_ID = 'f4444444-4444-4444-8444-444444444444';
const INVITE_ID = 'f5555555-5555-4555-8555-555555555555';

function makeUser(
    id: string,
    email: string,
    roles: Array<{ RoleID: string; Role: string }> = []
): UserInfo {
    const user = new UserInfo();
    user.ID = id;
    user.Email = email;
    user.Name = email;
    user.IsActive = true;
    Object.defineProperty(user, 'UserRoles', {
        value: roles.map((r) => ({ RoleID: r.RoleID, Role: r.Role })),
        configurable: true
    });
    return user;
}

function makeMockEntityInfo(options: {
    ID?: string;
    Name: string;
    Fields?: Array<{ Name: string; CodeName?: string }>;
    CanRead?: (user: UserInfo) => boolean;
    FieldLevelSecurityApplies?: boolean;
    DeniedReadFields?: (user: UserInfo) => Set<string>;
}): EntityInfo {
    const fieldList = (options.Fields ?? []).map((f) => ({
        Name: f.Name,
        CodeName: f.CodeName ?? f.Name.replace(/[^a-zA-Z0-9_]/g, '_')
    }));
    const byName = new Map(fieldList.map((f) => [f.Name.trim().toLowerCase(), f]));
    return {
        ID: options.ID ?? '00000000-0000-4000-8000-000000000099',
        Name: options.Name,
        Fields: fieldList,
        FieldByName: (name: string) => byName.get(name.trim().toLowerCase()),
        FieldLevelSecurityApplies: options.FieldLevelSecurityApplies ?? false,
        GetUserPermisions: (user: UserInfo) => ({
            CanRead: options.CanRead ? options.CanRead(user) : true,
            CanCreate: false,
            CanUpdate: false,
            CanDelete: false
        }),
        GetDeniedReadFields: (user: UserInfo) =>
            options.DeniedReadFields ? options.DeniedReadFields(user) : new Set<string>()
    } as unknown as EntityInfo;
}

type RunViewHandler = (params: RunViewParams, contextUser?: UserInfo) => Promise<RunViewResult>;

function createMockProvider(
    handler: RunViewHandler,
    entities: EntityInfo[]
): IMetadataProvider & IRunViewProvider {
    const byName = new Map<string, EntityInfo>();
    const byId = new Map<string, EntityInfo>();
    for (const entity of entities) {
        byName.set(entity.Name.trim().toLowerCase(), entity);
        byId.set(entity.ID.trim().toLowerCase(), entity);
    }
    return {
        ProviderType: 'Database',
        Entities: entities,
        EntityByName: (name: string) => byName.get(name.trim().toLowerCase()),
        EntityByID: (id: string) => byId.get(id.trim().toLowerCase()),
        RunView: (async <T>(params: RunViewParams, contextUser?: UserInfo): Promise<RunViewResult<T>> => {
            return (await handler(params, contextUser)) as RunViewResult<T>;
        }) as IRunViewProvider['RunView'],
        RunViews: (async <T>(paramsArray: RunViewParams[], contextUser?: UserInfo): Promise<RunViewResult<T>[]> => {
            const results: RunViewResult<T>[] = [];
            for (const params of paramsArray) {
                results.push((await handler(params, contextUser)) as RunViewResult<T>);
            }
            return results;
        }) as IRunViewProvider['RunViews']
    } as unknown as IMetadataProvider & IRunViewProvider;
}

function emptyResult(): RunViewResult {
    return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 1, ErrorMessage: '' };
}

function okResult<T>(rows: T[]): RunViewResult<T> {
    return {
        Success: true,
        Results: rows,
        RowCount: rows.length,
        TotalRowCount: rows.length,
        ExecutionTime: 1,
        ErrorMessage: ''
    };
}

const SALARY_ONLY_POLICY = JSON.stringify({
    RestrictedFields: [{ EntityName: 'ICF: Compensation Records', Fields: ['Salary'] }]
});

const PUBLISHER_WIDENING_POLICY = JSON.stringify({
    RestrictedFields: [{ EntityName: 'ICF: Compensation Records', Fields: ['Salary'] }],
    PublisherPolicy: {
        AllowWidening: true,
        AllowedRoleNames: ['ICF Publisher']
    }
});

const REQUIRE_GRANTEE_POLICY = JSON.stringify({
    RestrictedFields: [{ EntityName: 'ICF: Compensation Records', Fields: ['Salary'] }],
    PublisherPolicy: {
        AllowWidening: true,
        AllowedRoleNames: ['ICF Publisher'],
        RequireGranteeEntitlement: true
    }
});

const FORBID_WIDENING_POLICY = JSON.stringify({
    RestrictedFields: [{ EntityName: 'ICF: Compensation Records', Fields: ['Salary'] }],
    PublisherPolicy: {
        AllowWidening: false
    }
});

function createRenditionEntity(
    provider: IMetadataProvider,
    actor: UserInfo,
    options: {
        isSaved: boolean;
        sourceVersionId?: string;
        outputVersionId?: string | null;
        fileId?: string | null;
        requestedByUserId?: string;
        containsRestrictedData: boolean;
        dataPolicyJson?: string | null;
        oldValues?: Partial<
            Record<
                'ContainsRestrictedData' | 'SourceArtifactVersionID' | 'OutputArtifactVersionID' | 'DataPolicyJSON' | 'FileID',
                unknown
            >
        >;
    }
): MJArtifactRenditionEntityServer {
    const entity = Object.create(MJArtifactRenditionEntityServer.prototype) as MJArtifactRenditionEntityServer;
    const history: MJArtifactRenditionEntityServer['ResultHistory'] = [];
    const current = {
        SourceArtifactVersionID: options.sourceVersionId ?? VERSION_SOURCE_ID,
        OutputArtifactVersionID: options.outputVersionId ?? null,
        FileID: options.fileId ?? FILE_ID,
        RequestedByUserID: options.requestedByUserId ?? actor.ID,
        ContainsRestrictedData: options.containsRestrictedData,
        DataPolicyJSON: options.dataPolicyJson ?? null
    };
    const oldVals = options.oldValues ?? {};
    const fieldMap = new Map<string, { Name: string; Value: unknown; OldValue: unknown }>([
        ['ContainsRestrictedData', { Name: 'ContainsRestrictedData', Value: current.ContainsRestrictedData, OldValue: oldVals.ContainsRestrictedData }],
        ['SourceArtifactVersionID', { Name: 'SourceArtifactVersionID', Value: current.SourceArtifactVersionID, OldValue: oldVals.SourceArtifactVersionID }],
        ['OutputArtifactVersionID', { Name: 'OutputArtifactVersionID', Value: current.OutputArtifactVersionID, OldValue: oldVals.OutputArtifactVersionID }],
        ['DataPolicyJSON', { Name: 'DataPolicyJSON', Value: current.DataPolicyJSON, OldValue: oldVals.DataPolicyJSON }],
        ['FileID', { Name: 'FileID', Value: current.FileID, OldValue: oldVals.FileID }]
    ]);

    Object.defineProperty(entity, '_resultHistory', { value: history, writable: true });
    Object.defineProperty(entity, 'ResultHistory', { get: () => history, configurable: true });
    Object.defineProperty(entity, 'LatestResult', {
        get: () => (history.length > 0 ? history[history.length - 1] : null),
        configurable: true
    });
    Object.defineProperty(entity, 'IsSaved', { value: options.isSaved, writable: true });
    Object.defineProperty(entity, 'ID', { value: RENDITION_ID, writable: true });
    Object.defineProperty(entity, 'SourceArtifactVersionID', { value: current.SourceArtifactVersionID, writable: true });
    Object.defineProperty(entity, 'OutputArtifactVersionID', { value: current.OutputArtifactVersionID, writable: true });
    Object.defineProperty(entity, 'FileID', { value: current.FileID, writable: true });
    Object.defineProperty(entity, 'RequestedByUserID', { value: current.RequestedByUserID, writable: true });
    Object.defineProperty(entity, 'ContainsRestrictedData', { value: current.ContainsRestrictedData, writable: true });
    Object.defineProperty(entity, 'DataPolicyJSON', { value: current.DataPolicyJSON, writable: true });
    Object.defineProperty(entity, 'ContextCurrentUser', { value: actor, writable: true });
    Object.defineProperty(entity, 'ProviderToUse', { value: provider, configurable: true });
    Object.defineProperty(entity, 'GetFieldByName', {
        value: (name: string) => fieldMap.get(name),
        configurable: true
    });
    return entity;
}

function createCollectionPermissionEntity(
    provider: IMetadataProvider,
    actor: UserInfo,
    options: {
        collectionId?: string;
        targetUserId?: string;
        isSaved: boolean;
        canRead?: boolean;
        canEdit?: boolean;
        canDelete?: boolean;
        canShare?: boolean;
        oldFlags?: Partial<Record<'CanRead' | 'CanEdit' | 'CanDelete' | 'CanShare', boolean>>;
    }
): MJCollectionPermissionEntityServer {
    const entity = Object.create(MJCollectionPermissionEntityServer.prototype) as MJCollectionPermissionEntityServer;
    const history: MJCollectionPermissionEntityServer['ResultHistory'] = [];
    const currentFlags = {
        CanRead: options.canRead ?? true,
        CanEdit: options.canEdit ?? false,
        CanDelete: options.canDelete ?? false,
        CanShare: options.canShare ?? false
    };
    const oldFlags = options.oldFlags ?? {};
    const fieldMap = new Map<string, { Name: string; Value: unknown; OldValue: unknown }>([
        ['CanRead', { Name: 'CanRead', Value: currentFlags.CanRead, OldValue: oldFlags.CanRead }],
        ['CanEdit', { Name: 'CanEdit', Value: currentFlags.CanEdit, OldValue: oldFlags.CanEdit }],
        ['CanDelete', { Name: 'CanDelete', Value: currentFlags.CanDelete, OldValue: oldFlags.CanDelete }],
        ['CanShare', { Name: 'CanShare', Value: currentFlags.CanShare, OldValue: oldFlags.CanShare }]
    ]);

    Object.defineProperty(entity, '_resultHistory', { value: history, writable: true });
    Object.defineProperty(entity, 'ResultHistory', { get: () => history, configurable: true });
    Object.defineProperty(entity, 'LatestResult', {
        get: () => (history.length > 0 ? history[history.length - 1] : null),
        configurable: true
    });
    Object.defineProperty(entity, 'IsSaved', { value: options.isSaved, writable: true });
    Object.defineProperty(entity, 'CollectionID', { value: options.collectionId ?? COLLECTION_PARENT_ID, writable: true });
    Object.defineProperty(entity, 'UserID', { value: options.targetUserId ?? BOB_READER_ID, writable: true });
    Object.defineProperty(entity, 'SharedByUserID', { value: actor.ID, writable: true });
    Object.defineProperty(entity, 'CanRead', { value: currentFlags.CanRead, writable: true });
    Object.defineProperty(entity, 'CanEdit', { value: currentFlags.CanEdit, writable: true });
    Object.defineProperty(entity, 'CanDelete', { value: currentFlags.CanDelete, writable: true });
    Object.defineProperty(entity, 'CanShare', { value: currentFlags.CanShare, writable: true });
    Object.defineProperty(entity, 'ContextCurrentUser', { value: actor, writable: true });
    Object.defineProperty(entity, 'ProviderToUse', { value: provider, configurable: true });
    Object.defineProperty(entity, 'GetFieldByName', {
        value: (name: string) => fieldMap.get(name),
        configurable: true
    });
    return entity;
}

function createCollectionArtifactEntity(
    provider: IMetadataProvider,
    actor: UserInfo,
    options: { collectionId?: string; artifactVersionId?: string; isSaved?: boolean } = {}
): MJCollectionArtifactEntityServer {
    const entity = Object.create(MJCollectionArtifactEntityServer.prototype) as MJCollectionArtifactEntityServer;
    const history: MJCollectionArtifactEntityServer['ResultHistory'] = [];
    Object.defineProperty(entity, '_resultHistory', { value: history, writable: true });
    Object.defineProperty(entity, 'ResultHistory', { get: () => history, configurable: true });
    Object.defineProperty(entity, 'LatestResult', {
        get: () => (history.length > 0 ? history[history.length - 1] : null),
        configurable: true
    });
    Object.defineProperty(entity, 'IsSaved', { value: options.isSaved ?? false, writable: true });
    Object.defineProperty(entity, 'CollectionID', { value: options.collectionId ?? COLLECTION_PARENT_ID, writable: true });
    Object.defineProperty(entity, 'ArtifactVersionID', { value: options.artifactVersionId ?? VERSION_SOURCE_ID, writable: true });
    Object.defineProperty(entity, 'ContextCurrentUser', { value: actor, writable: true });
    Object.defineProperty(entity, 'ProviderToUse', { value: provider, configurable: true });
    Object.defineProperty(entity, 'Fields', { value: [], configurable: true });
    Object.defineProperty(entity, 'GetFieldByName', { value: () => null, configurable: true });
    return entity;
}

describe('Restricted-Data Entitlement Guard across Renditions, Collections, and Artifacts (F-1)', () => {
    const systemUser = makeUser(SYSTEM_USER_ID, 'system@icf.example');
    const claireHr = makeUser(CLAIRE_HR_ID, 'claire.dubois@icf.example', [
        { RoleID: ROLE_HR_ID, Role: 'ICF HR Analyst' },
        { RoleID: ROLE_PUBLISHER_ID, Role: 'ICF Publisher' }
    ]);
    const dianeHr = makeUser(DIANE_HR_ID, 'diane.moreau@icf.example', [
        { RoleID: ROLE_HR_ID, Role: 'ICF HR Analyst' }
    ]);
    const restrictedAnalyst = makeUser(ANALYST_ID, 'analyst@icf.example', [
        { RoleID: ROLE_UI_ID, Role: 'UI' }
    ]);
    const bobUnentitled = makeUser(BOB_READER_ID, 'bob.reader@icf.example', [
        { RoleID: ROLE_UI_ID, Role: 'UI' }
    ]);

    const compensationEntity = makeMockEntityInfo({
        Name: 'ICF: Compensation Records',
        Fields: [{ Name: 'ID' }, { Name: 'Salary' }],
        CanRead: () => true,
        FieldLevelSecurityApplies: true,
        DeniedReadFields: (u) =>
            u.UserRoles.some((r) => r.Role === 'ICF HR Analyst') ? new Set<string>() : new Set<string>(['salary'])
    });
    const artifactsMeta = makeMockEntityInfo({ ID: ARTIFACTS_ENTITY_ID, Name: 'MJ: Artifacts' });
    const collectionsMeta = makeMockEntityInfo({ ID: COLLECTIONS_ENTITY_ID, Name: 'MJ: Collections' });
    const recordGrantsMeta = makeMockEntityInfo({ ID: RECORD_GRANTS_ENTITY_ID, Name: 'MJ: Record Access Grants' });
    const guestLinksMeta = makeMockEntityInfo({ ID: GUEST_LINKS_ENTITY_ID, Name: 'MJ: Artifact Guest Share Links' });
    const magicInvitesMeta = makeMockEntityInfo({ ID: MAGIC_INVITES_ENTITY_ID, Name: 'MJ: Magic Link Invites' });
    const projectMeta = makeMockEntityInfo({ ID: PROJECT_ENTITY_ID, Name: 'MJ: Projects' });

    const allMeta = [
        compensationEntity,
        artifactsMeta,
        collectionsMeta,
        recordGrantsMeta,
        guestLinksMeta,
        magicInvitesMeta,
        projectMeta
    ];

    beforeEach(() => {
        vi.restoreAllMocks();
        vi.spyOn(UserCache.Instance, 'GetSystemUser').mockReturnValue(systemUser);
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(systemUser);
        vi.spyOn(WellKnownUserSource.Instance, 'IsSystemUser').mockImplementation((u) =>
            Boolean(u && UUIDsEqual(u.ID, SYSTEM_USER_ID))
        );
        vi.spyOn(UserCache.Instance, 'UserByID').mockImplementation((id) => {
            if (UUIDsEqual(id, CLAIRE_HR_ID)) return claireHr;
            if (UUIDsEqual(id, DIANE_HR_ID)) return dianeHr;
            if (UUIDsEqual(id, ANALYST_ID)) return restrictedAnalyst;
            if (UUIDsEqual(id, BOB_READER_ID)) return bobUnentitled;
            if (UUIDsEqual(id, SYSTEM_USER_ID)) return systemUser;
            return undefined;
        });
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    describe('MJArtifactRenditionEntityServer (Example 1 — existing readers when restricted rendition is saved)', () => {
        it('allows saving a restricted rendition on a strictly private artifact with zero other readers', async () => {
            const superSaveSpy = vi.spyOn(MJArtifactRenditionEntity.prototype, 'Save').mockResolvedValue(true);
            const provider = createMockProvider(async (params) => {
                if (params.EntityName === 'MJ: Artifact Versions') {
                    return okResult([{ ID: VERSION_SOURCE_ID, ArtifactID: ARTIFACT_SOURCE_ID }]);
                }
                if (params.EntityName === 'MJ: Artifacts') {
                    return okResult([{ ID: ARTIFACT_SOURCE_ID, UserID: CLAIRE_HR_ID, DelegateEntityID: null, DelegateRecordID: null }]);
                }
                return emptyResult();
            }, allMeta);

            const rendition = createRenditionEntity(provider, claireHr, {
                isSaved: false,
                containsRestrictedData: true,
                dataPolicyJson: null // Allowed on strictly private artifact; sharing later fails closed
            });
            expect(await rendition.Save()).toBe(true);
            expect(superSaveSpy).toHaveBeenCalledTimes(1);
        });

        it('blocks creating a restricted rendition on an artifact already shared with an unentitled reader (including via System worker)', async () => {
            const superSaveSpy = vi.spyOn(MJArtifactRenditionEntity.prototype, 'Save').mockResolvedValue(true);
            const provider = createMockProvider(async (params) => {
                if (params.EntityName === 'MJ: Artifact Versions') {
                    return okResult([{ ID: VERSION_SOURCE_ID, ArtifactID: ARTIFACT_SOURCE_ID }]);
                }
                if (params.EntityName === 'MJ: Artifacts') {
                    return okResult([{ ID: ARTIFACT_SOURCE_ID, UserID: CLAIRE_HR_ID, DelegateEntityID: null, DelegateRecordID: null }]);
                }
                if (params.EntityName === 'MJ: Artifact Permissions') {
                    return okResult([{ UserID: BOB_READER_ID, CanRead: true, CanEdit: false, CanDelete: false, CanShare: false }]);
                }
                return emptyResult();
            }, allMeta);

            // Direct save by Claire (entitled HR analyst) WITHOUT explicit PublisherPolicy.AllowWidening: true
            const byClaire = createRenditionEntity(provider, claireHr, {
                isSaved: false,
                containsRestrictedData: true,
                dataPolicyJson: SALARY_ONLY_POLICY
            });
            expect(await byClaire.Save()).toBe(false);
            expect(byClaire.LatestResult?.Message).toContain('bob.reader@icf.example');

            // Background System save acting on behalf of RequestedByUserID = Claire
            const bySystem = createRenditionEntity(provider, systemUser, {
                isSaved: false,
                requestedByUserId: CLAIRE_HR_ID,
                containsRestrictedData: true,
                dataPolicyJson: SALARY_ONLY_POLICY
            });
            expect(await bySystem.Save()).toBe(false);
            expect(bySystem.LatestResult?.Message).toContain('bob.reader@icf.example');
            expect(superSaveSpy).not.toHaveBeenCalled();

            // Explicit PublisherPolicy.AllowWidening: true by authorized publisher Claire succeeds
            const byPublisher = createRenditionEntity(provider, claireHr, {
                isSaved: false,
                containsRestrictedData: true,
                dataPolicyJson: PUBLISHER_WIDENING_POLICY
            });
            expect(await byPublisher.Save()).toBe(true);
            expect(superSaveSpy).toHaveBeenCalledTimes(1);

            // RequireGranteeEntitlement: true still blocks when Bob is an existing reader
            const requireGrantee = createRenditionEntity(provider, claireHr, {
                isSaved: false,
                containsRestrictedData: true,
                dataPolicyJson: REQUIRE_GRANTEE_POLICY
            });
            expect(await requireGrantee.Save()).toBe(false);
            expect(requireGrantee.LatestResult?.Message).toContain('bob.reader@icf.example');
        });

        it('allows creating a restricted rendition when all existing artifact readers are directly entitled', async () => {
            const superSaveSpy = vi.spyOn(MJArtifactRenditionEntity.prototype, 'Save').mockResolvedValue(true);
            const provider = createMockProvider(async (params) => {
                if (params.EntityName === 'MJ: Artifact Versions') {
                    return okResult([{ ID: VERSION_SOURCE_ID, ArtifactID: ARTIFACT_SOURCE_ID }]);
                }
                if (params.EntityName === 'MJ: Artifacts') {
                    return okResult([{ ID: ARTIFACT_SOURCE_ID, UserID: CLAIRE_HR_ID, DelegateEntityID: null, DelegateRecordID: null }]);
                }
                if (params.EntityName === 'MJ: Artifact Permissions') {
                    return okResult([{ UserID: DIANE_HR_ID, CanRead: true, CanEdit: false, CanDelete: false, CanShare: false }]);
                }
                return emptyResult();
            }, allMeta);

            const rendition = createRenditionEntity(provider, claireHr, {
                isSaved: false,
                containsRestrictedData: true,
                dataPolicyJson: SALARY_ONLY_POLICY
            });
            expect(await rendition.Save()).toBe(true);
            expect(superSaveSpy).toHaveBeenCalledTimes(1);
        });

        it('blocks creating a restricted rendition when the artifact belongs to a collection shared with an unentitled member or when OutputArtifactVersionID is shared', async () => {
            const superSaveSpy = vi.spyOn(MJArtifactRenditionEntity.prototype, 'Save').mockResolvedValue(true);
            const provider = createMockProvider(async (params) => {
                if (params.EntityName === 'MJ: Artifact Versions') {
                    return okResult([
                        { ID: VERSION_SOURCE_ID, ArtifactID: ARTIFACT_SOURCE_ID },
                        { ID: VERSION_PUBLISHED_ID, ArtifactID: ARTIFACT_PUBLISHED_ID }
                    ]);
                }
                if (params.EntityName === 'MJ: Artifacts') {
                    const filter = String(params.ExtraFilter ?? '');
                    if (filter.includes(ARTIFACT_PUBLISHED_ID)) {
                        return okResult([{ ID: ARTIFACT_PUBLISHED_ID, UserID: CLAIRE_HR_ID, DelegateEntityID: null, DelegateRecordID: null }]);
                    }
                    return okResult([{ ID: ARTIFACT_SOURCE_ID, UserID: CLAIRE_HR_ID, DelegateEntityID: null, DelegateRecordID: null }]);
                }
                if (params.EntityName === 'MJ: Collection Artifacts') {
                    if (String(params.ExtraFilter ?? '').includes(VERSION_PUBLISHED_ID)) {
                        return okResult([{ CollectionID: COLLECTION_CHILD_ID }]);
                    }
                    return emptyResult();
                }
                if (params.EntityName === 'MJ: Collections') {
                    const filter = String(params.ExtraFilter ?? '');
                    if (filter.includes(COLLECTION_CHILD_ID)) {
                        return okResult([{ ID: COLLECTION_CHILD_ID, OwnerID: CLAIRE_HR_ID, ParentID: COLLECTION_PARENT_ID }]);
                    }
                    return okResult([{ ID: COLLECTION_PARENT_ID, OwnerID: CLAIRE_HR_ID, ParentID: null }]);
                }
                if (params.EntityName === 'MJ: Collection Permissions') {
                    return okResult([{ UserID: BOB_READER_ID, CanRead: true, CanEdit: false, CanDelete: false, CanShare: false }]);
                }
                return emptyResult();
            }, allMeta);

            // Private source draft + published output artifact sitting inside a child collection under a parent shared with Bob
            const rendition = createRenditionEntity(provider, systemUser, {
                isSaved: false,
                requestedByUserId: CLAIRE_HR_ID,
                sourceVersionId: VERSION_SOURCE_ID,
                outputVersionId: VERSION_PUBLISHED_ID,
                containsRestrictedData: true,
                dataPolicyJson: SALARY_ONLY_POLICY
            });
            expect(await rendition.Save()).toBe(false);
            expect(rendition.LatestResult?.Message).toContain('bob.reader@icf.example');
            expect(superSaveSpy).not.toHaveBeenCalled();
        });

        it('blocks restricted rendition creation when artifact has broad RecordAccessGrant, delegation, or active guest share link, but ignores revoked guest invites', async () => {
            const superSaveSpy = vi.spyOn(MJArtifactRenditionEntity.prototype, 'Save').mockResolvedValue(true);
            let inviteStatus = 'Active';
            const provider = createMockProvider(async (params) => {
                if (params.EntityName === 'MJ: Artifact Versions') {
                    return okResult([{ ID: VERSION_SOURCE_ID, ArtifactID: ARTIFACT_SOURCE_ID }]);
                }
                if (params.EntityName === 'MJ: Artifacts') {
                    return okResult([{ ID: ARTIFACT_SOURCE_ID, UserID: CLAIRE_HR_ID, DelegateEntityID: null, DelegateRecordID: null }]);
                }
                if (params.EntityName === 'MJ: Artifact Guest Share Links') {
                    return okResult([{ ID: 'link-1', MagicLinkInviteID: INVITE_ID }]);
                }
                if (params.EntityName === 'MJ: Magic Link Invites') {
                    return okResult([{ ID: INVITE_ID, Status: inviteStatus, ExpiresAt: new Date(Date.now() + 3600_000) }]);
                }
                return emptyResult();
            }, allMeta);

            const blockedActiveLink = createRenditionEntity(provider, claireHr, {
                isSaved: false,
                containsRestrictedData: true,
                dataPolicyJson: SALARY_ONLY_POLICY
            });
            expect(await blockedActiveLink.Save()).toBe(false);
            expect(blockedActiveLink.LatestResult?.Message).toContain('guest share link');

            inviteStatus = 'Revoked';
            const allowedRevokedLink = createRenditionEntity(provider, claireHr, {
                isSaved: false,
                containsRestrictedData: true,
                dataPolicyJson: SALARY_ONLY_POLICY
            });
            expect(await allowedRevokedLink.Save()).toBe(true);
            expect(superSaveSpy).toHaveBeenCalledTimes(1);
        });

        it('blocks unentitled non-system callers from clearing ContainsRestrictedData or altering DataPolicyJSON on an existing restricted rendition, while allowing routine status updates', async () => {
            const superSaveSpy = vi.spyOn(MJArtifactRenditionEntity.prototype, 'Save').mockResolvedValue(true);
            const runViewSpy = vi.fn(async () => emptyResult());
            const provider = createMockProvider(runViewSpy, allMeta);

            // Unentitled caller attempting to strip ContainsRestrictedData = true -> false
            const stripAttempt = createRenditionEntity(provider, restrictedAnalyst, {
                isSaved: true,
                containsRestrictedData: false,
                dataPolicyJson: SALARY_ONLY_POLICY,
                oldValues: {
                    ContainsRestrictedData: true,
                    SourceArtifactVersionID: VERSION_SOURCE_ID,
                    OutputArtifactVersionID: null,
                    DataPolicyJSON: SALARY_ONLY_POLICY,
                    FileID: FILE_ID
                }
            });
            expect(await stripAttempt.Save()).toBe(false);
            expect(stripAttempt.LatestResult?.Message).toContain('Salary');
            expect(superSaveSpy).not.toHaveBeenCalled();

            // Routine status update where no sensitive fields changed succeeds with zero DB queries
            const statusUpdate = createRenditionEntity(provider, restrictedAnalyst, {
                isSaved: true,
                containsRestrictedData: true,
                dataPolicyJson: SALARY_ONLY_POLICY,
                oldValues: {
                    ContainsRestrictedData: true,
                    SourceArtifactVersionID: VERSION_SOURCE_ID,
                    OutputArtifactVersionID: null,
                    DataPolicyJSON: SALARY_ONLY_POLICY,
                    FileID: FILE_ID
                }
            });
            expect(await statusUpdate.Save()).toBe(true);
            expect(superSaveSpy).toHaveBeenCalledTimes(1);
            expect(runViewSpy).not.toHaveBeenCalled();
        });
    });

    describe('MJCollectionArtifactEntityServer (Example 2a — adding a restricted artifact to a collection)', () => {
        function buildCollectionArtifactProvider(options: {
            policyJson: string;
            collectionMemberIds: string[];
            broadGrantType?: string;
        }): IMetadataProvider & IRunViewProvider {
            return createMockProvider(async (params) => {
                if (params.EntityName === 'MJ: Artifact Versions') {
                    return okResult([{ ID: VERSION_SOURCE_ID, ArtifactID: ARTIFACT_SOURCE_ID }]);
                }
                if (params.EntityName === 'MJ: Collections') {
                    return okResult([{ ID: COLLECTION_PARENT_ID, OwnerID: CLAIRE_HR_ID, ParentID: null }]);
                }
                if (params.EntityName === 'MJ: Collection Permissions') {
                    return okResult(
                        options.collectionMemberIds.map((uid) => ({
                            CollectionID: COLLECTION_PARENT_ID,
                            UserID: uid,
                            CanRead: true,
                            CanEdit: false,
                            CanDelete: false,
                            CanShare: false
                        }))
                    );
                }
                if (params.EntityName === 'MJ: Record Access Grants' && options.broadGrantType) {
                    return okResult([{ PrincipalType: options.broadGrantType, PrincipalID: null, CanRead: true, ExpiresAt: null }]);
                }
                if (params.EntityName === 'MJ: Artifact Renditions') {
                    return okResult([
                        {
                            ID: RENDITION_ID,
                            SourceArtifactVersionID: VERSION_SOURCE_ID,
                            OutputArtifactVersionID: null,
                            ContainsRestrictedData: true,
                            DataPolicyJSON: options.policyJson
                        }
                    ]);
                }
                return emptyResult();
            }, allMeta);
        }

        it('blocks unentitled owner from adding a restricted artifact to a shared collection', async () => {
            const superSaveSpy = vi.spyOn(MJCollectionArtifactEntity.prototype, 'Save').mockResolvedValue(true);
            vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolveCollectionAncestryPermissions').mockResolvedValue({
                CollectionID: COLLECTION_PARENT_ID,
                CanRead: true,
                CanEdit: true,
                CanDelete: true,
                CanShare: true,
                Source: 'Owner',
                Reason: 'Owner'
            });
            vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolvePermissions').mockResolvedValue({
                ArtifactID: ARTIFACT_SOURCE_ID,
                CanRead: true,
                CanEdit: true,
                CanDelete: true,
                CanShare: true,
                Source: 'Owner',
                Reason: 'Owner'
            });

            const provider = buildCollectionArtifactProvider({
                policyJson: SALARY_ONLY_POLICY,
                collectionMemberIds: [BOB_READER_ID]
            });

            const link = createCollectionArtifactEntity(provider, restrictedAnalyst);
            expect(await link.Save()).toBe(false);
            expect(link.LatestResult?.Message).toContain('Salary');
            expect(superSaveSpy).not.toHaveBeenCalled();
        });

        it('enforces RequireGranteeEntitlement and AllowWidening:false against collection members and broad grants when adding to a collection', async () => {
            const superSaveSpy = vi.spyOn(MJCollectionArtifactEntity.prototype, 'Save').mockResolvedValue(true);
            vi.spyOn(ArtifactPermissionEngine.Instance, 'NotifyPermissionsChanged').mockResolvedValue();
            vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolveCollectionAncestryPermissions').mockResolvedValue({
                CollectionID: COLLECTION_PARENT_ID,
                CanRead: true,
                CanEdit: true,
                CanDelete: true,
                CanShare: true,
                Source: 'Owner',
                Reason: 'Owner'
            });
            vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolvePermissions').mockResolvedValue({
                ArtifactID: ARTIFACT_SOURCE_ID,
                CanRead: true,
                CanEdit: true,
                CanDelete: true,
                CanShare: true,
                Source: 'Owner',
                Reason: 'Owner'
            });

            // Unentitled member Bob in collection -> blocked under RequireGranteeEntitlement: true
            const unentitledMemberProvider = buildCollectionArtifactProvider({
                policyJson: REQUIRE_GRANTEE_POLICY,
                collectionMemberIds: [BOB_READER_ID]
            });
            const blockedByMember = createCollectionArtifactEntity(unentitledMemberProvider, claireHr);
            expect(await blockedByMember.Save()).toBe(false);
            expect(blockedByMember.LatestResult?.Message).toContain('bob.reader@icf.example');

            // Everyone broad grant on collection -> blocked under RequireGranteeEntitlement: true
            const broadGrantProvider = buildCollectionArtifactProvider({
                policyJson: REQUIRE_GRANTEE_POLICY,
                collectionMemberIds: [DIANE_HR_ID],
                broadGrantType: 'Everyone'
            });
            const blockedByBroad = createCollectionArtifactEntity(broadGrantProvider, claireHr);
            expect(await blockedByBroad.Save()).toBe(false);
            expect(blockedByBroad.LatestResult?.Message).toContain('Everyone');

            // AllowWidening: false -> blocked even for Claire
            const forbidProvider = buildCollectionArtifactProvider({
                policyJson: FORBID_WIDENING_POLICY,
                collectionMemberIds: [DIANE_HR_ID]
            });
            const blockedByForbid = createCollectionArtifactEntity(forbidProvider, claireHr);
            expect(await blockedByForbid.Save()).toBe(false);

            // Entitled member Diane only -> allowed for Claire!
            const entitledMembersProvider = buildCollectionArtifactProvider({
                policyJson: REQUIRE_GRANTEE_POLICY,
                collectionMemberIds: [DIANE_HR_ID]
            });
            const allowedLink = createCollectionArtifactEntity(entitledMembersProvider, claireHr);
            expect(await allowedLink.Save()).toBe(true);
            expect(superSaveSpy).toHaveBeenCalledTimes(1);
        });
    });

    describe('MJCollectionPermissionEntityServer (Example 2b — sharing a collection containing restricted artifacts)', () => {
        function buildCollectionPermProvider(policyJson: string): IMetadataProvider & IRunViewProvider {
            return createMockProvider(async (params) => {
                if (params.EntityName === 'MJ: Collections') {
                    // Parent has child sub-collection containing the restricted artifact
                    if (String(params.ExtraFilter ?? '').includes(COLLECTION_PARENT_ID)) {
                        return okResult([{ ID: COLLECTION_CHILD_ID }]);
                    }
                    return emptyResult();
                }
                if (params.EntityName === 'MJ: Collection Artifacts') {
                    return okResult([{ ArtifactVersionID: VERSION_SOURCE_ID }]);
                }
                if (params.EntityName === 'MJ: Artifact Versions') {
                    return okResult([{ ID: VERSION_SOURCE_ID, ArtifactID: ARTIFACT_SOURCE_ID }]);
                }
                if (params.EntityName === 'MJ: Artifact Renditions') {
                    return okResult([
                        {
                            ID: RENDITION_ID,
                            SourceArtifactVersionID: VERSION_SOURCE_ID,
                            OutputArtifactVersionID: null,
                            ContainsRestrictedData: true,
                            DataPolicyJSON: policyJson
                        }
                    ]);
                }
                return emptyResult();
            }, allMeta);
        }

        it('blocks unentitled callers from creating or widening collection shares when a descendant sub-collection holds a restricted artifact', async () => {
            const superSaveSpy = vi.spyOn(MJCollectionPermissionEntityExtended.prototype, 'Save').mockResolvedValue(true);
            const provider = buildCollectionPermProvider(SALARY_ONLY_POLICY);

            const newGrant = createCollectionPermissionEntity(provider, restrictedAnalyst, {
                collectionId: COLLECTION_PARENT_ID,
                targetUserId: BOB_READER_ID,
                isSaved: false,
                canRead: true
            });
            expect(await newGrant.Save()).toBe(false);
            expect(newGrant.LatestResult?.Message).toContain('Salary');
            expect(superSaveSpy).not.toHaveBeenCalled();

            // Narrowing an existing collection share is always allowed without blocking
            const narrowed = createCollectionPermissionEntity(provider, restrictedAnalyst, {
                collectionId: COLLECTION_PARENT_ID,
                targetUserId: BOB_READER_ID,
                isSaved: true,
                canRead: true,
                canEdit: false,
                oldFlags: { CanRead: true, CanEdit: true, CanDelete: false, CanShare: false }
            });
            expect(await narrowed.Save()).toBe(true);
            expect(superSaveSpy).toHaveBeenCalledTimes(1);
        });

        it('enforces RequireGranteeEntitlement on collection permission grants', async () => {
            const superSaveSpy = vi.spyOn(MJCollectionPermissionEntityExtended.prototype, 'Save').mockResolvedValue(true);
            const provider = buildCollectionPermProvider(REQUIRE_GRANTEE_POLICY);

            const toBob = createCollectionPermissionEntity(provider, claireHr, {
                collectionId: COLLECTION_PARENT_ID,
                targetUserId: BOB_READER_ID,
                isSaved: false,
                canRead: true
            });
            expect(await toBob.Save()).toBe(false);
            expect(toBob.LatestResult?.Message).toContain('Target grantee');

            const toDiane = createCollectionPermissionEntity(provider, claireHr, {
                collectionId: COLLECTION_PARENT_ID,
                targetUserId: DIANE_HR_ID,
                isSaved: false,
                canRead: true
            });
            expect(await toDiane.Save()).toBe(true);
            expect(superSaveSpy).toHaveBeenCalledTimes(1);
        });
    });

    describe('MJCollectionEntityServer (reparenting a collection containing restricted artifacts)', () => {
        it('blocks reparenting a collection with restricted artifacts under a shared parent collection when caller or target members violate DataPolicyJSON', async () => {
            const superSaveSpy = vi.spyOn(MJCollectionEntity.prototype, 'Save').mockResolvedValue(true);
            vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolveCollectionAncestryPermissions').mockResolvedValue({
                CollectionID: COLLECTION_PARENT_ID,
                CanRead: true,
                CanEdit: true,
                CanDelete: true,
                CanShare: true,
                Source: 'Owner',
                Reason: 'Owner'
            });
            vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolvePermissions').mockResolvedValue({
                ArtifactID: ARTIFACT_SOURCE_ID,
                CanRead: true,
                CanEdit: true,
                CanDelete: true,
                CanShare: true,
                Source: 'Owner',
                Reason: 'Owner'
            });

            const provider = createMockProvider(async (params) => {
                if (params.EntityName === 'MJ: Collections') {
                    const filter = String(params.ExtraFilter ?? '');
                    if (filter.includes('ParentID IN')) {
                        return emptyResult();
                    }
                    return okResult([{ ID: COLLECTION_PARENT_ID, OwnerID: CLAIRE_HR_ID, ParentID: null }]);
                }
                if (params.EntityName === 'MJ: Collection Artifacts') {
                    return okResult([{ ArtifactVersionID: VERSION_SOURCE_ID }]);
                }
                if (params.EntityName === 'MJ: Artifact Versions') {
                    return okResult([{ ID: VERSION_SOURCE_ID, ArtifactID: ARTIFACT_SOURCE_ID }]);
                }
                if (params.EntityName === 'MJ: Collection Permissions') {
                    return okResult([{ UserID: BOB_READER_ID, CanRead: true, CanEdit: false, CanDelete: false, CanShare: false }]);
                }
                if (params.EntityName === 'MJ: Artifact Renditions') {
                    return okResult([
                        {
                            ID: RENDITION_ID,
                            SourceArtifactVersionID: VERSION_SOURCE_ID,
                            OutputArtifactVersionID: null,
                            ContainsRestrictedData: true,
                            DataPolicyJSON: REQUIRE_GRANTEE_POLICY
                        }
                    ]);
                }
                return emptyResult();
            }, allMeta);

            const childCol = Object.create(MJCollectionEntityServer.prototype) as MJCollectionEntityServer;
            const history: MJCollectionEntityServer['ResultHistory'] = [];
            Object.defineProperty(childCol, '_resultHistory', { value: history, writable: true });
            Object.defineProperty(childCol, 'ResultHistory', { get: () => history, configurable: true });
            Object.defineProperty(childCol, 'IsSaved', { value: true, writable: true });
            Object.defineProperty(childCol, 'ID', { value: COLLECTION_CHILD_ID, writable: true });
            Object.defineProperty(childCol, 'OwnerID', { value: CLAIRE_HR_ID, writable: true });
            Object.defineProperty(childCol, 'ParentID', { value: COLLECTION_PARENT_ID, writable: true });
            Object.defineProperty(childCol, 'ContextCurrentUser', { value: claireHr, writable: true });
            Object.defineProperty(childCol, 'ProviderToUse', { value: provider, configurable: true });
            Object.defineProperty(childCol, 'Fields', {
                value: [
                    { Name: 'OwnerID', OldValue: CLAIRE_HR_ID },
                    { Name: 'ParentID', OldValue: null }
                ],
                configurable: true
            });

            expect(await childCol.Save()).toBe(false);
            expect(history[history.length - 1]?.Message).toContain('bob.reader@icf.example');
            expect(superSaveSpy).not.toHaveBeenCalled();
        });
    });

    describe('MJArtifactEntityServer (ownership transfer and polymorphic delegation on restricted artifacts)', () => {
        it('blocks transferring ownership or attaching delegation on an artifact with restricted renditions when DataPolicyJSON is not satisfied', async () => {
            const superSaveSpy = vi.spyOn(MJArtifactEntity.prototype, 'Save').mockResolvedValue(true);
            vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolvePermissions').mockResolvedValue({
                ArtifactID: ARTIFACT_SOURCE_ID,
                CanRead: true,
                CanEdit: true,
                CanDelete: true,
                CanShare: true,
                Source: 'Owner',
                Reason: 'Owner'
            });

            const provider = createMockProvider(async (params) => {
                if (params.EntityName === 'MJ: Artifact Versions') {
                    return okResult([{ ID: VERSION_SOURCE_ID, ArtifactID: ARTIFACT_SOURCE_ID }]);
                }
                if (params.EntityName === 'MJ: Artifact Renditions') {
                    return okResult([
                        {
                            ID: RENDITION_ID,
                            SourceArtifactVersionID: VERSION_SOURCE_ID,
                            OutputArtifactVersionID: null,
                            ContainsRestrictedData: true,
                            DataPolicyJSON: REQUIRE_GRANTEE_POLICY
                        }
                    ]);
                }
                return emptyResult();
            }, allMeta);

            const makeArtifact = (actor: UserInfo, newUserId: string, delegateEntityId: string | null = null, delegateRecordId: string | null = null) => {
                const art = Object.create(MJArtifactEntityServer.prototype) as MJArtifactEntityServer;
                const history: MJArtifactEntityServer['ResultHistory'] = [];
                Object.defineProperty(art, '_resultHistory', { value: history, writable: true });
                Object.defineProperty(art, 'ResultHistory', { get: () => history, configurable: true });
                Object.defineProperty(art, 'IsSaved', { value: true, writable: true });
                Object.defineProperty(art, 'ID', { value: ARTIFACT_SOURCE_ID, writable: true });
                Object.defineProperty(art, 'UserID', { value: newUserId, writable: true });
                Object.defineProperty(art, 'DelegateEntityID', { value: delegateEntityId, writable: true });
                Object.defineProperty(art, 'DelegateRecordID', { value: delegateRecordId, writable: true });
                Object.defineProperty(art, 'DelegateEntity', { value: null, writable: true });
                Object.defineProperty(art, 'ContextCurrentUser', { value: actor, writable: true });
                Object.defineProperty(art, 'ProviderToUse', { value: provider, configurable: true });
                const fields = [
                    { Name: 'UserID', OldValue: actor.ID },
                    { Name: 'DelegateEntityID', OldValue: null },
                    { Name: 'DelegateRecordID', OldValue: null }
                ];
                Object.defineProperty(art, 'Fields', { value: fields, configurable: true });
                Object.defineProperty(art, 'GetFieldByName', {
                    value: (name: string) => fields.find((f) => f.Name === name),
                    configurable: true
                });
                return { art, history };
            };

            // Ownership transfer to unentitled Bob blocked under RequireGranteeEntitlement: true
            const transferToBob = makeArtifact(claireHr, BOB_READER_ID);
            expect(await transferToBob.art.Save()).toBe(false);
            expect(transferToBob.history[0]?.Message).toContain('Target grantee');
            expect(superSaveSpy).not.toHaveBeenCalled();

            // Ownership transfer to entitled Diane succeeds
            const transferToDiane = makeArtifact(claireHr, DIANE_HR_ID);
            expect(await transferToDiane.art.Save()).toBe(true);
            expect(superSaveSpy).toHaveBeenCalledTimes(1);

            // Attaching a polymorphic delegate fails closed under RequireGranteeEntitlement: true
            ArtifactPermissionEngine.Instance.RegisterDelegate('MJ: Projects', {
                CanRead: async () => 'Allow',
                CanEdit: async () => 'Allow'
            });
            try {
                const delegateAttempt = makeArtifact(
                    claireHr,
                    CLAIRE_HR_ID,
                    PROJECT_ENTITY_ID,
                    '99999999-9999-4999-8999-999999999999'
                );
                expect(await delegateAttempt.art.Save()).toBe(false);
                expect(delegateAttempt.history[0]?.Message).toContain('MJ: Projects');
            } finally {
                ArtifactPermissionEngine.Instance.UnregisterDelegate('MJ: Projects');
            }
        });
    });
});
