/**
 * @fileoverview Unified cross-platform serializer & parser for `MJ: Dashboards.UIConfigDetails`.
 *
 * Handles both Golden Layout (`{ layout: { root } }`) and layered Card Grid layouts
 * (`{ layoutMode: 'card-grid', cardGrid: { ... } }`), delegating Card Grid role resolution and
 * flat user overrides to {@link ResolveLayeredCardGridLayout} and part-type recognition to
 * {@link KindFromPartType} / {@link PartTypeIdForKind}.
 *
 * Pure TypeScript — zero DOM, zero Angular, zero React Native dependencies.
 */

import { NormalizeUUID, OrdinalCompare, UUIDMap, UUIDsEqual } from '@memberjunction/global';
import {
    IsJsonObject,
    IsNonEmptyString,
    IsPlainObject,
    IsWidgetSurface,
    type JsonObject,
    type JsonValue,
    type RuntimeValue,
    type WidgetSurface,
} from '@memberjunction/interactive-component-types';
import {
    DEFAULT_CARD_GRID_COL_SPAN,
    DEFAULT_CARD_GRID_COLUMNS,
    DEFAULT_CARD_GRID_GAP_PX,
    DEFAULT_CARD_GRID_ROW_SPAN,
} from './card-grid-geometry.js';
import {
    ResolveLayeredCardGridLayout,
    type CardGridLayoutConfig,
    type CardGridPlacement,
    type CardGridPlacementConfig,
    type CardGridRoleLayout,
    type CardGridUserOverrides,
    type CardGridUserPlacementOverride,
    type CardGridWidgetRef,
} from './card-grid-layout.js';
import type { DashboardLayoutMode } from './dashboard-types.js';
import {
    ARTIFACT_PART_TYPE_ID,
    COMPONENT_PART_TYPE_ID,
    KindFromPartType,
    PartTypeIdForKind,
    QUERY_PART_TYPE_ID,
    VIEW_PART_TYPE_ID,
    WEB_URL_PART_TYPE_ID,
    type DashboardPartKind,
} from './part-type-registry.js';

/** Two panels per row on desktop Golden Layout rows so dashboards read as grids rather than lists. */
const PANELS_PER_ROW = 2; // 2-up desktop Golden Layout row grouping

/** One panel a user or metadata definition placed on a dashboard. */
export interface DashboardPanelSpec {
    QueryID?: string;
    ArtifactID?: string;
    ViewID?: string;
    Url?: string;
    ComponentName?: string;
    ComponentNamespace?: string;
    ComponentVersion?: string;
    CompiledWidgetClassName?: string;
    PlacementID?: string;
    Props?: JsonObject;
    ColSpan?: number;
    RowSpan?: number;
    Order?: number;
    Locked?: boolean;
    Surface?: WidgetSurface;
    Title: string;
}

/** Options controlling {@link BuildDashboardConfig}. */
export interface BuildDashboardConfigOptions {
    LayoutMode?: DashboardLayoutMode;
    Columns?: number;
    GapPx?: number;
    Surface?: WidgetSurface;
}

/** Options controlling {@link ParseDashboardConfig}. */
export interface ParseDashboardConfigOptions {
    UserRoleIds?: readonly string[];
    UserOverrides?: CardGridUserOverrides | JsonObject | null;
    PartTypeNameById?: ReadonlyMap<string, string>;
}

/** Normalized parsed panel entry emitted by {@link ParseDashboardConfig}. */
export interface ParsedDashboardPanelEntry {
    Id: string;
    Title: string;
    PartTypeID: string;
    Kind: DashboardPartKind;
    TypeName: string;
    Config: JsonObject;
    PlacementId?: string;
    ColSpan?: number;
    RowSpan?: number;
    Order?: number;
    Locked?: boolean;
    Surface?: WidgetSurface;
}

/** Normalized parsed dashboard configuration emitted by {@link ParseDashboardConfig}. */
export interface ParsedDashboardConfig {
    LayoutMode: DashboardLayoutMode;
    Panels: ParsedDashboardPanelEntry[];
    CardGridColumns?: number;
    CardGridGapPx?: number;
    WinningScope?: 'role' | 'global';
    WinningRoleId?: string | null;
}

