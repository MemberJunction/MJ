/**
 * Pure L0 Yjs CRDT codec for native v2 `DiagramDocument` artifacts (`RoomKind: 'diagram'`).
 *
 * Uses the canonical Yjs roots:
 *   `diagramMeta`, `pages`, `layers`, `nodes`, `edges`, `groups`, `annotations`
 *
 * Never serializes transient `LiveFrame`, `UserDecorationOverlay`, viewer filters,
 * or resolved live entity rows into the CRDT room.
 */
import * as Y from 'yjs';
import {
    ApplyErdSchemaRefreshToDocument,
    BuildErdNodePorts,
    BuildSchemaEdgeFromForeignKey,
    CanonicalDiagramKey,
    ComputeIncrementalErdLayout,
    CreateBoundRecordHandleId,
    CreateDiagramId,
    DIAGRAM_SCHEMA_VERSION,
    ExportDiagramToJson,
    ImportDiagramFromJson,
    SnapBoundRecordToAutoLayout,
    ValidateDiagramDocument,
    type DiagramAnnotation,
    type DiagramDocument,
    type DiagramEdge,
    type DiagramGroup,
    type DiagramLayer,
    type DiagramNode,
    type DiagramPage,
    type ErdLiveDiagramOperation,
    type ErdMetadataSnapshot,
} from '@memberjunction/diagram-core';

export const DIAGRAM_META_MAP = 'diagramMeta';
export const DIAGRAM_PAGES_MAP = 'pages';
export const DIAGRAM_LAYERS_MAP = 'layers';
export const DIAGRAM_NODES_MAP = 'nodes';
export const DIAGRAM_EDGES_MAP = 'edges';
export const DIAGRAM_GROUPS_MAP = 'groups';
export const DIAGRAM_ANNOTATIONS_MAP = 'annotations';
export const DIAGRAM_HANDLE_PINS_MAP = 'handlePins';
export const DIAGRAM_HANDLE_BADGES_MAP = 'handleBadges';

/** Forbidden payload keys that indicate attempted smuggling of live entity rows into durable CRDT state. */
const FORBIDDEN_LIVE_ROW_KEYS: ReadonlySet<string> = new Set([
    'LiveFrame',
    'LiveRecords',
    'ProjectedMembers',
    'ResolvedRows',
    'UserDecorationOverlay',
    'RawResults',
]);

/** Returns true when `doc` carries populated native Diagram CRDT roots. */
export function HasStructuredDiagram(doc: Y.Doc): boolean {
    return (
        doc.getMap(DIAGRAM_META_MAP).size > 0 ||
        doc.getMap(DIAGRAM_NODES_MAP).size > 0 ||
        doc.getMap(DIAGRAM_PAGES_MAP).size > 0
    );
}

/**
 * Hydrates a `Y.Doc` from canonical v2 (or upgraded v1) Diagram JSON.
 * Returns `false` if `rawContent` is not a valid DiagramDocument.
 */
