import { EntityInfo, IMetadataProvider, UserInfo } from '@memberjunction/core';
import { MJDashboardEntity, UserInfoEngine } from '@memberjunction/core-entities';
import { MJGlobal } from '@memberjunction/global';
import { IsJsonObject, JsonObject } from '@memberjunction/interactive-component-types';
import {
    ApplyCardGridPlacementOverride,
    BaseDashboardPart,
    CardGridLayoutConfig,
    CardGridPlacement,
    CardGridUserOverrides,
    CardGridUserPlacementOverride,
    CardGridValidationResult,
    CardGridWidgetDescriptor,
    CardGridWidgetRef,
    ClearCardGridUserOverrides,
    DashboardConfig,
    ResetCardGridResult,
    ResetCardGridToDefault,
    ResolvedCardGridLayout,
    ResolveLayeredCardGridLayout,
    ValidateCardGridLayout,
    WidgetDiscoveryMetadata,
    WidgetUserSettingsStore,
} from '@memberjunction/ng-dashboard-viewer';

/**
 * UserInfoEngine setting key storing per-user Core Home Card Grid overrides
 * (`visibility/hide`, `order`, `colSpan`, `rowSpan`, and placement `config`).
 */
export const HOME_CARD_GRID_USER_OVERLAY_SETTING = 'HomeApp.CardGridUserOverlay';

/**
 * UserInfoEngine setting key indicating whether Core Home renders in layered Card Grid mode.
 */
export const HOME_CARD_GRID_ENABLED_SETTING = 'HomeApp.CardGridEnabled';

/**
 * Deterministic dashboard scope identifier used when persisting or cleaning up per-placement
 * widget settings for Core Home Card Grid placements in `UserInfoEngine`.
 */
export const CORE_HOME_DASHBOARD_SCOPE_ID = 'home-core-card-grid';

/** Registered `BaseDashboardPart` ClassFactory key for the Core Home Quick Access widget. */
export const HOME_QUICK_ACCESS_WIDGET_CLASS = 'HomeQuickAccessWidget';

/** Registered `BaseDashboardPart` ClassFactory key for the Core Home Pinned Shortcuts widget. */
export const HOME_PINNED_SHORTCUTS_WIDGET_CLASS = 'HomePinnedShortcutsWidget';

/** Registered `BaseDashboardPart` ClassFactory key for the Core Home Notifications Summary widget. */
export const HOME_NOTIFICATIONS_SUMMARY_WIDGET_CLASS = 'HomeNotificationsSummaryWidget';

/** Standard 12-column CSS grid track count for Core Home Card Grid layouts. */
export const HOME_CARD_GRID_COLUMNS = 12; // 12-column responsive Card Grid layout standard

/** Standard gutter in pixels between Core Home cards (matches `--mj-space-4`). */
export const HOME_CARD_GRID_GAP_PX = 16; // 16px card grid gutter matching design-system spacing

/** Default grid row height span for summary widgets in Core Home. */
const HOME_DEFAULT_SUMMARY_ROW_SPAN = 1; // Single-row height for compact top-to-bottom notifications banner

/** Default grid row height span for primary list/tile widgets in Core Home. */
const HOME_DEFAULT_PRIMARY_ROW_SPAN = 2; // Two-row height for Pinned Shortcuts and Quick Access grids

/** Half-width column span on a 12-column Core Home grid. */
const HOME_HALF_WIDTH_COL_SPAN = 6; // 6 of 12 columns = 50% width on desktop grids

/** Full-width column span on a 12-column Core Home grid. */
const HOME_FULL_WIDTH_COL_SPAN = 12; // 12 of 12 columns = 100% width row span

/** Minimum configurable column span offered in Core Home customize controls. */
export const HOME_MIN_CUSTOMIZE_COL_SPAN = 4; // 4 of 12 columns = one-third compact card width

/** Allowed column-span presets exposed by Core Home customize/resize controls. */
export const HOME_CUSTOMIZE_COL_SPAN_PRESETS: readonly number[] = [
    HOME_MIN_CUSTOMIZE_COL_SPAN,
    HOME_HALF_WIDTH_COL_SPAN,
    HOME_FULL_WIDTH_COL_SPAN,
];

