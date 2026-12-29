import { ChangeDetectionStrategy, Component, ViewChild } from '@angular/core';
import {
  BuildSmartDisplayConfigForModality,
  type PivotCellVisualization,
  type PivotValueConfig,
  type PivotViewConfigSpec,
} from '@memberjunction/display-core';
import { MJPivotComponent, type AfterPivotCellDrillDownEventArgs } from '@memberjunction/ng-pivot';
import { BaseDataRendererComponent } from './base-data-renderer.directive';

/** L2A Pivot renderer (`PivotViewType`) powered by pure L1A `<mj-pivot>` with unified L0 smart defaults. */
@Component({
  standalone: true,
  selector: 'mj-pivot-data-renderer',
  imports: [MJPivotComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mj-pivot
      [Records]="SafeRows"
      [Schema]="EffectiveSchema"
      [RowFields]="ResolvedRowFields"
      [ColumnFields]="ResolvedColumnFields"
      [Values]="MappedValues"
      [BlankLabel]="EffectiveConfig.blankLabel ?? '(Blank)'"
      [HideEmptyRows]="EffectiveConfig.hideEmptyRows ?? false"
      [HideToolbarTitle]="EffectiveConfig.hideToolbarTitle ?? false"
      [ShowSubtotals]="EffectiveConfig.showSubtotals ?? true"
      [ShowGrandTotals]="EffectiveConfig.showGrandTotals ?? true"
      [CellVisualization]="ResolvedCellVisualization"
      [ColorScale]="EffectiveConfig.colorScale"
      [ColorByColumn]="EffectiveConfig.colorByColumn ?? false"
      [IconSet]="EffectiveConfig.iconSet ?? 'none'"
      [IconPosition]="EffectiveConfig.iconPosition ?? 'start'"
      [ValueRanges]="EffectiveConfig.valueRanges ?? []"
      [ColumnRules]="EffectiveConfig.columnRules ?? []"
      [CollapsedRowKeys]="EffectiveConfig.collapsedRowKeys ?? []"
      [DateBuckets]="EffectiveConfig.dateBuckets ?? {}"
      [SortDirection]="EffectiveConfig.sortDirection ?? 'asc'"
      [DeniedFields]="DeniedFieldList"
      [Loading]="Loading"
      [AriaLabel]="AriaLabel"
      [AriaLabelledBy]="AriaLabelledBy"
      [Summary]="Summary"
      [HideTableToggle]="HideTableToggle"
      (AfterCellDrillDown)="OnCellDrillDown($event)">
    </mj-pivot>
  `,
  styles: [`:host { display: block; width: 100%; height: 100%; min-height: 260px; }`],
})
export class PivotDataRendererComponent extends BaseDataRendererComponent<PivotViewConfigSpec> {
  public readonly ViewTypeName = 'Pivot' as const;

  @ViewChild(MJPivotComponent) public PivotWidget?: MJPivotComponent;

  public EffectiveConfig: PivotViewConfigSpec = {};
  public ResolvedRowFields: string[] = [];
  public ResolvedColumnFields: string[] = [];
  public MappedValues: PivotValueConfig[] = [];
  public DeniedFieldList: string[] = [];

  public get ResolvedCellVisualization(): PivotCellVisualization {
    if (this.EffectiveConfig.cellVisualization) {
      return this.EffectiveConfig.cellVisualization;
    }
    if (this.EffectiveConfig.heatmapMode === 'data_bars') {
      return 'databars';
    }
    if (this.EffectiveConfig.heatmapMode === 'heatmap') {
      return 'heatmap';
    }
    return 'none';
  }

  protected override OnRendererInputsChanged(): void {
    this.DeniedFieldList = Array.from(this.DeniedFieldNames);
    this.EffectiveConfig = BuildSmartDisplayConfigForModality(
      'Pivot',
      this.EffectiveSchema,
      this.SafeRows,
      this.Config as Record<string, unknown>,
      this.DeniedFieldNames,
    ) as PivotViewConfigSpec;
    this.ResolvedRowFields = [...(this.EffectiveConfig.rowFields ?? [])];
    this.ResolvedColumnFields = [...(this.EffectiveConfig.columnFields ?? [])];
    this.MappedValues = (this.EffectiveConfig.values ?? []).map((v) => ({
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
        const field = this.ResolvedRowFields[idx];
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
