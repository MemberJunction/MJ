/**
 * Pure L0 validation, versioned JSON import/export, standalone SVG vector export,
 * and Mermaid flowchart export for `@memberjunction/diagram-core`.
 */
import { CanonicalDiagramKey, DiagramIdMap, DiagramIdSet } from './ids.js';
import { DEFAULT_ERD_HEADER_HEIGHT_PX, DEFAULT_ERD_ROW_HEIGHT_PX, ResolveVisibleErdFields } from './erd-layout.js';
import { EstimateDiagramEdgeLabelSize } from './layout.js';
import { RESTRICTED_CARD_PLACEHOLDER_LABEL } from './scene.js';
import {
    ExportErdDiagramToMermaid,
    UpgradeLegacyDiagramDocument,
    ValidateDiagramV2Extensions,
} from './v2-validation.js';
import { ComputeDiagramRoutes, GetEffectiveNodePorts, type DiagramRouteResult } from './routing.js';
import {
    DIAGRAM_SCHEMA_VERSION,
    type DiagramBadge,
    type DiagramBadgeTone,
    type DiagramDocument,
    type DiagramEdge,
    type DiagramEdgeLineStyle,
    type DiagramEdgeRouting,
    type DiagramGroup,
    type DiagramLayoutDirection,
    type DiagramMarkerKind,
    type DiagramNode,
    type DiagramNodeStatus,
    type DiagramPoint,
    type DiagramPort,
    type DiagramShapeKind,
    type DiagramSide,
    type DiagramValidationIssue,
} from './types.js';
import { ComputeDocumentBounds } from './viewport.js';

/** Default outer padding (px) around exported SVG vector diagrams. */
const DEFAULT_SVG_EXPORT_PADDING_PX = 36;
/** Maximum allowed group nesting chain when checking for cyclic parent references. */
const MAX_GROUP_CYCLE_DEPTH = 64;

const VALID_SHAPE_KINDS: ReadonlySet<string> = new Set<DiagramShapeKind>([
    'process',
    'decision',
    'start-end',
    'database',
    'note',
    'swimlane',
    'group',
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
    'custom',
]);

const VALID_PORT_DIRECTIONS: ReadonlySet<string> = new Set<DiagramPort['Direction']>(['input', 'output', 'both']);
const VALID_SIDES: ReadonlySet<string> = new Set<DiagramSide>(['left', 'right', 'top', 'bottom', 'auto']);
const VALID_ROUTINGS: ReadonlySet<string> = new Set<DiagramEdgeRouting>(['orthogonal', 'curved', 'straight']);
const VALID_LINE_STYLES: ReadonlySet<string> = new Set<DiagramEdgeLineStyle>(['solid', 'dashed', 'dotted']);
const VALID_MARKERS: ReadonlySet<string> = new Set<DiagramMarkerKind>(['none', 'arrow', 'open-arrow', 'diamond', 'circle', 'one', 'zero-or-one', 'one-or-many', 'zero-or-many']);
const VALID_NODE_STATUSES: ReadonlySet<string> = new Set<DiagramNodeStatus>([
    'default',
    'success',
    'error',
    'warning',
    'running',
    'disabled',
    'pending',
    'skipped',
]);
const VALID_BADGE_TONES: ReadonlySet<string> = new Set<DiagramBadgeTone>([
    'neutral',
    'brand',
    'success',
    'warning',
    'error',
    'info',
]);

/** Visual palette for standalone SVG export (can use CSS custom properties or concrete theme values). */
export interface DiagramSvgExportTheme {
    Background: string;
    Surface: string;
    SurfaceCard: string;
    Border: string;
    BorderStrong: string;
    TextPrimary: string;
    TextSecondary: string;
    Accent: string;
    EdgeStroke: string;
}

/** Optional settings for `ExportDiagramToSvg`. */
export interface DiagramSvgExportOptions {
    Padding?: number;
    Theme?: Partial<DiagramSvgExportTheme>;
    /** When true (default), references MJ semantic CSS variables with clean light-mode fallbacks. */
    UseSemanticTokens?: boolean;
    /** Optional effective routing style overriding `doc.DefaultRouting` for edges without per-edge `Routing`. */
    DefaultRouting?: DiagramEdgeRouting;
    /** Optional effective flow direction overriding `doc.Direction`. */
    DefaultDirection?: DiagramLayoutDirection;
    /** When true, masks all live data cards as "Restricted card" for detached export. */
    MaskLiveCards?: boolean;
}

const DEFAULT_SVG_TOKEN_THEME: DiagramSvgExportTheme = {
    Background: 'var(--mj-bg-canvas, #f8fafc)',
    Surface: 'var(--mj-bg-surface, #ffffff)',
    SurfaceCard: 'var(--mj-bg-surface-card, #f1f5f9)',
    Border: 'var(--mj-border-default, #cbd5e1)',
    BorderStrong: 'var(--mj-border-strong, #94a3b8)',
    TextPrimary: 'var(--mj-text-primary, #1e293b)',
    TextSecondary: 'var(--mj-text-secondary, #475569)',
    Accent: 'var(--mj-brand-primary, #0076b6)',
    EdgeStroke: 'var(--mj-text-muted, #64748b)',
};

const DEFAULT_SVG_STATIC_THEME: DiagramSvgExportTheme = {
    Background: '#f8fafc',
    Surface: '#ffffff',
    SurfaceCard: '#f1f5f9',
    Border: '#cbd5e1',
    BorderStrong: '#94a3b8',
    TextPrimary: '#1e293b',
    TextSecondary: '#475569',
    Accent: '#0076b6',
    EdgeStroke: '#64748b',
};

/**
 * Validates structural invariants of a `DiagramDocument`: schema version,
 * canonical ID uniqueness, valid geometry, non-dangling edge/group references,
 * and acyclic group nesting.
 */