export function PopulateDiagramCrdt(
    doc: Y.Doc,
    rawContent: string,
    options?: { Transact?: boolean; Origin?: string },
): boolean {
    try {
        const rawObj = JSON.parse(rawContent) as unknown;
        if (containsForbiddenLivePayload(rawObj)) {
            return false;
        }
    } catch {
        return false;
    }
    let parsed: DiagramDocument;
    try {
        parsed = ImportDiagramFromJson(rawContent);
    } catch {
        return false;
    }
    if (containsForbiddenLivePayload(parsed)) {
        return false;
    }

    const write = (): void => {
        const meta = doc.getMap<unknown>(DIAGRAM_META_MAP);
        meta.clear();
        meta.set('SchemaVersion', DIAGRAM_SCHEMA_VERSION);
        meta.set('ID', parsed.ID);
        if (parsed.Title !== undefined) meta.set('Title', parsed.Title);
        if (parsed.Description !== undefined) meta.set('Description', parsed.Description);
        if (parsed.Direction !== undefined) meta.set('Direction', parsed.Direction);
        if (parsed.DefaultRouting !== undefined) meta.set('DefaultRouting', parsed.DefaultRouting);
        if (parsed.GridSize !== undefined) meta.set('GridSize', parsed.GridSize);
        if (parsed.ShowGrid !== undefined) meta.set('ShowGrid', parsed.ShowGrid);
        if (parsed.Preset !== undefined) meta.set('Preset', parsed.Preset);
        if (parsed.Theme !== undefined) meta.set('Theme', JSON.stringify(parsed.Theme));
        if (parsed.InitialViewport !== undefined) meta.set('InitialViewport', JSON.stringify(parsed.InitialViewport));
        if (parsed.Metadata !== undefined) meta.set('Metadata', JSON.stringify(parsed.Metadata));

        writeEntityMap(doc.getMap<string>(DIAGRAM_PAGES_MAP), parsed.Pages ?? [], (p) => p.ID);
        writeEntityMap(doc.getMap<string>(DIAGRAM_LAYERS_MAP), parsed.Layers ?? [], (l) => l.ID);
        const normalizedNodes = parsed.Nodes.map((n) => stripVolatileHandleProperties(n));
        writeEntityMap(doc.getMap<string>(DIAGRAM_NODES_MAP), normalizedNodes, (n) => n.ID);
        syncHandlePropertyMaps(doc, parsed.Nodes);
        writeEntityMap(doc.getMap<string>(DIAGRAM_EDGES_MAP), parsed.Edges, (e) => e.ID);
        writeEntityMap(doc.getMap<string>(DIAGRAM_GROUPS_MAP), parsed.Groups, (g) => g.ID);
        writeEntityMap(doc.getMap<string>(DIAGRAM_ANNOTATIONS_MAP), parsed.Annotations ?? [], (a) => a.ID);
    };

    if (options?.Transact === false) {
        write();
    } else {
        doc.transact(write, options?.Origin ?? 'local');
    }
    return true;
}

/** Reads a canonical `DiagramDocument` from the Yjs Diagram roots, or null if absent/invalid. */
export function ReadDiagramFromCrdt(doc: Y.Doc): DiagramDocument | null {
    if (!HasStructuredDiagram(doc)) {
        return null;
    }
    const meta = doc.getMap<unknown>(DIAGRAM_META_MAP);
    const id = meta.get('ID');
    if (typeof id !== 'string' || !id.trim()) {
        return null;
    }

    const pages = readEntityMap<DiagramPage>(doc.getMap<string>(DIAGRAM_PAGES_MAP)).sort(
        (a, b) => a.Order - b.Order || compareOrdinal(a.ID, b.ID),
    );
    const layers = readEntityMap<DiagramLayer>(doc.getMap<string>(DIAGRAM_LAYERS_MAP)).sort(
        (a, b) => a.Order - b.Order || compareOrdinal(a.ID, b.ID),
    );
    const nodes = hydrateHandlePropertyMaps(doc, readEntityMap<DiagramNode>(doc.getMap<string>(DIAGRAM_NODES_MAP))).sort((a, b) =>
        compareOrdinal(CanonicalDiagramKey(a.ID), CanonicalDiagramKey(b.ID)),
    );
    const edges = readEntityMap<DiagramEdge>(doc.getMap<string>(DIAGRAM_EDGES_MAP)).sort((a, b) =>
        compareOrdinal(CanonicalDiagramKey(a.ID), CanonicalDiagramKey(b.ID)),
    );
    const groups = readEntityMap<DiagramGroup>(doc.getMap<string>(DIAGRAM_GROUPS_MAP)).sort((a, b) =>
        compareOrdinal(CanonicalDiagramKey(a.ID), CanonicalDiagramKey(b.ID)),
    );
    const annotations = readEntityMap<DiagramAnnotation>(doc.getMap<string>(DIAGRAM_ANNOTATIONS_MAP)).sort((a, b) =>
        compareOrdinal(CanonicalDiagramKey(a.ID), CanonicalDiagramKey(b.ID)),
    );

    const rawShowGrid = meta.get('ShowGrid');
    if (rawShowGrid !== undefined && typeof rawShowGrid !== 'boolean') {
        return null;
    }

    const candidate: DiagramDocument = {
        SchemaVersion: typeof meta.get('SchemaVersion') === 'number' ? (meta.get('SchemaVersion') as number) : DIAGRAM_SCHEMA_VERSION,
        ID: id,
        Title: typeof meta.get('Title') === 'string' ? (meta.get('Title') as string) : undefined,
        Description: typeof meta.get('Description') === 'string' ? (meta.get('Description') as string) : undefined,
        Direction: meta.get('Direction') === 'vertical' ? 'vertical' : 'horizontal',
        DefaultRouting: (meta.get('DefaultRouting') as DiagramDocument['DefaultRouting']) ?? 'orthogonal',
        GridSize: typeof meta.get('GridSize') === 'number' ? (meta.get('GridSize') as number) : undefined,
        ...(typeof rawShowGrid === 'boolean' ? { ShowGrid: rawShowGrid } : {}),
        Preset: meta.get('Preset') as DiagramDocument['Preset'],
        Pages: pages.length > 0 ? pages : undefined,
        Layers: layers.length > 0 ? layers : undefined,
        Annotations: annotations.length > 0 ? annotations : undefined,
        Theme: parseOptionalJson<DiagramDocument['Theme']>(meta.get('Theme')),
        InitialViewport: parseOptionalJson<DiagramDocument['InitialViewport']>(meta.get('InitialViewport')),
        Nodes: nodes,
        Edges: edges,
        Groups: groups,
        Metadata: parseOptionalJson<Record<string, unknown>>(meta.get('Metadata')),
    };

    return candidate;
}

