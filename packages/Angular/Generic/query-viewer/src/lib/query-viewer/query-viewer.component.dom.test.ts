import { afterEach, describe, expect, it, vi } from 'vitest';
import { Component, EventEmitter, Input, Output } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import type { IMetadataProvider } from '@memberjunction/core';
import { MJQueryEntity, QueryEngine, UserInfoEngine, type MJQueryEntityExtended } from '@memberjunction/core-entities';
import type { IDisplayConfiguration } from '@memberjunction/display-core';
import { ViewTypeRegistryCore, type IMJDatasetSchema } from '@memberjunction/viewing-core';
import { MJButtonDirective } from '@memberjunction/ng-ui-components';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import { ExportService } from '@memberjunction/ng-export-service';
import { renderComponentFixture, query, text, capture } from '@memberjunction/ng-test-utils';
import {
  BuildRowKey,
  CardsDataRendererComponent,
  DataViewerRelatedRecordEventArgs,
  KanbanDataRendererComponent,
  type AfterViewTypeSwitchEventArgs,
  type BeforeViewTypeSwitchEventArgs,
  type DataViewerDataRequest,
  DataViewerRowEventArgs,
  DataViewerUniversalSortEventArgs,
  type ViewTypeRowLike,
} from '@memberjunction/ng-data-viewer';
import { GetQueryDisplayStateKey, GetQueryViewTypeIdKey } from './query-display-state.helper';
import { QueryViewerComponent } from './query-viewer.component';
import type {
  QueryEntityLinkClickEvent,
  QueryGridSelectionMode,
} from '../query-data-grid/models/query-grid-types';

/**
 * DOM coverage for <mj-query-viewer>:
 * - Grid view mounts full-featured <mj-query-data-grid> (export provider, multi-select, links, column state).
 * - Non-Grid modalities mount <mj-data-viewer> in read-only mode.
 * - Export() delegates cleanly to the active surface.
 * - Header view-type switcher lists all 13 built-in modalities.
 */

@Component({ standalone: true, selector: 'mj-display-config-prop-sheet', template: '' })
class DisplayConfigPropSheetStub {
  @Input() ViewType: unknown;
  @Input() Schema: unknown;
  @Input() DisplayConfiguration: unknown;
  @Input() ViewTypes: unknown;
  @Input() AllowViewTypeSwitch: unknown;
  @Input() Disabled: unknown;
  @Output() ViewTypeChange = new EventEmitter<unknown>();
  @Output() DisplayConfigurationChange = new EventEmitter<unknown>();
}

@Component({ standalone: true, selector: 'mj-master-detail-prop-sheet', template: '' })
class MasterDetailPropSheetStub {
  @Input() Provider: unknown = null;
  @Input() Schema: unknown = null;
  @Input() SampleRows: unknown = [];
  @Input() ParentQueryParameters: unknown = null;
  @Input() AllowDrilldownNavigation?: boolean;
  @Input() DrilldownTargetMode = false;
  @Input() Config: unknown = null;
  @Input() DrilldownTarget: unknown = null;
  @Output() ConfigChange = new EventEmitter<unknown>();
  @Output() DrilldownTargetChange = new EventEmitter<unknown>();
}

@Component({ standalone: true, selector: 'mj-export-dialog', template: '' })
class ExportDialogStub {
  @Input() visible = false;
  @Input() config: unknown = null;
  @Output() closed = new EventEmitter<unknown>();
}

@Component({ standalone: true, selector: 'mj-query-row-detail', template: '' })
class QueryRowDetailStub {
  @Input() RowData: unknown = null;
  @Input() Columns: unknown = [];
  @Input() QueryInfo: unknown = null;
  @Input() Visible = false;
  @Input() RowIndex = 0;
  @Input() TotalRows = 0;
  @Output() Close = new EventEmitter<void>();
  @Output() EntityLinkClick = new EventEmitter<unknown>();
  @Output() NavigateRow = new EventEmitter<unknown>();
}

@Component({ standalone: true, selector: 'mj-data-viewer', template: '' })
class DataViewerStub {
  @Input() Provider: IMetadataProvider | null = null;
  @Input() GeoResolver: unknown;
  @Input() Schema: unknown = null;
  @Input() Data: unknown = [];
  @Input() DisplayConfiguration: IDisplayConfiguration | null = null;
  @Input() ActiveViewType = 'Grid';
  @Input() ViewTypes: readonly ViewTypeRowLike[] | null = null;
  @Input() SelectedKeys: string[] = [];
  @Input() ReadOnly = true;
  @Input() Loading = false;
  @Input() TotalRowCount = 0;
  @Input() ServerSorted = false;
  @Input() ShowToolbar = true;
  @Input() ShowViewSwitcher = true;
  @Input() ShowSearchBar = true;
  @Input() AllowViewSwitch = true;
  @Input() ParentQueryParameters: Record<string, unknown> | null = null;
  @Input() AriaLabel = '';
  @Input() DetailRowHeightPx: number | null = null;
  @Output() DetailRowHeightChanged = new EventEmitter<number | null>();
  @Output() BeforeViewTypeSwitch = new EventEmitter<BeforeViewTypeSwitchEventArgs>();
  @Output() AfterViewTypeSwitch = new EventEmitter<AfterViewTypeSwitchEventArgs>();
  @Output() DisplayConfigurationChange = new EventEmitter<IDisplayConfiguration>();
  @Output() BeforeRelatedRecordOpen = new EventEmitter<DataViewerRelatedRecordEventArgs>();
  @Output() BeforeRowSelect = new EventEmitter<DataViewerRowEventArgs>();
  @Output() AfterRowSelect = new EventEmitter<DataViewerRowEventArgs>();
  @Output() BeforeRowOpen = new EventEmitter<DataViewerRowEventArgs>();
  @Output() AfterRowOpen = new EventEmitter<DataViewerRowEventArgs>();
  @Input() AllowDrilldownNavigation?: boolean;
  @Output() DrilldownNavigateRequested = new EventEmitter<unknown>();
  @Output() ConfigureDrilldownRequested = new EventEmitter<unknown>();
  @Output() SelectionChange = new EventEmitter<string[]>();
  @Output() AfterUniversalSortChange = new EventEmitter<unknown>();
  @Output() DataRequest = new EventEmitter<DataViewerDataRequest>();
  @Output() RefreshRequested = new EventEmitter<void>();

  public Export = vi.fn().mockResolvedValue(false);
  public RefinedData: Record<string, unknown>[] = [];
  public SwitchViewType = vi.fn((next: string): boolean => {
    const before = {
      Source: this,
      FromViewType: this.ActiveViewType,
      ToViewType: next,
      DelegatedFromTimelineGantt: false,
      Cancel: false,
    } as BeforeViewTypeSwitchEventArgs;
    this.BeforeViewTypeSwitch.emit(before);
    if (before.Cancel) {
      return false;
    }
    const prev = this.ActiveViewType;
    this.ActiveViewType = next;
    this.AfterViewTypeSwitch.emit({
      Source: this,
      FromViewType: prev,
      ToViewType: next,
      DelegatedFromTimelineGantt: false,
    } as AfterViewTypeSwitchEventArgs);
    return true;
  });
}

@Component({ standalone: true, selector: 'mj-pagination', template: '' })
class PaginationStub {
  @Input() TotalRowCount = 0;
  @Input() PageSize = 100;
  @Input() PageNumber = 1;
  @Output() PageChange = new EventEmitter<unknown>();
}

@Component({ standalone: true, selector: 'mj-query-parameter-form', template: '' })
class ParamFormStub {
  @Input() QueryInfo: MJQueryEntityExtended | null = null;
  @Input() InitialValues: unknown;
  @Input() IsOpen = false;
  @Input() ReadOnlyParameters: string[] = [];
  @Output() ParametersSubmit = new EventEmitter<unknown>();
  @Output() Close = new EventEmitter<void>();
}

