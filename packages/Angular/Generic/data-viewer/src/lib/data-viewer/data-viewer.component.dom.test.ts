import { FlushLiveAnnouncements, GetLastLiveAnnouncement } from '@memberjunction/ui-primitives-core/core';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Metadata, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import type { DisplayRecord, IDisplayConfiguration } from '@memberjunction/display-core';
import { ViewTypeRegistryCore, type IMJDatasetSchema } from '@memberjunction/viewing-core';
import type { IViewingDataSource, ViewingDataLoadRequest, ViewingDataLoadResult } from '@memberjunction/viewing-core/datasources';
import type { ViewTypeRowLike } from '../contracts/data-renderer.contracts';
import { MJDataViewerComponent } from './data-viewer.component';
import {
  DataViewerCellEditEventArgs,
  DataViewerRowEventArgs,
  type BeforeViewTypeSwitchEventArgs,
} from '../contracts/data-viewer.events';
import { GridDataRendererComponent } from '../renderers/grid-data-renderer.component';
import { GanttDataRendererComponent } from '../renderers/gantt-data-renderer.component';
import { KanbanDataRendererComponent } from '../renderers/kanban-data-renderer.component';
import { HierarchyDataRendererComponent } from '../renderers/hierarchy-data-renderer.component';
import {
  BeforeDataGridCellEditEventArgs,
  BeforeDataGridRowSelectEventArgs,
} from '@memberjunction/ng-data-grid';

function loadRealViewTypes(): ViewTypeRowLike[] {
  const filePath = resolve(__dirname, '../../../../../../../metadata/view-types/.view-types.json');
  const raw = JSON.parse(readFileSync(filePath, 'utf8')) as Array<{
    primaryKey: { ID: string };
    fields: { Name: string; DriverClass: string };
  }>;
  return raw.map((entry) => ({
    ID: entry.primaryKey.ID,
    Name: entry.fields.Name,
    DriverClass: entry.fields.DriverClass,
  }));
}

function makeSchema(): IMJDatasetSchema {
  return {
    Name: 'Tasks',
    DisplayName: 'Tasks',
    SourceKind: 'runtime',
    KeyFields: ['ID'],
    TitleField: 'Name',
    CanRead: true,
    CanUpdate: true,
    DeniedFieldNames: ['InternalNotes'],
    HasSelfReference: true,
    Fields: [
      { Name: 'ID', DisplayName: 'ID', DataType: 'uuid', IsKey: true, IsEditable: false },
      { Name: 'Name', DisplayName: 'Task', DataType: 'string', SemanticRole: 'title', IsEditable: true },
      { Name: 'Status', DisplayName: 'Status', DataType: 'string', SemanticRole: 'status', AllowedValues: ['Open', 'Done'], IsEditable: true },
      { Name: 'Priority', DisplayName: 'Priority', DataType: 'number', IsEditable: true },
      { Name: 'StartDate', DisplayName: 'Start', DataType: 'date', IsDateOnly: true, SemanticRole: 'start-date', IsEditable: true },
      { Name: 'EndDate', DisplayName: 'End', DataType: 'date', IsDateOnly: true, SemanticRole: 'end-date', IsEditable: true },
      { Name: 'ParentID', DisplayName: 'Parent', DataType: 'uuid', SemanticRole: 'parent-key', IsEditable: true },
      { Name: 'InternalNotes', DisplayName: 'Internal Notes', DataType: 'string', IsEditable: false, MJ: { IsDeniedByFLS: true } },
    ],
  };
}

function makeRows(): DisplayRecord[] {
  return [
    { ID: 't1', Name: 'Design API', Status: 'Open', Priority: 2, StartDate: '2026-12-01', EndDate: '2026-12-05', ParentID: null, InternalNotes: 'hidden-1' },
    { ID: 't2', Name: 'Build UI', Status: 'Done', Priority: 1, StartDate: '2026-12-06', EndDate: '2026-12-10', ParentID: 't1', InternalNotes: 'hidden-2' },
    { ID: 't3', Name: 'Ship Docs', Status: 'Open', Priority: 3, StartDate: '2026-12-11', EndDate: '2026-12-12', ParentID: 't1', InternalNotes: 'hidden-3' },
  ];
}

