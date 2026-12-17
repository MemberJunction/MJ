import type { IMetadataProvider } from '@memberjunction/core';
import { FilterByUUIDs, MJGlobal, NormalizeUUID, OrdinalCompare } from '@memberjunction/global';
import { BaseDashboardPart } from '../parts/base-dashboard-part';
import {
    ComponentEvent,
    ComponentProperty,
    ComponentSpec,
    IsJsonObject,
    IsJsonPrimitive,
    IsWidgetSurface,
    JsonObject,
    JsonValue,
    WidgetSizeClass,
    WidgetSurface,
} from '@memberjunction/interactive-component-types';
import {
    ComponentTypeToValueType,
    DashboardPartEventInfo,
    DashboardPartInput,
    DashboardPartInputMapping,
    DashboardProperty,
    DashboardValueType,
    IsValueOfDashboardType,
} from './dashboard-properties';
import { ValidatePartMappings } from './dashboard-config-validator';
import {
    BuildCardGridOverridesStorageKey,
    CleanupPlacementsUserState,
    ResolveUserInfoStore,
    WidgetDiscoveryMetadata,
    WidgetUserSettingsStore,
} from './widget-discovery';

/** Default column count for Card Grid layouts when omitted. */
export const DEFAULT_CARD_GRID_COLUMNS = 12; // Standard 12-column responsive CSS grid
/** Default grid gap in pixels between cards when omitted. */
export const DEFAULT_CARD_GRID_GAP_PX = 16; // Standard 16px gutter matching --mj-space-4
/** Default row span for placements without an explicit rowSpan. */
export const DEFAULT_CARD_GRID_ROW_SPAN = 1; // Single grid row height default
/** Default column span for placements without an explicit colSpan. */
export const DEFAULT_CARD_GRID_COL_SPAN = 4; // One-third width in a 12-column grid
/** Default column span for built-in Data & Views parts (View, Query, Artifact, WebURL) added to Card Grid. */
export const DEFAULT_DATA_VIEW_COL_SPAN = 6; // Half-width card gives tables, queries, artifacts, and web pages readable room
/** Default explicit height (px) for built-in Data & Views parts added to Card Grid (snapped to 48px micro-rows). */
export const DEFAULT_DATA_VIEW_HEIGHT_PX = 384; // 8 × 48px micro-rows provides comfortable height for grids and embeds

/** Horizontal container width mode for Card Grid dashboards (`'standard'` centered max-width vs `'full'` edge-to-edge). */
export type CardGridLayoutWidth = 'standard' | 'full';

/** Default horizontal container width mode for Card Grid dashboards. */
export const DEFAULT_CARD_GRID_LAYOUT_WIDTH: CardGridLayoutWidth = 'standard';

/** Type guard validating a Card Grid horizontal container width value (`'standard' | 'full'`). */
export function IsCardGridLayoutWidth(value: JsonValue | undefined): value is CardGridLayoutWidth {
    return value === 'standard' || value === 'full';
}

/** Built-in non-Component dashboard part types supported natively on Card Grid via `PartType.DriverClass`. */
const BUILT_IN_DATA_VIEW_PART_TYPES = new Set<string>(['view', 'query', 'artifact', 'weburl']);

/**
 * Returns true when `partTypeName` names one of the built-in Data & Views part types
 * (`View`, `Query`, `Artifact`, `WebURL`) that mount via their `MJ: Dashboard Part Types` `DriverClass`.
 */
export function IsBuiltInDataViewPartType(partTypeName: string | null | undefined): boolean {
    const clean = partTypeName?.trim().toLowerCase();
    return Boolean(clean && BUILT_IN_DATA_VIEW_PART_TYPES.has(clean));
}

/**
 * Reference to either a runtime TSX/JSX `MJ: Components` widget, a compiled
 * Angular widget class registered with `MJGlobal.Instance.ClassFactory` (P13),
 * or a built-in Data & Views part (`View`, `Query`, `Artifact`, `WebURL`).
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface CardGridWidgetRef {
    /** Registered `MJ: Components` name for runtime TSX/JSX widgets. */
    componentName?: string;
    /** Optional `MJ: Components` namespace. */
    componentNamespace?: string;
    /** Optional `MJ: Components` semantic version. */
    componentVersion?: string;
    /** Registered `BaseDashboardPart` ClassFactory key for compiled Angular widgets (P13). */
    compiledWidgetClassName?: string;
    /** Optional built-in `MJ: Dashboard Part Types` name (`'View' | 'Query' | 'Artifact' | 'WebURL'`) for non-Component parts. */
    partTypeName?: string;
}

/**
 * Strongly typed configuration carried on a Card Grid placement.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface CardGridPlacementConfig {
    /** Optional panel type discriminator (defaults to `'Component'` for widgets). */
    type?: string;
    /** Static widget prop values configured on this placement. */
    props?: Record<string, JsonValue>;
    /** Dashboard property input mappings for this placement. */
    inputMappings?: DashboardPartInputMapping[];
    /** Additional JSON-serializable placement settings. */
    [key: string]: JsonValue | DashboardPartInputMapping[] | undefined;
}

/**
 * A single widget placement inside a Card Grid base layout.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface CardGridPlacement {
    /** Stable identifier for this placement across layers and user overrides. */
    placementId: string;
    /** Target widget reference (runtime spec or compiled Angular widget class). */
    widgetRef: CardGridWidgetRef;
    /** Optional display title overriding widget metadata title. */
    title?: string;
    /** Optional Font Awesome icon class. */
    icon?: string;
    /** Column span (>= 1). */
    colSpan: number;
    /** Row span (>= 1). */
    rowSpan: number;
    /** Optional explicit card height in pixels snapped to 48px micro-row tracks; omitted means Auto (fit intrinsic content). */
    heightPx?: number;
    /** Explicit display order (ascending). */
    order: number;
    /** When true, user overrides cannot move, resize, hide, or reconfigure this placement. */
    locked?: boolean;
    /** When true, renders without outer card border/shadow/header in view mode so widgets blend seamlessly into the page. */
    frameless?: boolean;
    /** When true, the widget renders its own header bar so outer `.card-grid-item__header` is suppressed in view mode. */
    selfHeaded?: boolean;
    /** When true, forces this placement to start on column 1 of a new grid row (`grid-column: 1 / span N`). */
    startNewRow?: boolean;
    /** Placement configuration (props, input mappings, settings). */
    config?: CardGridPlacementConfig;
    /** Target surface (`'dashboard'` by default). */
    surface?: WidgetSurface;
}

/**
 * Base Card Grid layout definition (Global/org default or Role-scoped).
 */
// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
export interface CardGridBaseLayout {
    /** Grid column count (defaults to {@link DEFAULT_CARD_GRID_COLUMNS}). */
    columns?: number;
    /** Grid gap in pixels (defaults to {@link DEFAULT_CARD_GRID_GAP_PX}). */
    gapPx?: number;
    /** Horizontal container width (`'standard'` centered max-width or `'full'` edge-to-edge). */
    layoutWidth?: CardGridLayoutWidth;
    /** Ordered placements in this base layout. */
    placements: CardGridPlacement[];
}

/**
 * Role-specific Card Grid base layout. Highest-priority matching role wins
 * exclusively — placements are never merged across roles.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface CardGridRoleLayout extends CardGridBaseLayout {
    /** Role UUID (`MJ: Roles.ID`). */
    roleId: string;
    /** Optional human-readable role name for diagnostics. */
    roleName?: string;
    /** Priority rank (higher number wins; ties break deterministically by normalized roleId). */
    priority: number;
}

/**
 * Flat user override for a single unlocked placement, keyed by `placementId`.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface CardGridUserPlacementOverride {
    placementId: string;
    title?: string;
    icon?: string;
    colSpan?: number;
    rowSpan?: number;
    /** Explicit height in pixels snapped to 48px increments, or `null` to reset a base explicit height back to Auto. */
    heightPx?: number | null;
    order?: number;
    startNewRow?: boolean;
    hidden?: boolean;
    config?: CardGridPlacementConfig;
}

/**
 * Flat collection of per-placement user overrides keyed by `placementId`, plus optional
 * user-added unlocked widget placements.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface CardGridUserOverrides {
    placements: Record<string, CardGridUserPlacementOverride>;
    /** Optional user-added widget placements appended onto the winning base layout (always unlocked). */
    addedPlacements?: CardGridPlacement[]; // case-violation-ok-legacy-back-compat: matches CardGridUserOverrides.placements JSON schema
    /** Optional per-user horizontal container width override (`'standard'` or `'full'`). */
    layoutWidth?: CardGridLayoutWidth; // case-violation-ok-legacy-back-compat: matches CardGridUserOverrides.placements JSON schema
}

/**
 * Options passed to {@link AddCardGridUserWidget}.
 */
export interface AddCardGridUserWidgetOptions {
    /** Explicit placement identifier; generated deterministically when omitted. */
    PlacementId?: string;
    /** Optional display title overriding `widgetMetadata.Title`. */
    Title?: string;
    /** Optional Font Awesome icon class overriding `widgetMetadata.Icon`. */
    Icon?: string;
    /** Optional column span (clamped to `[1..columns]`). */
    ColSpan?: number;
    /** Optional row span (`>= 1`). */
    RowSpan?: number;
    /** Optional explicit height in pixels snapped to 48px micro-row tracks; omitted means Auto. */
    HeightPx?: number;
    /** Optional explicit display order (defaults to appending after existing placements). */
    Order?: number;
    /** Optional placement configuration (props, inputMappings, settings). */
    Config?: CardGridPlacementConfig;
    /** Optional target surface (defaults to `config?.surface ?? 'dashboard'`). */
    Surface?: WidgetSurface;
    /** Optional user role IDs used to resolve the winning base layer for grid bounds and ID checks. */
    UserRoleIds?: readonly string[];
}

/**
 * Result of {@link AddCardGridUserWidget}.
 */
export interface AddCardGridUserWidgetResult {
    Overrides: CardGridUserOverrides;
    Placement: CardGridPlacement | null;
    Applied: boolean;
    Reason?: string;
}

/**
 * Options passed to {@link AddCardGridUserPart} when adding any configured dashboard part
 * (`View`, `Query`, `Artifact`, `WebURL`, or `Component`) onto a user's Card Grid personal layer.
 */
export interface AddCardGridUserPartOptions {
    /** Canonical `MJ: Dashboard Part Types.Name` (e.g. `'View'`, `'Query'`, `'Artifact'`, `'WebURL'`, `'Component'`). */
    PartTypeName: string;
    /** Display title for the card header and customize bar. */
    Title: string;
    /** Optional Font Awesome Solid icon class. */
    Icon?: string;
    /** Complete part configuration payload (e.g. `viewId`, `queryId`, `artifactId`, `url`, `inputMappings`, `props`). */
    Config: CardGridPlacementConfig;
    /** Optional explicit placement identifier; generated deterministically when omitted. */
    PlacementId?: string;
    /** Optional column span (clamped to `[1..columns]`). */
    ColSpan?: number;
    /** Optional row span (`>= 1`). */
    RowSpan?: number;
    /** Optional explicit height in pixels snapped to 48px micro-row tracks; defaults to 384px for Data & Views parts. */
    HeightPx?: number;
    /** Optional explicit display order (defaults to appending after existing placements). */
    Order?: number;
    /** Optional target surface (defaults to `config?.surface ?? 'dashboard'`). */
    Surface?: WidgetSurface;
    /** Optional user role IDs used to resolve the winning base layer for grid bounds and ID checks. */
    UserRoleIds?: readonly string[];
}

/**
 * Update payload passed to {@link UpdateCardGridUserPlacementConfig} when configuring an existing
 * unlocked Card Grid placement (either base or user-added) on the personal layer.
 */
export interface UpdateCardGridUserPlacementConfigInput {
    /** Updated part configuration payload. */
    Config: CardGridPlacementConfig;
    /** Optional updated display title. */
    Title?: string;
    /** Optional updated Font Awesome Solid icon class. */
    Icon?: string;
    /** Optional updated widget reference when a Component part's source changed. */
    WidgetRef?: CardGridWidgetRef;
}

/**
 * Result of {@link RemoveCardGridUserWidget}.
 */
export interface RemoveCardGridUserWidgetResult {
    Overrides: CardGridUserOverrides;
    Removed: boolean;
}

/**
 * Complete Card Grid layout configuration persisted inside `DashboardConfig.cardGrid`.
 */
// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
export interface CardGridLayoutConfig {
    /** Default grid columns across layers (defaults to 12). */
    columns?: number;
    /** Default grid gap in pixels across layers (defaults to 16). */
    gapPx?: number;
    /** Default horizontal container width across layers (`'standard'` by default). */
    layoutWidth?: CardGridLayoutWidth;
    /** Default widget host surface (defaults to `'dashboard'`). */
    surface?: WidgetSurface;
    /** When true, placements default to frameless chrome in view mode (blending seamlessly with page canvas). */
    frameless?: boolean;
    /** Global / organization-wide fallback base layout. */
    globalLayout?: CardGridBaseLayout;
    /** Convenience shorthand for a global base layout when `globalLayout` is omitted. */
    placements?: CardGridPlacement[];
    /** Role-targeted base layouts; the single highest-priority matching role wins. */
    roleLayouts?: CardGridRoleLayout[];
    /** Optional embedded user overrides (typically stored per-user via `UserInfoEngine`). */
    userOverrides?: CardGridUserOverrides;
}

/**
 * Options passed to {@link ResolveLayeredCardGridLayout}.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface ResolveCardGridLayoutOptions {
    /** Role UUIDs assigned to the current user (compared via `UUIDsEqual`). */
    userRoleIds?: readonly string[];
    /** Explicit flat user overrides keyed by `placementId`; falls back to `config.userOverrides`. */
    userOverrides?: CardGridUserOverrides | null;
    /** Target surface override (defaults to `config.surface ?? 'dashboard'`). */
    surface?: WidgetSurface;
}

/**
 * Origin layer of a resolved Card Grid placement.
 */