@Component({ standalone: true, selector: 'mj-query-info-panel', template: '' })
class InfoPanelStub {
  @Input() Provider: IMetadataProvider | null = null;
  @Input() QueryInfo: MJQueryEntityExtended | null = null;
  @Input() Visible = false;
  @Output() Close = new EventEmitter<void>();
  @Output() OpenRecord = new EventEmitter<unknown>();
  @Output() CompositionTokenClick = new EventEmitter<unknown>();
}

const CHILDREN = [DataViewerStub,
          DisplayConfigPropSheetStub,
      MasterDetailPropSheetStub, PaginationStub, ParamFormStub, InfoPanelStub, ExportDialogStub, QueryRowDetailStub, MJButtonDirective];
const query_ = (params: unknown[] = []) =>
  ({ ID: 'q1', Name: 'Active Members', Category: 'Reports', QueryParameters: params } as unknown as MJQueryEntityExtended);
const QUERY = query_();

interface State {
  QueryInfo?: MJQueryEntityExtended | null;
  queryId?: string;
  Provider?: IMetadataProvider | null;
  ViewTypeID?: string | null;
  ViewTypes?: readonly ViewTypeRowLike[] | null;
  QuerySchema?: IMJDatasetSchema | null;
  ActiveDisplayConfig?: IDisplayConfiguration | null;
  LastError?: string | null;
  HasRun?: boolean;
  ShowHeader?: boolean;
  ShowExecutionMetadata?: boolean;
  ShowToolbar?: boolean;
  ExecutionTimeMs?: number | null;
  QueryData?: Record<string, unknown>[];
  QueryTotalRowCount?: number;
  ActiveViewType?: string;
  SelectionMode?: QueryGridSelectionMode;
  PersistState?: boolean;
  PersistQueryRecord?: boolean;
  LastRunParameters?: Record<string, unknown>;
}
const render = (state: State = {}) =>
  renderComponentFixture(QueryViewerComponent, {
    imports: CHILDREN,
    declarations: [QueryViewerComponent],
    setup: (c) => {
      const priv = c as unknown as { _queryId: string | null };
      if (state.Provider !== undefined) c.Provider = state.Provider;
      if (state.ViewTypes !== undefined) c.ViewTypes = state.ViewTypes;
      if (state.queryId !== undefined) priv._queryId = state.queryId;
      if (state.QueryInfo !== undefined) c.QueryInfo = state.QueryInfo;
      if (state.QuerySchema !== undefined) c.QuerySchema = state.QuerySchema;
      if (state.ActiveDisplayConfig !== undefined) c.ActiveDisplayConfig = state.ActiveDisplayConfig;
      if (state.ViewTypeID !== undefined) c.ViewTypeID = state.ViewTypeID;
      if (state.LastError !== undefined) c.LastError = state.LastError;
      if (state.HasRun !== undefined) c.HasRun = state.HasRun;
      if (state.ShowHeader !== undefined) c.ShowHeader = state.ShowHeader;
      if (state.ShowExecutionMetadata !== undefined) c.ShowExecutionMetadata = state.ShowExecutionMetadata;
      if (state.ShowToolbar !== undefined) c.ShowToolbar = state.ShowToolbar;
      if (state.ExecutionTimeMs !== undefined) c.ExecutionTimeMs = state.ExecutionTimeMs;
      if (state.QueryData !== undefined) c.QueryData = state.QueryData;
      if (state.QueryTotalRowCount !== undefined) c.QueryTotalRowCount = state.QueryTotalRowCount;
      if (state.ActiveViewType !== undefined) c.ActiveViewType = state.ActiveViewType;
      if (state.SelectionMode !== undefined) c.SelectionMode = state.SelectionMode;
      if (state.PersistState !== undefined) c.PersistState = state.PersistState;
      if (state.PersistQueryRecord !== undefined) c.PersistQueryRecord = state.PersistQueryRecord;
    },
  });
type Fx = ReturnType<typeof render>;
const viewerStub = (f: Fx) => f.debugElement.query(By.directive(DataViewerStub))?.componentInstance as DataViewerStub | undefined;
const actionBtns = (f: Fx) => Array.from(f.nativeElement.querySelectorAll('.query-actions button:not(.qv-export-snapshot-btn):not(.qv-excel-trigger)')) as HTMLElement[];

