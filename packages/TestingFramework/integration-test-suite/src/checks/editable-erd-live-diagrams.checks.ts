import 'reflect-metadata';
/**
 * IT261 exercises Editable Custom ERDs & Live Data-Bound Diagrams end-to-end in memory
 * with fictional ICF fixtures:
 *   - ELD1: Diagram content diffing, frozen DiagramScene live-card redaction, and
 *           fail-closed outer-selector verification (`@memberjunction/artifacts-core`).
 *   - ELD2: DocumentCollaborationResolver.ResolveDiagramLiveBinding &
 *           DocumentCollaborationResolver.ResolveDiagramErdMetadata auth-negative
 *           (unauthenticated + unauthorized artifact + FLS/RLS denial) and happy-path checks.
 */
import type { EntityInfo, IMetadataProvider, UserInfo } from '@memberjunction/core';
import { RunView } from '@memberjunction/core';
import { UUIDsEqual } from '@memberjunction/global';
import { ArtifactPermissionEngine } from '@memberjunction/core-entities';
import {
    ComputeErdLiveDiagramContentChanges,
    FROZEN_DIAGRAM_RESTRICTED_CARD_LABEL,
    ProjectDiagramJsonForFreeze,
    ValidateFrozenDiagramScenePayload,
} from '@memberjunction/artifacts-core';
import { Assert, AssertEqual, IntegrationCheckRegistry, type NamedCheck } from '@memberjunction/testing-integration';

const ICF_PEOPLE_ENTITY_ID = '22222222-2222-4222-8222-222222222222';
const ICF_SECRET_ENTITY_ID = '33333333-3333-4333-8333-333333333333';
const ICF_CLAIRE_RECORD_ID = '44444444-4444-4444-8444-444444444444';
const ICF_NADIA_RECORD_ID = '55555555-5555-4555-8555-555555555555';
const ICF_ARTIFACT_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ICF_VERSION_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

async function checkDiagramDiffAndFrozenSnapshots(): Promise<void> {
    const baseJson = JSON.stringify({
        SchemaVersion: 2,
        ID: 'it261-icf-org-crdt',
        Title: 'ICF Standards Committee (IT261)',
        Pages: [{ ID: 'page_1', Name: 'Org Chart', Order: 0 }],
        Layers: [{ ID: 'layer_1', PageID: 'page_1', Name: 'Main', Order: 0, Visible: true, Locked: false }],
        Groups: [
            {
                ID: 'grp_icf_org',
                Kind: 'group',
                Label: 'ICF Leadership',
                PageID: 'page_1',
                LayerID: 'layer_1',
                Position: { X: 20, Y: 20 },
                Size: { Width: 720, Height: 480 },
                Binding: {
                    Kind: 'DynamicDataGroup',
                    Source: { Kind: 'RunView', EntityName: 'Common: People' },
                    RelationRule: { Kind: 'SelfForeignKey', Field: 'SupervisorID' },
                    LayoutMode: 'org-tree',
                    TemplateSpec: { TitleField: 'DisplayName', SubtitleField: 'Title' },
                    RefreshMode: { Kind: 'on-open' },
                },
            },
        ],
        Nodes: [
            {
                ID: 'node_sponsor',
                Kind: 'card',
                Label: 'Fromagerie Saint-Clair Confidential',
                PageID: 'page_1',
                LayerID: 'layer_1',
                Position: { X: 780, Y: 80 },
                Size: { Width: 252, Height: 140 },
                Ports: [],
                Card: {
                    Kind: 'LiveEntityRecord',
                    EntityName: 'Common: Organizations',
                    RecordID: ICF_CLAIRE_RECORD_ID,
                    TemplateSpec: { TitleField: 'Name' },
                    RefreshMode: { Kind: 'on-open' },
                },
            },
        ],
        Edges: [],
    });

    const editedJson = JSON.stringify({
        ...JSON.parse(baseJson),
        Nodes: [
            {
                ...JSON.parse(baseJson).Nodes[0],
                Position: { X: 820, Y: 100 },
            },
        ],
    });
    const changes = ComputeErdLiveDiagramContentChanges(baseJson, editedJson);
    AssertEqual(changes.ChangedNodeIDs.length, 1, 'ComputeDiagramContentChanges must detect moved node');

    // Frozen DiagramScene projection strips live bindings, masks live cards, and validates outer selectors fail-closed
    const frozen = ProjectDiagramJsonForFreeze(baseJson, {
        SourceType: 'Diagram',
        SourceArtifactID: ICF_ARTIFACT_ID,
        SourceVersionID: ICF_VERSION_ID,
        PageID: 'page_1',
    });
    const serializedFrozen = JSON.stringify(frozen);
    Assert(
        !serializedFrozen.includes('Fromagerie Saint-Clair Confidential'),
        'Frozen diagram scene must redact live record labels',
    );
    Assert(
        serializedFrozen.includes(FROZEN_DIAGRAM_RESTRICTED_CARD_LABEL),
        'Frozen diagram scene must substitute canonical restricted card placeholder',
    );
    Assert(
        ValidateFrozenDiagramScenePayload(serializedFrozen, {
            SourceType: 'Diagram',
            SourceArtifactID: ICF_ARTIFACT_ID,
            SourceVersionID: ICF_VERSION_ID,
            PageID: 'page_1',
        }).Valid,
        'Valid frozen diagram snapshot must pass outer selector verification',
    );
    Assert(
        !ValidateFrozenDiagramScenePayload(serializedFrozen, {
            SourceType: 'Diagram',
            SourceArtifactID: ICF_ARTIFACT_ID,
            SourceVersionID: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
            PageID: 'page_1',
        }).Valid,
        'Tampered SourceVersionID on frozen diagram snapshot must fail closed',
    );
}

