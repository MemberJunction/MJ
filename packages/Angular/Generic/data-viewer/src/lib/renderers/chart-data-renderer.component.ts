import { ChangeDetectionStrategy, Component } from '@angular/core';
import type { ChartViewConfigSpec, DisplayRecord } from '@memberjunction/display-core';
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

/**
 * L2A Chart renderer (`ChartViewType`) supporting all 9 chart variants via pure L1A
 * `@memberjunction/ng-charts` (`bar`, `horizontal bar`, `stacked bar`, `line`, `area`,
 * `pie`, `donut`, `combo`, `scatter` with optional OLS trendline).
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
      [AriaLabelledBy]="AriaLabelledBy"
      [Summary]="Summary"
      [HideTableToggle]="HideTableToggle"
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
      [AriaLabelledBy]="AriaLabelledBy"
      [Summary]="Summary"
      [HideTableToggle]="HideTableToggle"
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
      [AriaLabelledBy]="AriaLabelledBy"
      [Summary]="Summary"
      [HideTableToggle]="HideTableToggle"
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
      [AriaLabelledBy]="AriaLabelledBy"
      [Summary]="Summary"
      [HideTableToggle]="HideTableToggle"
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
      [AriaLabelledBy]="AriaLabelledBy"
      [Summary]="Summary"
      [HideTableToggle]="HideTableToggle"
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
      [AriaLabelledBy]="AriaLabelledBy"
      [Summary]="Summary"
      [HideTableToggle]="HideTableToggle"
            [Categories]="Model.Categories"
            [BarSeries]="Model.BarSeries"
            [LineSeries]="Model.LineSeries"
            [Stacked]="Config.stacked ?? false"
            [ShowDataLabels]="Config.showDataLabels ?? false"
            [ValueFormatter]="Model.Formatter"
            (SegmentClick)="OnComboPointClick($event)">
          </mj-combo-chart>
        }
        @case ('scatter') {
          <mj-scatter-chart
            [AriaLabel]="AriaLabel"
      [AriaLabelledBy]="AriaLabelledBy"
      [Summary]="Summary"
      [HideTableToggle]="HideTableToggle"
            [Points]="Model.ScatterPoints"
            [Trendline]="Model.Trendline"
            [ShowTrendline]="Config.showTrendline ?? false"
            [ShowDataLabels]="Config.showDataLabels ?? false"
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
    :host { display: block; width: 100%; height: 100%; min-height: 280px; }
    .mj-dv-restricted { padding: 24px; color: var(--mj-status-warning-text); background: var(--mj-status-warning-bg); border: 1px solid var(--mj-status-warning-border); border-radius: var(--mj-radius-md, 8px); }
  `],
})
export class ChartDataRendererComponent extends BaseDataRendererComponent<ChartViewConfigSpec> {
  public readonly ViewTypeName = 'Chart' as const;

  public Model: ChartRenderModel = BuildChartRenderModel([], {}, null, new Set());

  protected override OnRendererInputsChanged(): void {
    this.Model = BuildChartRenderModel(this.SafeRows, this.Config, this.EffectiveSchema, this.DeniedFieldNames);
  }

  public OnCategoryPointClick(event: ChartPointEvent): void {
    const field = this.Config.categoryField;
    if (!field) return;
    this.DrilldownRequested.emit({
      Label: `${event.Category}`,
      Filters: [{ Field: field, Value: event.Category }],
    });
  }

  public OnComboPointClick(event: ComboChartPointEvent): void {
    const field = this.Config.categoryField;
    if (!field) return;
    this.DrilldownRequested.emit({
      Label: `${event.Category}`,
      Filters: [{ Field: field, Value: event.Category }],
    });
  }

  public OnSliceClick(event: ChartSliceEvent): void {
    const field = this.Config.categoryField;
    if (!field) return;
    this.DrilldownRequested.emit({
      Label: event.Label,
      Filters: [{ Field: field, Value: event.Label }],
    });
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
}