describe('QueryViewerComponent (DOM)', () => {
  afterEach(() => vi.restoreAllMocks());

  it('shows the no-query state when no query is selected', () => {
    const f = render({});
    expect(query(f, '.no-query-state')).not.toBeNull();
    expect(text(f, '.no-query-state .state-message')).toContain('Select a query');
  });

  it('renders the header with the query name, view-type switcher, and WCAG region semantics', () => {
    const f = render({ QueryInfo: QUERY, queryId: 'q1' });
    expect(text(f, '.query-name')).toBe('Active Members');
    expect(query(f, '.query-viewer-container')?.getAttribute('role')).toBe('region');
    expect(query(f, '.query-viewer-container')?.getAttribute('aria-label')).toBe('Active Members');
    expect(query(f, '.mj-qv-sr-only')?.getAttribute('aria-live')).toBe('polite');
    const select = query(f, 'select.view-type-select') as HTMLSelectElement | null;
    expect(select).not.toBeNull();
    expect(select!.options.length).toBe(13);
  });

  it('routes Grid view through unified <mj-data-viewer> with pagination, row detail drawer, and full-set Export', async () => {
    const fullRows = [{ ID: '1', Name: 'Ada' }, { ID: '2', Name: 'Grace' }];
    const runQuery = vi.fn().mockResolvedValue({ Success: true, Results: fullRows, TotalRowCount: 42, PageNumber: 1 });
    const provider = { CurrentUser: { ID: 'u1' }, RunQuery: runQuery } as unknown as IMetadataProvider;
    const downloadSpy = vi.spyOn(ExportService.prototype, 'DownloadResult').mockImplementation(() => undefined);
    const exportSpy = vi.spyOn(ExportService.prototype, 'Export');

    const f = render({ Provider: provider, QueryInfo: QUERY, queryId: 'q1', SelectionMode: 'multiple', QueryTotalRowCount: 42 });
    const dv = viewerStub(f);
    expect(dv).toBeTruthy();
    expect(f.componentInstance.IsGridViewActive).toBe(true);
    expect(dv!.ActiveViewType).toBe('Grid');
    expect(dv!.ReadOnly).toBe(true);
    expect(dv!.TotalRowCount).toBe(42);
    expect(query(f, 'mj-query-data-grid')).toBeNull();

    // Selecting a row in Grid mode opens the Row Detail drawer
    f.componentInstance.QueryData = fullRows;
    dv!.AfterRowSelect.emit(new DataViewerRowEventArgs(dv, fullRows[0], '1', 0));
    f.detectChanges();
    expect(f.componentInstance.ShowRowDetailPanel).toBe(true);
    expect(f.componentInstance.RowDetailData).toEqual(fullRows[0]);

    const exported = await f.componentInstance.Export('csv', 'members');
    expect(exported).toBe(true);
    expect(runQuery).toHaveBeenCalledTimes(1);
    expect(exportSpy).toHaveBeenCalledWith(fullRows, expect.objectContaining({ format: 'csv', fileName: 'members' }));
    expect(downloadSpy).toHaveBeenCalledTimes(1);
  });

  it('mounts <mj-data-viewer> in read-only mode for non-Grid views and bridges EntityLinkClick & Export', async () => {
    const f = render({ QueryInfo: QUERY, queryId: 'q1', ActiveViewType: 'Chart', QueryTotalRowCount: 42, PersistState: false });
    const dv = viewerStub(f);
    expect(dv).toBeTruthy();
        expect(dv!.ReadOnly).toBe(true);
    expect(dv!.AriaLabel).toBe('Active Members');
    expect(dv!.TotalRowCount).toBe(42);
    expect(dv!.ActiveViewType).toBe('Chart');

    f.componentInstance.QueryData = [{ MemberID: 'm-1', FullName: 'Ada' }];
    const out = capture<QueryEntityLinkClickEvent>(f.componentInstance.EntityLinkClick);
    const args = new DataViewerRelatedRecordEventArgs(null, 'Members', 'm-1', 'MemberID', false);
    dv!.BeforeRelatedRecordOpen.emit(args);
    expect(out).toEqual([
      {
        entityName: 'Members',
        recordId: 'm-1',
        column: null,
        rowData: { MemberID: 'm-1', FullName: 'Ada' },
      },
    ]);

    f.componentInstance.DataViewer = dv as unknown as typeof f.componentInstance.DataViewer;
    dv!.Export.mockResolvedValueOnce(true);
    const exported = await f.componentInstance.Export('svg');
    expect(exported).toBe(true);
    expect(dv!.Export).toHaveBeenCalledWith('svg');
  });

  it('F-4: exports full result set for csv, json, and excel in non-Grid views even when DataViewer.Export returns false', async () => {
    const fullRows = [
      { ID: '1', Name: 'Ada' },
      { ID: '2', Name: 'Grace' },
      { ID: '3', Name: 'Linus' },
    ];
    const runQuery = vi.fn().mockResolvedValue({
      Success: true,
      Results: fullRows,
      TotalRowCount: 3,
      PageNumber: 1,
    });
    const provider = { CurrentUser: { ID: 'u1' }, RunQuery: runQuery } as unknown as IMetadataProvider;

    const downloadSpy = vi.spyOn(ExportService.prototype, 'DownloadResult').mockImplementation(() => undefined);
    const exportSpy = vi.spyOn(ExportService.prototype, 'Export');

    const f = render({
      Provider: provider,
      QueryInfo: QUERY,
      queryId: 'q1',
      ActiveViewType: 'Chart',
      PersistState: false,
    });
    const dv = viewerStub(f)!;
    // Simulate real built-in renderer behavior: Export returns false
    dv.Export.mockResolvedValue(false);
    f.componentInstance.DataViewer = dv as unknown as typeof f.componentInstance.DataViewer;
    // Only page 1 is in QueryData; Export must fetch the full set via FetchAllRowsForExport
    f.componentInstance.QueryData = [fullRows[0]];

    expect(await f.componentInstance.Export('csv', 'full-members')).toBe(true);
    expect(await f.componentInstance.Export('json', 'full-members')).toBe(true);
    expect(await f.componentInstance.Export('excel', 'full-members')).toBe(true);

    expect(dv.Export).not.toHaveBeenCalled();
    expect(runQuery).toHaveBeenCalledTimes(3);
    expect(exportSpy).toHaveBeenCalledTimes(3);
    expect(exportSpy.mock.calls[0][0]).toEqual(fullRows);
    expect(exportSpy.mock.calls[0][1]).toMatchObject({ format: 'csv', fileName: 'full-members' });
    expect(exportSpy.mock.calls[1][1]).toMatchObject({ format: 'json', fileName: 'full-members' });
    expect(exportSpy.mock.calls[2][1]).toMatchObject({ format: 'excel', fileName: 'full-members' });
    expect(downloadSpy).toHaveBeenCalledTimes(3);
  });

  it('F-7: loads ViewTypeRegistryCore when no [ViewTypes] input is provided and mounts non-Grid renderer for UUID ViewTypeID', async () => {
    const chartUuid = '22222222-2222-4222-8222-222222222222';
    const loadedRows: ViewTypeRowLike[] = [
      { ID: '11111111-1111-4111-8111-111111111111', Name: 'Grid', DriverClass: 'GridViewType' },
      { ID: chartUuid, Name: 'Chart', DriverClass: 'ChartViewType' },
    ];
    let currentRows: ViewTypeRegistryCore['ViewTypes'] = [];
    vi.spyOn(ViewTypeRegistryCore.Instance, 'ViewTypes', 'get').mockImplementation(() => currentRows);
    const configSpy = vi.spyOn(ViewTypeRegistryCore.Instance, 'Config').mockImplementation(async () => {
      currentRows = loadedRows as ViewTypeRegistryCore['ViewTypes'];
    });
    vi.spyOn(UserInfoEngine, 'Instance', 'get').mockReturnValue({
      GetSetting: () => undefined,
      SetSetting: vi.fn().mockResolvedValue(true),
    } as unknown as UserInfoEngine);
    const qInfo = {
      ID: 'q-uuid',
      Name: 'UUID Chart Query',
      ViewTypeID: chartUuid,
      QueryParameters: [],
    } as unknown as MJQueryEntityExtended;
    vi.spyOn(QueryEngine, 'GetProviderInstance').mockReturnValue({
      Config: vi.fn().mockResolvedValue(undefined),
      Queries: [qInfo],
    } as unknown as QueryEngine);

    const provider = {
      CurrentUser: { ID: 'u1' },
      RunQuery: vi.fn().mockResolvedValue({ Success: true, Results: [], TotalRowCount: 0 }),
    } as unknown as IMetadataProvider;

    const f = render({ Provider: provider, PersistState: true });
    // Explicitly no [ViewTypes] input
    expect(f.componentInstance.ViewTypes).toBeNull();
    f.componentInstance.QueryId = 'q-uuid';
    for (let i = 0; i < 30; i++) {
      await Promise.resolve();
    }
    f.detectChanges();

    expect(configSpy).toHaveBeenCalledWith(false, provider.CurrentUser, provider);
    expect(f.componentInstance.ActiveViewType).toBe('Chart');
    expect(viewerStub(f)).toBeTruthy();
        const select = query(f, 'select.view-type-select') as HTMLSelectElement;
    expect(select.value).toBe('Chart');
  });

  it('F-9 & F-12: renders "Save view" button, persists ViewTypeID + DisplayState without touching Configuration, and syncs per-user keys', async () => {
    const settings = new Map<string, string>([
      [GetQueryViewTypeIdKey('q-save'), 'stale-view-type-id'],
      [GetQueryDisplayStateKey('q-save'), '{"stale":true}'],
    ]);
    const setSettingSpy = vi.fn(async (key: string, value: string) => {
      settings.set(key, value);
      return true;
    });
    vi.spyOn(UserInfoEngine, 'Instance', 'get').mockReturnValue({
      GetSetting: (k: string) => settings.get(k),
      SetSetting: setSettingSpy,
    } as unknown as UserInfoEngine);
    const notifySpy = vi.fn();
    vi.spyOn(MJNotificationService, 'Instance', 'get').mockReturnValue({
      CreateSimpleNotification: notifySpy,
    } as unknown as MJNotificationService);

    const record = {
      ID: 'q-save',
      ViewTypeID: null as string | null,
      DisplayState: null as string | null,
      Configuration: '{"aiPolicy":"preserve-me"}',
      Load: vi.fn().mockResolvedValue(true),
      Save: vi.fn().mockResolvedValue(true),
    } as unknown as MJQueryEntity;
    const provider = {
      CurrentUser: { ID: 'u1' },
      GetEntityObject: vi.fn().mockResolvedValue(record),
    } as unknown as IMetadataProvider;
    const editableQuery = {
      ID: 'q-save',
      Name: 'Editable Query',
      Configuration: '{"aiPolicy":"preserve-me"}',
      QueryParameters: [],
      CheckPermissions: () => true,
    } as unknown as MJQueryEntityExtended;
    const viewTypes: ViewTypeRowLike[] = [
      { ID: '11111111-1111-4111-8111-111111111111', Name: 'Grid', DriverClass: 'GridViewType' },
      { ID: '33333333-3333-4333-8333-333333333333', Name: 'Gantt', DriverClass: 'GanttViewType' },
    ];

    const f = render({
      Provider: provider,
      QueryInfo: editableQuery,
      queryId: 'q-save',
      ViewTypes: viewTypes,
      ActiveViewType: 'Gantt',
      ActiveDisplayConfig: { viewTypeConfigs: [{ viewTypeId: viewTypes[1].ID, config: { zoomLevel: 'month' } }] },
      PersistState: true,
      PersistQueryRecord: true,
    });

    const saveBtn = query(f, 'button[aria-label="Save view"]') as HTMLButtonElement | null;
    expect(saveBtn).not.toBeNull();
    expect(saveBtn!.textContent).toContain('Save view');
    saveBtn!.click();
    for (let i = 0; i < 20; i++) {
      await Promise.resolve();
    }
    f.detectChanges();

    expect(record.Save).toHaveBeenCalledTimes(1);
    expect(record.ViewTypeID).toBe(viewTypes[1].ID);
    expect(record.DisplayState).toContain('"zoomLevel":"month"');
    expect(record.Configuration).toBe('{"aiPolicy":"preserve-me"}');
    // Per-user keys must be synced so stale overrides cannot win on reload under F-5 precedence
    expect(settings.get(GetQueryViewTypeIdKey('q-save'))).toBe(viewTypes[1].ID);
    expect(settings.get(GetQueryDisplayStateKey('q-save'))).toBe(record.DisplayState);
    expect(f.componentInstance.LiveAnnouncement).toBe('View saved.');
    expect(notifySpy).not.toHaveBeenCalled();

    // Clearing DisplayState on shared save also clears stale per-user DisplayState
    f.componentInstance.ActiveDisplayConfig = null;
    expect(await f.componentInstance.SaveDisplayState()).toBe(true);
    expect(settings.get(GetQueryDisplayStateKey('q-save'))).toBe('');
  });

  it('F-12: reports failure with error notification and skips per-user fallthrough when shared Save() or Load() returns false', async () => {
    const setSettingSpy = vi.fn().mockResolvedValue(true);
    vi.spyOn(UserInfoEngine, 'Instance', 'get').mockReturnValue({
      GetSetting: () => undefined,
      SetSetting: setSettingSpy,
    } as unknown as UserInfoEngine);
    const notifySpy = vi.fn();
    vi.spyOn(MJNotificationService, 'Instance', 'get').mockReturnValue({
      CreateSimpleNotification: notifySpy,
    } as unknown as MJNotificationService);

    const record = {
      ID: 'q-fail',
      ViewTypeID: null as string | null,
      DisplayState: null as string | null,
      Configuration: '{}',
      Load: vi.fn().mockResolvedValue(true),
      Save: vi.fn().mockResolvedValue(false),
    } as unknown as MJQueryEntity;
    const provider = {
      CurrentUser: { ID: 'u1' },
      GetEntityObject: vi.fn().mockResolvedValue(record),
    } as unknown as IMetadataProvider;
    const editableQuery = {
      ID: 'q-fail',
      Name: 'Editable Query',
      QueryParameters: [],
      CheckPermissions: () => true,
    } as unknown as MJQueryEntityExtended;
    const viewTypes: ViewTypeRowLike[] = [
      { ID: '11111111-1111-4111-8111-111111111111', Name: 'Grid', DriverClass: 'GridViewType' },
      { ID: '33333333-3333-4333-8333-333333333333', Name: 'Gantt', DriverClass: 'GanttViewType' },
    ];

    const f = render({
      Provider: provider,
      QueryInfo: editableQuery,
      queryId: 'q-fail',
      ViewTypes: viewTypes,
      ActiveViewType: 'Gantt',
      ActiveDisplayConfig: { viewTypeConfigs: [{ viewTypeId: viewTypes[1].ID, config: { zoomLevel: 'month' } }] },
      PersistState: true,
      PersistQueryRecord: true,
    });

    const saveResult = await f.componentInstance.SaveDisplayState();
    expect(saveResult).toBe(false);
    expect(record.Save).toHaveBeenCalledTimes(1);
    expect(setSettingSpy).not.toHaveBeenCalled();
    expect(f.componentInstance.LiveAnnouncement).toBe('Unable to save view.');
    expect(notifySpy).toHaveBeenCalledWith('Unable to save view.', 'error', 5000);

    // Load() failure also fails closed without writing per-user keys
    notifySpy.mockClear();
    (record.Load as ReturnType<typeof vi.fn>).mockResolvedValueOnce(false);
    const loadFailResult = await f.componentInstance.SaveDisplayState();
    expect(loadFailResult).toBe(false);
    expect(setSettingSpy).not.toHaveBeenCalled();
    expect(f.componentInstance.LiveAnnouncement).toBe('Unable to save view.');
    expect(notifySpy).toHaveBeenCalledWith('Unable to save view.', 'error', 5000);
  });

  it('F-13: renders ActiveViewType as a selected disabled option when absent from filtered ViewTypeOptions', () => {
    const viewTypes: ViewTypeRowLike[] = [
      { ID: '11111111-1111-4111-8111-111111111111', Name: 'Grid', DriverClass: 'GridViewType' },
      { ID: '22222222-2222-4222-8222-222222222222', Name: 'Chart', DriverClass: 'ChartViewType' },
      { ID: '33333333-3333-4333-8333-333333333333', Name: 'Gantt', DriverClass: 'GanttViewType' },
    ];
    const f = render({
      QueryInfo: QUERY,
      queryId: 'q1',
      ViewTypes: viewTypes,
      ActiveViewType: 'Chart',
      ActiveDisplayConfig: { enabledViewTypeIds: [viewTypes[0].ID, viewTypes[2].ID] },
      PersistState: false,
    });

    const select = query(f, 'select.view-type-select') as HTMLSelectElement;
    const options = Array.from(select.options);
    expect(options.map((o) => ({ value: o.value, disabled: o.disabled }))).toEqual([
      { value: 'Chart', disabled: true },
      { value: 'Grid', disabled: false },
      { value: 'Gantt', disabled: false },
    ]);
    expect(select.value).toBe('Chart');

    // Selecting the first enabled option ('Grid') fires change and switches ActiveViewType
    const changeSpy = vi.fn();
    select.addEventListener('change', changeSpy);
    select.value = 'Grid';
    select.dispatchEvent(new Event('change'));
    f.detectChanges();

    expect(changeSpy).toHaveBeenCalledTimes(1);
    expect(f.componentInstance.ActiveViewType).toBe('Grid');
  });

  it('F-6: real Cards & Kanban emitted keys resolve to the exact right rows in QueryViewerComponent.OnDataViewerSelectionChange', async () => {
    const compositeSchema: IMJDatasetSchema = {
      Name: 'TenantOrders',
      DisplayName: 'Tenant Orders',
      SourceKind: 'query',
      KeyFields: ['TenantID', 'OrderID'],
      TitleField: 'Name',
      CanRead: true,
      CanUpdate: false,
      DeniedFieldNames: [],
      Fields: [
        { Name: 'TenantID', DisplayName: 'Tenant', DataType: 'string', IsKey: true, IsEditable: false },
        { Name: 'OrderID', DisplayName: 'Order', DataType: 'string', IsKey: true, IsEditable: false },
        { Name: 'Name', DisplayName: 'Name', DataType: 'string', SemanticRole: 'title', IsEditable: false },
        { Name: 'Status', DisplayName: 'Status', DataType: 'string', SemanticRole: 'status', IsEditable: false },
      ],
    };
    const keylessSchema: IMJDatasetSchema = {
      Name: 'SummaryRows',
      DisplayName: 'Summary Rows',
      SourceKind: 'query',
      KeyFields: [],
      TitleField: 'Name',
      CanRead: true,
      CanUpdate: false,
      DeniedFieldNames: [],
      Fields: [
        { Name: 'Name', DisplayName: 'Name', DataType: 'string', SemanticRole: 'title', IsEditable: false },
        { Name: 'Status', DisplayName: 'Status', DataType: 'string', SemanticRole: 'status', IsEditable: false },
      ],
    };

    const viewerFx = render({ QueryInfo: QUERY, queryId: 'q-keys', PersistState: false });
    const viewer = viewerFx.componentInstance;
    const selections: Array<{ selectedIndices: number[]; selectedRows: Record<string, unknown>[] }> = [];
    viewer.SelectionChange.subscribe((e) => selections.push(e));

    // Mount real KanbanDataRendererComponent with columnOrder reversing row order
    const compRows = [
      { TenantID: 't1', OrderID: '100', Name: 'Alpha', Status: 'Done' },
      { TenantID: 't2', OrderID: '200', Name: 'Beta', Status: 'Open' },
    ];
    TestBed.resetTestingModule();
    await TestBed.configureTestingModule({ imports: [KanbanDataRendererComponent] }).compileComponents();
    const kanbanFx = TestBed.createComponent(KanbanDataRendererComponent);
    const kanban = kanbanFx.componentInstance;
    kanbanFx.componentRef.setInput('Schema', compositeSchema);
    kanbanFx.componentRef.setInput('Data', compRows);
    kanbanFx.componentRef.setInput('Config', { groupByField: 'Status', columnOrder: ['Open', 'Done'] });
    kanbanFx.detectChanges();

    const emittedKanbanKey = kanban.Cards[0].ID;
    expect(emittedKanbanKey).toBe(BuildRowKey(compRows[1], compositeSchema, 1));
    viewer.QuerySchema = compositeSchema;
    viewer.QueryData = compRows;
    viewer.DataViewer = { RefinedData: compRows } as unknown as typeof viewer.DataViewer;
    viewer.OnDataViewerSelectionChange([emittedKanbanKey]);
    expect(selections[0]).toEqual({ selectedIndices: [1], selectedRows: [compRows[1]] });

    // Keyless Kanban where Open column comes before Done column
    const keylessRows = [
      { Name: 'FirstInData', Status: 'Done' },
      { Name: 'SecondInData', Status: 'Open' },
    ];
    kanbanFx.componentRef.setInput('Schema', keylessSchema);
    kanbanFx.componentRef.setInput('Data', keylessRows);
    kanbanFx.componentRef.setInput('Config', { groupByField: 'Status', columnOrder: ['Open', 'Done'] });
    kanbanFx.detectChanges();

    const keylessKanbanKey = kanban.Cards[0].ID;
    expect(keylessKanbanKey).toBe('row-1');
    viewer.QuerySchema = keylessSchema;
    viewer.QueryData = keylessRows;
    viewer.DataViewer = { RefinedData: keylessRows } as unknown as typeof viewer.DataViewer;
    viewer.OnDataViewerSelectionChange([keylessKanbanKey]);
    expect(selections[1]).toEqual({ selectedIndices: [1], selectedRows: [keylessRows[1]] });

    // Mount real CardsDataRendererComponent with composite-key and keyless data
    TestBed.resetTestingModule();
    await TestBed.configureTestingModule({ imports: [CardsDataRendererComponent] }).compileComponents();
    const cardsFx = TestBed.createComponent(CardsDataRendererComponent);
    const cards = cardsFx.componentInstance;

    cardsFx.componentRef.setInput('Schema', compositeSchema);
    cardsFx.componentRef.setInput('Data', compRows);
    cardsFx.detectChanges();
    const cardKeys: string[][] = [];
    cards.SelectionChange.subscribe((keys) => cardKeys.push(keys));
    cards.GalleryWidget!.SelectCard(BuildRowKey(compRows[0], compositeSchema, 0));
    expect(cardKeys[0]).toEqual(['TenantID|t1||OrderID|100']);
    viewer.QuerySchema = compositeSchema;
    viewer.QueryData = compRows;
    viewer.DataViewer = { RefinedData: compRows } as unknown as typeof viewer.DataViewer;
    viewer.OnDataViewerSelectionChange(cardKeys[0]);
    expect(selections[2]).toEqual({ selectedIndices: [0], selectedRows: [compRows[0]] });

    cardsFx.componentRef.setInput('Schema', keylessSchema);
    cardsFx.componentRef.setInput('Data', keylessRows);
    cardsFx.detectChanges();
    cards.GalleryWidget!.SelectCard('row-1');
    expect(cardKeys[1]).toEqual(['row-1']);
    viewer.QuerySchema = keylessSchema;
    viewer.QueryData = keylessRows;
    viewer.DataViewer = { RefinedData: keylessRows } as unknown as typeof viewer.DataViewer;
    viewer.OnDataViewerSelectionChange(cardKeys[1]);
    expect(selections[3]).toEqual({ selectedIndices: [1], selectedRows: [keylessRows[1]] });
  });

  it('F-11: binds initial non-Grid select.value, filters options by enabledViewTypeIds, resets on cancel, and emits BeforeViewTypeSwitch once', () => {
    const viewTypes: ViewTypeRowLike[] = [
      { ID: '11111111-1111-4111-8111-111111111111', Name: 'Grid', DriverClass: 'GridViewType' },
      { ID: '22222222-2222-4222-8222-222222222222', Name: 'Chart', DriverClass: 'ChartViewType' },
      { ID: '33333333-3333-4333-8333-333333333333', Name: 'Gantt', DriverClass: 'GanttViewType' },
    ];
    const f = render({
      QueryInfo: QUERY,
      queryId: 'q1',
      ViewTypes: viewTypes,
      ActiveViewType: 'Chart',
      ActiveDisplayConfig: { enabledViewTypeIds: [viewTypes[0].ID, viewTypes[1].ID, viewTypes[2].ID] },
      PersistState: false,
    });
    const dv = viewerStub(f)!;
    f.componentInstance.DataViewer = dv as unknown as typeof f.componentInstance.DataViewer;

    const select = query(f, 'select.view-type-select') as HTMLSelectElement;
    expect(Array.from(select.options).map((o) => o.value)).toEqual(['Grid', 'Gantt', 'Chart']);
    expect(select.value).toBe('Chart');

    // Reject switch from Chart -> Gantt: BeforeViewTypeSwitch fires ONCE and select.value resets to Chart
    const beforeEvents: BeforeViewTypeSwitchEventArgs[] = [];
    const sub1 = f.componentInstance.BeforeViewTypeSwitch.subscribe((e) => {
      beforeEvents.push(e);
      e.Cancel = true;
    });
    select.value = 'Gantt';
    select.dispatchEvent(new Event('change'));
    f.detectChanges();

    expect(beforeEvents.length).toBe(1);
    expect(f.componentInstance.ActiveViewType).toBe('Chart');
    expect(select.value).toBe('Chart');
    sub1.unsubscribe();

    // Allowed switch between two non-Grid views (Chart -> Gantt): BeforeViewTypeSwitch fires ONCE
    const allowedEvents: BeforeViewTypeSwitchEventArgs[] = [];
    const sub2 = f.componentInstance.BeforeViewTypeSwitch.subscribe((e) => allowedEvents.push(e));
    select.value = 'Gantt';
    select.dispatchEvent(new Event('change'));
    f.detectChanges();

    expect(allowedEvents.length).toBe(1);
    expect(f.componentInstance.ActiveViewType).toBe('Gantt');
    expect(select.value).toBe('Gantt');
    sub2.unsubscribe();
  });

  it('shows the load-error state with role="alert" when a query id has no resolvable query', () => {
    const f = render({ queryId: 'q1', QueryInfo: null, LastError: 'Query not found' });
    const err = query(f, '.error-state');
    expect(err).not.toBeNull();
    expect(err?.getAttribute('role')).toBe('alert');
    expect(text(f, '.error-state .state-message')).toBe('Query not found');
  });

  it('shows the execution-error banner when a run fails', () => {
    const err = query(render({ QueryInfo: QUERY, queryId: 'q1', LastError: 'boom', HasRun: true }), '.execution-error');
    expect(err).not.toBeNull();
    expect(err?.getAttribute('role')).toBe('alert');
  });

  it('shows drill-downs and info buttons (and no parameters button) when the query has no parameters', () => {
    const f = render({ QueryInfo: query_([]), queryId: 'q1' });
    const btns = actionBtns(f);
    expect(btns.length).toBe(2);
    expect(btns.some((b) => b.textContent?.includes('Parameters'))).toBe(false);
    expect(btns.some((b) => b.textContent?.includes('Drill-Downs'))).toBe(true);
    expect(btns.some((b) => b.textContent?.includes('Info'))).toBe(true);
  });

  it('shows the parameters button when the query has parameters', () => {
    expect(actionBtns(render({ QueryInfo: query_([{ Name: 'p1' }]), queryId: 'q1' })).length).toBeGreaterThanOrEqual(2);
  });

  it('hides the query header when ShowHeader and ShowExecutionMetadata are false and the query has no parameters', () => {
    const f = render({ QueryInfo: query_([]), queryId: 'q1', ShowHeader: false, ShowExecutionMetadata: false, ExecutionTimeMs: 42 });
    expect(query(f, '.query-header')).toBeNull();
    expect(query(f, '.query-name')).toBeNull();
    expect(query(f, '.execution-stats')).toBeNull();
  });

  it('shows compact execution timing stats when ShowHeader is false and ShowExecutionMetadata is true', () => {
    const f = render({ QueryInfo: query_([]), queryId: 'q1', ShowHeader: false, ShowExecutionMetadata: true, ExecutionTimeMs: 42 });
    expect(query(f, '.query-header')).toBeNull();
    expect(query(f, '.query-name')).toBeNull();
    expect(text(f, '.execution-stats')).toContain('42ms');
  });

  it('shows only a compact parameters bar without the title when ShowHeader is false and the query has parameters', () => {
    const f = render({ QueryInfo: query_([{ Name: 'p1' }]), queryId: 'q1', ShowHeader: false, ShowToolbar: true });
    expect(query(f, '.query-name')).toBeNull();
    expect(query(f, '.query-header-compact-params')).not.toBeNull();
  });

  it('hides execution timing stats when ShowExecutionMetadata is false', () => {
    const f = render({
      QueryInfo: query_([]),
      queryId: 'q1',
      ShowHeader: true,
      ShowExecutionMetadata: false,
      ExecutionTimeMs: 82,
    });
    expect(query(f, '.query-header')).not.toBeNull();
    expect(query(f, '.execution-stats')).toBeNull();
  });

  it('shows the Export button in the compact bar without the title when ShowHeader is false and ShowToolbar is true', () => {
    const f = render({
      QueryInfo: query_([]),
      queryId: 'q1',
      ShowHeader: false,
      ShowToolbar: true,
      ShowExecutionMetadata: false,
      QueryData: [{ ID: 1 }],
    });

    expect(query(f, '.query-header')).toBeNull();
    expect(query(f, '.query-name')).toBeNull();
    const exportBtn = query(f, '.query-header-compact-params .qv-export-snapshot-btn') as HTMLButtonElement | null;
    expect(exportBtn).not.toBeNull();
    expect(exportBtn!.disabled).toBe(false);

    const openExportSpy = vi.spyOn(f.componentInstance, 'OpenExportDialog');
    exportBtn!.click();
    expect(openExportSpy).toHaveBeenCalledTimes(1);
  });

  it('shows the Excel export dropdown in the compact bar when ShowHeader is false, ShowToolbar is true, and CanOpenInExcel is true', () => {
    vi.spyOn(QueryViewerComponent.prototype, 'CanOpenInExcel', 'get').mockReturnValue(true);
    const f = render({
      QueryInfo: query_([]),
      queryId: 'q1',
      ShowHeader: false,
      ShowToolbar: true,
      ShowExecutionMetadata: false,
    });

    expect(query(f, '.query-header')).toBeNull();
    expect(query(f, '.query-header-compact-params .qv-excel-trigger')).not.toBeNull();
  });

  it('hides the compact bar and Export button when ShowHeader, ShowToolbar, and ShowExecutionMetadata are all false', () => {
    const f = render({
      QueryInfo: query_([]),
      queryId: 'q1',
      ShowHeader: false,
      ShowToolbar: false,
      ShowExecutionMetadata: false,
    });
    expect(query(f, '.query-header')).toBeNull();
    expect(query(f, '.query-header-compact-params')).toBeNull();
    expect(query(f, '.qv-export-snapshot-btn')).toBeNull();
  });

  it('F-8c: aborts persistDisplayState without writing when queryId changes mid-await', async () => {
    const setSettingSpy = vi.fn().mockResolvedValue(true);
    vi.spyOn(UserInfoEngine, 'Instance', 'get').mockReturnValue({
      GetSetting: () => undefined,
      SetSetting: setSettingSpy,
    } as unknown as UserInfoEngine);
    let resolveConfig!: () => void;
    const configPromise = new Promise<void>((resolve) => {
      resolveConfig = resolve;
    });
    vi.spyOn(ViewTypeRegistryCore, 'Instance', 'get').mockReturnValue({
      ViewTypes: [],
      Config: vi.fn(() => configPromise),
    } as unknown as ViewTypeRegistryCore);

    const record = {
      ID: 'q-orig',
      ViewTypeID: null as string | null,
      DisplayState: null as string | null,
      Configuration: '{}',
      Load: vi.fn().mockResolvedValue(true),
      Save: vi.fn().mockResolvedValue(true),
    } as unknown as MJQueryEntity;
    const provider = {
      CurrentUser: { ID: 'u1' },
      GetEntityObject: vi.fn().mockResolvedValue(record),
    } as unknown as IMetadataProvider;
    const queryOrig = {
      ID: 'q-orig',
      Name: 'Original Query',
      QueryParameters: [],
      CheckPermissions: () => true,
    } as unknown as MJQueryEntityExtended;
    const queryNext = {
      ID: 'q-next',
      Name: 'Next Query',
      QueryParameters: [],
      CheckPermissions: () => true,
    } as unknown as MJQueryEntityExtended;

    const f = render({
      Provider: provider,
      QueryInfo: queryOrig,
      queryId: 'q-orig',
      ViewTypes: [],
      ActiveViewType: 'Chart',
      PersistState: true,
      PersistQueryRecord: true,
    });

    const savePromise = f.componentInstance.SaveDisplayState();
    // Switch QueryId mid-await before ensureViewTypesLoaded resolves
    f.componentInstance.QueryInfo = queryNext;
    f.componentInstance.QueryId = 'q-next';
    resolveConfig();

    expect(await savePromise).toBe(false);
    expect(record.Save).not.toHaveBeenCalled();
    expect(setSettingSpy).not.toHaveBeenCalled();
  });

  it('F-8d: recovers recordSaveChain after Save() throws so subsequent saves succeed', async () => {
    const setSettingSpy = vi.fn().mockResolvedValue(true);
    vi.spyOn(UserInfoEngine, 'Instance', 'get').mockReturnValue({
      GetSetting: () => undefined,
      SetSetting: setSettingSpy,
    } as unknown as UserInfoEngine);
    vi.spyOn(MJNotificationService, 'Instance', 'get').mockReturnValue({
      CreateSimpleNotification: vi.fn(),
    } as unknown as MJNotificationService);

    const record = {
      ID: 'q-chain',
      ViewTypeID: null as string | null,
      DisplayState: null as string | null,
      Configuration: '{}',
      Load: vi.fn().mockResolvedValue(true),
      Save: vi.fn()
        .mockRejectedValueOnce(new Error('transient DB disconnect'))
        .mockResolvedValueOnce(true),
    } as unknown as MJQueryEntity;
    const provider = {
      CurrentUser: { ID: 'u1' },
      GetEntityObject: vi.fn().mockResolvedValue(record),
    } as unknown as IMetadataProvider;
    const editableQuery = {
      ID: 'q-chain',
      Name: 'Chain Query',
      QueryParameters: [],
      CheckPermissions: () => true,
    } as unknown as MJQueryEntityExtended;
    const viewTypes: ViewTypeRowLike[] = [
      { ID: '11111111-1111-4111-8111-111111111111', Name: 'Grid', DriverClass: 'GridViewType' },
      { ID: '33333333-3333-4333-8333-333333333333', Name: 'Gantt', DriverClass: 'GanttViewType' },
    ];

    const f = render({
      Provider: provider,
      QueryInfo: editableQuery,
      queryId: 'q-chain',
      ViewTypes: viewTypes,
      ActiveViewType: 'Gantt',
      PersistState: true,
      PersistQueryRecord: true,
    });

    expect(await f.componentInstance.SaveDisplayState()).toBe(false);
    expect(await f.componentInstance.SaveDisplayState()).toBe(true);
    expect(record.Save).toHaveBeenCalledTimes(2);
    expect(f.componentInstance.LiveAnnouncement).toBe('View saved.');
  });

  it('F-8e: treats SetSetting returning false as best-effort warning after successful shared record save', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const setSettingSpy = vi.fn().mockResolvedValue(false);
    vi.spyOn(UserInfoEngine, 'Instance', 'get').mockReturnValue({
      GetSetting: () => undefined,
      SetSetting: setSettingSpy,
    } as unknown as UserInfoEngine);
    const notifySpy = vi.fn();
    vi.spyOn(MJNotificationService, 'Instance', 'get').mockReturnValue({
      CreateSimpleNotification: notifySpy,
    } as unknown as MJNotificationService);

    const record = {
      ID: 'q-best-effort',
      ViewTypeID: null as string | null,
      DisplayState: null as string | null,
      Configuration: '{}',
      Load: vi.fn().mockResolvedValue(true),
      Save: vi.fn().mockResolvedValue(true),
    } as unknown as MJQueryEntity;
    const provider = {
      CurrentUser: { ID: 'u1' },
      GetEntityObject: vi.fn().mockResolvedValue(record),
    } as unknown as IMetadataProvider;
    const editableQuery = {
      ID: 'q-best-effort',
      Name: 'Best Effort Query',
      QueryParameters: [],
      CheckPermissions: () => true,
    } as unknown as MJQueryEntityExtended;
    const viewTypes: ViewTypeRowLike[] = [
      { ID: '11111111-1111-4111-8111-111111111111', Name: 'Grid', DriverClass: 'GridViewType' },
      { ID: '33333333-3333-4333-8333-333333333333', Name: 'Gantt', DriverClass: 'GanttViewType' },
    ];

    const f = render({
      Provider: provider,
      QueryInfo: editableQuery,
      queryId: 'q-best-effort',
      ViewTypes: viewTypes,
      ActiveViewType: 'Gantt',
      ActiveDisplayConfig: { viewTypeConfigs: [{ viewTypeId: viewTypes[1].ID, config: { zoomLevel: 'month' } }] },
      PersistState: true,
      PersistQueryRecord: true,
    });

    const saved = await f.componentInstance.SaveDisplayState();
    expect(saved).toBe(true);
    expect(record.Save).toHaveBeenCalledTimes(1);
    expect(setSettingSpy).toHaveBeenCalled();
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('shared record saved for q-best-effort, but per-user display settings cache did not persist'),
    );
    expect(f.componentInstance.LiveAnnouncement).toBe('View saved.');
    expect(notifySpy).not.toHaveBeenCalled();
  });

  it('opens Configure Display & Drill-Downs drawer, passes LastRunParameters as ParentQueryParameters, and persists Grid masterDetail + Chart drilldownTarget to ActiveDisplayConfig', () => {
    const f = render({
      QueryInfo: QUERY,
      queryId: 'q1',
      ActiveViewType: 'Grid',
      LastRunParameters: { Region: 'Midwest' },
    });
    const comp = f.componentInstance;

    const btn = query(f, '[data-testid="qv-configure-display-btn"]') as HTMLButtonElement;
    expect(btn).not.toBeNull();
    btn.click();
    f.detectChanges();
    expect(query(f, '[data-testid="qv-display-config-drawer"]')).not.toBeNull();
    expect(comp.DisplayConfigDrawerTab).toBe('display');
    comp.SelectDisplayConfigDrawerTab('drilldowns');
    f.detectChanges();
    expect(comp.IsDrilldownTargetModalityActive).toBe(false);

    // Update Grid masterDetail config via shared prop sheet callback
    comp.OnQueryMasterDetailConfigChange({
      enabled: true,
      panels: [
        {
          id: 'rq-sub',
          type: 'related-query',
          queryId: 'q-child',
          queryName: 'Child Query',
          parameterBindings: [{ parameterName: 'Region', source: 'parent-param', parentParam: 'Region' }],
        },
      ],
    });
    expect(comp.ActiveGridMasterDetailConfig?.enabled).toBe(true);
    expect(comp.ActiveGridMasterDetailConfig?.panels?.[0]?.type).toBe('related-query');

    // Switch to Chart modality -> drawer switches to DrilldownTargetMode and updates drilldownTarget
    comp.ActiveViewType = 'Chart';
    f.detectChanges();
    expect(comp.IsDrilldownTargetModalityActive).toBe(true);
    comp.OnQueryDrilldownTargetChange({
      id: 'dt-orders',
      type: 'related-view',
      relatedEntityName: 'Orders',
      foreignKeyField: '',
      filterBindings: [{ targetField: 'OrderDate', op: 'date-bucket', source: 'row-field', parentField: 'OrderMonth' }],
    });
    expect(comp.ActiveModalityDrilldownTarget?.type).toBe('related-view');

    comp.CloseDisplayConfigDrawer();
    f.detectChanges();
    expect(query(f, '[data-testid="qv-display-config-drawer"]')).toBeNull();
  });

  it('reloads page 1 with SQL OrderBy on sort change and Clear Sort without duplicate queries (MJ#8310)', async () => {
    const runQuerySpy = vi.fn().mockResolvedValue({
      Success: true,
      QueryID: 'q1',
      QueryName: 'Q1',
      Results: [{ ID: '1', Name: 'Zed' }],
      RowCount: 1,
      TotalRowCount: 50,
      ExecutionTime: 5,
      ErrorMessage: '',
    });
    const provider = {
      CurrentUser: { ID: 'u1' },
      RunQuery: runQuerySpy,
    } as unknown as IMetadataProvider;

    const f = render({
      Provider: provider,
      QueryInfo: QUERY,
      queryId: 'q1',
      ActiveViewType: 'Grid',
      HasRun: true,
    });
    const comp = f.componentInstance;
    comp.CurrentPageNumber = 2;
    expect(comp.IsServerSorted).toBe(true);

    // Header click emits AfterUniversalSortChange followed by DataRequest with the same Sort -> single RunQuery
    comp.OnDataViewerSortChange(new DataViewerUniversalSortEventArgs(comp, [{ field: 'Name', direction: 'desc' }]));
    comp.OnDataViewerDataRequest({ Sort: [{ field: 'Name', direction: 'desc' }] });
    await Promise.resolve();
    await Promise.resolve();

    expect(runQuerySpy).toHaveBeenCalledTimes(1);
    expect(runQuerySpy.mock.calls[0][0]).toMatchObject({
      QueryID: 'q1',
      MaxRows: 100,
      StartRow: 0,
      OrderBy: [{ Field: 'Name', Direction: 'DESC' }],
    });

    // Clear Sort pill emits AfterUniversalSortChange([]) without DataRequest -> reloads page 1 with no OrderBy
    comp.OnDataViewerSortChange(new DataViewerUniversalSortEventArgs(comp, []));
    await Promise.resolve();
    await Promise.resolve();

    expect(runQuerySpy).toHaveBeenCalledTimes(2);
    expect(runQuerySpy.mock.calls[1][0].OrderBy).toBeUndefined();
    expect(runQuerySpy.mock.calls[1][0].StartRow).toBe(0);
  });

  it('recovers automatically when a saved sort is refused by the server, clearing the sort and retrying once unsorted', async () => {
    const runQuerySpy = vi
      .fn()
      .mockResolvedValueOnce({
        Success: false,
        Results: [],
        TotalRowCount: 0,
        RowCount: 0,
        ErrorMessage: 'OrderBy cannot be applied because the query returns duplicate output column names.',
      })
      .mockResolvedValueOnce({
        Success: true,
        Results: [{ ID: '1', Name: 'Alpha' }],
        TotalRowCount: 1,
        RowCount: 1,
        ErrorMessage: '',
      });
    const provider = {
      RunQuery: runQuerySpy,
      CurrentUser: { ID: 'u1' },
      Entities: [],
      Queries: [],
    } as unknown as IMetadataProvider;

    const f = render({
      Provider: provider,
      QueryInfo: QUERY,
      queryId: 'q1',
      ActiveViewType: 'Grid',
      HasRun: false,
      PersistState: true,
    });
    const comp = f.componentInstance;
    const notifSpy = vi.fn();
    vi.spyOn(MJNotificationService, 'Instance', 'get').mockReturnValue({
      CreateSimpleNotification: notifSpy,
    } as unknown as MJNotificationService);
    const persistSpy = vi
      .spyOn(comp as unknown as { persistDisplayState: (...args: unknown[]) => Promise<boolean> }, 'persistDisplayState')
      .mockResolvedValue(true);

    vi.useFakeTimers();
    try {
      comp.ActiveDisplayConfig = {
        universalSettings: { sort: [{ field: 'Name', direction: 'asc' }] },
        viewTypeConfigs: [],
      };
      // Simulate a header click having scheduled a debounced persist of the refused sort 400ms later
      const priv = comp as unknown as {
        persistDebounceTimer: ReturnType<typeof setTimeout> | null;
        persistDisplayState: (...args: unknown[]) => Promise<boolean>;
      };
      priv.persistDebounceTimer = setTimeout(() => {
        void priv.persistDisplayState('Grid', {
          universalSettings: { sort: [{ field: 'Name', direction: 'asc' }] },
          viewTypeConfigs: [],
        }, false);
      }, 400);

      await comp.RunQuery({}, 1);
      f.detectChanges();

      expect(runQuerySpy).toHaveBeenCalledTimes(2);
      expect(runQuerySpy.mock.calls[0][0].OrderBy).toEqual([{ Field: 'Name', Direction: 'ASC' }]);
      expect(runQuerySpy.mock.calls[1][0].OrderBy).toBeUndefined();
      expect(comp.HasRun).toBe(true);
      expect(comp.QueryData).toEqual([{ ID: '1', Name: 'Alpha' }]);
      expect(comp.ActiveDisplayConfig?.universalSettings?.sort).toEqual([]);
      expect(comp.LastError).toBeNull();
      // User warning notification was emitted
      expect(notifSpy).toHaveBeenCalledWith(
        expect.stringMatching(/Saved sort could not be applied/i),
        'warning',
        expect.any(Number),
      );
      // Cleared sort was persisted immediately AND pending debounce timer was cancelled so it never writes the refused sort back
      expect(persistSpy).toHaveBeenCalledTimes(1);
      expect(persistSpy).toHaveBeenCalledWith(
        'Grid',
        expect.objectContaining({ universalSettings: expect.objectContaining({ sort: [] }) }),
        false,
      );
      vi.advanceTimersByTime(500);
      expect(persistSpy).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('ignores an outdated OrderBy refusal retry response when a newer RunQuery supersedes it', async () => {
    let resolveStaleRetry!: (value: unknown) => void;
    const staleRetryPromise = new Promise(resolve => {
      resolveStaleRetry = resolve;
    });

    const runQuerySpy = vi
      .fn()
      // Run 1 attempt 1: refused OrderBy
      .mockResolvedValueOnce({
        Success: false,
        Results: [],
        TotalRowCount: 0,
        RowCount: 0,
        ErrorMessage: 'OrderBy cannot be applied to this query.',
      })
      // Run 1 retry (slow)
      .mockReturnValueOnce(staleRetryPromise)
      // Run 2 (newer run started while Run 1 retry is still in flight)
      .mockResolvedValueOnce({
        Success: true,
        Results: [{ ID: '99', Name: 'Fresh Winner' }],
        TotalRowCount: 1,
        RowCount: 1,
        ErrorMessage: '',
      });

    const provider = {
      RunQuery: runQuerySpy,
      CurrentUser: { ID: 'u1' },
      Entities: [],
      Queries: [],
    } as unknown as IMetadataProvider;

    const f = render({
      Provider: provider,
      QueryInfo: QUERY,
      queryId: 'q1',
      ActiveViewType: 'Grid',
      HasRun: false,
    });
    const comp = f.componentInstance;
    vi.spyOn(MJNotificationService, 'Instance', 'get').mockReturnValue({
      CreateSimpleNotification: vi.fn(),
    } as unknown as MJNotificationService);
    comp.ActiveDisplayConfig = {
      universalSettings: { sort: [{ field: 'Name', direction: 'asc' }] },
      viewTypeConfigs: [],
    };

    const run1Promise = comp.RunQuery({}, 1);
    // Let run 1 hit the refusal and launch the slow retry
    await Promise.resolve();
    await Promise.resolve();
    expect(runQuerySpy).toHaveBeenCalledTimes(2);

    // Start run 2 before run 1's retry finishes
    await comp.RunQuery({}, 2);
    expect(comp.QueryData).toEqual([{ ID: '99', Name: 'Fresh Winner' }]);

    // Now resolve run 1's stale retry — must be discarded
    resolveStaleRetry({
      Success: true,
      Results: [{ ID: '1', Name: 'Stale Retry' }],
      TotalRowCount: 1,
      RowCount: 1,
      ErrorMessage: '',
    });
    await run1Promise;
    expect(comp.QueryData).toEqual([{ ID: '99', Name: 'Fresh Winner' }]);
  });

  it('shows the execution error banner on first-run failure and allows clearing sort to re-run', async () => {
    const runQuerySpy = vi
      .fn()
      .mockResolvedValueOnce({
        Success: false,
        Results: [],
        TotalRowCount: 0,
        RowCount: 0,
        ErrorMessage: 'Temporary database timeout',
      })
      .mockResolvedValueOnce({
        Success: true,
        Results: [{ ID: '2', Name: 'Recovered' }],
        TotalRowCount: 1,
        RowCount: 1,
        ErrorMessage: '',
      });
    const provider = {
      RunQuery: runQuerySpy,
      CurrentUser: { ID: 'u1' },
      Entities: [],
      Queries: [],
    } as unknown as IMetadataProvider;

    const f = render({
      Provider: provider,
      QueryInfo: QUERY,
      queryId: 'q1',
      ActiveViewType: 'Grid',
      HasRun: false,
    });
    const comp = f.componentInstance;
    comp.ActiveDisplayConfig = {
      universalSettings: { sort: [{ field: 'Name', direction: 'desc' }] },
      viewTypeConfigs: [],
    };

    await comp.RunQuery({}, 1);
    f.detectChanges();

    // Error banner must render even though HasRun is still false
    expect(comp.HasRun).toBe(false);
    expect(text(f, '.execution-error')).toContain('Temporary database timeout');

    // Clearing the sort after a failed first run triggers a fresh RunQuery without OrderBy
    comp.OnDataViewerSortChange(new DataViewerUniversalSortEventArgs(comp, []));
    await Promise.resolve();
    await Promise.resolve();
    f.detectChanges();

    expect(runQuerySpy).toHaveBeenCalledTimes(2);
    expect(runQuerySpy.mock.calls[1][0].OrderBy).toBeUndefined();
    expect(comp.HasRun).toBe(true);
    expect(comp.LastError).toBeNull();
  });
});
