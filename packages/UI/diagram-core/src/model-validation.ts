import {
    DIAGRAM_JSON_DEPTH,
    DIAGRAM_JSON_TOKENS,
    CopyDiagramData,
    UpgradeImplicitPlacement,
    DiagramModelError,
    FailDiagramValidation as fail,
    CanonicalDiagramKey,
    DiagramIdMap,
    DiagramIdSet,
    DiagramIdsEqual,
} from './ids.js';
import { GetEffectiveNodePorts } from './routing.js';
import { DIAGRAM_SCHEMA_VERSION, type DiagramDocument, type DiagramValidationIssue, type DiagramPlacement } from './types.js';

// Native JSON shares the depth and event envelope of the structured import parsers.
// A single document gets the same memory allowance as one unpacked Office part.
const MAX_BYTES = 24 * 1024 * 1024;
const MAX_ELEMENTS = 10_000; // Geometry budget before routing or layout.
const unsafe = new Set(['__proto__', 'constructor', 'prototype']);

function checkBytes(raw: string): void {
    let bytes = 0;
    for (const c of raw) {
        const cp = c.codePointAt(0)!;
        bytes += cp <= 127 ? 1 : cp <= 2047 ? 2 : cp <= 65535 ? 3 : 4;
        if (bytes > MAX_BYTES) fail('$', 'JSON byte limit exceeded');
    }
}

/** Preflight before JSON.parse loses duplicate keys or allocates nested objects.
 * JSON.parse remains responsible for syntax. Never echo input in diagnostics. */
function preflight(raw: string): void {
    checkBytes(raw);
    const stack: Set<string>[] = [];
    let tokens = 0;
    // Scan quoted strings once even on malformed, truncated input.
    for (let i = 0; i < raw.length; i++) {
        const c = raw[i]!;
        if (/[\s,:]/.test(c)) continue;
        if (++tokens > DIAGRAM_JSON_TOKENS) fail('$', 'JSON token limit exceeded');
        if (c === '{' || c === '[') {
            if (stack.length >= DIAGRAM_JSON_DEPTH) fail('$', 'JSON depth limit exceeded');
            stack.push(new Set());
        } else if (c === '}' || c === ']') stack.pop();
        else if (c === '"') {
            const start = i;
            while (++i < raw.length && raw[i] !== '"') if (raw[i] === '\\') i++;
            const end = i + 1;
            while (i + 1 < raw.length && /\s/.test(raw[i + 1]!)) i++;
            if (raw[i + 1] !== ':') continue;
            const key: string = JSON.parse(raw.slice(start, end));
            const keys = stack.at(-1);
            if (keys?.has(key)) fail('$', 'duplicate JSON key at offset ' + start);
            keys?.add(key);
        } else {
            while (i + 1 < raw.length && /[a-zA-Z0-9.+-]/.test(raw[i + 1]!)) i++;
        }
    }
}

export function ParseDiagramJson(raw: string): DiagramDocument {
    try {
        preflight(raw);
        return NormalizeDiagramDocument(JSON.parse(raw), true);
    } catch (error) {
        if (error instanceof SyntaxError) fail('$', 'Invalid diagram JSON');
        throw error;
    }
}

