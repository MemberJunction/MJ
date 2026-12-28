import { ChangeDetectionStrategy, Component } from '@angular/core';
import {
  EnrichDrilldownPredicate,
  NormalizeDrilldownScalarValue,
  type ChartViewConfigSpec,
  type DisplayRecord,
} from '@memberjunction/display-core';
import {
  MJAreaChartComponent,
  MJBarChartComponent,
  MJComboChartComponent,
  MJDonutChartComponent,
  MJScatterChartComponent,
  type ChartPointEvent,
  type ChartSliceEvent,
  type ComboChartPointEvent,
  type ScatterChartPointEvent,
} from '@memberjunction/ng-charts';
import { BuildChartRenderModel, type ChartRenderModel } from '../helpers/chart-projection.helper';
import { DataViewerRowEventArgs } from '../contracts/data-viewer.events';
import { BaseDataRendererComponent } from './base-data-renderer.directive';

const VIZ_PALETTE_SIZE = 8; // Cycles semantic --mj-viz-1..8 tokens for drilldown tab swatches

interface ChartConfigWithHeight extends ChartViewConfigSpec {
  height?: number | 'auto'; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
}

/**
 * L2A Chart renderer (`ChartViewType`) supporting all 9 chart variants via pure L1A
 * `@memberjunction/ng-charts` with responsive full-container height and SQL-safe date-bucket drilldown.
 */
