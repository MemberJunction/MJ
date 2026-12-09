import { IndexByUUID, UUIDsEqual } from '@memberjunction/global';
import type { WidgetSurface } from '@memberjunction/interactive-component-types';
import {
    DEFAULT_CARD_GRID_COL_SPAN,
    DEFAULT_CARD_GRID_COLUMNS,
    DEFAULT_CARD_GRID_GAP_PX,
    DEFAULT_CARD_GRID_LAYOUT_WIDTH,
    DEFAULT_CARD_GRID_ROW_SPAN,
    DEFAULT_DATA_VIEW_COL_SPAN,
    DEFAULT_DATA_VIEW_HEIGHT_PX,
    IsBuiltInDataViewPartType,
    IsCardGridLayoutWidth,
    NormalizeCardGridHeightPx,
    ResolveLayeredCardGridLayout,
} from '@memberjunction/ng-dashboard-viewer';
import type {
    CardGridBaseLayout,
    CardGridLayoutConfig,
    CardGridLayoutWidth,
    CardGridPlacement,
    CardGridPlacementConfig,
    CardGridRoleLayout,
    CardGridUserOverrides,
    CardGridWidgetRef,
    DashboardConfig,
    WidgetDiscoveryMetadata,
} from '@memberjunction/ng-dashboard-viewer';

/**
 * Editing target scope when modifying a Card Grid dashboard:
 * - `'personal'`: writes only to the current user's `MJ: User Settings` via `UserInfoEngine`.
 * - `'global'`: writes to `cardGrid.globalLayout` on `MJ: Dashboards.UIConfigDetails`.
 * - `'role'`: writes to a specific `cardGrid.roleLayouts[]` entry on `MJ: Dashboards.UIConfigDetails`.
 */
export type DashboardLayerEditTarget = 'personal' | 'global' | 'role';

/** Default priority assigned when an admin creates the first role layout. */
export const DEFAULT_ROLE_LAYOUT_PRIORITY = 100;

/** Priority increment applied when creating additional role layouts. */
export const ROLE_LAYOUT_PRIORITY_STEP = 10;

/**
 * Sentinel role ID passed to `<mj-dashboard-viewer>`'s `UserRoleIds` when previewing/editing
 * Org Default (`globalLayout`) so `effectiveRoleIds()` does not fall back to the admin's own roles.
 */
export const GLOBAL_LAYER_PREVIEW_SENTINEL_ROLE_ID = '__mj_org_default_layer_preview__';

/** Role option displayed in the admin Role Layout dropdown. */
export interface DashboardRoleOption {
    RoleId: string;
    RoleName: string;
    HasCustomLayout: boolean;
    Priority: number;
}

/** Breakdown of a user's personal Card Grid overrides relative to their winning base layer. */
export interface DashboardOverrideBreakdown {
    TotalCount: number;
    HiddenCount: number;
    ReorderedCount: number;
    ResizedCount: number;
    AddedCount: number;
    ConfiguredCount: number;
    WidthOverridden?: boolean;
    HasCustomizations: boolean;
}

/** Stable zero-override breakdown instance. */
export const EMPTY_OVERRIDE_BREAKDOWN: DashboardOverrideBreakdown = {
    TotalCount: 0,
    HiddenCount: 0,
    ReorderedCount: 0,
    ResizedCount: 0,
    AddedCount: 0,
    ConfiguredCount: 0,
    HasCustomizations: false,
};

/** Placement summary row shown in the Layer Bar's admin lock panel or hidden-restore strip. */
export interface DashboardLayerPlacementItem {
    PlacementId: string;
    Title: string;
    Icon: string;
    ColSpan: number;
    RowSpan: number;
    Order: number;
    Locked: boolean;
    Hidden: boolean;
    IsUserAdded: boolean;
}

/** Minimal role row projected from `MJ: Roles` via `RunView` (`ResultType: 'simple'`). */
export interface DashboardRoleLookupRow {
    ID: string;
    Name: string;
}

/**
 * Computes an accurate breakdown of personal Card Grid overrides compared against
 * the user's winning base layer (Org Default or highest-priority matching Role Layout).
 */
