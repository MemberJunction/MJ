import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

type RunViewParams = { EntityName: string };
type RunViewResult = { Success: boolean; Results?: unknown[] };

const state = vi.hoisted(() => ({
    entities: [] as Array<Record<string, unknown>>,
    queries: [] as Array<Record<string, unknown>>,
    dashboard: undefined as unknown,
    userSettings: new Map<string, string>(),
    runView: (_p: { EntityName: string }): { Success: boolean; Results?: unknown[] } => ({ Success: true, Results: [] }),
}));

vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();
    class Metadata {
        CurrentUser = { ID: 'user-1' };
        get Entities() {
            return state.entities;
        }
        /** The provider's deprecated query list stays empty: queries come from the QueryEngine. */
        get Queries() {
            return [];
        }
        EntityByName(name: string) {
            return state.entities.find((e) => String(e.Name).toLowerCase() === name.toLowerCase());
        }
        async GetEntityObject() {
            return state.dashboard;
        }
    }
    class RunView {
        async RunView(params: RunViewParams): Promise<RunViewResult> {
            return state.runView(params);
        }
    }
    class RunQuery {}
    class CompositeKey {
        static FromID(id: string) {
            return { id };
        }
        static FromURLSegment(_entity: unknown, id: string) {
            return { id };
        }
        /** Mirrors the real contract: a bare value for a single-column key, `F1|v1||F2|v2` otherwise. */
        static FromEntityRecord(entity: { PrimaryKeys: Array<{ Name: string }> }, record: Record<string, unknown>) {
            const pairs = entity.PrimaryKeys.map((pk) => ({ FieldName: pk.Name, Value: String(record[pk.Name] ?? '') }));
            return {
                ToCompactURLSegment: () =>
                    pairs.length === 1 ? pairs[0].Value : pairs.map((p) => `${p.FieldName}|${p.Value}`).join('||'),
            };
        }
    }
    return { ...actual, Metadata, RunView, RunQuery, CompositeKey };
});

vi.mock('@memberjunction/core-entities', () => ({
    QueryEngine: {
        Instance: {
            get Queries() {
                return state.queries;
            },
            get ApprovedQueries() {
                return state.queries.filter((q) => q.Status === 'Approved');
            },
        },
    },
    UserInfoEngine: {
        Instance: {
            Config: async () => undefined,
            GetSetting: (key: string) => state.userSettings.get(key),
            SetSetting: async (key: string, value: string) => {
                state.userSettings.set(key, value);
                return true;
            },
        },
    },
}));

import { BuildCardGridOverridesStorageKey, BuildDashboardConfig } from '@memberjunction/dashboards-core';

import {
    LoadEntities,
    EntityCount,
    LoadQueries,
    QueryCount,
    LoadDashboard,
    LoadDashboards,
    LoadEntityRecords,
    LoadRecordDetail,
} from '@/data/services/explorer';

beforeEach(() => {
    state.entities = [];
    state.queries = [];
    state.dashboard = undefined;
    state.userSettings.clear();
    state.runView = () => ({ Success: true, Results: [] });
});

describe('LoadEntities', () => {
    beforeEach(() => {
        state.entities = [
            { Name: 'Zebra', DisplayName: 'Zebra', SchemaName: 'app', Description: 'z', AllowUserSearchAPI: true },
            { Name: 'Apple', DisplayName: 'Apple', SchemaName: 'app', Description: null, AllowUserSearchAPI: true },
            { Name: 'Hidden', DisplayName: 'Hidden', SchemaName: 'app', AllowUserSearchAPI: false },
            { Name: '__System', DisplayName: 'Sys', SchemaName: '__mj', AllowUserSearchAPI: true },
        ];
    });

    it('excludes non-searchable and internal entities, sorted by display name', () => {
        const list = LoadEntities();
        expect(list.map((e) => e.name)).toEqual(['Apple', 'Zebra']);
    });

    it('falls back displayName to the entity name and normalizes description to null', () => {
        const apple = LoadEntities().find((e) => e.name === 'Apple');
        expect(apple?.displayName).toBe('Apple');
        expect(apple?.description).toBeNull();
    });

    it('EntityCount counts all entities (unfiltered)', () => {
        expect(EntityCount()).toBe(4);
    });
});

