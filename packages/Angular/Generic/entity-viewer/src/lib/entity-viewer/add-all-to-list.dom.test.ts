import { ChangeDetectorRef, Component, EventEmitter, Input, Output } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CompositeKey, EntityInfo, type IMetadataProvider, type RunViewParams, type RunViewResult } from '@memberjunction/core';
import { ExportService } from '@memberjunction/ng-export-service';
import type { ListManagementDialogConfig } from '@memberjunction/ng-list-management';
import { RecordComparisonService } from '@memberjunction/ng-record-merge';
import { CreateFakeProvider, RenderComponentFixture, StubEmptyStateComponent, StubLoadingComponent } from '@memberjunction/ng-test-utils';
import { BuildPkString, type ViewingRecord } from '@memberjunction/viewing-core';
import { EntityDataGridComponent } from '../entity-data-grid/entity-data-grid.component';
import { GridBulkEditStudioComponent } from '../entity-data-grid/grid-bulk-edit-studio/grid-bulk-edit-studio.component';
import { GridContextMenuComponent } from '../entity-data-grid/grid-context-menu/grid-context-menu.component';
import { BaseViewTypeDescriptor, type IViewRenderer } from '../view-types/view-type.contracts';
import { EntityViewerComponent } from './entity-viewer.component';

vi.mock('@memberjunction/communication-types', () => ({
  CommunicationEngineBase: {
    GetProviderInstance: () => ({ Config: async () => {}, Metadata: { EntityCommunicationMessageTypes: [] } }),
  },
}));

const { notify } = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock('@memberjunction/ng-notifications', () => ({
  MJNotificationService: { Instance: { CreateSimpleNotification: notify } },
}));

@Component({ standalone: true, selector: 'mj-list-management-dialog', template: '' })
class ListDialogStub {
  @Input() Provider: IMetadataProvider | null = null;
  @Input() visible = false;
  @Input() config: ListManagementDialogConfig | null = null;
  @Output() cancel = new EventEmitter<void>();
}

// Keep the viewer, renderer and toolbar real. Only replace unrelated controls and the grid canvas.
@Component({
  standalone: true, selector: 'ag-grid-angular', template: '',
  inputs: [
    'theme', 'columnDefs', 'rowData', 'defaultColDef', 'rowSelection', 'getRowId', 'suppressCellFocus',
    'rowHeight', 'headerHeight', 'rowModelType', 'cacheBlockSize', 'maxBlocksInCache', 'infiniteInitialRowCount', 'cacheOverflowSize',
  ],
})
class GridCanvasStub {}

@Component({ standalone: true, selector: 'mj-data-viewer', template: '' })
class DataViewerNoopStub {}

@Component({ standalone: true, selector: 'mj-view-type-switcher', template: '', inputs: ['Provider', 'Entity', 'ActiveViewTypeID'] })
class ViewSwitcherStub {}

@Component({ standalone: true, selector: 'mj-recycle-bin-chip', template: '', inputs: ['Provider', 'EntityName'] })
class RecycleChipStub {}

@Component({ standalone: true, selector: 'mj-pagination', template: '', inputs: ['IsLoading', 'PageNumber', 'PageSize', 'TotalRowCount'] })
class PaginationStub {}

@Component({ standalone: true, selector: 'mj-export-dialog', template: '', inputs: ['config', 'visible'] })
class ExportDialogStub {}

@Component({ standalone: true, selector: 'mj-ev-confirm-dialog', template: '', inputs: ['IsOpen', 'Message'] })
class ConfirmDialogStub {}


@Component({
  standalone: false,
  selector: 'test-grid-list-harness',
  template: `
    <mj-entity-data-grid
      [Provider]="Provider ?? provider"
      [Params]="effectiveParams"
      [AllowLoad]="false"
      [Data]="records"
      [ExportDataProvider]="exportDataProvider"
      [ListDataProvider]="ListDataProvider"
      [ShowToolbar]="true"
      [ShowAddToListButton]="true"
      (ListDialogRequested)="OpenListDialog($event.Entity, $event.Records, $event.Projected)">
    </mj-entity-data-grid>
    @if (listManagementConfig) {
      <mj-list-management-dialog
        [Provider]="Provider ?? provider"
        [visible]="showListManagementDialog"
        [config]="listManagementConfig"
        (cancel)="OnListManagementCancel()">
      </mj-list-management-dialog>
    }
  `,
})
class GridListHarnessRenderer implements IViewRenderer<Record<string, unknown>> {
  constructor(private cdr: ChangeDetectorRef) {}
  @Input() entity: EntityInfo | null = null;
  @Input() provider: IMetadataProvider | null = null;
  @Input() Provider: IMetadataProvider | null = null;
  @Input() records: Record<string, unknown>[] = [];
  @Input() selectedRecordId: string | null = null;
  @Input() filterText: string | null = null;
  @Input() config: Record<string, unknown> = {};
  @Input() exportDataProvider: (() => Promise<ViewingRecord[]>) | null = null;
  @Input() ListDataProvider: ((projected: boolean) => Promise<ViewingRecord[]>) | null = null;
  @Output() recordSelected = new EventEmitter<unknown>();
  @Output() recordOpened = new EventEmitter<unknown>();
  @Output() configChanged = new EventEmitter<Record<string, unknown>>();

