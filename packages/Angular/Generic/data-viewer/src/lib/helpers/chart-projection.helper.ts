import {
  BuildSmartDisplayConfigForModality,
  ChartSeriesEngine,
  type ChartProjection,
  type ChartViewConfigSpec,
  type DisplayRecord,
  type IDatasetSchema,
  type PivotNumberFormat,
} from '@memberjunction/display-core';
import type {
  ChartSeries,
  ChartValueFormatter,
  DonutSlice,
  ScatterChartPoint,
  ScatterChartTrendline,
} from '@memberjunction/ng-charts';

/** Projected chart view-model consumed by `ChartDataRendererComponent` across all 9 chart variants. */
export interface ChartRenderModel {
  Variant: 'bar' | 'line' | 'area' | 'pie' | 'donut' | 'scatter' | 'combo';
  /** Actual grouping field, including a smart default absent from the saved config. */
  CategoryField: string | null;
  Categories: string[];
  /** A synthetic bucket can share its display label with a real field value. */
  CategoryIsOverflow: boolean[];
  BarSeries: ChartSeries[];
  LineSeries: ChartSeries[];
  DonutSlices: DonutSlice[];
  ScatterPoints: ScatterChartPoint[];
  Trendline: ScatterChartTrendline | null;
  Formatter: ChartValueFormatter;
  SecondaryFormatter?: ChartValueFormatter;
  InnerRadiusRatio: number;
  CenterLabel: string;
  CenterValue: string;
  RestrictedByFls: boolean;
  TotalRecords: number;
}

/** Builds a value formatter matching `ChartViewConfigSpec.valueFormat`. */
export function BuildChartValueFormatter(format?: PivotNumberFormat): ChartValueFormatter {
  return ChartSeriesEngine.BuildChartValueFormatter(format);
}

/**
 * Projects raw rows via L0 {@link ChartSeriesEngine} into strongly-typed inputs for
 * `@memberjunction/ng-charts` (`bar`, `line`, `area`, `pie`, `donut`, `combo`, `scatter`).
 */
