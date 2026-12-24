import { describe, it, expect, vi } from 'vitest';
import { Component, TemplateRef, ViewChild, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MJCancellableEventArgs, type DisplayRecord, type IDatasetSchema } from '@memberjunction/display-core';
import { MJGridController } from '@memberjunction/display-core/dom';
import { MJDataGridComponent } from './data-grid.component';
import type { DataGridCellTemplateContext, DataGridDetailRowContext } from './data-grid.types';
import {
  BeforeDataGridCellEditEventArgs,
  BeforeDataGridRowCollapseEventArgs,
  BeforeDataGridRowExpandEventArgs,
  BeforeDataGridRowSelectEventArgs,
  BeforeDataGridSortChangeEventArgs,
} from './data-grid.events';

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
    { Name: 'Name', DisplayName: 'Name', DataType: 'string', SemanticRole: 'title', IsEditable: true },
    { Name: 'Amount', DisplayName: 'Amount', DataType: 'number', SemanticRole: 'currency', IsEditable: true },
    { Name: 'Status', DisplayName: 'Status', DataType: 'string', SemanticRole: 'status', IsEditable: true },
  ],
};

@Component({
  standalone: true,
  imports: [MJDataGridComponent],
  template: `
    <ng-template #detailTpl let-row let-rowKey="RowKey" let-collapse="Collapse">
      <div class="custom-detail" data-testid="custom-detail-tpl">
        <span data-testid="detail-name">{{ row['Name'] }}</span>
        <span data-testid="detail-key">{{ rowKey }}</span>
        <button type="button" data-testid="detail-collapse-btn" (click)="collapse()">Close</button>
      </div>
    </ng-template>
    <ng-template #cellTpl let-val let-field="Field">
      <span class="custom-cell" [attr.data-custom-field]="field">{{ val }}</span>
    </ng-template>
    <mj-data-grid
      [Schema]="Schema"
      [Rows]="Rows()"
      [RowExpandable]="true"
      [DetailRowTemplate]="detailTpl"
      [CellTemplate]="UseCellTpl ? cellTpl : null" />
  `,
})
class SlotHostComponent {
  public Schema: IDatasetSchema = SAMPLE_SCHEMA;
  public readonly Rows = signal<DisplayRecord[]>(SAMPLE_ROWS.map((r) => ({ ...r })));
  public UseCellTpl = false;
  @ViewChild('detailTpl', { static: true }) DetailTpl!: TemplateRef<DataGridDetailRowContext>;
  @ViewChild('cellTpl', { static: true }) CellTpl!: TemplateRef<DataGridCellTemplateContext>;
  @ViewChild(MJDataGridComponent, { static: true }) Grid!: MJDataGridComponent;
}

function createGrid(configure?: (c: MJDataGridComponent) => void) {
  const fixture = TestBed.createComponent(MJDataGridComponent);
  const comp = fixture.componentInstance;
  comp.Schema = SAMPLE_SCHEMA;
  comp.Rows = SAMPLE_ROWS.map((r) => ({ ...r }));
  comp.RowExpandable = true;
  comp.SelectionMode = 'multiple';
  comp.Editable = true;
  configure?.(comp);
  fixture.detectChanges();
  return { fixture, comp };
}

