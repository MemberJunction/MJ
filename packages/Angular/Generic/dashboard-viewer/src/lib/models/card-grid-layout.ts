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
    config?: CardGridPlacementConfig;
    surface: WidgetSurface;
    /** True when an unlocked placement received at least one applied user override field. */
    hasUserOverride: boolean;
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
            resolved.push(toResolvedPlacement(basePlacement, columns, defaultSurface, false, defaultFrameless));
            continue;
        }

        if (override?.hidden === true) {
            continue;
        }

        resolved.push(applyUnlockedOverride(basePlacement, override, columns, defaultSurface, defaultFrameless));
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
        resolved.push(applyUnlockedOverride(unlockedAdded, override, columns, defaultSurface, false));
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
        config: placement.config ? { ...placement.config } : undefined,
        surface: placement.surface ?? defaultSurface,
        hasUserOverride,
    };
}

function applyUnlockedOverride(
    base: CardGridPlacement,
    override: CardGridUserPlacementOverride | undefined,
    columns: number,
    defaultSurface: WidgetSurface,
    defaultFrameless = false,
): ResolvedCardGridPlacement {
    if (!override) {
        return toResolvedPlacement(base, columns, defaultSurface, false, defaultFrameless);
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
    const config = override.config
        ? mergePlacementConfig(base.config, override.config)
        : (base.config ? { ...base.config } : undefined);

    const hasUserOverride = override.colSpan !== undefined
        || override.rowSpan !== undefined
        || override.order !== undefined
        || override.config !== undefined;

    // A frameless base card that the user resized below full width gracefully adopts card chrome so side-by-side cards stay visually structured
    const baseFrameless = base.frameless ?? defaultFrameless;
    const frameless = baseFrameless && colSpan >= columns;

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
        config,
        surface: base.surface ?? defaultSurface,
        hasUserOverride,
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
// Montessori Direct-Manipulation Helpers
// ========================================

/** Standard 12-column resize snap widths (1/3, 1/2, 2/3, Full). */
export const CARD_GRID_RESIZE_SNAP_SPANS: readonly number[] = [4, 6, 8, 12];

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
 * Applies an explicit ordered sequence of visible placement IDs to `CardGridUserOverrides`,
 * preserving locked base placements untouched.
 */
export function ApplyCardGridReorderOrder(
    config: CardGridLayoutConfig | null | undefined,
    currentOverrides: CardGridUserOverrides | null | undefined,
    orderedIds: readonly string[],
    userRoleIds?: readonly string[],
): { Overrides: CardGridUserOverrides; Applied: boolean } {
    let working = cloneUserOverrides(currentOverrides);
    let anyApplied = false;
    for (let i = 0; i < orderedIds.length; i++) {
        const placementId = orderedIds[i];
        const res = ApplyCardGridPlacementOverride(
            config,
            working,
            { placementId, order: i + 1 },
            userRoleIds,
        );
        if (res.Applied) {
            working = res.Overrides;
            anyApplied = true;
        }
    }
    return { Overrides: working, Applied: anyApplied };
}