type Fields = Record<string, unknown>;
type Check = (value: unknown, path: string) => void;
function record(value: unknown): value is Fields {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function shape(required: Record<string, Check>, optional: Record<string, Check> = {}): Check {
    return (value, path) => {
        if (!record(value)) fail(path, 'expected object');
        for (const key of Object.keys(value)) {
            if (!Object.hasOwn(required, key) && !Object.hasOwn(optional, key)) fail(path + '.' + key, 'unsupported property');
            (required[key] ?? optional[key])!(value[key], path + '.' + key);
        }
        for (const key of Object.keys(required)) if (!Object.hasOwn(value, key)) fail(path + '.' + key, 'missing property');
    };
}

function list(check: Check): Check {
    return (value, path) => {
        if (!Array.isArray(value)) fail(path, 'expected array');
        value.forEach((item, i) => check(item, path + '[' + i + ']'));
    };
}

function one(...values: string[]): Check {
    return (v, p) => {
        if (typeof v !== 'string' || !values.includes(v)) fail(p);
    };
}

function tagged(variants: Record<string, Check>): Check {
    return (v, p) => {
        if (!record(v) || typeof v.Kind !== 'string' || !Object.hasOwn(variants, v.Kind)) fail(p + '.Kind');
        variants[v.Kind]!(v, p);
    };
}

const text: Check = (v, p) => {
    if (typeof v !== 'string') fail(p);
};
const nonEmpty: Check = (v, p) => {
    if (typeof v !== 'string' || !v.trim()) fail(p);
};
const id: Check = (v, p) => {
    if (typeof v !== 'string' || !v.trim() || unsafe.has(v.trim()) || /[\x00-\x1f]/.test(v)) fail(p, 'invalid identifier');
};
const nullableID: Check = (v, p) => {
    if (v !== null) id(v, p);
};
const bool: Check = (v, p) => {
    if (typeof v !== 'boolean') fail(p);
};
const finite: Check = (v, p) => {
    if (!Number.isFinite(v)) fail(p, 'expected finite number', 'invalid-geometry');
};
const positive: Check = (v, p) => {
    if (typeof v !== 'number' || !(v > 0)) fail(p, 'expected positive number', 'invalid-geometry');
};
export const CheckDiagramColor: Check = (v, p) => {
    if (
        typeof v !== 'string' ||
        !/^(?:#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})|[a-z]+|(?:rgba?|hsla?)\([\d.,% /+-]+\)|var\(--[\w-]+(?:,\s*#[\da-f]{3,8})?\))$/i.test(
            v,
        )
    )
        fail(p, 'invalid color');
};
const opaque: Check = (v, p) => {
    if (!record(v)) fail(p);
};
const point = shape({ X: finite, Y: finite });
const size = shape({ Width: positive, Height: positive });
const direction = one('horizontal', 'vertical');
const routing = one('orthogonal', 'straight', 'curved');
const side = one('left', 'top', 'right', 'bottom', 'auto');
const tone = one('neutral', 'brand', 'success', 'warning', 'error', 'info');
const cardinalities = ['zero-or-one', 'one', 'zero-or-many', 'one-or-many'];
const marker = one(
    'none',
    'arrow',
    'open-arrow',
    'diamond',
    'open-diamond',
    'circle',
    'crow-foot',
    'triangle',
    'open-triangle',
    ...cardinalities,
);
const placement = { PageID: id, LayerID: id, ZIndex: finite };
const box = { ID: id, Position: point, Size: size };
const common = { ...placement, Subtitle: text, AccentColor: CheckDiagramColor, Locked: bool, Collapsed: bool, Data: opaque };

function dictionary(check: Check): Check {
    return (v, p) => {
        if (!record(v)) fail(p);
        for (const [key, item] of Object.entries(v)) {
            id(key, p);
            check(item, p + '.' + key);
        }
    };
}

const reference: Check = (v, p) => {
    if (typeof v !== 'string' || !/^[\p{L}\p{N}_][\p{L}\p{N}_ .:-]*$/u.test(v) || /^(?:javascript|data|https?):/i.test(v)) fail(p);
};
const display = one('kpi', 'summary', 'table');
const parameters: Check = (v, p) => {
    if (!record(v)) fail(p);
    for (const [key, item] of Object.entries(v)) {
        if (!/^[\w-]+$/.test(key) || /secret|password|token|credential|api.?key|query|sql|script|url/i.test(key)) fail(p);
        if (typeof item === 'boolean' || typeof item === 'number') continue;
        reference(item, p);
        if (typeof item === 'string' && /\b(select|update|delete|insert|drop|exec|bearer)\b/i.test(item)) fail(p);
    }
};
const card = tagged({
    EntityView: shape({ Kind: text, ViewID: reference, EntityName: reference, Display: display }, { ValueField: reference }),
    SavedQuery: shape({ Kind: text, QueryID: reference, Display: display }, { ValueField: reference, Parameters: parameters }),
    Artifact: shape({ Kind: text, ArtifactID: reference, Display: one('link', 'preview') }, { VersionID: reference }),
});
const port = shape(
    { ID: id, Direction: one('input', 'output', 'both'), Side: side },
    {
        Multiple: bool,
        Disabled: bool,
        Label: text,
        Category: text,
        OffsetRatio: (v, p) => {
            if (typeof v !== 'number' || v < 0 || v > 1) fail(p);
        },
    },
);
const node = shape(
    { ...box, Label: text },
    {
        ...common,
        Type: text,
        Description: text,
        Icon: text,
        StatusMessage: text,
        GroupID: nullableID,
        Kind: one(
            'process',
            'decision',
            'start-end',
            'database',
            'note',
            'swimlane',
            'group',
            'custom',
            'subprocess',
            'data',
            'document',
            'actor',
            'manual-operation',
            'sticky',
            'callout',
            'page-reference',
            'lifeline',
            'table',
            'card',
        ),
        Status: one('default', 'success', 'error', 'warning', 'running', 'disabled', 'pending', 'skipped'),
        Ports: (v, p) => list(port)(v, p.replace(/Ports$/, 'Port')),
        Badges: list(shape({ Label: nonEmpty, Value: text }, { Tone: tone, Icon: text, Color: CheckDiagramColor })),
        Card: card,
        TargetPageID: id,
    },
);
const edge = shape(
    { ID: id, SourceNodeID: id, TargetNodeID: id },
    {
        ...placement,
        SourcePortID: id,
        TargetPortID: id,
        SourceSide: side,
        TargetSide: side,
        Label: text,
        LabelDetail: text,
        Routing: routing,
        LineStyle: one('solid', 'dashed', 'dotted'),
        StrokeWidth: positive,
        Color: CheckDiagramColor,
        Animated: bool,
        StartMarker: marker,
        EndMarker: marker,
        SourceCardinality: one(...cardinalities),
        TargetCardinality: one(...cardinalities),
        Waypoints: list(point),
        Data: opaque,
    },
);
const group = shape(
    { ...box, Label: text },
    {
        ...common,
        Kind: one('group', 'swimlane'),
        ParentGroupID: nullableID,
        Orientation: direction,
        Padding: finite,
        HeaderHeight: finite,
    },
);
const anchor: Check = (v, p) =>
    record(v) && v.Kind === 'canvas'
        ? shape({ Kind: text, Point: point, PageID: id })(v, p)
        : shape({ Kind: one('node', 'edge', 'group', 'annotation'), PageID: id, ElementID: id })(v, p);
const annotation = shape(
    { ...box, PageID: id, LayerID: id, Kind: one('sticky', 'callout', 'label'), Text: text },
    { ZIndex: finite, Tone: tone, Locked: bool, Anchor: anchor, Card: card },
);
const event: Check = (v, p) => {
    if (record(v) && (v.Kind === 'call' || v.Kind === 'return')) shape({ Kind: text, EdgeID: id })(v, p);
    else if (record(v) && v.Kind === 'note') shape({ Kind: text, AnnotationID: id })(v, p);
    else shape({ Kind: one('phase', 'loop', 'alt', 'else', 'opt', 'par', 'end') }, { Label: text })(v, p);
};
const semantic = tagged({
    flowchart: shape({ Kind: text, Directions: dictionary(one('TB', 'TD', 'LR')) }),
    sequence: shape({ Kind: text, Participants: list(id), Events: list(event) }),
    er: shape({ Kind: text, Entities: dictionary(list(shape({ Name: id, Type: id }, { PK: bool, FK: bool }))) }),
    class: shape({
        Kind: text,
        Classes: dictionary(list(shape({ Name: id }, { Type: text, Method: bool, Visibility: one('+', '-', '#', '~') }))),
        Relationships: dictionary(one('association', 'inheritance', 'composition')),
    }),
    state: shape({
        Kind: text,
        States: dictionary(shape({ Kind: one('state', 'start', 'end', 'choice', 'composite') }, { ParentID: id })),
        Transitions: list(id),
    }),
});
const theme = shape(
    { Appearance: one('light', 'dark', 'system') },
    {
        BrandKitID: id,
        BrandKitVersionID: id,
        PresetID: id,
        Tokens: shape(
            {},
            {
                Background: CheckDiagramColor,
                Surface: CheckDiagramColor,
                SurfaceCard: CheckDiagramColor,
                Border: CheckDiagramColor,
                BorderStrong: CheckDiagramColor,
                TextPrimary: CheckDiagramColor,
                TextSecondary: CheckDiagramColor,
                Accent: CheckDiagramColor,
                EdgeStroke: CheckDiagramColor,
            },
        ),
    },
);
const documentShape = shape(
    { ID: id, Nodes: list(node), Edges: list(edge) },
    {
        Groups: list(group),
        SchemaVersion: finite,
        Title: text,
        Direction: direction,
        DefaultRouting: routing,
        GridSize: positive,
        Metadata: opaque,
        Description: text,
        Theme: theme,
        SemanticModel: semantic,
        Preset: one('workflow', 'lifecycle', 'sequence', 'dataflow'),
        Annotations: list(annotation),
        Pages: list(shape({ ID: id, Name: text, Order: finite }, { Size: size, BackgroundToken: reference })),
        Layers: list(shape({ ID: id, Name: text, PageID: id, Order: finite, Visible: bool, Locked: bool })),
    },
);

type Item = { ID: string } & Partial<DiagramPlacement>;
function index<T extends { ID: string }>(items: T[], path: string, ids = new DiagramIdSet()): DiagramIdMap<T> {
    const result = new DiagramIdMap<T>();
    for (const [i, item] of items.entries()) {
        if (ids.Has(item.ID)) fail(`${path}[${i}].ID`, 'duplicate ID', 'duplicate-id');
        ids.Add(item.ID);
        result.Set(item.ID, item);
    }
    return result;
}

function checkHierarchy(parents: DiagramIdMap<string>, path: string): void {
    const done = new DiagramIdSet();
    for (const start of parents.Keys()) {
        const chain = new DiagramIdSet();
        let key: string | undefined = start;
        while (key && !done.Has(key)) {
            if (chain.Has(key)) fail(path, 'cyclic hierarchy', 'cyclic-group-hierarchy');
            chain.Add(key);
            key = parents.Get(key);
        }
        for (const seen of chain.ToArray()) done.Add(seen);
    }
}

function checkSemantics(doc: DiagramDocument): void {
    const model = doc.SemanticModel;
    if (!model) return;
    const nodes = new DiagramIdSet(doc.Nodes.map((n) => n.ID));
    const edges = new DiagramIdSet(doc.Edges.map((e) => e.ID));
    const notes = new DiagramIdSet(doc.Annotations?.map((a) => a.ID));
    const path = '$.SemanticModel';
    function keys(map: object, allowed: DiagramIdSet): void {
        for (const key of Object.keys(map)) {
            if (key !== CanonicalDiagramKey(key) || !allowed.Has(key)) fail(path, 'missing or noncanonical key', 'invalid-reference');
        }
    }
    switch (model.Kind) {
        case 'er':
            return keys(model.Entities, nodes);
        case 'class':
            keys(model.Classes, nodes);
            return keys(model.Relationships, edges);
        case 'flowchart':
            return keys(model.Directions, new DiagramIdSet(doc.Groups.map((g) => g.ID)));
        case 'sequence':
            if (
                new DiagramIdSet(model.Participants).Size !== model.Participants.length ||
                model.Participants.some((id) => !nodes.Has(id))
            )
                fail(path + '.Participants');
            for (const event of model.Events) {
                if (('EdgeID' in event && !edges.Has(event.EdgeID)) || ('AnnotationID' in event && !notes.Has(event.AnnotationID)))
                    fail(path + '.Events');
            }
            return;
        case 'state': {
            keys(model.States, nodes);
            const parents = new DiagramIdMap<string>();
            for (const [key, state] of Object.entries(model.States)) {
                if (!state.ParentID) continue;
                if (model.States[CanonicalDiagramKey(state.ParentID)]?.Kind !== 'composite') fail(path + '.States');
                parents.Set(key, state.ParentID);
            }
            checkHierarchy(parents, path + '.States');
            if (model.Transitions.some((id) => !edges.Has(id))) fail(path + '.Transitions');
        }
    }
}

export function CompareDiagramOrder(a: Item & { Order?: number }, b: Item & { Order?: number }): number {
    const delta = (a.Order ?? a.ZIndex ?? 0) - (b.Order ?? b.ZIndex ?? 0);
    const left = CanonicalDiagramKey(a.ID);
    const right = CanonicalDiagramKey(b.ID);
    return delta || (left < right ? -1 : left > right ? 1 : 0);
}

function place(doc: DiagramDocument, ids: DiagramIdSet): void {
    if (!doc.Pages?.length) fail('$.Pages', 'missing page');
    const pages = index(doc.Pages, '$.Pages', ids);
    doc.Pages.sort(CompareDiagramOrder);
    if (!doc.Layers?.length) fail('$.Layers', 'missing layer');
    const layers = index(doc.Layers, '$.Layers', ids);
    const defaults = new DiagramIdMap<string>();
    for (const [i, layer] of doc.Layers.sort(CompareDiagramOrder).entries()) {
        if (!pages.Has(layer.PageID)) fail(`$.Layers[${i}].PageID`, 'missing page', 'invalid-placement');
        if (!defaults.Has(layer.PageID)) defaults.Set(layer.PageID, layer.ID);
    }
    if (defaults.Size !== pages.Size) fail('$.Layers', 'each page requires a layer', 'invalid-placement');
    function bind(item: Item, path: string, source?: Item): void {
        item.PageID ??= layers.Get(item.LayerID)?.PageID ?? source?.PageID ?? doc.Pages![0]!.ID;
        item.LayerID ??= source?.LayerID ?? defaults.Get(item.PageID);
        if (!DiagramIdsEqual(layers.Get(item.LayerID)?.PageID, item.PageID)) fail(path, 'invalid page/layer', 'invalid-placement');
    }
    const nodes = new DiagramIdMap<Item>();
    doc.Nodes.forEach((n, i) => {
        bind(n, `$.Nodes[${i}]`);
        nodes.Set(n.ID, n);
        if (n.Kind === 'page-reference' ? !pages.Has(n.TargetPageID) : n.TargetPageID !== undefined) fail(`$.Nodes[${i}].TargetPageID`);
        if (n.Kind === 'page-reference' && DiagramIdsEqual(n.TargetPageID, n.PageID)) fail(`$.Nodes[${i}].TargetPageID`);
        if (n.Kind === 'card' && !n.Card) fail(`$.Nodes[${i}].Card`);
    });
    doc.Groups.forEach((g, i) => bind(g, `$.Groups[${i}]`));
    doc.Annotations?.forEach((a, i) => bind(a, `$.Annotations[${i}]`));
    doc.Edges.forEach((e, i) => bind(e, `$.Edges[${i}]`, nodes.Get(e.SourceNodeID)));
}

function validateGraph(doc: DiagramDocument): void {
    const ids = new DiagramIdSet();
    const nodes = index(doc.Nodes, '$.Nodes', ids);
    const groups = index(doc.Groups, '$.Groups', ids);
    const edges = index(doc.Edges, '$.Edges', ids);
    const annotations = index(doc.Annotations ?? [], '$.Annotations', ids);
    place(doc, ids);
    if (ids.Size - doc.Pages!.length - doc.Layers!.length > MAX_ELEMENTS) fail('$', 'geometry element limit exceeded');
    const parents = new DiagramIdMap<string>();
    function membership(item: Item, parent: string | null | undefined, path: string): void {
        if (!parent) return;
        const group = groups.Get(parent);
        if (!group) fail(path, 'missing group', 'dangling-group-reference');
        if (!DiagramIdsEqual(group.LayerID, item.LayerID)) fail(path, 'different layer', 'invalid-placement');
    }
    for (const [i, g] of doc.Groups.entries()) {
        membership(g, g.ParentGroupID, `$.Groups[${i}].ParentGroupID`);
        if (g.ParentGroupID) parents.Set(g.ID, g.ParentGroupID);
    }
    checkHierarchy(parents, '$.Groups');
    const ports = new DiagramIdMap<DiagramIdSet>();
    for (const [i, n] of doc.Nodes.entries()) {
        membership(n, n.GroupID, `$.Nodes[${i}].GroupID`);
        const set = new DiagramIdSet();
        index([...GetEffectiveNodePorts(n)], `$.Nodes[${i}].Ports`, set);
        ports.Set(n.ID, set);
    }
    for (const [i, e] of doc.Edges.entries()) {
        for (const end of ['Source', 'Target'] as const) {
            const key = e[`${end}NodeID`];
            const port = e[`${end}PortID`];
            if (!DiagramIdsEqual(nodes.Get(key)?.PageID, e.PageID) || (port && !ports.Get(key)?.Has(port))) {
                fail(`$.Edges[${i}].${end}`, 'missing port, missing node or cross-page endpoint', 'dangling-edge-endpoint');
            }
        }
    }
    const targets = { node: nodes, edge: edges, group: groups, annotation: annotations };
    doc.Annotations?.forEach((a, i) => {
        if (a.Card && a.Kind !== 'callout') fail(`$.Annotations[${i}].Card`);
        const ref = a.Anchor;
        if (
            ref &&
            (!DiagramIdsEqual(ref.PageID, a.PageID) ||
                (ref.Kind !== 'canvas' && !DiagramIdsEqual(targets[ref.Kind].Get(ref.ElementID)?.PageID, a.PageID)))
        ) {
            fail(`$.Annotations[${i}].Anchor`, 'missing anchor or different page', 'invalid-reference');
        }
    });
    checkSemantics(doc);
}

/** Validate and upgrade without mutating caller-owned records. Preserve live canvas
 * order and direction overrides until the persistence boundary. */
export function NormalizeDiagramDocument(input: unknown, wire = false): DiagramDocument {
    if (!record(input)) fail('$', 'expected diagram object');
    const copy = CopyDiagramData(input);
    documentShape(copy, '$');
    const doc = copy as DiagramDocument;
    doc.ID = doc.ID.trim();
    doc.SchemaVersion = DIAGRAM_SCHEMA_VERSION;
    doc.Groups ??= [];
    for (const n of doc.Nodes) {
        n.Ports ??= [];
        n.Kind ??= 'process';
    }
    for (const g of doc.Groups) g.Kind ??= 'group';
    UpgradeImplicitPlacement(doc);
    validateGraph(doc);
    if (wire) {
        doc.Direction ??= 'horizontal';
        doc.DefaultRouting ??= 'orthogonal';
        doc.Nodes.sort(CompareDiagramOrder);
        doc.Edges.sort(CompareDiagramOrder);
        doc.Groups.sort(CompareDiagramOrder);
        doc.Annotations?.sort(CompareDiagramOrder);
    }
    return doc;
}

export function SerializeDiagramJson(doc: DiagramDocument, pretty: boolean): string {
    const raw = JSON.stringify(NormalizeDiagramDocument(doc, true), null, pretty ? 2 : undefined);
    preflight(raw);
    return raw;
}

export function ValidateDiagramDocument(doc: DiagramDocument): DiagramValidationIssue[] {
    try {
        NormalizeDiagramDocument(doc);
        return [];
    } catch (error) {
        if (!(error instanceof DiagramModelError)) throw error;
        return [{ Severity: 'error', Code: error.Code, Path: error.Path, Message: error.message }];
    }
}
