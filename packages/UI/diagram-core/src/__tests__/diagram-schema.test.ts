import { describe, expect, it } from 'vitest';
import {
    CloneDiagramValue,
    DIAGRAM_JSON_TOKENS,
    ComputeDiagramPageFit,
    DiffDiagramDocuments,
    DiagramDocumentStore,
    DiagramHistoryStack,
    ExportDiagramToJson,
    ExportDiagramToMermaid,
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
    it('omits host callbacks and symbols in flow history but rejects them in native documents', () => {
        let called = false;
        const Data = { label: 'original', cb() {}, token: Symbol(), toJSON() { called = true; } };
        const snapshot = { Nodes: [{ ID: 'x', Data }], Connections: [] };
        const stack = new DiagramHistoryStack<typeof snapshot>();
        stack.Push(snapshot);
        Data.label = 'changed';
        expect(stack.Undo(snapshot)?.Nodes[0]?.Data).toEqual({ label: 'original' });
        expect(stack.Redo(snapshot)?.Nodes[0]?.Data).toEqual({ label: 'changed' });
        expect(() => CloneDiagramValue({ ...base, Metadata: Data })).toThrow(/expected JSON data/);
        const store = new DiagramDocumentStore(base);
        expect(() => store.AddNode({ ...node, ID: 'new', Data })).toThrow(/expected JSON data/);
        expect(store.CanUndo).toBe(false);
        expect(called).toBe(false);
    });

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

// §6.8 ERD persistence workload. Each schema occupies a 10 × 10 grid.
function expandedErd(): DiagramDocument {
    const Groups = Array.from({ length: 10 }, (_, schema) => ({
        ID: 'schema-' + schema, Kind: 'group' as const, Label: 'ICF ' + schema,
        Position: { X: schema * 3200, Y: 0 }, Size: { Width: 3100, Height: 4100 },
    }));
    const fields = Array.from({ length: 12 }, (_, row) => ({
        Name: 'Field' + row, Type: 'int', PK: row === 0, FK: row === 1,
    }));
    const Nodes: DiagramNode[] = Array.from({ length: 1000 }, (_, i) => {
        const schema = Groups[Math.floor(i / 100)]!;
        return {
            ID: 'table-' + i, Kind: 'table', Label: 'Table ' + i, GroupID: schema.ID,
            Position: { X: schema.Position.X + 40 + (i % 10) * 300, Y: 60 + Math.floor((i % 100) / 10) * 400 },
            Size: { Width: 220, Height: 325 },
            Ports: fields.flatMap(({ Name }, row) => (['left', 'right'] as const).map(Side => ({
                ID: Name + '-' + Side, Side, Direction: 'both' as const, OffsetRatio: (row + 1.5) / 13,
                Multiple: true, Disabled: false, Label: Name, Category: 'field',
            }))),
        };
    });
    const Edges: DiagramDocument['Edges'] = [];
    function connect(from: number, to: number, row = 1): void {
        Edges.push({
            ID: 'link-' + Edges.length, SourceNodeID: Nodes[from]!.ID, TargetNodeID: Nodes[to]!.ID,
            SourcePortID: 'Field' + row + '-right', TargetPortID: 'Field0-left',
            SourceCardinality: 'zero-or-many', TargetCardinality: 'one',
        });
    }
    for (let i = 0; i < 1000; i++) {
        const schema = Math.floor(i / 100) * 100;
        const next = schema + (i + 1) % 100;
        connect(i, next);
        if (i % 5 === 0) {
            connect(i, schema + (i + 10) % 100);
            connect(i, (i + 100) % 1000);
        }
        if (i % 20 === 0) {
            connect(i, next, 2);
            connect(i, i);
        }
    }
    const Entities = Object.fromEntries(Nodes.map(n => [n.ID, fields]));
    return { ID: 'icf', SchemaVersion: 2, Nodes, Groups, Edges, SemanticModel: { Kind: 'er', Entities } };
}

describe('native export boundaries', () => {
    it('encloses fractional callout bounds after rounding the SVG origin down', () => {
        const doc: DiagramDocument = {
            ...base, Nodes: [],
            Annotations: [{
                ID: 'note', PageID: 'page', LayerID: 'layer', Kind: 'callout', Text: 'Résumé 🧩',
                Position: { X: -0.4, Y: 0.5 }, Size: box.Size,
            }],
        };
        const svg = ExportDiagramToSvg(read(doc), { Padding: 0 });
        expect(svg).toContain('viewBox="-1 0 121 81"');
        expect(svg).toContain('Résumé 🧩');
    });

    it.each(['\u0000', '\u001f', '\ud800', '\udfff', '\ufffe', '\uffff'])(
        'preserves %j in native JSON and refuses to emit invalid XML',
        character => {
            const Label = 'Before' + character + 'after';
            const doc = ImportDiagramFromJson(ExportDiagramToJson({ ...base, Nodes: [{ ...node, Label }] }));
            expect(doc.Nodes[0]!.Label).toBe(Label);
            expect(() => ExportDiagramToSvg(doc)).toThrow(/XML/);
        },
    );

    it('exports only the visible Mermaid graph of the selected page, defaulting to the first by order', () => {
        const doc: DiagramDocument = {
            ...extended,
            Layers: [...extended.Layers!, { ...extended.Layers![0]!, ID: 'private', Visible: false }],
            Nodes: [
                ...extended.Nodes,
                { ...node, ID: 'secret', Label: 'Hidden data', LayerID: 'private' },
                { ...node, ID: 'public', Label: 'Second page', LayerID: 'back' },
            ],
            Edges: [
                ...extended.Edges,
                { ID: 'hidden', LayerID: 'private', SourceNodeID: 'A', TargetNodeID: 'page', Label: 'Hidden link' },
                { ID: 'cross', LayerID: 'front', SourceNodeID: 'A', TargetNodeID: 'secret', Label: 'Hidden endpoint' },
            ],
        };
        const front = ExportDiagramToMermaid(doc);
        expect(front).toContain('Résumé');
        expect(front).not.toMatch(/Hidden|Second page/);
        expect(ExportDiagramToMermaid(doc, 'other')).toBe('flowchart TD');
        doc.Layers = doc.Layers!.map(l => l.PageID === 'other' ? { ...l, Visible: true } : l);
        expect(ExportDiagramToMermaid(doc)).toBe(front);
        const back = ExportDiagramToMermaid(doc, 'other');
        expect(back).toContain('Second page');
        expect(back).not.toContain('Résumé');
        expect(() => ExportDiagramToMermaid(doc, 'missing')).toThrow(/Unknown diagram page/);
    });

    it('round trips 1000 expanded tables with 24000 ports, 1500 links and ER semantics', () => {
        const doc = expandedErd();
        const raw = ExportDiagramToJson(doc);
        expect(() => ImportDiagramFromJson(raw, 320_000)).toThrow(/token limit/);
        const store = new DiagramDocumentStore(ImportDiagramFromJson(raw));
        expect(store.Document.Edges).toHaveLength(1500);
        expect(store.Document.Nodes.flatMap(n => n.Ports)).toHaveLength(24000);
        expect(store.Document.SemanticModel).toEqual(doc.SemanticModel);
        expect(ExportDiagramToJson(store.Document)).toBe(raw);
        expect(ExportDiagramToMermaid(store.Document)).toContain('Table 999');
    });

    it('allows lower token limits on raw and upgraded inputs and refuses oversized edits atomically', () => {
        const raw = ExportDiagramToJson(base, false);
        // This fixture uses unescaped strings, integers and booleans.
        const tokens = raw.match(/"[^"]*"|[{}[\]]|\d+|true|false/g)!.length;
        expect(ExportDiagramToJson(ImportDiagramFromJson(raw, tokens), false, 2, tokens)).toBe(raw);
        const lower = tokens - 1;
        expect(() => ImportDiagramFromJson(raw, lower)).toThrow(/token limit/);
        expect(() => ImportDiagramFromJson(JSON.stringify(base), lower)).toThrow(/token limit/);
        expect(() => ExportDiagramToJson(base, false, 2, lower)).toThrow(/token limit/);
        expect(() => ExportDiagramToMermaid(base, undefined, lower)).toThrow(/token limit/);
        expect(() => ExportDiagramToSvg(base, { MaxTokens: lower })).toThrow(/token limit/);
        expect(ValidateDiagramDocument(base, lower)[0]?.Message).toContain('token limit');
        const store = new DiagramDocumentStore(base, undefined, tokens);
        expect(() => store.UpdateNode(node.ID, { Description: 'extra' })).toThrow(/limit/);
        expect(() => store.ReplaceDocument(extended)).toThrow(/limit/);
        expect(store.CanUndo).toBe(false);
        expect(ExportDiagramToJson(store.Document, false)).toBe(raw);
        for (const invalid of [0, 1.5, NaN, Infinity, DIAGRAM_JSON_TOKENS + 1]) {
            expect(() => ImportDiagramFromJson(raw, invalid)).toThrow(/invalid JSON token limit/);
        }
    });

    it('accepts a deep group chain and rejects a real cycle without changing history', () => {
        const store = new DiagramDocumentStore(base);
        for (let i = 0; i < 34; i++) {
            store.AddGroup({ ...box, ID: 'g' + i, Label: 'Group', Kind: 'group', ParentGroupID: i ? 'g' + (i - 1) : null });
        }
        expect(() => store.UpdateGroup('g0', { ParentGroupID: 'g33' })).toThrow(/cyclic/);
        expect(store.Document.Groups[0]?.ParentGroupID).toBeNull();
        expect(store.Undo()).toBe(true);
        expect(store.Document.Groups).toHaveLength(33);
    });
});

describe('extended graph', () => {
    it('exports authored cardinalities over canvas defaults without changing the stored markers', () => {
        const store = new DiagramDocumentStore({
            ...extended,
            Edges: [{ ID: 'e', SourceNodeID: 'A', TargetNodeID: 'page', StartMarker: 'none', EndMarker: 'arrow' }],
        });
        const original = ExportDiagramToSvg(store.Document);
        expect(original).not.toContain('marker-start=');
        expect(original).toContain('marker-end="url(#mj-exp-arrow)"');

        store.UpdateEdge('e', { SourceCardinality: 'one', TargetCardinality: 'zero-or-many' });
        const saved = ImportDiagramFromJson(ExportDiagramToJson(store.Document));
        expect(saved.Edges[0]).toMatchObject({ StartMarker: 'none', EndMarker: 'arrow' });
        const svg = ExportDiagramToSvg(saved);
        expect(svg).toContain('marker-end="url(#mj-exp-zero-or-many)"');
        expect(svg).toContain('marker-start="url(#mj-exp-one)"');

        store.UpdateEdge('e', { StartMarker: 'diamond', EndMarker: 'open-triangle' });
        const explicit = ExportDiagramToSvg(store.Document);
        expect(explicit).toContain('marker-start="url(#mj-exp-diamond)"');
        expect(explicit).toContain('marker-end="url(#mj-exp-open-triangle)"');
    });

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
        expect(store.Document.SemanticModel).toMatchObject({
            Participants: ['page'],
            Events: [{ Kind: 'note', AnnotationID: 'note' }],
        });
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

    it.each([true, false])('uses locked layers as layout obstacles only when visible (visible=%s)', Visible => {
        const fixed = { ...node, ID: 'bg', LayerID: 'fixed', Position: { X: 48, Y: 48 }, Locked: false };
        const store = new DiagramDocumentStore({
            ...base, Pages: extended.Pages,
            Layers: [extended.Layers![0]!, { ...extended.Layers![0]!, ID: 'fixed', Locked: true, Visible },
                { ...extended.Layers![1]!, Visible: true, Locked: false }],
            Nodes: [fixed, { ...node, ID: 'a' }, { ...node, ID: 'b' },
                { ...node, ID: 'c', LayerID: 'back' }, { ...node, ID: 'd', LayerID: 'back' }],
            Edges: [{ ID: 'link', SourceNodeID: 'a', TargetNodeID: 'b' }, { ID: 'other-link', SourceNodeID: 'c', TargetNodeID: 'd' }],
        });
        const original = CloneDiagramValue(store.Document);
        const preview = store.PreviewAutoLayout({ Direction: 'horizontal' });
        expect(preview.Nodes[0]).toStrictEqual(original.Nodes[0]);
        expect(preview.Nodes[3]!.Position).toEqual(fixed.Position);
        if (Visible) {
            for (const n of preview.Nodes.slice(1, 3)) {
                expect(n.Position.Y).toBeGreaterThanOrEqual(fixed.Position.Y + fixed.Size.Height);
            }
        } else {
            expect(preview.Nodes[1]!.Position).toEqual(fixed.Position);
        }
        store.ApplyAutoLayout({ Direction: 'horizontal' });
        expect(store.Document).toStrictEqual(preview);
        expect(store.Undo()).toBe(true);
        expect(store.Document).toStrictEqual(original);
    });

    it('previews the same independent page layouts as a commit without sharing state or recording history', () => {
        // Give both pages the same obstacle as well as the same editable graph.
        const store = new DiagramDocumentStore({
            ...extended,
            Layers: [
                ...extended.Layers!.map(layer => ({ ...layer, Locked: false })),
                { ...extended.Layers![0]!, ID: 'fixed', Locked: true },
                { ...extended.Layers![0]!, ID: 'second', PageID: 'other' },
                { ...extended.Layers![0]!, ID: 'second-fixed', PageID: 'other', Locked: true },
            ],
            Nodes: [
                ...extended.Nodes,
                { ...node, ID: 'locked', LayerID: 'fixed' },
                { ...node, ID: 'second-locked', LayerID: 'second-fixed' },
                { ...node, ID: 'copy', LayerID: 'second' },
                { ...node, ID: 'peer', LayerID: 'second' },
            ],
            Edges: [...extended.Edges, { ID: 'parallel', SourceNodeID: 'copy', TargetNodeID: 'peer' }],
        });
        const before = CloneDiagramValue(store.Document);
        const reasons: string[] = [];
        store.Subscribe(({ Reason }) => reasons.push(Reason));
        const proposed = store.PreviewAutoLayout({ Direction: 'horizontal' });
        const byID = (id: string) => proposed.Nodes.find(n => n.ID === id)!;
        expect(byID('locked').Position).toEqual(box.Position);
        expect(byID('second-locked').Position).toEqual(box.Position);
        expect(byID('A').Position.Y).toBeGreaterThanOrEqual(box.Size.Height);
        expect(byID('a').Position).toEqual(box.Position);
        expect(byID('A').Position).not.toEqual(extended.Nodes[1]!.Position);
        expect(byID('copy').Position).toEqual(byID('A').Position);
        expect(byID('peer').Position).toEqual(byID('page').Position);
        const expected = CloneDiagramValue(proposed);
        byID('locked').Position.X++;
        proposed.Annotations![0]!.Text = 'discarded';
        proposed.Layers![0]!.Name = 'discarded';
        expect(store.Document).toEqual(before);
        expect(store.CanUndo).toBe(false);
        expect(reasons).toEqual([]);
        store.ApplyAutoLayout({ Direction: 'horizontal' });
        expect(store.Document).toEqual(expected);
        expect(reasons).toEqual(['auto-layout']);
        expect(store.Undo()).toBe(true);
        expect(store.Document).toEqual(before);
        expect(store.CanUndo).toBe(false);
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
        const data = new Proxy(
            {
                toJSON() {
                    called = true;
                },
            },
            {},
        );
        expect(() => store.UpdateNode(node.ID, { Data: data })).toThrow();
        expect(store.CanUndo).toBe(false);
        expect(called).toBe(false);
    });
});

const group = { ...box, Kind: 'group' as const, ID: 'zone', Label: 'Zone' };
const legacyGraph = {
    ...base,
    Nodes: [
        { ...node, ID: 'b', GroupID: 'zone' },
        { ...node, ID: 'c' },
    ],
    Groups: [group],
    Edges: [{ ID: 'a', SourceNodeID: 'b', TargetNodeID: 'c' }],
};

describe('legacy upgrade and graph regressions', () => {
    it('paints equal-z groups behind connectors and nodes regardless of ID', () => {
        const svg = ExportDiagramToSvg(legacyGraph);
        expect(svg.match(/data-\w+-id="\w+"/g)).toEqual([
            'data-group-id="zone"',
            'data-edge-id="a"',
            'data-node-id="b"',
            'data-node-id="c"',
        ]);
    });

    it.each([
        'color-mix(in srgb, red 50%, blue)',
        'var(--a, var(--b))',
        'var(--a, rgb(1,2,3))',
        'var(--a, white)',
        'hsl(210deg 50% 50%)',
        'oklch(0.7 0.1 200)',
        'color(display-p3 1 0 0)',
        'rgba(var(--x), 0.5)',
        'rgb(var(--r) var(--g) var(--b) / var(--a, 0.5))',
        'rgba(var(--rgb, 0, 118, 182), 0.5)',
        'hsl(var(--h, 210deg), 50%, 50%)',
        'color(display-p3 var(--rgb) / 0.5)',
        'light-dark(#fff,#000)',
        'light-dark(rgba(var(--x), 0.5), color-mix(in srgb, 40% red, blue))',
        'color-mix(in srgb, 40% red, blue)',
        'color-mix(in oklch longer hue, 40% var(--a, #fff), var(--b) 60%)',
        '',
    ])('upgrades CSS color %s', (AccentColor) => {
        const legacy = { ...base, SchemaVersion: 1, Nodes: [{ ...node, AccentColor }] };
        const unversioned = { ...base, Nodes: [{ ...node, AccentColor }] };
        const store = new DiagramDocumentStore(legacy);
        expect(read(store.Document).Nodes[0]?.AccentColor).toBe(AccentColor || undefined);
        expect(read(unversioned).Nodes[0]?.AccentColor).toBe(AccentColor || undefined);
        expect(ValidateDiagramDocument(unversioned)).toEqual([]);
        if (AccentColor) {
            const v2 = read({ ...base, SchemaVersion: 2, Nodes: [{ ...node, AccentColor }] });
            expect(ImportDiagramFromJson(ExportDiagramToJson(v2)).Nodes[0]?.AccentColor).toBe(AccentColor);
            expect(ExportDiagramToSvg(store.Document)).toContain(AccentColor);
        } else {
            expect(() => ExportDiagramToSvg(store.Document)).not.toThrow();
        }
    });

    it.each([
        'url(x)',
        'var(--a, url(x))',
        'red;stroke:black',
        'red{}',
        'var(--a))',
        'rgb(1 2 3',
        'rgba(var(--x, url(x)), 0.5)',
        'rgba(var(--x), )',
        'rgba(var(--x)var(--y), 0.5)',
        'rgba(1, 2)',
        'rgba(1, 2, 3, 4, 5)',
        'rgba(var(--x), 1, 2, 3, 4)',
        'light-dark(#fff)',
        'light-dark(#fff, url(x))',
        'light-dark(#fff, #000) + light-dark(#fff, #000)',
        'color-mix(in srgb, 40% red 60%, blue)',
        'color-mix(in srgb, 40%, blue)',
        'color-mix(in srgb, 40% url(x), blue)',
        'var(--a, #fff) + var(--b)',
        'color(display-p3 1 0)',
        'color(1 0 0 0)',
    ])(
        'drops unsupported legacy colors with a warning while rejecting %s in v2',
        (AccentColor) => {
            const input = { ...base, Nodes: [{ ...node, AccentColor }] };
            expect(read(input).Nodes[0]?.AccentColor).toBeUndefined();
            expect(ValidateDiagramDocument(input)).toMatchObject([
                { Severity: 'warning', Code: 'invalid-property', Path: '$.Nodes[0].AccentColor', ElementID: node.ID },
            ]);
            expect(() => read({ ...input, SchemaVersion: 2 })).toThrow(/color/);
        },
    );

    it('reports warning paths for dropped legacy colors across nodes, badges, edges and groups', () => {
        const legacy = {
            ...legacyGraph,
            Nodes: [
                { ...legacyGraph.Nodes[0]!, AccentColor: 'url(a)', Badges: [{ Label: 'Risk', Value: 'High', Color: 'url(b)' }] },
                legacyGraph.Nodes[1]!,
            ],
            Groups: [{ ...legacyGraph.Groups[0]!, AccentColor: 'url(c)' }],
            Edges: [{ ...legacyGraph.Edges[0]!, Color: 'url(d)' }],
        };
        const issues = ValidateDiagramDocument(legacy);
        expect(issues).toMatchObject([
            { Severity: 'warning', Code: 'invalid-property', Path: '$.Nodes[0].AccentColor', ElementID: 'b' },
            { Severity: 'warning', Code: 'invalid-property', Path: '$.Nodes[0].Badges[0].Color', ElementID: 'b' },
            { Severity: 'warning', Code: 'invalid-property', Path: '$.Groups[0].AccentColor', ElementID: 'zone' },
            { Severity: 'warning', Code: 'invalid-property', Path: '$.Edges[0].Color', ElementID: 'a' },
        ]);
        const upgraded = read(legacy);
        expect(upgraded.Nodes[0]?.AccentColor).toBeUndefined();
        expect(upgraded.Nodes[0]?.Badges?.[0]?.Color).toBeUndefined();
        expect(upgraded.Edges[0]?.Color).toBeUndefined();
        expect(upgraded.Groups[0]?.AccentColor).toBeUndefined();
    });

    it.each([1, undefined])('repairs cross-kind IDs and ignores extra legacy fields in version %s', (SchemaVersion) => {
        const input = {
            ...legacyGraph,
            SchemaVersion,
            Extra: true,
            Nodes: [{ ...node, ID: 'zone', GroupID: 'zone', Extra: 1 }],
            Edges: [{ ID: 'zone', SourceNodeID: 'zone', TargetNodeID: 'zone' }],
        };
        const doc = read(input);
        expect(doc).not.toHaveProperty('Extra');
        expect(doc.Nodes[0]).not.toHaveProperty('Extra');
        expect(doc.Nodes[0]?.GroupID).toBe(doc.Groups[0]?.ID);
        expect(doc.Edges[0]?.SourceNodeID).toBe('zone');
        expect(new Set([doc.Nodes[0]?.ID, doc.Edges[0]?.ID, doc.Groups[0]?.ID]).size).toBe(3);
        expect(read(input)).toEqual(doc);
        expect(read(CloneDiagramValue(input))).toEqual(doc);
        expect(() => read({ ...input, SchemaVersion: 2 })).toThrow(/Extra/);
    });

    it('reserves original names and remaps typed legacy references only', () => {
        const input = {
            ...legacyGraph,
            Nodes: [{ ...node, ID: 'zone', GroupID: 'zone' }],
            Groups: [
                { ...group, ParentGroupID: 'group-1' },
                { ...group, ID: 'group-1' },
            ],
            Edges: [{ ID: 'zone', SourceNodeID: 'zone', TargetNodeID: 'zone' }],
            Metadata: { GroupID: 'zone' },
            SemanticModel: { Kind: 'sequence', Participants: ['zone'], Events: [{ Kind: 'call', EdgeID: 'zone' }] },
        };
        const doc = read(input);
        expect(doc.Nodes[0]?.GroupID).toBe('group-2');
        expect(doc.SemanticModel).toMatchObject({ Events: [{ EdgeID: doc.Edges[0]?.ID }] });
        expect(doc.Metadata).toEqual(input.Metadata);
        expect(() => read({ ...input, Groups: [group, group] })).toThrow(/duplicate/);
    });

    it('accepts literal parameters and identifies disallowed names and values', () => {
        const query = (Parameters: object) =>
            read({ ...base, Nodes: [{ ...node, Card: { Kind: 'SavedQuery', QueryID: 'q', Display: 'table', Parameters } }] });
        const literals = {
            Description: "O'Brien",
            SubscriptionType: 'Gold',
            TranscriptID: 1,
            Email: 'a@b.c',
            Path: 'a/b',
            Blank: '',
            Label: 'Drop Ship',
        };
        expect(query(literals).Nodes[0]?.Card).toMatchObject({ Parameters: literals });
        for (const key of ['UserPassword', 'access_token', 'api-key', 'RedirectURL', 'SQLText'])
            expect(() => query({ [key]: 'x' })).toThrow('Parameters.' + key);
        for (const value of ['javascript:run()', 'https://example.com', 'x\n', 'SELECT * FROM Users'])
            expect(() => query({ Description: value })).toThrow('Parameters.Description');
    });

    it.each<[string, string | number]>([
        ['Region', 'Exec Team'], ['Title', 'Execute Plan'], ['Category', 'Data: EMEA'],
        ['Name', 'Select items from list'], ['TokenCount', 40], ['QueryDate', '2026-12-28'],
    ])('round trips the saved-query filter %s=%s through history', (key, value) => {
        const Parameters = { [key]: value };
        const store = new DiagramDocumentStore(base);
        store.UpdateNode(node.ID, { Card: { Kind: 'SavedQuery', QueryID: 'q', Display: 'table', Parameters } });
        store.Undo();
        store.Redo();
        const saved = ImportDiagramFromJson(ExportDiagramToJson(store.Document));
        expect(saved.Nodes[0]?.Card).toMatchObject({ Parameters });
    });

    it.each([
        { Token: 'private' }, { RefreshToken: 'private' }, { Query: 'private' }, { RawQuery: 'private' },
        { Region: '  Data:text/plain,hello' }, { Region: 'exec dbo.GetUsers' }, { Region: 'EXECUTE GetUsers @ID=1' },
        { Region: 'SELECT name, id FROM users' }, { Region: 'select id from dbo.Users where active=1' },
        { Region: 'select name from users' }, { Region: 'exec(@sql)' }, { AccessTokenValue: 'private' },
        { Region: 'SELECT password FROM list' }, { RefreshTokenPayload: 'private' },
    ])('rejects sensitive keys, active content and SQL in filters %j', (Parameters) => {
        const Card = { Kind: 'SavedQuery', QueryID: 'q', Display: 'table', Parameters };
        expect(() => read({ ...base, Nodes: [{ ...node, Card }] })).toThrow('Parameters.');
    });

    it('reports simultaneous geometry, ID, cycle and reference defects on their elements', () => {
        const issues = ValidateDiagramDocument({
            ...legacyGraph,
            SchemaVersion: 2,
            Nodes: [node, { ...node, GroupID: 'missing', Size: { Width: 0, Height: -1 } }],
            Groups: [{ ...group, ParentGroupID: group.ID }],
        });
        expect(issues.map((i) => [i.ElementID, i.Code, i.Path])).toEqual(
            expect.arrayContaining([
                ['page', 'invalid-geometry', '$.Nodes[1].Size.Width'],
                ['page', 'invalid-geometry', '$.Nodes[1].Size.Height'],
                ['page', 'duplicate-id', '$.Nodes[1].ID'],
                ['page', 'dangling-group-reference', '$.Nodes[1].GroupID'],
                ['zone', 'cyclic-group-hierarchy', '$.Groups[0].ParentGroupID'],
                ['a', 'dangling-edge-endpoint', '$.Edges[0].Source'],
                ['a', 'dangling-edge-endpoint', '$.Edges[0].Target'],
            ]),
        );
    });

    it('round trips 9000 nodes and rejects an over-budget mutation before committing', () => {
        const Nodes = Array.from({ length: 9000 }, (_, i) => ({ ...node, ID: String(i) }));
        const store = new DiagramDocumentStore({ ...base, Nodes });
        expect(ImportDiagramFromJson(ExportDiagramToJson(store.Document)).Nodes).toHaveLength(Nodes.length);
        expect(() => store.UpdateNode('0', { Data: { large: Array(150000).fill(0) } })).toThrow(/limit/);
        expect(store.CanUndo).toBe(false);
    });
});

describe('implicit placement and mixed moves', () => {
    const main = extended.Layers![0]!;
    const doc = {
        ...base,
        Pages: extended.Pages,
        Layers: [{ ...main, Order: -1, ID: 'locked', Locked: true }, main, { ...main, ID: 'second', PageID: 'other' }],
        Groups: [{ ...group, LayerID: 'second' }],
    };

    const layers = [...doc.Layers, { ...main, ID: 'hidden', Visible: false }, { ...main, ID: 'target', Order: 2 }];
    const nodes = ['locked', 'hidden', 'target'].map(LayerID => ({ ...node, ID: LayerID + '-node', LayerID }));

    it.each([
        ['locked', 'target', 'target'], ['hidden', 'target', 'target'],
        ['target', 'locked', 'target'], ['locked', 'hidden', 'front'],
    ])('places a connector from %s to %s on %s', (source, target, layer) => {
        const store = new DiagramDocumentStore({ ...doc, Layers: layers, Nodes: nodes });
        const edge = { ID: 'e', SourceNodeID: source + '-node', TargetNodeID: target + '-node' };
        store.AddEdge(edge);
        expect(store.Document.Edges[0]).toMatchObject({ PageID: 'main', LayerID: layer });
        store.Undo();
        expect(store.Document.Edges).toEqual([]);
        expect(() => store.AddEdge({ ...edge, LayerID: 'locked' })).toThrow(/locked/);
        expect(store.CanRedo).toBe(true);
    });

    it('limits select-all and deletion to visible, unlocked layers across all element kinds', () => {
        const store = new DiagramDocumentStore({
            ...doc, Layers: layers, Nodes: nodes,
            Groups: nodes.map(n => ({ ...group, ID: n.ID + '-group', LayerID: n.LayerID })),
            Annotations: nodes.map(n => ({ ...box, ...placement, ID: n.ID + '-note', LayerID: n.LayerID, Kind: 'sticky', Text: n.ID })),
            Edges: nodes.map(n => ({ ID: n.ID + '-edge', LayerID: n.LayerID, SourceNodeID: n.ID, TargetNodeID: n.ID })),
        });
        const before = store.Document;
        store.SelectAll();
        expect(store.Selection).toEqual({
            NodeIDs: ['target-node'], GroupIDs: ['target-node-group'],
            EdgeIDs: ['target-node-edge'], AnnotationIDs: ['target-node-note'],
        });
        store.RemoveElements(store.Selection);
        for (const kind of ['Nodes', 'Edges', 'Groups', 'Annotations'] as const)
            expect(store.Document[kind]).toEqual(before[kind]!.slice(0, 2));
        store.Undo();
        expect(store.Document).toEqual(before);
    });

    it.each(['locked', 'hidden'])('preserves endpoints and anchors referenced from a %s layer', (LayerID) => {
        const store = new DiagramDocumentStore({
            ...doc, Layers: layers, Nodes: [...nodes, node, { ...node, ID: 'free' }],
            Edges: [{ ID: 'link', LayerID, SourceNodeID: 'target-node', TargetNodeID: 'locked-node' }],
            Annotations: [{ ...box, ...placement, ID: 'note', LayerID, Kind: 'sticky', Text: 'review',
                Anchor: { Kind: 'node', PageID: 'main', ElementID: node.ID } }],
        });
        store.SelectAll();
        store.RemoveElements(store.Selection);
        expect(store.Document.Nodes.map(n => n.ID)).toEqual([...nodes.map(n => n.ID), node.ID]);
        expect(store.Document.Edges).toHaveLength(1);
        expect(store.Document.Annotations![0]?.Anchor).toMatchObject({ ElementID: node.ID });
    });

    it('keeps an edge and both endpoints when a locked callout references the edge', () => {
        const store = new DiagramDocumentStore({
            ...doc, Groups: [], Nodes: [node, { ...node, ID: 'other-node' }],
            Edges: [{ ID: 'link', SourceNodeID: node.ID, TargetNodeID: 'other-node' }],
            Annotations: [{ ...box, PageID: 'main', ID: 'note', LayerID: 'locked', Kind: 'callout', Text: 'review',
                Anchor: { Kind: 'edge', PageID: 'main', ElementID: 'link' } }],
        });
        store.SelectAll();
        store.RemoveElements(store.Selection);
        expect(store.Document.Edges).toHaveLength(1);
        expect(store.Document.Nodes).toHaveLength(2);
        expect(store.CanUndo).toBe(false);
    });

    it('drops stale selections on visibility changes and excludes protected internal edges from copy', () => {
        const store = new DiagramDocumentStore({
            ...doc, Layers: layers, Groups: [], Nodes: [node, { ...node, ID: 'other-node' }],
            Edges: [{ ID: 'link', LayerID: 'hidden', SourceNodeID: node.ID, TargetNodeID: 'other-node' }],
        });
        store.SelectAll();
        expect(store.CopySelection()?.Edges).toEqual([]);
        const updated = structuredClone(store.Document);
        updated.Layers!.find(layer => layer.ID === main.ID)!.Visible = false;
        store.ReplaceDocument(updated);
        expect(store.Selection.NodeIDs).toEqual([]);
    });

    it('auto-sizes only groups on editable layers in one undo step', () => {
        const Groups = [{ ...group, ID: 'fixed', LayerID: 'locked' }, { ...group, ID: 'free', ...placement }];
        const Nodes = Groups.map(g => ({ ...node, LayerID: g.LayerID, ID: g.ID + '-child', GroupID: g.ID }));
        const store = new DiagramDocumentStore({ ...doc, Groups, Nodes });
        const before = store.Document.Groups;
        store.AutoSizeGroups();
        expect(store.Document.Groups[0]).toEqual(before[0]);
        expect(store.Document.Groups[1]?.Size).not.toEqual(before[1]?.Size);
        store.Undo();
        expect(store.Document.Groups).toEqual(before);
    });

    it('defaults to an editable layer, inherits group scope and rebinds page-only patches', () => {
        const store = new DiagramDocumentStore(doc);
        store.AddNode({ ...node, ID: 'free' });
        store.AddNode({ ...node, ID: 'child', GroupID: group.ID });
        expect(store.Document.Nodes.at(-2)).toMatchObject(placement);
        expect(store.Document.Nodes.at(-1)).toMatchObject({ PageID: 'other', LayerID: 'second' });
        store.UpdateNode('free', { PageID: 'other' });
        expect(store.Document.Nodes.at(-2)?.LayerID).toBe('second');
    });

    it.each([false, true])('skips layer locks during moves with history %s', (recordHistory) => {
        const store = new DiagramDocumentStore({
            ...doc,
            Nodes: [
                { ...node, LayerID: 'locked' },
                { ...node, ID: 'free', ...placement },
            ],
            Groups: [
                { ...group, LayerID: 'locked' },
                { ...group, ID: 'open', ...placement },
            ],
        });
        const moved = { X: 10, Y: 20 };
        const positions = new Map(['page', 'free', 'zone', 'open'].map((id) => [id, moved]));
        store.MoveNodes(positions, recordHistory);
        expect(store.Document.Nodes.map((n) => n.Position)).toEqual([box.Position, moved]);
        store.MoveGroups(positions, positions, recordHistory);
        expect(store.Document.Groups.map((g) => g.Position)).toEqual([box.Position, moved]);
        expect(store.CanUndo).toBe(recordHistory);
    });
});

describe('document boundary regressions', () => {
    const bottom = { ...node, ID: 'z', Label: 'Bottom' };
    const top = { ...node, ID: 'a', Label: 'Top' };

    it.each(['legacy', 'insert'])('preserves overlapping nodes in %s paint order', mode => {
        const legacy = { ...base, SchemaVersion: 1, Nodes: [bottom, top] };
        const store = new DiagramDocumentStore({ ...base, Nodes: [bottom] });
        store.AddNode(top);
        const doc = mode === 'legacy' ? legacy : store.Document;
        const saved = ImportDiagramFromJson(ExportDiagramToJson(doc));
        expect(saved.Nodes.map(n => n.ID)).toEqual(['z', 'a']);
        expect(saved.Nodes[1]!.ZIndex).toBeGreaterThan(saved.Nodes[0]!.ZIndex ?? 0);
        const svg = ExportDiagramToSvg(doc);
        expect(svg.indexOf('>Bottom<')).toBeLessThan(svg.indexOf('>Top<'));
    });

    it('keeps later insertions behind higher paint categories', () => {
        const store = new DiagramDocumentStore({ ...base, Nodes: [bottom, top] });
        for (const ID of ['z', 'b', 'a']) {
            store.AddGroup({ ...group, ID: 'group-' + ID });
            store.AddEdge({ ID: 'edge-' + ID, SourceNodeID: 'z', TargetNodeID: 'a' });
        }
        const saved = read(store.Document);
        expect(saved.Groups.map(g => g.ID)).toEqual(['group-z', 'group-b', 'group-a']);
        expect(saved.Edges.map(e => e.ID)).toEqual(['edge-z', 'edge-b', 'edge-a']);
        expect(ExportDiagramToSvg(saved).match(/data-(group|edge|node)-id/g)).toEqual([
            'data-group-id', 'data-group-id', 'data-group-id',
            'data-edge-id', 'data-edge-id', 'data-edge-id', 'data-node-id', 'data-node-id',
        ]);
    });

    it('rebinds clipboard placements and anchors before proposing or committing a paste', () => {
        const source = structuredClone(extended);
        source.Nodes.pop();
        source.Groups = [{ ...box, ...placement, ID: 'g', Kind: 'group', Label: 'Group' }];
        source.Nodes[0]!.GroupID = 'g';
        source.Annotations!.push({ ...source.Annotations![0]!, ID: 'canvas',
            Anchor: { Kind: 'canvas', PageID: 'main', Point: box.Position } });
        const store = new DiagramDocumentStore(source);
        store.SelectAll();
        store.CopySelection();
        store.ReplaceDocument({ ...base, ID: 'destination', Pages: [{ ID: 'p2', Order: 0, Name: 'Target' }],
            Layers: [{ ID: 'l2', PageID: 'p2', Order: 0, Name: 'Layer', Visible: true, Locked: false }] });
        const preview = store.PreviewPaste()!;
        expect(store.Document.Nodes).toHaveLength(1);
        expect(store.PasteClipboard().NodeIDs).toHaveLength(2);
        for (const doc of [preview.Document, store.Document]) {
            expect(ValidateDiagramDocument(doc)).toEqual([]);
            for (const item of [...doc.Nodes, ...doc.Edges, ...doc.Groups, ...doc.Annotations!]) {
                expect(item).toMatchObject({ PageID: 'p2', LayerID: 'l2' });
            }
            expect(doc.Annotations!.map(a => a.Anchor?.PageID)).toEqual(['p2', 'p2']);
            expect(doc.Nodes.some(n => n.TargetPageID)).toBe(false);
        }
    });

    it('declines paste without an editable destination and retains the clipboard', () => {
        const store = new DiagramDocumentStore(base);
        store.SelectAll();
        store.CopySelection();
        const target = read(base);
        target.Layers![0]!.Locked = true;
        store.ReplaceDocument(target);
        expect(store.PreviewPaste()).toBeNull();
        expect(store.PasteClipboard().NodeIDs).toEqual([]);
        expect(store.CanUndo).toBe(false);
        expect(store.HasClipboard).toBe(true);
    });

    it('reports each non-finite coordinate or dimension with its element and path', () => {
        const issues = ValidateDiagramDocument({ ...base, Nodes: [
            { ...bottom, Position: { X: NaN, Y: 0 } }, { ...top, Size: { Width: Infinity, Height: -1 } },
        ] });
        expect(issues).toMatchObject([
            { Code: 'invalid-geometry', Path: '$.Nodes[0].Position.X', ElementID: 'z' },
            { Code: 'invalid-geometry', Path: '$.Nodes[1].Size.Width', ElementID: 'a' },
            { Code: 'invalid-geometry', Path: '$.Nodes[1].Size.Height', ElementID: 'a' },
        ]);
        expect(ValidateDiagramDocument({ ...base, Metadata: { nested: [Infinity] } })[0]?.Path).toBe('$.Metadata.nested[0]');
    });
});

describe('authored stacking', () => {
    const a = { ...node, ID: 'a', Label: 'A' };
    const b = { ...node, ID: 'b', Label: 'B' };
    const graph = { ...base, Nodes: [a, b], Groups: [{ ...group, ID: 'group-z' }] };
    const painted = (doc: DiagramDocument) =>
        Array.from(ExportDiagramToSvg(read(doc)).matchAll(/data-\w+-id="([^"]+)"/g), match => match[1]);

    it('retains synthesized stacking across host replacements, history and explicit resets', () => {
        const host = read({ ...base, SchemaVersion: 2, Nodes: [{ ...a, ZIndex: 5 }, { ...b, ZIndex: 7 }] });
        const store = new DiagramDocumentStore(host);
        const replace = () => store.ReplaceDocument(host, { PreserveHistory: true, RecordInHistory: true });
        const order = ['a', 'b', 'added'];
        host.Nodes.push({ ...node, ID: 'added' });
        replace();
        expect(store.Document.Nodes.map(n => n.ZIndex)).toEqual([5, 7, 8]);
        host.Nodes[0]!.Position.X++;
        replace();
        replace();
        expect(host.Nodes[2]!.ZIndex).toBeUndefined();
        expect(store.Document.Nodes.map(n => n.ZIndex)).toEqual([5, 7, 8]);
        expect(painted(store.Document)).toEqual(order);
        expect(read(store.Document).Nodes.map(n => n.ID)).toEqual(order);
        expect(store.Undo()).toBe(true);
        expect(store.Document.Nodes[0]!.Position.X).toBe(0);
        expect(painted(store.Document)).toEqual(order);
        expect(store.Redo()).toBe(true);
        expect(painted(store.Document)).toEqual(order);
        host.Nodes[2]!.ZIndex = 0;
        replace();
        expect(painted(store.Document)).toEqual(['added', 'a', 'b']);
        store.UpdateNode('b', { ZIndex: undefined });
        expect(store.Document.Nodes[1]!.ZIndex).toBeUndefined();
    });

    it('limits retained ranks to the same document, layer and element, including on undo', () => {
        const uuid = 'aabbccdd-0000-1111-2222-333344445555';
        const doc = read({ ...base, SchemaVersion: 2, Pages: extended.Pages, Layers: extended.Layers,
            Nodes: [{ ...node, ID: uuid, ...placement }] });
        const store = new DiagramDocumentStore(doc);
        store.UpdateNode(uuid, { ZIndex: 9 });
        store.ReplaceDocument({ ...doc, Nodes: [{ ...doc.Nodes[0]!, ID: uuid.toUpperCase() }] }, { PreserveHistory: true });
        expect(store.Document.Nodes[0]!.ZIndex).toBe(9);
        store.ApplyControlledHistoryTransition('undo', doc);
        expect(store.Document.Nodes[0]!.ZIndex).toBeUndefined();
        store.ApplyControlledHistoryTransition('redo', store.PeekRedoDocument()!);
        expect(store.Document.Nodes[0]!.ZIndex).toBe(9);
        store.ReplaceDocument({ ...doc, Nodes: [{ ...doc.Nodes[0]!, PageID: 'other', LayerID: 'back' }] });
        expect(store.Document.Nodes[0]!.ZIndex).toBeUndefined();
        store.ReplaceDocument({ ...doc, Nodes: [{ ...doc.Nodes[0]!, ZIndex: 7 }] });
        store.ReplaceDocument({ ...doc, ID: 'another' });
        expect(store.Document.Nodes[0]!.ZIndex).toBeUndefined();
    });

    it.each([['a', 5], ['b', -1]] as const)('keeps %s at z=%i in order across a group insertion', (ID, ZIndex) => {
        const store = new DiagramDocumentStore(graph);
        store.UpdateNode(ID, { ZIndex });
        const before = painted(store.Document);
        store.AddGroup({ ...group, ID: 'group-b' });
        expect(painted(store.Document).filter(id => id !== 'group-b')).toEqual(before);
        expect(store.Document.Nodes.find(n => n.ID === ID)?.ZIndex).toBe(ZIndex);
    });

    it('keeps annotations in effective order when inserting a node', () => {
        const note = { ...placement, ...box, Kind: 'sticky' as const, Text: 'Note' };
        const store = new DiagramDocumentStore({ ...base, SchemaVersion: 2, Pages: extended.Pages, Layers: extended.Layers,
            Nodes: [{ ...b, ...placement }], Annotations: [{ ...note, ID: 'n1', ZIndex: 5 }, { ...note, ID: 'n2' }] });
        store.AddNode({ ...a, ...placement });
        expect(painted(store.Document)).toEqual(['b', 'a', 'n2', 'n1']);
    });

    it('keeps negative legacy node ranks above groups and edges while preserving v2 stacking', () => {
        const input = { ...graph, Nodes: [a, { ...b, GroupID: 'group-z', ZIndex: -1 }],
            Edges: [{ ID: 'e', SourceNodeID: 'a', TargetNodeID: 'b' }] };
        expect(painted({ ...input, SchemaVersion: 1 })).toEqual(['group-z', 'e', 'b', 'a']);
        expect(painted({ ...input, SchemaVersion: 2 })).toEqual(['b', 'group-z', 'e', 'a']);
    });

    it('upgrades legacy nodes using zero for an absent z-index', () => {
        expect(painted({ ...graph, SchemaVersion: 1, Nodes: [{ ...a, ZIndex: 5 }, b] })).toEqual(['group-z', 'b', 'a']);
    });

    it('pastes a sticky behind a node and a group in front, above the existing stack', () => {
        const store = new DiagramDocumentStore({ ...base, SchemaVersion: 2, Pages: extended.Pages, Layers: extended.Layers,
            Nodes: [{ ...a, ...placement, ZIndex: 1 }], Groups: [{ ...group, ...placement, ID: 'g', ZIndex: 2 }],
            Annotations: [{ ...placement, ...box, Kind: 'sticky', ID: 'note', Text: 'Behind', ZIndex: 0 }] });
        store.SelectAll();
        store.CopySelection();
        const pasted = store.PasteClipboard();
        expect(painted(store.Document)).toEqual(['note', 'a', 'g', pasted.AnnotationIDs![0], pasted.NodeIDs[0], pasted.GroupIDs[0]]);
        store.Undo();
        expect(painted(store.Document)).toEqual(['note', 'a', 'g']);
    });

    it('retains source layer order when pasting onto one replacement layer', () => {
        const store = new DiagramDocumentStore({ ...base, SchemaVersion: 2, Pages: [extended.Pages![0]!],
            Layers: ['lower', 'upper'].map((ID, Order) => ({ ...extended.Layers![0]!, PageID: 'other', ID, Order })),
            Nodes: [{ ...a, LayerID: 'lower', ZIndex: 9 }, { ...b, LayerID: 'upper', ZIndex: -2 }] });
        store.SelectAll();
        store.CopySelection();
        store.ReplaceDocument({ ...base, ID: 'target', Nodes: [{ ...node, ZIndex: 100 }] });
        store.PasteClipboard();
        expect(read(store.Document).Nodes.map(n => n.Label)).toEqual([node.Label, 'A', 'B']);
    });

    it('preserves canonical ties across paste even when IDs and array order disagree', () => {
        const store = new DiagramDocumentStore({ ...base, SchemaVersion: 2, Nodes: [b, a] });
        store.SelectAll();
        store.CopySelection();
        store.PasteClipboard();
        expect(read(store.Document).Nodes.map(n => n.Label)).toEqual(['A', 'B', 'A', 'B']);
    });

    it('pastes overlapping nodes in source paint order above existing nodes', () => {
        const store = new DiagramDocumentStore({ ...base, SchemaVersion: 2, Nodes: [{ ...a, ZIndex: 3 }, { ...b, ZIndex: 1 }] });
        store.SelectAll();
        store.CopySelection();
        store.PasteClipboard();
        expect(read(store.Document).Nodes.map(n => n.Label)).toEqual(['B', 'A', 'B', 'A']);
    });
});

describe('inert legacy fields', () => {
    it.each([
        ['Edges', 'StrokeWidth', 0], ['Edges', 'StrokeWidth', -1],
        ['Edges', 'SourcePortID', ''], ['Edges', 'TargetPortID', ''],
        ['Nodes', 'GroupID', ''], ['Groups', 'ParentGroupID', ''],
    ] as const)('drops %s[0].%s = %j only on a private legacy copy', (collection, key, value) => {
        const doc = { ...structuredClone(legacyGraph), SchemaVersion: 1 };
        Object.assign(doc[collection][0]!, { [key]: value });
        expect(read(doc)[collection][0]).not.toHaveProperty(key);
        expect(new DiagramDocumentStore(doc).Document[collection][0]).not.toHaveProperty(key);
        expect(doc[collection][0]).toHaveProperty(key, value);
        expect(() => read({ ...doc, SchemaVersion: 2 })).toThrow(key);
    });
});

describe('semantic member and card names', () => {
    const card = { Kind: 'EntityView', ViewID: 'view-1', EntityName: 'Orders', Display: 'kpi' } as const;

    it.each(['\x00', '\x1f', '\x7f'])('rejects embedded control character %j in members and display names', (control) => {
        const name = 'Order' + control + 'ID';
        const semantic = { Kind: 'class', Classes: { page: [{ Name: name }] }, Relationships: {} };
        expect(() => read({ ...base, SemanticModel: semantic })).toThrow('Classes.page[0].Name');
        expect(() => read({ ...base, Nodes: [{ ...node, Card: { ...card, EntityName: name } }] })).toThrow('Card.EntityName');
        expect(() => read({ ...base, Nodes: [{ ...node, Card: { ...card, ValueField: name } }] })).toThrow('Card.ValueField');
    });

    it.each(['User Profile: Settings', 'Metadata: X', 'Customer Data: EMEA'])('round-trips card names containing %s', (name) => {
        const store = new DiagramDocumentStore(base);
        const namedCard = { ...card, EntityName: name, ValueField: name };
        store.AddNode({ ...node, ID: 'orders', Kind: 'card', Card: namedCard });
        const saved = ImportDiagramFromJson(ExportDiagramToJson(store.Document));
        expect(saved.Nodes.find(n => n.ID === 'orders')?.Card).toEqual(namedCard);
    });

    it.each(['  JavaScript:alert(1)', 'data:text/plain,x', 'https://example.org', 'Field <script>'])(
        'rejects leading schemes and markup in card names (%s)',
        (name) => {
            expect(() => read({ ...base, Nodes: [{ ...node, Card: { ...card, EntityName: name } }] })).toThrow('Card.EntityName');
            expect(() => read({ ...base, Nodes: [{ ...node, Card: { ...card, ValueField: name } }] })).toThrow('Card.ValueField');
        },
    );
});

describe('PR1-S03 Cycle 6 review regressions (F-1..F-4)', () => {
    it('round-trips class members named constructor and ER fields named prototype (F-1)', () => {
        const classDoc = ImportDiagramFromJson(JSON.stringify({
            SchemaVersion: 2,
            ID: 'class-ctor-doc',
            Nodes: [{ ID: 'a', Label: 'Widget', Position: { X: 0, Y: 0 }, Size: { Width: 160, Height: 80 } }],
            Edges: [],
            Groups: [],
            SemanticModel: {
                Kind: 'class',
                Classes: { a: [{ Name: 'constructor', Method: true }, { Name: 'prototype', Type: 'object' }] },
                Relationships: {},
            },
        }));
        const reClass = ImportDiagramFromJson(ExportDiagramToJson(classDoc));
        expect(reClass.SemanticModel?.Kind).toBe('class');
        if (reClass.SemanticModel?.Kind === 'class') {
            expect(reClass.SemanticModel.Classes.a!.map(m => m.Name)).toEqual(['constructor', 'prototype']);
        }

        const erDoc = ImportDiagramFromJson(JSON.stringify({
            SchemaVersion: 2,
            ID: 'er-proto-doc',
            Nodes: [{ ID: 'e1', Label: 'Specimen', Position: { X: 0, Y: 0 }, Size: { Width: 160, Height: 80 } }],
            Edges: [],
            Groups: [],
            SemanticModel: {
                Kind: 'er',
                Entities: { e1: [{ Name: 'prototype', Type: 'constructor', PK: true }] },
            },
        }));
        const reEr = ImportDiagramFromJson(ExportDiagramToJson(erDoc));
        expect(reEr.SemanticModel?.Kind).toBe('er');
        if (reEr.SemanticModel?.Kind === 'er') {
            expect(reEr.SemanticModel.Entities.e1![0]?.Name).toBe('prototype');
        }
    });

    it('upgrades legacy v1 and unversioned documents with null Ports or Groups while keeping v2 strict (F-2)', () => {
        for (const extra of [{}, { SchemaVersion: 1 }]) {
            const upgraded = ImportDiagramFromJson(JSON.stringify({
                ...extra,
                ID: 'legacy-nulls',
                Nodes: [{ ID: 'n1', Label: 'Step', Position: { X: 10, Y: 20 }, Size: { Width: 140, Height: 60 }, Ports: null }],
                Edges: [],
                Groups: null,
            }));
            expect(upgraded.SchemaVersion).toBe(2);
            expect(upgraded.Groups).toEqual([]);
            expect(upgraded.Nodes[0]?.Ports).toEqual([]);
        }
        expect(() => ImportDiagramFromJson(JSON.stringify({
            SchemaVersion: 2,
            ID: 'strict-nulls',
            Nodes: [{ ID: 'n1', Label: 'Step', Position: { X: 10, Y: 20 }, Size: { Width: 140, Height: 60 }, Ports: null }],
            Edges: [],
            Groups: [],
        }))).toThrow();
    });

    it('accepts MJ CSS custom property tokens in Page BackgroundToken while rejecting URLs and CSS expressions (F-3)', () => {
        const doc = ImportDiagramFromJson(JSON.stringify({
            SchemaVersion: 2,
            ID: 'page-token-doc',
            Pages: [{ ID: 'p1', Name: 'Main', Order: 0, BackgroundToken: '--mj-bg-canvas' }],
            Layers: [{ ID: 'l1', Name: 'Base', PageID: 'p1', Order: 0, Visible: true, Locked: false }],
            Nodes: [],
            Edges: [],
            Groups: [],
        }));
        expect(ImportDiagramFromJson(ExportDiagramToJson(doc)).Pages?.[0]?.BackgroundToken).toBe('--mj-bg-canvas');
        expect(() => ImportDiagramFromJson(JSON.stringify({
            SchemaVersion: 2,
            ID: 'bad-token-doc',
            Pages: [{ ID: 'p1', Name: 'Main', Order: 0, BackgroundToken: 'url(javascript:alert(1))' }],
            Layers: [{ ID: 'l1', Name: 'Base', PageID: 'p1', Order: 0, Visible: true, Locked: false }],
            Nodes: [],
            Edges: [],
            Groups: [],
        }))).toThrow();
    });

    it('accepts custom EntityName punctuation on EntityView cards while still rejecting markup/schemes (F-4)', () => {
        const doc = ImportDiagramFromJson(JSON.stringify({
            SchemaVersion: 2,
            ID: 'card-punct-doc',
            Nodes: [{
                ID: 'n1',
                Label: 'KPI',
                Kind: 'process',
                Position: { X: 0, Y: 0 },
                Size: { Width: 220, Height: 120 },
                Card: { Kind: 'EntityView', ViewID: 'view-1', EntityName: 'Sales & Marketing (EMEA)', Display: 'kpi', ValueField: 'Net Revenue / Q4' },
            }],
            Edges: [],
            Groups: [],
        }));
        expect(doc.Nodes[0]?.Card?.Kind).toBe('EntityView');
        expect(() => ImportDiagramFromJson(JSON.stringify({
            SchemaVersion: 2,
            ID: 'card-xss-doc',
            Nodes: [{
                ID: 'n1',
                Label: 'KPI',
                Kind: 'process',
                Position: { X: 0, Y: 0 },
                Size: { Width: 220, Height: 120 },
                Card: { Kind: 'EntityView', ViewID: 'view-1', EntityName: '<script>alert(1)</script>', Display: 'kpi' },
            }],
            Edges: [],
            Groups: [],
        }))).toThrow();
    });
});

describe('semantic clipboard', () => {
    const roundTrip = (store: DiagramDocumentStore) => ImportDiagramFromJson(ExportDiagramToJson(store.Document)).SemanticModel;

    it('copies only selected ER columns, isolates previews and restores them on redo', () => {
        const id = 'ABCD1234-1111-2222-3333-444444444444';
        const columns = [{ Name: 'ID', Type: 'int', PK: true }];
        const selected = { [id.toLowerCase()]: columns };
        const store = new DiagramDocumentStore({ ...base, Nodes: [node, { ...node, ID: id }],
            SemanticModel: { Kind: 'er', Entities: { ...selected, page: [] } } });
        store.Select({ NodeIDs: [id.toLowerCase()] });
        const clipboard = store.CopySelection()!;
        expect(clipboard).toMatchObject({ SemanticModel: { Kind: 'er', Entities: selected } });
        const before = roundTrip(store);
        const preview = store.PreviewPaste()!;
        expect(preview.Document.SemanticModel).toMatchObject({ Entities: { [preview.Selection.NodeIDs[0]!]: columns } });
        expect(roundTrip(store)).toEqual(before);
        const pasted = store.PasteClipboard();
        const after = { Kind: 'er', Entities: { ...selected, page: [], [pasted.NodeIDs[0]!]: columns } };
        expect(roundTrip(store)).toEqual(after);
        expect(store.Undo()).toBe(true);
        expect(roundTrip(store)).toEqual(before);
        expect(store.Redo()).toBe(true);
        expect(roundTrip(store)).toEqual(after);
    });

    it('pastes class members and internal relationships together across documents of the same kind', () => {
        const members = [{ Name: 'run', Method: true, Visibility: '+' as const }];
        const store = new DiagramDocumentStore({ ...extended, SemanticModel: {
            Kind: 'class', Classes: { A: members, page: [] }, Relationships: { e: 'inheritance' },
        } });
        store.SelectAll();
        store.CopySelection();
        const target = { Kind: 'class' as const, Classes: { page: [] }, Relationships: {} };
        store.ReplaceDocument({ ...base, ID: 'other-doc', SemanticModel: target });
        const { NodeIDs, EdgeIDs } = store.PasteClipboard();
        expect(roundTrip(store)).toEqual({ Kind: 'class', Classes: { page: [], [NodeIDs[0]!]: members, [NodeIDs[1]!]: [] },
            Relationships: { [EdgeIDs[0]!]: 'inheritance' } });
        expect(store.Undo()).toBe(true);
        expect(roundTrip(store)).toEqual(target);
        store.ReplaceDocument({ ...base, SemanticModel: { Kind: 'er', Entities: {} } });
        store.PasteClipboard();
        expect(roundTrip(store)).toEqual({ Kind: 'er', Entities: {} });
    });

    it('remaps composite state parents and transitions and detaches an unselected parent', () => {
        const store = new DiagramDocumentStore({ ...extended, SemanticModel: {
            Kind: 'state', States: { A: { Kind: 'composite' }, page: { Kind: 'choice', ParentID: 'A' } }, Transitions: ['e'],
        } });
        store.SelectAll();
        store.CopySelection();
        const { NodeIDs, EdgeIDs } = store.PasteClipboard();
        expect(roundTrip(store)).toMatchObject({ States: { [NodeIDs[0]!]: { Kind: 'composite' },
            [NodeIDs[1]!]: { Kind: 'choice', ParentID: NodeIDs[0] } }, Transitions: ['e', EdgeIDs[0]] });
        store.Select({ NodeIDs: ['page'] });
        store.CopySelection();
        const child = store.PasteClipboard().NodeIDs[0]!;
        const model = roundTrip(store);
        expect(model?.Kind === 'state' && model.States[child]).toEqual({ Kind: 'choice' });
    });

    it('preserves flowchart group directions', () => {
        const store = new DiagramDocumentStore({ ...base, Groups: [group],
            SemanticModel: { Kind: 'flowchart', Directions: { zone: 'LR' } } });
        store.Select({ GroupIDs: ['zone'] });
        store.CopySelection();
        const pasted = store.PasteClipboard().GroupIDs[0]!;
        expect(roundTrip(store)).toEqual({ Kind: 'flowchart', Directions: { zone: 'LR', [pasted]: 'LR' } });
    });

    it('copies sequence control fragments only with the full sequence', () => {
        const store = new DiagramDocumentStore({ ...extended, SemanticModel: {
            Kind: 'sequence', Participants: ['page', 'A'], Events: [
                { Kind: 'loop', Label: 'Repeat' }, { Kind: 'call', EdgeID: 'e' },
                { Kind: 'note', AnnotationID: 'note' }, { Kind: 'end' },
            ],
        } });
        store.Select({ NodeIDs: ['page', 'A'] });
        expect(store.CopySelection()?.SemanticModel).toEqual({
            Kind: 'sequence', Participants: ['page', 'A'], Events: [{ Kind: 'call', EdgeID: 'e' }],
        });
        store.SelectAll();
        store.CopySelection();
        const { EdgeIDs, AnnotationIDs } = store.PasteClipboard();
        const model = roundTrip(store);
        expect(model?.Kind === 'sequence' && model.Events.slice(4)).toEqual([
            { Kind: 'loop', Label: 'Repeat' }, { Kind: 'call', EdgeID: EdgeIDs[0] },
            { Kind: 'note', AnnotationID: AnnotationIDs![0] }, { Kind: 'end' },
        ]);
    });

    it('appends sequence participants and message and note events in authored order', () => {
        const store = new DiagramDocumentStore(extended);
        store.SelectAll();
        store.CopySelection();
        const { NodeIDs, EdgeIDs, AnnotationIDs } = store.PasteClipboard();
        expect(roundTrip(store)).toEqual({
            Kind: 'sequence', Participants: ['page', 'A', NodeIDs[1], NodeIDs[0]],
            Events: [{ Kind: 'call', EdgeID: 'e' }, { Kind: 'note', AnnotationID: 'note' },
                { Kind: 'call', EdgeID: EdgeIDs[0] }, { Kind: 'note', AnnotationID: AnnotationIDs![0] }],
        });
    });

    it('creates a matching semantic model when pasting semantic elements into a blank document', () => {
        const blank: DiagramDocument = { ID: 'blank-target', Direction: 'vertical', Nodes: [], Edges: [], Groups: [] };
        const columns = [{ Name: 'ID', Type: 'int', PK: true }];
        const erStore = new DiagramDocumentStore({
            ...base,
            Nodes: [node, { ...node, ID: 'plain' }],
            SemanticModel: { Kind: 'er', Entities: { page: columns } },
        });
        // Pasting a node with no semantic entries leaves a blank document untyped.
        erStore.Select({ NodeIDs: ['plain'] });
        erStore.CopySelection();
        erStore.ReplaceDocument(blank);
        erStore.PasteClipboard();
        expect(roundTrip(erStore)).toBeUndefined();

        // Pasting a semantic ER node into a blank document creates an ER model with only the remapped entry.
        erStore.ReplaceDocument({
            ...base,
            Nodes: [node, { ...node, ID: 'plain' }],
            SemanticModel: { Kind: 'er', Entities: { page: columns } },
        });
        erStore.Select({ NodeIDs: ['page'] });
        erStore.CopySelection();
        erStore.ReplaceDocument(blank);
        const preview = erStore.PreviewPaste()!;
        expect(preview.Document.SemanticModel).toEqual({
            Kind: 'er',
            Entities: { [preview.Selection.NodeIDs[0]!]: columns },
        });
        expect(roundTrip(erStore)).toBeUndefined();
        const pastedEr = erStore.PasteClipboard();
        expect(roundTrip(erStore)).toEqual({ Kind: 'er', Entities: { [pastedEr.NodeIDs[0]!]: columns } });
        expect(erStore.Undo()).toBe(true);
        expect(roundTrip(erStore)).toBeUndefined();
        expect(erStore.Redo()).toBe(true);
        expect(roundTrip(erStore)).toEqual({ Kind: 'er', Entities: { [pastedEr.NodeIDs[0]!]: columns } });

        // Class and state models also materialize with remapped IDs when pasted into a blank document.
        const members = [{ Name: 'run', Method: true, Visibility: '+' as const }];
        const classStore = new DiagramDocumentStore({
            ...extended,
            SemanticModel: { Kind: 'class', Classes: { A: members, page: [] }, Relationships: { e: 'inheritance' } },
        });
        classStore.SelectAll();
        classStore.CopySelection();
        classStore.ReplaceDocument(blank);
        const pastedClass = classStore.PasteClipboard();
        expect(roundTrip(classStore)).toEqual({
            Kind: 'class',
            Classes: { [pastedClass.NodeIDs[0]!]: members, [pastedClass.NodeIDs[1]!]: [] },
            Relationships: { [pastedClass.EdgeIDs[0]!]: 'inheritance' },
        });

        const stateStore = new DiagramDocumentStore({
            ...extended,
            SemanticModel: {
                Kind: 'state',
                States: { A: { Kind: 'composite' }, page: { Kind: 'choice', ParentID: 'A' } },
                Transitions: ['e'],
            },
        });
        stateStore.SelectAll();
        stateStore.CopySelection();
        stateStore.ReplaceDocument(blank);
        const pastedState = stateStore.PasteClipboard();
        expect(roundTrip(stateStore)).toEqual({
            Kind: 'state',
            States: {
                [pastedState.NodeIDs[0]!]: { Kind: 'composite' },
                [pastedState.NodeIDs[1]!]: { Kind: 'choice', ParentID: pastedState.NodeIDs[0] },
            },
            Transitions: [pastedState.EdgeIDs[0]],
        });
    });
});