export function ComputeOverrideBreakdown(
    config: CardGridLayoutConfig | null | undefined,
    overrides: CardGridUserOverrides | null | undefined,
    userRoleIds?: readonly string[],
    surface?: WidgetSurface,
): DashboardOverrideBreakdown {
    if (!overrides) {
        return { ...EMPTY_OVERRIDE_BREAKDOWN };
    }

    const baseResolved = ResolveLayeredCardGridLayout(config, {
        userRoleIds,
        userOverrides: { placements: {} },
        surface,
    });

    const hiddenIds = new Set<string>();
    const resizedIds = new Set<string>();
    const reorderedIds = new Set<string>();
    const configuredIds = new Set<string>();

    for (const basePlacement of baseResolved.Placements) {
        if (basePlacement.locked) continue;
        const ov = overrides.placements?.[basePlacement.placementId];
        if (!ov) continue;
        if (ov.hidden === true) {
            hiddenIds.add(basePlacement.placementId);
            continue;
        }
        if (
            (ov.colSpan !== undefined && ov.colSpan !== basePlacement.colSpan)
            || (ov.rowSpan !== undefined && ov.rowSpan !== basePlacement.rowSpan)
            || (ov.heightPx !== undefined && ov.heightPx !== basePlacement.heightPx)
        ) {
            resizedIds.add(basePlacement.placementId);
        }
        if (ov.order !== undefined && Number.isFinite(ov.order) && ov.order !== basePlacement.order) {
            reorderedIds.add(basePlacement.placementId);
        }
        if (ov.config !== undefined || ov.title !== undefined || ov.icon !== undefined) {
            configuredIds.add(basePlacement.placementId);
        }
    }

    let addedCount = 0;
    const seenAdded = new Set<string>();
    for (const added of overrides.addedPlacements ?? []) {
        const cleanId = added.placementId?.trim();
        if (!cleanId || seenAdded.has(cleanId)) continue;
        seenAdded.add(cleanId);
        if (overrides.placements?.[cleanId]?.hidden === true) continue;
        addedCount++;
    }

    const widthOverridden = IsCardGridLayoutWidth(overrides.layoutWidth)
        && overrides.layoutWidth !== baseResolved.LayoutWidth;

    const modifiedBaseIds = new Set<string>([
        ...hiddenIds,
        ...resizedIds,
        ...reorderedIds,
        ...configuredIds,
    ]);
    const totalCount = modifiedBaseIds.size + addedCount + (widthOverridden ? 1 : 0);

    return {
        TotalCount: totalCount,
        HiddenCount: hiddenIds.size,
        ReorderedCount: reorderedIds.size,
        ResizedCount: resizedIds.size,
        AddedCount: addedCount,
        ConfiguredCount: configuredIds.size,
        ...(widthOverridden ? { WidthOverridden: true } : {}),
        HasCustomizations: totalCount > 0,
    };
}

/**
 * Resolves a human-readable role name for a winning role ID by checking the Card Grid's
 * `roleLayouts`, then optional lookup rows from `MJ: Roles`, then falling back to the ID.
 */
export function ResolveWinningRoleName(
    config: CardGridLayoutConfig | null | undefined,
    winningRoleId: string | null | undefined,
    roles?: readonly DashboardRoleLookupRow[],
): string | null {
    const cleanId = winningRoleId?.trim();
    if (!cleanId) return null;

    const layoutMatch = config?.roleLayouts?.find(rl => UUIDsEqual(rl.roleId, cleanId));
    if (layoutMatch?.roleName?.trim()) {
        return layoutMatch.roleName.trim();
    }

    const roleMatch = roles?.find(r => UUIDsEqual(r.ID, cleanId));
    if (roleMatch?.Name?.trim()) {
        return roleMatch.Name.trim();
    }

    return cleanId;
}

/**
 * Builds the ordered list of role dropdown options, pairing all `MJ: Roles` rows (plus any
 * role layouts whose role ID was not in the lookup list) with custom-layout status and priority.
 */
export function BuildDashboardRoleOptions(
    config: CardGridLayoutConfig | null | undefined,
    roles: readonly DashboardRoleLookupRow[],
): DashboardRoleOption[] {
    const roleLayouts = config?.roleLayouts ?? [];
    const roleLayoutById = IndexByUUID(roleLayouts, rl => rl.roleId);
    const options: DashboardRoleOption[] = [];
    const seenIds = new Set<string>();

    for (const role of roles) {
        const cleanId = role.ID?.trim();
        if (!cleanId) continue;
        const normalized = cleanId.toLowerCase();
        if (seenIds.has(normalized)) continue;
        seenIds.add(normalized);

        const existingLayout = roleLayoutById.Get(cleanId);
        options.push({
            RoleId: cleanId,
            RoleName: role.Name?.trim() || existingLayout?.roleName?.trim() || cleanId,
            HasCustomLayout: Boolean(existingLayout),
            Priority: existingLayout ? existingLayout.priority : DEFAULT_ROLE_LAYOUT_PRIORITY,
        });
    }

    for (const rl of roleLayouts) {
        const cleanId = rl.roleId?.trim();
        if (!cleanId) continue;
        const normalized = cleanId.toLowerCase();
        if (seenIds.has(normalized)) continue;
        seenIds.add(normalized);

        options.push({
            RoleId: cleanId,
            RoleName: rl.roleName?.trim() || cleanId,
            HasCustomLayout: true,
            Priority: rl.priority,
        });
    }

    options.sort((a, b) => {
        if (a.HasCustomLayout !== b.HasCustomLayout) {
            return a.HasCustomLayout ? -1 : 1;
        }
        if (a.HasCustomLayout && b.Priority !== a.Priority) {
            return b.Priority - a.Priority;
        }
        return a.RoleName.localeCompare(b.RoleName);
    });

    return options;
}

/**
 * Deep-clones a {@link CardGridLayoutConfig} and ensures `globalLayout` is populated
 * (migrating legacy top-level `placements` into `globalLayout.placements` when needed).
 */
