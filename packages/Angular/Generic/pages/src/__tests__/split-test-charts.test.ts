/** Tests for the pure SVG chart geometry of split-test charts, including 6- and 8-arm tests. */
import { describe, expect, it } from 'vitest';
import type { CumulativeSeries, VariantMetrics } from '../lib/split-test-analytics';
import {
    BuildIntervalChart,
    BuildLineChart,
    BuildVariantColorIndexMap,
    END_LABEL_MAX_KEY_CHARS,
    END_LABEL_MIN_GAP,
    EndLabelX,
    EstimateEndLabelWidth,
    EstimateTextWidth,
    MIN_END_LABEL_GAP,
    MIN_X_TICK_GAP,
    TruncateTextToWidth,
    TruncateEndLabelKey,
    FormatDayLabel,
    FormatPercent,
    INTERVAL_CHART_WIDTH,
    INTERVAL_ROW_HEIGHT,
    INTERVAL_ROW_HEIGHT_COMPACT,
    MIN_INTERVAL_CHART_WIDTH,
    MIN_INTERVAL_ROW_HEIGHT,
    MIN_LINE_CHART_WIDTH,
    LINE_CHART_HEIGHT,
    LINE_CHART_WIDTH,
    SeriesIndexOf,
    SPLIT_TEST_SERIES_COUNT,
} from '../lib/split-test-charts';

function metric(key: string, rate: number, low: number, high: number, isControl: boolean): VariantMetrics {
    return {
        VariantID: key, VariantKey: key, Name: key, IsControl: isControl, IsHoldout: false, TrafficWeight: 50, TrafficShare: 0.5, Assigned: 100, Exposed: 100,
        Conversions: Math.round(rate * 100), ConversionRate: rate, LiftVsControl: null, CredibleLow: low, CredibleHigh: high, ProbBeatBest: 0.5, PValue: null,
        ExpectedLoss: null, Eliminated: false, EliminationReason: null, EliminatedAt: null, EliminationProbBeatBest: null,
    };
}

describe('BuildLineChart', () => {
    it('returns null for an empty series', () => {
        expect(BuildLineChart({ Days: [], Lines: [] })).toBeNull();
    });

    it('lays out one path per arm inside the plot, with percent y ticks and date x ticks', () => {
        const chart = BuildLineChart({
            Days: ['2027-02-01', '2027-02-02', '2027-02-03'],
            Lines: [
                { VariantID: 'A', VariantKey: 'A', Name: 'A', IsControl: true, Rates: [null, 0.08, 0.09] },
                { VariantID: 'B', VariantKey: 'B', Name: 'B', IsControl: false, Rates: [0.1, 0.12, 0.135] },
            ],
        });
        expect(chart).not.toBeNull();
        expect(chart?.Width).toBe(LINE_CHART_WIDTH);
        expect(chart?.Height).toBe(LINE_CHART_HEIGHT);
        expect(chart?.Series.map((s) => s.Label)).toEqual(['A · Control', 'B · Treatment']);
        expect(chart?.Series[0].Path.startsWith('M')).toBe(true);
        expect(chart?.Series[0].Path.split('L').length).toBe(2); // the null day is skipped
        expect(chart?.Series[1].EndLabel).toBe('13.5%');
        expect(chart?.YTicks[0].Label).toBe('0.0%');
        expect(chart?.XTicks.map((t) => t.Label)).toEqual(['Feb 1', 'Feb 2', 'Feb 3']);
        for (const s of chart?.Series ?? []) {
            expect(s.EndY).toBeGreaterThanOrEqual(chart?.PlotTop ?? 0);
            expect(s.EndY).toBeLessThanOrEqual(chart?.PlotBottom ?? 0);
        }
    });

    it('separates adjacent endpoint labels vertically when variants converge', () => {
        const chart = BuildLineChart({
            Days: ['2027-02-01', '2027-02-02'],
            Lines: [
                { VariantID: 'A', VariantKey: 'A', Name: 'A', IsControl: true, Rates: [0.1, 0.1] },
                { VariantID: 'B', VariantKey: 'B', Name: 'B', IsControl: false, Rates: [0.1, 0.101] },
            ],
        });
        expect(chart?.Series).toHaveLength(2);
        const [a, b] = chart!.Series;
        expect(Math.abs(a.EndLabelY - b.EndLabelY)).toBeGreaterThanOrEqual(END_LABEL_MIN_GAP);
    });
});

