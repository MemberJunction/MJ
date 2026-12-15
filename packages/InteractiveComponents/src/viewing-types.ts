import { CompositeFilterDescriptor, EntityFieldInfo, EntityInfo, FilterDescriptor, FilterLogic, FilterOperator, PlatformSQL, RunViewResult } from '@memberjunction/core';

/**
 * Strongly typed record representation matching `@memberjunction/core` `RunView` simple rows.
 */
export type SimpleViewingFieldValue = FilterDescriptor['value'];

/**
 * Plain record object indexed by entity field name.
 */
export type SimpleViewingRecord = Record<string, SimpleViewingFieldValue>;

/**
 * Sort direction for saved views and viewer projections.
 */
export type SimpleViewingSortDirection = 'asc' | 'desc' | null;

/**
 * Single sort field directive.
 */
export interface SimpleViewingSortState {
    field: string; // case-violation-ok-legacy-back-compat: wire-compatible with @memberjunction/viewing-core SortState
    direction: SimpleViewingSortDirection; // case-violation-ok-legacy-back-compat: wire-compatible with @memberjunction/viewing-core SortState
}

/**
 * Extended filter AST node supported by MemberJunction User Views and FilterPillBar.
 */
// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
export type SimpleViewingRelatedTarget =
    | { kind: 'reverse'; relatedEntity: string; joinField: string }
    | { kind: 'forward'; relatedEntity: string; field: string }
    | { kind: 'polymorphic'; relatedEntity: string; recordIdField: string; entityIdField?: string };

// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
export interface SimpleViewingRelatedFilterNode {
    related: SimpleViewingRelatedTarget;
    quantifier: 'any' | 'none';
    where?: SimpleCompositeFilterDescriptor | SimpleViewingFilterAstNode | null;
}

// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
export interface SimpleViewingListFilterNode {
    list: { listId: string };
    quantifier: 'any' | 'none';
}

export type SimpleViewingFilterAstNode =
    | FilterDescriptor
    | SimpleCompositeFilterDescriptor
    | SimpleViewingRelatedFilterNode
    | SimpleViewingListFilterNode;

export interface SimpleCompositeFilterDescriptor {
    logic: FilterLogic; // case-violation-ok-legacy-back-compat: wire-compatible with @memberjunction/core CompositeFilterDescriptor
    filters: SimpleViewingFilterAstNode[]; // case-violation-ok-legacy-back-compat: wire-compatible with @memberjunction/core CompositeFilterDescriptor
}

export type SimpleFilterPillKind = 'field' | 'group' | 'related' | 'list';

/**
 * Rendered filter pill view-model returned by `utilities.views.BuildFilterPills`.
 */
export interface SimpleFilterPill {
    Id: string;
    Kind: SimpleFilterPillKind;
    Label: string;
    Field?: string;
    Operator?: FilterOperator;
    Value?: SimpleViewingFieldValue;
    Logic?: FilterLogic;
    Quantifier?: 'any' | 'none';
    ListId?: string;
    RelatedEntity?: string;
    Path: number[];
    Removable: boolean;
}

export interface SimpleFilterPillOptions {
    EntityInfo?: EntityInfo | null;
    AllowedFields?: ReadonlySet<string> | readonly string[];
    DeniedFields?: ReadonlySet<string> | readonly string[];
    ResolveListName?: (listId: string) => string | undefined;
}

// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
export interface SimpleViewSelector {
    viewId?: string;
    viewName?: string;
    entityName?: string;
}

// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
export interface SimpleViewColumnInfo {
    ID?: string;
    Name: string;
    DisplayName?: string;
    hidden?: boolean;
    width?: number | null;
    orderIndex?: number | null;
    pinned?: 'left' | 'right' | null;
}

/**
 * JSON-safe metadata snapshot for a persisted `MJ: User Views` record.
 */
export interface SimpleUserViewInfo {
    ID: string;
    Name: string;
    Description?: string | null;
    EntityID: string;
    Entity: string;
    CategoryID?: string | null;
    IsShared: boolean;
    IsDefault: boolean;
    UserID: string;
    UserCanView: boolean;
    UserCanEdit: boolean;
    UserCanDelete: boolean;
    FilterState?: SimpleCompositeFilterDescriptor | CompositeFilterDescriptor | null;
    WhereClause?: string | null;
    OrderByClause?: string | null;
    GridState?: {
        columnSettings?: SimpleViewColumnInfo[];
        sortSettings?: Array<{ field: string; dir: 'asc' | 'desc' }>;
    } | null;
    DisplayState?: {
        defaultMode?: string;
        enabledModes?: Readonly<Record<string, boolean>>;
    } | null;
    SortState?: Array<{ field: string; direction: 'asc' | 'desc' }> | null;
    AlternateBaseView?: string | null;
}

// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
export interface SimpleExecuteViewParams {
    viewId?: string;
    viewName?: string;
    entityName?: string;
    extraFilter?: string | PlatformSQL | null;
    draftFilter?: SimpleCompositeFilterDescriptor | CompositeFilterDescriptor | null;
    orderBy?: string | PlatformSQL | null;
    fields?: string[];
    userSearchString?: string | null;
    maxRows?: number;
    startRow?: number;
    cacheLocal?: boolean;
    ignoreMaxRows?: boolean;
    alternateBaseView?: string | null;
}