/**
 * Subset of `UserInfoEngine` used by Core Home layered Card Grid persistence.
 */
export type HomeCardGridSettingsStore = Pick<
    UserInfoEngine,
    'Config' | 'GetSetting' | 'SetSetting' | 'SetSettingDebounced' | 'DeleteSetting' | 'FlushPendingSettings'
>;

/**
 * Options for resolving and Gate G11-validating a Core Home Card Grid layout.
 */
export interface ResolveHomeCardGridOptions {
    /** Current user's role UUIDs (`MJ: Roles.ID`) used to select the single winning base layer. */
    UserRoleIds?: readonly string[];
    /** Explicit flat per-placement user overrides; falls back to `UserInfoEngine` overlay when omitted. */
    UserOverrides?: CardGridUserOverrides | null;
    /** Optional custom widget descriptor resolver for Gate G11 validation. */
    ResolveWidget?: (widgetRef: CardGridWidgetRef) => CardGridWidgetDescriptor | null | undefined;
    /** Optional fallback Card Grid layout when the candidate config fails Gate G11 validation. */
    FallbackConfig?: CardGridLayoutConfig;
}

/**
 * Result of Gate G11 validation + layered resolution for Core Home.
 */
export interface ValidatedHomeCardGridResult {
    /** Deterministic resolved layout ready for rendering on `<mj-dashboard-viewer>`. */
    ResolvedLayout: ResolvedCardGridLayout;
    /** Gate G11 validation outcome against the candidate layout. */
    ValidationResult: CardGridValidationResult;
    /** True when Gate G11 rejected the candidate layout and fell back to `FallbackConfig`. */
    UsedFallback: boolean;
    /** Effective Card Grid layout configuration actually rendered. */
    EffectiveConfig: CardGridLayoutConfig;
}

/**
 * Options for mutating or resetting Core Home user overrides.
 */
export interface HomeOverlayPersistenceOptions {
    /** Current user's role UUIDs for validating unlocked base placements. */
    UserRoleIds?: readonly string[];
    /** Provider owning the `UserInfoEngine` and `CurrentUser` session. */
    Provider?: IMetadataProvider | null;
    /** Optional `UserInfoEngine` store override for deterministic unit testing. */
    Store?: HomeCardGridSettingsStore | null;
    /** Optional Core Home dashboard scope ID for per-placement cleanup (defaults to `CORE_HOME_DASHBOARD_SCOPE_ID`). */
    DashboardScopeId?: string;
}

/**
 * Result of applying a Core Home placement override mutation.
 */
export interface ApplyHomeOverlayResult {
    /** Updated flat overrides map. */
    Overrides: CardGridUserOverrides;
    /** True when the placement existed, was unlocked, and the override applied cleanly. */
    Applied: boolean;
    /** Explanatory message when `Applied === false`. */
    Reason?: string;
}

/**
 * Base placement summary row used by Core Home's Customize & Reorder bar so hidden
 * unlocked cards can be restored and locked role placements show their lock state.
 */
export interface HomeCustomizablePlacement {
    PlacementId: string;
    Title: string;
    Icon: string;
    ColSpan: number;
    RowSpan: number;
    Order: number;
    Locked: boolean;
    Hidden: boolean;
}

interface CompiledWidgetConstructorWithMeta {
    WidgetDiscoveryMetadata?: WidgetDiscoveryMetadata;
}

/**
 * Returns the compiled-Angular Core Home default Card Grid layout configuration.
 * Provides instant first paint with zero React runtime or BizApps dependencies.
 */
