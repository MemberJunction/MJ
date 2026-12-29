import { describe, expect, it } from 'vitest';
import {
    ApplyRenderCanvasDeltaToPersistedDocument,
    BuildBindingKey,
    BuildProjectedLiveDiagramDocument,
    ValidateDiagramDocument,
    BuildDiagramScene,
    BuildUserDecorationOverlay,
    CreateBoundRecordHandleId,
    ExportDiagramToSvg,
    ImportDiagramFromJson,
    ParseBindingKey,
    ReconcileLiveDataBinding,
    ResolveDiagramExportTheme,
    RESTRICTED_CARD_PLACEHOLDER_LABEL,
    SnapBoundRecordToAutoLayout,
    ValidateDiagramDocument,
    type BindingKey,
    type DiagramDocument,
    type DynamicDataGroupBinding,
    type LiveFrame,
    type ProjectedMember,
} from '../index.js';

const CLAIRE_ID = '73BE61D0-3E7F-4AF2-8D63-79C12F3A4110';
const HENRI_ID = '73be61d0-3e7f-4af2-8d63-79c12f3a4111';
const ELENA_ID = '73be61d0-3e7f-4af2-8d63-79c12f3a4112';
const SOFIA_ID = '73be61d0-3e7f-4af2-8d63-79c12f3a4113';

function createOrgBinding(): DynamicDataGroupBinding {
    return {
        Kind: 'DynamicDataGroup',
        Source: {
            Kind: 'RunView',
            EntityName: 'Common: People',
            ExtraFilter: [{ Field: 'IsActive', Operator: 'eq', Value: true }],
            OrderBy: [{ Field: 'LastName', Direction: 'ASC' }],
        },
        RelationRule: { Kind: 'SelfForeignKey', Field: 'SupervisorID' },
        LayoutMode: 'org-tree',
        TemplateSpec: {
            TitleField: 'FullName',
            SubtitleField: 'Title',
            KpiFields: ['MemberCount'],
        },
        RefreshMode: { Kind: 'on-open' },
    };
}

function makeMember(id: string, name: string, parentId?: string, order = 0, cluster?: string): ProjectedMember {
    return {
        Key: BuildBindingKey('Common: People', id),
        Cells: {
            TitleField: { Kind: 'value', Text: name },
            CompensationBand: { Kind: 'restricted' },
        },
        ParentKey: parentId ? BuildBindingKey('Common: People', parentId) : undefined,
        ClusterToken: cluster,
        Order: order,
        Size: { Width: 220, Height: 110 },
    };
}

