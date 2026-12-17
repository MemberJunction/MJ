import { UUIDsEqual } from '@memberjunction/global';
import type { CardGridLayoutConfig, WidgetDiscoveryMetadata } from '@memberjunction/ng-dashboard-viewer';
import { HasRequiredPropsWithoutDefaults } from '../shared/part-gallery-helpers';
import { AddWidgetToBaseLayout, ListLayerPlacements, ReorderBasePlacements } from './dashboard-layer-state';

export interface DashboardSectionState {
    DashboardID: string;
    Name: string;
    Target: 'global' | 'role';
    RoleID: string | null;
    CardGrid: CardGridLayoutConfig;
    Editing: boolean;
}

export interface DashboardSectionHost {
    /** Return null unless this is the visible, editable, opted-in metadata dashboard. */
    Read(): DashboardSectionState | null;
    BeginEdit(): boolean;
    /** Only approved widgets available to this user and surface. */
    Catalog(): Promise<readonly WidgetDiscoveryMetadata[]>;
    /** Update the in-memory draft only. The user decides whether to save. */
    Commit(next: CardGridLayoutConfig): void;
}

type Parameters = Record<string, unknown>;
interface SectionResult {
    Success: boolean;
    ErrorMessage?: string;
    Data?: Record<string, unknown>;
}
export interface DashboardSectionTool {
    Name: string;
    Description: string;
    ParameterSchema: Record<string, unknown>;
    Handler(params: Parameters, context?: { ReadOnly: boolean }): Promise<SectionResult>;
}
type ReadCurrent = () => DashboardSectionState | null;
type Operation = (params: Parameters, read: ReadCurrent) => Promise<SectionResult> | SectionResult;

// Keep both lists small in model context. Each supplies an independent continuation offset.
const PAGE_SIZE = 20;
const SCOPE = {
    dashboardId: { type: 'string', description: 'Dashboard ID returned by GetDashboardSections.' },
    target: { type: 'string', enum: ['global', 'role'] },
    roleId: { type: 'string', description: 'Required for role, omit for global.' },
};
const OFFSET = { type: 'integer', minimum: 0, description: 'Zero-based offset, defaults to 0.' };

function failure(ErrorMessage: string): SectionResult {
    return { Success: false, ErrorMessage };
}

function unavailable(): SectionResult {
    return failure('Dashboard or edit target unavailable. Check GetDashboardSections again.');
}

function eligible(host: DashboardSectionHost): DashboardSectionState | null {
    const state = host.Read();
    if (!state?.DashboardID.trim()) return null;
    if (state.Target === 'global' && state.RoleID === null) return state;
    if (state.Target !== 'role' || !state.RoleID?.trim()) return null;
    const matches = state.CardGrid.roleLayouts?.filter(role => UUIDsEqual(role.roleId, state.RoleID));
    return matches?.length === 1 ? state : null;
}

/** Snapshot only plain, declared JSON parameters before waiting in the per-dashboard queue. */
function argumentsFor(params: Parameters, properties: Parameters): Parameters | null {
    if (!params || typeof params !== 'object' || Array.isArray(params)) return null;
    const prototype = Object.getPrototypeOf(params);
    if (prototype !== Object.prototype && prototype !== null) return null;
    const copy: Parameters = Object.create(null);
    for (const key of Reflect.ownKeys(params)) {
        if (typeof key !== 'string' || !Object.prototype.hasOwnProperty.call(properties, key)) return null;
        const descriptor = Object.getOwnPropertyDescriptor(params, key);
        if (!descriptor?.enumerable || !('value' in descriptor) || descriptor.value === undefined) return null;
        copy[key] = descriptor.value;
    }
    return copy;
}

function matchesTarget(state: DashboardSectionState, params: Parameters): boolean {
    return typeof params.dashboardId === 'string' && UUIDsEqual(state.DashboardID, params.dashboardId)
        && state.Target === params.target && (state.Target === 'global'
            ? params.roleId === undefined
            : typeof params.roleId === 'string' && UUIDsEqual(state.RoleID, params.roleId));
}

