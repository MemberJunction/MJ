/**
 * @fileoverview Pure-TS layered Card Grid layout engine: `roleLayouts` priority & deterministic
 * normalized-UUID tie-breaking, flat `userOverrides` merging, locked placement enforcement,
 * user-added widgets/parts, Gate G11 deterministic validation, and `UserInfoEngine` persistence.
 * Zero Angular, zero DOM.
 */

import type { IMetadataProvider } from '@memberjunction/core';
import { FilterByUUIDs, NormalizeUUID, OrdinalCompare } from '@memberjunction/global';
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
    DEFAULT_CARD_GRID_COL_SPAN,
    DEFAULT_CARD_GRID_COLUMNS,
    DEFAULT_CARD_GRID_GAP_PX,
    DEFAULT_CARD_GRID_ROW_SPAN,
    DEFAULT_DATA_VIEW_COL_SPAN,
    DEFAULT_DATA_VIEW_HEIGHT_PX,
    NormalizeCardGridHeightPx,
} from './card-grid-geometry.js';
import { ValidatePartMappings } from './dashboard-config-validator.js';
import {
    ComponentTypeToValueType,
    DashboardPartEventInfo,
    DashboardPartInput,
    DashboardPartInputMapping,
    DashboardProperty,
    DashboardValueType,
    IsValueOfDashboardType,
} from './dashboard-properties.js';
import { IsBuiltInDataViewPartType } from './part-type-registry.js';
import {
    BuildCardGridOverridesStorageKey,
    CleanupPlacementsUserState,
    ResolveUserInfoStore,
    type WidgetDiscoveryMetadata,
    type WidgetUserSettingsStore,
} from './widget-discovery-types.js';

/** Horizontal container width mode for Card Grid dashboards (`'standard'` centered max-width vs `'full'` edge-to-edge). */
export type CardGridLayoutWidth = 'standard' | 'full';

/** Default horizontal container width mode for Card Grid dashboards. */
export const DEFAULT_CARD_GRID_LAYOUT_WIDTH: CardGridLayoutWidth = 'standard';

/** Type guard validating a Card Grid horizontal container width value (`'standard' | 'full'`). */
export function IsCardGridLayoutWidth(value: JsonValue | undefined): value is CardGridLayoutWidth {
    return value === 'standard' || value === 'full';
}

/**
 * Reference to a runtime TSX/JSX `MJ: Components` widget, a compiled widget class,
 * or a built-in Data & Views part (`View`, `Query`, `Artifact`, `WebURL`).
 */
export interface CardGridWidgetRef {
    componentName?: string; // case-violation-ok-legacy-back-compat: persisted CardGrid JSON schema
    componentNamespace?: string; // case-violation-ok-legacy-back-compat: persisted CardGrid JSON schema
    componentVersion?: string; // case-violation-ok-legacy-back-compat: persisted CardGrid JSON schema
    compiledWidgetClassName?: string; // case-violation-ok-legacy-back-compat: persisted CardGrid JSON schema
    partTypeName?: string; // case-violation-ok-legacy-back-compat: persisted CardGrid JSON schema
}

/** Strongly typed configuration carried on a Card Grid placement. */
export interface CardGridPlacementConfig {
    type?: string; // case-violation-ok-legacy-back-compat: persisted CardGrid JSON schema
    props?: Record<string, JsonValue>; // case-violation-ok-legacy-back-compat: persisted CardGrid JSON schema
    inputMappings?: DashboardPartInputMapping[]; // case-violation-ok-legacy-back-compat: persisted CardGrid JSON schema
    [key: string]: JsonValue | DashboardPartInputMapping[] | undefined;
}

