/**
 * @fileoverview Mobile Data Explorer `Views` service — lists accessible `MJ: User Views`
 * (with entity, scope, view-type, and linked Project pills) and executes saved views for
 * Chart, Cards, and Table modes using L0 `@memberjunction/viewing-core` narrow-field
 * projection (`ResolveViewTypeRequiredFields`, `ViewerQueryPlanner`, `ChartSeriesEngine`,
 * and `FieldFormatterCore`).
 */

import {
    CompositeKey,
    FormatDateOnly,
    IsDateOnlySQLType,
    Metadata,
    RunView,
    type EntityFieldInfo,
    type EntityInfo,
    type UserInfo,
} from '@memberjunction/core';
import {
    BuildProjectVisibilityFilter,
    ResourcePermissionEngine,
    UserViewEngine,
    type MJUserViewEntityExtended,
    type ViewGridState,
} from '@memberjunction/core-entities';
import { EscapeSQLString, IndexByUUID, UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import {
    BuildDateBucketSqlPredicate,
    ChartSeriesEngine,
    FieldFormatterCore,
    FindViewTypeConfigEntry,
    NormalizeBuiltInViewTypeName,
    ResolveViewTypeRequiredFields,
    ViewerQueryPlanner,
    type ChartAggregateOp,
    type ChartDateBucket,
    type ChartProjection,
    type ChartSeriesConfig,
    type ChartType,
    type ViewingFieldValue,
    type ViewingRecord,
} from '@memberjunction/viewing-core';
import { IsPermissionDeniedMessage } from '@/dashboards/part-state';

/** Page size for Cards and Table rows in the Mobile View Viewer. */
export const DEFAULT_VIEW_PAGE_SIZE = 50; // Paginated mobile cards/table batch size

/**
 * Maximum rows fetched when executing a narrowed Chart projection (`ResolveViewTypeRequiredFields`).
 * With only 2–5 narrow columns projected (`MJ#8653`), 50,000 rows stays well below MJAPI's
 * 16 MiB `MaxResultBytes` ceiling while supporting large analytical datasets (e.g., 15,431-row combo charts).
 */
export const MAX_CHART_AGGREGATION_ROWS = 50_000; // Bounds client-side chart aggregation while supporting large views cleanly

/** Maximum columns projected onto a mobile Cards row before truncation. */
const MAX_CARD_FIELDS = 5; // Keeps mobile view cards scannable without excessive vertical height

/** Maximum columns projected onto a mobile horizontal Table row. */
const MAX_TABLE_FIELDS = 10; // Bounds horizontal table column width for smooth phone scrolling

/** Maximum distinct categories plotted on a mobile chart unless configured otherwise. */
const DEFAULT_MOBILE_CHART_MAX_CATEGORIES = 16; // Keeps SVG category labels readable on mobile viewports

/** Active display mode inside the Mobile View Viewer. */
export type MobileViewDisplayMode = 'chart' | 'cards' | 'table';

/** Scope filter for the Mobile Views list. */
export type MobileViewsScope = 'all' | 'mine' | 'shared';

/** Normalized view type bucket for list badges and filtering. */
export type MobileViewTypeKind =
    | 'chart'
    | 'cards'
    | 'grid'
    | 'kanban'
    | 'pivot'
    | 'timeline'
    | 'calendar'
    | 'map'
    | 'other';

/** Lightweight Project badge attached to a saved view. */
export interface MobileViewProjectPill {
    readonly ID: string;
    readonly Name: string;
    readonly Color: string | null;
}

/** One accessible saved view row displayed in the Mobile Data Explorer `Views` list. */
export interface MobileSavedViewItem {
    readonly ID: string;
    readonly Name: string;
    readonly Description: string | null;
    readonly EntityID: string;
    readonly EntityName: string;
    readonly EntityDisplayName: string;
    readonly IsOwnedByCurrentUser: boolean;
    readonly IsShared: boolean;
    readonly OwnerName: string;
    readonly ViewTypeKind: MobileViewTypeKind;
    readonly ViewTypeLabel: string;
    readonly ChartSubtype: ChartType | null;
    readonly Projects: readonly MobileViewProjectPill[];
    readonly UpdatedAt: Date | null;
}

/** Minimal `MJ: View Types` metadata row read via narrow `RunView`. */
export interface MobileViewTypeMeta {
    readonly ID: string;
    readonly Name: string;
    readonly DisplayName: string | null;
    readonly DriverClass: string | null;
    readonly Icon: string | null;
}

/** Extracted display & chart configuration for a saved view. */
export interface ResolvedViewDisplayInfo {
    readonly InitialMode: MobileViewDisplayMode;
    readonly ViewTypeKind: MobileViewTypeKind;
    readonly ViewTypeLabel: string;
    readonly RawChartConfig: Record<string, unknown> | null;
    readonly ChartConfig: ChartSeriesConfig | null;
    readonly ChartTitle: string | null;
    readonly ShowDataLabels: boolean;
    readonly ShowLegend: boolean;
    readonly PrimaryValueLabel: string | null;
    readonly SecondaryValueLabel: string | null;
}

/** One formatted row rendered in Cards or Table mode. */
export interface MobileViewRecordRow {
    readonly RecordId: string;
    readonly Title: string;
    readonly Subtitle: string;
    readonly Cells: Readonly<Record<string, string>>;
    readonly Fields: ReadonlyArray<{ readonly Key: string; readonly Label: string; readonly Value: string }>;
}

/** Column descriptor for Table/Cards modes. */
export interface MobileViewColumn {
    readonly Key: string;
    readonly Label: string;
}

/** Target specification accepted by {@link LoadSavedViewExecution}. */
export interface SavedViewExecutionTarget {
    readonly ViewID?: string;
    readonly EntityName?: string;
    readonly ExtraFilter?: string;
    readonly ViewTypeOverride?: string;
    readonly TitleOverride?: string;
}

/** Options controlling mode, pagination, and refresh in {@link LoadSavedViewExecution}. */
export interface SavedViewExecutionOptions {
    readonly ModeOverride?: MobileViewDisplayMode;
    readonly StartRow?: number;
    readonly PageSize?: number;
    readonly ForceRefreshView?: boolean;
    readonly ContextUser?: UserInfo;
}

/** Successful execution snapshot returned by {@link LoadSavedViewExecution}. */
export interface LoadedSavedViewExecution {
    readonly Status: 'ok';
    readonly ViewID: string | null;
    readonly ViewName: string;
    readonly Description: string | null;
    readonly EntityID: string;
    readonly EntityName: string;
    readonly EntityDisplayName: string;
    readonly ActiveMode: MobileViewDisplayMode;
    readonly DefaultMode: MobileViewDisplayMode;
    readonly ViewTypeLabel: string;
    readonly HasChartConfig: boolean;
    readonly ChartConfig: ChartSeriesConfig | null;
    readonly ChartProjection: ChartProjection | null;
    readonly CategoryFieldSqlType?: string | null;
    readonly TruncatedCategoryCount?: number;
    readonly ChartTitle: string | null;
    readonly ShowDataLabels: boolean;
    readonly ShowLegend: boolean;
    readonly PrimaryValueLabel: string | null;
    readonly SecondaryValueLabel: string | null;
    readonly ProjectedFields: readonly string[] | null;
    readonly Columns: readonly MobileViewColumn[];
    readonly Rows: readonly MobileViewRecordRow[];
    readonly TotalRowCount: number | null;
    /** Number of rows actually loaded/aggregated in this execution snapshot. */
    readonly LoadedRowCount: number;
    /** True when chart aggregation hit `MAX_CHART_AGGREGATION_ROWS` below `TotalRowCount`. */
    readonly Truncated: boolean;
    readonly HasMore: boolean;
    readonly NextStartRow: number;
}

/** Discriminated result of {@link LoadSavedViewExecution}. */
export type SavedViewExecutionResult =
    | LoadedSavedViewExecution
    | { readonly Status: 'permission-denied'; readonly Message: string }
    | { readonly Status: 'not-found'; readonly Message: string }
    | { readonly Status: 'error'; readonly Message: string };

// ---------------------------------------------------------------------------
// Helpers: ViewType & DisplayState extraction
// ---------------------------------------------------------------------------

function canReadEntity(entity: EntityInfo | undefined, user: UserInfo | undefined): boolean {
    if (!entity || !user || typeof entity.GetUserPermisions !== 'function') {
        return true;
    }
    return entity.GetUserPermisions(user).CanRead !== false;
}

function parseDisplayStateObject(view: MJUserViewEntityExtended | null): Record<string, unknown> | null {
    if (!view) return null;
    const obj = view.DisplayStateObject as unknown;
    if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
        return obj as Record<string, unknown>;
    }
    const parsed = view.ParsedDisplayState as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
    }
    if (typeof view.DisplayState === 'string' && view.DisplayState.trim().length > 0) {
        try {
            const raw: unknown = JSON.parse(view.DisplayState);
            if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
                return raw as Record<string, unknown>;
            }
        } catch {
            return null;
        }
    }
    return null;
}

