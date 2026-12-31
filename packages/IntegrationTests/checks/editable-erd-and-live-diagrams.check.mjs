import assert from 'node:assert/strict';
import * as Y from '../../UI/artifacts-core/node_modules/yjs/dist/yjs.mjs';
import {
    ApplyErdSchemaRefreshToDocument,
    BuildBindingKey,
    BuildErdDiagramDocumentFromCapture,
    BuildUserDecorationOverlay,
    ComputeErdBaselineHash,
    ComputeErdFieldSignatureHash,
    ComputeIncrementalErdLayout,
    CreateBoundRecordHandleId,
    DIAGRAM_SCHEMA_VERSION,
    DiffErdSchemaDrift,
    ReconcileLiveDataBinding,
} from '../../UI/diagram-core/dist/index.js';
import {
    PopulateErdLiveDiagramCrdt,
    ProjectDiagramJsonForFreeze,
    ValidateErdLiveDiagramCrdt,
    ValidateFrozenDiagramScenePayload,
} from '../../UI/artifacts-core/dist/index.js';
import { DiagramLiveDataService } from '../../MJServer/dist/services/DiagramLiveDataService.js';

/**
 * Deterministic end-to-end integration verification for:
 *  - Feature A: Editable Custom ERD capture, incremental placement (0px existing drift),
 *               schema drift diffing, and explicit undoable refresh.
 *  - Feature B: Live Data-Bound Org Chart (`People.SupervisorID`), strict RLS + FLS
 *               negative security checks, Layer 2 durable decorations surviving reorg,
 *               Yjs CRDT live-row smuggling rejection, and frozen snapshot redaction.
 */
