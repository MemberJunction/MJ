/**
 * Data Explorer read service — entities, records, queries, dashboards.
 * Uses the MJ object model: Metadata (entity metadata), QueryEngine (saved
 * query metadata), RunView (records), RunQuery (saved queries), all via the
 * active provider.
 */

import { Metadata, RunView, RunQuery, CompositeKey, FormatDateOnly, IsDateOnlySQLType, type UserInfo, type EntityInfo, type EntityFieldInfo } from '@memberjunction/core';
import { QueryEngine, type MJDashboardEntity } from '@memberjunction/core-entities';
import { LoadCardGridUserOverrides } from '@memberjunction/dashboards-core';
import { EscapeSQLString } from '@memberjunction/global';
import type { JsonObject, WidgetSurface } from '@memberjunction/interactive-component-types';
import type { ComponentSpec } from '@memberjunction/react-runtime';
import {
    FieldFormatterCore,
    ViewerQueryPlanner,
    type ViewerPaginationMode,
    type ViewingFieldValue,
} from '@memberjunction/viewing-core';
import {
    BuildDashboardConfig,
    KindFromPartType,
    ParseDashboardConfig,
    type DashboardPanelSpec,
    type MobileDashboardLayoutMode,
    type MobileDashboardPartKind,
} from '@/dashboards/dashboard-config';
import { IsDesktopOnlyDashboardPart } from '@/dashboards/part-state';
import { ParseInteractiveSpec } from '@/data/services/interactive-components';

/** Default page size for paginated Data Explorer entity record loading via ViewerQueryPlanner. */
export const DEFAULT_EXPLORER_PAGE_SIZE = 50; // Paginated mobile card batch size replacing flat 100-row cap

// ---------------------------------------------------------------------------
// Entities
// ---------------------------------------------------------------------------

/** A browsable entity row (from MJ's `Metadata.Entities`) shown in the explorer's entity list. */
export type EntityListItem = {
    name: string;  // case-violation-ok-legacy-back-compat: the old name is also read off a value typed `any`, where a rename would compile and silently return undefined
    displayName: string;  // case-violation-ok-legacy-back-compat: the old name is also read off a value typed `any`, where a rename would compile and silently return undefined
    schemaName: string;  // case-violation-ok-legacy-back-compat: renaming it broke a use the checker could not see from the declaration — the compile proved it
    description: string | null;  // case-violation-ok-legacy-back-compat: the old name is also read off a value typed `any`, where a rename would compile and silently return undefined
};

/**
 * Entities the user can browse. We surface entities that are not system/
 * internal and that the current user can read. Sorted by display name.
 */
export function LoadEntities(): EntityListItem[] {
    const md = new Metadata();  // global-provider-ok: single-provider mobile client (one MJAPI connection via useMJ()); no per-provider threading
    return md.Entities
        .filter((e) => e.AllowUserSearchAPI !== false && !e.Name.startsWith('__'))
        .map((e) => ({
            name: e.Name,
            displayName: e.DisplayName || e.Name,
            schemaName: e.SchemaName,
            description: e.Description ?? null,
        }))
        .sort((a, b) => a.displayName.localeCompare(b.displayName));
}

/** Total number of entities known to the metadata (all, unfiltered). */
export function EntityCount(): number {
    return new Metadata().Entities.length;  // global-provider-ok: single-provider mobile client (one MJAPI connection via useMJ()); no per-provider threading
}

/**
 * The "primary display" field for an entity — used as the card title.
 * Falls back to the first string field, then to the PK.
 */
function primaryDisplayField(entity: EntityInfo): EntityFieldInfo | undefined {
    return (
        entity.Fields.find((f) => f.Name === entity.NameField?.Name) ??
        entity.Fields.find((f) => f.Name.toLowerCase() === 'name') ??
        entity.Fields.find((f) => f.Type === 'nvarchar' && !f.IsPrimaryKey) ??
        entity.FirstPrimaryKey // first-pk-ok: card-title display fallback only; record identity is built from the full key (see LoadEntityRecords)
    );
}

/**
 * Formats a cell value via `@memberjunction/viewing-core`'s {@link FieldFormatterCore.FormatDisplayValue},
 * preserving UTC calendar-day formatting for SQL `date` strings and rich number/currency/boolean
 * formatting for cards and record details.
 */
