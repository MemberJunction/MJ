import { describe, it, expect, vi } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { MJCancellableEventArgs, type DisplayRecord } from '@memberjunction/display-core';
import { MJPivotComponent } from './pivot.component';
import {
  BeforePivotCellDrillDownEventArgs,
  BeforePivotSortChangeEventArgs,
  BeforePivotToggleGroupEventArgs,
  BeforePivotVisualizationChangeEventArgs,
} from './pivot.events';

const RECORDS: DisplayRecord[] = [
  { Region: 'East', Rep: 'Alice', Quarter: 'Q1', Revenue: 100 },
  { Region: 'East', Rep: 'Bob', Quarter: 'Q1', Revenue: 150 },
  { Region: 'West', Rep: 'Carol', Quarter: 'Q2', Revenue: 200 },
];

function createPivot() {
  const fixture = TestBed.createComponent(MJPivotComponent);
  const comp = fixture.componentInstance;
  comp.Records = RECORDS;
  comp.RowFields = ['Region', 'Rep'];
  comp.ColumnFields = ['Quarter'];
  comp.Values = [{ Field: 'Revenue', Op: 'sum', Format: 'currency' }];
  comp.ShowSubtotals = true;
  comp.ShowGrandTotals = true;
  fixture.detectChanges();
  return { fixture, comp };
}

describe('MJPivotComponent (L1A)', () => {
  it('renders hierarchical pivot table with subtotals and grand total', () => {
    const { fixture, comp } = createPivot();
    expect(comp.Projection.Rows.length).toBeGreaterThanOrEqual(4);
    const grandTotal = fixture.nativeElement.querySelector('[data-testid="pivot-grand-total"]') as HTMLElement;
    expect(grandTotal.textContent).toContain('$450');
  });

  it('toggles subtotal groups and honors BeforeToggleGroup cancellation', () => {
    const { comp } = createPivot();
    const firstSubtotal = comp.Projection.Rows.find((r) => r.HasChildren)!;
    expect(comp.ToggleGroup(firstSubtotal.Key)).toBe(true);
    expect(comp.CollapsedRowKeys).toContain(firstSubtotal.Key);

    comp.BeforeToggleGroup.subscribe((args: BeforePivotToggleGroupEventArgs) => {
      expect(args).toBeInstanceOf(MJCancellableEventArgs);
      args.Cancel = true;
    });
    expect(comp.ToggleGroup(firstSubtotal.Key)).toBe(false);
    expect(comp.CollapsedRowKeys).toContain(firstSubtotal.Key);
  });

  it('supports keyboard drill-down, sort toggle with aria-sort, and visualization switch cancellation', () => {
    const { fixture, comp } = createPivot();
    const sortBtn = fixture.nativeElement.querySelector('[data-testid="pivot-sort-btn"]') as HTMLButtonElement;
    sortBtn.click();
    fixture.detectChanges();
    expect(comp.SortDirection).toBe('desc');
    expect(sortBtn.parentElement?.getAttribute('aria-sort')).toBe('descending');

    comp.BeforeSortChange.subscribe((args: BeforePivotSortChangeEventArgs) => {
      args.Cancel = true;
    });
    expect(comp.SetSortDirection('asc')).toBe(false);
    expect(comp.SortDirection).toBe('desc');

    const drillSpy = vi.fn();
    comp.AfterCellDrillDown.subscribe(drillSpy);
    const cell = fixture.nativeElement.querySelector('td.mj-pivot-cell') as HTMLElement;
    cell.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(drillSpy).toHaveBeenCalledTimes(1);

    comp.BeforeCellDrillDown.subscribe((args: BeforePivotCellDrillDownEventArgs) => {
      args.Cancel = true;
    });
    cell.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
    expect(drillSpy).toHaveBeenCalledTimes(1);

    expect(comp.SetCellVisualization('databars')).toBe(true);
    comp.BeforeVisualizationChange.subscribe((args: BeforePivotVisualizationChangeEventArgs) => {
      args.Cancel = true;
    });
    expect(comp.SetCellVisualization('none')).toBe(false);
    expect(comp.CellVisualization).toBe('databars');
  });

  it('omits FLS-denied fields and neutralizes formula injection on CSV export', () => {
    const { fixture, comp } = createPivot();
    comp.Records = [
      { Region: '=SUM(A1)', Rep: 'Alice', Quarter: 'Q1', Revenue: -50 },
      { Region: 'South', Rep: 'Bob', Quarter: 'Q1', Revenue: 42 },
    ];
    comp.DeniedFields = ['Rep'];
    fixture.detectChanges();

    const notice = fixture.nativeElement.querySelector('[data-testid="pivot-fls-notice"]') as HTMLElement;
    expect(notice.textContent).toContain('Rep');
    const csv = comp.ExportCsv();
    expect(csv).toContain("'=SUM(A1)");
    // F-13: negative numeric cells remain plain numbers, not prefixed with apostrophe
    expect(csv).toContain(',-50');
    expect(csv).not.toContain("'-50");
  });

  it('F-13: emits escaped CSV string via CsvExportRequested when toolbar Export CSV button is clicked', () => {
    const { fixture, comp } = createPivot();
    comp.Records = [{ Region: '=CMD()', Rep: 'Alice', Quarter: 'Q1', Revenue: -50 }];
    fixture.detectChanges();

    let emittedCsv: string | null = null;
    comp.CsvExportRequested.subscribe((csv) => {
      emittedCsv = csv;
    });

    const btn = fixture.nativeElement.querySelector('[data-testid="pivot-export-btn"]') as HTMLButtonElement;
    btn.click();

    expect(emittedCsv).not.toBeNull();
    expect(emittedCsv).toContain("'=CMD()");
    expect(emittedCsv).toContain(',-50');
    expect(emittedCsv).not.toContain("'-50");
  });
});
