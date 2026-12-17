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
    MIN_X_TICK_GAP,
    TruncateEndLabelKey,
    FormatDayLabel,
    FormatPercent,
    INTERVAL_ROW_HEIGHT,
    LINE_CHART_HEIGHT,
    LINE_CHART_WIDTH,
    SeriesIndexOf,
    SPLIT_TEST_SERIES_COUNT,
} from '../lib/split-test-charts';

function metric(key: string, rate: number, low: number, high: number, isControl: boolean): VariantMetrics {
    return {
        VariantID: key, VariantKey: key, Name: key, IsControl: isControl, IsHoldout: false, TrafficWeight: 50, TrafficShare: 0.5, Assigned: 100, Exposed: 100,
        Conversions: Math.round(rate * 100), ConversionRate: rate, LiftVsControl: null, CredibleLow: low, CredibleHigh: high, ProbBeatBest: 0.5, PValue: null,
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
            expect(chart.Rows[i].Y - chart.Rows[i - 1].Y).toBe(INTERVAL_ROW_HEIGHT);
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
            expect(s.EndLabelText).toBe(`${TruncateEndLabelKey(s.Key)} 100.0%`);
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