export function ValidateDiagramDocument(doc: DiagramDocument): DiagramValidationIssue[] {
    const issues: DiagramValidationIssue[] = [];
    if (doc.SchemaVersion !== undefined) {
        if (!Number.isInteger(doc.SchemaVersion) || doc.SchemaVersion < 1) {
            issues.push({
                Code: 'invalid-schema-version',
                Severity: 'error',
                Message: `Unsupported diagram schema version ${String(doc.SchemaVersion)}; expected 1..${DIAGRAM_SCHEMA_VERSION}.`,
            });
        } else if (doc.SchemaVersion > DIAGRAM_SCHEMA_VERSION) {
            issues.push({
                Code: 'future-schema-version',
                Severity: 'error',
                Message: `Unsupported future diagram schema version ${String(doc.SchemaVersion)}; max supported is ${DIAGRAM_SCHEMA_VERSION}.`,
            });
        }
    }

    const nodeIDs = new DiagramIdSet();
    const groupIDs = new DiagramIdSet();
    const edgeIDs = new DiagramIdSet();
    const groupByID = new DiagramIdMap<DiagramGroup>();

    for (const group of doc.Groups) {
        if (groupIDs.Has(group.ID)) {
            issues.push({ Code: 'duplicate-id', Severity: 'error', ElementID: group.ID, Message: `Duplicate group ID "${group.ID}".` });
        }
        groupIDs.Add(group.ID);
        groupByID.Set(group.ID, group);
        if (!isFiniteSize(group.Position.X, group.Position.Y, group.Size.Width, group.Size.Height)) {
            issues.push({ Code: 'invalid-geometry', Severity: 'error', ElementID: group.ID, Message: `Group "${group.ID}" has non-finite or non-positive geometry.` });
        }
    }

    const nodeByID = new DiagramIdMap<DiagramNode>();
    for (const node of doc.Nodes) {
        if (nodeIDs.Has(node.ID)) {
            issues.push({ Code: 'duplicate-id', Severity: 'error', ElementID: node.ID, Message: `Duplicate node ID "${node.ID}".` });
        }
        nodeIDs.Add(node.ID);
        nodeByID.Set(node.ID, node);
        const portIDs = new DiagramIdSet();
        for (const port of node.Ports) {
            if (portIDs.Has(port.ID)) {
                issues.push({
                    Code: 'duplicate-id',
                    Severity: 'error',
                    ElementID: port.ID,
                    Message: `Duplicate port ID "${port.ID}" on node "${node.ID}".`,
                });
            }
            portIDs.Add(port.ID);
        }
        if (!isFiniteSize(node.Position.X, node.Position.Y, node.Size.Width, node.Size.Height)) {
            issues.push({ Code: 'invalid-geometry', Severity: 'error', ElementID: node.ID, Message: `Node "${node.ID}" has non-finite or non-positive geometry.` });
        }
        if (node.GroupID && !groupIDs.Has(node.GroupID)) {
            issues.push({
                Code: 'dangling-group-reference',
                Severity: 'error',
                ElementID: node.ID,
                Message: `Node "${node.ID}" references unknown group "${node.GroupID}".`,
            });
        }
    }

    for (const group of doc.Groups) {
        if (group.ParentGroupID && !groupIDs.Has(group.ParentGroupID)) {
            issues.push({
                Code: 'dangling-group-reference',
                Severity: 'error',
                ElementID: group.ID,
                Message: `Group "${group.ID}" references unknown parent group "${group.ParentGroupID}".`,
            });
        } else if (hasGroupCycle(groupByID, group.ID)) {
            issues.push({
                Code: 'cyclic-group-hierarchy',
                Severity: 'error',
                ElementID: group.ID,
                Message: `Group "${group.ID}" is part of a cyclic parent group hierarchy.`,
            });
        }
    }

    for (const edge of doc.Edges) {
        if (edgeIDs.Has(edge.ID)) {
            issues.push({ Code: 'duplicate-id', Severity: 'error', ElementID: edge.ID, Message: `Duplicate edge ID "${edge.ID}".` });
        }
        edgeIDs.Add(edge.ID);
        const srcNode = nodeByID.Get(edge.SourceNodeID);
        const tgtNode = nodeByID.Get(edge.TargetNodeID);
        if (!srcNode || !tgtNode) {
            issues.push({
                Code: 'dangling-edge-endpoint',
                Severity: 'error',
                ElementID: edge.ID,
                Message: `Edge "${edge.ID}" references missing source ("${edge.SourceNodeID}") or target ("${edge.TargetNodeID}").`,
            });
            continue;
        }
        if (edge.SourcePortID && !GetEffectiveNodePorts(srcNode).some((p) => CanonicalDiagramKey(p.ID) === CanonicalDiagramKey(edge.SourcePortID!))) {
            issues.push({
                Code: 'dangling-edge-endpoint',
                Severity: 'error',
                ElementID: edge.ID,
                Message: `Edge "${edge.ID}" references missing source port "${edge.SourcePortID}" on node "${srcNode.ID}".`,
            });
        }
        if (edge.TargetPortID && !GetEffectiveNodePorts(tgtNode).some((p) => CanonicalDiagramKey(p.ID) === CanonicalDiagramKey(edge.TargetPortID!))) {
            issues.push({
                Code: 'dangling-edge-endpoint',
                Severity: 'error',
                ElementID: edge.ID,
                Message: `Edge "${edge.ID}" references missing target port "${edge.TargetPortID}" on node "${tgtNode.ID}".`,
            });
        }
    }

    issues.push(...ValidateDiagramV2Extensions(doc).filter((v) => v.Code !== 'invalid-schema-version' && v.Code !== 'future-schema-version'));
    return issues;
}

function isFiniteSize(x: number, y: number, w: number, h: number): boolean {
    return Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0;
}

function hasGroupCycle(groupByID: DiagramIdMap<DiagramGroup>, startID: string): boolean {
    const startKey = CanonicalDiagramKey(startID);
    const seen = new Set<string>([startKey]);
    let cur = groupByID.Get(startID)?.ParentGroupID;
    let steps = 0;
    while (cur && steps < MAX_GROUP_CYCLE_DEPTH) {
        const key = CanonicalDiagramKey(cur);
        if (seen.has(key)) return true;
        seen.add(key);
        cur = groupByID.Get(cur)?.ParentGroupID;
        steps++;
    }
    return steps >= MAX_GROUP_CYCLE_DEPTH;
}

/**
 * Serializes a `DiagramDocument` into formatted, versioned JSON (`SchemaVersion: 1`).
 */
export function ExportDiagramToJson(doc: DiagramDocument, pretty: boolean = true): string {
    const payload: DiagramDocument = {
        ...doc,
        SchemaVersion: DIAGRAM_SCHEMA_VERSION,
    };
    return JSON.stringify(payload, null, pretty ? 2 : undefined);
}

/**
 * Parses and strictly validates a JSON-serialized `DiagramDocument`.
 * Throws a descriptive Error if syntax, shape, or structural invariants fail.
 */
