/**
 * What each part type declares (plan § 4 and § 4.1): its inputs and its events.
 *
 * - View: its view's properties (`MJ: User Views.Properties`); `RecordSelected`, carrying the
 *   record's fields.
 * - Query: its query's parameters (`MJ: Query Parameters`); `RowSelected`, carrying the row's columns.
 * - Component: its component's declared props and events (`ComponentSpec.properties` / `.events`).
 * - Web URL: the `{Name}` placeholders in its URL; no events.
 * - Artifact (and any other type): nothing.
 *
 * The `...PartInterface` functions are pure; `LoadPartInterface` loads what they need through a provider.
 */
import { EntityInfo, IMetadataProvider, RunView } from '@memberjunction/core';
import { MJGlobal, UUIDsEqual } from '@memberjunction/global';
import {
    MJQueryEntityExtended,
    MJQueryFieldEntity,
    MJQueryParameterEntity,
    MJUserViewEntityExtended,
    QueryEngine,
} from '@memberjunction/core-entities';
import type { ComponentEvent, ComponentProperty, ComponentSpec } from '@memberjunction/interactive-component-types';
import { BaseDashboardPart } from '../parts/base-dashboard-part';
import type { WidgetDiscoveryMetadata } from './widget-discovery';
import type { PanelConfig } from './dashboard-types';
import {
    ComponentTypeToValueType,
    DashboardPartInput,
    DashboardPartInterface,
    DashboardValueType,
    EMPTY_PART_INTERFACE,
    ParseUrlPlaceholders,
    RECORD_SELECTED_EVENT,
    ROW_SELECTED_EVENT,
    SqlTypeToValueType,
} from './dashboard-properties';
import {
    CachedComponentSpecRecord,
    ComponentSpecCacheStore,
} from '../services/component-spec-cache.service';

/** A View part's interface: the view's properties, and `RecordSelected` with the entity's fields. */
export function ViewPartInterface(view: Pick<MJUserViewEntityExtended, 'PropertiesObject'> | null, entity: EntityInfo | null): DashboardPartInterface {
    const inputs: DashboardPartInput[] = (view?.PropertiesObject ?? []).map(property => ({
        Name: property.Name,
        Type: property.Type,
        Description: property.Description,
        IsRequired: property.IsRequired === true,
        HasOwnDefault: property.Default != null,
        ServerSet: property.AllowOverride === false,
    }));
    const values = (entity?.Fields ?? [])
        .filter(f => !f.IsBinaryFieldType)
        .map(f => ({ Name: f.Name, Type: SqlTypeToValueType(f.Type) }));
    return { Inputs: inputs, Events: entity ? [{ Name: RECORD_SELECTED_EVENT, Values: values }] : [] };
}

/** A Query part's interface: the query's parameters, and `RowSelected` with its columns. */
export function QueryPartInterface(
    parameters: readonly Pick<MJQueryParameterEntity, 'Name' | 'Type' | 'Description' | 'IsRequired' | 'DefaultValue' | 'IsServerSet'>[],
    fields: readonly Pick<MJQueryFieldEntity, 'Name' | 'SQLBaseType'>[],
): DashboardPartInterface {
    const inputs: DashboardPartInput[] = parameters.map(p => ({
        Name: p.Name,
        Type: queryParameterType(p.Type),
        Description: p.Description ?? undefined,
        IsRequired: p.IsRequired === true,
        HasOwnDefault: p.DefaultValue != null && p.DefaultValue !== '',
        ServerSet: p.IsServerSet === true,
        UserCanFill: true,
    }));
    const values = fields.map(f => ({ Name: f.Name, Type: SqlTypeToValueType(f.SQLBaseType) }));
    return { Inputs: inputs, Events: [{ Name: ROW_SELECTED_EVENT, Values: values }] };
}

function queryParameterType(type: MJQueryParameterEntity['Type']): DashboardValueType {
    switch (type) {
        case 'string':
        case 'number':
        case 'boolean':
        case 'date':
            return type;
        default:
            return 'unsupported';
    }
}

