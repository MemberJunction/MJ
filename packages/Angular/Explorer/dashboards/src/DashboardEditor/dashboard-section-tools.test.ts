import '@angular/compiler';
import { describe, expect, it, vi } from 'vitest';
import type { CardGridLayoutConfig, WidgetDiscoveryMetadata } from '@memberjunction/ng-dashboard-viewer';
import { BuildDashboardSectionTools, type DashboardSectionHost, type DashboardSectionState } from './dashboard-section-tools';

const dashboardId = '11111111-1111-1111-1111-111111111111';
const roleId = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const widget: WidgetDiscoveryMetadata = {
    WidgetId: 'team/activity', Title: 'Activity', Name: 'InternalActivity', ApprovalStatus: 'Approved',
    Kind: 'runtime-spec', SupportedSurfaces: ['dashboard'],
};
const scope = { dashboardId, target: 'global' };
const add = { ...scope, widgetId: widget.WidgetId };
const move = { ...scope, placementId: 'p2', position: 1 };
const writable = { ReadOnly: false };

function placement(order: number) {
    return {
        placementId: 'p' + order, title: 'Tile ' + order, order, locked: order === 3,
        widgetRef: { componentName: 'InternalComponent' }, colSpan: 6, rowSpan: 1, config: { props: { value: 'secret' } },
    };
}

function setup() {
    const state: DashboardSectionState = {
        DashboardID: dashboardId, Name: 'Dashboard', Target: 'global', RoleID: null, Editing: false,
        CardGrid: {
            globalLayout: { placements: [2, 1, 3, 4].map(placement) },
            roleLayouts: [{ roleId, priority: 1, placements: [placement(5)] }],
        },
    };
    const host = {
        Read: vi.fn((): DashboardSectionState | null => state),
        BeginEdit: vi.fn(() => { state.Editing = true; return true; }),
        Catalog: vi.fn(async (): Promise<readonly WidgetDiscoveryMetadata[]> => [widget]),
        Commit: vi.fn((grid: CardGridLayoutConfig) => { state.CardGrid = grid; }),
    } satisfies DashboardSectionHost;
    const tools = BuildDashboardSectionTools(host);
    const inspect = tools.find(t => t.Name === 'GetDashboardSections')!.Handler;
    const append = tools.find(t => t.Name === 'AddDashboardSection')!.Handler;
    const reorder = tools.find(t => t.Name === 'MoveDashboardSection')!.Handler;
    return { host, state, inspect, append, reorder };
}