/** A single widget placement inside a Card Grid base layout. */
export interface CardGridPlacement {
    placementId: string; // case-violation-ok-legacy-back-compat: persisted CardGrid JSON schema
    widgetRef: CardGridWidgetRef; // case-violation-ok-legacy-back-compat: persisted CardGrid JSON schema
    title?: string; // case-violation-ok-legacy-back-compat: persisted CardGrid JSON schema
    icon?: string; // case-violation-ok-legacy-back-compat: persisted CardGrid JSON schema
    colSpan: number; // case-violation-ok-legacy-back-compat: persisted CardGrid JSON schema
    rowSpan: number; // case-violation-ok-legacy-back-compat: persisted CardGrid JSON schema
    heightPx?: number; // case-violation-ok-legacy-back-compat: persisted CardGrid JSON schema
    order: number; // case-violation-ok-legacy-back-compat: persisted CardGrid JSON schema
    locked?: boolean; // case-violation-ok-legacy-back-compat: persisted CardGrid JSON schema
    frameless?: boolean; // case-violation-ok-legacy-back-compat: persisted CardGrid JSON schema
    selfHeaded?: boolean; // case-violation-ok-legacy-back-compat: persisted CardGrid JSON schema
    startNewRow?: boolean; // case-violation-ok-legacy-back-compat: persisted CardGrid JSON schema
    config?: CardGridPlacementConfig; // case-violation-ok-legacy-back-compat: persisted CardGrid JSON schema
    surface?: WidgetSurface; // case-violation-ok-legacy-back-compat: persisted CardGrid JSON schema
}

/** Base Card Grid layout definition (Global/org default or Role-scoped). */
export interface CardGridBaseLayout {
    columns?: number; // case-violation-ok-legacy-back-compat: persisted CardGrid JSON schema
    gapPx?: number; // case-violation-ok-legacy-back-compat: persisted CardGrid JSON schema
    layoutWidth?: CardGridLayoutWidth; // case-violation-ok-legacy-back-compat: persisted CardGrid JSON schema
    placements: CardGridPlacement[]; // case-violation-ok-legacy-back-compat: persisted CardGrid JSON schema
}

/**
 * Role-specific Card Grid base layout. Highest-priority matching role wins
 * exclusively — placements are never merged across roles.
 */
export interface CardGridRoleLayout extends CardGridBaseLayout {
    roleId: string; // case-violation-ok-legacy-back-compat: persisted CardGrid JSON schema
    roleName?: string; // case-violation-ok-legacy-back-compat: persisted CardGrid JSON schema
    priority: number; // case-violation-ok-legacy-back-compat: persisted CardGrid JSON schema
}

/** Flat user override for a single unlocked placement, keyed by `placementId`. */
export interface CardGridUserPlacementOverride {
    placementId: string; // case-violation-ok-legacy-back-compat: persisted CardGrid JSON schema
    title?: string; // case-violation-ok-legacy-back-compat: persisted CardGrid JSON schema
    icon?: string; // case-violation-ok-legacy-back-compat: persisted CardGrid JSON schema
    colSpan?: number; // case-violation-ok-legacy-back-compat: persisted CardGrid JSON schema
    rowSpan?: number; // case-violation-ok-legacy-back-compat: persisted CardGrid JSON schema
    heightPx?: number | null; // case-violation-ok-legacy-back-compat: persisted CardGrid JSON schema
    order?: number; // case-violation-ok-legacy-back-compat: persisted CardGrid JSON schema
    startNewRow?: boolean; // case-violation-ok-legacy-back-compat: persisted CardGrid JSON schema
    hidden?: boolean; // case-violation-ok-legacy-back-compat: persisted CardGrid JSON schema
    config?: CardGridPlacementConfig; // case-violation-ok-legacy-back-compat: persisted CardGrid JSON schema
}

/** Flat collection of per-placement user overrides keyed by `placementId`. */
export interface CardGridUserOverrides {
    placements: Record<string, CardGridUserPlacementOverride>; // case-violation-ok-legacy-back-compat: persisted CardGrid JSON schema
    addedPlacements?: CardGridPlacement[]; // case-violation-ok-legacy-back-compat: persisted CardGrid JSON schema
    layoutWidth?: CardGridLayoutWidth; // case-violation-ok-legacy-back-compat: persisted CardGrid JSON schema
}