async function checkDiagramGraphQLResolvers(): Promise<void> {
    // Load @memberjunction/server lazily inside ELD2 so importing this module in DB-free unit tests
    // never triggers server config validation at module load time.
    const envKeys = ['DB_DATABASE', 'DB_USERNAME', 'DB_PASSWORD'] as const;
    const savedEnv = new Map<string, string | undefined>();
    for (const k of envKeys) {
        if (!process.env[k]) {
            savedEnv.set(k, process.env[k]);
            process.env[k] = 'it261-placeholder';
        }
    }
    let DocumentCollaborationResolverCtor: (typeof import('@memberjunction/server'))['DocumentCollaborationResolver'];
    try {
        const mod = await import('@memberjunction/server');
        DocumentCollaborationResolverCtor = mod.DocumentCollaborationResolver;
    } finally {
        for (const [k, prev] of savedEnv.entries()) {
            if (prev === undefined) {
                delete process.env[k];
            } else {
                process.env[k] = prev;
            }
        }
    }
    const resolver = new DocumentCollaborationResolverCtor();
    const restrictedUser = { ID: 'u-restricted-it261', Name: 'ICF Restricted Viewer', Email: 'viewer@morecheese.example' } as UserInfo;
    const ownerUser = { ID: 'u-owner-it261', Name: 'ICF Owner', Email: 'm.ashdown@morecheese.example' } as UserInfo;

    const peopleFields = [
        { ID: 'f-id', Name: 'ID', Type: 'uniqueidentifier', Length: 16, Sequence: 1, IsPrimaryKey: true, AllowsNull: false, IsUnique: true, RelatedEntityID: null },
        { ID: 'f-name', Name: 'DisplayName', Type: 'nvarchar', Length: 150, Sequence: 2, IsPrimaryKey: false, AllowsNull: false, IsUnique: false, RelatedEntityID: null },
        { ID: 'f-phone', Name: 'Phone', Type: 'nvarchar', Length: 40, Sequence: 3, IsPrimaryKey: false, AllowsNull: true, IsUnique: false, RelatedEntityID: null },
        { ID: 'f-sup', Name: 'SupervisorID', Type: 'uniqueidentifier', Length: 16, Sequence: 4, IsPrimaryKey: false, AllowsNull: true, IsUnique: false, RelatedEntityID: ICF_PEOPLE_ENTITY_ID },
    ];
    const peopleEntity = {
        ID: ICF_PEOPLE_ENTITY_ID,
        Name: 'Common: People',
        SchemaName: '__mj_BizAppsCommon',
        FieldLevelSecurityApplies: true,
        EffectiveReadFieldSecurityApplies: true,
        Fields: peopleFields,
        PrimaryKeys: [peopleFields[0]],
        FirstPrimaryKey: peopleFields[0],
        GetUserPermisions: () => ({ CanRead: true }),
        GetDeniedReadFields: (u: UserInfo) => (UUIDsEqual(u.ID, restrictedUser.ID) ? new Set(['phone']) : new Set<string>()),
        GetEffectiveDeniedReadFields: (u: UserInfo) => (UUIDsEqual(u.ID, restrictedUser.ID) ? new Set(['phone']) : new Set<string>()),
    } as unknown as EntityInfo;

    const secretEntity = {
        ID: ICF_SECRET_ENTITY_ID,
        Name: 'Finance: Executive Payroll',
        SchemaName: 'finance',
        Fields: [{ ID: 's-id', Name: 'ID', Type: 'uniqueidentifier', Length: 16, Sequence: 1, IsPrimaryKey: true, AllowsNull: false, IsUnique: true, RelatedEntityID: null }],
        PrimaryKeys: [{ ID: 's-id', Name: 'ID', IsPrimaryKey: true }],
        FirstPrimaryKey: { ID: 's-id', Name: 'ID', IsPrimaryKey: true },
        GetUserPermisions: (u: UserInfo) => ({ CanRead: UUIDsEqual(u.ID, ownerUser.ID) }),
        FieldLevelSecurityApplies: true,
        EffectiveReadFieldSecurityApplies: true,
        GetDeniedReadFields: () => new Set<string>(),
        GetEffectiveDeniedReadFields: () => new Set<string>(),
    } as unknown as EntityInfo;

    const mockProvider = {
        Entities: [peopleEntity, secretEntity],
        EntityByName: (name: string) => [peopleEntity, secretEntity].find((e) => e.Name === name),
        ProjectEntityValueRowsForUser: (entity: EntityInfo, rows: Record<string, unknown>[], user: UserInfo) => {
            const denied = (entity as unknown as { GetDeniedReadFields: (u: UserInfo) => Set<string> }).GetDeniedReadFields(user);
            return rows.map((row) => {
                const out: Record<string, unknown> = {};
                for (const [k, v] of Object.entries(row)) {
                    if (!denied.has(k.toLowerCase())) out[k] = v;
                }
                return out;
            });
        },
        RunView: async () => ({
            Success: true,
            Results: [
                { ID: ICF_CLAIRE_RECORD_ID, DisplayName: 'Claire Dubois', Phone: '555-0100', SupervisorID: null },
                { ID: ICF_NADIA_RECORD_ID, DisplayName: 'Nadia Benali', Phone: '555-0199', SupervisorID: ICF_CLAIRE_RECORD_ID },
            ],
            RowCount: 2,
            TotalRowCount: 2,
            ExecutionTime: 1,
            ErrorMessage: '',
        }),
    } as unknown as IMetadataProvider;

    const liveBindingJson = JSON.stringify({
        Kind: 'DynamicDataGroup',
        Source: { Kind: 'RunView', EntityName: 'Common: People' },
        RelationRule: { Kind: 'SelfForeignKey', Field: 'SupervisorID' },
        LayoutMode: 'org-tree',
        TemplateSpec: { TitleField: 'DisplayName', KpiFields: ['Phone'] },
        RefreshMode: { Kind: 'on-open' },
    });

    const origResolvePerms = ArtifactPermissionEngine.Instance.ResolvePermissions;
    const origRunViewFrom = RunView.FromMetadataProvider;
    (RunView as unknown as { FromMetadataProvider: (p: IMetadataProvider) => { RunView: () => Promise<unknown> } }).FromMetadataProvider = () => ({
        RunView: () => (mockProvider as unknown as { RunView: () => Promise<unknown> }).RunView(),
    });
    const origResolveProvider = (resolver as unknown as { resolveProvider: (ctx: unknown) => IMetadataProvider }).resolveProvider;
    (resolver as unknown as { resolveProvider: (ctx: unknown) => IMetadataProvider }).resolveProvider = () => mockProvider;

    try {
        // 1. Auth-negative: unauthenticated requests fail closed on BOTH resolvers
        const unauthLive = await resolver.ResolveDiagramLiveBinding(liveBindingJson, ICF_ARTIFACT_ID, { userPayload: undefined } as never);
        Assert(!unauthLive.Success, 'ResolveDiagramLiveBinding must reject unauthenticated callers');

        const unauthErd = await resolver.ResolveDiagramErdMetadata(undefined, { userPayload: undefined } as never);
        Assert(!unauthErd.Success, 'ResolveDiagramErdMetadata must reject unauthenticated callers');

        // 2. Auth-negative: unauthorized artifact viewer fails closed on ResolveDiagramLiveBinding
        ArtifactPermissionEngine.Instance.ResolvePermissions = async () => ({
            CanRead: false,
            CanEdit: false,
            CanShare: false,
            CanDelete: false,
        }) as Awaited<ReturnType<typeof ArtifactPermissionEngine.Instance.ResolvePermissions>>;
        const deniedArtRes = await resolver.ResolveDiagramLiveBinding(liveBindingJson, ICF_ARTIFACT_ID, {
            userPayload: { userRecord: restrictedUser },
        } as never);
        Assert(!deniedArtRes.Success && deniedArtRes.Status === 'restricted', 'ResolveDiagramLiveBinding must refuse viewers without artifact CanRead');

        // 3. Happy-path + FLS masking: authorized restricted viewer resolves live org hierarchy with Phone masked server-side
        ArtifactPermissionEngine.Instance.ResolvePermissions = async () => ({
            CanRead: true,
            CanEdit: false,
            CanShare: false,
            CanDelete: false,
        }) as Awaited<ReturnType<typeof ArtifactPermissionEngine.Instance.ResolvePermissions>>;
        const happyLive = await resolver.ResolveDiagramLiveBinding(liveBindingJson, ICF_ARTIFACT_ID, {
            userPayload: { userRecord: restrictedUser },
        } as never);
        Assert(happyLive.Success && happyLive.Status === 'ok', `ResolveDiagramLiveBinding happy path failed: ${happyLive.ErrorMessage ?? ''}`);
        Assert(Boolean(happyLive.FrameJson), 'ResolveDiagramLiveBinding must emit FrameJson');
        Assert(!happyLive.FrameJson!.includes('555-0100'), 'FLS-denied Phone value must never appear in FrameJson');
        Assert(happyLive.FrameJson!.includes('"FlsGuardActive":true'), 'FlsGuardActive must be true when Phone is masked');

        // 4. Happy-path + FLS/Entity scrubbing: ResolveDiagramErdMetadata strips denied entity & Phone column for restricted viewer
        const happyErd = await resolver.ResolveDiagramErdMetadata(undefined, {
            userPayload: { userRecord: restrictedUser },
        } as never);
        Assert(happyErd.Success && Boolean(happyErd.SnapshotJson), 'ResolveDiagramErdMetadata happy path must succeed');
        Assert(!happyErd.SnapshotJson!.includes('Executive Payroll'), 'Inaccessible entity must be omitted from ERD metadata snapshot');
        Assert(!happyErd.SnapshotJson!.includes('"Name":"Phone"'), 'FLS-denied column must be omitted from ERD metadata snapshot');
        Assert(happyErd.SnapshotJson!.includes('Common: People'), 'Authorized entity must be present in ERD metadata snapshot');
    } finally {
        ArtifactPermissionEngine.Instance.ResolvePermissions = origResolvePerms;
        (RunView as unknown as { FromMetadataProvider: typeof origRunViewFrom }).FromMetadataProvider = origRunViewFrom;
        (resolver as unknown as { resolveProvider: typeof origResolveProvider }).resolveProvider = origResolveProvider;
    }
}

export const EditableErdLiveDiagramsChecks: NamedCheck[] = [
    {
        Id: 'editable-erd-live-diagrams.ELD1',
        Name: 'Diagram diffing, frozen DiagramScene live-card redaction, and fail-closed outer-selector verification',
        Fn: checkDiagramDiffAndFrozenSnapshots,
    },
    {
        Id: 'editable-erd-live-diagrams.ELD2',
        Name: 'DocumentCollaborationResolver ResolveDiagramLiveBinding & ResolveDiagramErdMetadata auth-negative and FLS/RLS happy-path checks',
        Fn: checkDiagramGraphQLResolvers,
    },
];

for (const check of EditableErdLiveDiagramsChecks) {
    IntegrationCheckRegistry.Instance.Register(check);
}
