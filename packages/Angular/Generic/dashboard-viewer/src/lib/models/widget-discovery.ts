import { Metadata, RunView, type ApplicationInfo, type IMetadataProvider } from '@memberjunction/core';
import { MJComponentEntity, UserInfoEngine } from '@memberjunction/core-entities';
import { MJGlobal, OrdinalCompare, UUIDsEqual } from '@memberjunction/global';
import {
    ComponentEvent,
    ComponentEventParameter,
    ComponentProperty,
    ComponentSpec,
    IsJsonObject,
    IsWidgetSurface,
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
    /** Declared widget output events used for Dashboard Properties & Wires parity with ComponentSpec. */
    Events?: readonly ComponentEvent[];
    /** Optional JSON Schema describing configurable per-placement user settings. */
    SettingsSchema?: WidgetSettingsSchema;
    /** Approval status from `MJ: Components` when applicable. */
    ApprovalStatus?: MJComponentEntity['ApprovalStatus'];
    /** When true, the widget renders its own header bar so Card Grid view mode suppresses `.card-grid-item__header`. */
    SelfHeaded?: boolean;
    /** Optional owning `MJ: Applications.ID` (`null` for global/custom parts). */
    ApplicationID?: string | null;
    /** Optional display name of the owning application (e.g., `'Home'`, `'AI'`, `'CRM'`). */
    ApplicationName?: string | null;
    /** Optional Font Awesome icon class of the owning application (e.g., `'fa-solid fa-robot'`). */
    ApplicationIcon?: string | null;
    /** Optional hex/CSS accent color of the owning application (e.g., `'#d32f2f'`). */
    ApplicationColor?: string | null;
    /** Optional domain category label (e.g., `'Operations'`, `'Workspace'`, `'Analytics'`). */
    Category?: string | null;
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
    Events?: readonly ComponentEvent[];
    Language?: 'jsx' | 'tsx';
    SelfHeaded?: boolean;
    ApplicationID?: string | null;
    ApplicationName?: string | null;
    ApplicationIcon?: string | null;
    ApplicationColor?: string | null;
    Category?: string | null;
}

/** Default column span for newly discovered runtime widgets in a 12-column grid. */
const DEFAULT_RUNTIME_WIDGET_COL_SPAN = 4; // One-third width balances compact runtime cards cleanly in a 12-column grid
/** Default column span for newly discovered compiled widgets in a 12-column grid. */
const DEFAULT_COMPILED_WIDGET_COL_SPAN = 6; // Half-width card pairing cleanly on Home and Dashboard 12-column grids
/** Default row span for discovered widgets without an explicit row height hint. */
const DEFAULT_WIDGET_ROW_SPAN = 2; // Fits summary header plus compact list content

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
        DefaultColSpan: options.DefaultColSpan ?? DEFAULT_RUNTIME_WIDGET_COL_SPAN,
        DefaultRowSpan: options.DefaultRowSpan ?? DEFAULT_WIDGET_ROW_SPAN,
        Properties: spec.properties ?? [],
        Events: options.Events ?? spec.events ?? [],
        SettingsSchema: options.SettingsSchema,
        ApprovalStatus: options.ApprovalStatus,
        ...(options.SelfHeaded !== undefined ? { SelfHeaded: options.SelfHeaded } : {}),
        ...(options.ApplicationID !== undefined ? { ApplicationID: options.ApplicationID } : {}),
        ...(options.ApplicationName !== undefined ? { ApplicationName: options.ApplicationName } : {}),
        ...(options.ApplicationIcon !== undefined ? { ApplicationIcon: options.ApplicationIcon } : {}),
        ...(options.ApplicationColor !== undefined ? { ApplicationColor: options.ApplicationColor } : {}),
        ...(options.Category !== undefined ? { Category: options.Category } : {}),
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
    Events?: readonly ComponentEvent[];
    SettingsSchema?: WidgetSettingsSchema;
    SelfHeaded?: boolean;
    ApplicationID?: string | null;
    ApplicationName?: string | null;
    ApplicationIcon?: string | null;
    ApplicationColor?: string | null;
    Category?: string | null;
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
        DefaultColSpan: options.DefaultColSpan ?? DEFAULT_RUNTIME_WIDGET_COL_SPAN,
        DefaultRowSpan: options.DefaultRowSpan ?? DEFAULT_WIDGET_ROW_SPAN,
        Properties: options.Properties ?? [],
        Events: options.Events ?? [],
        SettingsSchema: options.SettingsSchema,
        ...(options.SelfHeaded !== undefined ? { SelfHeaded: options.SelfHeaded } : {}),
        ...(options.ApplicationID !== undefined ? { ApplicationID: options.ApplicationID } : {}),
        ...(options.ApplicationName !== undefined ? { ApplicationName: options.ApplicationName } : {}),
        ...(options.ApplicationIcon !== undefined ? { ApplicationIcon: options.ApplicationIcon } : {}),
        ...(options.ApplicationColor !== undefined ? { ApplicationColor: options.ApplicationColor } : {}),
        ...(options.Category !== undefined ? { Category: options.Category } : {}),
    };
}