interface LayoutNode {
    type?: string;
    content?: LayoutNode[];
    title?: string;
    width?: number;
    height?: number;
    componentName?: string;
    componentState?: JsonObject;
}

function isComponentPanelSpec(panel: DashboardPanelSpec): boolean {
    return IsNonEmptyString(panel.ComponentName) || IsNonEmptyString(panel.CompiledWidgetClassName);
}

function buildPanelPartConfig(panel: DashboardPanelSpec): { PartTypeId: string; Config: JsonObject } {
    if (isComponentPanelSpec(panel)) {
        const config: JsonObject = { type: 'Component' };
        if (IsNonEmptyString(panel.ComponentName)) config['componentName'] = panel.ComponentName.trim();
        if (IsNonEmptyString(panel.ComponentNamespace)) config['componentNamespace'] = panel.ComponentNamespace.trim();
        if (IsNonEmptyString(panel.ComponentVersion)) config['componentVersion'] = panel.ComponentVersion.trim();
        if (IsNonEmptyString(panel.CompiledWidgetClassName)) config['compiledWidgetClassName'] = panel.CompiledWidgetClassName.trim();
        if (panel.Props && IsJsonObject(panel.Props)) config['props'] = panel.Props;
        return { PartTypeId: COMPONENT_PART_TYPE_ID, Config: config };
    }
    if (IsNonEmptyString(panel.ArtifactID)) {
        return { PartTypeId: ARTIFACT_PART_TYPE_ID, Config: { type: 'Artifact', artifactId: panel.ArtifactID } };
    }
    if (IsNonEmptyString(panel.ViewID)) {
        return { PartTypeId: VIEW_PART_TYPE_ID, Config: { type: 'View', viewId: panel.ViewID } };
    }
    if (IsNonEmptyString(panel.Url)) {
        return { PartTypeId: WEB_URL_PART_TYPE_ID, Config: { type: 'WebURL', url: panel.Url } };
    }
    return { PartTypeId: QUERY_PART_TYPE_ID, Config: { type: 'Query', queryId: panel.QueryID ?? null } };
}

function buildGoldenLayoutComponentNode(panel: DashboardPanelSpec, index: number): LayoutNode {
    const { PartTypeId, Config } = buildPanelPartConfig(panel);
    const id = IsNonEmptyString(panel.PlacementID) ? panel.PlacementID.trim() : `part-${index + 1}`;
    return {
        type: 'component',
        componentName: 'dashboard-part',
        title: panel.Title,
        componentState: {
            id,
            title: panel.Title,
            partTypeId: PartTypeId,
            config: Config,
        },
    };
}

function buildCardGridConfigJson(
    panels: readonly DashboardPanelSpec[],
    options: BuildDashboardConfigOptions,
): string {
    const columns = typeof options.Columns === 'number' && Number.isFinite(options.Columns) && options.Columns > 0
        ? Math.floor(options.Columns)
        : DEFAULT_CARD_GRID_COLUMNS;
    const gapPx = typeof options.GapPx === 'number' && Number.isFinite(options.GapPx) && options.GapPx >= 0
        ? Math.floor(options.GapPx)
        : DEFAULT_CARD_GRID_GAP_PX;
    const surface: WidgetSurface = options.Surface ?? 'dashboard';

    const placements: CardGridPlacement[] = panels.map((panel, index) => {
        const placementId = IsNonEmptyString(panel.PlacementID) ? panel.PlacementID.trim() : `part-${index + 1}`;
        const { Config } = buildPanelPartConfig(panel);
        const widgetRef: CardGridWidgetRef = {};
        if (IsNonEmptyString(panel.ComponentName)) widgetRef.componentName = panel.ComponentName.trim();
        if (IsNonEmptyString(panel.ComponentNamespace)) widgetRef.componentNamespace = panel.ComponentNamespace.trim();
        if (IsNonEmptyString(panel.ComponentVersion)) widgetRef.componentVersion = panel.ComponentVersion.trim();
        if (IsNonEmptyString(panel.CompiledWidgetClassName)) widgetRef.compiledWidgetClassName = panel.CompiledWidgetClassName.trim();

        return {
            placementId,
            widgetRef,
            title: panel.Title,
            colSpan: typeof panel.ColSpan === 'number' && Number.isFinite(panel.ColSpan) && panel.ColSpan > 0
                ? Math.floor(panel.ColSpan)
                : DEFAULT_CARD_GRID_COL_SPAN,
            rowSpan: typeof panel.RowSpan === 'number' && Number.isFinite(panel.RowSpan) && panel.RowSpan > 0
                ? Math.floor(panel.RowSpan)
                : DEFAULT_CARD_GRID_ROW_SPAN,
            order: typeof panel.Order === 'number' && Number.isFinite(panel.Order) ? panel.Order : index,
            locked: panel.Locked === true,
            surface: panel.Surface ?? surface,
            config: Config as CardGridPlacementConfig,
        };
    });

    const cardGrid: CardGridLayoutConfig = {
        columns,
        gapPx,
        surface,
        globalLayout: { columns, gapPx, placements },
    };

    return JSON.stringify({
        layout: null,
        layoutMode: 'card-grid',
        cardGrid,
    });
}

