import type { OpenResourceCommand } from '@memberjunction/ai-core-plus';
import {
    CARD_GRID_MIN_COL_SPAN,
    ComputeReorderedPlacementIds,
    ComputeRowRebalanceColSpans,
    ComputeStartNewRowForDrop,
    CreateDefaultDashboardConfig,
    CreateDefaultGoldenLayoutConfig,
    DEFAULT_CARD_GRID_COL_SPAN,
    DEFAULT_CARD_GRID_COLUMNS,
    DEFAULT_CARD_GRID_GAP_PX,
    DEFAULT_CARD_GRID_ROW_SPAN,
    DEFAULT_DASHBOARD_SETTINGS,
    ExtractPanelsFromLayout,
    GeneratePanelId,
    InsertPanel,
    KindFromPartType,
    MovePanel,
    PANEL_PLACEMENTS,
    ParseDashboardConfig,
    PartTypeIdForKind,
    RemovePanelFromLayout,
    ResizePanel,
    SimplifyLayout,
    SnapColSpanFromRatio,
    ValidateCardGridLayout,
    type CardGridDropRowIntent,
    type CardGridLayoutConfig,
    type CardGridPlacement,
    type CardGridPlacementConfig,
    type CardGridWidgetRef,
    type DashboardConfig,
    type DashboardLayoutMode,
    type DashboardPanel,
    type DashboardSettings,
    type PanelConfig,
    type PanelPlacement,
    type PanelPosition,
    type ParsedDashboardPanelEntry,
    type SimplifiedLayoutNode,
} from '@memberjunction/dashboards-core';

/** Built-in dashboard part type names supported by Dashboard CoreActions. */
export type DashboardActionPartTypeName = 'View' | 'Query' | 'Artifact' | 'WebURL' | 'Component';

/** Canonical list of supported dashboard part types. */
export const DASHBOARD_ACTION_PART_TYPES: readonly DashboardActionPartTypeName[] = [
    'View',
    'Query',
    'Artifact',
    'WebURL',
    'Component',
];

/** Source kinds searchable by `Search Dashboard Sources`. */
export type DashboardSourceKind = 'artifact' | 'view' | 'query' | 'entity' | 'component';

/** Canonical search order for dashboard source kinds. */
export const DASHBOARD_SOURCE_KINDS: readonly DashboardSourceKind[] = [
    'artifact',
    'view',
    'query',
    'entity',
    'component',
];

/** Artifact types that render cleanly inside a dashboard Artifact panel. */
export const DASHBOARD_ARTIFACT_TYPE_NAMES: readonly string[] = [
    'Component',
    'Chart',
    'Report',
    'Data',
    'Data Snapshot',
    'Search Result Set',
    'HTML',
    'SVG Image',
    'Markdown Document',
];

/** Input specification for a single dashboard panel when creating or adding panels. */
export interface DashboardPanelInput {
    PanelID?: string;
    panelId?: string;
    id?: string;
    Title?: string;
    title?: string;
    Icon?: string;
    icon?: string;
    PartType?: string;
    partType?: string;
    Config?: Record<string, unknown>;
    config?: Record<string, unknown>;
    Position?: Record<string, unknown>;
    position?: Record<string, unknown>;
    WidthPct?: number;
    widthPct?: number;
    HeightPct?: number;
    heightPct?: number;
    ColSpan?: number;
    colSpan?: number;
    RowSpan?: number;
    rowSpan?: number;
    HeightPx?: number;
    heightPx?: number;
    Order?: number;
    order?: number;
    StartNewRow?: boolean;
    startNewRow?: boolean;
    // Optional shorthand source fields merged into config when Config omits them
    artifactId?: string;
    versionNumber?: number;
    viewId?: string;
    entityName?: string;
    queryId?: string;
    queryName?: string;
    url?: string;
    componentName?: string;
    componentNamespace?: string;
    componentVersion?: string;
    compiledWidgetClassName?: string;
    props?: Record<string, unknown>;
}

/** Input specification for updating an existing panel's title, icon, config, or Card Grid sizing. */
export interface DashboardPanelUpdateInput {
    panelId?: string;
    PanelID?: string;
    title?: string;
    Title?: string;
    icon?: string;
    Icon?: string;
    config?: Record<string, unknown>;
    Config?: Record<string, unknown>;
    colSpan?: number;
    ColSpan?: number;
    rowSpan?: number;
    RowSpan?: number;
    heightPx?: number;
    HeightPx?: number;
    order?: number;
    Order?: number;
    startNewRow?: boolean;
    StartNewRow?: boolean;
}

/** Input specification for moving a Golden Layout panel. */
export interface DashboardPanelMoveInput {
    panelId?: string;
    PanelID?: string;
    position?: Record<string, unknown>;
    Position?: Record<string, unknown>;
}

/** Input specification for resizing a Golden Layout panel. */
export interface DashboardPanelResizeInput {
    panelId?: string;
    PanelID?: string;
    widthPct?: number;
    WidthPct?: number;
    heightPct?: number;
    HeightPct?: number;
}

/** Validated panel ready to be inserted into Golden Layout or Card Grid. */
export interface NormalizedDashboardPanel {
    Id: string;
    Title: string;
    Icon?: string;
    PartType: DashboardActionPartTypeName;
    PartTypeID: string;
    Config: PanelConfig;
    Position?: PanelPosition;
    WidthPct?: number;
    HeightPct?: number;
    ColSpan?: number;
    RowSpan?: number;
    HeightPx?: number;
    Order?: number;
    StartNewRow?: boolean;
}

/** Single ranked source entry returned by `Search Dashboard Sources`. */
export interface DashboardSourceSearchItem {
    kind: DashboardSourceKind;
    id: string | null;
    name: string;
    description: string | null;
    type: string | null;
    fitsDashboard: boolean;
    suggestedConfig: Record<string, unknown>;
}

interface ValueRule {
    check: (value: unknown) => string | null;
    trim?: boolean;
}

interface PartConfigRule {
    requireOneOf: readonly string[];
    keys: Readonly<Record<string, ValueRule>>;
}

