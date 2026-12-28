import { describe, it, expect, vi } from 'vitest';
import type { ChangeDetectorRef, ElementRef, NgZone } from '@angular/core';
import { EntityInfo, RunView } from '@memberjunction/core';
import type { IMetadataProvider, RunViewParams } from '@memberjunction/core';
import { type CompositeFilterDescriptor } from '@memberjunction/core';
import { EntityDataGridComponent } from '../lib/entity-data-grid/entity-data-grid.component';
import { BuildFilterFields, CollectFilterFieldNames } from '../lib/utils/filter-fields.util';
import {
  BuildUserFilterWhereClause,
  ComposeExtraFilter,
  RemoveTopLevelCondition,
  SanitizeUserFilter,
  UserFilterChips
} from '../lib/utils/user-filter.util';

/**
 * #3998 — a user filter on the entity data grid, always inside the host's scope.
 */

function makeEntity(): EntityInfo {
  return new EntityInfo({
    ID: 'E0000007-0000-0000-0000-000000000001',
    Name: 'MJ: Sample Orders',
    Status: 'Active',
    BaseTable: 'SampleOrder',
    BaseView: 'vwSampleOrders',
    Fields: [
      { ID: 'F1', Name: 'ID', Type: 'uniqueidentifier', SQLFullType: 'uniqueidentifier', AllowsNull: false, IsPrimaryKey: true },
      { ID: 'F2', Name: 'CustomerName', DisplayName: 'Customer', Type: 'nvarchar', Length: 100, AllowsNull: false },
      { ID: 'F3', Name: 'Quantity', Type: 'int', AllowsNull: false },
      { ID: 'F4', Name: 'IsRush', Type: 'bit', AllowsNull: false },
      { ID: 'F5', Name: 'Status', Type: 'nvarchar', Length: 20, AllowsNull: false, ValueListType: 'List',
        EntityFieldValues: [{ ID: 'V1', EntityFieldID: 'F5', Value: 'Open', Sequence: 1 }, { ID: 'V2', EntityFieldID: 'F5', Value: 'Closed', Sequence: 2 }] },
      { ID: 'F6', Name: 'AccountID', Type: 'uniqueidentifier', SQLFullType: 'uniqueidentifier', AllowsNull: true, RelatedEntity: 'MJ: Sample Accounts' },
      { ID: 'F7', Name: '__mj_CreatedAt', Type: 'datetimeoffset', AllowsNull: false },
    ],
  });
}

const STATUS_OPEN: CompositeFilterDescriptor = { logic: 'and', filters: [{ field: 'Status', operator: 'eq', value: 'Open' }] };

describe('BuildFilterFields (shared with the view config panel)', () => {
  it('offers typed fields, pick-lists and lookups, and hides system fields in standard mode', () => {
    const fields = BuildFilterFields(makeEntity(), new Set());
    expect(fields.map(f => [f.name, f.type])).toEqual([
      ['ID', 'string'],
      ['CustomerName', 'string'],
      ['Quantity', 'number'],
      ['IsRush', 'boolean'],
      ['Status', 'string'],
      ['AccountID', 'lookup'],
    ]);
    expect(fields.find(f => f.name === 'Status')?.valueList).toEqual([{ value: 'Open', label: 'Open' }, { value: 'Closed', label: 'Closed' }]);
    expect(fields.find(f => f.name === 'CustomerName')?.displayName).toBe('Customer');
    expect(fields.every(f => f.sqlType === undefined)).toBe(true);
  });

  it('shows a system field the filter already uses, and every field with SQL types in advanced mode', () => {
    const used = CollectFilterFieldNames({ logic: 'and', filters: [{ logic: 'or', filters: [{ field: '__mj_CreatedAt', operator: 'gt', value: '2026-01-01' }] }] });
    expect(BuildFilterFields(makeEntity(), used).some(f => f.name === '__mj_CreatedAt')).toBe(true);
    const advanced = BuildFilterFields(makeEntity(), new Set(), true);
    expect(advanced.find(f => f.name === '__mj_CreatedAt')?.type).toBe('date');
    expect(advanced.find(f => f.name === 'Quantity')?.sqlType).toBe('int');
  });
});