interface WidgetClassConstructorWithMetadata {
    WidgetDiscoveryMetadata?: WidgetDiscoveryMetadata;
}

/**
 * Class constructor signature accepted by {@link DiscoverCompiledWidgets} (matches
 * concrete and abstract base classes such as `BaseDashboardPart`).
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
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
    ExecutionMode?: MJComponentEntity['ExecutionMode'] | null;
    ApplicationID?: MJComponentEntity['ApplicationID'];
    Application?: MJComponentEntity['Application'];
    DriverClass?: MJComponentEntity['DriverClass'];
    Icon?: MJComponentEntity['Icon'];
    Category?: MJComponentEntity['Category'];
    SupportedSurfaces?: MJComponentEntity['SupportedSurfaces'];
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
    'ExecutionMode',
    'ApplicationID',
    'Application',
    'DriverClass',
    'Icon',
    'Category',
    'SupportedSurfaces',
    'Specification',
];

/**
 * Options for {@link DiscoverPluggableWidgets}.
 */
export interface DiscoverPluggableWidgetsOptions {
    /** Base class registered in `MJGlobal.Instance.ClassFactory` (defaults to {@link BaseDashboardPart}). */
    BaseClass?: WidgetBaseClassConstructor;
    /**
     * Optional explicit list of application IDs accessible to the current user.
     * When omitted, user authorization is checked via `UserInfoEngine.Instance.UserHasApplicationAccess`
     * when loaded. Global parts (`ApplicationID == null`) are always included.
     */
    AccessibleApplicationIDs?: readonly string[] | null;
}

interface ResolvedApplicationMeta {
    ApplicationID: string | null;
    ApplicationName: string | null;
    ApplicationIcon: string | null;
    ApplicationColor: string | null;
}

interface RegistryDiscoveryResult {
    Widgets: WidgetDiscoveryMetadata[];
    BlockedCompiledClasses: Set<string>;
}

/**
 * Discovers all pluggable dashboard parts available for `surface`, combining:
 * 1. Central `MJ: Components` registry rows (`Status = 'Published' AND ApprovalStatus = 'Approved' AND Type = 'Widget'`)
 *    for BOTH `ExecutionMode = 'Compiled'` (mapped via `DriverClass` so parts from unloaded lazy apps appear immediately)
 *    AND `ExecutionMode = 'Runtime'` (converted via {@link BuildWidgetDiscoveryFromSpec}), enriched with `ApplicationID`,
 *    `ApplicationName`, `ApplicationIcon`, `ApplicationColor`, and `Category`, and filtered by user app access.
 * 2. Local `ClassFactory` fallback via {@link DiscoverCompiledWidgets} for any compiled parts not yet registered in DB.
 *
 * DB rows take precedence over `ClassFactory` fallback on deduplication so app ownership, icons, and categories always win.
 */
export async function DiscoverPluggableWidgets(
    provider?: IMetadataProvider | null,
    surface: WidgetSurface = 'dashboard',
    options: DiscoverPluggableWidgetsOptions = {},
): Promise<WidgetDiscoveryMetadata[]> {
    const allCompiled = DiscoverCompiledWidgets(options.BaseClass ?? BaseDashboardPart);
    const compiledByClass = new Map<string, WidgetDiscoveryMetadata>();
    for (const widget of allCompiled) {
        const key = (widget.CompiledWidgetClassName ?? widget.WidgetId).trim().toLowerCase();
        if (key && !compiledByClass.has(key)) {
            compiledByClass.set(key, widget);
        }
    }

    const registryResult = await loadPublishedApprovedRegistryParts(
        provider,
        surface,
        compiledByClass,
        options.AccessibleApplicationIDs,
    );

    const compiledFallback = allCompiled.filter(widget => {
        if (!widget.SupportedSurfaces.includes(surface)) return false;
        const key = (widget.CompiledWidgetClassName ?? widget.WidgetId).trim().toLowerCase();
        return !registryResult.BlockedCompiledClasses.has(key);
    });

    // DB rows come first so ApplicationID/ApplicationName/Icon/Category always take precedence over bare ClassFactory fallback.
    return deduplicateAndSortWidgets([...registryResult.Widgets, ...compiledFallback]);
}