/** Options passed to {@link AddCardGridUserWidget}. */
export interface AddCardGridUserWidgetOptions {
    PlacementId?: string;
    Title?: string;
    Icon?: string;
    ColSpan?: number;
    RowSpan?: number;
    HeightPx?: number;
    Order?: number;
    Config?: CardGridPlacementConfig;
    Surface?: WidgetSurface;
    UserRoleIds?: readonly string[];
}

/** Result of {@link AddCardGridUserWidget}. */
export interface AddCardGridUserWidgetResult {
    Overrides: CardGridUserOverrides;
    Placement: CardGridPlacement | null;
    Applied: boolean;
    Reason?: string;
}

/** Options passed to {@link AddCardGridUserPart}. */
export interface AddCardGridUserPartOptions {
    PartTypeName: string;
    Title: string;
    Icon?: string;
    Config: CardGridPlacementConfig;
    PlacementId?: string;
    ColSpan?: number;
    RowSpan?: number;
    HeightPx?: number;
    Order?: number;
    Surface?: WidgetSurface;
    UserRoleIds?: readonly string[];
}

/** Update payload passed to {@link UpdateCardGridUserPlacementConfig}. */
export interface UpdateCardGridUserPlacementConfigInput {
    Config: CardGridPlacementConfig;
    Title?: string;
    Icon?: string;
    WidgetRef?: CardGridWidgetRef;
}

/** Result of {@link RemoveCardGridUserWidget}. */
export interface RemoveCardGridUserWidgetResult {
    Overrides: CardGridUserOverrides;
    Removed: boolean;
}

/** Complete Card Grid layout configuration persisted inside `DashboardConfig.cardGrid`. */
export interface CardGridLayoutConfig {
    columns?: number; // case-violation-ok-legacy-back-compat: persisted CardGrid JSON schema
    gapPx?: number; // case-violation-ok-legacy-back-compat: persisted CardGrid JSON schema
    layoutWidth?: CardGridLayoutWidth; // case-violation-ok-legacy-back-compat: persisted CardGrid JSON schema
    surface?: WidgetSurface; // case-violation-ok-legacy-back-compat: persisted CardGrid JSON schema
    frameless?: boolean; // case-violation-ok-legacy-back-compat: persisted CardGrid JSON schema
    globalLayout?: CardGridBaseLayout; // case-violation-ok-legacy-back-compat: persisted CardGrid JSON schema
    placements?: CardGridPlacement[]; // case-violation-ok-legacy-back-compat: persisted CardGrid JSON schema
    roleLayouts?: CardGridRoleLayout[]; // case-violation-ok-legacy-back-compat: persisted CardGrid JSON schema
    userOverrides?: CardGridUserOverrides; // case-violation-ok-legacy-back-compat: persisted CardGrid JSON schema
}

/** Options passed to {@link ResolveLayeredCardGridLayout}. */
export interface ResolveCardGridLayoutOptions {
    userRoleIds?: readonly string[]; // case-violation-ok-legacy-back-compat: matches existing options API
    userOverrides?: CardGridUserOverrides | null; // case-violation-ok-legacy-back-compat: matches existing options API
    surface?: WidgetSurface; // case-violation-ok-legacy-back-compat: matches existing options API
    /** Optional host hook to detect compiled widgets that render their own header bar. */
    resolveSelfHeaded?: (widgetRef: CardGridWidgetRef) => boolean; // case-violation-ok-legacy-back-compat: matches options naming
}

/** Origin layer of a resolved Card Grid placement. */
export type CardGridLayerOrigin = 'global' | 'role' | 'user-added' | 'user-override';

/** Editing target scope for Card Grid Customize mode. */
export type CardGridEditingLayerScope = 'user' | 'global' | 'role';