const TEXT_RULE: ValueRule = {
    check: (v) => (typeof v === 'string' ? null : 'must be a string'),
};
const NON_EMPTY_STRING_RULE: ValueRule = {
    check: (v) => (typeof v === 'string' && v.trim() !== '' ? null : 'must be a non-blank string'),
    trim: true,
};
const BOOL_RULE: ValueRule = {
    check: (v) => (typeof v === 'boolean' ? null : 'must be true or false'),
};
const POSITIVE_INT_RULE: ValueRule = {
    check: (v) => (typeof v === 'number' && Number.isInteger(v) && v > 0 ? null : 'must be a positive whole number'),
};
const OBJECT_RULE: ValueRule = {
    check: (v) => (isPlainObject(v) ? null : 'must be an object'),
};
const HTTP_URL_RULE: ValueRule = {
    check: (v) => (typeof v === 'string' && isHttpUrl(v) ? null : 'must be a valid http:// or https:// URL'),
    trim: true,
};

function oneOfRule(...choices: readonly (string | number)[]): ValueRule {
    return {
        check: (v) =>
            (typeof v === 'string' || typeof v === 'number') && choices.includes(v)
                ? null
                : `must be one of ${choices.join(', ')}`,
    };
}

const PART_CONFIG_RULES: Readonly<Record<DashboardActionPartTypeName, PartConfigRule>> = {
    View: {
        requireOneOf: ['viewId', 'entityName'],
        keys: {
            viewId: NON_EMPTY_STRING_RULE,
            entityName: NON_EMPTY_STRING_RULE,
            extraFilter: TEXT_RULE,
            displayMode: oneOfRule('grid', 'cards', 'timeline', 'map'),
            mapRenderMode: oneOfRule('point', 'choropleth', 'heatmap'),
            allowModeSwitch: BOOL_RULE,
            enableSelection: BOOL_RULE,
            selectionMode: oneOfRule('none', 'single', 'multiple'),
            compact: BOOL_RULE,
        },
    },
    Query: {
        requireOneOf: ['queryId', 'queryName'],
        keys: {
            queryId: NON_EMPTY_STRING_RULE,
            queryName: NON_EMPTY_STRING_RULE,
            showHeader: BOOL_RULE,
            showParameterControls: BOOL_RULE,
            parameterLayout: oneOfRule('header', 'sidebar', 'dialog'),
            autoRefreshSeconds: oneOfRule(0, 30, 60, 300, 600),
            showExecutionMetadata: BOOL_RULE,
        },
    },
    Artifact: {
        requireOneOf: ['artifactId'],
        keys: {
            artifactId: NON_EMPTY_STRING_RULE,
            versionNumber: POSITIVE_INT_RULE,
            showHeader: BOOL_RULE,
            showTabs: BOOL_RULE,
            showVersionSelector: BOOL_RULE,
            showMetadata: BOOL_RULE,
        },
    },
    WebURL: {
        requireOneOf: ['url'],
        keys: {
            url: HTTP_URL_RULE,
            sandboxMode: oneOfRule('standard', 'strict', 'permissive'),
            allowFullscreen: BOOL_RULE,
            refreshOnResize: BOOL_RULE,
        },
    },
    Component: {
        requireOneOf: ['componentName', 'compiledWidgetClassName', 'driverClass'],
        keys: {
            componentName: NON_EMPTY_STRING_RULE,
            componentNamespace: NON_EMPTY_STRING_RULE,
            componentVersion: NON_EMPTY_STRING_RULE,
            compiledWidgetClassName: NON_EMPTY_STRING_RULE,
            driverClass: NON_EMPTY_STRING_RULE,
            props: OBJECT_RULE,
        },
    },
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isHttpUrl(raw: string): boolean {
    try {
        const protocol = new URL(raw.trim()).protocol;
        return protocol === 'http:' || protocol === 'https:';
    } catch {
        return false;
    }
}

function isNonBlank(value: unknown): boolean {
    return value !== undefined && value !== null && !(typeof value === 'string' && value.trim() === '');
}

/** Normalizes a requested layout mode, defaulting to `'golden-layout'`. */
export function NormalizeLayoutMode(
    raw: unknown
): { ok: true; value: DashboardLayoutMode } | { ok: false; error: string } {
    if (raw === undefined || raw === null || raw === '') {
        return { ok: true, value: 'golden-layout' };
    }
    if (typeof raw !== 'string') {
        return { ok: false, error: `LayoutMode must be 'golden-layout' or 'card-grid'.` };
    }
    const normalized = raw.trim().toLowerCase();
    if (normalized === 'golden-layout' || normalized === 'goldenlayout' || normalized === 'golden') {
        return { ok: true, value: 'golden-layout' };
    }
    if (normalized === 'card-grid' || normalized === 'cardgrid' || normalized === 'bento') {
        return { ok: true, value: 'card-grid' };
    }
    return { ok: false, error: `Unknown LayoutMode '${raw}'. Use 'golden-layout' or 'card-grid'.` };
}

/** Resolves a part type name (case-insensitive) from explicit PartType or config fields. */
export function ResolvePartTypeName(raw: unknown, config?: Record<string, unknown>): DashboardActionPartTypeName | null {
    const candidate = typeof raw === 'string' && raw.trim() ? raw.trim() : typeof config?.['type'] === 'string' ? config['type'].trim() : '';
    if (candidate) {
        const match = DASHBOARD_ACTION_PART_TYPES.find((pt) => pt.toLowerCase() === candidate.toLowerCase());
        if (match) return match;
        if (candidate.toLowerCase() === 'web url' || candidate.toLowerCase() === 'url') return 'WebURL';
        return null;
    }
    if (config) {
        if (isNonBlank(config['componentName']) || isNonBlank(config['compiledWidgetClassName']) || isNonBlank(config['driverClass'])) {
            return 'Component';
        }
        if (isNonBlank(config['artifactId'])) return 'Artifact';
        if (isNonBlank(config['queryId']) || isNonBlank(config['queryName'])) return 'Query';
        if (isNonBlank(config['viewId']) || isNonBlank(config['entityName'])) return 'View';
        if (isNonBlank(config['url'])) return 'WebURL';
    }
    return null;
}

/** Validates a panel configuration object for one of the built-in dashboard part types. */
export function ValidateDashboardPartConfig(
    partType: DashboardActionPartTypeName,
    rawConfig: unknown
): { ok: true; config: PanelConfig } | { ok: false; error: string } {
    const rule = PART_CONFIG_RULES[partType];
    if (!rule) {
        return { ok: false, error: `Unknown PartType '${partType}'. Use one of ${DASHBOARD_ACTION_PART_TYPES.join(', ')}.` };
    }
    if (!isPlainObject(rawConfig)) {
        return { ok: false, error: `${partType} panel Config must be an object.` };
    }

    const cleaned: Record<string, unknown> = { ...rawConfig };
    delete cleaned['type'];

    const allowedKeys = Object.keys(rule.keys);
    const unknownKeys = Object.keys(cleaned).filter((k) => !allowedKeys.includes(k));
    if (unknownKeys.length > 0) {
        return {
            ok: false,
            error: `${partType} config has unknown keys: ${unknownKeys.join(', ')}. Allowed keys: ${allowedKeys.join(', ')}.`,
        };
    }

    if (!rule.requireOneOf.some((k) => isNonBlank(cleaned[k]))) {
        return { ok: false, error: `${partType} config requires ${rule.requireOneOf.join(' or ')}.` };
    }

    const normalized: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(cleaned)) {
        if (value === undefined || value === null) continue;
        const keyRule = rule.keys[key];
        const problem = keyRule?.check(value);
        if (problem) {
            return { ok: false, error: `${partType} config: '${key}' ${problem}.` };
        }
        normalized[key] = keyRule?.trim && typeof value === 'string' ? value.trim() : value;
    }

    return { ok: true, config: { type: partType, ...normalized } };
}

