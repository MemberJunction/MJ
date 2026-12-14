import { curveMonotoneX, line, scaleBand, ScaleBand, ScaleLinear } from 'd3';
import { ChartSeries, ChartValueFormatter } from '../chart.types';
import { AxisTick, BarSegment, CategoryBand, ChartTypeMetrics, PlotBox, PlotSize, TextMeasure } from './geometry.types';
import { BarLayoutConstants, RoundedEndRectPath } from './bar-layout';
import { BuildValueTicks, CreateValueScale, CullTicks, MaxOf, MaxTickLabels, Round2, TruncateLabel, ValueDomain } from './scales';
import { IsFiniteValue } from './validate';

export interface ComboLayoutInput {
    Categories: ReadonlyArray<string>;
    BarSeries: ReadonlyArray<ChartSeries>;
    BarFills: ReadonlyArray<string>;
    LineSeries: ReadonlyArray<ChartSeries>;
    LineStrokes: ReadonlyArray<string>;
    Stacked: boolean;
    Size: PlotSize;
    Measure: TextMeasure;
    Type: ChartTypeMetrics;
    PrimaryFormatter: ChartValueFormatter;
    SecondaryFormatter: ChartValueFormatter;
}

export interface ComboLineDot {
    SeriesIndex: number;
    CategoryIndex: number;
    X: number;
    Y: number;
    Value: number;
    Key: string;
}

export interface ComboLinePath {
    SeriesIndex: number;
    Path: string;
    Stroke: string;
    Dots: ComboLineDot[];
}

export interface ComboDataLabel {
    Key: string;
    X: number;
    Y: number;
    Text: string;
}

export interface ComboGeometry {
    Size: PlotSize;
    Type: ChartTypeMetrics;
    Box: PlotBox;
    BarSegments: BarSegment[];
    LinePaths: ComboLinePath[];
    CategoryBands: CategoryBand[];
    CategoryAxis: AxisTick[];
    PrimaryValueAxis: AxisTick[];
    SecondaryValueAxis: AxisTick[];
    DataLabels: ComboDataLabel[];
    Baseline: number;
}

export function ComputeComboLayout(input: ComboLayoutInput): ComboGeometry {
    const C = BarLayoutConstants;
    const barExtent = seriesExtent(input.BarSeries, input.Categories.length, input.Stacked);
    const lineExtent = seriesExtent(input.LineSeries, input.Categories.length, false);
    const barDomain = ValueDomain(barExtent.Min, barExtent.Max);
    const lineDomain = ValueDomain(lineExtent.Min, lineExtent.Max);

    const primaryProbe = CreateValueScale(barDomain, 0, 1, false);
    const leftLabelWidth = MaxOf(primaryProbe.ticks(MaxTickLabels).map((t) => input.Measure(input.PrimaryFormatter(t))), 0);

    const hasSecondary = input.LineSeries.length > 0;
    const secondaryProbe = CreateValueScale(lineDomain, 0, 1, false);
    const rightLabelWidth = hasSecondary
        ? MaxOf(secondaryProbe.ticks(MaxTickLabels).map((t) => input.Measure(input.SecondaryFormatter(t))), 0)
        : 0;

    const box = computeComboPlotBox(input, leftLabelWidth, rightLabelWidth, hasSecondary);
    const indices = input.Categories.map((_, i) => i);

    const band = scaleBand<number>()
        .domain(indices)
        .range([box.X, box.X + box.Width])
        .paddingInner(C.BandPaddingInner)
        .paddingOuter(C.BandPaddingOuter);

    const primaryScale = CreateValueScale(barDomain, box.Y + box.Height, box.Y, false);
    const secondaryScale = CreateValueScale(lineDomain, box.Y + box.Height, box.Y, false);

    const barSegments = input.Stacked
        ? buildStackedBars(input, band, primaryScale)
        : buildGroupedBars(input, band, primaryScale);
    const linePaths = buildLinePaths(input, band, secondaryScale);

    const gap = (band.step() - band.bandwidth()) / 2;
    const categoryBands: CategoryBand[] = indices.map((c) => ({
        CategoryIndex: c,
        Start: Round2((band(c) ?? 0) - gap),
        Size: Round2(band.step()),
    }));

    return {
        Size: input.Size,
        Type: input.Type,
        Box: box,
        BarSegments: barSegments,
        LinePaths: linePaths,
        CategoryBands: categoryBands,
        CategoryAxis: buildCategoryTicks(input, band, box),
        PrimaryValueAxis: BuildValueTicks(primaryScale, false, input.PrimaryFormatter, 'end'),
        SecondaryValueAxis: hasSecondary ? BuildValueTicks(secondaryScale, false, input.SecondaryFormatter, 'start') : [],
        DataLabels: buildBarDataLabels(barSegments, input.Stacked, input.Type, input.PrimaryFormatter),
        Baseline: Round2(primaryScale(0)),
    };
}