export function EnsureCardGridGlobalLayout(
    cardGrid: CardGridLayoutConfig | null | undefined,
): CardGridLayoutConfig {
    const columns = normalizePositiveInt(cardGrid?.columns, DEFAULT_CARD_GRID_COLUMNS);
    const gapPx = normalizeNonNegativeInt(cardGrid?.gapPx, DEFAULT_CARD_GRID_GAP_PX);
    const surface: WidgetSurface = cardGrid?.surface ?? 'dashboard';
    const rawGlobal = cardGrid?.globalLayout;
    const basePlacements = rawGlobal?.placements ?? cardGrid?.placements ?? [];

    const globalLayout: CardGridBaseLayout = {
        columns: normalizePositiveInt(rawGlobal?.columns, columns),
        gapPx: normalizeNonNegativeInt(rawGlobal?.gapPx, gapPx),
        ...(IsCardGridLayoutWidth(rawGlobal?.layoutWidth) ? { layoutWidth: rawGlobal.layoutWidth } : {}),
        placements: basePlacements.map(clonePlacement),
    };

    const roleLayouts: CardGridRoleLayout[] = (cardGrid?.roleLayouts ?? []).map(rl => ({
        roleId: rl.roleId,
        ...(rl.roleName ? { roleName: rl.roleName } : {}),
        priority: Number.isFinite(rl.priority) ? rl.priority : DEFAULT_ROLE_LAYOUT_PRIORITY,
        columns: normalizePositiveInt(rl.columns, columns),
        gapPx: normalizeNonNegativeInt(rl.gapPx, gapPx),
        ...(IsCardGridLayoutWidth(rl.layoutWidth) ? { layoutWidth: rl.layoutWidth } : {}),
        placements: (rl.placements ?? []).map(clonePlacement),
    }));

    return {
        columns,
        gapPx,
        ...(IsCardGridLayoutWidth(cardGrid?.layoutWidth) ? { layoutWidth: cardGrid.layoutWidth } : {}),
        surface,
        ...(cardGrid?.frameless !== undefined ? { frameless: cardGrid.frameless } : {}),
        globalLayout,
        ...(roleLayouts.length > 0 ? { roleLayouts } : {}),
    };
}

/**
 * Preserves existing `cardGrid` config when switching a dashboard to Card Grid mode,
 * or scaffolds a valid default `CardGridLayoutConfig` with an empty `globalLayout`.
 */
export function BuildDefaultCardGridConfig(
    existingConfig?: DashboardConfig | null,
): CardGridLayoutConfig {
    return EnsureCardGridGlobalLayout(existingConfig?.cardGrid);
}

/**
 * Creates a new Role Layout by deep-copying `cardGrid.globalLayout` placements.
 * If a layout for `roleId` already exists, returns a cloned config unchanged.
 */
export function CreateRoleLayoutFromGlobal(
    cardGrid: CardGridLayoutConfig | null | undefined,
    roleId: string,
    roleName: string,
    priority?: number,
): CardGridLayoutConfig {
    const cleanRoleId = roleId.trim();
    const ensured = EnsureCardGridGlobalLayout(cardGrid);
    if (!cleanRoleId) return ensured;

    const existingRoles = ensured.roleLayouts ?? [];
    if (existingRoles.some(rl => UUIDsEqual(rl.roleId, cleanRoleId))) {
        return ensured;
    }

    const nextPriority = priority !== undefined && Number.isFinite(priority)
        ? Math.round(priority)
        : computeNextRolePriority(existingRoles);

    const source = ensured.globalLayout ?? {
        columns: ensured.columns ?? DEFAULT_CARD_GRID_COLUMNS,
        gapPx: ensured.gapPx ?? DEFAULT_CARD_GRID_GAP_PX,
        placements: [],
    };

    const newRoleLayout: CardGridRoleLayout = {
        roleId: cleanRoleId,
        roleName: roleName.trim() || cleanRoleId,
        priority: nextPriority,
        columns: normalizePositiveInt(source.columns, ensured.columns ?? DEFAULT_CARD_GRID_COLUMNS),
        gapPx: normalizeNonNegativeInt(source.gapPx, ensured.gapPx ?? DEFAULT_CARD_GRID_GAP_PX),
        ...(IsCardGridLayoutWidth(source.layoutWidth) ? { layoutWidth: source.layoutWidth } : {}),
        placements: source.placements.map(clonePlacement),
    };

    return {
        ...ensured,
        roleLayouts: [...existingRoles, newRoleLayout],
    };
}

/** Removes the role layout matching `roleId` immutably. */
export function DeleteRoleLayout(
    cardGrid: CardGridLayoutConfig | null | undefined,
    roleId: string,
): CardGridLayoutConfig {
    const ensured = EnsureCardGridGlobalLayout(cardGrid);
    const remaining = (ensured.roleLayouts ?? []).filter(rl => !UUIDsEqual(rl.roleId, roleId));
    if (remaining.length === 0) {
        const { roleLayouts: _removed, ...rest } = ensured;
        return rest;
    }
    return {
        ...ensured,
        roleLayouts: remaining,
    };
}

/** Updates the numeric priority of the role layout matching `roleId` immutably. */
export function UpdateRoleLayoutPriority(
    cardGrid: CardGridLayoutConfig | null | undefined,
    roleId: string,
    priority: number,
): CardGridLayoutConfig {
    const ensured = EnsureCardGridGlobalLayout(cardGrid);
    if (!Number.isFinite(priority)) return ensured;
    const rounded = Math.round(priority);
    const updatedRoles = (ensured.roleLayouts ?? []).map(rl =>
        UUIDsEqual(rl.roleId, roleId) ? { ...rl, priority: rounded } : rl,
    );
    return {
        ...ensured,
        ...(updatedRoles.length > 0 ? { roleLayouts: updatedRoles } : {}),
    };
}

