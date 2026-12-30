/**
 * Maps all four declarative presets (`workflow`, `lifecycle`, `sequence`, `dataflow`)
 * into editable, normalized `DiagramDocument` models by reusing the exact layout
 * coordinates from `ComputeDeclarativeDiagramLayout` (§3.4).
 */
import { CanonicalDiagramKey, DiagramIdsEqual } from '../ids.js';
import { NormalizeDiagramDocument } from '../model-validation.js';
import type {
    DiagramAnnotation,
    DiagramBadge,
    DiagramBadgeTone,
    DiagramDocument,
    DiagramEdge,
    DiagramGroup,
    DiagramNode,
    DiagramNodeStatus,
    DiagramPoint,
    DiagramSemanticModel,
    DiagramSequenceEvent,
    DiagramShapeKind,
    DiagramSide,
} from '../types.js';
import {
    ComputeDeclarativeDiagramLayout,
    type DeclarativeLayoutOutput,
    type DeclarativeRoutedEdge,
} from './declarative-renderer.js';
import type {
    DeclarativeDiagramCard,
    DeclarativeDiagramCardTone,
    DeclarativeDiagramNode,
    DeclarativeDiagramSpec,
} from './declarative-spec.js';

/** Default summary callout card width (px) matching declarative renderer layout. */
const CALLOUT_CARD_WIDTH_PX = 310; // Matches summary card geometry in declarative-renderer.ts.
/** Default summary callout card height (px) matching declarative renderer layout. */
const CALLOUT_CARD_HEIGHT_PX = 82; // Provides breathing room for title and summary body lines.
/** Horizontal and vertical gap (px) between summary callout annotations. */
const CALLOUT_CARD_GAP_PX = 16; // Matches 16px card gutter in declarative-renderer.ts.
/** Left margin (px) for summary callout rows below the diagram. */
const CALLOUT_LEFT_MARGIN_PX = 24; // Matches declarative-renderer LEFT margin.
/** Horizontal loop protrusion (px) off the lifeline centre for sequence self-messages matching declarative-renderer (sx + 42). */
const SEQUENCE_SELF_LOOP_OFFSET_PX = 42; // Matches the 42px horizontal reach off lifeline centre in declarative-renderer.ts.
/** Vertical return drop (px) for sequence self-messages matching declarative-renderer. */
const SEQUENCE_SELF_LOOP_HEIGHT_PX = 16; // Matches the 16px vertical leg in declarative-renderer sequence self-loops.

/** Options for `DeclarativeSpecToDiagramDocument`. */
export interface DeclarativePresetDocumentOptions {
    /** Optional document ID (defaults to deterministic slug derived from kind and title). */
    DocumentID?: string;
    /** Optional initial page ID (defaults to `'page-1'`). */
    PageID?: string;
    /** Optional initial layer ID (defaults to `'layer-1'`). */
    LayerID?: string;
}

function allocateUniqueId(raw: string, prefix: string, used: Set<string>): string {
    const clean = raw.trim() || prefix;
    let candidate = clean;
    let key = CanonicalDiagramKey(candidate);
    if (!used.has(key)) {
        used.add(key);
        return candidate;
    }
    let idx = 2;
    candidate = `${prefix}-${clean}`;
    key = CanonicalDiagramKey(candidate);
    while (used.has(key)) {
        candidate = `${prefix}-${clean}-${idx++}`;
        key = CanonicalDiagramKey(candidate);
    }
    used.add(key);
    return candidate;
}

function mapNodeShape(node: DeclarativeDiagramNode, specKind: DeclarativeDiagramSpec['kind']): DiagramShapeKind {
    if (specKind === 'sequence' || node.kind === 'participant') return 'lifeline';
    switch (node.kind) {
        case 'start':
        case 'end':
            return 'start-end';
        case 'decision':
            return 'decision';
        case 'database':
            return 'database';
        case 'external':
            return 'data';
        default:
            return 'process';
    }
}

function mapNodeStatus(kind: DeclarativeDiagramNode['kind']): DiagramNodeStatus {
    if (kind === 'success') return 'success';
    if (kind === 'waiting') return 'warning';
    if (kind === 'error') return 'error';
    return 'default';
}

