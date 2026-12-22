import { describe, it, expect, vi } from 'vitest';
import { Component, Input, TemplateRef, ViewChild, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MJCancellableEventArgs, type DisplayRecord, type IDatasetSchema } from '@memberjunction/display-core';
import { AgGridAngular } from 'ag-grid-angular';
import type {
  CellKeyDownEvent,
  CellValueChangedEvent,
  ColDef,
  Column,
  ColumnMovedEvent,
  ColumnResizedEvent,
  ColumnState,
  GridApi,
  IRowNode,
  IsFullWidthRowParams,
  PostSortRowsParams,
  RowHeightParams,
  SelectionChangedEvent,
  SortChangedEvent,
} from 'ag-grid-community';
import { MJDataGridComponent } from './data-grid.component';
import { MJDataGridDetailCellRendererComponent } from './data-grid-detail-cell-renderer.component';
import { MJDataGridExpanderCellRendererComponent } from './data-grid-expander-cell-renderer.component';
import {
  IsDataGridDetailRow,
  type DataGridDetailRowContext,
  type DataGridInternalRow,
} from './data-grid.types';
import {
  BeforeDataGridCellEditEventArgs,
  BeforeDataGridRowCollapseEventArgs,
  BeforeDataGridRowExpandEventArgs,
  BeforeDataGridRowSelectEventArgs,
} from './data-grid.events';

@Component({ standalone: true, selector: 'ag-grid-angular', template: '<div data-testid="ag-grid-stub"></div>' })
class AgGridStubComponent {
  @Input() gridOptions: unknown;
  @Input() theme: unknown;
  @Input() columnDefs: unknown;
  @Input() defaultColDef: unknown;
  @Input() rowData: unknown;
  @Input() headerHeight: unknown;
  @Input() rowSelection: unknown;
  @Input() getRowId: unknown;
  @Input() getRowHeight: unknown;
  @Input() isFullWidthRow: unknown;
  @Input() postSortRows: unknown;
  @Input() fullWidthCellRenderer: unknown;
  @Input() fullWidthCellRendererParams: unknown;
  @Input() suppressCellFocus: unknown;
}

@Component({
  standalone: true,
  imports: [MJDataGridDetailCellRendererComponent],
  template: `
    <ng-template #detailTpl let-row let-rowKey="RowKey" let-collapse="Collapse">
      <div class="custom-detail" data-testid="custom-detail-tpl">
        <span class="detail-name">{{ row['Name'] }}</span>
        <span class="detail-key">{{ rowKey }}</span>
        <button type="button" class="collapse-btn" (click)="collapse()">Close</button>
      </div>
    </ng-template>
    <mj-data-grid-detail-cell-renderer />
  `,
})
class DetailHostComponent {
  @ViewChild('detailTpl', { static: true }) DetailTpl!: TemplateRef<DataGridDetailRowContext>;
  @ViewChild(MJDataGridDetailCellRendererComponent, { static: true }) Renderer!: MJDataGridDetailCellRendererComponent;
}

@Component({
  standalone: true,
  imports: [MJDataGridComponent],
  template: `
    <ng-template #detailTpl let-row>
      <div class="live-detail">
        <span data-testid="live-detail-name">{{ row['Name'] }}</span>
        <input type="text" data-testid="live-detail-input" />
      </div>
    </ng-template>
    <mj-data-grid
      [Schema]="Schema"
      [Rows]="Rows()"
      [RowExpandable]="true"
      [DetailRowTemplate]="detailTpl"
      [DetailRowHeight]="120" />
  `,
})
class LiveGridDetailHostComponent {
  public Schema: IDatasetSchema = SAMPLE_SCHEMA;
  public readonly Rows = signal<DisplayRecord[]>(SAMPLE_ROWS.map((r) => ({ ...r })));
  @ViewChild(MJDataGridComponent, { static: true }) Grid!: MJDataGridComponent;
}

const SAMPLE_ROWS: DisplayRecord[] = [
  { ID: '1', Name: 'Alpha', Amount: 100, Status: 'Open' },
  { ID: '2', Name: 'Beta', Amount: 250, Status: 'Closed' },
  { ID: '3', Name: 'Gamma', Amount: 50, Status: 'Open' },
];

const SAMPLE_SCHEMA: IDatasetSchema = {
  Name: 'Deals',
  TitleField: 'Name',
  Fields: [
    { Name: 'ID', DisplayName: 'ID', DataType: 'uuid', IsKey: true },
    { Name: 'Name', DisplayName: 'Name', DataType: 'string', SemanticRole: 'title' },
    { Name: 'Amount', DisplayName: 'Amount', DataType: 'number', SemanticRole: 'currency' },
    { Name: 'Status', DisplayName: 'Status', DataType: 'string', SemanticRole: 'status' },
  ],
};

function createGrid(configure?: (c: MJDataGridComponent) => void) {
  TestBed.overrideComponent(MJDataGridComponent, {
    remove: { imports: [AgGridAngular] },
    add: { imports: [AgGridStubComponent] },
  });
  const fixture = TestBed.createComponent(MJDataGridComponent);
  const comp = fixture.componentInstance;
  comp.Schema = SAMPLE_SCHEMA;
  comp.Rows = SAMPLE_ROWS;
  comp.RowExpandable = true;
  comp.DetailRowHeight = 320;
  comp.ShowToolbar = true;
  configure?.(comp);
  fixture.detectChanges();
  return { fixture, comp };
}