/** Effective placement produced by {@link ResolveLayeredCardGridLayout}. */
export interface ResolvedCardGridPlacement {
    placementId: string; // case-violation-ok-legacy-back-compat: matches CardGridPlacement schema
    widgetRef: CardGridWidgetRef; // case-violation-ok-legacy-back-compat: matches CardGridPlacement schema
    title?: string; // case-violation-ok-legacy-back-compat: matches CardGridPlacement schema
    icon?: string; // case-violation-ok-legacy-back-compat: matches CardGridPlacement schema
    colSpan: number; // case-violation-ok-legacy-back-compat: matches CardGridPlacement schema
    rowSpan: number; // case-violation-ok-legacy-back-compat: matches CardGridPlacement schema
    heightPx: number | null; // case-violation-ok-legacy-back-compat: matches CardGridPlacement schema
    order: number; // case-violation-ok-legacy-back-compat: matches CardGridPlacement schema
    locked: boolean; // case-violation-ok-legacy-back-compat: matches CardGridPlacement schema
    frameless: boolean; // case-violation-ok-legacy-back-compat: matches CardGridPlacement schema
    selfHeaded: boolean; // case-violation-ok-legacy-back-compat: matches CardGridPlacement schema
    startNewRow: boolean; // case-violation-ok-legacy-back-compat: matches CardGridPlacement schema
    config?: CardGridPlacementConfig; // case-violation-ok-legacy-back-compat: matches CardGridPlacement schema
    surface: WidgetSurface; // case-violation-ok-legacy-back-compat: matches CardGridPlacement schema
    hasUserOverride: boolean; // case-violation-ok-legacy-back-compat: matches CardGridPlacement schema
    layerOrigin: CardGridLayerOrigin; // case-violation-ok-legacy-back-compat: matches CardGridPlacement schema
}

/** Deterministic result of {@link ResolveLayeredCardGridLayout}. */
export interface ResolvedCardGridLayout {
    WinningScope: 'role' | 'global';
    WinningRoleId: string | null;
    Columns: number;
    GapPx: number;
    LayoutWidth: CardGridLayoutWidth;
    Placements: ResolvedCardGridPlacement[];
    IgnoredLockedOverrides: string[];
}

/** Result of {@link ResetCardGridToDefault}. */
export interface ResetCardGridResult {
    Layout: ResolvedCardGridLayout;
    ClearedPlacementIds: string[];
    EmptyOverrides: CardGridUserOverrides;
}

/**
 * Selects the single highest-priority matching role layout (ties broken deterministically by
 * normalized UUID via `OrdinalCompare`). Returns `null` when no role matches.
 */
export function SelectWinningCardGridRoleLayout(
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
    const resolveSelfHeaded = options.resolveSelfHeaded;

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

    const winningRole = SelectWinningCardGridRoleLayout(config.roleLayouts, options.userRoleIds);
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
            resolved.push(toResolvedPlacement(basePlacement, columns, defaultSurface, false, baseLayerOrigin, defaultFrameless, resolveSelfHeaded));
            continue;
        }

        if (override?.hidden === true) {
            continue;
        }

        resolved.push(applyUnlockedOverride(basePlacement, override, columns, defaultSurface, baseLayerOrigin, defaultFrameless, resolveSelfHeaded));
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
        resolved.push(applyUnlockedOverride(unlockedAdded, override, columns, defaultSurface, 'user-added', false, resolveSelfHeaded));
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

/** Restores the Card Grid to its winning base layout and returns unlocked placement IDs to clean up. */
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
        resolveSelfHeaded: options.resolveSelfHeaded,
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