/**
 * Builds the `UIConfigDetails` JSON string for a set of panels.
 * Defaults to Golden Layout (`'golden-layout'`) and supports layered `'card-grid'` layouts.
 */
export function BuildDashboardConfig(
    panels: readonly DashboardPanelSpec[],
    options: BuildDashboardConfigOptions = {},
): string {
    if (options.LayoutMode === 'card-grid') {
        return buildCardGridConfigJson(panels, options);
    }

    const rows: LayoutNode[] = [];
    for (let i = 0; i < panels.length; i += PANELS_PER_ROW) {
        const slice = panels.slice(i, i + PANELS_PER_ROW);
        rows.push({
            type: 'row',
            content: slice.map((p, j) => buildGoldenLayoutComponentNode(p, i + j)),
        });
    }

    return JSON.stringify({
        layout: {
            settings: { hasHeaders: true, showPopoutIcon: false, showCloseIcon: true },
            root: rows.length === 0
                ? { type: 'column', content: [] }
                : { type: 'column', content: rows },
        },
    });
}

function normalizePositiveInt(value: RuntimeValue, fallback: number): number {
    return typeof value === 'number' && Number.isFinite(value) && value >= 1 ? Math.floor(value) : fallback;
}

function normalizeNonNegativeInt(value: RuntimeValue, fallback: number): number {
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : fallback;
}

function coercePlacements(raw: RuntimeValue): CardGridPlacement[] {
    if (!Array.isArray(raw)) return [];
    const out: CardGridPlacement[] = [];
    for (let idx = 0; idx < raw.length; idx++) {
        const item = raw[idx];
        if (!IsPlainObject(item)) continue;
        const rawId = Reflect.get(item, 'placementId');
        const placementId = typeof rawId === 'string' && rawId.trim().length > 0 ? rawId.trim() : `placement-${idx + 1}`;
        const rawRef = Reflect.get(item, 'widgetRef');
        const widgetRef: CardGridWidgetRef = IsPlainObject(rawRef) ? (rawRef as CardGridWidgetRef) : {};
        const rawTitle = Reflect.get(item, 'title');
        const rawIcon = Reflect.get(item, 'icon');
        const rawColSpan = Reflect.get(item, 'colSpan');
        const rawRowSpan = Reflect.get(item, 'rowSpan');
        const rawOrder = Reflect.get(item, 'order');
        const rawConfig = Reflect.get(item, 'config');
        const rawSurface = Reflect.get(item, 'surface');

        out.push({
            placementId,
            widgetRef,
            title: typeof rawTitle === 'string' ? rawTitle : undefined,
            icon: typeof rawIcon === 'string' ? rawIcon : undefined,
            colSpan: typeof rawColSpan === 'number' && Number.isFinite(rawColSpan) ? Math.floor(rawColSpan) : DEFAULT_CARD_GRID_COL_SPAN,
            rowSpan: typeof rawRowSpan === 'number' && Number.isFinite(rawRowSpan) ? Math.floor(rawRowSpan) : DEFAULT_CARD_GRID_ROW_SPAN,
            order: typeof rawOrder === 'number' && Number.isFinite(rawOrder) ? rawOrder : idx,
            locked: Reflect.get(item, 'locked') === true,
            config: IsJsonObject(rawConfig) ? (rawConfig as CardGridPlacementConfig) : undefined,
            surface: IsWidgetSurface(rawSurface) ? rawSurface : undefined,
        });
    }
    return out;
}