export function BuildDefaultHomeCardGridConfig(): CardGridLayoutConfig {
    return {
        columns: HOME_CARD_GRID_COLUMNS,
        gapPx: HOME_CARD_GRID_GAP_PX,
        surface: 'home',
        globalLayout: {
            columns: HOME_CARD_GRID_COLUMNS,
            gapPx: HOME_CARD_GRID_GAP_PX,
            placements: [
                {
                    placementId: 'home-pinned-shortcuts',
                    widgetRef: { compiledWidgetClassName: HOME_PINNED_SHORTCUTS_WIDGET_CLASS },
                    title: 'Pinned Shortcuts',
                    icon: 'fa-solid fa-thumbtack',
                    colSpan: HOME_HALF_WIDTH_COL_SPAN,
                    rowSpan: HOME_DEFAULT_PRIMARY_ROW_SPAN,
                    order: 1,
                    locked: false,
                    surface: 'home',
                },
                {
                    placementId: 'home-quick-access',
                    widgetRef: { compiledWidgetClassName: HOME_QUICK_ACCESS_WIDGET_CLASS },
                    title: 'Quick Access',
                    icon: 'fa-solid fa-grid-2',
                    colSpan: HOME_HALF_WIDTH_COL_SPAN,
                    rowSpan: HOME_DEFAULT_PRIMARY_ROW_SPAN,
                    order: 2,
                    locked: false,
                    surface: 'home',
                },
                {
                    placementId: 'home-notifications-summary',
                    widgetRef: { compiledWidgetClassName: HOME_NOTIFICATIONS_SUMMARY_WIDGET_CLASS },
                    title: 'Notifications & Activity',
                    icon: 'fa-solid fa-bell',
                    colSpan: HOME_FULL_WIDTH_COL_SPAN,
                    rowSpan: HOME_DEFAULT_SUMMARY_ROW_SPAN,
                    order: 3,
                    locked: false,
                    surface: 'home',
                },
            ],
        },
    };
}

/**
 * Wraps a {@link CardGridLayoutConfig} into a complete `DashboardConfig` with `layoutMode: 'card-grid'`
 * ready to pass to `<mj-dashboard-viewer>`.
 */
export function BuildDefaultHomeDashboardConfig(layoutConfig: CardGridLayoutConfig = BuildDefaultHomeCardGridConfig()): DashboardConfig {
    return {
        layout: null,
        layoutMode: 'card-grid',
        cardGrid: layoutConfig,
        settings: {
            theme: 'light',
            showHeaders: true,
            enablePopout: false,
            enableMaximize: false,
            enableDragDrop: true,
            enableResize: true,
        },
    };
}

/**
 * Builds an in-memory `MJDashboardEntity` carrying the Core Home Card Grid configuration so
 * `<mj-dashboard-viewer>` renders Core Home without persisting a synthetic database row.
 */
export function BuildVirtualHomeDashboardEntity(
    dashboardConfig: DashboardConfig,
    provider?: IMetadataProvider | null,
    scopeId: string = CORE_HOME_DASHBOARD_SCOPE_ID,
): MJDashboardEntity {
    const metadataEntity = provider?.EntityByName('MJ: Dashboards');
    const entityInfo = metadataEntity && Array.isArray(metadataEntity.Fields) && metadataEntity.Fields.length > 0
        ? metadataEntity
        : new EntityInfo({
            Name: 'MJ: Dashboards',
            Fields: [
                { Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true },
                { Name: 'Name', Type: 'nvarchar' },
                { Name: 'UIConfigDetails', Type: 'nvarchar' },
            ],
        });

    const entity = new MJDashboardEntity(entityInfo);
    entity.ID = scopeId;
    entity.Name = 'Home';
    entity.UIConfigDetails = JSON.stringify(dashboardConfig);
    return entity;
}

/**
 * Resolves a {@link CardGridWidgetRef} for Gate G11 validation by checking registered compiled
 * Angular widgets in `MJGlobal.Instance.ClassFactory` under `BaseDashboardPart` or optional
 * caller-supplied catalog descriptors.
 */
export function ResolveHomeWidgetDescriptor(
    widgetRef: CardGridWidgetRef,
    runtimeCatalog?: ReadonlyMap<string, CardGridWidgetDescriptor>,
): CardGridWidgetDescriptor | null {
    const compiledName = widgetRef.compiledWidgetClassName?.trim();
    if (compiledName) {
        const reg = MJGlobal.Instance.ClassFactory.GetRegistration(BaseDashboardPart, compiledName);
        if (!reg?.SubClass) {
            return { Exists: false };
        }
        const regMeta = (reg.Metadata as { widgetDiscovery?: WidgetDiscoveryMetadata } | undefined)?.widgetDiscovery;
        const ctorMeta = (reg.SubClass as CompiledWidgetConstructorWithMeta).WidgetDiscoveryMetadata;
        return {
            Exists: true,
            CompiledMetadata: regMeta ?? ctorMeta ?? null,
        };
    }

    const componentName = widgetRef.componentName?.trim();
    if (componentName && runtimeCatalog) {
        const key = widgetRef.componentNamespace?.trim()
            ? `${widgetRef.componentNamespace.trim()}/${componentName}`
            : componentName;
        return runtimeCatalog.get(key) ?? runtimeCatalog.get(componentName) ?? { Exists: false };
    }

    return { Exists: false };
}

