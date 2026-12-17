import { EntityInfo, IMetadataProvider, UserInfo } from '@memberjunction/core';
import { MJDashboardEntity, UserInfoEngine } from '@memberjunction/core-entities';
import { MJGlobal } from '@memberjunction/global';
import { IsJsonObject, IsWidgetSurface, JsonObject, JsonValue } from '@memberjunction/interactive-component-types';
import {
    AddCardGridUserPart,
    AddCardGridUserPartOptions,
    AddCardGridUserWidget,
    AddCardGridUserWidgetOptions,
    ApplyCardGridPlacementOverride,
    ApplyCardGridReorderOrder,
    BaseDashboardPart,
    CardGridLayoutConfig,
    CardGridLayoutWidth,
    CardGridPlacement,
    CardGridPlacementConfig,
    CardGridUserOverrides,
    CardGridUserPlacementOverride,
    CardGridValidationResult,
    CardGridWidgetDescriptor,
    CardGridWidgetRef,
    CleanupPlacementsUserState,
    CleanupPlacementUserState,
    DashboardConfig,
    DashboardProperty,
    DashboardWire,
    IsBuiltInDataViewPartType,
    IsCardGridLayoutWidth,
    RemoveCardGridUserWidget,
    ResetCardGridResult,
    ResetCardGridToDefault,
    ResolvedCardGridLayout,
    ResolveLayeredCardGridLayout,
    SetCardGridUserLayoutWidth,
    UpdateCardGridUserPlacementConfig,
    UpdateCardGridUserPlacementConfigInput,
    ValidateCardGridLayout,
    WidgetDiscoveryMetadata,
    WidgetUserSettingsStore,
} from '@memberjunction/ng-dashboard-viewer';
import { ComputeOverrideBreakdown } from '../DashboardEditor/dashboard-layer-state';
import {
    AppendLayoutVersion,
    BuildDefaultSnapshotName,
    FormatVersionChangeSummary,
    LoadDashboardCardGridUserState,
    ReadCachedDashboardCardGridUserState,
    ResolveHomeDashboardId,
    SaveDashboardCardGridUserState,
} from '../DashboardEditor/dashboard-user-state-storage';
import type { DashboardCardGridUserState, DashboardLayoutVersion } from '../DashboardEditor/dashboard-user-state-storage';
import {
    MatchesPartGalleryFilters,
    PART_GALLERY_APP_ALL,
    ResolvePartGalleryAppIcon,
    ResolvePartGalleryAppKey,
    ResolvePartGalleryAppLabel,
} from '../shared/part-gallery-helpers';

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

/** Standard gutter in pixels between Core Home sections (matches classic Quiet Home vertical rhythm). */
export const HOME_CARD_GRID_GAP_PX = 32; // 32px airy section rhythm matching classic Quiet Home (--mj-space-8)

/** Default grid row height span for summary widgets in Core Home. */
const HOME_DEFAULT_SUMMARY_ROW_SPAN = 1; // Single-row height for compact top-to-bottom notifications banner

/** Default grid row height span for primary list/tile widgets in Core Home. */
const HOME_DEFAULT_PRIMARY_ROW_SPAN = 1; // Natural content-driven height for classic Quiet Home sections

/** Half-width column span on a 12-column Core Home grid. */
const HOME_HALF_WIDTH_COL_SPAN = 6; // 6 of 12 columns = 50% width on desktop grids

/** Two-thirds column span on a 12-column Core Home grid. */
const HOME_TWO_THIRDS_COL_SPAN = 8; // 8 of 12 columns = 66% width on desktop grids

/** Full-width column span on a 12-column Core Home grid. */
const HOME_FULL_WIDTH_COL_SPAN = 12; // 12 of 12 columns = 100% width row span

/** Minimum configurable column span offered in Core Home customize controls. */
export const HOME_MIN_CUSTOMIZE_COL_SPAN = 3; // 3 of 12 columns = quarter-width card unlocking 3+9, 4+8, 5+7, 6+6, 4+4+4, 3+3+3+3