function coerceRoleLayouts(raw: RuntimeValue): CardGridRoleLayout[] {
    if (!Array.isArray(raw)) return [];
    const out: CardGridRoleLayout[] = [];
    for (const item of raw) {
        if (!IsPlainObject(item) || typeof Reflect.get(item, 'roleId') !== 'string') continue;
        const rawRoleName = Reflect.get(item, 'roleName');
        const rawPriority = Reflect.get(item, 'priority');
        const rawCols = Reflect.get(item, 'columns');
        const rawGap = Reflect.get(item, 'gapPx');
        out.push({
            roleId: String(Reflect.get(item, 'roleId')),
            roleName: typeof rawRoleName === 'string' ? rawRoleName : undefined,
            priority: typeof rawPriority === 'number' && Number.isFinite(rawPriority) ? rawPriority : 0,
            columns: typeof rawCols === 'number' && Number.isFinite(rawCols) ? Math.floor(rawCols) : undefined,
            gapPx: typeof rawGap === 'number' && Number.isFinite(rawGap) ? Math.floor(rawGap) : undefined,
            placements: coercePlacements(Reflect.get(item, 'placements')),
        });
    }
    return out;
}

function coerceUserOverrides(raw: RuntimeValue): CardGridUserOverrides | null {
    if (!IsPlainObject(raw)) return null;
    const rawPlacements = Reflect.get(raw, 'placements');
    if (!IsPlainObject(rawPlacements)) return null;

    const placements: Record<string, CardGridUserPlacementOverride> = {};
    for (const [key, value] of Object.entries(rawPlacements)) {
        if (!IsPlainObject(value)) continue;
        const pid = Reflect.get(value, 'placementId');
        const colSpan = Reflect.get(value, 'colSpan');
        const rowSpan = Reflect.get(value, 'rowSpan');
        const order = Reflect.get(value, 'order');
        const hidden = Reflect.get(value, 'hidden');
        const config = Reflect.get(value, 'config');
        placements[key] = {
            placementId: typeof pid === 'string' && pid.length > 0 ? pid : key,
            colSpan: typeof colSpan === 'number' ? colSpan : undefined,
            rowSpan: typeof rowSpan === 'number' ? rowSpan : undefined,
            order: typeof order === 'number' ? order : undefined,
            hidden: typeof hidden === 'boolean' ? hidden : undefined,
            config: IsJsonObject(config) ? (config as CardGridPlacementConfig) : undefined,
        };
    }
    const rawAdded = Reflect.get(raw, 'addedPlacements');
    const addedPlacements = Array.isArray(rawAdded) ? coercePlacements(rawAdded) : undefined;
    return {
        placements,
        ...(addedPlacements && addedPlacements.length > 0 ? { addedPlacements } : {}),
    };
}