/** Appends a discovered pluggable widget onto `CardGridUserOverrides.addedPlacements` as unlocked. */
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

    const { columns, defaultSurface, existingIds, maxOrder } = collectBaseBounds(
        config,
        clonedCurrent,
        options.UserRoleIds,
        options.Surface,
    );

    let placementId: string;
    if (options.PlacementId !== undefined) {
        const trimmed = options.PlacementId.trim();
        if (!trimmed) {
            return { Overrides: clonedCurrent, Placement: null, Applied: false, Reason: 'PlacementId must be a non-empty string.' };
        }
        if (existingIds.has(trimmed)) {
            return { Overrides: clonedCurrent, Placement: null, Applied: false, Reason: `Placement "${trimmed}" already exists in the layout.` };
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

/** Appends ANY configured dashboard part (`View`, `Query`, `Artifact`, `WebURL`, or `Component`) onto user's personal layer. */
export function AddCardGridUserPart(
    config: CardGridLayoutConfig | null | undefined,
    currentOverrides: CardGridUserOverrides | null | undefined,
    options: AddCardGridUserPartOptions,
): AddCardGridUserWidgetResult {
    const clonedCurrent = cloneUserOverrides(currentOverrides);
    const partTypeName = options.PartTypeName?.trim() || (typeof options.Config?.type === 'string' ? options.Config.type.trim() : '');
    if (!partTypeName) {
        return { Overrides: clonedCurrent, Placement: null, Applied: false, Reason: 'PartTypeName is required to add a Card Grid part.' };
    }

    const widgetRef = buildWidgetRefFromPartConfig(partTypeName, options.Config);
    const { columns, defaultSurface, existingIds, maxOrder } = collectBaseBounds(
        config,
        clonedCurrent,
        options.UserRoleIds,
        options.Surface,
    );

    let placementId: string;
    if (options.PlacementId !== undefined) {
        const trimmed = options.PlacementId.trim();
        if (!trimmed || existingIds.has(trimmed)) {
            return {
                Overrides: clonedCurrent,
                Placement: null,
                Applied: false,
                Reason: !trimmed ? 'PlacementId must be a non-empty string.' : `Placement "${trimmed}" already exists in the layout.`,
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

/** Updates an unlocked placement's configuration (and optional title/icon) on the user's personal layer. */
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

/** Removes a user-added placement by `placementId` from `CardGridUserOverrides.addedPlacements`. */
export function RemoveCardGridUserWidget(
    currentOverrides: CardGridUserOverrides | null | undefined,
    placementId: string,
): RemoveCardGridUserWidgetResult {
    const cleanId = placementId.trim();
    const clonedCurrent = cloneUserOverrides(currentOverrides);
    const existingAdded = clonedCurrent.addedPlacements ?? [];
    if (!cleanId || !existingAdded.some(p => p.placementId === cleanId)) {
        return { Overrides: clonedCurrent, Removed: false };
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

/** Applies an override patch to an unlocked placement while rejecting locked or missing placements. */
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

/** Updates the user's personal horizontal container width override (`'standard' | 'full'`). */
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

/** Applies an explicit ordered sequence of visible placement IDs to `CardGridUserOverrides`. */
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
        const res = ApplyCardGridPlacementOverride(config, working, patch, userRoleIds);
        if (res.Applied) {
            working = res.Overrides;
            anyApplied = true;
        }
    }
    return { Overrides: working, Applied: anyApplied };
}

/** Maps a Card Grid placement's dimensions to a {@link WidgetSizeClass} relative to `totalColumns`. */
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

/**
 * Derives a portable {@link WidgetSizeClass} directly from optional Card Grid `colSpan` and `rowSpan`
 * values on a 12-column grid (used by compact/mobile hosts).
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

// ========================================
// Gate G11: Deterministic Card Grid Validation
// ========================================

/** Widget catalog descriptor returned by {@link CardGridValidationContext.ResolveWidget}. */
export interface CardGridWidgetDescriptor {
    Exists: boolean;
    Spec?: Pick<ComponentSpec, 'name' | 'namespace' | 'version' | 'properties' | 'events'> | null;
    CompiledMetadata?: WidgetDiscoveryMetadata | null;
}

/** Validation context supplied to {@link ValidateCardGridLayout}. */
export interface CardGridValidationContext {
    ResolveWidget: (widgetRef: CardGridWidgetRef) => CardGridWidgetDescriptor | null | undefined;
    DashboardProperties?: DashboardProperty[];
}

/** Structured Gate G11 validation diagnostic. */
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

/** Result of Gate G11 {@link ValidateCardGridLayout}. */
export interface CardGridValidationResult {
    Valid: boolean;
    Errors: CardGridValidationIssue[];
    Warnings: CardGridValidationIssue[];
}

/** Gate G11 deterministic Card Grid validator. */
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

    return { Valid: errors.length === 0, Errors: errors, Warnings: warnings };
}

// ========================================
// Governed UserInfoEngine Override Persistence
// ========================================

/** Loads per-user Card Grid placement overrides from `UserInfoEngine` (never `localStorage`). */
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

/** Persists per-user Card Grid placement overrides to `UserInfoEngine` (never `localStorage`). */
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

/** Clears per-user Card Grid overrides AND cleans up stale per-placement widget settings. */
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
// Internal Helpers
// ========================================

function collectBaseBounds(
    config: CardGridLayoutConfig | null | undefined,
    clonedCurrent: CardGridUserOverrides,
    userRoleIds: readonly string[] | undefined,
    surfaceOverride: WidgetSurface | undefined,
): { columns: number; defaultSurface: WidgetSurface; existingIds: Set<string>; maxOrder: number } {
    const defaultColumns = normalizePositiveInt(config?.columns, DEFAULT_CARD_GRID_COLUMNS);
    const defaultSurface: WidgetSurface = surfaceOverride ?? config?.surface ?? 'dashboard';
    const winningRole = SelectWinningCardGridRoleLayout(config?.roleLayouts, userRoleIds);
    const winningBase: CardGridBaseLayout = winningRole ?? config?.globalLayout ?? { placements: config?.placements ?? [] };
    const columns = normalizePositiveInt(winningBase.columns, defaultColumns);

    const existingIds = new Set<string>();
    let maxOrder = 0;
    for (const p of winningBase.placements ?? []) {
        existingIds.add(p.placementId);
        const ovOrder = clonedCurrent.placements[p.placementId]?.order;
        const effectiveOrder = ovOrder !== undefined && Number.isFinite(ovOrder) ? ovOrder : p.order;
        if (Number.isFinite(effectiveOrder) && effectiveOrder > maxOrder) maxOrder = effectiveOrder;
    }
    for (const p of clonedCurrent.addedPlacements ?? []) {
        existingIds.add(p.placementId);
        const ovOrder = clonedCurrent.placements[p.placementId]?.order;
        const effectiveOrder = ovOrder !== undefined && Number.isFinite(ovOrder) ? ovOrder : p.order;
        if (Number.isFinite(effectiveOrder) && effectiveOrder > maxOrder) maxOrder = effectiveOrder;
    }
    return { columns, defaultSurface, existingIds, maxOrder };
}

function toResolvedPlacement(
    placement: CardGridPlacement,
    columns: number,
    defaultSurface: WidgetSurface,
    hasUserOverride: boolean,
    layerOrigin: CardGridLayerOrigin,
    defaultFrameless = false,
    resolveSelfHeaded?: (widgetRef: CardGridWidgetRef) => boolean,
): ResolvedCardGridPlacement {
    const heightPx = NormalizeCardGridHeightPx(placement.heightPx);
    const selfHeaded = placement.selfHeaded === true || Boolean(resolveSelfHeaded?.(placement.widgetRef));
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
    resolveSelfHeaded?: (widgetRef: CardGridWidgetRef) => boolean,
): ResolvedCardGridPlacement {
    if (!override) {
        return toResolvedPlacement(base, columns, defaultSurface, false, baseOrigin, defaultFrameless, resolveSelfHeaded);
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

    const baseFrameless = base.frameless ?? defaultFrameless;
    const frameless = baseFrameless && colSpan >= columns && heightPx === null && (override.rowSpan === undefined || rowSpan <= 1);
    const selfHeaded = base.selfHeaded === true || Boolean(resolveSelfHeaded?.(base.widgetRef));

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
            if (pendingDash && result.length > 0) result += '-';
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
    if (!existingIds.has(baseId)) return baseId;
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
    if (expectedType === 'unsupported') return true;
    if (value === null) return true;
    if (!IsJsonPrimitive(value)) return false;
    return IsValueOfDashboardType(value, expectedType);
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