function displayCellValue(v: unknown, field: EntityFieldInfo): string {
    if (IsDateOnlySQLType(field.Type) && typeof v === 'string') {
        return FormatDateOnly(v);
    }
    return FieldFormatterCore.FormatDisplayValue(
        v as ViewingFieldValue,
        field,
        { EmptyPlaceholder: '—', MaxTextLength: 0 },
    );
}

/** One entity record projected to a card: id, title, subtitle, and the raw field bag. */
export type EntityRecordRow = {
    /** Composite PK serialized (entity record id). */
    id: string;  // case-violation-ok-legacy-back-compat: the old name is also read off a value typed `any`, where a rename would compile and silently return undefined
    title: string;  // case-violation-ok-legacy-back-compat: the old name is also read off a value typed `any`, where a rename would compile and silently return undefined
    /** A couple of secondary fields for the card subtitle. */
    subtitle: string;  // case-violation-ok-legacy-back-compat: renaming it broke a use the checker could not see from the declaration — the compile proved it
    raw: Record<string, unknown>;  // case-violation-ok-legacy-back-compat: renaming it broke a use the checker could not see from the declaration — the compile proved it
};

/** Pagination and filtering options for {@link LoadEntityRecords}. */
export interface EntityRecordsPageOptions {
    /** Number of rows per page (defaults to {@link DEFAULT_EXPLORER_PAGE_SIZE}). */
    readonly PageSize?: number;
    /** Zero-based offset for paginated loading (defaults to `0`). */
    readonly StartRow?: number;
    /** Optional keyset seek cursor when eligible under `ViewerQueryPlanner`. */
    readonly AfterKey?: CompositeKey | null;
    /** Optional server-side search query (`UserSearchString`). */
    readonly UserSearchString?: string | null;
    /** Memoized count fingerprint from a prior page load. */
    readonly PreviousCountFingerprint?: string | null;
    /** Cached total row count matching `PreviousCountFingerprint`. */
    readonly PreviousTotalRowCount?: number | null;
    /** Optional acting user (server-side scoping / FLS omission). */
    readonly ContextUser?: UserInfo;
}

/** Result of {@link LoadEntityRecords}: entity metadata, formatted rows, and pagination state. */
export type EntityRecordsLoad = {
    entity: EntityInfo;  // case-violation-ok-legacy-back-compat: the old name is also read off a value typed `any`, where a rename would compile and silently return undefined
    Rows: EntityRecordRow[];
    TotalShown: number;
    TotalRowCount: number | null;
    HasMore: boolean;
    NextStartRow: number;
    CountFingerprint: string;
    PaginationMode: ViewerPaginationMode;
};

function isPageOptions(value: UserInfo | EntityRecordsPageOptions | undefined): value is EntityRecordsPageOptions {
    if (!value || typeof value !== 'object') return false;
    return (
        'PageSize' in value ||
        'StartRow' in value ||
        'AfterKey' in value ||
        'UserSearchString' in value ||
        'PreviousCountFingerprint' in value ||
        'PreviousTotalRowCount' in value ||
        'ContextUser' in value
    );
}

/**
 * Load a page of records for an entity via `@memberjunction/viewing-core`'s
 * {@link ViewerQueryPlanner} and format display values with {@link FieldFormatterCore}.
 */