  get effectiveParams(): RunViewParams | null {
    return this.entity ? { EntityName: this.entity.Name } : null;
  }

  public listManagementConfig: ListManagementDialogConfig | null = null;
  public showListManagementDialog = false;

  public OpenListDialog(entity: EntityInfo | null, records: ViewingRecord[], projected: boolean): void {
    if (!entity || !records?.length) return;
    const recordIds = entity.PrimaryKeys.length
      ? records.map((record) => CompositeKey.FromEntityRecord(entity, record).ToCompactURLSegment()).filter((id) => id !== '')
      : [];
    if (recordIds.length === 0) return;
    const activeProvider = this.Provider ?? this.provider;
    const name = entity.NameField;
    const label = name && !name.IsBinaryFieldType && entity.IsFieldReadableByUser(name.Name, activeProvider?.CurrentUser)
      ? name.Name : null;
    const recordDisplayNames = projected && records.length > 1 ? undefined : records.map((record, index) => {
      if (label && record[label] != null) return String(record[label]);
      return projected ? recordIds[index] : BuildPkString(record, entity) || 'Unknown';
    });
    const recordCount = records.length;
    this.listManagementConfig = {
      mode: 'manage',
      entityId: entity.ID,
      entityName: entity.Name,
      recordIds,
      recordDisplayNames,
      allowCreate: true,
      allowRemove: recordCount === 1,
      showMembership: recordCount === 1,
      dialogTitle: recordCount === 1 ? `Manage Lists for "${recordDisplayNames?.[0]}"` : `Add ${recordCount} Records to List`,
    };
    this.showListManagementDialog = true;
    this.cdr.detectChanges();
  }

  public OnListManagementCancel(): void {
    this.showListManagementDialog = false;
    this.listManagementConfig = null;
    this.cdr.detectChanges();
  }
}

class GridListHarnessDescriptor extends BaseViewTypeDescriptor {
  readonly Name = 'GridListHarnessViewType';
  readonly DisplayName = 'Grid Harness';
  readonly Icon = 'fa-solid fa-table';
  readonly RendererComponent = GridListHarnessRenderer;
}

function orders(composite = false, extraColumns = 0): EntityInfo {
  return new EntityInfo({
    ID: 'f0c7e42a-4766-47bf-a3c3-543890af5401', Name: 'Orders', BaseTable: 'Order', BaseView: 'vwOrders', Status: 'Active',
    Fields: [
      { ID: 'F1', Name: 'OrderCode', Type: 'nvarchar', IsPrimaryKey: true, AllowsNull: false },
      ...(composite ? [{ ID: 'F2', Name: 'LineNo', Type: 'int', IsPrimaryKey: true, AllowsNull: false }] : []),
      { ID: 'F3', Name: 'Title', Type: 'nvarchar', IsNameField: true, DefaultInView: true },
      { ID: 'F4', Name: 'LongDescription', Type: 'nvarchar', Length: -1 },
      ...Array.from({ length: extraColumns }, (_, index) => ({ ID: `X${index}`, Name: `Extra${index}`, Type: 'nvarchar' })),
    ],
  });
}

const rows = [
  { OrderCode: 'abC', LineNo: 0, Title: 'First', LongDescription: 'wide' },
  { OrderCode: 'ABC', LineNo: 3, Title: 'Second', LongDescription: 'other' },
];

const savedView = {
  ID: '0900ed5a-f217-40f9-bd11-b275ce77cfab', Name: 'Orders by title',
  WhereClause: '', OrderByClause: 'Title ASC', SmartFilterEnabled: false,
  PropertiesObject: [{ Name: 'Keyword', Type: 'string', Target: { Field: 'Title', Operator: '=' } }],
  DisplayStateObject: { defaultMode: 'grid', viewTypeConfigs: [] },
};