function mapLaneAccent(role: string | undefined): string {
    if (role === 'exceptions' || role === 'terminal') return 'var(--mj-status-error)';
    if (role === 'waiting') return 'var(--mj-status-warning)';
    return 'var(--mj-brand-primary)';
}

function mapCardTone(tone: DeclarativeDiagramCardTone | undefined): DiagramBadgeTone {
    if (tone === 'success') return 'success';
    if (tone === 'warning') return 'warning';
    if (tone === 'error') return 'error';
    if (tone === 'neutral') return 'neutral';
    return 'brand';
}

function buildGroupsFromLayout(
    spec: DeclarativeDiagramSpec,
    layout: DeclarativeLayoutOutput,
    pageID: string,
    layerID: string,
    usedIDs: Set<string>,
    laneIdMap: Map<string, string>,
): DiagramGroup[] {
    return layout.Lanes.map((lane, idx) => {
        const groupID = allocateUniqueId(lane.ID, 'lane', usedIDs);
        laneIdMap.set(lane.ID, groupID);
        return {
            ID: groupID,
            PageID: pageID,
            LayerID: layerID,
            ZIndex: idx,
            Kind: spec.kind === 'sequence' ? 'group' : 'swimlane',
            Label: lane.Label,
            Subtitle: lane.Sublabel,
            Position: { X: Math.round(lane.X), Y: Math.round(lane.Y) },
            Size: { Width: Math.round(lane.Width), Height: Math.round(lane.Height) },
            AccentColor: mapLaneAccent(lane.Role),
            Orientation: lane.Vertical ? 'vertical' : 'horizontal',
        };
    });
}

function buildNodesFromLayout(
    spec: DeclarativeDiagramSpec,
    layout: DeclarativeLayoutOutput,
    pageID: string,
    layerID: string,
    usedIDs: Set<string>,
    laneIdMap: Map<string, string>,
    nodeIdMap: Map<string, string>,
): DiagramNode[] {
    const mainSet = new Set(spec.mainPath ?? (spec.kind === 'sequence' ? spec.nodes.map((n) => n.id) : []));
    const lifelineById = new Map((layout.Lifelines ?? []).map((ll) => [ll.ID, ll]));

    return spec.nodes.map((n, idx) => {
        const pos = layout.Nodes[n.id]!;
        const nodeID = allocateUniqueId(n.id, 'node', usedIDs);
        nodeIdMap.set(n.id, nodeID);
        const shape = mapNodeShape(n, spec.kind);
        const isMain = mainSet.has(n.id);
        const lifeline = lifelineById.get(n.id);
        const topLeftX = Math.round(pos.X - pos.Width / 2);
        const topLeftY = Math.round(pos.Y - pos.Height / 2);
        const height = lifeline ? Math.max(pos.Height, Math.round(lifeline.Y2 - topLeftY)) : Math.round(pos.Height);

        const badges: DiagramBadge[] = [];
        if (n.step) badges.push({ Label: 'Step', Value: n.step, Tone: 'brand' });
        if (isMain && spec.kind !== 'sequence') badges.push({ Label: 'Path', Value: 'Main', Tone: 'brand' });

        const groupID = spec.kind === 'sequence' ? null : (n.lane ? (laneIdMap.get(n.lane) ?? null) : null);

        return {
            ID: nodeID,
            PageID: pageID,
            LayerID: layerID,
            ZIndex: idx,
            Kind: shape,
            Type: n.kind ?? 'task',
            Label: n.label,
            Subtitle: n.sublabel,
            Description: n.detail,
            Status: mapNodeStatus(n.kind),
            AccentColor: isMain ? 'var(--mj-brand-primary)' : undefined,
            Position: { X: topLeftX, Y: topLeftY },
            Size: { Width: Math.round(pos.Width), Height: height },
            GroupID: groupID,
            Badges: badges.length > 0 ? badges : undefined,
            Ports:
                spec.kind === 'sequence'
                    ? []
                    : [
                          { ID: `${nodeID}-in`, Direction: 'input', Side: 'left', Multiple: true },
                          { ID: `${nodeID}-out`, Direction: 'output', Side: 'right', Multiple: true },
                      ],
        };
    });
}

