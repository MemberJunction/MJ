import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    BaseEntity,
    EntityFieldTSType,
    EntityInfo,
    EntityPermissionType,
    IMetadataProvider,
    IRunViewProvider,
    RunViewParams,
    RunViewResult,
    UserInfo,
    WellKnownUserSource,
} from '@memberjunction/core';
import {
    ArtifactPermissionEngine,
    ConversationEngine,
    MJConversationEntity,
    ResourcePermissionEngine,
} from '@memberjunction/core-entities';
import { MJConversationEntityServer } from '../custom/MJConversationEntityServer.server';

const AUTHOR_ID = '11111111-1111-4111-8111-111111111111';
const EDITOR_ID = '22222222-2222-4222-8222-222222222222';
const VIEWER_ID = '33333333-3333-4333-8333-333333333333';
const SYSTEM_ID = '00000000-0000-4000-8000-000000000001';

const ENT_ARTIFACTS_ID = 'aaaaaaaa-0000-4000-8000-000000000001';
const ENT_CONV_ARTIFACTS_ID = 'aaaaaaaa-0000-4000-8000-000000000002';
const ENT_CONTACTS_ID = 'aaaaaaaa-0000-4000-8000-000000000003';

interface ConversationState {
    ID: string;
    UserID: string | null;
    Name: string;
    AnchorType: MJConversationEntity['AnchorType'];
    LinkedEntityID: string | null;
    LinkedRecordID: string | null;
    AnchorKey: string | null;
    AnchorMetadata: string | null;
    IsResolved: boolean;
    ResolvedByUserID: string | null;
    ResolvedAt: Date | null;
    TypeID: string | null;
    AdditionalData: string | null;
    ParentID: string | null;
    ProjectID: string | null;
    ExternalID: string | null;
}

type FieldValue = string | number | boolean | Date | null | undefined;

interface FieldStub {
    Name: string;
    Dirty: boolean;
    OldValue: FieldValue;
    Value: FieldValue;
    EntityFieldInfo: {
        TSType: EntityFieldTSType;
        DisplayNameOrName: string;
    };
    Validate: () => { Success: boolean; Errors: never[] };
}

function makeUser(id: string, name: string): UserInfo {
    const u = new UserInfo();
    u.ID = id;
    u.Name = name;
    u.Email = `${name.toLowerCase()}@example.com`;
    u.IsActive = true;
    return u;
}

function makeLinkedEntity(id: string, name: string, canUpdate: boolean, canRead = true): EntityInfo {
    const pk = { Name: 'ID', IsPrimaryKey: true, HasFieldPermissions: false };
    return {
        ID: id,
        Name: name,
        DisplayNameOrName: name,
        PrimaryKeys: [pk],
        FirstPrimaryKey: pk,
        Fields: [pk],
        FieldLevelSecurityApplies: false,
        AllowRecordComments: true,
        CanUserComment: () => true,
        GetUserPermisions: vi.fn().mockReturnValue({ CanRead: canRead, CanUpdate: canUpdate }),
        GetDeniedReadFields: vi.fn().mockReturnValue(new Set<string>()),
    } as unknown as EntityInfo;
}

function makeProvider(
    entities: EntityInfo[],
    runViewImpl?: (params: RunViewParams, contextUser?: UserInfo) => Promise<RunViewResult>
): IMetadataProvider & IRunViewProvider {
    return {
        ProviderType: 'Database',
        Entities: entities,
        EntityByID: (id: string) => entities.find((e) => e.ID === id),
        EntityByName: (name: string) => entities.find((e) => e.Name.toLowerCase() === name.toLowerCase()),
        RunView:
            runViewImpl ??
            (async () => ({
                Success: true,
                Results: [{ ID: 'target-1' }],
                RowCount: 1,
                TotalRowCount: 1,
                ErrorMessage: '',
                ExecutionTime: 1,
                UserViewRunID: '',
            })),
        RunViews: async () => [],
    } as unknown as IMetadataProvider & IRunViewProvider;
}