function parseCardGridConfig(
    rawCardGrid: JsonObject,
    options: ParseDashboardConfigOptions,
): ParsedDashboardConfig {
    const defaultCols = normalizePositiveInt(rawCardGrid['columns'], DEFAULT_CARD_GRID_COLUMNS);
    const defaultGap = normalizeNonNegativeInt(rawCardGrid['gapPx'], DEFAULT_CARD_GRID_GAP_PX);
    const defaultSurface: WidgetSurface = IsWidgetSurface(rawCardGrid['surface']) ? rawCardGrid['surface'] : 'dashboard';

    const rawGlobal = IsJsonObject(rawCardGrid['globalLayout']) ? rawCardGrid['globalLayout'] : undefined;
    const rawDirectPlacements = coercePlacements(rawCardGrid['placements']);
    const globalPlacements = rawGlobal ? coercePlacements(rawGlobal['placements']) : undefined;

    const normalizedConfig: CardGridLayoutConfig = {
        columns: defaultCols,
        gapPx: defaultGap,
        surface: defaultSurface,
        roleLayouts: coerceRoleLayouts(rawCardGrid['roleLayouts']),
        globalLayout: rawGlobal
            ? {
                columns: normalizePositiveInt(rawGlobal['columns'], defaultCols),
                gapPx: normalizeNonNegativeInt(rawGlobal['gapPx'], defaultGap),
                placements: globalPlacements && globalPlacements.length > 0 ? globalPlacements : rawDirectPlacements,
            }
            : { placements: rawDirectPlacements },
        userOverrides: coerceUserOverrides(rawCardGrid['userOverrides']) ?? undefined,
    };

    const explicitOverrides = options.UserOverrides !== undefined
        ? coerceUserOverrides(options.UserOverrides as RuntimeValue)
        : undefined;

    const resolved = ResolveLayeredCardGridLayout(normalizedConfig, {
        userRoleIds: options.UserRoleIds,
        userOverrides: explicitOverrides !== undefined ? explicitOverrides : normalizedConfig.userOverrides ?? null,
        surface: defaultSurface,
    });

    const entries: ParsedDashboardPanelEntry[] = resolved.Placements.map((placement) => {
        const mergedConfig: JsonObject = IsJsonObject(placement.config)
            ? { ...(placement.config as JsonObject) }
            : {};

        const widgetRef = placement.widgetRef;
        if (IsNonEmptyString(widgetRef.componentName) && !IsNonEmptyString(mergedConfig['componentName'])) {
            mergedConfig['componentName'] = widgetRef.componentName.trim();
        }
        if (IsNonEmptyString(widgetRef.componentNamespace) && !IsNonEmptyString(mergedConfig['componentNamespace'])) {
            mergedConfig['componentNamespace'] = widgetRef.componentNamespace.trim();
        }
        if (IsNonEmptyString(widgetRef.componentVersion) && !IsNonEmptyString(mergedConfig['componentVersion'])) {
            mergedConfig['componentVersion'] = widgetRef.componentVersion.trim();
        }
        if (IsNonEmptyString(widgetRef.compiledWidgetClassName) && !IsNonEmptyString(mergedConfig['compiledWidgetClassName'])) {
            mergedConfig['compiledWidgetClassName'] = widgetRef.compiledWidgetClassName.trim();
        }

        const configType = typeof mergedConfig['type'] === 'string' ? mergedConfig['type'].trim() : '';
        const hasComponentRef = IsNonEmptyString(mergedConfig['componentName']) || IsNonEmptyString(mergedConfig['compiledWidgetClassName']);
        const resolvedTypeName = configType
            || (hasComponentRef
                ? 'Component'
                : IsNonEmptyString(mergedConfig['queryId'])
                    ? 'Query'
                    : IsNonEmptyString(mergedConfig['artifactId'])
                        ? 'Artifact'
                        : IsNonEmptyString(mergedConfig['viewId'])
                            ? 'View'
                            : IsNonEmptyString(mergedConfig['url'])
                                ? 'WebURL'
                                : (widgetRef.partTypeName?.trim() || 'Custom'));
        if (!configType) {
            mergedConfig['type'] = resolvedTypeName;
        }

        const kind = KindFromPartType(resolvedTypeName, hasComponentRef ? COMPONENT_PART_TYPE_ID : undefined);
        const title = IsNonEmptyString(placement.title)
            ? placement.title.trim()
            : IsNonEmptyString(mergedConfig['componentName'])
                ? String(mergedConfig['componentName']).trim()
                : resolvedTypeName;

        return {
            Id: placement.placementId,
            Title: title,
            PartTypeID: PartTypeIdForKind(kind),
            Kind: kind,
            TypeName: resolvedTypeName,
            Config: mergedConfig,
            PlacementId: placement.placementId,
            ColSpan: placement.colSpan,
            RowSpan: placement.rowSpan,
            Order: placement.order,
            Locked: placement.locked,
            Surface: placement.surface,
        };
    });

    entries.sort((a, b) => {
        const orderA = a.Order ?? 0;
        const orderB = b.Order ?? 0;
        if (orderA !== orderB) return orderA - orderB;
        return OrdinalCompare(a.PlacementId ?? a.Id, b.PlacementId ?? b.Id);
    });

    return {
        LayoutMode: 'card-grid',
        Panels: entries,
        CardGridColumns: resolved.Columns,
        CardGridGapPx: resolved.GapPx,
        WinningScope: resolved.WinningScope,
        WinningRoleId: resolved.WinningRoleId ? NormalizeUUID(resolved.WinningRoleId) : null,
    };
}