export function ImportDiagramFromJson(raw: string): DiagramDocument {
    let parsed: unknown;
    try {
        parsed = JSON.parse(raw);
    } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        throw new Error(`Invalid diagram JSON: ${detail}`);
    }
    if (!isRecord(parsed)) {
        throw new Error('Diagram JSON must be an object.');
    }
    const rawSchemaEarly = parsed['SchemaVersion'];
    if (rawSchemaEarly !== undefined) {
        if (typeof rawSchemaEarly !== 'number' || !Number.isInteger(rawSchemaEarly) || rawSchemaEarly < 1) {
            throw new Error(`Unsupported diagram SchemaVersion ${String(rawSchemaEarly)}; expected 1..${DIAGRAM_SCHEMA_VERSION}.`);
        }
        if (rawSchemaEarly > DIAGRAM_SCHEMA_VERSION) {
            throw new Error(`Unsupported future diagram SchemaVersion ${rawSchemaEarly}; max supported is ${DIAGRAM_SCHEMA_VERSION}.`);
        }
    }
    if (typeof parsed['ID'] !== 'string' || !parsed['ID'].trim()) {
        throw new Error('Diagram JSON must be an object with a non-empty string "ID".');
    }
    if (!Array.isArray(parsed['Nodes']) || !Array.isArray(parsed['Edges'])) {
        throw new Error('Diagram JSON must contain "Nodes" and "Edges" arrays.');
    }
    const groupsRaw = parsed['Groups'] ?? [];
    if (!Array.isArray(groupsRaw)) {
        throw new Error('Diagram JSON "Groups" must be an array when provided.');
    }

    const rawSchema = rawSchemaEarly as number | undefined;
    const rawDirection = parsed['Direction'];
    if (rawDirection !== undefined && rawDirection !== 'horizontal' && rawDirection !== 'vertical') {
        throw new Error(`Invalid diagram Direction "${String(rawDirection)}".`);
    }
    const rawDefaultRouting = parsed['DefaultRouting'];
    if (rawDefaultRouting !== undefined && (typeof rawDefaultRouting !== 'string' || !VALID_ROUTINGS.has(rawDefaultRouting))) {
        throw new Error(`Invalid diagram DefaultRouting "${String(rawDefaultRouting)}".`);
    }
    const rawTitle = parsed['Title'];
    if (rawTitle !== undefined && typeof rawTitle !== 'string') {
        throw new Error('Diagram JSON "Title" must be a string when provided.');
    }
    const rawGridSize = parsed['GridSize'];
    if (rawGridSize !== undefined && (typeof rawGridSize !== 'number' || !Number.isFinite(rawGridSize) || rawGridSize <= 0)) {
        throw new Error('Diagram JSON "GridSize" must be a positive finite number when provided.');
    }
    const rawMetadata = parsed['Metadata'];
    if (rawMetadata !== undefined && !isRecord(rawMetadata)) {
        throw new Error('Diagram JSON "Metadata" must be an object when provided.');
    }

    const rawDoc: DiagramDocument = {
        SchemaVersion: rawSchema ?? DIAGRAM_SCHEMA_VERSION,
        ID: parsed['ID'].trim(),
        Title: rawTitle,
        Description: optionalString(parsed['Description'], 'Description', 'Diagram'),
        Direction: rawDirection ?? 'horizontal',
        DefaultRouting: (rawDefaultRouting as DiagramEdgeRouting | undefined) ?? 'orthogonal',
        GridSize: rawGridSize,
        Preset: parsed['Preset'] as DiagramDocument['Preset'],
        Pages: Array.isArray(parsed['Pages']) ? (parsed['Pages'] as DiagramDocument['Pages']) : undefined,
        Layers: Array.isArray(parsed['Layers']) ? (parsed['Layers'] as DiagramDocument['Layers']) : undefined,
        Annotations: Array.isArray(parsed['Annotations']) ? (parsed['Annotations'] as DiagramDocument['Annotations']) : undefined,
        Theme: isRecord(parsed['Theme']) ? (parsed['Theme'] as unknown as DiagramDocument['Theme']) : undefined,
        InitialViewport: isRecord(parsed['InitialViewport'])
            ? (parsed['InitialViewport'] as unknown as DiagramDocument['InitialViewport'])
            : undefined,
        Nodes: parsed['Nodes'].map(parseNode),
        Edges: parsed['Edges'].map(parseEdge),
        Groups: groupsRaw.map(parseGroup),
        Metadata: rawMetadata,
    };

    const doc = rawDoc.SchemaVersion === 1 || rawSchema === undefined ? UpgradeLegacyDiagramDocument(rawDoc) : rawDoc;
    const issues = ValidateDiagramDocument(doc).filter((i) => i.Severity === 'error');
    if (issues.length > 0) {
        throw new Error(`Invalid diagram document: ${issues.map((i) => i.Message).join('; ')}`);
    }
    return doc;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function requireNonEmptyString(value: unknown, field: string, owner: string): string {
    if (typeof value !== 'string' || !value.trim()) {
        throw new Error(`${owner} must have a non-empty string "${field}".`);
    }
    return value;
}

function optionalString(value: unknown, field: string, owner: string): string | undefined {
    if (value === undefined) return undefined;
    if (typeof value !== 'string') {
        throw new Error(`${owner} field "${field}" must be a string.`);
    }
    return value;
}

function optionalNullableString(value: unknown, field: string, owner: string): string | null | undefined {
    if (value === undefined || value === null) return value;
    if (typeof value !== 'string') {
        throw new Error(`${owner} field "${field}" must be a string or null.`);
    }
    return value;
}

function optionalBoolean(value: unknown, field: string, owner: string): boolean | undefined {
    if (value === undefined) return undefined;
    if (typeof value !== 'boolean') {
        throw new Error(`${owner} field "${field}" must be a boolean.`);
    }
    return value;
}

function optionalFiniteNumber(value: unknown, field: string, owner: string): number | undefined {
    if (value === undefined) return undefined;
    if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw new Error(`${owner} field "${field}" must be a finite number.`);
    }
    return value;
}

function parsePoint(raw: unknown, owner: string): DiagramPoint {
    if (!isRecord(raw) || typeof raw['X'] !== 'number' || typeof raw['Y'] !== 'number' || !Number.isFinite(raw['X']) || !Number.isFinite(raw['Y'])) {
        throw new Error(`${owner} must have finite numeric { X, Y } coordinates.`);
    }
    return { X: raw['X'], Y: raw['Y'] };
}

function parsePort(raw: unknown, nodeID: string, index: number): DiagramPort {
    const owner = `Node "${nodeID}" Port[${index}]`;
    if (!isRecord(raw)) {
        throw new Error(`${owner} must be an object.`);
    }
    const id = requireNonEmptyString(raw['ID'], 'ID', owner);
    const dir = raw['Direction'];
    if (typeof dir !== 'string' || !VALID_PORT_DIRECTIONS.has(dir)) {
        throw new Error(`${owner} has invalid Direction "${String(dir)}".`);
    }
    const side = raw['Side'];
    if (typeof side !== 'string' || !VALID_SIDES.has(side)) {
        throw new Error(`${owner} has invalid Side "${String(side)}".`);
    }
    const offsetRatio = optionalFiniteNumber(raw['OffsetRatio'], 'OffsetRatio', owner);
    if (offsetRatio !== undefined && (offsetRatio < 0 || offsetRatio > 1)) {
        throw new Error(`${owner} OffsetRatio must be between 0 and 1.`);
    }
    return {
        ID: id,
        Direction: dir as DiagramPort['Direction'],
        Side: side as DiagramSide,
        Label: optionalString(raw['Label'], 'Label', owner),
        Category: optionalString(raw['Category'], 'Category', owner),
        OffsetRatio: offsetRatio,
        Multiple: optionalBoolean(raw['Multiple'], 'Multiple', owner),
        Disabled: optionalBoolean(raw['Disabled'], 'Disabled', owner),
    };
}

