/**
 * Angular-layer widget discovery facade: delegates pure discovery builders, storage keys,
 * and `UserInfoEngine` persistence helpers to `@memberjunction/dashboards-core`, while
 * owning `DiscoverPluggableWidgets` (which defaults `BaseClass` to Angular's `BaseDashboardPart`).
 */
import { Metadata, RunView, type ApplicationInfo, type IMetadataProvider } from '@memberjunction/core';
import { MJComponentEntity, UserInfoEngine } from '@memberjunction/core-entities';
import { OrdinalCompare, UUIDsEqual } from '@memberjunction/global';
import {
    ComponentEvent,
    ComponentEventParameter,
    ComponentProperty,
    ComponentSpec,
    IsJsonObject,
    IsWidgetSurface,
    JsonObject,
    JsonValue,
    WidgetSurface,
} from '@memberjunction/interactive-component-types';
import {
    BuildCardGridOverridesStorageKey as CoreBuildCardGridOverridesStorageKey,
    BuildWidgetDiscoveryFromCompiledClass as CoreBuildWidgetDiscoveryFromCompiledClass,
    BuildWidgetDiscoveryFromSpec as CoreBuildWidgetDiscoveryFromSpec,
    BuildWidgetPlacementStorageKey as CoreBuildWidgetPlacementStorageKey,
    BuildWidgetPlacementUserStateScope as CoreBuildWidgetPlacementUserStateScope,
    CARD_GRID_OVERRIDES_KEY_PREFIX as CORE_CARD_GRID_OVERRIDES_KEY_PREFIX,
    CleanupPlacementsUserState as CoreCleanupPlacementsUserState,
    CleanupPlacementUserState as CoreCleanupPlacementUserState,
    DiscoverCompiledWidgets as CoreDiscoverCompiledWidgets,
    LoadPlacementUserSettings as CoreLoadPlacementUserSettings,
    ResolveUserInfoStore as CoreResolveUserInfoStore,
    SavePlacementUserSettings as CoreSavePlacementUserSettings,
    WIDGET_PLACEMENT_SCOPE_PREFIX as CORE_WIDGET_PLACEMENT_SCOPE_PREFIX,
    WIDGET_USER_STATE_KEY_PREFIX as CORE_WIDGET_USER_STATE_KEY_PREFIX,
    type BuildCompiledWidgetDiscoveryOptions as CoreBuildCompiledWidgetDiscoveryOptions,
    type BuildSpecDiscoveryOptions as CoreBuildSpecDiscoveryOptions,
    type WidgetBaseClassConstructor as CoreWidgetBaseClassConstructor,
    type WidgetDiscoveryMetadata as CoreWidgetDiscoveryMetadata,
    type WidgetUserSettingsStore as CoreWidgetUserSettingsStore,
} from '@memberjunction/dashboards-core';
import { BaseDashboardPart } from '../parts/base-dashboard-part';

export const WIDGET_USER_STATE_KEY_PREFIX = CORE_WIDGET_USER_STATE_KEY_PREFIX;
export const WIDGET_PLACEMENT_SCOPE_PREFIX = CORE_WIDGET_PLACEMENT_SCOPE_PREFIX;
export const CARD_GRID_OVERRIDES_KEY_PREFIX = CORE_CARD_GRID_OVERRIDES_KEY_PREFIX;

export type WidgetDiscoveryMetadata = CoreWidgetDiscoveryMetadata;
export type WidgetUserSettingsStore = CoreWidgetUserSettingsStore;
export type BuildSpecDiscoveryOptions = CoreBuildSpecDiscoveryOptions;
export type BuildCompiledWidgetDiscoveryOptions = CoreBuildCompiledWidgetDiscoveryOptions;
export type WidgetBaseClassConstructor = CoreWidgetBaseClassConstructor;

const DEFAULT_COMPILED_WIDGET_COL_SPAN = 6; // Half-width card pairing cleanly on Home and Dashboard 12-column grids
const DEFAULT_WIDGET_ROW_SPAN = 2; // Fits summary header plus compact list content

export function BuildWidgetDiscoveryFromSpec(
    spec: ComponentSpec,
    options: BuildSpecDiscoveryOptions = {},
): WidgetDiscoveryMetadata {
    return CoreBuildWidgetDiscoveryFromSpec(spec, options);
}

export function BuildWidgetDiscoveryFromCompiledClass(
    compiledWidgetClassName: string,
    options: BuildCompiledWidgetDiscoveryOptions,
): WidgetDiscoveryMetadata {
    return CoreBuildWidgetDiscoveryFromCompiledClass(compiledWidgetClassName, options);
}

export function DiscoverCompiledWidgets(baseClass: WidgetBaseClassConstructor): WidgetDiscoveryMetadata[] {
    return CoreDiscoverCompiledWidgets(baseClass);
}

export function BuildWidgetPlacementUserStateScope(
    placementId: string | null | undefined,
    dashboardId?: string | null,
): string | null {
    return CoreBuildWidgetPlacementUserStateScope(placementId, dashboardId);
}