describe('MJDataViewerComponent (DOM & Integration)', () => {
  let fixture: ComponentFixture<MJDataViewerComponent>;
  let component: MJDataViewerComponent;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [MJDataViewerComponent],
    }).compileComponents();

    fixture = TestBed.createComponent(MJDataViewerComponent);
    component = fixture.componentInstance;
  });

  it('renders ARIA toolbar, tablist switcher, tabpanel, and live region in raw Data + Schema mode', () => {
    component.Schema = makeSchema();
    component.Data = makeRows();
    component.DisplayConfiguration = {
      enabledViewTypeIds: ['Grid', 'Cards', 'Kanban', 'Gantt', 'Hierarchy'],
    };
    fixture.detectChanges();

    const el: HTMLElement = fixture.nativeElement;
    expect(el.querySelector('[role="toolbar"]')).not.toBeNull();
    expect(el.querySelector('[role="tablist"]')).not.toBeNull();
    expect(el.querySelector('[role="tabpanel"]')).not.toBeNull();
    expect(el.querySelector('[aria-live]')).toBeNull();
    const tabs = el.querySelectorAll('[role="tab"]');
    expect(tabs.length).toBeGreaterThanOrEqual(4);
    expect(component.ActiveRendererInstance).toBeInstanceOf(GridDataRendererComponent);
    component.SwitchViewType('Cards');
    fixture.detectChanges();
    FlushLiveAnnouncements();
    expect(document.getElementById('mj-live-announcer-polite')).toBeTruthy();
    expect(GetLastLiveAnnouncement('polite')).toContain('Cards');
  });

  it('persists universal search, clientFilter, and sort across view switches', () => {
    const schema = makeSchema();
    component.Schema = schema;
    component.Data = makeRows();
    component.DisplayConfiguration = {
      enabledViewTypeIds: ['Grid', 'Cards', 'Kanban', 'Gantt', 'Hierarchy'],
      universalSettings: {
        sort: [{ field: 'Priority', direction: 'desc' }],
      },
      viewTypeConfigs: [
        { viewTypeId: 'Grid', config: { density: 'compact' } },
        { viewTypeId: 'Kanban', config: { groupByField: 'Status' } },
      ],
    };
    fixture.detectChanges();

    expect(component.SetClientFilter({ logic: 'and', filters: [{ field: 'Status', operator: 'eq', value: 'Open' }] })).toBe(true);
    expect(component.RefinedData.map((r) => r['ID'])).toEqual(['t3', 't1']);

    expect(component.SwitchViewType('Kanban')).toBe(true);
    fixture.detectChanges();
    expect(component.ActiveRendererInstance).toBeInstanceOf(KanbanDataRendererComponent);
    expect(component.ActiveRendererInstance?.Data.map((r) => r['ID'])).toEqual(['t3', 't1']);
    expect(component.GetActiveViewConfig()['groupByField']).toBe('Status');

    expect(component.SwitchViewType('Hierarchy')).toBe(true);
    fixture.detectChanges();
    expect(component.ActiveRendererInstance).toBeInstanceOf(HierarchyDataRendererComponent);
    expect(component.ActiveRendererInstance?.Data.map((r) => r['ID'])).toEqual(['t3', 't1']);
  });

  it('propagates synchronous MJCancellableEventArgs veto for view switch, row select, and FLS-blocked cell edit', () => {
    component.Schema = makeSchema();
    component.Data = makeRows();
    component.DisplayConfiguration = { enabledViewTypeIds: ['Grid', 'Cards'] };
    fixture.detectChanges();

    component.BeforeViewTypeSwitch.subscribe((args: BeforeViewTypeSwitchEventArgs) => {
      args.Cancel = true;
      args.CancelReason = 'Unsaved edits';
    });
    expect(component.SwitchViewType('Cards')).toBe(false);
    expect(component.ActiveViewType).toBe('Grid');
    expect(component.LiveAnnouncement).toContain('Unsaved edits');

    const gridRenderer = component.ActiveRendererInstance as GridDataRendererComponent;
    const afterSelectSpy = vi.fn();
    component.AfterRowSelect.subscribe(afterSelectSpy);
    component.BeforeRowSelect.subscribe((args: DataViewerRowEventArgs) => {
      args.Cancel = true;
    });

    const l1Select = new BeforeDataGridRowSelectEventArgs(gridRenderer, { ID: 't1' }, 't1', 0, false);
    gridRenderer.OnBeforeRowSelect(l1Select);
    expect(l1Select.Cancel).toBe(true);
    expect(afterSelectSpy).not.toHaveBeenCalled();

    const flsEdit = new BeforeDataGridCellEditEventArgs(
      gridRenderer,
      { ID: 't1' },
      't1',
      0,
      'InternalNotes',
      'old',
      'new',
    );
    gridRenderer.OnBeforeCellEdit(flsEdit);
    expect(flsEdit.Cancel).toBe(true);
    expect(flsEdit.CancelReason).toContain('field-level security');

    const beforeCellSpy = vi.fn((args: DataViewerCellEditEventArgs) => {
      args.ModifiedValue = 'Sanitized';
    });
    component.BeforeCellEdit.subscribe(beforeCellSpy);
    const allowedEdit = new BeforeDataGridCellEditEventArgs(
      gridRenderer,
      { ID: 't1' },
      't1',
      0,
      'Name',
      'old',
      'raw',
    );
    gridRenderer.OnBeforeCellEdit(allowedEdit);
    expect(allowedEdit.Cancel).toBe(false);
    expect(allowedEdit.ModifiedValue).toBe('Sanitized');
  });

  it('delegates saved Timeline views with layoutMode: gantt cleanly to GanttDataRendererComponent', () => {
    component.Schema = makeSchema();
    component.Data = makeRows();
    const cfg: IDisplayConfiguration = {
      enabledViewTypeIds: ['Grid', 'Timeline', 'Gantt'],
      viewTypeConfigs: [
        {
          viewTypeId: 'Timeline',
          config: { layoutMode: 'gantt', dateFieldName: 'StartDate', endDateFieldName: 'EndDate' },
        },
      ],
    };
    component.DisplayConfiguration = cfg;
    component.ActiveViewType = 'Timeline';
    fixture.detectChanges();

    expect(component.ActiveViewType).toBe('Gantt');
    expect(component.DelegatedFromTimeline).toBe(true);
    expect(component.ActiveRendererInstance).toBeInstanceOf(GanttDataRendererComponent);
    expect(component.GetActiveViewConfig()['startDateField']).toBe('StartDate');
  });

  it('supports keyboard tab switcher navigation (ArrowRight / ArrowLeft / Home / End)', () => {
    component.Schema = makeSchema();
    component.Data = makeRows();
    component.DisplayConfiguration = {
      enabledViewTypeIds: ['Grid', 'Cards', 'Kanban'],
    };
    fixture.detectChanges();

    const rightEvt = new KeyboardEvent('keydown', { key: 'ArrowRight', cancelable: true });
    component.OnTabKeyDown(rightEvt, 0);
    expect(rightEvt.defaultPrevented).toBe(true);
    expect(component.ActiveViewType).toBe('Cards');

    const endEvt = new KeyboardEvent('keydown', { key: 'End', cancelable: true });
    component.OnTabKeyDown(endEvt, 1);
    expect(component.ActiveViewType).toBe('Kanban');

    const homeEvt = new KeyboardEvent('keydown', { key: 'Home', cancelable: true });
    component.OnTabKeyDown(homeEvt, 2);
    expect(component.ActiveViewType).toBe('Grid');
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('loads data from any IViewingDataSource seamlessly', async () => {
    const schema = makeSchema();
    const rows = makeRows();
    const mockSource: IViewingDataSource<DisplayRecord> = {
      SourceKind: 'runtime',
      Schema: schema,
      Capabilities: {
        CanRead: true,
        CanCreate: false,
        CanUpdate: false,
        CanDelete: false,
        SupportsPagination: false,
        SupportsServerSort: false,
        SupportsServerFilter: false,
        SupportsSearch: true,
        SupportsParameters: false,
      },
      Load: vi.fn(async (): Promise<ViewingDataLoadResult<DisplayRecord>> => ({
        Success: true,
        Rows: rows,
        RowCount: rows.length,
        TotalRowCount: rows.length,
        Schema: schema,
      })),
      GetDisplayConfiguration: () => ({ enabledViewTypeIds: ['Grid', 'Cards'] }),
    };

    component.DataSource = mockSource;
    fixture.detectChanges();
    await fixture.whenStable();

    expect(mockSource.Load).toHaveBeenCalled();
    expect(component.RefinedData.length).toBe(3);
    expect('InternalNotes' in component.RefinedData[0]).toBe(false);
  });

  it('F-1: refreshes OnPush Kanban DOM after SetSearchText, Data replacement, and async DataSource load', async () => {
    const schema = makeSchema();
    component.Schema = schema;
    component.Data = [
      { ID: '1', Name: 'Alpha Task', Status: 'Open' },
      { ID: '2', Name: 'Beta Task', Status: 'Done' },
    ];
    component.DisplayConfiguration = {
      enabledViewTypeIds: ['Grid', 'Kanban'],
      viewTypeConfigs: [{ viewTypeId: 'Kanban', config: { groupByField: 'Status' } }],
    };
    component.ActiveViewType = 'Kanban';
    fixture.detectChanges();

    const text = (): string => (fixture.nativeElement as HTMLElement).textContent ?? '';
    expect(text()).toContain('Alpha Task');
    expect(text()).toContain('Beta Task');

    // Search filters rendered DOM
    expect(component.SetSearchText('Alpha')).toBe(true);
    fixture.detectChanges();
    expect(text()).toContain('Alpha Task');
    expect(text()).not.toContain('Beta Task');

    // Replacing Data updates rendered DOM
    expect(component.SetSearchText('')).toBe(true);
    component.Data = [{ ID: '3', Name: 'Gamma Replaced', Status: 'Open' }];
    fixture.detectChanges();
    expect(text()).toContain('Gamma Replaced');
    expect(text()).not.toContain('Alpha Task');

    // Async DataSource resolving after initial mount updates rendered DOM
    let resolveLoad!: (res: ViewingDataLoadResult<DisplayRecord>) => void;
    const asyncSource: IViewingDataSource<DisplayRecord> = {
      SourceKind: 'runtime',
      Schema: schema,
      Capabilities: {
        CanRead: true,
        CanCreate: false,
        CanUpdate: false,
        CanDelete: false,
        SupportsPagination: false,
        SupportsServerSort: false,
        SupportsServerFilter: false,
        SupportsSearch: true,
        SupportsParameters: false,
      },
      Load: () =>
        new Promise<ViewingDataLoadResult<DisplayRecord>>((resolvePromise) => {
          resolveLoad = resolvePromise;
        }),
      GetDisplayConfiguration: () => ({
        enabledViewTypeIds: ['Kanban'],
        viewTypeConfigs: [{ viewTypeId: 'Kanban', config: { groupByField: 'Status' } }],
      }),
    };

    component.DataSource = asyncSource;
    fixture.detectChanges();
    resolveLoad({
      Success: true,
      Rows: [{ ID: '4', Name: 'Async Loaded Card', Status: 'Done' }],
      RowCount: 1,
      TotalRowCount: 1,
      Schema: schema,
    });
    await fixture.whenStable();
    fixture.detectChanges();
    expect(text()).toContain('Async Loaded Card');
  });

  it('F-2: supports real MJ: View Types UUIDs for enabledViewTypeIds, delegation, and ConfigChange writeback', () => {
    const viewTypes = loadRealViewTypes();
    const gridId = viewTypes.find((v) => v.Name === 'Grid')!.ID;
    const kanbanId = viewTypes.find((v) => v.Name === 'Kanban')!.ID;
    const timelineId = viewTypes.find((v) => v.Name === 'Timeline')!.ID;

    component.ViewTypes = viewTypes;
    component.Schema = makeSchema();
    component.Data = makeRows();
    component.DisplayConfiguration = {
      enabledViewTypeIds: [gridId.toLowerCase(), kanbanId.toUpperCase(), timelineId],
      viewTypeConfigs: [
        { viewTypeId: kanbanId.toLowerCase(), config: { groupByField: 'Status' } },
        {
          viewTypeId: timelineId.toUpperCase(),
          config: { layoutMode: 'gantt', dateFieldName: 'StartDate', endDateFieldName: 'EndDate' },
        },
      ],
    };
    fixture.detectChanges();

    expect(component.AvailableViewTypes.map((o) => o.ViewTypeName)).toEqual(['Grid', 'Timeline', 'Kanban']);
    expect(component.SwitchViewType(kanbanId.toUpperCase())).toBe(true);
    fixture.detectChanges();
    expect(component.ActiveRendererInstance).toBeInstanceOf(KanbanDataRendererComponent);
    expect(component.GetActiveViewConfig()['groupByField']).toBe('Status');

    // ConfigChange writes back under existing UUID without creating a duplicate name entry
    const emitted: IDisplayConfiguration[] = [];
    component.DisplayConfigurationChange.subscribe((cfg) => {
      emitted.push(cfg);
    });
    component.ActiveRendererInstance!.ConfigChange.emit({ groupByField: 'Status', compactMode: true });
    expect(emitted).toHaveLength(1);
    expect(emitted[0].viewTypeConfigs).toHaveLength(2);
    expect(emitted[0].viewTypeConfigs?.[0].viewTypeId).toBe(kanbanId.toLowerCase());
    expect(emitted[0].viewTypeConfigs?.[0].config).toEqual({ groupByField: 'Status', compactMode: true });

    // Timeline UUID entry with layoutMode: gantt delegates cleanly to Gantt
    expect(component.SwitchViewType(timelineId.toLowerCase())).toBe(true);
    fixture.detectChanges();
    expect(component.ActiveViewType).toBe('Gantt');
    expect(component.DelegatedFromTimeline).toBe(true);
    expect(component.ActiveRendererInstance).toBeInstanceOf(GanttDataRendererComponent);
    expect(component.GetActiveViewConfig()['startDateField']).toBe('StartDate');
  });

  it('F-2: does not mount Grid when UUID enabledViewTypeIds match zero options', () => {
    const viewTypes = loadRealViewTypes();
    component.ViewTypes = viewTypes;
    component.Schema = makeSchema();
    component.Data = makeRows();
    component.DisplayConfiguration = {
      enabledViewTypeIds: ['00000000-0000-0000-0000-000000000000'],
    };
    fixture.detectChanges();

    expect(component.AvailableViewTypes).toEqual([]);
    expect(component.ActiveRendererInstance).toBeNull();
  });

  it('F-2: resolves UUID-keyed config using default Metadata.Provider when ViewTypes and Provider inputs are omitted', async () => {
    const viewTypes = loadRealViewTypes();
    const gridId = viewTypes.find((v) => v.Name === 'Grid')!.ID;
    const kanbanId = viewTypes.find((v) => v.Name === 'Kanban')!.ID;
    const mockUser = { ID: 'user-1', Name: 'Test User' } as UserInfo;
    const mockDefaultProvider = { CurrentUser: mockUser } as IMetadataProvider;
    const providerSpy = vi.spyOn(Metadata, 'Provider', 'get').mockReturnValue(mockDefaultProvider);

    let loadedRows: ViewTypeRegistryCore['ViewTypes'] = [];
    const viewTypesSpy = vi.spyOn(ViewTypeRegistryCore.Instance, 'ViewTypes', 'get').mockImplementation(() => loadedRows);
    let resolveConfig!: () => void;
    const configSpy = vi.spyOn(ViewTypeRegistryCore.Instance, 'Config').mockImplementation(
      () =>
        new Promise<void>((resolvePromise) => {
          resolveConfig = () => {
            loadedRows = viewTypes as ViewTypeRegistryCore['ViewTypes'];
            resolvePromise();
          };
        }),
    );

    try {
      expect(component.Provider).toBeNull();
      expect(component.ViewTypes).toBeNull();

      component.Schema = makeSchema();
      component.Data = makeRows();
      component.DisplayConfiguration = {
        enabledViewTypeIds: [gridId.toLowerCase(), kanbanId.toUpperCase()],
        viewTypeConfigs: [
          { viewTypeId: kanbanId.toLowerCase(), config: { groupByField: 'Status' } },
        ],
      };
      component.ActiveViewType = kanbanId.toUpperCase();
      fixture.detectChanges();

      expect(configSpy).toHaveBeenCalledTimes(1);
      expect(configSpy).toHaveBeenCalledWith(false, mockUser, mockDefaultProvider);
      expect(component.AvailableViewTypes).toEqual([]);
      expect(component.ActiveRendererInstance).toBeNull();

      resolveConfig();
      await fixture.whenStable();
      fixture.detectChanges();

      expect(component.AvailableViewTypes.map((o) => o.ViewTypeName)).toEqual(['Grid', 'Kanban']);
      expect(component.ActiveViewType).toBe('Kanban');
      expect(component.ActiveRendererInstance).toBeInstanceOf(KanbanDataRendererComponent);
      expect(component.GetActiveViewConfig()['groupByField']).toBe('Status');
      const text = (fixture.nativeElement as HTMLElement).textContent ?? '';
      expect(text).toContain('Design API');
      expect(text).toContain('Build UI');
    } finally {
      configSpy.mockRestore();
      viewTypesSpy.mockRestore();
      providerSpy.mockRestore();
    }
  });

  it('F-2: returns early after ViewTypes Config await when component was destroyed', async () => {
    const viewTypes = loadRealViewTypes();
    const kanbanId = viewTypes.find((v) => v.Name === 'Kanban')!.ID;
    const mockUser = { ID: 'user-1', Name: 'Test User' } as UserInfo;
    const mockDefaultProvider = { CurrentUser: mockUser } as IMetadataProvider;
    const providerSpy = vi.spyOn(Metadata, 'Provider', 'get').mockReturnValue(mockDefaultProvider);

    let loadedRows: ViewTypeRegistryCore['ViewTypes'] = [];
    const viewTypesSpy = vi.spyOn(ViewTypeRegistryCore.Instance, 'ViewTypes', 'get').mockImplementation(() => loadedRows);
    let resolveConfig!: () => void;
    const configSpy = vi.spyOn(ViewTypeRegistryCore.Instance, 'Config').mockImplementation(
      () =>
        new Promise<void>((resolvePromise) => {
          resolveConfig = () => {
            loadedRows = viewTypes as ViewTypeRegistryCore['ViewTypes'];
            resolvePromise();
          };
        }),
    );

    try {
      component.Schema = makeSchema();
      component.Data = makeRows();
      component.DisplayConfiguration = { enabledViewTypeIds: [kanbanId] };
      component.ActiveViewType = kanbanId;
      fixture.detectChanges();

      expect(configSpy).toHaveBeenCalledTimes(1);
      fixture.destroy();

      resolveConfig();
      await Promise.resolve();
      await Promise.resolve();

      expect(component.AvailableViewTypes).toEqual([]);
      expect(component.ActiveRendererInstance).toBeNull();
    } finally {
      configSpy.mockRestore();
      viewTypesSpy.mockRestore();
      providerSpy.mockRestore();
    }
  });

  it('F-4: reloads DataSource on ClearUniversalFilters, SetClientFilter, SetSort, and debounced SetSearchText', async () => {
    vi.useFakeTimers();
    const schema = makeSchema();
    const allRows: DisplayRecord[] = [
      { ID: '1', Name: 'Alpha', Status: 'Open', Priority: 2 },
      { ID: '2', Name: 'Beta', Status: 'Done', Priority: 1 },
    ];
    const loadSpy = vi.fn(async (params?: ViewingDataLoadRequest): Promise<ViewingDataLoadResult<DisplayRecord>> => {
      const q = (params?.SearchText ?? '').trim().toLowerCase();
      const filtered = q ? allRows.filter((r) => String(r['Name']).toLowerCase().includes(q)) : allRows;
      return {
        Success: true,
        Rows: filtered,
        RowCount: filtered.length,
        TotalRowCount: filtered.length,
        Schema: schema,
      };
    });

    const source: IViewingDataSource<DisplayRecord> = {
      SourceKind: 'runtime',
      Schema: schema,
      Capabilities: {
        CanRead: true,
        CanCreate: false,
        CanUpdate: false,
        CanDelete: false,
        SupportsPagination: false,
        SupportsServerSort: true,
        SupportsServerFilter: true,
        SupportsSearch: true,
        SupportsParameters: false,
      },
      Load: loadSpy,
      GetDisplayConfiguration: () => ({
        enabledViewTypeIds: ['Kanban'],
        universalSettings: { searchText: 'Alpha' },
        viewTypeConfigs: [{ viewTypeId: 'Kanban', config: { groupByField: 'Status' } }],
      }),
    };

    component.DataSource = source;
    fixture.detectChanges();
    await Promise.resolve();
    await Promise.resolve();
    fixture.detectChanges();

    const text = (): string => (fixture.nativeElement as HTMLElement).textContent ?? '';
    expect(loadSpy).toHaveBeenCalledTimes(1);
    expect(component.RefinedData.map((r) => r['Name'])).toEqual(['Alpha']);
    expect(text()).toContain('Alpha');
    expect(text()).not.toContain('Beta');

    // ClearUniversalFilters immediately reloads DataSource and restores Beta in DOM
    component.ClearUniversalFilters();
    await Promise.resolve();
    await Promise.resolve();
    fixture.detectChanges();
    expect(loadSpy).toHaveBeenCalledTimes(2);
    expect(loadSpy).toHaveBeenLastCalledWith(expect.objectContaining({ SearchText: '', ClientFilter: null }));
    expect(component.RefinedData.map((r) => r['Name'])).toEqual(['Alpha', 'Beta']);
    expect(text()).toContain('Beta');

    // SetClientFilter reloads immediately
    component.SetClientFilter({ logic: 'and', filters: [{ field: 'Status', operator: 'eq', value: 'Open' }] });
    await Promise.resolve();
    await Promise.resolve();
    expect(loadSpy).toHaveBeenCalledTimes(3);

    // SetSort reloads immediately
    component.SetSort([{ field: 'Priority', direction: 'asc' }]);
    await Promise.resolve();
    await Promise.resolve();
    expect(loadSpy).toHaveBeenCalledTimes(4);

    // SetSearchText debounces reload (clear Status='Open' filter first so Beta with Status='Done' matches)
    component.ClearUniversalFilters();
    await Promise.resolve();
    await Promise.resolve();
    const countBeforeSearch = loadSpy.mock.calls.length;
    component.SetSearchText('Bet');
    expect(loadSpy).toHaveBeenCalledTimes(countBeforeSearch);
    await vi.advanceTimersByTimeAsync(250);
    await Promise.resolve();
    expect(loadSpy).toHaveBeenCalledTimes(countBeforeSearch + 1);
    expect(loadSpy).toHaveBeenLastCalledWith(expect.objectContaining({ SearchText: 'Bet' }));
    fixture.detectChanges();
    expect(text()).toContain('Beta');
    expect(text()).not.toContain('Alpha');
  });

  it("loading a saved view with SortState and re-syncing Schema/DisplayConfiguration never recurses or emits duplicate DataRequest", () => {
    const fixture = TestBed.createComponent(MJDataViewerComponent);
    const component = fixture.componentInstance;
    const dataReqSpy = vi.fn();
    component.DataRequest.subscribe(dataReqSpy);

    const sampleSchema = makeSchema();
    component.Schema = sampleSchema;
    component.Data = makeRows();
    component.ActiveViewType = "Grid";
    component.DisplayConfiguration = {
      universalSettings: {
        sort: [{ field: "Name", direction: "asc" as const }],
      },
      viewTypeConfigs: [],
    };
    fixture.detectChanges();

    // Simulate parent <mj-entity-viewer> repeatedly syncing equivalent Schema & DisplayConfiguration
    for (let i = 0; i < 5; i++) {
      component.Schema = { ...sampleSchema, Fields: [...sampleSchema.Fields] };
      component.DisplayConfiguration = {
        universalSettings: { sort: [{ field: "Name", direction: "asc" }] },
        viewTypeConfigs: [],
      };
      fixture.detectChanges();
    }

    expect(dataReqSpy).toHaveBeenCalledTimes(0);
  });

  it('opens a filtered drilldown from a pie legend with an inferred category field', () => {
    const fixture = TestBed.createComponent(MJDataViewerComponent);
    const viewer = fixture.componentInstance;
    viewer.Schema = makeSchema();
    viewer.Data = makeRows();
    viewer.ActiveViewType = 'Chart';
    viewer.DisplayConfiguration = {
      viewTypeConfigs: [{ viewTypeId: 'Chart', config: { chartType: 'pie' } }],
    };
    const onFilter = vi.fn();
    viewer.DrilldownRequested.subscribe(onFilter);
    fixture.detectChanges();

    const host: HTMLElement = fixture.nativeElement;
    const legend = host.querySelector<HTMLButtonElement>('[data-category-legend="Done"]');
    expect(legend).toBeTruthy();
    legend!.click();
    fixture.detectChanges();

    expect(viewer.HasDrilldownTabs).toBe(true);
    const openGrid = host.querySelector<HTMLButtonElement>('[data-testid=chart-drilldown-open-grid-btn]');
    expect(openGrid).toBeTruthy();
    openGrid!.click();
    expect(onFilter).toHaveBeenCalledWith(expect.objectContaining({
      Filters: [expect.objectContaining({ Field: 'Status', Value: 'Done' })],
    }));
  });

  it("opens color-matched multi-tab drilldown pane below Chart for date buckets and emits SQL DateRanges on Open as Grid Filter", () => {
    const fixture = TestBed.createComponent(MJDataViewerComponent);
    const component = fixture.componentInstance;
    const drillSpy = vi.fn();
    component.DrilldownRequested.subscribe(drillSpy);

    const orderSchema: IMJDatasetSchema = {
      SourceKind: "entity",
      Name: "Order Headers",
      DisplayName: "Order Headers",
      KeyFields: ["ID"],
      TitleField: "OrderNumber",
      Fields: [
        { Name: "ID", DisplayName: "ID", DataType: "uuid", IsKey: true },
        { Name: "OrderNumber", DisplayName: "Order Number", DataType: "string", SemanticRole: "title" },
        { Name: "OrderDate", DisplayName: "Order Date", DataType: "datetime" },
        { Name: "Total", DisplayName: "Total", DataType: "number" },
      ],
    };
    component.Schema = orderSchema;
    component.Data = [
      { ID: "1", OrderNumber: "ORD-1", OrderDate: "2025-12-05T10:00:00Z", Total: 120 },
      { ID: "2", OrderNumber: "ORD-2", OrderDate: "2025-12-18T12:00:00Z", Total: 240 },
      { ID: "3", OrderNumber: "ORD-3", OrderDate: "2025-11-10T09:00:00Z", Total: 90 },
    ];
    component.ActiveViewType = "Chart";
    component.DisplayConfiguration = {
      viewTypeConfigs: [{ viewTypeId: "Chart", config: { chartType: "bar", categoryField: "OrderDate", valueField: "Total", op: "sum", dateBucket: "month" } }],
    };
    fixture.detectChanges();

    // Simulate clicking 2025-12 bar then 2025-11 bar -> opens 2 tabs inline below Chart (0 jumps to Grid!)
    const handler = (component as unknown as { handleRendererDrilldown: (r: unknown) => void }).handleRendererDrilldown.bind(component);
    handler({ Label: "2025-12", AccentColor: "var(--mj-viz-1)", Filters: [{ Field: "OrderDate", Value: "2025-12" }] });
    handler({ Label: "2025-11", AccentColor: "var(--mj-viz-2)", Filters: [{ Field: "OrderDate", Value: "2025-11" }] });
    fixture.detectChanges();

    expect(drillSpy).toHaveBeenCalledTimes(0);
    expect(component.HasDrilldownTabs).toBe(true);
    const tabs = fixture.nativeElement.querySelectorAll("[data-testid=drilldown-tab]");
    expect(tabs.length).toBe(2);

    // Click Open as Grid Filter on active tab (2025-11) -> emits SQL-safe half-open DateRanges!
    const openGridBtn = fixture.nativeElement.querySelector("[data-testid=chart-drilldown-open-grid-btn]") as HTMLButtonElement;
    expect(openGridBtn).toBeTruthy();
    openGridBtn.click();
    expect(drillSpy).toHaveBeenCalledTimes(1);
    expect(drillSpy.mock.calls[0][0].DateRanges).toEqual([
      { Field: "OrderDate", StartDate: "2025-11-01", EndExclusiveDate: "2025-12-01" },
    ]);
  });
});
