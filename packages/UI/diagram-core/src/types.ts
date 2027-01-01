/**
 * Pure L0 domain model and canonical cancelable event argument types for
 * `@memberjunction/diagram-core`.
 *
 * Zero DOM dependencies, zero Angular/React/Svelte dependencies, zero
 * MemberJunction runtime dependencies. Extends `MJCancellableEventArgs` and
 * `MJEventArgs` from `@memberjunction/ui-primitives-core/core`.
 */
import { MJCancellableEventArgs, MJEventArgs } from '@memberjunction/ui-primitives-core/core';
import type {
    BoundRecordAnchor,
    BoundRecordHandle,
    DynamicDataGroupBinding,
    ErdEntityBinding,
    ErdForeignKey,
    InitialViewport,
    LayoutPin,
    LiveEntityRecordBinding,
} from './erd-live-types.js';

/** Current serialized schema version for `DiagramDocument` JSON payloads (wire format v2). */
export const DIAGRAM_SCHEMA_VERSION = 2;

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
    | 'subprocess'
    | 'data'
    | 'document'
    | 'actor'
    | 'manual-operation'
    | 'sticky'
    | 'callout'
    | 'page-reference'
    | 'lifeline'
    | 'table'
    | 'card'
    | 'custom';

/** Visual status tone rendered on a diagram node. */
export type DiagramNodeStatus = 'default' | 'success' | 'error' | 'warning' | 'running' | 'disabled' | 'pending' | 'skipped';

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
    /** Normalized offset [0..1] along the port side (defaults to 0.5 center). */
    OffsetRatio?: number;
    Multiple?: boolean;
    Disabled?: boolean;
    Label?: string;
    Category?: string;
}

/** Multi-page canvas descriptor in v2 `DiagramDocument`. */
export interface DiagramPage {
    ID: string;
    Name: string;
    Order: number;
    Size?: DiagramSize;
    /** CSS custom property (e.g. '--mj-bg-canvas') or semantic role token name. */
    BackgroundToken?: string;
}

/** Layer descriptor scoped to a single page in v2 `DiagramDocument`. */
export interface DiagramLayer {
    ID: string;
    PageID: string;
    Name: string;
    Order: number;
    Visible: boolean;
    Locked: boolean;
}

/** Page/layer placement coordinates shared across nodes, edges, groups, and annotations. */
export interface DiagramPlacement {
    PageID: string;
    LayerID: string;
    ZIndex?: number;
}

/** Anchor reference attaching annotations or threads to canvas elements, points, or live records. */
export type DiagramAnchor =
    | { Kind: 'node' | 'edge' | 'group' | 'annotation'; PageID: string; ElementID: string }
    | { Kind: 'canvas'; PageID: string; Point: DiagramPoint }
    | BoundRecordAnchor;

/** Typed data card binding stored on nodes and callouts (reference-only, zero cached values). */
export type DiagramCard =
    | { Kind: 'EntityView'; ViewID: string; EntityName: string; ValueField?: string; Display: 'kpi' | 'summary' | 'table' }
    | {
          Kind: 'SavedQuery';
          QueryID: string;
          Parameters?: Record<string, string | number | boolean>;
          ValueField?: string;
          Display: 'kpi' | 'summary' | 'table';
      }
    | { Kind: 'Artifact'; ArtifactID: string; VersionID?: string; Display: 'link' | 'preview' }
    | LiveEntityRecordBinding;

/** Authored sticky note, callout, or label annotation on a diagram page. */
export interface DiagramAnnotation extends DiagramPlacement {
    ID: string;
    Kind: 'sticky' | 'callout' | 'label';
    Text: string;
    Position: DiagramPoint;
    Size: DiagramSize;
    Anchor?: DiagramAnchor;
    Tone?: DiagramBadgeTone;
    Locked?: boolean;
    Card?: DiagramCard;
}

/** Theme token overrides resolved for standalone export or Brand Kit binding. */
export type DiagramThemeTokens = Partial<
    Record<
        'Background' | 'Surface' | 'SurfaceCard' | 'Border' | 'BorderStrong' | 'TextPrimary' | 'TextSecondary' | 'Accent' | 'EdgeStroke',
        string
    >
>;

/** Optional Brand Kit or preset theme binding persisted on a v2 document. */
export interface DiagramThemeBinding {
    BrandKitID?: string;
    BrandKitVersionID?: string;
    PresetID?: string;
    Appearance: 'system' | 'light' | 'dark';
    Tokens?: DiagramThemeTokens;
}

/** Document preset domain hint including `'erd'` for editable custom ERDs. */
export type DiagramDocumentPreset = 'workflow' | 'lifecycle' | 'sequence' | 'dataflow' | 'erd';

/** ER crow-foot endpoint cardinality marker. */
export type DiagramCardinality = 'zero-or-one' | 'one' | 'zero-or-many' | 'one-or-many';

export type DiagramSequenceEvent =
    | { Kind: 'call' | 'return'; EdgeID: string }
    | { Kind: 'note'; AnnotationID: string }
    | { Kind: 'phase' | 'loop' | 'alt' | 'else' | 'opt' | 'par' | 'end'; Label?: string };

export interface DiagramClassMember {
    Name: string;
    Type?: string;
    Method?: boolean;
    Visibility?: '+' | '-' | '#' | '~';
}

