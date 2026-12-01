import { Metadata, RunView, type IMetadataProvider } from '@memberjunction/core';
import { MJComponentEntity, UserInfoEngine } from '@memberjunction/core-entities';
import { MJGlobal, OrdinalCompare } from '@memberjunction/global';
import {
    ComponentProperty,
    ComponentSpec,
    IsJsonObject,
    JsonObject,
    JsonValue,
    MAX_WIDGET_SETTINGS_PAYLOAD_BYTES,
    WidgetSettingsSchema,
    WidgetSizeClass,
    WidgetSurface,
} from '@memberjunction/interactive-component-types';
import { BaseDashboardPart } from '../parts/base-dashboard-part';

/**
 * Storage prefix matching `@memberjunction/react-runtime`'s user state root key
 * inside `MJ: User Settings` so runtime TSX widgets and compiled Angular widgets
 * share one governed per-user, per-placement persistence namespace.
 */
export const WIDGET_USER_STATE_KEY_PREFIX = 'InteractiveComponents_UserState_Root/';

/**
 * Scope prefix for dashboard widget placement user settings inside `UserInfoEngine`.
 */
export const WIDGET_PLACEMENT_SCOPE_PREFIX = 'dashboard-widget-placement';

/**
 * Storage prefix for per-user Card Grid placement overrides inside `MJ: User Settings`.
 */
export const CARD_GRID_OVERRIDES_KEY_PREFIX = 'Dashboard_CardGrid_Overrides/';

/**
 * Discovery metadata for a dashboard widget (runtime TSX/JSX `MJ: Components` spec
 * or compiled Angular widget class registered via `MJGlobal.Instance.ClassFactory`).
 */
export interface WidgetDiscoveryMetadata {
    /** Stable unique identifier for discovery catalogs (e.g. `namespace/name` or `compiledClassName`). */
    WidgetId: string;
    /** Canonical widget name. */
    Name: string;
    /** Optional component namespace (for `MJ: Components` specs). */
    Namespace?: string | null;
    /** Optional semantic version (for `MJ: Components` specs). */
    Version?: string | null;
    /** User-facing display title. */
    Title: string;
    /** Short description shown in widget pickers. */
    Description?: string;
    /** Optional Font Awesome icon class (e.g. `fa-solid fa-chart-line`). */
    Icon?: string;
    /** Execution/packaging mode (`runtime-spec` vs `compiled-angular` under P13). */
    Kind: 'runtime-spec' | 'compiled-angular';
    /** Source language for runtime specs (`'jsx'` or `'tsx'`). */
    Language?: 'jsx' | 'tsx';
    /** Registered `BaseDashboardPart` ClassFactory key when `Kind === 'compiled-angular'`. */
    CompiledWidgetClassName?: string;
    /** Host surfaces supported by this widget. */
    SupportedSurfaces: readonly WidgetSurface[];
    /** Recommended default widget size class. */
    DefaultSizeClass?: WidgetSizeClass;
    /** Recommended default column span in a 12-column card grid. */
    DefaultColSpan?: number;
    /** Recommended default row span in a card grid. */
    DefaultRowSpan?: number;
    /** Declared widget input properties used for Gate G11 validation and input mapping. */
    Properties?: readonly ComponentProperty[];
    /** Optional JSON Schema describing configurable per-placement user settings. */
    SettingsSchema?: WidgetSettingsSchema;
    /** Approval status from `MJ: Components` when applicable. */
    ApprovalStatus?: MJComponentEntity['ApprovalStatus'];
    /** When true, the widget renders its own header bar so Card Grid view mode suppresses `.card-grid-item__header`. */
    SelfHeaded?: boolean;
}

/**
 * Subset of `UserInfoEngine` used by governed widget and layout user-state persistence.
 */
export type WidgetUserSettingsStore = Pick<
    UserInfoEngine,
    'Config' | 'GetSetting' | 'SetSetting' | 'SetSettingDebounced' | 'DeleteSetting' | 'FlushPendingSettings'
>;