function parseBadge(raw: unknown, nodeID: string, index: number): DiagramBadge {
    const owner = `Node "${nodeID}" Badge[${index}]`;
    if (!isRecord(raw)) {
        throw new Error(`${owner} must be an object.`);
    }
    const label = requireNonEmptyString(raw['Label'], 'Label', owner);
    const val = raw['Value'];
    if (typeof val !== 'string') {
        throw new Error(`${owner} must have a string "Value".`);
    }
    const tone = raw['Tone'];
    if (tone !== undefined && (typeof tone !== 'string' || !VALID_BADGE_TONES.has(tone))) {
        throw new Error(`${owner} has invalid Tone "${String(tone)}".`);
    }
    return {
        Label: label,
        Value: val,
        Tone: tone as DiagramBadgeTone | undefined,
        Icon: optionalString(raw['Icon'], 'Icon', owner),
        Color: optionalString(raw['Color'], 'Color', owner),
    };
}

function parseNode(raw: unknown, index: number): DiagramNode {
    const owner = `Node[${index}]`;
    if (!isRecord(raw)) {
        throw new Error(`${owner} must be an object.`);
    }
    const id = requireNonEmptyString(raw['ID'], 'ID', owner);
    const label = raw['Label'];
    if (typeof label !== 'string') {
        throw new Error(`Node "${id}" must have a string "Label".`);
    }
    const position = parsePoint(raw['Position'], `Node "${id}" Position`);
    const size = raw['Size'];
    if (
        !isRecord(size) ||
        typeof size['Width'] !== 'number' ||
        typeof size['Height'] !== 'number' ||
        !Number.isFinite(size['Width']) ||
        !Number.isFinite(size['Height']) ||
        size['Width'] <= 0 ||
        size['Height'] <= 0
    ) {
        throw new Error(`Node "${id}" must have positive finite Size { Width, Height }.`);
    }
    const kindRaw = raw['Kind'];
    if (kindRaw !== undefined && (typeof kindRaw !== 'string' || !VALID_SHAPE_KINDS.has(kindRaw))) {
        throw new Error(`Node "${id}" has invalid Kind "${String(kindRaw)}".`);
    }
    const statusRaw = raw['Status'];
    if (statusRaw !== undefined && (typeof statusRaw !== 'string' || !VALID_NODE_STATUSES.has(statusRaw))) {
        throw new Error(`Node "${id}" has invalid Status "${String(statusRaw)}".`);
    }
    const portsRaw = raw['Ports'] ?? [];
    if (!Array.isArray(portsRaw)) {
        throw new Error(`Node "${id}" "Ports" must be an array.`);
    }
    const badgesRaw = raw['Badges'];
    if (badgesRaw !== undefined && !Array.isArray(badgesRaw)) {
        throw new Error(`Node "${id}" "Badges" must be an array when provided.`);
    }
    const dataRaw = raw['Data'];
    if (dataRaw !== undefined && !isRecord(dataRaw)) {
        throw new Error(`Node "${id}" "Data" must be an object when provided.`);
    }
    return {
        ID: id,
        Kind: (kindRaw as DiagramShapeKind | undefined) ?? 'process',
        Type: optionalString(raw['Type'], 'Type', `Node "${id}"`),
        Label: label,
        Subtitle: optionalString(raw['Subtitle'], 'Subtitle', `Node "${id}"`),
        Description: optionalString(raw['Description'], 'Description', `Node "${id}"`),
        Icon: optionalString(raw['Icon'], 'Icon', `Node "${id}"`),
        AccentColor: optionalString(raw['AccentColor'], 'AccentColor', `Node "${id}"`),
        Status: statusRaw as DiagramNodeStatus | undefined,
        StatusMessage: optionalString(raw['StatusMessage'], 'StatusMessage', `Node "${id}"`),
        Position: position,
        Size: { Width: size['Width'], Height: size['Height'] },
        Ports: portsRaw.map((p, pi) => parsePort(p, id, pi)),
        GroupID: optionalNullableString(raw['GroupID'], 'GroupID', `Node "${id}"`),
        Locked: optionalBoolean(raw['Locked'], 'Locked', `Node "${id}"`),
        Collapsed: optionalBoolean(raw['Collapsed'], 'Collapsed', `Node "${id}"`),
        ZIndex: optionalFiniteNumber(raw['ZIndex'], 'ZIndex', `Node "${id}"`),
        Badges: badgesRaw ? badgesRaw.map((b, bi) => parseBadge(b, id, bi)) : undefined,
        PageID: optionalString(raw['PageID'], 'PageID', `Node "${id}"`),
        LayerID: optionalString(raw['LayerID'], 'LayerID', `Node "${id}"`),
        LayoutPin: raw['LayoutPin'] === 'user' || raw['LayoutPin'] === 'auto' ? raw['LayoutPin'] : undefined,
        ErdBinding: isRecord(raw['ErdBinding']) ? (raw['ErdBinding'] as unknown as DiagramNode['ErdBinding']) : undefined,
        Card: isRecord(raw['Card']) ? (raw['Card'] as unknown as DiagramNode['Card']) : undefined,
        BoundRecordHandle: isRecord(raw['BoundRecordHandle'])
            ? (raw['BoundRecordHandle'] as unknown as DiagramNode['BoundRecordHandle'])
            : undefined,
        Data: dataRaw,
    };
}