/** Parses an optional Golden Layout position object. */
export function ParsePanelPosition(raw: unknown): { ok: true; value: PanelPosition | undefined } | { ok: false; error: string } {
    if (raw === undefined || raw === null) {
        return { ok: true, value: undefined };
    }
    if (!isPlainObject(raw)) {
        return { ok: false, error: `Position must be an object: { relativeTo, placement } or { placement: 'end' }.` };
    }
    const placementRaw = typeof raw['placement'] === 'string' ? raw['placement'].trim().toLowerCase() : '';
    if (placementRaw === 'end') {
        return { ok: true, value: { placement: 'end' } };
    }
    const placement = PANEL_PLACEMENTS.find((p) => p === placementRaw) as PanelPlacement | undefined;
    if (!placement) {
        return { ok: false, error: `Position.placement must be one of ${[...PANEL_PLACEMENTS, 'end'].join(', ')}.` };
    }
    const relativeTo = typeof raw['relativeTo'] === 'string' ? raw['relativeTo'].trim() : '';
    if (!relativeTo) {
        return { ok: false, error: `Position.relativeTo is required for placement '${placement}'.` };
    }
    return { ok: true, value: { relativeTo, placement } };
}

/** Normalizes and validates an array of panel inputs into typed panel definitions. */
export function ValidateAndNormalizePanels(
    rawPanels: unknown
): { ok: true; panels: NormalizedDashboardPanel[] } | { ok: false; error: string } {
    if (rawPanels === undefined || rawPanels === null) {
        return { ok: true, panels: [] };
    }
    if (!Array.isArray(rawPanels)) {
        return { ok: false, error: 'Panels must be an array of panel objects.' };
    }

    const results: NormalizedDashboardPanel[] = [];
    const seenIds = new Set<string>();

    for (let i = 0; i < rawPanels.length; i++) {
        const entry = rawPanels[i];
        if (!isPlainObject(entry)) {
            return { ok: false, error: `Panel at index ${i} must be an object.` };
        }
        const input = entry as DashboardPanelInput;
        const title = (input.Title ?? input.title ?? '').trim();
        if (!title) {
            return { ok: false, error: `Panel at index ${i} is missing required 'Title'.` };
        }

        const mergedConfig: Record<string, unknown> = {
            ...(isPlainObject(input.Config) ? input.Config : isPlainObject(input.config) ? input.config : {}),
        };
        const shorthandKeys = [
            'artifactId',
            'versionNumber',
            'viewId',
            'entityName',
            'queryId',
            'queryName',
            'url',
            'componentName',
            'componentNamespace',
            'componentVersion',
            'compiledWidgetClassName',
            'props',
        ] as const;
        for (const key of shorthandKeys) {
            if (mergedConfig[key] === undefined && input[key] !== undefined) {
                mergedConfig[key] = input[key];
            }
        }

        const partType = ResolvePartTypeName(input.PartType ?? input.partType, mergedConfig);
        if (!partType) {
            return {
                ok: false,
                error: `Panel '${title}' has an unrecognized or missing PartType. Use one of ${DASHBOARD_ACTION_PART_TYPES.join(', ')}.`,
            };
        }

        const validatedConfig = ValidateDashboardPartConfig(partType, mergedConfig);
        if ('error' in validatedConfig) {
            return { ok: false, error: `Panel '${title}': ${validatedConfig.error}` };
        }

        const posResult = ParsePanelPosition(input.Position ?? input.position);
        if ('error' in posResult) {
            return { ok: false, error: `Panel '${title}': ${posResult.error}` };
        }

        const rawId = (input.PanelID ?? input.panelId ?? input.id ?? '').trim();
        const id = rawId || GeneratePanelId();
        if (seenIds.has(id.toLowerCase())) {
            return { ok: false, error: `Duplicate PanelID '${id}' in Panels.` };
        }
        seenIds.add(id.toLowerCase());

        const partTypeId = PartTypeIdForKind(KindFromPartType(partType));
        results.push({
            Id: id,
            Title: title,
            Icon: (input.Icon ?? input.icon)?.trim() || undefined,
            PartType: partType,
            PartTypeID: partTypeId,
            Config: validatedConfig.config,
            Position: posResult.value,
            WidthPct: input.WidthPct ?? input.widthPct,
            HeightPct: input.HeightPct ?? input.heightPct,
            ColSpan: input.ColSpan ?? input.colSpan,
            RowSpan: input.RowSpan ?? input.rowSpan,
            HeightPx: input.HeightPx ?? input.heightPx,
            Order: input.Order ?? input.order,
            StartNewRow: input.StartNewRow ?? input.startNewRow,
        });
    }

    return { ok: true, panels: results };
}