/**
 * Optional metadata hints when building {@link WidgetDiscoveryMetadata} from a `ComponentSpec`.
 */
export interface BuildSpecDiscoveryOptions {
    Icon?: string;
    SupportedSurfaces?: readonly WidgetSurface[];
    DefaultSizeClass?: WidgetSizeClass;
    DefaultColSpan?: number;
    DefaultRowSpan?: number;
    ApprovalStatus?: MJComponentEntity['ApprovalStatus'];
    SettingsSchema?: WidgetSettingsSchema;
    Language?: 'jsx' | 'tsx';
    SelfHeaded?: boolean;
}

/**
 * Builds a {@link WidgetDiscoveryMetadata} descriptor from a runtime `MJ: Components` specification.
 */
export function BuildWidgetDiscoveryFromSpec(
    spec: ComponentSpec,
    options: BuildSpecDiscoveryOptions = {},
): WidgetDiscoveryMetadata {
    const cleanNamespace = spec.namespace?.trim() || null;
    const widgetId = cleanNamespace ? `${cleanNamespace}/${spec.name}` : spec.name;
    const language: 'jsx' | 'tsx' = options.Language ?? (spec.language === 'tsx' ? 'tsx' : 'jsx');
    return {
        WidgetId: widgetId,
        Name: spec.name,
        Namespace: cleanNamespace,
        Version: spec.version ?? null,
        Title: spec.title || spec.name,
        Description: spec.description,
        Icon: options.Icon ?? 'fa-solid fa-cubes',
        Kind: 'runtime-spec',
        Language: language,
        SupportedSurfaces: options.SupportedSurfaces ?? ['dashboard', 'home'],
        DefaultSizeClass: options.DefaultSizeClass ?? 'md',
        DefaultColSpan: options.DefaultColSpan ?? 4,
        DefaultRowSpan: options.DefaultRowSpan ?? 2,
        Properties: spec.properties ?? [],
        SettingsSchema: options.SettingsSchema,
        ApprovalStatus: options.ApprovalStatus,
        ...(options.SelfHeaded !== undefined ? { SelfHeaded: options.SelfHeaded } : {}),
    };
}

/**
 * Options for building {@link WidgetDiscoveryMetadata} for a compiled Angular widget class (P13).
 */
export interface BuildCompiledWidgetDiscoveryOptions {
    Name?: string;
    Title: string;
    Description?: string;
    Icon?: string;
    SupportedSurfaces?: readonly WidgetSurface[];
    DefaultSizeClass?: WidgetSizeClass;
    DefaultColSpan?: number;
    DefaultRowSpan?: number;
    Properties?: readonly ComponentProperty[];
    SettingsSchema?: WidgetSettingsSchema;
    SelfHeaded?: boolean;
}

/**
 * Builds a {@link WidgetDiscoveryMetadata} descriptor for a compiled Angular widget registered
 * with `@RegisterClass(BaseDashboardPart, compiledWidgetClassName)` (P13).
 */
export function BuildWidgetDiscoveryFromCompiledClass(
    compiledWidgetClassName: string,
    options: BuildCompiledWidgetDiscoveryOptions,
): WidgetDiscoveryMetadata {
    return {
        WidgetId: compiledWidgetClassName,
        Name: options.Name ?? compiledWidgetClassName,
        Title: options.Title,
        Description: options.Description,
        Icon: options.Icon ?? 'fa-solid fa-puzzle-piece',
        Kind: 'compiled-angular',
        CompiledWidgetClassName: compiledWidgetClassName,
        SupportedSurfaces: options.SupportedSurfaces ?? ['dashboard'],
        DefaultSizeClass: options.DefaultSizeClass ?? 'md',
        DefaultColSpan: options.DefaultColSpan ?? 4,
        DefaultRowSpan: options.DefaultRowSpan ?? 2,
        Properties: options.Properties ?? [],
        SettingsSchema: options.SettingsSchema,
        ...(options.SelfHeaded !== undefined ? { SelfHeaded: options.SelfHeaded } : {}),
    };
}

