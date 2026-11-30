import type { IMetadataProvider } from '@memberjunction/core';
import { FilterByUUIDs, NormalizeUUID, OrdinalCompare } from '@memberjunction/global';
import {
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

/**
 * Reference to either a runtime TSX/JSX `MJ: Components` widget or a compiled
 * Angular widget class registered with `MJGlobal.Instance.ClassFactory` (P13).
 */
export interface CardGridWidgetRef {
    /** Registered `MJ: Components` name for runtime TSX/JSX widgets. */
    componentName?: string;
    /** Optional `MJ: Components` namespace. */
    componentNamespace?: string;
    /** Optional `MJ: Components` semantic version. */
    componentVersion?: string;
    /** Registered `BaseDashboardPart` ClassFactory key for compiled Angular widgets (P13). */
    compiledWidgetClassName?: string;
}

/**
 * Strongly typed configuration carried on a Card Grid placement.
 */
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
    /** Explicit display order (ascending). */
    order: number;
    /** When true, user overrides cannot move, resize, hide, or reconfigure this placement. */
    locked?: boolean;
    /** When true, renders without outer card border/shadow/header in view mode so widgets blend seamlessly into the page. */
    frameless?: boolean;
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
export interface CardGridBaseLayout {
    /** Grid column count (defaults to {@link DEFAULT_CARD_GRID_COLUMNS}). */
    columns?: number;
    /** Grid gap in pixels (defaults to {@link DEFAULT_CARD_GRID_GAP_PX}). */
    gapPx?: number;
    /** Ordered placements in this base layout. */
    placements: CardGridPlacement[];
}

/**
 * Role-specific Card Grid base layout. Highest-priority matching role wins
 * exclusively — placements are never merged across roles.
 */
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
export interface CardGridUserPlacementOverride {
    placementId: string;
    colSpan?: number;
    rowSpan?: number;
    order?: number;
    startNewRow?: boolean;
    hidden?: boolean;
    config?: CardGridPlacementConfig;
}

/**
 * Flat collection of per-placement user overrides keyed by `placementId`, plus optional
 * user-added unlocked widget placements.
 */
export interface CardGridUserOverrides {
    placements: Record<string, CardGridUserPlacementOverride>;
    /** Optional user-added widget placements appended onto the winning base layout (always unlocked). */
    addedPlacements?: CardGridPlacement[]; // case-violation-ok-legacy-back-compat: matches CardGridUserOverrides.placements JSON schema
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
 * Result of {@link RemoveCardGridUserWidget}.
 */
export interface RemoveCardGridUserWidgetResult {
    Overrides: CardGridUserOverrides;
    Removed: boolean;
}

/**
 * Complete Card Grid layout configuration persisted inside `DashboardConfig.cardGrid`.
 */
export interface CardGridLayoutConfig {
    /** Default grid columns across layers (defaults to 12). */
    columns?: number;
    /** Default grid gap in pixels across layers (defaults to 16). */
    gapPx?: number;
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
export interface ResolvedCardGridPlacement {
    placementId: string;
    widgetRef: CardGridWidgetRef;
    title?: string;
    icon?: string;
    colSpan: number;
    rowSpan: number;
    order: number;
    locked: boolean;
    /** True when the card blends seamlessly with no outer frame/header in view mode (lifts into a tactile card in Customize mode). */
    frameless: boolean;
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
    const defaultSurface: WidgetSurface = options.surface ?? config?.surface ?? 'dashboard';

    if (!config) {
        return {
            WinningScope: 'global',
            WinningRoleId: null,
            Columns: defaultColumns,
            GapPx: defaultGap,
            Placements: [],
            IgnoredLockedOverrides: [],
        };
    }

    const winningRole = selectWinningRoleLayout(config.roleLayouts, options.userRoleIds);
    const winningBase: CardGridBaseLayout = winningRole ?? config.globalLayout ?? { placements: config.placements ?? [] };
    const baseLayerOrigin: 'role' | 'global' = winningRole ? 'role' : 'global';
    const columns = normalizePositiveInt(winningBase.columns, defaultColumns);
    const gapPx = normalizeNonNegativeInt(winningBase.gapPx, defaultGap);
    const defaultFrameless = config.frameless === true;
    const overrides = options.userOverrides ?? config.userOverrides ?? null;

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

    const newPlacement: CardGridPlacement = {
        placementId,
        widgetRef,
        title: options.Title?.trim() || widgetMetadata.Title,
        icon: options.Icon?.trim() || widgetMetadata.Icon,
        colSpan: clampSpan(options.ColSpan ?? widgetMetadata.DefaultColSpan, columns, DEFAULT_CARD_GRID_COL_SPAN),
        rowSpan: Math.max(1, Math.floor(options.RowSpan ?? widgetMetadata.DefaultRowSpan ?? DEFAULT_CARD_GRID_ROW_SPAN)),
        order: options.Order !== undefined && Number.isFinite(options.Order) ? options.Order : maxOrder + 1,
        locked: false,
        surface: options.Surface ?? defaultSurface,
        ...(options.Config ? { config: clonePlacementConfig(options.Config) } : {}),
    };

    const nextAdded = [...(clonedCurrent.addedPlacements ?? []), newPlacement];
    return {
        Overrides: {
            placements: clonedCurrent.placements,
            addedPlacements: nextAdded,
        },
        Placement: clonePlacement(newPlacement),
        Applied: true,
    };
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

    return {
        Overrides: {
            placements: {
                ...clonedCurrent.placements,
                [patch.placementId]: merged,
            },
            ...(clonedCurrent.addedPlacements ? { addedPlacements: clonedCurrent.addedPlacements } : {}),
        },
        Applied: true,
    };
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

function toResolvedPlacement(
    placement: CardGridPlacement,
    columns: number,
    defaultSurface: WidgetSurface,
    hasUserOverride: boolean,
    layerOrigin: CardGridLayerOrigin,
    defaultFrameless = false,
): ResolvedCardGridPlacement {
    return {
        placementId: placement.placementId,
        widgetRef: { ...placement.widgetRef },
        title: placement.title,
        icon: placement.icon,
        colSpan: clampSpan(placement.colSpan, columns, DEFAULT_CARD_GRID_COL_SPAN),
        rowSpan: Math.max(1, Math.floor(placement.rowSpan || DEFAULT_CARD_GRID_ROW_SPAN)),
        order: Number.isFinite(placement.order) ? placement.order : 0,
        locked: placement.locked === true,
        frameless: placement.frameless ?? defaultFrameless,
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
        || override.order !== undefined
        || override.startNewRow !== undefined
        || override.config !== undefined;

    // A frameless base card that the user resized below full width or stretched vertically adopts card chrome so 2D bento cards stay visually structured
    const baseFrameless = base.frameless ?? defaultFrameless;
    const frameless = baseFrameless && colSpan >= columns && (override.rowSpan === undefined || rowSpan <= 1);

    const layerOrigin: CardGridLayerOrigin = baseOrigin === 'user-added'
        ? 'user-added'
        : (hasUserOverride ? 'user-override' : baseOrigin);

    return {
        placementId: base.placementId,
        widgetRef: { ...base.widgetRef },
        title: base.title,
        icon: base.icon,
        colSpan,
        rowSpan,
        order,
        locked: false,
        frameless,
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
    return {
        ...(base ?? {}),
        ...override,
        ...(mergedProps ? { props: mergedProps } : {}),
    };
}

function cloneUserOverrides(overrides: CardGridUserOverrides | null | undefined): CardGridUserOverrides {
    const placements = clonePlacementsMap(overrides?.placements);
    const addedPlacements = overrides?.addedPlacements?.map(clonePlacement);
    return addedPlacements && addedPlacements.length > 0
        ? { placements, addedPlacements }
        : { placements };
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
    validatePlacementProperties(layerName, placement, properties, context.DashboardProperties ?? [], errors);
}

function validatePlacementProperties(
    layerName: string,
    placement: CardGridPlacement,
    declaredProperties: readonly ComponentProperty[],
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

    const mappings = placement.config?.inputMappings ?? [];
    if (mappings.length > 0) {
        const mappingErrors = ValidatePartMappings(
            placement.title || placement.placementId,
            mappings,
            { Inputs: partInputs, Events: [] },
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
            return addedPlacements.length > 0
                ? { ...placements, addedPlacements }
                : placements;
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
        if (!IsJsonObject(rawRef)) continue;

        const componentName = typeof rawRef['componentName'] === 'string' ? rawRef['componentName'].trim() : '';
        const compiledWidgetClassName = typeof rawRef['compiledWidgetClassName'] === 'string'
            ? rawRef['compiledWidgetClassName'].trim()
            : '';
        if (!componentName && !compiledWidgetClassName) continue;

        const widgetRef: CardGridWidgetRef = {
            ...(componentName ? { componentName } : {}),
            ...(typeof rawRef['componentNamespace'] === 'string' && rawRef['componentNamespace'].trim()
                ? { componentNamespace: rawRef['componentNamespace'].trim() }
                : {}),
            ...(typeof rawRef['componentVersion'] === 'string' && rawRef['componentVersion'].trim()
                ? { componentVersion: rawRef['componentVersion'].trim() }
                : {}),
            ...(compiledWidgetClassName ? { compiledWidgetClassName } : {}),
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

        seen.add(placementId);
        results.push({
            placementId,
            widgetRef,
            ...(typeof entry['title'] === 'string' && entry['title'].trim() ? { title: entry['title'].trim() } : {}),
            ...(typeof entry['icon'] === 'string' && entry['icon'].trim() ? { icon: entry['icon'].trim() } : {}),
            colSpan,
            rowSpan,
            order,
            locked: false,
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
        if (typeof entry['colSpan'] === 'number') item.colSpan = entry['colSpan'];
        if (typeof entry['rowSpan'] === 'number') item.rowSpan = entry['rowSpan'];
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

/** Standard 12-column resize snap widths (1/3, 1/2, 2/3, Full). */
export const CARD_GRID_RESIZE_SNAP_SPANS: readonly number[] = [4, 6, 8, 12];

/** Standard 2D Bento row span snap stops (1x, 2x, 3x rows). */
export const CARD_GRID_RESIZE_ROW_SPANS: readonly number[] = [1, 2, 3];

/** Baseline single-row track height in pixels used for 2D Bento height resize snapping. */
export const DEFAULT_CARD_GRID_ROW_UNIT_PX = 140;

/** Minimum pointer travel (px) from `pointerdown` before activating Card Grid drag-and-drop. */
export const CARD_GRID_DRAG_ACTIVATION_THRESHOLD_PX = 5;

/** Minimum pointer travel (px) after a live CSS `order` swap before allowing a swap back (prevents oscillation). */
export const CARD_GRID_DRAG_SWAP_HYSTERESIS_PX = 16;

/** Distance from top/bottom edge of scroll container (px) that triggers smooth auto-scroll while dragging. */
export const CARD_GRID_EDGE_SCROLL_ZONE_PX = 72;

/**
 * Returns valid snap column spans for the given grid column count.
 */
export function GetCardGridResizeSnapSpans(columns: number = DEFAULT_CARD_GRID_COLUMNS): readonly number[] {
    const safeCols = normalizePositiveInt(columns, DEFAULT_CARD_GRID_COLUMNS);
    if (safeCols === 12) {
        return CARD_GRID_RESIZE_SNAP_SPANS;
    }
    const candidates = [
        Math.max(1, Math.round(safeCols / 3)),
        Math.max(1, Math.round(safeCols / 2)),
        Math.max(1, Math.round((safeCols * 2) / 3)),
        safeCols,
    ];
    return [...new Set(candidates)].sort((a, b) => a - b);
}

/**
 * Snaps a normalized width ratio (`0..1+`) from a live pointer drag to the nearest
 * tactile column span (`4`, `6`, `8`, `12` on a 12-column grid).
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
 * Steps a placement's `colSpan` one snap stop narrower (`-1`) or wider (`+1`) for keyboard resize accessibility.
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
 * Snaps a live pointer drag target height in pixels to the nearest 2D Bento row span (`1`, `2`, `3`).
 */
export function SnapRowSpanFromHeight(
    targetHeightPx: number,
    rowUnitPx: number = DEFAULT_CARD_GRID_ROW_UNIT_PX,
    gapPx: number = DEFAULT_CARD_GRID_GAP_PX,
): number {
    const safeUnit = Number.isFinite(rowUnitPx) && rowUnitPx > 20 ? rowUnitPx : DEFAULT_CARD_GRID_ROW_UNIT_PX;
    const safeGap = Number.isFinite(gapPx) && gapPx >= 0 ? gapPx : DEFAULT_CARD_GRID_GAP_PX;
    const safeHeight = Number.isFinite(targetHeightPx) ? Math.max(0, targetHeightPx) : safeUnit;

    let best = CARD_GRID_RESIZE_ROW_SPANS[0];
    let bestDist = Number.POSITIVE_INFINITY;
    for (const span of CARD_GRID_RESIZE_ROW_SPANS) {
        const expectedHeight = span * safeUnit + Math.max(0, span - 1) * safeGap;
        const dist = Math.abs(safeHeight - expectedHeight);
        if (dist < bestDist) {
            bestDist = dist;
            best = span;
        }
    }
    return best;
}

/**
 * Steps a placement's `rowSpan` one snap stop shorter (`-1`) or taller (`+1`) within `{1, 2, 3}`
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
 * Human-readable fraction label for a snapped column span (`1/3`, `1/2`, `2/3`, `Full`).
 */
export function FormatColSpanLabel(colSpan: number, columns: number = DEFAULT_CARD_GRID_COLUMNS): string {
    const safeCols = normalizePositiveInt(columns, DEFAULT_CARD_GRID_COLUMNS);
    if (colSpan >= safeCols) return 'Full';
    const ratio = colSpan / safeCols;
    if (Math.abs(ratio - 1 / 3) < 0.06) return '1/3';
    if (Math.abs(ratio - 0.5) < 0.06) return '1/2';
    if (Math.abs(ratio - 2 / 3) < 0.06) return '2/3';
    return `${colSpan}/${safeCols}`;
}

/**
 * Formats 2D Bento dimensions (`colSpan` + `rowSpan`) for badges, resize ghosts, and ARIA labels.
 * - Single-row compact badge: `'1/2'` (or `'1/2 width'` when `includeWidthSuffix` is true)
 * - Multi-row: `'1/2 × 2 rows'`, `'Full × 3 rows'`
 * - When `alwaysShowRows` is true (e.g. during height/corner resize): `'1/2 × 1 row'`
 */
export function FormatPlacementDimensionsLabel(
    colSpan: number,
    rowSpan: number,
    columns: number = DEFAULT_CARD_GRID_COLUMNS,
    options: { includeWidthSuffix?: boolean; alwaysShowRows?: boolean } = {},
): string {
    const widthLabel = FormatColSpanLabel(colSpan, columns);
    const safeRows = Math.max(1, Math.floor(Number.isFinite(rowSpan) ? rowSpan : 1));
    if (safeRows > 1 || options.alwaysShowRows) {
        const unit = safeRows === 1 ? 'row' : 'rows';
        return `${widthLabel} × ${safeRows} ${unit}`;
    }
    return options.includeWidthSuffix ? `${widthLabel} width` : widthLabel;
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

    // Pass 3: Pointer is in a gap or beside cards -> nearest sibling rect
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
    const isMultiColumnCard = rect.Width < containerWidth * 0.75;
    if (isMultiColumnCard) {
        const topEdgeLimit = rect.Top + rect.Height * 0.24;
        const bottomEdgeLimit = rect.Top + rect.Height * 0.76;
        if (clientY < topEdgeLimit) {
            return { Position: 'before', RowIntent: 'new-row-before' };
        }
        if (clientY > bottomEdgeLimit) {
            return { Position: 'after', RowIntent: 'new-row-after' };
        }
        return { Position: clientX < midX ? 'before' : 'after', RowIntent: 'beside' };
    }
    return clientY < midY
        ? { Position: 'before', RowIntent: 'new-row-before' }
        : { Position: 'after', RowIntent: 'new-row-after' };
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
): { Overrides: CardGridUserOverrides; Applied: boolean } {
    let working = cloneUserOverrides(currentOverrides);
    let anyApplied = false;
    for (let i = 0; i < orderedIds.length; i++) {
        const placementId = orderedIds[i];
        const hasRowFlag = startNewRowOverrides !== undefined
            && Object.prototype.hasOwnProperty.call(startNewRowOverrides, placementId);
        const patch: CardGridUserPlacementOverride = {
            placementId,
            order: i + 1,
            ...(hasRowFlag ? { startNewRow: startNewRowOverrides[placementId] } : {}),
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