export type CardGridLayerOrigin = 'global' | 'role' | 'user-added' | 'user-override';

/**
 * Editing target scope for `<mj-dashboard-viewer>` in Card Grid Customize mode.
 * - `'user'`: Personal user layer (locked placements cannot be mutated).
 * - `'global'`: Admin editing the Org Default (Global) base layer (locked placements CAN be mutated/toggled).
 * - `'role'`: Admin editing a Role base layer (locked placements CAN be mutated/toggled).
 */
export type CardGridEditingLayerScope = 'user' | 'global' | 'role';

/**
 * Effective placement produced by {@link ResolveLayeredCardGridLayout}.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface ResolvedCardGridPlacement {
    placementId: string;
    widgetRef: CardGridWidgetRef;
    title?: string;
    icon?: string;
    colSpan: number;
    rowSpan: number;
    /** Effective explicit height in pixels snapped to 48px micro-row tracks, or `null` for Auto intrinsic content height. */
    heightPx: number | null;
    order: number;
    locked: boolean;
    /** True when the card blends seamlessly with no outer frame/header in view mode (lifts into a tactile card in Customize mode). */
    frameless: boolean;
    /** True when the widget renders its own header bar so Card Grid view mode suppresses `.card-grid-item__header`. */
    selfHeaded: boolean;
    /** When true, forces this placement to start on column 1 of a new grid row (`grid-column: 1 / span N`). */
    startNewRow: boolean;
    config?: CardGridPlacementConfig;
    surface: WidgetSurface;
    /** True when an unlocked placement received at least one applied user override field. */
    hasUserOverride: boolean;
    /** Origin layer of this placement (`'global'`, `'role'`, `'user-added'`, or `'user-override'`). */
    layerOrigin: CardGridLayerOrigin;
}

/**
 * Deterministic result of {@link ResolveLayeredCardGridLayout}.
 */
export interface ResolvedCardGridLayout {
    /** Which base layer won (`'role'` or `'global'`). */
    WinningScope: 'role' | 'global';
    /** Winning `roleId` when `WinningScope === 'role'`, otherwise `null`. */
    WinningRoleId: string | null;
    /** Effective grid column count. */
    Columns: number;
    /** Effective grid gap in pixels. */
    GapPx: number;
    /** Effective horizontal container width (`'standard'` centered max-width or `'full'` edge-to-edge). */
    LayoutWidth: CardGridLayoutWidth;
    /** Visible resolved placements sorted deterministically by `order`, then `placementId`. */
    Placements: ResolvedCardGridPlacement[];
    /** Placement IDs whose user overrides were ignored because `locked === true`. */
    IgnoredLockedOverrides: string[];
}

/**
 * Result of {@link ResetCardGridToDefault}.
 */
export interface ResetCardGridResult {
    /** Fresh base-layout resolution with no user overrides applied. */
    Layout: ResolvedCardGridLayout;
    /** Unlocked placement IDs whose per-placement state and overrides should be cleared. */
    ClearedPlacementIds: string[];
    /** Empty overrides object to persist. */
    EmptyOverrides: CardGridUserOverrides;
}

/**
 * Selects one winning base layout (highest-priority matching Role, else Global default —
 * never merged across roles) and applies flat per-placement user overrides keyed by `placementId`
 * while preserving locked placements untouched.
 */
export function ResolveLayeredCardGridLayout(
    config: CardGridLayoutConfig | null | undefined,
    options: ResolveCardGridLayoutOptions = {},
): ResolvedCardGridLayout {
    const defaultColumns = normalizePositiveInt(config?.columns, DEFAULT_CARD_GRID_COLUMNS);
    const defaultGap = normalizeNonNegativeInt(config?.gapPx, DEFAULT_CARD_GRID_GAP_PX);
    const defaultLayoutWidth: CardGridLayoutWidth = IsCardGridLayoutWidth(config?.layoutWidth)
        ? config.layoutWidth
        : DEFAULT_CARD_GRID_LAYOUT_WIDTH;
    const defaultSurface: WidgetSurface = options.surface ?? config?.surface ?? 'dashboard';

    if (!config) {
        const overrideWidth = IsCardGridLayoutWidth(options.userOverrides?.layoutWidth)
            ? options.userOverrides.layoutWidth
            : defaultLayoutWidth;
        return {
            WinningScope: 'global',
            WinningRoleId: null,
            Columns: defaultColumns,
            GapPx: defaultGap,
            LayoutWidth: overrideWidth,
            Placements: [],
            IgnoredLockedOverrides: [],
        };
    }

    const winningRole = selectWinningRoleLayout(config.roleLayouts, options.userRoleIds);
    const winningBase: CardGridBaseLayout = winningRole ?? config.globalLayout ?? { placements: config.placements ?? [] };
    const baseLayerOrigin: 'role' | 'global' = winningRole ? 'role' : 'global';
    const columns = normalizePositiveInt(winningBase.columns, defaultColumns);
    const gapPx = normalizeNonNegativeInt(winningBase.gapPx, defaultGap);
    const baseLayoutWidth: CardGridLayoutWidth = IsCardGridLayoutWidth(winningBase.layoutWidth)
        ? winningBase.layoutWidth
        : defaultLayoutWidth;
    const defaultFrameless = config.frameless === true;
    const overrides = options.userOverrides ?? config.userOverrides ?? null;
    const layoutWidth: CardGridLayoutWidth = IsCardGridLayoutWidth(overrides?.layoutWidth)
        ? overrides.layoutWidth
        : baseLayoutWidth;

    const ignoredLockedOverrides: string[] = [];
    const resolved: ResolvedCardGridPlacement[] = [];
    const basePlacementIds = new Set<string>();

    for (const basePlacement of winningBase.placements ?? []) {
        basePlacementIds.add(basePlacement.placementId);
        const locked = basePlacement.locked === true;
        const override = overrides?.placements?.[basePlacement.placementId];
        if (locked) {
            if (override) {
                ignoredLockedOverrides.push(basePlacement.placementId);
            }
            resolved.push(toResolvedPlacement(basePlacement, columns, defaultSurface, false, baseLayerOrigin, defaultFrameless));
            continue;
        }

        if (override?.hidden === true) {
            continue;
        }

        resolved.push(applyUnlockedOverride(basePlacement, override, columns, defaultSurface, baseLayerOrigin, defaultFrameless));
    }

    const seenAddedIds = new Set<string>();
    for (const addedPlacement of overrides?.addedPlacements ?? []) {
        const cleanId = addedPlacement.placementId?.trim();
        if (!cleanId || basePlacementIds.has(cleanId) || seenAddedIds.has(cleanId)) {
            continue;
        }
        seenAddedIds.add(cleanId);
        const override = overrides?.placements?.[cleanId];
        if (override?.hidden === true) {
            continue;
        }
        const unlockedAdded: CardGridPlacement = {
            ...clonePlacement(addedPlacement),
            placementId: cleanId,
            locked: false,
        };
        resolved.push(applyUnlockedOverride(unlockedAdded, override, columns, defaultSurface, 'user-added', false));
    }

    resolved.sort((a, b) => a.order - b.order || OrdinalCompare(a.placementId, b.placementId));

    return {
        WinningScope: winningRole ? 'role' : 'global',
        WinningRoleId: winningRole ? winningRole.roleId : null,
        Columns: columns,
        GapPx: gapPx,
        LayoutWidth: layoutWidth,
        Placements: resolved,
        IgnoredLockedOverrides: ignoredLockedOverrides,
    };
}

/**
 * Restores the Card Grid to its winning base layout, clearing both per-placement overrides
 * and `addedPlacements`, and returns unlocked placement IDs (including any user-added placements
 * when `existingOverrides` is supplied) whose per-placement state should be cleaned up.
 * Locked base placements remain intact.
 */
export function ResetCardGridToDefault(
    config: CardGridLayoutConfig | null | undefined,
    options: Omit<ResolveCardGridLayoutOptions, 'userOverrides'> & {
        existingOverrides?: CardGridUserOverrides | null;
    } = {},
): ResetCardGridResult {
    const emptyOverrides: CardGridUserOverrides = { placements: {} };
    const baseLayout = ResolveLayeredCardGridLayout(config, {
        userRoleIds: options.userRoleIds,
        surface: options.surface,
        userOverrides: emptyOverrides,
    });
    const unlockedBaseIds = baseLayout.Placements
        .filter(p => !p.locked)
        .map(p => p.placementId);
    const addedIds = (options.existingOverrides?.addedPlacements ?? [])
        .map(p => p.placementId)
        .filter(id => Boolean(id?.trim()));
    const clearedPlacementIds = [...new Set([...unlockedBaseIds, ...addedIds])];

    return {
        Layout: baseLayout,
        ClearedPlacementIds: clearedPlacementIds,
        EmptyOverrides: emptyOverrides,
    };
}

/**
 * Pure, immutable helper that appends a discovered pluggable widget (compiled Angular or runtime
 * `ComponentSpec`) onto `CardGridUserOverrides.addedPlacements` as an unlocked placement.
 */
export function AddCardGridUserWidget(
    config: CardGridLayoutConfig | null | undefined,
    currentOverrides: CardGridUserOverrides | null | undefined,
    widgetMetadata: WidgetDiscoveryMetadata,
    options: AddCardGridUserWidgetOptions = {},
): AddCardGridUserWidgetResult {
    const clonedCurrent = cloneUserOverrides(currentOverrides);
    const widgetRef = buildWidgetRefFromMetadata(widgetMetadata);
    if (!widgetRef) {
        return {
            Overrides: clonedCurrent,
            Placement: null,
            Applied: false,
            Reason: `Widget "${widgetMetadata.Title || widgetMetadata.WidgetId}" does not define a valid widget reference.`,
        };
    }

    const defaultColumns = normalizePositiveInt(config?.columns, DEFAULT_CARD_GRID_COLUMNS);
    const defaultSurface: WidgetSurface = options.Surface ?? config?.surface ?? 'dashboard';
    const winningRole = selectWinningRoleLayout(config?.roleLayouts, options.UserRoleIds);
    const winningBase: CardGridBaseLayout = winningRole ?? config?.globalLayout ?? { placements: config?.placements ?? [] };
    const columns = normalizePositiveInt(winningBase.columns, defaultColumns);

    const existingIds = new Set<string>();
    let maxOrder = 0;
    for (const p of winningBase.placements ?? []) {
        existingIds.add(p.placementId);
        const ovOrder = clonedCurrent.placements[p.placementId]?.order;
        const effectiveOrder = ovOrder !== undefined && Number.isFinite(ovOrder) ? ovOrder : p.order;
        if (Number.isFinite(effectiveOrder) && effectiveOrder > maxOrder) {
            maxOrder = effectiveOrder;
        }
    }
    for (const p of clonedCurrent.addedPlacements ?? []) {
        existingIds.add(p.placementId);
        const ovOrder = clonedCurrent.placements[p.placementId]?.order;
        const effectiveOrder = ovOrder !== undefined && Number.isFinite(ovOrder) ? ovOrder : p.order;
        if (Number.isFinite(effectiveOrder) && effectiveOrder > maxOrder) {
            maxOrder = effectiveOrder;
        }
    }

    let placementId: string;
    if (options.PlacementId !== undefined) {
        const trimmed = options.PlacementId.trim();
        if (!trimmed) {
            return {
                Overrides: clonedCurrent,
                Placement: null,
                Applied: false,
                Reason: 'PlacementId must be a non-empty string.',
            };
        }
        if (existingIds.has(trimmed)) {
            return {
                Overrides: clonedCurrent,
                Placement: null,
                Applied: false,
                Reason: `Placement "${trimmed}" already exists in the layout.`,
            };
        }
        placementId = trimmed;
    } else {
        placementId = generateUniqueUserPlacementId(widgetMetadata, existingIds);
    }

    const normalizedHeightPx = NormalizeCardGridHeightPx(options.HeightPx);
    const newPlacement: CardGridPlacement = {
        placementId,
        widgetRef,
        title: options.Title?.trim() || widgetMetadata.Title,
        icon: options.Icon?.trim() || widgetMetadata.Icon,
        colSpan: clampSpan(options.ColSpan ?? widgetMetadata.DefaultColSpan, columns, DEFAULT_CARD_GRID_COL_SPAN),
        rowSpan: Math.max(1, Math.floor(options.RowSpan ?? widgetMetadata.DefaultRowSpan ?? DEFAULT_CARD_GRID_ROW_SPAN)),
        ...(normalizedHeightPx !== null ? { heightPx: normalizedHeightPx } : {}),
        order: options.Order !== undefined && Number.isFinite(options.Order) ? options.Order : maxOrder + 1,
        locked: false,
        ...(widgetMetadata.SelfHeaded === true ? { selfHeaded: true } : {}),
        surface: options.Surface ?? defaultSurface,
        ...(options.Config ? { config: clonePlacementConfig(options.Config) } : {}),
    };

    const nextAdded = [...(clonedCurrent.addedPlacements ?? []), newPlacement];
    return {
        Overrides: {
            placements: clonedCurrent.placements,
            addedPlacements: nextAdded,
            ...(IsCardGridLayoutWidth(clonedCurrent.layoutWidth) ? { layoutWidth: clonedCurrent.layoutWidth } : {}),
        },
        Placement: clonePlacement(newPlacement),
        Applied: true,
    };
}

/**
 * Pure, immutable helper that appends ANY configured dashboard part (`View`, `Query`, `Artifact`,
 * `WebURL`, or `Component`) onto `CardGridUserOverrides.addedPlacements` as an unlocked placement.
 */