async function loadPublishedApprovedRegistryParts(
    provider: IMetadataProvider | null | undefined,
    surface: WidgetSurface,
    compiledByClass: ReadonlyMap<string, WidgetDiscoveryMetadata>,
    explicitAccessibleAppIds?: readonly string[] | null,
): Promise<RegistryDiscoveryResult> {
    const empty: RegistryDiscoveryResult = { Widgets: [], BlockedCompiledClasses: new Set<string>() };
    const md = provider ?? Metadata.Provider;
    if (!md) {
        return empty;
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
            return empty;
        }

        const widgets: WidgetDiscoveryMetadata[] = [];
        const blockedCompiledClasses = new Set<string>();

        for (const row of result.Results) {
            const cleanAppId = row.ApplicationID?.trim() || null;
            if (cleanAppId && !isApplicationAccessible(cleanAppId, md, explicitAccessibleAppIds)) {
                if (row.ExecutionMode === 'Compiled') {
                    const blockedDriver = (row.DriverClass?.trim() || row.Name?.trim() || '').toLowerCase();
                    if (blockedDriver) {
                        blockedCompiledClasses.add(blockedDriver);
                    }
                }
                continue;
            }

            const appMeta = resolveApplicationMetadata(cleanAppId, row.Application, md);
            const metadata = convertComponentRowToDiscovery(row, appMeta, compiledByClass);
            if (metadata && metadata.SupportedSurfaces.includes(surface)) {
                widgets.push(metadata);
            }
        }
        return { Widgets: widgets, BlockedCompiledClasses: blockedCompiledClasses };
    } catch {
        return empty;
    }
}

function isApplicationAccessible(
    applicationId: string,
    md: IMetadataProvider,
    explicitAccessibleAppIds?: readonly string[] | null,
): boolean {
    if (explicitAccessibleAppIds !== undefined && explicitAccessibleAppIds !== null) {
        return explicitAccessibleAppIds.some(id => UUIDsEqual(id, applicationId));
    }

    const appInfo = findApplicationInfo(applicationId, md);
    if (appInfo && appInfo.Status && appInfo.Status !== 'Active') {
        return false;
    }

    try {
        const engine = UserInfoEngine.Instance;
        if (!engine || !engine.Loaded) {
            return true;
        }
        if (typeof engine.IsPropertyPermissionConstrained === 'function'
            && engine.IsPropertyPermissionConstrained('_applicationRoles')) {
            if (!engine.IsPermissionConstrained && Array.isArray(engine.UserApplications) && engine.UserApplications.length > 0) {
                return engine.UserApplications.some(
                    ua => ua.IsActive !== false && UUIDsEqual(ua.ApplicationID, applicationId),
                );
            }
            return false;
        }
        if (typeof engine.UserHasApplicationAccess === 'function') {
            return engine.UserHasApplicationAccess(applicationId);
        }
    } catch {
        // Stripped test mocks or unloaded UserInfoEngine fall back to allowing active apps.
    }

    return true;
}

function findApplicationInfo(applicationId: string, md: IMetadataProvider): ApplicationInfo | null {
    const apps = md.Applications;
    if (!Array.isArray(apps) || apps.length === 0) {
        return null;
    }
    return apps.find(app => UUIDsEqual(app.ID, applicationId)) ?? null;
}

function resolveApplicationMetadata(
    applicationId: string | null,
    denormalizedAppName: string | null | undefined,
    md: IMetadataProvider,
): ResolvedApplicationMeta {
    if (!applicationId) {
        return {
            ApplicationID: null,
            ApplicationName: null,
            ApplicationIcon: null,
            ApplicationColor: null,
        };
    }

    const appInfo = findApplicationInfo(applicationId, md);
    return {
        ApplicationID: applicationId,
        ApplicationName: appInfo?.Name?.trim() || denormalizedAppName?.trim() || null,
        ApplicationIcon: appInfo?.Icon?.trim() || null,
        ApplicationColor: appInfo?.Color?.trim() || null,
    };
}