function computeLifelineOffsetRatio(node: DiagramNode, y: number): number {
    const span = Math.max(1, node.Size.Height);
    return Math.max(0, Math.min(1, (y - node.Position.Y) / span));
}

function resolveSequenceMessageGeometry(
    edge: DeclarativeRoutedEdge,
    idx: number,
    srcNode: DiagramNode,
    tgtNode: DiagramNode,
): {
    SourcePortID: string;
    TargetPortID: string;
    SourceSide: DiagramSide;
    TargetSide: DiagramSide;
    Waypoints?: DiagramPoint[];
} {
    const y = edge.MessageY ?? (edge.LabelY !== undefined ? edge.LabelY + 8 : Math.round(srcNode.Position.Y + srcNode.Size.Height / 2));
    const isSelf = DiagramIdsEqual(srcNode.ID, tgtNode.ID);
    const srcPortID = `${srcNode.ID}-msg-${idx}-out`;
    const tgtPortID = `${tgtNode.ID}-msg-${idx}-in`;

    if (isSelf) {
        const returnY = y + SEQUENCE_SELF_LOOP_HEIGHT_PX;
        srcNode.Ports.push({
            ID: srcPortID,
            Direction: 'output',
            Side: 'right',
            OffsetRatio: computeLifelineOffsetRatio(srcNode, y),
            Multiple: true,
        });
        tgtNode.Ports.push({
            ID: tgtPortID,
            Direction: 'input',
            Side: 'right',
            OffsetRatio: computeLifelineOffsetRatio(tgtNode, returnY),
            Multiple: true,
        });
        const srcCenterX = Math.round((srcNode.Position.X + srcNode.Size.Width / 2) * 100) / 100;
        const loopRightX = Math.round(srcCenterX + SEQUENCE_SELF_LOOP_OFFSET_PX);
        return {
            SourcePortID: srcPortID,
            TargetPortID: tgtPortID,
            SourceSide: 'right',
            TargetSide: 'right',
            Waypoints: [
                { X: loopRightX, Y: y },
                { X: loopRightX, Y: returnY },
            ],
        };
    }

    const srcCenterX = srcNode.Position.X + srcNode.Size.Width / 2;
    const tgtCenterX = tgtNode.Position.X + tgtNode.Size.Width / 2;
    const forward = tgtCenterX >= srcCenterX;
    const srcSide: DiagramSide = forward ? 'right' : 'left';
    const tgtSide: DiagramSide = forward ? 'left' : 'right';

    srcNode.Ports.push({
        ID: srcPortID,
        Direction: 'output',
        Side: srcSide,
        OffsetRatio: computeLifelineOffsetRatio(srcNode, y),
        Multiple: true,
    });
    tgtNode.Ports.push({
        ID: tgtPortID,
        Direction: 'input',
        Side: tgtSide,
        OffsetRatio: computeLifelineOffsetRatio(tgtNode, y),
        Multiple: true,
    });

    return {
        SourcePortID: srcPortID,
        TargetPortID: tgtPortID,
        SourceSide: srcSide,
        TargetSide: tgtSide,
    };
}

