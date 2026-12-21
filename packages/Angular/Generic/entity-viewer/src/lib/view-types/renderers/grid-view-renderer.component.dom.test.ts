/**
 * DOM coverage for the record-merge wiring in <mj-grid-view-renderer>.
 *
 * The grid's Merge button emitted `MergeRecordsRequested` with no subscriber until this wrapper
 * took it, so these specs pin the three decisions it now makes: whether the button is offered at
 * all, what it refuses, and what it sends to `MergeRecords`. The grid and the merge panel are
 * stubbed — this is about the wrapper's own logic.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { Component, Input, Output, EventEmitter, SimpleChange, type ChangeDetectorRef, type ElementRef, type NgZone } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { By } from '@angular/platform-browser';
import type { CellClassParams, CellStyle, ColDef, GridApi, GridReadyEvent, ICellRendererParams } from 'ag-grid-community';
import { renderComponentFixture, query, text, createFakeProvider } from '@memberjunction/ng-test-utils';
import { EntityInfo, type IMetadataProvider, type RecordMergeRequest } from '@memberjunction/core';
import { UserInfoEngine } from '@memberjunction/core-entities';
import {
  CancelDataExplorerLayoutPrefs,
  DATA_EXPLORER_LAYOUT_PREFS_KEY,
  GRID_DENSITY_ROW_HEIGHT,
  GridConditionalFormatEngine,
  type GridConditionalFormatRule,
  type GridDensityMode,
  type ViewingRecord,
} from '@memberjunction/viewing-core';
import { RecordComparisonService } from '@memberjunction/ng-record-merge';
import {
  MJButtonDirective,
  MJComboboxComponent,
  MJDatepickerComponent,
  MJDialogComponent,
  MJDropdownComponent,
  MJNumericInputComponent,
  MJSwitchComponent,
} from '@memberjunction/ng-ui-components';
import { EntityDataGridComponent } from '../../entity-data-grid/entity-data-grid.component';
import { MjGridFkPickerComponent } from '../../entity-data-grid/grid-fk-picker/grid-fk-picker.component';
import type { GridColumnPinChangeEvent } from '../../entity-data-grid/models/grid-types';
import { GridViewRendererComponent, type GridViewConfig } from './grid-view-renderer.component';

@Component({ standalone: true, selector: 'mj-entity-data-grid', template: '' })
class GridStub {
  @Input() Provider: unknown; @Input() Data: unknown; @Input() ExportDataProvider: unknown; @Input() Params: unknown;
  @Input() ListDataProvider: GridViewRendererComponent['ListDataProvider'] = null;
  @Input() FilterText = ''; @Input() GridState: unknown; @Input() Height = ''; @Input() AllowLoad = false;
  @Input() AutoLoadEntityActions = false; @Input() ShowToolbar = false; @Input() ShowSearch = false;
  @Input() ShowNewButton = true; @Input() ShowRefreshButton = true; @Input() ShowRecycleBin = true;
  @Input() ToolbarConfig: unknown; @Input() SelectionMode = 'single'; @Input() ShowAddToListButton = false;
  @Input() ShowPager = false; @Input() PageSize = 100; @Input() TotalRowCount = 0; @Input() PagerPageNumber = 1;
  @Input() RowHeight = 40; @Input() Density: GridDensityMode = 'comfortable'; @Input() ShowDensitySelector = false;
  @Input() AllowCellFocus = false; @Input() EnableInlineEdit = false; @Input() ShowBulkActionBar = false;
  @Input() ShowMergeButton = false; @Input() SavedViewID: string | null = null;
  @Input() PinnedLeftFields: string[] = [];
  @Input() PinnedRightFields: string[] = [];
  @Input() ConditionalFormatRules: GridConditionalFormatRule[] = [];
  @Output() DensityChange = new EventEmitter<GridDensityMode>();
  @Output() ColumnPinChange = new EventEmitter<GridColumnPinChangeEvent>();
  @Output() MergeRecordsRequested = new EventEmitter<unknown>();
}

@Component({ standalone: true, selector: 'mj-record-merge-panel', template: '<div class="merge-panel-stub"></div>' })
class MergePanelStub {
  @Input() Fields: unknown; @Input() Config: unknown; @Input() MergeEnabled = true; @Input() IsMerging = false;
  @Output() MergeConfirmed = new EventEmitter<unknown>();
  @Output() MergeCancelled = new EventEmitter<void>();
}

@Component({ standalone: true, selector: 'mj-list-management-dialog', template: '' })
class ListDialogStub {
  @Input() Provider: unknown; @Input() visible = false; @Input() config: unknown;
  @Output() complete = new EventEmitter<unknown>();
  @Output() cancel = new EventEmitter<void>();
}

@Component({ standalone: true, selector: 'mj-ev-confirm-dialog', template: '' })
class ConfirmDialogStub {
  @Input() IsOpen = false; @Input() Title = ''; @Input() Message = ''; @Input() DetailMessage = '';
  @Input() ConfirmText = ''; @Input() ConfirmStyle = ''; @Input() Icon = '';
  @Output() Confirmed = new EventEmitter<void>();
  @Output() Cancelled = new EventEmitter<void>();
}

const PARTY_A = 'aaaaaaaa-0000-0000-0000-000000000001';
const PARTY_B = 'bbbbbbbb-0000-0000-0000-000000000002';
const TENANT = 'tttttttt-0000-0000-0000-000000000003';

function partyEntity(options: { allowMerge?: boolean; canUpdate?: boolean; canDelete?: boolean; compositeKey?: boolean } = {}): EntityInfo {
  const entity = new EntityInfo({
    ID: 'E0000002-0000-0000-0000-000000000002',
    Name: 'Test Parties',
    Status: 'Active',
    BaseTable: 'Party',
    BaseView: 'vwParties',
    AllowRecordMerge: options.allowMerge ?? true,
    Fields: [
      { ID: 'P1', Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, IsPrimaryKey: true, AllowUpdateAPI: false },
      { ID: 'P2', Name: 'Name', Type: 'nvarchar', Length: 200, AllowsNull: false, IsNameField: true, AllowUpdateAPI: true },
      { ID: 'P4', Name: 'Entity', Type: 'nvarchar', Length: 200, AllowsNull: true, IsVirtual: true, AllowUpdateAPI: false },
      ...(options.compositeKey
        ? [{ ID: 'P3', Name: 'TenantID', Type: 'uniqueidentifier', AllowsNull: false, IsPrimaryKey: true, AllowUpdateAPI: false }]
        : []),
    ],
  });
  entity.GetUserPermisions = () => ({
    CanRead: true,
    CanCreate: true,
    CanUpdate: options.canUpdate ?? true,
    CanDelete: options.canDelete ?? true,
  }) as ReturnType<EntityInfo['GetUserPermisions']>;
  return entity;
}

function provider(overrides: Partial<Record<string, unknown>> = {}): IMetadataProvider {
  const fake = createFakeProvider({ runViewResults: [] });
  Object.assign(fake, {
    // No IS-A children in these fixtures, and no dependencies to preview.
    GetRecordDependencies: async () => [],
    MergeRecords: async () => ({ Success: true, OverallStatus: 'Complete' }),
    ...overrides,
  });
  return fake;
}

function render(entity: EntityInfo | null, p: IMetadataProvider) {
  return renderComponentFixture(GridViewRendererComponent, {
    imports: [
      FormsModule,
      GridStub,
      MergePanelStub,
      ListDialogStub,
      ConfirmDialogStub,
      MJDialogComponent,
      MJButtonDirective,
      MJDropdownComponent,
      MJComboboxComponent,
      MJSwitchComponent,
      MJDatepickerComponent,
      MJNumericInputComponent,
      MjGridFkPickerComponent,
    ],
    declarations: [GridViewRendererComponent],
    providers: [
      {
        provide: RecordComparisonService,
        useValue: {
          GetRecordComparison: async () => ({
            Success: true,
            Output: {
              EntityName: 'Test Parties',
              Records: [],
              Fields: [
                { FieldName: 'ID', DisplayName: 'ID', Category: null, Differs: false,
                  Cells: [{ ColumnIndex: 0, Value: PARTY_A, EqualsReference: true }, { ColumnIndex: 1, Value: PARTY_B, EqualsReference: false }] },
                { FieldName: 'Name', DisplayName: 'Name', Category: null, Differs: true,
                  Cells: [{ ColumnIndex: 0, Value: 'Northwind Institute', EqualsReference: true }, { ColumnIndex: 1, Value: 'Northwind Institute (Regional)', EqualsReference: false }] },
                { FieldName: 'Entity', DisplayName: 'Entity', Category: null, Differs: true,
                  Cells: [{ ColumnIndex: 0, Value: 'Parties', EqualsReference: true }, { ColumnIndex: 1, Value: 'Parties (Regional)', EqualsReference: false }] },
              ],
            },
          }),
        },
      },
    ],
    inputs: { entity, records: [], config: {}, Provider: p },
  });
}

type MergeHost = {
  effectiveShowMergeButton: boolean;
  mergeNotice: string | null;
  mergeState: {
    Fields: { FieldName: string; HasConflict: boolean; IsReadOnly: boolean; SelectedSide: string }[];
    DependencyNote: string | null;
    Config: { LeftRecordID: string; RightRecordID: string; SurvivorSide: 'left' | 'right'; LeftLabel: string; RightLabel: string; EntityName: string };
  } | null;
  onMergeRequested(e: { entityInfo: EntityInfo; records: Record<string, unknown>[] }): Promise<void>;
  onMergeConfirmed(e: unknown): Promise<void>;
  onSurvivorChange(side: 'left' | 'right'): void;
};

function host(fixture: ReturnType<typeof render>): MergeHost {
  return fixture.componentInstance as unknown as MergeHost;
}

const twoParties = [{ ID: PARTY_A, Name: 'Northwind Institute' }, { ID: PARTY_B, Name: 'Northwind Institute (Regional)' }];

describe('GridViewRendererComponent merge wiring', () => {
  it('offers the Merge button when the entity allows merge and the user can update and delete', () => {
    expect(host(render(partyEntity(), provider())).effectiveShowMergeButton).toBe(true);
  });

  it('hides the Merge button when the entity does not allow merge', () => {
    expect(host(render(partyEntity({ allowMerge: false }), provider())).effectiveShowMergeButton).toBe(false);
  });

  it('hides the Merge button when the user cannot delete the loser', () => {
    expect(host(render(partyEntity({ canDelete: false }), provider())).effectiveShowMergeButton).toBe(false);
  });

  it('hides the Merge button when there is no entity', () => {
    expect(host(render(null, provider())).effectiveShowMergeButton).toBe(false);
  });

  it('refuses a request with other than two records — the panel is two-sided', async () => {
    const f = render(partyEntity(), provider());
    await host(f).onMergeRequested({ entityInfo: partyEntity(), records: [...twoParties, { ID: 'c3', Name: 'Third' }] });
    f.detectChanges();

    expect(host(f).mergeState).toBeNull();
    expect(text(f, '.mj-ev-merge-notice')).toContain('exactly two');
  });

  it('opens the panel with the compared fields and a dependency preview', async () => {
    const f = render(partyEntity(), provider());
    await host(f).onMergeRequested({ entityInfo: partyEntity(), records: twoParties });
    f.detectChanges();

    const state = host(f).mergeState;
    expect(state?.Fields.map(x => x.FieldName)).toEqual(['ID', 'Name', 'Entity']);
    expect(state?.Fields.find(x => x.FieldName === 'ID')?.IsReadOnly).toBe(true);
    expect(state?.Fields.find(x => x.FieldName === 'Name')?.HasConflict).toBe(true);
    expect(state?.Fields.find(x => x.FieldName === 'Name')?.IsReadOnly).toBe(false);
    // A joined display column the ORM will never write is not offered as a choice.
    expect(state?.Fields.find(x => x.FieldName === 'Entity')?.IsReadOnly).toBe(true);
    expect(state?.DependencyNote).toContain('0 on the left');
    expect(query(f, '.merge-panel-stub')).not.toBeNull();
  });

  it('lets the user choose the survivor, defaulting the other fields to that record', async () => {
    const mergeRecords = vi.fn(async (_request: RecordMergeRequest) => ({ Success: true, OverallStatus: 'Complete' }));
    const f = render(partyEntity(), provider({ MergeRecords: mergeRecords }));
    await host(f).onMergeRequested({ entityInfo: partyEntity(), records: twoParties });
    f.detectChanges();
    expect(text(f, '.mj-ev-merge-survivor-note')).toContain('Northwind Institute (Regional) will be deleted');

    host(f).onSurvivorChange('right');
    const state = host(f).mergeState!;
    expect(state.Config.SurvivorSide).toBe('right');
    expect(state.Fields.find(x => x.FieldName === 'Name')?.SelectedSide).toBe('right');
    expect(text(f, '.mj-ev-merge-survivor-note')).toContain('Northwind Institute will be deleted');

    await host(f).onMergeConfirmed({ Config: state.Config, ResolvedFields: state.Fields });
    const request = mergeRecords.mock.calls[0][0];
    expect(request.SurvivingRecordCompositeKey.KeyValuePairs[0].Value).toBe(PARTY_B);
    expect(request.RecordsToMerge[0].KeyValuePairs[0].Value).toBe(PARTY_A);
    expect(request.FieldMap).toEqual([]);
  });

  it('refuses to merge records of an IS-A subtype entity', async () => {
    const entity = partyEntity();
    entity.ParentID = 'E0000009-0000-0000-0000-000000000009';
    const f = render(entity, provider());
    await host(f).onMergeRequested({ entityInfo: entity, records: twoParties });
    f.detectChanges();

    expect(host(f).mergeState).toBeNull();
    expect(text(f, '.mj-ev-merge-notice')).toContain('extend a parent type');
  });

  it('reports a failed pre-flight query instead of rejecting silently', async () => {
    const failing = renderComponentFixture(GridViewRendererComponent, {
      imports: [GridStub, MergePanelStub, ListDialogStub, ConfirmDialogStub, MJDialogComponent, MJButtonDirective],
      declarations: [GridViewRendererComponent],
      providers: [
        { provide: RecordComparisonService, useValue: { GetRecordComparison: async () => { throw new Error('socket closed'); } } },
      ],
      inputs: { entity: partyEntity(), records: [], config: {}, Provider: provider() },
    });
    await host(failing).onMergeRequested({ entityInfo: partyEntity(), records: twoParties });
    failing.detectChanges();

    expect(host(failing).mergeState).toBeNull();
    expect(text(failing, '.mj-ev-merge-notice')).toContain('socket closed');
  });

  it('surfaces a comparison failure rather than opening an empty panel', async () => {
    const f = renderComponentFixture(GridViewRendererComponent, {
      imports: [GridStub, MergePanelStub, ListDialogStub, ConfirmDialogStub, MJDialogComponent, MJButtonDirective],
      declarations: [GridViewRendererComponent],
      providers: [
        {
          provide: RecordComparisonService,
          useValue: { GetRecordComparison: async () => ({ Success: false, ErrorMessage: 'comparison unavailable' }) },
        },
      ],
      inputs: { entity: partyEntity(), records: [], config: {}, Provider: provider() },
    });
    await host(f).onMergeRequested({ entityInfo: partyEntity(), records: twoParties });
    f.detectChanges();

    expect(host(f).mergeState).toBeNull();
    expect(text(f, '.mj-ev-merge-notice')).toContain('comparison unavailable');
  });

  it('carries both key columns of a composite-key entity through the merge', async () => {
    const mergeRecords = vi.fn(async (_request: RecordMergeRequest) => ({ Success: true, OverallStatus: 'Complete' }));
    const entity = partyEntity({ compositeKey: true });
    const f = render(entity, provider({ MergeRecords: mergeRecords }));
    const records = [
      { ID: PARTY_A, TenantID: TENANT, Name: 'Northwind Institute' },
      { ID: PARTY_B, TenantID: TENANT, Name: 'Northwind Institute (Regional)' },
    ];

    await host(f).onMergeRequested({ entityInfo: entity, records });
    // Both PK columns are read-only in the comparison, not just the first.
    expect(host(f).mergeState?.Fields.find(x => x.FieldName === 'ID')?.IsReadOnly).toBe(true);

    await host(f).onMergeConfirmed({
      Config: {
        EntityName: 'Test Parties',
        LeftRecordID: host(f).mergeState!.Config.LeftRecordID,
        RightRecordID: host(f).mergeState!.Config.RightRecordID,
        SurvivorSide: 'left',
        LeftLabel: 'Northwind Institute',
        RightLabel: 'Northwind Institute (Regional)',
      },
      ResolvedFields: [],
    });

    const request = mergeRecords.mock.calls[0][0];
    expect(request.SurvivingRecordCompositeKey.KeyValuePairs.map(kv => kv.FieldName).sort()).toEqual(['ID', 'TenantID']);
    expect(request.RecordsToMerge[0].KeyValuePairs.map(kv => String(kv.Value))).toContain(PARTY_B);
  });

  it('merges the loser into the survivor and reloads the page', async () => {
    const mergeRecords = vi.fn(async (_request: RecordMergeRequest) => ({ Success: true, OverallStatus: 'Complete' }));
    const f = render(partyEntity(), provider({ MergeRecords: mergeRecords }));
    const reloads: unknown[] = [];
    f.componentInstance.dataRequest.subscribe((r: unknown) => reloads.push(r));

    // The panel only exists once a request opened it, and confirming is a no-op without it.
    await host(f).onMergeRequested({ entityInfo: partyEntity(), records: twoParties });
    await host(f).onMergeConfirmed({
      Config: {
        EntityName: 'Test Parties',
        LeftRecordID: PARTY_A,
        RightRecordID: PARTY_B,
        SurvivorSide: 'left',
        LeftLabel: 'Northwind Institute',
        RightLabel: 'Northwind Institute (Regional)',
      },
      ResolvedFields: [
        { FieldName: 'ID', HasConflict: true, IsReadOnly: true, SelectedSide: 'left', LeftValue: PARTY_A, RightValue: PARTY_B },
        { FieldName: 'Name', HasConflict: true, IsReadOnly: false, SelectedSide: 'right', LeftValue: 'Northwind Institute', RightValue: 'Northwind Institute (Regional)' },
      ],
    });
    f.detectChanges();

    expect(mergeRecords).toHaveBeenCalledTimes(1);
    const request = mergeRecords.mock.calls[0][0];
    expect(request.EntityName).toBe('Test Parties');
    expect(request.RecordsToMerge).toHaveLength(1);
    // Only the field resolved AWAY from the survivor travels; the read-only key never does.
    expect(request.FieldMap).toEqual([{ FieldName: 'Name', Value: 'Northwind Institute (Regional)' }]);
    expect(reloads).toHaveLength(1);
    expect(text(f, '.mj-ev-merge-notice')).toContain('merged');
  });

  it('writes a conflict the user resolved to the blank side, rather than silently dropping it', async () => {
    // The gap Robert found: `undefined` (the user did not move this field off the survivor) and a
    // chosen blank both arrive as an absent value. Deciding from the value dropped the second,
    // leaving the survivor's old value while reporting a successful merge — unrecoverable, since
    // the loser is deleted.
    const mergeRecords = vi.fn(async (_request: RecordMergeRequest) => ({ Success: true, OverallStatus: 'Complete' }));
    const f = render(partyEntity(), provider({ MergeRecords: mergeRecords }));

    await host(f).onMergeRequested({ entityInfo: partyEntity(), records: twoParties });
    await host(f).onMergeConfirmed({
      Config: {
        EntityName: 'Test Parties',
        LeftRecordID: PARTY_A,
        RightRecordID: PARTY_B,
        SurvivorSide: 'left',
        LeftLabel: 'Northwind Institute',
        RightLabel: 'Northwind Institute (Regional)',
      },
      ResolvedFields: [
        // Chose the right side, whose value is blank — a clear, not a no-op.
        { FieldName: 'Name', HasConflict: true, IsReadOnly: false, SelectedSide: 'right', LeftValue: 'Northwind Institute', RightValue: null },
        // Cleared a custom value — also a clear.
        { FieldName: 'Website', HasConflict: true, IsReadOnly: false, SelectedSide: 'custom', CustomValue: null, LeftValue: 'a', RightValue: 'b' },
        // Resolved to the survivor's own side: still nothing to write.
        { FieldName: 'City', HasConflict: true, IsReadOnly: false, SelectedSide: 'left', LeftValue: 'Springfield', RightValue: 'Riverton' },
      ],
    });

    expect(mergeRecords.mock.calls[0][0].FieldMap).toEqual([
      { FieldName: 'Name', Value: null },
      { FieldName: 'Website', Value: null },
    ]);
  });

  it('probes an IS-A child with the child\'s own key column name, not the parent\'s', async () => {
    // An IS-A child shares its parent's key semantically, not necessarily by column name. Filtering
    // the child view with the parent's names fails, and a failed probe refuses the merge — which
    // would disable merge for that entity permanently.
    const parent = partyEntity();
    const child = new EntityInfo({
      ID: 'E0000003-0000-0000-0000-000000000003',
      Name: 'Test Sales Accounts',
      Status: 'Active',
      BaseTable: 'SalesAccount',
      BaseView: 'vwSalesAccounts',
      Fields: [{ ID: 'C1', Name: 'AccountID', Type: 'uniqueidentifier', AllowsNull: false, IsPrimaryKey: true }],
    });
    Object.defineProperty(parent, 'ChildEntities', { get: () => [child] });

    const filters: (string | undefined)[] = [];
    const p = provider({
      RunViews: async (params: { EntityName: string; ExtraFilter?: string }[]) => {
        filters.push(...params.map(x => x.ExtraFilter));
        return params.map(() => ({ Success: true, Results: [], RowCount: 0, TotalRowCount: 0 }));
      },
    });
    const f = render(parent, p);
    await host(f).onMergeRequested({ entityInfo: parent, records: twoParties });

    expect(filters[0]).toContain('[AccountID]');
    expect(filters[0]).not.toContain('[ID]');
    // Probe answered "no subtype rows", so the merge panel opened.
    expect(host(f).mergeState).not.toBeNull();
  });

  it('reports a failed merge and does not reload', async () => {
    const f = render(partyEntity(), provider({
      MergeRecords: async () => ({ Success: false, OverallStatus: 'Dependencies could not be repointed' }),
    }));
    const reloads: unknown[] = [];
    f.componentInstance.dataRequest.subscribe((r: unknown) => reloads.push(r));

    await host(f).onMergeRequested({ entityInfo: partyEntity(), records: twoParties });
    await host(f).onMergeConfirmed({
      Config: { EntityName: 'Test Parties', LeftRecordID: PARTY_A, RightRecordID: PARTY_B, SurvivorSide: 'left', LeftLabel: 'a', RightLabel: 'b' },
      ResolvedFields: [],
    });
    f.detectChanges();

    expect(reloads).toHaveLength(0);
    expect(text(f, '.mj-ev-merge-notice')).toContain('Dependencies could not be repointed');
  });

  it('forwards SavedViewID to the hosted grid so Open in Excel works inside entity-viewer', () => {
    const f = render(partyEntity(), provider());
    const gridStub = f.debugElement.query(By.directive(GridStub)).componentInstance as GridStub;
    expect(gridStub.SavedViewID).toBeNull();

    f.componentRef.setInput('SavedViewID', '9CB0CCEC-6A37-EF11-86D4-000D3A4E707E');
    f.detectChanges();
    expect(gridStub.SavedViewID).toBe('9CB0CCEC-6A37-EF11-86D4-000D3A4E707E');
  });

  describe('grid density wiring', () => {
    afterEach(() => {
      CancelDataExplorerLayoutPrefs();
      vi.useRealTimers();
      vi.restoreAllMocks();
    });

    it('enables the grid density selector by default when toolbar is visible and respects showToolbar/showDensitySelector overrides', () => {
      const f = render(partyEntity(), provider());
      const gridStub = f.debugElement.query(By.directive(GridStub)).componentInstance as GridStub;
      expect(gridStub.ShowDensitySelector).toBe(true);
      expect(gridStub.Density).toBe('comfortable');

      f.componentRef.setInput('config', { showToolbar: false } satisfies GridViewConfig);
      f.detectChanges();
      expect(gridStub.ShowDensitySelector).toBe(false);

      f.componentRef.setInput('config', { showToolbar: true, showDensitySelector: false } satisfies GridViewConfig);
      f.detectChanges();
      expect(gridStub.ShowDensitySelector).toBe(false);
    });

    it('updates config.density + config.rowHeight, emits configChanged, and persists density via UserInfoEngine when DensityChange fires', async () => {
      vi.useFakeTimers();
      const settingsStore = new Map<string, string>();
      const mockEngine = Object.create(UserInfoEngine.prototype) as UserInfoEngine;
      mockEngine.GetSetting = (k: string) => settingsStore.get(k);
      mockEngine.SetSetting = async (k: string, v: string) => {
        settingsStore.set(k, v);
        return true;
      };
      vi.spyOn(UserInfoEngine, 'Instance', 'get').mockReturnValue(mockEngine);

      const f = render(partyEntity(), provider());
      const emitted: GridViewConfig[] = [];
      f.componentInstance.configChanged.subscribe((cfg: GridViewConfig) => emitted.push(cfg));

      const gridStub = f.debugElement.query(By.directive(GridStub)).componentInstance as GridStub;
      gridStub.DensityChange.emit('compact');
      f.detectChanges();

      expect(f.componentInstance.EffectiveDensity).toBe('compact');
      expect(f.componentInstance.EffectiveRowHeight).toBe(GRID_DENSITY_ROW_HEIGHT.compact);
      expect(emitted).toHaveLength(1);
      expect(emitted[0].density).toBe('compact');
      expect(emitted[0].rowHeight).toBe(GRID_DENSITY_ROW_HEIGHT.compact);

      await vi.advanceTimersByTimeAsync(450);
      const persisted = JSON.parse(settingsStore.get(DATA_EXPLORER_LAYOUT_PREFS_KEY) ?? '{}');
      expect(persisted.density).toBe('compact');
    });
  });

  describe('power-user grid upgrades', () => {
    it('renders sticky totals footer, cycles summary op, manages rules & pinning, copies TSV, and guards Quick-Add by CanCreate', () => {
      const entity = new EntityInfo({
        ID: 'E-GRID-PWR',
        Name: 'Invoices',
        Status: 'Active',
        AllowCreateAPI: true,
        Fields: [
          { ID: 'G1', Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, IsPrimaryKey: true },
          { ID: 'G2', Name: 'Title', DisplayName: 'Title', Type: 'nvarchar', AllowsNull: false, IsNameField: true, DefaultInView: true },
          { ID: 'G3', Name: 'Amount', DisplayName: 'Amount', Type: 'money', AllowsNull: true, DefaultInView: true },
        ],
      });
      entity.GetUserPermisions = () => ({
        CanRead: true,
        CanCreate: true,
        CanUpdate: true,
        CanDelete: true,
      }) as ReturnType<EntityInfo['GetUserPermisions']>;

      const f = render(entity, provider());
      const comp = f.componentInstance;
      f.componentRef.setInput('records', [
        { ID: '1', Title: 'Inv A', Amount: 100 },
        { ID: '2', Title: 'Inv B', Amount: 300 },
      ]);
      f.componentRef.setInput('config', { showTotalsFooter: true, enableQuickAddRow: true });
      const summaries = vi.spyOn(comp, 'FooterSummaries', 'get');
      f.detectChanges(false);
      expect(summaries).toHaveBeenCalledTimes(1);

      expect(query(f, '[data-testid="grid-totals-footer"]')).not.toBeNull();
      expect(query(f, '[data-testid="grid-quick-add-row"]')).not.toBeNull();
      expect(comp.FooterSummaries[0].Value).toBe(400);

      comp.CycleColumnSummaryOp('Amount');
      expect(comp.FooterSummaries[0].Op).toBe('avg');
      expect(comp.FooterSummaries[0].Value).toBe(200);

      comp.DraftRuleField = 'Amount';
      comp.DraftRuleStyle = 'badge';
      comp.DraftRuleOp = 'gt';
      comp.DraftRuleValue = '150';
      comp.AddConditionalFormatRule();
      expect(comp.ConditionalFormatRules.length).toBe(1);
      expect(comp.EvaluateCellConditionalFormat('Amount', 300).Matched).toBe(true);
      expect(comp.EvaluateCellConditionalFormat('Amount', 100).Matched).toBe(false);

      comp.SetColumnPin('Title', 'left');
      expect(comp.GetColumnPinSide('Title')).toBe('left');

      const tsv = comp.CopySelectionAsTsv();
      expect(tsv).toContain('Title\tAmount');
      expect(tsv).toContain('Inv A\t100');
      comp.OnSelectionChange(['ID|2']);
      const single = comp.CopySelectionAsTsv();
      comp.OnSelectionChange(['ID|2', 'ID|2']);
      const subset = comp.CopySelectionAsTsv();
      expect(subset).toBe(single);
      expect(subset).toContain('Inv B\t300');
      expect(subset).not.toContain('Inv A');
      comp.OnSelectionChange(['ID|2', 'ID|1']);
      expect(comp.CopySelectionAsTsv()).toBe(tsv);
    });
  });

  describe('column pinning & conditional formatting real wiring (P1 #14)', () => {
    function makeInvoiceEntity(): EntityInfo {
      const entity = new EntityInfo({
        ID: 'E-GRID-CF-PIN',
        Name: 'Invoices',
        Status: 'Active',
        AllowCreateAPI: true,
        Fields: [
          { ID: 'C1', Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, IsPrimaryKey: true, DefaultInView: false },
          { ID: 'C2', Name: 'Title', DisplayName: 'Title', Type: 'nvarchar', AllowsNull: false, IsNameField: true, DefaultInView: true },
          { ID: 'C3', Name: 'Status', DisplayName: 'Status', Type: 'nvarchar', AllowsNull: true, DefaultInView: true },
          { ID: 'C4', Name: 'Amount', DisplayName: 'Amount', Type: 'money', AllowsNull: true, DefaultInView: true },
          { ID: 'C5', Name: 'Progress', DisplayName: 'Progress', Type: 'int', AllowsNull: true, DefaultInView: true },
          { ID: 'C6', Name: 'Trend', DisplayName: 'Trend', Type: 'nvarchar', AllowsNull: true, DefaultInView: true },
        ],
      });
      entity.GetUserPermisions = () => ({
        CanRead: true,
        CanCreate: true,
        CanUpdate: true,
        CanDelete: true,
      }) as ReturnType<EntityInfo['GetUserPermisions']>;
      return entity;
    }

    function createDataGridWithEntity(entity: EntityInfo, rows: Record<string, unknown>[]): EntityDataGridComponent {
      const cdr = { detectChanges: vi.fn(), markForCheck: vi.fn() } as unknown as ChangeDetectorRef;
      const elementRef = { nativeElement: { querySelector: () => null } } as unknown as ElementRef;
      const ngZone = { run: (fn: () => void) => fn(), runOutsideAngular: (fn: () => void) => fn() } as unknown as NgZone;
      const exportServiceStub = {} as unknown as ConstructorParameters<typeof EntityDataGridComponent>[2];
      const grid = new EntityDataGridComponent(cdr, elementRef, exportServiceStub, ngZone);
      grid.Provider = provider();
      (grid as unknown as { _entityInfo: EntityInfo })._entityInfo = entity;
      grid.Data = rows;
      (grid as unknown as { buildAgColumnDefs(): void }).buildAgColumnDefs();
      return grid;
    }

    function createMockGridApi(): {
      api: GridApi;
      applyColumnState: ReturnType<typeof vi.fn>;
      setGridOption: ReturnType<typeof vi.fn>;
      refreshCells: ReturnType<typeof vi.fn>;
    } {
      const applyColumnState = vi.fn();
      const setGridOption = vi.fn();
      const refreshCells = vi.fn();
      const api = {
        applyColumnState,
        setGridOption,
        refreshCells,
        deselectAll: vi.fn(),
        getColumnState: vi.fn(() => []),
        isDestroyed: vi.fn(() => false),
      } as unknown as GridApi;
      return { api, applyColumnState, setGridOption, refreshCells };
    }

    it('passes PinnedLeftFields, PinnedRightFields, and ConditionalFormatRules from GridViewRendererComponent to <mj-entity-data-grid> and syncs header-menu pin changes', () => {
      const entity = makeInvoiceEntity();
      const f = render(entity, provider());
      const comp = f.componentInstance;
      const gridStub = f.debugElement.query(By.directive(GridStub)).componentInstance as GridStub;

      expect(gridStub.PinnedLeftFields).toEqual([]);
      expect(gridStub.PinnedRightFields).toEqual([]);
      expect(gridStub.ConditionalFormatRules).toEqual([]);

      comp.SetColumnPin('Title', 'left');
      comp.SetColumnPin('Amount', 'right');
      f.detectChanges();

      expect(gridStub.PinnedLeftFields).toEqual(['Title']);
      expect(gridStub.PinnedRightFields).toEqual(['Amount']);

      comp.DraftRuleField = 'Status';
      comp.DraftRuleStyle = 'badge';
      comp.DraftRuleOp = 'eq';
      comp.DraftRuleValue = 'Late';
      comp.DraftRuleTone = 'error';
      comp.AddConditionalFormatRule();
      f.detectChanges();

      expect(gridStub.ConditionalFormatRules).toHaveLength(1);
      expect(gridStub.ConditionalFormatRules[0]).toMatchObject({
        field: 'Status',
        style: 'badge',
        op: 'eq',
        value: 'Late',
        tone: 'error',
      });

      // Header context-menu pin change emitted by <mj-entity-data-grid> syncs back to wrapper config.
      gridStub.ColumnPinChange.emit({
        FieldName: 'Status',
        Pinned: 'left',
        PinnedLeftFields: ['Title', 'Status'],
        PinnedRightFields: ['Amount'],
      });
      f.detectChanges();

      expect(comp.GetColumnPinSide('Status')).toBe('left');
      expect(comp.PinnedLeftFields).toEqual(['Title', 'Status']);
      expect(gridStub.PinnedLeftFields).toEqual(['Title', 'Status']);
    });

    it('applies PinnedLeftFields / PinnedRightFields to AG Grid ColDefs, preserves GridState pins when not overridden, and calls applyColumnState on live changes', () => {
      const entity = makeInvoiceEntity();
      const rows = [{ ID: '1', Title: 'Inv A', Status: 'Open', Amount: 100, Progress: 25, Trend: '1,2,3' }];
      const grid = createDataGridWithEntity(entity, rows);

      // Preserve explicit GridState pin on Status while overriding Title (left) and Amount (right) case-insensitively.
      grid.GridState = {
        columnSettings: [
          { Name: 'Title', DisplayName: 'Title', orderIndex: 0 },
          { Name: 'Status', DisplayName: 'Status', orderIndex: 1, pinned: 'left' },
          { Name: 'Amount', DisplayName: 'Amount', orderIndex: 2 },
        ],
      };
      grid.PinnedLeftFields = ['title'];
      grid.PinnedRightFields = ['AMOUNT'];

      const byField = (name: string): ColDef | undefined => grid.AgColumnDefs.find(c => c.field === name);
      expect(byField('Title')?.pinned).toBe('left');
      expect(byField('Status')?.pinned).toBe('left');
      expect(byField('Amount')?.pinned).toBe('right');

      // Attach live AG Grid API via OnGridReady and verify live applyColumnState updates without reloading data.
      const { api, applyColumnState } = createMockGridApi();
      grid.OnGridReady({ api } as GridReadyEvent);
      expect(applyColumnState).toHaveBeenCalledTimes(1);

      applyColumnState.mockClear();
      grid.PinnedLeftFields = [];
      grid.PinnedRightFields = ['Title'];
      grid.ngOnChanges({
        PinnedLeftFields: new SimpleChange(['title'], [], false),
        PinnedRightFields: new SimpleChange(['AMOUNT'], ['Title'], false),
      });

      expect(applyColumnState).toHaveBeenCalled();
      const lastCall = applyColumnState.mock.calls[applyColumnState.mock.calls.length - 1][0] as {
        state: Array<{ colId: string; pinned: 'left' | 'right' | null }>;
      };
      expect(lastCall.state.find(c => c.colId === 'Title')?.pinned).toBe('right');
      expect(lastCall.state.find(c => c.colId === 'Amount')?.pinned).toBeNull();
      expect(lastCall.state.find(c => c.colId === 'Status')?.pinned).toBe('left');

      // Context-menu pin action stays in sync and emits ColumnPinChange.
      const pinEvents: GridColumnPinChangeEvent[] = [];
      grid.ColumnPinChange.subscribe(ev => pinEvents.push(ev));
      applyColumnState.mockClear();
      grid.OnContextMenuAction({ action: 'pin-left', fieldName: 'Amount' });

      expect(applyColumnState).toHaveBeenCalledWith({ state: [{ colId: 'Amount', pinned: 'left' }] });
      expect(grid.PinnedLeftFields).toEqual(['Amount']);
      expect(pinEvents).toHaveLength(1);
      expect(pinEvents[0]).toMatchObject({ FieldName: 'Amount', Pinned: 'left', PinnedLeftFields: ['Amount'] });
    });

    it('renders badge, heatmap, progress_bar, and sparkline conditional formatting into AG Grid cells and refreshes live on rule changes', () => {
      const entity = makeInvoiceEntity();
      const rows: Record<string, unknown>[] = [
        { ID: '1', Title: 'Inv A', Status: 'Late', Amount: 100, Progress: 20, Trend: '10,20,15,35' },
        { ID: '2', Title: 'Inv B', Status: 'Paid', Amount: 500, Progress: 100, Trend: '5,15,25,40' },
      ];
      const grid = createDataGridWithEntity(entity, rows);
      const { api, setGridOption, refreshCells } = createMockGridApi();
      grid.OnGridReady({ api } as GridReadyEvent);

      const rules: GridConditionalFormatRule[] = [
        { id: 'r-badge', field: 'Status', style: 'badge', op: 'eq', value: 'Late', tone: 'error' },
        { id: 'r-heat', field: 'Amount', style: 'heatmap', tone: 'success' },
        { id: 'r-prog', field: 'Progress', style: 'progress_bar', tone: 'brand' },
        { id: 'r-spark', field: 'Trend', style: 'sparkline', tone: 'info' },
      ];

      grid.ConditionalFormatRules = rules;
      grid.ngOnChanges({
        ConditionalFormatRules: new SimpleChange([], rules, false),
      });

      expect(setGridOption).toHaveBeenCalledWith('columnDefs', grid.AgColumnDefs);
      expect(refreshCells).toHaveBeenCalledWith({ force: true });

      const bounds = GridConditionalFormatEngine.ComputeFieldBounds(rows as ViewingRecord[], rules);

      // 1. Badge rule on Status
      const statusCol = grid.AgColumnDefs.find(c => c.field === 'Status')!;
      const statusRenderer = statusCol.cellRenderer as (p: ICellRendererParams) => HTMLElement | string;
      const lateEl = statusRenderer({ value: 'Late', data: rows[0] } as ICellRendererParams) as HTMLElement;
      expect(lateEl).toBeInstanceOf(HTMLElement);
      expect(lateEl.classList.contains('mj-cf-badge')).toBe(true);
      expect(lateEl.classList.contains('mj-cf-tone-error')).toBe(true);
      expect(lateEl.textContent).toBe('Late');

      const statusCellClass = statusCol.cellClass as (p: CellClassParams) => string[];
      expect(statusCellClass({ value: 'Late', data: rows[0] } as CellClassParams)).toEqual(
        expect.arrayContaining(['mj-cf-cell', 'mj-cf-badge', 'mj-cf-tone-error'])
      );
      // Unmatched row does NOT receive badge element or mj-cf-badge class.
      const paidRendered = statusRenderer({ value: 'Paid', data: rows[1] } as ICellRendererParams);
      expect(typeof paidRendered === 'string' ? paidRendered : paidRendered.outerHTML).not.toContain('mj-cf-badge');
      expect(statusCellClass({ value: 'Paid', data: rows[1] } as CellClassParams)).not.toContain('mj-cf-badge');

      // 2. Heatmap rule on Amount (ratio computed from Data min=100, max=500)
      const amountCol = grid.AgColumnDefs.find(c => c.field === 'Amount')!;
      const amountStyleFn = amountCol.cellStyle as (p: CellClassParams) => CellStyle | null;
      const amountClassFn = amountCol.cellClass as (p: CellClassParams) => string[];
      const expectedEval = GridConditionalFormatEngine.EvaluateCell('Amount', 500, rules, bounds);
      expect(expectedEval.Matched).toBe(true);
      expect(expectedEval.Ratio).toBeCloseTo(1, 5);

      const highStyle = amountStyleFn({ value: 500, data: rows[1] } as CellClassParams);
      expect(highStyle?.['backgroundColor']).toBe('color-mix(in srgb, var(--mj-status-success) 45%, transparent)');
      expect(highStyle?.['--mj-cf-intensity']).toBe('45%');
      expect(amountClassFn({ value: 500, data: rows[1] } as CellClassParams)).toEqual(
        expect.arrayContaining(['mj-cf-cell', 'mj-cf-heatmap', 'mj-cf-tone-success'])
      );

      // 3. Progress bar rule on Progress (min=20, max=100 -> 100 maps to 100% width)
      const progressCol = grid.AgColumnDefs.find(c => c.field === 'Progress')!;
      const progressRenderer = progressCol.cellRenderer as (p: ICellRendererParams) => HTMLElement;
      const progressEl = progressRenderer({ value: 100, data: rows[1] } as ICellRendererParams);
      expect(progressEl).toBeInstanceOf(HTMLElement);
      expect(progressEl.classList.contains('mj-cf-progress')).toBe(true);
      const fillEl = progressEl.querySelector('.mj-cf-progress-fill') as HTMLElement | null;
      expect(fillEl).not.toBeNull();
      expect(fillEl?.classList.contains('mj-cf-tone-brand')).toBe(true);
      expect(fillEl?.style.width).toBe('100%');
      expect(progressEl.querySelector('.mj-cf-progress-val')?.textContent).toBe('100');

      // 4. Sparkline rule on Trend
      const trendCol = grid.AgColumnDefs.find(c => c.field === 'Trend')!;
      const trendRenderer = trendCol.cellRenderer as (p: ICellRendererParams) => HTMLElement;
      const sparkEl = trendRenderer({ value: '10,20,15,35', data: rows[0] } as ICellRendererParams);
      expect(sparkEl).toBeInstanceOf(HTMLElement);
      expect(sparkEl.querySelector('svg.mj-cf-sparkline-svg.mj-cf-tone-info polyline')).not.toBeNull();
      expect(sparkEl.querySelector('.mj-cf-sparkline-val')?.textContent).toBe('35');

      // 5. Removing all rules immediately strips conditional formatting and refreshes grid.
      setGridOption.mockClear();
      refreshCells.mockClear();
      grid.ConditionalFormatRules = [];
      expect(setGridOption).toHaveBeenCalledWith('columnDefs', grid.AgColumnDefs);
      expect(refreshCells).toHaveBeenCalledWith({ force: true });
      const cleanAmountCol = grid.AgColumnDefs.find(c => c.field === 'Amount')!;
      expect(cleanAmountCol.cellStyle).toBeUndefined();
    });

    it('escapes XSS payloads safely via textContent in conditional format badge renderers', () => {
      const entity = makeInvoiceEntity();
      const xssPayload = '<img src=x onerror=alert(1)>';
      const rows = [{ ID: '1', Title: 'Inv XSS', Status: xssPayload, Amount: 100, Progress: 50, Trend: '' }];
      const grid = createDataGridWithEntity(entity, rows);
      grid.ConditionalFormatRules = [
        { id: 'r-xss', field: 'Status', style: 'badge', op: 'contains', value: 'onerror', tone: 'warning' },
      ];

      const statusCol = grid.AgColumnDefs.find(c => c.field === 'Status')!;
      const renderer = statusCol.cellRenderer as (p: ICellRendererParams) => HTMLElement;
      const el = renderer({ value: xssPayload, data: rows[0] } as ICellRendererParams);

      expect(el).toBeInstanceOf(HTMLElement);
      expect(el.classList.contains('mj-cf-badge')).toBe(true);
      expect(el.querySelector('img')).toBeNull();
      expect(el.textContent).toBe(xssPayload);
    });
  });

  describe('Grid Quick-Add UX Overhaul (top placement, typed controls, defaults, CanCreate gate)', () => {
    function makeCommitteeTypeEntity(canRead = true): EntityInfo {
      const typeEntity = new EntityInfo({
        ID: 'E-COMM-TYPES',
        Name: 'MJ_BizApps_Committees: Committee Types',
        DisplayName: 'Committee Types',
        Status: 'Active',
        Fields: [
          { ID: 'CT1', Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, IsPrimaryKey: true, Sequence: 1 },
          { ID: 'CT2', Name: 'Name', Type: 'nvarchar', AllowsNull: false, IsNameField: true, Sequence: 2 },
        ],
      });
      typeEntity.GetUserPermisions = () => ({
        CanRead: canRead,
        CanCreate: false,
        CanUpdate: false,
        CanDelete: false,
      }) as ReturnType<EntityInfo['GetUserPermisions']>;
      return typeEntity;
    }

    function makeCommitteeEntity(canCreate = true): EntityInfo {
      const entity = new EntityInfo({
        ID: 'E-COMMITTEES',
        Name: 'MJ_BizApps_Committees: Committees',
        DisplayName: 'Committees',
        Status: 'Active',
        AllowCreateAPI: true,
        Fields: [
          { ID: 'F1', Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, IsPrimaryKey: true, AllowUpdateAPI: false, Sequence: 1 },
          { ID: 'F2', Name: 'Name', DisplayName: 'Name', Type: 'nvarchar', AllowsNull: false, IsNameField: true, IsVirtual: true, DefaultInView: true, AllowUpdateAPI: true, Sequence: 2 },
          {
            ID: 'F3',
            Name: 'TypeID',
            DisplayName: 'Type ID',
            Type: 'uniqueidentifier',
            AllowsNull: false,
            RelatedEntityID: 'E-COMM-TYPES',
            RelatedEntity: 'MJ_BizApps_Committees: Committee Types',
            DefaultInView: true,
            AllowUpdateAPI: true,
            Sequence: 3,
          },
          {
            ID: 'F4',
            Name: 'Status',
            DisplayName: 'Status',
            Type: 'nvarchar',
            AllowsNull: false,
            DefaultValue: "('Active')",
            ValueListType: 'List',
            EntityFieldValues: [
              { ID: 'V2', Sequence: 2, Value: 'Inactive', Code: 'Inactive' },
              { ID: 'V1', Sequence: 1, Value: 'Active', Code: 'Active' },
              { ID: 'V3', Sequence: 3, Value: 'Archived', Code: 'Archived' },
            ],
            DefaultInView: true,
            AllowUpdateAPI: true,
            Sequence: 4,
          },
          {
            ID: 'F5',
            Name: 'IsPublic',
            DisplayName: 'Is Public',
            Type: 'bit',
            AllowsNull: false,
            DefaultValue: '((0))',
            DefaultInView: true,
            AllowUpdateAPI: true,
            Sequence: 5,
          },
          {
            ID: 'F6',
            Name: 'Category',
            DisplayName: 'Category',
            Type: 'nvarchar',
            AllowsNull: false,
            DefaultValue: "('Governance')",
            ValueListType: 'ListOrUserEntry',
            EntityFieldValues: [
              { ID: 'C1', Sequence: 1, Value: 'Governance', Code: 'Governance' },
              { ID: 'C2', Sequence: 2, Value: 'Standards', Code: 'Standards' },
            ],
            AllowUpdateAPI: true,
            Sequence: 6,
          },
          {
            ID: 'F7',
            Name: 'SeatLimit',
            DisplayName: 'Seat Limit',
            Type: 'int',
            AllowsNull: false,
            DefaultValue: '((12))',
            AllowUpdateAPI: true,
            Sequence: 7,
          },
          {
            ID: 'F8',
            Name: 'FormedDate',
            DisplayName: 'Formed Date',
            Type: 'date',
            AllowsNull: false,
            DefaultValue: '(getutcdate())',
            AllowUpdateAPI: true,
            Sequence: 8,
          },
        ],
      });
      entity.GetUserPermisions = () => ({
        CanRead: true,
        CanCreate: canCreate,
        CanUpdate: true,
        CanDelete: false,
      }) as ReturnType<EntityInfo['GetUserPermisions']>;
      return entity;
    }

    it('renders Quick-Add at the TOP of the grid (before mj-entity-data-grid) with typed controls and hydrated SQL defaults', async () => {
      const committeeTypeEntity = makeCommitteeTypeEntity(true);
      const committeeEntity = makeCommitteeEntity(true);
      const runViewSpy = vi.fn().mockResolvedValue({
        Success: true,
        Results: [
          { ID: 'TYPE-UUID-1', Name: 'Advisory Board' },
          { ID: 'TYPE-UUID-2', Name: 'Standing Committee' },
        ],
      });
      const fakeProvider = provider({
        Entities: [committeeEntity, committeeTypeEntity],
        EntityByName: (name: string) =>
          [committeeEntity, committeeTypeEntity].find((e) => e.Name === name) ?? null,
        RunView: runViewSpy,
      });

      const f = render(committeeEntity, fakeProvider);
      f.componentRef.setInput('config', { enableQuickAddRow: true });
      f.detectChanges();

      const quickAddRow = query(f, '[data-testid="grid-quick-add-row"]');
      const gridEl = query(f, 'mj-entity-data-grid');
      expect(quickAddRow).not.toBeNull();
      expect(gridEl).not.toBeNull();
      // Quick-Add MUST appear BEFORE mj-entity-data-grid in DOM order (top of grid, not bottom!)
      expect(Boolean(quickAddRow!.compareDocumentPosition(gridEl!) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);

      // Typed controls rendered per field metadata
      expect(query(f, '[data-field="Name"] input[type="text"]')).not.toBeNull();
      expect(query(f, '[data-field="TypeID"] mj-grid-fk-picker')).not.toBeNull();
      expect(query(f, '[data-field="Status"] mj-dropdown')).not.toBeNull();
      expect(query(f, '[data-field="IsPublic"] mj-switch')).not.toBeNull();
      expect(query(f, '[data-field="Category"] mj-combobox')).not.toBeNull();
      expect(query(f, '[data-field="SeatLimit"] mj-numeric-input')).not.toBeNull();
      expect(query(f, '[data-field="FormedDate"] mj-datepicker')).not.toBeNull();

      // Auto-label strips trailing ID on FK fields
      expect(text(f, '[data-field="TypeID"] .mj-grid-quick-add-label')).toContain('Type');
      expect(text(f, '[data-field="TypeID"] .mj-grid-quick-add-label')).not.toContain('TypeID');

      // ValueList options sorted by Sequence
      const statusField = committeeEntity.Fields.find((fld) => fld.Name === 'Status')!;
      expect(f.componentInstance.GetQuickAddValueListOptions(statusField).map((o) => o.value)).toEqual([
        'Active',
        'Inactive',
        'Archived',
      ]);

      // SQL defaults hydrated cleanly into QuickAddDraft
      expect(f.componentInstance.QuickAddDraft['Status']).toBe('Active');
      expect(f.componentInstance.QuickAddDraft['IsPublic']).toBe(false);
      expect(f.componentInstance.QuickAddDraft['Category']).toBe('Governance');
      expect(f.componentInstance.QuickAddDraft['SeatLimit']).toBe(12);
      expect(f.componentInstance.QuickAddDraft['FormedDate']).toBeUndefined(); // getutcdate() skipped

      // FK picker loads options via provider RunView with human-readable labels and stores PK on select
      const fkPickerDe = f.debugElement.query(By.directive(MjGridFkPickerComponent));
      const fkPicker = fkPickerDe.componentInstance as MjGridFkPickerComponent;
      await fkPicker.LoadOptions('Advisory');
      f.detectChanges();

      expect(runViewSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          EntityName: 'MJ_BizApps_Committees: Committee Types',
          UserSearchString: 'Advisory',
          MaxRows: 25,
          ResultType: 'simple',
        }),
        expect.anything()
      );
      expect(fkPicker.Options).toEqual([
        { value: 'TYPE-UUID-1', label: 'Advisory Board' },
        { value: 'TYPE-UUID-2', label: 'Standing Committee' },
      ]);
      fkPicker.OnValueSelected('TYPE-UUID-1');
      f.detectChanges();
      expect(f.componentInstance.QuickAddDraft['TypeID']).toBe('TYPE-UUID-1');
    });

    it('validates required fields, submits typed payload via ProviderToUse.GetEntityObject, refreshes grid, and resets back to defaults', async () => {
      const committeeTypeEntity = makeCommitteeTypeEntity(true);
      const committeeEntity = makeCommitteeEntity(true);
      let submittedPayload: Record<string, unknown> | null = null;
      const saveSpy = vi.fn().mockResolvedValue(true);
      const getEntitySpy = vi.fn().mockResolvedValue({
        SetMany: (payload: Record<string, unknown>) => {
          submittedPayload = { ...payload };
        },
        Save: saveSpy,
        LatestResult: null,
      });
      const fakeProvider = provider({
        Entities: [committeeEntity, committeeTypeEntity],
        EntityByName: (name: string) =>
          [committeeEntity, committeeTypeEntity].find((e) => e.Name === name) ?? null,
        GetEntityObject: getEntitySpy,
      });

      const f = render(committeeEntity, fakeProvider);
      f.componentInstance.ToggleQuickAddRow();
      f.detectChanges();

      // Missing Name (required, no default) -> surfaces validation error and does NOT call Save
      const failedValidation = await f.componentInstance.SubmitQuickAddRow();
      expect(failedValidation).toBe(false);
      expect(f.componentInstance.QuickAddError).toBe('Name is required.');
      expect(getEntitySpy).not.toHaveBeenCalled();

      // Populate typed fields and submit
      f.componentInstance.UpdateQuickAddField('Name', 'AI Ethics Committee');
      f.componentInstance.UpdateQuickAddField('TypeID', 'TYPE-UUID-1');
      f.componentInstance.UpdateQuickAddField('IsPublic', true);
      f.componentInstance.UpdateQuickAddField('SeatLimit', 15);
      const formed = new Date(2026, 5, 1);
      f.componentInstance.UpdateQuickAddField('FormedDate', formed);

      const dataRequests: unknown[] = [];
      f.componentInstance.dataRequest.subscribe((req) => dataRequests.push(req));

      const ok = await f.componentInstance.SubmitQuickAddRow();
      f.detectChanges();

      expect(ok).toBe(true);
      expect(saveSpy).toHaveBeenCalledTimes(1);
      expect(submittedPayload).toEqual({
        Name: 'AI Ethics Committee',
        TypeID: 'TYPE-UUID-1',
        Status: 'Active',
        IsPublic: true,
        Category: 'Governance',
        SeatLimit: 15,
        FormedDate: formed,
      });
      expect(dataRequests.length).toBe(1);
      // Draft resets cleanly back to defaults after successful create
      expect(f.componentInstance.QuickAddDraft['Name']).toBeUndefined();
      expect(f.componentInstance.QuickAddDraft['Status']).toBe('Active');
      expect(f.componentInstance.QuickAddDraft['IsPublic']).toBe(false);
      expect(f.componentInstance.QuickAddDraft['SeatLimit']).toBe(12);
    });

    it('strictly enforces CanCreate === false: hides toolbar Quick-Add button, hides row, and blocks SubmitQuickAddRow', async () => {
      const readOnlyCommittees = makeCommitteeEntity(false);
      const getEntitySpy = vi.fn();
      const fakeProvider = provider({ GetEntityObject: getEntitySpy });

      const f = render(readOnlyCommittees, fakeProvider);
      f.componentRef.setInput('config', { enableQuickAddRow: true });
      f.detectChanges();

      expect(f.componentInstance.CanQuickAddRecord).toBe(false);
      expect(
        f.componentInstance.EffectiveToolbarConfig.customButtons?.some((b) => b.id === 'mj-grid-quick-add')
      ).toBe(false);
      expect(query(f, '[data-testid="grid-quick-add-row"]')).toBeNull();

      f.componentInstance.ToggleQuickAddRow();
      const submitted = await f.componentInstance.SubmitQuickAddRow();
      expect(submitted).toBe(false);
      expect(getEntitySpy).not.toHaveBeenCalled();
    });

    it('MjGridFkPickerComponent respects CanRead === false on related entity and skips RunView', async () => {
      const deniedTypeEntity = makeCommitteeTypeEntity(false);
      const committeeEntity = makeCommitteeEntity(true);
      const runViewSpy = vi.fn();
      const fakeProvider = provider({
        Entities: [committeeEntity, deniedTypeEntity],
        EntityByName: (name: string) =>
          [committeeEntity, deniedTypeEntity].find((e) => e.Name === name) ?? null,
        RunView: runViewSpy,
      });

      const f = render(committeeEntity, fakeProvider);
      f.componentRef.setInput('config', { enableQuickAddRow: true });
      f.detectChanges();

      const fkPickerDe = f.debugElement.query(By.directive(MjGridFkPickerComponent));
      const fkPicker = fkPickerDe.componentInstance as MjGridFkPickerComponent;
      await fkPicker.LoadOptions('');
      expect(runViewSpy).not.toHaveBeenCalled();
      expect(fkPicker.ErrorMessage).toContain('No read access');
    });

    it('P1 #2 (FLS): excludes create-denied and read-denied fields from QuickAddFields, default hydration, draft updates, and SubmitQuickAddRow', async () => {
      const committeeTypeEntity = makeCommitteeTypeEntity(true);
      const committeeEntity = makeCommitteeEntity(true);
      committeeEntity.GetDeniedCreateFields = () => new Set(['seatlimit']);
      committeeEntity.GetDeniedReadFields = () => new Set(['category']);

      let submittedPayload: Record<string, unknown> | null = null;
      const getEntitySpy = vi.fn().mockResolvedValue({
        SetMany: (payload: Record<string, unknown>) => {
          submittedPayload = { ...payload };
        },
        Save: vi.fn().mockResolvedValue(true),
        LatestResult: null,
      });
      const fakeProvider = provider({
        Entities: [committeeEntity, committeeTypeEntity],
        EntityByName: (name: string) =>
          [committeeEntity, committeeTypeEntity].find((e) => e.Name === name) ?? null,
        GetEntityObject: getEntitySpy,
      });

      const f = render(committeeEntity, fakeProvider);
      f.componentRef.setInput('config', { enableQuickAddRow: true });
      f.detectChanges();

      // Denied create ('SeatLimit') and denied read ('Category') MUST be excluded from QuickAddFields and DOM
      const quickAddFieldNames = f.componentInstance.QuickAddFields.map((fld) => fld.Name);
      expect(quickAddFieldNames).not.toContain('SeatLimit');
      expect(quickAddFieldNames).not.toContain('Category');
      expect(query(f, '[data-field="SeatLimit"]')).toBeNull();
      expect(query(f, '[data-field="Category"]')).toBeNull();

      // Defaults for denied fields MUST NOT be hydrated into QuickAddDraft
      expect(f.componentInstance.QuickAddDraft['SeatLimit']).toBeUndefined();
      expect(f.componentInstance.QuickAddDraft['Category']).toBeUndefined();
      expect(f.componentInstance.QuickAddDraft['Status']).toBe('Active');

      // Direct UpdateQuickAddField attempts for denied fields are ignored
      f.componentInstance.UpdateQuickAddField('SeatLimit', 99);
      f.componentInstance.UpdateQuickAddField('Category', 'Injected');
      expect(f.componentInstance.QuickAddDraft['SeatLimit']).toBeUndefined();
      expect(f.componentInstance.QuickAddDraft['Category']).toBeUndefined();

      // SubmitQuickAddRow succeeds and NEVER includes denied fields in payload
      f.componentInstance.UpdateQuickAddField('Name', 'FLS Safe Committee');
      f.componentInstance.UpdateQuickAddField('TypeID', 'TYPE-UUID-1');
      f.componentInstance.UpdateQuickAddField('FormedDate', new Date(2026, 6, 1));
      const ok = await f.componentInstance.SubmitQuickAddRow();

      expect(ok).toBe(true);
      expect(submittedPayload).not.toBeNull();
      expect('SeatLimit' in submittedPayload!).toBe(false);
      expect('Category' in submittedPayload!).toBe(false);
      expect(submittedPayload!['Name']).toBe('FLS Safe Committee');
      expect(submittedPayload!['TypeID']).toBe('TYPE-UUID-1');
    });
  });
});