interface WidgetClassConstructorWithMetadata {
    WidgetDiscoveryMetadata?: WidgetDiscoveryMetadata;
}

/**
 * Class constructor signature accepted by {@link DiscoverCompiledWidgets} (matches
 * concrete and abstract base classes such as `BaseDashboardPart`).
 */
export type WidgetBaseClassConstructor = {
    prototype: object;
    name: string;
};

/**
 * Discovers compiled Angular widgets registered in `MJGlobal.Instance.ClassFactory` under the
 * provided base class (typically `BaseDashboardPart`) that expose `WidgetDiscoveryMetadata`
 * either on registration metadata (`@RegisterClassEx`) or as a static class property.
 */
export function DiscoverCompiledWidgets(baseClass: WidgetBaseClassConstructor): WidgetDiscoveryMetadata[] {
    const registrations = MJGlobal.Instance.ClassFactory.GetAllRegistrations(baseClass);
    const seen = new Set<string>();
    const results: WidgetDiscoveryMetadata[] = [];

    for (const reg of registrations) {
        const metaRecord = reg.Metadata as { widgetDiscovery?: WidgetDiscoveryMetadata } | undefined;
        const ctorMeta = (reg.SubClass as WidgetClassConstructorWithMetadata | undefined)?.WidgetDiscoveryMetadata;
        const candidate = metaRecord?.widgetDiscovery ?? ctorMeta;
        if (!candidate || candidate.Kind !== 'compiled-angular') continue;
        const key = candidate.CompiledWidgetClassName ?? reg.Key ?? candidate.WidgetId;
        if (!key || seen.has(key)) continue;
        seen.add(key);
        results.push({
            ...candidate,
            CompiledWidgetClassName: candidate.CompiledWidgetClassName ?? reg.Key ?? key,
        });
    }

    return results;
}

/**
 * Projected row shape loaded by {@link DiscoverPluggableWidgets} via `RunView` (`ResultType: 'simple'`).
 */
interface DiscoverableWidgetComponentRow {
    ID?: string;
    Name: string;
    Namespace?: string | null;
    Version?: string | null;
    VersionSequence?: number;
    Title?: string | null;
    Description?: string | null;
    Type?: MJComponentEntity['Type'] | null;
    Status?: MJComponentEntity['Status'] | null;
    ApprovalStatus?: MJComponentEntity['ApprovalStatus'] | null;
    Specification?: string | null;
}

const DISCOVERABLE_WIDGET_COMPONENT_FIELDS: string[] = [
    'ID',
    'Name',
    'Namespace',
    'Version',
    'VersionSequence',
    'Title',
    'Description',
    'Type',
    'Status',
    'ApprovalStatus',
    'Specification',
];

/**
 * Options for {@link DiscoverPluggableWidgets}.
 */
export interface DiscoverPluggableWidgetsOptions {
    /** Base class registered in `MJGlobal.Instance.ClassFactory` (defaults to {@link BaseDashboardPart}). */
    BaseClass?: WidgetBaseClassConstructor;
}

/**
 * Discovers all pluggable widgets available for `surface`, combining:
 * 1. Compiled Angular widgets registered in `MJGlobal.Instance.ClassFactory` under `BaseDashboardPart`
 *    whose `WidgetDiscoveryMetadata.SupportedSurfaces` includes `surface`.
 * 2. Runtime `MJ: Components` specs with `Status = 'Published' AND ApprovalStatus = 'Approved' AND Type = 'Widget'`
 *    loaded via a single batched `RunView` (`ResultType: 'simple'`) and converted via {@link BuildWidgetDiscoveryFromSpec}.
 *
 * Returns a deterministically sorted, deduplicated list (latest `VersionSequence` kept for duplicate widget IDs).
 */
export async function DiscoverPluggableWidgets(
    provider?: IMetadataProvider | null,
    surface: WidgetSurface = 'dashboard',
    options: DiscoverPluggableWidgetsOptions = {},
): Promise<WidgetDiscoveryMetadata[]> {
    const compiled = DiscoverCompiledWidgets(options.BaseClass ?? BaseDashboardPart)
        .filter(widget => widget.SupportedSurfaces.includes(surface));

    const runtime = await loadPublishedApprovedRuntimeWidgets(provider, surface);
    return deduplicateAndSortWidgets([...compiled, ...runtime]);
}