function createBaseOrgDoc(binding: DynamicDataGroupBinding): DiagramDocument {
    const henriKey = BuildBindingKey('Common: People', HENRI_ID);
    const elenaKey = BuildBindingKey('Common: People', ELENA_ID);
    const henriHandleId = CreateBoundRecordHandleId('page_org', 'grp_icf_org', henriKey);
    const elenaHandleId = CreateBoundRecordHandleId('page_org', 'grp_icf_org', elenaKey);

    return {
        SchemaVersion: 2,
        ID: 'icf-org-1',
        Title: 'ICF Leadership & Standards Committee',
        Pages: [{ ID: 'page_org', Name: 'Org Chart', Order: 0 }],
        Layers: [{ ID: 'layer_org', PageID: 'page_org', Name: 'Org', Order: 0, Visible: true, Locked: false }],
        Groups: [
            {
                ID: 'grp_icf_org',
                Kind: 'group',
                Label: 'ICF Executive Leadership',
                PageID: 'page_org',
                LayerID: 'layer_org',
                Position: { X: 24, Y: 48 },
                Size: { Width: 860, Height: 500 },
                AutoSize: true,
                Binding: binding,
            },
        ],
        Nodes: [
            {
                ID: henriHandleId,
                Kind: 'card',
                Label: 'Pinned Handle',
                PageID: 'page_org',
                LayerID: 'layer_org',
                Position: { X: 160, Y: 310 },
                Size: { Width: 220, Height: 110 },
                Ports: [],
                LayoutPin: 'user',
                BoundRecordHandle: {
                    PageID: 'page_org',
                    OwnerID: 'grp_icf_org',
                    BindingKey: henriKey,
                    Badges: ['Alpine Standards Chair'],
                },
            },
            {
                ID: elenaHandleId,
                Kind: 'card',
                Label: 'Elena Handle',
                PageID: 'page_org',
                LayerID: 'layer_org',
                Position: { X: 42, Y: 490 },
                Size: { Width: 220, Height: 110 },
                Ports: [],
                LayoutPin: 'auto',
                BoundRecordHandle: {
                    PageID: 'page_org',
                    OwnerID: 'grp_icf_org',
                    BindingKey: elenaKey,
                },
            },
            {
                ID: 'node-sponsor-deal',
                Kind: 'card',
                Label: 'Confidential Sponsor Value 185k',
                PageID: 'page_org',
                LayerID: 'layer_org',
                Position: { X: 960, Y: 480 },
                Size: { Width: 200, Height: 110 },
                Ports: [],
                Card: {
                    Kind: 'LiveEntityRecord',
                    EntityName: 'Sales Deals',
                    RecordID: '99999999-9999-4999-8999-999999999999',
                    TemplateSpec: { TitleField: 'DealName' },
                    RefreshMode: { Kind: 'on-open' },
                },
            },
        ],
        Edges: [
            {
                ID: 'edge-manual-advisor',
                SourceNodeID: elenaHandleId,
                TargetNodeID: henriHandleId,
                Label: 'Jury Rubric Advisor',
                Origin: 'user',
                LineStyle: 'dotted',
                PageID: 'page_org',
                LayerID: 'layer_org',
            },
        ],
        Annotations: [
            {
                ID: 'ann-elena-note',
                Kind: 'callout',
                Text: 'Lead sensory audit reviewer',
                PageID: 'page_org',
                LayerID: 'layer_org',
                Position: { X: 60, Y: 620 },
                Size: { Width: 200, Height: 70 },
                Anchor: {
                    Kind: 'bound-record',
                    PageID: 'page_org',
                    OwnerID: 'grp_icf_org',
                    BindingKey: elenaKey,
                },
            },
        ],
    };
}

