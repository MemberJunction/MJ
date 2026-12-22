import { describe, it, expect, vi } from 'vitest';
import { Component, Input, TemplateRef, ViewChild } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MJCancellableEventArgs, type DisplayRecord, type IDatasetSchema } from '@memberjunction/display-core';
import { AgGridAngular } from 'ag-grid-angular';
import type { CellKeyDownEvent, CellValueChangedEvent, GridApi, IsFullWidthRowParams, RowHeightParams } from 'ag-grid-community';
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
  @Input() theme: unknown;
  @Input() columnDefs: unknown;
  @Input() defaultColDef: unknown;
  @Input() rowData: unknown;
  @Input() headerHeight: unknown;
  @Input() rowSelection: unknown;
  @Input() getRowId: unknown;
  @Input() getRowHeight: unknown;
  @Input() isFullWidthRow: unknown;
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
});
