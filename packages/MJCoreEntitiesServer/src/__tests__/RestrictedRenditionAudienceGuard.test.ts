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
    MJArtifactPermissionEntityExtended,
    MJArtifactRenditionEntity,
    MJArtifactVersionEntity,
    MJCollectionArtifactEntity,
    MJCollectionEntity,
    MJCollectionPermissionEntityExtended
} from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';
import { UUIDsEqual } from '@memberjunction/global';
import { MJArtifactEntityServer } from '../custom/MJArtifactEntityServer.server';
import { MJArtifactPermissionEntityServer } from '../custom/MJArtifactPermissionEntityServer.server';
import { MJArtifactRenditionEntityServer } from '../custom/MJArtifactRenditionEntityServer.server';
import { MJArtifactVersionEntityServer } from '../custom/MJArtifactVersionEntityServer.server';
import { MJCollectionArtifactEntityServer } from '../custom/MJCollectionArtifactEntityServer.server';
import { MJCollectionEntityServer } from '../custom/MJCollectionEntityServer.server';
import { MJCollectionPermissionEntityServer } from '../custom/MJCollectionPermissionEntityServer.server';
import { CheckRestrictedRenditionsWideningForBroadAudience } from '../custom/RestrictedRenditionEntitlementGuard';

const SYSTEM_USER_ID = '00000000-0000-4000-8000-000000000001';
const CLAIRE_HR_ID = '11111111-1111-4111-8111-111111111111';
const DIANE_HR_ID = '11111111-1111-4111-8111-111111111112';
const ANALYST_ID = '22222222-2222-4222-8222-222222222222';
const BOB_READER_ID = '33333333-3333-4333-8333-333333333333';

const ROLE_HR_ID = '44444444-4444-4444-8444-444444444441';
const ROLE_PUBLISHER_ID = '44444444-4444-4444-8444-444444444442';
const ROLE_UI_ID = '44444444-4444-4444-8444-444444444443';
const ROLE_DEVELOPER_ID = '44444444-4444-4444-8444-444444444444';

const ARTIFACT_SOURCE_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
const ARTIFACT_PUBLISHED_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2';
const ARTIFACT_DECOY_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3';
const VERSION_SOURCE_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1';
const VERSION_PUBLISHED_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2';
const VERSION_DECOY_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb3';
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
                | 'ContainsRestrictedData'
                | 'SourceArtifactVersionID'
                | 'OutputArtifactVersionID'
                | 'DataPolicyJSON'
                | 'FileID'
                | 'RequestedByUserID',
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
        ['FileID', { Name: 'FileID', Value: current.FileID, OldValue: oldVals.FileID }],
        ['RequestedByUserID', { Name: 'RequestedByUserID', Value: current.RequestedByUserID, OldValue: oldVals.RequestedByUserID }]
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

