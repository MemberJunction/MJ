/**
 * Pure L0 contracts for Feature A (Editable Custom ERDs) and Feature B
 * (Live Data-Bound Entity Nodes & Dynamic Hierarchies).
 *
 * Zero DOM globals, zero Angular/React dependencies, zero MJ runtime imports.
 */
import type { DiagramPoint, DiagramSize } from './types.js';

// ---------------------------------------------------------------------------
// Feature A — Editable Custom ERDs
// ---------------------------------------------------------------------------

/** Indicates whether a diagram element position is managed by layout or pinned by a user. */
export type LayoutPin = 'auto' | 'user';

/** Optional one-time initial camera hint stored on a newly converted diagram. */
export interface InitialViewport {
    PageID: string;
    Center: DiagramPoint;
    Zoom: number;
}

/** Authorized column metadata captured for a single ERD entity field. */
export interface ErdFieldDescriptor {
    FieldID: string;
    Name: string;
    Type: string;
    Ordinal: number;
    Nullable: boolean;
    PrimaryKey: boolean;
}

/** Per-field authored presentation overrides keyed by stable FieldID. */
export interface ErdFieldOverride {
    Alias?: string;
    Visible?: boolean;
    Order?: number;
}

/** Durable schema descriptor stored on an editable ERD table node. */
export interface ErdEntityBinding {
    EntityID: string;
    EntityName: string;
    SchemaName: string;
    CapturedAt: string;
    FieldSignatureHash: string;
    FieldSelection: 'all' | 'selected';
    VisibleFieldNames: readonly string[];
    FieldOverrides: Readonly<Record<string, ErdFieldOverride>>;
    Fields: readonly ErdFieldDescriptor[];
}

/** Authorized foreign-key relationship descriptor linking child fields to parent fields. */
export interface ErdForeignKey {
    RelationshipID: string;
    Name?: string;
    ChildEntityID: string;
    ParentEntityID: string;
    Pairs: readonly { ChildFieldID: string; ParentFieldID: string }[];
    Optional: boolean;
    Unique: boolean;
}

/** Live authorized entity metadata shape returned by metadata snapshot resolvers. */
export type ErdLiveEntity = Omit<ErdEntityBinding, 'FieldSelection' | 'VisibleFieldNames' | 'FieldOverrides'>;

/** Authorized metadata snapshot used by pure-L0 schema drift detection and refresh. */
export interface ErdMetadataSnapshot {
    Entities: readonly ErdLiveEntity[];
    ForeignKeys: readonly ErdForeignKey[];
    ComparableEntityIDs: readonly string[];
}

/** Target placement coordinates assigned to a newly added ERD entity card. */
export interface ErdPlacement {
    EntityID: string;
    GroupID: string;
    Position: DiagramPoint;
}

/** Newly created schema zone geometry emitted by incremental ERD placement. */
export interface ErdZonePlacement {
    ID: string;
    SchemaName: string;
    Position: DiagramPoint;
    Size: DiagramSize;
}

/** Pure result of `ComputeIncrementalErdLayout`. */
export type ErdLayoutResult =
    | {
          Kind: 'placed';
          Cards: readonly ErdPlacement[];
          NewZones: readonly ErdZonePlacement[];
          RerouteEdgeIDs: readonly string[];
      }
    | { Kind: 'no-space'; EntityID: string };

/** Discriminated delta record emitted by `DiffErdSchemaDrift`. */
export type ErdDelta<T> =
    | { Kind: 'added'; After: T }
    | { Kind: 'removed'; Before: T }
    | { Kind: 'renamed' | 'changed'; Before: T; After: T };

/** Column drift record scoped to a single ERD entity on a page. */
export interface ErdColumnDrift {
    EntityID: string;
    Delta: ErdDelta<ErdFieldDescriptor>;
}

/** Page-scoped schema drift summary emitted by `DiffErdSchemaDrift`. */
export interface ErdPageDrift {
    PageID: string;
    Columns: readonly ErdColumnDrift[];
    ForeignKeys: readonly ErdDelta<ErdForeignKey>[];
    UnavailableEntityIDs: readonly string[];
}

/** Explicit undoable operation applying authorized schema drift to selected entities. */
export interface ApplyErdSchemaRefresh {
    Kind: 'ApplyErdSchemaRefresh';
    BaseRevision: string;
    PageID: string;
    EntityIDs: readonly string[];
    ExpectedBaselineHash: string;
    ExpectedMetadataHash: string;
}