export function BuildChartRenderModel(
  rows: readonly DisplayRecord[],
  config: ChartViewConfigSpec | null | undefined,
  schema: IDatasetSchema | null | undefined,
  deniedFields: ReadonlySet<string>,
): ChartRenderModel {
  const cfg = config ?? {};
  const chartType = cfg.chartType ?? 'bar';
  const smart = BuildSmartDisplayConfigForModality('Chart', schema, rows, cfg as Record<string, unknown>, deniedFields) as ChartViewConfigSpec;
  const categoryField = smart.categoryField ?? pickDefaultCategoryField(schema, deniedFields);
  // Preserve the source metadata before L1A maps the projected measures to Value / SecondaryValue.
  const formatter = ChartSeriesEngine.BuildChartValueFormatter(
    cfg.valueFormat, cfg.op === 'count' ? undefined : cfg.valueField, schema,
  );

  if (!categoryField) {
    return emptyChartModel(chartType, formatter);
  }

  const projection: ChartProjection = ChartSeriesEngine.Build(
    rows,
    {
      ChartType: chartType,
      CategoryField: categoryField,
      ValueField: cfg.valueField,
      SecondaryValueField: cfg.secondaryValueField,
      SecondaryOp: cfg.secondaryOp,
      SecondarySeriesLabel: cfg.secondarySeriesLabel ?? cfg.secondaryLabel,
      SeriesField: cfg.seriesField,
      Op: cfg.op ?? (cfg.valueField ? 'sum' : 'count'),
      DateBucket: cfg.dateBucket,
      SortBy: cfg.sortBy,
      MaxCategories: cfg.maxCategories ?? cfg.topN ?? undefined,
      GroupOther: cfg.groupOther,
      GroupOverflowLabel: cfg.groupOverflowLabel,
      HiddenSeries: cfg.hiddenSeries,
      ComputeTrendline: Boolean(cfg.showTrendline),
    },
    schema,
    deniedFields,
  );

  if (projection.RestrictedByFls) {
    return { ...emptyChartModel(chartType, formatter), RestrictedByFls: true };
  }

  const allSeries: ChartSeries[] = projection.Series.map((s) => ({
    Name: s.Name,
    Values: s.Data,
  }));
  const barSeries =
    chartType === 'combo'
      ? projection.Series.filter((s) => (s.AxisIndex ?? 0) === 0).map((s) => ({ Name: s.Name, Values: s.Data }))
      : allSeries;
  const lineSeries =
    chartType === 'combo'
      ? projection.Series.filter((s) => s.AxisIndex === 1).map((s) => ({ Name: s.Name, Values: s.Data }))
      : [];

  const firstSeries = projection.Series[0]?.Data ?? [];
  const donutSlices: DonutSlice[] =
    chartType === 'pie' || chartType === 'donut'
      ? projection.Categories.map((label, i) => ({ Label: label, Value: firstSeries[i] ?? 0 }))
      : [];

  const scatterPoints: ScatterChartPoint[] =
    chartType === 'scatter'
      ? (projection.ScatterPoints ?? []).map((pt) => ({
          X: pt.X,
          Y: pt.Y,
          Series: pt.Series,
          Data: pt.Record,
        }))
      : [];

  const trendline: ScatterChartTrendline | null = projection.Trendline
    ? {
        Slope: projection.Trendline.Slope,
        Intercept: projection.Trendline.Intercept,
        R2: projection.Trendline.R2,
        StartX: projection.Trendline.StartX,
        StartY: projection.Trendline.StartY,
        EndX: projection.Trendline.EndX,
        EndY: projection.Trendline.EndY,
      }
    : null;

  return {
    Variant: chartType,
    CategoryField: categoryField,
    Categories: projection.Categories,
    CategoryIsOverflow: projection.CategoryIsOverflow,
    BarSeries: barSeries,
    LineSeries: lineSeries,
    DonutSlices: donutSlices,
    ScatterPoints: scatterPoints,
    Trendline: trendline,
    Formatter: formatter,
    SecondaryFormatter: chartType === 'combo'
      ? ChartSeriesEngine.BuildChartValueFormatter(
          cfg.secondaryValueFormat, cfg.secondaryOp === 'count' ? undefined : cfg.secondaryValueField, schema,
        )
      : undefined,
    InnerRadiusRatio: chartType === 'pie' ? 0 : 0.65,
    CenterLabel: chartType === 'donut' ? 'Total' : '',
    CenterValue: chartType === 'donut' ? formatter(projection.GrandTotal) : '',
    RestrictedByFls: false,
    TotalRecords: projection.TotalRecords,
  };
}

function emptyChartModel(variant: ChartRenderModel['Variant'], formatter: ChartValueFormatter): ChartRenderModel {
  return {
    Variant: variant,
    CategoryField: null,
    Categories: [],
    CategoryIsOverflow: [],
    BarSeries: [],
    LineSeries: [],
    DonutSlices: [],
    ScatterPoints: [],
    Trendline: null,
    Formatter: formatter,
    InnerRadiusRatio: variant === 'pie' ? 0 : 0.65,
    CenterLabel: '',
    CenterValue: '',
    RestrictedByFls: false,
    TotalRecords: 0,
  };
}

function pickDefaultCategoryField(schema: IDatasetSchema | null | undefined, deniedFields: ReadonlySet<string>): string {
  if (!schema) return '';
  const candidate =
    schema.Hints?.DefaultChartCategoryField ??
    schema.Fields.find(
      (f) =>
        !deniedFields.has(f.Name.toLowerCase()) &&
        !f.IsKey &&
        (f.SemanticRole === 'category' || f.SemanticRole === 'status' || f.DataType === 'string' || f.DataType === 'date'),
    )?.Name ??
    '';
  return deniedFields.has(candidate.toLowerCase()) ? '' : candidate;
}