function parseGridState(view: MJUserViewEntityExtended | null): ViewGridState | null {
    if (!view) return null;
    const obj = view.GridStateObject as ViewGridState | null | undefined;
    if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
        return obj;
    }
    const raw = typeof view.GridState === 'string' ? view.GridState.trim() : '';
    if (!raw) return null;
    try {
        const parsed = JSON.parse(raw) as ViewGridState | null;
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
    } catch {
        return null;
    }
}

function mapViewTypeNameToKind(rawName: string): { Kind: MobileViewTypeKind; Label: string } {
    const lower = rawName.trim().toLowerCase();
    if (lower.includes('chart') || lower.includes('combo') || lower.includes('bar') || lower.includes('pie')) {
        return { Kind: 'chart', Label: 'Chart' };
    }
    if (lower.includes('card')) return { Kind: 'cards', Label: 'Cards' };
    if (lower.includes('kanban') || lower.includes('board')) return { Kind: 'kanban', Label: 'Kanban' };
    if (lower.includes('pivot')) return { Kind: 'pivot', Label: 'Pivot' };
    if (lower.includes('timeline') || lower.includes('gantt')) return { Kind: 'timeline', Label: 'Timeline' };
    if (lower.includes('calendar')) return { Kind: 'calendar', Label: 'Calendar' };
    if (lower.includes('map') || lower.includes('geo')) return { Kind: 'map', Label: 'Map' };
    if (lower.includes('grid') || lower.includes('table') || lower === '') return { Kind: 'grid', Label: 'Table' };
    const titled = rawName.trim().charAt(0).toUpperCase() + rawName.trim().slice(1);
    return { Kind: 'other', Label: titled };
}

function normalizeChartType(raw: unknown): ChartType {
    if (typeof raw !== 'string') return 'bar';
    const v = raw.trim().toLowerCase();
    if (v === 'line' || v === 'spline') return 'line';
    if (v === 'area') return 'area';
    if (v === 'pie') return 'pie';
    if (v === 'donut' || v === 'doughnut') return 'donut';
    if (v === 'scatter') return 'scatter';
    if (v === 'combo' || v === 'combination' || v === 'dual-axis') return 'combo';
    return 'bar';
}

function normalizeAggregateOp(raw: unknown): ChartAggregateOp | undefined {
    if (typeof raw !== 'string') return undefined;
    const v = raw.trim().toLowerCase();
    if (v === 'count' || v === 'sum' || v === 'avg' || v === 'min' || v === 'max') {
        return v;
    }
    return undefined;
}

function normalizeDateBucket(raw: unknown): ChartDateBucket | undefined {
    if (typeof raw !== 'string') return undefined;
    const v = raw.trim().toLowerCase();
    if (v === 'day' || v === 'week' || v === 'month' || v === 'quarter' || v === 'year') {
        return v;
    }
    return undefined;
}

function readCaseInsensitiveString(obj: Record<string, unknown>, ...keys: string[]): string | undefined {
    const map = new Map<string, unknown>();
    for (const [k, v] of Object.entries(obj)) {
        map.set(k.trim().toLowerCase(), v);
    }
    for (const key of keys) {
        const val = map.get(key.toLowerCase());
        if (typeof val === 'string' && val.trim().length > 0) {
            return val.trim();
        }
    }
    return undefined;
}

function readCaseInsensitiveBool(obj: Record<string, unknown>, fallback: boolean, ...keys: string[]): boolean {
    const map = new Map<string, unknown>();
    for (const [k, v] of Object.entries(obj)) {
        map.set(k.trim().toLowerCase(), v);
    }
    for (const key of keys) {
        const val = map.get(key.toLowerCase());
        if (typeof val === 'boolean') return val;
    }
    return fallback;
}

function readCaseInsensitiveNumber(obj: Record<string, unknown>, ...keys: string[]): number | undefined {
    const map = new Map<string, unknown>();
    for (const [k, v] of Object.entries(obj)) {
        map.set(k.trim().toLowerCase(), v);
    }
    for (const key of keys) {
        const val = map.get(key.toLowerCase());
        if (typeof val === 'number' && Number.isFinite(val)) return val;
    }
    return undefined;
}

