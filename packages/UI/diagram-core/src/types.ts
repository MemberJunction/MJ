/**
 * Pure L0 domain model and canonical cancelable event argument types for
 * `@memberjunction/diagram-core`.
 *
 * Zero DOM dependencies, zero Angular/React/Svelte dependencies, zero
 * MemberJunction runtime dependencies. Extends `MJCancellableEventArgs` and
 * `MJEventArgs` from `@memberjunction/ui-primitives-core/core`.
 */
import { MJCancellableEventArgs, MJEventArgs } from '@memberjunction/ui-primitives-core/core';

/** Current serialized schema version for `DiagramDocument` JSON payloads. */
export const DIAGRAM_SCHEMA_VERSION = 1;

/** 2D Cartesian coordinate in canvas units. */
export interface DiagramPoint {
    X: number;
    Y: number;
}

/** Width and height dimensions in canvas units. */
export interface DiagramSize {
    Width: number;
    Height: number;
}

/** Axis-aligned rectangle in canvas coordinates. */
export interface DiagramRect {
    X: number;
    Y: number;
    Width: number;
    Height: number;
}

/** Min/max bounding box in canvas coordinates. */
export interface DiagramBounds {
    MinX: number;
    MinY: number;
    MaxX: number;
    MaxY: number;
    Width: number;
    Height: number;
}

/** Named attachment side on a node card or stencil shape. */
export type DiagramSide = 'left' | 'right' | 'top' | 'bottom' | 'auto';

/** Built-in Lucidchart/Visio stencil shape kinds plus an extensible `custom` kind. */
export type DiagramShapeKind =
    | 'process'
    | 'decision'
    | 'start-end'
    | 'database'
    | 'note'
    | 'swimlane'
    | 'group'
    | 'custom';

/** Visual status tone rendered on a diagram node. */
export type DiagramNodeStatus =
    | 'default'
    | 'success'
    | 'error'
    | 'warning'
    | 'running'
    | 'disabled'
    | 'pending'
    | 'skipped';

/** Semantic badge tone aligned with MJ design tokens. */
export type DiagramBadgeTone = 'neutral' | 'brand' | 'success' | 'warning' | 'error' | 'info';

/** Compact metadata chip rendered on a diagram node. */
export interface DiagramBadge {
    Label: string;
    Value: string;
    Tone?: DiagramBadgeTone;
    Icon?: string;
    Color?: string;
}

/** Connection port anchor on a diagram node. */
export interface DiagramPort {
    ID: string;
    Direction: 'input' | 'output' | 'both';
    Side: DiagramSide;
    /** Normalized offset [0..1] along the port's side (defaults to 0.5 center). */
    OffsetRatio?: number;
    Multiple?: boolean;
    Disabled?: boolean;
    Label?: string;
    Category?: string;
}

/** Node element inside a `DiagramDocument`. */
export interface DiagramNode {
    ID: string;
    Kind: DiagramShapeKind;
    /** Optional domain-specific type identifier (e.g., `'Action'`, `'Entity'`, `'Service'`). */
    Type?: string;
    Label: string;
    Subtitle?: string;
    Description?: string;
    Icon?: string;
    /** Semantic token or CSS color accent (e.g. `var(--mj-brand-primary)`). */
    AccentColor?: string;
    Status?: DiagramNodeStatus;
    StatusMessage?: string;
    Position: DiagramPoint;
    Size: DiagramSize;
    Ports: DiagramPort[];
    Badges?: DiagramBadge[];
    /** Optional owning group or swimlane ID. */
    GroupID?: string | null;
    Locked?: boolean;
    Collapsed?: boolean;
    ZIndex?: number;
    /** Opaque serializable domain data payload. */
    Data?: Record<string, unknown>;
}

/** Connector path routing algorithm. */
export type DiagramEdgeRouting = 'orthogonal' | 'curved' | 'straight';

/** Stroke dash pattern for a diagram edge. */
export type DiagramEdgeLineStyle = 'solid' | 'dashed' | 'dotted';

/** Start/end arrowhead marker style for a diagram edge. */
export type DiagramMarkerKind = 'none' | 'arrow' | 'open-arrow' | 'diamond' | 'circle';

/** Directed or undirected connector edge between two diagram nodes. */
export interface DiagramEdge {
    ID: string;
    SourceNodeID: string;
    SourcePortID?: string;
    SourceSide?: DiagramSide;
    TargetNodeID: string;
    TargetPortID?: string;
    TargetSide?: DiagramSide;
    Label?: string;
    LabelDetail?: string;
    Routing?: DiagramEdgeRouting;
    LineStyle?: DiagramEdgeLineStyle;
    Color?: string;
    StrokeWidth?: number;
    Animated?: boolean;
    StartMarker?: DiagramMarkerKind;
    EndMarker?: DiagramMarkerKind;
    Waypoints?: DiagramPoint[];
    Data?: Record<string, unknown>;
}

