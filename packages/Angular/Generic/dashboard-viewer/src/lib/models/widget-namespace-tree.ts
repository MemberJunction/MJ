/**
 * @fileoverview Pure hierarchical namespace tree builder and hybrid semantic search
 * adapter for Dashboard Widget Picker & Dashboard Studio Palette.
 *
 * Strictly L1/L2 framework-agnostic TypeScript: zero Angular Router, zero DOM,
 * zero hardcoded colors. Derives root-node icons, colors, and hover descriptions
 * from `MJ: Applications` metadata with clean FontAwesome fallbacks for known
 * namespace segments.
 */

import type { EntitySearchResult, IMetadataProvider, IRunViewProvider, SearchEntityParams } from '@memberjunction/core';
import { OrdinalCompare, UUIDMap, UUIDsEqual } from '@memberjunction/global';
import type { WidgetSurface } from '@memberjunction/interactive-component-types';
import type { WidgetDiscoveryMetadata } from '@memberjunction/dashboards-core';

/** Virtual root node key representing all parts in the tree. */
export const WIDGET_NAMESPACE_ALL_KEY = '__all__';

/** Virtual root key for built-in `Data & Views` parts (`Entity View`, `Saved Query`, `AI Artifact`, `Web Page`). */
export const WIDGET_NAMESPACE_DATA_VIEWS_KEY = '__data_views__';

/** Virtual root key for parts that have neither a `Namespace` nor an owning `ApplicationName`. */
export const WIDGET_NAMESPACE_CUSTOM_KEY = '__custom__';

/** Execution / part category displayed in the namespace browser. */
export type WidgetBrowserItemKind = 'compiled-angular' | 'runtime-spec' | 'data-view';

/** Built-in `Data & Views` part types offered alongside discovered components. */
export type WidgetBrowserBuiltInPartType = 'View' | 'Query' | 'Artifact' | 'WebURL';

/** Descriptor for one built-in `Data & Views` part item. */
export interface WidgetBrowserDataViewItem {
    PartTypeName: WidgetBrowserBuiltInPartType;
    Key: string;
    Title: string;
    Description: string;
    Icon: string;
    Category: string;
    AppKey: string;
    AppLabel: string;
    AppIcon: string;
}

/** Unified entry displayed in `<mj-widget-namespace-browser>` (either a discovered widget or a built-in Data & Views part). */
export interface WidgetBrowserEntry {
    Id: string;
    ComponentId: string | null;
    Kind: WidgetBrowserItemKind;
    Title: string;
    Name: string;
    Description: string;
    Namespace: string | null;
    Version: string | null;
    Icon: string;
    Category: string | null;
    ApplicationID: string | null;
    ApplicationName: string | null;
    ApplicationIcon: string | null;
    ApplicationColor: string | null;
    SupportedSurfaces: readonly WidgetSurface[];
    DefaultColSpan: number;
    DefaultRowSpan: number;
    Widget?: WidgetDiscoveryMetadata;
    DataView?: WidgetBrowserDataViewItem;
}

/** Grouping strategy for the namespace tree sidebar. */
export type WidgetNamespaceGroupMode = 'namespace' | 'app';

/** Options for {@link ParseComponentNamespacePath}. */
export interface ParseNamespacePathOptions {
    /** When true (default), folds redundant trailing `/Widgets` segments (when path has 2+ segments) without mutating raw DB values. */
    FoldTrailingWidgets?: boolean;
    /** Optional fallback owning application name when `Namespace` is blank/null. */
    FallbackApplicationName?: string | null;
    /** Optional fallback category when `Namespace` is blank/null. */
    FallbackCategory?: string | null;
    /** Marks built-in `Data & Views` entries so they resolve to the virtual `Data & Views` root. */
    IsBuiltInDataView?: boolean;
}

/** Result of parsing a component's `Namespace` into display segments and case-insensitive keys. */
export interface ParsedNamespacePath {
    RawNamespace: string | null;
    Segments: string[];
    Keys: string[];
    FoldedTrailingWidgets: boolean;
    UsedFallback: 'none' | 'data-views' | 'application' | 'category' | 'custom';
}

/** Minimal `MJ: Applications` metadata shape used to enrich root tree nodes with real icons, colors, and hover descriptions. */
export interface WidgetNamespaceApplicationMeta {
    ID?: string | null;
    Name: string;
    Icon?: string | null;
    Color?: string | null;
    Description?: string | null;
}

/** Options for {@link BuildWidgetNamespaceTree}. */
export interface BuildWidgetNamespaceTreeOptions {
    GroupBy?: WidgetNamespaceGroupMode;
    FoldTrailingWidgets?: boolean;
    Applications?: readonly WidgetNamespaceApplicationMeta[];
}

/** One node in the hierarchical widget namespace tree. */
export interface WidgetNamespaceTreeNode {
    Key: string;
    Label: string;
    Path: string[];
    KeyPath: string[];
    Depth: number;
    Icon: string;
    Color: string | null;
    Description: string | null;
    DirectItems: WidgetBrowserEntry[];
    TotalCount: number;
    Children: WidgetNamespaceTreeNode[];
    HasChildren: boolean;
}

/** How a search result matched the user's query. */
export type WidgetSearchMatchType = 'lexical' | 'semantic' | 'hybrid';

/** Scoring metadata attached to a matched entry during search. */
export interface WidgetSearchMatchMeta {
    MatchType: WidgetSearchMatchType;
    Score: number;
    SemanticScore?: number;
    LexicalScore?: number;
}

/** Options for {@link RunHybridWidgetSearch}. */
export interface HybridWidgetSearchOptions {
    Provider?: IMetadataProvider | null;
    TopK?: number;
    MinSemanticScore?: number;
    EnableSemantic?: boolean;
}

/** Outcome of local or hybrid widget search. */
export interface HybridWidgetSearchResult {
    Entries: WidgetBrowserEntry[];
    MatchMap: ReadonlyMap<string, WidgetSearchMatchMeta>;
    SemanticHitCount: number;
    LexicalHitCount: number;
    UsedRemoteSemantic: boolean;
    FallbackReason: 'none' | 'disabled' | 'no-provider' | 'empty-query' | 'provider-error' | 'no-remote-hits';
}