describe('LoadQueries', () => {
    beforeEach(() => {
        state.queries = [
            {
                ID: 'q1', Name: 'Beta', Description: null, Status: 'Approved', CategoryEntity: { Name: 'Cat' },
                QueryParameters: [{ Name: 'region', IsRequired: true, DefaultValue: null }],
            },
            {
                ID: 'q2', Name: 'Alpha', Description: 'a', Status: 'Approved', CategoryEntity: undefined,
                QueryParameters: [{ Name: 'year', IsRequired: true, DefaultValue: '2026' }, { Name: 'top', IsRequired: false, DefaultValue: null }],
            },
            { ID: 'q3', Name: 'Draft', Description: null, Status: 'Pending', CategoryEntity: undefined, QueryParameters: [] },
        ];
    });

    it('returns only Approved queries, sorted by name', () => {
        const list = LoadQueries();
        expect(list.map((q) => q.name)).toEqual(['Alpha', 'Beta']);
    });

    it('resolves category name from CategoryEntity (or null)', () => {
        const byName = new Map(LoadQueries().map((q) => [q.name, q]));
        expect(byName.get('Beta')?.category).toBe('Cat');
        expect(byName.get('Alpha')?.category).toBeNull();
    });

    it('flags a query that needs a parameter with no default, and not one whose required parameter has a default', () => {
        const byName = new Map(LoadQueries().map((q) => [q.name, q]));
        expect(byName.get('Beta')?.requiresParameters).toBe(true);
        expect(byName.get('Alpha')?.requiresParameters).toBe(false);
    });

    it('QueryCount counts only Approved queries', () => {
        expect(QueryCount()).toBe(2);
    });
});

describe('LoadDashboard', () => {
    function dashboardEntity(uiConfig: string): unknown {
        return {
            ID: 'd1',
            Name: 'My Dashboard',
            Description: 'desc',
            UIConfigDetails: uiConfig,
            Load: async () => true,
        };
    }

    const goldenLayout = JSON.stringify({
        layout: {
            root: {
                type: 'row',
                content: [
                    { type: 'component', componentState: { id: 'p1', title: 'My View', partTypeId: 'pt1', config: { type: 'View' } } },
                    { type: 'component', componentState: { id: 'p2', partTypeId: 'pt2', config: {} } },
                ],
            },
        },
    });

    it('parses layout panels into typed, renderable parts', async () => {
        state.dashboard = dashboardEntity(goldenLayout);
        state.runView = (p) =>
            p.EntityName === 'MJ: Dashboard Part Types'
                ? { Success: true, Results: [{ ID: 'pt1', Name: 'View' }, { ID: 'pt2', Name: 'Query' }] }
                : { Success: true, Results: [] };

        const dash = await LoadDashboard('d1');
        expect(dash?.Parts).toHaveLength(2);
        expect(dash?.Parts.map((p) => p.kind)).toEqual(['view', 'query']);
        // Title comes from the panel, else the resolved type name.
        expect(dash?.Parts[0].title).toBe('My View');
        expect(dash?.Parts[1].title).toBe('Query');
        // 'view' is not natively mobile-renderable -> counted as desktop-only.
        expect(dash?.DesktopOnlyCount).toBe(1);
    });

    it('returns empty parts for malformed UIConfigDetails JSON', async () => {
        state.dashboard = dashboardEntity('{ this is not json');
        const dash = await LoadDashboard('d1');
        expect(dash?.Parts).toEqual([]);
        expect(dash?.DesktopOnlyCount).toBe(0);
    });

    it('returns empty parts for empty UIConfigDetails', async () => {
        state.dashboard = dashboardEntity('');
        const dash = await LoadDashboard('d1');
        expect(dash?.Parts).toEqual([]);
    });

    it('returns null when the dashboard fails to load', async () => {
        state.dashboard = { ID: 'd1', Name: 'x', Description: null, UIConfigDetails: '', Load: async () => false };
        expect(await LoadDashboard('d1')).toBeNull();
    });

    it('P1-4: loads and applies UserInfoEngine Card Grid UserOverrides (hiding placements & applying overrides)', async () => {
        const uiConfig = BuildDashboardConfig(
            [
                { Title: 'Panel 1', QueryID: 'q-1', PlacementID: 'p-1' },
                { Title: 'Panel 2', QueryID: 'q-2', PlacementID: 'p-2' },
            ],
            { LayoutMode: 'card-grid' },
        );
        const key = BuildCardGridOverridesStorageKey('d1');
        expect(key).toBeTruthy();
        if (key) {
            state.userSettings.set(
                key,
                JSON.stringify({
                    placements: {
                        'p-1': { placementId: 'p-1', hidden: true },
                        'p-2': { placementId: 'p-2', title: 'Renamed By User', colSpan: 8 },
                    },
                }),
            );
        }
        state.dashboard = dashboardEntity(uiConfig);

        const loaded = await LoadDashboard('d1');
        expect(loaded?.Parts).toHaveLength(1);
        expect(loaded?.Parts[0].PlacementId).toBe('p-2');
        expect(loaded?.Parts[0].title).toBe('Renamed By User');
        expect(loaded?.Parts[0].ColSpan).toBe(8);
    });
});