function parseEdge(raw: unknown, index: number): DiagramEdge {
    const owner = `Edge[${index}]`;
    if (!isRecord(raw)) {
        throw new Error(`${owner} must be an object.`);
    }
    const id = requireNonEmptyString(raw['ID'], 'ID', owner);
    const sourceNodeID = requireNonEmptyString(raw['SourceNodeID'], 'SourceNodeID', `Edge "${id}"`);
    const targetNodeID = requireNonEmptyString(raw['TargetNodeID'], 'TargetNodeID', `Edge "${id}"`);

    const sourceSide = raw['SourceSide'];
    if (sourceSide !== undefined && (typeof sourceSide !== 'string' || !VALID_SIDES.has(sourceSide))) {
        throw new Error(`Edge "${id}" has invalid SourceSide "${String(sourceSide)}".`);
    }
    const targetSide = raw['TargetSide'];
    if (targetSide !== undefined && (typeof targetSide !== 'string' || !VALID_SIDES.has(targetSide))) {
        throw new Error(`Edge "${id}" has invalid TargetSide "${String(targetSide)}".`);
    }
    const routing = raw['Routing'];
    if (routing !== undefined && (typeof routing !== 'string' || !VALID_ROUTINGS.has(routing))) {
        throw new Error(`Edge "${id}" has invalid Routing "${String(routing)}".`);
    }
    const lineStyle = raw['LineStyle'];
    if (lineStyle !== undefined && (typeof lineStyle !== 'string' || !VALID_LINE_STYLES.has(lineStyle))) {
        throw new Error(`Edge "${id}" has invalid LineStyle "${String(lineStyle)}".`);
    }
    const startMarker = raw['StartMarker'];
    if (startMarker !== undefined && (typeof startMarker !== 'string' || !VALID_MARKERS.has(startMarker))) {
        throw new Error(`Edge "${id}" has invalid StartMarker "${String(startMarker)}".`);
    }
    const endMarker = raw['EndMarker'];
    if (endMarker !== undefined && (typeof endMarker !== 'string' || !VALID_MARKERS.has(endMarker))) {
        throw new Error(`Edge "${id}" has invalid EndMarker "${String(endMarker)}".`);
    }
    const waypointsRaw = raw['Waypoints'];
    if (waypointsRaw !== undefined && !Array.isArray(waypointsRaw)) {
        throw new Error(`Edge "${id}" "Waypoints" must be an array when provided.`);
    }
    const dataRaw = raw['Data'];
    if (dataRaw !== undefined && !isRecord(dataRaw)) {
        throw new Error(`Edge "${id}" "Data" must be an object when provided.`);
    }
    return {
        ID: id,
        SourceNodeID: sourceNodeID,
        SourcePortID: optionalString(raw['SourcePortID'], 'SourcePortID', `Edge "${id}"`),
        SourceSide: sourceSide as DiagramSide | undefined,
        TargetNodeID: targetNodeID,
        TargetPortID: optionalString(raw['TargetPortID'], 'TargetPortID', `Edge "${id}"`),
        TargetSide: targetSide as DiagramSide | undefined,
        Label: optionalString(raw['Label'], 'Label', `Edge "${id}"`),
        LabelDetail: optionalString(raw['LabelDetail'], 'LabelDetail', `Edge "${id}"`),
        Routing: routing as DiagramEdgeRouting | undefined,
        LineStyle: lineStyle as DiagramEdgeLineStyle | undefined,
        StartMarker: startMarker as DiagramMarkerKind | undefined,
        EndMarker: endMarker as DiagramMarkerKind | undefined,
        Animated: optionalBoolean(raw['Animated'], 'Animated', `Edge "${id}"`),
        Color: optionalString(raw['Color'], 'Color', `Edge "${id}"`),
        StrokeWidth: optionalFiniteNumber(raw['StrokeWidth'], 'StrokeWidth', `Edge "${id}"`),
        Waypoints: waypointsRaw ? waypointsRaw.map((wp, wi) => parsePoint(wp, `Edge "${id}" Waypoints[${wi}]`)) : undefined,
        PageID: optionalString(raw['PageID'], 'PageID', `Edge "${id}"`),
        LayerID: optionalString(raw['LayerID'], 'LayerID', `Edge "${id}"`),
        Origin: raw['Origin'] === 'schema' || raw['Origin'] === 'user' ? raw['Origin'] : undefined,
        ForeignKey: isRecord(raw['ForeignKey']) ? (raw['ForeignKey'] as unknown as DiagramEdge['ForeignKey']) : undefined,
        Hidden: optionalBoolean(raw['Hidden'], 'Hidden', `Edge "${id}"`),
        SourceCardinality: optionalString(raw['SourceCardinality'], 'SourceCardinality', `Edge "${id}"`) as DiagramEdge['SourceCardinality'],
        TargetCardinality: optionalString(raw['TargetCardinality'], 'TargetCardinality', `Edge "${id}"`) as DiagramEdge['TargetCardinality'],
        Data: dataRaw,
    };
}

function parseGroup(raw: unknown, index: number): DiagramGroup {
    const owner = `Group[${index}]`;
    if (!isRecord(raw)) {
        throw new Error(`${owner} must be an object.`);
    }
    const id = requireNonEmptyString(raw['ID'], 'ID', owner);
    const label = raw['Label'];
    if (typeof label !== 'string') {
        throw new Error(`Group "${id}" must have a string "Label".`);
    }
    const position = parsePoint(raw['Position'], `Group "${id}" Position`);
    const size = raw['Size'];
    if (
        !isRecord(size) ||
        typeof size['Width'] !== 'number' ||
        typeof size['Height'] !== 'number' ||
        !Number.isFinite(size['Width']) ||
        !Number.isFinite(size['Height']) ||
        size['Width'] <= 0 ||
        size['Height'] <= 0
    ) {
        throw new Error(`Group "${id}" must have positive finite Size { Width, Height }.`);
    }
    const kindRaw = raw['Kind'];
    if (kindRaw !== undefined && kindRaw !== 'swimlane' && kindRaw !== 'group') {
        throw new Error(`Group "${id}" has invalid Kind "${String(kindRaw)}".`);
    }
    const dataRaw = raw['Data'];
    if (dataRaw !== undefined && !isRecord(dataRaw)) {
        throw new Error(`Group "${id}" "Data" must be an object when provided.`);
    }
    const orientationRaw = raw['Orientation'];
    if (orientationRaw !== undefined && orientationRaw !== 'horizontal' && orientationRaw !== 'vertical') {
        throw new Error(`Group "${id}" has invalid Orientation "${String(orientationRaw)}".`);
    }
    return {
        ID: id,
        Kind: kindRaw === 'swimlane' ? 'swimlane' : 'group',
        Label: label,
        Subtitle: optionalString(raw['Subtitle'], 'Subtitle', `Group "${id}"`),
        AccentColor: optionalString(raw['AccentColor'], 'AccentColor', `Group "${id}"`),
        Position: position,
        Size: { Width: size['Width'], Height: size['Height'] },
        ParentGroupID: optionalNullableString(raw['ParentGroupID'], 'ParentGroupID', `Group "${id}"`),
        Padding: optionalFiniteNumber(raw['Padding'], 'Padding', `Group "${id}"`),
        HeaderHeight: optionalFiniteNumber(raw['HeaderHeight'], 'HeaderHeight', `Group "${id}"`),
        Orientation: orientationRaw as 'horizontal' | 'vertical' | undefined,
        Collapsed: optionalBoolean(raw['Collapsed'], 'Collapsed', `Group "${id}"`),
        Locked: optionalBoolean(raw['Locked'], 'Locked', `Group "${id}"`),
        PageID: optionalString(raw['PageID'], 'PageID', `Group "${id}"`),
        LayerID: optionalString(raw['LayerID'], 'LayerID', `Group "${id}"`),
        ZIndex: optionalFiniteNumber(raw['ZIndex'], 'ZIndex', `Group "${id}"`),
        SchemaName: optionalString(raw['SchemaName'], 'SchemaName', `Group "${id}"`),
        AutoSize: optionalBoolean(raw['AutoSize'], 'AutoSize', `Group "${id}"`),
        Binding: isRecord(raw['Binding']) ? (raw['Binding'] as unknown as DiagramGroup['Binding']) : undefined,
        Data: dataRaw,
    };
}

function escapeXml(value: string): string {
    return value
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&apos;');
}

function resolveSvgTheme(options?: DiagramSvgExportOptions): DiagramSvgExportTheme {
    const base = options?.UseSemanticTokens === false ? DEFAULT_SVG_STATIC_THEME : DEFAULT_SVG_TOKEN_THEME;
    return { ...base, ...(options?.Theme ?? {}) };
}

