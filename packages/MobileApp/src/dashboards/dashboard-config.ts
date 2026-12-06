/**
 * @fileoverview Writing and parsing dashboard layouts shared between MobileApp and MJ Explorer.
 *
 * Supports both Golden Layout (`{ layout: { root } }`) and One Contract Wave S1/S2 layered
 * Card Grid layouts (`{ layoutMode: 'card-grid', cardGrid: { ... } }`), including first-class
 * `Component` dashboard parts (`COMPONENT_PART_TYPE_ID`).
 *
 * Pure, and free of any React Native or MJ-entity import, so cross-client compatibility is
 * directly unit-testable.
 */

import { NormalizeUUID, OrdinalCompare, UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import {
    IsJsonObject,
    IsNonEmptyString,
    IsPlainObject,
    IsWidgetSurface,
    type JsonObject,
    type JsonValue,
    type RuntimeValue,
    type WidgetSizeClass,
    type WidgetSurface,
} from '@memberjunction/interactive-component-types';

/** `MJ: Dashboard Part Types` id for a View panel. */
export const VIEW_PART_TYPE_ID = '6C975185-297C-420D-BD59-F5402AF35399';

/** `MJ: Dashboard Part Types` id for a Query panel. */
export const QUERY_PART_TYPE_ID = '0EBDB415-EE18-46D4-B12E-03F3770921BA';

/** `MJ: Dashboard Part Types` id for an Artifact panel. */
export const ARTIFACT_PART_TYPE_ID = '7191FBEE-C686-4D5F-94BA-1B4C6BF700C5';

/** `MJ: Dashboard Part Types` id for a WebURL panel. */
export const WEB_URL_PART_TYPE_ID = '549188C0-01B3-453C-9985-D6B5AF8F789C';

/** `MJ: Dashboard Part Types` id for a Component panel (`ComponentPanelRenderer`). */
export const COMPONENT_PART_TYPE_ID = 'D853C60E-B179-4B80-BFF3-B3BAF7A6559F';

/** Normalized dashboard part kind supported by MobileApp. */
export type MobileDashboardPartKind = 'view' | 'query' | 'artifact' | 'component' | 'weburl' | 'unknown';

/** Dashboard layout mode (`golden-layout` default or `card-grid`). */
export type MobileDashboardLayoutMode = 'golden-layout' | 'card-grid';

/** Default column count for Card Grid layouts when omitted. */
export const DEFAULT_CARD_GRID_COLUMNS = 12; // Standard 12-column responsive grid matching Explorer CardGrid

/** Default gap in pixels between Card Grid placements when omitted. */
export const DEFAULT_CARD_GRID_GAP_PX = 16; // Standard 16px gutter matching --mj-space-4

/** Default column span for a Card Grid placement when omitted. */
export const DEFAULT_CARD_GRID_COL_SPAN = 4; // One-third width in a 12-column grid

/** Default row span for a Card Grid placement when omitted. */
export const DEFAULT_CARD_GRID_ROW_SPAN = 1; // Single grid row height default

/**
 * How many panels sit side by side on a desktop Golden Layout row.
 *
 * Two, because a dashboard of one-per-row reads as a list rather than a dashboard on desktop,
 * while mobile stacks every panel vertically.
 */
const PANELS_PER_ROW = 2; // 2-up desktop Golden Layout row grouping

/**
 * One panel a user or metadata definition placed on a dashboard.
 */
export type DashboardPanelSpec = {
    /** `MJ: Queries.ID` when the panel runs a query. */
    QueryID?: string;
    /** `MJ: Conversation Artifacts.ID` when the panel shows an artifact. */
    ArtifactID?: string;
    /** Registered `MJ: Components.Name` when the panel mounts an interactive component or widget. */
    ComponentName?: string;
    /** Optional `MJ: Components.Namespace` for a component panel. */
    ComponentNamespace?: string;
    /** Optional `MJ: Components.Version` for a component panel. */
    ComponentVersion?: string;
    /** Optional compiled widget ClassFactory key (`compiledWidgetClassName`, P13). */
    CompiledWidgetClassName?: string;
    /** Optional stable placement ID for Card Grid layouts and `WidgetHostProps.placementId`. */
    PlacementID?: string;
    /** Optional static widget prop values configured on this panel. */
    Props?: JsonObject;
    /** Optional Card Grid column span. */
    ColSpan?: number;
    /** Optional Card Grid row span. */
    RowSpan?: number;
    /** Optional Card Grid display order. */
    Order?: number;
    /** Optional lock flag preventing user overrides on Card Grid placements. */
    Locked?: boolean;
    /** Optional target widget surface (defaults to `'dashboard'`). */
    Surface?: WidgetSurface;
    /** Panel heading. */
    Title: string;
};

/** Options controlling {@link BuildDashboardConfig}. */
export interface BuildDashboardConfigOptions {
    /** Layout mode to emit (`'golden-layout'` default or `'card-grid'`). */
    LayoutMode?: MobileDashboardLayoutMode;
    /** Card Grid column count when `LayoutMode === 'card-grid'`. */
    Columns?: number;
    /** Card Grid gap in pixels when `LayoutMode === 'card-grid'`. */
    GapPx?: number;
    /** Default widget surface when `LayoutMode === 'card-grid'`. */
    Surface?: WidgetSurface;
}

/** Options controlling {@link ParseDashboardConfig}. */
export interface ParseDashboardConfigOptions {
    /** Current user's role IDs (`MJ: Roles.ID`) used to select a winning Card Grid role layer. */
    UserRoleIds?: readonly string[];
    /** Optional explicit flat user overrides JSON map keyed by `placementId`. */
    UserOverrides?: JsonObject | null;
    /** Optional lookup map of `MJ: Dashboard Part Types.ID` -> `Name`. */
    PartTypeNameById?: ReadonlyMap<string, string>;
}

/** Widget reference inside a Card Grid placement. */
type CardGridWidgetRefShape = {
    componentName?: string;
    componentNamespace?: string;
    componentVersion?: string;
    compiledWidgetClassName?: string;
};

/** A single Card Grid placement definition. */
type CardGridPlacementShape = {
    placementId: string;
    widgetRef?: CardGridWidgetRefShape;
    title?: string;
    icon?: string;
    colSpan?: number;
    rowSpan?: number;
    order?: number;
    locked?: boolean;
    config?: JsonObject;
    surface?: WidgetSurface;
};

/** Base Card Grid layout container. */
type CardGridBaseLayoutShape = {
    columns?: number;
    gapPx?: number;
    placements: CardGridPlacementShape[];
};

/** Role-targeted Card Grid layout layer. */
type CardGridRoleLayoutShape = CardGridBaseLayoutShape & {
    roleId: string;
    roleName?: string;
    priority: number;
};

/** Flat per-placement user override entry. */
type CardGridUserPlacementOverrideShape = {
    placementId: string;
    colSpan?: number;
    rowSpan?: number;
    order?: number;
    hidden?: boolean;
    config?: JsonObject;
};

/** Flat per-user Card Grid override map keyed by `placementId`. */
type CardGridUserOverridesShape = {
    placements: Record<string, CardGridUserPlacementOverrideShape>;
};

/** Card Grid layout configuration stored in `Dashboard.UIConfigDetails`. */
type CardGridLayoutConfigShape = {
    columns?: number;
    gapPx?: number;
    surface?: WidgetSurface;
    globalLayout?: CardGridBaseLayoutShape;
    placements?: CardGridPlacementShape[];
    roleLayouts?: CardGridRoleLayoutShape[];
    userOverrides?: CardGridUserOverridesShape;
};

/** Normalized parsed panel entry emitted by {@link ParseDashboardConfig}. */
export interface ParsedDashboardPanelEntry {
    Id: string;
    Title: string;
    PartTypeID: string;
    Kind: MobileDashboardPartKind;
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
    LayoutMode: MobileDashboardLayoutMode;
    Panels: ParsedDashboardPanelEntry[];
    CardGridColumns?: number;
    CardGridGapPx?: number;
    WinningScope?: 'role' | 'global';
    WinningRoleId?: string | null;
}

/** A Golden Layout node, narrowed to what is written or parsed here. */
type LayoutNode = {
    type?: string;
    content?: LayoutNode[];
    title?: string;
    width?: number;
    height?: number;
    componentName?: string;
    componentState?: JsonObject;
};

/**
 * Resolves a {@link MobileDashboardPartKind} from a Dashboard Part Type name and optional `partTypeId`.
 * Recognizes `COMPONENT_PART_TYPE_ID` (`UUIDsEqual`) as `'component'` even when metadata lookup fails.
 */
export function KindFromPartType(name: string, partTypeId?: string): MobileDashboardPartKind {
    if (IsNonEmptyString(partTypeId)) {
        if (UUIDsEqual(partTypeId, COMPONENT_PART_TYPE_ID)) return 'component';
        if (UUIDsEqual(partTypeId, QUERY_PART_TYPE_ID)) return 'query';
        if (UUIDsEqual(partTypeId, ARTIFACT_PART_TYPE_ID)) return 'artifact';
        if (UUIDsEqual(partTypeId, VIEW_PART_TYPE_ID)) return 'view';
        if (UUIDsEqual(partTypeId, WEB_URL_PART_TYPE_ID)) return 'weburl';
    }
    const normalized = name.trim().toLowerCase();
    if (normalized === 'view') return 'view';
    if (normalized === 'query') return 'query';
    if (normalized === 'artifact') return 'artifact';
    if (normalized === 'component') return 'component';
    if (normalized === 'weburl' || normalized === 'web url' || normalized === 'url') return 'weburl';
    return 'unknown';
}

/**
 * Derives a portable {@link WidgetSizeClass} from Card Grid `colSpan` and `rowSpan` values.
 */
export function DeriveWidgetSizeClass(colSpan?: number, rowSpan?: number): WidgetSizeClass {
    const cols = typeof colSpan === 'number' && Number.isFinite(colSpan) ? colSpan : DEFAULT_CARD_GRID_COL_SPAN;
    const rows = typeof rowSpan === 'number' && Number.isFinite(rowSpan) ? rowSpan : DEFAULT_CARD_GRID_ROW_SPAN;
    if (cols <= 3) return 'sm';
    if (cols >= 8 && rows >= 2) return 'lg';
    if (cols >= 8) return 'wide';
    if (rows >= 2) return 'tall';
    return 'md';
}

function isComponentPanelSpec(panel: DashboardPanelSpec): boolean {
    return IsNonEmptyString(panel.ComponentName) || IsNonEmptyString(panel.CompiledWidgetClassName);
}

function buildPanelPartConfig(panel: DashboardPanelSpec): { PartTypeId: string; Config: JsonObject } {
    if (isComponentPanelSpec(panel)) {
        const config: JsonObject = { type: 'Component' };
        if (IsNonEmptyString(panel.ComponentName)) {
            config['componentName'] = panel.ComponentName.trim();
        }
        if (IsNonEmptyString(panel.ComponentNamespace)) {
            config['componentNamespace'] = panel.ComponentNamespace.trim();
        }
        if (IsNonEmptyString(panel.ComponentVersion)) {
            config['componentVersion'] = panel.ComponentVersion.trim();
        }
        if (IsNonEmptyString(panel.CompiledWidgetClassName)) {
            config['compiledWidgetClassName'] = panel.CompiledWidgetClassName.trim();
        }
        if (panel.Props && IsJsonObject(panel.Props)) {
            config['props'] = panel.Props;
        }
        return { PartTypeId: COMPONENT_PART_TYPE_ID, Config: config };
    }
    if (IsNonEmptyString(panel.ArtifactID)) {
        return {
            PartTypeId: ARTIFACT_PART_TYPE_ID,
            Config: { type: 'Artifact', artifactId: panel.ArtifactID },
        };
    }
    return {
        PartTypeId: QUERY_PART_TYPE_ID,
        Config: { type: 'Query', queryId: panel.QueryID ?? null },
    };
}

/** Builds the Golden Layout component node for one panel. */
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
    const columns =
        typeof options.Columns === 'number' && Number.isFinite(options.Columns) && options.Columns > 0
            ? Math.floor(options.Columns)
            : DEFAULT_CARD_GRID_COLUMNS;
    const gapPx =
        typeof options.GapPx === 'number' && Number.isFinite(options.GapPx) && options.GapPx >= 0
            ? Math.floor(options.GapPx)
            : DEFAULT_CARD_GRID_GAP_PX;
    const surface: WidgetSurface = options.Surface ?? 'dashboard';

    const placements: CardGridPlacementShape[] = panels.map((panel, index) => {
        const placementId = IsNonEmptyString(panel.PlacementID) ? panel.PlacementID.trim() : `part-${index + 1}`;
        const { Config } = buildPanelPartConfig(panel);
        const widgetRef: CardGridWidgetRefShape = {};
        if (IsNonEmptyString(panel.ComponentName)) {
            widgetRef.componentName = panel.ComponentName.trim();
        }
        if (IsNonEmptyString(panel.ComponentNamespace)) {
            widgetRef.componentNamespace = panel.ComponentNamespace.trim();
        }
        if (IsNonEmptyString(panel.ComponentVersion)) {
            widgetRef.componentVersion = panel.ComponentVersion.trim();
        }
        if (IsNonEmptyString(panel.CompiledWidgetClassName)) {
            widgetRef.compiledWidgetClassName = panel.CompiledWidgetClassName.trim();
        }

        const placement: CardGridPlacementShape = {
            placementId,
            widgetRef,
            title: panel.Title,
            colSpan:
                typeof panel.ColSpan === 'number' && Number.isFinite(panel.ColSpan) && panel.ColSpan > 0
                    ? Math.floor(panel.ColSpan)
                    : DEFAULT_CARD_GRID_COL_SPAN,
            rowSpan:
                typeof panel.RowSpan === 'number' && Number.isFinite(panel.RowSpan) && panel.RowSpan > 0
                    ? Math.floor(panel.RowSpan)
                    : DEFAULT_CARD_GRID_ROW_SPAN,
            order: typeof panel.Order === 'number' && Number.isFinite(panel.Order) ? panel.Order : index,
            locked: panel.Locked === true,
            surface: panel.Surface ?? surface,
            config: Config,
        };
        return placement;
    });

    const cardGrid: CardGridLayoutConfigShape = {
        columns,
        gapPx,
        surface,
        globalLayout: {
            columns,
            gapPx,
            placements,
        },
    };

    return JSON.stringify({
        layout: null,
        layoutMode: 'card-grid',
        cardGrid,
    });
}

