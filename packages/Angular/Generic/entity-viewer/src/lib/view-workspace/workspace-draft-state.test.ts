import { describe, it, expect, vi } from 'vitest';
import { ChangeDetectorRef, ElementRef, NgZone } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { EntityInfo, type CompositeFilterDescriptor, type RunViewParams } from '@memberjunction/core';
import { MJUserViewEntityExtended } from '@memberjunction/core-entities';
import { createFakeProvider } from '@memberjunction/ng-test-utils';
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

const USER_VIEWS = new EntityInfo({
  ID: 'U1111111-1111-1111-1111-111111111111',
  Name: 'MJ: User Views',
  BaseTable: 'UserView',
  BaseView: 'vwUserViews',
  Fields: [
    { ID: 'uv-id', Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true },
    { ID: 'uv-name', Name: 'Name', Type: 'nvarchar' },
    { ID: 'uv-eid', Name: 'EntityID', Type: 'uniqueidentifier' },
    { ID: 'uv-where', Name: 'WhereClause', Type: 'nvarchar' },
    { ID: 'uv-filter', Name: 'FilterState', Type: 'nvarchar' },
    { ID: 'uv-custom', Name: 'CustomWhereClause', Type: 'bit' },
    { ID: 'uv-smart', Name: 'SmartFilterEnabled', Type: 'bit' },
    { ID: 'uv-order', Name: 'OrderByClause', Type: 'nvarchar' },
  ],
});

class StubChangeDetectorRef extends ChangeDetectorRef {
  public markForCheck(): void {}
  public detach(): void {}
  public detectChanges(): void {}
  public checkNoChanges(): void {}
  public reattach(): void {}
}

class TestUserViewEntity extends MJUserViewEntityExtended {
  public override get ViewEntityInfo(): EntityInfo {
    return ACCOUNTS;
  }
}

function makeSavedView(overrides?: Partial<MJUserViewEntityExtended>): MJUserViewEntityExtended {
  const filterJson = overrides?.FilterState ?? JSON.stringify({
    logic: 'and',
    filters: [{ field: 'Status', operator: 'eq', value: 'Active' }],
  });
  const view = new TestUserViewEntity(USER_VIEWS);
  view.Hydrate({
    ID: 'V1111111-1111-1111-1111-111111111111',
    Name: 'Active Accounts',
    EntityID: ACCOUNTS.ID,
    WhereClause: "Status = 'Active'",
    FilterState: filterJson,
    CustomWhereClause: false,
    SmartFilterEnabled: false,
    OrderByClause: '',
  });
  if (overrides) {
    Object.assign(view, overrides);
  }
  return view;
}

function makeViewerWithView(view: MJUserViewEntityExtended): EntityViewerComponent {
  const cdr = new StubChangeDetectorRef();
  const ngZone = TestBed.inject(NgZone);
  const elementRef = new ElementRef<HTMLElement>(document.createElement('div'));
  const viewer = new EntityViewerComponent(cdr, ngZone, elementRef);
  viewer.Provider = createFakeProvider({ entities: [ACCOUNTS], entityByName: () => ACCOUNTS });
  viewer.Entity = ACCOUNTS;
  viewer.ViewEntity = view;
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
    const cdr = new StubChangeDetectorRef();
    const elementRef = new ElementRef<HTMLElement>(document.createElement('div'));
    const ngZone = TestBed.inject(NgZone);
    const grid = new EntityDataGridComponent(cdr, elementRef, {} as never, ngZone);

    const recordedCalls: RunViewParams[] = [];
    const fakeProvider = createFakeProvider({
      entities: [ACCOUNTS],
      entityByName: () => ACCOUNTS,
      runViewResults: [],
    });
    fakeProvider.RunView = vi.fn().mockImplementation(async (p: RunViewParams) => {
      recordedCalls.push(p);
      return { Success: true, Results: [], AggregateResults: [], RowCount: 0, TotalRowCount: 0 };
    });
    grid.Provider = fakeProvider;

    const draftFilter: CompositeFilterDescriptor = {
      logic: 'and',
      filters: [{ field: 'Name', operator: 'contains', value: 'Bio' }],
    };

    grid.AllowLoad = false;
    grid.AutoRefreshOnParamsChange = false;
    grid.Params = { EntityName: ACCOUNTS.Name, Filter: draftFilter, ViewEntity: view };
    await Promise.resolve();
    grid.AggregatesConfig = {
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
