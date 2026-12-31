import { describe, it, expect, vi } from 'vitest';
import { Component, ViewChild } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MJCancellableEventArgs, type DisplayRecord, type IDatasetSchema } from '@memberjunction/display-core';
import { MJPivotController } from '@memberjunction/display-core/dom';
import { MJPivotComponent } from './pivot.component';
import {
  BeforePivotCellDrillDownEventArgs,
  BeforePivotSortChangeEventArgs,
  BeforePivotToggleGroupEventArgs,
  BeforePivotVisualizationChangeEventArgs,
} from './pivot.events';

const RECORDS: DisplayRecord[] = [
  { Region: 'West', Rep: 'Alice', Quarter: 'Q1', Amount: 100 },
  { Region: 'West', Rep: 'Bob', Quarter: 'Q1', Amount: 150 },
  { Region: 'East', Rep: 'Cara', Quarter: 'Q2', Amount: 200 },
];

const SCHEMA: IDatasetSchema = {
  Name: 'Sales',
  Fields: [
    { Name: 'Region', DisplayName: 'Region', DataType: 'string' },
    { Name: 'Rep', DisplayName: 'Rep', DataType: 'string' },
    { Name: 'Quarter', DisplayName: 'Quarter', DataType: 'string' },
    { Name: 'Amount', DisplayName: 'Amount', DataType: 'number' },
  ],
};

@Component({
  standalone: true,
  imports: [MJPivotComponent],
  template: `
    <ng-template #toolbarTpl>
      <div data-testid="custom-pivot-toolbar">Custom Pivot Toolbar</div>
    </ng-template>
    <mj-pivot
      [Schema]="Schema"
      [Records]="Records"
      [RowFields]="['Region']"
      [ColumnFields]="['Quarter']"
      [Values]="[{ Field: 'Amount', Op: 'sum', Label: 'Revenue' }]"
      [ToolbarTemplate]="toolbarTpl" />
  `,
})
class PivotSlotHostComponent {
  public Schema = SCHEMA;
  public Records = RECORDS;
  @ViewChild(MJPivotComponent, { static: true }) Pivot!: MJPivotComponent;
}

function createPivot(configure?: (c: MJPivotComponent) => void) {
  const fixture = TestBed.createComponent(MJPivotComponent);
  const comp = fixture.componentInstance;
  comp.Schema = SCHEMA;
  comp.RowFields = ['Region', 'Rep'];
  comp.ColumnFields = ['Quarter'];
  comp.Values = [{ Field: 'Amount', Op: 'sum', Label: 'Revenue', Format: 'currency' }];
  comp.Records = RECORDS;
  configure?.(comp);
  fixture.detectChanges();
  return { fixture, comp };
}