/** Merges partial dashboard settings with canonical defaults. */
export function NormalizeDashboardSettings(
    rawSettings: unknown,
    base: DashboardSettings = DEFAULT_DASHBOARD_SETTINGS
): DashboardSettings {
    if (!isPlainObject(rawSettings)) {
        return { ...base };
    }
    return {
        theme: rawSettings['theme'] === 'dark' ? 'dark' : rawSettings['theme'] === 'light' ? 'light' : base.theme,
        showHeaders: typeof rawSettings['showHeaders'] === 'boolean' ? rawSettings['showHeaders'] : base.showHeaders,
        enablePopout: typeof rawSettings['enablePopout'] === 'boolean' ? rawSettings['enablePopout'] : base.enablePopout,
        enableMaximize: typeof rawSettings['enableMaximize'] === 'boolean' ? rawSettings['enableMaximize'] : base.enableMaximize,
        enableDragDrop: typeof rawSettings['enableDragDrop'] === 'boolean' ? rawSettings['enableDragDrop'] : base.enableDragDrop,
        enableResize: typeof rawSettings['enableResize'] === 'boolean' ? rawSettings['enableResize'] : base.enableResize,
    };
}

/** Builds a complete `DashboardConfig` (Golden Layout or Card Grid) from validated panels. */
export function BuildDashboardConfigObject(options: {
    LayoutMode: DashboardLayoutMode;
    Panels: readonly NormalizedDashboardPanel[];
    Settings?: DashboardSettings;
    Columns?: number;
    GapPx?: number;
}): { ok: true; config: DashboardConfig } | { ok: false; error: string } {
    const settings = options.Settings ?? { ...DEFAULT_DASHBOARD_SETTINGS };
    if (options.LayoutMode === 'card-grid') {
        const columns =
            typeof options.Columns === 'number' && Number.isFinite(options.Columns) && options.Columns >= 1
                ? Math.min(24, Math.floor(options.Columns))
                : DEFAULT_CARD_GRID_COLUMNS;
        const gapPx =
            typeof options.GapPx === 'number' && Number.isFinite(options.GapPx) && options.GapPx >= 0
                ? Math.floor(options.GapPx)
                : DEFAULT_CARD_GRID_GAP_PX;

        const placements: CardGridPlacement[] = options.Panels.map((p, index) => toCardGridPlacement(p, index, columns));
        const cardGrid: CardGridLayoutConfig = {
            columns,
            gapPx,
            surface: 'dashboard',
            globalLayout: { columns, gapPx, placements },
            roleLayouts: [],
        };

        const validation = ValidateCardGridLayout(cardGrid, {
            ResolveWidget: () => ({ Exists: true }),
        });
        if (!validation.Valid) {
            const firstErr = validation.Errors[0];
            return { ok: false, error: firstErr?.Message ?? 'Invalid Card Grid layout configuration.' };
        }

        return {
            ok: true,
            config: {
                layout: null,
                layoutMode: 'card-grid',
                cardGrid,
                settings,
            },
        };
    }

    // Golden Layout: if any panel specifies an explicit Position, insert sequentially with InsertPanel;
    // otherwise construct clean 2-up rows inside a root column so panels read left-to-right, top-to-bottom.
    const hasExplicitPositions = options.Panels.some((p) => p.Position !== undefined);
    let layout: DashboardConfig['layout'] = null;

    if (!hasExplicitPositions && options.Panels.length > 0) {
        const makeStack = (p: NormalizedDashboardPanel) => ({
            type: 'stack' as const,
            size: 50,
            sizeUnit: '%',
            minSizeUnit: 'px',
            id: '',
            isClosable: true,
            maximised: false,
            activeItemIndex: 0,
            content: [
                {
                    type: 'component' as const,
                    content: [],
                    size: 1,
                    sizeUnit: 'fr',
                    minSizeUnit: 'px',
                    id: '',
                    maximised: false,
                    isClosable: true,
                    reorderEnabled: true,
                    title: p.Title,
                    componentType: 'dashboard-panel',
                    componentState: {
                        id: p.Id,
                        title: p.Title,
                        ...(p.Icon ? { icon: p.Icon } : {}),
                        partTypeId: p.PartTypeID,
                        config: p.Config,
                    },
                },
            ],
        });

        const rows = [];
        for (let i = 0; i < options.Panels.length; i += 2) {
            const pair = options.Panels.slice(i, i + 2);
            const rowContent = pair.map((p) => {
                const s = makeStack(p);
                s.size = pair.length === 1 ? 100 : 50;
                return s;
            });
            rows.push(
                rowContent.length === 1
                    ? rowContent[0]
                    : {
                          type: 'row' as const,
                          content: rowContent,
                          size: 1,
                          sizeUnit: 'fr',
                          minSizeUnit: 'px',
                          id: '',
                          isClosable: true,
                      }
            );
        }

        const baseGl = CreateDefaultGoldenLayoutConfig();
        const root =
            rows.length === 1
                ? rows[0]
                : {
                      type: 'column' as const,
                      content: rows.map((r) => ({ ...r, size: Math.floor(100 / rows.length), sizeUnit: '%' })),
                      size: 1,
                      sizeUnit: 'fr',
                      minSizeUnit: 'px',
                      id: '',
                      isClosable: true,
                  };
        layout = { ...baseGl, root } as DashboardConfig['layout'];

        for (const p of options.Panels) {
            if (p.WidthPct !== undefined || p.HeightPct !== undefined) {
                try {
                    layout = ResizePanel(layout, p.Id, { widthPct: p.WidthPct, heightPct: p.HeightPct });
                } catch (err) {
                    return {
                        ok: false,
                        error: `Failed to resize panel '${p.Title}': ${err instanceof Error ? err.message : String(err)}`,
                    };
                }
            }
        }
    } else {
        const placedIds = new Set<string>();
        const titleToId = new Map<string, string>();
        for (let i = 0; i < options.Panels.length; i++) {
            const p = options.Panels[i];
            const panelObj: DashboardPanel = {
                id: p.Id,
                title: p.Title,
                ...(p.Icon ? { icon: p.Icon } : {}),
                partTypeId: p.PartTypeID,
                config: p.Config,
            };
            let position: PanelPosition = p.Position ?? { placement: 'end' };
            if ('relativeTo' in position && position.relativeTo && !placedIds.has(position.relativeTo)) {
                const matchedId = titleToId.get(position.relativeTo.trim().toLowerCase());
                if (matchedId) {
                    position = { placement: position.placement, relativeTo: matchedId };
                }
            }

            try {
                layout = InsertPanel(layout, panelObj, position);
                placedIds.add(p.Id);
                titleToId.set(p.Title.trim().toLowerCase(), p.Id);
            } catch (err) {
                return {
                    ok: false,
                    error: `Failed to place panel '${p.Title}': ${err instanceof Error ? err.message : String(err)}`,
                };
            }
        }

        // Apply optional WidthPct/HeightPct hints after all panels are inserted so first-panel
        // sizes can be resolved once sibling rows/columns exist in the layout tree.
        for (const p of options.Panels) {
            if (p.WidthPct !== undefined) {
                try {
                    layout = ResizePanel(layout, p.Id, { widthPct: p.WidthPct });
                } catch (err) {
                    const msg = err instanceof Error ? err.message : String(err);
                    if (!msg.includes('has no width to change')) {
                        return { ok: false, error: `Failed to resize panel '${p.Title}': ${msg}` };
                    }
                }
            }
            if (p.HeightPct !== undefined) {
                try {
                    layout = ResizePanel(layout, p.Id, { heightPct: p.HeightPct });
                } catch (err) {
                    const msg = err instanceof Error ? err.message : String(err);
                    if (!msg.includes('has no height to change')) {
                        return { ok: false, error: `Failed to resize panel '${p.Title}': ${msg}` };
                    }
                }
            }
        }
    }

    return {
        ok: true,
        config: {
            layout,
            layoutMode: 'golden-layout',
            settings,
        },
    };
}