function resolveChartConfigEntry(
    displayState: Record<string, unknown> | null,
    view: MJUserViewEntityExtended | null,
    viewTypesById: UUIDMap<MobileViewTypeMeta>,
): Record<string, unknown> | null {
    if (!displayState) return null;
    const rawConfigs = displayState['viewTypeConfigs'];
    if (!rawConfigs) {
        // Fallback: some legacy/inline configs place chart settings directly under `displayState.chart`.
        const inlineChart = displayState['chart'];
        return inlineChart && typeof inlineChart === 'object' && !Array.isArray(inlineChart)
            ? (inlineChart as Record<string, unknown>)
            : null;
    }

    const aliases: string[] = ['Chart', 'ChartViewType', 'chart'];
    if (view?.ViewTypeID) {
        const vt = viewTypesById.Get(view.ViewTypeID);
        if (vt && (vt.Name.toLowerCase().includes('chart') || (vt.DriverClass ?? '').toLowerCase().includes('chart'))) {
            aliases.push(vt.ID, vt.Name);
            if (vt.DriverClass) aliases.push(vt.DriverClass);
        }
    }
    for (const vt of viewTypesById.Values()) {
        if (vt.Name.toLowerCase() === 'chart' || (vt.DriverClass ?? '').toLowerCase() === 'chartviewtype') {
            aliases.push(vt.ID, vt.Name);
            if (vt.DriverClass) aliases.push(vt.DriverClass);
        }
    }

    const canonicalId = aliases[aliases.length - 1] || 'Chart';
    const matched = FindViewTypeConfigEntry(rawConfigs, canonicalId, aliases);
    return matched?.config ?? null;
}

function toChartSeriesConfig(
    rawConfig: Record<string, unknown>,
    entity: EntityInfo | null,
): {
    Config: ChartSeriesConfig;
    Title: string | null;
    ShowDataLabels: boolean;
    ShowLegend: boolean;
    PrimaryValueLabel: string | null;
    SecondaryValueLabel: string | null;
} | null {
    const categoryField = readCaseInsensitiveString(rawConfig, 'categoryField', 'xField', 'groupField');
    if (!categoryField) return null;

    const chartType = normalizeChartType(readCaseInsensitiveString(rawConfig, 'chartType', 'type'));
    const valueField = readCaseInsensitiveString(rawConfig, 'valueField', 'yField');
    const secondaryValueField = readCaseInsensitiveString(rawConfig, 'secondaryValueField');
    const op = normalizeAggregateOp(readCaseInsensitiveString(rawConfig, 'op')) ?? (valueField ? 'sum' : 'count');
    const secondaryOp =
        normalizeAggregateOp(readCaseInsensitiveString(rawConfig, 'secondaryOp')) ??
        (secondaryValueField ? 'sum' : chartType === 'combo' ? 'count' : undefined);
    const seriesField = readCaseInsensitiveString(rawConfig, 'seriesField');
    const dateBucket = normalizeDateBucket(readCaseInsensitiveString(rawConfig, 'dateBucket'));
    const sortByRaw = readCaseInsensitiveString(rawConfig, 'sortBy');
    const sortBy =
        sortByRaw === 'category' || sortByRaw === 'value_desc' || sortByRaw === 'value_asc'
            ? sortByRaw
            : undefined;
    // Time-series date-bucketed charts preserve the complete chronological series by default
    // (ViewChart scrolls horizontally when needed) so recent periods are NEVER silently discarded.
    const explicitMaxCategories = readCaseInsensitiveNumber(rawConfig, 'maxCategories');
    const maxCategories = dateBucket
        ? explicitMaxCategories
        : (explicitMaxCategories ?? DEFAULT_MOBILE_CHART_MAX_CATEGORIES);
    const groupOther = readCaseInsensitiveBool(rawConfig, !dateBucket, 'groupOther');
    const secondarySeriesLabel = readCaseInsensitiveString(rawConfig, 'secondarySeriesLabel');
    const title = readCaseInsensitiveString(rawConfig, 'title') ?? null;
    const showDataLabels = readCaseInsensitiveBool(rawConfig, true, 'showDataLabels', 'dataLabels');
    const showLegend = readCaseInsensitiveBool(rawConfig, true, 'showLegend', 'legend');

    const resolveFieldLabel = (fieldName: string | undefined): string | null => {
        if (!fieldName) return null;
        const meta = entity?.Fields.find((f) => f.Name.toLowerCase() === fieldName.toLowerCase());
        return meta?.DisplayName || meta?.Name || fieldName;
    };

    const primaryValueLabel =
        readCaseInsensitiveString(rawConfig, 'primarySeriesLabel', 'valueLabel', 'yAxisLabel') ??
        (valueField ? resolveFieldLabel(valueField) : 'Count');
    const secondaryValueLabel =
        secondarySeriesLabel ??
        (secondaryValueField ? resolveFieldLabel(secondaryValueField) : secondaryOp === 'count' ? 'Count' : null);

    return {
        Config: {
            ChartType: chartType,
            CategoryField: categoryField,
            ValueField: valueField,
            SecondaryValueField: secondaryValueField,
            SecondaryOp: secondaryOp,
            SecondarySeriesLabel: secondarySeriesLabel,
            SeriesField: seriesField,
            Op: op,
            DateBucket: dateBucket,
            SortBy: sortBy,
            MaxCategories: maxCategories,
            GroupOther: groupOther,
        },
        Title: title,
        ShowDataLabels: showDataLabels,
        ShowLegend: showLegend,
        PrimaryValueLabel: primaryValueLabel,
        SecondaryValueLabel: secondaryValueLabel,
    };
}

/**
 * Extracts normalized display mode, view-type metadata, and Chart configuration from a
 * `MJ: User Views` entity and the `MJ: View Types` lookup map.
 */
export function ExtractViewDisplayInfo(
    view: MJUserViewEntityExtended | null,
    viewTypesById: UUIDMap<MobileViewTypeMeta>,
    entity: EntityInfo | null = null,
    viewTypeOverride?: string | null,
): ResolvedViewDisplayInfo {
    const displayState = parseDisplayStateObject(view);
    const defaultModeRaw = typeof displayState?.['defaultMode'] === 'string' ? displayState['defaultMode'] : '';
    const viewTypeMeta = view?.ViewTypeID ? viewTypesById.Get(view.ViewTypeID) : undefined;
    const rawTypeName =
        (viewTypeOverride?.trim() || '') ||
        viewTypeMeta?.Name ||
        viewTypeMeta?.DriverClass ||
        defaultModeRaw ||
        'Grid';

    const builtIn = NormalizeBuiltInViewTypeName(rawTypeName);
    const mapped = mapViewTypeNameToKind(builtIn ?? rawTypeName);
    const rawChartConfig = resolveChartConfigEntry(displayState, view, viewTypesById);
    const parsedChart = rawChartConfig ? toChartSeriesConfig(rawChartConfig, entity) : null;

    let initialMode: MobileViewDisplayMode = 'table';
    if (mapped.Kind === 'chart' || (builtIn === 'Chart' && parsedChart !== null)) {
        initialMode = 'chart';
    } else if (mapped.Kind === 'cards') {
        initialMode = 'cards';
    } else {
        initialMode = 'table';
    }

    const label = viewTypeMeta?.DisplayName?.trim() || mapped.Label;
    return {
        InitialMode: initialMode,
        ViewTypeKind: mapped.Kind,
        ViewTypeLabel: label,
        RawChartConfig: rawChartConfig,
        ChartConfig: parsedChart?.Config ?? null,
        ChartTitle: parsedChart?.Title ?? null,
        ShowDataLabels: parsedChart?.ShowDataLabels ?? true,
        ShowLegend: parsedChart?.ShowLegend ?? true,
        PrimaryValueLabel: parsedChart?.PrimaryValueLabel ?? null,
        SecondaryValueLabel: parsedChart?.SecondaryValueLabel ?? null,
    };
}