describe('BuildIntervalChart', () => {
    it('places each point inside its whisker and orders rows as given', () => {
        const chart = BuildIntervalChart([metric('A', 0.09, 0.06, 0.12, true), metric('B', 0.135, 0.11, 0.16, false)]);
        expect(chart?.Rows.map((r) => r.Key)).toEqual(['A', 'B']);
        for (const r of chart?.Rows ?? []) {
            expect(r.PointX).toBeGreaterThanOrEqual(r.LowX);
            expect(r.PointX).toBeLessThanOrEqual(r.HighX);
        }
        expect(chart?.Ticks.length).toBe(3);
    });

    it('returns null when no arm has an interval', () => {
        expect(BuildIntervalChart([{ ...metric('A', 0.1, 0, 0, true), CredibleLow: null, CredibleHigh: null }])).toBeNull();
    });
});

describe('formatters', () => {
    it('formats percents and UTC day labels', () => {
        expect(FormatPercent(0.1234)).toBe('12.3%');
        expect(FormatPercent(null)).toBe('—');
        expect(FormatDayLabel('2027-03-02')).toBe('Mar 2');
    });
});

/** An N-arm series where every arm ends within a fraction of a point of the others. */
function convergingSeries(armCount: number): CumulativeSeries {
    const keys = Array.from({ length: armCount }, (_v, i) => String.fromCharCode(65 + i));
    return {
        Days: ['2027-02-01', '2027-02-02', '2027-02-03', '2027-02-04'],
        Lines: keys.map((k, i) => ({ VariantID: k, VariantKey: k, Name: k, IsControl: i === 0, Rates: [0.2, 0.16, 0.13, 0.1 + i * 0.0005] })),
    };
}

describe('series colors', () => {
    it('defines 8 color slots and wraps arm indexes modulo 8 (negatives too)', () => {
        expect(SPLIT_TEST_SERIES_COUNT).toBe(8);
        expect([0, 5, 7, 8, 9, 15, 16].map(SeriesIndexOf)).toEqual([0, 5, 7, 0, 1, 7, 0]);
        expect(SeriesIndexOf(-1)).toBe(7);
    });
});