describe('MJDataGridComponent (L1A)', () => {
  describe('master-detail expansion via MIT ag-grid-community full-width rows', () => {
    it('wires isFullWidthRow, fullWidthCellRenderer, and dynamic getRowHeight', () => {
      const { comp } = createGrid();
      expect(comp.DetailCellRenderer).toBe(MJDataGridDetailCellRendererComponent);
      expect(comp.ExpandRow('2')).toBe(true);

      expect(comp.DisplayedRows).toHaveLength(4);
      const sentinel = comp.DisplayedRows[2]!;
      expect(IsDataGridDetailRow(sentinel)).toBe(true);

      const isFullWidthMaster = comp.IsFullWidthRow({ rowNode: { data: comp.DisplayedRows[1] } } as IsFullWidthRowParams<DataGridInternalRow>);
      const isFullWidthDetail = comp.IsFullWidthRow({ rowNode: { data: sentinel } } as IsFullWidthRowParams<DataGridInternalRow>);
      expect(isFullWidthMaster).toBe(false);
      expect(isFullWidthDetail).toBe(true);

      const masterHeight = comp.GetRowHeight({ data: comp.DisplayedRows[1] } as RowHeightParams<DataGridInternalRow>);
      const detailHeight = comp.GetRowHeight({ data: sentinel } as RowHeightParams<DataGridInternalRow>);
      expect(masterHeight).toBe(comp.ResolvedRowHeight);
      expect(detailHeight).toBe(320);

      expect(comp.GetRowId({ data: sentinel } as Parameters<typeof comp.GetRowId>[0])).toBe('__mj_detail__2');
      expect(comp.GetRowId({ data: comp.DisplayedRows[1]! } as Parameters<typeof comp.GetRowId>[0])).toBe('2');
    });

    it('emits MJCancellableEventArgs BeforeRowExpand and honors synchronous Cancel=true', () => {
      const { fixture, comp } = createGrid();
      const afterSpy = vi.fn();
      let seenEvent: BeforeDataGridRowExpandEventArgs | null = null;

      comp.BeforeRowExpand.subscribe((args) => {
        seenEvent = args;
        args.Cancel = true;
        args.CancelReason = 'Locked row';
      });
      comp.AfterRowExpand.subscribe(afterSpy);

      expect(comp.ExpandRow('1')).toBe(false);
      expect(seenEvent).toBeInstanceOf(MJCancellableEventArgs);
      expect(comp.IsRowExpanded('1')).toBe(false);
      expect(comp.DisplayedRows).toHaveLength(3);
      expect(afterSpy).not.toHaveBeenCalled();

      fixture.detectChanges();
      const live = fixture.nativeElement.querySelector('[data-testid="dg-live-region"]') as HTMLElement;
      expect(live.textContent).toContain('Expansion canceled');
    });

    it('emits BeforeRowCollapse and keeps detail row mounted when canceled', () => {
      const { comp } = createGrid();
      comp.ExpandRow('1');
      expect(comp.IsRowExpanded('1')).toBe(true);

      const afterCollapse = vi.fn();
      comp.BeforeRowCollapse.subscribe((args: BeforeDataGridRowCollapseEventArgs) => {
        expect(args).toBeInstanceOf(MJCancellableEventArgs);
        args.Cancel = true;
      });
      comp.AfterRowCollapse.subscribe(afterCollapse);

      expect(comp.CollapseRow('1')).toBe(false);
      expect(comp.IsRowExpanded('1')).toBe(true);
      expect(comp.DisplayedRows).toHaveLength(4);
      expect(afterCollapse).not.toHaveBeenCalled();
    });

    it('respects AllowMultipleExpanded=false and supports ExpandAll/CollapseAll', () => {
      const { comp } = createGrid((c) => {
        c.AllowMultipleExpanded = false;
      });
      comp.ExpandRow('1');
      comp.ExpandRow('2');
      expect(comp.ExpandedRowKeys).toEqual(['2']);
      expect(comp.DisplayedRows).toHaveLength(4);

      comp.AllowMultipleExpanded = true;
      comp.ExpandAll();
      expect(comp.ExpandedRowKeys).toHaveLength(3);
      expect(comp.DisplayedRows).toHaveLength(6);

      comp.CollapseAll();
      expect(comp.ExpandedRowKeys).toEqual([]);
      expect(comp.DisplayedRows).toHaveLength(3);
    });

    it('supports keyboard ArrowRight/ArrowLeft/Enter/Space expand and collapse', () => {
      const { comp } = createGrid();
      const makeEvent = (key: string, colId: string, altKey = false): CellKeyDownEvent<DataGridInternalRow> =>
        ({
          data: SAMPLE_ROWS[0]!,
          rowIndex: 0,
          colDef: { colId },
          event: new KeyboardEvent('keydown', { key, altKey, cancelable: true }),
        }) as unknown as CellKeyDownEvent<DataGridInternalRow>;

      comp.OnCellKeyDown(makeEvent('ArrowRight', '__mj_expander__'));
      expect(comp.IsRowExpanded('1')).toBe(true);

      comp.OnCellKeyDown(makeEvent('ArrowLeft', '__mj_expander__'));
      expect(comp.IsRowExpanded('1')).toBe(false);

      comp.OnCellKeyDown(makeEvent(' ', '__mj_expander__'));
      expect(comp.IsRowExpanded('1')).toBe(true);

      comp.OnCellKeyDown(makeEvent('Enter', '__mj_expander__'));
      expect(comp.IsRowExpanded('1')).toBe(false);

      comp.OnCellKeyDown(makeEvent('ArrowRight', 'Name', true));
      expect(comp.IsRowExpanded('1')).toBe(true);

      comp.OnCellKeyDown(makeEvent('ArrowLeft', 'Name', true));
      expect(comp.IsRowExpanded('1')).toBe(false);
    });
  });

  describe('detail and expander cell renderers (DOM)', () => {
    it('renders consumer DetailRowTemplate inside full-width detail renderer with Collapse callback', () => {
      const fixture = TestBed.createComponent(DetailHostComponent);
      const host = fixture.componentInstance;
      const collapseSpy = vi.fn();

      host.Renderer.agInit({
        data: {
          __mjIsDetailRow: true,
          __mjDetailKey: '__mj_detail__2',
          __mjParentKey: '2',
          __mjParentRow: SAMPLE_ROWS[1]!,
          __mjParentIndex: 1,
        },
        Template: host.DetailTpl,
        OnCollapse: collapseSpy,
        AriaLabelPrefix: 'Deals',
      } as unknown as Parameters<MJDataGridDetailCellRendererComponent['agInit']>[0]);
      fixture.detectChanges();

      const el = fixture.nativeElement as HTMLElement;
      expect(el.querySelector('.detail-name')?.textContent?.trim()).toBe('Beta');
      expect(el.querySelector('.detail-key')?.textContent?.trim()).toBe('2');
      (el.querySelector('.collapse-btn') as HTMLButtonElement).click();
      expect(collapseSpy).toHaveBeenCalledWith('2');
    });

    it('renders accessible expander button with aria-expanded and keyboard Enter/Space toggle', () => {
      const fixture = TestBed.createComponent(MJDataGridExpanderCellRendererComponent);
      const renderer = fixture.componentInstance;
      const toggleSpy = vi.fn();
      let expanded = false;

      const initParams = () =>
        ({
          data: SAMPLE_ROWS[0]!,
          node: { rowIndex: 0 },
          IsExpanded: () => expanded,
          OnToggle: (key: string) => {
            toggleSpy(key);
            expanded = !expanded;
          },
          GetRowKey: (row: DisplayRecord) => String(row['ID']),
          GetRowLabel: (row: DisplayRecord) => String(row['Name']),
        }) as unknown as Parameters<MJDataGridExpanderCellRendererComponent['agInit']>[0];

      renderer.agInit(initParams());
      fixture.detectChanges();
      const btn = fixture.nativeElement.querySelector('[data-testid="dg-expander-btn"]') as HTMLButtonElement;
      expect(btn.getAttribute('aria-expanded')).toBe('false');
      expect(btn.getAttribute('aria-controls')).toBe('mj-dg-detail-1');

      btn.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      expect(toggleSpy).toHaveBeenCalledWith('1');
      renderer.refresh(initParams());
      fixture.detectChanges();
      expect(btn.getAttribute('aria-expanded')).toBe('true');
    });
  });

  describe('editing, totals, selection, filtering, and export', () => {
    it('reverts cell edits when BeforeCellEdit is canceled and applies ModifiedValue', () => {
      const { comp } = createGrid();
      const rowCopy: DisplayRecord = { ...SAMPLE_ROWS[0]! };
      const refreshCells = vi.fn();
      (comp as unknown as { gridApi: Partial<GridApi<DataGridInternalRow>> }).gridApi = { refreshCells };

      const sub1 = comp.BeforeCellEdit.subscribe((args: BeforeDataGridCellEditEventArgs) => {
        args.Cancel = true;
      });
      comp.OnCellValueChanged({
        data: rowCopy,
        rowIndex: 0,
        colDef: { field: 'Amount' },
        oldValue: 100,
        newValue: 999,
        node: {},
      } as CellValueChangedEvent<DataGridInternalRow>);
      expect(rowCopy['Amount']).toBe(100);
      expect(refreshCells).toHaveBeenCalledTimes(1);
      sub1.unsubscribe();

      comp.BeforeCellEdit.subscribe((args: BeforeDataGridCellEditEventArgs) => {
        args.ModifiedValue = 500;
      });
      comp.OnCellValueChanged({
        data: rowCopy,
        rowIndex: 0,
        colDef: { field: 'Amount' },
        oldValue: 100,
        newValue: 999,
        node: {},
      } as CellValueChangedEvent<DataGridInternalRow>);
      expect(rowCopy['Amount']).toBe(500);
    });

    it('renders footer totals, filters via SearchText, exports TSV, and cancels selection', () => {
      const { fixture, comp } = createGrid((c) => {
        c.ShowFooterTotals = true;
        c.ColumnSummaries = { Amount: 'sum' };
        c.SelectionMode = 'multiple';
        c.ConditionalFormatRules = [{ id: 'r1', field: 'Status', style: 'badge', op: 'eq', value: 'Open', tone: 'success' }];
      });
      fixture.detectChanges();

      const footer = fixture.nativeElement.querySelector('[data-testid="dg-footer-totals"]') as HTMLElement;
      expect(footer.textContent).toContain('SUM: 400');

      const tsv = comp.ExportTsv(true);
      expect(tsv).toContain('Name\tStatus\tAmount');
      expect(tsv).toContain('Alpha\tOpen\t100');

      comp.BeforeRowSelect.subscribe((args: BeforeDataGridRowSelectEventArgs) => {
        if (args.RowKey === '2') args.Cancel = true;
      });
      comp.SelectRows(['1', '2', '3']);
      expect(comp.SelectedRowKeys).toEqual(['1', '3']);

      comp.OnSearchInput('Beta');
      expect(comp.MasterRowCount).toBe(1);

      const saved = comp.GetState();
      comp.ApplyState({ ...saved, SearchText: '', ExpandedRowKeys: ['3'] });
      expect(comp.MasterRowCount).toBe(3);
      expect(comp.IsRowExpanded('3')).toBe(true);
    });
  });

  describe('Cycle 2 regression tests (F-1 to F-5)', () => {
    it('F-1: keeps detail sentinel attached after PostSortRows and evaluates filterValueGetter from parent', () => {
      const { comp } = createGrid();
      const rows: DisplayRecord[] = [
        { ID: '1', Name: 'Alpha', Amount: 100, Status: 'Open' },
        { ID: '2', Name: 'Bravo', Amount: 200, Status: 'Closed' },
        { ID: '3', Name: 'Charlie', Amount: 300, Status: 'Open' },
      ];
      comp.Rows = rows;
      comp.ExpandRow('1');

      const detailRow = comp.DisplayedRows.find((r) => IsDataGridDetailRow(r))!;
      const makeNode = (data: DataGridInternalRow) => ({ data }) as IRowNode<DataGridInternalRow>;
      const nodes = [
        makeNode(detailRow),
        makeNode(rows[2]!),
        makeNode(rows[1]!),
        makeNode(rows[0]!),
      ];
      comp.PostSortRows({ nodes } as PostSortRowsParams<DataGridInternalRow>);
      expect(nodes.map((n) => (IsDataGridDetailRow(n.data) ? `DETAIL(${n.data.__mjParentKey})` : n.data?.['Name']))).toEqual([
        'Charlie',
        'Bravo',
        'Alpha',
        'DETAIL(1)',
      ]);

      const nameCol = comp.ColumnDefs.find((c) => c.field === 'Name') as ColDef<DataGridInternalRow>;
      expect(typeof nameCol.filterValueGetter).toBe('function');
      const filterFn = nameCol.filterValueGetter as (params: { data: DataGridInternalRow }) => unknown;
      expect(filterFn({ data: detailRow })).toBe('Alpha');
      expect(filterFn({ data: rows[2]! })).toBe('Charlie');
    });

    it('F-1 (real AgGridAngular): keeps detail row attached on header sort and matching on column filter', async () => {
      const fixture = TestBed.createComponent(MJDataGridComponent);
      const comp = fixture.componentInstance;
      let api: GridApi<DataGridInternalRow> | null = null;
      const origOnGridReady = comp.OnGridReady.bind(comp);
      vi.spyOn(comp, 'OnGridReady').mockImplementation((e) => {
        api = e.api;
        origOnGridReady(e);
      });

      comp.Schema = SAMPLE_SCHEMA;
      comp.Rows = [
        { ID: '1', Name: 'Alpha', Amount: 100, Status: 'Open' },
        { ID: '2', Name: 'Bravo', Amount: 200, Status: 'Closed' },
        { ID: '3', Name: 'Charlie', Amount: 300, Status: 'Open' },
      ];
      comp.RowExpandable = true;
      comp.ExpandRow('1');

      fixture.detectChanges();
      await vi.waitFor(
        () => {
          fixture.detectChanges();
          expect(api).not.toBeNull();
        },
        { timeout: 2000 },
      );
      const gridApi = api!;

      // Sort descending by Name: Charlie | Bravo | Alpha | DETAIL(1)
      gridApi.applyColumnState({ state: [{ colId: 'Name', sort: 'desc' }], defaultState: { sort: null } });
      const sortedLabels: string[] = [];
      gridApi.forEachNodeAfterFilterAndSort((node) => {
        if (!node.data) return;
        sortedLabels.push(IsDataGridDetailRow(node.data) ? `DETAIL(${node.data.__mjParentKey})` : String(node.data['Name']));
      });
      expect(sortedLabels).toEqual(['Charlie', 'Bravo', 'Alpha', 'DETAIL(1)']);

      // Filter Name = 'Charlie': DETAIL(1) must be excluded
      await gridApi.setFilterModel({ Name: { filterType: 'text', type: 'equals', filter: 'Charlie' } });
      const charlieFiltered: string[] = [];
      gridApi.forEachNodeAfterFilterAndSort((node) => {
        if (!node.data) return;
        charlieFiltered.push(IsDataGridDetailRow(node.data) ? `DETAIL(${node.data.__mjParentKey})` : String(node.data['Name']));
      });
      expect(charlieFiltered).toEqual(['Charlie']);

      // Filter Name = 'Alpha': Alpha AND DETAIL(1) must both remain visible
      await gridApi.setFilterModel({ Name: { filterType: 'text', type: 'equals', filter: 'Alpha' } });
      const alphaFiltered: string[] = [];
      gridApi.forEachNodeAfterFilterAndSort((node) => {
        if (!node.data) return;
        alphaFiltered.push(IsDataGridDetailRow(node.data) ? `DETAIL(${node.data.__mjParentKey})` : String(node.data['Name']));
      });
      expect(alphaFiltered).toEqual(['Alpha', 'DETAIL(1)']);
    });

    it('F-2: caches FullWidthCellRendererParams until DetailRowTemplate or AriaLabel changes', () => {
      const { fixture, comp } = createGrid();
      const initial = comp.FullWidthCellRendererParams;
      fixture.detectChanges();
      expect(comp.FullWidthCellRendererParams).toBe(initial);

      comp.ExpandRow('1');
      fixture.detectChanges();
      expect(comp.FullWidthCellRendererParams).toBe(initial);

      comp.ExpandRow('2');
      fixture.detectChanges();
      expect(comp.FullWidthCellRendererParams).toBe(initial);

      comp.AriaLabel = 'Renamed grid';
      expect(comp.FullWidthCellRendererParams).not.toBe(initial);
      expect(comp.FullWidthCellRendererParams.AriaLabelPrefix).toBe('Renamed grid');
    });

    it('F-3: reverts column state on canceled sort/resize/move and emits/cancels user BeforeRowSelect', () => {
      const { comp } = createGrid((c) => {
        c.SelectionMode = 'single';
      });
      let state: ColumnState[] = [
        { colId: 'Name', width: 150, sort: null },
        { colId: 'Amount', width: 120, sort: null },
      ];
      const applyColumnState = vi.fn((params: { defaultState?: Partial<ColumnState>; state?: ColumnState[]; applyOrder?: boolean }) => {
        const defaultSort = params.defaultState?.sort;
        if (defaultSort !== undefined) {
          state = state.map((col) => ({ ...col, sort: defaultSort, sortIndex: null }));
        }
        if (params.state) {
          const byId = new Map(params.state.map((s) => [s.colId, s]));
          const merged = state.map((col) => {
            const patch = byId.get(col.colId);
            return patch ? { ...col, ...patch } : col;
          });
          if (params.applyOrder) {
            const mergedById = new Map(merged.map((col) => [col.colId, col]));
            const ordered = params.state
              .map((s) => mergedById.get(s.colId))
              .filter((col): col is ColumnState => col !== undefined);
            const seen = new Set(ordered.map((c) => c.colId));
            state = [...ordered, ...merged.filter((c) => !seen.has(c.colId))];
          } else {
            state = merged;
          }
        }
        return true;
      });
      const node1Selected = { setSelected: vi.fn(), data: SAMPLE_ROWS[0]!, rowIndex: 0 } as unknown as IRowNode<DataGridInternalRow>;
      const node2Selected = { setSelected: vi.fn(), data: SAMPLE_ROWS[1]!, rowIndex: 1 } as unknown as IRowNode<DataGridInternalRow>;
      let selectedNodes: IRowNode<DataGridInternalRow>[] = [];
      const mockApi = {
        getColumnState: () => state.map((s) => ({ ...s })),
        applyColumnState,
        getSelectedNodes: () => selectedNodes,
        forEachNode: (cb: (node: IRowNode<DataGridInternalRow>) => void) => {
          cb(node1Selected);
          cb(node2Selected);
        },
        deselectAll: vi.fn(),
      } as unknown as GridApi<DataGridInternalRow>;

      comp.OnGridReady({ api: mockApi } as Parameters<typeof comp.OnGridReady>[0]);

      // Canceled sort restores previous column state
      state = [
        { colId: 'Name', width: 150, sort: 'asc', sortIndex: 0 },
        { colId: 'Amount', width: 120, sort: null },
      ];
      const sortSub = comp.BeforeSortChange.subscribe((args) => {
        args.Cancel = true;
      });
      comp.OnSortChanged({} as SortChangedEvent<DataGridInternalRow>);
      expect(state[0]?.sort).toBeNull();
      expect(applyColumnState).toHaveBeenCalledTimes(1);
      sortSub.unsubscribe();

      // Canceled resize restores previous width
      state = [
        { colId: 'Name', width: 320, sort: null },
        { colId: 'Amount', width: 120, sort: null },
      ];
      const resizeSub = comp.BeforeColumnResize.subscribe((args) => {
        args.Cancel = true;
      });
      comp.OnColumnResized({
        finished: true,
        column: { getColId: () => 'Name', getActualWidth: () => 320 } as Column,
      } as ColumnResizedEvent<DataGridInternalRow>);
      expect(state[0]?.width).toBe(150);
      resizeSub.unsubscribe();

      // Canceled move restores previous order
      state = [
        { colId: 'Amount', width: 120, sort: null },
        { colId: 'Name', width: 150, sort: null },
      ];
      const moveSub = comp.BeforeColumnMove.subscribe((args) => {
        args.Cancel = true;
      });
      comp.OnColumnMoved({
        finished: true,
        toIndex: 0,
        column: { getColId: () => 'Amount' } as Column,
      } as ColumnMovedEvent<DataGridInternalRow>);
      expect(state.map((s) => s.colId)).toEqual(['Name', 'Amount']);
      moveSub.unsubscribe();

      // User selection emits BeforeRowSelect and cancels selection
      const seenSelects: string[] = [];
      comp.BeforeRowSelect.subscribe((args) => {
        seenSelects.push(args.RowKey);
        if (args.RowKey === '2') args.Cancel = true;
      });
      selectedNodes = [node1Selected];
      comp.OnSelectionChanged({} as SelectionChangedEvent<DataGridInternalRow>);
      expect(comp.SelectedRowKeys).toEqual(['1']);

      selectedNodes = [node2Selected];
      comp.OnSelectionChanged({} as SelectionChangedEvent<DataGridInternalRow>);
      expect(seenSelects).toEqual(['1', '2']);
      expect(comp.SelectedRowKeys).toEqual(['1']);
      expect(node2Selected.setSelected).toHaveBeenCalledWith(false);
    });

    it('F-4: emits BeforeRowClick and AfterRowClick once per click with Field populated', async () => {
      const fixture = TestBed.createComponent(MJDataGridComponent);
      const comp = fixture.componentInstance;
      let api: GridApi<DataGridInternalRow> | null = null;
      const origOnGridReady = comp.OnGridReady.bind(comp);
      vi.spyOn(comp, 'OnGridReady').mockImplementation((e) => {
        api = e.api;
        origOnGridReady(e);
      });
      comp.Schema = SAMPLE_SCHEMA;
      comp.Rows = SAMPLE_ROWS;
      const beforeClicks: Array<string | undefined> = [];
      const afterClicks: Array<string | undefined> = [];
      comp.BeforeRowClick.subscribe((args) => beforeClicks.push(args.Field));
      comp.AfterRowClick.subscribe((args) => afterClicks.push(args.Field));
      fixture.detectChanges();
      await vi.waitFor(
        () => {
          fixture.detectChanges();
          expect(api).not.toBeNull();
        },
        { timeout: 2000 },
      );

      const cell = fixture.nativeElement.querySelector('.ag-cell[col-id="Name"]') as HTMLElement | null;
      expect(cell).not.toBeNull();
      // Dispatch real cellClicked + rowClicked through AG Grid's event bus to verify only cellClicked emits Before/AfterRowClick
      const rowNode = api!.getDisplayedRowAtIndex(0)!;
      const nameCol = api!.getColumn('Name')!;
      api!.dispatchEvent({
        type: 'cellClicked',
        api: api!,
        context: undefined,
        column: nameCol,
        colDef: nameCol.getColDef(),
        value: 'Alpha',
        data: rowNode.data,
        node: rowNode,
        rowIndex: 0,
        rowPinned: null,
        event: new MouseEvent('click', { bubbles: true }),
      } as Parameters<GridApi<DataGridInternalRow>['dispatchEvent']>[0]);
      api!.dispatchEvent({
        type: 'rowClicked',
        api: api!,
        context: undefined,
        data: rowNode.data,
        node: rowNode,
        rowIndex: 0,
        rowPinned: null,
        event: new MouseEvent('click', { bubbles: true }),
      } as Parameters<GridApi<DataGridInternalRow>['dispatchEvent']>[0]);

      await vi.waitFor(
        () => {
          fixture.detectChanges();
          expect(beforeClicks).toEqual(['Name']);
          expect(afterClicks).toEqual(['Name']);
        },
        { timeout: 2000 },
      );
    });

    it('F-5: infers columns in Rows setter when neither Columns nor Schema is set', () => {
      TestBed.overrideComponent(MJDataGridComponent, {
        remove: { imports: [AgGridAngular] },
        add: { imports: [AgGridStubComponent] },
      });
      const fixture = TestBed.createComponent(MJDataGridComponent);
      const comp = fixture.componentInstance;
      fixture.detectChanges();
      expect(comp.ColumnDefs).toHaveLength(0);

      // Simulate async load after init
      comp.Rows = [
        { ID: '1', Title: 'First', Score: 10 },
        { ID: '2', Title: 'Second', Score: 20 },
      ];
      fixture.detectChanges();
      expect(comp.ColumnDefs.map((c) => c.field)).toEqual(['ID', 'Title', 'Score']);
    });
  });

  describe('Cycle 3 regression tests (real AgGridAngular: F-3, F-17, F-18)', () => {
    async function flushGridTimers(steps = 3): Promise<void> {
      for (let i = 0; i < steps; i++) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    }

    it('F-3 (real AgGridAngular): restoration events never re-emit Before*/After*/SelectionChanged/StateChanged and ClearSelection/SelectRows emit once', async () => {
      const fixture = TestBed.createComponent(MJDataGridComponent);
      const comp = fixture.componentInstance;
      let api: GridApi<DataGridInternalRow> | null = null;
      const origOnGridReady = comp.OnGridReady.bind(comp);
      vi.spyOn(comp, 'OnGridReady').mockImplementation((e) => {
        api = e.api;
        origOnGridReady(e);
      });

      comp.Schema = SAMPLE_SCHEMA;
      comp.Rows = SAMPLE_ROWS.map((r) => ({ ...r }));
      comp.SelectionMode = 'single';
      fixture.detectChanges();
      await vi.waitFor(
        () => {
          fixture.detectChanges();
          expect(api).not.toBeNull();
        },
        { timeout: 2000 },
      );
      const gridApi = api!;
      await flushGridTimers();

      // Track counts
      let beforeSort = 0;
      let afterSort = 0;
      let beforeResize = 0;
      let afterResize = 0;
      let beforeMove = 0;
      let afterMove = 0;
      let stateChanged = 0;
      const beforeSelects: string[] = [];
      const afterSelects: string[] = [];
      const selectionChangedEvents: string[][] = [];

      comp.BeforeSortChange.subscribe((args) => {
        beforeSort++;
        if (args.NextSortState.some((s) => s.field === 'Name' && s.direction === 'asc')) {
          args.Cancel = true;
        }
      });
      comp.AfterSortChange.subscribe(() => afterSort++);
      comp.BeforeColumnResize.subscribe((args) => {
        beforeResize++;
        if (args.Field === 'Name') {
          args.Cancel = true;
        }
      });
      comp.AfterColumnResize.subscribe(() => afterResize++);
      comp.BeforeColumnMove.subscribe((args) => {
        beforeMove++;
        if (args.Field === 'Amount') {
          args.Cancel = true;
        }
      });
      comp.AfterColumnMove.subscribe(() => afterMove++);
      comp.BeforeRowSelect.subscribe((args) => {
        beforeSelects.push(args.RowKey);
        if (args.RowKey === '2') {
          args.Cancel = true;
        }
      });
      comp.AfterRowSelect.subscribe((args) => afterSelects.push(args.RowKey));
      comp.SelectionChanged.subscribe((keys) => selectionChangedEvents.push([...keys]));
      comp.StateChanged.subscribe(() => stateChanged++);

      // 1) Canceled sort must emit BeforeSortChange once and restore sort to null without re-emitting
      gridApi.applyColumnState({ state: [{ colId: 'Name', sort: 'asc' }], defaultState: { sort: null } });
      await flushGridTimers();
      expect(beforeSort).toBe(1);
      expect(afterSort).toBe(0);
      expect(stateChanged).toBe(0);
      expect(gridApi.getColumnState().find((c) => c.colId === 'Name')?.sort ?? null).toBeNull();

      // 2) Canceled resize must emit BeforeColumnResize once and restore width without re-emitting
      const initialWidth = gridApi.getColumn('Name')!.getActualWidth();
      gridApi.setColumnWidths([{ key: 'Name', newWidth: initialWidth + 120 }], true);
      await flushGridTimers();
      expect(beforeResize).toBe(1);
      expect(afterResize).toBe(0);
      expect(stateChanged).toBe(0);
      expect(gridApi.getColumn('Name')!.getActualWidth()).toBe(initialWidth);

      // 3) Canceled move must emit BeforeColumnMove once and restore order without re-emitting
      const initialOrder = gridApi.getColumnState().map((c) => c.colId);
      const amountIdx = initialOrder.indexOf('Amount');
      const targetIdx = amountIdx === 0 ? 1 : 0;
      gridApi.moveColumns(['Amount'], targetIdx);
      await flushGridTimers();
      expect(beforeMove).toBe(1);
      expect(afterMove).toBe(0);
      expect(stateChanged).toBe(0);
      expect(gridApi.getColumnState().map((c) => c.colId)).toEqual(initialOrder);

      // 4) Select row 1 (accepted), then try to select row 2 (canceled) — row 1 stays selected with no re-emission
      gridApi.getRowNode('1')!.setSelected(true);
      await flushGridTimers();
      expect(beforeSelects).toEqual(['1']);
      expect(afterSelects).toEqual(['1']);
      expect(selectionChangedEvents).toEqual([['1']]);
      expect(stateChanged).toBe(1);

      gridApi.getRowNode('2')!.setSelected(true);
      await flushGridTimers();
      expect(beforeSelects).toEqual(['1', '2']);
      expect(afterSelects).toEqual(['1']);
      expect(selectionChangedEvents).toEqual([['1']]);
      expect(stateChanged).toBe(1);
      expect(comp.SelectedRowKeys).toEqual(['1']);
      expect(gridApi.getRowNode('1')!.isSelected()).toBe(true);
      expect(gridApi.getRowNode('2')!.isSelected()).toBe(false);

      // 5) SelectRows and ClearSelection must each emit SelectionChanged & StateChanged exactly once
      comp.SelectRows(['3']);
      await flushGridTimers();
      expect(selectionChangedEvents).toEqual([['1'], ['3']]);
      expect(stateChanged).toBe(2);
      expect(comp.SelectedRowKeys).toEqual(['3']);

      comp.ClearSelection();
      await flushGridTimers();
      expect(selectionChangedEvents).toEqual([['1'], ['3'], []]);
      expect(stateChanged).toBe(3);
      expect(comp.SelectedRowKeys).toEqual([]);
      expect(gridApi.getSelectedNodes()).toHaveLength(0);
    });

    it('F-3 (real AgGridAngular): preset SortState=[Name asc] with conditional Amount veto emits one BeforeSortChange, zero AfterSortChange/StateChanged, and preserves SortState', async () => {
      const fixture = TestBed.createComponent(MJDataGridComponent);
      const comp = fixture.componentInstance;
      let api: GridApi<DataGridInternalRow> | null = null;
      const origOnGridReady = comp.OnGridReady.bind(comp);
      vi.spyOn(comp, 'OnGridReady').mockImplementation((e) => {
        api = e.api;
        origOnGridReady(e);
      });

      comp.Schema = SAMPLE_SCHEMA;
      comp.Rows = SAMPLE_ROWS.map((r) => ({ ...r }));
      comp.SortState = [{ field: 'Name', direction: 'asc' }];
      fixture.detectChanges();
      await vi.waitFor(
        () => {
          fixture.detectChanges();
          expect(api).not.toBeNull();
        },
        { timeout: 2000 },
      );
      const gridApi = api!;
      await flushGridTimers();

      expect(gridApi.getColumnState().find((c) => c.colId === 'Name')?.sort).toBe('asc');
      expect(comp.SortState).toEqual([{ field: 'Name', direction: 'asc' }]);

      let beforeSort = 0;
      let afterSort = 0;
      let stateChanged = 0;
      comp.BeforeSortChange.subscribe((args) => {
        beforeSort++;
        if (args.NextSortState.some((s) => s.field === 'Amount')) {
          args.Cancel = true;
        }
      });
      comp.AfterSortChange.subscribe(() => afterSort++);
      comp.StateChanged.subscribe(() => stateChanged++);

      // Attempt to sort by Amount — must be vetoed and restored to Name asc with no re-emission
      gridApi.applyColumnState({ state: [{ colId: 'Amount', sort: 'asc' }], defaultState: { sort: null } });
      await flushGridTimers();

      expect(beforeSort).toBe(1);
      expect(afterSort).toBe(0);
      expect(stateChanged).toBe(0);
      expect(comp.SortState).toEqual([{ field: 'Name', direction: 'asc' }]);
      expect(gridApi.getColumnState().find((c) => c.colId === 'Name')?.sort).toBe('asc');
      expect(gridApi.getColumnState().find((c) => c.colId === 'Amount')?.sort ?? null).toBeNull();

      // Updating SortState via setter and ApplyState syncs AG Grid column state and preserves veto restoration
      comp.SortState = [{ field: 'Status', direction: 'desc' }];
      await flushGridTimers();
      expect(gridApi.getColumnState().find((c) => c.colId === 'Status')?.sort).toBe('desc');
      expect(beforeSort).toBe(1);
      expect(afterSort).toBe(0);
      expect(stateChanged).toBe(0);

      gridApi.applyColumnState({ state: [{ colId: 'Amount', sort: 'desc' }], defaultState: { sort: null } });
      await flushGridTimers();
      expect(beforeSort).toBe(2);
      expect(afterSort).toBe(0);
      expect(stateChanged).toBe(0);
      expect(comp.SortState).toEqual([{ field: 'Status', direction: 'desc' }]);
      expect(gridApi.getColumnState().find((c) => c.colId === 'Status')?.sort).toBe('desc');

      comp.ApplyState({ ...comp.GetState(), SortState: [{ field: 'Name', direction: 'desc' }] });
      await flushGridTimers();
      expect(gridApi.getColumnState().find((c) => c.colId === 'Name')?.sort).toBe('desc');
      expect(beforeSort).toBe(2);
      expect(afterSort).toBe(0);
      expect(stateChanged).toBe(0);
    });

    it('F-17 (real AgGridAngular): toggles aria-expanded on expander buttons across ExpandRow, single-expand replacement, CollapseRow, ExpandedRowKeys, and ApplyState', async () => {
      const fixture = TestBed.createComponent(MJDataGridComponent);
      const comp = fixture.componentInstance;
      let api: GridApi<DataGridInternalRow> | null = null;
      const origOnGridReady = comp.OnGridReady.bind(comp);
      vi.spyOn(comp, 'OnGridReady').mockImplementation((e) => {
        api = e.api;
        origOnGridReady(e);
      });

      comp.Schema = SAMPLE_SCHEMA;
      comp.Rows = SAMPLE_ROWS.map((r) => ({ ...r }));
      comp.RowExpandable = true;
      comp.AllowMultipleExpanded = false;
      fixture.detectChanges();
      await vi.waitFor(
        () => {
          fixture.detectChanges();
          expect(api).not.toBeNull();
          expect(fixture.nativeElement.querySelectorAll('[data-testid="dg-expander-btn"]').length).toBe(3);
        },
        { timeout: 2000 },
      );

      const getExpanderAria = (rowId: string): string | null => {
        const btn = fixture.nativeElement.querySelector(
          `[row-id="${rowId}"] [data-testid="dg-expander-btn"]`,
        ) as HTMLButtonElement | null;
        return btn?.getAttribute('aria-expanded') ?? null;
      };

      expect(getExpanderAria('1')).toBe('false');
      expect(getExpanderAria('2')).toBe('false');

      comp.ExpandRow('1');
      fixture.detectChanges();
      expect(getExpanderAria('1')).toBe('true');
      expect(getExpanderAria('2')).toBe('false');

      // Single-expand replacement flips row 1 back to false and row 2 to true
      comp.ExpandRow('2');
      fixture.detectChanges();
      expect(getExpanderAria('1')).toBe('false');
      expect(getExpanderAria('2')).toBe('true');

      comp.CollapseRow('2');
      fixture.detectChanges();
      expect(getExpanderAria('2')).toBe('false');

      comp.ExpandedRowKeys = ['1'];
      fixture.detectChanges();
      expect(getExpanderAria('1')).toBe('true');
      expect(getExpanderAria('2')).toBe('false');

      comp.ApplyState({ ...comp.GetState(), ExpandedRowKeys: ['2'] });
      fixture.detectChanges();
      expect(getExpanderAria('1')).toBe('false');
      expect(getExpanderAria('2')).toBe('true');
    });

    it('F-18 (real AgGridAngular): updates expanded detail template when Rows changes while preserving typed input DOM state', async () => {
      const refreshSpy = vi.spyOn(MJDataGridDetailCellRendererComponent.prototype, 'refresh');
      const fixture = TestBed.createComponent(LiveGridDetailHostComponent);
      const host = fixture.componentInstance;
      let api: GridApi<DataGridInternalRow> | null = null;
      const origOnGridReady = host.Grid.OnGridReady.bind(host.Grid);
      vi.spyOn(host.Grid, 'OnGridReady').mockImplementation((e) => {
        api = e.api;
        origOnGridReady(e);
      });

      fixture.detectChanges();
      await vi.waitFor(
        () => {
          fixture.detectChanges();
          expect(api).not.toBeNull();
        },
        { timeout: 2000 },
      );

      host.Grid.ExpandRow('1');
      fixture.detectChanges();
      await vi.waitFor(
        () => {
          fixture.detectChanges();
          expect(fixture.nativeElement.querySelector('[data-testid="live-detail-name"]')?.textContent?.trim()).toBe('Alpha');
        },
        { timeout: 2000 },
      );

      const inputEl = fixture.nativeElement.querySelector('[data-testid="live-detail-input"]') as HTMLInputElement;
      expect(inputEl).not.toBeNull();
      inputEl.value = 'typed user note';

      // Update Rows with new value for expanded row 1
      host.Rows.set(host.Rows().map((row) => (row['ID'] === '1' ? { ...row, Name: 'Alpha Updated' } : { ...row })));
      fixture.detectChanges();
      await vi.waitFor(
        () => {
          fixture.detectChanges();
          expect(refreshSpy).toHaveBeenCalled();
          expect(fixture.nativeElement.querySelector('[data-testid="live-detail-name"]')?.textContent?.trim()).toBe('Alpha Updated');
        },
        { timeout: 2000 },
      );

      const inputElAfter = fixture.nativeElement.querySelector('[data-testid="live-detail-input"]') as HTMLInputElement;
      expect(inputElAfter).toBe(inputEl);
      expect(inputElAfter.value).toBe('typed user note');
    });

    it('F-20 (real AgGridAngular): clears destroyed gridApi on empty-search teardown and applies SortState/ApplyState cleanly on recreated grid', async () => {
      const fixture = TestBed.createComponent(MJDataGridComponent);
      const comp = fixture.componentInstance;
      const readyApis: GridApi<DataGridInternalRow>[] = [];
      const origOnGridReady = comp.OnGridReady.bind(comp);
      vi.spyOn(comp, 'OnGridReady').mockImplementation((e) => {
        readyApis.push(e.api);
        origOnGridReady(e);
      });
      const destroyedSpy = vi.spyOn(comp, 'OnGridPreDestroyed');

      comp.Schema = SAMPLE_SCHEMA;
      comp.Rows = SAMPLE_ROWS.map((r) => ({ ...r }));
      comp.ShowToolbar = true;
      fixture.detectChanges();
      await vi.waitFor(
        () => {
          fixture.detectChanges();
          expect(readyApis).toHaveLength(1);
        },
        { timeout: 2000 },
      );

      const firstApi = readyApis[0]!;
      expect(firstApi.isDestroyed()).toBe(false);

      // Search to zero rows so @if/@else destroys <ag-grid-angular>
      comp.OnSearchInput('___NO_MATCH___');
      fixture.detectChanges();
      await vi.waitFor(
        () => {
          expect(destroyedSpy).toHaveBeenCalledTimes(1);
          expect(firstApi.isDestroyed()).toBe(true);
          expect(fixture.nativeElement.querySelector('[data-testid="dg-empty"]')).not.toBeNull();
        },
        { timeout: 2000 },
      );

      // Setting SortState and calling ApplyState while grid is destroyed must not throw
      expect(() => {
        comp.SortState = [{ field: 'Name', direction: 'desc' }];
      }).not.toThrow();
      expect(() => {
        comp.ApplyState({
          ...comp.GetState(),
          SearchText: '',
          SortState: [{ field: 'Name', direction: 'desc' }],
        });
      }).not.toThrow();

      // Recreated <ag-grid-angular> must mount cleanly and display the descending sort
      fixture.detectChanges();
      await vi.waitFor(
        () => {
          fixture.detectChanges();
          expect(readyApis).toHaveLength(2);
        },
        { timeout: 2000 },
      );

      const secondApi = readyApis[1]!;
      expect(secondApi).not.toBe(firstApi);
      expect(secondApi.isDestroyed()).toBe(false);
      expect(secondApi.getColumnState().find((c) => c.colId === 'Name')?.sort).toBe('desc');

      const orderedNames: string[] = [];
      secondApi.forEachNodeAfterFilterAndSort((node) => {
        if (node.data && !IsDataGridDetailRow(node.data)) {
          orderedNames.push(String(node.data['Name']));
        }
      });
      expect(orderedNames).toEqual(['Gamma', 'Beta', 'Alpha']);
    });
  });
});