/**
 * Infers a sensible fallback {@link ChartSeriesConfig} when a user switches a Grid/Cards
 * saved view into Chart mode without a saved Chart view-type configuration.
 */
export function InferFallbackChartConfig(
    entity: EntityInfo,
    deniedFields: ReadonlySet<string> = new Set(),
): ChartSeriesConfig | null {
    const readable = entity.Fields.filter(
        (f) => !f.IsPrimaryKey && !f.IsBinaryFieldType && !deniedFields.has(f.Name.toLowerCase()),
    );
    const dateField = readable.find((f) => f.TSType === 'Date' && !f.Name.startsWith('__mj_'));
    const categoryCandidate =
        readable.find((f) => f.ValueListType !== 'None' && f.TSType === 'string') ??
        dateField ??
        readable.find((f) => f.TSType === 'string' && f.DefaultInView) ??
        readable.find((f) => f.TSType === 'string');

    if (!categoryCandidate) return null;

    const numericField = readable.find(
        (f) => f.TSType === 'number' && !f.Name.toLowerCase().endsWith('id') && f.DefaultInView,
    );

    const isTimeSeries = Boolean(dateField && categoryCandidate.Name === dateField.Name);
    return {
        ChartType: isTimeSeries ? 'line' : 'bar',
        CategoryField: categoryCandidate.Name,
        ValueField: numericField?.Name,
        Op: numericField ? 'sum' : 'count',
        DateBucket: isTimeSeries ? 'month' : undefined,
        SortBy: isTimeSeries ? 'category' : 'value_desc',
        MaxCategories: isTimeSeries ? undefined : DEFAULT_MOBILE_CHART_MAX_CATEGORIES,
        GroupOther: !isTimeSeries,
    };
}

// ---------------------------------------------------------------------------
// Batched View Types & Project Pills loaders
// ---------------------------------------------------------------------------

async function loadViewTypesMap(rv: RunView, currentUser: UserInfo | undefined): Promise<UUIDMap<MobileViewTypeMeta>> {
    const map = new UUIDMap<MobileViewTypeMeta>();
    try {
        const res = await rv.RunView<MobileViewTypeMeta>(
            {
                EntityName: 'MJ: View Types',
                Fields: ['ID', 'Name', 'DisplayName', 'DriverClass', 'Icon'],
                MaxRows: 100,
                ResultType: 'simple',
            },
            currentUser,
        );
        if (res.Success) {
            for (const vt of res.Results ?? []) {
                if (vt?.ID) map.Set(vt.ID, vt);
            }
        }
    } catch {
        // Non-fatal: DisplayState.defaultMode still provides fallback mode.
    }
    return map;
}

/** Maximum IDs per SQL `IN (...)` batch when resolving linked Projects. */
const PROJECT_LINK_CHUNK_SIZE = 200; // Keeps IN(...) filters under SQL Server & PostgreSQL clause limits

function chunkIdList(ids: readonly string[], size: number = PROJECT_LINK_CHUNK_SIZE): string[][] {
    const chunks: string[][] = [];
    for (let i = 0; i < ids.length; i += size) {
        chunks.push(ids.slice(i, i + size));
    }
    return chunks;
}

async function loadProjectsForViewIds(
    rv: RunView,
    md: Metadata,
    viewIds: readonly string[],
    currentUser: UserInfo | undefined,
): Promise<UUIDMap<MobileViewProjectPill[]>> {
    const byViewId = new UUIDMap<MobileViewProjectPill[]>();
    if (viewIds.length === 0) return byViewId;

    const userViewsEntity = md.EntityByName('MJ: User Views');
    if (!userViewsEntity?.ID) return byViewId;

    try {
        const links: Array<{ ProjectID: string; RecordID: string }> = [];
        for (const chunk of chunkIdList(viewIds)) {
            const inClause = chunk.map((id) => `'${EscapeSQLString(id)}'`).join(',');
            const linksRes = await rv.RunView<{ ProjectID: string; RecordID: string }>(
                {
                    EntityName: 'MJ: Project Record Links',
                    ExtraFilter: `EntityID='${EscapeSQLString(userViewsEntity.ID)}' AND RecordID IN (${inClause})`,
                    Fields: ['ProjectID', 'RecordID'],
                    ResultType: 'simple',
                },
                currentUser,
            );
            if (linksRes?.Success && linksRes.Results?.length) {
                links.push(...linksRes.Results);
            }
        }
        if (links.length === 0) {
            return byViewId;
        }

        const referencedProjectIds = [...new UUIDSet(links.map((l) => l.ProjectID).filter(Boolean))];
        if (referencedProjectIds.length === 0) {
            return byViewId;
        }

        const projectById = new UUIDMap<MobileViewProjectPill>();
        const visibilityFilter = BuildProjectVisibilityFilter(currentUser?.ID);
        for (const chunk of chunkIdList(referencedProjectIds)) {
            const inClause = chunk.map((id) => `'${EscapeSQLString(id)}'`).join(',');
            const projectsRes = await rv.RunView<{ ID: string; Name: string; Color?: string | null }>(
                {
                    EntityName: 'MJ: Projects',
                    ExtraFilter: `ID IN (${inClause}) AND (${visibilityFilter}) AND IsArchived=0`,
                    Fields: ['ID', 'Name', 'Color'],
                    OrderBy: 'Name ASC',
                    ResultType: 'simple',
                },
                currentUser,
            );
            if (projectsRes?.Success && projectsRes.Results?.length) {
                for (const p of projectsRes.Results) {
                    if (!p?.ID) continue;
                    projectById.Set(p.ID, { ID: p.ID, Name: p.Name || 'Project', Color: p.Color ?? null });
                }
            }
        }

        const seenProjectIdsByView = new UUIDMap<UUIDSet>();
        for (const link of links) {
            const project = projectById.Get(link.ProjectID);
            if (!project || !link.RecordID) continue;
            let seen = seenProjectIdsByView.Get(link.RecordID);
            if (!seen) {
                seen = new UUIDSet();
                seenProjectIdsByView.Set(link.RecordID, seen);
            }
            if (!seen.Has(project.ID)) {
                seen.Add(project.ID);
                const list = byViewId.Get(link.RecordID) ?? [];
                list.push(project);
                byViewId.Set(link.RecordID, list);
            }
        }
    } catch {
        // Project pills are optional enrichment; never fail the views list if Projects are restricted.
    }
    return byViewId;
}

