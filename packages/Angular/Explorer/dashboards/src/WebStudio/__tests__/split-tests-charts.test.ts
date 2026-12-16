/** Tests for the pure SVG chart geometry of the Split Tests surface. */
import { describe, expect, it } from 'vitest';
import type { VariantMetrics } from '../split-tests-analytics';
import { BuildIntervalChart, BuildLineChart, FormatDayLabel, FormatPercent, LINE_CHART_HEIGHT, LINE_CHART_WIDTH } from '../split-tests-charts';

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
                { VariantKey: 'A', Name: 'A', IsControl: true, Rates: [null, 0.08, 0.09] },
                { VariantKey: 'B', Name: 'B', IsControl: false, Rates: [0.1, 0.12, 0.135] },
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
                { VariantKey: 'A', Name: 'A', IsControl: true, Rates: [0.1, 0.1] },
                { VariantKey: 'B', Name: 'B', IsControl: false, Rates: [0.1, 0.101] },
            ],
        });
        expect(chart?.Series).toHaveLength(2);
        const [a, b] = chart!.Series;
        expect(Math.abs(a.EndLabelY - b.EndLabelY)).toBeGreaterThanOrEqual(12);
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
