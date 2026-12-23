import { ChangeDetectionStrategy, Component, ViewChild } from '@angular/core';
import type { PivotCellVisualization, PivotValueConfig, PivotViewConfigSpec } from '@memberjunction/display-core';
import { MJPivotComponent, type AfterPivotCellDrillDownEventArgs } from '@memberjunction/ng-pivot';
import { BaseDataRendererComponent } from './base-data-renderer.directive';

/** L2A Pivot renderer (`PivotViewType`) powered by pure L1A `<mj-pivot>`. */
@Component({
  standalone: true,
  selector: 'mj-pivot-data-renderer',
  imports: [MJPivotComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mj-pivot
      [Records]="SafeRows"
      [Schema]="EffectiveSchema"
      [RowFields]="Config.rowFields ?? []"
      [ColumnFields]="Config.columnFields ?? []"
      [Values]="MappedValues"
      [BlankLabel]="Config.blankLabel ?? '(Blank)'"
      [ShowSubtotals]="Config.showSubtotals ?? true"
      [ShowGrandTotals]="Config.showGrandTotals ?? true"
      [CellVisualization]="ResolvedCellVisualization"
      [CollapsedRowKeys]="Config.collapsedRowKeys ?? []"
      [DateBuckets]="Config.dateBuckets ?? {}"
      [SortDirection]="Config.sortDirection ?? 'asc'"
      [DeniedFields]="DeniedFieldList"
      [Loading]="Loading"
      [AriaLabel]="AriaLabel"
      (AfterCellDrillDown)="OnCellDrillDown($event)">
    </mj-pivot>
  `,
  styles: [`:host { display: block; width: 100%; height: 100%; min-height: 260px; }`],
})
export class PivotDataRendererComponent extends BaseDataRendererComponent<PivotViewConfigSpec> {
  public readonly ViewTypeName = 'Pivot' as const;

  @ViewChild(MJPivotComponent) public PivotWidget?: MJPivotComponent;

  public MappedValues: PivotValueConfig[] = [];
  public DeniedFieldList: string[] = [];

  public get ResolvedCellVisualization(): PivotCellVisualization {
    if (this.Config.cellVisualization) {
      return this.Config.cellVisualization;
    }
    if (this.Config.heatmapMode === 'data_bars') {
      return 'databars';
    }
    if (this.Config.heatmapMode === 'heatmap') {
      return 'heatmap';
    }
    return 'none';
  }

  protected override OnRendererInputsChanged(): void {
    this.DeniedFieldList = Array.from(this.DeniedFieldNames);
    this.MappedValues = (this.Config.values ?? []).map((v) => ({
      Field: v.field,
      Op: v.op,
      Label: v.label,
      ShowAs: v.showAs,
      Format: v.format,
      CurrencyCode: v.currencyCode,
      Decimals: v.decimals,
    }));
  }

  public OnCellDrillDown(args: AfterPivotCellDrillDownEventArgs): void {
    const filters: Array<{ Field: string; Value: string | null }> = [];
    if (args.Row?.RowLabels) {
      args.Row.RowLabels.forEach((val, idx) => {
        const field = (this.Config.rowFields ?? [])[idx];
        if (field) {
          filters.push({ Field: field, Value: val });
        }
      });
    }
    const label = args.Row?.RowLabels?.join(' / ') || args.ColumnKey || 'Pivot cell';
    this.DrilldownRequested.emit({
      Label: label,
      Filters: filters,
    });
  }

  public override Refresh(): void {
    super.Refresh();
    this.PivotWidget?.Refresh();
  }
}