/** Updates the horizontal container width (`'standard' | 'full'`) on Org Default or a specific Role Layout immutably. */
export function SetBaseLayerLayoutWidth(
    cardGrid: CardGridLayoutConfig | null | undefined,
    target: 'global' | 'role',
    roleId: string | null,
    layoutWidth: CardGridLayoutWidth,
): CardGridLayoutConfig {
    const ensured = EnsureCardGridGlobalLayout(cardGrid);
    if (target === 'global') {
        const base = ensured.globalLayout ?? {
            columns: ensured.columns ?? DEFAULT_CARD_GRID_COLUMNS,
            gapPx: ensured.gapPx ?? DEFAULT_CARD_GRID_GAP_PX,
            placements: [],
        };
        return {
            ...ensured,
            layoutWidth,
            globalLayout: {
                ...base,
                layoutWidth,
            },
        };
    }

    const cleanRoleId = roleId?.trim();
    if (!cleanRoleId) return ensured;
    const roleLayouts = (ensured.roleLayouts ?? []).map(rl =>
        UUIDsEqual(rl.roleId, cleanRoleId) ? { ...rl, layoutWidth } : rl,
    );
    return {
        ...ensured,
        ...(roleLayouts.length > 0 ? { roleLayouts } : {}),
    };
}

/** Resolves the effective horizontal container width (`'standard' | 'full'`) for the active editing target layer. */
export function ResolveTargetLayerLayoutWidth(
    cardGrid: CardGridLayoutConfig | null | undefined,
    target: DashboardLayerEditTarget,
    selectedRoleId: string | null,
    overrides?: CardGridUserOverrides | null,
    userRoleIds?: readonly string[],
): CardGridLayoutWidth {
    const rootWidth: CardGridLayoutWidth = IsCardGridLayoutWidth(cardGrid?.layoutWidth)
        ? cardGrid.layoutWidth
        : DEFAULT_CARD_GRID_LAYOUT_WIDTH;

    if (target === 'global') {
        return IsCardGridLayoutWidth(cardGrid?.globalLayout?.layoutWidth)
            ? cardGrid.globalLayout.layoutWidth
            : rootWidth;
    }

    if (target === 'role') {
        const cleanRoleId = selectedRoleId?.trim();
        const roleLayout = cleanRoleId
            ? cardGrid?.roleLayouts?.find(rl => UUIDsEqual(rl.roleId, cleanRoleId))
            : undefined;
        if (roleLayout && IsCardGridLayoutWidth(roleLayout.layoutWidth)) {
            return roleLayout.layoutWidth;
        }
        return IsCardGridLayoutWidth(cardGrid?.globalLayout?.layoutWidth)
            ? cardGrid.globalLayout.layoutWidth
            : rootWidth;
    }

    return ResolveLayeredCardGridLayout(cardGrid, {
        userRoleIds,
        userOverrides: overrides,
    }).LayoutWidth;
}

/** Toggles `locked` (`true`/`false`) on a placement in Org Default or a specific Role Layout. */
export function ToggleBasePlacementLock(
    cardGrid: CardGridLayoutConfig | null | undefined,
    target: 'global' | 'role',
    roleId: string | null,
    placementId: string,
): CardGridLayoutConfig {
    return mutateBaseLayerPlacements(cardGrid, target, roleId, placements =>
        placements.map(p =>
            p.placementId === placementId ? { ...p, locked: !p.locked } : p,
        ),
    );
}

/** Reorders placements in Org Default or a specific Role Layout according to `orderedIds`, optional row-break overrides, and optional rebalanced `colSpan` overrides. */
export function ReorderBasePlacements(
    cardGrid: CardGridLayoutConfig | null | undefined,
    target: 'global' | 'role',
    roleId: string | null,
    orderedIds: readonly string[],
    startNewRowOverrides?: Readonly<Record<string, boolean>>,
    colSpanOverrides?: Readonly<Record<string, number>>,
): CardGridLayoutConfig {
    const ensured = EnsureCardGridGlobalLayout(cardGrid);
    const maxCols = resolveLayerColumns(ensured, target, roleId);
    return mutateBaseLayerPlacements(ensured, target, roleId, placements => {
        const orderIndex = new Map<string, number>();
        orderedIds.forEach((id, idx) => orderIndex.set(id, idx + 1));

        let fallbackOrder = orderedIds.length + 1;
        const updated = placements.map(p => {
            const explicitOrder = orderIndex.get(p.placementId);
            const hasRowBreakOverride = startNewRowOverrides !== undefined
                && Object.prototype.hasOwnProperty.call(startNewRowOverrides, p.placementId);
            const hasColSpanOverride = colSpanOverrides !== undefined
                && Object.prototype.hasOwnProperty.call(colSpanOverrides, p.placementId)
                && Number.isFinite(colSpanOverrides[p.placementId]);
            const nextColSpan = hasColSpanOverride
                ? Math.min(Math.max(1, Math.floor(colSpanOverrides[p.placementId])), maxCols)
                : p.colSpan;
            const nextPlacement: CardGridPlacement & { startNewRow?: boolean } = {
                ...p,
                colSpan: nextColSpan,
                order: explicitOrder !== undefined ? explicitOrder : fallbackOrder++,
                ...(hasRowBreakOverride ? { startNewRow: startNewRowOverrides[p.placementId] } : {}),
            };
            return nextPlacement;
        });

        updated.sort((a, b) => a.order - b.order);
        return updated;
    });
}

