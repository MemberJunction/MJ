import {
    DIAGRAM_JSON_DEPTH,
    DIAGRAM_BASE_TOKENS,
    DiagramJsonTokenLimit,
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
function preflight(raw: string, maxTokens?: number, doc?: DiagramDocument): void {
    const limit = DiagramJsonTokenLimit(maxTokens);
    checkBytes(raw);
    const stack: Set<string>[] = [];
    let tokens = 0;
    // Scan quoted strings once even on malformed, truncated input.
    for (let i = 0; i < raw.length; i++) {
        const c = raw[i]!;
        if (/[\s,:]/.test(c)) continue;
        if (++tokens > limit) fail('$', 'JSON token limit exceeded');
        if (c === '{' || c === '[') {
            if (stack.length >= DIAGRAM_JSON_DEPTH) fail('$', 'JSON depth limit exceeded');
            stack.push(new Set());
        } else if (c === '}' || c === ']') stack.pop();
        else if (c === '"') {
            const start = i;
            while (++i < raw.length && raw[i] !== '"') if (raw[i] === '\\') i++;
            const end = i + 1;
            while (i + 1 < raw.length && /\s/.test(raw[i + 1]!)) i++;
            if (doc || raw[i + 1] !== ':') continue; // JSON.stringify cannot emit duplicate keys.
            const key: string = JSON.parse(raw.slice(start, end));
            const keys = stack.at(-1);
            if (keys?.has(key)) fail('$', 'duplicate JSON key at offset ' + start);
            keys?.add(key);
        } else {
            while (i + 1 < raw.length && /[a-zA-Z0-9.+-]/.test(raw[i + 1]!)) i++;
        }
    }
    // Only validated scalar port fields earn extra space. Opaque arrays cannot
    // consume the allowance, even when an extension calls one of them Ports.
    if (doc && tokens > DIAGRAM_BASE_TOKENS) {
        for (const node of doc.Nodes) for (const port of node.Ports) tokens -= 2 + 2 * Object.keys(port).length;
        if (tokens > DIAGRAM_BASE_TOKENS) fail('$', 'JSON token limit exceeded');
    }
}

export function ParseDiagramJson(raw: string, maxTokens?: number): DiagramDocument {
    try {
        preflight(raw, maxTokens);
        return NormalizeDiagramDocument(JSON.parse(raw), { wire: true, maxTokens });
    } catch (error) {
        if (error instanceof SyntaxError) fail('$', 'Invalid diagram JSON');
        throw error;
    }
}

type Fields = Record<string, unknown>;
type Report = (path: string, message?: string, code?: DiagramValidationIssue['Code'], severity?: DiagramValidationIssue['Severity']) => void;
type Context = { legacy: boolean; report: Report };
type Check = (value: unknown, path: string, context?: Context) => void;
function record(value: unknown): value is Fields {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const legacyRecord = /^\$(?:\.(?:Nodes|Groups|Edges)\[\d+\](?:\.(?:Position|Size|(?:Port|Badges|Waypoints)\[\d+\]))?)?$/;
const transient = new Set(['Viewport', 'Selection', 'Hover', 'Filters', 'Cursor', 'Routes', 'ResolvedValues']);

// S02 treated empty references as absent and fell back to the default line width.
function omitLegacyValue(key: string, value: unknown, check: Check): boolean {
    if (key === 'StrokeWidth') return typeof value === 'number' && Number.isFinite(value) && value <= 0;
    if (value === null && (key === 'Ports' || key === 'Groups')) return true;
    if (value === '' && ['SourcePortID', 'TargetPortID', 'GroupID', 'ParentGroupID'].includes(key)) return true;
    return check === CheckDiagramColor && typeof value === 'string' && !safeColor(value);
}

function shape(required: Record<string, Check>, optional: Record<string, Check> = {}): Check {
    return (value, path, context) => {
        if (!record(value)) fail(path, 'expected object');
        for (const key of Object.keys(value)) {
            const field = path + '.' + key;
            const check = Object.hasOwn(required, key) ? required[key] : Object.hasOwn(optional, key) ? optional[key] : undefined;
            // S02 projected known fields only. Keep transient state and new contracts closed.
            if (!check) {
                if (!context?.legacy || !legacyRecord.test(path) || transient.has(key)) fail(field, 'unsupported property');
                delete value[key];
                continue;
            }
            if (context?.legacy && legacyRecord.test(path) && omitLegacyValue(key, value[key], check)) {
                if (check === CheckDiagramColor && value[key] !== '') context.report(field, 'unsupported legacy color dropped', 'invalid-property', 'warning');
                delete value[key];
                continue;
            }
            try {
                check(value[key], field, context);
            } catch (error) {
                if (!context || !(error instanceof DiagramModelError) || error.Code !== 'invalid-geometry') throw error;
                context.report(error.Path, 'invalid geometry', error.Code);
            }
        }
        for (const key of Object.keys(required)) if (!Object.hasOwn(value, key)) fail(path + '.' + key, 'missing property');
    };
}

function list(check: Check): Check {
    return (value, path, context) => {
        if (!Array.isArray(value)) fail(path, 'expected array');
        value.forEach((item, i) => check(item, path + '[' + i + ']', context));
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
function memberText(v: unknown, p: string): asserts v is string {
    if (typeof v !== 'string' || !v.trim() || /[\x00-\x1f\x7f]/.test(v)) fail(p);
}
const backgroundToken: Check = (v, p) => {
    if (typeof v !== 'string' || !/^(?:--[a-zA-Z0-9][a-zA-Z0-9-]*|[a-zA-Z][a-zA-Z0-9._-]*)$/.test(v)) fail(p);
};
const displayName: Check = (v, p) => {
    memberText(v, p);
    if (v.length > 512 || /[<>]|^\s*(?:javascript|vbscript|data|https?|file):/i.test(v)) fail(p);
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
    if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) fail(p, 'expected positive number', 'invalid-geometry');
};
function splitColor(body: string, components = false): string[] | null {
    const parts: string[] = [];
    let nesting = 0, start = components ? -1 : 0, sep = false;
    for (let i = 0; i < body.length; i++) {
        const ch = body[i]!;
        if (ch === '(') { if (components && start < 0) return null; nesting++; }
        else if (ch === ')' && --nesting < 0) return null;
        else if (!nesting && (ch === ',' || (components && (ch === ' ' || ch === '/')))) {
            if (start >= 0) { parts.push(body.slice(start, i).trim()); start = components ? -1 : i + 1; }
            if (components && ch !== ' ') { if (sep || !parts.length) return null; sep = true; }
        } else if (components && start < 0) { start = i; sep = false; }
    }
    return nesting || sep ? null : start >= 0 ? [...parts, body.slice(start).trim()] : parts;
}
function safeColorComponents(body: string, depth: number, partial: boolean, hasSpace = false): boolean {
    if (depth > 12) return false;
    const tokens = splitColor(body, true);
    if (!tokens || (hasSpace && !/^(?:--|[a-z])[\w-]*$/i.test(tokens.shift() ?? ''))) return false;
    let hasVar = false;
    for (const token of tokens) {
        if (/^(?:none|[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?(?:%|deg|grad|rad|turn)?)$/i.test(token)) continue;
        const inner = /^var\((.+)\)$/i.exec(token)?.[1]?.trim();
        const comma = inner ? inner.indexOf(',') : -1;
        if (!inner || !/^--[\w-]+$/.test((comma < 0 ? inner : inner.slice(0, comma)).trim()) ||
            (comma >= 0 && !safeColorComponents(inner.slice(comma + 1).trim(), depth + 1, true))) return false;
        hasVar = true;
    }
    return tokens.length > 0 && tokens.length <= 4 && (partial || hasVar || tokens.length >= 3);
}

// Only CSS color functions and inert component tokens. Limit recursion and
// input length so nested custom-property fallbacks have bounded parsing cost.
function safeColor(input: string, depth = 0): boolean {
    if (input.length > 1024 || depth > 12) return false;
    const color = input.trim();
    if (/^(?:#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})|[a-z]+)$/i.test(color)) return true;
    const call = /^([a-z-]+)\(([\w#.,% +\/()-]+)\)$/i.exec(color);
    if (!call) return false;
    const name = call[1]!.toLowerCase(), body = call[2]!.trim();
    if (name === 'var' || name === 'light-dark' || name === 'color-mix') {
        const parts = splitColor(body);
        if (!parts) return false;
        if (name === 'var') return parts.length <= 2 && /^--[\w-]+$/.test(parts[0]!) && (parts.length === 1 || safeColor(parts[1]!, depth + 1));
        if (name === 'light-dark') return parts.length === 2 && parts.every((p) => safeColor(p, depth + 1));
        return parts.length === 3 && /^in +[\w-]+(?: +\w+ +hue)?$/i.test(parts[0]!) &&
            parts.slice(1).every((p) => safeColor(p.replace(/^(?:\d+\.?\d*|\.\d+)% +|(?<! ) +(?:\d+\.?\d*|\.\d+)%$/, ''), depth + 1));
    }
    return /^(?:rgba?|hsla?|hwb|oklch|oklab|lab|lch|color)$/.test(name) && safeColorComponents(body, depth, false, name === 'color');
}

export const CheckDiagramColor: Check = (v, p) => {
    if (typeof v !== 'string' || !safeColor(v)) fail(p, 'invalid color');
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
// Treat short UI instructions as text. Keep even single-column SELECTs
// blocked elsewhere, and look for procedure syntax after EXEC / EXECUTE.
function isQueryText(value: string): boolean {
    const text = value.trim().replace(/ +/g, ' ');
    if (/^select (?:[\p{L}]+ )*(?:items?|options?|entries|values?) from (?:(?:a|the) )?(?:list|menu|dropdown)$/iu.test(text)) return false;
    return /\bselect\b.*\bfrom\b/i.test(text) ||
        /\bexec(?:ute)?(?: ?[('"\[@]| \w+[._;(]| \w+ [@'"\d])/i.test(text) ||
        /\b(?:insert into|delete from|update \S+ set|drop (?:table|database))\b/i.test(text);
}
const parameters: Check = (v, p) => {
    if (!record(v)) fail(p);
    for (const [key, item] of Object.entries(v)) {
        const path = p + '.' + key;
        const words = key
            .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
            .replace(/([A-Z])([A-Z][a-z])/g, '$1 $2')
            .replace(/[_-]+/g, ' ').trim();
        if (!/^[\w-]+$/.test(key) || /\b(?:secret|password|credential|api ?key|sql|script|url)\b/i.test(words) ||
            /\b(?:(?:access|refresh|auth|bearer) token|raw query)\b/i.test(words) ||
            /\b(?:token|query)(?:$| (?:text|value|string|body|secret)\b)/i.test(words)) fail(path);
        if (typeof item === 'boolean' || typeof item === 'number') continue;
        // Limit a literal to a short filter value, excluding active schemes and query text.
        if (
            typeof item !== 'string' ||
            item.length > 4096 ||
            /[\x00-\x1f\x7f]|<script\b|\/\/|\bbearer +\S+/i.test(item) ||
            /^\s*(?:(?:javascript|vbscript|https?|file|mailto):|data:(?:\S|[^,]*,))/i.test(item) ||
            isQueryText(item)
        )
            fail(path);
    }
};
const parameterLiteral: Check = (v, p) => {
    if (typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v))) return;
    if (typeof v !== 'string' || v.length > 4096 || /[\x00-\x1f\x7f]/.test(v)) fail(p);
};
const refreshMode = tagged({
    manual: shape({ Kind: text }),
    'on-open': shape({ Kind: text }),
    interval: shape({ Kind: text, Seconds: positive }),
});
const cardTemplateSpec = shape(
    { TitleField: nonEmpty },
    { SubtitleField: text, AvatarField: text, StatusField: text, KpiFields: list(nonEmpty) },
);
const erdFieldDescriptor = shape({
    FieldID: id,
    Name: nonEmpty,
    Type: text,
    Ordinal: finite,
    Nullable: bool,
    PrimaryKey: bool,
});
const erdFieldOverride = shape({}, { Alias: text, Visible: bool, Order: finite });
const erdEntityBinding = shape({
    EntityID: id,
    EntityName: nonEmpty,
    SchemaName: nonEmpty,
    CapturedAt: text,
    FieldSignatureHash: text,
    FieldSelection: one('all', 'selected'),
    VisibleFieldNames: list(text),
    FieldOverrides: dictionary(erdFieldOverride),
    Fields: list(erdFieldDescriptor),
});
const erdForeignKey = shape(
    {
        RelationshipID: id,
        ChildEntityID: id,
        ParentEntityID: id,
        Pairs: list(shape({ ChildFieldID: id, ParentFieldID: id })),
        Optional: bool,
        Unique: bool,
    },
    { Name: text },
);
const boundRecordHandle = shape(
    { PageID: id, OwnerID: id, BindingKey: nonEmpty },
    { Badges: list(text) },
);
const bindingFilterClause = shape({
    Field: nonEmpty,
    Operator: one('eq', 'ne', 'lt', 'gt'),
    Value: parameterLiteral,
});
const bindingOrderClause = shape({
    Field: nonEmpty,
    Direction: one('ASC', 'DESC'),
});
const bindingSource = tagged({
    RunView: shape(
        { Kind: text, EntityName: nonEmpty },
        { ViewID: id, ExtraFilter: list(bindingFilterClause), OrderBy: list(bindingOrderClause) },
    ),
    Query: shape(
        { Kind: text, QueryID: id },
        { Parameters: dictionary(parameterLiteral) },
    ),
});
const relationRule = tagged({
    SelfForeignKey: shape({ Kind: text, Field: nonEmpty }),
    CrossEntityForeignKey: shape({
        Kind: text,
        Field: nonEmpty,
        ParentEntityName: nonEmpty,
        ParentTemplate: cardTemplateSpec,
    }),
    GroupByCluster: shape({ Kind: text, Field: nonEmpty }),
});
const dynamicDataGroupBinding = shape({
    Kind: one('DynamicDataGroup'),
    Source: bindingSource,
    RelationRule: relationRule,
    LayoutMode: one('org-tree', 'account-map', 'deal-tree', 'radial', 'grid'),
    TemplateSpec: cardTemplateSpec,
    RefreshMode: refreshMode,
});
const initialViewportShape = shape({ PageID: id, Center: point, Zoom: positive });

const card = tagged({
    EntityView: shape({ Kind: text, ViewID: reference, EntityName: displayName, Display: display }, { ValueField: displayName }),
    SavedQuery: shape({ Kind: text, QueryID: reference, Display: display }, { ValueField: displayName, Parameters: parameters }),
    Artifact: shape({ Kind: text, ArtifactID: reference, Display: one('link', 'preview') }, { VersionID: reference }),
    LiveEntityRecord: shape({
        Kind: text,
        EntityName: nonEmpty,
        RecordID: nonEmpty,
        TemplateSpec: cardTemplateSpec,
        RefreshMode: refreshMode,
    }),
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
        Ports: (v, p, ctx) => list(port)(v, p.replace(/Ports$/, 'Port'), ctx),
        Badges: list(shape({ Label: nonEmpty, Value: text }, { Tone: tone, Icon: text, Color: CheckDiagramColor })),
        Card: card,
        TargetPageID: id,
        LayoutPin: one('auto', 'user'),
        ErdBinding: erdEntityBinding,
        BoundRecordHandle: boundRecordHandle,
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
        Origin: one('schema', 'user'),
        ForeignKey: erdForeignKey,
        Hidden: bool,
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
        SchemaName: text,
        AutoSize: bool,
        Binding: dynamicDataGroupBinding,
    },
);
const anchor: Check = (v, p, context) =>
    record(v) && v.Kind === 'canvas'
        ? shape({ Kind: text, Point: point, PageID: id })(v, p, context)
        : record(v) && v.Kind === 'bound-record'
          ? shape({ Kind: text, PageID: id, OwnerID: id, BindingKey: nonEmpty })(v, p, context)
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
    er: shape({ Kind: text, Entities: dictionary(list(shape({ Name: memberText, Type: memberText }, { PK: bool, FK: bool }))) }),
    class: shape({
        Kind: text,
        Classes: dictionary(list(shape({ Name: memberText }, { Type: text, Method: bool, Visibility: one('+', '-', '#', '~') }))),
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
        ShowGrid: bool,
        Metadata: opaque,
        Description: text,
        Theme: theme,
        SemanticModel: semantic,
        Preset: one('workflow', 'lifecycle', 'sequence', 'dataflow', 'erd'),
        InitialViewport: initialViewportShape,
        Annotations: list(annotation),
        Pages: list(shape({ ID: id, Name: text, Order: finite }, { Size: size, BackgroundToken: backgroundToken })),
        Layers: list(shape({ ID: id, Name: text, PageID: id, Order: finite, Visible: bool, Locked: bool })),
    },
);

type Item = { ID: string } & Partial<DiagramPlacement>;
function index<T extends { ID: string }>(items: T[], path: string, ids: DiagramIdSet, report: Report): DiagramIdMap<T> {
    const result = new DiagramIdMap<T>();
    for (const [i, item] of items.entries()) {
        if (ids.Has(item.ID)) report(`${path}[${i}].ID`, 'duplicate ID', 'duplicate-id');
        ids.Add(item.ID);
        result.Set(item.ID, item);
    }
    return result;
}

function checkHierarchy(parents: DiagramIdMap<string>, path: string, report: Report = fail, indices?: DiagramIdMap<number>): void {
    const done = new DiagramIdSet();
    for (const start of parents.Keys()) {
        const chain = new DiagramIdSet();
        let key: string | undefined = start;
        while (key && !done.Has(key)) {
            if (chain.Has(key)) {
                const field = indices ? path + '[' + indices.Get(key) + '].ParentGroupID' : path;
                report(field, 'cyclic hierarchy', 'cyclic-group-hierarchy');
                break;
            }
            chain.Add(key);
            key = parents.Get(key);
        }
        for (const seen of chain.ToArray()) done.Add(seen);
    }
}

function checkSemantics(doc: DiagramDocument, report: Report): void {
    const model = doc.SemanticModel;
    if (!model) return;
    const nodes = new DiagramIdSet(doc.Nodes.map((n) => n.ID));
    const edges = new DiagramIdSet(doc.Edges.map((e) => e.ID));
    const notes = new DiagramIdSet(doc.Annotations?.map((a) => a.ID));
    const path = '$.SemanticModel';
    function keys(map: object, allowed: DiagramIdSet): void {
        for (const key of Object.keys(map)) {
            if (key !== CanonicalDiagramKey(key) || !allowed.Has(key))
                report(path, 'missing or noncanonical key', 'invalid-reference');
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
                report(path + '.Participants');
            for (const event of model.Events) {
                if (('EdgeID' in event && !edges.Has(event.EdgeID)) || ('AnnotationID' in event && !notes.Has(event.AnnotationID)))
                    report(path + '.Events');
            }
            return;
        case 'state': {
            keys(model.States, nodes);
            const parents = new DiagramIdMap<string>();
            for (const [key, state] of Object.entries(model.States)) {
                if (!state.ParentID) continue;
                if (model.States[CanonicalDiagramKey(state.ParentID)]?.Kind !== 'composite') report(path + '.States');
                parents.Set(key, state.ParentID);
            }
            checkHierarchy(parents, path + '.States', report);
            if (model.Transitions.some((id) => !edges.Has(id))) report(path + '.Transitions');
        }
    }
}

export function CompareDiagramOrder(a: Item & { Order?: number }, b: Item & { Order?: number }): number {
    const delta = (a.Order ?? a.ZIndex ?? 0) - (b.Order ?? b.ZIndex ?? 0);
    const left = CanonicalDiagramKey(a.ID);
    const right = CanonicalDiagramKey(b.ID);
    return delta || (left < right ? -1 : left > right ? 1 : 0);
}

type RankedItem = { item: Item; rank: number };

/** Compare normalized elements in paint order, with kind breaking equal z-indices. */
export function DiagramPaintComparator(layers: NonNullable<DiagramDocument['Layers']>) {
    const order = new DiagramIdMap<number>();
    layers.forEach((layer, index) => order.Set(layer.ID, index));
    return ({ item: a, rank: left }: RankedItem, { item: b, rank: right }: RankedItem) =>
        order.Get(a.LayerID)! - order.Get(b.LayerID)! ||
        (a.ZIndex ?? 0) - (b.ZIndex ?? 0) || left - right || CompareDiagramOrder(a, b);
}

type PaintEntry = { item: Item; rank: number; z: number; appended: boolean };
type PaintContext = { previous: DiagramDocument; replacement?: boolean };

// Compute paint order before encoding it. Legacy ties follow the array, current
// ties follow canonical IDs, and implicit additions follow their existing peers.
function preservePaintOrder(doc: DiagramDocument, edit?: PaintContext): void {
    const categories = ['Groups', 'Edges', 'Nodes', 'Annotations'] as const;
    const layers = new DiagramIdMap<PaintEntry[]>();
    const floors = new DiagramIdMap<number>();
    for (const [rank, key] of categories.entries()) {
        const existing = new DiagramIdMap<Item>();
        for (const item of edit?.previous[key] ?? []) existing.Set(item.ID, item);
        const peers = doc[key] ?? [];
        // An addition can precede a retained peer or replace a removed one in the same edit.
        for (const item of peers) {
            const layer = item.LayerID!;
            // A controlled host may still own the unranked intent it first accepted.
            const prior = edit?.replacement && item.ZIndex === undefined ? existing.Get(item.ID) : undefined;
            if (prior?.ZIndex !== undefined && DiagramIdsEqual(layer, prior.LayerID)) item.ZIndex = prior.ZIndex;
            floors.Set(layer, Math.max(floors.Get(layer) ?? 0, item.ZIndex ?? 0));
        }
        for (const item of peers) {
            const layer = item.LayerID!;
            const entries = layers.Get(layer) ?? [];
            const appended = !!edit && !existing.Has(item.ID) && item.ZIndex === undefined;
            const z = appended ? floors.Get(layer)! : item.ZIndex ?? 0;
            entries.push({ item, rank, z, appended });
            layers.Set(layer, entries);
        }
    }
    for (const entries of layers.Values()) {
        if (edit && !entries.some(entry => entry.appended)) continue;
        // Legacy groups, edges and nodes occupied separate canvas layers.
        // A negative node z-index only ranked it against other nodes.
        if (!edit) entries.sort((a, b) => a.rank - b.rank || a.z - b.z);
        else entries.sort((a, b) => a.z - b.z || a.rank - b.rank || Number(a.appended) - Number(b.appended) ||
            (!a.appended ? CompareDiagramOrder(a.item, b.item) : 0));
        encodePaintOrder(entries);
    }
}

function encodePaintOrder(entries: PaintEntry[]): void {
    let last: PaintEntry | undefined;
    let floor = -Infinity;
    for (const entry of entries) {
        const inverted = last && (last.rank > entry.rank ||
            (last.rank === entry.rank && CanonicalDiagramKey(last.item.ID) > CanonicalDiagramKey(entry.item.ID)));
        if (inverted && entry.z <= floor) {
            // At extreme finite magnitudes adding one may no longer advance the value.
            if (floor + 1 === floor) {
                entries.forEach(({ item }, index) => item.ZIndex = index);
                return;
            }
            floor++;
        }
        floor = Math.max(floor, entry.z);
        if ((entry.item.ZIndex ?? 0) < floor) entry.item.ZIndex = floor;
        last = entry;
    }
}

/** Map visible, unlocked layer IDs to their owning pages. */
export function EditableDiagramLayers(doc: DiagramDocument): DiagramIdMap<string> {
    const editable = new DiagramIdMap<string>();
    for (const layer of doc.Layers ?? []) if (layer.Visible && !layer.Locked) editable.Set(layer.ID, layer.PageID);
    return editable;
}

function place(
    doc: DiagramDocument,
    ids: DiagramIdSet,
    report: Report,
    groups: DiagramIdMap<DiagramDocument['Groups'][number]>,
    indices: DiagramIdMap<number>,
): void {
    if (!doc.Pages?.length) fail('$.Pages', 'missing page');
    const pages = index(doc.Pages, '$.Pages', ids, report);
    doc.Pages.sort(CompareDiagramOrder);
    if (!doc.Layers?.length) fail('$.Layers', 'missing layer');
    const layers = index(doc.Layers, '$.Layers', ids, report);
    const defaults = new DiagramIdMap<string>();
    const editable = EditableDiagramLayers(doc);
    for (const [i, layer] of doc.Layers.sort(CompareDiagramOrder).entries()) {
        if (!pages.Has(layer.PageID)) report(`$.Layers[${i}].PageID`, 'missing page', 'invalid-placement');
        const current = defaults.Get(layer.PageID);
        if (!current || (!editable.Has(current) && editable.Has(layer.ID)))
            defaults.Set(layer.PageID, layer.ID);
    }
    if (defaults.Size !== pages.Size) report('$.Layers', 'each page requires a layer', 'invalid-placement');
    function bind(item: Item, path: string, source?: Item): void {
        item.PageID ??= layers.Get(item.LayerID)?.PageID ?? source?.PageID ?? doc.Pages![0]!.ID;
        item.LayerID ??= DiagramIdsEqual(item.PageID, source?.PageID) ? source?.LayerID : defaults.Get(item.PageID);
        if (!DiagramIdsEqual(layers.Get(item.LayerID)?.PageID, item.PageID)) report(path, 'invalid page/layer', 'invalid-placement');
    }
    // Resolve ancestors first, including reverse-ordered groups. Report cycles below.
    const visited = new DiagramIdSet();
    for (const group of doc.Groups) {
        const chain = [];
        let current: typeof group | undefined = group;
        while (current && !visited.Has(current.ID)) {
            visited.Add(current.ID);
            chain.push(current);
            current = groups.Get(current.ParentGroupID);
        }
        for (const g of chain.reverse()) bind(g, '$.Groups[' + indices.Get(g.ID) + ']', groups.Get(g.ParentGroupID));
    }
    const nodes = new DiagramIdMap<Item>();
    doc.Nodes.forEach((n, i) => {
        bind(n, `$.Nodes[${i}]`, groups.Get(n.GroupID));
        nodes.Set(n.ID, n);
        if (n.Kind === 'page-reference' ? !pages.Has(n.TargetPageID) : n.TargetPageID !== undefined)
            report(`$.Nodes[${i}].TargetPageID`);
        if (n.Kind === 'page-reference' && DiagramIdsEqual(n.TargetPageID, n.PageID)) report(`$.Nodes[${i}].TargetPageID`);
        if (
            n.Kind === 'card' &&
            !n.Card &&
            !n.BoundRecordHandle &&
            n.Type !== 'LiveEntity' &&
            !doc.Metadata?.['FrozenSceneRender']
        )
            report(`$.Nodes[${i}].Card`);
    });
    doc.Annotations?.forEach((a, i) => bind(a, `$.Annotations[${i}]`));
    doc.Edges.forEach((e, i) => {
        const source = nodes.Get(e.SourceNodeID);
        e.PageID ??= source?.PageID;
        const endpoint = [source, nodes.Get(e.TargetNodeID)].find(n => editable.Has(n?.LayerID));
        bind(e, '$.Edges[' + i + ']', endpoint);
    });
}

function validateGraph(doc: DiagramDocument, report: Report): void {
    const ids = new DiagramIdSet();
    const nodes = index(doc.Nodes, '$.Nodes', ids, report);
    const groups = index(doc.Groups, '$.Groups', ids, report);
    const edges = index(doc.Edges, '$.Edges', ids, report);
    const annotations = index(doc.Annotations ?? [], '$.Annotations', ids, report);
    const indices = new DiagramIdMap<number>();
    doc.Groups.forEach((group, i) => indices.Set(group.ID, i));
    place(doc, ids, report, groups, indices);
    if (ids.Size - doc.Pages!.length - doc.Layers!.length > MAX_ELEMENTS) fail('$', 'geometry element limit exceeded');
    const parents = new DiagramIdMap<string>();
    function membership(item: Item, parent: string | null | undefined, path: string): void {
        if (!parent) return;
        const group = groups.Get(parent);
        if (!group) report(path, 'missing group', 'dangling-group-reference');
        else if (!DiagramIdsEqual(group.LayerID, item.LayerID)) report(path, 'different layer', 'invalid-placement');
    }
    for (const [i, g] of doc.Groups.entries()) {
        membership(g, g.ParentGroupID, `$.Groups[${i}].ParentGroupID`);
        if (g.ParentGroupID) parents.Set(g.ID, g.ParentGroupID);
    }
    checkHierarchy(parents, '$.Groups', report, indices);
    const ports = new DiagramIdMap<DiagramIdSet>();
    for (const [i, n] of doc.Nodes.entries()) {
        membership(n, n.GroupID, `$.Nodes[${i}].GroupID`);
        const set = new DiagramIdSet();
        index([...GetEffectiveNodePorts(n)], `$.Nodes[${i}].Ports`, set, report);
        ports.Set(n.ID, set);
    }
    for (const [i, e] of doc.Edges.entries()) {
        for (const end of ['Source', 'Target'] as const) {
            const key = e[`${end}NodeID`];
            const port = e[`${end}PortID`];
            if (!DiagramIdsEqual(nodes.Get(key)?.PageID, e.PageID) || (port && !ports.Get(key)?.Has(port))) {
                report(`$.Edges[${i}].${end}`, 'missing port, missing node or cross-page endpoint', 'dangling-edge-endpoint');
            }
        }
    }
    const targets = { node: nodes, edge: edges, group: groups, annotation: annotations };
    doc.Annotations?.forEach((a, i) => {
        if (a.Card && a.Kind !== 'callout') report(`$.Annotations[${i}].Card`);
        const ref = a.Anchor;
        if (
            ref &&
            (!DiagramIdsEqual(ref.PageID, a.PageID) ||
                (ref.Kind !== 'canvas' &&
                    ref.Kind !== 'bound-record' &&
                    !DiagramIdsEqual(targets[ref.Kind].Get(ref.ElementID)?.PageID, a.PageID)))
        ) {
            report(`$.Annotations[${i}].Anchor`, 'missing anchor or different page', 'invalid-reference');
        }
    });
    checkSemantics(doc, report);
}

type NormalizeOptions = { wire?: boolean; issues?: DiagramValidationIssue[]; edit?: PaintContext; maxTokens?: number };

/** Validate and upgrade a private copy, preserving live order until persistence. */
export function NormalizeDiagramDocument(input: unknown, options: NormalizeOptions = {}): DiagramDocument {
    return prepareDocument(input, options).document;
}

function prepareDocument(input: unknown, { wire, issues, edit, maxTokens }: NormalizeOptions, pretty = !wire) {
    if (!record(input)) fail('$', 'expected diagram object');
    const copy = CopyDiagramData(input, true, maxTokens);
    const doc = copy as DiagramDocument;
    const legacy = doc.SchemaVersion === undefined || doc.SchemaVersion === 1;
    const report: Report = issues
        ? (path, message, code, severity = 'error') => {
              const match = /^\$\.(Nodes|Edges|Groups|Annotations|Pages|Layers)\[(\d+)\]/.exec(path);
              const collection = match?.[1] as 'Nodes' | 'Edges' | 'Groups' | 'Annotations' | 'Pages' | 'Layers';
              const ElementID = match ? doc[collection]?.[Number(match[2])]?.ID : undefined;
              const error = new DiagramModelError(path, message ?? 'invalid value', code);
              issues.push({ Severity: severity, Code: error.Code, Path: path, ElementID, Message: error.message });
          }
        : (path, message, code, severity = 'error') => { if (severity === 'error') fail(path, message, code); };
    documentShape(copy, '$', { legacy, report });
    doc.ID = doc.ID.trim();
    doc.Groups ??= [];
    for (const n of doc.Nodes) {
        n.Ports ??= [];
        n.Kind ??= 'process';
    }
    for (const g of doc.Groups) g.Kind ??= 'group';
    UpgradeImplicitPlacement(doc);
    doc.SchemaVersion = DIAGRAM_SCHEMA_VERSION;
    validateGraph(doc, report);
    if (legacy) preservePaintOrder(doc);
    else if (edit && DiagramIdsEqual(doc.ID, edit.previous.ID)) preservePaintOrder(doc, edit);
    // Check synthesized placement and defaults as well. Live edits must fit
    // the default pretty export, while compact imports may use the full byte budget.
    const snapshot = DiagramWireSnapshot(doc);
    const raw = JSON.stringify(snapshot, null, pretty ? 2 : undefined);
    preflight(raw, maxTokens, snapshot);
    return { document: wire ? snapshot : doc, raw };
}

export function DiagramWireSnapshot(doc: DiagramDocument): DiagramDocument {
    return {
        ...OrderedDiagramSnapshot(doc),
        Direction: doc.Direction ?? 'horizontal',
        DefaultRouting: doc.DefaultRouting ?? 'orthogonal',
    };
}

/** Propose snapshots in persistence order without sorting live arrays or overriding host defaults. */
export function OrderedDiagramSnapshot(doc: DiagramDocument): DiagramDocument {
    return {
        ...doc,
        Nodes: doc.Nodes.slice().sort(CompareDiagramOrder),
        Edges: doc.Edges.slice().sort(CompareDiagramOrder),
        Groups: doc.Groups.slice().sort(CompareDiagramOrder),
        ...(doc.Annotations && { Annotations: doc.Annotations.slice().sort(CompareDiagramOrder) }),
    };
}

export function SerializeDiagramJson(doc: DiagramDocument, pretty: boolean, maxTokens?: number): string {
    return prepareDocument(doc, { wire: true, maxTokens }, pretty).raw;
}

export function ValidateDiagramDocument(doc: DiagramDocument, maxTokens?: number): DiagramValidationIssue[] {
    const issues: DiagramValidationIssue[] = [];
    try {
        NormalizeDiagramDocument(doc, { issues, maxTokens });
    } catch (error) {
        if (!(error instanceof DiagramModelError)) throw error;
        issues.push({ Severity: 'error', Code: error.Code, Path: error.Path, Message: error.message });
    }
    return issues;
}
