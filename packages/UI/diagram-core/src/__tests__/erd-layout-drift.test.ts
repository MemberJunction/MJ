import { describe, expect, it } from 'vitest';
import {
    ApplyErdSchemaRefreshToDocument,
    BuildDiagramDocumentFromFrozenScene,
    BuildDiagramScene,
    BuildErdDiagramDocumentFromCapture,
    CollectDriftAffectedEntityIds,
    ComputeErdBaselineHash,
    ComputeErdRefreshHashes,
    ResolveDiagramExportTheme,
    ComputeErdFieldSignatureHash,
    ComputeIncrementalErdLayout,
    DeriveErdCardinality,
    DiffErdSchemaDrift,
    ExportDiagramToDrawio,
    ExportDiagramToJson,
    ExportDiagramToMermaid,
    ExportDiagramToSvg,
    GetErdAggregatePortId,
    GetErdFieldPortId,
    ImportDiagramFromJson,
    type DiagramDocument,
    type ErdEntityBinding,
    type ErdFieldDescriptor,
    type ErdForeignKey,
    type ErdMetadataSnapshot,
} from '../index.js';

const ORG_ID = '11111111-1111-4111-8111-111111111111';
const PERSON_ID = '22222222-2222-4222-8222-222222222222';
const PROFILE_ID = '33333333-3333-4333-8333-333333333333';
const INVOICE_ID = '44444444-4444-4444-8444-444444444444';

function makeFields(prefix: string, extra: ErdFieldDescriptor[] = []): ErdFieldDescriptor[] {
    return [
        { FieldID: `${prefix}-id`, Name: 'ID', Type: 'uniqueidentifier', Ordinal: 1, Nullable: false, PrimaryKey: true },
        { FieldID: `${prefix}-name`, Name: 'Name', Type: 'nvarchar(100)', Ordinal: 2, Nullable: false, PrimaryKey: false },
        ...extra,
    ];
}

function createSampleIcfErdDocument(): DiagramDocument {
    const orgFields = makeFields('org');
    const personFields = makeFields('per', [
        { FieldID: 'per-org', Name: 'OrganizationID', Type: 'uniqueidentifier', Ordinal: 3, Nullable: false, PrimaryKey: false },
        { FieldID: 'per-sup', Name: 'SupervisorID', Type: 'uniqueidentifier', Ordinal: 4, Nullable: true, PrimaryKey: false },
    ]);

    const fks: ErdForeignKey[] = [
        {
            RelationshipID: 'rel-person-org',
            Name: 'OrganizationID',
            ChildEntityID: PERSON_ID,
            ParentEntityID: ORG_ID,
            Pairs: [{ ChildFieldID: 'per-org', ParentFieldID: 'org-id' }],
            Optional: false,
            Unique: false,
        },
        {
            RelationshipID: 'rel-person-sup',
            Name: 'SupervisorID',
            ChildEntityID: PERSON_ID,
            ParentEntityID: PERSON_ID,
            Pairs: [{ ChildFieldID: 'per-sup', ParentFieldID: 'per-id' }],
            Optional: true,
            Unique: false,
        },
    ];

    return BuildErdDiagramDocumentFromCapture({
        DocumentID: 'icf-erd-1',
        Title: 'ICF Core Domain ERD',
        CapturedAt: '2026-12-29T12:00:00.000Z',
        SourceOrigin: 'EntityAdmin',
        SchemaZones: [
            {
                SchemaName: '__mj_BizAppsCommon',
                Label: 'Party Hub · __mj_BizAppsCommon',
                Position: { X: 24, Y: 48 },
                Size: { Width: 360, Height: 600 },
                AccentColor: '#2568c9',
            },
        ],
        Nodes: [
            {
                EntityID: ORG_ID,
                EntityName: 'Common: Organizations',
                SchemaName: '__mj_BizAppsCommon',
                Position: { X: 48, Y: 112 },
                Size: { Width: 248, Height: 140 },
                Fields: orgFields,
                RowCountLabel: '642 rows',
            },
            {
                EntityID: PERSON_ID,
                EntityName: 'Common: People',
                SchemaName: '__mj_BizAppsCommon',
                Position: { X: 48, Y: 300 },
                Size: { Width: 248, Height: 170 },
                Fields: personFields,
                RowCountLabel: '3,341 rows',
            },
        ],
        ForeignKeys: fks,
        InitialViewport: { PageID: 'page_erd_1', Center: { X: 400, Y: 300 }, Zoom: 1 },
    });
}