export async function LoadEntityRecords(
    entityName: string,
    optionsOrUser?: UserInfo | EntityRecordsPageOptions,
    legacyMaxRows?: number,
): Promise<EntityRecordsLoad | null> {
    const md = new Metadata();  // global-provider-ok: single-provider mobile client (one MJAPI connection via useMJ()); no per-provider threading
    const entity = md.EntityByName(entityName);
    if (!entity) return null;

    const opts: EntityRecordsPageOptions = isPageOptions(optionsOrUser)
        ? optionsOrUser
        : { ContextUser: optionsOrUser, PageSize: legacyMaxRows };

    const currentUser = opts.ContextUser ?? md.CurrentUser;
    const pageSize = opts.PageSize ?? DEFAULT_EXPLORER_PAGE_SIZE;
    const startRow = opts.StartRow ?? 0;

    const titleField = primaryDisplayField(entity);

    // Pick up to 3 secondary display fields (default-in-view, non-PK, simple types)
    const secondary = entity.Fields
        .filter((f) => f.DefaultInView && !f.IsPrimaryKey && f.Name !== titleField?.Name)
        .slice(0, 3);

    // Every primary-key column must be selected so the record id round-trips for composite keys too.
    const hostFields = Array.from(new Set([
        ...entity.PrimaryKeys.map((pk) => pk.Name),
        titleField?.Name,
        ...secondary.map((f) => f.Name),
    ].filter((x): x is string => !!x)));

    const flsUser = typeof entity.GetEffectiveDeniedReadFields === 'function' ? currentUser : undefined;
    const plan = ViewerQueryPlanner.Plan({
        EntityInfo: entity,
        User: flsUser,
        HostColumnFields: hostFields,
        OrderBy: titleField ? `${titleField.Name} ASC` : undefined,
        MaxRows: pageSize,
        StartRow: startRow,
        AfterKey: opts.AfterKey ?? null,
        UserSearchString: opts.UserSearchString ?? null,
        PreviousCountFingerprint: opts.PreviousCountFingerprint ?? null,
        PreviousTotalRowCount: opts.PreviousTotalRowCount ?? null,
    });

    const rv = new RunView();
    let dataResult: { Success: boolean; Results?: Record<string, unknown>[]; ErrorMessage?: string; TotalRowCount?: number };
    let totalRowCount: number | null = plan.ReusedCachedCount ? (opts.PreviousTotalRowCount ?? null) : null;

    if (plan.CountParams && typeof rv.RunViews === 'function') {
        const [rowsRes, countRes] = await rv.RunViews([plan.DataParams, plan.CountParams], currentUser);
        dataResult = rowsRes as typeof dataResult;
        if (countRes?.Success && typeof countRes.TotalRowCount === 'number') {
            totalRowCount = countRes.TotalRowCount;
        }
    } else {
        dataResult = await rv.RunView<Record<string, unknown>>(plan.DataParams, currentUser);
        if (typeof dataResult.TotalRowCount === 'number' && dataResult.TotalRowCount > 0) {
            totalRowCount = dataResult.TotalRowCount;
        }
    }

    if (!dataResult.Success) {
        throw new Error(dataResult.ErrorMessage ?? `Failed to load ${entityName}`);
    }

    const rows: EntityRecordRow[] = (dataResult.Results ?? []).map((r) => {
        // Compact record id — the bare value for a single-column key, `F1|v1||F2|v2` for a composite
        // key — which LoadRecordDetail reads back with CompositeKey.FromURLSegment.
        const idVal = entity.PrimaryKeys.length > 0 ? CompositeKey.FromEntityRecord(entity, r).ToCompactURLSegment() : '';
        const title = titleField ? displayCellValue(r[titleField.Name] ?? '(no name)', titleField) : idVal;
        const subtitle = secondary
            .map((f) => ({ f, v: r[f.Name] }))
            .filter(({ v }) => v !== null && v !== undefined && v !== '')
            .map(({ f, v }) => displayCellValue(v, f))
            .join(' · ');
        return { id: idVal, title, subtitle, raw: r };
    });

    const nextStartRow = startRow + rows.length;
    const hasMore = totalRowCount !== null ? nextStartRow < totalRowCount : rows.length >= pageSize;

    return {
        entity,
        Rows: rows,
        TotalShown: rows.length,
        TotalRowCount: totalRowCount,
        HasMore: hasMore,
        NextStartRow: nextStartRow,
        CountFingerprint: plan.CountFingerprint,
        PaginationMode: plan.PaginationMode,
    };
}

/** A single displayable field of a record: its key, label, and stringified value. */
export type RecordFieldRow = { key: string; label: string; value: string };  // case-violation-ok-legacy-back-compat: the old name is also read off a value typed `any`, where a rename would compile and silently return undefined