/** Container visual style: framed group box or swimlane band. */
export type DiagramGroupKind = 'group' | 'swimlane';

/** Swimlane or group container framing member nodes. */
export interface DiagramGroup {
    ID: string;
    Kind: DiagramGroupKind;
    Label: string;
    Subtitle?: string;
    Position: DiagramPoint;
    Size: DiagramSize;
    AccentColor?: string;
    ParentGroupID?: string | null;
    Collapsed?: boolean;
    Locked?: boolean;
    Padding?: number;
    HeaderHeight?: number;
    Orientation?: 'horizontal' | 'vertical';
    Data?: Record<string, unknown>;
}

/** Canvas pan and zoom state. */
export interface DiagramViewport {
    X: number;
    Y: number;
    Scale: number;
}

/** Active multi-selection across nodes, edges, and groups. */
export interface DiagramSelection {
    NodeIDs: string[];
    EdgeIDs: string[];
    GroupIDs: string[];
}

/** Primary flow direction for hierarchical auto-layout. */
export type DiagramLayoutDirection = 'horizontal' | 'vertical';

/** Supported node alignment operations. */
export type DiagramAlignment = 'left' | 'center-x' | 'right' | 'top' | 'center-y' | 'bottom';

/** Supported node distribution axes. */
export type DiagramDistributionAxis = 'horizontal' | 'vertical';

/** Magnetic alignment guide emitted while dragging a node. */
export interface DiagramSnapGuide {
    Axis: 'horizontal' | 'vertical';
    Coordinate: number;
    Start: number;
    End: number;
}

/** Complete serializable diagram document model. */
export interface DiagramDocument {
    SchemaVersion?: number;
    ID: string;
    Title?: string;
    Direction?: DiagramLayoutDirection;
    DefaultRouting?: DiagramEdgeRouting;
    GridSize?: number;
    Nodes: DiagramNode[];
    Edges: DiagramEdge[];
    Groups: DiagramGroup[];
    Metadata?: Record<string, unknown>;
}

/** Structural validation finding produced by `ValidateDiagramDocument`. */
export interface DiagramValidationIssue {
    Code:
        | 'invalid-schema-version'
        | 'duplicate-id'
        | 'dangling-edge-endpoint'
        | 'dangling-group-reference'
        | 'cyclic-group-hierarchy'
        | 'invalid-geometry';
    Severity: 'error' | 'warning';
    ElementID?: string;
    Message: string;
}

// ---------------------------------------------------------------------------
// Canonical L0–L3 Event Arguments (Before* / After* cancelable contract)
// ---------------------------------------------------------------------------

/** Fired synchronously BEFORE selection changes; set `Cancel = true` to veto. */
export class BeforeDiagramSelectionChangeEventArgs<TSource = unknown> extends MJCancellableEventArgs<TSource> {
    public constructor(
        source: TSource,
        public readonly NextSelection: DiagramSelection,
        public readonly PreviousSelection: DiagramSelection,
    ) {
        super(source);
    }
}

/** Fired AFTER selection changes (suppressed if `BeforeDiagramSelectionChange` was canceled). */
export class AfterDiagramSelectionChangeEventArgs<TSource = unknown> extends MJEventArgs<TSource> {
    public constructor(
        source: TSource,
        public readonly Selection: DiagramSelection,
        public readonly PreviousSelection: DiagramSelection,
    ) {
        super(source);
    }
}

/** Node position delta payload used for move events. */
export interface DiagramNodeMoveDelta {
    NodeID: string;
    From: DiagramPoint;
    To: DiagramPoint;
}

/** Fired synchronously BEFORE a completed node move commits; set `Cancel = true` to revert. */
export class BeforeDiagramNodeMoveEventArgs<TSource = unknown> extends MJCancellableEventArgs<TSource> {
    public constructor(
        source: TSource,
        public readonly Moves: readonly DiagramNodeMoveDelta[],
    ) {
        super(source);
    }
}

/** Fired AFTER a node move commits. */
export class AfterDiagramNodeMoveEventArgs<TSource = unknown> extends MJEventArgs<TSource> {
    public constructor(
        source: TSource,
        public readonly Moves: readonly DiagramNodeMoveDelta[],
    ) {
        super(source);
    }
}

/** Fired synchronously BEFORE a new edge is created; set `Cancel = true` to reject the connection. */
export class BeforeDiagramEdgeCreateEventArgs<TSource = unknown> extends MJCancellableEventArgs<TSource> {
    public constructor(
        source: TSource,
        public readonly Edge: DiagramEdge,
    ) {
        super(source);
    }
}