function runResult(records: ViewingRecord[], total = records.length): RunViewResult<ViewingRecord> {
  return {
    Success: true, ErrorMessage: '', ExecutionTime: 1, Results: records,
    RowCount: records.length, TotalRowCount: total,
  };
}

/** Mount the real dynamic renderer and grid, stubbing the eventual dialog to avoid any membership writes. */
function mount(entity = orders(), source: ViewingRecord[] = rows, view?: typeof savedView) {
  const calls: RunViewParams[] = [];
  const responses: ViewingRecord[][] = [];
  const columns = entity.Fields.map(field => field.Name);
  const provider = CreateFakeProvider({
    entities: [entity],
    entityByName: () => entity,
    runViewResults: (params: RunViewParams): ViewingRecord[] => {
      calls.push(params);
      const fields = params.Fields ?? columns;
      const projected = source.map(row => Object.fromEntries(Object.entries(row).filter(([key]) => fields.includes(key))));
      responses.push(projected);
      return projected;
    },
  });
  TestBed.configureTestingModule({
    imports: [
      ListDialogStub, GridCanvasStub, ViewSwitcherStub, DataViewerNoopStub, RecycleChipStub, PaginationStub, ExportDialogStub, ConfirmDialogStub,
      StubLoadingComponent, StubEmptyStateComponent, GridContextMenuComponent, GridBulkEditStudioComponent,
    ],
    declarations: [EntityViewerComponent, GridListHarnessRenderer, EntityDataGridComponent],
    providers: [{ provide: ExportService, useValue: {} }, { provide: RecordComparisonService, useValue: {} }],
    errorOnUnknownElements: true,
    errorOnUnknownProperties: true,
  });
  // Skip registry lookup during initial load. ngAfterViewInit mounts and wires the supplied descriptor.
  vi.spyOn(EntityViewerComponent.prototype, 'ngOnInit').mockImplementation(() => {});
  const f = RenderComponentFixture(EntityViewerComponent, {
    inputs: {
      Provider: provider, Entity: entity, Records: [rows[0]],
      Config: { serverSideFiltering: true, serverSideSorting: true },
      ...(view ? { ViewEntity: { ...view, EntityID: entity.ID, ViewEntityInfo: entity }, Properties: { Keyword: 'abc' } } : {}),
    },
    setup: viewer => {
      const descriptor = new GridListHarnessDescriptor();
      viewer.ActiveDynamicOption = {
        descriptor, key: descriptor.Name, mode: null, label: 'Grid', icon: descriptor.Icon,
        isDynamic: true, viewTypeId: 'ed32696f-b169-46af-a053-2be86e06e999',
      };
    },
  });
  const grid = f.debugElement.query(By.directive(EntityDataGridComponent)).injector.get(EntityDataGridComponent);
  const dialog = () => f.debugElement.query(By.directive(ListDialogStub))?.injector.get(ListDialogStub);
  return { f, grid, dialog, calls, responses, provider, viewer: f.componentInstance };
}

afterEach(() => {
  vi.restoreAllMocks();
  notify.mockReset();
});

describe('Data viewer bulk Add to List', () => {
  it('passes the bare AI model UUID to the dialog even when selection uses a prefixed key', () => {
    const entity = new EntityInfo({
      ID: 'c3f10596-170c-440c-bbaa-d940884eead2', Name: 'MJ: AI Models', BaseTable: 'AIModel', BaseView: 'vwAIModels', Status: 'Active',
      Fields: [{ ID: 'F1', Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, AllowsNull: false }],
    });
    const modelID = '57a5c3ea-d11f-4848-99ec-29c5682a381f';
    const { viewer } = mount(entity);
    viewer.Records = [{ ID: modelID }];
    viewer.DataViewerSelectedKeys = [`ID|${modelID}`];

    viewer.OnBulkAddToListRequested();

    expect(viewer.ShowAddToListDialog).toBe(true);
    expect(viewer.AddToListDialogConfig?.recordIds).toEqual([modelID]);
  });

  it('preserves every composite key field, including a zero value', () => {
    const { viewer } = mount(orders(true));
    viewer.DataViewerSelectedKeys = ['OrderCode|abC||LineNo|0'];
    viewer.OnBulkAddToListRequested();
    expect(viewer.AddToListDialogConfig?.recordIds).toEqual(['OrderCode|abC||LineNo|0']);
  });
});