/** Map keys are canonical native element IDs. Event and member order is authored. */
export type DiagramSemanticModel =
    | { Kind: 'flowchart'; Directions: Record<string, 'TB' | 'TD' | 'LR'> }
    | { Kind: 'sequence'; Participants: string[]; Events: DiagramSequenceEvent[] }
    | { Kind: 'er'; Entities: Record<string, { Name: string; Type: string; PK?: boolean; FK?: boolean }[]> }
    | {
          Kind: 'class';
          Classes: Record<string, DiagramClassMember[]>;
          Relationships: Record<string, 'association' | 'inheritance' | 'composition'>;
      }
    | {
          Kind: 'state';
          States: Record<string, { Kind: 'state' | 'start' | 'end' | 'choice' | 'composite'; ParentID?: string }>;
          Transitions: string[];
      };

export interface DiagramDocumentExtensions {
    Description?: string;
    Pages?: DiagramPage[];
    Layers?: DiagramLayer[];
    Annotations?: DiagramAnnotation[];
    Theme?: DiagramThemeBinding;
    Preset?: DiagramDocumentPreset;
    InitialViewport?: InitialViewport;
    SemanticModel?: DiagramSemanticModel;
}

/** Node element inside a `DiagramDocument`. */
export interface DiagramNode extends Partial<DiagramPlacement> {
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
    PageID?: string;
    LayerID?: string;
    Locked?: boolean;
    Collapsed?: boolean;
    TargetPageID?: string;
    ZIndex?: number;
    LayoutPin?: LayoutPin;
    ErdBinding?: ErdEntityBinding;
    Card?: DiagramCard;
    BoundRecordHandle?: BoundRecordHandle;
    /** Opaque serializable domain data payload. */
    Data?: Record<string, unknown>;
}

/** Connector path routing algorithm. */
export type DiagramEdgeRouting = 'orthogonal' | 'curved' | 'straight';

/** Stroke dash pattern for a diagram edge. */
export type DiagramEdgeLineStyle = 'solid' | 'dashed' | 'dotted';

/** Start/end arrowhead or crow-foot marker style for a diagram edge. */
export type DiagramMarkerKind =
    | 'none'
    | 'arrow'
    | 'open-arrow'
    | 'diamond'
    | 'circle'
    | 'open-diamond'
    | 'triangle'
    | 'open-triangle'
    | 'crow-foot'
    | DiagramCardinality;

/** Edge authorship origin: schema-generated FK edge vs manually authored edge. */
export type DiagramEdgeOrigin = 'schema' | 'user';

/** Directed or undirected connector edge between two diagram nodes. */
export interface DiagramEdge extends Partial<DiagramPlacement> {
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
    /** SVG uses each endpoint's cardinality in place of an omitted, 'none' or 'arrow' marker. */
    SourceCardinality?: DiagramCardinality;
    TargetCardinality?: DiagramCardinality;
    Waypoints?: DiagramPoint[];
    PageID?: string;
    LayerID?: string;
    Origin?: DiagramEdgeOrigin;
    ForeignKey?: ErdForeignKey;
    Hidden?: boolean;
    Data?: Record<string, unknown>;
}

/** Container visual style: framed group box or swimlane band. */
export type DiagramGroupKind = 'group' | 'swimlane';

/** Swimlane, schema zone, or dynamic live-bound group container framing member nodes. */
export interface DiagramGroup extends Partial<DiagramPlacement> {
    ID: string;
    Kind: DiagramGroupKind;
    Label: string;
    Subtitle?: string;
    Position: DiagramPoint;
    Size: DiagramSize;
    AccentColor?: string;
    ParentGroupID?: string | null;
    PageID?: string;
    LayerID?: string;
    ZIndex?: number;
    Collapsed?: boolean;
    Locked?: boolean;
    Padding?: number;
    HeaderHeight?: number;
    Orientation?: 'horizontal' | 'vertical';
    SchemaName?: string;
    AutoSize?: boolean;
    Binding?: DynamicDataGroupBinding;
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
    AnnotationIDs?: string[];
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

/** Complete serializable v2 diagram document model. */
export interface DiagramDocument extends DiagramDocumentExtensions {
    SchemaVersion?: number;
    ID: string;
    Title?: string;
    Direction?: DiagramLayoutDirection;
    DefaultRouting?: DiagramEdgeRouting;
    GridSize?: number;
    /** Per-document canvas background grid visibility (defaults to true when omitted). */
    ShowGrid?: boolean;
    Nodes: DiagramNode[];
    Edges: DiagramEdge[];
    Groups: DiagramGroup[];
    Metadata?: Record<string, unknown>;
}

/** Structural validation finding produced by `ValidateDiagramDocument`. */
export interface DiagramValidationIssue {
    Code:
        | 'invalid-property'
        | 'invalid-placement'
        | 'invalid-reference'
        | 'invalid-schema-version'
        | 'future-schema-version'
        | 'duplicate-id'
        | 'dangling-edge-endpoint'
        | 'dangling-group-reference'
        | 'cyclic-group-hierarchy'
        | 'invalid-geometry'
        | 'invalid-binding'
        | 'dangling-anchor'
        | 'invalid-viewport'
        | 'unsafe-property';
    Path?: string;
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