describe('user filter compilation', () => {
  it('composes host and user filters, never replacing the host', () => {
    expect(ComposeExtraFilter('AccountID = \'A1\'', '[Status] = \'Open\'')).toBe('(AccountID = \'A1\') AND ([Status] = \'Open\')');
    expect(ComposeExtraFilter(undefined, '[Status] = \'Open\'')).toBe('[Status] = \'Open\'');
    expect(ComposeExtraFilter('AccountID = \'A1\'', '')).toBe('AccountID = \'A1\'');
    expect(ComposeExtraFilter('  ', null)).toBeUndefined();
  });

  it('compiles with the saved-view compiler and escapes quotes in values', () => {
    const where = BuildUserFilterWhereClause(
      { logic: 'and', filters: [{ field: 'CustomerName', operator: 'contains', value: "O'Neil" }] },
      makeEntity()
    );
    expect(where).toBe("([CustomerName] LIKE '%O''Neil%')");
  });

  it('drops unknown fields, empty values and non-numeric values for numeric fields', () => {
    const safe = SanitizeUserFilter({
      logic: 'and',
      filters: [
        { field: 'Nope', operator: 'eq', value: 'x' },
        { field: 'CustomerName', operator: 'eq', value: '' },
        { field: 'Quantity', operator: 'gt', value: '5; DROP TABLE x' },
        { field: 'Quantity', operator: 'gte', value: '3' },
        { field: 'Status', operator: 'isnull', value: null },
      ],
    }, makeEntity());
    expect(safe).toEqual({
      logic: 'and',
      filters: [
        { field: 'Quantity', operator: 'gte', value: 3 },
        { field: 'Status', operator: 'isnull', value: null },
      ],
    });
    expect(SanitizeUserFilter({ logic: 'and', filters: [{ field: 'Nope', operator: 'eq', value: 'x' }] }, makeEntity())).toBeNull();
  });

  it('builds one chip per top-level condition and removes by index', () => {
    const filter: CompositeFilterDescriptor = {
      logic: 'and',
      filters: [
        { field: 'Status', operator: 'eq', value: 'Open' },
        { logic: 'or', filters: [{ field: 'IsRush', operator: 'eq', value: true }, { field: 'Quantity', operator: 'gt', value: 10 }] },
      ],
    };
    const chips = UserFilterChips(filter, BuildFilterFields(makeEntity(), new Set()));
    expect(chips).toEqual([
      { key: '0', label: 'Status', value: 'equals Open' },
      { key: '1', label: 'Group', value: '2 conditions (OR)' },
    ]);
    expect(RemoveTopLevelCondition(filter, 0)?.filters.length).toBe(1);
    expect(RemoveTopLevelCondition(STATUS_OPEN, 0)).toBeNull();
  });

  it('resolves relative dates on date fields instead of stringifying to [object Object]', () => {
    const now = new Date('2026-06-15T12:00:00.000Z');
    const entity = makeEntity();
    const where = BuildUserFilterWhereClause(
      {
        logic: 'and',
        filters: [
          { field: '__mj_CreatedAt', operator: 'gte', value: { relative: 'last', amount: 30, unit: 'days' } },
        ],
      },
      entity,
      now
    );
    expect(where).not.toContain('[object Object]');
    expect(where).toContain('[__mj_CreatedAt] >=');
    expect(where).toContain('2026-05-16');

    // Relative date on a non-date field or arbitrary unrecognized object is safely dropped.
    expect(
      SanitizeUserFilter(
        {
          logic: 'and',
          filters: [
            { field: 'CustomerName', operator: 'eq', value: { relative: 'last', amount: 7, unit: 'days' } },
            { field: 'CustomerName', operator: 'eq', value: { arbitrary: 'payload' } as unknown as string },
          ],
        },
        entity,
        now
      )
    ).toBeNull();

    // Chips format relative dates human-readably.
    const chips = UserFilterChips(
      {
        logic: 'and',
        filters: [
          { field: '__mj_CreatedAt', operator: 'gte', value: { relative: 'last', amount: 30, unit: 'days' } },
        ],
      },
      BuildFilterFields(entity, new Set(['__mj_createdat']))
    );
    expect(chips).toEqual([{ key: '0', label: '__mj_CreatedAt', value: 'is on or after last 30 days' }]);
  });

  it('compiles between and in operators cleanly and omits dropped non-simple conditions from chips', () => {
    const entity = makeEntity();
    const where = BuildUserFilterWhereClause(
      {
        logic: 'and',
        filters: [
          { field: 'Quantity', operator: 'between', value: [5, 10] },
          { field: 'Status', operator: 'in', value: ['Open', 'Closed'] },
        ],
      },
      entity
    );
    expect(where).toContain('[Quantity] BETWEEN 5 AND 10');
    expect(where).toContain("[Status] IN ('Open', 'Closed')");

    const mixed: CompositeFilterDescriptor = {
      logic: 'and',
      filters: [
        { type: 'list', listId: 'list-1', operator: 'in' } as unknown as CompositeFilterDescriptor['filters'][number],
        { field: 'Status', operator: 'eq', value: 'Open' },
      ],
    };
    const chips = UserFilterChips(mixed, BuildFilterFields(entity, new Set()), entity);
    expect(chips).toEqual([{ key: '1', label: 'Status', value: 'equals Open' }]);
  });

  it('keeps chips and badge counts in strict parity with compiled SQL for dropped, partial, and invalid rules', () => {
    const entity = makeEntity();
    const fields = BuildFilterFields(entity, new Set(['__mj_createdat']));
    const dirty: CompositeFilterDescriptor = {
      logic: 'and',
      filters: [
        { field: 'CustomerName', operator: 'eq', value: '' },
        { field: 'Quantity', operator: 'gt', value: 'not-a-number' },
        { field: 'Quantity', operator: 'in', value: [5, 'abc'] },
        { field: 'Quantity', operator: 'between', value: [1] },
        { field: 'CustomerName', operator: 'eq', value: { relative: 'last', amount: 7, unit: 'days' } },
        { field: '__mj_CreatedAt', operator: 'gte', value: 'not-a-real-date' },
        { field: 'Status', operator: 'bogus_op' as unknown as 'eq', value: 'Open' },
        {
          logic: 'or',
          filters: [
            { field: 'Quantity', operator: 'gt', value: 'bad' },
            { field: 'Status', operator: 'eq', value: 'Closed' },
          ],
        },
      ],
    };
    const sql = BuildUserFilterWhereClause(dirty, entity);
    expect(sql).toContain('[Quantity] IN (5)');
    expect(sql).toContain("[Status] = 'Closed'");
    expect(sql).not.toContain('abc');

    const chips = UserFilterChips(dirty, fields, entity);
    expect(chips).toEqual([
      { key: '2', label: 'Quantity', value: 'is one of 5' },
      { key: '7', label: 'Group', value: '1 conditions (OR)' },
    ]);

    // Oversized IN list (>500) is dropped safely without throwing from template getters.
    const hugeIn: CompositeFilterDescriptor = {
      logic: 'and',
      filters: [{ field: 'Quantity', operator: 'in', value: Array.from({ length: 501 }, (_, i) => i) }],
    };
    expect(BuildUserFilterWhereClause(hugeIn, entity)).toBe('');
    expect(UserFilterChips(hugeIn, fields, entity)).toEqual([]);

    // Relative dates honor explicit timeZone (evening UTC vs America/Chicago).
    const twoAmUtc = new Date('2026-06-15T02:00:00.000Z');
    const chicagoWhere = BuildUserFilterWhereClause(
      { logic: 'and', filters: [{ field: '__mj_CreatedAt', operator: 'gte', value: { relative: 'last', amount: 7, unit: 'days' } }] },
      entity,
      twoAmUtc,
      'America/Chicago'
    );
    expect(chicagoWhere).toContain('2026-06-07');
  });
});

