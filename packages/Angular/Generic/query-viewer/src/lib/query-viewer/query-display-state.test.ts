import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChangeDetectorRef } from '@angular/core';
import type { IMetadataProvider } from '@memberjunction/core';
import { MJQueryEntity, UserInfoEngine, type MJQueryEntityExtended } from '@memberjunction/core-entities';
import {
  BuildQueryDisplayConfigFromLegacyGridState,
  GetQueryDisplayStateKey,
  GetQueryViewTypeIdKey,
  IsAnalyticalQueryViewType,
  ParseQueryDisplayState,
  ResolveQueryInitialViewType,
  SerializeQueryDisplayState,
} from './query-display-state.helper';
import { QueryViewerComponent } from './query-viewer.component';
import {
  AfterViewTypeSwitchEventArgs,
  BeforeViewTypeSwitchEventArgs,
  type ViewTypeRowLike,
} from '@memberjunction/ng-data-viewer';

const VIEW_TYPES: ViewTypeRowLike[] = [
  { ID: '11111111-1111-4111-8111-111111111111', Name: 'Grid', DriverClass: 'GridViewType' },
  { ID: '22222222-2222-4222-8222-222222222222', Name: 'Chart', DriverClass: 'ChartViewType' },
  { ID: '33333333-3333-4333-8333-333333333333', Name: 'Gantt', DriverClass: 'GanttViewType' },
];

describe('query-display-state.helper', () => {
  it('round-trips canonical IDisplayConfiguration JSON cleanly', () => {
    const cfg = {
      enabledViewTypeIds: [VIEW_TYPES[0].ID, VIEW_TYPES[1].ID],
      universalSettings: { searchText: 'acme', sort: [{ field: 'Revenue', direction: 'desc' as const }] },
      viewTypeConfigs: [{ viewTypeId: VIEW_TYPES[1].ID, config: { chartType: 'bar' } }],
    };
    const raw = SerializeQueryDisplayState(cfg);
    expect(raw).toBeTruthy();
    expect(ParseQueryDisplayState(raw)).toEqual(cfg);
  });

  it('returns null for malformed or non-object JSON', () => {
    expect(ParseQueryDisplayState('')).toBeNull();
    expect(ParseQueryDisplayState('{not-json')).toBeNull();
    expect(ParseQueryDisplayState('[]')).toBeNull();
  });

  it('converts legacy QueryGridState into canonical IDisplayConfiguration', () => {
    const cfg = BuildQueryDisplayConfigFromLegacyGridState({
      columns: [{ field: 'Name', visible: true, order: 0 }],
      sort: [{ field: 'Amount', direction: 'desc', index: 0 }],
    });
    expect(cfg?.universalSettings?.sort).toEqual([{ field: 'Amount', direction: 'desc' }]);
    expect(cfg?.viewTypeConfigs?.length).toBe(1);
    expect(cfg?.viewTypeConfigs?.[0].viewTypeId).toBe('Grid');
  });

  it('resolves initial ViewType with explicit > record ViewTypeID > user setting > Grid precedence', () => {
    const qInfo = { ID: 'q1', Name: 'Q', ViewTypeID: VIEW_TYPES[1].ID } as unknown as MJQueryEntityExtended;
    expect(ResolveQueryInitialViewType(qInfo, VIEW_TYPES[2].ID, VIEW_TYPES[0].ID, VIEW_TYPES)).toBe('Gantt');
    expect(ResolveQueryInitialViewType(qInfo, null, VIEW_TYPES[0].ID, VIEW_TYPES)).toBe('Chart');
    expect(ResolveQueryInitialViewType({ ID: 'q2', Name: 'Q2', ViewTypeID: null } as unknown as MJQueryEntityExtended, null, VIEW_TYPES[2].ID, VIEW_TYPES)).toBe('Gantt');
    expect(ResolveQueryInitialViewType({ ID: 'q3', Name: 'Q3', ViewTypeID: null } as unknown as MJQueryEntityExtended, null, null, VIEW_TYPES)).toBe('Grid');
  });

  it('identifies analytical non-Grid view types', () => {
    expect(IsAnalyticalQueryViewType('Grid')).toBe(false);
    expect(IsAnalyticalQueryViewType('Chart')).toBe(true);
    expect(IsAnalyticalQueryViewType('Gantt')).toBe(true);
    expect(IsAnalyticalQueryViewType('Graph')).toBe(true);
    expect(IsAnalyticalQueryViewType('Hierarchy')).toBe(true);
  });
});