describe('BuildLineChart — multi-arm tests', () => {
    it('gives 6 arms distinct ColorIndex 0..5 and keeps Index for backwards compatibility', () => {
        const chart = BuildLineChart(convergingSeries(6))!;
        expect(chart.Series.map((s) => s.ColorIndex)).toEqual([0, 1, 2, 3, 4, 5]);
        expect(chart.Series.map((s) => s.Index)).toEqual([0, 1, 2, 3, 4, 5]);
    });

    it('de-collides 6 converging endpoint labels inside the plot, balanced around the cluster, with leader lines', () => {
        const chart = BuildLineChart(convergingSeries(6))!;
        const labels = [...chart.Series].sort((a, b) => a.EndLabelY - b.EndLabelY);
        for (let i = 1; i < labels.length; i++) {
            expect(labels[i].EndLabelY - labels[i - 1].EndLabelY).toBeGreaterThanOrEqual(END_LABEL_MIN_GAP - 1e-9);
        }
        for (const s of chart.Series) {
            expect(s.EndLabelY).toBeGreaterThanOrEqual(chart.PlotTop);
            expect(s.EndLabelY).toBeLessThanOrEqual(chart.PlotBottom);
        }
        const meanEnd = chart.Series.reduce((sum, s) => sum + s.EndY, 0) / chart.Series.length;
        const meanLabel = chart.Series.reduce((sum, s) => sum + s.EndLabelY, 0) / chart.Series.length;
        expect(Math.abs(meanLabel - meanEnd)).toBeLessThan(1); // balanced, not shoved to one side
        expect(chart.Series.filter((s) => s.HasLeaderLine).length).toBeGreaterThanOrEqual(4);
        for (const s of chart.Series) {
            expect(s.HasLeaderLine).toBe(Math.abs(s.EndLabelY - s.EndY) > 4);
        }
    });

    it('wraps ColorIndex for 8+ arms, grows the chart, and still separates every label inside [PlotTop, PlotBottom]', () => {
        const chart = BuildLineChart(convergingSeries(14))!;
        expect(chart.Series.map((s) => s.ColorIndex)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 0, 1, 2, 3, 4, 5]);
        expect(chart.Height).toBeGreaterThan(LINE_CHART_HEIGHT);
        const ys = chart.Series.map((s) => s.EndLabelY).sort((a, b) => a - b);
        for (let i = 1; i < ys.length; i++) {
            expect(ys[i] - ys[i - 1]).toBeGreaterThanOrEqual(END_LABEL_MIN_GAP - 1e-9);
        }
        expect(ys[0]).toBeGreaterThanOrEqual(chart.PlotTop);
        expect(ys[ys.length - 1]).toBeLessThanOrEqual(chart.PlotBottom);
    });

    it('keeps labels inside the plot when endpoints pile up at the very top', () => {
        const top: CumulativeSeries = {
            Days: ['2027-02-01', '2027-02-02'],
            Lines: Array.from({ length: 8 }, (_v, i) => ({ VariantID: `V${i + 1}`, VariantKey: `V${i + 1}`, Name: `V${i + 1}`, IsControl: i === 0, Rates: [0.01, 0.5] })),
        };
        const chart = BuildLineChart(top)!;
        for (const s of chart.Series) {
            expect(s.EndLabelY).toBeGreaterThanOrEqual(chart.PlotTop);
            expect(s.EndLabelY).toBeLessThanOrEqual(chart.PlotBottom);
        }
        expect(new Set(chart.Series.map((s) => s.EndLabelY)).size).toBe(8);
    });

    it('does not draw leader lines when labels did not need to move', () => {
        const chart = BuildLineChart({
            Days: ['2027-02-01', '2027-02-02'],
            Lines: [
                { VariantID: 'A', VariantKey: 'A', Name: 'A', IsControl: true, Rates: [0.02, 0.02] },
                { VariantID: 'B', VariantKey: 'B', Name: 'B', IsControl: false, Rates: [0.2, 0.2] },
            ],
        })!;
        expect(chart.Series.every((s) => !s.HasLeaderLine && s.EndLabelY === s.EndY)).toBe(true);
    });
});

describe('BuildIntervalChart — multi-arm tests', () => {
    it('spaces 6 arms evenly inside [0, AxisY] with wrapping ColorIndex and room for the top point label', () => {
        const arms = Array.from({ length: 6 }, (_v, i) => metric(`V${i + 1}`, 0.1 + i * 0.005, 0.08 + i * 0.005, 0.12 + i * 0.005, i === 0));
        const chart = BuildIntervalChart(arms)!;
        expect(chart.Rows).toHaveLength(6);
        expect(chart.Rows.map((r) => r.ColorIndex)).toEqual([0, 1, 2, 3, 4, 5]);
        for (let i = 1; i < chart.Rows.length; i++) {
            expect(chart.Rows[i].Y - chart.Rows[i - 1].Y).toBe(INTERVAL_ROW_HEIGHT_COMPACT); // 6+ arms use compact rows
        }
        expect(chart.Rows[0].Y - 10).toBeGreaterThan(0); // row 0's point label (drawn at Y - 10) never clips
        expect(chart.Rows[chart.Rows.length - 1].Y).toBeLessThan(chart.AxisY);
        for (const r of chart.Rows) {
            expect(r.LowX).toBeGreaterThanOrEqual(chart.PlotLeft);
            expect(r.HighX).toBeLessThanOrEqual(chart.PlotRight);
        }
    });
});