function buildEdgesFromLayout(
    spec: DeclarativeDiagramSpec,
    layout: DeclarativeLayoutOutput,
    nodes: DiagramNode[],
    pageID: string,
    layerID: string,
    usedIDs: Set<string>,
    nodeIdMap: Map<string, string>,
    edgeIdMap: Map<string, string>,
): DiagramEdge[] {
    const nodeById = new Map<string, DiagramNode>(nodes.map((n) => [n.ID, n]));
    const edges: DiagramEdge[] = layout.Edges.map((edge, idx): DiagramEdge => {
        const edgeID = allocateUniqueId(edge.id, 'edge', usedIDs);
        edgeIdMap.set(edge.id, edgeID);
        const srcID = nodeIdMap.get(edge.from)!;
        const tgtID = nodeIdMap.get(edge.to)!;
        const role = edge.role ?? 'default';
        const isDashed = role === 'error' || role === 'return' || role === 'conditional';
        const color = role === 'error' ? 'var(--mj-status-error)' : edge.IsMain ? 'var(--mj-brand-primary)' : undefined;

        const seqGeom =
            spec.kind === 'sequence'
                ? resolveSequenceMessageGeometry(edge, idx, nodeById.get(srcID)!, nodeById.get(tgtID)!)
                : undefined;

        return {
            ID: edgeID,
            PageID: pageID,
            LayerID: layerID,
            ZIndex: idx,
            SourceNodeID: srcID,
            TargetNodeID: tgtID,
            ...(seqGeom?.SourcePortID ? { SourcePortID: seqGeom.SourcePortID } : {}),
            ...(seqGeom?.TargetPortID ? { TargetPortID: seqGeom.TargetPortID } : {}),
            ...(seqGeom?.SourceSide ? { SourceSide: seqGeom.SourceSide } : {}),
            ...(seqGeom?.TargetSide ? { TargetSide: seqGeom.TargetSide } : {}),
            ...(seqGeom?.Waypoints ? { Waypoints: seqGeom.Waypoints } : {}),
            Label: edge.label,
            LabelDetail: edge.data,
            Routing: spec.kind === 'sequence' ? 'straight' : 'orthogonal',
            LineStyle: isDashed ? 'dashed' : 'solid',
            Color: color,
            StrokeWidth: edge.IsMain ? 2.5 : 1.5,
            EndMarker: role === 'return' ? 'open-arrow' : 'arrow',
        };
    });

    if (spec.kind === 'sequence') {
        for (const node of nodes) {
            if (node.Ports.length === 0) {
                node.Ports.push(
                    { ID: `${node.ID}-in`, Direction: 'input', Side: 'left', Multiple: true },
                    { ID: `${node.ID}-out`, Direction: 'output', Side: 'right', Multiple: true },
                );
            }
        }
    }

    return edges;
}

function buildCalloutAnnotations(
    cards: readonly DeclarativeDiagramCard[],
    layout: DeclarativeLayoutOutput,
    pageID: string,
    layerID: string,
    usedIDs: Set<string>,
    nodeIdMap: Map<string, string>,
): DiagramAnnotation[] {
    if (cards.length === 0) return [];
    const totalW = Math.max(layout.Width, CALLOUT_LEFT_MARGIN_PX * 2 + CALLOUT_CARD_WIDTH_PX);
    const perRow = Math.max(1, Math.floor((totalW - CALLOUT_LEFT_MARGIN_PX * 2 + CALLOUT_CARD_GAP_PX) / (CALLOUT_CARD_WIDTH_PX + CALLOUT_CARD_GAP_PX)));
    const baseY = Math.round(layout.Bottom + 28);

    return cards.map((card, idx) => {
        const annID = allocateUniqueId(card.id, 'card', usedIDs);
        const x = CALLOUT_LEFT_MARGIN_PX + (idx % perRow) * (CALLOUT_CARD_WIDTH_PX + CALLOUT_CARD_GAP_PX);
        const y = baseY + Math.floor(idx / perRow) * (CALLOUT_CARD_HEIGHT_PX + CALLOUT_CARD_GAP_PX);
        const targetNodeRaw = card.nodes?.[0];
        const anchoredNodeID = targetNodeRaw ? nodeIdMap.get(targetNodeRaw) : undefined;
        const text = card.body ? `${card.title}: ${card.body}` : card.title;
        return {
            ID: annID,
            PageID: pageID,
            LayerID: layerID,
            ZIndex: idx,
            Kind: 'callout',
            Text: text,
            Position: { X: x, Y: y },
            Size: { Width: CALLOUT_CARD_WIDTH_PX, Height: CALLOUT_CARD_HEIGHT_PX },
            Tone: mapCardTone(card.tone),
            Anchor: anchoredNodeID ? { Kind: 'node', PageID: pageID, ElementID: anchoredNodeID } : undefined,
        };
    });
}