function collectGoldenLayoutStates(root: JsonObject | undefined): JsonObject[] {
    const out: JsonObject[] = [];
    const visit = (node: RuntimeValue): void => {
        if (!IsJsonObject(node)) return;
        if (node['type'] === 'component' && IsJsonObject(node['componentState'])) {
            out.push(node['componentState']);
        }
        const content = node['content'];
        if (Array.isArray(content)) {
            for (const child of content) {
                visit(child);
            }
        }
    };
    visit(root);
    return out;
}

function resolveGoldenLayoutTypeName(
    partTypeId: string,
    config: JsonObject,
    partTypeNameLookup?: UUIDMap<string>,
): string {
    if (partTypeId && partTypeNameLookup) {
        const mapped = partTypeNameLookup.Get(partTypeId);
        if (mapped) return mapped;
    }
    if (UUIDsEqual(partTypeId, COMPONENT_PART_TYPE_ID)) return 'Component';
    if (UUIDsEqual(partTypeId, QUERY_PART_TYPE_ID)) return 'Query';
    if (UUIDsEqual(partTypeId, ARTIFACT_PART_TYPE_ID)) return 'Artifact';
    if (UUIDsEqual(partTypeId, VIEW_PART_TYPE_ID)) return 'View';
    if (UUIDsEqual(partTypeId, WEB_URL_PART_TYPE_ID)) return 'WebURL';

    const configType = typeof config['type'] === 'string' ? config['type'].trim() : '';
    if (configType) return configType;

    if (IsNonEmptyString(config['componentName']) || IsNonEmptyString(config['compiledWidgetClassName'])) return 'Component';
    if (IsNonEmptyString(config['queryId'])) return 'Query';
    if (IsNonEmptyString(config['artifactId'])) return 'Artifact';
    if (IsNonEmptyString(config['viewId'])) return 'View';
    if (IsNonEmptyString(config['url'])) return 'WebURL';
    return 'Custom';
}

/**
 * Parses `MJ: Dashboards.UIConfigDetails` across both Golden Layout and layered Card Grid configs.
 * Tolerant of malformed JSON (returns an empty Golden Layout config rather than throwing).
 */