function computeComboPlotBox(
    input: ComboLayoutInput,
    leftLabelWidth: number,
    rightLabelWidth: number,
    hasSecondary: boolean
): PlotBox {
    const { AxisGap, ValueAxisThickness, LineHeight } = input.Type;
    const left = leftLabelWidth + AxisGap;
    const right = hasSecondary ? rightLabelWidth + AxisGap : AxisGap;
    const top = Math.max(AxisGap, LineHeight);
    return {
        X: Round2(left),
        Y: Round2(top),
        Width: Round2(Math.max(0, input.Size.Width - left - right)),
        Height: Round2(Math.max(0, input.Size.Height - ValueAxisThickness - top)),
    };
}

function seriesExtent(
    series: ReadonlyArray<ChartSeries>,
    categoryCount: number,
    stacked: boolean
): { Min: number; Max: number } {
    let min = 0;
    let max = 0;
    for (let c = 0; c < categoryCount; c++) {
        let pos = 0;
        let neg = 0;
        for (const s of series) {
            const v = s.Values[c];
            if (!IsFiniteValue(v)) continue;
            if (stacked) {
                if (v >= 0) pos += v; else neg += v;
            } else {
                max = Math.max(max, v);
                min = Math.min(min, v);
            }
        }
        if (stacked) {
            max = Math.max(max, pos);
            min = Math.min(min, neg);
        }
    }
    return { Min: min, Max: max };
}

function buildStackedBars(
    input: ComboLayoutInput,
    band: ScaleBand<number>,
    scale: ScaleLinear<number, number>
): BarSegment[] {
    const out: BarSegment[] = [];
    input.Categories.forEach((_, c) => {
        const start = band(c) ?? 0;
        let pos = 0;
        let neg = 0;
        const entries: Array<{ si: number; from: number; to: number; raw: number; side: 'pos' | 'neg' | 'zero' }> = [];
        input.BarSeries.forEach((s, si) => {
            const raw = s.Values[c];
            if (!IsFiniteValue(raw)) return;
            if (raw === 0) {
                entries.push({ si, from: 0, to: 0, raw: 0, side: 'zero' });
                return;
            }
            const from = raw > 0 ? pos : neg;
            const to = from + raw;
            if (raw > 0) pos = to; else neg = to;
            entries.push({ si, from, to, raw, side: raw > 0 ? 'pos' : 'neg' });
        });
        const lastPos = entries.map((e) => e.side).lastIndexOf('pos');
        const lastNeg = entries.map((e) => e.side).lastIndexOf('neg');
        entries.forEach((e, idx) => {
            out.push(makeBarSegment(scale, input.BarFills[e.si], e.si, c, start, band.bandwidth(), e.from, e.to, e.raw, idx === lastPos || idx === lastNeg));
        });
    });
    return out;
}

function buildGroupedBars(
    input: ComboLayoutInput,
    band: ScaleBand<number>,
    scale: ScaleLinear<number, number>
): BarSegment[] {
    if (input.BarSeries.length === 0) return [];
    const inner = scaleBand<number>()
        .domain(input.BarSeries.map((_, i) => i))
        .range([0, band.bandwidth()])
        .padding(BarLayoutConstants.GroupPadding);
    const out: BarSegment[] = [];
    input.Categories.forEach((_, c) => {
        input.BarSeries.forEach((s, si) => {
            const raw = s.Values[c];
            if (!IsFiniteValue(raw)) return;
            const start = (band(c) ?? 0) + (inner(si) ?? 0);
            out.push(makeBarSegment(scale, input.BarFills[si], si, c, start, inner.bandwidth(), 0, raw, raw, true));
        });
    });
    return out;
}