describe('QueryViewerComponent DisplayState persistence', () => {
  afterEach(() => vi.restoreAllMocks());

  it('persists ViewTypeID & DisplayState to MJ: Queries while leaving Configuration untouched', async () => {
    const record = {
      ID: 'q-edit',
      ViewTypeID: null as string | null,
      DisplayState: null as string | null,
      Configuration: '{"aiPolicy":"keep-me"}',
      Load: vi.fn().mockResolvedValue(true),
      Save: vi.fn().mockResolvedValue(true),
    } as unknown as MJQueryEntity;

    const provider = {
      CurrentUser: { ID: 'u1' },
      GetEntityObject: vi.fn().mockResolvedValue(record),
      RunQuery: vi.fn().mockResolvedValue({ Success: true, Results: [], TotalRowCount: 0 }),
    } as unknown as IMetadataProvider;

    const cdr = { markForCheck: vi.fn(), detectChanges: vi.fn() } as unknown as ChangeDetectorRef;
    const viewer = new QueryViewerComponent(cdr);
    viewer.Provider = provider;
    viewer.ViewTypes = VIEW_TYPES;
    viewer['QueryId'] = null;
    (viewer as unknown as { _queryId: string })._queryId = 'q-edit';
    viewer.QueryInfo = {
      ID: 'q-edit',
      Name: 'Editable Query',
      ViewTypeID: null,
      DisplayState: null,
      Configuration: '{"aiPolicy":"keep-me"}',
      QueryParameters: [],
      CheckPermissions: () => true,
    } as unknown as MJQueryEntityExtended;

    const cfg = { viewTypeConfigs: [{ viewTypeId: VIEW_TYPES[2].ID, config: { zoomLevel: 'month' } }] };
    viewer.ActiveViewType = 'Gantt';
    viewer.OnDataViewerDisplayConfigurationChange(cfg);
    const saved = await viewer.SaveDisplayState();

    expect(saved).toBe(true);
    expect(record.ViewTypeID).toBe(VIEW_TYPES[2].ID);
    expect(record.DisplayState).toBe(JSON.stringify(cfg));
    expect(record.Configuration).toBe('{"aiPolicy":"keep-me"}');
    expect(record.Save).toHaveBeenCalled();
  });

  it('falls back to per-user UserInfoEngine settings when user cannot edit MJ: Queries', async () => {
    const settings = new Map<string, string>();
    vi.spyOn(UserInfoEngine, 'Instance', 'get').mockReturnValue({
      GetSetting: (k: string) => settings.get(k),
      SetSetting: vi.fn(async (k: string, v: string) => { settings.set(k, v); return true; }),
    } as unknown as UserInfoEngine);

    const getEntityObject = vi.fn();
    const cdr = { markForCheck: vi.fn(), detectChanges: vi.fn() } as unknown as ChangeDetectorRef;
    const viewer = new QueryViewerComponent(cdr);
    viewer.Provider = { CurrentUser: { ID: 'u-ro' }, GetEntityObject: getEntityObject } as unknown as IMetadataProvider;
    viewer.ViewTypes = VIEW_TYPES;
    (viewer as unknown as { _queryId: string })._queryId = 'q-ro';
    viewer.QueryInfo = {
      ID: 'q-ro',
      Name: 'Read-only Query',
      QueryParameters: [],
      CheckPermissions: () => false,
    } as unknown as MJQueryEntityExtended;

    const cfg = { universalSettings: { searchText: 'north' } };
    viewer.ActiveViewType = 'Chart';
    viewer.ActiveDisplayConfig = cfg;
    const ok = await viewer.SaveDisplayState();

    expect(ok).toBe(true);
    expect(getEntityObject).not.toHaveBeenCalled();
    expect(settings.get(GetQueryViewTypeIdKey('q-ro'))).toBe(VIEW_TYPES[1].ID);
    expect(settings.get(GetQueryDisplayStateKey('q-ro'))).toBe(JSON.stringify(cfg));
  });

  it('forwards cancelable BeforeViewTypeSwitch and AfterViewTypeSwitch events', () => {
    const cdr = { markForCheck: vi.fn(), detectChanges: vi.fn() } as unknown as ChangeDetectorRef;
    const viewer = new QueryViewerComponent(cdr);
    viewer.PersistState = false;
    viewer.ViewTypes = VIEW_TYPES;

    let canceled = false;
    viewer.BeforeViewTypeSwitch.subscribe((e) => {
      e.Cancel = true;
      e.CancelReason = 'locked';
      canceled = true;
    });
    const beforeArgs = new BeforeViewTypeSwitchEventArgs(viewer, 'Grid', 'Chart');
    viewer.OnDataViewerBeforeViewTypeSwitch(beforeArgs);
    expect(canceled).toBe(true);
    expect(beforeArgs.Cancel).toBe(true);

    const ids: string[] = [];
    viewer.ViewTypeIDChange.subscribe((id) => ids.push(id));
    viewer.OnDataViewerAfterViewTypeSwitch(new AfterViewTypeSwitchEventArgs(viewer, 'Grid', 'Gantt'));
    expect(viewer.ActiveViewType).toBe('Gantt');
    expect(ids).toEqual([VIEW_TYPES[2].ID]);
  });
});