/**
 * Exports a `DiagramDocument` to a clean, self-contained vector SVG string
 * containing swimlanes/groups, stencil shapes, routed edges with arrowheads,
 * and unobstructed edge label pills.
 */
export function ExportDiagramToSvg(doc: DiagramDocument, options?: DiagramSvgExportOptions): string {
    const theme = resolveSvgTheme(options);
    const pad = options?.Padding ?? DEFAULT_SVG_EXPORT_PADDING_PX;
    const routes = ComputeDiagramRoutes(doc, {
        EstimateLabelSize: EstimateDiagramEdgeLabelSize,
        DefaultRouting: options?.DefaultRouting,
        DefaultDirection: options?.DefaultDirection,
    });

    const routeBounds = [...routes.Values()].map((r) => r.Bounds);
    const bounds = ComputeDocumentBounds(doc, { ExtraBounds: routeBounds }) ?? {
        MinX: 0,
        MinY: 0,
        MaxX: 640,
        MaxY: 360,
        Width: 640,
        Height: 360,
    };

    const vx = Math.floor(bounds.MinX - pad);
    const vy = Math.floor(bounds.MinY - pad);
    const vw = Math.ceil(bounds.Width + pad * 2);
    const vh = Math.ceil(bounds.Height + pad * 2);

    const parts: string[] = [
        `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vx} ${vy} ${vw} ${vh}" width="${vw}" height="${vh}" role="img" aria-label="${escapeXml(doc.Title ?? 'Diagram')}">`,
        `<title>${escapeXml(doc.Title ?? 'Diagram')}</title>`,
        buildSvgDefs(theme),
        `<rect x="${vx}" y="${vy}" width="${vw}" height="${vh}" fill="${escapeXml(theme.Background)}" />`,
    ];

    const maskLive = options?.MaskLiveCards ?? false;
    for (const group of doc.Groups) {
        const safeGroup = maskLive && group.Binding ? { ...group, Label: RESTRICTED_CARD_PLACEHOLDER_LABEL, Subtitle: undefined } : group;
        parts.push(renderSvgGroup(safeGroup, theme));
    }
    for (const edge of doc.Edges) {
        if (edge.Hidden) continue;
        const route = routes.Get(edge.ID);
        if (route) parts.push(renderSvgEdge(edge, route, theme));
    }
    for (const node of doc.Nodes) {
        if (node.BoundRecordHandle) continue;
        parts.push(renderSvgNode(node, theme, maskLive));
    }
    for (const ann of doc.Annotations ?? []) {
        const text = maskLive && ann.Card ? RESTRICTED_CARD_PLACEHOLDER_LABEL : ann.Text;
        parts.push(
            `<g data-annotation-id="${escapeXml(ann.ID)}"><rect x="${ann.Position.X}" y="${ann.Position.Y}" width="${ann.Size.Width}" height="${ann.Size.Height}" rx="8" fill="${escapeXml(theme.SurfaceCard)}" stroke="${escapeXml(theme.BorderStrong)}" stroke-width="1.2"/><text x="${ann.Position.X + 12}" y="${ann.Position.Y + 22}" font-family="system-ui, sans-serif" font-size="12" fill="${escapeXml(theme.TextPrimary)}">${escapeXml(text)}</text></g>`,
        );
    }

    parts.push('</svg>');
    return parts.join('\n');
}

function buildSvgDefs(theme: DiagramSvgExportTheme): string {
    const stroke = escapeXml(theme.EdgeStroke);
    return [
        '<defs>',
        `<marker id="mj-exp-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse"><path d="M 0 1 L 10 5 L 0 9 z" fill="${stroke}"/></marker>`,
        `<marker id="mj-exp-open" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse"><path d="M 1 1 L 9 5 L 1 9" fill="none" stroke="${stroke}" stroke-width="1.8" stroke-linecap="round"/></marker>`,
        `<marker id="mj-exp-diamond" viewBox="0 0 12 10" refX="10" refY="5" markerWidth="9" markerHeight="8" orient="auto-start-reverse"><path d="M 1 5 L 6 1 L 11 5 L 6 9 z" fill="${stroke}"/></marker>`,
        `<marker id="mj-exp-circle" viewBox="0 0 10 10" refX="5" refY="5" markerWidth="7" markerHeight="7" orient="auto"><circle cx="5" cy="5" r="3.5" fill="${stroke}"/></marker>`,
        `<marker id="mj-exp-one" viewBox="0 0 14 12" refX="12" refY="6" markerWidth="12" markerHeight="10" orient="auto-start-reverse"><path d="M 6 1 L 6 11 M 10 1 L 10 11" fill="none" stroke="${stroke}" stroke-width="1.6" stroke-linecap="round"/></marker>`,
        `<marker id="mj-exp-zero-one" viewBox="0 0 18 12" refX="16" refY="6" markerWidth="14" markerHeight="10" orient="auto-start-reverse"><circle cx="5" cy="6" r="3" fill="${escapeXml(theme.Background)}" stroke="${stroke}" stroke-width="1.5"/><path d="M 12 1 L 12 11" fill="none" stroke="${stroke}" stroke-width="1.6" stroke-linecap="round"/></marker>`,
        `<marker id="mj-exp-one-many" viewBox="0 0 16 12" refX="14" refY="6" markerWidth="14" markerHeight="10" orient="auto-start-reverse"><path d="M 4 1 L 4 11 M 6 6 L 14 1 M 6 6 L 14 6 M 6 6 L 14 11" fill="none" stroke="${stroke}" stroke-width="1.5" stroke-linecap="round"/></marker>`,
        `<marker id="mj-exp-zero-many" viewBox="0 0 18 12" refX="16" refY="6" markerWidth="15" markerHeight="10" orient="auto-start-reverse"><circle cx="4" cy="6" r="2.8" fill="${escapeXml(theme.Background)}" stroke="${stroke}" stroke-width="1.5"/><path d="M 8 6 L 16 1 M 8 6 L 16 6 M 8 6 L 16 11" fill="none" stroke="${stroke}" stroke-width="1.5" stroke-linecap="round"/></marker>`,
        '</defs>',
    ].join('');
}

function markerUrl(kind: DiagramEdge['EndMarker'], isEnd: boolean): string {
    const resolved = kind ?? (isEnd ? 'arrow' : 'none');
    switch (resolved) {
        case 'arrow': return 'url(#mj-exp-arrow)';
        case 'open-arrow': return 'url(#mj-exp-open)';
        case 'diamond': return 'url(#mj-exp-diamond)';
        case 'circle': return 'url(#mj-exp-circle)';
        case 'one': return 'url(#mj-exp-one)';
        case 'zero-or-one': return 'url(#mj-exp-zero-one)';
        case 'one-or-many': return 'url(#mj-exp-one-many)';
        case 'zero-or-many': return 'url(#mj-exp-zero-many)';
        default: return '';
    }
}