/** Register once per dashboard. Re-read permissions and the selected layer even for retained handlers. */
export function BuildDashboardSectionTools(host: DashboardSectionHost): DashboardSectionTool[] {
    const dashboardID = eligible(host)?.DashboardID;
    if (!dashboardID) return [];
    let tail = Promise.resolve();

    function tool(Name: string, Description: string, properties: Parameters, required: string[], run: Operation): DashboardSectionTool {
        const writing = Name !== 'GetDashboardSections';
        return {
            Name, Description,
            ParameterSchema: { type: 'object', properties, required, additionalProperties: false },
            async Handler(params, context) {
                try {
                    const args = argumentsFor(params, properties);
                    if (!args) return failure('Unexpected dashboard parameters.');
                    if (writing && context?.ReadOnly) return failure('Read-only invocation.');
                    const initial = eligible(host);
                    if (!initial || !UUIDsEqual(initial.DashboardID, dashboardID)) return unavailable();
                    if (writing && !matchesTarget(initial, args)) return unavailable();
                    const { Target, RoleID } = initial;
                    const read = () => {
                        const state = eligible(host);
                        if (!state || (writing && context?.ReadOnly) || !UUIDsEqual(state.DashboardID, dashboardID)) return null;
                        if (state.Target !== Target || (Target === 'role' && !UUIDsEqual(RoleID, state.RoleID))) return null;
                        return state;
                    };
                    const result = tail.then(() => read() ? run(args, read) : unavailable());
                    // A rejected catalog request must not block later tools or leak internal errors.
                    tail = result.then(() => undefined, () => undefined);
                    return await result;
                } catch {
                    return failure('Dashboard operation failed. Check the current draft.');
                }
            },
        };
    }

    return [
        tool('GetDashboardSections',
            'List the current editable dashboard layer and its sections in order. Set includeCatalog to list available widget IDs.',
            { offset: OFFSET, includeCatalog: { type: 'boolean' }, catalogOffset: OFFSET }, [],
            (args, read) => inspect(host, args, read)),
        tool('AddDashboardSection',
            'Append one available widget by exact widgetId from GetDashboardSections to the draft. Does not save.',
            { ...SCOPE, widgetId: { type: 'string' } }, ['dashboardId', 'target', 'widgetId'],
            (args, read) => add(host, args, read)),
        tool('MoveDashboardSection',
            'Move one unlocked section to a one-based position in the draft without displacing locked sections. Does not save.',
            { ...SCOPE, placementId: { type: 'string' }, position: { type: 'integer', minimum: 1 } },
            ['dashboardId', 'target', 'placementId', 'position'],
            (args, read) => move(host, args, read)),
    ];
}

function usableWidgets(widgets: readonly WidgetDiscoveryMetadata[]): WidgetDiscoveryMetadata[] {
    const ids = new Set<string>();
    const ambiguous = new Set<string>();
    for (const widget of widgets) {
        const id = widget.WidgetId.trim().toLowerCase();
        if (ids.has(id)) ambiguous.add(id);
        ids.add(id);
    }
    return widgets.filter(widget => widget.WidgetId.trim() && !ambiguous.has(widget.WidgetId.trim().toLowerCase())
        && (widget.ApprovalStatus === 'Approved' || (widget.Kind === 'compiled-angular' && widget.ApprovalStatus === undefined))
        && !HasRequiredPropsWithoutDefaults(widget));
}