function buildPresetSemanticModel(
    spec: DeclarativeDiagramSpec,
    layout: DeclarativeLayoutOutput,
    nodeIdMap: Map<string, string>,
    edgeIdMap: Map<string, string>,
): DiagramSemanticModel | undefined {
    if (spec.kind === 'sequence') {
        const participants = spec.nodes.map((n) => nodeIdMap.get(n.id)!);
        const events: DiagramSequenceEvent[] = [];
        const phases = spec.phases ?? [];
        const phaseByStart = new Map<number, string>();
        const phaseEndSet = new Set<number>();
        for (const p of phases) {
            phaseByStart.set(p.fromMessage, p.label);
            phaseEndSet.add(p.toMessage);
        }
        layout.Edges.forEach((edge, idx) => {
            const phaseLabel = phaseByStart.get(idx);
            if (phaseLabel) events.push({ Kind: 'phase', Label: phaseLabel });
            const edgeID = edgeIdMap.get(edge.id)!;
            events.push({ Kind: edge.role === 'return' ? 'return' : 'call', EdgeID: edgeID });
            if (phaseEndSet.has(idx)) events.push({ Kind: 'end' });
        });
        return { Kind: 'sequence', Participants: participants, Events: events };
    }
    if (spec.kind === 'lifecycle') {
        const states: Record<string, { Kind: 'state' | 'start' | 'end' | 'choice' | 'composite'; ParentID?: string }> = {};
        for (const n of spec.nodes) {
            const id = nodeIdMap.get(n.id)!;
            const stateKind = n.kind === 'start' ? 'start' : n.kind === 'end' ? 'end' : n.kind === 'decision' ? 'choice' : 'state';
            states[CanonicalDiagramKey(id)] = { Kind: stateKind };
        }
        const transitions = layout.Edges.map((e) => edgeIdMap.get(e.id)!);
        return { Kind: 'state', States: states, Transitions: transitions };
    }
    return undefined;
}

/**
 * Converts a validated declarative diagram spec (`workflow`, `lifecycle`, `sequence`, `dataflow`)
 * into a fully editable, normalized `DiagramDocument` preserving exact layout geometry,
 * lanes/phases, main-path emphasis, summary rule callouts, and dialect semantics.
 */
export function DeclarativeSpecToDiagramDocument(
    spec: DeclarativeDiagramSpec,
    options: DeclarativePresetDocumentOptions = {},
): DiagramDocument {
    const layout = ComputeDeclarativeDiagramLayout(spec);
    const slug = spec.title
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '') || 'diagram';
    const docID = options.DocumentID ?? `preset-${spec.kind}-${slug}`;
    const pageID = options.PageID ?? 'page-1';
    const layerID = options.LayerID ?? 'layer-1';
    const usedIDs = new Set<string>([CanonicalDiagramKey(docID), CanonicalDiagramKey(pageID), CanonicalDiagramKey(layerID)]);

    const laneIdMap = new Map<string, string>();
    const nodeIdMap = new Map<string, string>();
    const edgeIdMap = new Map<string, string>();

    const groups = buildGroupsFromLayout(spec, layout, pageID, layerID, usedIDs, laneIdMap);
    const nodes = buildNodesFromLayout(spec, layout, pageID, layerID, usedIDs, laneIdMap, nodeIdMap);
    const edges = buildEdgesFromLayout(spec, layout, nodes, pageID, layerID, usedIDs, nodeIdMap, edgeIdMap);
    const annotations = buildCalloutAnnotations(spec.cards ?? [], layout, pageID, layerID, usedIDs, nodeIdMap);
    const semanticModel = buildPresetSemanticModel(spec, layout, nodeIdMap, edgeIdMap);

    const doc: DiagramDocument = {
        ID: docID,
        Title: spec.title,
        Description: spec.subtitle,
        Direction: 'horizontal',
        DefaultRouting: spec.kind === 'sequence' ? 'straight' : 'orthogonal',
        Preset: spec.kind,
        Pages: [{ ID: pageID, Name: spec.title, Order: 0 }],
        Layers: [{ ID: layerID, PageID: pageID, Name: 'Main', Order: 0, Visible: true, Locked: false }],
        Groups: groups,
        Nodes: nodes,
        Edges: edges,
        Annotations: annotations.length > 0 ? annotations : undefined,
        SemanticModel: semanticModel,
    };

    return NormalizeDiagramDocument(doc, { wire: true });
}