/** Result of {@link LoadRecordDetail}: the entity metadata, a title, and the projected field rows. */
export type RecordDetailLoad = {
    entity: EntityInfo;  // case-violation-ok-legacy-back-compat: the old name is also read off a value typed `any`, where a rename would compile and silently return undefined
    title: string;  // case-violation-ok-legacy-back-compat: the old name is also read off a value typed `any`, where a rename would compile and silently return undefined
    fields: RecordFieldRow[];  // case-violation-ok-legacy-back-compat: the old name is also read off a value typed `any`, where a rename would compile and silently return undefined
};

/**
 * Load a single record's fields (read-only). Uses GetEntityObject + Load so
 * we get the full strongly-typed entity, then projects displayable fields.
 */
export async function LoadRecordDetail(
    entityName: string,
    recordId: string,
    contextUser?: UserInfo,
): Promise<RecordDetailLoad | null> {
    const md = new Metadata();  // global-provider-ok: single-provider mobile client (one MJAPI connection via useMJ()); no per-provider threading
    const entityInfo = md.EntityByName(entityName);
    if (!entityInfo) return null;

    const obj = await md.GetEntityObject(entityName, contextUser);
    // The entity is arbitrary — its key column can have any name — so resolve the key against
    // its metadata rather than assuming `ID` via FromID.
    const loaded = await obj.InnerLoad(CompositeKey.FromURLSegment(entityInfo, recordId));
    if (!loaded) return null;

    const titleField = primaryDisplayField(entityInfo);
    const title = titleField ? String(obj.Get(titleField.Name) ?? recordId) : recordId;

    const fields: RecordFieldRow[] = entityInfo.Fields
        .filter((f) => f.DefaultInView || f.IsNameField)
        .slice(0, 30)
        .map((f) => {
            const v = obj.Get(f.Name);
            return {
                key: f.Name,
                label: f.DisplayName || f.Name,
                value: v === null || v === undefined ? '—' : displayCellValue(v, f),
            };
        });

    return { entity: entityInfo, title, fields };
}

// ---------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------

/** A saved query (from MJ's `QueryEngine`) shown in the explorer's query list. */
export type QueryListItem = {
    id: string;  // case-violation-ok-legacy-back-compat: the old name is also read off a value typed `any`, where a rename would compile and silently return undefined
    name: string;  // case-violation-ok-legacy-back-compat: the old name is also read off a value typed `any`, where a rename would compile and silently return undefined
    description: string | null;  // case-violation-ok-legacy-back-compat: the old name is also read off a value typed `any`, where a rename would compile and silently return undefined
    category: string | null;  // case-violation-ok-legacy-back-compat: renaming it broke a use the checker could not see from the declaration — the compile proved it
    /**
     * Whether the query needs a parameter with no default before it can run.
     *
     * A dashboard panel supplies no parameters, so one of these renders as
     * `Parameter validation failed: Required parameter 'X' is missing` — an error where a panel
     * should be. The composer needs to know BEFORE offering it, not after saving.
     */
    requiresParameters: boolean;  // case-violation-ok-legacy-back-compat: renaming it broke a use the checker could not see from the declaration — the compile proved it
};

/**
 * List the approved saved queries, sorted by name. Reads `QueryEngine` (already
 * cached) — no round trip. The engine loads during client startup, which
 * finishes before the MJ provider reports `ready`; callers gate on that.
 *
 * @returns The approved queries as {@link QueryListItem}s.
 */
export function LoadQueries(): QueryListItem[] {
    return QueryEngine.Instance.ApprovedQueries
        .map((q) => ({
            id: q.ID,
            name: q.Name ?? '(unnamed query)',
            description: q.Description ?? null,
            category: q.CategoryEntity?.Name ?? null,
            // A parameter with a default is fine — the query runs without being asked.
            requiresParameters: q.QueryParameters.some((p) => p.IsRequired && !p.DefaultValue),
        }))
        .sort((a, b) => a.name.localeCompare(b.name));
}

/** Count of approved saved queries in the `QueryEngine` cache. */
export function QueryCount(): number {
    return QueryEngine.Instance.ApprovedQueries.length;
}