function convertComponentRowToDiscovery(
    row: DiscoverableWidgetComponentRow,
    appMeta: ResolvedApplicationMeta,
    compiledByClass: ReadonlyMap<string, WidgetDiscoveryMetadata>,
): WidgetDiscoveryMetadata | null {
    const rowName = row.Name?.trim();
    if (!rowName) return null;

    const parsedJson = parseRawSpecJson(row.Specification);
    const executionMode: MJComponentEntity['ExecutionMode'] = row.ExecutionMode === 'Compiled' ? 'Compiled' : 'Runtime';

    if (executionMode === 'Compiled') {
        return convertCompiledComponentRow(row, parsedJson, appMeta, compiledByClass);
    }

    const parsedSpec = buildComponentSpecFromParsedJson(row, parsedJson);
    if (!parsedSpec) return null;

    const surfaces = parseSupportedSurfaces(row.SupportedSurfaces, parsedJson) ?? ['dashboard', 'home'];
    const defaultColSpan = readOptionalPositiveNumber(parsedJson, 'defaultColSpan');
    const defaultRowSpan = readOptionalPositiveNumber(parsedJson, 'defaultRowSpan');
    const selfHeaded = readOptionalBoolean(parsedJson, 'selfHeaded');

    return BuildWidgetDiscoveryFromSpec(parsedSpec, {
        Icon: row.Icon?.trim() || undefined,
        SupportedSurfaces: surfaces,
        ...(defaultColSpan !== undefined ? { DefaultColSpan: defaultColSpan } : {}),
        ...(defaultRowSpan !== undefined ? { DefaultRowSpan: defaultRowSpan } : {}),
        ...(selfHeaded !== undefined ? { SelfHeaded: selfHeaded } : {}),
        ApprovalStatus: row.ApprovalStatus ?? 'Approved',
        Language: parsedSpec.language === 'tsx' ? 'tsx' : 'jsx',
        ApplicationID: appMeta.ApplicationID,
        ApplicationName: appMeta.ApplicationName,
        ApplicationIcon: appMeta.ApplicationIcon,
        ApplicationColor: appMeta.ApplicationColor,
        Category: row.Category?.trim() || null,
    });
}

function convertCompiledComponentRow(
    row: DiscoverableWidgetComponentRow,
    parsedJson: JsonObject | null,
    appMeta: ResolvedApplicationMeta,
    compiledByClass: ReadonlyMap<string, WidgetDiscoveryMetadata>,
): WidgetDiscoveryMetadata | null {
    const driverClass = row.DriverClass?.trim()
        || (parsedJson ? readOptionalString(parsedJson, 'driverClass') : null)
        || row.Name?.trim();
    if (!driverClass) return null;

    const loadedCompiled = compiledByClass.get(driverClass.toLowerCase());
    const surfaces = parseSupportedSurfaces(row.SupportedSurfaces, parsedJson)
        ?? loadedCompiled?.SupportedSurfaces
        ?? ['dashboard', 'home'];

    const specTitle = parsedJson ? readOptionalString(parsedJson, 'title') : null;
    const specDesc = parsedJson ? readOptionalString(parsedJson, 'description') : null;
    const specProps = parsedJson ? extractSpecProperties(parsedJson['properties']) : undefined;
    const specEvents = parsedJson ? extractSpecEvents(parsedJson['events']) : undefined;
    const specColSpan = readOptionalPositiveNumber(parsedJson, 'defaultColSpan');
    const specRowSpan = readOptionalPositiveNumber(parsedJson, 'defaultRowSpan');
    const specSelfHeaded = readOptionalBoolean(parsedJson, 'selfHeaded');
    const resolvedSelfHeaded = specSelfHeaded !== undefined ? specSelfHeaded : loadedCompiled?.SelfHeaded;

    return {
        WidgetId: driverClass,
        Name: row.Name.trim(),
        Namespace: row.Namespace?.trim() || null,
        Version: row.Version?.trim() || null,
        Title: row.Title?.trim() || specTitle || loadedCompiled?.Title || driverClass,
        Description: row.Description?.trim() || specDesc || loadedCompiled?.Description,
        Icon: row.Icon?.trim() || loadedCompiled?.Icon || 'fa-solid fa-puzzle-piece',
        Kind: 'compiled-angular',
        CompiledWidgetClassName: driverClass,
        SupportedSurfaces: surfaces,
        DefaultSizeClass: loadedCompiled?.DefaultSizeClass ?? 'md',
        DefaultColSpan: specColSpan ?? loadedCompiled?.DefaultColSpan ?? DEFAULT_COMPILED_WIDGET_COL_SPAN,
        DefaultRowSpan: specRowSpan ?? loadedCompiled?.DefaultRowSpan ?? DEFAULT_WIDGET_ROW_SPAN,
        Properties: specProps ?? loadedCompiled?.Properties ?? [],
        Events: specEvents ?? loadedCompiled?.Events ?? [],
        SettingsSchema: loadedCompiled?.SettingsSchema,
        ApprovalStatus: row.ApprovalStatus ?? 'Approved',
        ...(resolvedSelfHeaded !== undefined ? { SelfHeaded: resolvedSelfHeaded } : {}),
        ApplicationID: appMeta.ApplicationID,
        ApplicationName: appMeta.ApplicationName,
        ApplicationIcon: appMeta.ApplicationIcon,
        ApplicationColor: appMeta.ApplicationColor,
        Category: row.Category?.trim() || null,
    };
}

