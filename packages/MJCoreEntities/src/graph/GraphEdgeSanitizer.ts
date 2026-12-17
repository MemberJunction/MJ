import type { GraphEdgeView, GraphNodeRef, GraphNodeView } from './BaseGraphEdgeProvider';

/** The label a node gets when its name field may not be shown: the entity name and the record key. */
export function NeutralGraphNodeLabel(entityName: string, recordId: string): string {
    return `${entityName} ${recordId}`;
}

function isEndpointNameHidden(view: GraphNodeView | undefined): boolean {
    if (!view) {
        return true;
    }
    return view.Label === NeutralGraphNodeLabel(view.EntityName, view.RecordID);
}

function isSafeScalar(value: unknown): value is string | number | boolean {
    return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean';
}

function filterAllowListedScalars(
    attributes: Record<string, unknown>,
    safeKeys: readonly string[] | undefined,
): Record<string, unknown> | null {
    if (!Array.isArray(safeKeys) || safeKeys.length === 0) {
        return null;
    }
    const allowed = new Set<string>(safeKeys);
    const kept: Record<string, unknown> = {};
    let keptCount = 0;
    for (const [key, value] of Object.entries(attributes)) {
        if (allowed.has(key) && isSafeScalar(value)) {
            kept[key] = value;
            keptCount++;
        }
    }
    return keptCount > 0 ? kept : null;
}

/**
 * Centralized edge sanitizer invoked on EVERY edge-returning path (`GetEdges`, `GetEdgesForNodes`,
 * `Subgraph`, `FindPath`, `FindPaths`, `FindPathsDetailed`, `FilterEdgesForUser`, and
 * `CanonDocumentRenderer` — Findings 231, 307, 340).
 *
 * Strict allow-list policy: when either endpoint is missing from `visibleByKey`, was redacted by a
 * node access policy, or had its name hidden by FLS (neutral label):
 * - Clears `Description` (`null`).
 * - Clears `Attributes` (`null`) for every stored edge AND every derived edge unless the derived
 *   edge explicitly declares `SafeAttributeKeys`, in which case ONLY those top-level keys holding
 *   scalar values (`string | number | boolean`) survive (arrays, nested objects, and free-form
 *   metadata such as `RecordLinkEdgeProvider` `Metadata`/`RawMetadata` are always dropped).
 */
export function SanitizeEdgeForVisibleNodes(
    edge: GraphEdgeView,
    visibleByKey: ReadonlyMap<string, GraphNodeView>,
    nodeKey: (ref: GraphNodeRef) => string,
): GraphEdgeView {
    const sourceHidden = isEndpointNameHidden(visibleByKey.get(nodeKey(edge.Source)));
    const targetHidden = isEndpointNameHidden(visibleByKey.get(nodeKey(edge.Target)));
    if (!sourceHidden && !targetHidden) {
        return edge;
    }
    if (edge.Description === null && edge.Attributes === null) {
        return edge;
    }
    let sanitizedAttributes: Record<string, unknown> | null = null;
    if (edge.Attributes !== null && edge.Origin === 'Derived') {
        sanitizedAttributes = filterAllowListedScalars(edge.Attributes, edge.SafeAttributeKeys);
    }
    return {
        ...edge,
        Description: null,
        Attributes: sanitizedAttributes,
    };
}