/** Result of running a saved query: column names, row objects, count, and success/error. */
export type QueryRunResult = {
    Columns: string[];
    Rows: Record<string, unknown>[];
    RowCount: number;
    success: boolean;  // case-violation-ok-legacy-back-compat: the old name is also read off a value typed `any`, where a rename would compile and silently return undefined
    errorMessage?: string;  // case-violation-ok-legacy-back-compat: optional, and the old name is also read off a value the checker cannot type; renaming it stays assignable and silently yields undefined
};

/**
 * Execute a saved query by id via MJ's `RunQuery`, deriving the column list from
 * the first result row. Does not throw on query failure — inspect `success` /
 * `errorMessage` on the returned object.
 *
 * @param queryId     The `Queries` record id to run.
 * @param parameters  Optional named query parameters.
 * @param contextUser Optional acting user (server-side scoping).
 * @param maxRows     Row cap (default 200).
 * @returns A {@link QueryRunResult} with columns, rows, count, and status.
 */
export async function runQuery(  // case-violation-ok-legacy-back-compat: the PascalCase name is already taken in this scope
    queryId: string,
    parameters?: Record<string, unknown>,
    contextUser?: UserInfo,
    maxRows = 200,
): Promise<QueryRunResult> {
    const runner = new RunQuery();
    const result = await runner.RunQuery(
        { QueryID: queryId, Parameters: parameters, MaxRows: maxRows },
        contextUser,
    );
    const rows = (result.Results ?? []) as Record<string, unknown>[];
    const columns = rows.length > 0 ? Object.keys(rows[0]) : [];
    return {
        Columns: columns,
        Rows: rows,
        RowCount: result.RowCount ?? rows.length,
        success: result.Success,
        errorMessage: result.Success ? undefined : (result.ErrorMessage ?? 'Query failed.'),
    };
}

// ---------------------------------------------------------------------------
// Dashboards
// ---------------------------------------------------------------------------

/** A dashboard row shown in the explorer's dashboard list. */
export type DashboardListItem = {
    id: string;  // case-violation-ok-legacy-back-compat: the old name is also read off a value typed `any`, where a rename would compile and silently return undefined
    name: string;  // case-violation-ok-legacy-back-compat: the old name is also read off a value typed `any`, where a rename would compile and silently return undefined
    description: string | null;  // case-violation-ok-legacy-back-compat: the old name is also read off a value typed `any`, where a rename would compile and silently return undefined
};

/**
 * Load the dashboards the user can see, sorted by name. `RunView`s the
 * `Dashboards` entity (`simple` result, narrowed fields). Returns `[]` on failure
 * rather than throwing.
 *
 * @param contextUser Optional acting user (server-side scoping).
 * @returns The dashboards as {@link DashboardListItem}s.
 */
export async function LoadDashboards(contextUser?: UserInfo): Promise<DashboardListItem[]> {
    const rv = new RunView();
    const result = await rv.RunView<{ ID: string; Name: string; Description: string | null }>(
        {
            EntityName: 'MJ: Dashboards',
            // `Config` only. The other two types are not dashboards this app can open: a `Code`
            // dashboard's panels ARE an Angular component and a `Dynamic Code` dashboard's are
            // generated at runtime for a browser — neither has anything a native surface could
            // render, which is why every one of them used to arrive here and then apologise.
            //
            // Listing a row that can only disappoint is worse than not listing it: the list stops
            // being a menu of things you can do and becomes a menu of things you mostly cannot.
            // A `Config` dashboard is data — panels of queries and artifacts — and renders here
            // properly, which makes this list exactly the dashboards mobile supports.
            ExtraFilter: `Type = 'Config'`,
            Fields: ['ID', 'Name', 'Description'],
            OrderBy: 'Name',
            MaxRows: 200,
            ResultType: 'simple',
        },
        contextUser,
    );
    if (!result.Success) return [];
    return (result.Results ?? []).map((d) => ({ id: d.ID, name: d.Name, description: d.Description }));
}

/** An artifact that can be placed on a dashboard. */
export type DashboardArtifactOption = {
    id: string;  // case-violation-ok-legacy-back-compat: the old name is also read off a value typed `any`, where a rename would compile and silently return undefined
    name: string;  // case-violation-ok-legacy-back-compat: the old name is also read off a value typed `any`, where a rename would compile and silently return undefined
    typeName: string;  // case-violation-ok-legacy-back-compat: renaming it broke a use the checker could not see from the declaration — the compile proved it
    /** The conversation it came from, so a user can tell two similarly-named artifacts apart. */
    conversation: string | null;  // case-violation-ok-legacy-back-compat: renaming it broke a use the checker could not see from the declaration — the compile proved it
};