describe('LoadEntityRecords — card subtitle rendering of normalized date cells', () => {
    // Simple-read date columns arrive as real Date objects (normalized by
    // @memberjunction/core). Subtitles must render them readably instead of
    // falling through to String(v), which prints the verbose Date.toString().
    const orderEntity = {
        Name: 'Test Orders',
        Fields: [
            { Name: 'ID', IsPrimaryKey: true, DefaultInView: false, Type: 'uniqueidentifier' },
            { Name: 'Name', IsPrimaryKey: false, DefaultInView: true, Type: 'nvarchar' },
            { Name: 'OrderDate', IsPrimaryKey: false, DefaultInView: true, Type: 'datetime' },
        ],
        PrimaryKeys: [{ Name: 'ID' }],
        FirstPrimaryKey: { Name: 'ID' },
        NameField: { Name: 'Name' },
    };

    beforeEach(() => {
        state.entities = [orderEntity as unknown as Record<string, unknown>];
    });

    it('renders a Date cell as a locale date, not Date.toString()', async () => {
        const orderDate = new Date('2026-08-01T00:00:00.000Z');
        state.runView = () => ({
            Success: true,
            Results: [{ ID: 'r1', Name: 'Order One', OrderDate: orderDate }],
        });

        const load = await LoadEntityRecords('Test Orders');

        expect(load?.Rows[0].subtitle).toBe(orderDate.toLocaleDateString());
        expect(load?.Rows[0].subtitle).not.toContain('GMT');
    });

    it('renders a string cell unchanged (pre-normalization rows keep working)', async () => {
        state.runView = () => ({
            Success: true,
            Results: [{ ID: 'r1', Name: 'Order One', OrderDate: '2026-08-01T00:00:00.000Z' }],
        });

        const load = await LoadEntityRecords('Test Orders');

        expect(load?.Rows[0].subtitle).toBe('2026-08-01T00:00:00.000Z');
    });

    it('omits null and empty cells from the subtitle', async () => {
        state.runView = () => ({
            Success: true,
            Results: [{ ID: 'r1', Name: 'Order One', OrderDate: null }],
        });

        const load = await LoadEntityRecords('Test Orders');

        expect(load?.Rows[0].subtitle).toBe('');
    });
});

describe('date-only (SQL `date`) cells read as their stored day', () => {
    // A calendar day arrives as UTC midnight. TZ is pinned west of Greenwich, where a device-zone
    // formatter reads it as the previous day; at UTC it lands right by accident.
    const originalTZ = process.env.TZ;
    beforeEach(() => {
        process.env.TZ = 'America/Chicago';
        state.entities = [invoiceEntity as unknown as Record<string, unknown>];
    });
    afterEach(() => {
        process.env.TZ = originalTZ;
    });

    const invoiceEntity = {
        Name: 'Test Invoices',
        Fields: [
            { Name: 'ID', IsPrimaryKey: true, DefaultInView: false, Type: 'uniqueidentifier' },
            { Name: 'Name', IsPrimaryKey: false, DefaultInView: true, Type: 'nvarchar', IsNameField: true },
            { Name: 'DueDate', IsPrimaryKey: false, DefaultInView: true, Type: 'date', DisplayName: 'Due Date' },
            { Name: 'ApprovedAt', IsPrimaryKey: false, DefaultInView: true, Type: 'datetimeoffset' },
        ],
        PrimaryKeys: [{ Name: 'ID' }],
        FirstPrimaryKey: { Name: 'ID' },
        NameField: { Name: 'Name' },
    };
    const storedDay = new Date('2026-10-01T00:00:00.000Z');
    const instant = new Date('2026-10-01T02:30:00.000Z');

    it('shows a date-only card subtitle cell as its stored day, a timestamp in the device zone', async () => {
        state.runView = () => ({
            Success: true,
            Results: [{ ID: 'r1', Name: 'Invoice One', DueDate: storedDay, ApprovedAt: instant }],
        });

        const load = await LoadEntityRecords('Test Invoices');

        expect(load?.Rows[0].subtitle).toBe(`${storedDay.toLocaleDateString(undefined, { timeZone: 'UTC' })} · ${instant.toLocaleDateString()}`);
        // The device-zone rendering is the previous day here; the stored day is not.
        expect(storedDay.toLocaleDateString()).not.toBe(storedDay.toLocaleDateString(undefined, { timeZone: 'UTC' }));
    });

    it('shows a date-only field in the record detail as its stored day', async () => {
        const values: Record<string, unknown> = { ID: 'r1', Name: 'Invoice One', DueDate: storedDay, ApprovedAt: instant };
        state.dashboard = { InnerLoad: async () => true, Get: (name: string) => values[name] };

        const detail = await LoadRecordDetail('Test Invoices', 'r1');

        const byKey = new Map(detail?.fields.map((f) => [f.key, f.value]));
        expect(byKey.get('DueDate')).toBe(storedDay.toLocaleDateString(undefined, { timeZone: 'UTC' }));
        expect(byKey.get('ApprovedAt')).toBe(instant.toLocaleDateString());
    });
});