/** Unresolved manual edge anchor diagnostic recorded when a refreshed field is dropped. */
export interface ErdUnresolvedManualAnchor {
    EdgeID: string;
    End: 'source' | 'target';
    NodeID: string;
    PreviousPortID: string;
    FallbackPortID: string;
    FieldID: string;
}

/** Captured field descriptor passed from an ERD host (EntityAdmin / DatabaseDesigner / Entity Form). */
export interface ErdCaptureFieldInput {
    FieldID: string;
    Name: string;
    Type: string;
    Ordinal: number;
    Nullable: boolean;
    PrimaryKey: boolean;
    Visible?: boolean;
}

/** Captured node descriptor passed from an ERD host. */
export interface ErdCaptureNodeInput {
    EntityID: string;
    EntityName: string;
    SchemaName: string;
    Position?: DiagramPoint;
    Size?: DiagramSize;
    Collapsed?: boolean;
    Fields: readonly ErdCaptureFieldInput[];
    RowCountLabel?: string;
    AccentColor?: string;
}

/** Captured schema zone bounds passed from an ERD host. */
export interface ErdCaptureSchemaZoneInput {
    SchemaName: string;
    Label?: string;
    Position: DiagramPoint;
    Size: DiagramSize;
    AccentColor?: string;
}

/** Complete authorized capture scope handed from an ERD host to build a v2 editable DiagramDocument. */
export interface ErdCaptureScopeInput {
    DocumentID?: string;
    Title: string;
    Description?: string;
    CapturedAt: string;
    SourceOrigin?: string;
    Nodes: readonly ErdCaptureNodeInput[];
    ForeignKeys: readonly ErdForeignKey[];
    SchemaZones?: readonly ErdCaptureSchemaZoneInput[];
    InitialViewport?: InitialViewport;
}

// ---------------------------------------------------------------------------
// Feature B — Live Entity Nodes & Dynamic Hierarchies
// ---------------------------------------------------------------------------

/** Policy-approved literal value allowed in binding filters and saved query parameters. */
export type ParameterValue = string | number | boolean;

/** Viewer-independent authored refresh cadence policy for a live binding. */
export type RefreshMode =
    | { Kind: 'manual' }
    | { Kind: 'on-open' }
    | { Kind: 'interval'; Seconds: number };

/** Typed visual slot mapping for a live entity card. */
export interface CardTemplateSpec {
    TitleField: string;
    SubtitleField?: string;
    AvatarField?: string;
    StatusField?: string;
    KpiFields?: readonly string[];
}

/** Single-record live card binding persisted on a `DiagramNode.Card`. */
export interface LiveEntityRecordBinding {
    Kind: 'LiveEntityRecord';
    EntityName: string;
    RecordID: string;
    TemplateSpec: CardTemplateSpec;
    RefreshMode: RefreshMode;
}

/** Supported typed comparison operators for `RunView` binding extra filters. */
export type BindingFilterOperator = 'eq' | 'ne' | 'lt' | 'gt';

/** Single structured predicate clause validated and compiled through the MJ adapter. */
export interface BindingFilterClause {
    Field: string;
    Operator: BindingFilterOperator;
    Value: ParameterValue;
}

/** Single structured ordering clause for `RunView` binding sources. */
export interface BindingOrderClause {
    Field: string;
    Direction: 'ASC' | 'DESC';
}

/** Authorized data source backing a `DynamicDataGroupBinding`. */
export type BindingSource =
    | {
          Kind: 'RunView';
          EntityName: string;
          ViewID?: string;
          ExtraFilter?: readonly BindingFilterClause[];
          OrderBy?: readonly BindingOrderClause[];
      }
    | {
          Kind: 'Query';
          QueryID: string;
          Parameters?: Readonly<Record<string, ParameterValue>>;
      };

/** Relationship rule deriving edges or clusters between live members. */
export type RelationRule =
    | { Kind: 'SelfForeignKey'; Field: string }
    | {
          Kind: 'CrossEntityForeignKey';
          Field: string;
          ParentEntityName: string;
          ParentTemplate: CardTemplateSpec;
      }
    | { Kind: 'GroupByCluster'; Field: string };

/** Supported deterministic layout algorithms for dynamic live groups. */
export type LayoutMode = 'org-tree' | 'account-map' | 'deal-tree' | 'radial' | 'grid';