/**
 * Validates `config` through Gate G11 (`ValidateCardGridLayout`) and resolves the layered Card Grid
 * layout via `ResolveLayeredCardGridLayout`.
 *
 * - Selects **one** winning base layout (highest-priority matching role layout, else global — never merging roles).
 * - Falls back cleanly to `FallbackConfig` (defaulting to compiled Angular Core Home defaults) if Gate G11 fails.
 * - Applies flat per-user overrides while keeping `locked: true` placements immutable.
 */
export function ResolveValidatedHomeCardGridLayout(
    config: CardGridLayoutConfig | null | undefined,
    options: ResolveHomeCardGridOptions = {},
): ValidatedHomeCardGridResult {
    const fallbackConfig = options.FallbackConfig ?? BuildDefaultHomeCardGridConfig();
    const candidateConfig = config ?? fallbackConfig;
    const resolveWidget = options.ResolveWidget ?? ((ref: CardGridWidgetRef) => ResolveHomeWidgetDescriptor(ref));

    const validation = ValidateCardGridLayout(candidateConfig, {
        ResolveWidget: resolveWidget,
    });

    const effectiveConfig = validation.Valid ? candidateConfig : fallbackConfig;
    const resolvedLayout = ResolveLayeredCardGridLayout(effectiveConfig, {
        userRoleIds: options.UserRoleIds,
        userOverrides: options.UserOverrides,
        surface: 'home',
    });

    return {
        ResolvedLayout: resolvedLayout,
        ValidationResult: validation,
        UsedFallback: !validation.Valid,
        EffectiveConfig: effectiveConfig,
    };
}

/**
 * Resolves the `UserInfoEngine` settings store scoped to `provider` (or test override store).
 */
export function ResolveHomeSettingsStore(
    provider?: IMetadataProvider | null,
    overrideStore?: HomeCardGridSettingsStore | null,
): HomeCardGridSettingsStore | null {
    if (overrideStore) return overrideStore;
    const singleton = UserInfoEngine?.Instance as UserInfoEngine | undefined;
    const singletonProvider = singleton && 'ProviderToUse' in singleton ? singleton.ProviderToUse : null;
    const isNonDefaultProvider = Boolean(provider && singletonProvider && provider !== singletonProvider);
    if (isNonDefaultProvider && provider && typeof UserInfoEngine?.GetProviderInstance === 'function') {
        const scoped = UserInfoEngine.GetProviderInstance<UserInfoEngine>(provider, UserInfoEngine) as UserInfoEngine | undefined;
        if (scoped && typeof scoped.GetSetting === 'function') {
            return scoped;
        }
    }
    return singleton && typeof singleton.GetSetting === 'function' ? singleton : null;
}

/**
 * Reads whether Core Home Card Grid mode is enabled via `UserInfoEngine` (`HomeApp.CardGridEnabled`).
 */
export function IsHomeCardGridSettingEnabled(
    provider?: IMetadataProvider | null,
    overrideStore?: HomeCardGridSettingsStore | null,
): boolean {
    const store = ResolveHomeSettingsStore(provider, overrideStore);
    return store?.GetSetting(HOME_CARD_GRID_ENABLED_SETTING) === 'true';
}

/**
 * Loads per-user Core Home Card Grid overrides from `UserInfoEngine` under
 * `HomeApp.CardGridUserOverlay` (never `localStorage` or `sessionStorage`).
 * Returns `{ placements: {} }` when unset or invalid JSON.
 */
export function LoadHomeCardGridUserOverlay(
    provider?: IMetadataProvider | null,
    overrideStore?: HomeCardGridSettingsStore | null,
): CardGridUserOverrides {
    const store = ResolveHomeSettingsStore(provider, overrideStore);
    const raw = store?.GetSetting(HOME_CARD_GRID_USER_OVERLAY_SETTING);
    if (!raw) {
        return { placements: {} };
    }
    return ParseHomeCardGridOverlayJson(raw);
}

