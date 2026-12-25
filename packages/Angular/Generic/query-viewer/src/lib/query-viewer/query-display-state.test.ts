import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChangeDetectorRef } from '@angular/core';
import type { IMetadataProvider } from '@memberjunction/core';
import { MJQueryEntity, QueryEngine, UserInfoEngine, type MJQueryEntityExtended } from '@memberjunction/core-entities';
import type { IMJDatasetSchema } from '@memberjunction/viewing-core';
import type { MJDataViewerComponent } from '@memberjunction/ng-data-viewer';
import {
  BuildQueryDisplayConfigFromLegacyGridState,
  GetQueryDisplayStateKey,
  GetQueryViewTypeIdKey,
  IsAnalyticalQueryViewType,
  ParseQueryDisplayState,
  ResolveQueryInitialViewType,
  SerializeQueryDisplayState,
  StripTransientUniversalSettings,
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

  it('resolves initial ViewType with explicit > user setting > record ViewTypeID > Grid precedence', () => {
    const qInfo = { ID: 'q1', Name: 'Q', ViewTypeID: VIEW_TYPES[1].ID } as unknown as MJQueryEntityExtended;
    expect(ResolveQueryInitialViewType(qInfo, VIEW_TYPES[2].ID, VIEW_TYPES[0].ID, VIEW_TYPES)).toBe('Gantt');
    expect(ResolveQueryInitialViewType(qInfo, null, VIEW_TYPES[0].ID, VIEW_TYPES)).toBe('Grid');
    expect(ResolveQueryInitialViewType(qInfo, null, null, VIEW_TYPES)).toBe('Chart');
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

  it('strips transient searchText and clientFilter while keeping durable universal settings', () => {
    const stripped = StripTransientUniversalSettings({
      enabledViewTypeIds: [VIEW_TYPES[0].ID],
      universalSettings: {
        searchText: 'acme',
        clientFilter: { logic: 'and', filters: [{ field: 'Status', operator: 'eq', value: 'Open' }] },
        sort: [{ field: 'Revenue', direction: 'desc' }],
      },
      viewTypeConfigs: [{ viewTypeId: VIEW_TYPES[1].ID, config: { chartType: 'bar' } }],
    });
    expect(stripped).toEqual({
      enabledViewTypeIds: [VIEW_TYPES[0].ID],
      universalSettings: { sort: [{ field: 'Revenue', direction: 'desc' }] },
      viewTypeConfigs: [{ viewTypeId: VIEW_TYPES[1].ID, config: { chartType: 'bar' } }],
    });

    const onlyTransient = StripTransientUniversalSettings({
      universalSettings: { searchText: 'temp' },
    });
    expect(onlyTransient).toEqual({});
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

    const cfg = { universalSettings: { searchText: 'north', sort: [{ field: 'Name', direction: 'asc' as const }] } };
    viewer.ActiveViewType = 'Chart';
    viewer.ActiveDisplayConfig = cfg;
    const ok = await viewer.SaveDisplayState();

    expect(ok).toBe(true);
    expect(getEntityObject).not.toHaveBeenCalled();
    expect(settings.get(GetQueryViewTypeIdKey('q-ro'))).toBe(VIEW_TYPES[1].ID);
    expect(settings.get(GetQueryDisplayStateKey('q-ro'))).toBe(
      JSON.stringify({ universalSettings: { sort: [{ field: 'Name', direction: 'asc' }] } }),
    );
  });

  it('never writes transient searchText to MJ: Queries and debounces implicit config saves to per-user settings', async () => {
    vi.useFakeTimers();
    try {
      const settings = new Map<string, string>();
      const setSetting = vi.fn(async (k: string, v: string) => { settings.set(k, v); return true; });
      vi.spyOn(UserInfoEngine, 'Instance', 'get').mockReturnValue({
        GetSetting: (k: string) => settings.get(k),
        SetSetting: setSetting,
      } as unknown as UserInfoEngine);

      const record = {
        ID: 'q-search',
        ViewTypeID: null as string | null,
        DisplayState: null as string | null,
        Configuration: '{"ai":"intact"}',
        Load: vi.fn().mockResolvedValue(true),
        Save: vi.fn().mockResolvedValue(true),
      } as unknown as MJQueryEntity;
      const getEntityObject = vi.fn().mockResolvedValue(record);

      const cdr = { markForCheck: vi.fn(), detectChanges: vi.fn() } as unknown as ChangeDetectorRef;
      const viewer = new QueryViewerComponent(cdr);
      viewer.Provider = { CurrentUser: { ID: 'u1' }, GetEntityObject: getEntityObject } as unknown as IMetadataProvider;
      viewer.ViewTypes = VIEW_TYPES;
      (viewer as unknown as { _queryId: string })._queryId = 'q-search';
      viewer.QueryInfo = {
        ID: 'q-search',
        Name: 'Shared Query',
        Configuration: '{"ai":"intact"}',
        QueryParameters: [],
        CheckPermissions: () => true,
      } as unknown as MJQueryEntityExtended;

      // Rapid search keystrokes: zero shared-record saves and zero per-user saves
      viewer.OnDataViewerDisplayConfigurationChange({ universalSettings: { searchText: 'a' } });
      viewer.OnDataViewerDisplayConfigurationChange({ universalSettings: { searchText: 'ab' } });
      viewer.OnDataViewerDisplayConfigurationChange({ universalSettings: { searchText: 'abc' } });
      await vi.advanceTimersByTimeAsync(1000);
      expect(getEntityObject).not.toHaveBeenCalled();
      expect(record.Save).not.toHaveBeenCalled();
      expect(setSetting).not.toHaveBeenCalled();

      // Rapid durable config changes coalesce into a single debounced per-user save (never implicit record save)
      viewer.OnDataViewerDisplayConfigurationChange({
        universalSettings: { searchText: 'abc', sort: [{ field: 'Name', direction: 'asc' }] },
        viewTypeConfigs: [{ viewTypeId: VIEW_TYPES[1].ID, config: { chartType: 'bar' } }],
      });
      viewer.OnDataViewerDisplayConfigurationChange({
        universalSettings: { searchText: 'abcd', sort: [{ field: 'Name', direction: 'desc' }] },
        viewTypeConfigs: [{ viewTypeId: VIEW_TYPES[1].ID, config: { chartType: 'line' } }],
      });
      await vi.advanceTimersByTimeAsync(500);
      expect(getEntityObject).not.toHaveBeenCalled();
      expect(record.Save).not.toHaveBeenCalled();
      const displayCalls = setSetting.mock.calls.filter(([k]) => k === GetQueryDisplayStateKey('q-search'));
      expect(displayCalls.length).toBe(1);
      expect(displayCalls[0][1]).not.toContain('searchText');
      expect(displayCalls[0][1]).toContain('"chartType":"line"');

      // Explicit SaveDisplayState writes to MJ: Queries with searchText stripped
      const saved = await viewer.SaveDisplayState();
      expect(saved).toBe(true);
      expect(record.Save).toHaveBeenCalledTimes(1);
      expect(record.DisplayState).not.toContain('searchText');
      expect(record.DisplayState).toContain('"chartType":"line"');
      expect(record.Configuration).toBe('{"ai":"intact"}');
    } finally {
      vi.useRealTimers();
    }
  });

  it('serializes concurrent explicit SaveDisplayState calls so the latest state wins', async () => {
    const savedStates: Array<string | null> = [];
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => { releaseFirst = resolve; });
    let loadCount = 0;

    const getEntityObject = vi.fn().mockImplementation(async () => {
      const idx = ++loadCount;
      const rec = {
        ID: 'q-serial',
        ViewTypeID: null as string | null,
        DisplayState: null as string | null,
        Load: vi.fn().mockResolvedValue(true),
        Save: vi.fn(async () => {
          if (idx === 1) {
            await firstGate;
          }
          savedStates.push(rec.DisplayState);
          return true;
        }),
      } as unknown as MJQueryEntity;
      return rec;
    });

    const cdr = { markForCheck: vi.fn(), detectChanges: vi.fn() } as unknown as ChangeDetectorRef;
    const viewer = new QueryViewerComponent(cdr);
    viewer.Provider = { CurrentUser: { ID: 'u1' }, GetEntityObject: getEntityObject } as unknown as IMetadataProvider;
    viewer.ViewTypes = VIEW_TYPES;
    (viewer as unknown as { _queryId: string })._queryId = 'q-serial';
    viewer.QueryInfo = {
      ID: 'q-serial',
      Name: 'Serial Query',
      QueryParameters: [],
      CheckPermissions: () => true,
    } as unknown as MJQueryEntityExtended;

    viewer.ActiveDisplayConfig = { viewTypeConfigs: [{ viewTypeId: VIEW_TYPES[1].ID, config: { version: 1 } }] };
    const p1 = viewer.SaveDisplayState();
    viewer.ActiveDisplayConfig = { viewTypeConfigs: [{ viewTypeId: VIEW_TYPES[1].ID, config: { version: 2 } }] };
    const p2 = viewer.SaveDisplayState();
    viewer.ActiveDisplayConfig = { viewTypeConfigs: [{ viewTypeId: VIEW_TYPES[1].ID, config: { version: 3 } }] };
    const p3 = viewer.SaveDisplayState();

    await Promise.resolve();
    releaseFirst();
    await Promise.all([p1, p2, p3]);

    expect(savedStates.length).toBeGreaterThanOrEqual(1);
    expect(savedStates[savedStates.length - 1]).toContain('"version":3');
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

  it('F-5: prefers per-user ViewTypeID and DisplayState over shared query record on reload', async () => {
    const settings = new Map<string, string>([
      [GetQueryViewTypeIdKey('q-pref'), VIEW_TYPES[2].ID],
      [
        GetQueryDisplayStateKey('q-pref'),
        JSON.stringify({ viewTypeConfigs: [{ viewTypeId: VIEW_TYPES[2].ID, config: { zoomLevel: 'week' } }] }),
      ],
    ]);
    vi.spyOn(UserInfoEngine, 'Instance', 'get').mockReturnValue({
      GetSetting: (k: string) => settings.get(k),
      SetSetting: vi.fn().mockResolvedValue(true),
    } as unknown as UserInfoEngine);

    const sharedQuery = {
      ID: 'q-pref',
      Name: 'Shared Query',
      ViewTypeID: VIEW_TYPES[1].ID,
      DisplayState: JSON.stringify({ viewTypeConfigs: [{ viewTypeId: VIEW_TYPES[1].ID, config: { chartType: 'bar' } }] }),
      QueryParameters: [],
    } as unknown as MJQueryEntityExtended;
    vi.spyOn(QueryEngine, 'GetProviderInstance').mockReturnValue({
      Config: vi.fn().mockResolvedValue(undefined),
      Queries: [sharedQuery],
    } as unknown as QueryEngine);

    const cdr = { markForCheck: vi.fn(), detectChanges: vi.fn() } as unknown as ChangeDetectorRef;
    const viewer = new QueryViewerComponent(cdr);
    viewer.Provider = {
      CurrentUser: { ID: 'u1' },
      RunQuery: vi.fn().mockResolvedValue({ Success: true, Results: [], TotalRowCount: 0 }),
    } as unknown as IMetadataProvider;
    viewer.ViewTypes = VIEW_TYPES;
    viewer.PersistState = true;
    viewer.QueryId = 'q-pref';
    for (let i = 0; i < 30; i++) {
      await Promise.resolve();
    }

    expect(viewer.ActiveViewType).toBe('Gantt');
    expect(viewer.ActiveDisplayConfig).toEqual({
      viewTypeConfigs: [{ viewTypeId: VIEW_TYPES[2].ID, config: { zoomLevel: 'week' } }],
    });
  });

  it('F-6: matches SelectionChange keys using BuildRowKey for composite-key, keyless, and RefinedData rows', () => {
    const cdr = { markForCheck: vi.fn(), detectChanges: vi.fn() } as unknown as ChangeDetectorRef;
    const viewer = new QueryViewerComponent(cdr);
    const emitted: Array<{ selectedIndices: number[]; selectedRows: Record<string, unknown>[] }> = [];
    viewer.SelectionChange.subscribe((e) => emitted.push(e));

    // Composite key query + RefinedData ordering differing from QueryData
    const rowA = { TenantID: 't1', OrderID: '100', Name: 'Alpha' };
    const rowB = { TenantID: 't2', OrderID: '200', Name: 'Beta' };
    viewer.QuerySchema = {
      KeyFields: ['TenantID', 'OrderID'],
      Fields: [
        { Name: 'TenantID', DataType: 'string', IsKey: true },
        { Name: 'OrderID', DataType: 'string', IsKey: true },
        { Name: 'Name', DataType: 'string', IsKey: false },
      ],
    } as unknown as IMJDatasetSchema;
    viewer.QueryData = [rowA, rowB];
    viewer.DataViewer = { RefinedData: [rowB, rowA] } as unknown as MJDataViewerComponent;

    viewer.OnDataViewerSelectionChange(['TenantID|t1||OrderID|100']);
    expect(emitted[0]).toEqual({ selectedIndices: [1], selectedRows: [rowA] });

    // Keyless query (no KeyFields and no ID column)
    const keyless0 = { Label: 'First' };
    const keyless1 = { Label: 'Second' };
    viewer.QuerySchema = {
      KeyFields: [],
      Fields: [{ Name: 'Label', DataType: 'string', IsKey: false }],
    } as unknown as IMJDatasetSchema;
    viewer.QueryData = [keyless0, keyless1];
    viewer.DataViewer = { RefinedData: [keyless0, keyless1] } as unknown as MJDataViewerComponent;

    viewer.OnDataViewerSelectionChange(['row-1']);
    expect(emitted[1]).toEqual({ selectedIndices: [1], selectedRows: [keyless1] });
  });
});