describe('stable variant colors (BuildVariantColorIndexMap)', () => {
    const variants = [metric('A', 0.1, 0.08, 0.12, true), { ...metric('H', 0.1, 0.08, 0.12, false), IsHoldout: true }, metric('B', 0.12, 0.1, 0.14, false)];

    it('maps every variant (holdouts included) to its table slot, case-insensitively by ID', () => {
        const map = BuildVariantColorIndexMap([{ VariantID: 'aaaa0000-0000-4000-8000-000000000001' }, { VariantID: 'BBBB0000-0000-4000-8000-000000000002' }]);
        expect(map.Get('AAAA0000-0000-4000-8000-000000000001')).toBe(0);
        expect(map.Get('bbbb0000-0000-4000-8000-000000000002')).toBe(1);
    });

    it('keeps chart colors aligned with the table when a holdout sits between arms', () => {
        const map = BuildVariantColorIndexMap(variants);
        const interval = BuildIntervalChart(variants, map)!;
        expect(interval.Rows.map((r) => [r.Key, r.ColorIndex])).toEqual([['A', 0], ['B', 2]]);
        const line = BuildLineChart({
            Days: ['2027-02-01', '2027-02-02'],
            Lines: [
                { VariantID: 'A', VariantKey: 'A', Name: 'A', IsControl: true, Rates: [0.1, 0.1] },
                { VariantID: 'B', VariantKey: 'B', Name: 'B', IsControl: false, Rates: [0.2, 0.2] },
            ],
        }, map)!;
        expect(line.Series.map((l) => [l.VariantID, l.ColorIndex])).toEqual([['A', 0], ['B', 2]]);
        // Without a map the old positional behavior is unchanged.
        expect(BuildIntervalChart(variants)!.Rows.map((r) => r.ColorIndex)).toEqual([0, 1]);
    });
});

describe('endpoint labels stay inside the viewBox', () => {
    it('truncates long keys to END_LABEL_MAX_KEY_CHARS with an ellipsis and keeps the full text for <title>', () => {
        expect(TruncateEndLabelKey('B')).toBe('B');
        expect(TruncateEndLabelKey('ABCDEFGHIJ')).toBe('ABCDEFGHIJ');
        const long = TruncateEndLabelKey('hero-cta-variant-long');
        expect(long).toHaveLength(END_LABEL_MAX_KEY_CHARS);
        expect(long.endsWith('…')).toBe(true);
    });

    it('fits every endpoint label (with or without a leader line) inside [0, Width]', () => {
        const keys = ['hero-cta-variant-long-1', 'hero-cta-variant-long-2', 'hero-cta-variant-long-3'];
        const chart = BuildLineChart({
            Days: ['2027-02-01', '2027-02-02'],
            Lines: keys.map((k, i) => ({ VariantID: k, VariantKey: k, Name: `Arm ${i}`, IsControl: i === 0, Rates: [1, 1] })),
        })!;
        expect(chart.Series.some((s) => s.HasLeaderLine)).toBe(true);
        for (const s of chart.Series) {
            expect(s.EndLabelText.endsWith(' 100.0%')).toBe(true);
            expect(s.EndLabelText.startsWith(TruncateEndLabelKey(s.Key).replace('…', '').slice(0, 4))).toBe(true);
            expect(s.EndTitle).toBe(`${s.Key} · ${s.Key === keys[0] ? 'Arm 0' : s.Key === keys[1] ? 'Arm 1' : 'Arm 2'} (100.0%)`);
            expect(EndLabelX(s)).toBeGreaterThanOrEqual(0);
            expect(EndLabelX(s) + EstimateEndLabelWidth(s.EndLabelText)).toBeLessThanOrEqual(chart.Width);
        }
    });
});

describe('BuildIntervalChart bounds', () => {
    it('includes each arm\'s point estimate so dots never escape the plot', () => {
        // A snapshot rate can sit outside its persisted interval.
        const chart = BuildIntervalChart([metric('A', 0.3, 0.05, 0.08, true), metric('B', 0.01, 0.06, 0.09, false)])!;
        for (const r of chart.Rows) {
            expect(r.PointX).toBeGreaterThanOrEqual(chart.PlotLeft);
            expect(r.PointX).toBeLessThanOrEqual(chart.PlotRight);
        }
    });
});