function createArtifactPermissionEntity(
    provider: IMetadataProvider,
    actor: UserInfo,
    options: {
        artifactId: string;
        targetUserId: string;
        isSaved?: boolean;
        canRead?: boolean;
    }
): MJArtifactPermissionEntityServer {
    const entity = Object.create(MJArtifactPermissionEntityServer.prototype) as MJArtifactPermissionEntityServer;
    const history: MJArtifactPermissionEntityServer['ResultHistory'] = [];
    Object.defineProperty(entity, '_resultHistory', { value: history, writable: true });
    Object.defineProperty(entity, 'ResultHistory', { get: () => history, configurable: true });
    Object.defineProperty(entity, 'LatestResult', {
        get: () => (history.length > 0 ? history[history.length - 1] : null),
        configurable: true
    });
    Object.defineProperty(entity, 'IsSaved', { value: options.isSaved ?? false, writable: true });
    Object.defineProperty(entity, 'ArtifactID', { value: options.artifactId, writable: true });
    Object.defineProperty(entity, 'UserID', { value: options.targetUserId, writable: true });
    Object.defineProperty(entity, 'SharedByUserID', { value: actor.ID, writable: true });
    Object.defineProperty(entity, 'CanRead', { value: options.canRead ?? true, writable: true });
    Object.defineProperty(entity, 'CanEdit', { value: false, writable: true });
    Object.defineProperty(entity, 'CanDelete', { value: false, writable: true });
    Object.defineProperty(entity, 'CanShare', { value: false, writable: true });
    Object.defineProperty(entity, 'ContextCurrentUser', { value: actor, writable: true });
    Object.defineProperty(entity, 'ProviderToUse', { value: provider, configurable: true });
    Object.defineProperty(entity, 'GetFieldByName', { value: () => null, configurable: true });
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
                    FileID: FILE_ID,
                    RequestedByUserID: restrictedAnalyst.ID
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
                    FileID: FILE_ID,
                    RequestedByUserID: restrictedAnalyst.ID
                }
            });
            expect(await statusUpdate.Save()).toBe(true);
            expect(superSaveSpy).toHaveBeenCalledTimes(1);
            expect(runViewSpy).not.toHaveBeenCalled();
        });

        it('blocks unentitled callers from detaching, re-pointing, or deleting a restricted rendition, keeping follow-up share attempts blocked (F-1)', async () => {
            const devActor = makeUser(ANALYST_ID, 'dev.owner@icf.example', [
                { RoleID: ROLE_DEVELOPER_ID, Role: 'Developer' }
            ]);
            vi.spyOn(UserCache.Instance, 'UserByID').mockImplementation((id) => {
                if (UUIDsEqual(id, CLAIRE_HR_ID)) return claireHr;
                if (UUIDsEqual(id, DIANE_HR_ID)) return dianeHr;
                if (UUIDsEqual(id, ANALYST_ID)) return devActor;
                if (UUIDsEqual(id, BOB_READER_ID)) return bobUnentitled;
                if (UUIDsEqual(id, SYSTEM_USER_ID)) return systemUser;
                return undefined;
            });

            interface StoredRendition {
                ID: string;
                SourceArtifactVersionID: string;
                OutputArtifactVersionID: string | null;
                RequestedByUserID: string;
                ContainsRestrictedData: boolean;
                DataPolicyJSON: string | null;
                FileID: string | null;
            }

            const makeStatefulHarness = (policyJson: string | null) => {
                let stored: StoredRendition | null = {
                    ID: RENDITION_ID,
                    SourceArtifactVersionID: VERSION_SOURCE_ID,
                    OutputArtifactVersionID: VERSION_PUBLISHED_ID,
                    RequestedByUserID: devActor.ID,
                    ContainsRestrictedData: true,
                    DataPolicyJSON: policyJson,
                    FileID: FILE_ID
                };

                const provider = createMockProvider(async (params) => {
                    const filter = String(params.ExtraFilter ?? '');
                    if (params.EntityName === 'MJ: Artifact Versions') {
                        if (filter.includes(ARTIFACT_SOURCE_ID)) {
                            return okResult([{ ID: VERSION_SOURCE_ID, ArtifactID: ARTIFACT_SOURCE_ID }]);
                        }
                        if (filter.includes(ARTIFACT_PUBLISHED_ID)) {
                            return okResult([{ ID: VERSION_PUBLISHED_ID, ArtifactID: ARTIFACT_PUBLISHED_ID }]);
                        }
                        if (filter.includes(ARTIFACT_DECOY_ID)) {
                            return okResult([{ ID: VERSION_DECOY_ID, ArtifactID: ARTIFACT_DECOY_ID }]);
                        }
                        const matched = [
                            { ID: VERSION_SOURCE_ID, ArtifactID: ARTIFACT_SOURCE_ID },
                            { ID: VERSION_PUBLISHED_ID, ArtifactID: ARTIFACT_PUBLISHED_ID },
                            { ID: VERSION_DECOY_ID, ArtifactID: ARTIFACT_DECOY_ID }
                        ].filter((v) => filter.includes(v.ID));
                        return okResult(matched);
                    }
                    if (params.EntityName === 'MJ: Artifacts') {
                        const matched = [
                            { ID: ARTIFACT_SOURCE_ID, UserID: devActor.ID, DelegateEntityID: null, DelegateRecordID: null },
                            { ID: ARTIFACT_PUBLISHED_ID, UserID: devActor.ID, DelegateEntityID: null, DelegateRecordID: null },
                            { ID: ARTIFACT_DECOY_ID, UserID: devActor.ID, DelegateEntityID: null, DelegateRecordID: null }
                        ].filter((a) => filter.includes(a.ID));
                        return okResult(matched);
                    }
                    if (params.EntityName === 'MJ: Artifact Renditions') {
                        if (!stored) {
                            return emptyResult();
                        }
                        if (filter.includes(`ID = '${RENDITION_ID}'`)) {
                            return okResult([stored]);
                        }
                        const matchesRestricted = stored.ContainsRestrictedData;
                        const matchesLink =
                            filter.includes(stored.SourceArtifactVersionID) ||
                            (stored.OutputArtifactVersionID !== null && filter.includes(stored.OutputArtifactVersionID));
                        return matchesRestricted && matchesLink ? okResult([stored]) : emptyResult();
                    }
                    return emptyResult();
                }, allMeta);

                vi.spyOn(MJArtifactRenditionEntity.prototype, 'Save').mockImplementation(async function (this: MJArtifactRenditionEntity) {
                    stored = {
                        ID: this.ID,
                        SourceArtifactVersionID: this.SourceArtifactVersionID,
                        OutputArtifactVersionID: this.OutputArtifactVersionID,
                        RequestedByUserID: this.RequestedByUserID,
                        ContainsRestrictedData: this.ContainsRestrictedData,
                        DataPolicyJSON: this.DataPolicyJSON,
                        FileID: this.FileID
                    };
                    return true;
                });
                vi.spyOn(MJArtifactRenditionEntity.prototype, 'Delete').mockImplementation(async function () {
                    stored = null;
                    return true;
                });
                vi.spyOn(MJArtifactPermissionEntityExtended.prototype, 'Save').mockResolvedValue(true);

                const loadCurrent = (actor: UserInfo, overrides: Partial<StoredRendition> = {}) => {
                    if (!stored) {
                        throw new Error('Expected stored rendition to exist');
                    }
                    return createRenditionEntity(provider, actor, {
                        isSaved: true,
                        sourceVersionId: overrides.SourceArtifactVersionID ?? stored.SourceArtifactVersionID,
                        outputVersionId:
                            'OutputArtifactVersionID' in overrides ? overrides.OutputArtifactVersionID : stored.OutputArtifactVersionID,
                        fileId: 'FileID' in overrides ? overrides.FileID : stored.FileID,
                        requestedByUserId: overrides.RequestedByUserID ?? stored.RequestedByUserID,
                        containsRestrictedData: overrides.ContainsRestrictedData ?? stored.ContainsRestrictedData,
                        dataPolicyJson: 'DataPolicyJSON' in overrides ? overrides.DataPolicyJSON : stored.DataPolicyJSON,
                        oldValues: {
                            ContainsRestrictedData: stored.ContainsRestrictedData,
                            SourceArtifactVersionID: stored.SourceArtifactVersionID,
                            OutputArtifactVersionID: stored.OutputArtifactVersionID,
                            DataPolicyJSON: stored.DataPolicyJSON,
                            FileID: stored.FileID,
                            RequestedByUserID: stored.RequestedByUserID
                        }
                    });
                };

                const attemptShare = async (artifactId: string, actor: UserInfo = devActor) => {
                    const perm = createArtifactPermissionEntity(provider, actor, {
                        artifactId,
                        targetUserId: BOB_READER_ID
                    });
                    return { allowed: await perm.Save(), message: perm.LatestResult?.Message ?? '' };
                };

                return { provider, loadCurrent, attemptShare, getStored: () => stored };
            };

            // 1. Baseline + Detach OutputArtifactVersionID -> null under AllowWidening=false
            const detachHarness = makeStatefulHarness(FORBID_WIDENING_POLICY);
            expect((await detachHarness.attemptShare(ARTIFACT_PUBLISHED_ID)).allowed).toBe(false);

            const detachAttempt = detachHarness.loadCurrent(devActor, { OutputArtifactVersionID: null });
            expect(await detachAttempt.Save()).toBe(false);
            expect(detachAttempt.LatestResult?.Type).toBe('update');
            expect(detachAttempt.LatestResult?.Message).toContain('forbids widening');
            expect(detachHarness.getStored()?.OutputArtifactVersionID).toBe(VERSION_PUBLISHED_ID);
            expect((await detachHarness.attemptShare(ARTIFACT_PUBLISHED_ID)).allowed).toBe(false);

            // 2. Re-point OutputArtifactVersionID -> decoy AND SourceArtifactVersionID -> decoy under SALARY_ONLY_POLICY
            const repointHarness = makeStatefulHarness(SALARY_ONLY_POLICY);
            const repointOutput = repointHarness.loadCurrent(devActor, { OutputArtifactVersionID: VERSION_DECOY_ID });
            expect(await repointOutput.Save()).toBe(false);
            expect(repointOutput.LatestResult?.Message).toContain('Salary');
            expect(repointHarness.getStored()?.OutputArtifactVersionID).toBe(VERSION_PUBLISHED_ID);
            expect((await repointHarness.attemptShare(ARTIFACT_PUBLISHED_ID)).allowed).toBe(false);

            const repointSource = repointHarness.loadCurrent(devActor, { SourceArtifactVersionID: VERSION_DECOY_ID });
            expect(await repointSource.Save()).toBe(false);
            expect(repointSource.LatestResult?.Message).toContain('Salary');
            expect(repointHarness.getStored()?.SourceArtifactVersionID).toBe(VERSION_SOURCE_ID);
            expect((await repointHarness.attemptShare(ARTIFACT_SOURCE_ID)).allowed).toBe(false);

            // 3. Delete restricted rendition (loaded, tampered in-memory, and unloaded without OldValue) -> blocked, share remains blocked
            const deleteHarness = makeStatefulHarness(FORBID_WIDENING_POLICY);
            const deleteAttempt = deleteHarness.loadCurrent(devActor);
            expect(await deleteAttempt.Delete()).toBe(false);
            expect(deleteAttempt.LatestResult?.Type).toBe('delete');
            expect(deleteAttempt.LatestResult?.Message).toContain('forbids widening');
            expect(deleteHarness.getStored()).not.toBeNull();
            expect((await deleteHarness.attemptShare(ARTIFACT_PUBLISHED_ID)).allowed).toBe(false);

            // Tampering in-memory fields prior to Delete() cannot bypass persisted OldValue
            const tamperedDelete = deleteHarness.loadCurrent(devActor, {
                ContainsRestrictedData: false,
                DataPolicyJSON: PUBLISHER_WIDENING_POLICY
            });
            expect(await tamperedDelete.Delete()).toBe(false);
            expect(tamperedDelete.LatestResult?.Type).toBe('delete');
            expect(deleteHarness.getStored()).not.toBeNull();

            // Calling Delete() without Load() (OldValue unavailable) falls back to DB check as System and still denies
            const unloadedDelete = createRenditionEntity(deleteHarness.provider, devActor, {
                isSaved: false,
                containsRestrictedData: false,
                dataPolicyJson: null
            });
            expect(await unloadedDelete.Delete()).toBe(false);
            expect(unloadedDelete.LatestResult?.Type).toBe('delete');
            expect(deleteHarness.getStored()).not.toBeNull();
            expect((await deleteHarness.attemptShare(ARTIFACT_PUBLISHED_ID)).allowed).toBe(false);

            // Even entitled Claire is blocked from deleting under AllowWidening=false, while System can delete
            const claireBlockedDelete = deleteHarness.loadCurrent(claireHr);
            expect(await claireBlockedDelete.Delete()).toBe(false);
            const systemDelete = deleteHarness.loadCurrent(systemUser);
            expect(await systemDelete.Delete()).toBe(true);
            expect(deleteHarness.getStored()).toBeNull();

            // Entitled Claire CAN delete under SALARY_ONLY_POLICY (no AllowWidening=false)
            const salaryDeleteHarness = makeStatefulHarness(SALARY_ONLY_POLICY);
            expect(await salaryDeleteHarness.loadCurrent(devActor).Delete()).toBe(false);
            expect(await salaryDeleteHarness.loadCurrent(claireHr).Delete()).toBe(true);
            expect(salaryDeleteHarness.getStored()).toBeNull();

            // First-time attach of OutputArtifactVersionID (null -> VERSION_PUBLISHED_ID) on a strictly private artifact succeeds even under AllowWidening=false
            const attachHarness = makeStatefulHarness(FORBID_WIDENING_POLICY);
            const firstAttach = createRenditionEntity(attachHarness.provider, devActor, {
                isSaved: true,
                sourceVersionId: VERSION_SOURCE_ID,
                outputVersionId: VERSION_PUBLISHED_ID,
                requestedByUserId: devActor.ID,
                containsRestrictedData: true,
                dataPolicyJson: FORBID_WIDENING_POLICY,
                oldValues: {
                    ContainsRestrictedData: true,
                    SourceArtifactVersionID: VERSION_SOURCE_ID,
                    OutputArtifactVersionID: null,
                    DataPolicyJSON: FORBID_WIDENING_POLICY,
                    FileID: FILE_ID,
                    RequestedByUserID: devActor.ID
                }
            });
            expect(await firstAttach.Save()).toBe(true);

            // Non-restricted renditions can still be freely deleted by non-system callers
            const unrestrictedDelete = createRenditionEntity(attachHarness.provider, devActor, {
                isSaved: true,
                containsRestrictedData: false,
                dataPolicyJson: null,
                oldValues: {
                    ContainsRestrictedData: false,
                    SourceArtifactVersionID: VERSION_SOURCE_ID,
                    OutputArtifactVersionID: VERSION_PUBLISHED_ID,
                    DataPolicyJSON: null,
                    FileID: FILE_ID,
                    RequestedByUserID: devActor.ID
                }
            });
            expect(await unrestrictedDelete.Delete()).toBe(true);
        });

        it('enforces restricted-data entitlement on RequestedByUserID across both create and update (F-2)', async () => {
            const superSaveSpy = vi.spyOn(MJArtifactRenditionEntity.prototype, 'Save').mockResolvedValue(true);
            const devActor = makeUser(ANALYST_ID, 'dev.owner@icf.example', [
                { RoleID: ROLE_DEVELOPER_ID, Role: 'Developer' }
            ]);
            vi.spyOn(UserCache.Instance, 'UserByID').mockImplementation((id) => {
                if (UUIDsEqual(id, CLAIRE_HR_ID)) return claireHr;
                if (UUIDsEqual(id, DIANE_HR_ID)) return dianeHr;
                if (UUIDsEqual(id, ANALYST_ID)) return devActor;
                if (UUIDsEqual(id, BOB_READER_ID)) return bobUnentitled;
                if (UUIDsEqual(id, SYSTEM_USER_ID)) return systemUser;
                return undefined;
            });

            const makePrivateArtifactProvider = (ownerId: string) =>
                createMockProvider(async (params) => {
                    if (params.EntityName === 'MJ: Artifact Versions') {
                        return okResult([{ ID: VERSION_SOURCE_ID, ArtifactID: ARTIFACT_SOURCE_ID }]);
                    }
                    if (params.EntityName === 'MJ: Artifacts') {
                        return okResult([
                            { ID: ARTIFACT_SOURCE_ID, UserID: ownerId, DelegateEntityID: null, DelegateRecordID: null }
                        ]);
                    }
                    return emptyResult();
                }, allMeta);

            const devOwnedProvider = makePrivateArtifactProvider(devActor.ID);
            const claireOwnedProvider = makePrivateArtifactProvider(claireHr.ID);

            // --- CREATE PATHS ---
            // Unentitled Developer creating a restricted rendition naming unentitled Bob as RequestedByUserID
            for (const policy of [FORBID_WIDENING_POLICY, SALARY_ONLY_POLICY, PUBLISHER_WIDENING_POLICY, null]) {
                const blockedCreate = createRenditionEntity(devOwnedProvider, devActor, {
                    isSaved: false,
                    requestedByUserId: BOB_READER_ID,
                    containsRestrictedData: true,
                    dataPolicyJson: policy
                });
                expect(await blockedCreate.Save()).toBe(false);
                expect(blockedCreate.LatestResult?.Type).toBe('create');
            }

            // Entitled Claire creating a restricted rendition naming unentitled Bob fails unless explicit PublisherPolicy allows widening
            for (const policy of [FORBID_WIDENING_POLICY, SALARY_ONLY_POLICY, REQUIRE_GRANTEE_POLICY, null]) {
                const blockedClaireCreate = createRenditionEntity(claireOwnedProvider, claireHr, {
                    isSaved: false,
                    requestedByUserId: BOB_READER_ID,
                    containsRestrictedData: true,
                    dataPolicyJson: policy
                });
                expect(await blockedClaireCreate.Save()).toBe(false);
            }

            // Invalid/empty RequestedByUserID fails closed on create
            const invalidRequesterCreate = createRenditionEntity(claireOwnedProvider, claireHr, {
                isSaved: false,
                requestedByUserId: 'not-a-uuid',
                containsRestrictedData: true,
                dataPolicyJson: SALARY_ONLY_POLICY
            });
            expect(await invalidRequesterCreate.Save()).toBe(false);
            expect(superSaveSpy).not.toHaveBeenCalled();

            // Entitled Claire creating a restricted rendition naming entitled Diane succeeds under SALARY_ONLY_POLICY & REQUIRE_GRANTEE_POLICY
            const allowedEntitledRequester = createRenditionEntity(claireOwnedProvider, claireHr, {
                isSaved: false,
                requestedByUserId: DIANE_HR_ID,
                containsRestrictedData: true,
                dataPolicyJson: REQUIRE_GRANTEE_POLICY
            });
            expect(await allowedEntitledRequester.Save()).toBe(true);

            // Authorized Publisher Claire naming Bob under explicit PublisherPolicy.AllowWidening=true (without RequireGranteeEntitlement) succeeds
            const allowedPublisherWidening = createRenditionEntity(claireOwnedProvider, claireHr, {
                isSaved: false,
                requestedByUserId: BOB_READER_ID,
                containsRestrictedData: true,
                dataPolicyJson: PUBLISHER_WIDENING_POLICY
            });
            expect(await allowedPublisherWidening.Save()).toBe(true);
            expect(superSaveSpy).toHaveBeenCalledTimes(2);

            // --- UPDATE PATHS ---
            // Exact reviewer repro: unentitled actor re-pointing RequestedByUserID to another user on a restricted rendition with AllowWidening=false
            const repointRequesterForbid = createRenditionEntity(devOwnedProvider, devActor, {
                isSaved: true,
                requestedByUserId: BOB_READER_ID,
                containsRestrictedData: true,
                dataPolicyJson: FORBID_WIDENING_POLICY,
                oldValues: {
                    ContainsRestrictedData: true,
                    SourceArtifactVersionID: VERSION_SOURCE_ID,
                    OutputArtifactVersionID: null,
                    DataPolicyJSON: FORBID_WIDENING_POLICY,
                    FileID: FILE_ID,
                    RequestedByUserID: devActor.ID
                }
            });
            expect(await repointRequesterForbid.Save()).toBe(false);
            expect(repointRequesterForbid.LatestResult?.Message).toContain('forbids widening');

            // Unentitled Developer attempting to reassign RequestedByUserID from Claire to THEMSELVES on an existing restricted rendition
            const selfAssignAttempt = createRenditionEntity(devOwnedProvider, devActor, {
                isSaved: true,
                requestedByUserId: devActor.ID,
                containsRestrictedData: true,
                dataPolicyJson: SALARY_ONLY_POLICY,
                oldValues: {
                    ContainsRestrictedData: true,
                    SourceArtifactVersionID: VERSION_SOURCE_ID,
                    OutputArtifactVersionID: null,
                    DataPolicyJSON: SALARY_ONLY_POLICY,
                    FileID: FILE_ID,
                    RequestedByUserID: CLAIRE_HR_ID
                }
            });
            expect(await selfAssignAttempt.Save()).toBe(false);
            expect(selfAssignAttempt.LatestResult?.Message).toContain('Salary');

            // Entitled Claire re-pointing RequestedByUserID to unentitled Bob under SALARY_ONLY_POLICY is blocked (even though Claire passes prior-policy check!)
            const claireToBobUpdate = createRenditionEntity(claireOwnedProvider, claireHr, {
                isSaved: true,
                requestedByUserId: BOB_READER_ID,
                containsRestrictedData: true,
                dataPolicyJson: SALARY_ONLY_POLICY,
                oldValues: {
                    ContainsRestrictedData: true,
                    SourceArtifactVersionID: VERSION_SOURCE_ID,
                    OutputArtifactVersionID: null,
                    DataPolicyJSON: SALARY_ONLY_POLICY,
                    FileID: FILE_ID,
                    RequestedByUserID: CLAIRE_HR_ID
                }
            });
            expect(await claireToBobUpdate.Save()).toBe(false);
            expect(claireToBobUpdate.LatestResult?.Message).toContain('bob.reader@icf.example');

            // Flipping an existing unrestricted rendition whose RequestedByUserID is already Bob to ContainsRestrictedData=true is blocked
            const upgradeToRestricted = createRenditionEntity(claireOwnedProvider, claireHr, {
                isSaved: true,
                requestedByUserId: BOB_READER_ID,
                containsRestrictedData: true,
                dataPolicyJson: SALARY_ONLY_POLICY,
                oldValues: {
                    ContainsRestrictedData: false,
                    SourceArtifactVersionID: VERSION_SOURCE_ID,
                    OutputArtifactVersionID: null,
                    DataPolicyJSON: null,
                    FileID: FILE_ID,
                    RequestedByUserID: BOB_READER_ID
                }
            });
            expect(await upgradeToRestricted.Save()).toBe(false);
            expect(upgradeToRestricted.LatestResult?.Message).toContain('bob.reader@icf.example');

            // Entitled Claire re-pointing RequestedByUserID to entitled Diane under SALARY_ONLY_POLICY succeeds
            const claireToDianeUpdate = createRenditionEntity(claireOwnedProvider, claireHr, {
                isSaved: true,
                requestedByUserId: DIANE_HR_ID,
                containsRestrictedData: true,
                dataPolicyJson: SALARY_ONLY_POLICY,
                oldValues: {
                    ContainsRestrictedData: true,
                    SourceArtifactVersionID: VERSION_SOURCE_ID,
                    OutputArtifactVersionID: null,
                    DataPolicyJSON: SALARY_ONLY_POLICY,
                    FileID: FILE_ID,
                    RequestedByUserID: CLAIRE_HR_ID
                }
            });
            expect(await claireToDianeUpdate.Save()).toBe(true);
            expect(superSaveSpy).toHaveBeenCalledTimes(3);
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

    describe('MJArtifactRenditionEntityServer (unflagged rendition reusing restricted FileID)', () => {
        it('blocks an unflagged rendition from reusing a restricted rendition FileID for an unentitled caller or RequestedByUserID', async () => {
            const superSaveSpy = vi.spyOn(MJArtifactRenditionEntity.prototype, 'Save').mockResolvedValue(true);
            const sharedFileId = '88888888-8888-4888-8888-888888888888';
            const provider = createMockProvider(async (params) => {
                if (params.EntityName === 'MJ: Artifact Renditions' && params.ExtraFilter?.includes(sharedFileId)) {
                    return okResult([
                        {
                            ID: RENDITION_ID,
                            ContainsRestrictedData: true,
                            DataPolicyJSON: REQUIRE_GRANTEE_POLICY
                        }
                    ]);
                }
                if (params.EntityName === 'MJ: Artifact Versions') {
                    return okResult([{ ID: VERSION_SOURCE_ID, ArtifactID: ARTIFACT_SOURCE_ID }]);
                }
                if (params.EntityName === 'MJ: Artifacts') {
                    return okResult([{ ID: ARTIFACT_SOURCE_ID, UserID: CLAIRE_HR_ID, DelegateEntityID: null, DelegateRecordID: null }]);
                }
                return emptyResult();
            }, allMeta);

            const makeUnflaggedRendition = (actor: UserInfo, requestedByUserId: string) => {
                const ren = Object.create(MJArtifactRenditionEntityServer.prototype) as MJArtifactRenditionEntityServer;
                const history: MJArtifactRenditionEntityServer['ResultHistory'] = [];
                Object.defineProperty(ren, '_resultHistory', { value: history, writable: true });
                Object.defineProperty(ren, 'ResultHistory', { get: () => history, configurable: true });
                Object.defineProperty(ren, 'IsSaved', { value: false, writable: true });
                Object.defineProperty(ren, 'ID', { value: '77777777-7777-4777-8777-777777777777', writable: true });
                Object.defineProperty(ren, 'ContainsRestrictedData', { value: false, writable: true });
                Object.defineProperty(ren, 'FileID', { value: sharedFileId, writable: true });
                Object.defineProperty(ren, 'SourceArtifactVersionID', { value: VERSION_SOURCE_ID, writable: true });
                Object.defineProperty(ren, 'OutputArtifactVersionID', { value: null, writable: true });
                Object.defineProperty(ren, 'RequestedByUserID', { value: requestedByUserId, writable: true });
                Object.defineProperty(ren, 'DataPolicyJSON', { value: null, writable: true });
                Object.defineProperty(ren, 'ContextCurrentUser', { value: actor, writable: true });
                Object.defineProperty(ren, 'ProviderToUse', { value: provider, configurable: true });
                return { ren, history };
            };

            // Unentitled Bob cannot save an unflagged rendition pointing to restricted sharedFileId
            const bobAttempt = makeUnflaggedRendition(bobUnentitled, BOB_READER_ID);
            expect(await bobAttempt.ren.Save()).toBe(false);
            expect(bobAttempt.history.length).toBeGreaterThan(0);
            expect(superSaveSpy).not.toHaveBeenCalled();

            // Entitled Claire cannot set RequestedByUserID to unentitled Bob on restricted sharedFileId
            const claireForBob = makeUnflaggedRendition(claireHr, BOB_READER_ID);
            expect(await claireForBob.ren.Save()).toBe(false);
            expect(superSaveSpy).not.toHaveBeenCalled();

            // Entitled Claire referencing restricted sharedFileId for entitled Diane succeeds
            const claireForDiane = makeUnflaggedRendition(claireHr, DIANE_HR_ID);
            expect(await claireForDiane.ren.Save()).toBe(true);
            expect(superSaveSpy).toHaveBeenCalledTimes(1);
        });

        it('blocks create-then-share (PATH A) and version-link re-pointing (PATH B) for unflagged renditions referencing a restricted FileID', async () => {
            const devActor = makeUser(ANALYST_ID, 'dev.owner@icf.example', [
                { RoleID: ROLE_DEVELOPER_ID, Role: 'Developer' }
            ]);
            vi.spyOn(UserCache.Instance, 'UserByID').mockImplementation((id) => {
                if (UUIDsEqual(id, CLAIRE_HR_ID)) return claireHr;
                if (UUIDsEqual(id, DIANE_HR_ID)) return dianeHr;
                if (UUIDsEqual(id, ANALYST_ID)) return devActor;
                if (UUIDsEqual(id, BOB_READER_ID)) return bobUnentitled;
                if (UUIDsEqual(id, SYSTEM_USER_ID)) return systemUser;
                return undefined;
            });

            const sharedFileId = '88888888-8888-4888-8888-888888888881';
            const unflaggedRenditionId = '77777777-7777-4777-8777-777777777771';
            const superRenditionSaveSpy = vi.spyOn(MJArtifactRenditionEntity.prototype, 'Save').mockResolvedValue(true);
            const superPermSaveSpy = vi.spyOn(MJArtifactPermissionEntityExtended.prototype, 'Save').mockResolvedValue(true);
            const superColArtifactSaveSpy = vi.spyOn(MJCollectionArtifactEntity.prototype, 'Save').mockResolvedValue(true);
            const superColPermSaveSpy = vi.spyOn(MJCollectionPermissionEntityExtended.prototype, 'Save').mockResolvedValue(true);
            const superArtifactSaveSpy = vi.spyOn(MJArtifactEntity.prototype, 'Save').mockResolvedValue(true);

            interface MockRenditionRecord {
                ID: string;
                SourceArtifactVersionID: string;
                OutputArtifactVersionID: string | null;
                FileID: string | null;
                ContainsRestrictedData: boolean;
                DataPolicyJSON: string | null;
            }

            const buildFileReuseProvider = (options: {
                policyJson: string | null;
                unflaggedRenditionOnPrivateDecoy?: boolean;
                decoyOwnerId: string;
                publishedSharedWithUserIds: string[];
                collectionMembers?: string[];
            }) => {
                const rows: MockRenditionRecord[] = [
                    {
                        ID: RENDITION_ID,
                        SourceArtifactVersionID: VERSION_SOURCE_ID,
                        OutputArtifactVersionID: null,
                        FileID: sharedFileId,
                        ContainsRestrictedData: true,
                        DataPolicyJSON: options.policyJson
                    }
                ];
                if (options.unflaggedRenditionOnPrivateDecoy) {
                    rows.push({
                        ID: unflaggedRenditionId,
                        SourceArtifactVersionID: VERSION_DECOY_ID,
                        OutputArtifactVersionID: null,
                        FileID: sharedFileId,
                        ContainsRestrictedData: false,
                        DataPolicyJSON: null
                    });
                }

                return createMockProvider(async (params) => {
                    const filter = `${String(params.ExtraFilter ?? '')} ${JSON.stringify(params.Parameters ?? {})}`;
                    if (params.EntityName === 'MJ: Artifact Versions') {
                        const versions = [
                            { ID: VERSION_SOURCE_ID, ArtifactID: ARTIFACT_SOURCE_ID, FileID: null },
                            { ID: VERSION_DECOY_ID, ArtifactID: ARTIFACT_DECOY_ID, FileID: null },
                            { ID: VERSION_PUBLISHED_ID, ArtifactID: ARTIFACT_PUBLISHED_ID, FileID: null }
                        ];
                        return okResult(
                            versions.filter((v) => filter.includes(v.ID) || filter.includes(v.ArtifactID))
                        );
                    }
                    if (params.EntityName === 'MJ: Artifacts') {
                        const artifacts = [
                            { ID: ARTIFACT_SOURCE_ID, UserID: CLAIRE_HR_ID, DelegateEntityID: null, DelegateRecordID: null },
                            { ID: ARTIFACT_DECOY_ID, UserID: options.decoyOwnerId, DelegateEntityID: null, DelegateRecordID: null },
                            { ID: ARTIFACT_PUBLISHED_ID, UserID: CLAIRE_HR_ID, DelegateEntityID: null, DelegateRecordID: null }
                        ];
                        return okResult(artifacts.filter((a) => filter.includes(a.ID)));
                    }
                    if (params.EntityName === 'MJ: Artifact Permissions') {
                        if (filter.includes(ARTIFACT_PUBLISHED_ID)) {
                            return okResult(
                                options.publishedSharedWithUserIds.map((uid) => ({
                                    UserID: uid,
                                    CanRead: true,
                                    CanEdit: false,
                                    CanDelete: false,
                                    CanShare: false
                                }))
                            );
                        }
                        return emptyResult();
                    }
                    if (params.EntityName === 'MJ: Collections') {
                        if (filter.includes('ParentID IN')) {
                            return emptyResult();
                        }
                        return okResult([{ ID: COLLECTION_PARENT_ID, OwnerID: CLAIRE_HR_ID, ParentID: null }]);
                    }
                    if (params.EntityName === 'MJ: Collection Artifacts') {
                        if (filter.includes(COLLECTION_PARENT_ID)) {
                            return okResult([{ CollectionID: COLLECTION_PARENT_ID, ArtifactVersionID: VERSION_DECOY_ID }]);
                        }
                        return emptyResult();
                    }
                    if (params.EntityName === 'MJ: Collection Permissions') {
                        return okResult(
                            (options.collectionMembers ?? []).map((uid) => ({
                                CollectionID: COLLECTION_PARENT_ID,
                                UserID: uid,
                                CanRead: true,
                                CanEdit: false,
                                CanDelete: false,
                                CanShare: false
                            }))
                        );
                    }
                    if (params.EntityName === 'MJ: Artifact Renditions') {
                        const filtered = rows.filter((r) => {
                            if (filter.includes(`ID <> '${r.ID}'`)) {
                                return false;
                            }
                            if (filter.includes('ContainsRestrictedData = 1') && !r.ContainsRestrictedData) {
                                return false;
                            }
                            if (filter.includes('FileID')) {
                                return r.FileID !== null && filter.includes(r.FileID);
                            }
                            return (
                                filter.includes(r.SourceArtifactVersionID) ||
                                (r.OutputArtifactVersionID !== null && filter.includes(r.OutputArtifactVersionID))
                            );
                        });
                        return okResult(filtered);
                    }
                    return emptyResult();
                }, allMeta);
            };

            // PATH A1: Creating an unflagged rendition on caller's OWN strictly private artifact (empty other audience)
            // MUST be denied immediately under AllowWidening=false (for both devActor and Claire) AND for unentitled
            // devActor under SALARY_ONLY_POLICY / null policy.
            const forbidProvider = buildFileReuseProvider({
                policyJson: FORBID_WIDENING_POLICY,
                decoyOwnerId: devActor.ID,
                publishedSharedWithUserIds: [BOB_READER_ID]
            });
            const devPrivateForbid = createRenditionEntity(forbidProvider, devActor, {
                isSaved: false,
                sourceVersionId: VERSION_DECOY_ID,
                fileId: sharedFileId,
                requestedByUserId: devActor.ID,
                containsRestrictedData: false,
                dataPolicyJson: null
            });
            Object.defineProperty(devPrivateForbid, 'ID', { value: unflaggedRenditionId, writable: true });
            expect(await devPrivateForbid.Save()).toBe(false);
            expect(devPrivateForbid.LatestResult?.Message).toContain('forbids referencing or widening');

            const clairePrivateForbidProvider = buildFileReuseProvider({
                policyJson: FORBID_WIDENING_POLICY,
                decoyOwnerId: CLAIRE_HR_ID,
                publishedSharedWithUserIds: [BOB_READER_ID]
            });
            const clairePrivateForbid = createRenditionEntity(clairePrivateForbidProvider, claireHr, {
                isSaved: false,
                sourceVersionId: VERSION_DECOY_ID,
                fileId: sharedFileId,
                requestedByUserId: CLAIRE_HR_ID,
                containsRestrictedData: false,
                dataPolicyJson: null
            });
            Object.defineProperty(clairePrivateForbid, 'ID', { value: unflaggedRenditionId, writable: true });
            expect(await clairePrivateForbid.Save()).toBe(false);
            expect(clairePrivateForbid.LatestResult?.Message).toContain('forbids referencing or widening');

            const salaryDevProvider = buildFileReuseProvider({
                policyJson: SALARY_ONLY_POLICY,
                decoyOwnerId: devActor.ID,
                publishedSharedWithUserIds: [BOB_READER_ID]
            });
            const devPrivateSalary = createRenditionEntity(salaryDevProvider, devActor, {
                isSaved: false,
                sourceVersionId: VERSION_DECOY_ID,
                fileId: sharedFileId,
                requestedByUserId: devActor.ID,
                containsRestrictedData: false,
                dataPolicyJson: null
            });
            Object.defineProperty(devPrivateSalary, 'ID', { value: unflaggedRenditionId, writable: true });
            expect(await devPrivateSalary.Save()).toBe(false);
            expect(devPrivateSalary.LatestResult?.Message).toContain('Salary');
            expect(superRenditionSaveSpy).not.toHaveBeenCalled();

            // PATH A2 (Create-then-share defense in depth): Even when an unflagged rendition referencing sharedFileId
            // already exists on private ARTIFACT_DECOY_ID (e.g., created by System or by entitled Claire under
            // REQUIRE_GRANTEE_POLICY), widening ARTIFACT_DECOY_ID via ANY path MUST pick up R1's policy via FileID!
            const createThenShareProvider = buildFileReuseProvider({
                policyJson: FORBID_WIDENING_POLICY,
                unflaggedRenditionOnPrivateDecoy: true,
                decoyOwnerId: CLAIRE_HR_ID,
                publishedSharedWithUserIds: [BOB_READER_ID],
                collectionMembers: [BOB_READER_ID]
            });

            // 1) Direct share via MJArtifactPermissionEntityServer -> blocked
            const directShare = createArtifactPermissionEntity(createThenShareProvider, claireHr, {
                artifactId: ARTIFACT_DECOY_ID,
                targetUserId: BOB_READER_ID
            });
            expect(await directShare.Save()).toBe(false);
            expect(directShare.LatestResult?.Message).toContain('forbids widening');
            expect(superPermSaveSpy).not.toHaveBeenCalled();

            // 2) Collection add via MJCollectionArtifactEntityServer -> blocked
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
                ArtifactID: ARTIFACT_DECOY_ID,
                CanRead: true,
                CanEdit: true,
                CanDelete: true,
                CanShare: true,
                Source: 'Owner',
                Reason: 'Owner'
            });
            const colAdd = createCollectionArtifactEntity(createThenShareProvider, claireHr, {
                collectionId: COLLECTION_PARENT_ID,
                artifactVersionId: VERSION_DECOY_ID
            });
            expect(await colAdd.Save()).toBe(false);
            expect(colAdd.LatestResult?.Message).toContain('forbids widening');
            expect(superColArtifactSaveSpy).not.toHaveBeenCalled();

            // 3) Collection permission grant via MJCollectionPermissionEntityServer -> blocked
            const colPerm = createCollectionPermissionEntity(createThenShareProvider, claireHr, {
                collectionId: COLLECTION_PARENT_ID,
                targetUserId: BOB_READER_ID,
                isSaved: false,
                canRead: true
            });
            expect(await colPerm.Save()).toBe(false);
            expect(colPerm.LatestResult?.Message).toContain('forbids widening');
            expect(superColPermSaveSpy).not.toHaveBeenCalled();

            // 4) Ownership transfer via MJArtifactEntityServer -> blocked
            const decoyArtifactTransfer = Object.create(MJArtifactEntityServer.prototype) as MJArtifactEntityServer;
            const transferHistory: MJArtifactEntityServer['ResultHistory'] = [];
            Object.defineProperty(decoyArtifactTransfer, '_resultHistory', { value: transferHistory, writable: true });
            Object.defineProperty(decoyArtifactTransfer, 'ResultHistory', { get: () => transferHistory, configurable: true });
            Object.defineProperty(decoyArtifactTransfer, 'IsSaved', { value: true, writable: true });
            Object.defineProperty(decoyArtifactTransfer, 'ID', { value: ARTIFACT_DECOY_ID, writable: true });
            Object.defineProperty(decoyArtifactTransfer, 'UserID', { value: BOB_READER_ID, writable: true });
            Object.defineProperty(decoyArtifactTransfer, 'DelegateEntityID', { value: null, writable: true });
            Object.defineProperty(decoyArtifactTransfer, 'DelegateRecordID', { value: null, writable: true });
            Object.defineProperty(decoyArtifactTransfer, 'DelegateEntity', { value: null, writable: true });
            Object.defineProperty(decoyArtifactTransfer, 'ContextCurrentUser', { value: claireHr, writable: true });
            Object.defineProperty(decoyArtifactTransfer, 'ProviderToUse', { value: createThenShareProvider, configurable: true });
            const transferFields = [
                { Name: 'UserID', OldValue: CLAIRE_HR_ID },
                { Name: 'DelegateEntityID', OldValue: null },
                { Name: 'DelegateRecordID', OldValue: null }
            ];
            Object.defineProperty(decoyArtifactTransfer, 'Fields', { value: transferFields, configurable: true });
            Object.defineProperty(decoyArtifactTransfer, 'GetFieldByName', {
                value: (name: string) => transferFields.find((f) => f.Name === name),
                configurable: true
            });
            expect(await decoyArtifactTransfer.Save()).toBe(false);
            expect(transferHistory[0]?.Message).toContain('forbids widening');
            expect(superArtifactSaveSpy).not.toHaveBeenCalled();

            // 5) Guest link / broad audience check -> blocked
            const guestGuard = await CheckRestrictedRenditionsWideningForBroadAudience(
                createThenShareProvider,
                [ARTIFACT_DECOY_ID],
                claireHr,
                'anonymous external guest share link'
            );
            expect(guestGuard.Allowed).toBe(false);
            expect(guestGuard.Reason).toContain('forbids widening');

            // PATH B: Re-pointing SourceArtifactVersionID or OutputArtifactVersionID of a saved unflagged rendition
            // holding sharedFileId onto an already-shared artifact MUST be denied even when FileID & RequestedByUserID
            // are untouched (not dirty).
            const repointSalaryProvider = buildFileReuseProvider({
                policyJson: SALARY_ONLY_POLICY,
                unflaggedRenditionOnPrivateDecoy: true,
                decoyOwnerId: CLAIRE_HR_ID,
                publishedSharedWithUserIds: [BOB_READER_ID]
            });

            // Re-pointing SourceArtifactVersionID onto ARTIFACT_PUBLISHED_ID (shared with unentitled Bob) -> denied!
            const repointSourceToShared = createRenditionEntity(repointSalaryProvider, claireHr, {
                isSaved: true,
                sourceVersionId: VERSION_PUBLISHED_ID,
                outputVersionId: null,
                fileId: sharedFileId,
                requestedByUserId: CLAIRE_HR_ID,
                containsRestrictedData: false,
                dataPolicyJson: null,
                oldValues: {
                    ContainsRestrictedData: false,
                    SourceArtifactVersionID: VERSION_DECOY_ID,
                    OutputArtifactVersionID: null,
                    DataPolicyJSON: null,
                    FileID: sharedFileId,
                    RequestedByUserID: CLAIRE_HR_ID
                }
            });
            Object.defineProperty(repointSourceToShared, 'ID', { value: unflaggedRenditionId, writable: true });
            expect(await repointSourceToShared.Save()).toBe(false);
            expect(repointSourceToShared.LatestResult?.Message).toContain('bob.reader@icf.example');

            // Attaching OutputArtifactVersionID onto ARTIFACT_PUBLISHED_ID (shared with unentitled Bob) -> denied!
            const repointOutputToShared = createRenditionEntity(repointSalaryProvider, claireHr, {
                isSaved: true,
                sourceVersionId: VERSION_DECOY_ID,
                outputVersionId: VERSION_PUBLISHED_ID,
                fileId: sharedFileId,
                requestedByUserId: CLAIRE_HR_ID,
                containsRestrictedData: false,
                dataPolicyJson: null,
                oldValues: {
                    ContainsRestrictedData: false,
                    SourceArtifactVersionID: VERSION_DECOY_ID,
                    OutputArtifactVersionID: null,
                    DataPolicyJSON: null,
                    FileID: sharedFileId,
                    RequestedByUserID: CLAIRE_HR_ID
                }
            });
            Object.defineProperty(repointOutputToShared, 'ID', { value: unflaggedRenditionId, writable: true });
            expect(await repointOutputToShared.Save()).toBe(false);
            expect(repointOutputToShared.LatestResult?.Message).toContain('bob.reader@icf.example');
            expect(superRenditionSaveSpy).not.toHaveBeenCalled();

            // Re-pointing SourceArtifactVersionID onto an artifact shared ONLY with entitled Diane by entitled Claire -> allowed!
            const repointEntitledProvider = buildFileReuseProvider({
                policyJson: SALARY_ONLY_POLICY,
                unflaggedRenditionOnPrivateDecoy: true,
                decoyOwnerId: CLAIRE_HR_ID,
                publishedSharedWithUserIds: [DIANE_HR_ID]
            });
            const repointSourceToEntitled = createRenditionEntity(repointEntitledProvider, claireHr, {
                isSaved: true,
                sourceVersionId: VERSION_PUBLISHED_ID,
                outputVersionId: null,
                fileId: sharedFileId,
                requestedByUserId: CLAIRE_HR_ID,
                containsRestrictedData: false,
                dataPolicyJson: null,
                oldValues: {
                    ContainsRestrictedData: false,
                    SourceArtifactVersionID: VERSION_DECOY_ID,
                    OutputArtifactVersionID: null,
                    DataPolicyJSON: null,
                    FileID: sharedFileId,
                    RequestedByUserID: CLAIRE_HR_ID
                }
            });
            Object.defineProperty(repointSourceToEntitled, 'ID', { value: unflaggedRenditionId, writable: true });
            expect(await repointSourceToEntitled.Save()).toBe(true);
            expect(superRenditionSaveSpy).toHaveBeenCalledTimes(1);
        });
    });

    describe('MJArtifactVersionEntityServer & FileID-aware widening for File-mode versions and FileEntityRecordLinks', () => {
        it('blocks attaching a restricted rendition FileID to an ArtifactVersion and blocks subsequent widening on File-mode versions', async () => {
            const sharedFileId = '88888888-8888-4888-8888-888888888882';
            const cleanFileId = '88888888-8888-4888-8888-888888888883';
            const superVersionSaveSpy = vi.spyOn(MJArtifactVersionEntity.prototype, 'Save').mockResolvedValue(true);
            const superPermSaveSpy = vi.spyOn(MJArtifactPermissionEntityExtended.prototype, 'Save').mockResolvedValue(true);

            vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolvePermissions').mockResolvedValue({
                ArtifactID: ARTIFACT_DECOY_ID,
                CanRead: true,
                CanEdit: true,
                CanDelete: true,
                CanShare: true,
                Source: 'Owner',
                Reason: 'Owner'
            });

            const buildVersionProvider = (options: {
                policyJson: string;
                decoyOwnerId: string;
                decoySharedWithUserIds?: string[];
                decoyVersionHasRestrictedFile?: boolean;
            }) =>
                createMockProvider(async (params) => {
                    const filter = String(params.ExtraFilter ?? '');
                    if (params.EntityName === 'MJ: Artifacts') {
                        return okResult([
                            {
                                ID: ARTIFACT_DECOY_ID,
                                UserID: options.decoyOwnerId,
                                Type: 'Document',
                                DelegateEntityID: null,
                                DelegateRecordID: null
                            }
                        ]);
                    }
                    if (params.EntityName === 'MJ: Artifact Versions') {
                        if (options.decoyVersionHasRestrictedFile) {
                            return okResult([
                                {
                                    ID: VERSION_DECOY_ID,
                                    ArtifactID: ARTIFACT_DECOY_ID,
                                    VersionNumber: 1,
                                    Content: '',
                                    Configuration: null,
                                    ContentMode: 'File',
                                    FileID: sharedFileId
                                }
                            ]);
                        }
                        return emptyResult();
                    }
                    if (params.EntityName === 'MJ: Artifact Permissions') {
                        return okResult(
                            (options.decoySharedWithUserIds ?? []).map((uid) => ({
                                UserID: uid,
                                CanRead: true,
                                CanEdit: false,
                                CanDelete: false,
                                CanShare: false
                            }))
                        );
                    }
                    if (params.EntityName === 'MJ: Artifact Renditions') {
                        if (filter.includes(sharedFileId)) {
                            return okResult([
                                {
                                    ID: RENDITION_ID,
                                    SourceArtifactVersionID: VERSION_SOURCE_ID,
                                    OutputArtifactVersionID: null,
                                    FileID: sharedFileId,
                                    ContainsRestrictedData: true,
                                    DataPolicyJSON: options.policyJson
                                }
                            ]);
                        }
                        return emptyResult();
                    }
                    return emptyResult();
                }, allMeta);

            const makeFileModeVersion = (
                provider: IMetadataProvider,
                actor: UserInfo,
                fileId: string,
                contentMode: 'File' | 'Text' = 'File'
            ) => {
                const ver = Object.create(MJArtifactVersionEntityServer.prototype) as MJArtifactVersionEntityServer;
                const history: MJArtifactVersionEntityServer['ResultHistory'] = [];
                Object.defineProperty(ver, '_resultHistory', { value: history, writable: true });
                Object.defineProperty(ver, 'ResultHistory', { get: () => history, configurable: true });
                Object.defineProperty(ver, 'LatestResult', {
                    get: () => (history.length > 0 ? history[history.length - 1] : null),
                    configurable: true
                });
                Object.defineProperty(ver, 'IsSaved', { value: false, writable: true });
                Object.defineProperty(ver, 'ID', { value: VERSION_DECOY_ID, writable: true });
                Object.defineProperty(ver, 'ArtifactID', { value: ARTIFACT_DECOY_ID, writable: true });
                Object.defineProperty(ver, 'ContentMode', { value: contentMode, writable: true });
                Object.defineProperty(ver, 'FileID', { value: fileId, writable: true });
                Object.defineProperty(ver, 'Content', { value: '', writable: true });
                Object.defineProperty(ver, 'Configuration', { value: null, writable: true });
                Object.defineProperty(ver, 'VersionNumber', { value: 1, writable: true });
                Object.defineProperty(ver, 'UserID', { value: actor.ID, writable: true });
                Object.defineProperty(ver, 'ContextCurrentUser', { value: actor, writable: true });
                Object.defineProperty(ver, 'ProviderToUse', { value: provider, configurable: true });
                Object.defineProperty(ver, 'Fields', { value: [], configurable: true });
                Object.defineProperty(ver, 'GetFieldByName', { value: () => undefined, configurable: true });
                return ver;
            };

            // 1) Unentitled UI user Bob cannot attach restricted sharedFileId to a File-mode (or Text-mode) version on Bob's own private artifact
            const bobPrivateProvider = buildVersionProvider({
                policyJson: SALARY_ONLY_POLICY,
                decoyOwnerId: BOB_READER_ID
            });
            const bobFileVersion = makeFileModeVersion(bobPrivateProvider, bobUnentitled, sharedFileId, 'File');
            expect(await bobFileVersion.Save()).toBe(false);
            expect(bobFileVersion.LatestResult?.Message).toContain('Salary');

            const bobTextModeWithFileId = makeFileModeVersion(bobPrivateProvider, bobUnentitled, sharedFileId, 'Text');
            expect(await bobTextModeWithFileId.Save()).toBe(false);
            expect(bobTextModeWithFileId.LatestResult?.Message).toContain('Salary');

            // 2) Even entitled Claire cannot attach sharedFileId when AllowWidening=false
            const claireForbidProvider = buildVersionProvider({
                policyJson: FORBID_WIDENING_POLICY,
                decoyOwnerId: CLAIRE_HR_ID
            });
            const claireForbidVersion = makeFileModeVersion(claireForbidProvider, claireHr, sharedFileId, 'File');
            expect(await claireForbidVersion.Save()).toBe(false);
            expect(claireForbidVersion.LatestResult?.Message).toContain('forbids referencing or widening');

            // 3) Entitled Claire cannot attach sharedFileId to an artifact already shared with unentitled Bob under REQUIRE_GRANTEE_POLICY
            const claireSharedWithBobProvider = buildVersionProvider({
                policyJson: REQUIRE_GRANTEE_POLICY,
                decoyOwnerId: CLAIRE_HR_ID,
                decoySharedWithUserIds: [BOB_READER_ID]
            });
            const claireSharedVersion = makeFileModeVersion(claireSharedWithBobProvider, claireHr, sharedFileId, 'File');
            expect(await claireSharedVersion.Save()).toBe(false);
            expect(claireSharedVersion.LatestResult?.Message).toContain('bob.reader@icf.example');
            expect(superVersionSaveSpy).not.toHaveBeenCalled();

            // 4) Entitled Claire CAN save a File-mode version on her own private artifact under REQUIRE_GRANTEE_POLICY,
            //    and a normal unrestricted fileId is always allowed.
            const clairePrivateRequireGrantee = buildVersionProvider({
                policyJson: REQUIRE_GRANTEE_POLICY,
                decoyOwnerId: CLAIRE_HR_ID
            });
            const clairePrivateVersion = makeFileModeVersion(clairePrivateRequireGrantee, claireHr, sharedFileId, 'File');
            expect(await clairePrivateVersion.Save()).toBe(true);
            const cleanVersion = makeFileModeVersion(bobPrivateProvider, bobUnentitled, cleanFileId, 'File');
            expect(await cleanVersion.Save()).toBe(true);
            expect(superVersionSaveSpy).toHaveBeenCalledTimes(2);

            // 5) Once ARTIFACT_DECOY_ID holds a File-mode version pointing to sharedFileId (with zero renditions on
            //    ARTIFACT_DECOY_ID), sharing ARTIFACT_DECOY_ID with unentitled Bob MUST still be blocked via Fix (1)!
            const persistedFileVersionProvider = buildVersionProvider({
                policyJson: REQUIRE_GRANTEE_POLICY,
                decoyOwnerId: CLAIRE_HR_ID,
                decoyVersionHasRestrictedFile: true
            });
            const shareToBob = createArtifactPermissionEntity(persistedFileVersionProvider, claireHr, {
                artifactId: ARTIFACT_DECOY_ID,
                targetUserId: BOB_READER_ID
            });
            expect(await shareToBob.Save()).toBe(false);
            expect(shareToBob.LatestResult?.Message).toContain('Target grantee');
            expect(superPermSaveSpy).not.toHaveBeenCalled();

            // Sharing the same File-mode artifact to entitled Diane succeeds
            const shareToDiane = createArtifactPermissionEntity(persistedFileVersionProvider, claireHr, {
                artifactId: ARTIFACT_DECOY_ID,
                targetUserId: DIANE_HR_ID
            });
            expect(await shareToDiane.Save()).toBe(true);
            expect(superPermSaveSpy).toHaveBeenCalledTimes(1);
        });

        it('enforces restricted rendition policies discovered via MJ: File Entity Record Links on the artifact', async () => {
            const linkedFileId = '88888888-8888-4888-8888-888888888884';
            const fileLinksMeta = makeMockEntityInfo({
                ID: 'f6666666-6666-4666-8666-666666666666',
                Name: 'MJ: File Entity Record Links'
            });
            const superPermSaveSpy = vi.spyOn(MJArtifactPermissionEntityExtended.prototype, 'Save').mockResolvedValue(true);

            const provider = createMockProvider(
                async (params) => {
                    const filter = String(params.ExtraFilter ?? '');
                    if (params.EntityName === 'MJ: Artifact Versions') {
                        return emptyResult();
                    }
                    if (params.EntityName === 'MJ: File Entity Record Links' && filter.includes(ARTIFACT_DECOY_ID)) {
                        return okResult([{ FileID: linkedFileId }]);
                    }
                    if (params.EntityName === 'MJ: Artifact Renditions' && filter.includes(linkedFileId)) {
                        return okResult([
                            {
                                ID: RENDITION_ID,
                                SourceArtifactVersionID: VERSION_SOURCE_ID,
                                OutputArtifactVersionID: null,
                                FileID: linkedFileId,
                                ContainsRestrictedData: true,
                                DataPolicyJSON: FORBID_WIDENING_POLICY
                            }
                        ]);
                    }
                    return emptyResult();
                },
                [...allMeta, fileLinksMeta]
            );

            const shareLinked = createArtifactPermissionEntity(provider, claireHr, {
                artifactId: ARTIFACT_DECOY_ID,
                targetUserId: BOB_READER_ID
            });
            expect(await shareLinked.Save()).toBe(false);
            expect(shareLinked.LatestResult?.Message).toContain('forbids widening');
            expect(superPermSaveSpy).not.toHaveBeenCalled();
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