export function AddCardGridUserPart(
    config: CardGridLayoutConfig | null | undefined,
    currentOverrides: CardGridUserOverrides | null | undefined,
    options: AddCardGridUserPartOptions,
): AddCardGridUserWidgetResult {
    const clonedCurrent = cloneUserOverrides(currentOverrides);
    const partTypeName = options.PartTypeName?.trim() || (typeof options.Config?.type === 'string' ? options.Config.type.trim() : '');
    if (!partTypeName) {
        return {
            Overrides: clonedCurrent,
            Placement: null,
            Applied: false,
            Reason: 'PartTypeName is required to add a Card Grid part.',
        };
    }

    const widgetRef = buildWidgetRefFromPartConfig(partTypeName, options.Config);
    const defaultColumns = normalizePositiveInt(config?.columns, DEFAULT_CARD_GRID_COLUMNS);
    const defaultSurface: WidgetSurface = options.Surface ?? config?.surface ?? 'dashboard';
    const winningRole = selectWinningRoleLayout(config?.roleLayouts, options.UserRoleIds);
    const winningBase: CardGridBaseLayout = winningRole ?? config?.globalLayout ?? { placements: config?.placements ?? [] };
    const columns = normalizePositiveInt(winningBase.columns, defaultColumns);

    const existingIds = new Set<string>();
    let maxOrder = 0;
    for (const p of winningBase.placements ?? []) {
        existingIds.add(p.placementId);
        const ovOrder = clonedCurrent.placements[p.placementId]?.order;
        const effectiveOrder = ovOrder !== undefined && Number.isFinite(ovOrder) ? ovOrder : p.order;
        if (Number.isFinite(effectiveOrder) && effectiveOrder > maxOrder) {
            maxOrder = effectiveOrder;
        }
    }
    for (const p of clonedCurrent.addedPlacements ?? []) {
        existingIds.add(p.placementId);
        const ovOrder = clonedCurrent.placements[p.placementId]?.order;
        const effectiveOrder = ovOrder !== undefined && Number.isFinite(ovOrder) ? ovOrder : p.order;
        if (Number.isFinite(effectiveOrder) && effectiveOrder > maxOrder) {
            maxOrder = effectiveOrder;
        }
    }

    let placementId: string;
    if (options.PlacementId !== undefined) {
        const trimmed = options.PlacementId.trim();
        if (!trimmed || existingIds.has(trimmed)) {
            return {
                Overrides: clonedCurrent,
                Placement: null,
                Applied: false,
                Reason: !trimmed
                    ? 'PlacementId must be a non-empty string.'
                    : `Placement "${trimmed}" already exists in the layout.`,
            };
        }
        placementId = trimmed;
    } else {
        const slug = slugifyWidgetKey(`${partTypeName}-${options.Title || partTypeName}`);
        const baseId = `user-part-${slug}`;
        placementId = baseId;
        let suffix = 2;
        while (existingIds.has(placementId)) {
            placementId = `${baseId}-${suffix}`;
            suffix++;
        }
    }

    const isDataView = IsBuiltInDataViewPartType(partTypeName);
    const defaultColSpan = isDataView ? DEFAULT_DATA_VIEW_COL_SPAN : DEFAULT_CARD_GRID_COL_SPAN;
    const rawHeightPx = options.HeightPx !== undefined
        ? options.HeightPx
        : (isDataView ? DEFAULT_DATA_VIEW_HEIGHT_PX : undefined);
    const normalizedHeightPx = NormalizeCardGridHeightPx(rawHeightPx);
    const normalizedConfig: CardGridPlacementConfig = {
        ...clonePlacementConfig(options.Config),
        type: partTypeName,
    };

    const newPlacement: CardGridPlacement = {
        placementId,
        widgetRef,
        title: options.Title?.trim() || partTypeName,
        ...(options.Icon?.trim() ? { icon: options.Icon.trim() } : {}),
        colSpan: clampSpan(options.ColSpan, columns, defaultColSpan),
        rowSpan: Math.max(1, Math.floor(options.RowSpan ?? DEFAULT_CARD_GRID_ROW_SPAN)),
        ...(normalizedHeightPx !== null ? { heightPx: normalizedHeightPx } : {}),
        order: options.Order !== undefined && Number.isFinite(options.Order) ? options.Order : maxOrder + 1,
        locked: false,
        surface: options.Surface ?? defaultSurface,
        config: normalizedConfig,
    };

    const nextAdded = [...(clonedCurrent.addedPlacements ?? []), newPlacement];
    return {
        Overrides: {
            placements: clonedCurrent.placements,
            addedPlacements: nextAdded,
            ...(IsCardGridLayoutWidth(clonedCurrent.layoutWidth) ? { layoutWidth: clonedCurrent.layoutWidth } : {}),
        },
        Placement: clonePlacement(newPlacement),
        Applied: true,
    };
}

/**
 * Pure, immutable helper that updates an unlocked placement's configuration (and optional title/icon)
 * on the user's personal layer — updating `addedPlacements` directly for user-added placements or
 * writing a flat per-placement override in `placements[placementId]` for unlocked base placements.
 */
export function UpdateCardGridUserPlacementConfig(
    config: CardGridLayoutConfig | null | undefined,
    currentOverrides: CardGridUserOverrides | null | undefined,
    placementId: string,
    update: UpdateCardGridUserPlacementConfigInput,
    userRoleIds?: readonly string[],
): { Overrides: CardGridUserOverrides; Applied: boolean; Reason?: string } {
    const cleanId = placementId.trim();
    const clonedCurrent = cloneUserOverrides(currentOverrides);
    if (!cleanId) {
        return { Overrides: clonedCurrent, Applied: false, Reason: 'PlacementId is required.' };
    }

    const addedIdx = (clonedCurrent.addedPlacements ?? []).findIndex(p => p.placementId === cleanId);
    if (addedIdx >= 0 && clonedCurrent.addedPlacements) {
        const existing = clonedCurrent.addedPlacements[addedIdx];
        const nextType = typeof update.Config.type === 'string' && update.Config.type.trim()
            ? update.Config.type.trim()
            : (existing.config?.type ?? 'Component');
        const nextWidgetRef = update.WidgetRef
            ? { ...update.WidgetRef }
            : buildWidgetRefFromPartConfig(nextType, update.Config, existing.widgetRef);
        const updatedPlacement: CardGridPlacement = {
            ...existing,
            widgetRef: nextWidgetRef,
            ...(update.Title?.trim() ? { title: update.Title.trim() } : {}),
            ...(update.Icon?.trim() ? { icon: update.Icon.trim() } : {}),
            config: clonePlacementConfig(update.Config),
        };
        const nextAdded = clonedCurrent.addedPlacements.map((p, i) => (i === addedIdx ? updatedPlacement : p));
        const nextPlacements = { ...clonedCurrent.placements };
        if (nextPlacements[cleanId]) {
            const { config: _droppedConfig, title: _droppedTitle, icon: _droppedIcon, ...restOverride } = nextPlacements[cleanId];
            nextPlacements[cleanId] = restOverride;
        }
        return {
            Overrides: {
                placements: nextPlacements,
                addedPlacements: nextAdded,
                ...(IsCardGridLayoutWidth(clonedCurrent.layoutWidth) ? { layoutWidth: clonedCurrent.layoutWidth } : {}),
            },
            Applied: true,
        };
    }

    const nextConfig = clonePlacementConfig(update.Config);
    if (nextConfig && nextConfig.inputMappings === undefined) {
        const basePlacement = ResolveLayeredCardGridLayout(config, { userRoleIds }).Placements.find(p => p.placementId === cleanId);
        if (basePlacement?.config?.inputMappings && basePlacement.config.inputMappings.length > 0) {
            nextConfig.inputMappings = [];
        }
    }
    const patch: CardGridUserPlacementOverride = {
        placementId: cleanId,
        config: nextConfig,
        ...(update.Title?.trim() ? { title: update.Title.trim() } : {}),
        ...(update.Icon?.trim() ? { icon: update.Icon.trim() } : {}),
    };
    return ApplyCardGridPlacementOverride(config, clonedCurrent, patch, userRoleIds);
}

/**
 * Pure, immutable helper that removes a user-added placement by `placementId` from
 * `CardGridUserOverrides.addedPlacements` along with any per-placement override entry for it.
 */
export function RemoveCardGridUserWidget(
    currentOverrides: CardGridUserOverrides | null | undefined,
    placementId: string,
): RemoveCardGridUserWidgetResult {
    const cleanId = placementId.trim();
    const clonedCurrent = cloneUserOverrides(currentOverrides);
    const existingAdded = clonedCurrent.addedPlacements ?? [];
    if (!cleanId || !existingAdded.some(p => p.placementId === cleanId)) {
        return {
            Overrides: clonedCurrent,
            Removed: false,
        };
    }

    const nextAdded = existingAdded.filter(p => p.placementId !== cleanId);
    const nextPlacements = { ...clonedCurrent.placements };
    delete nextPlacements[cleanId];

    return {
        Overrides: {
            placements: nextPlacements,
            ...(nextAdded.length > 0 ? { addedPlacements: nextAdded } : {}),
            ...(IsCardGridLayoutWidth(clonedCurrent.layoutWidth) ? { layoutWidth: clonedCurrent.layoutWidth } : {}),
        },
        Removed: true,
    };
}

/**
 * Returns updated flat overrides after applying an override patch to an unlocked placement
 * (including unlocked user-added placements in `addedPlacements`).
 * Rejects/ignores attempts to override a locked or missing placement without mutating input.
 */
export function ApplyCardGridPlacementOverride(
    config: CardGridLayoutConfig | null | undefined,
    currentOverrides: CardGridUserOverrides | null | undefined,
    patch: CardGridUserPlacementOverride,
    userRoleIds?: readonly string[],
): { Overrides: CardGridUserOverrides; Applied: boolean; Reason?: string } {
    const clonedCurrent = cloneUserOverrides(currentOverrides);
    const base = ResolveLayeredCardGridLayout(config, {
        userRoleIds,
        userOverrides: {
            placements: {},
            ...(clonedCurrent.addedPlacements ? { addedPlacements: clonedCurrent.addedPlacements } : {}),
        },
    });
    const target = base.Placements.find(p => p.placementId === patch.placementId);
    if (!target) {
        return {
            Overrides: clonedCurrent,
            Applied: false,
            Reason: `Placement "${patch.placementId}" does not exist in the active base layout.`,
        };
    }
    if (target.locked) {
        return {
            Overrides: clonedCurrent,
            Applied: false,
            Reason: `Placement "${patch.placementId}" is locked and cannot be overridden.`,
        };
    }

    const existing = clonedCurrent.placements[patch.placementId];
    const merged: CardGridUserPlacementOverride = {
        ...existing,
        ...patch,
        placementId: patch.placementId,
        config: patch.config ? { ...(existing?.config ?? {}), ...patch.config } : existing?.config,
    };

    // Normalize explicit heightPx patch; when resetting back to Auto (null) on a base that is already Auto, omit heightPx
    if (patch.heightPx === null) {
        if (target.heightPx === null) {
            delete merged.heightPx;
        } else {
            merged.heightPx = null;
        }
    } else if (patch.heightPx !== undefined) {
        const snapped = NormalizeCardGridHeightPx(patch.heightPx);
        if (snapped === null) {
            if (target.heightPx === null) {
                delete merged.heightPx;
            } else {
                merged.heightPx = null;
            }
        } else {
            merged.heightPx = snapped;
        }
    }

    return {
        Overrides: {
            placements: {
                ...clonedCurrent.placements,
                [patch.placementId]: merged,
            },
            ...(clonedCurrent.addedPlacements ? { addedPlacements: clonedCurrent.addedPlacements } : {}),
            ...(IsCardGridLayoutWidth(clonedCurrent.layoutWidth) ? { layoutWidth: clonedCurrent.layoutWidth } : {}),
        },
        Applied: true,
    };
}

/**
 * Pure, immutable helper that updates the user's personal horizontal container width override
 * (`'standard' | 'full'`). Clears the override when it matches the winning base layer's width
 * so personal override counts stay accurate.
 */
export function SetCardGridUserLayoutWidth(
    config: CardGridLayoutConfig | null | undefined,
    currentOverrides: CardGridUserOverrides | null | undefined,
    layoutWidth: CardGridLayoutWidth,
    userRoleIds?: readonly string[],
): CardGridUserOverrides {
    const next = cloneUserOverrides(currentOverrides);
    const baseResolved = ResolveLayeredCardGridLayout(config, {
        userRoleIds,
        userOverrides: { placements: {} },
    });
    if (layoutWidth === baseResolved.LayoutWidth) {
        delete next.layoutWidth;
    } else {
        next.layoutWidth = layoutWidth;
    }
    return next;
}

/**
 * Maps a Card Grid placement's dimensions to a {@link WidgetSizeClass}.
 */
export function ResolvePlacementSizeClass(
    placement: Pick<CardGridPlacement, 'colSpan' | 'rowSpan'>,
    totalColumns: number = DEFAULT_CARD_GRID_COLUMNS,
): WidgetSizeClass {
    const cols = Math.max(1, totalColumns);
    const colSpan = Math.max(1, placement.colSpan);
    const rowSpan = Math.max(1, placement.rowSpan);
    const widthRatio = colSpan / cols;

    if (widthRatio >= 0.65 && rowSpan <= 2) return 'wide';
    if (rowSpan >= 3 && widthRatio < 0.5) return 'tall';
    if (widthRatio >= 0.5 && rowSpan >= 2) return 'lg';
    if (widthRatio <= 0.25 && rowSpan === 1) return 'sm';
    return 'md';
}

function selectWinningRoleLayout(
    roleLayouts: readonly CardGridRoleLayout[] | undefined,
    userRoleIds: readonly string[] | undefined,
): CardGridRoleLayout | null {
    if (!roleLayouts || roleLayouts.length === 0 || !userRoleIds || userRoleIds.length === 0) {
        return null;
    }

    const matching = FilterByUUIDs(roleLayouts, userRoleIds, rl => rl.roleId);
    if (matching.length === 0) return null;

    const sorted = [...matching].sort((a, b) => {
        if (b.priority !== a.priority) return b.priority - a.priority;
        return OrdinalCompare(NormalizeUUID(a.roleId), NormalizeUUID(b.roleId));
    });
    return sorted[0];
}

