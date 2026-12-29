import { SlideDeckEngine } from '../slide-deck-engine.js';
import { InspectPptxArchiveEntries } from '../../export/slide-deck-export.util.js';
import { expect, it } from 'vitest';
import type { DocumentBlockSpec } from '../../docs/document-blocks.js';
import { BuildSlideChartModel } from '../slide-chart-model.js';

function block(): DocumentBlockSpec {
    return {
        BlockID: 'markets', Kind: 'EntityView', Mode: 'Frozen', DisplayMode: 'chart',
        FrozenSnapshot: {
            FrozenAt: '2026-12-27', FrozenByUserID: 'author', FrozenByUserName: 'Author',
            SecurityWarningAcknowledged: true, TotalRowCount: 2,
            Columns: ['Code', 'Market', 'Budget', 'Revenue'].map(Name => ({
                Name, DisplayName: Name, Type: ['Budget','Revenue'].includes(Name) ? 'number' : 'string'
            })),
            Rows: [
                { Code: 'a', Market: 'US', Budget: 99, Revenue: 12 },
                { Code: 'b', Market: 'Asia', Budget: 101, Revenue: '14' }
            ]
        }
    };
}

it('H08 honors explicit chart roles and numeric strings', () => {
    const chart = BuildSlideChartModel({ ...block(), XColumn: 'Market', YColumns: ['Revenue'] }, 'Markets')!;
    expect(chart.Categories).toEqual(['US', 'Asia']);
    expect(chart.Series.map(s => s.Name)).toEqual(['Revenue']);
    expect(chart.Series[0].Values).toEqual([12, 14]);
});

it('H08 honors signed series visibility and keeps missing points as gaps', () => {
    const spec = block();
    const snap = spec.FrozenSnapshot!;
    snap.DisplayState = JSON.stringify({ viewTypeConfigs: [{ viewTypeName: 'Chart', config: {
        categoryField: 'Market', seriesFields: ['Budget', 'Revenue'], hiddenSeries: ['Budget']
    } }] });
    snap.Rows.push({ Market: 'EU', Revenue: null }, { Market: 'Africa' }, { Market: 'Oceania', Revenue: '' });
    const chart = BuildSlideChartModel(spec, 'Markets')!;
    expect(chart.Series).toEqual([{ Name: 'Revenue', Values: [12, 14, null, null, null] }]);
});

it('H08 aggregates repeated categories using signed chart configuration', () => {
    const spec = block();
    const snap = spec.FrozenSnapshot!;
    snap.DisplayState = { groupByField: 'Market', valueField: 'Revenue', op: 'avg' };
    snap.Rows.push({ Market: 'Asia', Revenue: '24' });
    const chart = BuildSlideChartModel(spec, 'Markets')!;
    expect(chart.Categories).toEqual(['US', 'Asia']);
    expect(chart.Series).toEqual([{ Name: 'Revenue', Values: [12, 19] }]);
});

it('H08 uses one signed field projection for offline HTML and native PPTX', () => {
    const engine = new SlideDeckEngine();
    const deck = engine.CreateDefaultDeck('Markets');
    const slide = engine.CreateSlide('TitleAndBody');
    deck.Slides = [slide];
    const spec = block();
    spec.FrozenSnapshot!.DisplayState = {
        viewTypeConfigs: { Chart: { categoryField: 'Market', seriesFields: ['Revenue','Budget'], hiddenSeries: ['Budget'] } }
    };
    slide.Regions[0] = { Kind: 'mj-block', RegionID: 'chart', Label: 'Markets', BlockSpec: spec, MarkdownContent: '' };
    const options = {
        VerifiedBlockIds: new Set([`${slide.SlideID}:chart:markets`]),
        ProjectFrozenSnapshotForViewer: (source: DocumentBlockSpec) => ({
            Allowed: true, Snapshot: source.FrozenSnapshot!, Rows: source.FrozenSnapshot!.Rows, Columns: source.FrozenSnapshot!.Columns
        })
    };
    const html = engine.BuildStandaloneHtmlDeck(deck, options).Html;
    const xml = InspectPptxArchiveEntries(engine.ExportDeckToPptxBytes(deck, options)).get('ppt/charts/chart1.xml')!;
    for (const output of [html, xml]) {
        expect(output).toContain('Revenue');
        expect(output).toContain('Asia');
        expect(output).toContain('14');
        expect(output).not.toContain('Budget');
    }
});

it('H08 honors a signed chart view without unsigned chart hints', () => {
    const spec = block();
    delete spec.DisplayMode;
    spec.FrozenSnapshot!.DisplayState = {
        chartType: 'area', categoryField: 'Market', seriesFields: ['Revenue']
    };
    const chart = BuildSlideChartModel(spec, 'Markets');
    expect(chart?.ChartType).toBe('area');
    expect(chart?.Series[0].Values).toEqual([12, 14]);
});

it('H10 honors signed monthly aggregation', () => {
    const b = block();
    const snap = b.FrozenSnapshot!;
    snap.DisplayState = { categoryField: 'Market', dateBucket: 'month', valueField: 'Revenue', op: 'sum' };
    snap.Rows = [{ Market: '2026-01-05', Revenue: 4 }, { Market: '2026-01-15', Revenue: 6 }];
    expect(BuildSlideChartModel(b, '')?.Series[0].Values).toEqual([10]);
});

it('H10 averages a secondary rate by default and preserves missing observations', () => {
    const b = block();
    const snap = b.FrozenSnapshot!;
    snap.Columns.push({ Name: 'Rate', DisplayName: 'Rate (%)', Type: 'number' });
    snap.DisplayState = { categoryField: 'Market', valueField: 'Revenue', op: 'sum', secondaryValueField: 'Rate' };
    snap.Rows = [{ Market: 'A', Revenue: 4, Rate: 12 }, { Market: 'A', Revenue: 6, Rate: 50 }, { Market: 'B', Revenue: null }];
    expect(BuildSlideChartModel(b, '')?.Series.map(s => s.Values)).toEqual([[10, null], [31, null]]);
});