export interface SimpleExecuteViewResult {
    View: SimpleUserViewInfo | null;
    RunViewResult: RunViewResult<SimpleViewingRecord>;
    TotalRowCount: number;
    EffectiveFilter?: SimpleCompositeFilterDescriptor | CompositeFilterDescriptor | null;
}

export interface SimpleKanbanConfig {
    GroupByField: string;
    ColumnOrder?: readonly string[];
    IncludeUnassignedColumn?: boolean;
    UnassignedLabel?: string;
    WipLimits?: Readonly<Record<string, number>>;
    SortByField?: string;
    SortDirection?: 'asc' | 'desc';
}

export interface SimpleKanbanColumn {
    Key: string;
    Label: string;
    Records: SimpleViewingRecord[];
    Count: number;
    WipLimit?: number;
    IsOverWipLimit: boolean;
    IsUnassigned: boolean;
}

export interface SimpleKanbanBoardProjection {
    GroupByField: string;
    Columns: SimpleKanbanColumn[];
    TotalRecords: number;
    RestrictedByFls: boolean;
}

export interface SimplePivotValueConfig {
    Field: string;
    Op: 'sum' | 'avg' | 'count' | 'count_distinct' | 'min' | 'max';
    Label?: string;
}

export interface SimplePivotConfig {
    RowFields: readonly string[];
    ColumnFields: readonly string[];
    Values: readonly SimplePivotValueConfig[];
    BlankLabel?: string;
}

export interface SimplePivotRow {
    Key: string;
    RowLabels: string[];
    Cells: Record<string, Record<string, number | null>>;
    RowTotals: Record<string, number | null>;
}

export interface SimplePivotTableProjection {
    RowFields: string[];
    ColumnFields: string[];
    MetricLabels: string[];
    ColumnKeys: string[];
    ColumnHeaders: string[][];
    Rows: SimplePivotRow[];
    ColumnTotals: Record<string, Record<string, number | null>>;
    GrandTotals: Record<string, number | null>;
    TotalInputRecords: number;
    OmittedFlsFields: string[];
}

export type SimpleCardFieldType = 'number' | 'boolean' | 'text' | 'date';

export interface SimpleCardDisplayField {
    name: string; // case-violation-ok-legacy-back-compat: matches @memberjunction/viewing-core CardDisplayField
    type: SimpleCardFieldType; // case-violation-ok-legacy-back-compat: matches @memberjunction/viewing-core CardDisplayField
    label: string; // case-violation-ok-legacy-back-compat: matches @memberjunction/viewing-core CardDisplayField
}

export interface SimpleCardTemplate {
    titleFields: string[]; // case-violation-ok-legacy-back-compat: matches @memberjunction/viewing-core CardTemplate
    subtitleField: string | null; // case-violation-ok-legacy-back-compat: matches @memberjunction/viewing-core CardTemplate
    descriptionField: string | null; // case-violation-ok-legacy-back-compat: matches @memberjunction/viewing-core CardTemplate
    displayFields: SimpleCardDisplayField[]; // case-violation-ok-legacy-back-compat: matches @memberjunction/viewing-core CardTemplate
    thumbnailFields: string[]; // case-violation-ok-legacy-back-compat: matches @memberjunction/viewing-core CardTemplate
    badgeField: string | null; // case-violation-ok-legacy-back-compat: matches @memberjunction/viewing-core CardTemplate
}

export interface SimpleViewingFieldDescriptor {
    Name: string;
    DisplayName?: string;
    Type?: string;
    TSType?: string;
}

export interface SimpleViewingEntityFieldSummary {
    Name: string;
    DisplayName: string;
    TSType: string;
    Sequence: number;
}

/**
 * Host viewing utilities backed by `@memberjunction/viewing-core` and FLS-enforced User Views.
 */
export interface SimpleViewingUtilities {
    GetView: (selector: SimpleViewSelector | string) => Promise<SimpleUserViewInfo | null>;
    ListViewsForEntity: (entityName: string) => Promise<SimpleUserViewInfo[]>;
    ExecuteView: (params: SimpleExecuteViewParams) => Promise<SimpleExecuteViewResult>;
    BuildFilterPills: (
        filter: SimpleCompositeFilterDescriptor | CompositeFilterDescriptor | null | undefined,
        options?: SimpleFilterPillOptions
    ) => SimpleFilterPill[];
    RemoveFilterPill: (
        filter: SimpleCompositeFilterDescriptor | CompositeFilterDescriptor | null | undefined,
        path: readonly number[]
    ) => SimpleCompositeFilterDescriptor;
    GroupForKanban: (
        records: readonly SimpleViewingRecord[],
        config: SimpleKanbanConfig,
        entityInfo?: EntityInfo | null
    ) => SimpleKanbanBoardProjection;
    ResolveKanbanFields: (entityInfo: EntityInfo | null | undefined) => SimpleViewingEntityFieldSummary[];
    AggregateForPivot: (
        records: readonly SimpleViewingRecord[],
        config: SimplePivotConfig,
        entityInfo?: EntityInfo | null
    ) => SimplePivotTableProjection;
    GenerateCardTemplate: (entityInfo: EntityInfo | null | undefined) => SimpleCardTemplate | null;
    FormatFieldValue: (
        value: SimpleViewingFieldValue,
        field: EntityFieldInfo | SimpleViewingFieldDescriptor | null | undefined,
        options?: { friendlyDates?: boolean }
    ) => string;
}