describe('x-axis date ticks', () => {
    it('drops the penultimate tick when the final day would crowd it', () => {
        // 33 days → every 6th day (0..30) plus day 32, which sits only 2 days after day 30.
        const days = Array.from({ length: 33 }, (_v, i) => new Date(Date.UTC(2027, 0, 1 + i)).toISOString().slice(0, 10));
        const chart = BuildLineChart({ Days: days, Lines: [{ VariantID: 'A', VariantKey: 'A', Name: 'A', IsControl: true, Rates: days.map(() => 0.1) }] })!;
        const xs = chart.XTicks.map((t) => t.Position);
        for (let i = 1; i < xs.length; i++) {
            expect(xs[i] - xs[i - 1]).toBeGreaterThanOrEqual(MIN_X_TICK_GAP);
        }
        expect(chart.XTicks.at(-1)?.Label).toBe('Feb 2');
        expect(chart.XTicks.map((t) => t.Label)).not.toContain('Jan 31');
        expect(chart.XTicks[0].Label).toBe('Jan 1');
    });
});

/** `n` days from 2027-01-01 (UTC day keys). */
function dayKeys(n: number): string[] {
    return Array.from({ length: n }, (_v, i) => new Date(Date.UTC(2027, 0, 1 + i)).toISOString().slice(0, 10));
}

/** `armCount` arms A, B, C… over `dayCount` days with slowly diverging rates. */
function armSeries(armCount: number, dayCount: number, keyOf: (i: number) => string = (i) => String.fromCharCode(65 + i)): CumulativeSeries {
    const days = dayKeys(dayCount);
    return {
        Days: days,
        Lines: Array.from({ length: armCount }, (_v, i) => ({
            VariantID: keyOf(i), VariantKey: keyOf(i), Name: `Arm ${keyOf(i)}`, IsControl: i === 0, Rates: days.map((_d, d) => 0.05 + i * 0.004 + d * 0.0005),
        })),
    };
}

function sixIntervalArms(): VariantMetrics[] {
    return ['A', 'B', 'C', 'D', 'E', 'F'].map((k, i) => metric(k, 0.05 + i * 0.01, 0.04 + i * 0.01, 0.07 + i * 0.01, i === 0));
}

/** Every responsive invariant a rendered line chart must satisfy. */
function expectLineChartSane(chart: NonNullable<ReturnType<typeof BuildLineChart>>): void {
    expect(chart.PlotRight - chart.PlotLeft).toBeGreaterThan(0);
    const xs = chart.XTicks.map((t) => t.Position);
    for (let i = 1; i < xs.length; i++) {
        expect(xs[i]).toBeGreaterThan(xs[i - 1]);
        expect(xs[i] - xs[i - 1]).toBeGreaterThanOrEqual(MIN_X_TICK_GAP);
    }
    for (const s of chart.Series) {
        expect(EndLabelX(s)).toBeGreaterThanOrEqual(0);
        expect(EndLabelX(s) + EstimateEndLabelWidth(s.EndLabelText)).toBeLessThanOrEqual(chart.Width);
        expect(s.EndLabelY).toBeGreaterThanOrEqual(chart.PlotTop);
        expect(s.EndLabelY + 4).toBeLessThanOrEqual(chart.PlotBottom); // baseline (template draws at EndLabelY + 4)
        expect(s.EndLabelY + 4).toBeLessThanOrEqual(chart.Height);
    }
    expect(chart.EndLabelGap).toBeGreaterThanOrEqual(MIN_END_LABEL_GAP);
    const ys = chart.Series.map((s) => s.EndLabelY).sort((a, b) => a - b);
    for (let i = 1; i < ys.length; i++) {
        expect(ys[i] - ys[i - 1]).toBeGreaterThanOrEqual(chart.EndLabelGap - 1e-9);
    }
}