// ---------------------------------------------------------------------------
// Public API: LoadAccessibleViews (Data Explorer → Views list)
// ---------------------------------------------------------------------------

/**
 * Loads all saved `MJ: User Views` accessible to the signed-in user (owned or shared,
 * respecting entity read permissions), enriched with `MJ: View Types` badges and linked
 * accessible `MJ: Projects` pills via batched queries (never N+1).
 */
/**
 * Ensures `ResourcePermissionEngine` is hydrated before evaluating `MJUserViewEntityExtended.UserCanView`
 * so `ViewResourceTypeID` finds `'MJ: User Views'` instead of throwing when MobileApp boots without
 * Explorer's desktop `StartupManager`.
 */
async function ensureResourcePermissionsLoaded(
    forceRefresh: boolean,
    currentUser: UserInfo | undefined,
): Promise<boolean> {
    try {
        if (typeof ResourcePermissionEngine?.Instance?.Config === 'function') {
            await ResourcePermissionEngine.Instance.Config(forceRefresh, currentUser);
        }
        const types = ResourcePermissionEngine?.Instance?.ResourceTypes ?? [];
        return types.some((rt) => rt.Entity === 'MJ: User Views');
    } catch {
        return false;
    }
}

/**
 * Safely evaluates whether `currentUser` can view a saved `MJ: User Views` record.
 * Owned views are always readable; shared views consult `view.UserCanView` once
 * `ResourcePermissionEngine` has loaded `'MJ: User Views'`, never throwing if the
 * resource-type catalog is restricted or absent.
 */
function canCurrentUserViewSavedView(
    view: MJUserViewEntityExtended,
    isOwned: boolean,
    hasUserViewResourceType: boolean,
): boolean {
    if (isOwned) {
        return true;
    }
    if (!view.IsShared) {
        return false;
    }
    if (!hasUserViewResourceType) {
        // When `MJ: Resource Types` is loaded without a matching entry or permission-constrained,
        // avoid throwing inside `ViewResourceTypeID` getter; honor explicit boolean if non-throwing.
        return false;
    }
    try {
        return view.UserCanView !== false;
    } catch {
        return false;
    }
}

/** Options for {@link BuildChartCategoryDrilldownFilter}. */
export interface ChartCategoryDrilldownOptions {
    /** Target entity metadata used to inspect the category field's SQL type (`DateOnly` vs datetime, string vs numeric). */
    readonly Entity?: EntityInfo | null;
    /** Explicit SQL data type override for the category field when full `EntityInfo` is unavailable. */
    readonly CategoryFieldSqlType?: string | null;
    /** True when the tapped bucket is a synthetic overflow bucket (`ChartProjection.CategoryIsOverflow[idx]`). */
    readonly IsOverflow?: boolean;
}

/**
 * Builds a safe SQL `ExtraFilter` clause to drill down from a tapped chart category
 * into the matching underlying entity records in Cards/Table mode.
 *
 * - Rejects synthetic overflow buckets via `options.IsOverflow` (allowing real categories named `'Other'`).
 * - Inspects the category field's SQL type so `DateOnly` is `true` ONLY for date-only columns
 *   and `false` for datetime/datetimeoffset columns (preserving DST-aware local midnight UTC bounds).
 * - Matches both `IS NULL` and `= ''` for blank string categories.
 */
export function BuildChartCategoryDrilldownFilter(
    config: ChartSeriesConfig,
    categoryLabel: string,
    options?: ChartCategoryDrilldownOptions,
): string | null {
    if (options?.IsOverflow === true) return null;
    const fieldName = config.CategoryField?.trim();
    if (!fieldName) return null;

    const categoryFieldMeta = options?.Entity?.Fields.find(
        (f) => f.Name.toLowerCase() === fieldName.toLowerCase(),
    );
    const sqlType = options?.CategoryFieldSqlType ?? categoryFieldMeta?.Type ?? null;

    if (config.DateBucket) {
        const isDateOnly = sqlType ? IsDateOnlySQLType(sqlType) : false;
        return BuildDateBucketSqlPredicate(fieldName, categoryLabel.trim(), config.DateBucket, {
            DateOnly: isDateOnly,
        });
    }

    const safeField = fieldName.replace(/\]/g, ']]');
    if (categoryLabel === '' || categoryLabel === '(Blank)') {
        const lowerSql = (sqlType ?? '').trim().toLowerCase();
        const isUuid = lowerSql === 'uniqueidentifier' || lowerSql === 'uuid';
        const isStringField = (!categoryFieldMeta || categoryFieldMeta.TSType === 'string') && !isUuid;
        if (!isStringField) {
            return `[${safeField}] IS NULL`;
        }
        if (categoryLabel === '(Blank)') {
            return `([${safeField}] IS NULL OR [${safeField}] = '' OR [${safeField}] = '(Blank)')`;
        }
        return `([${safeField}] IS NULL OR [${safeField}] = '')`;
    }
    return `[${safeField}] = '${EscapeSQLString(categoryLabel)}'`;
}