/** Reconstructs canonical v2 JSON string from Diagram CRDT maps, or null if not a Diagram room. */
export function ReconstructDiagramJsonFromCrdt(doc: Y.Doc): string | null {
    const read = ReadDiagramFromCrdt(doc);
    if (!read) return null;
    return ExportDiagramToJson(read, false);
}

/** Validates raw Diagram CRDT state, rejecting foreign/live row payloads and broken invariants. */
export function ValidateDiagramCrdt(doc: Y.Doc): { Valid: boolean; Errors: string[] } {
    const meta = doc.getMap<unknown>(DIAGRAM_META_MAP);
    for (const key of meta.keys()) {
        if (FORBIDDEN_LIVE_ROW_KEYS.has(key)) {
            return { Valid: false, Errors: [`Diagram CRDT meta contains forbidden key "${key}".`] };
        }
    }
    const read = ReadDiagramFromCrdt(doc);
    if (!read) {
        return { Valid: false, Errors: ['Y.Doc does not contain a valid Diagram CRDT structure.'] };
    }
    if (containsForbiddenLivePayload(read)) {
        return { Valid: false, Errors: ['Diagram CRDT contains forbidden live-result payload keys.'] };
    }
    const issues = ValidateDiagramDocument(read).filter((i) => i.Severity === 'error');
    return {
        Valid: issues.length === 0,
        Errors: issues.map((i) => i.Message),
    };
}

/**
 * Applies a batch of typed `DiagramOperation`s atomically against a probe clone,
 * validating the full candidate before committing one transaction onto `doc`.
 */