describe('responsive line chart (options.Width / Height / MaxHeight)', () => {
    it('keeps 2-arg callers on the fixed default size', () => {
        const legacy = BuildLineChart(armSeries(2, 10))!;
        const explicit = BuildLineChart(armSeries(2, 10), undefined, {})!;
        expect(legacy.Width).toBe(LINE_CHART_WIDTH);
        expect(legacy.Height).toBe(LINE_CHART_HEIGHT);
        expect(explicit).toEqual(legacy);
    });

    it('lays an ultrawide 2400 chart out 1:1 with a bounded height and denser, non-overlapping x ticks', () => {
        const chart = BuildLineChart(armSeries(6, 60), undefined, { Width: 2400 })!;
        expect(chart.Width).toBe(2400);
        expect(chart.Height).toBeLessThanOrEqual(300);
        expect(chart.Height).toBeGreaterThanOrEqual(LINE_CHART_HEIGHT);
        expect(chart.XTicks.length).toBeGreaterThan(BuildLineChart(armSeries(6, 60))!.XTicks.length);
        expect(chart.XTicks.length).toBeLessThanOrEqual(21); // capped density (+ the forced last day)
        expectLineChartSane(chart);
    });

    it('stays sane at a narrow 320 width: positive plot, smaller gutter, labels inside [0, Width]', () => {
        const chart = BuildLineChart(armSeries(6, 30), undefined, { Width: 320 })!;
        expect(chart.Width).toBe(320);
        expect(chart.Width - chart.PlotRight).toBeLessThan(128); // narrow gutter fits the real labels
        expectLineChartSane(chart);
    });

    it('keeps long keys inside [0, Width] at narrow widths', () => {
        const chart = BuildLineChart(armSeries(3, 5, (i) => `hero-cta-variant-long-${i}`), undefined, { Width: 300 })!;
        expectLineChartSane(chart);
    });

    it('clamps tiny / invalid widths and honors Height + MaxHeight', () => {
        expect(BuildLineChart(armSeries(2, 5), undefined, { Width: 100 })!.Width).toBe(MIN_LINE_CHART_WIDTH);
        expect(BuildLineChart(armSeries(2, 5), undefined, { Width: 0 })!.Width).toBe(LINE_CHART_WIDTH);
        expect(BuildLineChart(armSeries(2, 5), undefined, { Width: 1000.6 })!.Width).toBe(1001);
        expect(BuildLineChart(armSeries(2, 5), undefined, { Height: 200 })!.Height).toBe(200);
        // 20 stacked labels cannot fit 260 even at the tightest gap, so the chart grows just enough.
        const tall = BuildLineChart(armSeries(20, 5), undefined, { MaxHeight: 260 })!;
        expect(tall.Height).toBeGreaterThanOrEqual(260);
        expect(tall.EndLabelGap).toBe(MIN_END_LABEL_GAP);
        expectLineChartSane(tall);
        expect(BuildLineChart(armSeries(2, 5), undefined, { Height: 400, MaxHeight: 220 })!.Height).toBe(220);
    });

    it('never overlaps x ticks across a sweep of widths and day counts', () => {
        for (const width of [280, 320, 480, 640, 960, 1440, 1920, 2560, 3840]) {
            for (const days of [1, 2, 7, 31, 90]) {
                expectLineChartSane(BuildLineChart(armSeries(3, days), undefined, { Width: width })!);
            }
        }
    });
});