function makeConversationStub(
    provider: IMetadataProvider & IRunViewProvider,
    actor: UserInfo,
    initial: Partial<ConversationState>,
    dirtyFields: Array<{ name: keyof ConversationState; oldValue: FieldValue; value: FieldValue }>
): MJConversationEntityServer {
    const entity = Object.create(MJConversationEntityServer.prototype) as MJConversationEntityServer;
    const state: ConversationState = {
        ID: initial.ID ?? 'conv-anchored-1',
        UserID: initial.UserID ?? AUTHOR_ID,
        Name: initial.Name ?? 'Anchored Thread',
        AnchorType: initial.AnchorType ?? 'DocBlock',
        LinkedEntityID: initial.LinkedEntityID ?? ENT_ARTIFACTS_ID,
        LinkedRecordID: initial.LinkedRecordID ?? 'target-1',
        AnchorKey: initial.AnchorKey ?? 'block-1',
        AnchorMetadata: initial.AnchorMetadata ?? null,
        IsResolved: initial.IsResolved ?? false,
        ResolvedByUserID: initial.ResolvedByUserID ?? null,
        ResolvedAt: initial.ResolvedAt ?? null,
        TypeID: initial.TypeID ?? 'comment-type-id',
        AdditionalData: initial.AdditionalData ?? null,
        ParentID: initial.ParentID ?? null,
        ProjectID: initial.ProjectID ?? null,
        ExternalID: initial.ExternalID ?? null,
    };

    const dirtyLookup = new Map(dirtyFields.map((d) => [String(d.name), d]));
    const fieldMap = new Map<string, FieldStub>();
    for (const key of Object.keys(state) as Array<keyof ConversationState>) {
        const override = dirtyLookup.get(String(key));
        fieldMap.set(String(key), {
            Name: String(key),
            Dirty: Boolean(override),
            OldValue: override ? override.oldValue : state[key],
            get Value() {
                return override ? override.value : state[key];
            },
            set Value(v: FieldValue) {
                if (override) {
                    override.value = v;
                }
            },
            EntityFieldInfo: {
                TSType: EntityFieldTSType.String,
                DisplayNameOrName: String(key),
            },
            Validate: () => ({ Success: true, Errors: [] }),
        });
        if (override) {
            (state as Record<string, FieldValue>)[String(key)] = override.value;
        }
    }

    const history: Array<{ Success: boolean; Message: string; Type: string }> = [];
    Object.defineProperties(entity, {
        ID: { get: () => state.ID, configurable: true },
        UserID: { get: () => state.UserID, configurable: true },
        Name: { get: () => state.Name, configurable: true },
        AnchorType: { get: () => state.AnchorType, configurable: true },
        LinkedEntityID: { get: () => state.LinkedEntityID, configurable: true },
        LinkedRecordID: { get: () => state.LinkedRecordID, configurable: true },
        AnchorKey: { get: () => state.AnchorKey, configurable: true },
        AnchorMetadata: { get: () => state.AnchorMetadata, set: (v: string | null) => { state.AnchorMetadata = v; }, configurable: true },
        AnchorMetadataObject: {
            get: () => (state.AnchorMetadata ? JSON.parse(state.AnchorMetadata) : null),
            set: (v: object | null) => {
                state.AnchorMetadata = v ? JSON.stringify(v) : null;
            },
            configurable: true,
        },
        IsResolved: { get: () => state.IsResolved, configurable: true },
        ResolvedByUserID: { get: () => state.ResolvedByUserID, configurable: true },
        ResolvedAt: { get: () => state.ResolvedAt, configurable: true },
        TypeID: { get: () => state.TypeID, configurable: true },
        AdditionalData: { get: () => state.AdditionalData, configurable: true },
        ParentID: { get: () => state.ParentID, configurable: true },
        ProjectID: { get: () => state.ProjectID, configurable: true },
        ExternalID: { get: () => state.ExternalID, configurable: true },
        IsSaved: { get: () => true, configurable: true },
        ContextCurrentUser: { get: () => actor, configurable: true },
        ActiveUser: { get: () => actor, configurable: true },
        ProviderToUse: { get: () => provider, configurable: true },
        RunViewProviderToUse: { get: () => provider, configurable: true },
        Fields: { get: () => Array.from(fieldMap.values()), configurable: true },
        LatestResult: { get: () => history[history.length - 1], configurable: true },
        EntityInfo: {
            get: () =>
                new EntityInfo({
                    Name: 'MJ: Conversations',
                    SchemaName: '__mj',
                    BaseTable: 'Conversation',
                    BaseView: 'vwConversations',
                    EntityFields: [{ Name: 'ID', IsPrimaryKey: true, Type: 'uniqueidentifier' }],
                    EntityPermissions: [{ RoleID: 'r1', CanRead: true, CanUpdate: true, Type: EntityPermissionType.Role }],
                }),
            configurable: true,
        },
    });
    entity.GetFieldByName = ((name: string) => fieldMap.get(name)) as MJConversationEntityServer['GetFieldByName'];
    entity.RegisterResultHistoryEntry = ((entry: { Success: boolean; Message: string; Type: string }) => {
        history.push(entry);
    }) as MJConversationEntityServer['RegisterResultHistoryEntry'];
    return entity;
}

