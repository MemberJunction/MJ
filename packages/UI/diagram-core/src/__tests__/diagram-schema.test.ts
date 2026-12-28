import { describe, expect, it } from 'vitest';
import {
    ComputeDiagramPageFit,
    DiffDiagramDocuments,
    DiagramDocumentStore,
    ExportDiagramToJson,
    ExportDiagramToSvg,
    ImportDiagramFromJson,
    ValidateDiagramDocument,
    type DiagramDocument,
    type DiagramNode,
} from '../index.js';

const box = { Position: { X: 0, Y: 0 }, Size: { Width: 120, Height: 80 } };
const node: DiagramNode = { ...box, ID: 'page', Label: 'Résumé', Kind: 'process', Ports: [] };
const base: DiagramDocument = { ID: 'd', Direction: 'vertical', Nodes: [node], Groups: [], Edges: [] };
const read = (doc: object) => ImportDiagramFromJson(JSON.stringify(doc));

describe('native diagram persistence', () => {
    it.each([undefined, 1])('upgrades %s privately and writes a version refused by the previous reader', (SchemaVersion) => {
        const legacy = { ...base, SchemaVersion, Metadata: { extension: [true, null, { nested: 1 }] } };
        const saved = ExportDiagramToJson(legacy);
        const upgraded = ImportDiagramFromJson(saved);
        expect(upgraded.SchemaVersion).toBe(2);
        expect(() => ExportDiagramToJson(upgraded, false, 1)).toThrow(/downgrade/);
        expect(upgraded.Direction).toBe('vertical');
        expect(upgraded.Metadata).toEqual(legacy.Metadata);
        expect(upgraded.Pages![0]!.ID).not.toBe(node.ID);
        expect(upgraded.Nodes[0]!.LayerID).toBe(upgraded.Layers![0]!.ID);
        expect(node).not.toHaveProperty('LayerID');
        expect(ExportDiagramToJson(upgraded)).toBe(saved);
    });

    it('checks version before fields and refuses to overwrite future snapshots', () => {
        expect(() => read({ SchemaVersion: 3, Nodes: null })).toThrow(/version/i);
        const future = { ...base, SchemaVersion: 3 };
        expect(() => ExportDiagramToJson(future)).toThrow(/version/i);
        const store = new DiagramDocumentStore(base);
        store.UpdateNode(node.ID, { Label: 'updated' });
        expect(() => store.ReplaceDocument(future)).toThrow(/version/i);
        expect(store.Undo()).toBe(true);
        expect(store.Document.Nodes[0]!.Label).toBe(node.Label);
    });
});

const placement = { PageID: 'main', LayerID: 'front' };
const extended: DiagramDocument = {
    ...base,
    SchemaVersion: 2,
    Description: 'A two-page diagram',
    Preset: 'sequence',
    Theme: { Appearance: 'dark', PresetID: 'brand', Tokens: { Accent: '#1264ab' } },
    Pages: [
        { ID: 'other', Order: 2, Name: 'Notes' },
        { ID: 'main', Order: 1, Name: 'Overview', Size: box.Size },
    ],
    Layers: [
        { PageID: 'main', ID: 'front', Name: 'Primary', Visible: true, Locked: false, Order: 0 },
        { PageID: 'other', ID: 'back', Name: 'Private', Visible: false, Locked: true, Order: 1 },
    ],
    Nodes: [
        { ...node, ...placement, Kind: 'page-reference', TargetPageID: 'other', ZIndex: 2 },
        {
            ...node,
            ...placement,
            ID: 'A',
            Kind: 'card',
            Position: { X: 250, Y: 60 },
            ZIndex: 1,
            Card: { Kind: 'SavedQuery', QueryID: 'private-query', Parameters: { Year: 2026, Active: true }, Display: 'table' },
        },
        { ...node, ID: 'a', PageID: 'other', LayerID: 'back', Label: 'Hidden node' },
    ],
    Edges: [
        {
            ID: 'e',
            SourceNodeID: 'A',
            TargetNodeID: 'page',
            SourcePortID: 'A-left',
            SourceCardinality: 'zero-or-one',
            TargetCardinality: 'one-or-many',
            Waypoints: [{ X: 145, Y: 80 }],
        },
    ],
    Annotations: [
        {
            ...placement,
            ...box,
            ID: 'note',
            Kind: 'callout',
            Text: 'Do <this>',
            Tone: 'info',
            Anchor: { Kind: 'node', ElementID: 'A', PageID: 'main' },
            Card: { Kind: 'Artifact', ArtifactID: 'file', Display: 'link' },
        },
    ],
    SemanticModel: {
        Kind: 'sequence',
        Participants: ['page', 'A'],
        Events: [
            { Kind: 'call', EdgeID: 'e' },
            { Kind: 'note', AnnotationID: 'note' },
        ],
    },
};