/** A Component part's interface: the component's declared props and events. */
export function ComponentPartInterface(spec: Pick<ComponentSpec, 'properties' | 'events'> | null): DashboardPartInterface {
    const inputs: DashboardPartInput[] = (spec?.properties ?? []).map(prop => ({
        Name: prop.name,
        Type: ComponentTypeToValueType(prop.type),
        Description: prop.description,
        IsRequired: prop.required === true,
        HasOwnDefault: prop.defaultValue !== undefined,
        ServerSet: false,
    }));
    const events = (spec?.events ?? []).map(event => ({
        Name: event.name,
        Values: (event.parameters ?? []).map(p => ({ Name: p.name, Type: ComponentTypeToValueType(p.type) })),
    }));
    return { Inputs: inputs, Events: events };
}

/** A Web URL part's interface: one required input per `{Name}` placeholder; any value, URL-encoded. */
export function WebUrlPartInterface(url: string | null | undefined): DashboardPartInterface {
    const inputs = ParseUrlPlaceholders(url).map(name => ({
        Name: name, Type: 'any' as const, IsRequired: true, HasOwnDefault: false, ServerSet: false,
    }));
    return { Inputs: inputs, Events: [] };
}

/** The part config keys a Component part keeps. */
export const COMPONENT_NAME_KEY = 'componentName';
export const COMPONENT_NAMESPACE_KEY = 'componentNamespace';
export const COMPONENT_VERSION_KEY = 'componentVersion';
export const COMPILED_WIDGET_CLASS_KEY = 'compiledWidgetClassName';
export const DRIVER_CLASS_KEY = 'driverClass';

/**
 * Loads the registered component a Component part names (`MJ: Components` by name, and namespace and
 * version when given; the highest version otherwise) via {@link ComponentSpecCacheStore} and returns
 * both the parsed specification and approval metadata.
 * @throws when the part names no component, none matches, or its specification isn't valid JSON
 */
export async function LoadComponentSpecRecord(
    config: PanelConfig,
    provider: IMetadataProvider,
): Promise<CachedComponentSpecRecord> {
    const name = stringKey(config, COMPONENT_NAME_KEY);
    if (!name) throw new Error('No component is selected.');
    return ComponentSpecCacheStore.Instance.GetComponentRecord(
        {
            Name: name,
            Namespace: stringKey(config, COMPONENT_NAMESPACE_KEY),
            Version: stringKey(config, COMPONENT_VERSION_KEY),
        },
        provider,
    );
}

/**
 * Loads the registered component a Component part names (`MJ: Components` by name, and namespace and
 * version when given; the highest version otherwise) via the keyed in-memory cache and returns
 * its parsed specification.
 * @throws when the part names no component, none matches, or its specification isn't valid JSON
 */
export async function LoadComponentSpec(config: PanelConfig, provider: IMetadataProvider): Promise<ComponentSpec> {
    const record = await LoadComponentSpecRecord(config, provider);
    return record.Spec;
}

function stringKey(config: PanelConfig, key: string): string | null {
    const value = config[key];
    return typeof value === 'string' && value.trim() ? value.trim() : null;
}

/** The QueryEngine for a provider, loaded on first use. */
async function queryEngineFor(provider: IMetadataProvider): Promise<QueryEngine> {
    const engine = QueryEngine.GetProviderInstance<QueryEngine>(provider, QueryEngine) as QueryEngine;
    await engine.Config(false, provider.CurrentUser, provider);
    return engine;
}

/** The query a Query part names, by ID or by name. */
function findQuery(engine: QueryEngine, config: PanelConfig): MJQueryEntityExtended | undefined {
    const queryId = stringKey(config, 'queryId');
    if (queryId) return engine.Queries.find(q => UUIDsEqual(q.ID, queryId));
    const queryName = stringKey(config, 'queryName');
    return queryName ? engine.FindQueryByName(queryName) : undefined;
}

async function loadViewInterface(config: PanelConfig, provider: IMetadataProvider): Promise<DashboardPartInterface> {
    const viewId = stringKey(config, 'viewId');
    if (!viewId) {
        const entityName = stringKey(config, 'entityName');
        return ViewPartInterface(null, entityName ? provider.EntityByName(entityName) ?? null : null);
    }
    const view = await provider.GetEntityObject<MJUserViewEntityExtended>('MJ: User Views', provider.CurrentUser);
    if (!(await view.Load(viewId))) throw new Error('View not found');
    return ViewPartInterface(view, view.ViewEntityInfo ?? null);
}

async function loadQueryInterface(config: PanelConfig, provider: IMetadataProvider): Promise<DashboardPartInterface> {
    if (!stringKey(config, 'queryId') && !stringKey(config, 'queryName')) return EMPTY_PART_INTERFACE;
    const engine = await queryEngineFor(provider);
    const query = findQuery(engine, config);
    if (!query) return EMPTY_PART_INTERFACE;
    return QueryPartInterface(engine.GetQueryParameters(query.ID), engine.GetQueryFields(query.ID));
}