describe('BuildDashboardSectionTools', () => {
    it('registers nothing without eligibility and rejects retained handlers after navigation', async () => {
        const { host, state, inspect, append } = setup();
        host.Read.mockReturnValueOnce(null);
        expect(BuildDashboardSectionTools(host)).toEqual([]);
        state.DashboardID = '22222222-2222-2222-2222-222222222222';
        expect((await inspect({})).Success).toBe(false);
        expect((await append({ ...add, dashboardId: state.DashboardID }, writable)).Success).toBe(false);
        expect(host.Catalog).not.toHaveBeenCalled();
        expect(host.BeginEdit).not.toHaveBeenCalled();
    });

    it('projects only the selected layer and requested catalog fields with independent paging', async () => {
        const { state, inspect, host } = setup();
        state.CardGrid.globalLayout = { placements: Array.from({ length: 21 }, (_, i) => placement(i + 1)) };
        host.Catalog.mockResolvedValue(Array.from({ length: 22 }, (_, i) => ({ ...widget, WidgetId: 'w' + i })));
        const first = await inspect({}, { ReadOnly: true });
        expect(first.Data).toMatchObject({ ...scope, roleId: null, editing: false, nextOffset: 20 });
        expect(first.Data).not.toHaveProperty('catalog');
        expect(host.Catalog).not.toHaveBeenCalled();
        const last = await inspect({ offset: 20, includeCatalog: true, catalogOffset: 21 });
        expect(last.Data).toEqual({
            ...scope, roleId: null, name: state.Name, editing: false, nextOffset: null, nextCatalogOffset: null,
            sections: [{ placementId: 'p21', title: 'Tile 21', position: 21, locked: false }],
            catalog: [{ widgetId: 'w21', title: widget.Title }],
        });
        expect((await inspect({ offset: -1 })).Success).toBe(false);
        expect((await inspect({ offset: 21 })).Success).toBe(false);
        expect((await inspect({ catalogOffset: 1 })).Success).toBe(false);
    });

    it('orders by display order, updates only the draft, and leaves the source untouched', async () => {
        const { host, state, inspect, reorder } = setup();
        const original = state.CardGrid;
        expect((await reorder(move, writable)).Success).toBe(true);
        expect((await inspect({})).Data?.sections).toEqual([2, 1, 3, 4].map((id, i) => ({
            placementId: 'p' + id, title: 'Tile ' + id, position: i + 1, locked: id === 3,
        })));
        expect(original.globalLayout?.placements[0].order).toBe(2);
        expect(host.BeginEdit).toHaveBeenCalledOnce();
        expect(host.Commit).toHaveBeenCalledOnce();
    });

    it('requires the exact selected role, protects other layers, and preserves existing drafts', async () => {
        const { host, state, inspect, append } = setup();
        state.Target = 'role';
        state.RoleID = roleId;
        state.Editing = true;
        const args = { ...add, target: 'role' };
        expect((await append(args, writable)).Success).toBe(false);
        expect((await append({ ...args, roleId: dashboardId }, writable)).Success).toBe(false);
        expect((await append({ ...args, roleId: roleId.toUpperCase() }, writable)).Success).toBe(true);
        expect((await inspect({})).Data?.sections).toHaveLength(2);
        expect(state.CardGrid.globalLayout?.placements).toHaveLength(4);
        expect(host.BeginEdit).not.toHaveBeenCalled();
        expect(host.Commit).toHaveBeenCalledOnce();
    });

    it('rejects locked or displaced sections, malformed positions, spoofed inputs, and configuration injection before edit', async () => {
        const { host, append, reorder } = setup();
        for (const args of [
            { ...move, placementId: 'p3' }, { ...move, position: 4 }, { ...move, placementId: 'missing' },
            ...[0, 5, -1, 1.5, '1', NaN].map(position => ({ ...move, position })),
        ]) expect((await reorder(args, writable)).Success).toBe(false);
        for (const args of [
            { ...add, roleId }, { ...add, dashboardId: roleId }, { ...add, config: {} }, { ...add, ReadOnly: false },
            { ...add, ['__proto__']: {} }, { ...add, widgetId: ['team/activity'] }, { ...add, widgetId: 'Activity' },
        ]) expect((await append(args, writable)).Success).toBe(false);
        expect(host.BeginEdit).not.toHaveBeenCalled();
        expect(host.Commit).not.toHaveBeenCalled();
    });

    it('rejects duplicate widget IDs and widgets requiring configuration even if returned by the host', async () => {
        const { host, append, inspect } = setup();
        host.Catalog.mockResolvedValue([
            widget, { ...widget, WidgetId: widget.WidgetId.toUpperCase() },
            { ...widget, WidgetId: 'unapproved', ApprovalStatus: undefined },
            { ...widget, WidgetId: 'configurable', Properties: [
                { name: 'url', description: 'URL', type: 'string', required: true },
            ] },
        ]);
        expect((await inspect({ includeCatalog: true })).Data?.catalog).toEqual([]);
        expect((await append(add, writable)).Success).toBe(false);
        expect((await append({ ...add, widgetId: 'configurable' }, writable)).Success).toBe(false);
        expect(host.BeginEdit).not.toHaveBeenCalled();
    });

    it('checks read-only grants at dispatch and after asynchronous discovery', async () => {
        const { host, append, reorder } = setup();
        expect((await append(add, { ReadOnly: true })).Success).toBe(false);
        expect((await reorder(move, { ReadOnly: true })).Success).toBe(false);
        expect(host.Catalog).not.toHaveBeenCalled();
        const grant = { ReadOnly: false };
        host.Catalog.mockImplementationOnce(async () => { grant.ReadOnly = true; return [widget]; });
        expect((await append(add, grant)).Success).toBe(false);
        expect(host.BeginEdit).not.toHaveBeenCalled();
        expect(host.Commit).not.toHaveBeenCalled();
    });

    it('rejects stale targets across discovery, queued calls and entering edit mode', async () => {
        const { host, state, append, reorder } = setup();
        host.Catalog.mockImplementationOnce(async () => {
            state.Target = 'role';
            state.RoleID = roleId;
            return [widget];
        });
        const results = await Promise.all([append(add, writable), reorder(move, writable)]);
        expect(results.map(r => r.Success)).toEqual([false, false]);
        expect(host.BeginEdit).not.toHaveBeenCalled();
        host.BeginEdit.mockImplementationOnce(() => { host.Read.mockReturnValue(null); return true; });
        expect((await append({ ...add, target: 'role', roleId }, writable)).Success).toBe(false);
        expect(host.Commit).not.toHaveBeenCalled();
    });

    it('serializes concurrent edits and inspections and recovers from a catalog error', async () => {
        const { host, append, inspect } = setup();
        host.Catalog.mockRejectedValueOnce(new Error('private error'));
        const [failure, first, second, snapshot] = await Promise.all([
            append(add, writable), append(add, writable), append(add, writable), inspect({}),
        ]);
        expect(failure.Success).toBe(false);
        expect(failure.ErrorMessage).not.toContain('private error');
        expect(first.Success && second.Success).toBe(true);
        expect(first.Data?.placementId).not.toBe(second.Data?.placementId);
        expect(snapshot.Data?.sections).toHaveLength(6);
        expect(host.BeginEdit).toHaveBeenCalledOnce();
        expect(host.Commit).toHaveBeenCalledTimes(2);
    });
});
