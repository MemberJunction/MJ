import { IsPlainObject } from '@memberjunction/global';
import type { GraphEdgeView, GraphNodeRef, GraphNodeView } from './BaseGraphEdgeProvider';

/**
 * Attribute keys that carry human-readable names, labels, titles, descriptions, warnings,
 * or field/view identifiers that could reveal a redacted or FLS-name-hidden endpoint (Finding 307).
 */
const NAME_BEARING_ATTRIBUTE_KEY_PATTERN =
    /(?:name|title|label|description|summary|subject|alias|warning|text|caption|field|column)$/i;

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

function stripNameBearingAttributes(obj: Record<string, unknown>): Record<string, unknown> | null {
    const cleaned: Record<string, unknown> = {};
    let keptCount = 0;
    for (const [key, value] of Object.entries(obj)) {
        if (NAME_BEARING_ATTRIBUTE_KEY_PATTERN.test(key)) {
            continue;
        }
        if (IsPlainObject(value)) {
            const nested = stripNameBearingAttributes(value as Record<string, unknown>);
            if (nested !== null) {
                cleaned[key] = nested;
                keptCount++;
            }
            continue;
        }
        cleaned[key] = value;
        keptCount++;
    }
    return keptCount > 0 ? cleaned : null;
}

/**
 * Centralized edge sanitizer invoked on EVERY edge-returning path (`GetEdges`, `GetEdgesForNodes`,
 * `Subgraph`, `FindPath`, `FindPaths`, `FindPathsDetailed`, `FilterEdgesForUser`, and
 * `CanonDocumentRenderer` — Findings 231 & 307).
 *
 * When either endpoint is missing from `visibleByKey`, was redacted by a node access policy, or had
 * its name hidden by FLS (neutral label):
 * - Clears `Description` (`null`).
 * - Clears `Attributes` (`null`) for stored edges (`Origin !== 'Derived'`), whose free-form JSON
 *   could hold endpoint names under arbitrary keys.
 * - Strips all name-bearing keys (`EntityName`, `QueryName`, `TagName`, `StepName`, `ViewName`,
 *   `FieldName`, etc., recursively) from `Attributes` for derived edges, returning `null` if no
 *   non-name attributes remain.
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
        sanitizedAttributes = stripNameBearingAttributes(edge.Attributes);
    }
    return {
        ...edge,
        Description: null,
        Attributes: sanitizedAttributes,
    };
}