function toCardGridPlacement(panel: NormalizedDashboardPanel, index: number, maxCols: number): CardGridPlacement {
    const widgetRef: CardGridWidgetRef = {};
    if (panel.PartType === 'Component') {
        if (typeof panel.Config['componentName'] === 'string') {
            widgetRef.componentName = panel.Config['componentName'];
        }
        if (typeof panel.Config['componentNamespace'] === 'string') {
            widgetRef.componentNamespace = panel.Config['componentNamespace'];
        }
        if (typeof panel.Config['componentVersion'] === 'string') {
            widgetRef.componentVersion = panel.Config['componentVersion'];
        }
        if (typeof panel.Config['compiledWidgetClassName'] === 'string') {
            widgetRef.compiledWidgetClassName = panel.Config['compiledWidgetClassName'];
        } else if (typeof panel.Config['driverClass'] === 'string') {
            widgetRef.compiledWidgetClassName = panel.Config['driverClass'];
        }
    }

    const colSpan =
        typeof panel.ColSpan === 'number' && Number.isFinite(panel.ColSpan) && panel.ColSpan >= 1
            ? Math.min(maxCols, Math.floor(panel.ColSpan))
            : Math.min(maxCols, DEFAULT_CARD_GRID_COL_SPAN);
    const rowSpan =
        typeof panel.RowSpan === 'number' && Number.isFinite(panel.RowSpan) && panel.RowSpan >= 1
            ? Math.floor(panel.RowSpan)
            : DEFAULT_CARD_GRID_ROW_SPAN;

    return {
        placementId: panel.Id,
        widgetRef,
        title: panel.Title,
        ...(panel.Icon ? { icon: panel.Icon } : {}),
        colSpan,
        rowSpan,
        ...(typeof panel.HeightPx === 'number' && Number.isFinite(panel.HeightPx) && panel.HeightPx > 0
            ? { heightPx: Math.floor(panel.HeightPx) }
            : {}),
        order: typeof panel.Order === 'number' && Number.isFinite(panel.Order) ? panel.Order : index,
        ...(panel.StartNewRow === true ? { startNewRow: true } : {}),
        surface: 'dashboard',
        config: panel.Config as CardGridPlacementConfig,
    };
}

/** Whether a stored `UIConfigDetails` has content that is not a JSON object, so its layout cannot be read. */
export function IsUnreadableDashboardConfig(rawJson: string | null | undefined): boolean {
    if (!rawJson?.trim()) return false;
    try {
        return !isPlainObject(JSON.parse(rawJson));
    } catch {
        return true;
    }
}

/** Parses an existing dashboard's `UIConfigDetails` JSON into a safe `DashboardConfig` object. */
export function ParseRawDashboardConfigObject(rawJson: string | null | undefined): DashboardConfig {
    if (!rawJson || !rawJson.trim()) {
        return CreateDefaultDashboardConfig();
    }
    try {
        const parsed = JSON.parse(rawJson) as Partial<DashboardConfig>;
        if (!isPlainObject(parsed)) {
            return CreateDefaultDashboardConfig();
        }
        return {
            ...parsed,
            layout: parsed.layout ?? null,
            layoutMode: parsed.layoutMode === 'card-grid' ? 'card-grid' : 'golden-layout',
            settings: NormalizeDashboardSettings(parsed.settings),
        };
    } catch {
        return CreateDefaultDashboardConfig();
    }
}

/** Applies incremental panel mutations to an existing `DashboardConfig`. */
export function ApplyIncrementalDashboardUpdates(
    existing: DashboardConfig,
    mutations: {
        AddPanels?: readonly NormalizedDashboardPanel[];
        RemovePanelIDs?: readonly string[];
        UpdatePanels?: readonly DashboardPanelUpdateInput[];
        MovePanels?: readonly DashboardPanelMoveInput[];
        ResizePanels?: readonly DashboardPanelResizeInput[];
    }
): { ok: true; config: DashboardConfig } | { ok: false; error: string } {
    const mode: DashboardLayoutMode = existing.layoutMode === 'card-grid' ? 'card-grid' : 'golden-layout';
    if (mode === 'card-grid') {
        return applyCardGridUpdates(existing, mutations);
    }
    return applyGoldenLayoutUpdates(existing, mutations);
}

