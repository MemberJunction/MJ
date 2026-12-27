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