function isCompiledWidgetSelfHeaded(widgetRef: CardGridWidgetRef): boolean {
    const className = widgetRef.compiledWidgetClassName?.trim();
    if (!className) return false;
    try {
        const reg = MJGlobal.Instance.ClassFactory.GetRegistration(BaseDashboardPart, className);
        if (!reg) return false;
        const regMeta = (reg.Metadata as { widgetDiscovery?: WidgetDiscoveryMetadata } | undefined)?.widgetDiscovery;
        const ctorMeta = (reg.SubClass as { WidgetDiscoveryMetadata?: WidgetDiscoveryMetadata } | undefined)?.WidgetDiscoveryMetadata;
        return (regMeta?.SelfHeaded ?? ctorMeta?.SelfHeaded) === true;
    } catch {
        return false;
    }
}

function toResolvedPlacement(
    placement: CardGridPlacement,
    columns: number,
    defaultSurface: WidgetSurface,
    hasUserOverride: boolean,
    layerOrigin: CardGridLayerOrigin,
    defaultFrameless = false,
): ResolvedCardGridPlacement {
    const heightPx = NormalizeCardGridHeightPx(placement.heightPx);
    const selfHeaded = placement.selfHeaded === true || isCompiledWidgetSelfHeaded(placement.widgetRef);
    return {
        placementId: placement.placementId,
        widgetRef: { ...placement.widgetRef },
        title: placement.title,
        icon: placement.icon,
        colSpan: clampSpan(placement.colSpan, columns, DEFAULT_CARD_GRID_COL_SPAN),
        rowSpan: Math.max(1, Math.floor(placement.rowSpan || DEFAULT_CARD_GRID_ROW_SPAN)),
        heightPx,
        order: Number.isFinite(placement.order) ? placement.order : 0,
        locked: placement.locked === true,
        frameless: placement.frameless ?? defaultFrameless,
        selfHeaded,
        startNewRow: placement.startNewRow === true,
        config: placement.config ? { ...placement.config } : undefined,
        surface: placement.surface ?? defaultSurface,
        hasUserOverride,
        layerOrigin,
    };
}

function applyUnlockedOverride(
    base: CardGridPlacement,
    override: CardGridUserPlacementOverride | undefined,
    columns: number,
    defaultSurface: WidgetSurface,
    baseOrigin: 'global' | 'role' | 'user-added',
    defaultFrameless = false,
): ResolvedCardGridPlacement {
    if (!override) {
        return toResolvedPlacement(base, columns, defaultSurface, false, baseOrigin, defaultFrameless);
    }

    const colSpan = override.colSpan !== undefined
        ? clampSpan(override.colSpan, columns, base.colSpan)
        : clampSpan(base.colSpan, columns, DEFAULT_CARD_GRID_COL_SPAN);
    const rowSpan = override.rowSpan !== undefined
        ? Math.max(1, Math.floor(override.rowSpan))
        : Math.max(1, Math.floor(base.rowSpan || DEFAULT_CARD_GRID_ROW_SPAN));
    const heightPx = override.heightPx === null
        ? null
        : (override.heightPx !== undefined
            ? NormalizeCardGridHeightPx(override.heightPx)
            : NormalizeCardGridHeightPx(base.heightPx));
    const order = override.order !== undefined && Number.isFinite(override.order)
        ? override.order
        : base.order;
    const startNewRow = override.startNewRow !== undefined
        ? override.startNewRow === true
        : base.startNewRow === true;
    const config = override.config
        ? mergePlacementConfig(base.config, override.config)
        : (base.config ? { ...base.config } : undefined);

    const hasUserOverride = override.colSpan !== undefined
        || override.rowSpan !== undefined
        || override.heightPx !== undefined
        || override.order !== undefined
        || override.startNewRow !== undefined
        || override.config !== undefined
        || override.title !== undefined
        || override.icon !== undefined;

    // A frameless base card that the user resized below full width or gave an explicit height adopts card chrome
    const baseFrameless = base.frameless ?? defaultFrameless;
    const frameless = baseFrameless && colSpan >= columns && heightPx === null && (override.rowSpan === undefined || rowSpan <= 1);
    const selfHeaded = base.selfHeaded === true || isCompiledWidgetSelfHeaded(base.widgetRef);

    const layerOrigin: CardGridLayerOrigin = baseOrigin === 'user-added'
        ? 'user-added'
        : (hasUserOverride ? 'user-override' : baseOrigin);

    return {
        placementId: base.placementId,
        widgetRef: { ...base.widgetRef },
        title: override.title?.trim() || base.title,
        icon: override.icon?.trim() || base.icon,
        colSpan,
        rowSpan,
        heightPx,
        order,
        locked: false,
        frameless,
        selfHeaded,
        startNewRow,
        config,
        surface: base.surface ?? defaultSurface,
        hasUserOverride,
        layerOrigin,
    };
}

function mergePlacementConfig(
    base: CardGridPlacementConfig | undefined,
    override: CardGridPlacementConfig,
): CardGridPlacementConfig {
    const mergedProps = base?.props || override.props
        ? { ...(base?.props ?? {}), ...(override.props ?? {}) }
        : undefined;
    const merged: CardGridPlacementConfig = {
        ...(base ?? {}),
        ...override,
        ...(mergedProps ? { props: mergedProps } : {}),
    };
    if (override.inputMappings !== undefined) {
        if (override.inputMappings.length > 0) {
            merged.inputMappings = override.inputMappings.map(m => ({ ...m }));
        } else {
            delete merged.inputMappings;
        }
    }
    return merged;
}

function cloneUserOverrides(overrides: CardGridUserOverrides | null | undefined): CardGridUserOverrides {
    const placements = clonePlacementsMap(overrides?.placements);
    const addedPlacements = overrides?.addedPlacements?.map(clonePlacement);
    const layoutWidth = IsCardGridLayoutWidth(overrides?.layoutWidth) ? overrides.layoutWidth : undefined;
    return {
        placements,
        ...(addedPlacements && addedPlacements.length > 0 ? { addedPlacements } : {}),
        ...(layoutWidth ? { layoutWidth } : {}),
    };
}

function clonePlacementsMap(
    placements: Record<string, CardGridUserPlacementOverride> | undefined,
): Record<string, CardGridUserPlacementOverride> {
    const copy: Record<string, CardGridUserPlacementOverride> = {};
    if (!placements) return copy;
    for (const [key, value] of Object.entries(placements)) {
        copy[key] = {
            ...value,
            ...(value.config ? { config: clonePlacementConfig(value.config) } : {}),
        };
    }
    return copy;
}

function clonePlacement(placement: CardGridPlacement): CardGridPlacement {
    return {
        ...placement,
        widgetRef: { ...placement.widgetRef },
        ...(placement.config ? { config: clonePlacementConfig(placement.config) } : {}),
    };
}

function clonePlacementConfig(config: CardGridPlacementConfig): CardGridPlacementConfig {
    return {
        ...config,
        ...(config.props ? { props: { ...config.props } } : {}),
        ...(config.inputMappings ? { inputMappings: config.inputMappings.map(m => ({ ...m })) } : {}),
    };
}

function buildWidgetRefFromPartConfig(
    partTypeName: string,
    config: CardGridPlacementConfig,
    fallbackRef?: CardGridWidgetRef,
): CardGridWidgetRef {
    if (IsBuiltInDataViewPartType(partTypeName)) {
        return { partTypeName };
    }
    const compiledClass = typeof config['compiledWidgetClassName'] === 'string' && config['compiledWidgetClassName'].trim()
        ? config['compiledWidgetClassName'].trim()
        : (typeof config['driverClass'] === 'string' && config['driverClass'].trim()
            ? config['driverClass'].trim()
            : fallbackRef?.compiledWidgetClassName?.trim());
    if (compiledClass) {
        return { compiledWidgetClassName: compiledClass };
    }
    const componentName = typeof config['componentName'] === 'string' && config['componentName'].trim()
        ? config['componentName'].trim()
        : fallbackRef?.componentName?.trim();
    if (componentName) {
        const componentNamespace = typeof config['componentNamespace'] === 'string' && config['componentNamespace'].trim()
            ? config['componentNamespace'].trim()
            : fallbackRef?.componentNamespace?.trim();
        const componentVersion = typeof config['componentVersion'] === 'string' && config['componentVersion'].trim()
            ? config['componentVersion'].trim()
            : fallbackRef?.componentVersion?.trim();
        return {
            componentName,
            ...(componentNamespace ? { componentNamespace } : {}),
            ...(componentVersion ? { componentVersion } : {}),
        };
    }
    return fallbackRef ? { ...fallbackRef } : { partTypeName };
}

function buildWidgetRefFromMetadata(widgetMetadata: WidgetDiscoveryMetadata): CardGridWidgetRef | null {
    if (widgetMetadata.Kind === 'compiled-angular') {
        const className = (widgetMetadata.CompiledWidgetClassName ?? widgetMetadata.Name)?.trim();
        if (!className) return null;
        return { compiledWidgetClassName: className };
    }
    const componentName = widgetMetadata.Name?.trim();
    if (!componentName) return null;
    const componentNamespace = widgetMetadata.Namespace?.trim();
    const componentVersion = widgetMetadata.Version?.trim();
    return {
        componentName,
        ...(componentNamespace ? { componentNamespace } : {}),
        ...(componentVersion ? { componentVersion } : {}),
    };
}

function slugifyWidgetKey(rawKey: string): string {
    const lower = rawKey.trim().toLowerCase();
    let result = '';
    let pendingDash = false;

    for (let i = 0; i < lower.length; i++) {
        const ch = lower[i];
        const isAlphaNum = (ch >= 'a' && ch <= 'z') || (ch >= '0' && ch <= '9');
        if (isAlphaNum) {
            if (pendingDash && result.length > 0) {
                result += '-';
            }
            pendingDash = false;
            result += ch;
        } else if (result.length > 0) {
            pendingDash = true;
        }
    }

    return result || 'widget';
}

function generateUniqueUserPlacementId(
    widgetMetadata: WidgetDiscoveryMetadata,
    existingIds: ReadonlySet<string>,
): string {
    const rawKey = widgetMetadata.WidgetId || widgetMetadata.Name || 'widget';
    const slug = slugifyWidgetKey(rawKey);
    const baseId = `user-widget-${slug}`;
    if (!existingIds.has(baseId)) {
        return baseId;
    }
    let suffix = 2;
    while (existingIds.has(`${baseId}-${suffix}`)) {
        suffix++;
    }
    return `${baseId}-${suffix}`;
}

function clampSpan(value: number | undefined, maxColumns: number, fallback: number): number {
    const n = value !== undefined && Number.isFinite(value) ? Math.floor(value) : fallback;
    return Math.min(Math.max(1, n), Math.max(1, maxColumns));
}

function normalizePositiveInt(value: number | undefined, fallback: number): number {
    return value !== undefined && Number.isInteger(value) && value >= 1 ? value : fallback;
}

function normalizeNonNegativeInt(value: number | undefined, fallback: number): number {
    return value !== undefined && Number.isInteger(value) && value >= 0 ? value : fallback;
}

// ========================================
// Gate G11: Deterministic Card Grid Validation
// ========================================

/**
 * Widget catalog descriptor returned by {@link CardGridValidationContext.ResolveWidget}
 * during Gate G11 validation.
 */
export interface CardGridWidgetDescriptor {
    /** True when the referenced widget exists in `MJ: Components` or `ClassFactory`. */
    Exists: boolean;
    /** Runtime specification when `Exists === true` for a spec-backed widget. */
    Spec?: Pick<ComponentSpec, 'name' | 'namespace' | 'version' | 'properties' | 'events'> | null;
    /** Compiled widget discovery metadata when `Exists === true` for a compiled Angular widget. */
    CompiledMetadata?: WidgetDiscoveryMetadata | null;
}

/**
 * Validation context supplied to {@link ValidateCardGridLayout} (Gate G11).
 */
export interface CardGridValidationContext {
    /** Resolves a placement's `widgetRef` to its catalog descriptor. */
    ResolveWidget: (widgetRef: CardGridWidgetRef) => CardGridWidgetDescriptor | null | undefined;
    /** Optional dashboard-level properties for validating `inputMappings`. */
    DashboardProperties?: DashboardProperty[];
}

/**
 * Structured Gate G11 validation diagnostic.
 */
export interface CardGridValidationIssue {
    Code:
        | 'MISSING_LAYOUT'
        | 'INVALID_GRID_CONFIG'
        | 'DUPLICATE_PLACEMENT_ID'
        | 'INVALID_PLACEMENT_BOUNDS'
        | 'INVALID_SURFACE'
        | 'MISSING_WIDGET_REF'
        | 'WIDGET_NOT_FOUND'
        | 'INVALID_PROP_TYPE'
        | 'MISSING_REQUIRED_PROP'
        | 'INVALID_INPUT_MAPPING';
    Layer: string;
    PlacementId?: string;
    Field: string;
    Message: string;
}

/**
 * Result of Gate G11 {@link ValidateCardGridLayout}.
 */
export interface CardGridValidationResult {
    Valid: boolean;
    Errors: CardGridValidationIssue[];
    Warnings: CardGridValidationIssue[];
}

/**
 * Gate G11 deterministic Card Grid validator:
 * enforces structural grid bounds, unique placement IDs, valid widget surfaces,
 * widget existence (runtime `MJ: Components` spec or compiled `ClassFactory` widget),
 * and property type / required-input validation using {@link ComponentTypeToValueType}.
 */