/**
 * Parses and validates serialized `HomeApp.CardGridUserOverlay` JSON into a strongly typed
 * {@link CardGridUserOverrides} structure.
 */
export function ParseHomeCardGridOverlayJson(raw: string): CardGridUserOverrides {
    try {
        const parsed: JsonObject | string | number | boolean | null = JSON.parse(raw);
        if (!IsJsonObject(parsed) || !IsJsonObject(parsed['placements'])) {
            return { placements: {} };
        }
        const rawPlacements = parsed['placements'];
        const cleanPlacements: Record<string, CardGridUserPlacementOverride> = {};

        for (const [key, entry] of Object.entries(rawPlacements)) {
            if (!key.trim() || !IsJsonObject(entry)) continue;
            const placementId = typeof entry['placementId'] === 'string' && entry['placementId'].trim()
                ? entry['placementId'].trim()
                : key;
            const cleanEntry: CardGridUserPlacementOverride = { placementId };

            if (typeof entry['colSpan'] === 'number' && Number.isFinite(entry['colSpan'])) {
                cleanEntry.colSpan = entry['colSpan'];
            }
            if (typeof entry['rowSpan'] === 'number' && Number.isFinite(entry['rowSpan'])) {
                cleanEntry.rowSpan = entry['rowSpan'];
            }
            if (typeof entry['order'] === 'number' && Number.isFinite(entry['order'])) {
                cleanEntry.order = entry['order'];
            }
            if (typeof entry['hidden'] === 'boolean') {
                cleanEntry.hidden = entry['hidden'];
            }
            if (IsJsonObject(entry['config'])) {
                cleanEntry.config = { ...entry['config'] };
            }
            cleanPlacements[placementId] = cleanEntry;
        }

        return { placements: cleanPlacements };
    } catch {
        return { placements: {} };
    }
}

/**
 * Returns true when at least one per-placement user override exists in `overrides`.
 */
export function HasHomeCardGridOverrides(overrides: CardGridUserOverrides | null | undefined): boolean {
    if (!overrides?.placements) return false;
    return Object.keys(overrides.placements).length > 0;
}

/**
 * Persists per-user Core Home Card Grid overrides to `UserInfoEngine` under
 * `HomeApp.CardGridUserOverlay` via `SetSettingDebounced` (never `localStorage`/`sessionStorage`).
 */
export function SaveHomeCardGridUserOverlay(
    overrides: CardGridUserOverrides,
    provider?: IMetadataProvider | null,
    overrideStore?: HomeCardGridSettingsStore | null,
): boolean {
    const store = ResolveHomeSettingsStore(provider, overrideStore);
    if (!store) return false;

    const user: UserInfo | undefined = provider?.CurrentUser;
    store.SetSettingDebounced(
        HOME_CARD_GRID_USER_OVERLAY_SETTING,
        JSON.stringify(overrides),
        user,
    );
    return true;
}

/**
 * Applies a flat per-placement override against the winning base Core Home layout (refusing locked
 * or missing placements) and persists the updated overlay via `UserInfoEngine.SetSettingDebounced`.
 */
export function ApplyHomeCardGridOverride(
    config: CardGridLayoutConfig | null | undefined,
    currentOverrides: CardGridUserOverrides | null | undefined,
    patch: CardGridUserPlacementOverride,
    options: HomeOverlayPersistenceOptions = {},
): ApplyHomeOverlayResult {
    const result = ApplyCardGridPlacementOverride(
        config,
        currentOverrides,
        patch,
        options.UserRoleIds,
    );
    if (!result.Applied) {
        return {
            Overrides: result.Overrides,
            Applied: false,
            Reason: result.Reason,
        };
    }

    SaveHomeCardGridUserOverlay(result.Overrides, options.Provider, options.Store);
    return {
        Overrides: result.Overrides,
        Applied: true,
    };
}

/**
 * Reorders an unlocked placement up or down relative to the currently visible/ordered placements
 * and persists the updated `order` overrides via `UserInfoEngine.SetSettingDebounced`.
 */