function parseRawSpecJson(rawSpec: string | null | undefined): JsonObject | null {
    const trimmed = rawSpec?.trim();
    if (!trimmed) {
        return null;
    }
    try {
        const parsed: JsonObject | string | number | boolean | null = JSON.parse(trimmed);
        return IsJsonObject(parsed) ? parsed : null;
    } catch {
        return null;
    }
}

function parseSupportedSurfaces(
    rawColumn: string | null | undefined,
    parsedSpec: JsonObject | null,
): WidgetSurface[] | null {
    if (rawColumn && rawColumn.trim().length > 0) {
        const tokens = rawColumn
            .split(',')
            .map(s => s.trim().toLowerCase())
            .filter((s): s is WidgetSurface => IsWidgetSurface(s));
        if (tokens.length > 0) {
            return tokens;
        }
    }

    const specSurfaces = parsedSpec?.['supportedSurfaces'];
    if (Array.isArray(specSurfaces)) {
        const tokens = specSurfaces
            .map(s => (typeof s === 'string' ? s.trim().toLowerCase() : ''))
            .filter((s): s is WidgetSurface => IsWidgetSurface(s));
        if (tokens.length > 0) {
            return tokens;
        }
    }

    return null;
}

function buildComponentSpecFromParsedJson(
    row: DiscoverableWidgetComponentRow,
    parsed: JsonObject | null,
): ComponentSpec | null {
    if (!parsed) {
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
    const events = extractSpecEvents(parsed['events']);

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
        ...(events ? { events } : {}),
    };
}

function readOptionalPositiveNumber(obj: JsonObject | null, key: string): number | undefined {
    if (!obj) return undefined;
    const value = obj[key];
    return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : undefined;
}

function readOptionalBoolean(obj: JsonObject | null, key: string): boolean | undefined {
    if (!obj) return undefined;
    const value = obj[key];
    return typeof value === 'boolean' ? value : undefined;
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

const VALID_EVENT_PARAM_TYPES = new Set<ComponentEventParameter['type']>([
    'string', 'number', 'boolean', 'object', 'array', 'function', 'any',
]);

function normalizeEventParamType(raw: string | null): ComponentEventParameter['type'] {
    if (raw && VALID_EVENT_PARAM_TYPES.has(raw as ComponentEventParameter['type'])) {
        return raw as ComponentEventParameter['type'];
    }
    return 'any';
}

function extractSpecEvents(rawEvents: JsonValue | undefined): ComponentEvent[] | undefined {
    if (!Array.isArray(rawEvents)) return undefined;
    const events: ComponentEvent[] = [];
    for (const item of rawEvents) {
        if (!IsJsonObject(item)) continue;
        const eventName = readOptionalString(item, 'name');
        if (!eventName) continue;
        const rawParams = item['parameters'];
        const parameters: ComponentEventParameter[] = [];
        if (Array.isArray(rawParams)) {
            for (const p of rawParams) {
                if (!IsJsonObject(p)) continue;
                const paramName = readOptionalString(p, 'name');
                if (!paramName) continue;
                parameters.push({
                    name: paramName,
                    type: normalizeEventParamType(readOptionalString(p, 'type')),
                    description: readOptionalString(p, 'description') ?? '',
                });
            }
        }
        events.push({
            name: eventName,
            description: readOptionalString(item, 'description') ?? '',
            ...(parameters.length > 0 ? { parameters } : {}),
            ...(item['cancelable'] === true ? { cancelable: true } : {}),
        });
    }
    return events;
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