function renderSvgGroup(group: DiagramGroup, theme: DiagramSvgExportTheme): string {
    const { X, Y } = group.Position;
    const { Width, Height } = group.Size;
    const headerH = group.HeaderHeight ?? 36;
    const dash = group.Kind === 'swimlane' ? '' : ' stroke-dasharray="6 4"';
    const accent = escapeXml(group.AccentColor ?? theme.Accent);
    return [
        `<g data-group-id="${escapeXml(group.ID)}">`,
        `<rect x="${X}" y="${Y}" width="${Width}" height="${Height}" rx="12" fill="${escapeXml(theme.SurfaceCard)}" fill-opacity="0.72" stroke="${escapeXml(theme.BorderStrong)}" stroke-width="1.5"${dash}/>`,
        `<rect x="${X}" y="${Y}" width="${Width}" height="${headerH}" rx="12" fill="${accent}" fill-opacity="0.12"/>`,
        `<text x="${X + 14}" y="${Y + Math.round(headerH * 0.65)}" font-family="system-ui, sans-serif" font-size="13" font-weight="600" fill="${escapeXml(theme.TextPrimary)}">${escapeXml(group.Label)}</text>`,
        '</g>',
    ].join('');
}

function renderSvgEdge(edge: DiagramEdge, route: DiagramRouteResult, theme: DiagramSvgExportTheme): string {
    const stroke = escapeXml(edge.Color ?? theme.EdgeStroke);
    const width = edge.StrokeWidth ?? 2;
    const dash = edge.LineStyle === 'dashed' ? ' stroke-dasharray="7 4"' : edge.LineStyle === 'dotted' ? ' stroke-dasharray="2.5 3.5"' : '';
    const startAttr = markerUrl(edge.StartMarker, false);
    const endAttr = markerUrl(edge.EndMarker, true);
    const markers = `${startAttr ? ` marker-start="${startAttr}"` : ''}${endAttr ? ` marker-end="${endAttr}"` : ''}`;

    const elements: string[] = [
        `<g data-edge-id="${escapeXml(edge.ID)}">`,
        `<path d="${escapeXml(route.PathD)}" fill="none" stroke="${stroke}" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round"${dash}${markers}/>`,
    ];
    if (edge.Label) {
        const lr = route.LabelRect;
        elements.push(
            `<rect x="${lr.X}" y="${lr.Y}" width="${lr.Width}" height="${lr.Height}" rx="${Math.round(lr.Height / 2)}" fill="${escapeXml(theme.Surface)}" stroke="${escapeXml(theme.BorderStrong)}" stroke-width="1.2"/>`,
            `<text x="${route.LabelPoint.X}" y="${route.LabelPoint.Y + 4}" text-anchor="middle" font-family="system-ui, sans-serif" font-size="11.5" font-weight="500" fill="${escapeXml(theme.TextPrimary)}">${escapeXml(edge.Label)}</text>`,
        );
    }
    elements.push('</g>');
    return elements.join('');
}

function renderSvgNode(node: DiagramNode, theme: DiagramSvgExportTheme, maskLive = false): string {
    const { X, Y } = node.Position;
    const { Width, Height } = node.Size;
    const cx = X + Width / 2;
    const cy = Y + Height / 2;
    const accent = escapeXml(node.AccentColor ?? theme.Accent);
    const fill = escapeXml(theme.Surface);
    const border = escapeXml(theme.BorderStrong);
    const masked = maskLive && Boolean(node.Card);
    const labelText = masked ? RESTRICTED_CARD_PLACEHOLDER_LABEL : node.Label;
    const subtitleText = masked ? undefined : node.Subtitle;

    if (!masked && node.Kind === 'table' && node.ErdBinding) {
        return renderSvgErdTableNode(node, theme, accent, fill, border);
    }

    const shapeMarkup = buildSvgStencilShape(node.Kind, X, Y, Width, Height, fill, border, accent);
    const subtitleY = subtitleText ? cy - 4 : cy + 4;
    const textParts: string[] = [
        `<text x="${cx}" y="${subtitleY}" text-anchor="middle" font-family="system-ui, sans-serif" font-size="13" font-weight="600" fill="${escapeXml(theme.TextPrimary)}">${escapeXml(labelText)}</text>`,
    ];
    if (subtitleText) {
        textParts.push(
            `<text x="${cx}" y="${cy + 14}" text-anchor="middle" font-family="system-ui, sans-serif" font-size="11" fill="${escapeXml(theme.TextSecondary)}">${escapeXml(subtitleText)}</text>`,
        );
    }
    return `<g data-node-id="${escapeXml(node.ID)}">${shapeMarkup}${textParts.join('')}</g>`;
}

function renderSvgErdTableNode(
    node: DiagramNode,
    theme: DiagramSvgExportTheme,
    accent: string,
    fill: string,
    border: string,
): string {
    const { X, Y } = node.Position;
    const { Width, Height } = node.Size;
    const fields = node.Collapsed || !node.ErdBinding ? [] : ResolveVisibleErdFields(node.ErdBinding);
    const parts: string[] = [
        `<g data-node-id="${escapeXml(node.ID)}" data-erd-entity="${escapeXml(node.ErdBinding?.EntityName ?? node.Label)}">`,
        `<rect x="${X}" y="${Y}" width="${Width}" height="${Height}" rx="10" fill="${fill}" stroke="${border}" stroke-width="1.4"/>`,
        `<rect x="${X}" y="${Y}" width="${Width}" height="4" rx="2" fill="${accent}"/>`,
        `<text x="${X + 12}" y="${Y + 24}" font-family="system-ui, sans-serif" font-size="13" font-weight="600" fill="${escapeXml(theme.TextPrimary)}">${escapeXml(node.Label)}</text>`,
        `<text x="${X + 12}" y="${Y + 42}" font-family="system-ui, sans-serif" font-size="10.5" fill="${escapeXml(theme.TextSecondary)}">${escapeXml(node.ErdBinding?.SchemaName ?? node.Subtitle ?? '')}</text>`,
        `<line x1="${X}" y1="${Y + DEFAULT_ERD_HEADER_HEIGHT_PX - 4}" x2="${X + Width}" y2="${Y + DEFAULT_ERD_HEADER_HEIGHT_PX - 4}" stroke="${escapeXml(theme.Border)}" stroke-width="1"/>`,
    ];
    fields.forEach((f, idx) => {
        const rowY = Y + DEFAULT_ERD_HEADER_HEIGHT_PX + idx * DEFAULT_ERD_ROW_HEIGHT_PX + 14;
        const prefix = f.PrimaryKey ? 'PK ' : '';
        parts.push(
            `<text x="${X + 12}" y="${rowY}" font-family="system-ui, sans-serif" font-size="11.5" font-weight="${f.PrimaryKey ? '600' : '400'}" fill="${escapeXml(theme.TextPrimary)}">${escapeXml(prefix + f.Name)}</text>`,
            `<text x="${X + Width - 10}" y="${rowY}" text-anchor="end" font-family="ui-monospace, monospace" font-size="10.5" fill="${escapeXml(theme.TextSecondary)}">${escapeXml(f.Type)}</text>`,
        );
    });
    parts.push('</g>');
    return parts.join('');
}