export function BuildWidgetPlacementStorageKey(
    placementId: string | null | undefined,
    dashboardId?: string | null,
): string | null {
    return CoreBuildWidgetPlacementStorageKey(placementId, dashboardId);
}

export function BuildCardGridOverridesStorageKey(dashboardId: string | null | undefined): string | null {
    return CoreBuildCardGridOverridesStorageKey(dashboardId);
}

export function ResolveUserInfoStore(
    provider?: IMetadataProvider | null,
    overrideStore?: WidgetUserSettingsStore | null,
): WidgetUserSettingsStore | null {
    return CoreResolveUserInfoStore(provider, overrideStore);
}

export function LoadPlacementUserSettings(
    placementId: string | null | undefined,
    dashboardId?: string | null,
    provider?: IMetadataProvider | null,
    overrideStore?: WidgetUserSettingsStore | null,
): Promise<JsonObject> {
    return CoreLoadPlacementUserSettings(placementId, dashboardId, provider, overrideStore);
}

export function SavePlacementUserSettings(
    placementId: string | null | undefined,
    settings: JsonObject,
    dashboardId?: string | null,
    provider?: IMetadataProvider | null,
    overrideStore?: WidgetUserSettingsStore | null,
    options?: { immediate?: boolean },
): Promise<boolean> {
    return CoreSavePlacementUserSettings(placementId, settings, dashboardId, provider, overrideStore, options);
}

export function CleanupPlacementUserState(
    placementId: string | null | undefined,
    dashboardId?: string | null,
    provider?: IMetadataProvider | null,
    overrideStore?: WidgetUserSettingsStore | null,
): Promise<boolean> {
    return CoreCleanupPlacementUserState(placementId, dashboardId, provider, overrideStore);
}

export function CleanupPlacementsUserState(
    placementIds: readonly string[],
    dashboardId?: string | null,
    provider?: IMetadataProvider | null,
    overrideStore?: WidgetUserSettingsStore | null,
): Promise<boolean> {
    return CoreCleanupPlacementsUserState(placementIds, dashboardId, provider, overrideStore);
}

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

/** Options for {@link DiscoverPluggableWidgets}. */
export interface DiscoverPluggableWidgetsOptions {
    BaseClass?: WidgetBaseClassConstructor;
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
 * Discovers all pluggable dashboard parts available for `surface`, combining DB `MJ: Components`
 * registry rows and local Angular `ClassFactory` fallback registrations.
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
    if (!md) return empty;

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

        if (!result.Success || !Array.isArray(result.Results)) return empty;

        const widgets: WidgetDiscoveryMetadata[] = [];
        const blockedCompiledClasses = new Set<string>();

        for (const row of result.Results) {
            const cleanAppId = row.ApplicationID?.trim() || null;
            if (cleanAppId && !isApplicationAccessible(cleanAppId, md, explicitAccessibleAppIds)) {
                if (row.ExecutionMode === 'Compiled') {
                    const blockedDriver = (row.DriverClass?.trim() || row.Name?.trim() || '').toLowerCase();
                    if (blockedDriver) blockedCompiledClasses.add(blockedDriver);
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
    if (appInfo && appInfo.Status && appInfo.Status !== 'Active') return false;

    try {
        const engine = UserInfoEngine.Instance;
        if (!engine || !engine.Loaded) return true;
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
    if (!Array.isArray(apps) || apps.length === 0) return null;
    return apps.find(app => UUIDsEqual(app.ID, applicationId)) ?? null;
}

function resolveApplicationMetadata(
    applicationId: string | null,
    denormalizedAppName: string | null | undefined,
    md: IMetadataProvider,
): ResolvedApplicationMeta {
    if (!applicationId) {
        return { ApplicationID: null, ApplicationName: null, ApplicationIcon: null, ApplicationColor: null };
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
        ComponentID: row.ID?.trim() || null,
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
        ComponentID: row.ID?.trim() || null,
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
    if (!trimmed) return null;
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
        if (tokens.length > 0) return tokens;
    }

    const specSurfaces = parsedSpec?.['supportedSurfaces'];
    if (Array.isArray(specSurfaces)) {
        const tokens = specSurfaces
            .map(s => (typeof s === 'string' ? s.trim().toLowerCase() : ''))
            .filter((s): s is WidgetSurface => IsWidgetSurface(s));
        if (tokens.length > 0) return tokens;
    }

    return null;
}

function buildComponentSpecFromParsedJson(
    row: DiscoverableWidgetComponentRow,
    parsed: JsonObject | null,
): ComponentSpec | null {
    if (!parsed) return null;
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
        if (!widget.WidgetId.trim() || seen.has(key)) continue;
        seen.add(key);
        deduped.push(widget);
    }

    deduped.sort((a, b) =>
        OrdinalCompare(a.Title.toLowerCase(), b.Title.toLowerCase())
        || OrdinalCompare(a.WidgetId.toLowerCase(), b.WidgetId.toLowerCase()),
    );
    return deduped;
}
