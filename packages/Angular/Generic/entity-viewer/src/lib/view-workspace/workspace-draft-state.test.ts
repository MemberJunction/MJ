import { describe, it, expect, vi } from 'vitest';
import type { ChangeDetectorRef, ElementRef, NgZone } from '@angular/core';
import { EntityInfo, type CompositeFilterDescriptor, type IMetadataProvider, type RunViewParams } from '@memberjunction/core';
import type { MJUserViewEntityExtended } from '@memberjunction/core-entities';
import { ViewerQueryPlanner, WorkspaceDraftState } from '@memberjunction/viewing-core';
import { EntityViewerComponent } from '../entity-viewer/entity-viewer.component';
import { EntityDataGridComponent } from '../entity-data-grid/entity-data-grid.component';

const ACCOUNTS = new EntityInfo({
  ID: 'A1111111-1111-1111-1111-111111111111',
  Name: 'Accounts',
  Status: 'Active',
  BaseTable: 'Account',
  BaseView: 'vwAccounts',
  Fields: [
    { ID: 'f-id', Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, DefaultInView: true },
    { ID: 'f-name', Name: 'Name', Type: 'nvarchar', Length: 200, DefaultInView: true },
    { ID: 'f-status', Name: 'Status', Type: 'nvarchar', Length: 50, DefaultInView: true },
  ],
});

function makeSavedView(overrides?: Partial<MJUserViewEntityExtended>): MJUserViewEntityExtended {
  const filterJson = overrides?.FilterState ?? JSON.stringify({
    logic: 'and',
    filters: [{ field: 'Status', operator: 'eq', value: 'Active' }],
  });
  return {
    ID: 'V1111111-1111-1111-1111-111111111111',
    Name: 'Active Accounts',
    EntityID: ACCOUNTS.ID,
    WhereClause: "Status = 'Active'",
    FilterState: filterJson,
    FilterStateObject: filterJson ? JSON.parse(filterJson) : null,
    CustomWhereClause: false,
    SmartFilterEnabled: false,
    OrderByClause: '',
    PropertiesObject: null,
    ...overrides,
  } as unknown as MJUserViewEntityExtended;
}

function makeViewerWithView(view: MJUserViewEntityExtended): EntityViewerComponent {
  const cdr = { detectChanges: () => {}, markForCheck: () => {} } as unknown as ChangeDetectorRef;
  const ngZone = { run: (fn: () => void) => fn(), runOutsideAngular: (fn: () => void) => fn() } as unknown as NgZone;
  const elementRef = { nativeElement: { querySelector: () => null } } as unknown as ElementRef<HTMLElement>;
  const viewer = new EntityViewerComponent(cdr, ngZone, elementRef);
  viewer.Provider = { CurrentUser: null } as unknown as IMetadataProvider;
  const internals = viewer as unknown as {
    _entity: EntityInfo | null;
    _viewEntity: MJUserViewEntityExtended | null;
  };
  internals._entity = ACCOUNTS;
  internals._viewEntity = view;
  return viewer;
}