/** Default number of candidate records requested from `Provider.SearchEntity('MJ: Components')` before intersecting with discovered widgets. */
export const DEFAULT_HYBRID_SEARCH_TOP_K = 50; // Covers typical widget catalogs while staying well under GraphQL response limits

/** Default minimum cosine similarity floor applied to `EntitySearchResult.components.semantic` in hybrid mode. */
export const DEFAULT_HYBRID_MIN_SEMANTIC_SCORE = 0.35; // Balances natural-language intent recall with precision for short widget descriptions

const DEFAULT_DATA_VIEW_COL_SPAN = 6; // Built-in Data & Views parts default to half-width on a 12-column grid
const DEFAULT_DATA_VIEW_ROW_SPAN = 2; // Standard compact card height
const DEFAULT_WIDGET_COL_SPAN = 4; // Fallback colSpan when metadata omits DefaultColSpan
const DEFAULT_WIDGET_ROW_SPAN = 2; // Fallback rowSpan when metadata omits DefaultRowSpan
const HYBRID_LEXICAL_WEIGHT = 1.0; // Equal lexical baseline in Provider.SearchEntity RRF blend
const HYBRID_SEMANTIC_WEIGHT = 1.5; // Modest boost for natural-language semantic intent matches
const SCORE_HYBRID_BONUS = 200; // Ensures entries matching both lexical and semantic rank first
const SCORE_EXACT_TITLE_PREFIX = 140; // Exact title prefix match ranks above broad substring matches
const SCORE_TITLE_CONTAINS = 110; // Title substring match ranks above namespace/description matches
const SCORE_NAMESPACE_OR_APP = 85; // Namespace, app, or category match ranks above body-only matches
const SCORE_DESCRIPTION_MATCH = 60; // Description-only lexical match
const SCORE_SEMANTIC_MULTIPLIER = 120; // Scales 0..1 semantic similarity onto comparable lexical score range

const ALL_SURFACES: readonly WidgetSurface[] = ['dashboard', 'home', 'tray', 'desktop-widget', 'companion'];

const KNOWN_ACRONYMS: Readonly<Record<string, string>> = {
    ai: 'AI',
    api: 'API',
    ats: 'ATS',
    bi: 'BI',
    crm: 'CRM',
    csv: 'CSV',
    erp: 'ERP',
    'fp&a': 'FP&A',
    hr: 'HR',
    id: 'ID',
    kpi: 'KPI',
    mcp: 'MCP',
    mj: 'MJ',
    sql: 'SQL',
    ui: 'UI',
    url: 'URL',
    ux: 'UX',
};

const SEGMENT_ICON_MAP: Readonly<Record<string, string>> = {
    [WIDGET_NAMESPACE_ALL_KEY]: 'fa-solid fa-cubes',
    [WIDGET_NAMESPACE_DATA_VIEWS_KEY]: 'fa-solid fa-table-columns',
    [WIDGET_NAMESPACE_CUSTOM_KEY]: 'fa-solid fa-puzzle-piece',
    'data & views': 'fa-solid fa-table-columns',
    custom: 'fa-solid fa-puzzle-piece',
    mj: 'fa-solid fa-cubes',
    analytics: 'fa-solid fa-chart-line',
    charts: 'fa-solid fa-chart-column',
    dashboards: 'fa-solid fa-gauge-high',
    dashboard: 'fa-solid fa-gauge-high',
    reports: 'fa-solid fa-file-lines',
    report: 'fa-solid fa-file-lines',
    widgets: 'fa-solid fa-puzzle-piece',
    'kpi-cards': 'fa-solid fa-square-poll-vertical',
    'kpi cards': 'fa-solid fa-square-poll-vertical',
    kpi: 'fa-solid fa-square-poll-vertical',
    finance: 'fa-solid fa-coins',
    revenue: 'fa-solid fa-sack-dollar',
    crm: 'fa-solid fa-handshake',
    sales: 'fa-solid fa-chart-line',
    ai: 'fa-solid fa-wand-magic-sparkles',
    generic: 'fa-solid fa-shapes',
    ui: 'fa-solid fa-window-maximize',
    export: 'fa-solid fa-file-export',
    membership: 'fa-solid fa-users',
    events: 'fa-solid fa-calendar-days',
    home: 'fa-solid fa-house',
    admin: 'fa-solid fa-shield-halved',
    actions: 'fa-solid fa-bolt',
    scheduling: 'fa-solid fa-clock',
    meet: 'fa-solid fa-video',
    webstudio: 'fa-solid fa-globe',
    dataexplorer: 'fa-solid fa-database',
    bizapps: 'fa-solid fa-briefcase',
    components: 'fa-solid fa-cubes',
};

interface MutableTreeNode {
    Key: string;
    Label: string;
    Path: string[];
    KeyPath: string[];
    Depth: number;
    Icon: string | null;
    Color: string | null;
    Description: string | null;
    DirectItems: WidgetBrowserEntry[];
    Children: Map<string, MutableTreeNode>;
}

interface SearchEntityProviderLike {
    SearchEntity: IRunViewProvider['SearchEntity'];
    CurrentUser?: IMetadataProvider['CurrentUser'];
}

/** Linear-time replacement for `[label](url)` → `label` (avoids polynomial regex backtracking). */
function stripMarkdownLinks(input: string): string {
    let result = '';
    let cursor = 0;
    while (cursor < input.length) {
        const openBracket = input.indexOf('[', cursor);
        if (openBracket === -1) {
            result += input.slice(cursor);
            break;
        }
        const closeBracket = input.indexOf(']', openBracket + 1);
        if (closeBracket === -1) {
            result += input.slice(cursor);
            break;
        }
        if (closeBracket === openBracket + 1 || input[closeBracket + 1] !== '(') {
            result += input.slice(cursor, openBracket + 1);
            cursor = openBracket + 1;
            continue;
        }
        const closeParen = input.indexOf(')', closeBracket + 2);
        if (closeParen === -1) {
            result += input.slice(cursor);
            break;
        }
        if (closeParen === closeBracket + 2) {
            result += input.slice(cursor, closeBracket + 2);
            cursor = closeBracket + 2;
            continue;
        }
        result += input.slice(cursor, openBracket) + input.slice(openBracket + 1, closeBracket);
        cursor = closeParen + 1;
    }
    return result;
}