export function ApplyDiagramOperationsToCrdt(
    doc: Y.Doc,
    ops: readonly ErdLiveDiagramOperation[],
    liveMetadataSnapshot?: ErdMetadataSnapshot,
    origin = 'local',
    currentRevision?: string,
): { Applied: boolean; ErrorMessage?: string; Document?: DiagramDocument } {
    const current = ReadDiagramFromCrdt(doc);
    if (!current) {
        return { Applied: false, ErrorMessage: 'Cannot apply diagram operations to uninitialized Y.Doc.' };
    }

    let working = current;
    for (const op of ops) {
        switch (op.Kind) {
            case 'ApplyErdSchemaRefresh': {
                if (!liveMetadataSnapshot) {
                    return { Applied: false, ErrorMessage: 'ApplyErdSchemaRefresh requires an authorized ErdMetadataSnapshot.' };
                }
                const res = ApplyErdSchemaRefreshToDocument(
                    working,
                    op,
                    liveMetadataSnapshot,
                    currentRevision !== undefined ? { CurrentRevision: currentRevision } : undefined,
                );
                if (!res.Success) {
                    return { Applied: false, ErrorMessage: res.ErrorMessage ?? 'Schema refresh failed.' };
                }
                working = res.Document;
                break;
            }
            case 'AddErdEntities': {
                if (currentRevision !== undefined && op.BaseRevision !== currentRevision) {
                    return { Applied: false, ErrorMessage: `Stale revision for AddErdEntities (expected "${currentRevision}", got "${op.BaseRevision}").` };
                }
                const addRes = applyAddErdEntitiesOp(working, op);
                if (!addRes.Applied || !addRes.Document) {
                    return { Applied: false, ErrorMessage: addRes.ErrorMessage ?? 'Failed to add ERD entities.' };
                }
                working = addRes.Document;
                break;
            }
            case 'ClearBoundRecordPin': {
                const res = SnapBoundRecordToAutoLayout(working, op.PageID, op.OwnerID, op.BindingKey);
                working = res.Document;
                break;
            }
            case 'UpsertBoundRecordPin': {
                working = upsertBoundRecordHandlePosition(working, op.PageID, op.OwnerID, op.BindingKey, op.Position);
                break;
            }
            case 'UpsertBoundRecordBadges': {
                working = upsertBoundRecordHandleBadges(working, op.PageID, op.OwnerID, op.BindingKey, op.Badges);
                break;
            }
            case 'InsertLiveEntityRecord': {
                working = insertLiveEntityRecordOp(working, op);
                break;
            }
            case 'InsertDynamicDataGroup': {
                working = insertDynamicDataGroupOp(working, op);
                break;
            }
            default: {
                const _exhaustive: never = op;
                return { Applied: false, ErrorMessage: `Unsupported diagram operation kind: ${String((_exhaustive as { Kind?: unknown }).Kind)}` };
            }
        }
    }

    const errors = ValidateDiagramDocument(working).filter((i) => i.Severity === 'error');
    if (errors.length > 0 || containsForbiddenLivePayload(working)) {
        return {
            Applied: false,
            ErrorMessage: errors.map((e) => e.Message).join('; ') || 'Candidate document failed security validation.',
        };
    }

    const allHandlePropertyOps = ops.length > 0 && ops.every((o) => o.Kind === 'UpsertBoundRecordPin' || o.Kind === 'ClearBoundRecordPin' || o.Kind === 'UpsertBoundRecordBadges');
    if (allHandlePropertyOps) {
        doc.transact(() => {
            const nodesMap = doc.getMap<string>(DIAGRAM_NODES_MAP);
            const pinsMap = doc.getMap<string>(DIAGRAM_HANDLE_PINS_MAP);
            const badgesMap = doc.getMap<string>(DIAGRAM_HANDLE_BADGES_MAP);
            for (const op of ops) {
                if (op.Kind !== 'UpsertBoundRecordPin' && op.Kind !== 'ClearBoundRecordPin' && op.Kind !== 'UpsertBoundRecordBadges') continue;
                const handleId = CreateBoundRecordHandleId(op.PageID, op.OwnerID, op.BindingKey);
                const handleKey = CanonicalDiagramKey(handleId);
                const workingHandle = working.Nodes.find(
                    (n) =>
                        CanonicalDiagramKey(n.ID) === handleKey ||
                        (n.BoundRecordHandle &&
                            CanonicalDiagramKey(n.BoundRecordHandle.PageID) === CanonicalDiagramKey(op.PageID) &&
                            CanonicalDiagramKey(n.BoundRecordHandle.OwnerID) === CanonicalDiagramKey(op.OwnerID) &&
                            n.BoundRecordHandle.BindingKey === op.BindingKey),
                );
                if (!workingHandle) continue;
                const actualKey = CanonicalDiagramKey(workingHandle.ID);
                const shellJson = JSON.stringify(stripVolatileHandleProperties(workingHandle));
                if (!nodesMap.has(actualKey)) {
                    nodesMap.set(actualKey, shellJson);
                }
                if (op.Kind === 'UpsertBoundRecordPin' || op.Kind === 'ClearBoundRecordPin') {
                    pinsMap.set(actualKey, JSON.stringify({ Position: workingHandle.Position, LayoutPin: workingHandle.LayoutPin ?? 'auto' }));
                } else if (op.Kind === 'UpsertBoundRecordBadges') {
                    badgesMap.set(actualKey, JSON.stringify(workingHandle.BoundRecordHandle?.Badges ?? []));
                }
            }
        }, origin);
    } else {
        const populated = PopulateDiagramCrdt(doc, ExportDiagramToJson(working, false), { Transact: true, Origin: origin });
        if (!populated) {
            return {
                Applied: false,
                ErrorMessage: 'Failed to populate Diagram CRDT state from candidate document.',
            };
        }
    }
    return { Applied: true, Document: working };
}