function makeBarSegment(
    scale: ScaleLinear<number, number>,
    fill: string,
    seriesIndex: number,
    categoryIndex: number,
    start: number,
    thickness: number,
    from: number,
    to: number,
    raw: number,
    outermost: boolean
): BarSegment {
    const a = scale(from);
    const b = scale(to);
    const height = Math.abs(b - a);
    const y = Math.min(a, b);
    const radius = outermost ? Math.min(BarLayoutConstants.MaxCornerRadius, thickness / 2, height) : 0;
    return {
        SeriesIndex: seriesIndex,
        CategoryIndex: categoryIndex,
        X: Round2(start),
        Y: Round2(y),
        Width: Round2(thickness),
        Height: Round2(height),
        CornerRadius: Round2(radius),
        Path: RoundedEndRectPath(start, y, thickness, height, radius, to >= from ? 'top' : 'bottom'),
        Value: raw,
        Fill: fill,
        Key: `b:${seriesIndex}:${categoryIndex}`,
    };
}

function buildLinePaths(
    input: ComboLayoutInput,
    band: ScaleBand<number>,
    scale: ScaleLinear<number, number>
): ComboLinePath[] {
    const lineGen = line<ComboLineDot>()
        .x((d) => d.X)
        .y((d) => d.Y)
        .curve(curveMonotoneX);

    return input.LineSeries.map((s, li) => {
        const dots: ComboLineDot[] = [];
        input.Categories.forEach((_, c) => {
            const raw = s.Values[c];
            if (!IsFiniteValue(raw)) return;
            const x = Round2((band(c) ?? 0) + band.bandwidth() / 2);
            const y = Round2(scale(raw));
            dots.push({ SeriesIndex: li, CategoryIndex: c, X: x, Y: y, Value: raw, Key: `l:${li}:${c}` });
        });
        return {
            SeriesIndex: li,
            Path: dots.length > 1 ? (lineGen(dots) ?? '') : '',
            Stroke: input.LineStrokes[li],
            Dots: dots,
        };
    });
}

function buildCategoryTicks(input: ComboLayoutInput, band: ScaleBand<number>, box: PlotBox): AxisTick[] {
    const indices = input.Categories.map((_, i) => i);
    const kept = CullTicks(indices, MaxTickLabels);
    const room = box.Width / Math.max(1, kept.length) - 4;
    return kept.map((c) => ({
        Position: Round2((band(c) ?? 0) + band.bandwidth() / 2),
        Label: TruncateLabel(input.Categories[c], room, input.Measure),
        FullLabel: input.Categories[c],
        Key: `c${c}`,
        Anchor: 'middle',
    }));
}

function buildBarDataLabels(
    segments: ReadonlyArray<BarSegment>,
    stacked: boolean,
    type: ChartTypeMetrics,
    formatter: ChartValueFormatter
): ComboDataLabel[] {
    if (!stacked) {
        return segments.map((s) => ({
            Key: `cdl:${s.Key}`,
            X: Round2(s.X + s.Width / 2),
            Y: Round2(Math.max(type.LineHeight, s.Y - 5)),
            Text: formatter(s.Value),
        }));
    }
    const byCat = new Map<number, { sum: number; topY: number; midX: number }>();
    for (const seg of segments) {
        const cur = byCat.get(seg.CategoryIndex);
        if (!cur) {
            byCat.set(seg.CategoryIndex, { sum: seg.Value, topY: seg.Y, midX: seg.X + seg.Width / 2 });
        } else {
            cur.sum += seg.Value;
            if (seg.Y < cur.topY) cur.topY = seg.Y;
        }
    }
    return Array.from(byCat.entries()).map(([catIdx, info]) => ({
        Key: `cdl-stack:${catIdx}`,
        X: Round2(info.midX),
        Y: Round2(Math.max(type.LineHeight, info.topY - 5)),
        Text: formatter(info.sum),
    }));
}