function buildSvgStencilShape(
    kind: DiagramShapeKind,
    x: number,
    y: number,
    w: number,
    h: number,
    fill: string,
    border: string,
    accent: string,
): string {
    switch (kind) {
        case 'decision': {
            const pts = `${x + w / 2},${y} ${x + w},${y + h / 2} ${x + w / 2},${y + h} ${x},${y + h / 2}`;
            return `<polygon points="${pts}" fill="${fill}" stroke="${accent}" stroke-width="2"/>`;
        }
        case 'start-end':
            return `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${Math.round(h / 2)}" fill="${fill}" stroke="${accent}" stroke-width="2"/>`;
        case 'database': {
            const ry = Math.min(14, Math.max(8, Math.round(h * 0.14)));
            const body = `M ${x} ${y + ry} L ${x} ${y + h - ry} A ${w / 2} ${ry} 0 0 0 ${x + w} ${y + h - ry} L ${x + w} ${y + ry}`;
            return `<path d="${body}" fill="${fill}" stroke="${accent}" stroke-width="1.8"/><ellipse cx="${x + w / 2}" cy="${y + ry}" rx="${w / 2}" ry="${ry}" fill="${fill}" stroke="${accent}" stroke-width="1.8"/>`;
        }
        case 'note': {
            const fold = 16;
            const path = `M ${x} ${y} L ${x + w - fold} ${y} L ${x + w} ${y + fold} L ${x + w} ${y + h} L ${x} ${y + h} Z`;
            const corner = `M ${x + w - fold} ${y} L ${x + w - fold} ${y + fold} L ${x + w} ${y + fold}`;
            return `<path d="${path}" fill="${fill}" stroke="${border}" stroke-width="1.5"/><path d="${corner}" fill="none" stroke="${border}" stroke-width="1.5"/>`;
        }
        default:
            return `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="10" fill="${fill}" stroke="${border}" stroke-width="1.5"/><rect x="${x}" y="${y}" width="5" height="${h}" rx="2.5" fill="${accent}"/>`;
    }
}

/** Complete lowercase set of Mermaid 11 flowchart lexer keyword tokens. */
const MERMAID_RESERVED_KEYWORDS: ReadonlySet<string> = new Set<string>([
    'end',
    'graph',
    'subgraph',
    'flowchart',
    'flowchart_elk',
    'direction',
    'style',
    'class',
    'classdef',
    'click',
    'linkstyle',
    'interpolate',
    'default',
    'call',
    'href',
    'acctitle',
    'accdescr',
    '_self',
    '_blank',
    '_parent',
    '_top',
    'lr',
    'rl',
    'tb',
    'bt',
    'td',
    'br',
    'v',
    'o',
    'x',
]);

function allocateMermaidId(raw: string, fallbackPrefix: string, fallbackIdx: number, used: Set<string>): string {
    const cleaned = raw.replace(/[^a-zA-Z0-9_]/g, '_');
    const startsAlpha = /^[a-zA-Z]/.test(cleaned);
    const isReserved = MERMAID_RESERVED_KEYWORDS.has(cleaned.toLowerCase());
    const base = startsAlpha && !isReserved ? cleaned : `${fallbackPrefix}_${isReserved ? cleaned : `${fallbackIdx}_${cleaned}`}`;
    if (!used.has(base)) {
        used.add(base);
        return base;
    }
    let suffix = 2;
    while (used.has(`${base}_${suffix}`)) {
        suffix++;
    }
    const unique = `${base}_${suffix}`;
    used.add(unique);
    return unique;
}

function escapeMermaidText(text: string): string {
    return text.replace(/"/g, '&quot;').replace(/\r?\n/g, '<br/>').replace(/\|/g, '/');
}

function formatMermaidNode(id: string, node: DiagramNode, maskLive = false): string {
    const label = escapeMermaidText(maskLive && node.Card ? RESTRICTED_CARD_PLACEHOLDER_LABEL : node.Label);
    switch (node.Kind) {
        case 'decision': return `${id}{"${label}"}`;
        case 'start-end': return `${id}(["${label}"])`;
        case 'database': return `${id}[("${label}")]`;
        case 'note': return `${id}>"${label}"]`;
        default: return `${id}["${label}"]`;
    }
}

/**
 * Exports a `DiagramDocument` into clean Mermaid `flowchart LR` / `TD` syntax
 * with collision-free identifiers, shape-appropriate node delimiters, subgraphs
 * for groups/swimlanes, and labeled edges.
 */
export function ExportDiagramToMermaid(doc: DiagramDocument, options?: { MaskLiveCards?: boolean }): string {
    if (doc.Preset === 'erd' && doc.Nodes.some((n) => Boolean(n.ErdBinding))) {
        return ExportErdDiagramToMermaid(doc);
    }
    const maskLive = options?.MaskLiveCards ?? false;
    const dir = doc.Direction === 'vertical' ? 'TD' : 'LR';
    const lines: string[] = [`flowchart ${dir}`];
    const usedIds = new Set<string>();
    const idMap = new DiagramIdMap<string>();
    const groupMermaidIds = new DiagramIdMap<string>();

    doc.Nodes.forEach((node, idx) => {
        idMap.Set(node.ID, allocateMermaidId(node.ID, 'n', idx, usedIds));
    });
    doc.Groups.forEach((group, gi) => {
        groupMermaidIds.Set(group.ID, allocateMermaidId(group.ID, 'g', gi, usedIds));
    });

    const groupedNodeKeys = new DiagramIdSet();
    for (const group of doc.Groups) {
        const groupKey = CanonicalDiagramKey(group.ID);
        const members = doc.Nodes.filter((n) => n.GroupID && CanonicalDiagramKey(n.GroupID) === groupKey);
        if (members.length === 0) continue;
        lines.push(`    subgraph ${groupMermaidIds.Get(group.ID)!}["${escapeMermaidText(group.Label)}"]`);
        for (const member of members) {
            groupedNodeKeys.Add(member.ID);
            lines.push(`        ${formatMermaidNode(idMap.Get(member.ID)!, member, maskLive)}`);
        }
        lines.push('    end');
    }

    for (const node of doc.Nodes) {
        if (!groupedNodeKeys.Has(node.ID)) {
            lines.push(`    ${formatMermaidNode(idMap.Get(node.ID)!, node, maskLive)}`);
        }
    }

    for (const edge of doc.Edges) {
        const src = idMap.Get(edge.SourceNodeID);
        const tgt = idMap.Get(edge.TargetNodeID);
        if (!src || !tgt) continue;
        const connector = edge.LineStyle === 'dashed' || edge.LineStyle === 'dotted' ? '-.->' : '-->';
        if (edge.Label?.trim()) {
            lines.push(`    ${src} ${connector}|"${escapeMermaidText(edge.Label.trim())}"| ${tgt}`);
        } else {
            lines.push(`    ${src} ${connector} ${tgt}`);
        }
    }

    return lines.join('\n');
}