export function ValidateCardGridLayout(
    layout: CardGridLayoutConfig | null | undefined,
    context: CardGridValidationContext,
): CardGridValidationResult {
    const errors: CardGridValidationIssue[] = [];
    const warnings: CardGridValidationIssue[] = [];

    if (!layout) {
        errors.push({
            Code: 'MISSING_LAYOUT',
            Layer: 'root',
            Field: 'cardGrid',
            Message: 'Card Grid configuration is required when layoutMode is "card-grid".',
        });
        return { Valid: false, Errors: errors, Warnings: warnings };
    }

    if (layout.columns !== undefined && (!Number.isInteger(layout.columns) || layout.columns < 1)) {
        errors.push({
            Code: 'INVALID_GRID_CONFIG',
            Layer: 'root',
            Field: 'cardGrid.columns',
            Message: 'Card Grid columns must be a positive integer.',
        });
    }

    if (layout.surface !== undefined && !IsWidgetSurface(layout.surface)) {
        errors.push({
            Code: 'INVALID_SURFACE',
            Layer: 'root',
            Field: 'cardGrid.surface',
            Message: `Unsupported widget surface "${String(layout.surface)}".`,
        });
    }

    if (layout.layoutWidth !== undefined && !IsCardGridLayoutWidth(layout.layoutWidth)) {
        errors.push({
            Code: 'INVALID_GRID_CONFIG',
            Layer: 'root',
            Field: 'cardGrid.layoutWidth',
            Message: `Unsupported Card Grid layoutWidth "${String(layout.layoutWidth)}". Expected "standard" or "full".`,
        });
    }

    const rootColumns = normalizePositiveInt(layout.columns, DEFAULT_CARD_GRID_COLUMNS);

    if (layout.globalLayout) {
        validateLayer('global', layout.globalLayout, rootColumns, context, errors);
    } else if (layout.placements) {
        validateLayer('global', { columns: rootColumns, placements: layout.placements }, rootColumns, context, errors);
    }

    for (const roleLayout of layout.roleLayouts ?? []) {
        const layerName = `role:${roleLayout.roleName || roleLayout.roleId}`;
        if (!roleLayout.roleId || !roleLayout.roleId.trim()) {
            errors.push({
                Code: 'INVALID_GRID_CONFIG',
                Layer: layerName,
                Field: 'roleId',
                Message: 'Role layout must specify a non-empty roleId.',
            });
        }
        validateLayer(layerName, roleLayout, rootColumns, context, errors);
    }

    return {
        Valid: errors.length === 0,
        Errors: errors,
        Warnings: warnings,
    };
}

function validateLayer(
    layerName: string,
    layer: CardGridBaseLayout,
    defaultColumns: number,
    context: CardGridValidationContext,
    errors: CardGridValidationIssue[],
): void {
    if (layer.columns !== undefined && (!Number.isInteger(layer.columns) || layer.columns < 1)) {
        errors.push({
            Code: 'INVALID_GRID_CONFIG',
            Layer: layerName,
            Field: 'columns',
            Message: `Layer "${layerName}" columns must be a positive integer.`,
        });
    }
    if (layer.layoutWidth !== undefined && !IsCardGridLayoutWidth(layer.layoutWidth)) {
        errors.push({
            Code: 'INVALID_GRID_CONFIG',
            Layer: layerName,
            Field: 'layoutWidth',
            Message: `Layer "${layerName}" has unsupported layoutWidth "${String(layer.layoutWidth)}". Expected "standard" or "full".`,
        });
    }
    const maxCols = normalizePositiveInt(layer.columns, defaultColumns);
    const seenIds = new Set<string>();

    for (const placement of layer.placements ?? []) {
        validatePlacement(layerName, placement, maxCols, seenIds, context, errors);
    }
}

function validatePlacement(
    layerName: string,
    placement: CardGridPlacement,
    maxColumns: number,
    seenIds: Set<string>,
    context: CardGridValidationContext,
    errors: CardGridValidationIssue[],
): void {
    const id = placement.placementId?.trim();
    if (!id) {
        errors.push({
            Code: 'INVALID_PLACEMENT_BOUNDS',
            Layer: layerName,
            Field: 'placementId',
            Message: `Placement in layer "${layerName}" must specify a non-empty placementId.`,
        });
    } else if (seenIds.has(id)) {
        errors.push({
            Code: 'DUPLICATE_PLACEMENT_ID',
            Layer: layerName,
            PlacementId: id,
            Field: 'placementId',
            Message: `Duplicate placementId "${id}" in layer "${layerName}".`,
        });
    } else {
        seenIds.add(id);
    }

    if (!Number.isInteger(placement.colSpan) || placement.colSpan < 1 || placement.colSpan > maxColumns) {
        errors.push({
            Code: 'INVALID_PLACEMENT_BOUNDS',
            Layer: layerName,
            PlacementId: id,
            Field: 'colSpan',
            Message: `Placement "${id || '?'}" colSpan (${placement.colSpan}) must be an integer between 1 and ${maxColumns}.`,
        });
    }

    if (!Number.isInteger(placement.rowSpan) || placement.rowSpan < 1) {
        errors.push({
            Code: 'INVALID_PLACEMENT_BOUNDS',
            Layer: layerName,
            PlacementId: id,
            Field: 'rowSpan',
            Message: `Placement "${id || '?'}" rowSpan (${placement.rowSpan}) must be a positive integer.`,
        });
    }

    if (placement.surface !== undefined && !IsWidgetSurface(placement.surface)) {
        errors.push({
            Code: 'INVALID_SURFACE',
            Layer: layerName,
            PlacementId: id,
            Field: 'surface',
            Message: `Placement "${id || '?'}" has invalid surface "${String(placement.surface)}".`,
        });
    }

    const partTypeName = typeof placement.config?.type === 'string' && placement.config.type.trim()
        ? placement.config.type.trim()
        : (placement.widgetRef?.partTypeName?.trim() || null);
    if (IsBuiltInDataViewPartType(partTypeName)) {
        return;
    }

    const hasComponentName = Boolean(placement.widgetRef?.componentName?.trim());
    const hasCompiledClass = Boolean(placement.widgetRef?.compiledWidgetClassName?.trim());
    if (!hasComponentName && !hasCompiledClass) {
        errors.push({
            Code: 'MISSING_WIDGET_REF',
            Layer: layerName,
            PlacementId: id,
            Field: 'widgetRef',
            Message: `Placement "${id || '?'}" must specify widgetRef.componentName or widgetRef.compiledWidgetClassName.`,
        });
        return;
    }

    const descriptor = context.ResolveWidget(placement.widgetRef);
    if (!descriptor || !descriptor.Exists) {
        const refLabel = placement.widgetRef.compiledWidgetClassName || placement.widgetRef.componentName || 'unknown';
        errors.push({
            Code: 'WIDGET_NOT_FOUND',
            Layer: layerName,
            PlacementId: id,
            Field: 'widgetRef',
            Message: `Widget "${refLabel}" referenced by placement "${id || '?'}" was not found.`,
        });
        return;
    }

    const properties = descriptor.Spec?.properties ?? descriptor.CompiledMetadata?.Properties ?? [];
    const events = descriptor.Spec?.events ?? descriptor.CompiledMetadata?.Events ?? [];
    validatePlacementProperties(layerName, placement, properties, events, context.DashboardProperties ?? [], errors);
}

function validatePlacementProperties(
    layerName: string,
    placement: CardGridPlacement,
    declaredProperties: readonly ComponentProperty[],
    declaredEvents: readonly ComponentEvent[],
    dashboardProperties: DashboardProperty[],
    errors: CardGridValidationIssue[],
): void {
    if (declaredProperties.length === 0) return;

    const partInputs: DashboardPartInput[] = declaredProperties.map(prop => ({
        Name: prop.name,
        Type: ComponentTypeToValueType(prop.type),
        Description: prop.description,
        IsRequired: prop.required === true,
        HasOwnDefault: prop.defaultValue !== undefined,
        ServerSet: false,
    }));

    const partEvents: DashboardPartEventInfo[] = declaredEvents.map(event => ({
        Name: event.name,
        Values: (event.parameters ?? []).map(p => ({
            Name: p.name,
            Type: ComponentTypeToValueType(p.type),
        })),
    }));

    const mappings = placement.config?.inputMappings ?? [];
    if (mappings.length > 0) {
        const mappingErrors = ValidatePartMappings(
            placement.title || placement.placementId,
            mappings,
            { Inputs: partInputs, Events: partEvents },
            dashboardProperties,
        );
        for (const msg of mappingErrors) {
            errors.push({
                Code: 'INVALID_INPUT_MAPPING',
                Layer: layerName,
                PlacementId: placement.placementId,
                Field: 'config.inputMappings',
                Message: msg,
            });
        }
    }

    const staticProps = placement.config?.props ?? {};
    for (const prop of declaredProperties) {
        const expectedType = ComponentTypeToValueType(prop.type);
        const hasStaticValue = Object.prototype.hasOwnProperty.call(staticProps, prop.name)
            && staticProps[prop.name] !== undefined;
        const isMapped = mappings.some(m => m.Input === prop.name);

        if (hasStaticValue) {
            const rawValue = staticProps[prop.name];
            if (!matchesStaticPropValue(rawValue, expectedType)) {
                errors.push({
                    Code: 'INVALID_PROP_TYPE',
                    Layer: layerName,
                    PlacementId: placement.placementId,
                    Field: `config.props.${prop.name}`,
                    Message: `Placement "${placement.placementId}" prop "${prop.name}" expects type "${expectedType}" (declared "${prop.type}").`,
                });
            }
        } else if (prop.required && prop.defaultValue === undefined && !isMapped) {
            errors.push({
                Code: 'MISSING_REQUIRED_PROP',
                Layer: layerName,
                PlacementId: placement.placementId,
                Field: `config.props.${prop.name}`,
                Message: `Placement "${placement.placementId}" is missing required widget property "${prop.name}".`,
            });
        }
    }
}

function matchesStaticPropValue(value: JsonValue, expectedType: DashboardValueType): boolean {
    if (expectedType === 'any') return true;
    if (expectedType === 'unsupported') return true; // Complex object/array props are passed through structurally
    if (value === null) return true;
    if (!IsJsonPrimitive(value)) return false;
    return IsValueOfDashboardType(value, expectedType);
}

// ========================================
// Governed UserInfoEngine Override Persistence
// ========================================

/**
 * Loads per-user Card Grid placement overrides from `UserInfoEngine` (never `localStorage`).
 */
export async function LoadCardGridUserOverrides(
    dashboardId: string | null | undefined,
    provider?: IMetadataProvider | null,
    overrideStore?: WidgetUserSettingsStore | null,
): Promise<CardGridUserOverrides> {
    const key = BuildCardGridOverridesStorageKey(dashboardId);
    if (!key) return { placements: {} };

    const store = ResolveUserInfoStore(provider, overrideStore);
    if (!store) return { placements: {} };
    const user = provider?.CurrentUser;
    if (user) {
        await store.Config(false, user, provider ?? undefined);
    }

    const raw = store.GetSetting(key);
    if (!raw) return { placements: {} };

    try {
        const parsed: JsonObject | string | number | boolean | null = JSON.parse(raw);
        if (IsJsonObject(parsed) && IsJsonObject(parsed['placements'])) {
            const placements = extractValidatedOverrides(parsed['placements']);
            const addedPlacements = extractValidatedAddedPlacements(parsed['addedPlacements']);
            const layoutWidth = IsCardGridLayoutWidth(parsed['layoutWidth']) ? parsed['layoutWidth'] : undefined;
            return {
                ...placements,
                ...(addedPlacements.length > 0 ? { addedPlacements } : {}),
                ...(layoutWidth ? { layoutWidth } : {}),
            };
        }
        return { placements: {} };
    } catch {
        return { placements: {} };
    }
}

function extractValidatedAddedPlacements(rawAdded: JsonValue | undefined): CardGridPlacement[] {
    if (!Array.isArray(rawAdded)) return [];
    const results: CardGridPlacement[] = [];
    const seen = new Set<string>();

    for (const entry of rawAdded) {
        if (!IsJsonObject(entry)) continue;
        const placementId = typeof entry['placementId'] === 'string' ? entry['placementId'].trim() : '';
        if (!placementId || seen.has(placementId)) continue;
        const rawRef = entry['widgetRef'];
        const refObj = IsJsonObject(rawRef) ? rawRef : null;
        const rawConfig = IsJsonObject(entry['config']) ? entry['config'] : null;
        const configType = rawConfig && typeof rawConfig['type'] === 'string' ? rawConfig['type'].trim() : '';
        const partTypeName = (refObj && typeof refObj['partTypeName'] === 'string' ? refObj['partTypeName'].trim() : '')
            || (IsBuiltInDataViewPartType(configType) ? configType : '');

        const componentName = refObj && typeof refObj['componentName'] === 'string' ? refObj['componentName'].trim() : '';
        const compiledWidgetClassName = refObj && typeof refObj['compiledWidgetClassName'] === 'string'
            ? refObj['compiledWidgetClassName'].trim()
            : '';
        if (!componentName && !compiledWidgetClassName && !IsBuiltInDataViewPartType(partTypeName)) continue;

        const widgetRef: CardGridWidgetRef = {
            ...(componentName ? { componentName } : {}),
            ...(refObj && typeof refObj['componentNamespace'] === 'string' && refObj['componentNamespace'].trim()
                ? { componentNamespace: refObj['componentNamespace'].trim() }
                : {}),
            ...(refObj && typeof refObj['componentVersion'] === 'string' && refObj['componentVersion'].trim()
                ? { componentVersion: refObj['componentVersion'].trim() }
                : {}),
            ...(compiledWidgetClassName ? { compiledWidgetClassName } : {}),
            ...(partTypeName ? { partTypeName } : {}),
        };

        const rawSurface = entry['surface'];
        const surface = IsWidgetSurface(rawSurface) ? rawSurface : undefined;
        const colSpan = typeof entry['colSpan'] === 'number' && Number.isFinite(entry['colSpan'])
            ? entry['colSpan']
            : DEFAULT_CARD_GRID_COL_SPAN;
        const rowSpan = typeof entry['rowSpan'] === 'number' && Number.isFinite(entry['rowSpan'])
            ? entry['rowSpan']
            : DEFAULT_CARD_GRID_ROW_SPAN;
        const order = typeof entry['order'] === 'number' && Number.isFinite(entry['order'])
            ? entry['order']
            : results.length + 1;

        const rawHeightPx = typeof entry['heightPx'] === 'number' && Number.isFinite(entry['heightPx'])
            ? NormalizeCardGridHeightPx(entry['heightPx'])
            : null;
        seen.add(placementId);
        results.push({
            placementId,
            widgetRef,
            ...(typeof entry['title'] === 'string' && entry['title'].trim() ? { title: entry['title'].trim() } : {}),
            ...(typeof entry['icon'] === 'string' && entry['icon'].trim() ? { icon: entry['icon'].trim() } : {}),
            colSpan,
            rowSpan,
            ...(rawHeightPx !== null ? { heightPx: rawHeightPx } : {}),
            order,
            locked: false,
            ...(entry['selfHeaded'] === true ? { selfHeaded: true } : {}),
            ...(entry['startNewRow'] === true ? { startNewRow: true } : {}),
            ...(surface ? { surface } : {}),
            ...(IsJsonObject(entry['config']) ? { config: entry['config'] as CardGridPlacementConfig } : {}),
        });
    }
    return results;
}