describe('WorkspaceDraftState & ViewerQueryPlanner integration in ng-entity-viewer', () => {
  it('tracks draft filter changes cleanly in L0 WorkspaceDraftState and reverts to saved baseline', () => {
    const view = makeSavedView();
    const initial = WorkspaceDraftState.FromView(ACCOUNTS, view, null);
    expect(initial.HasFilterChanges).toBe(false);
    expect(initial.HasDraftChanges).toBe(false);

    const broadened = initial.WithFilter(null);
    expect(broadened.HasFilterChanges).toBe(true);
    expect(broadened.HasDraftChanges).toBe(true);
    expect(broadened.DraftFilter).toBeNull();

    const reverted = broadened.Revert();
    expect(reverted.HasFilterChanges).toBe(false);
    expect(reverted.DraftFilter?.filters).toHaveLength(1);
  });

  it('drops ViewID and stale WhereClause in EntityViewerComponent when OverrideFilterState supersedes a saved Rule-Builder view', () => {
    const view = makeSavedView();
    const viewer = makeViewerWithView(view);

    // Unfiltered draft (all rule pills removed) drops both ViewID and WhereClause
    viewer.OverrideFilterState = null;
    viewer.OverrideWhereClause = '';
    const clearedParams = viewer.BuildViewTargetParams(ACCOUNTS);
    expect(clearedParams.ViewID).toBeUndefined();
    expect(clearedParams.ExtraFilter).toBeUndefined();
    expect(clearedParams.Filter).toBeUndefined();

    // Modified Rule-Builder draft uses Filter object cleanly without stale WhereClause
    const nextFilter: CompositeFilterDescriptor = {
      logic: 'and',
      filters: [{ field: 'Name', operator: 'startswith', value: 'Acme' }],
    };
    viewer.OverrideFilterState = nextFilter;
    const filteredParams = viewer.BuildViewTargetParams(ACCOUNTS);
    expect(filteredParams.ViewID).toBeUndefined();
    expect(filteredParams.Filter).toEqual(nextFilter);
    expect(filteredParams.ExtraFilter).toBeUndefined();
  });

  it('routes saved views containing PR #7481 extended AST nodes through ViewID without draft overrides', () => {
    const view = makeSavedView({
      FilterState: JSON.stringify({
        logic: 'and',
        filters: [{ list: { listId: 'F1111111-1111-1111-1111-111111111111' }, quantifier: 'any' }],
      }),
    });
    const viewer = makeViewerWithView(view);

    const params = viewer.BuildViewTargetParams(ACCOUNTS);
    expect(params.ViewID).toBe(view.ID);
    expect(params.ViewEntity).toBe(view);
  });

  it('propagates draft Filter via ViewerQueryPlanner.BuildAggregateParams in EntityDataGridComponent.RefreshAggregates without falling back to stale WhereClause', async () => {
    const view = makeSavedView();
    const cdr = { detectChanges: () => {}, markForCheck: () => {} } as unknown as ChangeDetectorRef;
    const elementRef = { nativeElement: { querySelector: () => null } } as unknown as ElementRef;
    const ngZone = { run: (fn: () => void) => fn(), runOutsideAngular: (fn: () => void) => fn() } as unknown as NgZone;
    const grid = new EntityDataGridComponent(cdr, elementRef, {} as never, ngZone);

    const recordedCalls: RunViewParams[] = [];
    grid.Provider = {
      CurrentUser: null,
      RunView: vi.fn().mockImplementation(async (p: RunViewParams) => {
        recordedCalls.push(p);
        return { Success: true, Results: [], AggregateResults: [], RowCount: 0, TotalRowCount: 0 };
      }),
    } as unknown as IMetadataProvider;

    const draftFilter: CompositeFilterDescriptor = {
      logic: 'and',
      filters: [{ field: 'Name', operator: 'contains', value: 'Bio' }],
    };

    const gridInternals = grid as unknown as {
      _entityInfo: EntityInfo | null;
      _viewEntity: MJUserViewEntityExtended | null;
      _params: RunViewParams | undefined;
      _aggregatesConfig: { expressions: Array<{ id: string; expression: string; displayType: string; enabled: boolean }> } | null;
    };
    gridInternals._entityInfo = ACCOUNTS;
    gridInternals._viewEntity = view;
    gridInternals._params = { EntityName: ACCOUNTS.Name, Filter: draftFilter };
    gridInternals._aggregatesConfig = {
      expressions: [{ id: 'agg-1', expression: 'COUNT(*)', displayType: 'card', enabled: true }],
    };

    await grid.RefreshAggregates();

    expect(recordedCalls).toHaveLength(1);
    const aggCall = recordedCalls[0];
    expect(aggCall.Filter).toEqual(draftFilter);
    expect(aggCall.ExtraFilter).toBeUndefined();
    expect(aggCall.ViewID).toBeUndefined();
    expect(aggCall.MaxRows).toBe(0);

    // Direct sanity check on ViewerQueryPlanner.BuildAggregateParams equivalence
    const direct = ViewerQueryPlanner.BuildAggregateParams({
      EntityInfo: ACCOUNTS,
      ViewEntity: view,
      Filter: draftFilter,
      HasDraftChanges: true,
      Aggregates: [{ expression: 'COUNT(*)', alias: 'agg-1' }],
    });
    expect(aggCall.Filter).toEqual(direct.Filter);
  });
});