export async function runEditableErdAndLiveDiagramsCheck(platform = 'sqlserver') {
    let assertionsPassed = 0;

    // -------------------------------------------------------------------------
    // 1. Feature A: Capture -> Incremental Add (0px drift) -> Drift -> Refresh
    // -------------------------------------------------------------------------
    const memberId = '11111111-1111-1111-1111-111111111111';
    const orderId = '22222222-2222-2222-2222-222222222222';
    const eventId = '33333333-3333-3333-3333-333333333333';

    const memberFieldsV1 = [
        { FieldID: 'f-m-id', Name: 'ID', Type: 'uniqueidentifier', Ordinal: 1, Nullable: false, PrimaryKey: true },
        { FieldID: 'f-m-name', Name: 'DisplayName', Type: 'nvarchar(150)', Ordinal: 2, Nullable: false, PrimaryKey: false },
    ];
    const orderFieldsV1 = [
        { FieldID: 'f-o-id', Name: 'ID', Type: 'uniqueidentifier', Ordinal: 1, Nullable: false, PrimaryKey: true },
        { FieldID: 'f-o-mem', Name: 'MemberID', Type: 'uniqueidentifier', Ordinal: 2, Nullable: false, PrimaryKey: false },
    ];
    const eventFieldsV1 = [
        { FieldID: 'f-e-id', Name: 'ID', Type: 'uniqueidentifier', Ordinal: 1, Nullable: false, PrimaryKey: true },
        { FieldID: 'f-e-title', Name: 'EventTitle', Type: 'nvarchar(200)', Ordinal: 2, Nullable: false, PrimaryKey: false },
    ];
    const fkOrderMember = {
        RelationshipID: 'fk-order-member',
        Name: 'MemberID',
        ChildEntityID: orderId,
        ParentEntityID: memberId,
        Pairs: [{ ChildFieldID: 'f-o-mem', ParentFieldID: 'f-m-id' }],
        Optional: false,
        Unique: false,
    };

    const doc = BuildErdDiagramDocumentFromCapture({
        Title: `ICF Core Domain ERD (${platform})`,
        CapturedAt: '2026-12-29T00:00:00Z',
        SourceOrigin: 'entity-admin',
        Nodes: [
            { EntityID: memberId, EntityName: 'ICF: Members', SchemaName: 'morecheese_members', Fields: memberFieldsV1 },
            { EntityID: orderId, EntityName: 'ICF: Orders', SchemaName: 'morecheese_members', Fields: orderFieldsV1 },
        ],
        ForeignKeys: [fkOrderMember],
    });
    assert.equal(doc.SchemaVersion, DIAGRAM_SCHEMA_VERSION);
    assert.equal(doc.Preset, 'erd');
    assert.equal(doc.Nodes.length, 2);
    assert.equal(doc.Edges.length, 1);
    assertionsPassed += 4;

    const existingCoords = new Map(doc.Nodes.map((n) => [n.ID, { ...n.Position }]));
    const pageId = doc.Pages[0].ID;
    const layerId = doc.Layers[0].ID;

    const addResult = ComputeIncrementalErdLayout(
        doc,
        { PageID: pageId, LayerID: layerId },
        [
            {
                Binding: {
                    EntityID: eventId,
                    EntityName: 'ICF: Events',
                    SchemaName: 'morecheese_events',
                    CapturedAt: '2026-12-29T00:01:00Z',
                    FieldSignatureHash: ComputeErdFieldSignatureHash(eventFieldsV1),
                    FieldSelection: 'all',
                    VisibleFieldNames: eventFieldsV1.map((f) => f.Name),
                    FieldOverrides: {},
                    Fields: eventFieldsV1,
                },
                Size: { Width: 260, Height: 180 },
            },
        ],
        [fkOrderMember],
        24,
        12,
    );
    assert.equal(addResult.Kind, 'placed');
    assert.equal(addResult.Cards.length, 1);
    // Verify existing cards did NOT move by a single pixel
    for (const n of doc.Nodes) {
        const before = existingCoords.get(n.ID);
        assert.deepEqual(n.Position, before);
    }
    assertionsPassed += 3;

    // Schema drift detection + explicit undoable refresh
    const memberFieldsV2 = [
        ...memberFieldsV1,
        { FieldID: 'f-m-tier', Name: 'AffinageTier', Type: 'nvarchar(50)', Ordinal: 3, Nullable: true, PrimaryKey: false },
    ];
    const liveSnapshot = {
        ComparableEntityIDs: [memberId, orderId],
        Entities: [
            {
                EntityID: memberId,
                EntityName: 'ICF: Members',
                SchemaName: 'morecheese_members',
                CapturedAt: '2026-12-29T02:00:00Z',
                FieldSignatureHash: ComputeErdFieldSignatureHash(memberFieldsV2),
                Fields: memberFieldsV2,
            },
            {
                EntityID: orderId,
                EntityName: 'ICF: Orders',
                SchemaName: 'morecheese_members',
                CapturedAt: '2026-12-29T02:00:00Z',
                FieldSignatureHash: ComputeErdFieldSignatureHash(orderFieldsV1),
                Fields: orderFieldsV1,
            },
        ],
        ForeignKeys: [fkOrderMember],
    };

    const drifts = DiffErdSchemaDrift(doc, liveSnapshot);
    assert.equal(drifts.length, 1);
    assert.equal(drifts[0].Columns.length, 1);
    assert.equal(drifts[0].Columns[0].Delta.Kind, 'added');
    assert.equal(drifts[0].Columns[0].Delta.After.Name, 'AffinageTier');
    assertionsPassed += 4;

    const baselineMemberBinding = doc.Nodes.find((n) => n.ErdBinding?.EntityID === memberId).ErdBinding;
    const expectedBaselineHash = ComputeErdBaselineHash([baselineMemberBinding], [fkOrderMember]);
    const expectedMetadataHash = ComputeErdBaselineHash(
        [{ EntityID: memberId, FieldSignatureHash: ComputeErdFieldSignatureHash(memberFieldsV2) }],
        [fkOrderMember],
    );
    const refreshOutcome = ApplyErdSchemaRefreshToDocument(
        doc,
        {
            Kind: 'ApplyErdSchemaRefresh',
            BaseRevision: 'v1',
            PageID: pageId,
            EntityIDs: [memberId],
            ExpectedBaselineHash: expectedBaselineHash,
            ExpectedMetadataHash: expectedMetadataHash,
        },
        liveSnapshot,
    );
    assert.equal(refreshOutcome.Success, true, refreshOutcome.ErrorMessage || 'refresh failed');
    assert.equal(refreshOutcome.Changed, true);
    const afterDrift = DiffErdSchemaDrift(refreshOutcome.Document, liveSnapshot);
    assert.equal(afterDrift[0].Columns.length, 0);
    assert.equal(afterDrift[0].ForeignKeys.length, 0);
    // Undo (InverseDocument) restores exact drift state
    assert.equal(DiffErdSchemaDrift(refreshOutcome.InverseDocument, liveSnapshot)[0].Columns.length, 1);
    assertionsPassed += 4;

    // -------------------------------------------------------------------------
    // 2. Feature B: Viewer-Scoped FLS/RLS Negative Security + Reorg Durability
    // -------------------------------------------------------------------------
    const ceoId = 'aaaa1111-1111-1111-1111-111111111111';
    const directorId = 'bbbb2222-2222-2222-2222-222222222222';
    const analystId = 'cccc3333-3333-3333-3333-333333333333';

    const restrictedUser = { ID: 'u-restricted-1', Name: 'Guest Reviewer', UserRoles: [] };
    const peopleEntity = {
        ID: 'ent-people-1',
        Name: 'ICF: People',
        SchemaName: 'morecheese_members',
        PrimaryKeys: [{ ID: 'fp-id', Name: 'ID', IsPrimaryKey: true }],
        FirstPrimaryKey: { ID: 'fp-id', Name: 'ID', IsPrimaryKey: true },
        Fields: [
            { ID: 'fp-id', Name: 'ID', Type: 'uniqueidentifier', Sequence: 1, IsPrimaryKey: true, AllowsNull: false },
            { ID: 'fp-name', Name: 'FullName', Type: 'nvarchar', Sequence: 2, IsPrimaryKey: false, AllowsNull: false },
            { ID: 'fp-title', Name: 'Title', Type: 'nvarchar', Sequence: 3, IsPrimaryKey: false, AllowsNull: true },
            { ID: 'fp-sup', Name: 'SupervisorID', Type: 'uniqueidentifier', Sequence: 4, IsPrimaryKey: false, AllowsNull: true },
            { ID: 'fp-comp', Name: 'CompensationBand', Type: 'nvarchar', Sequence: 5, IsPrimaryKey: false, AllowsNull: true },
        ],
        FieldLevelSecurityApplies: true,
        get EffectiveReadFieldSecurityApplies() { return this.FieldLevelSecurityApplies; },
        GetUserPermisions: () => ({ CanRead: true }),
        get GetEffectiveDeniedReadFields() { return this.GetDeniedReadFields; },
        GetDeniedReadFields: (u) => (u?.ID === restrictedUser.ID ? new Set(['CompensationBand']) : new Set()),
    };

    const rawPeopleRows = [
        { ID: ceoId, FullName: 'Henri Laurent', Title: 'Executive Director', SupervisorID: null, CompensationBand: 'EXEC-SECRET-999' },
        { ID: directorId, FullName: 'Nadia Benali', Title: 'Standards Chair', SupervisorID: ceoId, CompensationBand: 'DIR-SECRET-888' },
        { ID: analystId, FullName: 'Tomasz Kowalski', Title: 'Dairy Microbiologist', SupervisorID: directorId, CompensationBand: 'SCI-SECRET-777' },
    ];

    const mockProvider = {
        Entities: [peopleEntity],
        EntityByName: (name) => (name === 'ICF: People' ? peopleEntity : undefined),
        RunView: async () => ({
            Success: true,
            Results: rawPeopleRows,
        }),
    };

    const orgBinding = {
        Kind: 'DynamicDataGroup',
        Source: {
            Kind: 'RunView',
            EntityName: 'ICF: People',
            OrderBy: [{ Field: 'FullName', Direction: 'ASC' }],
        },
        RelationRule: { Kind: 'SelfForeignKey', Field: 'SupervisorID' },
        LayoutMode: 'org-tree',
        TemplateSpec: {
            TitleField: 'FullName',
            SubtitleField: 'Title',
            KpiFields: ['CompensationBand'],
        },
        RefreshMode: { Kind: 'on-open' },
    };

    const svc = new DiagramLiveDataService();
    const resRestricted = await svc.ResolveLiveBinding(mockProvider, restrictedUser, orgBinding, {
        PermissionEpoch: `${platform}-epoch-1`,
    });
    assert.equal(resRestricted.Status, 'ok');
    assert.equal(resRestricted.FlsGuardActive, true);
    assert.equal(resRestricted.Members.length, 3);
    const serializedRes = JSON.stringify(resRestricted);
    assert.equal(serializedRes.includes('EXEC-SECRET-999'), false);
    assert.equal(serializedRes.includes('DIR-SECRET-888'), false);
    assert.equal(serializedRes.includes('SCI-SECRET-777'), false);
    for (const m of resRestricted.Members) {
        assert.deepEqual(m.Cells.Kpi_0, { Kind: 'restricted' });
    }
    assertionsPassed += 7;

    // Anti-oracle filter rejection: filtering on a denied FLS field must fail closed
    const badFilterBinding = {
        ...orgBinding,
        Source: {
            ...orgBinding.Source,
            ExtraFilter: [{ Field: 'CompensationBand', Operator: 'eq', Value: 'EXEC-SECRET-999' }],
        },
    };
    const resAntiOracle = await svc.ResolveLiveBinding(mockProvider, restrictedUser, badFilterBinding, {
        BypassCache: true,
    });
    assert.equal(resAntiOracle.Status, 'restricted');
    assert.equal(resAntiOracle.Members.length, 0);
    assertionsPassed += 2;

    // Durable Layer 2 decorations survive supervisor reorg
    const directorKey = BuildBindingKey('ICF: People', directorId);
    const analystKey = BuildBindingKey('ICF: People', analystId);
    const ownerId = 'grp_icf_org';
    const pinnedPos = { X: 720, Y: 290 };
    const orgDoc = {
        SchemaVersion: DIAGRAM_SCHEMA_VERSION,
        ID: 'diag-icf-org',
        Title: 'ICF Leadership & Standards Committee',
        Direction: 'vertical',
        Pages: [{ ID: 'page_org', Name: 'Org Chart', Order: 0 }],
        Layers: [{ ID: 'layer_org', PageID: 'page_org', Name: 'Main', Order: 0, Visible: true, Locked: false }],
        Groups: [
            {
                ID: ownerId,
                Kind: 'group',
                Label: 'ICF Standards Committee',
                PageID: 'page_org',
                LayerID: 'layer_org',
                Position: { X: 40, Y: 40 },
                Size: { Width: 960, Height: 520 },
                Binding: orgBinding,
            },
        ],
        Nodes: [
            {
                ID: CreateBoundRecordHandleId('page_org', ownerId, directorKey),
                Kind: 'card',
                Label: 'Nadia Benali',
                PageID: 'page_org',
                LayerID: 'layer_org',
                Position: pinnedPos,
                Size: { Width: 220, Height: 114 },
                Ports: [],
                LayoutPin: 'user',
                BoundRecordHandle: {
                    PageID: 'page_org',
                    OwnerID: ownerId,
                    BindingKey: directorKey,
                    Badges: ['Standards Chair'],
                },
            },
            {
                ID: CreateBoundRecordHandleId('page_org', ownerId, analystKey),
                Kind: 'card',
                Label: 'Tomasz Kowalski',
                PageID: 'page_org',
                LayerID: 'layer_org',
                Position: { X: 720, Y: 460 },
                Size: { Width: 220, Height: 114 },
                Ports: [],
                LayoutPin: 'auto',
                BoundRecordHandle: {
                    PageID: 'page_org',
                    OwnerID: ownerId,
                    BindingKey: analystKey,
                },
            },
        ],
        Edges: [
            {
                ID: 'manual_jury_advisor',
                SourceNodeID: CreateBoundRecordHandleId('page_org', ownerId, directorKey),
                TargetNodeID: CreateBoundRecordHandleId('page_org', ownerId, analystKey),
                Label: 'Jury Rubric Advisor',
                LineStyle: 'dotted',
                Origin: 'user',
                PageID: 'page_org',
                LayerID: 'layer_org',
            },
        ],
        Annotations: [
            {
                ID: 'note_committee',
                Kind: 'sticky',
                Text: 'Raw-milk affinage standards review Q1',
                PageID: 'page_org',
                LayerID: 'layer_org',
                Position: { X: 780, Y: 120 },
                Size: { Width: 220, Height: 90 },
            },
        ],
    };

    const overlay = BuildUserDecorationOverlay(orgDoc, 'page_org', ownerId);
    const frame1 = ReconcileLiveDataBinding(
        orgDoc,
        orgBinding,
        { Members: [], Positions: new Map() },
        resRestricted.Members,
        overlay,
    );
    assert.deepEqual(frame1.Frame.Positions.get(directorKey), pinnedPos);
    // Simulate reorg: analyst now reports directly to CEO
    const reorgMembers = resRestricted.Members.map((m) =>
        m.Key === analystKey ? { ...m, ParentKey: BuildBindingKey('ICF: People', ceoId) } : m,
    );
    const frame2 = ReconcileLiveDataBinding(orgDoc, orgBinding, frame1.Frame, reorgMembers, overlay);
    // Pinned director stayed put at exact user coordinates & manual dotted-line edge preserved
    assert.deepEqual(frame2.Frame.Positions.get(directorKey), pinnedPos);
    assert.equal(overlay.ManualEdgeIDs.includes('manual_jury_advisor'), true);
    assertionsPassed += 3;

    // -------------------------------------------------------------------------
    // 3. Yjs CRDT Smuggling Guard + Frozen Snapshot Projection
    // -------------------------------------------------------------------------
    const ydoc = new Y.Doc();
    const populated = PopulateErdLiveDiagramCrdt(ydoc, JSON.stringify(orgDoc)); assert.equal(populated, true);
    const crdtCheck = ValidateErdLiveDiagramCrdt(ydoc); assert.equal(crdtCheck.Valid, true, JSON.stringify(crdtCheck.Errors));
    // Attempt to smuggle live rows into CRDT map -> must be rejected
    const smuggled = { ...orgDoc, LiveRecords: [{ Secret: 'EXEC-SECRET-999' }] };
    assert.equal(PopulateErdLiveDiagramCrdt(new Y.Doc(), JSON.stringify(smuggled)), false);
    ydoc.getMap('nodes').set('smuggle', JSON.stringify({ ID: 'smuggle', Kind: 'card', Label: 'Smuggle', PageID: 'page_org', LayerID: 'layer_org', Position: { X: 0, Y: 0 }, Size: { Width: 100, Height: 60 }, Ports: [], Data: { LiveRecords: [{ Secret: 'EXEC-SECRET-999' }] } }));
    assert.equal(ValidateErdLiveDiagramCrdt(ydoc).Valid, false);
    assertionsPassed += 2;

    const freezeIdentity = {
        SourceType: 'Diagram',
        SourceArtifactID: 'art-icf-org-1',
        SourceVersionID: 'ver-icf-org-1',
        PageID: 'page_org',
    };
    const frozenPayload = ProjectDiagramJsonForFreeze(JSON.stringify(orgDoc), freezeIdentity);
    const frozenJson = JSON.stringify(frozenPayload);
    assert.equal(ValidateFrozenDiagramScenePayload(frozenJson, freezeIdentity).Valid, true);
    // Cross-page substitution must fail validation
    assert.equal(ValidateFrozenDiagramScenePayload(frozenJson, { ...freezeIdentity, PageID: 'page_wrong' }).Valid, false);
    assert.equal(frozenJson.includes('EXEC-SECRET-999'), false);
    assert.equal(frozenJson.includes('Raw-milk affinage standards review Q1'), false);
    assertionsPassed += 3;

    return {
        passed: true,
        platform,
        assertionsPassed,
    };
}