/**
 * Builds the `UIConfigDetails` value for a set of panels.
 *
 * Defaults to Golden Layout (`'golden-layout'`) for full backward compatibility with existing
 * mobile and desktop dashboards, and supports emitting layered `'card-grid'` layouts when
 * `options.LayoutMode === 'card-grid'`.
 *
 * @param panels The panels, in the order the user arranged them.
 * @param options Optional layout mode and Card Grid defaults.
 * @returns A JSON string ready for `Dashboard.UIConfigDetails`.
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

function selectWinningCardGridRoleLayout(
    roleLayouts: readonly CardGridRoleLayoutShape[] | undefined,
    userRoleIds: readonly string[] | undefined,
): CardGridRoleLayoutShape | null {
    if (!Array.isArray(roleLayouts) || roleLayouts.length === 0 || !Array.isArray(userRoleIds) || userRoleIds.length === 0) {
        return null;
    }
    const userRoleSet = new UUIDSet(userRoleIds);
    const matching = roleLayouts.filter((rl) => IsNonEmptyString(rl.roleId) && userRoleSet.Has(rl.roleId));
    if (matching.length === 0) {
        return null;
    }
    matching.sort((a, b) => {
        if (b.priority !== a.priority) {
            return b.priority - a.priority;
        }
        return OrdinalCompare(NormalizeUUID(a.roleId), NormalizeUUID(b.roleId));
    });
    return matching[0];
}

function extractCardGridPlacements(raw: RuntimeValue): CardGridPlacementShape[] {
    if (!Array.isArray(raw)) return [];
    const out: CardGridPlacementShape[] = [];
    for (const item of raw) {
        if (IsPlainObject(item)) {
            out.push({
                placementId: typeof Reflect.get(item, 'placementId') === 'string' ? String(Reflect.get(item, 'placementId')) : '',
                widgetRef: IsPlainObject(Reflect.get(item, 'widgetRef'))
                    ? (Reflect.get(item, 'widgetRef') as CardGridWidgetRefShape)
                    : undefined,
                title: typeof Reflect.get(item, 'title') === 'string' ? String(Reflect.get(item, 'title')) : undefined,
                icon: typeof Reflect.get(item, 'icon') === 'string' ? String(Reflect.get(item, 'icon')) : undefined,
                colSpan: typeof Reflect.get(item, 'colSpan') === 'number' ? Number(Reflect.get(item, 'colSpan')) : undefined,
                rowSpan: typeof Reflect.get(item, 'rowSpan') === 'number' ? Number(Reflect.get(item, 'rowSpan')) : undefined,
                order: typeof Reflect.get(item, 'order') === 'number' ? Number(Reflect.get(item, 'order')) : undefined,
                locked: Reflect.get(item, 'locked') === true,
                config: IsJsonObject(Reflect.get(item, 'config')) ? (Reflect.get(item, 'config') as JsonObject) : undefined,
                surface: IsWidgetSurface(Reflect.get(item, 'surface')) ? (Reflect.get(item, 'surface') as WidgetSurface) : undefined,
            });
        }
    }
    return out;
}

function extractCardGridRoleLayouts(raw: RuntimeValue): CardGridRoleLayoutShape[] {
    if (!Array.isArray(raw)) return [];
    const out: CardGridRoleLayoutShape[] = [];
    for (const item of raw) {
        if (IsPlainObject(item) && typeof Reflect.get(item, 'roleId') === 'string') {
            out.push({
                roleId: String(Reflect.get(item, 'roleId')),
                roleName: typeof Reflect.get(item, 'roleName') === 'string' ? String(Reflect.get(item, 'roleName')) : undefined,
                priority: typeof Reflect.get(item, 'priority') === 'number' ? Number(Reflect.get(item, 'priority')) : 0,
                columns: typeof Reflect.get(item, 'columns') === 'number' ? Number(Reflect.get(item, 'columns')) : undefined,
                gapPx: typeof Reflect.get(item, 'gapPx') === 'number' ? Number(Reflect.get(item, 'gapPx')) : undefined,
                placements: extractCardGridPlacements(Reflect.get(item, 'placements')),
            });
        }
    }
    return out;
}

function extractCardGridUserOverrides(raw: RuntimeValue): CardGridUserOverridesShape | null {
    if (!IsPlainObject(raw)) return null;
    const rawPlacements = Reflect.get(raw, 'placements');
    if (!IsPlainObject(rawPlacements)) return null;

    const placements: Record<string, CardGridUserPlacementOverrideShape> = {};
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
            config: IsJsonObject(config) ? config : undefined,
        };
    }
    return { placements };
}

function partTypeIdForKind(kind: MobileDashboardPartKind): string {
    if (kind === 'component') return COMPONENT_PART_TYPE_ID;
    if (kind === 'query') return QUERY_PART_TYPE_ID;
    if (kind === 'artifact') return ARTIFACT_PART_TYPE_ID;
    if (kind === 'view') return VIEW_PART_TYPE_ID;
    if (kind === 'weburl') return WEB_URL_PART_TYPE_ID;
    return '';
}

function parseCardGridPlacements(
    rawCardGrid: JsonObject,
    options: ParseDashboardConfigOptions,
): ParsedDashboardConfig {
    const defaultCols = normalizePositiveInt(rawCardGrid['columns'], DEFAULT_CARD_GRID_COLUMNS);
    const defaultGap = normalizeNonNegativeInt(rawCardGrid['gapPx'], DEFAULT_CARD_GRID_GAP_PX);
    const defaultSurface: WidgetSurface = IsWidgetSurface(rawCardGrid['surface']) ? rawCardGrid['surface'] : 'dashboard';

    const rawRoleLayouts = extractCardGridRoleLayouts(rawCardGrid['roleLayouts']);
    const winningRole = selectWinningCardGridRoleLayout(rawRoleLayouts, options.UserRoleIds);

    const rawGlobal = IsJsonObject(rawCardGrid['globalLayout']) ? rawCardGrid['globalLayout'] : undefined;
    const rawGlobalPlacements = rawGlobal ? extractCardGridPlacements(rawGlobal['placements']) : undefined;
    const rawDirectPlacements = extractCardGridPlacements(rawCardGrid['placements']);

    const winningBase: CardGridBaseLayoutShape = winningRole
        ?? (rawGlobal ? { columns: normalizePositiveInt(rawGlobal['columns'], defaultCols), gapPx: normalizeNonNegativeInt(rawGlobal['gapPx'], defaultGap), placements: rawGlobalPlacements ?? rawDirectPlacements } : { placements: rawDirectPlacements });

    const columns = normalizePositiveInt(winningBase.columns, defaultCols);
    const gapPx = normalizeNonNegativeInt(winningBase.gapPx, defaultGap);
    const rawOverridesObj = extractCardGridUserOverrides(options.UserOverrides ?? rawCardGrid['userOverrides']);
    const overrideMap = rawOverridesObj && IsPlainObject(rawOverridesObj.placements) ? rawOverridesObj.placements : {};

    const entries: ParsedDashboardPanelEntry[] = [];
    const basePlacements = Array.isArray(winningBase.placements) ? winningBase.placements : [];

    for (let idx = 0; idx < basePlacements.length; idx++) {
        const placement = basePlacements[idx];
        const placementId = IsNonEmptyString(placement.placementId) ? placement.placementId.trim() : `placement-${idx + 1}`;
        const locked = placement.locked === true;
        const override = !locked && IsPlainObject(overrideMap[placementId]) ? overrideMap[placementId] : undefined;
        if (override?.hidden === true) {
            continue;
        }

        const mergedConfig: JsonObject = {
            ...(IsJsonObject(placement.config) ? placement.config : {}),
            ...(override && IsJsonObject(override.config) ? override.config : {}),
        };

        const widgetRef = IsPlainObject(placement.widgetRef) ? placement.widgetRef : undefined;
        if (widgetRef && IsNonEmptyString(widgetRef.componentName) && !IsNonEmptyString(mergedConfig['componentName'])) {
            mergedConfig['componentName'] = widgetRef.componentName.trim();
        }
        if (widgetRef && IsNonEmptyString(widgetRef.componentNamespace) && !IsNonEmptyString(mergedConfig['componentNamespace'])) {
            mergedConfig['componentNamespace'] = widgetRef.componentNamespace.trim();
        }
        if (widgetRef && IsNonEmptyString(widgetRef.componentVersion) && !IsNonEmptyString(mergedConfig['componentVersion'])) {
            mergedConfig['componentVersion'] = widgetRef.componentVersion.trim();
        }
        if (widgetRef && IsNonEmptyString(widgetRef.compiledWidgetClassName) && !IsNonEmptyString(mergedConfig['compiledWidgetClassName'])) {
            mergedConfig['compiledWidgetClassName'] = widgetRef.compiledWidgetClassName.trim();
        }

        const configType = typeof mergedConfig['type'] === 'string' ? mergedConfig['type'].trim() : '';
        const hasComponentRef =
            IsNonEmptyString(mergedConfig['componentName']) || IsNonEmptyString(mergedConfig['compiledWidgetClassName']);
        const resolvedTypeName =
            configType
            || (hasComponentRef
                ? 'Component'
                : IsNonEmptyString(mergedConfig['queryId'])
                    ? 'Query'
                    : IsNonEmptyString(mergedConfig['artifactId'])
                        ? 'Artifact'
                        : 'Custom');
        if (!configType) {
            mergedConfig['type'] = resolvedTypeName;
        }

        const kind = KindFromPartType(resolvedTypeName, hasComponentRef ? COMPONENT_PART_TYPE_ID : undefined);
        const colSpan = normalizePositiveInt(override?.colSpan ?? placement.colSpan, DEFAULT_CARD_GRID_COL_SPAN);
        const rowSpan = normalizePositiveInt(override?.rowSpan ?? placement.rowSpan, DEFAULT_CARD_GRID_ROW_SPAN);
        const order = typeof (override?.order ?? placement.order) === 'number' && Number.isFinite(override?.order ?? placement.order)
            ? Number(override?.order ?? placement.order)
            : idx;
        const surface: WidgetSurface = IsWidgetSurface(placement.surface) ? placement.surface : defaultSurface;
        const title = IsNonEmptyString(placement.title)
            ? placement.title.trim()
            : IsNonEmptyString(mergedConfig['componentName'])
                ? String(mergedConfig['componentName']).trim()
                : resolvedTypeName;

        entries.push({
            Id: placementId,
            Title: title,
            PartTypeID: partTypeIdForKind(kind),
            Kind: kind,
            TypeName: resolvedTypeName,
            Config: mergedConfig,
            PlacementId: placementId,
            ColSpan: colSpan,
            RowSpan: rowSpan,
            Order: order,
            Locked: locked,
            Surface: surface,
        });
    }

    entries.sort((a, b) => {
        const orderA = a.Order ?? 0;
        const orderB = b.Order ?? 0;
        if (orderA !== orderB) return orderA - orderB;
        return OrdinalCompare(a.PlacementId ?? a.Id, b.PlacementId ?? b.Id);
    });

    return {
        LayoutMode: 'card-grid',
        Panels: entries,
        CardGridColumns: columns,
        CardGridGapPx: gapPx,
        WinningScope: winningRole ? 'role' : 'global',
        WinningRoleId: winningRole ? NormalizeUUID(winningRole.roleId) : null,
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
        if (mapped) {
            return mapped;
        }
    }
    if (UUIDsEqual(partTypeId, COMPONENT_PART_TYPE_ID)) return 'Component';
    if (UUIDsEqual(partTypeId, QUERY_PART_TYPE_ID)) return 'Query';
    if (UUIDsEqual(partTypeId, ARTIFACT_PART_TYPE_ID)) return 'Artifact';
    if (UUIDsEqual(partTypeId, VIEW_PART_TYPE_ID)) return 'View';
    if (UUIDsEqual(partTypeId, WEB_URL_PART_TYPE_ID)) return 'WebURL';

    const configType = typeof config['type'] === 'string' ? config['type'].trim() : '';
    if (configType) return configType;

    if (IsNonEmptyString(config['componentName']) || IsNonEmptyString(config['compiledWidgetClassName'])) {
        return 'Component';
    }
    if (IsNonEmptyString(config['queryId'])) return 'Query';
    if (IsNonEmptyString(config['artifactId'])) return 'Artifact';
    return 'Custom';
}

/**
 * Parses `Dashboard.UIConfigDetails` across both Golden Layout and layered Card Grid configs.
 *
 * Recognizes `COMPONENT_PART_TYPE_ID` (`UUIDsEqual`) as `'component'` alongside `Query`, `Artifact`,
 * `View`, and `WebURL`, and extracts Card Grid placements with role-layer selection and flat user overrides.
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
        return parseCardGridPlacements(rawCardGrid, options);
    }

    const layoutObj = IsJsonObject(parsedRaw['layout']) ? parsedRaw['layout'] : undefined;
    const rootObj = layoutObj && IsJsonObject(layoutObj['root']) ? layoutObj['root'] : undefined;
    if (!rootObj && rawCardGrid) {
        return parseCardGridPlacements(rawCardGrid, options);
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

    return {
        LayoutMode: 'golden-layout',
        Panels: panels,
    };
}

/**
 * Reads the panels out of a config, in layout order.
 *
 * The inverse of {@link BuildDashboardConfig}, used to reopen a dashboard for editing without
 * re-deriving the panel list from the rendered parts. Tolerant of malformed JSON.
 *
 * @param uiConfigDetails The stored `UIConfigDetails` value.
 */