export function ParseDashboardConfig(
    uiConfigDetails: string | null | undefined,
    options: ParseDashboardConfigOptions = {},
): ParsedDashboardConfig {
    if (!uiConfigDetails?.trim()) {
        return { LayoutMode: 'golden-layout', Panels: [] };
    }
    let parsedRaw: JsonValue;
    try {
        parsedRaw = JSON.parse(uiConfigDetails) as JsonValue;
    } catch {
        return { LayoutMode: 'golden-layout', Panels: [] };
    }
    if (!IsJsonObject(parsedRaw)) {
        return { LayoutMode: 'golden-layout', Panels: [] };
    }

    const layoutModeRaw = parsedRaw['layoutMode'];
    const rawCardGrid = IsJsonObject(parsedRaw['cardGrid']) ? parsedRaw['cardGrid'] : undefined;
    if (layoutModeRaw === 'card-grid' && rawCardGrid) {
        return parseCardGridConfig(rawCardGrid, options);
    }

    const layoutObj = IsJsonObject(parsedRaw['layout']) ? parsedRaw['layout'] : undefined;
    const rootObj = layoutObj && IsJsonObject(layoutObj['root']) ? layoutObj['root'] : undefined;
    if (!rootObj && rawCardGrid) {
        return parseCardGridConfig(rawCardGrid, options);
    }

    const partTypeNameLookup = options.PartTypeNameById
        ? new UUIDMap<string>(options.PartTypeNameById)
        : undefined;
    const rawStates = collectGoldenLayoutStates(rootObj);
    const panels: ParsedDashboardPanelEntry[] = rawStates.map((state, idx) => {
        const config = IsJsonObject(state['config']) ? state['config'] : {};
        const partTypeId = typeof state['partTypeId'] === 'string' ? state['partTypeId'] : '';
        const typeName = resolveGoldenLayoutTypeName(partTypeId, config, partTypeNameLookup);
        const kind = KindFromPartType(typeName, partTypeId);
        const id = typeof state['id'] === 'string' && state['id'] ? state['id'] : `part-${idx}`;
        const title = typeof state['title'] === 'string' && state['title'] ? state['title'] : (typeName || 'Panel');
        return {
            Id: id,
            Title: title,
            PartTypeID: partTypeId,
            Kind: kind,
            TypeName: typeName,
            Config: config,
            PlacementId: id,
        };
    });

    return { LayoutMode: 'golden-layout', Panels: panels };
}

/**
 * Reads panels back out of a saved `UIConfigDetails` JSON string in layout order.
 * The inverse of {@link BuildDashboardConfig}. Tolerant of malformed JSON.
 */
export function ReadDashboardPanelSpecs(uiConfigDetails: string | null | undefined): DashboardPanelSpec[] {
    const parsed = ParseDashboardConfig(uiConfigDetails);
    const out: DashboardPanelSpec[] = [];
    for (const panel of parsed.Panels) {
        const queryId = panel.Config['queryId'];
        const artifactId = panel.Config['artifactId'];
        const viewId = panel.Config['viewId'];
        const url = panel.Config['url'];
        const componentName = panel.Config['componentName'];
        const compiledWidgetClassName = panel.Config['compiledWidgetClassName'];

        if (typeof queryId === 'string' && queryId.length > 0) {
            out.push({ QueryID: queryId, Title: panel.Title });
        } else if (typeof artifactId === 'string' && artifactId.length > 0) {
            out.push({ ArtifactID: artifactId, Title: panel.Title });
        } else if (typeof viewId === 'string' && viewId.length > 0) {
            out.push({ ViewID: viewId, Title: panel.Title });
        } else if (typeof url === 'string' && url.length > 0) {
            out.push({ Url: url, Title: panel.Title });
        } else if (
            panel.Kind === 'component'
            && ((typeof componentName === 'string' && componentName.length > 0)
                || (typeof compiledWidgetClassName === 'string' && compiledWidgetClassName.length > 0))
        ) {
            const entry: DashboardPanelSpec = { Title: panel.Title };
            if (typeof componentName === 'string' && componentName.length > 0) entry.ComponentName = componentName;
            if (typeof panel.Config['componentNamespace'] === 'string' && panel.Config['componentNamespace']) {
                entry.ComponentNamespace = panel.Config['componentNamespace'];
            }
            if (typeof panel.Config['componentVersion'] === 'string' && panel.Config['componentVersion']) {
                entry.ComponentVersion = panel.Config['componentVersion'];
            }
            if (typeof compiledWidgetClassName === 'string' && compiledWidgetClassName.length > 0) {
                entry.CompiledWidgetClassName = compiledWidgetClassName;
            }
            if (panel.PlacementId) entry.PlacementID = panel.PlacementId;
            if (IsJsonObject(panel.Config['props'])) entry.Props = panel.Config['props'];
            out.push(entry);
        }
    }
    return out;
}

/** Backward-compatible alias for {@link ReadDashboardPanelSpecs}. */
export function ReadDashboardQueryIDs(uiConfigDetails: string | null | undefined): DashboardPanelSpec[] {
    return ReadDashboardPanelSpecs(uiConfigDetails);
}