/** Resizes a placement's `colSpan`, optional `rowSpan`, and optional `heightPx` (`null` resets to Auto) in Org Default or a specific Role Layout. */
export function ResizeBasePlacement(
    cardGrid: CardGridLayoutConfig | null | undefined,
    target: 'global' | 'role',
    roleId: string | null,
    placementId: string,
    colSpan: number,
    rowSpan?: number,
    heightPx?: number | null,
): CardGridLayoutConfig {
    const ensured = EnsureCardGridGlobalLayout(cardGrid);
    const maxCols = resolveLayerColumns(ensured, target, roleId);
    const clampedCol = Math.min(Math.max(1, Math.floor(colSpan)), maxCols);
    const clampedRow = rowSpan !== undefined && Number.isFinite(rowSpan)
        ? Math.max(1, Math.floor(rowSpan))
        : undefined;
    return mutateBaseLayerPlacements(ensured, target, roleId, placements =>
        placements.map(p => {
            if (p.placementId !== placementId) return p;
            const next: CardGridPlacement = {
                ...p,
                colSpan: clampedCol,
                ...(clampedRow !== undefined ? { rowSpan: clampedRow } : {}),
            };
            if (heightPx === null) {
                delete next.heightPx;
                next.rowSpan = DEFAULT_CARD_GRID_ROW_SPAN;
            } else if (heightPx !== undefined) {
                const normalized = NormalizeCardGridHeightPx(heightPx);
                if (normalized === null) {
                    delete next.heightPx;
                } else {
                    next.heightPx = normalized;
                }
            }
            return next;
        }),
    );
}

/** Removes a placement from Org Default or a specific Role Layout. */
export function RemoveBasePlacement(
    cardGrid: CardGridLayoutConfig | null | undefined,
    target: 'global' | 'role',
    roleId: string | null,
    placementId: string,
): CardGridLayoutConfig {
    return mutateBaseLayerPlacements(cardGrid, target, roleId, placements =>
        placements.filter(p => p.placementId !== placementId),
    );
}

/**
 * Adds a discovered pluggable widget to Org Default (`globalLayout`) or a specific Role Layout.
 * Returns the updated immutable config and the newly added placement.
 */
export function AddWidgetToBaseLayout(
    cardGrid: CardGridLayoutConfig | null | undefined,
    target: 'global' | 'role',
    roleId: string | null,
    widget: WidgetDiscoveryMetadata,
): { CardGrid: CardGridLayoutConfig; Placement: CardGridPlacement | null } {
    const ensured = EnsureCardGridGlobalLayout(cardGrid);
    const widgetRef = buildWidgetRef(widget);
    if (!widgetRef) {
        return { CardGrid: ensured, Placement: null };
    }
    if (target === 'role') {
        const cleanRoleId = roleId?.trim();
        const hasRole = Boolean(cleanRoleId && (ensured.roleLayouts ?? []).some(rl => UUIDsEqual(rl.roleId, cleanRoleId)));
        if (!hasRole) {
            return { CardGrid: ensured, Placement: null };
        }
    }

    const maxCols = resolveLayerColumns(ensured, target, roleId);
    const surface: WidgetSurface = ensured.surface ?? 'dashboard';
    let createdPlacement: CardGridPlacement | null = null;

    const updated = mutateBaseLayerPlacements(ensured, target, roleId, placements => {
        const existingIds = new Set(placements.map(p => p.placementId));
        const maxOrder = placements.reduce((max, p) => (Number.isFinite(p.order) && p.order > max ? p.order : max), 0);
        const placementId = generateUniqueBasePlacementId(widget, existingIds);
        const colSpan = Math.min(
            Math.max(1, Math.floor(widget.DefaultColSpan ?? DEFAULT_CARD_GRID_COL_SPAN)),
            maxCols,
        );
        const rowSpan = Math.max(1, Math.floor(widget.DefaultRowSpan ?? DEFAULT_CARD_GRID_ROW_SPAN));

        createdPlacement = {
            placementId,
            widgetRef,
            title: widget.Title || widget.Name,
            ...(widget.Icon ? { icon: widget.Icon } : {}),
            colSpan,
            rowSpan,
            order: maxOrder + 1,
            locked: false,
            ...(widget.SelfHeaded === true ? { selfHeaded: true } : {}),
            surface,
        };
        return [...placements, createdPlacement];
    });

    return { CardGrid: updated, Placement: createdPlacement };
}

/** Input for adding any configured part (`View`, `Query`, `Artifact`, `WebURL`, or `Component`) to an Org/Role base layout. */
export interface AddBasePartInput {
    PartTypeName: string;
    Title: string;
    Icon?: string;
    Config: CardGridPlacementConfig;
    ColSpan?: number;
    RowSpan?: number;
    HeightPx?: number;
}

/** Input for updating an existing placement's configuration on an Org/Role base layout. */
export interface UpdateBasePlacementConfigInput {
    Config: CardGridPlacementConfig;
    Title?: string;
    Icon?: string;
}