interface CompiledPartConstructorWithDiscovery {
    WidgetDiscoveryMetadata?: WidgetDiscoveryMetadata;
}

interface CompiledComponentSpecRow {
    Specification?: string | null;
}

async function loadCompiledWidgetInterface(
    compiledClassName: string,
    provider: IMetadataProvider,
): Promise<DashboardPartInterface> {
    let classProps: readonly ComponentProperty[] = [];
    let classEvents: readonly ComponentEvent[] = [];

    try {
        const reg = await MJGlobal.Instance.ClassFactory.GetRegistrationAsync(BaseDashboardPart, compiledClassName);
        if (reg) {
            const regMeta = (reg.Metadata as { widgetDiscovery?: WidgetDiscoveryMetadata } | undefined)?.widgetDiscovery;
            const ctorMeta = (reg.SubClass as CompiledPartConstructorWithDiscovery | undefined)?.WidgetDiscoveryMetadata;
            const discovery = regMeta ?? ctorMeta;
            if (discovery?.Properties?.length) {
                classProps = discovery.Properties;
            }
            if (discovery?.Events?.length) {
                classEvents = discovery.Events;
            }
        }
    } catch {
        // Fall through to DB lookup when ClassFactory lookup fails or chunk is not loaded.
    }

    let dbProps: readonly ComponentProperty[] = [];
    let dbEvents: readonly ComponentEvent[] = [];

    if (provider && (classProps.length === 0 || classEvents.length === 0)) {
        try {
            const escapedDriver = compiledClassName.replace(/'/g, "''");
            const rv = RunView.FromMetadataProvider(provider);
            const res = await rv.RunView<CompiledComponentSpecRow>({
                EntityName: 'MJ: Components',
                Fields: ['Specification'],
                ExtraFilter: `DriverClass = '${escapedDriver}'`,
                OrderBy: 'VersionSequence DESC',
                MaxRows: 1,
                SkipTotalRowCount: true,
                ResultType: 'simple',
            }, provider.CurrentUser);
            const rawSpec = res.Success && Array.isArray(res.Results) ? res.Results[0]?.Specification : null;
            if (rawSpec && rawSpec.trim()) {
                const parsed = JSON.parse(rawSpec) as Partial<Pick<ComponentSpec, 'properties' | 'events'>>;
                if (Array.isArray(parsed.properties)) {
                    dbProps = parsed.properties;
                }
                if (Array.isArray(parsed.events)) {
                    dbEvents = parsed.events;
                }
            }
        } catch {
            // Best-effort DB enrichment; compiled ClassFactory metadata still stands.
        }
    }

    const properties = classProps.length > 0 ? [...classProps] : [...dbProps];
    const events = classEvents.length > 0 ? [...classEvents] : [...dbEvents];
    if (properties.length === 0 && events.length === 0) {
        return EMPTY_PART_INTERFACE;
    }
    return ComponentPartInterface({ properties, events });
}

/**
 * Loads what a part declares, from its config: through the provider for a View, Query or Component
 * part (including compiled Angular `BaseDashboardPart` widgets via `compiledWidgetClassName` / `driverClass`);
 * from the URL for a Web URL part; nothing for any other type.
 * @throws when the part's view or component can't be loaded
 */
export async function LoadPartInterface(config: PanelConfig | null | undefined, provider: IMetadataProvider): Promise<DashboardPartInterface> {
    switch (config?.type) {
        case 'View':
            return loadViewInterface(config, provider);
        case 'Query':
            return loadQueryInterface(config, provider);
        case 'Component': {
            if (stringKey(config, COMPONENT_NAME_KEY)) {
                return ComponentPartInterface(await LoadComponentSpec(config, provider));
            }
            const compiledClassName = stringKey(config, COMPILED_WIDGET_CLASS_KEY) ?? stringKey(config, DRIVER_CLASS_KEY);
            return compiledClassName ? loadCompiledWidgetInterface(compiledClassName, provider) : EMPTY_PART_INTERFACE;
        }
        case 'WebURL':
            return WebUrlPartInterface(stringKey(config, 'url'));
        default:
            return EMPTY_PART_INTERFACE;
    }
}
