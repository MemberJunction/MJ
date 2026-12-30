/**
 * Pure L0 ERD schema drift detection (`DiffErdSchemaDrift`) and explicit undoable
 * schema refresh application (`ApplyErdSchemaRefreshToDocument`).
 *
 * Zero clock reads, zero provider calls, zero input mutations.
 * - Page-scoped so refreshing one page never touches another page.
 * - Excludes incomparable entities (permission shrinkage / missing metadata) from removal counts.
 * - Preserves zones, notes, callouts, pins, manual connectors, waypoints, and field overrides.
 */
import { CanonicalDiagramKey, CloneDiagramValue, DiagramIdMap, DiagramIdSet, DiagramIdsEqual } from './ids.js';
import {
    BuildErdNodePorts,
    BuildSchemaEdgeFromForeignKey,
    BuildSchemaEdgeId,
    CanonicalizeErdForeignKey,
    ComputeErdBaselineHash,
    ComputeErdFieldSignatureHash,
    EstimateErdCardHeight,
    GetErdAggregatePortId,
    ResolveVisibleErdFields,
} from './erd-layout.js';
import type {
    ApplyErdSchemaRefresh,
    ErdColumnDrift,
    ErdDelta,
    ErdEntityBinding,
    ErdFieldDescriptor,
    ErdFieldOverride,
    ErdForeignKey,
    ErdLiveEntity,
    ErdMetadataSnapshot,
    ErdPageDrift,
    ErdUnresolvedManualAnchor,
} from './erd-live-types.js';
import type { DiagramDocument, DiagramEdge, DiagramNode, DiagramRect } from './types.js';

/** Default collision margin (px) checked when deciding if a refreshed card would overlap a neighbor. */
const REFRESH_GROWTH_COLLISION_MARGIN_PX = 8; // avoids silent overlap when new columns expand card height

/** Result emitted by `ApplyErdSchemaRefreshToDocument`. */
export interface ApplyErdSchemaRefreshResult {
    Success: boolean;
    ErrorMessage?: string;
    Changed: boolean;
    Document: DiagramDocument;
    InverseDocument: DiagramDocument;
    UnresolvedManualAnchors: readonly ErdUnresolvedManualAnchor[];
    RerouteEdgeIDs: readonly string[];
}

/**
 * Pure L0 drift detector comparing every ERD table node's stored descriptors against
 * an authorized `ErdMetadataSnapshot`, grouped strictly per page.
 */
export function DiffErdSchemaDrift(
    doc: DiagramDocument,
    liveMetadataSnapshot: ErdMetadataSnapshot,
): readonly ErdPageDrift[] {
    const pages = resolveDocumentPageIds(doc);
    const comparableSet = new DiagramIdSet(liveMetadataSnapshot.ComparableEntityIDs);
    const liveEntityMap = new DiagramIdMap<ErdLiveEntity>();
    for (const entity of liveMetadataSnapshot.Entities) {
        liveEntityMap.Set(entity.EntityID, entity);
    }

    const drifts: ErdPageDrift[] = [];
    for (const pageId of pages) {
        drifts.push(diffPageDrift(doc, pageId, liveMetadataSnapshot, comparableSet, liveEntityMap));
    }
    return drifts;
}

/**
 * Applies an explicit `ApplyErdSchemaRefresh` operation to a private clone of `doc`,
 * checking optimistic hashes and locks, returning both the updated document and its
 * exact undo inverse without mutating unrelated cards, zones, notes, or manual wires.
 */
/**
 * Collects every EntityID affected by either column deltas or FK deltas (both ChildEntityID
 * and ParentEntityID) on a page drift summary so FK-only drift is always refreshable.
 */