describe('extended graph', () => {
    it('keeps all authored fields while normalizing order and inherited placements', () => {
        const doc = read(extended);
        expect(doc).toMatchObject({
            ...extended,
            Pages: extended.Pages!.slice().reverse(),
            Nodes: [extended.Nodes[2], extended.Nodes[1], extended.Nodes[0]],
        });
        expect(doc.Edges[0]).toMatchObject(placement);
        expect(ImportDiagramFromJson(ExportDiagramToJson(doc))).toEqual(doc);
        const svg = ExportDiagramToSvg(doc);
        expect(svg).toContain('marker-start="url(#mj-exp-zero-or-one)"');
        expect(svg).toContain('marker-end="url(#mj-exp-one-or-many)"');
        expect(svg).toContain('Do &lt;this&gt;');
        expect(svg).not.toMatch(/Hidden node|private-query|2026/);
        expect(ExportDiagramToSvg(doc, { PageID: 'other' })).not.toContain('data-node-id');
    });

    it('deep-clones, remaps notes on paste and repairs references in one undo unit', () => {
        const input = read(extended);
        const store = new DiagramDocumentStore(input);
        input.Annotations![0]!.Text = 'changed';
        store.Select({ NodeIDs: ['A'], AnnotationIDs: ['note'] });
        store.CopySelection();
        const selection = store.PasteClipboard();
        expect(store.Document.Annotations!.at(-1)).toMatchObject({ Text: 'Do <this>', Anchor: { ElementID: selection.NodeIDs[0] } });
        expect(store.Undo()).toBe(true);
        store.RemoveElements({ NodeIDs: ['A'] });
        expect(store.Document.Edges).toEqual([]);
        expect(store.Document.Annotations![0]!.Anchor).toBeUndefined();
        expect(store.Document.SemanticModel).toMatchObject({ Participants: ['page'], Events: [{ Kind: 'note', AnnotationID: 'note' }] });
        expect(store.Undo()).toBe(true);
        expect(store.Document).toEqual(read(extended));
        expect(store.Redo()).toBe(true);
        expect(read(store.Document)).toEqual(store.Document);
    });

    it('rejects source and destination layer locks without recording a mutation', () => {
        const store = new DiagramDocumentStore(extended);
        expect(() => store.UpdateNode('a', { Label: 'new' })).toThrow(/locked/);
        expect(() => store.UpdateNode('page', { LayerID: 'back', PageID: 'other' })).toThrow();
        expect(store.CanUndo).toBe(false);
        store.ApplyAutoLayout();
        expect(store.Document.Nodes.find((n) => n.ID === 'a')).toEqual(extended.Nodes[2]);
    });

    it.each([
        { Kind: 'er', Entities: { A: [{ Name: 'id', Type: 'int', PK: true }] } },
        { Kind: 'class', Classes: { A: [{ Name: 'Get', Method: true, Visibility: '+' }] }, Relationships: { e: 'inheritance' } },
        { Kind: 'flowchart', Directions: {} },
        { Kind: 'state', States: { A: { Kind: 'composite' }, page: { Kind: 'choice', ParentID: 'A' } }, Transitions: ['e'] },
    ])('round-trips $Kind semantics', (SemanticModel) => {
        const doc = read({ ...extended, SemanticModel });
        expect(ImportDiagramFromJson(ExportDiagramToJson(doc)).SemanticModel).toEqual(SemanticModel);
    });

    it('fits notes only on their visible page and compares extensions without exposing values', () => {
        const changed = read(extended);
        changed.Annotations![0]!.Position.X = 800;
        changed.Title = 'new title';
        expect(ComputeDiagramPageFit(changed, 'main', 500, 300)!.Scale).toBeLessThan(
            ComputeDiagramPageFit(extended, 'main', 500, 300)!.Scale,
        );
        expect(ComputeDiagramPageFit(changed, 'other', 500, 300)).toBeNull();
        expect(DiffDiagramDocuments(extended, changed)).toEqual({
            Added: [],
            Removed: [],
            Changed: ['note'],
            DocumentChanged: true,
        });
    });

    it('refuses invalid placements, anchors, memberships, missing ports and cycles', () => {
        const group = { ...box, ...placement, ID: 'g', Kind: 'group', Label: 'g' };
        for (const patch of [
            { Layers: [] },
            { Pages: [] },
            { Layers: extended.Layers!.slice(0, 1) },
            { Edges: [{ ...extended.Edges[0], TargetNodeID: 'a' }] },
            { Edges: [{ ...extended.Edges[0], TargetPortID: 'missing' }] },
            { Groups: [{ ...group, ParentGroupID: 'g' }] },
            { Groups: [{ ...group, ParentGroupID: 'missing' }] },
            { Groups: [{ ...group, ID: 'A' }] },
            { Groups: [group], Nodes: [...extended.Nodes, { ...node, ID: 'bad', PageID: 'other', LayerID: 'back', GroupID: 'g' }] },
            { Annotations: [{ ...extended.Annotations![0], Anchor: { Kind: 'edge', ElementID: 'A', PageID: 'main' } }] },
            { SemanticModel: { Kind: 'sequence', Participants: ['missing'], Events: [] } },
        ])
            expect(() => read({ ...extended, ...patch })).toThrow();
    });

    it('canonicalizes UUID-derived ports but keeps opaque case', () => {
        const uuid = 'BF2303B9-9913-4F02-AEB7-74DDD1B44365';
        const port = { ID: uuid + '-Out', Direction: 'output', Side: 'right' };
        const edge = { ID: 'e', SourceNodeID: uuid.toLowerCase(), TargetNodeID: uuid, SourcePortID: uuid.toLowerCase() + '-Out' };
        const doc = { ...base, Nodes: [{ ...node, ID: uuid, Ports: [port] }], Edges: [edge] };
        expect(read(doc).Edges[0]).toMatchObject(edge);
        expect(() => read({ ...doc, Edges: [{ ...edge, SourcePortID: port.ID.toLowerCase() }] })).toThrow(/port/);
        expect(() => read({ ...doc, Nodes: [...doc.Nodes, { ...node, ID: uuid.toLowerCase() }] })).toThrow(/duplicate/);
    });

    it('reports nested paths and blocks non-reference card contents and transient fields', () => {
        for (const Card of [
            { Kind: 'SavedQuery', QueryID: 'q', Display: 'table', Results: [] },
            { Kind: 'SavedQuery', QueryID: 'q', Display: 'table', Parameters: { Password: 'private' } },
            { Kind: 'SavedQuery', QueryID: 'q', Display: 'table', Parameters: { P: 'https://example.com' } },
            { Kind: 'Artifact', ArtifactID: 'javascript:alert(1)', Display: 'link' },
        ])
            expect(() => read({ ...base, Nodes: [{ ...node, Card }] })).toThrow(/Nodes\[0\].Card/);
        expect(() => read({ ...base, Viewport: {} })).toThrow(/Viewport/);
        expect(ValidateDiagramDocument({ ...base, Nodes: [{ ...node, Size: { Width: 0, Height: 1 } }] })[0]).toMatchObject({
            Code: 'invalid-geometry',
            Path: '$.Nodes[0].Size.Width',
        });
    });

    it('bounds and checks opaque JSON without executing or disclosing it', () => {
        for (const payload of [
            '{"a":1,"\\u0061":2}',
            '{"nested":[{"__proto__":1}]}',
            '{"x":1e999}',
            '{"x":' + '['.repeat(129) + ']'.repeat(129) + '}',
            '{"x":{"constructor":2}}',
        ]) {
            expect(() => ImportDiagramFromJson(`{"ID":"d","Nodes":[],"Edges":[],"Metadata":${payload}}`)).toThrow();
        }
        let called = false;
        expect(() =>
            ExportDiagramToJson({
                ...base,
                Metadata: {
                    toJSON() {
                        called = true;
                    },
                },
            }),
        ).toThrow();
        const store = new DiagramDocumentStore(base);
        const data = new Proxy({ toJSON() { called = true; } }, {});
        expect(() => store.UpdateNode(node.ID, { Data: data })).toThrow();
        expect(store.CanUndo).toBe(false);
        expect(called).toBe(false);
    });
});