/**
 * Adds any configured dashboard part (`View`, `Query`, `Artifact`, `WebURL`, or `Component`)
 * to Org Default (`globalLayout`) or a specific Role Layout immutably.
 */
export function AddPartToBaseLayout(
    cardGrid: CardGridLayoutConfig | null | undefined,
    target: 'global' | 'role',
    roleId: string | null,
    part: AddBasePartInput,
): { CardGrid: CardGridLayoutConfig; Placement: CardGridPlacement | null } {
    const ensured = EnsureCardGridGlobalLayout(cardGrid);
    const partTypeName = part.PartTypeName?.trim() || (typeof part.Config?.type === 'string' ? part.Config.type.trim() : '');
    if (!partTypeName) {
        return { CardGrid: ensured, Placement: null };
    }
    if (target === 'role') {
        const cleanRoleId = roleId?.trim();
        const hasRole = Boolean(cleanRoleId && (ensured.roleLayouts ?? []).some(rl => UUIDsEqual(rl.roleId, cleanRoleId)));
        if (!hasRole) {
            return { CardGrid: ensured, Placement: null };
        }
    }

    const maxCols = resolveLayerColumns(ensured, target, roleId);
    const surface: WidgetSurface = ensured.surface ?? 'dashboard';
    const isDataView = IsBuiltInDataViewPartType(partTypeName);
    const widgetRef = buildBasePartWidgetRef(partTypeName, part.Config);
    let createdPlacement: CardGridPlacement | null = null;

    const updated = mutateBaseLayerPlacements(ensured, target, roleId, placements => {
        const existingIds = new Set(placements.map(p => p.placementId));
        const maxOrder = placements.reduce((max, p) => (Number.isFinite(p.order) && p.order > max ? p.order : max), 0);
        const placementId = generateUniqueBasePartId(partTypeName, part.Title, existingIds);
        const defaultColSpan = isDataView ? DEFAULT_DATA_VIEW_COL_SPAN : DEFAULT_CARD_GRID_COL_SPAN;
        const colSpan = Math.min(Math.max(1, Math.floor(part.ColSpan ?? defaultColSpan)), maxCols);
        const rowSpan = Math.max(1, Math.floor(part.RowSpan ?? DEFAULT_CARD_GRID_ROW_SPAN));
        const rawHeightPx = part.HeightPx !== undefined ? part.HeightPx : (isDataView ? DEFAULT_DATA_VIEW_HEIGHT_PX : undefined);
        const normalizedHeightPx = NormalizeCardGridHeightPx(rawHeightPx);

        createdPlacement = {
            placementId,
            widgetRef,
            title: part.Title?.trim() || partTypeName,
            ...(part.Icon?.trim() ? { icon: part.Icon.trim() } : {}),
            colSpan,
            rowSpan,
            ...(normalizedHeightPx !== null ? { heightPx: normalizedHeightPx } : {}),
            order: maxOrder + 1,
            locked: false,
            surface,
            config: {
                ...part.Config,
                type: partTypeName,
            },
        };
        return [...placements, createdPlacement];
    });

    return { CardGrid: updated, Placement: createdPlacement };
}

/**
 * Updates an existing placement's `config`, optional `title`, optional `icon`, and `widgetRef`
 * inside Org Default (`globalLayout`) or a specific Role Layout immutably.
 */
export function UpdateBasePlacementConfig(
    cardGrid: CardGridLayoutConfig | null | undefined,
    target: 'global' | 'role',
    roleId: string | null,
    placementId: string,
    update: UpdateBasePlacementConfigInput,
): CardGridLayoutConfig {
    return mutateBaseLayerPlacements(cardGrid, target, roleId, placements =>
        placements.map(p => {
            if (p.placementId !== placementId) return p;
            const nextType = typeof update.Config.type === 'string' && update.Config.type.trim()
                ? update.Config.type.trim()
                : (p.config?.type ?? p.widgetRef.partTypeName ?? 'Component');
            return {
                ...p,
                widgetRef: buildBasePartWidgetRef(nextType, update.Config, p.widgetRef),
                ...(update.Title?.trim() ? { title: update.Title.trim() } : {}),
                ...(update.Icon?.trim() ? { icon: update.Icon.trim() } : {}),
                config: {
                    ...update.Config,
                    type: nextType,
                },
            };
        }),
    );
}

/**
 * Lists placements for the active editing layer so the Layer Bar can display admin Lock/Unlock
 * controls (in `'global'` / `'role'` mode) or hidden-placement restore chips (in `'personal'` mode).
 */