/**
 * Lists the artifacts a user can put on a dashboard, newest first.
 *
 * Restricted to the types that render as a PANEL rather than a document: an interactive component,
 * a data/query result, a chart. A 40-page markdown report is an artifact too, and putting it in a
 * dashboard tile helps nobody.
 *
 * @param contextUser Optional acting user (server-side scoping).
 */
export async function LoadDashboardArtifactOptions(contextUser?: UserInfo): Promise<DashboardArtifactOption[]> {
    const rv = new RunView();
    const result = await rv.RunView<{
        ID: string; Name: string; ArtifactType: string | null; Conversation: string | null;
    }>(
        {
            EntityName: 'MJ: Conversation Artifacts',
            Fields: ['ID', 'Name', 'ArtifactType', 'Conversation'],
            OrderBy: '__mj_CreatedAt DESC',
            MaxRows: 100,
            ResultType: 'simple',
        },
        contextUser,
    );
    if (!result.Success) return [];
    const panelTypes = new Set(['component', 'data', 'data snapshot', 'json', 'image', 'svg image']);
    return (result.Results ?? [])
        .filter((a) => panelTypes.has((a.ArtifactType ?? '').trim().toLowerCase()))
        .map((a) => ({
            id: a.ID,
            name: a.Name,
            typeName: a.ArtifactType ?? 'Artifact',
            conversation: a.Conversation ?? null,
        }));
}

/**
 * Creates a `Config` dashboard from a set of saved queries.
 *
 * The layout it writes is the Golden Layout tree MJ Explorer reads, so a dashboard composed on a
 * phone opens on the desktop and can be rearranged there — see `dashboard-config.ts` for why a
 * simpler mobile-only shape was rejected.
 *
 * `Type` is `Config` rather than `Code`: every dashboard currently in MJ is a `Code` dashboard
 * whose panels are an Angular component, which is precisely why none of them render anywhere but
 * Explorer. A `Config` dashboard is data, and data renders wherever there is a renderer.
 *
 * @param name The dashboard's name.
 * @param description Optional description.
 * @param panels The panels, in the order the user arranged them.
 * @param contextUser Optional acting user.
 * @returns The new dashboard's id, or null with a reason when the save failed.
 */
export async function CreateConfigDashboard(
    name: string,
    description: string | null,
    panels: readonly DashboardPanelSpec[],
    contextUser?: UserInfo,
): Promise<{ ID: string } | { Error: string }> {
    const md = new Metadata();  // global-provider-ok: single-provider mobile client (one MJAPI connection via useMJ()); no per-provider threading
    const currentUser = contextUser ?? md.CurrentUser;
    if (!currentUser) return { Error: 'Not signed in.' };

    const dashboard = await md.GetEntityObject<MJDashboardEntity>('MJ: Dashboards', currentUser);
    dashboard.NewRecord();
    dashboard.Name = name;
    dashboard.Description = description;
    dashboard.UserID = currentUser.ID;
    dashboard.Type = 'Config';
    // `Global` rather than `App`: a dashboard composed from Data Explorer is not scoped to an
    // application, and an `App` scope with no ApplicationID is not a valid row.
    dashboard.Scope = 'Global';
    dashboard.UIConfigDetails = BuildDashboardConfig(panels);

    if (!(await dashboard.Save())) {
        return { Error: dashboard.LatestResult?.Message ?? 'The dashboard could not be saved.' };
    }
    return { ID: dashboard.ID };
}

/** Renderable dashboard part kinds (mirrors MJ's Dashboard Part Types). */
export type DashboardPartKind = MobileDashboardPartKind;