function validOffset(value: unknown): value is number {
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

async function inspect(host: DashboardSectionHost, args: Parameters, read: ReadCurrent): Promise<SectionResult> {
    const { offset = 0, includeCatalog = false, catalogOffset = 0 } = args;
    if (!validOffset(offset) || !validOffset(catalogOffset) || typeof includeCatalog !== 'boolean'
        || (!includeCatalog && args.catalogOffset !== undefined)) return failure('Invalid paging or catalog parameters.');
    const widgets = includeCatalog ? await host.Catalog() : [];
    const state = read();
    if (!state) return unavailable();
    const items = ListLayerPlacements(state.CardGrid, state.Target, state.RoleID);
    const catalog = usableWidgets(widgets);
    if ((offset && offset >= items.length) || (catalogOffset && catalogOffset >= catalog.length)) {
        return failure('Offset outside the current list.');
    }
    const sections = items.slice(offset, offset + PAGE_SIZE).map((item, index) => ({
        placementId: item.PlacementId, title: item.Title, position: offset + index + 1, locked: item.Locked,
    }));
    return {
        Success: true,
        Data: {
            dashboardId: state.DashboardID, name: state.Name, target: state.Target, roleId: state.RoleID, editing: state.Editing,
            sections, nextOffset: offset + PAGE_SIZE < items.length ? offset + PAGE_SIZE : null,
            ...(includeCatalog ? {
                catalog: catalog.slice(catalogOffset, catalogOffset + PAGE_SIZE).map(w => ({ widgetId: w.WidgetId, title: w.Title })),
                nextCatalogOffset: catalogOffset + PAGE_SIZE < catalog.length ? catalogOffset + PAGE_SIZE : null,
            } : {}),
        },
    };
}

interface DraftChange {
    grid: CardGridLayoutConfig;
    placementId: string;
}

/** Validate before opening edit mode, then apply against the host's actual draft, never a stale snapshot. */
function edit(host: DashboardSectionHost, read: ReadCurrent, prepare: (state: DashboardSectionState) => DraftChange | SectionResult): SectionResult {
    const current = read();
    if (!current) return unavailable();
    let change = prepare(current);
    if ('Success' in change) return change;
    if (!current.Editing) {
        if (!read() || !host.BeginEdit()) return unavailable();
        const draft = read();
        if (!draft?.Editing) return unavailable();
        change = prepare(draft);
        if ('Success' in change) return change;
    }
    if (!read()?.Editing) return unavailable();
    host.Commit(change.grid);
    return { Success: true, Data: { placementId: change.placementId, saved: false } };
}

async function add(host: DashboardSectionHost, args: Parameters, read: ReadCurrent): Promise<SectionResult> {
    const { widgetId } = args;
    if (typeof widgetId !== 'string' || !widgetId.trim()) return failure('Provide a catalog widgetId.');
    const catalog = await host.Catalog();
    if (!read()) return unavailable();
    const widget = usableWidgets(catalog).find(w => w.WidgetId === widgetId);
    if (!widget) return failure('Widget ID unavailable or ambiguous. Check the catalog.');
    return edit(host, read, state => {
        const next = AddWidgetToBaseLayout(state.CardGrid, state.Target, state.RoleID, widget);
        return next.Placement ? { grid: next.CardGrid, placementId: next.Placement.placementId } : failure('Cannot add this widget.');
    });
}

function move(host: DashboardSectionHost, args: Parameters, read: ReadCurrent): SectionResult {
    const { placementId, position } = args;
    if (typeof placementId !== 'string' || !placementId.trim() || !validOffset(position) || position < 1) {
        return failure('Provide a placementId and one-based position.');
    }
    return edit(host, read, state => {
        const items = ListLayerPlacements(state.CardGrid, state.Target, state.RoleID);
        const ids = items.map(item => item.PlacementId);
        const from = ids.indexOf(placementId);
        const to = position - 1;
        if (from < 0 || to >= ids.length || new Set(ids).size !== ids.length) return failure('Invalid placement or position.');
        if (items.slice(Math.min(from, to), Math.max(from, to) + 1).some(item => item.Locked)) {
            return failure('Cannot move or displace a locked section.');
        }
        if (from === to) return { Success: true, Data: { placementId, changed: false } };
        ids.splice(from, 1);
        ids.splice(to, 0, placementId);
        return { grid: ReorderBasePlacements(state.CardGrid, state.Target, state.RoleID, ids), placementId };
    });
}