describe('responsive interval chart (options.Width / RowHeight / MaxHeight)', () => {
    it('keeps 2-arg callers on the fixed default width with 3 ticks', () => {
        const chart = BuildIntervalChart([metric('A', 0.09, 0.06, 0.12, true), metric('B', 0.135, 0.11, 0.16, false)])!;
        expect(chart.Width).toBe(INTERVAL_CHART_WIDTH);
        expect(chart.RowHeight).toBe(INTERVAL_ROW_HEIGHT);
        expect(chart.Ticks).toHaveLength(3);
    });

    it('lays 6 arms A–F out 1:1 at 2400 wide with a bounded height and 5 ticks', () => {
        const chart = BuildIntervalChart(sixIntervalArms(), undefined, { Width: 2400 })!;
        expect(chart.Width).toBe(2400);
        expect(chart.Height).toBeLessThanOrEqual(260);
        expect(chart.Height).toBe(BuildIntervalChart(sixIntervalArms())!.Height); // height never depends on width
        expect(chart.Ticks).toHaveLength(5);
        expect(chart.Rows.map((r) => r.Key)).toEqual(['A', 'B', 'C', 'D', 'E', 'F']);
        for (const r of chart.Rows) {
            expect(r.LowX).toBeGreaterThanOrEqual(chart.PlotLeft);
            expect(r.HighX).toBeLessThanOrEqual(chart.PlotRight);
        }
    });

    it('accepts the dashboard call shape (measured width + RowHeight 26)', () => {
        const chart = BuildIntervalChart(sixIntervalArms(), BuildVariantColorIndexMap(sixIntervalArms()), { Width: 512, RowHeight: 26 })!;
        expect(chart.Width).toBe(512);
        expect(chart.RowHeight).toBe(26);
        expect(chart.Rows[1].Y - chart.Rows[0].Y).toBe(26);
    });

    it('stays sane at the 220 minimum: positive plot width, 3 ascending ticks', () => {
        const chart = BuildIntervalChart(sixIntervalArms(), undefined, { Width: 150 })!;
        expect(chart.Width).toBe(MIN_INTERVAL_CHART_WIDTH);
        expect(chart.PlotRight - chart.PlotLeft).toBeGreaterThan(0);
        expect(chart.Ticks).toHaveLength(3);
        for (let i = 1; i < chart.Ticks.length; i++) {
            expect(chart.Ticks[i].Position).toBeGreaterThan(chart.Ticks[i - 1].Position);
        }
    });

    it('compresses rows to fit MaxHeight, never below the minimum row height', () => {
        const tight = BuildIntervalChart(sixIntervalArms(), undefined, { MaxHeight: 200 })!;
        expect(tight.Height).toBeLessThanOrEqual(200);
        expect(tight.RowHeight).toBeLessThan(INTERVAL_ROW_HEIGHT_COMPACT);
        const tiny = BuildIntervalChart(sixIntervalArms(), undefined, { MaxHeight: 50 })!;
        expect(tiny.RowHeight).toBe(MIN_INTERVAL_ROW_HEIGHT);
        expect(BuildIntervalChart(sixIntervalArms(), undefined, { RowHeight: 5 })!.RowHeight).toBe(MIN_INTERVAL_ROW_HEIGHT);
    });
});