/** Computes canonical element-level change IDs between two serialized Diagram JSON documents. */
export function ComputeDiagramContentChanges(
    previousJson: string,
    nextJson: string,
): {
    ChangedNodeIDs: string[];
    ChangedEdgeIDs: string[];
    ChangedGroupIDs: string[];
    ChangedAnnotationIDs: string[];
} {
    const prev = ImportDiagramFromJson(previousJson);
    const next = ImportDiagramFromJson(nextJson);
    return {
        ChangedNodeIDs: diffById(prev.Nodes, next.Nodes, (n) => n.ID),
        ChangedEdgeIDs: diffById(prev.Edges, next.Edges, (e) => e.ID),
        ChangedGroupIDs: diffById(prev.Groups, next.Groups, (g) => g.ID),
        ChangedAnnotationIDs: diffById(prev.Annotations ?? [], next.Annotations ?? [], (a) => a.ID),
    };
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

function writeEntityMap<T>(map: Y.Map<string>, items: readonly T[], idOf: (item: T) => string): void {
    const desired = new Set<string>();
    for (const item of items) {
        const key = CanonicalDiagramKey(idOf(item));
        desired.add(key);
        const serialized = JSON.stringify(item);
        if (map.get(key) !== serialized) {
            map.set(key, serialized);
        }
    }
    for (const existingKey of Array.from(map.keys())) {
        if (!desired.has(existingKey)) {
            map.delete(existingKey);
        }
    }
}

function readEntityMap<T>(map: Y.Map<string>): T[] {
    const items: T[] = [];
    map.forEach((raw) => {
        if (typeof raw === 'string') {
            try {
                items.push(JSON.parse(raw) as T);
            } catch {
                // Skip corrupted entries; ValidateDiagramCrdt catches structural violations
            }
        }
    });
    return items;
}

function parseOptionalJson<T>(raw: unknown): T | undefined {
    if (typeof raw !== 'string') return undefined;
    try {
        return JSON.parse(raw) as T;
    } catch {
        return undefined;
    }
}

function applyAddErdEntitiesOp(
    doc: DiagramDocument,
    op: Extract<ErdLiveDiagramOperation, { Kind: 'AddErdEntities' }>,
): { Applied: boolean; ErrorMessage?: string; Document?: DiagramDocument } {
    const targetLayer = (doc.Layers ?? []).find(
        (l) => CanonicalDiagramKey(l.PageID) === CanonicalDiagramKey(op.PageID) && CanonicalDiagramKey(l.ID) === CanonicalDiagramKey(op.LayerID),
    );
    if (targetLayer?.Locked) {
        return { Applied: false, ErrorMessage: `Cannot add ERD entities onto locked layer "${targetLayer.Name}".` };
    }
    if (op.Additions.length === 0) {
        return { Applied: false, ErrorMessage: 'AddErdEntities requires at least one entity.' };
    }

    const next: DiagramDocument = JSON.parse(JSON.stringify(doc)) as DiagramDocument;
    const pageEntityKeys = new Set(
        next.Nodes.filter(
            (n) => n.ErdBinding && CanonicalDiagramKey(n.PageID ?? op.PageID) === CanonicalDiagramKey(op.PageID),
        ).map((n) => CanonicalDiagramKey(n.ErdBinding!.EntityID)),
    );
    const dedupedAdditions = op.Additions.filter((a) => !pageEntityKeys.has(CanonicalDiagramKey(a.Binding.EntityID)));
    if (dedupedAdditions.length === 0) {
        return { Applied: false, ErrorMessage: 'All requested ERD entities are already present on this page.' };
    }

    const layout = ComputeIncrementalErdLayout(next, { PageID: op.PageID, LayerID: op.LayerID }, dedupedAdditions, op.ForeignKeys, 24, 12);
    if (layout.Kind === 'no-space') {
        return { Applied: false, ErrorMessage: `No non-overlapping canvas space available for entity "${layout.EntityID}".` };
    }

    const existingGroupIds = new Set(next.Groups.map((g) => CanonicalDiagramKey(g.ID)));
    for (const z of layout.NewZones) {
        if (existingGroupIds.has(CanonicalDiagramKey(z.ID))) continue;
        existingGroupIds.add(CanonicalDiagramKey(z.ID));
        next.Groups.push({
            ID: z.ID,
            Kind: 'group',
            Label: z.SchemaName,
            Subtitle: z.SchemaName,
            SchemaName: z.SchemaName,
            PageID: op.PageID,
            LayerID: op.LayerID,
            Position: z.Position,
            Size: z.Size,
        });
    }

    const placementByEntity = new Map(layout.Cards.map((c) => [CanonicalDiagramKey(c.EntityID), c]));
    const pageNodeByEntity = new Map<string, DiagramNode>();
    for (const n of next.Nodes) {
        if (n.ErdBinding && CanonicalDiagramKey(n.PageID ?? op.PageID) === CanonicalDiagramKey(op.PageID)) {
            pageNodeByEntity.set(CanonicalDiagramKey(n.ErdBinding.EntityID), n);
        }
    }

    for (const item of dedupedAdditions) {
        const key = CanonicalDiagramKey(item.Binding.EntityID);
        const placement = placementByEntity.get(key);
        const node: DiagramNode = {
            ID: CreateDiagramId(`erd_${key.slice(0, 8)}`),
            Kind: 'table',
            Type: 'Entity',
            Label: item.Binding.EntityName,
            Subtitle: item.Binding.SchemaName,
            PageID: op.PageID,
            LayerID: op.LayerID,
            GroupID: placement?.GroupID,
            Position: placement?.Position ?? { X: 80, Y: 80 },
            Size: item.Size,
            Ports: BuildErdNodePorts(item.Binding, item.Size.Height),
            ErdBinding: item.Binding,
        };
        pageNodeByEntity.set(key, node);
        next.Nodes.push(node);
    }

    const existingEdgeIds = new Set(next.Edges.map((e) => CanonicalDiagramKey(e.ID)));
    for (const fk of op.ForeignKeys) {
        const child = pageNodeByEntity.get(CanonicalDiagramKey(fk.ChildEntityID));
        const parent = pageNodeByEntity.get(CanonicalDiagramKey(fk.ParentEntityID));
        if (!child || !parent) continue;
        const edge = BuildSchemaEdgeFromForeignKey(fk, parent, child, op.PageID, op.LayerID);
        if (!existingEdgeIds.has(CanonicalDiagramKey(edge.ID))) {
            existingEdgeIds.add(CanonicalDiagramKey(edge.ID));
            next.Edges.push(edge);
        }
    }

    return { Applied: true, Document: next };
}

function insertLiveEntityRecordOp(
    doc: DiagramDocument,
    op: Extract<ErdLiveDiagramOperation, { Kind: 'InsertLiveEntityRecord' }>,
): DiagramDocument {
    const next: DiagramDocument = JSON.parse(JSON.stringify(doc)) as DiagramDocument;
    next.Nodes.push({
        ID: op.NodeID,
        Kind: 'card',
        Type: 'LiveEntity',
        Label: op.Label,
        Subtitle: op.Subtitle,
        PageID: op.PageID,
        LayerID: op.LayerID,
        Position: { X: op.Position.X, Y: op.Position.Y },
        Size: op.Size ? { Width: op.Size.Width, Height: op.Size.Height } : { Width: 252, Height: 158 },
        Ports: [
            { ID: 'top', Direction: 'both', Side: 'top', OffsetRatio: 0.5 },
            { ID: 'right', Direction: 'both', Side: 'right', OffsetRatio: 0.5 },
            { ID: 'bottom', Direction: 'both', Side: 'bottom', OffsetRatio: 0.5 },
            { ID: 'left', Direction: 'both', Side: 'left', OffsetRatio: 0.5 },
        ],
        LayoutPin: 'user',
        Card: op.Binding,
    });
    return next;
}

function insertDynamicDataGroupOp(
    doc: DiagramDocument,
    op: Extract<ErdLiveDiagramOperation, { Kind: 'InsertDynamicDataGroup' }>,
): DiagramDocument {
    const next: DiagramDocument = JSON.parse(JSON.stringify(doc)) as DiagramDocument;
    next.Groups.push({
        ID: op.GroupID,
        Kind: 'group',
        Label: op.Label,
        Subtitle: op.Subtitle,
        PageID: op.PageID,
        LayerID: op.LayerID,
        Position: { X: op.Position.X, Y: op.Position.Y },
        Size: { Width: op.Size.Width, Height: op.Size.Height },
        Binding: op.Binding,
    });
    return next;
}

function findOrCreateDeterministicHandle(
    next: DiagramDocument,
    pageId: string,
    ownerId: string,
    bindingKey: `${string}::${string}`,
    initialPosition: { X: number; Y: number },
    initialLayoutPin: 'auto' | 'user',
): DiagramNode {
    const deterministicId = CreateBoundRecordHandleId(pageId, ownerId, bindingKey);
    const existing = next.Nodes.find(
        (n) =>
            CanonicalDiagramKey(n.ID) === CanonicalDiagramKey(deterministicId) ||
            (n.BoundRecordHandle &&
                CanonicalDiagramKey(n.BoundRecordHandle.PageID) === CanonicalDiagramKey(pageId) &&
                CanonicalDiagramKey(n.BoundRecordHandle.OwnerID) === CanonicalDiagramKey(ownerId) &&
                n.BoundRecordHandle.BindingKey === bindingKey),
    );
    if (existing) {
        return existing;
    }
    const created: DiagramNode = {
        ID: deterministicId,
        Kind: 'card',
        Label: 'Bound Record Handle',
        PageID: pageId,
        LayerID: next.Layers?.find((l) => CanonicalDiagramKey(l.PageID) === CanonicalDiagramKey(pageId))?.ID ?? next.Layers?.[0]?.ID ?? 'layer_default',
        Position: { X: initialPosition.X, Y: initialPosition.Y },
        Size: { Width: 252, Height: 158 },
        Ports: [],
        LayoutPin: initialLayoutPin,
        BoundRecordHandle: { PageID: pageId, OwnerID: ownerId, BindingKey: bindingKey },
    };
    next.Nodes.push(created);
    return created;
}

function upsertBoundRecordHandlePosition(
    doc: DiagramDocument,
    pageId: string,
    ownerId: string,
    bindingKey: `${string}::${string}`,
    position: { X: number; Y: number },
): DiagramDocument {
    const next: DiagramDocument = JSON.parse(JSON.stringify(doc)) as DiagramDocument;
    const handle = findOrCreateDeterministicHandle(next, pageId, ownerId, bindingKey, position, 'user');
    handle.Position = { X: position.X, Y: position.Y };
    handle.LayoutPin = 'user';
    return next;
}

function upsertBoundRecordHandleBadges(
    doc: DiagramDocument,
    pageId: string,
    ownerId: string,
    bindingKey: `${string}::${string}`,
    badges: readonly string[],
): DiagramDocument {
    const next: DiagramDocument = JSON.parse(JSON.stringify(doc)) as DiagramDocument;
    const handle = findOrCreateDeterministicHandle(next, pageId, ownerId, bindingKey, { X: 0, Y: 0 }, 'auto');
    handle.BoundRecordHandle = {
        PageID: handle.BoundRecordHandle?.PageID ?? pageId,
        OwnerID: handle.BoundRecordHandle?.OwnerID ?? ownerId,
        BindingKey: handle.BoundRecordHandle?.BindingKey ?? bindingKey,
        Badges: [...badges],
    };
    return next;
}

function containsForbiddenLivePayload(root: unknown): boolean {
    const stack: unknown[] = [root];
    const seen = new Set<unknown>();
    while (stack.length > 0) {
        const cur = stack.pop();
        if (!cur || typeof cur !== 'object' || seen.has(cur)) continue;
        seen.add(cur);
        if (Array.isArray(cur)) {
            for (const item of cur) stack.push(item);
            continue;
        }
        for (const [k, v] of Object.entries(cur as Record<string, unknown>)) {
            if (FORBIDDEN_LIVE_ROW_KEYS.has(k)) return true;
            stack.push(v);
        }
    }
    return false;
}

function diffById<T>(prev: readonly T[], next: readonly T[], idOf: (v: T) => string): string[] {
    const prevMap = new Map<string, string>();
    const nextMap = new Map<string, string>();
    for (const item of prev) prevMap.set(CanonicalDiagramKey(idOf(item)), JSON.stringify(item));
    for (const item of next) nextMap.set(CanonicalDiagramKey(idOf(item)), JSON.stringify(item));

    const changed = new Set<string>();
    for (const [k, v] of prevMap.entries()) {
        if (nextMap.get(k) !== v) changed.add(k);
    }
    for (const [k, v] of nextMap.entries()) {
        if (prevMap.get(k) !== v) changed.add(k);
    }
    return [...changed].sort(compareOrdinal);
}

function compareOrdinal(a: string, b: string): number {
    return a < b ? -1 : a > b ? 1 : 0;
}

function stripVolatileHandleProperties(node: DiagramNode): DiagramNode {
    if (!node.BoundRecordHandle) return node;
    const { Badges: _badges, ...restHandle } = node.BoundRecordHandle;
    return {
        ...node,
        Position: { X: 0, Y: 0 },
        LayoutPin: 'auto',
        BoundRecordHandle: restHandle,
    };
}

function syncHandlePropertyMaps(doc: Y.Doc, nodes: readonly DiagramNode[]): void {
    const pinsMap = doc.getMap<string>(DIAGRAM_HANDLE_PINS_MAP);
    const badgesMap = doc.getMap<string>(DIAGRAM_HANDLE_BADGES_MAP);
    const activeHandleKeys = new Set<string>();
    for (const node of nodes) {
        if (!node.BoundRecordHandle) continue;
        const key = CanonicalDiagramKey(node.ID);
        activeHandleKeys.add(key);
        const pinPayload = JSON.stringify({ Position: node.Position, LayoutPin: node.LayoutPin ?? 'auto' });
        if (pinsMap.get(key) !== pinPayload) pinsMap.set(key, pinPayload);
        const badgesPayload = JSON.stringify(node.BoundRecordHandle.Badges ?? []);
        if (badgesMap.get(key) !== badgesPayload) badgesMap.set(key, badgesPayload);
    }
    for (const k of Array.from(pinsMap.keys())) {
        if (!activeHandleKeys.has(k)) pinsMap.delete(k);
    }
    for (const k of Array.from(badgesMap.keys())) {
        if (!activeHandleKeys.has(k)) badgesMap.delete(k);
    }
}

function hydrateHandlePropertyMaps(doc: Y.Doc, nodes: DiagramNode[]): DiagramNode[] {
    const pinsMap = doc.getMap<string>(DIAGRAM_HANDLE_PINS_MAP);
    const badgesMap = doc.getMap<string>(DIAGRAM_HANDLE_BADGES_MAP);
    return nodes.map((node) => {
        if (!node.BoundRecordHandle) return node;
        const key = CanonicalDiagramKey(node.ID);
        const pinRaw = pinsMap.get(key);
        const badgesRaw = badgesMap.get(key);
        let pos = node.Position;
        let pin = node.LayoutPin;
        let badges = node.BoundRecordHandle.Badges;
        if (typeof pinRaw === 'string') {
            try {
                const parsed = JSON.parse(pinRaw) as { Position?: { X: number; Y: number }; LayoutPin?: 'auto' | 'user' };
                if (parsed.Position) pos = parsed.Position;
                if (parsed.LayoutPin) pin = parsed.LayoutPin;
            } catch {
                // Ignore malformed pin record
            }
        }
        if (typeof badgesRaw === 'string') {
            try {
                const parsed = JSON.parse(badgesRaw) as unknown;
                if (Array.isArray(parsed) && parsed.every((b) => typeof b === 'string')) {
                    badges = parsed.length > 0 ? (parsed as string[]) : undefined;
                }
            } catch {
                // Ignore malformed badges record
            }
        }
        return {
            ...node,
            Position: pos,
            LayoutPin: pin,
            BoundRecordHandle: {
                ...node.BoundRecordHandle,
                ...(badges ? { Badges: badges } : {}),
            },
        };
    });
}