describe('Add all matching rows to a list', () => {
  it('requests only key and name columns, preserving composite IDs, case and order through the dialog', async () => {
    const { f, grid, dialog, calls, provider } = mount(orders(true));
    const button: HTMLButtonElement = f.nativeElement.querySelector('button[aria-label="Add all matching records to a list"]');
    button.click();
    await vi.waitFor(() => expect(grid.IsPreparingAddToList).toBe(false));
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      Fields: ['OrderCode', 'LineNo', 'Title'], ResultType: 'simple', MaxRows: 100_000, StartRow: 0, BypassCache: true,
    });
    // The total row count is what reveals more matches than the cap, so it must be requested.
    expect(calls[0].SkipTotalRowCount).toBeUndefined();
    expect(dialog()?.Provider).toBe(provider);
    expect(dialog()?.config).toMatchObject({
      recordIds: ['OrderCode|abC||LineNo|0', 'OrderCode|ABC||LineNo|3'],
      recordDisplayNames: undefined, dialogTitle: 'Add 2 Records to List',
    });
    dialog()?.cancel.emit();
    expect(dialog()).toBeUndefined();
  });

  it.each(['dynamic', 'property'])('narrows 80 columns to 2 without changing the %s export target', async kind => {
    const entity = orders(false, 77);
    const data = rows.map(row => ({
      ...row,
      ...Object.fromEntries(Array.from({ length: 77 }, (_, i) => [`Extra${i}`, `Text ${i}`])),
    }));
    const { viewer, grid, calls, responses, dialog } = mount(entity, data, kind === 'property' ? savedView : undefined);
    viewer.SortState = { field: 'OrderCode', direction: 'desc' };
    viewer.ExtraFilter = "OrderCode <> 'unused'";
    viewer.FilterText = 'abc';
    viewer.AlternateBaseView = 'OrdersPublic';
    const exported = await viewer.FetchAllRowsForExport();
    await grid.OnAddToListClick();

    expect(calls).toHaveLength(2);
    const [full, list] = calls;
    expect(full).toMatchObject({
      EntityName: 'Orders', AlternateBaseView: 'OrdersPublic', UserSearchString: 'abc',
      OrderBy: 'OrderCode DESC', ExtraFilter: "OrderCode <> 'unused'",
    });
    expect(full.BypassCache).toBeUndefined();
    if (kind === 'property') {
      expect(full).toMatchObject({ ViewID: savedView.ID, Properties: { Keyword: 'abc' } });
      expect(full.Fields).toHaveLength(80);
    } else {
      expect(full.ViewID).toBeUndefined();
      expect(full.Fields).toBeUndefined();
    }
    expect(list).toEqual({ ...full, Fields: ['OrderCode', 'Title'], BypassCache: true });
    expect(Object.keys(exported[0])).toHaveLength(80);
    expect(responses[1]).toEqual(exported.map(({ OrderCode, Title }) => ({ OrderCode, Title })));
    expect(dialog()?.config?.recordIds).toEqual(exported.map(row => row.OrderCode));
  });

  it('retains the saved order and smart-filter routing for a property view', async () => {
    const { viewer, grid, calls } = mount(orders(), rows, { ...savedView, SmartFilterEnabled: true });
    viewer.FilterText = 'smart criteria';
    await grid.OnAddToListClick();
    expect(calls[0]).toMatchObject({
      ViewID: savedView.ID, Properties: { Keyword: 'abc' }, OrderBy: 'Title ASC', Fields: ['OrderCode', 'Title'],
    });
    expect(calls[0].UserSearchString).toBeUndefined();
  });

  it('keeps draft filters with a Smart Filter preview replacing the saved view', async () => {
    const { viewer, grid, calls } = mount(orders(), rows, { ...savedView, SmartFilterEnabled: true });
    viewer.FilterText = 'abc';
    viewer.OverrideFilterState = { logic: 'and', filters: [{ field: 'Title', operator: 'startswith', value: 'First' }] };
    viewer.OverrideWhereClause = "Title <> 'ignored'";
    viewer.ExtraFilter = "OrderCode <> 'empty'";
    await grid.OnAddToListClick();
    expect(calls[0].ViewID).toBeUndefined();
    expect(calls[0]).toMatchObject({
      UserSearchString: 'abc', Fields: ['OrderCode', 'Title'], Filter: viewer.OverrideFilterState,
      ExtraFilter: "(Title <> 'ignored') AND (OrderCode <> 'empty')",
    });
  });

  it('keeps a null label paired with its own compact identifier', async () => {
    const { grid, dialog } = mount(orders(), [{ ...rows[0], Title: null }]);
    await grid.OnAddToListClick();
    expect(dialog()?.config).toMatchObject({
      recordIds: ['abC'], recordDisplayNames: ['abC'],
    });
  });

  it('does not convert stale selected keys into a fetch of all results', async () => {
    const { grid, calls, dialog } = mount();
    grid.SelectedKeys = ['OrderCode|missing'];
    await grid.OnAddToListClick();
    expect(calls).toHaveLength(0);
    expect(dialog()).toBeUndefined();
  });

  it('omits empty compact keys from the structured list output', async () => {
    const { grid } = mount();
    const structured = vi.fn();
    grid.AddToListRequested.subscribe(structured);
    vi.spyOn(grid, 'GetSelectedRows').mockReturnValue([rows[0], { Title: 'Missing key' }]);
    await grid.OnAddToListClick();
    expect(structured).toHaveBeenCalledWith(expect.objectContaining({ recordIds: ['abC'] }));
  });

  it('sends full selected records to both existing outputs with no fetch', async () => {
    const { grid, calls, dialog } = mount();
    const legacy = vi.fn();
    const structured = vi.fn();
    grid.AddToListButtonClick.subscribe(legacy);
    grid.AddToListRequested.subscribe(structured);
    grid.SelectedKeys = ['OrderCode|abC'];
    await grid.OnAddToListClick();
    expect(calls).toHaveLength(0);
    expect(legacy).toHaveBeenCalledWith([rows[0]]);
    expect(structured).toHaveBeenCalledWith(expect.objectContaining({ records: [rows[0]], recordIds: ['abC'] }));
    expect(dialog()?.config).toMatchObject({ recordIds: ['abC'], dialogTitle: 'Manage Lists for "First"' });
  });

  it.each(['legacy', 'structured'])('fetches full rows for a %s output subscriber', async kind => {
    const { grid, calls, dialog } = mount(orders(true));
    const listener = vi.fn();
    if (kind === 'legacy') grid.AddToListButtonClick.subscribe(listener);
    else grid.AddToListRequested.subscribe(listener);
    await grid.OnAddToListClick();
    expect(calls).toHaveLength(1);
    expect(calls[0].Fields).toBeUndefined();
    expect(calls[0].BypassCache).toBeUndefined();
    expect(listener).toHaveBeenCalledWith(kind === 'legacy' ? rows : expect.objectContaining({ records: rows }));
    expect(dialog()?.config?.recordIds).toEqual(['OrderCode|abC||LineNo|0', 'OrderCode|ABC||LineNo|3']);
  });

  it('retains the existing export callback for a host without a list provider', async () => {
    const { grid, calls, dialog } = mount();
    grid.ListDataProvider = null;
    await grid.OnAddToListClick();
    expect(calls).toHaveLength(1);
    expect(calls[0].Fields).toBeUndefined();
    expect(dialog()?.config?.recordIds).toEqual(['abC', 'ABC']);
  });

  it.each(['denied', 'binary', 'absent', 'same as key'])('omits a %s name and displays the compact single key', async kind => {
    const entity = orders();
    const { grid, calls, dialog, provider } = mount(entity, [rows[0]]);
    if (kind === 'denied') {
      vi.spyOn(entity, 'FieldLevelSecurityApplies', 'get').mockReturnValue(true);
      vi.spyOn(entity, 'GetDeniedReadFields').mockReturnValue(new Set(['title']));
    } else if (kind === 'binary') {
      vi.spyOn(entity.NameField!, 'IsBinaryFieldType', 'get').mockReturnValue(true);
    } else {
      vi.spyOn(entity, 'NameField', 'get').mockReturnValue(kind === 'absent' ? null : entity.PrimaryKeys[0]);
    }
    await grid.OnAddToListClick();
    expect(calls[0].Fields).toEqual(['OrderCode']);
    if (kind === 'denied') expect(entity.GetDeniedReadFields).toHaveBeenCalledWith(provider.CurrentUser);
    expect(dialog()?.config).toMatchObject({
      recordIds: ['abC'], recordDisplayNames: ['abC'], dialogTitle: 'Manage Lists for "abC"',
    });
  });

  it('fails before reading when any member of the composite key is denied', async () => {
    const entity = orders(true);
    const { grid, calls, dialog } = mount(entity);
    vi.spyOn(entity, 'FieldLevelSecurityApplies', 'get').mockReturnValue(true);
    vi.spyOn(entity, 'GetDeniedReadFields').mockReturnValue(new Set(['lineno']));
    await grid.OnAddToListClick();
    expect(calls).toHaveLength(0);
    expect(dialog()).toBeUndefined();
    expect(notify).toHaveBeenCalledWith(expect.any(String), 'error', expect.any(Number));
  });

  it.each([null, undefined, ''])('aborts the entire batch when a single key component is %s', async value => {
    const { grid, dialog } = mount(orders(true), [rows[0], { ...rows[1], LineNo: value }]);
    await grid.OnAddToListClick();
    expect(dialog()).toBeUndefined();
    expect(notify).toHaveBeenCalledWith(expect.stringContaining('complete keys'), 'error', expect.any(Number));
    expect(grid.IsPreparingAddToList).toBe(false);
  });

  it.each(['failed result', 'transport error', 'full listener'])('keeps export fallback separate after %s', async kind => {
    const { grid, provider, viewer, dialog } = mount();
    const listener = vi.fn();
    if (kind === 'full listener') grid.AddToListRequested.subscribe(listener);
    Object.assign(provider, { RunView: async () => {
      if (kind === 'transport error') throw new Error('Connection lost');
      return { ...runResult([]), Success: false, ErrorMessage: 'Failed request' };
    } });
    expect(await viewer.FetchAllRowsForExport()).toEqual([rows[0]]);
    await grid.OnAddToListClick();
    expect(dialog()).toBeUndefined();
    expect(listener).not.toHaveBeenCalled();
    expect(grid.IsPreparingAddToList).toBe(false);
    expect(notify).toHaveBeenCalledWith(expect.any(String), 'error', expect.any(Number));
  });

  it.each(['short page', 'lower bound', 'lower bound at the cap'])('rejects a partial result reported as success with a %s', async kind => {
    const { grid, provider, dialog } = mount();
    const matches = kind === 'lower bound at the cap'
      ? Array.from({ length: 100_000 }, (_, i) => ({ OrderCode: `C${i}`, Title: `Record ${i}` }))
      : rows;
    const response = kind === 'short page'
      ? runResult(rows, rows.length + 1)
      : { ...runResult(matches, matches.length), TotalRowCountIsLowerBound: true };
    Object.assign(provider, { RunView: async () => response });
    await grid.OnAddToListClick();
    expect(dialog()).toBeUndefined();
    expect(notify).toHaveBeenCalledWith(expect.any(String), 'error', expect.any(Number));
  });

  it('warns when 100,001 records match and suppresses duplicate clicks while fetching', async () => {
    const { grid, provider, dialog } = mount();
    const run = vi.fn(async (params: RunViewParams) => {
      const matches = Array.from({ length: Math.min(params.MaxRows ?? 0, 100_001) }, (_, i) => ({
        OrderCode: `C${i}`, Title: `Record ${i}`,
      }));
      return { ...runResult(matches), TotalRowCount: 100_001 };
    });
    Object.assign(provider, { RunView: run });
    const pending = grid.OnAddToListClick();
    expect(grid.IsPreparingAddToList).toBe(true);
    await Promise.all([pending, grid.OnAddToListClick()]);
    expect(run).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith(
      expect.stringContaining(`first ${(100_000).toLocaleString()} of ${(100_001).toLocaleString()} matching records`), 'warning', expect.any(Number),
    );
    const ids = dialog()?.config?.recordIds;
    expect(dialog()?.config?.recordDisplayNames).toBeUndefined();
    expect(ids).toHaveLength(100_000);
    expect(ids?.[0]).toBe('C0');
    expect(ids?.[99_999]).toBe('C99999');
  });

  it.each(['provider', 'user', 'destroy'])('discards a pending result after a %s change', async kind => {
    const { f, grid, viewer, provider } = mount();
    const open = vi.spyOn(GridListHarnessRenderer.prototype, 'OpenListDialog');
    const pending = grid.OnAddToListClick();
    if (kind === 'provider') viewer.Provider = CreateFakeProvider();
    else if (kind === 'user') Object.assign(provider, { CurrentUser: { ...provider.CurrentUser, ID: 'another-user' } });
    else f.destroy();
    await pending;
    expect(open).not.toHaveBeenCalled();
    expect(grid.IsPreparingAddToList).toBe(false);
  });

});