/** Allowed fluid column-span presets exposed by Core Home customize/resize controls (every integer 3..12). */
export const HOME_CUSTOMIZE_COL_SPAN_PRESETS: readonly number[] = [
    HOME_MIN_CUSTOMIZE_COL_SPAN,
    4,
    5,
    HOME_HALF_WIDTH_COL_SPAN,
    7,
    HOME_TWO_THIRDS_COL_SPAN,
    9,
    10,
    11,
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
 * Options for mutating or resetting Core Home user overrides in `MJ: Dashboard User States`.
 */
export interface HomeOverlayPersistenceOptions {
    /** Current user's role UUIDs for validating unlocked base placements. */
    UserRoleIds?: readonly string[];
    /** Provider owning `CurrentUser` and entity creation for `MJ: Dashboard User States`. */
    Provider?: IMetadataProvider | null;
    /** Optional `UserInfoEngine` store override for per-placement widget internal settings cleanup. */
    Store?: HomeCardGridSettingsStore | null;
    /** Optional Home `MJ: Dashboards.ID` override (defaults to {@link ResolveHomeDashboardId}). */
    DashboardId?: string;
    /** Optional Core Home dashboard scope ID for per-placement widget settings cleanup (defaults to `CORE_HOME_DASHBOARD_SCOPE_ID`). */
    DashboardScopeId?: string;
    /** Optional current user overrides so reset cleans up per-placement state for user-added widgets too. */
    ExistingOverrides?: CardGridUserOverrides | null;
    /** Saved layout snapshots to preserve alongside overlay mutations. */
    Versions?: readonly DashboardLayoutVersion[];
    /** Active snapshot ID (cleared when layout is manually edited). */
    ActiveVersionId?: string | null;
    /** When true on reset, saves a snapshot of `ExistingOverrides` before clearing overrides. */
    SaveSnapshot?: boolean;
    /** Optional custom name for the pre-reset snapshot. */
    SnapshotName?: string;
}

/** Result of {@link ResetHomeCardGridToDefault}, including updated saved versions. */
export interface ResetHomeCardGridResult extends ResetCardGridResult {
    Versions: DashboardLayoutVersion[];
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
 * Result of adding a pluggable widget to Core Home's user overlay.
 */
export interface AddHomeWidgetResult extends ApplyHomeOverlayResult {
    /** Newly created placement descriptor when `Applied === true`. */
    Placement: CardGridPlacement | null;
}

/**
 * Result of removing a user-added widget from Core Home's user overlay.
 */
export interface RemoveHomeWidgetResult {
    /** Updated overrides after removing the user-added placement. */
    Overrides: CardGridUserOverrides;
    /** True when a matching user-added placement was found and removed. */
    Removed: boolean;
}

/**
 * Filter tab selection for Core Home's Widget Catalog Picker.
 */
export type HomeWidgetCatalogFilterKind = 'all' | 'compiled-angular' | 'runtime-spec';

/**
 * Catalog entry pairing discovered {@link WidgetDiscoveryMetadata} with live Home overlay status
 * and owning application display metadata for the App-Categorized Part Gallery.
 */
export interface HomeWidgetCatalogItem {
    Metadata: WidgetDiscoveryMetadata;
    KindLabel: 'Angular' | 'JSX' | 'TSX';
    AppKey: string;
    AppLabel: string;
    AppIcon: string;
    AppColor: string | null;
    Category: string | null;
    CleanDescription: string;
    IsAdded: boolean;
    AddedPlacementIds: string[];
}

/**
 * Base placement summary row used by Core Home's Customize & Reorder bar so hidden
 * unlocked cards can be restored, user-added widgets can be removed, and locked role placements
 * show their lock state.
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
    IsUserAdded: boolean;
    WidgetKind?: WidgetDiscoveryMetadata['Kind'];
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
        frameless: true,
        globalLayout: {
            columns: HOME_CARD_GRID_COLUMNS,
            gapPx: HOME_CARD_GRID_GAP_PX,
            placements: [
                {
                    placementId: 'home-pinned-shortcuts',
                    widgetRef: { compiledWidgetClassName: HOME_PINNED_SHORTCUTS_WIDGET_CLASS },
                    title: 'Pinned',
                    icon: 'fa-solid fa-thumbtack',
                    colSpan: HOME_FULL_WIDTH_COL_SPAN,
                    rowSpan: HOME_DEFAULT_PRIMARY_ROW_SPAN,
                    order: 1,
                    locked: false,
                    frameless: true,
                    selfHeaded: true,
                    surface: 'home',
                },
                {
                    placementId: 'home-quick-access',
                    widgetRef: { compiledWidgetClassName: HOME_QUICK_ACCESS_WIDGET_CLASS },
                    title: 'My applications',
                    icon: 'fa-solid fa-grid-2',
                    colSpan: HOME_FULL_WIDTH_COL_SPAN,
                    rowSpan: HOME_DEFAULT_PRIMARY_ROW_SPAN,
                    order: 2,
                    locked: false,
                    frameless: true,
                    selfHeaded: true,
                    surface: 'home',
                    config: {
                        props: {
                            maxApps: 24,
                            showRecents: false,
                        },
                    },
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
                    frameless: true,
                    selfHeaded: true,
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
export function BuildDefaultHomeDashboardConfig(
    layoutConfig: CardGridLayoutConfig = BuildDefaultHomeCardGridConfig(),
    properties?: DashboardProperty[],
    wires?: DashboardWire[],
): DashboardConfig {
    return {
        layout: null,
        layoutMode: 'card-grid',
        cardGrid: layoutConfig,
        ...(properties && properties.length > 0 ? { Properties: properties } : {}),
        ...(wires && wires.length > 0 ? { Wires: wires } : {}),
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
            // Allow compiled widgets declared in a caller-supplied DB catalog (e.g., unloaded lazy-app chunks).
            const catalogMatch = runtimeCatalog?.get(compiledName);
            return catalogMatch ?? { Exists: false };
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
 * Enabled by default so users get the configurable Card Grid Home (adaptive Pinned widget, Part Gallery,
 * 2D Bento drag-and-drop, and saved layout versions) out of the box unless they explicitly opt out by
 * setting `HomeApp.CardGridEnabled` to `'false'`.
 */
export function IsHomeCardGridSettingEnabled(
    provider?: IMetadataProvider | null,
    overrideStore?: HomeCardGridSettingsStore | null,
): boolean {
    const store = ResolveHomeSettingsStore(provider, overrideStore);
    return store?.GetSetting(HOME_CARD_GRID_ENABLED_SETTING) !== 'false';
}

/**
 * Synchronously reads Core Home's personal Card Grid overrides and saved versions from
 * `DashboardEngine.Instance.DashboardUserStates` (`MJ: Dashboard User States`).
 */
export function ReadCachedHomeCardGridUserState(
    provider?: IMetadataProvider | null,
    dashboardId?: string,
): DashboardCardGridUserState {
    return ReadCachedDashboardCardGridUserState(dashboardId ?? ResolveHomeDashboardId(), provider);
}

/**
 * Ensures `DashboardEngine` is configured and loads Core Home's personal Card Grid overrides
 * and saved versions from `MJ: Dashboard User States`.
 */
export function LoadHomeCardGridUserState(
    provider?: IMetadataProvider | null,
    dashboardId?: string,
): Promise<DashboardCardGridUserState> {
    return LoadDashboardCardGridUserState(dashboardId ?? ResolveHomeDashboardId(), provider);
}

/**
 * Synchronously loads per-user Core Home Card Grid overrides from `MJ: Dashboard User States`
 * (`DashboardEngine.Instance.DashboardUserStates`).
 * Returns `{ placements: {} }` when unset or invalid JSON.
 */
export function LoadHomeCardGridUserOverlay(
    provider?: IMetadataProvider | null,
    dashboardId?: string,
): CardGridUserOverrides {
    return ReadCachedHomeCardGridUserState(provider, dashboardId).overlay;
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

            if (typeof entry['title'] === 'string' && entry['title'].trim()) {
                cleanEntry.title = entry['title'].trim();
            }
            if (typeof entry['icon'] === 'string' && entry['icon'].trim()) {
                cleanEntry.icon = entry['icon'].trim();
            }
            if (typeof entry['colSpan'] === 'number' && Number.isFinite(entry['colSpan'])) {
                cleanEntry.colSpan = entry['colSpan'];
            }
            if (typeof entry['rowSpan'] === 'number' && Number.isFinite(entry['rowSpan'])) {
                cleanEntry.rowSpan = entry['rowSpan'];
            }
            if (entry['heightPx'] === null) {
                cleanEntry.heightPx = null;
            } else if (typeof entry['heightPx'] === 'number' && Number.isFinite(entry['heightPx'])) {
                cleanEntry.heightPx = entry['heightPx'];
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

        const cleanAdded = parseAddedPlacementsArray(parsed['addedPlacements']);
        return cleanAdded.length > 0
            ? { placements: cleanPlacements, addedPlacements: cleanAdded }
            : { placements: cleanPlacements };
    } catch {
        return { placements: {} };
    }
}

function parseAddedPlacementsArray(rawAdded: JsonValue | undefined): CardGridPlacement[] {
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
            : HOME_MIN_CUSTOMIZE_COL_SPAN;
        const rowSpan = typeof entry['rowSpan'] === 'number' && Number.isFinite(entry['rowSpan'])
            ? entry['rowSpan']
            : HOME_DEFAULT_PRIMARY_ROW_SPAN;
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

/**
 * Returns true when at least one per-placement user override or user-added widget exists in `overrides`.
 */
export function HasHomeCardGridOverrides(overrides: CardGridUserOverrides | null | undefined): boolean {
    if (!overrides) return false;
    const hasPlacementOverrides = Boolean(overrides.placements && Object.keys(overrides.placements).length > 0);
    const hasAddedPlacements = Boolean(overrides.addedPlacements && overrides.addedPlacements.length > 0);
    const hasLayoutWidth = IsCardGridLayoutWidth(overrides.layoutWidth);
    return hasPlacementOverrides || hasAddedPlacements || hasLayoutWidth;
}

/**
 * Persists per-user Core Home Card Grid overrides (and saved layout versions) to
 * `MJ: Dashboard User States` (`MJDashboardUserStateEntity`), preserving any other keys in `UserState`.
 */
export function SaveHomeCardGridUserOverlay(
    overrides: CardGridUserOverrides,
    provider?: IMetadataProvider | null,
    options: Pick<HomeOverlayPersistenceOptions, 'DashboardId' | 'Versions' | 'ActiveVersionId'> & {
        Properties?: DashboardProperty[];
        Wires?: DashboardWire[];
    } = {},
): Promise<boolean> {
    const dashboardId = options.DashboardId ?? ResolveHomeDashboardId();
    const existing = options.Versions !== undefined && options.Properties !== undefined && options.Wires !== undefined
        ? null
        : ReadCachedHomeCardGridUserState(provider, dashboardId);

    const properties = options.Properties !== undefined ? options.Properties : existing?.properties;
    const wires = options.Wires !== undefined ? options.Wires : existing?.wires;

    const payload: DashboardCardGridUserState = {
        overlay: overrides,
        versions: options.Versions ? [...options.Versions] : (existing?.versions ?? []),
        activeVersionId: options.ActiveVersionId !== undefined ? options.ActiveVersionId : null,
        updatedAt: new Date().toISOString(),
        ...(properties && properties.length > 0 ? { properties } : {}),
        ...(wires && wires.length > 0 ? { wires } : {}),
    };
    return SaveDashboardCardGridUserState(dashboardId, payload, provider);
}

/**
 * Applies a flat per-placement override against the winning base Core Home layout (refusing locked
 * or missing placements) and persists the updated overlay to `MJ: Dashboard User States`.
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

    void SaveHomeCardGridUserOverlay(result.Overrides, options.Provider, {
        DashboardId: options.DashboardId,
        Versions: options.Versions,
        ActiveVersionId: null,
    });
    return {
        Overrides: result.Overrides,
        Applied: true,
    };
}

function cloneOverlayWithAdded(currentOverrides: CardGridUserOverrides | null | undefined): CardGridUserOverrides {
    return {
        placements: { ...(currentOverrides?.placements ?? {}) },
        ...(currentOverrides?.addedPlacements && currentOverrides.addedPlacements.length > 0
            ? { addedPlacements: [...currentOverrides.addedPlacements] }
            : {}),
        ...(IsCardGridLayoutWidth(currentOverrides?.layoutWidth)
            ? { layoutWidth: currentOverrides.layoutWidth }
            : {}),
    };
}

/**
 * Updates Core Home's personal horizontal container width (`'standard' | 'full'`) and persists
 * the updated overlay to `MJ: Dashboard User States`.
 */
export function SetHomeCardGridLayoutWidth(
    config: CardGridLayoutConfig | null | undefined,
    currentOverrides: CardGridUserOverrides | null | undefined,
    layoutWidth: CardGridLayoutWidth,
    options: HomeOverlayPersistenceOptions = {},
): ApplyHomeOverlayResult {
    const updated = SetCardGridUserLayoutWidth(
        config,
        currentOverrides,
        layoutWidth,
        options.UserRoleIds,
    );
    void SaveHomeCardGridUserOverlay(updated, options.Provider, {
        DashboardId: options.DashboardId,
        Versions: options.Versions,
        ActiveVersionId: null,
    });
    return {
        Overrides: updated,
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
            Overrides: cloneOverlayWithAdded(currentOverrides),
            Applied: false,
            Reason: `Placement "${placementId}" is not visible in the current layout.`,
        };
    }
    if (items[currentIndex].Locked) {
        return {
            Overrides: cloneOverlayWithAdded(currentOverrides),
            Applied: false,
            Reason: `Placement "${placementId}" is locked and cannot be reordered.`,
        };
    }

    const targetIndex = direction === 'up' ? currentIndex - 1 : currentIndex + 1;
    if (targetIndex < 0 || targetIndex >= items.length) {
        return {
            Overrides: cloneOverlayWithAdded(currentOverrides),
            Applied: false,
            Reason: `Placement "${placementId}" is already at the boundary.`,
        };
    }
    if (items[targetIndex].Locked) {
        return {
            Overrides: cloneOverlayWithAdded(currentOverrides),
            Applied: false,
            Reason: `Cannot swap across locked placement "${items[targetIndex].PlacementId}".`,
        };
    }

    const reordered = [...items];
    const [moved] = reordered.splice(currentIndex, 1);
    reordered.splice(targetIndex, 0, moved);

    let updatedOverrides: CardGridUserOverrides = cloneOverlayWithAdded(currentOverrides);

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

    void SaveHomeCardGridUserOverlay(updatedOverrides, options.Provider, {
        DashboardId: options.DashboardId,
        Versions: options.Versions,
        ActiveVersionId: null,
    });
    return {
        Overrides: updatedOverrides,
        Applied: true,
    };
}

/**
 * Applies a direct-manipulation drag-and-drop placement order across visible unlocked cards
 * and persists the updated `order` overrides to `MJ: Dashboard User States`.
 */
export function ApplyHomeCardGridReorderOrder(
    config: CardGridLayoutConfig | null | undefined,
    currentOverrides: CardGridUserOverrides | null | undefined,
    orderedPlacementIds: readonly string[],
    options: HomeOverlayPersistenceOptions & {
        StartNewRowOverrides?: Readonly<Record<string, boolean>>;
        ColSpanOverrides?: Readonly<Record<string, number>>;
    } = {},
): ApplyHomeOverlayResult {
    const res = ApplyCardGridReorderOrder(
        config,
        currentOverrides,
        orderedPlacementIds,
        options.UserRoleIds,
        options.StartNewRowOverrides,
        options.ColSpanOverrides,
    );
    if (!res.Applied) {
        return {
            Overrides: res.Overrides,
            Applied: false,
            Reason: 'No unlocked placements were reordered.',
        };
    }

    void SaveHomeCardGridUserOverlay(res.Overrides, options.Provider, {
        DashboardId: options.DashboardId,
        Versions: options.Versions,
        ActiveVersionId: null,
    });
    return {
        Overrides: res.Overrides,
        Applied: true,
    };
}

/**
 * Resizes an unlocked placement's `colSpan`, optional `rowSpan`, and optional `heightPx` (`null` resets to Auto)
 * and persists the updated overlay to `MJ: Dashboard User States`.
 */
export function ResizeHomeCardGridPlacement(
    config: CardGridLayoutConfig | null | undefined,
    currentOverrides: CardGridUserOverrides | null | undefined,
    placementId: string,
    colSpan: number,
    rowSpan?: number,
    options: HomeOverlayPersistenceOptions & { HeightPx?: number | null } = {},
): ApplyHomeOverlayResult {
    const patch: CardGridUserPlacementOverride = {
        placementId,
        colSpan,
        ...(rowSpan !== undefined ? { rowSpan } : {}),
        ...(options.HeightPx !== undefined ? { heightPx: options.HeightPx } : {}),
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
 * Appends a discovered pluggable widget to Core Home's user overlay (`addedPlacements`)
 * and persists via `UserInfoEngine.SetSettingDebounced`.
 */
export function AddHomeCardGridWidget(
    config: CardGridLayoutConfig | null | undefined,
    currentOverrides: CardGridUserOverrides | null | undefined,
    widgetMetadata: WidgetDiscoveryMetadata,
    options: HomeOverlayPersistenceOptions & AddCardGridUserWidgetOptions = {},
): AddHomeWidgetResult {
    const result = AddCardGridUserWidget(config, currentOverrides, widgetMetadata, {
        ...options,
        UserRoleIds: options.UserRoleIds,
        Surface: options.Surface ?? 'home',
    });
    if (!result.Applied) {
        return {
            Overrides: result.Overrides,
            Placement: null,
            Applied: false,
            Reason: result.Reason,
        };
    }

    void SaveHomeCardGridUserOverlay(result.Overrides, options.Provider, {
        DashboardId: options.DashboardId,
        Versions: options.Versions,
        ActiveVersionId: null,
    });
    return {
        Overrides: result.Overrides,
        Placement: result.Placement,
        Applied: true,
    };
}

/**
 * Appends any configured dashboard part (`View`, `Query`, `Artifact`, `WebURL`, or `Component`)
 * to Core Home's user overlay (`addedPlacements`) and persists to `MJ: Dashboard User States`.
 */
export function AddHomeCardGridPart(
    config: CardGridLayoutConfig | null | undefined,
    currentOverrides: CardGridUserOverrides | null | undefined,
    partOptions: AddCardGridUserPartOptions,
    persistenceOptions: HomeOverlayPersistenceOptions = {},
): AddHomeWidgetResult {
    const result = AddCardGridUserPart(config, currentOverrides, {
        ...partOptions,
        UserRoleIds: persistenceOptions.UserRoleIds ?? partOptions.UserRoleIds,
        Surface: partOptions.Surface ?? 'home',
    });
    if (!result.Applied) {
        return {
            Overrides: result.Overrides,
            Placement: null,
            Applied: false,
            Reason: result.Reason,
        };
    }

    void SaveHomeCardGridUserOverlay(result.Overrides, persistenceOptions.Provider, {
        DashboardId: persistenceOptions.DashboardId,
        Versions: persistenceOptions.Versions,
        ActiveVersionId: null,
    });
    return {
        Overrides: result.Overrides,
        Placement: result.Placement,
        Applied: true,
    };
}

/**
 * Updates an unlocked Core Home placement's configuration (and optional title/icon) on the user's
 * personal layer and persists to `MJ: Dashboard User States`.
 */
export function UpdateHomeCardGridPlacementConfig(
    config: CardGridLayoutConfig | null | undefined,
    currentOverrides: CardGridUserOverrides | null | undefined,
    placementId: string,
    update: UpdateCardGridUserPlacementConfigInput,
    options: HomeOverlayPersistenceOptions = {},
): ApplyHomeOverlayResult {
    const result = UpdateCardGridUserPlacementConfig(
        config,
        currentOverrides,
        placementId,
        update,
        options.UserRoleIds,
    );
    if (!result.Applied) {
        return {
            Overrides: result.Overrides,
            Applied: false,
            Reason: result.Reason,
        };
    }

    void SaveHomeCardGridUserOverlay(result.Overrides, options.Provider, {
        DashboardId: options.DashboardId,
        Versions: options.Versions,
        ActiveVersionId: null,
    });
    return {
        Overrides: result.Overrides,
        Applied: true,
    };
}

/**
 * Removes a user-added widget from Core Home's user overlay, persists to `MJ: Dashboard User States`,
 * and cleans up per-placement widget settings.
 */
export async function RemoveHomeCardGridUserWidget(
    currentOverrides: CardGridUserOverrides | null | undefined,
    placementId: string,
    options: HomeOverlayPersistenceOptions = {},
): Promise<RemoveHomeWidgetResult> {
    const result = RemoveCardGridUserWidget(currentOverrides, placementId);
    if (!result.Removed) {
        return result;
    }

    await SaveHomeCardGridUserOverlay(result.Overrides, options.Provider, {
        DashboardId: options.DashboardId,
        Versions: options.Versions,
        ActiveVersionId: null,
    });
    const scopeId = options.DashboardScopeId ?? CORE_HOME_DASHBOARD_SCOPE_ID;
    await CleanupPlacementUserState(
        placementId,
        scopeId,
        options.Provider ?? null,
        (options.Store as WidgetUserSettingsStore | undefined) ?? null,
    );
    return result;
}

/**
 * Lists all placements from the single winning base layer (`roleLayouts` highest-priority match or
 * `globalLayout`) plus user-added widgets, merged with current visibility/order/span overrides so
 * Customize mode can reorder, resize, hide, restore, and remove cards cleanly.
 */
export function ListHomeCustomizablePlacements(
    config: CardGridLayoutConfig | null | undefined,
    overrides: CardGridUserOverrides | null | undefined,
    userRoleIds?: readonly string[],
): HomeCustomizablePlacement[] {
    const baseLayer = ResolveLayeredCardGridLayout(config, {
        userRoleIds,
        userOverrides: { placements: {} },
        surface: 'home',
    });
    const baseLayerIds = new Set(baseLayer.Placements.map(p => p.placementId));
    const withAdded = ResolveLayeredCardGridLayout(config, {
        userRoleIds,
        userOverrides: {
            placements: {},
            ...(overrides?.addedPlacements ? { addedPlacements: overrides.addedPlacements } : {}),
        },
        surface: 'home',
    });

    const items: HomeCustomizablePlacement[] = withAdded.Placements.map((p) => {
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
            IsUserAdded: !baseLayerIds.has(p.placementId),
            WidgetKind: p.widgetRef.compiledWidgetClassName ? 'compiled-angular' : 'runtime-spec',
        };
    });

    return items.sort((a, b) => a.Order - b.Order || a.PlacementId.localeCompare(b.PlacementId));
}

/**
 * Restores Core Home's winning base Card Grid layout, persists empty overrides to
 * `MJ: Dashboard User States` (optionally saving a snapshot first), and cleans up
 * per-placement widget internal settings.
 */
export async function ResetHomeCardGridToDefault(
    config: CardGridLayoutConfig | null | undefined,
    options: HomeOverlayPersistenceOptions = {},
): Promise<ResetHomeCardGridResult> {
    const effectiveConfig = config ?? BuildDefaultHomeCardGridConfig();
    const resetResult = ResetCardGridToDefault(effectiveConfig, {
        userRoleIds: options.UserRoleIds,
        surface: 'home',
        existingOverrides: options.ExistingOverrides,
    });

    const dashboardId = options.DashboardId ?? ResolveHomeDashboardId();
    const existingState = options.Versions !== undefined
        ? null
        : ReadCachedHomeCardGridUserState(options.Provider, dashboardId);
    let nextVersions: DashboardLayoutVersion[] = options.Versions
        ? [...options.Versions]
        : (existingState?.versions ?? []);

    if (options.SaveSnapshot && HasHomeCardGridOverrides(options.ExistingOverrides)) {
        const breakdown = ComputeOverrideBreakdown(
            effectiveConfig,
            options.ExistingOverrides,
            options.UserRoleIds,
            'home',
        );
        const customName = options.SnapshotName?.trim() ?? '';
        nextVersions = AppendLayoutVersion(nextVersions, {
            name: customName || BuildDefaultSnapshotName(true),
            autoSaved: !customName,
            summary: FormatVersionChangeSummary(breakdown),
            overlay: options.ExistingOverrides!,
        });
    }

    await SaveHomeCardGridUserOverlay(resetResult.EmptyOverrides, options.Provider, {
        DashboardId: dashboardId,
        Versions: nextVersions,
        ActiveVersionId: null,
    });

    const scopeId = options.DashboardScopeId ?? CORE_HOME_DASHBOARD_SCOPE_ID;
    const store = ResolveHomeSettingsStore(options.Provider, options.Store);
    if (store) {
        const widgetStore = store as WidgetUserSettingsStore;
        await CleanupPlacementsUserState(
            resetResult.ClearedPlacementIds,
            scopeId,
            options.Provider ?? null,
            widgetStore,
        );
    }

    return {
        ...resetResult,
        Versions: nextVersions,
    };
}

/**
 * Resolves the display kind badge label (`'Angular'`, `'JSX'`, or `'TSX'`) for a widget descriptor.
 */
export function ResolveWidgetKindBadgeLabel(widget: WidgetDiscoveryMetadata): 'Angular' | 'JSX' | 'TSX' {
    if (widget.Kind === 'compiled-angular') {
        return 'Angular';
    }
    return widget.Language === 'tsx' ? 'TSX' : 'JSX';
}

/**
 * Pairs discovered pluggable widgets with their active user-added placement IDs in Core Home.
 */
export function BuildHomeWidgetCatalogItems(
    widgets: readonly WidgetDiscoveryMetadata[],
    overrides: CardGridUserOverrides | null | undefined,
): HomeWidgetCatalogItem[] {
    const addedPlacements = overrides?.addedPlacements ?? [];
    return widgets.map((metadata) => {
        const addedIds = addedPlacements
            .filter(placement => doesPlacementMatchWidget(placement, metadata))
            .map(placement => placement.placementId);
        return {
            Metadata: metadata,
            KindLabel: ResolveWidgetKindBadgeLabel(metadata),
            AppKey: ResolvePartGalleryAppKey(metadata),
            AppLabel: ResolvePartGalleryAppLabel(metadata),
            AppIcon: ResolvePartGalleryAppIcon(metadata),
            AppColor: metadata.ApplicationColor?.trim() || null,
            Category: metadata.Category?.trim() || null,
            CleanDescription: StripMarkdownPreview(metadata.Description),
            IsAdded: addedIds.length > 0,
            AddedPlacementIds: addedIds,
        };
    });
}

/**
 * Filters Part Gallery entries by owning Application pill, optional execution-kind filter,
 * and case-insensitive search query (matching title, name, app, category, namespace, or description).
 */
export function FilterHomeWidgetCatalog(
    items: readonly HomeWidgetCatalogItem[],
    filterKind: HomeWidgetCatalogFilterKind,
    searchQuery: string,
    appKey: string = PART_GALLERY_APP_ALL,
): HomeWidgetCatalogItem[] {
    return items.filter((item) =>
        MatchesPartGalleryFilters(item.Metadata, appKey, filterKind, searchQuery),
    );
}

function doesPlacementMatchWidget(placement: CardGridPlacement, widget: WidgetDiscoveryMetadata): boolean {
    if (widget.Kind === 'compiled-angular') {
        const placementClass = placement.widgetRef.compiledWidgetClassName?.trim().toLowerCase();
        const targetClass = (widget.CompiledWidgetClassName ?? widget.Name).trim().toLowerCase();
        return Boolean(placementClass && targetClass && placementClass === targetClass);
    }
    const placementName = placement.widgetRef.componentName?.trim().toLowerCase();
    const targetName = widget.Name.trim().toLowerCase();
    if (!placementName || placementName !== targetName) {
        return false;
    }
    const placementNs = (placement.widgetRef.componentNamespace ?? '').trim().toLowerCase();
    const targetNs = (widget.Namespace ?? '').trim().toLowerCase();
    return placementNs === targetNs;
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