describe('Feature B — Live Data-Bound Reconciliation & v2 Security Contracts (L0)', () => {
    it('normalizes UUID casing in BindingKey and rejects composite or empty IDs', () => {
        const keyUpper = BuildBindingKey('Common: People', CLAIRE_ID);
        const keyLower = BuildBindingKey('Common: People', CLAIRE_ID.toLowerCase());
        expect(keyUpper).toBe(keyLower);
        expect(ParseBindingKey(keyUpper)?.RecordID).toBe(CLAIRE_ID.toLowerCase());
        expect(() => BuildBindingKey('Common: People', 'A||B')).toThrow();
        expect(() => BuildBindingKey('', CLAIRE_ID)).toThrow();
    });

    it('preserves pins on reorg, handles attribute-only updates with zero route churn, parks hidden decorations, and reattaches on reappearance', () => {
        const binding = createOrgBinding();
        const doc = createBaseOrgDoc(binding);
        const beforeDoc = JSON.stringify(doc);
        const overlay = BuildUserDecorationOverlay(doc, 'page_org', 'grp_icf_org');

        const claire = makeMember(CLAIRE_ID, 'Claire Dubois', undefined, 0);
        const henri = makeMember(HENRI_ID, 'Henri Laurent', CLAIRE_ID, 1);
        const elena = makeMember(ELENA_ID, 'Elena Rostova', HENRI_ID, 2);

        const emptyFrame: LiveFrame = { Members: [], Positions: new Map() };
        const frame1 = ReconcileLiveDataBinding(doc, binding, emptyFrame, [claire, henri, elena], overlay);

        // Zero document writes during reconciliation
        expect(JSON.stringify(doc)).toBe(beforeDoc);
        // Henri stays at exact pinned coordinates
        expect(frame1.Frame.Positions.get(henri.Key)).toEqual({ X: 160, Y: 310 });
        expect(frame1.ParkedDecorationIDs).toEqual([]);
        expect(frame1.DetachedCycleKeys).toEqual([]);

        // Identical replay -> identical geometry, ZERO dirty routes!
        const replay = ReconcileLiveDataBinding(doc, binding, frame1.Frame, [claire, henri, elena], overlay);
        expect(replay.Reroute).toEqual([]);
        expect([...replay.Frame.Positions.entries()]).toEqual([...frame1.Frame.Positions.entries()]);

        // Attribute/KPI-only update -> ZERO position change, ZERO route churn!
        const updatedClaire: ProjectedMember = {
            ...claire,
            Cells: { TitleField: { Kind: 'value', Text: 'Claire Dubois (Updated KPI)' } },
        };
        const attrOnly = ReconcileLiveDataBinding(doc, binding, frame1.Frame, [updatedClaire, henri, elena], overlay);
        expect(attrOnly.Reroute).toEqual([]);
        expect(attrOnly.Frame.Positions.get(claire.Key)).toEqual(frame1.Frame.Positions.get(claire.Key));

        // New hire (Sofia) joins under Henri -> existing pinned Henri & Claire untouched!
        const sofia = makeMember(SOFIA_ID, 'Dr. Sofia Lindqvist', HENRI_ID, 3);
        const withNewHire = ReconcileLiveDataBinding(doc, binding, frame1.Frame, [claire, henri, elena, sofia], overlay);
        expect(withNewHire.Frame.Positions.get(henri.Key)).toEqual({ X: 160, Y: 310 });
        expect(withNewHire.Frame.Positions.has(sofia.Key)).toBe(true);
        expect(withNewHire.Reroute).toContain(sofia.Key);

        // RLS hides Elena -> Elena dropped, her callout & manual edge parked in Orphaned Decorations!
        const rlsHidden = ReconcileLiveDataBinding(doc, binding, withNewHire.Frame, [claire, henri, sofia], overlay);
        expect(rlsHidden.Frame.Members.some((m) => m.Key === elena.Key)).toBe(false);
        expect(rlsHidden.ParkedDecorationIDs).toContain('ann-elena-note');
        expect(rlsHidden.ParkedDecorationIDs).toContain('edge-manual-advisor');

        // Elena reappears -> decorations unparked automatically by exact scoped BindingKey!
        const reappeared = ReconcileLiveDataBinding(doc, binding, rlsHidden.Frame, [claire, henri, elena, sofia], overlay);
        expect(reappeared.ParkedDecorationIDs).toEqual([]);

        // Snap to new manager clears pin as an explicit undoable operation
        const snapped = SnapBoundRecordToAutoLayout(doc, 'page_org', 'grp_icf_org', henri.Key);
        expect(snapped.Changed).toBe(true);
        expect(JSON.stringify(snapped.InverseDocument)).toBe(beforeDoc);
        const unpinnedOverlay = BuildUserDecorationOverlay(snapped.Document, 'page_org', 'grp_icf_org');
        expect(unpinnedOverlay.UserPinnedPositionsByBindingKey[henri.Key]).toBeUndefined();
    });

    it('breaks cycles deterministically at greatest ordinal child key and rejects duplicate keys', () => {
        const binding = createOrgBinding();
        const doc = createBaseOrgDoc(binding);
        const overlay = BuildUserDecorationOverlay(doc, 'page_org', 'grp_icf_org');

        const a = makeMember(CLAIRE_ID, 'A', HENRI_ID, 0);
        const b = makeMember(HENRI_ID, 'B', CLAIRE_ID, 1);
        const cyclic = ReconcileLiveDataBinding(doc, binding, { Members: [], Positions: new Map() }, [a, b], overlay);
        expect(cyclic.DetachedCycleKeys).toEqual([b.Key]);

        // Duplicate key rejected loudly
        expect(() =>
            ReconcileLiveDataBinding(doc, binding, { Members: [], Positions: new Map() }, [a, { ...a }], overlay),
        ).toThrow(/Duplicate live member BindingKey/);
    });

    it('rejects future schema versions before reconstruction, rejects unsafe SQL filters, and masks live cards in detached scenes/SVG', () => {
        const futureJson = JSON.stringify({ SchemaVersion: 99, ID: 'future-doc', Nodes: [], Edges: [], Groups: [] });
        expect(() => ImportDiagramFromJson(futureJson)).toThrow(/future/i);

        const binding = createOrgBinding();
        const doc = createBaseOrgDoc(binding);
        const badDoc: DiagramDocument = {
            ...doc,
            Groups: [
                {
                    ...doc.Groups[0]!,
                    Binding: {
                        ...binding,
                        Source: {
                            Kind: 'RunView',
                            EntityName: 'Common: People',
                            ExtraFilter: [{ Field: 'Name', Operator: 'eq', Value: "x'; DROP TABLE Users; --" }],
                        },
                    },
                },
            ],
        };
        const issues = ValidateDiagramDocument(badDoc);
        expect(issues.some((i) => i.Code === 'invalid-binding')).toBe(true);

        // Detached scene & SVG export mask live card values and never leak raw label/IDs
        const theme = ResolveDiagramExportTheme('dark');
        const scene = BuildDiagramScene(doc, 'page_org', theme, { MaskLiveCards: true, AnonymizeIds: true, OmitAnnotations: true });
        expect(JSON.stringify(scene)).not.toContain('Confidential Sponsor Value 185k');
        expect(JSON.stringify(scene)).not.toContain('99999999-9999-4999-8999-999999999999');
        expect(scene.Nodes.some((n) => n.Label === RESTRICTED_CARD_PLACEHOLDER_LABEL)).toBe(true);
        expect(scene.Groups.some((g) => g.Label === RESTRICTED_CARD_PLACEHOLDER_LABEL)).toBe(true);

        const svg = ExportDiagramToSvg(doc, { UseSemanticTokens: false, MaskLiveCards: true });
        expect(svg).not.toContain('Confidential Sponsor Value 185k');
        expect(svg).toContain(RESTRICTED_CARD_PLACEHOLDER_LABEL);

        // Unresolved CSS var() rejected by ResolveDiagramExportTheme
        expect(() => ResolveDiagramExportTheme('light', { Accent: 'var(--mj-brand-primary)' })).toThrow(/Unresolved CSS color/);
    });

    it('H8/H9/H10/H11 regression: BuildProjectedLiveDiagramDocument remaps manual edges, hides parked annotations on canvas, and preserves hidden layers on canvas edit', () => {
        const aliceKey = BuildBindingKey('MJ_BizApps_Common: People', '11111111-1111-4111-8111-111111111111');
        const bobKey = BuildBindingKey('MJ_BizApps_Common: People', '22222222-2222-4222-8222-222222222222');
        const goneKey = BuildBindingKey('MJ_BizApps_Common: People', '33333333-3333-4333-8333-333333333333');
        const handleAlice = CreateBoundRecordHandleId('page_1', 'grp_org', aliceKey);
        const handleBob = CreateBoundRecordHandleId('page_1', 'grp_org', bobKey);

        const persisted: DiagramDocument = {
            SchemaVersion: 2,
            ID: 'live_h8_h10',
            Pages: [{ ID: 'page_1', Name: 'Org', Order: 0 }],
            Layers: [{ ID: 'layer_1', PageID: 'page_1', Name: 'Main', Order: 0, Visible: true, Locked: false }],
            Groups: [
                {
                    ID: 'grp_org',
                    Kind: 'group',
                    Label: 'Org',
                    PageID: 'page_1',
                    LayerID: 'layer_1',
                    Position: { X: 20, Y: 20 },
                    Size: { Width: 800, Height: 500 },
                    Binding: {
                        Kind: 'DynamicDataGroup',
                        Source: { Kind: 'RunView', EntityName: 'MJ_BizApps_Common: People' },
                        RelationRule: { Kind: 'SelfForeignKey', Field: 'SupervisorPersonID' },
                        LayoutMode: 'org-tree',
                        TemplateSpec: { TitleField: 'DisplayName' },
                        RefreshMode: { Kind: 'on-open' },
                    },
                },
                {
                    ID: 'zone_committee',
                    Kind: 'group',
                    Label: 'Standards Committee',
                    PageID: 'page_1',
                    LayerID: 'layer_1',
                    Position: { X: 40, Y: 80 },
                    Size: { Width: 300, Height: 200 },
                },
            ],
            Nodes: [
                {
                    ID: handleAlice,
                    Kind: 'card',
                    Label: 'Alice',
                    PageID: 'page_1',
                    LayerID: 'layer_1',
                    Position: { X: 100, Y: 100 },
                    Size: { Width: 252, Height: 158 },
                    Ports: [],
                    LayoutPin: 'user',
                    BoundRecordHandle: { PageID: 'page_1', OwnerID: 'grp_org', BindingKey: aliceKey, Badges: ['Chair'] },
                },
                {
                    ID: handleBob,
                    Kind: 'card',
                    Label: 'Bob',
                    PageID: 'page_1',
                    LayerID: 'layer_1',
                    Position: { X: 420, Y: 100 },
                    Size: { Width: 252, Height: 158 },
                    Ports: [],
                    LayoutPin: 'auto',
                    BoundRecordHandle: { PageID: 'page_1', OwnerID: 'grp_org', BindingKey: bobKey },
                },
                {
                    ID: 'node_sponsor',
                    Kind: 'card',
                    Label: 'Alpine Sponsor',
                    PageID: 'page_1',
                    LayerID: 'layer_1',
                    Position: { X: 860, Y: 120 },
                    Size: { Width: 252, Height: 140 },
                    Ports: [],
                    Card: {
                        Kind: 'LiveEntityRecord',
                        EntityName: 'MJ_BizApps_Common: Organizations',
                        RecordID: '44444444-4444-4444-8444-444444444444',
                        TemplateSpec: { TitleField: 'Name' },
                        RefreshMode: { Kind: 'on-open' },
                    },
                },
                {
                    ID: 'static_card',
                    Kind: 'process',
                    Label: 'Static Note Card',
                    PageID: 'page_1',
                    LayerID: 'layer_1',
                    Position: { X: 860, Y: 340 },
                    Size: { Width: 180, Height: 80 },
                    Ports: [],
                },
            ],
            Edges: [
                {
                    ID: 'edge_dotted_advisor',
                    SourceNodeID: handleAlice,
                    TargetNodeID: handleBob,
                    Label: 'Jury Advisor',
                    LineStyle: 'dotted',
                    Origin: 'user',
                    PageID: 'page_1',
                    LayerID: 'layer_1',
                },
            ],
            Annotations: [
                {
                    ID: 'ann_parked_gone',
                    Kind: 'sticky',
                    Text: 'Note on departed member',
                    PageID: 'page_1',
                    LayerID: 'layer_1',
                    Position: { X: 200, Y: 200 },
                    Size: { Width: 180, Height: 80 },
                    Anchor: { Kind: 'bound-record', PageID: 'page_1', OwnerID: 'grp_org', BindingKey: goneKey },
                },
                {
                    ID: 'ann_general',
                    Kind: 'sticky',
                    Text: 'General sticky note',
                    PageID: 'page_1',
                    LayerID: 'layer_1',
                    Position: { X: 50, Y: 400 },
                    Size: { Width: 180, Height: 80 },
                },
            ],
        };

        const members: ProjectedMember[] = [
            { Key: aliceKey, Cells: { TitleField: { Kind: 'value', Text: 'Alice Live' } }, Order: 0, Size: { Width: 252, Height: 158 } },
            { Key: bobKey, ParentKey: aliceKey, Cells: { TitleField: { Kind: 'value', Text: 'Bob Live' } }, Order: 1, Size: { Width: 252, Height: 158 } },
        ];
        const sponsorMember: ProjectedMember = {
            Key: BuildBindingKey('MJ_BizApps_Common: Organizations', '44444444-4444-4444-8444-444444444444'),
            Cells: { TitleField: { Kind: 'value', Text: 'Alpine Live' } },
            Order: 0,
            Size: { Width: 252, Height: 140 },
        };

        // H10: Parked annotation excluded from RenderDocument.Annotations AND listed in ParkedDecorationIDs; manual edge remapped to projected live node IDs
        const proj = BuildProjectedLiveDiagramDocument(persisted, {
            GroupScopes: [{ PageID: 'page_1', OwnerID: 'grp_org', Members: members }],
            SingleRecordMembersByNodeId: new Map([['node_sponsor', sponsorMember]]),
            Visibility: { ShowAnnotations: false, ShowZones: false, ShowManualLinks: true },
        });
        expect(proj.ParkedDecorationIDs).toContain('ann_parked_gone');
        expect(proj.RenderDocument.Annotations?.some((a) => a.ID === 'ann_parked_gone')).toBe(false);
        expect(proj.RenderDocument.Annotations).toHaveLength(0); // hidden by ShowAnnotations: false
        expect(proj.RenderDocument.Groups.some((g) => g.ID === 'zone_committee')).toBe(false); // hidden by ShowZones: false

        const remappedAdvisor = proj.RenderDocument.Edges.find((e) => e.ID === 'edge_dotted_advisor')!;
        expect(remappedAdvisor.SourceNodeID).not.toBe(handleAlice);
        expect(remappedAdvisor.TargetNodeID).not.toBe(handleBob);
        expect(proj.ProjectedNodeIdentityByRenderNodeId.get(remappedAdvisor.SourceNodeID)?.BindingKey).toBe(aliceKey);

        // H8: Move unrelated static card while annotations & zones are hidden -> persisted doc keeps hidden annotations, hidden zones, and standalone LiveEntityRecord binding!
        const editedRender: DiagramDocument = JSON.parse(JSON.stringify(proj.RenderDocument)) as DiagramDocument;
        const movedStatic = editedRender.Nodes.find((n) => n.ID === 'static_card')!;
        movedStatic.Position = { X: 920, Y: 380 };

        const merged = ApplyRenderCanvasDeltaToPersistedDocument(
            persisted,
            editedRender,
            proj.ProjectedNodeIdentityByRenderNodeId,
            { ShowAnnotations: false, ShowZones: false, ShowManualLinks: true },
        );
        expect(merged.Nodes.find((n) => n.ID === 'static_card')?.Position).toEqual({ X: 920, Y: 380 });
        expect(merged.Annotations).toHaveLength(2); // BOTH ann_parked_gone and ann_general preserved!
        expect(merged.Groups.some((g) => g.ID === 'zone_committee')).toBe(true); // hidden zone preserved!
        expect(merged.Nodes.find((n) => n.ID === 'node_sponsor')?.Card?.Kind).toBe('LiveEntityRecord'); // live record binding preserved!
        expect(merged.Edges.find((e) => e.ID === 'edge_dotted_advisor')?.SourceNodeID).toBe(handleAlice); // restored handle endpoint!
    });

    it('H8/H10 Round 2 regression: moving unrelated static card does NOT pin unpinned handle Bob, ports validate cleanly, and new manual edge between unpinned live members materializes durable handles', () => {
        const aliceKey = BuildBindingKey('MJ_BizApps_Common: People', '11111111-1111-4111-8111-111111111111');
        const bobKey = BuildBindingKey('MJ_BizApps_Common: People', '22222222-2222-4222-8222-222222222222');
        const carolKey = BuildBindingKey('MJ_BizApps_Common: People', '33333333-3333-4333-8333-333333333333');
        const handleBob = CreateBoundRecordHandleId('page_1', 'grp_org', bobKey);

        const persisted: DiagramDocument = {
            SchemaVersion: 2,
            ID: 'r2_h8_h10',
            Pages: [{ ID: 'page_1', Name: 'Org', Order: 0 }],
            Layers: [{ ID: 'layer_1', PageID: 'page_1', Name: 'Main', Order: 0, Visible: true, Locked: false }],
            Groups: [
                {
                    ID: 'grp_org',
                    Kind: 'group',
                    Label: 'Org',
                    PageID: 'page_1',
                    LayerID: 'layer_1',
                    Position: { X: 20, Y: 20 },
                    Size: { Width: 800, Height: 500 },
                    Binding: {
                        Kind: 'DynamicDataGroup',
                        Source: { Kind: 'RunView', EntityName: 'MJ_BizApps_Common: People' },
                        RelationRule: { Kind: 'SelfForeignKey', Field: 'SupervisorPersonID' },
                        LayoutMode: 'org-tree',
                        TemplateSpec: { TitleField: 'DisplayName' },
                        RefreshMode: { Kind: 'on-open' },
                    },
                },
            ],
            Nodes: [
                {
                    ID: handleBob,
                    Kind: 'card',
                    Label: 'Bob',
                    PageID: 'page_1',
                    LayerID: 'layer_1',
                    Position: { X: 0, Y: 0 }, // dormant unpinned handle position differs from reconciled auto-layout!
                    Size: { Width: 252, Height: 158 },
                    Ports: [],
                    LayoutPin: 'auto',
                    BoundRecordHandle: { PageID: 'page_1', OwnerID: 'grp_org', BindingKey: bobKey },
                },
                {
                    ID: 'static_card',
                    Kind: 'process',
                    Label: 'Static',
                    PageID: 'page_1',
                    LayerID: 'layer_1',
                    Position: { X: 860, Y: 100 },
                    Size: { Width: 180, Height: 80 },
                    Ports: [],
                },
            ],
            Edges: [],
        };

        const members: ProjectedMember[] = [
            { Key: aliceKey, Cells: { TitleField: { Kind: 'value', Text: 'Alice' } }, Order: 0, Size: { Width: 252, Height: 158 } },
            { Key: bobKey, ParentKey: aliceKey, Cells: { TitleField: { Kind: 'value', Text: 'Bob' } }, Order: 1, Size: { Width: 252, Height: 158 } },
            { Key: carolKey, ParentKey: aliceKey, Cells: { TitleField: { Kind: 'value', Text: 'Carol' } }, Order: 2, Size: { Width: 252, Height: 158 } },
        ];

        const proj = BuildProjectedLiveDiagramDocument(persisted, {
            GroupScopes: [{ PageID: 'page_1', OwnerID: 'grp_org', Members: members }],
        });

        const editedRender: DiagramDocument = JSON.parse(JSON.stringify(proj.RenderDocument)) as DiagramDocument;
        editedRender.Nodes.find((n) => n.ID === 'static_card')!.Position = { X: 940, Y: 180 };

        // H10: Add a brand-new manual dotted edge between two UNPINNED projected members (Alice -> Carol)
        let aliceRenderId = '';
        let carolRenderId = '';
        for (const [rid, ident] of proj.ProjectedNodeIdentityByRenderNodeId.entries()) {
            if (ident.BindingKey === aliceKey) aliceRenderId = rid;
            if (ident.BindingKey === carolKey) carolRenderId = rid;
        }
        editedRender.Edges.push({
            ID: 'new_manual_advisor',
            SourceNodeID: aliceRenderId,
            SourcePortID: 'right',
            TargetNodeID: carolRenderId,
            TargetPortID: 'left',
            Label: 'Mentors',
            LineStyle: 'dotted',
            Origin: 'user',
            PageID: 'page_1',
            LayerID: 'layer_1',
        });

        const merged = ApplyRenderCanvasDeltaToPersistedDocument(persisted, editedRender, proj.ProjectedNodeIdentityByRenderNodeId);
        // Bob MUST stay LayoutPin === 'auto' (NOT silently pinned!)
        expect(merged.Nodes.find((n) => n.ID === handleBob)?.LayoutPin).toBe('auto');
        // New manual edge MUST resolve to materialized durable BoundRecordHandles (NOT live_member_*!) and pass validation with 0 errors!
        const savedEdge = merged.Edges.find((e) => e.ID === 'new_manual_advisor')!;
        expect(savedEdge.SourceNodeID).toBe(CreateBoundRecordHandleId('page_1', 'grp_org', aliceKey));
        expect(savedEdge.TargetNodeID).toBe(CreateBoundRecordHandleId('page_1', 'grp_org', carolKey));
        expect(savedEdge.SourcePortID).toBeUndefined();
        expect(savedEdge.TargetPortID).toBeUndefined();
        expect(ValidateDiagramDocument(merged).filter((i) => i.Severity === 'error')).toEqual([]);
    });
});