export function ReorderHomeCardGridPlacement(
    config: CardGridLayoutConfig | null | undefined,
    currentOverrides: CardGridUserOverrides | null | undefined,
    placementId: string,
    direction: 'up' | 'down',
    options: HomeOverlayPersistenceOptions = {},
): ApplyHomeOverlayResult {
    const items = ListHomeCustomizablePlacements(config, currentOverrides, options.UserRoleIds)
        .filter(item => !item.Hidden);
    const currentIndex = items.findIndex(item => item.PlacementId === placementId);
    if (currentIndex < 0) {
        return {
            Overrides: { placements: { ...(currentOverrides?.placements ?? {}) } },
            Applied: false,
            Reason: `Placement "${placementId}" is not visible in the current layout.`,
        };
    }
    if (items[currentIndex].Locked) {
        return {
            Overrides: { placements: { ...(currentOverrides?.placements ?? {}) } },
            Applied: false,
            Reason: `Placement "${placementId}" is locked and cannot be reordered.`,
        };
    }

    const targetIndex = direction === 'up' ? currentIndex - 1 : currentIndex + 1;
    if (targetIndex < 0 || targetIndex >= items.length) {
        return {
            Overrides: { placements: { ...(currentOverrides?.placements ?? {}) } },
            Applied: false,
            Reason: `Placement "${placementId}" is already at the boundary.`,
        };
    }
    if (items[targetIndex].Locked) {
        return {
            Overrides: { placements: { ...(currentOverrides?.placements ?? {}) } },
            Applied: false,
            Reason: `Cannot swap across locked placement "${items[targetIndex].PlacementId}".`,
        };
    }

    const reordered = [...items];
    const [moved] = reordered.splice(currentIndex, 1);
    reordered.splice(targetIndex, 0, moved);

    let updatedOverrides: CardGridUserOverrides = {
        placements: { ...(currentOverrides?.placements ?? {}) },
    };

    reordered.forEach((item, index) => {
        if (item.Locked) return;
        const nextOrder = index + 1;
        const res = ApplyCardGridPlacementOverride(
            config,
            updatedOverrides,
            { placementId: item.PlacementId, order: nextOrder },
            options.UserRoleIds,
        );
        if (res.Applied) {
            updatedOverrides = res.Overrides;
        }
    });

    SaveHomeCardGridUserOverlay(updatedOverrides, options.Provider, options.Store);
    return {
        Overrides: updatedOverrides,
        Applied: true,
    };
}

/**
 * Resizes an unlocked placement's `colSpan` (and optional `rowSpan`) and persists the updated
 * overlay via `UserInfoEngine.SetSettingDebounced`.
 */
export function ResizeHomeCardGridPlacement(
    config: CardGridLayoutConfig | null | undefined,
    currentOverrides: CardGridUserOverrides | null | undefined,
    placementId: string,
    colSpan: number,
    rowSpan?: number,
    options: HomeOverlayPersistenceOptions = {},
): ApplyHomeOverlayResult {
    const patch: CardGridUserPlacementOverride = {
        placementId,
        colSpan,
        ...(rowSpan !== undefined ? { rowSpan } : {}),
    };
    return ApplyHomeCardGridOverride(config, currentOverrides, patch, options);
}

/**
 * Hides or restores an unlocked placement and persists the updated overlay via
 * `UserInfoEngine.SetSettingDebounced`.
 */
export function ToggleHomeCardGridPlacementHidden(
    config: CardGridLayoutConfig | null | undefined,
    currentOverrides: CardGridUserOverrides | null | undefined,
    placementId: string,
    hidden: boolean,
    options: HomeOverlayPersistenceOptions = {},
): ApplyHomeOverlayResult {
    return ApplyHomeCardGridOverride(
        config,
        currentOverrides,
        { placementId, hidden },
        options,
    );
}

/**
 * Lists all placements from the single winning base layer (`roleLayouts` highest-priority match or
 * `globalLayout`) merged with current visibility/order/span overrides so Customize mode can reorder,
 * resize, hide, and restore cards cleanly.
 */