function extractValidatedOverrides(rawPlacements: JsonObject): CardGridUserOverrides {
    const placements: Record<string, CardGridUserPlacementOverride> = {};
    for (const [id, entry] of Object.entries(rawPlacements)) {
        if (!IsJsonObject(entry)) continue;
        const placementId = typeof entry['placementId'] === 'string' && entry['placementId'].trim()
            ? entry['placementId']
            : id;
        const item: CardGridUserPlacementOverride = { placementId };
        if (typeof entry['title'] === 'string' && entry['title'].trim()) item.title = entry['title'].trim();
        if (typeof entry['icon'] === 'string' && entry['icon'].trim()) item.icon = entry['icon'].trim();
        if (typeof entry['colSpan'] === 'number') item.colSpan = entry['colSpan'];
        if (typeof entry['rowSpan'] === 'number') item.rowSpan = entry['rowSpan'];
        if (entry['heightPx'] === null) {
            item.heightPx = null;
        } else if (typeof entry['heightPx'] === 'number' && Number.isFinite(entry['heightPx'])) {
            item.heightPx = entry['heightPx'];
        }
        if (typeof entry['order'] === 'number') item.order = entry['order'];
        if (typeof entry['startNewRow'] === 'boolean') item.startNewRow = entry['startNewRow'];
        if (typeof entry['hidden'] === 'boolean') item.hidden = entry['hidden'];
        if (IsJsonObject(entry['config'])) {
            item.config = entry['config'] as CardGridPlacementConfig;
        }
        placements[id] = item;
    }
    return { placements };
}

/**
 * Persists per-user Card Grid placement overrides to `UserInfoEngine` (never `localStorage`).
 */
export async function SaveCardGridUserOverrides(
    dashboardId: string | null | undefined,
    overrides: CardGridUserOverrides,
    provider?: IMetadataProvider | null,
    overrideStore?: WidgetUserSettingsStore | null,
): Promise<boolean> {
    const key = BuildCardGridOverridesStorageKey(dashboardId);
    if (!key) return false;

    const store = ResolveUserInfoStore(provider, overrideStore);
    const user = provider?.CurrentUser;
    if (!store || !user) return false;

    await store.Config(false, user, provider ?? undefined);
    return store.SetSetting(key, JSON.stringify(overrides), user);
}

/**
 * Clears per-user Card Grid overrides AND cleans up stale per-placement widget settings
 * in `UserInfoEngine` during `ResetToDefault`.
 */
export async function ClearCardGridUserOverrides(
    dashboardId: string | null | undefined,
    placementIdsToCleanup: readonly string[],
    provider?: IMetadataProvider | null,
    overrideStore?: WidgetUserSettingsStore | null,
): Promise<boolean> {
    const key = BuildCardGridOverridesStorageKey(dashboardId);
    const store = ResolveUserInfoStore(provider, overrideStore);
    if (!store) return true;
    const user = provider?.CurrentUser;
    if (user) {
        await store.Config(false, user, provider ?? undefined);
    }

    const overridesDeleted = key ? await store.DeleteSetting(key) : true;
    const statesCleaned = await CleanupPlacementsUserState(placementIdsToCleanup, dashboardId, provider, store);
    return overridesDeleted && statesCleaned;
}

// ========================================
// Direct-Manipulation Canvas Helpers
// ========================================

/** Minimum column span allowed during fluid 12-column resize (quarter-width card). */
export const CARD_GRID_MIN_COL_SPAN = 3; // Quarter-width minimum (3 of 12 columns) unlocking 3+9, 4+8, 5+7, 6+6, 4+4+4, 3+3+3+3

/** Fluid 12-column resize snap widths: every integer column from 3 (1/4) through 12 (Full). */
export const CARD_GRID_RESIZE_SNAP_SPANS: readonly number[] = [3, 4, 5, 6, 7, 8, 9, 10, 11, 12];

/** Fluid micro-row track unit in pixels used for smooth 48px height resize snapping and alignment. */
export const DEFAULT_CARD_GRID_ROW_UNIT_PX = 48; // 48px fluid micro-row track increment for smooth bento height alignment

/** Minimum explicit card height expressed in 48px micro-row tracks (~144px). */
export const CARD_GRID_MIN_HEIGHT_ROWS = 3; // 3 x 48px = 144px minimum explicit height so cards fit header and body cleanly

/** Maximum explicit card height expressed in 48px micro-row tracks (~1152px). */
export const CARD_GRID_MAX_HEIGHT_ROWS = 24; // 24 x 48px = 1152px maximum explicit height preventing runaway tall cards

/** Minimum explicit card height in pixels (3 micro-row tracks). */
export const MIN_CARD_GRID_HEIGHT_PX = 144; // Minimum explicit card height (3 x 48px micro-row tracks)

/** Maximum explicit card height in pixels (24 micro-row tracks). */
export const MAX_CARD_GRID_HEIGHT_PX = 1152; // Maximum explicit card height (24 x 48px micro-row tracks)

/** Fluid micro-row snap stops from 3 (144px) through 24 (1152px). */
export const CARD_GRID_RESIZE_ROW_SPANS: readonly number[] = Array.from(
    { length: CARD_GRID_MAX_HEIGHT_ROWS - CARD_GRID_MIN_HEIGHT_ROWS + 1 },
    (_, idx) => CARD_GRID_MIN_HEIGHT_ROWS + idx,
);

/** Minimum pointer travel (px) from `pointerdown` before activating Card Grid drag-and-drop. */
export const CARD_GRID_DRAG_ACTIVATION_THRESHOLD_PX = 5; // 5px deadzone distinguishing click from drag start

/** Minimum pointer travel (px) after a live CSS `order` swap before allowing a swap back (prevents oscillation). */
export const CARD_GRID_DRAG_SWAP_HYSTERESIS_PX = 16; // 16px hysteresis preventing rapid back-and-forth card oscillation

/** Distance from top/bottom edge of scroll container (px) that triggers smooth auto-scroll while dragging. */
export const CARD_GRID_EDGE_SCROLL_ZONE_PX = 72; // 72px viewport edge band activating auto-scroll while dragging

/** Maximum inside-card top/bottom lip (px) resolving to a new-row drop on tall cards so hovering the upper body resolves beside. */
const CARD_GRID_ROW_LIP_MAX_PX = 36; // 36px max top/bottom lip keeps tall cards easy to drop beside

/** Width ratio threshold below which a card is treated as multi-column (allows 9+3 side-by-side rows). */
const CARD_GRID_MULTI_COL_WIDTH_RATIO = 0.85; // 85% threshold unlocks 9/12 (75%) + 3/12 (25%) side-by-side drops

/** Horizontal edge fraction on full-width cards that triggers beside-drop row splitting (`[12] -> [6, 6]` or `[8, 4]`). */
const CARD_GRID_FULL_WIDTH_SIDE_ZONE_RATIO = 0.22; // Left/right 22% side bands on full-width cards split the row beside

/**
 * Returns valid fluid snap column spans for the given grid column count.
 * On a 12-column grid, returns every integer column from `3` (`1/4`) to `12` (`Full`).
 */
export function GetCardGridResizeSnapSpans(columns: number = DEFAULT_CARD_GRID_COLUMNS): readonly number[] {
    const safeCols = normalizePositiveInt(columns, DEFAULT_CARD_GRID_COLUMNS);
    if (safeCols === DEFAULT_CARD_GRID_COLUMNS) {
        return CARD_GRID_RESIZE_SNAP_SPANS;
    }
    const minSpan = Math.max(1, Math.round(safeCols / 4));
    const spans: number[] = [];
    for (let col = minSpan; col <= safeCols; col++) {
        spans.push(col);
    }
    return spans;
}

/**
 * Snaps a normalized width ratio (`0..1+`) from a live pointer drag to the nearest
 * fluid column span (`3..12` on a 12-column grid).
 */
export function SnapColSpanFromRatio(ratio: number, columns: number = DEFAULT_CARD_GRID_COLUMNS): number {
    const safeCols = normalizePositiveInt(columns, DEFAULT_CARD_GRID_COLUMNS);
    const snaps = GetCardGridResizeSnapSpans(safeCols);
    const clampedRatio = Number.isFinite(ratio) ? Math.min(Math.max(ratio, 0), 1) : 1;
    const targetCols = clampedRatio * safeCols;
    let best = snaps[snaps.length - 1];
    let bestDist = Number.POSITIVE_INFINITY;
    for (const span of snaps) {
        const dist = Math.abs(targetCols - span);
        if (dist < bestDist) {
            bestDist = dist;
            best = span;
        }
    }
    return best;
}

/**
 * Snaps a target pixel width inside a grid of `gridWidthPx` to the nearest fluid column span (`3..12`).
 */
export function SnapColSpanFromWidth(
    targetWidthPx: number,
    gridWidthPx: number,
    columns: number = DEFAULT_CARD_GRID_COLUMNS,
): number {
    const safeGridWidth = Number.isFinite(gridWidthPx) && gridWidthPx > 0 ? gridWidthPx : 1;
    const safeTargetWidth = Number.isFinite(targetWidthPx) ? Math.max(0, targetWidthPx) : safeGridWidth;
    return SnapColSpanFromRatio(safeTargetWidth / safeGridWidth, columns);
}

/**
 * Steps a placement's `colSpan` one fluid column narrower (`-1`) or wider (`+1`) for keyboard resize accessibility.
 */
export function StepColSpanPreset(
    currentColSpan: number,
    direction: -1 | 1,
    columns: number = DEFAULT_CARD_GRID_COLUMNS,
): number {
    const snaps = GetCardGridResizeSnapSpans(columns);
    let idx = snaps.findIndex(s => s >= currentColSpan);
    if (idx < 0) idx = snaps.length - 1;
    const nextIdx = Math.min(Math.max(idx + direction, 0), snaps.length - 1);
    return snaps[nextIdx];
}

/**
 * Normalizes an optional explicit card height in pixels to a clamped multiple of `48px`
 * (`144px`..`1152px`), returning `null` for `Auto` when omitted, null, non-finite, or `<= 0`.
 */
export function NormalizeCardGridHeightPx(
    value: number | null | undefined,
    rowUnitPx: number = DEFAULT_CARD_GRID_ROW_UNIT_PX,
): number | null {
    if (value == null || !Number.isFinite(value) || value <= 0) {
        return null;
    }
    return SnapHeightPx(value, rowUnitPx);
}

/**
 * Snaps a live pointer drag target height in pixels to the nearest `48px` micro-row increment
 * clamped to `[144px..1152px]` (`CARD_GRID_MIN_HEIGHT_ROWS`..`CARD_GRID_MAX_HEIGHT_ROWS`).
 */
export function SnapHeightPx(
    targetHeightPx: number,
    rowUnitPx: number = DEFAULT_CARD_GRID_ROW_UNIT_PX,
): number {
    const safeUnit = Number.isFinite(rowUnitPx) && rowUnitPx >= 16 ? Math.round(rowUnitPx) : DEFAULT_CARD_GRID_ROW_UNIT_PX;
    const minPx = CARD_GRID_MIN_HEIGHT_ROWS * safeUnit;
    const maxPx = CARD_GRID_MAX_HEIGHT_ROWS * safeUnit;
    const safeHeight = Number.isFinite(targetHeightPx) ? targetHeightPx : minPx;
    const snappedRows = Math.min(
        CARD_GRID_MAX_HEIGHT_ROWS,
        Math.max(CARD_GRID_MIN_HEIGHT_ROWS, Math.round(safeHeight / safeUnit)),
    );
    return Math.min(maxPx, Math.max(minPx, snappedRows * safeUnit));
}

/**
 * Steps a card's explicit height one `48px` micro-row shorter (`-1`) or taller (`+1`) for keyboard resize.
 * When currently `Auto` (`null`), starts from `fallbackCurrentPx` (or `MIN_CARD_GRID_HEIGHT_PX`).
 */
export function StepHeightPx(
    currentHeightPx: number | null,
    direction: -1 | 1,
    fallbackCurrentPx?: number,
    rowUnitPx: number = DEFAULT_CARD_GRID_ROW_UNIT_PX,
): number {
    const safeUnit = Number.isFinite(rowUnitPx) && rowUnitPx >= 16 ? Math.round(rowUnitPx) : DEFAULT_CARD_GRID_ROW_UNIT_PX;
    const basePx = currentHeightPx !== null
        ? SnapHeightPx(currentHeightPx, safeUnit)
        : SnapHeightPx(fallbackCurrentPx ?? CARD_GRID_MIN_HEIGHT_ROWS * safeUnit, safeUnit);
    return SnapHeightPx(basePx + direction * safeUnit, safeUnit);
}

/**
 * Computes the proportional CSS Grid `grid-row: span N` track count for an explicit `heightPx`
 * on `minmax(48px, auto)` tracks with row gap `gapPx`, guaranteeing `N * rowUnit + (N - 1) * gap <= heightPx`
 * so explicit-height cards align cleanly with adjacent stacked cards without creating excess dead space.
 */