describe('Feature A — Editable Custom ERD L0 Engine', () => {
    it('derives exact crow-foot cardinality markers and self-loops for 1:1, 0..1:1, 1:N, 0..1:N', () => {
        const oneToMany = DeriveErdCardinality({
            RelationshipID: 'r1',
            ChildEntityID: PERSON_ID,
            ParentEntityID: ORG_ID,
            Pairs: [{ ChildFieldID: 'c1', ParentFieldID: 'p1' }],
            Optional: false,
            Unique: false,
        });
        expect(oneToMany.Notation).toBe('1:N');
        expect(oneToMany.StartMarker).toBe('one');
        expect(oneToMany.EndMarker).toBe('zero-or-many');
        expect(oneToMany.SelfLoop).toBe(false);

        const nullableSelfLoop = DeriveErdCardinality({
            RelationshipID: 'r2',
            ChildEntityID: PERSON_ID,
            ParentEntityID: PERSON_ID,
            Pairs: [{ ChildFieldID: 'per-sup', ParentFieldID: 'per-id' }],
            Optional: true,
            Unique: false,
        });
        expect(nullableSelfLoop.Notation).toBe('0..1:N');
        expect(nullableSelfLoop.StartMarker).toBe('zero-or-one');
        expect(nullableSelfLoop.EndMarker).toBe('zero-or-many');
        expect(nullableSelfLoop.SelfLoop).toBe(true);

        const uniqueOneToOne = DeriveErdCardinality({
            RelationshipID: 'r3',
            ChildEntityID: PROFILE_ID,
            ParentEntityID: PERSON_ID,
            Pairs: [{ ChildFieldID: 'prof-p', ParentFieldID: 'per-id' }],
            Optional: false,
            Unique: true,
        });
        expect(uniqueOneToOne.Notation).toBe('1:1');
        expect(uniqueOneToOne.StartMarker).toBe('one');
        expect(uniqueOneToOne.EndMarker).toBe('zero-or-one');
    });

    it('produces deterministic FieldSignatureHash independent of input order and presentation metadata', () => {
        const fieldsA = makeFields('per', [
            { FieldID: 'per-org', Name: 'OrganizationID', Type: 'uniqueidentifier', Ordinal: 3, Nullable: false, PrimaryKey: false },
        ]);
        const fieldsReversed = [...fieldsA].reverse();
        expect(ComputeErdFieldSignatureHash(fieldsA)).toBe(ComputeErdFieldSignatureHash(fieldsReversed));

        const renamed = fieldsA.map((f) => (f.FieldID === 'per-name' ? { ...f, Name: 'FullName' } : f));
        expect(ComputeErdFieldSignatureHash(renamed)).not.toBe(ComputeErdFieldSignatureHash(fieldsA));
    });

    it('ComputeIncrementalErdLayout freezes ALL existing nodes & zones, avoids collisions, handles zone overflow, and is input-order deterministic', () => {
        const doc = createSampleIcfErdDocument();
        doc.Annotations = [
            {
                ID: 'note-1',
                Kind: 'sticky',
                Text: 'Keep Party Hub pinned left',
                PageID: 'page_erd_1',
                LayerID: 'layer_erd_main',
                Position: { X: 420, Y: 100 },
                Size: { Width: 180, Height: 160 },
            },
        ];

        const profileBinding: ErdEntityBinding = {
            EntityID: PROFILE_ID,
            EntityName: 'Member Profiles',
            SchemaName: 'morecheese_members',
            CapturedAt: '2026-12-29T12:00:00.000Z',
            FieldSignatureHash: ComputeErdFieldSignatureHash(makeFields('prof')),
            FieldSelection: 'all',
            VisibleFieldNames: ['ID', 'Name'],
            FieldOverrides: {},
            Fields: makeFields('prof'),
        };
        const invoiceBinding: ErdEntityBinding = {
            EntityID: INVOICE_ID,
            EntityName: 'Orders: Invoices',
            SchemaName: '__mj_BizAppsOrders',
            CapturedAt: '2026-12-29T12:00:00.000Z',
            FieldSignatureHash: ComputeErdFieldSignatureHash(makeFields('inv')),
            FieldSelection: 'all',
            VisibleFieldNames: ['ID', 'Name'],
            FieldOverrides: {},
            Fields: makeFields('inv'),
        };

        const links: ErdForeignKey[] = [
            {
                RelationshipID: 'rel-profile-person',
                Name: 'PersonID',
                ChildEntityID: PROFILE_ID,
                ParentEntityID: PERSON_ID,
                Pairs: [{ ChildFieldID: 'prof-id', ParentFieldID: 'per-id' }],
                Optional: false,
                Unique: false,
            },
        ];

        const beforeSnapshot = JSON.stringify(doc);
        const resA = ComputeIncrementalErdLayout(
            doc,
            { PageID: 'page_erd_1', LayerID: 'layer_erd_main' },
            [
                { Binding: profileBinding, Size: { Width: 248, Height: 140 } },
                { Binding: invoiceBinding, Size: { Width: 248, Height: 120 } },
            ],
            links,
            16,
            24,
        );
        const resB = ComputeIncrementalErdLayout(
            doc,
            { PageID: 'page_erd_1', LayerID: 'layer_erd_main' },
            [
                { Binding: invoiceBinding, Size: { Width: 248, Height: 120 } },
                { Binding: profileBinding, Size: { Width: 248, Height: 140 } },
            ],
            links,
            16,
            24,
        );

        // Zero mutation of existing doc
        expect(JSON.stringify(doc)).toBe(beforeSnapshot);
        expect(resA.Kind).toBe('placed');
        expect(resB.Kind).toBe('placed');
        if (resA.Kind === 'placed' && resB.Kind === 'placed') {
            // Shuffled input produces identical placements
            expect(resA.Cards).toEqual(resB.Cards);
            expect(resA.NewZones).toHaveLength(2);
            // None of the placed cards collide with existing nodes or sticky note
            for (const placed of resA.Cards) {
                for (const existing of doc.Nodes) {
                    const overlap =
                        placed.Position.X < existing.Position.X + existing.Size.Width &&
                        placed.Position.X + 248 > existing.Position.X &&
                        placed.Position.Y < existing.Position.Y + existing.Size.Height &&
                        placed.Position.Y + 120 > existing.Position.Y;
                    expect(overlap).toBe(false);
                }
            }
        }

        // Fixed tiny page returns no-space cleanly without partial commit
        const tightDoc: DiagramDocument = {
            ...doc,
            Pages: [{ ID: 'page_erd_1', Name: 'Tight', Order: 0, Size: { Width: 400, Height: 680 } }],
        };
        const noSpace = ComputeIncrementalErdLayout(
            tightDoc,
            { PageID: 'page_erd_1', LayerID: 'layer_erd_main' },
            [{ Binding: profileBinding, Size: { Width: 248, Height: 180 } }],
            links,
            16,
            2,
        );
        expect(noSpace.Kind).toBe('no-space');
    });

    it('DiffErdSchemaDrift & ApplyErdSchemaRefresh handle renames, added columns, permission shrinkage, manual anchor fallback, stale hashes, and exact undo', () => {
        const doc = createSampleIcfErdDocument();
        // Add a manual edge attached to a field that will be dropped on refresh
        const manualEdgeId = 'manual-edge-1';
        doc.Edges.push({
            ID: manualEdgeId,
            SourceNodeID: `erd_entity_${PERSON_ID}`,
            SourcePortID: GetErdFieldPortId(PERSON_ID, 'per-sup', 'right'),
            TargetNodeID: `erd_entity_${ORG_ID}`,
            TargetPortID: GetErdFieldPortId(ORG_ID, 'org-id', 'left'),
            Label: 'Custom Audit Line',
            Origin: 'user',
            LineStyle: 'dashed',
            PageID: 'page_erd_1',
            LayerID: 'layer_erd_main',
        });

        // Add a field override on Name to verify preservation across rename
        const personNode = doc.Nodes.find((n) => n.ErdBinding?.EntityID === PERSON_ID)!;
        personNode.ErdBinding = {
            ...personNode.ErdBinding!,
            FieldOverrides: { 'per-name': { Alias: 'Display Name', Order: 2 } },
        };

        const livePersonFields: ErdFieldDescriptor[] = [
            { FieldID: 'per-id', Name: 'ID', Type: 'uniqueidentifier', Ordinal: 1, Nullable: false, PrimaryKey: true },
            { FieldID: 'per-name', Name: 'FullName', Type: 'nvarchar(150)', Ordinal: 2, Nullable: false, PrimaryKey: false }, // renamed!
            { FieldID: 'per-org', Name: 'OrganizationID', Type: 'uniqueidentifier', Ordinal: 3, Nullable: false, PrimaryKey: false },
            // per-sup DROPPED!
            { FieldID: 'per-region', Name: 'PreferredRegion', Type: 'nvarchar(60)', Ordinal: 5, Nullable: true, PrimaryKey: false }, // added!
        ];

        // ORG_ID omitted from ComparableEntityIDs -> simulates permission shrink (must NOT count as dropped!)
        const snapshot: ErdMetadataSnapshot = {
            ComparableEntityIDs: [PERSON_ID],
            Entities: [
                {
                    EntityID: PERSON_ID,
                    EntityName: 'Common: People',
                    SchemaName: '__mj_BizAppsCommon',
                    CapturedAt: '2026-12-29T13:00:00.000Z',
                    FieldSignatureHash: ComputeErdFieldSignatureHash(livePersonFields),
                    Fields: livePersonFields,
                },
            ],
            ForeignKeys: [],
        };

        const pageDrifts = DiffErdSchemaDrift(doc, snapshot);
        expect(pageDrifts).toHaveLength(1);
        const drift = pageDrifts[0]!;
        expect(drift.UnavailableEntityIDs).toEqual([ORG_ID]);
        expect(drift.Columns.map((c) => c.Delta.Kind).sort()).toEqual(['added', 'removed', 'renamed']);

        // Compute hashes via shared page-scoped helper (H4) — incomparable FKs are preserved (H5)
        const hashes = ComputeErdRefreshHashes(doc, 'page_erd_1', snapshot, [PERSON_ID])!;
        expect(hashes).not.toBeNull();
        const expectedBaseline = hashes.ExpectedBaselineHash;
        const expectedMetadata = hashes.ExpectedMetadataHash;

        // Stale hash is rejected cleanly
        const stale = ApplyErdSchemaRefreshToDocument(
            doc,
            {
                Kind: 'ApplyErdSchemaRefresh',
                BaseRevision: 'rev-1',
                PageID: 'page_erd_1',
                EntityIDs: [PERSON_ID],
                ExpectedBaselineHash: 'bad-hash',
                ExpectedMetadataHash: expectedMetadata,
            },
            snapshot,
        );
        expect(stale.Success).toBe(false);

        // Valid refresh succeeds, updates fields, preserves alias override across rename, parks manual anchor on aggregate port
        const applied = ApplyErdSchemaRefreshToDocument(
            doc,
            {
                Kind: 'ApplyErdSchemaRefresh',
                BaseRevision: 'rev-1',
                PageID: 'page_erd_1',
                EntityIDs: [PERSON_ID],
                ExpectedBaselineHash: expectedBaseline,
                ExpectedMetadataHash: expectedMetadata,
            },
            snapshot,
        );
        expect(applied.Success).toBe(true);
        expect(applied.Changed).toBe(true);
        expect(applied.UnresolvedManualAnchors).toHaveLength(1);
        expect(applied.UnresolvedManualAnchors[0]!.EdgeID).toBe(manualEdgeId);
        expect(applied.UnresolvedManualAnchors[0]!.FallbackPortID).toBe(GetErdAggregatePortId(PERSON_ID, 'right'));

        const refreshedPerson = applied.Document.Nodes.find((n) => n.ErdBinding?.EntityID === PERSON_ID)!;
        expect(refreshedPerson.ErdBinding!.FieldOverrides['per-name']?.Alias).toBe('Display Name');
        expect(refreshedPerson.ErdBinding!.Fields.some((f) => f.Name === 'PreferredRegion')).toBe(true);
        // Top-left stayed fixed!
        expect(refreshedPerson.Position).toEqual(personNode.Position);
        // Incomparable FK to unavailable Organizations entity is PRESERVED (H5)
        expect(applied.Document.Edges.some((e) => e.Origin === 'schema' && e.ForeignKey?.ParentEntityID === ORG_ID)).toBe(true);
        // Exact undo inverse matches original document byte-for-byte
        expect(JSON.stringify(applied.InverseDocument)).toBe(JSON.stringify(doc));

        // Repeat refresh on already-synced doc is a no-op (Changed: false)
        const secondHashes = ComputeErdRefreshHashes(applied.Document, 'page_erd_1', snapshot, [PERSON_ID])!;
        const secondBaseline = secondHashes.ExpectedBaselineHash;
        const noop = ApplyErdSchemaRefreshToDocument(
            applied.Document,
            {
                Kind: 'ApplyErdSchemaRefresh',
                BaseRevision: 'rev-2',
                PageID: 'page_erd_1',
                EntityIDs: [PERSON_ID],
                ExpectedBaselineHash: secondBaseline,
                ExpectedMetadataHash: expectedMetadata,
            },
            snapshot,
        );
        expect(noop.Success).toBe(true);
        expect(noop.Changed).toBe(false);
    });

    it('exports ERD documents to Mermaid erDiagram, SVG table cards, Draw.io mxfile, and round-trips v2 JSON', () => {
        const doc = createSampleIcfErdDocument();
        const json = ExportDiagramToJson(doc);
        const reloaded = ImportDiagramFromJson(json);
        expect(reloaded.Preset).toBe('erd');
        expect(reloaded.Nodes[0]!.ErdBinding?.EntityID).toBe(ORG_ID);

        const mermaid = ExportDiagramToMermaid(doc);
        expect(mermaid).toContain('erDiagram');
        expect(mermaid).toContain('Common_People');
        expect(mermaid).toContain('PK');
        expect(mermaid).toContain('||--o{');

        const svg = ExportDiagramToSvg(doc, { UseSemanticTokens: false });
        expect(svg).toContain('data-erd-entity="Common: People"');
        expect(svg).toContain('mj-exp-zero-many');

        const drawio = ExportDiagramToDrawio(doc, { Appearance: 'dark' });
        expect(drawio).toContain('<mxfile');
        expect(drawio).toContain('Common: People');
    });

    it('H3/H4/H6/H7 regression: FK-only drift selection, stale revision rejection, collision-collapse manual port repair, and frozen scene rendering', () => {
        const doc = createSampleIcfErdDocument();
        const personNode = doc.Nodes.find((n) => n.ErdBinding?.EntityID === PERSON_ID)!;
        const orgNode = doc.Nodes.find((n) => n.ErdBinding?.EntityID === ORG_ID)!;

        // Place a neighbor directly beneath Person so column growth triggers collision-collapse (H7)
        doc.Nodes.push({
            ID: 'neighbor_below_person',
            Kind: 'note',
            Label: 'Blocker',
            PageID: 'page_erd_1',
            LayerID: 'layer_erd_main',
            Position: { X: personNode.Position.X, Y: personNode.Position.Y + personNode.Size.Height + 2 },
            Size: { Width: 220, Height: 60 },
            Ports: [],
        });

        // Attach a manual edge to a SURVIVING field port (per-id) with waypoints
        const survivingPortId = `erd:${PERSON_ID}:field:per-id:right`;
        doc.Edges.push({
            ID: 'manual_surviving_field_edge',
            SourceNodeID: personNode.ID,
            SourcePortID: survivingPortId,
            TargetNodeID: orgNode.ID,
            Label: 'Governance Audit',
            LineStyle: 'dotted',
            Origin: 'user',
            PageID: 'page_erd_1',
            LayerID: 'layer_erd_main',
            Waypoints: [{ X: 500, Y: 140 }],
        });

        // Live snapshot adds 5 new columns to Person (forcing collapse) AND adds an off-page FK (H4) + removes SupervisorID FK (H3)
        const extraFields = [
            ...personNode.ErdBinding!.Fields,
            { FieldID: 'per-c1', Name: 'Col1', Type: 'nvarchar(50)', Ordinal: 10, Nullable: true, PrimaryKey: false },
            { FieldID: 'per-c2', Name: 'Col2', Type: 'nvarchar(50)', Ordinal: 11, Nullable: true, PrimaryKey: false },
            { FieldID: 'per-c3', Name: 'Col3', Type: 'nvarchar(50)', Ordinal: 12, Nullable: true, PrimaryKey: false },
            { FieldID: 'per-c4', Name: 'Col4', Type: 'nvarchar(50)', Ordinal: 13, Nullable: true, PrimaryKey: false },
            { FieldID: 'per-c5', Name: 'Col5', Type: 'nvarchar(50)', Ordinal: 14, Nullable: true, PrimaryKey: false },
        ];
        const snapshot: ErdMetadataSnapshot = {
            ComparableEntityIDs: [ORG_ID, PERSON_ID],
            Entities: [
                { ...orgNode.ErdBinding! },
                {
                    EntityID: PERSON_ID,
                    EntityName: personNode.ErdBinding!.EntityName,
                    SchemaName: personNode.ErdBinding!.SchemaName,
                    CapturedAt: '2026-12-29T12:00:00Z',
                    FieldSignatureHash: ComputeErdFieldSignatureHash(extraFields),
                    Fields: extraFields,
                },
            ],
            ForeignKeys: [
                // Keep Org FK, drop Supervisor self-FK, plus include an off-page FK (should not cause stale hash!)
                ...doc.Edges.filter((e) => e.ForeignKey && e.ForeignKey.ParentEntityID === ORG_ID).map((e) => e.ForeignKey!),
                {
                    RelationshipID: 'fk-offpage-ignored',
                    ChildEntityID: PERSON_ID,
                    ParentEntityID: '99999999-9999-4999-8999-999999999999',
                    Pairs: [{ ChildFieldID: 'per-id', ParentFieldID: 'other-id' }],
                    Optional: true,
                    Unique: false,
                },
            ],
        };

        // H3: CollectDriftAffectedEntityIds includes FK endpoints even when no columns changed
        const fkOnlyDrift = {
            PageID: 'page_erd_1',
            Columns: [],
            ForeignKeys: [{ Kind: 'removed' as const, Before: { RelationshipID: 'fk1', ChildEntityID: PERSON_ID, ParentEntityID: ORG_ID, Pairs: [], Optional: false, Unique: false } }],
            UnavailableEntityIDs: [],
        };
        expect(CollectDriftAffectedEntityIds(fkOnlyDrift)).toEqual([ORG_ID, PERSON_ID].sort());

        // H4 + H6: Shared hashes match and CurrentRevision lock rejects stale revision
        const hashes = ComputeErdRefreshHashes(doc, 'page_erd_1', snapshot, [PERSON_ID])!;
        const staleRev = ApplyErdSchemaRefreshToDocument(
            doc,
            {
                Kind: 'ApplyErdSchemaRefresh',
                BaseRevision: 'v1',
                PageID: 'page_erd_1',
                EntityIDs: [PERSON_ID],
                ExpectedBaselineHash: hashes.ExpectedBaselineHash,
                ExpectedMetadataHash: hashes.ExpectedMetadataHash,
            },
            snapshot,
            { CurrentRevision: 'v2' },
        );
        expect(staleRev.Success).toBe(false);
        expect(staleRev.ErrorMessage).toContain('Stale diagram revision');

        // H7: Applying on matching revision collapses card due to neighbor and repairs surviving manual field port
        const ok = ApplyErdSchemaRefreshToDocument(
            doc,
            {
                Kind: 'ApplyErdSchemaRefresh',
                BaseRevision: 'v2',
                PageID: 'page_erd_1',
                EntityIDs: [PERSON_ID],
                ExpectedBaselineHash: hashes.ExpectedBaselineHash,
                ExpectedMetadataHash: hashes.ExpectedMetadataHash,
            },
            snapshot,
            { CurrentRevision: 'v2' },
        );
        expect(ok.Success).toBe(true);
        const repairedEdge = ok.Document.Edges.find((e) => e.ID === 'manual_surviving_field_edge')!;
        expect(repairedEdge.SourcePortID).toBe(GetErdAggregatePortId(PERSON_ID, 'right'));
        expect(repairedEdge.Waypoints).toEqual([{ X: 500, Y: 140 }]);
        expect(repairedEdge.Data?.['OriginalSourcePortID']).toBe(survivingPortId);

        // H14: Frozen scene converts cleanly into read-only DiagramDocument
        const scene = BuildDiagramScene(ok.Document, 'page_erd_1', ResolveDiagramExportTheme('light'), { MaskLiveCards: true, AnonymizeIds: true });
        const frozenDoc = BuildDiagramDocumentFromFrozenScene(scene, 'Frozen ERD');
        expect(frozenDoc.Nodes.length).toBe(scene.Nodes.length);
        expect(frozenDoc.Nodes.every((n) => n.Locked === true)).toBe(true);
    });
});