describe('MJPivotComponent (L1A Thin Containment over MJPivotController)', () => {
  it('mounts MJPivotController, renders hierarchical subtotals and grand total, and destroys cleanly', () => {
    const { fixture, comp } = createPivot();
    expect(comp.Controller).toBeInstanceOf(MJPivotController);
    expect(comp.Projection.Rows.length).toBeGreaterThanOrEqual(4);

    const grandTotal = fixture.nativeElement.querySelector('[data-mj-pivot-grand-total="true"]') as HTMLElement;
    expect(grandTotal).not.toBeNull();
    expect(grandTotal.textContent).toContain('$450');

    const ctrl = comp.Controller!;
    fixture.destroy();
    expect(ctrl.IsDestroyed).toBe(true);
  });

  it('toggles subtotal groups and honors BeforeToggleGroup cancellation', () => {
    const { comp } = createPivot();
    const parentRow = comp.Projection.Rows.find((r) => r.HasChildren)!;
    const beforeSub = comp.BeforeToggleGroup.subscribe((args: BeforePivotToggleGroupEventArgs) => {
      expect(args).toBeInstanceOf(MJCancellableEventArgs);
      args.Cancel = true;
    });
    expect(comp.ToggleGroup(parentRow.Key)).toBe(false);
    expect(comp.CollapsedRowKeys).toEqual([]);
    beforeSub.unsubscribe();

    expect(comp.ToggleGroup(parentRow.Key)).toBe(true);
    expect(comp.CollapsedRowKeys).toContain(parentRow.Key);
    comp.ExpandAll();
    expect(comp.CollapsedRowKeys).toEqual([]);
  });

  it('bridges cell drill-down, sort direction, and visualization switch with synchronous Before* cancellation', () => {
    const { fixture, comp } = createPivot();
    const sortCancel = comp.BeforeSortChange.subscribe((args: BeforePivotSortChangeEventArgs) => {
      args.Cancel = true;
    });
    expect(comp.ToggleSort()).toBe(false);
    expect(comp.SortDirection).toBe('asc');
    sortCancel.unsubscribe();

    expect(comp.ToggleSort()).toBe(true);
    expect(comp.SortDirection).toBe('desc');

    const vizCancel = comp.BeforeVisualizationChange.subscribe((args: BeforePivotVisualizationChangeEventArgs) => {
      args.Cancel = true;
    });
    expect(comp.SetCellVisualization('databars')).toBe(false);
    expect(comp.CellVisualization).toBe('heatmap');
    vizCancel.unsubscribe();

    expect(comp.SetCellVisualization('databars')).toBe(true);
    expect(comp.CellVisualization).toBe('databars');

    const afterDrill = vi.fn();
    comp.AfterCellDrillDown.subscribe(afterDrill);
    const cell = fixture.nativeElement.querySelector('td[data-pivot-cell-id]') as HTMLElement;
    expect(cell).not.toBeNull();
    cell.click();
    expect(afterDrill).toHaveBeenCalledTimes(1);

    const drillCancel = comp.BeforeCellDrillDown.subscribe((args: BeforePivotCellDrillDownEventArgs) => {
      args.Cancel = true;
    });
    cell.click();
    expect(afterDrill).toHaveBeenCalledTimes(1);
    drillCancel.unsubscribe();
  });

  it('omits FLS-denied fields and neutralizes formula injection on CSV export', () => {
    const { comp } = createPivot((c) => {
      c.Records = [{ Region: '=SUM(A1)', Rep: 'Secret', Quarter: 'Q1', Amount: 50 }];
      c.DeniedFields = ['Rep'];
    });
    expect(comp.Projection.OmittedFlsFields).toContain('Rep');

    let emittedCsv: string | null = null;
    comp.CsvExportRequested.subscribe((csv) => {
      emittedCsv = csv;
    });
    const csv = comp.ExportCsv();
    expect(emittedCsv).toBe(csv);
    expect(csv).toContain("'=SUM(A1)");
  });

  it('mounts ToolbarTemplate slot via EmbeddedViewRef', () => {
    const fixture = TestBed.createComponent(PivotSlotHostComponent);
    fixture.detectChanges();
    const toolbar = fixture.nativeElement.querySelector('[data-testid="custom-pivot-toolbar"]');
    expect(toolbar).not.toBeNull();
    expect(toolbar.textContent).toContain('Custom Pivot Toolbar');
    fixture.destroy();
  });

  it('passes conditional formatting config (colorScale, colorByColumn, columnRules, valueRanges, iconSet) straight through to L1 MJPivotController', () => {
    const { fixture, comp } = createPivot((c) => {
      c.RowFields = ['Region'];
      c.ColumnFields = ['Quarter'];
      c.CellVisualization = 'databars';
      c.ColorByColumn = true;
      c.IconSet = 'stars';
      c.ColumnRules = [{ columnKey: 'Q1', tone: 'warning' }];
      c.ValueRanges = [{ min: 200, tone: 'success', icon: 'fa-solid fa-trophy', label: 'Top Quarter' }];
    });
    expect(comp.ColorByColumn).toBe(true);
    expect(comp.IconSet).toBe('stars');

    const q1Header = fixture.nativeElement.querySelector('th[data-mj-pivot-col-tone="warning"]');
    expect(q1Header).not.toBeNull();

    const trophyIcon = fixture.nativeElement.querySelector('i.fa-trophy[data-mj-pivot-icon="true"]');
    expect(trophyIcon).not.toBeNull();

    const bar = fixture.nativeElement.querySelector('.mj-pivot-databar-bg[data-mj-pivot-tone]');
    expect(bar).not.toBeNull();

    fixture.destroy();
  });

  it('forwards embedded options and preserves the empty-row toolbar choice across input updates', () => {
    const { fixture, comp } = createPivot((c) => {
      c.RowFields = ['Region'];
      c.Records = [...RECORDS, { Region: 'North', Quarter: 'Q1', Amount: null }];
      c.HideToolbarTitle = true;
      c.HideEmptyRows = true;
    });
    const host: HTMLElement = fixture.nativeElement;
    expect(host.querySelector('.mj-pivot-title')).toBeNull();
    expect(host.querySelector('tbody')?.textContent).not.toContain('North');
    const toggle = host.querySelector<HTMLButtonElement>('[data-mj-pivot-empty-toggle]');
    expect(toggle?.textContent).toBe('Show empty');
    toggle?.click();
    expect(comp.GetState().HideEmptyRows).toBe(false);
    comp.HideToolbarTitle = false;
    expect(host.querySelector('.mj-pivot-title')).not.toBeNull();
    expect(host.querySelector('tbody')?.textContent).toContain('North');
    comp.HideEmptyRows = true;
    expect(host.querySelector('tbody')?.textContent).not.toContain('North');
  });
});