export function ListLayerPlacements(
    cardGrid: CardGridLayoutConfig | null | undefined,
    target: DashboardLayerEditTarget,
    selectedRoleId: string | null,
    overrides?: CardGridUserOverrides | null,
    userRoleIds?: readonly string[],
    surface?: WidgetSurface,
): DashboardLayerPlacementItem[] {
    if (!cardGrid) return [];

    if (target === 'global') {
        const basePlacements = cardGrid.globalLayout?.placements ?? cardGrid.placements ?? [];
        return basePlacements
            .map(toBasePlacementItem)
            .sort((a, b) => a.Order - b.Order || a.PlacementId.localeCompare(b.PlacementId));
    }

    if (target === 'role') {
        const cleanRoleId = selectedRoleId?.trim();
        if (!cleanRoleId) return [];
        const roleLayout = cardGrid.roleLayouts?.find(rl => UUIDsEqual(rl.roleId, cleanRoleId));
        if (!roleLayout) return [];
        return (roleLayout.placements ?? [])
            .map(toBasePlacementItem)
            .sort((a, b) => a.Order - b.Order || a.PlacementId.localeCompare(b.PlacementId));
    }

    // Personal target: list winning base placements (with hidden/override state) + user-added placements
    const baseResolved = ResolveLayeredCardGridLayout(cardGrid, {
        userRoleIds,
        userOverrides: { placements: {} },
        surface,
    });

    const items: DashboardLayerPlacementItem[] = baseResolved.Placements.map(p => {
        const ov = p.locked ? undefined : overrides?.placements?.[p.placementId];
        return {
            PlacementId: p.placementId,
            Title: p.title || p.widgetRef.componentName || p.widgetRef.compiledWidgetClassName || p.placementId,
            Icon: p.icon || 'fa-solid fa-cubes',
            ColSpan: ov?.colSpan ?? p.colSpan,
            RowSpan: ov?.rowSpan ?? p.rowSpan,
            Order: ov?.order ?? p.order,
            Locked: p.locked,
            Hidden: !p.locked && ov?.hidden === true,
            IsUserAdded: false,
        };
    });

    const baseIds = new Set(items.map(i => i.PlacementId));
    for (const added of overrides?.addedPlacements ?? []) {
        const cleanId = added.placementId?.trim();
        if (!cleanId || baseIds.has(cleanId)) continue;
        const ov = overrides?.placements?.[cleanId];
        if (ov?.hidden === true) continue;
        items.push({
            PlacementId: cleanId,
            Title: added.title || added.widgetRef.componentName || added.widgetRef.compiledWidgetClassName || cleanId,
            Icon: added.icon || 'fa-solid fa-cubes',
            ColSpan: ov?.colSpan ?? added.colSpan,
            RowSpan: ov?.rowSpan ?? added.rowSpan,
            Order: ov?.order ?? added.order,
            Locked: false,
            Hidden: false,
            IsUserAdded: true,
        });
    }

    items.sort((a, b) => a.Order - b.Order || a.PlacementId.localeCompare(b.PlacementId));
    return items;
}

/** Returns true if a Card Grid configuration contains at least one placement in any layer. */
export function HasAnyCardGridPlacements(cardGrid: CardGridLayoutConfig | null | undefined): boolean {
    if (!cardGrid) return false;
    if ((cardGrid.globalLayout?.placements?.length ?? 0) > 0) return true;
    if ((cardGrid.placements?.length ?? 0) > 0) return true;
    return (cardGrid.roleLayouts ?? []).some(rl => (rl.placements?.length ?? 0) > 0);
}

// ── Internal helpers ──────────────────────────────────────────────────────────

function mutateBaseLayerPlacements(
    cardGrid: CardGridLayoutConfig | null | undefined,
    target: 'global' | 'role',
    roleId: string | null,
    updater: (placements: CardGridPlacement[]) => CardGridPlacement[],
): CardGridLayoutConfig {
    const ensured = EnsureCardGridGlobalLayout(cardGrid);
    if (target === 'global') {
        const base = ensured.globalLayout ?? {
            columns: ensured.columns ?? DEFAULT_CARD_GRID_COLUMNS,
            gapPx: ensured.gapPx ?? DEFAULT_CARD_GRID_GAP_PX,
            placements: [],
        };
        return {
            ...ensured,
            globalLayout: {
                ...base,
                placements: updater(base.placements.map(clonePlacement)),
            },
        };
    }

    const cleanRoleId = roleId?.trim();
    if (!cleanRoleId) return ensured;
    const roleLayouts = (ensured.roleLayouts ?? []).map(rl => {
        if (!UUIDsEqual(rl.roleId, cleanRoleId)) return rl;
        return {
            ...rl,
            placements: updater((rl.placements ?? []).map(clonePlacement)),
        };
    });
    return {
        ...ensured,
        ...(roleLayouts.length > 0 ? { roleLayouts } : {}),
    };
}

function resolveLayerColumns(
    cardGrid: CardGridLayoutConfig,
    target: 'global' | 'role',
    roleId: string | null,
): number {
    const rootCols = normalizePositiveInt(cardGrid.columns, DEFAULT_CARD_GRID_COLUMNS);
    if (target === 'role' && roleId) {
        const match = cardGrid.roleLayouts?.find(rl => UUIDsEqual(rl.roleId, roleId));
        if (match) return normalizePositiveInt(match.columns, rootCols);
    }
    return normalizePositiveInt(cardGrid.globalLayout?.columns, rootCols);
}

function computeNextRolePriority(existingRoles: readonly CardGridRoleLayout[]): number {
    if (existingRoles.length === 0) return DEFAULT_ROLE_LAYOUT_PRIORITY;
    const maxPriority = existingRoles.reduce(
        (max, rl) => (Number.isFinite(rl.priority) && rl.priority > max ? rl.priority : max),
        0,
    );
    return maxPriority + ROLE_LAYOUT_PRIORITY_STEP;
}

