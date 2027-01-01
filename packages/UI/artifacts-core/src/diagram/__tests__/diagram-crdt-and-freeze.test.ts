import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import {
    BuildBindingKey,
    BuildErdDiagramDocumentFromCapture,
    ComputeErdFieldSignatureHash,
    CreateBoundRecordHandleId,
    ExportDiagramToJson,
    RESTRICTED_CARD_PLACEHOLDER_LABEL,
    type DiagramDocument,
} from '@memberjunction/diagram-core';
import {
    HasYDocStructuredContent,
    ReadEffectiveContentFromYDoc,
    ValidateFrozenDiagramScenePayload,
} from '../../index.js';
import {
    ApplyDiagramOperationsToCrdt,
    ComputeDiagramContentChanges,
    PopulateDiagramCrdt,
    ReadDiagramFromCrdt,
    ValidateDiagramCrdt,
} from '../diagram-crdt-codec.js';
import { ProjectDiagramForFreeze } from '../diagram-freeze-projection.js';

const PERSON_ID = '22222222-2222-4222-8222-222222222222';

function createLiveOrgDiagram(): DiagramDocument {
    return {
        SchemaVersion: 2,
        ID: 'icf-live-org-crdt',
        Title: 'ICF Standards Committee',
        Pages: [{ ID: 'page_1', Name: 'Org Chart', Order: 0 }],
        Layers: [{ ID: 'layer_1', PageID: 'page_1', Name: 'Main', Order: 0, Visible: true, Locked: false }],
        Groups: [
            {
                ID: 'grp_org',
                Kind: 'group',
                Label: 'Executive Salaries Secret 410K',
                PageID: 'page_1',
                LayerID: 'layer_1',
                Position: { X: 20, Y: 40 },
                Size: { Width: 600, Height: 400 },
                Binding: {
                    Kind: 'DynamicDataGroup',
                    Source: { Kind: 'RunView', EntityName: 'Common: People' },
                    RelationRule: { Kind: 'SelfForeignKey', Field: 'SupervisorID' },
                    LayoutMode: 'org-tree',
                    TemplateSpec: { TitleField: 'FullName' },
                    RefreshMode: { Kind: 'on-open' },
                },
            },
        ],
        Nodes: [
            {
                ID: 'node-deal-1',
                Kind: 'card',
                Label: 'SENTINEL_DEAL_AMOUNT_185000',
                PageID: 'page_1',
                LayerID: 'layer_1',
                Position: { X: 700, Y: 100 },
                Size: { Width: 220, Height: 110 },
                Ports: [],
                Card: {
                    Kind: 'LiveEntityRecord',
                    EntityName: 'Sales Deals',
                    RecordID: '99999999-9999-4999-8999-999999999999',
                    TemplateSpec: { TitleField: 'DealName' },
                    RefreshMode: { Kind: 'manual' },
                },
            },
        ],
        Edges: [],
        Annotations: [
            {
                ID: 'ann-secret-note',
                Kind: 'sticky',
                Text: 'SENTINEL_PRIVATE_ANNOTATION_NOTE',
                PageID: 'page_1',
                LayerID: 'layer_1',
                Position: { X: 700, Y: 260 },
                Size: { Width: 180, Height: 90 },
            },
        ],
    };
}