function applyCardGridUpdates(
    existing: DashboardConfig,
    mutations: {
        AddPanels?: readonly NormalizedDashboardPanel[];
        RemovePanelIDs?: readonly string[];
        UpdatePanels?: readonly DashboardPanelUpdateInput[];
        MovePanels?: readonly DashboardPanelMoveInput[];
        ResizePanels?: readonly DashboardPanelResizeInput[];
    }
): { ok: true; config: DashboardConfig } | { ok: false; error: string } {
    const baseGrid = existing.cardGrid ?? {
        columns: DEFAULT_CARD_GRID_COLUMNS,
        gapPx: DEFAULT_CARD_GRID_GAP_PX,
        surface: 'dashboard' as const,
        globalLayout: { columns: DEFAULT_CARD_GRID_COLUMNS, gapPx: DEFAULT_CARD_GRID_GAP_PX, placements: [] },
        roleLayouts: [],
    };
    const columns = baseGrid.columns ?? baseGrid.globalLayout?.columns ?? DEFAULT_CARD_GRID_COLUMNS;
    const gapPx = baseGrid.gapPx ?? baseGrid.globalLayout?.gapPx ?? DEFAULT_CARD_GRID_GAP_PX;
    let placements: CardGridPlacement[] = [
        ...(baseGrid.globalLayout?.placements ?? baseGrid.placements ?? []).map((p) => ({ ...p })),
    ];

    for (const removeKey of mutations.RemovePanelIDs ?? []) {
        const trimmed = removeKey.trim();
        const idx = placements.findIndex(
            (p) => p.placementId === trimmed || (p.title ?? '').trim().toLowerCase() === trimmed.toLowerCase()
        );
        if (idx === -1) {
            return { ok: false, error: `Panel '${removeKey}' was not found on this Card Grid dashboard.` };
        }
        placements.splice(idx, 1);
    }

    for (const add of mutations.AddPanels ?? []) {
        if (placements.some((p) => p.placementId.toLowerCase() === add.Id.toLowerCase())) {
            return { ok: false, error: `PanelID '${add.Id}' already exists on this dashboard.` };
        }
        placements.push(toCardGridPlacement(add, placements.length, columns));
    }

    const arrangeError =
        moveCardGridPlacements(placements, mutations.MovePanels ?? [], columns) ??
        resizeCardGridPlacements(placements, mutations.ResizePanels ?? [], columns);
    if (arrangeError) {
        return { ok: false, error: arrangeError };
    }

    for (const upd of mutations.UpdatePanels ?? []) {
        const key = (upd.panelId ?? upd.PanelID ?? '').trim();
        const target = placements.find(
            (p) => p.placementId === key || (p.title ?? '').trim().toLowerCase() === key.toLowerCase()
        );
        if (!target) {
            return { ok: false, error: `Panel '${key}' was not found on this Card Grid dashboard.` };
        }
        const nextTitle = (upd.title ?? upd.Title)?.trim();
        if (nextTitle) target.title = nextTitle;
        const nextIcon = (upd.icon ?? upd.Icon)?.trim();
        if (nextIcon !== undefined) target.icon = nextIcon || undefined;
        const colSpan = upd.colSpan ?? upd.ColSpan;
        if (typeof colSpan === 'number' && Number.isFinite(colSpan) && colSpan >= 1) {
            target.colSpan = Math.min(columns, Math.floor(colSpan));
        }
        const rowSpan = upd.rowSpan ?? upd.RowSpan;
        if (typeof rowSpan === 'number' && Number.isFinite(rowSpan) && rowSpan >= 1) {
            target.rowSpan = Math.floor(rowSpan);
        }
        const heightPx = upd.heightPx ?? upd.HeightPx;
        if (typeof heightPx === 'number' && Number.isFinite(heightPx) && heightPx > 0) {
            target.heightPx = Math.floor(heightPx);
        }
        const order = upd.order ?? upd.Order;
        if (typeof order === 'number' && Number.isFinite(order)) {
            target.order = order;
        }
        const startNewRow = upd.startNewRow ?? upd.StartNewRow;
        if (typeof startNewRow === 'boolean') {
            target.startNewRow = startNewRow;
        }
        const cfgPatch = upd.config ?? upd.Config;
        if (isPlainObject(cfgPatch)) {
            const currentCfg = (target.config ?? {}) as Record<string, unknown>;
            const partType = ResolvePartTypeName(currentCfg['type'], currentCfg);
            if (!partType) {
                return { ok: false, error: `Panel '${target.title ?? key}' does not have a recognized part type.` };
            }
            const merged = { ...currentCfg, ...cfgPatch, type: partType };
            const validated = ValidateDashboardPartConfig(partType, merged);
            if ('error' in validated) {
                return { ok: false, error: `Panel '${target.title ?? key}': ${validated.error}` };
            }
            target.config = validated.config as CardGridPlacementConfig;
        }
    }

    const nextGrid: CardGridLayoutConfig = {
        ...baseGrid,
        columns,
        gapPx,
        globalLayout: {
            ...(baseGrid.globalLayout ?? {}),
            columns,
            gapPx,
            placements,
        },
    };
    const validation = ValidateCardGridLayout(nextGrid, {
        ResolveWidget: () => ({ Exists: true }),
    });
    if (!validation.Valid) {
        const firstErr = validation.Errors[0];
        return { ok: false, error: firstErr?.Message ?? 'Updated Card Grid layout is invalid.' };
    }

    return {
        ok: true,
        config: {
            ...existing,
            layoutMode: 'card-grid',
            cardGrid: nextGrid,
        },
    };
}

/** Finds a card by its ID, or by its title when only one card has that title. */
function findCardGridPlacement(placements: readonly CardGridPlacement[], key: string): CardGridPlacement | null {
    const trimmed = key.trim();
    const byId = placements.find((p) => p.placementId === trimmed);
    if (byId) return byId;
    const byTitle = placements.filter((p) => (p.title ?? '').trim().toLowerCase() === trimmed.toLowerCase());
    return byTitle.length === 1 ? byTitle[0] : null;
}

/** Moves cards in place, in the given order. Returns an error message, or null when every move is applied. */
function moveCardGridPlacements(
    placements: CardGridPlacement[],
    moves: readonly DashboardPanelMoveInput[],
    columns: number
): string | null {
    for (const mv of moves) {
        const key = (mv.panelId ?? mv.PanelID ?? '').trim();
        const card = findCardGridPlacement(placements, key);
        if (!card) return `Panel '${key}' was not found for MovePanels.`;
        const position = ParsePanelPosition(mv.position ?? mv.Position);
        if ('error' in position) return position.error;
        if (!position.value) return `MovePanels for '${key}' requires position.`;
        if (position.value.placement === 'end') {
            reorderCard(placements, card, placements.length);
            continue;
        }
        const { relativeTo, placement } = position.value;
        if (placement === 'tab') return `MovePanels for '${key}': a Card Grid has no tabs. Use left, right, above, below or end.`;
        const target = findCardGridPlacement(placements, relativeTo);
        if (!target) return `MovePanels relativeTo '${relativeTo}' was not found.`;
        if (target === card) return `MovePanels cannot place '${key}' relative to itself.`;
        moveCardNextTo(placements, card, target, placement, columns);
    }
    return null;
}

