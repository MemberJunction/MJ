/**
 * Classic hierarchical (dagre) ERD layout — the "old school" option.
 *
 * Produces the same `ErdLayout` shape as `compute-erd-layout.ts` so the
 * component's template and CSS render identical cards; only position
 * (x / y) and edge routes differ.  Schema bands are omitted in this mode
 * — the whole point of the hierarchical layout is that the vertical/
 * horizontal axis communicates relationship direction, not schema
 * grouping.
 *
 * Implementation:
 *   1. Measure every card using the same `fieldsForNode` logic the
 *      schema-grid uses, so card dimensions + visible fields match
 *      exactly.
 *   2. Feed nodes + FK edges into dagre with `rankdir: 'LR'` (left-to-
 *      right hierarchy: sources on the left, leaves on the right).
 *   3. Convert dagre's centred coords to top-left card coords.
 *   4. Build orthogonal 3-segment edges (same router the schema-grid
 *      uses) so markers + hit targets match.
 */

import dagre from '@dagrejs/dagre';
import { NormalizeUUID, UUIDsEqual } from '@memberjunction/global';
import type { ERDNode, ERDField } from '../interfaces/erd-types';
import { BuildNormalizedDeniedFieldsMap } from '../utils/entity-to-erd-adapter';
import type { ErdLayout, ErdLayoutOptions, LaidOutNode } from './compute-erd-layout';
import { MeasureErdCardFields, RouteErdLayoutWithDiagramCore } from './diagram-erd';

export interface DagreLayoutOptions extends ErdLayoutOptions {
    /** Direction of the hierarchy. Default 'LR' (left-to-right). */
    RankDir?: 'TB' | 'BT' | 'LR' | 'RL';
    /** Horizontal separation between nodes in the same rank. Default 80. */
    NodeSep?: number;
    /** Separation between ranks. Default 120. */
    RankSep?: number;
}

export function ComputeDagreLayout(nodes: ERDNode[], options: DagreLayoutOptions = {}): ErdLayout {
    if (nodes.length === 0) {
        return { nodes: [], edges: [], bands: [], totalWidth: 0, totalHeight: 0 };
    }

    const nodeW = options.nodeWidth ?? 220;
    const headerH = options.HeaderHeight ?? 36;
    const fieldH = options.fieldHeight ?? 22;
    const moreH = options.MoreToggleHeight ?? 22;
    const canvasPad = options.CanvasPad ?? 40;
    const rankDir = options.RankDir ?? 'LR';
    const nodeSep = options.NodeSep ?? 80;
    const rankSep = options.RankSep ?? 120;
    const expandedIds = options.expandedNodeIds ?? new Set<string>();
    const expandedNormalized = new Set<string>(Array.from(expandedIds, (id) => NormalizeUUID(id)));
    const normalizedDenied = BuildNormalizedDeniedFieldsMap(options.DeniedFieldsByEntityId);
    const showAll = options.showAllFields ?? false;

    // Step 1: measure cards using shared authorized field sizing.
    type Measured = { node: ERDNode; authorizedFields: ERDField[]; visibleFields: ERDField[]; hasMore: boolean; height: number };
    const measured: Measured[] = nodes.map(n => {
        const normId = NormalizeUUID(n.id);
        const expanded = expandedIds.has(n.id) || expandedNormalized.has(normId) || showAll;
        const denied = normalizedDenied.get(normId);
        const { AuthorizedFields, VisibleFields, HasMore, Height } = MeasureErdCardFields(
            n,
            expanded,
            showAll,
            headerH,
            fieldH,
            moreH,
            denied,
        );
        return { node: n, authorizedFields: AuthorizedFields, visibleFields: VisibleFields, hasMore: HasMore, height: Height };
    });

    // Step 2: build dagre graph.
    const g = new dagre.graphlib.Graph<{ label: string }>({ directed: true, multigraph: true });
    g.setGraph({ rankdir: rankDir, nodesep: nodeSep, ranksep: rankSep, marginx: canvasPad, marginy: canvasPad });
    g.setDefaultEdgeLabel(() => ({}));

    const nodeIdByNorm = new Map<string, string>();
    for (const m of measured) {
        g.setNode(m.node.id, { width: nodeW, height: m.height });
        nodeIdByNorm.set(NormalizeUUID(m.node.id), m.node.id);
    }

    for (const m of measured) {
        for (const f of m.authorizedFields) {
            if (!f.relatedNodeId) continue;
            const targetKey = nodeIdByNorm.get(NormalizeUUID(f.relatedNodeId));
            if (!targetKey) continue;
            // Dagre doesn't love self-loops for ranking; skip — they're still
            // rendered via the edge router below.
            if (UUIDsEqual(targetKey, m.node.id)) continue;
            g.setEdge(m.node.id, targetKey, { fieldName: f.name }, `${m.node.id}--${f.name}--${targetKey}`);
        }
    }

    dagre.layout(g);

    // Step 3: convert to LaidOutNode (top-left coords).
    const laidOutNodes: LaidOutNode[] = measured.map(m => {
        const { x: cx, y: cy } = g.node(m.node.id);
        return {
            ...m.node,
            fields: m.authorizedFields,
            x: cx - nodeW / 2,
            y: cy - m.height / 2,
            width: nodeW,
            height: m.height,
            visibleFields: m.visibleFields,
            hasMore: m.hasMore,
        };
    });

    // Step 4: build obstacle-avoiding orthogonal FK edges via @memberjunction/diagram-core.
    const routed = RouteErdLayoutWithDiagramCore(laidOutNodes, [], {
        HeaderHeight: headerH,
        FieldHeight: fieldH,
        MoreToggleHeight: moreH,
        RouteCache: options.RouteCache,
        DeniedFieldsByEntityId: normalizedDenied,
        CrowsFoot: options.CrowsFoot ?? true,
        Direction: rankDir === 'TB' || rankDir === 'BT' ? 'vertical' : 'horizontal',
    });

    // Canvas size = graph bounds (dagre already accounted for margin).
    const { width: totalWidth, height: totalHeight } = g.graph() as unknown as { width: number; height: number };

    return {
        nodes: laidOutNodes,
        edges: routed.Edges,
        bands: [],
        totalWidth: totalWidth || 0,
        totalHeight: totalHeight || 0,
        routeDiagnostics: routed.Diagnostics,
        diagramDocument: routed.Document,
    };
}

/** @deprecated Use {@link ComputeDagreLayout}. */
export function computeDagreLayout(nodes: ERDNode[], options: DagreLayoutOptions = {}): ErdLayout {
    return ComputeDagreLayout(nodes, options);
}