export function ListHomeCustomizablePlacements(
    config: CardGridLayoutConfig | null | undefined,
    overrides: CardGridUserOverrides | null | undefined,
    userRoleIds?: readonly string[],
): HomeCustomizablePlacement[] {
    const base = ResolveLayeredCardGridLayout(config, {
        userRoleIds,
        userOverrides: { placements: {} },
        surface: 'home',
    });

    const items: HomeCustomizablePlacement[] = base.Placements.map((p) => {
        const ov = overrides?.placements?.[p.placementId];
        const hidden = !p.locked && ov?.hidden === true;
        return {
            PlacementId: p.placementId,
            Title: p.title || p.widgetRef.compiledWidgetClassName || p.widgetRef.componentName || p.placementId,
            Icon: p.icon || 'fa-solid fa-cubes',
            ColSpan: !p.locked && ov?.colSpan !== undefined ? ov.colSpan : p.colSpan,
            RowSpan: !p.locked && ov?.rowSpan !== undefined ? ov.rowSpan : p.rowSpan,
            Order: !p.locked && ov?.order !== undefined ? ov.order : p.order,
            Locked: p.locked,
            Hidden: hidden,
        };
    });

    return items.sort((a, b) => a.Order - b.Order || a.PlacementId.localeCompare(b.PlacementId));
}

/**
 * Restores Core Home's winning base Card Grid layout, deletes `HomeApp.CardGridUserOverlay`,
 * and cleans up all unlocked per-placement widget settings in `UserInfoEngine`.
 */
export async function ResetHomeCardGridToDefault(
    config: CardGridLayoutConfig | null | undefined,
    options: HomeOverlayPersistenceOptions = {},
): Promise<ResetCardGridResult> {
    const effectiveConfig = config ?? BuildDefaultHomeCardGridConfig();
    const resetResult = ResetCardGridToDefault(effectiveConfig, {
        userRoleIds: options.UserRoleIds,
        surface: 'home',
    });

    const store = ResolveHomeSettingsStore(options.Provider, options.Store);
    const scopeId = options.DashboardScopeId ?? CORE_HOME_DASHBOARD_SCOPE_ID;

    if (store) {
        const user = options.Provider?.CurrentUser;
        if (user) {
            await store.Config(false, user, options.Provider ?? undefined);
        }
        await store.FlushPendingSettings();
        await store.DeleteSetting(HOME_CARD_GRID_USER_OVERLAY_SETTING);
        const widgetStore = store as WidgetUserSettingsStore;
        await ClearCardGridUserOverrides(
            scopeId,
            resetResult.ClearedPlacementIds,
            options.Provider ?? null,
            widgetStore,
        );
    }

    return resetResult;
}

/**
 * Strips common Markdown syntax (`#` headings, bold/italic markers, inline code, links, list prefixes)
 * so card summaries and notification excerpts render clean plain text with zero raw Markdown leaks.
 */
export function StripMarkdownPreview(raw: string | null | undefined): string {
    if (!raw) return '';
    return raw
        .replace(/```[\s\S]*?```/g, ' ')
        .replace(/`([^`]*)`/g, '$1')
        .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
        .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
        .replace(/^\s{0,3}#{1,6}\s+/gm, '')
        .replace(/^\s*>\s?/gm, '')
        .replace(/^\s*[-*+]\s+/gm, '')
        .replace(/(\*\*|__)(.*?)\1/g, '$2')
        .replace(/(\*|_)(.*?)\1/g, '$2')
        .replace(/\s+/g, ' ')
        .trim();
}

/**
 * Helper validating that a placement list contains only valid column spans within `[1..columns]`.
 */
export function ClampHomePlacementColSpan(colSpan: number, totalColumns: number = HOME_CARD_GRID_COLUMNS): number {
    const safeTotal = Math.max(1, Math.floor(totalColumns));
    const safeSpan = Number.isFinite(colSpan) ? Math.floor(colSpan) : HOME_MIN_CUSTOMIZE_COL_SPAN;
    return Math.min(Math.max(1, safeSpan), safeTotal);
}

/**
 * Extracts raw placement entries from a resolved base layout for diagnostics or tests.
 */
export function ExtractBasePlacementIds(config: CardGridLayoutConfig | null | undefined, userRoleIds?: readonly string[]): string[] {
    const resolved = ResolveLayeredCardGridLayout(config, {
        userRoleIds,
        userOverrides: { placements: {} },
        surface: 'home',
    });
    return resolved.Placements.map((p: { placementId: string }) => p.placementId);
}