/** Fired AFTER a new edge is created. */
export class AfterDiagramEdgeCreateEventArgs<TSource = unknown> extends MJEventArgs<TSource> {
    public constructor(
        source: TSource,
        public readonly Edge: DiagramEdge,
    ) {
        super(source);
    }
}

/** Fired synchronously BEFORE selected elements are deleted; set `Cancel = true` to block deletion. */
export class BeforeDiagramDeleteEventArgs<TSource = unknown> extends MJCancellableEventArgs<TSource> {
    public constructor(
        source: TSource,
        public readonly Selection: DiagramSelection,
    ) {
        super(source);
    }
}

/** Fired AFTER selected elements are deleted. */
export class AfterDiagramDeleteEventArgs<TSource = unknown> extends MJEventArgs<TSource> {
    public constructor(
        source: TSource,
        public readonly Deleted: DiagramSelection,
    ) {
        super(source);
    }
}

/** Fired synchronously BEFORE a new node is added from palette/stencil; set `Cancel = true` to block. */
export class BeforeDiagramNodeAddEventArgs<TSource = unknown> extends MJCancellableEventArgs<TSource> {
    public constructor(
        source: TSource,
        public readonly Node: DiagramNode,
    ) {
        super(source);
    }
}

/** Fired AFTER a new node is added. */
export class AfterDiagramNodeAddEventArgs<TSource = unknown> extends MJEventArgs<TSource> {
    public constructor(
        source: TSource,
        public readonly Node: DiagramNode,
    ) {
        super(source);
    }
}

/** Group/swimlane position delta payload used for move events. */
export interface DiagramGroupMoveDelta {
    GroupID: string;
    From: DiagramPoint;
    To: DiagramPoint;
}

/** Fired synchronously BEFORE a group/swimlane drag commits; set `Cancel = true` to revert. */
export class BeforeDiagramGroupMoveEventArgs<TSource = unknown> extends MJCancellableEventArgs<TSource> {
    public constructor(
        source: TSource,
        public readonly GroupMoves: readonly DiagramGroupMoveDelta[],
        public readonly MemberMoves: readonly DiagramNodeMoveDelta[],
    ) {
        super(source);
    }
}

/** Fired AFTER a group/swimlane drag commits. */
export class AfterDiagramGroupMoveEventArgs<TSource = unknown> extends MJEventArgs<TSource> {
    public constructor(
        source: TSource,
        public readonly GroupMoves: readonly DiagramGroupMoveDelta[],
        public readonly MemberMoves: readonly DiagramNodeMoveDelta[],
    ) {
        super(source);
    }
}

/** Fired synchronously BEFORE a new group/swimlane is added; set `Cancel = true` to block. */
export class BeforeDiagramGroupAddEventArgs<TSource = unknown> extends MJCancellableEventArgs<TSource> {
    public constructor(
        source: TSource,
        public readonly Group: DiagramGroup,
    ) {
        super(source);
    }
}

/** Fired AFTER a new group/swimlane is added. */
export class AfterDiagramGroupAddEventArgs<TSource = unknown> extends MJEventArgs<TSource> {
    public constructor(
        source: TSource,
        public readonly Group: DiagramGroup,
    ) {
        super(source);
    }
}

/**
 * Fired synchronously BEFORE document-wide mutations (paste, auto-layout, align,
 * distribute, undo, redo) apply. In `Controlled` mode the host receives the complete
 * `ProposedDocument` and `ProposedSelection` without mutating internal controller state.
 */
export class BeforeDiagramDocumentMutationEventArgs<TSource = unknown> extends MJCancellableEventArgs<TSource> {
    public constructor(
        source: TSource,
        public readonly Reason: string,
        public readonly ProposedDocument: DiagramDocument,
        public readonly ProposedSelection: DiagramSelection,
    ) {
        super(source);
    }
}

/** Informational event emitted whenever the diagram document mutates. */
export class DiagramDocumentChangedEventArgs<TSource = unknown> extends MJEventArgs<TSource> {
    public constructor(
        source: TSource,
        public readonly Document: DiagramDocument,
        public readonly Reason: string,
    ) {
        super(source);
    }
}

/** Informational event emitted when the canvas viewport pans or zooms. */
export class DiagramViewportChangedEventArgs<TSource = unknown> extends MJEventArgs<TSource> {
    public constructor(
        source: TSource,
        public readonly Viewport: DiagramViewport,
    ) {
        super(source);
    }
}

/** Informational event emitted when a user double-clicks a node or edge to inspect/edit it. */
export class DiagramElementActivatedEventArgs<TSource = unknown> extends MJEventArgs<TSource> {
    public constructor(
        source: TSource,
        public readonly Kind: 'node' | 'edge' | 'group',
        public readonly ElementID: string,
    ) {
        super(source);
    }
}