export async function LoadAccessibleViews(
    options: { ForceRefresh?: boolean; ContextUser?: UserInfo } = {},
): Promise<MobileSavedViewItem[]> {
    const md = new Metadata(); // global-provider-ok: single-provider mobile client
    const currentUser = options.ContextUser ?? md.CurrentUser;
    const currentUserId = currentUser?.ID?.trim() ?? '';

    const rv = new RunView();
    const [viewTypesById, , hasUserViewResourceType] = await Promise.all([
        loadViewTypesMap(rv, currentUser),
        UserViewEngine.Instance.Config(Boolean(options.ForceRefresh), currentUser),
        ensureResourcePermissionsLoaded(Boolean(options.ForceRefresh), currentUser),
    ]);

    const allViews = UserViewEngine.Instance.AllViews ?? [];
    const entitiesById = IndexByUUID(md.Entities ?? []);

    const accessibleViews: Array<{ View: MJUserViewEntityExtended; Entity: EntityInfo; IsOwned: boolean }> = [];
    for (const view of allViews) {
        if (!view?.ID || !view.EntityID) continue;
        const isOwned = Boolean(currentUserId && UUIDsEqual(view.UserID, currentUserId));
        const isShared = Boolean(view.IsShared);
        if (!isOwned && !isShared) continue;
        if (!canCurrentUserViewSavedView(view, isOwned, hasUserViewResourceType)) continue;

        const entity = entitiesById.Get(view.EntityID);
        if (!entity || !canReadEntity(entity, currentUser)) continue;

        accessibleViews.push({ View: view, Entity: entity, IsOwned: isOwned });
    }

    const projectsByViewId = await loadProjectsForViewIds(
        rv,
        md,
        accessibleViews.map((entry) => entry.View.ID),
        currentUser,
    );

    const items: MobileSavedViewItem[] = accessibleViews.map(({ View, Entity, IsOwned }) => {
        const displayInfo = ExtractViewDisplayInfo(View, viewTypesById, Entity);
        const updatedAt = View.__mj_UpdatedAt ? new Date(View.__mj_UpdatedAt) : null;
        const ownerName =
            (View.UserFirstLast || View.UserName || '').trim() || (IsOwned ? 'You' : 'Shared');
        return {
            ID: View.ID,
            Name: View.Name?.trim() || '(Untitled View)',
            Description: View.Description?.trim() || null,
            EntityID: Entity.ID,
            EntityName: Entity.Name,
            EntityDisplayName: Entity.DisplayNameOrName || Entity.DisplayName || Entity.Name,
            IsOwnedByCurrentUser: IsOwned,
            IsShared: Boolean(View.IsShared),
            OwnerName: ownerName,
            ViewTypeKind: displayInfo.ViewTypeKind,
            ViewTypeLabel: displayInfo.ViewTypeLabel,
            ChartSubtype: displayInfo.ChartConfig?.ChartType ?? null,
            Projects: projectsByViewId.Get(View.ID) ?? [],
            UpdatedAt: updatedAt && !Number.isNaN(updatedAt.getTime()) ? updatedAt : null,
        };
    });

    items.sort((a, b) => {
        const aMs = a.UpdatedAt ? a.UpdatedAt.getTime() : 0;
        const bMs = b.UpdatedAt ? b.UpdatedAt.getTime() : 0;
        if (bMs !== aMs) return bMs - aMs;
        return a.Name.localeCompare(b.Name);
    });

    return items;
}

/** Pure filter helper for the Mobile Data Explorer `Views` list. */
export function FilterMobileSavedViews(
    views: readonly MobileSavedViewItem[],
    criteria: {
        readonly Scope: MobileViewsScope;
        readonly EntityID: string | null;
        readonly ProjectID?: string | null;
        readonly SearchText: string;
    },
): MobileSavedViewItem[] {
    const q = criteria.SearchText.trim().toLowerCase();
    const targetProjectIds = criteria.ProjectID ? new UUIDSet([criteria.ProjectID]) : null;
    return views.filter((v) => {
        if (criteria.Scope === 'mine' && !v.IsOwnedByCurrentUser) return false;
        if (criteria.Scope === 'shared' && !(v.IsShared && !v.IsOwnedByCurrentUser)) return false;
        if (criteria.EntityID && !UUIDsEqual(v.EntityID, criteria.EntityID)) return false;
        if (targetProjectIds && !v.Projects.some((p) => targetProjectIds.Has(p.ID))) return false;
        if (q) {
            const projectsText = v.Projects.map((p) => p.Name).join(' ');
            const haystack =
                `${v.Name} ${v.Description ?? ''} ${v.EntityDisplayName} ${v.EntityName} ${v.ViewTypeLabel} ${v.ChartSubtype ?? ''} ${v.OwnerName} ${projectsText}`.toLowerCase();
            if (!haystack.includes(q)) return false;
        }
        return true;
    });
}

// ---------------------------------------------------------------------------
// Public API: LoadSavedViewExecution (Chart narrow-field projection + Cards/Table)
// ---------------------------------------------------------------------------

function formatCell(value: unknown, field: EntityFieldInfo): string {
    if (IsDateOnlySQLType(field.Type) && typeof value === 'string') {
        return FormatDateOnly(value);
    }
    return FieldFormatterCore.FormatDisplayValue(value as ViewingFieldValue, field, {
        EmptyPlaceholder: '—',
        MaxTextLength: 0,
    });
}

function primaryFieldForEntity(entity: EntityInfo): EntityFieldInfo | undefined {
    return (
        entity.Fields.find((f) => f.Name === entity.NameField?.Name) ??
        entity.Fields.find((f) => f.Name.toLowerCase() === 'name') ??
        entity.Fields.find((f) => f.Type === 'nvarchar' && !f.IsPrimaryKey) ??
        entity.FirstPrimaryKey // first-pk-ok: card-title display fallback only; identity uses CompositeKey.FromEntityRecord
    );
}

function resolveDisplayFields(
    entity: EntityInfo,
    gridState: ViewGridState | null,
    omittedFields: readonly string[],
    maxCount: number,
): EntityFieldInfo[] {
    const omitted = new Set(omittedFields.map((n) => n.toLowerCase()));
    const byLower = new Map(entity.Fields.map((f) => [f.Name.toLowerCase(), f]));

    if (gridState?.columnSettings?.length) {
        const ordered = [...gridState.columnSettings].sort((a, b) => {
            const ao = typeof a.orderIndex === 'number' ? a.orderIndex : Number.MAX_SAFE_INTEGER;
            const bo = typeof b.orderIndex === 'number' ? b.orderIndex : Number.MAX_SAFE_INTEGER;
            return ao - bo;
        });
        const configured: EntityFieldInfo[] = [];
        const seen = new Set<string>();
        for (const col of ordered) {
            if (col.hidden || typeof col.Name !== 'string') continue;
            const key = col.Name.trim().toLowerCase();
            if (!key || seen.has(key) || omitted.has(key)) continue;
            const field = byLower.get(key);
            if (!field) continue;
            seen.add(key);
            configured.push(field);
        }
        if (configured.length > 0) {
            return configured.slice(0, maxCount);
        }
    }

    const visible = entity.Fields.filter((f) => !f.IsPrimaryKey && !f.IsBinaryFieldType && !omitted.has(f.Name.toLowerCase()));
    const preferred = visible.filter((f) => f.DefaultInView || f.IsNameField);
    return (preferred.length > 0 ? preferred : visible).slice(0, maxCount);
}

/**
 * Loads and executes a saved `MJ: User Views` record (or live entity view specification) in
 * Chart, Cards, or Table mode.
 *
 * - In **Chart** mode: computes the exact narrow `Fields` list via L0
 *   {@link ResolveViewTypeRequiredFields} (`MJ#8653`), plans the `RunView` via
 *   {@link ViewerQueryPlanner.Plan} with `ExplicitFields` so large views (e.g., 15,431-row
 *   combo charts) transfer only 2–5 narrow columns and never exceed the 16 MiB `MaxResultBytes`
 *   limit, and aggregates via L0 {@link ChartSeriesEngine.Build}.
 * - In **Cards** / **Table** mode: plans a paginated `RunView` (`MaxRows: 50`) via
 *   {@link ViewerQueryPlanner.Plan} and formats every cell with {@link FieldFormatterCore}.
 */