it('H10 sorts categories by primary values and groups omitted rows without conflating a real Other', () => {
    const b = block();
    const snap = b.FrozenSnapshot!;
    snap.DisplayState = { categoryField: 'Market', valueField: 'Revenue', op: 'avg', sortBy: 'value_desc', maxCategories: 1 };
    snap.Rows = [{ Market: 'B', Revenue: 2 }, { Market: 'Other', Revenue: 99 },
        { Market: 'A', Revenue: 4 }, { Market: 'A', Revenue: 6 }];
    const chart = BuildSlideChartModel(b, '')!;
    expect(chart.Categories).toEqual(['Other', 'Other']);
    expect(chart.Series[0].Values).toEqual([99, 4]);
});

it.each([['day', '2026-01-01'], ['week', '2025-12-29'], ['quarter', '2026-Q1'], ['year', '2026']])(
    'H10 groups by calendar %s with Monday weeks', (dateBucket, expected) => {
        const b = block();
        const snap = b.FrozenSnapshot!;
        snap.DisplayState = { categoryField: 'Market', dateBucket, op: 'count' };
        snap.Rows = [{ Market: '2026-01-01T08:15:00Z' }, { Market: '2026-01-01T14:00:00Z' }];
        expect(BuildSlideChartModel(b, '')?.Categories).toEqual([expected]);
        expect(BuildSlideChartModel(b, '')?.Series[0].Values).toEqual([2]);
    }
);

it('H10 honors a hidden automatic combo-series label when grouping and truncating', () => {
    const b = block();
    const snap = b.FrozenSnapshot!;
    snap.DisplayState = { categoryField: 'Market', valueField: 'Revenue', op: 'sum', secondaryValueField: 'Budget',
        chartType: 'combo', hiddenSeries: ['AVG(Budget)'], topN: 1, sortBy: 'value_asc', groupOther: false };
    const chart = BuildSlideChartModel(b, '')!;
    expect(chart.Categories).toEqual(['US']);
    expect(chart.Series).toEqual([{ Name: 'Revenue', Values: [12] }]);
});

it.each(['Revenue', undefined])('H07 preserves sum and secondary count with field %s', (secondaryValueField) => {
    const b = block();
    const s = b.FrozenSnapshot!;

    s.Rows = [
        { Market: 'A', Revenue: 10 },
        { Market: 'A', Revenue: 30 },
    ];
    s.DisplayState = {
        chartType: 'combo',
        categoryField: 'Market',
        valueField: 'Revenue',
        op: 'sum',
        secondaryValueField,
        secondaryOp: 'count',
        secondarySeriesLabel: 'Deals',
    };

    expect(BuildSlideChartModel(b, '')?.Series.map((x) => x.Values)).toEqual([[40], [2]]);
});

it('counts the category on the primary axis', () => {
    const b = block();
    const s = b.FrozenSnapshot!;

    s.Rows = [
        { Market: 'A', Revenue: 10 },
        { Market: 'A', Revenue: 30 }
    ];

    s.DisplayState = {
        chartType: 'combo',
        categoryField: 'Market',
        valueField: 'Market',
        op: 'count',
        secondaryValueField: 'Revenue',
        secondaryOp: 'sum'
    };

    expect(BuildSlideChartModel(b, '')?.Series.map(x => x.Values))
        .toEqual([[2], [40]]);
});

it('excludes the numeric category only during automatic discovery', () => {
    const b = block();
    const s = b.FrozenSnapshot!;
    s.DisplayState = { categoryField: 'Budget' };
    expect(BuildSlideChartModel(b, '')?.Series.map(x => x.Name)).toEqual(['Revenue']);
    s.DisplayState = { categoryField: 'Budget', valueField: 'Budget', op: 'sum' };
    expect(BuildSlideChartModel(b, '')?.Series.map(x => x.Name)).toEqual(['Budget']);
});

it('checks visibility against the pivot series name when counting the category', () => {
    const b = block();
    const s = b.FrozenSnapshot!;
    s.Rows = [{ Market: 'A', Code: 'North' }, { Market: 'A', Code: 'South' }];
    s.DisplayState = {
        categoryField: 'Market', valueField: 'Market', op: 'count',
        seriesField: 'Code', hiddenSeries: ['Market', 'South']
    };
    expect(BuildSlideChartModel(b, '')?.Series).toEqual([{ Name: 'North', Values: [1] }]);
});

it('falls back to text labels for malformed legacy chart titles and series names', () => {
    const b = block();
    const snapshot = b.FrozenSnapshot!;
    Object.assign(b, { Title: 52 });
    for (const column of snapshot.Columns) Object.assign(column, { DisplayName: 52 });
    snapshot.DisplayState = { categoryField: 'Market', valueField: 'Revenue', op: 'sum', secondaryValueField: 'Budget' };
    const chart = BuildSlideChartModel(b, 'Markets');
    expect(chart?.Title).toBe('Markets');
    expect(chart?.Series.map(series => series.Name)).toEqual(['Revenue', 'Budget']);
});

it('H07 defaults an unspecified combo secondary measure to a per-category count', () => {
    const spec = block();
    spec.FrozenSnapshot!.DisplayState = { chartType: 'combo', categoryField: 'Market', valueField: 'Revenue', op: 'sum' };
    expect(BuildSlideChartModel(spec, '')?.Series[1]).toEqual({ Name: 'Count (Line)', Values: [1, 1] });
});