export function ComputeMicroRowSpanFromHeightPx(
    heightPx: number,
    gapPx: number = DEFAULT_CARD_GRID_GAP_PX,
    rowUnitPx: number = DEFAULT_CARD_GRID_ROW_UNIT_PX,
): number {
    const safeUnit = Number.isFinite(rowUnitPx) && rowUnitPx >= 16 ? rowUnitPx : DEFAULT_CARD_GRID_ROW_UNIT_PX;
    const safeGap = Number.isFinite(gapPx) && gapPx >= 0 ? gapPx : DEFAULT_CARD_GRID_GAP_PX;
    const safeHeight = Number.isFinite(heightPx) && heightPx > 0 ? heightPx : safeUnit;
    return Math.max(1, Math.floor((safeHeight + safeGap) / (safeUnit + safeGap)));
}

/**
 * Snaps a live pointer drag target height in pixels to the nearest micro-row count (`3..24` at `48px` steps).
 */
export function SnapRowSpanFromHeight(
    targetHeightPx: number,
    rowUnitPx: number = DEFAULT_CARD_GRID_ROW_UNIT_PX,
    _gapPx: number = DEFAULT_CARD_GRID_GAP_PX,
): number {
    const safeUnit = Number.isFinite(rowUnitPx) && rowUnitPx >= 16 ? rowUnitPx : DEFAULT_CARD_GRID_ROW_UNIT_PX;
    const safeHeight = Number.isFinite(targetHeightPx) ? Math.max(0, targetHeightPx) : safeUnit * CARD_GRID_MIN_HEIGHT_ROWS;
    return Math.min(
        CARD_GRID_MAX_HEIGHT_ROWS,
        Math.max(CARD_GRID_MIN_HEIGHT_ROWS, Math.round(safeHeight / safeUnit)),
    );
}

/**
 * Steps a placement's micro-row height one stop shorter (`-1`) or taller (`+1`) within `[3..24]`
 * for keyboard resize accessibility.
 */
export function StepRowSpanPreset(currentRowSpan: number, direction: -1 | 1): number {
    const snaps = CARD_GRID_RESIZE_ROW_SPANS;
    let idx = snaps.findIndex(s => s >= currentRowSpan);
    if (idx < 0) idx = snaps.length - 1;
    const nextIdx = Math.min(Math.max(idx + direction, 0), snaps.length - 1);
    return snaps[nextIdx];
}

/**
 * Human-readable fraction label for a fluid column span:
 * standard stops display crisp fractions (`3 → '1/4'`, `4 → '1/3'`, `6 → '1/2'`, `8 → '2/3'`,
 * `9 → '3/4'`, `12 → 'Full'`), and intermediate stops display `'5/12'`, `'7/12'`, `'10/12'`, `'11/12'`.
 */
export function FormatColSpanLabel(colSpan: number, columns: number = DEFAULT_CARD_GRID_COLUMNS): string {
    const safeCols = normalizePositiveInt(columns, DEFAULT_CARD_GRID_COLUMNS);
    if (colSpan >= safeCols) return 'Full';
    const ratio = colSpan / safeCols;
    if (Math.abs(ratio - 0.25) < 0.02) return '1/4';
    if (Math.abs(ratio - 1 / 3) < 0.02) return '1/3';
    if (Math.abs(ratio - 0.5) < 0.02) return '1/2';
    if (Math.abs(ratio - 2 / 3) < 0.02) return '2/3';
    if (Math.abs(ratio - 0.75) < 0.02) return '3/4';
    return `${colSpan}/${safeCols}`;
}

/**
 * Formats fluid Card Grid dimensions (`colSpan` + `Auto` or explicit `heightPx`) for badges,
 * live resize ghosts, and ARIA labels:
 * - Auto height: `'1/3 · Auto'`, `'Full · Auto'`
 * - Explicit height: `'1/3 · 480px'`, `'3/4 · 384px'`
 */
export function FormatPlacementDimensionsLabel(
    colSpan: number,
    rowSpan: number,
    columns: number = DEFAULT_CARD_GRID_COLUMNS,
    options: { heightPx?: number | null; includeWidthSuffix?: boolean; alwaysShowRows?: boolean } = {},
): string {
    const widthLabel = FormatColSpanLabel(colSpan, columns);
    let effectiveHeightPx: number | null = null;
    if (options.heightPx !== undefined) {
        effectiveHeightPx = NormalizeCardGridHeightPx(options.heightPx);
    } else if (Number.isFinite(rowSpan) && rowSpan >= CARD_GRID_MIN_HEIGHT_ROWS) {
        effectiveHeightPx = SnapHeightPx(rowSpan * DEFAULT_CARD_GRID_ROW_UNIT_PX);
    }

    if (effectiveHeightPx !== null) {
        return `${widthLabel} · ${Math.round(effectiveHeightPx)}px`;
    }
    return `${widthLabel} · Auto`;
}

/**
 * Bounding rectangle for a rendered Card Grid item used by pure 2D pointer hit-testing.
 */
export interface CardGridItemHitRect {
    PlacementId: string;
    Left: number;
    Top: number;
    Width: number;
    Height: number;
}

/**
 * Row placement intent derived from 2D pointer hit-testing during drag-and-drop:
 * - `'new-row-before'`: Start a dedicated row above the target (forces row-break on dragged card + following card).
 * - `'new-row-after'`: Start a dedicated row below the target (forces row-break on dragged card).
 * - `'beside'`: Place side-by-side on the same row as the target (clears row-break).
 */
export type CardGridDropRowIntent = 'new-row-before' | 'new-row-after' | 'beside';

/**
 * Result of resolving a pointer coordinate into a Card Grid drop insertion slot.
 */
export interface CardGridDropTargetResolution {
    TargetPlacementId: string | null;
    Position: 'before' | 'after' | null;
    TargetIndex: number;
    RowIntent: CardGridDropRowIntent;
}

/**
 * Pure 2D grid hit-testing helper for both card-to-card drag reorder and catalog-to-canvas drops.
 * Resolves `(clientX, clientY)` against sibling rects with explicit top/bottom row-break intent
 * and zero dead zones.
 */
export function ResolveGridDropTargetFromPoint(
    itemRects: readonly CardGridItemHitRect[],
    containerWidth: number,
    clientX: number,
    clientY: number,
    draggedPlacementId: string | null = null,
): CardGridDropTargetResolution {
    const siblings = draggedPlacementId
        ? itemRects.filter(r => r.PlacementId !== draggedPlacementId)
        : [...itemRects];

    if (siblings.length === 0) {
        return { TargetPlacementId: null, Position: null, TargetIndex: 0, RowIntent: 'new-row-before' };
    }

    const safeContainerWidth = Math.max(containerWidth, 1);

    let minTop = Number.POSITIVE_INFINITY;
    let maxBottom = Number.NEGATIVE_INFINITY;
    for (const r of siblings) {
        if (r.Top < minTop) minTop = r.Top;
        const bottom = r.Top + r.Height;
        if (bottom > maxBottom) maxBottom = bottom;
    }

    // Pass 0: Pointer is above all items -> new row at very top
    if (clientY < minTop) {
        return {
            TargetPlacementId: siblings[0].PlacementId,
            Position: 'before',
            TargetIndex: 0,
            RowIntent: 'new-row-before',
        };
    }

    // Pass 2 (checked before padded direct-hit): Pointer is below all items -> new row at very bottom
    if (clientY > maxBottom) {
        const last = siblings[siblings.length - 1];
        return {
            TargetPlacementId: last.PlacementId,
            Position: 'after',
            TargetIndex: siblings.length,
            RowIntent: 'new-row-after',
        };
    }

    const hitPad = 16;

    // Pass 1: Direct hit inside a sibling card (padded by gutter tolerance)
    let directBestIdx = -1;
    let directBestDistSq = Number.POSITIVE_INFINITY;
    for (let i = 0; i < siblings.length; i++) {
        const r = siblings[i];
        const inVert = clientY >= r.Top - hitPad && clientY <= r.Top + r.Height + hitPad;
        const inHoriz = clientX >= r.Left - hitPad && clientX <= r.Left + r.Width + hitPad;
        if (inVert && inHoriz) {
            const cx = r.Left + r.Width / 2;
            const cy = r.Top + r.Height / 2;
            const distSq = (clientX - cx) ** 2 + (clientY - cy) ** 2;
            if (distSq < directBestDistSq) {
                directBestDistSq = distSq;
                directBestIdx = i;
            }
        }
    }

    if (directBestIdx >= 0) {
        const hit = siblings[directBestIdx];
        const { Position, RowIntent } = resolveBeforeOrAfterWithIntent(hit, safeContainerWidth, clientX, clientY);
        return {
            TargetPlacementId: hit.PlacementId,
            Position,
            TargetIndex: Position === 'after' ? directBestIdx + 1 : directBestIdx,
            RowIntent,
        };
    }

    // Pass 1.5: Pointer is horizontally in empty space beside one or more cards on the same vertical row band.
    // Prefer the horizontally closest card overlapping clientY over a card on a different row above/below
    // (otherwise a full-width card directly below a tall narrow card wins Euclidean distance and snaps back to full width).
    let sameBandBestIdx = -1;
    let sameBandBestHorizDist = Number.POSITIVE_INFINITY;
    for (let i = 0; i < siblings.length; i++) {
        const r = siblings[i];
        if (clientY >= r.Top && clientY <= r.Top + r.Height) {
            const clampedX = Math.min(Math.max(clientX, r.Left), r.Left + r.Width);
            const horizDist = Math.abs(clientX - clampedX);
            if (horizDist < sameBandBestHorizDist) {
                sameBandBestHorizDist = horizDist;
                sameBandBestIdx = i;
            }
        }
    }

    if (sameBandBestIdx >= 0) {
        const hit = siblings[sameBandBestIdx];
        const { Position, RowIntent } = resolveBeforeOrAfterWithIntent(hit, safeContainerWidth, clientX, clientY);
        return {
            TargetPlacementId: hit.PlacementId,
            Position,
            TargetIndex: Position === 'after' ? sameBandBestIdx + 1 : sameBandBestIdx,
            RowIntent,
        };
    }

    // Pass 3: Pointer is in a gap between rows -> nearest sibling rect
    let nearestIdx = 0;
    let nearestDistSq = Number.POSITIVE_INFINITY;
    for (let i = 0; i < siblings.length; i++) {
        const r = siblings[i];
        const clampedX = Math.min(Math.max(clientX, r.Left), r.Left + r.Width);
        const clampedY = Math.min(Math.max(clientY, r.Top), r.Top + r.Height);
        const distSq = (clientX - clampedX) ** 2 + (clientY - clampedY) ** 2;
        if (distSq < nearestDistSq) {
            nearestDistSq = distSq;
            nearestIdx = i;
        }
    }

    const nearest = siblings[nearestIdx];
    const { Position, RowIntent } = resolveBeforeOrAfterWithIntent(nearest, safeContainerWidth, clientX, clientY);
    return {
        TargetPlacementId: nearest.PlacementId,
        Position,
        TargetIndex: Position === 'after' ? nearestIdx + 1 : nearestIdx,
        RowIntent,
    };
}

function resolveBeforeOrAfterWithIntent(
    rect: CardGridItemHitRect,
    containerWidth: number,
    clientX: number,
    clientY: number,
): { Position: 'before' | 'after'; RowIntent: CardGridDropRowIntent } {
    const midX = rect.Left + rect.Width / 2;
    const midY = rect.Top + rect.Height / 2;
    const edgeLip = Math.min(rect.Height * 0.18, CARD_GRID_ROW_LIP_MAX_PX);
    const topEdgeLimit = rect.Top + edgeLip;
    const bottomEdgeLimit = rect.Top + rect.Height - edgeLip;
    const isMultiColumnCard = rect.Width < containerWidth * CARD_GRID_MULTI_COL_WIDTH_RATIO;

    if (isMultiColumnCard) {
        // Empty side space horizontally outside a sibling card within its vertical bounds ALWAYS resolves 'beside'
        const withinVertBounds = clientY >= rect.Top && clientY <= rect.Top + rect.Height;
        if (withinVertBounds && clientX > rect.Left + rect.Width) {
            return { Position: 'after', RowIntent: 'beside' };
        }
        if (withinVertBounds && clientX < rect.Left) {
            return { Position: 'before', RowIntent: 'beside' };
        }

        if (clientY < topEdgeLimit) {
            return { Position: 'before', RowIntent: 'new-row-before' };
        }
        if (clientY > bottomEdgeLimit) {
            return { Position: 'after', RowIntent: 'new-row-after' };
        }
        return { Position: clientX < midX ? 'before' : 'after', RowIntent: 'beside' };
    }

    // Full-width card: left 22% / right 22% vertical middle band splits the row beside; center 56% & top/bottom lips stack above/below
    if (clientY >= topEdgeLimit && clientY <= bottomEdgeLimit) {
        const sideBand = rect.Width * CARD_GRID_FULL_WIDTH_SIDE_ZONE_RATIO;
        if (clientX <= rect.Left + sideBand) {
            return { Position: 'before', RowIntent: 'beside' };
        }
        if (clientX >= rect.Left + rect.Width - sideBand) {
            return { Position: 'after', RowIntent: 'beside' };
        }
    }

    return clientY < midY
        ? { Position: 'before', RowIntent: 'new-row-before' }
        : { Position: 'after', RowIntent: 'new-row-after' };
}

/** Minimal placement width/lock descriptor for {@link ComputeRowRebalanceColSpans}. */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface CardGridRowMember {
    placementId: string;
    colSpan: number;
    locked?: boolean;
}

/** Result of {@link ComputeRowRebalanceColSpans}. */
export interface CardGridRowRebalanceResult {
    /** True when the dragged card can join the target row (with or without width rebalancing); false when caller should fall back to a new row. */
    CanFit: boolean;
    /** Minimal map of `placementId -> colSpan` changes required so every card stays `>= minColSpan` and the row sums to `<= columns`. */
    ColSpanOverrides: Record<string, number>;
}