export function ReadDashboardQueryIDs(uiConfigDetails: string | null | undefined): DashboardPanelSpec[] {
    const parsed = ParseDashboardConfig(uiConfigDetails);
    const out: DashboardPanelSpec[] = [];
    for (const panel of parsed.Panels) {
        const queryId = panel.Config['queryId'];
        const artifactId = panel.Config['artifactId'];
        const componentName = panel.Config['componentName'];
        const compiledWidgetClassName = panel.Config['compiledWidgetClassName'];

        if (typeof queryId === 'string' && queryId.length > 0) {
            out.push({ QueryID: queryId, Title: panel.Title });
        } else if (typeof artifactId === 'string' && artifactId.length > 0) {
            out.push({ ArtifactID: artifactId, Title: panel.Title });
        } else if (
            panel.Kind === 'component'
            && ((typeof componentName === 'string' && componentName.length > 0)
                || (typeof compiledWidgetClassName === 'string' && compiledWidgetClassName.length > 0))
        ) {
            const entry: DashboardPanelSpec = { Title: panel.Title };
            if (typeof componentName === 'string' && componentName.length > 0) {
                entry.ComponentName = componentName;
            }
            if (typeof panel.Config['componentNamespace'] === 'string' && panel.Config['componentNamespace']) {
                entry.ComponentNamespace = panel.Config['componentNamespace'];
            }
            if (typeof panel.Config['componentVersion'] === 'string' && panel.Config['componentVersion']) {
                entry.ComponentVersion = panel.Config['componentVersion'];
            }
            if (typeof compiledWidgetClassName === 'string' && compiledWidgetClassName.length > 0) {
                entry.CompiledWidgetClassName = compiledWidgetClassName;
            }
            if (panel.PlacementId) {
                entry.PlacementID = panel.PlacementId;
            }
            if (IsJsonObject(panel.Config['props'])) {
                entry.Props = panel.Config['props'];
            }
            out.push(entry);
        }
    }
    return out;
}