async function loadPublishedApprovedRuntimeWidgets(
    provider: IMetadataProvider | null | undefined,
    surface: WidgetSurface,
): Promise<WidgetDiscoveryMetadata[]> {
    const md = provider ?? Metadata.Provider;
    if (!md) {
        return [];
    }

    try {
        const rv = RunView.FromMetadataProvider(md);
        const result = await rv.RunView<DiscoverableWidgetComponentRow>({
            EntityName: 'MJ: Components',
            Fields: DISCOVERABLE_WIDGET_COMPONENT_FIELDS,
            ExtraFilter: "Status = 'Published' AND ApprovalStatus = 'Approved' AND Type = 'Widget'",
            OrderBy: 'Name ASC, VersionSequence DESC',
            SkipTotalRowCount: true,
            ResultType: 'simple',
        }, md.CurrentUser);

        if (!result.Success || !Array.isArray(result.Results)) {
            return [];
        }

        const widgets: WidgetDiscoveryMetadata[] = [];
        for (const row of result.Results) {
            const metadata = convertComponentRowToDiscovery(row);
            if (metadata && metadata.SupportedSurfaces.includes(surface)) {
                widgets.push(metadata);
            }
        }
        return widgets;
    } catch {
        return [];
    }
}

function convertComponentRowToDiscovery(row: DiscoverableWidgetComponentRow): WidgetDiscoveryMetadata | null {
    const rowName = row.Name?.trim();
    if (!rowName) return null;

    const parsedSpec = parseComponentSpecFromRow(row);
    if (!parsedSpec) return null;

    return BuildWidgetDiscoveryFromSpec(parsedSpec, {
        ApprovalStatus: row.ApprovalStatus ?? 'Approved',
        Language: parsedSpec.language === 'tsx' ? 'tsx' : 'jsx',
    });
}

function parseComponentSpecFromRow(row: DiscoverableWidgetComponentRow): ComponentSpec | null {
    const rawSpec = row.Specification?.trim();
    if (!rawSpec) {
        return null;
    }
    try {
        const parsed: JsonObject | string | number | boolean | null = JSON.parse(rawSpec);
        if (!IsJsonObject(parsed)) {
            return null;
        }
        const name = readOptionalString(parsed, 'name') ?? row.Name.trim();
        if (!name) return null;

        const namespace = readOptionalString(parsed, 'namespace') ?? (row.Namespace?.trim() || undefined);
        const version = readOptionalString(parsed, 'version') ?? (row.Version?.trim() || undefined);
        const title = readOptionalString(parsed, 'title') ?? (row.Title?.trim() || name);
        const description = readOptionalString(parsed, 'description') ?? (row.Description?.trim() || '');
        const rawLanguage = readOptionalString(parsed, 'language');
        const language: 'jsx' | 'tsx' | undefined = rawLanguage === 'tsx' ? 'tsx' : (rawLanguage === 'jsx' ? 'jsx' : undefined);
        const properties = extractSpecProperties(parsed['properties']);

        return {
            name,
            namespace,
            version,
            title,
            description,
            language,
            location: readOptionalString(parsed, 'location') === 'registry' ? 'registry' : 'embedded',
            type: readOptionalString(parsed, 'type') ?? 'widget',
            code: readOptionalString(parsed, 'code') ?? '',
            functionalRequirements: readOptionalString(parsed, 'functionalRequirements') ?? '',
            technicalDesign: readOptionalString(parsed, 'technicalDesign') ?? '',
            exampleUsage: readOptionalString(parsed, 'exampleUsage') ?? '',
            ...(properties ? { properties } : {}),
        };
    } catch {
        return null;
    }
}

function readOptionalString(obj: JsonObject, key: string): string | null {
    const value = obj[key];
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    return trimmed ? trimmed : null;
}