export async function LoadSavedViewExecution(
    target: SavedViewExecutionTarget,
    options: SavedViewExecutionOptions = {},
): Promise<SavedViewExecutionResult> {
    const md = new Metadata(); // global-provider-ok: single-provider mobile client
    const currentUser = options.ContextUser ?? md.CurrentUser;
    const rv = new RunView();

    try {
        let viewEntity: MJUserViewEntityExtended | null = null;
        let entity: EntityInfo | null = null;

        const [viewTypesById, hasUserViewResourceType] = await Promise.all([
            loadViewTypesMap(rv, currentUser),
            ensureResourcePermissionsLoaded(Boolean(options.ForceRefreshView), currentUser),
        ]);

        if (target.ViewID?.trim()) {
            const viewId = target.ViewID.trim();
            const userViewsMeta = md.EntityByName('MJ: User Views');
            if (!canReadEntity(userViewsMeta, currentUser)) {
                return { Status: 'permission-denied', Message: 'You do not have permission to access saved views.' };
            }

            if (!options.ForceRefreshView) {
                viewEntity = UserViewEngine.Instance.GetViewById(viewId) ?? null;
            }
            if (!viewEntity) {
                const loadedView = await md.GetEntityObject<MJUserViewEntityExtended>('MJ: User Views', currentUser);
                const ok = await loadedView.Load(viewId);
                if (!ok) {
                    const detail = loadedView.LatestResult?.CompleteMessage ?? '';
                    if (IsPermissionDeniedMessage(detail)) {
                        return { Status: 'permission-denied', Message: detail || 'Permission denied.' };
                    }
                    return { Status: 'not-found', Message: detail || `Saved view "${viewId}" was not found.` };
                }
                viewEntity = loadedView;
            }

            // Enforce the exact same view visibility gate as LoadAccessibleViews so deep links
            // and LLM-authored User View artifact refs cannot open another user's private view.
            const currentUserId = currentUser?.ID?.trim() ?? '';
            const isOwner = Boolean(currentUserId && UUIDsEqual(viewEntity.UserID, currentUserId));
            if (!canCurrentUserViewSavedView(viewEntity, isOwner, hasUserViewResourceType)) {
                return {
                    Status: 'permission-denied',
                    Message: 'You do not have permission to view this saved view.',
                };
            }

            entity =
                (viewEntity.Entity ? md.EntityByName(viewEntity.Entity) : undefined) ??
                md.Entities.find((e) => UUIDsEqual(e.ID, viewEntity!.EntityID)) ??
                null;
        } else if (target.EntityName?.trim()) {
            entity = md.EntityByName(target.EntityName.trim()) ?? null;
        }

        if (!entity) {
            return {
                Status: 'not-found',
                Message: target.EntityName
                    ? `Entity "${target.EntityName}" could not be found.`
                    : 'Could not resolve the target entity for this view.',
            };
        }

        if (!canReadEntity(entity, currentUser)) {
            return {
                Status: 'permission-denied',
                Message: `You do not have permission to view ${entity.DisplayName || entity.Name}.`,
            };
        }

        const displayInfo = ExtractViewDisplayInfo(viewEntity, viewTypesById, entity, target.ViewTypeOverride);
        const activeMode: MobileViewDisplayMode = options.ModeOverride ?? displayInfo.InitialMode;
        const gridState = parseGridState(viewEntity);
        const flsUser = typeof entity.GetEffectiveDeniedReadFields === 'function' ? currentUser : undefined;
        const deniedSet =
            flsUser && typeof entity.GetEffectiveDeniedReadFields === 'function'
                ? new Set(Array.from(entity.GetEffectiveDeniedReadFields(flsUser)).map((n) => n.trim().toLowerCase()))
                : new Set<string>();

        const viewName =
            target.TitleOverride?.trim() || viewEntity?.Name?.trim() || entity.DisplayName || entity.Name;

        // ── CHART MODE: L0 Narrow-Field Projection (MJ#8653) + ChartSeriesEngine ──
        if (activeMode === 'chart') {
            const effectiveChartConfig = displayInfo.ChartConfig ?? InferFallbackChartConfig(entity, deniedSet);
            if (!effectiveChartConfig) {
                return {
                    Status: 'error',
                    Message: 'This entity does not have chartable category/value fields.',
                };
            }

            // Use the persisted raw chart config when present so MJ#8653 resolves exact required fields
            // (including secondaryValueField, seriesField, tooltipFields, OrderBy, DisplayConfig).
            const configForProjection: Record<string, unknown> = displayInfo.RawChartConfig ?? {
                chartType: effectiveChartConfig.ChartType,
                categoryField: effectiveChartConfig.CategoryField,
                valueField: effectiveChartConfig.ValueField,
                secondaryValueField: effectiveChartConfig.SecondaryValueField,
                secondaryOp: effectiveChartConfig.SecondaryOp,
                seriesField: effectiveChartConfig.SeriesField,
                op: effectiveChartConfig.Op,
            };

            const requiredFields = ResolveViewTypeRequiredFields(entity, 'ChartViewType', configForProjection, {
                OrderBy: viewEntity?.OrderByClause ?? null,
                User: flsUser,
            });

            // Fallback narrow field list if ResolveViewTypeRequiredFields returned null (e.g. partial config).
            const explicitFields =
                requiredFields && requiredFields.length > 0
                    ? requiredFields
                    : Array.from(
                          new Set(
                              [
                                  ...entity.PrimaryKeys.map((pk) => pk.Name),
                                  effectiveChartConfig.CategoryField,
                                  effectiveChartConfig.ValueField,
                                  effectiveChartConfig.SecondaryValueField,
                                  effectiveChartConfig.SeriesField,
                              ].filter((f): f is string => Boolean(f)),
                          ),
                      );

            const plan = ViewerQueryPlanner.Plan({
                EntityInfo: entity,
                User: flsUser,
                ViewEntity: viewEntity,
                ExplicitFields: explicitFields,
                ExtraFilter: target.ExtraFilter ?? null,
                MaxRows: MAX_CHART_AGGREGATION_ROWS,
                StartRow: 0,
            });

            const dataResult = await rv.RunView<ViewingRecord>(plan.DataParams, currentUser);
            if (!dataResult.Success) {
                const msg = dataResult.ErrorMessage ?? `Failed to load chart data for ${viewName}.`;
                if (IsPermissionDeniedMessage(msg)) {
                    return { Status: 'permission-denied', Message: msg };
                }
                return { Status: 'error', Message: msg };
            }

            const rawRecords = dataResult.Results ?? [];
            const projection = ChartSeriesEngine.Build(rawRecords, effectiveChartConfig, entity, flsUser);
            const serverTotal =
                typeof dataResult.TotalRowCount === 'number' && dataResult.TotalRowCount > 0
                    ? dataResult.TotalRowCount
                    : rawRecords.length;
            const truncated = serverTotal > rawRecords.length;

            const categoryFieldMeta = entity.Fields.find(
                (f) => f.Name.toLowerCase() === effectiveChartConfig.CategoryField.toLowerCase(),
            );

            return {
                Status: 'ok',
                ViewID: viewEntity?.ID ?? null,
                ViewName: viewName,
                Description: viewEntity?.Description?.trim() || null,
                EntityID: entity.ID,
                EntityName: entity.Name,
                EntityDisplayName: entity.DisplayNameOrName || entity.DisplayName || entity.Name,
                ActiveMode: 'chart',
                DefaultMode: displayInfo.InitialMode,
                ViewTypeLabel: displayInfo.ViewTypeLabel,
                HasChartConfig: displayInfo.ChartConfig !== null,
                ChartConfig: effectiveChartConfig,
                ChartProjection: projection,
                CategoryFieldSqlType: categoryFieldMeta?.Type ?? null,
                TruncatedCategoryCount: projection.TruncatedCategoryCount,
                ChartTitle: displayInfo.ChartTitle,
                ShowDataLabels: displayInfo.ShowDataLabels,
                ShowLegend: displayInfo.ShowLegend,
                PrimaryValueLabel: displayInfo.PrimaryValueLabel,
                SecondaryValueLabel: displayInfo.SecondaryValueLabel,
                ProjectedFields: plan.DataParams.Fields ?? explicitFields,
                Columns: [],
                Rows: [],
                TotalRowCount: serverTotal,
                LoadedRowCount: rawRecords.length,
                Truncated: truncated,
                HasMore: false,
                NextStartRow: rawRecords.length,
            };
        }

        // ── CARDS / TABLE MODE: Paginated ViewerQueryPlanner + FieldFormatterCore ──
        const pageSize = options.PageSize ?? DEFAULT_VIEW_PAGE_SIZE;
        const startRow = options.StartRow ?? 0;
        const maxCols = activeMode === 'table' ? MAX_TABLE_FIELDS : MAX_CARD_FIELDS;
        const titleField = primaryFieldForEntity(entity);
        const rawDisplayFields = resolveDisplayFields(entity, gridState, [], maxCols);
        const hostFields = Array.from(
            new Set([
                ...entity.PrimaryKeys.map((pk) => pk.Name),
                ...(titleField ? [titleField.Name] : []),
                ...rawDisplayFields.map((f) => f.Name),
            ]),
        );

        const plan = ViewerQueryPlanner.Plan({
            EntityInfo: entity,
            User: flsUser,
            ViewEntity: viewEntity,
            GridState: gridState,
            HostColumnFields: hostFields,
            ExtraFilter: target.ExtraFilter ?? null,
            MaxRows: pageSize,
            StartRow: startRow,
        });

        let dataResult: {
            Success: boolean;
            Results?: Record<string, unknown>[];
            ErrorMessage?: string;
            TotalRowCount?: number;
        };
        let totalRowCount: number | null = null;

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
            const msg = dataResult.ErrorMessage ?? `Failed to load ${viewName}.`;
            if (IsPermissionDeniedMessage(msg)) {
                return { Status: 'permission-denied', Message: msg };
            }
            return { Status: 'error', Message: msg };
        }

        const displayFields = resolveDisplayFields(entity, gridState, plan.OmittedFields, maxCols);
        const omittedLower = new Set(plan.OmittedFields.map((n) => n.toLowerCase()));
        const safeTitleField =
            titleField && !omittedLower.has(titleField.Name.toLowerCase()) ? titleField : displayFields[0];

        const rawRows = dataResult.Results ?? [];
        const columns: MobileViewColumn[] = displayFields.map((f) => ({
            Key: f.Name,
            Label: f.DisplayName || f.Name,
        }));

        const rows: MobileViewRecordRow[] = rawRows.map((row) => {
            const recordId =
                entity!.PrimaryKeys.length > 0 ? CompositeKey.FromEntityRecord(entity!, row).ToCompactURLSegment() : '';
            const title = safeTitleField ? formatCell(row[safeTitleField.Name], safeTitleField) : recordId || viewName;
            const fields = displayFields.map((field) => ({
                Key: field.Name,
                Label: field.DisplayName || field.Name,
                Value: formatCell(row[field.Name], field),
            }));
            const cells: Record<string, string> = {};
            for (const f of fields) {
                cells[f.Key] = f.Value;
            }
            const subtitle = fields
                .filter((f) => f.Key !== safeTitleField?.Name && f.Value !== '—')
                .slice(0, 3)
                .map((f) => f.Value)
                .join(' · ');

            return { RecordId: recordId, Title: title, Subtitle: subtitle, Cells: cells, Fields: fields };
        });

        const nextStartRow = startRow + rows.length;
        const hasMore = totalRowCount !== null ? nextStartRow < totalRowCount : rows.length >= pageSize;

        return {
            Status: 'ok',
            ViewID: viewEntity?.ID ?? null,
            ViewName: viewName,
            Description: viewEntity?.Description?.trim() || null,
            EntityID: entity.ID,
            EntityName: entity.Name,
            EntityDisplayName: entity.DisplayNameOrName || entity.DisplayName || entity.Name,
            ActiveMode: activeMode,
            DefaultMode: displayInfo.InitialMode,
            ViewTypeLabel: displayInfo.ViewTypeLabel,
            HasChartConfig: displayInfo.ChartConfig !== null,
            ChartConfig: displayInfo.ChartConfig,
            ChartProjection: null,
            ChartTitle: displayInfo.ChartTitle,
            ShowDataLabels: displayInfo.ShowDataLabels,
            ShowLegend: displayInfo.ShowLegend,
            PrimaryValueLabel: displayInfo.PrimaryValueLabel,
            SecondaryValueLabel: displayInfo.SecondaryValueLabel,
            ProjectedFields: plan.DataParams.Fields ?? null,
            Columns: columns,
            Rows: rows,
            TotalRowCount: totalRowCount ?? rows.length,
            LoadedRowCount: rows.length,
            Truncated: false,
            HasMore: hasMore,
            NextStartRow: nextStartRow,
        };
    } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (IsPermissionDeniedMessage(msg)) {
            return { Status: 'permission-denied', Message: msg };
        }
        return { Status: 'error', Message: msg };
    }
}