/** Dynamic data-bound group descriptor persisted on `DiagramGroup.Binding`. */
export interface DynamicDataGroupBinding {
    Kind: 'DynamicDataGroup';
    Source: BindingSource;
    RelationRule: RelationRule;
    LayoutMode: LayoutMode;
    TemplateSpec: CardTemplateSpec;
    RefreshMode: RefreshMode;
}

/** Union of all live data bindings supported on a v2 `DiagramDocument`. */
export type LiveDiagramBinding = LiveEntityRecordBinding | DynamicDataGroupBinding;

/** Canonical two-layer identity key: `"${EntityName}::${NormalizeUUID(RecordID)}"`. */
export type BindingKey = `${string}::${string}`;

/** Anchor attaching a sticky note, callout, or comment thread to a live bound record. */
export interface BoundRecordAnchor {
    Kind: 'bound-record';
    PageID: string;
    OwnerID: string;
    BindingKey: BindingKey;
}

/**
 * Sparse authored decoration handle stored on a `DiagramNode` so pins, badges,
 * and manual dotted-line edges survive live refreshes without enumerating live members.
 */
export interface BoundRecordHandle {
    PageID: string;
    OwnerID: string;
    BindingKey: BindingKey;
    Badges?: readonly string[];
}

/** Transient typed index of Layer 2 user decorations built from native elements. */
export interface UserDecorationOverlay {
    PageID: string;
    OwnerID: string;
    UserPinnedPositionsByBindingKey: Readonly<Partial<Record<BindingKey, DiagramPoint>>>;
    BadgesByBindingKey: Readonly<Partial<Record<BindingKey, readonly string[]>>>;
    ZoneIDs: readonly string[];
    AnnotationIDs: readonly string[];
    ManualEdgeIDs: readonly string[];
}

/** Viewer-projected cell value for a single template slot (never contains raw denied data). */
export type DisplayCell =
    | { Kind: 'value'; Text: string }
    | { Kind: 'restricted' };

/** Viewer-scoped projected member emitted by the authorized server resolver. */
export interface ProjectedMember {
    Key: BindingKey;
    Cells: Readonly<Record<string, DisplayCell>>;
    ParentKey?: BindingKey;
    ClusterToken?: string;
    Order: number;
    Size: DiagramSize;
}

/** Transient in-memory geometry frame for a dynamic data group. */
export interface LiveFrame {
    Members: readonly ProjectedMember[];
    Positions: ReadonlyMap<BindingKey, DiagramPoint>;
}

/** Deterministic reconciliation output emitted by `ReconcileLiveDataBinding`. */
export interface LiveReconciliation {
    Frame: LiveFrame;
    Reroute: readonly BindingKey[];
    ZoneBounds: ReadonlyMap<string, { Position: DiagramPoint; Size: DiagramSize }>;
    ParkedDecorationIDs: readonly string[];
    DetachedCycleKeys: readonly BindingKey[];
    PinConflicts: readonly { KeyA: BindingKey; KeyB: BindingKey }[];
}

/** Discriminated union of controlled diagram operations for ERD & Live Data features. */
export type ErdLiveDiagramOperation =
    | ApplyErdSchemaRefresh
    | {
          Kind: 'AddErdEntities';
          BaseRevision: string;
          PageID: string;
          LayerID: string;
          Additions: readonly { Binding: ErdEntityBinding; Size: DiagramSize }[];
          ForeignKeys: readonly ErdForeignKey[];
      }
    | {
          Kind: 'UpsertBoundRecordPin';
          PageID: string;
          OwnerID: string;
          BindingKey: BindingKey;
          Position: DiagramPoint;
      }
    | {
          Kind: 'ClearBoundRecordPin';
          PageID: string;
          OwnerID: string;
          BindingKey: BindingKey;
      }
    | {
          Kind: 'UpsertBoundRecordBadges';
          PageID: string;
          OwnerID: string;
          BindingKey: BindingKey;
          Badges: readonly string[];
      }
    | {
          Kind: 'InsertLiveEntityRecord';
          PageID: string;
          LayerID: string;
          NodeID: string;
          Position: DiagramPoint;
          Size?: DiagramSize;
          Label: string;
          Subtitle?: string;
          Binding: LiveEntityRecordBinding;
      }
    | {
          Kind: 'InsertDynamicDataGroup';
          PageID: string;
          LayerID: string;
          GroupID: string;
          Position: DiagramPoint;
          Size: DiagramSize;
          Label: string;
          Subtitle?: string;
          Binding: DynamicDataGroupBinding;
      };