function toBasePlacementItem(p: CardGridPlacement): DashboardLayerPlacementItem {
    return {
        PlacementId: p.placementId,
        Title: p.title || p.widgetRef.componentName || p.widgetRef.compiledWidgetClassName || p.placementId,
        Icon: p.icon || 'fa-solid fa-cubes',
        ColSpan: p.colSpan,
        RowSpan: p.rowSpan,
        Order: p.order,
        Locked: p.locked === true,
        Hidden: false,
        IsUserAdded: false,
    };
}

function clonePlacement(placement: CardGridPlacement): CardGridPlacement {
    return {
        ...placement,
        widgetRef: { ...placement.widgetRef },
        ...(placement.config
            ? {
                config: {
                    ...placement.config,
                    ...(placement.config.props ? { props: { ...placement.config.props } } : {}),
                    ...(placement.config.inputMappings
                        ? { inputMappings: placement.config.inputMappings.map(m => ({ ...m })) }
                        : {}),
                },
            }
            : {}),
    };
}

function buildWidgetRef(widget: WidgetDiscoveryMetadata): CardGridWidgetRef | null {
    if (widget.Kind === 'compiled-angular') {
        const className = (widget.CompiledWidgetClassName ?? widget.Name)?.trim();
        if (!className) return null;
        return { compiledWidgetClassName: className };
    }
    const componentName = widget.Name?.trim();
    if (!componentName) return null;
    const componentNamespace = widget.Namespace?.trim();
    const componentVersion = widget.Version?.trim();
    return {
        componentName,
        ...(componentNamespace ? { componentNamespace } : {}),
        ...(componentVersion ? { componentVersion } : {}),
    };
}

function generateUniqueBasePlacementId(
    widget: WidgetDiscoveryMetadata,
    existingIds: ReadonlySet<string>,
): string {
    const raw = (widget.WidgetId || widget.Name || 'widget').trim().toLowerCase();
    let slug = '';
    let pendingDash = false;
    for (let i = 0; i < raw.length; i++) {
        const ch = raw[i];
        const isAlphaNum = (ch >= 'a' && ch <= 'z') || (ch >= '0' && ch <= '9');
        if (isAlphaNum) {
            if (pendingDash && slug.length > 0) slug += '-';
            pendingDash = false;
            slug += ch;
        } else if (slug.length > 0) {
            pendingDash = true;
        }
    }
    const baseId = `widget-${slug || 'card'}`;
    if (!existingIds.has(baseId)) return baseId;
    let suffix = 2;
    while (existingIds.has(`${baseId}-${suffix}`)) {
        suffix++;
    }
    return `${baseId}-${suffix}`;
}

function buildBasePartWidgetRef(
    partTypeName: string,
    config: CardGridPlacementConfig,
    fallback?: CardGridWidgetRef,
): CardGridWidgetRef {
    if (IsBuiltInDataViewPartType(partTypeName)) {
        return { partTypeName };
    }
    const compiledClass = typeof config['compiledWidgetClassName'] === 'string' && config['compiledWidgetClassName'].trim()
        ? config['compiledWidgetClassName'].trim()
        : (typeof config['driverClass'] === 'string' && config['driverClass'].trim()
            ? config['driverClass'].trim()
            : fallback?.compiledWidgetClassName?.trim());
    if (compiledClass) {
        return { compiledWidgetClassName: compiledClass };
    }
    const componentName = typeof config['componentName'] === 'string' && config['componentName'].trim()
        ? config['componentName'].trim()
        : fallback?.componentName?.trim();
    if (componentName) {
        const componentNamespace = typeof config['componentNamespace'] === 'string' && config['componentNamespace'].trim()
            ? config['componentNamespace'].trim()
            : fallback?.componentNamespace?.trim();
        const componentVersion = typeof config['componentVersion'] === 'string' && config['componentVersion'].trim()
            ? config['componentVersion'].trim()
            : fallback?.componentVersion?.trim();
        return {
            componentName,
            ...(componentNamespace ? { componentNamespace } : {}),
            ...(componentVersion ? { componentVersion } : {}),
        };
    }
    return fallback ? { ...fallback } : { partTypeName };
}

function generateUniqueBasePartId(
    partTypeName: string,
    title: string,
    existingIds: ReadonlySet<string>,
): string {
    const raw = `${partTypeName}-${title || partTypeName}`.trim().toLowerCase();
    let slug = '';
    let pendingDash = false;
    for (let i = 0; i < raw.length; i++) {
        const ch = raw[i];
        const isAlphaNum = (ch >= 'a' && ch <= 'z') || (ch >= '0' && ch <= '9');
        if (isAlphaNum) {
            if (pendingDash && slug.length > 0) slug += '-';
            pendingDash = false;
            slug += ch;
        } else if (slug.length > 0) {
            pendingDash = true;
        }
    }
    const baseId = `part-${slug || 'card'}`;
    if (!existingIds.has(baseId)) return baseId;
    let suffix = 2;
    while (existingIds.has(`${baseId}-${suffix}`)) {
        suffix++;
    }
    return `${baseId}-${suffix}`;
}

function normalizePositiveInt(value: number | undefined, fallback: number): number {
    return value !== undefined && Number.isInteger(value) && value >= 1 ? value : fallback;
}

function normalizeNonNegativeInt(value: number | undefined, fallback: number): number {
    return value !== undefined && Number.isInteger(value) && value >= 0 ? value : fallback;
}