function extractSpecProperties(rawProps: JsonValue | undefined): ComponentProperty[] | undefined {
    if (!Array.isArray(rawProps)) return undefined;
    const props: ComponentProperty[] = [];
    for (const item of rawProps) {
        if (!IsJsonObject(item)) continue;
        const propName = readOptionalString(item, 'name');
        const propType = readOptionalString(item, 'type');
        if (!propName || !propType) continue;
        props.push({
            name: propName,
            type: propType,
            description: readOptionalString(item, 'description') ?? '',
            required: item['required'] === true,
            ...(item['defaultValue'] !== undefined ? { defaultValue: item['defaultValue'] } : {}),
        });
    }
    return props;
}

function deduplicateAndSortWidgets(widgets: readonly WidgetDiscoveryMetadata[]): WidgetDiscoveryMetadata[] {
    const seen = new Set<string>();
    const deduped: WidgetDiscoveryMetadata[] = [];

    for (const widget of widgets) {
        const key = `${widget.Kind}:${widget.WidgetId.trim().toLowerCase()}`;
        if (!widget.WidgetId.trim() || seen.has(key)) {
            continue;
        }
        seen.add(key);
        deduped.push(widget);
    }

    deduped.sort((a, b) =>
        OrdinalCompare(a.Title.toLowerCase(), b.Title.toLowerCase())
        || OrdinalCompare(a.WidgetId.toLowerCase(), b.WidgetId.toLowerCase()),
    );
    return deduped;
}

/**
 * Builds the deterministic, lowercased `UserStateScope` for a widget placement.
 * Returns `null` when `placementId` is blank so unnamed ephemeral placements skip persistence.
 */
export function BuildWidgetPlacementUserStateScope(
    placementId: string | null | undefined,
    dashboardId?: string | null,
): string | null {
    const cleanPlacement = placementId?.trim().toLowerCase();
    if (!cleanPlacement) return null;
    const cleanDashboard = dashboardId?.trim().toLowerCase();
    return cleanDashboard
        ? `${WIDGET_PLACEMENT_SCOPE_PREFIX}/${cleanDashboard}/${cleanPlacement}`
        : `${WIDGET_PLACEMENT_SCOPE_PREFIX}/${cleanPlacement}`;
}

/**
 * Builds the full `MJ: User Settings` key for a widget placement's `UserStateScope`.
 */
export function BuildWidgetPlacementStorageKey(
    placementId: string | null | undefined,
    dashboardId?: string | null,
): string | null {
    const scope = BuildWidgetPlacementUserStateScope(placementId, dashboardId);
    return scope ? `${WIDGET_USER_STATE_KEY_PREFIX}${scope}` : null;
}

/**
 * Builds the `MJ: User Settings` key for storing a user's Card Grid overrides for a dashboard.
 */
export function BuildCardGridOverridesStorageKey(dashboardId: string | null | undefined): string | null {
    const cleanId = dashboardId?.trim().toLowerCase();
    return cleanId ? `${CARD_GRID_OVERRIDES_KEY_PREFIX}${cleanId}` : null;
}

/**
 * Resolves the `UserInfoEngine` store scoped to `provider` (or returns `null` when unavailable
 * in stripped test mocks).
 */
export function ResolveUserInfoStore(
    provider?: IMetadataProvider | null,
    overrideStore?: WidgetUserSettingsStore | null,
): WidgetUserSettingsStore | null {
    if (overrideStore) return overrideStore;
    if (provider && typeof UserInfoEngine?.GetProviderInstance === 'function') {
        const instance = UserInfoEngine.GetProviderInstance<UserInfoEngine>(provider, UserInfoEngine) as UserInfoEngine | undefined;
        if (instance && typeof instance.GetSetting === 'function') {
            return instance;
        }
    }
    const fallback = UserInfoEngine?.Instance as UserInfoEngine | undefined;
    return fallback && typeof fallback.GetSetting === 'function' ? fallback : null;
}

/**
 * Loads per-placement widget `userSettings` via `UserInfoEngine` (never `localStorage`).
 * Returns `{}` when unset, unreadable, or invalid JSON.
 */