describe('EntityDataGridComponent — context-menu and agent sorts', () => {
  it('commits context-menu sort and reloads server-side even when AG Grid reports source "api"', () => {
    const { grid, internals, loads } = makeGrid({ EntityName: 'MJ: Sample Orders' });
    let appliedState: Array<{ colId: string; sort?: 'asc' | 'desc' | null; sortIndex?: number | null }> = [];
    (grid as unknown as { gridApi: unknown; _serverSideSorting: boolean })._serverSideSorting = true;
    (grid as unknown as { gridApi: unknown }).gridApi = {
      isDestroyed: () => false,
      applyColumnState: (arg: { state: typeof appliedState }) => {
        appliedState = arg.state;
        // Simulate AG Grid 35 reporting source:'api' after applyColumnState
        grid.OnAgSortChanged({ api: { getColumnState: () => appliedState }, source: 'api' } as never);
        return true;
      },
      getColumnState: () => appliedState,
    };

    const stateEvents: string[] = [];
    grid.GridStateChanged.subscribe(e => stateEvents.push(e.changeType));

    grid.OnContextMenuAction({ action: 'sort-desc', fieldName: 'Status' });

    expect((grid as unknown as { _sortState: unknown })._sortState).toEqual([{ field: 'Status', direction: 'desc', index: 0 }]);
    expect(stateEvents).toContain('sort');
    expect(loads).toHaveBeenCalledWith(true);

    // Clearing sort updates state and reloads from server too
    loads.mockClear();
    grid.OnContextMenuAction({ action: 'clear-sort', fieldName: 'Status' });
    expect((grid as unknown as { _sortState: unknown })._sortState).toEqual([]);
    expect(loads).toHaveBeenCalledWith(true);
    void internals;
  });

  it('commits agent Sort tool calls through the same helper and reloads server-side', () => {
    const { grid, loads } = makeGrid({ EntityName: 'MJ: Sample Orders' });
    let appliedState: Array<{ colId: string; sort?: 'asc' | 'desc' | null; sortIndex?: number | null }> = [];
    (grid as unknown as { gridApi: unknown; _serverSideSorting: boolean })._serverSideSorting = true;
    (grid as unknown as { gridApi: unknown }).gridApi = {
      isDestroyed: () => false,
      applyColumnState: (arg: { state: typeof appliedState }) => {
        appliedState = arg.state;
        return true;
      },
      getColumnState: () => appliedState,
    };

    const ok = (grid as unknown as { applyUserInitiatedSort(f: string, d: 'asc' | 'desc' | null): boolean }).applyUserInitiatedSort('Quantity', 'asc');
    expect(ok).toBe(true);
    expect((grid as unknown as { _sortState: unknown })._sortState).toEqual([{ field: 'Quantity', direction: 'asc', index: 0 }]);
    expect(loads).toHaveBeenCalledWith(true);
  });
});

