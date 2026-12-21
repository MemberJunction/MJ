import { scaleLinear, ScaleLinear } from 'd3';
import { ChartValueFormatter, ScatterChartPoint, ScatterChartTrendline } from '../chart.types';
import { AxisTick, ChartTypeMetrics, PlotBox, PlotSize, TextMeasure } from './geometry.types';
import { BuildValueTicks, MaxOf, MaxTickLabels, MinOf, Round2 } from './scales';

export interface ScatterLayoutInput {
    Points: ReadonlyArray<ScatterChartPoint>;
    PointIndexMap: ReadonlyArray<number>;
    PointFills: ReadonlyArray<string>;
    PointSeriesIndices: ReadonlyArray<number>;
    Trendline: ScatterChartTrendline | null;
    ShowTrendline: boolean;
    Size: PlotSize;
    Measure: TextMeasure;
    Type: ChartTypeMetrics;
    XFormatter: ChartValueFormatter;
    YFormatter: ChartValueFormatter;
    HasXAxisLabel: boolean;
    HasYAxisLabel: boolean;
}

export interface ScatterDot {
    PointIndex: number;
    VisibleIndex: number;
    SeriesIndex: number;
    X: number;
    Y: number;
    RawX: number;
    RawY: number;
    Fill: string;
    Series: string;
    Label: string;
    Key: string;
}

export interface ScatterTrendlineGeometry {
    X1: number;
    Y1: number;
    X2: number;
    Y2: number;
    R2Text: string;
    BadgeX: number;
    BadgeY: number;
    BadgeWidth: number;
}

export interface ScatterGeometry {
    Size: PlotSize;
    Type: ChartTypeMetrics;
    Box: PlotBox;
    Dots: ScatterDot[];
    XAxis: AxisTick[];
    YAxis: AxisTick[];
    Trendline: ScatterTrendlineGeometry | null;
}

const PADDING_FRACTION = 0.08; // 8% domain padding keeps outermost scatter dots cleanly inside the plot frame

export function ComputeScatterLayout(input: ScatterLayoutInput): ScatterGeometry {
    const xs = input.Points.map((p) => p.X);
    const ys = input.Points.map((p) => p.Y);
    const xDomain = paddedDomain(MinOf(xs, Infinity), MaxOf(xs, -Infinity));
    const yDomain = paddedDomain(MinOf(ys, Infinity), MaxOf(ys, -Infinity));

    const yProbe = scaleLinear().domain([yDomain.Min, yDomain.Max]).nice(MaxTickLabels);
    const yLabelWidth = MaxOf(yProbe.ticks(MaxTickLabels).map((t) => input.Measure(input.YFormatter(t))), 0);

    const box = computeScatterPlotBox(input, yLabelWidth);
    const xScale = scaleLinear().domain([xDomain.Min, xDomain.Max]).range([box.X, box.X + box.Width]).nice(MaxTickLabels);
    const yScale = scaleLinear().domain([yDomain.Min, yDomain.Max]).range([box.Y + box.Height, box.Y]).nice(MaxTickLabels);

    const dots: ScatterDot[] = input.Points.map((pt, idx) => ({
        PointIndex: input.PointIndexMap[idx] ?? idx,
        VisibleIndex: idx,
        SeriesIndex: input.PointSeriesIndices[idx] ?? 0,
        X: Round2(xScale(pt.X)),
        Y: Round2(yScale(pt.Y)),
        RawX: pt.X,
        RawY: pt.Y,
        Fill: input.PointFills[idx],
        Series: pt.Series,
        Label: pt.Label ?? pt.Series,
        Key: `sp:${input.PointIndexMap[idx] ?? idx}`,
    }));

    const trendlineGeom = input.ShowTrendline && input.Trendline
        ? buildTrendlineGeometry(input.Trendline, xScale, yScale, box, input.Measure)
        : null;

    return {
        Size: input.Size,
        Type: input.Type,
        Box: box,
        Dots: dots,
        XAxis: BuildValueTicks(xScale, false, input.XFormatter, 'middle'),
        YAxis: BuildValueTicks(yScale, false, input.YFormatter, 'end'),
        Trendline: trendlineGeom,
    };
}

function paddedDomain(min: number, max: number): { Min: number; Max: number } {
    if (!Number.isFinite(min) || !Number.isFinite(max)) {
        return { Min: 0, Max: 1 };
    }
    if (min === max) {
        const delta = Math.abs(min) > 0 ? Math.abs(min) * 0.1 : 1;
        return { Min: min - delta, Max: max + delta };
    }
    const span = max - min;
    return { Min: min - span * PADDING_FRACTION, Max: max + span * PADDING_FRACTION };
}

function computeScatterPlotBox(input: ScatterLayoutInput, yLabelWidth: number): PlotBox {
    const { AxisGap, ValueAxisThickness, LineHeight } = input.Type;
    const left = yLabelWidth + AxisGap + (input.HasYAxisLabel ? LineHeight + 4 : 0);
    const bottom = ValueAxisThickness + (input.HasXAxisLabel ? LineHeight + 4 : 0);
    const top = Math.max(AxisGap, 12);
    const right = Math.max(AxisGap, 14);
    return {
        X: Round2(left),
        Y: Round2(top),
        Width: Round2(Math.max(0, input.Size.Width - left - right)),
        Height: Round2(Math.max(0, input.Size.Height - bottom - top)),
    };
}

function buildTrendlineGeometry(
    trend: ScatterChartTrendline,
    xScale: ScaleLinear<number, number>,
    yScale: ScaleLinear<number, number>,
    box: PlotBox,
    measure: TextMeasure
): ScatterTrendlineGeometry {
    const clampY = (y: number): number => Math.min(box.Y + box.Height, Math.max(box.Y, y));
    const r2Text = `R² = ${trend.R2.toFixed(2)}`;
    const badgeWidth = Math.max(58, Math.round(measure(r2Text) + 16));
    return {
        X1: Round2(xScale(trend.StartX)),
        Y1: Round2(clampY(yScale(trend.StartY))),
        X2: Round2(xScale(trend.EndX)),
        Y2: Round2(clampY(yScale(trend.EndY))),
        R2Text: r2Text,
        BadgeX: Round2(Math.max(box.X, box.X + box.Width - badgeWidth - 6)),
        BadgeY: Round2(box.Y + 6),
        BadgeWidth: badgeWidth,
    };
}