describe('MJDataGridComponent (L1A Thin Containment over MJGridController)', () => {
  it('mounts MJGridController inside .mj-ng-l1-host and destroys cleanly on ngOnDestroy', () => {
    const { fixture, comp } = createGrid();
    expect(comp.Controller).toBeInstanceOf(MJGridController);
    expect(comp.Controller!.IsMounted).toBe(true);

    const root = fixture.nativeElement.querySelector('[data-mj-display="grid"]');
    expect(root).not.toBeNull();

    const ctrl = comp.Controller!;
    fixture.destroy();
    expect(ctrl.IsDestroyed).toBe(true);
    expect(comp.Controller).toBeNull();
  });

  it('expands/collapses master-detail rows and honors BeforeRowExpand / BeforeRowCollapse cancellation', () => {
    const { fixture, comp } = createGrid();
    const afterExpand = vi.fn();
    const afterCollapse = vi.fn();
    comp.AfterRowExpand.subscribe(afterExpand);
    comp.AfterRowCollapse.subscribe(afterCollapse);

    expect(comp.ExpandRow('2')).toBe(true);
    expect(comp.IsRowExpanded('2')).toBe(true);
    expect(afterExpand).toHaveBeenCalledTimes(1);
    expect(fixture.nativeElement.querySelector('[data-mj-detail-row="2"]')).not.toBeNull();

    const cancelCollapse = comp.BeforeRowCollapse.subscribe((args: BeforeDataGridRowCollapseEventArgs) => {
      expect(args).toBeInstanceOf(MJCancellableEventArgs);
      args.Cancel = true;
    });
    expect(comp.CollapseRow('2')).toBe(false);
    expect(comp.IsRowExpanded('2')).toBe(true);
    cancelCollapse.unsubscribe();

    expect(comp.CollapseRow('2')).toBe(true);
    expect(comp.IsRowExpanded('2')).toBe(false);
    expect(afterCollapse).toHaveBeenCalledTimes(1);

    const cancelExpand = comp.BeforeRowExpand.subscribe((args: BeforeDataGridRowExpandEventArgs) => {
      args.Cancel = true;
      args.CancelReason = 'Blocked by policy';
    });
    expect(comp.ExpandRow('1')).toBe(false);
    expect(comp.IsRowExpanded('1')).toBe(false);
    cancelExpand.unsubscribe();
  });

  it('bridges Angular DetailRowTemplate and CellTemplate slots via EmbeddedViewRef', () => {
    const fixture = TestBed.createComponent(SlotHostComponent);
    fixture.detectChanges();
    const grid = fixture.componentInstance.Grid;

    expect(grid.ExpandRow('2')).toBe(true);
    const detailEl = fixture.nativeElement.querySelector('[data-testid="custom-detail-tpl"]') as HTMLElement;
    expect(detailEl).not.toBeNull();
    expect(detailEl.querySelector('[data-testid="detail-name"]')?.textContent).toBe('Beta');
    expect(detailEl.querySelector('[data-testid="detail-key"]')?.textContent).toBe('2');

    const closeBtn = detailEl.querySelector('[data-testid="detail-collapse-btn"]') as HTMLButtonElement;
    closeBtn.click();
    expect(grid.IsRowExpanded('2')).toBe(false);
    expect(fixture.nativeElement.querySelector('[data-testid="custom-detail-tpl"]')).toBeNull();

    fixture.componentInstance.UseCellTpl = true;
    fixture.detectChanges();
    const customCells = fixture.nativeElement.querySelectorAll('.custom-cell');
    expect(customCells.length).toBeGreaterThan(0);

    fixture.destroy();
  });

  it('propagates BeforeCellEdit cancellation and ModifiedValue back to MJGridController', () => {
    const { comp } = createGrid();
    const afterEdit = vi.fn();
    comp.AfterCellEdit.subscribe(afterEdit);

    const veto = comp.BeforeCellEdit.subscribe((args: BeforeDataGridCellEditEventArgs) => {
      expect(args).toBeInstanceOf(MJCancellableEventArgs);
      args.Cancel = true;
    });
    expect(comp.Controller!.EditCell('1', 'Name', 'Blocked')).toBe(false);
    expect(afterEdit).not.toHaveBeenCalled();
    veto.unsubscribe();

    const transform = comp.BeforeCellEdit.subscribe((args: BeforeDataGridCellEditEventArgs) => {
      args.ModifiedValue = 'Normalized Alpha';
    });
    expect(comp.Controller!.EditCell('1', 'Name', '  alpha  ')).toBe(true);
    expect(afterEdit).toHaveBeenCalledTimes(1);
    expect(afterEdit.mock.calls[0]![0].NewValue).toBe('Normalized Alpha');
    transform.unsubscribe();
  });

  it('bridges sort, selection, quick-filter, TSV/CSV export, and GetState/ApplyState', () => {
    const { comp } = createGrid();
    const sortCancel = comp.BeforeSortChange.subscribe((args: BeforeDataGridSortChangeEventArgs) => {
      args.Cancel = true;
    });
    expect(comp.Controller!.SetSort('Amount', 'desc')).toBe(false);
    sortCancel.unsubscribe();

    const afterSort = vi.fn();
    comp.AfterSortChange.subscribe(afterSort);
    expect(comp.Controller!.SetSort('Amount', 'desc')).toBe(true);
    expect(afterSort).toHaveBeenCalledTimes(1);

    const selCancel = comp.BeforeRowSelect.subscribe((args: BeforeDataGridRowSelectEventArgs) => {
      args.Cancel = true;
    });
    comp.SelectRows(['1']);
    expect(comp.SelectedRowKeys).toEqual(['1']);
    selCancel.unsubscribe();

    comp.SearchText = 'Beta';
    expect(comp.Controller!.QuickFilterText).toBe('Beta');

    const tsv = comp.ExportTsv(true);
    expect(tsv).toContain('Name');
    const csv = comp.Export('csv');
    expect(csv).toContain('Alpha');

    comp.ExpandRow('2');
    const state = comp.GetState();
    expect(state.ExpandedRowKeys).toContain('2');
    comp.CollapseAll();
    expect(comp.ExpandedRowKeys).toEqual([]);
    comp.ApplyState(state);
    expect(comp.ExpandedRowKeys).toContain('2');
  });

  it('shows lightweight loading overlay when Loading is true', () => {
    const { fixture, comp } = createGrid((c) => {
      c.Loading = true;
    });
    expect(fixture.nativeElement.querySelector('.mj-ng-l1-loading')).not.toBeNull();
    comp.Loading = false;
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.mj-ng-l1-loading')).toBeNull();
  });

  it('defaults AG Grid column filters to false and enables them only when ShowColumnFilters is true', () => {
    const { fixture, comp } = createGrid();
    expect(comp.ShowColumnFilters).toBe(false);
    const defaultCols = comp.Controller!.BuildAgGridCompatibleOptions().columnDefs;
    expect(defaultCols.length).toBeGreaterThan(0);
    expect(defaultCols.every((c) => c.filter === false)).toBe(true);

    comp.ShowColumnFilters = true;
    fixture.detectChanges();
    const enabledCols = comp.Controller!.BuildAgGridCompatibleOptions().columnDefs;
    expect(enabledCols.every((c) => c.filter === true)).toBe(true);
  });

  it('stamps passive L1A Layer X-Ray host attributes without polluting inputs', () => {
    const { fixture } = createGrid();
    const hostEl = fixture.nativeElement as HTMLElement;
    expect(hostEl.getAttribute('data-mj-ui-layer')).toBe('L1A');
    expect(hostEl.getAttribute('data-mj-ui-name')).toBe('mj-data-grid');
  });

  it('plumbs DetailRowHeightPx input and DetailRowHeightChanged output via MJGridController', () => {
    const emitted: Array<number | null> = [];
    const { fixture, comp } = createGrid((c) => {
      c.RowExpandable = true;
      c.DetailRowHeightPx = 420;
    });
    comp.DetailRowHeightChanged.subscribe((h) => emitted.push(h));
    comp.ExpandRow('1');
    fixture.detectChanges();

    expect(comp.Controller?.DetailRowHeightPx).toBe(420);
    const handle = fixture.nativeElement.querySelector('[data-mj-detail-resize-handle="true"]') as HTMLElement | null;
    expect(handle).not.toBeNull();

    handle!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
    expect(emitted).toEqual([444]);
    expect(comp.DetailRowHeightPx).toBe(444);

    handle!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
    expect(emitted).toEqual([444, null]);
    expect(comp.DetailRowHeightPx).toBeNull();
  });
});