export function CollectDriftAffectedEntityIds(
    drift: ErdPageDrift | null | undefined,
    comparableEntityIds?: readonly string[],
): string[] {
    if (!drift) return [];
    const comparableSet = comparableEntityIds ? new DiagramIdSet(comparableEntityIds) : null;
    const ids = new DiagramIdSet();
    for (const col of drift.Columns) {
        if (!comparableSet || comparableSet.Has(col.EntityID)) {
            ids.Add(col.EntityID);
        }
    }
    for (const fkDelta of drift.ForeignKeys) {
        const fk = fkDelta.Kind === 'added' ? fkDelta.After : fkDelta.Before;
        if (!comparableSet || comparableSet.Has(fk.ChildEntityID)) {
            ids.Add(fk.ChildEntityID);
        }
        if (!comparableSet || comparableSet.Has(fk.ParentEntityID)) {
            ids.Add(fk.ParentEntityID);
        }
    }
    return ids.ToArray().sort(compareOrdinal);
}

/**
 * Shared page-scoped hash-input builder used identically by drift preview callers
 * (Angular & React) and `ApplyErdSchemaRefreshToDocument` so off-page or incomparable
 * FKs never cause false stale-hash rejections.
 */
export function ComputeErdRefreshHashes(
    doc: DiagramDocument,
    pageId: string,
    liveMetadataSnapshot: ErdMetadataSnapshot,
    selectedEntityIdsList: readonly string[],
): { ExpectedBaselineHash: string; ExpectedMetadataHash: string } | null {
    const selectedEntityIds = new DiagramIdSet(selectedEntityIdsList);
    if (selectedEntityIds.Size === 0) return null;

    const pageNodes = collectPageErdNodes(doc, pageId);
    const targetNodes = pageNodes.filter((n) => n.ErdBinding && selectedEntityIds.Has(n.ErdBinding.EntityID));
    if (targetNodes.length !== selectedEntityIds.Size) return null;

    const comparableSet = new DiagramIdSet(liveMetadataSnapshot.ComparableEntityIDs);
    const liveEntityMap = new DiagramIdMap<ErdLiveEntity>();
    for (const entity of liveMetadataSnapshot.Entities) {
        liveEntityMap.Set(entity.EntityID, entity);
    }
    const targetLiveEntities: ErdLiveEntity[] = [];
    for (const node of targetNodes) {
        const entityId = node.ErdBinding!.EntityID;
        const live = liveEntityMap.Get(entityId);
        if (!comparableSet.Has(entityId) || !live) return null;
        targetLiveEntities.push(live);
    }

    const pageEntityIds = new DiagramIdSet(pageNodes.map((n) => n.ErdBinding!.EntityID));
    const currentIncidentFks = filterComparableForeignKeys(
        collectPageSchemaForeignKeys(doc, pageId),
        pageEntityIds,
        comparableSet,
    ).filter((fk) => selectedEntityIds.Has(fk.ChildEntityID) || selectedEntityIds.Has(fk.ParentEntityID));

    const liveIncidentFks = filterComparableForeignKeys(
        liveMetadataSnapshot.ForeignKeys,
        pageEntityIds,
        comparableSet,
    ).filter((fk) => selectedEntityIds.Has(fk.ChildEntityID) || selectedEntityIds.Has(fk.ParentEntityID));

    return {
        ExpectedBaselineHash: ComputeErdBaselineHash(
            targetNodes.map((n) => n.ErdBinding!),
            currentIncidentFks,
        ),
        ExpectedMetadataHash: ComputeErdBaselineHash(targetLiveEntities, liveIncidentFks),
    };
}