/** Puts a card in the target's row (left, right) or in its own row (above, below, or when the target's row is full). */
function moveCardNextTo(
    placements: CardGridPlacement[],
    card: CardGridPlacement,
    target: CardGridPlacement,
    placement: Exclude<PanelPlacement, 'tab'>,
    columns: number
): void {
    const position = placement === 'left' || placement === 'above' ? 'before' : 'after';
    let rowIntent: CardGridDropRowIntent = position === 'before' ? 'new-row-before' : 'new-row-after';
    const others = sortCards(placements).filter((p) => p !== card);
    if (placement === 'left' || placement === 'right') {
        const rows = splitCardsIntoRows(others, columns);
        const row = rows.find((r) => r.includes(target)) ?? [target];
        const fit = ComputeRowRebalanceColSpans(row, card.placementId, card.colSpan, columns, Math.min(CARD_GRID_MIN_COL_SPAN, columns));
        if (fit.CanFit) {
            rowIntent = 'beside';
            for (const r of rows.slice(1)) r[0].startNewRow = true;
            for (const p of [...row, card]) p.colSpan = fit.ColSpanOverrides[p.placementId] ?? p.colSpan;
        }
    }

    const orderedIds = reorderCard(placements, card, others.indexOf(target) + (position === 'after' ? 1 : 0));
    const current = Object.fromEntries(placements.map((p) => [p.placementId, p.startNewRow === true]));
    const next = ComputeStartNewRowForDrop(orderedIds, card.placementId, rowIntent, current, target.placementId, position);
    for (const p of placements) p.startNewRow = next[p.placementId] || undefined;
}

/** The cards in display order. */
function sortCards(placements: readonly CardGridPlacement[]): CardGridPlacement[] {
    return [...placements].sort((a, b) => a.order - b.order);
}

/** Splits ordered cards into the rows that the grid shows. */
function splitCardsIntoRows(ordered: readonly CardGridPlacement[], columns: number): CardGridPlacement[][] {
    const rows: CardGridPlacement[][] = [];
    let used = 0;
    for (const card of ordered) {
        if (rows.length === 0 || card.startNewRow === true || used + card.colSpan > columns) {
            rows.push([]);
            used = 0;
        }
        rows[rows.length - 1].push(card);
        used += card.colSpan;
    }
    return rows;
}

/** Gives a card the index among the other cards, renumbers all cards, and returns the new ID order. */
function reorderCard(placements: readonly CardGridPlacement[], card: CardGridPlacement, index: number): string[] {
    const orderedIds = ComputeReorderedPlacementIds(sortCards(placements).map((p) => p.placementId), card.placementId, index);
    for (const p of placements) p.order = orderedIds.indexOf(p.placementId);
    return orderedIds;
}

/** Sets card widths in place from `widthPct`. Returns an error message, or null when every resize is applied. */
function resizeCardGridPlacements(
    placements: readonly CardGridPlacement[],
    resizes: readonly DashboardPanelResizeInput[],
    columns: number
): string | null {
    for (const rs of resizes) {
        const key = (rs.panelId ?? rs.PanelID ?? '').trim();
        const card = findCardGridPlacement(placements, key);
        if (!card) return `Panel '${key}' was not found for ResizePanels.`;
        if ((rs.heightPct ?? rs.HeightPct) !== undefined) {
            return `ResizePanels for '${key}': a Card Grid height is in pixels. Use UpdatePanels with heightPx.`;
        }
        const widthPct = rs.widthPct ?? rs.WidthPct;
        if (typeof widthPct !== 'number' || !Number.isFinite(widthPct)) {
            return `ResizePanels for '${key}' requires a numeric widthPct.`;
        }
        card.colSpan = SnapColSpanFromRatio(widthPct / 100, columns);
    }
    return null;
}

function applyGoldenLayoutUpdates(
    existing: DashboardConfig,
    mutations: {
        AddPanels?: readonly NormalizedDashboardPanel[];
        RemovePanelIDs?: readonly string[];
        UpdatePanels?: readonly DashboardPanelUpdateInput[];
        MovePanels?: readonly DashboardPanelMoveInput[];
        ResizePanels?: readonly DashboardPanelResizeInput[];
    }
): { ok: true; config: DashboardConfig } | { ok: false; error: string } {
    let layout = existing.layout ? JSON.parse(JSON.stringify(existing.layout)) : null;

    const resolveExistingPanelId = (key: string): string | null => {
        const panels = ExtractPanelsFromLayout(layout);
        const trimmed = key.trim();
        const byId = panels.find((p) => p.id === trimmed);
        if (byId) return byId.id;
        const byTitle = panels.filter((p) => (p.title ?? '').trim().toLowerCase() === trimmed.toLowerCase());
        return byTitle.length === 1 ? byTitle[0].id : null;
    };

    try {
        for (const removeKey of mutations.RemovePanelIDs ?? []) {
            const targetId = resolveExistingPanelId(removeKey);
            if (!targetId) {
                return { ok: false, error: `Panel '${removeKey}' was not found on this dashboard.` };
            }
            layout = RemovePanelFromLayout(layout, targetId);
        }

        for (const add of mutations.AddPanels ?? []) {
            const currentPanels = ExtractPanelsFromLayout(layout);
            if (currentPanels.some((p) => p.id.toLowerCase() === add.Id.toLowerCase())) {
                return { ok: false, error: `PanelID '${add.Id}' already exists on this dashboard.` };
            }
            const panelObj: DashboardPanel = {
                id: add.Id,
                title: add.Title,
                ...(add.Icon ? { icon: add.Icon } : {}),
                partTypeId: add.PartTypeID,
                config: add.Config,
            };
            let position: PanelPosition = add.Position ?? { placement: 'end' };
            if (position.placement !== 'end') {
                const resolvedRel = resolveExistingPanelId(position.relativeTo);
                if (!resolvedRel) {
                    return { ok: false, error: `relativeTo panel '${position.relativeTo}' was not found.` };
                }
                position = { relativeTo: resolvedRel, placement: position.placement };
            }
            layout = InsertPanel(layout, panelObj, position);
            if (add.WidthPct !== undefined || add.HeightPct !== undefined) {
                layout = ResizePanel(layout, add.Id, { widthPct: add.WidthPct, heightPct: add.HeightPct });
            }
        }

        for (const mv of mutations.MovePanels ?? []) {
            const key = (mv.panelId ?? mv.PanelID ?? '').trim();
            const targetId = resolveExistingPanelId(key);
            if (!targetId) {
                return { ok: false, error: `Panel '${key}' was not found for MovePanels.` };
            }
            const posRes = ParsePanelPosition(mv.position ?? mv.Position);
            if ('error' in posRes) {
                return { ok: false, error: posRes.error };
            }
            if (!posRes.value) {
                return { ok: false, error: `MovePanels for '${key}' requires position.` };
            }
            let pos = posRes.value;
            if (pos.placement !== 'end') {
                const resolvedRel = resolveExistingPanelId(pos.relativeTo);
                if (!resolvedRel) {
                    return { ok: false, error: `MovePanels relativeTo '${pos.relativeTo}' was not found.` };
                }
                pos = { relativeTo: resolvedRel, placement: pos.placement };
            }
            layout = MovePanel(layout, targetId, pos);
        }

        for (const rs of mutations.ResizePanels ?? []) {
            const key = (rs.panelId ?? rs.PanelID ?? '').trim();
            const targetId = resolveExistingPanelId(key);
            if (!targetId) {
                return { ok: false, error: `Panel '${key}' was not found for ResizePanels.` };
            }
            layout = ResizePanel(layout, targetId, {
                widthPct: rs.widthPct ?? rs.WidthPct,
                heightPct: rs.heightPct ?? rs.HeightPct,
            });
        }

        for (const upd of mutations.UpdatePanels ?? []) {
            const key = (upd.panelId ?? upd.PanelID ?? '').trim();
            const targetId = resolveExistingPanelId(key);
            if (!targetId) {
                return { ok: false, error: `Panel '${key}' was not found for UpdatePanels.` };
            }
            const err = updateGoldenLayoutComponentState(layout?.root, targetId, upd);
            if (err) {
                return { ok: false, error: err };
            }
        }
    } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }

    return {
        ok: true,
        config: {
            ...existing,
            layout,
            layoutMode: 'golden-layout',
        },
    };
}