/** A single parsed dashboard panel. */
export type DashboardPart = {
    /** Panel id from the layout. */
    id: string;  // case-violation-ok-legacy-back-compat: the old name is also read off a value typed `any`, where a rename would compile and silently return undefined
    /** Panel display title. */
    title: string;  // case-violation-ok-legacy-back-compat: the old name is also read off a value typed `any`, where a rename would compile and silently return undefined
    /** Normalized renderer kind. */
    kind: DashboardPartKind;  // case-violation-ok-legacy-back-compat: the old name is also read off a value typed `any`, where a rename would compile and silently return undefined
    /** Resolved Dashboard Part Type name. */
    typeName: string;  // case-violation-ok-legacy-back-compat: renaming it broke a use the checker could not see from the declaration — the compile proved it
    /** Raw, type-specific panel config (viewId/queryId/artifactId/componentName/url/…). */
    config: Record<string, unknown>;  // case-violation-ok-legacy-back-compat: the old name is also read off a value typed `any`, where a rename would compile and silently return undefined
    /** Stable placement identifier for Card Grid layouts and `WidgetHostProps`. */
    PlacementId?: string;
    /** Optional Card Grid column span. */
    ColSpan?: number;
    /** Optional Card Grid row span. */
    RowSpan?: number;
    /** Optional target widget surface. */
    Surface?: WidgetSurface;
};

/** A dashboard resolved into its renderable parts. */
export type DashboardLoad = {
    id: string;  // case-violation-ok-legacy-back-compat: the old name is also read off a value typed `any`, where a rename would compile and silently return undefined
    name: string;  // case-violation-ok-legacy-back-compat: the old name is also read off a value typed `any`, where a rename would compile and silently return undefined
    description: string | null;  // case-violation-ok-legacy-back-compat: the old name is also read off a value typed `any`, where a rename would compile and silently return undefined
    updatedAt: Date | null;  // case-violation-ok-legacy-back-compat: the old name is also read off a value typed `any`, where a rename would compile and silently return undefined
    Parts: DashboardPart[];
    /** Count of parts that can't render natively on mobile (desktop-only). */
    DesktopOnlyCount: number;
    /** Resolved dashboard layout mode (`'golden-layout'` or `'card-grid'`). */
    LayoutMode?: MobileDashboardLayoutMode;
    /** Resolved Card Grid column count when `LayoutMode === 'card-grid'`. */
    CardGridColumns?: number;
    /** Resolved Card Grid gap in px when `LayoutMode === 'card-grid'`. */
    CardGridGapPx?: number;
};

/** The raw panel shape projected from `@memberjunction/dashboards-core` for legacy callers. */
type RawPanel = {
    id?: unknown;
    title?: unknown;
    partTypeId?: unknown;
    config?: unknown;
};

/** Normalize a Dashboard Part Type name and optional `partTypeId` into a renderer kind. */
export function KindFromTypeName(name: string, partTypeId?: string): DashboardPartKind {
    return KindFromPartType(name, partTypeId);
}

/** @deprecated Use {@link KindFromTypeName}. */
export function kindFromTypeName(name: string, partTypeId?: string): DashboardPartKind {
    return KindFromTypeName(name, partTypeId);
}

/**
 * Parse `UIConfigDetails` into raw panels, tolerating malformed JSON.
 * Delegates Golden Layout & Card Grid traversal directly to `@memberjunction/dashboards-core`.
 */
export function ParsePanels(uiConfigDetails: string): RawPanel[] {
    const parsed = ParseDashboardConfig(uiConfigDetails);
    return parsed.Panels.map((panel) => ({
        id: panel.Id,
        title: panel.Title,
        partTypeId: panel.PartTypeID,
        config: panel.Config,
    }));
}

/** @deprecated Use {@link ParsePanels}. */
export function parsePanels(uiConfigDetails: string): RawPanel[] {
    return ParsePanels(uiConfigDetails);
}

/**
 * Load a dashboard and resolve its layout config into typed, renderable parts.
 *
 * Delegates Golden Layout and layered Card Grid parsing (`roleLayouts`, `userOverrides`)
 * to `@memberjunction/dashboards-core`.
 *
 * @param dashboardId The dashboard to load.
 * @param contextUser Optional acting user (server-side scoping).
 */