describe('artifacts-core Diagram CRDT & Freeze Projection', () => {
    it('hydrates, converges across two Yjs peers, applies pin ops, and rejects live row smuggling', () => {
        const erd = BuildErdDiagramDocumentFromCapture({
            DocumentID: 'icf-erd-crdt',
            Title: 'ICF ERD',
            CapturedAt: '2026-12-29T12:00:00.000Z',
            Nodes: [
                {
                    EntityID: PERSON_ID,
                    EntityName: 'Common: People',
                    SchemaName: '__mj_BizAppsCommon',
                    Position: { X: 48, Y: 96 },
                    Fields: [
                        { FieldID: 'p-id', Name: 'ID', Type: 'uniqueidentifier', Ordinal: 1, Nullable: false, PrimaryKey: true },
                    ],
                },
            ],
            ForeignKeys: [],
        });

        const docA = new Y.Doc();
        const docB = new Y.Doc();
        const rawJson = ExportDiagramToJson(erd, false);
        expect(PopulateDiagramCrdt(docA, rawJson)).toBe(true);
        expect(HasYDocStructuredContent(docA)).toBe(true);
        expect(ValidateDiagramCrdt(docA).Valid).toBe(true);

        // Sync peer A -> peer B
        Y.applyUpdate(docB, Y.encodeStateAsUpdate(docA));
        const readB = ReadDiagramFromCrdt(docB);
        expect(readB?.ID).toBe('icf-erd-crdt');
        expect(ReadEffectiveContentFromYDoc(docB, true)).toContain('Common: People');

        // Apply sparse pin operation cleanly
        const key = BuildBindingKey('Common: People', PERSON_ID);
        const applied = ApplyDiagramOperationsToCrdt(docB, [
            { Kind: 'UpsertBoundRecordPin', PageID: 'page_erd_1', OwnerID: 'grp_1', BindingKey: key, Position: { X: 180, Y: 220 } },
        ]);
        expect(applied.Applied).toBe(true);
        const diff = ComputeDiagramContentChanges(rawJson, ReadEffectiveContentFromYDoc(docB, true));
        expect(diff.ChangedNodeIDs.length).toBeGreaterThan(0);

        // Smuggling forbidden live row arrays in Metadata is rejected
        const smuggled = JSON.stringify({ ...erd, Metadata: { LiveFrame: [{ Salary: 999999 }] } });
        const badDoc = new Y.Doc();
        expect(PopulateDiagramCrdt(badDoc, smuggled)).toBe(false);
    });

    it('ProjectDiagramForFreeze masks ALL live cards/groups, omits annotations, and validates outer selectors strictly', () => {
        const liveDoc = createLiveOrgDiagram();
        const frozen = ProjectDiagramForFreeze(liveDoc, {
            SourceType: 'Diagram',
            SourceArtifactID: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
            SourceVersionID: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
            PageID: 'page_1',
            Appearance: 'dark',
        });

        const serialized = JSON.stringify(frozen);
        expect(serialized).not.toContain('SENTINEL_DEAL_AMOUNT_185000');
        expect(serialized).not.toContain('Executive Salaries Secret 410K');
        expect(serialized).not.toContain('SENTINEL_PRIVATE_ANNOTATION_NOTE');
        expect(serialized).not.toContain('99999999-9999-4999-8999-999999999999');
        expect(frozen.Scene.Nodes[0]!.Label).toBe(RESTRICTED_CARD_PLACEHOLDER_LABEL);
        expect(frozen.Scene.Groups[0]!.Label).toBe(RESTRICTED_CARD_PLACEHOLDER_LABEL);
        expect(frozen.Scene.Annotations).toEqual([]);

        // Valid selector verification passes
        const ok = ValidateFrozenDiagramScenePayload(serialized, {
            SourceType: 'Diagram',
            SourceArtifactID: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
            SourceVersionID: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
            PageID: 'page_1',
        });
        expect(ok.Valid).toBe(true);

        // Tampered outer version or page fails closed
        const wrongVer = ValidateFrozenDiagramScenePayload(serialized, {
            SourceType: 'Diagram',
            SourceArtifactID: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
            SourceVersionID: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
            PageID: 'page_1',
        });
        expect(wrongVer.Valid).toBe(false);

        const wrongPage = ValidateFrozenDiagramScenePayload(serialized, {
            SourceType: 'Diagram',
            SourceArtifactID: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
            SourceVersionID: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
            PageID: 'page_2',
        });
        expect(wrongPage.Valid).toBe(false);
    });

    it('H15/H16 regression: concurrent pins get deterministic non-colliding IDs, badge upsert creates handle, and AddErdEntities/InsertLive ops apply cleanly', () => {
        const baseDoc: DiagramDocument = {
            SchemaVersion: 2,
            ID: 'crdt_h15_h16',
            Pages: [{ ID: 'page_1', Name: 'Main', Order: 0 }],
            Layers: [{ ID: 'layer_1', PageID: 'page_1', Name: 'Main', Order: 0, Visible: true, Locked: false }],
            Groups: [
                {
                    ID: 'grp_org',
                    Kind: 'group',
                    Label: 'Org',
                    PageID: 'page_1',
                    LayerID: 'layer_1',
                    Position: { X: 20, Y: 20 },
                    Size: { Width: 600, Height: 400 },
                },
            ],
            Nodes: [],
            Edges: [],
        };

        const peerA = new Y.Doc();
        const peerB = new Y.Doc();
        expect(PopulateDiagramCrdt(peerA, ExportDiagramToJson(baseDoc, false))).toBe(true);
        Y.applyUpdate(peerB, Y.encodeStateAsUpdate(peerA));

        const keyA = BuildBindingKey('MJ_BizApps_Common: People', '11111111-1111-4111-8111-111111111111');
        const keyB = BuildBindingKey('MJ_BizApps_Common: People', '22222222-2222-4222-8222-222222222222');

        const resA = ApplyDiagramOperationsToCrdt(peerA, [
            { Kind: 'UpsertBoundRecordPin', PageID: 'page_1', OwnerID: 'grp_org', BindingKey: keyA, Position: { X: 100, Y: 120 } },
        ]);
        const resB = ApplyDiagramOperationsToCrdt(peerB, [
            { Kind: 'UpsertBoundRecordPin', PageID: 'page_1', OwnerID: 'grp_org', BindingKey: keyB, Position: { X: 400, Y: 120 } },
        ]);
        expect(resA.Applied).toBe(true);
        expect(resB.Applied).toBe(true);

        Y.applyUpdate(peerA, Y.encodeStateAsUpdate(peerB));
        const merged = ReadDiagramFromCrdt(peerA)!;
        const expectedIdA = CreateBoundRecordHandleId('page_1', 'grp_org', keyA);
        const expectedIdB = CreateBoundRecordHandleId('page_1', 'grp_org', keyB);
        expect(expectedIdA).not.toBe(expectedIdB);
        expect(merged.Nodes.some((n) => n.ID === expectedIdA)).toBe(true);
        expect(merged.Nodes.some((n) => n.ID === expectedIdB)).toBe(true);

        const keyC = BuildBindingKey('MJ_BizApps_Common: People', '33333333-3333-4333-8333-333333333333');
        const badgeRes = ApplyDiagramOperationsToCrdt(peerA, [
            { Kind: 'UpsertBoundRecordBadges', PageID: 'page_1', OwnerID: 'grp_org', BindingKey: keyC, Badges: ['Standards Chair'] },
        ]);
        expect(badgeRes.Applied).toBe(true);
        expect(badgeRes.Document?.Nodes.find((n) => n.BoundRecordHandle?.BindingKey === keyC)?.BoundRecordHandle?.Badges).toEqual(['Standards Chair']);

        const fields = [{ FieldID: 'f1', Name: 'ID', Type: 'uniqueidentifier', Ordinal: 1, Nullable: false, PrimaryKey: true }];
        const addErdRes = ApplyDiagramOperationsToCrdt(peerA, [
            {
                Kind: 'AddErdEntities',
                BaseRevision: 'v1',
                PageID: 'page_1',
                LayerID: 'layer_1',
                Additions: [
                    {
                        Binding: {
                            EntityID: '99999999-9999-4999-8999-999999999999',
                            EntityName: 'MoreCheese: Events',
                            SchemaName: 'morecheese_events',
                            CapturedAt: '2026-12-29T12:00:00Z',
                            FieldSignatureHash: ComputeErdFieldSignatureHash(fields),
                            FieldSelection: 'all',
                            VisibleFieldNames: ['ID'],
                            FieldOverrides: {},
                            Fields: fields,
                        },
                        Size: { Width: 248, Height: 160 },
                    },
                ],
                ForeignKeys: [],
            },
        ]);
        expect(addErdRes.Applied).toBe(true);
        expect(addErdRes.Document?.Nodes.some((n) => n.ErdBinding?.EntityName === 'MoreCheese: Events')).toBe(true);
    });

    it('H15 same-record convergence: concurrent pin and badge edits on the SAME record survive Yjs merge in both directions', () => {
        const baseDoc: DiagramDocument = {
            SchemaVersion: 2,
            ID: 'crdt_h15_same_record',
            Pages: [{ ID: 'page_1', Name: 'Main', Order: 0 }],
            Layers: [{ ID: 'layer_1', PageID: 'page_1', Name: 'Main', Order: 0, Visible: true, Locked: false }],
            Groups: [{ ID: 'grp_org', Kind: 'group', Label: 'Org', PageID: 'page_1', LayerID: 'layer_1', Position: { X: 20, Y: 20 }, Size: { Width: 600, Height: 400 } }],
            Nodes: [],
            Edges: [],
        };
        const peerA = new Y.Doc();
        const peerB = new Y.Doc();
        expect(PopulateDiagramCrdt(peerA, ExportDiagramToJson(baseDoc, false))).toBe(true);
        Y.applyUpdate(peerB, Y.encodeStateAsUpdate(peerA));

        const sharedKey = BuildBindingKey('MJ_BizApps_Common: People', '55555555-5555-4555-8555-555555555555');
        // Peer A pins the record; Peer B concurrently adds badges to the EXACT SAME record
        expect(ApplyDiagramOperationsToCrdt(peerA, [
            { Kind: 'UpsertBoundRecordPin', PageID: 'page_1', OwnerID: 'grp_org', BindingKey: sharedKey, Position: { X: 333, Y: 444 } },
        ]).Applied).toBe(true);
        expect(ApplyDiagramOperationsToCrdt(peerB, [
            { Kind: 'UpsertBoundRecordBadges', PageID: 'page_1', OwnerID: 'grp_org', BindingKey: sharedKey, Badges: ['Standards Chair', 'Jury'] },
        ]).Applied).toBe(true);

        // Sync both directions
        const updA = Y.encodeStateAsUpdate(peerA);
        const updB = Y.encodeStateAsUpdate(peerB);
        Y.applyUpdate(peerA, updB);
        Y.applyUpdate(peerB, updA);

        for (const peer of [peerA, peerB]) {
            const doc = ReadDiagramFromCrdt(peer)!;
            const handle = doc.Nodes.find((n) => n.BoundRecordHandle?.BindingKey === sharedKey)!;
            expect(handle.LayoutPin).toBe('user');
            expect(handle.Position).toEqual({ X: 333, Y: 444 });
            expect(handle.BoundRecordHandle?.Badges).toEqual(['Standards Chair', 'Jury']);
        }
    });
});