describe('LoadDashboards', () => {
    it('asks for the entity by its real, MJ-prefixed name', async () => {
        // The unprefixed name does not resolve in metadata, and `RunView` reports that by returning
        // `Success: false` rather than throwing — which this function turns into an empty list. The
        // visible symptom was "Dashboards · 0 available" on a deployment that had dashboards, with
        // nothing in the UI to suggest a failure had happened at all.
        const asked: string[] = [];
        state.runView = (p) => {
            asked.push(p.EntityName);
            return { Success: true, Results: [{ ID: 'd1', Name: 'Ops', Description: null }] };
        };
        const dashboards = await LoadDashboards();
        expect(asked).toEqual(['MJ: Dashboards']);
        expect(dashboards).toEqual([{ id: 'd1', name: 'Ops', description: null }]);
    });

    it('returns an empty list rather than throwing when the query fails', async () => {
        state.runView = () => ({ Success: false, Results: [] });
        expect(await LoadDashboards()).toEqual([]);
    });
});

describe('LoadEntityRecords — ViewerQueryPlanner pagination & FieldFormatterCore formatting', () => {
    const dealEntity = {
        Name: 'Test Deals',
        Fields: [
            { Name: 'ID', IsPrimaryKey: true, DefaultInView: false, Type: 'uniqueidentifier' },
            { Name: 'Name', IsPrimaryKey: false, DefaultInView: true, Type: 'nvarchar' },
            { Name: 'Amount', IsPrimaryKey: false, DefaultInView: true, Type: 'money' },
            { Name: 'IsWon', IsPrimaryKey: false, DefaultInView: true, Type: 'bit' },
        ],
        PrimaryKeys: [{ Name: 'ID', Type: 'uniqueidentifier' }],
        FirstPrimaryKey: { Name: 'ID', Type: 'uniqueidentifier' },
        NameField: { Name: 'Name' },
    };

    beforeEach(() => {
        state.entities = [dealEntity as unknown as Record<string, unknown>];
    });

    it('formats currency and boolean fields via FieldFormatterCore and computes pagination cursors', async () => {
        const captured: Array<Record<string, unknown>> = [];
        state.runView = (p) => {
            captured.push(p as unknown as Record<string, unknown>);
            return {
                Success: true,
                Results: [
                    { ID: 'd1', Name: 'Northstar Renewal', Amount: 25000, IsWon: true },
                    { ID: 'd2', Name: 'Contoso Expansion', Amount: 12000, IsWon: false },
                ],
            };
        };

        const page1 = await LoadEntityRecords('Test Deals', { PageSize: 2, StartRow: 0, UserSearchString: 'North' });
        expect(page1).not.toBeNull();
        expect(captured[0]).toMatchObject({
            EntityName: 'Test Deals',
            ResultType: 'simple',
            MaxRows: 2,
            StartRow: 0,
            UserSearchString: 'North',
            SkipTotalRowCount: true,
        });
        expect(page1?.Rows[0].subtitle).toContain('$25,000');
        expect(page1?.Rows[0].subtitle).toContain('Yes');
        expect(page1?.Rows[1].subtitle).toContain('No');
        expect(page1?.HasMore).toBe(true);
        expect(page1?.NextStartRow).toBe(2);
        expect(page1?.CountFingerprint).toContain('Test Deals');

        const page2 = await LoadEntityRecords('Test Deals', {
            PageSize: 2,
            StartRow: page1!.NextStartRow,
            UserSearchString: 'North',
            PreviousCountFingerprint: page1!.CountFingerprint,
            PreviousTotalRowCount: 3,
        });
        expect(captured[1]).toMatchObject({ StartRow: 2, MaxRows: 2 });
        expect(page2?.TotalRowCount).toBe(3);
    });

    it('does not request a record-name template column withheld from the current user', async () => {
        // The template column (D-11) is withheld through the effective denied set only, as a real
        // template entity reports it for a user who may not read a value the template reaches.
        state.entities = [{
            ...dealEntity,
            Fields: [...dealEntity.Fields, { Name: 'RecordName', IsPrimaryKey: false, DefaultInView: true, Type: 'nvarchar' }],
            GetEffectiveDeniedReadFields: () => new Set(['recordname']),
        } as unknown as Record<string, unknown>];
        const captured: Array<{ Fields?: string[] }> = [];
        state.runView = (p) => {
            captured.push(p as unknown as { Fields?: string[] });
            return { Success: true, Results: [] };
        };

        await LoadEntityRecords('Test Deals', { PageSize: 2, StartRow: 0 });

        expect(captured[0].Fields).toContain('ID');
        expect(captured[0].Fields).not.toContain('RecordName');
    });
});