describe('MJConversationEntityServer — anchored comment resolve/reopen authorization', () => {
    const editor = makeUser(EDITOR_ID, 'Editor');
    const viewer = makeUser(VIEWER_ID, 'Viewer');

    beforeEach(() => {
        vi.spyOn(WellKnownUserSource.Instance, 'IsSystemUser').mockImplementation(
            (u) => Boolean(u && u.ID === SYSTEM_ID)
        );
        vi.spyOn(ConversationEngine.Instance, 'ResolveConversationTypeID').mockReturnValue('comment-type-id');
        vi.spyOn(ResourcePermissionEngine, 'GetProviderInstance').mockReturnValue({
            Config: vi.fn().mockResolvedValue(undefined),
            Permissions: [],
        } as unknown as ResourcePermissionEngine);
        vi.spyOn(BaseEntity.prototype, 'Save').mockResolvedValue(true);
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('allows an artifact editor (MJ: Artifacts) to resolve and reopen a plain anchored comment', async () => {
        const provider = makeProvider([makeLinkedEntity(ENT_ARTIFACTS_ID, 'MJ: Artifacts', true)]);
        vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolvePermissions').mockResolvedValue({
            ArtifactID: 'target-1',
            CanRead: true,
            CanEdit: true,
            CanDelete: false,
            CanShare: false,
            Source: 'ArtifactPermission',
            Reason: 'Edit grant',
        });

        const entity = makeConversationStub(
            provider,
            editor,
            {
                LinkedEntityID: ENT_ARTIFACTS_ID,
                AnchorType: 'DocBlock',
                AnchorMetadata: JSON.stringify({ anchorDisplayName: 'Intro', status: 'open' }),
            },
            [
                { name: 'IsResolved', oldValue: false, value: true },
                { name: 'ResolvedByUserID', oldValue: null, value: EDITOR_ID },
                { name: 'ResolvedAt', oldValue: null, value: new Date() },
                {
                    name: 'AnchorMetadata',
                    oldValue: JSON.stringify({ anchorDisplayName: 'Intro', status: 'open' }),
                    value: JSON.stringify({ anchorDisplayName: 'Intro', status: 'resolved' }),
                },
            ]
        );

        expect(await entity.Save()).toBe(true);
    });

    it('allows an editor on MJ: Conversation Artifacts to resolve a plain anchored comment', async () => {
        const provider = makeProvider([makeLinkedEntity(ENT_CONV_ARTIFACTS_ID, 'MJ: Conversation Artifacts', true)]);
        vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolvePermissions').mockResolvedValue({
            ArtifactID: 'target-1',
            CanRead: true,
            CanEdit: true,
            CanDelete: false,
            CanShare: false,
            Source: 'ArtifactPermission',
            Reason: 'Edit grant',
        });

        const entity = makeConversationStub(
            provider,
            editor,
            { LinkedEntityID: ENT_CONV_ARTIFACTS_ID, AnchorType: 'DocBlock' },
            [
                { name: 'IsResolved', oldValue: false, value: true },
                { name: 'ResolvedByUserID', oldValue: null, value: EDITOR_ID },
            ]
        );

        expect(await entity.Save()).toBe(true);
    });

    it('rejects a read-only artifact viewer from resolving an anchored comment', async () => {
        const provider = makeProvider([makeLinkedEntity(ENT_ARTIFACTS_ID, 'MJ: Artifacts', false)]);
        vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolvePermissions').mockResolvedValue({
            ArtifactID: 'target-1',
            CanRead: true,
            CanEdit: false,
            CanDelete: false,
            CanShare: false,
            Source: 'ArtifactPermission',
            Reason: 'View only',
        });

        const entity = makeConversationStub(
            provider,
            viewer,
            { LinkedEntityID: ENT_ARTIFACTS_ID, AnchorType: 'DocBlock' },
            [{ name: 'IsResolved', oldValue: false, value: true }]
        );

        expect(await entity.Save()).toBe(false);
        expect(entity.LatestResult?.Message).toContain('do not have permission');
    });

    it('allows a record editor with CanUpdate + RLS access to resolve, and rejects read-only or RLS-denied users', async () => {
        // Editor with CanUpdate + RLS hit
        const editorProvider = makeProvider([makeLinkedEntity(ENT_CONTACTS_ID, 'Contacts', true)]);
        const okEntity = makeConversationStub(
            editorProvider,
            editor,
            { LinkedEntityID: ENT_CONTACTS_ID, AnchorType: 'Field', AnchorKey: 'Email' },
            [
                { name: 'IsResolved', oldValue: false, value: true },
                { name: 'ResolvedByUserID', oldValue: null, value: EDITOR_ID },
            ]
        );
        expect(await okEntity.Save()).toBe(true);

        // Viewer without CanUpdate
        const viewerProvider = makeProvider([makeLinkedEntity(ENT_CONTACTS_ID, 'Contacts', false)]);
        const deniedPermEntity = makeConversationStub(
            viewerProvider,
            viewer,
            { LinkedEntityID: ENT_CONTACTS_ID, AnchorType: 'Field', AnchorKey: 'Email' },
            [{ name: 'IsResolved', oldValue: false, value: true }]
        );
        expect(await deniedPermEntity.Save()).toBe(false);

        // Editor failing RLS (0 rows returned)
        const rlsDeniedProvider = makeProvider(
            [makeLinkedEntity(ENT_CONTACTS_ID, 'Contacts', true)],
            async () => ({
                Success: true,
                Results: [],
                RowCount: 0,
                TotalRowCount: 0,
                ErrorMessage: '',
                ExecutionTime: 1,
                UserViewRunID: '',
            })
        );
        const rlsDeniedEntity = makeConversationStub(
            rlsDeniedProvider,
            editor,
            { LinkedEntityID: ENT_CONTACTS_ID, AnchorType: 'Field', AnchorKey: 'Email' },
            [{ name: 'IsResolved', oldValue: false, value: true }]
        );
        expect(await rlsDeniedEntity.Save()).toBe(false);
    });

    it('rejects non-resolution field edits and AnchorMetadata changes beyond status', async () => {
        const provider = makeProvider([makeLinkedEntity(ENT_ARTIFACTS_ID, 'MJ: Artifacts', true)]);
        vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolvePermissions').mockResolvedValue({
            ArtifactID: 'target-1',
            CanRead: true,
            CanEdit: true,
            CanDelete: false,
            CanShare: false,
            Source: 'ArtifactPermission',
            Reason: 'Edit grant',
        });

        // Editing Name alongside IsResolved
        const nameTamper = makeConversationStub(
            provider,
            editor,
            { LinkedEntityID: ENT_ARTIFACTS_ID, AnchorType: 'DocBlock' },
            [
                { name: 'IsResolved', oldValue: false, value: true },
                { name: 'Name', oldValue: 'Anchored Thread', value: 'Renamed Thread' },
            ]
        );
        expect(await nameTamper.Save()).toBe(false);

        // Modifying AnchorMetadata.anchorDisplayName alongside status
        const metaTamper = makeConversationStub(
            provider,
            editor,
            {
                LinkedEntityID: ENT_ARTIFACTS_ID,
                AnchorType: 'DocBlock',
                AnchorMetadata: JSON.stringify({ anchorDisplayName: 'Original', status: 'open' }),
            },
            [
                {
                    name: 'AnchorMetadata',
                    oldValue: JSON.stringify({ anchorDisplayName: 'Original', status: 'open' }),
                    value: JSON.stringify({ anchorDisplayName: 'Tampered', status: 'resolved' }),
                },
            ]
        );
        expect(await metaTamper.Save()).toBe(false);

        // Removing restrictedFields (monotonic invariant)
        const flsTamper = makeConversationStub(
            provider,
            editor,
            {
                LinkedEntityID: ENT_ARTIFACTS_ID,
                AnchorType: 'DocBlock',
                AnchorMetadata: JSON.stringify({ restrictedFields: ['Salary'], status: 'open' }),
            },
            [
                {
                    name: 'AnchorMetadata',
                    oldValue: JSON.stringify({ restrictedFields: ['Salary'], status: 'open' }),
                    value: JSON.stringify({ restrictedFields: [], status: 'resolved' }),
                },
            ]
        );
        expect(await flsTamper.Save()).toBe(false);
        expect(flsTamper.LatestResult?.Message).toContain('restrictedFields');
    });
});