export async function LoadPlacementUserSettings(
    placementId: string | null | undefined,
    dashboardId?: string | null,
    provider?: IMetadataProvider | null,
    overrideStore?: WidgetUserSettingsStore | null,
): Promise<JsonObject> {
    const key = BuildWidgetPlacementStorageKey(placementId, dashboardId);
    if (!key) return {};

    const store = ResolveUserInfoStore(provider, overrideStore);
    if (!store) return {};
    const user = provider?.CurrentUser;
    if (user) {
        await store.Config(false, user, provider ?? undefined);
    }

    const raw = store.GetSetting(key);
    if (!raw) return {};

    try {
        const parsed: JsonObject | string | number | boolean | null = JSON.parse(raw);
        return IsJsonObject(parsed) ? parsed : {};
    } catch {
        return {};
    }
}

/**
 * Persists per-placement widget `userSettings` via `UserInfoEngine` (never `localStorage`),
 * enforcing `MAX_WIDGET_SETTINGS_PAYLOAD_BYTES` from `@memberjunction/interactive-component-types`.
 */
export async function SavePlacementUserSettings(
    placementId: string | null | undefined,
    settings: JsonObject,
    dashboardId?: string | null,
    provider?: IMetadataProvider | null,
    overrideStore?: WidgetUserSettingsStore | null,
    options?: { immediate?: boolean },
): Promise<boolean> {
    const key = BuildWidgetPlacementStorageKey(placementId, dashboardId);
    if (!key) return false;

    const serialized = JSON.stringify(settings);
    const byteLength = new TextEncoder().encode(serialized).byteLength;
    if (byteLength > MAX_WIDGET_SETTINGS_PAYLOAD_BYTES) {
        throw new Error(
            `Widget userSettings payload (${byteLength} bytes) exceeds maximum allowed size of ${MAX_WIDGET_SETTINGS_PAYLOAD_BYTES} bytes.`,
        );
    }

    const store = ResolveUserInfoStore(provider, overrideStore);
    const user = provider?.CurrentUser;
    if (!store || !user) return false;

    await store.Config(false, user, provider ?? undefined);
    if (options?.immediate) {
        return store.SetSetting(key, serialized, user);
    }
    store.SetSettingDebounced(key, serialized, user);
    return true;
}

/**
 * Deletes persisted per-placement user settings from `UserInfoEngine` when a placement is removed
 * or reset to default.
 */
export async function CleanupPlacementUserState(
    placementId: string | null | undefined,
    dashboardId?: string | null,
    provider?: IMetadataProvider | null,
    overrideStore?: WidgetUserSettingsStore | null,
): Promise<boolean> {
    const key = BuildWidgetPlacementStorageKey(placementId, dashboardId);
    if (!key) return true;

    const store = ResolveUserInfoStore(provider, overrideStore);
    if (!store) return true;
    const user = provider?.CurrentUser;
    if (user) {
        await store.Config(false, user, provider ?? undefined);
    }
    await store.FlushPendingSettings();
    return store.DeleteSetting(key);
}

/**
 * Deletes persisted per-placement user settings for multiple placements (e.g. during `ResetToDefault`).
 */
export async function CleanupPlacementsUserState(
    placementIds: readonly string[],
    dashboardId?: string | null,
    provider?: IMetadataProvider | null,
    overrideStore?: WidgetUserSettingsStore | null,
): Promise<boolean> {
    if (placementIds.length === 0) return true;
    const store = ResolveUserInfoStore(provider, overrideStore);
    if (!store) return true;
    const user = provider?.CurrentUser;
    if (user) {
        await store.Config(false, user, provider ?? undefined);
    }
    await store.FlushPendingSettings();

    const keys = placementIds
        .map(id => BuildWidgetPlacementStorageKey(id, dashboardId))
        .filter((k): k is string => k !== null);
    if (keys.length === 0) return true;

    const results = await Promise.all(keys.map(k => store.DeleteSetting(k)));
    return results.every(Boolean);
}