/**
 * Strips basic inline Markdown tokens (`**bold**`, `` `code` ``, `[label](url)`, headings)
 * so card descriptions stay clean plain text across Home, DashboardEditor, and Studio.
 */
export function StripWidgetDescriptionMarkdown(raw: string | null | undefined): string {
    if (!raw) return '';
    return stripMarkdownLinks(raw)
        .replace(/`([^`]+)`/g, '$1')
        .replace(/\*\*([^*]+)\*\*/g, '$1')
        .replace(/__([^_]+)__/g, '$1')
        .replace(/\*([^*]+)\*/g, '$1')
        .replace(/^#+\s+/gm, '')
        .replace(/\s+/g, ' ')
        .trim();
}

/**
 * Converts discovered widgets and optional built-in `Data & Views` items into a uniform
 * {@link WidgetBrowserEntry} list for tree building and hybrid search.
 */
export function BuildWidgetBrowserEntries(
    widgets: readonly WidgetDiscoveryMetadata[],
    dataViews: readonly WidgetBrowserDataViewItem[] = [],
): WidgetBrowserEntry[] {
    const entries: WidgetBrowserEntry[] = [];

    for (const dv of dataViews) {
        entries.push({
            Id: dv.Key,
            ComponentId: null,
            Kind: 'data-view',
            Title: dv.Title,
            Name: dv.PartTypeName,
            Description: StripWidgetDescriptionMarkdown(dv.Description),
            Namespace: null,
            Version: null,
            Icon: dv.Icon || 'fa-solid fa-table-columns',
            Category: dv.Category || null,
            ApplicationID: null,
            ApplicationName: dv.AppLabel || 'Data & Views',
            ApplicationIcon: dv.AppIcon || 'fa-solid fa-table-columns',
            ApplicationColor: null,
            SupportedSurfaces: ALL_SURFACES,
            DefaultColSpan: DEFAULT_DATA_VIEW_COL_SPAN,
            DefaultRowSpan: DEFAULT_DATA_VIEW_ROW_SPAN,
            DataView: dv,
        });
    }

    for (const w of widgets) {
        entries.push({
            Id: w.WidgetId,
            ComponentId: w.ComponentID?.trim() || null,
            Kind: w.Kind,
            Title: w.Title || w.Name,
            Name: w.Name,
            Description: StripWidgetDescriptionMarkdown(w.Description),
            Namespace: w.Namespace?.trim() || null,
            Version: w.Version?.trim() || null,
            Icon: w.Icon?.trim() || (w.Kind === 'compiled-angular' ? 'fa-solid fa-puzzle-piece' : 'fa-solid fa-cubes'),
            Category: w.Category?.trim() || null,
            ApplicationID: w.ApplicationID?.trim() || null,
            ApplicationName: w.ApplicationName?.trim() || null,
            ApplicationIcon: w.ApplicationIcon?.trim() || null,
            ApplicationColor: w.ApplicationColor?.trim() || null,
            SupportedSurfaces: w.SupportedSurfaces.length > 0 ? w.SupportedSurfaces : ['dashboard', 'home'],
            DefaultColSpan: w.DefaultColSpan ?? DEFAULT_WIDGET_COL_SPAN,
            DefaultRowSpan: w.DefaultRowSpan ?? DEFAULT_WIDGET_ROW_SPAN,
            Widget: w,
        });
    }

    return entries;
}

/**
 * Formats one namespace path segment for display without altering raw DB keys.
 * Preserves existing PascalCase/mixed-case identifiers (`WebStudio`, `FP&A`, `DataExplorer`),
 * while title-casing all-lowercase or kebab-case segments (`analytics` → `Analytics`, `kpi-cards` → `KPI Cards`).
 */
export function FormatNamespaceSegmentLabel(segment: string): string {
    const trimmed = segment.trim();
    if (!trimmed) return '';

    const exactAcronym = KNOWN_ACRONYMS[trimmed.toLowerCase()];
    if (exactAcronym) return exactAcronym;

    // Preserve intentionally mixed-case identifiers (e.g., DataExplorer, WebStudio, TasksGitHub, FP&A)
    const hasUpper = /[A-Z]/.test(trimmed);
    const hasLower = /[a-z]/.test(trimmed);
    if (hasUpper && hasLower) {
        return trimmed;
    }
    if (hasUpper && !hasLower && !trimmed.includes('-') && !trimmed.includes('_')) {
        return trimmed;
    }

    // All-lowercase or hyphen/underscore delimited segment -> Title Case words with acronym awareness
    return trimmed
        .split(/[-_\s]+/)
        .filter(Boolean)
        .map(word => {
            const acronym = KNOWN_ACRONYMS[word.toLowerCase()];
            if (acronym) return acronym;
            return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
        })
        .join(' ');
}

/**
 * Parses a component's `/` delimited `Namespace` into canonical display segments and
 * case-insensitive keys, optionally folding redundant trailing `/Widgets` segments and
 * falling back cleanly to `Data & Views`, `ApplicationName`, `Category`, or `Custom`.
 */
export function ParseComponentNamespacePath(
    ns: string | null | undefined,
    options: ParseNamespacePathOptions = {},
): ParsedNamespacePath {
    const foldTrailingWidgets = options.FoldTrailingWidgets !== false;
    const rawNamespace = ns?.trim() || null;

    if (options.IsBuiltInDataView) {
        return {
            RawNamespace: rawNamespace,
            Segments: ['Data & Views'],
            Keys: [WIDGET_NAMESPACE_DATA_VIEWS_KEY],
            FoldedTrailingWidgets: false,
            UsedFallback: 'data-views',
        };
    }

    const rawSegments = rawNamespace
        ? rawNamespace.split('/').map(seg => seg.trim()).filter(Boolean)
        : [];

    if (rawSegments.length === 0) {
        return buildFallbackNamespacePath(rawNamespace, options);
    }

    let foldedTrailingWidgets = false;
    const workingSegments = [...rawSegments];
    if (
        foldTrailingWidgets
        && workingSegments.length >= 2
        && workingSegments[workingSegments.length - 1].toLowerCase() === 'widgets'
    ) {
        workingSegments.pop();
        foldedTrailingWidgets = true;
    }

    const segments = workingSegments.map(FormatNamespaceSegmentLabel);
    const keys = workingSegments.map(normalizeSegmentKey);

    return {
        RawNamespace: rawNamespace,
        Segments: segments,
        Keys: keys,
        FoldedTrailingWidgets: foldedTrailingWidgets,
        UsedFallback: 'none',
    };
}

function buildFallbackNamespacePath(
    rawNamespace: string | null,
    options: ParseNamespacePathOptions,
): ParsedNamespacePath {
    const appName = options.FallbackApplicationName?.trim();
    const category = options.FallbackCategory?.trim();

    if (appName) {
        const segments = category ? [appName, FormatNamespaceSegmentLabel(category)] : [appName];
        const keys = segments.map(normalizeSegmentKey);
        return {
            RawNamespace: rawNamespace,
            Segments: segments,
            Keys: keys,
            FoldedTrailingWidgets: false,
            UsedFallback: 'application',
        };
    }

    if (category) {
        const catLabel = FormatNamespaceSegmentLabel(category);
        return {
            RawNamespace: rawNamespace,
            Segments: ['Custom', catLabel],
            Keys: [WIDGET_NAMESPACE_CUSTOM_KEY, normalizeSegmentKey(category)],
            FoldedTrailingWidgets: false,
            UsedFallback: 'category',
        };
    }

    return {
        RawNamespace: rawNamespace,
        Segments: ['Custom'],
        Keys: [WIDGET_NAMESPACE_CUSTOM_KEY],
        FoldedTrailingWidgets: false,
        UsedFallback: 'custom',
    };
}

function normalizeSegmentKey(segment: string): string {
    return segment.trim().toLowerCase();
}

function normalizeAppMatchKey(name: string): string {
    return name.trim().toLowerCase().replace(/[^a-z0-9&]+/g, '');
}

/**
 * Builds a sorted, rollup-counted hierarchical tree of widgets supporting both
 * `'namespace'` and `'app'` grouping modes.
 *
 * Root nodes inherit `Icon`, `Color`, and hover `Description` from `MJ: Applications`
 * (via `options.Applications` and entry `Application*` metadata), falling back to a
 * curated FontAwesome icon map for well-known segments (`Analytics`, `Charts`, `Dashboards`,
 * `Reports`, etc.).
 */
export function BuildWidgetNamespaceTree(
    entries: readonly WidgetBrowserEntry[],
    options: BuildWidgetNamespaceTreeOptions = {},
): WidgetNamespaceTreeNode {
    const groupBy: WidgetNamespaceGroupMode = options.GroupBy ?? 'namespace';
    const foldTrailingWidgets = options.FoldTrailingWidgets !== false;
    const appLookup = buildApplicationLookup(options.Applications ?? [], entries);

    const root: MutableTreeNode = {
        Key: WIDGET_NAMESPACE_ALL_KEY,
        Label: 'All Parts',
        Path: [],
        KeyPath: [],
        Depth: 0,
        Icon: SEGMENT_ICON_MAP[WIDGET_NAMESPACE_ALL_KEY],
        Color: null,
        Description: 'All available dashboard parts and widgets',
        DirectItems: [],
        Children: new Map<string, MutableTreeNode>(),
    };

    for (const entry of entries) {
        const resolved = resolvePathForGrouping(entry, groupBy, foldTrailingWidgets);
        insertEntryIntoTree(root, entry, resolved.Segments, resolved.Keys, appLookup);
    }

    return finalizeTreeNode(root);
}

interface ApplicationLookupIndex {
    ById: UUIDMap<WidgetNamespaceApplicationMeta>;
    ByNormalizedName: Map<string, WidgetNamespaceApplicationMeta>;
}

function buildApplicationLookup(
    applications: readonly WidgetNamespaceApplicationMeta[],
    entries: readonly WidgetBrowserEntry[],
): ApplicationLookupIndex {
    const byId = new UUIDMap<WidgetNamespaceApplicationMeta>();
    const byNormalizedName = new Map<string, WidgetNamespaceApplicationMeta>();

    for (const app of applications) {
        const cleanName = app.Name?.trim();
        if (!cleanName) continue;
        const normalized: WidgetNamespaceApplicationMeta = {
            ID: app.ID?.trim() || null,
            Name: cleanName,
            Icon: app.Icon?.trim() || null,
            Color: app.Color?.trim() || null,
            Description: app.Description?.trim() || null,
        };
        if (normalized.ID) {
            byId.Set(normalized.ID, normalized);
        }
        byNormalizedName.set(normalizeAppMatchKey(cleanName), normalized);
    }

    // Backfill icon/color from entry metadata when caller did not pass Applications array
    for (const entry of entries) {
        if (entry.Kind === 'data-view') continue;
        const appName = entry.ApplicationName?.trim();
        const appId = entry.ApplicationID?.trim();
        if (!appName && !appId) continue;

        const existingById = appId ? byId.Get(appId) : undefined;
        const existingByName = appName ? byNormalizedName.get(normalizeAppMatchKey(appName)) : undefined;
        const existing = existingById ?? existingByName;
        if (existing) {
            if (!existing.Icon && entry.ApplicationIcon) existing.Icon = entry.ApplicationIcon;
            if (!existing.Color && entry.ApplicationColor) existing.Color = entry.ApplicationColor;
            continue;
        }

        if (appName) {
            const derived: WidgetNamespaceApplicationMeta = {
                ID: appId || null,
                Name: appName,
                Icon: entry.ApplicationIcon || null,
                Color: entry.ApplicationColor || null,
                Description: null,
            };
            if (appId) byId.Set(appId, derived);
            byNormalizedName.set(normalizeAppMatchKey(appName), derived);
        }
    }

    return { ById: byId, ByNormalizedName: byNormalizedName };
}

function resolvePathForGrouping(
    entry: WidgetBrowserEntry,
    groupBy: WidgetNamespaceGroupMode,
    foldTrailingWidgets: boolean,
): { Segments: string[]; Keys: string[] } {
    if (entry.Kind === 'data-view') {
        return {
            Segments: ['Data & Views'],
            Keys: [WIDGET_NAMESPACE_DATA_VIEWS_KEY],
        };
    }

    const parsedNs = ParseComponentNamespacePath(entry.Namespace, {
        FoldTrailingWidgets: foldTrailingWidgets,
        FallbackApplicationName: entry.ApplicationName,
        FallbackCategory: entry.Category,
        IsBuiltInDataView: false,
    });

    if (groupBy === 'namespace') {
        return { Segments: parsedNs.Segments, Keys: parsedNs.Keys };
    }

    // 'app' mode: root by ApplicationName (or Custom), then nest sub-namespace segments
    const appName = entry.ApplicationName?.trim();
    if (!appName) {
        if (parsedNs.UsedFallback === 'none') {
            return {
                Segments: ['Custom', ...parsedNs.Segments],
                Keys: [WIDGET_NAMESPACE_CUSTOM_KEY, ...parsedNs.Keys],
            };
        }
        return { Segments: parsedNs.Segments, Keys: parsedNs.Keys };
    }

    const appKey = normalizeSegmentKey(appName);
    if (parsedNs.UsedFallback !== 'none') {
        return { Segments: parsedNs.Segments, Keys: parsedNs.Keys };
    }

    // Avoid redundant App -> App nesting (e.g., Tasks -> Tasks/Widgets folds to Tasks)
    const appCompact = normalizeAppMatchKey(appName);
    const subSegments: string[] = [];
    const subKeys: string[] = [];
    for (let i = 0; i < parsedNs.Segments.length; i++) {
        const seg = parsedNs.Segments[i];
        const key = parsedNs.Keys[i];
        if (i === 0 && normalizeAppMatchKey(seg) === appCompact) {
            continue;
        }
        // Also collapse `MJ/<AppName>` when the second segment duplicates the app name
        if (i === 0 && key === 'mj' && parsedNs.Segments.length >= 2 && normalizeAppMatchKey(parsedNs.Segments[1]) === appCompact) {
            i++; // skip both MJ and the duplicated app segment
            continue;
        }
        subSegments.push(seg);
        subKeys.push(key);
    }

    return {
        Segments: [appName, ...subSegments],
        Keys: [appKey, ...subKeys],
    };
}

function insertEntryIntoTree(
    root: MutableTreeNode,
    entry: WidgetBrowserEntry,
    segments: readonly string[],
    keys: readonly string[],
    appLookup: ApplicationLookupIndex,
): void {
    let cursor = root;

    for (let i = 0; i < segments.length; i++) {
        const segLabel = segments[i];
        const segKey = keys[i];
        let child = cursor.Children.get(segKey);

        if (!child) {
            const keyPath = [...cursor.KeyPath, segKey];
            const path = [...cursor.Path, segLabel];
            const appMeta = i === 0 ? matchApplicationMeta(segLabel, entry, appLookup) : null;
            child = {
                Key: keyPath.join('/'),
                Label: appMeta?.Name && normalizeAppMatchKey(appMeta.Name) === normalizeAppMatchKey(segLabel)
                    ? appMeta.Name
                    : segLabel,
                Path: path,
                KeyPath: keyPath,
                Depth: i + 1,
                Icon: resolveNodeIcon(segKey, segLabel, appMeta),
                Color: appMeta?.Color ?? null,
                Description: resolveNodeDescription(segKey, appMeta),
                DirectItems: [],
                Children: new Map<string, MutableTreeNode>(),
            };
            cursor.Children.set(segKey, child);
        } else if (i === 0) {
            // Enrich existing root node if a subsequent entry carries richer Application metadata
            const appMeta = matchApplicationMeta(segLabel, entry, appLookup);
            if (appMeta) {
                if (!child.Color && appMeta.Color) child.Color = appMeta.Color;
                if (!child.Description && appMeta.Description) child.Description = appMeta.Description;
                if (appMeta.Icon && (!child.Icon || child.Icon === 'fa-solid fa-folder')) {
                    child.Icon = appMeta.Icon;
                }
            }
        }

        cursor = child;
    }

    cursor.DirectItems.push(entry);
}

function matchApplicationMeta(
    segmentLabel: string,
    entry: WidgetBrowserEntry,
    appLookup: ApplicationLookupIndex,
): WidgetNamespaceApplicationMeta | null {
    if (segmentLabel === 'Data & Views' || segmentLabel === 'Custom') {
        return null;
    }

    const compactSegment = normalizeAppMatchKey(segmentLabel);

    // 1. Direct match by segment name against MJ: Applications (handles `Orders/Widgets` -> `Orders`, `FP&A/Widgets` -> `FP&A`, `ContactCenter/Widgets` -> `Contact Center`)
    const byName = appLookup.ByNormalizedName.get(compactSegment);
    if (byName) return byName;

    // 2. Match via entry's ApplicationID ONLY when the segment isn't a shared umbrella root like `MJ` or `BizApps`
    if (entry.ApplicationID && compactSegment !== 'mj' && compactSegment !== 'bizapps' && compactSegment !== 'generic') {
        const byId = appLookup.ById.Get(entry.ApplicationID);
        if (byId && (!entry.ApplicationName || normalizeAppMatchKey(byId.Name) === compactSegment || compactSegment.includes(normalizeAppMatchKey(byId.Name)))) {
            return byId;
        }
    }

    return null;
}

function resolveNodeIcon(
    segKey: string,
    segLabel: string,
    appMeta: WidgetNamespaceApplicationMeta | null,
): string {
    if (appMeta?.Icon?.trim()) {
        return appMeta.Icon.trim();
    }
    return SEGMENT_ICON_MAP[segKey]
        ?? SEGMENT_ICON_MAP[segLabel.toLowerCase()]
        ?? SEGMENT_ICON_MAP[normalizeAppMatchKey(segLabel)]
        ?? 'fa-solid fa-folder';
}

function resolveNodeDescription(
    segKey: string,
    appMeta: WidgetNamespaceApplicationMeta | null,
): string | null {
    if (appMeta?.Description?.trim()) {
        return appMeta.Description.trim();
    }
    if (segKey === WIDGET_NAMESPACE_DATA_VIEWS_KEY) {
        return 'Built-in Entity Views, Saved Queries, AI Artifacts, and Web Pages';
    }
    if (segKey === WIDGET_NAMESPACE_CUSTOM_KEY) {
        return 'Custom components not assigned to a specific application';
    }
    return null;
}

function finalizeTreeNode(node: MutableTreeNode): WidgetNamespaceTreeNode {
    const finalizedChildren = Array.from(node.Children.values())
        .map(finalizeTreeNode)
        .sort(compareSiblingNodes);

    const directItems = node.Key === WIDGET_NAMESPACE_DATA_VIEWS_KEY
        ? [...node.DirectItems]
        : [...node.DirectItems].sort((a, b) =>
            OrdinalCompare(a.Title.toLowerCase(), b.Title.toLowerCase())
            || OrdinalCompare(a.Id.toLowerCase(), b.Id.toLowerCase()),
        );

    const childTotal = finalizedChildren.reduce((sum, ch) => sum + ch.TotalCount, 0);

    return {
        Key: node.Key,
        Label: node.Label,
        Path: node.Path,
        KeyPath: node.KeyPath,
        Depth: node.Depth,
        Icon: node.Icon ?? 'fa-solid fa-folder',
        Color: node.Color,
        Description: node.Description,
        DirectItems: directItems,
        TotalCount: directItems.length + childTotal,
        Children: finalizedChildren,
        HasChildren: finalizedChildren.length > 0,
    };
}

function compareSiblingNodes(a: WidgetNamespaceTreeNode, b: WidgetNamespaceTreeNode): number {
    const rankOf = (node: WidgetNamespaceTreeNode): number => {
        if (node.Key === WIDGET_NAMESPACE_DATA_VIEWS_KEY) return 0;
        if (node.Key === 'mj') return 1;
        if (node.Key === WIDGET_NAMESPACE_CUSTOM_KEY) return 3;
        return 2;
    };
    const rankDiff = rankOf(a) - rankOf(b);
    if (rankDiff !== 0) return rankDiff;
    return OrdinalCompare(a.Label.toLowerCase(), b.Label.toLowerCase());
}

/** Finds a node in the namespace tree by its normalized `Key` (or returns `root` for `WIDGET_NAMESPACE_ALL_KEY`). */
export function FindNamespaceTreeNode(
    root: WidgetNamespaceTreeNode,
    key: string,
): WidgetNamespaceTreeNode | null {
    if (!key || key === WIDGET_NAMESPACE_ALL_KEY) return root;
    const queue: WidgetNamespaceTreeNode[] = [...root.Children];
    while (queue.length > 0) {
        const cur = queue.shift()!;
        if (cur.Key === key) return cur;
        for (const ch of cur.Children) {
            queue.push(ch);
        }
    }
    return null;
}

/** Returns all entries contained directly on `node` and across all of its descendants. */
export function CollectNamespaceTreeEntries(node: WidgetNamespaceTreeNode): WidgetBrowserEntry[] {
    const acc: WidgetBrowserEntry[] = [...node.DirectItems];
    for (const child of node.Children) {
        acc.push(...CollectNamespaceTreeEntries(child));
    }
    return acc;
}

/** Returns the breadcrumb trail from `root` down to the node identified by `selectedKey`. */
export function BuildNamespaceBreadcrumbs(
    root: WidgetNamespaceTreeNode,
    selectedKey: string,
): WidgetNamespaceTreeNode[] {
    const trail: WidgetNamespaceTreeNode[] = [root];
    if (!selectedKey || selectedKey === WIDGET_NAMESPACE_ALL_KEY) return trail;

    let current = root;
    const parts = selectedKey.split('/');
    let prefix = '';
    for (const part of parts) {
        prefix = prefix ? `${prefix}/${part}` : part;
        const next = current.Children.find(ch => ch.Key === prefix);
        if (!next) break;
        trail.push(next);
        current = next;
    }
    return trail;
}

/** Flattens currently visible tree nodes in visual top-to-bottom order for ARIA keyboard roving focus. */
export function FlattenVisibleTreeNodes(
    root: WidgetNamespaceTreeNode,
    expandedKeys: ReadonlySet<string>,
    expandAll = false,
): WidgetNamespaceTreeNode[] {
    const flat: WidgetNamespaceTreeNode[] = [];
    const visit = (node: WidgetNamespaceTreeNode): void => {
        flat.push(node);
        const isOpen = node.Key === WIDGET_NAMESPACE_ALL_KEY || expandAll || expandedKeys.has(node.Key);
        if (node.HasChildren && isOpen) {
            for (const child of node.Children) {
                visit(child);
            }
        }
    };
    visit(root);
    return flat;
}

/**
 * Instant 0ms local lexical filter & relevance scorer across `Title`, `Name`,
 * `Namespace`, `ApplicationName`, `Category`, `SupportedSurfaces`, and `Description`.
 */
export function FilterEntriesLocally(
    entries: readonly WidgetBrowserEntry[],
    query: string,
): { Entries: WidgetBrowserEntry[]; MatchMap: Map<string, WidgetSearchMatchMeta> } {
    const normalized = query.trim().toLowerCase();
    const matchMap = new Map<string, WidgetSearchMatchMeta>();
    if (!normalized) {
        return { Entries: [...entries], MatchMap: matchMap };
    }

    const tokens = normalized.split(/\s+/).filter(Boolean);
    const scored: Array<{ Entry: WidgetBrowserEntry; Score: number }> = [];

    for (const entry of entries) {
        const score = scoreLocalLexicalMatch(entry, normalized, tokens);
        if (score > 0) {
            scored.push({ Entry: entry, Score: score });
            matchMap.set(entry.Id, {
                MatchType: 'lexical',
                Score: score,
                LexicalScore: score,
            });
        }
    }

    scored.sort((a, b) =>
        b.Score - a.Score
        || OrdinalCompare(a.Entry.Title.toLowerCase(), b.Entry.Title.toLowerCase()),
    );

    return {
        Entries: scored.map(s => s.Entry),
        MatchMap: matchMap,
    };
}

function scoreLocalLexicalMatch(
    entry: WidgetBrowserEntry,
    fullQuery: string,
    tokens: readonly string[],
): number {
    const title = entry.Title.toLowerCase();
    const name = entry.Name.toLowerCase();
    const ns = (entry.Namespace ?? '').toLowerCase();
    const app = (entry.ApplicationName ?? 'custom').toLowerCase();
    const cat = (entry.Category ?? '').toLowerCase();
    const desc = entry.Description.toLowerCase();
    const kindToken = entry.Kind === 'compiled-angular'
        ? 'compiled angular'
        : entry.Kind === 'runtime-spec'
            ? `runtime ${entry.Widget?.Language ?? 'jsx'}`
            : 'built-in data views';
    const surfaces = entry.SupportedSurfaces.join(' ').toLowerCase();
    const haystack = `${title} ${name} ${ns} ${app} ${cat} ${desc} ${kindToken} ${surfaces}`;

    // Multi-word queries must match all tokens somewhere in the searchable fields
    if (!tokens.every(tok => haystack.includes(tok))) {
        return 0;
    }

    if (title.startsWith(fullQuery) || name.startsWith(fullQuery)) {
        return SCORE_EXACT_TITLE_PREFIX;
    }
    if (title.includes(fullQuery) || name.includes(fullQuery)) {
        return SCORE_TITLE_CONTAINS;
    }
    if (ns.includes(fullQuery) || app.includes(fullQuery) || cat.includes(fullQuery)) {
        return SCORE_NAMESPACE_OR_APP;
    }
    return SCORE_DESCRIPTION_MATCH;
}

/**
 * Pure hybrid merge that intersects `Provider.SearchEntity('MJ: Components')` results
 * against the already-authorized `entries` list (preserving `Published`, `Approved`,
 * `Type = 'Widget'`, surface, and application-access boundaries).
 *
 * Follows MJ's `semantic-entity-search.helper.ts` rule: in `hybrid` mode `score` is RRF
 * (not cosine 0–1), so callers pass `minScore: 0` to `SearchEntity` and apply
 * `minSemanticScore` here against `result.components.semantic`, while always keeping
 * lexical matches.
 */
export function MergeHybridWidgetSearchResults(
    entries: readonly WidgetBrowserEntry[],
    query: string,
    remoteResults: readonly EntitySearchResult[],
    minSemanticScore: number = DEFAULT_HYBRID_MIN_SEMANTIC_SCORE,
): HybridWidgetSearchResult {
    const trimmed = query.trim();
    if (!trimmed) {
        return {
            Entries: [...entries],
            MatchMap: new Map<string, WidgetSearchMatchMeta>(),
            SemanticHitCount: 0,
            LexicalHitCount: 0,
            UsedRemoteSemantic: false,
            FallbackReason: 'empty-query',
        };
    }

    const local = FilterEntriesLocally(entries, trimmed);
    const byComponentId = new UUIDMap<WidgetBrowserEntry>();
    for (const entry of entries) {
        if (entry.ComponentId) {
            byComponentId.Set(entry.ComponentId, entry);
        }
    }

    const mergedMap = new Map<string, WidgetSearchMatchMeta>(local.MatchMap);
    const entryById = new Map<string, WidgetBrowserEntry>();
    for (const entry of local.Entries) {
        entryById.set(entry.Id, entry);
    }

    let usedRemoteSemantic = false;

    for (const remote of remoteResults) {
        const matchedEntry = byComponentId.Get(remote.recordId);
        // Security/access boundary: ignore any recordId not present in the authorized discovered widget catalog
        if (!matchedEntry) continue;

        const semanticScore = remote.components?.semantic;
        const lexicalScore = remote.components?.lexical;
        const passesSemanticFloor = typeof semanticScore === 'number' && semanticScore >= minSemanticScore;
        const hasRemoteLexical = typeof lexicalScore === 'number' && lexicalScore > 0;
        const existingLocal = mergedMap.get(matchedEntry.Id);

        if (!passesSemanticFloor && !hasRemoteLexical && !existingLocal) {
            continue;
        }

        usedRemoteSemantic = true;
        entryById.set(matchedEntry.Id, matchedEntry);

        const isLexical = Boolean(existingLocal) || hasRemoteLexical;
        const isSemantic = passesSemanticFloor;
        const matchType: WidgetSearchMatchType = isLexical && isSemantic
            ? 'hybrid'
            : isSemantic
                ? 'semantic'
                : 'lexical';

        const baseLocalScore = existingLocal?.Score ?? (hasRemoteLexical ? SCORE_DESCRIPTION_MATCH : 0);
        const semanticContribution = passesSemanticFloor ? semanticScore * SCORE_SEMANTIC_MULTIPLIER : 0;
        const combinedScore = matchType === 'hybrid'
            ? SCORE_HYBRID_BONUS + baseLocalScore + semanticContribution
            : Math.max(baseLocalScore, semanticContribution);

        mergedMap.set(matchedEntry.Id, {
            MatchType: matchType,
            Score: combinedScore,
            ...(typeof semanticScore === 'number' ? { SemanticScore: semanticScore } : {}),
            ...(existingLocal?.LexicalScore !== undefined ? { LexicalScore: existingLocal.LexicalScore } : {}),
        });
    }

    const rankedEntries = Array.from(entryById.values()).sort((a, b) => {
        const sa = mergedMap.get(a.Id)?.Score ?? 0;
        const sb = mergedMap.get(b.Id)?.Score ?? 0;
        return sb - sa || OrdinalCompare(a.Title.toLowerCase(), b.Title.toLowerCase());
    });

    let semanticHitCount = 0;
    let lexicalHitCount = 0;
    for (const entry of rankedEntries) {
        const meta = mergedMap.get(entry.Id);
        if (!meta) continue;
        if (meta.MatchType === 'semantic' || meta.MatchType === 'hybrid') semanticHitCount++;
        if (meta.MatchType === 'lexical' || meta.MatchType === 'hybrid') lexicalHitCount++;
    }

    return {
        Entries: rankedEntries,
        MatchMap: mergedMap,
        SemanticHitCount: semanticHitCount,
        LexicalHitCount: lexicalHitCount,
        UsedRemoteSemantic: usedRemoteSemantic,
        FallbackReason: usedRemoteSemantic ? 'none' : 'no-remote-hits',
    };
}

/**
 * Executes hybrid semantic + lexical widget search using `Provider.SearchEntity('MJ: Components')`
 * with `minScore: 0` (per `semantic-entity-search.helper.ts`) and intersects results against
 * the authorized `entries` catalog. Falls back seamlessly to local lexical search when offline,
 * unindexed, or when semantic search is disabled.
 */
export async function RunHybridWidgetSearch(
    entries: readonly WidgetBrowserEntry[],
    query: string,
    options: HybridWidgetSearchOptions = {},
): Promise<HybridWidgetSearchResult> {
    const trimmed = query.trim();
    if (!trimmed) {
        return {
            Entries: [...entries],
            MatchMap: new Map<string, WidgetSearchMatchMeta>(),
            SemanticHitCount: 0,
            LexicalHitCount: 0,
            UsedRemoteSemantic: false,
            FallbackReason: 'empty-query',
        };
    }

    const local = FilterEntriesLocally(entries, trimmed);
    if (options.EnableSemantic === false) {
        return {
            Entries: local.Entries,
            MatchMap: local.MatchMap,
            SemanticHitCount: 0,
            LexicalHitCount: local.Entries.length,
            UsedRemoteSemantic: false,
            FallbackReason: 'disabled',
        };
    }

    const searchProvider = asSearchEntityProvider(options.Provider);
    if (!searchProvider) {
        return {
            Entries: local.Entries,
            MatchMap: local.MatchMap,
            SemanticHitCount: 0,
            LexicalHitCount: local.Entries.length,
            UsedRemoteSemantic: false,
            FallbackReason: 'no-provider',
        };
    }

    const searchParams: SearchEntityParams = {
        entityName: 'MJ: Components',
        searchText: trimmed,
        options: {
            mode: 'hybrid',
            topK: options.TopK ?? DEFAULT_HYBRID_SEARCH_TOP_K,
            minScore: 0, // Hybrid mode returns RRF scores (~1/rrfK); semantic cosine floor is applied post-intersection
            weights: {
                lexical: HYBRID_LEXICAL_WEIGHT,
                semantic: HYBRID_SEMANTIC_WEIGHT,
            },
            ...(searchProvider.CurrentUser ? { contextUser: searchProvider.CurrentUser } : {}),
        },
    };

    try {
        const remoteResults = await searchProvider.SearchEntity(searchParams);
        if (!Array.isArray(remoteResults) || remoteResults.length === 0) {
            return {
                Entries: local.Entries,
                MatchMap: local.MatchMap,
                SemanticHitCount: 0,
                LexicalHitCount: local.Entries.length,
                UsedRemoteSemantic: false,
                FallbackReason: 'no-remote-hits',
            };
        }
        return MergeHybridWidgetSearchResults(
            entries,
            trimmed,
            remoteResults,
            options.MinSemanticScore ?? DEFAULT_HYBRID_MIN_SEMANTIC_SCORE,
        );
    } catch {
        return {
            Entries: local.Entries,
            MatchMap: local.MatchMap,
            SemanticHitCount: 0,
            LexicalHitCount: local.Entries.length,
            UsedRemoteSemantic: false,
            FallbackReason: 'provider-error',
        };
    }
}

function asSearchEntityProvider(provider: IMetadataProvider | null | undefined): SearchEntityProviderLike | null {
    if (!provider || !('SearchEntity' in provider)) {
        return null;
    }
    const candidate = provider as IMetadataProvider & Partial<SearchEntityProviderLike>;
    return typeof candidate.SearchEntity === 'function'
        ? { SearchEntity: candidate.SearchEntity.bind(candidate), CurrentUser: candidate.CurrentUser }
        : null;
}

/** Checks whether a component entry matches a surface filter (`'all'` or a specific {@link WidgetSurface}). */
export function MatchesSurfaceFilter(
    entry: WidgetBrowserEntry,
    surfaceFilter: WidgetSurface | 'all',
): boolean {
    if (surfaceFilter === 'all') return true;
    return entry.SupportedSurfaces.includes(surfaceFilter);
}

/** Checks whether an entry matches an execution-mode filter (`'all' | WidgetBrowserItemKind`). */
export function MatchesKindFilter(
    entry: WidgetBrowserEntry,
    kindFilter: WidgetBrowserItemKind | 'all',
): boolean {
    if (kindFilter === 'all') return true;
    return entry.Kind === kindFilter;
}

/** Helper checking whether a widget ID matches any ID in a normalized lowercase set (supports case-insensitive UUIDs & widget IDs). */
export function IsWidgetIdInSet(widgetId: string, normalizedSet: ReadonlySet<string>): boolean {
    if (!widgetId) return false;
    return normalizedSet.has(widgetId.trim().toLowerCase());
}

/** Checks whether a candidate `ApplicationID` matches a target using case-insensitive UUID comparison. */
export function MatchesApplicationId(a: string | null | undefined, b: string | null | undefined): boolean {
    return UUIDsEqual(a, b);
}