export function ApplyErdSchemaRefreshToDocument(
    doc: DiagramDocument,
    op: ApplyErdSchemaRefresh,
    liveMetadataSnapshot: ErdMetadataSnapshot,
    options?: { CurrentRevision?: string },
): ApplyErdSchemaRefreshResult {
    if (options?.CurrentRevision !== undefined && op.BaseRevision !== options.CurrentRevision) {
        return failRefresh(doc, `Stale diagram revision (expected "${options.CurrentRevision}", received "${op.BaseRevision}"). Reload and re-preview drift.`);
    }
    const selectedEntityIds = new DiagramIdSet(op.EntityIDs);
    if (selectedEntityIds.Size === 0) {
        return failRefresh(doc, 'ApplyErdSchemaRefresh requires at least one target EntityID.');
    }

    const pageNodes = collectPageErdNodes(doc, op.PageID);
    const targetNodes = pageNodes.filter((n) => n.ErdBinding && selectedEntityIds.Has(n.ErdBinding.EntityID));
    if (targetNodes.length !== selectedEntityIds.Size) {
        return failRefresh(doc, 'One or more target EntityIDs are not present on the requested page.');
    }

    const lockError = validateTargetLocks(doc, op.PageID, targetNodes);
    if (lockError) {
        return failRefresh(doc, lockError);
    }

    const comparableSet = new DiagramIdSet(liveMetadataSnapshot.ComparableEntityIDs);
    const liveEntityMap = new DiagramIdMap<ErdLiveEntity>();
    for (const entity of liveMetadataSnapshot.Entities) {
        liveEntityMap.Set(entity.EntityID, entity);
    }

    const targetLiveEntities: ErdLiveEntity[] = [];
    for (const node of targetNodes) {
        const entityId = node.ErdBinding!.EntityID;
        const live = liveEntityMap.Get(entityId);
        if (!comparableSet.Has(entityId) || !live) {
            return failRefresh(doc, `Target entity "${node.ErdBinding!.EntityName}" is unavailable or not comparable.`);
        }
        targetLiveEntities.push(live);
    }

    const pageEntityIds = new DiagramIdSet(pageNodes.map((n) => n.ErdBinding!.EntityID));
    const currentIncidentFks = filterComparableForeignKeys(
        collectPageSchemaForeignKeys(doc, op.PageID),
        pageEntityIds,
        comparableSet,
    ).filter((fk) => selectedEntityIds.Has(fk.ChildEntityID) || selectedEntityIds.Has(fk.ParentEntityID));
    const liveIncidentFks = filterComparableForeignKeys(liveMetadataSnapshot.ForeignKeys, pageEntityIds, comparableSet).filter(
        (fk) => selectedEntityIds.Has(fk.ChildEntityID) || selectedEntityIds.Has(fk.ParentEntityID),
    );

    const actualBaselineHash = ComputeErdBaselineHash(
        targetNodes.map((n) => n.ErdBinding!),
        currentIncidentFks,
    );
    if (actualBaselineHash !== op.ExpectedBaselineHash) {
        return failRefresh(doc, 'Stale diagram baseline hash; reload and preview drift again.');
    }

    const actualMetadataHash = ComputeErdBaselineHash(targetLiveEntities, liveIncidentFks);
    if (actualMetadataHash !== op.ExpectedMetadataHash) {
        return failRefresh(doc, 'Live metadata changed since drift preview; re-preview before applying.');
    }

    const pageDrift = diffPageDrift(doc, op.PageID, liveMetadataSnapshot, comparableSet, liveEntityMap);
    const hasRelevantColumnDiff = pageDrift.Columns.some((c) => selectedEntityIds.Has(c.EntityID));
    const hasRelevantFkDiff = pageDrift.ForeignKeys.some((d) => fkDeltaTouchesSelection(d, selectedEntityIds));
    if (!hasRelevantColumnDiff && !hasRelevantFkDiff) {
        return {
            Success: true,
            Changed: false,
            Document: doc,
            InverseDocument: doc,
            UnresolvedManualAnchors: [],
            RerouteEdgeIDs: [],
        };
    }

    const inverse = CloneDiagramValue(doc);
    const nextDoc = CloneDiagramValue(doc);
    const nextNodeByEntity = new DiagramIdMap<DiagramNode>();
    for (const node of nextDoc.Nodes) {
        if (isElementOnPage(node.PageID, op.PageID) && node.ErdBinding) {
            nextNodeByEntity.Set(node.ErdBinding.EntityID, node);
        }
    }

    const droppedFieldIdsByNodeId = new DiagramIdMap<DiagramIdSet>();
    const refreshedNodeIds = new DiagramIdSet();
    const rerouteEdgeIds = new DiagramIdSet();

    for (const live of targetLiveEntities) {
        const node = nextNodeByEntity.Get(live.EntityID);
        if (!node?.ErdBinding) continue;
        refreshedNodeIds.Add(node.ID);
        const dropped = updateNodeFromLiveEntity(nextDoc, op.PageID, node, live);
        if (dropped.Size > 0) {
            droppedFieldIdsByNodeId.Set(node.ID, dropped);
        }
    }

    const unresolvedAnchors = reconcileManualEdgesAfterRefresh(
        nextDoc,
        op.PageID,
        refreshedNodeIds,
        droppedFieldIdsByNodeId,
        rerouteEdgeIds,
    );
    reconcileSchemaEdgesAfterRefresh(
        nextDoc,
        op.PageID,
        selectedEntityIds,
        comparableSet,
        liveIncidentFks,
        nextNodeByEntity,
        rerouteEdgeIds,
    );

    return {
        Success: true,
        Changed: true,
        Document: nextDoc,
        InverseDocument: inverse,
        UnresolvedManualAnchors: unresolvedAnchors,
        RerouteEdgeIDs: rerouteEdgeIds.ToArray().sort(compareOrdinal),
    };
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

function diffPageDrift(
    doc: DiagramDocument,
    pageId: string,
    snapshot: ErdMetadataSnapshot,
    comparableSet: DiagramIdSet,
    liveEntityMap: DiagramIdMap<ErdLiveEntity>,
): ErdPageDrift {
    const pageNodes = collectPageErdNodes(doc, pageId);
    const columns: ErdColumnDrift[] = [];
    const unavailableEntityIds: string[] = [];
    const pageEntityIds = new DiagramIdSet();

    for (const node of pageNodes) {
        const binding = node.ErdBinding!;
        pageEntityIds.Add(binding.EntityID);
        const live = liveEntityMap.Get(binding.EntityID);
        if (!comparableSet.Has(binding.EntityID) || !live) {
            unavailableEntityIds.push(binding.EntityID);
            continue;
        }
        const fieldDeltas = diffEntityFields(binding.Fields, live.Fields);
        for (const delta of fieldDeltas) {
            columns.push({ EntityID: binding.EntityID, Delta: delta });
        }
    }

    columns.sort(
        (a, b) =>
            compareOrdinal(CanonicalDiagramKey(a.EntityID), CanonicalDiagramKey(b.EntityID)) ||
            compareOrdinal(getDeltaSortKey(a.Delta, (f) => f.FieldID), getDeltaSortKey(b.Delta, (f) => f.FieldID)),
    );

    const storedFks = collectPageSchemaForeignKeys(doc, pageId).filter(
        (fk) => comparableSet.Has(fk.ChildEntityID) && comparableSet.Has(fk.ParentEntityID),
    );
    const liveFks = filterComparableForeignKeys(snapshot.ForeignKeys, pageEntityIds, comparableSet);
    const foreignKeys = diffForeignKeys(storedFks, liveFks);
    unavailableEntityIds.sort((a, b) => compareOrdinal(CanonicalDiagramKey(a), CanonicalDiagramKey(b)));

    return {
        PageID: pageId,
        Columns: columns,
        ForeignKeys: foreignKeys,
        UnavailableEntityIDs: unavailableEntityIds,
    };
}

function diffEntityFields(
    beforeFields: readonly ErdFieldDescriptor[],
    afterFields: readonly ErdFieldDescriptor[],
): ErdDelta<ErdFieldDescriptor>[] {
    const beforeMap = new DiagramIdMap<ErdFieldDescriptor>();
    const afterMap = new DiagramIdMap<ErdFieldDescriptor>();
    for (const f of beforeFields) beforeMap.Set(f.FieldID, f);
    for (const f of afterFields) afterMap.Set(f.FieldID, f);

    const deltas: ErdDelta<ErdFieldDescriptor>[] = [];
    for (const before of beforeFields) {
        const after = afterMap.Get(before.FieldID);
        if (!after) {
            deltas.push({ Kind: 'removed', Before: before });
            continue;
        }
        if (before.Name !== after.Name) {
            deltas.push({ Kind: 'renamed', Before: before, After: after });
        } else if (
            before.Type.trim().toLowerCase() !== after.Type.trim().toLowerCase() ||
            before.Ordinal !== after.Ordinal ||
            before.Nullable !== after.Nullable ||
            before.PrimaryKey !== after.PrimaryKey
        ) {
            deltas.push({ Kind: 'changed', Before: before, After: after });
        }
    }

    for (const after of afterFields) {
        if (!beforeMap.Has(after.FieldID)) {
            deltas.push({ Kind: 'added', After: after });
        }
    }

    deltas.sort((a, b) => compareOrdinal(getDeltaSortKey(a, (f) => f.FieldID), getDeltaSortKey(b, (f) => f.FieldID)));
    return deltas;
}

function diffForeignKeys(
    beforeFks: readonly ErdForeignKey[],
    afterFks: readonly ErdForeignKey[],
): ErdDelta<ErdForeignKey>[] {
    const beforeMap = new DiagramIdMap<ErdForeignKey>();
    const afterMap = new DiagramIdMap<ErdForeignKey>();
    for (const fk of beforeFks) beforeMap.Set(fk.RelationshipID, fk);
    for (const fk of afterFks) afterMap.Set(fk.RelationshipID, fk);

    const deltas: ErdDelta<ErdForeignKey>[] = [];
    for (const before of beforeFks) {
        const after = afterMap.Get(before.RelationshipID);
        if (!after) {
            deltas.push({ Kind: 'removed', Before: before });
            continue;
        }
        if (CanonicalizeErdForeignKey(before) !== CanonicalizeErdForeignKey(after)) {
            deltas.push({ Kind: 'changed', Before: before, After: after });
        } else if ((before.Name ?? '') !== (after.Name ?? '')) {
            deltas.push({ Kind: 'renamed', Before: before, After: after });
        }
    }

    for (const after of afterFks) {
        if (!beforeMap.Has(after.RelationshipID)) {
            deltas.push({ Kind: 'added', After: after });
        }
    }

    deltas.sort((a, b) =>
        compareOrdinal(getDeltaSortKey(a, (fk) => fk.RelationshipID), getDeltaSortKey(b, (fk) => fk.RelationshipID)),
    );
    return deltas;
}

function updateNodeFromLiveEntity(
    doc: DiagramDocument,
    pageId: string,
    node: DiagramNode,
    live: ErdLiveEntity,
): DiagramIdSet {
    const prev = node.ErdBinding!;
    const prevById = new DiagramIdMap<ErdFieldDescriptor>();
    const liveById = new DiagramIdMap<ErdFieldDescriptor>();
    for (const f of prev.Fields) prevById.Set(f.FieldID, f);
    for (const f of live.Fields) liveById.Set(f.FieldID, f);

    const droppedFieldIds = new DiagramIdSet();
    for (const f of prev.Fields) {
        if (!liveById.Has(f.FieldID)) {
            droppedFieldIds.Add(f.FieldID);
        }
    }

    const nextOverrides: Record<string, ErdFieldOverride> = {};
    for (const [key, ov] of Object.entries(prev.FieldOverrides)) {
        if (liveById.Has(key)) {
            nextOverrides[key] = { ...ov };
        }
    }

    const prevVisibleLower = new Set(prev.VisibleFieldNames.map((n) => n.trim().toLowerCase()));
    const nextVisibleNames: string[] = [];
    for (const field of live.Fields) {
        const oldField = prevById.Get(field.FieldID);
        if (prev.FieldSelection === 'all') {
            nextVisibleNames.push(field.Name);
        } else if (oldField && prevVisibleLower.has(oldField.Name.trim().toLowerCase())) {
            nextVisibleNames.push(field.Name);
        }
    }

    const nextBinding: ErdEntityBinding = {
        EntityID: live.EntityID,
        EntityName: live.EntityName,
        SchemaName: live.SchemaName,
        CapturedAt: live.CapturedAt,
        FieldSignatureHash: ComputeErdFieldSignatureHash(live.Fields),
        FieldSelection: prev.FieldSelection,
        VisibleFieldNames: nextVisibleNames,
        FieldOverrides: nextOverrides,
        Fields: live.Fields.map((f) => ({ ...f })),
    };

    node.Label = live.EntityName;
    node.Subtitle = live.SchemaName;
    node.ErdBinding = nextBinding;

    const visibleFields = ResolveVisibleErdFields(nextBinding);
    const desiredHeight = EstimateErdCardHeight(visibleFields.length, Boolean(node.Collapsed));
    if (desiredHeight > node.Size.Height && wouldGrowthCollide(doc, pageId, node, desiredHeight)) {
        // Keep top-left fixed and collapse excess rows behind aggregate port when growth would collide
        node.Collapsed = true;
    } else {
        node.Size = { Width: node.Size.Width, Height: desiredHeight };
    }
    node.Ports = BuildErdNodePorts(nextBinding, node.Size.Height, Boolean(node.Collapsed));
    return droppedFieldIds;
}

function wouldGrowthCollide(doc: DiagramDocument, pageId: string, target: DiagramNode, nextHeight: number): boolean {
    const grown: DiagramRect = {
        X: target.Position.X - REFRESH_GROWTH_COLLISION_MARGIN_PX,
        Y: target.Position.Y - REFRESH_GROWTH_COLLISION_MARGIN_PX,
        Width: target.Size.Width + REFRESH_GROWTH_COLLISION_MARGIN_PX * 2,
        Height: nextHeight + REFRESH_GROWTH_COLLISION_MARGIN_PX * 2,
    };
    for (const other of doc.Nodes) {
        if (DiagramIdsEqual(other.ID, target.ID) || !isElementOnPage(other.PageID, pageId)) continue;
        const r: DiagramRect = { X: other.Position.X, Y: other.Position.Y, Width: other.Size.Width, Height: other.Size.Height };
        if (rectsOverlap(grown, r)) return true;
    }
    for (const ann of doc.Annotations ?? []) {
        if (!DiagramIdsEqual(ann.PageID, pageId)) continue;
        const r: DiagramRect = { X: ann.Position.X, Y: ann.Position.Y, Width: ann.Size.Width, Height: ann.Size.Height };
        if (rectsOverlap(grown, r)) return true;
    }
    return false;
}

function reconcileManualEdgesAfterRefresh(
    doc: DiagramDocument,
    pageId: string,
    refreshedNodeIds: DiagramIdSet,
    droppedFieldIdsByNodeId: DiagramIdMap<DiagramIdSet>,
    rerouteEdgeIds: DiagramIdSet,
): ErdUnresolvedManualAnchor[] {
    const unresolved: ErdUnresolvedManualAnchor[] = [];
    const nodeById = new DiagramIdMap<DiagramNode>();
    const portIdsByNodeId = new DiagramIdMap<DiagramIdSet>();
    for (const n of doc.Nodes) {
        nodeById.Set(n.ID, n);
        portIdsByNodeId.Set(n.ID, new DiagramIdSet(n.Ports.map((p) => p.ID)));
    }

    const reconcileEnd = (
        edge: DiagramEdge,
        end: 'source' | 'target',
        nodeId: string,
        portId: string | undefined,
    ): void => {
        if (!portId || !refreshedNodeIds.Has(nodeId)) return;
        const node = nodeById.Get(nodeId);
        if (!node?.ErdBinding) return;
        const validPorts = portIdsByNodeId.Get(nodeId);
        const droppedFields = droppedFieldIdsByNodeId.Get(nodeId);
        const fieldId = extractFieldIdFromPort(portId);
        const portMissing = validPorts ? !validPorts.Has(portId) : false;
        const fieldDropped = Boolean(fieldId && droppedFields?.Has(fieldId));
        if (!portMissing && !fieldDropped) return;

        const side = portId.endsWith(':right') ? 'right' : 'left';
        const fallbackPort = GetErdAggregatePortId(node.ErdBinding.EntityID, side);
        const existingData = (edge.Data ?? {}) as Record<string, unknown>;
        const originalMetaKey = end === 'source' ? 'OriginalSourcePortID' : 'OriginalTargetPortID';
        edge.Data = {
            ...existingData,
            [originalMetaKey]: existingData[originalMetaKey] ?? portId,
        };
        unresolved.push({
            EdgeID: edge.ID,
            End: end,
            NodeID: node.ID,
            PreviousPortID: portId,
            FallbackPortID: fallbackPort,
            FieldID: fieldId ?? portId,
        });
        if (end === 'source') {
            edge.SourcePortID = fallbackPort;
        } else {
            edge.TargetPortID = fallbackPort;
        }
        rerouteEdgeIds.Add(edge.ID);
    };

    for (const edge of doc.Edges) {
        if (edge.Origin === 'schema' || !isElementOnPage(edge.PageID, pageId)) continue;
        reconcileEnd(edge, 'source', edge.SourceNodeID, edge.SourcePortID);
        reconcileEnd(edge, 'target', edge.TargetNodeID, edge.TargetPortID);
    }
    return unresolved;
}

function reconcileSchemaEdgesAfterRefresh(
    doc: DiagramDocument,
    pageId: string,
    selectedEntityIds: DiagramIdSet,
    comparableSet: DiagramIdSet,
    liveIncidentFks: readonly ErdForeignKey[],
    nextNodeByEntity: DiagramIdMap<DiagramNode>,
    rerouteEdgeIds: DiagramIdSet,
): void {
    const existingHiddenByRelId = new DiagramIdMap<boolean>();
    const preservedEdges: DiagramEdge[] = [];

    for (const edge of doc.Edges) {
        if (edge.Origin !== 'schema' || !isElementOnPage(edge.PageID, pageId) || !edge.ForeignKey) {
            preservedEdges.push(edge);
            continue;
        }
        const bothEndpointsComparable =
            comparableSet.Has(edge.ForeignKey.ChildEntityID) && comparableSet.Has(edge.ForeignKey.ParentEntityID);
        const touchesSelection =
            selectedEntityIds.Has(edge.ForeignKey.ChildEntityID) || selectedEntityIds.Has(edge.ForeignKey.ParentEntityID);
        if (!bothEndpointsComparable || !touchesSelection) {
            repairPreservedSchemaEdgePorts(edge, doc, rerouteEdgeIds);
            preservedEdges.push(edge);
        } else if (edge.Hidden) {
            existingHiddenByRelId.Set(edge.ForeignKey.RelationshipID, true);
        }
    }

    const defaultLayerId =
        doc.Layers?.find((l) => DiagramIdsEqual(l.PageID, pageId) && !l.Locked)?.ID ??
        doc.Layers?.find((l) => DiagramIdsEqual(l.PageID, pageId))?.ID ??
        'layer_erd_main';
    const seenRelIds = new DiagramIdSet();
    for (const fk of liveIncidentFks) {
        if (seenRelIds.Has(fk.RelationshipID)) continue;
        seenRelIds.Add(fk.RelationshipID);
        const parentNode = nextNodeByEntity.Get(fk.ParentEntityID);
        const childNode = nextNodeByEntity.Get(fk.ChildEntityID);
        if (!parentNode?.ErdBinding || !childNode?.ErdBinding) continue;
        const rebuilt = BuildSchemaEdgeFromForeignKey(fk, parentNode, childNode, pageId, defaultLayerId);
        if (existingHiddenByRelId.Get(fk.RelationshipID)) {
            rebuilt.Hidden = true;
        }
        preservedEdges.push(rebuilt);
        rerouteEdgeIds.Add(BuildSchemaEdgeId(fk, pageId));
    }

    doc.Edges = preservedEdges;
}

function repairPreservedSchemaEdgePorts(
    edge: DiagramEdge,
    doc: DiagramDocument,
    rerouteEdgeIds: DiagramIdSet,
): void {
    const fixEnd = (nodeId: string, portId: string | undefined, end: 'source' | 'target'): void => {
        if (!portId) return;
        const node = doc.Nodes.find((n) => DiagramIdsEqual(n.ID, nodeId));
        if (!node?.ErdBinding) return;
        if (node.Ports.some((p) => DiagramIdsEqual(p.ID, portId))) return;
        const side = portId.endsWith(':right') ? 'right' : 'left';
        const fallback = GetErdAggregatePortId(node.ErdBinding.EntityID, side);
        if (end === 'source') {
            edge.SourcePortID = fallback;
        } else {
            edge.TargetPortID = fallback;
        }
        rerouteEdgeIds.Add(edge.ID);
    };
    fixEnd(edge.SourceNodeID, edge.SourcePortID, 'source');
    fixEnd(edge.TargetNodeID, edge.TargetPortID, 'target');
}

function validateTargetLocks(doc: DiagramDocument, pageId: string, targetNodes: readonly DiagramNode[]): string | null {
    const lockedLayerIds = new DiagramIdSet(
        (doc.Layers ?? []).filter((l) => DiagramIdsEqual(l.PageID, pageId) && l.Locked).map((l) => l.ID),
    );
    for (const node of targetNodes) {
        if (node.Locked) {
            return `Cannot refresh locked entity card "${node.Label}".`;
        }
        if (node.LayerID && lockedLayerIds.Has(node.LayerID)) {
            return `Cannot refresh entity card "${node.Label}" on locked layer "${node.LayerID}".`;
        }
    }
    return null;
}

function collectPageErdNodes(doc: DiagramDocument, pageId: string): DiagramNode[] {
    return doc.Nodes.filter((n) => Boolean(n.ErdBinding) && isElementOnPage(n.PageID, pageId));
}

function collectPageSchemaForeignKeys(doc: DiagramDocument, pageId: string): ErdForeignKey[] {
    const fks: ErdForeignKey[] = [];
    for (const edge of doc.Edges) {
        if (edge.Origin === 'schema' && edge.ForeignKey && isElementOnPage(edge.PageID, pageId)) {
            fks.push(edge.ForeignKey);
        }
    }
    return fks;
}

function filterComparableForeignKeys(
    fks: readonly ErdForeignKey[],
    pageEntityIds: DiagramIdSet,
    comparableSet: DiagramIdSet,
): ErdForeignKey[] {
    return fks.filter(
        (fk) =>
            pageEntityIds.Has(fk.ChildEntityID) &&
            pageEntityIds.Has(fk.ParentEntityID) &&
            comparableSet.Has(fk.ChildEntityID) &&
            comparableSet.Has(fk.ParentEntityID),
    );
}

function resolveDocumentPageIds(doc: DiagramDocument): string[] {
    if (doc.Pages && doc.Pages.length > 0) {
        return [...doc.Pages].sort((a, b) => a.Order - b.Order || compareOrdinal(a.ID, b.ID)).map((p) => p.ID);
    }
    return ['page_default'];
}

function isElementOnPage(elPageId: string | undefined, pageId: string): boolean {
    if (!elPageId) {
        return DiagramIdsEqual(pageId, 'page_default') || DiagramIdsEqual(pageId, 'page_erd_1');
    }
    return DiagramIdsEqual(elPageId, pageId);
}

function fkDeltaTouchesSelection(delta: ErdDelta<ErdForeignKey>, selected: DiagramIdSet): boolean {
    const fk = delta.Kind === 'added' ? delta.After : delta.Before;
    return selected.Has(fk.ChildEntityID) || selected.Has(fk.ParentEntityID);
}

function getDeltaSortKey<T>(delta: ErdDelta<T>, idOf: (v: T) => string): string {
    const target = delta.Kind === 'added' ? delta.After : delta.Before;
    return `${CanonicalDiagramKey(idOf(target))}:${delta.Kind}`;
}

function extractFieldIdFromPort(portId: string): string | null {
    const match = /:field:([^:]+):(?:left|right)$/i.exec(portId);
    return match?.[1] ?? null;
}

function rectsOverlap(a: DiagramRect, b: DiagramRect): boolean {
    return a.X < b.X + b.Width && a.X + a.Width > b.X && a.Y < b.Y + b.Height && a.Y + a.Height > b.Y;
}

function failRefresh(doc: DiagramDocument, errorMessage: string): ApplyErdSchemaRefreshResult {
    return {
        Success: false,
        ErrorMessage: errorMessage,
        Changed: false,
        Document: doc,
        InverseDocument: doc,
        UnresolvedManualAnchors: [],
        RerouteEdgeIDs: [],
    };
}

function compareOrdinal(a: string, b: string): number {
    return a < b ? -1 : a > b ? 1 : 0;
}