describe('font-aware label estimates and width-aware truncation (M7)', () => {
    it('estimates wide glyphs conservatively (Arial Bold measures "WWWWWWWWWW 100.0%" at 144.2px @ 11px)', () => {
        expect(EstimateEndLabelWidth('WWWWWWWWWW 100.0%')).toBeGreaterThanOrEqual(144.2);
        expect(EstimateTextWidth('homepage-v2', 11)).toBeGreaterThanOrEqual(70.9);
        expect(EstimateTextWidth('iii', 12)).toBeLessThan(EstimateTextWidth('WWW', 12));
    });

    it('truncates to a width budget with an ellipsis, leaving short text untouched', () => {
        expect(TruncateTextToWidth('A', 50, 12)).toBe('A');
        const cut = TruncateTextToWidth('W'.repeat(64), 60, 12);
        expect(cut.endsWith('…')).toBe(true);
        expect(EstimateTextWidth(cut, 12)).toBeLessThanOrEqual(60);
        expect(TruncateTextToWidth('WWWW', 1, 12)).toBe('…');
    });

    it('keeps W-heavy and 64-char endpoint labels inside [0, Width] with the full key in <title>', () => {
        for (const key of ['WWWWWWWWWW', 'M'.repeat(64), 'hero-cta-variant-'.padEnd(64, 'x')]) {
            for (const width of [280, 320, 640, 1440]) {
                const chart = BuildLineChart(
                    { Days: ['2027-02-01', '2027-02-02'], Lines: [{ VariantID: key, VariantKey: key, Name: 'Arm', IsControl: true, Rates: [1, 1] }] },
                    undefined,
                    { Width: width },
                )!;
                expectLineChartSane(chart);
                expect(chart.Series[0].EndTitle).toContain(key);
            }
        }
    });

    it('truncates 64-char interval row labels to the gutter and never crosses x = 0', () => {
        const long = 'W'.repeat(64);
        for (const width of [220, 360, 512, 1440]) {
            const chart = BuildIntervalChart([metric(long, 0.1, 0.08, 0.12, true), metric('homepage-v2', 0.12, 0.1, 0.14, false)], undefined, { Width: width })!;
            for (const r of chart.Rows) {
                expect(r.LabelTitle).toBe(r.Key);
                expect(chart.LabelX - EstimateTextWidth(r.LabelText, 12)).toBeGreaterThanOrEqual(0);
                expect(chart.LabelX).toBeLessThan(chart.PlotLeft);
            }
            expect(chart.Rows[0].LabelText.endsWith('…')).toBe(true);
            expect(chart.Rows[1].LabelText).toBe(width >= 360 ? 'homepage-v2' : chart.Rows[1].LabelText);
            expect(chart.PlotRight - chart.PlotLeft).toBeGreaterThan(width * 0.5);
        }
    });

    it('honors a host label font size and offset (compact Home card)', () => {
        const chart = BuildIntervalChart([metric('homepage-v2', 0.1, 0.08, 0.12, true)], undefined, { Width: 300, LabelFontSize: 11, LabelOffset: 8 })!;
        expect(chart.LabelX).toBe(chart.PlotLeft - 8);
        expect(chart.LabelX - EstimateTextWidth(chart.Rows[0].LabelText, 11)).toBeGreaterThanOrEqual(0);
        expect(chart.Rows[0].LabelText).toBe('homepage-v2');
    });
});

describe('labels never leave [0, Height] under tight height bounds (M8)', () => {
    it('8 arms with MaxHeight 140 keep every end-label baseline inside the plot', () => {
        const chart = BuildLineChart(convergingSeries(8), undefined, { MaxHeight: 140 })!;
        expectLineChartSane(chart);
    });

    it('sweeps 8–20 arms across tight and loose MaxHeight bounds', () => {
        for (let arms = 8; arms <= 20; arms++) {
            for (const maxHeight of [100, 140, 200, 260, 400]) {
                const chart = BuildLineChart(armSeries(arms, 6), undefined, { MaxHeight: maxHeight, Width: 640 })!;
                expectLineChartSane(chart);
                if (chart.Height > Math.max(maxHeight, 140)) {
                    expect(chart.EndLabelGap).toBe(MIN_END_LABEL_GAP); // grew only because labels hit the floor
                }
            }
        }
    });

    it('interval charts for 8–20 arms: rows compress to fit MaxHeight, never below the floor, labels inside the SVG', () => {
        for (let arms = 8; arms <= 20; arms++) {
            const variants = Array.from({ length: arms }, (_v, i) => metric(`arm-${i}`, 0.05 + i * 0.002, 0.04 + i * 0.002, 0.07 + i * 0.002, i === 0));
            for (const maxHeight of [200, 260, 400]) {
                const chart = BuildIntervalChart(variants, undefined, { MaxHeight: maxHeight })!;
                expect(chart.RowHeight).toBeGreaterThanOrEqual(MIN_INTERVAL_ROW_HEIGHT);
                const feasible = chart.RowHeight > MIN_INTERVAL_ROW_HEIGHT;
                if (feasible) expect(chart.Height).toBeLessThanOrEqual(maxHeight);
                expect(chart.Height).toBe(14 + chart.RowHeight * arms + 24);
                for (const r of chart.Rows) {
                    expect(r.Y - 10 - 8).toBeGreaterThanOrEqual(0); // point label top (10px text above Y-10)
                    expect(r.Y + 4).toBeLessThanOrEqual(chart.AxisY); // row label baseline above the axis
                }
            }
        }
    });
});