@Component({
  standalone: true,
  selector: 'mj-chart-data-renderer',
  imports: [
    MJBarChartComponent,
    MJAreaChartComponent,
    MJDonutChartComponent,
    MJComboChartComponent,
    MJScatterChartComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (Model.RestrictedByFls) {
      <div class="mj-dv-restricted" role="alert">
        Chart fields are restricted by field-level security.
      </div>
    } @else {
      @switch (Model.Variant) {
        @case ('bar') {
          <mj-bar-chart
            [AriaLabel]="AriaLabel"
            [Height]="ResolvedChartHeight"
            [AriaLabelledBy]="AriaLabelledBy"
            [Summary]="Summary"
            [HideTableToggle]="HideTableToggle"
            [HideSummaryVisually]="Config.hideSummaryVisually"
            [LegendPosition]="Config.legendPosition"
            [Schema]="EffectiveSchema"
            [Categories]="Model.Categories"
            [Series]="Model.BarSeries"
            [Orientation]="Config.orientation ?? 'vertical'"
            [Stacked]="Config.stacked ?? false"
            [ShowDataLabels]="Config.showDataLabels ?? false"
            [ValueFormatter]="Model.Formatter"
            (SegmentClick)="OnCategoryPointClick($event)">
          </mj-bar-chart>
        }
        @case ('line') {
          <mj-area-chart
            [AriaLabel]="AriaLabel"
            [Height]="ResolvedChartHeight"
            [AriaLabelledBy]="AriaLabelledBy"
            [Summary]="Summary"
            [HideTableToggle]="HideTableToggle"
            [HideSummaryVisually]="Config.hideSummaryVisually"
            [LegendPosition]="Config.legendPosition"
            [Schema]="EffectiveSchema"
            [Categories]="Model.Categories"
            [Series]="Model.BarSeries"
            StackMode="none"
            Curve="linear"
            [FillOpacity]="0"
            [ShowDataLabels]="Config.showDataLabels ?? false"
            [ValueFormatter]="Model.Formatter"
            (PointClick)="OnCategoryPointClick($event)">
          </mj-area-chart>
        }
        @case ('area') {
          <mj-area-chart
            [AriaLabel]="AriaLabel"
            [Height]="ResolvedChartHeight"
            [AriaLabelledBy]="AriaLabelledBy"
            [Summary]="Summary"
            [HideTableToggle]="HideTableToggle"
            [HideSummaryVisually]="Config.hideSummaryVisually"
            [LegendPosition]="Config.legendPosition"
            [Schema]="EffectiveSchema"
            [Categories]="Model.Categories"
            [Series]="Model.BarSeries"
            [StackMode]="Config.stacked ? 'stacked' : 'none'"
            Curve="smooth"
            [ShowDataLabels]="Config.showDataLabels ?? false"
            [ValueFormatter]="Model.Formatter"
            (PointClick)="OnCategoryPointClick($event)">
          </mj-area-chart>
        }
        @case ('pie') {
          <mj-donut-chart
            [AriaLabel]="AriaLabel"
            [Height]="ResolvedChartHeight"
            [AriaLabelledBy]="AriaLabelledBy"
            [Summary]="Summary"
            [HideTableToggle]="HideTableToggle"
            [HideSummaryVisually]="Config.hideSummaryVisually"
            [LegendPosition]="Config.legendPosition"
            [Schema]="EffectiveSchema"
            [Slices]="Model.DonutSlices"
            [InnerRadiusRatio]="0"
            [ShowPercentLabels]="Config.showDataLabels ?? true"
            [ValueFormatter]="Model.Formatter"
            (SliceClick)="OnSliceClick($event)">
          </mj-donut-chart>
        }
        @case ('donut') {
          <mj-donut-chart
            [AriaLabel]="AriaLabel"
            [Height]="ResolvedChartHeight"
            [AriaLabelledBy]="AriaLabelledBy"
            [Summary]="Summary"
            [HideTableToggle]="HideTableToggle"
            [HideSummaryVisually]="Config.hideSummaryVisually"
            [LegendPosition]="Config.legendPosition"
            [Schema]="EffectiveSchema"
            [Slices]="Model.DonutSlices"
            [InnerRadiusRatio]="Model.InnerRadiusRatio"
            [CenterLabel]="Model.CenterLabel"
            [CenterValue]="Model.CenterValue"
            [ShowPercentLabels]="Config.showDataLabels ?? true"
            [ValueFormatter]="Model.Formatter"
            (SliceClick)="OnSliceClick($event)">
          </mj-donut-chart>
        }
        @case ('combo') {
          <mj-combo-chart
            [AriaLabel]="AriaLabel"
            [Height]="ResolvedChartHeight"
            [AriaLabelledBy]="AriaLabelledBy"
            [Summary]="Summary"
            [HideTableToggle]="HideTableToggle"
            [HideSummaryVisually]="Config.hideSummaryVisually"
            [LegendPosition]="Config.legendPosition"
            [Schema]="EffectiveSchema"
            [Categories]="Model.Categories"
            [BarSeries]="Model.BarSeries"
            [LineSeries]="Model.LineSeries"
            [ShowPeakCallouts]="Config.showPeakCallouts"
            [ShowReferenceLine]="Config.showReferenceLine"
            [ReferenceLine]="Config.referenceLine"
            [SecondaryValueFormatter]="Model.SecondaryFormatter"
            [Stacked]="Config.stacked ?? false"
            [ShowDataLabels]="Config.showDataLabels ?? false"
            [ValueFormatter]="Model.Formatter"
            (SegmentClick)="OnComboPointClick($event)">
          </mj-combo-chart>
        }
        @case ('scatter') {
          <mj-scatter-chart
            [AriaLabel]="AriaLabel"
            [Height]="ResolvedChartHeight"
            [AriaLabelledBy]="AriaLabelledBy"
            [Summary]="Summary"
            [HideTableToggle]="HideTableToggle"
            [HideSummaryVisually]="Config.hideSummaryVisually"
            [LegendPosition]="Config.legendPosition"
            [Schema]="EffectiveSchema"
            [Points]="Model.ScatterPoints"
            [Trendline]="Model.Trendline"
            [ShowTrendline]="Config.showTrendline ?? false"
            [ShowDataLabels]="Config.showDataLabels ?? false"
            [ValueFormatter]="Model.Formatter"
            [XValueFormatter]="Model.Formatter"
            [YValueFormatter]="Model.Formatter"
            (PointClick)="OnScatterPointClick($event)"
            (PointDoubleClick)="OnScatterPointOpen($event)">
          </mj-scatter-chart>
        }
      }
    }
  `,
  styles: [`
    :host { display: flex; flex-direction: column; width: 100%; height: 100%; min-height: 0; }
    .mj-dv-restricted { padding: 24px; color: var(--mj-status-warning-text); background: var(--mj-status-warning-bg); border: 1px solid var(--mj-status-warning-border); border-radius: var(--mj-radius-md, 8px); }
  `],
})
export class ChartDataRendererComponent extends BaseDataRendererComponent<ChartConfigWithHeight> {
  public readonly ViewTypeName = 'Chart' as const;

  public Model: ChartRenderModel = BuildChartRenderModel([], {}, null, new Set());

  public get ResolvedChartHeight(): number | 'fill' {
    const h = this.Config?.height;
    return typeof h === 'number' && Number.isFinite(h) ? h : 'fill';
  }

  protected override OnRendererInputsChanged(): void {
    this.Model = BuildChartRenderModel(this.SafeRows, this.Config, this.EffectiveSchema, this.DeniedFieldNames);
  }

  public OnCategoryPointClick(event: ChartPointEvent): void {
    this.emitCategoryDrilldown(event.Category, event.CategoryIndex);
  }

  public OnComboPointClick(event: ComboChartPointEvent): void {
    this.emitCategoryDrilldown(event.Category, event.CategoryIndex);
  }

  public OnSliceClick(event: ChartSliceEvent): void {
    this.emitCategoryDrilldown(event.Label, event.SliceIndex);
  }

  public OnScatterPointClick(event: ScatterChartPointEvent): void {
    const rec = (event.Point.Data ?? {}) as DisplayRecord;
    const key = this.GetRowKey(rec, event.PointIndex);
    const fwd = new DataViewerRowEventArgs(this, rec, key, event.PointIndex);
    this.BeforeRowSelect.emit(fwd);
    if (!fwd.Cancel) {
      this.AfterRowSelect.emit(new DataViewerRowEventArgs(this, rec, key, event.PointIndex, false, [key]));
    }
  }

  public OnScatterPointOpen(event: ScatterChartPointEvent): void {
    const rec = (event.Point.Data ?? {}) as DisplayRecord;
    const key = this.GetRowKey(rec, event.PointIndex);
    const fwd = new DataViewerRowEventArgs(this, rec, key, event.PointIndex);
    this.BeforeRowOpen.emit(fwd);
    if (!fwd.Cancel) {
      this.AfterRowOpen.emit(new DataViewerRowEventArgs(this, rec, key, event.PointIndex));
    }
  }

  private emitCategoryDrilldown(rawCategory: unknown, index: number): void {
    const field = this.Model.CategoryField;
    // Only a real category can be represented by a single equality predicate.
    if (!field || this.Model.CategoryIsOverflow[index] !== false) return;
    const scalar = NormalizeDrilldownScalarValue(rawCategory);
    const isBlank = scalar === null || scalar === '(Blank)';
    const enriched = EnrichDrilldownPredicate(
      { Field: field, Value: isBlank ? null : scalar, IsBlank: isBlank },
      this.EffectiveSchema,
    );
    const accentColor = `var(--mj-viz-${(Math.abs(index) % VIZ_PALETTE_SIZE) + 1})`;
    const dateRanges =
      enriched.StartDate && enriched.EndExclusiveDate
        ? [{ Field: field, StartDate: enriched.StartDate, EndExclusiveDate: enriched.EndExclusiveDate }]
        : undefined;
    this.DrilldownRequested.emit({
      Label: isBlank ? '(Blank)' : (scalar ?? '(Blank)'),
      AccentColor: accentColor,
      Filters: [enriched],
      ...(dateRanges ? { DateRanges: dateRanges } : {}),
    });
  }
}