function updateGoldenLayoutComponentState(
    node: unknown,
    targetId: string,
    upd: DashboardPanelUpdateInput
): string | null {
    if (!isPlainObject(node)) return null;
    if (node['type'] === 'component' && isPlainObject(node['componentState'])) {
        const state = node['componentState'] as unknown as DashboardPanel;
        if (state.id === targetId) {
            const nextTitle = (upd.title ?? upd.Title)?.trim();
            if (nextTitle) {
                state.title = nextTitle;
                node['title'] = nextTitle;
            }
            const nextIcon = (upd.icon ?? upd.Icon)?.trim();
            if (nextIcon !== undefined) {
                state.icon = nextIcon || undefined;
            }
            const cfgPatch = upd.config ?? upd.Config;
            if (isPlainObject(cfgPatch)) {
                const partType = ResolvePartTypeName(state.config?.type, state.config as Record<string, unknown>);
                if (!partType) {
                    return `Panel '${state.title}' has an unrecognized part type.`;
                }
                const merged = { ...(state.config ?? {}), ...cfgPatch, type: partType };
                const validated = ValidateDashboardPartConfig(partType, merged);
                if ('error' in validated) {
                    return `Panel '${state.title}': ${validated.error}`;
                }
                state.config = validated.config;
            }
            return null;
        }
    }
    const content = node['content'];
    if (Array.isArray(content)) {
        for (const child of content) {
            const err = updateGoldenLayoutComponentState(child, targetId, upd);
            if (err) return err;
        }
    }
    return null;
}

/** Summarizes a dashboard's `UIConfigDetails` JSON into layout mode, panels, and simplified Golden Layout tree. */
export function SummarizeDashboardConfigJson(rawJson: string | null | undefined): {
    LayoutMode: DashboardLayoutMode;
    Panels: ParsedDashboardPanelEntry[];
    LayoutTree: SimplifiedLayoutNode | null;
} {
    const parsed = ParseDashboardConfig(rawJson);
    let layoutTree: SimplifiedLayoutNode | null = null;
    if (parsed.LayoutMode === 'golden-layout') {
        const rawObj = ParseRawDashboardConfigObject(rawJson);
        layoutTree = SimplifyLayout(rawObj.layout);
    }
    return {
        LayoutMode: parsed.LayoutMode,
        Panels: parsed.Panels,
        LayoutTree: layoutTree,
    };
}

/** Builds the canonical Explorer deep-link URL and `OpenResourceCommand` for a dashboard. */
export function BuildDashboardNavigationOutputs(
    dashboardId: string,
    dashboardName: string
): {
    DeepLinkUrl: string;
    OpenResourceCommand: OpenResourceCommand;
} {
    const encodedId = encodeURIComponent(dashboardId);
    const deepLinkUrl = `/app/Dashboards/dashboard/${encodedId}`;
    const openResourceCommand: OpenResourceCommand = {
        type: 'open:resource',
        label: `Open "${dashboardName}" Dashboard`,
        icon: 'fa-solid fa-table-cells-large',
        resourceType: 'Dashboard',
        resourceId: dashboardId,
        mode: 'view',
        parameters: {
            dashboardId,
            deepLinkUrl,
        },
    };
    return {
        DeepLinkUrl: deepLinkUrl,
        OpenResourceCommand: openResourceCommand,
    };
}

/** Returns true when an artifact type name renders well inside a dashboard Artifact panel. */
export function ArtifactTypeFitsDashboard(typeName: string | null | undefined): boolean {
    const clean = (typeName ?? '').trim().toLowerCase();
    return Boolean(clean && DASHBOARD_ARTIFACT_TYPE_NAMES.some((t) => t.toLowerCase() === clean));
}

/** Ranks candidate sources by exact match, prefix match, name contains, and description contains. */
export function RankDashboardSources<T extends { name: string; description: string | null }>(
    items: readonly T[],
    query: string,
    limit: number
): T[] {
    const count = Math.max(0, limit);
    const needle = query.trim().toLowerCase();
    if (!needle) {
        return [...items].sort((a, b) => a.name.localeCompare(b.name)).slice(0, count);
    }
    return items
        .map((item, index) => ({ item, index, tier: matchTier(item, needle) }))
        .filter((entry) => entry.tier >= 0)
        .sort((a, b) => a.tier - b.tier || a.index - b.index)
        .slice(0, count)
        .map((entry) => entry.item);
}

function matchTier(item: { name: string; description: string | null }, needle: string): number {
    const name = item.name.trim().toLowerCase();
    if (name === needle) return 0;
    if (name.startsWith(needle)) return 1;
    if (name.includes(needle)) return 2;
    return (item.description ?? '').toLowerCase().includes(needle) ? 3 : -1;
}