type GridInternals = {
  _entityInfo: EntityInfo;
  _params: RunViewParams | null;
  _allowLoad: boolean;
  buildRunViewParams(): RunViewParams;
  loadData(isAutoRefresh?: boolean): Promise<void>;
};

function makeGrid(params: RunViewParams): { grid: EntityDataGridComponent; internals: GridInternals; loads: ReturnType<typeof vi.fn> } {
  const cdr = { detectChanges: () => {}, markForCheck: () => {} } as unknown as ChangeDetectorRef;
  const elementRef = { nativeElement: { querySelector: () => null } } as unknown as ElementRef;
  const ngZone = { run: (fn: () => void) => fn(), runOutsideAngular: (fn: () => void) => fn() } as unknown as NgZone;
  const grid = new EntityDataGridComponent(cdr, elementRef, {} as never, ngZone);
  grid.Provider = { CurrentUser: null } as unknown as IMetadataProvider;
  const internals = grid as unknown as GridInternals;
  internals._entityInfo = makeEntity();
  internals._params = params;
  const loads = vi.fn(async () => {});
  internals.loadData = loads;
  return { grid, internals, loads };
}

describe('EntityDataGridComponent — user filter within the host scope', () => {
  const HOST: RunViewParams = { EntityName: 'MJ: Sample Orders', ExtraFilter: "AccountID = 'A1'" };

  it('keeps the host filter alone when there is no user filter', () => {
    const { internals } = makeGrid(HOST);
    expect(internals.buildRunViewParams().ExtraFilter).toBe("AccountID = 'A1'");
  });

  it('runs (host) AND (user) and reloads when the user filter is set', async () => {
    const { grid, internals, loads } = makeGrid(HOST);
    grid.UserFilter = STATUS_OPEN;
    await Promise.resolve();
    expect(internals.buildRunViewParams().ExtraFilter).toBe("(AccountID = 'A1') AND (([Status] = 'Open'))");
    expect(grid.EffectiveExtraFilter).toBe("(AccountID = 'A1') AND (([Status] = 'Open'))");
    expect(loads).toHaveBeenCalled();
  });

  it('uses the user filter alone when the host has none', () => {
    const { grid, internals } = makeGrid({ EntityName: 'MJ: Sample Orders' });
    grid.UserFilter = STATUS_OPEN;
    expect(internals.buildRunViewParams().ExtraFilter).toBe("([Status] = 'Open')");
  });

  it('returns to the host scope when the user clears the filter, and emits the change', () => {
    const { grid, internals } = makeGrid(HOST);
    const changes: (CompositeFilterDescriptor | null)[] = [];
    grid.UserFilterChange.subscribe(v => changes.push(v));
    grid.OnUserFilterApply(STATUS_OPEN);
    grid.OnUserFilterClear();
    expect(changes).toEqual([STATUS_OPEN, null]);
    expect(internals.buildRunViewParams().ExtraFilter).toBe("AccountID = 'A1'");
  });

  it('removes one condition from a chip', () => {
    const { grid } = makeGrid(HOST);
    grid.OnUserFilterApply({ logic: 'and', filters: [{ field: 'Status', operator: 'eq', value: 'Open' }, { field: 'Quantity', operator: 'gt', value: 2 }] });
    expect(grid.UserFilterChips.map(c => c.label)).toEqual(['Status', 'Quantity']);
    grid.OnUserFilterChipRemove(grid.UserFilterChips[0]);
    expect(grid.UserFilter?.filters).toEqual([{ field: 'Quantity', operator: 'gt', value: 2 }]);
  });

  it('runs the aggregates read with the same composed filter', async () => {
    const { grid } = makeGrid(HOST);
    grid.UserFilter = STATUS_OPEN;
    grid.AggregatesConfig = { expressions: [{ id: 'count', label: 'Count', expression: 'COUNT(*)', enabled: true }] } as unknown as EntityDataGridComponent['AggregatesConfig'];
    const runView = vi.fn(async () => ({ Success: true, Results: [], AggregateResults: [], AggregateExecutionTime: 0 }));
    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({ RunView: runView } as unknown as RunView);

    await grid.RefreshAggregates();

    expect(runView).toHaveBeenCalledWith(expect.objectContaining({ ExtraFilter: "(AccountID = 'A1') AND (([Status] = 'Open'))" }));
  });
});