/**
 * Pure helper rebalancing column spans when dropping `draggedId` (`draggedColSpan`) `'beside'`
 * existing `rowMembers` on a `columns`-column grid:
 * - Step A: If `sum(existing) + draggedColSpan <= columns`, no width changes needed.
 * - Step B: If `remaining = columns - sum(existing) >= minColSpan`, shrink only `draggedId` to `remaining` (e.g. `[8]` + drop `6` -> `[8, 4]`).
 * - Step C: If the row is full (`remaining < minColSpan`) and unlocked neighbors can give up space down to `minColSpan`
 *   (up to 4 cards on a 12-col grid), carve space cleanly across the row (`[12]` + drop `4` -> `[8, 4]`, `[12]` + drop `12` -> `[6, 6]`,
 *   `[6, 6]` + drop -> `[4, 4, 4]`, `[4, 4, 4]` + drop -> `[3, 3, 3, 3]`). Locked neighbors are preserved untouched.
 *   Returns `{ CanFit: false, ColSpanOverrides: {} }` when the row cannot fit another card so the caller falls back to a new row.
 */
export function ComputeRowRebalanceColSpans(
    rowMembers: readonly CardGridRowMember[],
    draggedId: string,
    draggedColSpan: number,
    columns: number = DEFAULT_CARD_GRID_COLUMNS,
    minColSpan: number = CARD_GRID_MIN_COL_SPAN,
): CardGridRowRebalanceResult {
    const existing = rowMembers.filter(m => m.placementId !== draggedId);
    if (existing.length === 0) {
        return { CanFit: true, ColSpanOverrides: {} };
    }

    const safeCols = normalizePositiveInt(columns, DEFAULT_CARD_GRID_COLUMNS);
    const safeMin = Math.max(1, Math.floor(minColSpan));
    const safeDragged = Math.min(Math.max(safeMin, Math.floor(draggedColSpan)), safeCols);
    const existingSum = existing.reduce((sum, m) => sum + Math.max(1, Math.floor(m.colSpan)), 0);

    // Step A: Already fits with zero width changes
    if (existingSum + safeDragged <= safeCols) {
        return { CanFit: true, ColSpanOverrides: {} };
    }

    // Step B: Open slot >= minColSpan -> shrink only draggedId to fill remaining width
    const remaining = safeCols - existingSum;
    if (remaining >= safeMin) {
        return {
            CanFit: true,
            ColSpanOverrides: remaining !== draggedColSpan ? { [draggedId]: remaining } : {},
        };
    }

    // Step C: Row is full (< minColSpan left) -> rebalance unlocked neighbors + draggedId if room permits
    const lockedSum = existing
        .filter(m => m.locked === true)
        .reduce((sum, m) => sum + Math.max(1, Math.floor(m.colSpan)), 0);
    const unlocked = existing.filter(m => m.locked !== true);
    const totalFlexCount = unlocked.length + 1;
    const available = safeCols - lockedSum;

    if (unlocked.length === 0 || available < totalFlexCount * safeMin) {
        return { CanFit: false, ColSpanOverrides: {} };
    }

    const overrides: Record<string, number> = {};

    // Clean 2-card split (e.g., [12] + drop 4 -> [8, 4]; [12] + drop 6/12 -> [6, 6])
    if (unlocked.length === 1) {
        const neighbor = unlocked[0];
        const half = Math.floor(available / 2);
        const draggedNext = safeDragged <= half
            ? Math.max(safeMin, safeDragged)
            : Math.max(safeMin, half);
        const neighborNext = available - draggedNext;
        if (neighborNext < safeMin) {
            return { CanFit: false, ColSpanOverrides: {} };
        }
        if (neighborNext !== neighbor.colSpan) {
            overrides[neighbor.placementId] = neighborNext;
        }
        if (draggedNext !== draggedColSpan) {
            overrides[draggedId] = draggedNext;
        }
        return { CanFit: true, ColSpanOverrides: overrides };
    }

    // Multi-card balanced split ([6, 6] + drop -> [4, 4, 4], [8, 4] + drop -> [4, 4, 4], [4, 4, 4] + drop -> [3, 3, 3, 3])
    const baseWidth = Math.floor(available / totalFlexCount);
    let remainder = available - baseWidth * totalFlexCount;

    // Distribute any remainder columns to the widest existing unlocked neighbors first for deterministic balance
    const unlockedByWidth = [...unlocked].sort((a, b) => b.colSpan - a.colSpan || OrdinalCompare(a.placementId, b.placementId));
    const bonusIds = new Set<string>();
    for (const member of unlockedByWidth) {
        if (remainder <= 0) break;
        bonusIds.add(member.placementId);
        remainder--;
    }

    for (const member of unlocked) {
        const nextWidth = baseWidth + (bonusIds.has(member.placementId) ? 1 : 0);
        if (nextWidth !== member.colSpan) {
            overrides[member.placementId] = nextWidth;
        }
    }
    const draggedNext = baseWidth + (remainder > 0 ? remainder : 0);
    if (draggedNext !== draggedColSpan) {
        overrides[draggedId] = draggedNext;
    }

    return { CanFit: true, ColSpanOverrides: overrides };
}

/**
 * Convenience single-neighbor wrapper over {@link ComputeRowRebalanceColSpans} for 1-to-1 auto-fit checks.
 */
export function ComputeAutoFitColSpanForBesideDrop(
    targetColSpan: number,
    draggedColSpan: number,
    rowIntent: CardGridDropRowIntent,
    columns: number = DEFAULT_CARD_GRID_COLUMNS,
): number | null {
    if (rowIntent !== 'beside') return null;
    const safeCols = normalizePositiveInt(columns, DEFAULT_CARD_GRID_COLUMNS);
    const safeTarget = Math.max(1, Math.floor(targetColSpan));
    const safeDragged = Math.max(1, Math.floor(draggedColSpan));
    const remaining = safeCols - safeTarget;
    if (safeTarget + safeDragged > safeCols && remaining >= CARD_GRID_MIN_COL_SPAN) {
        return remaining;
    }
    return null;
}

/**
 * Pure helper computing the updated `startNewRow` map for every placement after dropping `draggedId`
 * into `nextOrderedIds` with the given `rowIntent`.
 */
export function ComputeStartNewRowForDrop(
    nextOrderedIds: readonly string[],
    draggedId: string,
    rowIntent: CardGridDropRowIntent,
    currentStartNewRowMap: Readonly<Record<string, boolean>>,
    targetPlacementId: string | null = null,
    position: 'before' | 'after' | null = null,
): Record<string, boolean> {
    const nextMap: Record<string, boolean> = { ...currentStartNewRowMap };
    const draggedIdx = nextOrderedIds.indexOf(draggedId);
    if (draggedIdx < 0) return nextMap;
    const nextSiblingId = draggedIdx + 1 < nextOrderedIds.length ? nextOrderedIds[draggedIdx + 1] : null;

    if (rowIntent === 'new-row-before') {
        nextMap[draggedId] = true;
        if (nextSiblingId) {
            nextMap[nextSiblingId] = true;
        }
        return nextMap;
    }

    if (rowIntent === 'new-row-after') {
        nextMap[draggedId] = true;
        if (nextSiblingId) {
            nextMap[nextSiblingId] = true;
        }
        return nextMap;
    }

    // rowIntent === 'beside': place side-by-side on the same row
    if (position === 'before' && targetPlacementId) {
        // Take the target's row-start position if it had one, and clear target's row-break so they sit side-by-side
        const targetWasNewRow = nextMap[targetPlacementId] === true;
        nextMap[draggedId] = targetWasNewRow;
        nextMap[targetPlacementId] = false;
    } else {
        nextMap[draggedId] = false;
    }
    return nextMap;
}

/**
 * Computes the DOM insertion index (into the full `orderedIds` array, `0..orderedIds.length`)
 * where the live Landing-Zone Blueprint slot should be rendered inside CSS Grid.
 *
 * Returns `null` when no landing zone should be shown (e.g. card hovering its own no-op origin).
 */
export function ComputeLandingZoneRenderIndex(
    orderedIds: readonly string[],
    draggedId: string | null,
    targetIndex: number | null,
): number | null {
    if (targetIndex === null || !Number.isFinite(targetIndex)) {
        return null;
    }

    if (draggedId === null) {
        // Catalog-to-canvas drop: targetIndex maps 1:1 into 0..orderedIds.length
        return Math.min(Math.max(Math.floor(targetIndex), 0), orderedIds.length);
    }

    const draggedIdx = orderedIds.indexOf(draggedId);
    if (draggedIdx < 0) {
        return null;
    }

    const filteredLen = orderedIds.length - 1;
    const clampedTarget = Math.min(Math.max(Math.floor(targetIndex), 0), filteredLen);

    // Dropping onto the card's own original position is a no-op; source placeholder already marks it
    if (clampedTarget === draggedIdx) {
        return null;
    }

    return clampedTarget < draggedIdx ? clampedTarget : clampedTarget + 1;
}

/**
 * Computes the vertical scroll delta (px per animation frame) when dragging near the top or bottom
 * edge of a scrollable container. Returns `0` when the pointer is outside the edge zone.
 */
export function ComputeEdgeAutoScrollDelta(
    clientY: number,
    containerTop: number,
    containerBottom: number,
    zonePx: number = CARD_GRID_EDGE_SCROLL_ZONE_PX,
): number {
    const safeZone = Math.max(1, zonePx);
    const distTop = clientY - containerTop;
    if (distTop >= -safeZone && distTop < safeZone) {
        const clampedDist = Math.max(0, distTop);
        const ratio = (safeZone - clampedDist) / safeZone;
        return -Math.round(4 + ratio * 14);
    }

    const distBottom = containerBottom - clientY;
    if (distBottom >= -safeZone && distBottom < safeZone) {
        const clampedDist = Math.max(0, distBottom);
        const ratio = (safeZone - clampedDist) / safeZone;
        return Math.round(4 + ratio * 14);
    }

    return 0;
}

/**
 * Pure helper computing the next placement ID sequence after dragging `draggedId` onto `targetIndex`.
 */
export function ComputeReorderedPlacementIds(
    orderedIds: readonly string[],
    draggedId: string,
    targetIndex: number,
): string[] {
    const currentIndex = orderedIds.indexOf(draggedId);
    if (currentIndex < 0) return [...orderedIds];
    const next = [...orderedIds];
    next.splice(currentIndex, 1);
    const boundedTarget = Math.min(Math.max(Math.floor(targetIndex), 0), next.length);
    next.splice(boundedTarget, 0, draggedId);
    return next;
}

/**
 * Applies an explicit ordered sequence of visible placement IDs (and optional `startNewRow`
 * overrides) to `CardGridUserOverrides`, preserving locked base placements untouched.
 */
export function ApplyCardGridReorderOrder(
    config: CardGridLayoutConfig | null | undefined,
    currentOverrides: CardGridUserOverrides | null | undefined,
    orderedIds: readonly string[],
    userRoleIds?: readonly string[],
    startNewRowOverrides?: Readonly<Record<string, boolean>>,
    colSpanOverrides?: Readonly<Record<string, number>>,
): { Overrides: CardGridUserOverrides; Applied: boolean } {
    let working = cloneUserOverrides(currentOverrides);
    const base = ResolveLayeredCardGridLayout(config, {
        userRoleIds,
        userOverrides: {
            placements: {},
            ...(working.addedPlacements ? { addedPlacements: working.addedPlacements } : {}),
        },
    });
    const lockedOrderById = new Map<string, number>();
    for (const p of base.Placements) {
        if (p.locked) {
            lockedOrderById.set(p.placementId, p.order);
        }
    }
    const assignedOrders = computeOrderSequenceForReorder(orderedIds, lockedOrderById);

    let anyApplied = false;
    for (let i = 0; i < orderedIds.length; i++) {
        const placementId = orderedIds[i];
        const hasRowFlag = startNewRowOverrides !== undefined
            && Object.prototype.hasOwnProperty.call(startNewRowOverrides, placementId);
        const hasColFit = colSpanOverrides !== undefined
            && Object.prototype.hasOwnProperty.call(colSpanOverrides, placementId);
        const patch: CardGridUserPlacementOverride = {
            placementId,
            order: assignedOrders[i],
            ...(hasRowFlag ? { startNewRow: startNewRowOverrides[placementId] } : {}),
            ...(hasColFit ? { colSpan: colSpanOverrides[placementId] } : {}),
        };
        const res = ApplyCardGridPlacementOverride(
            config,
            working,
            patch,
            userRoleIds,
        );
        if (res.Applied) {
            working = res.Overrides;
            anyApplied = true;
        }
    }
    return { Overrides: working, Applied: anyApplied };
}

/**
 * Computes strictly monotonic `order` values for `orderedIds` while respecting the fixed base
 * `order` values of locked placements (preserving 1..N when no locked placement blocks it).
 */
function computeOrderSequenceForReorder(
    orderedIds: readonly string[],
    lockedOrderById: ReadonlyMap<string, number>,
): number[] {
    const orders = orderedIds.map((id, i) => lockedOrderById.get(id) ?? (i + 1));

    for (let i = orderedIds.length - 2; i >= 0; i--) {
        if (lockedOrderById.has(orderedIds[i])) continue;
        if (orders[i] >= orders[i + 1]) {
            orders[i] = orders[i + 1] - 1;
        }
    }

    for (let i = 1; i < orderedIds.length; i++) {
        if (lockedOrderById.has(orderedIds[i])) continue;
        if (orders[i] <= orders[i - 1]) {
            let nextLockedOrder: number | null = null;
            for (let j = i + 1; j < orderedIds.length; j++) {
                const lockedVal = lockedOrderById.get(orderedIds[j]);
                if (lockedVal !== undefined) {
                    nextLockedOrder = lockedVal;
                    break;
                }
            }
            if (nextLockedOrder !== null && orders[i - 1] < nextLockedOrder) {
                let unlockedCount = 1;
                while (i + unlockedCount < orderedIds.length && !lockedOrderById.has(orderedIds[i + unlockedCount])) {
                    unlockedCount++;
                }
                const step = (nextLockedOrder - orders[i - 1]) / (unlockedCount + 1);
                orders[i] = orders[i - 1] + step;
            } else {
                orders[i] = orders[i - 1] + 1;
            }
        }
    }

    return orders;
}