export async function LoadDashboard(dashboardId: string, contextUser?: UserInfo): Promise<DashboardLoad | null> {
    const md = new Metadata();  // global-provider-ok: single-provider mobile client (one MJAPI connection via useMJ()); no per-provider threading
    const currentUser = contextUser ?? md.CurrentUser;

    const dashboard = await md.GetEntityObject<MJDashboardEntity>('MJ: Dashboards', currentUser);
    const loaded = await dashboard.Load(dashboardId);
    if (!loaded) return null;

    const provider = Metadata.Provider;  // global-provider-ok: single-provider mobile client
    const [partTypeNameById, userOverrides] = await Promise.all([
        loadPartTypeNames(currentUser),
        LoadCardGridUserOverrides(dashboard.ID || dashboardId, provider).catch(() => undefined),
    ]);
    const userRoleIds = Array.isArray(currentUser?.UserRoles)
        ? currentUser.UserRoles.map((r) => r.RoleID).filter((roleId): roleId is string => Boolean(roleId))
        : undefined;
    const parsedConfig = ParseDashboardConfig(dashboard.UIConfigDetails ?? '', {
        PartTypeNameById: partTypeNameById,
        UserRoleIds: userRoleIds,
        UserOverrides: userOverrides,
    });

    const parts: DashboardPart[] = parsedConfig.Panels.map((panel) => ({
        id: panel.Id,
        title: panel.Title,
        kind: panel.Kind,
        typeName: panel.TypeName,
        config: panel.Config as JsonObject,
        PlacementId: panel.PlacementId,
        ColSpan: panel.ColSpan,
        RowSpan: panel.RowSpan,
        Surface: panel.Surface,
    }));

    const updatedAtRaw = (dashboard as unknown as { __mj_UpdatedAt?: Date }).__mj_UpdatedAt;
    return {
        id: dashboard.ID,
        name: dashboard.Name,
        description: dashboard.Description,
        updatedAt: updatedAtRaw ? new Date(updatedAtRaw) : null,
        Parts: parts,
        DesktopOnlyCount: parts.filter((p) => IsDesktopOnlyDashboardPart(p)).length,
        LayoutMode: parsedConfig.LayoutMode,
        CardGridColumns: parsedConfig.CardGridColumns,
        CardGridGapPx: parsedConfig.CardGridGapPx,
    };
}

/**
 * Loads a registered `MJ: Components` specification by name (and optional namespace/version)
 * for a `Component` dashboard part. Returns `null` when not found or invalid.
 */
export async function LoadDashboardComponentSpec(
    componentName: string,
    options: { Namespace?: string; Version?: string; ContextUser?: UserInfo } = {},
): Promise<ComponentSpec | null> {
    const trimmedName = componentName.trim();
    if (!trimmedName) return null;

    const escapedName = EscapeSQLString(trimmedName);
    const filters = [`Name = '${escapedName}'`];
    if (options.Namespace?.trim()) {
        filters.push(`Namespace = '${EscapeSQLString(options.Namespace.trim())}'`);
    }
    if (options.Version?.trim()) {
        filters.push(`Version = '${EscapeSQLString(options.Version.trim())}'`);
    }

    const rv = new RunView();
    const result = await rv.RunView<{
        ID: string;
        Name: string;
        Namespace: string | null;
        Version: string | null;
        Specification: string | null;
    }>(
        {
            EntityName: 'MJ: Components',
            ExtraFilter: filters.join(' AND '),
            Fields: ['ID', 'Name', 'Namespace', 'Version', 'Specification'],
            OrderBy: '__mj_UpdatedAt DESC',
            MaxRows: 1,
            ResultType: 'simple',
        },
        options.ContextUser,
    );
    if (!result.Success || !result.Results || result.Results.length === 0) {
        return null;
    }
    const row = result.Results[0];
    if (!row.Specification) return null;
    return ParseInteractiveSpec(row.Specification, 'component');
}

/** Map Dashboard Part Type id → name (small lookup table). */
async function loadPartTypeNames(user: UserInfo | undefined): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    const rv = new RunView();
    const result = await rv.RunView<{ ID: string; Name: string }>(
        { EntityName: 'MJ: Dashboard Part Types', Fields: ['ID', 'Name'], MaxRows: 200, ResultType: 'simple' },
        user,
    );
    if (result.Success) {
        for (const row of result.Results ?? []) out.set(row.ID, row.Name);
    }
    return out;
}
